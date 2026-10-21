/*
  Admin only. Used by /admin/ (the ID check screen). Bearer ADMIN_TOKEN required.

  GET  /api/admin/docs?ref=<docs_ref>
       -> { files: [{ kind, label, url (valid 5 minutes), uploaded_at }] }   logged as "view"
  POST /api/admin/docs  { ref, record_id (tradie_id, e.g. WR-T-AB3CD), result: "Passed" | "Failed", note }
       -> deletes the photo ID straight away, writes the outcome to the Ops sheet, logs both.
          Licence and insurance files are kept while the tradie is active (evidence of the check)
          and removed by the retention review (docs/compliance/retention.md).
*/
const { KINDS, REF, list, remove, signedRead, audit, opsSheet, reviewer } = require("../_lib/docs");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const who = reviewer(req);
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
    await audit({ actor: who, action: "view", docs_ref: ref, detail: files.map((f) => f.kind).join(",") });
    return res.status(200).json({ files });
  }

  if (req.method === "POST") {
    const { ref, record_id, result, note } = req.body || {};
    if (!REF.test(ref || "") || !/^WR-T-[A-Z0-9]{5}$/.test(record_id || "")) return res.status(400).json({ error: "bad ref or tradie ID" });
    if (!["Passed", "Failed"].includes(result)) return res.status(400).json({ error: "result must be Passed or Failed" });

    // Make sure the tradie record really belongs to this docs_ref before acting on it.
    const rec = await opsSheet("getTradie", { tradie_id: record_id });
    if (rec.docs_ref !== ref) return res.status(409).json({ error: "tradie and ref don't match" });

    const ids = (await list(ref)).filter((o) => o.id && o.name.startsWith("id.")).map((o) => `${ref}/${o.name}`);
    await remove(ids);
    await opsSheet("idCheck", { tradie_id: record_id, docs_ref: ref, result, checked_by: who, note: (note || "").slice(0, 500) });
    await audit({ actor: who, action: `decision:${result}`, docs_ref: ref, detail: `deleted ${ids.length} ID file(s)` });
    return res.status(200).json({ ok: true, deleted: ids.length });
  }

  return res.status(405).json({ error: "GET or POST" });
};
