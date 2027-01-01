"use strict";

const auth = require("../lib/admin-auth");

const ALLOWED_HOSTNAMES = new Set([
  "abdelhamid-bounar-parents-association-f4jze8zt5-sissto.vercel.app",
  "abdelhamid-bounar-parents-associati.vercel.app"
]);

function allowedHostnames() {
  const hosts = new Set(ALLOWED_HOSTNAMES);
  const deploymentHost = process.env.VERCEL_URL;
  if (typeof deploymentHost === "string" && deploymentHost.trim()) {
    hosts.add(deploymentHost.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, ""));
  }
  const configured = process.env.TURNSTILE_ALLOWED_HOSTNAMES;
  if (typeof configured === "string") {
    configured.split(",").forEach((host) => {
      const normalized = host.trim().toLowerCase();
      if (normalized) hosts.add(normalized);
    });
  }
  return hosts;
}

async function verifyTurnstile(token, req) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (typeof secret !== "string" || !secret.trim()) {
    throw new Error("Turnstile is not configured");
  }

  const params = new URLSearchParams({
    secret: secret.trim(),
    response: token
  });
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    params.set("remoteip", forwarded.split(",")[0].trim());
  }

  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
    signal: AbortSignal.timeout(8000)
  });

  if (!response.ok) throw new Error("Turnstile verification service failed");
  const result = await response.json().catch(() => null);
  const requestHost = String(req.headers.host || "").toLowerCase();
  const hostname = result && typeof result.hostname === "string"
    ? result.hostname.toLowerCase()
    : "";

  return Boolean(
    result &&
    result.success === true &&
    result.action === "admin-login" &&
    hostname === requestHost &&
    allowedHostnames().has(hostname)
  );
}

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
    try { body = JSON.parse(body); } catch (_) { body = null; }
  } else if (body && typeof body === "object") {
    let serialized;
    try { serialized = JSON.stringify(body); } catch (_) { serialized = ""; }
    if (!serialized || Buffer.byteLength(serialized, "utf8") > 4096) {
      return auth.sendJson(res, 413, { error: "Request too large" });
    }
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    auth.recordFailedAttempt(req);
    return auth.sendJson(res, 400, { error: "Invalid request" });
  }

  const password = body.password;
  const turnstileToken = body.turnstileToken;

  if (typeof password !== "string" || !password ||
      password.length > 1024 ||
      typeof turnstileToken !== "string" ||
      turnstileToken.length < 10 || turnstileToken.length > 4096) {
    auth.recordFailedAttempt(req);
    return auth.sendJson(res, 400, { error: "Invalid request" });
  }

  try {
    const turnstileValid = await verifyTurnstile(turnstileToken, req);
    if (!turnstileValid) {
      auth.recordFailedAttempt(req);
      return auth.sendJson(res, 403, { error: "Human verification failed" });
    }
  } catch (error) {
    console.error("Turnstile verification unavailable:", error.message);
    return auth.sendJson(res, 503, { error: "Human verification unavailable" });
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
    return auth.sendJson(res, 503, { error: "Authentication unavailable" });
  }
};
