/* Offline launch. Keeps this site's own files so the app opens at once, with or without a connection.
   Nothing from the API is ever stored here: only the files listed below, filled in by scripts/offline-shell.mjs at build time.
   Unfilled (the list is empty) it removes anything an earlier version kept and then does nothing. */
'use strict';
var VERSION = 'dev';
var FILES = [];
var PREFIX = 'olora-shell-', NAME = PREFIX + VERSION;
var urls = FILES.map(function (f) { return new URL(f, self.location.href).pathname; });

self.addEventListener('install', function (event) {
  event.waitUntil((FILES.length ? caches.open(NAME).then(function (cache) {
    return Promise.all(FILES.map(function (f) {
      // 'reload' skips the browser's HTTP cache, so one version never mixes old and new files.
      return fetch(f, { cache: 'reload' }).then(function (r) { if (!r.ok || r.redirected) throw new Error(f + ' ' + r.status); return cache.put(new URL(f, self.location.href).pathname, r); });
    }));
  }) : Promise.resolve()).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (names) {
    return Promise.all(names.filter(function (n) { return n.indexOf(PREFIX) === 0 && (n !== NAME || !FILES.length); }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  var request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return; // the API and every other site: untouched
  var path = url.pathname;
  if (path === new URL('./', self.location.href).pathname) path = new URL('index.html', self.location.href).pathname;
  if (urls.indexOf(path) < 0) return;
  // The query (for example the code Google sign-in returns with) stays in the page's address; the file is the same.
  event.respondWith(caches.open(NAME).then(function (cache) { return cache.match(path); }).then(function (hit) { return hit || fetch(request); }));
});

/* Notifications from the server: generic text only. Tapping one opens the screen it is about. */
var PLACES = ['introductions', 'connections', 'communities', 'verification', 'reviews', 'problems'];
self.addEventListener('push', function (event) {
  var d = {}; try { d = event.data ? event.data.json() : {}; } catch (e) { d = {}; }
  var body = typeof d.body === 'string' ? d.body.slice(0, 120) : 'You have a new update.';
  event.waitUntil(self.registration.showNotification('Olora', { body: body, tag: typeof d.tag === 'string' ? d.tag.slice(0, 40) : 'olora', icon: 'icon-192.png', badge: 'icon-192.png', data: { open: PLACES.indexOf(d.open) >= 0 ? d.open : '' } }));
});
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var open = event.notification.data && event.notification.data.open || '', target = new URL(open ? './?open=' + open : './', self.location.href).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { var c = list[i]; if (new URL(c.url).origin === self.location.origin && 'focus' in c) return c.focus().then(function (w) { if (open && w && w.navigate) return w.navigate(target); }); }
    return self.clients.openWindow(target);
  }));
});
