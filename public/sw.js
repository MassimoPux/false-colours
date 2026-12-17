// False Colours service worker.
// Lets the game open instantly from the home screen and show our own
// "Waking up the server…" screen while a sleeping free server starts.
// Always tries the network first, so updates arrive straight away.
//
// Render puts its own loading page in front of a sleeping free server. Our server
// tags every real response with an X-FC header, so anything without it (Render's
// page, an error, a timeout) is never saved, and the saved app is shown instead.
const CACHE = 'fc-shell-v1';
const NETWORK_TIMEOUT_MS = 3500;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k); // drop old copies
  await self.clients.claim();
})()));

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((r) => { clearTimeout(t); resolve(r); }, (err) => { clearTimeout(t); reject(err); });
  });
}
const isOurs = (res) => !!res && res.ok && res.headers.get('X-FC') === '1';

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === location.origin;
  if (sameOrigin && (url.pathname.startsWith('/api/') || url.pathname === '/healthz')) return; // live data: never cached

  const isPage = req.mode === 'navigate';
  const isLibrary = /cdn\.jsdelivr\.net|fonts\.(googleapis|gstatic)\.com/.test(url.host);
  if (!isPage && !sameOrigin && !isLibrary) return;

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = isPage ? '/' : req; // every page of the app is the same shell
    const cached = () => cache.match(key, { ignoreSearch: !isPage && sameOrigin });
    let res = null;
    try { res = await withTimeout(fetch(req), NETWORK_TIMEOUT_MS); } catch {}
    if (sameOrigin) {
      if (isOurs(res)) { cache.put(key, res.clone()); return res; }
      // Not our server (Render's waking page, an error, or too slow): use the saved app.
      const saved = await cached();
      if (saved) return saved;
      if (res) return res;
      throw new Error('offline');
    }
    // Code libraries and fonts from other sites.
    if (res && (res.ok || res.type === 'opaque')) { cache.put(key, res.clone()); return res; }
    const saved = await cached();
    if (saved) return saved;
    if (res) return res;
    throw new Error('offline');
  })());
});
