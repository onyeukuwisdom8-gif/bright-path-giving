/* Bright Path Giving service worker — lightweight offline shell.
   Precaches only the app shell (page, manifest, icons).
   The 24 MB story.mp4 is NEVER precached; it always streams from the
   network so it never fills the cache or breaks on range requests.
   Flutterwave checkout (cross-origin) always goes to the network and is
   never cached or intercepted. The #admin panel is a hash view of the
   same page whose state lives in localStorage; nothing about it is
   cached by this worker. */
const CACHE_NAME = 'bpg-v1';
const SHELL = [
  '/',
 '/index.html',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-512-maskable.png',
  '/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never touch anything off-origin (Flutterwave checkout, Google Fonts).
  if (url.origin !== self.location.origin) return;
  // Never cache or intercept the video — always stream it from the network.
  if (url.pathname === '/story.mp4' || req.destination === 'video' || req.destination === 'audio') {
    return;
  }
  // Never cache or intercept the chat API — messages must always go to
  // the network so the visitor sees coordinator replies live.
  if (url.pathname.startsWith('/api/')) {
    return;
  }
  // Page navigations: network first, cached shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || caches.match('/')))
    );
    return;
  }
  // Other same-origin files: serve from cache when present, else network.
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req))
  );
});
