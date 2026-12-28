import crypto from "crypto";
import { classificationConfig } from "../../config/classificationConfig.js";
import { isEligibleListing } from "./eligibility.js";

export { isEligibleListing };

export function textField(value) {
  if (value == null) return "";
  if (Array.isArray(value)) {
    return value
      .filter((item) => item != null && typeof item !== "object")
      .map((item) => String(item))
      .join(". ")
      .trim();
  }
  return String(value).trim();
}

export function privateRemarksHash(value) {
  const text = textField(value);
  if (!text) return "";
  return crypto.createHash("sha256").update(text).digest("hex");
}

export function listingFromAmpre(property) {
  if (!property?.ListingKey) return null;
  const eligible = isEligibleListing(property);
  const privateText = textField(property.PrivateRemarks);
  return {
    listingKey: String(property.ListingKey).trim(),
    modificationTimestamp: property.ModificationTimestamp
      ? new Date(property.ModificationTimestamp)
      : null,
    standardStatus: textField(property.StandardStatus),
    mlsStatus: textField(property.MlsStatus),
    transactionType: textField(property.TransactionType),
    propertyType: textField(property.PropertyType),
    propertySubType: textField(property.PropertySubType),
    boardPropertyType: textField(property.BoardPropertyType),
    listingContractDate: property.ListingContractDate
      ? new Date(property.ListingContractDate)
      : null,
    internetEntireListingDisplayYN:
      property.InternetEntireListingDisplayYN !== false &&
      property.InternetEntireListingDisplayYN !== "false",
    internetAddressDisplayYN:
      property.InternetAddressDisplayYN !== false &&
      property.InternetAddressDisplayYN !== "false",
    isActive: eligible,
    isDisplayEligible: eligible,
    listPrice: numberOrNull(property.ListPrice),
    originalListPrice: numberOrNull(property.OriginalListPrice),
    previousListPrice: numberOrNull(property.PreviousListPrice),
    bedroomsTotal: numberOrNull(property.BedroomsTotal),
    bathroomsTotalInteger: numberOrNull(property.BathroomsTotalInteger),
    city: textField(property.City),
    cityRegion: textField(property.CityRegion),
    stateOrProvince: textField(property.StateOrProvince),
    postalCode: textField(property.PostalCode),
    countyOrParish: textField(property.CountyOrParish),
    unparsedAddress: textField(property.UnparsedAddress),
    streetNumber: textField(property.StreetNumber),
    streetName: textField(property.StreetName),
    streetSuffix: textField(property.StreetSuffix),
    unitNumber: textField(property.UnitNumber),
    latitude: numberOrNull(property.Latitude),
    longitude: numberOrNull(property.Longitude),
    publicRemarks: textField(property.PublicRemarks),
    publicRemarksExtras: textField(property.PublicRemarksExtras),
    possessionDetails: textField(property.PossessionDetails),
    inclusions: textField(property.Inclusions),
    exclusions: textField(property.Exclusions),
    mortgageComment: textField(property.MortgageComment),
    conditionOfSale: textField(property.ConditionOfSale),
    privateRemarksStored: Boolean(privateText),
    privateRemarksHash: privateRemarksHash(privateText),
    lastFullFetchAt: new Date(),
    payload: stripPrivate(property),
  };
}

export function listingFromDatasetRecord(record) {
  return listingFromAmpre({
    ...record,
    ListingKey: record.ListingKey || record.listingKey,
  });
}

export function toApiListing(doc) {
  if (!doc) return null;
  const payload = doc.payload && typeof doc.payload === "object" ? { ...doc.payload } : {};
  delete payload.PrivateRemarks;
  return {
    ListingKey: doc.listingKey,
    ModificationTimestamp: doc.modificationTimestamp,
    StandardStatus: doc.standardStatus,
    MlsStatus: doc.mlsStatus,
    TransactionType: doc.transactionType,
    PropertyType: doc.propertyType,
    PropertySubType: doc.propertySubType,
    BoardPropertyType: doc.boardPropertyType,
    ListingContractDate: doc.listingContractDate,
    InternetEntireListingDisplayYN: doc.internetEntireListingDisplayYN,
    InternetAddressDisplayYN: doc.internetAddressDisplayYN,
    ListPrice: doc.listPrice,
    OriginalListPrice: doc.originalListPrice,
    PreviousListPrice: doc.previousListPrice,
    BedroomsTotal: doc.bedroomsTotal,
    BathroomsTotalInteger: doc.bathroomsTotalInteger,
    City: doc.city,
    CityRegion: doc.cityRegion,
    StateOrProvince: doc.stateOrProvince,
    PostalCode: doc.postalCode,
    CountyOrParish: doc.countyOrParish,
    UnparsedAddress: doc.unparsedAddress,
    StreetNumber: doc.streetNumber,
    StreetName: doc.streetName,
    StreetSuffix: doc.streetSuffix,
    UnitNumber: doc.unitNumber,
    Latitude: doc.latitude,
    Longitude: doc.longitude,
    PublicRemarks: doc.publicRemarks,
    PublicRemarksExtras: doc.publicRemarksExtras,
    PossessionDetails: doc.possessionDetails,
    Inclusions: doc.inclusions,
    Exclusions: doc.exclusions,
    MortgageComment: doc.mortgageComment,
    ConditionOfSale: doc.conditionOfSale,
    MediaURL: doc.thumbnailUrl || "",
    thumbnailUrl: doc.thumbnailUrl || "",
    LivingArea:
      payload.LivingArea ??
      payload.LivingAreaRange ??
      payload.BuildingAreaTotal ??
      null,
    classificationCategory: doc.classificationCategory || null,
    lastVerifiedAt: doc.lastVerifiedAt,
    ...payload,
    ListingKey: doc.listingKey,
    StandardStatus: doc.standardStatus || payload.StandardStatus,
    MlsStatus: doc.mlsStatus || payload.MlsStatus,
  };
}

function numberOrNull(value) {
  if (value === "" || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stripPrivate(property) {
  const copy = { ...property };
  delete copy.PrivateRemarks;
  delete copy.OfferRemarks;
  delete copy.SystemRemarks;
  delete copy.SyndicationRemarks;
  return copy;
}

export function usesPrivateRemarks() {
  return Boolean(classificationConfig.usePrivateRemarks);
}

export default {
  isEligibleListing,
  listingFromAmpre,
  listingFromDatasetRecord,
  toApiListing,
};
