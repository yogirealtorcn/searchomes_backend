/**
 * Production Jev classifier.
 * Uses the configured sale_classification prompt and the direct TypeSafe API.
 * Never classifies failures as OTHER.
 */

import crypto from "crypto";
import {
  JEV_FIELDS,
  blankField,
  fieldText,
  minimizeText,
  buildJevState,
} from "../jev/sanitize.js";
import {
  JEV_ENDPOINT,
  JEV_MODEL,
  JEV_PROMPT_VERSION,
  JEV_LABELS,
  JEV_SETUP_MESSAGE,
  getJevApiKey,
  jevPromptHash,
  loadJevClassificationPrompt,
} from "../../config/jevClassificationConfig.js";
import {
  buildProductionDecisionRequest,
  postJevClassification,
  JevClassificationError,
} from "./jevClient.js";
import { isEligibleListing } from "../inventory/mapListing.js";

export { JEV_MODEL, JEV_PROMPT_VERSION, JEV_ENDPOINT };

export function loadJevPrompt() {
  return loadJevClassificationPrompt();
}

export function buildNormalizedJevInput(property) {
  const fields = {};
  for (const name of JEV_FIELDS) {
    const source =
      property?.[name] ??
      property?.[name.charAt(0).toLowerCase() + name.slice(1)] ??
      "";
    const minimized = minimizeText(fieldText(source));
    if (!blankField(minimized.text)) fields[name] = minimized.text;
  }
  return buildJevState(fields);
}

export function fingerprintJevInput(state) {
  const ordered = {};
  for (const name of JEV_FIELDS) {
    if (state[name]) ordered[name] = state[name];
  }
  return crypto.createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

export function mapJevChoice(choice) {
  if (choice === "POWER_OF_SALE") return { category: "power_of_sale" };
  if (choice === "ESTATE_SALE") return { category: "estate" };
  if (choice === "OTHER") return { category: "other" };
  throw new Error("Unsupported Jev choice.");
}

export function shouldCallJev({
  existing,
  fingerprint,
  force = false,
  promptHash = jevPromptHash(),
} = {}) {
  if (force) return true;
  if (!existing) return true;
  if (existing.reclassifyPending) return true;
  if (!existing.inputFingerprint) return true;
  if (existing.inputFingerprint !== fingerprint) return true;
  const model = existing.classificationModel || existing.model;
  const promptVersion = existing.classificationPromptVersion || existing.promptVersion;
  const storedHash = existing.classificationPromptHash || existing.promptHash;
  if (model !== JEV_MODEL) return true;
  if (promptVersion !== JEV_PROMPT_VERSION) return true;
  if (!storedHash || storedHash !== promptHash) return true;
  if (!existing.classificationCategory && !existing.category) return true;
  if (!existing.classifiedAt) return true;
  return false;
}

export function buildDecisionRequest(state) {
  return buildProductionDecisionRequest(state);
}

/**
 * Classify one listing. Pass live:true and apiKey for real TypeSafe calls.
 * Dry mode returns the request fingerprint without contacting the provider.
 */
export async function classifyWithJev(property, options = {}) {
  const listingKey = String(property?.ListingKey || property?.listingKey || "").trim();
  if (!listingKey) throw new Error("ListingKey is required.");
  if (!isEligibleListing(property) && options.requireEligible !== false) {
    return {
      listingKey,
      skipped: true,
      reason: "ineligible",
    };
  }

  const promptHash = jevPromptHash();
  let state;
  try {
    state = buildNormalizedJevInput(property);
  } catch (error) {
    return {
      listingKey,
      failed: true,
      error: String(error?.message || error).slice(0, 400),
      category: null,
    };
  }
  const inputFingerprint = fingerprintJevInput(state);
  if (
    !shouldCallJev({
      existing: options.existing,
      fingerprint: inputFingerprint,
      force: options.force,
      promptHash,
    })
  ) {
    return {
      listingKey,
      reused: true,
      inputFingerprint,
      promptHash:
        options.existing.classificationPromptHash ||
        options.existing.promptHash ||
        promptHash,
      category:
        options.existing.classificationCategory || options.existing.category || null,
      model:
        options.existing.classificationModel || options.existing.model || JEV_MODEL,
      promptVersion:
        options.existing.classificationPromptVersion ||
        options.existing.promptVersion ||
        JEV_PROMPT_VERSION,
      confidence:
        options.existing.classificationConfidence ?? options.existing.confidence ?? null,
      probabilities:
        options.existing.classificationProbabilities ||
        options.existing.probabilities ||
        null,
      classifiedAt: options.existing.classifiedAt || null,
    };
  }

  const body = buildDecisionRequest(state);
  if (!options.live) {
    return {
      listingKey,
      dryRun: true,
      externalRequest: false,
      inputFingerprint,
      promptHash,
      request: body,
      model: JEV_MODEL,
      promptVersion: JEV_PROMPT_VERSION,
    };
  }

  const apiKey =
    options.apiKey !== undefined ? options.apiKey : getJevApiKey();
  if (!apiKey) {
    return {
      listingKey,
      failed: true,
      liveBlocked: true,
      message: JEV_SETUP_MESSAGE,
      inputFingerprint,
      promptHash,
      category: null,
    };
  }

  try {
    const parsed = await postJevClassification(body, {
      apiKey,
      live: true,
      fetchImpl: options.fetchImpl,
    });
    if (!JEV_LABELS.includes(parsed.choice)) {
      throw new JevClassificationError("schema", "Choice outside allowed labels.", {
        fatal: true,
      });
    }
    const mapped = mapJevChoice(parsed.choice);
    return {
      listingKey,
      ...mapped,
      classificationCategory: mapped.category,
      model: parsed.model || JEV_MODEL,
      promptVersion: JEV_PROMPT_VERSION,
      promptHash,
      confidence: parsed.confidence,
      probabilities: parsed.probabilities,
      inputFingerprint,
      usage: parsed.usage,
      classifiedAt: new Date(),
    };
  } catch (error) {
    return {
      listingKey,
      failed: true,
      fatal: error?.fatal === true,
      inputFingerprint,
      promptHash,
      retry: true,
      error: String(error?.message || error).slice(0, 400),
      category: null,
    };
  }
}

export default {
  loadJevPrompt,
  buildNormalizedJevInput,
  fingerprintJevInput,
  shouldCallJev,
  classifyWithJev,
  JEV_MODEL,
  JEV_PROMPT_VERSION,
};
