import express from "express";
import { attachListingAccess } from "../middleware/listingAccess.js";
import {
  searchClassifications,
  checkClassifications,
  getClassificationStats,
} from "../controller/classificationController.js";

const router = express.Router();

router.get("/search", attachListingAccess, searchClassifications);
router.post("/check", checkClassifications);
router.get("/stats", getClassificationStats);

export default router;
