/**
 * Authenticated encryption for restricted MLS inputs.
 * The key lives outside the repository and outside the dataset.
 * Ciphertext is bound to the listing, revision and dataset generation.
 */

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { sha256Text } from "./hash.js";
import { readJsonl } from "./jsonl.js";

export const RESTRICTED_FILE = "restricted.enc";

export class DatasetInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "DatasetInputError";
    this.code = "DATASET_INPUT";
  }
}

export function defaultKeyPath() {
  return path.join(os.homedir(), ".searchomes", "dataset-restricted.key");
}

export function loadOrCreateKey(file = defaultKeyPath(), { allowCreate = true } = {}) {
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file);
    if (existing.length !== 32) {
      throw new DatasetInputError("Restricted dataset key is unusable. A replacement key was not created.");
    }
    return existing;
  }
  if (!allowCreate) {
    throw new DatasetInputError("Restricted dataset key is missing. A replacement key was not created.");
  }
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const key = crypto.randomBytes(32);
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeSync(fd, key);
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
  return key;
}

function presenceFor(value) {
  if (value === undefined) return "absent";
  if (value === null) return "null";
  if (value === "" || (typeof value === "string" && value.trim() === "")) return "empty";
  if (Array.isArray(value) && value.length === 0) return "empty";
  return "populated";
}

function canonicalValue(value) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function sealRestricted(key, { listingKey, revision, generation, values }) {
  if (!key || key.length !== 32) throw new DatasetInputError("Restricted dataset key is unusable.");
  if (!listingKey || !revision || !generation) {
    throw new DatasetInputError("Protected input is missing its listing binding.");
  }
  const fields = {};
  for (const [name, value] of Object.entries(values || {})) {
    const presence = presenceFor(value);
    if (presence !== "populated") {
      fields[name] = { presence };
      continue;
    }
    const plaintext = canonicalValue(value);
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(`${generation}|${listingKey}|${revision}|${name}`));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    fields[name] = {
      presence,
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
      sha256: sha256Text(plaintext),
    };
  }
  const envelope = { ListingKey: String(listingKey), revision: String(revision), generation, fields };
  const opened = openRestricted(key, envelope);
  for (const [name, value] of Object.entries(values || {})) {
    const expected = presenceFor(value) === "populated" ? canonicalValue(value) : presenceFor(value);
    const actual = presenceFor(value) === "populated" ? canonicalValue(opened[name]) : presenceFor(opened[name]);
    if (expected !== actual) {
      throw new DatasetInputError("Protected input failed its round trip.");
    }
  }
  return envelope;
}

export function openRestricted(key, envelope) {
  if (!key || key.length !== 32) throw new DatasetInputError("Restricted dataset key is unusable.");
  if (!envelope?.ListingKey || !envelope.revision || !envelope.generation || !envelope.fields) {
    throw new DatasetInputError("Protected input record is incomplete.");
  }
  const opened = {};
  for (const [name, item] of Object.entries(envelope.fields)) {
    if (!item || item.presence !== "populated") {
      opened[name] = item?.presence === "null" ? null : item?.presence === "empty" ? "" : undefined;
      continue;
    }
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(item.nonce, "base64"));
      decipher.setAAD(Buffer.from(`${envelope.generation}|${envelope.ListingKey}|${envelope.revision}|${name}`));
      decipher.setAuthTag(Buffer.from(item.tag, "base64"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(item.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
      if (sha256Text(plaintext) !== item.sha256) {
        throw new Error("integrity");
      }
      opened[name] = plaintext;
    } catch {
      throw new DatasetInputError("Protected input failed authentication.");
    }
  }
  return opened;
}

export async function loadRestrictedIndex(file, key, { decrypt = true } = {}) {
  const index = new Map();
  if (!fs.existsSync(file)) throw new DatasetInputError("Encrypted restricted input file is missing.");
  for await (const row of readJsonl(file)) {
    if (row.error || !row.value?.ListingKey) {
      throw new DatasetInputError("Protected input file contains an unreadable record.");
    }
    if (index.has(row.value.ListingKey)) {
      throw new DatasetInputError("Protected input file contains a duplicate listing.");
    }
    index.set(row.value.ListingKey, {
      revision: row.value.revision,
      generation: row.value.generation,
      fields: decrypt ? openRestricted(key, row.value) : null,
      envelope: row.value,
    });
  }
  return index;
}

export function joinProtected(publicRecord, entry, { inputs = "public" } = {}) {
  if (!publicRecord?.ListingKey) throw new DatasetInputError("Public dataset record is missing its listing key.");
  if (!entry) throw new DatasetInputError(`Missing protected input for ${publicRecord.ListingKey}.`);
  if (String(entry.revision) !== String(publicRecord.ModificationTimestamp)) {
    throw new DatasetInputError(`Protected revision does not match ${publicRecord.ListingKey}.`);
  }
  if (inputs !== "full") return { ...publicRecord };
  const joined = { ...publicRecord };
  for (const [name, value] of Object.entries(entry.fields || {})) {
    if (value === undefined) continue;
    joined[name] = value;
  }
  return joined;
}

export async function rewriteRestrictedFile(file, envelopes) {
  const temp = `${file}.next`;
  const body = envelopes.map((row) => JSON.stringify(row)).join("\n") + (envelopes.length ? "\n" : "");
  await fs.promises.writeFile(temp, body, { mode: 0o600 });
  await fs.promises.rename(temp, file);
  try {
    await fs.promises.chmod(file, 0o600);
  } catch {
    // mode is best-effort
  }
}

export default {
  sealRestricted,
  openRestricted,
  loadOrCreateKey,
};
