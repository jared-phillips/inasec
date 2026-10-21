/*
  WizzRepairs live client, shared by the customer app and the tradie app.
   - Phone sign-in (Google Identity Platform / Firebase Auth, SMS code)
   - API calls with the sign-in token: TT_live.http("POST", "jobs", body)
   - Web push subscription (service worker app/sw.js)
   - Stripe.js loader
  Public keys come from GET {apiBase}/public-config. No secret keys ever live in the browser.
*/
(function () {
  var C = window.TT_CONFIG;
  var FB = "https://www.gstatic.com/firebasejs/13.1.0/";
  var cfg = null, fb = null, auth = null, user = null, authReady = null;

  function api(path) { return (C.apiBase || "/api/v1").replace(/\/$/, "") + "/" + path.replace(/^\//, ""); }

  function loadConfig() {
    if (cfg) return Promise.resolve(cfg);
    return fetch(api("public-config")).then(function (r) { return r.json(); }).then(function (j) { cfg = j; return j; });
  }

  function init() {
    if (authReady) return authReady;
    authReady = loadConfig().then(function (c) {
      if (!c.firebase) throw new Error("Sign-in isn't set up yet (FIREBASE_API_KEY missing).");
      return Promise.all([import(FB + "firebase-app.js"), import(FB + "firebase-auth.js")]);
    }).then(function (mods) {
      var app = mods[0].initializeApp(cfg.firebase);
      fb = mods[1];
      auth = fb.getAuth(app);
      auth.languageCode = "en";
      return new Promise(function (resolve) {
        var first = true;
        fb.onAuthStateChanged(auth, function (u) { user = u; if (first) { first = false; resolve(u); } });
      });
    });
    return authReady;
  }

  function token() { return user ? user.getIdToken() : Promise.resolve(null); }

  function http(method, path, body) {
    return token().then(function (t) {
      var h = { "Content-Type": "application/json" };
      if (t) h.Authorization = "Bearer " + t;
      return fetch(api(path), { method: method, headers: h, body: body === undefined || method === "GET" ? undefined : JSON.stringify(body) });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.message || "Something went wrong. Try again."); e.code = j.error; e.status = r.status; e.data = j; throw e; }
        return j;
      });
    }, function () { var e = new Error("No connection. Check your signal and try again."); e.code = "offline"; throw e; });
  }

  // ---------------------------------------------------------------- phone sign-in sheet
  function e164(v) {
    var d = String(v || "").replace(/[^\d+]/g, "");
    if (/^\+61\d{9}$/.test(d)) return d;
    if (/^0[45]\d{8}$/.test(d)) return "+61" + d.slice(1);
    if (/^61[45]\d{8}$/.test(d)) return "+" + d;
    return null;
  }
  var verifier = null;
  function signIn(opts) {
    opts = opts || {};
    return init().then(function () {
      if (user) return user;
      return new Promise(function (resolve, reject) {
        var host = document.getElementById("shell") || document.body;
        var m = document.createElement("div");
        m.className = "modal"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true");
        m.innerHTML = '<div class="modal-card">' +
          '<h2>' + (opts.title || "Sign in with your mobile") + '</h2>' +
          '<p class="muted small">' + (opts.sub || "We'll text you a 6-digit code. No password needed.") + '</p>' +
          '<div data-step="phone" style="display:grid;gap:12px"><label class="field"><span>Mobile</span><input class="input" type="tel" inputmode="tel" autocomplete="tel" placeholder="0400 000 000" value="' + (opts.phone || "") + '"></label>' +
          '<button class="btn btn-primary" data-send id="tt-send-code">Text me a code</button></div>' +
          '<div data-step="code" hidden style="display:grid;gap:12px"><label class="field"><span>Code</span><input class="input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></label>' +
          '<button class="btn btn-primary" data-verify>Continue</button><button class="link" data-again>Send a new code</button></div>' +
          '<p class="danger" data-err role="alert"></p>' +
          '<button class="link" data-close>Cancel</button></div>';
        host.appendChild(m);
        var phoneIn = m.querySelector('[data-step=phone] input'), codeIn = m.querySelector('[data-step=code] input'), err = m.querySelector("[data-err]");
        var confirmation = null;
        function close(ok) { m.remove(); if (!ok) reject(Object.assign(new Error("Sign-in cancelled"), { code: "cancelled" })); }
        function busy(b, on, label) { b.disabled = on; if (label) b.textContent = label; }
        function friendly(e) {
          var c = (e && e.code) || "";
          if (/invalid-verification-code/.test(c)) return "That code isn't right. Check the text and try again.";
          if (/code-expired/.test(c)) return "That code has expired. Send a new one.";
          if (/too-many-requests|quota/.test(c)) return "Too many tries. Wait a few minutes and try again.";
          if (/invalid-phone/.test(c)) return "Check your mobile number.";
          return (e && e.message) || "Something went wrong. Try again.";
        }
        function send() {
          err.textContent = "";
          var num = e164(phoneIn.value);
          if (!num) { err.textContent = "Enter an Australian mobile, like 0400 000 000."; phoneIn.focus(); return; }
          var b = m.querySelector("[data-send]"); busy(b, true, "Sending");
          try { if (verifier) verifier.clear(); } catch (_) {}
          verifier = new fb.RecaptchaVerifier(auth, b, { size: "invisible" });
          fb.signInWithPhoneNumber(auth, num, verifier).then(function (c) {
            confirmation = c;
            m.querySelector("[data-step=phone]").hidden = true; m.querySelector("[data-step=code]").hidden = false;
            codeIn.focus();
          }).catch(function (e) { err.textContent = friendly(e); }).then(function () { busy(b, false, "Text me a code"); });
        }
        function verify() {
          err.textContent = "";
          var code = codeIn.value.replace(/\D/g, "");
          if (code.length !== 6) { err.textContent = "The code is 6 digits."; return; }
          var b = m.querySelector("[data-verify]"); busy(b, true, "Checking");
          confirmation.confirm(code).then(function (r) { user = r.user; close(true); resolve(r.user); })
            .catch(function (e) { err.textContent = friendly(e); busy(b, false, "Continue"); });
        }
        m.querySelector("[data-send]").addEventListener("click", send);
        m.querySelector("[data-verify]").addEventListener("click", verify);
        codeIn.addEventListener("input", function () { if (codeIn.value.replace(/\D/g, "").length === 6) verify(); });
        m.querySelector("[data-again]").addEventListener("click", function () { m.querySelector("[data-step=phone]").hidden = false; m.querySelector("[data-step=code]").hidden = true; });
        m.querySelector("[data-close]").addEventListener("click", function () { close(false); });
        phoneIn.focus();
      });
    });
  }

  function signOut() { return init().then(function () { return fb.signOut(auth); }).then(function () { user = null; }); }

  // ---------------------------------------------------------------- push
  function b64(s) { var p = "=".repeat((4 - (s.length % 4)) % 4), raw = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); var a = new Uint8Array(raw.length); for (var i = 0; i < raw.length; i++) a[i] = raw.charCodeAt(i); return a; }
  function enablePush() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return Promise.resolve("unsupported");
    return loadConfig().then(function (c) {
      if (!c.vapid_public_key) return "not_configured";
      return Notification.requestPermission().then(function (p) {
        if (p !== "granted") return "denied";
        return navigator.serviceWorker.register("sw.js").then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
          return reg.pushManager.getSubscription().then(function (s) { return s || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(c.vapid_public_key) }); });
        }).then(function (sub) { return http("POST", "push/subscribe", { subscription: sub.toJSON() }); }).then(function () { return "on"; });
      });
    }).catch(function (e) { console.warn("push", e); return "error"; });
  }
  function pushState() { return "Notification" in window ? Notification.permission : "unsupported"; }

  // ---------------------------------------------------------------- Stripe
  var stripeP = null;
  function stripe() {
    if (stripeP) return stripeP;
    stripeP = loadConfig().then(function (c) {
      if (!c.stripe_pk) throw new Error("Payments aren't set up yet.");
      return new Promise(function (resolve, reject) {
        if (window.Stripe) return resolve(window.Stripe(c.stripe_pk));
        var s = document.createElement("script"); s.src = "https://js.stripe.com/v3/";
        s.onload = function () { resolve(window.Stripe(c.stripe_pk)); }; s.onerror = function () { reject(new Error("Couldn't load payments. Check your connection.")); };
        document.head.appendChild(s);
      });
    });
    return stripeP;
  }

  // Poll a function every ms while the page is visible. Returns stop().
  function every(ms, fn) {
    var t = null, stopped = false;
    function loop() { if (stopped) return; Promise.resolve(document.hidden ? null : fn()).catch(function () {}).then(function () { if (!stopped) t = setTimeout(loop, ms); }); }
    loop();
    function wake() { if (!document.hidden && !stopped) { clearTimeout(t); loop(); } }
    document.addEventListener("visibilitychange", wake);
    return function () { stopped = true; clearTimeout(t); document.removeEventListener("visibilitychange", wake); };
  }

  window.TT_live = { init: init, http: http, signIn: signIn, signOut: signOut, user: function () { return user; }, e164: e164,
    enablePush: enablePush, pushState: pushState, stripe: stripe, config: loadConfig, every: every };
})();
