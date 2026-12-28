/**
 * Single production Jev configuration.
 * Endpoint, model, prompt version, timeout, concurrency and retries live here.
 * Credentials stay in JEV_API_KEY. No additional environment variables.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const JEV_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
export const JEV_MODEL = "jev-1.16.0";
export const JEV_PROMPT_VERSION = "jev-sale-choice-5";
export const JEV_TIMEOUT_MS = 30_000;
export const JEV_MAX_CONCURRENCY = 2;
export const JEV_MAX_RETRIES = 3;
export const JEV_LABELS = ["POWER_OF_SALE", "ESTATE_SALE", "OTHER"];
export const JEV_PROMPT_PATH = path.join(__dirname, "jevClassificationPrompt.json");

export const JEV_SETUP_MESSAGE =
  "JEV_API_KEY is not set in the environment or searchomes_backend/.env.";

let cachedPrompt = null;
let cachedPromptHash = "";

export function loadJevClassificationPrompt() {
  if (cachedPrompt) return cachedPrompt;
  const raw = JSON.parse(fs.readFileSync(JEV_PROMPT_PATH, "utf8"));
  if (!raw?.questions?.sale_classification) {
    throw new Error("Pinned Jev prompt is missing sale_classification.");
  }
  cachedPrompt = raw;
  cachedPromptHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(raw.questions))
    .digest("hex");
  return cachedPrompt;
}

export function jevPromptHash() {
  loadJevClassificationPrompt();
  return cachedPromptHash;
}

export function getJevApiKey() {
  return process.env.JEV_API_KEY || "";
}

export const jevClassificationConfig = {
  endpoint: JEV_ENDPOINT,
  model: JEV_MODEL,
  promptVersion: JEV_PROMPT_VERSION,
  timeoutMs: JEV_TIMEOUT_MS,
  maxConcurrency: JEV_MAX_CONCURRENCY,
  maxRetries: JEV_MAX_RETRIES,
  labels: JEV_LABELS,
  promptPath: JEV_PROMPT_PATH,
};

export default jevClassificationConfig;
