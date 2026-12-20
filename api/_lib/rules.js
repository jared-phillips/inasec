/*
  Business rules on the server come from the same file the apps use: assets/js/config.js.
  One source of truth for prices, tiers, cancellation and timing. Changing a price = edit config.js and deploy.
  (vercel.json includes the file in every function bundle.)
*/
const fs = require("fs"), path = require("path"), vm = require("vm");
let W = null;

function load() {
  if (W) return W;
  const candidates = [path.join(__dirname, "../../assets/js/config.js"), path.join(process.cwd(), "assets/js/config.js")];
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) throw new Error("assets/js/config.js not found");
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, "utf8"), ctx);
  W = ctx.window;
  return W;
}

const C = () => load().TT_CONFIG;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const cents = (n) => Math.round(Number(n) * 100);
// Pricing: a call-out per trade x time-of-day band (config.js). The band is fixed on the job when it's requested.
// WR_BAND pins the band (tests only, so prices don't depend on the time of day the suite runs).
const bandAt = (ms) => (process.env.WR_BAND ? C().timeBands.find((b) => b.key === process.env.WR_BAND) : null) || load().TT_bandAt(ms);
const priceFor = (trade, band, card) => load().TT_priceFor(trade, band, card);
const quote = (trade, ms, card) => priceFor(trade, bandAt(ms).key, card);
const total = (callOut) => load().TT_total(Number(callOut));
const cancelTerms = (job, now) => load().TT_cancelTerms(job, now);
// What InaSec keeps and what the tradie receives from a call-out. `pct` comes from the tradie's fee card
// (copied onto the offer and the job when it was made); anything else falls back to the default share.
function split(gross, pct) {
  const n = pct === null || pct === undefined || pct === "" ? NaN : Number(pct);   // numeric columns arrive as strings
  const share = Number.isFinite(n) ? n : Number(C().fees.platformShare);
  const fee = round2(Number(gross) * share);
  return { gross: round2(gross), platform_fee: fee, amount: round2(Number(gross) - fee) };
}

// Is this side ("customer" or "tradie") open for real? The flags live in assets/js/config.js.
// WR_FORCE_LIVE=1 opens both: used by the tests, and on a Preview deployment you are testing.
function sideLive(side) { return process.env.WR_FORCE_LIVE === "1" || !!C()[side + "Live"]; }

// Minutes from now until closing time today (Sydney). Infinity when hours are being ignored (tests, previews).
function minutesToClose(now = Date.now()) {
  if (process.env.WR_IGNORE_HOURS === "1" || allDay()) return Infinity;
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
  const h = Number(parts.find((p) => p.type === "hour").value), m = Number(parts.find((p) => p.type === "minute").value);
  return C().hours.close * 60 - (h * 60 + m);
}

// Sydney local hour, for service hours.
function sydneyHour(now = Date.now()) {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" }).format(new Date(now)));
}
// Open around the clock when hours are 0 to 24.
function allDay() { const { open, close } = C().hours; return open <= 0 && close >= 24; }
function isOpen(now = Date.now()) {
  if (process.env.WR_IGNORE_HOURS === "1" || allDay()) return true;
  const h = sydneyHour(now), { open, close } = C().hours;
  return h >= open && h < close;
}

module.exports = { C, load, round2, cents, bandAt, priceFor, quote, allDay, total, cancelTerms, split, isOpen, sydneyHour, minutesToClose, sideLive };
