/* WizzRepairs data adapter.
   The UI only talks to TT_api. Today it runs a local simulation ("demo" mode).
   MVP backend is the Ops Google Sheet + Apps Script (no live tracking): replace bodies marked LIVE with
   POSTs to appsScriptUrl and GET ?job_id=&token= reads. The UI does not change. See ops/README.md. */
(function () {
  var C = window.TT_CONFIG;

  // Example tradies for the prototype
  var POOL = [
    { id: "t1", name: "Sam",  full: "Sam Reyes",  initials: "SR", licence: "312447C", rating: 4.9, jobs: 212, google: 4.7, googleCount: 88,  vehicle: "White HiAce", plate: "CXY 82K", eta: 18 },
    { id: "t2", name: "Ben",  full: "Ben Taylor", initials: "BT", licence: "298105C", rating: 4.6, jobs: 64,  google: 4.9, googleCount: 141, vehicle: "Grey Ranger", plate: "BTP 11L", eta: 42 },
    { id: "t3", name: "Mia",  full: "Mia Chen",   initials: "MC", licence: "305672C", rating: 4.8, jobs: 129, google: 4.5, googleCount: 37,  vehicle: "Blue Transit", plate: "MCH 07N", eta: 75 }
  ];
  var STAGES = [["on_way", 3000], ["close_by", 12000], ["arrived", 18000], ["completed", 26000]];

  var jobs = {}, listeners = {}, timers = {}, speed = 1;
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  function emit(id) { (listeners[id] || []).forEach(function (fn) { fn(clone(jobs[id])); }); }
  function later(id, ms, fn) { (timers[id] = timers[id] || []).push(setTimeout(fn, ms / speed)); }
  function clear(id) { (timers[id] || []).forEach(clearTimeout); timers[id] = []; }
  function post(key, payload) {
    var url = (C.endpoints || {})[key];
    payload = Object.assign({ event: key, sent_at: new Date().toISOString() }, payload);
    if (!url) { console.info("[WizzRepairs demo] " + key, payload); return Promise.resolve(); }
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  }
  function set(id, status, extra) {
    var j = jobs[id]; j.status = status; Object.assign(j, extra || {});
    j.events.push({ status: status, at: Date.now() });
    var payload = { job_id: id, status: status };
    if (status === "booked" && j.tradie) Object.assign(payload, { tradie_record_id: j.tradie.id, offer_id: j.tradie.offer_id, call_out: j.call_out, arrive_by: new Date(j.arrive_by).toISOString() });
    if (status === "cancelled") Object.assign(payload, { cancel_fee: j.cancel_fee || 0, cancel_reason: j.cancel_reason || "" });
    post("jobStatus", payload);
    // Start (or stop) the simulated van. Guarded so landing on on_way and then close_by can't start two loops.
    if (["on_way", "close_by"].indexOf(status) > -1) { if (!j.driving) { j.driving = true; driveDemo(id); } }
    else { j.driving = false; j.tracking = null; }
    emit(id);
  }
  function rank(offers) {
    // Stack rank: arrival time first, then Google rating, then WizzRepairs rating
    return offers.slice().sort(function (a, b) { return a.eta_min - b.eta_min || b.google - a.google || b.rating - a.rating; });
  }
  // Each example tradie has their own fee card, like the real thing (Ops sheet > Fee cards).
  var CARDS = { t1: { fast: 190, hour: 150, later: 120 }, t2: { fast: 185, hour: 145, later: 115 }, t3: { fast: 199, hour: 155, later: 125 } };
  function makeOffer(t, job) {
    var w = job && job.window, tier = w ? window.TT_laterTier(CARDS[t.id]) : window.TT_tierFor(t.eta, CARDS[t.id]);
    return Object.assign({ offer_id: "o_" + t.id, eta_min: w ? Math.round((w.end - Date.now()) / 60000) : t.eta, call_out: tier.price, tier: w ? "In your window" : tier.label, received_at: Date.now() }, t, w ? { eta: Math.round((w.end - Date.now()) / 60000) } : {});
  }
  var chats = {};
  /*
    A van driving towards the job, for the demo only. The live app gets these positions from the tradie's phone
    (api/_lib/tradie.js track). Here they're interpolated along a straight line so the tracking screen can be
    shown to someone without two phones and a real plumber.
  */
  var DEMO_AT = { lat: -33.9205, lng: 151.2577 };      // 12 Arden St, Coogee: the demo address
  var DEMO_FROM = { lat: -33.9075, lng: 151.2330 };    // a few km away, so there's something to watch
  function driveDemo(id) {
    var j = jobs[id];
    if (!j || !j.driving || ["on_way", "close_by"].indexOf(j.status) === -1) { if (j) { j.driving = false; j.tracking = null; } return; }
    var leg = STAGES[2][1] - STAGES[0][1];             // on_way until arrived
    var gone = Math.min(1, Math.max(0, ((Date.now() - (j.events.find(function (e) { return e.status === "on_way"; }) || {}).at) * speed) / leg));
    var p = { lat: DEMO_FROM.lat + (DEMO_AT.lat - DEMO_FROM.lat) * gone, lng: DEMO_FROM.lng + (DEMO_AT.lng - DEMO_FROM.lng) * gone };
    var away = Math.round(Math.sqrt(Math.pow((DEMO_AT.lat - p.lat) * 111320, 2) + Math.pow((DEMO_AT.lng - p.lng) * 92000, 2)));
    j.at = DEMO_AT;
    j.tracking = { lat: p.lat, lng: p.lng, heading: 152, away_m: away, eta_min: Math.max(1, Math.round(away / 530)), at: Date.now(), age_sec: 0, stale: false };
    emit(id);
    later(id, 1000, function () { driveDemo(id); });
  }

  function runStages(id, from) {
    var start = from ? STAGES.findIndex(function (s) { return s[0] === from; }) : 0;
    var base = start > 0 ? STAGES[start][1] - 1500 : 0;
    STAGES.slice(start).forEach(function (s) { later(id, s[1] - base, function () { set(id, s[0]); }); });
  }

  window.TT_api = {
    mode: "demo",
    setSpeed: function (x) { speed = x; },

    /* LIVE: POST endpoints.jobRequest. Apps Script writes the Jobs row and alerts ops with the online tradies. */
    createJob: function (req) {
      var id = "TT-" + Math.random().toString(36).slice(2, 7).toUpperCase();
      jobs[id] = Object.assign({ id: id, status: "requested", events: [{ status: "requested", at: Date.now() }], offers: [], created_at: Date.now() }, req);
      if (req.when === "schedule" && req.window_start) jobs[id].window = { start: req.window_start, end: req.window_start + (C.rules.windowHours || 2) * 3600000 };
      post("jobRequest", { job: jobs[id] });
      later(id, 1500, function () { set(id, "offers"); });
      POOL.forEach(function (t, i) {
        later(id, 3500 + i * 3000, function () {
          if (jobs[id].status !== "offers") return;
          jobs[id].offers = rank(jobs[id].offers.concat(makeOffer(t, jobs[id])));
          jobs[id].events.push({ status: "offer", at: Date.now(), name: t.name, eta: t.eta });
          emit(id);
        });
      });
      return Promise.resolve(clone(jobs[id]));
    },

    /* LIVE: poll GET appsScriptUrl?job_id=...&token=... every few seconds, and listen for web push. */
    watchJob: function (id, fn) {
      (listeners[id] = listeners[id] || []).push(fn);
      if (jobs[id]) fn(clone(jobs[id]));
      return function () { listeners[id] = (listeners[id] || []).filter(function (f) { return f !== fn; }); };
    },

    /* LIVE: Stripe PaymentIntent (manual capture) for call-out + booking fee, then POST jobStatus=booked. */
    chooseOffer: function (id, offerId) {
      var j = jobs[id], o = j.offers.find(function (x) { return x.offer_id === offerId; });
      clear(id);
      j.handed_back = null;
      set(id, "booked", { tradie: o, call_out: o.call_out, booking_fee: C.fees.booking, arrive_by: j.window ? j.window.end : Date.now() + o.eta_min * 60000, booked_at: Date.now() });
      runStages(id);
      return Promise.resolve();
    },

    /* Tradie can't make it: the customer decides what happens next. */
    handBack: function (id) {
      var j = jobs[id]; clear(id);
      var gone = j.tradie;
      j.offers = j.offers.filter(function (o) { return o.offer_id !== gone.offer_id; });
      set(id, "offers", { handed_back: gone, tradie: null });
      return Promise.resolve();
    },

    /* LIVE: fee 0 -> cancel the Stripe hold. fee > 0 -> capture only the fee from the hold, release the rest.
       The fee is worked out again on the server (TT_cancelTerms) so the app can't under or over charge. */
    cancelJob: function (id, fee) {
      clear(id);
      var j = jobs[id], terms = window.TT_cancelTerms(j);
      fee = terms.fee || 0;
      set(id, "cancelled", { cancel_fee: fee, cancel_reason: terms.why });
      return Promise.resolve();
    },

    /* LIVE: POST endpoints.jobConfirm. Make captures the payment and schedules the tradie payout. */
    confirmJob: function (id, stars, note) {
      set(id, "confirmed", { rating: stars, review: note || "", confirmed_at: Date.now() });
      post("jobConfirm", { job_id: id, rating: stars, review: note || "" });
      return Promise.resolve();
    },
    callback: function () { return Promise.resolve({ ok: true, demo: true }); },
    disputeRepair: function (id) { return Promise.resolve(jobs[id]); },
    surge: function () { return Promise.resolve(false); },
    reportProblem: function (id, text) { jobs[id].problem = text || "Reported"; post("jobStatus", { job_id: id, status: "disputed", note: text }); emit(id); return Promise.resolve(); },

    /* Messages with the tradie. LIVE: GET/POST jobs/:id/messages (relayed by text, numbers private). Here the tradie answers. */
    messages: function (id) { return Promise.resolve({ messages: clone(chats[id] || []), open: true, calls: false, texts_reply: true }); },
    sendMessage: function (id, body) {
      var list = chats[id] = chats[id] || [], t = (jobs[id] && jobs[id].tradie) || { name: "Sam" };
      list.push({ id: list.length + 1, from: "customer", body: body, via: "app", at: Date.now() });
      setTimeout(function () { list.push({ id: list.length + 1, from: "tradie", body: "Thanks, got it. " + t.name + " here, see you soon.", via: "sms", at: Date.now() }); }, 2500 / speed);
      return this.messages(id);
    },
    call: function (id) { var t = (jobs[id] && jobs[id].tradie) || {}; return Promise.resolve({ ok: true, calling: true, message: "In the live app we ring your phone and connect you to " + (t.name || "your tradie") + ". Neither number is shared." }); },

    /* Demo helpers for journey-board deep links and the "Skip ahead" button */
    seed: function (trade, state) {
      var self = this;
      return this.createJob({ trade: trade, issue: C.trades[0].issues[0], address: "12 Arden St, Coogee NSW 2034", access: "Side gate, friendly dog", name: "Jane", when: "now", example: true })
        .then(function (j) {
          var id = j.id; clear(id);
          jobs[id].status = "offers";
          if (state === "no_offers") { set(id, "no_offers"); return id; }
          jobs[id].offers = rank(POOL.map(makeOffer));
          if (state === "offers") { emit(id); return id; }
          self.chooseOffer(id, jobs[id].offers[0].offer_id); clear(id);
          var order = ["on_way", "close_by", "arrived", "completed"];
          var upto = { booked: -1, on_way: 0, close_by: 1, arrived: 2, completed: 3, handback: 0 }[state];
          for (var k = 0; k <= upto; k++) set(id, order[k]);
          if (state === "handback") { self.handBack(id); return id; }
          if (upto < 3) runStages(id, order[upto + 1]);
          return id;
        });
    },
    fastForward: function (id) {
      var j = jobs[id]; if (!j) return;
      var next = { booked: "on_way", on_way: "close_by", close_by: "arrived", arrived: "completed" }[j.status];
      if (next) { clear(id); set(id, next); if (next !== "completed") runStages(id, { on_way: "close_by", close_by: "arrived", arrived: "completed" }[next]); }
      else if (j.status === "offers") {
        var have = j.offers.map(function (o) { return o.offer_id; });
        var gone = j.handed_back ? j.handed_back.offer_id : null;
        POOL.forEach(function (t) { var o = makeOffer(t, j); if (have.indexOf(o.offer_id) < 0 && o.offer_id !== gone) j.offers.push(o); });
        j.offers = rank(j.offers); emit(id);
      }
    },
    pool: POOL
  };
})();
