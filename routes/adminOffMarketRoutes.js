import express from "express";
import upload from "../middleware/multer.js";
import {
  adminCreateOffMarket,
  adminDeleteOffMarket,
  adminListOffMarket,
  adminListOffMarketLeads,
  adminPatchOffMarket,
  adminUpdateOffMarket,
} from "../controller/offMarketController.js";

const router = express.Router();

router.get("/", adminListOffMarket);
router.post("/", upload.array("images", 4), adminCreateOffMarket);
router.get("/leads", adminListOffMarketLeads);
router.put("/:id", upload.array("images", 4), adminUpdateOffMarket);
router.patch("/:id", adminPatchOffMarket);
router.delete("/:id", adminDeleteOffMarket);

export default router;
