// Offline shell: static files come from the network when it answers (so a new deploy shows at once) and from cache when offline. The API is never cached.
const CACHE = 'shell-v6';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/style.css', '/icon.svg', '/js/app.js', '/js/api.js', '/js/auth.js', '/js/chat.js', '/js/camera.js', '/js/settings.js', '/js/util.js', '/js/update.js', '/js/info.js', '/js/icons.js', '/js/emoji.js', '/js/background.js', '/js/admin.js', '/vendor/turbothemes/base.css', '/vendor/turbothemes/engine.global.js'])).then(() => self.skipWaiting())); });
// On activation drop old caches, take over, and if this replaced an older version, reload the open pages from here. The old page's own code may be too old to do it, so the worker does it.
self.addEventListener('activate', (e) => { e.waitUntil((async () => {
  const old = (await caches.keys()).filter((k) => k !== CACHE);
  await Promise.all(old.map((k) => caches.delete(k)));
  await self.clients.claim();
  if (old.length) for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url).catch(() => {});
})()); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    try {
      const r = await fetch(e.request);
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch {
      return (await c.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? c.match('/') : Response.error());
    }
  }));
});

// Web Push. Every push must show a notification (iOS drops subscriptions that do not).
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { /* plain text or empty */ }
  e.waitUntil(self.registration.showNotification(d.title || 'turbochat', { body: d.body || '', tag: d.tag, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs[0];
    if (c) { c.postMessage({ type: 'open', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
