import fetch from "node-fetch";
import PropertyInterest from "../models/PropertyInterest.js";
import PropertyInventory from "../models/PropertyInventory.js";
import { classificationConfig } from "../config/classificationConfig.js";
import { formatFullListingAddress } from "../utils/listingAddress.js";
import { logUserAction } from "./eventController.js";
import {
  createMailTransporter,
  escapeHtml,
  getMailFromAddress,
  isMailConfigured,
} from "../utils/mailer.js";

const listingKeyPattern = /^[A-Za-z0-9_-]{3,40}$/;

const text = (value, max = 200) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const formatPrice = (value) => {
  if (value == null || value === "") return "N/A";
  const amount = Number(value);
  return Number.isFinite(amount) ? `$${amount.toLocaleString("en-CA")}` : "N/A";
};

const propertyPageUrl = (listingKey) => {
  const base = String(process.env.WEBSITE_URL || "http://localhost:5173").replace(/\/$/, "");
  return `${base}/property/${encodeURIComponent(listingKey)}`;
};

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

async function resolveListing(listingKey) {
  const ampre = await fetchAmpreListing(listingKey);
  if (ampre) {
    return {
      listingKey: ampre.ListingKey || listingKey,
      address: text(formatFullListingAddress(ampre), 240),
      city: text(ampre.City || ampre.CityRegion, 80),
      listPrice: ampre.ListPrice ?? null,
      transactionType: text(ampre.TransactionType, 40),
      propertyType: text(ampre.PropertyType || ampre.BoardPropertyType, 80),
      bedrooms: ampre.BedroomsTotal ?? null,
      bathrooms: ampre.BathroomsTotalInteger ?? null,
      mlsStatus: text(ampre.MlsStatus || ampre.StandardStatus, 40),
      listOfficeName: text(ampre.ListOfficeName, 120),
    };
  }

  const inventory = await PropertyInventory.findOne({ listingKey }).lean();
  if (!inventory) return null;
  return {
    listingKey: inventory.listingKey,
    address: text(formatFullListingAddress(inventory), 240),
    city: text(inventory.city || inventory.cityRegion, 80),
    listPrice: inventory.listPrice ?? null,
    transactionType: text(inventory.transactionType, 40),
    propertyType: text(inventory.propertyType || inventory.boardPropertyType, 80),
    bedrooms: inventory.bedroomsTotal ?? null,
    bathrooms: inventory.bathroomsTotalInteger ?? null,
    mlsStatus: text(inventory.mlsStatus || inventory.standardStatus, 40),
    listOfficeName: "",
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
  return `
    <div style="max-width:640px;margin:24px auto;font-family:Arial,sans-serif;line-height:1.5;color:#111827;">
      <h1 style="font-size:22px;margin:0 0 12px;">New property interest</h1>
      <p>A user marked interest in a Searchomes listing.</p>
      <h2 style="font-size:16px;margin:24px 0 8px;">User</h2>
      <table>${detailRows([
        ["Name", user.name],
        ["Email", user.email],
        ["Phone", user.phone],
      ])}</table>
      <h2 style="font-size:16px;margin:24px 0 8px;">Property</h2>
      <table>${detailRows([
        ["Listing key", listing.listingKey],
        ["Address", listing.address],
        ["City", listing.city],
        ["Price", formatPrice(listing.listPrice)],
        ["Transaction", listing.transactionType],
        ["Property type", listing.propertyType],
        ["Beds / baths", `${listing.bedrooms ?? "N/A"} / ${listing.bathrooms ?? "N/A"}`],
        ["Status", listing.mlsStatus],
        ["Brokerage", listing.listOfficeName],
      ])}</table>
      <p style="margin-top:24px;"><a href="${escapeHtml(propertyPageUrl(listing.listingKey))}">Open property page</a></p>
    </div>
  `;
}

function userEmailHtml({ user, listing }) {
  return `
    <div style="max-width:640px;margin:24px auto;font-family:Arial,sans-serif;line-height:1.5;color:#111827;">
      <h1 style="font-size:22px;margin:0 0 12px;">We received your interest</h1>
      <p>Hi ${escapeHtml(user.name)},</p>
      <p>Thanks for letting us know you are interested in this property. Our team has your details and will follow up.</p>
      <table>${detailRows([
        ["Listing key", listing.listingKey],
        ["Address", listing.address],
        ["City", listing.city],
        ["Price", formatPrice(listing.listPrice)],
        ["Transaction", listing.transactionType],
      ])}</table>
      <p style="margin-top:24px;"><a href="${escapeHtml(propertyPageUrl(listing.listingKey))}">View the property</a></p>
      <p>Searchomes</p>
    </div>
  `;
}

function assertMailReady() {
  const from = getMailFromAddress();
  const adminEmail = text(process.env.ADMIN_EMAIL, 160);
  if (!isMailConfigured() || !from || !adminEmail) {
    const error = new Error("Email is not configured");
    error.code = "MAIL_NOT_CONFIGURED";
    throw error;
  }
  return { from, adminEmail, transporter: createMailTransporter() };
}

async function sendAdminInterestEmail({ user, listing, from, adminEmail, transporter }) {
  await transporter.sendMail({
    from,
    to: adminEmail,
    replyTo: user.email,
    subject: `Interest: ${listing.listingKey} — ${listing.address || listing.city || "property"}`,
    html: adminEmailHtml({ user, listing }),
  });
}

async function sendUserInterestEmail({ user, listing, from, transporter }) {
  await transporter.sendMail({
    from,
    to: user.email,
    subject: "We received your interest in this property",
    html: userEmailHtml({ user, listing }),
  });
}

export async function getPropertyInterest(req, res) {
  try {
    if (!req.hasListingAccess || !req.listingUser) {
      return res.status(401).json({ success: false, message: "Sign up to mark interest" });
    }
    const listingKey = text(req.params.listingKey, 40);
    if (!listingKeyPattern.test(listingKey)) {
      return res.status(400).json({ success: false, message: "Invalid listing" });
    }
    const existing = await PropertyInterest.findOne({
      userId: req.listingUser._id,
      listingKey,
    })
      .select("_id adminEmailSent userEmailSent")
      .lean();
    return res.json({
      success: true,
      interested: Boolean(existing),
      saved: Boolean(existing),
      userEmailSent: Boolean(existing?.userEmailSent),
      adminEmailSent: Boolean(existing?.adminEmailSent),
    });
  } catch (error) {
    console.error("getPropertyInterest:", error.message);
    return res.status(500).json({ success: false, message: "Unable to load interest" });
  }
}

export async function createPropertyInterest(req, res) {
  try {
    if (!req.hasListingAccess || !req.listingUser) {
      return res.status(401).json({ success: false, message: "Sign up to mark interest" });
    }

    const listingKey = text(req.body?.listingKey, 40);
    if (!listingKeyPattern.test(listingKey)) {
      return res.status(400).json({ success: false, message: "Invalid listing" });
    }

    const user = {
      name: text(req.listingUser.name, 80),
      email: text(req.listingUser.email, 160).toLowerCase(),
      phone: text(req.listingUser.phone, 30),
    };

    const existing = await PropertyInterest.findOne({
      userId: req.listingUser._id,
      listingKey,
    });
    if (existing) {
      return res.json({
        success: true,
        saved: true,
        alreadySubmitted: true,
        userEmailSent: Boolean(existing.userEmailSent),
        adminEmailSent: Boolean(existing.adminEmailSent),
        message: "Your interest was already sent",
      });
    }

    const listing = await resolveListing(listingKey);
    if (!listing) {
      return res.status(404).json({ success: false, message: "Property not found" });
    }

    const interest = await PropertyInterest.findOneAndUpdate(
      { userId: req.listingUser._id, listingKey },
      {
        $set: {
          name: user.name,
          email: user.email,
          phone: user.phone,
          address: listing.address,
          city: listing.city,
          listPrice: listing.listPrice,
          transactionType: listing.transactionType,
          propertyType: listing.propertyType,
          bedrooms: listing.bedrooms,
          bathrooms: listing.bathrooms,
          mlsStatus: listing.mlsStatus,
          browserId: text(req.headers["x-browser-id"], 80),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    let adminEmailSent = Boolean(interest.adminEmailSent);
    let userEmailSent = Boolean(interest.userEmailSent);
    try {
      const mail = assertMailReady();
      if (!adminEmailSent) {
        await sendAdminInterestEmail({ user, listing, ...mail });
        interest.adminEmailSent = true;
        adminEmailSent = true;
        await interest.save();
      }
      if (!userEmailSent) {
        await sendUserInterestEmail({ user, listing, ...mail });
        interest.userEmailSent = true;
        userEmailSent = true;
        await interest.save();
      }
    } catch (error) {
      console.error("property interest email:", error.message);
    }

    await logUserAction({
      browserId: text(req.headers["x-browser-id"], 80),
      userId: req.listingUser._id,
      type: "property_interest",
      meta: { listingKey, interestId: String(interest._id) },
    });

    return res.status(201).json({
      success: true,
      saved: true,
      alreadySubmitted: false,
      userEmailSent,
      adminEmailSent,
      message: "Interest sent",
    });
  } catch (error) {
    console.error("createPropertyInterest:", error.message);
    return res.status(500).json({ success: false, message: "Unable to save interest" });
  }
}
