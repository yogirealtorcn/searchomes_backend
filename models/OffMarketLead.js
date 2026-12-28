import mongoose from "mongoose";

const offMarketLeadSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    phone: { type: String, required: true, trim: true },
    propertyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "OffMarketProperty",
      default: null,
    },
    propertyTitle: { type: String, default: "" },
    utm_source: { type: String, default: "" },
    utm_medium: { type: String, default: "" },
    utm_campaign: { type: String, default: "" },
    utm_term: { type: String, default: "" },
    utm_content: { type: String, default: "" },
    fbclid: { type: String, default: "" },
    landingUrl: { type: String, default: "" },
    referrer: { type: String, default: "" },
    browserId: { type: String, default: "", index: true },
  },
  { timestamps: true }
);

offMarketLeadSchema.index({ createdAt: -1 });

const OffMarketLead = mongoose.model("OffMarketLead", offMarketLeadSchema);

export default OffMarketLead;
