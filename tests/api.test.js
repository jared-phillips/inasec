/*
  End-to-end tests of the production API against a real Postgres (PGlite) and a fake Stripe.
  Run: node --test tests/*.test.js   (needs devDependencies: npm install)
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_OPEN_TERRITORIES = "1";
process.env.WR_BAND = "standard"; // prices fixed at the day rate: plumber $180, tradie gets $126 on the default 30% card
process.env.WR_FORCE_LIVE = "1"; // the launch flags in config.js are off; tests exercise the live code
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);

let api, db, S, pushes = [], texts = [], pool, signIn;
const OPS = "x".repeat(40);
// Filled in by test.before, by signing in for real.
let CUST, CUST2, TRADIE, TRADIE2;

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async (sub, msg) => { pushes.push(JSON.parse(msg)); } });
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
  CUST = await signIn("+61400000001"); CUST2 = await signIn("+61400000002");
  TRADIE = await signIn("+61400000010"); TRADIE2 = await signIn("+61400000011");
});
test.after(async () => { await pool.end(); });

const expectOk = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

async function onboardTradie(token, trade = "plumber", first = "Sam") {
  expectOk(await api("POST", "tradie/apply", { first_name: first, last_name: "Reyes", email: first.toLowerCase() + "@example.com", business_name: first + " Plumbing",
    abn: "51824753556", licence_number: "312447C", trades: [trade], postcodes: [], vehicle: "White HiAce, CXY82K", terms: true, code_of_conduct: true, on_platform: true }, token), "apply");
  const me = expectOk(await api("GET", "tradie/me", null, token)).tradie;
  // Can't go online before approval
  assert.strictEqual((await api("POST", "tradie/online", { online: true }, token)).status, 403);
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: me.id, status: "active", by: "jared" }, OPS), "approve");
  expectOk(await api("POST", "tradie/payouts/setup", {}, token), "stripe onboard");
  const t = await db.one("select stripe_account_id from tradies where id = $1", [me.id]);
  S.accounts[t.stripe_account_id].payouts_enabled = true;
  const st = expectOk(await api("GET", "tradie/payouts/status", null, token)).tradie;
  assert.strictEqual(st.payouts_enabled, true);
  assert.ok(st.saas_free_until, "12 months free set on approval");
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.test/" + me.id, keys: { p256dh: "k", auth: "a" } } }, token), "push");
  expectOk(await api("POST", "tradie/online", { online: true }, token), "online");
  return me.id;
}

async function newJob(token = CUST) {
  return expectOk(await api("POST", "jobs", { trade: "plumber", issue: "Burst or leaking pipe", address: "12 Arden St, Coogee NSW 2034", access: "Side gate", name: "Jane", when: "now" }, token), "create job");
}

async function offerAndBook(job, tradieToken = TRADIE, eta = 25, custToken = CUST) {
  const feed = expectOk(await api("GET", "tradie/feed", null, tradieToken));
  assert.ok(feed.offers.some((o) => o.id === job.id), "job reached the tradie");
  assert.strictEqual(feed.offers.find((o) => o.id === job.id).address, null, "address hidden before booking");
  expectOk(await api("POST", `tradie/offers/${job.id}`, { eta_min: eta, call_out: 1 }, tradieToken), "offer");
  const seen = expectOk(await api("GET", `jobs/${job.id}`, null, custToken));
  const offer = seen.offers[0];
  assert.strictEqual(offer.call_out, 180, "priced on the server from the trade and band, not the app or the arrival time");
  assert.strictEqual(offer.total, offer.call_out + 6.99, "customer sees the total incl. booking fee");
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: offer.offer_id }, custToken), "book");
  assert.strictEqual(S.intents[b.payment_intent].amount, Math.round(offer.total * 100));
  assert.strictEqual(S.intents[b.payment_intent].capture_method, "manual");
  S.authorise(b.payment_intent);
  const booked = expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: b.payment_intent }, custToken), "booked");
  assert.strictEqual(booked.status, "booked");
  return { offer, pi: b.payment_intent };
}

test("full job: apply, approve, online, offer, book, message, arrive, complete, confirm, payout", async () => {
  const tid = await onboardTradie(TRADIE);
  const job = await newJob();
  assert.strictEqual(job.status, "offers");
  const { pi } = await offerAndBook(job);

  let feed = expectOk(await api("GET", "tradie/feed", null, TRADIE));
  assert.strictEqual(feed.job.id, job.id);
  assert.strictEqual(feed.job.address, "12 Arden St, Coogee NSW 2034", "address shown once booked");
  assert.strictEqual(feed.job.customer_phone, undefined, "the customer's number is never sent to the tradie");
  let cv = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(cv.tradie.phone, undefined, "nor the tradie's to the customer");

  // Messages go through us: stored, and texted to the other side without either number being shown.
  texts.length = 0;
  let chat = expectOk(await api("POST", `jobs/${job.id}/messages`, { body: "Gate code is 1234" }, CUST));
  assert.strictEqual(chat.messages.length, 1);
  assert.ok(texts.some((t) => t.to === "+61400000010" && /Gate code is 1234/.test(t.body) && !/61400000001/.test(t.body)), "tradie texted the message");
  chat = expectOk(await api("POST", `tradie/jobs/${job.id}/messages`, { body: "Be there in 20" }, TRADIE));
  assert.deepStrictEqual(chat.messages.map((m) => m.from), ["customer", "tradie"]);
  assert.ok(texts.some((t) => t.to === "+61400000001" && /Be there in 20/.test(t.body)), "customer texted the reply");
  assert.strictEqual((await api("POST", `jobs/${job.id}/messages`, { body: "hi" }, CUST2)).status, 404, "someone else can't post into the job");
  // A reply by text to the relay number comes back into the job.
  process.env.RELAY_WEBHOOK_KEY = "k".repeat(30);
  assert.strictEqual((await api("POST", "sms/inbound?key=wrong", { from: "+61400000001", body: "x" })).status, 401);
  expectOk(await api("POST", "sms/inbound?key=" + "k".repeat(30), { from: "61400000001", body: "Thanks, see you soon" }), "inbound");
  chat = expectOk(await api("GET", `tradie/jobs/${job.id}/messages`, null, TRADIE));
  assert.strictEqual(chat.messages[2].body, "Thanks, see you soon"); assert.strictEqual(chat.messages[2].via, "sms");
  // Calling needs a voice provider; until then the app gets a clear answer, not an error.
  assert.strictEqual((await api("POST", `jobs/${job.id}/call`, {}, CUST)).body.error, "calls_off");
  assert.strictEqual(feed.job.you_get, 126, "180 less 30%");

  // Can't skip ahead
  assert.strictEqual((await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, TRADIE)).status, 409);
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIE));
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived" }, TRADIE));
  assert.strictEqual(S.intents[pi].status, "succeeded", "call-out captured on arrival");

  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, TRADIE));
  let payouts = await db.q("select * from payouts where job_id = $1 order by kind", [job.id]);
  assert.deepStrictEqual(payouts.map((p) => [p.kind, Number(p.amount), p.status]), [["call_out", 126, "pending"]]);

  view = expectOk(await api("POST", `jobs/${job.id}/confirm`, { rating: 5, review: "Fast" }, CUST));
  assert.strictEqual(view.status, "confirmed");
  payouts = await db.q("select * from payouts where job_id = $1", [job.id]);
  assert.ok(payouts.every((p) => p.status === "released" && p.stripe_transfer_id), "payouts transferred");
  assert.strictEqual(S.transfers.reduce((s, t) => s + t.amount, 0), 12600);
  const earn = expectOk(await api("GET", "tradie/earnings", null, TRADIE));
  assert.strictEqual(earn.totals.all_time, 126);
  const me = expectOk(await api("GET", "tradie/me", null, TRADIE)).tradie;
  assert.strictEqual(me.rating, 5); assert.strictEqual(me.jobs_done, 1);
  assert.ok(pushes.some((p) => /chose you/.test(p.title)), "tradie told they were chosen");

  // Ops sheet export
  const ex = expectOk(await api("GET", "ops/export", null, OPS));
  assert.ok(ex.tables.Jobs.some((j) => j.job_id === job.id && j.payout_status === "paid" && j.wizz_pct === 30));
  assert.strictEqual(ex.tables.Messages.filter((m) => m.job_id === job.id).length, 3, "messages show in the sheet");
  assert.ok(ex.tables.Tradies.some((t) => t.tradie_id === tid && t.mobile === "+61400000010"));
  assert.ok(ex.tables.Payouts.length >= 1 && ex.tables.Payments.length >= 1 && !ex.tables.Quotes);
  assert.ok(ex.alerts.some((a) => a.kind === "tradie_applied"));
  assert.strictEqual((await api("GET", "ops/export", null, "wrong")).status, 401);
});

test("cancel after the tradie sets off charges the fee and pays the tradie their share", async () => {
  const job = await newJob();
  const { pi } = await offerAndBook(job);
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIE));
  await db.q("update jobs set booked_at = now() - interval '20 minutes' where id = $1", [job.id]);
  const v = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(v.cancel.fee, 49);
  const after = expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST));
  assert.strictEqual(after.status, "cancelled"); assert.strictEqual(after.cancel_fee, 49);
  assert.strictEqual(S.intents[pi].amount_received, 4900, "only the fee captured");
  const p = await db.one("select * from payouts where job_id = $1", [job.id]);
  assert.strictEqual(p.kind, "cancel_fee"); assert.strictEqual(Number(p.amount), 35); assert.strictEqual(p.status, "released");
});

test("free cancel releases the hold", async () => {
  const job = await newJob();
  const { pi } = await offerAndBook(job);
  const after = expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST));
  assert.strictEqual(after.cancel_fee, 0);
  assert.strictEqual(S.intents[pi].status, "canceled");
});

test("hand-back reopens the job, releases the hold and other offers come back", async () => {
  const tid2 = await onboardTradie(TRADIE2, "plumber", "Ben");
  const job = await newJob();
  expectOk(await api("POST", `tradie/offers/${job.id}`, { eta_min: 50 }, TRADIE2), "second offer");
  const { pi } = await offerAndBook(job, TRADIE, 20);
  let v = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(v.tradie.name, "Sam");
  expectOk(await api("POST", `tradie/jobs/${job.id}/hand-back`, {}, TRADIE));
  assert.strictEqual(S.intents[pi].status, "canceled");
  v = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(v.status, "offers");
  assert.strictEqual(v.handed_back.name, "Sam");
  assert.deepStrictEqual(v.offers.map((o) => o.tradie_id), [tid2], "Ben's offer is back");
  // Sam doesn't get it again
  const f = expectOk(await api("GET", "tradie/feed", null, TRADIE));
  assert.ok(!f.offers.some((o) => o.id === job.id));
  expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST));
});

test("late arrival forfeits the call-out payout", async () => {
  await db.q("update tradies set online = false where id = (select id from tradies where first_name = 'Ben')");
  const job = await newJob();
  await offerAndBook(job, TRADIE, 20);
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIE));
  await db.q("update jobs set arrive_by = now() - interval '30 minutes' where id = $1", [job.id]);
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived" }, TRADIE));
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, TRADIE));
  const p = await db.one("select * from payouts where job_id = $1", [job.id]);
  assert.strictEqual(p.status, "forfeited"); assert.strictEqual(Number(p.amount), 0);
  // Problem report holds everything
  expectOk(await api("POST", `jobs/${job.id}/problem`, { text: "Still leaking" }, CUST));
  const j = await db.one("select * from jobs where id = $1", [job.id]);
  assert.strictEqual(j.status, "disputed"); assert.strictEqual(j.payout_hold, true);
  expectOk(await api("POST", "ops/action", { action: "cancel_and_refund", job_id: job.id }, OPS));
  assert.ok(S.refunds.length >= 1, "refunded");
});

test("no tradie online: request closes as no_offers after the wait, nothing charged", async () => {
  await db.q("update tradies set online = false");
  const job = await newJob(CUST2);
  await db.q("update jobs set offers_open_at = now() - interval '21 minutes' where id = $1", [job.id]);
  const t = expectOk(await api("POST", "ops/tick", {}, OPS));
  assert.ok(t.closed >= 1);
  const v = expectOk(await api("GET", `jobs/${job.id}`, null, CUST2));
  assert.strictEqual(v.status, "no_offers");
});

test("rules: outside zone, one open job at a time, offer limits, other people's jobs", async () => {
  const out = await api("POST", "jobs", { trade: "plumber", issue: "x", address: "1 George St, Sydney NSW 2000" }, CUST2);
  assert.strictEqual(out.status, 422); assert.strictEqual(out.body.error, "outside_zone");
  await db.q("update tradies set online = true, last_seen_at = now()");
  const job = await newJob(CUST2);
  assert.strictEqual((await api("POST", "jobs", { trade: "plumber", issue: "x", address: "1 Arden St, Coogee NSW 2034" }, CUST2)).status, 409);
  assert.strictEqual((await api("GET", `jobs/${job.id}`, null, CUST)).status, 404, "can't see someone else's job");
  assert.strictEqual((await api("POST", `tradie/offers/${job.id}`, { eta_min: 700 }, TRADIE)).status, 400, "ETA beyond today refused");
  assert.strictEqual((await api("POST", `jobs/${job.id}/book`, { offer_id: "00000000-0000-4000-8000-000000000000" }, CUST2)).status, 409);
  assert.strictEqual((await api("GET", "jobs/current", null)).status, 401, "sign-in required");
  expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST2));
});

test("ops can suspend a tradie from the sheet, which takes them offline", async () => {
  const t = await db.one("select id from tradies where first_name = 'Sam'");
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: t.id, status: "suspended" }, OPS));
  const after = await db.one("select online, status from tradies where id = $1", [t.id]);
  assert.deepStrictEqual([after.online, after.status], [false, "suspended"]);
  assert.strictEqual((await api("POST", "tradie/online", { online: true }, TRADIE)).status, 403);
});

test("the Stripe webhook books a job if the phone dropped out, and payouts auto-release", async () => {
  // Sam is suspended by the previous test; bring him back.
  const sam = await db.one("select id from tradies where first_name = 'Sam'");
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: sam.id, status: "active" }, OPS));
  expectOk(await api("POST", "tradie/online", { online: true }, TRADIE));
  await db.q("update tradies set online = false where first_name = 'Ben'");

  // Booking confirmed by webhook only
  const job = await newJob();
  expectOk(await api("POST", `tradie/offers/${job.id}`, { eta_min: 40 }, TRADIE));
  const v = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: v.offers[0].offer_id }, CUST));
  S.authorise(b.payment_intent);
  S.webhooks = { constructEvent: (raw, sig) => { if (sig !== "good") throw new Error("bad sig"); return JSON.parse(raw.toString()); } };
  const hook = require("../api/stripe-webhook");
  const call = async (evt, sig = "good") => {
    const { Readable } = require("stream");
    const req = Readable.from([Buffer.from(JSON.stringify(evt))]); req.method = "POST"; req.headers = { "stripe-signature": sig };
    let status; const res = { statusCode: 200, end() { status = this.statusCode; } };
    await hook(req, res); return status;
  };
  assert.strictEqual(await call({ id: "evt_1" }, "bad"), 400, "unsigned events refused");
  const evt = { id: "evt_2", type: "payment_intent.amount_capturable_updated", data: { object: { id: b.payment_intent, metadata: { kind: "call_out", job_id: job.id } } } };
  assert.strictEqual(await call(evt), 200);
  assert.strictEqual((await db.one("select status from jobs where id = $1", [job.id])).status, "booked");
  assert.strictEqual(await call(evt), 200, "duplicate delivery is fine");

  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIE));
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived" }, TRADIE));

  // Auto-release after the wait if the customer never confirms
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, TRADIE));
  await db.q("update payouts set release_after = now() - interval '1 minute' where job_id = $1", [job.id]);
  const t = expectOk(await api("POST", "ops/tick", {}, OPS));
  assert.ok(t.released >= 1);
  const outs = await db.q("select status from payouts where job_id = $1", [job.id]);
  assert.ok(outs.every((o) => o.status === "released"));
});
