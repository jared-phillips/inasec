/*
  Ops sheet sync (ops/apps-script/Code.gs) against an in-memory spreadsheet.
  Checks: rows from the app land in the right columns, re-syncs update in place (no duplicates), sheet-only
  columns survive, formulas aren't overwritten, and ops edits in the sheet are sent back to the app.
*/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), vm = require("vm");

function makeSheet(name, headers) {
  const rows = [headers.slice()];
  const maxRows = { n: 50 };
  const cell = (r, c) => (rows[r - 1] && rows[r - 1][c - 1] !== undefined ? rows[r - 1][c - 1] : "");
  const sh = {
    name, rows, notes: {},
    getName: () => name,
    getLastColumn: () => Math.max(...rows.map((r) => r.length)),
    getLastRow: () => rows.length,
    getMaxRows: () => maxRows.n,
    insertRowsAfter: (_, n) => { maxRows.n += n; },
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => cell(r + i, c + j))),
      getValue: () => cell(r, c),
      setValues: (vals) => vals.forEach((row, i) => row.forEach((v, j) => { while (rows.length < r + i) rows.push([]); rows[r + i - 1][c + j - 1] = v; })),
      setValue: (v) => { while (rows.length < r) rows.push([]); rows[r - 1][c - 1] = v; },
      clearContent: () => { if (rows[r - 1]) rows[r - 1][c - 1] = ""; },
      setNote: (t) => { sh.notes[r + ":" + c] = t; return sh.getRange(r, c); },
      getSheet: () => sh, getRow: () => r, getColumn: () => c, getNumRows: () => nr, getNumColumns: () => nc,
    }),
  };
  return sh;
}

function load() {
  const src = fs.readFileSync(path.join(__dirname, "..", "ops/apps-script/Code.gs"), "utf8");
  const sheets = {}, fetched = [], props = { OPS_SHARED_SECRET: "s".repeat(40) }, mails = [], cache = {};
  const ctx = {
    console, Date, JSON, Math, Object, String, Number, Array, isNaN, encodeURIComponent,
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (n) => sheets[n], toast: () => {} }), flush: () => {}, getUi: () => ({ alert: () => "YES", ButtonSet: {}, Button: { YES: "YES" } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    Utilities: { computeDigest: (_, s) => Array.from(require("crypto").createHash("sha256").update(String(s)).digest()).map((b) => (b > 127 ? b - 256 : b)), DigestAlgorithm: {}, formatDate: (d) => d.toISOString() },
    Session: { getActiveUser: () => ({ getEmail: () => "jared@inasec.com.au" }) },
    UrlFetchApp: { fetch: (url, o) => { fetched.push({ url, o }); return ctx.__respond(url, o); } },
    MailApp: { getRemainingDailyQuota: () => 100 },
    GmailApp: { getAliases: () => [], sendEmail: (to, subject) => mails.push(subject) },
    ScriptApp: {}, ContentService: {},
  };
  vm.createContext(ctx);
  vm.runInContext(src + "\n;this.__api = { SCHEMA, syncFromApp, onOpsEdit, upsertRows_, headers_ };", ctx);
  const api = ctx.__api;
  const tabsNeeded = ["Tradies", "Jobs", "Offers", "Quotes", "Payments", "Payouts", "Waitlist", "Log"];
  for (const t of tabsNeeded) {
    const spec = api.SCHEMA[t];
    sheets[t] = makeSheet(t, spec.cols.map((c) => c[0]).concat(spec.fx));
  }
  sheets.Config = makeSheet("Config", ["key", "value", "notes"]);
  sheets.Config.rows.push(["app_api_url", "https://wizzrepairs.test/api/v1/", ""], ["ops_email", "ops@inasec.com.au", ""]);
  return { ctx, api, sheets, fetched, props, mails };
}

const exportOnce = (tables, alerts = [], cursor = "2026-10-22T01:00:00.000Z") => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ cursor, more: false, tables, alerts }) });

test("sync writes app rows into the tabs and updates them in place", () => {
  const { ctx, api, sheets, fetched, props, mails } = load();
  const T = sheets.Tradies, J = sheets.Jobs;
  ctx.__respond = () => exportOnce({
    Tradies: [{ tradie_id: "WR-T-AAAAA", status: "verifying", first_name: "Sam", mobile: "+61400000010", trades: "plumber", verified: false, applied_at: "2026-10-22T00:00:00.000Z", notes: "" }],
    Jobs: [{ job_id: "WR-BBBBB", status: "offers", call_out: "", booking_fee: 6.99, description: "=HYPERLINK(\"x\")", requested_at: "2026-10-22T00:10:00.000Z" }],
    Payouts: [{ payout_id: "p1", amount: 133, status: "pending" }],
  }, [{ at: "2026-10-22T00:00:00.000Z", kind: "tradie_applied", job_id: "", tradie_id: "WR-T-AAAAA", detail: { business: "Sam Plumbing" } }]);
  api.syncFromApp();
  assert.strictEqual(fetched[0].url, "https://wizzrepairs.test/api/v1/ops/tick", "housekeeping runs first");
  assert.strictEqual(fetched[0].o.method, "post");
  const exports = () => fetched.filter((f) => f.url.includes("/ops/export"));
  assert.ok(exports()[0].url.startsWith("https://wizzrepairs.test/api/v1/ops/export?since="), exports()[0].url);
  assert.strictEqual(exports()[0].o.headers.Authorization, "Bearer " + "s".repeat(40));
  const h = api.headers_("Tradies");
  assert.strictEqual(T.rows[1][h.tradie_id - 1], "WR-T-AAAAA");
  assert.strictEqual(T.rows[1][h.mobile - 1], "+61400000010");
  assert.ok(T.rows[1][h.applied_at - 1] instanceof Date, "dates become real dates");
  const jh = api.headers_("Jobs");
  assert.notStrictEqual(String(J.rows[1][jh.description - 1])[0], "=", "text never becomes a formula");
  assert.strictEqual(props.APP_SYNC_CURSOR, "2026-10-22T01:00:00.000Z");
  assert.ok(mails.some((m) => /New tradie application/.test(m)), "ops emailed about the application");

  // A sheet-only column (onboarding call) and a formula column must survive the next sync
  T.rows[1][h.onboarding_rep - 1] = "Priya";
  T.rows[1][h.jobs_done - 1] = "=FORMULA";
  ctx.__respond = () => exportOnce({ Tradies: [{ tradie_id: "WR-T-AAAAA", status: "active", payouts_enabled: true }] }, [], "2026-10-22T02:00:00.000Z");
  api.syncFromApp();
  assert.strictEqual(T.rows.length, 2, "updated in place, not duplicated");
  assert.strictEqual(T.rows[1][h.status - 1], "active");
  assert.strictEqual(T.rows[1][h.payouts_enabled - 1], true);
  assert.strictEqual(T.rows[1][h.onboarding_rep - 1], "Priya", "sheet-only column kept");
  assert.strictEqual(T.rows[1][h.jobs_done - 1], "=FORMULA", "formula column untouched");
  assert.ok(exports()[1].url.includes(encodeURIComponent("2026-10-22T01:00:00.000Z")), "uses the saved cursor");
});

test("a failed ops/tick still syncs, and ops hear about it after an hour of failures", () => {
  const { ctx, api, sheets, props, mails } = load();
  ctx.__respond = (url) => url.endsWith("/ops/tick")
    ? { getResponseCode: () => 500, getContentText: () => '{"error":"boom","message":"boom"}' }
    : exportOnce({ Tradies: [{ tradie_id: "WR-T-CCCCC", status: "verifying" }] });
  for (let i = 0; i < 4; i++) api.syncFromApp();
  assert.strictEqual(sheets.Tradies.rows[1][api.headers_("Tradies").tradie_id - 1], "WR-T-CCCCC", "export still ran");
  assert.strictEqual(props.APP_TICK_FAILS, "4");
  assert.ok(!props.APP_SYNC_FAILS, "the sync itself is not counted as failing");
  assert.ok(mails.some((m) => /housekeeping/.test(m)), "ops emailed");
  ctx.__respond = (url) => url.endsWith("/ops/tick") ? { getResponseCode: () => 200, getContentText: () => '{"closed":0}' } : exportOnce({});
  api.syncFromApp();
  assert.ok(!props.APP_TICK_FAILS, "counter resets once it works");
});

test("ops edits in the sheet go back to the app", () => {
  const { ctx, api, sheets, fetched } = load();
  ctx.__respond = () => exportOnce({ Tradies: [{ tradie_id: "WR-T-AAAAA", status: "verifying" }], Jobs: [{ job_id: "WR-BBBBB", status: "completed" }] });
  api.syncFromApp();
  const T = sheets.Tradies, h = api.headers_("Tradies");
  ctx.__respond = () => ({ getResponseCode: () => 200, getContentText: () => '{"ok":true}' });
  T.rows[1][h.status - 1] = "active";
  api.onOpsEdit({ range: T.getRange(2, h.status), value: "active", oldValue: "verifying" });
  const sent = fetched[fetched.length - 1];
  assert.ok(sent.url.endsWith("/ops/action"));
  assert.deepStrictEqual(JSON.parse(sent.o.payload), { action: "tradie_status", tradie_id: "WR-T-AAAAA", status: "active", by: "jared@inasec.com.au" });

  const J = sheets.Jobs, jh = api.headers_("Jobs");
  J.rows[1][jh.ops_action - 1] = "hold_payout";
  api.onOpsEdit({ range: J.getRange(2, jh.ops_action), value: "hold_payout" });
  assert.deepStrictEqual(JSON.parse(fetched[fetched.length - 1].o.payload), { action: "hold_payout", job_id: "WR-BBBBB", by: "jared@inasec.com.au" });
  assert.strictEqual(J.rows[1][jh.ops_action - 1], "", "action cell cleared once done");

  // App refuses: the cell goes back to what it was
  ctx.__respond = () => ({ getResponseCode: () => 400, getContentText: () => '{"error":"bad_status","message":"bad status"}' });
  T.rows[1][h.status - 1] = "bogus";
  api.onOpsEdit({ range: T.getRange(2, h.status), value: "bogus", oldValue: "active" });
  assert.strictEqual(T.rows[1][h.status - 1], "active");
  assert.ok(Object.values(T.notes).some((n) => /Not saved/.test(n)));
});
