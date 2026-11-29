/*
  Example data for the personalised cold-outbound demo (app/demo.html).

  Everything here is invented and the page says so. It is built from the lead's seed (their lead id), so the same
  tradie sees the same week every time they open the link, and two tradies in the same trade see different weeks.

  What scales with the trade: how many jobs a week, the problems customers describe, and the reviews.
  What comes from config.js, so it always matches the real product: the call-out prices and InaSec's share.
  Nothing here is a promise, a licence number, a real customer or a real review.

  Works in the browser (window.TT_demoData) and in node (tests).
*/
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TT_demoData = factory();
})(typeof self !== "undefined" ? self : this, function () {

  // How busy a typical week looks, by trade. Placeholders for Jared to tune.
  var TRADE = {
    plumber:     { perWeek: 11, issues: [["Burst pipe", "Water coming from under the kitchen sink."], ["Blocked toilet", "It won't flush and the water is rising."], ["Blocked drain", "Backing up in the laundry."], ["No hot water", "Cold showers since last night."], ["Leaking tap", "Dripping constantly and I can't turn it off."]] },
    electrician: { perWeek: 9,  issues: [["Power out", "Half the house has no power."], ["Safety switch keeps tripping", "It trips every time we run the oven."], ["Sparking power point", "Saw a spark and there's a burning smell."], ["Burning smell at switchboard", "Smells like hot plastic near the meter box."]] },
    locksmith:   { perWeek: 12, issues: [["Locked out", "Keys are inside and the kids are with me."], ["Key snapped in lock", "Half the key is stuck in the front door."], ["Broken lock after break-in", "Door won't secure and I'm home alone."], ["Rekey needed", "Lost my keys and want the locks changed today."]] },
    glazier:     { perWeek: 6,  issues: [["Smashed window", "Ball through the back window, glass on the floor."], ["Cracked glass door", "Crack running right across the sliding door."], ["Board-up after break-in", "Front window smashed overnight."]] },
    roofer:      { perWeek: 5,  issues: [["Water through the ceiling", "Dripping into the hallway in the storm."], ["Storm damage", "A few roof tiles have blown off."], ["Gutter overflowing", "Water pouring down the inside wall."]] },
    flood:       { perWeek: 4,  issues: [["Flooded laundry", "Washing machine hose let go, water everywhere."], ["Wet carpet after a leak", "Carpet is soaked from a pipe under the floor."], ["Water under the floor", "Can hear it and the boards are lifting."]] }
  };

  // Written for this demo. Specific to each trade, plain Australian English, no real customers.
  var REVIEWS = {
    plumber: [
      "Flexi hose burst under the sink on a Sunday. Here in 25 minutes and sorted in under an hour. Cheers.",
      "Told me the price before he touched anything. No dramas and a tidy job.",
      "Blocked drain at 9pm. He turned up when he said he would and had it clear fast.",
      "Hot water died in the middle of winter. Fixed the same evening. Couldn't ask for more.",
      "Shut the water off, found the leak and left the place cleaner than he found it.",
      "Answered straight away and explained what went wrong without the jargon."
    ],
    electrician: [
      "Safety switch kept tripping and we were in the dark. He found the faulty appliance and had power back within the hour.",
      "The burning smell from the switchboard scared me. He was here fast, made it safe and explained what needed doing.",
      "Power point sparked on a Friday night. Sorted it properly and showed me what had failed.",
      "Clear about the price up front, neat work, and he checked everything before he left.",
      "Arrived when he said he would. Respectful in the house and very professional.",
      "Half the house lost power. He traced the fault quickly and we had lights before dinner."
    ],
    locksmith: [
      "Locked out at 11pm with the kids. Here in 20 minutes and no damage to the door.",
      "Key snapped in the lock. He got it out and cut me a new one on the spot.",
      "After the break-in he secured the door the same night. Calm, quick and kind.",
      "Rekeyed all three locks the same afternoon. Fair price and no fuss.",
      "Showed me his licence before he started. I felt safe letting him in.",
      "Opened the door without a scratch and explained how to stop it happening again."
    ],
    glazier: [
      "Cricket ball through the window. Boarded it up that night and replaced the pane two days later.",
      "Cracked glass door. He made it safe straight away and the new glass fits perfectly.",
      "Board-up after a break-in at 10pm. Quick and professional.",
      "The price was clear from the start and the clean-up was spotless.",
      "Showed up when he said he would and the window looks like new.",
      "Great communication from booking to finish."
    ],
    roofer: [
      "Water was coming through the ceiling in the storm. He tarped the roof that night.",
      "Tiles missing after the wind. Replaced the next morning and checked the rest of the roof.",
      "Gutter overflowing into the house. Cleared and secured it, and sent me photos.",
      "Honest about what was urgent and what could wait. I appreciated that.",
      "Turned up in the rain without a complaint and stopped the leak.",
      "Fast, careful and tidy. Left nothing on the lawn."
    ],
    flood: [
      "Washing machine hose flooded the laundry. Pumps and fans were running within the hour.",
      "Wet carpet after a leak. They extracted the water and explained the drying plan clearly.",
      "Water under the floor. They found it fast and dried it right out. Great team.",
      "Calm and quick at 2am. Took the stress out of an awful night.",
      "Clear price, clear plan, and the house was dry in three days.",
      "Moisture readings at every visit so I knew it was working."
    ]
  };

  var FIRST = ["Priya", "Tom", "Mei", "Jack", "Sarah", "Dimitri", "Aisha", "Liam", "Chloe", "Nick", "Hannah", "Ben", "Fatima", "Ryan", "Zoe", "Marcus", "Olivia", "Sam", "Grace", "Luca"];
  var LAST = "ABCDEFGHJKLMNPRSTW".split("");
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // Small seeded random numbers, so a lead always sees the same week.
  function hash(str) {
    var h = 1779033703 ^ str.length;
    for (var i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    return function () { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^= h >>> 16) >>> 0; };
  }
  function rng(seed) {
    var a = hash(String(seed))();
    return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  var pick = function (r, arr) { return arr[Math.floor(r() * arr.length)]; };
  var between = function (r, lo, hi) { return lo + Math.floor(r() * (hi - lo + 1)); };
  var money2 = function (n) { return Math.round(n * 100) / 100; };

  function initials(name) {
    var w = String(name || "").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/).filter(Boolean);
    return ((w[0] || "I")[0] + (w[1] ? w[1][0] : (w[0] || "N")[1] || "")).toUpperCase();
  }

  // lead: { business, first_name, trade, suburb, seed }   cfg: window.TT_CONFIG   now: a Date
  function build(lead, cfg, now) {
    now = now || new Date();
    var tradeId = TRADE[lead.trade] ? lead.trade : "plumber";
    var T = TRADE[tradeId];
    var cfgTrade = (cfg.trades || []).filter(function (t) { return t.id === tradeId; })[0] || { label: "Tradie" };
    var r = rng(lead.seed || lead.business || "demo");
    var share = Number((cfg.fees || {}).platformShare);
    if (!isFinite(share)) share = 0.3;
    var tiers = (cfg.callOutTiers || []).map(function (t) { return { key: t.key, label: t.label, maxMin: t.maxMin, price: t.price, net: money2(t.price * (1 - share)) }; });
    var weights = [0.3, 0.4, 0.3];

    var zone = (cfg.zoneAreas || []).map(function (a) { return a.name; });
    var around = lead.suburb ? [lead.suburb].concat(zone.filter(function (z) { return z !== lead.suburb; }).slice(0, 6)) : zone.slice(0, 7);
    if (!around.length) around = ["Nearby"];
    var suburb = function () { return r() < 0.4 ? around[0] : pick(r, around); };
    var person = function () { return pick(r, FIRST) + " " + pick(r, LAST) + "."; };
    var tierAt = function () { var x = r(), acc = 0; for (var i = 0; i < tiers.length; i++) { acc += weights[i] || 0.2; if (x <= acc) return tiers[i]; } return tiers[tiers.length - 1]; };
    var code = function () { var s = ""; for (var i = 0; i < 5; i++) s += "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(r() * 32)]; return "IN-" + s; };

    // Completed jobs over the last 7 days, newest first. Today only has jobs that have already "happened".
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var count = Math.max(2, Math.round(T.perWeek * (0.9 + r() * 0.2)));
    var done = [];
    for (var i = 0; i < count; i++) {
      var issue = pick(r, T.issues), tier = tierAt();
      var day = i === 0 && nowMin >= 8 * 60 ? 0 : between(r, i === 0 ? 1 : 0, 6);
      if (day === 0 && nowMin < 8 * 60) day = 1;
      var minute = day === 0 ? between(r, 7 * 60 + 15, Math.max(7 * 60 + 30, nowMin - 45)) : between(r, 7 * 60, 21 * 60);
      var when = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day, Math.floor(minute / 60), minute % 60);
      done.push({
        id: code(), day: day, at: when.getTime(), title: issue[0], suburb: suburb(), customer: person(),
        tier: tier.label, callOut: tier.price, net: tier.net, rating: r() < 0.08 ? 4 : 5, issue: issue[1]
      });
    }
    done.sort(function (a, b) { return b.at - a.at; });

    // Last seven days, oldest to newest, for the earnings bars.
    var week = [], total = 0;
    for (var d = 6; d >= 0; d--) {
      var dayJobs = done.filter(function (j) { return j.day === d; });
      var sum = dayJobs.reduce(function (s, j) { return s + j.net; }, 0);
      total += sum;
      week.push({ label: d === 0 ? "Today" : DAYS[new Date(now.getFullYear(), now.getMonth(), now.getDate() - d).getDay()], jobs: dayJobs.length, total: money2(sum) });
    }
    var today = week[6];

    // Reviews: the comments, one per completed job at most, no repeats.
    var pool = REVIEWS[tradeId].slice(), reviews = [], nReviews = Math.min(done.length, pool.length);
    for (var k = 0; k < nReviews; k++) {
      var line = pool.splice(Math.floor(r() * pool.length), 1)[0];
      reviews.push({ who: done[k].customer, suburb: done[k].suburb, stars: done[k].rating, text: line, when: done[k].day === 0 ? "Today" : done[k].day === 1 ? "Yesterday" : done[k].day + " days ago" });
    }
    var ratingCount = 24 + Math.round(T.perWeek * 3.2) + between(r, 0, 6);
    var offerSecs = [112, 74, 38], offerTitles = [];
    var offers = [];
    for (var o = 0; o < 3; o++) {
      var iss = pick(r, T.issues);
      var tries = 0; while (offerTitles.indexOf(iss[0]) > -1 && tries++ < 6) iss = pick(r, T.issues);
      offerTitles.push(iss[0]);
      offers.push({ id: "o" + o, title: iss[0], note: iss[1], suburb: o === 0 && lead.suburb ? lead.suburb : suburb(), km: Math.round((1.1 + r() * 6.5) * 10) / 10, photos: between(r, 0, 2), customer: pick(r, FIRST), secs: offerSecs[o] });
    }

    return {
      business: lead.business, firstName: lead.first_name || "", initials: initials(lead.business),
      trade: { id: tradeId, label: cfgTrade.label }, suburb: lead.suburb || "",
      tiers: tiers, share: share, payoutDays: (cfg.rules || {}).payoutDays || "1 to 3 business days",
      offerWindowSec: (cfg.rules || {}).offerWindowSec || 120,
      offers: offers, done: done, week: week, weekTotal: money2(total), weekJobs: done.length,
      today: { total: today.total, jobs: today.jobs },
      reviews: reviews, rating: { avg: 4.9, count: ratingCount }
    };
  }

  return { build: build, rng: rng, TRADE: TRADE, REVIEWS: REVIEWS };
});
