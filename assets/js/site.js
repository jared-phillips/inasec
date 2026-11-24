/* InaSec marketing site. No framework, so it ports to Webflow cleanly. */
(function () {
  var C = window.TT_CONFIG || { fees: {}, endpoints: {}, trades: [] };
  var f = C.fees || {};

  // Fees from config
  var vals = { callOut: f.callOut, booking: f.booking, upfront: (f.callOut || 0) + (f.booking || 0), tradieSaas: f.tradieSaas, tradieFreeMonths: f.tradieFreeMonths };
  document.querySelectorAll("[data-fee]").forEach(function (el) {
    var k = el.getAttribute("data-fee"), v = vals[k];
    if (v == null) return;
    el.textContent = (k === "tradieFreeMonths" || k === "tradieSaas") ? String(v) : Number(v).toFixed(2);
  });

  // Call-out tiers from config
  var tiersBox = document.getElementById("tiers");
  if (tiersBox && C.callOutTiers) {
    // Lead with the all-in total (call-out + booking fee). Components sit underneath.
    var rows = C.callOutTiers.map(function (t) { return '<div class="bill-row"><span>' + (t.key === "later" ? "Arrives later today" : "Arrives in " + t.label.toLowerCase()) + "<small>$" + t.price + " call-out + $" + f.booking.toFixed(2) + " booking fee</small></span><b>$" + window.TT_total(t.price).toFixed(2) + "</b></div>"; }).join("");
    tiersBox.querySelectorAll(".bill-row").forEach(function (r) { r.remove(); });
    var label = tiersBox.querySelector(".bill-label");
    if (label) label.insertAdjacentHTML("afterend", rows); else tiersBox.insertAdjacentHTML("afterbegin", rows);
  }
  document.querySelectorAll("[data-hours]").forEach(function (e) { e.textContent = C.hours.label; });
  document.querySelectorAll("[data-grace]").forEach(function (e) { e.textContent = (C.rules || {}).lateGraceMin; });
  document.querySelectorAll("[data-zone]").forEach(function (e) { e.textContent = C.launchZone; });

  // Webhook poster (Make.com custom webhooks accept JSON POST)
  window.TT_post = function (key, payload) {
    var url = (C.endpoints || {})[key];
    payload = Object.assign({ event: key, sent_at: new Date().toISOString(), source: "web" }, payload);
    if (!url) { console.info("[InaSec demo] would POST to endpoints." + key, payload); return Promise.resolve({ demo: true }); }
    return window.TT_send(url, payload);
  };

  // ---------- Booking form on the homepage ----------
  var ICONS = {
    plumber: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
    electrician: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
    locksmith: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
    glazier: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="m8 3 3 7-4 4 3 7M14 10l7-2"/>',
    roofer: '<path d="m3 11 9-7 9 7M6 9v11h12V9"/>',
    flood: '<path d="M2 16c2 0 2-1.5 4-1.5S8 16 10 16s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M2 20c2 0 2-1.5 4-1.5S8 20 10 20s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M12 3s4 4.3 4 7a4 4 0 0 1-8 0c0-2.7 4-7 4-7z"/>'
  };
  // Category grid: one card per trade, with the jobs people actually book it for. Opens the app on that trade.
  var cats = document.getElementById("cats");
  if (cats) cats.innerHTML = C.trades.map(function (t) {
    return '<a class="cat" href="app/index.html#' + t.id + '"><i class="cat-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[t.id] || "") + "</svg></i>" +
      "<b>" + t.label + "</b><span>" + (t.issues || []).slice(0, 3).join(", ") + '</span><em>Get offers <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></em></a>';
  }).join("");

  var tradesBox = document.getElementById("trades");
  if (tradesBox) {
    tradesBox.innerHTML = C.trades.map(function (t) {
      return '<label class="trade"><input type="radio" name="trade" value="' + t.id + '"><span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[t.id] || "") + "</svg>" + t.label + "</span></label>";
    }).join("");
    var go = document.getElementById("go");
    tradesBox.addEventListener("change", function (e) {
      var t = C.trades.find(function (x) { return x.id === e.target.value; }); if (!t) return;
      go.textContent = "Get offers from " + (t.id === "flood" ? "water extraction teams" : t.label.toLowerCase() + "s");
    });
    // The address comes with them into the app, so they never type it twice.
    var where = document.getElementById("where");
    if (where && window.WR_ADDRESS) { WR_ADDRESS.attach(where); if (!where.value) where.value = WR_ADDRESS.recall(); }
    document.getElementById("book").addEventListener("submit", function (e) {
      e.preventDefault();
      var picked = tradesBox.querySelector("input:checked"), addr = where ? where.value.trim() : "";
      if (addr && window.WR_ADDRESS) WR_ADDRESS.remember(addr);
      location.href = "app/index.html" + (addr ? "?where=" + encodeURIComponent(addr) : "") + (picked ? "#" + picked.value : "");
    });
  }

  // ---------- Tradie application (apply.html) ----------
  var form = document.getElementById("apply-form");
  if (!form) return;
  var panels = Array.prototype.slice.call(form.querySelectorAll(".panel[data-step]"));
  var bars = Array.prototype.slice.call(document.querySelectorAll(".progress i"));
  var stepOf = document.getElementById("step-of");
  var names = ["Your business", "Trades and area", "Licence and insurance", "Agreement"];
  var step = 0;

  var tradeBox = document.getElementById("trades-apply");
  if (tradeBox) tradeBox.innerHTML = C.trades.map(function (tr) {
    return '<label><input type="checkbox" name="trades" value="' + tr.id + '">' + tr.label + "</label>";
  }).join("");

  function show(i) {
    step = i;
    panels.forEach(function (p, k) { p.hidden = k !== i; });
    bars.forEach(function (b, k) { b.classList.toggle("on", k <= i); });
    if (stepOf) stepOf.textContent = "Step " + (i + 1) + " of " + panels.length + ": " + names[i];
    var first = panels[i].querySelector("input,select,textarea");
    if (first && i > 0) first.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function validate(panel) {
    var err = panel.querySelector(".error"); if (err) err.textContent = "";
    if (panel.querySelector("#trades-apply") && !panel.querySelector("#trades-apply input:checked")) {
      if (err) err.textContent = "Choose at least one trade."; return false;
    }
    var abn = panel.querySelector("#abn");
    if (abn && abn.value && abn.value.replace(/\s/g, "").length !== 11) { if (err) err.textContent = "An ABN is 11 digits."; abn.focus(); return false; }
    var bad = Array.prototype.find.call(panel.querySelectorAll("[required]"), function (el) { if (el.closest("[hidden]") && el.closest("[hidden]") !== panel) return false; return el.type === "checkbox" ? !el.checked : !el.value.trim(); });
    if (bad) { if (err) err.textContent = "Add " + (bad.dataset.label || "this field") + " to continue."; bad.focus(); return false; }
    return true;
  }

  form.addEventListener("click", function (e) {
    var b = e.target.closest("[data-go]"); if (!b) return;
    e.preventDefault();
    if (b.getAttribute("data-go") === "next") { if (validate(panels[step])) show(step + 1); }
    else show(step - 1);
  });

  var team = document.getElementById("team_size"), wc = document.getElementById("workers-comp");
  if (team && wc) team.addEventListener("change", function () { wc.hidden = team.value === "Just me"; });

  var radius = document.getElementById("radius"), rOut = document.getElementById("radius-out");
  if (radius) radius.addEventListener("input", function () { rOut.textContent = radius.value + " km"; });

  // Documents go straight from the browser into private storage (api/upload-url.js).
  // Only a reference (docs_ref) and which documents arrived are sent to the Ops sheet (Apps Script).
  var docsRef = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : null, uploads = {}, pending = 0;
  var KIND = { id_file: "id", licence_file: "licence", insurance_file: "insurance" };
  function upload(file, kind) {
    var url = (C.endpoints || {}).uploadUrl;
    var meta = { ref: docsRef, kind: kind, type: file.type, size: file.size };
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(meta) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "upload refused"); return j; }); })
      .then(function (j) { return fetch(j.url, { method: "PUT", headers: { "Content-Type": file.type, "x-upsert": "true" }, body: file }); })
      .then(function (r) { if (!r.ok) throw new Error("upload failed"); return "live"; })
      .catch(function (e) {
        if (!url || /Failed to fetch|NetworkError|404|Unexpected token/.test(String(e.message))) return "demo"; // prototype: no storage connected
        throw e;
      });
  }
  form.querySelectorAll("input[type=file]").forEach(function (inp) {
    inp.addEventListener("change", function () {
      var label = inp.closest(".upload").querySelector(".name"), kind = KIND[inp.name], f = inp.files[0];
      if (!f) { label.textContent = "No file chosen"; delete uploads[kind]; return; }
      if (f.size > 10 * 1024 * 1024) { label.textContent = "That file is over 10 MB. Try a photo instead."; inp.value = ""; return; }
      label.textContent = "Uploading " + f.name; pending++;
      upload(f, kind).then(function (how) {
        uploads[kind] = true; label.textContent = f.name + (how === "demo" ? ", ready (example)" : ", uploaded securely");
      }).catch(function (e) { label.textContent = "Didn't upload: " + e.message + ". Try again."; inp.value = ""; })
        .then(function () { pending--; });
    });
  });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!validate(panels[step])) return;
    var fd = new FormData(form), data = {};
    fd.forEach(function (v, k) {
      if (v instanceof File) return; // files never go to Apps Script or the Ops sheet
      if (data[k] !== undefined) data[k] = [].concat(data[k], v); else data[k] = v;
    });
    if (typeof data.trades === "string") data.trades = [data.trades];
    if (pending) { panels[step].querySelector(".error").textContent = "Wait for your documents to finish uploading."; return; }
    data.docs_ref = docsRef;
    data.docs_received = Object.keys(uploads);
    data.status = "pending_verification";
    var btn = form.querySelector("[type=submit]"); btn.disabled = true; btn.textContent = "Sending";
    window.TT_post("tradieApply", { tradie: data }).then(function () {
      form.hidden = true; if (stepOf) stepOf.hidden = true;
      bars.forEach(function (b) { b.classList.add("on"); });
      document.getElementById("apply-done").hidden = false;
      bookCall(data);
      return verify(data.abn, data.licence_number);
    }).catch(function (err) {
      btn.disabled = false; btn.textContent = "Send application";
      panels[step].querySelector(".error").textContent = "Your application didn't send because " + err.message + ". Check your connection and try again.";
    });
  });

  // ABN + NSW licence lookup (Vercel function api/verify-tradie.js). Falls back to a demo result offline.
  function verify(abn, licence) {
    var mark = function (k, ok, text) { var li = document.querySelector('#checks-live [data-k="' + k + '"]'); li.classList.add(ok ? "ok" : "bad"); li.querySelector("b").textContent = text; };
    var url = (C.endpoints || {}).verifyTradie;
    var demo = function () { return { demo: true, abn: { ok: true, status: "Active", name: "Demo Plumbing Pty Ltd" }, licence: { ok: true, status: "Current", classes: ["Plumber"] } }; };
    var req = url ? fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ abn: abn, licence_number: licence }) })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).catch(demo) : Promise.resolve(demo());
    return req.then(function (res) {
      setTimeout(function () { mark("abn", res.abn.ok, res.abn.ok ? res.abn.status + (res.demo ? " (example)" : "") : "Not found. We'll call you."); }, 700);
      setTimeout(function () { mark("licence", res.licence.ok, res.licence.ok ? res.licence.status + (res.demo ? " (example)" : "") : "Couldn't verify. We'll call you."); }, 1500);
    });
  }

  // Onboarding call: Calendly inline embed, prefilled. Falls back to example slots when no URL is set
  // (or when the page can't load Calendly, e.g. in a preview).
  function bookCall(d) {
    var box = document.getElementById("calendly"), cfg = C.calendly || {};
    var done = function (when) {
      var li = document.querySelector('#checks-live [data-k="call"]'); li.classList.add("ok"); li.querySelector("b").textContent = when ? "Booked " + when : "Booked";
      document.getElementById("book-call").hidden = true; document.getElementById("booked").hidden = false;
      window.TT_post("onboardingBooked", { email: d.email, mobile: d.mobile, business_name: d.business_name, when: when || null });
    };
    var fallback = function () {
      var slots = [], t = new Date(); t.setMinutes(0, 0, 0);
      for (var day = 1; slots.length < 6; day++) {
        var dt = new Date(t); dt.setDate(t.getDate() + day);
        if (dt.getDay() === 0 || dt.getDay() === 6) continue;
        [9, 13].forEach(function (h) { var x = new Date(dt); x.setHours(h); slots.push(x); });
      }
      box.innerHTML = '<p class="small" style="margin-bottom:10px">Example times. Your real Calendly calendar appears here once the link is set.</p><div class="slots">' + slots.map(function (x) {
        return '<button type="button" class="slot" data-when="' + x.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + '">' + x.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) + "<b>" + x.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) + "</b></button>";
      }).join("") + "</div>";
      box.addEventListener("click", function (e) { var b = e.target.closest(".slot"); if (b) done(b.getAttribute("data-when")); });
    };
    // Google Calendar booking page (free with Google Workspace). The Ops sheet's Apps Script picks the booking
    // up from the calendar every 15 minutes and matches it to the application by email.
    var g = C.bookingPageUrl;
    if (g) {
      box.innerHTML = '<p class="small" style="margin-bottom:10px">Use the same email address you applied with, so we can match your booking.</p>' +
        '<iframe title="Book your onboarding call" src="' + g + '" style="border:0;width:100%;height:640px" loading="lazy"></iframe>' +
        '<p class="small"><a href="' + g + '" target="_blank" rel="noopener">Open the booking page in a new tab</a></p>';
      return;
    }
    if (!cfg.url) return fallback();
    var s = document.createElement("script"); s.src = "https://assets.calendly.com/assets/external/widget.js"; s.async = true;
    s.onload = function () {
      if (!window.Calendly) return fallback();
      window.Calendly.initInlineWidget({ url: cfg.url + "?hide_gdpr_banner=1", parentElement: box,
        prefill: { name: d.first_name + " " + d.last_name, email: d.email, customAnswers: { a1: d.business_name, a2: d.mobile } } });
    };
    s.onerror = fallback;
    document.head.appendChild(s);
    window.addEventListener("message", function (e) { if (e.data && e.data.event === "calendly.event_scheduled") done(); });
  }

  show(0);
})();
