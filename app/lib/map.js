/*
  The map, shared by the customer app and the tradie app.

  MapLibre is ~270KB gzipped, which is real money on a tradie's phone plan, so it is fetched the first time a
  map is actually shown and never on app start. Everything degrades to no map at all: if the script doesn't
  load, or the browser has no WebGL, callers get null back and keep their arrival time and timeline.

  Basemap is OpenFreeMap: OpenStreetMap data, no API key, no request cap, commercial use allowed. Attribution
  is a condition of using it and MapLibre draws it from the style, so leave the control alone.
*/
(function () {
  var SRC = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist/maplibre-gl.js";
  var CSS = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist/maplibre-gl.css";
  var loading = null;

  function load() {
    if (window.maplibregl) return Promise.resolve(window.maplibregl);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var css = document.createElement("link");
      css.rel = "stylesheet"; css.href = CSS;
      document.head.appendChild(css);
      var s = document.createElement("script");
      s.src = SRC; s.async = true;
      s.onload = function () { window.maplibregl ? resolve(window.maplibregl) : reject(new Error("maplibre missing")); };
      s.onerror = function () { loading = null; reject(new Error("maplibre blocked")); };
      document.head.appendChild(s);
    });
    return loading;
  }

  function dot(kind) {
    var el = document.createElement("div");
    el.className = "mk mk-" + kind;
    if (kind === "me") el.innerHTML = '<span class="mk-pulse"></span><span class="mk-core"></span><span class="mk-head"></span>';
    return el;
  }

  /*
    Put a map in `el`. Returns a handle, or null if maps can't run here.
      setMe({lat,lng,heading})  the moving one
      setDest({lat,lng})        where the job is; may never be called if the address didn't geocode
      stale(bool)              fade the moving marker when the fixes stopped coming, so nobody reads a
                               stationary van as "they're parked outside"
      destroy()
  */
  function create(el, opts) {
    opts = opts || {};
    var handle = { ready: false }, map = null, me = null, dest = null, fitted = false;
    var queued = { me: null, dest: opts.dest || null };

    handle.setMe = function (p) { queued.me = p; if (map) place(); };
    handle.setDest = function (p) { queued.dest = p; if (map) place(); };
    handle.stale = function (on) { el.classList.toggle("map-stale", !!on); };
    handle.destroy = function () {
      queued.me = queued.dest = null;
      if (map) { try { map.remove(); } catch (_) {} }
      map = me = dest = null; handle.ready = false; el.innerHTML = "";
    };

    function place() {
      var gl = window.maplibregl;
      if (queued.dest) {
        if (!dest) dest = new gl.Marker({ element: dot("dest"), anchor: "bottom" }).setLngLat([queued.dest.lng, queued.dest.lat]).addTo(map);
        else dest.setLngLat([queued.dest.lng, queued.dest.lat]);
      }
      if (queued.me) {
        if (!me) me = new gl.Marker({ element: dot("me") }).setLngLat([queued.me.lng, queued.me.lat]).addTo(map);
        else me.setLngLat([queued.me.lng, queued.me.lat]);
        var head = me.getElement().querySelector(".mk-head");
        if (head) {
          var h = queued.me.heading;
          head.style.display = h == null ? "none" : "";
          if (h != null) head.style.transform = "rotate(" + h + "deg)";
        }
      }
      frame();
    }

    // Keep both points comfortably in view. Once the person has dragged the map, stop yanking it around.
    function frame() {
      var gl = window.maplibregl;
      if (!map || map.__touched) return;
      var pts = [queued.me, queued.dest].filter(Boolean);
      if (!pts.length) return;
      if (pts.length === 1) { map.easeTo({ center: [pts[0].lng, pts[0].lat], zoom: fitted ? map.getZoom() : 14, duration: fitted ? 700 : 0 }); fitted = true; return; }
      var b = new gl.LngLatBounds();
      pts.forEach(function (p) { b.extend([p.lng, p.lat]); });
      map.fitBounds(b, { padding: 56, maxZoom: 15.5, duration: fitted ? 700 : 0 });
      fitted = true;
    }

    load().then(function (gl) {
      if (!gl.supported || gl.supported()) {
        var start = queued.me || queued.dest || { lat: -33.92, lng: 151.25 };
        map = new gl.Map({
          container: el,
          style: (window.TT_CONFIG.tracking || {}).tiles,
          center: [start.lng, start.lat], zoom: 13,
          attributionControl: { compact: true },   // required by OpenFreeMap; compact so it fits a phone
          dragRotate: false, pitchWithRotate: false, touchZoomRotate: false,
          cooperativeGestures: !!opts.inPage,      // inside a scrolling screen, don't hijack a one-finger swipe
        });
        map.on("dragstart", function () { map.__touched = true; });
        map.on("load", function () { handle.ready = true; place(); if (opts.onReady) opts.onReady(); });
      } else if (opts.onFail) { opts.onFail(); }
    }).catch(function () { if (opts.onFail) opts.onFail(); });

    return handle;
  }

  window.WR_MAP = { load: load, create: create };
})();
