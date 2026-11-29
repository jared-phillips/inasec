/*
  Personalised demo for cold outbound. The page is /demo/<token>; the token is signed by the server (api/_lib/leads.js).
  The server returns the business name, trade and suburb. Everything else on screen is example data made in the browser
  (app/lib/demo-data.js) from the lead's seed and the prices in config.js, and it is labelled as an example throughout.

  Every lead-supplied string is escaped: business names come from scraped sources, so they are never trusted as HTML.
  Opens, screens, time on page, sending an offer and tapping Apply are reported to /api/v1/demo/<token>/event so Dan can see who's keen.
*/
(function () {
  var C = window.TT_CONFIG, D = window.TT_demoData, F = C.fees || {};
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var money = function (n) { n = Number(n); return "$" + (n % 1 ? n.toFixed(2) : String(n)) + (n % 1 ? "" : ".00"); };
  var money0 = function (n) { return "$" + Math.round(Number(n)).toLocaleString("en-AU"); };
  var mmss = function (s) { return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); };
  var STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>';
  var stars = function (n) { return new Array(n + 1).join(STAR); };
  var TABS = ["home", "done", "earnings", "reviews"];

  var m = location.pathname.match(/\/demo\/([A-Za-z0-9._-]{20,})/);
  var token = m ? m[1] : new URLSearchParams(location.search).get("t");
  var sid = (function () { var s = ""; for (var i = 0; i < 16; i++) s += "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]; return s; })();
  var quiet = false;

  // What the lead does here, reported without ever blocking the page.
  function report(kind, screen, secs) {
    if (quiet || !token) return;
    try {
      fetch("/api/v1/demo/" + token + "/event", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: kind, sid: sid, screen: screen || null, secs: secs || null }) }).catch(function () {});
    } catch (_) {}
  }

  function gone() {
    $("#shell").innerHTML = '<div class="ex-banner"><b>InaSec</b><span>Tradies in a sec, at your door.</span></div>' +
      '<div class="scroll gone"><h2>This link has expired</h2><p class="muted">You can still see how InaSec works for tradies and apply.</p>' +
      '<a class="btn btn-primary" href="/apply.html">Apply to InaSec</a><a class="link" href="/tradies.html">How it works for tradies</a></div>';
  }
  if (!token) return gone();

  fetch("/api/v1/demo/" + token, { headers: { Accept: "application/json" } })
    .then(function (r) { if (!r.ok) throw new Error("gone"); return r.json(); })
    .then(start)
    .catch(gone);

  function start(lead) {
    quiet = !!lead.quiet;
    var d = D.build(lead, C, new Date());
    var st = { online: true, offers: d.offers.map(function (o) { return Object.assign({}, o); }), pick: null, tier: d.tiers[1] ? d.tiers[1].key : d.tiers[0].key, sentTimer: null, screen: null };
    var months = F.tradieFreeMonths || 6;

    // Header, banner, apply bar
    $("#me-init").textContent = d.initials;
    $("#hi").textContent = d.firstName ? "G'day " + d.firstName : "G'day";
    $("#biz").textContent = d.business;
    $("#ex-for").textContent = "Built around " + d.business + ". The jobs, earnings and reviews are illustrative, not real results.";
    $("#on-s").textContent = d.trade.label + " jobs near " + (d.suburb || "you");
    $("#apply-h").textContent = "Apply now: free for " + months + " months";
    $("#apply-s").textContent = "No lead fees. Then " + money0(F.tradieSaas || 99) + " a month.";
    document.title = d.business + " | InaSec Pro example screens";
    $("#apply").addEventListener("click", function (e) {
      e.preventDefault(); report("apply", st.screen);
      setTimeout(function () { location.href = "/apply.html"; }, 120);
    });

    // Jobs
    function drawOffers() {
      $("#offers-box").hidden = !st.online; $("#idle").hidden = st.online;
      $("#on-h").textContent = st.online ? "You're online" : "You're offline";
      $("#online").setAttribute("aria-pressed", st.online);
      $("#offers").innerHTML = st.offers.map(function (o, i) {
        return '<button class="offer-row" data-i="' + i + '"><span class="top"><b>' + esc(o.title) + '</b><span class="t" data-t="' + i + '">' + mmss(o.secs) + '</span></span>' +
          "<small>" + esc(o.suburb) + " · " + o.km + " km away" + (o.photos ? " · " + o.photos + " photo" + (o.photos > 1 ? "s" : "") : "") + "</small></button>";
      }).join("");
    }
    $("#online").addEventListener("click", function () { st.online = !st.online; drawOffers(); });
    $("#offers").addEventListener("click", function (e) { var b = e.target.closest("[data-i]"); if (b) openOffer(+b.getAttribute("data-i")); });
    $("#st-today").textContent = money0(d.today.total);
    $("#st-week").textContent = d.weekJobs;
    setInterval(function () {
      st.offers.forEach(function (o, i) {
        o.secs = o.secs <= 1 ? d.offerWindowSec : o.secs - 1;
        $$('[data-t="' + i + '"]').forEach(function (el) { el.textContent = mmss(o.secs); });
      });
      if (st.screen === "offer" && st.pick != null) $("#cd-n").textContent = mmss(st.offers[st.pick].secs);
    }, 1000);

    // Done
    $("#done-n").textContent = d.weekJobs + " this week";
    var DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    $("#done-list").innerHTML = d.done.map(function (j) {
      var t = new Date(j.at), when = (j.day === 0 ? "Today" : j.day === 1 ? "Yesterday" : DOW[t.getDay()]) + " " + t.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase();
      return '<div class="line"><span>' + esc(j.title) + "<small>" + esc(j.suburb) + " · " + esc(j.customer) + " · " + when + "<br>Call-out " + money(j.callOut) + ", " + esc(j.tier.toLowerCase()) + "</small></span>" +
        '<span class="amt">+' + money(j.net) + "</span></div>";
    }).join("");

    // Earnings
    $("#wk-total").textContent = money0(d.weekTotal);
    $("#wk-sub").textContent = d.weekJobs + " call-outs paid to " + d.business;
    var peak = Math.max.apply(null, d.week.map(function (w) { return w.total; })) || 1;
    $("#bars").innerHTML = d.week.map(function (w) {
      return "<div><b>" + (w.total ? money0(w.total) : "") + '</b><i class="' + (w.total ? "" : "off") + '" style="height:' + Math.max(3, Math.round(w.total / peak * 96)) + '%"></i><span>' + esc(w.label) + "</span></div>";
    }).join("");
    $("#tiers").innerHTML = d.tiers.map(function (t) {
      return '<div class="line"><span>' + esc(t.label) + "<small>Customer pays " + money(t.price) + " call-out</small></span><span class=\"amt\">You get " + money(t.net) + "</span></div>";
    }).join("");
    $("#pay-note").textContent = "Paid to your bank " + d.payoutDays + " after the customer confirms the job. Repair work is agreed and paid directly between you and the customer. Example only: what you earn depends on the jobs you take.";

    // Reviews
    $("#rv-avg").textContent = d.rating.avg.toFixed(1);
    $("#rv-stars").innerHTML = stars(5);
    $("#rv-n").textContent = d.rating.count + " reviews";
    $("#rv-list").innerHTML = d.reviews.map(function (r) {
      return '<div class="rev-card"><span class="gold">' + stars(r.stars) + "</span><p>" + esc(r.text) + "</p><small>" + esc(r.who) + ", " + esc(r.suburb) + " · " + esc(r.when) + "</small></div>";
    }).join("");

    // Offer: pick an arrival tier, see what you'd get
    function drawEarn() {
      var t = d.tiers.filter(function (x) { return x.key === st.tier; })[0] || d.tiers[0], share = Math.round((t.price - t.net) * 100) / 100;
      $("#earn").innerHTML =
        '<div class="line"><span>Customer pays call-out<small>' + esc(t.label) + '</small></span><span class="amt">' + money(t.price) + "</span></div>" +
        '<div class="line"><span>InaSec share</span><span class="amt">-' + money(share) + "</span></div>" +
        '<div class="line total"><span>You get</span><span class="amt">' + money(t.net) + "</span></div>";
    }
    $("#eta-pick").innerHTML = d.tiers.map(function (t) {
      return '<label><input type="radio" name="eta" value="' + esc(t.key) + '"' + (t.key === st.tier ? " checked" : "") + "><b>" + esc(t.label.replace("Under ", "< ")) + "</b><span>" + money0(t.price) + " call-out</span></label>";
    }).join("");
    $("#eta-pick").addEventListener("change", function () { st.tier = (document.querySelector('input[name="eta"]:checked') || {}).value || st.tier; drawEarn(); });
    function openOffer(i) {
      var o = st.offers[i]; st.pick = i;
      $("#of-title").textContent = o.title;
      $("#of-where").textContent = o.suburb + ", " + o.km + " km away. “" + o.note + "”" + (o.photos ? " " + o.photos + " photo" + (o.photos > 1 ? "s" : "") + "." : "");
      $("#cd-n").textContent = mmss(o.secs); drawEarn(); go("offer");
    }
    $("#pass").addEventListener("click", function () { go("home"); });
    $("#send-offer").addEventListener("click", function () {
      var o = st.offers[st.pick]; report("offer", "offer");
      $("#sent-body").innerHTML = '<div class="pulse" aria-hidden="true"><i></i><i></i><i></i><b></b></div><h2>Offer sent</h2><p class="muted">' + esc(o.customer) + " is choosing from up to 3 offers.</p>";
      go("sent");
      clearTimeout(st.sentTimer);
      st.sentTimer = setTimeout(function () {
        $("#sent-body").innerHTML = '<div class="sent-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg></div>' +
          "<h2>" + esc(o.customer) + " chose " + esc(d.business) + "</h2>" +
          '<p class="muted">That is how a job starts: you send an offer, the customer picks, you head over and get paid.</p>' +
          '<button class="btn btn-primary" id="to-apply">Apply now: free for ' + months + ' months</button><button class="link" id="to-jobs">Back to jobs</button>';
        $("#to-apply").addEventListener("click", function () { $("#apply").click(); });
        $("#to-jobs").addEventListener("click", function () { go("home"); });
      }, 2600);
    });

    // Navigation
    function go(name) {
      st.screen = name;
      $$(".screen").forEach(function (s) { s.hidden = s.getAttribute("data-screen") !== name; });
      var tab = TABS.indexOf(name) > -1;
      $("#nav").hidden = !tab; $("#apply").hidden = name === "offer" || name === "sent";
      $$("#nav button").forEach(function (b) { if (b.getAttribute("data-tab") === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
      var sc = document.querySelector('[data-screen="' + name + '"] .scroll'); if (sc) sc.scrollTop = 0;
      report("screen", name);
    }
    $("#nav").addEventListener("click", function (e) { var b = e.target.closest("[data-tab]"); if (b) go(b.getAttribute("data-tab")); });

    // Time on the page counts only while it's showing.
    setInterval(function () { if (!document.hidden) report("beat", st.screen, 10); }, 10000);

    drawOffers(); report("open", "home"); go("home");
  }
})();
