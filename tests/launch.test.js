/*
  Launch controls and document uploads:
  - the tradie and customer sides have separate switches in config.js: the tradie side is open, the customer side
    is not, and the server refuses to create or book jobs while the customer side is off;
  - upload links need a signed-in person, go into a folder the server made for them, never overwrite, and are capped (review item B5).
  Run: node --test tests/launch.test.js
*/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.WR_OPEN_TERRITORIES = "1";
process.env.WR_BAND = "standard"; // prices fixed at the day rate: plumber $180, tradie gets $126 on the default 30% card
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://inasec.com.au";
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);
delete process.env.WR_FORCE_LIVE; // this file tests the real gate

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
let api, db, pool, texts = [], A, B, C, signIn;

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  require("../api/_lib/pay").setStripe(fakeStripe());
  require("../api/_lib/push").setSender({ sendNotification: async () => {} });
  api = client(require("../api/v1"));
  signIn = phoneSignIn(api, texts);
  A = await signIn("+61400000001"); B = await signIn("+61400000002"); C = await signIn("+61400000003");
});
test.after(async () => { await pool.end(); });

// ---------------------------------------------------------------- launch switches
test("the committed config opens the tradie side only, and every page uses the right switch", () => {
  const cfg = read("assets/js/config.js");
  // Supply before demand: tradies sign up and get approved first. Opening the customer side is a separate,
  // deliberate change, because that is the one that takes money.
  assert.match(cfg, /tradieLive:\s*true,/);
  assert.match(cfg, /customerLive:\s*false,/);
  assert.doesNotMatch(cfg, /^\s*live:\s*(true|false)/m, "the old single switch is gone");
  assert.match(read("app/pro.html"), /!window\.TT_CONFIG\.tradieLive\) location\.replace\("pro-demo\.html"/, "tradie app falls back to the demo unless tradieLive");
  assert.match(read("app/lib/api-live.js"), /!C\.customerLive/, "customer app goes live only with customerLive");
  for (const f of ["app/app.js", "app/pro.js", "app/lib/live.js", "app/lib/api-live.js", "assets/js/site.js", "assets/js/config.js"]) {
    assert.doesNotMatch(read(f), /(TT_CONFIG|\bC)\.live\b/, f + " still reads the old switch");
  }
});

test("the server won't create or book jobs while the customer side is off", async () => {
  const R = require("../api/_lib/rules");
  const job = { trade: "plumber", issue: "Blocked drain", address: "12 Arden St, Coogee NSW 2034", name: "Jane", when: "now" };
  assert.strictEqual(R.sideLive("customer"), false);
  let r = await api("POST", "jobs", job, A);
  assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, "not_open");
  r = await api("POST", "jobs/WR-AAAAA/book", { offer_id: "00000000-0000-4000-8000-000000000000" }, A);
  assert.strictEqual(r.status, 503, "booking is gated too");
  assert.strictEqual((await db.q("select 1 from jobs")).length, 0, "nothing was created");
  // The waitlist stays open
  r = await api("POST", "waitlist", { mobile: "0400000099", address: "1 George St, Sydney NSW 2000" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  // Switching the customer side on in the config opens it
  R.C().customerLive = true;
  try {
    r = await api("POST", "jobs", job, A);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  } finally { R.C().customerLive = false; }
  assert.strictEqual(R.sideLive("customer"), false);
  await db.q("update jobs set status = 'cancelled'");
});

// ---------------------------------------------------------------- uploads (B5)
// Stands in for the Blob store, so these tests are about our rules rather than Vercel's.
function fakeStore(log, files) {
  return {
    async list(prefix) {
      log.push({ op: "list" });
      if (!prefix) return [...new Set(files.map((f) => f.split("/")[0]))].map((n) => ({ name: n, id: null }));
      return files.filter((f) => f.startsWith(prefix + "/")).map((f) => ({ id: f, name: f.split("/").pop(), created_at: "2026-10-01T00:00:00Z" }));
    },
    async remove(paths) {
      log.push({ op: "delete", paths });
      paths.forEach((p) => { const i = files.indexOf(p); if (i > -1) files.splice(i, 1); });
      return paths;
    },
    async signedWrite(path, type, max) { log.push({ op: "sign", path, type, max }); files.push(path); return `https://blob.test/${path}?token=w`; },
    async signedRead(path) { log.push({ op: "signRead", path }); return `https://blob.test/${path}?token=r`; },
    async audit(row) { log.push({ op: "audit", action: row.action }); },
  };
}
async function upload(token, body) {
  let status, json; const res = { setHeader() {}, status(n) { status = n; return this; }, json(o) { json = o; return this; }, end() {} };
  await require("../api/upload-url")({ method: "POST", headers: token ? { authorization: "Bearer " + token } : {}, body }, res);
  return { status, json };
}
const png = { kind: "id", type: "image/png", size: 1000 };
const withStorage = async (files, fn) => {
  const docs = require("../api/_lib/docs"), log = [];
  docs.setStorage(fakeStore(log, files));
  try { return await fn(log); } finally { docs.setStorage(null); }
};

test("B5: no upload link without signing in", async () => {
  await withStorage([], async (log) => {
    assert.strictEqual((await upload(null, png)).status, 401);
    assert.strictEqual((await upload("not-a-token", png)).status, 401);
    assert.strictEqual(log.length, 0, "storage was never contacted");
  });
});

test("B5: bad kind, type or size is refused", async () => {
  await withStorage([], async () => {
    assert.strictEqual((await upload(A, { ...png, kind: "selfie" })).status, 400);
    assert.strictEqual((await upload(A, { ...png, type: "text/html" })).status, 400);
    assert.strictEqual((await upload(A, { ...png, size: 11 * 1024 * 1024 })).status, 400);
    assert.strictEqual((await upload(A, { ...png, size: 0 })).status, 400);
  });
});

test("B5: links go into the person's own server-made folder and never allow overwriting", async () => {
  await withStorage([], async (log) => {
    const rival = "99999999-9999-4999-8999-999999999999";
    const a = await upload(A, { ...png, ref: rival, path: rival + "/id.png" }); // a browser trying to choose the folder
    assert.strictEqual(a.status, 200, JSON.stringify(a.json));
    const refA = (await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000001'")).ref;
    assert.notStrictEqual(refA, rival);
    assert.strictEqual(a.json.path, `${refA}/id.png`);
    const signed = log.find((l) => l.op === "sign");
    assert.strictEqual(signed.path, `${refA}/id.png`, "signed for the server's path, not the browser's");
    assert.strictEqual(signed.type, "image/png", "signed for one content type");
    assert.strictEqual(signed.max, 10 * 1024 * 1024, "signed with the size cap, so the browser can't exceed it");
    assert.ok(a.json.url.includes(`${refA}/id.png`));

    const b = await upload(B, { kind: "licence", type: "application/pdf", size: 5000 });
    const refB = (await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000002'")).ref;
    assert.notStrictEqual(refA, refB);
    assert.strictEqual(b.json.path, `${refB}/licence.pdf`);
    // Same person, second document: same folder
    const a2 = await upload(A, { kind: "insurance", type: "image/jpeg", size: 100 });
    assert.strictEqual(a2.json.path, `${refA}/insurance.jpg`);
    assert.strictEqual((await db.q("select 1 from doc_refs")).length, 2);
  });
});

test("B5: replacing a document deletes the old one first, whatever its extension", async () => {
  const ref = (await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000001'")).ref;
  await withStorage([`${ref}/id.heic`, `${ref}/licence.pdf`], async (log) => {
    const r = await upload(A, { kind: "id", type: "image/png", size: 100 });
    assert.strictEqual(r.status, 200);
    const ops = log.map((l) => l.op + (l.paths ? ":" + l.paths.join(",") : ""));
    assert.deepStrictEqual(ops, ["list", `delete:${ref}/id.heic`, "sign"], "old id file removed, licence left alone, then the new link");
  });
});

test("B5: a person can only be issued a limited number of links", async () => {
  await withStorage([], async () => {
    let last;
    for (let i = 0; i < 12; i++) { last = await upload(C, png); if (last.status !== 200) break; }
    assert.strictEqual(last.status, 200);
    const over = await upload(C, png);
    assert.strictEqual(over.status, 429);
  });
});

test("B5: the document folder on an application is the server's, not whatever the browser sends", async () => {
  const mine = (await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000001'")).ref;
  const theirs = (await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000002'")).ref;
  const r = await api("POST", "tradie/apply", { first_name: "Sam", last_name: "Reyes", email: "sam@example.com", business_name: "Sam Plumbing",
    abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [], vehicle: "Ute", terms: true, code_of_conduct: true, on_platform: true,
    docs_ref: theirs, docs_received: ["id"] }, A);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual((await db.one("select docs_ref from tradies")).docs_ref, mine, "linked to the applicant's own folder");
  // Cannot be changed afterwards through a profile update either
  await api("PATCH", "tradie/me", { docs_ref: theirs }, A);
  assert.strictEqual((await db.one("select docs_ref from tradies")).docs_ref, mine);
});

test("B5: an application picks up the folder the person already uploaded into", async () => {
  const r = await api("POST", "tradie/apply", { first_name: "Ben", last_name: "Lee", email: "ben@example.com", business_name: "Ben Electrical",
    abn: "51824753556", licence_number: "412447C", trades: ["electrician"], postcodes: [], vehicle: "Van", terms: true, code_of_conduct: true, on_platform: true }, B);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const before = await db.one("select docs_ref from tradies where first_name = 'Ben'");
  assert.strictEqual(before.docs_ref, await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000002'").then((x) => x.ref), "existing folder picked up at apply time");
});

test("B5: someone who applied first and uploads later gets their folder linked to the application", async () => {
  const D = await signIn("+61400000004");
  const r = await api("POST", "tradie/apply", { first_name: "Dee", last_name: "Wu", email: "dee@example.com", business_name: "Dee Locksmiths",
    abn: "51824753556", licence_number: "512447C", trades: ["locksmith"], postcodes: [], vehicle: "Car", terms: true, code_of_conduct: true, on_platform: true }, D);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual((await db.one("select docs_ref from tradies where first_name = 'Dee'")).docs_ref, null, "nothing uploaded yet");
  await withStorage([], async () => { assert.strictEqual((await upload(D, png)).status, 200); });
  const ref = (await db.one("select ref from doc_refs d join users u on u.id = d.user_id where u.phone = '+61400000004'")).ref;
  assert.strictEqual((await db.one("select docs_ref from tradies where first_name = 'Dee'")).docs_ref, ref);
});

// ---------------------------------------------------------------- payouts before Stripe exists
test("payouts that aren't switched on tell the tradie, instead of erroring", async () => {
  const pay = require("../api/_lib/pay");
  const hadKey = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  pay.setStripe(null);
  try {
    const r = await api("POST", "tradie/payouts/setup", {}, A);
    assert.strictEqual(r.status, 503, JSON.stringify(r.body));
    assert.strictEqual(r.body.error, "payouts_not_open");
    assert.match(r.body.message, /switched on yet/, "says what's actually wrong");
    assert.doesNotMatch(r.body.message, /STRIPE|key/i, "and doesn't leak our configuration");
    // The checklist still has to load, or an approved tradie can't see their own page.
    assert.strictEqual((await api("GET", "tradie/payouts/status", null, A)).status, 200);
  } finally {
    if (hadKey) process.env.STRIPE_SECRET_KEY = hadKey;
    pay.setStripe(fakeStripe());
  }
});

// ---------------------------------------------------------------- part-finished applications
test("a part-finished application comes back, without the agreements", async () => {
  const D = await signIn("+61400000200");
  assert.strictEqual((await api("GET", "tradie/me", null, D)).body.draft, null, "nothing saved yet");

  const r = await api("PUT", "tradie/draft", { step: 2, data: {
    first_name: "Dana", last_name: "Okafor", business_name: "Okafor Electrical", abn: "51824753556",
    trades: ["electrician"], work_days: ["mon", "tue"],
    // A browser can send whatever it likes; only known form fields are kept.
    terms: true, code_of_conduct: true, on_platform: true, status: "active", id: "WR-T-HACK",
  } }, D);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  const back = (await api("GET", "tradie/me", null, D)).body;
  assert.strictEqual(back.tradie, null, "a draft is not an application");
  assert.strictEqual(back.draft.step, 2, "resumes where they stopped");
  assert.strictEqual(back.draft.data.first_name, "Dana");
  assert.deepStrictEqual(back.draft.data.trades, ["electrician"]);
  for (const k of ["terms", "code_of_conduct", "on_platform"]) {
    assert.strictEqual(back.draft.data[k], undefined, k + " is affirmed when they apply, never saved early");
  }
  for (const k of ["status", "id"]) {
    assert.strictEqual(back.draft.data[k], undefined, k + " can't be smuggled in through a draft");
  }
  assert.strictEqual((await db.one("select count(*)::int as n from tradies where id = 'WR-T-HACK'")).n, 0);
});

test("applying supersedes the draft, and long values are trimmed", async () => {
  const D2 = await signIn("+61400000201");
  await api("PUT", "tradie/draft", { step: 1, data: { first_name: "Sam" } }, D2);
  assert.ok((await api("GET", "tradie/me", null, D2)).body.draft, "draft saved");

  const applied = await api("POST", "tradie/apply", { first_name: "Sam", last_name: "Reyes", email: "sam2@example.com",
    business_name: "Sam Plumbing", abn: "51824753556", licence_number: "312447C", trades: ["plumber"], postcodes: [],
    vehicle: "Ute", terms: true, code_of_conduct: true, on_platform: true }, D2);
  assert.strictEqual(applied.status, 200, JSON.stringify(applied.body));
  assert.strictEqual((await db.one("select count(*)::int as n from tradie_drafts d join users u on u.id = d.user_id where u.phone = '+61400000201'")).n, 0,
    "the draft is gone once the real application exists");

  const D3 = await signIn("+61400000202");
  await api("PUT", "tradie/draft", { step: 0, data: { website: "x".repeat(500) } }, D3);
  assert.strictEqual((await api("GET", "tradie/me", null, D3)).body.draft.data.website.length, 200, "long values are trimmed");
});

test("a draft needs a signed-in person, and only ever belongs to them", async () => {
  assert.strictEqual((await api("PUT", "tradie/draft", { step: 0, data: { first_name: "Nobody" } })).status, 401);
  const E = await signIn("+61400000203");
  await api("PUT", "tradie/draft", { step: 0, data: { first_name: "Eve" } }, E);
  // Someone else's session sees their own draft, never Eve's.
  assert.strictEqual((await api("GET", "tradie/me", null, await signIn("+61400000204"))).body.draft, null);
});

// ---------------------------------------------------------------- sample data
test("sample jobs fill the portal, and come out again in one go", async () => {
  const OPS = "x".repeat(40);
  const F = await signIn("+61400000210");
  await api("POST", "tradie/apply", { first_name: "Mia", last_name: "Tran", email: "mia@example.com",
    business_name: "Tran Plumbing", abn: "51824753556", licence_number: "312447C", trades: ["plumber"],
    postcodes: [], vehicle: "Van", terms: true, code_of_conduct: true, on_platform: true }, F);
  const id = (await db.one("select id from tradies where user_id = (select id from users where phone = '+61400000210')")).id;
  await api("POST", "ops/action", { action: "tradie_status", tradie_id: id, status: "active" }, OPS);

  const seeded = await api("POST", "ops/action", { action: "seed_demo", tradie_id: id }, OPS);
  assert.strictEqual(seeded.status, 200, JSON.stringify(seeded.body));
  assert.strictEqual(seeded.body.jobs.length, 5);

  // Exactly one job is live, or the portal would not know which to show as "current".
  const live = await db.q("select id, status from jobs where tradie_id = $1 and status in ('booked','on_way','close_by','arrived')", [id]);
  assert.strictEqual(live.length, 1, "one job in progress");
  assert.strictEqual(live[0].status, "on_way");

  const earn = (await api("GET", "tradie/earnings", null, F)).body;
  assert.ok(earn.totals.pending > 0, "something waiting to be paid");
  assert.ok(earn.totals.all_time > 0, "and something already paid");
  assert.ok(earn.payouts.some((p) => p.kind === "cancel_fee"), "and a cancellation fee");

  const me = (await api("GET", "tradie/me", null, F)).body;
  assert.ok(me.stats.today > 0, "today's earnings aren't empty");
  assert.ok(me.tradie.jobs_done >= 2 && me.tradie.rating > 0, "the counters match the jobs");

  // Every trace of it goes in one call.
  const purged = await api("POST", "ops/action", { action: "purge_demo" }, OPS);
  assert.strictEqual(purged.status, 200, JSON.stringify(purged.body));
  assert.strictEqual((await db.one("select count(*)::int as n from jobs where demo")).n, 0);
  assert.strictEqual((await db.one("select count(*)::int as n from payouts where job_id like 'WR-%' and tradie_id = $1", [id])).n, 0);
  assert.strictEqual((await api("GET", "tradie/earnings", null, F)).body.totals.all_time, 0, "earnings back to nothing");
});

test("sample data refuses to run once the customer side is open", async () => {
  const R = require("../api/_lib/rules");
  R.C().customerLive = true;
  try {
    const r = await api("POST", "ops/action", { action: "seed_demo", tradie_id: "WR-T-ANY" }, "x".repeat(40));
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.error, "live");
  } finally { R.C().customerLive = false; }
});
