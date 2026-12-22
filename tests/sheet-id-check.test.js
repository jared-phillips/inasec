/*
  Picking Passed/Failed in the Ops sheet's id_check column saves in the app (so the next sync doesn't blank it)
  and deletes the photo ID, exactly as the ID check screen does.
*/
const test = require("node:test");
const assert = require("node:assert");
const { makeDb, fakeStripe, client, phoneSignIn } = require("./helpers/harness");

process.env.OPS_SHARED_SECRET = "x".repeat(40);
process.env.AUTH_SECRET = "test-secret-" + "a".repeat(32);
const OPS = "x".repeat(40);
let api, db, pool, files = {}, log = [], texts = [];
const ok = (r, m) => { assert.ok(r.status === 200, (m || "") + " -> " + r.status + " " + JSON.stringify(r.body)); return r.body; };

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/sms").setSender(async (to, body) => { texts.push({ to, body }); });
  require("../api/_lib/pay").setStripe(fakeStripe());
  require("../api/_lib/docs").setStorage({
    list: async (prefix) => Object.keys(files).filter((k) => k.startsWith(prefix + "/")).map((k) => ({ name: k.split("/").pop(), id: k })),
    remove: async (paths) => { paths.forEach((p) => delete files[p]); return paths; },
    audit: async (row) => { log.push(row); },
    getTradie: async (id) => db.one("select id, docs_ref from tradies where id = $1", [id]),
    saveDecision: async ({ tradie_id, result, checked_by, note }) => { await db.q("update tradies set id_check = $2, id_checked_by = $3, id_note = $4 where id = $1", [tradie_id, result, checked_by, note]); },
    stampPurged: async (ref) => { await db.q("update tradies set id_deleted_at = now() where docs_ref = $1", [ref]); },
  });
  api = client(require("../api/v1"));
});
test.after(async () => { require("../api/_lib/docs").setStorage(null); await pool.end(); });

test("Passed in the sheet sticks, shows in the export, and deletes only the photo ID", async () => {
  const T = await phoneSignIn(api, texts)("+61400000301");
  ok(await api("POST", "tradie/apply", { first_name: "Marc", last_name: "Kop", email: "m@example.com", business_name: "MarcKop Specialists",
    abn: "51824753556", licence_number: "3421C", trades: ["plumber"], postcodes: [], terms: true, code_of_conduct: true, on_platform: true }, T));
  const tid = ok(await api("GET", "tradie/me", null, T)).tradie.id;
  const ref = "0b0e7a52-1c1f-4d8e-9a3b-6f2d1e5c4a10";
  await db.q("update tradies set docs_ref = $2 where id = $1", [tid, ref]);
  files[`${ref}/id.jpg`] = 1; files[`${ref}/licence.pdf`] = 1;

  assert.strictEqual((await api("POST", "ops/action", { action: "id_check", tradie_id: tid, result: "Maybe" }, OPS)).status, 400);
  const out = ok(await api("POST", "ops/action", { action: "id_check", tradie_id: tid, result: "Passed", note: "Matches", by: "jared@inasec.com.au" }, OPS));
  assert.strictEqual(out.id_deleted, 1);
  assert.deepStrictEqual(Object.keys(files), [`${ref}/licence.pdf`]);
  assert.strictEqual(log[0].action, "decision:Passed");

  const mine = ok(await api("GET", "tradie/me", null, T)).tradie;
  assert.strictEqual(mine.id_check, "Passed");   // the tradie's portal shows "Checked", not "Waiting on our check"
  assert.strictEqual(mine.id_checked_by, undefined);
  const ex = ok(await api("GET", "ops/export?since=", null, OPS));
  const row = ex.tables.Tradies.find((r) => r.tradie_id === tid);
  assert.strictEqual(row.id_check, "Passed");
  assert.match(row.id_checked_by, /jared@inasec\.com\.au \(Ops sheet\)/);
  assert.ok(row.id_deleted_at);
});

test("a tradie with no documents yet can still be marked in the sheet", async () => {
  const T = await phoneSignIn(api, texts)("+61400000302");
  ok(await api("POST", "tradie/apply", { first_name: "Ann", last_name: "Bo", email: "a@example.com", business_name: "Ann Electrical",
    abn: "51824753556", licence_number: "1111C", trades: ["electrician"], postcodes: [], terms: true, code_of_conduct: true, on_platform: true }, T));
  const tid = ok(await api("GET", "tradie/me", null, T)).tradie.id;
  const out = ok(await api("POST", "ops/action", { action: "id_check", tradie_id: tid, result: "Failed" }, OPS));
  assert.strictEqual(out.id_deleted, 0);
  assert.strictEqual((await db.one("select id_check from tradies where id = $1", [tid])).id_check, "Failed");
});
