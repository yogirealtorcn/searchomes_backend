/**
 * Import the local AMPRE dataset into PropertyInventory.
 * Dry run by default. Does not call AMPRE or Jev.
 *
 * Usage:
 *   node scripts/importLocalInventory.js
 *   node scripts/importLocalInventory.js --write --limit=100
 *   node scripts/importLocalInventory.js --write --confirm-reset
 */
import dotenv from "dotenv";
import fs from "fs";
import readline from "readline";
import path from "path";
import mongoose from "mongoose";

dotenv.config();
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const args = process.argv.slice(2);
const write = args.includes("--write");
const confirmReset = args.includes("--confirm-reset");
const limitArg = args.find((arg) => arg.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : null;

async function main() {
  const { ampreCurrentDir } = await import("../services/dataset/paths.js");
  const { listingFromDatasetRecord } = await import(
    "../services/inventory/mapListing.js"
  );
  const { isEligibleListing } = await import(
    "../services/inventory/eligibility.js"
  );
  const PropertyInventory = (await import("../models/PropertyInventory.js")).default;

  const file = path.join(ampreCurrentDir, "properties.jsonl");
  if (!fs.existsSync(file)) {
    throw new Error(`Missing local dataset: ${file}`);
  }

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });

  if (write && confirmReset) {
    await PropertyInventory.deleteMany({});
  }

  const stream = fs.createReadStream(file, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let scanned = 0;
  let eligible = 0;
  let written = 0;
  const sample = [];

  for await (const line of rl) {
    if (!line.trim()) continue;
    scanned += 1;
    const record = JSON.parse(line);
    if (!isEligibleListing(record)) continue;
    eligible += 1;
    const mapped = listingFromDatasetRecord(record);
    if (!mapped) continue;
    if (sample.length < 3) sample.push(mapped.listingKey);
    if (write) {
      await PropertyInventory.updateOne(
        { listingKey: mapped.listingKey },
        {
          $set: {
            ...mapped,
            lastVerifiedAt: null,
          },
        },
        { upsert: true }
      );
      written += 1;
    }
    if (limit && eligible >= limit) break;
  }

  const summary = {
    mode: write ? (confirmReset ? "WRITE_RESET" : "WRITE") : "DRY_RUN",
    scanned,
    eligible,
    written,
    sample,
    mongoWrites: write ? written : 0,
  };
  console.log(JSON.stringify(summary, null, 2));
  await mongoose.disconnect();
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
