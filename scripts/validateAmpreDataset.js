#!/usr/bin/env node
/**
 * Validate the staged dataset and promote it when the checks pass.
 * Does not modify MongoDB.
 */

import dotenv from "dotenv";

dotenv.config();

const { validateAmpreDataset } = await import("../services/dataset/validateAmpreDataset.js");

const result = await validateAmpreDataset();
const printable = {
  ok: result.ok,
  errors: result.errors,
  records: result.records,
  uniqueListingKeys: result.uniqueListingKeys,
  liveEligibleCount: result.liveEligibleCount,
  promoted: result.promoted,
  mongoCleared: result.mongoCleared,
  apiCalls: result.apiCalls,
  privateRemarksStored: result.privateRemarksStored,
  enriched: result.enriched,
  completeEnrichedRun: result.completeEnrichedRun,
  protectedRecords: result.protectedRecords,
  recoveredPopulated: result.recoveredPopulated,
  coverage: result.classificationFieldCoverage,
};
console.log(JSON.stringify(printable, null, 2));
process.exit(result.ok ? 0 : 1);
