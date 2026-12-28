import fetch from "node-fetch";
import OffMarketProperty from "../models/OffMarketProperty.js";
import PropertyInventory from "../models/PropertyInventory.js";
import { classificationConfig } from "../config/classificationConfig.js";
import { formatFullListingAddress } from "./listingAddress.js";
import {
  createMailTransporter,
  escapeHtml,
  getMailFromAddress,
  isMailConfigured,
} from "./mailer.js";

const text = (value, max = 200) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const formatPrice = (value) => {
  if (value == null || value === "") return "N/A";
  const amount = Number(value);
  return Number.isFinite(amount) ? `$${amount.toLocaleString("en-CA")}` : "N/A";
};

const websiteBase = () =>
  String(process.env.WEBSITE_URL || "http://localhost:5173").replace(/\/$/, "");

const isMongoId = (value) => /^[a-fA-F0-9]{24}$/.test(String(value || ""));

async function fetchAmpreListing(listingKey) {
  const token = classificationConfig.getAmpreAccessToken();
  if (!token) return null;

  const filter = encodeURIComponent(`ListingKey eq '${listingKey.replace(/'/g, "''")}'`);
  const url = `${classificationConfig.ampreBaseUrl}/Property?$filter=${filter}&$top=1`;
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      Referer: "https://www.searchomnes.com/",
    },
  });
  if (!response.ok) return null;
  const data = await response.json();
  return data?.value?.[0] || null;
}

export async function resolveUnlockListing(listingKey, unlockMeta = {}) {
  const key = text(listingKey, 40);
  if (!key) {
    return {
      listingKey: "",
      address: text(unlockMeta.address, 240),
      city: text(unlockMeta.city, 80),
      listPrice: unlockMeta.listPrice ?? null,
      propertyType: "",
      bedrooms: null,
      bathrooms: null,
      category: "",
      pageUrl: websiteBase(),
    };
  }

  if (isMongoId(key)) {
    const property = await OffMarketProperty.findById(key).lean();
    if (property) {
      const address = [property.area, property.city, property.title]
        .filter(Boolean)
        .join(", ");
      return {
        listingKey: String(property._id),
        address: text(address, 240),
        city: text(property.city || property.area, 80),
        listPrice: property.showPrice === false ? null : property.price ?? null,
        propertyType: text(property.propertyType, 80),
        bedrooms: property.beds ?? null,
        bathrooms: property.baths ?? null,
        category: "Off-Market",
        pageUrl: `${websiteBase()}/off-market`,
      };
    }
  }

  const ampre = await fetchAmpreListing(key);
  if (ampre) {
    return {
      listingKey: ampre.ListingKey || key,
      address: text(formatFullListingAddress(ampre), 240),
      city: text(ampre.City || ampre.CityRegion, 80),
      listPrice: ampre.ListPrice ?? null,
      propertyType: text(ampre.PropertyType || ampre.BoardPropertyType, 80),
      bedrooms: ampre.BedroomsTotal ?? null,
      bathrooms: ampre.BathroomsTotalInteger ?? null,
      category: text(ampre.TransactionType, 40),
      pageUrl: `${websiteBase()}/property/${encodeURIComponent(ampre.ListingKey || key)}`,
    };
  }

  const inventory = await PropertyInventory.findOne({ listingKey: key }).lean();
  if (inventory) {
    const category =
      inventory.classificationCategory === "estate"
        ? "Estate Sale"
        : inventory.classificationCategory === "power_of_sale"
          ? "Power of Sale"
          : text(inventory.transactionType, 40);
    return {
      listingKey: inventory.listingKey,
      address: text(formatFullListingAddress(inventory), 240),
      city: text(inventory.city || inventory.cityRegion, 80),
      listPrice: inventory.listPrice ?? null,
      propertyType: text(inventory.propertyType || inventory.boardPropertyType, 80),
      bedrooms: inventory.bedroomsTotal ?? null,
      bathrooms: inventory.bathroomsTotalInteger ?? null,
      category,
      pageUrl: `${websiteBase()}/property/${encodeURIComponent(inventory.listingKey)}`,
    };
  }

  return {
    listingKey: key,
    address: text(unlockMeta.address, 240),
    city: text(unlockMeta.city, 80),
    listPrice: unlockMeta.listPrice ?? null,
    propertyType: "",
    bedrooms: null,
    bathrooms: null,
    category: "",
    pageUrl: `${websiteBase()}/property/${encodeURIComponent(key)}`,
  };
}

function detailRows(rows) {
  return rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 0;color:#4b5563;width:140px;">${escapeHtml(
          label
        )}</td><td style="padding:6px 0;color:#111827;font-weight:600;">${escapeHtml(
          value || "N/A"
        )}</td></tr>`
    )
    .join("");
}

function adminEmailHtml({ user, listing }) {
  const propertyRows = listing?.listingKey
    ? [
        ["Listing", listing.listingKey],
        ["Address", listing.address],
        ["City", listing.city],
        ["Price", formatPrice(listing.listPrice)],
        ["Category", listing.category],
        ["Property type", listing.propertyType],
        ["Beds / baths", `${listing.bedrooms ?? "N/A"} / ${listing.bathrooms ?? "N/A"}`],
      ]
    : [["Property", "No specific listing was selected"]];

  return `
    <div style="max-width:640px;margin:24px auto;font-family:Arial,sans-serif;line-height:1.5;color:#111827;">
      <h1 style="font-size:22px;margin:0 0 12px;">New listing unlock lead</h1>
      <p>A visitor completed the lead form to unlock listing details.</p>
      <h2 style="font-size:16px;margin:24px 0 8px;">Lead</h2>
      <table>${detailRows([
        ["Name", user.name],
        ["Email", user.email],
        ["Phone", user.phone],
      ])}</table>
      <h2 style="font-size:16px;margin:24px 0 8px;">Property they tried to unlock</h2>
      <table>${detailRows(propertyRows)}</table>
      ${
        listing?.pageUrl
          ? `<p style="margin-top:24px;"><a href="${escapeHtml(listing.pageUrl)}">Open listing</a></p>`
          : ""
      }
    </div>
  `;
}

export async function notifyAdminUnlockLead({ user, listingKey, unlockMeta }) {
  const from = getMailFromAddress();
  const adminEmail = text(process.env.ADMIN_EMAIL, 160);
  if (!isMailConfigured() || !from || !adminEmail) {
    const error = new Error("Email is not configured");
    error.code = "MAIL_NOT_CONFIGURED";
    throw error;
  }

  const listing = await resolveUnlockListing(listingKey, unlockMeta);
  const lead = {
    name: text(user?.name, 80),
    email: text(user?.email, 160).toLowerCase(),
    phone: text(user?.phone, 30),
  };

  const transporter = createMailTransporter();
  const subjectProperty =
    listing.address || listing.city || listing.listingKey || "listing";
  const info = await transporter.sendMail({
    from,
    to: adminEmail,
    replyTo: lead.email || undefined,
    subject: `Unlock lead: ${lead.name || lead.email} — ${subjectProperty}`,
    html: adminEmailHtml({ user: lead, listing }),
  });

  console.log(
    `unlock lead email sent to ${adminEmail} (${info.messageId || "no-id"})`
  );

  return { sent: true, listing };
}
