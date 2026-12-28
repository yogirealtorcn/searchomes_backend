import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { classificationConfig } from "../config/classificationConfig.js";
import { assertCriticalSelection, requestFieldNames, withoutUnsupportedField } from "../config/datasetFields.js";
import { redactListingText } from "../services/classification/redactListingText.js";
import { installHttpTripwire } from "../services/classification/httpTripwire.js";
import {
  buildNormalizedJevInput,
  fingerprintJevInput,
} from "../services/classification/jevClassifier.js";
import { applyExtra, enrichmentAction } from "../services/dataset/enrichAmpreDataset.js";
import { buildReplicationQuery } from "../services/dataset/replication.js";
import { sha256File } from "../services/dataset/hash.js";
import { inspectDataset } from "../services/dataset/validateAmpreDataset.js";
import { dataRoot } from "../services/dataset/paths.js";
import {
  defaultKeyPath,
  joinProtected,
  loadOrCreateKey,
  openRestricted,
  sealRestricted,
} from "../services/dataset/restrictedStore.js";
import { splitFeedRecord } from "../services/dataset/records.js";
import { sanitizeListingItem } from "../utils/sanitizeListing.js";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SECRET = "UNIQUE_PRIVATE_ONLY_POWER_OF_SALE_PHRASE";

function listing(extra = {}) {
  return {
    ListingKey: "P1",
    ModificationTimestamp: "2026-01-01T00:00:00Z",
    StandardStatus: "Active",
    MlsStatus: "New",
    TransactionType: "For Sale",
    PropertyType: "Residential Freehold",
    InternetEntireListingDisplayYN: true,
    City: "Toronto",
    ListPrice: 500000,
    PublicRemarks: "Bright detached home.",
    ...extra,
  };
}

describe("protected classification inputs", () => {
  it("keeps the production Jev gate and requests every critical field", () => {
    assert.equal(classificationConfig.usePrivateRemarks, true);
    assert.equal(classificationConfig.retainPrivateRemarks, true);
    assert.equal(classificationConfig.classifier, "jev");
    assert.equal("publicationRuleVersions" in classificationConfig, false);
    assert.equal("ruleVersion" in classificationConfig, false);
    assert.equal(defaultKeyPath().startsWith(root), false);
    assert.equal(defaultKeyPath().startsWith(dataRoot), false);
    for (const name of ["PublicRemarks", "PrivateRemarks", "PublicRemarksExtras", "PossessionDetails", "Inclusions", "Exclusions", "MortgageComment", "ConditionOfSale"]) {
      assert.equal(requestFieldNames({ includeProbes: true }).includes(name), true, name);
    }
    assert.throws(() => withoutUnsupportedField(requestFieldNames(), "PrivateRemarks"), /PrivateRemarks/);
    assert.equal(withoutUnsupportedField(["OfferRemarks", "ListingKey"], "OfferRemarks").includes("OfferRemarks"), false);
    assert.throws(() => assertCriticalSelection(["ListingKey", "PublicRemarks"]), /PrivateRemarks/);
    const query = decodeURIComponent(buildReplicationQuery({
      cursor: { modificationTimestamp: "2026-01-01T00:00:00Z", listingKey: "A" },
      top: 10,
    }));
    assert.equal(query.includes("PrivateRemarks"), true);
    assert.equal(query.includes("$skip"), false);
  });

  it("round-trips encrypted remarks and refuses the wrong key", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restricted-"));
    const keyFile = path.join(dir, "key");
    const key = loadOrCreateKey(keyFile);
    const again = loadOrCreateKey(keyFile);
    assert.equal(Buffer.compare(key, again), 0);
    assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
    const missing = path.join(dir, "missing.key");
    assert.throws(() => loadOrCreateKey(missing, { allowCreate: false }));
    assert.equal(fs.existsSync(missing), false);
    fs.writeFileSync(path.join(dir, "short.key"), Buffer.from("nope"));
    assert.throws(() => loadOrCreateKey(path.join(dir, "short.key")));
    const envelope = sealRestricted(key, {
      listingKey: "P1",
      revision: "2026-01-01T00:00:00Z",
      generation: "g1",
      values: { PrivateRemarks: SECRET },
    });
    assert.equal(JSON.stringify(envelope).includes(SECRET), false);
    assert.equal(openRestricted(key, envelope).PrivateRemarks, SECRET);
    assert.throws(() => openRestricted(crypto.randomBytes(32), envelope));
    const tampered = structuredClone(envelope);
    tampered.fields.PrivateRemarks.ciphertext = Buffer.from("tampered-ciphertext").toString("base64");
    assert.throws(() => openRestricted(key, tampered));
    const moved = structuredClone(envelope);
    moved.ListingKey = "OTHER";
    assert.throws(() => openRestricted(key, moved));
    const cleared = sealRestricted(key, {
      listingKey: "P1",
      revision: "2026-01-01T00:00:00Z",
      generation: "g1",
      values: { PrivateRemarks: "" },
    });
    assert.equal(JSON.stringify(cleared).includes(SECRET), false);
    assert.equal(openRestricted(key, cleared).PrivateRemarks, "");
    assert.throws(() => joinProtected(listing(), { revision: "2026-02-02T00:00:00Z", fields: {} }, { inputs: "full" }));
  });

  it("keeps role phrases and separates public files from protected text", () => {
    const redacted = redactListingText("Please contact the estate trustee. Sold by mortgagee.").text;
    assert.match(redacted, /estate trustee/);
    assert.match(redacted, /Sold by mortgagee/);
    const split = splitFeedRecord({
      ListingKey: "P1",
      PublicRemarks: "Power of sale.",
      PrivateRemarks: SECRET,
      OfferRemarks: "private offer",
      Media: [{ MediaURL: "http://example.test/a.jpg" }],
    });
    assert.equal(split.publicRecord.PublicRemarks, "Power of sale.");
    assert.equal("PrivateRemarks" in split.publicRecord, false);
    assert.equal("OfferRemarks" in split.publicRecord, false);
    assert.equal(split.restricted.PrivateRemarks, SECRET);
    assert.equal(JSON.stringify(applyExtra({ PublicRemarks: "Keep" }, { PrivateRemarks: SECRET, SpecialListingConditions: "In Foreclosure" })).includes(SECRET), false);
    assert.equal(enrichmentAction(true, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"), "reuse");
    assert.equal(enrichmentAction(true, "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"), "fetch");
    assert.equal(enrichmentAction(false, "", "2026-01-01T00:00:00Z"), "fetch");
    const sanitized = sanitizeListingItem({ PublicRemarks: "Visible", PrivateRemarks: SECRET, OfferRemarks: "hidden" }, true);
    assert.equal(JSON.stringify(sanitized).includes(SECRET), false);
    assert.equal(JSON.stringify(sanitized).includes("hidden"), false);
    const withPrivate = fingerprintJevInput(
      buildNormalizedJevInput(listing({ PublicRemarks: "Home", PrivateRemarks: SECRET }))
    );
    const withoutPrivate = fingerprintJevInput(
      buildNormalizedJevInput(listing({ PublicRemarks: "Home", PrivateRemarks: "" }))
    );
    assert.notEqual(withPrivate, withoutPrivate);
  });

  it("fails validation when private remarks are dropped", async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "enriched-"));
    const keyFile = path.join(dir, "key");
    const key = loadOrCreateKey(keyFile);
    const record = listing();
    const generation = "enriched-test";
    const envelope = sealRestricted(key, {
      listingKey: record.ListingKey,
      revision: record.ModificationTimestamp,
      generation,
      values: { PrivateRemarks: "Being sold under Power of Sale." },
    });
    const publicFile = path.join(dir, "properties.jsonl");
    await fs.promises.writeFile(publicFile, `${JSON.stringify(record)}\n`);
    await fs.promises.writeFile(path.join(dir, "restricted.enc"), `${JSON.stringify(envelope)}\n`);
    const manifest = {
      complete: true,
      enriched: true,
      privateRemarksStored: true,
      generation,
      uniqueListingKeys: 1,
      checksum: await sha256File(publicFile),
      restrictedChecksum: await sha256File(path.join(dir, "restricted.enc")),
      privateRoundTrip: { recoveredPopulated: 1 },
      failedCount: 0,
    };
    await fs.promises.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    const inspection = await inspectDataset(dir, { keyFile, requireProtected: true });
    assert.equal(inspection.ok, true, inspection.errors.join("; "));
    assert.equal(inspection.recoveredPopulated, 1);

    const leaked = path.join(dir, "leaked");
    await fs.promises.mkdir(leaked);
    const leakedRecord = { ...record, PrivateRemarks: SECRET };
    const leakedFile = path.join(leaked, "properties.jsonl");
    await fs.promises.writeFile(leakedFile, `${JSON.stringify(leakedRecord)}\n`);
    await fs.promises.writeFile(path.join(leaked, "manifest.json"), JSON.stringify({
      ...manifest,
      checksum: await sha256File(leakedFile),
      enriched: false,
      privateRemarksStored: false,
      droppedFields: ["PrivateRemarks"],
    }));
    const leakedInspection = await inspectDataset(leaked, { requireProtected: false });
    assert.equal(leakedInspection.ok, false);
    assert.equal(leakedInspection.errors.some((error) => /PrivateRemarks|critical/i.test(error)), true);

    const restore = installHttpTripwire();
    try {
      const state = buildNormalizedJevInput({
        ...record,
        PrivateRemarks: "Being sold under Power of Sale.",
      });
      assert.equal(JSON.stringify(state).includes("Being sold under Power of Sale"), true);
      assert.equal(fingerprintJevInput(state).length, 64);
    } finally {
      restore();
    }

    const source = fs.readFileSync(path.join(root, "scripts/classifyJevDataset.js"), "utf8");
    assert.equal(source.includes("classifyWithJev"), true);
    assert.equal(source.includes("ampreGet"), false);
    assert.equal(fs.readFileSync(path.join(root, "services/dataset/enrichAmpreDataset.js"), "utf8").includes("$skip"), false);
  });
});
