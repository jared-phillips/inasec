/*
  Cold outbound: leads and their personalised demo page.

  A lead is a tradie we might email. Each gets a link, inasec.com.au/demo/<token>, that opens the Pro app
  with their business name and trade on it. The token is a JWT we sign ourselves, and it carries only the lead id:
  nothing about the business is in the URL, and it can't be used as a sign-in (different key and audience).

  The page tells us what the lead does with it (opens, screens, time spent, Apply). From that a lead is marked
  opened, hot (two visits, or 90 seconds in the app) or applied, which is what Dan works from.

  Rules baked in:
    - Opening the link records nothing. Mail scanners fetch links; only the page's own script reports an open.
    - Someone on the suppression list can still see their page, but nothing about them is recorded.
    - The page gets the business name, first name, trade and suburb. Never an email, phone or ABN.

  Env: AUTH_SECRET (the same 32+ characters sign-in uses; the demo key is derived from it).
*/
const crypto = require("crypto");
const db = require("./db");
const R = require("./rules");
const { fail, text } = require("./http");

const DEMO_DAYS = 90;
const KINDS = ["open", "screen", "beat", "apply", "offer"];
const RANK = { new: 0, emailed: 1, opened: 2, hot: 3, applied: 4 };
const HOT_VISITS = 2, HOT_SECS = 90;
const EVENTS_PER_HOUR = 300;

function demoKey() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET is not set (needs 32+ characters)");
  return crypto.createHmac("sha256", s).update("inasec-demo-link-v1").digest();
}

async function demoToken(leadId) {
  const { SignJWT } = await import("jose");
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(leadId))
    .setAudience("inasec-demo")
    .setIssuedAt()
    .setExpirationTime(DEMO_DAYS + "d")
    .sign(demoKey());
}

async function leadIdFrom(token) {
  const { jwtVerify } = await import("jose");
  try {
    const { payload } = await jwtVerify(token, demoKey(), { algorithms: ["HS256"], audience: "inasec-demo" });
    return payload.sub;
  } catch (e) {
    fail(404, "link_expired", "This link has expired. You can still apply at inasec.com.au/apply.html.");
  }
}

async function suppressed(lead) {
  if (lead.status === "suppressed") return true;
  if (!lead.email) return false;
  return !!(await db.one("select 1 as x from lead_suppressions where email = $1", [String(lead.email).toLowerCase()]));
}

async function loadLead(token) {
  const id = await leadIdFrom(token);
  const lead = await db.one("select * from leads where id = $1", [id]);
  if (!lead) fail(404, "link_expired", "This link has expired. You can still apply at inasec.com.au/apply.html.");
  return lead;
}

const firstName = (n) => (String(n || "").trim().split(/\s+/)[0] || "").slice(0, 40);

// What the demo page needs, and nothing more.
async function open(token) {
  const lead = await loadLead(token);
  return {
    business: lead.business_name,
    first_name: firstName(lead.contact_name),
    trade: lead.trade,
    suburb: lead.suburb,
    postcode: lead.postcode,
    seed: lead.id,
    quiet: await suppressed(lead),
  };
}

// The page reports what happened. Returns { ok: true } however it goes, so the page never shows an error.
async function event(token, b) {
  const lead = await loadLead(token);
  if (await suppressed(lead)) return { ok: true };
  const kind = String(b.kind || ""), sid = String(b.sid || "");
  if (!KINDS.includes(kind) || !/^[a-z0-9]{8,40}$/i.test(sid)) fail(400, "bad_event");
  const screen = /^[a-z-]{1,20}$/.test(String(b.screen || "")) ? String(b.screen) : null;
  const secs = kind === "beat" ? Math.max(0, Math.min(30, Math.round(Number(b.secs) || 0))) : null;

  const recent = await db.one("select count(*)::int as n from lead_events where lead_id = $1 and created_at > now() - interval '1 hour'", [lead.id]);
  if (recent.n >= EVENTS_PER_HOUR) return { ok: true };

  await db.q("insert into lead_events (lead_id, sid, kind, screen, secs) values ($1, $2, $3, $4, $5)", [lead.id, sid, kind, screen, secs]);
  await recompute(lead);
  return { ok: true };
}

// A lead only ever moves up: new, emailed, opened, hot, applied.
async function recompute(lead) {
  const s = await db.one(
    `select count(distinct sid) filter (where kind = 'open')::int as visits,
            coalesce(sum(secs) filter (where kind = 'beat'), 0)::int as secs,
            coalesce(bool_or(kind = 'apply'), false) as applied
       from lead_events where lead_id = $1`, [lead.id]);
  const next = s.applied ? "applied" : (s.visits >= HOT_VISITS || s.secs >= HOT_SECS) ? "hot" : s.visits >= 1 ? "opened" : null;
  if (!next || (RANK[next] || 0) <= (RANK[lead.status] || 0)) return lead.status;
  await db.q("update leads set status = $2, updated_at = now() where id = $1 and status <> 'suppressed'", [lead.id, next]);
  return next;
}

// ---------------------------------------------------------------- creating leads (importers and tools use this)
const abnOf = (v) => { const d = String(v || "").replace(/\D/g, ""); return d.length === 11 ? d : null; };
const emailOf = (v) => { const e = String(v || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null; };

// Adds a lead, or returns the one we already have for that ABN or email. Never creates a duplicate.
async function upsertLead(x) {
  const business = text(x.business_name, 120);
  if (!business) fail(400, "business_required");
  const trade = String(x.trade || "");
  if (!R.C().trades.some((t) => t.id === trade)) fail(400, "bad_trade", "trade must be one of: " + R.C().trades.map((t) => t.id).join(", "));
  const abn = abnOf(x.abn), email = emailOf(x.email);
  const existing = await db.one("select * from leads where ($1::text is not null and abn = $1) or ($2::text is not null and lower(email) = $2) limit 1", [abn, email]);
  if (existing) return { lead: existing, created: false };
  const lead = await db.one(
    `insert into leads (business_name, contact_name, trade, suburb, postcode, email, phone, abn, source)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [business, text(x.contact_name, 80), trade, text(x.suburb, 80), text(x.postcode, 8), email, text(x.phone, 20), abn, text(x.source, 30) || "manual"]);
  return { lead, created: true };
}

module.exports = { demoToken, open, event, recompute, upsertLead, suppressed, firstName, HOT_VISITS, HOT_SECS };
