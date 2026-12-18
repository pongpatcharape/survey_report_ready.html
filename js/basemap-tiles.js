/* ============================================================================
 * TGIS Shared Basemap Tile Cache & Mercator Utilities (js/basemap-tiles.js)
 * Single LRU-capped XYZ tile cache (MAX 400 tiles, retry cooldown, deduplicated
 * listener Set) + Web Mercator math, shared by index.html & flight-index.html.
 * ============================================================================ */
(function (global) {
  'use strict';

  const EARTH_R = 6378137;
  const DEG2RAD = Math.PI / 180;

  function lonLatToWebMercator(lon, lat) {
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, Number(lat) || 0));
    const x = (Number(lon) || 0) * DEG2RAD * EARTH_R;
    const y = Math.log(Math.tan(Math.PI / 4 + clampedLat * DEG2RAD / 2)) * EARTH_R;
    return [x, y];
  }

  function webMercatorToLonLat(mx, my) {
    const lon = mx / (DEG2RAD * EARTH_R);
    const lat = (2 * Math.atan(Math.exp(my / EARTH_R)) - Math.PI / 2) / DEG2RAD;
    return [lon, lat];
  }

  function lonToMercX(lon) {
    return (lon + 180) / 360;
  }

  function latToMercY(lat) {
    const c = Math.max(-85.051128, Math.min(85.051128, lat));
    const r = c * Math.PI / 180;
    return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
  }

  /**
   * Create an LRU-bounded tile cache with failed-tile retry cooldown and
   * deduplicated on-load listener Sets (zero duplicate .then() leaks).
   */
  function createTileCache(opts) {
    const maxTiles = (opts && opts.maxTiles) || 400;
    const retryCooldownMs = (opts && opts.retryCooldownMs) || 15000;
    const cache = new Map();

    function getTile(url, onLoadCallback) {
      if (cache.has(url)) {
        const cached = cache.get(url);
        if (cached.failed && (Date.now() - (cached.failedAt || 0) > retryCooldownMs)) {
          cache.delete(url);
        } else {
          // Promote LRU entry
          cache.delete(url);
          cache.set(url, cached);
          if (!cached.loaded && !cached.failed && typeof onLoadCallback === 'function' && cached.listeners) {
            cached.listeners.add(onLoadCallback);
          }
          return cached;
        }
      }

      if (cache.size >= maxTiles) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
          const evicted = cache.get(oldestKey);
          cache.delete(oldestKey);
          if (evicted && evicted.listeners) evicted.listeners.clear();
          if (evicted && evicted.img && !evicted.loaded) {
            try { evicted.img.src = ''; } catch (_) {}
          }
        }
      }

      const listeners = new Set();
      if (typeof onLoadCallback === 'function') listeners.add(onLoadCallback);
      const entry = {
        img: new Image(),
        status: 'loading',
        loaded: false,
        failed: false,
        failedAt: 0,
        listeners,
        promise: null
      };
      entry.img.crossOrigin = 'anonymous';
      entry.promise = new Promise((resolve) => {
        entry.img.onload = () => {
          entry.loaded = true;
          entry.status = 'loaded';
          const cbs = Array.from(entry.listeners);
          entry.listeners.clear();
          for (let i = 0; i < cbs.length; i++) {
            try { cbs[i](entry); } catch (_) {}
          }
          resolve(entry);
        };
        entry.img.onerror = () => {
          entry.failed = true;
          entry.status = 'error';
          entry.failedAt = Date.now();
          entry.listeners.clear();
          resolve(entry);
        };
      });
      entry.img.src = url;
      cache.set(url, entry);
      return entry;
    }

    function peek(url) {
      return cache.get(url) || null;
    }

    function clear() {
      cache.forEach((e) => {
        if (e.listeners) e.listeners.clear();
      });
      cache.clear();
    }

    return {
      getTile,
      peek,
      clear,
      get size() { return cache.size; },
      maxTiles
    };
  }

  global.TGISBasemap = {
    EARTH_R,
    DEG2RAD,
    lonLatToWebMercator,
    webMercatorToLonLat,
    lonToMercX,
    latToMercY,
    createTileCache
  };
})(typeof window !== 'undefined' ? window : globalThis);
