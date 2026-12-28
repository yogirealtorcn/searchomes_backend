/**
 * Resumable Jev classification of the local enriched AMPRE dataset.
 * Dry run by default. Does not call AMPRE.
 * Writes PropertyInventory classification fields only when --write is passed.
 *
 * Usage:
 *   npm run jev:classify-dataset
 *   npm run jev:classify-dataset -- --limit=10
 *   npm run jev:classify-dataset -- --all
 *   npm run jev:classify-dataset -- --live --limit=1
 *   npm run jev:classify-dataset -- --live --limit=100 --resume --write
 */
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import readline from "readline";
import mongoose from "mongoose";

dotenv.config();
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const args = process.argv.slice(2);
const live = args.includes("--live");
const write = args.includes("--write");
const resume = args.includes("--resume");
const all = args.includes("--all");
const limitArg = args.find((arg) => arg.startsWith("--limit="));
const limit = all ? null : limitArg ? Number(limitArg.split("=")[1]) : null;

let stopping = false;
let stopReason = "";

function persistProgress(progressFile, progress) {
  const temp = `${progressFile}.next`;
  fs.writeFileSync(temp, JSON.stringify(progress, null, 2), { mode: 0o600 });
  fs.renameSync(temp, progressFile);
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length || 1) },
    async () => {
      while (!stopping && cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(items[index], index);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

async function main() {
  const { ampreCurrentDir, ensurePrivateDir, dataRoot } = await import(
    "../services/dataset/paths.js"
  );
  const {
    RESTRICTED_FILE,
    loadOrCreateKey,
    loadRestrictedIndex,
    joinProtected,
  } = await import("../services/dataset/restrictedStore.js");
  const {
    classifyWithJev,
    fingerprintJevInput,
    buildNormalizedJevInput,
    shouldCallJev,
    JEV_MODEL,
    JEV_PROMPT_VERSION,
  } = await import("../services/classification/jevClassifier.js");
  const {
    JEV_MAX_CONCURRENCY,
    JEV_SETUP_MESSAGE,
    getJevApiKey,
    jevPromptHash,
  } = await import("../config/jevClassificationConfig.js");
  const { isEligibleListing } = await import("../services/inventory/mapListing.js");
  const PropertyInventory = (await import("../models/PropertyInventory.js")).default;
  const { saveJevClassification, markClassificationRetry } = await import(
    "../services/classification/storeClassification.js"
  );

  process.on("SIGINT", () => {
    stopping = true;
    stopReason = "SIGINT";
  });
  process.on("SIGTERM", () => {
    stopping = true;
    stopReason = "SIGTERM";
  });

  const promptHash = jevPromptHash();
  const progressDir = path.join(dataRoot, "jev-prod");
  ensurePrivateDir(progressDir);
  const progressFile = path.join(progressDir, "progress.json");
  const resultsFile = path.join(progressDir, "results.jsonl");
  let progress = {
    promptVersion: JEV_PROMPT_VERSION,
    promptHash,
    model: JEV_MODEL,
    completed: {},
    failed: {},
    usage: { inputTokens: 0, outputTokens: 0 },
    lastListingKey: "",
  };
  if (resume && fs.existsSync(progressFile)) {
    const saved = JSON.parse(fs.readFileSync(progressFile, "utf8"));
    if (saved.promptHash === promptHash && saved.promptVersion === JEV_PROMPT_VERSION) {
      progress = {
        ...progress,
        ...saved,
        completed: saved.completed || {},
        failed: saved.failed || {},
        usage: saved.usage || progress.usage,
      };
    }
  }

  const propertiesFile = path.join(ampreCurrentDir, "properties.jsonl");
  if (!fs.existsSync(propertiesFile)) {
    throw new Error(`Missing local dataset: ${propertiesFile}`);
  }

  if (live && !getJevApiKey()) {
    throw new Error(JEV_SETUP_MESSAGE);
  }

  const restrictedPath = path.join(ampreCurrentDir, RESTRICTED_FILE);
  let restricted = null;
  if (fs.existsSync(restrictedPath)) {
    const key = loadOrCreateKey(undefined, { allowCreate: false });
    restricted = await loadRestrictedIndex(restrictedPath, key, { decrypt: true });
  }

  if (write) {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  }

  if (write && !live) {
    throw new Error("--write requires --live.");
  }

  const stream = fs.createReadStream(propertiesFile, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  const summary = {
    mode: live ? (write ? "LIVE_WRITE" : "LIVE_DRY") : "DRY_RUN",
    model: JEV_MODEL,
    promptVersion: JEV_PROMPT_VERSION,
    promptHash,
    scanned: 0,
    eligible: 0,
    skippedFingerprint: 0,
    skippedDuplicate: 0,
    dryRun: 0,
    success: 0,
    failed: 0,
    reused: 0,
    externalRequests: 0,
    inputTokens: progress.usage.inputTokens || 0,
    outputTokens: progress.usage.outputTokens || 0,
    stopped: false,
    stopReason: "",
  };

  const seen = new Set();
  let batch = [];
  const considered = () =>
    summary.success +
    summary.dryRun +
    summary.failed +
    summary.skippedFingerprint +
    summary.reused;

  const flushBatch = async () => {
    if (!batch.length) return;
    const current = batch;
    batch = [];
    await mapPool(current, JEV_MAX_CONCURRENCY, async (item) => {
      if (stopping) return;
      const { property, listingKey, existing, fingerprint, forceRetry } = item;
      const result = await classifyWithJev(property, {
        live,
        apiKey: getJevApiKey(),
        existing,
        force: forceRetry,
      });

      if (result.dryRun) {
        summary.dryRun += 1;
        progress.completed[listingKey] = { fingerprint, dryRun: true, promptHash };
      } else if (result.failed || result.liveBlocked) {
        summary.failed += 1;
        progress.failed[listingKey] = result.error || result.message || "failed";
        if (write) {
          await markClassificationRetry(listingKey);
        }
        if (result.fatal) {
          stopping = true;
          stopReason = result.error || result.message || "fatal";
        }
      } else if (result.reused) {
        summary.reused += 1;
        summary.skippedFingerprint += 1;
        progress.completed[listingKey] = { fingerprint, reused: true, promptHash };
        delete progress.failed[listingKey];
      } else {
        summary.success += 1;
        summary.externalRequests += 1;
        summary.inputTokens += result.usage?.input_tokens || 0;
        summary.outputTokens += result.usage?.output_tokens || 0;
        progress.usage = {
          inputTokens: summary.inputTokens,
          outputTokens: summary.outputTokens,
        };
        progress.completed[listingKey] = {
          fingerprint,
          choice: result.category || "other",
          confidence: result.confidence,
          promptHash,
        };
        delete progress.failed[listingKey];
        fs.appendFileSync(
          resultsFile,
          `${JSON.stringify({
            listingKey,
            category: result.category,
            model: result.model,
            promptVersion: result.promptVersion,
            promptHash: result.promptHash,
            confidence: result.confidence,
            probabilities: result.probabilities,
            inputFingerprint: result.inputFingerprint,
            classifiedAt: result.classifiedAt,
          })}\n`,
          { mode: 0o600 }
        );
        if (write && result.category) {
          await saveJevClassification(listingKey, result);
        }
      }

      progress.lastListingKey = listingKey;
      persistProgress(progressFile, progress);
      if (considered() % 25 === 0) {
        console.error(
          JSON.stringify({
            progress: considered(),
            success: summary.success,
            failed: summary.failed,
            reused: summary.reused,
            inputTokens: summary.inputTokens,
            outputTokens: summary.outputTokens,
          })
        );
      }
    });
  };

  for await (const line of rl) {
    if (stopping) break;
    if (!line.trim()) continue;
    summary.scanned += 1;
    const publicRecord = JSON.parse(line);
    if (!isEligibleListing(publicRecord)) continue;
    summary.eligible += 1;

    let property = publicRecord;
    if (restricted) {
      const entry = restricted.get(String(publicRecord.ListingKey));
      if (!entry) {
        summary.failed += 1;
        progress.failed[String(publicRecord.ListingKey)] = "missing_restricted_input";
        persistProgress(progressFile, progress);
        continue;
      }
      try {
        property = joinProtected(publicRecord, entry, { inputs: "full" });
      } catch {
        summary.failed += 1;
        progress.failed[String(publicRecord.ListingKey)] = "restricted_join_failed";
        persistProgress(progressFile, progress);
        continue;
      }
    }

    const listingKey = String(property.ListingKey);
    if (seen.has(listingKey)) {
      summary.skippedDuplicate += 1;
      continue;
    }
    seen.add(listingKey);

    let existing = null;
    if (write) {
      existing = await PropertyInventory.findOne({ listingKey }).lean();
    }

    let state;
    try {
      state = buildNormalizedJevInput(property);
    } catch {
      summary.failed += 1;
      progress.failed[listingKey] = "empty_input";
      persistProgress(progressFile, progress);
      continue;
    }
    const fingerprint = fingerprintJevInput(state);
    const completed = progress.completed[listingKey];
    const forceRetry = resume && Boolean(progress.failed[listingKey]);
    if (
      resume &&
      completed &&
      !completed.dryRun &&
      completed.fingerprint === fingerprint &&
      completed.promptHash === promptHash &&
      !progress.failed[listingKey]
    ) {
      summary.skippedFingerprint += 1;
      if (limit && considered() >= limit) break;
      continue;
    }

    if (
      existing &&
      !shouldCallJev({ existing, fingerprint, promptHash })
    ) {
      summary.skippedFingerprint += 1;
      progress.completed[listingKey] = { fingerprint, reused: true, promptHash };
      if (limit && considered() >= limit) break;
      continue;
    }

    batch.push({ property, listingKey, existing, fingerprint, forceRetry });
    if (batch.length >= JEV_MAX_CONCURRENCY) {
      await flushBatch();
    }
    if (limit && considered() + batch.length >= limit) {
      await flushBatch();
      break;
    }
  }

  await flushBatch();
  summary.stopped = stopping;
  summary.stopReason = stopReason;
  persistProgress(progressFile, progress);

  console.log(JSON.stringify({ ...summary, progressFile, resultsFile }, null, 2));
  if (write) await mongoose.disconnect();
  if (stopping && stopReason && stopReason !== "SIGINT" && stopReason !== "SIGTERM") {
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(JSON.stringify({ error: error.message }));
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  process.exit(1);
});
