import PropertyInventory from "../models/PropertyInventory.js";
import { getDiscoveryState } from "../services/inventory/discovery.js";
import { toPublicBadge } from "../services/classification/storeClassification.js";
import { getListingsPage } from "../services/inventory/listings.js";
import { setListingResponseHeaders } from "../utils/sanitizeListing.js";

const ALLOWED_CATEGORIES = new Set(["power_of_sale", "estate"]);
const MAX_CHECK_KEYS = 100;

/**
 * GET /api/classifications/search
 */
export async function searchClassifications(req, res) {
  try {
    const category = String(req.query.category || "").trim();
    if (!ALLOWED_CATEGORIES.has(category)) {
      return res.status(400).json({
        success: false,
        message: "category must be power_of_sale or estate",
      });
    }

    const hasAccess = Boolean(req.hasListingAccess);
    const payload = await getListingsPage(
      { ...req.query, category },
      { hasAccess, verify: req.query.verify !== "0" }
    );
    setListingResponseHeaders(res, hasAccess);
    return res.json({
      ...payload,
      category,
    });
  } catch (err) {
    console.error("classification search error:", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to search classifications",
    });
  }
}

/**
 * POST /api/classifications/check
 * Body: { listingKeys: string[] }
 */
export async function checkClassifications(req, res) {
  try {
    const keys = Array.isArray(req.body?.listingKeys)
      ? req.body.listingKeys.map((k) => String(k).trim()).filter(Boolean)
      : [];

    if (!keys.length) {
      return res.json({ success: true, badges: {} });
    }
    if (keys.length > MAX_CHECK_KEYS) {
      return res.status(400).json({
        success: false,
        message: `At most ${MAX_CHECK_KEYS} listing keys allowed`,
      });
    }

    const docs = await PropertyInventory.find({
      listingKey: { $in: keys },
    }).lean();

    const badges = {};
    for (const doc of docs) {
      const badge = toPublicBadge(doc);
      if (badge) badges[doc.listingKey] = badge;
    }

    return res.json({ success: true, badges });
  } catch (err) {
    console.error("classification check error:", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to check classifications",
    });
  }
}

/**
 * GET /api/classifications/stats
 */
export async function getClassificationStats(req, res) {
  try {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const base = { isActive: true, isDisplayEligible: true };

    const [powerOfSale, estate, newThisWeek, discovery] = await Promise.all([
      PropertyInventory.countDocuments({
        ...base,
        classificationCategory: "power_of_sale",
      }),
      PropertyInventory.countDocuments({
        ...base,
        classificationCategory: "estate",
      }),
      PropertyInventory.countDocuments({
        ...base,
        classificationCategory: { $in: ["power_of_sale", "estate"] },
        listingContractDate: { $gte: weekAgo },
      }),
      getDiscoveryState(),
    ]);

    return res.json({
      success: true,
      stats: {
        powerOfSale,
        estate,
        newThisWeek,
        lastSuccessfulSync: discovery?.lastSuccessAt || null,
      },
    });
  } catch (err) {
    console.error("classification stats error:", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to load classification stats",
    });
  }
}
