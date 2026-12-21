/*
  Test console endpoints (/api/v1/dev/*), for /console/ on a PREVIEW deployment. They let one person play customer,
  tradie and ops at once without three phones: sign in as any test mobile without a text, make an approved tradie
  with a territory, and move a job's clock forward.

  Off unless DEV_CONSOLE=1, and always off in production (VERCEL_ENV=production), whatever DEV_CONSOLE says.
  Test mobiles only: +61 4 0000 0xxx, so a real person's account can never be signed into from here.
*/
const db = require("./db");
const R = require("./rules");
const { fail } = require("./http");
const { event } = require("./events");

const TEST_PHONE = /^\+6140000\d{4}$/;

function enabled() {
  return process.env.DEV_CONSOLE === "1" && process.env.VERCEL_ENV !== "production";
}
function guard() {
  if (!enabled()) fail(404, "not_found", "No such endpoint.");
}
function testPhone(v) {
  const p = String(v || "").replace(/\s/g, "").replace(/^04/, "+614");
  if (!TEST_PHONE.test(p)) fail(400, "not_test_phone", "Use a test mobile: 0400 000 000 to 0400 009 999.");
  return p;
}

async function signIn(b) {
  guard();
  const phone = testPhone(b.phone);
  const role = ["customer", "tradie", "ops"].includes(b.role) ? b.role : null;
  let u = await db.one("select * from users where phone = $1", [phone]);
  if (!u) u = await db.one("insert into users (phone, first_name) values ($1, $2) returning *", [phone, b.name || null]);
  if (role && role !== u.role) u = await db.one("update users set role = $2 where id = $1 returning *", [u.id, role]);
  const { sessionToken } = require("./auth");
  return { token: await sessionToken(u), user: { id: u.id, phone: u.phone, first_name: u.first_name, role: u.role } };
}

/*
  An approved, online tradie holding a territory, ready for jobs. Payouts are marked ready without Stripe
  onboarding, so releasing their payout at the end of a simulated job will fail at Stripe: that's expected here.
*/
async function seedTradie(b) {
  guard();
  const C = R.C();
  const phone = testPhone(b.phone);
  const trade = C.trades.some((t) => t.id === b.trade) ? b.trade : "plumber";
  const postcode = C.zonePostcodes.includes(String(b.postcode)) ? String(b.postcode) : "2034";
  const first = String(b.name || "Test").slice(0, 30);
  let u = await db.one("select * from users where phone = $1", [phone]);
  if (!u) u = await db.one("insert into users (phone, first_name, role) values ($1, $2, 'tradie') returning *", [phone, first]);
  else await db.q("update users set role = 'tradie' where id = $1", [u.id]);
  let t = await db.one("select * from tradies where user_id = $1", [u.id]);
  if (!t) {
    const id = "WR-T-" + require("./ids").code();
    t = await db.one(`insert into tradies (id, user_id, status, first_name, last_name, email, business_name, abn, trades, licence_number,
        vehicle, verified, needs_review, agreed_terms_at, approved_at, saas_free_until, payouts_enabled, online, online_since, last_seen_at, docs_received)
      values ($1,$2,'active',$3,'Tester',$4,$5,'51824753556',$6,'TEST' || substr($1, 6),'Test van, TEST01',true,false,now(),now(),current_date + 180,true,true,now(),now(),'{licence,insurance}')
      returning *`, [id, u.id, first, `${first.toLowerCase()}@example.test`, `${first} ${trade[0].toUpperCase() + trade.slice(1)}s (test)`, [trade]]);
  } else {
    t = await db.one(`update tradies set status = 'active', online = true, online_since = now(), last_seen_at = now(), payouts_enabled = true,
      trades = (select array(select distinct unnest(trades || $2::text[]))) where id = $1 returning *`, [t.id, [trade]]);
  }
  // A territory, as backup if someone already holds the primary.
  const held = await db.one("select 1 from territories where tradie_id = $1 and postcode = $2 and trade = $3 and status = 'active'", [t.id, postcode, trade]);
  if (!held) {
    const primary = await db.one("select 1 from territories where postcode = $1 and trade = $2 and tier = 'primary' and status = 'active'", [postcode, trade]);
    const G = require("./growth");
    await G.assignTerritory({ tradie_id: t.id, postcode, trade, tier: primary ? "backup" : "primary", monthly_fee: 0, notes: "test console" }, "test console")
      .catch((e) => { if (e.code !== "postcode_full") throw e; });
  }
  await event(db, null, "dev_seed_tradie", "ops", { tradie_id: t.id, postcode, trade }, { tradie_id: t.id });
  const signed = await signIn({ phone });
  return { tradie_id: t.id, postcode, trade, ...signed };
}

/*
  Move a job's clock: everything that happened to it, and every deadline on it, `minutes` further into the past.
  "Late" is then 10 minutes past arrive_by, an offer window expires, payouts come due, and so on.
*/
async function timeTravel(b) {
  guard();
  const mins = Math.max(1, Math.min(60 * 72, parseInt(b.minutes, 10) || 0));
  const job = await db.one("select id from jobs where id = $1", [b.job_id]);
  if (!job) fail(404, "not_found");
  const iv = `make_interval(mins => ${mins})`;
  const cols = ["created_at", "offers_open_at", "booked_at", "on_way_at", "close_by_at", "arrived_at", "completed_at", "arrive_by", "window_start", "window_end"];
  await db.q(`update jobs set ${cols.map((c) => `${c} = ${c} - ${iv}`).join(", ")} where id = $1`, [job.id]);
  await db.q(`update dispatches set notified_at = notified_at - ${iv}, expires_at = expires_at - ${iv} where job_id = $1`, [job.id]);
  await db.q(`update offers set created_at = created_at - ${iv} where job_id = $1`, [job.id]);
  await db.q(`update payouts set release_after = release_after - ${iv} where job_id = $1`, [job.id]);
  await db.q(`update job_tracking set at = at - ${iv} where job_id = $1`, [job.id]);
  await event(db, job.id, "dev_time_travel", "ops", { minutes: mins });
  return { ok: true, job_id: job.id, minutes: mins };
}

// What the console shows in its event log: everything that happened to a job, oldest first.
async function events(jobId) {
  guard();
  return { events: await db.q("select id, kind, actor, tradie_id, detail, created_at from job_events where job_id = $1 order by id", [jobId]) };
}

/*
  Start a test run with a clean slate in one postcode and trade: cancel earlier test-console territories there (so
  the postcode doesn't fill up after a few runs) and close any test jobs still open. Real tradies' territories and
  real jobs are never touched: only rows the console made (notes 'test console', test mobiles).
*/
async function resetArea(b) {
  guard();
  const postcode = String(b.postcode || "2034"), trade = String(b.trade || "plumber");
  const z = await db.q(`update territories set status = 'cancelled', updated_by = 'test console'
    where postcode = $1 and trade = $2 and notes = 'test console' and status <> 'cancelled' returning id`, [postcode, trade]);
  const j = await db.q(`update jobs set status = 'cancelled', cancelled_at = now() where status in ('offers','booked','on_way','close_by','arrived')
    and customer_phone ~ '^\\+6140000\\d{4}$' returning id`);
  return { territories_cleared: z.length, jobs_closed: j.length };
}

/*
  Authorise a booking's card hold with Stripe's test card (pm_card_visa), so a whole job can be run with one click.
  Only with a Stripe TEST key (sk_test_): with a live key this refuses, whatever else is set.
*/
async function payHold(b) {
  guard();
  if (!/^sk_test_/.test(process.env.STRIPE_SECRET_KEY || "")) fail(409, "not_test_mode", "This deployment's Stripe key isn't a test key, so the console won't pay holds.");
  const p = await db.one("select * from payments where stripe_payment_intent = $1 and kind = 'call_out'", [String(b.payment_intent || "")]);
  if (!p) fail(404, "not_found", "No booking hold with that ID.");
  const { stripe } = require("./pay");
  const pi = await stripe().paymentIntents.confirm(p.stripe_payment_intent, { payment_method: "pm_card_visa", return_url: (process.env.APP_URL || "https://inasec.com.au") + "/console/" });
  return { status: pi.status, amount: pi.amount / 100 };
}

module.exports = { enabled, signIn, seedTradie, timeTravel, events, resetArea, payHold, TEST_PHONE };
