/*
  Regression tests for the code review (B1 to B6, S2, S4, S5): one test per finding, written to fail on the code
  as reviewed (commit c118a1c) and pass after the fixes.
  Run: node --test tests/hardening.test.js
*/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_OPEN_TERRITORIES = "1";
process.env.WR_BAND = "standard"; // prices fixed at the day rate: plumber $180, tradie gets $126 on the default 30% card
process.env.WR_FORCE_LIVE = "1"; // the launch flags in config.js are off; tests exercise the live code
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);

const root = path.join(__dirname, "..");
const OPS = "x".repeat(40);
let api, db, S, pool, M, texts = [];
let CUST, TRADIE, TRADIE2; // sign-in tokens, filled in by test.before (real SMS-code sign-in, same as api.test.js)

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async () => {} });
  api = client(require("../api/v1"));
  M = require("../api/_lib/money");
  const signIn = phoneSignIn(api, texts);
  CUST = await signIn("+61400000001"); TRADIE = await signIn("+61400000010"); TRADIE2 = await signIn("+61400000011");
});
test.after(async () => { await pool.end(); });

const expectOk = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

async function onboardTradie(token, first = "Sam") {
  expectOk(await api("POST", "tradie/apply", { first_name: first, last_name: "Reyes", email: first.toLowerCase() + "@example.com", business_name: first + " Plumbing",
    abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [], vehicle: "White HiAce, CXY82K", terms: true, code_of_conduct: true, on_platform: true }, token), "apply");
  const me = expectOk(await api("GET", "tradie/me", null, token)).tradie;
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: me.id, status: "active", by: "jared" }, OPS), "approve");
  expectOk(await api("POST", "tradie/payouts/setup", {}, token), "stripe onboard");
  const t = await db.one("select stripe_account_id from tradies where id = $1", [me.id]);
  S.accounts[t.stripe_account_id].payouts_enabled = true;
  expectOk(await api("GET", "tradie/payouts/status", null, token));
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.test/" + me.id, keys: { p256dh: "k", auth: "a" } } }, token), "push");
  expectOk(await api("POST", "tradie/online", { online: true }, token), "online");
  return me.id;
}
const newJob = async (token = CUST) => expectOk(await api("POST", "jobs", { trade: "plumber", issue: "Burst or leaking pipe", address: "12 Arden St, Coogee NSW 2034", access: "Side gate", name: "Jane", when: "now" }, token), "create job");
async function book(job, eta = 25) {
  expectOk(await api("POST", `tradie/offers/${job.id}`, { eta_min: eta }, TRADIE), "offer");
  const offer = expectOk(await api("GET", `jobs/${job.id}`, null, CUST)).offers[0];
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: offer.offer_id }, CUST), "book");
  S.authorise(b.payment_intent);
  expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: b.payment_intent }, CUST), "booked");
  return b.payment_intent;
}
const step = async (job, status) => expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status }, TRADIE), status);
const jobRow = (id) => db.one("select * from jobs where id = $1", [id]);

test("setup: one approved tradie online", async () => { await onboardTradie(TRADIE); });

// ---------------------------------------------------------------- B1
test("B1: the customer app escapes tradie-supplied text before putting it in HTML", () => {
  const src = fs.readFileSync(path.join(root, "app/app.js"), "utf8");
  const raw = src.match(/\+\s*[ot]\.(?:initials|licence|plate|rating|google|googleCount|jobs|offer_id|eta_min|tier)\s*\+/g);
  assert.strictEqual(raw, null, "unescaped values in HTML strings: " + JSON.stringify(raw));
  // and the helper covers single quotes as well
  assert.match(src, /&#39;/);
});

// ---------------------------------------------------------------- B3 + S2
test("S2: two confirm taps count the rating once and pay out once", async () => {
  const job = await newJob();
  await book(job);
  await step(job, "on_way"); await step(job, "arrived"); await step(job, "completed");
  const transfers = S.transfers.length;
  const [a, b] = await Promise.all([api("POST", `jobs/${job.id}/confirm`, { rating: 4 }, CUST), api("POST", `jobs/${job.id}/confirm`, { rating: 4 }, CUST)]);
  assert.deepStrictEqual([a.status, b.status], [200, 200]);
  const t = await db.one("select rating, rating_count, jobs_done from tradies where first_name = 'Sam'");
  assert.strictEqual(t.rating_count, 1, "rating counted once");
  assert.strictEqual(Number(t.rating), 4);
  assert.strictEqual(S.transfers.length - transfers, 1, "one transfer");
  const events = await db.q("select 1 from job_events where job_id = $1 and kind = 'confirmed'", [job.id]);
  assert.strictEqual(events.length, 1);
});

test("B3: a hold stops a payout at the moment the money would move; only ops can release a held one", async () => {
  const job = await newJob();
  await book(job);
  await step(job, "on_way"); await step(job, "arrived"); await step(job, "completed");
  // The race: a hold lands after the customer flow looked at the job. The payout row is still 'pending'.
  await db.q("update jobs set payout_hold = true where id = $1", [job.id]);
  const before = S.transfers.length;
  await M.releaseJobPayouts(job.id);
  assert.strictEqual(S.transfers.length, before, "no money sent while the job is on hold");
  assert.strictEqual((await db.one("select status from payouts where job_id = $1", [job.id])).status, "pending");
  // A payout that is already marked held is not picked up by the normal paths either
  await db.q("update payouts set status = 'held' where job_id = $1", [job.id]);
  await db.q("update payouts set release_after = now() - interval '1 hour' where job_id = $1", [job.id]);
  await M.releaseJobPayouts(job.id);
  await M.releaseDuePayouts();
  assert.strictEqual(S.transfers.length, before);
  assert.strictEqual((await db.one("select status from payouts where job_id = $1", [job.id])).status, "held");
  // The explicit ops action releases it
  expectOk(await api("POST", "ops/action", { action: "release_payout", job_id: job.id, by: "jared" }, OPS));
  assert.strictEqual(S.transfers.length, before + 1);
  assert.strictEqual((await db.one("select status from payouts where job_id = $1", [job.id])).status, "released");
});

// ---------------------------------------------------------------- B2
test("B2: cancel and 'I've arrived' at the same moment: exactly one wins and the money matches", async () => {
  for (let i = 0; i < 4; i++) {
    const job = await newJob();
    const pi = await book(job);
    await step(job, "on_way");
    await db.q("update jobs set booked_at = now() - interval '20 minutes' where id = $1", [job.id]);
    const [c, a] = await Promise.all([api("POST", `jobs/${job.id}/cancel`, {}, CUST), api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived" }, TRADIE)]);
    assert.strictEqual([c.status, a.status].filter((s) => s === 200).length, 1, `round ${i}: cancel ${c.status} ${JSON.stringify(c.body)}, arrive ${a.status} ${JSON.stringify(a.body)}`);
    const j = await jobRow(job.id);
    const pay = await db.one("select * from payments where job_id = $1 and kind = 'call_out'", [job.id]);
    if (c.status === 200) {
      assert.strictEqual(j.status, "cancelled");
      assert.strictEqual(S.intents[pi].amount_received, 4900, "only the cancellation fee was taken");
      assert.strictEqual(a.status, 409);
    } else {
      assert.strictEqual(j.status, "arrived");
      assert.strictEqual(S.intents[pi].amount_received, S.intents[pi].amount, "full call-out taken");
      assert.strictEqual(pay.status, "captured");
      assert.strictEqual(c.status, 409);
      await step(job, "completed");
      expectOk(await api("POST", `jobs/${job.id}/confirm`, { rating: 5 }, CUST));
    }
  }
});

test("B2: if the call-out can't be taken, the arrival doesn't happen and can be retried", async () => {
  const job = await newJob();
  const pi = await book(job);
  await step(job, "on_way");
  const real = S.paymentIntents.capture;
  S.paymentIntents.capture = async () => { throw new Error("stripe is down"); };
  const r = await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived" }, TRADIE);
  S.paymentIntents.capture = real;
  assert.notStrictEqual(r.status, 200);
  assert.strictEqual((await jobRow(job.id)).status, "on_way", "status rolled back");
  assert.strictEqual((await db.one("select status from payments where job_id = $1", [job.id])).status, "held");
  await step(job, "arrived");
  assert.strictEqual(S.intents[pi].status, "succeeded");
  await step(job, "completed");
  expectOk(await api("POST", `jobs/${job.id}/confirm`, { rating: 5 }, CUST));
});

test("B2: if releasing the card hold fails, the cancel is undone so the customer can try again", async () => {
  const job = await newJob();
  const pi = await book(job);
  const real = S.paymentIntents.cancel;
  S.paymentIntents.cancel = async () => { throw new Error("boom"); };
  const r = await api("POST", `jobs/${job.id}/cancel`, {}, CUST);
  S.paymentIntents.cancel = real;
  assert.notStrictEqual(r.status, 200);
  const j = await jobRow(job.id);
  assert.strictEqual(j.status, "booked"); assert.strictEqual(j.cancelled_by, null);
  const after = expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST));
  assert.strictEqual(after.status, "cancelled");
  assert.strictEqual(S.intents[pi].status, "canceled");
});

// ---------------------------------------------------------------- B4
test("B4: a Stripe event only counts as handled once its work finished", async () => {
  const job = await newJob();
  await book(job);
  const pay = await db.one("select * from payments where job_id = $1 and kind = 'call_out'", [job.id]);
  assert.ok(pay.stripe_charge, "test needs a charge id");
  S.webhooks = { constructEvent: (raw, sig) => { if (sig !== "good") throw new Error("bad sig"); return JSON.parse(raw.toString()); } };
  const hook = require("../api/stripe-webhook");
  const call = async (evt) => {
    const { Readable } = require("stream");
    const req = Readable.from([Buffer.from(JSON.stringify(evt))]); req.method = "POST"; req.headers = { "stripe-signature": "good" };
    let status, body; const res = { statusCode: 200, end(b) { status = this.statusCode; body = b; } };
    await hook(req, res); return { status, body };
  };
  const dispute = (id) => ({ id, type: "charge.dispute.created", data: { object: { charge: pay.stripe_charge, amount: 19699, reason: "fraudulent" } } });

  // An earlier delivery died part-way (row written, work not done) a while ago: the retry must do the work.
  await db.q("insert into stripe_events (id, type, created_at) values ('evt_died', 'charge.dispute.created', now() - interval '10 minutes')");
  let r = await call(dispute("evt_died"));
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await jobRow(job.id)).payout_hold, true, "the dispute was applied on the retry");
  assert.ok((await db.one("select processed_at from stripe_events where id = 'evt_died'")).processed_at, "marked finished");
  // Now it really is a duplicate
  r = await call(dispute("evt_died"));
  assert.deepStrictEqual([r.status, r.body], [200, "duplicate"]);
  // A delivery that is still being worked on right now: ask Stripe to retry later
  await db.q("insert into stripe_events (id, type) values ('evt_busy', 'charge.dispute.created')");
  r = await call(dispute("evt_busy"));
  assert.strictEqual(r.status, 409);
  // A failing handler releases the claim so the retry runs
  const real = S.accounts.retrieve;
  S.accounts.retrieve = async () => { throw new Error("stripe is down"); };
  r = await call({ id: "evt_fail", type: "account.updated", data: { object: { id: "acct_none" } } });
  S.accounts.retrieve = real;
  assert.strictEqual(r.status, 500);
  assert.strictEqual(await db.one("select 1 as x from stripe_events where id = 'evt_fail'"), null);
  await db.q("update jobs set status = 'cancelled' where id = $1", [job.id]); // free the tradie for later tests
});

// ---------------------------------------------------------------- S4
test("S4: Stripe return links come from APP_URL only", async () => {
  expectOk(await api("POST", "tradie/apply", { first_name: "Ben", last_name: "Lee", email: "ben@example.com", business_name: "Ben Plumbing",
    abn: "51824753556", licence_number: "412447C", trades: ["plumber"], postcodes: [], vehicle: "Ute", terms: true, code_of_conduct: true, on_platform: true }, TRADIE2));
  const links = [];
  const real = S.v2.core.accountLinks.create;
  S.v2.core.accountLinks.create = async (o) => { links.push(o.use_case.account_onboarding); return { url: "https://connect.stripe.test/onboard" }; };
  const saved = process.env.APP_URL;
  try {
    process.env.APP_URL = "https://inasec.com.au";
    expectOk(await api("POST", "tradie/payouts/setup", {}, TRADIE2));
    assert.ok(links[0].return_url.startsWith("https://inasec.com.au/"), links[0].return_url);

    delete process.env.APP_URL;
    let r = await api("POST", "tradie/payouts/setup", {}, TRADIE2);
    assert.strictEqual(r.status, 500); assert.strictEqual(r.body.error, "config");
    process.env.APP_URL = "http://evil.example";
    r = await api("POST", "tradie/payouts/setup", {}, TRADIE2);
    assert.strictEqual(r.status, 500, "plain http is refused");
    assert.strictEqual(links.length, 1, "no Stripe link was created for the bad settings");
    process.env.APP_URL = "http://localhost:3000";
    expectOk(await api("POST", "tradie/payouts/setup", {}, TRADIE2), "localhost is fine for development");
  } finally { process.env.APP_URL = saved; S.v2.core.accountLinks.create = real; }
});

// ---------------------------------------------------------------- S5
test("S5: a licence lookup needs an exact match and never falls back to the first result", async () => {
  process.env.NSW_API_KEY = "k"; process.env.NSW_API_SECRET = "s";
  const v = require("../api/verify-tradie");
  const json = (o) => ({ ok: true, status: 200, json: async () => o });
  const realFetch = global.fetch;
  try {
    global.fetch = async (url) => /accesstoken/.test(url) ? json({ access_token: "t", expires_in: 3600 })
      : json([{ licenceNumber: "999999X", status: "Current", expiryDate: "2099-01-01", licensee: "Someone Else" }]);
    const none = await v.checkLicence("312447C");
    assert.strictEqual(none.ok, false); assert.strictEqual(none.status, "Not found");
    global.fetch = async (url) => /accesstoken/.test(url) ? json({ access_token: "t", expires_in: 3600 })
      : json([{ licenceNumber: "999999X", status: "Current", licensee: "Someone Else" }, { licenceNumber: "312 447c", status: "Current", expiryDate: "2099-01-01", licensee: "Sam Reyes" }]);
    const hit = await v.checkLicence("312447C");
    assert.strictEqual(hit.ok, true); assert.strictEqual(hit.name, "Sam Reyes");
  } finally { global.fetch = realFetch; }
});

// ---------------------------------------------------------------- B6
const REF = "11111111-2222-4333-8444-555555555555";
const TOKEN = "t".repeat(30);
// Stands in for the whole documents backend: storage, the access log, and the tradie record.
// Each part can be made to fail, so the ordering guarantees are what's actually under test.
function docsStore(log, fail = {}) {
  const bang = (what) => { throw new Error(what + " is down"); };
  return {
    async list(prefix) {
      log.push("list");
      return [{ id: `${REF}/id.jpg`, name: "id.jpg", created_at: "2026-10-01T00:00:00Z" },
              { id: `${REF}/licence.pdf`, name: "licence.pdf", created_at: "2026-10-01T00:00:00Z" }];
    },
    async remove(paths) { log.push("delete"); if (fail.delete) bang("delete"); return paths; },
    async signedRead(path) { log.push("sign"); return "https://blob.test/" + path + "?token=t"; },
    async signedWrite(path) { log.push("signWrite"); return "https://blob.test/" + path + "?token=w"; },
    async audit(row) { log.push("audit:" + row.action); if (fail.audit === true || fail.audit === row.action) bang("audit log write failed"); },
    async getTradie(id) { log.push("getTradie"); return { id, docs_ref: REF }; },
    async saveDecision(d) { log.push("saveDecision"); if (fail.decision) bang("decision save"); },
    async stampPurged(ref) { log.push("stampPurged"); },
  };
}
async function callAdmin(method, body, fail = {}) {
  process.env.ADMIN_TOKEN = "jared:" + TOKEN;
  const docs = require("../api/_lib/docs");
  const log = (callAdmin.log = []);
  docs.setStorage(docsStore(log, fail));
  let status, json; const res = { setHeader() {}, status(n) { status = n; return this; }, json(o) { json = o; return this; }, end() {} };
  try { await require("../api/admin/docs")({ method, headers: { authorization: "Bearer " + TOKEN }, query: { ref: REF }, body }, res); }
  finally { docs.setStorage(null); }
  return { status, json, log };
}
const decision = { ref: REF, record_id: "WR-T-AB3CD", result: "Passed", note: "ok" };

test("B6: the decision and audit record are saved before the ID is deleted", async () => {
  let r = await callAdmin("POST", decision);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.deleted, 1);
  assert.deepStrictEqual(r.log, ["getTradie", "list", "saveDecision", "audit:decision:Passed", "delete", "audit:deleted"]);

  // The decision can't be saved: nothing is deleted
  await assert.rejects(() => callAdmin("POST", decision, { decision: true }), /decision save/);
  assert.ok(!callAdmin.log.includes("delete"), "ID kept when the decision could not be saved");

  // Access log down: nothing is deleted, and the reviewer is told
  r = await callAdmin("POST", decision, { audit: true });
  assert.strictEqual(r.status, 503); assert.ok(!r.log.includes("delete"));

  // Deletion fails: decision is already saved, reviewer is told to retry
  r = await callAdmin("POST", decision, { delete: true });
  assert.strictEqual(r.status, 502); assert.ok(r.log.includes("saveDecision") && r.log.includes("audit:decision:Passed"));

  // Only the final "deleted" log line fails: reported, not hidden
  r = await callAdmin("POST", decision, { audit: "deleted" });
  assert.strictEqual(r.status, 200); assert.ok(r.json.audit_warning);

  // Viewing documents is refused when the access log is down
  r = await callAdmin("GET", undefined, { audit: true });
  assert.strictEqual(r.status, 503); assert.strictEqual(r.json.files, undefined);
});
