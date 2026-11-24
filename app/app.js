/* InaSec customer web-app (prototype). Screens are sections toggled by data-screen. */
(function () {
  var C = window.TT_CONFIG, S = window.TT_STATUS, api = window.TT_api;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var ICONS = {
    plumber: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
    electrician: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
    locksmith: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
    glazier: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="m8 3 3 7-4 4 3 7M14 10l7-2"/>',
    roofer: '<path d="m3 11 9-7 9 7M6 9v11h12V9"/>',
    flood: '<path d="M2 16c2 0 2-1.5 4-1.5S8 16 10 16s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M2 20c2 0 2-1.5 4-1.5S8 20 10 20s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M12 3s4 4.3 4 7a4 4 0 0 1-8 0c0-2.7 4-7 4-7z"/>'
  };
  var SAFETY = {
    plumber: "Turn off the water at the mains. The tap is usually near your front boundary.",
    electrician: "Don't touch anything sparking or wet. If it's safe, switch off at the switchboard.",
    locksmith: "If a child or pet is locked in, call 000.",
    glazier: "Keep people and pets away from the glass.",
    roofer: "Put buckets under drips. Stay off the roof.",
    flood: "Switch off power to wet rooms at the switchboard if it's safe. Don't walk through water near power points."
  };
  var WAIT = {
    plumber: "Clear the area under the sink and leave the water off.",
    electrician: "Find your switchboard so they can get to it quickly.",
    locksmith: "Have ID ready. They need to confirm you live there.",
    glazier: "Tape over cracks and keep the room closed.",
    roofer: "Clear a path to the ceiling access.",
    flood: "Move valuables and electronics off the floor."
  };
  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>';

  var LIVE = api.mode === "live";
  var state = { trade: "plumber", issue: null, photos: [], jobId: null, history: [], stars: 0, job: null, chosen: null, alerts: true };
  var unwatch = null, seen = {};

  function trade() { return C.trades.find(function (t) { return t.id === state.trade; }) || C.trades[0]; }
  function money(n) { return "$" + Number(n).toFixed(2); }
  function time(ms) { return new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase(); }
  function fill(str, job) {
    var t = (job && (job.tradie || job.handed_back)) || {};
    return String(str || "").replace(/\{name\}/g, t.name || "Your tradie").replace(/\{by\}/g, job && job.arrive_by ? time(job.arrive_by) : "").replace(/\{eta\}/g, t.eta_min || "");
  }
  function esc(s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // ---------- navigation ----------
  function current() { var c = $$(".screen").find(function (s) { return !s.hidden; }); return c && c.getAttribute("data-screen"); }
  function go(name, opts) {
    var cur = current();
    if (cur && cur !== name && !(opts && opts.replace)) state.history.push(cur);
    $$(".screen").forEach(function (s) { s.hidden = s.getAttribute("data-screen") !== name; });
    $("#demo").hidden = LIVE || ["offers", "track"].indexOf(name) === -1;
    $("#hb").hidden = name !== "track";
    var sc = $('[data-screen="' + name + '"] .scroll'); if (sc) sc.scrollTop = 0;
  }
  $$("[data-back]").forEach(function (b) { b.addEventListener("click", function () { go(state.history.pop() || "home", { replace: true }); }); });

  function toast(title, body) {
    var el = $("#toast"); $("#toast-t").textContent = title; $("#toast-b").textContent = body || "";
    el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(function () { el.classList.remove("show"); }, 3600);
  }
  function alertOnce(key, job, extra) {
    if (!state.alerts || seen[key]) return; seen[key] = 1;
    var a = S.alerts[key.split(":")[0]]; if (!a) return;
    var j = Object.assign({}, job, extra ? { tradie: extra } : {});
    toast(fill(a.title, j), fill(a.body, j));
  }

  // ---------- home: choose what needs fixing, then Next ----------
  $("#tiles").innerHTML = C.trades.map(function (t) {
    return '<button class="tile" role="radio" aria-checked="false" data-trade="' + t.id + '"><i class="tile-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[t.id] || "") + '</svg></i><b>' + t.label + "</b></button>";
  }).join("");
  $("#hours-pill").textContent = "Open " + C.hours.label.replace(", every day", "");
  $$("[data-zone]").forEach(function (e) { e.textContent = C.launchZone; });
  $$("[data-notradie]").forEach(function (e) { e.textContent = C.rules.noTradieMin; });
  function chooseTile(id) {
    state.trade = id; state.tilePicked = true;
    $$("#tiles [data-trade]").forEach(function (b) { b.setAttribute("aria-checked", String(b.getAttribute("data-trade") === id)); });
    var t = trade(); $("#home-next").disabled = false;
    $("#home-next").textContent = "Next: " + t.label.toLowerCase();
  }
  $("#tiles").addEventListener("click", function (e) { var b = e.target.closest("[data-trade]"); if (b) chooseTile(b.getAttribute("data-trade")); });
  $("#tiles").addEventListener("dblclick", function (e) { var b = e.target.closest("[data-trade]"); if (b) pickTrade(b.getAttribute("data-trade")); });
  $("#home-next").addEventListener("click", function () { if (state.tilePicked) pickTrade(state.trade); });

  // Busier than usual. Checked when they open a request, so the expectation is set before they wait.
  function checkSurge() {
    if (!api.surge) return;
    Promise.resolve(api.surge()).then(function (on) {
      $("#surge").hidden = !on;
      if (on) $("#surge").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
        + "<span>Busier than usual right now. Offers may take longer than normal, and the fastest arrival bands may not come back. You can also pick a time instead.</span>";
    }).catch(function () {});
  }

  function pickTrade(id) {
    state.trade = id; var t = trade();
    $("#issue-title").textContent = t.label;
    $("#issues").innerHTML = t.issues.map(function (iss, i) {
      return '<label class="opt"><input type="radio" name="issue" value="' + esc(iss) + '"' + (i === 0 ? " checked" : "") + ">" + esc(iss) + "</label>";
    }).join("") + '<label class="opt"><input type="radio" name="issue" value="Something else">Something else</label>';
    $("#safety").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>' + SAFETY[id] + "</span>";
    checkSurge();
    go("issue");
  }

  $("#photo-in").addEventListener("change", function (e) {
    var f = e.target.files[0]; if (!f) return;
    var img = document.createElement("img"); img.className = "thumb"; img.alt = "Photo of the problem";
    img.src = URL.createObjectURL(f); $("#photos").insertBefore(img, $("#photos").firstChild);
    state.photos.push(f.name);
  });

  // ---------- when: now, later today, or a window the customer picks ----------
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function hourLabel(h) { var x = h % 12 || 12; return x + (h < 12 ? "am" : "pm"); }
  function buildDays() {
    var days = [], d = new Date(); d.setHours(0, 0, 0, 0);
    for (var i = 0; i < (C.rules.scheduleDays || 7); i++) {
      var x = new Date(d.getTime() + i * 86400000);
      if (slots(x).length) days.push(x);
    }
    $("#sched-day").innerHTML = days.map(function (x, i) {
      var lbl = i === 0 && x.toDateString() === new Date().toDateString() ? "Today" : x.toDateString() === new Date(Date.now() + 86400000).toDateString() ? "Tomorrow" : x.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
      return '<option value="' + x.getTime() + '">' + lbl + "</option>";
    }).join("");
    buildTimes();
  }
  // Window start times on the hour, inside opening hours, starting at least an hour from now.
  function slots(day) {
    var out = [], w = C.rules.windowHours || 2;
    for (var h = C.hours.open; h + w <= C.hours.close; h++) {
      var t = new Date(day); t.setHours(h, 0, 0, 0);
      if (t.getTime() >= Date.now() + 60 * 60000) out.push(t);
    }
    return out;
  }
  function buildTimes() {
    var day = new Date(+$("#sched-day").value), w = C.rules.windowHours || 2;
    $("#sched-time").innerHTML = slots(day).map(function (t) { return '<option value="' + t.getTime() + '">' + hourLabel(t.getHours()) + " to " + hourLabel(t.getHours() + w) + "</option>"; }).join("");
    schedNote();
  }
  function schedNote() {
    var v = +$("#sched-time").value;
    $("#sched-note").textContent = v ? "Tradies offer to come in this window. You'll pay the later-in-the-day call-out rate." : "";
  }
  function windowStart() { var w = ($('input[name="when"]:checked') || {}).value; return w === "schedule" ? (+$("#sched-time").value || null) : null; }
  $("#sched-day").addEventListener("change", buildTimes);
  $("#sched-time").addEventListener("change", schedNote);
  $$('input[name="when"]').forEach(function (r) { r.addEventListener("change", function () {
    var on = r.value === "schedule" && r.checked; if (r.checked) $("#sched").hidden = !on;
    if (on) buildDays();
  }); });

  $$("[data-next]").forEach(function (b) { b.addEventListener("click", function () {
    if (b.getAttribute("data-next") === "details" && ($('input[name="when"]:checked') || {}).value === "schedule" && !windowStart()) return toast("Choose a time", "Pick a day and an arrival window.");
    go(b.getAttribute("data-next")); checkZone();
  }); });

  // ---------- something else: a trade we don't cover ----------
  /*
    Six trades go through the app. Everything else used to be sent as a normal request, find nobody, and get
    "no one is free right now" — a shortage message for something that was never on offer. Take a number instead.
  */
  $("#other-trade").addEventListener("click", function () { go("callback"); });
  $("#cb-send").addEventListener("click", function () {
    var b = this, detail = $("#cb-detail").value.trim(), mobile = $("#cb-mobile").value.trim();
    if (!detail) return toast("What's happening?", "A line about the problem is enough.");
    if (mobile.replace(/\D/g, "").length < 8) return toast("Add your mobile", "So we can call you back.");
    b.disabled = true;
    Promise.resolve(api.callback({ detail: detail, mobile: mobile, postcode: (($("#cb-where").value.match(/\b(2\d{3})\b/) || [])[1] || "") }))
      .then(function () {
        state.history = [];
        toFinal("We'll call you back", "Thanks \u2014 we've got your number and what's wrong. If it's urgent and someone's in danger, call 000.");
      })
      .catch(function (e) { toast("Not sent", e.message); })
      .then(function () { b.disabled = false; });
  });

  // ---------- details: zone check + waitlist ----------
  function postcode() { var m = $("#addr").value.match(/\b(2\d{3})\b/); return m ? m[1] : null; }
  function checkZone() {
    var pc = postcode(), inside = !pc || C.zonePostcodes.indexOf(pc) > -1;
    $("#outside").hidden = inside; $("#send").disabled = !inside;
    // They still have the emergency, whether or not we cover their street.
    if (!inside) $("#outside-tip").textContent = "In the meantime: " + SAFETY[state.trade];
    return inside;
  }
  $("#addr").addEventListener("input", checkZone);
  if (window.WR_ADDRESS) WR_ADDRESS.attach($("#addr"));
  // The address typed on the home page comes with them, so they don't type it twice.
  function carriedAddress() {
    var q = null;
    try { q = new URLSearchParams(location.search).get("where"); } catch (_) {}
    return (q && q.trim()) || (window.WR_ADDRESS ? WR_ADDRESS.recall() : "");
  }
  (function () { var a = carriedAddress(); if (a) { $("#addr").value = a; } })();
  $("#join-waitlist").addEventListener("click", function () {
    var payload = { postcode: postcode(), trade: state.trade, mobile: $("#mobile").value };
    var url = C.endpoints.waitlist;
    if (LIVE) api.waitlist(payload).catch(function () {});
    else if (url) window.TT_send(url, Object.assign({ event: "waitlist" }, payload)).catch(function () {}); else console.info("[InaSec demo] waitlist", payload);
    this.textContent = "You're on the waitlist"; this.disabled = true;
  });
  $("#alerts").addEventListener("change", function () {
    state.alerts = this.checked;
    // LIVE: register web push here (service worker + Notification.requestPermission)
    if (this.checked && "Notification" in window && Notification.permission === "default") { try { Notification.requestPermission(); } catch (e) {} }
  });

  // ---------- send request ----------
  $("#send").addEventListener("click", function () {
    if (!checkZone()) return;
    var b = this; b.disabled = true;
    state.issue = ($('input[name="issue"]:checked') || {}).value; seen = {};
    api.createJob({
      trade: state.trade, issue: state.issue, description: $("#desc").value, photos: state.photos,
      when: ($('input[name="when"]:checked') || {}).value, window_start: windowStart(), address: $("#addr").value, access: $("#access").value,
      postcode: postcode(), name: $("#name").value, mobile: $("#mobile").value, alerts: state.alerts
    }).then(function (job) {
      b.disabled = false; watch(job.id); go("offers");
      if (LIVE && state.alerts) api.enableAlerts();
    }).catch(function (e) {
      b.disabled = false;
      // Closed is not a dead end: we can't send anyone now, but we can take a booking for a window.
      if (e.code === "closed" && e.data && e.data.can_schedule) { offerSchedule(e.message); return; }
      if (e.code !== "cancelled") toast(e.code === "outside_zone" ? "Not in your area yet" : e.code === "closed" ? "We're closed right now" : "Request not sent", e.message);
    });
  });
  function watch(id) { if (unwatch) unwatch(); state.jobId = id; unwatch = api.watchJob(id, render); }

  // Move the request onto the scheduler and open it at the first window we can actually fill. Used when we're
  // shut, and offered when nobody is online.
  function offerSchedule(why) {
    var r = $('input[name="when"][value="schedule"]');
    if (!r) return toast("We're closed right now", why || "");
    r.checked = true; $("#sched").hidden = false; buildDays();
    go("issue", { replace: true });
    toast("Pick a time instead", why || "We'll line someone up for the window you choose.");
  }

  // ---------- render ----------
  function render(job) {
    state.job = job;
    var st = job.status;
    if (st === "requested" || st === "offers") renderOffers(job);
    if (["booked", "on_way", "close_by", "arrived"].indexOf(st) > -1 && current() !== "chat") renderTrack(job);
    if (["booked", "on_way", "close_by", "arrived", "completed"].indexOf(st) > -1) watchChat(job);
    if (st === "disputed") toFinal("We're looking into it", "Thanks for telling us. We've held the payment and will contact you shortly.");
    if (st === "completed") toConfirm(job);
    if (st === "cancelled" && job.cancel_fee) toFinal("Job cancelled", "We've charged the " + money(job.cancel_fee) + " cancellation fee instead of the call-out. Most of it goes to " + job.tradie.name + " for their travel time.");
    else if (st === "cancelled" || st === "no_offers") toFinal(S.customer[st].h, S.customer[st].sub, st === "no_offers");
    if (st === "confirmed") {
      toFinal("All done", job.reattempt
        ? "Thanks. " + job.tradie.name + " will be paid in " + C.rules.payoutDays + ". Your " + money(job.reattempt.credit) + " return-visit credit is ready when you need it."
        : "Thanks. " + job.tradie.name + " will be paid in " + C.rules.payoutDays + ".");
    }
  }

  function offerCard(o, i, list) {
    var topRated = list.reduce(function (a, b) { return (b.google || 0) > (a.google || 0) ? b : a; }, list[0]);
    var tags = [];
    if (i === 0 && !(state.job && state.job.window)) tags.push('<span class="tag go">Fastest</span>');
    if (o === topRated && list.length > 1 && o.google) tags.push('<span class="tag">Top rated on Google</span>');
    // Who first, then when and how much: the offer layout people know from the big marketplaces.
    return '<article class="offer-card' + (i === 0 ? " first" : "") + '">' +
      '<div class="who-row"><div class="avatar">' + esc(o.initials) + '</div><div><div class="pro-name">' + esc(o.full) + '</div>' +
      '<div class="pro-meta stars-line">' + (o.rating ? STAR + "<b>" + esc(o.rating) + "</b> (" + esc(o.jobs) + " jobs)" : "New on InaSec") + (o.google ? ' <span class="dot"></span> Google ' + esc(o.google) + " (" + esc(o.googleCount) + ")" : "") + '</div>' +
      '<div class="pro-meta verified"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>Licence ' + esc(o.licence) + " checked</div></div></div>" +
      '<div class="offer-top"><div class="offer-eta">' + etaBlock(o) + '<span>' + esc(o.vehicle) + '</span></div>' +
      '<div class="offer-price"><b>' + money(window.TT_total(o.call_out)) + '</b><span>incl. ' + money(C.fees.booking) + ' booking fee</span></div></div>' +
      (tags.length ? '<div class="tagline">' + tags.join("") + "</div>" : "") +
      '<button class="btn btn-primary" data-choose="' + esc(o.offer_id) + '">Choose ' + esc(o.name) + "</button></article>";
  }
  function windowText(w) { return w ? new Date(w.start).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) + ", " + time(w.start) + " to " + time(w.end) : ""; }
  // The tradie picked an arrival band, so that is what we show. The time underneath is the latest they
  // committed to: the end of their band, counted from now.
  function etaBlock(o) {
    var w = state.job && state.job.window;
    if (w) return "<b>In your window</b><span>" + esc(windowText(w)) + "</span>";
    return "<b>" + esc(o.tier || o.eta_min + " min") + "</b><span>By " + time(Date.now() + o.eta_min * 60000) + " at the latest</span>";
  }
  function renderOffers(job) {
    if (current() !== "offers" && current() !== "pay") go("offers", { replace: true });
    var n = job.offers.length, max = C.rules.maxOffers;
    $("#o-title").textContent = n ? n + (n === 1 ? " offer" : " offers") + " so far" : "Finding " + trade().who;
    $("#waiting").hidden = n >= max - (job.handed_back ? 1 : 0);
    $("#w-h").textContent = n ? "Waiting for more offers" : "Asking tradies nearby";
    $("#handback-note").hidden = !job.handed_back;
    if (job.handed_back) $("#handback-text").textContent = job.handed_back.name + " can't make it. You haven't been charged. Choose another tradie or wait for more offers.";
    $("#offer-list").innerHTML = job.offers.map(offerCard).join("");
    job.offers.forEach(function (o) {
      if (job.window) { if (state.alerts && !seen["offer:" + o.offer_id]) { seen["offer:" + o.offer_id] = 1; toast("New offer", o.name + " can come in your window."); } }
      else alertOnce("offer:" + o.offer_id, job, o);
    });
    if (job.handed_back) alertOnce("handed_back:" + job.handed_back.offer_id, job, job.handed_back);
  }
  $("#offer-list").addEventListener("click", function (e) {
    var b = e.target.closest("[data-choose]"); if (!b) return;
    var o = state.job.offers.find(function (x) { return x.offer_id === b.getAttribute("data-choose"); });
    state.chosen = o;
    var w = state.job && state.job.window;
    $("#pay-pro").innerHTML = '<div class="avatar">' + esc(o.initials) + '</div><div><div class="pro-name">' + esc(o.full) + '</div><div class="pro-meta">' + (w ? "Arrives " + esc(windowText(w)) : "Arrives by " + time(Date.now() + o.eta_min * 60000)) + "</div></div><div></div>";
    $("#pay-tier").textContent = o.tier;
    $("#pay-call").textContent = money(o.call_out); $("#pay-book").textContent = money(C.fees.booking);
    $("#pay-total").textContent = money(window.TT_total(o.call_out));
    $("#pay-credit-row").hidden = true; $("#pay-err").hidden = true;
    var cx = C.cancellation;
    $("#pay-cancel-t").textContent = "Free to cancel until " + o.name + " sets off, in the first " + cx.freeMin + " minutes, or if they're more than " + C.rules.lateGraceMin + " minutes late. After that it's " + money(cx.fee) + ".";
    $("#pay-note").textContent = "We hold " + money(window.TT_total(o.call_out)) + " on your card and charge it when " + o.name + " arrives. That covers the call-out. Any repair work and extra parts are agreed and paid between you and " + o.name + ".";
    $("#book").textContent = "Book " + o.name + " for " + money(window.TT_total(o.call_out));
    go("pay");
    if (LIVE) mountCard(o);
  });

  // The card form, and the price the server actually worked out — which may be less than the offer, if they
  // have a credit from a visit where nobody could get in.
  function mountCard(o) {
    var el = $("#pay-element"); $("#pay-demo").hidden = true; el.hidden = false; el.innerHTML = '<p class="small muted">Loading secure card form</p>';
    $("#book").disabled = true;
    api.prepareBooking(state.jobId, o.offer_id, el).then(function (r) {
      $("#book").disabled = false;
      var credit = r && r.credit ? Number(r.credit) : 0;
      $("#pay-credit-row").hidden = !credit;
      if (credit) {
        $("#pay-credit").textContent = "-" + money(credit);
        $("#pay-total").textContent = money(Number(r.amount));
        $("#book").textContent = "Book " + o.name + " for " + money(Number(r.amount));
        $("#pay-note").textContent = "We hold " + money(Number(r.amount)) + " on your card and charge it when " + o.name
          + " arrives. Your " + money(credit) + " credit for the visit we couldn't get into is already off. Any repair work is agreed and paid between you and " + o.name + ".";
      }
    }).catch(function (e) { el.innerHTML = ""; toast("Can't book right now", e.message); go("offers", { replace: true }); });
  }

  /*
    A declined card is not the end of the booking. The offer we're holding stays open until the customer runs
    out of time to choose, so the only thing to do is say so and put a fresh card form in front of them.
  */
  function payFailed(e) {
    var o = state.chosen || {};
    $("#pay-err").hidden = false;
    $("#pay-err-h").textContent = e.code === "payment_not_authorised" || e.code === "card_declined" ? "That card didn't go through" : "We couldn't take the booking";
    $("#pay-err-b").textContent = e.message + " " + (o.name || "Your tradie") + "'s offer is still held, so you can try another card \u2014 you haven't been charged.";
    $("#pay-err").scrollIntoView({ block: "nearest" });
  }
  $("#pay-retry").addEventListener("click", function () {
    $("#pay-err").hidden = true;
    if (LIVE && state.chosen) mountCard(state.chosen);
  });
  $("#pay-back").addEventListener("click", function () { $("#pay-err").hidden = true; go("offers", { replace: true }); });

  $("#book").addEventListener("click", function () {
    var b = this, label = b.textContent;
    if (LIVE) { b.disabled = true; b.textContent = "Booking"; }
    Promise.resolve(api.chooseOffer(state.jobId, state.chosen.offer_id))
      .catch(function (e) {
        // A dead offer means going back; anything about the card means trying again here.
        if (["offer_gone", "job_moved", "tradie_busy", "amount_mismatch", "credit_gone", "no_job"].indexOf(e.code) > -1) {
          toast("Not booked", e.message); go("offers", { replace: true });
        } else payFailed(e);
      })
      .then(function () { b.disabled = false; b.textContent = label; });
  });

  function renderTrack(job) {
    if (current() !== "track") go("track", { replace: true });
    var t = job.tradie, st = job.status, copy = S.customer[st];
    $("#t-h").textContent = fill(copy.h, job); $("#t-sub").textContent = fill(copy.sub, job); $("#t-sub").hidden = !copy.sub;
    $("#job-id").textContent = job.id;
    $("#arrive").hidden = st === "arrived";
    $("#arrive-by").textContent = time(job.arrive_by);
    var idx = S.timeline.findIndex(function (s) { return s.key === st; });
    var times = {}; job.events.forEach(function (e) { times[e.status] = e.at; });
    $("#steps").innerHTML = S.timeline.map(function (s, i) {
      var cls = i < idx ? "done" : i === idx ? "now" : "";
      return '<li class="' + cls + '"><i></i><span>' + s.label + "</span><time>" + (times[s.key] && i <= idx ? time(times[s.key]) : "") + "</time></li>";
    }).join("");
    $("#t-pro").innerHTML = '<div class="avatar">' + esc(t.initials) + '</div><div><div class="pro-name">' + esc(t.full) + '</div><div class="pro-meta">' + STAR + esc(t.rating) + " InaSec, " + esc(t.google) + " Google</div><div class=\"pro-meta\">Licence " + esc(t.licence) + '</div></div><div style="text-align:right"><div class="plate">' + esc(t.plate) + '</div><div class="pro-meta" style="margin-top:6px;justify-content:flex-end">' + esc(t.vehicle) + "</div></div>";
    $("#wait-tip").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg><span>' + WAIT[job.trade] + "</span>";
    $("#wait-tip").hidden = st === "arrived";
    drawTracking(job);
    drawLate(job);
    $("#cancel-job").hidden = st === "arrived" || !$("#cancel-box").hidden;
    if (st === "arrived") $("#cancel-box").hidden = true;
    if (st !== "booked") alertOnce(st, job);
  }

  /*
    The tradie on a map, while they're driving here.

    The map only appears once there's a position to show, so it never sits there empty implying we've lost
    someone. The tradie's app only sends fixes while it's open and in the foreground — a web app can't do it
    with the screen off — so gaps are normal and expected. When the last fix goes stale the marker dims and the
    line underneath says how old it is; the "Arriving by" time above is the promise either way, and it never
    moves because of a GPS reading.
  */
  var tmap = null, firstAway = null, mapFailed = false;
  /*
    Until there's a live map (no position yet, the map script can't load, no WebGL), the top of the screen shows
    a simple route picture instead, with the van placed by how far through the job we are. It is a picture, not
    a position: the arrival time in the sheet stays the promise.
  */
  var ROUTE = [[44, 62], [178, 62], [178, 148], [292, 148], [292, 232]];
  function routeAt(p) {
    var segs = [], total = 0;
    for (var k = 1; k < ROUTE.length; k++) { var d = Math.abs(ROUTE[k][0] - ROUTE[k - 1][0]) + Math.abs(ROUTE[k][1] - ROUTE[k - 1][1]); segs.push(d); total += d; }
    var want = Math.max(0, Math.min(1, p)) * total;
    for (k = 0; k < segs.length; k++) {
      if (want <= segs[k]) { var f = segs[k] ? want / segs[k] : 0; return [ROUTE[k][0] + (ROUTE[k + 1][0] - ROUTE[k][0]) * f, ROUTE[k][1] + (ROUTE[k + 1][1] - ROUTE[k][1]) * f]; }
      want -= segs[k];
    }
    return ROUTE[ROUTE.length - 1];
  }
  function drawRoute(job) {
    var tk = job.tracking, st = job.status, p = { booked: 0, on_way: 0.3, close_by: 0.85, arrived: 1 }[st];
    if (p == null) p = 0;
    if (tk && tk.away_m != null) {
      if (firstAway == null || tk.away_m > firstAway) firstAway = tk.away_m;
      p = Math.max(p, 1 - tk.away_m / Math.max(firstAway, 4000));   // never further back than the status says
    }
    var xy = routeAt(p), van = $("#t-van");
    if (van) van.setAttribute("transform", "translate(" + xy[0].toFixed(1) + " " + xy[1].toFixed(1) + ")");
  }
  function drawTracking(job) {
    var tk = job.tracking;
    drawRoute(job);
    if (!tk) {
      if (tmap) { tmap.destroy(); tmap = null; }
      $("#t-map").hidden = true; $("#t-ago").hidden = true; $("#t-route").hidden = false;
      if (job.status === "booked") firstAway = null;
      return;
    }
    if (!tmap && !mapFailed) {
      // The map sits above the sheet rather than inside a scrolling page, so one-finger drags can move it.
      // The route picture stays up until the map has actually drawn.
      $("#t-map").hidden = false;
      tmap = WR_MAP.create($("#t-map"), {
        dest: job.at || null, inPage: false,
        onReady: function () { $("#t-route").hidden = true; },
        onFail: function () { tmap = null; mapFailed = true; $("#t-map").hidden = true; $("#t-route").hidden = false; }
      });
    }
    if (tmap) {
      if (job.at) tmap.setDest(job.at);
      tmap.setMe({ lat: tk.lat, lng: tk.lng, heading: tk.heading });
      tmap.stale(tk.stale);
    }

    var mins = Math.round(tk.age_sec / 60);
    $("#t-ago").hidden = false;
    $("#t-ago").textContent = tk.stale
      ? (mins < 60 ? "Last seen " + mins + " min ago. Going by their arrival time until they're moving again." : "Going by their arrival time.")
      : (tk.away_m != null && tk.away_m < 1000 ? "About " + (Math.round(tk.away_m / 100) * 100) + " m away" : "Moving now");
  }

  /*
    The tradie is past the end of the band they offered plus the grace period. The customer is sitting there with
    a problem and a map that isn't moving, so spell out the one thing they probably don't know: at this point
    cancelling costs nothing. Dismissable, because plenty of people would rather wait for the tradie they chose.
  */
  var lateDismissed = false;
  function drawLate(job) {
    var grace = (C.rules.lateGraceMin || 20) * 60000;
    var over = job.arrive_by && Date.now() > job.arrive_by + grace;
    var show = !!over && !lateDismissed && ["booked", "on_way", "close_by"].indexOf(job.status) > -1;
    $("#late-box").hidden = !show;
    if (!show) return;
    var t = job.tradie || {};
    $("#late-h").textContent = (t.name || "Your tradie") + " is running late";
    $("#late-b").textContent = "They said they'd be there by " + time(job.arrive_by) + ". Cancelling costs you nothing now, "
      + "and you haven't been charged for the call-out \u2014 or you can keep waiting.";
  }
  $("#late-wait").addEventListener("click", function () { lateDismissed = true; $("#late-box").hidden = true; });
  $("#late-cancel").addEventListener("click", function () { $("#late-box").hidden = true; $("#cancel-job").click(); });

  // ---------- confirm ----------
  function toConfirm(job) {
    if (current() === "confirm") return;
    alertOnce("completed", job);
    var t = job.tradie;
    $("#c-id").textContent = job.id; $("#c-init").textContent = t.initials;
    $("#c-sub").textContent = "Confirming releases payment to " + t.name + ".";
    $("[data-screen=confirm] .field > span").textContent = "Rate " + t.name;
    $("#receipt").innerHTML =
      '<div class="line"><span>Call-out<small>' + esc(t.tier) + "</small></span><span class=\"amt\">" + money(job.call_out) + "</span></div>" +
      '<div class="line"><span>Booking fee</span><span class="amt">' + money(job.booking_fee) + "</span></div>" +
      '<div class="line total"><span>Charged by InaSec</span><span class="amt">' + money(window.TT_total(job.call_out)) + "</span></div>";
    drawRepair(job);
    $("#problem-box").hidden = true; $("#not-done").hidden = false;
    go("confirm", { replace: true });
  }
  /*
    The repair itself. InaSec doesn't charge it and never holds it, so all we can honestly do is show what
    the tradie wrote down and give the customer a way to say it's wrong. That record is the only thing either
    side has to point at later, which is why it's worth showing even though no money moves through us.
  */
  function drawRepair(job) {
    var r = job.repair, t = job.tradie || {};
    $("#c-repair").hidden = !r;
    $("#repair-wrong").hidden = !r || !!(r && r.disputed_at);
    $("#repair-box").hidden = true;
    if (r) {
      $("#c-repair-t").textContent = (r.agreed != null ? (t.name || "Your tradie") + " recorded " + money(r.agreed) + " agreed for the repair work. " : "")
        + (r.note ? "\u201c" + r.note + "\u201d " : "")
        + (r.disputed_at ? "You've told us this isn't what was agreed. We're looking into it and the payout is on hold."
          : "InaSec doesn't charge this \u2014 you pay " + (t.name || "your tradie") + " directly.");
    }
    // Nobody could get in, so the next visit is discounted. Said here and again on the final screen.
    var ra = job.reattempt;
    $("#c-reattempt").hidden = !ra;
    if (ra) $("#c-reattempt-t").textContent = "We couldn't get in, so your next call-out is " + money(ra.credit)
      + " cheaper. Book it within " + ra.days + " days and the credit comes off automatically.";
  }
  $("#repair-wrong").addEventListener("click", function () { $("#repair-box").hidden = false; this.hidden = true; $("#repair-why").focus(); });
  $("#send-repair-dispute").addEventListener("click", function () {
    Promise.resolve(api.disputeRepair(state.jobId, $("#repair-why").value)).catch(function (e) { toast("Not sent", e.message); });
    toast("Sent to InaSec", "We'll be in touch, and we've put the payout on hold.");
    $("#repair-box").hidden = true;
  });

  $("#stars").innerHTML = [1, 2, 3, 4, 5].map(function (n) { return '<button aria-label="' + n + ' stars" data-s="' + n + '">' + STAR + "</button>"; }).join("");
  $("#stars").addEventListener("click", function (e) {
    var b = e.target.closest("[data-s]"); if (!b) return; state.stars = +b.getAttribute("data-s");
    $$("#stars button").forEach(function (x) { x.classList.toggle("on", +x.getAttribute("data-s") <= state.stars); });
  });
  $("#confirm").addEventListener("click", function () { Promise.resolve(api.confirmJob(state.jobId, state.stars, $("#review").value)).catch(function (e) { toast("Not sent", e.message); }); });
  $("#not-done").addEventListener("click", function () { $("#problem-box").hidden = false; this.hidden = true; $("#problem").focus(); });
  $("#send-problem").addEventListener("click", function () {
    Promise.resolve(api.reportProblem(state.jobId, $("#problem").value)).catch(function (e) { toast("Not sent", e.message); });
    toast("Sent to InaSec", "We'll contact you and hold the payment until it's sorted.");
    $("#problem-box").hidden = true;
  });

  // ---------- final ----------
  /*
    The end of an unhappy path. Whatever went wrong, this screen owes the customer three things: the truth about
    why, something they can do next that might actually work, and -- since they came here with a burst pipe --
    what to do in the meantime. "Try again" is only offered where trying again has a real chance.
  */
  function toFinal(h, sub, noOffers) {
    $("#final-h").textContent = h; $("#final-sub").textContent = sub;
    var cause = state.job && state.job.no_offers_cause;
    var acts = [];
    if (noOffers) {
      // Everyone busy: a tradie finishing a job in the next few minutes changes the answer, so trying again is
      // worth it. Nobody online at all: it isn't, so lead with booking a time.
      if (cause !== "none_online") acts.push('<button class="btn btn-primary" id="try-again">Try again now</button>');
      acts.push('<button class="btn ' + (cause === "none_online" ? "btn-primary" : "btn-secondary") + '" id="try-sched">Book a time instead</button>');
      acts.push('<button class="btn btn-secondary" id="try-later">Ask for later today</button>');
    }
    // A visit nobody could get into leaves a credit. Lead with it: it is the only reason they'd come back.
    var ra = state.job && state.job.reattempt;
    if (ra) acts.unshift('<button class="btn btn-primary" id="try-return">Book a return visit, ' + money(ra.credit) + ' off</button>');
    acts.push('<button class="btn btn-secondary" id="restart">Back to start</button>');
    $("#final-actions").innerHTML = acts.join("");
    var tip = noOffers && SAFETY[state.trade];
    $("#final-sub").innerHTML = esc(sub) + (tip ? '<br><br><b>In the meantime:</b> ' + esc(tip) : "");
    go("final", { replace: true });
  }
  document.addEventListener("click", function (e) {
    var id = e.target.id;
    if (id === "try-return") {
      var ra = (state.job && state.job.reattempt) || {};
      var tr = state.job && state.job.trade;
      if (unwatch) unwatch();
      state.history = []; state.jobId = null;
      if (tr) pickTrade(tr);
      offerSchedule("Pick a day and a window. Your " + money(ra.credit || 0) + " credit comes off at the end.");
      return;
    }
    if (id === "restart" || id === "try-later" || id === "try-again" || id === "try-sched") {
      state.history = []; if (unwatch) unwatch();
      if (id === "try-later" || id === "try-again") {
        pickTrade(state.trade);
        var r = $('input[name="when"][value="' + (id === "try-again" ? "now" : "today") + '"]');
        if (r) { r.checked = true; $("#sched").hidden = true; }
        return;
      }
      if (id === "try-sched") { pickTrade(state.trade); offerSchedule("Pick a day and an arrival window."); return; }
      go("home", { replace: true });
    }
  });

  // ---------- misc ----------
  $("#cancel-req").addEventListener("click", function () { Promise.resolve(api.cancelJob(state.jobId)).catch(function (e) { toast("Not cancelled", e.message); }); });
  // Cancelling a booked job: state the fee (or that it's free) before anything is charged.
  $("#cancel-job").addEventListener("click", function () {
    var t = window.TT_cancelTerms(state.job);
    if (t.fee === null) return;
    state.cancelFee = t.fee;
    $("#cx-h").textContent = t.fee ? "Cancel for " + money(t.fee) + "?" : "Cancel for free?";
    $("#cx-why").textContent = t.why + (t.fee ? " You won't pay the " + money(window.TT_total(state.job.call_out)) + " total. Most of the fee goes to " + state.job.tradie.name + " for their time." : " You won't be charged.");
    $("#cx-go").textContent = t.fee ? "Cancel and pay " + money(t.fee) : "Cancel job";
    $("#cancel-box").hidden = false; this.hidden = true;
    $("#cancel-box").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  $("#cx-keep").addEventListener("click", function () { $("#cancel-box").hidden = true; $("#cancel-job").hidden = false; });
  $("#cx-go").addEventListener("click", function () { $("#cancel-box").hidden = true; Promise.resolve(api.cancelJob(state.jobId, state.cancelFee || 0)).catch(function (e) { toast("Not cancelled", e.message); }); });
  $("#ff").addEventListener("click", function () { api.fastForward(state.jobId); });
  $("#hb").addEventListener("click", function () { api.handBack(state.jobId); });
  document.addEventListener("click", function (e) {
    var a = e.target.closest("[data-act]"); if (!a) return;
    if (a.getAttribute("data-act") === "msg") openChat(); else placeCall();
  });

  // ---------- messages and calls with the tradie (through InaSec: numbers stay private) ----------
  var chat = { stop: null, seen: 0, list: [], jobId: null, info: {} };
  function watchChat(job) {
    if (chat.jobId === job.id && chat.stop) return;
    if (chat.stop) chat.stop();
    chat.jobId = job.id; chat.list = []; chat.seen = +(sessionGet("wr_chat_seen_" + job.id) || 0);
    var load = function () { return Promise.resolve(api.messages(job.id)).then(drawChat).catch(function () {}); };
    chat.stop = window.TT_live && LIVE ? TT_live.every(5000, load) : (load(), (function () { var t = setInterval(load, 3000); return function () { clearInterval(t); }; })());
  }
  function sessionGet(k) { try { return sessionStorage.getItem(k); } catch (_) { return null; } }
  function sessionSet(k, v) { try { sessionStorage.setItem(k, v); } catch (_) {} }
  function drawChat(r) {
    if (!r) return;
    chat.info = r; var list = r.messages || [], t = (state.job && state.job.tradie) || {};
    var fresh = list.length !== chat.list.length; chat.list = list;
    if (current() === "chat") { chat.seen = list.length; sessionSet("wr_chat_seen_" + chat.jobId, String(chat.seen)); }
    var unread = list.slice(chat.seen).filter(function (m) { return m.from !== "customer"; }).length;
    $("#msg-badge").hidden = !unread; $("#msg-badge").textContent = unread;
    if (unread && fresh) { var m = list[list.length - 1]; if (m.from === "tradie") toast("Message from " + (t.name || "your tradie"), m.body); }
    $("#chat-title").textContent = t.name ? "Message " + t.name : "Messages";
    $("#chat-note").textContent = r.open === false ? "Messages for this job have closed." : "Your number stays private. " + (t.name || "They") + " also gets your message as a text" + (r.texts_reply ? " and can reply by text." : ".");
    $("#chat-form").hidden = r.open === false;
    if (!fresh && $("#chat-list").childElementCount) return;
    $("#chat-list").innerHTML = list.length ? list.map(function (m) {
      var cls = m.from === "customer" ? "me" : m.from === "system" ? "sys" : "them";
      return '<div class="bubble ' + cls + '">' + esc(m.body) + "<time>" + time(m.at) + (m.via === "sms" ? " · by text" : "") + "</time></div>";
    }).join("") : '<p class="chat-empty">Say hello, share a gate code, or tell ' + esc(t.name || "your tradie") + " anything they should know before they arrive.</p>";
    var sc = $("#chat-list"); sc.scrollTop = sc.scrollHeight;
  }
  function openChat() {
    if (!state.jobId) return toast("No tradie booked yet", "You can message them once you've booked.");
    go("chat");
    chat.seen = chat.list.length; sessionSet("wr_chat_seen_" + chat.jobId, String(chat.seen)); $("#msg-badge").hidden = true;
    $("#chat-list").innerHTML = ""; drawChat(chat.info.messages ? chat.info : { messages: chat.list });
    Promise.resolve(api.messages(state.jobId)).then(drawChat).catch(function () {});
    setTimeout(function () { $("#chat-in").focus(); }, 50);
  }
  $("#chat-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var v = $("#chat-in").value.trim(), b = $("#chat-send"); if (!v) return;
    b.disabled = true;
    Promise.resolve(api.sendMessage(state.jobId, v)).then(function (r) { $("#chat-in").value = ""; $("#chat-list").innerHTML = ""; drawChat(r); })
      .catch(function (err) { toast("Not sent", err.message); }).then(function () { b.disabled = false; $("#chat-in").focus(); });
  });
  function placeCall() {
    var t = (state.job && state.job.tradie) || {};
    if (!state.jobId) return;
    Promise.resolve(api.call(state.jobId)).then(function (r) { toast("Calling " + (t.name || "your tradie"), (r && r.message) || "Your number stays private."); })
      .catch(function (err) {
        if (err.code === "calls_off") { toast("Message " + (t.name || "your tradie") + " instead", "Calling through the app is coming soon. Messages reach them as a text."); openChat(); }
        else toast("Call didn't connect", err.message);
      });
  }
  $("#chat-call").addEventListener("click", placeCall);

  // ---------- deep links: #plumber, #demo-offers, #demo-track, #demo-close, #demo-confirm, #demo-handback, #demo-none ----------
  function route() {
    var h = (location.hash || "").slice(1);
    if (!h) return;
    if (C.trades.some(function (t) { return t.id === h; })) { chooseTile(h); pickTrade(h); return; }
    if (h === "chat" && state.jobId) { openChat(); return; }
    var m = h.match(/^demo-(offers|track|close|confirm|handback|none)$/);
    if (!m) return;
    var target = { offers: "offers", track: "on_way", close: "close_by", confirm: "completed", handback: "handback", none: "no_offers" }[m[1]];
    state.trade = "plumber"; seen = {};
    api.seed("plumber", target).then(function (id) { watch(id); });
  }
  window.addEventListener("hashchange", route);
  if (LIVE) {
    // Real bookings: no example values, and pick up a job already in progress on this phone.
    ["#addr", "#access", "#name", "#mobile"].forEach(function (s) { $(s).value = ""; });
    $("#addr").value = carriedAddress();
    $("#cancel-box").hidden = true;
    api.ready().then(function () { return api.current(); }).then(function (job) { if (job) { watch(job.id); } else route(); }).catch(function () { route(); });
  } else route();
})();
