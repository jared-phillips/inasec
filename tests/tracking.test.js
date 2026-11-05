/*
  Live location while a tradie drives to a job.

  The point of most of these is what tracking must NOT do. A position fix is an estimate from a phone that may
  be in a tunnel or a basement carpark, so it is allowed to move a status and nothing else: it must never take
  the customer's money, never move the arrival time the late-payout rule is measured against, and never be
  readable by anyone but the customer whose job it is, only while someone is actually on the way to them.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://wizzrepairs.com";
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);
process.env.GEOCODER = "none"; // never touch the network in a test; jobs get coordinates explicitly below

const OPS = "x".repeat(40);
const C = require("../api/_lib/rules").C();
const T = C.tracking;

// 12 Arden St, Coogee, and points at known distances from it.
const JOB_AT = { lat: -33.9205, lng: 151.2577 };
const metresNorth = (m) => ({ lat: JOB_AT.lat + m / 111320, lng: JOB_AT.lng });
const FAR = metresNorth(4000);
const NEAR = metresNorth(T.closeByMetres - 150);   // inside "close by"
const DOOR = metresNorth(T.arrivedMetres - 40);    // close enough to offer the arrive button

let api, db, S, pushes = [], texts = [], pool, signIn, TRADIE2;

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async (sub, msg) => { pushes.push(JSON.parse(msg)); } });
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
  // An approved tradie who never takes any of these jobs: used to check that a stranger can't report on one.
  TRADIE2 = await signIn("+61400000031");
  await onboard(TRADIE2, "Ben");
});
test.after(async () => { await pool.end(); });

const expectOk = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

async function onboard(token, first) {
  expectOk(await api("POST", "tradie/apply", { first_name: first, last_name: "Reyes", email: first.toLowerCase() + "@example.com",
    business_name: first + " Plumbing", abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [],
    vehicle: "White HiAce, CXY82K", terms: true, code_of_conduct: true, on_platform: true }, token), "apply");
  const me = expectOk(await api("GET", "tradie/me", null, token)).tradie;
  expectOk(await api("POST", "ops/action", { action: "tradie_status", tradie_id: me.id, status: "active", by: "jared" }, OPS), "approve");
  expectOk(await api("POST", "tradie/payouts/setup", {}, token), "payouts");
  const row = await db.one("select stripe_account_id from tradies where id = $1", [me.id]);
  S.accounts[row.stripe_account_id].payouts_enabled = true;
  expectOk(await api("GET", "tradie/payouts/status", null, token));
  expectOk(await api("POST", "tradie/online", { online: true }, token), "online");
  return me.id;
}

/*
  A customer may have one open job and a tradie one active job, so every test gets its own pair rather than
  unpicking the last test's state. Phone numbers are allocated from a range nothing else here uses.
*/
let nth = 100;
const newPhone = () => "+6149" + String(++nth).padStart(7, "0");
const newCustomer = () => signIn(newPhone());
async function newTradie(first = "Sam") { const tok = await signIn(newPhone()); await onboard(tok, first); return tok; }

// A booked job with known coordinates, with the tradie on their way.
async function drivingJob(token = null, CUST = null) {
  token = token || (await newTradie());
  CUST = CUST || (await newCustomer());
  const job = expectOk(await api("POST", "jobs", { trade: "plumber", issue: "Burst or leaking pipe",
    address: "12 Arden St, Coogee NSW 2034", access: "Side gate", name: "Jane", when: "now" }, CUST), "create");
  expectOk(await api("POST", `tradie/offers/${job.id}`, { eta_min: 25 }, token), "offer");
  const seen = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: seen.offers[0].offer_id }, CUST), "book");
  S.authorise(b.payment_intent);
  expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: b.payment_intent }, CUST), "booked");
  // Stand in for the geocoder, which is switched off in tests.
  await db.q("update jobs set lat = $2, lng = $3, geocoded_at = now() where id = $1", [job.id, JOB_AT.lat, JOB_AT.lng]);
  // Subscribe to push, so the tests can see what the customer is actually told.
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.example/" + job.id, keys: { p256dh: "k", auth: "a" } } }, CUST), "subscribe");
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, token), "on my way");
  return { id: job.id, cust: CUST, tradie: token };
}

const fix = (id, p, token, extra = {}) =>
  api("POST", `tradie/jobs/${id}/track`, Object.assign({ lat: p.lat, lng: p.lng, accuracy: 12 }, extra), token);

/*
  The ping rate is the running cost of tracking: every fix is one function call and one row write. The server
  decides it from how far out the tradie is, so the dull part of the drive is cheap and the last block is not.
*/
test("the server sets the ping rate from how far away the tradie is", async () => {
  const { id, tradie: TRADIE } = await drivingJob();
  const far = expectOk(await fix(id, metresNorth(6000), TRADIE));
  assert.strictEqual(far.next_ping_sec, T.pingFarSeconds, "6km out: slow down");
  const mid = expectOk(await fix(id, metresNorth(2000), TRADIE));
  assert.strictEqual(mid.next_ping_sec, T.pingSeconds, "2km out: normal");
  const near = expectOk(await fix(id, NEAR, TRADIE));
  assert.strictEqual(near.next_ping_sec, T.pingNearSeconds, "inside close-by: tighten up");
  assert.ok(T.pingNearSeconds < T.pingSeconds && T.pingSeconds < T.pingFarSeconds, "and they are in that order");
});

/*
  A web app cannot send fixes while it is in the background, so a drive going quiet is normal rather than a
  fault. We nudge the tradie to bring the app back in front, text them the second time, and then stop asking.
*/
test("a drive with no fixes nudges the tradie, twice, and then leaves them alone", async () => {
  const { id, tradie: TRADIE } = await drivingJob();
  const J = require("../api/_lib/jobs");
  expectOk(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.example/pro-" + id, keys: { p256dh: "k", auth: "a" } } }, TRADIE), "tradie subscribe");

  // A fix just arrived, so there is nothing to nudge about.
  expectOk(await fix(id, FAR, TRADIE));
  assert.strictEqual(await J.nudgeLostTracking(), 0, "a drive that is reporting is left alone");

  // Age the drive and the last fix past the gap.
  const old = `now() - make_interval(mins => ${T.gapMinutes + 2})`;
  await db.q(`update jobs set on_way_at = ${old} where id = $1`, [id]);
  await db.q(`update job_tracking set at = ${old} where job_id = $1`, [id]);

  pushes.length = 0; texts.length = 0;
  assert.strictEqual(await J.nudgeLostTracking(), 1, "first nudge");
  assert.ok(pushes.some((p) => /can't see where you are/i.test(p.title)), "a push they can tap");
  assert.strictEqual(texts.length, 0, "no text the first time");

  assert.strictEqual(await J.nudgeLostTracking(), 1, "second nudge");
  assert.ok(texts.some((t) => /lost your location/i.test(t.body)), "a text the second time, which a driver will see");
  assert.strictEqual(await J.nudgeLostTracking(), 0, "and then we stop asking");

  // Ops hears about it once, and a fix clears the flag.
  const ev = await db.q("select kind from job_events where job_id = $1 and kind = 'tracking_lost'", [id]);
  assert.strictEqual(ev.length, 1, "one line for ops, not one a minute");
  expectOk(await fix(id, NEAR, TRADIE));
  const row = await db.one("select tracking_lost_at from jobs where id = $1", [id]);
  assert.strictEqual(row.tracking_lost_at, null, "a fix means they are back");
});

test("a fix on the way gives the customer a position, a distance and an age", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  const r = expectOk(await fix(id, FAR, TRADIE), "track");
  assert.ok(Math.abs(r.away_m - 4000) < 120, "distance to the job, roughly 4km: " + r.away_m);
  assert.ok(r.eta_min > 0, "an estimate in minutes");
  assert.strictEqual(r.at_door, false);
  assert.strictEqual(r.status, "on_way", "4km away is not close by");

  const seen = expectOk(await api("GET", `jobs/${id}`, null, CUST));
  assert.ok(seen.tracking, "the customer can see it");
  assert.ok(Math.abs(seen.tracking.lat - FAR.lat) < 1e-9);
  assert.strictEqual(seen.tracking.stale, false, "a fresh fix is not stale");
  assert.ok(seen.tracking.age_sec < 5);
  assert.deepStrictEqual(seen.at, { lat: JOB_AT.lat, lng: JOB_AT.lng }, "and where the job is, to draw the pin");
});

test("crossing the close-by line moves the job itself, and tells the customer once", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  expectOk(await fix(id, FAR, TRADIE));
  pushes.length = 0;

  const r = expectOk(await fix(id, NEAR, TRADIE), "fix inside the geofence");
  assert.strictEqual(r.status, "close_by", "the job moved on its own");
  assert.strictEqual((await db.one("select status from jobs where id = $1", [id])).status, "close_by");
  assert.ok((await db.one("select close_by_at from jobs where id = $1", [id])).close_by_at, "and stamped when");
  assert.strictEqual(pushes.filter((p) => /close by/i.test(p.title || "")).length, 1, "customer told once");

  // More fixes from the same place must not announce it again.
  expectOk(await fix(id, NEAR, TRADIE));
  expectOk(await fix(id, metresNorth(T.closeByMetres - 200), TRADIE));
  assert.strictEqual(pushes.filter((p) => /close by/i.test(p.title || "")).length, 1, "and only once");
});

test("arriving at the door is offered, never taken: no status change and no money moves", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  const before = await db.one("select arrive_by, status from jobs where id = $1", [id]);

  const r = expectOk(await fix(id, DOOR, TRADIE), "fix at the door");
  assert.strictEqual(r.at_door, true, "the app is told to offer the button");
  assert.strictEqual(r.status, "close_by", "close by, which is as far as a GPS reading may take a job");

  const after = await db.one("select arrive_by, status, arrived_at from jobs where id = $1", [id]);
  assert.strictEqual(after.status, "close_by", "being at the door is not arriving");
  assert.strictEqual(after.arrived_at, null);
  assert.strictEqual(String(after.arrive_by), String(before.arrive_by), "the promised arrival time is untouched");

  // Nothing captured. The call-out is still only a hold.
  const pay = await db.one("select status, amount_captured from payments where job_id = $1 and kind = 'call_out'", [id]);
  assert.strictEqual(pay.status, "held", "the customer's card has not been charged by a map");
  assert.strictEqual(Number(pay.amount_captured), 0);
});

test("tracking is refused outside the drive, and the position is dropped on arrival", async () => {
  const CUST = await newCustomer(), TRADIE = await newTradie();
  const job = expectOk(await api("POST", "jobs", { trade: "plumber", issue: "Burst or leaking pipe",
    address: "12 Arden St, Coogee NSW 2034", access: "Side gate", name: "Jane", when: "now" }, CUST));
  expectOk(await api("POST", `tradie/offers/${job.id}`, { eta_min: 25 }, TRADIE));
  const seen = expectOk(await api("GET", `jobs/${job.id}`, null, CUST));
  const b = expectOk(await api("POST", `jobs/${job.id}/book`, { offer_id: seen.offers[0].offer_id }, CUST));
  S.authorise(b.payment_intent);
  expectOk(await api("POST", `jobs/${job.id}/booked`, { payment_intent: b.payment_intent }, CUST));
  await db.q("update jobs set lat = $2, lng = $3 where id = $1", [job.id, JOB_AT.lat, JOB_AT.lng]);

  // Booked but not set off: where they are is not our business yet.
  let r = await fix(job.id, FAR, TRADIE);
  assert.strictEqual(r.status, 409, "booked is too early");
  assert.strictEqual(r.body.error, "not_driving");
  assert.strictEqual(await db.one("select 1 from job_tracking where job_id = $1", [job.id]), null, "and nothing was stored");

  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "on_way" }, TRADIE));
  expectOk(await fix(job.id, NEAR, TRADIE));
  assert.ok(await db.one("select 1 from job_tracking where job_id = $1", [job.id]), "stored while driving");

  // Arriving ends it: the row goes, and the customer view stops offering a position.
  expectOk(await api("POST", `tradie/jobs/${job.id}/status`, { status: "arrived", lat: DOOR.lat, lng: DOOR.lng, accuracy: 9 }, TRADIE));
  assert.strictEqual(await db.one("select 1 from job_tracking where job_id = $1", [job.id]), null, "position dropped on arrival");
  assert.strictEqual(expectOk(await api("GET", `jobs/${job.id}`, null, CUST)).tracking, null);

  // ...but the one fix worth keeping is kept: where they were when the card was charged.
  const row = await db.one("select arrived_lat, arrived_lng, arrived_accuracy_m from jobs where id = $1", [job.id]);
  assert.ok(Math.abs(row.arrived_lat - DOOR.lat) < 1e-9, "arrival fix recorded for disputes");
  assert.strictEqual(row.arrived_accuracy_m, 9);

  assert.strictEqual((await fix(job.id, DOOR, TRADIE)).status, 409, "and no more fixes are accepted");
});

test("a stale fix stops pretending", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  expectOk(await fix(id, NEAR, TRADIE));
  await db.q("update job_tracking set at = now() - make_interval(secs => $2) where job_id = $1", [id, T.staleSeconds + 60]);
  const seen = expectOk(await api("GET", `jobs/${id}`, null, CUST));
  assert.strictEqual(seen.tracking.stale, true, "old fixes are flagged, not presented as live");
  assert.ok(seen.tracking.age_sec > T.staleSeconds);
  assert.ok(seen.arrive_by, "and the arrival time is still there to fall back on");
});

test("only the tradie on the job can send fixes, and only its customer can read them", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  expectOk(await fix(id, NEAR, TRADIE));

  assert.strictEqual((await fix(id, FAR, TRADIE2)).status, 404, "another tradie can't report on someone else's job");
  const other = await signIn("+61400000022");
  assert.strictEqual((await api("GET", `jobs/${id}`, null, other)).status, 404, "another customer can't read the position");
  assert.strictEqual((await api("POST", `tradie/jobs/${id}/track`, { lat: NEAR.lat, lng: NEAR.lng }, null)).status, 401, "and neither can a stranger");
});

test("rubbish fixes are refused rather than drawn on a map", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  const bad = [
    [{ lat: 0, lng: 0 }, "the null island default"],
    [{ lat: 51.5, lng: -0.12 }, "London, i.e. a VPN or a spoof"],
    [{ lat: 999, lng: 999 }, "out of range"],
  ];
  for (const [p, why] of bad) {
    assert.strictEqual((await fix(id, p, TRADIE)).status, 400, why + " should be refused");
  }
  assert.strictEqual((await fix(id, NEAR, TRADIE, { accuracy: T.maxAccuracyMetres + 1 })).status, 400, "a fix too vague to be useful");
  assert.strictEqual(await db.one("select 1 from job_tracking where job_id = $1", [id]), null, "none of it was stored");
});

test("a job with no coordinates still tracks, just without a distance", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  await db.q("update jobs set lat = null, lng = null, geocoded_at = now() where id = $1", [id]);
  const r = expectOk(await fix(id, NEAR, TRADIE), "track without a destination");
  assert.strictEqual(r.away_m, null, "no distance to report");
  assert.strictEqual(r.at_door, false, "and so never at the door");
  assert.strictEqual(r.status, "on_way", "the geofence can't fire either");
  const seen = expectOk(await api("GET", `jobs/${id}`, null, CUST));
  assert.ok(seen.tracking, "the customer still sees them moving");
  assert.strictEqual(seen.at, null, "with no pin for the job");
});

test("handing the job back drops the position with it", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  expectOk(await fix(id, NEAR, TRADIE));
  expectOk(await api("POST", `tradie/jobs/${id}/hand-back`, {}, TRADIE), "hand back");
  assert.strictEqual(await db.one("select 1 from job_tracking where job_id = $1", [id]), null, "not their job, not their location");
});

test("cancelling drops the position too", async () => {
  const { id, cust: CUST, tradie: TRADIE } = await drivingJob();
  expectOk(await fix(id, FAR, TRADIE));
  expectOk(await api("POST", `jobs/${id}/cancel`, {}, CUST), "cancel");
  assert.strictEqual(await db.one("select 1 from job_tracking where job_id = $1", [id]), null);
});
