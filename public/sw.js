/* Service Worker pembersih cache PWA versi lama */
globalThis.addEventListener('install', () => {
  globalThis.skipWaiting();
});

globalThis.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (globalThis.caches) {
        const cacheNames = await globalThis.caches.keys();
        await Promise.all(cacheNames.map((name) => globalThis.caches.delete(name)));
      }
      await globalThis.registration.unregister();
      const windowClients = await globalThis.clients.matchAll({ type: 'window' });
      windowClients.forEach((client) => {
        if (typeof client.navigate === 'function') {
          client.navigate(client.url);
        }
      });
    })()
  );
});