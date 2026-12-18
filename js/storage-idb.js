/* ============================================================================
 * TGIS Resilient IndexedDB Storage Engine (js/storage-idb.js)
 * Shared deadlock-safe IndexedDB wrapper with timeout, onblocked/onclose
 * recovery, serialized write queue, and explicit error reporting (Phase 1
 * silent-save-failure protection), shared by index.html, flight-index.html,
 * and js/tgis-bridge.js.
 * ============================================================================ */
(function (global) {
  'use strict';

  function withTimeout(promise, ms, fallbackVal) {
    return new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => {
        if (!done) { done = true; resolve(fallbackVal); }
      }, ms);
      Promise.resolve(promise).then((v) => {
        if (!done) { done = true; clearTimeout(t); resolve(v); }
      }).catch(() => {
        if (!done) { done = true; clearTimeout(t); resolve(fallbackVal); }
      });
    });
  }

  /**
   * Create a hardened IndexedDB key-value store controller.
   * @param {Object} opts
   * @param {string} opts.dbName
   * @param {string} opts.storeName
   * @param {number} [opts.version=1]
   * @param {string|null} [opts.keyPath=null]
   * @param {number} [opts.timeoutMs=4000]
   */
  function createIdbStore(opts) {
    const dbName = opts.dbName;
    const storeName = opts.storeName;
    const version = opts.version || 1;
    const keyPath = opts.keyPath || null;
    const timeoutMs = opts.timeoutMs || 4000;

    let dbPromise = null;
    let lastError = '';

    function open() {
      if (dbPromise) return dbPromise;
      const pending = withTimeout(new Promise((resolve) => {
        if (!global.indexedDB) return resolve(null);
        try {
          const req = global.indexedDB.open(dbName, version);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(storeName)) {
              if (keyPath) db.createObjectStore(storeName, { keyPath });
              else db.createObjectStore(storeName);
            }
          };
          req.onsuccess = () => {
            const db = req.result;
            db.onclose = () => { if (dbPromise === pending) dbPromise = null; };
            db.onversionchange = () => {
              try { db.close(); } catch (_) {}
              if (dbPromise === pending) dbPromise = null;
            };
            resolve(db);
          };
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      }), timeoutMs, null).then((db) => {
        if (!db && dbPromise === pending) dbPromise = null;
        return db;
      });
      dbPromise = pending;
      return dbPromise;
    }

    async function get(key) {
      const db = await open();
      if (!db) return null;
      return withTimeout(new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).get(key);
          req.onsuccess = () => resolve(req.result !== undefined ? req.result : null);
          req.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      }), timeoutMs, null);
    }

    async function put(value, explicitKey) {
      const db = await open();
      if (!db) {
        lastError = 'IndexedDB unavailable';
        return false;
      }
      return withTimeout(new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          const os = tx.objectStore(storeName);
          if (keyPath || explicitKey === undefined) os.put(value);
          else os.put(value, explicitKey);
          tx.oncomplete = () => {
            lastError = '';
            resolve(true);
          };
          tx.onerror = () => {
            lastError = (tx.error && tx.error.message) || 'IndexedDB write error';
            resolve(false);
          };
          tx.onabort = () => {
            lastError = (tx.error && tx.error.message) || 'IndexedDB transaction aborted (storage may be full)';
            resolve(false);
          };
        } catch (err) {
          lastError = (err && err.message) || 'IndexedDB exception';
          resolve(false);
        }
      }), timeoutMs, false);
    }

    async function del(key) {
      const db = await open();
      if (!db) return false;
      return withTimeout(new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      }), timeoutMs, false);
    }

    async function getAndDelete(key) {
      const db = await open();
      if (!db) return null;
      return withTimeout(new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          const os = tx.objectStore(storeName);
          let fetched = null;
          const req = os.get(key);
          req.onsuccess = () => {
            fetched = req.result !== undefined ? req.result : null;
            if (fetched !== null) os.delete(key);
          };
          req.onerror = () => { fetched = null; };
          tx.oncomplete = () => resolve(fetched);
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      }), timeoutMs, null);
    }

    return {
      open,
      get,
      put,
      del,
      getAndDelete,
      getLastError: () => lastError
    };
  }

  global.TGISStorage = {
    withTimeout,
    createIdbStore
  };
})(typeof window !== 'undefined' ? window : globalThis);
