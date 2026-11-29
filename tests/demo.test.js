/*
  Cold outbound demo: the signed link, what the page may learn about a lead, what it reports back, and the page itself.
  Real Postgres (PGlite) and the real router; the page runs in jsdom with a stand-in fetch. No network.
*/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const { makeDb, client } = require("./helpers/harness");

process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);
const root = path.join(__dirname, "..");
const CONFIG = fs.readFileSync(path.join(root, "assets/js/config.js"), "utf8");
const DATA = fs.readFileSync(path.join(root, "app/lib/demo-data.js"), "utf8");
const DEMO = fs.readFileSync(path.join(root, "app/demo.js"), "utf8");
const HTML = fs.readFileSync(path.join(root, "app/demo.html"), "utf8");

let api, db, pool, leads;
const statusOf = async (id) => (await db.one("select status from leads where id = $1", [id])).status;
const events = async (id) => db.q("select kind, sid, screen, secs from lead_events where lead_id = $1 order by id", [id]);
const sid = (n) => "visit" + String(n).padStart(6, "0") + "abcd";
const ev = (token, body) => api("POST", "demo/" + token + "/event", body);

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  leads = require("../api/_lib/leads");
  api = client(require("../api/v1"));
});
test.after(async () => { await pool.end(); });

async function lead(over) {
  const r = await leads.upsertLead(Object.assign({ business_name: "Reyes Plumbing", trade: "plumber", suburb: "Coogee", contact_name: "Sam Reyes", email: "sam@reyesplumbing.example", abn: "51 824 753 556", phone: "0400 111 222" }, over));
  return { id: r.lead.id, token: await leads.demoToken(r.lead.id), created: r.created };
}

test("a lead is only ever added once, by ABN or by email", async () => {
  const a = await lead({ business_name: "Dedupe Electrical", trade: "electrician", email: "dee@dedupe.example", abn: "11 222 333 444" });
  assert.strictEqual(a.created, true);
  const sameAbn = await lead({ business_name: "Dedupe Electrical (again)", trade: "electrician", email: "other@dedupe.example", abn: "11222333444" });
  assert.strictEqual(sameAbn.created, false);
  assert.strictEqual(sameAbn.id, a.id);
  const sameEmail = await lead({ business_name: "Someone", trade: "electrician", email: "DEE@dedupe.example", abn: null });
  assert.strictEqual(sameEmail.id, a.id);
  await assert.rejects(() => leads.upsertLead({ business_name: "X", trade: "astronaut" }), /trade must be one of/);
});

test("the link shows the page what it needs and nothing about how to contact the lead", async () => {
  const l = await lead({ business_name: "Link Plumbing", email: "link@linkplumbing.example", abn: "99 888 777 666", phone: "0411 222 333" });
  const r = await api("GET", "demo/" + l.token);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.business, "Link Plumbing");
  assert.strictEqual(r.body.first_name, "Sam");
  assert.strictEqual(r.body.trade, "plumber");
  const raw = JSON.stringify(r.body);
  for (const secret of ["linkplumbing.example", "99888777666", "0411", "email", "phone", "abn"]) assert.ok(!raw.includes(secret), "leaked: " + secret);
  assert.deepStrictEqual(await events(l.id), [], "opening the link records nothing, because mail scanners open links");
});

test("a forged, expired or borrowed token opens nothing", async () => {
  const l = await lead({ business_name: "Forge Plumbing", email: "f@forge.example", abn: null });
  assert.strictEqual((await api("GET", "demo/" + l.token.slice(0, -4) + "AAAA")).status, 404, "tampered signature");
  assert.strictEqual((await api("GET", "demo/" + "x".repeat(40))).status, 404, "garbage");
  const { SignJWT } = await import("jose");
  const key = require("crypto").createHmac("sha256", process.env.AUTH_SECRET).update("inasec-demo-link-v1").digest();
  const expired = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(l.id).setAudience("inasec-demo").setIssuedAt(Math.floor(Date.now() / 1000) - 7200).setExpirationTime(Math.floor(Date.now() / 1000) - 3600).sign(key);
  assert.strictEqual((await api("GET", "demo/" + expired)).status, 404, "expired");
  const wrongAudience = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(l.id).setAudience("something-else").setExpirationTime("1h").sign(key);
  assert.strictEqual((await api("GET", "demo/" + wrongAudience)).status, 404, "wrong audience");
  // And a demo link is not a sign-in.
  assert.strictEqual((await api("GET", "tradie/me", null, l.token)).status, 401);
});

test("opens, time in the app and Apply move a lead up, and never back down", async () => {
  const l = await lead({ business_name: "Heat Plumbing", email: "h@heat.example", abn: null });
  assert.strictEqual((await ev(l.token, { kind: "open", sid: sid(1), screen: "home" })).status, 200);
  assert.strictEqual(await statusOf(l.id), "opened");
  await ev(l.token, { kind: "screen", sid: sid(1), screen: "earnings" });
  assert.strictEqual(await statusOf(l.id), "opened", "one visit and a look around isn't hot");
  await ev(l.token, { kind: "open", sid: sid(2), screen: "home" });
  assert.strictEqual(await statusOf(l.id), "hot", "a second visit is");
  await ev(l.token, { kind: "apply", sid: sid(2), screen: "home" });
  assert.strictEqual(await statusOf(l.id), "applied");
  await ev(l.token, { kind: "open", sid: sid(3), screen: "home" });
  assert.strictEqual(await statusOf(l.id), "applied", "never downgraded");

  const t = await lead({ business_name: "Beat Plumbing", email: "b@beat.example", abn: null });
  await ev(t.token, { kind: "open", sid: sid(4), screen: "home" });
  for (let i = 0; i < 3; i++) await ev(t.token, { kind: "beat", sid: sid(4), screen: "home", secs: 10 });
  assert.strictEqual(await statusOf(t.id), "opened", "30 seconds isn't enough");
  for (let i = 0; i < 6; i++) await ev(t.token, { kind: "beat", sid: sid(4), screen: "home", secs: 10 });
  assert.strictEqual(await statusOf(t.id), "hot", "90 seconds in the app is");
});

test("one report can't claim more than 30 seconds, and junk is refused", async () => {
  const l = await lead({ business_name: "Cap Plumbing", email: "c@cap.example", abn: null });
  await ev(l.token, { kind: "open", sid: sid(5) });
  await ev(l.token, { kind: "beat", sid: sid(5), secs: 100000 });
  assert.strictEqual((await events(l.id)).find((e) => e.kind === "beat").secs, 30);
  assert.strictEqual(await statusOf(l.id), "opened");
  assert.strictEqual((await ev(l.token, { kind: "hack", sid: sid(5) })).status, 400);
  assert.strictEqual((await ev(l.token, { kind: "open", sid: "no" })).status, 400);
});

test("someone who unsubscribed can see their page, but nothing about them is recorded", async () => {
  const l = await lead({ business_name: "Quiet Plumbing", email: "Quiet@Quiet.example", abn: null });
  await db.q("insert into lead_suppressions (email, reason) values ($1, 'unsubscribed')", ["quiet@quiet.example"]);
  const r = await api("GET", "demo/" + l.token);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.quiet, true);
  await ev(l.token, { kind: "open", sid: sid(6) });
  await ev(l.token, { kind: "apply", sid: sid(6) });
  assert.deepStrictEqual(await events(l.id), []);
  assert.strictEqual(await statusOf(l.id), "new");
});

test("the example week scales with the trade and uses the real prices", () => {
  const D = new (require("vm").Script)(DATA);
  const win = { }; const ctx = require("vm").createContext({ self: win, window: win, module: undefined });
  D.runInContext(ctx);
  const data = win.TT_demoData, window = new JSDOM("", { runScripts: "outside-only" }).window;
  window.eval(CONFIG);
  const cfg = window.TT_CONFIG, share = cfg.fees.platformShare;
  const week = (trade, seed) => data.build({ business: "Acme", trade, suburb: "Coogee", seed: seed || "s1" }, cfg, new Date(2026, 10, 29, 14, 0));
  const a = week("plumber"), b = week("plumber");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), "same lead, same week");
  assert.notDeepStrictEqual(a.done.map((j) => j.net), week("plumber", "s2").done.map((j) => j.net), "different leads see different weeks");
  assert.ok(week("locksmith").weekJobs > week("roofer").weekJobs, "a busier trade shows more jobs");
  for (const j of a.done) {
    const tier = cfg.callOutTiers.find((t) => t.price === j.callOut);
    assert.ok(tier, "a call-out price from config.js: " + j.callOut);
    assert.strictEqual(j.net, Math.round(j.callOut * (1 - share) * 100) / 100, "net = call-out less InaSec's share");
  }
  assert.strictEqual(Math.round(a.weekTotal * 100), Math.round(a.done.reduce((s, j) => s + j.net, 0) * 100), "week total adds up");
  assert.strictEqual(a.reviews.length, new Set(a.reviews.map((r) => r.text)).size, "no repeated reviews");
  const flat = JSON.stringify(a);
  assert.ok(!/licen[cs]e number|ABN|\b\d{6,7}[A-Z]\b/.test(flat), "no invented licence or ABN under their name");
  for (const id of ["plumber", "electrician", "locksmith", "glazier", "roofer", "flood"]) assert.ok(week(id).reviews.length >= 4, id + " has its own reviews");
});

function openPage(leadJson) {
  const posts = [];
  const token = "tok." + "a".repeat(30) + ".sig";
  const dom = new JSDOM(HTML, { url: "https://test.local/demo/" + token, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = (url, opts) => {
    if (opts && opts.method === "POST") { posts.push(JSON.parse(opts.body)); return Promise.resolve({ ok: true, json: async () => ({ ok: true }) }); }
    return Promise.resolve({ ok: true, json: async () => leadJson });
  };
  w.eval(CONFIG); w.eval(DATA); w.eval(DEMO);
  return { w, posts, doc: w.document, ready: () => new Promise((r) => setTimeout(r, 60)) };
}

test("the page shows their business, says it's an example, and never trusts a business name as HTML", async () => {
  const evil = '<img src=x onerror="window.pwned=1"><b>Bold</b> Plumbing';
  const p = openPage({ business: evil, first_name: "Sam", trade: "plumber", suburb: "Coogee", postcode: "2034", seed: "seed-1", quiet: false });
  await p.ready();
  const d = p.doc;
  assert.strictEqual(d.querySelector("#biz").textContent, evil);
  assert.strictEqual(d.querySelector("#biz").children.length, 0, "no markup from the business name");
  assert.ok(!d.querySelector('img[src="x"]'), "no injected image");
  assert.ok(!p.w.pwned);
  assert.match(d.querySelector(".ex-banner").textContent, /Example screens/);
  assert.match(d.querySelector(".ex-banner").textContent, /illustrative, not real results/);
  assert.strictEqual(d.querySelectorAll("#offers .offer-row").length, 3);
  assert.ok(d.querySelector("#rv-list").textContent.length > 100, "reviews rendered");
  assert.strictEqual(p.posts[0].kind, "open");
  p.w.close();
});

test("tapping a job shows what you'd get, sending an offer and Apply are both reported", async () => {
  const p = openPage({ business: "Reyes Plumbing", first_name: "Sam", trade: "electrician", suburb: "Coogee", seed: "seed-2", quiet: false });
  await p.ready();
  const d = p.doc, cfg = p.w.TT_CONFIG;
  d.querySelector("#offers .offer-row").click();
  assert.strictEqual(d.querySelector('[data-screen="offer"]').hidden, false);
  assert.strictEqual(d.querySelector("#nav").hidden, true);
  const tier = cfg.callOutTiers[1];
  assert.match(d.querySelector("#earn").textContent, new RegExp("You get\\$" + (tier.price * (1 - cfg.fees.platformShare)).toFixed(2).replace(".", "\\.")));
  d.querySelector("#send-offer").click();
  assert.strictEqual(d.querySelector('[data-screen="sent"]').hidden, false);
  d.querySelector("#apply").click();
  assert.deepStrictEqual(p.posts.map((x) => x.kind).filter((k) => k !== "screen"), ["open", "offer", "apply"]);
  p.w.close();
});

test("a suppressed lead's page reports nothing, and a dead link says so with a way forward", async () => {
  const quiet = openPage({ business: "Quiet Plumbing", first_name: "", trade: "plumber", suburb: "", seed: "q", quiet: true });
  await quiet.ready(); quiet.doc.querySelector("#apply").click();
  assert.deepStrictEqual(quiet.posts, []);
  quiet.w.close();

  const dom = new JSDOM(HTML, { url: "https://test.local/demo/tok." + "b".repeat(30) + ".sig", runScripts: "outside-only" });
  dom.window.fetch = () => Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
  dom.window.eval(CONFIG); dom.window.eval(DATA); dom.window.eval(DEMO);
  await new Promise((r) => setTimeout(r, 60));
  assert.match(dom.window.document.body.textContent, /link has expired/);
  assert.ok(dom.window.document.querySelector('a[href="/apply.html"]'));
  dom.window.close();
});
