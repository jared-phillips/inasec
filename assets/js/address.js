/*
  Address autofill for the home page and the customer app.

  Uses Photon (photon.komoot.io), a free search over OpenStreetMap data that needs no key, limited to greater
  Sydney and biased to the launch zone. Swap PROVIDER for Google Places later if we want; the rest stays.
  Only what the person types is sent, after they pause typing, and only once they've typed 3 characters.

  WR_ADDRESS.attach(input)  adds the suggestions list. Picking one fills the input in our format
                            ("12 Arden Street, Coogee NSW 2034") and fires an "input" event, plus an
                            "address:pick" event with { label, postcode, lat, lng }.
  WR_ADDRESS.remember(v) / .recall()  carry the address from the home page into the app (per browser).
*/
(function () {
  var PROVIDER = "https://photon.komoot.io/api/";
  var BBOX = "150.50,-34.20,151.40,-33.55";       // greater Sydney
  var BIAS = { lat: -33.915, lon: 151.255 };      // Eastern Suburbs
  var KEY = "wr_address";
  var STATES = { "New South Wales": "NSW", "Victoria": "VIC", "Queensland": "QLD", "Australian Capital Territory": "ACT" };

  function css() {
    if (document.getElementById("wr-addr-css")) return;
    var s = document.createElement("style"); s.id = "wr-addr-css";
    s.textContent = ".wr-addr{position:relative}.wr-addr-list{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:50;margin:0;padding:4px;list-style:none;" +
      "background:#fff;color:#1a1d21;border-radius:12px;box-shadow:0 8px 28px rgba(16,24,40,.18);max-height:280px;overflow:auto}" +
      ".wr-addr-list li{padding:11px 12px;border-radius:8px;cursor:pointer;font:500 .95rem/1.3 inherit;text-align:left}" +
      ".wr-addr-list li small{display:block;color:#5f6671;font-weight:400;font-size:.82rem;margin-top:2px}" +
      ".wr-addr-list li[aria-selected=true],.wr-addr-list li:hover{background:#eef2ff}" +
      ".wr-addr-list .wr-addr-credit{cursor:default;font-size:.72rem;color:#8a9099;padding:6px 12px}.wr-addr-list .wr-addr-credit:hover{background:none}";
    document.head.appendChild(s);
  }

  function label(p) {
    var street = [p.housenumber, p.street].filter(Boolean).join(" ") || (p.type === "street" ? p.name : p.name);
    var suburb = p.district || p.locality || p.city || "";
    var state = STATES[p.state] || p.state || "";
    var tail = [suburb, [state, p.postcode].filter(Boolean).join(" ")].filter(Boolean).join(" ");
    return { main: street || suburb, full: [street, tail].filter(Boolean).join(", ") };
  }

  function search(q) {
    var u = PROVIDER + "?q=" + encodeURIComponent(q) + "&limit=6&lang=en&bbox=" + BBOX + "&lat=" + BIAS.lat + "&lon=" + BIAS.lon;
    return fetch(u).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (j) {
      var seen = {};
      return (j.features || []).map(function (f) {
        var p = f.properties || {}, l = label(p), c = (f.geometry || {}).coordinates || [];
        return { label: l.full, main: l.main, postcode: p.postcode || null, lat: c[1], lng: c[0], hasNumber: !!p.housenumber };
      }).filter(function (x) { if (!x.label || seen[x.label]) return false; seen[x.label] = 1; return true; });
    });
  }

  function attach(input) {
    if (!input || input._wrAddr) return;
    input._wrAddr = true; css();
    var wrap = input.parentNode;
    if (getComputedStyle(wrap).position === "static") wrap.classList.add("wr-addr");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("role", "combobox"); input.setAttribute("aria-autocomplete", "list"); input.setAttribute("aria-expanded", "false");
    var list = document.createElement("ul"); list.className = "wr-addr-list"; list.setAttribute("role", "listbox"); list.hidden = true;
    list.id = (input.id || "addr") + "-list"; input.setAttribute("aria-controls", list.id);
    wrap.appendChild(list);
    var items = [], at = -1, timer = null, last = "";

    function close() { list.hidden = true; input.setAttribute("aria-expanded", "false"); at = -1; }
    function draw() {
      if (!items.length) return close();
      list.innerHTML = items.map(function (x, i) {
        var rest = x.label.slice(x.main.length).replace(/^,\s*/, "");
        return '<li role="option" data-i="' + i + '" aria-selected="' + (i === at) + '">' + esc(x.main) + (rest ? "<small>" + esc(rest) + "</small>" : "") + "</li>";
      }).join("") + '<li class="wr-addr-credit" aria-hidden="true">Addresses © OpenStreetMap contributors</li>';
      list.hidden = false; input.setAttribute("aria-expanded", "true");
    }
    function pick(i) {
      var x = items[i]; if (!x) return;
      // OpenStreetMap often knows the street but not every house on it. Keep the number (and unit) they typed.
      var typed = (input.value.match(/^\s*((?:\d+[a-z]?\s*\/\s*)?\d+[a-z]?)\s+\S/i) || [])[1];
      var lbl = !x.hasNumber && typed && !/^\d/.test(x.label) ? typed.replace(/\s+/g, "") + " " + x.label : x.label;
      x = Object.assign({}, x, { label: lbl });
      input.value = lbl; close(); last = lbl;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new CustomEvent("address:pick", { bubbles: true, detail: x }));
      remember(x.label);
    }
    input.addEventListener("input", function () {
      var q = input.value.trim();
      if (q === last) return;
      last = q; clearTimeout(timer);
      if (q.length < 3) { items = []; return close(); }
      timer = setTimeout(function () {
        search(q).then(function (r) { if (input.value.trim() !== q) return; items = r; at = -1; draw(); }).catch(function () { items = []; close(); });
      }, 250);
    });
    input.addEventListener("keydown", function (e) {
      if (list.hidden) return;
      if (e.key === "ArrowDown") { at = Math.min(items.length - 1, at + 1); draw(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { at = Math.max(0, at - 1); draw(); e.preventDefault(); }
      else if (e.key === "Enter" && at > -1) { pick(at); e.preventDefault(); }
      else if (e.key === "Escape") close();
    });
    list.addEventListener("mousedown", function (e) { var li = e.target.closest("[data-i]"); if (li) { e.preventDefault(); pick(+li.getAttribute("data-i")); } });
    input.addEventListener("blur", function () { setTimeout(close, 150); remember(input.value); });
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function remember(v) { try { if (v && String(v).trim()) sessionStorage.setItem(KEY, String(v).trim()); } catch (_) {} }
  function recall() { try { return sessionStorage.getItem(KEY) || ""; } catch (_) { return ""; } }

  window.WR_ADDRESS = { attach: attach, search: search, remember: remember, recall: recall };
})();
