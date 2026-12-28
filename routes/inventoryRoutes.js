import express from "express";
import { attachListingAccess } from "../middleware/listingAccess.js";
import { requireAdmin } from "../middleware/adminAuth.js";
import {
  listInventory,
  getInventoryListing,
  inventoryStats,
  adminTriggerDiscovery,
} from "../controller/inventoryController.js";

const router = express.Router();

router.get("/", attachListingAccess, listInventory);
router.get("/stats", inventoryStats);
router.post("/discovery", requireAdmin, adminTriggerDiscovery);
router.get("/:listingKey", attachListingAccess, getInventoryListing);

export default router;
