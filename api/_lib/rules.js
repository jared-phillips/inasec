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
const tierFor = (eta) => load().TT_tierFor(eta);
const total = (callOut) => load().TT_total(Number(callOut));
const cancelTerms = (job, now) => load().TT_cancelTerms(job, now);
const share = (kind) => (kind === "quote" ? (C().fees.quoteShare ?? C().fees.platformShare) : C().fees.platformShare);
// What WizzRepairs keeps and what the tradie receives from a gross amount (call-out or quote).
function split(gross, kind) {
  const fee = round2(Number(gross) * share(kind));
  return { gross: round2(gross), platform_fee: fee, amount: round2(Number(gross) - fee) };
}

// Is this side ("customer" or "tradie") open for real? The flags live in assets/js/config.js.
// WR_FORCE_LIVE=1 opens both: used by the tests, and on a Preview deployment you are testing.
function sideLive(side) { return process.env.WR_FORCE_LIVE === "1" || !!C()[side + "Live"]; }

// Sydney local hour, for service hours.
function sydneyHour(now = Date.now()) {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" }).format(new Date(now)));
}
function isOpen(now = Date.now()) {
  if (process.env.WR_IGNORE_HOURS === "1") return true;
  const h = sydneyHour(now), { open, close } = C().hours;
  return h >= open && h < close;
}

module.exports = { C, load, round2, cents, tierFor, total, cancelTerms, split, isOpen, sydneyHour, sideLive };
