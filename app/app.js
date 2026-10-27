/* WizzRepairs customer web-app (prototype). Screens are sections toggled by data-screen. */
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

  // ---------- home ----------
  $("#tiles").innerHTML = C.trades.map(function (t) {
    return '<button class="tile" data-trade="' + t.id + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[t.id] || "") + '</svg><b>' + t.label + "</b></button>";
  }).join("");
  $("#hours-pill").textContent = "Open " + C.hours.label.replace(", every day", "");
  $$("[data-zone]").forEach(function (e) { e.textContent = C.launchZone; });
  $("#tiles").addEventListener("click", function (e) { var b = e.target.closest("[data-trade]"); if (b) pickTrade(b.getAttribute("data-trade")); });

  function pickTrade(id) {
    state.trade = id; var t = trade();
    $("#issue-title").textContent = t.label;
    $("#issues").innerHTML = t.issues.map(function (iss, i) {
      return '<label class="opt"><input type="radio" name="issue" value="' + esc(iss) + '"' + (i === 0 ? " checked" : "") + ">" + esc(iss) + "</label>";
    }).join("") + '<label class="opt"><input type="radio" name="issue" value="Something else">Something else</label>';
    $("#safety").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>' + SAFETY[id] + "</span>";
    go("issue");
  }

  $("#photo-in").addEventListener("change", function (e) {
    var f = e.target.files[0]; if (!f) return;
    var img = document.createElement("img"); img.className = "thumb"; img.alt = "Photo of the problem";
    img.src = URL.createObjectURL(f); $("#photos").insertBefore(img, $("#photos").firstChild);
    state.photos.push(f.name);
  });

  $$("[data-next]").forEach(function (b) { b.addEventListener("click", function () { go(b.getAttribute("data-next")); checkZone(); }); });

  // ---------- details: zone check + waitlist ----------
  function postcode() { var m = $("#addr").value.match(/\b(2\d{3})\b/); return m ? m[1] : null; }
  function checkZone() {
    var pc = postcode(), inside = !pc || C.zonePostcodes.indexOf(pc) > -1;
    $("#outside").hidden = inside; $("#send").disabled = !inside;
    return inside;
  }
  $("#addr").addEventListener("input", checkZone);
  $("#join-waitlist").addEventListener("click", function () {
    var payload = { postcode: postcode(), trade: state.trade, mobile: $("#mobile").value };
    var url = C.endpoints.waitlist;
    if (LIVE) api.waitlist(payload).catch(function () {});
    else if (url) window.TT_send(url, Object.assign({ event: "waitlist" }, payload)).catch(function () {}); else console.info("[WizzRepairs demo] waitlist", payload);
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
      when: ($('input[name="when"]:checked') || {}).value, address: $("#addr").value, access: $("#access").value,
      postcode: postcode(), name: $("#name").value, mobile: $("#mobile").value, alerts: state.alerts
    }).then(function (job) {
      b.disabled = false; watch(job.id); go("offers");
      if (LIVE && state.alerts) api.enableAlerts();
    }).catch(function (e) {
      b.disabled = false;
      if (e.code !== "cancelled") toast(e.code === "outside_zone" ? "Not in your area yet" : e.code === "closed" ? "We're closed right now" : "Request not sent", e.message);
    });
  });
  function watch(id) { if (unwatch) unwatch(); state.jobId = id; unwatch = api.watchJob(id, render); }

  // ---------- render ----------
  function render(job) {
    state.job = job;
    var st = job.status;
    if (st === "requested" || st === "offers") renderOffers(job);
    if (st === "arrived" && job.quote && (job.quote.status === "sent" || job.quote.status === "failed")) renderQuote(job);
    else if (["booked", "on_way", "close_by", "arrived"].indexOf(st) > -1) renderTrack(job);
    if (st === "disputed") toFinal("We're looking into it", "Thanks for telling us. We've held the payment and will contact you shortly.");
    if (st === "completed") toConfirm(job);
    if (st === "cancelled" && job.cancel_fee) toFinal("Job cancelled", "We've charged the " + money(job.cancel_fee) + " cancellation fee instead of the call-out. Most of it goes to " + job.tradie.name + " for their travel time.");
    else if (st === "cancelled" || st === "no_offers") toFinal(S.customer[st].h, S.customer[st].sub, st === "no_offers");
    if (st === "confirmed") toFinal("All done", "Thanks. " + job.tradie.name + " will be paid in " + C.rules.payoutDays + ".");
  }

  function offerCard(o, i, list) {
    var topRated = list.reduce(function (a, b) { return (b.google || 0) > (a.google || 0) ? b : a; }, list[0]);
    var tags = [];
    if (i === 0) tags.push('<span class="tag go">Fastest</span>');
    if (o === topRated && list.length > 1 && o.google) tags.push('<span class="tag">Top rated on Google</span>');
    return '<article class="offer-card' + (i === 0 ? " first" : "") + '">' +
      '<div class="offer-top"><div class="offer-eta"><b>' + esc(o.eta_min) + ' min</b><span>Arrives by ' + time(Date.now() + o.eta_min * 60000) + '</span></div>' +
      '<div class="offer-price"><b>' + money(window.TT_total(o.call_out)) + '</b><span>total</span><span>incl. ' + money(C.fees.booking) + ' booking fee</span></div></div>' +
      (tags.length ? '<div class="tagline">' + tags.join("") + "</div>" : "") +
      '<div class="who-row"><div class="avatar">' + esc(o.initials) + '</div><div><div class="pro-name">' + esc(o.full) + '</div><div class="pro-meta">Licence ' + esc(o.licence) + ", " + esc(o.vehicle) + "</div></div></div>" +
      '<div class="ratings"><div><b>' + (o.rating ? STAR + esc(o.rating) : "New") + '</b><span>WizzRepairs, ' + esc(o.jobs) + ' jobs</span></div><div><b>' + (o.google ? STAR + esc(o.google) : "–") + '</b><span>Google' + (o.google ? ", " + esc(o.googleCount) + " reviews" : "") + "</span></div></div>" +
      '<button class="btn btn-primary" data-choose="' + esc(o.offer_id) + '">Choose ' + esc(o.name) + "</button></article>";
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
    job.offers.forEach(function (o) { alertOnce("offer:" + o.offer_id, job, o); });
    if (job.handed_back) alertOnce("handed_back:" + job.handed_back.offer_id, job, job.handed_back);
  }
  $("#offer-list").addEventListener("click", function (e) {
    var b = e.target.closest("[data-choose]"); if (!b) return;
    var o = state.job.offers.find(function (x) { return x.offer_id === b.getAttribute("data-choose"); });
    state.chosen = o;
    $("#pay-pro").innerHTML = '<div class="avatar">' + esc(o.initials) + '</div><div><div class="pro-name">' + esc(o.full) + '</div><div class="pro-meta">Arrives by ' + time(Date.now() + o.eta_min * 60000) + "</div></div><div></div>";
    $("#pay-tier").textContent = o.tier;
    $("#pay-call").textContent = money(o.call_out); $("#pay-book").textContent = money(C.fees.booking);
    $("#pay-total").textContent = money(window.TT_total(o.call_out));
    var cx = C.cancellation;
    $("#pay-cancel-t").textContent = "Free to cancel until " + o.name + " sets off, in the first " + cx.freeMin + " minutes, or if they're more than " + C.rules.lateGraceMin + " minutes late. After that it's " + money(cx.fee) + ".";
    $("#pay-note").textContent = "We hold " + money(window.TT_total(o.call_out)) + " on your card and charge it when " + o.name + " arrives. If " + o.name + " quotes extra work, you approve and pay for it in the app.";
    $("#book").textContent = "Book " + o.name + " for " + money(window.TT_total(o.call_out));
    go("pay");
    if (LIVE) {
      var el = $("#pay-element"); $("#pay-demo").hidden = true; el.hidden = false; el.innerHTML = '<p class="small muted">Loading secure card form</p>';
      $("#book").disabled = true;
      api.prepareBooking(state.jobId, o.offer_id, el).then(function () { $("#book").disabled = false; })
        .catch(function (e) { el.innerHTML = ""; toast("Can't book right now", e.message); go("offers", { replace: true }); });
    }
  });
  $("#book").addEventListener("click", function () {
    var b = this, label = b.textContent;
    if (LIVE) { b.disabled = true; b.textContent = "Booking"; }
    Promise.resolve(api.chooseOffer(state.jobId, state.chosen.offer_id)).catch(function (e) { toast("Not booked", e.message); })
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
    $("#t-pro").innerHTML = '<div class="avatar">' + esc(t.initials) + '</div><div><div class="pro-name">' + esc(t.full) + '</div><div class="pro-meta">' + STAR + esc(t.rating) + " WizzRepairs, " + esc(t.google) + " Google</div><div class=\"pro-meta\">Licence " + esc(t.licence) + '</div></div><div style="text-align:right"><div class="plate">' + esc(t.plate) + '</div><div class="pro-meta" style="margin-top:6px;justify-content:flex-end">' + esc(t.vehicle) + "</div></div>";
    $("#wait-tip").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg><span>' + WAIT[job.trade] + "</span>";
    $("#wait-tip").hidden = st === "arrived";
    drawTracking(job);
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
  var tmap = null;
  function drawTracking(job) {
    var tk = job.tracking;
    if (!tk) {
      if (tmap) { tmap.destroy(); tmap = null; }
      $("#t-map").hidden = true; $("#t-ago").hidden = true;
      return;
    }
    $("#t-map").hidden = false;
    if (!tmap) {
      tmap = WR_MAP.create($("#t-map"), {
        dest: job.at || null, inPage: true,
        onFail: function () { tmap = null; $("#t-map").hidden = true; }
      });
    }
    if (job.at) tmap.setDest(job.at);
    tmap.setMe({ lat: tk.lat, lng: tk.lng, heading: tk.heading });
    tmap.stale(tk.stale);

    var mins = Math.round(tk.age_sec / 60);
    $("#t-ago").hidden = false;
    $("#t-ago").textContent = tk.stale
      ? (mins < 60 ? "Last seen " + mins + " min ago. Going by their arrival time until they're moving again." : "Going by their arrival time.")
      : (tk.away_m != null && tk.away_m < 1000 ? "About " + (Math.round(tk.away_m / 100) * 100) + " m away" : "Moving now");
  }

  // ---------- quote (live) ----------
  function renderQuote(job) {
    var q = job.quote, t = job.tradie;
    if (current() !== "quote") { go("quote", { replace: true }); alertOnce("quote:" + q.id, job); }
    $("#q-id").textContent = job.id;
    $("#q-h").textContent = q.status === "failed" ? "Your card was declined for this quote" : t.name + " has quoted for extra work";
    $("#q-lines").innerHTML = q.items.map(function (i) { return '<div class="line"><span>' + esc(i.desc) + '</span><span class="amt">' + money(i.amount) + "</span></div>"; }).join("") +
      '<div class="line total"><span>Total</span><span class="amt">' + money(q.total) + "</span></div>";
    $("#q-note").textContent = q.note || "";
    $("#q-approve").textContent = (q.status === "failed" ? "Try again: pay " : "Approve and pay ") + money(q.total);
  }
  function decide(approve, btn) {
    var q = state.job.quote, label = btn.textContent; btn.disabled = true; btn.textContent = approve ? "Paying" : "Declining";
    api.decideQuote(state.jobId, q.id, approve).then(function () { toast(approve ? "Approved and paid" : "Quote declined", approve ? state.job.tradie.name + " can go ahead." : state.job.tradie.name + " has been told."); go("track", { replace: true }); renderTrack(state.job); })
      .catch(function (e) { toast("That didn't go through", e.message); }).then(function () { btn.disabled = false; btn.textContent = label; });
  }
  $("#q-approve").addEventListener("click", function () { decide(true, this); });
  $("#q-decline").addEventListener("click", function () { decide(false, this); });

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
      (job.paid && job.paid.quote ? '<div class="line"><span>Extra work</span><span class="amt">' + money(job.paid.quote) + "</span></div>" : "") +
      '<div class="line total"><span>Charged</span><span class="amt">' + money(window.TT_total(job.call_out) + ((job.paid && job.paid.quote) || 0)) + "</span></div>";
    $("#problem-box").hidden = true; $("#not-done").hidden = false;
    go("confirm", { replace: true });
  }
  $("#stars").innerHTML = [1, 2, 3, 4, 5].map(function (n) { return '<button aria-label="' + n + ' stars" data-s="' + n + '">' + STAR + "</button>"; }).join("");
  $("#stars").addEventListener("click", function (e) {
    var b = e.target.closest("[data-s]"); if (!b) return; state.stars = +b.getAttribute("data-s");
    $$("#stars button").forEach(function (x) { x.classList.toggle("on", +x.getAttribute("data-s") <= state.stars); });
  });
  $("#confirm").addEventListener("click", function () { Promise.resolve(api.confirmJob(state.jobId, state.stars, $("#review").value)).catch(function (e) { toast("Not sent", e.message); }); });
  $("#not-done").addEventListener("click", function () { $("#problem-box").hidden = false; this.hidden = true; $("#problem").focus(); });
  $("#send-problem").addEventListener("click", function () {
    Promise.resolve(api.reportProblem(state.jobId, $("#problem").value)).catch(function (e) { toast("Not sent", e.message); });
    toast("Sent to WizzRepairs", "We'll contact you and hold the payment until it's sorted.");
    $("#problem-box").hidden = true;
  });

  // ---------- final ----------
  function toFinal(h, sub, noOffers) {
    $("#final-h").textContent = h; $("#final-sub").textContent = sub;
    $("#final-actions").innerHTML = (noOffers ? '<button class="btn btn-primary" id="try-later">Book for later today</button>' : "") + '<button class="btn btn-secondary" id="restart">Back to start</button>';
    go("final", { replace: true });
  }
  document.addEventListener("click", function (e) {
    if (e.target.id === "restart" || e.target.id === "try-later") {
      state.history = []; if (unwatch) unwatch();
      if (e.target.id === "try-later") { pickTrade(state.trade); var r = $('input[name="when"][value="today"]'); if (r) r.checked = true; return; }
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
    var t = (state.job && state.job.tradie) || {};
    if (LIVE && t.phone) { location.href = (a.getAttribute("data-act") === "msg" ? "sms:" : "tel:") + t.phone; return; }
    if (a.getAttribute("data-act") === "msg") toast("Message " + t.name, "Your number stays private."); else toast("Calling " + t.name, "Your number stays private.");
  });

  // ---------- deep links: #plumber, #demo-offers, #demo-track, #demo-close, #demo-confirm, #demo-handback, #demo-none ----------
  function route() {
    var h = (location.hash || "").slice(1);
    if (!h) return;
    if (C.trades.some(function (t) { return t.id === h; })) { pickTrade(h); return; }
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
    $("#cancel-box").hidden = true;
    api.ready().then(function () { return api.current(); }).then(function (job) { if (job) { watch(job.id); } else route(); }).catch(function () { route(); });
  } else route();
})();
