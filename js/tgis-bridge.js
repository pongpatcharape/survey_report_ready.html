/* ============================================================================
 * TGIS Workspace Bridge (js/tgis-bridge.js)
 * Lightweight, deadlock-safe IndexedDB handoff connecting:
 *   - Main TGIS Workspace (index.html)
 *   - Flight Index Editor Tool (flight-index.html)
 * ============================================================================ */
(function (global) {
  'use strict';

  const DB_NAME = 'TGIS_Shared_Bridge_DB';
  const STORE_NAME = 'handoff';
  const LS_FALLBACK_PREFIX = 'tgis_bridge_handoff_';
  const MAX_AGE_MS = 30 * 60 * 1000;
  const IDB_TIMEOUT_MS = 4000;

  const bridgeStore = (global.TGISStorage && typeof global.TGISStorage.createIdbStore === 'function')
    ? global.TGISStorage.createIdbStore({ dbName: DB_NAME, storeName: STORE_NAME, version: 1, timeoutMs: IDB_TIMEOUT_MS })
    : null;

  let dbPromise = null;

  function withTimeout(promise, ms, fallbackVal) {
    if (global.TGISStorage && typeof global.TGISStorage.withTimeout === 'function') {
      return global.TGISStorage.withTimeout(promise, ms, fallbackVal);
    }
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

  function openBridgeDb() {
    if (bridgeStore) return bridgeStore.open();
    if (dbPromise) return dbPromise;
    const pending = withTimeout(new Promise((resolve) => {
      if (!global.indexedDB) return resolve(null);
      try {
        const req = global.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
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
    }), IDB_TIMEOUT_MS, null).then((db) => {
      if (!db && dbPromise === pending) {
        dbPromise = null;
      }
      return db;
    });
    dbPromise = pending;
    return dbPromise;
  }

  const MAX_LS_FALLBACK_FEATURES = 1500;
  const LARGE_IDB_TIMEOUT_MS = 12000;

  function estimatePayloadFeatureCount(payload) {
    if (!payload || typeof payload !== 'object') return 0;
    let total = 0;
    if (Array.isArray(payload.layers)) {
      for (let i = 0; i < payload.layers.length; i++) {
        const feats = payload.layers[i] && payload.layers[i].features;
        if (Array.isArray(feats)) total += feats.length;
      }
    }
    if (Array.isArray(payload.lines)) total += payload.lines.length;
    if (Array.isArray(payload.uavPoints)) total += payload.uavPoints.length;
    return total;
  }

  function writeLocalFallback(direction, rec, featCount) {
    if ((featCount || 0) > MAX_LS_FALLBACK_FEATURES) {
      console.warn(`[TGISBridge] Skipping localStorage fallback for large payload (${featCount} features > ${MAX_LS_FALLBACK_FEATURES}).`);
      return false;
    }
    try {
      global.localStorage.setItem(LS_FALLBACK_PREFIX + direction, JSON.stringify(rec));
      return true;
    } catch (err) {
      console.warn('[TGISBridge] localStorage fallback failed:', err);
      return false;
    }
  }

  async function pushHandoff(direction, payload) {
    const rec = {
      direction: String(direction || ''),
      createdAt: Date.now(),
      payload: payload || {}
    };
    const featCount = estimatePayloadFeatureCount(rec.payload);
    const writeTimeoutMs = featCount > MAX_LS_FALLBACK_FEATURES ? LARGE_IDB_TIMEOUT_MS : IDB_TIMEOUT_MS;
    if (bridgeStore && featCount <= MAX_LS_FALLBACK_FEATURES) {
      const ok = await bridgeStore.put(rec, rec.direction);
      if (ok) return true;
      return writeLocalFallback(rec.direction, rec, featCount);
    }
    const db = await openBridgeDb();
    if (!db) {
      return writeLocalFallback(rec.direction, rec, featCount);
    }
    const ok = await withTimeout(new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(rec, rec.direction);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    }), writeTimeoutMs, false);
    if (ok) return true;
    return writeLocalFallback(rec.direction, rec, featCount);
  }

  async function consumeHandoff(direction) {
    const key = String(direction || '');
    let rec = null;
    if (bridgeStore) {
      rec = await bridgeStore.getAndDelete(key);
    } else {
      const db = await openBridgeDb();
      if (db) {
        rec = await withTimeout(new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            let fetched = null;
            const getReq = store.get(key);
            getReq.onsuccess = () => {
              fetched = getReq.result || null;
              if (fetched) store.delete(key);
            };
            getReq.onerror = () => { fetched = null; };
            tx.oncomplete = () => resolve(fetched);
            tx.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
          } catch (_) {
            resolve(null);
          }
        }), IDB_TIMEOUT_MS, null);
      }
    }
    if (!rec) {
      try {
        rec = JSON.parse(global.localStorage.getItem(LS_FALLBACK_PREFIX + key) || 'null');
        global.localStorage.removeItem(LS_FALLBACK_PREFIX + key);
      } catch (_) {}
    }
    if (!rec || !rec.payload) return null;
    if (rec.createdAt && (Date.now() - rec.createdAt) > MAX_AGE_MS) return null;
    return rec.payload;
  }

  function haversineMeters(lon1, lat1, lon2, lat2) {
    if (global.TGISGeo && typeof global.TGISGeo.haversineMeters === 'function') {
      return global.TGISGeo.haversineMeters(lon1, lat1, lon2, lat2);
    }
    const R = 6371000;
    const toRad = (d) => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function buildFlightIndexHandoff(fiState, opts) {
    const o = opts || {};
    const splitByFlight = o.splitByFlight !== false;
    const includeLines = o.includeLines !== false;
    const includeEndpoints = o.includeEndpoints !== false;
    const includeArea = o.includeArea !== false;
    const includeEoPoints = Boolean(o.includeEoPoints);
    const autoUpdateLayout = o.autoUpdateLayout !== false;

    const codeStr = (fiState.projectArea && fiState.projectArea.codeStr)
      ? fiState.projectArea.codeStr
      : (fiState.projectName || 'FlightBlock').replace(/[^\w\u0E00-\u0E7F-]+/g, '_');
    const blockLabel = fiState.fullTitle || fiState.projectName || codeStr;
    const groupName = `Flight Index · ${codeStr}`;
    const layers = [];
    const flMap = new Map((fiState.flights || []).map((f) => [f.id, f]));
    const usedFlights = new Map();

    // 1) Stitched Flight Lines
    if (includeLines) {
      const allSegFeats = [];
      const byFlight = new Map();

      for (const c of (fiState.corridors || [])) {
        for (const seg of (c.segments || [])) {
          if (!seg.coords || seg.coords.length < 2) continue;
          const fl = flMap.get(seg.flightId) || null;
          const flName = fl ? fl.legendName : (seg.flightName || seg.flightId);
          const flColor = seg.color || (fl ? fl.color : '#2457a7');
          const bsNote = (fl && fl.bsNote) ? fl.bsNote : (fiState.legendNote || '');
          const feat = {
            type: 'Feature',
            properties: {
              block: codeStr,
              line_id: c.lineId || `L${c.index}`,
              line_no: c.index,
              flight: flName,
              start_img: seg.startPt ? seg.startPt.name : '',
              end_img: seg.endPt ? seg.endPt.name : '',
              photos: seg.photoCount || 0,
              bs_note: bsNote,
              color: flColor
            },
            geometry: {
              type: 'LineString',
              coordinates: seg.coords.map((pt) => [Number(pt[0]), Number(pt[1])])
            }
          };
          allSegFeats.push(feat);
          const fKey = seg.flightId || 'unknown';
          if (!byFlight.has(fKey)) {
            byFlight.set(fKey, { id: fKey, name: flName, color: flColor, bsNote, features: [] });
          }
          byFlight.get(fKey).features.push(feat);
          if (!usedFlights.has(fKey)) {
            usedFlights.set(fKey, { label: flName, color: flColor, bsNote });
          }
        }
      }

      if (splitByFlight) {
        for (const grp of byFlight.values()) {
          layers.push({
            bridgeKey: `fi_line::${codeStr}::${grp.id}`,
            name: grp.name,
            group: groupName,
            geometryType: 'line',
            style: {
              mode: 'single',
              strokeColor: grp.color,
              fillColor: grp.color,
              strokeWidth: 2.6
            },
            labelField: 'line_id',
            features: grp.features
          });
        }
      } else if (allSegFeats.length) {
        const categories = [...byFlight.values()].map((g) => ({
          value: g.name,
          label: g.name,
          fillColor: g.color,
          strokeColor: g.color,
          fillOpacity: 1
        }));
        layers.push({
          bridgeKey: `fi_line_all::${codeStr}`,
          name: `${codeStr}_FlightLines`,
          group: groupName,
          geometryType: 'line',
          style: {
            mode: 'categorized',
            catField: 'flight',
            catStrokeWidth: 2.6,
            strokeColor: '#2457a7',
            fillColor: '#2457a7',
            strokeWidth: 2.6,
            categories
          },
          labelField: 'line_id',
          features: allSegFeats
        });
      }
    }

    // 2) Start / End Photo Endpoint Markers & Labels (staggered up/down cleanly)
    if (includeEndpoints) {
      const epFeats = [];
      let epIdx = 0;
      for (const c of (fiState.corridors || [])) {
        for (const seg of (c.segments || [])) {
          if (!seg.coords || seg.coords.length < 2) continue;
          const fl = flMap.get(seg.flightId) || null;
          const flName = fl ? fl.legendName : (seg.flightName || '');
          const flColor = seg.color || (fl ? fl.color : '#2457a7');
          const startCoord = seg.coords[0];
          const endCoord = seg.coords[seg.coords.length - 1];
          const startName = (seg.startPt && seg.startPt.name) ? String(seg.startPt.name) : '';
          const endName = (seg.endPt && seg.endPt.name) ? String(seg.endPt.name) : '';

          if (startCoord && startName) {
            epFeats.push({
              type: 'Feature',
              properties: {
                photo: startName,
                line_id: c.lineId || `L${c.index}`,
                flight: flName,
                end_type: 'start',
                color: flColor
              },
              geometry: { type: 'Point', coordinates: [Number(startCoord[0]), Number(startCoord[1])] }
            });
            epIdx++;
          }
          if (endCoord && endName && endName !== startName) {
            epFeats.push({
              type: 'Feature',
              properties: {
                photo: endName,
                line_id: c.lineId || `L${c.index}`,
                flight: flName,
                end_type: 'end',
                color: flColor
              },
              geometry: { type: 'Point', coordinates: [Number(endCoord[0]), Number(endCoord[1])] }
            });
            epIdx++;
          }
        }
      }
      if (epFeats.length) {
        layers.push({
          bridgeKey: `fi_endpoints::${codeStr}`,
          name: `${codeStr}_Endpoints`,
          group: groupName,
          geometryType: 'point',
          style: {
            mode: 'single',
            fillColor: '#0f172a',
            fillOpacity: 0.9,
            strokeColor: '#ffffff',
            strokeWidth: 1.5,
            pointSize: 3.5
          },
          labelField: 'photo',
          labelConfig: {
            enabled: true,
            field: 'photo',
            fontFamily: "'Sarabun', 'IBM Plex Sans Thai', sans-serif",
            fontSize: 11,
            color: '#0f172a',
            haloColor: '#ffffff',
            haloWidth: 2.5,
            bold: true,
            offsetY: -10,
            autoHide: false,
            avoidOverlap: true
          },
          features: epFeats
        });
      }
    }

    // 3) L7018 ProjectArea Boundary Polygon(s)
    if (includeArea && fiState.projectArea && Array.isArray(fiState.projectArea.cells) && fiState.projectArea.cells.length) {
      const areaFeats = fiState.projectArea.cells.map((cell) => {
        const [x0, y0, x1, y1] = cell.bbox;
        return {
          type: 'Feature',
          properties: {
            block: codeStr,
            sheet_roman: cell.roman || '',
            sheet_code: cell.arabic || '',
            sheet_name: cell.name || ''
          },
          geometry: {
            type: 'Polygon',
            coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]
          }
        };
      });
      layers.push({
        bridgeKey: `fi_area::${codeStr}`,
        name: `${codeStr}_ProjectArea`,
        group: groupName,
        geometryType: 'polygon',
        style: {
          mode: 'single',
          fillColor: '#2457a7',
          fillOpacity: 0.06,
          strokeColor: '#0f172a',
          strokeWidth: 2.0
        },
        labelField: 'sheet_roman',
        features: areaFeats
      });
    }

    // 4) Optional Stitched EO Exposure Points (count tracked for iPad RAM safety)
    let eoPointCount = 0;
    const FI = global.TGISFlightIndex;
    for (const c of (fiState.corridors || [])) {
      for (const seg of (c.segments || [])) {
        if (seg.isManual || !Array.isArray(seg.ptsOrdered)) continue;
        const i0 = Math.max(0, seg.startIdx || 0);
        const i1 = Math.min(seg.ptsOrdered.length - 1, isFinite(seg.endIdx) ? seg.endIdx : seg.ptsOrdered.length - 1);
        if (i1 >= i0) eoPointCount += (i1 - i0 + 1);
      }
    }

    if (includeEoPoints && eoPointCount > 0) {
      const eoFeats = [];
      for (const c of (fiState.corridors || [])) {
        const canSnap = !!(fiState.snapToPlanned && FI && c.p0 && c.p1);
        for (const seg of (c.segments || [])) {
          if (seg.isManual || !Array.isArray(seg.ptsOrdered)) continue;
          const fl = flMap.get(seg.flightId) || null;
          const i0 = Math.max(0, seg.startIdx || 0);
          const i1 = Math.min(seg.ptsOrdered.length - 1, isFinite(seg.endIdx) ? seg.endIdx : seg.ptsOrdered.length - 1);
          for (let k = i0; k <= i1; k++) {
            const pt = seg.ptsOrdered[k];
            let lon = pt.lon, lat = pt.lat;
            if (canSnap) {
              const pr = FI.pointToLineProjection(lon, lat, c.p0, c.p1);
              lon = pr.lon; lat = pr.lat;
            }
            eoFeats.push({
              type: 'Feature',
              properties: {
                photo: pt.name || '',
                line_id: c.lineId || `L${c.index}`,
                flight: fl ? fl.legendName : (seg.flightName || '')
              },
              geometry: { type: 'Point', coordinates: [lon, lat] }
            });
          }
        }
      }
      if (eoFeats.length) {
        layers.push({
          bridgeKey: `fi_eo::${codeStr}`,
          name: `${codeStr}_EO_Points`,
          group: groupName,
          geometryType: 'point',
          style: {
            mode: 'single',
            fillColor: '#2457a7',
            fillOpacity: 0.85,
            strokeColor: '#ffffff',
            strokeWidth: 1.0,
            pointSize: 3.5
          },
          labelField: 'photo',
          features: eoFeats
        });
      }
    }

    const mainSheets = (fiState.projectArea && Array.isArray(fiState.projectArea.mainSheets))
      ? [...fiState.projectArea.mainSheets]
      : (Array.isArray(fiState.selectedSheets) ? [...fiState.selectedSheets] : []);

    return {
      sourceRoom: 'flight-index',
      sourceProjectName: blockLabel,
      codeStr,
      groupName,
      mainSheets,
      legendTitle: fiState.legendTitle || 'คำอธิบายสัญลักษณ์',
      legendNote: fiState.legendNote || '',
      flightLegendRows: [...usedFlights.values()],
      autoUpdateLayout,
      eoPointCount,
      layers
    };
  }

  function extractPlannedLinesFromGeoLayer(layer, projectName) {
    const out = [];
    if (!layer || !Array.isArray(layer.features)) return { sourceProjectName: projectName || '', layerName: '', lines: out };
    let seq = 1;
    const pushLineCoords = (coords, props) => {
      if (!Array.isArray(coords) || coords.length < 2) return;
      const a = coords[0];
      const b = coords[coords.length - 1];
      if (!Array.isArray(a) || !Array.isArray(b) || !isFinite(a[0]) || !isFinite(a[1]) || !isFinite(b[0]) || !isFinite(b[1])) return;
      const meanLat = (a[1] + b[1]) / 2;
      const meanLon = (a[0] + b[0]) / 2;
      const dLonM = Math.abs(b[0] - a[0]) * 111320 * Math.cos(meanLat * Math.PI / 180);
      const dLatM = Math.abs(b[1] - a[1]) * 111320;
      const axis = dLonM >= dLatM ? 'EW' : 'NS';
      const p0 = (axis === 'EW' ? (a[0] <= b[0] ? a : b) : (a[1] <= b[1] ? a : b));
      const p1 = p0 === a ? b : a;
      const p = props || {};
      const lid = String(p.LINEID || p.line_id || p.LineID || p.NAME || p.name || p.ID || p.id || `L${seq}`).trim();
      out.push({
        id: 'pl_br_' + Date.now().toString(36) + '_' + (seq++),
        lineId: lid,
        axis,
        p0: [Number(p0[0]), Number(p0[1])],
        p1: [Number(p1[0]), Number(p1[1])],
        meanLat,
        meanLon,
        lengthM: haversineMeters(p0[0], p0[1], p1[0], p1[1])
      });
    };

    for (const f of layer.features) {
      if (!f || (f.properties && f.properties.deleted) || !f.geometry) continue;
      const g = f.geometry;
      if (g.type === 'LineString') {
        pushLineCoords(g.coordinates, f.properties);
      } else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
        for (const part of g.coordinates) pushLineCoords(part, f.properties);
      }
    }

    return {
      sourceRoom: 'overview',
      sourceProjectName: String(projectName || '').trim(),
      layerName: String(layer.name || 'FlightLines'),
      lines: out
    };
  }

  global.TGISBridge = {
    pushHandoff,
    consumeHandoff,
    buildFlightIndexHandoff,
    extractPlannedLinesFromGeoLayer
  };
})(typeof window !== 'undefined' ? window : globalThis);
