/* ============================================================================
 * TGIS Office Shell & 2-Way Workspace Bridge (js/tgis-bridge.js)
 * Shared room registry + IndexedDB handoff queue connecting:
 *   - Overview Map (index.html)
 *   - Flight Index Studio (flight-index.html)
 *   - Future specialized TGIS Office rooms
 * ============================================================================ */
(function (global) {
  'use strict';

  const DB_NAME = 'TGIS_Shared_Bridge_DB';
  const STORE_NAME = 'handoff';
  const LS_FALLBACK_PREFIX = 'tgis_bridge_handoff_';
  const MAX_AGE_MS = 15 * 60 * 1000;

  // Extensible TGIS Office Room Registry — add future rooms here (1 line!)
  const OFFICE_ROOMS = [
    {
      id: 'overview',
      label: 'Overview',
      shortLabel: 'Overview',
      href: './index.html',
      title: 'Overview Map & General GIS Workspace'
    },
    {
      id: 'flight-index',
      label: 'Flight Index',
      shortLabel: 'Flight',
      href: './flight-index.html',
      title: 'Flight Index Studio (Block Report)'
    }
  ];

  let dbPromise = null;

  function openBridgeDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      if (!global.indexedDB) return resolve(null);
      try {
        const req = global.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function pushHandoff(direction, payload) {
    const rec = {
      direction: String(direction || ''),
      createdAt: Date.now(),
      payload: payload || {}
    };
    const db = await openBridgeDb();
    if (!db) {
      try { global.localStorage.setItem(LS_FALLBACK_PREFIX + rec.direction, JSON.stringify(rec)); } catch (_) {}
      return true;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(rec, rec.direction);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function consumeHandoff(direction) {
    const key = String(direction || '');
    const db = await openBridgeDb();
    let rec = null;
    if (!db) {
      try {
        rec = JSON.parse(global.localStorage.getItem(LS_FALLBACK_PREFIX + key) || 'null');
        global.localStorage.removeItem(LS_FALLBACK_PREFIX + key);
      } catch (_) {}
    } else {
      rec = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            const val = getReq.result || null;
            if (val) store.delete(key);
            resolve(val);
          };
          getReq.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    }
    if (!rec || !rec.payload) return null;
    if (rec.createdAt && (Date.now() - rec.createdAt) > MAX_AGE_MS) return null;
    return rec.payload;
  }

  function renderOfficeSwitcher(containerEl, activeRoomId, onBeforeNavigate) {
    if (!containerEl) return;
    containerEl.innerHTML = '';
    containerEl.classList.add('tgis-office-switcher');
    containerEl.setAttribute('role', 'navigation');
    containerEl.setAttribute('aria-label', 'TGIS Office Rooms');

    for (const room of OFFICE_ROOMS) {
      const isCurrent = room.id === activeRoomId;
      const a = document.createElement('a');
      a.href = room.href;
      a.className = 'office-room-btn' + (isCurrent ? ' active' : '');
      a.dataset.officeRoom = room.id;
      a.title = room.title;
      if (isCurrent) a.setAttribute('aria-current', 'page');
      a.innerHTML = `<span class="orb-long">${room.label}</span><span class="orb-short">${room.shortLabel}</span>`;
      a.addEventListener('click', async (ev) => {
        if (isCurrent) { ev.preventDefault(); return; }
        ev.preventDefault();
        if (typeof onBeforeNavigate === 'function') {
          try { await onBeforeNavigate(room); } catch (_) {}
        }
        global.location.href = room.href;
      });
      containerEl.appendChild(a);
    }
  }

  function haversineMeters(lon1, lat1, lon2, lat2) {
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
    const includeArea = o.includeArea !== false;
    const includeEoPoints = !!o.includeEoPoints;

    const codeStr = (fiState.projectArea && fiState.projectArea.codeStr)
      ? fiState.projectArea.codeStr
      : (fiState.projectName || 'FlightBlock').replace(/[^\w\u0E00-\u0E7F-]+/g, '_');
    const blockLabel = fiState.fullTitle || fiState.projectName || codeStr;
    const groupName = `Flight Index · ${codeStr}`;
    const layers = [];
    const flMap = new Map((fiState.flights || []).map((f) => [f.id, f]));

    // 1) Stitched Flight Lines
    if (includeLines) {
      const allSegFeats = [];
      const byFlight = new Map();

      for (const c of (fiState.corridors || [])) {
        for (const seg of (c.segments || [])) {
          if (!seg.coords || seg.coords.length < 2) continue;
          const fl = flMap.get(seg.flightId) || null;
          const feat = {
            type: 'Feature',
            properties: {
              block: codeStr,
              line_id: c.lineId || `L${c.index}`,
              line_no: c.index,
              flight: fl ? fl.legendName : (seg.flightName || seg.flightId),
              start_img: seg.startPt ? seg.startPt.name : '',
              end_img: seg.endPt ? seg.endPt.name : '',
              photos: seg.photoCount || 0,
              bs_note: (fl && fl.bsNote) ? fl.bsNote : (fiState.legendNote || ''),
              color: seg.color || (fl ? fl.color : '#2457a7')
            },
            geometry: {
              type: 'LineString',
              coordinates: seg.coords.map((pt) => [Number(pt[0]), Number(pt[1])])
            }
          };
          allSegFeats.push(feat);
          const fKey = seg.flightId || 'unknown';
          if (!byFlight.has(fKey)) {
            byFlight.set(fKey, {
              id: fKey,
              name: fl ? fl.legendName : (seg.flightName || 'Flight'),
              color: seg.color || (fl ? fl.color : '#2457a7'),
              features: []
            });
          }
          byFlight.get(fKey).features.push(feat);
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

    // 2) L7018 ProjectArea Boundary Polygon(s)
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
          fillOpacity: 0.08,
          strokeColor: '#0f172a',
          strokeWidth: 2.0
        },
        labelField: 'sheet_roman',
        features: areaFeats
      });
    }

    // 3) Optional Stitched EO Exposure Points
    if (includeEoPoints) {
      const eoFeats = [];
      const FI = global.TGISFlightIndex;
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
                flight: fl ? fl.legendName : (seg.flightName || ''),
                alt: isFinite(pt.alt) ? pt.alt : null,
                heading: isFinite(pt.heading) ? pt.heading : null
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
            pointSize: 4
          },
          labelField: 'photo',
          features: eoFeats
        });
      }
    }

    return {
      sourceRoom: 'flight-index',
      sourceProjectName: blockLabel,
      codeStr,
      groupName,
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
    OFFICE_ROOMS,
    renderOfficeSwitcher,
    pushHandoff,
    consumeHandoff,
    buildFlightIndexHandoff,
    extractPlannedLinesFromGeoLayer
  };
})(typeof window !== 'undefined' ? window : globalThis);
