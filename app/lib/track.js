/*
  Sending the tradie's position while they drive to a job.

  What this is honest about: a web app cannot do this in the background. iOS suspends a backgrounded tab within
  seconds and Android throttles it, so the moment the tradie switches to Google Maps or pockets the phone, the
  fixes stop. We do three things about that rather than pretend otherwise:
    - hold a screen wake lock while tracking, so the tab stays alive if the app is left in front;
    - send a fix immediately whenever the app comes back to the foreground, so even a pocketed phone emits a
      point at every traffic light they check it;
    - tell the server the time of every fix, so the customer's map can say "2 min ago" or stop showing a van
      that isn't moving, instead of quietly lying about where someone is.
  Background tracking needs a native app. That's a real decision to make later, not something to fake here.

  Permission: we never trigger the browser prompt cold. A dismissed prompt on a phone is close to permanent and
  the tradie has no idea what they just refused, so we explain first in our own words, and they tap to continue.
*/
(function () {
  var T = (window.TT_CONFIG || {}).tracking || {};
  var state = { on: false, jobId: null, watch: null, lock: null, lastSent: 0, lastPos: null, send: null, onFix: null };

  function supported() { return !!(navigator.geolocation && window.isSecureContext); }

  // What the browser thinks, without asking the user anything. Not everywhere supports this; "prompt" is the
  // safe assumption when it doesn't.
  function permission() {
    if (!supported()) return Promise.resolve("unsupported");
    if (!navigator.permissions || !navigator.permissions.query) return Promise.resolve("prompt");
    return navigator.permissions.query({ name: "geolocation" }).then(function (s) { return s.state; }).catch(function () { return "prompt"; });
  }

  // Trigger the real prompt. Called from a tap, right after our own explanation.
  function ask() {
    return new Promise(function (resolve) {
      if (!supported()) return resolve("unsupported");
      navigator.geolocation.getCurrentPosition(
        function () { resolve("granted"); },
        function (e) { resolve(e.code === 1 ? "denied" : "unavailable"); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  function metres(a, b) {
    if (!a || !b) return Infinity;
    var R = 6371008.8, p = Math.PI / 180;
    var dLat = (b.lat - a.lat) * p, dLng = (b.lng - a.lng) * p;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * p) * Math.cos(b.lat * p) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // Keep the screen awake so the page keeps running. Best effort: unsupported on some browsers, and the browser
  // drops it whenever the tab is hidden, so it gets re-taken on return to the foreground.
  function hold() {
    if (!navigator.wakeLock || state.lock) return;
    navigator.wakeLock.request("screen").then(function (l) {
      state.lock = l;
      l.addEventListener("release", function () { state.lock = null; });
    }).catch(function () { /* a tradie with the screen off is still a working tradie */ });
  }
  function release() { if (state.lock) { try { state.lock.release(); } catch (_) {} state.lock = null; } }

  function post(pos, force) {
    var p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    var now = Date.now();
    var moved = metres(state.lastPos, p);
    var due = now - state.lastSent >= (T.pingSeconds || 20) * 1000;
    // Either enough time has passed or they've actually gone somewhere. A phone sitting on a bench reports a
    // new "position" every second or two from noise alone; there's no reason to carry that to the server.
    if (!force && !due && moved < (T.minMoveMetres || 60)) return;
    if (pos.coords.accuracy && pos.coords.accuracy > (T.maxAccuracyMetres || 2000)) return;

    state.lastSent = now; state.lastPos = p;
    var body = { lat: p.lat, lng: p.lng, accuracy: Math.round(pos.coords.accuracy || 0) };
    if (pos.coords.heading != null && !isNaN(pos.coords.heading) && pos.coords.speed > 0.7) body.heading = Math.round(pos.coords.heading);
    if (state.onFix) state.onFix(p, null);
    state.send(body).then(function (r) { if (state.onFix) state.onFix(p, r); }).catch(function () { /* a dropped fix is not worth a message */ });
  }

  function onVisible() {
    if (!state.on) return;
    if (document.visibilityState !== "visible") return;
    hold();
    // Back in the foreground: say where they are now, however long the gap was.
    navigator.geolocation.getCurrentPosition(function (pos) { post(pos, true); }, function () {}, { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 });
  }

  /*
    Start sending. `send(body)` does the actual request (pro.js owns the API client); `onFix(point, reply)` is
    called locally as each fix is taken so the map moves without waiting for a round trip.
  */
  function start(jobId, send, onFix) {
    if (!supported()) return false;
    if (state.on && state.jobId === jobId) return true;
    stop();
    state.on = true; state.jobId = jobId; state.send = send; state.onFix = onFix;
    state.lastSent = 0; state.lastPos = null;
    state.watch = navigator.geolocation.watchPosition(
      function (pos) { post(pos, false); },
      function (e) { if (e.code === 1) stop(); },   // permission withdrawn mid-job: stop, don't nag
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
    hold();
    document.addEventListener("visibilitychange", onVisible);
    return true;
  }

  function stop() {
    if (state.watch != null) navigator.geolocation.clearWatch(state.watch);
    document.removeEventListener("visibilitychange", onVisible);
    release();
    state.on = false; state.jobId = null; state.watch = null; state.send = null; state.onFix = null;
  }

  // One fix, for the moment they tap "I've arrived": worth recording because that tap takes the customer's money.
  function once(timeout) {
    return new Promise(function (resolve) {
      if (!supported()) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        function (pos) { resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy || 0) }); },
        function () { resolve(null); },
        { enableHighAccuracy: true, timeout: timeout || 6000, maximumAge: 15000 }
      );
    });
  }

  window.WR_TRACK = { supported: supported, permission: permission, ask: ask, start: start, stop: stop, once: once,
    running: function () { return state.on; } };
})();
