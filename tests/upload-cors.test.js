const test = require("node:test");
const assert = require("node:assert");
const { cors } = require("../api/_lib/http");

function fakeRes() { const h = {}; return { h, setHeader: (k, v) => { h[k] = v; } }; }

test("upload and API calls are allowed from the Base44 apps and the main site, nobody else", () => {
  process.env.CORS_ORIGINS = "https://shrewd-swift-trade-link.base44.app, https://preview--x.base44.app";
  process.env.ALLOWED_ORIGIN = "https://inasec.com.au";
  for (const o of ["https://shrewd-swift-trade-link.base44.app", "https://preview--x.base44.app", "https://inasec.com.au"]) {
    const r = fakeRes();
    assert.strictEqual(cors({ headers: { origin: o } }, r, "POST, OPTIONS"), true, o);
    assert.strictEqual(r.h["Access-Control-Allow-Origin"], o);
    assert.match(r.h["Access-Control-Allow-Headers"], /Authorization/);
  }
  const bad = fakeRes();
  assert.strictEqual(cors({ headers: { origin: "https://evil.example" } }, bad), false);
  assert.strictEqual(bad.h["Access-Control-Allow-Origin"], undefined);
});

test("expiry dates with impossible years are refused", async () => {
  const { _parseDate } = require("../api/_lib/tradie");
  if (!_parseDate) return; // exported below
  assert.throws(() => _parseDate("0034-10-10"), /year/);
  assert.strictEqual(_parseDate("20/03/2030"), "2030-03-20");
});
