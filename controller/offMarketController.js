import OffMarketProperty from "../models/OffMarketProperty.js";
import OffMarketLead from "../models/OffMarketLead.js";
import { findUserByBrowserId } from "../utils/userIdentity.js";
import { logUserAction } from "./eventController.js";
import {
  sanitizeListingItem,
  setListingResponseHeaders,
} from "../utils/sanitizeListing.js";
import { uploadImageBuffer } from "../config/cloudinary.js";
import { notifyAdminUnlockLead } from "../utils/unlockLeadNotify.js";

const text = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const optionalNumber = (value) => {
  if (value === "" || value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return n;
};

const publicProperty = (doc, hasAccess) =>
  sanitizeListingItem(
    {
      id: String(doc._id),
      title: doc.title,
      area: doc.area,
      city: doc.city || "",
      City: doc.city || "",
      price: doc.showPrice ? doc.price : null,
      beds: doc.beds,
      baths: doc.baths,
      sqft: doc.sqft,
      propertyType: doc.propertyType || "",
      availability: doc.availability || "",
      amenities: Array.isArray(doc.amenities) ? doc.amenities : [],
      description: doc.description || "",
      imageUrl: doc.imageUrl || (Array.isArray(doc.images) ? doc.images[0] : "") || "",
      images: Array.isArray(doc.images) && doc.images.length
        ? doc.images
        : doc.imageUrl
          ? [doc.imageUrl]
          : [],
      createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
      updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
      LivingArea: doc.sqft ?? null,
    },
    hasAccess
  );

const parseAmenities = (body) => {
  const values = [];
  if (Array.isArray(body.amenities)) {
    values.push(...body.amenities);
  } else if (typeof body.amenities === "string" && body.amenities.trim()) {
    try {
      const parsed = JSON.parse(body.amenities);
      if (Array.isArray(parsed)) values.push(...parsed);
      else values.push(body.amenities);
    } catch {
      values.push(body.amenities);
    }
  }
  Object.keys(body || {}).forEach((key) => {
    if (/^amenities\[\d+\]$/.test(key)) values.push(body[key]);
  });
  return [...new Set(values.map((item) => text(item, 80)).filter(Boolean))].slice(0, 30);
};

const parseExistingImages = (body) => {
  const raw = body.existingImages ?? body.images;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [raw];
    } catch {
      return [raw];
    }
  }
  return [];
};

const uploadedImageUrls = async (req) => {
  const files = Array.isArray(req.files) ? req.files : [];
  const urls = [];
  for (const file of files) {
    if (!file?.buffer) continue;
    const uploaded = await uploadImageBuffer(file.buffer, file.originalname);
    if (uploaded?.secure_url) urls.push(uploaded.secure_url);
  }
  return urls;
};

const readPropertyBody = async (req) => {
  const body = req.body || {};
  const title = text(body.title, 140);
  const area = text(body.area || body.location, 80);
  const price = optionalNumber(body.price);
  const beds = optionalNumber(body.beds);
  const baths = optionalNumber(body.baths);
  const sqft = optionalNumber(body.sqft);
  const sortOrder = optionalNumber(body.sortOrder);
  const images = [
    ...parseExistingImages(body).map((item) => text(item, 1000)),
    ...(await uploadedImageUrls(req)),
    text(body.imageUrl, 1000),
  ]
    .filter(Boolean)
    .filter((item, index, arr) => arr.indexOf(item) === index)
    .slice(0, 4);

  if (!title) return { error: "Title is required" };
  if (!area) return { error: "Location is required" };
  if (price === undefined || beds === undefined || baths === undefined || sqft === undefined) {
    return { error: "Price, beds, baths, and size must be numbers" };
  }
  if (images.some((url) => !/^https?:\/\//i.test(url))) {
    return { error: "Image must be an http or https URL" };
  }
  if (sortOrder === undefined) return { error: "Sort order must be a number" };

  return {
    value: {
      title,
      area,
      city: text(body.city, 80),
      price,
      showPrice: body.showPrice !== false && body.showPrice !== "false",
      beds,
      baths,
      sqft,
      propertyType: text(body.propertyType || body.type, 40),
      availability: text(body.availability, 20),
      phone: text(body.phone, 30),
      amenities: parseAmenities(body),
      description: text(body.description, 2000),
      imageUrl: images[0] || "",
      images,
      published: body.published !== false && body.published !== "false",
      sortOrder: sortOrder ?? 0,
    },
  };
};

const campaignFrom = (body) => ({
  utm_source: text(body.utm_source, 120),
  utm_medium: text(body.utm_medium, 120),
  utm_campaign: text(body.utm_campaign, 160),
  utm_term: text(body.utm_term, 160),
  utm_content: text(body.utm_content, 160),
  fbclid: text(body.fbclid, 200),
  landingUrl: text(body.landingUrl, 1000),
  referrer: text(body.referrer, 500),
});

export async function getPublicOffMarket(req, res) {
  try {
    const id = String(req.params.id || "");
    if (!/^[a-fA-F0-9]{24}$/.test(id)) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
    const doc = await OffMarketProperty.findOne({ _id: id, published: true }).lean();
    if (!doc) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
    const hasAccess = Boolean(req.hasListingAccess);
    setListingResponseHeaders(res, hasAccess);
    return res.json({
      success: true,
      listingAccess: hasAccess ? "full" : "gated",
      property: publicProperty(doc, hasAccess),
    });
  } catch (err) {
    console.error("getPublicOffMarket:", err.message);
    return res.status(500).json({ success: false, message: "Unable to load property" });
  }
}

export async function listPublicOffMarket(req, res) {
  try {
    const docs = await OffMarketProperty.find({ published: true })
      .sort({ sortOrder: -1, createdAt: -1 })
      .lean();
    const hasAccess = Boolean(req.hasListingAccess);
    setListingResponseHeaders(res, hasAccess);
    return res.json({
      success: true,
      total: docs.length,
      listingAccess: hasAccess ? "full" : "gated",
      properties: docs.map((doc) => publicProperty(doc, hasAccess)),
    });
  } catch (err) {
    console.error("listPublicOffMarket:", err.message);
    return res.status(500).json({ success: false, message: "Unable to load properties" });
  }
}

export async function createOffMarketLead(req, res) {
  try {
    const name = text(req.body?.name, 80);
    const email = text(req.body?.email, 160).toLowerCase();
    const phone = text(req.body?.phone, 30);
    const browserId =
      text(req.headers["x-browser-id"], 80) || text(req.body?.browserId, 80);

    if (!name || !email || !phone) {
      return res.status(400).json({
        success: false,
        message: "Name, email, and phone are required",
      });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: "Enter a valid email" });
    }
    if (phone.replace(/\D/g, "").length < 7) {
      return res.status(400).json({ success: false, message: "Enter a valid phone number" });
    }

    let property = null;
    const propertyId = text(req.body?.propertyId, 40);
    if (propertyId) {
      if (!/^[a-fA-F0-9]{24}$/.test(propertyId)) {
        return res.status(400).json({ success: false, message: "Property is no longer available" });
      }
      property = await OffMarketProperty.findOne({
        _id: propertyId,
        published: true,
      }).lean();
      if (!property) {
        return res.status(400).json({ success: false, message: "Property is no longer available" });
      }
    }

    const campaign = campaignFrom(req.body || {});
    const lead = await OffMarketLead.create({
      name,
      email,
      phone,
      propertyId: property?._id || null,
      propertyTitle: property?.title || "",
      browserId,
      ...campaign,
    });

    if (browserId) {
      const user = await findUserByBrowserId(browserId);
      logUserAction({
        browserId,
        userId: user?._id || null,
        type: "off_market_lead",
        meta: {
          leadId: String(lead._id),
          propertyId: property ? String(property._id) : "",
          propertyTitle: property?.title || "",
          ...campaign,
        },
      });

      if (user && !user.attribution?.utm_source && campaign.utm_source) {
        user.attribution = {
          utm_source: campaign.utm_source,
          utm_medium: campaign.utm_medium,
          utm_campaign: campaign.utm_campaign,
          utm_term: campaign.utm_term,
          utm_content: campaign.utm_content,
          landingPath: campaign.landingUrl,
          referrer: campaign.referrer,
          capturedAt: user.attribution?.capturedAt || new Date(),
        };
        await user.save();
      }
    }

    notifyAdminUnlockLead({
      user: { name, email, phone },
      listingKey: property ? String(property._id) : "",
      unlockMeta: {
        city: property?.city || property?.area || "",
        address: property
          ? [property.area, property.city, property.title].filter(Boolean).join(", ")
          : "",
        listPrice: property?.showPrice === false ? null : property?.price ?? null,
      },
    }).catch((error) => {
      console.error("off-market lead email:", error.message);
    });

    return res.status(201).json({ success: true, id: lead._id });
  } catch (err) {
    console.error("createOffMarketLead:", err.message);
    return res.status(500).json({ success: false, message: "Unable to save your request" });
  }
}

export async function adminListOffMarket(_req, res) {
  try {
    const properties = await OffMarketProperty.find()
      .sort({ sortOrder: -1, createdAt: -1 })
      .lean();
    return res.json({ success: true, total: properties.length, properties });
  } catch (err) {
    console.error("adminListOffMarket:", err.message);
    return res.status(500).json({ success: false, message: "Unable to load properties" });
  }
}

export async function adminCreateOffMarket(req, res) {
  try {
    const parsed = await readPropertyBody(req);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }
    const property = await OffMarketProperty.create(parsed.value);
    return res.status(201).json({ success: true, property });
  } catch (err) {
    console.error("adminCreateOffMarket:", err.message);
    const uploadFailed = /cloudinary|upload|not configured/i.test(err.message || "");
    return res.status(500).json({
      success: false,
      message: uploadFailed ? "Unable to upload image" : "Unable to add property",
    });
  }
}

export async function adminUpdateOffMarket(req, res) {
  try {
    const parsed = await readPropertyBody(req);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }
    const property = await OffMarketProperty.findByIdAndUpdate(
      req.params.id,
      parsed.value,
      { new: true, runValidators: true }
    );
    if (!property) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
    return res.json({ success: true, property });
  } catch (err) {
    console.error("adminUpdateOffMarket:", err.message);
    const uploadFailed = /cloudinary|upload|not configured/i.test(err.message || "");
    return res.status(500).json({
      success: false,
      message: uploadFailed ? "Unable to upload image" : "Unable to update property",
    });
  }
}

export async function adminPatchOffMarket(req, res) {
  try {
    const patch = {};
    if (typeof req.body?.published === "boolean") patch.published = req.body.published;
    if (typeof req.body?.showPrice === "boolean") patch.showPrice = req.body.showPrice;
    if (req.body?.sortOrder !== undefined) {
      const sortOrder = optionalNumber(req.body.sortOrder);
      if (sortOrder === undefined) {
        return res.status(400).json({ success: false, message: "Sort order must be a number" });
      }
      patch.sortOrder = sortOrder ?? 0;
    }
    if (!Object.keys(patch).length) {
      return res.status(400).json({ success: false, message: "No changes provided" });
    }
    const property = await OffMarketProperty.findByIdAndUpdate(req.params.id, patch, {
      new: true,
      runValidators: true,
    });
    if (!property) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
    return res.json({ success: true, property });
  } catch (err) {
    console.error("adminPatchOffMarket:", err.message);
    return res.status(500).json({ success: false, message: "Unable to update property" });
  }
}

export async function adminDeleteOffMarket(req, res) {
  try {
    const property = await OffMarketProperty.findByIdAndDelete(req.params.id);
    if (!property) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }
    return res.json({ success: true });
  } catch (err) {
    console.error("adminDeleteOffMarket:", err.message);
    return res.status(500).json({ success: false, message: "Unable to delete property" });
  }
}

export async function adminListOffMarketLeads(_req, res) {
  try {
    const leads = await OffMarketLead.find().sort({ createdAt: -1 }).limit(200).lean();
    return res.json({ success: true, total: leads.length, leads });
  } catch (err) {
    console.error("adminListOffMarketLeads:", err.message);
    return res.status(500).json({ success: false, message: "Unable to load leads" });
  }
}
