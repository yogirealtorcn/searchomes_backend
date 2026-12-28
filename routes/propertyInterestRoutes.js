import express from "express";
import { attachListingAccess } from "../middleware/listingAccess.js";
import {
  createPropertyInterest,
  getPropertyInterest,
} from "../controller/propertyInterestController.js";

const router = express.Router();

router.get("/:listingKey", attachListingAccess, getPropertyInterest);
router.post("/", attachListingAccess, createPropertyInterest);

export default router;
