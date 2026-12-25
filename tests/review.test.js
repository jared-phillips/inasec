/* The app store reviewers' sample account (api/_lib/review.js): it works end to end and never touches anything real. */
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");
Object.assign(process.env, { WR_IGNORE_HOURS: "1", WR_OPEN_TERRITORIES: "1", WR_BAND: "standard", WR_FORCE_LIVE: "1", OPS_SHARED_SECRET: "x".repeat(40),
  APP_URL: "https://inasec.com.au", AUTH_SECRET: "test-secret-" + "a".repeat(32), GEOCODER: "none" });
delete process.env.REVIEW_CODE;

const PHONE = "0491570006", CODE = "804213", OPS = "x".repeat(40);
let api, db, pool, signIn, stripeCalls = 0, texts = [];
const ok = (r) => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
const age = () => db.q("update phone_codes set sent_at = sent_at - interval '2 hours'");
async function reviewer() { await age(); ok(await api("POST", "auth/start", { phone: PHONE })); return ok(await api("POST", "auth/verify", { phone: PHONE, code: CODE })).token; }

test.before(async () => {
  pool = await makeDb(); db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  const count = (o) => new Proxy(o, { get: (t, k) => { const v = t[k]; return typeof v === "function" ? (...a) => { stripeCalls++; return v.apply(t, a); } : v && typeof v === "object" ? count(v) : v; } });
  require("../api/_lib/pay").setStripe(count(fakeStripe()));
  api = client(require("../api/v1")); signIn = phoneSignIn(api, texts);
});
test.after(async () => { await pool.end(); });

test("off unless REVIEW_CODE is a proper code", async () => {
  for (const c of [undefined, "", "1234", "000000", "123456", "abcdef"]) {
    if (c === undefined) delete process.env.REVIEW_CODE; else process.env.REVIEW_CODE = c;
    assert.strictEqual((await api("POST", "auth/start", { phone: PHONE })).status, 400, String(c));
  }
});

test("a reviewer can do a whole job, and nothing real is touched", async () => {
  process.env.REVIEW_CODE = CODE;
  // a real tradie is online, and must never see the sample job
  const real = await signIn("+61491000001");
  ok(await api("POST", "tradie/apply", { first_name: "Ana", last_name: "R", email: "a@example.com", business_name: "Ana P", abn: "51824753556", licence_number: "1C", trades: ["plumber"], postcodes: [], terms: true, code_of_conduct: true, on_platform: true }, real));
  const realId = ok(await api("GET", "tradie/me", null, real)).tradie.id;
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: realId, status: "active" }, OPS));
  await db.q("update tradies set payouts_enabled = true where id = $1", [realId]);
  texts.length = 0; stripeCalls = 0;

  await age();
  const start = ok(await api("POST", "auth/start", { phone: PHONE }));
  assert.deepStrictEqual(start, { sent: true }, "the code isn't handed back");
  assert.strictEqual((await api("POST", "auth/verify", { phone: PHONE, code: "111112" })).status, 400);
  const tok = ok(await api("POST", "auth/verify", { phone: PHONE, code: CODE })).token;

  let f = ok(await api("POST", "tradie/online", { online: true }, tok));
  assert.strictEqual(f.offers.length, 1); const id = f.offers[0].id;
  assert.ok(f.offers[0].price.you_get > 0);
  assert.strictEqual(ok(await api("POST", "tradie/online", { online: true }, real)).offers.length, 0);
  ok(await api("POST", `tradie/offers/${id}`, { eta_min: 30 }, tok));
  assert.strictEqual(ok(await api("GET", "tradie/feed", null, tok)).job, null, "not instantly");
  await db.q("update offers set created_at = created_at - interval '10 seconds' where job_id = $1", [id]);
  assert.strictEqual(ok(await api("GET", "tradie/feed", null, tok)).job.status, "booked");
  ok(await api("POST", `tradie/jobs/${id}/messages`, { body: "On my way" }, tok));
  ok(await api("POST", `tradie/jobs/${id}/status`, { status: "on_way" }, tok));
  ok(await api("POST", `tradie/jobs/${id}/track`, { lat: 37.33, lng: -122.03, accuracy: 10 }, tok));   // from California
  assert.strictEqual(await db.one("select 1 from job_tracking"), null);
  ok(await api("POST", `tradie/jobs/${id}/status`, { status: "arrived" }, tok));
  ok(await api("POST", `tradie/jobs/${id}/status`, { status: "completed" }, tok));
  assert.strictEqual(await db.one("select 1 from payouts"), null);

  // another go, then hand it back: still nobody else's job
  assert.strictEqual(ok(await api("POST", "tradie/online", { online: true }, tok)).offers.length, 1);
  ok(await api("POST", `tradie/offers/${id}`, { eta_min: 30 }, tok));
  await db.q("update offers set created_at = created_at - interval '10 seconds' where job_id = $1", [id]);
  ok(await api("GET", "tradie/feed", null, tok));
  ok(await api("POST", `tradie/jobs/${id}/hand-back`, {}, tok));
  assert.strictEqual(ok(await api("GET", "tradie/feed", null, real)).offers.length, 0);
  assert.strictEqual((await db.q("select 1 from dispatches where tradie_id = $1", [realId])).length, 0);

  assert.strictEqual((await api("POST", "tradie/payouts/setup", {}, tok)).status, 403);
  assert.strictEqual((await api("POST", "jobs", { trade: "plumber", address: "1 A St, Coogee NSW 2034" }, tok)).status, 403);
  assert.deepStrictEqual([texts.length, stripeCalls], [0, 0], "no texts, no Stripe");
  const sheet = JSON.stringify(ok(await api("GET", "ops/export", null, OPS)));
  assert.doesNotMatch(sheet, /DEMO1|app review/i); assert.match(sheet, /Ana P/);
});

test("a real job never goes to the reviewer", async () => {
  const tok = await reviewer();
  ok(await api("POST", "tradie/online", { online: true }, tok));
  const cust = await signIn("+61491000009");
  const job = ok(await api("POST", "jobs", { trade: "plumber", issue: "Leak", address: "12 Arden St, Coogee NSW 2034", name: "Jane", when: "now" }, cust));
  assert.deepStrictEqual((await db.q("select tradie_id from dispatches where job_id = $1 and tradie_id = 'WR-T-DEMO1'", [job.id])), []);
  ok(await api("POST", "tradie/online", { online: true }, tok));
  assert.ok(ok(await api("GET", "tradie/feed", null, tok)).offers.every((o) => o.id === "WR-DEMO1"));
});

test("closing the account works, the next sign-in starts fresh, and removing the code signs everyone out", async () => {
  require("../api/_lib/docs").setStorage({ list: async () => [], remove: async () => {}, stampPurged: async () => {}, audit: async () => {} });
  let tok = await reviewer();
  ok(await api("POST", "tradie/close-account", { confirm: true }, tok));
  assert.strictEqual(await db.one("select 1 from job_events where alert and tradie_id = 'WR-T-DEMO1'"), null, "ops aren't alerted");
  tok = await reviewer();
  assert.strictEqual(ok(await api("GET", "tradie/me", null, tok)).tradie.status, "active");
  delete process.env.REVIEW_CODE;
  assert.strictEqual((await api("GET", "tradie/me", null, tok)).status, 401);
  await age();
  assert.strictEqual((await api("POST", "auth/start", { phone: PHONE })).status, 400);
});
