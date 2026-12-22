/*
  Admin only. Used by /admin/ (the ID check screen). Bearer ADMIN_TOKEN required.

  GET  /api/admin/docs?ref=<docs_ref>
       -> { files: [{ kind, label, url (valid 5 minutes), uploaded_at }] }   logged as "view"
  POST /api/admin/docs  { ref, record_id (tradie_id, e.g. WR-T-AB3CD), result: "Passed" | "Failed", note }
       -> saves the outcome and the access log first, then deletes the photo ID straight away.
          If the deletion fails the decision is already saved and the reviewer can submit again (the daily purge is the backstop).
          Licence and insurance files are kept while the tradie is active (evidence of the check)
          and removed by the retention review (docs/compliance/retention.md).
*/
const { KINDS, REF, list, remove, signedRead, audit, getTradie, saveDecision, reviewerOrOps } = require("../_lib/docs");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  // The ops console on another origin (Base44): only origins in CORS_ORIGINS.
  const origin = String(req.headers.origin || "");
  if (origin && String(process.env.CORS_ORIGINS || "").split(",").map((s) => s.trim()).includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type"); res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  const who = await reviewerOrOps(req);
  if (!who) return res.status(401).json({ error: "Not signed in" });

  if (req.method === "GET") {
    const ref = String(req.query.ref || "");
    if (!REF.test(ref)) return res.status(400).json({ error: "bad ref" });
    const objs = (await list(ref)).filter((o) => o.id);
    const files = [];
    for (const o of objs) {
      const kind = o.name.split(".")[0];
      files.push({ kind, label: KINDS[kind] || o.name, url: await signedRead(`${ref}/${o.name}`), uploaded_at: o.created_at });
    }
    // Log the view before handing out any links. If the log is down, nothing is shown.
    try { await audit({ actor: who, action: "view", docs_ref: ref, detail: files.map((f) => f.kind).join(",") }); }
    catch (e) { console.error(e.message); return res.status(503).json({ error: "Access log unavailable, so documents can't be shown right now." }); }
    return res.status(200).json({ files });
  }

  if (req.method === "POST") {
    const { ref, record_id, result, note } = req.body || {};
    if (!REF.test(ref || "") || !/^WR-T-[A-Z0-9]{5}$/.test(record_id || "")) return res.status(400).json({ error: "bad ref or tradie ID" });
    if (!["Passed", "Failed"].includes(result)) return res.status(400).json({ error: "result must be Passed or Failed" });

    // Make sure the tradie record really belongs to this docs_ref before acting on it.
    const rec = await getTradie(record_id);
    if (!rec || String(rec.docs_ref) !== ref) return res.status(409).json({ error: "tradie and ref don't match" });

    const ids = (await list(ref)).filter((o) => o.id && o.name.startsWith("id.")).map((o) => `${ref}/${o.name}`);

    // 1. Save the decision and the audit record. If either fails, the ID is still there and nothing is lost.
    //    The Ops sheet picks the decision up on its next sync, so there is nothing to keep in step by hand.
    await saveDecision({ tradie_id: record_id, result, checked_by: who, note });
    try { await audit({ actor: who, action: `decision:${result}`, docs_ref: ref, detail: `${ids.length} ID file(s) to delete` }); }
    catch (e) { console.error(e.message); return res.status(503).json({ error: "Decision saved in the Ops sheet, but the access log is unavailable. Nothing was deleted. Try again." }); }

    // 2. Only then delete the ID.
    try { await remove(ids); }
    catch (e) { console.error("id delete failed", ref, e.message); return res.status(502).json({ error: "Decision saved, but the ID could not be deleted. Submit again. The daily purge will also remove it." }); }

    // 3. Record the deletion. A failure here is reported, not hidden.
    let auditWarning = false;
    try { await audit({ actor: who, action: "deleted", docs_ref: ref, detail: `deleted ${ids.length} ID file(s)` }); }
    catch (e) { console.error(e.message); auditWarning = true; }
    return res.status(200).json({ ok: true, deleted: ids.length, ...(auditWarning ? { audit_warning: "Deleted, but the deletion could not be written to the access log." } : {}) });
  }

  return res.status(405).json({ error: "GET or POST" });
};
