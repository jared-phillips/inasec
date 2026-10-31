/*
  Daily backstop (vercel.json crons). Deletes any photo ID older than ID_MAX_DAYS (default 30),
  whether or not anyone checked it, e.g. abandoned or never-reviewed applications.
  Also stamps id_deleted_at on the tradie record, which the Ops sheet picks up on its next sync.
  Returns a summary for the Vercel logs (checked monthly, control D4).

  It also sweeps live-location rows for jobs that are no longer being driven to. Those are deleted as each job
  ends, and nothing reads a row whose job isn't on_way/close_by, so anything this finds means a job got stuck
  rather than that a position leaked. Kept in this cron because the Hobby plan allows few of them, and because
  "delete the personal data we no longer need" is the same job either way.
*/
const { REF, list, remove, audit, stampPurged } = require("../_lib/docs");
const db = require("../_lib/db");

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
    try { await stampPurged(ref); }
    catch (e) { console.error("purge stamp failed", ref, e.message); }
    try { await audit({ actor: "cron", action: "purge", docs_ref: ref, detail: `older than ${maxDays} days` }); }
    catch (e) { auditFailed++; console.error("purge audit failed", ref, e.message); }
  }
  let tracking = 0;
  try {
    const gone = await db.q(`delete from job_tracking t using jobs j
      where j.id = t.job_id and j.status not in ('on_way','close_by') returning t.job_id`);
    tracking = gone.length;
  } catch (e) { console.error("tracking sweep failed", e.message); }

  // "Can't get in" door photos: kept long enough to settle a dispute (contact.evidenceDays), then deleted.
  let evidence = 0;
  try {
    const days = Number((require("../_lib/rules").C().contact || {}).evidenceDays || 90);
    const old = (await list("jobs")).filter((o) => o.id && Date.parse(o.created_at) < Date.now() - days * 86400000);
    if (old.length) { await remove(old.map((o) => o.id)); evidence = old.length; }
  } catch (e) { console.error("evidence sweep failed", e.message); }

  console.log(JSON.stringify({ job: "purge-ids", evidence_purged: evidence, checked: folders.length, purged: purged.length, audit_failed: auditFailed, tracking_swept: tracking }));
  return res.status(200).json({ checked: folders.length, purged: purged.length, audit_failed: auditFailed, tracking_swept: tracking });
};
