/*
  POST /api/upload-url   Authorization: Bearer <sign-in token>   { kind, type, size }
  Gives a signed-in applicant a one-time URL to upload one document straight into private storage.
  kind: id | licence | insurance.   The browser then PUTs the file to `url`.

  Who may upload: only someone who has signed in with their mobile.
  Where it goes: a folder the SERVER makes for that person (doc_refs). The browser never names the folder, so nobody can
                 write into somebody else's. The same folder id is stored on their tradie record (docs_ref) for the admin screen.
  Replacing a document: the old file of that kind is deleted first, and links never allow overwriting in place.
  Limits: 12 links per person in total (3 documents plus retries), JPG/PNG/HEIC/PDF only, and the size cap.
          The client-reported size is only a first check; the real cap is the bucket's file size limit in Supabase
          (see docs/production-setup.md), which cannot be got round from the browser.
  Nothing is readable through this endpoint.
*/
const db = require("./_lib/db");
const { currentUser } = require("./_lib/auth");
const { HttpError } = require("./_lib/http");
const { BUCKET, KINDS, TYPES, sb, list, remove } = require("./_lib/docs");

const MAX = 10 * 1024 * 1024;
const MAX_LINKS = 12;

// The person's own document folder: made once, by us. People who already had a folder keep it.
async function folderFor(userId) {
  await db.q(`insert into doc_refs (user_id, ref) values ($1, coalesce((select docs_ref from tradies where user_id = $1), gen_random_uuid()))
    on conflict (user_id) do nothing`, [userId]);
  const row = await db.one("select ref from doc_refs where user_id = $1", [userId]);
  await db.q("update tradies set docs_ref = $2 where user_id = $1 and docs_ref is null", [userId, row.ref]);
  return row.ref;
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  try {
    const user = await currentUser(req); // 401 if not signed in
    const { kind, type, size } = req.body || {};
    if (!KINDS[kind]) return res.status(400).json({ error: "bad kind" });
    if (!TYPES[type]) return res.status(400).json({ error: "Use a photo (JPG, PNG, HEIC) or a PDF" });
    if (!(size > 0 && size <= MAX)) return res.status(400).json({ error: "Files must be under 10 MB" });

    const ref = await folderFor(user.id);
    const used = await db.one("update doc_refs set links_issued = links_issued + 1 where ref = $1 and links_issued < $2 returning links_issued", [ref, MAX_LINKS]);
    if (!used) return res.status(429).json({ error: "Too many uploads for this application. Contact us if you're stuck." });

    // Replacing a document: remove the earlier file of this kind (it may have a different extension) before issuing a new link.
    const old = (await list(ref)).filter((o) => o.id && o.name.startsWith(kind + "."));
    if (old.length) await remove(old.map((o) => `${ref}/${o.name}`));

    const path = `${ref}/${kind}.${TYPES[type]}`;
    const r = await sb(`/storage/v1/object/upload/sign/${BUCKET}/${path}`, { method: "POST", headers: { "x-upsert": "false" } });
    if (!r.ok) return res.status(502).json({ error: "storage unavailable" });
    const j = await r.json(); // { url: "/object/upload/sign/<bucket>/<path>?token=..." }
    return res.status(200).json({ url: `${process.env.SUPABASE_URL}/storage/v1${j.url}`, path });
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("upload-url", e);
    return res.status(500).json({ error: "Something went wrong. Try again." });
  }
};
