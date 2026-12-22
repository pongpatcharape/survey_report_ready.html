const CACHE_NAME = 'tgis-geostudio-pwa-v70';
const CORE_SHELL_URLS = new Set([
  './index.html',
  './flight-index.html',
  './mission-control.html',
  './css/components.css',
  './css/mission-control.css',
  './css/mission-control-topbar.css',
  './js/platform-bridge.js',
  './js/app/state-store.js',
  './js/app/ui-controllers.js',
  './js/flight/fi-state.js',
  './js/flight/fi-ui.js',
  './js/mission/form-compositor.js',
  './js/mission/official-forms.js',
  './js/mission/mc-ui.js'
]);
const NAV_NETWORK_TIMEOUT_MS = 2500;
const ASSET_NETWORK_TIMEOUT_MS = 1800;
const INSTALL_BATCH_SIZE = 12;
const APP_SHELL = [
  './',
  './index.html',
  './flight-index.html',
  './mission-control.html',
  './css/tokens.css',
  './css/base.css',
  './css/components.css',
  './css/workspace.css',
  './css/modals.css',
  './css/layout-print.css',
  './css/flight-index.css',
  './css/mission-control.css',
  './css/mission-control-topbar.css',
  './js/platform-bridge.js',
  './js/spatial-index.js',
  './js/zip-utils.js',
  './js/storage-idb.js',
  './js/basemap-tiles.js',
  './js/gis-worker.js',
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
  './js/app/state-store.js',
  './js/app/map-engine.js',
  './js/app/layout-studio.js',
  './js/attr-tools.js',
  './js/app/attribute-panel.js',
  './js/app/io-cloud-bridge.js',
  './js/app/ui-controllers.js',
  './js/app/desktop-catalog.js',
  './js/flight/fi-state.js',
  './js/flight/fi-map-renderer.js',
  './js/flight/fi-layout-composer.js',
  './js/flight/fi-export.js',
  './js/flight/fi-ui.js',
  './js/mission/uav-engine.js',
  './js/mission/airspace-engine.js',
  './js/mission/form-compositor.js',
  './js/mission/official-forms.js',
  './js/mission/mc-ui.js',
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
  // Note: ./province.json (~6.5 MB) is intentionally excluded from install precache
  // and cached lazily on first fetch via the runtime cache-first handler below.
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

function safeCachePut(cache, key, resp) {
  return cache.put(key, resp).catch((err) => {
    const label = typeof key === 'string' ? key : (key && key.url);
    console.warn('[TGIS SW] cache.put failed (quota or network):', label, err);
  });
}

function getNormalizedCacheKey(url) {
  return url.origin + url.pathname;
}

function fetchWithTimeout(req, init, timeoutMs) {
  return new Promise((resolve, reject) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (controller) {
        try { controller.abort(); } catch (_) {}
      }
      reject(new Error('SW network timeout'));
    }, timeoutMs);
    const opts = controller ? { ...(init || {}), signal: controller.signal } : (init || {});
    fetch(req, opts).then((resp) => {
      clearTimeout(timer);
      resolve(resp);
    }, (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function precacheAppShell(cache) {
  let failedTotal = 0;
  let coreFailed = 0;
  for (let i = 0; i < APP_SHELL.length; i += INSTALL_BATCH_SIZE) {
    const batch = APP_SHELL.slice(i, i + INSTALL_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (url) => {
        const resp = await fetch(new Request(url, { cache: 'reload' }));
        if (!resp || !resp.ok) {
          throw new Error(`HTTP ${resp ? resp.status : 'ERR'} for ${url}`);
        }
        await cache.put(url, resp);
      })
    );
    results.forEach((r, idx) => {
      if (r.status === 'rejected') {
        failedTotal++;
        if (CORE_SHELL_URLS.has(batch[idx])) coreFailed++;
      }
    });
  }
  if (failedTotal > 0) {
    console.warn(`[TGIS SW] ${failedTotal} APP_SHELL asset(s) failed to precache during install (core: ${coreFailed}).`);
  }
  return { failedTotal, coreFailed };
}

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => precacheAppShell(cache))
      .then(({ coreFailed }) => {
        // Activate immediately only when all critical HTML/JS shell files precached cleanly
        if (coreFailed === 0) {
          return self.skipWaiting();
        }
      })
      .catch((err) => {
        console.warn('[TGIS SW] Install cache open failed:', err);
      })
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
              caches.open(CACHE_NAME).then((cache) => safeCachePut(cache, req, copy)).catch(() => {});
            }
            return resp;
          }).catch(() => Response.error());
        }).catch(() => Response.error())
      );
    }
    return;
  }

  // Cache-first for immutable local vendor/fonts/icons & reference JSONs / form assets (lazy-cached)
  if (
    url.pathname.includes('/vendor/') ||
    url.pathname.includes('/icons/') ||
    url.pathname.includes('/data/') ||
    url.pathname.includes('/forms/') ||
    url.pathname.endsWith('/province.json') ||
    url.pathname.endsWith('/index_l7018.json')
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => safeCachePut(cache, req, copy)).catch(() => {});
          }
          return resp;
        }).catch(() => Response.error());
      }).catch(() => Response.error())
    );
    return;
  }

  // Never intercept sw.js itself so update checks always reach the network directly
  if (url.pathname.endsWith('/sw.js')) return;

  // Normalize cache key (strip ?bridge=... query strings so bare app-shell entries are always refreshed)
  const normalizedKey = getNormalizedCacheKey(url);
  const isHtmlNav = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/');

  // Stale-While-Revalidate for HTML navigation: serve cached app shell immediately (<20ms) for instant
  // sub-app switching even on weak/high-latency field cellular, while refreshing cache in background.
  if (isHtmlNav) {
    const fallbackShell = url.pathname.endsWith('/flight-index.html')
      ? './flight-index.html'
      : (url.pathname.endsWith('/mission-control.html') ? './mission-control.html' : './index.html');
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cachedHit = (await cache.match(normalizedKey))
          || (await cache.match(req, { ignoreSearch: true }))
          || (await cache.match(fallbackShell));
        const networkUpdate = fetchWithTimeout(req, { cache: 'no-cache' }, NAV_NETWORK_TIMEOUT_MS).then((resp) => {
          if (resp && resp.ok) {
            safeCachePut(cache, normalizedKey, resp.clone());
          }
          return resp;
        });
        if (cachedHit) {
          event.waitUntil(networkUpdate.catch(() => {}));
          return cachedHit;
        }
        return networkUpdate.catch(() => Response.error());
      }).catch(() => fetch(req).catch(() => Response.error()))
    );
    return;
  }

  // Stale-While-Revalidate for local JS/CSS: eliminates sequential timeout waterfalls across 20+ scripts
  // on weak connections while keeping the cache fresh in the background.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cachedHit = (await cache.match(normalizedKey))
        || (await cache.match(req, { ignoreSearch: true }));
      const networkUpdate = fetchWithTimeout(req, { cache: 'no-cache' }, ASSET_NETWORK_TIMEOUT_MS).then((resp) => {
        if (resp && resp.ok) {
          safeCachePut(cache, normalizedKey, resp.clone());
        }
        return resp;
      });
      if (cachedHit) {
        event.waitUntil(networkUpdate.catch(() => {}));
        return cachedHit;
      }
      return networkUpdate.catch(() => Response.error());
    }).catch(() => fetch(req).catch(() => Response.error()))
  );
});
