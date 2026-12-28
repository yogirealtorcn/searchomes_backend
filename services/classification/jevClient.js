/**
 * Direct TypeSafe Jev System One client for production classification.
 * Live calls require JEV_API_KEY. Failures are never mapped to OTHER.
 */

import {
  JEV_ENDPOINT,
  JEV_LABELS,
  JEV_MAX_RETRIES,
  JEV_MODEL,
  JEV_SETUP_MESSAGE,
  JEV_TIMEOUT_MS,
  loadJevClassificationPrompt,
} from "../../config/jevClassificationConfig.js";
import { JEV_FIELDS } from "../jev/sanitize.js";

const SUM_TOLERANCE = 0.02;

export class JevClassificationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
    this.fatal = details.fatal === true;
    this.retryAfter = details.retryAfter || "";
  }
}

export function retryDelayMs(attempt, retryAfterHeader, random = Math.random) {
  if (retryAfterHeader != null && String(retryAfterHeader).trim() !== "") {
    const numeric = Number(retryAfterHeader);
    if (Number.isFinite(numeric)) return Math.min(Math.max(numeric, 0) * 1000, 60_000);
    const dated = Date.parse(String(retryAfterHeader));
    if (!Number.isNaN(dated)) return Math.min(Math.max(dated - Date.now(), 0), 60_000);
  }
  return Math.min(500 * 2 ** attempt + Math.floor(random() * 250), 30_000);
}

export function assertClassificationRequest(body) {
  if (Array.isArray(body)) {
    throw new JevClassificationError("schema", "Send one decision request, not the request array.", {
      fatal: true,
    });
  }
  if (!body || body.model !== JEV_MODEL) {
    throw new JevClassificationError("model", `The request model must be ${JEV_MODEL}.`, {
      fatal: true,
    });
  }
  const questions = body.questions || {};
  const names = Object.keys(questions);
  if (
    names.length !== 1 ||
    names[0] !== "sale_classification" ||
    questions.sale_classification?.type !== "choice"
  ) {
    throw new JevClassificationError(
      "schema",
      "The request must contain only the sale_classification choice.",
      { fatal: true }
    );
  }
  const criteria = Object.keys(questions.sale_classification.criteria || {});
  if (criteria.length !== JEV_LABELS.length || JEV_LABELS.some((label) => !criteria.includes(label))) {
    throw new JevClassificationError("schema", "The choice criteria do not match the pinned labels.", {
      fatal: true,
    });
  }
  for (const name of Object.keys(body.state || {})) {
    if (!JEV_FIELDS.includes(name)) {
      throw new JevClassificationError(
        "schema",
        "The decision request includes a field that is not listing text.",
        { fatal: true }
      );
    }
  }
  for (const blocked of ["ListingKey", "listingKey", "UnparsedAddress", "ListPrice"]) {
    if (Object.hasOwn(body, blocked) || Object.hasOwn(body.state || {}, blocked)) {
      throw new JevClassificationError(
        "schema",
        "The decision request includes a field that is not listing text.",
        { fatal: true }
      );
    }
  }
  return body;
}

function inUnit(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function readUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const input = Number(usage.input_tokens);
  const output = Number(usage.output_tokens);
  if (!Number.isFinite(input) && !Number.isFinite(output)) return null;
  return {
    input_tokens: Number.isFinite(input) ? input : 0,
    output_tokens: Number.isFinite(output) ? output : 0,
  };
}

export function parseJevClassificationResponse(payload) {
  if (!payload || typeof payload !== "object") {
    throw new JevClassificationError("schema", "Jev returned an unreadable decision.", {
      fatal: true,
    });
  }
  if (payload.model && payload.model !== JEV_MODEL && !String(payload.model).startsWith(JEV_MODEL)) {
    throw new JevClassificationError("model", `Jev returned a model other than ${JEV_MODEL}.`, {
      fatal: true,
    });
  }
  const answer = payload.answers?.sale_classification;
  if (!answer || answer.type !== "choice") {
    throw new JevClassificationError(
      "schema",
      "The decision response did not contain a sale_classification choice.",
      { fatal: true }
    );
  }
  if (!JEV_LABELS.includes(answer.choice)) {
    throw new JevClassificationError(
      "schema",
      "The choice is outside POWER_OF_SALE, ESTATE_SALE and OTHER.",
      { fatal: true }
    );
  }
  if (typeof answer.confidence !== "number" || !inUnit(answer.confidence)) {
    throw new JevClassificationError("schema", "Choice confidence is missing or outside 0 to 1.", {
      fatal: true,
    });
  }
  const probabilities = answer.probabilities;
  if (!probabilities || typeof probabilities !== "object" || Array.isArray(probabilities)) {
    throw new JevClassificationError("schema", "Choice probabilities are missing.", { fatal: true });
  }
  const distribution = {};
  let sum = 0;
  for (const label of JEV_LABELS) {
    const value = probabilities[label];
    if (typeof value !== "number" || !inUnit(value)) {
      throw new JevClassificationError("schema", "A choice probability is missing or outside 0 to 1.", {
        fatal: true,
      });
    }
    distribution[label] = value;
    sum += value;
  }
  if (Object.keys(probabilities).length !== JEV_LABELS.length || Math.abs(sum - 1) > SUM_TOLERANCE) {
    throw new JevClassificationError("schema", "Choice probabilities do not match the three labels.", {
      fatal: true,
    });
  }
  return {
    model: payload.model || JEV_MODEL,
    choice: answer.choice,
    confidence: answer.confidence,
    probabilities: distribution,
    usage: readUsage(payload.usage),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postOnce(body, options) {
  const fetchImpl = options.fetchImpl || fetch;
  let response;
  try {
    response = await fetchImpl(JEV_ENDPOINT, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs || JEV_TIMEOUT_MS),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new JevClassificationError("timeout", "Jev request timed out.");
    }
    if (String(error?.message || "").toLowerCase().includes("redirect")) {
      throw new JevClassificationError("redirect", "Jev redirects are disabled.", { fatal: true });
    }
    throw new JevClassificationError("network", "Jev request failed.");
  }

  if (response.status === 401 || response.status === 403) {
    throw new JevClassificationError("unauthorized", "Jev refused JEV_API_KEY.", { fatal: true });
  }
  if (response.status === 402) {
    throw new JevClassificationError("billing", "Jev refused the request for insufficient credits.", {
      fatal: true,
    });
  }
  if (response.status === 429) {
    throw new JevClassificationError("rate_limited", "Jev rate limit.", {
      retryAfter: response.headers?.get?.("retry-after") || "",
    });
  }
  if (response.status === 400) {
    throw new JevClassificationError("schema", "Jev rejected the decision schema.", { fatal: true });
  }
  if (response.status >= 500 || response.status === 408) {
    throw new JevClassificationError("unavailable", "Jev was unavailable.");
  }
  if (!response.ok) {
    throw new JevClassificationError("provider", "Jev returned an unexpected status.", {
      fatal: true,
    });
  }
  try {
    return parseJevClassificationResponse(await response.json());
  } catch (error) {
    if (error instanceof JevClassificationError) throw error;
    throw new JevClassificationError("schema", "Jev response was not valid JSON.", { fatal: true });
  }
}

export async function postJevClassification(body, options = {}) {
  assertClassificationRequest(body);
  if (!options.live) {
    throw new JevClassificationError("dry_run", "Jev network access requires --live.", {
      fatal: true,
    });
  }
  if (!options.apiKey || typeof options.apiKey !== "string" || !options.apiKey.trim()) {
    throw new JevClassificationError("missing_key", JEV_SETUP_MESSAGE, { fatal: true });
  }

  const maxRetries = options.maxRetries ?? JEV_MAX_RETRIES;
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      options.onAttempt?.();
      return await postOnce(body, options);
    } catch (error) {
      lastError = error;
      const retryable =
        error instanceof JevClassificationError &&
        !error.fatal &&
        ["timeout", "network", "rate_limited", "unavailable"].includes(error.code);
      if (!retryable || attempt === maxRetries) throw error;
      await sleep(retryDelayMs(attempt, error.retryAfter));
    }
  }
  throw lastError;
}

export function buildProductionDecisionRequest(state) {
  const prompt = loadJevClassificationPrompt();
  return {
    model: JEV_MODEL,
    state,
    questions: prompt.questions,
  };
}

export default {
  postJevClassification,
  parseJevClassificationResponse,
  buildProductionDecisionRequest,
  JevClassificationError,
};
