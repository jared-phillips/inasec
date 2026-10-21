/* WizzRepairs service worker: shows push notifications and opens the right screen when tapped. */
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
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
