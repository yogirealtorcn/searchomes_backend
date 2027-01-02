/**
 * Canonical MLS field registry.
 * Request, public storage, restricted storage and classifier input all
 * come from this list so the stages cannot drift apart.
 */

export const DATASET_FIELDS = [
  { name: "ListingKey", required: true, storage: "public", request: true },
  { name: "ModificationTimestamp", required: true, storage: "public", request: true },
  { name: "StandardStatus", required: true, storage: "public", request: true },
  { name: "TransactionType", required: true, storage: "public", request: true },
  { name: "PropertyType", required: true, storage: "public", request: true },
  { name: "ListingId", storage: "public", request: true },
  { name: "MlsStatus", storage: "public", request: true },
  { name: "ListingContractDate", storage: "public", request: true },
  { name: "InternetEntireListingDisplayYN", storage: "public", request: true },
  { name: "InternetAddressDisplayYN", storage: "public", request: true },
  { name: "PublicRemarks", storage: "public", request: true, classification: true, critical: true },
  { name: "PublicRemarksExtras", storage: "public", request: true, classification: true, critical: true },
  { name: "PossessionDetails", storage: "public", request: true, classification: true, critical: true },
  { name: "Inclusions", storage: "public", request: true, classification: true, critical: true },
  { name: "Exclusions", storage: "public", request: true, classification: true, critical: true },
  { name: "MortgageComment", storage: "public", request: true, classification: true, critical: true },
  { name: "ConditionOfSale", storage: "public", request: true, classification: true, critical: true },
  { name: "PrivateRemarks", storage: "restricted", request: true, classification: true, critical: true },
  { name: "PropertySubType", storage: "public", request: true },
  { name: "ListPrice", storage: "public", request: true },
  { name: "OriginalListPrice", storage: "public", request: true },
  { name: "PreviousListPrice", storage: "public", request: true },
  { name: "BedroomsTotal", storage: "public", request: true },
  { name: "BedroomsAboveGrade", storage: "public", request: true },
  { name: "BedroomsBelowGrade", storage: "public", request: true },
  { name: "BathroomsTotalInteger", storage: "public", request: true },
  { name: "City", storage: "public", request: true },
  { name: "CityRegion", storage: "public", request: true },
  { name: "CountyOrParish", storage: "public", request: true },
  { name: "StateOrProvince", storage: "public", request: true },
  { name: "PostalCode", storage: "public", request: true },
  { name: "UnparsedAddress", storage: "public", request: true },
  { name: "CrossStreet", storage: "public", request: true },
  { name: "DaysOnMarket", storage: "public", request: true },
  { name: "OccupantType", storage: "public", request: true },
  { name: "PossessionType", storage: "public", request: true },
  { name: "SpecialDesignation", storage: "public", request: true },
  { name: "OfferRemarks", storage: "restricted", request: true, classification: true, probe: true },
  { name: "SystemRemarks", storage: "restricted", request: true, classification: true, probe: true },
  { name: "SyndicationRemarks", storage: "restricted", request: true, classification: true, probe: true },
  { name: "SpecialListingConditions", storage: "public", request: true, classification: true, probe: true },
  { name: "ListingTerms", storage: "public", request: true, classification: true, probe: true },
  { name: "Contingency", storage: "public", request: true, classification: true, probe: true },
  { name: "Disclosures", storage: "public", request: true, classification: true, probe: true },
];

const names = (predicate) => DATASET_FIELDS.filter(predicate).map((field) => field.name);

export const REQUIRED_DATASET_FIELDS = names((field) => field.required);
export const OPTIONAL_DATASET_FIELDS = names((field) => field.storage === "public" && !field.required);
export const PUBLIC_CLASSIFICATION_FIELDS = names((field) => field.classification && field.storage === "public");
export const RESTRICTED_CLASSIFICATION_FIELDS = names((field) => field.classification && field.storage === "restricted");
export const CLASSIFICATION_FIELDS = names((field) => field.classification);
export const CRITICAL_CLASSIFICATION_FIELDS = names((field) => field.critical);

export function publicFieldNames() {
  return names((field) => field.storage === "public");
}

export function restrictedFieldNames() {
  return names((field) => field.storage === "restricted");
}

export function requestFieldNames({ includeProbes = false } = {}) {
  return names((field) => field.request && (includeProbes || !field.probe));
}

export function probeFieldNames() {
  return names((field) => field.probe);
}

export function supplementalPublicFieldNames() {
  return names((field) => field.probe && field.storage === "public");
}

export function isRestrictedField(name) {
  return restrictedFieldNames().includes(name);
}

export function isRestrictedClassificationField(name) {
  return RESTRICTED_CLASSIFICATION_FIELDS.includes(name);
}

export function criticalFieldNames() {
  return CRITICAL_CLASSIFICATION_FIELDS;
}

/**
 * Remove one unsupported feed field. Critical classifier inputs are never
 * dropped: the caller has to stop and report the missing field.
 */
export function withoutUnsupportedField(fields, name) {
  if (criticalFieldNames().includes(name)) {
    const error = new Error(`Critical classification field ${name} is not available from the feed.`);
    error.code = "CRITICAL_FIELDS_DROPPED";
    error.field = name;
    throw error;
  }
  return fields.filter((field) => field !== name);
}

export function assertCriticalSelection(fields, { requirePrivate = true } = {}) {
  const missing = criticalFieldNames().filter((name) => {
    if (!requirePrivate && name === "PrivateRemarks") return false;
    return !fields.includes(name);
  });
  if (!missing.length) return;
  const error = new Error(`Critical classification fields were dropped from the request: ${missing.join(", ")}`);
  error.code = "CRITICAL_FIELDS_DROPPED";
  error.fields = missing;
  throw error;
}

export function blankFieldCoverage(fieldNames = criticalFieldNames()) {
  return Object.fromEntries(fieldNames.map((field) => [field, {
    requested: 0,
    returned: 0,
    populated: 0,
    null: 0,
    empty: 0,
    absent: 0,
    unsupported: 0,
    stored: 0,
    recovered: 0,
    evaluated: 0,
  }]));
}

export function observeField(stats, name, value, { requested = true } = {}) {
  const row = stats[name];
  if (!row) return;
  if (requested) row.requested += 1;
  if (value === undefined) {
    row.absent += 1;
    return;
  }
  row.returned += 1;
  if (value === null) {
    row.null += 1;
    return;
  }
  const blank = value === ""
    || (typeof value === "string" && value.trim() === "")
    || (Array.isArray(value) && value.length === 0);
  if (blank) {
    row.empty += 1;
    return;
  }
  row.populated += 1;
}

export default DATASET_FIELDS;
