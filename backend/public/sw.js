const CACHE = 'docutrack-local-v58';
const SHELL = ['./', './index.html', './app.css?v=53', './app.js?v=58', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/cdm-seal.png', './icons/docutrack-logo.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    // Always get the current design online; retain the last page for offline use.
    e.respondWith(fetch(e.request, { cache: 'no-store' }).then(response => {
      if (response.ok && response.headers.get('Content-Type')?.includes('text/html')) {
        const copy = response.clone();
        e.waitUntil(caches.open(CACHE).then(cache => cache.put('./index.html', copy)));
      }
      return response;
    }).catch(async () => await caches.match('./index.html') || Response.error()));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)).catch(() => Response.error()));
});

// Push from a server (for example Web Push). The payload is JSON: { title, body, url, tag }.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'DocuTrack', {
    body: d.body || '', tag: d.tag, icon: './icons/icon-192.png', badge: './icons/icon-192.png', data: { url: d.url || '#/alerts' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '#/alerts', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    if (open) return open.focus().then(c => (c && c.navigate ? c.navigate(url) : null)).catch(() => null);
    return clients.openWindow(url);
  }));
});



