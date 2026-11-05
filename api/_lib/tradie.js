/* Tradie actions: application, profile, Stripe payouts, going online, offers, the job itself and earnings. */
const db = require("./db");
const R = require("./rules");
const J = require("./jobs");
const M = require("./money");
const G = require("./geo");
const push = require("./push");
const { stripe, configured: payConfigured } = require("./pay");
const { fail, text } = require("./http");
const { event } = require("./events");
const { tradieId } = require("./ids");
const F = require("./fees");
const relay = require("./relay");

const num = db.num;
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function mine(user, required = true) {
  const t = await db.one("select * from tradies where user_id = $1", [user.id]);
  if (!t && required) fail(404, "not_a_tradie", "Apply first.");
  return t;
}
async function activeTradie(user) {
  const t = await mine(user);
  if (t.status !== "active") fail(403, "not_active", "Your account isn't approved yet.");
  return t;
}

function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? s : null;
}

function profileFields(b) {
  const C = R.C();
  const out = {};
  const T = (k, max) => { if (b[k] !== undefined) out[k] = text(b[k], max); };
  ["first_name", "last_name", "business_name", "business_type", "years_operating", "team_size", "licence_type", "insurer", "insurance_cover", "referral"].forEach((k) => T(k, 120));
  ["website", "google_profile", "vehicle", "licence_number", "wc_policy"].forEach((k) => T(k, 300));
  if (b.email !== undefined) { const e = String(b.email || "").trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) fail(400, "bad_email", "Check your email address."); out.email = e; }
  if (b.abn !== undefined) { const a = String(b.abn).replace(/\s/g, ""); if (!/^\d{11}$/.test(a)) fail(400, "bad_abn", "An ABN is 11 digits."); out.abn = a; }
  if (b.trades !== undefined) out.trades = [].concat(b.trades).filter((x) => C.trades.some((t) => t.id === x));
  if (b.postcodes !== undefined) out.postcodes = [].concat(b.postcodes).map(String).filter((p) => C.zonePostcodes.includes(p));
  if (b.base_postcode !== undefined) out.base_postcode = /^\d{4}$/.test(String(b.base_postcode)) ? String(b.base_postcode) : null;
  if (b.work_days !== undefined) out.work_days = [].concat(b.work_days).filter((d) => DAYS.includes(d));
  // Opting in to being rung about emergencies. Their choice, so the most intrusive channel is a
  // privilege the keen ones take rather than something done to everyone.
  if (b.ring_for_urgent !== undefined) out.ring_for_urgent = !!b.ring_for_urgent;
  ["licence_expiry", "insurance_expiry", "wc_expiry"].forEach((k) => { if (b[k] !== undefined) out[k] = parseDate(b[k]); });
  // docs_ref is never taken from the browser: the server makes each person's document folder (api/upload-url.js).
  if (b.docs_received !== undefined) out.docs_received = [].concat(b.docs_received).filter((k) => ["id", "licence", "insurance"].includes(k));
  return out;
}

async function verify(t) {
  // Reuses the ABR and NSW Trades Register checks. Missing API keys = mark for manual review.
  if (!process.env.ABR_GUID || !process.env.NSW_API_KEY) return { needs_review: true };
  const { checkAbn, checkLicence } = require("../verify-tradie");
  const [a, l] = await Promise.allSettled([checkAbn(t.abn), checkLicence(t.licence_number || "")]);
  const abn = a.status === "fulfilled" ? a.value : { ok: false, status: "Lookup failed" };
  const lic = l.status === "fulfilled" ? l.value : { ok: false, status: "Lookup failed" };
  return { abn_status: abn.status, abn_entity_name: abn.name || null, licence_status: lic.status, verified: !!(abn.ok && lic.ok), needs_review: !(abn.ok && lic.ok),
    licence_expiry: lic.expiry ? String(lic.expiry).slice(0, 10) : undefined };
}

async function apply(user, b) {
  const f = profileFields(b);
  const folder = await db.one("select ref from doc_refs where user_id = $1", [user.id]);
  if (folder) f.docs_ref = folder.ref;
  const need = ["first_name", "last_name", "email", "business_name", "abn", "licence_number"];
  const missing = need.find((k) => !f[k]);
  if (missing) fail(400, "missing_" + missing, "Add your " + missing.replace(/_/g, " ") + ".");
  if (!f.trades || !f.trades.length) fail(400, "missing_trades", "Choose at least one trade.");
  if (!(b.terms && b.code_of_conduct && b.on_platform)) fail(400, "terms", "Agree to the terms to apply.");
  const existing = await mine(user, false);
  if (existing && !["applied", "verifying", "rejected"].includes(existing.status)) fail(409, "already_applied", "You already have an account.");
  await db.q("delete from tradie_drafts where user_id = $1", [user.id]); // superseded by the real application
  const cols = Object.keys(f);
  let t;
  if (existing) {
    const sets = cols.map((k, i) => `${k} = $${i + 2}`).join(", ");
    t = await db.one(`update tradies set ${sets}, status = 'verifying', agreed_terms_at = now() where id = $1 returning *`, [existing.id, ...cols.map((k) => f[k])]);
  } else {
    t = await db.one(`insert into tradies (id, user_id, ${cols.join(", ")}, status, agreed_terms_at)
      values ($1, $2, ${cols.map((_, i) => "$" + (i + 3)).join(", ")}, 'verifying', now()) returning *`, [tradieId(), user.id, ...cols.map((k) => f[k])]);
  }
  await db.q("update users set role = 'tradie', first_name = coalesce(first_name, $2), email = coalesce(email, $3) where id = $1", [user.id, f.first_name, f.email]);
  const v = await verify(t);
  const vk = Object.keys(v).filter((k) => v[k] !== undefined);
  if (vk.length) t = await db.one(`update tradies set ${vk.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1 returning *`, [t.id, ...vk.map((k) => v[k])]);
  await event(db, null, "tradie_applied", "tradie", { tradie_id: t.id, business: t.business_name, trades: t.trades, verified: t.verified }, { alert: true, tradie_id: t.id });
  return me(user);
}

async function update(user, b) {
  const t = await mine(user);
  const f = profileFields(b);
  delete f.abn; delete f.licence_number; delete f.first_name; delete f.last_name; // identity changes go through support
  const cols = Object.keys(f);
  if (!cols.length) return me(user);
  await db.q(`update tradies set ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [t.id, ...cols.map((k) => f[k])]);
  if (f.docs_received) await event(db, null, "tradie_docs", "tradie", { tradie_id: t.id, docs: f.docs_received }, { alert: true, tradie_id: t.id });
  return me(user);
}

// What a part-finished application may hold. The agreement tick boxes are deliberately absent:
// a tradie affirms those at the moment they apply, not days earlier on a half-filled form.
const DRAFT_FIELDS = ["first_name", "last_name", "email", "business_name", "abn", "business_type",
  "years_operating", "team_size", "website", "google_profile", "trades", "postcodes", "base_postcode",
  "work_days", "vehicle", "licence_number", "licence_type", "licence_expiry", "insurer",
  "insurance_cover", "insurance_expiry", "wc_policy", "wc_expiry", "referral"];
const DRAFT_MAX = 8000;

async function saveDraft(user, b) {
  const data = {};
  for (const k of DRAFT_FIELDS) {
    const v = (b.data || {})[k];
    if (v === undefined || v === null || v === "") continue;
    data[k] = Array.isArray(v) ? v.slice(0, 40).map((x) => text(x, 60)).filter(Boolean) : text(v, 200);
  }
  if (JSON.stringify(data).length > DRAFT_MAX) fail(400, "draft_too_big", "That's more than we can save. Send the application instead.");
  const step = Math.max(0, Math.min(3, parseInt(b.step, 10) || 0));
  await db.q(`insert into tradie_drafts (user_id, data, step) values ($1, $2, $3)
    on conflict (user_id) do update set data = excluded.data, step = excluded.step, updated_at = now()`,
    [user.id, JSON.stringify(data), step]);
  return { saved: true };
}

async function draftFor(userId) {
  const d = await db.one("select data, step, updated_at from tradie_drafts where user_id = $1", [userId]);
  return d ? { data: d.data, step: d.step, updated_at: d.updated_at } : null;
}

async function me(user) {
  const t = await mine(user, false);
  if (!t) return { tradie: null, phone: user.phone, draft: await draftFor(user.id) };
  const today = await db.one(`select coalesce(sum(amount) filter (where created_at::date = (now() at time zone 'Australia/Sydney')::date), 0) as today,
    coalesce(sum(amount) filter (where status in ('pending','held')), 0) as pending from payouts where tradie_id = $1 and status <> 'forfeited'`, [t.id]);
  const ontime = await db.one(`select count(*) filter (where late is not true)::int as ok, count(*)::int as n from jobs where tradie_id = $1 and arrived_at is not null`, [t.id]);
  return {
    phone: user.phone,
    tradie: {
      id: t.id, status: t.status, first_name: t.first_name, last_name: t.last_name, email: t.email, business_name: t.business_name,
      abn: t.abn, business_type: t.business_type, years_operating: t.years_operating, team_size: t.team_size, website: t.website,
      google_profile: t.google_profile, trades: t.trades, postcodes: t.postcodes, base_postcode: t.base_postcode, work_days: t.work_days,
      vehicle: t.vehicle, licence_number: t.licence_number, licence_type: t.licence_type, licence_expiry: t.licence_expiry,
      insurer: t.insurer, insurance_cover: t.insurance_cover, insurance_expiry: t.insurance_expiry, wc_policy: t.wc_policy, wc_expiry: t.wc_expiry,
      docs_ref: t.docs_ref, docs_received: t.docs_received, abn_status: t.abn_status, licence_status: t.licence_status,
      verified: t.verified, needs_review: t.needs_review, online: t.online, payouts_enabled: t.payouts_enabled, has_stripe: !!t.stripe_account_id,
      saas_free_until: t.saas_free_until, rating: num(t.rating), rating_count: t.rating_count, jobs_done: t.jobs_done,
      google_rating: num(t.google_rating), google_count: t.google_count,
    },
    stats: { today: num(today.today), pending: num(today.pending), on_time: ontime.n ? Math.round((ontime.ok / ontime.n) * 100) : 100, jobs: t.jobs_done },
  };
}

// ---------------------------------------------------------------- Stripe payouts account
// Until Stripe is connected there is nothing for a tradie to set up. Say that plainly
// rather than letting the missing key surface as a server error.
function payoutsOpen() {
  if (!payConfigured()) fail(503, "payouts_not_open", "Payouts aren't switched on yet. You're approved and on the list \u2014 we'll text you the moment they open.");
}

async function stripeOnboard(user, origin) {
  payoutsOpen();
  const t = await mine(user);
  let acct = t.stripe_account_id;
  if (!acct) {
    const a = await stripe().accounts.create({
      type: "express", country: "AU", email: t.email,
      capabilities: { transfers: { requested: true } },
      business_profile: { name: t.business_name, mcc: "1711", product_description: "Emergency trade call-outs booked through WizzRepairs" },
      metadata: { tradie_id: t.id },
    }, { idempotencyKey: "acct-" + t.id });
    acct = a.id;
    await db.q("update tradies set stripe_account_id = $2 where id = $1", [t.id, acct]);
  }
  const base = (origin || process.env.APP_URL || "").replace(/\/$/, "");
  const link = await stripe().accountLinks.create({ account: acct, type: "account_onboarding",
    refresh_url: base + "/app/pro.html#payouts-retry", return_url: base + "/app/pro.html#payouts-done" });
  return { url: link.url };
}

async function syncStripeAccount(accountId) {
  const a = await stripe().accounts.retrieve(accountId);
  const t = await db.one("update tradies set payouts_enabled = $2 where stripe_account_id = $1 returning id, payouts_enabled", [accountId, !!a.payouts_enabled]);
  return t;
}

async function stripeStatus(user) {
  const t = await mine(user);
  // Reading status still works without Stripe: the checklist needs it to render.
  if (t.stripe_account_id && payConfigured()) await syncStripeAccount(t.stripe_account_id);
  return me(user);
}

async function stripeDashboard(user) {
  payoutsOpen();
  const t = await mine(user);
  if (!t.stripe_account_id) fail(409, "no_account", "Set up payouts first.");
  const l = await stripe().accounts.createLoginLink(t.stripe_account_id);
  return { url: l.url };
}

// ---------------------------------------------------------------- online and offers
/*
  Going on or off shift. The state is absolute, never a flip, so a double tap, a retried request or a
  stale tab can't invert it -- and because the server is the only thing holding it, nothing the phone
  does (closing the tab, dying, losing the service worker) can change it either.

  Going on sets when it lapses. Going off is explicit and sticky: went_offline_at is recorded and
  nothing ever infers someone back on.
*/
async function setOnline(user, on, opts = {}) {
  const t = await mine(user);
  if (on) {
    if (t.status !== "active") fail(403, "not_active", "You can go online once your account is approved.");
    if (!t.payouts_enabled) fail(403, "payouts_needed", "Set up payouts first so we can pay you.");
    const lapsed = expiredPapers(t);
    if (lapsed) fail(403, "papers_expired", `Your ${lapsed} has expired. Send us the new one and we'll put you back on.`);
    const overnight = !!opts.overnight;
    const until = new Date(R.onlineUntil(Date.now(), t.timezone, overnight));
    await db.q(`update tradies set online = true, overnight = $2, online_until = $3,
        online_since = coalesce(online_since, now()), went_offline_at = null, snooze_until = null,
        offer_misses = 0, last_seen_at = now() where id = $1`, [t.id, overnight, until]);
    await J.dispatchOpenJobsTo({ ...t, online: true });
  } else {
    await offline(t.id, "self");
  }
  return feed(user);
}

// Licence or insurance out of date: they can still see the app, they just can't be sent work.
function expiredPapers(t) {
  const past = (d) => d && new Date(d).getTime() < Date.now();
  if (past(t.licence_expiry)) return "licence";
  if (past(t.insurance_expiry)) return "insurance";
  return null;
}

/*
  Take a tradie off shift. One place, so every route to it -- their own switch, signing out, being
  suspended, papers lapsing, ignoring offers -- leaves the same state behind and can't be undone by
  anything that merely looks like activity.
*/
async function offline(tradieId, why) {
  await db.q(`update tradies set online = false, overnight = false, online_until = null, online_since = null,
    went_offline_at = now(), last_seen_at = now() where id = $1`, [tradieId]);
  return why;
}

// Quiet for a while without going off shift: the pressure valve that stops someone switching off for good.
async function snooze(user, mins) {
  const t = await mine(user);
  const C = R.C();
  const n = Math.min(Math.max(Number(mins) || C.rules.snoozeMin, 5), 240);
  await db.q("update tradies set snooze_until = now() + make_interval(mins => $2), last_seen_at = now() where id = $1", [t.id, n]);
  return feed(user);
}

// Polled every few seconds by the open app. Also counts as "still here".
async function feed(user) {
  const t = await mine(user);
  await db.q("update tradies set last_seen_at = now() where id = $1", [t.id]);
  const active = await db.one("select * from jobs where tradie_id = $1 and status = any($2::text[]) order by booked_at desc limit 1", [t.id, J.ACTIVE]);
  const waitingOn = await db.q(`select * from jobs where tradie_id = $1 and status in ('completed','disputed') order by completed_at desc limit 5`, [t.id]);
  const offersOpen = active ? [] : await db.q(`select j.*, d.expires_at from dispatches d join jobs j on j.id = d.job_id
      where d.tradie_id = $1 and d.response is null and d.expires_at > now() and j.status = 'offers' order by d.notified_at`, [t.id]);
  const sent = await db.q(`select o.*, j.issue, j.address, j.postcode, j.trade, j.status as job_status from offers o join jobs j on j.id = o.job_id
      where o.tradie_id = $1 and o.status = 'sent' and j.status = 'offers'`, [t.id]);
  for (const j of offersOpen) await J.sweepJob(j);
  // Each open job carries this tradie's own prices for it (their fee card for that repair type).
  const view = async (j) => Object.assign(await J.tradieJobView(j, t.id), { expires_at: J.ms(j.expires_at),
    prices: F.priceList(await F.cardFor(t.id, j.trade)), closes_in_min: Number.isFinite(R.minutesToClose()) ? R.minutesToClose() : null });
  return {
    online: t.online && (!t.online_until || new Date(t.online_until) > new Date()),
    online_until: J.ms(t.online_until), overnight: !!t.overnight,
    snoozed_until: t.snooze_until && new Date(t.snooze_until) > new Date() ? J.ms(t.snooze_until) : null,
    ring_for_urgent: !!t.ring_for_urgent,
    status: t.status,
    job: active ? await J.tradieJobView(active, t.id) : null,
    offers: await Promise.all(offersOpen.filter((j) => j.status === "offers").map(view)),
    sent: sent.map((o) => ({ job_id: o.job_id, issue: o.issue, suburb: J.suburb(o.address, o.postcode), eta_min: o.eta_min,
      tier: o.tier || "", band: J.bandLabel(o.tier) || o.eta_min + " min", call_out: num(o.call_out),
      you_get: R.split(o.call_out, o.platform_pct).amount, sent_at: J.ms(o.created_at) })),
    waiting: await Promise.all(waitingOn.map((j) => J.tradieJobView(j, t.id))),
  };
}

/*
  A position fix from the tradie's phone while they drive to a job.

  Accepted only between "on my way" and "arrived" — not while merely booked (they haven't set off, and where they
  are beforehand is none of our business), and not once they're on site (there is nothing left to track).

  Two things this does on its own and one it refuses to do:
    - moves the job to `close_by` inside tracking.closeByMetres. That's a status and a push notification, nothing more.
    - returns `at_door` inside tracking.arrivedMetres, which makes the arrive button prominent in the app.
    - never sets `arrived` itself. Arriving captures the customer's card (money.captureCallOut) and starts the
      late-payout clock. A GPS reading in a basement carpark is not consent to charge someone.
  It also never touches `arrive_by`: that is the tradie's own committed ETA and the forfeit rule is measured
  against it, so an estimate must not be able to move it in either direction.
*/
async function track(user, jobId, b) {
  const T = R.C().tracking;
  const t = await mine(user);
  const job = await myJob(t, jobId);
  if (!["on_way", "close_by"].includes(job.status)) fail(409, "not_driving", "Tracking runs between setting off and arriving.");

  const here = { lat: Number(b.lat), lng: Number(b.lng) };
  if (!G.ok(here) || !G.inAustralia(here)) fail(400, "bad_fix", "That location doesn't look right.");
  const accuracy = Number.isFinite(Number(b.accuracy)) ? Math.round(Number(b.accuracy)) : null;
  if (accuracy != null && accuracy > T.maxAccuracyMetres) fail(400, "vague_fix", "Waiting for a better signal.");
  const heading = Number.isFinite(Number(b.heading)) ? Math.round(Number(b.heading)) % 360 : null;

  const dest = await G.jobPoint(job);
  const away = G.metresBetween(here, dest);          // null when the address couldn't be geocoded
  const eta = G.etaMinutes(away);
  // How long the app should wait before the next fix. Out on Anzac Parade nobody is watching the van inch
  // along; in the customer's street they are. Every fix costs a function call and a row write, so this is
  // where the running cost of tracking is actually decided.
  const nextPing = away == null ? T.pingSeconds
    : away > T.farMetres ? (T.pingFarSeconds || T.pingSeconds)
    : away <= T.closeByMetres ? (T.pingNearSeconds || T.pingSeconds)
    : T.pingSeconds;

  await db.q(`insert into job_tracking (job_id, tradie_id, lat, lng, accuracy_m, heading, away_m, eta_min, at)
    values ($1, $2, $3, $4, $5, $6, $7, $8, now())
    on conflict (job_id) do update set lat = excluded.lat, lng = excluded.lng, accuracy_m = excluded.accuracy_m,
      heading = excluded.heading, away_m = excluded.away_m, eta_min = excluded.eta_min, at = now()`,
    [jobId, t.id, here.lat, here.lng, accuracy, heading, away, eta]);

  // Close by, announced once. Guarded on the old status so two fixes arriving together can't both notify.
  let status = job.status;
  if (status === "on_way" && away != null && away <= T.closeByMetres) {
    const moved = await db.one("update jobs set status = 'close_by', close_by_at = now() where id = $1 and status = 'on_way' returning id", [jobId]);
    if (moved) {
      status = "close_by";
      // "system", not "tradie": nobody tapped anything, the geofence fired. Worth telling apart in the log.
      await event(db, jobId, "close_by", "system", { away_m: away, auto: true }, { tradie_id: t.id });
      await push.notify(job.customer_id, Object.assign(COPY.close_by(t.first_name, job), { url: "/app/", tag: "job-" + jobId }));
    }
  }
  // A fix arrived, so whatever gap we were nudging about is over.
  if (job.tracking_lost_at) await db.q("update jobs set tracking_lost_at = null where id = $1", [jobId]);
  return { ok: true, status, away_m: away, eta_min: eta, at_door: away != null && away <= T.arrivedMetres,
    next_ping_sec: nextPing, min_move_m: T.minMoveMetres };
}

// Nothing left to follow: drop the row rather than let a last known position linger.
async function stopTracking(jobId, runner = db) {
  await runner.q("delete from job_tracking where job_id = $1", [jobId]);
}

/*
  An offer. The price always comes from the tradie's fee card (api/_lib/fees.js), never from the app, and the
  card's price and share are copied onto the offer so a later card change can't move it.

  Arrival is a BAND the tradie picks (`tier`: fast | hour | hrs3 | later), not a minute figure they type. The
  band sets the price and the promise: `eta_min` becomes the END of the band, so `arrive_by` is the latest they
  said they would be there and the lateness forfeit is measured from that. The last band ("later today") ends at
  closing time, so it is capped to whatever is left of the day.

  A job the customer scheduled for a window is priced at the later-today rate and is due by the end of the window.
  `eta_min` in the body is still accepted so an old app build keeps working; it is priced the old way.
*/
async function sendOffer(user, jobId, b) {
  const C = R.C();
  const t = await activeTradie(user);
  const pre = await db.one("select * from jobs where id = $1", [jobId]);
  if (!pre) fail(404, "not_found", "That job has gone.");
  const card = await F.cardFor(t.id, pre.trade);
  let eta, tier;
  if (pre.window_end) {
    eta = Math.max(1, Math.round((new Date(pre.window_end).getTime() - Date.now()) / 60000));
    tier = R.laterTier(card);
  } else if (b.tier) {
    tier = R.tierByKey(String(b.tier), card);
    if (!tier) fail(400, "bad_band", "Choose how soon you can be there.");
    const toClose = R.minutesToClose();
    const left = Number.isFinite(toClose) ? Math.floor(toClose) : tier.maxMin;
    // A band is only offerable if it could still start before closing time.
    if (left <= tier.fromMin) fail(400, "after_hours", `${tier.label} runs past closing time (${C.hours.label.replace(", every day", "")}). Choose a sooner one.`);
    eta = Math.min(tier.maxMin, left);
  } else {
    eta = parseInt(b.eta_min, 10);
    tier = R.tierFor(eta, card);
    if (!eta || eta < 5 || !tier) fail(400, "bad_eta", "Choose an arrival time for today.");
    if (eta > R.minutesToClose()) fail(400, "after_hours", `That's after we close (${C.hours.label.replace(", every day", "")}). Choose an earlier time.`);
  }
  const busy = await db.one("select 1 from jobs where tradie_id = $1 and status = any($2::text[])", [t.id, J.ACTIVE]);
  if (busy) fail(409, "busy", "Finish your current job first.");
  const out = await db.tx(async (x) => {
    const job = await x.one("select * from jobs where id = $1 for update", [jobId]);
    if (!job || job.status !== "offers") return { err: "job_closed" };
    const d = await x.one("select * from dispatches where job_id = $1 and tradie_id = $2", [jobId, t.id]);
    if (!d) return { err: "not_offered" };
    if (new Date(d.expires_at) < new Date()) return { err: "expired" };
    const n = await x.one("select count(*)::int as n from offers where job_id = $1 and status = 'sent'", [jobId]);
    if (n.n >= C.rules.maxOffers) return { err: "job_full" };
    const o = await x.one(`insert into offers (job_id, tradie_id, eta_min, call_out, licence_number, platform_pct, fee_card_id, tier) values ($1,$2,$3,$4,$5,$6,$7,$8)
      on conflict (job_id, tradie_id) do update set status = 'sent', eta_min = excluded.eta_min, call_out = excluded.call_out,
        platform_pct = excluded.platform_pct, fee_card_id = excluded.fee_card_id, tier = excluded.tier, created_at = now()
      where offers.status in ('withdrawn') returning *`, [jobId, t.id, eta, tier.price, t.licence_number, card.platform_pct, card.id, tier.key]);
    if (!o) return { err: "already_sent" };
    await x.q("update dispatches set response = 'offered' where job_id = $1 and tradie_id = $2", [jobId, t.id]);
    await event(x, jobId, "offer", "tradie", { eta_min: eta, call_out: tier.price, tier: tier.key, fee_card: card.id || "default" }, { tradie_id: t.id });
    return { job, offer: o };
  });
  const why = { job_closed: "This job has closed.", not_offered: "This job wasn't sent to you.", expired: "Time's up for this job.", job_full: "The customer already has enough offers.", already_sent: "You've already sent an offer." };
  if (out.err) fail(409, out.err, why[out.err]);
  const body = pre.window_end ? `${t.first_name} can come in your chosen window.`
    : `${t.first_name} can be there ${String(tier.label).toLowerCase()}.`;
  await push.notify(out.job.customer_id, { title: "New offer", body, url: "/app/", tag: "job-" + jobId });
  return { ok: true, offer: { job_id: jobId, tier: tier.key, band: tier.band || tier.label, eta_min: eta,
    call_out: tier.price, you_get: R.split(tier.price, card.platform_pct).amount } };
}

async function pass(user, jobId) {
  const t = await mine(user);
  await db.q("update dispatches set response = 'passed' where job_id = $1 and tradie_id = $2 and response is null", [jobId, t.id]);
  return { ok: true };
}

async function withdraw(user, jobId) {
  const t = await mine(user);
  const o = await db.one("update offers set status = 'withdrawn' where job_id = $1 and tradie_id = $2 and status = 'sent' returning *", [jobId, t.id]);
  if (o) await event(db, jobId, "offer_withdrawn", "tradie", null, { tradie_id: t.id });
  return { ok: true };
}

// ---------------------------------------------------------------- the job
async function myJob(t, jobId) {
  const job = await db.one("select * from jobs where id = $1", [jobId]);
  if (!job || job.tradie_id !== t.id) fail(404, "not_found", "That job isn't yours.");
  return job;
}

const NEXT = { booked: ["on_way"], on_way: ["close_by", "arrived"], close_by: ["arrived"], arrived: ["completed"] };
const COPY = {
  on_way: (n, j) => ({ title: `${n} is on the way`, body: "Arriving by " + new Date(j.arrive_by).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: "Australia/Sydney" }) + "." }),
  close_by: (n) => ({ title: `${n} is close by`, body: "Make sure they can get in." }),
  arrived: (n) => ({ title: `${n} has arrived`, body: "They're at the door." }),
  completed: () => ({ title: "Is the job done?", body: "Confirm to release payment, or tell us if something's wrong." }),
};

async function setStatus(user, jobId, status, b) {
  const C = R.C();
  const t = await mine(user);
  const job = await myJob(t, jobId);
  if (!(NEXT[job.status] || []).includes(status)) fail(409, "bad_step", "That step doesn't apply right now.");
  const updated = await db.tx(async (x) => {
    let extra = "";
    const args = [jobId, status, job.status];
    if (status === "on_way") extra = ", on_way_at = now()";
    if (status === "close_by") extra = ", close_by_at = now()";
    if (status === "arrived") {
      extra = `, arrived_at = now(), late = now() > arrive_by + make_interval(mins => ${Number(C.rules.lateGraceMin)})`;
      // The one position worth keeping: where they were when they tapped the button that takes the customer's
      // money. If the customer later says nobody came, this is the answer. Recorded only if their phone offers
      // it, because a tradie who has refused location can still work.
      const at = b && G.ok({ lat: Number(b.lat), lng: Number(b.lng) }) ? { lat: Number(b.lat), lng: Number(b.lng) } : null;
      if (at) {
        const acc = Number.isFinite(Number(b.accuracy)) ? Math.round(Number(b.accuracy)) : null;
        extra += `, arrived_lat = $${args.length + 1}, arrived_lng = $${args.length + 2}, arrived_accuracy_m = $${args.length + 3}`;
        args.push(at.lat, at.lng, acc);
      }
    }
    if (status === "completed") extra = ", completed_at = now()";
    const j = await x.one(`update jobs set status = $2${extra} where id = $1 and status = $3 returning *`, args);
    if (!j) return null;
    // Take the call-out only once this request has won the status change, inside the same transaction. If the capture fails
    // the status change rolls back; a customer cancelling at the same moment waits here and then sees the job has moved on.
    if (status === "arrived") await M.captureCallOut(jobId);
    if (status === "arrived" && j.late) await x.q("update tradies set late_count = late_count + 1 where id = $1", [t.id]);
    if (status === "completed") {
      await M.createPayouts(x, j);
      await x.q("update tradies set jobs_done = jobs_done + 1 where id = $1", [t.id]);
    }
    // They're there: stop holding a position we no longer need. (Reads are guarded by status as well, so a
    // row that somehow survives is never shown — but not keeping it is the point.)
    if (status === "arrived") await stopTracking(jobId, x);
    await event(x, jobId, status, "tradie", status === "arrived" ? { late: j.late } : null, { tradie_id: t.id });
    return j;
  });
  if (!updated) fail(409, "bad_step", "That step doesn't apply right now.");
  await push.notify(updated.customer_id, Object.assign(COPY[status](t.first_name, updated), { url: "/app/", tag: "job-" + jobId }));
  return feed(user);
}

/*
  Arrived but can't get in. The call-out becomes payable without the customer letting anyone in, so it needs
  evidence that holds up if the customer later says nobody came:

    1st tap  must carry a GPS fix within contact.noAccessMaxMetres of the address, and a photo of the door or
             entrance already uploaded (noAccessPhoto). We keep the fix and the photo against the job, text the
             customer from the relay number ("Sam is at your door...") and push them.
    wait     cancellation.noAccessWaitMin minutes.
    2nd tap  only if the tradie has tried to reach the customer through the app at least
             contact.noAccessMinAttempts times since the first tap (a message or a call; both are logged by
             api/_lib/relay.js). Then the job completes as a call-out and ops are alerted.

  The customer can still report a problem afterwards, which holds the payout while ops look at the evidence.
*/
async function noAccess(user, jobId, b = {}) {
  const C = R.C(), K = C.contact || {};
  const t = await mine(user);
  const job = await myJob(t, jobId);
  if (job.status !== "arrived") fail(409, "bad_step", "Tap \"I've arrived\" first.");
  const wait = C.cancellation.noAccessWaitMin;
  if (!job.no_access_at) {
    const here = { lat: Number(b.lat), lng: Number(b.lng) };
    if (!G.ok(here)) fail(400, "need_location", "Turn on location so we can confirm you're at the address. If you can't, call us.");
    const dest = await G.jobPoint(job);
    const away = G.metresBetween(here, dest);
    const max = K.noAccessMaxMetres || 200;
    if (away != null && away > max) fail(409, "too_far", `Your phone puts you about ${Math.round(away / 10) * 10} m from the address. Get to the door first.`);
    const photo = await noAccessPhotoOnFile(jobId);
    if (!photo) fail(400, "need_photo", "Take a photo of the door or entrance first.");
    const acc = Number.isFinite(Number(b.accuracy)) ? Math.round(Number(b.accuracy)) : null;
    await db.q(`update jobs set no_access_at = now(), no_access_lat = $2, no_access_lng = $3, no_access_accuracy_m = $4,
      no_access_away_m = $5, no_access_photo = $6 where id = $1`, [jobId, here.lat, here.lng, acc, away, photo]);
    await event(db, jobId, "no_access", "tradie", { away_m: away, photo: true }, { tradie_id: t.id, alert: true });
    await push.notify(job.customer_id, { title: `${t.first_name} can't get in`, body: `They're at the door. Let them in, or reply within ${wait} minutes.`, url: "/app/#chat", tag: "job-" + jobId });
    try {
      await relay.deliver(job, "tradie", `I'm at the door and can't get in. Please let me in, or reply here. After ${wait} minutes the call-out is payable.`, "app");
      await db.q("update jobs set no_access_texted_at = now() where id = $1", [jobId]);
    } catch (e) { console.error("no-access text", jobId, e.message); }
    return Object.assign(await feed(user), { wait_min: wait });
  }
  const left = Math.ceil(wait - (Date.now() - new Date(job.no_access_at).getTime()) / 60000);
  if (left > 0) fail(409, "wait", `Wait ${left} more minute${left === 1 ? "" : "s"}, and call or message the customer through the app.`);
  // Counted from after our own "I'm at the door" text went out, so that text isn't mistaken for a try.
  const tries = await relay.attemptsSince(jobId, job.no_access_texted_at || job.no_access_at);
  if (tries < (K.noAccessMinAttempts || 1)) fail(409, "contact_first", "Call or message the customer through the app first, so there's a record you tried.");
  // The call-out is payable, and the customer has paid for a visit that fixed nothing. A credit towards one
  // return visit is the only thing that makes that bearable, and it comes out of our share, not the tradie's.
  const credit = Number((C.reattempt || {}).credit || 0);
  await db.tx(async (x) => {
    const j = await x.one(`update jobs set status = 'completed', completed_at = now(), reattempt_credit = $2
      where id = $1 and status = 'arrived' returning *`, [jobId, credit || null]);
    if (j) { await M.createPayouts(x, j); await event(x, jobId, "no_access_complete", "tradie", { contact_attempts: tries, credit }, { tradie_id: t.id, alert: true }); }
  });
  if (credit) {
    await push.notify(job.customer_id, { title: "We couldn't get in",
      body: `The call-out still applies, but here's $${credit} off a return visit in the next ${C.reattempt.days} days.`,
      url: "/app/", tag: "job-" + jobId });
  }
  return feed(user);
}

/*
  What the tradie and customer agreed for the repair itself.

  WizzRepairs does not touch this money (31 Oct decision: repair work is paid directly). We record it anyway,
  because without a record a disagreement is one person's word against another's, and we are the ones who put
  them in a room together. Saved while the tradie is on site or just after, and shown to the customer.
*/
async function recordRepair(user, jobId, b = {}) {
  const t = await mine(user);
  const job = await myJob(t, jobId);
  if (!["arrived", "completed", "confirmed", "disputed"].includes(job.status)) fail(409, "bad_step", "Record this once you're on site.");
  const raw = String(b.agreed ?? "").replace(/[$,\s]/g, "");
  const agreed = raw === "" ? null : Number(raw);
  if (agreed !== null && (!Number.isFinite(agreed) || agreed < 0 || agreed > 50000)) fail(400, "bad_amount", "Enter the agreed price, or leave it blank if there's no repair work.");
  const note = text(b.note, 300) || null;
  if (agreed === null && !note) fail(400, "nothing_to_save", "Add the agreed price or a note.");
  const j = await db.one(`update jobs set repair_agreed = $2, repair_note = $3, repair_at = now() where id = $1 returning *`,
    [jobId, agreed === null ? null : R.round2(agreed), note]);
  await event(db, jobId, "repair_recorded", "tradie", { agreed: j.repair_agreed === null ? null : Number(j.repair_agreed), note }, { tradie_id: t.id });
  await push.notify(job.customer_id, { title: agreed === null ? `${t.first_name} added a note about the repair` : `${t.first_name} recorded $${R.round2(agreed)} for the repair`,
    body: "WizzRepairs doesn't charge this \u2014 you pay your tradie directly. Check it in the app if it doesn't look right.",
    url: "/app/", tag: "job-" + jobId });
  return { ok: true, repair: { agreed: j.repair_agreed === null ? null : Number(j.repair_agreed), note: j.repair_note } };
}

// The door photo: one private file per job, uploaded straight from the tradie's phone.
const PHOTO_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/webp": "webp" };
async function noAccessPhotoUrl(user, jobId, b) {
  const t = await mine(user);
  const job = await myJob(t, jobId);
  if (job.status !== "arrived") fail(409, "bad_step", "Tap \"I've arrived\" first.");
  const ext = PHOTO_TYPES[b.type];
  if (!ext) fail(400, "bad_type", "Use a photo (JPG, PNG or HEIC).");
  if (!(b.size > 0 && b.size <= 10 * 1024 * 1024)) fail(400, "too_big", "Photos must be under 10 MB.");
  const docs = require("./docs");
  const old = (await docs.list("jobs/" + jobId)).filter((o) => o.id && o.name.startsWith("no-access."));
  if (old.length) await docs.remove(old.map((o) => o.id));
  const path = `jobs/${jobId}/no-access.${ext}`;
  return { url: await docs.signedWrite(path, b.type, 10 * 1024 * 1024), path, method: "PUT" };
}
async function noAccessPhotoOnFile(jobId) {
  const docs = require("./docs");
  try {
    const f = (await docs.list("jobs/" + jobId)).find((o) => o.id && o.name.startsWith("no-access."));
    return f ? (f.id.startsWith("jobs/") ? f.id : `jobs/${jobId}/${f.name}`) : null;
  } catch (e) { console.error("photo check", jobId, e.message); return null; }
}

async function handBack(user, jobId) {
  const t = await mine(user);
  const job = await myJob(t, jobId);
  if (!["booked", "on_way", "close_by"].includes(job.status)) fail(409, "bad_step", "Call us if you can't finish this job.");
  await M.releaseHold(jobId);
  const j = await db.tx(async (x) => {
    const j2 = await x.one(`update jobs set status = 'offers', tradie_id = null, offer_id = null, call_out = null, eta_min = null, arrive_by = null,
      booked_at = null, on_way_at = null, close_by_at = null, offers_open_at = now(), handed_back_by = array_append(handed_back_by, $2)
      where id = $1 returning *`, [jobId, t.id]);
    await x.q("update offers set status = 'handed_back' where job_id = $1 and tradie_id = $2", [jobId, t.id]);
    // Other offers come back so the customer can choose again (if those tradies are still free).
    await x.q(`update offers o set status = 'sent', created_at = now() where o.job_id = $1 and o.status = 'not_chosen'
      and not exists (select 1 from jobs b where b.tradie_id = o.tradie_id and b.status = any($2::text[]))`, [jobId, J.ACTIVE]);
    await event(x, jobId, "handed_back", "tradie", null, { tradie_id: t.id, alert: true });
    await stopTracking(jobId, x);   // not their job any more, so not their location to hold
    return j2;
  });
  await J.dispatch(j);
  await push.notify(job.customer_id, { title: `${t.first_name} can't make it`, body: "You haven't been charged. Choose another tradie or wait for more offers.", url: "/app/", tag: "job-" + jobId });
  return feed(user);
}

// Messages and calls with the customer, through our relay (numbers stay private).
async function messages(user, jobId) { return relay.list(await myJob(await mine(user), jobId)); }
async function sendMessage(user, jobId, b) { const job = await myJob(await mine(user), jobId); await relay.deliver(job, "tradie", b.body, "app"); return relay.list(job); }
async function call(user, jobId) { return relay.call(await myJob(await mine(user), jobId), "tradie"); }

async function rateCustomer(user, jobId, b) {
  const t = await mine(user);
  const job = await myJob(t, jobId);
  const stars = Math.max(1, Math.min(5, parseInt(b.rating, 10) || 5));
  await db.q("update jobs set customer_rating = $2 where id = $1", [job.id, stars]);
  return { ok: true };
}

async function earnings(user) {
  const t = await mine(user);
  const rows = await db.q(`select p.*, j.issue, j.address, j.postcode, j.trade, j.completed_at, j.status as job_status from payouts p
    join jobs j on j.id = p.job_id where p.tradie_id = $1 order by p.created_at desc limit 100`, [t.id]);
  const sum = await db.one(`select
      coalesce(sum(amount) filter (where status in ('pending','held')), 0) as pending,
      coalesce(sum(amount) filter (where status = 'released' and released_at > now() - interval '7 days'), 0) as week,
      coalesce(sum(amount) filter (where status = 'released' and date_trunc('month', released_at at time zone 'Australia/Sydney') = date_trunc('month', now() at time zone 'Australia/Sydney')), 0) as month,
      coalesce(sum(amount) filter (where status = 'released'), 0) as all_time,
      coalesce(sum(platform_fee) filter (where status = 'released'), 0) as fees
    from payouts where tradie_id = $1`, [t.id]);
  return {
    totals: { pending: num(sum.pending), week: num(sum.week), month: num(sum.month), all_time: num(sum.all_time), fees: num(sum.fees) },
    payouts: rows.map((p) => ({ id: p.id, job_id: p.job_id, kind: p.kind, issue: p.issue, suburb: J.suburb(p.address, p.postcode), gross: num(p.gross),
      platform_fee: num(p.platform_fee), amount: num(p.amount), status: p.status, release_after: J.ms(p.release_after), released_at: J.ms(p.released_at),
      note: p.note, job_status: p.job_status, created_at: J.ms(p.created_at) })),
    payouts_enabled: t.payouts_enabled, saas_free_until: t.saas_free_until,
  };
}

async function history(user) {
  const t = await mine(user);
  const rows = await db.q("select * from jobs where tradie_id = $1 order by booked_at desc nulls last limit 50", [t.id]);
  return { jobs: await Promise.all(rows.map((j) => J.tradieJobView(j, t.id))) };
}

module.exports = { recordRepair, apply, update, me, stripeOnboard, stripeStatus, stripeDashboard, syncStripeAccount, setOnline, feed, sendOffer, pass, withdraw,
  setStatus, track, stopTracking, noAccess, noAccessPhotoUrl, handBack, rateCustomer, messages, sendMessage, call, earnings, history, saveDraft,
  snooze, offline, expiredPapers };
