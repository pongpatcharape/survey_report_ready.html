/* ============================================================================
 * TGIS Mission Control — Interactive Studio Controller (js/mission/mc-ui.js)
 * Standalone, 100% Serverless & Offline-First:
 *  - Shared Canvas 2D Mercator Map Engine (PC Mouse + Middle-Click Pan + iPad Touch/Pinch)
 *  - Airplane NOTAM Mode (L7018 interactive click + search, Vincenty NM buffer, ZIP)
 *  - UAV Mission Mode (draw/drag/import KML/KMZ/GeoJSON/SHP/ZIP/GPKG/Cloud, UTM buffer,
 *    offline Tambon reverse geocode, SRTM elevation, LOS profile chart, UAV ZIP)
 *  - Airspace & Police Drawer (supports BOTH Airplane & UAV areas)
 *  - Weather Radar (Windy), Saved Missions Archive & Crew/Drone Presets (Local + Drive Sync)
 * ============================================================================ */
(function (global) {
  'use strict';

  const LS_DRAFT = 'tgis_mc_draft_v1';
  const LS_MISSIONS = 'tgis_mc_missions_v1';
  const LS_PRESETS = 'tgis_mc_presets_v1';
  const M_TO_FT = 3.280839895;
  const FT_TO_M = 0.3048;
  const LOS_RANGE_CFG = {
    m:  { ant: { min: 0, max: 50,   step: 1  }, agl: { min: 0, max: 900,  step: 50 } },
    ft: { ant: { min: 0, max: 160,  step: 5  }, agl: { min: 0, max: 3000, step: 50 } }
  };

  const DEFAULT_DRONES = [
    {
      id: 'drone_default_m3e',
      label: 'DJI Mavic 3 Enterprise',
      reg: '',
      brand: 'DJI',
      model: 'Mavic 3 Enterprise',
      sn: '',
      weight: '0.92 กก.',
      maxAlt: '90 เมตร AGL'
    }
  ];

  // --------------------------------------------------------------------------
  // State
  // --------------------------------------------------------------------------
  const state = {
    mode: 'airplane', // 'airplane' | 'uav'
    basemapId: 'esri_hybrid',
    view: {
      centerLon: 100.5018,
      centerLat: 13.7563,
      zoom: 6.2
    },
    // Airplane NOTAM
    l7018Features: [],
    l7018ByCode: new Map(),
    l7018Codes: [],
    selectedSheets: [],
    airResult: null,
    airSignature: '',
    // UAV
    uavPoints: [], // [[lon, lat], ...]
    uavResult: null,
    uavSignature: '',
    uavMinElev: null,
    uavMaxElev: null,
    uavElevSig: '',
    // LOS
    losPickMode: 'none', // 'none' | 'base' | 'target'
    losBase: null,       // [lon, lat]
    losTarget: null,     // [lon, lat]
    savedBasePoint: null, // { lat, lng, antennaHeight }
    losResult: null,
    losView: { xMin: null, xMax: null },
    losUnit: 'm',        // 'm' | 'ft'
    losAntennaM: 5,      // canonical meters
    losAglM: 100,        // canonical meters
    // Airspace & Layout
    airspaceOpen: false,
    losOpen: false,
    sidebarCollapsedByDrawer: false,
    airspaceResult: null,
    // Hover
    hoverSheetCode: null,
    // Presets & Archives
    crewList: [],
    droneList: [],
    editingCrewIdx: -1,
    editingDroneIdx: -1,
    missions: [],
    // Cloud import nav
    cloudStack: [],
    // Active doc modal kind
    activeDocKind: 'airplane-notam'
  };

  // --------------------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setStatus(msg, kind) {
    const el = $('mc-status-bar');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('is-error', 'is-ok');
    if (kind === 'error') el.classList.add('is-error');
    else if (kind === 'ok') el.classList.add('is-ok');
  }

  let draftSaveTimer = null;
  let draftPending = false;

  function saveDraft() {
    if (draftSaveTimer) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
    draftPending = false;
    try {
      const payload = {
        mode: state.mode,
        basemapId: state.basemapId,
        view: state.view,
        airName: $('inp-air-name')?.value || 'NOTAM_A01',
        airLoc: $('inp-air-location')?.value || '',
        airNs: $('inp-air-ns')?.value || '5.0',
        airWe: $('inp-air-we')?.value || '3.0',
        selectedSheets: state.selectedSheets,
        uavName: $('inp-uav-name')?.value || 'UAV_Mission_01',
        uavLoc: $('inp-uav-location')?.value || '',
        uavBuf: $('inp-uav-buffer')?.value || '200',
        uavPoints: state.uavPoints,
        losBase: state.losBase,
        losTarget: state.losTarget,
        savedBasePoint: state.savedBasePoint,
        losUnit: state.losUnit,
        losAntennaM: state.losAntennaM,
        losAglM: state.losAglM
      };
      localStorage.setItem(LS_DRAFT, JSON.stringify(payload));
    } catch (_) {}
  }

  function scheduleSaveDraft(delayMs = 260) {
    draftPending = true;
    if (draftSaveTimer) clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      draftSaveTimer = null;
      saveDraft();
    }, delayMs);
  }

  function flushSaveDraftIfNeeded() {
    if (draftPending || draftSaveTimer) {
      saveDraft();
    }
  }

  function restoreDraft() {
    try {
      const raw = localStorage.getItem(LS_DRAFT);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return;
      if (d.basemapId) state.basemapId = d.basemapId;
      if (d.view && isFinite(d.view.centerLon) && isFinite(d.view.centerLat) && isFinite(d.view.zoom)) {
        state.view = { centerLon: d.view.centerLon, centerLat: d.view.centerLat, zoom: d.view.zoom };
      }
      if ($('inp-air-name') && d.airName) $('inp-air-name').value = d.airName;
      if ($('inp-air-location') && d.airLoc !== undefined) $('inp-air-location').value = d.airLoc;
      if ($('inp-air-ns') && d.airNs) $('inp-air-ns').value = d.airNs;
      if ($('inp-air-we') && d.airWe) $('inp-air-we').value = d.airWe;
      if (Array.isArray(d.selectedSheets)) state.selectedSheets = d.selectedSheets.filter(Boolean);
      if ($('inp-uav-name') && d.uavName) $('inp-uav-name').value = d.uavName;
      if ($('inp-uav-location') && d.uavLoc !== undefined) $('inp-uav-location').value = d.uavLoc;
      if ($('inp-uav-buffer') && d.uavBuf) $('inp-uav-buffer').value = d.uavBuf;
      if (Array.isArray(d.uavPoints)) state.uavPoints = d.uavPoints;
      if (Array.isArray(d.losBase) && d.losBase.length === 2) state.losBase = d.losBase;
      if (Array.isArray(d.losTarget) && d.losTarget.length === 2) state.losTarget = d.losTarget;
      if (d.savedBasePoint) state.savedBasePoint = d.savedBasePoint;
      if (d.losUnit === 'ft' || d.losUnit === 'm') state.losUnit = d.losUnit;
      if (isFinite(Number(d.losAntennaM)) && Number(d.losAntennaM) >= 0) state.losAntennaM = Number(d.losAntennaM);
      if (isFinite(Number(d.losAglM)) && Number(d.losAglM) >= 0) state.losAglM = Number(d.losAglM);
      if (d.mode === 'uav' || d.mode === 'airplane') state.mode = d.mode;
    } catch (_) {}
  }

  async function saveBlobFile(filename, bytes, mimeType) {
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mimeType || 'application/octet-stream' });
    if (global.TGISPlatform && typeof global.TGISPlatform.saveFile === 'function') {
      try {
        const res = await global.TGISPlatform.saveFile(filename, blob);
        if (res && (res.ok || res.cancelled)) return res;
      } catch (_) {}
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { ok: true };
  }

  // --------------------------------------------------------------------------
  // Web Mercator Canvas 2D Map Projection & Tile Renderer
  // --------------------------------------------------------------------------
  const tileCache = global.TGISBasemap
    ? global.TGISBasemap.createTileCache({ maxTiles: 420, retryCooldownMs: 15000 })
    : null;

  let mapCanvas = null;
  let mapCtx = null;
  let mapCssW = 800;
  let mapCssH = 600;
  let renderQueued = false;

  function lonToWorldPx(lon, zoom) {
    const scale = 256 * Math.pow(2, zoom);
    return ((lon + 180) / 360) * scale;
  }

  function latToWorldPx(lat, zoom) {
    const clamped = Math.max(-85.051128, Math.min(85.051128, lat));
    const rad = clamped * Math.PI / 180;
    const scale = 256 * Math.pow(2, zoom);
    return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale;
  }

  function worldPxToLon(wx, zoom) {
    const scale = 256 * Math.pow(2, zoom);
    return (wx / scale) * 360 - 180;
  }

  function worldPxToLat(wy, zoom) {
    const scale = 256 * Math.pow(2, zoom);
    const n = Math.PI - (2 * Math.PI * wy) / scale;
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function lonLatToScreen(lon, lat) {
    const z = state.view.zoom;
    const cx = lonToWorldPx(state.view.centerLon, z);
    const cy = latToWorldPx(state.view.centerLat, z);
    return [
      (lonToWorldPx(lon, z) - cx) + mapCssW * 0.5,
      (latToWorldPx(lat, z) - cy) + mapCssH * 0.5
    ];
  }

  function screenToLonLat(sx, sy) {
    const z = state.view.zoom;
    const cx = lonToWorldPx(state.view.centerLon, z);
    const cy = latToWorldPx(state.view.centerLat, z);
    return [
      worldPxToLon(cx + (sx - mapCssW * 0.5), z),
      worldPxToLat(cy + (sy - mapCssH * 0.5), z)
    ];
  }

  function getViewportBounds() {
    const tl = screenToLonLat(0, 0);
    const br = screenToLonLat(mapCssW, mapCssH);
    return [Math.min(tl[0], br[0]), Math.min(tl[1], br[1]), Math.max(tl[0], br[0]), Math.max(tl[1], br[1])];
  }

  function fitBounds(minLon, minLat, maxLon, maxLat, padPx) {
    if (!isFinite(minLon) || !isFinite(minLat) || !isFinite(maxLon) || !isFinite(maxLat)) return;
    const pad = padPx || 48;
    const availW = Math.max(80, mapCssW - pad * 2);
    const availH = Math.max(80, mapCssH - pad * 2);
    const spanLon = Math.max(0.002, maxLon - minLon);
    const cLon = (minLon + maxLon) * 0.5;
    const cLat = (minLat + maxLat) * 0.5;

    const zX = Math.log2((availW * 360) / (256 * spanLon));
    const y1 = latToWorldPx(maxLat, 0);
    const y2 = latToWorldPx(minLat, 0);
    const spanY0 = Math.max(1e-5, Math.abs(y2 - y1));
    const zY = Math.log2(availH / spanY0);

    state.view.centerLon = cLon;
    state.view.centerLat = cLat;
    state.view.zoom = Math.max(4, Math.min(18, Math.min(zX, zY)));
    scheduleRender();
    saveDraft();
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderMap();
    });
  }

  function resizeMapCanvas() {
    if (!mapCanvas) return;
    const parent = mapCanvas.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w < 10 || h < 10) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    mapCssW = w;
    mapCssH = h;
    if (mapCanvas.width !== Math.round(w * dpr) || mapCanvas.height !== Math.round(h * dpr)) {
      mapCanvas.width = Math.round(w * dpr);
      mapCanvas.height = Math.round(h * dpr);
    }
    scheduleRender();
  }

  function drawRingPath(ctx, ring) {
    if (!ring || ring.length < 2) return;
    for (let i = 0; i < ring.length; i++) {
      const [sx, sy] = lonLatToScreen(ring[i][0], ring[i][1]);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
  }

  function renderBasemap(ctx) {
    ctx.fillStyle = '#dfe7ef';
    ctx.fillRect(0, 0, mapCssW, mapCssH);
    if (!tileCache || !global.TGISField) return;

    const style = global.TGISField.getBasemapStyle(state.basemapId);
    if (!style || !Array.isArray(style.urls)) return;

    const z = state.view.zoom;
    const tileZ = Math.max(1, Math.min(style.maxZoom || 19, Math.round(z)));
    const scaleFactor = Math.pow(2, z - tileZ);
    const tileSizePx = 256 * scaleFactor;
    const maxTileIdx = Math.pow(2, tileZ);

    const cx = lonToWorldPx(state.view.centerLon, z);
    const cy = latToWorldPx(state.view.centerLat, z);
    const leftW = cx - mapCssW * 0.5;
    const topW = cy - mapCssH * 0.5;

    const x0 = Math.floor(leftW / tileSizePx);
    const x1 = Math.floor((leftW + mapCssW) / tileSizePx);
    const y0 = Math.max(0, Math.floor(topW / tileSizePx));
    const y1 = Math.min(maxTileIdx - 1, Math.floor((topW + mapCssH) / tileSizePx));

    for (let li = 0; li < style.urls.length; li++) {
      const tmpl = style.urls[li];
      const lMaxZ = (style.layerMaxZooms && style.layerMaxZooms[li]) || style.maxZoom || 19;
      if (tileZ > lMaxZ) continue;
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const wrapX = ((tx % maxTileIdx) + maxTileIdx) % maxTileIdx;
          const url = tmpl.replace('{z}', tileZ).replace('{x}', wrapX).replace('{y}', ty);
          const entry = tileCache.getTile(url, scheduleRender);
          if (entry && entry.loaded && entry.img) {
            const dx = tx * tileSizePx - leftW;
            const dy = ty * tileSizePx - topW;
            ctx.drawImage(entry.img, Math.floor(dx), Math.floor(dy), Math.ceil(tileSizePx) + 1, Math.ceil(tileSizePx) + 1);
          }
        }
      }
    }
  }

  function renderAirspaceOverlay(ctx, vp) {
    if (!state.airspaceOpen || !global.TGISMissionAirspace) return;
    const ds = global.TGISMissionAirspace.getLoadedDatasets();
    if (!ds.loaded) return;

    const overlap = (b) => !(vp[2] < b[0] || vp[0] > b[2] || vp[3] < b[1] || vp[1] > b[3]);

    // 1. PDR Polygons & FIR Lines
    for (let i = 0; i < ds.pdr.length; i++) {
      const item = ds.pdr[i];
      if (!item.b || !overlap(item.b)) continue;
      if (item.geomType === 'line') {
        ctx.save();
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        for (let li = 0; li < item.g.length; li++) drawRingPath(ctx, item.g[li]);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.save();
        ctx.fillStyle = 'rgba(220, 38, 38, 0.24)';
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let pi = 0; pi < item.g.length; pi++) {
          for (let ri = 0; ri < item.g[pi].length; ri++) drawRingPath(ctx, item.g[pi][ri]);
        }
        ctx.fill('evenodd');
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2. Aerodrome Radius Polygons (Amber)
    for (let i = 0; i < ds.aerodrome.length; i++) {
      const item = ds.aerodrome[i];
      if (!item.b || !overlap(item.b)) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let pi = 0; pi < item.g.length; pi++) {
        for (let ri = 0; ri < item.g[pi].length; ri++) drawRingPath(ctx, item.g[pi][ri]);
      }
      ctx.fill('evenodd');
      ctx.stroke();
      ctx.restore();
    }

    // 3. Nearby Police Markers (Blue)
    const stations = (state.airspaceResult && state.airspaceResult.policeStations) || [];
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const [sx, sy] = lonLatToScreen(st.lng, st.lat);
      ctx.save();
      ctx.fillStyle = '#2563eb';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), sx, sy + 0.5);

      const lbl = `${st.name} (${st.distanceKm} km)`;
      ctx.font = '600 11px "Plus Jakarta Sans", "Anuphan", sans-serif';
      const tw = ctx.measureText(lbl).width;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(sx + 11, sy - 9, tw + 10, 18);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(lbl, sx + 16, sy);
      ctx.restore();
    }
  }

  function renderAirplaneOverlay(ctx, vp) {
    const selSet = new Set(state.selectedSheets);
    const overlap = (b) => !(vp[2] < b[0] || vp[0] > b[2] || vp[3] < b[1] || vp[1] > b[3]);
    const showLabels = state.view.zoom >= 8.6;

    // 1. L7018 Sheet Grid — batch unselected sheets into a single Path draw call for 60–120fps pan/zoom
    const selectedItems = [];
    const labelItems = [];
    let hoverItem = null;
    let hasBaseGrid = false;

    ctx.beginPath();
    for (let i = 0; i < state.l7018Features.length; i++) {
      const item = state.l7018Features[i];
      if (!overlap(item.bbox)) continue;
      const isSel = selSet.has(item.code);
      const isHover = !isSel && state.hoverSheetCode === item.code;
      if (isSel) {
        selectedItems.push(item);
        labelItems.push({ item, isSel: true });
        continue;
      }
      if (showLabels) {
        labelItems.push({ item, isSel: false });
      }
      if (isHover) {
        hoverItem = item;
        continue;
      }
      for (let pi = 0; pi < item.polys.length; pi++) {
        drawRingPath(ctx, item.polys[pi][0]);
        ctx.closePath();
      }
      hasBaseGrid = true;
    }
    if (hasBaseGrid) {
      ctx.fillStyle = 'rgba(37, 99, 235, 0.06)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.72)';
      ctx.lineWidth = 1;
      ctx.fill();
      ctx.stroke();
    }

    if (hoverItem) {
      ctx.beginPath();
      for (let pi = 0; pi < hoverItem.polys.length; pi++) {
        drawRingPath(ctx, hoverItem.polys[pi][0]);
        ctx.closePath();
      }
      ctx.fillStyle = 'rgba(59, 130, 246, 0.2)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.72)';
      ctx.lineWidth = 1;
      ctx.fill();
      ctx.stroke();
    }

    if (selectedItems.length) {
      ctx.beginPath();
      for (let si = 0; si < selectedItems.length; si++) {
        const item = selectedItems[si];
        for (let pi = 0; pi < item.polys.length; pi++) {
          drawRingPath(ctx, item.polys[pi][0]);
          ctx.closePath();
        }
      }
      ctx.fillStyle = 'rgba(14, 165, 233, 0.34)';
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 2.2;
      ctx.fill();
      ctx.stroke();
    }

    if (labelItems.length) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      let lastFontSel = null;
      for (let li = 0; li < labelItems.length; li++) {
        const { item, isSel } = labelItems[li];
        if (isSel !== lastFontSel) {
          ctx.font = `${isSel ? '700' : '600'} 11px ui-monospace, Consolas, monospace`;
          ctx.fillStyle = isSel ? '#0369a1' : '#1e3a8a';
          lastFontSel = isSel;
        }
        const [cx, cy] = lonLatToScreen(item.centroid[0], item.centroid[1]);
        ctx.strokeText(item.code, cx, cy);
        ctx.fillText(item.code, cx, cy);
      }
      ctx.restore();
    }

    // 2. Generated NOTAM Inner Block (Yellow Merged) & Outer Buffer (Red) + 4 Corner Pins
    if (state.airResult) {
      const r = state.airResult;
      if (Array.isArray(r.dissolvedCoords) && r.dissolvedCoords.length) {
        ctx.save();
        ctx.beginPath();
        for (let pi = 0; pi < r.dissolvedCoords.length; pi++) {
          for (let ri = 0; ri < r.dissolvedCoords[pi].length; ri++) {
            drawRingPath(ctx, r.dissolvedCoords[pi][ri]);
          }
        }
        ctx.fillStyle = 'rgba(234, 179, 8, 0.18)';
        ctx.strokeStyle = '#eab308';
        ctx.lineWidth = 2.8;
        ctx.fill('evenodd');
        ctx.stroke();
        ctx.restore();
      } else if (r.extent) {
        const b = r.extent;
        const innerRing = [[b.minLon, b.minLat], [b.maxLon, b.minLat], [b.maxLon, b.maxLat], [b.minLon, b.maxLat], [b.minLon, b.minLat]];
        ctx.save();
        ctx.beginPath();
        drawRingPath(ctx, innerRing);
        ctx.fillStyle = 'rgba(234, 179, 8, 0.18)';
        ctx.strokeStyle = '#eab308';
        ctx.lineWidth = 2.8;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      const bufRing = r.notamRing || (r.bufferFeature && r.bufferFeature.geometry && r.bufferFeature.geometry.coordinates[0] && r.bufferFeature.geometry.coordinates[0][0]);
      if (Array.isArray(bufRing) && bufRing.length >= 4) {
        ctx.save();
        ctx.beginPath();
        drawRingPath(ctx, bufRing);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.10)';
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([7, 4]);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      if (Array.isArray(r.corners)) {
        for (let i = 0; i < r.corners.length; i++) {
          const c = r.corners[i];
          const [sx, sy] = lonLatToScreen(c.lonDd, c.latDd);
          ctx.save();
          ctx.fillStyle = '#dc2626';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.font = '700 10.5px ui-monospace, Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(255,255,255,0.92)';
          ctx.strokeText(c.key, sx, sy - 10);
          ctx.fillStyle = '#991b1b';
          ctx.fillText(c.key, sx, sy - 10);
          ctx.restore();
        }
      }
    }
  }

  function renderUavOverlay(ctx) {
    // 1. Buffer polygon (Red dashed)
    if (state.uavResult && Array.isArray(state.uavResult.bufferCoords) && state.uavResult.bufferCoords.length >= 4) {
      ctx.save();
      ctx.beginPath();
      drawRingPath(ctx, state.uavResult.bufferCoords);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.10)';
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 4]);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 2. Mission Polygon (Orange)
    if (state.uavPoints.length >= 2) {
      ctx.save();
      ctx.beginPath();
      const closed = state.uavPoints.length >= 3 ? state.uavPoints.concat([state.uavPoints[0]]) : state.uavPoints;
      drawRingPath(ctx, closed);
      if (state.uavPoints.length >= 3) {
        ctx.fillStyle = 'rgba(249, 115, 22, 0.18)';
        ctx.fill();
      }
      ctx.strokeStyle = '#ea580c';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }

    // 3. Draggable UAV Vertices
    for (let i = 0; i < state.uavPoints.length; i++) {
      const [sx, sy] = lonLatToScreen(state.uavPoints[i][0], state.uavPoints[i][1]);
      ctx.save();
      ctx.fillStyle = '#ea580c';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 9.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), sx, sy + 0.5);
      ctx.restore();
    }

    // 4. LOS Line + Base (B) & Target (T) Markers
    if (state.losBase && state.losTarget) {
      const [bx, by] = lonLatToScreen(state.losBase[0], state.losBase[1]);
      const [tx, ty] = lonLatToScreen(state.losTarget[0], state.losTarget[1]);
      ctx.save();
      ctx.strokeStyle = state.losResult && state.losResult.isBlocked ? '#dc2626' : '#059669';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.restore();
    }

    const drawPin = (coord, color, label) => {
      if (!coord) return;
      const [sx, sy] = lonLatToScreen(coord[0], coord[1]);
      ctx.save();
      ctx.fillStyle = color;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(sx, sy, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy + 0.5);
      ctx.restore();
    };
    drawPin(state.losBase, '#2563eb', 'B');
    drawPin(state.losTarget, '#9333ea', 'T');
  }

  function renderMap() {
    if (!mapCanvas || !mapCtx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    mapCtx.save();
    mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const vp = getViewportBounds();
    renderBasemap(mapCtx);
    renderAirspaceOverlay(mapCtx, vp);
    if (state.mode === 'airplane') renderAirplaneOverlay(mapCtx, vp);
    else renderUavOverlay(mapCtx);

    mapCtx.restore();
  }

  // --------------------------------------------------------------------------
  // Map Pointer & Touch Interactions (PC Mouse + Middle-Click Pan + iPad Pinch)
  // --------------------------------------------------------------------------
  function hitTestUavMarker(sx, sy) {
    const tol = 14;
    if (state.losBase) {
      const [bx, by] = lonLatToScreen(state.losBase[0], state.losBase[1]);
      if (Math.hypot(sx - bx, sy - by) <= tol) return { kind: 'los-base' };
    }
    if (state.losTarget) {
      const [tx, ty] = lonLatToScreen(state.losTarget[0], state.losTarget[1]);
      if (Math.hypot(sx - tx, sy - ty) <= tol) return { kind: 'los-target' };
    }
    for (let i = state.uavPoints.length - 1; i >= 0; i--) {
      const [vx, vy] = lonLatToScreen(state.uavPoints[i][0], state.uavPoints[i][1]);
      if (Math.hypot(sx - vx, sy - vy) <= tol) return { kind: 'uav-vtx', index: i };
    }
    return null;
  }

  function findSheetAtLonLat(lon, lat) {
    if (!global.TGISMissionUav) return null;
    for (let i = 0; i < state.l7018Features.length; i++) {
      const it = state.l7018Features[i];
      if (lon < it.bbox[0] || lon > it.bbox[2] || lat < it.bbox[1] || lat > it.bbox[3]) continue;
      for (let pi = 0; pi < it.polys.length; pi++) {
        if (global.TGISMissionUav.pointInPolygonRings(lon, lat, it.polys[pi])) return it.code;
      }
    }
    return null;
  }

  function wireMapInteractions() {
    const activePointers = new Map();
    let dragMode = 'none'; // 'pan' | 'uav-vtx' | 'los-base' | 'los-target' | 'pinch'
    let dragVtxIdx = -1;
    let startX = 0, startY = 0;
    let startCenterWx = 0, startCenterWy = 0;
    let movedDist = 0;
    let pinchStartDist = 0, pinchStartZoom = 6, pinchMidLonLat = [100.5, 13.75];
    let hoverHitRaf = 0;
    let pendingHoverLon = 0;
    let pendingHoverLat = 0;

    const getCanvasXY = (e) => {
      const rect = mapCanvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };

    mapCanvas.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return; // right-click handled by contextmenu
      mapCanvas.setPointerCapture(e.pointerId);
      const [sx, sy] = getCanvasXY(e);
      activePointers.set(e.pointerId, { x: sx, y: sy });

      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        pinchStartDist = Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        pinchStartZoom = state.view.zoom;
        pinchMidLonLat = screenToLonLat((pts[0].x + pts[1].x) * 0.5, (pts[0].y + pts[1].y) * 0.5);
        dragMode = 'pinch';
        movedDist = 999;
        return;
      }

      startX = sx;
      startY = sy;
      movedDist = 0;
      startCenterWx = lonToWorldPx(state.view.centerLon, state.view.zoom);
      startCenterWy = latToWorldPx(state.view.centerLat, state.view.zoom);

      // Middle mouse button ALWAYS pans cleanly
      if (e.button === 1) {
        e.preventDefault();
        dragMode = 'pan';
        mapCanvas.classList.add('is-panning');
        return;
      }

      if (state.mode === 'uav' && state.losPickMode === 'none') {
        const hit = hitTestUavMarker(sx, sy);
        if (hit) {
          dragMode = hit.kind;
          dragVtxIdx = hit.index !== undefined ? hit.index : -1;
          return;
        }
      }
      dragMode = 'pan';
      mapCanvas.classList.add('is-panning');
    });

    mapCanvas.addEventListener('pointermove', (e) => {
      const [sx, sy] = getCanvasXY(e);
      const [lon, lat] = screenToLonLat(sx, sy);
      const coordEl = $('mc-cursor-coords');
      if (coordEl) coordEl.textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: sx, y: sy });
      }

      if (dragMode === 'pinch' && activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const curDist = Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        const nextZoom = Math.max(4, Math.min(18.5, pinchStartZoom + Math.log2(curDist / pinchStartDist)));
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        state.view.zoom = nextZoom;
        const targetWx = lonToWorldPx(pinchMidLonLat[0], nextZoom) - (midX - mapCssW * 0.5);
        const targetWy = latToWorldPx(pinchMidLonLat[1], nextZoom) - (midY - mapCssH * 0.5);
        state.view.centerLon = worldPxToLon(targetWx, nextZoom);
        state.view.centerLat = worldPxToLat(targetWy, nextZoom);
        scheduleRender();
        return;
      }

      if (dragMode === 'none') {
        if (state.mode === 'airplane' && state.l7018Features.length) {
          pendingHoverLon = lon;
          pendingHoverLat = lat;
          if (!hoverHitRaf) {
            hoverHitRaf = requestAnimationFrame(() => {
              hoverHitRaf = 0;
              if (dragMode !== 'none' || state.mode !== 'airplane' || !state.l7018Features.length) return;
              const code = findSheetAtLonLat(pendingHoverLon, pendingHoverLat);
              if (code !== state.hoverSheetCode) {
                state.hoverSheetCode = code;
                scheduleRender();
              }
            });
          }
        }
        return;
      }

      const dx = sx - startX;
      const dy = sy - startY;
      movedDist = Math.max(movedDist, Math.hypot(dx, dy));

      if (dragMode === 'pan') {
        state.view.centerLon = worldPxToLon(startCenterWx - dx, state.view.zoom);
        state.view.centerLat = worldPxToLat(startCenterWy - dy, state.view.zoom);
        scheduleRender();
      } else if (dragMode === 'uav-vtx' && dragVtxIdx >= 0) {
        state.uavPoints[dragVtxIdx] = [+lon.toFixed(6), +lat.toFixed(6)];
        state.uavResult = null;
        syncUavStatsUI();
        scheduleRender();
      } else if (dragMode === 'los-base') {
        state.losBase = [+lon.toFixed(6), +lat.toFixed(6)];
        syncLosInputsUI();
        scheduleRender();
      } else if (dragMode === 'los-target') {
        state.losTarget = [+lon.toFixed(6), +lat.toFixed(6)];
        syncLosInputsUI();
        scheduleRender();
      }
    });

    const endPointer = (e) => {
      const wasDragMode = dragMode;
      const wasMoved = movedDist;
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) {
        dragMode = 'none';
        dragVtxIdx = -1;
        mapCanvas.classList.remove('is-panning');
      }
      if (wasDragMode === 'uav-vtx' || wasDragMode === 'los-base' || wasDragMode === 'los-target') {
        saveDraft();
        return;
      }
      if (wasDragMode === 'pan' && wasMoved <= 8 && e.button !== 1) {
        const [sx, sy] = getCanvasXY(e);
        handleMapTap(sx, sy);
      } else if (wasDragMode === 'pan' || wasDragMode === 'pinch') {
        scheduleSaveDraft(220);
      }
    };

    mapCanvas.addEventListener('pointerup', endPointer);
    mapCanvas.addEventListener('pointercancel', endPointer);

    // Suppress middle-click autoscroll icon on Windows
    mapCanvas.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });

    // Right-click on UAV vertex deletes it
    mapCanvas.addEventListener('contextmenu', (e) => {
      if (state.mode !== 'uav') return;
      e.preventDefault();
      const [sx, sy] = getCanvasXY(e);
      const hit = hitTestUavMarker(sx, sy);
      if (hit && hit.kind === 'uav-vtx') {
        state.uavPoints.splice(hit.index, 1);
        state.uavResult = null;
        syncUavStatsUI();
        saveDraft();
        scheduleRender();
        setStatus(`Removed vertex (${state.uavPoints.length} pts)`, 'ok');
      }
    });

    // Mouse wheel zoom toward cursor
    mapCanvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [sx, sy] = getCanvasXY(e);
      const anchor = screenToLonLat(sx, sy);
      const delta = e.deltaY < 0 ? 0.55 : -0.55;
      const nextZ = Math.max(4, Math.min(18.5, state.view.zoom + delta));
      state.view.zoom = nextZ;
      const targetWx = lonToWorldPx(anchor[0], nextZ) - (sx - mapCssW * 0.5);
      const targetWy = latToWorldPx(anchor[1], nextZ) - (sy - mapCssH * 0.5);
      state.view.centerLon = worldPxToLon(targetWx, nextZ);
      state.view.centerLat = worldPxToLat(targetWy, nextZ);
      scheduleRender();
      scheduleSaveDraft(280);
    }, { passive: false });
  }

  function handleMapTap(sx, sy) {
    const [lon, lat] = screenToLonLat(sx, sy);

    if (state.mode === 'airplane') {
      const code = findSheetAtLonLat(lon, lat);
      if (!code) return;
      const idx = state.selectedSheets.indexOf(code);
      if (idx >= 0) state.selectedSheets.splice(idx, 1);
      else state.selectedSheets.push(code);
      renderSheetChips();
      saveDraft();
      scheduleRender();
      setStatus(`${idx >= 0 ? 'Removed' : 'Selected'} sheet ${code} (${state.selectedSheets.length} selected)`);
      return;
    }

    // UAV mode
    if (state.losPickMode === 'base') {
      state.losBase = [+lon.toFixed(6), +lat.toFixed(6)];
      state.losPickMode = 'none';
      mapCanvas.classList.remove('is-picking');
      syncLosInputsUI();
      saveDraft();
      scheduleRender();
      setStatus(`Base point set (${lat.toFixed(5)}, ${lon.toFixed(5)})`, 'ok');
      return;
    }
    if (state.losPickMode === 'target') {
      state.losTarget = [+lon.toFixed(6), +lat.toFixed(6)];
      state.losPickMode = 'none';
      mapCanvas.classList.remove('is-picking');
      syncLosInputsUI();
      saveDraft();
      scheduleRender();
      setStatus(`Target point set (${lat.toFixed(5)}, ${lon.toFixed(5)})`, 'ok');
      return;
    }

    state.uavPoints.push([+lon.toFixed(6), +lat.toFixed(6)]);
    state.uavResult = null;
    syncUavStatsUI();
    saveDraft();
    scheduleRender();
    setStatus(`Added vertex #${state.uavPoints.length}`);
  }

  // --------------------------------------------------------------------------
  // L7018 Index Loading & Sheet Picker
  // --------------------------------------------------------------------------
  async function loadL7018Index() {
    try {
      const res = await fetch('./index_l7018.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const gj = await res.json();
      const features = Array.isArray(gj.features) ? gj.features : [];
      state.l7018Features = [];
      state.l7018ByCode.clear();

      for (let i = 0; i < features.length; i++) {
        const f = features[i];
        const props = f.properties || {};
        const code = String(props.Sheet_dash || props.sheet_dash || props.SHEET_DASH || props.MAPSHEET || '').trim();
        if (!code || !f.geometry) continue;
        const polys = f.geometry.type === 'Polygon'
          ? [f.geometry.coordinates]
          : (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : []);
        if (!polys.length) continue;

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let pi = 0; pi < polys.length; pi++) {
          const outer = polys[pi][0] || [];
          for (let k = 0; k < outer.length; k++) {
            const x = outer[k][0], y = outer[k][1];
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
        const entry = {
          code,
          feature: f,
          polys,
          bbox: [minX, minY, maxX, maxY],
          centroid: [(minX + maxX) * 0.5, (minY + maxY) * 0.5]
        };
        state.l7018Features.push(entry);
        state.l7018ByCode.set(code, entry);
      }
      state.l7018Codes = Array.from(state.l7018ByCode.keys()).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      renderSheetChips();
      scheduleRender();
    } catch (err) {
      setStatus(`Failed to load L7018 index: ${err.message}`, 'error');
    }
  }

  function renderSheetChips() {
    const wrap = $('mc-sheet-chips');
    const searchInp = $('inp-sheet-search');
    const countEl = $('lbl-sheet-count');
    if (!wrap || !searchInp) return;

    if (countEl) countEl.textContent = String(state.selectedSheets.length);
    wrap.querySelectorAll('.mc-sheet-chip').forEach((el) => el.remove());

    for (let i = 0; i < state.selectedSheets.length; i++) {
      const code = state.selectedSheets[i];
      const chip = document.createElement('span');
      chip.className = 'mc-sheet-chip';
      chip.innerHTML = `${escHtml(code)} <button type="button" aria-label="Remove ${escHtml(code)}">&times;</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        state.selectedSheets = state.selectedSheets.filter((s) => s !== code);
        renderSheetChips();
        saveDraft();
        scheduleRender();
      });
      wrap.insertBefore(chip, searchInp);
    }
    syncAirplaneResultName();
  }

  function renderSheetDropdown(query) {
    const dd = $('mc-sheet-dropdown');
    if (!dd) return;
    const q = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
    const selSet = new Set(state.selectedSheets);
    const matches = state.l7018Codes
      .filter((c) => !q || c.toLowerCase().replace(/\s+/g, '').includes(q))
      .slice(0, 40);

    if (!matches.length) {
      dd.innerHTML = '<div style="padding:8px;font-size:11.5px;color:var(--ui-fg-muted);text-align:center;">No matching sheets</div>';
    } else {
      dd.innerHTML = matches.map((c) => `
        <button type="button" class="mc-sheet-opt${selSet.has(c) ? ' is-selected' : ''}" data-sheet-opt="${escHtml(c)}">
          <span>${escHtml(c)}</span>
          <span>${selSet.has(c) ? '✓' : '+'}</span>
        </button>
      `).join('');
      dd.querySelectorAll('[data-sheet-opt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const code = btn.getAttribute('data-sheet-opt');
          const idx = state.selectedSheets.indexOf(code);
          if (idx >= 0) state.selectedSheets.splice(idx, 1);
          else state.selectedSheets.push(code);
          $('inp-sheet-search').value = '';
          renderSheetChips();
          renderSheetDropdown('');
          saveDraft();
          scheduleRender();
        });
      });
    }
    dd.classList.remove('hidden');
  }

  // --------------------------------------------------------------------------
  // Airplane NOTAM Workflow (Canonical Naming: NOTAM_Axx_Sheet1_Sheet2)
  // --------------------------------------------------------------------------
  function getNormalizedSelectedSheets() {
    if (!global.TGISNotam) return state.selectedSheets.slice();
    const seen = new Set();
    const list = [];
    for (let i = 0; i < state.selectedSheets.length; i++) {
      const norm = global.TGISNotam.normalizeSheetCode(state.selectedSheets[i]);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        list.push(norm);
      }
    }
    list.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    return list;
  }

  function getAirplaneBaseName() {
    const raw = ($('inp-air-name')?.value || 'NOTAM_A01').trim() || 'NOTAM_A01';
    return global.TGISNotam ? global.TGISNotam.sanitizeFilename(raw, 'NOTAM_A01') : raw;
  }

  function getAirplaneFullName() {
    const baseName = getAirplaneBaseName();
    const sheetCodes = getNormalizedSelectedSheets();
    if (!sheetCodes.length || !global.TGISNotam) return baseName;
    const suffix = `_${sheetCodes.join('_')}`;
    if (baseName.toLowerCase().endsWith(suffix.toLowerCase())) return baseName;
    return global.TGISNotam.composeNotamBlockName(baseName, sheetCodes);
  }

  function getAirplaneParamsSignature() {
    const sheets = state.selectedSheets.slice().sort().join(',');
    const ns = Math.max(0, parseFloat($('inp-air-ns')?.value) || 0);
    const we = Math.max(0, parseFloat($('inp-air-we')?.value) || 0);
    return `${sheets}|${ns}|${we}`;
  }

  function syncAirplaneResultName() {
    const baseName = getAirplaneBaseName();
    const fullName = getAirplaneFullName();
    const safeName = global.TGISNotam ? global.TGISNotam.sanitizeFilename(fullName, 'NOTAM_A01') : fullName;
    const sheetCodes = getNormalizedSelectedSheets();

    const lbl = $('lbl-air-output-name');
    if (lbl) {
      lbl.textContent = safeName;
      lbl.classList.toggle('hidden', !sheetCodes.length);
    }

    if (state.airResult) {
      state.airResult.blockCode = baseName;
      state.airResult.notamName = fullName;
      state.airResult.safeName = safeName;
      state.airResult.sheets = sheetCodes;
      state.airResult.sheetsText = sheetCodes.join(', ');
      if (state.airResult.bufferFeature && state.airResult.bufferFeature.properties) {
        state.airResult.bufferFeature.properties.NOTAM_Name = fullName;
      }
    }
    return { baseName, fullName, safeName, sheetCodes };
  }

  async function ensureFreshAirplaneResult() {
    if (!state.airResult || state.airSignature !== getAirplaneParamsSignature()) {
      return await generateAirplaneNotam();
    }
    syncAirplaneResultName();
    return state.airResult;
  }

  async function generateAirplaneNotam() {
    if (!state.selectedSheets.length) {
      setStatus('Select at least 1 L7018 sheet first.', 'error');
      return null;
    }
    const feats = state.selectedSheets
      .map((c) => state.l7018ByCode.get(c))
      .filter(Boolean)
      .map((item) => item.feature);
    if (!feats.length) {
      setStatus('Selected L7018 sheets not found in index.', 'error');
      return null;
    }
    const blockCode = getAirplaneBaseName();
    const sheetCodes = getNormalizedSelectedSheets();
    const notamName = getAirplaneFullName();
    const offsetNsNm = Math.max(0, parseFloat($('inp-air-ns')?.value) || 0);
    const offsetEwNm = Math.max(0, parseFloat($('inp-air-we')?.value) || 0);

    try {
      const result = global.TGISNotam.computeNotamArea(feats, {
        blockCode,
        notamName,
        sheets: sheetCodes,
        offsetNsNm,
        offsetEwNm
      });

      const notamRing = result.bufferFeature && result.bufferFeature.geometry && result.bufferFeature.geometry.coordinates[0]
        ? result.bufferFeature.geometry.coordinates[0][0]
        : [];
      let bMinLon = Infinity, bMinLat = Infinity, bMaxLon = -Infinity, bMaxLat = -Infinity;
      for (const c of result.corners || []) {
        if (c.lonDd < bMinLon) bMinLon = c.lonDd;
        if (c.latDd < bMinLat) bMinLat = c.latDd;
        if (c.lonDd > bMaxLon) bMaxLon = c.lonDd;
        if (c.latDd > bMaxLat) bMaxLat = c.latDd;
      }
      result.notamRing = notamRing;
      result.notamBounds = { minLon: bMinLon, minLat: bMinLat, maxLon: bMaxLon, maxLat: bMaxLat };
      result.dissolvedCoords = await global.TGISNotam.dissolveInputPolygons(feats);
      state.airResult = result;
      state.airSignature = getAirplaneParamsSignature();
      syncAirplaneResultName();

      // Update 4-corner card
      const card = $('air-corners-card');
      const list = $('air-corners-list');
      if (card && list) {
        list.innerHTML = result.corners.map((c) => `
          <div class="mc-dms-row">
            <b>${escHtml(c.key)}</b>
            <span>${escHtml(global.TGISNotam.ddToCompactDms(c.latDd, true))} ${escHtml(global.TGISNotam.ddToCompactDms(c.lonDd, false))}</span>
          </div>
        `).join('');
        card.classList.remove('hidden');
      }

      // Fit to NOTAM outer buffer
      fitBounds(bMinLon, bMinLat, bMaxLon, bMaxLat, 56);
      setStatus(`Generated NOTAM "${result.safeName}" (${state.selectedSheets.length} sheet(s) merged)`, 'ok');

      if (state.airspaceOpen) runAirspaceAnalysis();
      return result;
    } catch (err) {
      setStatus(`NOTAM error: ${err.message}`, 'error');
      return null;
    }
  }

  function clearAirplane() {
    state.selectedSheets = [];
    state.airResult = null;
    state.airSignature = '';
    if ($('inp-air-location')) $('inp-air-location').value = '';
    if ($('air-corners-card')) $('air-corners-card').classList.add('hidden');
    renderSheetChips();
    syncAirplaneResultName();
    saveDraft();
    scheduleRender();
    setStatus('Cleared Airplane NOTAM selection.');
  }

  // --------------------------------------------------------------------------
  // UAV Mission Workflow
  // --------------------------------------------------------------------------
  function syncUavStatsUI() {
    const el = $('lbl-uav-stats');
    if (!el) return;
    if (state.uavResult) {
      const area = state.uavResult.innerAreaSqKm;
      const areaStr = area >= 100 ? area.toFixed(1) : area.toFixed(2);
      el.textContent = `${state.uavPoints.length} pts · ${areaStr} km²`;
      el.title = `${state.uavPoints.length} vertices · ${area.toFixed(3)} km²`;
    } else {
      el.textContent = `${state.uavPoints.length} pt${state.uavPoints.length === 1 ? '' : 's'}`;
      el.title = el.textContent;
    }
  }

  function getUavParamsSignature() {
    const bufM = Math.max(0, parseFloat($('inp-uav-buffer')?.value) || 0);
    return `${state.uavPoints.map((p) => `${p[0]},${p[1]}`).join(';')}|${bufM}`;
  }

  async function ensureFreshUavResult() {
    if (!state.uavResult || state.uavSignature !== getUavParamsSignature()) {
      return await generateUavArea();
    }
    return state.uavResult;
  }

  async function generateUavArea() {
    if (state.uavPoints.length < 3) {
      setStatus('Place at least 3 vertices or import a polygon first.', 'error');
      return null;
    }
    const bufM = Math.max(0, parseFloat($('inp-uav-buffer')?.value) || 0);
    try {
      const res = global.TGISMissionUav.computeUavAreaAndBuffer(state.uavPoints, bufM);
      state.uavResult = res;
      state.uavSignature = getUavParamsSignature();
      syncUavStatsUI();

      // Fit bounds to buffer ring
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < res.bufferCoords.length; i++) {
        const [x, y] = res.bufferCoords[i];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      fitBounds(minX, minY, maxX, maxY, 56);
      setStatus(`UAV area ready (${res.innerAreaSqKm.toFixed(3)} km², buffer ${bufM} m)`, 'ok');

      // Auto offline Tambon lookup if location input is blank
      const locInp = $('inp-uav-location');
      if (locInp && !locInp.value.trim()) {
        autoFillUavTambon(res.centroid[0], res.centroid[1]);
      }

      if (state.airspaceOpen) runAirspaceAnalysis();
      saveDraft();
      return res;
    } catch (err) {
      setStatus(`UAV calculation error: ${err.message}`, 'error');
      return null;
    }
  }

  async function autoFillUavTambon(lon, lat) {
    try {
      setStatus('Looking up Tambon / Amphoe / Province…');
      const hit = await global.TGISMissionUav.reverseGeocodeTambon(lon, lat, './data/tambon_compact.json');
      if (hit && hit.fullName) {
        if ($('inp-uav-location')) $('inp-uav-location').value = hit.fullName;
        saveDraft();
        setStatus(`Location: ${hit.fullName}`, 'ok');
      } else {
        setStatus('Could not match Tambon — enter Location manually.');
      }
    } catch (err) {
      setStatus(`Tambon lookup failed: ${err.message}`, 'error');
    }
  }

  async function refreshUavElevation(force) {
    if (state.uavPoints.length < 3) {
      setStatus('Draw or import a UAV polygon first.', 'error');
      return;
    }
    const minEl = $('lbl-uav-min-elev');
    const maxEl = $('lbl-uav-max-elev');
    if (minEl) minEl.textContent = '…';
    if (maxEl) maxEl.textContent = '…';
    setStatus('Fetching SRTM terrain elevation…');

    const res = await global.TGISMissionUav.computePolygonElevation(state.uavPoints, { force: Boolean(force) });
    if (!res.ok) {
      if (minEl) minEl.textContent = '-';
      if (maxEl) maxEl.textContent = '-';
      setStatus(res.offline ? 'Offline — SRTM elevation requires internet.' : `SRTM error: ${res.error}`, 'error');
      return;
    }
    state.uavMinElev = res.minElevation;
    state.uavMaxElev = res.maxElevation;
    if (minEl) minEl.textContent = String(res.minElevation);
    if (maxEl) maxEl.textContent = String(res.maxElevation);
    setStatus(`SRTM Elevation: ${res.minElevation} – ${res.maxElevation} m MSL (${res.sampleCount} pts)`, 'ok');
  }

  function clearUav() {
    state.uavPoints = [];
    state.uavResult = null;
    state.uavSignature = '';
    state.uavMinElev = null;
    state.uavMaxElev = null;
    if ($('inp-uav-location')) $('inp-uav-location').value = '';
    if ($('lbl-uav-min-elev')) $('lbl-uav-min-elev').textContent = '-';
    if ($('lbl-uav-max-elev')) $('lbl-uav-max-elev').textContent = '-';
    syncUavStatsUI();
    saveDraft();
    scheduleRender();
    setStatus('Cleared UAV polygon.');
  }

  // Extract first polygon outer ring from parsed GeoJSON / KML / SHP / GPKG features
  function extractFirstPolygonRingFromFeatures(features) {
    if (!Array.isArray(features)) return null;
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      const g = f && f.geometry;
      if (!g || !g.coordinates) continue;
      if (g.type === 'Polygon' && Array.isArray(g.coordinates[0]) && g.coordinates[0].length >= 3) {
        return g.coordinates[0];
      }
      if (g.type === 'MultiPolygon' && g.coordinates[0] && g.coordinates[0][0] && g.coordinates[0][0].length >= 3) {
        return g.coordinates[0][0];
      }
    }
    return null;
  }

  async function importUavFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setStatus(`Importing ${files[0].name}…`);

    try {
      let features = [];
      const first = files[0];
      const lower = first.name.toLowerCase();

      if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
        const text = await first.text();
        const gj = JSON.parse(text);
        features = Array.isArray(gj.features) ? gj.features : (gj.geometry ? [gj] : []);
      } else if (lower.endsWith('.kml')) {
        const text = await first.text();
        const parsed = global.TGISIO.parseKmlText(text, first.name);
        features = (parsed && parsed.features) || (Array.isArray(parsed) ? parsed : []);
      } else if (lower.endsWith('.kmz')) {
        const buf = await first.arrayBuffer();
        const parsed = await global.TGISIO.parseKmzBytes(buf, first.name);
        features = (parsed && parsed.features) || (Array.isArray(parsed) ? parsed : []);
      } else if (lower.endsWith('.zip')) {
        const buf = await first.arrayBuffer();
        const layers = await global.TGISIO.parseShapefileZip(buf, first.name);
        for (const l of layers || []) if (l.features) features.push(...l.features);
      } else if (lower.endsWith('.shp')) {
        const shpBuf = await first.arrayBuffer();
        const dbfFile = files.find((f) => f.name.toLowerCase().endsWith('.dbf'));
        const prjFile = files.find((f) => f.name.toLowerCase().endsWith('.prj'));
        const cpgFile = files.find((f) => f.name.toLowerCase().endsWith('.cpg'));
        const parsed = await global.TGISIO.parseSingleShapefile(
          shpBuf,
          dbfFile ? await dbfFile.arrayBuffer() : null,
          prjFile ? await prjFile.text() : '',
          cpgFile ? await cpgFile.text() : '',
          first.name
        );
        features = (parsed && parsed.features) || [];
      } else if (lower.endsWith('.gpkg')) {
        const buf = await first.arrayBuffer();
        const SQL = await global.TGISIO.ensureSqlJs();
        const db = new SQL.Database(new Uint8Array(buf));
        try {
          const tblRes = db.exec("SELECT table_name FROM gpkg_contents WHERE LOWER(data_type) = 'features' LIMIT 5;");
          const tbls = (tblRes.length && tblRes[0].values) ? tblRes[0].values.map((r) => String(r[0])) : [];
          for (const tn of tbls) {
            const q = global.TGISIO.quoteSqlIdent(tn);
            const gcolRes = db.exec(`SELECT column_name FROM gpkg_geometry_columns WHERE table_name = '${tn.replace(/'/g, "''")}' LIMIT 1;`);
            const gCol = (gcolRes.length && gcolRes[0].values.length) ? String(gcolRes[0].values[0][0]) : 'geom';
            const rowsRes = db.exec(`SELECT ${global.TGISIO.quoteSqlIdent(gCol)} FROM ${q} LIMIT 20;`);
            if (rowsRes.length && rowsRes[0].values) {
              for (const row of rowsRes[0].values) {
                const geom = global.TGISGeo.decodeGeoPackageGeometry(row[0]);
                if (geom && (geom.type === 'Polygon' || geom.type === 'MultiPolygon')) {
                  features.push({ type: 'Feature', properties: {}, geometry: geom });
                  break;
                }
              }
            }
            if (features.length) break;
          }
        } finally {
          db.close();
        }
      } else {
        throw new Error(`Unsupported file type: ${first.name}`);
      }

      const ring = extractFirstPolygonRingFromFeatures(features);
      if (!ring) throw new Error('No Polygon feature found in file.');

      const open = ring.map((c) => [+Number(c[0]).toFixed(6), +Number(c[1]).toFixed(6)]);
      if (open.length > 1 && open[0][0] === open[open.length - 1][0] && open[0][1] === open[open.length - 1][1]) {
        open.pop();
      }
      state.uavPoints = open;
      if ($('inp-uav-name')) {
        $('inp-uav-name').value = global.TGISIO.stripExt(first.name) || 'UAV_Mission_01';
      }
      if ($('inp-uav-location')) $('inp-uav-location').value = '';
      await generateUavArea();
    } catch (err) {
      setStatus(`Import failed: ${err.message}`, 'error');
    }
  }

  // --------------------------------------------------------------------------
  // Airspace & Nearby Police Analysis (Works for BOTH Airplane & UAV)
  // --------------------------------------------------------------------------
  async function getActiveTargetRingForAnalysis() {
    if (state.mode === 'airplane') {
      if (state.airResult && Array.isArray(state.airResult.notamRing) && state.airResult.notamRing.length >= 4) {
        return state.airResult.notamRing;
      }
      if (state.selectedSheets.length) {
        const res = await generateAirplaneNotam();
        return res ? res.notamRing : null;
      }
      return null;
    }
    if (state.uavResult && Array.isArray(state.uavResult.bufferCoords)) return state.uavResult.bufferCoords;
    if (state.uavPoints.length >= 3) return state.uavPoints;
    return null;
  }

  async function runAirspaceAnalysis() {
    const body = $('airspace-drawer-body');
    if (!body) return;
    const targetRing = await getActiveTargetRingForAnalysis();

    body.innerHTML = '<div class="mc-alert-banner is-warn">Loading airspace &amp; police datasets…</div>';
    try {
      await global.TGISMissionAirspace.loadAirspaceDatasets({ basePath: './data/' });
      scheduleRender();

      if (!targetRing) {
        state.airspaceResult = null;
        body.innerHTML = `<div class="mc-alert-banner is-warn">Select ${state.mode === 'airplane' ? 'L7018 sheets' : 'a UAV polygon'} to run overlap analysis.</div>`;
        return;
      }

      const res = await global.TGISMissionAirspace.analyzeAirspaceAndPolice(targetRing, {
        maxPolice: 3,
        maxPoliceKm: 25
      });
      state.airspaceResult = res;
      scheduleRender();

      let html = '';
      if (res.isSafe) {
        html += '<div class="mc-alert-banner is-safe">Safe — No restricted airspace overlapped.</div>';
      } else {
        html += `<div class="mc-alert-banner is-danger">${res.zones.length} Restricted Zone${res.zones.length > 1 ? 's' : ''} Overlapped</div>`;
        html += res.zones.map((z, idx) => `
          <div class="mc-zone-card${z.category === 'Aerodrome' ? ' is-aero' : ''}">
            <div style="font-weight:700;color:var(--ui-fg-primary);">${idx + 1}. ${escHtml(z.name)}</div>
            ${z.type ? `<div style="font-size:11px;color:var(--ui-fg-secondary);margin-top:2px;">${escHtml(z.type)}</div>` : ''}
            ${z.altLimit ? `<div style="font-size:11px;color:var(--ui-danger);font-weight:600;margin-top:2px;">${escHtml(z.altLimit)}</div>` : ''}
          </div>
        `).join('');
      }

      html += `<div class="mc-sec-hd" style="margin-top:6px;"><span>Nearby Police Stations (${res.policeStations.length})</span><span>&le; 25 km</span></div>`;
      if (!res.policeStations.length) {
        html += '<div style="font-size:11.5px;color:var(--ui-fg-muted);">No local police stations found within 25 km.</div>';
      } else {
        html += res.policeStations.map((st, idx) => `
          <div class="mc-police-card">
            <div class="mc-police-top">
              <span>${idx + 1}. ${escHtml(st.name)}</span>
              <span style="color:var(--ui-accent);font-family:var(--ui-font-mono);font-size:11px;">${st.distanceKm} km</span>
            </div>
            <div class="mc-police-actions">
              <a href="tel:${escHtml(String(st.phone || '191').replace(/[^0-9]/g, ''))}" class="touch-btn sm" style="min-height:28px;padding:0 10px;font-size:12px;text-decoration:none;">
                <svg class="mc-ico" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" viewBox="0 0 24 24"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
                <span>${escHtml(st.phone || '191')}</span>
              </a>
              <button type="button" class="touch-btn sm ghost" data-focus-police="${idx}" style="min-height:24px;padding:0 8px;font-size:11px;">Focus</button>
            </div>
          </div>
        `).join('');
      }

      body.innerHTML = html;
      body.querySelectorAll('[data-focus-police]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const st = res.policeStations[Number(btn.getAttribute('data-focus-police'))];
          if (!st) return;
          state.view.centerLon = st.lng;
          state.view.centerLat = st.lat;
          state.view.zoom = Math.max(state.view.zoom, 13);
          scheduleRender();
        });
      });
    } catch (err) {
      body.innerHTML = `<div class="mc-alert-banner is-danger">Airspace error: ${escHtml(err.message)}</div>`;
    }
  }

  function hasAnyRightDrawerOpen() {
    return Boolean(state.airspaceOpen || state.losOpen);
  }

  function syncSidebarForRightDrawers(wasAnyOpen) {
    const isAnyOpen = hasAnyRightDrawerOpen();
    const sb = $('mc-sidebar');
    if (isAnyOpen) {
      if (sb && !sb.classList.contains('is-collapsed')) {
        state.sidebarCollapsedByDrawer = true;
      }
      setSidebarCollapsed(true);
    } else if (wasAnyOpen && state.sidebarCollapsedByDrawer) {
      state.sidebarCollapsedByDrawer = false;
      setSidebarCollapsed(false);
    }
  }

  function setAirspaceOpen(open, opts) {
    const internal = Boolean(opts && opts.internal);
    const wasAnyOpen = hasAnyRightDrawerOpen();
    state.airspaceOpen = Boolean(open);
    if (state.airspaceOpen && state.losOpen) {
      setLosOpen(false, { internal: true });
    }
    $('drawer-airspace')?.classList.toggle('hidden', !state.airspaceOpen);
    const btn = $('btn-mc-airspace');
    if (btn) {
      btn.classList.toggle('is-airspace-on', state.airspaceOpen);
      btn.setAttribute('aria-pressed', state.airspaceOpen ? 'true' : 'false');
    }
    if (!internal) {
      syncSidebarForRightDrawers(wasAnyOpen);
    }
    requestAnimationFrame(() => resizeMapCanvas());
    setTimeout(resizeMapCanvas, 50);
    if (state.airspaceOpen) runAirspaceAnalysis();
    else scheduleRender();
  }

  // --------------------------------------------------------------------------
  // UAV LOS Drawer & Interactive Chart Controls
  // --------------------------------------------------------------------------
  function metersToLosDisplay(meters, unit) {
    const m = Math.max(0, Number(meters) || 0);
    if (unit === 'ft') return Math.round(m * M_TO_FT);
    return Math.round(m * 10) / 10;
  }

  function losDisplayToMeters(val, unit) {
    const n = Math.max(0, Number(val) || 0);
    return unit === 'ft' ? n * FT_TO_M : n;
  }

  function setRangeFill(el, value, min, max, labelText) {
    if (!el) return;
    const span = Math.max(1e-6, max - min);
    const frac = Math.max(0, Math.min(1, (value - min) / span));
    const pct = frac * 100;
    const wrap = el.closest ? el.closest('.mc-range-wrap') : null;
    if (wrap) {
      wrap.style.setProperty('--mc-range-pct', `${pct.toFixed(2)}%`);
      wrap.style.setProperty('--mc-range-frac', frac.toFixed(4));
      const bub = wrap.querySelector('.mc-range-bubble');
      if (bub && labelText !== undefined) bub.textContent = labelText;
    } else {
      el.style.setProperty('--mc-range-pct', `${pct.toFixed(2)}%`);
    }
  }

  function formatClearanceDisplay(clearanceM, unit) {
    if (!isFinite(clearanceM)) return '-';
    const val = unit === 'ft'
      ? Math.round(clearanceM * M_TO_FT)
      : Math.round(clearanceM * 10) / 10;
    return `${val >= 0 ? '+' : ''}${val} ${unit}`;
  }

  function syncLosHeightControlsUI(skipInputId) {
    const unit = state.losUnit === 'ft' ? 'ft' : 'm';
    const cfg = LOS_RANGE_CFG[unit];

    const btnM = $('btn-los-unit-m');
    const btnFt = $('btn-los-unit-ft');
    if (btnM) {
      btnM.classList.toggle('active', unit === 'm');
      btnM.setAttribute('aria-checked', unit === 'm' ? 'true' : 'false');
    }
    if (btnFt) {
      btnFt.classList.toggle('active', unit === 'ft');
      btnFt.setAttribute('aria-checked', unit === 'ft' ? 'true' : 'false');
    }

    document.querySelectorAll('#drawer-los .mc-los-unit-lbl').forEach((el) => {
      el.textContent = unit;
    });

    const antDisp = metersToLosDisplay(state.losAntennaM, unit);
    const aglDisp = metersToLosDisplay(state.losAglM, unit);

    const rngAnt = $('rng-los-ant');
    if (rngAnt) {
      rngAnt.min = String(cfg.ant.min);
      rngAnt.max = String(cfg.ant.max);
      rngAnt.step = String(cfg.ant.step);
      const clampedAnt = Math.max(cfg.ant.min, Math.min(cfg.ant.max, antDisp));
      rngAnt.value = String(clampedAnt);
      setRangeFill(rngAnt, clampedAnt, cfg.ant.min, cfg.ant.max, `${antDisp} ${unit}`);
    }
    const inpAnt = $('inp-los-ant');
    if (inpAnt && skipInputId !== 'inp-los-ant') {
      inpAnt.value = String(antDisp);
    }

    const rngAgl = $('rng-los-agl');
    if (rngAgl) {
      rngAgl.min = String(cfg.agl.min);
      rngAgl.max = String(cfg.agl.max);
      rngAgl.step = String(cfg.agl.step);
      const clampedAgl = Math.max(cfg.agl.min, Math.min(cfg.agl.max, aglDisp));
      rngAgl.value = String(clampedAgl);
      setRangeFill(rngAgl, clampedAgl, cfg.agl.min, cfg.agl.max, `${aglDisp} ${unit}`);
    }
    const inpAgl = $('inp-los-agl');
    if (inpAgl && skipInputId !== 'inp-los-agl') {
      inpAgl.value = String(aglDisp);
    }
  }

  function updateLosReadoutsUI() {
    const res = state.losResult;
    if (!res || !res.ok) return;
    if ($('los-kpi-dist')) $('los-kpi-dist').textContent = res.totalDistanceM ? `${(res.totalDistanceM / 1000).toFixed(2)} km` : '-';
    if ($('los-kpi-az')) $('los-kpi-az').textContent = isFinite(res.azimuthDeg) ? `${res.azimuthDeg.toFixed(1)}° ${res.compass || ''}` : '-';
    if ($('los-kpi-clear')) $('los-kpi-clear').textContent = formatClearanceDisplay(res.minClearanceM, state.losUnit);
    const banner = $('los-status-banner');
    if (banner) {
      banner.className = `mc-los-status ${res.isBlocked ? 'is-danger' : 'is-safe'}`;
      banner.textContent = res.isBlocked
        ? `Obstructed (${res.obstructionsCount})`
        : 'Clear LOS';
    }
  }

  function applyLiveLosHeights() {
    if (!state.losResult || !state.losResult.ok) return;
    if (global.TGISMissionUav && typeof global.TGISMissionUav.recomputeUavLosFromProfile === 'function') {
      state.losResult = global.TGISMissionUav.recomputeUavLosFromProfile(
        state.losResult,
        state.losAntennaM,
        state.losAglM
      );
      updateLosReadoutsUI();
      redrawLosChart();
      scheduleRender();
    }
  }

  function setLosUnit(unit) {
    const next = unit === 'ft' ? 'ft' : 'm';
    if (state.losUnit === next) return;
    state.losUnit = next;
    syncLosHeightControlsUI();
    if (state.losResult && state.losResult.ok) {
      updateLosReadoutsUI();
      redrawLosChart();
    }
    saveDraft();
  }

  function syncLosInputsUI() {
    const bEl = $('inp-los-base');
    const tEl = $('inp-los-target');
    if (bEl) bEl.value = state.losBase ? `${state.losBase[1].toFixed(5)}, ${state.losBase[0].toFixed(5)}` : '';
    if (tEl) tEl.value = state.losTarget ? `${state.losTarget[1].toFixed(5)}, ${state.losTarget[0].toFixed(5)}` : '';
    syncLosHeightControlsUI();
  }

  function redrawLosChart() {
    const cvs = $('mc-los-canvas');
    if (!cvs || !state.losResult || !state.losResult.ok) return;
    global.TGISMissionUav.renderLosProfileCanvas(cvs, state.losResult, {
      ...state.losView,
      unit: state.losUnit
    });
  }

  function setSidebarCollapsed(collapsed) {
    const sb = $('mc-sidebar');
    const app = $('mc-app');
    const bd = $('mc-sidebar-backdrop');
    if (!sb) return;
    const isCollapsed = Boolean(collapsed);
    sb.classList.toggle('is-collapsed', isCollapsed);
    if (app) app.classList.toggle('is-sidebar-collapsed', isCollapsed);
    if (bd) bd.classList.toggle('hidden', isCollapsed || window.innerWidth > 980);
    requestAnimationFrame(() => {
      resizeMapCanvas();
      redrawLosChart();
    });
  }

  function setLosOpen(open, opts) {
    const internal = Boolean(opts && opts.internal);
    const wasAnyOpen = hasAnyRightDrawerOpen();
    state.losOpen = Boolean(open);
    if (state.losOpen) {
      if (state.airspaceOpen) setAirspaceOpen(false, { internal: true });
      if (state.uavPoints.length >= 3 && state.uavMinElev === null) {
        refreshUavElevation(false);
      }
    } else {
      state.losPickMode = 'none';
      mapCanvas?.classList.remove('is-picking');
    }
    $('drawer-los')?.classList.toggle('hidden', !state.losOpen);
    if (!internal) {
      syncSidebarForRightDrawers(wasAnyOpen);
    }
    requestAnimationFrame(() => {
      resizeMapCanvas();
      redrawLosChart();
    });
    setTimeout(() => {
      resizeMapCanvas();
      redrawLosChart();
    }, 60);
  }

  async function runLosAnalysis() {
    if (!state.losBase || !state.losTarget) {
      setStatus('Set both Base (B) and Target (T) points on map first.', 'error');
      return;
    }
    const antH = Math.max(0, Number(state.losAntennaM) || 0);
    const drAlt = Math.max(0, Number(state.losAglM) || 0);
    const banner = $('los-status-banner');
    if (banner) {
      banner.className = 'mc-los-status is-warn';
      banner.textContent = 'Analyzing…';
    }

    const res = await global.TGISMissionUav.analyzeUavLos(state.losBase, state.losTarget, {
      antennaHeight: antH,
      droneAltAgl: drAlt
    });

    if ($('los-kpi-dist')) $('los-kpi-dist').textContent = res.totalDistanceM ? `${(res.totalDistanceM / 1000).toFixed(2)} km` : '-';
    if ($('los-kpi-az')) $('los-kpi-az').textContent = isFinite(res.azimuthDeg) ? `${res.azimuthDeg.toFixed(1)}° ${res.compass || ''}` : '-';

    if (!res.ok) {
      state.losResult = null;
      if ($('los-kpi-clear')) $('los-kpi-clear').textContent = '-';
      if (banner) {
        banner.className = 'mc-los-status is-danger';
        banner.textContent = res.offline ? 'Offline' : (res.error || 'LOS failed');
      }
      scheduleRender();
      return;
    }

    state.losResult = res;
    state.losView = { xMin: null, xMax: null };
    updateLosReadoutsUI();
    redrawLosChart();
    requestAnimationFrame(() => redrawLosChart());
    scheduleRender();
  }

  function zoomLosChart(factor) {
    if (!state.losResult || !state.losResult.ok) return;
    const totalKm = Math.max(0.05, state.losResult.totalDistanceM / 1000);
    const curMin = state.losView.xMin !== null ? state.losView.xMin : 0;
    const curMax = state.losView.xMax !== null ? state.losView.xMax : totalKm;
    const center = (curMin + curMax) * 0.5;
    const nextRange = Math.max(0.05, Math.min(totalKm, (curMax - curMin) * factor));
    state.losView.xMin = Math.max(0, center - nextRange * 0.5);
    state.losView.xMax = Math.min(totalKm, state.losView.xMin + nextRange);
    redrawLosChart();
  }

  function panLosChart(dir) {
    if (!state.losResult || !state.losResult.ok) return;
    const totalKm = Math.max(0.05, state.losResult.totalDistanceM / 1000);
    const curMin = state.losView.xMin !== null ? state.losView.xMin : 0;
    const curMax = state.losView.xMax !== null ? state.losView.xMax : totalKm;
    const range = curMax - curMin;
    const shift = range * 0.25 * dir;
    let nMin = Math.max(0, Math.min(totalKm - range, curMin + shift));
    state.losView.xMin = nMin;
    state.losView.xMax = Math.min(totalKm, nMin + range);
    redrawLosChart();
  }

  // --------------------------------------------------------------------------
  // Saved Missions Archive & Crew/Drone Presets (Local + Cloud Hub Sync)
  // --------------------------------------------------------------------------
  function loadLocalMissions() {
    try {
      const arr = JSON.parse(localStorage.getItem(LS_MISSIONS) || '[]');
      state.missions = Array.isArray(arr) ? arr : [];
    } catch (_) {
      state.missions = [];
    }
  }

  function saveLocalMissions() {
    try { localStorage.setItem(LS_MISSIONS, JSON.stringify(state.missions)); } catch (_) {}
  }

  function saveCurrentMissionToArchive() {
    if (state.mode === 'airplane') {
      if (!state.selectedSheets.length) {
        setStatus('Select L7018 sheets before saving mission.', 'error');
        return;
      }
      const { baseName, safeName } = syncAirplaneResultName();
      const rec = {
        id: 'mc_' + Date.now().toString(36),
        type: 'airplane',
        name: safeName,
        baseName,
        location: ($('inp-air-location')?.value || '').trim(),
        sheets: state.selectedSheets.slice(),
        nsNm: parseFloat($('inp-air-ns')?.value) || 5.0,
        weNm: parseFloat($('inp-air-we')?.value) || 3.0,
        updatedAt: new Date().toISOString()
      };
      state.missions = [rec].concat(state.missions.filter((m) => !(m.type === 'airplane' && m.name === safeName)));
      saveLocalMissions();
      saveDraft();
      setStatus(`Saved Airplane mission "${safeName}"`, 'ok');
    } else {
      if (state.uavPoints.length < 3) {
        setStatus('Draw or import a UAV polygon before saving.', 'error');
        return;
      }
      const name = ($('inp-uav-name')?.value || 'UAV_Mission_01').trim();
      const rec = {
        id: 'mc_' + Date.now().toString(36),
        type: 'uav',
        name,
        location: ($('inp-uav-location')?.value || '').trim(),
        bufferMeters: parseFloat($('inp-uav-buffer')?.value) || 200,
        uavPoints: state.uavPoints.map((p) => [p[0], p[1]]),
        losBase: state.losBase,
        losTarget: state.losTarget,
        savedBasePoint: state.savedBasePoint,
        updatedAt: new Date().toISOString()
      };
      state.missions = [rec].concat(state.missions.filter((m) => !(m.type === 'uav' && m.name === name)));
      saveLocalMissions();
      setStatus(`Saved UAV mission "${name}"`, 'ok');
    }
  }

  function renderMissionsModal() {
    const listEl = $('missions-list');
    if (!listEl) return;
    if (!state.missions.length) {
      listEl.innerHTML = '<div style="text-align:center;padding:24px;color:var(--ui-fg-muted);font-size:12.5px;">No saved missions yet.</div>';
      return;
    }
    listEl.innerHTML = state.missions.map((m) => {
      const isAir = m.type === 'airplane';
      const meta = isAir
        ? `${(m.sheets || []).join(', ')}`
        : `${(m.uavPoints || []).length} pts · ${m.bufferMeters || 200} m buffer`;
      const dateStr = m.updatedAt ? new Date(m.updatedAt).toLocaleDateString() : '';
      return `
        <div class="mc-list-item">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="mc-pill-tag ${isAir ? 'is-air' : 'is-uav'}">${isAir ? 'Airplane' : 'UAV'}</span>
              <span style="font-weight:700;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(m.name)}</span>
            </div>
            <div style="font-size:11px;color:var(--ui-fg-muted);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              ${m.location ? escHtml(m.location) + ' · ' : ''}${escHtml(meta)}${dateStr ? ' · ' + escHtml(dateStr) : ''}
            </div>
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button type="button" class="touch-btn sm active" data-load-mission="${escHtml(m.id)}">Load</button>
            <button type="button" class="touch-btn sm danger icon-btn" data-del-mission="${escHtml(m.id)}" title="Delete" aria-label="Delete Mission">
              <svg class="mc-ico" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
            </button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-load-mission]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const m = state.missions.find((x) => x.id === btn.getAttribute('data-load-mission'));
        if (!m) return;
        $('missions-modal').classList.add('hidden');
        if (m.type === 'airplane') {
          setMode('airplane');
          const loadedSheets = Array.isArray(m.sheets) ? m.sheets.slice() : [];
          let restoredBase = m.baseName || m.name || 'NOTAM_A01';
          if (!m.baseName && loadedSheets.length && global.TGISNotam) {
            const normCodes = Array.from(new Set(loadedSheets.map((s) => global.TGISNotam.normalizeSheetCode(s)).filter(Boolean)))
              .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
            const suf = '_' + normCodes.join('_');
            if (restoredBase.toLowerCase().endsWith(suf.toLowerCase()) && restoredBase.length > suf.length) {
              restoredBase = restoredBase.slice(0, -suf.length);
            }
          }
          if ($('inp-air-name')) $('inp-air-name').value = restoredBase;
          if ($('inp-air-location')) $('inp-air-location').value = m.location || '';
          if ($('inp-air-ns')) $('inp-air-ns').value = String(m.nsNm ?? 5.0);
          if ($('inp-air-we')) $('inp-air-we').value = String(m.weNm ?? 3.0);
          state.selectedSheets = loadedSheets;
          renderSheetChips();
          await generateAirplaneNotam();
        } else {
          setMode('uav');
          if ($('inp-uav-name')) $('inp-uav-name').value = m.name || 'UAV_Mission_01';
          if ($('inp-uav-location')) $('inp-uav-location').value = m.location || '';
          if ($('inp-uav-buffer')) $('inp-uav-buffer').value = String(m.bufferMeters ?? 200);
          state.uavPoints = Array.isArray(m.uavPoints) ? m.uavPoints.map((p) => [p[0], p[1]]) : [];
          state.losBase = m.losBase || null;
          state.losTarget = m.losTarget || null;
          state.savedBasePoint = m.savedBasePoint || null;
          if (m.savedBasePoint && isFinite(Number(m.savedBasePoint.antennaHeight)) && Number(m.savedBasePoint.antennaHeight) >= 0) {
            state.losAntennaM = Number(m.savedBasePoint.antennaHeight);
          }
          syncLosInputsUI();
          await generateUavArea();
        }
      });
    });

    listEl.querySelectorAll('[data-del-mission]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-del-mission');
        state.missions = state.missions.filter((x) => x.id !== id);
        saveLocalMissions();
        renderMissionsModal();
      });
    });
  }

  async function loadPresets() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LS_PRESETS) || 'null'); } catch (_) {}
    if (saved && Array.isArray(saved.crewList) && saved.crewList.length) {
      state.crewList = saved.crewList;
    } else {
      try {
        const res = await fetch('./data/personnel.json');
        if (res.ok) state.crewList = await res.json();
      } catch (_) {
        state.crewList = [];
      }
    }
    state.droneList = (saved && Array.isArray(saved.droneList) && saved.droneList.length)
      ? saved.droneList
      : DEFAULT_DRONES.slice();
  }

  function savePresetsLocal() {
    try {
      localStorage.setItem(LS_PRESETS, JSON.stringify({
        crewList: state.crewList,
        droneList: state.droneList,
        updatedAt: new Date().toISOString()
      }));
    } catch (_) {}
  }

  function renderPresetsLists() {
    const crewEl = $('crew-list');
    if (crewEl) {
      crewEl.innerHTML = state.crewList.length
        ? state.crewList.map((p, idx) => `
            <div class="mc-list-item">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:12px;">${p.code ? `[${escHtml(p.code)}] ` : ''}${escHtml(p.name)}</div>
                <div style="font-size:11px;color:var(--ui-fg-muted);">${escHtml(p.position || '')}${p.num ? ' · ' + escHtml(p.num) : ''}</div>
              </div>
              <div style="display:flex;gap:4px;">
                <button type="button" class="touch-btn sm" data-edit-crew="${idx}">Edit</button>
                <button type="button" class="touch-btn sm danger icon-btn" data-del-crew="${idx}" aria-label="Delete Officer"><svg class="mc-ico" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>
              </div>
            </div>
          `).join('')
        : '<div style="text-align:center;padding:12px;color:var(--ui-fg-muted);font-size:12px;">No crew officers yet.</div>';

      crewEl.querySelectorAll('[data-edit-crew]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-edit-crew'));
          const p = state.crewList[i];
          if (!p) return;
          state.editingCrewIdx = i;
          $('inp-crew-code').value = p.code || '';
          $('inp-crew-phone').value = p.num || '';
          $('inp-crew-name').value = p.name || '';
          $('inp-crew-name2').value = p.name2 || '';
          $('inp-crew-pos').value = p.position || '';
          $('inp-crew-email').value = p.email || '';
        });
      });
      crewEl.querySelectorAll('[data-del-crew]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.crewList.splice(Number(btn.getAttribute('data-del-crew')), 1);
          savePresetsLocal();
          renderPresetsLists();
        });
      });
    }

    const droneEl = $('drone-list');
    if (droneEl) {
      droneEl.innerHTML = state.droneList.length
        ? state.droneList.map((d, idx) => `
            <div class="mc-list-item">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:12px;">${escHtml(d.label || `${d.brand} ${d.model}`)}</div>
                <div style="font-size:11px;color:var(--ui-fg-muted);">${escHtml(d.reg || 'No CAAT Reg')} · S/N: ${escHtml(d.sn || '-')} · ${escHtml(d.weight || '')}</div>
              </div>
              <div style="display:flex;gap:4px;">
                <button type="button" class="touch-btn sm" data-edit-drone="${idx}">Edit</button>
                <button type="button" class="touch-btn sm danger icon-btn" data-del-drone="${idx}" aria-label="Delete Drone"><svg class="mc-ico" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>
              </div>
            </div>
          `).join('')
        : '<div style="text-align:center;padding:12px;color:var(--ui-fg-muted);font-size:12px;">No drone presets yet.</div>';

      droneEl.querySelectorAll('[data-edit-drone]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-edit-drone'));
          const d = state.droneList[i];
          if (!d) return;
          state.editingDroneIdx = i;
          $('inp-drone-label').value = d.label || '';
          $('inp-drone-reg').value = d.reg || '';
          $('inp-drone-brand').value = d.brand || '';
          $('inp-drone-model').value = d.model || '';
          $('inp-drone-sn').value = d.sn || '';
          $('inp-drone-weight').value = d.weight || '';
          $('inp-drone-alt').value = d.maxAlt || '';
        });
      });
      droneEl.querySelectorAll('[data-del-drone]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.droneList.splice(Number(btn.getAttribute('data-del-drone')), 1);
          savePresetsLocal();
          renderPresetsLists();
        });
      });
    }
  }

  // Cloud Hub sync helper for Missions & Presets JSON files
  async function syncJsonWithDrive(action, fileName, payloadObj, statusEl) {
    if (!global.TGISCloud) {
      if (statusEl) statusEl.textContent = 'Cloud Hub unavailable.';
      return null;
    }
    const prof = global.TGISCloud.getActiveProfile();
    if (!prof || !prof.url) {
      if (statusEl) statusEl.textContent = 'No Google Drive profile configured — set up Cloud Hub in GeoWorkspace first.';
      return null;
    }
    const folderId = prof.projectsFolderId || prof.rootFolderId || '';
    try {
      if (action === 'push') {
        if (statusEl) statusEl.textContent = `Syncing ${fileName} to Drive…`;
        // Find existing fileId to overwrite cleanly
        const listRes = await global.TGISCloud.listFolder(prof, { folderId, kind: 'project', force: true });
        const existing = (listRes.files || []).find((f) => f.name === fileName);
        await global.TGISCloud.saveTextFile(prof, {
          fileId: existing ? existing.id : '',
          folderId,
          kind: 'project',
          name: fileName,
          mimeType: 'application/json',
          content: JSON.stringify(payloadObj, null, 2)
        });
        if (statusEl) statusEl.textContent = `Synced ${fileName} to Google Drive.`;
        return true;
      } else {
        if (statusEl) statusEl.textContent = `Checking ${fileName} on Drive…`;
        const listRes = await global.TGISCloud.listFolder(prof, { folderId, kind: 'project', force: true });
        const existing = (listRes.files || []).find((f) => f.name === fileName);
        if (!existing) {
          if (statusEl) statusEl.textContent = `${fileName} not found on Drive yet.`;
          return null;
        }
        const dl = await global.TGISCloud.readFile(prof, existing.id);
        const content = (dl && dl.file && dl.file.content) || dl.content || '';
        const parsed = JSON.parse(content);
        if (statusEl) statusEl.textContent = `Pulled latest ${fileName} from Drive.`;
        return parsed;
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `Drive error: ${err.message}`;
      return null;
    }
  }

  // --------------------------------------------------------------------------
  // Cloud Hub Polygon Browser Modal (for UAV Import from Drive)
  // --------------------------------------------------------------------------
  async function loadMcCloudFolder(folderId, force) {
    const listEl = $('mc-cloud-list');
    const statusEl = $('mc-cloud-status');
    const bcEl = $('mc-cloud-breadcrumb');
    const prof = global.TGISCloud && global.TGISCloud.getActiveProfile();
    if (!prof || !prof.url) {
      if (listEl) listEl.innerHTML = '<div style="padding:16px;text-align:center;color:var(--ui-fg-muted);font-size:12px;">No Cloud Hub profile connected. Configure Google Drive in GeoWorkspace first.</div>';
      return;
    }
    if (statusEl) statusEl.textContent = 'Loading Drive folder…';
    try {
      const res = await global.TGISCloud.listFolder(prof, { folderId: folderId || prof.layersFolderId || prof.rootFolderId || '', kind: 'layer', force: Boolean(force) });
      const folders = res.folders || [];
      const files = (res.files || []).filter((f) => /\.(geojson|json|kml|kmz|zip|gpkg)$/i.test(f.name || ''));

      if (bcEl) {
        bcEl.innerHTML = state.cloudStack.map((item, idx) =>
          `<button type="button" class="touch-btn sm ghost" data-bc="${idx}" style="min-height:22px;padding:0 6px;font-size:11px;">${escHtml(item.name)}</button>`
        ).join(' / ');
        bcEl.querySelectorAll('[data-bc]').forEach((b) => {
          b.addEventListener('click', () => {
            const idx = Number(b.getAttribute('data-bc'));
            state.cloudStack = state.cloudStack.slice(0, idx + 1);
            loadMcCloudFolder(state.cloudStack[idx].id, false);
          });
        });
      }

      const rows = [];
      for (const fl of folders) {
        rows.push(`
          <div class="mc-list-item">
            <span style="font-weight:650;font-size:13px;display:flex;align-items:center;gap:6px;">
              <svg class="mc-ico" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--ui-accent);" aria-hidden="true" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
              ${escHtml(fl.name)}
            </span>
            <button type="button" class="touch-btn sm" data-open-folder="${escHtml(fl.id)}" data-folder-name="${escHtml(fl.name)}">Open</button>
          </div>
        `);
      }
      for (const fi of files) {
        rows.push(`
          <div class="mc-list-item">
            <span style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(fi.name)}</span>
            <button type="button" class="touch-btn sm active" data-import-drive="${escHtml(fi.id)}" data-drive-name="${escHtml(fi.name)}">Import</button>
          </div>
        `);
      }
      listEl.innerHTML = rows.length
        ? rows.join('')
        : '<div style="padding:16px;text-align:center;color:var(--ui-fg-muted);font-size:12px;">No GIS polygon files in this folder.</div>';

      listEl.querySelectorAll('[data-open-folder]').forEach((b) => {
        b.addEventListener('click', () => {
          const id = b.getAttribute('data-open-folder');
          const name = b.getAttribute('data-folder-name');
          state.cloudStack.push({ id, name });
          loadMcCloudFolder(id, false);
        });
      });
      listEl.querySelectorAll('[data-import-drive]').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = b.getAttribute('data-import-drive');
          const name = b.getAttribute('data-drive-name') || 'layer.geojson';
          if (statusEl) statusEl.textContent = `Downloading ${name}…`;
          try {
            const dl = await global.TGISCloud.readFile(prof, id);
            const fileObj = dl && dl.file ? dl.file : dl;
            let blob;
            if (fileObj && fileObj.isBase64 && fileObj.content) {
              const bytes = global.TGISCloud.decodeBase64ToUint8Array(fileObj.content);
              blob = new File([bytes], name);
            } else {
              blob = new File([String((fileObj && fileObj.content) || '')], name);
            }
            $('mc-cloud-modal').classList.add('hidden');
            await importUavFiles([blob]);
          } catch (err) {
            if (statusEl) statusEl.textContent = `Download failed: ${err.message}`;
          }
        });
      });
      if (statusEl) statusEl.textContent = `${folders.length} folder(s), ${files.length} file(s)`;
    } catch (err) {
      if (statusEl) statusEl.textContent = `Drive error: ${err.message}`;
    }
  }

  // --------------------------------------------------------------------------
  // Document Details Modal (Feeds Phase 3 Canvas 2D PDF Compositor)
  // --------------------------------------------------------------------------
  let doc24hTimeInit = false;

  function initDoc24hTimePickers() {
    if (doc24hTimeInit) return;
    const sH = $('sel-doc-start-hh'), sM = $('sel-doc-start-mm'), sOut = $('inp-doc-start-time');
    const eH = $('sel-doc-end-hh'), eM = $('sel-doc-end-mm'), eOut = $('inp-doc-end-time');
    if (!sH || !sM || !eH || !eM) return;
    doc24hTimeInit = true;

    const hourOpts = Array.from({ length: 24 }, (_, h) => {
      const v = String(h).padStart(2, '0');
      return `<option value="${v}">${v}</option>`;
    }).join('');
    const minVals = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55', '59'];
    const minOpts = minVals.map((v) => `<option value="${v}">${v}</option>`).join('');

    sH.innerHTML = hourOpts;
    eH.innerHTML = hourOpts;
    sM.innerHTML = minOpts;
    eM.innerHTML = minOpts;

    const applyPair = (hhEl, mmEl, hiddenEl, fallback) => {
      const cur = (hiddenEl?.value || fallback || '08:00').split(':');
      const hh = String(cur[0] || '08').padStart(2, '0');
      const mm = minVals.includes(cur[1]) ? cur[1] : '00';
      hhEl.value = hh;
      mmEl.value = mm;
      const sync = () => {
        if (hiddenEl) hiddenEl.value = `${hhEl.value}:${mmEl.value}`;
      };
      hhEl.addEventListener('change', sync);
      mmEl.addEventListener('change', sync);
      sync();
    };
    applyPair(sH, sM, sOut, '08:00');
    applyPair(eH, eM, eOut, '17:00');
  }

  async function openDocumentModal(kind) {
    initDoc24hTimePickers();
    if (kind === 'airplane-notam') {
      if (!(await ensureFreshAirplaneResult())) return;
    } else {
      if (state.uavPoints.length < 3) {
        setStatus('Generate a UAV mission area first.', 'error');
        return;
      }
      if (!(await ensureFreshUavResult())) return;
    }

    state.activeDocKind = kind;
    const titles = {
      'airplane-notam': 'Airplane NOTAM Request Form',
      'uav-notam': 'UAV NOTAM Request Form',
      'vtr1': 'VTR1 Permission Form (Bangkok)',
      'official': 'Official Agency / Police Letter'
    };
    if ($('doc-modal-title')) $('doc-modal-title').textContent = titles[kind] || 'Document Details';

    const todayIso = new Date().toISOString().slice(0, 10);
    if ($('inp-doc-start-date') && !$('inp-doc-start-date').value) $('inp-doc-start-date').value = todayIso;
    if ($('inp-doc-end-date') && !$('inp-doc-end-date').value) $('inp-doc-end-date').value = todayIso;

    // Populate crew dropdowns
    const crewOpts = '<option value="">— Select Officer —</option>' + state.crewList.map((p, idx) => {
      const lbl = `${p.name}${p.num ? ' (' + p.num + ')' : ''}`;
      return `<option value="${idx}">${escHtml(lbl)}</option>`;
    }).join('');
    if ($('sel-doc-coord')) $('sel-doc-coord').innerHTML = crewOpts;
    if ($('sel-doc-emerg')) $('sel-doc-emerg').innerHTML = crewOpts;
    if (state.crewList.length) {
      if ($('sel-doc-coord')) $('sel-doc-coord').value = '0';
      if ($('sel-doc-emerg')) $('sel-doc-emerg').value = '0';
    }

    // Populate drone presets for VTR1
    const droneSel = $('sel-doc-drone');
    if (droneSel) {
      droneSel.innerHTML = state.droneList.map((d, idx) =>
        `<option value="${idx}">${escHtml(d.label || `${d.brand} ${d.model}`)}</option>`
      ).join('');
      applySelectedDroneToDocForm();
    }

    // Location & Nearest Police auto-fill
    const locVal = kind === 'airplane-notam'
      ? ($('inp-air-location')?.value || '')
      : ($('inp-uav-location')?.value || '');
    if ($('inp-doc-location')) $('inp-doc-location').value = locVal;

    // For Official Letter, auto-query nearest local police station offline if airspace wasn't opened yet
    if (kind === 'official' && (!state.airspaceResult || !state.airspaceResult.policeStations?.length)) {
      try {
        const ring = await getActiveTargetRingForAnalysis();
        if (ring && global.TGISMissionAirspace) {
          await global.TGISMissionAirspace.loadAirspaceDatasets({ basePath: './data/' });
          state.airspaceResult = await global.TGISMissionAirspace.analyzeAirspaceAndPolice(ring, {
            maxPolice: 3,
            maxPoliceKm: 25
          });
        }
      } catch (_) {}
    }

    const nearestPol = state.airspaceResult && state.airspaceResult.policeStations && state.airspaceResult.policeStations[0];
    if (kind === 'official' && $('inp-doc-recipient') && nearestPol) {
      const curRecip = ($('inp-doc-recipient').value || '').trim();
      if (!curRecip || curRecip.startsWith('ผู้กำกับการ')) {
        $('inp-doc-recipient').value = `ผู้กำกับการ${nearestPol.name}`;
      }
    }

    $('doc-end-row')?.classList.toggle('hidden', kind === 'vtr1');
    $('doc-emerg-row')?.classList.toggle('hidden', kind === 'vtr1');
    $('doc-vtr1-fields')?.classList.toggle('hidden', kind !== 'vtr1');
    $('doc-official-fields')?.classList.toggle('hidden', kind !== 'official');
    if ($('doc-modal-status')) $('doc-modal-status').textContent = '';

    $('doc-modal')?.classList.remove('hidden');
  }

  function applySelectedDroneToDocForm() {
    const idx = Number($('sel-doc-drone')?.value);
    const d = state.droneList[idx];
    if (!d) return;
    if ($('inp-doc-vtr1-reg')) $('inp-doc-vtr1-reg').value = d.reg || '';
    if ($('inp-doc-vtr1-brand')) $('inp-doc-vtr1-brand').value = d.brand || 'DJI';
    if ($('inp-doc-vtr1-model')) $('inp-doc-vtr1-model').value = d.model || '';
    if ($('inp-doc-vtr1-sn')) $('inp-doc-vtr1-sn').value = d.sn || '';
    if ($('inp-doc-vtr1-weight')) $('inp-doc-vtr1-weight').value = d.weight || '1.5 กก.';
    if ($('inp-doc-vtr1-alt')) $('inp-doc-vtr1-alt').value = d.maxAlt || '90 เมตร AGL';
  }

  function buildCurrentDocumentPayload() {
    const coordIdx = Number($('sel-doc-coord')?.value);
    const emergIdx = Number($('sel-doc-emerg')?.value);
    return {
      kind: state.activeDocKind,
      startDate: $('inp-doc-start-date')?.value || '',
      startTime: $('inp-doc-start-time')?.value || '08:00',
      endDate: $('inp-doc-end-date')?.value || '',
      endTime: $('inp-doc-end-time')?.value || '17:00',
      coordinator: state.crewList[coordIdx] || null,
      emergency: state.crewList[emergIdx] || null,
      location: ($('inp-doc-location')?.value || '').trim(),
      vtr1: {
        reg: $('inp-doc-vtr1-reg')?.value || '',
        brand: $('inp-doc-vtr1-brand')?.value || 'DJI',
        model: $('inp-doc-vtr1-model')?.value || '',
        sn: $('inp-doc-vtr1-sn')?.value || '',
        weight: $('inp-doc-vtr1-weight')?.value || '',
        maxAlt: $('inp-doc-vtr1-alt')?.value || ''
      },
      official: {
        recipient: $('inp-doc-recipient')?.value || '',
        purpose: $('inp-doc-purpose')?.value || ''
      },
      airResult: state.airResult,
      selectedSheets: state.selectedSheets.slice(),
      uavResult: state.uavResult,
      airspaceResult: state.airspaceResult,
      projectName: state.mode === 'airplane'
        ? getAirplaneFullName()
        : ($('inp-uav-name')?.value || 'UAV_Mission_01')
    };
  }

  // --------------------------------------------------------------------------
  // Export ZIP & Add to Map Handoff
  // --------------------------------------------------------------------------
  async function handleExportZip() {
    if (state.mode === 'airplane') {
      const res = await ensureFreshAirplaneResult();
      if (!res) return;
      const feats = state.selectedSheets
        .map((c) => state.l7018ByCode.get(c))
        .filter(Boolean)
        .map((item) => item.feature);
      try {
        setStatus('Building Airplane NOTAM ZIP…');
        const pkg = await global.TGISNotam.buildNotamZipPackage(res.safeName, feats, res);
        await saveBlobFile(pkg.zipFilename, pkg.zipBytes, 'application/zip');
        setStatus(`Exported ${pkg.zipFilename}`, 'ok');
      } catch (err) {
        setStatus(`Export failed: ${err.message}`, 'error');
      }
      return;
    }

    const uavRes = await ensureFreshUavResult();
    if (!uavRes) return;
    try {
      setStatus('Building UAV Mission ZIP…');
      const pkg = global.TGISMissionUav.buildUavZipPackage({
        projectName: $('inp-uav-name')?.value || 'UAV_Mission_01',
        locationName: $('inp-uav-location')?.value || '-',
        uavResult: uavRes,
        basePoint: state.savedBasePoint,
        minElevation: state.uavMinElev,
        maxElevation: state.uavMaxElev
      });
      await saveBlobFile(pkg.zipFilename, pkg.zipBytes, 'application/zip');
      setStatus(`Exported ${pkg.zipFilename}`, 'ok');
    } catch (err) {
      setStatus(`UAV Export failed: ${err.message}`, 'error');
    }
  }

  async function handleAddToMap() {
    const layers = [];
    let groupName = '';
    let codeStr = '';

    if (state.mode === 'airplane') {
      const res = await ensureFreshAirplaneResult();
      if (!res) return;
      const locStr = ($('inp-air-location')?.value || '').trim();
      groupName = 'Airplane NOTAM';
      codeStr = res.safeName;

      const origFeats = state.selectedSheets
        .map((c) => state.l7018ByCode.get(c))
        .filter(Boolean)
        .map((it) => it.feature);
      const blkFeat = await global.TGISNotam.buildDissolvedBlockFeature(origFeats, res);
      blkFeat.properties = {
        ...blkFeat.properties,
        Block_Code: res.blockCode || getAirplaneBaseName(),
        Block_Name: res.safeName,
        Location: locStr,
        Sheets: res.sheetsText || '',
        Sheet_Count: (res.sheets && res.sheets.length) || origFeats.length,
        Offset_NS_NM: res.offsetNsNm,
        Offset_EW_NM: res.offsetEwNm,
        ...res.dmsResults
      };

      const notamPolySchema = {
        Block_Code: { type: 'text' },
        Block_Name: { type: 'text' },
        Location: { type: 'text' },
        Sheets: { type: 'text' },
        Sheet_Count: { type: 'integer' },
        Offset_NS_NM: { type: 'float' },
        Offset_EW_NM: { type: 'float' },
        NW_Lat: { type: 'text' }, NW_Lon: { type: 'text' },
        NE_Lat: { type: 'text' }, NE_Lon: { type: 'text' },
        SE_Lat: { type: 'text' }, SE_Lon: { type: 'text' },
        SW_Lat: { type: 'text' }, SW_Lon: { type: 'text' }
      };

      layers.push({
        bridgeKey: 'mc_air_blocks',
        matchLayerName: true,
        mergeMode: 'upsert',
        upsertKeyField: 'Block_Name',
        name: 'NOTAM_Blocks',
        geometryType: 'polygon',
        fieldSchema: notamPolySchema,
        labelField: 'Block_Name',
        labelConfig: { enabled: true, field: 'Block_Name', fontSize: 12, color: '#92400e' },
        style: {
          mode: 'single',
          fillColor: '#eab308',
          fillOpacity: 0.28,
          strokeColor: '#ca8a04',
          strokeWidth: 2.5
        },
        features: [blkFeat]
      });

      if (res.bufferFeature) {
        const bufFeat = {
          type: 'Feature',
          properties: {
            ...(res.bufferFeature.properties || {}),
            NOTAM_Name: res.safeName,
            Block_Code: res.blockCode || getAirplaneBaseName(),
            Location: locStr,
            Sheets: res.sheetsText || '',
            Sheet_Count: (res.sheets && res.sheets.length) || origFeats.length,
            Offset_NS_NM: res.offsetNsNm,
            Offset_EW_NM: res.offsetEwNm,
            ...res.dmsResults
          },
          geometry: res.bufferFeature.geometry
        };
        const notamBufSchema = {
          NOTAM_Name: { type: 'text' },
          Block_Code: { type: 'text' },
          Location: { type: 'text' },
          Sheets: { type: 'text' },
          Sheet_Count: { type: 'integer' },
          Offset_NS_NM: { type: 'float' },
          Offset_EW_NM: { type: 'float' },
          NW_Lat: { type: 'text' }, NW_Lon: { type: 'text' },
          NE_Lat: { type: 'text' }, NE_Lon: { type: 'text' },
          SE_Lat: { type: 'text' }, SE_Lon: { type: 'text' },
          SW_Lat: { type: 'text' }, SW_Lon: { type: 'text' }
        };
        layers.push({
          bridgeKey: 'mc_air_notam_buffers',
          matchLayerName: true,
          mergeMode: 'upsert',
          upsertKeyField: 'NOTAM_Name',
          name: 'NOTAM_Buffers',
          geometryType: 'polygon',
          fieldSchema: notamBufSchema,
          labelField: 'NOTAM_Name',
          labelConfig: { enabled: true, field: 'NOTAM_Name', fontSize: 11, color: '#991b1b' },
          style: {
            mode: 'single',
            fillColor: '#ef4444',
            fillOpacity: 0.12,
            strokeColor: '#dc2626',
            strokeWidth: 2.2
          },
          features: [bufFeat]
        });
      }

      const cornerFeats = (res.corners || []).map((c, idx) => ({
        type: 'Feature',
        properties: {
          uid: `notam_pt_${Date.now().toString(36)}_${idx}`,
          deleted: false,
          NOTAM_Name: res.safeName,
          Block_Code: res.blockCode || getAirplaneBaseName(),
          Corner_Key: c.key,
          Corner_Name: c.cornerName,
          Label: `${res.blockCode || res.safeName} ${c.key}`,
          Lat_DMS: c.latDms,
          Lon_DMS: c.lonDms,
          Lat_Compact: global.TGISNotam.ddToCompactDms(c.latDd, true),
          Lon_Compact: global.TGISNotam.ddToCompactDms(c.lonDd, false),
          Lat_DD: c.latDd,
          Lon_DD: c.lonDd,
          Location: locStr
        },
        geometry: {
          type: 'MultiPoint',
          coordinates: [c.coord]
        }
      }));
      layers.push({
        bridgeKey: 'mc_air_notam_corners',
        matchLayerName: true,
        mergeMode: 'upsert',
        upsertKeyField: 'NOTAM_Name',
        name: 'NOTAM_Corners',
        geometryType: 'point',
        fieldSchema: {
          NOTAM_Name: { type: 'text' },
          Block_Code: { type: 'text' },
          Corner_Key: { type: 'text' },
          Corner_Name: { type: 'text' },
          Label: { type: 'text' },
          Lat_DMS: { type: 'text' },
          Lon_DMS: { type: 'text' },
          Lat_Compact: { type: 'text' },
          Lon_Compact: { type: 'text' },
          Lat_DD: { type: 'float' },
          Lon_DD: { type: 'float' },
          Location: { type: 'text' }
        },
        labelField: 'Label',
        labelConfig: { enabled: true, field: 'Label', fontSize: 11, color: '#991b1b' },
        style: {
          mode: 'single',
          fillColor: '#dc2626',
          fillOpacity: 0.95,
          strokeColor: '#ffffff',
          strokeWidth: 1.8,
          pointSize: 6
        },
        features: cornerFeats
      });
    } else {
      const uavRes = await ensureFreshUavResult();
      if (!uavRes) return;
      const safeName = global.TGISNotam.sanitizeFilename($('inp-uav-name')?.value || 'UAV_Mission_01', 'UAV_Mission_01');
      const locStr = ($('inp-uav-location')?.value || '').trim();
      groupName = 'UAV Missions';
      codeStr = safeName;

      layers.push({
        bridgeKey: 'mc_uav_areas',
        matchLayerName: true,
        mergeMode: 'upsert',
        upsertKeyField: 'Mission_Name',
        name: 'UAV_Mission_Areas',
        geometryType: 'polygon',
        fieldSchema: {
          Mission_Name: { type: 'text' },
          Location: { type: 'text' },
          Area_SqKm: { type: 'float' },
          Buffer_m: { type: 'float' },
          Vertex_Count: { type: 'integer' },
          Centroid_Lat: { type: 'float' },
          Centroid_Lon: { type: 'float' },
          Min_Elev_MSL: { type: 'float' },
          Max_Elev_MSL: { type: 'float' }
        },
        labelField: 'Mission_Name',
        labelConfig: { enabled: true, field: 'Mission_Name', fontSize: 12, color: '#9a3412' },
        style: {
          mode: 'single',
          fillColor: '#f97316',
          fillOpacity: 0.28,
          strokeColor: '#ea580c',
          strokeWidth: 2.5
        },
        features: [{
          type: 'Feature',
          properties: {
            uid: `uav_area_${Date.now().toString(36)}`,
            deleted: false,
            Mission_Name: safeName,
            Location: locStr,
            Area_SqKm: Number((uavRes.innerAreaSqKm || 0).toFixed(4)),
            Buffer_m: uavRes.bufferMeters,
            Vertex_Count: state.uavPoints.length,
            Centroid_Lat: uavRes.centroid ? Number(uavRes.centroid[1].toFixed(6)) : null,
            Centroid_Lon: uavRes.centroid ? Number(uavRes.centroid[0].toFixed(6)) : null,
            Min_Elev_MSL: state.uavMinElev !== null ? state.uavMinElev : null,
            Max_Elev_MSL: state.uavMaxElev !== null ? state.uavMaxElev : null
          },
          geometry: { type: 'MultiPolygon', coordinates: [[uavRes.innerCoords]] }
        }]
      });

      layers.push({
        bridgeKey: 'mc_uav_buffers',
        matchLayerName: true,
        mergeMode: 'upsert',
        upsertKeyField: 'Mission_Name',
        name: 'UAV_Buffer_Zones',
        geometryType: 'polygon',
        fieldSchema: {
          Mission_Name: { type: 'text' },
          Location: { type: 'text' },
          Buffer_m: { type: 'float' },
          Area_SqKm: { type: 'float' }
        },
        labelField: 'Mission_Name',
        labelConfig: { enabled: false, field: 'Mission_Name' },
        style: {
          mode: 'single',
          fillColor: '#ef4444',
          fillOpacity: 0.12,
          strokeColor: '#dc2626',
          strokeWidth: 2.2
        },
        features: [{
          type: 'Feature',
          properties: {
            uid: `uav_buf_${Date.now().toString(36)}`,
            deleted: false,
            Mission_Name: safeName,
            Location: locStr,
            Buffer_m: uavRes.bufferMeters,
            Area_SqKm: Number((uavRes.innerAreaSqKm || 0).toFixed(4))
          },
          geometry: { type: 'MultiPolygon', coordinates: [[uavRes.bufferCoords]] }
        }]
      });

      if (state.losBase && state.losTarget) {
        layers.push({
          bridgeKey: 'mc_uav_los',
          matchLayerName: true,
          mergeMode: 'upsert',
          upsertKeyField: 'Mission_Name',
          name: 'UAV_LOS_Paths',
          geometryType: 'line',
          fieldSchema: {
            Mission_Name: { type: 'text' },
            Location: { type: 'text' },
            Status: { type: 'text' },
            Distance_km: { type: 'float' },
            Azimuth_Deg: { type: 'float' },
            Min_Clearance_m: { type: 'float' },
            Base_Lat: { type: 'float' },
            Base_Lon: { type: 'float' },
            Target_Lat: { type: 'float' },
            Target_Lon: { type: 'float' }
          },
          labelField: 'Mission_Name',
          labelConfig: { enabled: true, field: 'Mission_Name', fontSize: 11, color: '#065f46' },
          style: {
            mode: 'single',
            fillColor: '#059669',
            strokeColor: state.losResult && state.losResult.isBlocked ? '#dc2626' : '#059669',
            strokeWidth: 2.6
          },
          features: [{
            type: 'Feature',
            properties: {
              uid: `uav_los_${Date.now().toString(36)}`,
              deleted: false,
              Mission_Name: safeName,
              Location: locStr,
              Status: state.losResult ? (state.losResult.isBlocked ? 'Obstructed' : 'Clear') : 'Planned',
              Distance_km: state.losResult && state.losResult.totalDistanceM ? Number((state.losResult.totalDistanceM / 1000).toFixed(3)) : null,
              Azimuth_Deg: state.losResult && isFinite(state.losResult.azimuthDeg) ? state.losResult.azimuthDeg : null,
              Min_Clearance_m: state.losResult && isFinite(state.losResult.minClearanceM) ? state.losResult.minClearanceM : null,
              Base_Lat: Number(state.losBase[1].toFixed(6)),
              Base_Lon: Number(state.losBase[0].toFixed(6)),
              Target_Lat: Number(state.losTarget[1].toFixed(6)),
              Target_Lon: Number(state.losTarget[0].toFixed(6))
            },
            geometry: { type: 'MultiLineString', coordinates: [[state.losBase, state.losTarget]] }
          }]
        });
      }
    }

    if (!global.TGISBridge || typeof global.TGISBridge.pushHandoff !== 'function') {
      setStatus('TGISBridge unavailable.', 'error');
      return;
    }
    saveDraft();
    const ok = await global.TGISBridge.pushHandoff('to-overview', {
      source: 'mission-control',
      codeStr,
      groupName,
      layers
    });
    if (!ok) {
      setStatus('Failed to transfer layers (storage blocked).', 'error');
      return;
    }
    window.location.href = './index.html?bridge=from-flight';
  }

  // --------------------------------------------------------------------------
  // Weather Radar Modal (Windy Embed)
  // --------------------------------------------------------------------------
  function openWeatherRadar() {
    let lon = state.view.centerLon;
    let lat = state.view.centerLat;
    if (state.mode === 'uav' && state.uavResult && state.uavResult.centroid) {
      lon = state.uavResult.centroid[0];
      lat = state.uavResult.centroid[1];
    } else if (state.mode === 'airplane' && state.airResult && state.airResult.notamBounds) {
      const b = state.airResult.notamBounds;
      lon = (b.minLon + b.maxLon) * 0.5;
      lat = (b.minLat + b.maxLat) * 0.5;
    }
    if ($('radar-coord-label')) $('radar-coord-label').textContent = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    if ($('lnk-radar-external')) {
      $('lnk-radar-external').href = `https://www.windy.com/?${lat.toFixed(5)},${lon.toFixed(5)},11`;
    }

    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    $('radar-offline-notice')?.classList.toggle('hidden', !offline);
    const iframe = $('radar-iframe');
    if (iframe) {
      iframe.classList.toggle('hidden', offline);
      if (!offline) {
        iframe.src = `https://embed.windy.com/embed2.html?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&detailLat=${lat.toFixed(5)}&detailLon=${lon.toFixed(5)}&width=650&height=450&zoom=11&level=surface&overlay=rain&product=ecmwf&menu=&message=true&marker=true&calendar=1&pressure=&type=map&location=coordinates&detail=&metricWind=kt&metricTemp=%C2%B0C&radarRange=-1`;
      }
    }
    $('radar-modal')?.classList.remove('hidden');
  }

  // --------------------------------------------------------------------------
  // Mode Switch & Responsive Sidebar
  // --------------------------------------------------------------------------
  let tambonPrewarmScheduled = false;
  function scheduleTambonPrewarmIdle() {
    if (tambonPrewarmScheduled) return;
    if (!global.TGISMissionUav || typeof global.TGISMissionUav.loadTambonDataset !== 'function') return;
    tambonPrewarmScheduled = true;
    const run = () => {
      global.TGISMissionUav.loadTambonDataset().catch(() => {
        tambonPrewarmScheduled = false;
      });
    };
    if (typeof global.requestIdleCallback === 'function') {
      global.requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 900);
    }
  }

  function setMode(mode) {
    state.mode = mode === 'uav' ? 'uav' : 'airplane';
    $('btn-mode-airplane')?.classList.toggle('active', state.mode === 'airplane');
    $('btn-mode-airplane')?.setAttribute('aria-selected', state.mode === 'airplane' ? 'true' : 'false');
    $('btn-mode-uav')?.classList.toggle('active', state.mode === 'uav');
    $('btn-mode-uav')?.setAttribute('aria-selected', state.mode === 'uav' ? 'true' : 'false');

    $('panel-airplane')?.classList.toggle('hidden', state.mode !== 'airplane');
    $('panel-uav')?.classList.toggle('hidden', state.mode !== 'uav');
    if (state.mode !== 'uav' && state.losOpen) setLosOpen(false);
    if (state.mode === 'uav') scheduleTambonPrewarmIdle();

    saveDraft();
    scheduleRender();
    if (state.airspaceOpen) runAirspaceAnalysis();
  }

  // --------------------------------------------------------------------------
  // Event Wiring & Boot
  // --------------------------------------------------------------------------
  function wireEvents() {
    // Studio Switcher dropdown is wired uniformly across all 3 studios by js/platform-bridge.js

    // Sidebar toggle (works on both narrow viewports and desktop when a right drawer auto-collapses it)
    const sb = $('mc-sidebar');
    const bd = $('mc-sidebar-backdrop');
    $('btn-mc-sidebar-toggle')?.addEventListener('click', () => {
      const currentlyCollapsed = sb ? sb.classList.contains('is-collapsed') : false;
      state.sidebarCollapsedByDrawer = false;
      setSidebarCollapsed(!currentlyCollapsed);
    });
    bd?.addEventListener('click', () => setSidebarCollapsed(true));

    // Topbar: show/hide secondary tools (Airspace, Radar, Missions, Presets)
    $('btn-mc-topbar-more')?.addEventListener('click', (e) => {
      const bar = e.currentTarget.closest('.mc-topbar');
      if (!bar) return;
      const open = bar.classList.toggle('is-tools-open');
      e.currentTarget.setAttribute('aria-expanded', String(open));
      const label = open ? 'Hide more tools' : 'Show more tools';
      e.currentTarget.title = label;
      e.currentTarget.setAttribute('aria-label', label);
    });

    // Mode toggle
    $('btn-mode-airplane')?.addEventListener('click', () => setMode('airplane'));
    $('btn-mode-uav')?.addEventListener('click', () => setMode('uav'));

    // Topbar right actions
    $('btn-mc-airspace')?.addEventListener('click', () => setAirspaceOpen(!state.airspaceOpen));
    $('btn-airspace-close')?.addEventListener('click', () => setAirspaceOpen(false));
    $('btn-airspace-recheck')?.addEventListener('click', () => runAirspaceAnalysis());
    $('btn-mc-radar')?.addEventListener('click', openWeatherRadar);
    $('btn-radar-close')?.addEventListener('click', () => $('radar-modal')?.classList.add('hidden'));
    $('btn-mc-missions')?.addEventListener('click', () => {
      renderMissionsModal();
      $('missions-modal')?.classList.remove('hidden');
    });
    $('btn-missions-close')?.addEventListener('click', () => $('missions-modal')?.classList.add('hidden'));
    $('btn-mc-presets')?.addEventListener('click', () => {
      renderPresetsLists();
      $('presets-modal')?.classList.remove('hidden');
    });
    $('btn-presets-close')?.addEventListener('click', () => $('presets-modal')?.classList.add('hidden'));
    $('btn-mc-add-to-map')?.addEventListener('click', handleAddToMap);
    $('btn-mc-export-zip')?.addEventListener('click', handleExportZip);

    // Map controls
    $('btn-mc-zoom-in')?.addEventListener('click', () => {
      state.view.zoom = Math.min(18.5, state.view.zoom + 1);
      scheduleRender();
    });
    $('btn-mc-zoom-out')?.addEventListener('click', () => {
      state.view.zoom = Math.max(4, state.view.zoom - 1);
      scheduleRender();
    });
    $('btn-mc-fit')?.addEventListener('click', () => {
      if (state.mode === 'airplane' && state.airResult && state.airResult.notamBounds) {
        const b = state.airResult.notamBounds;
        fitBounds(b.minLon, b.minLat, b.maxLon, b.maxLat, 56);
      } else if (state.mode === 'uav' && state.uavPoints.length >= 2) {
        const ring = (state.uavResult && state.uavResult.bufferCoords) || state.uavPoints;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        ring.forEach(([x, y]) => {
          if (x < minX) minX = x; if (y < minY) minY = y;
          if (x > maxX) maxX = x; if (y > maxY) maxY = y;
        });
        fitBounds(minX, minY, maxX, maxY, 56);
      } else {
        fitBounds(97.3, 5.6, 105.7, 20.5, 24);
      }
    });

    // Basemap selector
    const bmSel = $('sel-mc-basemap');
    if (bmSel && global.TGISField) {
      const styles = global.TGISField.listBasemapStyles();
      bmSel.innerHTML = styles.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.label)}</option>`).join('');
      bmSel.value = state.basemapId;
      bmSel.addEventListener('change', () => {
        state.basemapId = bmSel.value;
        saveDraft();
        scheduleRender();
      });
    }

    // Airplane L7018 search picker
    const shInp = $('inp-sheet-search');
    const shDd = $('mc-sheet-dropdown');
    if (shInp && shDd) {
      shInp.addEventListener('focus', () => renderSheetDropdown(shInp.value));
      shInp.addEventListener('input', () => renderSheetDropdown(shInp.value));
      document.addEventListener('click', (e) => {
        if (!e.target.closest('#mc-sheet-picker')) shDd.classList.add('hidden');
      });
    }

    $('btn-air-generate')?.addEventListener('click', generateAirplaneNotam);
    $('btn-air-clear')?.addEventListener('click', clearAirplane);
    $('btn-air-save')?.addEventListener('click', saveCurrentMissionToArchive);
    $('btn-air-copy-dms')?.addEventListener('click', () => {
      if (!state.airResult) return;
      const txt = global.TGISNotam.formatNotamCopyText(state.airResult);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => setStatus('Copied 4-corner DMS to clipboard.', 'ok'));
      }
    });
    $('btn-air-open-doc')?.addEventListener('click', () => openDocumentModal('airplane-notam'));

    // UAV controls
    $('btn-uav-generate')?.addEventListener('click', generateUavArea);
    $('btn-uav-clear')?.addEventListener('click', clearUav);
    $('btn-uav-save')?.addEventListener('click', saveCurrentMissionToArchive);
    $('btn-uav-undo-pt')?.addEventListener('click', () => {
      if (!state.uavPoints.length) return;
      state.uavPoints.pop();
      state.uavResult = null;
      syncUavStatsUI();
      saveDraft();
      scheduleRender();
    });
    $('btn-uav-auto-loc')?.addEventListener('click', () => {
      if (state.uavResult && state.uavResult.centroid) {
        autoFillUavTambon(state.uavResult.centroid[0], state.uavResult.centroid[1]);
      } else if (state.uavPoints.length >= 3) {
        const c = global.TGISMissionUav.ringCentroid2D(global.TGISMissionUav.normalizeClosedRing(state.uavPoints));
        autoFillUavTambon(c[0], c[1]);
      } else {
        setStatus('Draw a UAV polygon first.', 'error');
      }
    });
    $('btn-uav-import-file')?.addEventListener('click', () => $('uav-file-input')?.click());
    $('uav-file-input')?.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length) importUavFiles(e.target.files);
      e.target.value = '';
    });
    $('btn-uav-import-cloud')?.addEventListener('click', () => {
      const prof = global.TGISCloud && global.TGISCloud.getActiveProfile();
      const rootId = (prof && (prof.layersFolderId || prof.rootFolderId)) || '';
      state.cloudStack = [{ id: rootId, name: (prof && prof.name) || 'Drive' }];
      $('mc-cloud-modal')?.classList.remove('hidden');
      loadMcCloudFolder(rootId, false);
    });
    $('btn-mc-cloud-close')?.addEventListener('click', () => $('mc-cloud-modal')?.classList.add('hidden'));
    $('btn-mc-cloud-refresh')?.addEventListener('click', () => {
      const cur = state.cloudStack[state.cloudStack.length - 1];
      loadMcCloudFolder(cur ? cur.id : '', true);
    });
    $('btn-uav-refresh-elev')?.addEventListener('click', () => refreshUavElevation(true));
    $('btn-open-los-drawer')?.addEventListener('click', () => setLosOpen(true));
    $('btn-los-close')?.addEventListener('click', () => setLosOpen(false));
    $('btn-uav-open-doc')?.addEventListener('click', () => {
      const kind = $('sel-uav-doc-type')?.value || 'uav-notam';
      openDocumentModal(kind);
    });

    // LOS drawer actions
    $('btn-los-unit-m')?.addEventListener('click', () => setLosUnit('m'));
    $('btn-los-unit-ft')?.addEventListener('click', () => setLosUnit('ft'));

    ['rng-los-ant', 'rng-los-agl'].forEach((id) => {
      const el = $(id);
      const wrap = el?.closest('.mc-range-wrap');
      if (!el || !wrap) return;
      const startDrag = () => wrap.classList.add('is-dragging');
      const endDrag = () => wrap.classList.remove('is-dragging');
      el.addEventListener('pointerdown', startDrag);
      el.addEventListener('touchstart', startDrag, { passive: true });
      el.addEventListener('pointerup', endDrag);
      el.addEventListener('pointercancel', endDrag);
      el.addEventListener('touchend', endDrag);
      el.addEventListener('blur', endDrag);
    });

    $('rng-los-ant')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      if (!isFinite(val)) return;
      state.losAntennaM = losDisplayToMeters(val, state.losUnit);
      syncLosHeightControlsUI();
      applyLiveLosHeights();
    });
    $('rng-los-ant')?.addEventListener('change', saveDraft);
    $('inp-los-ant')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      if (!isFinite(val) || val < 0) return;
      state.losAntennaM = losDisplayToMeters(val, state.losUnit);
      syncLosHeightControlsUI('inp-los-ant');
      applyLiveLosHeights();
    });
    $('inp-los-ant')?.addEventListener('change', () => {
      syncLosHeightControlsUI();
      saveDraft();
    });

    $('rng-los-agl')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      if (!isFinite(val)) return;
      state.losAglM = losDisplayToMeters(val, state.losUnit);
      syncLosHeightControlsUI();
      applyLiveLosHeights();
    });
    $('rng-los-agl')?.addEventListener('change', saveDraft);
    $('inp-los-agl')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      if (!isFinite(val) || val < 0) return;
      state.losAglM = losDisplayToMeters(val, state.losUnit);
      syncLosHeightControlsUI('inp-los-agl');
      applyLiveLosHeights();
    });
    $('inp-los-agl')?.addEventListener('change', () => {
      syncLosHeightControlsUI();
      saveDraft();
    });

    $('btn-los-pick-base')?.addEventListener('click', () => {
      state.losPickMode = 'base';
      mapCanvas?.classList.add('is-picking');
      setStatus('Click map to place Base Point (B)…');
    });
    $('btn-los-pick-target')?.addEventListener('click', () => {
      state.losPickMode = 'target';
      mapCanvas?.classList.add('is-picking');
      setStatus('Click map to place Target Point (T)…');
    });
    $('btn-los-analyze')?.addEventListener('click', runLosAnalysis);
    $('btn-los-save-base')?.addEventListener('click', () => {
      if (!state.losBase) {
        setStatus('Set Base Point (B) first.', 'error');
        return;
      }
      state.savedBasePoint = {
        lat: state.losBase[1],
        lng: state.losBase[0],
        antennaHeight: Math.round(state.losAntennaM * 100) / 100
      };
      saveDraft();
      setStatus('Base Point saved (included in UAV Excel export).', 'ok');
    });
    $('btn-los-clear')?.addEventListener('click', () => {
      state.losBase = null;
      state.losTarget = null;
      state.losResult = null;
      state.losPickMode = 'none';
      mapCanvas?.classList.remove('is-picking');
      syncLosInputsUI();
      if ($('los-kpi-dist')) $('los-kpi-dist').textContent = '-';
      if ($('los-kpi-az')) $('los-kpi-az').textContent = '-';
      if ($('los-kpi-clear')) $('los-kpi-clear').textContent = '-';
      if ($('los-status-banner')) {
        $('los-status-banner').className = 'mc-los-status is-warn';
        $('los-status-banner').textContent = 'Pick B & T';
      }
      const cvs = $('mc-los-canvas');
      if (cvs) cvs.getContext('2d')?.clearRect(0, 0, cvs.width, cvs.height);
      saveDraft();
      scheduleRender();
    });
    $('btn-los-zoom-in')?.addEventListener('click', () => zoomLosChart(0.75));
    $('btn-los-zoom-out')?.addEventListener('click', () => zoomLosChart(1.33));
    $('btn-los-pan-left')?.addEventListener('click', () => panLosChart(-1));
    $('btn-los-pan-right')?.addEventListener('click', () => panLosChart(1));
    $('btn-los-reset')?.addEventListener('click', () => {
      state.losView = { xMin: null, xMax: null };
      redrawLosChart();
    });
    $('mc-los-canvas')?.addEventListener('wheel', (e) => {
      if (!state.losResult) return;
      e.preventDefault();
      zoomLosChart(e.deltaY < 0 ? 0.8 : 1.25);
    }, { passive: false });

    // LOS chart gestures: drag to pan, two-finger pinch to zoom (touch + mouse drag)
    (function wireLosChartGestures() {
      const cvs = $('mc-los-canvas');
      if (!cvs) return;
      cvs.style.touchAction = 'none';
      cvs.style.cursor = 'grab';
      const pts = new Map();
      let g = null;
      let raf = 0;

      // Plot area horizontal bounds; keep in sync with padL/padR in renderLosProfileCanvas
      const plotBox = () => {
        const r = cvs.getBoundingClientRect();
        const padL = state.losUnit === 'ft' ? 60 : 52;
        return { left: r.left + padL, width: Math.max(40, r.width - padL - 16) };
      };
      const snapshot = () => {
        const tk = Math.max(0.05, state.losResult.totalDistanceM / 1000);
        const a = state.losView.xMin !== null ? state.losView.xMin : 0;
        const b = state.losView.xMax !== null ? state.losView.xMax : tk;
        const p = [...pts.values()];
        const mid = p.length > 1 ? (p[0].x + p[1].x) / 2 : p[0].x;
        const dist = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
        g = { a, b, tk, mid, dist, n: p.length };
      };
      const applyGesture = () => {
        raf = 0;
        if (!g || !state.losResult || !state.losResult.ok) return;
        const p = [...pts.values()];
        if (!p.length) return;
        const box = plotBox();
        const range0 = g.b - g.a;
        const midNow = p.length > 1 ? (p[0].x + p[1].x) / 2 : p[0].x;
        let range = range0;
        if (p.length > 1 && g.n > 1 && g.dist > 10) {
          const dist = Math.max(10, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y));
          range = Math.max(0.05, Math.min(g.tk, range0 * (g.dist / dist)));
        }
        // keep the km that was under the fingers at the start under the fingers now
        const anchorKm = g.a + ((g.mid - box.left) / box.width) * range0;
        let xMin = anchorKm - ((midNow - box.left) / box.width) * range;
        xMin = Math.max(0, Math.min(g.tk - range, xMin));
        state.losView.xMin = xMin;
        state.losView.xMax = Math.min(g.tk, xMin + range);
        redrawLosChart();
      };
      const schedule = () => { if (!raf) raf = requestAnimationFrame(applyGesture); };

      cvs.addEventListener('pointerdown', (e) => {
        if (!state.losResult || !state.losResult.ok) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        try { cvs.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        snapshot();
        cvs.style.cursor = 'grabbing';
      });
      cvs.addEventListener('pointermove', (e) => {
        if (!g || !pts.has(e.pointerId)) return;
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        schedule();
      });
      const endPointer = (e) => {
        if (!pts.delete(e.pointerId)) return;
        try { cvs.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        if (pts.size && state.losResult && state.losResult.ok) {
          snapshot();
        } else {
          g = null;
          cvs.style.cursor = 'grab';
        }
      };
      cvs.addEventListener('pointerup', endPointer);
      cvs.addEventListener('pointercancel', endPointer);
    })();

    // Missions Drive Sync
    $('btn-missions-drive-push')?.addEventListener('click', () => {
      syncJsonWithDrive('push', 'TGIS_Mission_Archives.json', { version: 1, missions: state.missions }, $('missions-sync-status'));
    });
    $('btn-missions-drive-pull')?.addEventListener('click', async () => {
      const data = await syncJsonWithDrive('pull', 'TGIS_Mission_Archives.json', null, $('missions-sync-status'));
      if (data && Array.isArray(data.missions)) {
        state.missions = data.missions;
        saveLocalMissions();
        renderMissionsModal();
      }
    });

    // Presets Tabs & Save & Drive Sync
    $('btn-preset-tab-crew')?.addEventListener('click', () => {
      $('btn-preset-tab-crew').classList.add('active');
      $('btn-preset-tab-drone').classList.remove('active');
      $('presets-pane-crew').classList.remove('hidden');
      $('presets-pane-drone').classList.add('hidden');
    });
    $('btn-preset-tab-drone')?.addEventListener('click', () => {
      $('btn-preset-tab-drone').classList.add('active');
      $('btn-preset-tab-crew').classList.remove('active');
      $('presets-pane-drone').classList.remove('hidden');
      $('presets-pane-crew').classList.add('hidden');
    });
    const resetCrewForm = () => {
      state.editingCrewIdx = -1;
      ['inp-crew-code', 'inp-crew-phone', 'inp-crew-name', 'inp-crew-name2', 'inp-crew-pos', 'inp-crew-email'].forEach((id) => {
        if ($(id)) $(id).value = '';
      });
    };
    $('btn-crew-reset')?.addEventListener('click', resetCrewForm);
    $('btn-crew-save')?.addEventListener('click', () => {
      const name = ($('inp-crew-name')?.value || '').trim();
      if (!name) return;
      const rec = {
        code: ($('inp-crew-code')?.value || '').trim(),
        name,
        name2: ($('inp-crew-name2')?.value || '').trim() || name,
        position: ($('inp-crew-pos')?.value || '').trim(),
        num: ($('inp-crew-phone')?.value || '').trim(),
        email: ($('inp-crew-email')?.value || '').trim()
      };
      if (state.editingCrewIdx >= 0) state.crewList[state.editingCrewIdx] = rec;
      else state.crewList.push(rec);
      savePresetsLocal();
      resetCrewForm();
      renderPresetsLists();
      if ($('presets-status')) $('presets-status').textContent = `Saved officer "${rec.name}"`;
    });

    const resetDroneForm = () => {
      state.editingDroneIdx = -1;
      ['inp-drone-label', 'inp-drone-reg', 'inp-drone-brand', 'inp-drone-model', 'inp-drone-sn', 'inp-drone-weight', 'inp-drone-alt'].forEach((id) => {
        if ($(id)) $(id).value = '';
      });
    };
    $('btn-drone-reset')?.addEventListener('click', resetDroneForm);
    $('btn-drone-save')?.addEventListener('click', () => {
      const label = ($('inp-drone-label')?.value || '').trim();
      const model = ($('inp-drone-model')?.value || '').trim();
      if (!label && !model) return;
      const rec = {
        id: 'drone_' + Date.now().toString(36),
        label: label || model,
        reg: ($('inp-drone-reg')?.value || '').trim(),
        brand: ($('inp-drone-brand')?.value || 'DJI').trim(),
        model,
        sn: ($('inp-drone-sn')?.value || '').trim(),
        weight: ($('inp-drone-weight')?.value || '').trim(),
        maxAlt: ($('inp-drone-alt')?.value || '90 เมตร AGL').trim()
      };
      if (state.editingDroneIdx >= 0) state.droneList[state.editingDroneIdx] = rec;
      else state.droneList.push(rec);
      savePresetsLocal();
      resetDroneForm();
      renderPresetsLists();
      if ($('presets-status')) $('presets-status').textContent = `Saved drone "${rec.label}"`;
    });

    $('btn-presets-drive-push')?.addEventListener('click', () => {
      syncJsonWithDrive('push', 'TGIS_Mission_Presets.json', {
        version: 1,
        crewList: state.crewList,
        droneList: state.droneList
      }, $('presets-status'));
    });
    $('btn-presets-drive-pull')?.addEventListener('click', async () => {
      const data = await syncJsonWithDrive('pull', 'TGIS_Mission_Presets.json', null, $('presets-status'));
      if (data) {
        if (Array.isArray(data.crewList)) state.crewList = data.crewList;
        if (Array.isArray(data.droneList)) state.droneList = data.droneList;
        savePresetsLocal();
        renderPresetsLists();
      }
    });

    // Document Modal
    $('sel-doc-drone')?.addEventListener('change', applySelectedDroneToDocForm);
    $('btn-doc-close')?.addEventListener('click', () => $('doc-modal')?.classList.add('hidden'));
    $('btn-doc-cancel')?.addEventListener('click', () => $('doc-modal')?.classList.add('hidden'));
    $('btn-doc-generate')?.addEventListener('click', async () => {
      const payload = buildCurrentDocumentPayload();
      if (!payload.startDate) {
        if ($('doc-modal-status')) $('doc-modal-status').textContent = 'Select a start date first.';
        return;
      }
      if (global.TGISMissionForms && typeof global.TGISMissionForms.openFormPreview === 'function') {
        try {
          $('doc-modal')?.classList.add('hidden');
          await global.TGISMissionForms.openFormPreview(payload);
        } catch (err) {
          $('doc-modal')?.classList.remove('hidden');
          if ($('doc-modal-status')) $('doc-modal-status').textContent = `Form preview error: ${err.message}`;
        }
      } else {
        if ($('doc-modal-status')) {
          $('doc-modal-status').textContent = 'Offline form module not loaded.';
        }
      }
    });

    // Backdrop clicks & Escape close modals cleanly
    ['missions-modal', 'presets-modal', 'radar-modal', 'mc-cloud-modal', 'doc-modal'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('click', (e) => { if (e.target === el) el.classList.add('hidden'); });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        ['missions-modal', 'presets-modal', 'radar-modal', 'mc-cloud-modal', 'doc-modal'].forEach((id) => {
          $(id)?.classList.add('hidden');
        });
        $('studio-switcher-menu')?.classList.add('hidden');
        $('mc-sheet-dropdown')?.classList.add('hidden');
      }
    });

    // Input live naming sync & auto-draft persistence
    $('inp-air-name')?.addEventListener('input', () => {
      syncAirplaneResultName();
      scheduleSaveDraft(260);
    });
    $('inp-air-name')?.addEventListener('change', () => {
      syncAirplaneResultName();
      saveDraft();
    });
    $('inp-uav-name')?.addEventListener('input', () => scheduleSaveDraft(260));
    ['inp-air-location', 'inp-air-ns', 'inp-air-we', 'inp-uav-name', 'inp-uav-location', 'inp-uav-buffer'].forEach((id) => {
      $(id)?.addEventListener('change', saveDraft);
    });

    if (global.TGISPlatform && typeof global.TGISPlatform.registerBeforeNavigate === 'function') {
      global.TGISPlatform.registerBeforeNavigate(() => {
        flushSaveDraftIfNeeded();
      });
    }
    window.addEventListener('pagehide', flushSaveDraftIfNeeded);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushSaveDraftIfNeeded();
    });
    window.addEventListener('pageshow', (ev) => {
      if (ev.persisted) {
        resizeMapCanvas();
        scheduleRender();
      }
    });

    window.addEventListener('resize', () => {
      resizeMapCanvas();
      redrawLosChart();
    });
  }

  async function boot() {
    mapCanvas = $('mc-map-canvas');
    mapCtx = mapCanvas ? mapCanvas.getContext('2d') : null;

    restoreDraft();
    loadLocalMissions();
    await loadPresets();

    wireEvents();
    if (mapCanvas) wireMapInteractions();

    resizeMapCanvas();
    setMode(state.mode);
    syncAirplaneResultName();
    syncUavStatsUI();
    syncLosInputsUI();

    // Collapse left drawer initially on narrow screens
    if (window.innerWidth <= 980) {
      setSidebarCollapsed(true);
    }

    await loadL7018Index();

    // Consume 2-way bridge handoff from GeoWorkspace (index.html -> Mission Control)
    let consumedOverviewBridge = false;
    if (global.TGISBridge && typeof global.TGISBridge.consumeHandoff === 'function') {
      try {
        const params = new URLSearchParams(window.location.search || '');
        if (params.get('bridge') === 'from-overview') {
          params.delete('bridge');
          const cleanUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '') + (window.location.hash || '');
          try { history.replaceState(null, '', cleanUrl); } catch (_) {}
          const handoff = await global.TGISBridge.consumeHandoff('to-mission');
          if (handoff && handoff.mode === 'airplane' && Array.isArray(handoff.sheets) && handoff.sheets.length) {
            // Map incoming sheet codes (supports both '5143 II' and normalized '51432')
            const normLookup = new Map();
            for (const code of state.l7018Codes) {
              normLookup.set(code.toLowerCase(), code);
              if (global.TGISNotam) {
                normLookup.set(global.TGISNotam.normalizeSheetCode(code).toLowerCase(), code);
              }
            }
            const matched = [];
            for (const raw of handoff.sheets) {
              const key = String(raw || '').trim().toLowerCase();
              const normKey = global.TGISNotam ? global.TGISNotam.normalizeSheetCode(raw).toLowerCase() : key;
              const hit = normLookup.get(key) || normLookup.get(normKey);
              if (hit && !matched.includes(hit)) matched.push(hit);
            }
            if (matched.length) {
              setMode('airplane');
              state.selectedSheets = matched;
              if ($('inp-air-name') && handoff.blockCode) $('inp-air-name').value = handoff.blockCode;
              if ($('inp-air-ns') && isFinite(handoff.offsetNsNm)) $('inp-air-ns').value = String(handoff.offsetNsNm);
              if ($('inp-air-we') && isFinite(handoff.offsetEwNm)) $('inp-air-we').value = String(handoff.offsetEwNm);
              renderSheetChips();
              await generateAirplaneNotam();
              consumedOverviewBridge = true;
            }
          } else if (handoff && handoff.mode === 'uav' && Array.isArray(handoff.uavPoints) && handoff.uavPoints.length >= 3) {
            setMode('uav');
            state.uavPoints = handoff.uavPoints.map((pt) => [+Number(pt[0]).toFixed(6), +Number(pt[1]).toFixed(6)]);
            if ($('inp-uav-name') && handoff.missionName) $('inp-uav-name').value = handoff.missionName;
            if ($('inp-uav-location')) $('inp-uav-location').value = '';
            await generateUavArea();
            consumedOverviewBridge = true;
          }
        }
      } catch (err) {
        console.warn('[TGISBridge] Failed to consume overview handoff:', err);
      }
    }

    // Re-generate visual overlays if restored draft already had sheets/points
    if (!consumedOverviewBridge) {
      if (state.mode === 'airplane' && state.selectedSheets.length) {
        await generateAirplaneNotam();
      } else if (state.mode === 'uav' && state.uavPoints.length >= 3) {
        await generateUavArea();
      }
    }
  }

  global.__TGIS_MISSION_STATE__ = state;
  global.addEventListener('DOMContentLoaded', boot);
})(typeof window !== 'undefined' ? window : globalThis);
