import crypto from "crypto";
import PropertyInventory from "../../models/PropertyInventory.js";
import { inventoryConfig } from "../../config/inventoryConfig.js";
import { createAmpreCounter } from "../dataset/replication.js";
import { fetchListingsByKeys, fetchListingByKey } from "./ampreBatch.js";
import { isEligibleListing, listingFromAmpre } from "./mapListing.js";
import {
  evaluateStatusEligibility,
  evaluateListingEligibility,
} from "./eligibility.js";
import {
  buildNormalizedJevInput,
  fingerprintJevInput,
  classifyWithJev,
} from "../classification/jevClassifier.js";
import {
  hasStoredJevClassification,
  saveJevClassification,
  markClassificationRetry,
} from "../classification/storeClassification.js";
import { getJevApiKey } from "../../config/jevClassificationConfig.js";

const EMPTY_STATS = {
  requested: 0,
  locked: 0,
  lightFetched: 0,
  unchanged: 0,
  refreshed: 0,
  reclassified: 0,
  deactivated: 0,
  failed: 0,
  skippedLocked: 0,
  ampreCalls: 0,
};

/**
 * Shared 24-hour verification cache.
 * Locks are stored on the property documents so concurrent page requests
 * do not issue duplicate AMPRE or Jev calls for the same expired keys.
 */
export function needsClassification(doc) {
  return Boolean(doc?.reclassifyPending) || !hasStoredJevClassification(doc);
}

export function hasBedroomSplit(doc) {
  const payload = doc?.payload;
  if (!payload || typeof payload !== "object") return false;
  return "BedroomsAboveGrade" in payload && "BedroomsBelowGrade" in payload;
}

export function isFresh(doc, now = Date.now()) {
  if (needsClassification(doc)) return false;
  if (!hasBedroomSplit(doc)) return false;
  if (!doc?.lastVerifiedAt) return false;
  return now - new Date(doc.lastVerifiedAt).getTime() < inventoryConfig.verifyTtlMs;
}

export function expiredListingKeys(docs, now = Date.now()) {
  return (docs || [])
    .filter((doc) => !isFresh(doc, now))
    .map((doc) => doc.listingKey)
    .filter(Boolean);
}

export async function acquireVerifyLocks(listingKeys, owner = crypto.randomUUID()) {
  const keys = [...new Set((listingKeys || []).filter(Boolean))];
  if (!keys.length) return { owner, locked: [] };

  const now = new Date();
  const until = new Date(now.getTime() + inventoryConfig.verifyLockMs);
  const locked = [];

  for (const listingKey of keys) {
    const doc = await PropertyInventory.findOneAndUpdate(
      {
        listingKey,
        $or: [
          { verifyLockUntil: null },
          { verifyLockUntil: { $lte: now } },
          { verifyLockOwner: owner },
        ],
      },
      {
        $set: {
          verifyLockUntil: until,
          verifyLockOwner: owner,
        },
      },
      { new: true }
    );
    if (doc) locked.push(listingKey);
  }

  return { owner, locked };
}

export async function releaseVerifyLocks(listingKeys, owner) {
  if (!listingKeys?.length || !owner) return;
  await PropertyInventory.updateMany(
    { listingKey: { $in: listingKeys }, verifyLockOwner: owner },
    { $set: { verifyLockUntil: null, verifyLockOwner: "" } }
  );
}

/**
 * Decide what a light AMPRE row means for a cached inventory document.
 * Status is checked before ModificationTimestamp.
 * Incomplete or missing responses never deactivate a listing.
 */
export function decideLightVerifyAction(existing, light) {
  if (!existing) return { action: "skip" };
  if (!light) return { action: "keep_incomplete" };

  const remoteTs = light.ModificationTimestamp
    ? new Date(light.ModificationTimestamp).getTime()
    : NaN;
  const localTs = existing.modificationTimestamp
    ? new Date(existing.modificationTimestamp).getTime()
    : NaN;
  const status = evaluateStatusEligibility(light);

  if (status.inactive) {
    return {
      action: "deactivate",
      status: status.standardStatus,
      mlsStatus: status.mlsStatus,
      remoteTs: Number.isFinite(remoteTs) ? new Date(remoteTs) : null,
    };
  }

  if (status.incomplete) {
    return { action: "full", status: status.standardStatus, mlsStatus: status.mlsStatus };
  }

  if (Number.isFinite(remoteTs) && Number.isFinite(localTs) && remoteTs === localTs) {
    return {
      action: "touch",
      status: status.standardStatus,
      mlsStatus: status.mlsStatus,
    };
  }

  return {
    action: "full",
    status: status.standardStatus,
    mlsStatus: status.mlsStatus,
  };
}

export function hasValidJevClassification(doc) {
  return hasStoredJevClassification(doc);
}

export function fingerprintFromAmpre(property) {
  try {
    return fingerprintJevInput(buildNormalizedJevInput(property));
  } catch {
    return "";
  }
}

async function persistInventoryDetails(mapped, extra = {}) {
  await PropertyInventory.updateOne(
    { listingKey: mapped.listingKey },
    { $set: { ...mapped, ...extra } },
    { upsert: true }
  );
}

async function markVerified(listingKey, now) {
  await PropertyInventory.updateOne(
    { listingKey },
    { $set: { lastVerifiedAt: now, reclassifyPending: false } }
  );
}

export async function hideInventoryListing(listingKey, now, fields = {}) {
  const patch = {
    isActive: false,
    isDisplayEligible: false,
    lastVerifiedAt: now,
    reclassifyPending: false,
  };
  if (fields.standardStatus) patch.standardStatus = fields.standardStatus;
  if (fields.mlsStatus) patch.mlsStatus = fields.mlsStatus;
  if (fields.modificationTimestamp) {
    patch.modificationTimestamp = fields.modificationTimestamp;
  }
  await PropertyInventory.updateOne({ listingKey }, { $set: patch });
}

function isRetryableLookup(status) {
  return !status || status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
}

async function resolveLightRow(listingKey, light, counter) {
  if (light) return { row: light, missing: false };
  const lookup = await fetchListingByKey(listingKey, { counter });
  if (lookup.status === 404) return { row: null, missing: true, gone: true };
  if (lookup.status === 200 && lookup.row) return { row: lookup.row, missing: false };
  if (isRetryableLookup(lookup.status) || lookup.incomplete) {
    return { row: null, missing: true, retry: true };
  }
  return { row: null, missing: true, retry: true };
}

async function applyFullVerification(listingKey, row, now, stats) {
  const mapped = listingFromAmpre(row);
  if (!mapped) {
    stats.failed += 1;
    return;
  }

  const eligibility = evaluateListingEligibility(row);
  if (eligibility.incomplete) {
    stats.failed += 1;
    return;
  }

  if (!eligibility.eligible || !isEligibleListing(row)) {
    mapped.isActive = false;
    mapped.isDisplayEligible = false;
    mapped.lastVerifiedAt = now;
    mapped.reclassifyPending = false;
    await persistInventoryDetails(mapped);
    stats.deactivated += 1;
    return;
  }

  const existing = await PropertyInventory.findOne({ listingKey }).lean();
  await persistInventoryDetails(mapped, {
    isActive: true,
    isDisplayEligible: true,
  });

  const previousCategory = existing?.classificationCategory || null;
  const fingerprint = fingerprintFromAmpre(row);
  if (
    hasStoredJevClassification(existing) &&
    fingerprint &&
    fingerprint === existing.inputFingerprint &&
    !existing.reclassifyPending
  ) {
    await markVerified(listingKey, now);
    stats.refreshed += 1;
    return;
  }

  const saved = await classifyWithJev(row, {
    existing,
    live: true,
    apiKey: getJevApiKey(),
  });

  if (saved?.failed || saved?.liveBlocked) {
    await markClassificationRetry(listingKey);
    stats.failed += 1;
    return;
  }

  if (saved?.skipped) {
    await hideInventoryListing(listingKey, now, {
      standardStatus: mapped.standardStatus,
      mlsStatus: mapped.mlsStatus,
    });
    stats.deactivated += 1;
    return;
  }

  if (!saved?.reused) {
    await saveJevClassification(listingKey, saved);
  }
  await markVerified(listingKey, now);
  stats.refreshed += 1;
  const nextCategory = saved?.category ?? previousCategory;
  if (saved?.reused !== true || nextCategory !== previousCategory) {
    stats.reclassified += 1;
  }
}

/**
 * Verify expired keys in one AMPRE light call, then full-fetch changed rows.
 * Missing keys from a successful batch are looked up individually.
 * Reclassify with Jev only when the listing is still eligible and the stored
 * fingerprint is missing or different. API failures leave existing data untouched.
 */
export async function verifyListingKeys(listingKeys, { counter } = {}) {
  const keys = [...new Set((listingKeys || []).filter(Boolean))];
  const stats = { ...EMPTY_STATS, requested: keys.length };
  if (!keys.length) return stats;

  const ampreCounter = counter || createAmpreCounter();
  const { owner, locked } = await acquireVerifyLocks(keys);
  stats.locked = locked.length;
  stats.skippedLocked = keys.length - locked.length;
  if (!locked.length) return stats;

  try {
    let lightRows;
    try {
      lightRows = await fetchListingsByKeys(locked, {
        select: inventoryConfig.lightSelect,
        counter: ampreCounter,
      });
    } catch {
      stats.failed += locked.length;
      return stats;
    }

    stats.lightFetched = lightRows.length;
    const byKey = new Map(lightRows.map((row) => [String(row.ListingKey), row]));
    const needFull = [];
    const now = new Date();

    for (const listingKey of locked) {
      const existing = await PropertyInventory.findOne({ listingKey }).lean();
      if (!existing) continue;

      const resolved = await resolveLightRow(listingKey, byKey.get(listingKey), ampreCounter);
      if (resolved.gone) {
        await hideInventoryListing(listingKey, now, {
          standardStatus: existing.standardStatus,
          mlsStatus: existing.mlsStatus,
        });
        stats.deactivated += 1;
        continue;
      }
      if (resolved.retry || resolved.missing) {
        stats.failed += 1;
        continue;
      }

      const decision = decideLightVerifyAction(existing, resolved.row);
      if (decision.action === "keep_incomplete") {
        stats.failed += 1;
        continue;
      }

      if (decision.action === "deactivate") {
        await hideInventoryListing(listingKey, now, {
          standardStatus: decision.status,
          mlsStatus: decision.mlsStatus,
          modificationTimestamp: decision.remoteTs || existing.modificationTimestamp,
        });
        stats.deactivated += 1;
        continue;
      }

      if (decision.action === "touch") {
        if (needsClassification(existing) || !hasBedroomSplit(existing)) {
          needFull.push(listingKey);
          continue;
        }
        await PropertyInventory.updateOne(
          { listingKey },
          {
            $set: {
              lastVerifiedAt: now,
              standardStatus: decision.status,
              mlsStatus: decision.mlsStatus,
            },
          }
        );
        stats.unchanged += 1;
        continue;
      }

      needFull.push(listingKey);
    }

    if (needFull.length) {
      let fullRows;
      try {
        fullRows = await fetchListingsByKeys(needFull, {
          select: inventoryConfig.fullSelect,
          counter: ampreCounter,
        });
      } catch {
        stats.failed += needFull.length;
        return stats;
      }

      const fullByKey = new Map(
        fullRows.map((row) => [String(row.ListingKey), row])
      );

      for (const listingKey of needFull) {
        let row = fullByKey.get(listingKey);
        if (!row) {
          const lookup = await fetchListingByKey(listingKey, { counter: ampreCounter });
          if (lookup.status === 404) {
            await hideInventoryListing(listingKey, now);
            stats.deactivated += 1;
            continue;
          }
          if (lookup.status === 200 && lookup.row) {
            row = lookup.row;
          } else {
            stats.failed += 1;
            continue;
          }
        }

        await applyFullVerification(listingKey, row, now, stats);
      }
    }
  } catch {
    stats.failed += locked.length;
  } finally {
    await releaseVerifyLocks(locked, owner);
    stats.ampreCalls = ampreCounter.calls;
  }

  return stats;
}

export async function verifyDocuments(docs, options = {}) {
  const keys = expiredListingKeys(docs);
  if (!keys.length) {
    return { ...EMPTY_STATS };
  }
  return verifyListingKeys(keys, options);
}

export default {
  isFresh,
  expiredListingKeys,
  decideLightVerifyAction,
  acquireVerifyLocks,
  releaseVerifyLocks,
  verifyListingKeys,
  verifyDocuments,
  hasValidJevClassification,
  needsClassification,
  fingerprintFromAmpre,
  hideInventoryListing,
};
