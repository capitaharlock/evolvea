// Service Worker — network-first con fallback a cache. Evita servir versiones viejas.

const CACHE = 'evolvea-v130';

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
  // Solo interceptamos MISMO ORIGEN. Los CDN externos (maps, etc.) van directos:
  // así el SW nunca puede romper la carga de un recurso de terceros.
  if (url.origin !== self.location.origin) return;

  // Network-first: prueba red, cachea si OK; si red falla, sirve del cache.
  // IMPORTANTE: respondWith NUNCA debe resolver a undefined (rompe con
  // "Failed to convert value to 'Response'"). Siempre devolvemos una Response.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(e.request);
        if (cached) return cached;
        // Sin red y sin cache: para navegaciones sirve el index; si no, error limpio.
        if (e.request.mode === 'navigate') {
          const index = await caches.match('/index.html') || await caches.match('/');
          if (index) return index;
        }
        return Response.error();
      }),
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
