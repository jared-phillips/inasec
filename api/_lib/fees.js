/*
  Fee cards: what a tradie charges for a call-out, and what share InaSec keeps.

  Since Dec 2026 a call-out is priced per trade and multiplied by the time-of-day band the job was requested in
  (config.js trades[].callout and timeBands). A card can replace the trade's base call-out with the tradie's own
  (callout, in dollars, before the band multiplier) and sets platform_pct, the share of the call-out InaSec keeps
  (e.g. 0.30). The tradie gets the rest. A card with no callout keeps the trade's base price and only sets the share.

  Cards are set by ops (Ops sheet "Fee cards" tab, or the ops console) and can be scoped:
    tradie + trade   this tradie, this repair type        (most specific, wins)
    tradie only      this tradie, any repair type
    trade only       everyone, this repair type
    neither          everyone (overrides the config.js defaults without a deploy)
  No card at all = the defaults in config.js.

  The platform share is never shown to customers. Tradies see what they will receive in dollars.
  The card is read when the tradie sends an offer, and the price and share are copied onto the offer,
  so changing a card never changes the price of an offer that's already out, or a booking.
*/
const db = require("./db");
const R = require("./rules");

const num = db.num;

function defaults() {
  return { id: null, scope: "default", callout: null, platform_pct: Number(R.C().fees.platformShare) };
}

const shape = (r) => r && {
  id: r.id, tradie_id: r.tradie_id || null, trade: r.trade || null,
  callout: r.callout === null || r.callout === undefined ? null : num(r.callout), platform_pct: Number(r.platform_pct),
  scope: r.tradie_id ? (r.trade ? "tradie_trade" : "tradie") : (r.trade ? "trade" : "everyone"),
  active: r.active !== false, note: r.note || null,
};

// The card that applies to this tradie for this kind of job.
async function cardFor(tradieId, trade, runner = db) {
  const r = await runner.one(`select * from fee_cards where active
      and (tradie_id = $1 or tradie_id is null) and (trade = $2 or trade is null)
    order by (tradie_id is null), (trade is null) limit 1`, [tradieId || null, trade || null]);
  return r ? shape(r) : defaults();
}

// What this tradie would be paid for this job, for the offer screen. One price: the job's band is already fixed.
function priceForJob(card, job) {
  const p = R.priceFor(job.trade, job.band || R.bandAt(Date.now()).key, card);
  if (!p) return null;
  return { band: p.band, label: p.label, multiplier: p.multiplier, price: p.price, you_get: R.split(p.price, card.platform_pct).amount };
}

// Every band's price for one trade, for the tradie's own rates page.
function priceList(card, trade) {
  return R.C().timeBands.map((b) => {
    const p = R.priceFor(trade, b.key, card);
    return { band: b.key, label: b.label, hours: b.hours, price: p.price, you_get: R.split(p.price, card.platform_pct).amount };
  });
}

function validCard(b) {
  const out = {};
  const raw = b.callout;
  if (raw === undefined || raw === null || raw === "") out.callout = null;
  else {
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 20 || v > 2000) return { error: "callout must be a dollar amount between 20 and 2000" };
    out.callout = R.round2(v);
  }
  // Accept 30, "30%", or 0.3.
  let p = Number(String(b.platform_pct ?? "").replace("%", ""));
  if (p > 1) p = p / 100;
  if (String(b.platform_pct ?? "") === "" || !Number.isFinite(p) || p < 0 || p > 0.6) return { error: "platform_pct must be between 0% and 60%" };
  out.platform_pct = Math.round(p * 10000) / 10000;
  return out;
}

module.exports = { cardFor, priceForJob, priceList, defaults, validCard, shape };
