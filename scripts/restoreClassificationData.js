#!/usr/bin/env node
/**
 * Verify a classification backup. --write restores only the two
 * classification collections.
 * npm run dataset:restore
 * npm run dataset:restore -- --from=data/backups/<timestamp> --write
 */

import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

function option(name) {
  const hit = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : "";
}

const { withDatasetMongo } = await import("../services/dataset/mongo.js");
const { restoreClassifications } = await import("../services/dataset/restoreClassifications.js");

const result = await withDatasetMongo((db) => restoreClassifications(db, {
  from: option("from"),
  write: process.argv.includes("--write"),
}));
console.log(JSON.stringify(result, null, 2));
process.exit(0);
