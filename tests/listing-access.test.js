import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import {
  sanitizeListingPayload,
  toPublicAddress,
  userHasListingAccess,
} from "../utils/sanitizeListing.js";

const valid = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: "416-555-0199",
};

test("listing access requires all three valid details", () => {
  assert.equal(userHasListingAccess(null), false);
  assert.equal(userHasListingAccess(undefined), false);

  for (const name of [false, true]) {
    for (const email of [false, true]) {
      for (const phone of [false, true]) {
        const user = {
          name: name ? valid.name : "",
          email: email ? valid.email : "",
          phone: phone ? valid.phone : "",
        };
        assert.equal(
          userHasListingAccess(user),
          name && email && phone,
          `name=${name} email=${email} phone=${phone}`
        );
      }
    }
  }

  assert.equal(
    userHasListingAccess({ name: "  ", email: valid.email, phone: valid.phone }),
    false
  );
  assert.equal(
    userHasListingAccess({ name: valid.name, email: "not-an-email", phone: valid.phone }),
    false
  );
  assert.equal(
    userHasListingAccess({ name: valid.name, email: valid.email, phone: "123" }),
    false
  );
});

test("public address keeps city, region, and province only", () => {
  assert.equal(
    toPublicAddress({
      UnparsedAddress: "786 KINGS HWY, Fort Frances, ON P9A 2X4, Rainy River",
      City: "Fort Frances",
      StateOrProvince: "ON",
      CityRegion: "Rainy River",
      PostalCode: "P9A 2X4",
    }),
    "Fort Frances, ON, Rainy River"
  );
});

const sample = () => ({
  ListingKey: "X1",
  ListPrice: 750000,
  OriginalListPrice: 800000,
  ClosePrice: 700000,
  StreetNumber: "786",
  StreetName: "KINGS",
  StreetSuffix: "HWY",
  PostalCode: "P9A 2X4",
  UnparsedAddress: "786 KINGS HWY, Fort Frances, ON P9A 2X4, Rainy River",
  City: "Fort Frances",
  StateOrProvince: "ON",
  CityRegion: "Rainy River",
  Latitude: 48.6,
  Longitude: -93.4,
  Year1LeasePrice: 2200,
  StreetSuffixCode: "HWY",
  PublicRemarks: "Bright home with a new roof.",
  PrivateRemarks: "lockbox code 4488",
  ListAgentEmail: "agent@broker.example",
  nested: {
    listPrice: 750000,
    geo: { coordinates: [-93.4, 48.6] },
    PublicRemarks: "Located at 786 Kings Hwy. Asking $750,000. Email agent@broker.example",
  },
});

test("restricted responses remove price, street, postal code, coordinates, and unsafe text", () => {
  const safe = sanitizeListingPayload({ value: [sample()] }, false);
  const json = JSON.stringify(safe);
  assert.equal(safe.listingAccess, "gated");
  assert.equal(safe.value[0].listingAccess, "gated");
  assert.equal(safe.value[0].City, "Fort Frances");
  assert.equal(safe.value[0].StateOrProvince, "ON");
  assert.equal(safe.value[0].publicAddress, "Fort Frances, ON, Rainy River");
  assert.equal(safe.value[0].UnparsedAddress, "Fort Frances, ON, Rainy River");
  assert.equal(safe.value[0].PublicRemarks, "Bright home with a new roof.");
  assert.equal(json.includes("2200"), false);
  assert.equal(json.includes("HWY"), false);
  assert.equal(json.includes("750000"), false);
  assert.equal(json.includes("800000"), false);
  assert.equal(json.includes("700000"), false);
  assert.equal(json.includes("KINGS"), false);
  assert.equal(json.includes("P9A"), false);
  assert.equal(json.includes("48.6"), false);
  assert.equal(json.includes("-93.4"), false);
  assert.equal(json.includes("lockbox"), false);
  assert.equal(json.includes("agent@"), false);
  assert.equal(json.toLowerCase().includes("privateremarks"), false);
  assert.equal(sample().PrivateRemarks, "lockbox code 4488");
});

test("full access keeps price and address and still drops confidential fields", () => {
  const safe = sanitizeListingPayload({ value: [sample()] }, true);
  assert.equal(safe.listingAccess, "full");
  assert.equal(safe.value[0].ListPrice, 750000);
  assert.equal(safe.value[0].StreetName, "KINGS");
  assert.equal(safe.value[0].PostalCode, "P9A 2X4");
  assert.equal(safe.value[0].Latitude, 48.6);
  assert.equal(safe.value[0].nested.listPrice, 750000);
  const json = JSON.stringify(safe);
  assert.equal(json.includes("lockbox"), false);
  assert.equal(json.includes("agent@"), false);
  assert.equal(json.toLowerCase().includes("privateremarks"), false);
});

test("hidden listing addresses stay hidden after signup and off-market showPrice wins", () => {
  const hidden = sanitizeListingPayload(
    { value: [{ ...sample(), InternetAddressDisplayYN: false }] },
    true
  );
  assert.equal(hidden.value[0].ListPrice, 750000);
  assert.equal(hidden.value[0].StreetName, undefined);
  assert.equal(hidden.value[0].PostalCode, undefined);
  assert.equal(hidden.value[0].publicAddress, "Fort Frances, ON, Rainy River");

  const concealed = sanitizeListingPayload(
    [{ title: "Lakeside", city: "Toronto", price: null, description: "Ask for the price." }],
    true
  );
  assert.equal(concealed[0].price, null);

  const shown = sanitizeListingPayload(
    [{ title: "Lakeside", city: "Toronto", price: 900000, description: "Quiet street." }],
    true
  );
  assert.equal(shown[0].price, 900000);

  const gated = sanitizeListingPayload(
    [{ title: "123 Main Street", city: "Toronto", price: 900000, description: "123 Main Street" }],
    false
  );
  assert.equal(gated[0].price, undefined);
  assert.equal(gated[0].title, undefined);
  assert.equal(gated[0].description, undefined);
  assert.equal(gated[0].city, "Toronto");
});

test("invalid and missing tokens stay gated without a database lookup", async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "listing-access-test-secret";
  const { attachListingAccess } = await import("../middleware/listingAccess.js");

  const anonymous = { headers: {} };
  await attachListingAccess(anonymous, {}, () => {});
  assert.equal(anonymous.hasListingAccess, false);

  const invalid = { headers: { authorization: "Bearer not-a-user-token", "x-user-token": "also-invalid" } };
  await attachListingAccess(invalid, {}, () => {});
  assert.equal(invalid.hasListingAccess, false);
  assert.equal(invalid.listingUser, null);

  const foreign = {
    headers: {
      "x-user-token": jwt.sign({ sub: "vendor" }, process.env.JWT_SECRET),
    },
  };
  await attachListingAccess(foreign, {}, () => {});
  assert.equal(foreign.hasListingAccess, false);
});
