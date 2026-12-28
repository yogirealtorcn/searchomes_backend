/**
 * Public dataset records and classification tallies.
 * Restricted inputs are split out before a public file is written.
 */

import {
  OPTIONAL_DATASET_FIELDS,
  PUBLIC_CLASSIFICATION_FIELDS,
  REQUIRED_DATASET_FIELDS,
  isRestrictedField,
  publicFieldNames,
  restrictedFieldNames,
} from "../../config/datasetFields.js";
import { isEligibleListing } from "../inventory/eligibility.js";

export {
  OPTIONAL_DATASET_FIELDS,
  REQUIRED_DATASET_FIELDS,
};
export const CLASSIFICATION_TEXT_FIELDS = PUBLIC_CLASSIFICATION_FIELDS;

const SNAPSHOT_KEYS = [
  "city",
  "cityRegion",
  "listPrice",
  "bedrooms",
  "bathrooms",
  "propertyType",
  "propertySubType",
  "standardStatus",
  "mlsStatus",
  "transactionType",
  "postalCode",
  "county",
  "publicAddress",
  "addressDisplay",
];

export function datasetFieldList() {
  return publicFieldNames();
}

export function splitFeedRecord(raw, selected = null) {
  const selectedSet = selected ? new Set(selected) : null;
  const publicRecord = {};
  for (const name of publicFieldNames()) {
    if (raw?.[name] !== undefined) publicRecord[name] = raw[name];
  }
  const restricted = {};
  for (const name of restrictedFieldNames()) {
    if (selectedSet && !selectedSet.has(name)) continue;
    if (raw && Object.prototype.hasOwnProperty.call(raw, name)) restricted[name] = raw[name];
    else restricted[name] = undefined;
  }
  return { publicRecord, restricted };
}

export function isPopulated(value) {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Public file copy. Restricted fields are never included. */
export function prepareDatasetRecord(raw) {
  const { publicRecord } = splitFeedRecord(raw);
  for (const name of Object.keys(publicRecord)) {
    if (isRestrictedField(name)) delete publicRecord[name];
  }
  return publicRecord;
}

export function isEligibleRecord(row) {
  return isEligibleListing(row);
}

export function minimalSnapshot(snapshot = {}) {
  const out = {};
  for (const key of SNAPSHOT_KEYS) {
    if (snapshot[key] !== undefined) out[key] = snapshot[key];
  }
  return out;
}

export function decisionSignature(row) {
  const rules = [...new Set(row?.matchedRuleIds || [])].sort().join(",");
  return [
    row?.status || "",
    row?.category ?? "",
    row?.subCategory ?? "",
    row?.suggestedCategory ?? "",
    row?.evidenceLevel || "",
    row?.restrictedInput ? "1" : "0",
    rules,
  ].join("|");
}

export function blankDecisionCounts() {
  return {
    powerOfSale: 0,
    bankOwned: 0,
    lenderOwned: 0,
    estate: 0,
    restrictedPublication: 0,
    direct: 0,
    strong: 0,
    supporting: 0,
    conflicting: 0,
    insufficient: 0,
    publicationEligible: 0,
    privateDependent: 0,
    failed: 0,
  };
}

export function addDecisionCount(counts, row) {
  if (row?.category === "power_of_sale") counts.powerOfSale += 1;
  if (row?.category === "power_of_sale" && row?.subCategory === "bank_owned") counts.bankOwned += 1;
  if (row?.category === "power_of_sale" && row?.subCategory === "lender_owned") counts.lenderOwned += 1;
  if (row?.category === "estate") counts.estate += 1;
  if (row?.failed) counts.failed += 1;
  if (row?.restrictedInput) counts.restrictedPublication += 1;
  if (row?.restrictedInput) counts.privateDependent += 1;
  if (row?.evidenceLevel === "direct") counts.direct += 1;
  if (row?.evidenceLevel === "strong") counts.strong += 1;
  if (row?.evidenceLevel === "supporting") counts.supporting += 1;
  if (row?.evidenceLevel === "conflicting") counts.conflicting += 1;
  if (row?.evidenceLevel === "insufficient") counts.insufficient += 1;
  if (row?.publicationEligible) counts.publicationEligible += 1;
}

export function isConfirmed(row) {
  return ["power_of_sale", "estate", "other"].includes(row?.category);
}

export const REFERENCE_LISTING_KEYS = [
  "W14208616",
  "X13736928",
  "X13827266",
  "X14216186",
  "X14178182",
  "C14158014",
  "E14252566",
  "W14207852",
  "X14256822",
  "X14155412",
];
