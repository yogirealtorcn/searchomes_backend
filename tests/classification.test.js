import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { classificationConfig } from "../config/classificationConfig.js";
import {
  hasStoredJevClassification,
  toPublicBadge,
} from "../services/classification/storeClassification.js";
import { classifyWithJev } from "../services/classification/jevClassifier.js";
import {
  JEV_MODEL,
  JEV_PROMPT_VERSION,
  jevPromptHash,
} from "../config/jevClassificationConfig.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

function eligible(extra = {}) {
  return {
    ListingKey: "J1",
    StandardStatus: "Active",
    MlsStatus: "New",
    TransactionType: "For Sale",
    PropertyType: "Residential Freehold",
    InternetEntireListingDisplayYN: true,
    City: "Toronto",
    ListPrice: 500000,
    PublicRemarks: "Bank power of sale listing.",
    PrivateRemarks: "Mortgagee in possession.",
    ModificationTimestamp: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

describe("Jev publication policy", () => {
  it("publishes stored Jev categories and hides OTHER from badges", () => {
    assert.equal(classificationConfig.classifier, "jev");
    assert.equal(
      toPublicBadge({
        listingKey: "J1",
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "power_of_sale",
      }).label,
      "Power of Sale"
    );
    assert.equal(
      toPublicBadge({
        listingKey: "J2",
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "estate",
      }).label,
      "Estate Sale"
    );
    assert.equal(
      toPublicBadge({
        listingKey: "J3",
        isActive: true,
        isDisplayEligible: true,
        classificationCategory: "other",
      }),
      null
    );
  });

  it("treats a complete Jev inventory row as stored", () => {
    assert.equal(
      hasStoredJevClassification({
        classificationCategory: "power_of_sale",
        inputFingerprint: "a".repeat(64),
        classificationModel: JEV_MODEL,
        classificationPromptVersion: JEV_PROMPT_VERSION,
        classificationPromptHash: jevPromptHash(),
        classifiedAt: new Date(),
      }),
      true
    );
    assert.equal(hasStoredJevClassification({ classificationCategory: "power_of_sale" }), false);
  });
});

describe("Jev process and public API contracts", () => {
  it("prepares a dry-run Jev request without inventing a category", async () => {
    const result = await classifyWithJev(eligible(), { live: false });
    assert.equal(result.dryRun, true);
    assert.equal(result.category, undefined);
    assert.ok(result.inputFingerprint);
  });

  it("search controller and routes do not import a rule engine or openai", () => {
    const search = fs.readFileSync(
      path.join(root, "controller/classificationController.js"),
      "utf8"
    );
    const routes = fs.readFileSync(
      path.join(root, "routes/classificationRoutes.js"),
      "utf8"
    );
    const verify = fs.readFileSync(
      path.join(root, "services/inventory/verify.js"),
      "utf8"
    );
    assert.equal(search.includes("classifyProperty"), false);
    assert.equal(search.toLowerCase().includes("openai"), false);
    assert.equal(routes.toLowerCase().includes("openai"), false);
    assert.equal(verify.includes("classifyWithJev"), true);
    assert.equal(verify.includes("classifyProperty"), false);
  });

  it("rule packs and the rule classifier are gone from the backend", () => {
    for (const name of [
      "config/classificationRules.js",
      "config/classificationRulesV4.js",
      "config/classificationRulesV5.js",
      "config/classificationRulesV6.js",
      "config/classificationRulesV7.js",
      "services/classification/classifyProperty.js",
      "services/classification/extractFeatures.js",
      "services/classification/classificationSync.js",
      "services/classification/classificationRepository.js",
      "controller/adminClassificationController.js",
    ]) {
      assert.equal(fs.existsSync(path.join(root, name)), false, name);
    }
  });
});
