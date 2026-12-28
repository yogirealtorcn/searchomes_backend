#!/usr/bin/env node
/**
 * Download the eligible AMPRE inventory into the staging dataset.
 * npm run dataset:download
 * npm run dataset:download -- --resume
 */

import dotenv from "dotenv";

dotenv.config();

const { downloadAmpreDataset } = await import("../services/dataset/downloadAmpreDataset.js");

const result = await downloadAmpreDataset({
  resume: process.argv.includes("--resume"),
});
console.log(JSON.stringify(result, null, 2));
process.exit(result.complete === false && !result.alreadyDownloaded ? 1 : 0);
