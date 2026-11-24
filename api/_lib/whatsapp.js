/*
  The WhatsApp ops agent: Jared runs InaSec from his phone.

  One person only. A message from any number but WA_OWNER is dropped without a reply, so the number gives
  nothing away to a stranger who finds it.

  What it can do
   - Read: the same rows the Ops sheet gets (ops.exportSince), filtered and summarised by Claude.
   - Act: anything the Ops sheet can do (ops.action), but only after a YES. Claude can only *propose* an
     action; the code holds it, reads it back in plain words, and runs it when the next message is YES.
     A model can be talked into things. A stored action plus a literal YES from the owner's number can't.
   - Change the product: opens a GitHub issue labelled "claude", which the Claude Code workflow turns into a
     pull request for review. Same YES rule. Nothing merges itself.
   - Tell him things: new ops alerts are forwarded as they happen (notifyAlerts, called from the minute tick).

  Env (Vercel only, never the browser or the sheet):
    WA_TOKEN            Meta permanent access token (System User, whatsapp_business_messaging)
    WA_PHONE_NUMBER_ID  the WhatsApp Business number's id
    WA_APP_SECRET       the Meta app secret, to check X-Hub-Signature-256 on every webhook
    WA_VERIFY_TOKEN     any long random string, also typed into Meta's webhook setup
    WA_OWNER            Jared's number, digits only with country code (61412345678)
    ANTHROPIC_API_KEY   Claude API key
    WA_MODEL            optional, default claude-sonnet-5-5
    WA_ALERT_TEMPLATE   optional: an approved template with one body parameter, used for alerts when the
                        24-hour WhatsApp window has closed (Meta refuses free text then)
    GITHUB_TOKEN        fine-grained token, Issues: read and write, on the repo below
    WA_GITHUB_REPO      optional, default jared-phillips/tradetap
*/
const crypto = require("crypto");
const db = require("./db");
const ops = require("./ops");
const { timingSafeEqual } = require("./http");

const GRAPH = "https://graph.facebook.com/v21.0";
const MAX_TURNS = 16;          // conversation history sent to Claude
const PENDING_MIN = 15;        // a proposed action lapses after this
const MAX_TOOL_ROUNDS = 6;

let fetcher = (...a) => fetch(...a);
function setFetch(f) { fetcher = f; }          // tests

const configured = () => !!(process.env.WA_TOKEN && process.env.WA_PHONE_NUMBER_ID && process.env.WA_APP_SECRET && process.env.WA_OWNER);
const owner = () => String(process.env.WA_OWNER || "").replace(/\D/g, "");

// ------------------------------------------------------------------ storage (created on first use)
let ready = null;
function ensure() {
  if (!ready) ready = (async () => {
    await db.q(`create table if not exists wa_messages (
      id bigserial primary key, wa_id text, role text not null, content text not null, created_at timestamptz not null default now())`);
    await db.q("create unique index if not exists wa_messages_wa_id on wa_messages (wa_id) where wa_id is not null");
    await db.q(`create table if not exists wa_pending (
      id bigserial primary key, kind text not null, payload jsonb not null, summary text not null,
      status text not null default 'waiting', created_at timestamptz not null default now(), done_at timestamptz, result text)`);
    await db.q(`create table if not exists wa_state (key text primary key, value text not null)`);
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

// ------------------------------------------------------------------ webhook edges
// GET: Meta's one-off subscription check.
function verify(query) {
  const want = process.env.WA_VERIFY_TOKEN || "";
  if (query.get("hub.mode") === "subscribe" && want.length >= 16 && timingSafeEqual(query.get("hub.verify_token") || "", want)) return query.get("hub.challenge") || "";
  return null;
}

function signatureOk(raw, header) {
  const secret = process.env.WA_APP_SECRET || "";
  if (!secret || !header) return false;
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
  return timingSafeEqual(String(header), want);
}

// The text messages in a webhook body, from anyone. Status callbacks (delivered, read) carry none.
function messagesIn(body) {
  const out = [];
  for (const e of (body && body.entry) || []) for (const ch of e.changes || []) {
    for (const m of (ch.value && ch.value.messages) || []) {
      const text = m.type === "text" ? m.text && m.text.body
        : m.type === "button" ? m.button && m.button.text
        : m.type === "interactive" ? (m.interactive && (m.interactive.button_reply || m.interactive.list_reply || {}).title) : null;
      out.push({ id: m.id, from: String(m.from || ""), text: text ? String(text).slice(0, 2000) : null, type: m.type });
    }
  }
  return out;
}

// ------------------------------------------------------------------ sending
async function send(to, body) {
  const chunks = [];
  let s = String(body || "").trim() || "(nothing to say)";
  while (s.length > 3900) { const cut = s.lastIndexOf("\n", 3900) > 2000 ? s.lastIndexOf("\n", 3900) : 3900; chunks.push(s.slice(0, cut)); s = s.slice(cut).trim(); }
  chunks.push(s);
  let last;
  for (const c of chunks) {
    last = await fetcher(`${GRAPH}/${process.env.WA_PHONE_NUMBER_ID}/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${process.env.WA_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: c, preview_url: false } }),
    });
    if (!last.ok) { const err = await last.json().catch(() => ({})); const e = new Error("whatsapp send failed"); e.code = err.error && err.error.code; throw e; }
  }
  return true;
}

async function sendTemplate(to, name, param) {
  const r = await fetcher(`${GRAPH}/${process.env.WA_PHONE_NUMBER_ID}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${process.env.WA_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template",
      template: { name, language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: String(param).slice(0, 900) }] }] } }),
  });
  return r.ok;
}

// ------------------------------------------------------------------ what Claude can see
// Customer and tradie mobiles are masked before anything leaves for the model. Ops never needs a full
// number from WhatsApp: the sheet has them, and the relay means nobody rings anyone directly.
const mask = (v) => (typeof v === "string" && /^\+?\d{9,15}$/.test(v.replace(/\s/g, "")) ? v.replace(/\s/g, "").replace(/^(\+?\d{4})\d+(\d{3})$/, "$1•••$2") : v);
function scrub(row) {
  const o = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === "" || v === null || v === undefined) continue;
    if (/mobile|phone/.test(k)) { o[k] = mask(String(v)); continue; }
    if (/^(docs_ref|stripe_account_id|stripe_payment_intent|offer_ref)$/.test(k)) continue;
    o[k] = v;
  }
  return o;
}

async function snapshot(days) {
  const since = new Date(Date.now() - Math.min(Math.max(Number(days) || 30, 1), 365) * 86400000).toISOString();
  return ops.exportSince(since, 500);
}

const has = (row, q) => !q || JSON.stringify(row).toLowerCase().includes(String(q).toLowerCase());

const READ = {
  async summary() {
    const s = await snapshot(30), T = s.tables || {};
    const today = new Date().toISOString().slice(0, 10);
    const count = (rows, f) => (rows || []).filter(f).length;
    const byStatus = (rows) => (rows || []).reduce((a, r) => ((a[r.status] = (a[r.status] || 0) + 1), a), {});
    return {
      tradies: { by_status: byStatus(T.Tradies), online_now: count(T.Tradies, (t) => t.online === true),
        active_without_payouts: (T.Tradies || []).filter((t) => t.status === "active" && !t.payouts_enabled).map((t) => t.business_name) },
      jobs_last_30_days: byStatus(T.Jobs), jobs_today: count(T.Jobs, (j) => String(j.requested_at).startsWith(today)),
      payouts: byStatus(T.Payouts), callbacks_open: count(T.Callbacks, (c) => !/done|closed/i.test(c.status || "")),
      alerts_last_24h: (s.alerts || []).filter((a) => Date.now() - Date.parse(a.at) < 86400000).length,
      note: "Rows changed in the last 30 days. Customer side is " + (require("./rules").sideLive("customer") ? "LIVE" : "not live yet") + ".",
    };
  },
  async find_rows({ table, query, status, days, limit }) {
    const s = await snapshot(days), rows = (s.tables || {})[table];
    if (!rows) return { error: "unknown table", tables: Object.keys(s.tables || {}) };
    const hit = rows.filter((r) => has(r, query) && (!status || r.status === status));
    return { table, matched: hit.length, rows: hit.slice(-(Math.min(Number(limit) || 15, 40))).reverse().map(scrub) };
  },
  async alerts({ hours }) {
    const s = await snapshot(Math.ceil((Number(hours) || 24) / 24) + 1);
    const cut = Date.now() - (Number(hours) || 24) * 3600000;
    return { alerts: (s.alerts || []).filter((a) => Date.parse(a.at) >= cut).slice(-40).reverse() };
  },
};

// What ops.action accepts, in the words it will be read back in.
const ACTIONS = {
  tradie_status: (p) => `Set tradie ${p.tradie_id} to ${p.status}`,
  tradie_notes: (p) => `Replace the ops notes on tradie ${p.tradie_id}`,
  tradie_google: (p) => `Set tradie ${p.tradie_id}'s Google rating to ${p.google_rating} (${p.google_count || "?"} reviews)`,
  tradie_recheck: (p) => `Re-run the register checks for tradie ${p.tradie_id}`,
  tradie_call_done: (p) => `Mark tradie ${p.tradie_id}'s onboarding call as done`,
  credential_check: (p) => `Mark credential ${p.credential_id} as ${p.result || "pass"}ed (checked by hand)`,
  confirm_arrival: (p) => `Confirm the tradie attended job ${p.job_id} (starts the payout clock)`,
  job_notes: (p) => `Replace the ops notes on job ${p.job_id}`,
  hold_payout: (p) => `HOLD the payout on job ${p.job_id}`,
  release_payout: (p) => `RELEASE the payout on job ${p.job_id} now`,
  cancel_and_refund: (p) => `CANCEL job ${p.job_id} and REFUND the customer`,
  fee_card_save: (p) => `Save a fee card${p.tradie_id ? " for tradie " + p.tradie_id : ""}${p.trade ? " (" + p.trade + ")" : ""}: ` +
    `$${p.fast_30min} / $${p.within_1hr} / $${p.within_3hr} / $${p.later_today}, InaSec ${p.wizz_pct}%`,
};

const TOOLS = [
  { name: "summary", description: "Headline numbers right now: tradies by status, online now, active tradies blocked on payouts, jobs, payouts, open callbacks, alerts in the last 24 h.",
    input_schema: { type: "object", properties: {} } },
  { name: "find_rows", description: "Search one Ops-sheet table (the same rows the sheet mirrors). Tables: Tradies, Credentials, Jobs, Offers, Payments, Payouts, Fee cards, Messages, Waitlist, Callbacks. Free-text query matches any field (name, suburb, job id, trade). Mobiles are masked.",
    input_schema: { type: "object", properties: { table: { type: "string" }, query: { type: "string" }, status: { type: "string" }, days: { type: "number", description: "look back this many days, default 30" }, limit: { type: "number" } }, required: ["table"] } },
  { name: "alerts", description: "Ops alerts (late tradies, can't get in, disputes, problems, payout failures, new applications) in the last N hours.",
    input_schema: { type: "object", properties: { hours: { type: "number" } } } },
  { name: "propose_action", description: "Propose an ops change. It does NOT happen now: Jared is shown it and must reply YES. Use exact ids from find_rows. kinds: " + Object.keys(ACTIONS).join(", ") +
      ". params as the Ops sheet sends them, e.g. {tradie_id, status: applied|verifying|active|suspended|rejected|left} | {job_id} | {tradie_id, notes} | {job_id, notes} | {tradie_id, google_rating, google_count} | {credential_id, result: pass|fail, note?} | {tradie_id?, trade?, fast_30min, within_1hr, within_3hr, later_today, wizz_pct (e.g. 30), switched_off?}.",
    input_schema: { type: "object", properties: { kind: { type: "string", enum: Object.keys(ACTIONS) }, params: { type: "object" } }, required: ["kind", "params"] } },
  { name: "propose_product_change", description: "Propose a change to the product (app, site, rules, copy). If Jared says YES it becomes a GitHub issue labelled 'claude'; the Claude Code workflow then opens a pull request for him to review. Nothing ships without his review. Write the issue so an engineer with no context could do it: what, why, where in the repo if known, how to check.",
    input_schema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] } },
];

const SYSTEM = `You are the InaSec ops agent, talking to Jared (Head of Product / COO) on WhatsApp.
InaSec is an emergency-tradie marketplace in Sydney's Eastern Suburbs. Code still says "Tradetap".
Answer from the tools, never from memory; if a tool doesn't have it, say so. Be brief: this is a phone.
Plain text only (WhatsApp shows *bold* and _italic_; no tables, no markdown headings). Lead with the answer.
To change anything, call propose_action or propose_product_change; nothing happens until Jared replies YES, so say what you proposed and stop.
Never claim an action was done unless the conversation shows "Done:".
Money: every customer price is all-in (call-out + $6.99 booking fee). Repair work is paid directly to the tradie and never through us.
Customer and tradie details are personal information: share only what Jared needs for the task.`;

// ------------------------------------------------------------------ Claude
async function claude(messages) {
  const r = await fetcher("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY || "", "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: process.env.WA_MODEL || "claude-sonnet-5-5", max_tokens: 1200, system: SYSTEM, tools: TOOLS, messages }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("claude " + r.status + " " + ((j.error && j.error.message) || ""));
  return j;
}

async function runTool(name, input) {
  input = input || {};
  if (READ[name]) return READ[name](input);
  if (name === "propose_action") {
    const say = ACTIONS[input.kind];
    if (!say) return { error: "unknown action kind" };
    const params = Object.assign({}, input.params || {}, { action: input.kind });
    return propose("ops", params, say(params));
  }
  if (name === "propose_product_change") {
    const title = String(input.title || "").slice(0, 120), body = String(input.body || "").slice(0, 6000);
    if (!title || !body) return { error: "title and body are required" };
    return propose("issue", { title, body }, `Open a GitHub issue for Claude Code to build: "${title}"`);
  }
  return { error: "no such tool" };
}

async function propose(kind, payload, summary) {
  await db.q("update wa_pending set status = 'replaced' where status = 'waiting'");
  const p = await db.one("insert into wa_pending (kind, payload, summary) values ($1, $2, $3) returning id", [kind, JSON.stringify(payload), summary]);
  return { proposed: true, id: p.id, summary, tell_jared: "Reply YES to do it, or NO to drop it." };
}

// ------------------------------------------------------------------ doing it, after a YES
async function githubIssue({ title, body }) {
  const repo = process.env.WA_GITHUB_REPO || "jared-phillips/tradetap";
  if (!process.env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN isn't set in Vercel");
  const r = await fetcher(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "inasec-ops-agent", "Content-Type": "application/json" },
    body: JSON.stringify({ title, body: body + "\n\n_Requested by Jared on WhatsApp. Claude Code: open a pull request; do not merge._", labels: ["claude"] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("GitHub said " + r.status + " " + (j.message || ""));
  return j.html_url;
}

async function confirm() {
  const p = await db.one(`update wa_pending set status = 'running' where id = (
      select id from wa_pending where status = 'waiting' and created_at > now() - make_interval(mins => $1) order by id desc limit 1)
    returning *`, [PENDING_MIN]);
  if (!p) return "There's nothing waiting for a yes (proposals lapse after " + PENDING_MIN + " minutes).";
  try {
    const payload = typeof p.payload === "string" ? JSON.parse(p.payload) : p.payload;
    let result;
    if (p.kind === "ops") { await ops.action(payload, "whatsapp:" + owner()); result = "Done: " + p.summary + "."; }
    else if (p.kind === "issue") { const url = await githubIssue(payload); result = `Done: issue opened, Claude Code will reply there with a pull request.\n${url}`; }
    else throw new Error("unknown kind");
    await db.q("update wa_pending set status = 'done', done_at = now(), result = $2 where id = $1", [p.id, result]);
    return result;
  } catch (e) {
    const why = String((e && e.message) || e).slice(0, 300);
    await db.q("update wa_pending set status = 'failed', done_at = now(), result = $2 where id = $1", [p.id, why]);
    return "That didn't go through: " + why;
  }
}

async function drop() {
  const r = await db.q("update wa_pending set status = 'dropped' where status = 'waiting' returning id");
  return r.length ? "Dropped. Nothing was changed." : "Nothing was waiting.";
}

// ------------------------------------------------------------------ one inbound message
async function history() {
  const rows = await db.q("select role, content from wa_messages order by id desc limit $1", [MAX_TURNS]);
  const msgs = rows.reverse().map((r) => ({ role: r.role, content: r.content }));
  while (msgs.length && msgs[0].role !== "user") msgs.shift();      // Claude wants the user first
  const merged = [];
  for (const m of msgs) { const last = merged[merged.length - 1]; if (last && last.role === m.role) last.content += "\n" + m.content; else merged.push({ ...m }); }
  return merged;
}

async function think() {
  const messages = await history();
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const res = await claude(messages);
    const uses = (res.content || []).filter((b) => b.type === "tool_use");
    const words = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    if (!uses.length || res.stop_reason !== "tool_use") return words || "(no answer)";
    messages.push({ role: "assistant", content: res.content });
    const results = [];
    for (const u of uses) {
      let out;
      try { out = await runTool(u.name, u.input); } catch (e) { out = { error: String(e.message || e).slice(0, 300) }; }
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out).slice(0, 30000) });
    }
    messages.push({ role: "user", content: results });
  }
  return "That took too many steps. Try asking for one thing at a time.";
}

async function handle(msg) {
  await ensure();
  // Claim the message id first: Meta retries a webhook it thinks failed, and a retry must not act twice.
  const claimed = await db.one("insert into wa_messages (wa_id, role, content) values ($1, 'user', $2) on conflict do nothing returning id",
    [msg.id || null, msg.text || `[${msg.type} message]`]);
  if (!claimed) return { duplicate: true };
  const t = String(msg.text || "").trim();
  let reply;
  if (!msg.text) reply = "I can only read text messages for now.";
  else if (/^(yes|y|yep|confirm|do it)[.!]*$/i.test(t)) reply = await confirm();
  else if (/^(no|n|nope|cancel|stop)[.!]*$/i.test(t)) reply = await drop();
  else {
    try { reply = await think(); }
    catch (e) { console.error("wa agent", e.message); reply = "I couldn't think that through just now (" + String(e.message).slice(0, 80) + "). Try again in a minute."; }
  }
  await db.q("insert into wa_messages (role, content) values ('assistant', $1)", [reply]);
  await send(owner(), reply);
  return { replied: true };
}

// Webhook body in, replies out. Never throws for a stranger: they just get silence.
async function inbound(body) {
  if (!configured()) return { ignored: "not configured" };
  const done = [];
  for (const m of messagesIn(body)) {
    if (m.from !== owner()) { console.warn("wa: ignored a message from a number that isn't the owner"); continue; }
    done.push(await handle(m));
  }
  return { handled: done.length };
}

// ------------------------------------------------------------------ alerts out
const ALERT_WORDS = {
  tradie_applied: "New tradie application", tradie_docs: "Tradie sent documents", no_offers: "A request found no tradie",
  late: "Tradie is late past their band", no_access: "Tradie can't get in", no_access_complete: "Can't-get-in job closed",
  handed_back: "Tradie handed a job back", problem_reported: "Customer reported a problem", repair_disputed: "Repair figure disputed",
  payout_failed: "Payout failed", cancel_money_failed: "Cancellation money failed", tracking_lost: "Tracking never started",
  relay_unmatched: "Text to the relay number matched no job", weather_alert: "Severe weather warning sent to tradies",
  credential_expired: "A tradie's certificate expired", tradie_activated: "Tradie auto-activated", charge_disputed: "Card charge disputed",
};
function alertLine(a) {
  const d = a.detail || {};
  const bits = [ALERT_WORDS[a.kind] || a.kind.replace(/_/g, " ")];
  if (a.job_id) bits.push(a.job_id);
  if (d.business) bits.push(d.business);
  if (d.text) bits.push(`"${String(d.text).slice(0, 120)}"`);
  if (d.why) bits.push(String(d.why).slice(0, 120));
  return "• " + bits.join(" — ");
}

// Called from the minute tick. Sends what's new since last time, at most once per alert.
async function notifyAlerts() {
  if (!configured()) return { skipped: true };
  await ensure();
  const st = await db.one("select value from wa_state where key = 'alerts_after'");
  if (!st) {   // first run: start from now, don't replay history
    const top = await db.one("select coalesce(max(id), 0) as id from job_events");
    await db.q("insert into wa_state (key, value) values ('alerts_after', $1) on conflict (key) do nothing", [String(top.id)]);
    return { started: true };
  }
  const rows = await db.q("select * from job_events where alert and id > $1 order by id limit 20", [Number(st.value)]);
  if (!rows.length) return { sent: 0 };
  const last = rows[rows.length - 1].id;
  // Move the mark first: a failed send is reported in the sheet's email anyway; a repeat on WhatsApp is noise.
  const moved = await db.one("update wa_state set value = $2 where key = 'alerts_after' and value = $1 returning value", [st.value, String(last)]);
  if (!moved) return { sent: 0, raced: true };
  const body = "InaSec alert" + (rows.length > 1 ? "s" : "") + ":\n" + rows.map((r) => alertLine({ ...r, detail: typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail })).join("\n");
  try { await send(owner(), body); }
  catch (e) {
    // 131047: outside WhatsApp's 24-hour window, where only an approved template may be sent.
    if (process.env.WA_ALERT_TEMPLATE) await sendTemplate(owner(), process.env.WA_ALERT_TEMPLATE, body.replace(/\n/g, " ")).catch(() => {});
  }
  return { sent: rows.length };
}

module.exports = { verify, signatureOk, messagesIn, inbound, notifyAlerts, setFetch, configured, scrub, alertLine, _ensure: ensure, _reset: () => { ready = null; } };
