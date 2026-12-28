import {
  getListingsPage,
  getListingByKey,
  applyListingHeaders,
} from "../services/inventory/listings.js";
import { runDiscoveryOnce, getDiscoveryState } from "../services/inventory/discovery.js";
import PropertyInventory from "../models/PropertyInventory.js";

export async function listInventory(req, res) {
  try {
    const hasAccess = Boolean(req.hasListingAccess);
    const payload = await getListingsPage(req.query, {
      hasAccess,
      verify: req.query.verify !== "0",
    });
    applyListingHeaders(res, hasAccess);
    return res.json(payload);
  } catch (error) {
    console.error("listInventory:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to load property listings",
    });
  }
}

export async function getInventoryListing(req, res) {
  try {
    const hasAccess = Boolean(req.hasListingAccess);
    const listing = await getListingByKey(req.params.listingKey, {
      hasAccess,
      verify: req.query.verify !== "0",
    });
    if (!listing) {
      return res.status(404).json({ success: false, message: "Listing not found" });
    }
    applyListingHeaders(res, hasAccess);
    return res.json({
      success: true,
      listingAccess: hasAccess ? "full" : "gated",
      listing,
    });
  } catch (error) {
    console.error("getInventoryListing:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to load property",
    });
  }
}

const normalizeCityName = (city) =>
  String(city || "")
    .trim()
    .replace(/\s+[CEW]\d{1,2}$/i, "");

export async function inventoryStats(req, res) {
  try {
    const category = String(req.query?.category || "").trim();
    if (category === "estate" || category === "power_of_sale") {
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const base = {
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: category,
      };
      const [activeListings, newThisWeek, cities] = await Promise.all([
        PropertyInventory.countDocuments(base),
        PropertyInventory.countDocuments({
          ...base,
          listingContractDate: { $gte: weekAgo },
        }),
        PropertyInventory.distinct("city", base),
      ]);
      const citiesCovered = new Set(
        cities.map(normalizeCityName).filter(Boolean)
      ).size;
      return res.json({
        success: true,
        stats: {
          category,
          activeListings,
          newThisWeek,
          citiesCovered,
        },
      });
    }

    const [active, powerOfSale, estate, other, discovery] = await Promise.all([
      PropertyInventory.countDocuments({ isActive: true, isDisplayEligible: true }),
      PropertyInventory.countDocuments({
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "power_of_sale",
      }),
      PropertyInventory.countDocuments({
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "estate",
      }),
      PropertyInventory.countDocuments({
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "other",
      }),
      getDiscoveryState(),
    ]);
    return res.json({
      success: true,
      stats: {
        active,
        powerOfSale,
        estate,
        other,
        discoveryCheckpoint: discovery.checkpointTimestamp,
        discoveryListingKey: discovery.checkpointListingKey,
        lastDiscoveryAt: discovery.lastSuccessAt,
        discoveryRunning: Boolean(discovery.isRunning),
      },
    });
  } catch (error) {
    console.error("inventoryStats:", error.message);
    return res.status(500).json({ success: false, message: "Unable to load stats" });
  }
}

export async function adminTriggerDiscovery(req, res) {
  try {
    const maxBatches = Math.min(
      20,
      Math.max(1, Number.parseInt(req.body?.maxBatches, 10) || 1)
    );
    const result = await runDiscoveryOnce({ maxBatches });
    return res.json({ success: true, result });
  } catch (error) {
    console.error("adminTriggerDiscovery:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to run discovery",
    });
  }
}

export default {
  listInventory,
  getInventoryListing,
  inventoryStats,
  adminTriggerDiscovery,
};
