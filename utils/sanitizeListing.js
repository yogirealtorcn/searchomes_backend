const PRICE_KEYS = new Set([
  "price",
  "listprice",
  "closeprice",
  "originallistprice",
  "previouslistprice",
  "listpricelow",
  "listpricehigh",
  "leaseamount",
  "leaseprice",
  "soldprice",
  "askingprice",
  "saleprice",
]);

const STREET_KEYS = new Set([
  "streetnumber",
  "streetname",
  "streetsuffix",
  "streetdirprefix",
  "streetdirsuffix",
  "streetnumbernumeric",
  "unitnumber",
  "apartmentnumber",
  "crossstreet",
  "streetaddress",
  "fulladdress",
]);

const POSTAL_KEYS = new Set([
  "postalcode",
  "postalcodeplus4",
  "zipcode",
  "zip",
]);

const AGENT_KEYS = new Set([
  "listagentemail",
  "colistagentemail",
  "listagentdirectphone",
  "listagentpreferredphone",
  "listagentcellphone",
  "colistagentdirectphone",
  "colistagentpreferredphone",
  "showingcontactphone",
  "showingcontactname",
  "showinginstructions",
  "lockboxtype",
  "lockboxserialnumber",
  "accesscode",
]);

const RESTRICTED_NAMES = new Set([
  "privateremarks",
  "offerremarks",
  "systemremarks",
  "syndicationremarks",
]);

const POSTAL_RE = /\b[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d\b/;
const STREET_RE =
  /\b\d{1,6}\s+[A-Za-z0-9.'-]{2,}(?:\s+[A-Za-z0-9.'-]{0,12}){0,5}\s+(?:street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|crescent|cres|court|ct|lane|ln|way|trail|place|pl|highway|hwy|circle|cir)\b/i;
const PRICE_RE =
  /\$\s?\d|\b\d{1,3}(?:,\d{3})+(?:\.\d{2})?\b|\b(?:list price|asking|priced at|sold for|reduced to)\s+\$?\d/i;
const PHONE_RE =
  /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const TEXT_KEY_RE =
  /remark|description|title|comment|direction|extras|inclusion|exclusion|possession|mortgage/i;

const cleanPart = (value) => {
  if (value == null) return "";
  return String(value).replace(/\s+/g, " ").trim();
};

const joinParts = (parts) =>
  parts
    .map(cleanPart)
    .filter(Boolean)
    .filter((part, index, arr) => arr.indexOf(part) === index)
    .join(", ");

const normKey = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, "");

const addressHiddenByListing = (item) =>
  item?.InternetAddressDisplayYN === false ||
  item?.InternetAddressDisplayYN === "false";

const looksLikeStreet = (segment) =>
  /^\d/.test(segment) || STREET_RE.test(segment);

const stripPostal = (segment) =>
  cleanPart(segment.replace(POSTAL_RE, "").replace(/\s+/g, " "));

/**
 * City, region, and province only. Street numbers and postal codes are removed.
 */
export function toPublicAddress(item = {}) {
  const city = cleanPart(item.City || item.city);
  const province = cleanPart(item.StateOrProvince || item.province);
  const cityRegion = cleanPart(item.CityRegion || item.cityRegion);
  const county = cleanPart(item.CountyOrParish || item.county);

  if (city || province || cityRegion) {
    const parts = [];
    if (city) parts.push(city);
    if (province) parts.push(province);
    if (cityRegion && cityRegion !== city) parts.push(cityRegion);
    if (
      county &&
      county !== city &&
      county !== cityRegion &&
      !parts.some((part) => part.includes(county))
    ) {
      parts.push(county);
    }
    return joinParts(parts);
  }

  const unparsed = cleanPart(item.UnparsedAddress || item.location || item.publicAddress || "");
  if (!unparsed) return "";

  const segments = unparsed
    .split(",")
    .map((segment) => stripPostal(segment))
    .filter(Boolean);

  return joinParts(segments.filter((segment) => !looksLikeStreet(segment)));
}

export function userHasListingAccess(user) {
  if (!user) return false;
  const name = cleanPart(user.name);
  const email = cleanPart(user.email).toLowerCase();
  const phone = cleanPart(user.phone).replace(/\D/g, "");
  return Boolean(
    name &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      phone.length >= 7
  );
}

function isCoordinateKey(name) {
  const key = normKey(name);
  return (
    key === "lat" ||
    key === "lng" ||
    key === "lon" ||
    key === "coordinates" ||
    key.includes("latitude") ||
    key.includes("longitude")
  );
}

function isPriceKey(name, value) {
  const key = normKey(name);
  if (PRICE_KEYS.has(key)) return true;
  if (!key.includes("price")) return false;
  if (typeof value === "number" && Number.isFinite(value)) return true;
  return typeof value === "string" && /^\$?\d[\d,]*(?:\.\d+)?$/.test(value.trim());
}

function isStreetKey(name) {
  const key = normKey(name);
  return (
    STREET_KEYS.has(key) ||
    POSTAL_KEYS.has(key) ||
    key.includes("street") ||
    key.includes("postal") ||
    key.includes("zipcode")
  );
}

function isAddressStringKey(name) {
  const key = normKey(name);
  return (
    key === "unparsedaddress" ||
    key === "location" ||
    key === "publicaddress" ||
    key === "address"
  );
}

function omitText(value, hidePrice, hideStreet) {
  if (typeof value !== "string") return false;
  if (EMAIL_RE.test(value) || PHONE_RE.test(value)) return true;
  if (hideStreet && (STREET_RE.test(value) || POSTAL_RE.test(value))) return true;
  if (hidePrice && (PRICE_RE.test(value) || POSTAL_RE.test(value))) return true;
  return false;
}

function sanitizeNode(value, hasAccess, hideStreet) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, hasAccess, hideStreet));
  }
  if (!value || typeof value !== "object") return value;

  const hidePrice = !hasAccess;
  const hideThisStreet = hideStreet || addressHiddenByListing(value);
  const out = {};

  for (const [key, child] of Object.entries(value)) {
    const normalized = normKey(key);
    if (RESTRICTED_NAMES.has(normalized) || AGENT_KEYS.has(normalized)) continue;
    if (hidePrice && isPriceKey(key, child)) continue;
    if (hideThisStreet && (isStreetKey(key) || isCoordinateKey(key))) continue;
    if (TEXT_KEY_RE.test(key) && omitText(child, hidePrice, hideThisStreet)) continue;
    if (hideThisStreet && isAddressStringKey(key)) {
      const source = typeof child === "string"
        ? { ...value, UnparsedAddress: child }
        : value;
      out[key] = toPublicAddress(source);
      continue;
    }
    out[key] = sanitizeNode(child, hasAccess, hideThisStreet);
  }

  return out;
}

export function sanitizeListingItem(item, hasAccess) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return sanitizeNode(item, Boolean(hasAccess), !hasAccess);
  }
  const sanitized = sanitizeNode(item, Boolean(hasAccess), !hasAccess);
  sanitized.listingAccess = hasAccess ? "full" : "gated";
  if (!hasAccess || addressHiddenByListing(item)) {
    sanitized.publicAddress = toPublicAddress(item);
  }
  return sanitized;
}

export function sanitizeListingPayload(payload, hasAccess) {
  const access = Boolean(hasAccess);
  if (Array.isArray(payload)) {
    return payload.map((item) => sanitizeListingItem(item, access));
  }
  if (!payload || typeof payload !== "object") {
    return sanitizeNode(payload, access, !access);
  }
  if (Array.isArray(payload.value)) {
    return {
      ...sanitizeNode(
        Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "value")),
        access,
        !access
      ),
      listingAccess: access ? "full" : "gated",
      value: payload.value.map((item) => sanitizeListingItem(item, access)),
    };
  }
  return sanitizeListingItem(payload, access);
}

export function setListingResponseHeaders(res, hasAccess) {
  res.set("Cache-Control", "private, no-store");
  res.set("Pragma", "no-cache");
  res.set("Vary", "X-User-Token, Authorization");
  res.set("X-Listing-Access", hasAccess ? "full" : "gated");
}
