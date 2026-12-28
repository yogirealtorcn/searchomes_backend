/**
 * Persist Jev results on PropertyInventory.
 * Failures never overwrite a previous successful category with OTHER.
 */

import PropertyInventory from "../../models/PropertyInventory.js";
import {
  JEV_MODEL,
  JEV_PROMPT_VERSION,
  jevPromptHash,
} from "../../config/jevClassificationConfig.js";

const CATEGORY_LABELS = {
  power_of_sale: "Power of Sale",
  estate: "Estate Sale",
};

export function hasStoredJevClassification(doc, promptHash = jevPromptHash()) {
  if (!doc?.classificationCategory) return false;
  if (!["power_of_sale", "estate", "other"].includes(doc.classificationCategory)) {
    return false;
  }
  if (!doc.inputFingerprint) return false;
  if (doc.classificationModel !== JEV_MODEL) return false;
  if (doc.classificationPromptVersion !== JEV_PROMPT_VERSION) return false;
  if (doc.classificationPromptHash !== promptHash) return false;
  return Boolean(doc.classifiedAt);
}

export function toPublicBadge(doc) {
  if (!doc?.isActive || !doc?.isDisplayEligible) return null;
  if (doc.classificationCategory === "power_of_sale" || doc.classificationCategory === "estate") {
    return {
      listingKey: doc.listingKey,
      category: doc.classificationCategory,
      label: CATEGORY_LABELS[doc.classificationCategory],
    };
  }
  return null;
}

export async function saveJevClassification(listingKey, result) {
  if (!listingKey || !result?.category) return null;
  if (!["power_of_sale", "estate", "other"].includes(result.category)) {
    throw new Error("Jev category must be power_of_sale, estate or other.");
  }

  return PropertyInventory.findOneAndUpdate(
    { listingKey },
    {
      $set: {
        classificationCategory: result.category,
        classificationConfidence: result.confidence ?? null,
        classificationProbabilities: result.probabilities || undefined,
        inputFingerprint: result.inputFingerprint || "",
        classificationModel: result.model || JEV_MODEL,
        classificationPromptVersion: result.promptVersion || JEV_PROMPT_VERSION,
        classificationPromptHash: result.promptHash || jevPromptHash(),
        classifiedAt: result.classifiedAt || new Date(),
        reclassifyPending: false,
      },
    },
    { new: true }
  );
}

export async function markClassificationRetry(listingKey) {
  if (!listingKey) return null;
  return PropertyInventory.findOneAndUpdate(
    { listingKey },
    { $set: { reclassifyPending: true } },
    { new: true }
  );
}

export default {
  hasStoredJevClassification,
  toPublicBadge,
  saveJevClassification,
  markClassificationRetry,
};
