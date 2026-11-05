/*
  WizzRepairs: single source of truth for brand, pricing, rules and integration endpoints.
  Site and both apps read window.TT_CONFIG. Decisions from the journey board (10 Oct 2026) are noted inline.
*/
window.TT_CONFIG = {
  brand: "WizzRepairs",
  domain: "wizzrepairs.com",
  supportPhone: "1300 000 000",      // placeholder
  launchZone: "Eastern Suburbs",     // start in one zone, branch out later
  zonePostcodes: ["2021", "2022", "2024", "2025", "2026", "2027", "2028", "2029", "2031", "2032", "2033", "2034", "2035", "2036"],
  hours: { open: 7, close: 22, label: "7am to 10pm, every day" },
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

  // Call-out is tiered by how soon the tradie can be there. Faster costs more because they drop other work.
  // The tradie picks an arrival BAND when they send an offer (not a minute figure). The band sets the price AND
  // the promise: they are held to the END of the band, and rules.lateGraceMin is measured from there. The last
  // band means any time later today, so its end is closing time.
  // These are the DEFAULT fee card. Each tradie (and each repair type) can have its own card, set by ops in the
  // Ops sheet's "Fee cards" tab (table fee_cards). The server always prices an offer from the tradie's card.
  callOutTiers: [
    { key: "fast",  fromMin: 0,   maxMin: 30,  price: 190, label: "Under 30 min",   band: "Under 30 min" },
    { key: "hour",  fromMin: 30,  maxMin: 60,  price: 150, label: "30 min to 1 hr", band: "30 min - 1 hr" },
    { key: "hrs3",  fromMin: 60,  maxMin: 180, price: 135, label: "1 to 3 hours",   band: "1 - 3 hrs" },
    { key: "later", fromMin: 180, maxMin: 600, price: 120, label: "Later today",    band: "3+ hrs, today" }
  ],
  fees: {
    booking: 6.99,           // paid by the customer, kept by WizzRepairs
    platformShare: 0.30,     // DEFAULT card: WizzRepairs keeps this share of the call-out. Negotiated per tradie on their fee card.
    tradieSaas: 99,          // per month, from month 13
    tradieFreeMonths: 12,
    cardPct: 0.0175, cardFixed: 0.30   // Stripe AU domestic card estimate
  },
  rules: {
    maxOffers: 3,            // customer sees up to 3 offers
    offerWindowSec: 120,     // tradie has 2 minutes to respond
    noTradieMin: 20,         // no offers in 20 min: tell the customer, release the hold
    lateGraceMin: 20,        // tradie more than 20 min late on their own ETA forfeits the call-out payout
    confirmDays: 20,         // customer must confirm the job within 20 business days
    payoutDays: "1 to 3 business days",
    autoReleaseHours: 48,    // payout released this long after "Job complete" if the customer hasn't confirmed or reported a problem (TBC)
    chooseWindowMin: 30,     // customer has this long to choose an offer before the request closes (free)
    scheduleDays: 7,         // "Pick a time": how far ahead a customer can book
    windowHours: 2,          // ...and how wide the arrival window they pick is

    /*
      Dispatch. An offer goes to the best-matched tradie first and widens from there, because a text you
      win one time in ten is spam and a text you win one time in two is a job. The exception is the
      30-minute band, where a one-at-a-time hunt costs the customer more than a few wasted notifications.
    */
    waveSizes: [1, 3, 99],   // tradies reached on wave 1, 2, 3...
    fastWaveSizes: [4, 99],  // ...and on the fast band, which can't afford to go one at a time
    waveSeconds: 60,         // a wave gets this long to answer before the next one opens

    /*
      The channel ladder, per tradie and not per offer: pushing and texting at the same moment is what
      makes dispatch feel like a bombardment. Push is free and silent when it fails, so it always goes
      first. A text is the alarm. A call only ever goes to a tradie who asked to be rung.
    */
    smsAfterSec: 60,         // no response to the push by now: text them
    voiceAfterSec: 120,      // still nothing, fast band, and they opted in: ring them

    // How much we are willing to interrupt one person.
    maxOffersPerHour: 6,
    snoozeMin: 30,
    missesBeforeOffline: 3,  // ignored offers in a row before we take them offline and say so

    /*
      Going online lapses on its own. The server is the only thing that holds the state, so a closed tab
      or a flat battery can't turn it off -- which means something has to, or a tradie who forgot gets
      woken at midnight. It runs to onlineUntilHour local time, with a floor so a late start is still
      worth having, and overnight is a separate deliberate choice because that is where the premium is.
    */
    onlineUntilHour: 22,
    onlineMinHours: 3,
    overnightUntilHour: 7
  },

  // Live location, while a tradie is driving to a job and not a minute longer.
  tracking: {
    pingSeconds: 20,         // send a fix at most this often, so one job is a few hundred rows of traffic, not thousands
    // Adaptive: the server answers every fix with how long to wait before the next one, from how far out they are.
    // Ten km away nobody is watching the van move; at the end of the street they are. This is the main cost lever:
    // every fix is one function call and one row write, so slowing the boring part of the drive is free accuracy.
    pingFarSeconds: 45,      // further out than farMetres
    farMetres: 4000,
    pingNearSeconds: 12,     // inside closeByMetres, where the customer is actually watching
    minMoveMetres: 60,       // ...and don't send one at all until they've actually moved this far
    staleSeconds: 150,       // after this with no fix the customer's map stops pretending and shows the time instead
    closeByMetres: 500,      // inside this the job moves itself to "close by" (a status, so it costs nothing to get wrong)
    arrivedMetres: 120,      // inside this we OFFER the arrive button. Arriving takes the customer's card, so a person presses it
    maxAccuracyMetres: 2000, // a fix vaguer than this is a wifi guess, not a location: ignore it
    // A web app stops sending the moment it's backgrounded, so gaps are normal, not exceptional. After this long
    // with no fix during a drive we nudge the tradie to bring the app back up, at most gapNudges times per job.
    gapMinutes: 3,
    gapNudges: 2,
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
  privacy: { idMaxDays: 30, contact: "hello@wizzrepairs.com" },

  cancellation: {
    freeMin: 5,
    fee: 49,
    tradieGets: 35,
    noAccessWaitMin: 15
  },

  // Couldn't get in. The customer paid a call-out and got nothing fixed, which is the worst note to end on, so
  // the return visit comes with a credit. It is taken out of WizzRepairs' share and never the tradie's, and the
  // server caps it at our share of that booking, so a discounted job can never pay the tradie more than we
  // collect. Set credit to 0 to switch the whole thing off.
  reattempt: { credit: 40, days: 7 },

  // Demand clearly ahead of supply. Says so on the request screen instead of letting someone find out by
  // waiting 20 minutes. Measured on jobs waiting for offers per tradie who is online and able to take work.
  surge: { jobsPerTradie: 1.5, minJobs: 3 },

  // Onboarding call booking. Paste your sales rep's Calendly event link (e.g. https://calendly.com/name/wizzrepairs-onboarding).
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

  // Google Apps Script web app (the WizzRepairs Ops sheet). Paste the /exec URL here after deploying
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
    { id: "plumber",     who: "a plumber",        label: "Plumber",       issues: ["Burst or leaking pipe", "Blocked toilet", "Blocked drain", "No hot water", "Leaking tap"] },
    { id: "electrician", who: "an electrician",   label: "Electrician",   issues: ["Power out in part of the house", "Safety switch keeps tripping", "Sparking power point or switch", "Burning smell from switchboard"] },
    { id: "locksmith",   who: "a locksmith",      label: "Locksmith",     issues: ["Locked out", "Key snapped in lock", "Broken lock after break-in", "Lost keys, need a rekey"] },
    { id: "glazier",     who: "a glazier",        label: "Glazier",       issues: ["Smashed window", "Cracked glass door", "Board-up after break-in"] },
    { id: "roofer",      who: "a roofer",         label: "Roofer",        issues: ["Water coming through the ceiling", "Storm damage, missing tiles", "Gutter overflowing into the house"] },
    { id: "flood",       who: "a water extraction team", label: "Flood and water", issues: ["Flooded room", "Wet carpet after a leak", "Water under the floor", "Sewage backup"] }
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

// One arrival band by its key, priced from a fee card. The tradie app sends a key, never a minute figure.
// Returns { key, fromMin, maxMin, price, label, band } or null for a key we don't have.
window.TT_tierByKey = function (key, card) {
  var t = window.TT_CONFIG.callOutTiers;
  for (var i = 0; i < t.length; i++) if (t[i].key === key) {
    var price = card && card[t[i].key] != null ? Number(card[t[i].key]) : t[i].price;
    return { key: t[i].key, fromMin: t[i].fromMin || 0, maxMin: t[i].maxMin, price: price, label: t[i].label, band: t[i].band };
  }
  return null;
};

// Which call-out tier an arrival time falls in, priced from a fee card ({ fast, hour, hrs3, later } in dollars).
// Kept for scheduled windows and for anything still sending a minute figure.
// No card = the default prices above. Returns { key, maxMin, price, label } or null (too far: offer not allowed).
window.TT_tierFor = function (etaMin, card) {
  var t = window.TT_CONFIG.callOutTiers;
  for (var i = 0; i < t.length; i++) if (etaMin <= t[i].maxMin) {
    var price = card && card[t[i].key] != null ? Number(card[t[i].key]) : t[i].price;
    return { key: t[i].key, fromMin: t[i].fromMin || 0, maxMin: t[i].maxMin, price: price, label: t[i].label, band: t[i].band };
  }
  return null;
};
// The tier for a booking the customer scheduled ("Pick a time"): always the later-today rate.
window.TT_laterTier = function (card) { var t = window.TT_CONFIG.callOutTiers; return window.TT_tierFor(t[t.length - 1].maxMin, card); };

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
