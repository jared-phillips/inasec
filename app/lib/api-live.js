/*
  Live data adapter for the customer app. Replaces the demo TT_api (lib/api.js) when TT_CONFIG.customerLive is true.
  Same interface, plus booking with a real card hold and quote approval. Server: api/v1.js.
*/
(function () {
  var C = window.TT_CONFIG, L = window.TT_live;
  if (!C.customerLive || !L) return;
  var watchers = {}, last = {};

  function emit(id, job) { last[id] = job; (watchers[id] || []).forEach(function (w) { w.fn(job); }); }
  function refresh(id) { return L.http("GET", "jobs/" + id).then(function (j) { emit(id, j); return j; }); }

  var stripe = null, elements = null, pending = null;

  window.TT_api = {
    mode: "live",
    ready: function () { return L.init(); },
    signedIn: function () { return !!L.user(); },
    signIn: function (phone) { return L.signIn({ phone: phone, title: "Confirm your mobile", sub: "So your tradie can reach you. We'll text you a 6-digit code." }); },

    createJob: function (req) {
      var self = this;
      return self.signIn(req.mobile).then(function () {
        return L.http("POST", "jobs", { trade: req.trade, issue: req.issue, description: req.description, when: req.when, address: req.address,
          postcode: req.postcode, access: req.access, name: req.name });
      }).then(function (j) { emit(j.id, j); return j; }, function (e) {
        if (e.code === "job_open" && e.data && e.data.job_id) return refresh(e.data.job_id);
        throw e;
      });
    },

    current: function () { return L.user() ? L.http("GET", "jobs/current").then(function (r) { return r.job; }) : Promise.resolve(null); },

    // Polls while anyone is watching. The customer app re-renders on every change.
    watchJob: function (id, fn) {
      var w = { fn: fn };
      (watchers[id] = watchers[id] || []).push(w);
      if (last[id]) fn(last[id]);
      w.stop = L.every(3000, function () { return refresh(id); });
      return function () { w.stop(); watchers[id] = (watchers[id] || []).filter(function (x) { return x !== w; }); };
    },

    // Step 1 of booking: create the card hold and show Stripe's card form (Apple Pay / Google Pay where available).
    prepareBooking: function (id, offerId, mountEl) {
      return Promise.all([L.http("POST", "jobs/" + id + "/book", { offer_id: offerId }), L.stripe()]).then(function (r) {
        pending = r[0]; stripe = r[1];
        elements = stripe.elements({ clientSecret: pending.client_secret, appearance: { theme: "stripe", variables: { colorPrimary: "#174bff", borderRadius: "10px", fontFamily: "Plus Jakarta Sans, system-ui, sans-serif" } } });
        mountEl.innerHTML = "";
        elements.create("payment", { layout: "tabs", wallets: { applePay: "auto", googlePay: "auto" } }).mount(mountEl);
        return pending;
      });
    },
    // Step 2: confirm the hold with Stripe, then tell our server (it double-checks with Stripe before booking).
    chooseOffer: function (id) {
      if (!stripe || !elements || !pending) return Promise.reject(new Error("Add a card first."));
      return stripe.confirmPayment({ elements: elements, redirect: "if_required", confirmParams: { return_url: location.href.split("#")[0] + "#resume" } })
        .then(function (r) {
          if (r.error) throw new Error(r.error.message);
          return L.http("POST", "jobs/" + id + "/booked", { payment_intent: pending.payment_intent });
        }).then(function (j) { pending = null; emit(id, j); return j; });
    },

    cancelJob: function (id) { return L.http("POST", "jobs/" + id + "/cancel").then(function (j) { emit(id, j); return j; }); },
    confirmJob: function (id, stars, note) { return L.http("POST", "jobs/" + id + "/confirm", { rating: stars || 5, review: note || "" }).then(function (j) { emit(id, j); return j; }); },
    reportProblem: function (id, text) { return L.http("POST", "jobs/" + id + "/problem", { text: text }).then(function (j) { emit(id, j); return j; }); },

    decideQuote: function (id, quoteId, approve) {
      return L.http("POST", "jobs/" + id + "/quotes/" + quoteId + "/" + (approve ? "approve" : "decline")).then(function (r) {
        if (!r.requires_action) { emit(id, r.job); return r.job; }
        // The bank wants the customer to confirm (3-D Secure)
        return L.stripe().then(function (s) { return s.handleNextAction({ clientSecret: r.client_secret }); }).then(function (x) {
          if (x.error) throw new Error(x.error.message);
          return L.http("POST", "jobs/" + id + "/quotes/" + quoteId + "/paid", { payment_intent: r.payment_intent });
        }).then(function (r2) { emit(id, r2.job); return r2.job; });
      });
    },

    waitlist: function (p) { return L.http("POST", "waitlist", p); },
    enableAlerts: function () { return L.enablePush(); },
    handBack: function () {}, fastForward: function () {}, seed: function () { return Promise.reject(new Error("Demo shortcuts are off in live mode")); }
  };
})();
