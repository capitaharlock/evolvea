// Service Worker — network-first con fallback a cache. Evita servir versiones viejas.

const CACHE = 'evolvea-v118';

self.addEventListener('install', (e) => { self.skipWaiting(); });

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/') || url.host.endsWith('workers.dev')) return;
  if (url.origin !== self.location.origin && !url.host.endsWith('unpkg.com')) return;

  // Network-first: prueba red, cachea si OK; si red falla, sirve del cache.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});

// Web Push
self.addEventListener('push', (e) => {
  let data = { title: 'Coach', body: '', url: '/' };
  try { if (e.data) data = { ...data, ...e.data.json() }; } catch {}
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url || '/' },
      tag: data.tag || 'coach',
      renotify: true,
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const targetUrl = e.notification.data?.url || '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Si hay una ventana ya abierta, focusarla + navegar a la URL deseada
    for (const c of all) {
      if ('focus' in c) {
        try { await c.focus(); } catch {}
        try { c.postMessage({ type: 'navigate', url: targetUrl }); } catch {}
        return;
      }
    }
    return self.clients.openWindow(targetUrl);
  })());
});

self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'coach-sync') e.waitUntil(fetch('/api/coach/check', { method: 'POST' }).catch(() => {}));
});
