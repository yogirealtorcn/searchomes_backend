/**
 * Restore the two classification collections from a verified backup.
 * Default is verification only. --write replaces those collections and
 * no others.
 */

import fs from "fs";
import path from "path";
import { EJSON } from "bson";
import { backupRoot } from "./paths.js";
import { BACKUP_COLLECTIONS, verifyBackupDir } from "./backupClassifications.js";
import { readJsonl } from "./jsonl.js";

export async function resolveBackupDir(from) {
  if (from) return from;
  if (!fs.existsSync(backupRoot)) throw new Error("No backups were found.");
  const names = (await fs.promises.readdir(backupRoot)).sort().reverse();
  if (!names.length) throw new Error("No backups were found.");
  return path.join(backupRoot, names[0]);
}

export async function restoreClassifications(db, { from, write = false } = {}) {
  const directory = await resolveBackupDir(from);
  const verification = await verifyBackupDir(directory);
  if (!verification.ok) {
    throw new Error(`Backup is not readable: ${verification.errors.join("; ")}`);
  }
  if (!write) {
    return {
      mode: "DRY_RUN",
      writes: 0,
      directory,
      documents: Object.fromEntries(
        verification.manifest.collections.map((item) => [item.collection, item.documents])
      ),
      verified: true,
    };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "");
  for (const name of BACKUP_COLLECTIONS) {
    const stagingName = `${name}_restore_staging`;
    const staging = db.collection(stagingName);
    await staging.deleteMany({});
    let batch = [];
    for await (const row of readJsonl(path.join(directory, `${name}.jsonl`))) {
      if (!row.value) throw new Error(`Unreadable backup record in ${name}.`);
      batch.push({ insertOne: { document: EJSON.deserialize(row.value) } });
      if (batch.length >= 500) {
        await staging.bulkWrite(batch, { ordered: false });
        batch = [];
      }
    }
    if (batch.length) await staging.bulkWrite(batch, { ordered: false });
    const expected = verification.manifest.collections.find((item) => item.collection === name).documents;
    const actual = await staging.countDocuments();
    if (actual !== expected) {
      await staging.drop();
      throw new Error(`Restore staging for ${name} had ${actual} documents, expected ${expected}. Active data was not replaced.`);
    }
    const previous = `${name}_prerestore_${stamp}`;
    const names = new Set((await db.listCollections().toArray()).map((item) => item.name));
    if (names.has(name)) await db.collection(name).rename(previous);
    await staging.rename(name);
  }
  return { mode: "WRITE", directory, restored: BACKUP_COLLECTIONS };
}
