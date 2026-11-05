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
const tierFor = (eta, card) => load().TT_tierFor(eta, card);
const tierByKey = (key, card) => load().TT_tierByKey(key, card);
const laterTier = (card) => load().TT_laterTier(card);
const total = (callOut) => load().TT_total(Number(callOut));
const cancelTerms = (job, now) => load().TT_cancelTerms(job, now);
// What WizzRepairs keeps and what the tradie receives from a call-out. `pct` comes from the tradie's fee card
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
  if (process.env.WR_IGNORE_HOURS === "1") return Infinity;
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
  const h = Number(parts.find((p) => p.type === "hour").value), m = Number(parts.find((p) => p.type === "minute").value);
  return C().hours.close * 60 - (h * 60 + m);
}

/*
  When a shift started now should lapse, in the tradie's own timezone.

  Going online runs to onlineUntilHour local (10pm) and then has to be set again, which is what stops a
  tradie who closed the app and forgot from being woken at midnight. The floor matters: someone coming
  on at 9:50pm should get a usable shift, not ten minutes. Overnight is a separate deliberate choice and
  runs to overnightUntilHour, because that is where the after-hours premium is and we need the cover.

  Counted in minutes from the local clock, the same way minutesToClose does it, so it is an hour out
  across a daylight-saving change and exact the rest of the year.
*/
function onlineUntil(now = Date.now(), tz = "Australia/Sydney", overnight = false) {
  const C = load().TT_CONFIG;
  const hour = overnight ? C.rules.overnightUntilHour : C.rules.onlineUntilHour;
  let h = 0, m = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-AU", { timeZone: tz || "Australia/Sydney", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
    h = Number(parts.find((p) => p.type === "hour").value);
    m = Number(parts.find((p) => p.type === "minute").value);
  } catch { return now + C.rules.onlineMinHours * 3600000; }   // an unknown timezone shouldn't cost them a shift
  let mins = hour * 60 - (h * 60 + m);
  if (mins <= 0) mins += 1440;
  return Math.max(now + mins * 60000, now + C.rules.onlineMinHours * 3600000);
}

// Sydney local hour, for service hours.
function sydneyHour(now = Date.now()) {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" }).format(new Date(now)));
}
function isOpen(now = Date.now()) {
  if (process.env.WR_IGNORE_HOURS === "1") return true;
  const h = sydneyHour(now), { open, close } = C().hours;
  return h >= open && h < close;
}

module.exports = { C, load, round2, cents, tierFor, tierByKey, laterTier, total, cancelTerms, split, isOpen, sydneyHour, minutesToClose, sideLive, onlineUntil };
