#!/usr/bin/env node
/**
 * Enrich the promoted local dataset with protected classification inputs.
 * Does not modify MongoDB.
 */

import dotenv from "dotenv";
import { enrichAmpreDataset } from "../services/dataset/enrichAmpreDataset.js";

dotenv.config();

try {
  const result = await enrichAmpreDataset();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.complete ? 0 : 1);
} catch (error) {
  console.error(JSON.stringify({
    complete: false,
    enriched: false,
    stage: error.stage || error.code || "enrichment",
    message: error.message,
  }));
  process.exit(1);
}
