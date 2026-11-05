/*
  The unhappy paths, and the next best action at each one.

  These are the journeys nobody demos: we're shut, nobody is online, the tradie is late, the job couldn't be
  finished. Each one is tested for the same three things -- the customer is told the truth about what happened,
  they are given something to do next that has a real chance of working, and nobody is charged for a service
  they didn't get.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.OPS_SHARED_SECRET = "u".repeat(40);
process.env.APP_URL = "https://wizzrepairs.com";
process.env.AUTH_SECRET = "test-secret-" + "u".repeat(32);
process.env.GEOCODER = "none";

const OPS = "u".repeat(40);
const R = require("../api/_lib/rules");
const C = R.C();

let api, db, S, pushes = [], texts = [], pool, signIn;
const expectOk = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async (sub, msg) => { pushes.push(JSON.parse(msg)); } });
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
});
test.after(async () => { await pool.end(); });

let nth = 300;
const newPhone = () => "+6148" + String(++nth).padStart(7, "0");
const newCustomer = () => signIn(newPhone());

async function onboard(token, first) {
  expectOk(await api("POST", "tradie/apply", { first_name: first, last_name: "Hart", email: first.toLowerCase() + "@example.com",
    business_name: first + " Plumbing", abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [],
    vehicle: "White HiAce, CXY82K", terms: true, code_of_conduct: true, on_platform: true }, token), "apply");
  const me = expectOk(await api("GET", "tradie/me", null, token)).tradie;
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: me.id, status: "active" }, OPS), "approve");
  expectOk(await api("POST", "tradie/payouts/setup", {}, token), "payouts");
  const row = await db.one("select stripe_account_id from tradies where id = $1", [me.id]);
  S.accounts[row.stripe_account_id].payouts_enabled = true;
  expectOk(await api("GET", "tradie/payouts/status", null, token));
  expectOk(await api("POST", "tradie/online", { online: true }, token), "online");
  return me.id;
}
async function newTradie(first = "Sam") { const tok = await signIn(newPhone()); await onboard(tok, first); return tok; }

const request = (CUST, body = {}) => api("POST", "jobs", Object.assign({ trade: "plumber", issue: "Burst or leaking pipe",
  address: "12 Arden St, Coogee NSW 2034", name: "Jo", when: "now" }, body), CUST);

// A booked job, with the tradie yet to set off.
async function booked() {
  const CUST = await newCustomer(), TRADIE = await newTradie();
  const job = expectOk(await request(CUST), "create");
  expectOk(await api("POST", `tradie/offers/${job.id}`, { tier: "fast" }, TRADIE), "offer");
  const seen = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: seen.offers[0].offer_id }, CUST), "book");
  S.authorise(b.payment_intent);
  expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: b.payment_intent }, CUST), "booked");
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.example/" + job.id, keys: { p256dh: "k", auth: "a" } } }, CUST));
  return { id: job.id, cust: CUST, tradie: TRADIE };
}

/*
  Out of hours. We can't send anyone at 2am, but we can take a booking for a window, so being shut must not be
  a dead end: the request is refused with can_schedule, which is what moves the app onto the time picker.
*/
test("closed: an immediate request is refused with a way forward, and a scheduled one still goes through", async () => {
  const CUST = await newCustomer();
  const open = R.isOpen;
  R.isOpen = () => false;                       // pretend it's the middle of the night
  try {
    const shut = await request(CUST);
    assert.strictEqual(shut.status, 422);
    assert.strictEqual(shut.body.error, "closed");
    assert.strictEqual(shut.body.can_schedule, true, "the app is told there is a next step");
    assert.match(shut.body.message, /book the first window/i);

    // The same customer can still book a window for tomorrow.
    const start = Date.now() + 26 * 3600000;
    const j = expectOk(await request(CUST, { when: "schedule", window_start: start }), "scheduled while closed");
    assert.strictEqual(j.window.start, start);
    await db.q("update jobs set status = 'cancelled' where id = $1", [j.id]);
  } finally { R.isOpen = open; }
});

/*
  Nobody came. "Everyone is busy" and "nobody is online for that trade" look identical to the customer and need
  opposite next steps -- wait and retry, or book a time -- so the cause is recorded rather than averaged into
  one vague message.
*/
test("no offers: the cause is recorded, and the customer is told the true reason", async () => {
  const CUST = await newCustomer();
  const job = expectOk(await request(CUST), "create");        // no tradie online at all
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.example/none", keys: { p256dh: "k", auth: "a" } } }, CUST));
  await db.q(`update jobs set offers_open_at = now() - make_interval(mins => ${C.rules.noTradieMin + 1}) where id = $1`, [job.id]);
  pushes.length = 0;
  const after = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(after.status, "no_offers");
  assert.strictEqual(after.no_offers_cause, "none_online");
  assert.match(after.cancel_reason, /No one was online/i);
  assert.ok(pushes.some((p) => /online in your area/i.test(p.title)), "told what actually happened");
  assert.ok(pushes.some((p) => /haven't been charged/i.test(p.body)), "and that they're not paying for it");
  const paid = await db.one("select count(*)::int as n from payments where job_id = $1 and status = 'captured'", [job.id]);
  assert.strictEqual(paid.n, 0, "nothing charged");

  // Now with a tradie online who simply never answers: the request was put in front of someone, so trying
  // again in a few minutes is worth offering.
  const CUST2 = await newCustomer();
  await newTradie("Nell");
  const job2 = expectOk(await request(CUST2), "create with a tradie online");
  await db.q(`update jobs set offers_open_at = now() - make_interval(mins => ${C.rules.noTradieMin + 1}) where id = $1`, [job2.id]);
  const after2 = expectOk(await api("GET", `jobs/${job2.id}`, null, CUST2));
  assert.strictEqual(after2.status, "no_offers");
  assert.strictEqual(after2.no_offers_cause, "all_busy");
  assert.match(after2.cancel_reason, /already on a job/i);
});

/*
  The tradie is past the band they offered plus the grace period. Cancelling is free at that point, which the
  customer has no way of knowing, so we tell them -- once.
*/
test("late tradie: the customer is told once that cancelling is now free", async () => {
  const { id, cust: CUST } = await booked();
  const J = require("../api/_lib/jobs");

  pushes.length = 0;
  assert.strictEqual(await J.tellCustomerLate(), 0, "a tradie who is on time is left alone");

  await db.q(`update jobs set arrive_by = now() - make_interval(mins => ${C.rules.lateGraceMin + 1}) where id = $1`, [id]);
  assert.strictEqual(await J.tellCustomerLate(), 1, "past the grace period, say so");
  assert.ok(pushes.some((p) => /running late/i.test(p.title)), "the customer hears about it");
  assert.ok(pushes.some((p) => /cancel for free/i.test(p.body)), "and is told the one thing they don't know");
  assert.strictEqual(await J.tellCustomerLate(), 0, "and we don't keep saying it");

  // The app's own cancellation terms agree: free, right now.
  const view = expectOk(await api("GET", `jobs/${id}`, null, CUST));
  assert.strictEqual(view.cancel.fee, 0, "free to cancel");
  assert.ok(view.late_told_at, "and the sheet can see we told them");
  const ev = await db.q("select kind from job_events where job_id = $1 and kind = 'late'", [id]);
  assert.strictEqual(ev.length, 1, "one line for ops");
});

/*
  A tradie who is approved and online but hasn't finished Stripe payouts is filtered out of dispatch, so the
  customer is told "no one is online in your area" — our problem wearing their coat. The alert has to say so,
  or it looks like a thin market for as long as nobody checks.
*/
test("nobody came because a tradie was blocked on payouts: the alert says which", async () => {
  const CUST = await newCustomer();
  const TRADIE = await newCustomer();                 // sign-in only; onboarded below without payouts
  expectOk(await api("POST", "tradie/apply", { first_name: "Mo", last_name: "Hart", email: "mo@example.com",
    business_name: "Mo Plumbing", abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [],
    vehicle: "Van, ABC123", terms: true, code_of_conduct: true, on_platform: true }, TRADIE));
  const me = expectOk(await api("GET", "tradie/me", null, TRADIE)).tradie;
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: me.id, status: "active" }, OPS));
  // Approved, online, right trade — and payouts never finished. Nobody else is online, so this is the only
  // tradie the job could have gone to.
  await db.q("update tradies set online = false");
  await db.q("update tradies set online = true, last_seen_at = now(), payouts_enabled = false where id = $1", [me.id]);

  const job = expectOk(await request(CUST), "create");
  const ev = await db.one("select detail from job_events where job_id = $1 and kind = 'no_tradie_online'", [job.id]);
  assert.strictEqual(ev.detail.blocked_on_payouts, 1, "the alert counts the tradie we couldn't use");
  assert.ok(ev.detail.blocked_tradies.includes(me.id), "and names them, so ops can chase it");

  // And again when the request finally closes.
  await db.q(`update jobs set offers_open_at = now() - make_interval(mins => ${C.rules.noTradieMin + 1}) where id = $1`, [job.id]);
  const after = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(after.no_offers_cause, "none_online");
  const closed = await db.one("select detail from job_events where job_id = $1 and kind = 'no_offers'", [job.id]);
  assert.strictEqual(closed.detail.blocked_on_payouts, 1);
  await db.q("update tradies set online = false where id = $1", [me.id]);
});

/*
  Repair work is agreed and paid directly between the two of them (31 Oct decision), so WizzRepairs holds no
  money and can't settle a disagreement with a refund. What it can do is keep a record and hold the call-out
  payout, which is what this tests.
*/
test("repair work: the agreed figure is recorded, shown to the customer, and can be disputed", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await booked();
  expectOk(await api("POST", `tradie/jobs/${id}/status`, { status: "on_way" }, TRADIE));
  expectOk(await api("POST", `tradie/jobs/${id}/status`, { status: "arrived" }, TRADIE));

  // Nothing to record is not a reason to save an empty row.
  assert.strictEqual((await api("POST", `tradie/jobs/${id}/repair`, {}, TRADIE)).status, 400);
  assert.strictEqual((await api("POST", `tradie/jobs/${id}/repair`, { agreed: "99999" }, TRADIE)).status, 400, "a silly figure is refused");

  pushes.length = 0;
  expectOk(await api("POST", `tradie/jobs/${id}/repair`, { agreed: "$420", note: "New mixer tap supplied and fitted" }, TRADIE), "record");
  assert.ok(pushes.some((p) => /\$420/.test(p.title)), "the customer is told what was recorded");
  assert.ok(pushes.some((p) => /doesn't charge this/i.test(p.body)), "and that we aren't charging it");

  const view = expectOk(await api("GET", `jobs/${id}`, null, CUST));
  assert.strictEqual(view.repair.agreed, 420);
  assert.match(view.repair.note, /mixer tap/);

  // Our own charge is untouched: the call-out and the booking fee, and nothing else.
  expectOk(await api("POST", `tradie/jobs/${id}/status`, { status: "completed" }, TRADIE));
  const charged = await db.one("select sum(amount_captured)::numeric as n from payments where job_id = $1", [id]);
  assert.strictEqual(Number(charged.n), 196.99, "we charged the call-out total and not a cent of the repair");

  // The customer says that isn't what was agreed.
  const after = expectOk(await api("POST", `jobs/${id}/repair-dispute`, { text: "We agreed $300 and he changed it after." }, CUST), "dispute");
  assert.ok(after.repair.disputed_at);
  const job = await db.one("select payout_hold from jobs where id = $1", [id]);
  assert.strictEqual(job.payout_hold, true, "the only lever we have: hold the payout");
  const held = await db.one("select status from payouts where job_id = $1", [id]);
  assert.strictEqual(held.status, "held");
  const ev = await db.q("select kind from job_events where job_id = $1 and kind = 'repair_disputed' and alert", [id]);
  assert.strictEqual(ev.length, 1, "ops hears about it");

  // A dispute on a job with no record is refused rather than opened against nothing.
  const other = await booked();
  assert.strictEqual((await api("POST", `jobs/${other.id}/repair-dispute`, { text: "x" }, other.cust)).status, 409);
});

/*
  A card that doesn't authorise must not cost them the tradie. The offer stays open, so the app can put up a
  fresh card form; this checks the server leaves it open rather than tidying the booking away.
*/
test("card not authorised: the booking is refused and the offer is still there to retry", async () => {
  const CUST = await newCustomer(), TRADIE = await newTradie("Rae");
  const job = expectOk(await request(CUST), "create");
  expectOk(await api("POST", `tradie/offers/${job.id}`, { tier: "fast" }, TRADIE), "offer");
  const seen = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: seen.offers[0].offer_id }, CUST), "book");

  // Never authorised: the hold is still waiting on a card.
  const bad = await api("POST", `jobs/${job.id}/booked`, { payment_intent: b.payment_intent }, CUST);
  assert.strictEqual(bad.status, 402);
  assert.strictEqual(bad.body.error, "payment_not_authorised");
  assert.match(bad.body.message, /another card/i);

  const still = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(still.status, "offers", "the request is still open");
  assert.strictEqual(still.offers.length, 1, "and the offer is still there to try again with");

  // Second go, with a card that works.
  const b2 = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: seen.offers[0].offer_id }, CUST), "re-book");
  S.authorise(b2.payment_intent);
  const done = expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: b2.payment_intent }, CUST), "booked");
  assert.strictEqual(done.status, "booked");
  await db.q("update jobs set status = 'cancelled' where id = $1", [job.id]);
});

/*
  Nobody home. The customer pays a call-out for a visit that fixed nothing, which is the worst note a
  marketplace can end on, so the return visit is discounted. The discount comes out of our share: the tradie
  is paid exactly what they would have been.
*/
test("couldn't get in: the return visit is discounted, once, out of our share and not the tradie's", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await booked();
  expectOk(await api("POST", `tradie/jobs/${id}/status`, { status: "on_way" }, TRADIE));
  expectOk(await api("POST", `tradie/jobs/${id}/status`, { status: "arrived", lat: -33.9205, lng: 151.2577 }, TRADIE));
  // Straight to the end of the no-access flow: the evidence rules have their own test.
  await db.q(`update jobs set no_access_at = now() - interval '20 minutes', no_access_texted_at = now() - interval '20 minutes' where id = $1`, [id]);
  await db.q("insert into messages (job_id, sender, body) values ($1, 'tradie', 'Knocking')", [id]);
  pushes.length = 0;
  expectOk(await api("POST", `tradie/jobs/${id}/no-access`, {}, TRADIE), "finish as no access");

  const credit = Number(C.reattempt.credit);
  const granted = await db.one("select reattempt_credit, status from jobs where id = $1", [id]);
  assert.strictEqual(Number(granted.reattempt_credit), credit, "the credit is granted on the wasted visit");
  assert.ok(pushes.some((p) => p.body.indexOf("$" + credit) > -1), "and the customer is told about it");
  const view = expectOk(await api("GET", `jobs/${id}`, null, CUST));
  assert.strictEqual(view.reattempt.credit, credit);
  expectOk(await api("POST", `jobs/${id}/confirm`, { rating: 4 }, CUST));

  // Next booking: the hold is lower by exactly the credit, and the tradie's share is untouched.
  const T2 = await newTradie("Kit");
  const job2 = expectOk(await request(CUST), "second request");
  expectOk(await api("POST", `tradie/offers/${job2.id}`, { tier: "fast" }, T2), "offer");
  const seen = expectOk(await api("GET", `jobs/${job2.id}`, null, CUST));
  const full = seen.offers[0].total;
  const b = expectOk(await api("POST", `jobs/${job2.id}/book`, { offer_id: seen.offers[0].offer_id }, CUST), "book");
  assert.strictEqual(b.credit, credit, "the credit is applied at booking");
  assert.strictEqual(b.amount, Math.round((full - credit) * 100) / 100, "and comes straight off the total");
  S.authorise(b.payment_intent);
  expectOk(await api("POST", `jobs/${job2.id}/booked`, { payment_intent: b.payment_intent }, CUST), "booked");

  const spent = await db.one("select reattempt_used_on from jobs where id = $1", [id]);
  assert.strictEqual(spent.reattempt_used_on, job2.id, "spent, and we know where");

  expectOk(await api("POST", `tradie/jobs/${job2.id}/status`, { status: "on_way" }, T2));
  expectOk(await api("POST", `tradie/jobs/${job2.id}/status`, { status: "arrived" }, T2));
  expectOk(await api("POST", `tradie/jobs/${job2.id}/status`, { status: "completed" }, T2));
  const took = await db.one("select sum(amount_captured)::numeric as n from payments where job_id = $1", [job2.id]);
  assert.strictEqual(Number(took.n), Math.round((full - credit) * 100) / 100, "the customer paid less");
  const payout = await db.one("select gross, amount from payouts where job_id = $1 and kind = 'call_out'", [job2.id]);
  assert.strictEqual(Number(payout.gross), seen.offers[0].call_out, "the tradie's gross is the full call-out");
  assert.ok(Number(took.n) >= Number(payout.amount), "and we never pay out more than we took");

  // The credit is a one-off.
  await db.q("update jobs set status = 'confirmed' where id = $1", [job2.id]);
  const T3 = await newTradie("Lou");
  const job3 = expectOk(await request(CUST), "third request");
  expectOk(await api("POST", `tradie/offers/${job3.id}`, { tier: "fast" }, T3));
  const seen3 = expectOk(await api("GET", `jobs/${job3.id}`, null, CUST));
  const b3 = expectOk(await api("POST", `jobs/${job3.id}/book`, { offer_id: seen3.offers[0].offer_id }, CUST));
  assert.strictEqual(b3.credit, 0, "no second helping");
  assert.strictEqual(b3.amount, seen3.offers[0].total);
  await db.q("update jobs set status = 'cancelled' where id = $1", [job3.id]);
});

// A trade we don't cover. A callback is honest; a request that finds nobody is not.
test("a trade we don't cover becomes a callback, not a job that finds nobody", async () => {
  assert.strictEqual((await api("POST", "callbacks", { detail: "Air con leaking" })).status, 400, "we need a number to call");
  assert.strictEqual((await api("POST", "callbacks", { mobile: "0400000123" })).status, 400, "and something to go on");
  const r = expectOk(await api("POST", "callbacks", { mobile: "0400 000 123", detail: "Air conditioner leaking into the ceiling", postcode: "2034" }), "callback");
  assert.ok(r.id);
  const ex = expectOk(await api("GET", "ops/export", null, OPS));
  const row = ex.tables.Callbacks.find((c) => c.callback_id === r.id);
  assert.ok(row, "it lands in the sheet");
  assert.match(row.detail, /air conditioner/i);
  assert.strictEqual(row.status, "new");
});

// Demand clearly ahead of supply, said before someone waits twenty minutes to find out.
test("surge: said when jobs outnumber the tradies who can take them, and not before", async () => {
  const { surgeNow } = require("../api/_lib/customer");
  await db.q("update jobs set status = 'cancelled' where status = 'offers'");
  assert.strictEqual(await surgeNow(), false, "nothing waiting, nothing to say");

  // Three jobs waiting and nobody able to take them.
  await db.q("update tradies set online = false");
  for (let i = 0; i < 3; i++) {
    const CUST = await newCustomer();
    expectOk(await request(CUST), "queue filler");
  }
  assert.strictEqual(await surgeNow(), true, "three waiting and no one online is a surge");
  const cfg = expectOk(await api("GET", "public-config", null, null));
  assert.strictEqual(cfg.surge, true, "and the app is told through public-config");
  await db.q("update jobs set status = 'cancelled' where status = 'offers'");
});

/*
  The page that has to work when nothing else does. It is static on purpose, so the test is about the content:
  a number to ring and what to do while they wait.
*/
test("the outage page stands alone, with a number on it", async () => {
  const fs = require("node:fs"), path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "..", "app", "help.html"), "utf8");
  assert.match(html, /1300 000 000/, "a phone number");
  assert.match(html, /000/, "and 000 for an emergency");
  assert.ok(!/<script/i.test(html), "no script: it must render when the API is down");
  assert.ok(!/api\/v1/.test(html), "and it must not call us");
  const sw = fs.readFileSync(path.join(__dirname, "..", "app", "sw.js"), "utf8");
  assert.match(sw, /help\.html/, "the service worker keeps it available offline");
});
