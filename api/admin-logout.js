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
      authenticated: false
    });
  } catch (error) {
    console.error("Admin session revocation failed:", error.message);

    // حذف ملف الارتباط محلياً حتى عند تعذر إبطال الجلسة في Airtable.
    auth.clearAdminCookie(res);

    return auth.sendJson(res, 503, {
      error: "Session revocation unavailable",
      authenticated: false
    });
  }
};
