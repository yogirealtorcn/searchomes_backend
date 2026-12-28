/**
 * Validate a staged or current AMPRE JSONL dataset.
 * Public rows and encrypted restricted inputs are checked separately.
 * Does not modify MongoDB.
 */

import fs from "fs";
import path from "path";
import { classificationConfig } from "../../config/classificationConfig.js";
import {
  CRITICAL_CLASSIFICATION_FIELDS,
  isRestrictedField,
  publicFieldNames,
} from "../../config/datasetFields.js";
import {
  ampreArchiveRoot,
  ampreCurrentDir,
  ampreStagingDir,
  ensurePrivateDir,
  timestampDirName,
} from "./paths.js";
import { sha256File } from "./hash.js";
import { readJsonl } from "./jsonl.js";
import { fetchEligibleCount, createAmpreCounter } from "./replication.js";
import {
  CLASSIFICATION_TEXT_FIELDS,
  REQUIRED_DATASET_FIELDS,
  datasetFieldList,
  isPopulated,
} from "./records.js";
import {
  RESTRICTED_FILE,
  loadOrCreateKey,
  openRestricted,
} from "./restrictedStore.js";

function coverageTable(counts, total) {
  return datasetFieldList().map((field) => {
    const populated = counts[field] || 0;
    const missing = total - populated;
    return {
      field,
      populated,
      missing,
      coverage: total ? Number(((populated / total) * 100).toFixed(2)) : 0,
    };
  });
}

export async function inspectDataset(directory, { keyFile, requireProtected = false } = {}) {
  const file = path.join(directory, "properties.jsonl");
  const manifestPath = path.join(directory, "manifest.json");
  const restrictedPath = path.join(directory, RESTRICTED_FILE);
  const errors = [];
  const pushError = (message) => {
    if (errors.length < 20) errors.push(message);
  };
  if (!fs.existsSync(file)) errors.push("properties.jsonl is missing");
  if (!fs.existsSync(manifestPath)) errors.push("manifest.json is missing");
  if (errors.length) return { ok: false, errors };

  const manifest = JSON.parse(await fs.promises.readFile(manifestPath, "utf8"));
  if (!manifest.complete) errors.push("Download is not marked complete.");
  if (manifest.failedCount) errors.push(`${manifest.failedCount} failed records are unresolved.`);
  const checksum = await sha256File(file);
    if (checksum !== manifest.checksum) pushError("Checksum does not match the manifest.");
  if ((manifest.droppedFields || []).some((name) => CRITICAL_CLASSIFICATION_FIELDS.includes(name))) {
    pushError("A critical classification field was dropped.");
  }

  const counts = Object.fromEntries(datasetFieldList().map((field) => [field, 0]));
  const keys = new Map();
  let records = 0;
  let invalid = 0;
  let missingRequired = 0;
  let duplicates = 0;
  for await (const row of readJsonl(file)) {
    if (row.error || !row.value) {
      invalid += 1;
      continue;
    }
    records += 1;
    const key = row.value.ListingKey;
    if (!key || typeof key !== "string") missingRequired += 1;
    else if (keys.has(key)) duplicates += 1;
    else keys.set(key, String(row.value.ModificationTimestamp || ""));
    for (const field of REQUIRED_DATASET_FIELDS) {
      if (field === "ListingKey") continue;
      if (row.value[field] == null || row.value[field] === "") missingRequired += 1;
    }
    for (const field of datasetFieldList()) {
      if (isPopulated(row.value[field])) counts[field] += 1;
    }
    for (const field of Object.keys(row.value)) {
      if (isRestrictedField(field)) pushError(`${field} was persisted in the public file.`);
    }
  }
  if (invalid) errors.push(`${invalid} invalid JSON lines.`);
  if (missingRequired) errors.push(`${missingRequired} missing required values.`);
  if (duplicates) errors.push(`${duplicates} duplicate listing keys.`);
  if (records !== keys.size) errors.push("Unique ListingKeys do not match the record count.");
  if (manifest.uniqueListingKeys != null && manifest.uniqueListingKeys !== keys.size) {
    errors.push(`Manifest unique count ${manifest.uniqueListingKeys} != ${keys.size}`);
  }

  const protectedRequired = requireProtected || manifest.privateRemarksStored === true || manifest.enriched === true;
  let protectedRecords = 0;
  let recoveredPopulated = 0;
  let restrictedChecksum = "";
  if (protectedRequired) {
    if (!fs.existsSync(restrictedPath)) pushError("Encrypted restricted input file is missing.");
    else {
      restrictedChecksum = await sha256File(restrictedPath);
      if (manifest.restrictedChecksum && manifest.restrictedChecksum !== restrictedChecksum) {
        pushError("Encrypted file checksum does not match the manifest.");
      }
      let key;
      try {
        key = loadOrCreateKey(keyFile, { allowCreate: false });
      } catch (error) {
        errors.push(error.message);
        key = null;
      }
      if (key) {
        const seen = new Set();
        for await (const row of readJsonl(restrictedPath)) {
          if (row.error || !row.value?.ListingKey) {
            pushError("Protected input file contains an unreadable record.");
            continue;
          }
          if (seen.has(row.value.ListingKey)) pushError("Protected input file contains a duplicate listing.");
          seen.add(row.value.ListingKey);
          protectedRecords += 1;
          if (!keys.has(row.value.ListingKey)) pushError("Protected input has no matching public listing.");
          else if (keys.get(row.value.ListingKey) !== String(row.value.revision || "")) {
            pushError("Protected revision does not match the public listing.");
          }
          try {
            const opened = openRestricted(key, row.value);
            if (typeof opened.PrivateRemarks === "string" && opened.PrivateRemarks.trim()) recoveredPopulated += 1;
          } catch (error) {
            pushError(error.message);
          }
        }
        for (const keyName of keys.keys()) {
          if (!seen.has(keyName)) pushError("A public listing is missing its protected input.");
        }
        if (manifest.privateRoundTrip?.recoveredPopulated != null
          && manifest.privateRoundTrip.recoveredPopulated !== recoveredPopulated) {
          pushError("Recovered private remark count does not match the manifest.");
        }
      }
    }
  }

  const publicCoverage = coverageTable(counts, records);
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    errorCount: errors.length,
    directory,
    records,
    uniqueListingKeys: keys.size,
    checksum,
    restrictedChecksum,
    manifest,
    enriched: Boolean(manifest.enriched),
    privateRemarksStored: Boolean(manifest.privateRemarksStored),
    protectedRecords,
    recoveredPopulated,
    coverage: publicCoverage,
    classificationFieldCoverage: publicCoverage.filter((row) =>
      CLASSIFICATION_TEXT_FIELDS.includes(row.field)
    ),
    publicFieldCount: publicFieldNames().length,
  };
}

async function promote(stagingDir) {
  ensurePrivateDir(ampreArchiveRoot);
  ensurePrivateDir(path.dirname(ampreCurrentDir));
  const archive = path.join(ampreArchiveRoot, timestampDirName());
  if (fs.existsSync(ampreCurrentDir)) {
    await fs.promises.rename(ampreCurrentDir, archive);
  }
  try {
    await fs.promises.rename(stagingDir, ampreCurrentDir);
  } catch (error) {
    if (!fs.existsSync(ampreCurrentDir) && fs.existsSync(archive)) {
      await fs.promises.rename(archive, ampreCurrentDir);
    }
    throw error;
  }
  const manifestPath = path.join(ampreCurrentDir, "manifest.json");
  const manifest = JSON.parse(await fs.promises.readFile(manifestPath, "utf8"));
  manifest.promoted = true;
  manifest.promotedAt = new Date().toISOString();
  await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return ampreCurrentDir;
}

export async function validateAmpreDataset({ promoteStaging = true, reconcile = true } = {}) {
  const stagingManifest = path.join(ampreStagingDir, "manifest.json");
  const useStaging = fs.existsSync(stagingManifest);
  const directory = useStaging ? ampreStagingDir : ampreCurrentDir;
  const inspection = await inspectDataset(directory, { requireProtected: false });
  if (inspection.manifest?.enriched || inspection.manifest?.privateRemarksStored) {
    const again = await inspectDataset(directory, { requireProtected: true });
    inspection.ok = again.ok;
    inspection.errors = again.errors;
    inspection.protectedRecords = again.protectedRecords;
    inspection.recoveredPopulated = again.recoveredPopulated;
    inspection.restrictedChecksum = again.restrictedChecksum;
  }
  if (!inspection.ok) {
    return { ...inspection, promoted: false, mongoCleared: false };
  }

  let liveCount = null;
  let apiCalls = 0;
  if (reconcile) {
    const counter = createAmpreCounter();
    liveCount = await fetchEligibleCount(counter);
    apiCalls = counter.calls;
    const tolerance = Math.max(250, Math.round(liveCount * 0.01));
    const drift = Math.abs(inspection.uniqueListingKeys - liveCount);
    if (drift > tolerance) {
      inspection.ok = false;
      inspection.errors.push(
        `Eligible count ${liveCount} differs from the dataset ${inspection.uniqueListingKeys} by ${drift}, above the tolerance of ${tolerance}.`
      );
    }
  }

  let promoted = false;
  if (inspection.ok && promoteStaging && useStaging) {
    const currentManifestPath = path.join(ampreCurrentDir, "manifest.json");
    if (fs.existsSync(currentManifestPath)) {
      const current = JSON.parse(await fs.promises.readFile(currentManifestPath, "utf8"));
      if (current.enriched && !inspection.manifest?.enriched) {
        inspection.ok = false;
        inspection.errors.push("Refusing to replace an enriched dataset with a public-only staging download.");
        return { ...inspection, promoted: false, mongoCleared: false, apiCalls, liveEligibleCount: liveCount };
      }
    }
    await promote(ampreStagingDir);
    promoted = true;
  }
  return {
    ...inspection,
    liveEligibleCount: liveCount,
    apiCalls,
    promoted,
    mongoCleared: false,
    privateRemarksStored: Boolean(inspection.privateRemarksStored),
    completeEnrichedRun: Boolean(inspection.enriched && inspection.privateRemarksStored && inspection.recoveredPopulated > 0),
  };
}

export function assertCurrentDataset({ requireProtected = false, directory = ampreCurrentDir } = {}) {
  const manifestPath = path.join(directory, "manifest.json");
  if (!fs.existsSync(path.join(directory, "properties.jsonl"))) {
    throw new Error("The current local dataset is missing. Validate a completed download first.");
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!manifest.complete || (directory === ampreCurrentDir && !manifest.promoted)) {
    throw new Error("The current dataset has not been validated and promoted.");
  }
  if (requireProtected && (!manifest.privateRemarksStored || !fs.existsSync(path.join(directory, RESTRICTED_FILE)))) {
    throw new Error("Protected inputs were not retained for this dataset.");
  }
  return manifest;
}
