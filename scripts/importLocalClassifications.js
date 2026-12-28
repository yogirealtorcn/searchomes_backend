#!/usr/bin/env node
/**
 * Dry-run applying local Jev results onto PropertyInventory by default.
 * A real write requires --write. Does not delete listing documents.
 * Reads local Jev results only. Does not call AMPRE.
 *
 *   npm run dataset:import -- --results=data/jev-prod/results.jsonl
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
const { importDataset } = await import("../services/dataset/importClassifications.js");

const resultsFile = option("results");
const result = await withDatasetMongo((db) => importDataset(db, {
  resultsFile,
  write: process.argv.includes("--write"),
}));
console.log(JSON.stringify(result, null, 2));
process.exit(0);
