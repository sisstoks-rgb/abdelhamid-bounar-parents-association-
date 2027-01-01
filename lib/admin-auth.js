"use strict";

const crypto = require("crypto");

const COOKIE_NAME = "__Host-ape_admin";
const SESSION_TTL = 2 * 60 * 60;
const ATTEMPT_WINDOW = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

const attempts = new Map();

const AIRTABLE_BASE_ID = "appY0omQBa8IF2xOA";
const AIRTABLE_TABLE_ID = "tblg22o4c46prx9yJ";

function verifyAdminPassword(password) {
  const stored = process.env.ADMIN_PASSWORD_HASH;

  if (typeof password !== "string" || password.length > 1024 || !stored) {
    return false;
  }

  const parts = stored.split("$");

  if (
    parts.length !== 3 ||
    parts[0] !== "scrypt" ||
    !/^[a-f0-9]{32}$/i.test(parts[1]) ||
    !/^[a-f0-9]{128}$/i.test(parts[2])
  ) {
    return false;
  }

  try {
    const expected = Buffer.from(parts[2], "hex");
    const actual = crypto.scryptSync(
      password,
      Buffer.from(parts[1], "hex"),
      64
    );

    return crypto.timingSafeEqual(actual, expected);
  } catch (_) {
    return false;
  }
}

function getAirtableToken() {
  const token = process.env.AIRTABLE_ADMIN_TOKEN;
  return typeof token === "string" && token.length > 20 ? token : null;
}

async function airtableRequest(path, options = {}) {
  const token = getAirtableToken();

  if (!token) {
    throw new Error("Airtable token is not configured");
  }

  const response = await fetch(
    `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${AIRTABLE_TABLE_ID}${path}`,
    {
      ...options,
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(`Airtable request failed: ${response.status}`);
  }

  return data;
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCookieToken(req) {
  const cookieHeader = req.headers.cookie || "";

  const cookie = cookieHeader
    .split(";")
    .map(value => value.trim())
    .find(value => value.startsWith(COOKIE_NAME + "="));

  if (!cookie) return null;

  const token = cookie.slice(COOKIE_NAME.length + 1);

  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

async function findSession(token) {
  const hash = hashToken(token);

  const formula = `({Session Hash}='${hash}')`;
  const query = new URLSearchParams({
    filterByFormula: formula,
    maxRecords: "1"
  });

  const data = await airtableRequest(`?${query.toString()}`);

  if (!data || !Array.isArray(data.records)) {
    throw new Error("Invalid Airtable session response");
  }

  const record = data.records[0];
  return record && typeof record.id === "string" && record.fields &&
    typeof record.fields === "object" && !Array.isArray(record.fields)
    ? record
    : null;
}

async function createAdminSession() {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL * 1000);

  await airtableRequest("", {
    method: "POST",
    body: JSON.stringify({
      records: [{
        fields: {
          "Session Hash": hashToken(token),
          "Created At": now.toISOString(),
          "Expires At": expires.toISOString(),
          "Revoked At": ""
        }
      }]
    })
  });

  return token;
}

async function readAdminSession(req) {
  const token = getCookieToken(req);
  if (!token) return false;

  const record = await findSession(token);
  if (!record) return false;

  const fields = record.fields || {};

  if (fields["Revoked At"]) return false;

  const expiresAt = Date.parse(fields["Expires At"] || "");

  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function revokeAdminSession(req) {
  const token = getCookieToken(req);
  if (!token) return false;

  const record = await findSession(token);
  if (!record) return false;
  if (typeof record.id !== "string" || !record.id) {
    throw new Error("Invalid Airtable session record");
  }

  if (record.fields && record.fields["Revoked At"]) return true;

  await airtableRequest(`/${encodeURIComponent(record.id)}`, {
    method: "PATCH",
    body: JSON.stringify({
      fields: {
        "Revoked At": new Date().toISOString()
      }
    })
  });

  return true;
}

function setAdminCookie(res, token) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`
  );
}

function clearAdminCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
  );
}

function isSameOrigin(req) {
  try {
    const origin = new URL(req.headers.origin || "");
    const host = req.headers.host;

    return Boolean(
      host &&
      origin.protocol === "https:" &&
      origin.host === host
    );
  } catch (_) {
    return false;
  }
}

function clientKey(req) {
  const forwarded = req.headers["x-forwarded-for"];

  return typeof forwarded === "string"
    ? forwarded.split(",")[0].trim().slice(0, 100)
    : "unknown";
}

function isRateLimited(req) {
  const key = clientKey(req);
  const entry = attempts.get(key);

  if (!entry) return false;

  if (Date.now() - entry.startedAt > ATTEMPT_WINDOW) {
    attempts.delete(key);
    return false;
  }

  return entry.count >= MAX_ATTEMPTS;
}

function recordFailedAttempt(req) {
  const key = clientKey(req);
  const now = Date.now();
  let entry = attempts.get(key);

  if (!entry || now - entry.startedAt > ATTEMPT_WINDOW) {
    entry = { count: 0, startedAt: now };
  }

  entry.count += 1;
  attempts.set(key, entry);

  if (attempts.size > 1000) {
    for (const [ip, item] of attempts) {
      if (now - item.startedAt > ATTEMPT_WINDOW) {
        attempts.delete(ip);
      }
    }
  }
}

function clearFailedAttempts(req) {
  attempts.delete(clientKey(req));
}

function sendJson(res, status, data) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(data);
}

module.exports = {
  verifyAdminPassword,
  createAdminSession,
  readAdminSession,
  revokeAdminSession,
  setAdminCookie,
  clearAdminCookie,
  isSameOrigin,
  isRateLimited,
  recordFailedAttempt,
  clearFailedAttempts,
  sendJson
};
