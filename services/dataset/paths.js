/**
 * Local dataset locations. These directories are gitignored and are not
 * served by Express.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

export const dataRoot = path.join(backendRoot, "data");
export const backupRoot = path.join(dataRoot, "backups");
export const ampreRoot = path.join(dataRoot, "ampre");
export const ampreCurrentDir = path.join(ampreRoot, "current");
export const ampreStagingDir = path.join(ampreRoot, "staging", "incoming");
export const ampreEnrichStagingDir = path.join(ampreRoot, "staging", "enriched");
export const ampreArchiveRoot = path.join(ampreRoot, "archives");
export const classificationRoot = path.join(dataRoot, "classifications");
export const comparisonPath = path.join(classificationRoot, "comparisons", "v4-vs-v5.json");

export function classificationRunDir(generation, ruleVersion, inputs) {
  return path.join(classificationRoot, "runs", generation, ruleVersion, inputs);
}
export const downloadLockPath = path.join(ampreRoot, "download.lock");

export function resultsDir(ruleVersion) {
  return path.join(classificationRoot, ruleVersion);
}

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Some filesystems ignore mode bits. The directory is still outside the web root.
  }
}

export function timestampDirName(date = new Date()) {
  return date.toISOString().replace(/:/g, "").replace(/\.\d{3}Z$/, "Z");
}

export default {
  dataRoot,
  backupRoot,
  ampreCurrentDir,
  ampreStagingDir,
};
