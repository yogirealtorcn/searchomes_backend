import mongoose from "mongoose";

/**
 * Website property inventory served from MongoDB.
 * Jev classification is stored on the listing itself.
 * Verification timestamps are shared across visitors for the 24h cache.
 */
const propertyInventorySchema = new mongoose.Schema(
  {
    listingKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    modificationTimestamp: { type: Date, default: null, index: true },
    standardStatus: { type: String, default: "", index: true },
    mlsStatus: { type: String, default: "" },
    transactionType: { type: String, default: "", index: true },
    propertyType: { type: String, default: "", index: true },
    propertySubType: { type: String, default: "" },
    boardPropertyType: { type: String, default: "" },
    listingContractDate: { type: Date, default: null },
    internetEntireListingDisplayYN: { type: Boolean, default: true },
    internetAddressDisplayYN: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true, index: true },
    isDisplayEligible: { type: Boolean, default: true, index: true },
    listPrice: { type: Number, default: null, index: true },
    originalListPrice: { type: Number, default: null },
    previousListPrice: { type: Number, default: null },
    bedroomsTotal: { type: Number, default: null },
    bathroomsTotalInteger: { type: Number, default: null },
    city: { type: String, default: "", index: true },
    cityRegion: { type: String, default: "", index: true },
    stateOrProvince: { type: String, default: "" },
    postalCode: { type: String, default: "" },
    countyOrParish: { type: String, default: "" },
    unparsedAddress: { type: String, default: "" },
    streetNumber: { type: String, default: "" },
    streetName: { type: String, default: "" },
    streetSuffix: { type: String, default: "" },
    unitNumber: { type: String, default: "" },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    publicRemarks: { type: String, default: "" },
    publicRemarksExtras: { type: String, default: "" },
    possessionDetails: { type: String, default: "" },
    inclusions: { type: String, default: "" },
    exclusions: { type: String, default: "" },
    mortgageComment: { type: String, default: "" },
    conditionOfSale: { type: String, default: "" },
    /** Encrypted or omitted from API responses — never sent to the browser. */
    privateRemarksStored: { type: Boolean, default: false },
    privateRemarksHash: { type: String, default: "" },
    thumbnailUrl: { type: String, default: "" },
    mediaCachedAt: { type: Date, default: null },
    lastVerifiedAt: { type: Date, default: null, index: true },
    lastFullFetchAt: { type: Date, default: null },
    verifyLockUntil: { type: Date, default: null, index: true },
    verifyLockOwner: { type: String, default: "" },
    classificationCategory: {
      type: String,
      enum: ["power_of_sale", "estate", "other", null],
      default: null,
      index: true,
    },
    classificationConfidence: { type: Number, default: null },
    classificationProbabilities: {
      POWER_OF_SALE: { type: Number, default: null },
      ESTATE_SALE: { type: Number, default: null },
      OTHER: { type: Number, default: null },
    },
    inputFingerprint: { type: String, default: "", index: true },
    classificationModel: { type: String, default: "" },
    classificationPromptVersion: { type: String, default: "" },
    classificationPromptHash: { type: String, default: "" },
    classifiedAt: { type: Date, default: null },
    /** Technical retry flag. Separate from the stored Jev category. */
    reclassifyPending: { type: Boolean, default: false, index: true },
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

propertyInventorySchema.index({
  isActive: 1,
  isDisplayEligible: 1,
  modificationTimestamp: -1,
  listingKey: 1,
});
propertyInventorySchema.index({
  isActive: 1,
  isDisplayEligible: 1,
  classificationCategory: 1,
  listPrice: 1,
});
propertyInventorySchema.index({
  isActive: 1,
  city: 1,
  modificationTimestamp: -1,
});

const PropertyInventory =
  mongoose.models.PropertyInventory ||
  mongoose.model("PropertyInventory", propertyInventorySchema);

export default PropertyInventory;
