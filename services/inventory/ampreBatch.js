import { ampreGet, escapeODataString } from "../dataset/replication.js";
import { inventoryConfig } from "../../config/inventoryConfig.js";

const CHUNK = 40;

function ampreRows(page) {
  const body = page?.body ?? page;
  return Array.isArray(body?.value) ? body.value : [];
}

function ampreEntity(page) {
  const body = page?.body ?? page;
  if (!body || typeof body !== "object") return null;
  if (body.ListingKey) return body;
  if (Array.isArray(body.value) && body.value[0]) return body.value[0];
  return null;
}

/**
 * Batch lookup by ListingKey. AMPRE supports `in (...)` for keys.
 * A failed batch throws so callers preserve existing inventory.
 */
export async function fetchListingsByKeys(listingKeys, { select, counter } = {}) {
  const keys = [...new Set((listingKeys || []).map((key) => String(key).trim()).filter(Boolean))];
  if (!keys.length) return [];

  const selected = select || inventoryConfig.lightSelect;
  const rows = [];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    const batch = await fetchChunk(chunk, selected, counter);
    rows.push(...batch);
  }
  return rows;
}

async function fetchChunk(keys, select, counter) {
  const inList = keys.map((key) => `'${escapeODataString(key)}'`).join(",");
  const path = `/Property?$select=${encodeURIComponent(select)}&$filter=${encodeURIComponent(
    `ListingKey in (${inList})`
  )}&$top=${encodeURIComponent(String(keys.length))}`;
  const page = await ampreGet(path, { counter });
  return ampreRows(page);
}

/**
 * Direct entity lookup used when a successful batch omits a ListingKey.
 * 404 means the MLS listing is gone. Other errors must not hide the property.
 */
export async function fetchListingByKey(listingKey, { select, counter } = {}) {
  const raw = String(listingKey || "").trim();
  if (!raw) return { status: 400, row: null };
  try {
    const page = await ampreGet(`/Property('${escapeODataString(raw)}')`, {
      counter,
    });
    const row = ampreEntity(page);
    if (!row) return { status: 200, row: null, incomplete: true };
    return { status: 200, row };
  } catch (error) {
    return {
      status: Number(error?.status) || 0,
      row: null,
      error,
    };
  }
}

export async function fetchDiscoveryBatch(cursor, { top, select, eligibleOnly = false, counter } = {}) {
  const timestamp = cursor?.modificationTimestamp || "1970-01-01T00:00:00Z";
  const key = escapeODataString(cursor?.listingKey || "0");
  const window = `ModificationTimestamp gt ${timestamp} or (ModificationTimestamp eq ${timestamp} and ListingKey gt '${key}')`;
  const filter = eligibleOnly
    ? `(${inventoryConfig.eligibilityFilter}) and (${window})`
    : window;
  const fields = select || inventoryConfig.fullSelect;
  const path = [
    `$select=${encodeURIComponent(fields)}`,
    `$filter=${encodeURIComponent(filter)}`,
    `$orderby=${encodeURIComponent("ModificationTimestamp asc,ListingKey asc")}`,
    `$top=${encodeURIComponent(String(top || inventoryConfig.discoveryBatchSize))}`,
  ];
  const page = await ampreGet(`/Property?${path.join("&")}`, { counter });
  return ampreRows(page);
}

export default { fetchListingsByKeys, fetchListingByKey, fetchDiscoveryBatch };
