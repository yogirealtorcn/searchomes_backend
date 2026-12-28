/**
 * Central MLS eligibility checks for inventory import, discovery,
 * verification and website visibility.
 */

export const INACTIVE_MLS_STATUSES = new Set([
  "expired",
  "deleted",
  "cancelled",
  "canceled",
  "terminated",
  "suspended",
  "sold",
  "leased",
  "closed",
  "withdrawn",
]);

export function normalizeStatus(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function readStandardStatus(property) {
  return property?.StandardStatus ?? property?.standardStatus ?? "";
}

export function readMlsStatus(property) {
  return property?.MlsStatus ?? property?.mlsStatus ?? "";
}

export function isInactiveMlsStatus(value) {
  const status = normalizeStatus(value);
  return Boolean(status) && INACTIVE_MLS_STATUSES.has(status);
}

export function isExplicitlyNonActiveStandardStatus(value) {
  const status = normalizeStatus(value);
  return Boolean(status) && status !== "active";
}

export function hasStatusValue(value) {
  return Boolean(normalizeStatus(value));
}

/**
 * Light verification can decide inactivity from status fields alone.
 * Missing status fields are incomplete and need a fuller AMPRE lookup.
 */
export function evaluateStatusEligibility(property) {
  const standardStatus = readStandardStatus(property);
  const mlsStatus = readMlsStatus(property);
  const hasStandard = hasStatusValue(standardStatus);
  const hasMls = hasStatusValue(mlsStatus);

  if (isExplicitlyNonActiveStandardStatus(standardStatus) || isInactiveMlsStatus(mlsStatus)) {
    return {
      eligible: false,
      inactive: true,
      incomplete: false,
      standardStatus: String(standardStatus || "").trim(),
      mlsStatus: String(mlsStatus || "").trim(),
    };
  }

  if (!hasStandard || !hasMls) {
    return {
      eligible: false,
      inactive: false,
      incomplete: true,
      standardStatus: String(standardStatus || "").trim(),
      mlsStatus: String(mlsStatus || "").trim(),
    };
  }

  return {
    eligible: true,
    inactive: false,
    incomplete: false,
    standardStatus: String(standardStatus || "").trim(),
    mlsStatus: String(mlsStatus || "").trim(),
  };
}

export function evaluateListingEligibility(property) {
  if (!property) {
    return { eligible: false, inactive: false, incomplete: true };
  }

  const status = evaluateStatusEligibility(property);
  if (status.inactive) return { ...status, eligible: false };
  if (status.incomplete) {
    return { ...status, eligible: false, incomplete: true };
  }
  if (!hasStatusValue(status.standardStatus)) {
    return { ...status, eligible: false, incomplete: true };
  }
  if (normalizeStatus(status.standardStatus) !== "active") {
    return { ...status, eligible: false, inactive: true };
  }

  const display =
    property.InternetEntireListingDisplayYN ?? property.internetEntireListingDisplayYN;
  if (display === false || display === "false") {
    return { ...status, eligible: false, inactive: true, incomplete: false };
  }

  const tx = String(property.TransactionType || property.transactionType || "").trim();
  if (tx && tx !== "For Sale") {
    return { ...status, eligible: false, inactive: true, incomplete: false };
  }

  const type = String(property.PropertyType || property.propertyType || "");
  if (type && type !== "Residential Freehold" && !type.startsWith("Residential Condo")) {
    return { ...status, eligible: false, inactive: true, incomplete: false };
  }
  if (!type) {
    return { ...status, eligible: false, incomplete: true };
  }

  return { ...status, eligible: true, inactive: false, incomplete: false };
}

export function isEligibleListing(property) {
  return evaluateListingEligibility(property).eligible === true;
}

export function storedStatusFields(doc) {
  const payload = doc?.payload && typeof doc.payload === "object" ? doc.payload : {};
  return {
    StandardStatus: doc?.standardStatus || payload.StandardStatus || "",
    MlsStatus: doc?.mlsStatus || payload.MlsStatus || "",
    TransactionType: doc?.transactionType || payload.TransactionType || "",
    PropertyType: doc?.propertyType || payload.PropertyType || "",
    InternetEntireListingDisplayYN:
      doc?.internetEntireListingDisplayYN ?? payload.InternetEntireListingDisplayYN,
  };
}

export function storedRecordIsInactive(doc) {
  const payload = doc?.payload && typeof doc.payload === "object" ? doc.payload : {};
  const candidates = [
    storedStatusFields(doc),
    {
      StandardStatus: doc?.standardStatus || "",
      MlsStatus: doc?.mlsStatus || "",
    },
    {
      StandardStatus: payload.StandardStatus || "",
      MlsStatus: payload.MlsStatus || "",
    },
  ];
  return candidates.some(
    (fields) =>
      isExplicitlyNonActiveStandardStatus(fields.StandardStatus) ||
      isInactiveMlsStatus(fields.MlsStatus)
  );
}

export default {
  INACTIVE_MLS_STATUSES,
  normalizeStatus,
  evaluateStatusEligibility,
  evaluateListingEligibility,
  isEligibleListing,
  storedStatusFields,
  storedRecordIsInactive,
};
