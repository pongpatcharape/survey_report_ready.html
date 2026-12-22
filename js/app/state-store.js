/* ============================================================================
 * TGIS App Module 1/6 — State Store, Persistence, Delta Undo & Sanitizers (js/app/state-store.js)
 * ============================================================================ */
'use strict';


const STORAGE_KEY = 'freeform_gis_report_studio_v1';
const DEG2RAD = Math.PI / 180;
const EARTH_R = 6378137;
const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTHS_TH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const PAGE_PRESETS = {
  a4_portrait: { w: 830, h: 1170, margin: 48 },
  a4_landscape: { w: 1170, h: 830, margin: 48 },
  a3_portrait: { w: 1170, h: 1654, margin: 56 },
  a3_landscape: { w: 1654, h: 1170, margin: 56 }
};

const CATEGORY_PALETTE = [
  '#2563eb', '#16a34a', '#eab308', '#dc2626', '#9333ea',
  '#0891b2', '#ea580c', '#db2777', '#65a30d', '#4f46e5',
  '#0d9488', '#d97706'
];

function createDefaultLayer(name, features, opts) {
  const id = 'lyr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const o = opts || {};
  const featArr = Array.isArray(features) ? features : [];
  const geomType = (o.geometryType === 'point' || o.geometryType === 'line' || o.geometryType === 'polygon')
    ? o.geometryType
    : (window.TGISGeo ? window.TGISGeo.inferLayerGeomType(featArr, 'polygon') : 'polygon');
  return {
    id,
    name: name || 'New Layer',
    group: String(o.group || '').trim(),
    geometryType: geomType,
    visible: true,
    features: featArr,
    fieldSchema: o.fieldSchema && typeof o.fieldSchema === 'object' ? JSON.parse(JSON.stringify(o.fieldSchema)) : {},
    symbology: {
      mode: o.mode || 'single', // 'single' | 'categorized'
      single: {
        fillColor: o.fillColor || '#2563eb',
        fillOpacity: o.fillOpacity !== undefined ? o.fillOpacity : (geomType === 'point' ? 0.85 : 0.35),
        strokeColor: o.strokeColor || (geomType === 'point' ? '#ffffff' : '#1e3a8a'),
        strokeWidth: o.strokeWidth !== undefined ? o.strokeWidth : (geomType === 'line' ? 2.4 : 1.6),
        strokeDash: o.strokeDash || 'solid', // 'solid' | 'dashed' | 'dotted' | 'dashdot' | 'longdash' | 'double'
        lineCasing: Boolean(o.lineCasing),
        lineCasingColor: o.lineCasingColor || '#ffffff',
        lineCasingWidth: o.lineCasingWidth !== undefined ? o.lineCasingWidth : 1.5,
        pointSize: o.pointSize !== undefined ? o.pointSize : 7,
        pointShape: o.pointShape || 'circle', // 'circle' | 'square' | 'triangle' | 'triangle_down' | 'diamond' | 'star' | 'pentagon' | 'hexagon' | 'plus' | 'x' | 'pin' | 'ring'
        pointRotation: o.pointRotation !== undefined ? o.pointRotation : 0
      },
      categorized: {
        field: o.catField || '',
        strokeWidth: o.catStrokeWidth !== undefined ? o.catStrokeWidth : 1.5,
        strokeDash: o.catStrokeDash || 'solid',
        lineCasing: Boolean(o.catLineCasing),
        lineCasingColor: o.catLineCasingColor || '#ffffff',
        lineCasingWidth: o.catLineCasingWidth !== undefined ? o.catLineCasingWidth : 1.5,
        pointSize: o.catPointSize !== undefined ? o.catPointSize : 7,
        pointShape: o.catPointShape || 'circle',
        pointRotation: o.catPointRotation !== undefined ? o.catPointRotation : 0,
        categories: Array.isArray(o.categories) ? o.categories : []
      }
    },
    labels: {
      enabled: Boolean(o.labelEnabled),
      field: o.labelField || '',
      fontFamily: o.labelFontFamily || "'Inter', 'Sarabun', sans-serif",
      fontSize: o.labelSize || 13,
      color: o.labelColor || '#0f172a',
      haloColor: o.haloColor || '#ffffff',
      haloWidth: o.haloWidth !== undefined ? o.haloWidth : 2.5,
      bold: o.labelBold !== false,
      italic: Boolean(o.labelItalic),
      uppercase: Boolean(o.labelUppercase),
      opacity: o.labelOpacity !== undefined ? o.labelOpacity : 1,
      bgEnabled: Boolean(o.labelBgEnabled),
      bgColor: o.labelBgColor || '#ffffff',
      bgBorderColor: o.labelBgBorderColor || '#cbd5e1',
      bgOpacity: o.labelBgOpacity !== undefined ? o.labelBgOpacity : 0.88,
      bgPadding: o.labelBgPadding !== undefined ? o.labelBgPadding : 4,
      bgRadius: o.labelBgRadius !== undefined ? o.labelBgRadius : 4,
      rotation: Number(o.labelRotation) || 0,
      offsetX: Number(o.labelOffsetX) || 0,
      offsetY: Number(o.labelOffsetY) || 0,
      align: o.labelAlign || 'center',
      minZoom: Number(o.labelMinZoom) || 0,
      autoHide: o.labelAutoHide !== false,
      avoidOverlap: Boolean(o.labelAvoidOverlap)
    }
  };
}

function createDefaultLayoutElements(pageW, pageH, margin) {
  const legW = Math.min(400, Math.max(270, Math.round(pageW * 0.45)));
  const legH = 190;
  const legY = Math.max(margin + 120, pageH - margin - legH - 18);
  const titleW = Math.min(680, pageW - margin * 2 - 40);

  return [
    {
      id: 'el_title',
      type: 'text',
      label: 'Report Title Box',
      x: Math.round((pageW - titleW) / 2),
      y: margin + 16,
      w: titleW,
      h: 88,
      fontSize: 22,
      bold: true,
      align: 'center',
      fill: '#ffffff',
      border: true,
      text: 'Survey & Spatial Report\nDate: {date}'
    },
    {
      id: 'el_legend',
      type: 'legend',
      label: 'Legend Box',
      x: margin + 14,
      y: legY,
      w: legW,
      h: legH,
      fontSize: 14,
      fill: '#ffffff',
      border: true,
      title: 'Legend ({date})',
      items: [
        { symbol: 'fill', color: '#2563eb', strokeColor: '#1e3a8a', text: 'Operation Area ({total} km²)' }
      ]
    }
  ];
}

function createProject(name, opts) {
  const o = opts || {};
  const pageW = o.w || 830;
  const pageH = o.h || 1170;
  const margin = o.margin || 48;
  const preset = o.preset || 'a4_portrait';

  return {
    id: 'proj_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    name: name || 'New GIS Project',
    reportDate: new Date().toISOString().slice(0, 10),
    dmsStepDeg: 0.5,
    activeLayerId: null,
    activeCategoryValue: null,
    statsTargetLayerId: null,
    statsRefLayerId: '',
    pageConfig: { preset, w: pageW, h: pageH, margin },
    reportMapView: { zoom: 1, panX: 0, panY: 0 },
    basemap: {
      enabled: false,
      opacity: 0.65
    },
    reportOptions: {
      showDmsGrid: true,
      gridEdges: { left: true, bottom: true, top: false, right: false },
      dmsOffset: 18,
      fscale: 1.15,
      fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
    },
    layers: [],
    layoutElements: createDefaultLayoutElements(pageW, pageH, margin),
    projectDriveFileId: '',
    cloud: null
  };
}

function defaultRootStore() {
  const p = createProject('TGIS Workspace');
  return {
    activePage: 'map',
    activeProjectId: p.id,
    utmZone: 47,
    projects: [p]
  };
}

const IDB_NAME = 'TGIS_GeoStudio_DB';
const IDB_STORE = 'workspace_state';
const IDB_KEY = 'root_store_v2';
const MAPVIEW_LS_KEY = 'tgis_mapview_v1';
let idbHandle = null;
let idbSaveTimer = null;
let idbWriteChain = Promise.resolve(true);
let isNavigatingAway = false;
let localStoreSavedAt = 0;
const repoPresetFeatCache = new Map();
const repoPresetLoadPromises = new Map();

// ---- Reference-Counted Minimal Map Loading Spinner Controller ----
// 150ms show delay avoids micro-flicker on fast tasks; 15s fail-safe prevents stuck spinner.
const MAP_BUSY_SHOW_DELAY_MS = 150;
const MAP_BUSY_FAILSAFE_MS = 15000;
const mapBusyTokens = new Map();
let mapBusyNextId = 1;
let mapTileBusyFlag = false;
let mapTileBusyFailSafeTimer = null;
let mapBusyShowTimer = null;
let mapBusyVisible = false;

function applyMapBusySpinnerDom(visible) {
  mapBusyVisible = Boolean(visible);
  const el = document.getElementById('map-busy-spinner');
  if (!el) return;
  el.classList.toggle('is-visible', mapBusyVisible);
  el.setAttribute('aria-hidden', mapBusyVisible ? 'false' : 'true');
}

function syncMapBusySpinnerUI() {
  const active = mapBusyTokens.size > 0 || mapTileBusyFlag;
  if (active) {
    if (mapBusyVisible || mapBusyShowTimer) return;
    mapBusyShowTimer = setTimeout(() => {
      mapBusyShowTimer = null;
      if (mapBusyTokens.size > 0 || mapTileBusyFlag) {
        applyMapBusySpinnerDom(true);
      }
    }, MAP_BUSY_SHOW_DELAY_MS);
  } else {
    if (mapBusyShowTimer) {
      clearTimeout(mapBusyShowTimer);
      mapBusyShowTimer = null;
    }
    if (mapBusyVisible) {
      applyMapBusySpinnerDom(false);
    }
  }
}

function beginMapBusy(tag, maxMs) {
  const id = mapBusyNextId++;
  const ttl = Math.max(1000, Number(maxMs) || MAP_BUSY_FAILSAFE_MS);
  const timerId = setTimeout(() => {
    endMapBusy(id);
  }, ttl);
  mapBusyTokens.set(id, { tag: String(tag || 'task'), timerId });
  syncMapBusySpinnerUI();
  return id;
}

function endMapBusy(id) {
  if (!id) return;
  const entry = mapBusyTokens.get(id);
  if (!entry) return;
  if (entry.timerId) clearTimeout(entry.timerId);
  mapBusyTokens.delete(id);
  syncMapBusySpinnerUI();
}

async function withMapBusy(tag, fn, maxMs) {
  const id = beginMapBusy(tag, maxMs);
  try {
    return await fn();
  } finally {
    endMapBusy(id);
  }
}

function setMapTileBusy(isBusy) {
  const next = Boolean(isBusy);
  if (mapTileBusyFailSafeTimer) {
    clearTimeout(mapTileBusyFailSafeTimer);
    mapTileBusyFailSafeTimer = null;
  }
  mapTileBusyFlag = next;
  if (next) {
    mapTileBusyFailSafeTimer = setTimeout(() => {
      mapTileBusyFailSafeTimer = null;
      mapTileBusyFlag = false;
      syncMapBusySpinnerUI();
    }, 12000);
  }
  syncMapBusySpinnerUI();
}

window.TGISBusy = {
  begin: beginMapBusy,
  end: endMapBusy,
  withBusy: withMapBusy,
  setTileBusy: setMapTileBusy,
  getState: () => ({
    visible: mapBusyVisible,
    tokens: mapBusyTokens.size,
    tileBusy: mapTileBusyFlag
  })
};

function detectUntouchedPresetPath(lyr) {
  if (!lyr || lyr._repoPresetDirty) return null;
  if (lyr._dehydratedPresetPath && (!Array.isArray(lyr.features) || lyr.features.length === 0)) {
    return lyr._dehydratedPresetPath;
  }
  if (lyr._repoPreset && lyr._repoPreset.path) {
    const feats = Array.isArray(lyr.features) ? lyr.features : [];
    // If user moved any label on this preset layer, keep full copy in IDB
    if (feats.some((f) => f && f.properties && (f.properties._lbl_lon !== undefined || f.properties.deleted))) {
      return null;
    }
    if (lyr._repoPreset.count === undefined || feats.length === lyr._repoPreset.count) {
      return lyr._repoPreset.path;
    }
    return null;
  }
  // Backward-compat detection for already-loaded built-in reference layers
  const nm = String(lyr.name || '').trim().toLowerCase();
  const feats = Array.isArray(lyr.features) ? lyr.features : [];
  if (feats.some((f) => f && f.properties && (f.properties._lbl_lon !== undefined || f.properties.deleted))) {
    return null;
  }
  if (nm === 'province' && feats.length === 77) return './province.json';
  if (nm === 'index_l7018' && feats.length === 830) return './index_l7018.json';
  return null;
}

function buildDehydratedProjectSnapshot(p) {
  if (!p || typeof p !== 'object') return { project: p, dehydratedCount: 0 };
  let dehydratedCount = 0;
  const layers = (p.layers || []).map((lyr) => {
    const presetPath = detectUntouchedPresetPath(lyr);
    if (presetPath) {
      dehydratedCount++;
      return {
        ...lyr,
        _dehydratedPresetPath: presetPath,
        _repoPreset: lyr._repoPreset || { path: presetPath, count: (lyr.features || []).length },
        features: []
      };
    }
    return lyr;
  });
  return { project: { ...p, layers }, dehydratedCount };
}

function buildDehydratedStoreSnapshot(srcStore) {
  if (!srcStore || !Array.isArray(srcStore.projects)) return srcStore;
  let dehydratedCount = 0;
  const projects = srcStore.projects.map((p) => {
    const res = buildDehydratedProjectSnapshot(p);
    dehydratedCount += res.dehydratedCount;
    return res.project;
  });
  return { ...srcStore, projects, _dehydratedCount: dehydratedCount };
}

async function loadPresetFeaturesCached(relPath, utmZone) {
  const zone = Number(utmZone) === 48 ? 48 : 47;
  const key = `${relPath}|${zone}`;
  if (repoPresetFeatCache.has(key)) return repoPresetFeatCache.get(key);
  if (repoPresetLoadPromises.has(key)) return repoPresetLoadPromises.get(key);

  const task = (async () => {
    const busyId = beginMapBusy('preset-load');
    try {
      // Offload heavy JSON parse + geometry normalization (e.g. 6.4 MB province.json) to GIS Web Worker when available
      if (window.TGISSpatialIndex && typeof window.TGISSpatialIndex.canUseWorker === 'function' && window.TGISSpatialIndex.canUseWorker()) {
        try {
          const absUrl = new URL(relPath, window.location.href).href;
          const workerFeats = await window.TGISSpatialIndex.runGisWorkerTask('preset', 'fetchAndNormalizeGeoJson', [absUrl, zone]);
          if (Array.isArray(workerFeats)) {
            repoPresetFeatCache.set(key, workerFeats);
            return workerFeats;
          }
        } catch (_) {
          // Graceful fallback to chunked main-thread parse below (e.g. file:// runtime)
        }
      }

      const resp = await fetch(relPath);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const rawFeats = Array.isArray(json.features) ? json.features : [];
      const normFeats = [];
      let sliceStart = performance.now();
      for (let i = 0; i < rawFeats.length; i++) {
        const rf = rawFeats[i];
        if (rf && rf.geometry) {
          const mp = normalizeGeometry(rf.geometry, zone);
          if (mp) {
            const props = { ...(rf.properties || {}) };
            if (!props.uid) props.uid = 'ref_' + i;
            props.deleted = false;
            normFeats.push({ type: 'Feature', properties: props, geometry: mp });
          }
        }
        if ((i & 31) === 31 && (performance.now() - sliceStart) > 12) {
          await new Promise((r) => setTimeout(r, 0));
          sliceStart = performance.now();
        }
      }
      repoPresetFeatCache.set(key, normFeats);
      return normFeats;
    } finally {
      repoPresetLoadPromises.delete(key);
      endMapBusy(busyId);
    }
  })();

  repoPresetLoadPromises.set(key, task);
  return task;
}

async function rehydratePresetLayers(targetStore) {
  if (!targetStore || !Array.isArray(targetStore.projects)) return;
  const zone = targetStore.utmZone || 47;
  const busyId = beginMapBusy('preset-rehydrate');
  try {
    for (const p of targetStore.projects) {
      for (const lyr of (p.layers || [])) {
        const presetPath = lyr._dehydratedPresetPath;
        if (presetPath && (!Array.isArray(lyr.features) || lyr.features.length === 0)) {
          try {
            const feats = await loadPresetFeaturesCached(presetPath, zone);
            // Shallow-clone feature objects so each project has independent properties
            lyr.features = feats.map((f) => ({
              type: 'Feature',
              properties: { ...f.properties },
              geometry: f.geometry
            }));
            lyr._repoPreset = { path: presetPath, count: lyr.features.length, loadedAt: Date.now() };
            delete lyr._dehydratedPresetPath;
          } catch (err) {
            console.warn('[TGIS] Could not rehydrate preset layer:', presetPath, err);
          }
        }
      }
    }
  } finally {
    endMapBusy(busyId);
  }
}

const workspaceIdbStore = (window.TGISStorage && typeof window.TGISStorage.createIdbStore === 'function')
  ? window.TGISStorage.createIdbStore({ dbName: IDB_NAME, storeName: IDB_STORE, version: 1, timeoutMs: 4000 })
  : null;

async function readStoreFromIdb() {
  if (!workspaceIdbStore) return null;
  return workspaceIdbStore.get(IDB_KEY);
}

let lastIdbSaveError = '';
let lastIdbSaveWarnAt = 0;

function writeStoreToIdb(snapshotObj) {
  const leanSnapshot = buildDehydratedStoreSnapshot(snapshotObj);
  if (leanSnapshot && typeof leanSnapshot === 'object') {
    const savedAt = Date.now();
    leanSnapshot._savedAt = savedAt;
    localStoreSavedAt = savedAt;
  }
  idbWriteChain = idbWriteChain.then(async () => {
    if (!workspaceIdbStore) {
      lastIdbSaveError = 'IndexedDB unavailable';
      return false;
    }
    const busyId = beginMapBusy('idb-save');
    try {
      const ok = await workspaceIdbStore.put(leanSnapshot, IDB_KEY);
      if (!ok) {
        lastIdbSaveError = workspaceIdbStore.getLastError() || 'IndexedDB write error';
        console.warn('[TGIS] IndexedDB save failed:', lastIdbSaveError);
        return false;
      }
      lastIdbSaveError = '';
      return true;
    } finally {
      endMapBusy(busyId);
    }
  });
  return idbWriteChain;
}

function normalizeLayer(lyr) {
  if (!lyr || typeof lyr !== 'object') return createDefaultLayer('Layer', []);
  if (!lyr.id) lyr.id = 'lyr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  if (!lyr.name) lyr.name = 'Untitled Layer';
  lyr.features = Array.isArray(lyr.features) ? lyr.features : [];
  if (lyr.visible === undefined) lyr.visible = true;
  if (!lyr.fieldSchema || typeof lyr.fieldSchema !== 'object') lyr.fieldSchema = {};
  if (!lyr.geometryType || (lyr.geometryType !== 'point' && lyr.geometryType !== 'line' && lyr.geometryType !== 'polygon')) {
    lyr.geometryType = window.TGISGeo ? window.TGISGeo.inferLayerGeomType(lyr.features, 'polygon') : 'polygon';
  }
  const gType = lyr.geometryType;
  const rawSym = (lyr.symbology && typeof lyr.symbology === 'object') ? lyr.symbology : {};
  const rawSingle = (rawSym.single && typeof rawSym.single === 'object') ? rawSym.single : {};
  const rawCat = (rawSym.categorized && typeof rawSym.categorized === 'object') ? rawSym.categorized : {};
  lyr.symbology = {
    mode: rawSym.mode === 'categorized' ? 'categorized' : 'single',
    single: {
      fillColor: '#2563eb',
      fillOpacity: gType === 'point' ? 0.85 : 0.35,
      strokeColor: gType === 'point' ? '#ffffff' : '#1e3a8a',
      strokeWidth: gType === 'line' ? 2.4 : 1.6,
      strokeDash: 'solid',
      lineCasing: false,
      lineCasingColor: '#ffffff',
      lineCasingWidth: 1.5,
      pointSize: 7,
      pointShape: 'circle',
      pointRotation: 0,
      ...rawSingle
    },
    categorized: {
      field: '',
      strokeWidth: 1.5,
      strokeDash: 'solid',
      lineCasing: false,
      lineCasingColor: '#ffffff',
      lineCasingWidth: 1.5,
      pointSize: 7,
      pointShape: 'circle',
      pointRotation: 0,
      categories: [],
      ...rawCat,
      categories: Array.isArray(rawCat.categories) ? rawCat.categories : []
    }
  };
  lyr.labels = {
    enabled: false,
    field: '',
    fontFamily: "'Inter', 'Sarabun', sans-serif",
    fontSize: 13,
    color: '#0f172a',
    haloColor: '#ffffff',
    haloWidth: 2.5,
    bold: true,
    italic: false,
    uppercase: false,
    opacity: 1,
    prefix: '',
    suffix: '',
    bgEnabled: false,
    bgColor: '#ffffff',
    bgBorderColor: '#cbd5e1',
    bgOpacity: 0.88,
    bgPadding: 4,
    bgRadius: 4,
    rotation: 0,
    offsetX: 0,
    offsetY: 0,
    align: 'center',
    minZoom: 0,
    autoHide: true,
    avoidOverlap: false,
    ...(lyr.labels && typeof lyr.labels === 'object' ? lyr.labels : {})
  };
  lyr.group = String(lyr.group || '').trim();
  return lyr;
}

function normalizeProject(p) {
  if (!p || typeof p !== 'object') return createProject('Main Project');
  if (!p.id) p.id = 'proj_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  if (!p.name) p.name = 'TGIS Project';
  if (!p.reportDate) p.reportDate = new Date().toISOString().slice(0, 10);
  if (!Number.isFinite(Number(p.dmsStepDeg)) || Number(p.dmsStepDeg) <= 0) p.dmsStepDeg = 0.5;
  p.layers = Array.isArray(p.layers) ? p.layers.map((lyr) => normalizeLayer(lyr)) : [];
  if (p.layers.length && !p.layers.some((l) => l.id === p.activeLayerId)) {
    p.activeLayerId = p.layers[0].id;
  } else if (!p.layers.length) {
    p.activeLayerId = null;
  }
  if (p.mapView && Number.isFinite(p.mapView.k) && Number.isFinite(p.mapView.tx) && Number.isFinite(p.mapView.ty)) {
    p.mapView = { tx: Number(p.mapView.tx), ty: Number(p.mapView.ty), k: Math.min(2000000, Math.max(0.25, Number(p.mapView.k))) };
  } else {
    p.mapView = null;
  }
  p.groupStates = (p.groupStates && typeof p.groupStates === 'object') ? p.groupStates : {};
  p.layerGroups = Array.isArray(p.layerGroups) ? p.layerGroups.map((g) => String(g || '').trim()).filter(Boolean) : [];
  const legacyCloudFileId = (p.cloud && typeof p.cloud === 'object' && p.cloud.fileId)
    ? String(p.cloud.fileId).trim()
    : '';
  p.projectDriveFileId = typeof p.projectDriveFileId === 'string'
    ? p.projectDriveFileId.trim()
    : (p.projectDriveFileId ? String(p.projectDriveFileId).trim() : '');
  if (!p.projectDriveFileId && legacyCloudFileId) {
    p.projectDriveFileId = legacyCloudFileId;
  }
  if (p.cloud && typeof p.cloud === 'object') {
    if (!p.cloud.fileId && p.projectDriveFileId) p.cloud.fileId = p.projectDriveFileId;
  } else {
    p.cloud = p.projectDriveFileId ? { provider: 'gdrive', fileId: p.projectDriveFileId } : null;
  }
  p.pageConfig = { preset: 'a4_portrait', w: 830, h: 1170, margin: 48, ...(p.pageConfig || {}) };
  p.reportMapView = { zoom: 1, panX: 0, panY: 0, ...(p.reportMapView || {}) };
  p.basemap = { enabled: false, opacity: 0.65, ...(p.basemap || {}) };
  p.reportOptions = { showDmsGrid: true, gridEdges: { left: true, bottom: true, top: false, right: false }, dmsOffset: 18, fscale: 1.15, fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif", ...(p.reportOptions || {}) };
  if (p.reportOptions.gridEdges === undefined) p.reportOptions.gridEdges = { left: true, bottom: true, top: false, right: false };
  if (p.reportOptions.dmsOffset === undefined) p.reportOptions.dmsOffset = 18;
  if (!Array.isArray(p.layoutElements) || !p.layoutElements.length) {
    p.layoutElements = createDefaultLayoutElements(p.pageConfig.w, p.pageConfig.h, p.pageConfig.margin);
  } else {
    p.layoutElements.forEach((el) => {
      if (el.label === 'กล่องหัวข้อรายงาน') el.label = 'Report Title Box';
      if (el.label === 'กล่อง Legend') el.label = 'Legend Box';
      if (Array.isArray(el.items)) {
        el.items.forEach((it) => {
          if (it.text === 'พื้นที่ดำเนินการ ({total} km²)') it.text = 'Operation Area ({total} km²)';
        });
      }
    });
  }
  return p;
}

function normalizeLoadedStore(parsed) {
  if (!parsed || !Array.isArray(parsed.projects) || !parsed.projects.length) {
    return defaultRootStore();
  }
  parsed.projects = parsed.projects.map((p) => normalizeProject(p));
  return {
    activePage: parsed.activePage === 'layout' ? 'layout' : 'map',
    activeProjectId: parsed.projects.some((p) => p.id === parsed.activeProjectId) ? parsed.activeProjectId : parsed.projects[0].id,
    utmZone: Number(parsed.utmZone) === 48 ? 48 : 47,
    projects: parsed.projects
  };
}

let store = loadStore();
let undoStack = [];
let layoutDirty = true;
let idbHydrated = false;
let idbPendingSave = false;

// Map interactive state
const MAX_SAFE_MAP_K = 2000000;
let mapMode = 'select'; // 'select' | 'create' | 'edit'
let drawShape = 'poly'; // 'poly' | 'rect2' | 'rect3' | 'circle' | 'line' | 'extend' | 'point' | 'copy'
let editTool = 'vertex'; // 'vertex' | 'move' | 'reshape' | 'move_label'
let multiSelectEnabled = false;
let selectedFeatureRef = null; // primary { layerId, uid }
let selectedFeatureRefs = []; // multi-selection [{ layerId, uid }, ...]
let selectedVertex = null; // [partIdx, ringIdx, vtxIdx]
let lineExtendTarget = null; // { layerId, uid, partIdx, end: 'start' | 'end' }
let draftPoints = [];
let hoverPoint = null;
let snapEnabled = true;
// iPad / Apple Pencil adaptive input state (PC mouse stays 100% unchanged)
let stylusInputMode = 'pencil'; // 'pencil' (Pencil draws, Touch pans/zooms) | 'touch' (Finger Draw enabled)
let penFreehandEnabled = false;
let hasSeenTouchOrPen = false;
let lastMapPointerType = 'mouse'; // 'mouse' | 'pen' | 'touch'
let touchAimPoint = null; // Parked aim { coord, snapped, kind, rawLl } for Touch Draw "Add Pt"
let activePenPointerId = null;
let lastPenSeenAt = 0;
const PALM_REJECT_MS = 280;

function isTouchPenUiActive() {
  try {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      return true;
    }
  } catch (_) {}
  // On hybrid Windows 2-in-1 devices (primary pointer: fine), only show touch/pen dock
  // while touch or pen is actively used; revert cleanly when mouse is used.
  return Boolean(hasSeenTouchOrPen && lastMapPointerType !== 'mouse');
}

let mapView = { tx: 60, ty: 50, k: 1 };
let mapViewSaveTimer = null;
function loadMapViewMapFromLs() {
  try {
    const raw = localStorage.getItem(MAPVIEW_LS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (_) { return {}; }
}
function syncMapViewToProject(immediate) {
  try {
    const p = currentProject();
    if (!p) return;
    const snap = {
      tx: +mapView.tx.toFixed(4),
      ty: +mapView.ty.toFixed(4),
      k: +mapView.k.toFixed(6)
    };
    p.mapView = snap;
    const writeLs = () => {
      try {
        const all = loadMapViewMapFromLs();
        all[p.id] = snap;
        localStorage.setItem(MAPVIEW_LS_KEY, JSON.stringify(all));
      } catch (_) {}
    };
    if (immediate) {
      if (mapViewSaveTimer) { clearTimeout(mapViewSaveTimer); mapViewSaveTimer = null; }
      writeLs();
    } else {
      if (mapViewSaveTimer) clearTimeout(mapViewSaveTimer);
      mapViewSaveTimer = setTimeout(() => {
        mapViewSaveTimer = null;
        writeLs();
      }, 120);
    }
  } catch (_) {}
}
function restoreMapViewFromProject(projData) {
  if (!projData) return false;
  const lsAll = loadMapViewMapFromLs();
  const cand = (lsAll && lsAll[projData.id]) || projData.mapView;
  if (cand && Number.isFinite(cand.k) && Number.isFinite(cand.tx) && Number.isFinite(cand.ty)) {
    mapView = {
      tx: Number(cand.tx),
      ty: Number(cand.ty),
      k: Math.min(MAX_SAFE_MAP_K, Math.max(0.25, Number(cand.k)))
    };
    return true;
  }
  return false;
}
let measureActive = false;
let measureMode = 'distance'; // 'distance' | 'area'
let measurePoints = [];
let searchTargetPin = null; // { lon, lat, label }
let updateMeasureBarUI = () => {};

function isFeatureSelected(layerId, uid) {
  if (selectedFeatureRef && selectedFeatureRef.layerId === layerId && selectedFeatureRef.uid === uid) return true;
  return selectedFeatureRefs.some((r) => r.layerId === layerId && r.uid === uid);
}

function clearAllMapSelection() {
  selectedFeatureRef = null;
  selectedFeatureRefs = [];
  selectedVertex = null;
}

function setSingleSelection(layerId, uid) {
  selectedFeatureRef = { layerId, uid };
  selectedFeatureRefs = [{ layerId, uid }];
  selectedVertex = null;
}

function toggleMultiSelection(layerId, uid) {
  const idx = selectedFeatureRefs.findIndex((r) => r.layerId === layerId && r.uid === uid);
  if (idx >= 0) {
    selectedFeatureRefs.splice(idx, 1);
    if (selectedFeatureRef && selectedFeatureRef.layerId === layerId && selectedFeatureRef.uid === uid) {
      selectedFeatureRef = selectedFeatureRefs.length ? selectedFeatureRefs[selectedFeatureRefs.length - 1] : null;
    }
  } else {
    const ref = { layerId, uid };
    selectedFeatureRefs.push(ref);
    selectedFeatureRef = ref;
  }
  selectedVertex = null;
}

// Report interactive state
let reportInteractionMode = 'map'; // 'map' | 'box'
let selectedElementId = null;
let showLayoutGuides = true;
let activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: '' };

// Attribute Table Modal state
let attrModalLayerId = null;
let attrSearchQuery = '';
let attrSortKey = null;
let attrSortDir = 1;
let attrCheckedUids = new Set();
let attrCheckedOnly = false;

// Pointer tracking (touch pointers isolated from pen/mouse to prevent palm-induced pinch)
const mapPointers = new Map();
const mapTouchPointers = new Map();
let activeMapPointer = null;
let mapDrag = null;
const repPointers = new Map();
let repDrag = null;

function currentProject() {
  let found = store.projects.find((p) => p.id === store.activeProjectId);
  if (!found) {
    found = store.projects[0] || createProject('Main Project');
    if (!store.projects.length) store.projects.push(found);
    store.activeProjectId = found.id;
  }
  if (found.layers.length && !found.layers.some((l) => l.id === found.activeLayerId)) {
    found.activeLayerId = found.layers[0].id;
  }
  if (!found.layers.length) {
    found.activeLayerId = null;
  }
  return found;
}

function activeLayer(proj) {
  const p = proj || currentProject();
  return p.layers.find((l) => l.id === p.activeLayerId) || p.layers[0] || null;
}

function liveFeatures(layer) {
  if (!layer || !Array.isArray(layer.features)) return [];
  return layer.features.filter((f) => !(f.properties && f.properties.deleted));
}

function loadStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultRootStore();
    return normalizeLoadedStore(JSON.parse(raw));
  } catch (err) {
    console.error('Failed to load store:', err);
    return defaultRootStore();
  }
}

function handleIdbSaveOutcome(ok) {
  if (ok) {
    lastIdbSaveWarnAt = 0;
    return;
  }
  idbPendingSave = true;
  const now = Date.now();
  if (now - lastIdbSaveWarnAt > 10000 && typeof showStatus === 'function') {
    lastIdbSaveWarnAt = now;
    const reason = lastIdbSaveError ? ` (${lastIdbSaveError})` : '';
    showStatus(`Auto-save failed${reason}. Please export a backup JSON.`, true);
  }
}

function saveStore(immediate) {
  if (typeof refreshLayerCloudBadges === 'function') refreshLayerCloudBadges();
  if (typeof refreshProjectCloudStatusUI === 'function') refreshProjectCloudStatusUI();
  if (typeof window.__tgisCatalogSyncSaveBar === 'function') window.__tgisCatalogSyncSaveBar();
  // Prevent overwriting existing IndexedDB workspace with blank defaultRootStore() before initial hydration completes
  if (!idbHydrated) return;
  // Primary: High-capacity IndexedDB (supports hundreds of MB on iPad Safari/PWA)
  // Avoid synchronous JSON.stringify(store) to localStorage on every interaction —
  // datasets like province.json (>5MB) exceed localStorage quota and freeze the UI thread.
  idbPendingSave = true;
  if (idbSaveTimer) clearTimeout(idbSaveTimer);
  if (immediate) {
    idbSaveTimer = null;
    idbPendingSave = false;
    writeStoreToIdb(store).then(handleIdbSaveOutcome);
    return;
  }
  idbSaveTimer = setTimeout(() => {
    idbSaveTimer = null;
    idbPendingSave = false;
    writeStoreToIdb(store).then(handleIdbSaveOutcome);
  }, 320);
}

function flushPendingSave() {
  if (!idbHydrated) return;
  syncMapViewToProject(true);
  if (isNavigatingAway) return;
  if (idbPendingSave) {
    saveStore(true);
  }
}

async function flushStoreForNavigation() {
  if (!idbHydrated) return;
  isNavigatingAway = true;
  syncMapViewToProject(true);
  if (idbSaveTimer) {
    clearTimeout(idbSaveTimer);
    idbSaveTimer = null;
  }
  if (idbPendingSave) {
    idbPendingSave = false;
    const ok = await writeStoreToIdb(store);
    handleIdbSaveOutcome(ok);
  } else {
    await idbWriteChain.catch(() => false);
  }
}

if (window.TGISPlatform && typeof window.TGISPlatform.registerBeforeNavigate === 'function') {
  window.TGISPlatform.registerBeforeNavigate(flushStoreForNavigation);
}

window.addEventListener('pagehide', flushPendingSave);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushPendingSave();
});

// Lightweight, memory-safe Undo Stack (avoids cloning 6.5MB untouched reference layers)
function pushUndo(opts) {
  const proj = currentProject();
  const o = opts || {};
  if (o.kind === 'layout') {
    undoStack.push({
      projectId: proj.id,
      kind: 'layout',
      layoutElements: JSON.parse(JSON.stringify(proj.layoutElements || []))
    });
  } else if (o.kind === 'layout-view') {
    undoStack.push({
      projectId: proj.id,
      kind: 'layout-view',
      reportMapView: JSON.parse(JSON.stringify(proj.reportMapView || { zoom: 1, panX: 0, panY: 0 }))
    });
  } else if (o.kind === 'layer-edit' && o.layer) {
    if (o.layer._repoPreset) o.layer._repoPresetDirty = true;
    invalidateLayerSpatialIndex(o.layer);
    undoStack.push({
      projectId: proj.id,
      kind: 'layer-edit',
      layerId: o.layer.id,
      layerJson: JSON.stringify(o.layer)
    });
  } else if (o.kind === 'layer-add' && o.layerId) {
    undoStack.push({
      projectId: proj.id,
      kind: 'layer-add',
      layerId: o.layerId,
      prevActiveLayerId: o.prevActiveLayerId !== undefined ? o.prevActiveLayerId : proj.activeLayerId
    });
  } else if (o.kind === 'layer-del' && o.layer) {
    undoStack.push({
      projectId: proj.id,
      kind: 'layer-del',
      index: o.index,
      layer: o.layer,
      prevActiveLayerId: o.prevActiveLayerId !== undefined ? o.prevActiveLayerId : proj.activeLayerId
    });
  } else if (o.kind === 'layer-swap') {
    undoStack.push({
      projectId: proj.id,
      kind: 'layer-swap',
      i: o.i,
      j: o.j
    });
  } else if (o.kind === 'layer-meta') {
    undoStack.push({
      projectId: proj.id,
      kind: 'layer-meta',
      order: (proj.layers || []).map((l) => ({ id: l.id, group: l.group || '' })),
      layerGroups: [...(proj.layerGroups || [])],
      groupStates: JSON.parse(JSON.stringify(proj.groupStates || {})),
      activeLayerId: proj.activeLayerId
    });
  } else if (o.kind === 'group-del' && Array.isArray(o.removed)) {
    undoStack.push({
      projectId: proj.id,
      kind: 'group-del',
      removed: o.removed,
      layerGroups: [...(proj.layerGroups || [])],
      groupStates: JSON.parse(JSON.stringify(proj.groupStates || {})),
      prevActiveLayerId: o.prevActiveLayerId !== undefined ? o.prevActiveLayerId : proj.activeLayerId
    });
  } else if (o.kind === 'layer-batch-add' && Array.isArray(o.layerIds)) {
    undoStack.push({
      projectId: proj.id,
      kind: 'layer-batch-add',
      layerIds: [...o.layerIds],
      prevLayerGroups: o.prevLayerGroups ? [...o.prevLayerGroups] : [...(proj.layerGroups || [])],
      prevActiveLayerId: o.prevActiveLayerId !== undefined ? o.prevActiveLayerId : proj.activeLayerId
    });
  } else if (o.kind === 'feature-edit' && o.layerId && o.uid && o.featureJson) {
    undoStack.push({
      projectId: proj.id,
      kind: 'feature-edit',
      layerId: o.layerId,
      uid: o.uid,
      featureJson: o.featureJson
    });
  } else {
    undoStack.push({
      projectId: proj.id,
      kind: 'full',
      dataJson: JSON.stringify({
        layers: proj.layers,
        layoutElements: proj.layoutElements
      })
    });
  }
  // Keep up to 25 lightweight entries; cap heavy 'full' entries to 6 to avoid iPad Safari OOM
  if (undoStack.length > 25) undoStack.shift();
  let fullCount = 0;
  for (let idx = undoStack.length - 1; idx >= 0; idx--) {
    if (undoStack[idx].kind === 'full') {
      fullCount++;
      if (fullCount > 6) undoStack.splice(idx, 1);
    }
  }
}

let statusBannerTimer = null;
function showStatus(text, isError) {
  const banner = document.getElementById('status-banner');
  const label = document.getElementById('status-text');
  label.textContent = text;
  label.style.color = isError ? 'var(--danger)' : 'var(--fg-main)';
  banner.classList.remove('hidden');
  if (statusBannerTimer) clearTimeout(statusBannerTimer);
  statusBannerTimer = setTimeout(() => {
    banner.classList.add('hidden');
  }, isError ? 5500 : 2800);
}

function hideStatus() {
  if (statusBannerTimer) {
    clearTimeout(statusBannerTimer);
    statusBannerTimer = null;
  }
  document.getElementById('status-banner').classList.add('hidden');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeCssColor(val, fallback) {
  const fb = fallback || '#2563eb';
  const s = String(val ?? '').trim();
  if (!s || s.length > 64) return fb;
  if (s === 'none' || s === 'transparent') return s;
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return s;
  if (/^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%\s,/+-]+\)$/.test(s)) return s;
  if (/^var\(--[a-zA-Z0-9_-]+\)$/.test(s)) return s;
  if (/^[a-zA-Z]{3,20}$/.test(s)) return s;
  return fb;
}

function sanitizeNum(val, fallback, minVal, maxVal) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  let out = n;
  if (minVal !== undefined && out < minVal) out = minVal;
  if (maxVal !== undefined && out > maxVal) out = maxVal;
  return out;
}

function formatThaiDate(isoStr) {
  if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) return isoStr || '-';
  const [y, m, d] = isoStr.split('-').map(Number);
  const monthName = MONTHS_TH[(m - 1 + 12) % 12] || '';
  const beShort = String(y + 543).slice(-2);
  return `${d} ${monthName} ${beShort}`;
}

function getAreaDecimals(projData) {
  const p = projData || (typeof currentProject === 'function' ? currentProject() : null);
  const raw = p && p.areaDecimals !== undefined ? Number(p.areaDecimals) : 2;
  return Number.isFinite(raw) ? Math.max(0, Math.min(4, Math.round(raw))) : 2;
}

function formatNum(val, decimals) {
  const d = decimals !== undefined ? decimals : 2;
  return Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: d,
    maximumFractionDigits: d
  });
}


function parseDmsSpacingInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Support shorthand minutes/seconds like "5m", "10min", "30s"
  const mMin = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*(?:m|min|ลิปดา)$/i);
  if (mMin) {
    const val = Number(mMin[1]) / 60;
    return val > 0 ? val : null;
  }
  const mSec = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*(?:s|sec|ฟิลิปดา)$/i);
  if (mSec) {
    const val = Number(mSec[1]) / 3600;
    return val > 0 ? val : null;
  }
  // Support D°M'S" or D M S or D:M:S
  const parts = s.match(/[0-9]+(?:\.[0-9]+)?/g);
  if (parts && (/[°'"′″:mMsS]/.test(s) || parts.length > 1)) {
    const d = Number(parts[0] || 0);
    const m = Number(parts[1] || 0);
    const sec = Number(parts[2] || 0);
    const deg = d + m / 60 + sec / 3600;
    return deg > 0 ? deg : null;
  }
  const num = Number(s);
  return (!Number.isNaN(num) && num > 0) ? num : null;
}

function formatDms(degVal, axis) {
  const isLon = axis === 'lon';
  const hemi = isLon ? (degVal >= 0 ? 'E' : 'W') : (degVal >= 0 ? 'N' : 'S');
  const absVal = Math.abs(degVal);
  let d = Math.floor(absVal + 1e-7);
  const remMin = (absVal - d) * 60;
  let m = Math.floor(remMin + 1e-6);
  let s = Math.round((remMin - m) * 60);
  if (s >= 60) { s -= 60; m += 1; }
  if (m >= 60) { m -= 60; d += 1; }
  return `${d}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"${hemi}`;
}

// =====================================================================
// GEOMETRY CORE BRIDGE (DELEGATED TO js/geometry-core.js)
// =====================================================================
function utmToWgs84(easting, northing, zone) {
  return window.TGISGeo.utmToWgs84(easting, northing, zone);
}

function wgs84ToUtm(lon, lat, zone) {
  return window.TGISGeo.wgs84ToUtm(lon, lat, zone);
}

function layerGeomType(lyr) {
  if (!lyr) return 'polygon';
  if (lyr.geometryType === 'point' || lyr.geometryType === 'line' || lyr.geometryType === 'polygon') {
    return lyr.geometryType;
  }
  return window.TGISGeo.inferLayerGeomType(lyr.features, 'polygon');
}

function normalizeGeometry(geom, utmZone) {
  return window.TGISGeo.normalizeGeometry(geom, utmZone || store.utmZone || 47);
}

function syncUtmZoneUI() {
  const z = String(store.utmZone === 48 ? 48 : 47);
  const topSel = document.getElementById('utm-zone-select');
  const modSel = document.getElementById('modal-utm-zone-select');
  if (topSel) topSel.value = z;
  if (modSel) modSel.value = z;
}

function ringAreaSqKm(ring) {
  return window.TGISGeo.ringAreaSqKm(ring);
}

const featureMetricsCache = new WeakMap();

function getFeatureMetrics(feat) {
  if (!feat || !feat.geometry || !Array.isArray(feat.geometry.coordinates)) {
    return { minLon: Infinity, minLat: Infinity, maxLon: -Infinity, maxLat: -Infinity, areaSqKm: 0, lengthKm: 0, perimeterKm: 0, centroid: { lon: 0, lat: 0 } };
  }
  const sig = (feat.properties && feat.properties.updated) || '__init__';
  const cached = featureMetricsCache.get(feat);
  if (cached && cached.sig === sig) return cached;
  const entry = { sig, ...window.TGISGeo.computeFeatureMetrics(feat) };
  featureMetricsCache.set(feat, entry);
  return entry;
}

function featureAreaSqKm(feat) {
  return getFeatureMetrics(feat).areaSqKm;
}

function featureLengthKm(feat) {
  return getFeatureMetrics(feat).lengthKm;
}

function layerTotalSqKm(layer) {
  return liveFeatures(layer).reduce((sum, f) => sum + featureAreaSqKm(f), 0);
}



function sqKmToRai(sqKm) {
  return sqKm * 625;
}

function haversineKm(lon1, lat1, lon2, lat2) {
  return window.TGISGeo.haversineKm(lon1, lat1, lon2, lat2);
}

function featurePerimeterKm(feat) {
  return getFeatureMetrics(feat).perimeterKm;
}

function featureCentroidWgs84(feat) {
  return getFeatureMetrics(feat).centroid;
}
