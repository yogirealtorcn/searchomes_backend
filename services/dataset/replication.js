/**
 * AMPRE timestamp/key replication for the local dataset.
 * Uses the timestamp and listing key. Does not log tokens or listing text.
 */

import fetch from "node-fetch";
import { classificationConfig } from "../../config/classificationConfig.js";
import { requestFieldNames, withoutUnsupportedField } from "../../config/datasetFields.js";
import { prepareDatasetRecord } from "./records.js";

const INITIAL_CURSOR = Object.freeze({
  modificationTimestamp: "1970-01-01T00:00:00Z",
  listingKey: "0",
});

export function initialCursor() {
  return { ...INITIAL_CURSOR };
}

export function escapeODataString(value) {
  return String(value).replaceAll("'", "''");
}

export function buildReplicationFilter(cursor, { eligibleOnly = true } = {}) {
  const timestamp = cursor?.modificationTimestamp || INITIAL_CURSOR.modificationTimestamp;
  const key = escapeODataString(cursor?.listingKey || INITIAL_CURSOR.listingKey);
  const window = `ModificationTimestamp gt ${timestamp} or (ModificationTimestamp eq ${timestamp} and ListingKey gt '${key}')`;
  if (!eligibleOnly) return window;
  return `(${classificationConfig.eligibilityFilter}) and (${window})`;
}

export function buildReplicationQuery({
  cursor,
  fields,
  top = classificationConfig.datasetBatchSize,
  orderby = "ModificationTimestamp asc,ListingKey asc",
  eligibleOnly = true,
} = {}) {
  const selected = (fields?.length ? fields : requestFieldNames()).join(",");
  const qs = [
    `$select=${encodeURIComponent(selected)}`,
    `$filter=${encodeURIComponent(buildReplicationFilter(cursor, { eligibleOnly }))}`,
    `$orderby=${encodeURIComponent(orderby)}`,
    `$top=${encodeURIComponent(String(top))}`,
  ];
  return `/Property?${qs.join("&")}`;
}

function endpoint(pathAndQuery) {
  if (/^https?:\/\//i.test(pathAndQuery)) return pathAndQuery;
  const path = pathAndQuery.startsWith("/") ? pathAndQuery : `/${pathAndQuery}`;
  return `${classificationConfig.ampreBaseUrl}${path}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shortError(status, text) {
  const message = String(text || "").replace(/\s+/g, " ").slice(0, 180);
  return `AMPRE ${status}: ${message}`;
}

export function createAmpreCounter() {
  return { calls: 0 };
}

export async function ampreGet(pathAndQuery, options = {}) {
  const token = classificationConfig.getAmpreAccessToken();
  if (!token) throw new Error("AMPRE_ACCESS_TOKEN is not set.");
  const counter = options.counter;
  const retries = options.retries ?? 4;
  const timeoutMs = options.timeoutMs ?? classificationConfig.datasetRequestTimeoutMs;
  const url = endpoint(pathAndQuery);
  let attempt = 0;
  let lastError;

  while (attempt <= retries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (counter) counter.calls += 1;
      const response = await fetch(url, {
        method: "GET",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "User-Agent": "SearchomesDataset/1.0",
        },
      });
      const remaining = Number(response.headers.get("x-rate-limit-remaining"));
      const retryAfter = Number(response.headers.get("x-rate-limit-retry-after-seconds"));
      if (response.status === 429 || response.status >= 500) {
        const waitSeconds = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter
          : Math.min(30, 2 ** attempt);
        await sleep(waitSeconds * 1000);
        attempt += 1;
        continue;
      }
      const text = await response.text();
      if (!response.ok) {
        const error = new Error(shortError(response.status, text));
        error.status = response.status;
        throw error;
      }
      if (Number.isFinite(remaining) && remaining < 5) {
        await sleep((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1) * 1000);
      }
      if (!text) return { body: null, headers: response.headers };
      try {
        return { body: JSON.parse(text), headers: response.headers };
      } catch {
        return { body: text, headers: response.headers };
      }
    } catch (error) {
      lastError = error;
      if (error.status && error.status < 500 && error.status !== 429) break;
      if (attempt >= retries) break;
      await sleep(Math.min(30_000, 500 * 2 ** attempt));
      attempt += 1;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("AMPRE request failed");
}

export async function fetchEligibleCount(counter) {
  const filter = encodeURIComponent(classificationConfig.eligibilityFilter);
  const attempts = [
    `/Property?$filter=${filter}&$count=true&$top=0`,
    `/Property/$count?$filter=${filter}`,
  ];
  let lastError;
  for (const path of attempts) {
    try {
      const { body } = await ampreGet(path, { counter });
      if (typeof body === "number") return body;
      if (typeof body === "string" && /^\d+$/.test(body.trim())) return Number(body.trim());
      if (body && Number.isFinite(body["@odata.count"])) return body["@odata.count"];
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("AMPRE eligible count was not available.");
}

export function unsupportedField(error) {
  const message = String(error?.message || "");
  const named = message.match(/property named '([^']+)'/i)
    || message.match(/property '([^']+)'/i)
    || message.match(/Could not find a property named '?([A-Za-z0-9_]+)/i);
  return named?.[1] || "";
}

/**
 * Drop optional fields the subscription does not expose.
 * A critical classification field is never removed.
 */
export async function resolveFeedFields(counter, { includeProbes = true } = {}) {
  const required = ["ListingKey", "ModificationTimestamp"];
  let fields = requestFieldNames({ includeProbes });
  const dropped = [];
  const orderbys = ["ModificationTimestamp asc,ListingKey asc", "ModificationTimestamp,ListingKey"];
  let orderIndex = 0;
  while (fields.length && orderIndex < orderbys.length) {
    const query = buildReplicationQuery({
      cursor: initialCursor(),
      fields,
      top: 1,
      orderby: orderbys[orderIndex],
    });
    try {
      await ampreGet(query, { counter });
      return { fields, dropped, orderby: orderbys[orderIndex] };
    } catch (error) {
      const missing = unsupportedField(error);
      if (missing && !required.includes(missing) && fields.includes(missing)) {
        fields = withoutUnsupportedField(fields, missing);
        dropped.push(missing);
        continue;
      }
      if (error.status === 400 && orderIndex === 0) {
        orderIndex += 1;
        continue;
      }
      throw error;
    }
  }
  throw new Error("AMPRE accepted none of the requested fields.");
}

export function recordFromFeed(raw, config = classificationConfig) {
  return prepareDatasetRecord(raw, config);
}

export function cursorFromRecord(record) {
  return {
    modificationTimestamp: String(record.ModificationTimestamp),
    listingKey: String(record.ListingKey),
  };
}

export default {
  buildReplicationQuery,
  fetchEligibleCount,
  resolveFeedFields,
};
