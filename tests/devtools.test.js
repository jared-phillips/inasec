/*
  The test console's endpoints (/api/v1/dev/*): off by default, never on in production, test mobiles only,
  and enough to run a whole job without phones.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_FORCE_LIVE = "1";
process.env.WR_BAND = "standard";
delete process.env.WR_OPEN_TERRITORIES;
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "d".repeat(32);

let api, db, S, pool;
const ok = (r, m) => { assert.strictEqual(r.status, 200, (m || "") + " " + JSON.stringify(r.body)); return r.body; };

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  S = fakeStripe(); require("../api/_lib/pay").setStripe(S);
  require("../api/_lib/push").setSender({ sendNotification: async () => {} });
  require("../api/_lib/sms").setSender(async () => {});
  api = client(require("../api/v1"));
});
test.after(async () => { await pool.end(); delete process.env.DEV_CONSOLE; delete process.env.VERCEL_ENV; });

test("off unless DEV_CONSOLE=1, and never in production", async () => {
  delete process.env.DEV_CONSOLE;
  assert.strictEqual((await api("POST", "dev/sign-in", { phone: "0400000101" })).status, 404);
  assert.strictEqual(ok(await api("GET", "public-config")).dev_console, false);
  process.env.DEV_CONSOLE = "1"; process.env.VERCEL_ENV = "production";
  assert.strictEqual((await api("POST", "dev/sign-in", { phone: "0400000101" })).status, 404, "production ignores DEV_CONSOLE");
  assert.strictEqual((await api("POST", "dev/tick", {})).status, 404);
  process.env.VERCEL_ENV = "preview";
  assert.strictEqual(ok(await api("GET", "public-config")).dev_console, true);
});

test("test mobiles only", async () => {
  assert.strictEqual((await api("POST", "dev/sign-in", { phone: "0412345678" })).status, 400, "a real-looking number is refused");
  const r = ok(await api("POST", "dev/sign-in", { phone: "0400 000 101", role: "customer" }));
  assert.strictEqual(r.user.phone, "+61400000101");
});

test("a whole job from the console: seed, request, offer, book, drive late, arrive, finish, confirm", async () => {
  const cust = ok(await api("POST", "dev/sign-in", { phone: "0400000101", role: "customer" })).token;
  const a = ok(await api("POST", "dev/seed-tradie", { phone: "0400000201", name: "Alex", trade: "plumber", postcode: "2034" }));
  const b = ok(await api("POST", "dev/seed-tradie", { phone: "0400000202", name: "Bea", trade: "plumber", postcode: "2034" }));
  const z = await db.q("select tier from territories where postcode = '2034' and trade = 'plumber' order by tier desc");
  assert.deepStrictEqual(z.map((r) => r.tier), ["primary", "backup"]);

  const j = ok(await api("POST", "jobs", { trade: "plumber", issue: "Blocked drain", address: "1 Test St, Coogee NSW 2034", postcode: "2034", when: "now" }, cust));
  ok(await api("POST", `tradie/offers/${j.id}`, { eta_min: 25 }, a.token));
  ok(await api("POST", `tradie/offers/${j.id}`, { eta_min: 15 }, b.token));
  const seen = ok(await api("GET", `jobs/${j.id}`, null, cust));
  const hold = ok(await api("POST", `jobs/${j.id}/book`, { offer_id: seen.offers.find((o) => o.eta_min === 25).offer_id }, cust));
  S.authorise(hold.payment_intent);
  ok(await api("POST", `jobs/${j.id}/booked`, { payment_intent: hold.payment_intent }, cust));
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "on_way" }, a.token));
  ok(await api("POST", "dev/time-travel", { job_id: j.id, minutes: 40 }), "40 minutes pass");
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "arrived" }, a.token));
  ok(await api("POST", `tradie/jobs/${j.id}/status`, { status: "completed" }, a.token));
  assert.strictEqual((await db.one("select late from jobs where id = $1", [j.id])).late, true, "late after the clock moved");
  ok(await api("POST", `jobs/${j.id}/confirm`, { rating: 3 }, cust));
  const ev = ok(await api("GET", `dev/events/${j.id}`));
  const kinds = ev.events.map((e) => e.kind);
  for (const k of ["requested", "offer", "booked", "on_way", "dev_time_travel", "arrived", "completed", "confirmed"]) assert.ok(kinds.includes(k), k + " in " + kinds.join(","));
  ok(await api("POST", "dev/tick", {}));
});

test("the console page drives a job: sign in, seed a tradie, request, offer", async () => {
  const fs = require("fs"), path = require("path");
  const { JSDOM, VirtualConsole, ResourceLoader } = require("jsdom");
  const root = path.join(__dirname, "..");
  await db.q("update jobs set status = 'cancelled' where status in ('offers','booked','on_way','close_by','arrived')");
  const errors = [];
  const vc = new VirtualConsole(); vc.on("jsdomError", (e) => errors.push(e.message));
  class Loader extends ResourceLoader { fetch(url) { return /config\.js/.test(url) ? Promise.resolve(fs.readFileSync(path.join(root, "assets/js/config.js"))) : Promise.resolve(Buffer.from("")); } }
  const dom = new JSDOM(fs.readFileSync(path.join(root, "console/index.html"), "utf8"), {
    url: "https://preview.example/console/", runScripts: "dangerously", resources: new Loader(), pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      // The page's fetch goes straight to the real API router.
      win.fetch = async (url, o = {}) => {
        const p = String(url).replace(/^\/api\/v1\//, "");
        const tok = (o.headers && o.headers.Authorization || "").replace("Bearer ", "") || null;
        const r = await api(o.method || "GET", p, o.body ? JSON.parse(o.body) : undefined, tok);
        return { ok: r.status === 200, status: r.status, json: async () => r.body };
      };
      win.sessionStorage.clear();
    },
  });
  const w = dom.window, $ = (s) => w.document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, what) => { for (let i = 0; i < 160; i++) { if (fn()) return; await wait(50); } assert.fail("timed out: " + what + " | " + $("#out").textContent.slice(0, 300)); };
  await new Promise((r) => w.addEventListener("load", r));
  await until(() => /test console on/.test($("#env").textContent), "env banner");
  const click = (sel) => $(sel).dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  $("#c-phone").value = "0400000301"; $("#a-phone").value = "0400000302";
  click('[data-do="custIn"]'); await until(() => /"role": "customer"/.test($("#out").textContent), "customer sign-in");
  click('[data-do="seedA"]'); await until(() => /tradie_id/.test($("#out").textContent), "seed tradie");
  click('[data-do="request"]'); await until(() => /"status": "offers"/.test($("#out").textContent), "request");
  click('[data-do="offer"]'); await until(() => /"ok": true/.test($("#out").textContent), "offer");
  await until(() => /Choose/.test($("#offers").textContent), "offer shows for the customer");
  await until(() => $("#log").innerHTML.includes("<b>offer</b>"), "timeline");
  w.close();
  assert.deepStrictEqual(errors, []);
});

test("one-click runs: normal, late and free cancellation all tick every step", async () => {
  const fs = require("fs"), path = require("path");
  const { JSDOM, VirtualConsole, ResourceLoader } = require("jsdom");
  const root = path.join(__dirname, "..");
  process.env.STRIPE_SECRET_KEY = "sk_test_" + "x".repeat(20);
  // The fake Stripe authorises a hold the way the real one does with pm_card_visa.
  S.paymentIntents.confirm = async (pid) => { S.authorise(pid); return { id: pid, status: S.intents[pid].status, amount: S.intents[pid].amount }; };
  const errors = [];
  const vc = new VirtualConsole(); vc.on("jsdomError", (e) => errors.push(e.message));
  class Loader extends ResourceLoader { fetch(url) { return /config\.js/.test(url) ? Promise.resolve(fs.readFileSync(path.join(root, "assets/js/config.js"))) : Promise.resolve(Buffer.from("")); } }
  const dom = new JSDOM(fs.readFileSync(path.join(root, "console/index.html"), "utf8"), {
    url: "https://preview.example/console/", runScripts: "dangerously", resources: new Loader(), pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      win.fetch = async (url, o = {}) => {
        const p = String(url).replace(/^\/api\/v1\//, "");
        const tok = (o.headers && o.headers.Authorization || "").replace("Bearer ", "") || null;
        const r = await api(o.method || "GET", p, o.body ? JSON.parse(o.body) : undefined, tok);
        return { ok: r.status === 200, status: r.status, json: async () => r.body };
      };
    },
  });
  const w = dom.window, $ = (s) => w.document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await new Promise((r) => w.addEventListener("load", r));
  for (const kind of ["normal", "late", "cancel"]) {
    $(`[data-run="${kind}"]`).dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    for (let i = 0; i < 200 && !$("#verdict").textContent; i++) await wait(50);
    const steps = [...w.document.querySelectorAll("#steps li")].map((li) => li.className + ": " + li.textContent);
    assert.match($("#verdict").textContent, /Everything worked/, kind + "\n" + steps.join("\n"));
    if (kind === "late") assert.ok(steps.some((s) => /Forfeited/.test(s)), steps.join("\n"));
    if (kind === "normal") assert.ok(steps.some((s) => /\$126\.00 ready for Bea/.test(s)), steps.join("\n"));
  }
  w.close();
  assert.deepStrictEqual(errors, []);
});

test("the console won't pay a hold with a live Stripe key", async () => {
  process.env.STRIPE_SECRET_KEY = "sk_live_" + "x".repeat(20);
  const r = await api("POST", "dev/pay-hold", { payment_intent: "pi_whatever" });
  assert.strictEqual(r.status, 409);
  process.env.STRIPE_SECRET_KEY = "sk_test_" + "x".repeat(20);
});
