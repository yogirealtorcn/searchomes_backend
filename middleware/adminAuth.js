/**
 * Server-side administrator authorization.
 * Admin JWT is issued by POST /api/users/admin with payload { email }.
 * Being a normal logged-in user (uid token) is NOT sufficient.
 */

import jwt from "jsonwebtoken";

export function requireAdmin(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const xAdmin = req.headers["x-admin-token"] || "";
    let token = "";

    if (header.startsWith("Bearer ")) {
      token = header.slice(7).trim();
    } else if (xAdmin) {
      token = String(xAdmin).trim();
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Admin authentication required",
      });
    }

    if (!process.env.JWT_SECRET || !process.env.ADMIN_EMAIL) {
      return res.status(500).json({
        success: false,
        message: "Admin auth is not configured on the server",
      });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const email = decoded?.email;

    if (!email || email !== process.env.ADMIN_EMAIL) {
      return res.status(403).json({
        success: false,
        message: "Administrator privileges required",
      });
    }

    req.admin = { email };
    return next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired admin token",
    });
  }
}

export default requireAdmin;
