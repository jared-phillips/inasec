/*
  Vetting, badges, the arrival code and the paperwork. The 5 November build.

  Six things are tested here, and each one is tested for the promise it makes rather than for the code path:

    1. A tradie whose ABN and licence come back clear from the registers is live without anyone approving
       them, and one whose checks don't come back clear is not.
    2. An expired certificate pauses the trades it covers and leaves the rest earning.
    3. The badges a customer sees are the ones the tradie actually holds, with verified kept apart from
       declared, and they disappear the moment a certificate lapses.
    4. The arrival code proves attendance: a wrong code is refused, arriving without one still works but earns
       no automatic payout release, and the customer confirming the job releases it.
    5. The first-payout line is in front of a tradie before they wait for the money.
    6. Every job produces a PDF for the customer and one for the tradie, with the right numbers on them.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.OPS_SHARED_SECRET = "v".repeat(40);
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "v".repeat(32);
process.env.GEOCODER = "none";

const OPS = "v".repeat(40);
const R = require("../api/_lib/rules");
const C = R.C();
const FUTURE = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
const SOON = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);

let api, db, S, CR, pushes = [], texts = [], pool, signIn;
const expectOk = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

/*
  The registers, faked. Verification is the whole point of auto-activation, so the tests have to be able to
  make a register say yes and say no. Patched on the module the real code requires, so the code path under
  test is the production one.
*/
const register = { abn: { ok: true, status: "Active", name: "SAM REYES PLUMBING", gst: true }, licence: { ok: true, status: "Current", expiry: FUTURE, classes: ["Plumbing"], name: "Reyes" } };
test.before(async () => {
  process.env.ABR_GUID = "test-guid";
  process.env.NSW_API_KEY = "test-key";
  const vt = require("../api/verify-tradie");
  vt.checkAbn = async () => register.abn;
  vt.checkLicence = async () => register.licence;
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  CR = require("../api/_lib/credentials");
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async (sub, msg) => { pushes.push(JSON.parse(msg)); } });
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
});
test.after(async () => { await pool.end(); });

let nth = 500;
const newPhone = () => "+6147" + String(++nth).padStart(7, "0");
const newCustomer = () => signIn(newPhone());
const arrivalCode = async (id) => (await db.one("select arrival_code from jobs where id = $1", [id])).arrival_code;
const payout = (id) => db.one("select * from payouts where job_id = $1 and kind = 'call_out'", [id]);

// Apply, with nobody approving anything. Stripe payouts finished separately, as in production.
// Push is turned on first so the tests can read what the tradie was actually told.
async function apply(token, { first = "Sam", trades = ["plumber"], extra = {} } = {}) {
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.test/v" + nth, keys: { p256dh: "k", auth: "a" } } }, token), "push");
  expectOk(await api("POST", "tradie/apply", Object.assign({
    first_name: first, last_name: "Reyes", email: first.toLowerCase() + nth + "@example.com", business_name: first + " Plumbing",
    abn: "51824753556", licence_number: "312447C", licence_state: "NSW", licence_type: "Contractor", licence_expiry: FUTURE,
    trades, postcodes: [], vehicle: "White HiAce, CXY82K",
    insurer: "Example Mutual", insurance_cover: "$20M", insurance_expiry: FUTURE,
    terms: true, code_of_conduct: true, on_platform: true,
  }, extra), token), "apply");
  return expectOk(await api("GET", "tradie/me", null, token));
}
async function payouts(token, id) {
  expectOk(await api("POST", "tradie/payouts/setup", {}, token), "payouts setup");
  const row = await db.one("select stripe_account_id from tradies where id = $1", [id]);
  S.accounts[row.stripe_account_id].payouts_enabled = true;
  return expectOk(await api("GET", "tradie/payouts/status", null, token));
}
async function live(token, opts) {
  const me = await apply(token, opts);
  await payouts(token, me.tradie.id);
  expectOk(await api("POST", "tradie/online", { online: true }, token), "online");
  return me.tradie.id;
}
async function request(token, trade = "plumber") {
  return expectOk(await api("POST", "jobs", { trade, issue: "Burst pipe", address: "12 Arden St, Coogee NSW 2034", postcode: "2034", name: "Jane" }, token), "request");
}
// Book the first offer and take the job to "arrived", optionally without the code.
async function toArrived(CUST, TRADIE, job, { code = true } = {}) {
  const j = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const offer = j.offers[0];
  const hold = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: offer.offer_id }, CUST), "hold");
  S.authorise(hold.payment_intent);
  expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: hold.payment_intent }, CUST), "book");
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIE));
  const body = code ? { status: "arrived", code: await arrivalCode(job.id) } : { status: "arrived", no_code: true, no_code_why: "nobody came to the door with a phone" };
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, body, TRADIE), "arrived");
  return offer;
}
async function offerOn(TRADIE, job, tier = "fast") {
  return api("POST", `tradie/offers/${job.id}`, { tier }, TRADIE);
}

/* ---------------------------------------------------------------- 1. verified, declared, auto-activation */

test("a clear licence and ABN activates the profile with nobody approving it", async () => {
  const token = await newCustomer();
  const me = await apply(token, { first: "Ada" });
  assert.strictEqual(me.tradie.status, "active", "live the moment the registers came back clear");
  assert.strictEqual(me.tradie.activated_by, "auto", "and the record says nobody did it by hand");
  assert.ok(me.tradie.saas_free_until, "the free year starts from activation, as it would on approval");
  assert.ok(pushes.some((p) => /live on InaSec/i.test(p.title)), "they're told");

  // Verified and declared are held apart, because customers are told which is which.
  const byKind = Object.fromEntries(me.credentials.map((c) => [c.kind, c]));
  assert.strictEqual(byKind.abn.verified, true);
  assert.strictEqual(byKind.licence.verified, true);
  assert.strictEqual(byKind.licence.verify_status, "Current", "the register's own word for it");
  assert.strictEqual(byKind.public_liability.verified, false, "insurance is declared, never verified");
  assert.strictEqual(byKind.public_liability.declared, true);
  assert.strictEqual(byKind.public_liability.held, true);
  // The ABR knows whether they charge GST, which their invoices need.
  assert.strictEqual((await db.one("select gst_registered from tradies where id = $1", [me.tradie.id])).gst_registered, true);

  // Still can't be dispatched until Stripe is finished -- that gate is unchanged, and it isn't a trade pause.
  assert.strictEqual(me.tradie.payouts_enabled, false);
  assert.strictEqual((await api("POST", "tradie/online", { online: true }, token)).status, 403);
  assert.deepStrictEqual(me.tradie.paused_trades, []);
});

test("a licence the register won't vouch for waits for a person, and the app says why", async () => {
  register.licence = { ok: false, status: "Not found" };
  const token = await newCustomer();
  const me = await apply(token, { first: "Nic" });
  assert.strictEqual(me.tradie.status, "verifying", "no activation on a check that didn't come back clear");
  assert.strictEqual(me.tradie.needs_review, true);
  const lic = me.credentials.find((c) => c.kind === "licence");
  assert.strictEqual(lic.verified, false);
  assert.strictEqual(lic.verify_status, "Not found", "and the tradie can see what the register said");

  // Ops checking it by hand is the only other way in, and it activates them on the spot.
  const row = await db.one("select id from tradie_credentials where tradie_id = $1 and kind = 'licence'", [me.tradie.id]);
  const out = expectOk(await api("POST", "ops/action", { action: "credential_check", credential_id: row.id, result: "pass", note: "Checked on the register by hand", by: "jared" }, OPS));
  assert.strictEqual(out.status, "active");
  register.licence = { ok: true, status: "Current", expiry: FUTURE, classes: ["Plumbing"], name: "Reyes" };
});

test("without register keys nothing is guessed: the application falls to manual review as before", async () => {
  const keys = [process.env.ABR_GUID, process.env.NSW_API_KEY];
  delete process.env.ABR_GUID; delete process.env.NSW_API_KEY;
  try {
    const token = await newCustomer();
    const me = await apply(token, { first: "Ivy" });
    assert.strictEqual(me.tradie.status, "verifying");
    assert.strictEqual(me.credentials.find((c) => c.kind === "abn").verified, false);
  } finally { process.env.ABR_GUID = keys[0]; process.env.NSW_API_KEY = keys[1]; }
});

/* ---------------------------------------------------------------- 2. expiry pauses trades, not accounts */

test("a credential scoped to some trades pauses those and leaves the others earning", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Lee", trades: ["plumber", "locksmith"] });
  const CUST = await newCustomer();

  /*
    ARCtick is the scoped credential in the real config: it covers split-system work and nothing else. There
    is no air-conditioning trade yet, so for this test it is pointed at plumbing, which exercises the same
    engine and the same dispatch query on trades that exist. A licence covers every trade (Jared, 6 Nov), so
    it can't show scoping; the test below it covers that case.
  */
  const arctick = C.credentials.find((c) => c.kind === "arctick");
  const covered = arctick.covers;
  arctick.covers = ["plumber"];
  try {
  expectOk(await api("POST", "tradie/credentials", { kind: "arctick", number: "AU12345", expiry: FUTURE }, token), "arctick");
  await db.q("update tradie_credentials set expiry = current_date - 1 where tradie_id = $1 and kind = 'arctick'", [id]);
  const after = await CR.assess(id);
  assert.deepStrictEqual(after.paused_trades, ["plumber"]);
  assert.match(after.paused_reason, /ARCtick/);
  assert.strictEqual((await db.one("select status, online from tradies where id = $1", [id])).status, "active", "the account is untouched");
  assert.strictEqual((await db.one("select online from tradies where id = $1", [id])).online, true, "and they stay online for what they can still do");

  const plumbing = await request(CUST, "plumber");
  assert.strictEqual(plumbing.offers.length, 0, "no plumbing work while the licence is expired");
  assert.strictEqual((await offerOn(token, plumbing)).status, 403, "and they can't offer on it either");
  // The alert names them rather than leaving it looking like a thin market.
  const ev = await db.one("select detail from job_events where job_id = $1 and kind = 'no_tradie_online'", [plumbing.id]);
  assert.ok(ev.detail.blocked_tradies.includes(id), "ops are told who was held back");
  assert.match(ev.detail.blocked_why.join(" "), /licence/i);
  expectOk(await api("POST", `jobs/${plumbing.id}/cancel`, {}, CUST));

  const locks = await request(CUST, "locksmith");
  expectOk(await offerOn(token, locks), "locksmith work still goes ahead");
  expectOk(await api("POST", `jobs/${locks.id}/cancel`, {}, CUST));

  // Renewing it in their own app puts them straight back on, with nobody at our end involved.
  const saved = expectOk(await api("POST", "tradie/credentials", { kind: "arctick", number: "AU12345", expiry: FUTURE }, token));
  assert.deepStrictEqual(saved.paused_trades, []);
  const plumbing2 = await request(CUST, "plumber");
  expectOk(await offerOn(token, plumbing2), "and plumbing is back");
  expectOk(await api("POST", `jobs/${plumbing2.id}/cancel`, {}, CUST));
  } finally { arctick.covers = covered; }
  await db.q("update tradies set online = false where id = $1", [id]);
});

test("expired insurance covers every trade, so it takes them offline -- and says which document", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Mo", trades: ["plumber"] });
  await db.q("update tradie_credentials set expiry = current_date - 1 where tradie_id = $1 and kind = 'public_liability'", [id]);
  const after = await CR.assess(id);
  assert.deepStrictEqual(after.paused_trades, ["plumber"]);
  assert.strictEqual((await db.one("select online from tradies where id = $1", [id])).online, false, "nothing left to be online for");
  const back = await api("POST", "tradie/online", { online: true }, token);
  assert.strictEqual(back.status, 403);
  assert.match(back.body.message, /Public liability/, "the refusal names the document, not a policy");
  assert.match(back.body.message, /straight back on/, "and says the fix is theirs");
  assert.ok(pushes.some((p) => /taken offline/i.test(p.title)));
});

test("a certificate about to expire is warned about in time, once per threshold", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Pia" });
  await db.q("update tradie_credentials set expiry = $2, warned_days = '{}' where tradie_id = $1 and kind = 'public_liability'", [id, SOON]);
  texts.length = 0; pushes.length = 0;
  const n = await CR.warnExpiring();
  assert.ok(n >= 1, "a warning went out");
  const told = pushes.find((p) => /Public liability/i.test(p.title));
  assert.ok(told, "pushed");
  assert.match(told.body, /we have to pause your jobs/, "says what stops working, not that a document is expiring");
  assert.ok(texts.some((t) => /Public liability/i.test(t.body)), "and texted, because that's the one they read");
  assert.strictEqual(await CR.warnExpiring(), 0, "the same threshold never fires twice");
  await db.q("update tradies set online = false where id = $1", [id]);
});

/*
  The onboarding call. Jared's decision, 6 November: it still happens, but it happens after they go live
  rather than in front of it, because it is where the rep sets the tradie's fee card and a tradie who never
  has it sits on the default prices.
*/
test("the onboarding call is chased after going live, not waited on before it", async () => {
  const token = await newCustomer();
  const me = await apply(token, { first: "Jo" });
  assert.strictEqual(me.tradie.status, "active", "the call never held up activation");
  assert.strictEqual(me.tradie.onboarding_call_at, null);
  assert.ok(pushes.some((p) => /book your 15-minute call/i.test(p.body || "")), "and they're asked for it");

  // Ops are told at once that nobody has set this tradie's prices.
  const live = await db.one("select detail from job_events where kind = 'tradie_activated' and detail->>'tradie_id' = $1", [me.tradie.id]);
  assert.match(live.detail.onboarding_call, /default fee card/);

  // Too new to chase.
  assert.strictEqual(await require("../api/_lib/ops").chaseCalls(), 0);
  await db.q("update tradies set approved_at = now() - interval '5 days' where id = $1", [me.tradie.id]);
  assert.strictEqual(await require("../api/_lib/ops").chaseCalls(), 1, "after callChaseDays, ops hear about it");
  const chase = await db.one("select * from job_events where kind = 'onboarding_call_overdue' and detail->>'tradie_id' = $1", [me.tradie.id]);
  assert.ok(chase.alert);
  assert.match(chase.detail.why, /default fee card/);
  assert.strictEqual(await require("../api/_lib/ops").chaseCalls(), 0, "once, not every day");

  // And recording it from the sheet says whether their prices were actually set.
  const out = expectOk(await api("POST", "ops/action", { action: "tradie_call_done", tradie_id: me.tradie.id, by: "rep" }, OPS));
  assert.ok(out.onboarding_call_at);
  assert.strictEqual(out.fee_card, "default", "the reminder that matters while the rep still has them on the phone");
  assert.ok((expectOk(await api("GET", "tradie/me", null, token))).tradie.onboarding_call_at);
});

test("a licence is required for every trade, not only the ones NSW licenses", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Kit", trades: ["plumber", "locksmith"] });
  await db.q("update tradie_credentials set expiry = current_date - 1 where tradie_id = $1 and kind = 'licence'", [id]);
  const after = await CR.assess(id);
  assert.deepStrictEqual(after.paused_trades.sort(), ["locksmith", "plumber"], "an expired licence stops all their work");
  await db.q("update tradies set online = false where id = $1", [id]);
});

/*
  The tradies who were already on the platform when this shipped.

  They hold a licence and a certificate of currency in the old single columns on `tradies` and no credential
  rows at all. If the first assessment treated that as "holds nothing", it would pause every trade of every
  tradie we have, in one tick, on the day of the deploy. So the rows are built from what we already hold.
*/
test("a tradie from before credentials existed keeps working, and their rows are built from what we hold", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Ray" });
  await db.q("delete from tradie_credentials where tradie_id = $1", [id]);      // as an older row would look
  const after = await CR.assess(id);
  assert.deepStrictEqual(after.paused_trades, [], "nobody is paused by the deploy itself");
  const kinds = (await CR.rows(id)).map((r) => r.kind).sort();
  assert.ok(kinds.includes("licence") && kinds.includes("public_liability") && kinds.includes("abn"),
    "the licence and insurance we already had become rows: " + kinds.join(", "));
  const lic = (await CR.rows(id)).find((r) => r.kind === "licence");
  assert.strictEqual(lic.number, "312447C");
  assert.ok(CR.current(lic));
  await db.q("update tradies set online = false where id = $1", [id]);
});

/* ---------------------------------------------------------------- 3. badges */

test("the customer's offer card carries the badges the tradie actually holds", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Ben" });
  expectOk(await api("POST", "tradie/credentials", { kind: "police_check", issued_on: new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10) }, token));
  expectOk(await api("POST", "tradie/credentials", { kind: "warranty", detail: "12 months" }, token));

  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));
  const view = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const marks = view.offers[0].badges;
  const keys = marks.map((b) => b.key);
  assert.ok(keys.includes("licence"), "a licence we checked is shown");
  assert.ok(keys.includes("insured"));
  assert.ok(keys.includes("police"));
  assert.ok(keys.includes("warranty"));
  assert.strictEqual(marks.find((b) => b.key === "licence").verified, true, "verified, because the register said so");
  assert.strictEqual(marks.find((b) => b.key === "insured").verified, false, "declared, and not dressed up as more");
  assert.strictEqual(marks.find((b) => b.key === "insured").detail, "$20M cover");
  assert.match(marks.find((b) => b.key === "warranty").detail, /12 month warranty/);
  assert.ok(!keys.includes("rated"), "nothing claimed before it's earned");

  // The tradie's own screen: what they have, what they don't, and what the gap is worth.
  const me = expectOk(await api("GET", "tradie/me", null, token));
  assert.ok(me.profile.complete > 0 && me.profile.complete < 100);
  assert.ok(me.profile.next && me.profile.next.pitch, "one next step, with the reason to bother");
  assert.ok(me.profile.badges.some((b) => !b.earned), "and the gaps are visible");

  // A lapsed certificate takes its badge off the offer card at once: this is the customer-facing half of
  // pausing, and the reason a tradie cares about renewing before we have to chase them.
  await db.q("update tradie_credentials set expiry = current_date - 1 where tradie_id = $1 and kind = 'public_liability'", [id]);
  const again = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.ok(!again.offers[0].badges.map((b) => b.key).includes("insured"), "an expired certificate shows no badge");
  await db.q("update tradies set online = false where id = $1", [id]);
  expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST));
});

/* ---------------------------------------------------------------- 4. the arrival code */

test("the arrival code is the proof: right code pays out on the clock, no code waits for the customer", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Cam" });
  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));

  // The customer has the code from the moment the tradie sets off, and the tradie's app never holds it.
  const view = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const hold = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: view.offers[0].offer_id }, CUST));
  S.authorise(hold.payment_intent);
  expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: hold.payment_intent }, CUST));
  const booked = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.strictEqual(booked.arrival_code, null, "not before they've set off");
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIEless(token)));
  const onWay = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.match(String(onWay.arrival_code), /^\d{4}$/, "four digits, on the customer's screen");
  const feed = expectOk(await api("GET", "tradie/feed", null, token));
  assert.strictEqual(feed.job.arrival.wanted, true, "the tradie's app knows to ask");
  assert.ok(!JSON.stringify(feed).includes(onWay.arrival_code), "and is never given the code itself");

  // Arriving without it is refused until they say the customer can't give it.
  const bare = await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived" }, token);
  assert.strictEqual(bare.status, 400);
  assert.strictEqual(bare.body.error, "need_code");
  const wrong = await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived", code: String((Number(onWay.arrival_code) + 1) % 10000).padStart(4, "0") }, token);
  assert.strictEqual(wrong.status, 400);
  assert.strictEqual(wrong.body.error, "wrong_code");
  assert.match(wrong.body.message, /tries left/);
  assert.strictEqual((await db.one("select arrival_tries, arrived_at from jobs where id = $1", [job.id])).arrival_tries, 1, "a wrong try is counted, and nobody arrived");

  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived", code: onWay.arrival_code }, token), "right code");
  const j = await db.one("select * from jobs where id = $1", [job.id]);
  assert.ok(j.arrival_verified_at, "proof on file");
  assert.strictEqual(j.arrival_proof, "code");
  const confirmed = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.ok(confirmed.arrival_verified_at, "and the customer is told it was confirmed");

  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, token));
  const p = await payout(job.id);
  assert.ok(p.release_after, "a proven arrival releases on the usual clock");
  await db.q("update payouts set release_after = now() - interval '1 minute' where id = $1", [p.id]);
  assert.strictEqual(await require("../api/_lib/money").releaseDuePayouts(), 1, "and it goes out on its own");
  await db.q("update tradies set online = false where id = $1", [id]);
  void id;
});

test("arriving without the code still works, and costs only the automatic release", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Dee" });
  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));
  await toArrived(CUST, token, job, { code: false });

  // The money still came in: the customer authorised it at booking, and a tradie who turned up shouldn't be
  // out of pocket because nobody answered the door with a phone in their hand.
  const pay = await db.one("select * from payments where job_id = $1 and kind = 'call_out'", [job.id]);
  assert.strictEqual(pay.status, "captured", "the call-out is still taken");
  const j = await db.one("select * from jobs where id = $1", [job.id]);
  assert.strictEqual(j.arrival_verified_at, null);
  const alert = await db.one("select * from job_events where job_id = $1 and kind = 'arrival_unverified'", [job.id]);
  assert.ok(alert.alert, "ops are told, because this payout won't move on its own");

  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, token));
  const p = await payout(job.id);
  assert.strictEqual(p.status, "pending");
  assert.strictEqual(p.release_after, null, "no clock on an arrival nobody confirmed");
  assert.match(p.note, /wasn't confirmed/);
  assert.strictEqual(await require("../api/_lib/money").releaseDuePayouts(), 0, "so the sweep leaves it alone");

  // The customer confirming the job is proof enough, and it pays.
  const before = S.transfers.length;
  expectOk(await api("POST", `jobs/${job.id}/confirm`, { rating: 5 }, CUST));
  assert.strictEqual(S.transfers.length, before + 1, "confirmation releases it");
  assert.strictEqual((await payout(job.id)).status, "released");
  assert.strictEqual((await db.one("select arrival_proof from jobs where id = $1", [job.id])).arrival_proof, "customer_confirmed");
  await db.q("update tradies set online = false where id = $1", [id]);
});

test("ops can confirm an unconfirmed arrival, which starts the clock and nothing else", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Eve" });
  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));
  await toArrived(CUST, token, job, { code: false });
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, token));
  const before = S.transfers.length;
  const out = expectOk(await api("POST", "ops/action", { action: "confirm_arrival", job_id: job.id, by: "jared" }, OPS));
  assert.strictEqual(out.payouts, 1);
  assert.strictEqual(S.transfers.length, before, "confirming is not paying");
  const p = await payout(job.id);
  assert.ok(p.release_after, "it just joins the usual clock");
  assert.strictEqual(p.note, null);
  assert.strictEqual((await db.one("select arrival_proof from jobs where id = $1", [job.id])).arrival_proof, "ops");
  await db.q("update tradies set online = false where id = $1", [id]);
});

test("nobody home: the can't-get-in evidence is proof of attendance in its own right", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Fay" });
  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));
  await toArrived(CUST, token, job, { code: false });
  // The evidence flow proper is tested in unhappy.test.js; here it is driven straight to its completion to
  // check what it leaves behind, because a customer who was never there could not have given a code.
  const M = require("../api/_lib/money");
  await db.q("update jobs set no_access_at = now() - interval '1 hour' where id = $1", [job.id]);
  await db.tx(async (x) => {
    const j = await x.one(`update jobs set status = 'completed', completed_at = now(),
        arrival_verified_at = coalesce(arrival_verified_at, now()), arrival_proof = coalesce(arrival_proof, 'no_access_evidence')
      where id = $1 and status = 'arrived' returning *`, [job.id]);
    await M.createPayouts(x, j);
  });
  const p = await payout(job.id);
  assert.ok(p.release_after, "a nobody-home job pays out on the usual clock");
  assert.strictEqual((await db.one("select arrival_proof from jobs where id = $1", [job.id])).arrival_proof, "no_access_evidence");
  await db.q("update tradies set online = false where id = $1", [id]);
});

/* ---------------------------------------------------------------- 5. payout expectations */

test("a tradie with no money through yet is told the first payout takes longer", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Gus" });
  const e = expectOk(await api("GET", "tradie/earnings", null, token));
  assert.strictEqual(e.first_payouts, C.copy.firstPayouts);
  assert.match(e.first_payouts, /completely normal/, "in the words we settled on");
  await db.q("update tradies set online = false where id = $1", [id]);
});

/* ---------------------------------------------------------------- 6. invoices */

test("every finished job makes a customer invoice and a tradie statement, with the right numbers", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Hal" });
  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));
  await toArrived(CUST, token, job);
  expectOk(await api("POST", `tradie/jobs/${job.id}/repair`, { agreed: "420", note: "New mixer tap" }, token));
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "completed" }, token));
  expectOk(await api("POST", `jobs/${job.id}/confirm`, { rating: 5 }, CUST));

  const invoice = require("../api/_lib/invoice");
  // The text drawn on the page, in order. Joined with spaces because a long line is wrapped across several
  // draw calls, and a sentence split in two is still the sentence we put there.
  const text = (buf) => buf.toString("latin1").match(/\((.*?)\) Tj/g).map((s) => s.slice(1, -4)).join(" ");

  // Without a company ABN a document cannot call itself a tax invoice, and it says so rather than pretending.
  C.company.abn = ""; C.company.legalName = "";
  const plain = await invoice.forCustomer(job.id);
  assert.ok(plain.buffer.slice(0, 5).toString() === "%PDF-", "a real PDF");
  assert.match(text(plain.buffer), /Receipt/);
  assert.match(text(plain.buffer), /not a tax invoice/);
  assert.match(plain.filename, /receipt/);

  C.company.legalName = "InaSec Pty Ltd"; C.company.abn = "12 345 678 901"; C.company.gstRegistered = true;
  const cust = await invoice.forCustomer(job.id);
  const ct = text(cust.buffer);
  assert.match(ct, /Tax invoice/);
  assert.match(ct, /12 345 678 901/);
  assert.match(ct, /\$190\.00/, "the call-out");
  assert.match(ct, /\$6\.99/, "the booking fee");
  assert.match(ct, /\$196\.99/, "and the total actually charged");
  assert.match(ct, /Hal Plumbing/, "the tradie is named as the supplier of the call-out");
  assert.match(ct, /as agent for your tradie/);
  assert.match(ct, /Includes GST/, "GST, because both sides are registered");
  assert.match(ct, /Repair work is not on this invoice/, "the $420 is theirs to invoice, and the customer is told");
  assert.match(ct, /\$420\.00/);
  assert.match(cust.filename, /tax-invoice/);

  const stmt = await invoice.forTradie(job.id);
  const st = text(stmt.buffer);
  assert.match(st, /Job statement/);
  assert.match(st, /\$190\.00/, "what was collected");
  assert.match(st, /-\$57\.00/, "our 30%");
  assert.match(st, /\$133\.00/, "and what they get");
  assert.match(st, /Paid to you/);
  assert.match(st, /you invoice it yourself/, "the repair money is not ours to account for");

  // Reachable over the API by the two people it belongs to, and nobody else.
  const mine = await api("GET", `jobs/${job.id}/invoice.pdf`, null, CUST);
  assert.strictEqual(mine.status, 200);
  const theirs = await api("GET", `tradie/jobs/${job.id}/statement.pdf`, null, token);
  assert.strictEqual(theirs.status, 200);
  const nosy = await api("GET", `jobs/${job.id}/invoice.pdf`, null, await newCustomer());
  assert.strictEqual(nosy.status, 404, "somebody else's invoice is not theirs to read");

  // A quarter on one page, which is the thing a sole trader actually wants from us.
  const period = await invoice.forPeriod(id, new Date(Date.now() - 80 * 86400000).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10));
  const pt = text(period.buffer);
  assert.strictEqual(period.jobs, 1);
  assert.match(pt, /Statement/);
  assert.match(pt, /\$133\.00/);
  assert.match(pt, /Paid or due to you/);
  assert.match(pt, /\$420\.00/, "repair work is named as theirs, outside our totals");
  await db.q("update tradies set online = false where id = $1", [id]);
});

test("there is nothing to invoice before anyone has been on site", async () => {
  const token = await newCustomer();
  const id = await live(token, { first: "Ida" });
  const CUST = await newCustomer();
  const job = await request(CUST);
  expectOk(await offerOn(token, job));
  const r = await api("GET", `jobs/${job.id}/invoice.pdf`, null, CUST);
  assert.strictEqual(r.status, 409);
  assert.match(r.body.message, /once your tradie has been on site/);
  await db.q("update tradies set online = false where id = $1", [id]);
  expectOk(await api("POST", `jobs/${job.id}/cancel`, {}, CUST));
});

/* ---------------------------------------------------------------- the Ops sheet sees all of it */

test("the Ops sheet gets the credentials, the pause and the arrival proof", async () => {
  const out = expectOk(await api("GET", "ops/export?since=1970-01-01T00:00:00.000Z", null, OPS));
  assert.ok(out.tables.Credentials.length, "a row per licence and certificate");
  const row = out.tables.Credentials[0];
  ["credential_id", "tradie_id", "kind", "status", "expiry", "days_left", "verify_status"].forEach((k) => assert.ok(k in row, "Credentials has " + k));
  const t = out.tables.Tradies[0];
  ["paused_trades", "paused_reason", "activated_by", "gst_registered"].forEach((k) => assert.ok(k in t, "Tradies has " + k));
  const withArrival = out.tables.Jobs.find((j) => j.arrival_proof);
  assert.ok(withArrival, "and jobs carry how the arrival was proven");
});

// Signing in is per-phone; the tradie's own token is what the tradie routes want. Kept as a named helper so
// the arrival-code test above reads as one story rather than a shuffle of tokens.
function TRADIEless(token) { return token; }
