/**
 * Manual discovery reconciliation. No cron.
 * Usage: node scripts/runInventoryDiscovery.js --maxBatches=3
 */
import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);

const args = process.argv.slice(2);
const maxArg = args.find((arg) => arg.startsWith("--maxBatches="));
const maxBatches = maxArg ? Number(maxArg.split("=")[1]) : 1;

async function main() {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  const { runDiscoveryOnce } = await import("../services/inventory/discovery.js");
  const result = await runDiscoveryOnce({ maxBatches });
  console.log(JSON.stringify(result, null, 2));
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
