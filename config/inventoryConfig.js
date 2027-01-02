/**
 * On-demand AMPRE inventory verification settings.
 * No cron. Cache age is checked only when a page request arrives.
 */
import { classificationConfig } from "./classificationConfig.js";

export const PAGE_SIZE = 25;
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
/** Cover AMPRE verification plus a Jev classify attempt and retries. */
export const VERIFY_LOCK_MS = 180_000;
export const DISCOVERY_LOCK_MS = 10 * 60 * 1000;
export const DISCOVERY_BATCH_SIZE = 100;
export const DISCOVERY_JOB = "property-inventory-discovery";
export const LIGHT_SELECT =
  "ListingKey,ModificationTimestamp,StandardStatus,MlsStatus";
export const FULL_SELECT = [
  "ListingKey",
  "StandardStatus",
  "MlsStatus",
  "TransactionType",
  "PropertyType",
  "PropertySubType",
  "BoardPropertyType",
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
  "StateOrProvince",
  "ListPrice",
  "OriginalListPrice",
  "PreviousListPrice",
  "BedroomsTotal",
  "BedroomsAboveGrade",
  "BedroomsBelowGrade",
  "BathroomsTotalInteger",
  "UnparsedAddress",
  "StreetNumber",
  "StreetName",
  "StreetSuffix",
  "UnitNumber",
  "PostalCode",
  "CountyOrParish",
  "Latitude",
  "Longitude",
].join(",");

export const inventoryConfig = {
  pageSize: PAGE_SIZE,
  verifyTtlMs: VERIFY_TTL_MS,
  verifyLockMs: VERIFY_LOCK_MS,
  discoveryLockMs: DISCOVERY_LOCK_MS,
  discoveryBatchSize: DISCOVERY_BATCH_SIZE,
  discoveryJob: DISCOVERY_JOB,
  lightSelect: LIGHT_SELECT,
  fullSelect: FULL_SELECT,
  eligibilityFilter: classificationConfig.eligibilityFilter,
  ampreBaseUrl: classificationConfig.ampreBaseUrl,
  getAmpreAccessToken: () => classificationConfig.getAmpreAccessToken(),
};

export default inventoryConfig;
