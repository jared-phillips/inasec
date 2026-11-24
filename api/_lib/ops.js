/*
  The Ops Google Sheet's side door. Called by Apps Script (ops/apps-script/Code.gs) with OPS_SHARED_SECRET:
   - tick():   time-based housekeeping (closes stale requests, releases due payouts). Runs every minute.
   - exportSince(): every row changed since the last sync, already shaped to the sheet's column names.
   - action(): changes ops make in the sheet (approve a tradie, hold a payout, refund a job, notes).
*/
const db = require("./db");
const R = require("./rules");
const J = require("./jobs");
const M = require("./money");
const push = require("./push");
const { fail, text } = require("./http");
const { event } = require("./events");
const { jobId, code } = require("./ids");
const F = require("./fees");
const weather = require("./weather");
const CR = require("./credentials");

const num = db.num;
const iso = (d) => (d ? new Date(d).toISOString() : "");
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const list = (a) => (a || []).join(", ");
const pct = (v) => (v === null || v === undefined || v === "" ? "" : Math.round(Number(v) * 10000) / 100);   // 0.3 -> 30

// One line for the sheet: what the tradie had on record when they finished a job as "can't get in".
function noAccessSummary(j) {
  if (!j.no_access_at) return "";
  const bits = [];
  bits.push(j.no_access_away_m != null ? `GPS ${j.no_access_away_m} m from the address` : "no GPS fix");
  bits.push(j.no_access_photo ? "door photo on file" : "no photo");
  if (j.no_access_texted_at) bits.push("customer texted");
  return bits.join("; ");
}

// ---------------------------------------------------------------- sample data
// A handful of jobs across the states a tradie actually sees, so the apps can be looked at and
// designed against before any real work exists. Every row is flagged demo and goes in one purge.
const DEMO = [
  { issue: "Blocked drain", desc: "Kitchen sink backing up into the laundry.", name: "Priya N", suburb: "Coogee",
    address: "14 Mount St, Coogee NSW 2034", postcode: "2034", state: "on_way", eta: 25, call_out: 150 },
  { issue: "No hot water", desc: "No hot water since last night, electric system.", name: "Tom H", suburb: "Randwick",
    address: "3/88 Alison Rd, Randwick NSW 2031", postcode: "2031", state: "completed", eta: 45, call_out: 150 },
  { issue: "Burst or leaking pipe", desc: "Pipe under the house, water pooling.", name: "Marcus W", suburb: "Bronte",
    address: "21 Macpherson St, Bronte NSW 2024", postcode: "2024", state: "paid", eta: 25, call_out: 190,
    rating: 5, review: "Turned up fast and sorted it properly." },
  { issue: "Leaking tap", desc: "Outside tap dripping constantly.", name: "Ellen K", suburb: "Clovelly",
    address: "7 Arden St, Clovelly NSW 2031", postcode: "2031", state: "paid_today", eta: 60, call_out: 120, rating: 4 },
  { issue: "Blocked toilet", desc: "Only toilet in the flat.", name: "Dan R", suburb: "Bondi",
    address: "52 Curlewis St, Bondi NSW 2026", postcode: "2026", state: "cancelled", eta: 30, call_out: 150 },
];

async function seedDemo(t) {
  const C = R.C(), fee = C.fees.booking, share = C.fees.platformShare;
  const ago = (mins) => new Date(Date.now() - mins * 60000);
  const made = [];
  let n = 0;
  for (const d of DEMO) {
    n += 1;
    const phone = "+614999900" + String(n).padStart(2, "0");
    const cust = await db.one(`insert into users (phone, first_name) values ($1, $2)
      on conflict (phone) do update set first_name = excluded.first_name returning *`, [phone, d.name.split(" ")[0]]);
    const id = jobId();
    const booked = ago(d.state === "on_way" ? 12 : 60 * (6 * n));
    const arrived = d.state === "on_way" ? null : new Date(booked.getTime() + d.eta * 60000);
    const done = arrived ? new Date(arrived.getTime() + 70 * 60000) : null;
    const status = { on_way: "on_way", completed: "completed", paid: "confirmed", paid_today: "confirmed", cancelled: "cancelled" }[d.state];

    await db.q(`insert into jobs (id, customer_id, status, trade, issue, description, address, postcode, access,
        customer_name, customer_phone, tradie_id, call_out, booking_fee, eta_min, arrive_by, booked_at, on_way_at,
        arrived_at, completed_at, confirmed_at, cancelled_at, cancel_fee, cancel_reason, cancelled_by,
        rating, review, demo, ops_notes)
      values ($1,$2,$3,'plumber',$4,$5,$6,$7,'Side gate, dog is friendly',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,true,'DEMO DATA - remove before launch')`,
      [id, cust.id, status, d.issue, d.desc, d.address, d.postcode, d.name, phone, t.id, d.call_out, fee, d.eta,
       new Date(booked.getTime() + d.eta * 60000), booked, booked,
       arrived, d.state === "cancelled" ? null : done, d.state === "paid" || d.state === "paid_today" ? done : null,
       d.state === "cancelled" ? new Date(booked.getTime() + 4 * 60000) : null,
       d.state === "cancelled" ? C.cancellation.fee : null,
       d.state === "cancelled" ? "Customer cancelled after the tradie set off" : null,
       d.state === "cancelled" ? "customer" : null,
       d.rating || null, d.review || null]);

    const payout = async (kind, gross, status, releasedAt) => {
      const platform = kind === "cancel_fee" ? gross - C.cancellation.tradieGets : Math.round(gross * share * 100) / 100;
      await db.q(`insert into payouts (tradie_id, job_id, kind, gross, platform_fee, amount, status, released_at, note)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'Sample data')`,
        [t.id, id, kind, gross, platform, Math.round((gross - platform) * 100) / 100, status, releasedAt]);
    };
    if (d.state === "completed") await payout("call_out", d.call_out, "pending", null);
    if (d.state === "paid") await payout("call_out", d.call_out, "released", done);
    if (d.state === "paid_today") await payout("call_out", d.call_out, "released", ago(90));
    if (d.state === "cancelled") await payout("cancel_fee", C.cancellation.fee, "released", new Date(booked.getTime() + 5 * 60000));
    made.push({ id: id, status: status });
  }

  const done = await db.one("select count(*)::int as n from jobs where tradie_id = $1 and status = 'confirmed'", [t.id]);
  const rated = await db.one("select avg(rating)::numeric(3,2) as r, count(rating)::int as n from jobs where tradie_id = $1 and rating is not null", [t.id]);
  await db.q("update tradies set jobs_done = $2, rating = $3, rating_count = $4 where id = $1",
    [t.id, done.n, rated.r, rated.n]);
  return made;
}

async function tick() {
  const waiting = await db.q("select * from jobs where status = 'offers'");
  let closed = 0;
  for (const j of waiting) { const after = await J.sweepJob(j); if (after && after.status !== "offers") closed++; }
  const released = await M.releaseDuePayouts();
  // Drives that have gone quiet: nudge the tradie to bring the app back in front.
  let nudged = 0, told = 0;
  try { nudged = await J.nudgeLostTracking(); } catch (e) { console.error("tracking", e.message); }
  // Tradies past their band plus the grace period: tell the customer, once, that cancelling is free.
  try { told = await J.tellCustomerLate(); } catch (e) { console.error("late", e.message); }
  // Tradies who closed the app hours ago aren't really available.
  const stale = await db.q("update tradies set online = false where online and last_seen_at < now() - interval '3 hours' returning id");
  // Severe weather: at most one look at the Bureau's warnings every 15 minutes, however often tick runs.
  let storm = null;
  try { storm = await weather.maybeCheck(); } catch (e) { console.error("weather", e.message); }
  // Certificates coming up for expiry, and registers re-checked for anyone still waiting on verification.
  // Once a day, in daylight (api/_lib/credentials.js maybeSweep).
  let creds = null, chased = null;
  try { creds = await CR.maybeSweep(); } catch (e) { console.error("credentials", e.message); }
  // The onboarding call, chased. Rides on the daily sweep, so it runs once a day and not every minute.
  if (creds) { try { chased = await chaseCalls(); } catch (e) { console.error("calls", e.message); } }
  return { closed, released, went_offline: stale.length, tracking_nudges: nudged, late_told: told, weather: storm, credentials: creds, calls_chased: chased };
}

function payoutState(job, payouts) {
  if (!payouts.length) return job.status === "completed" || job.status === "confirmed" ? "waiting_confirmation" : "";
  if (payouts.some((p) => p.status === "held")) return "held";
  if (payouts.some((p) => p.status === "failed")) return "failed";
  if (payouts.every((p) => p.status === "forfeited")) return "forfeited";
  if (payouts.every((p) => ["released", "forfeited", "reversed"].includes(p.status))) return "paid";
  return job.status === "confirmed" ? "scheduled" : "waiting_confirmation";
}

/*
  Chase the onboarding call.

  Tradies now go live on their register checks, which means the rep no longer finds out about a new tradie by
  being booked for a call. So after vetting.callChaseDays we raise it once: this tradie is live, taking jobs,
  and still on the default fee card because nobody has set their prices. Once each, and only for the ones who
  activated themselves -- a tradie ops approved by hand has already been spoken to.
*/
async function chaseCalls() {
  const V = R.C().vetting || {};
  const days = Number(V.callChaseDays || 3);
  const due = await db.q(`select t.id, t.business_name, t.first_name, t.jobs_done, t.onboarding_booked_at, u.phone
    from tradies t join users u on u.id = t.user_id
    where t.status = 'active' and t.activated_by = 'auto' and t.onboarding_call_at is null and t.call_chased_at is null
      and t.approved_at < now() - make_interval(days => $1)
    limit 50`, [days]);
  for (const t of due) {
    await db.q("update tradies set call_chased_at = now() where id = $1", [t.id]);
    await event(db, null, "onboarding_call_overdue", "system", {
      tradie_id: t.id, business: t.business_name, phone: t.phone, jobs_done: t.jobs_done,
      booked: t.onboarding_booked_at ? "has booked a time" : "hasn't booked a time",
      why: "Live for " + days + "+ days with no onboarding call, so they're still on the default fee card",
    }, { tradie_id: t.id, alert: true });
  }
  return due.length;
}

async function exportSince(sinceIso, limit = 500) {
  const since = sinceIso ? new Date(new Date(sinceIso).getTime() - 2000) : new Date(0);
  const pick = (table) => db.q(`select * from ${table} where updated_at >= $1 order by updated_at limit ${Number(limit)}`, [since]);
  const tradies = await db.q(`select t.*, u.phone from tradies t join users u on u.id = t.user_id where t.updated_at >= $1 order by t.updated_at limit ${Number(limit)}`, [since]);
  const jobs = await pick("jobs");
  const offers = await pick("offers");
  const feeCards = await db.q(`select f.*, t.business_name from fee_cards f left join tradies t on t.id = f.tradie_id
    where f.updated_at >= $1 order by f.updated_at limit ${Number(limit)}`, [since]);
  const messages = await db.q(`select m.*, m.created_at as updated_at from messages m where m.created_at >= $1 order by m.id limit ${Number(limit)}`, [since]);
  const payments = await pick("payments");
  const payouts = await pick("payouts");
  const waitlist = await pick("waitlist");
  const callbacks = await pick("callbacks");
  const creds = await db.q(`select c.*, t.business_name from tradie_credentials c join tradies t on t.id = c.tradie_id
    where c.updated_at >= $1 order by c.updated_at limit ${Number(limit)}`, [since]);
  const alerts = await db.q("select * from job_events where alert and created_at >= $1 order by id limit 200", [since]);

  const jobIds = jobs.map((j) => j.id);
  const jobPayouts = jobIds.length ? await db.q("select job_id, status from payouts where job_id = any($1::text[])", [jobIds]) : [];
  const jobPays = jobIds.length ? await db.q("select distinct on (job_id) job_id, stripe_payment_intent from payments where job_id = any($1::text[]) and kind = 'call_out' order by job_id, created_at desc", [jobIds]) : [];

  const stamps = [tradies, jobs, offers, feeCards, messages, payments, payouts, waitlist, callbacks, creds].flat().map((r) => new Date(r.updated_at).getTime());
  const cursor = stamps.length ? new Date(Math.max(...stamps)).toISOString() : (sinceIso || new Date(0).toISOString());
  const more = [tradies, jobs, offers, feeCards, messages, payments, payouts, waitlist, callbacks, creds].some((r) => r.length >= limit);

  return {
    cursor, more,
    tables: {
      Tradies: tradies.map((t) => ({
        tradie_id: t.id, applied_at: iso(t.created_at), status: t.status, business_name: t.business_name, first_name: t.first_name,
        last_name: t.last_name, mobile: t.phone, email: t.email, abn: t.abn, business_type: t.business_type, years_operating: t.years_operating,
        team_size: t.team_size, website: t.website, google_profile: t.google_profile, trades: list(t.trades), postcodes: list(t.postcodes),
        base_postcode: t.base_postcode, availability: list(t.work_days), vehicle: t.vehicle, licence_number: t.licence_number,
        licence_type: t.licence_type, licence_status: t.licence_status, licence_expiry: day(t.licence_expiry), abn_status: t.abn_status,
        abn_entity_name: t.abn_entity_name, insurer: t.insurer, insurance_cover: t.insurance_cover, insurance_expiry: day(t.insurance_expiry),
        wc_policy: t.wc_policy, wc_expiry: day(t.wc_expiry), code_of_conduct: !!t.agreed_terms_at, on_platform: !!t.agreed_terms_at,
        terms: !!t.agreed_terms_at, verified: t.verified, needs_review: t.needs_review, online: t.online, stripe_account_id: t.stripe_account_id || "",
        payouts_enabled: t.payouts_enabled, approved_at: iso(t.approved_at), saas_free_until: day(t.saas_free_until),
        google_rating: num(t.google_rating) ?? "", google_count: t.google_count ?? "", app_rating: num(t.rating) ?? "", referral: t.referral,
        docs_ref: t.docs_ref || "", docs_received: list(t.docs_received), last_seen_at: iso(t.last_seen_at), notes: t.ops_notes || "",
        id_check: t.id_check || "", id_checked_at: iso(t.id_checked_at), id_checked_by: t.id_checked_by || "",
        id_check_note: t.id_note || "", id_deleted_at: iso(t.id_deleted_at),
        activated_by: t.activated_by || "", paused_trades: list(t.paused_trades), paused_reason: t.paused_reason || "",
        onboarding_booked_at: iso(t.onboarding_booked_at), onboarding_call_at: iso(t.onboarding_call_at),
        gst_registered: t.gst_registered === null || t.gst_registered === undefined ? "" : t.gst_registered,
        warranty_months: t.warranty_months ?? "", police_check_on: day(t.police_check_on),
      })),
      // One row per licence, certificate and check we hold. Ops can read what the register said and, for the
      // ones no register answers (ARCtick, an interstate licence), mark it checked by hand.
      Credentials: creds.map((c) => ({
        credential_id: c.id, tradie_id: c.tradie_id, business_name: c.business_name || "", kind: c.kind,
        state: c.state || "", number: c.number || "", issuer: c.issuer || "", detail: c.detail || "",
        expiry: day(c.expiry), issued_on: day(c.issued_on), status: c.status, verify_status: c.verify_status || "",
        verified_at: iso(c.verified_at), doc_on_file: c.doc_on_file, declared_at: iso(c.declared_at),
        days_left: c.expiry ? CR.daysLeft(c.expiry) : "", ops_action: "",
      })),
      Jobs: jobs.map((j) => {
        const p = jobPays.find((x) => x.job_id === j.id);
        return {
          job_id: j.id, requested_at: iso(j.created_at), status: j.status, trade: j.trade, issue: j.issue, description: j.description,
          when: j.when_wanted, address: j.address, postcode: j.postcode, access: j.access, customer_name: j.customer_name,
          customer_mobile: j.customer_phone, tradie_id: j.tradie_id || "", offer_ref: j.offer_id || "", call_out: num(j.call_out) ?? "",
          booking_fee: num(j.booking_fee), arrive_by: iso(j.arrive_by), booked_at: iso(j.booked_at), arrived_at: iso(j.arrived_at),
          completed_at: iso(j.completed_at), confirmed_at: iso(j.confirmed_at), cancelled_at: iso(j.cancelled_at), cancel_fee: num(j.cancel_fee) ?? "",
          cancel_reason: j.cancel_reason || "", no_offers_cause: j.no_offers_cause || "",
          repair_agreed: num(j.repair_agreed) ?? "", repair_note: j.repair_note || "", repair_at: iso(j.repair_at),
          repair_disputed_at: iso(j.repair_disputed_at), repair_dispute: j.repair_dispute || "",
          credit: num(j.credit) || "", reattempt_of: j.reattempt_of || "", reattempt_credit: num(j.reattempt_credit) ?? "",
          reattempt_used_on: j.reattempt_used_on || "",
          late_told_at: iso(j.late_told_at), tracking_lost_at: iso(j.tracking_lost_at),
          stripe_payment_intent: p ? p.stripe_payment_intent : "", rating: j.rating ?? "", review: j.review || "",
          tradie_rating_of_customer: j.customer_rating ?? "", problem: j.problem || "", payout_status: payoutState(j, jobPayouts.filter((x) => x.job_id === j.id)),
          payout_hold: j.payout_hold, handed_back_by: list(j.handed_back_by),
          window_start: iso(j.window_start), window_end: iso(j.window_end), wizz_pct: pct(j.platform_pct),
          no_access_evidence: noAccessSummary(j),
          // Proof the tradie was at the door. Blank on an arrival nobody could confirm, which is exactly the
          // row worth looking at: that payout is waiting rather than releasing on its own.
          arrival_proof: j.arrival_proof || (j.arrived_at ? "unconfirmed" : ""), arrival_verified_at: iso(j.arrival_verified_at),
          notes: j.ops_notes || "",
        };
      }),
      Offers: offers.map((o) => ({ offer_ref: o.id, sent_at: iso(o.created_at), job_id: o.job_id, tradie_id: o.tradie_id, band: J.bandLabel(o.tier), eta_min: o.eta_min,
        call_out: num(o.call_out), licence_number: o.licence_number || "", status: o.status, tier: o.tier || "",
        wizz_pct: pct(o.platform_pct), fee_card_id: o.fee_card_id || "default" })),
      "Fee cards": feeCards.map((f) => ({ fee_card_id: f.id, tradie_id: f.tradie_id || "", business_name: f.business_name || (f.tradie_id ? "" : "Everyone"),
        trade: f.trade || "", fast_30min: num(f.fast), within_1hr: num(f.hour), within_3hr: num(f.hrs3), later_today: num(f.later), wizz_pct: pct(f.platform_pct),
        switched_off: !f.active, note: f.note || "", updated_by: f.updated_by || "", updated_at: iso(f.updated_at) })),
      Messages: messages.map((m) => ({ message_id: String(m.id), sent_at: iso(m.created_at), job_id: m.job_id, from: m.sender, via: m.via,
        texted: m.texted, body: m.body })),
      Payments: payments.map((p) => ({ payment_id: p.id, created_at: iso(p.created_at), job_id: p.job_id, kind: p.kind, amount: num(p.amount),
        captured: num(p.amount_captured), refunded: num(p.amount_refunded), status: p.status, stripe_payment_intent: p.stripe_payment_intent || "" })),
      Payouts: payouts.map((p) => ({ payout_id: p.id, created_at: iso(p.created_at), tradie_id: p.tradie_id, job_id: p.job_id, kind: p.kind,
        gross: num(p.gross), platform_fee: num(p.platform_fee), amount: num(p.amount), status: p.status, release_after: iso(p.release_after),
        released_at: iso(p.released_at), stripe_transfer_id: p.stripe_transfer_id || "", note: p.note || "" })),
      Waitlist: waitlist.map((w) => ({ created: iso(w.created_at), mobile: w.phone, postcode: w.postcode, trade: w.trade || "" })),
      Callbacks: callbacks.map((c) => ({ callback_id: String(c.id), created: iso(c.created_at), mobile: c.phone, trade: c.trade || "",
        postcode: c.postcode || "", detail: c.detail || "", status: c.status || "new" })),
    },
    alerts: alerts.map((a) => ({ at: iso(a.created_at), kind: a.kind, job_id: a.job_id || "", tradie_id: a.tradie_id || "", detail: a.detail || {} })),
  };
}

// ---------------------------------------------------------------- actions from the sheet
const TRADIE_STATUS = ["applied", "verifying", "active", "suspended", "rejected", "left"];

async function action(b, by) {
  const who = text(by, 60) || "ops";
  switch (b.action) {
    case "tradie_status": {
      if (!TRADIE_STATUS.includes(b.status)) fail(400, "bad_status");
      const t = await db.one(`update tradies set status = $2,
          approved_at = case when $2 = 'active' and approved_at is null then now() else approved_at end,
          activated_by = case when $2 = 'active' and activated_by is null then $4 else activated_by end,
          saas_free_until = case when $2 = 'active' and saas_free_until is null then (now() + make_interval(months => $3))::date else saas_free_until end,
          online = case when $2 = 'active' then online else false end
        where id = $1 returning *`, [b.tradie_id, b.status, R.C().fees.tradieFreeMonths, who]);
      if (!t) fail(404, "not_found");
      await event(db, null, "tradie_status", "ops", { tradie_id: t.id, status: b.status, by: who }, { tradie_id: t.id });
      if (b.status === "active") await push.notify(t.user_id, { title: "You're approved", body: "Set up payouts, then go online to get jobs.", url: "/app/pro.html" });
      return { ok: true, tradie_id: t.id, status: t.status };
    }
    case "tradie_notes":
      await db.q("update tradies set ops_notes = $2 where id = $1", [b.tradie_id, text(b.notes, 2000)]);
      return { ok: true };
    case "tradie_google": {
      const r = b.google_rating === "" || b.google_rating === null ? null : Math.max(0, Math.min(5, Number(b.google_rating)));
      const c = b.google_count === "" || b.google_count === null ? null : Math.max(0, parseInt(b.google_count, 10) || 0);
      await db.q("update tradies set google_rating = $2, google_count = $3 where id = $1", [b.tradie_id, r, c]);
      return { ok: true };
    }
    case "job_notes":
      await db.q("update jobs set ops_notes = $2 where id = $1", [b.job_id, text(b.notes, 2000)]);
      return { ok: true };
    case "hold_payout":
      await db.q("update jobs set payout_hold = true where id = $1", [b.job_id]);
      await db.q("update payouts set status = 'held' where job_id = $1 and status = 'pending'", [b.job_id]);
      await event(db, b.job_id, "payout_held", "ops", { by: who });
      return { ok: true };
    case "release_payout": {
      await db.q("update jobs set payout_hold = false, status = case when status = 'disputed' then 'confirmed' else status end where id = $1", [b.job_id]);
      const n = await M.releaseJobPayouts(b.job_id, { includeHeld: true }); // explicit ops action: may release held payouts
      await event(db, b.job_id, "payout_released_by_ops", "ops", { by: who, payouts: n });
      return { ok: true, released: n };
    }
    case "cancel_and_refund": {
      const job = await db.one("select * from jobs where id = $1", [b.job_id]);
      if (!job) fail(404, "not_found");
      await M.refundJob(job.id);
      await db.q(`update jobs set status = 'cancelled', cancelled_at = coalesce(cancelled_at, now()), cancelled_by = 'ops',
        cancel_reason = coalesce(cancel_reason, 'Cancelled and refunded by InaSec'), payout_hold = true where id = $1`, [job.id]);
      await db.q("update offers set status = 'expired' where job_id = $1 and status = 'sent'", [job.id]);
      await event(db, job.id, "refunded", "ops", { by: who }, { tradie_id: job.tradie_id });
      await push.notify(job.customer_id, { title: "Your job was cancelled and refunded", body: "Any charge for this job has been refunded to your card.", url: "/app/" });
      if (job.tradie_id) await push.notifyTradies(job.tradie_id, { title: "Job cancelled by InaSec", body: `Job ${job.id} was cancelled. We'll be in touch.`, url: "/app/pro.html" });
      return { ok: true };
    }
    /*
      ---------------------------------------------------------------- credentials
      Most credentials need nobody here: ABNs and NSW licences are checked against the register, Stripe checks
      identity, and anything declared is the tradie's to keep current in their own app. These two actions are
      for the ones no API answers -- an ARCtick number, a Queensland or Victorian licence -- and for undoing a
      mistake. Marking one checked re-runs activation, so a tradie waiting on exactly that goes live at once.
    */
    case "credential_check": {
      const row = await db.one("select * from tradie_credentials where id = $1", [b.credential_id]);
      if (!row) fail(404, "not_found", "No credential with that ID.");
      const pass = b.result === undefined || b.result === "" ? true : /^(pass|passed|ok|verified|true|yes)$/i.test(String(b.result));
      const r = await db.one(`update tradie_credentials set status = $2, verify_status = $3, verified_at = now() where id = $1 returning *`,
        [row.id, pass ? "verified" : "failed", text(b.note, 120) || (pass ? "Checked against the register by " + who : "Rejected by " + who)]);
      await event(db, null, "credential_checked", "ops", { tradie_id: row.tradie_id, kind: row.kind, result: r.status, by: who }, { tradie_id: row.tradie_id });
      const after = await CR.assess(row.tradie_id);
      return { ok: true, status: after.status, paused_trades: after.paused_trades };
    }
    // Re-run the whole assessment for one tradie: registers asked again, pauses recomputed, activation
    // reconsidered. The "nothing has happened and I don't know why" button.
    case "tradie_recheck": {
      const t = await db.one("select * from tradies where id = $1", [b.tradie_id]);
      if (!t) fail(404, "not_found");
      await CR.verifyAll(t).catch((e) => console.error("recheck", t.id, e.message));
      const after = await CR.assess(t.id);
      await event(db, null, "tradie_rechecked", "ops", { tradie_id: t.id, by: who, status: after.status, verified: after.verified }, { tradie_id: t.id });
      return { ok: true, status: after.status, verified: after.verified, paused_trades: after.paused_trades, paused_reason: after.paused_reason };
    }
    /*
      An arrival the tradie couldn't confirm with the customer's code. The payout has no release clock until
      somebody says the visit happened: the customer confirming the job does it, and so does this, once ops
      have looked at the GPS fix on the job and whatever the customer says. It never creates the money, it only
      lets the existing payout run on the normal clock.
    */
    case "confirm_arrival": {
      const job = await db.one(`update jobs set arrival_verified_at = coalesce(arrival_verified_at, now()), arrival_proof = coalesce(arrival_proof, 'ops')
        where id = $1 and arrived_at is not null returning *`, [b.job_id]);
      if (!job) fail(404, "not_found", "That job hasn't been attended.");
      const n = await db.q(`update payouts set release_after = coalesce(release_after, now() + make_interval(hours => $2)),
          note = case when note like 'Arrival wasn''t confirmed%' then null else note end
        where job_id = $1 and kind = 'call_out' and status = 'pending' returning id`, [job.id, R.C().rules.autoReleaseHours]);
      await event(db, job.id, "arrival_confirmed_by_ops", "ops", { by: who, payouts: n.length }, { tradie_id: job.tradie_id });
      return { ok: true, payouts: n.length };
    }
    /*
      The onboarding call happened. Recorded from the sheet, and it is also the reminder to set this tradie's
      fee card while the rep still has them on the phone -- until someone does, they are on the default card.
    */
    case "tradie_call_done": {
      const t = await db.one(`update tradies set onboarding_call_at = coalesce($2::timestamptz, now()) where id = $1 returning *`,
        [b.tradie_id, b.at || null]);
      if (!t) fail(404, "not_found");
      const card = await db.one("select id from fee_cards where tradie_id = $1 and active limit 1", [t.id]);
      await event(db, null, "onboarding_call_done", "ops", { tradie_id: t.id, by: who,
        fee_card: card ? "set" : "still the default \u2014 set one on the Fee cards tab" }, { tradie_id: t.id });
      return { ok: true, onboarding_call_at: t.onboarding_call_at, fee_card: card ? "set" : "default" };
    }
    // ---------------------------------------------------------------- fee cards
    // A row in the sheet's "Fee cards" tab. No fee_card_id = a new card. Blank tradie_id = everyone; blank trade = every
    // repair type. Changing a card only affects offers sent after the change.
    case "fee_card_save": {
      const tradie = b.tradie_id ? String(b.tradie_id).trim() : null;
      const trade = b.trade ? String(b.trade).trim().toLowerCase() : null;
      if (tradie && !(await db.one("select 1 from tradies where id = $1", [tradie]))) fail(404, "no_tradie", "No tradie with that ID.");
      if (trade && !R.C().trades.some((x) => x.id === trade)) fail(400, "bad_trade", "trade must be one of: " + R.C().trades.map((x) => x.id).join(", "));
      const v = F.validCard({ fast: b.fast_30min ?? b.fast, hour: b.within_1hr ?? b.hour, hrs3: b.within_3hr ?? b.hrs3,
        later: b.later_today ?? b.later, platform_pct: b.wizz_pct ?? b.platform_pct });
      if (v.error) fail(400, "bad_card", v.error);
      const active = b.active === undefined || b.active === "" ? true : b.active === true || /^(true|yes|1)$/i.test(String(b.active));
      let id = b.fee_card_id ? String(b.fee_card_id).trim() : null;
      const row = await db.tx(async (x) => {
        if (active) {
          // One active card per scope: switching this one on retires any other with the same scope.
          await x.q(`update fee_cards set active = false, updated_by = $4 where active and coalesce(tradie_id,'') = coalesce($1,'')
            and coalesce(trade,'') = coalesce($2,'') and id <> coalesce($3,'')`, [tradie, trade, id, who]);
        }
        if (id) {
          const r = await x.one(`update fee_cards set tradie_id = $2, trade = $3, fast = $4, hour = $5, hrs3 = $6, later = $7, platform_pct = $8,
            active = $9, note = $10, updated_by = $11 where id = $1 returning *`, [id, tradie, trade, v.fast, v.hour, v.hrs3, v.later, v.platform_pct, active, text(b.note, 300), who]);
          if (r) return r;
        }
        id = id || "FC-" + code();
        return x.one(`insert into fee_cards (id, tradie_id, trade, fast, hour, hrs3, later, platform_pct, active, note, updated_by)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`, [id, tradie, trade, v.fast, v.hour, v.hrs3, v.later, v.platform_pct, active, text(b.note, 300), who]);
      });
      await event(db, null, "fee_card_saved", "ops", { fee_card_id: row.id, tradie_id: tradie, trade, by: who, ...v, active }, { tradie_id: tradie });
      return { ok: true, fee_card: F.shape(row) };
    }
    // ---------------------------------------------------------------- sample data
    // Lets us look at the apps with something in them before real jobs exist. Refuses once the
    // customer side is open, so it can never fabricate anything alongside real work.
    case "seed_demo": {
      if (R.sideLive("customer")) fail(409, "live", "The customer side is open. Sample data is only for before launch.");
      const t = await db.one("select * from tradies where id = $1", [b.tradie_id]);
      if (!t) fail(404, "no_tradie");
      const made = await seedDemo(t);
      return { ok: true, tradie_id: t.id, jobs: made };
    }
    case "purge_demo": {
      const ids = (await db.q("select id from jobs where demo")).map((r) => r.id);
      if (ids.length) {
        await db.q("delete from payouts where job_id = any($1)", [ids]);
        await db.q("delete from payments where job_id = any($1)", [ids]);
        await db.q("delete from job_events where job_id = any($1)", [ids]);
        await db.q("delete from offers where job_id = any($1)", [ids]);
        await db.q("delete from dispatches where job_id = any($1)", [ids]);
        await db.q("delete from jobs where id = any($1)", [ids]);
      }
      await db.q("delete from users where phone like '+6149999%' and id not in (select user_id from tradies)");
      await db.q(`update tradies set jobs_done = 0, rating = null, rating_count = 0
        where id not in (select distinct tradie_id from jobs where tradie_id is not null)`);
      return { ok: true, removed: ids.length };
    }
    default:
      fail(400, "bad_action");
  }
}

module.exports = { tick, chaseCalls, exportSince, action };
