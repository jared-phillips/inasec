/*
  WizzRepairs live client, shared by the customer app and the tradie app.
   - Phone sign-in (our own SMS code; see api/_lib/auth.js)
   - API calls with the sign-in token: TT_live.http("POST", "jobs", body)
   - Web push subscription (service worker app/sw.js)
   - Stripe.js loader
  Public keys come from GET {apiBase}/public-config. No secret keys ever live in the browser.
*/
(function () {
  var C = window.TT_CONFIG;
  var TOKEN_KEY = "wr_token", USER_KEY = "wr_user";
  var cfg = null, user = null, tok = null, authReady = null;

  // localStorage throws in a few browsers (private mode, blocked site data), so never let it break the app.
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (_) { return null; }
  }
  function forget() { user = null; tok = null; store(TOKEN_KEY, null); store(USER_KEY, null); }

  function api(path) { return (C.apiBase || "/api/v1").replace(/\/$/, "") + "/" + path.replace(/^\//, ""); }

  function loadConfig() {
    if (cfg) return Promise.resolve(cfg);
    return fetch(api("public-config")).then(function (r) { return r.json(); }).then(function (j) { cfg = j; return j; });
  }

  function init() {
    if (authReady) return authReady;
    authReady = loadConfig().then(function (c) {
      if (!c.sign_in) throw new Error("Sign-in isn't set up yet (AUTH_SECRET missing).");
      tok = store(TOKEN_KEY);
      if (tok) { try { user = JSON.parse(store(USER_KEY) || "null"); } catch (_) { user = null; } }
      if (tok && !user) forget();
      return user;
    });
    return authReady;
  }

  function token() { return Promise.resolve(tok); }

  // `opts.keepalive` lets a request finish after the page is hidden or unloaded: used for the last location
  // fix as the tradie switches to their maps app.
  function http(method, path, body, opts) {
    return token().then(function (t) {
      var h = { "Content-Type": "application/json" };
      if (t) h.Authorization = "Bearer " + t;
      var req = { method: method, headers: h, body: body === undefined || method === "GET" ? undefined : JSON.stringify(body) };
      if (opts && opts.keepalive) req.keepalive = true;
      return fetch(api(path), req).then(function (r) { noteRequest(true); return r; }, function (e) { noteRequest(false); throw e; });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          if (r.status === 401 && j.error === "sign_in") forget();
          var e = new Error(j.message || "Something went wrong. Try again."); e.code = j.error; e.status = r.status; e.data = j; throw e;
        }
        return j;
      });
    }, function () { var e = new Error("No connection. Check your signal and try again."); e.code = "offline"; throw e; });
  }

  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); }

  /*
    Connection banner. Two different problems, and the difference matters to someone with a burst pipe:
    their phone has no signal, or our back end is unreachable. The first fixes itself; the second needs a
    phone call, so that banner carries the number and a link to a page that works without us.
    Requests that fail while offline are not errors worth a dialog -- the app polls, so it catches up.
  */
  var netBad = 0;
  function connectionBanner() {
    var el = document.getElementById("wr-net");
    if (!el) {
      el = document.createElement("div");
      el.id = "wr-net";
      el.setAttribute("role", "status");
      el.style.cssText = "position:fixed;left:0;right:0;top:0;z-index:60;padding:9px 14px;text-align:center;"
        + "font:13px/1.35 system-ui,-apple-system,sans-serif;background:#fff4d6;color:#1a1d21;border-bottom:1px solid #e8d48a";
      el.hidden = true;
      document.body.appendChild(el);
    }
    var C = window.TT_CONFIG || {};
    var offline = typeof navigator !== "undefined" && navigator.onLine === false;
    var unreachable = !offline && netBad >= 3;
    el.hidden = !(offline || unreachable);
    if (el.hidden) return;
    el.innerHTML = offline
      ? "<b>You're offline.</b> We'll pick up where you left off as soon as you're back."
      : "<b>We can't reach WizzRepairs.</b> If this is an emergency, call us on " + esc(C.supportPhone || "")
        + ' &middot; <a href="help.html">What to do</a>';
  }
  function noteRequest(ok) {
    netBad = ok ? 0 : Math.min(netBad + 1, 9);
    connectionBanner();
  }
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("online", function () { netBad = 0; connectionBanner(); window.dispatchEvent(new Event("wr-reconnected")); });
    window.addEventListener("offline", connectionBanner);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", connectionBanner); else connectionBanner();
  }

  // ---------------------------------------------------------------- phone sign-in sheet
  function e164(v) {
    var d = String(v || "").replace(/[^\d+]/g, "");
    if (/^\+614\d{8}$/.test(d)) return d;
    if (/^04\d{8}$/.test(d)) return "+61" + d.slice(1);
    if (/^614\d{8}$/.test(d)) return "+" + d;
    return null;
  }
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
          '<button class="btn btn-primary" data-verify>Continue</button><button class="link" data-again>Send a new code</button>' +
          '<p class="small muted" data-help hidden></p></div>' +
          '<p class="danger" data-err role="alert"></p>' +
          '<button class="link" data-close>Cancel</button></div>';
        host.appendChild(m);
        var phoneIn = m.querySelector('[data-step=phone] input'), codeIn = m.querySelector('[data-step=code] input'), err = m.querySelector("[data-err]");
        var num = null, helpTimer = null;
        function close(ok) { clearTimeout(helpTimer); m.remove(); if (!ok) reject(Object.assign(new Error("Sign-in cancelled"), { code: "cancelled" })); }
        function busy(b, on, label) { b.disabled = on; if (label) b.textContent = label; }

        function send() {
          err.textContent = "";
          num = e164(phoneIn.value);
          if (!num) { err.textContent = "Enter an Australian mobile, like 0400 000 000."; phoneIn.focus(); return; }
          var b = m.querySelector("[data-send]"); busy(b, true, "Sending");
          http("POST", "auth/start", { phone: num }).then(function (r) {
            m.querySelector("[data-step=phone]").hidden = true; m.querySelector("[data-step=code]").hidden = false;
            // Nothing after half a minute usually means the wrong number, not a broken service. Say the number
            // back to them: it is the mistake they can actually find.
            var help = m.querySelector("[data-help]");
            clearTimeout(helpTimer);
            helpTimer = setTimeout(function () {
              var C = window.TT_CONFIG || {};
              help.hidden = false;
              help.innerHTML = "No code yet? Check we have the right number: <b>" + esc(num) + "</b>. Texts can take a few minutes in poor reception. "
                + "Send a new code, or call us on " + esc(C.supportPhone || "") + ".";
            }, 30000);
            // Only ever set when no SMS provider is configured, i.e. local development.
            if (r && r.dev_code) { codeIn.value = r.dev_code; err.textContent = "Development mode: code " + r.dev_code; }
            codeIn.focus();
          }).catch(function (e) { err.textContent = e.message; }).then(function () { busy(b, false, "Text me a code"); });
        }

        function verify() {
          err.textContent = "";
          var code = codeIn.value.replace(/\D/g, "");
          if (code.length !== 6) { err.textContent = "The code is 6 digits."; return; }
          var b = m.querySelector("[data-verify]"); busy(b, true, "Checking");
          http("POST", "auth/verify", { phone: num, code: code }).then(function (r) {
            tok = r.token; user = r.user;
            store(TOKEN_KEY, tok); store(USER_KEY, JSON.stringify(user));
            close(true); resolve(user);
          }).catch(function (e) {
            err.textContent = e.message;
            busy(b, false, "Continue");
            // A dead code means starting over, not guessing again.
            if (e.code === "code_expired" || e.code === "no_code" || e.code === "too_many") again();
          });
        }

        function again() { clearTimeout(helpTimer); m.querySelector("[data-help]").hidden = true; m.querySelector("[data-step=phone]").hidden = false; m.querySelector("[data-step=code]").hidden = true; codeIn.value = ""; }

        m.querySelector("[data-send]").addEventListener("click", send);
        m.querySelector("[data-verify]").addEventListener("click", verify);
        codeIn.addEventListener("input", function () { if (codeIn.value.replace(/\D/g, "").length === 6) verify(); });
        m.querySelector("[data-again]").addEventListener("click", function () { err.textContent = ""; again(); });
        m.querySelector("[data-close]").addEventListener("click", function () { close(false); });
        phoneIn.focus();
      });
    });
  }

  function signOut() { forget(); return Promise.resolve(); }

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

  window.TT_live = { init: init, token: token, http: http, signIn: signIn, signOut: signOut, user: function () { return user; }, e164: e164,
    enablePush: enablePush, pushState: pushState, stripe: stripe, config: loadConfig, every: every };
})();
