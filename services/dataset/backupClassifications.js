/**
 * Streaming backup of the two classification collections.
 * Does not delete or modify any collection.
 */

import fs from "fs";
import path from "path";
import { EJSON } from "bson";
import { backupRoot, ensurePrivateDir, timestampDirName } from "./paths.js";
import { sha256File } from "./hash.js";
import { readJsonl } from "./jsonl.js";

export const BACKUP_COLLECTIONS = [
  "propertyclassifications",
  "classificationsyncstates",
];

function bump(map, key) {
  const name = key == null || key === "" ? "(blank)" : String(key);
  map.set(name, (map.get(name) || 0) + 1);
}

function objectFrom(map) {
  return Object.fromEntries([...map.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

async function writeCollection(db, name, file) {
  const output = fs.createWriteStream(file, { mode: 0o600 });
  const status = new Map();
  const versions = new Map();
  let documents = 0;
  let manualOverrides = 0;
  const cursor = db.collection(name).find({}).batchSize(500);
  for await (const doc of cursor) {
    documents += 1;
    if (name === "propertyclassifications") {
      bump(status, doc.status || "(blank)");
      bump(versions, doc.ruleVersion || "(blank)");
      if (doc.manualOverride?.active) manualOverrides += 1;
    }
    if (!output.write(`${EJSON.stringify(doc, { relaxed: false })}\n`)) {
      await new Promise((resolve) => output.once("drain", resolve));
    }
  }
  await new Promise((resolve, reject) => output.end((error) => (error ? reject(error) : resolve())));
  const [bytes, checksum] = await Promise.all([
    fs.promises.stat(file).then((item) => item.size),
    sha256File(file),
  ]);
  return {
    collection: name,
    documents,
    bytes,
    sha256: checksum,
    statusCounts: objectFrom(status),
    ruleVersions: objectFrom(versions),
    manualOverrides,
  };
}

export async function verifyBackupDir(dir) {
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = JSON.parse(await fs.promises.readFile(manifestPath, "utf8"));
  const errors = [];
  for (const item of manifest.collections || []) {
    if (!BACKUP_COLLECTIONS.includes(item.collection)) {
      errors.push(`Unexpected collection ${item.collection}`);
      continue;
    }
    const file = path.join(dir, `${item.collection}.jsonl`);
    let documents = 0;
    let invalid = 0;
    for await (const row of readJsonl(file)) {
      if (row.error) invalid += 1;
      else documents += 1;
    }
    const checksum = await sha256File(file);
    if (documents !== item.documents) errors.push(`${item.collection} count ${documents} != ${item.documents}`);
    if (invalid) errors.push(`${item.collection} has ${invalid} unreadable lines`);
    if (checksum !== item.sha256) errors.push(`${item.collection} checksum mismatch`);
  }
  return { ok: errors.length === 0, errors, manifest };
}

export async function backupClassifications(db, { now = new Date() } = {}) {
  const present = new Set((await db.listCollections().toArray()).map((item) => item.name));
  for (const name of BACKUP_COLLECTIONS) {
    if (!present.has(name)) throw new Error(`Collection ${name} was not found. Nothing was deleted.`);
  }
  const dir = path.join(backupRoot, timestampDirName(now));
  ensurePrivateDir(backupRoot);
  ensurePrivateDir(dir);
  const collections = [];
  for (const name of BACKUP_COLLECTIONS) {
    collections.push(await writeCollection(db, name, path.join(dir, `${name}.jsonl`)));
  }
  const manifest = {
    createdAt: now.toISOString(),
    collections,
    deleted: 0,
    unrelatedCollectionsUntouched: true,
  };
  const manifestPath = path.join(dir, "manifest.json");
  await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  const verification = await verifyBackupDir(dir);
  if (!verification.ok) {
    throw new Error(`Backup verification failed: ${verification.errors.join("; ")}`);
  }
  manifest.verified = true;
  manifest.verifiedAt = new Date().toISOString();
  await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { directory: dir, manifest };
}
