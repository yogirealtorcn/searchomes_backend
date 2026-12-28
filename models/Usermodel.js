import mongoose from "mongoose";

const UserSchema = new mongoose.Schema(
  {
    /**
     * First device id only — set once, never overwritten when email/phone/name match.
     * Tracking key after signup is user _id.
     */
    browserId: {
      type: String,
      trim: true,
      index: true,
      sparse: true,
      unique: true,
    },
    email: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      lowercase: true,
    },
    phone: { type: String, default: "", trim: true },
    name: { type: String, default: "", trim: true },
    /** First-touch marketing attribution (set once). */
    attribution: {
      utm_source: { type: String, default: "" },
      utm_medium: { type: String, default: "" },
      utm_campaign: { type: String, default: "" },
      utm_term: { type: String, default: "" },
      utm_content: { type: String, default: "" },
      landingPath: { type: String, default: "" },
      referrer: { type: String, default: "" },
      capturedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

UserSchema.virtual("hasAccess").get(function () {
  return Boolean(this.email && this.phone && this.name);
});

UserSchema.set("toJSON", { virtuals: true });
UserSchema.set("toObject", { virtuals: true });

const User = mongoose.model("User", UserSchema);

export default User;
