/*
  POST /api/stripe-webhook  (Stripe Dashboard > Developers > Webhooks, events listed below)
  Backup path for things the apps normally confirm themselves, so nothing is lost if a phone drops out:
    payment_intent.amount_capturable_updated  -> customer's card hold succeeded: book the job
    payment_intent.succeeded                  -> quote payment succeeded (after 3-D Secure)
    account.updated                           -> tradie finished Stripe onboarding: payouts on
    charge.dispute.created                    -> customer disputed a charge with their bank: hold payouts, alert ops
  Env: STRIPE_WEBHOOK_SECRET. Two endpoints point here (one for your account's events, one for connected accounts'
  account.updated), so put both signing secrets in, separated by a comma.
*/
const { readRaw } = require("./_lib/http");
const { stripe } = require("./_lib/pay");
const db = require("./_lib/db");
const M = require("./_lib/money");
const { notifyBooked } = require("./_lib/customer");
const { syncStripeAccount } = require("./_lib/tradie");
const { event } = require("./_lib/events");

module.exports = async (req, res) => {
  if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
  let evt;
  try {
    const raw = await readRaw(req);
    const secrets = String(process.env.STRIPE_WEBHOOK_SECRET || "").split(",").map((x) => x.trim()).filter(Boolean);
    for (const secret of secrets.length ? secrets : [""]) {
      try { evt = stripe().webhooks.constructEvent(raw, req.headers["stripe-signature"], secret); break; } catch (e) { evt = null; }
    }
    if (!evt) throw new Error("bad signature");
  } catch (e) {
    res.statusCode = 400; return res.end("bad signature");
  }
  try {
    const fresh = await db.one("insert into stripe_events (id, type) values ($1, $2) on conflict do nothing returning id", [evt.id, evt.type]);
    if (!fresh) { res.statusCode = 200; return res.end("duplicate"); }
    const o = evt.data.object;
    if (evt.type === "payment_intent.amount_capturable_updated" && o.metadata && o.metadata.kind === "call_out") {
      try { const out = await M.confirmBooking(o.metadata.job_id, o.id, "system"); if (out.booked) await notifyBooked(out); }
      catch (e) { if (!e.status) throw e; } // stale offer etc. is handled (hold released) inside confirmBooking
    }
    if (evt.type === "payment_intent.succeeded" && o.metadata && o.metadata.kind === "quote") {
      try { await M.settleQuotePayment(o); } catch (e) { if (!e.status) throw e; }
    }
    if (evt.type === "account.updated") await syncStripeAccount(o.id);
    if (evt.type === "charge.dispute.created") {
      const pay = await db.one("select * from payments where stripe_charge = $1", [o.charge]);
      if (pay) {
        await db.q("update jobs set payout_hold = true where id = $1", [pay.job_id]);
        await db.q("update payouts set status = 'held' where job_id = $1 and status = 'pending'", [pay.job_id]);
        await event(db, pay.job_id, "bank_dispute", "system", { amount: o.amount / 100, reason: o.reason }, { alert: true });
      }
    }
    res.statusCode = 200; res.end("ok");
  } catch (e) {
    console.error("webhook", evt.type, e);
    await db.q("delete from stripe_events where id = $1", [evt.id]).catch(() => {});
    res.statusCode = 500; res.end("retry");
  }
};
