// Small app-shell service worker per PRD 7.6 (A42 fallback) and offline-and-caching.md.
// Caches shared non-member assets only; member-scoped data lives in IndexedDB and is wiped on sign-out/401.

const SHELL_CACHE = 'ms-shell-v1';
const PAGES_CACHE = 'ms-pages-v1';
const ART_CACHE = 'ms-art-v1';
const MAX_ART_ENTRIES = 100;
const CATALOGUE_URL = '/catalogue-lite.v1.json';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll([CATALOGUE_URL]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL_CACHE, PAGES_CACHE, ART_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => (keep.has(key) ? Promise.resolve(true) : caches.delete(key))),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function trimArtCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_ART_ENTRIES) return;
  const excess = keys.slice(0, keys.length - MAX_ART_ENTRIES);
  await Promise.all(excess.map((req) => cache.delete(req)));
}

function isAppleArtRequest(url) {
  return (
    url.protocol === 'https:' &&
    url.hostname.endsWith('.mzstatic.com') &&
    /\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(url.pathname)
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept or cache API calls in shared Cache Storage.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    return;
  }

  // Bundled offline catalogue: cache-first.
  if (url.origin === self.location.origin && url.pathname === CATALOGUE_URL) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          void cache.put(request, response.clone());
        }
        return response;
      }),
    );
    return;
  }

  // Immutable Next.js static bundles: cache-first for offline app shell.
  if (
    url.origin === self.location.origin &&
    url.pathname.startsWith('/_next/static/')
  ) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          void cache.put(request, response.clone());
        }
        return response;
      }),
    );
    return;
  }

  // Apple CDN album art: cache-first, capped at 100 images (PRD 7.5).
  if (isAppleArtRequest(url)) {
    event.respondWith(
      caches.open(ART_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok || response.type === 'opaque') {
          await cache.put(request, response.clone());
          await trimArtCache(cache);
        }
        return response;
      }),
    );
    return;
  }

  // Protected app shell navigations (/, /search, /discover, /insights): network-first, fallback to cached shell offline.
  if (
    request.mode === 'navigate' &&
    url.origin === self.location.origin &&
    (url.pathname === '/' ||
      url.pathname === '/search' ||
      url.pathname === '/discover' ||
      url.pathname === '/insights')
  ) {
    event.respondWith(
      caches.open(PAGES_CACHE).then(async (cache) => {
        try {
          const response = await fetch(request);
          if (response.ok && !response.redirected) {
            void cache.put(request, response.clone());
          }
          return response;
        } catch {
          const cached = await cache.match(request);
          if (cached) return cached;
          return new Response('Offline. Reconnect to load Music Story.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      }),
    );
  }
});

// Progressive enhancement for Chrome Background Sync; Safari iOS syncs via online event and app open (PRD 7.6).
self.addEventListener('sync', (event) => {
  if (event.tag !== 'music-story-outbox') return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'SYNC_OUTBOX' });
      }
    }),
  );
});
