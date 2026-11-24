/*
  Money flows. All amounts in dollars here; Stripe gets cents.

  Call-out:  hold (manual capture) when the customer books -> captured when the tradie arrives.
             Free cancel -> hold released. Cancel with a fee -> only the fee is captured from the hold.
  Quote:     charged to the saved card when the customer approves it in the app (3-D Secure handled in the app if asked).
  Payouts:   created when the tradie marks the job complete. Released (Stripe transfer to the tradie's Express account)
             when the customer confirms, or automatically after rules.autoReleaseHours with no problem reported.
             Late arrival (more than rules.lateGraceMin after their own ETA) forfeits the call-out payout.
*/
const db = require("./db");
const R = require("./rules");
const { stripe } = require("./pay");
const { fail } = require("./http");
const { event } = require("./events");

const num = db.num;

/*
  The credit from a wasted call-out, and what it is worth against this booking.

  A customer who paid for a tradie to turn up and couldn't let them in has paid for nothing. The credit is how
  we ask for a second chance. Two rules keep it safe:
    - it comes out of InaSec' share (the booking fee plus our cut of the call-out), never the tradie's;
    - so it is capped at that share. If our share on this job is small, the credit is simply smaller.
  Spent once: the granting job records which job spent it, and that is set in the same transaction as the booking.
*/
async function reattemptCredit(customerId, callOut, pct, runner = db) {
  const C = R.C();
  const worth = Number((C.reattempt || {}).credit || 0);
  if (!worth) return { job_id: null, amount: 0 };
  const row = await runner.one(`select id, reattempt_credit from jobs
     where customer_id = $1 and reattempt_credit > 0 and reattempt_used_on is null
       and no_access_at > now() - make_interval(days => $2)
     order by no_access_at desc limit 1`, [customerId, Number(C.reattempt.days)]);
  if (!row) return { job_id: null, amount: 0 };
  const ourShare = R.round2(Number(C.fees.booking) + R.split(callOut, pct).platform_fee);
  const amount = Math.max(0, Math.min(R.round2(num(row.reattempt_credit)), ourShare));
  return { job_id: amount > 0 ? row.id : null, amount };
}

// What the customer actually pays for a call-out, after any credit.
const dueNow = (callOut, credit) => R.round2(R.total(callOut) - Number(credit || 0));

async function ensureCustomer(user) {
  if (user.stripe_customer_id) return user.stripe_customer_id;
  const c = await stripe().customers.create({ phone: user.phone, name: user.first_name || undefined, metadata: { user_id: user.id } },
    { idempotencyKey: "cust-" + user.id });
  await db.q("update users set stripe_customer_id = $2 where id = $1", [user.id, c.id]);
  user.stripe_customer_id = c.id;
  return c.id;
}

// Customer picked an offer: create the card hold. The browser confirms it with Stripe.js, then calls confirmBooking.
async function createBookingIntent(user, job, offer) {
  const customer = await ensureCustomer(user);
  const credit = await reattemptCredit(user.id, offer.call_out, offer.platform_pct);
  const amount = dueNow(offer.call_out, credit.amount);
  // Drop any earlier unfinished attempt for this job (e.g. they went back and chose someone else).
  const old = await db.q("select * from payments where job_id = $1 and kind = 'call_out' and status = 'pending'", [job.id]);
  for (const p of old) {
    try { await stripe().paymentIntents.cancel(p.stripe_payment_intent); } catch (_) {}
    await db.q("update payments set status = 'cancelled' where id = $1", [p.id]);
  }
  const pi = await stripe().paymentIntents.create({
    amount: R.cents(amount), currency: "aud", customer,
    capture_method: "manual", setup_future_usage: "off_session",
    automatic_payment_methods: { enabled: true },
    description: `InaSec ${job.id} call-out (${job.trade})`,
    statement_descriptor_suffix: "CALL-OUT",
    metadata: { job_id: job.id, offer_id: offer.id, kind: "call_out" },
    transfer_group: job.id,
  });
  await db.q("insert into payments (job_id, kind, stripe_payment_intent, amount, status) values ($1, 'call_out', $2, $3, 'pending')",
    [job.id, pi.id, amount]);
  return { client_secret: pi.client_secret, payment_intent: pi.id, amount,
    credit: credit.amount, credit_from: credit.job_id, call_out: num(offer.call_out), booking_fee: Number(R.C().fees.booking) };
}

// Called by the app after Stripe.js confirms, and again by the Stripe webhook (whichever is first wins).
async function confirmBooking(jobId, piId, actor = "customer") {
  const pi = await stripe().paymentIntents.retrieve(piId);
  if (!pi || pi.metadata.job_id !== jobId || pi.metadata.kind !== "call_out") fail(400, "bad_payment");
  if (pi.status !== "requires_capture") fail(402, "payment_not_authorised", "Your card wasn't authorised. Try another card.");

  const out = await db.tx(async (t) => {
    const job = await t.one("select * from jobs where id = $1 for update", [jobId]);
    if (!job) return { stale: "no_job" };
    if (job.status !== "offers") return job.offer_id === pi.metadata.offer_id ? { already: true } : { stale: "job_moved" };
    const offer = await t.one("select * from offers where id = $1 and job_id = $2 and status = 'sent' for update", [pi.metadata.offer_id, jobId]);
    if (!offer) return { stale: "offer_gone" };
    const busy = await t.one("select 1 from jobs where tradie_id = $1 and status = any($2::text[])", [offer.tradie_id, ["booked", "on_way", "close_by", "arrived"]]);
    if (busy) return { stale: "tradie_busy" };
    // Priced again here rather than trusted from the hold. If the credit was spent elsewhere between the two
    // steps the amounts disagree and the booking is refused, which fails closed: we never over-discount.
    const credit = await reattemptCredit(job.customer_id, offer.call_out, offer.platform_pct, t);
    if (pi.amount !== R.cents(dueNow(offer.call_out, credit.amount))) return { stale: "amount_mismatch" };

    await t.q("update payments set status = 'held', stripe_charge = $2 where stripe_payment_intent = $1", [pi.id, pi.latest_charge || null]);
    // A scheduled booking is due by the end of the window the customer picked; otherwise by the tradie's own ETA.
    const job2 = await t.one(`update jobs set status = 'booked', tradie_id = $2, offer_id = $3, call_out = $4, eta_min = $5,
      platform_pct = $6, arrive_by = coalesce(window_end, now() + make_interval(mins => $5)), booked_at = now(),
      credit = $7, reattempt_of = $8 where id = $1 returning *`,
      [jobId, offer.tradie_id, offer.id, offer.call_out, offer.eta_min, offer.platform_pct, credit.amount, credit.job_id]);
    // Spend the credit inside the same transaction, and only if nothing else has.
    if (credit.job_id) {
      const spent = await t.one("update jobs set reattempt_used_on = $2 where id = $1 and reattempt_used_on is null returning id", [credit.job_id, jobId]);
      if (!spent) return { stale: "credit_gone" };
    }
    const others = await t.q(`update offers set status = case when id = $2 then 'chosen' else 'not_chosen' end
      where job_id = $1 and status = 'sent' returning tradie_id, status`, [jobId, offer.id]);
    await event(t, jobId, "booked", actor, { offer_id: offer.id, call_out: num(offer.call_out), eta_min: offer.eta_min }, { tradie_id: offer.tradie_id });
    return { booked: true, job: job2, offer, others: others.filter((o) => o.status === "not_chosen").map((o) => o.tradie_id) };
  });

  if (out.stale) {
    try { await stripe().paymentIntents.cancel(pi.id); } catch (_) {}
    await db.q("update payments set status = 'cancelled' where stripe_payment_intent = $1", [pi.id]);
    fail(409, out.stale, "That tradie is no longer available, so we didn't charge you. Choose another offer.");
  }
  return out;
}

async function heldPayment(jobId) {
  return db.one("select * from payments where job_id = $1 and kind = 'call_out' and status in ('held','captured') order by created_at desc limit 1", [jobId]);
}

// Tradie arrived: take the call-out.
async function captureCallOut(jobId) {
  const p = await heldPayment(jobId);
  if (!p || p.status !== "held") return null;
  const pi = await stripe().paymentIntents.capture(p.stripe_payment_intent, {}, { idempotencyKey: "cap-" + p.id });
  return db.one("update payments set status = 'captured', amount_captured = $2, stripe_charge = $3 where id = $1 returning *",
    [p.id, pi.amount_received / 100, pi.latest_charge || p.stripe_charge]);
}

// Free cancel or hand-back: release the hold.
async function releaseHold(jobId) {
  const p = await heldPayment(jobId);
  if (!p || p.status !== "held") return null;
  try { await stripe().paymentIntents.cancel(p.stripe_payment_intent); } catch (e) { if (!/canceled|cancelled/.test(e.message)) throw e; }
  return db.one("update payments set status = 'cancelled' where id = $1 returning *", [p.id]);
}

// Cancel with a fee: capture only the fee from the hold; the tradie's part is released straight away.
async function captureCancelFee(job, fee) {
  const p = await heldPayment(job.id);
  if (!p) return null;
  let captured = p;
  if (p.status === "held") {
    const pi = await stripe().paymentIntents.capture(p.stripe_payment_intent, { amount_to_capture: R.cents(fee) }, { idempotencyKey: "fee-" + p.id });
    captured = await db.one("update payments set status = 'captured', amount_captured = $2, stripe_charge = $3 where id = $1 returning *",
      [p.id, pi.amount_received / 100, pi.latest_charge || p.stripe_charge]);
  }
  const tradieGets = Math.min(R.C().cancellation.tradieGets, fee);
  const payout = await db.one(`insert into payouts (tradie_id, job_id, kind, payment_id, gross, platform_fee, amount, status, release_after)
    values ($1, $2, 'cancel_fee', $3, $4, $5, $6, 'pending', now()) on conflict do nothing returning *`,
    [job.tradie_id, job.id, captured.id, fee, R.round2(fee - tradieGets), tradieGets]);
  if (payout) await releasePayout(payout.id);
  return captured;
}

// Customer approved a quote: charge the card saved at booking.
async function chargeQuote(user, job, quote) {
  const base = await heldPayment(job.id);
  if (!base) fail(409, "no_card", "We couldn't find the card used for this booking.");
  const basePi = await stripe().paymentIntents.retrieve(base.stripe_payment_intent);
  const customer = await ensureCustomer(user);
  const existing = await db.one("select * from payments where quote_id = $1 and status in ('pending','captured')", [quote.id]);
  if (existing && existing.status === "captured") return { paid: true };
  let pi;
  try {
    pi = await stripe().paymentIntents.create({
      amount: R.cents(quote.total), currency: "aud", customer, payment_method: basePi.payment_method,
      off_session: true, confirm: true,
      description: `InaSec ${job.id} repair work`,
      metadata: { job_id: job.id, quote_id: quote.id, kind: "quote" }, transfer_group: job.id,
    }, { idempotencyKey: "quote-" + quote.id });
  } catch (e) {
    const failed = e.raw && e.raw.payment_intent;
    if (e.code === "authentication_required" && failed) {
      await db.q(`insert into payments (job_id, kind, quote_id, stripe_payment_intent, amount, status) values ($1, 'quote', $2, $3, $4, 'pending')
        on conflict (stripe_payment_intent) do nothing`, [job.id, quote.id, failed.id, quote.total]);
      return { requires_action: true, client_secret: failed.client_secret, payment_intent: failed.id };
    }
    await db.q("update quotes set status = 'failed' where id = $1", [quote.id]);
    fail(402, "card_declined", "Your card was declined for the repair work. Talk to your tradie or try again.");
  }
  await db.q(`insert into payments (job_id, kind, quote_id, stripe_payment_intent, amount, status) values ($1, 'quote', $2, $3, $4, 'pending')
    on conflict (stripe_payment_intent) do nothing`, [job.id, quote.id, pi.id, quote.total]);
  return settleQuotePayment(pi);
}

// After the PaymentIntent for a quote succeeds (directly, after 3-D Secure, or via webhook).
async function settleQuotePayment(piOrId) {
  const pi = typeof piOrId === "string" ? await stripe().paymentIntents.retrieve(piOrId) : piOrId;
  if (pi.metadata.kind !== "quote") fail(400, "bad_payment");
  if (pi.status !== "succeeded") fail(402, "payment_not_complete", "The payment didn't go through.");
  await db.q("update payments set status = 'captured', amount_captured = $2, stripe_charge = $3 where stripe_payment_intent = $1",
    [pi.id, pi.amount_received / 100, pi.latest_charge || null]);
  const q = await db.one("update quotes set status = 'paid', decided_at = coalesce(decided_at, now()) where id = $1 and status in ('sent','approved','failed') returning *", [pi.metadata.quote_id]);
  if (q) await event(db, pi.metadata.job_id, "quote_paid", "customer", { quote_id: q.id, total: num(q.total) }, { tradie_id: q.tradie_id });
  return { paid: true };
}

// Job complete: create the tradie's payouts (inside the caller's transaction).
async function createPayouts(t, job) {
  const C = R.C();
  const call = await t.one("select * from payments where job_id = $1 and kind = 'call_out' and status = 'captured' order by created_at desc limit 1", [job.id]);
  const hold = job.payout_hold ? "held" : "pending";
  if (call && job.call_out) {
    const s = R.split(job.call_out, job.platform_pct);
    const forfeited = C.rules.lateForfeit === true && job.late === true;
    await t.q(`insert into payouts (tradie_id, job_id, kind, payment_id, gross, platform_fee, amount, status, release_after, note)
      values ($1, $2, 'call_out', $3, $4, $5, $6, $7, now() + make_interval(hours => $8), $9) on conflict do nothing`,
      [job.tradie_id, job.id, call.id, s.gross, s.platform_fee, forfeited ? 0 : s.amount, forfeited ? "forfeited" : hold,
        C.rules.autoReleaseHours, forfeited ? `Arrived more than ${C.rules.lateGraceMin} min after the promised time` : null]);
  }
  // Repair work is agreed and paid between the customer and the tradie directly, so a call-out is the only payout.
}

// Send one payout to the tradie's Stripe account. Safe to call twice (idempotency key per payout).
// The hold is enforced here, at the moment the money moves: the payout row is locked and the job row is share-locked, so a hold
// (problem report, bank dispute, ops) either lands first and we skip, or waits until this transfer is done.
// A held payout, or a payout on a job that is on hold, only goes out when ops releases it on purpose ({ override: true }).
async function releasePayout(payoutId, { override = false } = {}) {
  return db.tx(async (x) => {
    const p = await x.one(`select p.*, t.stripe_account_id, pay.stripe_charge, j.payout_hold
      from payouts p join jobs j on j.id = p.job_id join tradies t on t.id = p.tradie_id
      left join payments pay on pay.id = p.payment_id
      where p.id = $1 for update of p for share of j`, [payoutId]);
    const allowed = override ? ["pending", "held", "failed"] : ["pending", "failed"];
    if (!p || !allowed.includes(p.status)) return p;
    if (p.payout_hold && !override) return p;
    if (num(p.amount) <= 0) return x.one("update payouts set status = 'released', released_at = now() where id = $1 returning *", [p.id]);
    if (!p.stripe_account_id) {
      await x.q("update payouts set status = 'failed', note = 'Tradie has no Stripe payout account yet' where id = $1", [p.id]);
      await event(x, p.job_id, "payout_failed", "system", { payout_id: p.id, why: "no Stripe account" }, { alert: true, tradie_id: p.tradie_id });
      return null;
    }
    try {
      const tr = await stripe().transfers.create({
        amount: R.cents(p.amount), currency: "aud", destination: p.stripe_account_id, transfer_group: p.job_id,
        source_transaction: p.stripe_charge || undefined,
        description: `InaSec ${p.job_id} ${p.kind.replace("_", " ")}`, metadata: { payout_id: p.id, job_id: p.job_id },
      }, { idempotencyKey: "payout-" + p.id });
      const done = await x.one("update payouts set status = 'released', released_at = now(), stripe_transfer_id = $2, note = null where id = $1 returning *", [p.id, tr.id]);
      await event(x, p.job_id, "payout_released", "system", { payout_id: p.id, amount: num(p.amount), kind: p.kind }, { tradie_id: p.tradie_id });
      return done;
    } catch (e) {
      await x.q("update payouts set status = 'failed', note = $2 where id = $1", [p.id, String(e.message).slice(0, 300)]);
      await event(x, p.job_id, "payout_failed", "system", { payout_id: p.id, why: e.message }, { alert: true, tradie_id: p.tradie_id });
      return null;
    }
  });
}

// Customer confirmation and the auto-release job send pending payouts only.
// Held payouts go out only through ops: releaseJobPayouts(id, { includeHeld: true }).
async function releaseJobPayouts(jobId, { includeHeld = false } = {}) {
  const rows = await db.q("select id from payouts where job_id = $1 and status = any($2::text[])", [jobId, includeHeld ? ["pending", "held"] : ["pending"]]);
  for (const r of rows) await releasePayout(r.id, { override: includeHeld });
  return rows.length;
}

async function releaseDuePayouts() {
  const rows = await db.q(`select p.id from payouts p join jobs j on j.id = p.job_id
    where p.status = 'pending' and p.release_after <= now() and not j.payout_hold and j.status in ('completed','confirmed','cancelled')`);
  for (const r of rows) await releasePayout(r.id);
  return rows.length;
}

// Ops: cancel and refund everything on a job (from the Ops sheet).
async function refundJob(jobId) {
  const pays = await db.q("select * from payments where job_id = $1", [jobId]);
  for (const p of pays) {
    if (p.status === "held" || p.status === "pending") {
      try { await stripe().paymentIntents.cancel(p.stripe_payment_intent); } catch (_) {}
      await db.q("update payments set status = 'cancelled' where id = $1", [p.id]);
    } else if (p.status === "captured") {
      const left = R.round2(num(p.amount_captured) - num(p.amount_refunded));
      if (left > 0) await stripe().refunds.create({ payment_intent: p.stripe_payment_intent, amount: R.cents(left) }, { idempotencyKey: "refund-" + p.id });
      await db.q("update payments set status = 'refunded', amount_refunded = amount_captured where id = $1", [p.id]);
    }
  }
  const outs = await db.q("select * from payouts where job_id = $1", [jobId]);
  for (const o of outs) {
    if (o.status === "released" && o.stripe_transfer_id) {
      try { await stripe().transfers.createReversal(o.stripe_transfer_id, {}, { idempotencyKey: "reverse-" + o.id }); } catch (e) { console.error("reversal failed", e.message); }
    }
    if (o.status !== "reversed") await db.q("update payouts set status = 'reversed' where id = $1", [o.id]);
  }
}

module.exports = { reattemptCredit, dueNow, ensureCustomer, createBookingIntent, confirmBooking, heldPayment, captureCallOut, releaseHold, captureCancelFee,
  chargeQuote, settleQuotePayment, createPayouts, releasePayout, releaseJobPayouts, releaseDuePayouts, refundJob };
