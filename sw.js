const CACHE_NAME = 'tgis-geostudio-pwa-v34';
const APP_SHELL = [
  './',
  './index.html',
  './flight-index.html',
  './css/tokens.css',
  './css/base.css',
  './css/components.css',
  './css/workspace.css',
  './css/modals.css',
  './css/layout-print.css',
  './css/flight-index.css',
  './js/platform-bridge.js',
  './js/geometry-core.js',
  './js/geoprocessing.js',
  './js/notam.js',
  './js/attribute-studio.js',
  './js/io-formats.js',
  './js/cloud-hub.js',
  './js/tgis-bridge.js',
  './js/field-tools.js',
  './js/flight-index.js',
  './js/layout-union.js',
  './cloud/TGIS_Drive_Bridge.gs',
  './manifest.json',
  './logo.png',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-256.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/tgis-mark.svg',
  './index_l7018.json',
  './province.json',
  './vendor/sqljs/sql-wasm.js',
  './vendor/sqljs/sql-wasm.wasm',
  './vendor/polygon-clipping/polygon-clipping.umd.min.js',
  './vendor/fonts/fonts.css',
  './vendor/fonts/ui-v2-fonts.css',
  './vendor/fonts/ui-v2/v2_font_01.woff2',
  './vendor/fonts/ui-v2/v2_font_02.woff2',
  './vendor/fonts/ui-v2/v2_font_03.woff2',
  './vendor/fonts/ui-v2/v2_font_04.woff2',
  './vendor/fonts/ui-v2/v2_font_05.woff2',
  './vendor/fonts/ui-v2/v2_font_06.woff2',
  './vendor/fonts/ui-v2/v2_font_07.woff2',
  './vendor/fonts/ui-v2/v2_font_08.woff2',
  './vendor/fonts/font_01.woff2',
  './vendor/fonts/font_02.woff2',
  './vendor/fonts/font_03.woff2',
  './vendor/fonts/font_04.woff2',
  './vendor/fonts/font_05.woff2',
  './vendor/fonts/font_06.woff2',
  './vendor/fonts/font_07.woff2',
  './vendor/fonts/font_08.woff2',
  './vendor/fonts/font_09.woff2',
  './vendor/fonts/font_10.woff2',
  './vendor/fonts/font_11.woff2',
  './vendor/fonts/font_12.woff2',
  './vendor/fonts/font_13.woff2',
  './vendor/fonts/font_14.woff2',
  './vendor/fonts/font_15.woff2',
  './vendor/fonts/font_16.woff2',
  './vendor/fonts/font_17.woff2',
  './vendor/fonts/font_18.woff2',
  './vendor/fonts/font_19.woff2',
  './vendor/fonts/font_20.woff2',
  './vendor/fonts/font_21.woff2',
  './vendor/fonts/font_22.woff2',
  './vendor/fonts/font_23.woff2',
  './vendor/fonts/font_24.woff2'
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

  // Cache-first for external fallback CDN libraries & fonts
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

  // Cache-first for immutable local vendor/fonts/icons & reference JSONs for instant iPad startup
  if (
    url.pathname.includes('/vendor/') ||
    url.pathname.includes('/icons/') ||
    url.pathname.endsWith('/province.json') ||
    url.pathname.endsWith('/index_l7018.json')
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return resp;
        });
      })
    );
    return;
  }

  // Stale-While-Revalidate for HTML & JS: opens instantly (<50ms) on iPad even on slow field cellular,
  // while quietly refreshing the cache in the background for next reload!
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req, { ignoreSearch: true }).then((cached) => {
        const netPromise = fetch(req).then((resp) => {
          if (resp && resp.ok) {
            cache.put(req, resp.clone());
          }
          return resp;
        }).catch(() => cached || (req.mode === 'navigate' ? cache.match('./index.html') : Response.error()));

        if (cached) {
          event.waitUntil(netPromise);
          return cached;
        }
        return netPromise;
      })
    )
  );
});
