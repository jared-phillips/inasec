/* Customer actions. Every function takes the signed-in user and checks they own the job. */
const db = require("./db");
const R = require("./rules");
const J = require("./jobs");
const M = require("./money");
const G = require("./geo");
const push = require("./push");
const { fail, text } = require("./http");
const { event } = require("./events");
const { jobId } = require("./ids");
const relay = require("./relay");

const num = db.num;

async function ownJob(user, id, lock) {
  const job = await db.one("select * from jobs where id = $1", [id]);
  if (!job || job.customer_id !== user.id) fail(404, "not_found", "We couldn't find that job.");
  return job;
}

// Customers can't create or book jobs until customerLive is switched on in config.js (see rules.sideLive).
function requireOpen() {
  if (!R.sideLive("customer")) fail(503, "not_open", "We're not taking bookings yet. Join the waitlist and we'll text you when we open.");
}

async function createJob(user, b) {
  requireOpen();
  const C = R.C();
  const trade = C.trades.find((t) => t.id === b.trade);
  if (!trade) fail(400, "bad_trade", "Choose a trade.");
  const address = text(b.address, 200), postcode = String(b.postcode || (String(b.address || "").match(/\b(2\d{3})\b/) || [])[1] || "");
  if (!address) fail(400, "address_required", "Add your address.");
  if (!C.zonePostcodes.includes(postcode)) fail(422, "outside_zone", `We're only in Sydney's ${C.launchZone} for now.`);
  // Out of hours we can't send anyone now, but we can take a booking for a window tomorrow, so the answer is
  // "pick a time", not "come back later". A scheduled request is allowed whatever the clock says; the window
  // itself is still checked against service hours below.
  if (b.when !== "schedule" && !R.isOpen()) {
    fail(422, "closed", `We're open ${C.hours.label}. You can still book the first window of the day.`,
      { can_schedule: true, open_hour: C.hours.open, close_hour: C.hours.close });
  }
  const open = await db.one("select id from jobs where customer_id = $1 and status = any($2::text[]) limit 1", [user.id, ["offers", ...J.ACTIVE]]);
  if (open) fail(409, "job_open", "You already have a job in progress.", { job_id: open.id });

  // "Pick a time": an arrival window the customer chose. Must be in open hours, start at least an hour out
  // and be no more than rules.scheduleDays ahead. Anything else is treated as "now".
  let when = ["now", "today", "schedule"].includes(b.when) ? b.when : "now", winStart = null, winEnd = null;
  if (when === "schedule") {
    const w = scheduleWindow(b.window_start);
    if (!w) fail(400, "bad_window", `Choose a time between ${C.hours.label.replace(", every day", "")}, from an hour from now and up to ${C.rules.scheduleDays} days ahead.`);
    winStart = w.start; winEnd = w.end;
  }

  const name = text(b.name, 60);
  if (name && name !== user.first_name) await db.q("update users set first_name = $2 where id = $1", [user.id, name]);
  const job = await db.one(`insert into jobs (id, customer_id, trade, issue, description, when_wanted, address, postcode, access,
      customer_name, customer_phone, booking_fee, window_start, window_end) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
    [jobId(), user.id, trade.id, text(b.issue, 120) || "Something else", text(b.description, 1000),
      when, address, postcode, text(b.access, 200), name || user.first_name, user.phone, C.fees.booking, winStart, winEnd]);
  await event(db, job.id, "requested", "customer", { trade: trade.id, postcode });
  const n = await J.dispatch(job);
  if (!n) {
    const blocked = await J.blockedTradies(job);
    await event(db, job.id, "no_tradie_online", "system",
      Object.assign({ trade: trade.id, postcode }, blocked.length ? { blocked_on_payouts: blocked.length, blocked_tradies: blocked.map((b) => b.id) } : {}),
      { alert: true });
  }
  return J.customerView(job.id);
}

// Validate a scheduled arrival window. `startMs` is when the window opens (ms since epoch, from the app).
function scheduleWindow(startMs, now = Date.now()) {
  const C = R.C();
  const start = Number(startMs);
  if (!Number.isFinite(start)) return null;
  const end = start + C.rules.windowHours * 3600000;
  if (start < now + 55 * 60000 || start > now + C.rules.scheduleDays * 86400000) return null;
  const hStart = R.sydneyHour(start), hEnd = R.sydneyHour(end - 1);
  if (process.env.WR_IGNORE_HOURS !== "1" && (hStart < C.hours.open || hEnd >= C.hours.close || R.sydneyHour(end - 1) < hStart)) return null;
  return { start: new Date(start), end: new Date(end) };
}

async function getJob(user, id) {
  const job = await ownJob(user, id);
  await J.sweepJob(job);
  return J.customerView(id);
}

async function currentJob(user) {
  const job = await db.one(`select id from jobs where customer_id = $1 and (status = any($2::text[])
    or (status = 'completed') or (status in ('confirmed','cancelled','no_offers','disputed') and updated_at > now() - interval '30 minutes'))
    order by created_at desc limit 1`, [user.id, ["offers", ...J.ACTIVE]]);
  return job ? getJob(user, job.id) : null;
}

async function book(user, id, offerId) {
  requireOpen();
  const job = await ownJob(user, id);
  if (job.status !== "offers") fail(409, "job_moved", "This job has already moved on.");
  const offer = await db.one("select * from offers where id = $1 and job_id = $2 and status = 'sent'", [offerId, id]);
  if (!offer) fail(409, "offer_gone", "That offer is no longer available.");
  return M.createBookingIntent(user, job, offer);
}

async function confirmBooking(user, id, pi) {
  await ownJob(user, id);
  const out = await M.confirmBooking(id, pi, "customer");
  if (out.booked) { await notifyBooked(out); geocodeSoon(out.job); }
  return J.customerView(id);
}

/*
  Look up the job's coordinates once, now that someone is actually coming to it. Deliberately not awaited: a
  slow or down geocoder must never be the reason a paid booking fails. If it misses, the maps show the tradie
  moving without a destination pin and the first position ping tries again.
*/
function geocodeSoon(job) {
  if (!job || !job.address || job.lat != null || job.geocoded_at) return;
  G.jobPoint(job).catch((e) => console.error("geocode failed", job.id, e.message));
}

async function notifyBooked(out) {
  await push.notifyTradies(out.offer.tradie_id, { title: (out.job.customer_name || "The customer") + " chose you", body: "Head over when you're ready. Tap to open the job.", url: "/app/pro.html#job", tag: "job-" + out.job.id });
  if (out.others.length) await push.notifyTradies(out.others, { title: "Not chosen this time", body: "The customer chose another offer. You're still online.", url: "/app/pro.html", tag: "job-" + out.job.id });
}

async function cancel(user, id) {
  const job = await ownJob(user, id);
  if (job.status === "offers") {
    await J.closeRequest(job, "cancelled", "You cancelled the request.");
    await db.q("update jobs set cancelled_by = 'customer' where id = $1", [id]);
    return J.customerView(id);
  }
  if (!J.ACTIVE.includes(job.status)) fail(409, "cannot_cancel", "This job can't be cancelled now.");
  const terms = R.cancelTerms(J.cancelShape(job), Date.now());
  if (terms.fee === null) fail(409, "cannot_cancel", terms.why);
  // Claim the cancellation first. If the job moved on since we read it (the tradie just arrived and the call-out was taken),
  // no row matches and we stop before touching any money.
  const claimed = await db.one(`update jobs set status = 'cancelled', cancelled_at = now(), cancel_fee = $3, cancel_reason = $4, cancelled_by = 'customer'
    where id = $1 and status = $2 returning id`, [id, job.status, terms.fee, terms.why]);
  if (!claimed) fail(409, "job_moved", "Your tradie's status just changed. Check the latest and try again.");
  try {
    if (terms.fee > 0) await M.captureCancelFee(job, terms.fee); else await M.releaseHold(job.id);
  } catch (e) {
    const p = await M.heldPayment(job.id).catch(() => null);
    if (p && p.status === "held") {
      // Nothing moved on the card: put the job back so the customer can try again.
      await db.q(`update jobs set status = $2, cancelled_at = null, cancel_fee = null, cancel_reason = null, cancelled_by = null where id = $1 and status = 'cancelled'`, [id, job.status]);
    } else {
      // Money already moved part-way: leave it cancelled and tell ops.
      await event(db, id, "cancel_money_failed", "system", { why: String(e.message).slice(0, 200) }, { alert: true, tradie_id: job.tradie_id });
    }
    throw e;
  }
  await db.q("update offers set status = 'expired' where job_id = $1 and status = 'sent'", [id]);
  await db.q("delete from job_tracking where job_id = $1", [id]);   // job's over: drop the tradie's last position
  await event(db, id, "cancelled", "customer", { fee: terms.fee, why: terms.why }, { tradie_id: job.tradie_id });
  await push.notifyTradies(job.tradie_id, { title: "Job cancelled", body: terms.fee ? `The customer cancelled. You'll get $${R.C().cancellation.tradieGets} for your time.` : "The customer cancelled before you set off.", url: "/app/pro.html", tag: "job-" + id });
  return J.customerView(id);
}

async function confirm(user, id, b) {
  const job = await ownJob(user, id);
  if (job.status === "confirmed") return J.customerView(id); // second tap: already done, nothing more to do
  if (job.status !== "completed") fail(409, "not_completed", "Your tradie hasn't marked the job complete yet.");
  const stars = Math.max(1, Math.min(5, parseInt(b.rating, 10) || 5));
  const done = await db.tx(async (t) => {
    // Only the request that actually flips completed -> confirmed counts the rating and releases money.
    const j = await t.one("update jobs set status = 'confirmed', confirmed_at = now(), rating = $2, review = $3 where id = $1 and status = 'completed' returning *",
      [id, stars, text(b.review, 1000)]);
    if (!j) return null;
    await t.q(`update tradies set rating = round(((coalesce(rating, 0) * rating_count) + $2) / (rating_count + 1), 2), rating_count = rating_count + 1 where id = $1`,
      [job.tradie_id, stars]);
    await event(t, id, "confirmed", "customer", { rating: stars }, { tradie_id: job.tradie_id });
    return j;
  });
  if (!done) return J.customerView(id); // another request got there first
  // Pending payouts only. releasePayout() re-checks the hold at the moment it sends the money.
  if (!done.payout_hold) await M.releaseJobPayouts(id);
  await push.notifyTradies(job.tradie_id, { title: `${job.customer_name || "The customer"} confirmed the job`, body: `${stars} star${stars === 1 ? "" : "s"}. Your payout is on its way.`, url: "/app/pro.html#earnings", tag: "job-" + id });
  return J.customerView(id);
}

async function problem(user, id, b) {
  const job = await ownJob(user, id);
  if (!["completed", "confirmed", ...J.ACTIVE].includes(job.status)) fail(409, "cannot_report", "Contact us and we'll help.");
  await db.q(`update jobs set problem = $2, problem_at = now(), payout_hold = true,
    status = case when status in ('completed','confirmed') then 'disputed' else status end where id = $1`, [id, text(b.text, 2000) || "Reported"]);
  await db.q("update payouts set status = 'held' where job_id = $1 and status = 'pending'", [id]);
  await event(db, id, "problem_reported", "customer", { text: text(b.text, 300) }, { alert: true, tradie_id: job.tradie_id });
  return J.customerView(id);
}

// Messages and calls with the booked tradie, through our relay (numbers stay private).
async function messages(user, id) { return relay.list(await ownJob(user, id)); }
async function sendMessage(user, id, b) { const job = await ownJob(user, id); await relay.deliver(job, "customer", b.body, "app"); return relay.list(job); }
async function call(user, id) { return relay.call(await ownJob(user, id), "customer"); }

/*
  The customer says that isn't what was agreed. We can't settle it by refunding, because we never held the
  money, so what this does is honest about that: it records their version next to the tradie's and puts it in
  front of ops. It also holds the call-out payout, which is the only lever we do have.
*/
async function disputeRepair(user, id, b) {
  const job = await ownJob(user, id);
  if (!job.repair_at) fail(409, "nothing_recorded", "Your tradie hasn't recorded a repair price for this job.");
  const why = text(b.text, 1000) || "Disputed";
  await db.q("update jobs set repair_disputed_at = now(), repair_dispute = $2, payout_hold = true where id = $1", [id, why]);
  await db.q("update payouts set status = 'held' where job_id = $1 and status = 'pending'", [id]);
  await event(db, id, "repair_disputed", "customer", { text: text(b.text, 300) }, { alert: true, tradie_id: job.tradie_id });
  return J.customerView(id);
}

/*
  Are we visibly short of tradies right now? Jobs waiting for offers, against tradies who are online and able
  to take work. Two counts, cheap enough to run on the config call, and deliberately conservative: below
  surge.minJobs we say nothing, because two jobs and one tradie is a Tuesday, not a surge.
*/
async function surgeNow() {
  const C = R.C().surge || {};
  const open = await db.one("select count(*)::int as n from jobs where status = 'offers'");
  if (open.n < Number(C.minJobs || 3)) return false;
  const free = await db.one(`select count(*)::int as n from tradies
    where status = 'active' and online and payouts_enabled and last_seen_at > now() - interval '3 hours'
      and not exists (select 1 from jobs j where j.tradie_id = tradies.id and j.status = any($1::text[]))`, [J.ACTIVE]);
  if (!free.n) return true;
  return open.n / free.n >= Number(C.jobsPerTradie || 1.5);
}

/*
  A trade we don't cover, or a job the app can't take. Previously these went through as an ordinary request,
  found nobody, and the person was told "no one is free" — which is a lie dressed as a shortage. Now we take
  a number and call them back.
*/
async function callback(b) {
  const C = R.C();
  const phone = String(b.mobile || b.phone || "").replace(/[^\d+]/g, "").slice(0, 16);
  if (phone.replace(/\D/g, "").length < 8) fail(400, "mobile_required", "Add your mobile so we can call you back.");
  const detail = text(b.detail, 500);
  if (!detail) fail(400, "detail_required", "Tell us what needs fixing.");
  const row = await db.one(`insert into callbacks (phone, trade, detail, postcode) values ($1, $2, $3, $4) returning id`,
    [phone, C.trades.some((t) => t.id === b.trade) ? b.trade : null, detail, String(b.postcode || "").slice(0, 4)]);
  return { ok: true, id: String(row.id) };
}

async function waitlist(b) {
  const C = R.C();
  const phone = String(b.mobile || "").replace(/[^\d+]/g, "").slice(0, 16);
  if (!phone) fail(400, "mobile_required", "Add your mobile.");
  await db.q("insert into waitlist (phone, postcode, trade) values ($1, $2, $3)", [phone, String(b.postcode || "").slice(0, 4), C.trades.some((t) => t.id === b.trade) ? b.trade : null]);
  return { ok: true };
}

module.exports = { disputeRepair, callback, surgeNow, scheduleWindow, createJob, getJob, currentJob, book, confirmBooking, notifyBooked, cancel, confirm, problem, waitlist, messages, sendMessage, call };
