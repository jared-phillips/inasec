/*
  Launch controls and document uploads:
  - the tradie and customer sides have separate switches in config.js, both off in the committed file, and the server
    refuses to create or book jobs while the customer side is off;
  - upload links need a signed-in person, go into a folder the server made for them, never overwrite, and are capped (review item B5).
  Run: node --test tests/launch.test.js
*/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.WR_IGNORE_HOURS = "1";
process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.APP_URL = "https://wizzrepairs.com";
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
test("both launch switches are off in the committed config, and every page uses the right one", () => {
  const cfg = read("assets/js/config.js");
  assert.match(cfg, /tradieLive:\s*false,/);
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
Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc" });
function storage(log, files) {
  const resp = (status, obj) => ({ ok: status < 400, status, json: async () => obj });
  return async (url, o = {}) => {
    const u = String(url), body = o.body ? JSON.parse(o.body) : {};
    if (o.method === "DELETE") { log.push({ op: "delete", paths: body.prefixes }); body.prefixes.forEach((p) => { const i = files.indexOf(p); if (i > -1) files.splice(i, 1); }); return resp(200, []); }
    if (u.includes("/object/list/")) { log.push({ op: "list" }); return resp(200, files.filter((f) => f.startsWith(body.prefix + "/")).map((f) => ({ id: "x", name: f.split("/").pop(), created_at: "2026-10-01T00:00:00Z" }))); }
    if (u.includes("/object/upload/sign/")) { const p = u.split("/object/upload/sign/tradie-docs/")[1]; log.push({ op: "sign", path: p, upsert: o.headers["x-upsert"] }); return resp(200, { url: "/object/upload/sign/tradie-docs/" + p + "?token=t" }); }
    throw new Error("unexpected request " + u);
  };
}
async function upload(token, body) {
  let status, json; const res = { setHeader() {}, status(n) { status = n; return this; }, json(o) { json = o; return this; }, end() {} };
  await require("../api/upload-url")({ method: "POST", headers: token ? { authorization: "Bearer " + token } : {}, body }, res);
  return { status, json };
}
const png = { kind: "id", type: "image/png", size: 1000 };
const withStorage = async (files, fn) => { const real = global.fetch, log = []; global.fetch = storage(log, files); try { return await fn(log); } finally { global.fetch = real; } };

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
    assert.ok(a.json.url.startsWith("https://sb.test/storage/v1/object/upload/sign/tradie-docs/" + refA));
    assert.strictEqual(log.find((l) => l.op === "sign").upsert, "false", "overwriting is not allowed");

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
