import PropertyInventory from "../../models/PropertyInventory.js";
import { inventoryConfig } from "../../config/inventoryConfig.js";
import { sanitizeListingItem, setListingResponseHeaders } from "../../utils/sanitizeListing.js";
import { verifyDocuments } from "./verify.js";
import { scheduleDiscovery, shouldTriggerDiscovery } from "./discovery.js";
import { toApiListing } from "./mapListing.js";
import { withThumbnails } from "./thumbnails.js";

const ACTIVE_FILTER = { isActive: true, isDisplayEligible: true };
const HIDDEN_FILTER = {
  $or: [{ isActive: { $ne: true } }, { isDisplayEligible: { $ne: true } }],
};

function buildListFilter(query = {}, { hasAccess = false } = {}) {
  const filter = { ...ACTIVE_FILTER };
  if (
    query.category === "power_of_sale" ||
    query.category === "estate" ||
    query.category === "other"
  ) {
    filter.classificationCategory = query.category;
  }
  const locationQuery = String(query.city || query.location || "").trim();
  if (locationQuery) {
    const locationRegex = new RegExp(escapeRegex(locationQuery), "i");
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { city: locationRegex },
          { cityRegion: locationRegex },
          { unparsedAddress: locationRegex },
          { postalCode: locationRegex },
          { listingKey: locationRegex },
        ],
      },
    ];
  }
  if (hasAccess && (query.minPrice != null || query.maxPrice != null)) {
    filter.listPrice = {};
    if (query.minPrice != null) filter.listPrice.$gte = Number(query.minPrice);
    if (query.maxPrice != null) filter.listPrice.$lte = Number(query.maxPrice);
  }
  if (query.bedrooms != null && query.bedrooms !== "") {
    filter.bedroomsTotal = { $gte: Number(query.bedrooms) };
  }
  if (query.bathrooms != null && query.bathrooms !== "") {
    filter.bathroomsTotalInteger = { $gte: Number(query.bathrooms) };
  }
  if (query.propertyType) {
    const propertyType = String(query.propertyType).trim();
    if (propertyType === "Residential") {
      filter.propertyType = { $regex: /^Residential/i };
    } else if (propertyType === "Commercial") {
      filter.propertyType = { $regex: /^Commercial/i };
    } else {
      filter.propertyType = propertyType;
    }
  }
  if (query.status && query.status !== "All") {
    const status = String(query.status).trim();
    if (status === "Sold" || status === "Terminated" || status === "Pending") {
      filter.$and = [
        ...(filter.$and || []),
        {
          $or: [
            { mlsStatus: { $regex: `^${escapeRegex(status)}$`, $options: "i" } },
            { standardStatus: { $regex: `^${escapeRegex(status)}$`, $options: "i" } },
          ],
        },
      ];
    }
  }
  if (query.transactionType) {
    filter.transactionType = query.transactionType;
  }
  return filter;
}

function uniqueDocs(docs) {
  const seen = new Set();
  const unique = [];
  for (const doc of docs || []) {
    if (!doc?.listingKey || seen.has(doc.listingKey)) continue;
    seen.add(doc.listingKey);
    unique.push(doc);
  }
  return unique;
}

function mergeVerifyStats(total, next) {
  if (!next) return total;
  if (!total) return { ...next };
  const merged = { ...total };
  for (const [key, value] of Object.entries(next)) {
    if (typeof value === "number") merged[key] = (merged[key] || 0) + value;
  }
  return merged;
}

function sortFor(query = {}) {
  const sortKey = String(query.sort || "newest");
  if (sortKey === "price_asc") return { listPrice: 1, listingKey: 1 };
  if (sortKey === "price_desc") return { listPrice: -1, listingKey: 1 };
  if (sortKey === "oldest") return { modificationTimestamp: 1, listingKey: 1 };
  return { modificationTimestamp: -1, listingKey: 1 };
}

function pageSignature(docs) {
  return (docs || []).map((doc) => doc.listingKey).join("|");
}

/**
 * Serve one page from MongoDB, verify expired and replacement rows, then
 * recount the filtered eligible set after deactivations or category changes.
 */
export async function getListingsPage(query = {}, { hasAccess = false, verify = true } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(
    inventoryConfig.pageSize,
    Math.max(1, Number.parseInt(query.limit, 10) || inventoryConfig.pageSize)
  );
  const filter = buildListFilter(query, { hasAccess });
  const sort = sortFor(query);
  const skip = (page - 1) * limit;

  if (verify && (await shouldTriggerDiscovery())) {
    scheduleDiscovery({ maxBatches: 1 });
  }

  const loadPageDocs = async () =>
    uniqueDocs(
      await PropertyInventory.find(filter)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean()
    );

  let verifyStats = null;
  let docs = await loadPageDocs();
  const processedKeys = new Set();

  if (verify) {
    while (docs.length) {
      const pending = docs.filter((doc) => !processedKeys.has(doc.listingKey));
      if (!pending.length) break;

      const before = pageSignature(docs);
      verifyStats = mergeVerifyStats(
        verifyStats,
        await verifyDocuments(pending)
      );
      pending.forEach((doc) => processedKeys.add(doc.listingKey));

      docs = await loadPageDocs();
      const replacementsPending = docs.some(
        (doc) => !processedKeys.has(doc.listingKey)
      );
      if (!replacementsPending && pageSignature(docs) === before) break;
      if (!replacementsPending) break;
    }
  }

  const [total, pageDocs] = await Promise.all([
    PropertyInventory.countDocuments(filter),
    withThumbnails(docs),
  ]);
  const listings = pageDocs.map((doc) =>
    sanitizeListingItem(toApiListing(doc), hasAccess)
  );

  return {
    success: true,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 0,
    listingAccess: hasAccess ? "full" : "gated",
    verify: verifyStats,
    listings,
  };
}

function listingFilterFields(doc) {
  const payload = doc?.payload && typeof doc.payload === "object" ? doc.payload : {};
  return {
    ListingKey: doc?.listingKey || payload.ListingKey || "",
    City: doc?.city || payload.City || "",
    CityRegion: doc?.cityRegion || payload.CityRegion || "",
    UnparsedAddress: doc?.unparsedAddress || payload.UnparsedAddress || "",
    PostalCode: doc?.postalCode || payload.PostalCode || "",
    CrossStreet: payload.CrossStreet || "",
    PropertyType: doc?.propertyType || payload.PropertyType || "",
    PropertySubType: doc?.propertySubType || payload.PropertySubType || "",
    TransactionType: doc?.transactionType || payload.TransactionType || "",
    MlsStatus: doc?.mlsStatus || payload.MlsStatus || "",
    StandardStatus: doc?.standardStatus || payload.StandardStatus || "",
    ListPrice: doc?.listPrice ?? payload.ListPrice ?? null,
    OriginalListPrice: doc?.originalListPrice ?? payload.OriginalListPrice ?? null,
    PreviousListPrice: doc?.previousListPrice ?? payload.PreviousListPrice ?? null,
    BedroomsTotal: doc?.bedroomsTotal ?? payload.BedroomsTotal ?? null,
    BathroomsTotalInteger:
      doc?.bathroomsTotalInteger ?? payload.BathroomsTotalInteger ?? null,
  };
}

function tokenizeODataFilter(input) {
  const source = String(input || "");
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const slice = source.slice(index);
    const whitespace = slice.match(/^\s+/);
    if (whitespace) {
      index += whitespace[0].length;
      continue;
    }
    const stringMatch = slice.match(/^'((?:[^']|'')*)'/);
    if (stringMatch) {
      tokens.push({ type: "string", value: stringMatch[1].replace(/''/g, "'") });
      index += stringMatch[0].length;
      continue;
    }
    const numberMatch = slice.match(/^-?\d+(?:\.\d+)?/);
    if (numberMatch) {
      tokens.push({ type: "number", value: Number(numberMatch[0]) });
      index += numberMatch[0].length;
      continue;
    }
    const identMatch = slice.match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (identMatch) {
      const value = identMatch[0];
      const lower = value.toLowerCase();
      if (["and", "or", "eq", "ne", "gt", "ge", "lt", "le"].includes(lower)) {
        tokens.push({ type: lower, value: lower });
      } else if (["true", "false", "null"].includes(lower)) {
        tokens.push({
          type: "literal",
          value: lower === "null" ? null : lower === "true",
        });
      } else if (["contains", "startswith", "endswith"].includes(lower)) {
        tokens.push({ type: "func", value: lower });
      } else {
        tokens.push({ type: "ident", value });
      }
      index += value.length;
      continue;
    }
    if (slice[0] === "(" || slice[0] === ")" || slice[0] === ",") {
      tokens.push({ type: slice[0], value: slice[0] });
      index += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function parseODataFilter(filter) {
  const tokens = tokenizeODataFilter(filter);
  if (!tokens) return null;
  let index = 0;

  const peek = () => tokens[index];
  const consume = (type) => {
    const token = tokens[index];
    if (!token || token.type !== type) return null;
    index += 1;
    return token;
  };

  const parseValue = () => {
    const token = peek();
    if (!token) return undefined;
    if (token.type === "string" || token.type === "number" || token.type === "literal") {
      index += 1;
      return token.value;
    }
    return undefined;
  };

  const parsePrimary = () => {
    if (consume("(")) {
      const inner = parseOr();
      if (!consume(")")) return null;
      return inner;
    }
    const func = peek()?.type === "func" ? consume("func") : null;
    if (func) {
      if (!consume("(")) return null;
      const field = consume("ident");
      if (!field || !consume(",")) return null;
      const value = parseValue();
      if (value === undefined || !consume(")")) return null;
      return { type: "func", name: func.value, field: field.value, value };
    }
    const field = consume("ident");
    if (!field) return null;
    const op = peek();
    if (!op || !["eq", "ne", "gt", "ge", "lt", "le"].includes(op.type)) return null;
    index += 1;
    const value = parseValue();
    if (value === undefined) return null;
    return { type: "cmp", field: field.value, op: op.type, value };
  };

  const parseAnd = () => {
    let left = parsePrimary();
    if (!left) return null;
    while (peek()?.type === "and") {
      consume("and");
      const right = parsePrimary();
      if (!right) return null;
      left = { type: "and", left, right };
    }
    return left;
  };

  const parseOr = () => {
    let left = parseAnd();
    if (!left) return null;
    while (peek()?.type === "or") {
      consume("or");
      const right = parseAnd();
      if (!right) return null;
      left = { type: "or", left, right };
    }
    return left;
  };

  const tree = parseOr();
  if (!tree || index !== tokens.length) return null;
  return tree;
}

function compareFilterValue(left, op, right) {
  if (op === "eq") {
    if (typeof left === "string" || typeof right === "string") {
      return String(left ?? "").toLowerCase() === String(right ?? "").toLowerCase();
    }
    return left === right;
  }
  if (op === "ne") return !compareFilterValue(left, "eq", right);
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (!Number.isFinite(leftNumber) || !Number.isFinite(rightNumber)) return false;
  if (op === "gt") return leftNumber > rightNumber;
  if (op === "ge") return leftNumber >= rightNumber;
  if (op === "lt") return leftNumber < rightNumber;
  if (op === "le") return leftNumber <= rightNumber;
  return false;
}

function evaluateODataFilter(node, fields) {
  if (!node) return true;
  if (node.type === "and") {
    return evaluateODataFilter(node.left, fields) && evaluateODataFilter(node.right, fields);
  }
  if (node.type === "or") {
    return evaluateODataFilter(node.left, fields) || evaluateODataFilter(node.right, fields);
  }
  const left = fields[node.field];
  if (node.type === "func") {
    const haystack = String(left ?? "").toLowerCase();
    const needle = String(node.value ?? "").toLowerCase();
    if (node.name === "contains") return haystack.includes(needle);
    if (node.name === "startswith") return haystack.startsWith(needle);
    if (node.name === "endswith") return haystack.endsWith(needle);
    return false;
  }
  return compareFilterValue(left, node.op, node.value);
}

export function hiddenListingMatchesSearch(doc, search = "") {
  const params = new URLSearchParams(
    String(search || "").startsWith("?") ? String(search).slice(1) : String(search || "")
  );
  const filter = params.get("$filter");
  if (!filter) return true;
  const tree = parseODataFilter(filter);
  if (!tree) return false;
  return evaluateODataFilter(tree, listingFilterFields(doc));
}

async function countHiddenListingsForSearch(search = "") {
  const hidden = await PropertyInventory.find(HIDDEN_FILTER)
    .select(
      "listingKey city cityRegion unparsedAddress postalCode propertyType propertySubType transactionType mlsStatus standardStatus listPrice originalListPrice previousListPrice bedroomsTotal bathroomsTotalInteger payload"
    )
    .lean();
  return hidden.filter((doc) => hiddenListingMatchesSearch(doc, search)).length;
}

function readODataCount(payload) {
  const raw = payload?.["@odata.count"];
  const count = Number(raw);
  return Number.isFinite(count) ? count : null;
}

/**
 * Remove hidden inventory listings from an AMPRE Property payload and correct
 * @odata.count across the full filtered result set, including $top=0 counts.
 */
export async function excludeHiddenInventoryListings(payload, { search = "" } = {}) {
  if (!payload || typeof payload !== "object") return payload;

  const rows = Array.isArray(payload.value) ? payload.value : [];
  const keys = [
    ...new Set(
      rows
        .map((row) => String(row?.ListingKey || "").trim())
        .filter(Boolean)
    ),
  ];

  let nextValue = rows;
  if (keys.length) {
    const hidden = await PropertyInventory.find({
      listingKey: { $in: keys },
      ...HIDDEN_FILTER,
    })
      .select("listingKey")
      .lean();
    if (hidden.length) {
      const hiddenKeys = new Set(hidden.map((doc) => doc.listingKey));
      nextValue = rows.filter(
        (row) => !hiddenKeys.has(String(row?.ListingKey || "").trim())
      );
    }
  }

  const nextPayload = Array.isArray(payload.value)
    ? { ...payload, value: nextValue }
    : { ...payload };

  const odataCount = readODataCount(payload);
  if (odataCount != null) {
    const hiddenMatching = await countHiddenListingsForSearch(search);
    nextPayload["@odata.count"] = Math.max(0, odataCount - hiddenMatching);
  }

  return nextPayload;
}

function readRequestedTop(search = "") {
  const query = String(search || "");
  const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  const top = Number(params.get("$top"));
  return Number.isFinite(top) && top > 0 ? top : null;
}

/**
 * If hidden listings empty the current AMPRE page, keep reading later pages
 * until the requested $top is filled or the result set ends.
 */
export async function visiblePropertyPayload(
  payload,
  { search = "", fetchPage } = {}
) {
  const requestedTop = readRequestedTop(search);
  let visible = await excludeHiddenInventoryListings(payload, { search });
  if (
    !requestedTop ||
    !Array.isArray(visible?.value) ||
    visible.value.length > 0 ||
    typeof fetchPage !== "function"
  ) {
    return visible;
  }

  const collected = [];
  let nextLink = payload?.["@odata.nextLink"] || null;
  let pagesRead = 0;

  while (collected.length < requestedTop && nextLink && pagesRead < 40) {
    pagesRead += 1;
    const nextPayload = await fetchPage(nextLink);
    if (!nextPayload || !Array.isArray(nextPayload.value)) break;
    const nextVisible = await excludeHiddenInventoryListings(nextPayload, { search });
    collected.push(...(nextVisible.value || []));
    nextLink = nextPayload["@odata.nextLink"] || null;
  }

  const nextPayload = {
    ...visible,
    value: collected.slice(0, requestedTop),
  };
  if (nextLink) nextPayload["@odata.nextLink"] = nextLink;
  else delete nextPayload["@odata.nextLink"];
  return nextPayload;
}

export async function getListingByKey(listingKey, { hasAccess = false, verify = true } = {}) {
  const key = String(listingKey || "").trim();
  if (!key) return null;
  let doc = await PropertyInventory.findOne({ listingKey: key }).lean();
  if (!doc) return null;
  if (verify) {
    await verifyDocuments([doc]);
    doc = await PropertyInventory.findOne({ listingKey: key }).lean();
  }
  if (!doc || !doc.isActive || !doc.isDisplayEligible) return null;
  const [withPhoto] = await withThumbnails([doc]);
  return sanitizeListingItem(toApiListing(withPhoto), hasAccess);
}

export function applyListingHeaders(res, hasAccess) {
  setListingResponseHeaders(res, hasAccess);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export default {
  getListingsPage,
  getListingByKey,
  applyListingHeaders,
  excludeHiddenInventoryListings,
  visiblePropertyPayload,
  hiddenListingMatchesSearch,
};
