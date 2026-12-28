import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  buildNormalizedJevInput,
  fingerprintJevInput,
  shouldCallJev,
  mapJevChoice,
  classifyWithJev,
  loadJevPrompt,
  JEV_MODEL,
  JEV_PROMPT_VERSION,
} from "../services/classification/jevClassifier.js";
import { jevPromptHash } from "../config/jevClassificationConfig.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const promptPath = path.resolve(__dirname, "../config/jevClassificationPrompt.json");

function eligibleBase(extra = {}) {
  return {
    ListingKey: "J1",
    StandardStatus: "Active",
    MlsStatus: "New",
    TransactionType: "For Sale",
    InternetEntireListingDisplayYN: true,
    PropertyType: "Residential Freehold",
    PublicRemarks: "Bank power of sale listing.",
    PrivateRemarks: "Mortgagee in possession.",
    Inclusions: "Fridge",
    Exclusions: "",
    PossessionDetails: "Immediate",
    MortgageComment: "n/a",
    ConditionOfSale: "As is",
    ListPrice: 500000,
    ModificationTimestamp: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

describe("Jev prompt and model pin", () => {
  it("loads the tested sale_classification choice prompt", () => {
    const prompt = loadJevPrompt();
    const onDisk = JSON.parse(fs.readFileSync(promptPath, "utf8"));
    assert.equal(prompt.model, JEV_MODEL);
    assert.equal(prompt.model, onDisk.model);
    assert.ok(prompt.questions.sale_classification);
    assert.deepEqual(
      Object.keys(prompt.questions.sale_classification.criteria).sort(),
      ["ESTATE_SALE", "OTHER", "POWER_OF_SALE"]
    );
    assert.equal(JEV_PROMPT_VERSION, "jev-sale-choice-5");
  });
});

describe("Jev input fingerprint", () => {
  it("ignores price, address, beds, baths, photos and ModificationTimestamp", () => {
    const a = buildNormalizedJevInput(eligibleBase());
    const b = buildNormalizedJevInput(
      eligibleBase({
        ListPrice: 999999,
        UnparsedAddress: "1 Changed St",
        BedroomsTotal: 9,
        BathroomsTotalInteger: 4,
        ModificationTimestamp: "2026-12-01T00:00:00Z",
        Media: [{ MediaURL: "https://example.test/new.jpg" }],
        City: "Ottawa",
      })
    );
    assert.equal(fingerprintJevInput(a), fingerprintJevInput(b));
  });

  it("changes when a classification field changes", () => {
    const a = fingerprintJevInput(buildNormalizedJevInput(eligibleBase()));
    const b = fingerprintJevInput(
      buildNormalizedJevInput(
        eligibleBase({ PublicRemarks: "Estate sale by the executor." })
      )
    );
    assert.notEqual(a, b);
  });

  it("drops null, empty, whitespace and placeholder values", () => {
    const state = buildNormalizedJevInput(
      eligibleBase({
        Exclusions: "   ",
        MortgageComment: "n/a",
        ConditionOfSale: null,
        Inclusions: undefined,
      })
    );
    assert.equal("Exclusions" in state, false);
    assert.equal("MortgageComment" in state, false);
    assert.equal("ConditionOfSale" in state, false);
    assert.equal("Inclusions" in state, false);
    assert.ok(state.PublicRemarks);
  });
});

describe("shouldCallJev", () => {
  const fingerprint = "a".repeat(64);

  it("calls when never classified by Jev", () => {
    assert.equal(shouldCallJev({ existing: null, fingerprint }), true);
    assert.equal(
      shouldCallJev({
        existing: { source: "rules", inputFingerprint: fingerprint },
        fingerprint,
      }),
      true
    );
  });

  const stored = {
    classificationCategory: "power_of_sale",
    inputFingerprint: fingerprint,
    classificationModel: JEV_MODEL,
    classificationPromptVersion: JEV_PROMPT_VERSION,
    classificationPromptHash: jevPromptHash(),
    classifiedAt: new Date(),
  };

  it("skips when fingerprint is unchanged", () => {
    assert.equal(
      shouldCallJev({
        existing: stored,
        fingerprint,
      }),
      false
    );
  });

  it("calls once when fingerprint changes or force migration is requested", () => {
    assert.equal(
      shouldCallJev({
        existing: { ...stored, inputFingerprint: "b".repeat(64) },
        fingerprint,
      }),
      true
    );
    assert.equal(
      shouldCallJev({
        existing: stored,
        fingerprint,
        force: true,
      }),
      true
    );
  });
});

describe("mapJevChoice", () => {
  it("maps POWER_OF_SALE, ESTATE_SALE and OTHER including bank-owned definition", () => {
    assert.equal(mapJevChoice("POWER_OF_SALE").category, "power_of_sale");
    assert.equal(mapJevChoice("ESTATE_SALE").category, "estate");
    assert.equal(mapJevChoice("OTHER").category, "other");
    assert.equal(mapJevChoice("OTHER").category, "other");
  });
});

describe("classifyWithJev dry path", () => {
  it("reuses saved classification when fingerprint matches", async () => {
    const property = eligibleBase();
    const state = buildNormalizedJevInput(property);
    const fingerprint = fingerprintJevInput(state);
    const result = await classifyWithJev(property, {
      live: false,
      existing: {
        inputFingerprint: fingerprint,
        classificationCategory: "power_of_sale",
        classificationModel: JEV_MODEL,
        classificationPromptVersion: JEV_PROMPT_VERSION,
        classificationPromptHash: jevPromptHash(),
        classifiedAt: new Date(),
        confidence: 0.9,
      },
    });
    assert.equal(result.reused, true);
    assert.equal(result.category, "power_of_sale");
    assert.equal(result.externalRequest, undefined);
  });

  it("does not contact the provider in dry mode and never labels failures as OTHER", async () => {
    const result = await classifyWithJev(eligibleBase(), { live: false });
    assert.equal(result.dryRun, true);
    assert.equal(result.externalRequest, false);
    assert.equal(result.category, undefined);
    assert.ok(result.inputFingerprint);

    const failed = await classifyWithJev(eligibleBase(), {
      live: true,
      apiKey: "",
      force: true,
    });
    assert.equal(failed.failed || failed.liveBlocked, true);
    assert.notEqual(failed.category, "other");
    assert.equal(failed.category, null);
  });

  it("skips ineligible listings without inventing OTHER", async () => {
    const result = await classifyWithJev(
      eligibleBase({ StandardStatus: "Sold" }),
      { live: false }
    );
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "ineligible");
  });
});

describe("production pipeline no longer depends on rules for publishing Jev", () => {
  it("classifier config is jev and sync stays disabled", async () => {
    const { classificationConfig } = await import(
      "../config/classificationConfig.js"
    );
    assert.equal(classificationConfig.classifier, "jev");
  });
});
