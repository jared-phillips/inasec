/*
  A way in for Apple's and Google's app reviewers, who can't receive our texts.

  One mobile, 0491 570 006, signs in with the fixed code in REVIEW_CODE instead of a text. ACMA reserves that number for
  fiction, so it can never be a real person's. It only ever opens the sample account below, which is walled off:
    - real jobs are never sent to it (jobs.js eligibleTradies), and it can't book as a customer (customer.js)
    - its one sample job has no customer phone, card or payout, so nothing reaches Stripe or gets texted
    - it can't start a Stripe account; its position is accepted and thrown away
    - it's left out of the Ops sheet, and its events never alert ops

  Env: REVIEW_CODE, 6 digits. On only while that's set. Remove it (and redeploy) and the number can't sign in, and
  anyone already signed in with it is signed out. The usual limits on codes and wrong guesses still apply.
*/
const db = require("./db");
const R = require("./rules");

const PHONE = "+61491570006", CUSTOMER = "+61491570156";   // both reserved by ACMA
const TRADIE = "WR-T-DEMO1", JOB = "WR-DEMO1";              // ids.js never makes a 1 or an O, so these can't clash
const CHOOSES_AFTER = 6;                                   // seconds before the sample customer picks their offer

function code() {
  const c = String(process.env.REVIEW_CODE || "").trim();
  return /^\d{6}$/.test(c) && !/^(\d)\1{5}$/.test(c) && c !== "123456" ? c : null;
}
const isPhone = (phone) => phone === PHONE;
const isTradie = (t) => !!t && t.id === TRADIE;

// Each sign-in starts from the same clean, approved account, whatever the last reviewer did (including closing it).
async function reset(user) {
  await db.tx(async (x) => {
    await x.q("update users set role = 'tradie', first_name = 'Alex' where id = $1", [user.id]);
    const f = { status: "active", first_name: "Alex", last_name: "Reviewer", email: "appreview@" + R.C().domain, business_name: "Sample Plumbing (app review)",
      abn: "00000000000", licence_number: "SAMPLE", trades: ["plumber"], work_days: ["mon", "tue", "wed", "thu", "fri"], vehicle: "White van, SAMPLE",
      verified: true, needs_review: false, online: false, payouts_enabled: true, weather_sms: false, jobs_done: 0, late_count: 0, docs_received: ["licence", "insurance"] };
    const k = Object.keys(f);
    await x.q(`insert into tradies (id, user_id, ${k.join(", ")}) values ($1, $2, ${k.map((_, i) => "$" + (i + 3)).join(", ")})
      on conflict (id) do update set ${k.map((c) => `${c} = excluded.${c}`).join(", ")}`, [TRADIE, user.id, ...k.map((c) => f[c])]);
    await x.q("update doc_refs set links_issued = 0 where user_id = $1", [user.id]);
    await x.q("delete from jobs where id = $1", [JOB]);
  });
}

// Going online brings the sample job, as if someone nearby had just asked.
async function sampleJob() {
  await db.tx(async (x) => {
    if (await x.one("select 1 from jobs where id = $1 and status in ('booked','on_way','close_by','arrived')", [JOB])) return;
    await x.q("delete from jobs where id = $1", [JOB]);
    const c = await x.one(`insert into users (phone, first_name) values ($1, 'Jordan') on conflict (phone) do update set first_name = excluded.first_name returning id`, [CUSTOMER]);
    const q = R.quote("plumber", Date.now());
    await x.q(`insert into jobs (id, customer_id, trade, issue, description, address, postcode, access, customer_name, booking_fee, band, quoted_call_out, lat, lng, demo, ops_notes)
      values ($1, $2, 'plumber', 'Burst or leaking pipe', 'Sample job for app review. Not a real customer.', '1 Sample St, Coogee NSW 2034', '2034', 'Side gate', 'Jordan', $3, $4, $5, -33.9205, 151.2577, true, 'App review sample')`,
      [JOB, c.id, R.C().fees.booking, q.band, q.price]);
    await x.q("insert into dispatches (job_id, tradie_id, expires_at) values ($1, $2, now() + make_interval(secs => $3))", [JOB, TRADIE, R.C().rules.offerWindowSec]);
  });
}

// The sample customer chooses their offer a few seconds after it's sent. No card is involved.
async function customerChooses() {
  await db.tx(async (x) => {
    const o = await x.one(`update offers set status = 'chosen' where job_id = $1 and tradie_id = $2 and status = 'sent'
      and created_at < now() - make_interval(secs => $3) returning *`, [JOB, TRADIE, CHOOSES_AFTER]);
    if (o) await x.q(`update jobs set status = 'booked', tradie_id = $2, offer_id = $3, call_out = $4, eta_min = $5, platform_pct = $6,
      arrive_by = now() + make_interval(mins => $5), booked_at = now() where id = $1 and status = 'offers'`, [JOB, TRADIE, o.id, o.call_out, o.eta_min, o.platform_pct]);
  });
}

module.exports = { PHONE, TRADIE, JOB, code, isPhone, isTradie, reset, sampleJob, customerChooses };
