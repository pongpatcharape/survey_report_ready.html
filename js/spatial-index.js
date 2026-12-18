/* ============================================================================
 * TGIS Spatial Index & GIS Worker Bridge (js/spatial-index.js)
 *  - Zero-dependency adaptive 2D Grid + BBox Spatial Index for fast culling,
 *    snapping, hit-testing, and O(N log M) geoprocessing (window & Worker safe).
 *  - Shared GIS Web Worker RPC bridge with automatic main-thread fallback when
 *    Workers are unsupported or blocked (e.g. file:// origin).
 * ============================================================================ */
(function (global) {
  'use strict';

  function bboxOfRing(ring) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    if (!ring || !ring.length) return [minX, minY, maxX, maxY];
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      if (!pt || pt.length < 2) continue;
      const x = pt[0], y = pt[1];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return [minX, minY, maxX, maxY];
  }

  /**
   * Build an adaptive 2D spatial grid index over arbitrary items.
   * @param {Array} items - Items to index.
   * @param {Function} getBbox - (item, idx) => [minX, minY, maxX, maxY] | { minLon, minLat, maxLon, maxLat } | null
   * @param {Object} [opts]
   */
  function createSpatialIndex(items, getBbox, opts) {
    const list = Array.isArray(items) ? items : [];
    const n = list.length;
    const maxCellsPerItem = (opts && opts.maxCellsPerItem) || 20;

    const minXs = new Float64Array(n);
    const minYs = new Float64Array(n);
    const maxXs = new Float64Array(n);
    const maxYs = new Float64Array(n);
    const valid = new Uint8Array(n);

    let gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
    let validCount = 0;

    for (let i = 0; i < n; i++) {
      const b = getBbox(list[i], i);
      if (!b) continue;
      let x0, y0, x1, y1;
      if (Array.isArray(b)) {
        x0 = b[0]; y0 = b[1]; x1 = b[2]; y1 = b[3];
      } else {
        x0 = b.minLon !== undefined ? b.minLon : b.minX;
        y0 = b.minLat !== undefined ? b.minLat : b.minY;
        x1 = b.maxLon !== undefined ? b.maxLon : b.maxX;
        y1 = b.maxLat !== undefined ? b.maxLat : b.maxY;
      }
      if (!isFinite(x0) || !isFinite(y0) || !isFinite(x1) || !isFinite(y1)) continue;
      if (x0 > x1) { const t = x0; x0 = x1; x1 = t; }
      if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
      minXs[i] = x0; minYs[i] = y0; maxXs[i] = x1; maxYs[i] = y1;
      valid[i] = 1;
      validCount++;
      if (x0 < gMinX) gMinX = x0;
      if (y0 < gMinY) gMinY = y0;
      if (x1 > gMaxX) gMaxX = x1;
      if (y1 > gMaxY) gMaxY = y1;
    }

    const spanX = (gMaxX > gMinX) ? (gMaxX - gMinX) : 1e-6;
    const spanY = (gMaxY > gMinY) ? (gMaxY - gMinY) : 1e-6;
    const gridN = (opts && opts.gridSize)
      ? Math.max(4, Math.min(128, opts.gridSize))
      : Math.max(8, Math.min(64, Math.ceil(Math.sqrt(Math.max(1, validCount)))));

    const invCellX = gridN / spanX;
    const invCellY = gridN / spanY;
    const cells = new Array(gridN * gridN);
    const overflow = [];

    const clampCell = (v) => (v < 0 ? 0 : (v >= gridN ? gridN - 1 : v));

    for (let i = 0; i < n; i++) {
      if (!valid[i]) continue;
      const cx0 = clampCell(Math.floor((minXs[i] - gMinX) * invCellX));
      const cx1 = clampCell(Math.floor((maxXs[i] - gMinX) * invCellX));
      const cy0 = clampCell(Math.floor((minYs[i] - gMinY) * invCellY));
      const cy1 = clampCell(Math.floor((maxYs[i] - gMinY) * invCellY));
      const cellCount = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
      if (cellCount > maxCellsPerItem) {
        overflow.push(i);
      } else {
        for (let cy = cy0; cy <= cy1; cy++) {
          const rowOff = cy * gridN;
          for (let cx = cx0; cx <= cx1; cx++) {
            const ci = rowOff + cx;
            let bucket = cells[ci];
            if (!bucket) {
              bucket = [];
              cells[ci] = bucket;
            }
            bucket.push(i);
          }
        }
      }
    }

    const seen = new Uint32Array(n);
    let stamp = 0;

    function queryIndices(qMinX, qMinY, qMaxX, qMaxY) {
      const out = [];
      if (!validCount) return out;
      if (qMaxX < gMinX || qMinX > gMaxX || qMaxY < gMinY || qMinY > gMaxY) return out;

      stamp = (stamp + 1) >>> 0;
      if (stamp === 0) {
        seen.fill(0);
        stamp = 1;
      }

      const cx0 = clampCell(Math.floor((qMinX - gMinX) * invCellX));
      const cx1 = clampCell(Math.floor((qMaxX - gMinX) * invCellX));
      const cy0 = clampCell(Math.floor((qMinY - gMinY) * invCellY));
      const cy1 = clampCell(Math.floor((qMaxY - gMinY) * invCellY));

      for (let cy = cy0; cy <= cy1; cy++) {
        const rowOff = cy * gridN;
        for (let cx = cx0; cx <= cx1; cx++) {
          const bucket = cells[rowOff + cx];
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const idx = bucket[k];
            if (seen[idx] === stamp) continue;
            seen[idx] = stamp;
            if (maxXs[idx] >= qMinX && minXs[idx] <= qMaxX && maxYs[idx] >= qMinY && minYs[idx] <= qMaxY) {
              out.push(idx);
            }
          }
        }
      }

      for (let k = 0; k < overflow.length; k++) {
        const idx = overflow[k];
        if (seen[idx] === stamp) continue;
        seen[idx] = stamp;
        if (maxXs[idx] >= qMinX && minXs[idx] <= qMaxX && maxYs[idx] >= qMinY && minYs[idx] <= qMaxY) {
          out.push(idx);
        }
      }

      return out;
    }

    function query(qMinX, qMinY, qMaxX, qMaxY) {
      const idxs = queryIndices(qMinX, qMinY, qMaxX, qMaxY);
      const res = new Array(idxs.length);
      for (let i = 0; i < idxs.length; i++) res[i] = list[idxs[i]];
      return res;
    }

    function queryPoint(x, y) {
      return query(x, y, x, y);
    }

    return {
      size: validCount,
      bounds: validCount ? [gMinX, gMinY, gMaxX, gMaxY] : null,
      query,
      queryIndices,
      queryPoint
    };
  }

  // --------------------------------------------------------------------------
  // Shared GIS Web Worker Client (Automatic Main-Thread Fallback)
  // --------------------------------------------------------------------------
  let gisWorker = null;
  let workerDisabled = false;
  let reqSeq = 0;
  const pendingReqs = new Map();

  function disableWorkerAndRejectPending(reason) {
    workerDisabled = true;
    if (gisWorker) {
      try { gisWorker.terminate(); } catch (_) {}
      gisWorker = null;
    }
    const err = new Error(reason || 'GIS Worker unavailable');
    pendingReqs.forEach((p) => {
      try { p.reject(err); } catch (_) {}
    });
    pendingReqs.clear();
  }

  function ensureGisWorker() {
    if (workerDisabled) return null;
    if (global.TGIS_IS_WORKER) return null;
    if (typeof Worker === 'undefined') {
      workerDisabled = true;
      return null;
    }
    if (gisWorker) return gisWorker;
    try {
      const w = new Worker('./js/gis-worker.js');
      w.onmessage = (ev) => {
        const msg = ev && ev.data;
        if (!msg || !msg.id) return;
        const p = pendingReqs.get(msg.id);
        if (!p) return;
        pendingReqs.delete(msg.id);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || 'Worker task failed'));
      };
      w.onerror = () => {
        disableWorkerAndRejectPending('GIS Worker failed to load or crashed');
      };
      w.onmessageerror = () => {
        disableWorkerAndRejectPending('GIS Worker message serialization error');
      };
      gisWorker = w;
      return gisWorker;
    } catch (_) {
      workerDisabled = true;
      return null;
    }
  }

  function canUseWorker() {
    if (workerDisabled || global.TGIS_IS_WORKER || typeof Worker === 'undefined') return false;
    return true;
  }

  /**
   * Run a method inside the GIS Web Worker, returning a Promise.
   * Rejects immediately if Worker is unavailable so callers can fall back to main thread.
   */
  function runGisWorkerTask(namespace, method, args) {
    const w = ensureGisWorker();
    if (!w) return Promise.reject(new Error('GIS_WORKER_UNAVAILABLE'));
    return new Promise((resolve, reject) => {
      const id = ++reqSeq;
      pendingReqs.set(id, { resolve, reject });
      try {
        w.postMessage({ id, namespace, method, args });
      } catch (err) {
        pendingReqs.delete(id);
        reject(err);
      }
    });
  }

  global.TGISSpatialIndex = {
    createSpatialIndex,
    bboxOfRing,
    canUseWorker,
    runGisWorkerTask
  };
})(typeof window !== 'undefined' ? window : globalThis);
