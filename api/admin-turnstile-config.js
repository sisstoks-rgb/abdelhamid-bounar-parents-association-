"use strict";

module.exports = function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const secretKey = process.env.TURNSTILE_SECRET_KEY;

  if (typeof siteKey !== "string" || !siteKey.trim() ||
      typeof secretKey !== "string" || !secretKey.trim()) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(503).json({ error: "Turnstile is not configured" });
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.status(200).json({ siteKey: siteKey.trim() });
};
