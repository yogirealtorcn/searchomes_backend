import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import userModel from "../models/Usermodel.js";
import { userHasListingAccess } from "../utils/sanitizeListing.js";
import {
  logUserAction,
  applyStoredAttributionToUser,
} from "./eventController.js";
import {
  isEmptyShell,
  findUserByBrowserId,
  setBrowserIdIfEmpty,
  backfillEventsUserId,
} from "../utils/userIdentity.js";
import { notifyAdminUnlockLead } from "../utils/unlockLeadNotify.js";

dotenv.config();

const createUserToken = (userId) =>
  jwt.sign({ uid: userId }, process.env.JWT_SECRET, { expiresIn: "30d" });

const toPublicUser = (user) => ({
  id: user._id,
  browserId: user.browserId || "",
  email: user.email || "",
  phone: user.phone || "",
  name: user.name || "",
  hasAccess: userHasListingAccess(user),
});

const readBrowserId = (req) => {
  const fromBody =
    typeof req.body?.browserId === "string" ? req.body.browserId.trim() : "";
  const fromHeader =
    typeof req.headers["x-browser-id"] === "string"
      ? req.headers["x-browser-id"].trim()
      : "";
  return fromBody || fromHeader || "";
};

/**
 * Resolve by browserId or JWT (userId). Never changes an existing browserId.
 */
const resolveByBrowser = async (req, res) => {
  try {
    const browserId = readBrowserId(req);
    if (!browserId) {
      return res.json({
        success: true,
        firstVisit: true,
        user: null,
        hasAccess: false,
      });
    }

    const headerToken = req.headers["x-user-token"];
    const authHeader = req.headers.authorization;
    const sessionToken =
      (typeof headerToken === "string" && headerToken) ||
      (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null);

    let user = null;
    if (sessionToken) {
      try {
        const decoded = jwt.verify(sessionToken, process.env.JWT_SECRET);
        if (decoded?.uid) {
          user = await userModel
            .findById(decoded.uid)
            .select("email phone name browserId");
        }
      } catch {
        user = null;
      }
    }

    if (!user) {
      user = await findUserByBrowserId(browserId, "email phone name browserId");
      if (user && isEmptyShell(user)) user = null;
    }

    if (user) {
      await setBrowserIdIfEmpty(user, browserId);
      await user.save();
      backfillEventsUserId(browserId, user._id);
    }

    if (!user) {
      return res.json({
        success: true,
        firstVisit: true,
        user: null,
        hasAccess: false,
      });
    }

    const publicUser = toPublicUser(user);
    const token = createUserToken(user._id);

    return res.json({
      success: true,
      firstVisit: false,
      token,
      user: publicUser,
      hasAccess: publicUser.hasAccess,
    });
  } catch (error) {
    console.error("resolveByBrowser error:", error);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

/**
 * Progressive signup.
 * Match: token → browserId → email → phone → name (only if still unknown).
 * If matched existing user: NEVER override browserId.
 * New user / empty browserId only: set browserId once.
 */
const progressiveSignup = async (req, res) => {
  try {
    const browserId = readBrowserId(req);
    const emailInput =
      typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const phoneInput =
      typeof req.body.phone === "string" ? req.body.phone.trim() : undefined;
    const nameInput =
      typeof req.body.name === "string" ? req.body.name.trim() : undefined;

    const sentEmail = Object.prototype.hasOwnProperty.call(req.body, "email");
    const sentPhone = Object.prototype.hasOwnProperty.call(req.body, "phone");
    const sentName = Object.prototype.hasOwnProperty.call(req.body, "name");

    if (sentEmail && !emailInput) {
      return res.status(400).json({ success: false, message: "Email is required" });
    }
    if (sentEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput)) {
      return res.status(400).json({ success: false, message: "Enter a valid email" });
    }
    if (sentPhone && !phoneInput) {
      return res.status(400).json({ success: false, message: "Phone is required" });
    }
    if (sentPhone && String(phoneInput).replace(/\D/g, "").length < 7) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid phone number",
      });
    }
    if (sentName && !nameInput) {
      return res.status(400).json({ success: false, message: "Name is required" });
    }

    let user = null;
    let browserShell = null;
    let matchedByIdentity = false; // email/phone/name/token — do not steal browserId

    const takeMatch = async (matched) => {
      if (!matched || isEmptyShell(matched)) return;
      if (user && String(user._id) !== String(matched._id) && isEmptyShell(user)) {
        await userModel.deleteOne({ _id: user._id });
      }
      user = matched;
      matchedByIdentity = true;
    };

    const findUserByPhone = async (input) => {
      const exact = await userModel.findOne({ phone: input });
      if (exact) return exact;
      const digits = String(input).replace(/\D/g, "");
      if (digits.length < 7) return null;
      const candidates = await userModel
        .find({ phone: { $nin: ["", null] } })
        .select("email phone name browserId")
        .limit(50);
      return (
        candidates.find(
          (candidate) => String(candidate.phone).replace(/\D/g, "") === digits
        ) || null
      );
    };

    const authHeader = req.headers.authorization;
    const headerToken = req.headers["x-user-token"];
    const sessionToken =
      (typeof headerToken === "string" && headerToken) ||
      (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null);

    if (sessionToken) {
      try {
        const decoded = jwt.verify(sessionToken, process.env.JWT_SECRET);
        if (decoded?.uid) {
          user = await userModel.findById(decoded.uid);
          if (user) matchedByIdentity = true;
        }
      } catch {
        // fall through
      }
    }

    if (browserId) {
      const byBrowser = await findUserByBrowserId(browserId);
      if (byBrowser) {
        if (isEmptyShell(byBrowser)) {
          browserShell = byBrowser;
        } else if (!user) {
          user = byBrowser;
        }
      }
    }

    // Email or phone identifies the same account. Names are not unique, so a name
    // only counts when nothing else has identified the visitor.
    if (sentEmail && emailInput) {
      await takeMatch(await userModel.findOne({ email: emailInput }));
    }

    if (sentPhone && phoneInput) {
      await takeMatch(await findUserByPhone(phoneInput));
    }

    if (!user && sentName && nameInput) {
      const escaped = nameInput.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await takeMatch(
        await userModel.findOne({
          name: { $regex: `^${escaped}$`, $options: "i" },
        })
      );
    }

    if (!user && browserShell) {
      user = browserShell;
      browserShell = null;
    }

    if (!user) {
      user = new userModel({
        phone: "",
        name: "",
        ...(browserId ? { browserId } : {}),
      });
    } else if (!matchedByIdentity || !user.browserId) {
      // New empty shell promoted, or identity match with no browserId yet
      await setBrowserIdIfEmpty(user, browserId);
    }
    // matchedByIdentity && user.browserId → leave browserId untouched

    if (browserShell && String(browserShell._id) !== String(user._id)) {
      await userModel.deleteOne({ _id: browserShell._id });
    }

    const hadAccess = userHasListingAccess(user);

    if (sentEmail) {
      if (emailInput) user.email = emailInput;
      else user.set("email", undefined);
    }

    if (sentPhone) {
      user.phone = typeof phoneInput === "string" ? phoneInput : "";
    }

    if (sentName) {
      user.name = typeof nameInput === "string" ? nameInput : "";
    }

    await applyStoredAttributionToUser(browserId, user);
    await user.save();

    if (browserId) {
      backfillEventsUserId(browserId, user._id);
    }

    const fieldsUpdated = [];
    if (sentEmail) fieldsUpdated.push("email");
    if (sentPhone) fieldsUpdated.push("phone");
    if (sentName) fieldsUpdated.push("name");

    const unlockListingKey =
      typeof req.body.unlockListingKey === "string"
        ? req.body.unlockListingKey.trim()
        : "";
    const unlockMeta =
      req.body.unlockMeta && typeof req.body.unlockMeta === "object"
        ? req.body.unlockMeta
        : {};

    if (browserId) {
      logUserAction({
        browserId,
        userId: user._id,
        type: "progressive_signup",
        meta: {
          fieldsUpdated,
          hasAccess: userHasListingAccess(user),
          email: user.email || "",
          phone: user.phone || "",
          name: user.name || "",
          ...(unlockListingKey
            ? {
                unlockListingKey,
                unlockCity: unlockMeta.city || "",
                unlockAddress: unlockMeta.address || "",
                unlockListPrice: unlockMeta.listPrice ?? null,
              }
            : {}),
        },
      });
    }

    if (!hadAccess && userHasListingAccess(user)) {
      notifyAdminUnlockLead({
        user,
        listingKey: unlockListingKey,
        unlockMeta,
      }).catch((error) => {
        console.error("unlock lead email:", error.message);
      });
    }

    const token = createUserToken(user._id);
    const publicUser = toPublicUser(user);

    return res.json({
      success: true,
      token,
      user: publicUser,
      hasAccess: publicUser.hasAccess,
      firstVisit: false,
    });
  } catch (error) {
    console.error("progressiveSignup error:", error);
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "Email or browser already linked to another account",
      });
    }
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

const getMe = async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    const headerToken = req.headers["x-user-token"];
    const token =
      (typeof headerToken === "string" && headerToken) ||
      (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null);

    if (!token) {
      return res.status(401).json({ success: false, message: "Not authenticated" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await userModel
      .findById(decoded.uid)
      .select("email phone name browserId");

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const publicUser = toPublicUser(user);
    return res.json({
      success: true,
      user: publicUser,
      hasAccess: publicUser.hasAccess,
    });
  } catch (error) {
    console.error("getMe error:", error);
    return res.status(401).json({ success: false, message: "Not authorized" });
  }
};

const adminlogin = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (email === process.env.ADMIN_EMAIL && password === process.env.ADMIN_PASSWORD) {
      const token = jwt.sign({ email }, process.env.JWT_SECRET, { expiresIn: "1h" });
      return res.json({ token, success: true });
    }

    return res.status(400).json({ message: "Invalid credentials", success: false });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: "Server error", success: false });
  }
};

export { progressiveSignup, resolveByBrowser, getMe, adminlogin };
