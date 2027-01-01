"use strict";

const auth = require("../lib/admin-auth");

const BASE_ID = "appOILuaRBc0iQ0fk";
const TABLE_ID = "tblmDL7xbenMSpZGw";
const TOKEN_ENV = "AIRTABLE_ANNOUNCEMENTS_TOKEN";
const MAX_BODY_BYTES = 16 * 1024;
const CATEGORIES = new Set(["Annonce", "Activité", "Initiative", "Actualité"]);
const STATUSES = new Set(["Brouillon", "Publié", "Archivé"]);

const FIELD_MAP = {
  title: "Titre",
  category: "Catégorie",
  status: "Statut",
  content: "Contenu",
  location: "Lieu",
  publicationDate: "Date de publication",
  eventDate: "Date de l'activité"
};

function json(res, status, payload) {
  return auth.sendJson(res, status, payload);
}

function validDate(value) {
  if (value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validatePayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;

  const allowed = new Set([
    "title", "category", "status", "content", "location",
    "publicationDate", "eventDate"
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) return null;

  const value = {
    title: typeof body.title === "string" ? body.title.trim() : "",
    category: body.category,
    status: body.status,
    content: typeof body.content === "string" ? body.content.trim() : "",
    location: typeof body.location === "string" ? body.location.trim() : "",
    publicationDate: body.publicationDate === undefined ? "" : body.publicationDate,
    eventDate: body.eventDate === undefined ? "" : body.eventDate
  };

  if (!value.title || value.title.length > 120 ||
      !CATEGORIES.has(value.category) || !STATUSES.has(value.status) ||
      !value.content || value.content.length > 3000 ||
      value.location.length > 120 ||
      !validDate(value.publicationDate) || !validDate(value.eventDate)) {
    return null;
  }

  return value;
}

function toItem(record) {
  if (!record || typeof record.id !== "string" ||
      !record.fields || typeof record.fields !== "object" ||
      Array.isArray(record.fields)) return null;

  const fields = record.fields;
  const stringValue = (name) => typeof fields[name] === "string" ? fields[name] : "";
  return {
    id: record.id,
    title: stringValue("Titre"),
    category: stringValue("Catégorie"),
    status: stringValue("Statut"),
    content: stringValue("Contenu"),
    location: stringValue("Lieu"),
    publicationDate: stringValue("Date de publication"),
    eventDate: stringValue("Date de l'activité")
  };
}

function toFields(value, clearEmpty = false) {
  const fields = {};
  for (const [key, field] of Object.entries(FIELD_MAP)) {
    if (value[key] !== "") fields[field] = value[key];
    else if (clearEmpty) fields[field] = null;
  }
  return fields;
}

async function airtable(path, options = {}) {
  const token = process.env[TOKEN_ENV];
  if (typeof token !== "string" || token.length < 20) {
    throw new Error("Announcements token is not configured");
  }

  const response = await fetch(
    "https://api.airtable.com/v0/" + BASE_ID + "/" + TABLE_ID + path,
    {
      ...options,
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );

  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error("Airtable request failed: " + response.status);
  if (!data || typeof data !== "object") throw new Error("Invalid Airtable response");
  return data;
}

function parseBody(req) {
  const contentType = req.headers["content-type"] || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return { error: 415 };

  let body = req.body;
  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) return { error: 413 };
    try { body = JSON.parse(body); } catch (_) { return { error: 400 }; }
  } else {
    let encoded;
    try { encoded = JSON.stringify(body); } catch (_) { return { error: 400 }; }
    if (!encoded || Buffer.byteLength(encoded, "utf8") > MAX_BODY_BYTES) return { error: 413 };
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: 400 };
  return { body };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!["GET", "POST", "PATCH"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, PATCH");
    return json(res, 405, { error: "Method not allowed" });
  }

  if (req.method !== "GET" && !auth.isSameOrigin(req)) {
    return json(res, 403, { error: "Forbidden" });
  }

  try {
    const authenticated = await auth.readAdminSession(req);
    if (!authenticated) return json(res, 401, { error: "Authentication required" });
  } catch (error) {
    console.error("Admin publication authentication failed:", error.message);
    return json(res, 503, { error: "Authentication service unavailable" });
  }

  if (req.method === "GET") {
    try {
      const query = new URLSearchParams({
        pageSize: "100",
        "sort[0][field]": "Date de publication",
        "sort[0][direction]": "desc"
      });
      for (const field of Object.values(FIELD_MAP)) query.append("fields[]", field);

      const records = [];
      let offset;
      do {
        const pageQuery = new URLSearchParams(query);
        if (offset) pageQuery.set("offset", offset);
        const data = await airtable("?" + pageQuery.toString());
        if (!Array.isArray(data.records)) throw new Error("Invalid Airtable records");
        records.push(...data.records);
        if (records.length > 1000) throw new Error("Publication limit exceeded");
        offset = typeof data.offset === "string" ? data.offset : undefined;
      } while (offset);

      const items = records.map(toItem).filter(Boolean);
      return json(res, 200, { items });
    } catch (error) {
      console.error("Admin publication list failed:", error.message);
      return json(res, 502, { error: "Unable to load publications" });
    }
  }

  const parsed = parseBody(req);
  if (parsed.error) {
    const messages = {
      400: "Invalid JSON request",
      413: "Request too large",
      415: "Content-Type must be application/json"
    };
    return json(res, parsed.error, { error: messages[parsed.error] });
  }

  if (req.method === "POST") {
    const value = validatePayload(parsed.body);
    if (!value) return json(res, 400, { error: "Invalid publication fields" });

    try {
      const data = await airtable("", {
        method: "POST",
        body: JSON.stringify({ records: [{ fields: toFields(value) }] })
      });
      if (!Array.isArray(data.records) || !data.records[0]) {
        throw new Error("Invalid Airtable create response");
      }
      const item = toItem(data.records[0]);
      if (!item) throw new Error("Invalid created publication");
      return json(res, 201, { item });
    } catch (error) {
      console.error("Admin publication create failed:", error.message);
      return json(res, 502, { error: "Unable to create publication" });
    }
  }

  const id = typeof parsed.body.id === "string" ? parsed.body.id : "";
  if (!/^rec[A-Za-z0-9]{14,20}$/.test(id)) {
    return json(res, 400, { error: "Invalid publication identifier" });
  }
  const valueBody = { ...parsed.body };
  delete valueBody.id;
  const value = validatePayload(valueBody);
  if (!value) return json(res, 400, { error: "Invalid publication fields" });

  try {
    const data = await airtable("/" + encodeURIComponent(id), {
      method: "PATCH",
      body: JSON.stringify({ fields: toFields(value, true) })
    });
    const item = toItem(data);
    if (!item || item.id !== id) throw new Error("Invalid Airtable update response");
    return json(res, 200, { item });
  } catch (error) {
    console.error("Admin publication update failed:", error.message);
    return json(res, 502, { error: "Unable to update publication" });
  }
};
