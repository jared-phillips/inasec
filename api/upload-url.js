/*
  POST /api/upload-url   { ref, kind, type, size }
  Gives the apply form a one-time URL to upload one document straight into private storage.
  kind: id | licence | insurance.  ref: a UUID the form makes once per application (docs_ref).
  The browser then PUTs the file to `url`. Nothing is readable through this endpoint.
*/
const { BUCKET, KINDS, TYPES, REF, sb } = require("./_lib/docs");
const MAX = 10 * 1024 * 1024;

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const { ref, kind, type, size } = req.body || {};
  if (!REF.test(ref || "")) return res.status(400).json({ error: "bad ref" });
  if (!KINDS[kind]) return res.status(400).json({ error: "bad kind" });
  if (!TYPES[type]) return res.status(400).json({ error: "Use a photo (JPG, PNG, HEIC) or a PDF" });
  if (!(size > 0 && size <= MAX)) return res.status(400).json({ error: "Files must be under 10 MB" });

  const path = `${ref}/${kind}.${TYPES[type]}`;
  const r = await sb(`/storage/v1/object/upload/sign/${BUCKET}/${path}`, { method: "POST", headers: { "x-upsert": "true" } });
  if (!r.ok) return res.status(502).json({ error: "storage unavailable" });
  const j = await r.json(); // { url: "/object/upload/sign/<bucket>/<path>?token=..." }
  return res.status(200).json({ url: `${process.env.SUPABASE_URL}/storage/v1${j.url}`, path });
};
