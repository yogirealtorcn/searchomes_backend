#!/usr/bin/env node
/**
 * Incremental AMPRE refresh. Does not write MongoDB inventory.
 * npm run dataset:sync
 */

import dotenv from "dotenv";

dotenv.config();

const { syncAmpreDataset } = await import("../services/dataset/syncAmpreDataset.js");

const result = await syncAmpreDataset({
  write: process.argv.includes("--write"),
});
console.log(JSON.stringify(result, null, 2));
process.exit(0);
