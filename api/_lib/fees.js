/*
  Fee cards: what each tradie charges for a call-out, and what share WizzRepairs keeps.

  A card has one call-out price per arrival band (config.js callOutTiers):
    fast   there within 30 minutes
    hour   there in 30 minutes to an hour
    hrs3   there in one to three hours
    later  later today (or in a window the customer scheduled)
  and platform_pct, the share of the call-out WizzRepairs keeps (e.g. 0.30). The tradie gets the rest.

  Cards are set by ops in the Ops sheet ("Fee cards" tab) and can be scoped:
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
const KEYS = ["fast", "hour", "hrs3", "later"];

function defaults() {
  const C = R.C();
  const card = { id: null, scope: "default", platform_pct: Number(C.fees.platformShare) };
  for (const t of C.callOutTiers) card[t.key] = Number(t.price);
  return card;
}

const shape = (r) => r && {
  id: r.id, tradie_id: r.tradie_id || null, trade: r.trade || null,
  fast: num(r.fast), hour: num(r.hour),
  // hrs3 arrived with the four-band change; a card written before it falls back to halfway between.
  hrs3: num(r.hrs3) != null ? num(r.hrs3) : R.round2((num(r.hour) + num(r.later)) / 2),
  later: num(r.later), platform_pct: Number(r.platform_pct),
  scope: r.tradie_id ? (r.trade ? "tradie_trade" : "tradie") : (r.trade ? "trade" : "everyone"),
  note: r.note || null,
};

// The card that applies to this tradie for this kind of job.
async function cardFor(tradieId, trade, runner = db) {
  const r = await runner.one(`select * from fee_cards where active
      and (tradie_id = $1 or tradie_id is null) and (trade = $2 or trade is null)
    order by (tradie_id is null), (trade is null) limit 1`, [tradieId || null, trade || null]);
  return r ? shape(r) : defaults();
}

// Every price a tradie could be offered for a job, in dollars, for the offer screen.
function priceList(card) {
  return R.C().callOutTiers.map((t) => {
    const price = Number(card[t.key]);
    return { key: t.key, label: t.label, band: t.band || t.label, from_min: t.fromMin || 0, max_min: t.maxMin,
      price, you_get: R.split(price, card.platform_pct).amount };
  });
}

function validCard(b) {
  const out = {};
  for (const k of KEYS) {
    const v = Number(b[k]);
    if (!Number.isFinite(v) || v < 20 || v > 2000) return { error: `${k} must be a dollar amount between 20 and 2000` };
    out[k] = R.round2(v);
  }
  // Accept 30, "30%", or 0.3.
  let p = Number(String(b.platform_pct ?? "").replace("%", ""));
  if (p > 1) p = p / 100;
  if (!Number.isFinite(p) || p < 0 || p > 0.6) return { error: "platform_pct must be between 0% and 60%" };
  out.platform_pct = Math.round(p * 10000) / 10000;
  return out;
}

module.exports = { cardFor, priceList, defaults, validCard, shape, KEYS };
