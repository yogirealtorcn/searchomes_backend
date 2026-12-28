import mongoose from "mongoose";

const offMarketPropertySchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    area: { type: String, required: true, trim: true },
    city: { type: String, default: "", trim: true },
    price: { type: Number, default: null },
    showPrice: { type: Boolean, default: true },
    beds: { type: Number, default: null },
    baths: { type: Number, default: null },
    sqft: { type: Number, default: null },
    propertyType: { type: String, default: "", trim: true },
    availability: { type: String, default: "", trim: true },
    phone: { type: String, default: "", trim: true },
    amenities: { type: [String], default: [] },
    description: { type: String, default: "", trim: true },
    imageUrl: { type: String, default: "", trim: true },
    images: { type: [String], default: [] },
    published: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

offMarketPropertySchema.index({ published: 1, sortOrder: -1, createdAt: -1 });

const OffMarketProperty = mongoose.model(
  "OffMarketProperty",
  offMarketPropertySchema
);

export default OffMarketProperty;
