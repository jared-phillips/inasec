/*
  Territories, promo codes, referrals, review replies and the ops console's read views.
  Adopted from the Base44 build (Dec 2026) and rebuilt here so there is one database and one set of rules.

  Territories   a tradie holds a postcode for a trade, as primary or backup, for a monthly fee (config.js territories).
                Dispatch only reaches active holders when territories.exclusive is true (jobs.js territoryRule).
                Billing the monthly fee is NOT automated yet: the fee is recorded per territory for ops to invoice.
  Promo codes   single use; each adds days to a tradie's free period, applied when ops approves them.
  Referrals     every tradie gets a code. A tradie who applies with someone's code is "referred by" them; when the
                referred tradie is APPROVED it counts, and every referrals.perReward counted earns the referrer
                referrals.rewardDays more free time. (Base44 counted at sign-up; counting at approval stops fake sign-ups
                earning free months.)
*/
const crypto = require("crypto");
const review = require("./review");
const db = require("./db");
const R = require("./rules");
const { fail, text } = require("./http");
const { event } = require("./events");

const num = db.num;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const chunk = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
const normCode = (v) => String(v || "").trim().toUpperCase().replace(/\s+/g, "");
const iso = (d) => (d ? new Date(d).toISOString() : null);

// ---------------------------------------------------------------- territories
const shapeTerritory = (z) => z && ({
  id: z.id, postcode: z.postcode, suburb: z.suburb, trade: z.trade, tradie_id: z.tradie_id,
  tradie_name: z.business_name || null, tier: z.tier, monthly_fee: num(z.monthly_fee), status: z.status,
  started_at: iso(z.started_at), notes: z.notes || null,
});

async function listTerritories(filter = {}) {
  const rows = await db.q(`select z.*, t.business_name from territories z join tradies t on t.id = z.tradie_id
    where ($1::text is null or z.tradie_id = $1) and ($2::text is null or z.postcode = $2) and ($3::text is null or z.trade = $3)
    order by z.postcode, z.trade, (z.tier = 'backup'), z.created_at`, [filter.tradie_id || null, filter.postcode || null, filter.trade || null]);
  return rows.map(shapeTerritory);
}

function suburbFor(postcode) {
  const a = (R.C().zoneAreas || []).find((x) => x.pc === postcode);
  return a ? a.name : null;
}

async function assignTerritory(b, by) {
  const C = R.C(), T = C.territories;
  const postcode = String(b.postcode || "").trim();
  if (!C.zonePostcodes.includes(postcode)) fail(400, "bad_postcode", "That postcode isn't in the zone.");
  const trade = String(b.trade || "").trim().toLowerCase();
  if (!C.trades.some((x) => x.id === trade)) fail(400, "bad_trade", "Choose a trade.");
  const tier = b.tier === "backup" ? "backup" : b.tier === "primary" ? "primary" : null;
  if (!tier) fail(400, "bad_tier", "tier must be primary or backup.");
  const fee = b.monthly_fee === undefined || b.monthly_fee === "" ? T.feePerMonth : Number(b.monthly_fee);
  if (!Number.isFinite(fee) || fee < 0 || fee > 5000) fail(400, "bad_fee", "monthly_fee must be between 0 and 5000.");
  const t = await db.one("select * from tradies where id = $1", [b.tradie_id]);
  if (!t) fail(404, "no_tradie", "No tradie with that ID.");
  if (!t.trades.includes(trade)) fail(400, "wrong_trade", `${t.business_name} isn't signed up for that trade.`);

  return db.tx(async (x) => {
    const held = await x.q(`select * from territories where postcode = $1 and trade = $2 and status in ('active','pending','paused') for update`, [postcode, trade]);
    if (tier === "primary" && held.some((z) => z.tier === "primary" && z.status === "active")) fail(409, "primary_taken", `${postcode} already has a primary ${trade}.`);
    if (held.some((z) => z.tradie_id === t.id)) fail(409, "already_held", `${t.business_name} already holds ${postcode} for this trade.`);
    if (held.length >= T.maxPerPostcode) fail(409, "postcode_full", `${postcode} already has ${T.maxPerPostcode} tradies for this trade.`);
    const id = "TR-" + chunk(5);
    const z = await x.one(`insert into territories (id, postcode, suburb, trade, tradie_id, tier, monthly_fee, status, notes, updated_by)
      values ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9) returning *`, [id, postcode, text(b.suburb, 80) || suburbFor(postcode), trade, t.id, tier, R.round2(fee), text(b.notes, 300), text(by, 60)]);
    await event(x, null, "territory_assigned", "ops", { territory: id, postcode, trade, tier, fee, by }, { tradie_id: t.id });
    return shapeTerritory({ ...z, business_name: t.business_name });
  });
}

async function setTerritoryStatus(id, status, by) {
  if (!["active", "paused", "cancelled"].includes(status)) fail(400, "bad_status", "status must be active, paused or cancelled.");
  const z = await db.one("select * from territories where id = $1", [id]);
  if (!z) fail(404, "not_found");
  if (status === "active" && z.tier === "primary") {
    const other = await db.one(`select 1 from territories where postcode = $1 and trade = $2 and tier = 'primary' and status = 'active' and id <> $3`, [z.postcode, z.trade, id]);
    if (other) fail(409, "primary_taken", `${z.postcode} already has an active primary ${z.trade}.`);
  }
  const r = await db.one("update territories set status = $2, updated_by = $3 where id = $1 returning *", [id, status, text(by, 60)]);
  await event(db, null, "territory_status", "ops", { territory: id, status, by }, { tradie_id: z.tradie_id });
  return shapeTerritory(r);
}

// Postcodes in the zone with no active primary for a trade: where dispatch has nobody to send to.
async function territoryGaps() {
  const C = R.C();
  const held = await db.q(`select postcode, trade, count(*) filter (where tier = 'primary')::int as primaries, count(*)::int as n
    from territories where status = 'active' group by postcode, trade`);
  const key = (p, t) => p + "|" + t;
  const map = new Map(held.map((h) => [key(h.postcode, h.trade), h]));
  const gaps = [];
  for (const pc of C.zonePostcodes) for (const tr of C.trades) {
    const h = map.get(key(pc, tr.id));
    if (!h || !h.primaries) gaps.push({ postcode: pc, suburb: suburbFor(pc), trade: tr.id, holders: h ? h.n : 0 });
  }
  return gaps;
}

// ---------------------------------------------------------------- promo codes
async function createPromo(b, by) {
  const P = R.C().promo;
  const days = b.days === undefined || b.days === "" ? P.defaultDays : parseInt(b.days, 10);
  if (!Number.isFinite(days) || days < 1 || days > P.maxDays) fail(400, "bad_days", `days must be between 1 and ${P.maxDays}.`);
  for (let i = 0; i < 6; i++) {
    const code = "INASEC-" + chunk(8);
    const r = await db.one(`insert into promo_codes (code, days_free, note, created_by) values ($1,$2,$3,$4)
      on conflict do nothing returning *`, [code, days, text(b.note, 200), text(by, 60)]);
    if (r) { await event(db, null, "promo_created", "ops", { code, days, by }); return shapePromo(r); }
  }
  fail(500, "code_clash", "Couldn't make a code. Try again.");
}
const shapePromo = (p) => ({ code: p.code, days_free: p.days_free, status: p.status, tradie_id: p.tradie_id || null,
  tradie_name: p.business_name || null, used_at: iso(p.used_at), note: p.note || null, created_at: iso(p.created_at) });
async function listPromos() {
  return (await db.q(`select p.*, t.business_name from promo_codes p left join tradies t on t.id = p.tradie_id
    order by p.created_at desc limit 200`)).map(shapePromo);
}
async function voidPromo(code, by) {
  const r = await db.one("update promo_codes set status = 'void' where code = $1 and status = 'unused' returning *", [normCode(code)]);
  if (!r) fail(409, "not_unused", "Only an unused code can be voided.");
  await event(db, null, "promo_voided", "ops", { code: r.code, by });
  return shapePromo(r);
}

// ---------------------------------------------------------------- referrals
async function ensureReferralCode(t, runner = db) {
  if (t.referral_code) return t.referral_code;
  const prefix = String(t.business_name || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6) || "INASEC";
  for (let i = 0; i < 6; i++) {
    const code = prefix + chunk(4);
    const r = await runner.one(`update tradies set referral_code = $2 where id = $1 and referral_code is null
      and not exists (select 1 from tradies where referral_code = $2) returning referral_code`, [t.id, code]);
    if (r) return r.referral_code;
    const again = await runner.one("select referral_code from tradies where id = $1", [t.id]);
    if (again && again.referral_code) return again.referral_code;
  }
  return null;
}

/*
  A code typed on the application: either a single-use promo code or another tradie's referral code.
  Called from tradie.apply after the row exists. Safe to call again (a resubmitted application) - it only
  applies a code once, and a tradie can't refer themselves.
*/
async function applyCode(t, raw) {
  const code = normCode(raw);
  if (!code) return { applied: null };
  if (t.promo_code || t.referred_by) return { applied: null };   // one code per tradie
  return db.tx(async (x) => {
    const promo = await x.one("select * from promo_codes where code = $1 for update", [code]);
    if (promo) {
      if (promo.status !== "unused") fail(409, "promo_used", "That promotion code has already been used.");
      await x.q("update promo_codes set status = 'used', tradie_id = $2, used_at = now() where code = $1", [code, t.id]);
      await x.q("update tradies set promo_code = $2, promo_days = $3 where id = $1", [t.id, code, promo.days_free]);
      await event(x, null, "promo_used", "tradie", { code, days: promo.days_free }, { tradie_id: t.id });
      return { applied: "promo", days: promo.days_free };
    }
    const ref = await x.one("select id from tradies where referral_code = $1", [code]);
    if (ref && ref.id === t.id) fail(400, "own_code", "That's your own referral code. Share it with other tradies instead.");
    if (ref) {
      await x.q("update tradies set referred_by = $2 where id = $1", [t.id, ref.id]);
      await event(x, null, "referred", "tradie", { by_tradie: ref.id }, { tradie_id: t.id });
      return { applied: "referral" };
    }
    fail(400, "bad_code", "That code isn't valid. Check it and try again.");
  });
}

/*
  When ops approves a tradie: add any promo days to their free period, and count them towards whoever referred them.
  Runs inside the approval. Idempotent: promo_days is zeroed once used, and referral_rewarded is set once counted.
*/
async function onApproved(tradieId, runner = db) {
  const RF = R.C().referrals;
  const t = await runner.one("select * from tradies where id = $1", [tradieId]);
  if (!t) return;
  if (t.promo_days > 0) {
    await runner.q(`update tradies set saas_free_until = coalesce(saas_free_until, current_date) + $2::int, promo_days = 0 where id = $1`, [t.id, t.promo_days]);
  }
  if (t.referred_by && !t.referral_rewarded) {
    await runner.q("update tradies set referral_rewarded = true where id = $1", [t.id]);
    const n = await runner.one("select count(*)::int as n from tradies where referred_by = $1 and referral_rewarded", [t.referred_by]);
    if (n.n > 0 && n.n % RF.perReward === 0) {
      await runner.q(`update tradies set free_months_earned = free_months_earned + 1,
        saas_free_until = greatest(coalesce(saas_free_until, current_date), current_date) + $2::int where id = $1`, [t.referred_by, RF.rewardDays]);
      await event(runner, null, "referral_reward", "system", { referrals: n.n, days: RF.rewardDays }, { tradie_id: t.referred_by });
    }
  }
}

async function myReferrals(t) {
  const RF = R.C().referrals;
  const code = await ensureReferralCode(t);
  const rows = await db.q(`select id, business_name, status, referral_rewarded, created_at from tradies where referred_by = $1 order by created_at desc limit 100`, [t.id]);
  const counted = rows.filter((r) => r.referral_rewarded).length;
  const fresh = await db.one("select free_months_earned, saas_free_until from tradies where id = $1", [t.id]);
  return {
    code, count: counted, joined: rows.length, per_reward: RF.perReward, reward_days: RF.rewardDays,
    next_in: RF.perReward - (counted % RF.perReward), free_months: fresh.free_months_earned, free_until: fresh.saas_free_until,
    referrals: rows.map((r) => ({ id: r.id, business_name: r.business_name, status: r.status, counted: r.referral_rewarded, created_at: iso(r.created_at) })),
  };
}

// ---------------------------------------------------------------- reviews
async function myReviews(t) {
  const rows = await db.q(`select id, issue, trade, rating, review, review_reply, review_reply_at, confirmed_at, address, postcode
    from jobs where tradie_id = $1 and rating is not null order by confirmed_at desc nulls last limit 100`, [t.id]);
  const counts = [1, 2, 3, 4, 5].map((s) => ({ stars: s, n: rows.filter((r) => r.rating === s).length }));
  return {
    rating: num(t.rating), rating_count: t.rating_count, google_rating: num(t.google_rating), google_count: t.google_count, counts,
    reviews: rows.map((r) => ({ job_id: r.id, issue: r.issue, trade: r.trade, rating: r.rating, review: r.review,
      reply: r.review_reply, replied_at: iso(r.review_reply_at), at: iso(r.confirmed_at), postcode: r.postcode })),
  };
}
async function replyToReview(t, jobId, b) {
  const body = text(b.reply, 600);
  if (!body) fail(400, "reply_required", "Write a reply.");
  const r = await db.one(`update jobs set review_reply = $3, review_reply_at = now() where id = $1 and tradie_id = $2
    and rating is not null and review_reply is null returning id`, [jobId, t.id, body]);
  if (!r) fail(409, "cant_reply", "You can reply to a review once.");
  await event(db, jobId, "review_reply", "tradie", {}, { tradie_id: t.id });
  return { ok: true };
}

// ---------------------------------------------------------------- travel (promised vs actual arrival)
// From jobs, not a separate log: on_way_at -> arrived_at against arrive_by (the time the tradie promised).
async function travelStats(days = 30) {
  const rows = await db.q(`select j.id, j.tradie_id, t.business_name, j.trade, j.postcode, j.eta_min, j.on_way_at, j.arrived_at, j.arrive_by, j.late
    from jobs j join tradies t on t.id = j.tradie_id
    where j.on_way_at is not null and j.on_way_at > now() - make_interval(days => $1) order by j.on_way_at desc`, [days]);
  const grace = R.C().rules.lateGraceMin;
  const trips = rows.map((r) => {
    const delay = r.arrived_at && r.arrive_by ? Math.round((new Date(r.arrived_at) - new Date(r.arrive_by)) / 60000) : null;
    return { job_id: r.id, tradie_id: r.tradie_id, tradie_name: r.business_name, trade: r.trade, postcode: r.postcode, suburb: suburbFor(r.postcode),
      promised_min: r.eta_min, departed_at: iso(r.on_way_at), arrived_at: iso(r.arrived_at),
      drive_min: r.arrived_at ? Math.round((new Date(r.arrived_at) - new Date(r.on_way_at)) / 60000) : null,
      delay_min: delay, late: r.late === true || (delay !== null && delay > grace), done: !!r.arrived_at };
  });
  const by = new Map();
  for (const x of trips.filter((x) => x.done)) {
    const row = by.get(x.tradie_id) || { tradie_id: x.tradie_id, tradie_name: x.tradie_name, trips: 0, late: 0, delay_sum: 0 };
    row.trips++; if (x.late) row.late++; row.delay_sum += Math.max(0, x.delay_min || 0);
    by.set(x.tradie_id, row);
  }
  const tradies = [...by.values()].map((r) => ({ tradie_id: r.tradie_id, tradie_name: r.tradie_name, trips: r.trips, late: r.late,
    avg_delay_min: r.trips ? Math.round(r.delay_sum / r.trips) : 0, on_time_pct: r.trips ? Math.round(((r.trips - r.late) / r.trips) * 100) : 100 }))
    .sort((a, b) => b.late - a.late || b.avg_delay_min - a.avg_delay_min);
  const done = trips.filter((x) => x.done), late = done.filter((x) => x.late).length;
  return { days, grace_min: grace, summary: { trips: done.length, late, on_time_pct: done.length ? Math.round(((done.length - late) / done.length) * 100) : 100 },
    tradies, flagged: tradies.filter((r) => r.late >= 2), trips: trips.slice(0, 200) };
}

// ---------------------------------------------------------------- ops console reads
async function overview() {
  const t = await db.one(`select count(*) filter (where status = 'active')::int as active, count(*) filter (where status in ('applied','verifying'))::int as waiting,
    count(*) filter (where status = 'active' and online)::int as online, count(*) filter (where status = 'active' and not payouts_enabled)::int as no_payouts from tradies where id <> '${review.TRADIE}'`);
  const j = await db.one(`select count(*) filter (where status = 'offers')::int as open,
    count(*) filter (where status in ('booked','on_way','close_by','arrived'))::int as live,
    count(*) filter (where created_at > now() - interval '24 hours')::int as today,
    count(*) filter (where status = 'disputed')::int as disputed,
    count(*) filter (where status = 'no_offers' and created_at > now() - interval '7 days')::int as missed_week from jobs where not demo`);
  const p = await db.one(`select coalesce(sum(amount) filter (where status = 'pending'), 0) as pending, coalesce(sum(amount) filter (where status = 'held'), 0) as held,
    coalesce(sum(platform_fee) filter (where created_at > now() - interval '30 days'), 0) as revenue_30d from payouts`);
  const z = await db.one(`select count(*) filter (where status = 'active')::int as active, coalesce(sum(monthly_fee) filter (where status = 'active'), 0) as monthly from territories`);
  const alerts = await db.q(`select job_id, tradie_id, kind, detail, created_at from job_events where alert order by id desc limit 20`);
  return {
    tradies: t, jobs: j,
    money: { pending: num(p.pending), held: num(p.held), revenue_30d: num(p.revenue_30d) },
    territories: { active: z.active, monthly: num(z.monthly), gaps: (await territoryGaps()).length },
    alerts: alerts.map((a) => ({ job_id: a.job_id, tradie_id: a.tradie_id, kind: a.kind, detail: a.detail, at: iso(a.created_at) })),
  };
}

async function tradies(status) {
  const rows = await db.q(`select t.*, u.phone from tradies t join users u on u.id = t.user_id
    where ($1::text is null or t.status = $1) order by t.created_at desc limit 300`, [status || null]);
  return rows.map((t) => ({
    id: t.id, status: t.status, first_name: t.first_name, last_name: t.last_name, business_name: t.business_name, phone: t.phone, email: t.email,
    trades: t.trades, abn: t.abn, abn_status: t.abn_status, licence_number: t.licence_number, licence_status: t.licence_status, licence_expiry: t.licence_expiry,
    insurance_expiry: t.insurance_expiry, docs_ref: t.docs_ref, docs_received: t.docs_received, id_check: t.id_check, verified: t.verified,
    online: t.online, payouts_enabled: t.payouts_enabled, rating: num(t.rating), jobs_done: t.jobs_done, late_count: t.late_count,
    saas_free_until: t.saas_free_until, promo_code: t.promo_code, referred_by: t.referred_by, ops_notes: t.ops_notes, created_at: iso(t.created_at),
  }));
}

async function jobs(status, limit = 100) {
  const rows = await db.q(`select j.*, t.business_name from jobs j left join tradies t on t.id = j.tradie_id
    where ($1::text is null or j.status = $1) order by j.created_at desc limit $2`, [status || null, Math.min(500, limit)]);
  return rows.map((j) => ({ id: j.id, status: j.status, trade: j.trade, issue: j.issue, postcode: j.postcode, suburb: suburbFor(j.postcode),
    band: j.band, call_out: num(j.call_out), quoted_call_out: num(j.quoted_call_out), tradie_id: j.tradie_id, tradie_name: j.business_name,
    created_at: iso(j.created_at), booked_at: iso(j.booked_at), arrived_at: iso(j.arrived_at), confirmed_at: iso(j.confirmed_at),
    late: j.late, payout_hold: j.payout_hold, problem: j.problem, demo: j.demo }));
}

async function payouts(status) {
  const rows = await db.q(`select p.*, t.business_name from payouts p join tradies t on t.id = p.tradie_id
    where ($1::text is null or p.status = $1) order by p.created_at desc limit 300`, [status || null]);
  return rows.map((p) => ({ id: p.id, job_id: p.job_id, tradie_id: p.tradie_id, tradie_name: p.business_name, kind: p.kind,
    gross: num(p.gross), platform_fee: num(p.platform_fee), amount: num(p.amount), status: p.status,
    release_after: iso(p.release_after), released_at: iso(p.released_at), stripe_transfer_id: p.stripe_transfer_id }));
}

async function feeCards() {
  const F = require("./fees");
  return (await db.q("select * from fee_cards order by active desc, updated_at desc limit 300")).map(F.shape);
}

module.exports = {
  listTerritories, assignTerritory, setTerritoryStatus, territoryGaps,
  createPromo, listPromos, voidPromo,
  ensureReferralCode, applyCode, onApproved, myReferrals,
  myReviews, replyToReview, travelStats,
  overview, tradies, jobs, payouts, feeCards, normCode,
};
