/* Job timeline and audit trail. alert=true events are emailed to ops by the Ops sheet sync. */
async function event(dbx, jobId, kind, actor, detail, opts = {}) {
  await dbx.q("insert into job_events (job_id, tradie_id, kind, actor, detail, alert) values ($1, $2, $3, $4, $5, $6)",
    [jobId || null, opts.tradie_id || null, kind, actor, detail ? JSON.stringify(detail) : null, !!opts.alert]);
}
module.exports = { event };
