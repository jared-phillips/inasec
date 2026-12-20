/*
  InaSec: single source of truth for brand, pricing, rules and integration endpoints.
  Site and both apps read window.TT_CONFIG. Decisions from the journey board (10 Oct 2026) are noted inline.
*/
window.TT_CONFIG = {
  brand: "InaSec",
  domain: "inasec.com.au",
  supportPhone: "+61 451 123 606",   // answered during opening hours
  launchZone: "Eastern Suburbs",     // start in one zone, branch out later
  zonePostcodes: ["2021", "2022", "2024", "2025", "2026", "2027", "2028", "2029", "2031", "2032", "2033", "2034", "2035", "2036"],
  hours: { open: 0, close: 24, label: "24 hours, every day" },   // 24/7 from Dec 2026 (was 7am to 10pm); priced by timeBands
  // Suburbs in the launch zone, for the map on the home page. Centre points are approximate.
  zoneAreas: [
    { pc: "2021", name: "Paddington",      lat: -33.8846, lng: 151.2290 },
    { pc: "2022", name: "Bondi Junction",  lat: -33.8928, lng: 151.2478 },
    { pc: "2024", name: "Bronte, Waverley", lat: -33.9020, lng: 151.2600 },
    { pc: "2025", name: "Woollahra",       lat: -33.8870, lng: 151.2400 },
    { pc: "2026", name: "Bondi",           lat: -33.8910, lng: 151.2740 },
    { pc: "2027", name: "Edgecliff, Darling Point", lat: -33.8720, lng: 151.2370 },
    { pc: "2028", name: "Double Bay",      lat: -33.8780, lng: 151.2440 },
    { pc: "2029", name: "Rose Bay",        lat: -33.8710, lng: 151.2690 },
    { pc: "2031", name: "Randwick, Clovelly", lat: -33.9140, lng: 151.2440 },
    { pc: "2032", name: "Kingsford",       lat: -33.9240, lng: 151.2270 },
    { pc: "2033", name: "Kensington",      lat: -33.9070, lng: 151.2230 },
    { pc: "2034", name: "Coogee",          lat: -33.9200, lng: 151.2550 },
    { pc: "2035", name: "Maroubra",        lat: -33.9480, lng: 151.2420 },
    { pc: "2036", name: "Matraville, Malabar", lat: -33.9620, lng: 151.2330 }
  ],

  // Call-out pricing (adopted from the Base44 build, Dec 2026): one call-out per trade (trades[].callout),
  // multiplied by the time-of-day band the job is requested in (or, for "Pick a time", the band its window starts in).
  // The band is fixed on the job when it's requested, so every offer on one job is priced the same way.
  // A tradie's fee card can replace the trade's base call-out (fee_cards.callout); the band multiplier still applies.
  timeBands: [
    { key: "standard",  label: "Standard",  hours: "8am to 6pm",  from: 8,  to: 18, multiplier: 1 },
    { key: "evening",   label: "Evening",   hours: "6pm to 10pm", from: 18, to: 22, multiplier: 1.5 },
    { key: "overnight", label: "Overnight", hours: "10pm to 8am", from: 22, to: 8,  multiplier: 2 }
  ],
  // Territories (adopted from Base44, Dec 2026). A tradie holds a postcode for a trade, as primary or backup, for a
  // monthly fee. exclusive: only active holders get that postcode's jobs (still broadcast together, 2-minute window).
  territories: { exclusive: true, feePerMonth: 199, maxPerPostcode: 3 },   // 1 primary + up to 2 backups
  // Promo codes and referrals (adopted from Base44, Dec 2026).
  promo: { defaultDays: 30, maxDays: 90 },
  referrals: { perReward: 3, rewardDays: 30 },   // every 3 referred tradies who get APPROVED = 30 more free days

  fees: {
    booking: 6.99,           // paid by the customer, kept by InaSec
    platformShare: 0.30,     // DEFAULT card: InaSec keeps this share of the call-out. Negotiated per tradie on their fee card.
    tradieSaas: 99,          // per month, from month 7
    tradieFreeMonths: 6,
    cardPct: 0.0175, cardFixed: 0.30   // Stripe AU domestic card estimate
  },
  rules: {
    maxOffers: 3,            // customer sees up to 3 offers
    offerWindowSec: 120,     // tradie has 2 minutes to respond
    noTradieMin: 20,         // no offers in 20 min: tell the customer, release the hold
    lateGraceMin: 10,        // tradie more than 10 min late on their own ETA forfeits the call-out payout (agreed 22 Nov 2026)
    confirmDays: 20,         // customer must confirm the job within 20 business days
    payoutDays: "1 to 3 business days",
    autoReleaseHours: 48,    // payout released this long after "Job complete" if the customer hasn't confirmed or reported a problem (TBC)
    chooseWindowMin: 30,     // customer has this long to choose an offer before the request closes (free)
    scheduleDays: 7,         // "Pick a time": how far ahead a customer can book
    windowHours: 2           // ...and how wide the arrival window they pick is
  },

  // Live location, while a tradie is driving to a job and not a minute longer.
  tracking: {
    pingSeconds: 20,         // send a fix at most this often, so one job is a few hundred rows of traffic, not thousands
    minMoveMetres: 60,       // ...and don't send one at all until they've actually moved this far
    staleSeconds: 150,       // after this with no fix the customer's map stops pretending and shows the time instead
    closeByMetres: 500,      // inside this the job moves itself to "close by" (a status, so it costs nothing to get wrong)
    arrivedMetres: 120,      // inside this we OFFER the arrive button. Arriving takes the customer's card, so a person presses it
    maxAccuracyMetres: 2000, // a fix vaguer than this is a wifi guess, not a location: ignore it
    roadFactor: 1.35,        // straight line -> road distance, Sydney streets
    urbanKph: 32,            // assumed average speed for the estimate
    // Free basemap: no API key, no request cap, commercial use allowed, OpenStreetMap data.
    // Attribution is required and MapLibre renders it from the style automatically — don't hide it.
    tiles: "https://tiles.openfreemap.org/styles/positron"
  },

  // Severe weather alerts to tradies (api/_lib/weather.js). Bureau of Meteorology NSW warnings feed, free and keyless.
  // A warning naming one of these hazards AND one of these areas is pushed (and texted) to every approved tradie, once.
  weatherAlerts: {
    feedUrl: "http://www.bom.gov.au/fwo/IDZ00054.warnings_nsw.xml",
    everyMin: 15,
    sms: true,
    hazards: ["severe thunderstorm", "flood", "heavy rain", "heavy rainfall", "damaging wind", "severe weather"],
    areas: ["sydney", "metropolitan"]
  },

  // Customer <-> tradie contact. Nobody's number is ever shown to the other side.
  // Messages: in the app, and texted from our relay number (SMS_RELAY_NUMBER) so replies by text come back through us.
  // Calls: bridged by the voice provider from the same number (VOICE_* env vars). Off until those are set.
  contact: { maxMessage: 600, noAccessMaxMetres: 200, noAccessMinAttempts: 1, evidenceDays: 90 },

  // Cancellation (recommended policy, 13 Oct 2026; confirm with your lawyer before launch).
  // Free: before booking, within freeMin of booking, before the tradie sets off, or if the tradie is
  // more than rules.lateGraceMin late. After the tradie sets off: a flat fee, booking fee included,
  // most of it paid to the tradie for their travel time. Once they arrive the call-out is payable.
  // No access: if the tradie arrives, waits noAccessWaitMin and can't reach you, the call-out is payable.
  // Privacy. Photo ID is deleted when it's checked, and never kept longer than idMaxDays.
  privacy: { idMaxDays: 30, contact: "hello@inasec.com.au" },

  cancellation: {
    freeMin: 5,
    fee: 49,
    tradieGets: 35,
    noAccessWaitMin: 15
  },

  // Onboarding call booking. Paste your sales rep's Calendly event link (e.g. https://calendly.com/name/inasec-onboarding).
  // In Calendly, add two invitee questions in this order: "Business name" (a1) and "Mobile" (a2) so they prefill.
  calendly: { url: "" },
  // Google Calendar appointment schedule (replaces Calendly; free on Google Workspace Business Starter).
  // Calendar > Create > Appointment schedule > title containing "Onboarding" > Share > copy the booking page link.
  // When set, the apply page shows this instead of Calendly.
  bookingPageUrl: "https://calendar.google.com/calendar/appointments/schedules/AcZssZ0kPWCWBSUEZ8KR7seahuhu8ivzNqEV441GhAeBIqKae8fai3ZPFUCfiJXhmz6gWQcJ7xdPsd8B?gv=true",

  // Make.com custom-webhook URLs. Empty = demo mode (payload logged to console only).
  endpoints: {
    jobRequest: "",      // customer sends a request       -> Make: TT | Job Intake + Broadcast
    offer: "",           // tradie sends an offer with ETA -> Make: TT | Offer Received
    jobStatus: "",       // any status change              -> Make: TT | Job Status Alerts
    jobConfirm: "",      // customer confirms job done     -> Make: TT | Release Payout
    tradieApply: "",     // tradie application            -> Make: TT | Tradie Onboarding
    waitlist: "",        // address outside the zone       -> Make: TT | Waitlist
    onboardingBooked: "",// tradie booked the onboarding call (backup to Calendly's own Make trigger)
    verifyTradie: "/api/verify-tradie",  // Vercel function: ABN + NSW licence lookup
    uploadUrl: "/api/upload-url"     // Vercel: one-time signed URL into private document storage (never the Ops sheet)
  },

  // Production back end (Vercel functions + Neon Postgres). The tradie app uses it when tradieLive is true, the customer app when customerLive is true.
  // Keys (Stripe publishable, Google sign-in, push) come from GET {apiBase}/public-config, not this file.
  apiBase: "/api/v1",

  // Google Apps Script web app (the InaSec Ops sheet). Paste the /exec URL here after deploying
  // ops/apps-script/Code.gs. When set and customerLive is true, every event below goes to this one URL
  // (the script routes on the "event" field) and the Make webhooks are no longer used.
  appsScriptUrl: "https://script.google.com/macros/s/AKfycbyGem6IqSmQEsmWsIDEdpOB-uyXNZGWND76hwSX6za2PVj7zjTbEvHEjieAaSkkHSk/exec",

  // Live Make webhooks (created 10 Oct 2026, Make team 1893600, folder "Tradetap"). Superseded by appsScriptUrl.
  // Which sides are open for real. Both false = demo mode everywhere: nothing is saved, nobody is charged, and a banner says so.
  //   tradieLive:   tradies can sign up, upload documents, get approved and set up payouts for real (app/pro.html).
  //   customerLive: customers can request and pay for jobs for real (app/index.html). Open this only once tradies are online
  //                 in the zone. The server also refuses to create or book jobs while it is false, so the API can't be used
  //                 to get round the demo.
  tradieLive: true,
  customerLive: false,
  liveEndpoints: {
    tradieApply:      "https://hook.eu1.make.com/kv0d5qk37hfkfenl7yy6fot3notnoi6a",
    onboardingBooked: "https://hook.eu1.make.com/mk89cwf3txv5k20isb9fcpdyxwe7fd2b",
    jobRequest:       "https://hook.eu1.make.com/yra23dtebxsv5g8rg8ev6ftj8mf4u5xb",
    offer:            "https://hook.eu1.make.com/03srh2tjscmnlep7ages38xhvytaijz9",
    jobStatus:        "https://hook.eu1.make.com/yklamp9v3tdvwmmxk0v6x6bho94vtibm",
    jobConfirm:       "https://hook.eu1.make.com/gkrpawz2rgyfp75fazzxupuss3m8hvgw",
    waitlist:         "https://hook.eu1.make.com/rku5qkknqw27lry3ke77jpwcqxu9sv1t",
    tradieOnline:     "https://hook.eu1.make.com/fj5q8yqvh0dvvxja4dsg1v56d526ue79"
  },

  // MVP trades (journey board): plumbing, electrical, locksmith, glazier, roofer, flood and water extraction
  trades: [
    { id: "plumber",     who: "a plumber",        label: "Plumber", callout: 180,       issues: ["Burst or leaking pipe", "Blocked toilet", "Blocked drain", "No hot water", "Leaking tap"] },
    { id: "electrician", who: "an electrician",   label: "Electrician", callout: 200,   issues: ["Power out in part of the house", "Safety switch keeps tripping", "Sparking power point or switch", "Burning smell from switchboard"] },
    { id: "locksmith",   who: "a locksmith",      label: "Locksmith", callout: 190,     issues: ["Locked out", "Key snapped in lock", "Broken lock after break-in", "Lost keys, need a rekey"] },
    { id: "glazier",     who: "a glazier",        label: "Glazier", callout: 220,       issues: ["Smashed window", "Cracked glass door", "Board-up after break-in"] },
    { id: "roofer",      who: "a roofer",         label: "Roofer", callout: 230,        issues: ["Water coming through the ceiling", "Storm damage, missing tiles", "Gutter overflowing into the house"] },
    { id: "flood",       who: "a water extraction team", label: "Flood and water", callout: 250, issues: ["Flooded room", "Wet carpet after a leak", "Water under the floor", "Sewage backup"] }
  ]
};

if (window.TT_CONFIG.customerLive) {
  var _tt = window.TT_CONFIG;
  if (_tt.appsScriptUrl) {
    ["jobRequest", "offer", "jobStatus", "jobConfirm", "tradieApply", "waitlist", "onboardingBooked", "tradieOnline"]
      .forEach(function (k) { _tt.endpoints[k] = _tt.appsScriptUrl; });
  } else Object.assign(_tt.endpoints, _tt.liveEndpoints);
}

// POST an event. text/plain avoids a CORS preflight, which Google Apps Script can't answer.
// Apps Script always replies 200, so a JSON {ok:false} is treated as a failure.
window.TT_send = function (url, payload) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload) })
    .then(function (r) {
      if (!r.ok) throw new Error("the server returned " + r.status);
      return r.json().catch(function () { return { ok: true }; });
    })
    .then(function (j) { if (j && j.ok === false) throw new Error(j.why || j.error || "it was rejected"); return j; });
};

// Sydney local hour for a moment (ms). Pricing bands are always read in Sydney time.
window.TT_sydneyHour = function (ms) {
  var d = new Date(ms == null ? Date.now() : ms);
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23" }).format(d)) % 24;
};
// The time-of-day band a moment falls in: { key, label, hours, multiplier }.
window.TT_bandAt = function (ms) {
  var h = window.TT_sydneyHour(ms), bands = window.TT_CONFIG.timeBands;
  for (var i = 0; i < bands.length; i++) {
    var b = bands[i];
    if (b.from < b.to ? (h >= b.from && h < b.to) : (h >= b.from || h < b.to)) return b;
  }
  return bands[0];
};
// Call-out for a trade in a band, from a fee card ({ callout } in dollars; null/absent = the trade's base call-out).
// Returns { band, label, base, multiplier, price } or null for an unknown trade.
window.TT_priceFor = function (tradeId, bandKey, card) {
  var C = window.TT_CONFIG, t = null, b = null, i;
  for (i = 0; i < C.trades.length; i++) if (C.trades[i].id === tradeId) t = C.trades[i];
  for (i = 0; i < C.timeBands.length; i++) if (C.timeBands[i].key === bandKey) b = C.timeBands[i];
  if (!t) return null;
  b = b || C.timeBands[0];
  var base = card && card.callout != null && card.callout !== "" ? Number(card.callout) : Number(t.callout);
  return { band: b.key, label: b.label, base: base, multiplier: b.multiplier, price: Math.round(base * b.multiplier) };
};
// Price for a trade at a moment (ms), default card. What a customer sees before offers arrive.
window.TT_quote = function (tradeId, ms, card) { return window.TT_priceFor(tradeId, window.TT_bandAt(ms).key, card); };

// All-in price the customer pays for a call-out. Show this figure first, everywhere a price appears.
window.TT_total = function (callOut) { return Math.round((callOut + window.TT_CONFIG.fees.booking) * 100) / 100; };

// What it costs to cancel right now. Returns { fee: number|null, why: string }. fee null = can't cancel in app.
window.TT_cancelTerms = function (job, now) {
  var C = window.TT_CONFIG, c = C.cancellation, st = job.status;
  now = now || Date.now();
  if (st === "requested" || st === "offers" || st === "no_offers") return { fee: 0, why: "You haven't booked anyone yet." };
  if (st === "arrived" || st === "completed" || st === "confirmed") return { fee: null, why: "Your tradie is already there, so the call-out is payable." };
  if (job.arrive_by && now > job.arrive_by + C.rules.lateGraceMin * 60000) return { fee: 0, why: "Your tradie is running more than " + C.rules.lateGraceMin + " minutes late." };
  if (job.booked_at && now - job.booked_at <= c.freeMin * 60000) return { fee: 0, why: "You booked less than " + c.freeMin + " minutes ago." };
  if (st === "booked") return { fee: 0, why: "Your tradie hasn't set off yet." };
  return { fee: c.fee, why: "Your tradie is already on the way." };
};

// Preview banner: while live is false, bookings are simulated, so tell visitors before they rely on it.
(function () {
  if (window.TT_CONFIG.customerLive || typeof document === "undefined") return;
  if (/\/app\/pro\.html$/.test(location.pathname)) return; // the real tradie app: this banner is for customers
  function show() {
    if (document.getElementById("tt-preview-banner")) return;
    var b = document.createElement("div");
    b.id = "tt-preview-banner";
    b.setAttribute("role", "status");
    b.style.cssText = "background:#fff4d6;color:#1a1d21;border-bottom:1px solid #e8d48a;padding:10px 16px;font:14px/1.4 system-ui,-apple-system,sans-serif;text-align:center";
    b.innerHTML = "<strong>Preview:</strong> " + window.TT_CONFIG.brand + " isn't taking real bookings yet, so no tradie will be sent. In an emergency, call a local tradie directly, or 000 if anyone is in danger.";
    document.body.insertBefore(b, document.body.firstChild);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show); else show();
})();
