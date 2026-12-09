const CACHE_NAME = 'tgis-geostudio-pwa-v16';
const APP_SHELL = [
  './',
  './index.html',
  './flight-index.html',
  './js/geometry-core.js',
  './js/geoprocessing.js',
  './js/notam.js',
  './js/io-formats.js',
  './js/cloud-hub.js',
  './js/field-tools.js',
  './js/flight-index.js',
  './cloud/TGIS_Drive_Bridge.gs',
  './manifest.json',
  './logo.png',
  './index_l7018.json',
  './province.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(APP_SHELL.map((url) => cache.add(url)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Cache-first for versioned sql.js WASM, polygon-clipping UMD, and Google Fonts so GeoPackage, Geoprocessing & icons work offline on iPad
  if (url.origin !== self.location.origin) {
    if (
      url.pathname.includes('sql-wasm.') ||
      url.pathname.includes('polygon-clipping') ||
      url.hostname === 'fonts.googleapis.com' ||
      url.hostname === 'fonts.gstatic.com'
    ) {
      event.respondWith(
        caches.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((resp) => {
            if (resp && (resp.ok || resp.type === 'opaque')) {
              const copy = resp.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
            }
            return resp;
          });
        })
      );
    }
    return;
  }

  // Network-first for HTML & JSON data so GitHub updates arrive immediately, falling back to cache offline
  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return resp;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
  );
});
