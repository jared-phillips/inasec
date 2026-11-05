/* Shared job logic: what each side is allowed to see, dispatch to online tradies, and time-based tidy-up. */
const db = require("./db");
const R = require("./rules");
const push = require("./push");
const { event } = require("./events");

const num = db.num;
const ACTIVE = ["booked", "on_way", "close_by", "arrived"];
const ms = (d) => (d ? new Date(d).getTime() : null);

function suburb(address, postcode) {
  const m = String(address || "").match(/,\s*([^,]+?)\s+NSW\b/i);
  return (m ? m[1].trim() + " " : "") + (postcode || "");
}

function splitVehicle(v) {
  const s = String(v || "");
  const i = s.lastIndexOf(",");
  return i > 0 ? { vehicle: s.slice(0, i).trim(), plate: s.slice(i + 1).trim() } : { vehicle: s, plate: "" };
}

// What a customer sees about a tradie.
function tradieCard(t) {
  if (!t) return null;
  const v = splitVehicle(t.vehicle);
  return {
    tradie_id: t.id, name: t.first_name, full: `${t.first_name} ${t.last_name}`, business: t.business_name,
    initials: ((t.first_name || "")[0] || "") + ((t.last_name || "")[0] || ""),
    licence: t.licence_number, rating: t.rating ? Math.round(num(t.rating) * 10) / 10 : null, jobs: t.jobs_done || 0,
    google: t.google_rating ? num(t.google_rating) : null, googleCount: t.google_count || 0,
    vehicle: v.vehicle, plate: v.plate,
  };
}

// The short form of an arrival band, for the tradie's own screens ("1 - 3 hrs"). "" for an unknown key.
function bandLabel(key) {
  const t = R.C().callOutTiers.find((x) => x.key === key);
  return t ? (t.band || t.label) : "";
}

// "Under 30 min", "30 min to 1 hr", "1 to 3 hours", "Later today" or "In your window", from the band on the offer.
function tierLabel(o, job) {
  if (job && job.window_start) return "In your window";
  const t = R.C().callOutTiers.find((x) => x.key === o.tier) || R.tierFor(o.eta_min) || {};
  return t.label;
}

const cancelShape = (j) => ({ status: j.status, arrive_by: ms(j.arrive_by), booked_at: ms(j.booked_at) });


async function customerView(jobId) {
  const C = R.C();
  const job = await db.one("select * from jobs where id = $1", [jobId]);
  if (!job) return null;
  const offers = await db.q(`select o.*, t.first_name, t.last_name, t.business_name, t.licence_number, t.rating, t.jobs_done,
      t.google_rating, t.google_count, t.vehicle, t.id as tid
    from offers o join tradies t on t.id = o.tradie_id where o.job_id = $1 order by o.eta_min, o.created_at`, [jobId]);
  const card = (o) => Object.assign(tradieCard({ ...o, id: o.tid }), {
    offer_id: o.id, eta_min: o.eta_min, call_out: num(o.call_out), total: R.total(o.call_out),
    tier: tierLabel(o, job), tier_key: o.tier || null, received_at: ms(o.created_at),
  });
  const open = offers.filter((o) => o.status === "sent").slice(0, C.rules.maxOffers).map(card);
  const chosen = offers.find((o) => o.id === job.offer_id && o.status === "chosen");
  const back = job.status === "offers" && job.handed_back_by.length
    ? offers.filter((o) => o.status === "handed_back").sort((a, b) => ms(b.updated_at) - ms(a.updated_at))[0] : null;
  const events = await db.q("select kind, created_at from job_events where job_id = $1 order by id", [jobId]);
  const paid = await db.one(`select coalesce(sum(amount_captured - amount_refunded) filter (where kind = 'call_out'), 0) as call_out from payments where job_id = $1`, [jobId]);
  return {
    id: job.id, status: job.status, trade: job.trade, issue: job.issue, description: job.description, when: job.when_wanted,
    address: job.address, postcode: job.postcode, access: job.access, name: job.customer_name,
    created_at: ms(job.created_at), offers_open_at: ms(job.offers_open_at),
    offers: open, tradie: chosen ? card(chosen) : null, handed_back: back ? card(back) : null,
    call_out: num(job.call_out), booking_fee: num(job.booking_fee), arrive_by: ms(job.arrive_by), booked_at: ms(job.booked_at),
    arrived_at: ms(job.arrived_at), completed_at: ms(job.completed_at), no_access_at: ms(job.no_access_at),
    cancel: R.cancelTerms(cancelShape(job), Date.now()), cancel_fee: num(job.cancel_fee), cancel_reason: job.cancel_reason,
    no_offers_cause: job.no_offers_cause || null,
    late: !!job.late, late_told_at: ms(job.late_told_at),
    // What the tradie recorded as agreed for the repair itself. A record, not a charge: WizzRepairs never
    // takes this money. Shown to the customer so there is something to agree or dispute.
    repair: job.repair_at ? { agreed: num(job.repair_agreed), note: job.repair_note || null, at: ms(job.repair_at),
      disputed_at: ms(job.repair_disputed_at), dispute: job.repair_dispute || null } : null,
    credit: num(job.credit) || 0, reattempt_of: job.reattempt_of || null,
    // This job ended with nobody home, so there's a credit towards a return visit.
    reattempt: job.reattempt_credit && !job.reattempt_used_on
      ? { credit: num(job.reattempt_credit), days: R.C().reattempt.days } : null,
    paid: { call_out: num(paid.call_out) },
    window: job.window_start ? { start: ms(job.window_start), end: ms(job.window_end) } : null,
    rating: job.rating, problem: job.problem,
    at: job.lat != null && job.lng != null ? { lat: job.lat, lng: job.lng } : null,  // the job's own pin
    tracking: await trackingView(job),
    events: events.map((e) => ({ status: e.kind, at: ms(e.created_at) })),
  };
}

/*
  Where the tradie is, for the customer's map. Only while they're actually driving here: the status check is the
  thing that stops a tradie's position from being readable at any other point in a job's life, so it stays here
  at the read rather than relying on every write path to have cleaned up.

  `stale` is the important field. A web app stops sending fixes the moment it's backgrounded or the screen
  locks, which happens constantly, so a map that keeps showing the last known point is quietly lying. When the
  last fix is older than tracking.staleSeconds the apps hide the van and fall back to the arrival time.
*/
async function trackingView(job) {
  if (!["on_way", "close_by"].includes(job.status)) return null;
  const row = await db.one("select * from job_tracking where job_id = $1", [job.id]);
  if (!row) return null;
  const age = Math.round((Date.now() - new Date(row.at).getTime()) / 1000);
  return {
    lat: row.lat, lng: row.lng, heading: row.heading, accuracy_m: row.accuracy_m,
    away_m: row.away_m, eta_min: row.eta_min, at: ms(row.at), age_sec: age,
    stale: age > R.C().tracking.staleSeconds,
  };
}

// What a tradie sees about a job. Full address only once they're booked; never the customer's number.
async function tradieJobView(job, tradieId) {
  const booked = job.tradie_id === tradieId;
  const split = job.call_out ? R.split(job.call_out, job.platform_pct) : null;
  return {
    id: job.id, status: job.status, trade: job.trade, issue: job.issue, description: job.description, when: job.when_wanted,
    suburb: suburb(job.address, job.postcode), postcode: job.postcode,
    address: booked ? job.address : null, access: booked ? job.access : null,
    // Where to drive to, on the same terms as the address: only once this tradie has the job.
    at: booked && job.lat != null && job.lng != null ? { lat: job.lat, lng: job.lng } : null,
    customer_name: job.customer_name, // Never the customer's number: calls and texts go through our relay (api/_lib/relay.js).
    call_out: num(job.call_out), eta_min: job.eta_min, arrive_by: ms(job.arrive_by), booked_at: ms(job.booked_at),
    arrived_at: ms(job.arrived_at), no_access_at: ms(job.no_access_at), late: job.late,
    you_get: split ? split.amount : null, customer_rating: job.customer_rating,
    window: job.window_start ? { start: ms(job.window_start), end: ms(job.window_end) } : null,
  };
}

// Online tradies who can take this job right now.
async function eligibleTradies(job, t = db) {
  return t.q(`select t.* from tradies t
    where t.status = 'active' and t.online and t.payouts_enabled
      and $1 = any(t.trades)
      and (cardinality(t.postcodes) = 0 or $2 = any(t.postcodes))
      and not (t.id = any($3::text[]))
      and t.last_seen_at > now() - interval '3 hours'
      and not exists (select 1 from jobs j where j.tradie_id = t.id and j.status = any($4::text[]))
      and not exists (select 1 from dispatches d where d.job_id = $5 and d.tradie_id = t.id)`,
    [job.trade, job.postcode, job.handed_back_by || [], ACTIVE, job.id]);
}

async function dispatch(job) {
  const C = R.C();
  const list = await eligibleTradies(job);
  if (!list.length) return 0;
  for (const t of list) {
    await db.q(`insert into dispatches (job_id, tradie_id, expires_at) values ($1, $2, now() + make_interval(secs => $3))
      on conflict do nothing`, [job.id, t.id, C.rules.offerWindowSec]);
  }
  const trade = (C.trades.find((x) => x.id === job.trade) || {}).label || job.trade;
  await push.notifyTradies(list.map((t) => t.id), {
    title: "New job nearby: " + job.issue, body: `${trade}, ${suburb(job.address, job.postcode)}. Send an offer within ${Math.round(C.rules.offerWindowSec / 60)} min.`,
    url: "/app/pro.html#offers", tag: "job-" + job.id,
  });
  return list.length;
}

// A tradie just went online: show them open jobs they haven't seen.
async function dispatchOpenJobsTo(tradie) {
  const C = R.C();
  const open = await db.q(`select * from jobs where status = 'offers' and $1 = any(handed_back_by) is not true
      and offers_open_at > now() - make_interval(mins => $2)`, [tradie.id, C.rules.noTradieMin]);
  let n = 0;
  for (const job of open) {
    const ok = (await eligibleTradies(job)).some((t) => t.id === tradie.id);
    if (ok) { await db.q(`insert into dispatches (job_id, tradie_id, expires_at) values ($1, $2, now() + make_interval(secs => $3))
      on conflict do nothing`, [job.id, tradie.id, C.rules.offerWindowSec]); n++; }
  }
  return n;
}

/*
  Why a request found nobody. "No one is free" and "no one is online for that trade in your area" need
  different next steps from the customer -- the first is worth trying again in ten minutes, the second is
  worth booking for later -- so we record which it was rather than giving one vague message for both.
*/
async function noOffersCause(jobId) {
  const d = await db.one("select count(*)::int as n from dispatches where job_id = $1", [jobId]);
  return d.n ? "all_busy" : "none_online";
}

/*
  Tradies who would have been sent this job but for something at our end rather than theirs. Today that is
  almost always unfinished Stripe payouts: eligibleTradies() requires payouts_enabled, so an approved tradie
  sitting online with half-finished onboarding is silently invisible, and the customer is told "no one is
  online in your area" — which is our problem wearing their coat. Counted on every job that finds nobody, so
  the Ops alert says which it was.
*/
async function blockedTradies(job, t = db) {
  return t.q(`select t.id, t.business_name, t.first_name, u.phone
    from tradies t join users u on u.id = t.user_id
    where t.status = 'active' and t.online and not t.payouts_enabled
      and $1 = any(t.trades) and (cardinality(t.postcodes) = 0 or $2 = any(t.postcodes))
      and t.last_seen_at > now() - interval '3 hours'
    limit 20`, [job.trade, job.postcode]);
}

// Close a request that's waiting on offers. Releases any unfinished card authorisation.
async function closeRequest(job, status, reason) {
  const { stripe } = require("./pay");
  const cause = status === "no_offers" ? await noOffersCause(job.id) : null;
  if (cause) reason = cause === "all_busy"
    ? "Every tradie nearby was already on a job"
    : "No one was online for that trade in your area";
  const updated = await db.one(`update jobs set status = $2, cancelled_at = case when $2 = 'cancelled' then now() else cancelled_at end,
    cancel_reason = $3, no_offers_cause = coalesce($4, no_offers_cause),
    cancel_fee = case when $2 = 'cancelled' then 0 else cancel_fee end, cancelled_by = case when $2 = 'cancelled' then 'system' else cancelled_by end
    where id = $1 and status = 'offers' returning *`, [job.id, status, reason, cause]);
  if (!updated) return null;
  const sent = await db.q("update offers set status = 'expired' where job_id = $1 and status = 'sent' returning tradie_id", [job.id]);
  for (const p of await db.q("select * from payments where job_id = $1 and status = 'pending'", [job.id])) {
    try { await stripe().paymentIntents.cancel(p.stripe_payment_intent); } catch (_) {}
    await db.q("update payments set status = 'cancelled' where id = $1", [p.id]);
  }
  // On a job that found nobody, say whether anyone was blocked at our end. One line in the Ops alert is the
  // difference between "the market is thin" and "finish Stripe onboarding".
  const blocked = cause ? await blockedTradies(job) : [];
  await event(db, job.id, status, "system",
    Object.assign({ reason, cause }, blocked.length ? { blocked_on_payouts: blocked.length, blocked_tradies: blocked.map((b) => b.id) } : {}),
    { alert: status === "no_offers" });
  if (sent.length) await push.notifyTradies(sent.map((s) => s.tradie_id), { title: "Job closed", body: `The ${job.issue.toLowerCase()} job in ${suburb(job.address, job.postcode)} has closed.`, url: "/app/pro.html", tag: "job-" + job.id });
  await push.notify(job.customer_id, status === "no_offers"
    ? { title: cause === "none_online" ? "No one is online in your area" : "No one is free right now",
        body: cause === "none_online"
          ? "You haven't been charged. Book a time instead and we'll line someone up."
          : "You haven't been charged. Try again in a few minutes, or book a time.",
        url: "/app/", tag: "job-" + job.id }
    : { title: "Your request has closed", body: reason, url: "/app/", tag: "job-" + job.id });
  return updated;
}

/*
  A tradie is driving to a job and we have had no position fix for tracking.gapMinutes.

  This is routine, not a fault: a web app cannot send fixes while it is in the background, so every tradie who
  switches to their maps app goes quiet. So the response is proportionate. We push them a notification they can
  tap to bring the app back up, we text them the second time (a push is easy to miss in a car), and after
  tracking.gapNudges we stop asking. The customer's map already says how old the last fix is and falls back to
  the arrival time, so nobody is being misled in the meantime. Ops sees one alert per job, for the few drives
  where tracking never worked at all.
*/
async function nudgeLostTracking() {
  const C = R.C(), T = C.tracking;
  const gap = Number(T.gapMinutes || 3), max = Number(T.gapNudges || 2);
  const quiet = await db.q(`select j.id, j.issue, j.tradie_id, j.track_nudges, t.first_name, u.phone, k.at as last_fix
      from jobs j
      join tradies t on t.id = j.tradie_id
      join users u on u.id = t.user_id
      left join job_tracking k on k.job_id = j.id
     where j.status in ('on_way', 'close_by')
       and j.on_way_at < now() - make_interval(mins => $1)
       and (k.at is null or k.at < now() - make_interval(mins => $1))
       and j.track_nudges < $2
     limit 50`, [gap, max]);
  if (!quiet.length) return 0;
  const sms = require("./sms");
  for (const j of quiet) {
    const n = j.track_nudges + 1;
    await db.q("update jobs set track_nudges = $2, tracking_lost_at = coalesce(tracking_lost_at, now()) where id = $1", [j.id, n]);
    await push.notifyTradies(j.tradie_id, { title: "We can't see where you are",
      body: "Open WizzRepairs and keep it in front while you drive, so your customer can see you coming.",
      url: "/app/pro.html#job", tag: "track-" + j.id });
    if (n >= 2 && j.phone && sms.configured()) {
      try { await sms.raw(j.phone, `WizzRepairs: we've lost your location on the ${String(j.issue).toLowerCase()} job. Open the app and keep it on screen so your customer can see you coming.`); } catch (_) {}
    }
    // One line for ops, the first time only: a job where tracking never started is worth a look.
    if (n === 1) await event(db, j.id, "tracking_lost", "system", { minutes: gap, last_fix: j.last_fix ? new Date(j.last_fix).toISOString() : null }, { tradie_id: j.tradie_id, alert: !j.last_fix });
  }
  return quiet.length;
}

/*
  The tradie is past the end of the band they offered, plus the grace period, and the customer may well be
  sitting there watching a map wondering what to do. Cancelling is free at this point (config TT_cancelTerms),
  so say so, once, rather than leaving them to work it out or to sit on hold.
*/
async function tellCustomerLate() {
  const C = R.C();
  const grace = Number(C.rules.lateGraceMin);
  const late = await db.q(`select j.id, j.customer_id, j.arrive_by, t.first_name
      from jobs j join tradies t on t.id = j.tradie_id
     where j.status in ('booked', 'on_way', 'close_by')
       and j.arrive_by < now() - make_interval(mins => $1)
       and j.late_told_at is null
     limit 50`, [grace]);
  for (const j of late) {
    await db.q("update jobs set late_told_at = now(), late = true where id = $1", [j.id]);
    await push.notify(j.customer_id, { title: `${j.first_name} is running late`,
      body: "You can cancel for free and choose someone else, or keep waiting. Nothing has been charged for the call-out.",
      url: "/app/", tag: "job-" + j.id });
    await event(db, j.id, "late", "system", { grace_min: grace, arrive_by: new Date(j.arrive_by).toISOString() }, { alert: true });
  }
  return late.length;
}

// Time-based rules for one waiting job. Called when anyone looks at the job and every minute by the sheet sync.
async function sweepJob(job) {
  if (!job || job.status !== "offers") return job;
  const C = R.C();
  const openFor = Date.now() - ms(job.offers_open_at);
  const sent = await db.one("select count(*)::int as n from offers where job_id = $1 and status = 'sent'", [job.id]);
  if (sent.n === 0 && openFor > C.rules.noTradieMin * 60000) return (await closeRequest(job, "no_offers", "No tradie was free")) || job;
  if (sent.n > 0 && openFor > C.rules.chooseWindowMin * 60000) return (await closeRequest(job, "cancelled", "No offer was chosen in time, so the request closed. You weren't charged.")) || job;
  return job;
}

module.exports = { ACTIVE, ms, suburb, bandLabel, tierLabel, nudgeLostTracking, tellCustomerLate, blockedTradies, tradieCard, customerView, tradieJobView, eligibleTradies, dispatch, dispatchOpenJobsTo,
  closeRequest, sweepJob, cancelShape };
