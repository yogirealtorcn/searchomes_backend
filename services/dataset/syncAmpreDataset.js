/**
 * Incremental AMPRE refresh of the promoted local dataset.
 * MongoDB inventory is refreshed by on-demand verification, not this job.
 */

import fs from "fs";
import path from "path";
import { classificationConfig } from "../../config/classificationConfig.js";
import { ampreCurrentDir } from "./paths.js";
import { readJsonl, compactJsonl } from "./jsonl.js";
import { sha256File } from "./hash.js";
import {
  ampreGet,
  buildReplicationQuery,
  createAmpreCounter,
  cursorFromRecord,
} from "./replication.js";
import { isEligibleRecord, splitFeedRecord } from "./records.js";
import { assertCurrentDataset } from "./validateAmpreDataset.js";
import {
  RESTRICTED_FILE,
  loadOrCreateKey,
  rewriteRestrictedFile,
  sealRestricted,
} from "./restrictedStore.js";

export async function syncAmpreDataset({ write = false } = {}) {
  const manifest = assertCurrentDataset({ requireProtected: Boolean(manifestNeedsProtected()) });
  if (!manifest.cursor?.modificationTimestamp || !manifest.cursor?.listingKey) {
    throw new Error("The current dataset has no replication cursor.");
  }
  if (classificationConfig.retainPrivateRemarks && !manifest.generation) {
    throw new Error("The dataset generation is missing, so protected inputs cannot be updated.");
  }
  const counter = createAmpreCounter();
  const fields = manifest.fields;
  const keyMaterial = classificationConfig.retainPrivateRemarks
    ? loadOrCreateKey(undefined, { allowCreate: false })
    : null;
  const sealed = new Map();
  let cursor = { ...manifest.cursor };
  const top = classificationConfig.datasetBatchSize;
  const finalByKey = new Map();
  while (true) {
    const query = buildReplicationQuery({
      cursor,
      fields,
      top,
      orderby: manifest.orderby || "ModificationTimestamp,ListingKey",
      eligibleOnly: false,
    });
    const page = await ampreGet(query, { counter });
    const rows = Array.isArray(page.body?.value) ? page.body.value : [];
    for (const raw of rows) {
      const parts = splitFeedRecord(raw, fields);
      const record = parts.publicRecord;
      if (!record.ListingKey || !record.ModificationTimestamp) continue;
      cursor = cursorFromRecord(record);
      if (!isEligibleRecord(record)) {
        finalByKey.set(record.ListingKey, null);
        continue;
      }
      if (keyMaterial) {
        sealed.set(record.ListingKey, sealRestricted(keyMaterial, {
          listingKey: record.ListingKey,
          revision: String(record.ModificationTimestamp),
          generation: manifest.generation,
          values: parts.restricted,
        }));
      }
      finalByKey.set(record.ListingKey, record);
    }
    if (rows.length < top) break;
  }
  const changes = [...finalByKey.values()].filter(Boolean);
  const removed = [...finalByKey.entries()].filter(([, value]) => value == null).map(([key]) => key);

  const propertiesPath = path.join(ampreCurrentDir, "properties.jsonl");
  const changePath = path.join(ampreCurrentDir, "changes.jsonl");
  await fs.promises.writeFile(
    changePath,
    changes.map((row) => JSON.stringify(row)).join("\n") + (changes.length ? "\n" : ""),
    { mode: 0o600 }
  );
  const changed = new Map(changes.map((row) => [row.ListingKey, row]));
  const removedKeys = new Set(removed);
  const nextPath = `${propertiesPath}.next`;
  const output = fs.createWriteStream(nextPath, { mode: 0o600 });
  const written = new Set();
  for await (const row of readJsonl(propertiesPath)) {
    if (!row.value?.ListingKey) throw new Error("Current dataset contains an unreadable row. Sync stopped without replacing it.");
    const key = row.value.ListingKey;
    if (removedKeys.has(key)) continue;
    const replacement = changed.get(key) || row.value;
    written.add(key);
    if (!output.write(`${JSON.stringify(replacement)}\n`)) {
      await new Promise((resolve) => output.once("drain", resolve));
    }
  }
  for (const [key, record] of changed) {
    if (written.has(key)) continue;
    if (!output.write(`${JSON.stringify(record)}\n`)) {
      await new Promise((resolve) => output.once("drain", resolve));
    }
  }
  await new Promise((resolve, reject) => output.end((error) => (error ? reject(error) : resolve())));
  if (keyMaterial) {
    const restrictedPath = path.join(ampreCurrentDir, RESTRICTED_FILE);
    const existing = new Map();
    for await (const row of readJsonl(restrictedPath)) {
      if (!row.value?.ListingKey) throw new Error("Protected input file contains an unreadable record.");
      existing.set(row.value.ListingKey, row.value);
    }
    for (const listingKey of removedKeys) existing.delete(listingKey);
    for (const [listingKey, envelope] of sealed) existing.set(listingKey, envelope);
    await rewriteRestrictedFile(restrictedPath, [...existing.values()]);
  }
  await fs.promises.rename(nextPath, propertiesPath);
  if (changes.length) await compactJsonl(propertiesPath);
  const nextManifest = {
    ...manifest,
    cursor,
    checksum: await sha256File(propertiesPath),
    lastIncrementalAt: new Date().toISOString(),
    lastIncrementalChanges: changes.length,
    lastIncrementalRemovals: removed.length,
    apiCalls: (manifest.apiCalls || 0) + counter.calls,
    privateRemarksStored: Boolean(keyMaterial),
    restrictedChecksum: keyMaterial ? await sha256File(path.join(ampreCurrentDir, RESTRICTED_FILE)) : "",
  };
  await fs.promises.writeFile(
    path.join(ampreCurrentDir, "manifest.json"),
    `${JSON.stringify(nextManifest, null, 2)}\n`,
    { mode: 0o600 }
  );

  const mongo = {
    updated: false,
    reason: "Local dataset refresh does not write MongoDB. Inventory verification is on-demand.",
  };
  return {
    apiCalls: counter.calls,
    changed: changes.length,
    removed: removed.length,
    cursor,
    mongo,
    privateRemarksStored: Boolean(keyMaterial),
  };
}

function manifestNeedsProtected() {
  return classificationConfig.retainPrivateRemarks;
}
