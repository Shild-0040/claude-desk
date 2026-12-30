/* Claude Desk · notification click router only.
 * Intentionally has NO fetch/cache handlers: it must never intercept or serve app files. */
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const key = typeof data.key === 'string' ? data.key : '';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      try {
        await client.focus();
        client.postMessage({ type: 'cad-open', key });
        return;
      } catch (_) { /* try the next window, or open a new one */ }
    }
    await self.clients.openWindow(url);
  })());
});
