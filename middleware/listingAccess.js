import jwt from "jsonwebtoken";
import userModel from "../models/Usermodel.js";
import { userHasListingAccess } from "../utils/sanitizeListing.js";

/**
 * Optional auth: attaches req.listingUser + req.hasListingAccess.
 * Accepts Authorization: Bearer <userJwt> or X-User-Token header.
 * Does not block the request when missing/invalid.
 */
export const attachListingAccess = async (req, _res, next) => {
  req.listingUser = null;
  req.hasListingAccess = false;

  try {
    const headerToken = req.headers["x-user-token"];
    const authHeader = req.headers.authorization;
    let token = typeof headerToken === "string" ? headerToken : null;

    // Only treat Authorization as user JWT when it does not look like the AMPRE vendor token path
    // Frontend may still send AMPRE bearer; prefer X-User-Token for progressive auth.
    if (!token && authHeader?.startsWith("Bearer ")) {
      const candidate = authHeader.slice(7);
      // AMPRE tokens are long vendor JWTs; user tokens we issue include { uid }
      try {
        const decoded = jwt.verify(candidate, process.env.JWT_SECRET);
        if (decoded?.uid) {
          token = candidate;
        }
      } catch {
        // ignore — likely AMPRE or invalid
      }
    }

    if (!token) {
      return next();
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded?.uid) {
      return next();
    }

    const user = await userModel.findById(decoded.uid).select("email phone name");
    if (!user) {
      return next();
    }

    req.listingUser = user;
    req.hasListingAccess = userHasListingAccess(user);
  } catch (error) {
    // Invalid/expired token → treat as gated guest
    req.listingUser = null;
    req.hasListingAccess = false;
  }

  return next();
};

export default attachListingAccess;
