/*
  WizzRepairs API (one Vercel function, so we stay inside the Hobby plan's function limit).
  vercel.json rewrites /api/v1/<anything> here. Every route returns JSON.

  Customer:  POST /jobs, GET /jobs/current, GET /jobs/:id, POST /jobs/:id/book, POST /jobs/:id/booked,
             POST /jobs/:id/cancel, POST /jobs/:id/confirm, POST /jobs/:id/problem
  Tradie:    POST /tradie/jobs/:id/repair (what was agreed for the repair; a record, never a charge), GET /tradie/me, POST /tradie/apply, PUT /tradie/draft (part-finished application), PATCH /tradie/me, POST /tradie/online, GET /tradie/feed,
             POST /tradie/offers/:jobId, POST /tradie/offers/:jobId/pass, POST /tradie/offers/:jobId/withdraw,
             POST /tradie/jobs/:id/status, /track (live position while driving), /no-access, /hand-back, /rate-customer,
             GET /tradie/earnings, GET /tradie/history, POST /tradie/payouts/setup, GET /tradie/payouts/status, POST /tradie/payouts/dashboard
  Sign in:   POST /auth/start { phone }, POST /auth/verify { phone, code } -> { token, user }
  Contact:   GET|POST /jobs/:id/messages, POST /jobs/:id/call, and the same under /tradie/jobs/:id (numbers never shared)
  Webhooks:  POST /sms/inbound, /voice/bridge, /voice/inbound   (?key=RELAY_WEBHOOK_KEY; from ClickSend or Twilio)
  Anyone:    GET /public-config, POST /waitlist, POST /callbacks, POST /push/subscribe (signed in)
  Ops sheet: GET /ops/export?since=, POST /ops/tick, POST /ops/action   (Authorization: Bearer OPS_SHARED_SECRET)
*/
const { send, readJson, fail, HttpError, timingSafeEqual } = require("./_lib/http");
const { currentUser, startSignIn, verifySignIn } = require("./_lib/auth");
const sms = require("./_lib/sms");
const customer = require("./_lib/customer");
const tradie = require("./_lib/tradie");
const ops = require("./_lib/ops");
const db = require("./_lib/db");
const relay = require("./_lib/relay");

const JOB = "(WR-[A-Z0-9]{5})", ID = "([0-9a-f-]{36})";

function opsOnly(req) {
  const got = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const secret = process.env.OPS_SHARED_SECRET || "";
  if (secret.length < 32 || !timingSafeEqual(got, secret)) fail(401, "not_allowed");
}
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
    stripe_pk: process.env.STRIPE_PUBLISHABLE_KEY || null,
    sign_in: (process.env.AUTH_SECRET || "").length >= 32,
    vapid_public_key: process.env.VAPID_PUBLIC_KEY || null,
    // Whether we're visibly short of tradies right now, so the app can say so before someone waits 20 minutes
    // to find out. Never allowed to break this endpoint: no answer just means no banner.
    surge: await customer.surgeNow().catch(() => false),
  })],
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
  ["POST", "auth/start", async (req, b) => startSignIn(req, b)],
  ["POST", "auth/verify", async (req, b) => verifySignIn(req, b)],
  ["POST", "waitlist", async (req, b) => customer.waitlist(b)],
  ["POST", "callbacks", async (req, b) => customer.callback(b)],
  ["POST", "push/subscribe", async (req, b) => {
    const u = await currentUser(req);
    const s = b.subscription || {};
    if (!s.endpoint || !s.keys || !/^https:\/\//.test(s.endpoint)) fail(400, "bad_subscription");
    await db.q(`insert into push_subscriptions (endpoint, user_id, keys) values ($1, $2, $3)
      on conflict (endpoint) do update set user_id = excluded.user_id, keys = excluded.keys`, [s.endpoint, u.id, JSON.stringify(s.keys)]);
    return { ok: true };
  }],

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
  ["POST", `jobs/${JOB}/repair-dispute`, async (req, b, m) => customer.disputeRepair(await currentUser(req), m[1], b)],

  // tradie
  ["GET", "tradie/me", async (req) => tradie.me(await currentUser(req))],
  ["POST", "tradie/apply", async (req, b) => tradie.apply(await currentUser(req), b)],
  ["PUT", "tradie/draft", async (req, b) => tradie.saveDraft(await currentUser(req), b)],
  ["PATCH", "tradie/me", async (req, b) => tradie.update(await currentUser(req), b)],
  // Absolute, never a flip: a double tap or a retried request can't leave a tradie in the wrong state.
  ["POST", "tradie/online", async (req, b) => tradie.setOnline(await currentUser(req), !!b.online, { overnight: !!b.overnight })],
  ["POST", "tradie/snooze", async (req, b) => tradie.snooze(await currentUser(req), b.minutes)],
  /*
    Signing out takes them off shift. Sessions are tokens we don't hold, so there is nothing to revoke
    here -- but leaving someone online after they signed out is the one state that would have them
    getting job texts for a shift they think they ended.
  */
  ["POST", "tradie/signout", async (req) => { const u = await currentUser(req); const t = await tradie.me(u); if (t.tradie) await tradie.offline(t.tradie.id, "signout"); return { ok: true }; }],
  ["GET", "tradie/feed", async (req) => tradie.feed(await currentUser(req))],
  ["POST", `tradie/offers/${JOB}`, async (req, b, m) => tradie.sendOffer(await currentUser(req), m[1], b)],
  ["POST", `tradie/offers/${JOB}/pass`, async (req, b, m) => tradie.pass(await currentUser(req), m[1])],
  ["POST", `tradie/offers/${JOB}/withdraw`, async (req, b, m) => tradie.withdraw(await currentUser(req), m[1])],
  ["POST", `tradie/jobs/${JOB}/status`, async (req, b, m) => tradie.setStatus(await currentUser(req), m[1], b.status, b)],
  ["POST", `tradie/jobs/${JOB}/track`, async (req, b, m) => tradie.track(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/repair`, async (req, b, m) => tradie.recordRepair(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/no-access`, async (req, b, m) => tradie.noAccess(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/no-access/photo`, async (req, b, m) => tradie.noAccessPhotoUrl(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/hand-back`, async (req, b, m) => tradie.handBack(await currentUser(req), m[1])],
  ["GET", `tradie/jobs/${JOB}/messages`, async (req, b, m) => tradie.messages(await currentUser(req), m[1])],
  ["POST", `tradie/jobs/${JOB}/messages`, async (req, b, m) => tradie.sendMessage(await currentUser(req), m[1], b)],
  ["POST", `tradie/jobs/${JOB}/call`, async (req, b, m) => tradie.call(await currentUser(req), m[1])],
  ["POST", `tradie/jobs/${JOB}/rate-customer`, async (req, b, m) => tradie.rateCustomer(await currentUser(req), m[1], b)],
  ["GET", "tradie/earnings", async (req) => tradie.earnings(await currentUser(req))],
  ["GET", "tradie/history", async (req) => tradie.history(await currentUser(req))],
  ["POST", "tradie/payouts/setup", async (req) => tradie.stripeOnboard(await currentUser(req), origin())],
  ["GET", "tradie/payouts/status", async (req) => tradie.stripeStatus(await currentUser(req))],
  ["POST", "tradie/payouts/dashboard", async (req) => tradie.stripeDashboard(await currentUser(req))],

  // relay webhooks (SMS and voice provider). Authenticated by ?key=RELAY_WEBHOOK_KEY.
  ["POST", "sms/inbound", async (req, b) => relay.inbound(req, b)],
  ["POST", "voice/bridge", async (req) => relay.bridge(req)],
  ["GET", "voice/bridge", async (req) => relay.bridge(req)],
  ["POST", "voice/inbound", async (req, b) => relay.voiceInbound(req, b)],
  // Ringing a tradie about an emergency: the keypad carries the bands, so a call is a real accept.
  ["POST", "voice/offer", async (req, b) => relay.voiceOffer(req, b)],
  ["GET", "voice/offer", async (req, b) => relay.voiceOffer(req, b)],
  ["POST", "voice/offer-key", async (req, b) => relay.voiceOfferKey(req, b)],
  ["GET", "voice/offer-key", async (req, b) => relay.voiceOfferKey(req, b)],

  // ops sheet
  ["GET", "ops/export", async (req) => { opsOnly(req); const t = await ops.tick(); return Object.assign(await ops.exportSince(qs(req).get("since")), { tick: t }); }],
  ["POST", "ops/tick", async (req) => { opsOnly(req); return ops.tick(); }],
  ["POST", "ops/action", async (req, b) => { opsOnly(req); return ops.action(b, b.by); }],
];

function qs(req) { return new URL(req.url, "http://x").searchParams; }

function routeOf(req) {
  const u = new URL(req.url, "http://x");
  let p = u.pathname.replace(/^\/api\/v1\/?/, "").replace(/\/+$/, "");
  if (!p || p === "api/v1") p = u.searchParams.get("path") || u.searchParams.get("route") || ""; // Vercel rewrite passes :path* as ?path=
  return p.replace(/^\/+/, "");
}

module.exports = async (req, res) => {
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
