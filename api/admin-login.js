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

  if (Number(req.headers["content-length"] || 0) > 4096) {
    return auth.sendJson(res, 413, { error: "Request too large" });
  }

  const contentType = req.headers["content-type"] || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return auth.sendJson(res, 415, { error: "Unsupported media type" });
  }

  if (auth.isRateLimited(req)) {
    return auth.sendJson(res, 429, { error: "Too many attempts" });
  }

  let body = req.body;

  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > 4096) {
      return auth.sendJson(res, 413, { error: "Request too large" });
    }
    try {
      body = JSON.parse(body);
    } catch (_) {
      body = null;
    }
  } else if (body && typeof body === "object") {
    let serialized;
    try {
      serialized = JSON.stringify(body);
    } catch (_) {
      serialized = "";
    }
    if (!serialized || Buffer.byteLength(serialized, "utf8") > 4096) {
      return auth.sendJson(res, 413, { error: "Request too large" });
    }
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    auth.recordFailedAttempt(req);
    return auth.sendJson(res, 400, { error: "Invalid request" });
  }

  const password = body.password;

  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 1024
  ) {
    auth.recordFailedAttempt(req);
    return auth.sendJson(res, 400, { error: "Invalid request" });
  }

  if (!auth.verifyAdminPassword(password)) {
    auth.recordFailedAttempt(req);
    return auth.sendJson(res, 401, { error: "Invalid credentials" });
  }

  try {
    const token = await auth.createAdminSession();

    auth.clearFailedAttempts(req);
    auth.setAdminCookie(res, token);

    return auth.sendJson(res, 200, { authenticated: true });
  } catch (error) {
    console.error("Admin session creation failed:", error.message);

    return auth.sendJson(res, 503, {
      error: "Authentication unavailable"
    });
  }
};
