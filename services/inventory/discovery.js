import ClassificationSyncState from "../../models/ClassificationSyncState.js";
import PropertyInventory from "../../models/PropertyInventory.js";
import { inventoryConfig } from "../../config/inventoryConfig.js";
import { createAmpreCounter } from "../dataset/replication.js";
import { fetchDiscoveryBatch } from "./ampreBatch.js";
import { listingFromAmpre } from "./mapListing.js";
import { evaluateListingEligibility } from "./eligibility.js";
import { hasStoredJevClassification } from "../classification/storeClassification.js";
import { fingerprintFromAmpre } from "./verify.js";

const JOB = inventoryConfig.discoveryJob;

export async function getDiscoveryState() {
  let state = await ClassificationSyncState.findOne({ jobName: JOB });
  if (!state) {
    state = await ClassificationSyncState.create({
      jobName: JOB,
      checkpointTimestamp: new Date("1970-01-01T00:00:00Z"),
      checkpointListingKey: "0",
    });
  }
  return state;
}

export async function tryAcquireDiscoveryLock() {
  const staleBefore = new Date(Date.now() - inventoryConfig.discoveryLockMs);
  return ClassificationSyncState.findOneAndUpdate(
    {
      jobName: JOB,
      $or: [
        { isRunning: false },
        { isRunning: true, runningStartedAt: { $lt: staleBefore } },
        { isRunning: true, runningStartedAt: null },
      ],
    },
    {
      $set: {
        isRunning: true,
        runningStartedAt: new Date(),
        lastAttemptAt: new Date(),
      },
    },
    { new: true, upsert: true }
  );
}

export async function releaseDiscoveryLock(patch = {}) {
  await ClassificationSyncState.findOneAndUpdate(
    { jobName: JOB },
    {
      $set: {
        isRunning: false,
        runningStartedAt: null,
        ...patch,
      },
    }
  );
}

/**
 * Request-triggered incremental discovery.
 * Processes a bounded number of batches and advances the checkpoint only after
 * each batch is persisted. Safe to call without awaiting on a page request.
 */
export async function runDiscoveryOnce({
  maxBatches = 1,
  top = inventoryConfig.discoveryBatchSize,
  counter,
} = {}) {
  const lock = await tryAcquireDiscoveryLock();
  if (!lock || !lock.isRunning) {
    return { started: false, reason: "locked" };
  }

  const ampreCounter = counter || createAmpreCounter();
  const stats = {
    started: true,
    batches: 0,
    upserted: 0,
    deactivated: 0,
    ampreCalls: 0,
    complete: false,
  };

  try {
    let state = await getDiscoveryState();
    for (let i = 0; i < maxBatches; i += 1) {
      const cursor = {
        modificationTimestamp: state.checkpointTimestamp
          ? new Date(state.checkpointTimestamp).toISOString().replace(/\.\d{3}Z$/, "Z")
          : "1970-01-01T00:00:00Z",
        listingKey: state.checkpointListingKey || "0",
      };
      const rows = await fetchDiscoveryBatch(cursor, {
        top,
        select: inventoryConfig.fullSelect,
        eligibleOnly: false,
        counter: ampreCounter,
      });
      stats.batches += 1;
      if (!rows.length) {
        stats.complete = true;
        break;
      }

      for (const row of rows) {
        const mapped = listingFromAmpre(row);
        if (!mapped) continue;
        const eligibility = evaluateListingEligibility(row);
        if (eligibility.inactive) {
          mapped.isActive = false;
          mapped.isDisplayEligible = false;
          mapped.reclassifyPending = false;
          stats.deactivated += 1;
        } else if (eligibility.eligible) {
          mapped.isActive = true;
          mapped.isDisplayEligible = true;
          stats.upserted += 1;
        }
        const existing = await PropertyInventory.findOne({
          listingKey: mapped.listingKey,
        }).lean();
        if (!eligibility.eligible && !eligibility.inactive && existing) {
          mapped.isActive = existing.isActive;
          mapped.isDisplayEligible = existing.isDisplayEligible;
        }
        if (existing) {
          if (eligibility.eligible) {
            const fingerprint = fingerprintFromAmpre(row);
            if (
              !hasStoredJevClassification(existing) ||
              !fingerprint ||
              fingerprint !== existing.inputFingerprint
            ) {
              mapped.reclassifyPending = true;
            } else {
              mapped.reclassifyPending = false;
            }
          }
        } else {
          mapped.lastVerifiedAt = null;
          mapped.reclassifyPending = false;
        }
        await PropertyInventory.updateOne(
          { listingKey: mapped.listingKey },
          { $set: mapped },
          { upsert: true }
        );
      }

      const last = rows[rows.length - 1];
      state = await ClassificationSyncState.findOneAndUpdate(
        { jobName: JOB },
        {
          $set: {
            checkpointTimestamp: new Date(last.ModificationTimestamp),
            checkpointListingKey: String(last.ListingKey),
            lastBatchSize: rows.length,
            lastProcessedCount: (state.lastProcessedCount || 0) + rows.length,
            lastSuccessAt: new Date(),
            lastError: "",
          },
        },
        { new: true }
      );

      if (rows.length < top) {
        stats.complete = true;
        break;
      }
    }
  } catch (error) {
    await releaseDiscoveryLock({
      lastError: String(error?.message || error).slice(0, 400),
    });
    return { ...stats, started: true, error: String(error?.message || error) };
  }

  stats.ampreCalls = ampreCounter.calls;
  await releaseDiscoveryLock({
    lastSuccessAt: new Date(),
    lastError: "",
  });
  return stats;
}

/**
 * Fire-and-forget discovery for page requests after the 24h window.
 * Never blocks the caller beyond scheduling the work.
 */
export function scheduleDiscovery({ maxBatches = 1 } = {}) {
  setImmediate(() => {
    runDiscoveryOnce({ maxBatches }).catch(() => {});
  });
}

export async function shouldTriggerDiscovery(now = Date.now()) {
  const state = await getDiscoveryState();
  if (state.isRunning) return false;
  if (!state.lastSuccessAt) return true;
  return now - new Date(state.lastSuccessAt).getTime() >= inventoryConfig.verifyTtlMs;
}

export default {
  getDiscoveryState,
  tryAcquireDiscoveryLock,
  releaseDiscoveryLock,
  runDiscoveryOnce,
  scheduleDiscovery,
  shouldTriggerDiscovery,
};
