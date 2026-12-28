import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { EJSON, ObjectId } from "bson";
import { prepareDatasetRecord, isEligibleRecord } from "../services/dataset/records.js";
import { buildReplicationQuery } from "../services/dataset/replication.js";
import { compactJsonl, readJsonl } from "../services/dataset/jsonl.js";
import { assertImportFlags } from "../services/dataset/importClassifications.js";
import { sha256File } from "../services/dataset/hash.js";
import {
  buildNormalizedJevInput,
  fingerprintJevInput,
} from "../services/classification/jevClassifier.js";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

describe("local dataset", () => {
  it("keeps permitted fields and drops private remarks", () => {
    const record = prepareDatasetRecord({
      ListingKey: "W1",
      PublicRemarks: "Power of sale.",
      PrivateRemarks: "lockbox 1234",
      Media: [{ MediaURL: "http://example.test/a.jpg" }],
      ListPrice: 100,
    });
    assert.equal(record.ListingKey, "W1");
    assert.equal(record.PublicRemarks, "Power of sale.");
    assert.equal("PrivateRemarks" in record, false);
    assert.equal("Media" in record, false);
    assert.equal(isEligibleRecord({
      StandardStatus: "Active",
      TransactionType: "For Sale",
      InternetEntireListingDisplayYN: true,
      PropertyType: "Residential Condo & Other",
      MlsStatus: "New",
    }), true);
    assert.equal(isEligibleRecord({
      StandardStatus: "Sold",
      TransactionType: "For Sale",
      InternetEntireListingDisplayYN: true,
      PropertyType: "Residential Freehold",
    }), false);
  });

  it("pages by timestamp and listing key", () => {
    const query = decodeURIComponent(buildReplicationQuery({
      cursor: { modificationTimestamp: "2026-01-01T00:00:00Z", listingKey: "A'1" },
      fields: ["ListingKey", "ModificationTimestamp"],
      top: 1000,
    }));
    assert.equal(query.includes("$skip"), false);
    assert.equal(query.includes("ModificationTimestamp gt 2026-01-01T00:00:00Z"), true);
    assert.equal(query.includes("ListingKey gt 'A''1'"), true);
    assert.equal(query.includes("PrivateRemarks"), false);
  });

  it("compacts duplicate listing keys to the latest copy", async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dataset-"));
    const file = path.join(dir, "properties.jsonl");
    await fs.promises.writeFile(file, [
      JSON.stringify({ ListingKey: "A", ListPrice: 1 }),
      JSON.stringify({ ListingKey: "B", ListPrice: 2 }),
      JSON.stringify({ ListingKey: "A", ListPrice: 3 }),
    ].join("\n") + "\n");
    const result = await compactJsonl(file);
    assert.equal(result.records, 2);
    assert.equal(result.dropped, 1);
    const prices = [];
    for await (const row of readJsonl(file)) prices.push(row.value.ListPrice);
    assert.deepEqual(prices, [2, 3]);
  });

  it("builds a Jev fingerprint without copying lockbox codes", () => {
    const state = buildNormalizedJevInput({
      ListingKey: "T1",
      StandardStatus: "Active",
      MlsStatus: "New",
      TransactionType: "For Sale",
      PropertyType: "Residential Freehold",
      InternetEntireListingDisplayYN: true,
      City: "Brampton",
      ListPrice: 649000,
      PublicRemarks: "Property being sold under Power of Sale.",
      PrivateRemarks: "lockbox 9999",
    });
    assert.equal(JSON.stringify(state).includes("lockbox"), false);
    assert.equal(fingerprintJevInput(state).length, 64);
  });

  it("does not write unless import reset is explicit", () => {
    assert.equal(assertImportFlags({}).dryRun, true);
    assert.equal(assertImportFlags({ write: true }).dryRun, false);
  });

  it("round-trips extended JSON", async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "backup-"));
    const file = path.join(dir, "rows.jsonl");
    const original = { _id: new ObjectId(), createdAt: new Date("2026-01-02T03:04:05.006Z"), listingKey: "Z" };
    await fs.promises.writeFile(file, `${EJSON.stringify(original, { relaxed: false })}\n`);
    let parsed;
    for await (const row of readJsonl(file)) parsed = EJSON.deserialize(row.value);
    assert.equal(String(parsed._id), String(original._id));
    assert.equal(parsed.createdAt.toISOString(), original.createdAt.toISOString());
    assert.equal((await sha256File(file)).length, 64);
  });

  it("keeps dataset commands off the cleanup connection and public server paths", () => {
    const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
    for (const name of [
      "scripts/backupClassificationData.js",
      "scripts/downloadAmpreDataset.js",
      "scripts/classifyJevDataset.js",
      "scripts/importLocalClassifications.js",
      "services/dataset/downloadAmpreDataset.js",
      "services/dataset/enrichAmpreDataset.js",
      "services/dataset/replication.js",
    ]) {
      const source = read(name);
      assert.equal(source.includes("connectdb"), false, name);
      assert.equal(source.includes("dropDatabase"), false, name);
      assert.equal(source.includes("$skip"), false, name);
    }
    const classify = read("scripts/classifyJevDataset.js");
    assert.equal(classify.includes("classifyWithJev"), true);
    assert.equal(classify.includes("ampreGet"), false);
    assert.equal(read("server.js").includes('pathname.startsWith("/data/")'), true);
  });
});
