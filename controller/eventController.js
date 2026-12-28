import jwt from "jsonwebtoken";
import UserAction, { USER_ACTION_TYPES } from "../models/UserAction.js";
import { findUserByBrowserId } from "../utils/userIdentity.js";

const readBrowserId = (req) => {
  const fromBody =
    typeof req.body?.browserId === "string" ? req.body.browserId.trim() : "";
  const fromHeader =
    typeof req.headers["x-browser-id"] === "string"
      ? req.headers["x-browser-id"].trim()
      : "";
  return fromBody || fromHeader || "";
};

const userIdFromReq = (req) => {
  const headerToken = req.headers["x-user-token"];
  const authHeader = req.headers.authorization;
  const sessionToken =
    (typeof headerToken === "string" && headerToken) ||
    (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null);
  if (!sessionToken || !process.env.JWT_SECRET) return null;
  try {
    const decoded = jwt.verify(sessionToken, process.env.JWT_SECRET);
    return decoded?.uid || null;
  } catch {
    return null;
  }
};

const sanitizeMeta = (meta) => {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  try {
    const raw = JSON.stringify(meta);
    if (raw.length > 8000) {
      return { truncated: true, preview: raw.slice(0, 500) };
    }
  } catch {
    return {};
  }
  return meta;
};

export const applyStoredAttributionToUser = async (browserId, user) => {
  if (!browserId || !user || user.attribution?.utm_source) return user;

  const campaign = await UserAction.findOne({
    browserId,
    type: { $in: ["off_market_lead", "off_market_visit", "first_visit"] },
    "meta.utm_source": { $exists: true, $ne: "" },
  })
    .sort({ timestamp: -1 })
    .lean();

  const first = campaign
    ? null
    : await UserAction.findOne({ browserId, type: "first_visit" })
        .sort({ timestamp: 1 })
        .lean();

  const source = campaign || first;
  if (!source?.meta) return user;
  if (user.attribution?.capturedAt && !source.meta.utm_source) return user;

  const m = source.meta;
  user.attribution = {
    utm_source: m.utm_source || "",
    utm_medium: m.utm_medium || "",
    utm_campaign: m.utm_campaign || "",
    utm_term: m.utm_term || "",
    utm_content: m.utm_content || "",
    landingPath: m.landingPath || m.landingUrl || "",
    referrer: m.referrer || "",
    capturedAt: user.attribution?.capturedAt || source.timestamp || new Date(),
  };
  return user;
};

// Count each browser once, regardless of repeat searches or filter changes.
export const searchActivity = async (req, res) => {
  const location = typeof req.query.location === "string" ? req.query.location.trim() : "";
  if (!/^[\p{L}][\p{L}\p{M} .’'()-]{0,79}$/u.test(location)) {
    return res.status(400).json({ message: "A city or neighbourhood name is required" });
  }

  const now = new Date();
  const since = new Date(now.getTime() - 30 * 86400000);
  try {
    const [result] = await UserAction.aggregate([
      { $match: { type: "search", "meta.query": location, timestamp: { $gte: since, $lte: now } } },
      { $group: { _id: "$browserId" } },
      { $count: "visitors" },
    ]).collation({ locale: "en", strength: 2 }).option({ maxTimeMS: 2000 });

    res.set("Cache-Control", "public, max-age=60");
    return res.json({ visitors: result?.visitors ?? 0 });
  } catch {
    return res.status(503).json({ message: "Search activity unavailable" });
  }
};

export const trackEvent = async (req, res) => {
  try {
    const browserId = readBrowserId(req);
    if (!browserId) {
      return res.status(400).json({ success: false, message: "browserId required" });
    }

    const type = typeof req.body?.type === "string" ? req.body.type.trim() : "";
    if (!USER_ACTION_TYPES.includes(type)) {
      return res.status(400).json({
        success: false,
        message: `type must be one of: ${USER_ACTION_TYPES.join(", ")}`,
      });
    }

    const meta = sanitizeMeta(req.body?.meta);

    if (type === "first_visit") {
      const existing = await UserAction.findOne({ browserId, type: "first_visit" })
        .select("_id")
        .lean();
      if (existing) {
        return res.json({ success: true, skipped: true, reason: "already_logged" });
      }
    }

    let userId = userIdFromReq(req);
    if (!userId) {
      const existingUser = await findUserByBrowserId(browserId, "_id");
      userId = existingUser?._id || null;
    }

    const ts =
      req.body?.timestamp != null ? new Date(req.body.timestamp) : new Date();
    const timestamp = Number.isFinite(ts.getTime()) ? ts : new Date();

    const doc = await UserAction.create({
      browserId,
      userId,
      type,
      timestamp,
      meta,
    });

    return res.status(201).json({
      success: true,
      id: doc._id,
      userId,
    });
  } catch (error) {
    console.error("trackEvent error:", error);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

export const logUserAction = async ({
  browserId,
  userId = null,
  type,
  meta = {},
}) => {
  if (!browserId || !USER_ACTION_TYPES.includes(type)) return null;
  try {
    return await UserAction.create({
      browserId,
      userId,
      type,
      timestamp: new Date(),
      meta: sanitizeMeta(meta),
    });
  } catch (err) {
    console.error("logUserAction error:", err);
    return null;
  }
};
