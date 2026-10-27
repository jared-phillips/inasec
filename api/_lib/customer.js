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
  if (!R.isOpen()) fail(422, "closed", `We're open ${C.hours.label}.`);
  const open = await db.one("select id from jobs where customer_id = $1 and status = any($2::text[]) limit 1", [user.id, ["offers", ...J.ACTIVE]]);
  if (open) fail(409, "job_open", "You already have a job in progress.", { job_id: open.id });

  const name = text(b.name, 60);
  if (name && name !== user.first_name) await db.q("update users set first_name = $2 where id = $1", [user.id, name]);
  const job = await db.one(`insert into jobs (id, customer_id, trade, issue, description, when_wanted, address, postcode, access,
      customer_name, customer_phone, booking_fee) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [jobId(), user.id, trade.id, text(b.issue, 120) || "Something else", text(b.description, 1000),
      ["now", "today", "schedule"].includes(b.when) ? b.when : "now", address, postcode, text(b.access, 200),
      name || user.first_name, user.phone, C.fees.booking]);
  await event(db, job.id, "requested", "customer", { trade: trade.id, postcode });
  const n = await J.dispatch(job);
  if (!n) await event(db, job.id, "no_tradie_online", "system", { trade: trade.id, postcode }, { alert: true });
  return J.customerView(job.id);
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

async function decideQuote(user, id, quoteId, approve) {
  const job = await ownJob(user, id);
  const q = await db.one("select * from quotes where id = $1 and job_id = $2", [quoteId, id]);
  if (!q || !["sent", "failed"].includes(q.status)) fail(409, "quote_gone", "That quote has changed. Check the latest one.");
  if (job.status !== "arrived") fail(409, "job_moved", "Quotes can only be approved while your tradie is there.");
  if (!approve) {
    await db.q("update quotes set status = 'declined', decided_at = now() where id = $1", [q.id]);
    await event(db, id, "quote_declined", "customer", { quote_id: q.id }, { tradie_id: q.tradie_id });
    await push.notifyTradies(q.tradie_id, { title: "Quote declined", body: "Talk it through with the customer, or finish the call-out.", url: "/app/pro.html#job", tag: "job-" + id });
    return { job: await J.customerView(id) };
  }
  await db.q("update quotes set status = 'approved', decided_at = now() where id = $1", [q.id]);
  await event(db, id, "quote_approved", "customer", { quote_id: q.id, total: num(q.total) }, { tradie_id: q.tradie_id });
  const r = await M.chargeQuote(user, job, q);
  if (r.requires_action) return { requires_action: true, client_secret: r.client_secret, payment_intent: r.payment_intent };
  await push.notifyTradies(q.tradie_id, { title: "Quote approved and paid", body: `$${num(q.total).toFixed(2)} approved. Go ahead with the work.`, url: "/app/pro.html#job", tag: "job-" + id });
  return { job: await J.customerView(id) };
}

async function quotePaid(user, id, quoteId, pi) {
  await ownJob(user, id);
  await M.settleQuotePayment(pi);
  const q = await db.one("select * from quotes where id = $1", [quoteId]);
  if (q) await push.notifyTradies(q.tradie_id, { title: "Quote approved and paid", body: `$${num(q.total).toFixed(2)} approved. Go ahead with the work.`, url: "/app/pro.html#job", tag: "job-" + id });
  return { job: await J.customerView(id) };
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

async function waitlist(b) {
  const C = R.C();
  const phone = String(b.mobile || "").replace(/[^\d+]/g, "").slice(0, 16);
  if (!phone) fail(400, "mobile_required", "Add your mobile.");
  await db.q("insert into waitlist (phone, postcode, trade) values ($1, $2, $3)", [phone, String(b.postcode || "").slice(0, 4), C.trades.some((t) => t.id === b.trade) ? b.trade : null]);
  return { ok: true };
}

module.exports = { createJob, getJob, currentJob, book, confirmBooking, notifyBooked, cancel, decideQuote, quotePaid, confirm, problem, waitlist };
