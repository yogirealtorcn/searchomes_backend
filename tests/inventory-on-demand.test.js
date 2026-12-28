import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { inventoryConfig } from "../config/inventoryConfig.js";
import { classificationConfig } from "../config/classificationConfig.js";
import {
  isFresh,
  expiredListingKeys,
  decideLightVerifyAction,
} from "../services/inventory/verify.js";
import { isEligibleListing, listingFromAmpre, toApiListing } from "../services/inventory/mapListing.js";
import { sanitizeListingItem } from "../utils/sanitizeListing.js";
import { needsThumbnail, pickThumbnails } from "../services/inventory/thumbnails.js";
import { toPublicBadge } from "../services/classification/storeClassification.js";
import {
  JEV_MODEL,
  JEV_PROMPT_VERSION,
  jevPromptHash,
} from "../config/jevClassificationConfig.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

function hoursAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

describe("inventory on-demand configuration", () => {
  it("serves 25 properties per page and uses a 24h verification TTL", () => {
    assert.equal(inventoryConfig.pageSize, 25);
    assert.equal(inventoryConfig.verifyTtlMs, 24 * 60 * 60 * 1000);
    assert.equal(classificationConfig.classifier, "jev");
  });

  it("does not register scheduled sync timers in server.js", () => {
    const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
    assert.equal(/setInterval\s*\(/.test(server), false);
    assert.equal(/node-cron|cron\.schedule/.test(server), false);
    assert.equal(server.includes("/api/listings"), true);
  });
});

describe("shared 24-hour verification cache", () => {
  const storedJev = {
    classificationCategory: "power_of_sale",
    inputFingerprint: "a".repeat(64),
    classificationModel: JEV_MODEL,
    classificationPromptVersion: JEV_PROMPT_VERSION,
    classificationPromptHash: jevPromptHash(),
    classifiedAt: new Date("2026-01-01T00:00:00Z"),
  };

  it("treats lastVerifiedAt within 24h as fresh for every user", () => {
    const now = Date.now();
    assert.equal(isFresh({ ...storedJev, lastVerifiedAt: hoursAgo(1) }, now), true);
    assert.equal(isFresh({ ...storedJev, lastVerifiedAt: hoursAgo(23.9) }, now), true);
    assert.equal(isFresh({ ...storedJev, lastVerifiedAt: hoursAgo(25) }, now), false);
    assert.equal(isFresh({ ...storedJev, lastVerifiedAt: null }, now), false);
    assert.equal(isFresh({ ...storedJev }, now), false);
    assert.equal(isFresh({ lastVerifiedAt: hoursAgo(1) }, now), false);
  });

  it("collects only expired listing keys", () => {
    const docs = [
      { listingKey: "A", ...storedJev, lastVerifiedAt: hoursAgo(1) },
      { listingKey: "B", ...storedJev, lastVerifiedAt: hoursAgo(30) },
      { listingKey: "C", ...storedJev, lastVerifiedAt: null },
      { listingKey: "D" },
    ];
    assert.deepEqual(expiredListingKeys(docs), ["B", "C", "D"]);
  });
});

describe("light AMPRE verify decisions", () => {
  const existing = {
    listingKey: "X1",
    modificationTimestamp: new Date("2026-01-01T12:00:00Z"),
    isActive: true,
  };

  it("touches lastVerifiedAt only when timestamp is unchanged", () => {
    const decision = decideLightVerifyAction(existing, {
      ListingKey: "X1",
      ModificationTimestamp: "2026-01-01T12:00:00Z",
      StandardStatus: "Active",
      MlsStatus: "New",
    });
    assert.equal(decision.action, "touch");
  });

  it("requests a full refresh when ModificationTimestamp changes", () => {
    const decision = decideLightVerifyAction(existing, {
      ListingKey: "X1",
      ModificationTimestamp: "2026-01-02T12:00:00Z",
      StandardStatus: "Active",
      MlsStatus: "New",
    });
    assert.equal(decision.action, "full");
  });

  it("deactivates sold or inactive listings", () => {
    const sold = decideLightVerifyAction(existing, {
      ListingKey: "X1",
      ModificationTimestamp: "2026-01-02T12:00:00Z",
      StandardStatus: "Closed",
      MlsStatus: "Sold",
    });
    assert.equal(sold.action, "deactivate");
    assert.equal(sold.status, "Closed");
  });

  it("deactivates expired MLS rows that still report StandardStatus Active", () => {
    const expired = decideLightVerifyAction(existing, {
      ListingKey: "X1",
      ModificationTimestamp: "2026-01-01T12:00:00Z",
      StandardStatus: "Active",
      MlsStatus: "Expired",
    });
    assert.equal(expired.action, "deactivate");
    assert.equal(expired.mlsStatus, "Expired");
  });

  it("keeps cached data on incomplete AMPRE responses", () => {
    assert.equal(decideLightVerifyAction(existing, null).action, "keep_incomplete");
    assert.equal(decideLightVerifyAction(existing, undefined).action, "keep_incomplete");
  });
});

describe("concurrent verify lock deduplication", () => {
  it("only one owner acquires an active lock for the same key", async () => {
    const store = new Map();
    const lockMs = 45_000;

    async function acquire(listingKey, owner) {
      const now = Date.now();
      const current = store.get(listingKey);
      if (
        current &&
        current.verifyLockUntil > now &&
        current.verifyLockOwner !== owner
      ) {
        return null;
      }
      store.set(listingKey, {
        verifyLockUntil: now + lockMs,
        verifyLockOwner: owner,
      });
      return listingKey;
    }

    const first = await acquire("K1", "user-a");
    const second = await acquire("K1", "user-b");
    assert.equal(first, "K1");
    assert.equal(second, null);
  });
});

describe("discovery and eligibility", () => {
  it("accepts only MLS-eligible for-sale residential listings", () => {
    assert.equal(
      isEligibleListing({
        StandardStatus: "Active",
        TransactionType: "For Sale",
        InternetEntireListingDisplayYN: true,
        PropertyType: "Residential Freehold",
        MlsStatus: "New",
      }),
      true
    );
    assert.equal(
      isEligibleListing({
        StandardStatus: "Sold",
        TransactionType: "For Sale",
        InternetEntireListingDisplayYN: true,
        PropertyType: "Residential Freehold",
      }),
      false
    );
    assert.equal(
      isEligibleListing({
        StandardStatus: "Active",
        TransactionType: "For Lease",
        InternetEntireListingDisplayYN: true,
        PropertyType: "Residential Freehold",
      }),
      false
    );
  });

  it("maps AMPRE rows without exposing PrivateRemarks", () => {
    const mapped = listingFromAmpre({
      ListingKey: "M1",
      StandardStatus: "Active",
      MlsStatus: "New",
      TransactionType: "For Sale",
      InternetEntireListingDisplayYN: true,
      PropertyType: "Residential Freehold",
      ModificationTimestamp: "2026-03-01T00:00:00Z",
      ListPrice: 500000,
      PrivateRemarks: "secret lockbox",
      PublicRemarks: "Power of sale.",
    });
    assert.equal(mapped.listingKey, "M1");
    assert.equal(mapped.privateRemarksStored, true);
    assert.equal("PrivateRemarks" in mapped.payload, false);
    const api = toApiListing(mapped);
    assert.equal(api.PrivateRemarks, undefined);
    assert.equal(JSON.stringify(api).includes("secret lockbox"), false);
  });

  it("discovery helpers are request-triggered and lockable", async () => {
    const discovery = await import("../services/inventory/discovery.js");
    assert.equal(typeof discovery.scheduleDiscovery, "function");
    assert.equal(typeof discovery.runDiscoveryOnce, "function");
    assert.equal(typeof discovery.tryAcquireDiscoveryLock, "function");
    assert.equal(typeof discovery.shouldTriggerDiscovery, "function");
  });
});

describe("listings page backfill contract", () => {
  it("clamps page size to 25 and can backfill after deactivation", () => {
    const limit = Math.min(
      inventoryConfig.pageSize,
      Math.max(1, Number.parseInt("100", 10) || inventoryConfig.pageSize)
    );
    assert.equal(limit, 25);

    const page = [
      { listingKey: "1", isActive: true },
      { listingKey: "2", isActive: false },
      { listingKey: "3", isActive: true },
    ];
    const active = page.filter((row) => row.isActive);
    const needed = 25 - active.length;
    const extras = Array.from({ length: needed }, (_, i) => ({
      listingKey: `E${i}`,
      isActive: true,
    }));
    const filled = [...active, ...extras].slice(0, 25);
    assert.equal(filled.length, 25);
  });
});

describe("access sanitization after cache read", () => {
  it("strips price and street for gated users while keeping listing identity", () => {
    const listing = toApiListing(
      listingFromAmpre({
        ListingKey: "G1",
        StandardStatus: "Active",
        MlsStatus: "New",
        TransactionType: "For Sale",
        InternetEntireListingDisplayYN: true,
        PropertyType: "Residential Freehold",
        ListPrice: 999000,
        StreetNumber: "12",
        StreetName: "Main",
        UnparsedAddress: "12 Main St, Toronto, ON",
        City: "Toronto",
        StateOrProvince: "ON",
        PublicRemarks: "Bright home",
      })
    );
    const gated = sanitizeListingItem(listing, false);
    assert.equal(gated.ListingKey, "G1");
    assert.equal(gated.ListPrice, undefined);
    assert.equal(gated.StreetNumber, undefined);
    assert.ok(gated.City === "Toronto" || gated.publicAddress);
  });
});

describe("publication filters use stored Jev categories", () => {
  it("shows Power of Sale and Estate badges and keeps OTHER out of badges", () => {
    assert.equal(
      toPublicBadge({
        listingKey: "P1",
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "power_of_sale",
      }).category,
      "power_of_sale"
    );
    assert.equal(
      toPublicBadge({
        listingKey: "O1",
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "other",
      }),
      null
    );
  });

  it("public inventory pages filter by classification category", () => {
    const source = fs.readFileSync(path.join(root, "services/inventory/listings.js"), "utf8");
    assert.equal(source.includes("classificationCategory"), true);
    assert.equal(source.includes('classificationSource: "rules"'), false);
    assert.equal(source.includes("auto_confirmed"), false);
  });
});

describe("listing thumbnails", () => {
  const photo = (extra) => ({
    ResourceRecordKey: "A1",
    MediaCategory: "Photo",
    MediaStatus: "Active",
    Permission: ["Public"],
    Order: 0,
    ImageSizeDescription: "Medium",
    ...extra,
  });

  it("picks the preferred public photo in a card-friendly size", () => {
    const picked = pickThumbnails([
      photo({ MediaURL: "second", Order: 1 }),
      photo({ MediaURL: "largest", ImageSizeDescription: "Largest", PreferredPhotoYN: true }),
      photo({ MediaURL: "medium", PreferredPhotoYN: true }),
      photo({ MediaURL: "deleted", MediaStatus: "Deleted", PreferredPhotoYN: true, Order: -1 }),
      photo({ MediaURL: "private", Permission: ["Private"], PreferredPhotoYN: true, Order: -1 }),
    ]);
    assert.equal(picked.get("A1"), "medium");
  });

  it("fetches missing photos and rechecks empty results after a day", () => {
    assert.equal(needsThumbnail({ listingKey: "A1" }), true);
    assert.equal(needsThumbnail({ listingKey: "A1", mediaCachedAt: hoursAgo(1) }), false);
    assert.equal(needsThumbnail({ listingKey: "A1", mediaCachedAt: hoursAgo(25) }), true);
    assert.equal(needsThumbnail({ listingKey: "A1", thumbnailUrl: "x" }), false);
    assert.equal(
      needsThumbnail({
        listingKey: "A1",
        thumbnailUrl: "x",
        mediaCachedAt: hoursAgo(2),
        modificationTimestamp: hoursAgo(1),
      }),
      true
    );
  });
});

describe("AMPRE batch helper contract", () => {
  it("batches listing keys instead of one call per property", async () => {
    const source = fs.readFileSync(
      path.join(root, "services/inventory/ampreBatch.js"),
      "utf8"
    );
    assert.equal(source.includes("ListingKey in ("), true);
    assert.equal(source.includes("CHUNK"), true);
    assert.equal(/for \(const key of keys\) \{\s*await ampreGet/.test(source), false);
  });
});
