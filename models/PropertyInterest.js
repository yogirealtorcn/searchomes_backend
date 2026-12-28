import mongoose from "mongoose";

const propertyInterestSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    listingKey: { type: String, required: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    phone: { type: String, required: true, trim: true },
    address: { type: String, default: "" },
    city: { type: String, default: "" },
    listPrice: { type: Number, default: null },
    transactionType: { type: String, default: "" },
    propertyType: { type: String, default: "" },
    bedrooms: { type: Number, default: null },
    bathrooms: { type: Number, default: null },
    mlsStatus: { type: String, default: "" },
    adminEmailSent: { type: Boolean, default: false },
    userEmailSent: { type: Boolean, default: false },
    browserId: { type: String, default: "", index: true },
  },
  { timestamps: true }
);

propertyInterestSchema.index({ userId: 1, listingKey: 1 }, { unique: true });
propertyInterestSchema.index({ createdAt: -1 });

const PropertyInterest = mongoose.model("PropertyInterest", propertyInterestSchema);

export default PropertyInterest;
