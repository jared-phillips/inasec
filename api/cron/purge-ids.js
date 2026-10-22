/*
  Daily backstop (vercel.json crons). Deletes any photo ID older than ID_MAX_DAYS (default 30),
  whether or not anyone checked it, e.g. abandoned or never-reviewed applications.
  Also stamps id_deleted_at in the Ops sheet where it can match the docs_ref.
  Returns a summary for the Vercel logs (checked monthly, control D4).
*/
const { REF, list, remove, audit, opsSheet } = require("../_lib/docs");

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  const maxDays = Number(process.env.ID_MAX_DAYS || 30);
  const cutoff = Date.now() - maxDays * 86400000;
  const folders = (await list("")).filter((o) => !o.id && REF.test(o.name)).map((o) => o.name);

  const purged = [];
  let auditFailed = 0;
  for (const ref of folders) {
    const old = (await list(ref)).filter((o) => o.id && o.name.startsWith("id.") && Date.parse(o.created_at) < cutoff);
    if (!old.length) continue;
    await remove(old.map((o) => `${ref}/${o.name}`));
    purged.push(ref);
    try { await opsSheet("idPurged", { docs_ref: ref }); }
    catch (e) { console.error("ops sheet stamp failed", ref, e.message); }
    try { await audit({ actor: "cron", action: "purge", docs_ref: ref, detail: `older than ${maxDays} days` }); }
    catch (e) { auditFailed++; console.error("purge audit failed", ref, e.message); }
  }
  console.log(JSON.stringify({ job: "purge-ids", checked: folders.length, purged: purged.length, audit_failed: auditFailed }));
  return res.status(200).json({ checked: folders.length, purged: purged.length, audit_failed: auditFailed });
};
