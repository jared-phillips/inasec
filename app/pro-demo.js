/* InaSec Pro: tradie app prototype. Each action POSTs to the Apps Script web app (endpoints.offer / endpoints.jobStatus),
   which updates the Jobs row in the Ops sheet (Apps Script). */
(function () {
  var C = window.TT_CONFIG, R = C.rules, F = C.fees;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>';
  var st = { online: false, timer: null, cd: null, eta: 30, status: null, jobId: null, arriveBy: 0, earned: 0, jobs: 0, callOut: 0 };

  function go(name) { $$(".screen").forEach(function (s) { s.hidden = s.getAttribute("data-screen") !== name; }); var sc = document.querySelector('[data-screen="' + name + '"] .scroll'); if (sc) sc.scrollTop = 0; }
  function money(n) { return "$" + Number(n).toFixed(2); }
  function time(ms) { return new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase(); }
  function toast(t, b) { var el = $("#toast"); $("#toast-t").textContent = t; $("#toast-b").textContent = b || ""; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(function () { el.classList.remove("show"); }, 3200); }
  function post(key, extra) {
    var url = C.endpoints[key], payload = Object.assign({ event: key, job_id: st.jobId, tradie_id: "t1", at: new Date().toISOString() }, extra || {});
    if (!url) { console.info("[InaSec Pro demo] " + key, payload); return; }
    window.TT_send(url, payload).catch(function () { toast("Not sent", "No signal. We'll try again."); });
  }
  $$("[data-grace]").forEach(function (e) { e.textContent = R.lateGraceMin; });

  // Online
  function setOnline(on) {
    st.online = on; $("#online").setAttribute("aria-pressed", on);
    $("#on-h").textContent = on ? "You're online" : "You're offline";
    $("#on-s").textContent = on ? "Plumbing jobs within 12 km" : "Go online to get jobs nearby";
    $("#searching").hidden = !on;
    post("tradieOnline", { online: on });
    clearTimeout(st.timer); if (on) st.timer = setTimeout(offer, 3500);
  }
  $("#online").addEventListener("click", function () { setOnline(!st.online); });
  $("#storm-yes").addEventListener("click", function () { this.textContent = "Added to your plan"; this.disabled = true; toast("Added", "We'll remind you at 5:45pm."); });

  // Offer: pick an arrival time. The price is the job's (plumber, priced for the time of day it was asked for).
  var ETAS = [20, 30, 45, 60, 90, 120];
  var DEMO_PRICE = window.TT_quote("plumber", Date.now());
  $("#eta-pick").innerHTML = ETAS.map(function (m) {
    return '<label><input type="radio" name="eta" value="' + m + '"' + (m === 30 ? " checked" : "") + '><b>' + (m < 60 ? m + " min" : (m / 60) + (m === 60 ? " hr" : " hrs")) + "</b><span>" + money(DEMO_PRICE.price).replace(".00", "") + " call-out</span></label>";
  }).join("");
  function drawEarn() {
    st.eta = +(document.querySelector('input[name="eta"]:checked') || {}).value || 30;
    var t = { price: DEMO_PRICE.price, label: DEMO_PRICE.label + " rate" }, share = t.price * F.platformShare;
    st.callOut = t.price;
    $("#earn").innerHTML =
      '<div class="line"><span>Customer pays call-out<small>' + t.label + "</small></span><span class=\"amt\">" + money(t.price) + "</span></div>" +
      '<div class="line"><span>InaSec share</span><span class="amt">-' + money(share) + "</span></div>" +
      '<div class="line total"><span>You get</span><span class="amt">' + money(t.price - share) + "</span></div>";
  }
  $("#eta-pick").addEventListener("change", drawEarn); drawEarn();

  function offer() {
    if (!st.online) return;
    go("offer"); var n = R.offerWindowSec;
    var fmt = function (s) { return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); };
    $("#cd-n").textContent = fmt(n); $("#cd").style.setProperty("--p", 1);
    clearInterval(st.cd);
    st.cd = setInterval(function () {
      n--; $("#cd-n").textContent = fmt(n); $("#cd").style.setProperty("--p", n / R.offerWindowSec);
      if (n <= 0) { clearInterval(st.cd); go("home"); toast("Job missed", "You're still online."); st.timer = setTimeout(offer, 8000); }
    }, 1000);
  }
  $("#pass").addEventListener("click", function () { clearInterval(st.cd); go("home"); toast("Passed", "You're still online."); st.timer = setTimeout(offer, 8000); });
  $("#send-offer").addEventListener("click", function () {
    var lic = $("#lic").value.trim();
    if (!lic) { toast("Add your licence number", "It's recorded against every job."); $("#lic").focus(); return; }
    clearInterval(st.cd);
    st.jobId = "TT-" + Math.random().toString(36).slice(2, 7).toUpperCase();
    post("offer", { eta_min: st.eta, call_out: st.callOut, licence_number: lic });
    go("sent");
    st.timer = setTimeout(function () { booked(); }, 3500);
  });
  $("#withdraw").addEventListener("click", function () { clearTimeout(st.timer); post("offer", { withdrawn: true }); go("home"); toast("Offer withdrawn", "You're still online."); st.timer = setTimeout(offer, 8000); });

  // Job
  var FLOW = {
    booked:   { btn: "On my way",    next: "on_way",    note: "Jane chose you. Head over when you're ready." },
    on_way:   { btn: "I'm close by", next: "close_by",  note: "Jane can see you're on the way." },
    close_by: { btn: "I've arrived", next: "arrived",   note: "Jane has been told you're close." },
    arrived:  { btn: "Job complete", next: "completed", note: "Agree any repair work directly with Jane." }
  };
  function booked() {
    st.arriveBy = Date.now() + st.eta * 60000;
    $("#job-pill").textContent = st.jobId; $("#j-by").textContent = time(st.arriveBy);
    toast("Jane chose you", "Arrive by " + time(st.arriveBy) + ".");
    setStatus("booked"); go("job");
  }
  function setStatus(s) {
    st.status = s; var f = FLOW[s];
    $("#primary").textContent = f.btn; $("#j-status").textContent = f.note;
    var order = ["on_way", "close_by", "arrived", "completed"], i = order.indexOf(s);
    $$("#steps span").forEach(function (e, k) { e.className = k <= i ? "done" : k === i + 1 ? "on" : ""; });
    var at = { booked: [44, 62], on_way: [178, 105], close_by: [292, 190], arrived: [292, 232] }[s], van = $("#j-van");
    if (van && at) van.setAttribute("transform", "translate(" + at[0] + " " + at[1] + ")");
    $("#j-arrive").hidden = s === "arrived"; $("#cant").hidden = s === "arrived"; $("#no-access").hidden = s !== "arrived";
  }
  $("#primary").addEventListener("click", function () {
    var next = FLOW[st.status].next;
    post("jobStatus", { status: next });
    if (next === "completed") return payout();
    setStatus(next);
  });
  // No access: after waiting and calling through the app, the call-out is still payable (customer terms 6).
  $("#no-access").addEventListener("click", function () {
    var w = (C.cancellation || {}).noAccessWaitMin || 15;
    post("jobStatus", { status: "no_access" });
    toast("Logged", "Wait " + w + " minutes and call Jane through the app. If you still can't get in, you can leave and the call-out is paid.");
  });
  $("#cant").addEventListener("click", function () { post("jobStatus", { status: "handed_back" }); go("home"); toast("Job handed back", "Jane has been told and can choose another tradie."); });
  $$("[data-msg]").forEach(function (b) { b.addEventListener("click", function () {
    toast(b.getAttribute("data-msg") === "nav" ? "Opening Maps" : "Message Jane", b.getAttribute("data-msg") === "nav" ? "" : "Your number stays private.");
  }); });

  function payout() {
    var late = Date.now() > st.arriveBy + R.lateGraceMin * 60000;
    var share = st.callOut * F.platformShare, net = late ? 0 : st.callOut - share;
    $("#pay-id").textContent = st.jobId;
    $("#ontime").textContent = late ? "You arrived more than " + R.lateGraceMin + " minutes late, so the call-out payout is forfeited." : "You arrived on time.";
    $("#pay-lines").innerHTML =
      '<div class="line"><span>Call-out</span><span class="amt">' + money(st.callOut) + "</span></div>" +
      '<div class="line"><span>InaSec share</span><span class="amt">-' + money(share) + "</span></div>" +
      (late ? '<div class="line"><span>Late arrival</span><span class="amt">-' + money(st.callOut - share) + "</span></div>" : "") +
      '<div class="line total"><span>You get</span><span class="amt">' + money(net) + "</span></div>";
    $("#pay-when").textContent = "Paid " + R.payoutDays + " after Jane confirms the job is done. Repair work is paid to you directly by Jane.";
    st.earned += net; st.jobs++; $("#st-earn").textContent = "$" + Math.round(st.earned); $("#st-jobs").textContent = st.jobs;
    go("payout");
  }
  $("#rate").innerHTML = [1, 2, 3, 4, 5].map(function (n) { return '<button aria-label="' + n + ' stars" data-s="' + n + '">' + STAR + "</button>"; }).join("");
  $("#rate").addEventListener("click", function (e) { var b = e.target.closest("[data-s]"); if (!b) return; var s = +b.getAttribute("data-s"); $$("#rate button").forEach(function (x) { x.classList.toggle("on", +x.getAttribute("data-s") <= s); }); });
  $("#back-online").addEventListener("click", function () { go("home"); setOnline(true); });

  // Deep link #offer jumps straight to an incoming job
  if (location.hash === "#offer") { setOnline(true); clearTimeout(st.timer); offer(); }
})();
