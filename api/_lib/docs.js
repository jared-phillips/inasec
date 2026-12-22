/*
  Shared helpers for tradie documents (photo ID, licence, insurance certificate).

  Where documents live: a PRIVATE Vercel Blob store in Sydney (syd1). Browsers upload straight to it with a
  one-time presigned PUT scoped to one path, one content type and one size. Files never pass through Apps
  Script, never sit in the Ops sheet, and are only readable through 5-minute presigned links issued to an
  admin who has signed in. The Ops sheet holds the outcome only: docs_ref, id_check, id_checked_at,
  id_checked_by, id_deleted_at, and a link back to the review screen.

  Everything that touches storage, the access log or the tradie record goes through the one `backend`
  object below, so tests can swap it out with setStorage() instead of intercepting the network.

  Environment variables:
    BLOB_READ_WRITE_TOKEN   added automatically when the Blob store is connected to the project. Server only.
    ADMIN_TOKEN             long random string, one per reviewer is better (comma separated name:token)
    CRON_SECRET             set by Vercel for cron calls
    ID_MAX_DAYS             hard limit for keeping any photo ID, default 30
*/
const db = require("./db");

const KINDS = { id: "Photo ID", licence: "Licence", insurance: "Certificate of currency" };
const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "application/pdf": "pdf" };
const REF = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

let mod = null;
async function blob() {
  if (!mod) mod = await import("@vercel/blob");
  return mod;
}

// ---------------------------------------------------------------- the real backend
const live = {
  // Files in one person's folder, or (with no prefix) the folders themselves.
  // Shape matches what the callers expect: files have an id, folders don't.
  async list(prefix) {
    const { list: blobList } = await blob();
    if (!prefix) {
      const r = await blobList({ mode: "folded" });
      return (r.folders || []).map((f) => ({ name: String(f).replace(/\/+$/, ""), id: null }));
    }
    const r = await blobList({ prefix: prefix + "/" });
    return (r.blobs || []).map((b) => ({
      name: b.pathname.split("/").pop(),
      id: b.pathname,
      created_at: new Date(b.uploadedAt).toISOString(),
    }));
  },

  async remove(paths) {
    if (!paths.length) return [];
    const { del } = await blob();
    await del(paths);
    return paths;
  },

  // A link an admin's browser can open for a few minutes. Never handed to anyone but a signed-in reviewer.
  async signedRead(path, seconds = 300) {
    const { issueSignedToken, presignUrl } = await blob();
    const validUntil = Date.now() + seconds * 1000;
    const token = await issueSignedToken({ pathname: path, operations: ["get"], validUntil });
    const { presignedUrl } = await presignUrl(token, { operation: "get", pathname: path, access: "private", validUntil });
    return presignedUrl;
  },

  // A link the applicant's browser can PUT one file to. Scoped to this exact path, type and size, so a
  // tampered-with request can't write anywhere else, store something else, or exceed the cap.
  async signedWrite(path, contentType, maxBytes, seconds = 300) {
    const { issueSignedToken, presignUrl } = await blob();
    const validUntil = Date.now() + seconds * 1000;
    const token = await issueSignedToken({
      pathname: path, operations: ["put"], validUntil,
      allowedContentTypes: [contentType], maximumSizeInBytes: maxBytes,
    });
    const { presignedUrl } = await presignUrl(token, { operation: "put", pathname: path, access: "private", validUntil });
    return presignedUrl;
  },

  // Access log: every view, decision and deletion. Throws on failure, so callers can't carry on
  // thinking it was written.
  async audit(row) {
    await db.q(
      "insert into doc_access_log (at, actor, action, docs_ref, detail) values (now(), $1, $2, $3, $4)",
      [row.actor, row.action, row.docs_ref, row.detail || null]
    );
  },

  async getTradie(tradieId) {
    return db.one("select id, docs_ref from tradies where id = $1", [tradieId]);
  },

  async saveDecision({ tradie_id, result, checked_by, note }) {
    const r = await db.one(
      `update tradies set id_check = $2, id_checked_at = now(), id_checked_by = $3, id_note = $4
       where id = $1 returning id`,
      [tradie_id, result, checked_by, (note || "").slice(0, 500)]
    );
    if (!r) throw new Error("tradie not found");
  },

  async stampPurged(ref) {
    await db.q("update tradies set id_deleted_at = now() where docs_ref = $1 and id_deleted_at is null", [ref]);
  },
};

let backend = live;
function setStorage(s) { backend = s || live; }

const list = (...a) => backend.list(...a);
const remove = (...a) => backend.remove(...a);
const signedRead = (...a) => backend.signedRead(...a);
const signedWrite = (...a) => backend.signedWrite(...a);
const audit = (...a) => backend.audit(...a);
const getTradie = (...a) => backend.getTradie(...a);
const saveDecision = (...a) => backend.saveDecision(...a);
const stampPurged = (...a) => backend.stampPurged(...a);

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

// The ops console: someone signed in with their mobile whose users.role is 'ops' (as well as ADMIN_TOKEN holders).
async function reviewerOrOps(req) {
  const named = reviewer(req);
  if (named) return named;
  try {
    const { currentUser } = require("./auth");
    const u = await currentUser(req, false);
    if (u && u.role === "ops") return u.first_name ? `${u.first_name} (${u.phone})` : u.phone;
  } catch (_) { /* not signed in, or expired */ }
  return null;
}

module.exports = {
  KINDS, TYPES, REF,
  list, remove, signedRead, signedWrite, audit, getTradie, saveDecision, stampPurged,
  reviewer, reviewerOrOps, setStorage,
};
