import express from "express";
import { attachListingAccess } from "../middleware/listingAccess.js";
import {
  createOffMarketLead,
  getPublicOffMarket,
  listPublicOffMarket,
} from "../controller/offMarketController.js";

const router = express.Router();

router.get("/", attachListingAccess, listPublicOffMarket);
router.post("/leads", createOffMarketLead);
router.get("/:id", attachListingAccess, getPublicOffMarket);

export default router;
