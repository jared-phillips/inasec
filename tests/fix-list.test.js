/*
  The 31 October 2026 fix list: fee cards, scheduled windows, can't-get-in evidence, masked calls, weather alerts.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.OPS_SHARED_SECRET = "y".repeat(40);
process.env.APP_URL = "https://wizzrepairs.com";
process.env.AUTH_SECRET = "test-secret-" + "b".repeat(32);
process.env.RELAY_WEBHOOK_KEY = "r".repeat(30);

const OPS = "y".repeat(40);
let api, db, S, pool, texts = [], pushes = [], files = {}, dialled = [];
let CUST, TRADIE, tid;
const ok = (r, msg) => { assert.ok(r.status === 200, (msg || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body, from) => { texts.push({ to, body, from }); });
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async (sub, msg) => { pushes.push(JSON.parse(msg)); } });
  require("../api/_lib/geo").setGeocoder(async () => ({ lat: -33.9205, lng: 151.2577 }));
  require("../api/_lib/docs").setStorage({
    list: async (prefix) => Object.keys(files).filter((k) => k.startsWith(prefix + "/")).map((k) => ({ name: k.split("/").pop(), id: k, created_at: new Date().toISOString() })),
    remove: async (paths) => { paths.forEach((p) => delete files[p]); return paths; },
    signedWrite: async (path) => { files[path] = true; return "https://blob.test/" + path; },
  });
  api = client(require("../api/v1"));
  const signIn = phoneSignIn(api, texts);
  CUST = await signIn("+61400000101"); TRADIE = await signIn("+61400000110");

  ok(await api("POST", "tradie/apply", { first_name: "Ava", last_name: "Lee", email: "ava@example.com", business_name: "Ava Plumbing",
    abn: "51824753556", licence_number: "300001C", trades: ["plumber", "electrician"], postcodes: [], vehicle: "Van, ABC123", terms: true, code_of_conduct: true, on_platform: true }, TRADIE));
  tid = ok(await api("GET", "tradie/me", null, TRADIE)).tradie.id;
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: tid, status: "active" }, OPS));
  await db.q("update tradies set payouts_enabled = true, stripe_account_id = 'acct_x' where id = $1", [tid]);
  ok(await api("POST", "push/subscribe", { subscription: { endpoint: "https://push.test/ava", keys: { p256dh: "k", auth: "a" } } }, TRADIE));
  ok(await api("POST", "tradie/online", { online: true }, TRADIE));
});
test.after(async () => { require("../api/_lib/docs").setStorage(null); await pool.end(); });

async function job(body = {}) {
  return ok(await api("POST", "jobs", Object.assign({ trade: "plumber", issue: "Blocked drain", address: "12 Arden St, Coogee NSW 2034", name: "Jo", when: "now" }, body), CUST), "create job");
}
async function book(j, band = "fast") {
  ok(await api("POST", `tradie/offers/${j.id}`, { tier: band }, TRADIE), "offer");
  const v = ok(await api("GET", `jobs/${j.id}`, null, CUST));
  const b = ok(await api("POST", `jobs/${j.id}/book`, { offer_id: v.offers[0].offer_id }, CUST));
  S.authorise(b.payment_intent);
  ok(await api("POST", `jobs/${j.id}/booked`, { payment_intent: b.payment_intent }, CUST));
  return v.offers[0];
}
async function finishCancel(j) { await db.q("update jobs set status = 'cancelled' where id = $1", [j.id]); }

test("fee cards: per tradie and per repair type, set from the sheet, priced on the offer", async () => {
  // Default card first
  let j = await job();
  let feed = ok(await api("GET", "tradie/feed", null, TRADIE));
  const prices = feed.offers.find((o) => o.id === j.id).prices;
  assert.deepStrictEqual(prices.map((p) => [p.key, p.price, p.you_get]),
    [["fast", 190, 133], ["hour", 150, 105], ["hrs3", 135, 94.5], ["later", 120, 84]]);
  await api("POST", `jobs/${j.id}/cancel`, {}, CUST);

  // A card for this tradie on plumbing jobs, and one for everyone on electrical
  const bad = await api("POST", "ops/action", { action: "fee_card_save", tradie_id: tid, trade: "plumber", fast_30min: 5, within_1hr: 160, within_3hr: 145, later_today: 130, wizz_pct: 25 }, OPS);
  assert.strictEqual(bad.status, 400, "silly prices refused");
  const gap = await api("POST", "ops/action", { action: "fee_card_save", tradie_id: tid, trade: "plumber", fast_30min: 210, within_1hr: 160, later_today: 130, wizz_pct: 25 }, OPS);
  assert.strictEqual(gap.status, 400, "a card with a missing band price is refused, not guessed");
  const card = ok(await api("POST", "ops/action", { action: "fee_card_save", tradie_id: tid, trade: "plumber", fast_30min: 210, within_1hr: 160, within_3hr: 145, later_today: 130, wizz_pct: 25, by: "jared" }, OPS)).fee_card;
  assert.match(card.id, /^FC-/); assert.strictEqual(card.platform_pct, 0.25);
  ok(await api("POST", "ops/action", { action: "fee_card_save", trade: "electrician", fast_30min: 230, within_1hr: 180, within_3hr: 160, later_today: 140, wizz_pct: "35%" }, OPS));

  j = await job();
  const offer = await book(j, "fast");
  assert.strictEqual(offer.call_out, 210, "this tradie's plumbing price");
  assert.strictEqual(offer.total, 216.99, "total includes the booking fee");
  assert.strictEqual(offer.tier, "Under 30 min");
  assert.strictEqual(offer.platform_pct, undefined, "the customer never sees our share");
  feed = ok(await api("GET", "tradie/feed", null, TRADIE));
  assert.strictEqual(feed.job.you_get, 157.5, "210 less 25%");

  // Changing the card doesn't reprice a booking already made
  ok(await api("POST", "ops/action", { action: "fee_card_save", fee_card_id: card.id, tradie_id: tid, trade: "plumber", fast_30min: 250, within_1hr: 160, within_3hr: 145, later_today: 130, wizz_pct: 40 }, OPS));
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "on_way" }, TRADIE));
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "arrived" }, TRADIE));
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "completed" }, TRADIE));
  const p = await db.one("select gross, platform_fee, amount from payouts where job_id = $1", [j.id]);
  assert.deepStrictEqual([Number(p.gross), Number(p.platform_fee), Number(p.amount)], [210, 52.5, 157.5]);
  ok(await api("POST", `jobs/${j.id}/confirm`, { rating: 5 }, CUST));

  // Electrical jobs use the everyone-electrical card
  j = await job({ trade: "electrician", issue: "Power out" });
  feed = ok(await api("GET", "tradie/feed", null, TRADIE));
  assert.deepStrictEqual(feed.offers.find((o) => o.id === j.id).prices.map((x) => x.price), [230, 180, 160, 140]);
  await api("POST", `jobs/${j.id}/cancel`, {}, CUST);

  // Only one active card per scope, and the sheet sees every card
  const n = await db.one("select count(*)::int as n from fee_cards where active and tradie_id = $1 and trade = 'plumber'", [tid]);
  assert.strictEqual(n.n, 1);
  const ex = ok(await api("GET", "ops/export", null, OPS));
  const rows = ex.tables["Fee cards"];
  assert.ok(rows.some((r) => r.fee_card_id === card.id && r.fast_30min === 250 && r.within_3hr === 145 && r.wizz_pct === 40 && r.business_name === "Ava Plumbing"));
  assert.ok(rows.some((r) => r.trade === "electrician" && r.business_name === "Everyone" && r.wizz_pct === 35));
  assert.ok(ex.tables.Offers.some((o) => o.tier === "fast" && o.wizz_pct === 25));
});

test("later today: the last band gets the later-today price", async () => {
  const j = await job({ when: "today" });
  const offer = await book(j, "later");
  assert.strictEqual(offer.tier, "Later today");
  assert.strictEqual(offer.call_out, 130);
  await finishCancel(j);
});

/*
  Arrival bands. The tradie picks a band, not a minute figure, and the band is the promise: the customer is
  told the band and the tradie is held to the END of it, which is what the late-payout rule measures against.
*/
test("arrival bands: four of them, and the band's end is the arrival time", async () => {
  const j = await job();
  const prices = ok(await api("GET", "tradie/feed", null, TRADIE)).offers.find((o) => o.id === j.id).prices;
  assert.deepStrictEqual(prices.map((p) => p.key), ["fast", "hour", "hrs3", "later"], "four bands, cheapest last");
  assert.deepStrictEqual(prices.map((p) => [p.from_min, p.max_min]), [[0, 30], [30, 60], [60, 180], [180, 600]]);

  // The one-to-three-hours band: priced from the card, and due three hours after booking.
  const offer = await book(j, "hrs3");
  assert.strictEqual(offer.tier, "1 to 3 hours", "the customer sees the band, not a minute count");
  assert.strictEqual(offer.call_out, 145, "the within_3hr price on this tradie's card");
  assert.strictEqual(offer.eta_min, 180, "held to the end of the band");
  const row = await db.one("select arrive_by, booked_at, eta_min from jobs where id = $1", [j.id]);
  const held = (new Date(row.arrive_by).getTime() - new Date(row.booked_at).getTime()) / 60000;
  assert.ok(Math.abs(held - 180) < 2, "arrive_by is the end of the band, counted from the booking");
  await finishCancel(j);

  // A band we don't have is refused rather than priced as something else.
  const j2 = await job();
  assert.strictEqual((await api("POST", `tradie/offers/${j2.id}`, { tier: "whenever" }, TRADIE)).status, 400);
  await api("POST", `jobs/${j2.id}/cancel`, {}, CUST);
});

test("pick a time: a window in open hours, priced at the later rate and due by the end of the window", async () => {
  const bad = await api("POST", "jobs", { trade: "plumber", issue: "Leaking tap", address: "12 Arden St, Coogee NSW 2034", when: "schedule", window_start: Date.now() + 10 * 60000 }, CUST);
  assert.strictEqual(bad.status, 400, "too soon");
  const start = Date.now() + 26 * 3600000;
  const j = await job({ when: "schedule", window_start: start });
  assert.strictEqual(j.window.start, start);
  const offer = await book(j);
  assert.strictEqual(offer.tier, "In your window");
  assert.strictEqual(offer.call_out, 130, "later-today rate from the card");
  const row = await db.one("select arrive_by, window_end from jobs where id = $1", [j.id]);
  assert.strictEqual(new Date(row.arrive_by).getTime(), new Date(row.window_end).getTime(), "late is measured from the end of the window");
  await finishCancel(j);
});

test("can't get in needs GPS at the door, a photo, and a contact attempt", async () => {
  const j = await job();
  await book(j);
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "on_way" }, TRADIE));
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "arrived", lat: -33.9205, lng: 151.2577 }, TRADIE));

  let r = await api("POST", `tradie/jobs/${j.id}/no-access`, {}, TRADIE);
  assert.strictEqual(r.body.error, "need_location");
  r = await api("POST", `tradie/jobs/${j.id}/no-access`, { lat: -33.95, lng: 151.25 }, TRADIE);
  assert.strictEqual(r.body.error, "too_far", "3 km away isn't at the door");
  r = await api("POST", `tradie/jobs/${j.id}/no-access`, { lat: -33.9206, lng: 151.2578 }, TRADIE);
  assert.strictEqual(r.body.error, "need_photo");

  const up = ok(await api("POST", `tradie/jobs/${j.id}/no-access/photo`, { type: "image/jpeg", size: 200000 }, TRADIE));
  assert.strictEqual(up.path, `jobs/${j.id}/no-access.jpg`);
  texts.length = 0;
  ok(await api("POST", `tradie/jobs/${j.id}/no-access`, { lat: -33.9206, lng: 151.2578, accuracy: 12 }, TRADIE));
  assert.ok(texts.some((t) => t.to === "+61400000101" && /can't get in/.test(t.body)), "customer texted");
  const row = await db.one("select * from jobs where id = $1", [j.id]);
  assert.ok(row.no_access_away_m < 50 && row.no_access_photo && row.no_access_texted_at);

  // After the wait, still needs a call or message attempt after the first tap
  await db.q("update jobs set no_access_at = now() - interval '16 minutes' where id = $1", [j.id]);
  await db.q("delete from messages where job_id = $1", [j.id]);
  r = await api("POST", `tradie/jobs/${j.id}/no-access`, {}, TRADIE);
  assert.strictEqual(r.body.error, "contact_first");
  ok(await api("POST", `tradie/jobs/${j.id}/messages`, { body: "Knocking now" }, TRADIE));
  ok(await api("POST", `tradie/jobs/${j.id}/no-access`, {}, TRADIE));
  assert.strictEqual((await db.one("select status from jobs where id = $1", [j.id])).status, "completed");
  const ex = ok(await api("GET", "ops/export", null, OPS));
  assert.match(ex.tables.Jobs.find((x) => x.job_id === j.id).no_access_evidence, /GPS \d+ m from the address; door photo on file; customer texted/);
});

test("masked calls: our number rings the caller, then bridges to the other side", async () => {
  Object.assign(process.env, { VOICE_USER: "AC1", VOICE_KEY: "k", VOICE_NUMBER: "+61291234567" });
  require("../api/_lib/relay").setDialer(async (to, url) => { dialled.push({ to, url }); return "CA1"; });
  try {
    const j = await job();
    await book(j);
    const r = ok(await api("POST", `jobs/${j.id}/call`, {}, CUST));
    assert.ok(r.calling);
    assert.strictEqual(dialled[0].to, "+61400000101", "rings the customer's own phone first");
    const url = new URL(dialled[0].url);
    const req = { method: "POST", url: url.pathname + url.search, headers: {}, body: {} };
    let out = ""; const res = { statusCode: 200, setHeader() {}, end(s) { out = s; } };
    await require("../api/v1")(req, res);
    assert.match(out, /<Dial callerId="\+61291234567"[^>]*><Number>\+61400000110<\/Number>/, "then dials the tradie from our number");
    // The relay number rung back directly by the tradie connects to the customer
    const r2 = { method: "POST", url: "/api/v1/voice/inbound?key=" + "r".repeat(30), headers: {}, body: { From: "+61400000110" } };
    await require("../api/v1")(r2, res);
    assert.match(out, /<Number>\+61400000101<\/Number>/);
    await finishCancel(j);
  } finally { ["VOICE_USER", "VOICE_KEY", "VOICE_NUMBER"].forEach((k) => delete process.env[k]); }
});

test("severe weather: a Bureau warning for Sydney reaches approved tradies once; STOP turns the texts off", async () => {
  const weather = require("../api/_lib/weather");
  const feed = `<rss><channel>
    <item><title>Severe Thunderstorm Warning for Sydney Metropolitan, Illawarra</title><link>http://www.bom.gov.au/products/IDN28517.shtml</link><guid>IDN28517-1</guid><pubDate>Sat, 31 Oct 2026 04:00:00 GMT</pubDate></item>
    <item><title>Flood Watch for the Namoi River</title><guid>IDN36000</guid></item>
    <item><title>Cancellation of Severe Thunderstorm Warning for Sydney Metropolitan</title><guid>IDN28517-2</guid></item>
  </channel></rss>`;
  weather.setFetcher(async () => feed);
  assert.deepStrictEqual(weather.relevant(feed).map((w) => w.id), ["IDN28517-1"]);
  await db.q("update tradies set online = false where id = $1", [tid]);
  texts.length = 0; pushes.length = 0;
  let r = await weather.check();
  assert.deepStrictEqual(r, { warnings: 1, new: 1 });
  assert.ok(pushes.some((p) => /Storm warning/.test(p.title)));
  assert.ok(texts.some((t) => t.to === "+61400000110" && /severe thunderstorm warning for Sydney/i.test(t.body)), "offline tradie texted");
  r = await weather.check();
  assert.strictEqual(r.new, 0, "never twice for the same warning");

  ok(await api("POST", "sms/inbound?key=" + "r".repeat(30), { from: "+61400000110", body: "STOP" }));
  assert.strictEqual((await db.one("select weather_sms from tradies where id = $1", [tid])).weather_sms, false);
  // Throttled: the tick looks at the feed at most every 15 minutes
  await db.q("delete from weather_alerts");
  assert.ok(await weather.maybeCheck());
  assert.strictEqual(await weather.maybeCheck(), null);
});
