/**
 * Runtime configuration for MLS classification inputs and AMPRE access.
 * Production classification is Jev-only and stored on PropertyInventory.
 */
import dotenv from "dotenv";
import { CLASSIFICATION_FIELDS } from "./datasetFields.js";
import {
  JEV_MAX_CONCURRENCY,
  JEV_MODEL,
  JEV_PROMPT_VERSION,
  JEV_TIMEOUT_MS,
} from "./jevClassificationConfig.js";

dotenv.config();

export const REDACTION_VERSION = "1.0.0";

/** Fields that may be inspected for classification. Anything else is dropped. */
export const APPROVED_CLASSIFICATION_FIELDS = CLASSIFICATION_FIELDS;

export const classificationConfig = {
  enabled: true,
  usePrivateRemarks: true,
  batchSize: 100,
  maxConcurrency: JEV_MAX_CONCURRENCY,
  classifier: "jev",
  jevModel: JEV_MODEL,
  jevPromptVersion: JEV_PROMPT_VERSION,
  jevTimeoutMs: JEV_TIMEOUT_MS,
  ampreBaseUrl: (
    process.env.AMPRE_BASE_URL || "https://query.ampre.ca/odata"
  ).replace(/\/$/, ""),
  getAmpreAccessToken() {
    return process.env.AMPRE_ACCESS_TOKEN || process.env.AMPRE_TOKEN || "";
  },
  // Avoid literal "&" in PropertyType — AMPRE nextLink can leave it malformed.
  eligibilityFilter: [
    "StandardStatus eq 'Active'",
    "TransactionType eq 'For Sale'",
    "InternetEntireListingDisplayYN eq true",
    "(PropertyType eq 'Residential Freehold' or startswith(PropertyType,'Residential Condo'))",
  ].join(" and "),
  // Local dataset settings. Not environment variables.
  datasetBatchSize: 1000,
  datasetRequestTimeoutMs: 30_000,
  datasetClassifyBatchSize: 500,
  retainPrivateRemarks: true,
  selectFields: [
    "ListingKey",
    "StandardStatus",
    "MlsStatus",
    "TransactionType",
    "PropertyType",
    "PropertySubType",
    "ModificationTimestamp",
    "ListingContractDate",
    "InternetEntireListingDisplayYN",
    "InternetAddressDisplayYN",
    "PublicRemarks",
    "PublicRemarksExtras",
    "PossessionDetails",
    "Inclusions",
    "Exclusions",
    "MortgageComment",
    "ConditionOfSale",
    "PrivateRemarks",
    "City",
    "CityRegion",
    "ListPrice",
    "BedroomsTotal",
    "BathroomsTotalInteger",
    "UnparsedAddress",
    "PostalCode",
    "CountyOrParish",
  ].join(","),
};

export default classificationConfig;
