/*
  Badges: accreditation turned into the tradie's own conversion lever.

  Every badge in assets/js/config.js badges[] is earned from a credential we hold or from the tradie's own
  record, and every one of them is shown to the customer on the offer card. That is the whole point: chasing a
  police check stops being our admin job and becomes work the tradie can see themselves losing. The Pro app
  shows what each missing badge is worth (config badges[].pitch) and which single one to get next.

  Nothing here invents a claim. A badge earned from a declared credential says "declared" in the app and
  carries the insurer or the warranty length, never the word verified.
*/
const R = require("./rules");

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

// What a badge needs, and whether this tradie has it. `creds` is api/_lib/credentials.summary().
function state(badge, tradie, creds, stats) {
  const C = R.C();
  if (badge.from === "on_time") {
    const jobs = Number(stats.jobs || 0), pct = Number(stats.on_time === undefined ? 100 : stats.on_time);
    return { earned: jobs >= (badge.after || 0) && pct >= (badge.min || 0), verified: true,
      detail: jobs >= (badge.after || 0) ? pct + "% on time" : null,
      missing: jobs < (badge.after || 0) ? `After ${badge.after} jobs` : `${badge.min}% on time, you're on ${pct}%` };
  }
  if (badge.from === "rating") {
    const n = Number(tradie.rating_count || 0), r = num(tradie.rating);
    return { earned: n >= (badge.after || 0) && r !== null && r >= (badge.min || 0), verified: true,
      detail: r !== null ? r.toFixed(1) + " stars" : null,
      missing: n < (badge.after || 0) ? `After ${badge.after} rated jobs` : `${badge.min} stars and up` };
  }
  const c = (creds || []).find((x) => x.kind === badge.from);
  const rule = (C.credentials || []).find((x) => x.kind === badge.from) || {};
  if (!c) return { earned: false, verified: false, missing: "Not added yet", n_a: true };
  let detail = null;
  if (badge.detail === "cover" && c.detail) detail = c.detail + " cover";
  else if (badge.detail === "months" && c.detail) detail = String(c.detail).replace(/\s*months?$/i, "") + " month warranty";
  // A licence's state is detail for the tradie's own screen, never the whole badge: "NSW" on an offer card
  // tells a customer nothing, while "Licence verified" is the thing they're looking for.
  else if (badge.detail === "state" && c.state) detail = c.state;
  return {
    earned: !!c.current, verified: !!c.verified, declared: !!c.declared && !!c.current, detail,
    expiring: !!c.expiring, days_left: c.days_left,
    missing: c.held && !c.current ? "Out of date — upload the new one" : rule.label || badge.label,
  };
}

/*
  Every badge, earned or not, for the tradie's own screen. `pitch` is what the missing ones are worth; `next`
  is the one we put in front of them, chosen by what a customer actually reacts to rather than what is easiest.
*/
function forTradie(tradie, creds, stats = {}) {
  const C = R.C();
  const order = ["licence", "insured", "police", "warranty", "workers_comp", "arctick", "rated", "on_time"];
  const list = (C.badges || []).map((b) => Object.assign({ key: b.key, label: b.label, pitch: b.pitch || null, customer: !!b.customer }, state(b, tradie, creds, stats)))
    // A badge for a credential that doesn't apply to this tradie (ARCtick with no air-con work, workers comp
    // for a sole trader) is not a gap in their profile, so it isn't shown as one.
    .filter((b) => !(b.n_a && !relevant(b.key, tradie)));
  const earned = list.filter((b) => b.earned);
  const missing = list.filter((b) => !b.earned);
  const next = missing.slice().sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))[0] || null;
  return {
    badges: list, earned: earned.length, total: list.length,
    complete: list.length ? Math.round((earned.length / list.length) * 100) : 100,
    next: next ? { key: next.key, label: next.label, pitch: next.pitch, missing: next.missing } : null,
  };
}

// Is this badge worth asking this tradie for at all?
function relevant(key, tradie) {
  const C = R.C();
  const b = (C.badges || []).find((x) => x.key === key);
  if (!b) return false;
  const rule = (C.credentials || []).find((x) => x.kind === b.from);
  if (!rule) return true;
  if (rule.teamOnly) return !!(tradie.team_size && !/just me/i.test(tradie.team_size));
  if (Array.isArray(rule.covers)) return (tradie.trades || []).some((t) => rule.covers.includes(t));
  return true;
}

/*
  What the customer sees on an offer card: earned badges only, shortest list that still carries the weight.
  Verified badges come first, then declared ones, because that is the order of how much they're worth.
*/
function forCustomer(tradie, creds, stats = {}) {
  return forTradie(tradie, creds, stats).badges
    .filter((b) => b.customer && b.earned)
    .sort((a, b) => Number(b.verified) - Number(a.verified))
    .map((b) => ({ key: b.key, label: b.label, detail: b.detail || null, verified: !!b.verified }));
}

module.exports = { forTradie, forCustomer, relevant };
