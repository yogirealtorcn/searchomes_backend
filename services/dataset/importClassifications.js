/**
 * Apply local Jev results onto existing PropertyInventory documents.
 * Dry run by default. Writes require --write.
 * Does not delete listing documents or rename collections.
 */

import fs from "fs";
import {
  JEV_MODEL,
  JEV_PROMPT_VERSION,
  jevPromptHash,
} from "../../config/jevClassificationConfig.js";
import { readJsonl } from "./jsonl.js";

const ALLOWED = new Set(["power_of_sale", "estate", "other"]);

export function assertImportFlags({ write = false } = {}) {
  return { dryRun: !write };
}

function inventoryPatch(row) {
  const category = row.category;
  if (!ALLOWED.has(category)) {
    throw new Error(`Import refused: ${row.listingKey} has no Jev category.`);
  }
  return {
    classificationCategory: category,
    classificationConfidence: row.confidence ?? null,
    classificationProbabilities: row.probabilities || undefined,
    inputFingerprint: row.inputFingerprint || "",
    classificationModel: row.model || JEV_MODEL,
    classificationPromptVersion: row.promptVersion || JEV_PROMPT_VERSION,
    classificationPromptHash: row.promptHash || jevPromptHash(),
    classifiedAt: row.classifiedAt ? new Date(row.classifiedAt) : new Date(),
    reclassifyPending: false,
  };
}

async function summarizeResults(resultsFile) {
  if (!resultsFile) throw new Error("Pass --results=path to a Jev results.jsonl file.");
  if (!fs.existsSync(resultsFile)) throw new Error(`No local Jev results to import: ${resultsFile}`);
  let records = 0;
  const keys = new Set();
  const counts = { powerOfSale: 0, estate: 0, other: 0, failed: 0 };
  for await (const row of readJsonl(resultsFile)) {
    if (!row.value?.listingKey) throw new Error("Classification results contain an unreadable row.");
    if (row.value.failed) {
      counts.failed += 1;
      continue;
    }
    if (!ALLOWED.has(row.value.category)) {
      throw new Error(`Import refused: ${row.value.listingKey} has no Jev category.`);
    }
    if (keys.has(row.value.listingKey)) throw new Error("Classification results contain a duplicate listing.");
    keys.add(row.value.listingKey);
    records += 1;
    if (row.value.category === "power_of_sale") counts.powerOfSale += 1;
    if (row.value.category === "estate") counts.estate += 1;
    if (row.value.category === "other") counts.other += 1;
  }
  return { file: resultsFile, records, counts, keys };
}

export async function planDatasetImport(db, { resultsFile } = {}) {
  const proposed = await summarizeResults(resultsFile);
  const current = await db.collection("propertyinventories").countDocuments({
    classificationCategory: { $in: ["power_of_sale", "estate", "other"] },
  });
  return {
    mode: "DRY_RUN",
    writes: 0,
    httpRequests: 0,
    mongoWrites: 0,
    classifier: "jev",
    resultsFile: proposed.file,
    currentClassifiedInventory: current,
    proposed: {
      documents: proposed.records,
      counts: proposed.counts,
    },
    listingDocumentsDeleted: 0,
    blockedReasons: [
      proposed.counts.failed ? `${proposed.counts.failed} failed classifications` : "",
    ].filter(Boolean),
  };
}

export async function importDataset(db, { write = false, resultsFile } = {}) {
  const flags = assertImportFlags({ write });
  const plan = await planDatasetImport(db, { resultsFile });
  if (flags.dryRun) return plan;
  if (plan.blockedReasons.length) {
    throw new Error(`Import refused: ${plan.blockedReasons.join("; ")}`);
  }

  const inventory = db.collection("propertyinventories");
  let written = 0;
  let missing = 0;
  for await (const row of readJsonl(resultsFile)) {
    if (row.value?.failed || !row.value?.listingKey) continue;
    const result = await inventory.updateOne(
      { listingKey: row.value.listingKey },
      { $set: inventoryPatch(row.value) }
    );
    if (result.matchedCount) written += 1;
    else missing += 1;
  }

  return {
    mode: "WRITE",
    writes: written,
    missingInventory: missing,
    classifier: "jev",
    listingDocumentsDeleted: 0,
  };
}
