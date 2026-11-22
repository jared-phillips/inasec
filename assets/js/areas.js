/*
  "Where we work" on the home page: the launch-zone suburbs as a shaded area on a map, plus the list.
  Suburbs come from config.js zoneAreas. The map (MapLibre + OpenFreeMap, no key) only loads when the
  section scrolls into view, and if it can't load the list still says everything.
*/
(function () {
  var C = window.TT_CONFIG || {}, areas = C.zoneAreas || [];
  var box = document.getElementById("area-map"), list = document.getElementById("area-list");
  if (list) list.innerHTML = areas.map(function (a) { return "<li>" + a.name + " " + a.pc + "</li>"; }).join("");
  if (!box || !areas.length) return;

  var SRC = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist/maplibre-gl.js";
  var CSS = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist/maplibre-gl.css";
  var STYLE = (C.tracking || {}).tiles || "https://tiles.openfreemap.org/styles/positron";

  function load() {
    if (window.maplibregl) return Promise.resolve(window.maplibregl);
    return new Promise(function (resolve, reject) {
      var l = document.createElement("link"); l.rel = "stylesheet"; l.href = CSS; document.head.appendChild(l);
      var s = document.createElement("script"); s.src = SRC; s.async = true;
      s.onload = function () { window.maplibregl ? resolve(window.maplibregl) : reject(new Error("no maplibre")); };
      s.onerror = reject; document.head.appendChild(s);
    });
  }

  // A rough disc around each suburb's centre. Together they make the covered area.
  function disc(a, km) {
    var pts = [], n = 40, dLat = km / 110.574, dLng = km / (111.32 * Math.cos(a.lat * Math.PI / 180));
    for (var i = 0; i <= n; i++) { var t = (i / n) * 2 * Math.PI; pts.push([a.lng + dLng * Math.cos(t), a.lat + dLat * Math.sin(t)]); }
    return { type: "Feature", properties: { name: a.name }, geometry: { type: "Polygon", coordinates: [pts] } };
  }

  function fail() { box.innerHTML = '<div class="area-fallback">' + areas.map(function (a) { return a.name; }).join(" · ") + "</div>"; }

  function draw() {
    load().then(function (gl) {
      var lngs = areas.map(function (a) { return a.lng; }), lats = areas.map(function (a) { return a.lat; });
      var map = new gl.Map({ container: box, style: STYLE, interactive: true, scrollZoom: false, dragRotate: false, pitchWithRotate: false,
        bounds: [[Math.min.apply(null, lngs) - 0.02, Math.min.apply(null, lats) - 0.015], [Math.max.apply(null, lngs) + 0.02, Math.max.apply(null, lats) + 0.015]],
        fitBoundsOptions: { padding: 24 }, attributionControl: { compact: true } });
      map.addControl(new gl.NavigationControl({ showCompass: false }), "top-right");
      map.on("load", function () {
        map.addSource("zone", { type: "geojson", data: { type: "FeatureCollection", features: areas.map(function (a) { return disc(a, 1.25); }) } });
        map.addLayer({ id: "zone-fill", type: "fill", source: "zone", paint: { "fill-color": "#FF5A1F", "fill-opacity": 0.18 } });
        map.addLayer({ id: "zone-line", type: "line", source: "zone", paint: { "line-color": "#C2410C", "line-opacity": 0.35, "line-width": 1 } });
        // On a phone the suburbs are too close together to label legibly; the list above names them.
        if (box.clientWidth >= 560) areas.forEach(function (a) {
          var el = document.createElement("div"); el.className = "area-label"; el.textContent = a.name.split(",")[0];
          new gl.Marker({ element: el }).setLngLat([a.lng, a.lat]).addTo(map);
        });
      });
      map.on("error", function (e) { if (e && e.error && /style/i.test(String(e.error.message))) fail(); });
    }).catch(fail);
  }

  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (es) { if (es.some(function (e) { return e.isIntersecting; })) { io.disconnect(); draw(); } }, { rootMargin: "200px" });
    io.observe(box);
  } else draw();
})();
