// ==========================================================================
// ATTENDIFY SERVICE WORKER — HIGH RELIABILITY & SECURE OFFLINE ENGINE
// Strategy:
// 1. Navigation (HTML): Network-First with cached offline fallback
// 2. Static Shell Assets (app.js, icons, manifest): Stale-While-Revalidate
// 3. Cloud Sync REST APIs: Network-Only (no static cache poisoning)
// 4. Non-GET requests: Direct bypass
// ==========================================================================

const CACHE_NAME = 'attendify-v49-phase20-scanner-structured-import-phase21-ui-1';

// Critical core assets to precache on install
const PRECACHE_ASSETS = [
  './calc.js?v=20261202p20',
  './calc.js',
  './phase20-core.js?v=20261202p20',
  './phase20-core.js',
  './app.js?v=20261203p21',
  './app.js',
  './offline.js?v=20261202p20',
  './offline.js',
  './features.js?v=20261202p20',
  './features.js',
  './phase20.js?v=20261202p20',
  './phase20.js',
  './',
  './index.html',
  './timetable-scanner.js?v=2101',
  './timetable-scanner.css?v=2101',
  './timetable-import.mjs',
  './timetable-xlsx.mjs',
  './timetable-grid.mjs',
  './timetable-template.xlsx',
  './timetable-template.csv',
  './timetable-worker.js?v=7',
  './timetable-parser.js?v=6',
  './scanner-assets/tesseract.min.js',
  './scanner-assets/worker.min.js',
  './scanner-assets/tesseract-core-lstm.wasm.js',
  './scanner-assets/tesseract-core-simd-lstm.wasm.js',
  './scanner-assets/lang/eng.traineddata.gz',
  './scanner-assets/pdfium.mjs',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable.png'
];

// 1. Install Event: Precache core shell assets bypassing HTTP cache & activate immediately
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(
        PRECACHE_ASSETS.map((asset) =>
          cache.add(new Request(asset, { cache: 'reload' }))
        )
      );
    }).then(() => self.skipWaiting())
  );
});

// 2. Activate Event: Clean up outdated cache versions immediately and take control
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[Attendify SW] Purging outdated cache version:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// 3. Fetch Event: Intelligent Strategy Routing
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // A. Non-GET methods (POST, PUT, DELETE, RPC) always bypass cache
  if (request.method !== 'GET') {
    return;
  }

  // B. Cloud API calls (Neon Functions): Network-only, never poisoned in static cache
  if (url.origin !== self.location.origin && url.hostname.includes('neon.tech')) {
    event.respondWith(
      fetch(request).catch(() => {
        return new Response(JSON.stringify({ error: 'Network unavailable. Running in offline mode.' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    return;
  }

  // C. HTML Navigation Requests: Network-First (bypassing HTTP max-age cache) with Offline Cache Fallback
  // Guarantees users always see the latest version when connected, while remaining 100% functional offline
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, copy);
            });
            return networkResponse;
          }
          const cached = await caches.match(request, { cacheName: CACHE_NAME });
          if (cached) return cached;
          const fallback = await caches.match('./index.html', { cacheName: CACHE_NAME });
          if (fallback) return fallback;
          return caches.match('./', { cacheName: CACHE_NAME });
        })
        .catch(async () => {
          const cached = await caches.match(request, { cacheName: CACHE_NAME });
          if (cached) return cached;
          const fallback = await caches.match('./index.html', { cacheName: CACHE_NAME });
          if (fallback) return fallback;
          return caches.match('./', { cacheName: CACHE_NAME });
        })
    );
    return;
  }

  // Versioned scanner assets come from the same origin and are ready offline after precaching.
  if (url.origin === self.location.origin &&
      (url.pathname.startsWith(new URL('./scanner-assets/', self.location.href).pathname) ||
       ['/timetable-worker.js', '/timetable-parser.js'].some((name) => url.pathname.endsWith(name)))) {
    event.respondWith(caches.match(request, { cacheName: CACHE_NAME }).then((cached) => cached || fetch(request)));
    return;
  }

  // D. Static Assets (app.js, icons, fonts, manifest): Stale-While-Revalidate
  event.respondWith(
    caches.match(request, { cacheName: CACHE_NAME }).then((cachedResponse) => {
      const networkReq = url.origin === self.location.origin
        ? new Request(request, { cache: 'no-cache' })
        : request;
      const fetchPromise = fetch(networkReq)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, copy);
            });
          }
          return networkResponse;
        })
        .catch(() => {
          // If offline and request fails, cachedResponse will be returned
          return cachedResponse;
        });

      return cachedResponse || fetchPromise;
    })
  );
});
