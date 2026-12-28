/**
 * Initial eligible-inventory download into a staging JSONL file.
 * The current dataset is not replaced here. Validation promotes it.
 */

import fs from "fs";
import path from "path";
import { classificationConfig } from "../../config/classificationConfig.js";
import {
  ampreStagingDir,
  downloadLockPath,
  ensurePrivateDir,
} from "./paths.js";
import { sha256File } from "./hash.js";
import { compactJsonl, lastJsonlRecord } from "./jsonl.js";
import { splitFeedRecord } from "./records.js";
import { assertCriticalSelection } from "../../config/datasetFields.js";
import { timestampDirName } from "./paths.js";
import {
  RESTRICTED_FILE,
  loadOrCreateKey,
  sealRestricted,
} from "./restrictedStore.js";
import {
  ampreGet,
  buildReplicationQuery,
  createAmpreCounter,
  cursorFromRecord,
  fetchEligibleCount,
  initialCursor,
  resolveFeedFields,
} from "./replication.js";

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = String(Math.floor(total / 3600)).padStart(2, "0");
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

function printProgress(state) {
  const done = state.downloaded;
  const total = state.initialEligibleCount;
  const remaining = Number.isFinite(total) ? Math.max(0, total - done) : null;
  const progress = Number.isFinite(total) && total > 0 ? ((Math.min(done, total) / total) * 100).toFixed(2) : "n/a";
  const elapsed = Date.now() - state.startedMs;
  const rate = done > 0 ? elapsed / done : 0;
  const eta = remaining == null ? "n/a" : formatDuration(rate * remaining);
  const lines = [
    "",
    "AMPRE DATASET DOWNLOAD",
    `Total eligible properties: ${Number.isFinite(total) ? total : "unavailable"}`,
    `Downloaded: ${done}`,
    `Remaining: ${remaining == null ? "unavailable" : remaining}`,
    `Current batch: ${state.batch}`,
    `Progress: ${progress}${progress === "n/a" ? "" : "%"}`,
    `Duplicate records: ${state.duplicates}`,
    `Failed records: ${state.failed}`,
    `Elapsed time: ${formatDuration(elapsed)}`,
    `Estimated remaining time: ${eta}`,
  ];
  process.stderr.write(`${lines.join("\n")}\n`);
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
      throw new Error("Another dataset download is already running.");
    }
  }
  await fs.promises.writeFile(downloadLockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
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

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export async function downloadAmpreDataset({ resume = false } = {}) {
  ensurePrivateDir(ampreStagingDir);
  const propertiesPath = path.join(ampreStagingDir, "properties.jsonl");
  const checkpointPath = path.join(ampreStagingDir, "checkpoint.json");
  const manifestPath = path.join(ampreStagingDir, "manifest.json");
  const existingManifest = readJson(manifestPath, null);
  if (existingManifest?.complete && !existingManifest.promoted) {
    return {
      alreadyDownloaded: true,
      directory: ampreStagingDir,
      manifest: existingManifest,
      apiCalls: 0,
      nextCommand: "npm run dataset:validate",
    };
  }
  const checkpoint = readJson(checkpointPath, null);
  if (resume && !checkpoint && !fs.existsSync(propertiesPath)) {
    throw new Error("No download checkpoint exists to resume.");
  }

  await acquireLock();
  const counter = createAmpreCounter();
  const startedMs = Date.now();
  let stop = false;
  const onStop = () => {
    stop = true;
  };
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);

  const state = {
    startedMs,
    initialEligibleCount: checkpoint?.initialEligibleCount ?? null,
    downloaded: checkpoint?.downloaded || 0,
    duplicates: checkpoint?.duplicates || 0,
    failed: checkpoint?.failed || 0,
    batch: checkpoint?.batch || 0,
    seen: new Set(checkpoint?.recentKeysHint || []),
  };

  try {
    if (!Number.isFinite(state.initialEligibleCount)) {
      state.initialEligibleCount = await fetchEligibleCount(counter);
    }
    const resolved = checkpoint?.fields?.length
      ? {
          fields: checkpoint.fields,
          dropped: checkpoint.droppedFields || [],
          orderby: checkpoint.orderby || "ModificationTimestamp asc,ListingKey asc",
        }
      : await resolveFeedFields(counter);
    const fields = resolved.fields;
    assertCriticalSelection(fields);
    const dropped = resolved.dropped;
    const generation = checkpoint?.generation || `download-${timestampDirName()}`;
    const restrictedPath = path.join(ampreStagingDir, RESTRICTED_FILE);
    const key = classificationConfig.retainPrivateRemarks
      ? loadOrCreateKey(undefined, { allowCreate: !fs.existsSync(restrictedPath) })
      : null;
    let cursor = checkpoint?.cursor || initialCursor();
    let orderby = checkpoint?.orderby || resolved.orderby;
    let top = checkpoint?.top || classificationConfig.datasetBatchSize;
    if (checkpoint?.bytes != null && fs.existsSync(propertiesPath)) {
      await fs.promises.truncate(propertiesPath, checkpoint.bytes);
    }
    if (checkpoint?.restrictedBytes != null && fs.existsSync(restrictedPath)) {
      await fs.promises.truncate(restrictedPath, checkpoint.restrictedBytes);
    }
    if (!checkpoint && fs.existsSync(propertiesPath)) {
      const last = await lastJsonlRecord(propertiesPath);
      if (last?.ListingKey && last.ModificationTimestamp) cursor = cursorFromRecord(last);
    }
    const seen = new Set();
    if (fs.existsSync(propertiesPath)) {
      const { readJsonl } = await import("./jsonl.js");
      for await (const row of readJsonl(propertiesPath)) {
        if (row.value?.ListingKey) seen.add(row.value.ListingKey);
      }
    }
    state.seen = seen;
    state.downloaded = seen.size;

    const saveCheckpoint = async (extra = {}) => {
      const bytes = fs.existsSync(propertiesPath) ? (await fs.promises.stat(propertiesPath)).size : 0;
      const body = {
        cursor,
        orderby,
        top,
        bytes,
        restrictedBytes: fs.existsSync(restrictedPath) ? (await fs.promises.stat(restrictedPath)).size : 0,
        generation,
        downloaded: state.seen.size,
        duplicates: state.duplicates,
        failed: state.failed,
        batch: state.batch,
        fields,
        droppedFields: dropped,
        initialEligibleCount: state.initialEligibleCount,
        ...extra,
      };
      await fs.promises.writeFile(checkpointPath, JSON.stringify(body), { mode: 0o600 });
    };

    while (!stop) {
      let page;
      try {
        const query = buildReplicationQuery({ cursor, fields, top, orderby });
        page = await ampreGet(query, { counter });
      } catch (error) {
        if (orderby.includes(" asc") && error.status === 400) {
          orderby = "ModificationTimestamp,ListingKey";
          continue;
        }
        if (top > 250) {
          top = Math.max(250, Math.floor(top / 2));
          await saveCheckpoint();
          continue;
        }
        await saveCheckpoint();
        throw error;
      }
      const rows = Array.isArray(page.body?.value) ? page.body.value : [];
      state.batch += 1;
      let chunk = "";
      let restrictedChunk = "";
      for (const raw of rows) {
        const parts = splitFeedRecord(raw, fields);
        const record = parts.publicRecord;
        if (!record.ListingKey || !record.ModificationTimestamp) {
          state.failed += 1;
          continue;
        }
        if (state.seen.has(record.ListingKey)) state.duplicates += 1;
        else state.seen.add(record.ListingKey);
        chunk += `${JSON.stringify(record)}\n`;
        if (key) {
          restrictedChunk += `${JSON.stringify(sealRestricted(key, {
            listingKey: record.ListingKey,
            revision: String(record.ModificationTimestamp),
            generation,
            values: parts.restricted,
          }))}\n`;
        }
        cursor = cursorFromRecord(record);
      }
      if (chunk) await fs.promises.appendFile(propertiesPath, chunk, { mode: 0o600 });
      if (restrictedChunk) await fs.promises.appendFile(restrictedPath, restrictedChunk, { mode: 0o600 });
      state.downloaded = state.seen.size;
      await saveCheckpoint();
      printProgress(state);
      if (rows.length < top) break;
    }

    if (stop) {
      return {
        complete: false,
        interrupted: true,
        directory: ampreStagingDir,
        apiCalls: counter.calls,
        downloaded: state.seen.size,
        duplicates: state.duplicates,
        failed: state.failed,
      };
    }

    const compacted = state.duplicates > 0 && fs.existsSync(propertiesPath)
      ? await compactJsonl(propertiesPath)
      : { records: state.seen.size, dropped: 0 };
    const checksum = fs.existsSync(propertiesPath) ? await sha256File(propertiesPath) : "";
    const finished = new Date();
    const manifest = {
      source: "AMPRE",
      downloadStartedAt: new Date(startedMs).toISOString(),
      downloadCompletedAt: finished.toISOString(),
      initialEligibleCount: state.initialEligibleCount,
      downloadedCount: compacted.records,
      uniqueListingKeys: compacted.records,
      duplicateCount: state.duplicates,
      duplicatesRemovedByCompaction: compacted.dropped,
      failedCount: state.failed,
      complete: true,
      promoted: false,
      checksum,
      restrictedChecksum: fs.existsSync(restrictedPath) ? await sha256File(restrictedPath) : "",
      fields,
      droppedFields: dropped,
      generation,
      privateRemarksStored: Boolean(key),
      cursor,
      apiCalls: counter.calls,
      durationMs: Date.now() - startedMs,
      orderby,
    };
    await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    return {
      complete: true,
      directory: ampreStagingDir,
      manifest,
      apiCalls: counter.calls,
      durationMs: manifest.durationMs,
    };
  } finally {
    process.off("SIGINT", onStop);
    process.off("SIGTERM", onStop);
    await releaseLock();
  }
}
