"use strict";

const auth = require("../lib/admin-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return auth.sendJson(res, 405, { error: "Method not allowed" });
  }

  try {
    const authenticated = await auth.readAdminSession(req);

    return auth.sendJson(res, 200, {
      authenticated: Boolean(authenticated)
    });
  } catch (error) {
    console.error("Admin session verification failed:", error.message);

    return auth.sendJson(res, 503, {
      error: "Session verification unavailable"
    });
  }
};
