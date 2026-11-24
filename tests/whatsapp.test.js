/*
  The WhatsApp ops agent. Claude, Meta and GitHub are all faked, so these tests check what our code does with
  what they send back: who gets an answer, what needs a YES, that a YES does exactly the one stored thing, and
  that alerts go out once.
*/
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { makeDb } = require("./helpers/harness");

process.env.WR_FORCE_LIVE = "1";
process.env.WA_TOKEN = "t";
process.env.WA_PHONE_NUMBER_ID = "123";
process.env.WA_APP_SECRET = "app-secret";
process.env.WA_VERIFY_TOKEN = "v".repeat(20);
process.env.WA_OWNER = "61400000001";
process.env.ANTHROPIC_API_KEY = "k";
process.env.GITHUB_TOKEN = "g";

const wa = require("../api/_lib/whatsapp");
let pool, db, sent = [], claudeScript = [], issues = [];

function reply(obj, ok = true) { return { ok, status: ok ? 200 : 400, json: async () => obj }; }
async function fakeFetch(url, opts) {
  const body = JSON.parse(opts.body || "{}");
  if (url.includes("graph.facebook.com")) { sent.push(body); return reply({ messages: [{ id: "out" }] }); }
  if (url.includes("api.anthropic.com")) {
    const next = claudeScript.shift();
    if (!next) throw new Error("Claude was called more times than the test expected");
    return reply(typeof next === "function" ? next(body) : next);
  }
  if (url.includes("api.github.com")) { issues.push(body); return reply({ html_url: "https://github.com/x/y/issues/7" }); }
  throw new Error("unexpected fetch " + url);
}
const toolUse = (name, input) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_" + name + Math.random(), name, input }] });
const say = (text) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
let n = 0;
const msg = (text, from = process.env.WA_OWNER) => ({ entry: [{ changes: [{ value: { messages: [{ id: "wamid." + (++n), from, type: "text", text: { body: text } }] } }] }] });

async function tradie(name) {
  const u = await db.one("insert into users (phone, role) values ($1, 'tradie') returning id", ["+614100" + String(++n).padStart(5, "0")]);
  return db.one(`insert into tradies (id, user_id, first_name, last_name, email, business_name, abn, status)
    values ($1, $2, 'Sam', 'Hart', 'sam@example.com', $3, '12345678901', 'verifying') returning *`, ["WR-T-" + String(n).padStart(5, "0"), u.id, name]);
}

test.before(async () => {
  pool = await makeDb();
  db = require("../api/_lib/db"); db.setPool(pool);
  require("../api/_lib/push").setSender({ sendNotification: async () => {} });
  wa.setFetch(fakeFetch);
});
test.after(async () => { await pool.end(); });
test.beforeEach(() => { sent = []; claudeScript = []; issues = []; });

test("Meta's subscription check needs the verify token", () => {
  const q = (t) => new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": t, "hub.challenge": "42" });
  assert.strictEqual(wa.verify(q(process.env.WA_VERIFY_TOKEN)), "42");
  assert.strictEqual(wa.verify(q("wrong")), null);
});

test("the webhook signature is checked against the raw body", () => {
  const raw = Buffer.from(JSON.stringify(msg("hi")));
  const good = "sha256=" + crypto.createHmac("sha256", "app-secret").update(raw).digest("hex");
  assert.ok(wa.signatureOk(raw, good));
  assert.ok(!wa.signatureOk(raw, "sha256=" + "0".repeat(64)));
  assert.ok(!wa.signatureOk(Buffer.from(raw.toString() + " "), good), "a changed body fails");
});

test("a stranger gets silence, and Claude is never asked", async () => {
  const r = await wa.inbound(msg("approve everyone", "61499999999"));
  assert.strictEqual(r.handled, 0);
  assert.strictEqual(sent.length, 0);
});

test("a question is answered from the tools, and phone numbers are masked before they reach Claude", async () => {
  await tradie("Coogee Plumbing");
  let seenByClaude = "";
  claudeScript.push(toolUse("find_rows", { table: "Tradies", query: "coogee" }));
  claudeScript.push((body) => { seenByClaude = JSON.stringify(body.messages); return say("1 tradie: Coogee Plumbing, verifying."); });
  await wa.inbound(msg("who's waiting for approval?"));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, process.env.WA_OWNER);
  assert.match(sent[0].text.body, /Coogee Plumbing/);
  assert.match(seenByClaude, /Coogee Plumbing/);
  assert.doesNotMatch(seenByClaude, /\+614100\d{5}/, "a full mobile number reached the model");
});

test("an action is only proposed until the owner says YES, then it happens once", async () => {
  const t = await tradie("Bondi Sparks");
  claudeScript.push(toolUse("propose_action", { kind: "tradie_status", params: { tradie_id: t.id, status: "active" } }));
  claudeScript.push(say(`I've proposed: set ${t.id} to active. Reply YES to do it.`));
  await wa.inbound(msg("approve Bondi Sparks"));
  assert.strictEqual((await db.one("select status from tradies where id = $1", [t.id])).status, "verifying", "nothing happens on a proposal");

  await wa.inbound(msg("YES"));
  assert.strictEqual((await db.one("select status from tradies where id = $1", [t.id])).status, "active");
  assert.match(sent[sent.length - 1].text.body, /^Done: Set tradie .* to active/);

  await wa.inbound(msg("yes"));
  assert.match(sent[sent.length - 1].text.body, /nothing waiting/i, "a second YES does nothing");
});

test("NO drops a proposal, and a newer proposal replaces an older one", async () => {
  const a = await tradie("A Locks"), b = await tradie("B Glass");
  claudeScript.push(toolUse("propose_action", { kind: "tradie_status", params: { tradie_id: a.id, status: "rejected" } }), say("Proposed."));
  await wa.inbound(msg("reject A"));
  claudeScript.push(toolUse("propose_action", { kind: "tradie_status", params: { tradie_id: b.id, status: "rejected" } }), say("Proposed."));
  await wa.inbound(msg("actually reject B instead"));
  await wa.inbound(msg("yes"));
  assert.strictEqual((await db.one("select status from tradies where id = $1", [a.id])).status, "verifying", "the replaced proposal didn't run");
  assert.strictEqual((await db.one("select status from tradies where id = $1", [b.id])).status, "rejected");

  claudeScript.push(toolUse("propose_action", { kind: "tradie_status", params: { tradie_id: a.id, status: "rejected" } }), say("Proposed."));
  await wa.inbound(msg("reject A"));
  await wa.inbound(msg("no"));
  await wa.inbound(msg("yes"));
  assert.strictEqual((await db.one("select status from tradies where id = $1", [a.id])).status, "verifying");
});

test("a product change becomes a labelled GitHub issue only after YES", async () => {
  claudeScript.push(toolUse("propose_product_change", { title: "Show the tradie's suburb on the offer card", body: "Customers want to know how far away they are." }), say("Proposed an issue."));
  await wa.inbound(msg("can we show the tradie's suburb on offers"));
  assert.strictEqual(issues.length, 0);
  await wa.inbound(msg("yes"));
  assert.strictEqual(issues.length, 1);
  assert.deepStrictEqual(issues[0].labels, ["claude"]);
  assert.match(sent[sent.length - 1].text.body, /issues\/7/);
});

test("a retried webhook delivery is handled once", async () => {
  claudeScript.push(say("Hello."));
  const m = msg("hi");
  await wa.inbound(m);
  await wa.inbound(m);
  assert.strictEqual(sent.length, 1);
});

test("new alerts are forwarded once, and history isn't replayed on first run", async () => {
  await db.q("insert into job_events (kind, actor, detail, alert) values ('payout_failed', 'system', $1, true)", [JSON.stringify({ why: "old" })]);
  await wa.notifyAlerts();                       // first run: sets the mark at now
  assert.strictEqual(sent.length, 0);
  await db.q("insert into job_events (kind, actor, detail, alert) values ('problem_reported', 'customer', $1, true)", [JSON.stringify({ text: "still leaking" })]);
  await db.q("insert into job_events (kind, actor, detail, alert) values ('offer', 'tradie', null, false)");
  await wa.notifyAlerts();
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text.body, /Customer reported a problem/);
  assert.match(sent[0].text.body, /still leaking/);
  assert.doesNotMatch(sent[0].text.body, /old/);
  await wa.notifyAlerts();
  assert.strictEqual(sent.length, 1, "nothing new, nothing sent");
});

test("the webhook endpoint refuses an unsigned post and accepts a signed one", async () => {
  const handler = require("../api/whatsapp");
  const { Readable } = require("stream");
  const call = async (raw, sig) => {
    const req = Readable.from([Buffer.from(raw)]);
    Object.assign(req, { method: "POST", url: "/api/whatsapp", headers: sig ? { "x-hub-signature-256": sig } : {} });
    let status; const res = { statusCode: 200, setHeader() {}, end() { status = this.statusCode; } };
    await handler(req, res); return status;
  };
  const raw = JSON.stringify(msg("hi", "61499999999"));
  assert.strictEqual(await call(raw, null), 401);
  assert.strictEqual(await call(raw, "sha256=" + crypto.createHmac("sha256", "app-secret").update(raw).digest("hex")), 200);
});
