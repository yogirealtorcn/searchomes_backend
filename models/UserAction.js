import mongoose from "mongoose";

const ALLOWED_TYPES = [
  "first_visit",
  "search",
  "property_click",
  "page_view",
  "listing_page_change",
  "progressive_signup",
  "off_market_visit",
  "off_market_lead",
  "property_interest",
  "cta_click",
];

const userActionSchema = new mongoose.Schema(
  {
    browserId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    type: {
      type: String,
      required: true,
      enum: ALLOWED_TYPES,
      index: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
    meta: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

userActionSchema.index({ browserId: 1, timestamp: -1 });
userActionSchema.index({ type: 1, timestamp: -1 });
userActionSchema.index(
  { "meta.query": 1, timestamp: -1 },
  { partialFilterExpression: { type: "search" }, collation: { locale: "en", strength: 2 } }
);
userActionSchema.index({ browserId: 1, type: 1, timestamp: -1 });

export const USER_ACTION_TYPES = ALLOWED_TYPES;

const UserAction = mongoose.model("UserAction", userActionSchema);

export default UserAction;
