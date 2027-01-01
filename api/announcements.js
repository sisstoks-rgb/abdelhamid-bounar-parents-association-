// Vercel serverless endpoint: public, read-only published announcements.
const AIRTABLE_BASE_ID = "appUBM1g7AHZqzB2N";
const AIRTABLE_TABLE_ID = "tblk9kESj6ozlgzrA";

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const token = process.env.AIRTABLE_API_TOKEN;
  if (!token) {
    return res.status(503).json({ error: "Announcements service is not configured" });
  }

  const fields = [
    "Titre",
    "Catégorie",
    "Statut",
    "Contenu",
    "Photo",
    "Date de publication",
    "Date de l'activité",
    "Lieu"
  ];

  const url = new URL(
    `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${AIRTABLE_TABLE_ID}`
  );
  url.searchParams.set("filterByFormula", "{Statut}='Publié'");
  url.searchParams.set("pageSize", "100");
  url.searchParams.set("sort[0][field]", "Date de publication");
  url.searchParams.set("sort[0][direction]", "desc");
  for (const field of fields) url.searchParams.append("fields[]", field);

  try {
    const records = [];
    let offset;
    do {
      if (offset) url.searchParams.set("offset", offset);
      const upstream = await fetch(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10000)
      });
      if (!upstream.ok) {
        // Do not forward Airtable response bodies or credential-related details.
        return res.status(upstream.status === 429 ? 503 : 502).json({
          error: "Unable to load announcements"
        });
      }
      const data = await upstream.json();
      if (!data || !Array.isArray(data.records)) {
        return res.status(502).json({ error: "Invalid announcements response" });
      }
      records.push(...data.records);
      if (records.length > 1000) {
        return res.status(502).json({ error: "Too many announcements" });
      }
      offset = typeof data.offset === "string" ? data.offset : undefined;
    } while (offset && records.length < 1000);

    const items = records.map((record) => {
      const f = record.fields || {};
      const attachment = Array.isArray(f["Photo"]) ? f["Photo"][0] : null;
      let photoUrl = "";
      if (attachment && typeof attachment.url === "string") {
        try {
          const parsed = new URL(attachment.url);
          if (
            parsed.protocol === "https:" &&
            (parsed.hostname === "airtableusercontent.com" ||
              parsed.hostname.endsWith(".airtableusercontent.com"))
          ) {
            photoUrl = parsed.toString();
          }
        } catch (_) {
          photoUrl = "";
        }
      }
      return {
        id: record.id,
        title: typeof f["Titre"] === "string" ? f["Titre"] : "",
        category: f["Catégorie"] || "",
        status: f["Statut"] || "",
        content: typeof f["Contenu"] === "string" ? f["Contenu"] : "",
        publicationDate: f["Date de publication"] || "",
        eventDate: f["Date de l'activité"] || "",
        location: typeof f["Lieu"] === "string" ? f["Lieu"] : "",
        photoUrl
      };
    }).filter((item) => item.status === "Publié");

    res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=60");
    return res.status(200).json({ items });
  } catch (_) {
    return res.status(502).json({ error: "Unable to load announcements" });
  }
}
