/*
  Dispatch: who gets offered a job, in what order, through which channel, and when a shift ends.

  The thing being protected here is the tradie's inbox. A text you win one in ten of is spam and a text
  you win one in two of is a job, so every test below is really asking the same question: did we
  interrupt the fewest people, through the cheapest channel that works, and stop when we should have?
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.OPS_SHARED_SECRET = "d".repeat(40);
process.env.APP_URL = "https://wizzrepairs.com";
process.env.AUTH_SECRET = "test-secret-" + "d".repeat(32);
process.env.GEOCODER = "none";
process.env.RELAY_WEBHOOK_KEY = "k".repeat(32);

const OPS = "d".repeat(40);
const R = require("../api/_lib/rules");
const C = R.C();

let api, db, S, pushes = [], texts = [], calls = [], pool, signIn, relay, ops, J;
const expectOk = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async (sub, msg) => { pushes.push(JSON.parse(msg)); } });
  relay = require("../api/_lib/relay");
  relay.setDialer(async (to, url) => { calls.push({ to, url }); return "CA" + calls.length; });
  ops = require("../api/_lib/ops");
  J = require("../api/_lib/jobs");
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
});
test.after(async () => { await pool.end(); });
test.beforeEach(async () => { if (db) await allOffline(); });

let nth = 600;
const newPhone = () => "+6149" + String(++nth).padStart(7, "0");
const newCustomer = () => signIn(newPhone());

async function onboard(token, first, extra = {}) {
  expectOk(await api("POST", "tradie/apply", { first_name: first, last_name: "Reed", email: first.toLowerCase() + nth + "@example.com",
    business_name: first + " Plumbing", abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [],
    vehicle: "White HiAce, CXY82K", terms: true, code_of_conduct: true, on_platform: true }, token), "apply");
  const me = expectOk(await api("GET", "tradie/me", null, token)).tradie;
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: me.id, status: "active" }, OPS), "approve");
  expectOk(await api("POST", "tradie/payouts/setup", {}, token), "payouts");
  const row = await db.one("select stripe_account_id from tradies where id = $1", [me.id]);
  S.accounts[row.stripe_account_id].payouts_enabled = true;
  expectOk(await api("GET", "tradie/payouts/status", null, token));
  if (Object.keys(extra).length) await db.q(`update tradies set ${Object.keys(extra).map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [me.id, ...Object.values(extra)]);
  return me.id;
}
// A tradie, signed in, approved, payable and on shift. Returns the token, their id and their phone.
async function newTradie(first = "Sam", extra = {}) {
  const phone = newPhone();
  const tok = await signIn(phone);
  const id = await onboard(tok, first, extra);
  expectOk(await api("POST", "tradie/online", { online: true }, tok), "online");
  return { tok, id, phone };
}

const request = (CUST, body = {}) => api("POST", "jobs", Object.assign({ trade: "plumber", issue: "Burst or leaking pipe",
  address: "12 Arden St, Coogee NSW 2034", name: "Jo", when: "now" }, body), CUST);

const offeredTo = (jobId) => db.q("select tradie_id, wave, sms_at, voice_at from dispatches where job_id = $1 order by wave, notified_at", [jobId]);
const offeredToTradie = (jobId, tradieId) => db.one("select 1 as x from dispatches where job_id = $1 and tradie_id = $2", [jobId, tradieId]);
/*
  These tests share one database, so each one starts from an empty roster and an empty board. Both
  matter: a tradie an earlier test left on shift absorbs the wave we're trying to observe, and an open
  job an earlier test left behind is dispatched to the next tradie who comes on, which spends their
  hourly interruption budget before the test has even begun.
*/
async function allOffline() {
  await db.q("update tradies set online = false, online_until = null, snooze_until = null, offer_misses = 0 where true");
  await db.q("update jobs set status = 'no_offers' where status = 'offers'");
}
// Push only lands if there's a subscription to send it to, same as in production.
const subscribe = (tok, tag) => api("POST", "push/subscribe", { subscription: { endpoint: "https://push.example/" + tag, keys: { p256dh: "k", auth: "a" } } }, tok);
const age = (jobId, secs) => db.q("update dispatches set notified_at = now() - make_interval(secs => $2) where job_id = $1", [jobId, secs]);
const inbound = (phone, body) => api("POST", `sms/inbound?key=${process.env.RELAY_WEBHOOK_KEY}`, { From: phone, Body: body });

/*
  A booked window is not an emergency, so it goes to one tradie at a time. This is the single most
  important behaviour here: five tradies each getting a text they probably won't win is how you lose
  five tradies.
*/
test("a job that can wait goes to one tradie first, not to everyone", async () => {
  const CUST = await newCustomer();
  await newTradie("Ann"); await newTradie("Bo"); await newTradie("Cal");
  const job = expectOk(await request(CUST, { when: "today" }), "create");

  const first = await offeredTo(job.id);
  assert.equal(first.length, 1, "wave 1 should reach exactly one tradie, got " + first.length);
  assert.equal(first[0].wave, 1);

  // Inside the wave window nothing widens, however often the tick runs.
  await ops.tick();
  assert.equal((await offeredTo(job.id)).length, 1, "widened before its turn");

  // Once the wave has had its minute and nobody has offered, it widens.
  await db.q("update jobs set wave_at = now() - make_interval(secs => $2) where id = $1", [job.id, C.rules.waveSeconds + 5]);
  await ops.tick();
  const second = await offeredTo(job.id);
  assert.ok(second.length > 1, "should have widened after the wave window, still " + second.length);
  assert.ok(second.some((d) => d.wave === 2), "the new tradies should be marked as wave 2");
});

// The emergency is the exception: twenty seconds of hunting costs the customer more than a wasted push.
test("an emergency goes wide straight away", async () => {
  const CUST = await newCustomer();
  await newTradie("Dee"); await newTradie("Eli"); await newTradie("Fay");
  const job = expectOk(await request(CUST, { when: "now" }), "create");
  const d = await offeredTo(job.id);
  assert.ok(d.length >= 3, "the fast band should reach everyone available at once, got " + d.length);
  assert.ok(d.every((x) => x.wave === 1), "all of them on wave 1");
});

/*
  The ladder, per tradie. Push on its own first: pushing and texting in the same moment is exactly what
  makes dispatch feel like a bombardment, and a push that worked makes the text unnecessary.
*/
test("push first, a text only when the push went unanswered, and never twice", async () => {
  const CUST = await newCustomer();
  const t = await newTradie("Gus");
  const job = expectOk(await request(CUST), "create");

  texts.length = 0;
  await ops.tick();
  assert.equal(texts.length, 0, "texted immediately, which is the thing we're trying not to do");

  await age(job.id, C.rules.smsAfterSec + 5);
  await ops.tick();
  const sent = texts.filter((x) => x.to === t.phone);
  assert.equal(sent.length, 1, "expected exactly one offer text, got " + sent.length);
  assert.match(sent[0].body, /1=30m \$\d+/, "the bands and their prices are the accept, so they must be in the text");
  assert.match(sent[0].body, /9=pass/);

  // A second tick must not text them again -- the step is stamped on the dispatch row.
  await ops.tick();
  assert.equal(texts.filter((x) => x.to === t.phone).length, 1, "texted twice for one offer");
});

/*
  A call is the only thing a web app has that behaves like a native alert, and it is also the most
  intrusive, so it is opt-in and emergency-only.
*/
test("only a tradie who asked to be rung gets rung, and only on an emergency", async () => {
  const quiet = await newTradie("Hal");
  const keen = await newTradie("Ivy", { ring_for_urgent: true });

  // Not an emergency: nobody is rung, whatever they opted into.
  let job = expectOk(await request(await newCustomer(), { when: "today" }), "create");
  await age(job.id, C.rules.voiceAfterSec + 5);
  calls.length = 0;
  await ops.tick(); await ops.tick();
  assert.equal(calls.length, 0, "rang someone about a job that could wait");

  // An emergency: only the tradie who opted in.
  job = expectOk(await request(await newCustomer(), { when: "now" }), "create");
  await age(job.id, C.rules.voiceAfterSec + 5);
  calls.length = 0;
  // One channel per tradie per tick, so the text goes on the first and the call on the second.
  await ops.tick(); await ops.tick();
  assert.equal(calls.length, 1, "expected one call, got " + calls.length);
  assert.equal(calls[0].to, keen.phone);
  assert.ok(!calls.some((c) => c.to === quiet.phone), "rang a tradie who never asked to be rung");
  assert.match(calls[0].url, /voice\/offer\?job=/);
});

/*
  Accepting by text is the point of the whole design: the app is never the thing that has to be awake,
  so a tradie with no data and one bar of signal can still take the job.
*/
test("a digit texted back takes the job at that band's price", async () => {
  const CUST = await newCustomer();
  const t = await newTradie("Jan");
  const job = expectOk(await request(CUST), "create");

  texts.length = 0;
  expectOk(await inbound(t.phone, "2"), "accept by text");

  const o = await db.one("select * from offers where job_id = $1 and tradie_id = $2", [job.id, t.id]);
  assert.ok(o, "the text should have created an offer");
  assert.equal(o.tier, "hour", "digit 2 is the second band");
  assert.equal(o.status, "sent");

  // ...and the customer can see it, so a texted accept is a real offer and not a side channel.
  const seen = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  assert.equal(seen.offers.length, 1);
  assert.ok(texts.some((x) => x.to === t.phone && /offer sent/i.test(x.body)), "the tradie should be told it landed");
});

test("9 passes, and the job stays open for someone else", async () => {
  const t = await newTradie("Kit");
  const job = expectOk(await request(await newCustomer()), "create");
  expectOk(await inbound(t.phone, "9"), "pass by text");
  const d = await db.one("select response from dispatches where job_id = $1 and tradie_id = $2", [job.id, t.id]);
  assert.equal(d.response, "passed");
  const j = await db.one("select status from jobs where id = $1", [job.id]);
  assert.equal(j.status, "offers", "passing shouldn't close the job");
});

test("ON and OFF by text run the shift without the app", async () => {
  const t = await newTradie("Lee");
  expectOk(await inbound(t.phone, "OFF"), "off");
  let row = await db.one("select online, online_until, went_offline_at from tradies where id = $1", [t.id]);
  assert.equal(row.online, false);
  assert.equal(row.online_until, null, "an ended shift shouldn't keep a window");
  assert.ok(row.went_offline_at, "an explicit off is recorded, so nothing infers them back on");

  // ...and an offline tradie is not dispatched to at all.
  const job = expectOk(await request(await newCustomer()), "create");
  assert.ok(!(await offeredToTradie(job.id, t.id)), "offered a job to someone who went offline");

  expectOk(await inbound(t.phone, "ON"), "on");
  row = await db.one("select online, online_until from tradies where id = $1", [t.id]);
  assert.equal(row.online, true);
  assert.ok(row.online_until, "going on must set when it lapses");
  assert.ok(texts.some((x) => x.to === t.phone && /you're online until/i.test(x.body)), "tell them when it ends");
});

test("snooze keeps them on shift but out of dispatch", async () => {
  const t = await newTradie("Mo");
  expectOk(await inbound(t.phone, "SNOOZE"), "snooze");
  const row = await db.one("select online, snooze_until from tradies where id = $1", [t.id]);
  assert.equal(row.online, true, "snooze is not going offline");
  assert.ok(row.snooze_until);

  const job = expectOk(await request(await newCustomer()), "create");
  assert.ok(!(await offeredToTradie(job.id, t.id)), "dispatched to a snoozing tradie");
});

/*
  The shift has to end by itself. The server is the only thing holding the state, so nothing the phone
  does can end it -- which is exactly why a tradie who closed the app and forgot would otherwise be
  woken at midnight.
*/
test("a shift lapses on its own, and the tradie is told by push and not by text", async () => {
  const t = await newTradie("Nia");
  expectOk(await subscribe(t.tok, "nia"));
  await db.q("update tradies set online_until = now() - interval '1 minute' where id = $1", [t.id]);

  // Lapsed is already unreachable, before any tick has run.
  const job = expectOk(await request(await newCustomer()), "create");
  assert.ok(!(await offeredToTradie(job.id, t.id)), "a lapsed shift still got offered work");

  pushes.length = 0; texts.length = 0;
  const out = await ops.tick();
  assert.ok(out.went_offline >= 1, "the tick should close lapsed shifts");
  const row = await db.one("select online from tradies where id = $1", [t.id]);
  assert.equal(row.online, false);
  assert.ok(pushes.some((p) => /off shift/i.test(p.title || "")), "they should be told their shift ended");
  assert.equal(texts.filter((x) => x.to === t.phone).length, 0, "the job number only ever carries jobs");
});

test("going online runs to the cutoff, with a floor so a late start is still a shift", () => {
  const tz = "Australia/Sydney";
  const at = (h, m = 0) => {
    // A Sydney wall-clock time, built from the offset that applies then.
    const guess = Date.UTC(2026, 10, 10, h - 11, m);
    const seen = new Intl.DateTimeFormat("en-AU", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(new Date(guess));
    return guess + (h - Number(seen)) * 3600000;
  };
  const hourAt = (ms) => Number(new Intl.DateTimeFormat("en-AU", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(new Date(ms)));

  assert.equal(hourAt(R.onlineUntil(at(9), tz)), C.rules.onlineUntilHour, "a 9am start should run to the cutoff");
  const late = R.onlineUntil(at(21, 50), tz);
  assert.ok(late - at(21, 50) >= C.rules.onlineMinHours * 3600000 - 1000,
    "a 9:50pm start should get the floor, not ten minutes");
  assert.equal(hourAt(R.onlineUntil(at(9), tz, true)), C.rules.overnightUntilHour, "overnight runs to the morning");
});

/*
  A tradie who isn't really there holds the exclusive window at the front of every wave, which is the
  one thing sequential dispatch cannot survive.
*/
test("offers ignored in a row take them off shift, and say so", async () => {
  const t = await newTradie("Opal");
  expectOk(await subscribe(t.tok, "opal"));
  for (let i = 0; i < C.rules.missesBeforeOffline; i++) {
    const job = expectOk(await request(await newCustomer()), "create " + i);
    await db.q("update dispatches set expires_at = now() - interval '1 second' where job_id = $1 and tradie_id = $2", [job.id, t.id]);
    pushes.length = 0;
    await J.countMisses();
  }
  const row = await db.one("select online, offer_misses from tradies where id = $1", [t.id]);
  assert.equal(row.online, false, `${C.rules.missesBeforeOffline} ignored offers should take them offline`);
  assert.equal(row.offer_misses, 0, "the counter resets once we've acted on it");
  assert.ok(pushes.some((p) => /taken you offline/i.test(p.title || "")), "tell them why they stopped getting work");
});

// Being busy is not a reason to stop being offered work: the cap is about interruptions, not success.
test("the per-hour cap counts offers they ignored, not offers they won", async () => {
  const t = await newTradie("Pia");
  for (let i = 0; i < C.rules.maxOffersPerHour + 2; i++) {
    const CUST = await newCustomer();
    const job = expectOk(await request(CUST), "create " + i);
    const got = await db.one("select 1 as x from dispatches where job_id = $1 and tradie_id = $2", [job.id, t.id]);
    assert.ok(got, `still offered after ${i} accepted jobs -- a working tradie was capped`);
    expectOk(await api("POST", `tradie/offers/${job.id}`, { tier: "fast" }, t.tok), "offer " + i);
    // Clear the way for the next one: the customer never books, the request just closes.
    await db.q("update jobs set status = 'no_offers' where id = $1", [job.id]);
  }
});

test("suspending a tradie ends their shift, and signing out does too", async () => {
  const a = await newTradie("Quin");
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: a.id, status: "suspended" }, OPS), "suspend");
  let row = await db.one("select online, online_until from tradies where id = $1", [a.id]);
  assert.equal(row.online, false);
  assert.equal(row.online_until, null, "a suspended tradie must not keep a live window");

  const b = await newTradie("Rae");
  expectOk(await api("POST", "tradie/signout", {}, b.tok), "signout");
  row = await db.one("select online, went_offline_at from tradies where id = $1", [b.id]);
  assert.equal(row.online, false, "signed out but still on shift would mean job texts for a shift they ended");
  assert.ok(row.went_offline_at);
});

test("expired papers can't go on shift", async () => {
  const t = await newTradie("Sid");
  expectOk(await api("POST", "tradie/online", { online: false }, t.tok), "off");
  await db.q("update tradies set insurance_expiry = current_date - 1 where id = $1", [t.id]);
  const r = await api("POST", "tradie/online", { online: true }, t.tok);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "papers_expired");
  assert.match(r.body.message, /insurance/i);
});
