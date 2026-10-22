/*
  Shared helpers for tradie documents (photo ID, licence, insurance certificate).

  Where documents live: a PRIVATE Supabase Storage bucket in the Sydney region (ap-southeast-2).
  Browsers upload straight to it with a one-time signed URL. Files never pass through Apps Script,
  never sit in the Ops sheet, and are only readable through 5-minute signed links issued to an admin.
  The Ops sheet (Google Sheets) holds the outcome only: docs_ref, id_check, id_checked_at, id_checked_by, id_deleted_at.

  Environment variables:
    SUPABASE_URL                 https://<project>.supabase.co
    SUPABASE_SERVICE_ROLE_KEY    server only. Never put it in the browser or in Apps Script.
    DOCS_BUCKET                  default "tradie-docs"
    OPS_SCRIPT_URL               the Apps Script web app /exec URL (same as appsScriptUrl in config.js)
    OPS_SHARED_SECRET            40+ random characters. Same value in Apps Script > Project settings >
                                 Script properties > OPS_SHARED_SECRET. Server only.
    ADMIN_TOKEN                  long random string, one per reviewer is better (comma separated name:token)
    CRON_SECRET                  set by Vercel for cron calls
    ID_MAX_DAYS                  hard limit for keeping any photo ID, default 30
*/
const BUCKET = process.env.DOCS_BUCKET || "tradie-docs";
const KINDS = { id: "Photo ID", licence: "Licence", insurance: "Certificate of currency" };
const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "application/pdf": "pdf" };
const REF = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function sb(path, opts = {}) {
  return fetch(`${process.env.SUPABASE_URL}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
  });
}

async function list(prefix) {
  const r = await sb(`/storage/v1/object/list/${BUCKET}`, { method: "POST", body: JSON.stringify({ prefix, limit: 1000 }) });
  if (!r.ok) throw new Error(`list ${r.status}`);
  return r.json(); // [{ name, created_at, metadata, id }]  (folders have id null)
}

async function remove(paths) {
  if (!paths.length) return [];
  const r = await sb(`/storage/v1/object/${BUCKET}`, { method: "DELETE", body: JSON.stringify({ prefixes: paths }) });
  if (!r.ok) throw new Error(`delete ${r.status}`);
  return r.json();
}

async function signedRead(path, seconds = 300) {
  const r = await sb(`/storage/v1/object/sign/${BUCKET}/${path}`, { method: "POST", body: JSON.stringify({ expiresIn: seconds }) });
  if (!r.ok) throw new Error(`sign ${r.status}`);
  const j = await r.json();
  return `${process.env.SUPABASE_URL}/storage/v1${j.signedURL}`;
}

// Access log: every view, decision and deletion. Table created in docs/compliance/id-handling.md.
// Throws if the log write fails (network error or a non-2xx answer), so callers can't carry on thinking it was logged.
async function audit(row) {
  const r = await sb(`/rest/v1/doc_access_log`, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ at: new Date().toISOString(), ...row }) });
  if (!r.ok) throw new Error(`audit log write failed (${r.status})`);
}

// Server-to-server call into the Ops sheet's Apps Script (handleServerAction_). Apps Script answers
// 200 with {ok:false} on errors, so check the body as well as the status.
async function opsSheet(action, data = {}) {
  const r = await fetch(process.env.OPS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ event: "serverAction", action, secret: process.env.OPS_SHARED_SECRET, ...data }),
    redirect: "follow",
  });
  if (!r.ok) throw new Error(`ops sheet ${r.status}`);
  const j = await r.json();
  if (j.ok === false) throw new Error(`ops sheet: ${j.error}`);
  return j;
}

// Returns the reviewer's name if the bearer token matches, else null. ADMIN_TOKEN="jared:abc...,sam:def..."
function same(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && require("crypto").timingSafeEqual(x, y);
}
function reviewer(req) {
  const got = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!got) return null;
  for (const pair of (process.env.ADMIN_TOKEN || "").split(",")) {
    const [name, token] = pair.includes(":") ? pair.split(":") : ["admin", pair];
    if (token && token.length >= 24 && same(token, got)) return name;
  }
  return null;
}

module.exports = { BUCKET, KINDS, TYPES, REF, sb, list, remove, signedRead, audit, opsSheet, reviewer };
