#!/usr/bin/env node
/**
 * Back up propertyclassifications and classificationsyncstates.
 * Does not delete data and does not use the cleanup database helper.
 */

import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const { withDatasetMongo } = await import("../services/dataset/mongo.js");
const { backupClassifications } = await import("../services/dataset/backupClassifications.js");

const result = await withDatasetMongo((db) => backupClassifications(db));
console.log(JSON.stringify({
  directory: result.directory,
  verified: result.manifest.verified,
  collections: result.manifest.collections.map((item) => ({
    collection: item.collection,
    documents: item.documents,
    bytes: item.bytes,
    sha256: item.sha256,
    statusCounts: item.statusCounts,
    ruleVersions: item.ruleVersions,
    manualOverrides: item.manualOverrides,
  })),
  deleted: 0,
}, null, 2));
process.exit(0);
