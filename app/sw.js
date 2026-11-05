/*
  WizzRepairs service worker: shows push notifications, opens the right screen when tapped, and keeps one page
  available when everything else is down.

  help.html is the only thing cached. It carries the phone number and what to do while you wait, so it has to
  survive an outage and a dead mobile signal. Nothing else is cached on purpose: a stale copy of an app that
  books emergency tradies is worse than no copy.
*/
var HELP = "help-v1";
var HELP_FILES = ["help.html", "../assets/css/tokens.css", "../assets/css/site.css", "../assets/brand/wizzrepairs-logo.svg"];

self.addEventListener("install", function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(HELP).then(function (c) { return c.addAll(HELP_FILES); }).catch(function () {}));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then(function (keys) { return Promise.all(keys.filter(function (k) { return k !== HELP; }).map(function (k) { return caches.delete(k); })); }),
  ]));
});
// Only ever the help page and what it needs to render. API calls and the apps themselves always go to the network.
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (!/(^|\/)help\.html$/.test(url.pathname) && !/\/assets\/(css|brand)\//.test(url.pathname)) return;
  e.respondWith(fetch(e.request).catch(function () { return caches.match(e.request, { ignoreSearch: true }); }));
});
self.addEventListener("push", function (e) {
  var d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "WizzRepairs", body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "WizzRepairs", {
    body: d.body || "", tag: d.tag, renotify: !!d.tag, icon: "../assets/brand/icon-192.png", badge: "../assets/brand/icon-192.png",
    data: { url: d.url || "./" }, requireInteraction: /New job/.test(d.title || "")
  }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var url = new URL(e.notification.data.url, self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { var c = list[i]; if (c.url.split("#")[0] === url.split("#")[0]) { c.navigate(url).catch(function () {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
