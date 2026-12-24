/* What the native tradie app (mobile/) relies on: its config, native push, coming back from Stripe, closing an account. */
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1"; process.env.WR_OPEN_TERRITORIES = "1"; process.env.WR_BAND = "standard"; process.env.WR_FORCE_LIVE = "1";
process.env.OPS_SHARED_SECRET = "x".repeat(40); process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32); process.env.GEOCODER = "none";

let api, db, S, pool, signIn, texts = [], native = [], links = [], tickets = null, files = {}, audits = [];
const TOKEN = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]", TOKEN2 = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";
const ok = (r) => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  S = fakeStripe(); S.v2.core.accountLinks.create = async (o) => { links.push(o.use_case.account_onboarding); return { url: "https://connect.stripe.test/onboard" }; };
  require("../api/_lib/pay").setStripe(S);
  const push = require("../api/_lib/push");
  push.setSender({ sendNotification: async () => {} });
  push.setExpoSender(async (m) => { native.push(...m); return tickets || m.map(() => ({ status: "ok" })); });
  require("../api/_lib/docs").setStorage({
    list: async (ref) => (files[ref] || []).map((name) => ({ name, id: ref + "/" + name })),
    remove: async (paths) => { for (const p of paths) { const [ref, n] = p.split("/"); files[ref] = files[ref].filter((x) => x !== n); } },
    stampPurged: async () => {}, audit: async (a) => { audits.push(a); },
  });
  api = client(require("../api/v1")); signIn = phoneSignIn(api, texts);
});
test.after(async () => { await pool.end(); });

async function tradie(phone, first) {
  const tok = await signIn(phone);
  ok(await api("POST", "tradie/apply", { first_name: first, last_name: "Reyes", email: first + "@example.com", business_name: first + " Plumbing", abn: "51824753556",
    licence_number: "312447C", trades: ["plumber"], postcodes: [], terms: true, code_of_conduct: true, on_platform: true }, tok));
  const id = ok(await api("GET", "tradie/me", null, tok)).tradie.id;
  ok(await api("POST", "ops/action", { action: "tradie_status", tradie_id: id, status: "active", by: "jared" }, "x".repeat(40)));
  await db.q("update tradies set payouts_enabled = true where id = $1", [id]);
  ok(await api("POST", "tradie/online", { online: true }, tok));
  return { tok, id };
}
const request = async (phone) => ok(await api("POST", "jobs", { trade: "plumber", issue: "Burst or leaking pipe", address: "12 Arden St, Coogee NSW 2034", name: "Jane", when: "now" }, await signIn(phone)));

test("app-config serves the trades, area and rules, and nothing secret", async () => {
  const c = ok(await api("GET", "app-config"));
  assert.ok(c.trades.length >= 6 && c.postcodes.length >= 14);
  assert.strictEqual(c.rules.offer_window_sec, 120);
  assert.doesNotMatch(JSON.stringify(c), /secret|sk_|hook\.eu1|script\.google/i);
});

test("a phone gets new jobs, the last person to sign in owns it, and dead tokens are dropped", async () => {
  const a = await tradie("+61491000001", "Ana"), b = await tradie("+61491000002", "Bo");
  assert.strictEqual((await api("POST", "push/device", { token: TOKEN, platform: "ios" })).status, 401);
  assert.strictEqual((await api("POST", "push/device", { token: "nope", platform: "ios" }, a.tok)).status, 400);
  ok(await api("POST", "push/device", { token: TOKEN, platform: "ios" }, a.tok));
  ok(await api("POST", "push/device", { token: TOKEN2, platform: "android" }, b.tok));
  native = [];
  const job = await request("+61491000003");
  assert.strictEqual(native.length, 2);
  assert.strictEqual(native[0].channelId, "jobs");
  assert.strictEqual(native[0].data.tag, "job-" + job.id);

  ok(await api("POST", "push/device", { token: TOKEN, platform: "ios" }, b.tok));   // Bo signs in on Ana's phone
  assert.strictEqual((await db.one("select count(*)::int as n from push_devices where user_id = (select user_id from tradies where id = $1)", [a.id])).n, 0);
  ok(await api("POST", "push/device/remove", { token: TOKEN }, a.tok));              // Ana can't remove Bo's phone
  assert.ok(await db.one("select 1 from push_devices where token = $1", [TOKEN]));

  const push = require("../api/_lib/push"), bo = await db.one("select user_id from tradies where id = $1", [b.id]);
  native = [];
  await push.notify(bo.user_id, { title: "Your tradie", body: "x", url: "/app/", tag: "t" });
  assert.strictEqual(native.length, 0, "customer messages don't go to the tradie app");
  tickets = [{ status: "error", details: { error: "DeviceNotRegistered" } }, { status: "ok" }];
  await push.notify(bo.user_id, { title: "Hi", body: "x", url: "/app/pro.html", tag: "t" }); tickets = null;
  assert.strictEqual((await db.q("select 1 from push_devices")).length, 1);
  push.setExpoSender(async () => { throw new Error("down"); });
  await push.notify(bo.user_id, { title: "Hi", body: "x", url: "/app/pro.html" });   // doesn't throw
  push.setExpoSender(async (m) => { native.push(...m); return m.map(() => ({ status: "ok" })); });
});

test("Stripe comes back to the app through our own page only", async () => {
  const t = await tradie("+61491000010", "Cy");
  ok(await api("POST", "tradie/payouts/setup", { return_to: "app" }, t.tok));
  assert.strictEqual(links.at(-1).return_url, "https://inasec.com.au/app/return.html?bank=done");
  assert.strictEqual(links.at(-1).refresh_url, "https://inasec.com.au/app/return.html?bank=retry");
  ok(await api("POST", "tradie/payouts/setup", { return_to: "inasecpro://evil" }, t.tok));
  assert.strictEqual(links.at(-1).return_url, "https://inasec.com.au/app/pro.html#payouts-done");
});

test("closing an account: not mid-job, then offline, ID deleted, licence kept, ops told", async () => {
  const t = await tradie("+61491000020", "Di");
  const row = await db.one("select user_id from tradies where id = $1", [t.id]);
  const ref = (await db.one("insert into doc_refs (user_id) values ($1) returning ref", [row.user_id])).ref;
  files[ref] = ["id.jpg", "licence.pdf"];
  assert.strictEqual((await api("POST", "tradie/close-account", {}, t.tok)).status, 400);
  const cust = await signIn("+61491000021");
  const u = await db.one("select id from users where phone = '+61491000021'");
  await db.q(`insert into jobs (id, customer_id, status, trade, issue, address, postcode, customer_name, customer_phone, tradie_id, booking_fee)
    values ('WR-AAAAA', $1, 'booked', 'plumber', 'x', 'x', '2034', 'Jane', '+61491000021', $2, 6.99)`, [u.id, t.id]);
  assert.strictEqual((await api("POST", "tradie/close-account", { confirm: true }, t.tok)).body.error, "busy");
  await db.q("update jobs set status = 'cancelled' where id = 'WR-AAAAA'");
  ok(await api("POST", "tradie/close-account", { confirm: true }, t.tok));
  const after = await db.one("select status, online from tradies where id = $1", [t.id]);
  assert.deepStrictEqual([after.status, after.online], ["left", false]);
  assert.deepStrictEqual(files[ref], ["licence.pdf"]);
  assert.ok(await db.one("select 1 from job_events where kind = 'account_closed' and alert and tradie_id = $1", [t.id]));
  assert.strictEqual((await api("POST", "tradie/online", { online: true }, t.tok)).status, 403);
  assert.ok(cust);
});

test("someone who only started an application is removed completely", async () => {
  const tok = await signIn("+61491000030");
  ok(await api("PUT", "tradie/draft", { data: { first_name: "Ed" }, step: 1 }, tok));
  ok(await api("POST", "tradie/close-account", { confirm: true }, tok));
  assert.strictEqual(await db.one("select 1 from users where phone = '+61491000030'"), null);
  assert.strictEqual((await api("GET", "tradie/me", null, tok)).status, 401);
});
