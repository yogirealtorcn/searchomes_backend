import PropertyInventory from "../../models/PropertyInventory.js";
import { inventoryConfig } from "../../config/inventoryConfig.js";
import { ampreGet, escapeODataString } from "../dataset/replication.js";

const MEDIA_SELECT =
  "ResourceRecordKey,MediaURL,Order,MediaCategory,MediaStatus,ImageSizeDescription,PreferredPhotoYN,Permission";
const SIZE_RANK = { Medium: 0, Large: 1, Largest: 2, Thumbnail: 3 };
const CHUNK = 25;
const WAIT_MS = 5000;
const REQUEST = { retries: 0, timeoutMs: 8000 };

const inFlight = new Map();

export function needsThumbnail(doc, now = Date.now()) {
  if (!doc?.listingKey) return false;
  const cachedAt = doc.mediaCachedAt ? new Date(doc.mediaCachedAt).getTime() : 0;
  if (doc.thumbnailUrl) {
    // Keep photos stored before caching existed; refresh only after a listing change.
    const modifiedAt = doc.modificationTimestamp
      ? new Date(doc.modificationTimestamp).getTime()
      : 0;
    return cachedAt > 0 && modifiedAt > cachedAt;
  }
  return !cachedAt || now - cachedAt > inventoryConfig.verifyTtlMs;
}

function isPublicPhoto(media) {
  if (!media?.MediaURL || !media.ResourceRecordKey) return false;
  if (media.MediaCategory && media.MediaCategory !== "Photo") return false;
  if (media.MediaStatus && media.MediaStatus !== "Active") return false;
  if (media.ImageSizeDescription === "LargestNoWatermark") return false;
  if (Array.isArray(media.Permission) && media.Permission.length) {
    return media.Permission.includes("Public");
  }
  return true;
}

function compareMedia(a, b) {
  const preferred = Number(Boolean(b.PreferredPhotoYN)) - Number(Boolean(a.PreferredPhotoYN));
  if (preferred) return preferred;
  const order = (a.Order ?? Infinity) - (b.Order ?? Infinity);
  if (order) return order;
  return (SIZE_RANK[a.ImageSizeDescription] ?? 9) - (SIZE_RANK[b.ImageSizeDescription] ?? 9);
}

export function pickThumbnails(rows = []) {
  const best = new Map();
  for (const media of rows) {
    if (!isPublicPhoto(media)) continue;
    const current = best.get(media.ResourceRecordKey);
    if (!current || compareMedia(media, current) < 0) best.set(media.ResourceRecordKey, media);
  }
  return new Map([...best].map(([key, media]) => [key, media.MediaURL]));
}

async function fetchMedia(filter, extra = "") {
  const path = `/Media?$select=${MEDIA_SELECT}&$filter=${encodeURIComponent(
    `${filter} and MediaStatus eq 'Active' and MediaCategory eq 'Photo'`
  )}${extra}`;
  const page = await ampreGet(path, REQUEST);
  return Array.isArray(page?.body?.value) ? page.body.value : [];
}

export async function fetchThumbnails(keys) {
  const inList = keys.map((key) => `'${escapeODataString(key)}'`).join(",");
  const found = pickThumbnails(
    await fetchMedia(
      `ResourceRecordKey in (${inList}) and (PreferredPhotoYN eq true or Order le 1)`,
      "&$top=1000"
    )
  );

  const missing = keys.filter((key) => !found.has(key));
  await Promise.all(
    missing.map(async (key) => {
      const rows = await fetchMedia(
        `ResourceRecordKey eq '${escapeODataString(key)}'`,
        `&$orderby=${encodeURIComponent("Order asc")}&$top=10`
      );
      const url = pickThumbnails(rows).get(key);
      if (url) found.set(key, url);
    })
  );
  return found;
}

async function cacheChunk(docs) {
  const keys = docs.map((doc) => doc.listingKey);
  const found = await fetchThumbnails(keys);
  const now = new Date();
  const results = new Map();
  const writes = docs.map((doc) => {
    const thumbnailUrl = found.get(doc.listingKey) || doc.thumbnailUrl || "";
    results.set(doc.listingKey, { thumbnailUrl, mediaCachedAt: now });
    return {
      updateOne: {
        filter: { listingKey: doc.listingKey },
        update: { $set: { thumbnailUrl, mediaCachedAt: now } },
      },
    };
  });
  await PropertyInventory.bulkWrite(writes, { ordered: false });
  return results;
}

function loadThumbnails(docs) {
  const fresh = docs.filter((doc) => !inFlight.has(doc.listingKey));
  for (let i = 0; i < fresh.length; i += CHUNK) {
    const chunk = fresh.slice(i, i + CHUNK);
    const batch = cacheChunk(chunk).catch((error) => {
      console.error("listing thumbnails:", error.message);
      return new Map();
    });
    for (const { listingKey } of chunk) {
      const pending = batch
        .then((results) => results.get(listingKey) || null)
        .finally(() => inFlight.delete(listingKey));
      inFlight.set(listingKey, pending);
    }
  }
  return Promise.all(docs.map((doc) => inFlight.get(doc.listingKey)));
}

/**
 * Fill missing listing photos from AMPRE and store them on the inventory rows.
 * Slow or failed lookups never block the listing response.
 */
export async function withThumbnails(docs = []) {
  const pending = docs.filter((doc) => needsThumbnail(doc));
  if (!pending.length || !inventoryConfig.getAmpreAccessToken()) return docs;

  let timer;
  const results = await Promise.race([
    loadThumbnails(pending),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!results) return docs;

  const byKey = new Map(pending.map((doc, index) => [doc.listingKey, results[index]]));
  return docs.map((doc) => {
    const result = byKey.get(doc.listingKey);
    return result ? { ...doc, ...result } : doc;
  });
}
