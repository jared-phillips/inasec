/*
  Features adopted from the Base44 build (Dec 2026), rebuilt on the one database:
  exclusive paid territories, band pricing on the API, promo codes, referrals, review replies, travel stats,
  the ops console (signed-in ops people), and CORS for the Base44 front end.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.WR_BAND = "evening";          // pinned so the prices are predictable: plumber $180 x 1.5 = $270
delete process.env.WR_OPEN_TERRITORIES;   // exclusive territories ON, as configured
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "b".repeat(32);
process.env.CORS_ORIGINS = "https://inasec.base44.app,http://localhost:5173";

let api, db, S, pool, signIn, texts = [];
const OPS = "x".repeat(40);
let CUST, A, B, C, OPSUSER, NOBODY;
const ids = {};

const ok = (r, msg) => { assert.strictEqual(r.status, 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };
const C_ = () => require("../api/_lib/rules").C();

async function onboard(token, first, extra = {}) {
  ok(await api("POST", "tradie/apply", { first_name: first, last_name: "Test", email: first.toLowerCase() + "@example.com", business_name: first + " Plumbing",
    abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [], vehicle: "Van", terms: true, code_of_conduct: true, on_platform: true, ...extra }, token), "apply " + first);
  return ok(await api("GET", "tradie/me", null, token)).tradie.id;
}
async function activate(token, id) {
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: id, status: "active" }, OPS), "approve");
  ok(await api("POST", "tradie/payouts/setup", {}, token));
  const t = await db.one("select stripe_account_id from tradies where id = $1", [id]);
  S.accounts[t.stripe_account_id].payouts_enabled = true;
  ok(await api("GET", "tradie/payouts/status", null, token));
  ok(await api("POST", "tradie/online", { online: true }, token), "online");
}
const newJob = async (postcode = "2034") => ok(await api("POST", "jobs", { trade: "plumber", issue: "Blocked drain",
  address: `1 Test St, Somewhere NSW ${postcode}`, postcode, when: "now", name: "Jane" }, CUST), "job");
const feedHas = async (token, jobId) => ok(await api("GET", "tradie/feed", null, token)).offers.some((o) => o.id === jobId);

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async () => {} });
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
  CUST = await signIn("+61400000101"); A = await signIn("+61400000110"); B = await signIn("+61400000111");
  C = await signIn("+61400000112"); OPSUSER = await signIn("+61400000199"); NOBODY = await signIn("+61400000198");
  await db.q("update users set role = 'ops', first_name = 'Jared' where phone = '+61400000199'");
});
test.after(async () => { await pool.end(); });

test("quote: the price before any offer, by trade and time of day", async () => {
  const q = ok(await api("GET", "quote?trade=plumber"));
  assert.deepStrictEqual([q.band, q.call_out, q.total], ["evening", 270, 276.99]);
  assert.strictEqual((await api("GET", "quote?trade=astronaut")).status, 400);
});

test("ops console needs an ops account; anyone else is turned away", async () => {
  assert.strictEqual((await api("GET", "ops/overview")).status, 401, "not signed in");
  assert.strictEqual((await api("GET", "ops/overview", null, NOBODY)).status, 403, "signed in, not ops");
  ok(await api("GET", "ops/overview", null, OPSUSER), "ops person");
  ok(await api("GET", "ops/overview", null, OPS), "the sheet's shared secret still works");
});

test("territories: exclusive, one primary, up to 3 per postcode, and only holders get the job", async () => {
  ids.A = await onboard(A, "Ava"); await activate(A, ids.A);
  ids.B = await onboard(B, "Ben"); await activate(B, ids.B);

  // Nobody holds 2034 yet: the job reaches nobody, and ops can see the gap.
  let j = await newJob("2034");
  assert.strictEqual(await feedHas(A, j.id), false, "no territory, no job");
  const gaps = ok(await api("GET", "ops/territories/gaps", null, OPSUSER)).gaps;
  assert.ok(gaps.some((g) => g.postcode === "2034" && g.trade === "plumber"));
  await api("POST", `jobs/${j.id}/cancel`, {}, CUST);

  const zA = ok(await api("POST", "ops/territories", { tradie_id: ids.A, postcode: "2034", trade: "plumber", tier: "primary" }, OPSUSER), "assign primary");
  assert.match(zA.id, /^TR-/); assert.strictEqual(zA.monthly_fee, C_().territories.feePerMonth); assert.strictEqual(zA.suburb, "Coogee");
  const dupe = await api("POST", "ops/territories", { tradie_id: ids.B, postcode: "2034", trade: "plumber", tier: "primary" }, OPSUSER);
  assert.strictEqual(dupe.status, 409, "one primary per postcode and trade");
  ok(await api("POST", "ops/territories", { tradie_id: ids.B, postcode: "2034", trade: "plumber", tier: "backup", monthly_fee: 99 }, OPSUSER), "backup");
  assert.strictEqual((await api("POST", "ops/territories", { tradie_id: ids.B, postcode: "2034", trade: "plumber", tier: "backup" }, OPSUSER)).status, 409, "can't hold it twice");
  assert.strictEqual((await api("POST", "ops/territories", { tradie_id: ids.A, postcode: "2034", trade: "electrician", tier: "primary" }, OPSUSER)).status, 400, "not their trade");

  // Primary and backup both get the 2-minute broadcast; a postcode they don't hold doesn't reach them.
  j = await newJob("2034");
  assert.ok(await feedHas(A, j.id), "primary gets it"); assert.ok(await feedHas(B, j.id), "backup gets it");
  const other = await api("POST", "jobs", { trade: "plumber", issue: "Leaking tap", address: "1 Test St, Bondi NSW 2026", postcode: "2026", when: "now" }, CUST);
  assert.strictEqual(other.status, 409, "customer already has a job open");
  await api("POST", `jobs/${j.id}/cancel`, {}, CUST);

  // Pausing a territory stops new jobs reaching that tradie.
  ok(await api("POST", `ops/territories/${zA.id}`, { status: "paused" }, OPSUSER));
  j = await newJob("2034");
  assert.strictEqual(await feedHas(A, j.id), false, "paused: no jobs"); assert.ok(await feedHas(B, j.id));
  await api("POST", `jobs/${j.id}/cancel`, {}, CUST);
  ok(await api("POST", `ops/territories/${zA.id}`, { status: "active" }, OPSUSER));

  // The tradie sees what they hold and what it costs.
  const mine = ok(await api("GET", "tradie/territories", null, B));
  assert.strictEqual(mine.territories.length, 1); assert.strictEqual(mine.monthly, 99); assert.strictEqual(mine.exclusive, true);
});

test("offers are priced from the job's band and the tradie's card, not the arrival time", async () => {
  ok(await api("POST", "ops/action", { action: "fee_card_save", tradie_id: ids.B, trade: "plumber", callout: 160, platform_pct: 25 }, OPSUSER), "card from the console");
  const j = await newJob("2034");
  assert.strictEqual(j.band, "evening"); assert.deepStrictEqual(j.quote, { call_out: 270, total: 276.99 });
  const fa = ok(await api("GET", "tradie/feed", null, A)).offers.find((o) => o.id === j.id);
  assert.deepStrictEqual([fa.price.price, fa.price.you_get], [270, 189], "default card: $180 x 1.5, less 30%");
  ok(await api("POST", `tradie/offers/${j.id}`, { eta_min: 15 }, A));
  ok(await api("POST", `tradie/offers/${j.id}`, { eta_min: 90 }, B));
  const seen = ok(await api("GET", `jobs/${j.id}`, null, CUST));
  assert.deepStrictEqual(seen.offers.map((o) => [o.eta_min, o.call_out]), [[15, 270], [90, 240]], "ranked by arrival; Ben's own $160 x 1.5");
  ids.job = j.id; ids.offerA = seen.offers[0].offer_id;
});

test("travel stats and review replies", async () => {
  const b = ok(await api("POST", `jobs/${ids.job}/book`, { offer_id: ids.offerA }, CUST));
  S.authorise(b.payment_intent);
  ok(await api("POST", `jobs/${ids.job}/booked`, { payment_intent: b.payment_intent }, CUST));
  ok(await api("POST", `tradie/jobs/${ids.job}/status`, { status: "on_way" }, A));
  // Arrive 25 minutes after the promised time.
  await db.q("update jobs set arrive_by = now() - interval '25 minutes', on_way_at = now() - interval '40 minutes' where id = $1", [ids.job]);
  ok(await api("POST", `tradie/jobs/${ids.job}/status`, { status: "arrived" }, A));
  ok(await api("POST", `tradie/jobs/${ids.job}/status`, { status: "completed" }, A));
  ok(await api("POST", `jobs/${ids.job}/confirm`, { rating: 4, review: "Late but sorted it" }, CUST));

  const tr = ok(await api("GET", "ops/travel?days=7", null, OPSUSER));
  const row = tr.tradies.find((r) => r.tradie_id === ids.A);
  assert.ok(row && row.trips === 1 && row.late === 1, JSON.stringify(tr.tradies));
  assert.ok(tr.trips[0].delay_min >= 24);

  const rv = ok(await api("GET", "tradie/reviews", null, A));
  assert.strictEqual(rv.reviews[0].review, "Late but sorted it");
  ok(await api("POST", `tradie/reviews/${ids.job}/reply`, { reply: "Sorry for the wait, traffic on Anzac Pde." }, A));
  assert.strictEqual((await api("POST", `tradie/reviews/${ids.job}/reply`, { reply: "again" }, A)).status, 409, "one reply");
  assert.strictEqual((await api("POST", `tradie/reviews/${ids.job}/reply`, { reply: "not mine" }, B)).status, 409, "only your own reviews");
  assert.strictEqual(ok(await api("GET", `jobs/${ids.job}`, null, CUST)).review_reply, "Sorry for the wait, traffic on Anzac Pde.");
});

test("promo codes: made in the console, single use, days added at approval", async () => {
  const p = ok(await api("POST", "ops/promo-codes", { days: 45, note: "Trade show" }, OPSUSER));
  assert.match(p.code, /^INASEC-[A-Z0-9]{8}$/);
  ids.C = await onboard(C, "Cal", { code: p.code.toLowerCase() });
  const list = ok(await api("GET", "ops/promo-codes", null, OPSUSER)).codes;
  assert.strictEqual(list.find((x) => x.code === p.code).status, "used");
  const D = await signIn("+61400000113");
  const again = await api("POST", "tradie/apply", { first_name: "Dee", last_name: "T", email: "dee@example.com", business_name: "Dee Plumbing",
    abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [], vehicle: "Van", terms: true, code_of_conduct: true, on_platform: true, code: p.code }, D);
  assert.strictEqual(again.status, 409, "used codes are refused");
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: ids.C, status: "active" }, OPSUSER), "approve from the console");
  const t = await db.one("select saas_free_until, approved_at, promo_days from tradies where id = $1", [ids.C]);
  const months = C_().fees.tradieFreeMonths;
  const expect = new Date(t.approved_at); expect.setMonth(expect.getMonth() + months); expect.setDate(expect.getDate() + 45);
  assert.ok(Math.abs(new Date(t.saas_free_until) - expect) < 2 * 86400000, `free period = ${months} months + 45 days`);
  assert.strictEqual(t.promo_days, 0, "only applied once");
  const unused = ok(await api("POST", "ops/promo-codes", {}, OPSUSER));
  ok(await api("POST", `ops/promo-codes/${unused.code}/void`, {}, OPSUSER));
  assert.strictEqual((await api("POST", `ops/promo-codes/${p.code}/void`, {}, OPSUSER)).status, 409, "a used code can't be voided");
});

test("referrals: every 3 referred tradies who get approved earns the referrer free time", async () => {
  const ref = ok(await api("GET", "tradie/referrals", null, A));
  assert.match(ref.code, /^AVAPLU[A-Z0-9]{4}$/);
  const before = (await db.one("select saas_free_until from tradies where id = $1", [ids.A])).saas_free_until;
  const made = [];
  for (let i = 0; i < 3; i++) {
    const tok = await signIn("+6140000012" + i);
    made.push(await onboard(tok, "Ref" + "abc"[i], { code: ref.code }));
  }
  let r = ok(await api("GET", "tradie/referrals", null, A));
  assert.deepStrictEqual([r.joined, r.count, r.free_months], [3, 0, 0], "sign-ups alone earn nothing");
  for (const id of made.slice(0, 2)) ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: id, status: "active" }, OPS));
  r = ok(await api("GET", "tradie/referrals", null, A));
  assert.deepStrictEqual([r.count, r.next_in, r.free_months], [2, 1, 0]);
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: made[2], status: "active" }, OPS));
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: made[2], status: "suspended" }, OPS));
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: made[2], status: "active" }, OPS));   // re-approval doesn't count twice
  r = ok(await api("GET", "tradie/referrals", null, A));
  assert.deepStrictEqual([r.count, r.free_months], [3, 1]);
  const after = (await db.one("select saas_free_until from tradies where id = $1", [ids.A])).saas_free_until;
  assert.ok(new Date(after) - new Date(before) >= (C_().referrals.rewardDays - 1) * 86400000, "30 more days");
  const G = require("../api/_lib/growth");
  const rowA = await db.one("select * from tradies where id = $1", [ids.A]);
  await assert.rejects(G.applyCode(rowA, ref.code), (e) => e.code === "own_code", "can't refer yourself");
  assert.strictEqual((await db.one("select referred_by from tradies where id = $1", [ids.A])).referred_by, null);
});

test("ops console lists and the audit trail name the person", async () => {
  const o = ok(await api("GET", "ops/overview", null, OPSUSER));
  assert.ok(o.territories.active >= 2 && o.territories.monthly > 0);
  assert.ok(ok(await api("GET", "ops/tradies?status=active", null, OPSUSER)).tradies.length >= 3);
  assert.ok(ok(await api("GET", "ops/jobs", null, OPSUSER)).jobs.some((j) => j.band === "evening"));
  assert.ok(Array.isArray(ok(await api("GET", "ops/payouts", null, OPSUSER)).payouts));
  assert.ok(ok(await api("GET", "ops/fee-cards", null, OPSUSER)).fee_cards.some((f) => f.callout === 160));
  const ev = await db.one("select detail from job_events where kind = 'territory_assigned' order by id limit 1");
  assert.match(JSON.stringify(ev.detail), /Jared \(\+61400000199\)/, "who did it");
});

test("CORS: only listed origins, preflight answered", async () => {
  const h = require("../api/v1");
  const call = (method, origin) => new Promise((resolve) => {
    const headers = {};
    const res = { statusCode: 200, setHeader(k, v) { headers[k.toLowerCase()] = v; }, end() { resolve({ status: this.statusCode, headers }); } };
    h({ method, url: "/api/v1/public-config", headers: { origin, host: "x" } }, res);
  });
  const pre = await call("OPTIONS", "https://inasec.base44.app");
  assert.strictEqual(pre.status, 204); assert.strictEqual(pre.headers["access-control-allow-origin"], "https://inasec.base44.app");
  assert.match(pre.headers["access-control-allow-headers"], /Authorization/);
  const bad = await call("OPTIONS", "https://evil.example");
  assert.strictEqual(bad.status, 403); assert.strictEqual(bad.headers["access-control-allow-origin"], undefined);
  const get = await call("GET", "https://inasec.base44.app");
  assert.strictEqual(get.headers["access-control-allow-origin"], "https://inasec.base44.app");
});
