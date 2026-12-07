/* InaSec Pro: the production tradie app. Talks to /api/v1 (api/v1.js) through TT_live (lib/live.js). */
(function () {
  var C = window.TT_CONFIG, L = window.TT_live, R = C.rules, W = window.WR_TRACK;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>';
  var DAYS = [["mon", "M"], ["tue", "T"], ["wed", "W"], ["thu", "T"], ["fri", "F"], ["sat", "S"], ["sun", "S"]];
  var st = { me: null, feed: null, offer: null, eta: 30, lastJob: null, stopPoll: null, ticker: null, rated: 0, docsRef: null, uploads: {} };

  // ---------------------------------------------------------------- helpers
  function go(name) {
    $$(".screen").forEach(function (s) { s.hidden = s.getAttribute("data-screen") !== name; });
    var sc = $('[data-screen="' + name + '"] .scroll'); if (sc) sc.scrollTop = 0;
  }
  function cur() { var s = $$(".screen").find(function (x) { return !x.hidden; }); return s && s.getAttribute("data-screen"); }
  function money(n) { return "$" + Number(n || 0).toFixed(2); }
  function whole(n) { return "$" + Math.round(Number(n || 0)).toLocaleString("en-AU"); }
  function time(ms) { return ms ? new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase() : ""; }
  function dateShort(ms) { return ms ? new Date(ms).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : ""; }
  function esc(s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function toast(t, b) { var el = $("#toast"); $("#toast-t").textContent = t; $("#toast-b").textContent = b || ""; el.classList.add("show"); clearTimeout(el._t); el._t = setTimeout(function () { el.classList.remove("show"); }, 3800); }
  function oops(e) { toast("That didn't work", e && e.message); }
  function trade(id) { return C.trades.find(function (t) { return t.id === id; }) || { label: id }; }
  // What the tradie receives comes from the server (their own fee card), never worked out here.
  // localStorage can be missing or throw (private browsing); the app works without it.
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { return null; } }
  function busy(btn, on, label) { if (!btn) return; if (on) { btn._t = btn.textContent; btn.disabled = true; btn.textContent = label || "Working"; } else { btn.disabled = false; if (btn._t) btn.textContent = btn._t; } }
  $$("[data-grace]").forEach(function (e) { e.textContent = R.lateGraceMin; });
  $$("[data-zone]").forEach(function (e) { e.textContent = C.launchZone; });
  $$("[data-mail]").forEach(function (a) { a.href = "mailto:tradies@" + C.domain; a.textContent = "tradies@" + C.domain; });

  // ---------------------------------------------------------------- boot
  function boot() {
    go("loading");
    L.init().then(function (u) { if (!u) return go("welcome"); return loadMe(); })
      .catch(function (e) { $("#load-msg").textContent = e.message; });
  }
  $("#signin").addEventListener("click", function () { L.signIn({ title: "Sign in or apply", sub: "Use the mobile you'll take jobs on. We'll text you a code." }).then(loadMe).catch(function (e) { if (e.code !== "cancelled") oops(e); }); });
  $$("[data-signout]").forEach(function (b) { b.addEventListener("click", function () { stopPolling(); L.signOut().then(function () { st.me = null; go("welcome"); }); }); });

  function loadMe() {
    return L.http("GET", "tradie/me").then(function (me) { st.me = me; route(); }).catch(oops);
  }

  // Ready to take jobs: approved by our team and Stripe can pay them.
  function ready(t) { return t.status === "active" && t.payouts_enabled; }
  function blocked(t) { return ["rejected", "suspended", "left"].indexOf(t.status) > -1; }
  // Setup is skippable: once a tradie says "go to my account" they land on Jobs and finish setup from there.
  function skipped(t) { return t.status === "active" || st.skipSetup || store("pro.setupSkipped." + t.id) === "1"; }

  function route() {
    var t = st.me && st.me.tradie;
    if (!t) return startApply();
    if (blocked(t) || !skipped(t)) { showPending(); if (!blocked(t)) watchSetup(); return; }
    drawMe();
    // No point hunting for offers they can't accept yet; watch for approval and payouts instead.
    if (ready(t)) startPolling(); else watchSetup();
    var h = location.hash.slice(1);
    if (h === "earnings") return openEarnings();
    if (h === "profile") return openProfile();
    go("home");
  }

  // ---------------------------------------------------------------- apply
  var apStep = 0, apPanels = $$(".ap-panel");
  function startApply() {
    // Document folders are made by the server when the first file is uploaded (signed in), never by the browser.
    $("#ap-trades").innerHTML = C.trades.map(function (t) { return '<label><input type="checkbox" name="trades" value="' + t.id + '">' + t.label + "</label>"; }).join("");
    $("#ap-postcodes").innerHTML = C.zonePostcodes.map(function (p) { return '<label><input type="checkbox" name="postcodes" value="' + p + '" checked>' + p + "</label>"; }).join("");
    $("#ap-days").innerHTML = DAYS.map(function (d, i) { return '<label><input type="checkbox" name="work_days" value="' + d[0] + '"' + (i < 5 ? " checked" : "") + ">" + d[1] + "</label>"; }).join("");
    apShow(apFill(st.me && st.me.draft)); go("apply");
  }

  // Put a part-finished application back on the form. Returns the step to resume at.
  function apFill(draft) {
    if (!draft || !draft.data) return 0;
    var d = draft.data, form = $("#ap-form");
    Object.keys(d).forEach(function (k) {
      var v = d[k], boxes = $$('[name="' + k + '"]', form);
      if (Array.isArray(v)) return boxes.forEach(function (el) { el.checked = v.indexOf(el.value) > -1; });
      var el = boxes[0];
      if (el && el.type !== "checkbox") el.value = v;
    });
    $("#ap-team").dispatchEvent(new Event("change")); // the workers-comp panel follows team size
    return Math.max(0, Math.min(3, draft.step || 0));
  }

  // Everything typed so far. The server keeps only the fields it recognises, and never the agreements.
  function apCollect() {
    var fd = new FormData($("#ap-form")), data = { trades: [], postcodes: [], work_days: [] };
    fd.forEach(function (v, k) { if (Array.isArray(data[k])) data[k].push(v); else data[k] = v; });
    return data;
  }
  function apSaveDraft(step) { return L.http("PUT", "tradie/draft", { data: apCollect(), step: step }); }
  function apShow(i) {
    apStep = i;
    apPanels.forEach(function (p, k) { p.hidden = k !== i; });
    $$(".progress4 i").forEach(function (b, k) { b.classList.toggle("on", k <= i); });
    $("#ap-step").textContent = (i + 1) + " of 4";
    $("#ap-back").style.visibility = i ? "visible" : "hidden";
    $("#ap-next").textContent = i === 3 ? "Send application" : "Continue";
    $("#ap-err").textContent = ""; $("#ap-form").scrollTop = 0;
  }
  function apValid(panel) {
    if (panel.querySelector("#ap-trades") && !panel.querySelector("#ap-trades input:checked")) return "Choose at least one trade.";
    var abn = panel.querySelector('[name="abn"]');
    if (abn && abn.value.replace(/\s/g, "").length !== 11) return "An ABN is 11 digits.";
    var bad = $$("[required]", panel).find(function (el) { if (el.closest("[hidden]") && el.closest("[hidden]") !== panel) return false; return el.type === "checkbox" ? !el.checked : !String(el.value).trim(); });
    if (bad) { bad.focus(); return "Add " + (bad.getAttribute("data-label") || "this") + " to continue."; }
    if (panel.getAttribute("data-step") === "2" && (!st.uploads.licence || !st.uploads.insurance || !st.uploads.id)) return "Upload your licence, certificate of currency and photo ID.";
    return null;
  }
  $("#ap-team").addEventListener("change", function () { $("#ap-wc").hidden = this.value === "Just me"; });
  $("#ap-later").addEventListener("click", function () {
    var b = this; $("#ap-err").textContent = ""; busy(b, true, "Saving");
    apSaveDraft(apStep).then(function () { return L.http("GET", "tradie/me"); }).then(function (me) {
      st.me = me;
      $("#signin").textContent = "Finish your application";
      go("welcome");
      toast("Saved", "Come back any time and pick up where you left off.");
    }).catch(function (e) { $("#ap-err").textContent = e.message; })
      .then(function () { busy(b, false); });
  });
  $("#ap-back").addEventListener("click", function () { if (apStep) apShow(apStep - 1); });
  $("#ap-next").addEventListener("click", function () {
    var err = apValid(apPanels[apStep]);
    if (err) { $("#ap-err").textContent = err; return; }
    if (apStep < 3) { apSaveDraft(apStep + 1).catch(function () {}); return apShow(apStep + 1); }
    var fd = new FormData($("#ap-form")), data = { trades: [], postcodes: [], work_days: [] };
    fd.forEach(function (v, k) { if (Array.isArray(data[k])) data[k].push(v); else data[k] = v; });
    ["terms", "code_of_conduct", "on_platform"].forEach(function (k) { data[k] = !!data[k]; });
    if (data.postcodes.length === C.zonePostcodes.length) data.postcodes = [];
    data.docs_received = Object.keys(st.uploads);
    var b = this; busy(b, true, "Sending");
    L.http("POST", "tradie/apply", data).then(function (me) {
      st.me = me; toast("Application sent", "We're checking your ABN and licence now."); route();
    }).catch(function (e) { $("#ap-err").textContent = e.message; }).then(function () { busy(b, false); });
  });

  // Documents go straight to private storage with a one-time link (api/upload-url.js). Only the fact that they arrived is saved.
  document.addEventListener("change", function (e) {
    var inp = e.target; if (inp.type !== "file") return;
    var row = inp.closest(".upload-row"), f = inp.files[0]; if (!row || !f) return;
    var kind = row.getAttribute("data-kind"), small = row.querySelector("small");
    if (f.size > 10 * 1024 * 1024) { small.textContent = "That file is over 10 MB. Try a photo."; inp.value = ""; return; }
    small.textContent = "Uploading " + f.name;
    Promise.resolve(L.token()).then(function (tk) {
      return fetch(C.endpoints.uploadUrl, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + tk }, body: JSON.stringify({ kind: kind, type: f.type, size: f.size }) });
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "upload refused"); return j; }); })
      .then(function (j) { return fetch(j.url, { method: "PUT", headers: { "Content-Type": f.type }, body: f }); })
      .then(function (r) {
        if (!r.ok) throw new Error("upload failed");
        st.uploads[kind] = true; row.classList.add("done"); small.textContent = "Uploaded securely";
        if (st.me && st.me.tradie) {
          var have = (st.me.tradie.docs_received || []).concat(kind).filter(function (v, i, a) { return a.indexOf(v) === i; });
          return L.http("PATCH", "tradie/me", { docs_received: have }).then(function (me) { st.me = me; });
        }
      }).catch(function (err) { small.textContent = "Didn't upload: " + err.message + ". Try again."; inp.value = ""; });
  });

  // ---------------------------------------------------------------- pending / setup checklist
  function showPending() {
    var t = st.me.tradie, docs = t.docs_received || [];
    var item = function (done, h, s, warn) { return '<li class="' + (done ? "done" : warn ? "warn" : "") + '"><i></i><span>' + h + (s ? "<small>" + s + "</small>" : "") + "</span></li>"; };
    var items = [
      item(true, "Application received", "We've got your details."),
      item(t.verified, "ABN and licence checked", t.verified ? "Both current." : "Our team checks these. Nothing for you to do."),
      item(docs.indexOf("licence") > -1 && docs.indexOf("insurance") > -1 && docs.indexOf("id") > -1, "Documents uploaded", "Licence, certificate of currency and photo ID."),
      item(t.status === "active", "Approved by our team", t.status === "active" ? "You're approved." : "We review your application, usually within one business day."),
      item(t.payouts_enabled, "Payouts set up", t.payouts_enabled ? "We can pay you." : "Takes about 5 minutes with Stripe, our payments partner.")
    ];
    $("#pd-list").innerHTML = items.join("");
    var acts = [];
    $("#pd-h").textContent = t.status === "active" ? "Finish setting up" : "Thanks, you're nearly there";
    $("#pd-sub").textContent = "Finish these steps and you can start taking jobs. You can skip for now and come back any time.";
    if (t.status === "rejected") { $("#pd-h").textContent = "We can't approve your application right now"; $("#pd-sub").textContent = "We've emailed you the reasons. Reply to that email if anything has changed."; }
    else if (t.status === "suspended") { $("#pd-h").textContent = "Your account is paused"; $("#pd-sub").textContent = "Contact us to sort it out."; }
    if (!t.payouts_enabled && !blocked(t)) acts.push('<button class="btn btn-primary" id="pd-payouts" data-payouts>' + (t.has_stripe ? "Finish setting up payouts" : "Set up payouts") + "</button>");
    var missing = ["licence", "insurance", "id"].filter(function (k) { return docs.indexOf(k) < 0; });
    if (missing.length && t.status !== "rejected") {
      st.docsRef = t.docs_ref;
      acts.push(missing.map(function (k) { return '<div class="upload-row" data-kind="' + k + '"><span><b>' + { licence: "Copy of licence", insurance: "Certificate of currency", id: "Photo ID" }[k] + "</b><small>Photo or PDF</small></span><label class=\"btn btn-secondary btn-sm\">Upload<input type=\"file\" accept=\"image/*,.pdf\" hidden></label></div>"; }).join(""));
    }
    // The onboarding call is optional: offered, never required.
    if (t.status !== "active" && !blocked(t) && C.bookingPageUrl) acts.push('<a class="btn btn-secondary" href="' + esc(C.bookingPageUrl) + '" target="_blank" rel="noopener">Book a quick call (optional)</a>' +
      '<p class="small muted" style="margin:-2px 0 0;text-align:center">Questions? 15 minutes with our team. You don\'t need a call to be approved.</p>');
    if (!blocked(t)) acts.push('<button class="btn btn-primary" id="pd-skip">' + (ready(t) ? "Go to my account" : "Skip for now, go to my account") + "</button>");
    acts.push('<button class="btn btn-secondary" id="pd-refresh">Check again</button>');
    $("#pd-actions").innerHTML = acts.join("");
    st.pdKey = t.status + "|" + t.payouts_enabled + "|" + t.verified + "|" + docs.join(",");
    go("pending");
  }
  document.addEventListener("click", function (e) {
    var payouts = e.target.closest && e.target.closest("[data-payouts]");
    if (payouts) {
      busy(payouts, true, "Opening Stripe");
      L.http("POST", "tradie/payouts/setup").then(function (r) { location.href = r.url; }).catch(function (err) { busy(payouts, false); oops(err); });
    }
    if (e.target.id === "pd-skip") { var t = st.me.tradie; st.skipSetup = true; store("pro.setupSkipped." + t.id, "1"); stopPolling(); location.hash = ""; route(); }
    if (e.target.closest && e.target.closest("#setup-nudge")) { stopPolling(); showPending(); watchSetup(); }
    if (e.target.id === "pd-refresh") { busy(e.target, true, "Checking"); L.http("GET", "tradie/payouts/status").then(function (me) { st.me = me; route(); }).catch(oops); }
  });

  // ---------------------------------------------------------------- home + polling
  // Banners keep their icon; busy() can flatten a button to plain text, so rebuild the whole thing.
  var ICONS = {};
  ["#payouts-nudge", "#setup-nudge"].forEach(function (id) { var i = $(id + " svg"); ICONS[id] = i ? i.outerHTML : ""; });
  function banner(id, h, body) { var b = $(id); b.disabled = false; b._t = null; b.innerHTML = ICONS[id] + "<span><b>" + esc(h) + "</b>" + esc(body) + "</span>"; }
  function drawMe() {
    var t = st.me.tradie, s = st.me.stats || {}, needPayouts = !t.payouts_enabled, approved = t.status === "active";
    $("#me-init").textContent = (t.first_name[0] || "") + (t.last_name[0] || "");
    $("#st-today").textContent = whole(s.today); $("#st-pending").textContent = whole(s.pending); $("#st-ontime").textContent = (s.on_time || 100) + "%";
    // One thing to do at a time: until they can be paid, that's the only ask on this screen.
    $("#payouts-nudge").hidden = !needPayouts;
    banner("#payouts-nudge", t.has_stripe ? "Finish setting up payouts" : "Set up payouts",
      approved ? "You're approved. Add your bank details and you can start taking jobs." : "Takes about 5 minutes with Stripe, our payments partner.");
    $("#setup-nudge").hidden = approved;
    banner("#setup-nudge", "Waiting on approval", "We're reviewing your application and will let you know when you're approved. See your checklist.");
    // iPhones only allow web push once the app is on the home screen, so say how instead of hiding the ask.
    var iosTab = /iP(hone|ad|od)/.test(navigator.userAgent) && !(window.navigator.standalone || (window.matchMedia && matchMedia("(display-mode: standalone)").matches));
    $("#push-nudge").hidden = needPayouts || L.pushState() === "granted" || (L.pushState() === "unsupported" && !iosTab);
    if (iosTab && L.pushState() === "unsupported") $("#push-nudge span").innerHTML = "<b>Get job alerts on your iPhone</b>Tap Share, then \"Add to Home Screen\". Open InaSec Pro from there and turn alerts on.";
    $("#online").disabled = !ready(t);
    if (!approved) { $("#on-h").textContent = "Not approved yet"; $("#on-s").textContent = needPayouts ? "Set up payouts while we review your application" : "You can go online once we've approved you"; }
    else if (needPayouts) { $("#on-h").textContent = "Almost there"; $("#on-s").textContent = "Set up payouts to start taking jobs"; }
  }
  $("#push-nudge").addEventListener("click", function () { if (L.pushState() === "unsupported") return; L.enablePush().then(function (r) { if (r === "on") { toast("Job alerts on", "We'll ping you when a job comes in."); } else if (r === "denied") toast("Alerts are blocked", "Turn on notifications for this site in your phone settings."); drawMe(); }); });

  function startPolling() { if (st.stopPoll) return; st.stopPoll = L.every(5000, poll); if (!st.ticker) st.ticker = setInterval(tick, 1000); }
  // Stripe onboarding finishes in a browser tab we don't control, and a tradie may well come back
  // to this screen rather than through the return link. Watch for it so the portal unlocks itself.
  // Same for approval, which our team does from the ops sheet.
  function watchSetup() {
    if (st.stopPoll) return;
    st.stopPoll = L.every(8000, function () {
      var on = cur();
      if (on !== "home" && on !== "pending") return null;
      return L.http("GET", "tradie/payouts/status").then(function (me) {
        var wasReady = st.me.tradie && ready(st.me.tradie);
        st.me = me;
        var t = me.tradie;
        if (!t) return;
        if (ready(t) && !wasReady) { stopPolling(); toast("You're all set", "Go online to start getting jobs."); if (cur() === "pending") { st.skipSetup = true; } route(); return; }
        if (cur() === "home") drawMe();
        // Only redraw the checklist when something changed, so a file picker in use isn't wiped.
        else if (cur() === "pending" && st.pdKey !== t.status + "|" + t.payouts_enabled + "|" + t.verified + "|" + (t.docs_received || []).join(",")) showPending();
      }).catch(function (e) { if (e.code === "sign_in") { stopPolling(); go("welcome"); } });
    });
  }
  function stopPolling() { if (st.stopPoll) st.stopPoll(); st.stopPoll = null; }
  function poll() {
    if (["home", "offer", "job", "chat"].indexOf(cur()) < 0) return null;
    return L.http("GET", "tradie/feed").then(render).catch(function (e) { if (e.code === "sign_in") { stopPolling(); go("welcome"); } });
  }

  function render(f) {
    var prev = st.feed; st.feed = f;
    setOnlineUi(f.online);
    // Newly booked: jump to the job
    if (f.job && (!prev || !prev.job || prev.job.id !== f.job.id) && f.job.status === "booked" && cur() !== "job") { toast((f.job.customer_name || "The customer") + " chose you", "Arrive by " + time(f.job.arrive_by) + "."); openJob(); }
    if (cur() === "job" && f.job) drawJob(f.job);
    if (cur() === "job" && !f.job && st.lastJob) { // job left the active states: cancelled or completed elsewhere
      if (st.lastJob.status !== "completed") { toast("Job closed", "The customer cancelled or the job was closed."); go("home"); }
    }
    if (f.job) st.lastJob = f.job;
    // Current job card
    var cj = $("#cur-job");
    cj.hidden = !f.job;
    if (f.job) cj.innerHTML = "<small>Current job · " + esc(f.job.id) + "</small><b>" + esc(f.job.issue) + "</b><span>" + esc(f.job.address || f.job.suburb) + "</span><small>" + statusWord(f.job.status) + (f.job.arrive_by && f.job.status !== "arrived" ? " · arrive by " + time(f.job.arrive_by) : "") + "</small>";
    // Offers
    $("#offers-box").hidden = !f.offers.length;
    $("#offers").innerHTML = f.offers.map(function (o) {
      return '<button class="offer-row" data-offer="' + o.id + '"><span class="top"><b>' + esc(o.issue) + '</b><span class="cdown" data-exp="' + o.expires_at + '"></span></span>' +
        '<span class="muted small">' + esc(trade(o.trade).label) + ", " + esc(o.suburb) + (o.window ? " · " + windowText(o.window) : o.when === "today" ? " · later today" : "") + "</span></button>";
    }).join("");
    if (f.offers.length && prev && prev.offers && f.offers.some(function (o) { return !prev.offers.some(function (p) { return p.id === o.id; }); })) { try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (_) {} }
    $("#searching").hidden = !f.online || !!f.job || f.offers.length > 0;
    // Sent
    $("#sent-box").hidden = !f.sent.length;
    $("#sent").innerHTML = f.sent.map(function (s) { return '<div class="line"><span>' + esc(s.issue) + "<small>" + esc(s.suburb) + " · " + s.eta_min + ' min · you get ' + money(s.you_get) + '</small></span><button class="link" data-withdraw="' + s.job_id + '">Withdraw</button></div>'; }).join("");
    // Waiting on customers
    $("#wait-box").hidden = !f.waiting.length;
    $("#waiting").innerHTML = f.waiting.map(function (j) { return '<div class="line"><span>' + esc(j.issue) + "<small>" + esc(j.suburb) + (j.status === "disputed" ? " · customer reported a problem, we'll be in touch" : " · waiting for the customer to confirm") + '</small></span><span class="amt">' + money(j.you_get) + "</span></div>"; }).join("");
    tick();
    // Offer screen: job taken or closed
    if (cur() === "offer" && st.offer && !f.offers.some(function (o) { return o.id === st.offer.id; })) { go("home"); toast("Job no longer available", "Another tradie filled it or it closed."); }
  }
  function statusWord(s) { return { booked: "Booked, head over when ready", on_way: "On your way", close_by: "Close by", arrived: "On site" }[s] || s; }
  function tick() {
    $$("[data-exp]").forEach(function (el) { var left = Math.max(0, Math.round((+el.getAttribute("data-exp") - Date.now()) / 1000)); el.textContent = Math.floor(left / 60) + ":" + ("0" + (left % 60)).slice(-2); });
    if (cur() === "offer" && st.offer) {
      var left = Math.max(0, Math.round((st.offer.expires_at - Date.now()) / 1000));
      $("#cd-n").textContent = Math.floor(left / 60) + ":" + ("0" + (left % 60)).slice(-2);
      $("#cd").style.setProperty("--p", Math.min(1, left / R.offerWindowSec));
      if (left <= 0) { st.offer = null; go("home"); toast("Time's up", "You're still online."); }
    }
  }

  function setOnlineUi(on) {
    $("#online").setAttribute("aria-pressed", !!on);
    $("#on-h").textContent = on ? "You're online" : "You're offline";
    var t = st.me && st.me.tradie;
    $("#on-s").textContent = on ? (t ? t.trades.map(function (x) { return trade(x).label; }).join(", ") + " jobs in your area" : "") : "Go online to get jobs nearby";
  }
  $("#online").addEventListener("click", function () {
    var on = this.getAttribute("aria-pressed") !== "true";
    L.http("POST", "tradie/online", { online: on }).then(function (f) {
      render(f);
      if (on && L.pushState() === "default") L.enablePush().then(drawMe);
      toast(on ? "You're online" : "You're offline", on ? "Keep your phone handy." : "You won't get new jobs.");
    }).catch(oops);
  });

  document.addEventListener("click", function (e) {
    var w = e.target.closest("[data-withdraw]");
    if (w) L.http("POST", "tradie/offers/" + w.getAttribute("data-withdraw") + "/withdraw").then(poll).then(function () { toast("Offer withdrawn", "You're still online."); }).catch(oops);
    var o = e.target.closest("[data-offer]");
    if (o) openOffer(o.getAttribute("data-offer"));
    if (e.target.closest("#cur-job")) openJob();
    var tab = e.target.closest("[data-tab]");
    if (tab) { var n = tab.getAttribute("data-tab"); try { history.replaceState(null, "", n === "home" ? location.pathname : "#" + n); } catch (_) {} if (n === "home") { go("home"); poll(); } if (n === "earnings") openEarnings(); if (n === "profile") openProfile(); }
    if (e.target.closest("[data-home]")) { go("home"); poll(); }
    var to = e.target.closest("[data-to]"); if (to) go(to.getAttribute("data-to"));
  });

  // ---------------------------------------------------------------- offer
  // Arrival options. Each is priced from this tradie's own fee card (o.prices, from the server), and anything
  // that would land after closing time is left out.
  var ETAS = [20, 30, 45, 60, 90, 120, 180, 240];
  function windowText(w) { return w ? dateShort(w.start) + ", " + time(w.start) + " to " + time(w.end) : ""; }
  function priceFor(o, eta) {
    var t = window.TT_tierFor(eta); if (!t) return null;
    return (o.prices || []).find(function (p) { return p.key === t.key; }) || null;
  }
  function openOffer(id) {
    var o = (st.feed.offers || []).find(function (x) { return x.id === id; }); if (!o) return;
    st.offer = o;
    $("#of-trade").textContent = "New " + trade(o.trade).label.toLowerCase() + " job";
    $("#of-issue").textContent = o.issue;
    $("#of-where").textContent = o.suburb + (o.window ? ". Wants you between " + windowText(o.window) + "." : o.when === "today" ? ". Later today." : ". Wants someone now.");
    $("#of-desc").textContent = o.description || "";
    if (o.window) {
      var later = (o.prices || []).find(function (p) { return p.key === "later"; }) || {};
      $("#eta-pick").innerHTML = '<label style="grid-column:1/-1"><input type="radio" name="eta" value="window" checked><b>In their window</b><span>' + esc(windowText(o.window)) + " · you get " + money(later.you_get).replace(".00", "") + "</span></label>";
    } else {
      var open = ETAS.filter(function (m) { return o.closes_in_min == null || m <= o.closes_in_min; });
      $("#eta-pick").innerHTML = open.map(function (m) {
        var pr = priceFor(o, m);
        return '<label><input type="radio" name="eta" value="' + m + '"' + (m === 30 ? " checked" : "") + "><b>" + (m < 60 ? m + " min" : (m / 60) + (m === 60 ? " hr" : " hrs")) + "</b><span>you get " + (pr ? money(pr.you_get).replace(".00", "") : "") + "</span></label>";
      }).join("");
      if (!$('input[name="eta"]:checked') && $('input[name="eta"]')) $('input[name="eta"]').checked = true;
    }
    drawEarn(); go("offer"); tick();
  }
  function drawEarn() {
    var o = st.offer || {}, v = ($('input[name="eta"]:checked') || {}).value;
    st.eta = v === "window" ? null : (+v || 30);
    var pr = v === "window" ? (o.prices || []).find(function (p) { return p.key === "later"; }) : priceFor(o, st.eta);
    if (!pr) { $("#earn").innerHTML = ""; return; }
    $("#earn").innerHTML = '<div class="line"><span>Customer pays for the call-out<small>' + (v === "window" ? "Their chosen window" : pr.label) + '</small></span><span class="amt">' + money(pr.price) + "</span></div>" +
      '<div class="line total"><span>You get</span><span class="amt">' + money(pr.you_get) + "</span></div>";
  }
  $("#eta-pick").addEventListener("change", drawEarn);
  $("#pass").addEventListener("click", function () { var o = st.offer; st.offer = null; go("home"); if (o) L.http("POST", "tradie/offers/" + o.id + "/pass").then(poll).catch(function () {}); });
  $("#send-offer").addEventListener("click", function () {
    var o = st.offer, b = this; if (!o) return;
    busy(b, true, "Sending");
    L.http("POST", "tradie/offers/" + o.id, st.eta ? { eta_min: st.eta } : {}).then(function () {
      st.offer = null; go("home"); toast("Offer sent", (o.customer_name || "The customer") + " is choosing from up to " + R.maxOffers + " offers."); return poll();
    }).catch(oops).then(function () { busy(b, false); });
  });

  // ---------------------------------------------------------------- job
  var FLOW = {
    booked: { btn: "On my way", next: "on_way", note: "The customer has booked you. Tap when you set off." },
    on_way: { btn: "I've arrived", next: "arrived", note: "The customer can see you're on the way.", alt: "close_by" },
    close_by: { btn: "I've arrived", next: "arrived", note: "The customer has been told you're close." },
    arrived: { btn: "Job complete", next: "completed", note: "Assess the problem and quote the customer directly for any repair work." }
  };
  // ---------------------------------------------------------------- location
  /*
    Three states on the job screen: ask (explain, then prompt), map (tracking), or a line saying why there's
    no map. Tracking runs only between "On my way" and "I've arrived" — drawJob decides that from the status,
    so there's no way to leave it running by forgetting to stop it.
  */
  var loc = { map: null, declined: false, perm: null, atDoor: false };

  function locShow(which, why) {
    $("#loc-ask").hidden = which !== "ask";
    $("#j-map").hidden = which !== "map";
    $("#loc-why").hidden = which !== "why";
    if (which === "why") $("#loc-why").textContent = why;
  }

  function sendFix(body) {
    var j = st.feed && st.feed.job;
    if (!j) return Promise.reject(new Error("no job"));
    return L.http("POST", "tradie/jobs/" + j.id + "/track", body).then(function (r) {
      // The server geofences: it moves the job to "close by" itself and tells us when we're at the door.
      if (r.at_door !== loc.atDoor) { loc.atDoor = !!r.at_door; paintDoor(); }
      if (r.status && j.status !== r.status) { j.status = r.status; drawJob(j); }
      if (loc.map) loc.map.stale(false);
      return r;
    });
  }

  // At the door: say so and make the arrive button the obvious thing to press. It is never pressed for them —
  // arriving takes the customer's card, so that stays a decision a person makes.
  function paintDoor() {
    var j = st.feed && st.feed.job;
    var on = loc.atDoor && j && (j.status === "on_way" || j.status === "close_by");
    $("#primary").classList.toggle("at-door", !!on);
    if (on) $("#j-status").textContent = "Looks like you're there. Tap when you're at the door.";
  }

  function startTracking(j) {
    if (!W.supported()) return locShow("why", "This phone can't share location, so the customer sees your arrival time instead.");
    if (loc.declined) return locShow("why", "Location is off. The customer sees your arrival time instead — tap \"On my way\" again to turn it on.");
    W.permission().then(function (p) {
      loc.perm = p;
      if (p === "denied") return locShow("why", "Location is blocked for this site in your phone's settings. The customer still sees your arrival time.");
      if (p !== "granted") return locShow("ask");
      locShow("map");
      drawMap(j);
      W.start(j.id, sendFix, function (p2) { if (loc.map) loc.map.setMe(p2); });
    });
  }

  function drawMap(j) {
    if (loc.map) { if (j.at) loc.map.setDest(j.at); return; }
    loc.map = WR_MAP.create($("#j-map"), {
      dest: j.at || null, inPage: true,
      onFail: function () { loc.map = null; locShow("why", "The map couldn't load. Everything else works as normal."); }
    });
  }

  function stopTracking() {
    W.stop();
    loc.atDoor = false;
    if (loc.map) { loc.map.destroy(); loc.map = null; }
  }

  $("#loc-go").addEventListener("click", function () {
    var b = this; busy(b, true, "Waiting");
    W.ask().then(function (r) {
      busy(b, false);
      loc.perm = r;
      var j = st.feed && st.feed.job;
      if (r === "granted") { if (j) startTracking(j); return; }
      if (r === "denied") return locShow("why", "No problem. The customer sees your arrival time instead.");
      locShow("why", "Couldn't get a location just now. The customer sees your arrival time instead.");
    });
  });
  $("#loc-no").addEventListener("click", function () {
    loc.declined = true;
    locShow("why", "No problem. The customer sees your arrival time instead.");
  });

  function openJob() { if (st.feed && st.feed.job) { drawJob(st.feed.job); go("job"); } }
  function drawJob(j) {
    var f = FLOW[j.status]; if (!f) return;
    $("#job-pill").textContent = j.id;
    $("#j-addr").textContent = j.address || j.suburb;
    $("#j-who").textContent = [j.customer_name, j.access].filter(Boolean).join(". ");
    $("#j-desc").textContent = [j.issue, j.description].filter(Boolean).join(": ");
    $("#j-by").textContent = time(j.arrive_by); $("#j-arrive").hidden = j.status === "arrived";
    // Location while driving, and not a minute either side of that.
    if (j.status === "on_way" || j.status === "close_by") startTracking(j);
    else { stopTracking(); locShow("none"); }
    paintDoor();
    $("#j-nav").href = "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(j.address || j.suburb);
    $("#primary").textContent = f.btn; $("#j-status").textContent = f.note;
    var order = ["on_way", "close_by", "arrived", "completed"], i = order.indexOf(j.status);
    $$("#j-steps span").forEach(function (e, k) { e.className = k <= i ? "done" : k === i + 1 ? "on" : ""; });
    $("#j-repair").hidden = j.status !== "arrived";
    $("#no-access").hidden = j.status !== "arrived" || !$("#na-box").hidden || !!j.no_access_at;
    $("#cant").hidden = j.status === "arrived";
    drawNoAccess(j);
    watchChat(j);
  }
  $("#primary").addEventListener("click", function () {
    var j = st.feed && st.feed.job; if (!j) return;
    var next = FLOW[j.status].next, b = this;
    if (next === "completed" && !confirm("Mark the job complete? The customer will be asked to confirm.")) return;
    busy(b, true);
    // Arriving is the tap that charges the customer's call-out, so send where they were when they pressed it.
    // Waits a moment for a fix but never blocks the tap on one: no signal still means arrived.
    var fix = next === "arrived" && W.supported() ? W.once(4000) : Promise.resolve(null);
    fix.then(function (at) {
      var body = { status: next };
      if (at) { body.lat = at.lat; body.lng = at.lng; body.accuracy = at.accuracy; }
      return L.http("POST", "tradie/jobs/" + j.id + "/status", body);
    }).then(function (f) {
      if (next === "arrived") stopTracking();
      if (next === "completed") { st.feed = f; return showDone(j); }
      render(f);
    }).catch(oops).then(function () { busy(b, false); });
  });
  // ---------------------------------------------------------------- can't get in: evidence, then wait, then finish
  var na = { photo: false, uploading: false };
  $$("[data-nawait]").forEach(function (e) { e.textContent = C.cancellation.noAccessWaitMin; });
  $("#no-access").addEventListener("click", function () { $("#na-box").hidden = false; this.hidden = true; drawNoAccess(st.feed.job); $("#na-box").scrollIntoView({ behavior: "smooth", block: "center" }); });
  function drawNoAccess(j) {
    if (!j || j.status !== "arrived") { $("#na-box").hidden = true; na.photo = false; return; }
    if (j.no_access_at) $("#na-box").hidden = false;
    var started = !!j.no_access_at, w = C.cancellation.noAccessWaitMin;
    var left = started ? Math.max(0, Math.ceil(w - (Date.now() - j.no_access_at) / 60000)) : w;
    var tried = (chat.list || []).some(function (m) { return m.from === "tradie" && m.at >= (j.no_access_at || Infinity) && !/^I'm at the door and can't get in/.test(m.body); }) || chat.calledAt >= (j.no_access_at || Infinity);
    $("#na-step-photo").className = na.photo || started ? "done" : "";
    $("#na-step-gps").className = started ? "done" : "";
    $("#na-step-contact").className = tried ? "done" : "";
    $("#na-step-wait").className = started && !left ? "done" : "";
    $("#na-photo-btn").hidden = started;
    var b = $("#na-go");
    if (!started) {
      b.textContent = "I'm at the door"; b.disabled = !na.photo || na.uploading;
      $("#na-status").textContent = na.uploading ? "Uploading your photo" : na.photo ? "Photo saved. Now tap \"I'm at the door\"." : "";
    } else {
      b.textContent = left ? "Finish as a call-out in " + left + " min" : "Finish as a call-out"; b.disabled = !!left || !tried;
      $("#na-status").textContent = !tried ? "Call or message the customer through the app so there's a record you tried." : left ? "The customer has been texted. Keep trying to reach them." : "You can finish the job and keep the call-out.";
    }
  }
  $("#na-photo").addEventListener("change", function () {
    var f = this.files[0], j = st.feed && st.feed.job; if (!f || !j) return;
    if (f.size > 10 * 1024 * 1024) { toast("Photo too big", "Try again with a smaller photo."); return; }
    na.uploading = true; drawNoAccess(j);
    L.http("POST", "tradie/jobs/" + j.id + "/no-access/photo", { type: f.type || "image/jpeg", size: f.size })
      .then(function (r) { return fetch(r.url, { method: "PUT", headers: { "Content-Type": f.type || "image/jpeg" }, body: f }); })
      .then(function (r) { if (!r.ok) throw new Error("upload failed"); na.photo = true; })
      .catch(function (e) { toast("Photo didn't upload", e.message + ". Try again."); })
      .then(function () { na.uploading = false; drawNoAccess(st.feed.job); });
  });
  $("#na-go").addEventListener("click", function () {
    var j = st.feed.job, b = this, w = C.cancellation.noAccessWaitMin;
    if (j.no_access_at && !confirm("Finish this job as a call-out? The customer can still tell us if they think that's wrong.")) return;
    busy(b, true, j.no_access_at ? "Finishing" : "Checking your location");
    var fix = j.no_access_at ? Promise.resolve(null) : (W.supported() ? W.once(8000) : Promise.resolve(null));
    fix.then(function (at) {
      if (!j.no_access_at && !at) throw new Error("We need your location to confirm you're at the address. Allow location for this site, or call us");
      return L.http("POST", "tradie/jobs/" + j.id + "/no-access", at ? { lat: at.lat, lng: at.lng, accuracy: at.accuracy } : {});
    }).then(function (f) {
      if (!f.job) return showDone(j);
      render(f); toast("Customer told", "We've texted them. Call or message them, and wait " + w + " minutes.");
    }).catch(oops).then(function () { busy(b, false); if (st.feed && st.feed.job) drawNoAccess(st.feed.job); });
  });
  $("#cant").addEventListener("click", function () {
    var j = st.feed.job;
    if (!confirm("Hand this job back? The customer won't be charged and can choose another tradie. Hand-backs count against your reliability.")) return;
    L.http("POST", "tradie/jobs/" + j.id + "/hand-back").then(function (f) { st.lastJob = null; render(f); go("home"); toast("Job handed back", "The customer has been told."); }).catch(oops);
  });

  // ---------------------------------------------------------------- messages and calls (through InaSec: numbers stay private)
  var chat = { stop: null, jobId: null, list: [], seen: 0, info: {}, calledAt: 0 };
  function sget(k) { try { return sessionStorage.getItem(k); } catch (_) { return null; } }
  function sset(k, v) { try { sessionStorage.setItem(k, v); } catch (_) {} }
  function watchChat(j) {
    if (!j || chat.jobId === j.id) return;
    if (chat.stop) chat.stop();
    chat.jobId = j.id; chat.list = []; chat.seen = +(sget("wr_pchat_" + j.id) || 0);
    chat.stop = L.every(6000, function () { if (!st.feed || !st.feed.job || st.feed.job.id !== j.id) return null; return L.http("GET", "tradie/jobs/" + j.id + "/messages").then(drawChat); });
  }
  function drawChat(r) {
    if (!r) return;
    var list = r.messages || [], fresh = list.length !== chat.list.length, name = (st.feed && st.feed.job && st.feed.job.customer_name) || "the customer";
    chat.info = r; chat.list = list;
    if (cur() === "chat") { chat.seen = list.length; sset("wr_pchat_" + chat.jobId, String(chat.seen)); }
    var unread = list.slice(chat.seen).filter(function (m) { return m.from === "customer"; }).length;
    $("#j-badge").hidden = !unread; $("#j-badge").textContent = unread;
    if (unread && fresh && list[list.length - 1].from === "customer" && cur() !== "chat") toast("Message from " + name, list[list.length - 1].body);
    $("#chat-title").textContent = "Message " + name;
    $("#chat-note").textContent = r.open === false ? "Messages for this job have closed." : "Your number stays private. They also get your message as a text" + (r.texts_reply ? " and can reply by text." : ".");
    $("#chat-form").hidden = r.open === false;
    if (st.feed && st.feed.job) drawNoAccess(st.feed.job);
    if (!fresh && $("#chat-list").childElementCount) return;
    $("#chat-list").innerHTML = list.length ? list.map(function (m) {
      var cls = m.from === "tradie" ? "me" : m.from === "system" ? "sys" : "them";
      return '<div class="bubble ' + cls + '">' + esc(m.body) + "<time>" + time(m.at) + (m.via === "sms" ? " · by text" : "") + "</time></div>";
    }).join("") : '<p class="chat-empty">Let ' + esc(name) + " know you're on the way, or ask anything you need before you arrive.</p>";
    var sc = $("#chat-list"); sc.scrollTop = sc.scrollHeight;
  }
  function openChat() {
    var j = st.feed && st.feed.job; if (!j) return;
    watchChat(j); go("chat");
    chat.seen = chat.list.length; sset("wr_pchat_" + j.id, String(chat.seen)); $("#j-badge").hidden = true;
    $("#chat-list").innerHTML = ""; drawChat({ messages: chat.list, open: chat.info.open, texts_reply: chat.info.texts_reply });
    L.http("GET", "tradie/jobs/" + j.id + "/messages").then(drawChat).catch(function () {});
    setTimeout(function () { $("#chat-in").focus(); }, 50);
  }
  $("#j-msg").addEventListener("click", openChat);
  $("#chat-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var j = st.feed && st.feed.job, v = $("#chat-in").value.trim(), b = $("#chat-send"); if (!j || !v) return;
    b.disabled = true;
    L.http("POST", "tradie/jobs/" + j.id + "/messages", { body: v }).then(function (r) { $("#chat-in").value = ""; $("#chat-list").innerHTML = ""; drawChat(r); })
      .catch(oops).then(function () { b.disabled = false; $("#chat-in").focus(); });
  });
  function placeCall() {
    var j = st.feed && st.feed.job; if (!j) return;
    L.http("POST", "tradie/jobs/" + j.id + "/call").then(function (r) { chat.calledAt = Date.now(); drawNoAccess(j); toast("Calling " + (j.customer_name || "the customer"), r.message); })
      .catch(function (e) {
        if (e.code === "calls_off") { toast("Message them instead", "Calling through the app is coming soon. Your message reaches them as a text."); openChat(); }
        else oops(e);
      });
  }
  $("#j-call").addEventListener("click", placeCall);
  $("#chat-call").addEventListener("click", placeCall);

  // ---------------------------------------------------------------- done
  function showDone(j) {
    st.lastJob = null; st.rated = 0;
    $("#d-id").textContent = j.id;
    var late = !!j.late;
    $("#d-ontime").innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg><span>' + (late ? "You arrived more than " + R.lateGraceMin + " minutes after your time, so the call-out payout is forfeited." : "Nice work. You arrived on time.") + "</span>";
    var lines = [], total = 0;
    if (j.call_out) { var c = late ? 0 : (j.you_get || 0); total += c; lines.push('<div class="line"><span>Call-out<small>Customer paid ' + money(j.call_out) + (late ? ", forfeited" : "") + '</small></span><span class="amt">' + money(c) + "</span></div>"); }
    lines.push('<div class="line total"><span>You get</span><span class="amt">' + money(total) + "</span></div>");
    $("#d-lines").innerHTML = lines.join("");
    $("#d-when").textContent = "Any repair work you quoted is paid to you directly by the customer. The call-out is paid to your bank once " + (j.customer_name || "the customer") + " confirms, or automatically after " + R.autoReleaseHours + " hours if they don't report a problem. Stripe usually takes " + R.payoutDays + " to land.";
    $("#d-rate-h").textContent = "Rate " + (j.customer_name || "the customer");
    $("#rate").innerHTML = [1, 2, 3, 4, 5].map(function (n) { return '<button aria-label="' + n + ' stars" data-s="' + n + '">' + STAR + "</button>"; }).join("");
    $("#rate").onclick = function (e) {
      var b = e.target.closest("[data-s]"); if (!b) return; var s = +b.getAttribute("data-s"); st.rated = s;
      $$("#rate button").forEach(function (x) { x.classList.toggle("on", +x.getAttribute("data-s") <= s); });
      L.http("POST", "tradie/jobs/" + j.id + "/rate-customer", { rating: s }).catch(function () {});
    };
    go("done");
  }
  $("#d-back").addEventListener("click", function () { go("home"); loadMeQuiet(); poll(); });
  function loadMeQuiet() { L.http("GET", "tradie/me").then(function (me) { st.me = me; drawMe(); }).catch(function () {}); }

  // ---------------------------------------------------------------- earnings
  function openEarnings() {
    go("earnings");
    L.http("GET", "tradie/earnings").then(function (e) {
      $("#e-week").textContent = whole(e.totals.week); $("#e-month").textContent = whole(e.totals.month); $("#e-pending").textContent = whole(e.totals.pending);
      var free = e.saas_free_until ? new Date(e.saas_free_until).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" }) : null;
      $("#e-note").textContent = (free ? "No subscription fee until " + free + ". " : "") + "All amounts are what you receive for call-outs, at the rates agreed with you. Repair work is paid to you directly.";
      var tag = { pending: ["Waiting on customer", ""], held: ["On hold", "bad"], released: ["Paid", "ok"], forfeited: ["Forfeited", "bad"], failed: ["Payout problem", "bad"], reversed: ["Refunded", "bad"] };
      $("#e-list").innerHTML = e.payouts.length ? e.payouts.map(function (p) {
        var t = tag[p.status] || [p.status, ""];
        var sub = dateShort(p.created_at) + " · " + esc(p.suburb) + " · " + ({ call_out: "call-out", quote: "extra work", cancel_fee: "cancellation" }[p.kind] || p.kind);
        if (p.status === "pending" && p.release_after) sub += " · auto-pays " + dateShort(p.release_after);
        if (p.note) sub += " · " + esc(p.note);
        return '<div class="line"><span>' + esc(p.issue) + "<small>" + sub + '</small></span><span style="display:grid;justify-items:end;gap:4px"><span class="amt">' + money(p.amount) + '</span><span class="status-tag ' + t[1] + '">' + t[0] + "</span></span></div>";
      }).join("") : '<p class="muted">No payouts yet. Go online to get your first job.</p>';
    }).catch(oops);
  }
  $("#e-dash").addEventListener("click", function () { var b = this; busy(b, true, "Opening Stripe"); L.http("POST", "tradie/payouts/dashboard").then(function (r) { location.href = r.url; }).catch(function (e) { busy(b, false); oops(e); }); });

  // ---------------------------------------------------------------- profile
  function chips(el, name, opts, chosen) { el.innerHTML = opts.map(function (o) { return '<label><input type="checkbox" name="' + name + '" value="' + o[0] + '"' + (chosen.indexOf(o[0]) > -1 ? " checked" : "") + ">" + o[1] + "</label>"; }).join(""); }
  function openProfile() {
    var t = st.me.tradie; go("profile");
    $("#p-init").textContent = (t.first_name[0] || "") + (t.last_name[0] || "");
    $("#p-name").textContent = t.first_name + " " + t.last_name;
    $("#p-meta").innerHTML = esc(t.business_name) + (t.rating ? " · " + STAR + t.rating.toFixed(1) + " (" + t.rating_count + ")" : "") + " · " + t.jobs_done + " jobs";
    $("#p-facts").innerHTML = [["Mobile", st.me.phone], ["ABN", t.abn], ["Licence", t.licence_number], ["Free until", t.saas_free_until || "12 months from approval"]]
      .map(function (r) { return '<div class="line"><span>' + r[0] + '</span><span class="amt">' + esc(r[1]) + "</span></div>"; }).join("");
    chips($("#p-trades"), "trades", C.trades.map(function (x) { return [x.id, x.label]; }), t.trades);
    chips($("#p-postcodes"), "postcodes", C.zonePostcodes.map(function (p) { return [p, p]; }), t.postcodes.length ? t.postcodes : C.zonePostcodes);
    $("#p-days").innerHTML = DAYS.map(function (d) { return '<label><input type="checkbox" name="work_days" value="' + d[0] + '"' + (t.work_days.indexOf(d[0]) > -1 ? " checked" : "") + ">" + d[1] + "</label>"; }).join("");
    $("#p-vehicle").value = t.vehicle || ""; $("#p-email").value = t.email || "";
    $("#p-licexp").value = (t.licence_expiry || "").slice(0, 10); $("#p-insexp").value = (t.insurance_expiry || "").slice(0, 10);
    st.docsRef = t.docs_ref;
    $("#p-push").checked = L.pushState() === "granted";
  }
  $("#p-save").addEventListener("click", function () {
    var vals = function (sel) { return $$(sel + " input:checked").map(function (i) { return i.value; }); };
    var trades = vals("#p-trades"), pcs = vals("#p-postcodes");
    if (!trades.length) return toast("Choose at least one trade", "");
    if (!pcs.length) return toast("Choose at least one postcode", "");
    var b = this; busy(b, true, "Saving");
    L.http("PATCH", "tradie/me", { trades: trades, postcodes: pcs.length === C.zonePostcodes.length ? [] : pcs, work_days: vals("#p-days"),
      vehicle: $("#p-vehicle").value, email: $("#p-email").value, licence_expiry: $("#p-licexp").value || null, insurance_expiry: $("#p-insexp").value || null })
      .then(function (me) { st.me = me; toast("Saved", ""); }).catch(oops).then(function () { busy(b, false); });
  });
  $("#p-push").addEventListener("change", function () {
    var box = this;
    if (box.checked) L.enablePush().then(function (r) { box.checked = r === "on"; if (r === "denied") toast("Alerts are blocked", "Turn on notifications for this site in your phone settings."); });
    else toast("To stop alerts", "Turn off notifications for this site in your phone settings.");
  });

  // ---------------------------------------------------------------- deep links (push taps, Stripe return)
  window.addEventListener("hashchange", function () {
    var h = location.hash.slice(1);
    if (!st.me || !st.me.tradie) return;
    if (h === "job" || h === "offers" || h === "chat") { go("home"); poll().then(function () { if (h === "job") openJob(); if (h === "chat") { openJob(); openChat(); } }); }
    if (h === "earnings") openEarnings();
  });
  if (/^#payouts-retry/.test(location.hash)) {
    // Stripe sends people here when their link expired or was already opened: make a fresh one and carry on.
    try { history.replaceState(null, "", location.pathname); } catch (_) {}
    go("loading");
    L.init().then(function (u) { if (!u) return go("welcome"); return L.http("POST", "tradie/payouts/setup").then(function (r) { location.href = r.url; }); }).catch(function (e) { oops(e); boot(); });
  } else if (/^#payouts-done/.test(location.hash)) {
    try { history.replaceState(null, "", location.pathname); } catch (_) {}
    L.init().then(function (u) { if (!u) return go("welcome"); return L.http("GET", "tradie/payouts/status").then(function (me) {
      st.me = me;
      var on = me.tradie && me.tradie.payouts_enabled;
      toast(on ? "Payouts are set up" : "Payouts not finished yet", on ? (me.tradie.status === "active" ? "You can go online now." : "Next, we'll finish reviewing your application.") : "If you finished, Stripe may still be checking. This updates by itself.");
      route();
    }); }).catch(oops);
  } else boot();
})();
