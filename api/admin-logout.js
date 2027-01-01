"use strict";

const auth = require("../lib/admin-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return auth.sendJson(res, 405, { error: "Method not allowed" });
  }

  if (!auth.isSameOrigin(req)) {
    return auth.sendJson(res, 403, { error: "Forbidden" });
  }

  try {
    await auth.revokeAdminSession(req);
    auth.clearAdminCookie(res);

    return auth.sendJson(res, 200, {
      authenticated: false,
      revoked: true
    });
  } catch (error) {
    console.error("Admin session revocation failed:", error.message);

    // Keep the cookie when Airtable cannot confirm revocation.
    // Clearing it here would hide a still-valid server-side session.
    return auth.sendJson(res, 503, {
      error: "Session revocation unavailable",
      authenticated: true,
      sessionMayRemainValid: true
    });
  }
};
