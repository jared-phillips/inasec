/*
  Daily backstop (vercel.json crons). Deletes any photo ID older than ID_MAX_DAYS (default 30),
  whether or not anyone checked it, e.g. abandoned or never-reviewed applications.
  Also stamps id_deleted_at in Airtable where it can match the docs_ref.
  Returns a summary that the Make "TT | Privacy Monitor" scenario and Vercel logs can read.
*/
const { REF, list, remove, audit, airtable } = require("../_lib/docs");

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  const maxDays = Number(process.env.ID_MAX_DAYS || 30);
  const cutoff = Date.now() - maxDays * 86400000;
  const folders = (await list("")).filter((o) => !o.id && REF.test(o.name)).map((o) => o.name);

  const purged = [];
  for (const ref of folders) {
    const old = (await list(ref)).filter((o) => o.id && o.name.startsWith("id.") && Date.parse(o.created_at) < cutoff);
    if (!old.length) continue;
    await remove(old.map((o) => `${ref}/${o.name}`));
    purged.push(ref);
    try {
      const found = await airtable(`?maxRecords=1&filterByFormula=${encodeURIComponent(`{docs_ref}='${ref}'`)}`);
      const rec = (found.records || [])[0];
      if (rec) await airtable(`/${rec.id}`, { method: "PATCH", body: JSON.stringify({ fields: { id_deleted_at: new Date().toISOString(), id_check: rec.fields.id_check || "Expired" } }) });
    } catch (e) { console.error("airtable stamp failed", ref, e.message); }
    await audit({ actor: "cron", action: "purge", docs_ref: ref, detail: `older than ${maxDays} days` });
  }
  console.log(JSON.stringify({ job: "purge-ids", checked: folders.length, purged: purged.length }));
  return res.status(200).json({ checked: folders.length, purged: purged.length });
};
