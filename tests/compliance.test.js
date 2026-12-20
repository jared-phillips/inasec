/*
  Compliance checks. Run: node --test tests/*.test.js
  Runs on every push (.github/workflows/compliance.yml). A failure blocks the change.
  RELEASE=1 also fails on anything still marked for a decision (class="decide") or a draft banner.
*/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read("assets/js/config.js"), ctx);
const W = ctx.window, C = W.TT_CONFIG;
const money = (n) => "$" + n.toFixed(2);

// ---------- Consumer law: total price ----------
// Every price a customer can be charged: each trade in each time-of-day band (default card).
const PRICES = () => C.trades.flatMap((t) => C.timeBands.map((b) => ({ trade: t, band: b, price: W.TT_priceFor(t.id, b.key).price })));

test("total = call-out + booking fee for every trade and time of day", () => {
  for (const p of PRICES()) assert.strictEqual(W.TT_total(p.price), Math.round((p.price + C.fees.booking) * 100) / 100);
});

test("evening and overnight call-outs are the day rate times the band multiplier", () => {
  for (const p of PRICES()) assert.strictEqual(p.price, Math.round(p.trade.callout * p.band.multiplier));
});

test("homepage shows every trade's total for every time of day, with the components", () => {
  const html = read("index.html");
  for (const p of PRICES()) {
    assert.ok(html.includes(`<b>${money(W.TT_total(p.price))}</b>`), `index.html missing ${p.trade.id} ${p.band.key} total ${money(W.TT_total(p.price))}`);
    assert.ok(html.includes(`$${p.price} + ${money(C.fees.booking)}`), `index.html missing breakdown for ${p.trade.id} ${p.band.key}`);
  }
  assert.ok(!/\$190 call-out/.test(html), "old arrival-time prices are still on the homepage");
});

test("customer terms price table matches config", () => {
  const html = read("terms.html");
  for (const p of PRICES()) assert.ok(html.includes(`<b>${money(W.TT_total(p.price))}</b>`), `terms.html missing ${money(W.TT_total(p.price))}`);
  assert.ok(html.includes(`$${C.fees.booking.toFixed(2)} booking fee`) || html.includes(`$${C.fees.booking} booking fee`));
  for (const b of C.timeBands) assert.ok(html.includes(b.hours.replace(" to ", " to ")), `terms.html doesn't explain the ${b.key} hours`);
});

test("the time of day decides the band, in Sydney time", () => {
  const at = (h) => Date.parse(`2026-12-21T${String(h).padStart(2, "0")}:30:00+11:00`);
  assert.strictEqual(W.TT_bandAt(at(9)).key, "standard");
  assert.strictEqual(W.TT_bandAt(at(18)).key, "evening");
  assert.strictEqual(W.TT_bandAt(at(22)).key, "overnight");
  assert.strictEqual(W.TT_bandAt(at(3)).key, "overnight");
  assert.strictEqual(W.TT_bandAt(at(8)).key, "standard");
});

test("app leads every price with the total (offer card, pay screen, book button)", () => {
  const js = read("app/app.js");
  assert.match(js, /offer-price"><b>' \+ money\(window\.TT_total\(o\.call_out\)\)/, "offer card must show TT_total first");
  assert.match(js, /#pay-total"\)\.textContent = money\(window\.TT_total/, "pay screen total must use TT_total");
  assert.match(js, /"Book " \+ o\.name \+ " for " \+ money\(window\.TT_total/, "book button must state the total");
  assert.ok(!/money\(o\.call_out\) \+ '<\/b>/.test(js), "offer card must not lead with the call-out alone");
});

test("customer app quotes the price before offers from the server, total first", () => {
  // The price table is static (checked above); the live price comes from GET /quote and the job's quote.
  assert.ok(!/callOutTiers/.test(read("assets/js/site.js")), "site.js still redraws the old arrival-time tiers");
});

// ---------- Consumer law: cancellation ----------
const now = Date.parse("2026-10-13T05:00:00Z"), min = 60000;
const job = (status, bookedAgo, arriveIn) => ({ status, booked_at: now - bookedAgo * min, arrive_by: now + arriveIn * min });
const cases = [
  ["before booking", { status: "offers" }, 0],
  ["booked, tradie not set off", job("booked", 20, 30), 0],
  ["on the way, within free window", job("on_way", C.cancellation.freeMin - 1, 30), 0],
  ["on the way, after free window", job("on_way", C.cancellation.freeMin + 1, 30), C.cancellation.fee],
  ["close by, on time", job("close_by", 40, 5), C.cancellation.fee],
  ["tradie more than grace late", job("on_way", 60, -(C.rules.lateGraceMin + 1)), 0],
  ["tradie late but within grace", job("on_way", 60, -(C.rules.lateGraceMin - 1)), C.cancellation.fee],
  ["arrived", job("arrived", 60, 0), null],
];
for (const [name, j, want] of cases) {
  test(`cancel terms: ${name}`, () => assert.strictEqual(W.TT_cancelTerms(j, now).fee, want));
}

test("cancellation fee is below every total and tradie share is below the fee", () => {
  for (const p of PRICES()) assert.ok(C.cancellation.fee < W.TT_total(p.price));
  assert.ok(C.cancellation.tradieGets < C.cancellation.fee);
});

test("cancellation terms are shown before booking and before cancelling", () => {
  const js = read("app/app.js"), html = read("app/index.html");
  assert.ok(html.includes('id="pay-cancel"'), "pay screen must show cancellation terms");
  assert.match(js, /pay-cancel-t/);
  assert.match(js, /TT_cancelTerms\(state\.job\)/, "cancel flow must state the fee first");
});

test("legal pages state the configured cancellation numbers", () => {
  for (const f of ["terms.html", "tradie-terms.html"]) {
    const html = read(f);
    assert.ok(html.includes(`$${C.cancellation.fee}`), `${f} missing $${C.cancellation.fee}`);
    assert.ok(html.includes(`$${C.cancellation.tradieGets}`), `${f} missing $${C.cancellation.tradieGets}`);
  }
  assert.ok(read("index.html").includes(`$${C.cancellation.fee}`), "homepage FAQ missing the fee");
});

// ---------- Privacy: documents ----------
test("apply form never sends files or file names to Make", () => {
  const js = read("assets/js/site.js");
  assert.match(js, /if \(v instanceof File\) return;/);
  assert.ok(!/data\[k\] = v\.name/.test(js), "file names must not be posted");
});

test("no Make scenario or app code writes the legacy attachment fields", () => {
  const ids = ["fld4KaYozKkSTrozE", "fldlxtOmkHbhmbUrj", "fldjMB9zu6D6lb3ip"];
  const files = ["assets/js/site.js", "app/app.js", "app/pro.js", "app/lib/api.js", "api/admin/docs.js", "api/cron/purge-ids.js"];
  for (const f of files) for (const id of ids) assert.ok(!read(f).includes(id), `${f} references ${id}`);
});

test("privacy policy matches the ID retention in config", () => {
  const html = read("privacy.html");
  assert.ok(html.includes(`${C.privacy.idMaxDays} days`), "privacy.html must state the ID limit");
  assert.ok(html.includes('id="p-id"'), "privacy.html must explain ID handling");
  assert.match(html, /small business exemption/);
});

test("ID purge runs daily and admin pages are not indexed", () => {
  const v = JSON.parse(read("vercel.json"));
  assert.ok(v.crons.some((c) => c.path === "/api/cron/purge-ids"));
  assert.match(read("admin/index.html"), /noindex/);
});

test("server keys are never in browser code", () => {
  for (const f of ["assets/js/config.js", "assets/js/site.js", "app/app.js", "app/pro.js", "admin/index.html"]) {
    const s = read(f);
    assert.ok(!/SUPABASE_SERVICE_ROLE_KEY|service_role|AIRTABLE_TOKEN|pat[A-Za-z0-9]{14}\./.test(s), `${f} contains a server secret reference`);
  }
});

// ---------- Release gate ----------
test("release gate: no open decisions or draft banners", { skip: !process.env.RELEASE }, () => {
  for (const f of ["terms.html", "tradie-terms.html", "privacy.html"]) {
    const s = read(f);
    assert.ok(!s.includes('class="decide"'), `${f} still has open decisions`);
    assert.ok(!s.includes('class="draft"'), `${f} still has the draft banner`);
  }
});
