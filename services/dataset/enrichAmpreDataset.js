/**
 * Backfill restricted classification inputs onto the promoted dataset.
 * Unchanged public records stay on disk. Private text is encrypted immediately
 * and is never written to the public file, checkpoints or logs.
 */

import fs from "fs";
import path from "path";
import { classificationConfig } from "../../config/classificationConfig.js";
import {
  CRITICAL_CLASSIFICATION_FIELDS,
  DATASET_FIELDS,
  assertCriticalSelection,
  blankFieldCoverage,
  isRestrictedField,
  observeField,
  probeFieldNames,
  publicFieldNames,
  supplementalPublicFieldNames,
} from "../../config/datasetFields.js";
import {
  ampreArchiveRoot,
  ampreCurrentDir,
  ampreEnrichStagingDir,
  downloadLockPath,
  ensurePrivateDir,
  timestampDirName,
} from "./paths.js";
import { sha256File } from "./hash.js";
import { compactJsonl, readJsonl } from "./jsonl.js";
import { splitFeedRecord } from "./records.js";
import { assertCurrentDataset, inspectDataset } from "./validateAmpreDataset.js";
import {
  ampreGet,
  buildReplicationQuery,
  createAmpreCounter,
  cursorFromRecord,
  escapeODataString,
  fetchEligibleCount,
  initialCursor,
  resolveFeedFields,
  unsupportedField,
} from "./replication.js";
import {
  RESTRICTED_FILE,
  loadOrCreateKey,
  openRestricted,
  rewriteRestrictedFile,
  sealRestricted,
} from "./restrictedStore.js";

export function enrichmentAction(known, previousTimestamp, scannedTimestamp) {
  if (!known) return "fetch";
  if (String(previousTimestamp) !== String(scannedTimestamp)) return "fetch";
  return "reuse";
}

export function applyExtra(record, extra) {
  const next = { ...record };
  for (const [name, value] of Object.entries(extra || {})) {
    if (!isRestrictedField(name)) next[name] = value;
  }
  for (const name of Object.keys(next)) {
    if (isRestrictedField(name)) delete next[name];
  }
  return next;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireLock() {
  ensurePrivateDir(path.dirname(downloadLockPath));
  if (fs.existsSync(downloadLockPath)) {
    const current = JSON.parse(await fs.promises.readFile(downloadLockPath, "utf8"));
    if (current.pid && current.pid !== process.pid && pidAlive(current.pid)) {
      throw new Error("Another dataset download or enrichment is already running.");
    }
  }
  await fs.promises.writeFile(
    downloadLockPath,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), kind: "enrich" }),
    { mode: 0o600 }
  );
}

async function releaseLock() {
  if (!fs.existsSync(downloadLockPath)) return;
  try {
    const current = JSON.parse(await fs.promises.readFile(downloadLockPath, "utf8"));
    if (current.pid === process.pid) await fs.promises.unlink(downloadLockPath);
  } catch {
    // a crashed lock is replaced on the next run
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function metadataNames(counter) {
  try {
    const { body } = await ampreGet("/$metadata", { counter });
    const text = typeof body === "string" ? body : JSON.stringify(body || "");
    const names = new Set();
    for (const field of DATASET_FIELDS) {
      if (text.includes(`"${field.name}"`) || text.includes(`Name="${field.name}"`)) names.add(field.name);
    }
    return names;
  } catch {
    return null;
  }
}

function narrowFields(fullFields, previousFields) {
  const previous = new Set(previousFields || []);
  const narrow = ["ListingKey", "ModificationTimestamp"];
  for (const name of fullFields) {
    if (narrow.includes(name)) continue;
    if (isRestrictedField(name) || !previous.has(name)) narrow.push(name);
  }
  return narrow;
}

async function fetchByKeys(keys, fields, counter) {
  const found = new Map();
  let size = 20;
  let index = 0;
  while (index < keys.length) {
    const slice = keys.slice(index, index + size);
    const clause = slice.map((key) => `ListingKey eq '${escapeODataString(key)}'`).join(" or ");
    const filter = `(${classificationConfig.eligibilityFilter}) and (${clause})`;
    const query = `/Property?$select=${encodeURIComponent(fields.join(","))}&$filter=${encodeURIComponent(filter)}&$top=${slice.length}`;
    try {
      const page = await ampreGet(query, { counter });
      for (const raw of page.body?.value || []) {
        if (raw?.ListingKey) found.set(raw.ListingKey, raw);
      }
      index += slice.length;
    } catch (error) {
      if (size > 1 && (error.status === 400 || error.status === 414)) {
        size = Math.max(1, Math.floor(size / 2));
        continue;
      }
      throw error;
    }
  }
  return found;
}

async function countPrivateAvailability(counter) {
  const filter = `(${classificationConfig.eligibilityFilter}) and PrivateRemarks ne null`;
  const query = `/Property?$select=${encodeURIComponent("ListingKey,PrivateRemarks")}&$filter=${encodeURIComponent(filter)}&$top=1`;
  try {
    const page = await ampreGet(query, { counter });
    const row = page.body?.value?.[0];
    const populated = typeof row?.PrivateRemarks === "string" && row.PrivateRemarks.trim().length > 0;
    if (row) row.PrivateRemarks = undefined;
    return { supported: true, populatedSample: populated };
  } catch (error) {
    if (error.status === 400) return { supported: false, populatedSample: false };
    throw error;
  }
}

export async function enrichAmpreDataset({ keyFile } = {}) {
  const startedMs = Date.now();
  const currentManifest = assertCurrentDataset();
  const propertiesPath = path.join(ampreCurrentDir, "properties.jsonl");
  const checksum = await sha256File(propertiesPath);
  if (checksum !== currentManifest.checksum) {
    throw new Error("Current dataset checksum does not match its manifest. Enrichment stopped.");
  }
  if (currentManifest.enriched && currentManifest.privateRemarksStored) {
    const existing = await inspectDataset(ampreCurrentDir, { keyFile, requireProtected: true });
    if (existing.ok) {
      return {
        skipped: true,
        complete: true,
        enriched: true,
        apiCalls: 0,
        records: existing.records,
        recoveredPopulated: existing.recoveredPopulated,
        checksum: existing.checksum,
        restrictedChecksum: existing.restrictedChecksum,
        generation: currentManifest.generation,
        privateRemarksDemonstrated: existing.recoveredPopulated > 0,
      };
    }
  }

  await acquireLock();
  const stop = { requested: false };
  const onStop = () => { stop.requested = true; };
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);
  const counter = createAmpreCounter();
  try {
    ensurePrivateDir(ampreEnrichStagingDir);
    const stagingPublic = path.join(ampreEnrichStagingDir, "properties.jsonl");
    const stagingRestricted = path.join(ampreEnrichStagingDir, `${RESTRICTED_FILE}.partial`);
    const planPath = path.join(ampreEnrichStagingDir, "plan.jsonl");
    const checkpointPath = path.join(ampreEnrichStagingDir, "checkpoint.json");
    const checkpoint = fs.existsSync(checkpointPath) ? readJson(checkpointPath) : null;
    const generation = checkpoint?.generation || `enriched-${timestampDirName()}`;
    const initialEligibleCount = checkpoint?.initialEligibleCount || await fetchEligibleCount(counter);
    const names = checkpoint?.metadataNames || await metadataNames(counter);
    const resolved = checkpoint?.fullFields
      ? { fields: checkpoint.fullFields, dropped: checkpoint.droppedFields || [], orderby: checkpoint.orderby }
      : await resolveFeedFields(counter, { includeProbes: true });
    assertCriticalSelection(resolved.fields);
    const fullFields = resolved.fields;
    const narrow = checkpoint?.narrowFields || narrowFields(fullFields, currentManifest.fields);
    if (!narrow.includes("PrivateRemarks")) {
      const error = new Error("Critical classification field PrivateRemarks is not available from the feed.");
      error.code = "CRITICAL_FIELDS_DROPPED";
      error.stage = "ampre-select";
      throw error;
    }
    const metadata = names instanceof Set ? names : new Set(names || []);
    const unavailable = probeFieldNames()
      .filter((name) => !fullFields.includes(name))
      .map((name) => ({
        field: name,
        inMetadata: metadata.size ? metadata.has(name) : null,
        stage: "ampre-select",
      }));
    for (const name of CRITICAL_CLASSIFICATION_FIELDS) {
      if (!fullFields.includes(name)) {
        unavailable.push({ field: name, inMetadata: metadata.size ? metadata.has(name) : null, stage: "ampre-select" });
      }
    }

    const previous = new Map();
    for await (const row of readJsonl(propertiesPath)) {
      if (!row.value?.ListingKey) throw new Error("Current dataset contains an unreadable row. Enrichment stopped.");
      previous.set(row.value.ListingKey, String(row.value.ModificationTimestamp || ""));
    }

    const key = loadOrCreateKey(keyFile, { allowCreate: !fs.existsSync(stagingRestricted) && !checkpoint });
    if (checkpoint?.restrictedBytes != null && fs.existsSync(stagingRestricted)) {
      await fs.promises.truncate(stagingRestricted, checkpoint.restrictedBytes);
    }
    if (checkpoint?.planBytes != null && fs.existsSync(planPath)) {
      await fs.promises.truncate(planPath, checkpoint.planBytes);
    }
    const plan = new Map();
    if (fs.existsSync(planPath)) {
      for await (const row of readJsonl(planPath)) {
        if (row.value?.ListingKey) plan.set(row.value.ListingKey, row.value);
      }
    }
    let cursor = checkpoint?.cursor || initialCursor();
    const restrictedHandle = await fs.promises.open(stagingRestricted, "a");
    const planHandle = await fs.promises.open(planPath, "a");
    let batch = checkpoint?.batch || 0;
    let scanned = checkpoint?.scanned || plan.size;
    const supplemental = new Set(supplementalPublicFieldNames());

    const saveCheckpoint = async () => {
      await restrictedHandle.sync();
      await planHandle.sync();
      const body = {
        cursor,
        generation,
        fullFields,
        narrowFields,
        droppedFields: resolved.dropped,
        orderby: resolved.orderby,
        initialEligibleCount,
        metadataNames: [...metadata],
        batch,
        scanned,
        restrictedBytes: (await fs.promises.stat(stagingRestricted)).size,
        planBytes: (await fs.promises.stat(planPath)).size,
      };
      await fs.promises.writeFile(checkpointPath, JSON.stringify(body), { mode: 0o600 });
    };

    while (!stop.requested) {
      const query = buildReplicationQuery({
        cursor,
        fields: narrow,
        top: classificationConfig.datasetBatchSize,
        orderby: resolved.orderby || "ModificationTimestamp asc,ListingKey asc",
      });
      const page = await ampreGet(query, { counter });
      const rows = Array.isArray(page.body?.value) ? page.body.value : [];
      batch += 1;
      let restrictedChunk = "";
      let planChunk = "";
      for (const raw of rows) {
        if (!raw?.ListingKey || !raw.ModificationTimestamp) continue;
        const known = previous.has(raw.ListingKey);
        const action = enrichmentAction(known, previous.get(raw.ListingKey), raw.ModificationTimestamp);
        const parts = splitFeedRecord(raw, narrow);
        const extra = {};
        for (const name of Object.keys(parts.publicRecord)) {
          if (supplemental.has(name) || !(currentManifest.fields || []).includes(name)) {
            if (name !== "ListingKey" && name !== "ModificationTimestamp") extra[name] = parts.publicRecord[name];
          }
        }
        for (const name of Object.keys(extra)) {
          if (isRestrictedField(name)) throw new Error("Restricted text reached the public enrichment plan.");
        }
        const decision = {
          ListingKey: raw.ListingKey,
          ModificationTimestamp: String(raw.ModificationTimestamp),
          action,
          extra: action === "reuse" ? extra : undefined,
        };
        plan.set(raw.ListingKey, decision);
        planChunk += `${JSON.stringify(decision)}\n`;
        if (action === "reuse") {
          restrictedChunk += `${JSON.stringify(sealRestricted(key, {
            listingKey: raw.ListingKey,
            revision: String(raw.ModificationTimestamp),
            generation,
            values: parts.restricted,
          }))}\n`;
        }
        cursor = cursorFromRecord(raw);
        scanned += 1;
      }
      if (restrictedChunk) await restrictedHandle.write(restrictedChunk);
      if (planChunk) await planHandle.write(planChunk);
      await saveCheckpoint();
      process.stderr.write(`AMPRE enrichment batch ${batch}: scanned ${scanned}\n`);
      if (rows.length < classificationConfig.datasetBatchSize) break;
    }
    await restrictedHandle.close();
    await planHandle.close();
    if (stop.requested) {
      return { complete: false, interrupted: true, apiCalls: counter.calls, promoted: false };
    }

    const fetchKeys = [...plan.values()].filter((row) => row.action === "fetch").map((row) => row.ListingKey);
    const fetched = fetchKeys.length ? await fetchByKeys(fetchKeys, fullFields, counter) : new Map();
    const replacements = new Map();
    let fetchChunk = "";
    const fetchHandle = await fs.promises.open(stagingRestricted, "a");
    for (const listingKey of fetchKeys) {
      const raw = fetched.get(listingKey);
      if (!raw) {
        plan.delete(listingKey);
        continue;
      }
      const parts = splitFeedRecord(raw, fullFields);
      replacements.set(listingKey, parts.publicRecord);
      plan.set(listingKey, {
        ListingKey: listingKey,
        ModificationTimestamp: String(raw.ModificationTimestamp),
        action: "replace",
      });
      fetchChunk += `${JSON.stringify(sealRestricted(key, {
        listingKey,
        revision: String(raw.ModificationTimestamp),
        generation,
        values: parts.restricted,
      }))}\n`;
    }
    if (fetchChunk) await fetchHandle.write(fetchChunk);
    await fetchHandle.sync();
    await fetchHandle.close();
    if (fs.existsSync(stagingRestricted)) await compactJsonl(stagingRestricted);

    const finalPublic = `${stagingPublic}.next`;
    const output = fs.createWriteStream(finalPublic, { mode: 0o600 });
    const written = new Set();
    const coverage = blankFieldCoverage(fullFields);
    const writeRecord = async (record) => {
      for (const name of Object.keys(coverage)) {
        if (isRestrictedField(name)) continue;
        if (Object.prototype.hasOwnProperty.call(record, name)) observeField(coverage, name, record[name]);
        else observeField(coverage, name, undefined);
      }
      written.add(record.ListingKey);
      if (!output.write(`${JSON.stringify(record)}\n`)) {
        await new Promise((resolve) => output.once("drain", resolve));
      }
    };
    for await (const row of readJsonl(propertiesPath)) {
      const listingKey = row.value.ListingKey;
      const decision = plan.get(listingKey);
      if (!decision) continue;
      if (decision.action === "replace") {
        await writeRecord(replacements.get(listingKey));
      } else {
        await writeRecord(applyExtra(row.value, decision.extra));
      }
    }
    const additions = [...replacements.values()].filter((record) => !previous.has(record.ListingKey));
    additions.sort((left, right) => String(left.ModificationTimestamp).localeCompare(String(right.ModificationTimestamp))
      || String(left.ListingKey).localeCompare(String(right.ListingKey)));
    for (const record of additions) await writeRecord(record);
    await new Promise((resolve, reject) => output.end((error) => (error ? reject(error) : resolve())));
    await fs.promises.rename(finalPublic, stagingPublic);

    const envelopes = [];
    let recoveredPopulated = 0;
    for await (const row of readJsonl(stagingRestricted)) {
      if (!row.value?.ListingKey) throw new Error("Protected input file contains an unreadable record.");
      const revision = plan.get(row.value.ListingKey)?.ModificationTimestamp || "";
      if (!written.has(row.value.ListingKey) || String(row.value.revision) !== String(revision)) continue;
      const opened = openRestricted(key, row.value);
      envelopes.push(row.value);
      for (const name of Object.keys(row.value.fields || {})) {
        const presence = row.value.fields[name]?.presence;
        if (!coverage[name]) continue;
        coverage[name].requested += 1;
        coverage[name].stored += 1;
        coverage[name].recovered += 1;
        if (presence === "populated") {
          coverage[name].returned += 1;
          coverage[name].populated += 1;
        } else if (presence === "null") {
          coverage[name].returned += 1;
          coverage[name].null += 1;
        } else if (presence === "empty") {
          coverage[name].returned += 1;
          coverage[name].empty += 1;
        } else {
          coverage[name].absent += 1;
        }
        if (opened[name] === undefined && presence === "populated") {
          throw new Error("Protected input failed its round trip.");
        }
      }
      if (typeof opened.PrivateRemarks === "string" && opened.PrivateRemarks.trim()) recoveredPopulated += 1;
    }
    if (envelopes.length !== written.size) {
      throw new Error("Protected inputs do not match the enriched public listings. Promotion stopped.");
    }
    const finalRestricted = path.join(ampreEnrichStagingDir, RESTRICTED_FILE);
    await rewriteRestrictedFile(finalRestricted, envelopes);
    await fs.promises.unlink(stagingRestricted).catch(() => {});

    const privateProbe = await countPrivateAvailability(counter);
    if (privateProbe.populatedSample && recoveredPopulated === 0) {
      throw new Error("PrivateRemarks was returned by the feed but none were recovered. Promotion stopped.");
    }
    const endCount = await fetchEligibleCount(counter);
    const tolerance = Math.max(250, Math.round(endCount * 0.01));
    if (Math.abs(written.size - endCount) > tolerance) {
      throw new Error(`Eligible count ${endCount} differs from the enriched dataset ${written.size}. Promotion stopped.`);
    }

    const finished = new Date();
    const manifest = {
      source: "AMPRE",
      enriched: true,
      complete: true,
      promoted: false,
      generation,
      baselineChecksum: checksum,
      baselineRecords: previous.size,
      downloadStartedAt: currentManifest.downloadStartedAt || null,
      enrichmentStartedAt: new Date(startedMs).toISOString(),
      enrichmentCompletedAt: finished.toISOString(),
      initialEligibleCount,
      finalEligibleCount: endCount,
      downloadedCount: written.size,
      uniqueListingKeys: written.size,
      removedListings: previous.size - [...previous.keys()].filter((keyName) => written.has(keyName)).length,
      addedListings: additions.length,
      replacedListings: replacements.size - additions.length,
      duplicateCount: 0,
      failedCount: 0,
      checksum: await sha256File(stagingPublic),
      restrictedChecksum: await sha256File(finalRestricted),
      fields: fullFields,
      narrowFields: narrow,
      droppedFields: resolved.dropped || [],
      unavailableFields: unavailable,
      privateRemarksStored: true,
      privateRoundTrip: {
        stored: envelopes.length,
        recoveredPopulated,
      },
      fieldCoverage: coverage,
      cursor,
      orderby: resolved.orderby,
      apiCalls: counter.calls,
      durationMs: Date.now() - startedMs,
      privateFieldAccepted: true,
      privateNonNullProbe: privateProbe.supported ? "supported" : "unsupported",
    };
    await fs.promises.writeFile(
      path.join(ampreEnrichStagingDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { mode: 0o600 }
    );
    const inspection = await inspectDataset(ampreEnrichStagingDir, { keyFile, requireProtected: true });
    if (!inspection.ok) {
      throw new Error(`Enriched dataset failed validation. Promotion stopped. ${inspection.errors.join("; ")}`);
    }
    await promoteEnriched();
    return {
      skipped: false,
      complete: true,
      enriched: true,
      promoted: true,
      apiCalls: counter.calls,
      durationMs: manifest.durationMs,
      records: written.size,
      baselineRecords: previous.size,
      removedListings: manifest.removedListings,
      addedListings: manifest.addedListings,
      replacedListings: manifest.replacedListings,
      checksum: manifest.checksum,
      restrictedChecksum: manifest.restrictedChecksum,
      baselineChecksum: checksum,
      generation,
      recoveredPopulated,
      privateRemarksDemonstrated: recoveredPopulated > 0,
      fieldCoverage: coverage,
      unavailableFields: unavailable,
      droppedFields: manifest.droppedFields,
      privateNonNullProbe: manifest.privateNonNullProbe,
    };
  } finally {
    process.off("SIGINT", onStop);
    process.off("SIGTERM", onStop);
    await releaseLock();
  }
}

async function promoteEnriched() {
  ensurePrivateDir(ampreArchiveRoot);
  const archive = path.join(ampreArchiveRoot, `public-only-${timestampDirName()}`);
  await fs.promises.rename(ampreCurrentDir, archive);
  try {
    await fs.promises.rename(ampreEnrichStagingDir, ampreCurrentDir);
  } catch (error) {
    if (!fs.existsSync(ampreCurrentDir) && fs.existsSync(archive)) {
      await fs.promises.rename(archive, ampreCurrentDir);
    }
    throw error;
  }
  const manifestPath = path.join(ampreCurrentDir, "manifest.json");
  const manifest = readJson(manifestPath);
  manifest.promoted = true;
  manifest.promotedAt = new Date().toISOString();
  manifest.archivedPublicOnly = path.basename(archive);
  await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
}

export default enrichAmpreDataset;
