/*
  InaSec API (one Vercel function, so we stay inside the Hobby plan's function limit).
  vercel.json rewrites /api/v1/<anything> here. Every route returns JSON.

  Customer:  POST /jobs, GET /jobs/current, GET /jobs/:id, POST /jobs/:id/book, POST /jobs/:id/booked,
             POST /jobs/:id/cancel, POST /jobs/:id/confirm, POST /jobs/:id/problem
  Tradie:    GET /tradie/me, POST /tradie/apply, PUT /tradie/draft (part-finished application), PATCH /tradie/me, POST /tradie/online, GET /tradie/feed,
             POST /tradie/offers/:jobId, POST /tradie/offers/:jobId/pass, POST /tradie/offers/:jobId/withdraw,
             POST /tradie/jobs/:id/status, /track (live position while driving), /no-access, /hand-back, /rate-customer,
             GET /tradie/earnings, GET /tradie/history, POST /tradie/payouts/setup, GET /tradie/payouts/status, POST /tradie/payouts/dashboard
  Sign in:   POST /auth/start { phone }, POST /auth/verify { phone, code } -> { token, user }
  Contact:   GET|POST /jobs/:id/messages, POST /jobs/:id/call, and the same under /tradie/jobs/:id (numbers never shared)
  Webhooks:  POST /sms/inbound, /voice/bridge, /voice/inbound   (?key=RELAY_WEBHOOK_KEY; from ClickSend or Twilio)
             POST /tradie/close-account { confirm: true }
  Native app: GET /app-config, POST /push/device { token, platform }, POST /push/device/remove { token }   (mobile/)
  Anyone:    GET /public-config, POST /waitlist, POST /push/subscribe (signed in)
  Ops sheet: GET /ops/export?since=, POST /ops/tick, POST /ops/action   (Authorization: Bearer OPS_SHARED_SECRET)
  Ops console (signed in with role 'ops', or the shared secret):
             GET /ops/overview, /ops/tradies?status=, /ops/jobs?status=, /ops/payouts?status=, /ops/fee-cards, /ops/travel?days=,
             GET|POST /ops/territories, POST /ops/territories/:id { status }, GET /ops/territories/gaps,
             GET|POST /ops/promo-codes, POST /ops/promo-codes/:code/void, POST /ops/action (same actions as the sheet)
  Growth:    GET /tradie/referrals, GET /tradie/reviews, POST /tradie/reviews/:jobId/reply, GET /tradie/territories
  Pricing:   GET /quote?trade=&at=<ms>   (what a call-out costs before any offer arrives)
  Front ends on another origin (the Base44 web app) are allowed by CORS_ORIGINS (comma separated). Bearer tokens only, no cookies.
*/
const { send, readJson, fail, HttpError, timingSafeEqual, cors } = require("./_lib/http");
const { currentUser, startSignIn, verifySignIn } = require("./_lib/auth");
const sms = require("./_lib/sms");
const customer = require("./_lib/customer");
const tradie = require("./_lib/tradie");
const ops = require("./_lib/ops");
const db = require("./_lib/db");
const relay = require("./_lib/relay");
const push = require("./_lib/push");
const growth = require("./_lib/growth");
const dev = require("./_lib/devtools");
const R = require("./_lib/rules");

const JOB = "(WR-[A-Z0-9]{5})", ID = "([0-9a-f-]{36})";

function opsOnly(req) {
  const got = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const secret = process.env.OPS_SHARED_SECRET || "";
  if (secret.length < 32 || !timingSafeEqual(got, secret)) fail(401, "not_allowed");
}
// The ops console: a person signed in with their mobile whose users.role is 'ops', or the sheet's shared secret.
// Returns who is acting, for the audit trail.
async function opsPerson(req) {
  const got = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const secret = process.env.OPS_SHARED_SECRET || "";
  if (secret.length >= 32 && timingSafeEqual(got, secret)) return "ops-sheet";
  const u = await currentUser(req);
  if (u.role !== "ops") fail(403, "not_ops", "This needs an InaSec ops account.");
  return u.first_name ? `${u.first_name} (${u.phone})` : u.phone;
}
const trade = (v) => (v ? String(v).toLowerCase() : null);
// Where Stripe sends people back to. Comes from configuration only, never from request headers.
function origin() {
  let u;
  try { u = new URL(process.env.APP_URL || ""); } catch (_) { fail(500, "config", "APP_URL is not set."); }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) fail(500, "config", "APP_URL must start with https://");
  return u.origin;
}

const routes = [
  ["GET", "public-config", async () => ({
    dev_console: dev.enabled(),
    stripe_test: dev.enabled() ? /^sk_test_/.test(process.env.STRIPE_SECRET_KEY || "") : undefined,
    stripe_pk: process.env.STRIPE_PUBLISHABLE_KEY || null,
    sign_in: (process.env.AUTH_SECRET || "").length >= 32,
    vapid_public_key: process.env.VAPID_PUBLIC_KEY || null,
  })],
  // What the native tradie app needs from config.js. Served, not bundled, so prices and rules can change without an app release.
  ["GET", "app-config", async () => {
    const C = R.C();
    return { brand: C.brand, domain: C.domain, support_phone: C.supportPhone, tradie_email: "tradies@" + C.domain,
      zone: C.launchZone, postcodes: C.zoneAreas.map((a) => ({ postcode: a.pc, name: a.name })),
      trades: C.trades.map((t) => ({ id: t.id, label: t.label, callout: t.callout })), bands: C.timeBands,
      hours: C.hours.label, exclusive_territories: !!C.territories.exclusive, booking_page: C.bookingPageUrl || null,
      free_months: C.fees.tradieFreeMonths, monthly_fee: C.fees.tradieSaas,
      rules: { offer_window_sec: C.rules.offerWindowSec, late_grace_min: C.rules.lateGraceMin, max_offers: C.rules.maxOffers,
        auto_release_hours: C.rules.autoReleaseHours, payout_days: C.rules.payoutDays, no_access_wait_min: C.cancellation.noAccessWaitMin, max_message: C.contact.maxMessage },
      tracking: { ping_seconds: C.tracking.pingSeconds, min_move_metres: C.tracking.minMoveMetres, max_accuracy_metres: C.tracking.maxAccuracyMetres },
      min_app_version: process.env.MIN_APP_VERSION || null };   // older apps are asked to update
  }],
  ["GET", "health", async () => {
    const out = { db: "missing", tables: 0, sign_in: (process.env.AUTH_SECRET || "").length >= 32, sms: sms.configured(), payments: !!process.env.STRIPE_SECRET_KEY,
      webhooks: !!process.env.STRIPE_WEBHOOK_SECRET, push: !!process.env.VAPID_PUBLIC_KEY,
      sms_relay: !!process.env.SMS_RELAY_NUMBER, calls: relay.voiceConfigured(), ops_sheet: (process.env.OPS_SHARED_SECRET || "").length >= 32 };
    if (!db.dbUrl()) return out;
    try {
      await db.ensureSchema();
      const r = await db.one("select count(*)::int as n from information_schema.tables where table_schema = 'public'");
      out.db = "ok"; out.tables = r.n;
    } catch (e) { out.db = "error: " + e.message.slice(0, 120); }
    return out;
  }],
  ["GET", "quote", async (req) => {
    const q = qs(req), t = String(q.get("trade") || ""), at = Number(q.get("at")) || Date.now();
    const p = R.quote(t, at);
    if (!p) fail(400, "bad_trade", "Choose a trade.");
    return { trade: t, band: p.band, band_label: p.label, multiplier: p.multiplier, call_out: p.price,
      booking_fee: R.C().fees.booking, total: R.total(p.price), bands: R.C().timeBands };
  }],
  ["POST", "auth/start", async (req, b) => startSignIn(req, b)],
  ["POST", "auth/verify", async (req, b) => verifySignIn(req, b)],
  ["POST", "waitlist", async (req, b) => customer.waitlist(b)],
  ["POST", "push/subscribe", async (req, b) => {
    const u = await currentUser(req);
    const s = b.subscription || {};
    if (!s.endpoint || !s.keys || !/^https:\/\//.test(s.endpoint)) fail(400, "bad_subscription");
    await db.q(`insert into push_subscriptions (endpoint, user_id, keys) values ($1, $2, $3)
      on conflict (endpoint) do update set user_id = excluded.user_id, keys = excluded.keys`, [s.endpoint, u.id, JSON.stringify(s.keys)]);
    return { ok: true };
  }],
  ["POST", "push/device", async (req, b) => push.addDevice(await currentUser(req), b)],
  ["POST", "push/device/remove", async (req, b) => push.removeDevice(await currentUser(req), b)],

  // customer
  ["POST", "jobs", async (req, b) => customer.createJob(await currentUser(req), b)],
  ["GET", "jobs/current", async (req) => ({ job: await customer.currentJob(await currentUser(req)) })],
  ["GET", `jobs/${JOB}`, async (req, b, m) => customer.getJob(await currentUser(req), m[1])],
  ["POST", `jobs/${JOB}/book`, async (req, b, m) => customer.book(await currentUser(req), m[1], b.offer_id)],
  ["POST", `jobs/${JOB}/booked`, async (req, b, m) => customer.confirmBooking(await currentUser(req), m[1], b.payment_intent)],
  ["POST", `jobs/${JOB}/cancel`, async (req, b, m) => customer.cancel(await currentUser(req), m[1])],
  ["GET", `jobs/${JOB}/messages`, async (req, b, m) => customer.messages(await currentUser(req), m[1])],
  ["POST", `jobs/${JOB}/messages`, async (req, b, m) => customer.sendMessage(await currentUser(req), m[1], b)],
  ["POST", `jobs/${JOB}/call`, async (req, b, m) => customer.call(await currentUser(req), m[1])],
  ["POST", `jobs/${JOB}/confirm`, async (req, b, m) => customer.confirm(await currentUser(req), m[1], b)],
  ["POST", `jobs/${JOB}/problem`, async (req, b, m) => customer.problem(await currentUser(req), m[1], b)],

  // tradie
  ["GET", "tradie/me", async (req) => tradie.me(await currentUser(req))],
  ["POST", "tradie/apply", async (req, b) => tradie.apply(await currentUser(req), b)],
  ["PUT", "tradie/draft", async (req, b) => tradie.saveDraft(await currentUser(req), b)],
  ["PATCH", "tradie/me", async (req, b) => tradie.update(await currentUser(req), b)],
  ["POST", "tradie/online", async (req, b) => tradie.setOnline(await currentUser(req), !!b.online)],
  ["GET", "tradie/feed", async (req) => tradie.feed(await currentUser(req))],
  ["POST", `tradie/offers/${JOB}`, async (req, b, m) => tradie.sendOffer(await currentUser(req), m[1], b)],
  ["POST", `tradie/offers/${JOB}/pass`, async (req, b, m) => tradie.pass(await currentUser(req), m[1])],
  ["POST", `tradie/offers/${JOB}/withdraw`, async (req, b, m) => tradie.withdraw(await currentUser(req), m[1])],
  ["POST", `tradie/jobs/${JOB}/status`, async (req, b, m) => tradie.setStatus(await currentUser(req), m[1], b.status, b)],
  ["POST", `tradie/jobs/${JOB}/track`, async (req, b, m) => tradie.track(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/no-access`, async (req, b, m) => tradie.noAccess(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/no-access/photo`, async (req, b, m) => tradie.noAccessPhotoUrl(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/hand-back`, async (req, b, m) => tradie.handBack(await currentUser(req), m[1])],
  ["GET", `tradie/jobs/${JOB}/messages`, async (req, b, m) => tradie.messages(await currentUser(req), m[1])],
  ["POST", `tradie/jobs/${JOB}/messages`, async (req, b, m) => tradie.sendMessage(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/call`, async (req, b, m) => tradie.call(await currentUser(req), m[1])],
  ["POST", `tradie/jobs/${JOB}/rate-customer`, async (req, b, m) => tradie.rateCustomer(await currentUser(req), m[1], b)],
  ["POST", "tradie/close-account", async (req, b) => tradie.closeAccount(await currentUser(req), b)],
  ["GET", "tradie/earnings", async (req) => tradie.earnings(await currentUser(req))],
  ["GET", "tradie/history", async (req) => tradie.history(await currentUser(req))],
  ["GET", "tradie/referrals", async (req) => growth.myReferrals(await tradie.mine(await currentUser(req)))],
  ["GET", "tradie/reviews", async (req) => growth.myReviews(await tradie.mine(await currentUser(req)))],
  ["POST", `tradie/reviews/${JOB}/reply`, async (req, b, m) => growth.replyToReview(await tradie.mine(await currentUser(req)), m[1], b)],
  ["GET", "tradie/territories", async (req) => {
    const t = await tradie.mine(await currentUser(req));
    const list = await growth.listTerritories({ tradie_id: t.id });
    return { territories: list, monthly: list.filter((z) => z.status === "active").reduce((a, z) => a + z.monthly_fee, 0),
      exclusive: !!R.C().territories.exclusive, fee_per_month: R.C().territories.feePerMonth };
  }],
  ["POST", "tradie/payouts/setup", async (req, b) => tradie.stripeOnboard(await currentUser(req), origin(), b.return_to)],
  ["GET", "tradie/payouts/status", async (req) => tradie.stripeStatus(await currentUser(req))],
  ["POST", "tradie/payouts/dashboard", async (req) => tradie.stripeDashboard(await currentUser(req))],

  // relay webhooks (SMS and voice provider). Authenticated by ?key=RELAY_WEBHOOK_KEY.
  ["POST", "sms/inbound", async (req, b) => relay.inbound(req, b)],
  ["POST", "voice/bridge", async (req) => relay.bridge(req)],
  ["GET", "voice/bridge", async (req) => relay.bridge(req)],
  ["POST", "voice/inbound", async (req, b) => relay.voiceInbound(req, b)],

  // ops sheet
  ["GET", "ops/export", async (req) => { opsOnly(req); const t = await ops.tick(); return Object.assign(await ops.exportSince(qs(req).get("since")), { tick: t }); }],
  ["POST", "ops/tick", async (req) => { opsOnly(req); return ops.tick(); }],
  ["POST", "ops/action", async (req, b) => { const who = await opsPerson(req); return ops.action(b, who === "ops-sheet" ? b.by : who); }],

  // test console (/console/ on a preview deployment). 404 unless DEV_CONSOLE=1, and never in production.
  ["POST", "dev/sign-in", async (req, b) => dev.signIn(b)],
  ["POST", "dev/seed-tradie", async (req, b) => dev.seedTradie(b)],
  ["POST", "dev/time-travel", async (req, b) => dev.timeTravel(b)],
  ["GET", `dev/events/${JOB}`, async (req, b, m) => dev.events(m[1])],
  ["POST", "dev/reset-area", async (req, b) => dev.resetArea(b)],
  ["POST", "dev/pay-hold", async (req, b) => dev.payHold(b)],
  ["POST", "dev/tick", async () => { if (!dev.enabled()) fail(404, "not_found", "No such endpoint."); return ops.tick(); }],

  // ops console (signed-in ops people)
  ["GET", "ops/overview", async (req) => { await opsPerson(req); return growth.overview(); }],
  ["GET", "ops/tradies", async (req) => { await opsPerson(req); return { tradies: await growth.tradies(qs(req).get("status")) }; }],
  ["GET", "ops/jobs", async (req) => { await opsPerson(req); return { jobs: await growth.jobs(qs(req).get("status"), Number(qs(req).get("limit")) || 100) }; }],
  ["GET", "ops/payouts", async (req) => { await opsPerson(req); return { payouts: await growth.payouts(qs(req).get("status")) }; }],
  ["GET", "ops/fee-cards", async (req) => { await opsPerson(req); return { fee_cards: await growth.feeCards() }; }],
  ["GET", "ops/travel", async (req) => { await opsPerson(req); return growth.travelStats(Math.min(365, Number(qs(req).get("days")) || 30)); }],
  ["GET", "ops/territories", async (req) => { await opsPerson(req); const q = qs(req);
    return { territories: await growth.listTerritories({ tradie_id: q.get("tradie_id"), postcode: q.get("postcode"), trade: trade(q.get("trade")) }) }; }],
  ["GET", "ops/territories/gaps", async (req) => { await opsPerson(req); return { gaps: await growth.territoryGaps() }; }],
  ["POST", "ops/territories", async (req, b) => growth.assignTerritory(b, await opsPerson(req))],
  ["POST", "ops/territories/(TR-[A-Z0-9]{5})", async (req, b, m) => growth.setTerritoryStatus(m[1], b.status, await opsPerson(req))],
  ["GET", "ops/promo-codes", async (req) => { await opsPerson(req); return { codes: await growth.listPromos() }; }],
  ["POST", "ops/promo-codes", async (req, b) => growth.createPromo(b, await opsPerson(req))],
  ["POST", "ops/promo-codes/([A-Z0-9-]{4,30})/void", async (req, b, m) => growth.voidPromo(m[1], await opsPerson(req))],
];

function qs(req) { return new URL(req.url, "http://x").searchParams; }

function routeOf(req) {
  const u = new URL(req.url, "http://x");
  let p = u.pathname.replace(/^\/api\/v1\/?/, "").replace(/\/+$/, "");
  if (!p || p === "api/v1") p = u.searchParams.get("path") || u.searchParams.get("route") || ""; // Vercel rewrite passes :path* as ?path=
  return p.replace(/^\/+/, "");
}

// Browsers on another origin (the Base44 web app, the test console). Only origins listed in CORS_ORIGINS.

module.exports = async (req, res) => {
  const corsOk = cors(req, res);
  if (req.method === "OPTIONS") { res.statusCode = corsOk ? 204 : 403; return res.end(); }
  try {
    const path = routeOf(req);
    for (const [method, pattern, fn] of routes) {
      const m = path.match(new RegExp("^" + pattern + "$"));
      if (!m) continue;
      if (req.method !== method) continue;
      const body = method === "GET" ? {} : await readJson(req);
      const out = await fn(req, body, m);
      if (out && out.__xml) { res.statusCode = 200; res.setHeader("Content-Type", "text/xml; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); return res.end(out.__xml); }
      return send(res, 200, out);
    }
    return send(res, 404, { error: "not_found", message: "No such endpoint." });
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, Object.assign({ error: e.code, message: e.message }, e.data || {}));
    if (e && e.type && /^Stripe/.test(e.type)) { console.error("stripe", e.type, e.message); return send(res, 402, { error: "payment_error", message: e.message }); }
    console.error(e);
    return send(res, 500, { error: "server_error", message: "Something went wrong on our side. Try again." });
  }
};
module.exports.routes = routes;
