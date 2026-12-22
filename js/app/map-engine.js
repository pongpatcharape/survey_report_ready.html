/* ============================================================================
 * TGIS App Module 2/6 — Symbology, Projection, Spatial Index, Map Canvas & Pointer Engine (js/app/map-engine.js)
 * ============================================================================ */
'use strict';

// =====================================================================
// LAYER SCHEMA & SYMBOLOGY HELPERS
// =====================================================================
const FIELD_TYPE_META = {
  text:     { label: 'Text',           short: 'Aa',   gpkg: 'TEXT' },
  integer:  { label: 'Integer (Long)', short: '123',  gpkg: 'INTEGER' },
  float:    { label: 'Float (Double)', short: '1.2',  gpkg: 'REAL' },
  date:     { label: 'Date',           short: 'Date', gpkg: 'DATE' },
  dropdown: { label: 'Dropdown List',  short: 'List', gpkg: 'TEXT' }
};

function getLayerPropertyKeys(layer) {
  const keys = new Set();
  if (layer && layer.fieldSchema && typeof layer.fieldSchema === 'object') {
    Object.keys(layer.fieldSchema).forEach((k) => {
      if (k !== 'uid' && k !== 'deleted' && k !== 'updated') keys.add(k);
    });
  }
  liveFeatures(layer).forEach((f) => {
    const p = (f && f.properties) || {};
    Object.keys(p).forEach((k) => {
      if (k !== 'uid' && k !== 'deleted' && k !== 'updated') {
        keys.add(k);
      }
    });
  });
  const all = Array.from(keys);
  if (layer && Array.isArray(layer._columnOrder) && layer._columnOrder.length) {
    const ordered = [];
    const seen = new Set();
    layer._columnOrder.forEach((k) => {
      if (keys.has(k) && !seen.has(k)) {
        ordered.push(k);
        seen.add(k);
      }
    });
    all.forEach((k) => {
      if (!seen.has(k)) ordered.push(k);
    });
    return ordered;
  }
  return all;
}

function parseDropdownOptionsInput(rawStr) {
  const parts = String(rawStr || '').split(/[,;\r\n]+/);
  const seen = new Set();
  const out = [];
  parts.forEach((p) => {
    const s = p.trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  });
  return out;
}

function getFieldSchema(layer, colName) {
  const raw = layer && layer.fieldSchema && layer.fieldSchema[colName];
  if (!raw || typeof raw !== 'object') {
    return { type: 'text', options: [] };
  }
  const type = FIELD_TYPE_META[raw.type] ? raw.type : 'text';
  const options = Array.isArray(raw.options)
    ? raw.options.map((v) => String(v).trim()).filter(Boolean)
    : [];
  return { type, options };
}

function setFieldSchema(layer, colName, type, options) {
  if (!layer || !colName) return;
  if (!layer.fieldSchema || typeof layer.fieldSchema !== 'object') {
    layer.fieldSchema = {};
  }
  const safeType = FIELD_TYPE_META[type] ? type : 'text';
  const entry = { type: safeType };
  if (safeType === 'dropdown') {
    entry.options = Array.isArray(options)
      ? options.map((v) => String(v).trim()).filter(Boolean)
      : parseDropdownOptionsInput(options);
  }
  layer.fieldSchema[colName] = entry;
}

function coerceFieldValue(rawVal, schema) {
  if (rawVal === null) return null;
  if (rawVal === undefined) return '';
  const type = (schema && schema.type) || 'text';
  const s = String(rawVal);
  const trimmed = s.trim();
  if (type === 'integer') {
    if (trimmed === '') return null;
    const n = Number(trimmed.replace(/,/g, ''));
    return isFinite(n) ? Math.round(n) : null;
  }
  if (type === 'float') {
    if (trimmed === '') return null;
    const n = Number(trimmed.replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }
  if (type === 'date') {
    if (trimmed === '') return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const d = new Date(trimmed);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    return trimmed;
  }
  return s;
}

function inferFieldTypeFromFeatures(feats, colName) {
  let hasVal = false;
  let allInt = true;
  let allNum = true;
  let allDate = true;
  for (let i = 0; i < feats.length; i++) {
    const v = feats[i].properties ? feats[i].properties[colName] : undefined;
    if (v === undefined || v === null || v === '') continue;
    hasVal = true;
    const s = String(v).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) allDate = false;
    // Preserve leading-zero codes like "04844" as text
    const hasLeadingZeroCode = typeof v === 'string' && /^0\d+$/.test(s);
    const n = Number(s);
    if (hasLeadingZeroCode || typeof v === 'boolean' || !isFinite(n)) {
      allNum = false;
      allInt = false;
    } else if (!Number.isInteger(n) || s.includes('.')) {
      allInt = false;
    }
  }
  if (!hasVal) return 'text';
  if (allDate) return 'date';
  if (allInt) return 'integer';
  if (allNum) return 'float';
  return 'text';
}

function renderTypedFieldControlHtml(attrName, attrExtra, colName, val, schema, catField, catOptions) {
  const s = schema || { type: 'text', options: [] };
  const strVal = val === undefined || val === null ? '' : String(val);

  if (s.type === 'dropdown') {
    const opts = s.options || [];
    const hasCur = strVal !== '' && opts.some((o) => String(o) === strVal);
    return `<select ${attrName}="${escapeXml(colName)}" ${attrExtra}>
      <option value="" ${strVal === '' ? 'selected' : ''}>— Select —</option>
      ${opts.map((o) => `<option value="${escapeXml(o)}" ${strVal === String(o) ? 'selected' : ''}>${escapeXml(o)}</option>`).join('')}
      ${strVal !== '' && !hasCur ? `<option value="${escapeXml(strVal)}" selected>${escapeXml(strVal)}</option>` : ''}
    </select>`;
  }

  if (catField && colName === catField && catOptions && catOptions.length) {
    return `<select ${attrName}="${escapeXml(colName)}" ${attrExtra}>
      ${catOptions.map((c) => `<option value="${escapeXml(c.value)}" ${strVal === String(c.value) ? 'selected' : ''}>${escapeXml(c.label || c.value)} (${escapeXml(c.value)})</option>`).join('')}
      ${!catOptions.some((c) => String(c.value) === strVal) ? `<option value="${escapeXml(strVal)}" selected>${escapeXml(strVal)}</option>` : ''}
    </select>`;
  }

  if (s.type === 'date') {
    const dateVal = /^\d{4}-\d{2}-\d{2}$/.test(strVal) ? strVal : '';
    return `<input type="date" ${attrName}="${escapeXml(colName)}" ${attrExtra} value="${escapeXml(dateVal)}">`;
  }

  if (s.type === 'integer') {
    return `<input type="number" step="1" inputmode="numeric" ${attrName}="${escapeXml(colName)}" ${attrExtra} value="${escapeXml(strVal)}">`;
  }

  if (s.type === 'float') {
    return `<input type="number" step="any" inputmode="decimal" ${attrName}="${escapeXml(colName)}" ${attrExtra} value="${escapeXml(strVal)}">`;
  }

  return `<input type="text" ${attrName}="${escapeXml(colName)}" ${attrExtra} value="${escapeXml(strVal)}">`;
}

function classifyLayerValues(layer, fieldKey, replaceExisting) {
  const field = fieldKey || layer.symbology.categorized.field;
  if (!field) return 0;
  const uniqueVals = new Set();
  liveFeatures(layer).forEach((f) => {
    const raw = f.properties ? f.properties[field] : undefined;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      uniqueVals.add(String(raw).trim());
    }
  });

  const existing = replaceExisting ? [] : [...(layer.symbology.categorized.categories || [])];
  const seen = new Set(existing.map((c) => String(c.value)));
  let idx = existing.length;

  uniqueVals.forEach((val) => {
    if (!seen.has(val)) {
      seen.add(val);
      existing.push({
        value: val,
        label: val,
        visible: true,
        fillColor: CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length],
        fillOpacity: 0.68,
        strokeColor: '#0f172a'
      });
      idx += 1;
    }
  });

  layer.symbology.categorized.categories = existing;
  return uniqueVals.size;
}

function getFeatureRenderStyle(layer, feat) {
  const sym = layer.symbology || { mode: 'single', single: {} };
  if (sym.mode === 'categorized' && sym.categorized && sym.categorized.field) {
    const c = sym.categorized;
    const field = c.field;
    const rawVal = feat.properties ? feat.properties[field] : '';
    const valStr = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
    const cat = (c.categories || []).find((it) => String(it.value) === valStr);
    const sharedCat = {
      strokeWidth: c.strokeWidth !== undefined ? Number(c.strokeWidth) : 1.5,
      strokeDash: c.strokeDash || 'solid',
      lineCasing: Boolean(c.lineCasing),
      lineCasingColor: c.lineCasingColor || '#ffffff',
      lineCasingWidth: c.lineCasingWidth !== undefined ? Number(c.lineCasingWidth) : 1.5,
      pointSize: c.pointSize !== undefined ? Number(c.pointSize) : 7,
      pointShape: c.pointShape || 'circle',
      pointRotation: c.pointRotation !== undefined ? Number(c.pointRotation) : 0
    };
    if (cat) {
      if (cat.visible === false) return { hidden: true };
      return {
        hidden: false,
        fillColor: cat.fillColor || '#2563eb',
        fillOpacity: cat.fillOpacity !== undefined ? Number(cat.fillOpacity) : 0.68,
        strokeColor: cat.strokeColor || '#0f172a',
        ...sharedCat
      };
    }
    // Unmatched feature in categorized mode
    return {
      hidden: false,
      fillColor: '#94a3b8',
      fillOpacity: 0.25,
      strokeColor: '#475569',
      ...sharedCat
    };
  }

  const s = sym.single || {};
  return {
    hidden: false,
    fillColor: s.fillColor || '#2563eb',
    fillOpacity: s.fillOpacity !== undefined ? Number(s.fillOpacity) : 0.35,
    strokeColor: s.strokeColor || '#1e3a8a',
    strokeWidth: s.strokeWidth !== undefined ? Number(s.strokeWidth) : 1.6,
    strokeDash: s.strokeDash || 'solid',
    lineCasing: Boolean(s.lineCasing),
    lineCasingColor: s.lineCasingColor || '#ffffff',
    lineCasingWidth: s.lineCasingWidth !== undefined ? Number(s.lineCasingWidth) : 1.5,
    pointSize: s.pointSize !== undefined ? Number(s.pointSize) : 7,
    pointShape: s.pointShape || 'circle',
    pointRotation: s.pointRotation !== undefined ? Number(s.pointRotation) : 0
  };
}

// =====================================================================
// PROJECTION & GEOMETRY HELPERS
// =====================================================================
function computeBoundsForLayers(layersList) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  (layersList || []).forEach((lyr) => {
    const feats = liveFeatures(lyr);
    for (let i = 0; i < feats.length; i++) {
      const m = getFeatureMetrics(feats[i]);
      if (isFinite(m.minLon)) {
        if (m.minLon < minLon) minLon = m.minLon;
        if (m.minLat < minLat) minLat = m.minLat;
        if (m.maxLon > maxLon) maxLon = m.maxLon;
        if (m.maxLat > maxLat) maxLat = m.maxLat;
      }
    }
  });

  if (!isFinite(minLon)) {
    return { minLon: 97.5, minLat: 6.0, maxLon: 105.5, maxLat: 20.2 };
  }
  const padLon = Math.max((maxLon - minLon) * 0.1, 0.02);
  const padLat = Math.max((maxLat - minLat) * 0.1, 0.02);
  return {
    minLon: minLon - padLon,
    minLat: minLat - padLat,
    maxLon: maxLon + padLon,
    maxLat: maxLat + padLat
  };
}

function getLockedProjectBaseBounds(projData) {
  if (projData && projData.baseBounds && isFinite(projData.baseBounds.minLon) && isFinite(projData.baseBounds.maxLon) && isFinite(projData.baseBounds.minLat) && isFinite(projData.baseBounds.maxLat)) {
    return projData.baseBounds;
  }
  const layers = (projData && projData.layers) || [];
  let hasAnyFeat = false;
  for (let i = 0; i < layers.length; i++) {
    if (liveFeatures(layers[i]).length > 0) { hasAnyFeat = true; break; }
  }
  const b = computeBoundsForLayers(layers);
  if (projData && hasAnyFeat) {
    projData.baseBounds = { minLon: b.minLon, minLat: b.minLat, maxLon: b.maxLon, maxLat: b.maxLat };
  }
  return b;
}

function getEditorProjection(projData) {
  const b = getLockedProjectBaseBounds(projData);
  const midLat = (b.minLat + b.maxLat) / 2;
  const cosLat = Math.cos(midLat * DEG2RAD);
  const spanLon = Math.max(b.maxLon - b.minLon, 0.02);
  const spanLat = Math.max(b.maxLat - b.minLat, 0.02);

  const sy = Math.min((720 * 0.78) / spanLat, (900 * 0.78) / (spanLon * cosLat));
  const sx = sy * cosLat;
  const cx = (b.minLon + b.maxLon) / 2;
  const cy = (b.minLat + b.maxLat) / 2;
  const x0 = cx - 450 / sx;
  const y0 = cy + 360 / sy;

  return {
    px: (lon) => (lon - x0) * sx,
    py: (lat) => (y0 - lat) * sy,
    toLon: (x) => x / sx + x0,
    toLat: (y) => y0 - y / sy
  };
}

const MAP_MAX_WEB_MERCATOR_Z = 23;
const MAP_FIT_MAX_WEB_MERCATOR_Z = 19;

function getMapMetersPerWorldUnit(projData, projArg) {
  const proj = projArg || getEditorProjection(projData);
  const b = getLockedProjectBaseBounds(projData);
  const midLon = (b.minLon + b.maxLon) / 2;
  const midLat = (b.minLat + b.maxLat) / 2;
  const dLon = 0.001;
  const dx = Math.abs(proj.px(midLon + dLon) - proj.px(midLon));
  const meters = dLon * DEG2RAD * EARTH_R * Math.cos(midLat * DEG2RAD);
  return dx > 1e-9 ? (meters / dx) : 1000;
}

function getMapZoomInfo(projData, projArg) {
  const proj = projArg || getEditorProjection(projData);
  const mPerWorld = getMapMetersPerWorldUnit(projData, proj);
  const b = getLockedProjectBaseBounds(projData);
  const midLat = (b.minLat + b.maxLat) / 2;
  const cosLat = Math.max(0.1, Math.cos(midLat * DEG2RAD));
  const z23MetersPerPx = (156543.033928 * cosLat) / Math.pow(2, MAP_MAX_WEB_MERCATOR_Z);
  const z19MetersPerPx = (156543.033928 * cosLat) / Math.pow(2, MAP_FIT_MAX_WEB_MERCATOR_Z);
  const maxK = Math.max(50, Math.min(typeof MAX_SAFE_MAP_K === 'number' ? MAX_SAFE_MAP_K : 2000000, mPerWorld / z23MetersPerPx));
  const fitMaxK = Math.max(40, Math.min(maxK, mPerWorld / z19MetersPerPx));
  const curMetersPerPx = mPerWorld / Math.max(1e-6, mapView.k);
  const approxZ = Math.max(0, Math.min(25, Math.log2((156543.033928 * cosLat) / Math.max(1e-6, curMetersPerPx))));
  return { mPerWorld, curMetersPerPx, approxZ, maxK, fitMaxK };
}

function getMaxMapK(projData) {
  return getMapZoomInfo(projData).maxK;
}

function getFitMaxMapK(projData) {
  return getMapZoomInfo(projData).fitMaxK;
}

function updateMapScaleBarHud(projData, projArg) {
  const bar = document.querySelector('.hud-scale-bar');
  if (!bar) return;
  const stage = document.getElementById('mapStage');
  const rect = stage ? stage.getBoundingClientRect() : null;
  const cssW = rect && rect.width > 10 ? rect.width : 900;
  const cssH = rect && rect.height > 10 ? rect.height : 720;
  const fitScale = Math.min(cssW / 900, cssH / 720) || 1;
  const info = getMapZoomInfo(projData, projArg);
  const metersPerCssPx = info.curMetersPerPx / fitScale;
  const targetMeters = metersPerCssPx * 84;
  const steps = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];
  let chosen = steps[steps.length - 1];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] >= targetMeters * 0.55) {
      chosen = steps[i];
      break;
    }
  }
  const barPx = Math.max(28, Math.min(130, Math.round(chosen / Math.max(1e-6, metersPerCssPx))));
  const distText = chosen >= 1000
    ? `${(chosen / 1000).toLocaleString('en-US')} km`
    : (chosen < 1 ? `${Math.round(chosen * 100)} cm` : `${chosen} m`);
  const ticksEl = bar.querySelector('.scale-ticks');
  const lblEl = bar.querySelector('span');
  if (ticksEl) ticksEl.style.width = `${barPx}px`;
  if (lblEl) lblEl.textContent = `${distText} · Z${info.approxZ.toFixed(1)}`;
}

function zoomToLayers(projData, layersList) {
  const b = computeBoundsForLayers(layersList);
  const proj = getEditorProjection(projData);
  const x1 = proj.px(b.minLon);
  const x2 = proj.px(b.maxLon);
  const y1 = proj.py(b.maxLat);
  const y2 = proj.py(b.minLat);
  const w = Math.max(1e-4, Math.abs(x2 - x1));
  const h = Math.max(1e-4, Math.abs(y2 - y1));
  const fitMax = getFitMaxMapK(projData);
  const k = Math.min(fitMax, Math.max(0.3, Math.min(820 / w, 640 / h)));
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  mapView = {
    k,
    tx: 450 - cx * k,
    ty: 360 - cy * k
  };
  syncMapViewToProject(false);
  renderMapPage();
}

function zoomToSpecificLayer(projData, layer) {
  zoomToLayers(projData, [layer]);
}

function getReportFrame(projData) {
  const pc = projData.pageConfig || { preset: 'a4_portrait', w: 830, h: 1170, margin: 48 };
  const pageW = Math.max(300, Number(pc.w) || 830);
  const pageH = Math.max(300, Number(pc.h) || 1170);
  const margin = Math.max(16, Math.min(240, Number(pc.margin) || 48));
  const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
  const fX = view.customFrameX !== undefined ? Number(view.customFrameX) : margin;
  const fY = view.customFrameY !== undefined ? Number(view.customFrameY) : margin;
  const frameW = view.customFrameW !== undefined ? Math.max(50, Number(view.customFrameW)) : Math.max(200, pageW - margin * 2);
  const frameH = view.customFrameH !== undefined ? Math.max(50, Number(view.customFrameH)) : Math.max(200, pageH - margin * 2);
  return {
    pageW,
    pageH,
    margin,
    fX,
    fY,
    frameW,
    frameH,
    frameCx: fX + frameW / 2,
    frameCy: fY + frameH / 2
  };
}

// Base projection for Layout Canvas (independent of zoom/pan so Path2D cache stays hot at 60fps)
function getReportBaseProjection(projData) {
  const b = getLockedProjectBaseBounds(projData);
  const fr = getReportFrame(projData);
  const midLat = (b.minLat + b.maxLat) / 2;
  const cosLat = Math.cos(midLat * DEG2RAD);
  const spanLon = Math.max(b.maxLon - b.minLon, 0.02);
  const spanLat = Math.max(b.maxLat - b.minLat, 0.02);

  const baseSy = Math.min((fr.frameH * 0.84) / spanLat, (fr.frameW * 0.84) / (spanLon * cosLat));
  const baseSx = baseSy * cosLat;
  const cx = (b.minLon + b.maxLon) / 2;
  const cy = (b.minLat + b.maxLat) / 2;

  return {
    px: (lon) => (lon - cx) * baseSx,
    py: (lat) => (cy - lat) * baseSy,
    toLon: (x) => x / baseSx + cx,
    toLat: (y) => cy - y / baseSy,
    sig: `rep_${cx.toFixed(5)}_${cy.toFixed(5)}_${baseSx.toFixed(4)}_${baseSy.toFixed(4)}`
  };
}

function getReportProjection(projData) {
  // Must share the EXACT same locked base bounds as getReportBaseProjection()
  // so DMS grid ticks, Layout basemap, and geodesic scale bar stay 100% aligned with vector layers!
  const b = getLockedProjectBaseBounds(projData);
  const fr = getReportFrame(projData);
  const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
  const zoom = Math.max(0.2, Math.min(25, Number(view.zoom) || 1));
  const panX = Number(view.panX) || 0;
  const panY = Number(view.panY) || 0;

  const midLat = (b.minLat + b.maxLat) / 2;
  const cosLat = Math.cos(midLat * DEG2RAD);
  const spanLon = Math.max(b.maxLon - b.minLon, 0.02);
  const spanLat = Math.max(b.maxLat - b.minLat, 0.02);

  const baseSy = Math.min((fr.frameH * 0.84) / spanLat, (fr.frameW * 0.84) / (spanLon * cosLat));
  const sy = baseSy * zoom;
  const sx = sy * cosLat;

  const cx = (b.minLon + b.maxLon) / 2;
  const cy = (b.minLat + b.maxLat) / 2;
  const centerX = fr.frameCx + panX;
  const centerY = fr.frameCy + panY;

  const x0 = cx - centerX / sx;
  const y0 = cy + centerY / sy;

  return {
    px: (lon) => (lon - x0) * sx,
    py: (lat) => (y0 - lat) * sy,
    toLon: (x) => x / sx + x0,
    toLat: (y) => y0 - y / sy
  };
}

function pointInRing(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const hit = ((yi > lat) !== (yj > lat)) &&
      (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

function getPointerHitTolerancePx(pointerType, kind) {
  const pt = pointerType || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse');
  if (kind === 'snap_vertex') {
    if (pt === 'pen') return 14;
    if (pt === 'touch') return 24;
    return 14;
  }
  if (kind === 'snap_edge') {
    if (pt === 'pen') return 11;
    if (pt === 'touch') return 20;
    return 14;
  }
  // Feature hit-test tolerance
  if (pt === 'pen') return 14;
  if (pt === 'touch') return 24;
  return 13;
}

function pointInFeature(feat, lon, lat, projArg, pointerType) {
  if (!feat || !feat.geometry || !Array.isArray(feat.geometry.coordinates)) return false;
  const kind = window.TGISGeo.geomKindOf(feat.geometry);
  const m = getFeatureMetrics(feat);
  const proj = projArg || getEditorProjection(currentProject());
  const tolPx = getPointerHitTolerancePx(pointerType, 'hit') / mapView.k;
  const px = proj.px(lon), py = proj.py(lat);

  if (kind === 'point') {
    const pts = feat.geometry.type === 'Point' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.hypot(proj.px(pts[i][0]) - px, proj.py(pts[i][1]) - py);
      if (d <= tolPx) return true;
    }
    return false;
  }

  if (kind === 'line') {
    const tolLon = Math.abs(proj.toLon(px + tolPx) - proj.toLon(px));
    const tolLat = Math.abs(proj.toLat(py - tolPx) - proj.toLat(py));
    if (lon < m.minLon - tolLon || lon > m.maxLon + tolLon || lat < m.minLat - tolLat || lat > m.maxLat + tolLat) return false;
    const lines = feat.geometry.type === 'LineString' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    const tolSq = tolPx * tolPx;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      for (let i = 1; i < line.length; i++) {
        const ax = proj.px(line[i - 1][0]), ay = proj.py(line[i - 1][1]);
        const bx = proj.px(line[i][0]), by = proj.py(line[i][1]);
        if (window.TGISGeo.pointToSegmentDistSq(px, py, ax, ay, bx, by) <= tolSq) return true;
      }
    }
    return false;
  }

  if (lon < m.minLon || lon > m.maxLon || lat < m.minLat || lat > m.maxLat) return false;
  const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
  return polys.some((poly) => {
    if (!poly.length) return false;
    if (!pointInRing(poly[0], lon, lat)) return false;
    for (let h = 1; h < poly.length; h++) {
      if (pointInRing(poly[h], lon, lat)) return false;
    }
    return true;
  });
}

function featureCentroidPx(feat, pxFn, pyFn) {
  const c = featureCentroidWgs84(feat);
  return [pxFn(c.lon), pyFn(c.lat)];
}

const layerSpatialIndexCache = new WeakMap();

function invalidateLayerSpatialIndex(lyr) {
  if (!lyr || typeof lyr !== 'object') return;
  lyr._spatialVer = (lyr._spatialVer || 0) + 1;
  layerSpatialIndexCache.delete(lyr);
}

function getLayerSpatialIndex(lyr) {
  if (!lyr || !window.TGISSpatialIndex) return null;
  const feats = liveFeatures(lyr);
  if (feats.length < 40) return null;
  const ver = lyr._spatialVer || 0;
  const cached = layerSpatialIndexCache.get(lyr);
  if (cached && cached.featsRef === lyr.features && cached.liveLen === feats.length && cached.ver === ver) {
    return cached;
  }
  const index = window.TGISSpatialIndex.createSpatialIndex(feats, (f) => getFeatureMetrics(f));
  const entry = { featsRef: lyr.features, liveLen: feats.length, ver, feats, index };
  layerSpatialIndexCache.set(lyr, entry);
  return entry;
}

function findTopFeatureInLayerAt(lyr, lon, lat, proj, pointerType) {
  const sp = getLayerSpatialIndex(lyr);
  if (sp) {
    const baseTol = pointerType ? Math.max(16, getPointerHitTolerancePx(pointerType, 'hit')) : (window.matchMedia('(pointer: coarse)').matches ? 22 : 16);
    const tolPx = baseTol / Math.max(0.1, mapView.k);
    const px = proj.px(lon), py = proj.py(lat);
    const tolLon = Math.abs(proj.toLon(px + tolPx) - proj.toLon(px)) || 1e-4;
    const tolLat = Math.abs(proj.toLat(py - tolPx) - proj.toLat(py)) || 1e-4;
    const idxs = sp.index.queryIndices(lon - tolLon, lat - tolLat, lon + tolLon, lat + tolLat);
    if (!idxs.length) return null;
    idxs.sort((a, b) => b - a);
    for (let i = 0; i < idxs.length; i++) {
      const f = sp.feats[idxs[i]];
      if (pointInFeature(f, lon, lat, proj, pointerType)) return f;
    }
    return null;
  }
  const feats = liveFeatures(lyr);
  for (let i = feats.length - 1; i >= 0; i--) {
    if (pointInFeature(feats[i], lon, lat, proj, pointerType)) return feats[i];
  }
  return null;
}

function getActiveSketchSnapContext(projData) {
  if (mapMode === 'edit' && editTool === 'reshape' && selectedFeatureRef) {
    // Skip snapping onto the target feature being reshaped so sketch lines cross cleanly through its boundary
    return { skipUid: selectedFeatureRef.uid, skipDraftSelf: true };
  }
  if (mapMode === 'create' && drawShape === 'extend') {
    const extCtx = getResolvedLineExtendContext(projData);
    return {
      skipUid: (extCtx && extCtx.feat && extCtx.feat.properties) ? extCtx.feat.properties.uid : null,
      skipDraftSelf: true
    };
  }
  if (mapMode === 'create' && drawShape === 'line') {
    return { skipUid: null, skipDraftSelf: true };
  }
  return { skipUid: null, skipDraftSelf: false };
}

function snapCoordinate(proj, lonLat, skipUid, pointerType, opts) {
  if (!snapEnabled) return { coord: lonLat, snapped: false };
  const o = opts || {};
  const projData = currentProject();
  const px = proj.px(lonLat[0]);
  const py = proj.py(lonLat[1]);
  const vtxTol = getPointerHitTolerancePx(pointerType, 'snap_vertex') / mapView.k;
  const edgeTol = getPointerHitTolerancePx(pointerType, 'snap_edge') / mapView.k;
  const tol = Math.max(vtxTol, edgeTol);
  const tolLon = Math.abs(proj.toLon(px + tol) - proj.toLon(px));
  const tolLat = Math.abs(proj.toLat(py - tol) - proj.toLat(py));
  const qMinLon = lonLat[0] - tolLon;
  const qMaxLon = lonLat[0] + tolLon;
  const qMinLat = lonLat[1] - tolLat;
  const qMaxLat = lonLat[1] + tolLat;
  let best = null;
  let bestD = vtxTol;

  const rings = [];
  const snapPts = [];
  projData.layers.forEach((lyr) => {
    if (lyr.visible === false) return;
    const sp = getLayerSpatialIndex(lyr);
    const feats = sp
      ? sp.index.query(qMinLon, qMinLat, qMaxLon, qMaxLat)
      : liveFeatures(lyr);
    for (let fi = 0; fi < feats.length; fi++) {
      const f = feats[fi];
      if (f.properties && f.properties.uid === skipUid) continue;
      if (!sp) {
        const m = getFeatureMetrics(f);
        if (m.maxLon < qMinLon || m.minLon > qMaxLon || m.maxLat < qMinLat || m.minLat > qMaxLat) continue;
      }
      const kind = window.TGISGeo.geomKindOf(f.geometry);
      if (kind === 'point') {
        const pts = f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (let i = 0; i < pts.length; i++) snapPts.push(pts[i]);
      } else if (kind === 'line') {
        const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (let li = 0; li < lines.length; li++) rings.push(lines[li]);
      } else {
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (let pi = 0; pi < polys.length; pi++) {
          for (let ri = 0; ri < polys[pi].length; ri++) {
            rings.push(polys[pi][ri]);
          }
        }
      }
    }
  });
  if (draftPoints.length && !o.skipDraftSelf) rings.push(draftPoints);

  for (let i = 0; i < snapPts.length; i++) {
    const pt = snapPts[i];
    if (pt[0] < qMinLon || pt[0] > qMaxLon || pt[1] < qMinLat || pt[1] > qMaxLat) continue;
    const d = Math.hypot(proj.px(pt[0]) - px, proj.py(pt[1]) - py);
    if (d < bestD) {
      bestD = d;
      best = [pt[0], pt[1]];
    }
  }

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      // Fast lon/lat box cull avoids thousands of Web Mercator Math.log/Math.tan calls on huge rings
      if (pt[0] < qMinLon || pt[0] > qMaxLon || pt[1] < qMinLat || pt[1] > qMaxLat) continue;
      const d = Math.hypot(proj.px(pt[0]) - px, proj.py(pt[1]) - py);
      if (d < bestD) {
        bestD = d;
        best = [pt[0], pt[1]];
      }
    }
  }

  if (best) return { coord: best, snapped: true, kind: 'vertex' };

  // ไม่มีจุดยอดใกล้ๆ -> ดูดเข้าแนวเส้นขอบ (edge snap) ที่ใกล้ที่สุด
  let bestEdge = null;
  let edgeD = edgeTol;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length - 1; i++) {
      const p0 = ring[i];
      const p1 = ring[i + 1];
      const sMaxLon = p0[0] > p1[0] ? p0[0] : p1[0];
      if (sMaxLon < qMinLon) continue;
      const sMinLon = p0[0] < p1[0] ? p0[0] : p1[0];
      if (sMinLon > qMaxLon) continue;
      const sMaxLat = p0[1] > p1[1] ? p0[1] : p1[1];
      if (sMaxLat < qMinLat) continue;
      const sMinLat = p0[1] < p1[1] ? p0[1] : p1[1];
      if (sMinLat > qMaxLat) continue;

      const ax = proj.px(p0[0]), ay = proj.py(p0[1]);
      const bx = proj.px(p1[0]), by = proj.py(p1[1]);
      if (Math.max(ax, bx) < px - edgeD || Math.min(ax, bx) > px + edgeD) continue;
      if (Math.max(ay, by) < py - edgeD || Math.min(ay, by) > py + edgeD) continue;
      const vx = bx - ax, vy = by - ay;
      const len2 = vx * vx + vy * vy;
      if (!len2) continue;
      const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
      const qx = ax + t * vx, qy = ay + t * vy;
      const d = Math.hypot(qx - px, qy - py);
      if (d < edgeD) {
        edgeD = d;
        bestEdge = [+proj.toLon(qx).toFixed(7), +proj.toLat(qy).toFixed(7)];
      }
    }
  }
  return bestEdge ? { coord: bestEdge, snapped: true, kind: 'edge' } : { coord: lonLat, snapped: false };
}

function buildGeodesicCircleRing(center, radiusMeters, steps) {
  if (!center || !isFinite(center[0]) || !isFinite(center[1]) || !isFinite(radiusMeters) || radiusMeters <= 0) {
    return null;
  }
  const n = Math.max(24, Number(steps) || 72);
  const ring = [];
  const geo = window.TGISGeo;
  const useVincenty = geo && typeof geo.vincentyDirect === 'function';
  const latRad = center[1] * DEG2RAD;
  const cosLat = Math.max(0.05, Math.cos(latRad));
  const dLatDeg = (radiusMeters / EARTH_R) / DEG2RAD;
  const dLonDeg = dLatDeg / cosLat;

  for (let i = 0; i < n; i++) {
    const az = (i * 360) / n;
    let pt;
    if (useVincenty) {
      pt = geo.vincentyDirect(center[0], center[1], az, radiusMeters);
    } else {
      const rad = az * DEG2RAD;
      pt = [center[0] + Math.sin(rad) * dLonDeg, center[1] + Math.cos(rad) * dLatDeg];
    }
    ring.push([+pt[0].toFixed(7), +pt[1].toFixed(7)]);
  }
  if (ring.length) ring.push([...ring[0]]);
  return ring;
}

function formatDraftDistanceLabel(meters) {
  if (!isFinite(meters) || meters < 0) return '';
  if (meters < 1000) return meters < 10 ? `${meters.toFixed(1)} m` : `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatDraftAreaLabel(areaSqKm) {
  if (!isFinite(areaSqKm) || areaSqKm <= 0) return '';
  const sqM = areaSqKm * 1e6;
  if (sqM < 10000) return `${Math.round(sqM).toLocaleString('en-US')} m²`;
  const rai = areaSqKm * 625;
  if (areaSqKm < 1) return `${rai.toFixed(2)} Rai (${(sqM / 1e6).toFixed(3)} km²)`;
  return `${areaSqKm.toFixed(3)} km²`;
}

function getResolvedLineExtendContext(projData) {
  const actLyr = activeLayer(projData);
  if (!actLyr || layerGeomType(actLyr) !== 'line') return null;

  // Auto-attach to currently selected line in active layer if lineExtendTarget is unset
  if (!lineExtendTarget && selectedFeatureRef && selectedFeatureRef.layerId === actLyr.id) {
    lineExtendTarget = { layerId: actLyr.id, uid: selectedFeatureRef.uid, partIdx: 0, end: 'end' };
  }
  if (!lineExtendTarget || lineExtendTarget.layerId !== actLyr.id) return null;

  const feat = liveFeatures(actLyr).find((f) => f.properties && f.properties.uid === lineExtendTarget.uid);
  if (!feat || !feat.geometry || window.TGISGeo.geomKindOf(feat.geometry) !== 'line') {
    lineExtendTarget = null;
    return null;
  }
  const lines = feat.geometry.type === 'LineString' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
  if (!lines.length) return null;
  const partIdx = Math.max(0, Math.min(lines.length - 1, Number(lineExtendTarget.partIdx) || 0));
  const line = lines[partIdx];
  if (!line || !line.length) return null;
  const end = lineExtendTarget.end === 'start' ? 'start' : 'end';
  lineExtendTarget.partIdx = partIdx;
  lineExtendTarget.end = end;
  const anchorPt = end === 'start' ? line[0] : line[line.length - 1];
  return { layer: actLyr, feat, lines, partIdx, line, end, anchorPt };
}

function setLineExtendEnd(end, partIdx) {
  const projData = currentProject();
  const ctx = getResolvedLineExtendContext(projData);
  if (!ctx) return false;
  lineExtendTarget.end = end === 'start' ? 'start' : 'end';
  if (partIdx !== undefined && partIdx !== null && Number.isFinite(Number(partIdx))) {
    lineExtendTarget.partIdx = Math.max(0, Math.min(ctx.lines.length - 1, Number(partIdx)));
  }
  syncMapToolbarUI();
  const proj = getEditorProjection(projData);
  renderMapHandlesOnly(projData, ctx.layer, proj);
  renderMapDraftPreviewOnly(projData, ctx.layer, proj);
  showStatus(`Continue Line: extending from ${lineExtendTarget.end === 'start' ? 'START' : 'END'}`, false);
  return true;
}

function buildDraftRing(pts, hoverPt, proj, circleSteps) {
  if (drawShape === 'circle' && pts.length >= 1) {
    const center = pts[0];
    const edge = pts[1] || hoverPt;
    if (!edge) return null;
    const radiusM = window.TGISGeo.haversineKm(center[0], center[1], edge[0], edge[1]) * 1000;
    if (!isFinite(radiusM) || radiusM <= 0.01) return null;
    return buildGeodesicCircleRing(center, radiusM, circleSteps || 72);
  }
  if (drawShape === 'rect2' && pts.length >= 1) {
    const a = pts[0];
    const b = pts[1] || hoverPt;
    if (!b) return null;
    return [
      [+a[0].toFixed(7), +a[1].toFixed(7)],
      [+b[0].toFixed(7), +a[1].toFixed(7)],
      [+b[0].toFixed(7), +b[1].toFixed(7)],
      [+a[0].toFixed(7), +b[1].toFixed(7)],
      [+a[0].toFixed(7), +a[1].toFixed(7)]
    ];
  }
  if (drawShape === 'rect3' && pts.length >= 2) {
    const c3 = pts[2] || hoverPt;
    if (!c3) return null;
    const ax = proj.px(pts[0][0]), ay = proj.py(pts[0][1]);
    const bx = proj.px(pts[1][0]), by = proj.py(pts[1][1]);
    const cx = proj.px(c3[0]), cy = proj.py(c3[1]);
    const ux = bx - ax, uy = by - ay;
    const len = Math.hypot(ux, uy);
    if (len < 1e-6) return null;
    const nx = -uy / len, ny = ux / len;
    const w = (cx - ax) * nx + (cy - ay) * ny;
    const corners = [
      [ax, ay],
      [bx, by],
      [bx + nx * w, by + ny * w],
      [ax + nx * w, ay + ny * w]
    ].map(([x, y]) => [+proj.toLon(x).toFixed(7), +proj.toLat(y).toFixed(7)]);
    corners.push(corners[0]);
    return corners;
  }
  return null;
}


// =====================================================================
// RENDER PAGE 1: MAP & LAYERS VIEW
// =====================================================================

// =====================================================================
// ESRI WORLD IMAGERY TILE BASEMAP (CANVAS RENDERER WITH TILE CACHE)
// =====================================================================
const ESRI_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const sharedBasemapCache = (window.TGISBasemap && typeof window.TGISBasemap.createTileCache === 'function')
  ? window.TGISBasemap.createTileCache({ maxTiles: 400, retryCooldownMs: 10000 })
  : null;
const basemapTileCache = {
  get: (url) => (sharedBasemapCache ? sharedBasemapCache.peek(url) : null)
};
let mapTileRedrawRaf = 0;
let layoutTileRedrawRaf = 0;
let mapInteracting = false;
let mapSettleTimer = null;
let mapDeferredSidebarRaf = 0;
const activeBasemapPendingEntries = new Set();
const trackedBasemapTileEntries = new WeakSet();

function syncBasemapTileBusyState() {
  if (activeBasemapPendingEntries.size > 0) {
    activeBasemapPendingEntries.forEach((entry) => {
      if (!entry || entry.status !== 'loading') {
        activeBasemapPendingEntries.delete(entry);
      }
    });
  }
  if (typeof setMapTileBusy === 'function') {
    setMapTileBusy(activeBasemapPendingEntries.size > 0);
  }
}

function clearBasemapTilePending() {
  if (activeBasemapPendingEntries.size > 0) {
    activeBasemapPendingEntries.clear();
  }
  if (typeof setMapTileBusy === 'function') {
    setMapTileBusy(false);
  }
}

function trackBasemapTileEntry(entry) {
  if (!entry || entry.status !== 'loading') return;
  activeBasemapPendingEntries.add(entry);
  if (!trackedBasemapTileEntries.has(entry) && entry.promise && typeof entry.promise.then === 'function') {
    trackedBasemapTileEntries.add(entry);
    entry.promise.then(() => {
      activeBasemapPendingEntries.delete(entry);
      syncBasemapTileBusyState();
    });
  }
}

function scheduleMapSettleRender(delayMs) {
  if (mapSettleTimer) {
    clearTimeout(mapSettleTimer);
    mapSettleTimer = null;
  }
  const waitMs = Math.max(0, Number(delayMs ?? 110));
  mapSettleTimer = setTimeout(() => {
    mapSettleTimer = null;
    if (!mapInteracting) return;
    mapInteracting = false;
    if (store.activePage !== 'map') return;
    const p = currentProject();
    const pr = getEditorProjection(p);
    const al = activeLayer(p);
    renderMapCanvas(p, pr, { interactive: false });
    updateMapScaleBarHud(p, pr);
    renderMapHandlesOnly(p, al, pr);
    renderMapDraftPreviewOnly(p, al, pr);
    renderMapReticleOnly();
  }, waitMs);
}

function markMapInteracting(settleDelayMs) {
  mapInteracting = true;
  scheduleMapSettleRender(settleDelayMs === undefined ? 140 : settleDelayMs);
}

window.TGISMapPerf = {
  isInteracting: () => mapInteracting,
  pendingTileCount: () => activeBasemapPendingEntries.size
};

function scheduleMapTileRedraw() {
  if (mapInteracting || mapTileRedrawRaf || store.activePage !== 'map') return;
  mapTileRedrawRaf = requestAnimationFrame(() => {
    mapTileRedrawRaf = 0;
    if (mapInteracting || store.activePage !== 'map') return;
    const p = currentProject();
    renderMapCanvas(p, getEditorProjection(p), { interactive: false });
  });
}

function scheduleLayoutTileRedraw() {
  if (layoutTileRedrawRaf || store.activePage !== 'layout') return;
  layoutTileRedrawRaf = requestAnimationFrame(() => {
    layoutTileRedrawRaf = 0;
    if (store.activePage === 'layout') {
      renderLayoutMapCanvas(currentProject());
    }
  });
}

function lonLatToWebMercator(lon, lat) {
  return window.TGISBasemap.lonLatToWebMercator(lon, lat);
}

function webMercatorToLonLat(mx, my) {
  return window.TGISBasemap.webMercatorToLonLat(mx, my);
}

function getActiveBasemapStyleDef(projData) {
  const sid = (projData && projData.basemap && projData.basemap.style) || 'esri_sat';
  if (window.TGISField && typeof window.TGISField.getBasemapStyle === 'function') {
    return window.TGISField.getBasemapStyle(sid);
  }
  return { id: 'esri_sat', urls: [ESRI_TILE_URL], attribution: 'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community' };
}

function updateReportAttribution(projData) {
  const t = document.getElementById('report-attrib');
  const fr = document.getElementById('report-frame-rect');
  if (!t || !fr) return;
  const on = Boolean(projData.basemap && projData.basemap.enabled);
  t.style.display = on ? '' : 'none';
  if (on) {
    t.textContent = getActiveBasemapStyleDef(projData).attribution;
    t.setAttribute('x', String(Number(fr.getAttribute('x')) + Number(fr.getAttribute('width')) - 6));
    t.setAttribute('y', String(Number(fr.getAttribute('y')) + Number(fr.getAttribute('height')) - 6));
  }
}

function computeBasemapTileSpecs(proj, viewTransform, viewportBounds, opts) {
  const vt = viewTransform || { tx: 0, ty: 0, k: 1 };
  const rawVb = viewportBounds || { minLon: 97, minLat: 5, maxLon: 106, maxLat: 21 };
  const vb = {
    minLon: Math.max(-179.99, Math.min(179.99, Number(rawVb.minLon) || 97)),
    maxLon: Math.max(-179.99, Math.min(179.99, Number(rawVb.maxLon) || 106)),
    minLat: Math.max(-85.05, Math.min(85.05, Number(rawVb.minLat) || 5)),
    maxLat: Math.max(-85.05, Math.min(85.05, Number(rawVb.maxLat) || 21))
  };
  if (vb.minLon > vb.maxLon) { const t = vb.minLon; vb.minLon = vb.maxLon; vb.maxLon = t; }
  if (vb.minLat > vb.maxLat) { const t = vb.minLat; vb.minLat = vb.maxLat; vb.maxLat = t; }

  const sampleLon = (vb.minLon + vb.maxLon) / 2;
  const sampleLat = Math.max(-80, Math.min(80, (vb.minLat + vb.maxLat) / 2));
  const sampleMeters = 500;
  const [m0x, m0y] = lonLatToWebMercator(sampleLon, sampleLat);
  const [m1x] = webMercatorToLonLat(m0x + sampleMeters, m0y);
  const p0x = vt.tx + vt.k * proj.px(sampleLon);
  const p1x = vt.tx + vt.k * proj.px(m1x);
  const pxPerMeter = Math.max(1e-6, Math.abs(p1x - p0x) / sampleMeters);
  const worldCircumferenceM = 2 * Math.PI * EARTH_R;
  const idealRes = worldCircumferenceM / (256 * Math.pow(2, 12));
  const idealZ = Math.round(12 + Math.log2(pxPerMeter * idealRes));

  const [nwMx, nwMy] = lonLatToWebMercator(vb.minLon, vb.maxLat);
  const [seMx, seMy] = lonLatToWebMercator(vb.maxLon, vb.minLat);
  const origin = -20037508.342789244;
  const maxTiles = (opts && opts.maxTiles) || 180;

  const styleDef = (window.TGISField && opts && opts.styleId)
    ? window.TGISField.getBasemapStyle(opts.styleId)
    : { urls: [ESRI_TILE_URL], maxZoom: 19 };
  const urlTemplates = Array.isArray(styleDef.urls) && styleDef.urls.length ? styleDef.urls : [ESRI_TILE_URL];
  const layerMaxZooms = Array.isArray(styleDef.layerMaxZooms) ? styleDef.layerMaxZooms : null;
  const defaultMaxZ = Number(styleDef.maxZoom) || 19;
  const tiles = [];
  const pad = (opts && opts.pad !== undefined) ? opts.pad : 0.6;

  for (let ui = 0; ui < urlTemplates.length; ui++) {
    const tpl = urlTemplates[ui];
    const layerMaxZ = (layerMaxZooms && Number(layerMaxZooms[ui])) || defaultMaxZ;
    let z = Math.max(2, Math.min(layerMaxZ, idealZ));

    let nTiles = 1, tileSpanM = 1, minTx = 0, maxTx = 0, minTy = 0, maxTy = 0, totalTiles = 0;
    while (z >= 2) {
      nTiles = Math.pow(2, z);
      tileSpanM = (2 * 20037508.342789244) / nTiles;
      minTx = Math.max(0, Math.floor((nwMx - origin) / tileSpanM) - 1);
      maxTx = Math.min(nTiles - 1, Math.floor((seMx - origin) / tileSpanM) + 1);
      minTy = Math.max(0, Math.floor((20037508.342789244 - nwMy) / tileSpanM) - 1);
      maxTy = Math.min(nTiles - 1, Math.floor((20037508.342789244 - seMy) / tileSpanM) + 1);
      totalTiles = (maxTx - minTx + 1) * (maxTy - minTy + 1);
      if (totalTiles > 0 && totalTiles <= maxTiles) break;
      if (z === 2) break;
      z--;
    }
    if (totalTiles <= 0 || totalTiles > maxTiles) continue;

    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const tMx1 = origin + tx * tileSpanM;
        const tMx2 = tMx1 + tileSpanM;
        const tMy1 = 20037508.342789244 - ty * tileSpanM;
        const tMy2 = tMy1 - tileSpanM;

        const [lo1, la1] = webMercatorToLonLat(tMx1, tMy1);
        const [lo2, la2] = webMercatorToLonLat(tMx2, tMy2);

        const x1 = proj.px(lo1);
        const y1 = proj.py(la1);
        const x2 = proj.px(lo2);
        const y2 = proj.py(la2);

        tiles.push({
          url: tpl.replace('{z}', String(z)).replace('{y}', String(ty)).replace('{x}', String(tx)),
          tpl,
          z,
          tx,
          ty,
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          w: Math.abs(x2 - x1) + pad,
          h: Math.abs(y2 - y1) + pad
        });
      }
    }
  }
  return tiles;
}

function requestBasemapTile(url, onLoadCallback) {
  return sharedBasemapCache.getTile(url, onLoadCallback);
}

function drawEsriBasemapToCanvas(ctx, projData, proj, viewTransform, viewportBounds, onTileLoaded, opts) {
  const bm = projData.basemap || { enabled: false, opacity: 0.65, style: 'esri_sat' };
  const customMap = opts && opts.tileMap;
  if (!bm.enabled) {
    if (!customMap) clearBasemapTilePending();
    return;
  }
  const opacity = Math.max(0, Math.min(1, Number(bm.opacity ?? 0.65)));
  if (opacity <= 0) {
    if (!customMap) clearBasemapTilePending();
    return;
  }

  const tiles = computeBasemapTileSpecs(proj, viewTransform, viewportBounds, { ...(opts || {}), styleId: bm.style || 'esri_sat' });
  if (!tiles.length) return;

  const deferFetch = Boolean(opts && opts.deferFetch);
  const screenTransform = opts && opts.screenTransform ? opts.screenTransform : null;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = (opts && opts.smoothingQuality) || 'high';
  let minTileX = Infinity, minTileY = Infinity, maxTileX = -Infinity, maxTileY = -Infinity;
  let drewAny = false;

  const mapRect = (t) => {
    if (!screenTransform) return [t.x, t.y, t.w, t.h];
    const dx = screenTransform.offX + (screenTransform.tx + t.x * screenTransform.k) * screenTransform.fitScale;
    const dy = screenTransform.offY + (screenTransform.ty + t.y * screenTransform.k) * screenTransform.fitScale;
    const dw = t.w * screenTransform.worldScale + 0.6;
    const dh = t.h * screenTransform.worldScale + 0.6;
    return [dx, dy, dw, dh];
  };

  const trackBounds = (dx, dy, dw, dh) => {
    drewAny = true;
    if (dx < minTileX) minTileX = dx;
    if (dy < minTileY) minTileY = dy;
    if (dx + dw > maxTileX) maxTileX = dx + dw;
    if (dy + dh > maxTileY) maxTileY = dy + dh;
  };

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const [dx, dy, dw, dh] = mapRect(t);
    let img = null;
    let primaryFailed = false;
    if (customMap) {
      img = customMap.get(t.url) || null;
    } else if (deferFetch) {
      const entry = sharedBasemapCache ? sharedBasemapCache.peek(t.url) : null;
      if (entry && entry.status === 'loaded' && entry.img && entry.img.naturalWidth > 0) img = entry.img;
      else if (entry && (entry.status === 'error' || entry.failed)) primaryFailed = true;
    } else {
      const entry = requestBasemapTile(t.url, onTileLoaded);
      if (entry && entry.status === 'loaded' && entry.img.naturalWidth > 0) img = entry.img;
      else if (entry && (entry.status === 'error' || entry.failed)) primaryFailed = true;
      else if (entry && entry.status === 'loading') trackBasemapTileEntry(entry);
    }

    if (img) {
      ctx.drawImage(img, dx, dy, dw, dh);
      trackBounds(dx, dy, dw, dh);
      continue;
    }

    // Smooth Parent-Tile Overzoom Fallback (prevents blank/white flashes during zoom or missing Z19 rural tiles)
    if (!customMap && t.tpl && t.z > 2 && sharedBasemapCache) {
      for (let dz = 1; dz <= 4; dz++) {
        const pz = t.z - dz;
        if (pz < 2) break;
        const scale = 1 << dz;
        const ptx = Math.floor(t.tx / scale);
        const pty = Math.floor(t.ty / scale);
        const pUrl = t.tpl.replace('{z}', String(pz)).replace('{y}', String(pty)).replace('{x}', String(ptx));
        let pEntry = sharedBasemapCache.peek(pUrl);
        if (!pEntry && !deferFetch && primaryFailed && dz === 1) {
          pEntry = requestBasemapTile(pUrl, onTileLoaded);
          if (pEntry && pEntry.status === 'loading') trackBasemapTileEntry(pEntry);
        }
        if (pEntry && pEntry.status === 'loaded' && pEntry.img && pEntry.img.naturalWidth > 0) {
          const nw = pEntry.img.naturalWidth;
          const nh = pEntry.img.naturalHeight;
          const srcW = nw / scale;
          const srcH = nh / scale;
          const srcX = (t.tx - ptx * scale) * srcW;
          const srcY = (t.ty - pty * scale) * srcH;
          ctx.drawImage(pEntry.img, srcX, srcY, srcW, srcH, dx, dy, dw, dh);
          trackBounds(dx, dy, dw, dh);
          break;
        }
      }
    }
  }
  if (!customMap && !deferFetch) {
    syncBasemapTileBusyState();
  }
  // Single uniform white wash over drawn tiles = mathematically identical to compositing on #fff with ZERO tile-overlap seam lines
  if (drewAny && opacity < 1) {
    ctx.fillStyle = `rgba(255, 255, 255, ${(1 - opacity).toFixed(4)})`;
    ctx.fillRect(minTileX - 1, minTileY - 1, (maxTileX - minTileX) + 2, (maxTileY - minTileY) + 2);
  }
  ctx.restore();
}

function syncBasemapControlsUI(projData) {
  const bm = projData.basemap || { enabled: false, opacity: 0.65, style: 'esri_sat' };
  const enabled = Boolean(bm.enabled);
  const opVal = Math.max(0, Math.min(1, Number(bm.opacity ?? 0.65)));
  const styleId = bm.style || 'esri_sat';
  const pctText = `${Math.round(opVal * 100)}%`;

  const mChk = document.getElementById('map-basemap-enabled');
  const mStyle = document.getElementById('map-basemap-style');
  const mRange = document.getElementById('map-basemap-opacity');
  const mVal = document.getElementById('map-basemap-opacity-val');
  if (mChk) mChk.checked = enabled;
  if (mStyle) mStyle.value = styleId;
  if (mRange && document.activeElement !== mRange) mRange.value = String(opVal);
  if (mVal) mVal.textContent = pctText;

  const rChk = document.getElementById('rep-basemap-enabled');
  const rStyle = document.getElementById('rep-basemap-style');
  const rRange = document.getElementById('rep-basemap-opacity');
  const rVal = document.getElementById('rep-basemap-opacity-val');
  if (rChk) rChk.checked = enabled;
  if (rStyle) rStyle.value = styleId;
  if (rRange && document.activeElement !== rRange) rRange.value = String(opVal);
  if (rVal) rVal.textContent = pctText;

  const railBm = document.getElementById('btn-rail-basemap');
  if (railBm) {
    railBm.classList.toggle('is-active', enabled);
    railBm.setAttribute('aria-pressed', String(enabled));
    railBm.title = enabled ? 'Basemap: ON (click to disable)' : 'Basemap: OFF (click to enable)';
  }
}

// Safari/WebKit-safe aligned Canvas text renderer:
// Always forces textAlign='left' and computes horizontal offset via measureText()
// to bypass iPad/iOS Safari's bug where textAlign='center'/'right' fails on Thai text.
function drawCanvasTextAligned(ctx, text, x, y, align, haloColor, haloWidth) {
  const str = String(text ?? '');
  if (!str) return;
  ctx.textAlign = 'left';
  let drawX = x;
  if (align === 'center' || align === 'right') {
    const m = ctx.measureText(str);
    const w = (m && Number.isFinite(m.width)) ? m.width : 0;
    drawX = align === 'center' ? (x - w / 2) : (x - w);
  }
  if (haloColor && haloWidth > 0) {
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = haloWidth;
    ctx.strokeText(str, drawX, y);
  }
  ctx.fillText(str, drawX, y);
}

function formatLayerLabelText(rawVal, lbl) {
  let s = String(rawVal ?? '').trim();
  if (!s) return '';
  if (lbl && lbl.uppercase) s = s.toUpperCase();
  const pre = (lbl && lbl.prefix) ? String(lbl.prefix) : '';
  const suf = (lbl && lbl.suffix) ? String(lbl.suffix) : '';
  return pre + s + suf;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawStyledCanvasLabel(ctx, item, placedBoxes) {
  const str = String(item.text ?? '');
  if (!str) return;
  const fStyle = item.italic ? 'italic ' : '';
  const fWeight = item.bold ? '700 ' : '400 ';
  const fFamily = item.fontFamily || "'Inter', 'Sarabun', sans-serif";
  ctx.font = `${fStyle}${fWeight}${item.fontSize.toFixed(2)}px ${fFamily}`;

  const m = ctx.measureText(str);
  const textW = (m && Number.isFinite(m.width)) ? m.width : (str.length * item.fontSize * 0.55);
  const textH = item.fontSize * 1.18;
  const pad = item.bgEnabled ? (Number(item.bgPadding) || 0) : 0;
  const align = item.align || 'center';

  const ax = item.x + (Number(item.offsetX) || 0);
  const ay = item.y + (Number(item.offsetY) || 0);

  let leftRel = -textW / 2;
  if (align === 'left') leftRel = 0;
  else if (align === 'right') leftRel = -textW;

  // Overlap avoidance in current coordinate space
  if (item.avoidOverlap && Array.isArray(placedBoxes)) {
    const bMinX = ax + leftRel - pad - item.fontSize * 0.15;
    const bMaxX = ax + leftRel + textW + pad + item.fontSize * 0.15;
    const bMinY = ay - textH / 2 - pad - item.fontSize * 0.1;
    const bMaxY = ay + textH / 2 + pad + item.fontSize * 0.1;
    for (let bi = 0; bi < placedBoxes.length; bi++) {
      const pb = placedBoxes[bi];
      if (bMinX < pb.maxX && bMaxX > pb.minX && bMinY < pb.maxY && bMaxY > pb.minY) {
        return;
      }
    }
    placedBoxes.push({ minX: bMinX, maxX: bMaxX, minY: bMinY, maxY: bMaxY });
  }

  ctx.save();
  ctx.globalAlpha = Math.max(0.05, Math.min(1, item.opacity !== undefined ? Number(item.opacity) : 1));
  ctx.translate(ax, ay);
  if (item.rotation) {
    ctx.rotate((Number(item.rotation) * Math.PI) / 180);
  }

  if (item.bgEnabled) {
    const bx = leftRel - pad;
    const by = -textH / 2 - pad * 0.65;
    const bw = textW + pad * 2;
    const bh = textH + pad * 1.3;
    ctx.save();
    ctx.globalAlpha *= Math.max(0.05, Math.min(1, Number(item.bgOpacity ?? 0.88)));
    drawRoundedRectPath(ctx, bx, by, bw, bh, Number(item.bgRadius) || 0);
    ctx.fillStyle = item.bgColor || '#ffffff';
    ctx.fill();
    if (item.bgBorderColor) {
      ctx.strokeStyle = item.bgBorderColor;
      ctx.lineWidth = Math.max(0.6, item.fontSize * 0.08);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (item.haloColor && item.haloWidth > 0) {
    ctx.strokeStyle = item.haloColor;
    ctx.lineWidth = item.haloWidth;
    ctx.strokeText(str, leftRel, 0);
  }
  ctx.fillStyle = item.color || '#0f172a';
  ctx.fillText(str, leftRel, 0);
  ctx.restore();
}

const canvasPathCache = new WeakMap();
const reportCanvasPathCache = new WeakMap();

function getFeaturePathCache(cacheMap, feat, proj, projSig) {
  let entry = cacheMap.get(feat);
  const updatedSig = `${projSig}|${(feat.properties && feat.properties.updated) || ''}`;
  if (entry && entry.sig === updatedSig) return entry;

  const kind = window.TGISGeo.geomKindOf(feat.geometry);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const trackXY = (x, y) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  if (kind === 'point') {
    const rawPts = feat.geometry.type === 'Point' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    const pts = [];
    for (let i = 0; i < rawPts.length; i++) {
      const pt = rawPts[i];
      if (!pt || !isFinite(pt[0]) || !isFinite(pt[1])) continue;
      const x = proj.px(pt[0]), y = proj.py(pt[1]);
      trackXY(x, y);
      pts.push([x, y]);
    }
    entry = {
      sig: updatedSig,
      kind: 'point',
      path: null,
      points: pts,
      minX, maxX, minY, maxY,
      cx: pts.length ? (minX + maxX) / 2 : 0,
      cy: pts.length ? (minY + maxY) / 2 : 0,
      screenW: 999
    };
    cacheMap.set(feat, entry);
    return entry;
  }

  const path = new Path2D();
  if (kind === 'line') {
    const lines = feat.geometry.type === 'LineString' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line || line.length < 2) continue;
      for (let i = 0; i < line.length; i++) {
        const x = proj.px(line[i][0]), y = proj.py(line[i][1]);
        trackXY(x, y);
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
    }
    const c = featureCentroidWgs84(feat);
    entry = {
      sig: updatedSig,
      kind: 'line',
      path,
      points: null,
      minX, maxX, minY, maxY,
      cx: proj.px(c.lon),
      cy: proj.py(c.lat),
      screenW: Math.max(40, Math.abs(maxX - minX))
    };
    cacheMap.set(feat, entry);
    return entry;
  }

  const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
  for (let pi = 0; pi < polys.length; pi++) {
    const poly = polys[pi];
    for (let ri = 0; ri < poly.length; ri++) {
      const ring = poly[ri];
      if (!ring || !ring.length) continue;
      for (let i = 0; i < ring.length; i++) {
        const x = proj.px(ring[i][0]);
        const y = proj.py(ring[i][1]);
        trackXY(x, y);
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      path.closePath();
    }
  }

  entry = {
    sig: updatedSig,
    kind: 'polygon',
    path,
    points: null,
    minX, maxX, minY, maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    screenW: Math.abs(maxX - minX)
  };
  cacheMap.set(feat, entry);
  return entry;
}

function applyStrokeDashOnCtx(ctx, dashMode, sw) {
  if (dashMode === 'dashed') {
    ctx.setLineDash([sw * 4, sw * 3]);
  } else if (dashMode === 'dotted') {
    ctx.setLineDash([sw, sw * 2.2]);
    ctx.lineCap = 'round';
  } else if (dashMode === 'dashdot') {
    ctx.setLineDash([sw * 5, sw * 2.4, sw, sw * 2.4]);
    ctx.lineCap = 'round';
  } else if (dashMode === 'longdash') {
    ctx.setLineDash([sw * 8, sw * 3.5]);
  } else {
    ctx.setLineDash([]);
  }
}

function traceRegularPolygonPath(ctx, r, sides, startAngleRad) {
  for (let i = 0; i < sides; i++) {
    const a = startAngleRad + (i * Math.PI * 2) / sides;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawPointMarkerOnCanvas(ctx, x, y, radius, shape) {
  ctx.beginPath();
  if (shape === 'square') {
    ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
  } else if (shape === 'triangle') {
    ctx.moveTo(x, y - radius * 1.25);
    ctx.lineTo(x + radius * 1.15, y + radius * 0.95);
    ctx.lineTo(x - radius * 1.15, y + radius * 0.95);
    ctx.closePath();
  } else if (shape === 'triangle_down') {
    ctx.moveTo(x, y + radius * 1.25);
    ctx.lineTo(x + radius * 1.15, y - radius * 0.95);
    ctx.lineTo(x - radius * 1.15, y - radius * 0.95);
    ctx.closePath();
  } else if (shape === 'diamond') {
    ctx.moveTo(x, y - radius * 1.25);
    ctx.lineTo(x + radius * 1.15, y);
    ctx.lineTo(x, y + radius * 1.25);
    ctx.lineTo(x - radius * 1.15, y);
    ctx.closePath();
  } else if (shape === 'star') {
    const outer = radius * 1.28;
    const inner = radius * 0.52;
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? outer : inner;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (shape === 'pentagon') {
    ctx.save();
    ctx.translate(x, y);
    traceRegularPolygonPath(ctx, radius * 1.15, 5, -Math.PI / 2);
    ctx.restore();
  } else if (shape === 'hexagon') {
    ctx.save();
    ctx.translate(x, y);
    traceRegularPolygonPath(ctx, radius * 1.15, 6, -Math.PI / 2);
    ctx.restore();
  } else if (shape === 'plus' || shape === 'x') {
    const arm = radius * 1.15;
    const half = radius * 0.36;
    ctx.save();
    ctx.translate(x, y);
    if (shape === 'x') ctx.rotate(Math.PI / 4);
    ctx.moveTo(-half, -arm);
    ctx.lineTo(half, -arm);
    ctx.lineTo(half, -half);
    ctx.lineTo(arm, -half);
    ctx.lineTo(arm, half);
    ctx.lineTo(half, half);
    ctx.lineTo(half, arm);
    ctx.lineTo(-half, arm);
    ctx.lineTo(-half, half);
    ctx.lineTo(-arm, half);
    ctx.lineTo(-arm, -half);
    ctx.lineTo(-half, -half);
    ctx.closePath();
    ctx.restore();
  } else if (shape === 'pin') {
    // Classic map pin anchored with sharp bottom tip at (x, y)
    const br = radius * 0.92;
    const cy = y - radius * 1.65;
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x - br * 0.95, y - radius * 0.72, x - br, cy + br * 0.52, x - br, cy);
    ctx.arc(x, cy, br, Math.PI, 0, false);
    ctx.bezierCurveTo(x + br, cy + br * 0.52, x + br * 0.95, y - radius * 0.72, x, y);
    ctx.closePath();
  } else {
    ctx.arc(x, y, radius, 0, Math.PI * 2);
  }
}

function drawStyledPointAt(ctx, x, y, st, unitMul, isSel) {
  const r = (Number(st.pointSize) || 7) * unitMul;
  const shape = st.pointShape || 'circle';
  const rawSw = st.strokeWidth !== undefined ? Math.max(0, Number(st.strokeWidth)) : 1.6;
  const sw = rawSw * unitMul;
  const rotDeg = Number(st.pointRotation) || 0;

  if (isSel) {
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 3 * unitMul;
    ctx.beginPath();
    const selCy = shape === 'pin' ? y - r * 1.15 : y;
    ctx.arc(x, selCy, r + 4.5 * unitMul, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.save();
  if (rotDeg && shape !== 'circle' && shape !== 'ring') {
    ctx.translate(x, y);
    ctx.rotate(rotDeg * DEG2RAD);
    ctx.translate(-x, -y);
  }

  if (shape === 'ring') {
    // Hollow ring + crisp center dot
    const ringSw = Math.max(2 * unitMul, sw || 2.2 * unitMul);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    if (st.fillOpacity > 0) {
      ctx.globalAlpha = Math.max(0, Math.min(1, Number(st.fillOpacity)));
      ctx.strokeStyle = st.fillColor || '#2563eb';
      ctx.lineWidth = ringSw;
      ctx.stroke();
    }
    if (rawSw > 0 || isSel) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = isSel ? '#0f172a' : (st.strokeColor || '#ffffff');
      ctx.lineWidth = Math.max(1 * unitMul, sw * 0.55);
      ctx.beginPath();
      ctx.arc(x, y, r + ringSw * 0.45, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = isSel ? '#0f172a' : (st.fillColor || '#2563eb');
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.8 * unitMul, r * 0.3), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  drawPointMarkerOnCanvas(ctx, x, y, r, shape);
  if (st.fillOpacity > 0) {
    ctx.globalAlpha = Math.max(0, Math.min(1, Number(st.fillOpacity)));
    ctx.fillStyle = st.fillColor || '#2563eb';
    ctx.fill();
  }
  if (rawSw > 0 || isSel) {
    ctx.globalAlpha = 1;
    ctx.lineWidth = isSel ? Math.max(1.8 * unitMul, sw) : sw;
    ctx.strokeStyle = isSel ? '#0f172a' : (st.strokeColor || '#ffffff');
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  if (shape === 'pin') {
    ctx.globalAlpha = 0.96;
    ctx.fillStyle = st.strokeColor || '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y - r * 1.65, r * 0.34, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function strokeStyledLinePath(ctx, path2dOrNull, st, unitMul, isSel) {
  const sw = (isSel ? Math.max(3.2, (st.strokeWidth || 2) + 1.4) : (st.strokeWidth || 2.2)) * unitMul;
  const doStroke = () => {
    if (path2dOrNull) ctx.stroke(path2dOrNull);
    else ctx.stroke();
  };

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (isSel) {
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = sw + 5 * unitMul;
    ctx.strokeStyle = '#f59e0b';
    ctx.setLineDash([]);
    doStroke();
  }

  // Optional Line Outline / Casing (เส้นขอบ) drawn behind the main line stroke
  const casingOn = Boolean(st.lineCasing) && Number(st.lineCasingWidth) > 0;
  const casingW = casingOn ? Number(st.lineCasingWidth) * unitMul : 0;
  const isDouble = st.strokeDash === 'double';

  if (casingOn) {
    ctx.globalAlpha = 1;
    const baseOuter = isDouble ? sw * 1.75 : sw;
    ctx.lineWidth = baseOuter + casingW * 2;
    ctx.strokeStyle = st.lineCasingColor || '#ffffff';
    if (isDouble || st.strokeDash === 'solid') ctx.setLineDash([]);
    else applyStrokeDashOnCtx(ctx, st.strokeDash, sw);
    doStroke();
  }

  ctx.globalAlpha = 1;
  ctx.strokeStyle = isSel ? '#0f172a' : (st.strokeColor || st.fillColor || '#2563eb');
  if (isDouble) {
    ctx.setLineDash([]);
    ctx.lineWidth = sw * 1.75;
    doStroke();
    ctx.lineWidth = Math.max(sw * 0.58, 0.9 * unitMul);
    ctx.strokeStyle = casingOn ? (st.lineCasingColor || '#ffffff') : '#ffffff';
    doStroke();
  } else {
    ctx.lineWidth = sw;
    applyStrokeDashOnCtx(ctx, st.strokeDash, sw);
    doStroke();
  }

  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
}

function drawFeatureCacheOnCanvas(ctx, cache, st, unitMul, isSel) {
  if (cache.kind === 'point') {
    const pts = cache.points || [];
    for (let i = 0; i < pts.length; i++) {
      drawStyledPointAt(ctx, pts[i][0], pts[i][1], st, unitMul, isSel);
    }
    return;
  }

  if (cache.kind === 'line') {
    strokeStyledLinePath(ctx, cache.path, st, unitMul, isSel);
    return;
  }

  // Polygon
  const sw = (isSel ? 2.8 : st.strokeWidth) * unitMul;
  if (st.fillOpacity > 0) {
    ctx.globalAlpha = Math.max(0, Math.min(1, Number(st.fillOpacity)));
    ctx.fillStyle = st.fillColor || '#2563eb';
    ctx.fill(cache.path, 'evenodd');
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = sw;
  ctx.strokeStyle = isSel ? '#0f172a' : (st.strokeColor || '#1e3a8a');
  if (isSel) {
    ctx.setLineDash([6 * unitMul, 4 * unitMul]);
  } else {
    applyStrokeDashOnCtx(ctx, st.strokeDash, sw);
  }
  if (sw > 0 || isSel) ctx.stroke(cache.path);
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
}

function drawFeatureDirectScreenSpace(ctx, feat, proj, st, isSel, toSx, toSy, fitScale) {
  if (!feat || !feat.geometry) return;
  const gKind = window.TGISGeo.geomKindOf(feat.geometry);
  const unitMul = fitScale;

  if (gKind === 'point') {
    const pts = feat.geometry.type === 'Point' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    for (let i = 0; i < pts.length; i++) {
      drawStyledPointAt(ctx, toSx(pts[i][0]), toSy(pts[i][1]), st, unitMul, isSel);
    }
    return;
  }

  if (gKind === 'line') {
    const lines = feat.geometry.type === 'LineString' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    ctx.beginPath();
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line || line.length < 2) continue;
      for (let i = 0; i < line.length; i++) {
        const x = toSx(line[i][0]);
        const y = toSy(line[i][1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    strokeStyledLinePath(ctx, null, st, unitMul, isSel);
    return;
  }

  // Polygon
  const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
  ctx.beginPath();
  for (let pi = 0; pi < polys.length; pi++) {
    const poly = polys[pi];
    for (let ri = 0; ri < poly.length; ri++) {
      const ring = poly[ri];
      if (!ring || !ring.length) continue;
      for (let i = 0; i < ring.length; i++) {
        const x = toSx(ring[i][0]);
        const y = toSy(ring[i][1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
  }
  const sw = (isSel ? 2.8 : st.strokeWidth) * unitMul;
  if (st.fillOpacity > 0) {
    ctx.globalAlpha = Math.max(0, Math.min(1, Number(st.fillOpacity)));
    ctx.fillStyle = st.fillColor || '#2563eb';
    ctx.fill('evenodd');
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = sw;
  ctx.strokeStyle = isSel ? '#0f172a' : (st.strokeColor || '#1e3a8a');
  if (isSel) ctx.setLineDash([6 * unitMul, 4 * unitMul]);
  else applyStrokeDashOnCtx(ctx, st.strokeDash, sw);
  if (sw > 0 || isSel) ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
}

function getFeatureCanvasCache(feat, proj, projSig) {
  return getFeaturePathCache(canvasPathCache, feat, proj, projSig);
}

function renderMapCanvas(projData, proj, opts) {
  const canvas = document.getElementById('map-canvas');
  const stage = document.getElementById('mapStage');
  if (!canvas || !stage) return;

  const isInteractive = Boolean((opts && opts.interactive !== undefined) ? opts.interactive : mapInteracting);

  const rect = stage.getBoundingClientRect();
  const cssW = Math.round(rect.width);
  const cssH = Math.round(rect.height);
  if (cssW < 2 || cssH < 2) return;
  // Exact physical device pixels so 1px lines & Thai labels stay razor-sharp on both PC and iPad
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = isInteractive ? 'low' : 'high';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetW, targetH);

  const bmOn = Boolean(projData.basemap && projData.basemap.enabled);
  if (!bmOn) {
    clearBasemapTilePending();
  }
  // Always fill crisp white so lowering Basemap Opacity smoothly fades imagery to white (not black)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);

  // Match SVG viewBox="0 0 900 720" preserveAspectRatio="xMidYMid meet"
  const fitScale = Math.min(cssW / 900, cssH / 720);
  const offX = (cssW - 900 * fitScale) / 2;
  const offY = (cssH - 720 * fitScale) / 2;

  const worldScale = fitScale * mapView.k;
  const useScreenSpace = worldScale > 400;
  const invK = 1 / mapView.k;
  const projSig = `${proj.px(100).toFixed(4)}_${proj.py(15).toFixed(4)}_${proj.px(101).toFixed(4)}`;

  // Visible world bounds for fast frustum culling
  const visMinX = (-offX) / worldScale - mapView.tx * invK - 20 * invK;
  const visMaxX = (cssW - offX) / worldScale - mapView.tx * invK + 20 * invK;
  const visMinY = (-offY) / worldScale - mapView.ty * invK - 20 * invK;
  const visMaxY = (cssH - offY) / worldScale - mapView.ty * invK + 20 * invK;

  const toSx = (lon) => offX + (mapView.tx + proj.px(lon) * mapView.k) * fitScale;
  const toSy = (lat) => offY + (mapView.ty + proj.py(lat) * mapView.k) * fitScale;

  ctx.save();
  if (useScreenSpace) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  } else {
    ctx.scale(dpr, dpr);
    ctx.translate(offX + mapView.tx * fitScale, offY + mapView.ty * fitScale);
    ctx.scale(worldScale, worldScale);
  }

  // Draw Satellite/Topo/OSM Basemap BEHIND vector layers (isolated try/catch so vectors always draw)
  if (bmOn) {
    try {
      const vpBounds = {
        minLon: Math.min(proj.toLon(visMinX), proj.toLon(visMaxX)),
        maxLon: Math.max(proj.toLon(visMinX), proj.toLon(visMaxX)),
        minLat: Math.min(proj.toLat(visMaxY), proj.toLat(visMinY)),
        maxLat: Math.max(proj.toLat(visMaxY), proj.toLat(visMinY))
      };
      const bmVt = { tx: offX + mapView.tx * fitScale, ty: offY + mapView.ty * fitScale, k: worldScale };
      const bmOpts = useScreenSpace
        ? {
            pad: 0,
            deferFetch: isInteractive,
            smoothingQuality: isInteractive ? 'low' : 'high',
            screenTransform: { offX, offY, tx: mapView.tx, ty: mapView.ty, k: mapView.k, fitScale, worldScale }
          }
        : {
            pad: 0.6 * invK,
            deferFetch: isInteractive,
            smoothingQuality: isInteractive ? 'low' : 'high'
          };
      drawEsriBasemapToCanvas(ctx, projData, proj, bmVt, vpBounds, scheduleMapTileRedraw, bmOpts);
    } catch (bmErr) {
      console.warn('Basemap render skipped:', bmErr);
    }
  }

  const ordered = [...projData.layers].reverse();
  const labelQueue = [];
  const skipLabels = isInteractive && !(mapDrag && mapDrag.kind === 'move_label');
  const visMinLon = Math.min(proj.toLon(visMinX), proj.toLon(visMaxX));
  const visMaxLon = Math.max(proj.toLon(visMinX), proj.toLon(visMaxX));
  const visMinLat = Math.min(proj.toLat(visMaxY), proj.toLat(visMinY));
  const visMaxLat = Math.max(proj.toLat(visMaxY), proj.toLat(visMinY));

  ordered.forEach((lyr) => {
    if (lyr.visible === false) return;
    const sp = getLayerSpatialIndex(lyr);
    let feats;
    if (sp) {
      const visIdxs = sp.index.queryIndices(visMinLon, visMinLat, visMaxLon, visMaxLat);
      if (!visIdxs.length) return;
      visIdxs.sort((a, b) => a - b);
      feats = visIdxs.map((idx) => sp.feats[idx]);
    } else {
      feats = liveFeatures(lyr);
      if (!feats.length) return;
    }

    const lbl = lyr.labels || {};
    const minLblZoom = Number(lbl.minZoom) || 0;
    const wantLabels = !skipLabels && Boolean(lbl.enabled && lbl.field) && (minLblZoom <= 0 || mapView.k >= minLblZoom);

    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      const st = getFeatureRenderStyle(lyr, f);
      if (st.hidden) continue;

      const cache = getFeatureCanvasCache(f, proj, projSig);
      if (cache.maxX < visMinX || cache.minX > visMaxX || cache.maxY < visMinY || cache.minY > visMaxY) {
        continue;
      }

      const uid = f.properties && f.properties.uid;
      const isSel = isFeatureSelected(lyr.id, uid);
      if (useScreenSpace) {
        drawFeatureDirectScreenSpace(ctx, f, proj, st, isSel, toSx, toSy, fitScale);
      } else {
        drawFeatureCacheOnCanvas(ctx, cache, st, invK, isSel);
      }

      if (wantLabels) {
        const rawVal = f.properties ? f.properties[lbl.field] : '';
        const textStr = formatLayerLabelText(rawVal, lbl);
        if (textStr !== '') {
          const rawFontSize = Number(lbl.fontSize) || 13;
          let skip = false;
          if (lbl.autoHide) {
            const screenW = cache.screenW * mapView.k;
            const estTextW = textStr.length * rawFontSize * 0.52;
            if (screenW < Math.max(26, estTextW * 0.7)) skip = true;
          }
          if (!skip) {
            let lx = cache.cx;
            let ly = cache.cy;
            if (f.properties && f.properties._lbl_lon !== undefined) {
              lx = proj.px(f.properties._lbl_lon);
              ly = proj.py(f.properties._lbl_lat);
            }
            // Convert to unscaled screen CSS pixels so Chromium/DirectWrite never quantizes tiny scaled fonts
            const sx = offX + (mapView.tx + lx * mapView.k) * fitScale;
            const sy = offY + (mapView.ty + ly * mapView.k) * fitScale;
            const screenFs = rawFontSize * fitScale;
            const isDraggingLabel = mapDrag && mapDrag.kind === 'move_label' && mapDrag.feat && mapDrag.feat.properties.uid === f.properties.uid;
            labelQueue.push({
              text: textStr,
              x: sx,
              y: sy,
              fontFamily: lbl.fontFamily || "'Inter', 'Sarabun', sans-serif",
              fontSize: isDraggingLabel ? screenFs * 1.15 : screenFs,
              color: isDraggingLabel ? '#2563eb' : (lbl.color || '#0f172a'),
              haloColor: isDraggingLabel ? '#ffffff' : (lbl.haloColor || '#ffffff'),
              haloWidth: (isDraggingLabel ? 4 : (lbl.haloWidth !== undefined ? Number(lbl.haloWidth) : 2.5)) * fitScale,
              bold: lbl.bold !== false,
              italic: Boolean(lbl.italic),
              opacity: lbl.opacity !== undefined ? Number(lbl.opacity) : 1,
              bgEnabled: Boolean(lbl.bgEnabled),
              bgColor: lbl.bgColor || '#ffffff',
              bgBorderColor: lbl.bgBorderColor || '#cbd5e1',
              bgOpacity: lbl.bgOpacity !== undefined ? Number(lbl.bgOpacity) : 0.88,
              bgPadding: (Number(lbl.bgPadding ?? 4)) * fitScale,
              bgRadius: (Number(lbl.bgRadius ?? 4)) * fitScale,
              rotation: Number(lbl.rotation) || 0,
              offsetX: (Number(lbl.offsetX) || 0) * fitScale,
              offsetY: (Number(lbl.offsetY) || 0) * fitScale,
              align: lbl.align || 'center',
              avoidOverlap: Boolean(lbl.avoidOverlap) && !isDraggingLabel
            });
          }
        }
      }
    }
  });

  ctx.restore();

  // Draw labels crisply in unscaled screen pixel space (matching Layout canvas precision!)
  if (labelQueue.length) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const placedBoxes = [];
    for (let i = 0; i < labelQueue.length; i++) {
      drawStyledCanvasLabel(ctx, labelQueue[i], placedBoxes);
    }
    ctx.restore();
  }
}

function renderMapVisualsOnly(opts) {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const proj = getEditorProjection(projData);
  const world = document.getElementById('map-world');
  if (world && world.hasAttribute('transform')) {
    world.removeAttribute('transform');
  }
  const bmOn = Boolean(projData.basemap && projData.basemap.enabled);
  const mapStageEl = document.getElementById('mapStage');
  const mapBgRectEl = document.getElementById('map-bg-rect');
  if (mapStageEl) mapStageEl.classList.toggle('has-basemap', bmOn);
  if (mapBgRectEl) mapBgRectEl.setAttribute('fill', 'transparent');
  const mapBmRoot = document.getElementById('map-basemap-root');
  if (mapBmRoot && mapBmRoot.firstChild) mapBmRoot.innerHTML = '';
  const mapLyrRoot = document.getElementById('map-layers-root');
  if (mapLyrRoot && mapLyrRoot.firstChild) mapLyrRoot.innerHTML = '';
  const mapLblRoot = document.getElementById('map-labels-root');
  if (mapLblRoot && mapLblRoot.firstChild) mapLblRoot.innerHTML = '';

  renderMapCanvas(projData, proj);
  updateMapScaleBarHud(projData, proj);
  if (actLyr) {
    const pillEl = document.getElementById('active-layer-pill');
    if (pillEl && pillEl.textContent !== actLyr.name) pillEl.textContent = actLyr.name;
    if (!(opts && opts.skipSummary)) {
      renderAreaSummaryPanel(projData, actLyr);
    }
  }
}

let mapDragVisualRaf = 0;
let mapDragVisualPending = { includeHandles: false, rawLl: null, pointerType: 'mouse' };
let mapHoverReticleRaf = 0;
let mapHoverPending = null; // { ll, pointerType, rawSvgPt }
let mapFreehandRaf = 0;
let freehandActive = false;
let freehandPoints = [];

// ~30Hz hover snap throttle keeps crosshair & rubber-band at 60-120fps on iPad without repeating snap every 8ms
const SNAP_HOVER_THROTTLE_MS = 32;
let _lastHoverSnapAt = 0;
let _lastHoverSnapSig = '';
let _lastHoverSnapResult = null;

function resetHoverSnapCache() {
  _lastHoverSnapAt = 0;
  _lastHoverSnapSig = '';
  _lastHoverSnapResult = null;
}

// Lightweight caches so rubber-band rAF preview never recalculates full polyline or polygon area every frame
let _draftLenCacheSig = '';
let _draftLenCacheKm = 0;
let _draftAreaLastAt = 0;
let _draftAreaCacheText = '';

function getCachedCommittedDraftLengthKm(pts) {
  if (!pts || pts.length < 2) return 0;
  const last = pts[pts.length - 1];
  const sig = `${pts.length}|${pts[0][0]},${pts[0][1]}|${last[0]},${last[1]}`;
  if (sig === _draftLenCacheSig) return _draftLenCacheKm;
  _draftLenCacheSig = sig;
  _draftLenCacheKm = window.TGISGeo.polylineLengthKm(pts);
  return _draftLenCacheKm;
}

function getActiveDraftPreviewColor(projData, actLyr) {
  let previewColor = '#2563eb';
  if (!actLyr || !actLyr.symbology) return previewColor;
  if (actLyr.symbology.mode === 'categorized' && projData.activeCategoryValue !== null) {
    const cat = (actLyr.symbology.categorized.categories || []).find((c) => String(c.value) === String(projData.activeCategoryValue));
    if (cat) previewColor = cat.fillColor;
  } else if (actLyr.symbology.single) {
    previewColor = actLyr.symbology.single.fillColor || actLyr.symbology.single.strokeColor || '#2563eb';
  }
  return previewColor;
}

function renderDraftBadgePillSvg(cx, cy, text, bgColor) {
  if (!text) return '';
  const bw = Math.max(52, text.length * 6.4 + 14);
  const bh = 19;
  const clampedX = Math.max(bw / 2 + 8, Math.min(900 - bw / 2 - 8, cx));
  const clampedY = Math.max(bh / 2 + 8, Math.min(720 - bh / 2 - 8, cy));
  return `
    <g pointer-events="none">
      <rect x="${(clampedX - bw / 2).toFixed(1)}" y="${(clampedY - bh / 2).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh}" rx="5" fill="${bgColor || '#182536'}" fill-opacity="0.9" stroke="#ffffff" stroke-width="1.2"/>
      <text x="${clampedX.toFixed(1)}" y="${(clampedY + 3.8).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="10.8" font-weight="700" font-family="Inter, Sarabun, sans-serif">${escapeXml(text)}</text>
    </g>`;
}

function cancelPendingMapDragFrame() {
  if (mapDragVisualRaf) {
    cancelAnimationFrame(mapDragVisualRaf);
    mapDragVisualRaf = 0;
  }
  mapDragVisualPending.includeHandles = false;
  mapDragVisualPending.rawLl = null;
}

function cancelPendingHoverReticle() {
  if (mapHoverReticleRaf) {
    cancelAnimationFrame(mapHoverReticleRaf);
    mapHoverReticleRaf = 0;
  }
  mapHoverPending = null;
  resetHoverSnapCache();
  if (mapFreehandRaf) {
    cancelAnimationFrame(mapFreehandRaf);
    mapFreehandRaf = 0;
  }
}

function scheduleMapDragVisualFrame(includeHandles, rawLl, pointerType) {
  if (includeHandles) mapDragVisualPending.includeHandles = true;
  if (rawLl) mapDragVisualPending.rawLl = rawLl;
  if (pointerType) mapDragVisualPending.pointerType = pointerType;
  if (mapDragVisualRaf) return;
  mapDragVisualRaf = requestAnimationFrame(() => {
    mapDragVisualRaf = 0;
    const incHandles = mapDragVisualPending.includeHandles;
    const ll = mapDragVisualPending.rawLl;
    const ptrType = mapDragVisualPending.pointerType || lastMapPointerType;
    mapDragVisualPending.includeHandles = false;
    mapDragVisualPending.rawLl = null;
    renderMapVisualsOnly({ skipSummary: true });
    if (incHandles) {
      const projData = currentProject();
      const proj = getEditorProjection(projData);
      renderMapHandlesOnly(projData, activeLayer(projData), proj);
      renderMapReticleOnly(ll, { pointerType: ptrType });
    }
  });
}

function scheduleMapHoverReticle(ll, opts) {
  const o = opts || {};
  mapHoverPending = {
    ll,
    pointerType: o.pointerType || lastMapPointerType || 'mouse',
    rawSvgPt: o.rawSvgPt || null
  };
  if (mapHoverReticleRaf) return;
  mapHoverReticleRaf = requestAnimationFrame(() => {
    mapHoverReticleRaf = 0;
    const pending = mapHoverPending;
    mapHoverPending = null;
    if (!pending || !pending.ll) return;
    const projData = currentProject();
    const proj = getEditorProjection(projData);
    const snapCtx = getActiveSketchSnapContext(projData);
    if (!snapEnabled) {
      hoverPoint = { coord: pending.ll, snapped: false };
    } else {
      const now = performance.now();
      const sig = `${mapView.k.toFixed(4)}|${draftPoints.length}|${mapMode}|${drawShape}|${editTool}|${pending.pointerType}`;
      if (now - _lastHoverSnapAt >= SNAP_HOVER_THROTTLE_MS || sig !== _lastHoverSnapSig || !_lastHoverSnapResult) {
        const res = snapCoordinate(proj, pending.ll, snapCtx.skipUid, pending.pointerType, snapCtx);
        _lastHoverSnapAt = now;
        _lastHoverSnapSig = sig;
        _lastHoverSnapResult = res;
        hoverPoint = res;
      } else if (_lastHoverSnapResult.snapped && _lastHoverSnapResult.coord) {
        const dSvg = Math.hypot(
          proj.px(pending.ll[0]) - proj.px(_lastHoverSnapResult.coord[0]),
          proj.py(pending.ll[1]) - proj.py(_lastHoverSnapResult.coord[1])
        ) * mapView.k;
        hoverPoint = dSvg < 10 ? _lastHoverSnapResult : { coord: pending.ll, snapped: false };
      } else {
        hoverPoint = { coord: pending.ll, snapped: false };
      }
    }
    // Lightweight rAF pass: update ONLY temporary rubber-band preview & reticle (no canvas or static handles rebuild!)
    renderMapDraftPreviewOnly(projData, activeLayer(projData), proj);
    renderMapReticleOnly(pending.ll, {
      pointerType: pending.pointerType,
      rawSvgPt: pending.rawSvgPt,
      parked: false
    });
  });
}

function scheduleMapFreehandFrame() {
  if (mapFreehandRaf) return;
  mapFreehandRaf = requestAnimationFrame(() => {
    mapFreehandRaf = 0;
    const projData = currentProject();
    const proj = getEditorProjection(projData);
    renderMapDraftPreviewOnly(projData, activeLayer(projData), proj);
  });
}

function renderMapDraftPreviewOnly(projDataArg, actLyrArg, projArg) {
  const previewEl = document.getElementById('map-draft-preview');
  if (!previewEl) return;
  const projData = projDataArg || currentProject();
  const actLyr = actLyrArg || activeLayer(projData);
  const proj = projArg || getEditorProjection(projData);
  const hx = (lon) => mapView.tx + proj.px(lon) * mapView.k;
  const hy = (lat) => mapView.ty + proj.py(lat) * mapView.k;

  const isCreateDrawing = mapMode === 'create' && drawShape !== 'copy' && actLyr;
  const isReshapeDrawing = mapMode === 'edit' && editTool === 'reshape' && Boolean(selectedFeatureRef);
  const activeHover = hoverPoint || touchAimPoint;

  if (!isCreateDrawing && !isReshapeDrawing) {
    if (previewEl.firstChild) previewEl.innerHTML = '';
    return;
  }

  let html = '';

  // Active Apple Pencil Freehand continuous stroke preview (zero heavy area calc per frame)
  if (freehandActive && freehandPoints.length >= 2) {
    const strokeCol = isReshapeDrawing ? '#ea580c' : getActiveDraftPreviewColor(projData, actLyr);
    let drawPts = freehandPoints;
    if (isCreateDrawing && drawShape === 'extend') {
      const extCtx = getResolvedLineExtendContext(projData);
      if (extCtx && extCtx.anchorPt) {
        drawPts = [extCtx.anchorPt, ...freehandPoints];
      }
    }
    const polyStr = drawPts.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
    if (isCreateDrawing && drawShape === 'poly' && drawPts.length >= 3) {
      html += `<polygon points="${polyStr}" fill="${strokeCol}" fill-opacity="0.24" stroke="${strokeCol}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
    } else {
      html += `<polyline points="${polyStr}" fill="none" stroke="${strokeCol}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    const tip = drawPts[drawPts.length - 1];
    html += `<circle cx="${hx(tip[0]).toFixed(1)}" cy="${hy(tip[1]).toFixed(1)}" r="4.5" fill="${strokeCol}" stroke="#ffffff" stroke-width="1.6"/>`;
    previewEl.innerHTML = html;
    return;
  }

  if (isCreateDrawing) {
    const previewColor = getActiveDraftPreviewColor(projData, actLyr);

    if (drawShape === 'extend') {
      const extCtx = getResolvedLineExtendContext(projData);
      if (extCtx) {
        const basePts = [extCtx.anchorPt, ...draftPoints];
        const previewPts = activeHover ? [...basePts, activeHover.coord] : basePts;
        if (previewPts.length >= 2) {
          const polyStr = previewPts.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
          html += `<polyline points="${polyStr}" fill="none" stroke="${previewColor}" stroke-width="3.2" stroke-dasharray="7 4" stroke-linecap="round" stroke-linejoin="round"/>`;
          let addKm = getCachedCommittedDraftLengthKm(basePts);
          if (activeHover && basePts.length >= 1) {
            const tail = basePts[basePts.length - 1];
            addKm += window.TGISGeo.haversineKm(tail[0], tail[1], activeHover.coord[0], activeHover.coord[1]);
          }
          if (addKm > 0) {
            const lastP = previewPts[previewPts.length - 1];
            html += renderDraftBadgePillSvg(hx(lastP[0]), hy(lastP[1]) - 22, `+${formatDraftDistanceLabel(addKm * 1000)}`, '#0f172a');
          }
        }
      }
    } else if (drawShape === 'line') {
      const previewPts = activeHover ? [...draftPoints, activeHover.coord] : draftPoints;
      if (previewPts.length >= 2) {
        const polyStr = previewPts.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
        html += `<polyline points="${polyStr}" fill="none" stroke="${previewColor}" stroke-width="3" stroke-dasharray="6 4" stroke-linecap="round" stroke-linejoin="round"/>`;
        let totalKm = getCachedCommittedDraftLengthKm(draftPoints);
        if (activeHover && draftPoints.length >= 1) {
          const tail = draftPoints[draftPoints.length - 1];
          totalKm += window.TGISGeo.haversineKm(tail[0], tail[1], activeHover.coord[0], activeHover.coord[1]);
        }
        if (totalKm > 0) {
          const lastP = previewPts[previewPts.length - 1];
          html += renderDraftBadgePillSvg(hx(lastP[0]), hy(lastP[1]) - 22, formatDraftDistanceLabel(totalKm * 1000), '#0f172a');
        }
      }
    } else if (drawShape === 'circle') {
      const edgePt = draftPoints[1] || (activeHover ? activeHover.coord : null);
      if (draftPoints.length >= 1 && edgePt) {
        // Use lighter 36-segment ring during interactive preview (72-segment geodesic ring on commit)
        const circleRing = buildDraftRing(draftPoints, edgePt, proj, 36);
        if (circleRing && circleRing.length >= 4) {
          const polyStr = circleRing.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
          html += `<polygon points="${polyStr}" fill="${previewColor}" fill-opacity="0.34" stroke="#0f172a" stroke-width="2" stroke-dasharray="5 4"/>`;
        }
        const cx = hx(draftPoints[0][0]), cy = hy(draftPoints[0][1]);
        const ex = hx(edgePt[0]), ey = hy(edgePt[1]);
        html += `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="#0f172a" stroke-width="1.8" stroke-dasharray="4 3"/>`;
        const radiusM = window.TGISGeo.haversineKm(draftPoints[0][0], draftPoints[0][1], edgePt[0], edgePt[1]) * 1000;
        if (radiusM > 0) {
          html += renderDraftBadgePillSvg((cx + ex) / 2, (cy + ey) / 2 - 14, `R = ${formatDraftDistanceLabel(radiusM)}`, '#1e3a8a');
        }
      }
    } else if (drawShape === 'poly' || drawShape === 'rect2' || drawShape === 'rect3') {
      const rectRing = drawShape === 'poly' ? null : buildDraftRing(draftPoints, activeHover ? activeHover.coord : null, proj);
      const previewPts = rectRing ? rectRing : (activeHover ? [...draftPoints, activeHover.coord] : draftPoints);
      if (previewPts.length >= 2) {
        const polyStr = previewPts.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
        html += `<polygon points="${polyStr}" fill="${previewColor}" fill-opacity="0.38" stroke="#0f172a" stroke-width="2" stroke-dasharray="5 4"/>`;
        if (previewPts.length >= 3) {
          const now = performance.now();
          if (now - _draftAreaLastAt >= 65 || !_draftAreaCacheText) {
            _draftAreaLastAt = now;
            const closedPreview = [...previewPts, previewPts[0]];
            const aKm = ringAreaSqKm(closedPreview);
            _draftAreaCacheText = aKm > 1e-8 ? formatDraftAreaLabel(aKm) : '';
          }
          if (_draftAreaCacheText) {
            let sumX = 0, sumY = 0;
            const cnt = rectRing ? rectRing.length - 1 : previewPts.length;
            for (let i = 0; i < cnt; i++) {
              sumX += hx(previewPts[i][0]);
              sumY += hy(previewPts[i][1]);
            }
            html += renderDraftBadgePillSvg(sumX / cnt, sumY / cnt, _draftAreaCacheText, '#0f172a');
          }
        }
      }
    }
  } else if (isReshapeDrawing) {
    const previewPts = activeHover ? [...draftPoints, activeHover.coord] : draftPoints;
    if (previewPts.length >= 2) {
      const polyStr = previewPts.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
      html += `<polyline points="${polyStr}" fill="none" stroke="#ea580c" stroke-width="3" stroke-dasharray="6 4" stroke-linecap="round"/>`;
    }
  }

  previewEl.innerHTML = html;
}


function renderMapPage(opts) {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const proj = getEditorProjection(projData);

  const world = document.getElementById('map-world');
  if (world && world.hasAttribute('transform')) {
    world.removeAttribute('transform');
  }

  syncBasemapControlsUI(projData);
  const bmOn = Boolean(projData.basemap && projData.basemap.enabled);
  const mapStageEl = document.getElementById('mapStage');
  const mapBgRectEl = document.getElementById('map-bg-rect');
  if (mapStageEl) mapStageEl.classList.toggle('has-basemap', bmOn);
  if (mapBgRectEl) mapBgRectEl.setAttribute('fill', 'transparent');

  const mapBmRoot = document.getElementById('map-basemap-root');
  if (mapBmRoot && mapBmRoot.firstChild) mapBmRoot.innerHTML = '';
  const mapLyrRoot = document.getElementById('map-layers-root');
  if (mapLyrRoot && mapLyrRoot.firstChild) mapLyrRoot.innerHTML = '';
  const mapLblRoot = document.getElementById('map-labels-root');
  if (mapLblRoot && mapLblRoot.firstChild) mapLblRoot.innerHTML = '';

  renderMapCanvas(projData, proj, { interactive: false });
  updateMapScaleBarHud(projData, proj);

  renderMapHandlesOnly(projData, actLyr, proj);
  renderMapDraftPreviewOnly(projData, actLyr, proj);
  renderMapReticleOnly();

  if (mapDeferredSidebarRaf) {
    cancelAnimationFrame(mapDeferredSidebarRaf);
    mapDeferredSidebarRaf = 0;
  }
  if (opts && opts.deferSidebar) {
    mapDeferredSidebarRaf = requestAnimationFrame(() => {
      mapDeferredSidebarRaf = 0;
      const p = currentProject();
      renderMapSidebar(p, activeLayer(p));
    });
  } else {
    renderMapSidebar(projData, actLyr);
  }
}

function renderMapHandlesOnly(projDataArg, actLyrArg, projArg) {
  const projData = projDataArg || currentProject();
  const actLyr = actLyrArg || activeLayer(projData);
  const proj = projArg || getEditorProjection(projData);
  const hx = (lon) => mapView.tx + proj.px(lon) * mapView.k;
  const hy = (lat) => mapView.ty + proj.py(lat) * mapView.k;

  let handlesHtml = '';
  // Vertex & midpoint handles ONLY appear in Edit -> Vertex mode (keeps Select mode 100% safe!)
  if (selectedFeatureRef && mapMode === 'edit' && editTool === 'vertex') {
    const selLyr = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
    const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
    if (selFeat && selFeat.geometry) {
      const gKind = window.TGISGeo.geomKindOf(selFeat.geometry);
      if (gKind === 'point') {
        const pts = selFeat.geometry.type === 'Point' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
        pts.forEach((pt, vi) => {
          const vx = hx(pt[0]), vy = hy(pt[1]);
          const isAct = selectedVertex && selectedVertex[0] === 0 && selectedVertex[1] === 0 && selectedVertex[2] === vi;
          handlesHtml += `<circle data-vtx="0,0,${vi}" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="20" fill="transparent" stroke="none"/>`;
          handlesHtml += `<circle data-vtx="0,0,${vi}" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="${isAct ? 12 : 9.5}" fill="${isAct ? '#dc2626' : '#ffffff'}" stroke="#dc2626" stroke-width="2.6"/>`;
        });
      } else if (gKind === 'line') {
        const lines = selFeat.geometry.type === 'LineString' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
        lines.forEach((line, li) => {
          for (let i = 0; i < line.length - 1; i++) {
            const mx = (hx(line[i][0]) + hx(line[i + 1][0])) / 2;
            const my = (hy(line[i][1]) + hy(line[i + 1][1])) / 2;
            handlesHtml += `<circle data-mid="${li},0,${i}" cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="18" fill="transparent" stroke="none"/>`;
            handlesHtml += `<circle data-mid="${li},0,${i}" cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="7.5" fill="#ffffff" stroke="#0f172a" stroke-width="1.8"/>`;
          }
          for (let i = 0; i < line.length; i++) {
            const vx = hx(line[i][0]), vy = hy(line[i][1]);
            const isAct = selectedVertex && selectedVertex[0] === li && selectedVertex[1] === 0 && selectedVertex[2] === i;
            handlesHtml += `<circle data-vtx="${li},0,${i}" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="18" fill="transparent" stroke="none"/>`;
            handlesHtml += `<circle data-vtx="${li},0,${i}" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="${isAct ? 12 : 9.5}" fill="${isAct ? '#dc2626' : '#ffffff'}" stroke="#dc2626" stroke-width="2.6"/>`;
          }
        });
      } else {
        const polys = selFeat.geometry.type === 'Polygon' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
        polys.forEach((poly, pi) => {
          poly.forEach((ring, ri) => {
            const segCount = (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1])
              ? ring.length - 1
              : ring.length;
            for (let i = 0; i < segCount; i++) {
              const nextIdx = (i + 1) % ring.length;
              const mx = (hx(ring[i][0]) + hx(ring[nextIdx][0])) / 2;
              const my = (hy(ring[i][1]) + hy(ring[nextIdx][1])) / 2;
              handlesHtml += `<circle data-mid="${pi},${ri},${i}" cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="18" fill="transparent" stroke="none"/>`;
              handlesHtml += `<circle data-mid="${pi},${ri},${i}" cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="7.5" fill="#ffffff" stroke="#0f172a" stroke-width="1.8"/>`;
            }
            for (let i = 0; i < segCount; i++) {
              const vx = hx(ring[i][0]);
              const vy = hy(ring[i][1]);
              const isAct = selectedVertex && selectedVertex[0] === pi && selectedVertex[1] === ri && selectedVertex[2] === i;
              handlesHtml += `<circle data-vtx="${pi},${ri},${i}" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="18" fill="transparent" stroke="none"/>`;
              handlesHtml += `<circle data-vtx="${pi},${ri},${i}" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="${isAct ? 12 : 9.5}" fill="${isAct ? '#dc2626' : '#ffffff'}" stroke="#dc2626" stroke-width="2.6"/>`;
            }
          });
        });
      }
    }
  }

  const isCreateDrawing = mapMode === 'create' && drawShape !== 'copy' && actLyr;
  const isReshapeDrawing = mapMode === 'edit' && editTool === 'reshape';

  if (isCreateDrawing) {
    if (drawShape === 'extend') {
      const extCtx = getResolvedLineExtendContext(projData);
      if (extCtx) {
        // Draw clickable Start (S) & End (E) endpoint handles for every part of the selected line
        extCtx.lines.forEach((ln, li) => {
          if (!ln || !ln.length) return;
          const ends = [
            { kind: 'start', pt: ln[0], label: 'S', color: '#16a34a' },
            { kind: 'end', pt: ln[ln.length - 1], label: 'E', color: '#ea580c' }
          ];
          ends.forEach((item) => {
            const ex = hx(item.pt[0]);
            const ey = hy(item.pt[1]);
            const isActiveEnd = extCtx.partIdx === li && extCtx.end === item.kind;
            // Active endpoint uses pointer-events="none" so Pencil/mouse can start or snap directly onto the latest endpoint!
            // Inactive endpoint stays clickable so user can tap it to switch Start <-> End.
            if (isActiveEnd) {
              handlesHtml += `<g pointer-events="none">`;
              handlesHtml += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="16" fill="${item.color}" fill-opacity="0.22" stroke="${item.color}" stroke-width="2.2" stroke-dasharray="4 3"/>`;
              handlesHtml += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="11.5" fill="${item.color}" stroke="#ffffff" stroke-width="2.4"/>`;
              handlesHtml += `<text x="${ex.toFixed(1)}" y="${(ey + 3.8).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="800" font-family="Inter, sans-serif">${item.label}</text>`;
              handlesHtml += `</g>`;
            } else {
              handlesHtml += `<g data-extend-end="${li},${item.kind}" style="cursor:pointer;">`;
              handlesHtml += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="22" fill="transparent" stroke="none"/>`;
              handlesHtml += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="9.5" fill="${item.color}" stroke="#ffffff" stroke-width="2.4"/>`;
              handlesHtml += `<text x="${ex.toFixed(1)}" y="${(ey + 3.8).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="800" font-family="Inter, sans-serif">${item.label}</text>`;
              handlesHtml += `</g>`;
            }
          });
        });
      }
      draftPoints.forEach(([lo, la], idx) => {
        handlesHtml += `<circle cx="${hx(lo).toFixed(1)}" cy="${hy(la).toFixed(1)}" r="${idx === draftPoints.length - 1 ? 8.5 : 6.5}" fill="#ffffff" stroke="#0f172a" stroke-width="2"/>`;
      });
    } else if (drawShape === 'line') {
      draftPoints.forEach(([lo, la], idx) => {
        handlesHtml += `<circle cx="${hx(lo).toFixed(1)}" cy="${hy(la).toFixed(1)}" r="${idx === 0 ? 9.5 : 6.8}" fill="${idx === 0 ? '#16a34a' : '#ffffff'}" stroke="#0f172a" stroke-width="1.8"/>`;
      });
    } else if (drawShape === 'circle') {
      draftPoints.forEach(([lo, la], idx) => {
        handlesHtml += `<circle cx="${hx(lo).toFixed(1)}" cy="${hy(la).toFixed(1)}" r="${idx === 0 ? 9 : 6.5}" fill="${idx === 0 ? '#dc2626' : '#ffffff'}" stroke="#0f172a" stroke-width="2"/>`;
      });
    } else if (drawShape === 'poly' || drawShape === 'rect2' || drawShape === 'rect3') {
      draftPoints.forEach(([lo, la], idx) => {
        handlesHtml += `<circle cx="${hx(lo).toFixed(1)}" cy="${hy(la).toFixed(1)}" r="${idx === 0 ? 9.5 : 6.8}" fill="${idx === 0 ? '#dc2626' : '#ffffff'}" stroke="#0f172a" stroke-width="1.8"/>`;
      });
    }
  } else if (isReshapeDrawing) {
    draftPoints.forEach(([lo, la]) => {
      handlesHtml += `<circle cx="${hx(lo).toFixed(1)}" cy="${hy(la).toFixed(1)}" r="7.5" fill="#ea580c" stroke="#ffffff" stroke-width="2"/>`;
    });
  }

  // Interactive Measure Overlay (Distance / Azimuth / Area)
  if (measureActive && measurePoints.length && window.TGISField) {
    const pts = measurePoints;
    const m = window.TGISField.computeMeasureMetrics(pts, measureMode);
    const polyCoords = pts.map(([lo, la]) => `${hx(lo).toFixed(1)},${hy(la).toFixed(1)}`).join(' ');
    if (measureMode === 'area' && pts.length >= 3) {
      handlesHtml += `<polygon points="${polyCoords}" fill="#f97316" fill-opacity="0.22" stroke="#ea580c" stroke-width="2.4" stroke-dasharray="7 4" pointer-events="none"/>`;
    } else if (pts.length >= 2) {
      handlesHtml += `<polyline points="${polyCoords}" fill="none" stroke="#ea580c" stroke-width="2.6" stroke-dasharray="7 4" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>`;
    }
    // Segment midpoint distance + azimuth pills
    m.segments.forEach((seg) => {
      const mx = hx(seg.mid[0]);
      const my = hy(seg.mid[1]);
      const bw = seg.label.length * 6.2 + 12;
      const bh = 17;
      handlesHtml += `<rect x="${(mx - bw / 2).toFixed(1)}" y="${(my - bh / 2).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh}" rx="4" fill="#182536" fill-opacity="0.88" pointer-events="none"/>`;
      handlesHtml += `<text x="${mx.toFixed(1)}" y="${(my + 3.6).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700" font-family="Inter, sans-serif" pointer-events="none">${escapeXml(seg.label)}</text>`;
    });
    pts.forEach(([lo, la], idx) => {
      handlesHtml += `<circle cx="${hx(lo).toFixed(1)}" cy="${hy(la).toFixed(1)}" r="5.5" fill="${idx === 0 ? '#ea580c' : '#ffffff'}" stroke="#ea580c" stroke-width="2" pointer-events="none"/>`;
    });
  }

  // Quick Search Coordinate Target Pin Overlay
  if (searchTargetPin && isFinite(searchTargetPin.lon) && isFinite(searchTargetPin.lat)) {
    const px = hx(searchTargetPin.lon);
    const py = hy(searchTargetPin.lat);
    handlesHtml += `
      <g pointer-events="none">
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="14" fill="#dc2626" fill-opacity="0.16" stroke="#dc2626" stroke-width="1.6"/>
        <line x1="${(px - 10).toFixed(1)}" y1="${py.toFixed(1)}" x2="${(px + 10).toFixed(1)}" y2="${py.toFixed(1)}" stroke="#dc2626" stroke-width="1.6"/>
        <line x1="${px.toFixed(1)}" y1="${(py - 10).toFixed(1)}" x2="${px.toFixed(1)}" y2="${(py + 10).toFixed(1)}" stroke="#dc2626" stroke-width="1.6"/>
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="#dc2626" stroke="#ffffff" stroke-width="1.5"/>
      </g>
    `;
  }

  document.getElementById('map-handles').innerHTML = handlesHtml;
}

function populateFieldSelect(selectEl, keys, currentVal, emptyOptionText) {
  let html = '';
  if (emptyOptionText) {
    html += `<option value="">${escapeXml(emptyOptionText)}</option>`;
  }
  const set = new Set(keys);
  if (currentVal && currentVal !== '') set.add(currentVal);
  set.forEach((k) => {
    html += `<option value="${escapeXml(k)}" ${String(currentVal) === String(k) ? 'selected' : ''}>${escapeXml(k)}</option>`;
  });
  selectEl.innerHTML = html;
}

// Layer Cloud Sync Fingerprint, Groups, Popover Menu & Touch/Mouse Drag Reorder Helpers
function computeLayerCloudSig(lyr) {
  if (lyr && lyr._repoPreset && !lyr._repoPresetDirty) {
    return `${lyr.name}|${lyr.group || ''}|preset:${lyr._repoPreset.path}:${lyr._repoPreset.count || 0}|${JSON.stringify(lyr.symbology || {})}|${JSON.stringify(lyr.labels || {})}`;
  }
  const live = liveFeatures(lyr);
  let latestUpd = '';
  let uidHash = 0;
  for (let i = 0; i < live.length; i++) {
    const p = live[i].properties || {};
    const u = String(p.updated || '');
    if (u > latestUpd) latestUpd = u;
    const idStr = String(p.uid || i);
    for (let j = 0; j < idStr.length; j++) uidHash = ((uidHash << 5) - uidHash + idStr.charCodeAt(j)) | 0;
  }
  return `${lyr.name}|${lyr.group || ''}|${live.length}|${latestUpd}|${uidHash}|${JSON.stringify(lyr.symbology || {})}|${JSON.stringify(lyr.labels || {})}|${JSON.stringify(lyr.fieldSchema || {})}`;
}

function isLayerCloudDirty(lyr) {
  if (!lyr || !lyr.cloud || !lyr.cloud.provider) return false;
  return lyr.cloud.syncedSig !== computeLayerCloudSig(lyr);
}

function markLayerCloudSynced(lyr, patch) {
  lyr.cloud = {
    ...(lyr.cloud || {}),
    ...(patch || {}),
    syncedSig: computeLayerCloudSig(lyr)
  };
  delete lyr._cloudRemoteNewer;
}

function refreshLayerCloudBadges() {
  const proj = currentProject();
  if (!proj) return;
  document.querySelectorAll('#layers-panel-list [data-lyr-cloud-save]').forEach((btn) => {
    const id = btn.getAttribute('data-lyr-cloud-save');
    const lyr = (proj.layers || []).find((l) => l.id === id);
    if (!lyr || !lyr.cloud) return;
    const dirty = isLayerCloudDirty(lyr);
    btn.classList.toggle('is-dirty', dirty);
    const icon = btn.querySelector('.ms-icon');
    if (icon && lyr.cloud.provider === 'gdrive') {
      icon.textContent = dirty ? 'cloud_upload' : 'cloud_done';
    }
    btn.title = dirty
      ? 'Unsaved edits — tap to Save now'
      : (lyr.cloud.provider === 'localfile' ? 'Local File — tap to Save' : 'Synced with Google Drive — tap to Save');
  });
}

let pendingCloudConflict = null;
let openCloudHubModal = () => {};
let onCloudProjectSaved = null;
const savingLayerIds = new Set();
let isProjectCloudSaving = false;
let isProjectCloudSyncing = false;
let projectCloudLastError = '';
const projectLastSyncCheckMap = new Map(); // projectId -> timestamp ms
const AUTO_SYNC_COOLDOWN_MS = 15000;

function resolveCloudProfileForMeta(cloudMeta, explicitProfile) {
  if (explicitProfile && explicitProfile.url) return explicitProfile;
  if (!window.TGISCloud) return null;
  if (typeof window.TGISCloud.findMatchingProfile === 'function') {
    return window.TGISCloud.findMatchingProfile(cloudMeta || {});
  }
  return (cloudMeta && cloudMeta.profileId ? window.TGISCloud.getProfileById(cloudMeta.profileId) : null)
    || window.TGISCloud.getActiveProfile();
}

function openCloudConflictModal(target, remoteUpdatedAt, onPull, onOverwrite, onCopy, opts) {
  const o = opts || {};
  pendingCloudConflict = { target, onPull, onOverwrite, onCopy };
  const tStr = window.TGISCloud ? window.TGISCloud.formatCloudTime(remoteUpdatedAt) : remoteUpdatedAt;
  const kindLabel = o.kind === 'project' ? 'Project file' : 'Layer file';
  const displayName = o.fileName || (target && target.cloud && target.cloud.fileName) || (target && target.name) || 'File';
  document.getElementById('cloud-conflict-msg').innerHTML =
    `${kindLabel} <b>${escapeXml(displayName)}</b> was updated on Google Drive at <b>${escapeXml(tStr)}</b>. Choose how to proceed:`;
  document.getElementById('cloud-conflict-modal').classList.remove('hidden');
}

function closeCloudConflictModal() {
  pendingCloudConflict = null;
  document.getElementById('cloud-conflict-modal').classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Project-Level Google Drive Sync (strictly isolated from Layer `lyr.cloud`)
// ---------------------------------------------------------------------------
function getProjectDriveFileId(proj) {
  if (!proj || typeof proj !== 'object') return '';
  if (typeof proj.projectDriveFileId === 'string' && proj.projectDriveFileId.trim()) {
    return proj.projectDriveFileId.trim();
  }
  if (proj.cloud && typeof proj.cloud === 'object' && proj.cloud.fileId) {
    return String(proj.cloud.fileId).trim();
  }
  return '';
}

function getProjectCloudFileName(proj) {
  const raw = (proj && proj.name) || 'TGIS_Project';
  const base = (window.TGISIO && typeof window.TGISIO.sanitizeFilename === 'function')
    ? window.TGISIO.sanitizeFilename(raw, 'TGIS_Project')
    : String(raw).replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_');
  return `${base}.json`;
}

function isProjectRenamedFromCloud(proj) {
  if (!proj || !getProjectDriveFileId(proj)) return false;
  const linkedName = (proj.cloud && proj.cloud.fileName) ? String(proj.cloud.fileName).trim() : '';
  if (!linkedName) return false;
  return getProjectCloudFileName(proj).toLowerCase() !== linkedName.toLowerCase();
}

function computeProjectCloudSig(proj) {
  if (!proj || typeof proj !== 'object') return '';
  const layerSigs = (proj.layers || []).map((l) =>
    `${l.id}:${l.visible !== false ? 1 : 0}:${computeLayerCloudSig(l)}`
  ).join('||');
  const layoutSig = (proj.layoutElements || []).map((el) =>
    `${el.id}:${el.x}:${el.y}:${el.w}:${el.h}:${el.text || el.title || ''}:${(el.items || []).length}`
  ).join('|');
  const metaSig = JSON.stringify({
    name: proj.name || '',
    reportDate: proj.reportDate || '',
    dmsStepDeg: proj.dmsStepDeg,
    areaDecimals: proj.areaDecimals,
    pageConfig: proj.pageConfig || null,
    reportMapView: proj.reportMapView || null,
    basemap: proj.basemap || null,
    reportOptions: proj.reportOptions || null,
    layerGroups: proj.layerGroups || [],
    groupStates: proj.groupStates || {}
  });
  return `${metaSig}##${layoutSig}##${layerSigs}`;
}

function isProjectCloudDirty(proj) {
  if (!proj || !getProjectDriveFileId(proj)) return false;
  if (isProjectRenamedFromCloud(proj)) return true;
  if (!proj.cloud || !proj.cloud.syncedSig) return true;
  return proj.cloud.syncedSig !== computeProjectCloudSig(proj);
}

function markProjectCloudSynced(proj, patch) {
  if (!proj) return;
  const p = patch || {};
  const nextFileId = String(p.fileId || getProjectDriveFileId(proj) || '').trim();
  proj.projectDriveFileId = nextFileId;
  proj.cloud = {
    ...(proj.cloud || {}),
    ...p,
    provider: 'gdrive',
    fileId: nextFileId,
    syncedSig: computeProjectCloudSig(proj)
  };
  delete proj._cloudRemoteNewer;
}

function refreshProjectCloudStatusUI() {
  const proj = typeof currentProject === 'function' ? currentProject() : null;
  const fileId = getProjectDriveFileId(proj);
  const linked = Boolean(fileId);
  const renamed = linked && isProjectRenamedFromCloud(proj);
  const dirty = linked && isProjectCloudDirty(proj);
  const hasRemoteUpdate = Boolean(linked && proj && proj._cloudRemoteNewer && proj._cloudRemoteNewer.updatedAt);
  const busy = isProjectCloudSaving || isProjectCloudSyncing;
  const linkedName = (proj && proj.cloud && proj.cloud.fileName) ? String(proj.cloud.fileName) : '';
  const updatedStr = (proj && proj.cloud && proj.cloud.updatedAt && window.TGISCloud)
    ? window.TGISCloud.formatCloudTime(proj.cloud.updatedAt)
    : '';
  const remoteTimeStr = (hasRemoteUpdate && window.TGISCloud)
    ? window.TGISCloud.formatCloudTime(proj._cloudRemoteNewer.updatedAt)
    : '';
  const safeName = getProjectCloudFileName(proj);

  // 1. Compact Topbar Project Cloud Save Button (separate from Layer icons)
  const topBtn = document.getElementById('btn-topbar-save-project');
  if (topBtn) {
    topBtn.disabled = busy;
    topBtn.classList.toggle('is-saving', isProjectCloudSaving);
    topBtn.classList.toggle('is-dirty', !busy && !projectCloudLastError && (dirty || renamed));
    topBtn.classList.toggle('is-synced', !busy && !projectCloudLastError && linked && !dirty && !renamed && !hasRemoteUpdate);
    topBtn.classList.toggle('is-update-available', !busy && !projectCloudLastError && hasRemoteUpdate && !dirty && !renamed);
    topBtn.classList.toggle('is-error', !busy && Boolean(projectCloudLastError));
    const iconEl = topBtn.querySelector('.ms-icon');
    if (iconEl) {
      if (isProjectCloudSaving) iconEl.textContent = 'refresh';
      else if (projectCloudLastError) iconEl.textContent = 'cloud_off';
      else if (renamed) iconEl.textContent = 'file_copy';
      else if (linked && !dirty) iconEl.textContent = 'cloud_done';
      else iconEl.textContent = 'cloud_upload';
    }
    if (isProjectCloudSaving) {
      topBtn.title = 'Saving project to Google Drive…';
    } else if (projectCloudLastError) {
      topBtn.title = `Project save failed: ${projectCloudLastError} — click to retry`;
    } else if (renamed) {
      topBtn.title = `Project renamed — save as new Drive file "${safeName}"`;
    } else if (linked && dirty) {
      topBtn.title = `Unsaved project edits — overwrite "${linkedName || safeName}" on Drive`;
    } else if (linked) {
      topBtn.title = `Project synced (${linkedName || safeName}${updatedStr ? ' · ' + updatedStr : ''}) — click to overwrite`;
    } else {
      topBtn.title = `Save project "${safeName}" to Google Drive`;
    }
  }

  // 1b. Compact Topbar Sync / Pull Latest Button (shown only when project is linked to Drive)
  const syncBtn = document.getElementById('btn-topbar-sync-project');
  if (syncBtn) {
    syncBtn.classList.toggle('hidden', !linked);
    syncBtn.disabled = busy;
    syncBtn.classList.toggle('is-saving', isProjectCloudSyncing);
    syncBtn.classList.toggle('is-update-available', !busy && hasRemoteUpdate);
    if (isProjectCloudSyncing) {
      syncBtn.title = 'Checking / syncing latest version from Google Drive…';
    } else if (hasRemoteUpdate) {
      syncBtn.title = `Update available on Google Drive (${remoteTimeStr}) — click to sync latest`;
    } else {
      syncBtn.title = `Check & pull latest "${linkedName || safeName}" from Google Drive`;
    }
  }

  // 2. Cloud Hub Dedicated Project Status Bar (separate from Layer Save)
  const pillEl = document.getElementById('cloud-project-status-pill');
  const fileEl = document.getElementById('cloud-project-file-label');
  const saveBtn = document.getElementById('btn-cloud-save-project');
  const copyBtn = document.getElementById('btn-cloud-save-project-copy');
  const pullBtn = document.getElementById('btn-cloud-pull-project');

  if (pillEl) {
    pillEl.classList.remove('is-synced', 'is-dirty', 'is-saving', 'is-update-available', 'is-error');
    if (isProjectCloudSaving) {
      pillEl.classList.add('is-saving');
      pillEl.textContent = 'Saving…';
    } else if (isProjectCloudSyncing) {
      pillEl.classList.add('is-saving');
      pillEl.textContent = 'Syncing…';
    } else if (projectCloudLastError) {
      pillEl.classList.add('is-error');
      pillEl.textContent = 'Failed';
    } else if (hasRemoteUpdate) {
      pillEl.classList.add('is-update-available');
      pillEl.textContent = 'Update Available';
    } else if (renamed) {
      pillEl.classList.add('is-dirty');
      pillEl.textContent = 'Renamed';
    } else if (linked && dirty) {
      pillEl.classList.add('is-dirty');
      pillEl.textContent = 'Unsaved';
    } else if (linked) {
      pillEl.classList.add('is-synced');
      pillEl.textContent = 'Synced';
    } else {
      pillEl.textContent = 'Local';
    }
  }

  if (fileEl) {
    if (isProjectCloudSaving) {
      fileEl.textContent = `Uploading ${safeName}…`;
      fileEl.title = `Uploading ${safeName} to Google Drive`;
    } else if (isProjectCloudSyncing) {
      fileEl.textContent = `Checking ${linkedName || safeName} on Drive…`;
      fileEl.title = `Checking ${linkedName || safeName} on Google Drive`;
    } else if (projectCloudLastError) {
      fileEl.textContent = projectCloudLastError;
      fileEl.title = projectCloudLastError;
    } else if (hasRemoteUpdate) {
      fileEl.textContent = `${linkedName || safeName} · Newer (${remoteTimeStr})`;
      fileEl.title = `Newer version found on Google Drive (${remoteTimeStr}) — click Pull Update`;
    } else if (renamed) {
      fileEl.textContent = `${safeName} (new file)`;
      fileEl.title = `Renamed from "${linkedName}" — will save as a new Drive file without overwriting the old one`;
    } else if (linked) {
      fileEl.textContent = linkedName || safeName;
      fileEl.title = `${linkedName || safeName}${updatedStr ? ' · Updated ' + updatedStr : ''}`;
    } else {
      fileEl.textContent = safeName;
      fileEl.title = `Not linked to Drive yet`;
    }
  }

  if (saveBtn) {
    saveBtn.disabled = busy;
    if (isProjectCloudSaving) {
      saveBtn.innerHTML = '<span aria-hidden="true" class="ms-icon is-spin" style="font-size:15px;">refresh</span><span>Saving…</span>';
      saveBtn.title = 'Saving project to Google Drive…';
    } else if (renamed) {
      saveBtn.innerHTML = '<span aria-hidden="true" class="ms-icon" style="font-size:15px;">file_copy</span><span>Save as New</span>';
      saveBtn.title = `Save renamed project as "${safeName}" without overwriting "${linkedName}"`;
    } else if (linked) {
      saveBtn.innerHTML = '<span aria-hidden="true" class="ms-icon" style="font-size:15px;">save</span><span>Overwrite Project</span>';
      saveBtn.title = `Overwrite "${linkedName || safeName}" on Google Drive`;
    } else {
      saveBtn.innerHTML = '<span aria-hidden="true" class="ms-icon" style="font-size:15px;">save</span><span>Save Project</span>';
      saveBtn.title = `Save "${safeName}" to Google Drive`;
    }
  }

  if (pullBtn) {
    pullBtn.classList.toggle('hidden', !linked);
    pullBtn.disabled = busy;
    pullBtn.classList.toggle('active', hasRemoteUpdate && !busy);
    if (isProjectCloudSyncing) {
      pullBtn.innerHTML = '<span aria-hidden="true" class="ms-icon is-spin" style="font-size:15px;">sync</span><span>Syncing…</span>';
    } else if (hasRemoteUpdate) {
      pullBtn.innerHTML = '<span aria-hidden="true" class="ms-icon" style="font-size:15px;">cloud_download</span><span>Pull Update</span>';
    } else {
      pullBtn.innerHTML = '<span aria-hidden="true" class="ms-icon" style="font-size:15px;">sync</span><span>Sync Latest</span>';
    }
  }

  if (copyBtn) {
    copyBtn.classList.toggle('hidden', !linked || renamed);
    copyBtn.disabled = busy;
  }
}

async function checkAndSyncProjectFromCloud(projData, opts) {
  const o = opts || {};
  const proj = projData || (typeof currentProject === 'function' ? currentProject() : null);
  if (!proj || !window.TGISCloud || typeof window.TGISCloud.getFileMeta !== 'function') return { checked: false };
  if (isProjectCloudSaving || isProjectCloudSyncing) return { checked: false, busy: true };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (!o.silent) showStatus('Offline — cannot check Google Drive right now.', true);
    return { checked: false, offline: true };
  }

  const now = Date.now();
  const lastAt = projectLastSyncCheckMap.get(proj.id) || 0;
  if (!o.forceCheck && (now - lastAt) < AUTO_SYNC_COOLDOWN_MS) {
    return { checked: false, throttled: true };
  }

  const fileId = getProjectDriveFileId(proj);
  const linkedLayers = o.checkLayers !== false
    ? (proj.layers || []).filter((l) => l && l.cloud && l.cloud.provider === 'gdrive' && l.cloud.fileId)
    : [];

  if (!fileId && !linkedLayers.length) {
    if (!o.silent) showStatus('Project is not linked to Google Drive yet.', false);
    return { checked: false, unlinked: true };
  }

  projectLastSyncCheckMap.set(proj.id, now);
  isProjectCloudSyncing = true;
  if (!o.silent) projectCloudLastError = '';
  refreshProjectCloudStatusUI();

  let projectPulled = false;
  let projectRemoteNewer = false;
  let layersPulled = 0;
  let layersNeedReview = 0;

  try {
    // 1) Check full project file on Google Drive
    if (fileId) {
      const profile = resolveCloudProfileForMeta(proj.cloud);
      if (profile && profile.url) {
        try {
          const metaRes = await window.TGISCloud.getFileMeta(profile, fileId, {
            folderId: (proj.cloud && proj.cloud.folderId) || '',
            kind: 'project',
            timeoutMs: o.silent ? 10000 : 18000
          });
          if (metaRes && metaRes.ok && metaRes.file && metaRes.file.updatedAt) {
            const rMs = Date.parse(metaRes.file.updatedAt);
            const lMs = Date.parse((proj.cloud && proj.cloud.updatedAt) || '');
            const isNewer = isFinite(rMs) && (!isFinite(lMs) || rMs > lMs + 1500);

            if (isNewer) {
              projectRemoteNewer = true;
              const dirty = isProjectCloudDirty(proj);
              if (!dirty && o.autoPullIfClean !== false) {
                isProjectCloudSyncing = false;
                projectPulled = await pullProjectFromCloud(proj, { silent: false, auto: true, profile });
                if (projectPulled) {
                  // Project pull already refreshed the entire workspace including layers
                  return { checked: true, projectPulled: true, layersPulled: 0 };
                }
              } else {
                proj._cloudRemoteNewer = {
                  updatedAt: metaRes.file.updatedAt,
                  fileName: metaRes.file.name || (proj.cloud && proj.cloud.fileName) || getProjectCloudFileName(proj)
                };
                const tStr = window.TGISCloud.formatCloudTime(metaRes.file.updatedAt);
                if (!o.silent) {
                  openCloudConflictModal(
                    proj,
                    metaRes.file.updatedAt,
                    () => pullProjectFromCloud(proj, { profile }),
                    () => saveProjectToCloud(proj, { force: true, profile }),
                    () => saveProjectToCloud(proj, { saveAsNew: true, force: true, profile }),
                    { kind: 'project', fileName: proj._cloudRemoteNewer.fileName }
                  );
                } else {
                  showStatus(`Newer version on Drive (${tStr}) — local edits pending, click Sync to resolve`, false);
                }
              }
            } else {
              delete proj._cloudRemoteNewer;
              if (!o.silent && !linkedLayers.length) {
                const tStr = window.TGISCloud.formatCloudTime(metaRes.file.updatedAt);
                showStatus(`Up to date (${metaRes.file.name || proj.name} · ${tStr})`, false);
              }
            }
          }
        } catch (err) {
          if (!o.silent) {
            projectCloudLastError = (err && err.message) || 'Sync check failed';
            showStatus('Sync check failed: ' + projectCloudLastError, true);
          }
        }
      } else if (!o.silent) {
        showStatus('Cloud Hub profile missing — open Setup to reconnect.', true);
      }
    }

    // 2) Check Drive-linked individual layers (catches layer-only edits made on iPad/PC)
    if (linkedLayers.length && !projectPulled) {
      for (let i = 0; i < linkedLayers.length; i++) {
        const lyr = linkedLayers[i];
        if (!lyr || !lyr.cloud || !lyr.cloud.fileId) continue;
        const lyrProfile = resolveCloudProfileForMeta(lyr.cloud);
        if (!lyrProfile || !lyrProfile.url) continue;
        try {
          const lMeta = await window.TGISCloud.getFileMeta(lyrProfile, lyr.cloud.fileId, {
            folderId: lyr.cloud.folderId || '',
            kind: 'layer',
            timeoutMs: o.silent ? 10000 : 15000
          });
          if (lMeta && lMeta.ok && lMeta.file && lMeta.file.updatedAt) {
            const rMs = Date.parse(lMeta.file.updatedAt);
            const lMs = Date.parse(lyr.cloud.updatedAt || '');
            if (isFinite(rMs) && (!isFinite(lMs) || rMs > lMs + 1500)) {
              if (!isLayerCloudDirty(lyr) && o.autoPullIfClean !== false) {
                const pulled = await pullLayerFromCloud(lyr, { silent: true, profile: lyrProfile });
                if (pulled) layersPulled++;
              } else {
                lyr._cloudRemoteNewer = { updatedAt: lMeta.file.updatedAt, fileName: lMeta.file.name || lyr.name };
                layersNeedReview++;
              }
            } else {
              delete lyr._cloudRemoteNewer;
            }
          }
        } catch (_) {}
      }
      if (layersPulled > 0) {
        showStatus(`Synced ${layersPulled} layer(s) from Drive`, false);
      } else if (layersNeedReview > 0 && !projectRemoteNewer) {
        showStatus(`Newer layer version on Drive (${layersNeedReview} layer(s) have local edits)`, false);
      } else if (!o.silent && !fileId && !projectRemoteNewer) {
        showStatus('All layers are up to date with Drive', false);
      }
    }
  } finally {
    isProjectCloudSyncing = false;
    refreshProjectCloudStatusUI();
  }

  return { checked: true, projectPulled, projectRemoteNewer, layersPulled, layersNeedReview };
}

async function saveProjectToCloud(projData, opts) {
  const o = opts || {};
  const proj = projData || (typeof currentProject === 'function' ? currentProject() : null);
  if (!proj) return false;
  if (isProjectCloudSaving) {
    showStatus('Project save is already in progress…', false);
    return false;
  }

  const profile = resolveCloudProfileForMeta(proj.cloud, o.profile);
  if (!profile || !profile.url) {
    showStatus('Cloud Hub not connected — opening Setup…', true);
    openCloudHubModal('setup');
    return false;
  }

  const linkedFileId = getProjectDriveFileId(proj);
  const renamed = isProjectRenamedFromCloud(proj);
  const isNewCopy = Boolean(o.saveAsNew);
  const willCreateNew = isNewCopy || renamed || !linkedFileId;

  const baseName = getProjectCloudFileName(proj);
  let fileName = o.fileName || baseName;
  if (!/\.json$/i.test(fileName)) fileName += '.json';
  if (isNewCopy && !o.rebindDeleted && !renamed) {
    const stamp = new Date().toISOString().slice(11, 16).replace(':', '');
    fileName = fileName.replace(/\.json$/i, `_copy_${stamp}.json`);
  }

  const targetFolderId = willCreateNew
    ? (o.folderId || (proj.cloud && proj.cloud.folderId) || profile.projectsFolderId || profile.rootFolderId || '')
    : ((proj.cloud && proj.cloud.folderId) || o.folderId || profile.projectsFolderId || profile.rootFolderId || '');
  const targetFileId = willCreateNew ? '' : linkedFileId;
  const expectedUpdatedAt = (!willCreateNew && proj.cloud) ? (proj.cloud.updatedAt || '') : '';

  isProjectCloudSaving = true;
  projectCloudLastError = '';
  refreshProjectCloudStatusUI();
  showStatus(willCreateNew ? `Saving "${fileName}" to Google Drive…` : `Overwriting "${fileName}" on Google Drive…`, false);
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-project-save', 95000) : 0;

  let rebindPrompt = false;
  try {
    // Yield one frame so locked/saving UI renders before serialization of large projects
    await new Promise((r) => setTimeout(r, 16));
    // When creating a new Drive file (Save Copy / Renamed / First Save), strip any old Drive fileId from payload
    const smart = buildSmartCloudProjectJson(proj, { stripProjectCloudLink: willCreateNew });
    const byteSize = new Blob([smart.json]).size;
    const kbSize = (byteSize / 1024).toFixed(0);

    const res = await window.TGISCloud.saveTextFile(profile, {
      fileId: targetFileId,
      folderId: targetFolderId,
      fileName,
      mimeType: 'application/json',
      content: smart.json,
      expectedUpdatedAt,
      force: Boolean(o.force),
      overwriteByName: willCreateNew ? false : undefined,
      timeoutMs: 90000
    });

    if (res && res.conflict) {
      isProjectCloudSaving = false;
      refreshProjectCloudStatusUI();
      openCloudConflictModal(
        proj,
        res.remoteUpdatedAt,
        () => pullProjectFromCloud(proj, { profile }),
        () => saveProjectToCloud(proj, { ...o, force: true, profile }),
        () => saveProjectToCloud(proj, { ...o, folderId: targetFolderId, saveAsNew: true, force: true, profile }),
        { kind: 'project', fileName: res.fileName || fileName }
      );
      return false;
    }

    const savedFile = (res && res.file) || {};
    const finalFileId = savedFile.id || targetFileId;
    const finalName = savedFile.name || fileName;
    const finalUpdatedAt = savedFile.updatedAt || new Date().toISOString();

    // Sync local project name on Save Copy so it doesn't immediately flip into "Renamed" loop
    if (isNewCopy && !o.rebindDeleted && !renamed) {
      const nextProjName = finalName.replace(/\.json$/i, '').trim();
      if (nextProjName) {
        proj.name = nextProjName;
        if (typeof renderProjectDropdown === 'function') renderProjectDropdown();
      }
    }

    markProjectCloudSynced(proj, {
      profileId: profile.id,
      profileUrl: profile.url || '',
      rootFolderId: profile.rootFolderId || '',
      fileId: finalFileId,
      folderId: targetFolderId,
      fileName: finalName,
      updatedAt: finalUpdatedAt
    });
    projectLastSyncCheckMap.set(proj.id, Date.now());
    if (window.TGISCloud && typeof window.TGISCloud.recordRecentFile === 'function') {
      window.TGISCloud.recordRecentFile(profile.id, {
        id: finalFileId,
        name: finalName,
        size: savedFile.size || byteSize,
        updatedAt: finalUpdatedAt,
        folderId: targetFolderId,
        kind: 'project'
      });
    }
    saveStore();
    showStatus(`${willCreateNew ? 'Saved' : 'Overwrote'} "${finalName}" (${kbSize} KB) on ${profile.name}`, false);
    if (typeof onCloudProjectSaved === 'function') onCloudProjectSaved();
    return true;
  } catch (err) {
    const msg = (err && err.message) ? err.message : 'Unknown error';
    if (!willCreateNew && /not in Cloud Hub or was deleted|not found/i.test(msg)) {
      rebindPrompt = true;
    } else {
      projectCloudLastError = msg;
      showStatus('Project save failed: ' + msg, true);
    }
  } finally {
    isProjectCloudSaving = false;
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
    refreshProjectCloudStatusUI();
  }

  if (rebindPrompt) {
    if (confirm(`Linked Drive file "${fileName}" was deleted or moved. Save as a new file on Google Drive?`)) {
      return await saveProjectToCloud(proj, { ...o, saveAsNew: true, rebindDeleted: true, force: true });
    }
    projectCloudLastError = 'Linked file not found on Drive';
    refreshProjectCloudStatusUI();
    showStatus('Linked Drive file not found — save cancelled', true);
  }
  return false;
}

async function pullProjectFromCloud(projData, opts) {
  const o = opts || {};
  const proj = projData || (typeof currentProject === 'function' ? currentProject() : null);
  const fileId = getProjectDriveFileId(proj);
  if (!proj || !fileId) {
    if (!o.silent) showStatus('This project is not linked to Google Drive.', true);
    return false;
  }
  if (isProjectCloudSaving) return false;
  const profile = resolveCloudProfileForMeta(proj.cloud, o.profile);
  if (!profile || !profile.url) {
    if (!o.silent) showStatus('Cloud Hub profile missing — open Setup to reconnect.', true);
    return false;
  }

  isProjectCloudSaving = true;
  projectCloudLastError = '';
  refreshProjectCloudStatusUI();
  if (!o.silent) {
    showStatus(o.auto ? `Syncing latest "${proj.name}" from Drive…` : `Pulling latest "${proj.name}" from Google Drive…`, false);
  }
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-project-pull', 90000) : 0;
  try {
    const res = await window.TGISCloud.readFile(profile, fileId, { timeoutMs: 90000 });
    const parsed = JSON.parse(res.file.content);
    if (!parsed || parsed.type !== 'GISReportStudioProject' || !parsed.project || !Array.isArray(parsed.project.layers)) {
      throw new Error('Remote file is not a valid TGIS project.');
    }
    await rehydrateSmartProjectPayload(parsed);
    const remote = typeof normalizeProject === 'function' ? normalizeProject(parsed.project) : parsed.project;
    const keepId = proj.id;
    const keepFolderId = (proj.cloud && proj.cloud.folderId) || profile.projectsFolderId || profile.rootFolderId || '';
    Object.keys(proj).forEach((k) => { delete proj[k]; });
    Object.assign(proj, remote, { id: keepId });
    if (typeof normalizeProject === 'function') normalizeProject(proj);
    // Clear stale pre-pull undo entries belonging to this project
    if (Array.isArray(undoStack)) {
      for (let i = undoStack.length - 1; i >= 0; i--) {
        if (undoStack[i] && undoStack[i].projectId === keepId) undoStack.splice(i, 1);
      }
    }
    markProjectCloudSynced(proj, {
      profileId: profile.id,
      profileUrl: profile.url || '',
      rootFolderId: profile.rootFolderId || '',
      fileId: res.file.id,
      folderId: keepFolderId,
      fileName: res.file.name,
      updatedAt: res.file.updatedAt
    });
    projectLastSyncCheckMap.set(proj.id, Date.now());
    selectedFeatureRef = null;
    selectedFeatureRefs = [];
    selectedVertex = null;
    selectedElementId = proj.layoutElements && proj.layoutElements[0] ? proj.layoutElements[0].id : null;
    saveStore();
    renderProjectDropdown();
    renderMapPage();
    markLayoutDirty();
    if (!o.silent) {
      const tStr = window.TGISCloud.formatCloudTime ? window.TGISCloud.formatCloudTime(res.file.updatedAt) : '';
      showStatus(
        o.auto
          ? `Synced latest from Drive ("${res.file.name}"${tStr ? ' · ' + tStr : ''})`
          : `Pulled latest "${res.file.name}"${tStr ? ' · ' + tStr : ''}`,
        false
      );
    }
    return true;
  } catch (err) {
    projectCloudLastError = err.message;
    if (!o.silent) showStatus('Pull project failed: ' + err.message, true);
    return false;
  } finally {
    isProjectCloudSaving = false;
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
    refreshProjectCloudStatusUI();
  }
}

async function saveLayerToStorage(lyr, opts) {
  const o = opts || {};
  if (!lyr) return false;
  if (savingLayerIds.has(lyr.id)) {
    showStatus(`"${lyr.name}" is already saving…`, false);
    return false;
  }
  if (lyr.cloud && lyr.cloud.provider === 'localfile' && !o.profile) {
    try {
      const res = await window.TGISCloud.saveLayerToLocalFile(lyr, triggerFileDownload);
      if (!res.saved) return false;
      markLayerCloudSynced(lyr, { provider: 'localfile', fileName: res.fileName, updatedAt: new Date().toISOString() });
      saveStore();
      renderMapPage();
      showStatus(res.mode === 'direct' ? `Saved "${res.fileName}" directly to disk` : `Downloaded updated "${res.fileName}"`, false);
      return true;
    } catch (err) {
      showStatus('Local file save failed: ' + err.message, true);
      return false;
    }
  }

  const profile = resolveCloudProfileForMeta(lyr.cloud, o.profile);
  if (!profile || !profile.url) {
    showStatus('Cloud Hub not connected — opening Setup…', true);
    openCloudHubModal('setup');
    return false;
  }

  const isNewCopy = Boolean(o.saveAsNew);
  const targetFolderId = o.folderId || (lyr.cloud && lyr.cloud.folderId) || profile.layersFolderId || profile.rootFolderId || '';
  let fileName = o.fileName || (lyr.cloud && lyr.cloud.fileName) || `${window.TGISIO.sanitizeFilename(lyr.name, 'Layer')}.geojson`;
  if (!/\.(geojson|json)$/i.test(fileName)) fileName += '.geojson';
  if (isNewCopy && !o.rebindDeleted) {
    const stamp = new Date().toISOString().slice(11, 16).replace(':', '');
    fileName = fileName.replace(/\.(geojson|json)$/i, `_copy_${stamp}.geojson`);
  }
  let existingFileId = '';
  if (!isNewCopy) {
    const sameFolder = !o.folderId || (lyr.cloud && lyr.cloud.folderId === targetFolderId);
    const sameProfile = !o.profile || (lyr.cloud && window.TGISCloud.isSameCloudProfile
      ? window.TGISCloud.isSameCloudProfile(lyr.cloud, profile)
      : (lyr.cloud && lyr.cloud.profileId === profile.id));
    if (lyr.cloud && lyr.cloud.provider === 'gdrive' && lyr.cloud.fileId && sameFolder && sameProfile) {
      existingFileId = lyr.cloud.fileId;
    } else if (Array.isArray(o.folderFiles)) {
      const nameLower = fileName.toLowerCase();
      const match = o.folderFiles.find((f) => String(f.name || '').toLowerCase() === nameLower);
      if (match && match.id) existingFileId = match.id;
    }
  }

  savingLayerIds.add(lyr.id);
  showStatus(`Saving "${lyr.name}" to Google Drive…`, false);
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-save') : 0;
  let rebindPrompt = false;
  try {
    const content = window.TGISCloud.serializeLayerForCloud(lyr);
    const res = await window.TGISCloud.saveTextFile(profile, {
      fileId: existingFileId,
      folderId: targetFolderId,
      fileName,
      mimeType: 'application/geo+json',
      content,
      expectedUpdatedAt: (!isNewCopy && lyr.cloud) ? (lyr.cloud.updatedAt || '') : '',
      force: Boolean(o.force),
      overwriteByName: o.overwriteByName !== undefined ? Boolean(o.overwriteByName) : (isNewCopy ? false : undefined)
    });

    if (res && res.conflict) {
      openCloudConflictModal(
        lyr,
        res.remoteUpdatedAt,
        () => pullLayerFromCloud(lyr, { profile }),
        () => saveLayerToStorage(lyr, { ...o, force: true, profile }),
        () => saveLayerToStorage(lyr, { ...o, folderId: targetFolderId, saveAsNew: true, profile }),
        { kind: 'layer', fileName: res.fileName || fileName }
      );
      return false;
    }

    markLayerCloudSynced(lyr, {
      provider: 'gdrive',
      profileId: profile.id,
      profileUrl: profile.url || '',
      rootFolderId: profile.rootFolderId || '',
      fileId: res.file.id,
      folderId: targetFolderId,
      fileName: res.file.name,
      updatedAt: res.file.updatedAt
    });
    if (window.TGISCloud && typeof window.TGISCloud.recordRecentFile === 'function') {
      window.TGISCloud.recordRecentFile(profile.id, {
        id: res.file.id,
        name: res.file.name,
        size: res.file.size || content.length,
        updatedAt: res.file.updatedAt,
        folderId: targetFolderId,
        kind: 'layer'
      });
    }
    saveStore();
    renderMapPage();
    showStatus(`Saved "${res.file.name}" to ${profile.name}`, false);
    return true;
  } catch (err) {
    const msg = (err && err.message) ? err.message : 'Unknown error';
    if (!isNewCopy && existingFileId && /not in Cloud Hub or was deleted|not found/i.test(msg)) {
      rebindPrompt = true;
    } else {
      showStatus('Cloud save failed: ' + msg, true);
    }
  } finally {
    savingLayerIds.delete(lyr.id);
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
  if (rebindPrompt) {
    if (confirm(`Linked Drive layer "${fileName}" was deleted or moved. Save as a new file on Google Drive?`)) {
      return await saveLayerToStorage(lyr, { ...o, profile, saveAsNew: true, rebindDeleted: true, force: true });
    }
    showStatus('Linked Drive layer not found — save cancelled', true);
  }
  return false;
}

async function pullLayerFromCloud(lyr, opts) {
  const o = opts || {};
  if (!lyr || !lyr.cloud || lyr.cloud.provider !== 'gdrive' || !lyr.cloud.fileId) {
    if (!o.silent) showStatus('This layer is not linked to Google Drive.', true);
    return false;
  }
  const profile = resolveCloudProfileForMeta(lyr.cloud, o.profile);
  if (!profile || !profile.url) {
    if (!o.silent) showStatus('Cloud Hub profile missing — open Setup to reconnect.', true);
    return false;
  }
  if (!o.silent) showStatus(`Pulling latest "${lyr.name}" from Google Drive…`, false);
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-pull') : 0;
  try {
    const res = await window.TGISCloud.readFile(profile, lyr.cloud.fileId);
    const parsed = JSON.parse(res.file.content);
    const rawFeats = Array.isArray(parsed.features) ? parsed.features : [];
    const nextFeats = [];
    rawFeats.forEach((f, idx) => {
      if (!f || !f.geometry) return;
      const norm = normalizeGeometry(f.geometry, store.utmZone);
      if (!norm) return;
      nextFeats.push({
        type: 'Feature',
        properties: {
          uid: (f.properties && f.properties.uid) || `cloud_${Date.now().toString(36)}_${idx}`,
          deleted: false,
          updated: (f.properties && f.properties.updated) || res.file.updatedAt,
          ...(f.properties || {})
        },
        geometry: norm
      });
    });
    pushUndo({ kind: 'layer-edit', layer: lyr });
    lyr.features = nextFeats;
    const meta = parsed.tgisLayerMeta;
    if (meta && typeof meta === 'object') {
      if (meta.symbology) lyr.symbology = meta.symbology;
      if (meta.labels) lyr.labels = meta.labels;
      if (meta.fieldSchema) lyr.fieldSchema = meta.fieldSchema;
      if (meta.group !== undefined) lyr.group = String(meta.group || '').trim();
    }
    if (typeof normalizeLayer === 'function') normalizeLayer(lyr);
    invalidateLayerSpatialIndex(lyr);
    markLayerCloudSynced(lyr, {
      provider: 'gdrive',
      profileId: profile.id,
      profileUrl: profile.url || '',
      rootFolderId: profile.rootFolderId || '',
      fileId: res.file.id,
      fileName: res.file.name,
      updatedAt: res.file.updatedAt
    });
    saveStore();
    syncMapToolbarUI();
    renderMapPage();
    markLayoutDirty();
    if (!o.silent) showStatus(`Pulled latest "${res.file.name}" (${nextFeats.length} features)`, false);
    return true;
  } catch (err) {
    if (!o.silent) showStatus('Pull from Cloud failed: ' + err.message, true);
    return false;
  } finally {
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}

function getProjectGroupNames(projData) {
  const set = new Set();
  (projData.layerGroups || []).forEach((g) => {
    const s = String(g || '').trim();
    if (s) set.add(s);
  });
  (projData.layers || []).forEach((l) => {
    const s = String(l.group || '').trim();
    if (s) set.add(s);
  });
  return Array.from(set);
}

function closeLayerPopover() {
  const pop = document.getElementById('layer-action-popover');
  if (pop) pop.classList.add('hidden');
}

function positionPopover(pop, anchorEl) {
  pop.classList.remove('hidden');
  const aRect = anchorEl.getBoundingClientRect();
  const pRect = pop.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = aRect.right - pRect.width;
  if (left < 8) left = aRect.left;
  if (left + pRect.width > vw - 8) left = Math.max(8, vw - pRect.width - 8);
  let top = aRect.bottom + 4;
  if (top + pRect.height > vh - 12) top = Math.max(8, aRect.top - pRect.height - 4);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function moveLayerInProject(projData, srcId, targetId, position, targetGroup) {
  const srcIdx = projData.layers.findIndex((l) => l.id === srcId);
  if (srcIdx < 0) return;
  const srcLyr = projData.layers[srcIdx];
  const nextGroup = String(targetGroup || '').trim();
  if (srcId === targetId && String(srcLyr.group || '') === nextGroup) return;

  pushUndo({ kind: 'layer-meta' });
  projData.layers.splice(srcIdx, 1);
  srcLyr.group = nextGroup;
  if (nextGroup && !(projData.layerGroups || []).includes(nextGroup)) {
    projData.layerGroups = projData.layerGroups || [];
    projData.layerGroups.push(nextGroup);
  }

  if (position === 'into-group') {
    const firstInGrp = projData.layers.findIndex((l) => String(l.group || '') === nextGroup);
    if (firstInGrp >= 0) projData.layers.splice(firstInGrp, 0, srcLyr);
    else projData.layers.unshift(srcLyr);
    if (projData.groupStates && projData.groupStates[nextGroup]) {
      projData.groupStates[nextGroup].collapsed = false;
    }
  } else if (targetId) {
    const tIdx = projData.layers.findIndex((l) => l.id === targetId);
    if (tIdx >= 0) {
      projData.layers.splice(position === 'after' ? tIdx + 1 : tIdx, 0, srcLyr);
    } else {
      projData.layers.push(srcLyr);
    }
  } else {
    projData.layers.push(srcLyr);
  }

  saveStore();
  renderMapPage();
  markLayoutDirty();
}

function openLayerActionPopover(anchorEl, projData, lyr) {
  const pop = document.getElementById('layer-action-popover');
  if (!pop) return;
  const groups = getProjectGroupNames(projData);
  const curGrp = String(lyr.group || '').trim();
  const groupButtons = groups.map((g) => `
    <button type="button" class="layer-popover-item" data-pop-setgrp="${escapeXml(g)}">
      <span aria-hidden="true" class="ms-icon" style="font-size:15px;color:var(--accent);">${g === curGrp ? 'check' : 'folder'}</span>
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(g)}</span>
    </button>
  `).join('');

  const isDesktopGpkg = Boolean(
    window.TGISPlatform && window.TGISPlatform.isDesktop &&
    lyr.localGpkgSource && lyr.localGpkgSource.filePath && lyr.localGpkgSource.tableName
  );
  const gpkgDirty = isDesktopGpkg && typeof isLayerGpkgDirty === 'function' && isLayerGpkgDirty(lyr);
  const gpkgFileShort = isDesktopGpkg ? (lyr.localGpkgSource.fileName || lyr.localGpkgSource.filePath.replace(/^.*[\\/]/, '')) : '';
  const gpkgSection = isDesktopGpkg ? `
    <div class="layer-popover-sep"></div>
    <button type="button" class="layer-popover-item" data-pop-act="gpkg-save" title="${escapeXml(`${gpkgFileShort} › ${lyr.localGpkgSource.tableName}`)}">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;color:${gpkgDirty ? '#d97706' : 'var(--accent)'};">save</span>
      <span>${gpkgDirty ? 'Save .gpkg •' : 'Save .gpkg'}</span>
      <span style="margin-left:auto;font-size:10.5px;color:var(--fg-muted);max-width:92px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(lyr.localGpkgSource.tableName)}</span>
    </button>
  ` : '';

  const isCloudLinked = Boolean(lyr.cloud && lyr.cloud.provider);
  const isGdrive = Boolean(lyr.cloud && lyr.cloud.provider === 'gdrive');
  const dirty = isLayerCloudDirty(lyr);
  const cloudSection = isCloudLinked ? `
    <div class="layer-popover-sep"></div>
    <div class="layer-popover-lbl">${isGdrive ? 'Google Drive Sync' : 'Local File'}</div>
    <button type="button" class="layer-popover-item" data-pop-act="cloud-save">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;color:${dirty ? '#d97706' : 'var(--accent)'};">${isGdrive ? 'cloud_upload' : 'save'}</span>
      <span>${isGdrive ? (dirty ? 'Save to Drive (Unsaved)' : 'Save to Drive') : 'Save Local File'}</span>
    </button>
    ${isGdrive ? `
      <button type="button" class="layer-popover-item" data-pop-act="cloud-pull">
        <span aria-hidden="true" class="ms-icon" style="font-size:16px;">cloud_download</span>
        <span>Pull Latest from Drive</span>
      </button>
    ` : ''}
    <button type="button" class="layer-popover-item" data-pop-act="cloud-unlink">
      <span aria-hidden="true" class="ms-icon" style="font-size:15px;">cloud_off</span>
      <span>Unlink Storage</span>
    </button>
  ` : `
    <div class="layer-popover-sep"></div>
    <button type="button" class="layer-popover-item" data-pop-act="cloud-push-new">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;color:var(--accent);">cloud_upload</span>
      <span>Save to Cloud Hub…</span>
    </button>
  `;

  pop.innerHTML = `
    <button type="button" class="layer-popover-item" data-pop-act="attr">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;color:var(--accent);">table_chart</span>
      <span>Attribute Table</span>
    </button>
    <button type="button" class="layer-popover-item" data-pop-act="zoom">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">zoom_in</span>
      <span>Zoom to Layer</span>
    </button>
    <button type="button" class="layer-popover-item" data-pop-act="rename">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">edit</span>
      <span>Rename Layer</span>
    </button>
    <button type="button" class="layer-popover-item" data-pop-act="dup">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">content_copy</span>
      <span>Duplicate Layer</span>
    </button>
    <button type="button" class="layer-popover-item" data-pop-act="export">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;color:var(--accent);">download</span>
      <span>Export Layer…</span>
    </button>
    ${lyr.geometryType === 'line' && window.TGISBridge ? `
      <button type="button" class="layer-popover-item" data-pop-act="send-flight-index">
        <span aria-hidden="true" class="ms-icon" style="font-size:16px;color:var(--accent);">flight</span>
        <span>Send to Flight Index</span>
      </button>
    ` : ''}
    ${gpkgSection}
    ${cloudSection}
    <div class="layer-popover-sep"></div>
    <div class="layer-popover-lbl">Group</div>
    ${groupButtons}
    <button type="button" class="layer-popover-item" data-pop-act="newgrp">
      <span aria-hidden="true" class="ms-icon" style="font-size:15px;">create_new_folder</span>
      <span>+ New Group…</span>
    </button>
    ${curGrp ? `
      <button type="button" class="layer-popover-item" data-pop-act="ungroup">
        <span aria-hidden="true" class="ms-icon" style="font-size:15px;">folder_off</span>
        <span>Remove from Group</span>
      </button>
    ` : ''}
    <div class="layer-popover-sep"></div>
    <button type="button" class="layer-popover-item danger" data-pop-act="delete">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">delete</span>
      <span>Delete Layer</span>
    </button>
  `;
  positionPopover(pop, anchorEl);

  pop.querySelectorAll('[data-pop-setgrp]').forEach((b) => {
    b.addEventListener('click', () => {
      const grp = b.getAttribute('data-pop-setgrp') || '';
      closeLayerPopover();
      moveLayerInProject(projData, lyr.id, null, 'into-group', grp);
      showStatus(`Moved "${lyr.name}" to group "${grp}"`, false);
    });
  });

  pop.querySelectorAll('[data-pop-act]').forEach((b) => {
    b.addEventListener('click', async () => {
      const act = b.getAttribute('data-pop-act');
      closeLayerPopover();
      if (act === 'attr') {
        openAttrModal(lyr.id);
      } else if (act === 'zoom') {
        zoomToSpecificLayer(projData, lyr);
      } else if (act === 'rename') {
        const next = (window.TGISPlatform && window.TGISPlatform.promptText)
          ? await window.TGISPlatform.promptText('Rename layer:', lyr.name)
          : prompt('Rename layer:', lyr.name);
        if (next && next.trim()) {
          lyr.name = next.trim();
          saveStore();
          renderMapPage();
          markLayoutDirty();
        }
      } else if (act === 'dup') {
        const prevActive = projData.activeLayerId;
        const copy = JSON.parse(JSON.stringify(lyr));
        copy.id = 'lyr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        copy.name = `${lyr.name} (Copy)`;
        // Unlink duplicated layer from original Drive file, local .gpkg table, and Flight Index bridgeKey
        delete copy.cloud;
        delete copy.localGpkgSource;
        delete copy.bridgeKey;
        delete copy._cloudRemoteNewer;
        pushUndo({ kind: 'layer-add', layerId: copy.id, prevActiveLayerId: prevActive });
        const srcIdx = projData.layers.findIndex((x) => x.id === lyr.id);
        projData.layers.splice(Math.max(0, srcIdx), 0, copy);
        projData.activeLayerId = copy.id;
        saveStore();
        renderMapPage();
        markLayoutDirty();
        showStatus(`Duplicated layer "${copy.name}"`, false);
      } else if (act === 'export') {
        openExportModal(lyr.id);
      } else if (act === 'send-flight-index') {
        sendLineLayerToFlightIndex(projData, lyr);
      } else if (act === 'gpkg-save') {
        if (typeof window.__tgisCatalogSaveSingleGpkgLayer === 'function') {
          window.__tgisCatalogSaveSingleGpkgLayer(lyr);
        }
      } else if (act === 'cloud-save') {
        saveLayerToStorage(lyr);
      } else if (act === 'cloud-pull') {
        pullLayerFromCloud(lyr);
      } else if (act === 'cloud-unlink') {
        delete lyr.cloud;
        saveStore();
        renderMapPage();
        showStatus(`Unlinked "${lyr.name}" from storage (kept in app)`, false);
      } else if (act === 'cloud-push-new') {
        projData.activeLayerId = lyr.id;
        saveStore();
        renderMapPage();
        openCloudHubModal('browser');
      } else if (act === 'newgrp') {
        const name = (window.TGISPlatform && window.TGISPlatform.promptText)
          ? await window.TGISPlatform.promptText('New group name:', '')
          : prompt('New group name:');
        if (name && name.trim()) {
          const grp = name.trim();
          moveLayerInProject(projData, lyr.id, null, 'into-group', grp);
          showStatus(`Moved "${lyr.name}" into new group "${grp}"`, false);
        }
      } else if (act === 'ungroup') {
        pushUndo({ kind: 'layer-meta' });
        lyr.group = '';
        saveStore();
        renderMapPage();
        showStatus(`Removed "${lyr.name}" from group`, false);
      } else if (act === 'delete') {
        const idx = projData.layers.findIndex((l) => l.id === lyr.id);
        if (idx < 0) return;
        pushUndo({ kind: 'layer-del', index: idx, layer: lyr, prevActiveLayerId: projData.activeLayerId });
        projData.layers = projData.layers.filter((l) => l.id !== lyr.id);
        if (projData.activeLayerId === lyr.id) {
          projData.activeLayerId = projData.layers[0] ? projData.layers[0].id : null;
        }
        if (selectedFeatureRef && selectedFeatureRef.layerId === lyr.id) {
          clearAllMapSelection();
        }
        saveStore();
        renderMapPage();
        markLayoutDirty();
        showStatus(`Deleted layer "${lyr.name}"`, false);
      }
    });
  });
}

function openGroupActionPopover(anchorEl, projData, grpName) {
  const pop = document.getElementById('layer-action-popover');
  if (!pop) return;
  pop.innerHTML = `
    <button type="button" class="layer-popover-item" data-gpop="rename">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">edit</span>
      <span>Rename Group</span>
    </button>
    <button type="button" class="layer-popover-item" data-gpop="ungroup">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">folder_off</span>
      <span>Ungroup All Layers</span>
    </button>
    <div class="layer-popover-sep"></div>
    <button type="button" class="layer-popover-item danger" data-gpop="delete">
      <span aria-hidden="true" class="ms-icon" style="font-size:16px;">delete</span>
      <span>Delete Group &amp; Layers</span>
    </button>
  `;
  positionPopover(pop, anchorEl);

  pop.querySelectorAll('[data-gpop]').forEach((b) => {
    b.addEventListener('click', async () => {
      const act = b.getAttribute('data-gpop');
      closeLayerPopover();
      if (act === 'rename') {
        const next = (window.TGISPlatform && window.TGISPlatform.promptText)
          ? await window.TGISPlatform.promptText('Rename group:', grpName)
          : prompt('Rename group:', grpName);
        if (!next || !next.trim() || next.trim() === grpName) return;
        const newName = next.trim();
        pushUndo({ kind: 'layer-meta' });
        projData.layers.forEach((l) => { if (l.group === grpName) l.group = newName; });
        projData.layerGroups = (projData.layerGroups || []).map((g) => (g === grpName ? newName : g));
        if (projData.groupStates && projData.groupStates[grpName]) {
          projData.groupStates[newName] = projData.groupStates[grpName];
          delete projData.groupStates[grpName];
        }
        saveStore();
        renderMapPage();
      } else if (act === 'ungroup') {
        pushUndo({ kind: 'layer-meta' });
        projData.layers.forEach((l) => { if (l.group === grpName) l.group = ''; });
        projData.layerGroups = (projData.layerGroups || []).filter((g) => g !== grpName);
        if (projData.groupStates) delete projData.groupStates[grpName];
        saveStore();
        renderMapPage();
        showStatus(`Ungrouped "${grpName}"`, false);
      } else if (act === 'delete') {
        const inGrp = projData.layers.filter((l) => l.group === grpName);
        if (inGrp.length && !confirm(`Delete group "${grpName}" and its ${inGrp.length} layer(s)?`)) return;
        const removed = [];
        for (let i = 0; i < projData.layers.length; i++) {
          if (projData.layers[i].group === grpName) {
            removed.push({ index: i, layer: projData.layers[i] });
          }
        }
        pushUndo({ kind: 'group-del', removed, prevActiveLayerId: projData.activeLayerId });
        const delIds = new Set(inGrp.map((l) => l.id));
        projData.layers = projData.layers.filter((l) => !delIds.has(l.id));
        projData.layerGroups = (projData.layerGroups || []).filter((g) => g !== grpName);
        if (projData.groupStates) delete projData.groupStates[grpName];
        if (delIds.has(projData.activeLayerId)) {
          projData.activeLayerId = projData.layers[0] ? projData.layers[0].id : null;
        }
        saveStore();
        renderMapPage();
        markLayoutDirty();
        showStatus(`Deleted group "${grpName}"`, false);
      }
    });
  });
}

document.addEventListener('pointerdown', (e) => {
  const pop = document.getElementById('layer-action-popover');
  if (pop && !pop.classList.contains('hidden')) {
    if (!e.target.closest('#layer-action-popover') && !e.target.closest('[data-lyr-menu]') && !e.target.closest('[data-grp-menu]')) {
      closeLayerPopover();
    }
  }
});

let suppressLayerRowClickUntil = 0;

let activeLayerListDragCleanup = null;

function attachLayerListDrag(layersListEl, projData) {
  if (typeof activeLayerListDragCleanup === 'function') {
    activeLayerListDragCleanup();
  }
  let dragState = null;

  function clearIndicators() {
    layersListEl.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach((el) => {
      el.classList.remove('drop-before', 'drop-after', 'drop-into');
    });
  }

  function onTouchMove(ev) {
    if (dragState && dragState.active && ev.cancelable) {
      ev.preventDefault();
    }
  }

  function cleanupDrag() {
    if (!dragState) return;
    if (dragState.timer) clearTimeout(dragState.timer);
    if (dragState.rafId) cancelAnimationFrame(dragState.rafId);
    if (dragState.ghost) dragState.ghost.remove();
    if (dragState.srcEl) dragState.srcEl.classList.remove('is-dragging');
    layersListEl.classList.remove('is-layer-dragging');
    clearIndicators();
    window.removeEventListener('pointermove', onMove, { passive: false });
    window.removeEventListener('touchmove', onTouchMove, { passive: false });
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('blur', onUp);
    dragState = null;
    if (activeLayerListDragCleanup === cleanupDrag) activeLayerListDragCleanup = null;
  }

  function activateDrag(x, y) {
    if (!dragState || dragState.active) return;
    dragState.active = true;
    closeLayerPopover();
    dragState.srcEl.classList.add('is-dragging');
    layersListEl.classList.add('is-layer-dragging');
    const ghost = document.createElement('div');
    ghost.className = 'layer-drag-ghost';
    ghost.textContent = dragState.layerName;
    ghost.style.left = `${x + 12}px`;
    ghost.style.top = `${y - 18}px`;
    document.body.appendChild(ghost);
    dragState.ghost = ghost;
  }

  function applyDragMoveFrame() {
    if (!dragState) return;
    dragState.rafId = 0;
    if (!dragState.active) return;
    const cx = dragState.lastX;
    const cy = dragState.lastY;
    if (dragState.ghost) {
      dragState.ghost.style.left = `${cx + 12}px`;
      dragState.ghost.style.top = `${cy - 18}px`;
    }
    clearIndicators();
    dragState.dropTarget = null;
    const under = document.elementFromPoint(cx, cy);
    if (!under) return;
    const grpEl = under.closest && under.closest('.layer-group-hdr');
    if (grpEl && layersListEl.contains(grpEl)) {
      grpEl.classList.add('drop-into');
      dragState.dropTarget = {
        position: 'into-group',
        targetId: null,
        targetGroup: grpEl.getAttribute('data-grp-hdr') || ''
      };
      return;
    }
    const rowEl = under.closest && under.closest('.layer-row');
    if (rowEl && layersListEl.contains(rowEl)) {
      const targetId = rowEl.getAttribute('data-lyr-row');
      if (targetId === dragState.srcId) return;
      const rect = rowEl.getBoundingClientRect();
      const pos = (cy < rect.top + rect.height / 2) ? 'before' : 'after';
      rowEl.classList.add(pos === 'before' ? 'drop-before' : 'drop-after');
      dragState.dropTarget = {
        position: pos,
        targetId,
        targetGroup: rowEl.getAttribute('data-lyr-group') || ''
      };
    }
  }

  function onMove(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    dragState.lastX = e.clientX;
    dragState.lastY = e.clientY;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.active) {
      if (dragState.isTouch) {
        if (Math.hypot(dx, dy) > 8) cleanupDrag();
        return;
      }
      if (Math.hypot(dx, dy) > 6) activateDrag(e.clientX, e.clientY);
      else return;
    }
    e.preventDefault();
    if (!dragState.rafId) {
      dragState.rafId = requestAnimationFrame(applyDragMoveFrame);
    }
  }

  function onUp(ev) {
    if (!dragState) return;
    if (ev && ev.type !== 'blur' && ev.pointerId !== undefined && ev.pointerId !== dragState.pointerId) return;
    const wasActive = dragState.active;
    const srcId = dragState.srcId;
    const dt = dragState.dropTarget;
    cleanupDrag();
    if (wasActive && (!ev || ev.type !== 'blur')) {
      suppressLayerRowClickUntil = Date.now() + 250;
      if (dt) {
        moveLayerInProject(projData, srcId, dt.targetId, dt.position, dt.targetGroup);
      }
    }
  }

  layersListEl.querySelectorAll('.layer-row').forEach((rowEl) => {
    rowEl.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      if (e.target.closest('input, button')) return;
      if (dragState) cleanupDrag();
      const srcId = rowEl.getAttribute('data-lyr-row');
      const lyr = projData.layers.find((l) => l.id === srcId);
      if (!lyr) return;
      const isTouch = e.pointerType === 'touch';
      dragState = {
        pointerId: e.pointerId,
        srcId,
        srcEl: rowEl,
        layerName: lyr.name,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        isTouch,
        active: false,
        rafId: 0,
        ghost: null,
        dropTarget: null,
        timer: isTouch ? setTimeout(() => activateDrag(e.clientX, e.clientY), 210) : null
      };
      activeLayerListDragCleanup = cleanupDrag;
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('blur', onUp);
    });
  });
}

let pendingFocusLayerRowId = null;

function renderMapSidebar(projData, actLyr) {
  // Active Layer Pill & Category Quick-Chips on Top Map Bar
  const pillEl = document.getElementById('active-layer-pill');
  const chipsEl = document.getElementById('active-category-chips');
  if (!actLyr) {
    pillEl.textContent = 'No layer';
    chipsEl.innerHTML = '';
  } else {
    pillEl.textContent = actLyr.name;
    if (actLyr.symbology.mode === 'categorized' && (actLyr.symbology.categorized.categories || []).length) {
      const cats = actLyr.symbology.categorized.categories;
      if (!projData.activeCategoryValue || !cats.some((c) => String(c.value) === String(projData.activeCategoryValue))) {
        projData.activeCategoryValue = cats[0].value;
      }
      chipsEl.innerHTML = cats.map((c) => {
        const isAct = String(c.value) === String(projData.activeCategoryValue);
        return `
          <button type="button" data-pick-cat="${escapeXml(c.value)}" class="touch-btn sm ${isAct ? 'active' : ''}">
            <span style="width:11px;height:11px;border-radius:3px;display:inline-block;border:1px solid #0004;background:${sanitizeCssColor(c.fillColor, '#2563eb')};"></span>
            <span>${escapeXml(c.label || c.value)}</span>
          </button>
        `;
      }).join('');
      chipsEl.querySelectorAll('[data-pick-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          projData.activeCategoryValue = btn.getAttribute('data-pick-cat');
          saveStore();
          renderMapPage();
        });
      });
    } else {
      chipsEl.innerHTML = `<span class="single-sym-muted" style="font-size:11.5px;color:var(--fg-muted);">Single Symbol</span>`;
    }
  }

  // 1. Layers Panel List (Ultra-clean 1-Row Tree + 1-Level Groups + Press-and-Hold Drag)
  document.getElementById('layers-total-count').textContent = String(projData.layers.length);
  const layersListEl = document.getElementById('layers-panel-list');
  const emptyGroups = (projData.layerGroups || []).filter((g) => g && !projData.layers.some((l) => l.group === g));

  const buildGeomIconSvg = (gKind, color) => {
    const c = sanitizeCssColor(color, '#2457a7');
    if (gKind === 'point') {
      return `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="4.8" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.55"/><circle cx="8" cy="8" r="1.9" fill="${c}"/></svg>`;
    }
    if (gKind === 'line') {
      return `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 12 6.5 6.5 10 9.5 13.5 3.8" stroke="${c}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/><circle cx="2.5" cy="12" r="1.35" fill="${c}"/><circle cx="13.5" cy="3.8" r="1.35" fill="${c}"/></svg>`;
    }
    return `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.8 9.6 2.6 13.4 6.6 11.4 13 3.9 11.9Z" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.55" stroke-linejoin="round"/></svg>`;
  };
  const MORE_DOTS_SVG = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.2" cy="8" r="1.15"/><circle cx="8" cy="8" r="1.15"/><circle cx="12.8" cy="8" r="1.15"/></svg>`;

  if (!projData.layers.length && !emptyGroups.length) {
    layersListEl.innerHTML = `
      <div style="padding:14px 8px;text-align:center;color:var(--ui-fg-subtle);font-size:11.5px;">
        No layers
      </div>
    `;
  } else {
    const buildLayerRowHtml = (lyr, inGroup) => {
      const isAct = actLyr && lyr.id === actLyr.id;
      const isVis = lyr.visible !== false;
      const count = liveFeatures(lyr).length;
      const gKind = layerGeomType(lyr);
      const swatchColor = lyr.symbology.mode === 'categorized'
        ? ((lyr.symbology.categorized.categories[0] && lyr.symbology.categorized.categories[0].fillColor) || '#2563eb')
        : (gKind === 'line' ? (lyr.symbology.single.strokeColor || '#2563eb') : (lyr.symbology.single.fillOpacity > 0 ? lyr.symbology.single.fillColor : lyr.symbology.single.strokeColor));

      const hasCloud = Boolean(lyr.cloud && lyr.cloud.provider);
      const cloudDirty = hasCloud && isLayerCloudDirty(lyr);
      const cloudIcon = hasCloud
        ? (lyr.cloud.provider === 'localfile' ? 'save' : (cloudDirty ? 'cloud_upload' : 'cloud_done'))
        : '';
      const cloudTitle = hasCloud
        ? (cloudDirty ? 'Unsaved edits — tap to Save now' : (lyr.cloud.provider === 'localfile' ? 'Local File — tap to Save' : 'Synced with Google Drive — tap to Save'))
        : '';

      const hasGpkg = Boolean(window.TGISPlatform && window.TGISPlatform.isDesktop && lyr.localGpkgSource && lyr.localGpkgSource.filePath && lyr.localGpkgSource.tableName);
      const gpkgDirty = hasGpkg && typeof isLayerGpkgDirty === 'function' && isLayerGpkgDirty(lyr);

      return `
        <div class="layer-row ${isAct ? 'is-active' : ''} ${inGroup ? 'in-group' : ''} ${isVis ? '' : 'is-hidden-lyr'}" tabindex="0" role="option" aria-selected="${isAct ? 'true' : 'false'}" data-lyr-row="${escapeXml(lyr.id)}" data-lyr-group="${escapeXml(lyr.group || '')}">
          <input type="checkbox" class="lyr-vis-chk" data-lyr-vis="${escapeXml(lyr.id)}" ${isVis ? 'checked' : ''} title="Toggle Visibility">
          <span class="layer-geom-icon" title="${escapeXml(gKind)} layer">${buildGeomIconSvg(gKind, swatchColor)}</span>
          <span class="layer-row-name" title="${escapeXml(lyr.name)}">${escapeXml(lyr.name)}</span>
          ${hasGpkg ? `<span class="layer-gpkg-dot${gpkgDirty ? '' : ' hidden'}" title="Unsaved .gpkg edits"></span>` : ''}
          ${hasCloud ? `<button type="button" class="layer-cloud-btn ${cloudDirty ? 'is-dirty' : ''}" data-lyr-cloud-save="${escapeXml(lyr.id)}" title="${escapeXml(cloudTitle)}" aria-label="Save Layer"><span aria-hidden="true" class="ms-icon" style="font-size:14px;">${cloudIcon}</span></button>` : ''}
          <span class="layer-row-cnt tabular-stat">${count}</span>
          <button type="button" class="layer-more-btn" data-lyr-menu="${escapeXml(lyr.id)}" title="Layer Options" aria-label="Layer Options">${MORE_DOTS_SVG}</button>
        </div>
      `;
    };

    const buildGroupHtml = (grpName, members) => {
      const collapsed = Boolean(projData.groupStates && projData.groupStates[grpName] && projData.groupStates[grpName].collapsed);
      const visCnt = members.filter((m) => m.visible !== false).length;
      const allVis = members.length > 0 && visCnt === members.length;
      const someVis = visCnt > 0 && visCnt < members.length;
      const chevSvg = collapsed
        ? `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>`
        : `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>`;
      const folderSvg = collapsed
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>`;
      const header = `
        <div class="layer-group-hdr" data-grp-hdr="${escapeXml(grpName)}">
          <button type="button" class="layer-group-toggle" data-grp-toggle="${escapeXml(grpName)}" title="${collapsed ? 'Expand Group' : 'Collapse Group'}">${chevSvg}</button>
          <input type="checkbox" class="lyr-vis-chk" data-grp-vis="${escapeXml(grpName)}" ${allVis ? 'checked' : ''} data-indeterminate="${someVis ? '1' : '0'}" title="Toggle Group Visibility">
          <span class="layer-group-folder">${folderSvg}</span>
          <span class="layer-group-title" data-grp-toggle="${escapeXml(grpName)}" title="${escapeXml(grpName)}">${escapeXml(grpName)}</span>
          <span class="layer-row-cnt tabular-stat">${members.length}</span>
          <button type="button" class="layer-more-btn" data-grp-menu="${escapeXml(grpName)}" title="Group Options" aria-label="Group Options">${MORE_DOTS_SVG}</button>
        </div>
      `;
      if (collapsed) return header;
      if (!members.length) {
        return header + `<div style="margin-left:16px;padding:5px 8px;border:1px dashed var(--bd-hairline);border-radius:7px;font-size:10.5px;color:var(--ui-fg-subtle);">Empty group</div>`;
      }
      return header + members.map((m) => buildLayerRowHtml(m, true)).join('');
    };

    const chunks = [];
    emptyGroups.forEach((g) => chunks.push(buildGroupHtml(g, [])));

    const emittedGroups = new Set();
    projData.layers.forEach((lyr) => {
      const g = String(lyr.group || '').trim();
      if (!g) {
        chunks.push(buildLayerRowHtml(lyr, false));
      } else if (!emittedGroups.has(g)) {
        emittedGroups.add(g);
        const members = projData.layers.filter((x) => String(x.group || '').trim() === g);
        chunks.push(buildGroupHtml(g, members));
      }
    });

    const prevFocusedRow = (document.activeElement && layersListEl.contains(document.activeElement))
      ? document.activeElement.closest('[data-lyr-row]')
      : null;
    const focusLyrId = pendingFocusLayerRowId || (prevFocusedRow ? prevFocusedRow.getAttribute('data-lyr-row') : null);
    pendingFocusLayerRowId = null;

    layersListEl.innerHTML = chunks.join('');

    // Apply indeterminate checkbox state for mixed-visibility groups
    layersListEl.querySelectorAll('input[data-grp-vis][data-indeterminate="1"]').forEach((chk) => {
      chk.indeterminate = true;
    });

    // Toggle single layer visibility
    layersListEl.querySelectorAll('[data-lyr-vis]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        const id = e.target.getAttribute('data-lyr-vis');
        const lyr = projData.layers.find((l) => l.id === id);
        if (lyr) {
          lyr.visible = e.target.checked;
          saveStore();
          renderMapPage();
          markLayoutDirty();
        }
      });
    });

    // Toggle entire group visibility
    layersListEl.querySelectorAll('[data-grp-vis]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        const grp = e.target.getAttribute('data-grp-vis');
        const nextVis = e.target.checked;
        projData.layers.forEach((l) => {
          if (String(l.group || '').trim() === grp) l.visible = nextVis;
        });
        saveStore();
        renderMapPage();
        markLayoutDirty();
      });
    });

    // Collapse / expand group
    layersListEl.querySelectorAll('[data-grp-toggle]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const grp = el.getAttribute('data-grp-toggle');
        projData.groupStates = projData.groupStates || {};
        const prev = Boolean(projData.groupStates[grp] && projData.groupStates[grp].collapsed);
        projData.groupStates[grp] = { collapsed: !prev };
        saveStore();
        renderMapSidebar(projData, actLyr);
      });
    });

    // Tap or keyboard Enter/Space on row to select Active Layer; ArrowUp/ArrowDown to navigate
    const allLayerRows = Array.from(layersListEl.querySelectorAll('[data-lyr-row]'));
    allLayerRows.forEach((rowEl, idx) => {
      rowEl.addEventListener('keydown', (e) => {
        const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
        if (e.key === 'ArrowDown' && allLayerRows[idx + 1]) {
          e.preventDefault();
          allLayerRows[idx + 1].focus();
        } else if (e.key === 'ArrowUp' && allLayerRows[idx - 1]) {
          e.preventDefault();
          allLayerRows[idx - 1].focus();
        } else if ((e.key === 'Enter' || e.key === ' ') && tag !== 'input' && tag !== 'button') {
          e.preventDefault();
          const id = rowEl.getAttribute('data-lyr-row');
          pendingFocusLayerRowId = id;
          rowEl.click();
        }
      });
      rowEl.addEventListener('click', (e) => {
        if (Date.now() < suppressLayerRowClickUntil) return;
        if (e.target.closest('input, button')) return;
        const id = rowEl.getAttribute('data-lyr-row');
        if (projData.activeLayerId !== id) {
          pendingFocusLayerRowId = id;
          projData.activeLayerId = id;
          selectedVertex = null;
          draftPoints = [];
          saveStore();
          syncMapToolbarUI();
          renderMapPage();
        } else {
          try { rowEl.focus({ preventScroll: true }); } catch (_) {}
        }
      });
    });

    if (focusLyrId) {
      const targetRow = allLayerRows.find((r) => r.getAttribute('data-lyr-row') === focusLyrId);
      if (targetRow) {
        try { targetRow.focus({ preventScroll: true }); } catch (_) {}
      }
    }

    // Quick Save click on Cloud / Local File badge icon
    layersListEl.querySelectorAll('[data-lyr-cloud-save]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-lyr-cloud-save');
        const lyr = projData.layers.find((l) => l.id === id);
        if (lyr) saveLayerToStorage(lyr);
      });
    });

    // Layer ⋯ menu
    layersListEl.querySelectorAll('[data-lyr-menu]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-lyr-menu');
        const lyr = projData.layers.find((l) => l.id === id);
        if (lyr) openLayerActionPopover(btn, projData, lyr);
      });
    });

    // Group ⋯ menu
    layersListEl.querySelectorAll('[data-grp-menu]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const grp = btn.getAttribute('data-grp-menu');
        if (grp) openGroupActionPopover(btn, projData, grp);
      });
    });

    attachLayerListDrag(layersListEl, projData);
  }

  // 2. Per-Layer Symbology & Labels Card
  const styleCard = document.getElementById('layer-style-card');
  if (!actLyr) {
    styleCard.classList.add('hidden');
  } else {
    styleCard.classList.remove('hidden');
    document.getElementById('style-target-layer-badge').textContent = actLyr.name;

    const sym = actLyr.symbology;
    document.getElementById('layer-sym-mode').value = sym.mode || 'single';
    document.getElementById('sym-single-panel').classList.toggle('hidden', sym.mode === 'categorized');
    document.getElementById('sym-cat-panel').classList.toggle('hidden', sym.mode !== 'categorized');

    // Single controls (adapt cleanly for Point / Line / Polygon)
    const actKind = layerGeomType(actLyr);
    const fillWrap = document.getElementById('sym-fill-color-wrap');
    const opWrap = document.getElementById('sym-fill-opacity-wrap');
    const ptRow = document.getElementById('sym-point-row');
    const lineCasingRow = document.getElementById('sym-line-casing-row');
    const catLineCasingRow = document.getElementById('sym-cat-line-casing-row');
    const catPtRow = document.getElementById('sym-cat-point-row');
    if (fillWrap) fillWrap.classList.toggle('hidden', actKind === 'line');
    if (opWrap) opWrap.classList.toggle('hidden', actKind === 'line');
    if (ptRow) ptRow.classList.toggle('hidden', actKind !== 'point');
    if (lineCasingRow) lineCasingRow.classList.toggle('hidden', actKind !== 'line');
    if (catLineCasingRow) catLineCasingRow.classList.toggle('hidden', actKind !== 'line');
    if (catPtRow) catPtRow.classList.toggle('hidden', actKind !== 'point');

    document.getElementById('single-fill-color').value = sym.single.fillColor || '#2563eb';
    const sfo = document.getElementById('single-fill-opacity');
    if (document.activeElement !== sfo) sfo.value = String(sym.single.fillOpacity ?? 0.35);
    document.getElementById('single-stroke-color').value = sym.single.strokeColor || '#1e3a8a';
    const ssw = document.getElementById('single-stroke-width');
    if (document.activeElement !== ssw) ssw.value = String(sym.single.strokeWidth ?? 1.6);
    document.getElementById('single-stroke-dash').value = sym.single.strokeDash || 'solid';

    const slc = document.getElementById('single-line-casing');
    const slcc = document.getElementById('single-casing-color');
    const slcw = document.getElementById('single-casing-width');
    if (slc) slc.checked = Boolean(sym.single.lineCasing);
    if (slcc) slcc.value = sym.single.lineCasingColor || '#ffffff';
    if (slcw && document.activeElement !== slcw) slcw.value = String(sym.single.lineCasingWidth ?? 1.5);

    const sps = document.getElementById('single-point-shape');
    if (sps) sps.value = sym.single.pointShape || 'circle';
    const spz = document.getElementById('single-point-size');
    if (spz && document.activeElement !== spz) spz.value = String(sym.single.pointSize ?? 7);
    const spr = document.getElementById('single-point-rotation');
    if (spr && document.activeElement !== spr) spr.value = String(sym.single.pointRotation ?? 0);

    // Categorized controls
    const keys = getLayerPropertyKeys(actLyr);
    populateFieldSelect(document.getElementById('cat-field-select'), keys, sym.categorized.field, '-- Select Field --');
    const csw = document.getElementById('cat-stroke-width');
    if (document.activeElement !== csw) csw.value = String(sym.categorized.strokeWidth ?? 1.5);
    document.getElementById('cat-stroke-dash').value = sym.categorized.strokeDash || 'solid';
    const clc = document.getElementById('cat-line-casing');
    const clcc = document.getElementById('cat-casing-color');
    const clcw = document.getElementById('cat-casing-width');
    if (clc) clc.checked = Boolean(sym.categorized.lineCasing);
    if (clcc) clcc.value = sym.categorized.lineCasingColor || '#ffffff';
    if (clcw && document.activeElement !== clcw) clcw.value = String(sym.categorized.lineCasingWidth ?? 1.5);
    const cps = document.getElementById('cat-point-shape');
    const cpz = document.getElementById('cat-point-size');
    const cpr = document.getElementById('cat-point-rotation');
    if (cps) cps.value = sym.categorized.pointShape || 'circle';
    if (cpz && document.activeElement !== cpz) cpz.value = String(sym.categorized.pointSize ?? 7);
    if (cpr && document.activeElement !== cpr) cpr.value = String(sym.categorized.pointRotation ?? 0);

    if (typeof syncSymVisualPickers === 'function') syncSymVisualPickers();

    const catListEl = document.getElementById('cat-list-container');
    const cats = sym.categorized.categories || [];
    if (!cats.length) {
      catListEl.innerHTML = `<div style="font-size:12.5px;color:var(--fg-muted);text-align:center;padding:6px;">Select a field above and click <b>"Classify Values"</b></div>`;
    } else {
      catListEl.innerHTML = cats.map((c, idx) => `
        <div style="padding:6px;border-radius:8px;border:1px solid var(--bd-hairline);background:var(--bg-panel);display:flex;flex-direction:column;gap:5px;">
          <div style="display:flex;align-items:center;gap:5px;">
            <input type="checkbox" data-cat-vis="${idx}" ${c.visible !== false ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--accent);flex-shrink:0;">
            <input type="color" data-cat-fill="${idx}" value="${escapeXml(c.fillColor || '#2563eb')}" style="width:34px;height:34px;flex-shrink:0;">
            <input type="text" data-cat-lbl="${idx}" value="${escapeXml(c.label || c.value)}" placeholder="Display label" style="flex:1;min-width:0;padding:5px 7px;font-size:15px;">
            <button type="button" data-cat-up="${idx}" class="touch-btn sm" ${idx === 0 ? 'disabled' : ''}><span aria-hidden="true" class="ms-icon" style="font-size:15px;">arrow_upward</span></button>
            <button type="button" data-cat-down="${idx}" class="touch-btn sm" ${idx === cats.length - 1 ? 'disabled' : ''}><span aria-hidden="true" class="ms-icon" style="font-size:15px;">arrow_downward</span></button>
            <button type="button" data-cat-del="${idx}" class="touch-btn danger sm"><span aria-hidden="true" class="ms-icon" style="font-size:15px;">close</span></button>
          </div>
          <div style="display:grid;grid-template-columns:5fr 4fr 3fr;gap:5px;align-items:center;">
            <input type="text" data-cat-val="${idx}" value="${escapeXml(c.value)}" placeholder="Field value" style="padding:4px 7px;font-size:14px;">
            <input type="number" data-cat-op="${idx}" step="0.05" min="0" max="1" value="${c.fillOpacity ?? 0.68}" title="Fill opacity" style="padding:4px 7px;font-size:14px;">
            <input type="color" data-cat-sc="${idx}" value="${escapeXml(c.strokeColor || '#0f172a')}" title="Stroke color" style="height:32px;">
          </div>
        </div>
      `).join('');

      catListEl.querySelectorAll('[data-cat-vis]').forEach((el) => {
        el.addEventListener('change', (e) => {
          cats[Number(e.target.getAttribute('data-cat-vis'))].visible = e.target.checked;
          saveStore();
          renderMapPage();
          markLayoutDirty();
        });
      });
      catListEl.querySelectorAll('[data-cat-fill]').forEach((el) => {
        el.addEventListener('input', (e) => {
          cats[Number(e.target.getAttribute('data-cat-fill'))].fillColor = e.target.value;
          saveStore();
          renderMapVisualsOnly();
          markLayoutDirty();
        });
      });
      catListEl.querySelectorAll('[data-cat-lbl]').forEach((el) => {
        el.addEventListener('input', (e) => {
          cats[Number(e.target.getAttribute('data-cat-lbl'))].label = e.target.value;
          saveStore();
          renderMapVisualsOnly();
          markLayoutDirty();
        });
      });
      catListEl.querySelectorAll('[data-cat-val]').forEach((el) => {
        el.addEventListener('change', (e) => {
          cats[Number(e.target.getAttribute('data-cat-val'))].value = e.target.value;
          saveStore();
          renderMapPage();
          markLayoutDirty();
        });
      });
      catListEl.querySelectorAll('[data-cat-op]').forEach((el) => {
        el.addEventListener('input', (e) => {
          const v = Number(e.target.value);
          if (!Number.isNaN(v)) {
            cats[Number(e.target.getAttribute('data-cat-op'))].fillOpacity = Math.max(0, Math.min(1, v));
            saveStore();
            renderMapVisualsOnly();
            markLayoutDirty();
          }
        });
      });
      catListEl.querySelectorAll('[data-cat-sc]').forEach((el) => {
        el.addEventListener('input', (e) => {
          cats[Number(e.target.getAttribute('data-cat-sc'))].strokeColor = e.target.value;
          saveStore();
          renderMapVisualsOnly();
          markLayoutDirty();
        });
      });
      catListEl.querySelectorAll('[data-cat-up]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-cat-up'));
          if (i > 0) {
            [cats[i - 1], cats[i]] = [cats[i], cats[i - 1]];
            saveStore();
            renderMapPage();
            markLayoutDirty();
          }
        });
      });
      catListEl.querySelectorAll('[data-cat-down]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-cat-down'));
          if (i < cats.length - 1) {
            [cats[i + 1], cats[i]] = [cats[i], cats[i + 1]];
            saveStore();
            renderMapPage();
            markLayoutDirty();
          }
        });
      });
      catListEl.querySelectorAll('[data-cat-del]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-cat-del'));
          cats.splice(i, 1);
          saveStore();
          renderMapPage();
          markLayoutDirty();
        });
      });
    }

    // Labels controls (full per-layer label properties)
    const lbl = actLyr.labels || (actLyr.labels = {});
    const syncVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = String(val);
    };
    const syncChk = (id, checked) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(checked);
    };
    syncChk('lbl-enabled-chk', lbl.enabled);
    populateFieldSelect(document.getElementById('lbl-field-select'), keys, lbl.field, '-- Select Label Field --');
    syncVal('lbl-prefix-input', lbl.prefix || '');
    syncVal('lbl-suffix-input', lbl.suffix || '');
    syncVal('lbl-font-select', lbl.fontFamily || "'Inter', 'Sarabun', sans-serif");
    syncVal('lbl-size-input', lbl.fontSize || 13);
    syncVal('lbl-color-input', lbl.color || '#0f172a');
    syncVal('lbl-halo-color', lbl.haloColor || '#ffffff');
    syncVal('lbl-halo-width', lbl.haloWidth ?? 2.5);
    const opPct = Math.round((lbl.opacity !== undefined ? Number(lbl.opacity) : 1) * 100);
    syncVal('lbl-opacity-input', opPct);
    const opValEl = document.getElementById('lbl-opacity-val');
    if (opValEl) opValEl.textContent = String(opPct);
    syncChk('lbl-bold-chk', lbl.bold !== false);
    syncChk('lbl-italic-chk', lbl.italic);
    syncChk('lbl-upper-chk', lbl.uppercase);
    syncChk('lbl-bg-enabled-chk', lbl.bgEnabled);
    syncVal('lbl-bg-color', lbl.bgColor || '#ffffff');
    syncVal('lbl-bg-border', lbl.bgBorderColor || '#cbd5e1');
    syncVal('lbl-bg-opacity', lbl.bgOpacity ?? 0.88);
    syncVal('lbl-bg-padding', lbl.bgPadding ?? 4);
    syncVal('lbl-bg-radius', lbl.bgRadius ?? 4);
    syncVal('lbl-offset-x', lbl.offsetX ?? 0);
    syncVal('lbl-offset-y', lbl.offsetY ?? 0);
    syncVal('lbl-rotation', lbl.rotation ?? 0);
    syncVal('lbl-align-select', lbl.align || 'center');
    syncVal('lbl-minzoom', lbl.minZoom ?? 0);
    syncChk('lbl-autohide-chk', lbl.autoHide !== false);
    syncChk('lbl-overlap-chk', lbl.avoidOverlap);

    // Schema table
    const schemaBox = document.getElementById('layer-attr-schema');
    const feats = liveFeatures(actLyr);
    if (!feats.length) {
      schemaBox.innerHTML = `<div style="color:var(--fg-muted);">No features in this layer</div>`;
    } else if (!keys.length) {
      schemaBox.innerHTML = `<div style="color:var(--fg-muted);">No attribute fields found</div>`;
    } else {
      const sample = feats[0].properties || {};
      schemaBox.innerHTML = `
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr style="border-bottom:1px solid var(--bd-hairline);text-align:left;color:var(--fg-muted);">
              <th style="padding:4px;">Field</th>
              <th style="padding:4px;">Type</th>
              <th style="padding:4px;">Sample</th>
            </tr>
          </thead>
          <tbody>
            ${keys.map((k) => {
              const sch = (actLyr.fieldSchema && actLyr.fieldSchema[k])
                ? getFieldSchema(actLyr, k)
                : { type: inferFieldTypeFromFeatures(feats, k), options: [] };
              const meta = FIELD_TYPE_META[sch.type] || FIELD_TYPE_META.text;
              const pillCls = sch.type === 'dropdown' ? 'is-dropdown' : (sch.type === 'date' ? 'is-date' : ((sch.type === 'integer' || sch.type === 'float') ? 'is-num' : ''));
              return `
              <tr style="border-bottom:1px solid var(--bd-hairline);">
                <td style="padding:4px;font-weight:700;color:var(--accent);">${escapeXml(k)}</td>
                <td style="padding:4px;white-space:nowrap;"><span class="field-type-pill ${pillCls}" style="margin:0;">${escapeXml(meta.short)}</span></td>
                <td style="padding:4px;word-break:break-word;">${escapeXml(String(sample[k] ?? ''))}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      `;
    }
  }

  // 3. Selected Feature Dynamic Attribute Editor
  const selCard = document.getElementById('selected-feature-card');
  let selLyr = null;
  let selFeat = null;
  if (selectedFeatureRef) {
    selLyr = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
    selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
  }

  if (!selFeat || !selLyr) {
    selCard.classList.add('hidden');
  } else {
    selCard.classList.remove('hidden');
    const selKind = window.TGISGeo.geomKindOf(selFeat.geometry);
    const badgeEl = document.getElementById('sel-feat-area-badge');
    if (selKind === 'point') {
      const c = featureCentroidWgs84(selFeat);
      badgeEl.textContent = `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`;
    } else if (selKind === 'line') {
      const km = featureLengthKm(selFeat);
      badgeEl.textContent = km >= 1 ? `${formatNum(km)} km` : `${formatNum(km * 1000, 1)} m`;
    } else {
      const sqkm = featureAreaSqKm(selFeat);
      const dec = getAreaDecimals(projData);
      badgeEl.textContent = `${formatNum(sqkm, dec)} km² (${formatNum(sqKmToRai(sqkm), dec)} Rai)`;
    }
    document.getElementById('sel-feat-layer-info').textContent = `Layer: ${selLyr.name} (${selKind})`;

    const props = selFeat.properties || {};
    const schemaKeys = getLayerPropertyKeys(selLyr);
    const ownKeys = Object.keys(props).filter((k) => k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_'));
    const editableKeys = Array.from(new Set([...schemaKeys.filter((k) => !k.startsWith('_lbl_')), ...ownKeys]));
    const catField = selLyr.symbology.mode === 'categorized' ? selLyr.symbology.categorized.field : '';
    const catOptions = selLyr.symbology.mode === 'categorized' ? (selLyr.symbology.categorized.categories || []) : [];

    const propsListEl = document.getElementById('sel-feat-props-list');
    if (!editableKeys.length) {
      propsListEl.innerHTML = `<div style="font-size:12.5px;color:var(--fg-muted);">No attribute fields yet — add one below.</div>`;
    } else {
      propsListEl.innerHTML = editableKeys.map((k) => {
        const val = props[k] ?? '';
        const sch = getFieldSchema(selLyr, k);
        const hasExplicit = !!(selLyr.fieldSchema && selLyr.fieldSchema[k]);
        const meta = FIELD_TYPE_META[sch.type] || FIELD_TYPE_META.text;
        const pillCls = sch.type === 'dropdown' ? 'is-dropdown' : (sch.type === 'date' ? 'is-date' : ((sch.type === 'integer' || sch.type === 'float') ? 'is-num' : ''));
        const badgeHtml = hasExplicit
          ? `<span class="field-type-pill ${pillCls}">${escapeXml(meta.short)}</span>`
          : ((catField && k === catField && catOptions.length) ? `<span class="field-type-pill is-dropdown">Category</span>` : '');
        return `
          <div>
            <label class="field-label">${escapeXml(k)}${badgeHtml}</label>
            ${renderTypedFieldControlHtml('data-edit-prop', '', k, val, sch, catField, catOptions)}
          </div>
        `;
      }).join('');

      propsListEl.querySelectorAll('[data-edit-prop]').forEach((inp) => {
        const isDiscrete = inp.tagName === 'SELECT' || inp.type === 'date';
        const applyPropEdit = (e, shouldCoerce) => {
          const k = e.target.getAttribute('data-edit-prop');
          const sch = getFieldSchema(selLyr, k);
          selFeat.properties[k] = shouldCoerce ? coerceFieldValue(e.target.value, sch) : e.target.value;
          selFeat.properties.updated = new Date().toISOString();
          saveStore();
          if (isDiscrete || shouldCoerce) {
            if (isDiscrete) renderMapPage();
            else renderMapVisualsOnly();
          } else {
            renderMapVisualsOnly();
          }
          markLayoutDirty();
        };
        if (isDiscrete) {
          inp.addEventListener('change', (e) => applyPropEdit(e, true));
        } else {
          inp.addEventListener('input', (e) => applyPropEdit(e, false));
          inp.addEventListener('change', (e) => applyPropEdit(e, true));
        }
      });
    }
  }

  // 4. Dynamic Geodetic Area Summary
  renderAreaSummaryPanel(projData, actLyr);

  // 5. Project Name & Active Layer Features List
  const projInp = document.getElementById('project-name-input');
  if (document.activeElement !== projInp) projInp.value = projData.name || '';

  const featListEl = document.getElementById('active-layer-feature-list');
  if (!actLyr) {
    featListEl.innerHTML = '';
  } else {
    const feats = liveFeatures(actLyr);
    const lblKey = actLyr.labels.field || getLayerPropertyKeys(actLyr)[0] || '';
    if (!feats.length) {
      featListEl.innerHTML = `<div style="font-size:11.5px;color:var(--ui-fg-subtle);text-align:center;padding:8px;">No features</div>`;
    } else {
      featListEl.innerHTML = feats.slice(0, 120).map((f, idx) => {
        const uid = f.properties.uid;
        const isSel = selectedFeatureRef && selectedFeatureRef.layerId === actLyr.id && selectedFeatureRef.uid === uid;
        const titleText = (lblKey && f.properties[lblKey]) ? String(f.properties[lblKey]) : `Feature ${idx + 1}`;
        const st = getFeatureRenderStyle(actLyr, f);
        const sqkm = featureAreaSqKm(f);
        return `
          <button type="button" class="feat-list-btn ${isSel ? 'is-selected' : ''}" data-pick-feat="${escapeXml(uid)}">
            <span style="display:flex;align-items:center;gap:7px;min-width:0;">
              <span style="width:10px;height:10px;border-radius:3px;border:1px solid rgba(15,23,42,0.16);background:${sanitizeCssColor(st.fillColor, '#2563eb')};flex-shrink:0;"></span>
              <span class="feat-list-title">${escapeXml(titleText)}</span>
            </span>
            <span class="feat-list-area tabular-stat">${formatNum(sqkm, getAreaDecimals(projData))} km²</span>
          </button>
        `;
      }).join('') + (feats.length > 120 ? `<div style="font-size:11px;color:var(--ui-fg-subtle);text-align:center;padding:4px;">Showing 120 of ${feats.length}</div>` : '');

      featListEl.querySelectorAll('[data-pick-feat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedFeatureRef = { layerId: actLyr.id, uid: btn.getAttribute('data-pick-feat') };
          selectedVertex = null;
          mapMode = 'select';
          syncMapToolbarUI();
          renderMapPage();
        });
      });
    }
  }

  // 6. Sync Starline Collapsed Left & Right Icon Rails
  const leftRailLayers = document.getElementById('left-rail-layers');
  if (leftRailLayers) {
    leftRailLayers.innerHTML = projData.layers.map((lyr) => {
      const isAct = actLyr && lyr.id === actLyr.id;
      const gKind = layerGeomType(lyr);
      const swatchColor = lyr.symbology.mode === 'categorized'
        ? ((lyr.symbology.categorized.categories[0] && lyr.symbology.categorized.categories[0].fillColor) || '#2563eb')
        : (gKind === 'line' ? (lyr.symbology.single.strokeColor || '#2563eb') : (lyr.symbology.single.fillOpacity > 0 ? lyr.symbology.single.fillColor : lyr.symbology.single.strokeColor));
      const count = liveFeatures(lyr).length;
      const hiddenCls = lyr.visible === false ? 'is-hidden-lyr' : '';
      return `
        <button type="button" class="rail-layer-btn ${isAct ? 'is-active' : ''} ${hiddenCls}" data-rail-lyr="${escapeXml(lyr.id)}" title="${escapeXml(lyr.name)} (${count})${lyr.visible === false ? ' · Hidden' : ''}" aria-label="${escapeXml(lyr.name)}">
          <span class="rail-layer-swatch">${buildGeomIconSvg(gKind, swatchColor)}</span>
        </button>
      `;
    }).join('');
    leftRailLayers.querySelectorAll('[data-rail-lyr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-rail-lyr');
        if (!id || projData.activeLayerId === id) return;
        projData.activeLayerId = id;
        saveStore();
        renderMapPage();
      });
    });
  }

  const rightRailStrip = document.getElementById('right-rail-strip');
  if (rightRailStrip) {
    const hasLyr = Boolean(actLyr);
    const hasSel = Boolean(selectedFeatureRef && !document.getElementById('selected-feature-card').classList.contains('hidden'));
    rightRailStrip.querySelectorAll('[data-rail-section]').forEach((btn) => {
      const sec = btn.getAttribute('data-rail-section');
      if (sec === 'symbology' || sec === 'labels') {
        btn.classList.toggle('is-dimmed', !hasLyr);
      } else if (sec === 'inspector') {
        btn.classList.toggle('is-dimmed', !hasSel);
        btn.classList.toggle('has-dot', hasSel);
      }
    });
  }
}

function computeDynamicStats(projData) {
  const targetId = (projData.statsTargetLayerId && projData.layers.some((l) => l.id === projData.statsTargetLayerId))
    ? projData.statsTargetLayerId
    : (projData.activeLayerId || (projData.layers[0] && projData.layers[0].id));
  const targetLyr = projData.layers.find((l) => l.id === targetId) || null;
  const refLyr = projData.statsRefLayerId ? projData.layers.find((l) => l.id === projData.statsRefLayerId) : null;

  const targetTotal = targetLyr ? layerTotalSqKm(targetLyr) : 0;
  const refTotal = refLyr ? layerTotalSqKm(refLyr) : 0;
  const denom = refTotal > 0 ? refTotal : targetTotal;

  const breakdown = [];
  if (targetLyr && targetLyr.symbology.mode === 'categorized' && targetLyr.symbology.categorized.field) {
    const field = targetLyr.symbology.categorized.field;
    const feats = liveFeatures(targetLyr);
    (targetLyr.symbology.categorized.categories || []).forEach((c) => {
      const area = feats
        .filter((f) => String((f.properties && f.properties[field]) ?? '').trim() === String(c.value))
        .reduce((s, f) => s + featureAreaSqKm(f), 0);
      breakdown.push({
        value: c.value,
        label: c.label || c.value,
        color: c.fillColor,
        sqkm: area,
        rai: sqKmToRai(area),
        pct: denom > 0 ? (area / denom) * 100 : 0
      });
    });
  }

  return {
    targetLyr,
    refLyr,
    targetTotal,
    targetTotalRai: sqKmToRai(targetTotal),
    refTotal,
    refTotalRai: sqKmToRai(refTotal),
    overallPct: denom > 0 ? (targetTotal / denom) * 100 : 0,
    breakdown
  };
}

function renderAreaSummaryPanel(projData, actLyr) {
  const targetSel = document.getElementById('stats-target-layer');
  const refSel = document.getElementById('stats-ref-layer');
  const decSel = document.getElementById('stats-area-decimals');
  const dec = getAreaDecimals(projData);
  if (decSel && decSel.value !== String(dec)) decSel.value = String(dec);

  if (!projData.layers.length) {
    targetSel.innerHTML = `<option value="">None</option>`;
    refSel.innerHTML = `<option value="">None (100%)</option>`;
    document.getElementById('area-summary-output').innerHTML = `<div style="color:var(--ui-fg-subtle);font-size:11.5px;text-align:center;padding:6px 0;">No layers</div>`;
    return;
  }

  if (!projData.statsTargetLayerId || !projData.layers.some((l) => l.id === projData.statsTargetLayerId)) {
    projData.statsTargetLayerId = actLyr ? actLyr.id : projData.layers[0].id;
  }

  targetSel.innerHTML = projData.layers.map((l) =>
    `<option value="${escapeXml(l.id)}" ${l.id === projData.statsTargetLayerId ? 'selected' : ''}>${escapeXml(l.name)}</option>`
  ).join('');

  refSel.innerHTML = `<option value="">None (100%)</option>` +
    projData.layers.map((l) =>
      `<option value="${escapeXml(l.id)}" ${l.id === projData.statsRefLayerId ? 'selected' : ''}>${escapeXml(l.name)}</option>`
    ).join('');

  const st = computeDynamicStats(projData);
  const outEl = document.getElementById('area-summary-output');

  let html = `
    <div class="ui-kpi-strip">
      <div class="ui-kpi-cell ${st.refLyr ? '' : 'is-full'}">
        <span class="ui-kpi-label">Total Area</span>
        <span class="ui-kpi-value" style="color:var(--ui-accent);">${formatNum(st.targetTotal, dec)} km²</span>
        <span class="ui-kpi-sub">${formatNum(st.targetTotalRai, dec)} Rai</span>
      </div>
      ${st.refLyr ? `
        <div class="ui-kpi-cell">
          <span class="ui-kpi-label">vs ${escapeXml(st.refLyr.name)}</span>
          <span class="ui-kpi-value">${st.overallPct.toFixed(dec)}%</span>
          <span class="ui-kpi-sub">Ref: ${formatNum(st.refTotal, dec)} km²</span>
        </div>
      ` : ''}
    </div>
  `;

  if (st.breakdown.length) {
    html += `<div style="display:flex;flex-direction:column;margin-top:4px;">` + st.breakdown.map((b) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px solid var(--ui-border-subtle);font-size:12px;">
        <span style="display:inline-flex;align-items:center;gap:7px;min-width:0;">
          <span style="width:8px;height:8px;border-radius:50%;background:${sanitizeCssColor(b.color, '#2563eb')};flex-shrink:0;"></span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ui-fg-secondary);">${escapeXml(b.label)}</span>
        </span>
        <span style="font-weight:600;color:var(--ui-fg-primary);flex-shrink:0;">${formatNum(b.sqkm, dec)} km² <small style="color:var(--ui-fg-muted);">(${b.pct.toFixed(dec)}%)</small></span>
      </div>
    `).join('') + `</div>`;
  }

  outEl.innerHTML = html;
}


// MAP & REPORT POINTER INTERACTIONS
// =====================================================================
// Cached inverse CTM & throttled coordinate readout to eliminate 120Hz layout thrashing on iPad Pro
let _cachedSvgEl = null;
let _cachedSvgInvCtm = null;
let _cachedSvgPoint = null;
let _cachedSvgCtmAt = 0;

function invalidateSvgCtmCache() {
  _cachedSvgInvCtm = null;
  _cachedSvgCtmAt = 0;
}

window.addEventListener('resize', invalidateSvgCtmCache, { passive: true });
window.addEventListener('orientationchange', invalidateSvgCtmCache, { passive: true });

function svgPoint(svgEl, clientX, clientY) {
  const now = performance.now();
  if (_cachedSvgEl !== svgEl || !_cachedSvgInvCtm || (now - _cachedSvgCtmAt) > 250) {
    const ctm = svgEl.getScreenCTM();
    if (!ctm) return [0, 0];
    _cachedSvgEl = svgEl;
    _cachedSvgInvCtm = ctm.inverse();
    _cachedSvgPoint = svgEl.createSVGPoint();
    _cachedSvgCtmAt = now;
  }
  _cachedSvgPoint.x = clientX;
  _cachedSvgPoint.y = clientY;
  const t = _cachedSvgPoint.matrixTransform(_cachedSvgInvCtm);
  return [t.x, t.y];
}

let _coordReadoutRaf = 0;
let _coordReadoutPendingLl = null;
let _coordReadoutLastAt = 0;

function scheduleCoordReadoutUpdate(ll) {
  _coordReadoutPendingLl = ll;
  if (_coordReadoutRaf) return;
  _coordReadoutRaf = requestAnimationFrame(() => {
    _coordReadoutRaf = 0;
    const now = performance.now();
    if (now - _coordReadoutLastAt < 70) return;
    const cur = _coordReadoutPendingLl;
    if (!cur) return;
    _coordReadoutLastAt = now;
    const coordReadout = document.getElementById('map-coord-readout');
    if (coordReadout) {
      coordReadout.textContent = `Coords: ${formatDms(cur[1], 'lat')} · ${formatDms(cur[0], 'lon')}`;
    }
  });
}

function mapScreenToLonLat(projData, svgX, svgY) {
  const proj = getEditorProjection(projData);
  const worldX = (svgX - mapView.tx) / mapView.k;
  const worldY = (svgY - mapView.ty) / mapView.k;
  return [proj.toLon(worldX), proj.toLat(worldY)];
}


let mapTransformRaf = 0;

function renderMapTransformOnly() {
  if (mapTransformRaf) return;
  mapTransformRaf = requestAnimationFrame(() => {
    mapTransformRaf = 0;
    const projData = currentProject();
    const proj = getEditorProjection(projData);
    const actLyr = activeLayer(projData);
    const world = document.getElementById('map-world');
    if (world && world.hasAttribute('transform')) {
      world.removeAttribute('transform');
    }
    renderMapCanvas(projData, proj, { interactive: mapInteracting });
    updateMapScaleBarHud(projData, proj);
    const handlesEl = document.getElementById('map-handles');
    if (handlesEl && handlesEl.firstChild) {
      renderMapHandlesOnly(projData, actLyr, proj);
    }
    const previewEl = document.getElementById('map-draft-preview');
    if (previewEl && previewEl.firstChild) {
      renderMapDraftPreviewOnly(projData, actLyr, proj);
    }
    const retEl = document.getElementById('map-reticle');
    if (retEl && retEl.firstChild) {
      renderMapReticleOnly();
    }
  });
}

function buildReticleSvgMarkup(proj, _invK, ptInfo, rawTouchLl, opts) {
  if (!ptInfo || !ptInfo.coord) return '';
  const o = opts || {};
  const ptrType = o.pointerType || lastMapPointerType || 'mouse';
  const isPen = ptrType === 'pen';
  const isTouch = ptrType === 'touch';
  const isParked = Boolean(o.parked);

  const cx = mapView.tx + proj.px(ptInfo.coord[0]) * mapView.k;
  const cy = mapView.ty + proj.py(ptInfo.coord[1]) * mapView.k;
  const isSnapped = Boolean(ptInfo.snapped);
  const isVertex = ptInfo.kind === 'vertex';
  const col = isSnapped ? (isVertex ? '#16a34a' : '#ea580c') : (isParked ? '#0b755c' : '#2563eb');

  // Slender crisp crosshair for Apple Pencil nib; slightly larger high-visibility ring for touch/mouse
  const arm = isPen ? 18 : (isTouch ? 24 : 22);
  const gap = isPen ? 5 : 6;
  const rOuter = isPen ? (isSnapped ? 11.5 : 8.5) : (isTouch ? (isSnapped ? 15.5 : 12.5) : (isSnapped ? 14 : 11));
  const rInner = isPen ? 2.6 : 3.2;
  const sw = isPen ? 1.9 : 2.2;
  const haloSw = isPen ? 3.5 : 4.2;

  let out = '';

  // For Touch Draw offset aiming, show subtle guide stem from fingertip up to offset reticle
  if (isTouch && o.rawSvgPt && Array.isArray(o.rawSvgPt)) {
    const fx = o.rawSvgPt[0];
    const fy = o.rawSvgPt[1];
    if (Math.hypot(fx - cx, fy - cy) > 10) {
      out += `<line x1="${fx.toFixed(1)}" y1="${fy.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy + rOuter).toFixed(1)}" stroke="#475569" stroke-width="1.5" stroke-dasharray="3 3" opacity="0.65"/>`;
      out += `<circle cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="4.5" fill="#475569" fill-opacity="0.28" stroke="#ffffff" stroke-width="1.2"/>`;
    }
  }

  // Magnetic tether line when snapped away from raw aim coordinate
  if (rawTouchLl && isSnapped) {
    const rx = mapView.tx + proj.px(rawTouchLl[0]) * mapView.k;
    const ry = mapView.ty + proj.py(rawTouchLl[1]) * mapView.k;
    if (Math.hypot(rx - cx, ry - cy) > 2) {
      out += `<line x1="${rx.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${col}" stroke-width="1.8" stroke-dasharray="4 3"/>`;
      out += `<circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="3.2" fill="#64748b" fill-opacity="0.65"/>`;
    }
  }

  // White contrast halo behind crosshair + ring so it stands out on both satellite imagery & white background
  out += `<g stroke="#ffffff" stroke-width="${haloSw}" stroke-linecap="round" opacity="0.92">`;
  out += `<line x1="${(cx - arm).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx - gap).toFixed(1)}" y2="${cy.toFixed(1)}"/>`;
  out += `<line x1="${(cx + gap).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + arm).toFixed(1)}" y2="${cy.toFixed(1)}"/>`;
  out += `<line x1="${cx.toFixed(1)}" y1="${(cy - arm).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy - gap).toFixed(1)}"/>`;
  out += `<line x1="${cx.toFixed(1)}" y1="${(cy + gap).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy + arm).toFixed(1)}"/>`;
  out += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rOuter}" fill="none"/>`;
  out += `</g>`;

  // Colored foreground crosshair + snap ring + center dot
  out += `<g stroke="${col}" stroke-width="${sw}" stroke-linecap="round">`;
  out += `<line x1="${(cx - arm).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx - gap).toFixed(1)}" y2="${cy.toFixed(1)}"/>`;
  out += `<line x1="${(cx + gap).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(cx + arm).toFixed(1)}" y2="${cy.toFixed(1)}"/>`;
  out += `<line x1="${cx.toFixed(1)}" y1="${(cy - arm).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy - gap).toFixed(1)}"/>`;
  out += `<line x1="${cx.toFixed(1)}" y1="${(cy + gap).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy + arm).toFixed(1)}"/>`;
  out += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rOuter}" fill="${col}" fill-opacity="${isSnapped ? '0.18' : (isParked ? '0.14' : '0.06')}"/>`;
  out += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rInner}" fill="${col}" stroke="none"/>`;
  out += `</g>`;

  // Smart edge-clamped status pill (flips below reticle if near top edge so it is never clipped)
  const badgeText = isParked
    ? (isSnapped ? (isVertex ? 'LOCK VERTEX' : 'LOCK EDGE') : 'AIM LOCKED')
    : (isSnapped ? (isVertex ? 'SNAP VERTEX' : 'SNAP EDGE') : 'AIM');
  const pillW = isSnapped || isParked ? 114 : 76;
  const pillH = 22;
  const pillX = Math.max(10, Math.min(900 - pillW - 10, cx - pillW / 2));
  let pillY = cy - arm - 28;
  if (pillY < 10) pillY = Math.min(688, cy + arm + 8);
  out += `<g transform="translate(${pillX.toFixed(1)}, ${pillY.toFixed(1)})">`;
  out += `<rect x="0" y="0" width="${pillW}" height="${pillH}" rx="6" fill="${col}" stroke="#ffffff" stroke-width="1.4"/>`;
  out += `<text x="${(pillW / 2).toFixed(1)}" y="15" text-anchor="middle" fill="#ffffff" font-size="11.2" font-weight="700" font-family="Sarabun, Inter, sans-serif">${badgeText}</text>`;
  out += `</g>`;
  return out;
}

function renderMapReticleOnly(rawTouchLl, opts) {
  const retEl = document.getElementById('map-reticle');
  if (!retEl) return;
  const projData = currentProject();
  const proj = getEditorProjection(projData);
  const invK = 1 / mapView.k;
  const inSketchMode = isMapDrawingSketchMode();
  const inVertexDrag = Boolean(mapDrag && mapDrag.kind === 'vertex');

  if (hoverPoint && (inSketchMode || inVertexDrag)) {
    retEl.innerHTML = buildReticleSvgMarkup(proj, invK, hoverPoint, rawTouchLl, opts);
  } else if (touchAimPoint && inSketchMode && stylusInputMode === 'touch') {
    retEl.innerHTML = buildReticleSvgMarkup(proj, invK, touchAimPoint, touchAimPoint.rawLl, {
      pointerType: 'touch',
      parked: true
    });
  } else {
    if (retEl.firstChild) retEl.innerHTML = '';
  }
}

let mapWheelHandlesTimer = null;

function updateZoomHudReadout() {
  const projData = currentProject();
  updateMapScaleBarHud(projData, getEditorProjection(projData));
  const hud = document.getElementById('map-coord-readout');
  if (!hud) return;
  const txt = hud.textContent || '';
  if (txt.includes('Zoom ')) {
    const info = getMapZoomInfo(projData);
    hud.textContent = txt.replace(/Zoom\s+[0-9.]+x/, `Zoom Z${info.approxZ.toFixed(1)}`);
  }
}

function zoomMapAround(svgX, svgY, factor, fastMode) {
  const maxK = getMaxMapK(currentProject());
  const nextK = Math.min(maxK, Math.max(0.25, mapView.k * factor));
  mapView.tx = svgX - (svgX - mapView.tx) * (nextK / mapView.k);
  mapView.ty = svgY - (svgY - mapView.ty) * (nextK / mapView.k);
  mapView.k = nextK;
  syncMapViewToProject(false);
  updateZoomHudReadout();
  if (fastMode) {
    markMapInteracting(110);
    renderMapTransformOnly();
  } else {
    if (mapSettleTimer) {
      clearTimeout(mapSettleTimer);
      mapSettleTimer = null;
    }
    mapInteracting = false;
    renderMapTransformOnly();
    const projData = currentProject();
    const proj = getEditorProjection(projData);
    const actLyr = activeLayer(projData);
    renderMapHandlesOnly(projData, actLyr, proj);
    renderMapDraftPreviewOnly(projData, actLyr, proj);
    renderMapReticleOnly();
  }
}

const mapSvg = document.getElementById('map-svg');

let drawTouchAiming = false;
let lastDraftTapAt = 0;

function isMapDrawingSketchMode() {
  if (mapMode === 'create' && drawShape !== 'copy') return true;
  if (mapMode === 'edit' && editTool === 'reshape' && Boolean(selectedFeatureRef)) return true;
  return false;
}

function isFreehandEligibleMode() {
  if (!penFreehandEnabled) return false;
  if (mapMode === 'create') {
    return drawShape === 'line' || drawShape === 'extend' || drawShape === 'poly';
  }
  if (mapMode === 'edit' && editTool === 'reshape' && selectedFeatureRef) {
    return true;
  }
  return false;
}

function noteMapPointerType(e, isContact) {
  const pt = (e && e.pointerType) || 'mouse';
  const prevPt = lastMapPointerType;
  lastMapPointerType = pt;
  if (pt === 'pen' || pt === 'touch') {
    const needSync = !hasSeenTouchOrPen || !document.body.classList.contains('has-touch-pen') || prevPt === 'mouse';
    hasSeenTouchOrPen = true;
    document.body.classList.add('has-touch-pen');
    if (needSync && typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
  } else if (pt === 'mouse' && isContact) {
    let isCoarse = false;
    try { isCoarse = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (_) {}
    if (!isCoarse && document.body.classList.contains('has-touch-pen')) {
      document.body.classList.remove('has-touch-pen');
      touchAimPoint = null;
      if (typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
    }
  }
  // Only refresh Palm Rejection timestamp & auto-lock Pencil mode on ACTUAL pen contact (NOT hover!)
  // so hovering Apple Pencil near the glass never blocks the other hand from panning/zooming.
  if (pt === 'pen' && isContact) {
    lastPenSeenAt = performance.now();
    if (stylusInputMode !== 'pencil') {
      stylusInputMode = 'pencil';
      touchAimPoint = null;
      if (typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
      renderMapDraftPreviewOnly();
      renderMapReticleOnly();
    }
  }
}

function pruneStaleTouchPointers() {
  if (mapTouchPointers.size === 0) return;
  const now = performance.now();
  mapTouchPointers.forEach((tp, id) => {
    if (!tp || (now - (tp.lastSeen || 0)) > 2500) {
      mapTouchPointers.delete(id);
    }
  });
}

function isLikelyPalmTouch(e) {
  if (!e || e.pointerType !== 'touch') return false;
  // Active Apple Pencil touching the glass -> strictly reject palm touch
  if (activePenPointerId !== null) return true;
  // Never block the 2nd+ finger of a multi-touch pinch-zoom gesture
  if (mapTouchPointers.size >= 1) return false;
  // Post-pen cooldown: short 80ms bounce guard in Pencil mode (where touch can't drop stray points anyway),
  // full 280ms guard in explicit Touch Draw mode where a trailing palm brush could drop a stray vertex.
  const cooldownMs = stylusInputMode === 'touch' ? PALM_REJECT_MS : 80;
  if ((isMapDrawingSketchMode() || mapMode === 'edit') && lastPenSeenAt > 0 && (performance.now() - lastPenSeenAt) < cooldownMs) {
    return true;
  }
  // Broad palm contact area heuristic ONLY in explicit Finger Draw mode ('touch'),
  // and raised to > 72px so normal 50-65px adult thumbs on iPadOS Safari are NEVER rejected during pan/pinch!
  if (stylusInputMode === 'touch' && mapTouchPointers.size === 0) {
    const w = Number(e.width) || 0;
    const h = Number(e.height) || 0;
    if (w > 72 || h > 72) return true;
  }
  return false;
}

function getTouchAimOffsetSvgY(pointerType) {
  if (pointerType !== 'touch' || stylusInputMode !== 'touch') return 0;
  if (!isMapDrawingSketchMode()) return 0;
  const now = performance.now();
  if (_cachedSvgEl !== mapSvg || !_cachedSvgInvCtm || (now - _cachedSvgCtmAt) > 250) {
    const ctm = mapSvg.getScreenCTM();
    if (ctm) {
      _cachedSvgEl = mapSvg;
      _cachedSvgInvCtm = ctm.inverse();
      _cachedSvgPoint = mapSvg.createSVGPoint();
      _cachedSvgCtmAt = now;
    }
  }
  const invScaleY = (_cachedSvgInvCtm && _cachedSvgInvCtm.d && Math.abs(_cachedSvgInvCtm.d) > 1e-4)
    ? Math.abs(_cachedSvgInvCtm.d)
    : 1;
  return 52 * invScaleY;
}

function simplifyScreenPolyline(pts, proj, tolSvgPx) {
  if (!Array.isArray(pts) || pts.length <= 2) return pts ? [...pts] : [];
  const tolSq = tolSvgPx * tolSvgPx;
  const sxArr = new Float64Array(pts.length);
  const syArr = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    sxArr[i] = mapView.tx + proj.px(pts[i][0]) * mapView.k;
    syArr[i] = mapView.ty + proj.py(pts[i][1]) * mapView.k;
  }
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a <= 1) continue;
    const ax = sxArr[a], ay = syArr[a];
    const bx = sxArr[b], by = syArr[b];
    const vx = bx - ax, vy = by - ay;
    const len2 = vx * vx + vy * vy;
    let maxD2 = -1;
    let maxIdx = -1;
    for (let i = a + 1; i < b; i++) {
      let d2;
      if (len2 < 1e-9) {
        const dx = sxArr[i] - ax, dy = syArr[i] - ay;
        d2 = dx * dx + dy * dy;
      } else {
        const t = Math.max(0, Math.min(1, ((sxArr[i] - ax) * vx + (syArr[i] - ay) * vy) / len2));
        const qx = ax + t * vx, qy = ay + t * vy;
        const dx = sxArr[i] - qx, dy = syArr[i] - qy;
        d2 = dx * dx + dy * dy;
      }
      if (d2 > maxD2) {
        maxD2 = d2;
        maxIdx = i;
      }
    }
    if (maxD2 > tolSq && maxIdx > a && maxIdx < b) {
      keep[maxIdx] = 1;
      stack.push([a, maxIdx], [maxIdx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push([+pts[i][0].toFixed(7), +pts[i][1].toFixed(7)]);
  }
  return out;
}

function commitFreehandStroke(rawPts) {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const proj = getEditorProjection(projData);
  if (!rawPts || rawPts.length < 2) {
    renderMapDraftPreviewOnly(projData, actLyr, proj);
    renderMapReticleOnly();
    return;
  }
  const simplified = simplifyScreenPolyline(rawPts, proj, 2.4);
  if (simplified.length < 2) {
    renderMapDraftPreviewOnly(projData, actLyr, proj);
    renderMapReticleOnly();
    return;
  }

  const snapCtx = getActiveSketchSnapContext(projData);

  // Snap stroke endpoints cleanly to OTHER features without hooking back onto self or breaking Reshape boundary crossing
  if (snapEnabled) {
    const isExtend = mapMode === 'create' && drawShape === 'extend';
    const isReshape = mapMode === 'edit' && editTool === 'reshape';
    if (!isExtend && !isReshape) {
      const s0 = snapCoordinate(proj, simplified[0], snapCtx.skipUid, 'pen', snapCtx);
      if (s0.snapped) simplified[0] = [+s0.coord[0].toFixed(7), +s0.coord[1].toFixed(7)];
    }
    if (!isReshape) {
      const sLast = snapCoordinate(proj, simplified[simplified.length - 1], snapCtx.skipUid, 'pen', snapCtx);
      if (sLast.snapped) simplified[simplified.length - 1] = [+sLast.coord[0].toFixed(7), +sLast.coord[1].toFixed(7)];
    }
  }

  if (mapMode === 'edit' && editTool === 'reshape') {
    draftPoints = simplified;
    const ok = applyReshapeSketch();
    if (!ok) {
      // Clear failed freehand stroke cleanly so user is never left with an orphan 50-point sketch
      draftPoints = [];
      hoverPoint = null;
      syncMapToolbarUI();
      renderMapHandlesOnly(projData, actLyr, proj);
      renderMapDraftPreviewOnly(projData, actLyr, proj);
      renderMapReticleOnly();
    }
    return;
  }

  if (mapMode === 'create' && actLyr) {
    if (drawShape === 'poly') {
      if (simplified.length < 3) {
        showStatus('Draw a longer path to form a polygon (at least 3 points)', true);
        renderMapDraftPreviewOnly(projData, actLyr, proj);
        return;
      }
      draftPoints = simplified;
      finishDraftPolygon();
      return;
    }
    if (drawShape === 'extend') {
      const extCtx = getResolvedLineExtendContext(projData);
      if (extCtx && extCtx.anchorPt && simplified.length >= 2) {
        // Drop leading point if virtually identical to anchorPt so extension connects smoothly with zero kink
        const dAnchor = Math.hypot(
          proj.px(simplified[0][0]) - proj.px(extCtx.anchorPt[0]),
          proj.py(simplified[0][1]) - proj.py(extCtx.anchorPt[1])
        ) * mapView.k;
        if (dAnchor < 5) {
          simplified.shift();
        }
      }
      if (!simplified.length) {
        renderMapDraftPreviewOnly(projData, actLyr, proj);
        return;
      }
      draftPoints = simplified;
      finishDraftPolygon();
      return;
    }
    if (drawShape === 'line') {
      draftPoints = simplified;
      finishDraftPolygon();
      return;
    }
  }
}

function resetMapGestureState(opts) {
  const o = opts || {};
  cancelPendingHoverReticle();
  cancelPendingMapDragFrame();
  if (mapTransformRaf) {
    cancelAnimationFrame(mapTransformRaf);
    mapTransformRaf = 0;
  }
  if (mapInteracting) {
    scheduleMapSettleRender(40);
  }

  const idsToRelease = [];
  if (activeMapPointer && activeMapPointer.id !== undefined) idsToRelease.push(activeMapPointer.id);
  mapTouchPointers.forEach((_, id) => idsToRelease.push(id));
  idsToRelease.forEach((id) => {
    try {
      if (mapSvg.hasPointerCapture && mapSvg.hasPointerCapture(id)) {
        mapSvg.releasePointerCapture(id);
      }
    } catch (_) {}
  });

  if (mapDrag) {
    const ds = mapDrag;
    mapDrag = null;
    if (o.rollbackDrag && ds.moved && ds.snapshot && ds.snapshot.kind === 'feature-edit') {
      const proj = currentProject();
      const lyr = proj && (proj.layers || []).find((l) => l.id === ds.snapshot.layerId);
      if (lyr && Array.isArray(lyr.features)) {
        const fi = lyr.features.findIndex((f) => f && f.properties && f.properties.uid === ds.snapshot.uid);
        if (fi >= 0) {
          try {
            lyr.features[fi] = JSON.parse(ds.snapshot.featureJson);
            invalidateLayerSpatialIndex(lyr);
          } catch (_) {}
        }
      }
      renderMapVisualsOnly({ skipSummary: true });
    }
  }

  const wasMovedMiddlePan = !!(activeMapPointer && activeMapPointer.isMiddlePan && activeMapPointer.moved);

  mapTouchPointers.clear();
  mapPointers.clear();
  activeMapPointer = null;
  activePenPointerId = null;
  drawTouchAiming = false;
  freehandActive = false;
  freehandPoints = [];
  hoverPoint = null;
  if (o.clearTouchAim) {
    touchAimPoint = null;
  }
  if (wasMovedMiddlePan) {
    syncMapViewToProject(false);
    updateZoomHudReadout();
  }

  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const proj = getEditorProjection(projData);
  if (typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
  renderMapHandlesOnly(projData, actLyr, proj);
  renderMapDraftPreviewOnly(projData, actLyr, proj);
  renderMapReticleOnly();
}

function tryStartMapFeatureDrag(e, projData, sx, sy, vtxAttr) {
  const ptrType = e.pointerType || 'mouse';
  if (mapMode === 'edit' && editTool === 'move_label') {
    const actLyr = activeLayer(projData);
    if (actLyr && actLyr.labels && actLyr.labels.enabled && actLyr.labels.field) {
      const proj = getEditorProjection(projData);
      const feats = liveFeatures(actLyr);
      let bestFeat = null;
      let bestDist = ptrType === 'touch' ? 46 : 40;
      let bestOrigLon = 0;
      let bestOrigLat = 0;

      for (let i = feats.length - 1; i >= 0; i--) {
        const f = feats[i];
        const rawVal = f.properties ? f.properties[actLyr.labels.field] : '';
        if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;

        const [cx, cy] = featureCentroidPx(f, proj.px, proj.py);
        let fx = cx;
        let fy = cy;
        if (f.properties && f.properties._lbl_lon !== undefined) {
          fx = proj.px(f.properties._lbl_lon);
          fy = proj.py(f.properties._lbl_lat);
        }
        const screenFx = fx * mapView.k + mapView.tx;
        const screenFy = fy * mapView.k + mapView.ty;
        const dist = Math.hypot(sx - screenFx, sy - screenFy);
        if (dist < bestDist) {
          bestDist = dist;
          bestFeat = f;
          bestOrigLon = f.properties._lbl_lon !== undefined ? f.properties._lbl_lon : proj.toLon(cx);
          bestOrigLat = f.properties._lbl_lat !== undefined ? f.properties._lbl_lat : proj.toLat(cy);
        }
      }

      if (bestFeat) {
        try { mapSvg.setPointerCapture(e.pointerId); } catch (_) {}
        mapSvg.style.cursor = 'grabbing';
        mapDrag = {
          kind: 'move_label',
          pointerId: e.pointerId,
          pointerType: ptrType,
          projectId: projData.id,
          layer: actLyr,
          layerId: actLyr.id,
          feat: bestFeat,
          startX: sx,
          startY: sy,
          origLon: bestOrigLon,
          origLat: bestOrigLat,
          snapshot: null,
          moved: false
        };
        scheduleMapDragVisualFrame(false, null, ptrType);
        return true;
      }
    }
  }

  if (mapMode === 'edit' && editTool === 'move') {
    const ll = mapScreenToLonLat(projData, sx, sy);
    const proj = getEditorProjection(projData);
    let targetLyr = null;
    let targetFeat = null;
    if (selectedFeatureRef) {
      const sl = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
      const sf = sl && liveFeatures(sl).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
      if (sf && pointInFeature(sf, ll[0], ll[1], proj, ptrType)) {
        targetLyr = sl;
        targetFeat = sf;
      }
    }
    if (!targetFeat) {
      const actLyr = activeLayer(projData);
      if (actLyr && actLyr.visible !== false) {
        const found = findTopFeatureInLayerAt(actLyr, ll[0], ll[1], proj, ptrType);
        if (found) {
          targetLyr = actLyr;
          targetFeat = found;
          setSingleSelection(actLyr.id, found.properties.uid);
        }
      }
    }
    if (targetFeat && targetLyr) {
      try { mapSvg.setPointerCapture(e.pointerId); } catch (_) {}
      mapSvg.style.cursor = 'grabbing';
      mapDrag = {
        kind: 'move_feature',
        pointerId: e.pointerId,
        pointerType: ptrType,
        projectId: projData.id,
        layer: targetLyr,
        feat: targetFeat,
        lastLl: ll,
        snapshot: null,
        moved: false
      };
      scheduleMapDragVisualFrame(false, null, ptrType);
      return true;
    }
  }

  if (mapMode === 'edit' && editTool === 'vertex' && vtxAttr && selectedFeatureRef) {
    const selLyr = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
    try { mapSvg.setPointerCapture(e.pointerId); } catch (_) {}
    mapDrag = {
      kind: 'vertex',
      pointerId: e.pointerId,
      pointerType: ptrType,
      projectId: projData.id,
      layer: selLyr || null,
      vtx: vtxAttr.split(',').map(Number),
      snapshot: null,
      moved: false
    };
    return true;
  }

  return false;
}

function handleActiveMapDragMove(e, projData, p, ll) {
  const ptrType = e.pointerType || 'mouse';
  if (mapDrag.kind === 'move_feature') {
    if (mapDrag.moved || Math.hypot(e.clientX - p.clientX, e.clientY - p.clientY) >= 4) {
      if (!mapDrag.moved) {
        const uid = mapDrag.feat && mapDrag.feat.properties && mapDrag.feat.properties.uid;
        if (mapDrag.layer && uid) {
          if (mapDrag.layer._repoPreset) mapDrag.layer._repoPresetDirty = true;
          mapDrag.snapshot = {
            projectId: mapDrag.projectId || projData.id,
            kind: 'feature-edit',
            layerId: mapDrag.layer.id,
            uid,
            featureJson: JSON.stringify(mapDrag.feat)
          };
        }
      }
      mapDrag.moved = true;
      p.moved = true;
      const dLon = ll[0] - mapDrag.lastLl[0];
      const dLat = ll[1] - mapDrag.lastLl[1];
      mapDrag.lastLl = ll;
      window.TGISGeo.translateGeometry(mapDrag.feat.geometry, dLon, dLat);
      if (mapDrag.feat.properties) {
        if (mapDrag.feat.properties._lbl_lon !== undefined) mapDrag.feat.properties._lbl_lon += dLon;
        if (mapDrag.feat.properties._lbl_lat !== undefined) mapDrag.feat.properties._lbl_lat += dLat;
        mapDrag.feat.properties.updated = new Date().toISOString();
      }
      invalidateLayerSpatialIndex(mapDrag.layer);
      scheduleMapDragVisualFrame(false, null, ptrType);
    }
    return true;
  }

  if (mapDrag.kind === 'move_label') {
    if (mapDrag.moved || Math.hypot(e.clientX - p.clientX, e.clientY - p.clientY) >= 3) {
      if (!mapDrag.moved) {
        const uid = mapDrag.feat && mapDrag.feat.properties && mapDrag.feat.properties.uid;
        if (mapDrag.layerId && uid) {
          if (mapDrag.layer && mapDrag.layer._repoPreset) mapDrag.layer._repoPresetDirty = true;
          mapDrag.snapshot = {
            projectId: mapDrag.projectId || projData.id,
            kind: 'feature-edit',
            layerId: mapDrag.layerId,
            uid,
            featureJson: JSON.stringify(mapDrag.feat)
          };
        }
      }
      mapDrag.moved = true;
      p.moved = true;
      const startLl = mapScreenToLonLat(projData, mapDrag.startX, mapDrag.startY);
      const dLon = ll[0] - startLl[0];
      const dLat = ll[1] - startLl[1];
      mapDrag.feat.properties._lbl_lon = mapDrag.origLon + dLon;
      mapDrag.feat.properties._lbl_lat = mapDrag.origLat + dLat;
      scheduleMapDragVisualFrame(false, null, ptrType);
    }
    return true;
  }

  if (mapDrag.kind === 'vertex' && selectedFeatureRef) {
    const dragThresh = ptrType === 'touch' ? 8 : (ptrType === 'pen' ? 4 : 3);
    if (mapDrag.moved || Math.hypot(e.clientX - p.clientX, e.clientY - p.clientY) >= dragThresh) {
      const selLyr = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
      const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
      if (!mapDrag.moved && selLyr && selFeat) {
        if (selLyr._repoPreset) selLyr._repoPresetDirty = true;
        mapDrag.snapshot = {
          projectId: mapDrag.projectId || projData.id,
          kind: 'feature-edit',
          layerId: selLyr.id,
          uid: selectedFeatureRef.uid,
          featureJson: JSON.stringify(selFeat)
        };
      }
      mapDrag.moved = true;
      p.moved = true;
      if (selFeat && selFeat.geometry) {
        const proj = getEditorProjection(projData);
        const snapped = snapCoordinate(proj, ll, selectedFeatureRef.uid, ptrType);
        hoverPoint = snapped;
        const [pi, ri, vi] = mapDrag.vtx;
        const gKind = window.TGISGeo.geomKindOf(selFeat.geometry);
        const newPt = [+snapped.coord[0].toFixed(7), +snapped.coord[1].toFixed(7)];
        let mutated = false;
        if (gKind === 'point') {
          if (selFeat.geometry.type === 'Point') {
            selFeat.geometry.coordinates = newPt;
            mutated = true;
          } else if (selFeat.geometry.coordinates[vi]) {
            selFeat.geometry.coordinates[vi] = newPt;
            mutated = true;
          }
        } else if (gKind === 'line') {
          const lines = selFeat.geometry.type === 'LineString' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
          const line = lines[pi];
          if (line && line[vi]) {
            line[vi] = newPt;
            mutated = true;
          }
        } else {
          const polys = selFeat.geometry.type === 'Polygon' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
          const ring = polys[pi] && polys[pi][ri];
          if (ring && ring[vi]) {
            const isClosed = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
            ring[vi] = newPt;
            if (vi === 0 && isClosed) ring[ring.length - 1] = [...newPt];
            mutated = true;
          }
        }
        if (mutated) {
          selFeat.properties.updated = new Date().toISOString();
          invalidateLayerSpatialIndex(selLyr);
          scheduleMapDragVisualFrame(true, ll, ptrType);
        }
      }
    }
    return true;
  }

  return false;
}

function finalizeMapDragCommit() {
  cancelPendingMapDragFrame();
  const ds = mapDrag;
  mapDrag = null;
  if (!ds) return;

  if (ds.kind === 'move_feature') {
    syncMapToolbarUI();
    if (ds.moved) {
      if (ds.snapshot) {
        undoStack.push(ds.snapshot);
        if (undoStack.length > 25) undoStack.shift();
      }
      saveStore();
      renderMapPage({ deferSidebar: true });
      markLayoutDirty();
    } else {
      renderMapPage({ deferSidebar: true });
    }
    return;
  }

  if (ds.kind === 'move_label') {
    if (mapMode === 'edit' && editTool === 'move_label') mapSvg.style.cursor = 'grab';
    if (ds.moved) {
      if (ds.snapshot) {
        undoStack.push(ds.snapshot);
        if (undoStack.length > 25) undoStack.shift();
      }
      saveStore();
      renderMapPage({ deferSidebar: true });
      markLayoutDirty();
    } else {
      renderMapVisualsOnly();
    }
    return;
  }

  if (ds.kind === 'vertex') {
    hoverPoint = null;
    renderMapReticleOnly();
    if (ds.moved) {
      if (ds.snapshot) {
        undoStack.push(ds.snapshot);
        if (undoStack.length > 25) undoStack.shift();
      }
      selectedVertex = ds.vtx;
      saveStore();
      syncMapToolbarUI();
      renderMapPage({ deferSidebar: true });
      markLayoutDirty();
    } else {
      selectedVertex = ds.vtx;
      syncMapToolbarUI();
      renderMapPage({ deferSidebar: true });
    }
  }
}

// Prevent native Windows/Chromium middle-click autoscroll icon on map stage
mapSvg.addEventListener('mousedown', (e) => {
  if (e.button === 1) e.preventDefault();
});
mapSvg.addEventListener('auxclick', (e) => {
  if (e.button === 1) e.preventDefault();
});

mapSvg.addEventListener('pointerdown', (e) => {
  const ptrType = e.pointerType || 'mouse';
  noteMapPointerType(e, true);

  // PC Mouse Middle-Button (Scroll-wheel press) -> Pan map in ALL modes (including Create/Edit/Measure)
  // without placing a stray vertex or canceling active sketch/selection.
  if (ptrType === 'mouse' && e.button === 1) {
    if (e.cancelable) e.preventDefault();
    if (mapDrag) return;
    cancelPendingHoverReticle();
    const [sx, sy] = svgPoint(mapSvg, e.clientX, e.clientY);
    try { mapSvg.setPointerCapture(e.pointerId); } catch (_) {}
    const prevCursor = mapSvg.style.cursor;
    mapSvg.style.cursor = 'grabbing';
    activeMapPointer = {
      id: e.pointerId,
      pointerType: 'mouse',
      sx,
      sy,
      clientX: e.clientX,
      clientY: e.clientY,
      moved: false,
      target: e.target,
      isMiddlePan: true,
      prevCursor
    };
    return;
  }

  // Guard PC mouse right/other buttons so right-click NEVER places a stray vertex
  if (ptrType === 'mouse' && e.button !== 0) {
    return;
  }

  const projData = currentProject();
  const [sx, sy] = svgPoint(mapSvg, e.clientX, e.clientY);
  const vtxAttr = e.target && e.target.getAttribute && e.target.getAttribute('data-vtx');
  const isDrawingSketch = isMapDrawingSketchMode();

  // ---- TOUCH PATH (Isolated from Pen/Mouse for rock-solid Palm Rejection & Pinch-Zoom) ----
  if (ptrType === 'touch') {
    pruneStaleTouchPointers();
    if (isLikelyPalmTouch(e)) {
      return;
    }

    const nowTs = performance.now();
    mapTouchPointers.set(e.pointerId, {
      id: e.pointerId,
      pointerType: 'touch',
      sx,
      sy,
      clientX: e.clientX,
      clientY: e.clientY,
      lastSeen: nowTs,
      moved: false,
      pinched: false,
      target: e.target
    });

    if (mapTouchPointers.size >= 2) {
      // 2+ fingers -> immediately switch to clean North-Up Pinch-Zoom + Pan in ALL modes
      cancelPendingHoverReticle();
      drawTouchAiming = false;
      hoverPoint = null;
      if (mapDrag && mapDrag.pointerType === 'touch') {
        const ds = mapDrag;
        mapDrag = null;
        if (ds.moved && ds.snapshot && ds.snapshot.kind === 'feature-edit') {
          const lyr = (projData.layers || []).find((l) => l.id === ds.snapshot.layerId);
          if (lyr && Array.isArray(lyr.features)) {
            const fi = lyr.features.findIndex((f) => f && f.properties && f.properties.uid === ds.snapshot.uid);
            if (fi >= 0) {
              try {
                lyr.features[fi] = JSON.parse(ds.snapshot.featureJson);
                invalidateLayerSpatialIndex(lyr);
              } catch (_) {}
            }
          }
          renderMapVisualsOnly({ skipSummary: true });
        }
      }
      if (activeMapPointer && activeMapPointer.pointerType === 'touch') {
        activeMapPointer = null;
      }
      mapTouchPointers.forEach((tp) => {
        tp.pinched = true;
        tp.moved = true;
        tp.lastSeen = nowTs;
      });
      renderMapDraftPreviewOnly(projData, activeLayer(projData), getEditorProjection(projData));
      renderMapReticleOnly();
      return;
    }

    // 1-Finger Touch in Pencil-First Mode -> Safe Pan ONLY in Create/Edit (no accidental points/vertex pulls)
    if (stylusInputMode === 'pencil') {
      return;
    }

    // 1-Finger Touch in explicit Finger Draw Mode ('touch')
    const extEndEl = (mapMode === 'create' && drawShape === 'extend' && e.target && e.target.closest)
      ? e.target.closest('[data-extend-end]')
      : null;
    if (extEndEl) {
      const [pIdxStr, endKind] = String(extEndEl.getAttribute('data-extend-end') || '0,end').split(',');
      mapTouchPointers.delete(e.pointerId);
      setLineExtendEnd(endKind === 'start' ? 'start' : 'end', parseInt(pIdxStr, 10) || 0);
      return;
    }

    if (isDrawingSketch) {
      drawTouchAiming = true;
      activeMapPointer = mapTouchPointers.get(e.pointerId);
      const aimSy = sy - getTouchAimOffsetSvgY('touch');
      const aimLl = mapScreenToLonLat(projData, sx, aimSy);
      const proj = getEditorProjection(projData);
      const snapCtx = getActiveSketchSnapContext(projData);
      hoverPoint = snapCoordinate(proj, aimLl, snapCtx.skipUid, 'touch', snapCtx);
      renderMapDraftPreviewOnly(projData, activeLayer(projData), proj);
      renderMapReticleOnly(aimLl, { pointerType: 'touch', rawSvgPt: [sx, sy], parked: false });
      return;
    }

    if (tryStartMapFeatureDrag(e, projData, sx, sy, vtxAttr)) {
      activeMapPointer = mapTouchPointers.get(e.pointerId);
    }
    return;
  }

  // ---- APPLE PENCIL ('pen') & PC MOUSE ('mouse') PATH ----
  if (ptrType === 'pen') {
    activePenPointerId = e.pointerId;
    lastPenSeenAt = performance.now();
    // Clear any stray palm touches that may have landed just before the Pencil tip
    if (mapTouchPointers.size > 0) {
      mapTouchPointers.clear();
    }
  }

  const extEndEl = (mapMode === 'create' && drawShape === 'extend' && e.target && e.target.closest)
    ? e.target.closest('[data-extend-end]')
    : null;
  if (extEndEl) {
    const [pIdxStr, endKind] = String(extEndEl.getAttribute('data-extend-end') || '0,end').split(',');
    if (ptrType === 'pen') activePenPointerId = null;
    setLineExtendEnd(endKind === 'start' ? 'start' : 'end', parseInt(pIdxStr, 10) || 0);
    return;
  }

  mapDrag = null;
  activeMapPointer = {
    id: e.pointerId,
    pointerType: ptrType,
    sx,
    sy,
    clientX: e.clientX,
    clientY: e.clientY,
    moved: false,
    target: e.target
  };

  if (isDrawingSketch) {
    try { mapSvg.setPointerCapture(e.pointerId); } catch (_) {}
    const ll = mapScreenToLonLat(projData, sx, sy);
    const proj = getEditorProjection(projData);
    const snapCtx = getActiveSketchSnapContext(projData);

    // Apple Pencil Freehand Mode (only when explicitly enabled on pen/touch UI)
    if (ptrType === 'pen' && isFreehandEligibleMode()) {
      freehandActive = true;
      const isExtend = mapMode === 'create' && drawShape === 'extend';
      const isReshape = mapMode === 'edit' && editTool === 'reshape';
      const startPt = (!isExtend && !isReshape)
        ? snapCoordinate(proj, ll, snapCtx.skipUid, 'pen', snapCtx).coord
        : ll;
      freehandPoints = [[+startPt[0].toFixed(7), +startPt[1].toFixed(7)]];
      hoverPoint = null;
      renderMapReticleOnly();
      scheduleMapFreehandFrame();
      return;
    }

    drawTouchAiming = true;
    hoverPoint = snapCoordinate(proj, ll, snapCtx.skipUid, ptrType, snapCtx);
    renderMapDraftPreviewOnly(projData, activeLayer(projData), proj);
    renderMapReticleOnly(ll, { pointerType: ptrType, parked: false });
    return;
  }

  tryStartMapFeatureDrag(e, projData, sx, sy, vtxAttr);
});

mapSvg.addEventListener('pointermove', (e) => {
  const ptrType = e.pointerType || 'mouse';
  const projData = currentProject();
  const [sx, sy] = svgPoint(mapSvg, e.clientX, e.clientY);
  const ll = mapScreenToLonLat(projData, sx, sy);
  scheduleCoordReadoutUpdate(ll);

  const isDrawingSketch = isMapDrawingSketchMode();

  // ---- TOUCH MOVE ----
  if (ptrType === 'touch') {
    const tp = mapTouchPointers.get(e.pointerId);
    if (!tp) return; // Ignored palm touch
    tp.lastSeen = performance.now();

    if (mapTouchPointers.size >= 2) {
      drawTouchAiming = false;
      // Always pair the moving finger with a live partner (never frozen slice(0, 2)!)
      const otherEntry = [...mapTouchPointers.entries()].find(([id]) => id !== e.pointerId);
      if (otherEntry) {
        const [, o] = otherEntry;
        const dist0 = Math.hypot(tp.sx - o.sx, tp.sy - o.sy);
        const dist1 = Math.hypot(sx - o.sx, sy - o.sy);
        if (dist0 > 2) {
          const mid0X = (tp.sx + o.sx) / 2;
          const mid0Y = (tp.sy + o.sy) / 2;
          const mid1X = (sx + o.sx) / 2;
          const mid1Y = (sy + o.sy) / 2;
          const maxK = getMaxMapK(projData);
          const nextK = Math.min(maxK, Math.max(0.25, mapView.k * (dist1 / dist0)));
          mapView.tx = mid1X - (mid0X - mapView.tx) * (nextK / mapView.k);
          mapView.ty = mid1Y - (mid0Y - mapView.ty) * (nextK / mapView.k);
          mapView.k = nextK;
          tp.moved = true;
          o.moved = true;
          tp.pinched = true;
          o.pinched = true;
          markMapInteracting(140);
          renderMapTransformOnly();
        }
      }
      tp.sx = sx;
      tp.sy = sy;
      return;
    }

    if (isDrawingSketch && drawTouchAiming && activeMapPointer && activeMapPointer.id === e.pointerId) {
      if (!tp.moved && Math.hypot(e.clientX - tp.clientX, e.clientY - tp.clientY) >= 6) {
        tp.moved = true;
      }
      const aimSy = sy - getTouchAimOffsetSvgY('touch');
      const aimLl = mapScreenToLonLat(projData, sx, aimSy);
      scheduleMapHoverReticle(aimLl, { pointerType: 'touch', rawSvgPt: [sx, sy] });
      tp.sx = sx;
      tp.sy = sy;
      return;
    }

    if (mapDrag && mapDrag.pointerId === e.pointerId) {
      handleActiveMapDragMove(e, projData, tp, ll);
      tp.sx = sx;
      tp.sy = sy;
      return;
    }

    // 1-Finger Touch Pan (safe in Pencil mode & Select mode)
    if (!tp.moved && Math.hypot(e.clientX - tp.clientX, e.clientY - tp.clientY) >= 8) {
      tp.moved = true;
    }
    if (tp.moved) {
      if (stylusInputMode === 'touch' && mapMode === 'edit' && editTool === 'move_label') {
        tp.sx = sx;
        tp.sy = sy;
        return;
      }
      mapView.tx += sx - tp.sx;
      mapView.ty += sy - tp.sy;
      markMapInteracting(140);
      renderMapTransformOnly();
    }
    tp.sx = sx;
    tp.sy = sy;
    return;
  }

  // Self-heal activePenPointerId if pen is clearly hovering (buttons===0 & pressure===0) after a missed pointerup
  if (ptrType === 'pen' && activePenPointerId === e.pointerId && e.buttons === 0 && (Number(e.pressure) || 0) === 0) {
    activePenPointerId = null;
    if (activeMapPointer && activeMapPointer.id === e.pointerId) {
      activeMapPointer = null;
      drawTouchAiming = false;
      freehandActive = false;
    }
  }

  // ---- HOVER (PC Mouse Hover OR Apple Pencil Hover on iPad Pro/Air) ----
  if (!activeMapPointer || activeMapPointer.id !== e.pointerId) {
    if (ptrType === 'pen' && activePenPointerId === null && e.buttons === 0) {
      // isContact = false -> Hover reveals UI if needed, NEVER refreshes lastPenSeenAt / Palm Rejection!
      noteMapPointerType(e, false);
      if (isDrawingSketch && !isFreehandEligibleMode()) {
        scheduleMapHoverReticle(ll, { pointerType: 'pen' });
      }
    } else if (ptrType === 'mouse' && e.buttons === 0) {
      if (isDrawingSketch) {
        scheduleMapHoverReticle(ll, { pointerType: 'mouse' });
      }
    }
    return;
  }

  const ap = activeMapPointer;

  // ---- PC MOUSE MIDDLE-BUTTON (SCROLL-WHEEL) PAN IN ALL MODES ----
  if (ap.isMiddlePan) {
    if (e.buttons === 0) {
      handleMapPointerEnd(e);
      return;
    }
    if (!ap.moved && Math.hypot(e.clientX - ap.clientX, e.clientY - ap.clientY) >= 2) {
      ap.moved = true;
    }
    if (ap.moved) {
      mapView.tx += sx - ap.sx;
      mapView.ty += sy - ap.sy;
      markMapInteracting(140);
      renderMapTransformOnly();
    }
    ap.sx = sx;
    ap.sy = sy;
    return;
  }

  // ---- APPLE PENCIL FREEHAND STREAMING (rAF preview only, zero full redraws) ----
  if (freehandActive && ptrType === 'pen') {
    const proj = getEditorProjection(projData);
    const lastPt = freehandPoints[freehandPoints.length - 1];
    const lastSx = mapView.tx + proj.px(lastPt[0]) * mapView.k;
    const lastSy = mapView.ty + proj.py(lastPt[1]) * mapView.k;
    if (Math.hypot(sx - lastSx, sy - lastSy) >= 5) {
      freehandPoints.push([+ll[0].toFixed(7), +ll[1].toFixed(7)]);
      ap.moved = true;
      scheduleMapFreehandFrame();
    }
    ap.sx = sx;
    ap.sy = sy;
    return;
  }

  if (isDrawingSketch && drawTouchAiming) {
    if (!ap.moved && Math.hypot(e.clientX - ap.clientX, e.clientY - ap.clientY) >= 4) {
      ap.moved = true;
    }
    scheduleMapHoverReticle(ll, { pointerType: ptrType });
    ap.sx = sx;
    ap.sy = sy;
    return;
  }

  if (mapDrag && mapDrag.pointerId === e.pointerId) {
    handleActiveMapDragMove(e, projData, ap, ll);
    ap.sx = sx;
    ap.sy = sy;
    return;
  }

  // Mouse / Pen Pan in non-drawing modes
  if (!ap.moved && Math.hypot(e.clientX - ap.clientX, e.clientY - ap.clientY) >= 6) {
    ap.moved = true;
  }
  if (ap.moved) {
    if (mapMode === 'edit' && editTool === 'move_label') {
      ap.sx = sx;
      ap.sy = sy;
      return;
    }
    mapView.tx += sx - ap.sx;
    mapView.ty += sy - ap.sy;
    markMapInteracting(140);
    renderMapTransformOnly();
  }
  ap.sx = sx;
  ap.sy = sy;
});

function handleMapPointerEnd(e) {
  const ptrType = e.pointerType || 'mouse';
  const isCancel = e.type === 'pointercancel' || e.type === 'lostpointercapture';

  try {
    if (mapSvg.hasPointerCapture && mapSvg.hasPointerCapture(e.pointerId)) {
      mapSvg.releasePointerCapture(e.pointerId);
    }
  } catch (_) {}

  if (ptrType === 'pen' && activePenPointerId === e.pointerId) {
    activePenPointerId = null;
    lastPenSeenAt = performance.now();
  }

  // ---- HARDENED INTERRUPT / CANCEL CLEANUP (NEVER drops a stray vertex!) ----
  if (isCancel) {
    if (activeMapPointer && activeMapPointer.id === e.pointerId) {
      resetMapGestureState({ rollbackDrag: true });
      return;
    }
    if (mapTouchPointers.has(e.pointerId)) {
      mapTouchPointers.delete(e.pointerId);
      if (mapTouchPointers.size === 0) {
        cancelPendingHoverReticle();
        drawTouchAiming = false;
        hoverPoint = null;
        renderMapDraftPreviewOnly();
        renderMapReticleOnly();
      }
    }
    return;
  }

  // ---- TOUCH POINTERUP ----
  if (ptrType === 'touch') {
    const tp = mapTouchPointers.get(e.pointerId);
    mapTouchPointers.delete(e.pointerId);
    if (!tp) return;

    if (tp.pinched) {
      if (mapTouchPointers.size === 0) {
        syncMapViewToProject(false);
        updateZoomHudReadout();
        const projData = currentProject();
        const proj = getEditorProjection(projData);
        const actLyr = activeLayer(projData);
        renderMapTransformOnly();
        renderMapHandlesOnly(projData, actLyr, proj);
        renderMapDraftPreviewOnly(projData, actLyr, proj);
        renderMapReticleOnly();
        scheduleMapSettleRender(40);
      }
      return;
    }

    if (mapDrag && mapDrag.pointerId === e.pointerId) {
      if (activeMapPointer && activeMapPointer.id === e.pointerId) activeMapPointer = null;
      finalizeMapDragCommit();
      return;
    }

    if (isMapDrawingSketchMode() && drawTouchAiming && activeMapPointer && activeMapPointer.id === e.pointerId) {
      cancelPendingHoverReticle();
      drawTouchAiming = false;
      activeMapPointer = null;
      const aimSy = tp.sy - getTouchAimOffsetSvgY('touch');
      const projData = currentProject();
      const proj = getEditorProjection(projData);
      const aimLl = mapScreenToLonLat(projData, tp.sx, aimSy);
      const snapCtx = getActiveSketchSnapContext(projData);
      const snapped = snapCoordinate(proj, aimLl, snapCtx.skipUid, 'touch', snapCtx);

      if (tp.moved) {
        // User slid finger to aim with -52px offset -> park crosshair for zero-drift "ปักจุด" confirmation!
        touchAimPoint = { ...snapped, rawLl: aimLl };
        hoverPoint = null;
        if (typeof syncMapDrawDockOnly === 'function') syncMapDrawDockOnly();
        else if (typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
        renderMapDraftPreviewOnly(projData, activeLayer(projData), proj);
        renderMapReticleOnly();
      } else {
        // Quick stationary tap in Finger Draw mode -> place point directly
        touchAimPoint = null;
        hoverPoint = null;
        renderMapReticleOnly();
        handleMapTap(tp.sx, aimSy, tp.target, 'touch');
      }
      return;
    }

    if (mapTouchPointers.size === 0 && tp.moved) {
      syncMapViewToProject(false);
      updateZoomHudReadout();
      const projData = currentProject();
      const proj = getEditorProjection(projData);
      const actLyr = activeLayer(projData);
      renderMapTransformOnly();
      renderMapHandlesOnly(projData, actLyr, proj);
      renderMapDraftPreviewOnly(projData, actLyr, proj);
      renderMapReticleOnly();
      scheduleMapSettleRender(40);
      return;
    }

    // Stationary 1-finger tap:
    if (!tp.moved && !tp.pinched && e.type === 'pointerup') {
      // In Pencil-First mode, block accidental finger taps during Create/Edit so fingers only pan/zoom safely
      // (still allow 1-finger tap when Measure tool is explicitly active!)
      if (!measureActive && stylusInputMode === 'pencil' && (mapMode === 'create' || mapMode === 'edit')) {
        return;
      }
      handleMapTap(tp.sx, tp.sy, tp.target, 'touch');
    }
    return;
  }

  // ---- APPLE PENCIL ('pen') & PC MOUSE ('mouse') POINTERUP ----
  if (!activeMapPointer || activeMapPointer.id !== e.pointerId) return;
  const ap = activeMapPointer;
  activeMapPointer = null;

  if (ap.isMiddlePan) {
    mapSvg.style.cursor = ap.prevCursor || '';
    if (typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
    if (ap.moved) {
      syncMapViewToProject(false);
      updateZoomHudReadout();
      const projData = currentProject();
      const proj = getEditorProjection(projData);
      const actLyr = activeLayer(projData);
      renderMapTransformOnly();
      renderMapHandlesOnly(projData, actLyr, proj);
      renderMapDraftPreviewOnly(projData, actLyr, proj);
      renderMapReticleOnly();
      scheduleMapSettleRender(40);
    }
    return;
  }

  if (freehandActive) {
    const pts = freehandPoints;
    freehandActive = false;
    freehandPoints = [];
    cancelPendingHoverReticle();
    commitFreehandStroke(pts);
    return;
  }

  if (mapDrag && mapDrag.pointerId === e.pointerId) {
    finalizeMapDragCommit();
    return;
  }

  if (isMapDrawingSketchMode() && drawTouchAiming) {
    cancelPendingHoverReticle();
    drawTouchAiming = false;
    const lockedHover = hoverPoint;
    const [endSx, endSy] = svgPoint(mapSvg, e.clientX, e.clientY);
    const aimX = Number.isFinite(endSx) ? endSx : ap.sx;
    const aimY = Number.isFinite(endSy) ? endSy : ap.sy;
    // Preserve aligned snap on Apple Pencil lift-off if lift jitter is small (< 14 SVG px)
    let lockedSnap = null;
    if (ap.pointerType === 'pen' && lockedHover && lockedHover.snapped && Math.hypot(aimX - ap.sx, aimY - ap.sy) < 14) {
      lockedSnap = lockedHover;
    }
    if (ap.pointerType !== 'mouse') {
      hoverPoint = null;
      renderMapReticleOnly();
    }
    handleMapTap(aimX, aimY, ap.target, ap.pointerType, lockedSnap ? { lockedSnap } : null);
    return;
  }

  if (ap.moved) {
    syncMapViewToProject(false);
    updateZoomHudReadout();
    const projData = currentProject();
    const proj = getEditorProjection(projData);
    const actLyr = activeLayer(projData);
    renderMapTransformOnly();
    renderMapHandlesOnly(projData, actLyr, proj);
    renderMapDraftPreviewOnly(projData, actLyr, proj);
    renderMapReticleOnly();
    scheduleMapSettleRender(40);
    return;
  }

  if (!ap.moved && e.type === 'pointerup') {
    handleMapTap(ap.sx, ap.sy, ap.target, ap.pointerType);
  }
}

mapSvg.addEventListener('pointerup', handleMapPointerEnd);
mapSvg.addEventListener('pointercancel', handleMapPointerEnd);
mapSvg.addEventListener('lostpointercapture', handleMapPointerEnd);

// Global window-level pointer end cleanup so fingers or Apple Pencil lifted outside #map-svg
// (e.g. over toolbars, docks, or sidebars) NEVER leave ghost touches or stuck activePenPointerId!
function handleGlobalMapPointerEnd(e) {
  if (e.target === mapSvg || (mapSvg && mapSvg.contains && mapSvg.contains(e.target))) return;
  const ptrType = e.pointerType || 'mouse';
  const trackedPen = ptrType === 'pen' && activePenPointerId === e.pointerId;
  const trackedTouch = ptrType === 'touch' && mapTouchPointers.has(e.pointerId);
  const trackedActive = activeMapPointer && activeMapPointer.id === e.pointerId;
  if (trackedPen || trackedTouch || trackedActive) {
    handleMapPointerEnd(e);
  }
}
window.addEventListener('pointerup', handleGlobalMapPointerEnd, true);
window.addEventListener('pointercancel', handleGlobalMapPointerEnd, true);

// Safari iPadOS ground-truth touch reconciler: when hardware reports 0 fingers on glass,
// sweep any orphaned ghost entries out of mapTouchPointers so pan/pinch can NEVER freeze.
let _safariTouchReconcileToken = 0;
window.addEventListener('touchstart', () => {
  _safariTouchReconcileToken++;
}, { passive: true });
function reconcileSafariTouchEnd(e) {
  if (!e || !e.touches || e.touches.length > 0) return;
  if (mapTouchPointers.size === 0) return;
  const token = ++_safariTouchReconcileToken;
  setTimeout(() => {
    if (token !== _safariTouchReconcileToken) return;
    if (mapTouchPointers.size === 0) return;
    mapTouchPointers.clear();
    if (activeMapPointer && activeMapPointer.pointerType === 'touch') {
      resetMapGestureState({ rollbackDrag: true });
    } else {
      drawTouchAiming = false;
      hoverPoint = null;
      renderMapDraftPreviewOnly();
      renderMapReticleOnly();
    }
  }, 40);
}
window.addEventListener('touchend', reconcileSafariTouchEnd, { passive: true });
window.addEventListener('touchcancel', reconcileSafariTouchEnd, { passive: true });
mapSvg.addEventListener('pointerleave', (e) => {
  if (!activeMapPointer && (e.pointerType === 'mouse' || e.pointerType === 'pen')) {
    cancelPendingHoverReticle();
    hoverPoint = null;
    renderMapDraftPreviewOnly();
    renderMapReticleOnly();
  }
});

// Prevent iPadOS Safari native callout / double-tap zoom / Scribble interception on map stage
mapSvg.addEventListener('touchstart', (e) => {
  if (e.cancelable) e.preventDefault();
}, { passive: false });
mapSvg.addEventListener('touchmove', (e) => {
  if (e.cancelable) e.preventDefault();
}, { passive: false });

// PC Mouse Right-Click to cleanly finish Line / Continue Line / Polygon / Reshape (no stray vertex or browser menu)
mapSvg.addEventListener('contextmenu', (e) => {
  if (!isMapDrawingSketchMode() || draftPoints.length === 0) return;
  if (mapMode === 'edit' && editTool === 'reshape') {
    e.preventDefault();
    if (draftPoints.length >= 2) applyReshapeSketch();
    return;
  }
  const actLyr = activeLayer(currentProject());
  const actKind = layerGeomType(actLyr);
  if (actKind === 'line' && drawShape === 'extend' && draftPoints.length >= 1) {
    e.preventDefault();
    finishDraftPolygon();
  } else if ((actKind === 'line' || drawShape === 'line') && draftPoints.length >= 2) {
    e.preventDefault();
    finishDraftPolygon();
  } else if (drawShape === 'poly' && draftPoints.length >= 3) {
    e.preventDefault();
    finishDraftPolygon();
  }
});

// PC Mouse Double-Click to cleanly finish Line / Continue Line / Polygon / Reshape (deduplicating 2nd click vertex)
mapSvg.addEventListener('dblclick', (e) => {
  if (lastMapPointerType !== 'mouse') return;
  if (!isMapDrawingSketchMode() || draftPoints.length === 0) return;
  e.preventDefault();
  const projData = currentProject();
  const proj = getEditorProjection(projData);
  if (draftPoints.length >= 2) {
    const a = draftPoints[draftPoints.length - 2];
    const b = draftPoints[draftPoints.length - 1];
    const dSvg = Math.hypot(proj.px(a[0]) - proj.px(b[0]), proj.py(a[1]) - proj.py(b[1])) * mapView.k;
    if (dSvg < 10) draftPoints.pop();
  }
  if (mapMode === 'edit' && editTool === 'reshape') {
    if (draftPoints.length >= 2) applyReshapeSketch();
    return;
  }
  const actLyr = activeLayer(projData);
  const actKind = layerGeomType(actLyr);
  if (actKind === 'line' && drawShape === 'extend' && draftPoints.length >= 1) {
    finishDraftPolygon();
  } else if ((actKind === 'line' || drawShape === 'line') && draftPoints.length >= 2) {
    finishDraftPolygon();
  } else if (drawShape === 'poly' && draftPoints.length >= 3) {
    finishDraftPolygon();
  }
});

// Reset pointer state cleanly if app loses focus or switches background tab mid-drag
window.addEventListener('blur', () => {
  if (activeMapPointer || mapTouchPointers.size > 0 || mapDrag || drawTouchAiming || freehandActive) {
    resetMapGestureState({ rollbackDrag: true });
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (activeMapPointer || mapTouchPointers.size > 0 || mapDrag || drawTouchAiming || freehandActive)) {
    resetMapGestureState({ rollbackDrag: true });
  }
});

mapSvg.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [sx, sy] = svgPoint(mapSvg, e.clientX, e.clientY);
  // Smooth exponential wheel zoom (supports both discrete PC mouse wheel & smooth trackpad)
  const rawDelta = e.deltaMode === 1 ? e.deltaY * 28 : (e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY);
  const clamped = Math.max(-180, Math.min(180, rawDelta));
  const factor = Math.exp(-clamped * 0.0018);
  zoomMapAround(sx, sy, factor, true);
}, { passive: false });

function buildDefaultPropsForLayer(projData, layer, baseProps) {
  const uid = 'feat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const props = { ...(baseProps || {}), uid, deleted: false, updated: new Date().toISOString() };
  if (layer.fieldSchema && typeof layer.fieldSchema === 'object') {
    Object.keys(layer.fieldSchema).forEach((k) => {
      if (!(k in props)) props[k] = '';
    });
  }
  if (layer.symbology.mode === 'categorized' && layer.symbology.categorized.field) {
    const field = layer.symbology.categorized.field;
    const cats = layer.symbology.categorized.categories || [];
    const val = projData.activeCategoryValue || (cats[0] && cats[0].value) || '';
    props[field] = val;
  }
  return props;
}

function handleMapTap(sx, sy, target, pointerType, opts) {
  const o = opts || {};
  const ptrType = pointerType || lastMapPointerType || 'mouse';
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const proj = getEditorProjection(projData);
  const ll = mapScreenToLonLat(projData, sx, sy);
  const syncDraftUi = () => {
    if (typeof syncMapDrawDockOnly === 'function') syncMapDrawDockOnly();
    else if (typeof syncMapToolbarUI === 'function') syncMapToolbarUI();
  };

  // Measure Mode tap: add snapped measurement vertex without selecting/editing layers
  if (measureActive) {
    const snapped = snapCoordinate(proj, ll, null, ptrType);
    measurePoints.push(snapped.coord);
    if (typeof updateMeasureBarUI === 'function') updateMeasureBarUI();
    renderMapHandlesOnly(projData, actLyr, proj);
    return;
  }

  // Insert midpoint vertex (Edit -> Vertex only)
  const midAttr = target && target.getAttribute && target.getAttribute('data-mid');
  if (midAttr && mapMode === 'edit' && editTool === 'vertex' && selectedFeatureRef) {
    const selLyr = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
    const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
    if (selFeat && selFeat.geometry) {
      const [pi, ri, idx] = midAttr.split(',').map(Number);
      const gKind = window.TGISGeo.geomKindOf(selFeat.geometry);
      let arr = null;
      if (gKind === 'line') {
        const lines = selFeat.geometry.type === 'LineString' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
        arr = lines[pi];
      } else if (gKind === 'polygon') {
        const polys = selFeat.geometry.type === 'Polygon' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
        arr = polys[pi] && polys[pi][ri];
      }
      if (arr && arr[idx] && arr[idx + 1]) {
        pushUndo({ kind: 'layer-edit', layer: selLyr });
        const midPt = [
          +((arr[idx][0] + arr[idx + 1][0]) / 2).toFixed(7),
          +((arr[idx][1] + arr[idx + 1][1]) / 2).toFixed(7)
        ];
        arr.splice(idx + 1, 0, midPt);
        selFeat.properties.updated = new Date().toISOString();
        saveStore();
        renderMapPage({ deferSidebar: true });
        markLayoutDirty();
        return;
      }
    }
  }

  // Edit -> Reshape sketch point placement
  if (mapMode === 'edit' && editTool === 'reshape') {
    if (!selectedFeatureRef) {
      // Allow tapping a feature first to select it for reshaping
      if (actLyr && actLyr.visible !== false) {
        const found = findTopFeatureInLayerAt(actLyr, ll[0], ll[1], proj, ptrType);
        if (found) {
          setSingleSelection(actLyr.id, found.properties.uid);
          syncMapToolbarUI();
          renderMapPage();
          showStatus('Selected feature — sketch a line crossing its boundary, then click "Apply Reshape".', false);
          return;
        }
      }
      showStatus('Select a Polygon or Line feature first before reshaping.', true);
      return;
    }
    const snapCtx = getActiveSketchSnapContext(projData);
    const snapped = o.lockedSnap || snapCoordinate(proj, ll, snapCtx.skipUid, ptrType, snapCtx);
    draftPoints.push([+snapped.coord[0].toFixed(7), +snapped.coord[1].toFixed(7)]);
    touchAimPoint = null;
    syncDraftUi();
    renderMapHandlesOnly(projData, actLyr, proj);
    renderMapDraftPreviewOnly(projData, actLyr, proj);
    renderMapReticleOnly();
    return;
  }

  // Create Mode (Point / Line / Polygon / Rect / Copy Feature)
  if (mapMode === 'create') {
    if (!actLyr) {
      showStatus('Select or create an active layer before creating features.', true);
      return;
    }
    const actKind = layerGeomType(actLyr);

    if (drawShape === 'copy') {
      let sourceLyr = null;
      let hitFeat = null;
      for (const lyr of projData.layers) {
        if (lyr.visible === false) continue;
        if (lyr.id === actLyr.id && projData.layers.length > 1) continue;
        const found = findTopFeatureInLayerAt(lyr, ll[0], ll[1], proj, ptrType);
        if (found) {
          sourceLyr = lyr;
          hitFeat = found;
          break;
        }
      }
      if (!hitFeat) {
        showStatus('Tap on a visible feature to copy it into the active layer.', true);
        return;
      }
      const srcKind = window.TGISGeo.geomKindOf(hitFeat.geometry);
      if (srcKind !== actKind) {
        showStatus(`Cannot copy ${srcKind} into ${actKind} layer "${actLyr.name}".`, true);
        return;
      }
      pushUndo({ kind: 'layer-edit', layer: actLyr });
      const geomCopy = JSON.parse(JSON.stringify(normalizeGeometry(hitFeat.geometry, store.utmZone || 47)));
      const props = buildDefaultPropsForLayer(projData, actLyr, hitFeat.properties || {});
      actLyr.features.push({ type: 'Feature', properties: props, geometry: geomCopy });
      setSingleSelection(actLyr.id, props.uid);
      saveStore();
      renderMapPage();
      markLayoutDirty();
      showStatus(`Copied feature from "${sourceLyr.name}" to "${actLyr.name}"`, false);
      return;
    }

    const snapCtx = getActiveSketchSnapContext(projData);
    const snapped = o.lockedSnap || snapCoordinate(proj, ll, snapCtx.skipUid, ptrType, snapCtx);
    const pt = [+snapped.coord[0].toFixed(7), +snapped.coord[1].toFixed(7)];

    // Point creation (1 tap!)
    if (actKind === 'point' || drawShape === 'point') {
      pushUndo({ kind: 'layer-edit', layer: actLyr });
      const props = buildDefaultPropsForLayer(projData, actLyr, {});
      actLyr.features.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'MultiPoint', coordinates: [pt] }
      });
      setSingleSelection(actLyr.id, props.uid);
      touchAimPoint = null;
      saveStore();
      syncMapToolbarUI();
      renderMapPage({ deferSidebar: true });
      markLayoutDirty();
      showStatus(`Added point (${pt[1].toFixed(5)}, ${pt[0].toFixed(5)}) to "${actLyr.name}"`, false);
      return;
    }

    // Continue / Extend Existing Line (from Start or End)
    if (actKind === 'line' && drawShape === 'extend') {
      const endEl = target && target.closest ? target.closest('[data-extend-end]') : null;
      if (endEl) {
        const [pIdxStr, endKind] = String(endEl.getAttribute('data-extend-end') || '0,end').split(',');
        setLineExtendEnd(endKind === 'start' ? 'start' : 'end', parseInt(pIdxStr, 10) || 0);
        return;
      }

      let extCtx = getResolvedLineExtendContext(projData);
      if (!extCtx) {
        const found = findTopFeatureInLayerAt(actLyr, ll[0], ll[1], proj, ptrType);
        if (!found || window.TGISGeo.geomKindOf(found.geometry) !== 'line') {
          showStatus('Tap an existing line in the active layer to continue drawing from Start or End.', true);
          return;
        }
        setSingleSelection(actLyr.id, found.properties.uid);
        // Pick whichever endpoint (Start or End, across all parts) is closest to the user's tap
        const lines = found.geometry.type === 'LineString' ? [found.geometry.coordinates] : found.geometry.coordinates;
        let bestPart = 0;
        let bestEnd = 'end';
        let bestDist = Infinity;
        lines.forEach((ln, li) => {
          if (!ln || !ln.length) return;
          const ds = Math.hypot(proj.px(ll[0]) - proj.px(ln[0][0]), proj.py(ll[1]) - proj.py(ln[0][1]));
          const de = Math.hypot(proj.px(ll[0]) - proj.px(ln[ln.length - 1][0]), proj.py(ll[1]) - proj.py(ln[ln.length - 1][1]));
          if (ds < bestDist) { bestDist = ds; bestPart = li; bestEnd = 'start'; }
          if (de < bestDist) { bestDist = de; bestPart = li; bestEnd = 'end'; }
        });
        lineExtendTarget = { layerId: actLyr.id, uid: found.properties.uid, partIdx: bestPart, end: bestEnd };
        draftPoints = [];
        touchAimPoint = null;
        syncMapToolbarUI();
        renderMapPage();
        showStatus(`Selected line — extending from ${bestEnd === 'start' ? 'START (S)' : 'END (E)'}. Tap S/E handle or toggle to switch side.`, false);
        return;
      }

      // Skip zero-length duplicate point if user tapped right on the active anchor endpoint before placing first point
      if (draftPoints.length === 0 && extCtx.anchorPt) {
        const dAnchor = Math.hypot(proj.px(pt[0]) - proj.px(extCtx.anchorPt[0]), proj.py(pt[1]) - proj.py(extCtx.anchorPt[1])) * mapView.k;
        if (dAnchor < 4) {
          return;
        }
      }

      const nowTap = performance.now();
      if (draftPoints.length >= 1) {
        const lastPt = draftPoints[draftPoints.length - 1];
        const dLast = Math.hypot(proj.px(ll[0]) - proj.px(lastPt[0]), proj.py(ll[1]) - proj.py(lastPt[1])) * mapView.k;
        // PC Mouse keeps exact original dLast < 16 finish; Apple Pencil/Touch requires rapid double-tap so tight curves never cut off!
        const shouldAutoFinish = ptrType === 'mouse'
          ? (dLast < 16)
          : (dLast < 10 && (nowTap - lastDraftTapAt) < 350);
        if (shouldAutoFinish) {
          finishDraftPolygon();
          return;
        }
      }
      lastDraftTapAt = nowTap;
      draftPoints.push(pt);
      touchAimPoint = null;
      syncDraftUi();
      renderMapHandlesOnly(projData, actLyr, proj);
      renderMapDraftPreviewOnly(projData, actLyr, proj);
      renderMapReticleOnly();
      return;
    }

    // Line creation
    if (actKind === 'line' || drawShape === 'line') {
      const nowTap = performance.now();
      if (draftPoints.length >= 2) {
        const lastPt = draftPoints[draftPoints.length - 1];
        const dLast = Math.hypot(proj.px(ll[0]) - proj.px(lastPt[0]), proj.py(ll[1]) - proj.py(lastPt[1])) * mapView.k;
        // PC Mouse keeps exact original dLast < 16 finish; Apple Pencil/Touch requires rapid double-tap so tight curves never cut off!
        const shouldAutoFinish = ptrType === 'mouse'
          ? (dLast < 16)
          : (dLast < 10 && (nowTap - lastDraftTapAt) < 350);
        if (shouldAutoFinish) {
          finishDraftPolygon();
          return;
        }
      }
      lastDraftTapAt = nowTap;
      draftPoints.push(pt);
      touchAimPoint = null;
      syncDraftUi();
      renderMapHandlesOnly(projData, actLyr, proj);
      renderMapDraftPreviewOnly(projData, actLyr, proj);
      renderMapReticleOnly();
      return;
    }

    // Circle creation (Center -> Edge or Exact Radius input)
    if (drawShape === 'circle') {
      if (draftPoints.length === 0) {
        draftPoints.push(pt);
        touchAimPoint = null;
        syncMapToolbarUI();
        renderMapHandlesOnly(projData, actLyr, proj);
        renderMapDraftPreviewOnly(projData, actLyr, proj);
        renderMapReticleOnly();
        showStatus('Center placed — tap edge to set radius, or enter exact radius in the toolbar.', false);
        return;
      }
      const center = draftPoints[0];
      const radiusM = window.TGISGeo.haversineKm(center[0], center[1], pt[0], pt[1]) * 1000;
      commitCircleWithExactRadius(radiusM);
      return;
    }

    // Polygon / Rectangle creation
    if (drawShape === 'poly' && draftPoints.length >= 3) {
      const dFirst = Math.hypot(
        proj.px(ll[0]) - proj.px(draftPoints[0][0]),
        proj.py(ll[1]) - proj.py(draftPoints[0][1])
      ) * mapView.k;
      if (dFirst < 18) {
        finishDraftPolygon();
        return;
      }
    }

    draftPoints.push(pt);
    touchAimPoint = null;
    _draftAreaLastAt = 0;
    const reqPts = drawShape === 'rect2' ? 2 : (drawShape === 'rect3' ? 3 : 0);
    if (reqPts > 0 && draftPoints.length === reqPts) {
      const ring = buildDraftRing(draftPoints, null, proj);
      draftPoints = [];
      hoverPoint = null;
      if (ring && ringAreaSqKm(ring) > 1e-9) {
        pushUndo({ kind: 'layer-edit', layer: actLyr });
        const props = buildDefaultPropsForLayer(projData, actLyr, {});
        actLyr.features.push({
          type: 'Feature',
          properties: props,
          geometry: { type: 'MultiPolygon', coordinates: [[ring]] }
        });
        setSingleSelection(actLyr.id, props.uid);
        saveStore();
        resetMapGestureState({ clearTouchAim: true });
        syncMapToolbarUI();
        renderMapPage({ deferSidebar: true });
        markLayoutDirty();
        showStatus(`Added new feature to "${actLyr.name}"`, false);
      } else {
        showStatus('Polygon area is too small. Please draw again.', true);
        renderMapPage();
      }
      return;
    }

    syncDraftUi();
    renderMapHandlesOnly(projData, actLyr, proj);
    renderMapDraftPreviewOnly(projData, actLyr, proj);
    renderMapReticleOnly();
    return;
  }

  // Select Feature (Select mode or Edit->Vertex/Move tap to switch selection)
  const searchOrder = actLyr
    ? [actLyr, ...projData.layers.filter((l) => l.id !== actLyr.id)]
    : projData.layers;

  let hitLyr = null;
  let hitFeat = null;
  for (const lyr of searchOrder) {
    if (lyr.visible === false) continue;
    const found = findTopFeatureInLayerAt(lyr, ll[0], ll[1], proj, ptrType);
    if (found) {
      hitLyr = lyr;
      hitFeat = found;
      break;
    }
  }

  if (hitFeat && hitLyr) {
    if (mapMode === 'select' && multiSelectEnabled) {
      toggleMultiSelection(hitLyr.id, hitFeat.properties.uid);
    } else {
      setSingleSelection(hitLyr.id, hitFeat.properties.uid);
    }
    projData.activeLayerId = hitLyr.id;
    saveStore();
    syncMapToolbarUI();
    renderMapPage();
    return;
  }

  if (!(mapMode === 'select' && multiSelectEnabled)) {
    clearAllMapSelection();
  }
  syncMapToolbarUI();
  renderMapPage();
}

function commitTouchAimPoint() {
  if (!isMapDrawingSketchMode()) return false;
  const projData = currentProject();
  const proj = getEditorProjection(projData);
  let targetSx = 450;
  let targetSy = 360;
  if (touchAimPoint && touchAimPoint.coord) {
    targetSx = mapView.tx + proj.px(touchAimPoint.coord[0]) * mapView.k;
    targetSy = mapView.ty + proj.py(touchAimPoint.coord[1]) * mapView.k;
  } else if (hoverPoint && hoverPoint.coord) {
    targetSx = mapView.tx + proj.px(hoverPoint.coord[0]) * mapView.k;
    targetSy = mapView.ty + proj.py(hoverPoint.coord[1]) * mapView.k;
  }
  touchAimPoint = null;
  handleMapTap(targetSx, targetSy, null, stylusInputMode === 'touch' ? 'touch' : 'pen');
  return true;
}

function commitCircleWithExactRadius(radiusMeters) {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  if (!actLyr || layerGeomType(actLyr) !== 'polygon') return false;
  if (!draftPoints.length) {
    showStatus('Tap on the map to place the circle center first.', true);
    return false;
  }
  const rMeters = Number(radiusMeters);
  if (!isFinite(rMeters) || rMeters <= 0.05) {
    showStatus('Circle radius must be greater than 0.', true);
    return false;
  }
  const center = draftPoints[0];
  const ring = buildGeodesicCircleRing(center, rMeters, 72);
  if (!ring || ringAreaSqKm(ring) <= 1e-9) {
    showStatus('Circle radius is too small. Please try again.', true);
    return false;
  }
  pushUndo({ kind: 'layer-edit', layer: actLyr });
  const props = buildDefaultPropsForLayer(projData, actLyr, {});
  actLyr.features.push({
    type: 'Feature',
    properties: props,
    geometry: { type: 'MultiPolygon', coordinates: [[ring]] }
  });
  setSingleSelection(actLyr.id, props.uid);
  draftPoints = [];
  hoverPoint = null;
  touchAimPoint = null;
  saveStore();
  syncMapToolbarUI();
  renderMapPage({ deferSidebar: true });
  markLayoutDirty();
  showStatus(`Added circle (R = ${formatDraftDistanceLabel(rMeters)}) to "${actLyr.name}"`, false);
  return true;
}

function undoLastDraftPoint() {
  if (!draftPoints.length) return false;
  draftPoints.pop();
  _draftAreaLastAt = 0;
  _draftAreaCacheText = '';
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const proj = getEditorProjection(projData);
  if (typeof syncMapDrawDockOnly === 'function') syncMapDrawDockOnly();
  else syncMapToolbarUI();
  renderMapHandlesOnly(projData, actLyr, proj);
  renderMapDraftPreviewOnly(projData, actLyr, proj);
  renderMapReticleOnly();
  showStatus(
    draftPoints.length
      ? `Removed last point (${draftPoints.length} point${draftPoints.length > 1 ? 's' : ''} left)`
      : 'Removed last point — draft empty',
    false
  );
  return true;
}

function finishDraftPolygon() {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  if (!actLyr) return;
  const actKind = layerGeomType(actLyr);
  touchAimPoint = null;

  if (actKind === 'line' && drawShape === 'extend') {
    const extCtx = getResolvedLineExtendContext(projData);
    if (!extCtx) {
      showStatus('Select a line in the active layer to extend first.', true);
      return;
    }
    if (draftPoints.length < 1) {
      showStatus('Place at least 1 new point to extend the line.', true);
      return;
    }
    if (extCtx.layer._repoPreset) extCtx.layer._repoPresetDirty = true;
    pushUndo({
      kind: 'feature-edit',
      layerId: extCtx.layer.id,
      uid: extCtx.feat.properties.uid,
      featureJson: JSON.stringify(extCtx.feat)
    });
    const addedPts = draftPoints.map((p) => [+p[0].toFixed(7), +p[1].toFixed(7)]);
    if (extCtx.end === 'start') {
      extCtx.line.unshift(...addedPts.reverse());
    } else {
      extCtx.line.push(...addedPts);
    }
    extCtx.feat.properties.updated = new Date().toISOString();
    invalidateLayerSpatialIndex(extCtx.layer);
    draftPoints = [];
    hoverPoint = null;
    resetMapGestureState({ clearTouchAim: true });
    syncMapToolbarUI();
    saveStore();
    renderMapPage({ deferSidebar: true });
    markLayoutDirty();
    showStatus(
      `Extended line from ${extCtx.end === 'start' ? 'START' : 'END'} (+${addedPts.length} pt, total ${featureLengthKm(extCtx.feat).toFixed(2)} km)`,
      false
    );
    return;
  }

  if (actKind === 'line' || drawShape === 'line') {
    if (draftPoints.length < 2) {
      showStatus('Place at least 2 points to create a line.', true);
      return;
    }
    pushUndo({ kind: 'layer-edit', layer: actLyr });
    const props = buildDefaultPropsForLayer(projData, actLyr, {});
    const feat = {
      type: 'Feature',
      properties: props,
      geometry: { type: 'MultiLineString', coordinates: [draftPoints.map((p) => [...p])] }
    };
    actLyr.features.push(feat);
    setSingleSelection(actLyr.id, props.uid);
    draftPoints = [];
    hoverPoint = null;
    resetMapGestureState({ clearTouchAim: true });
    syncMapToolbarUI();
    saveStore();
    renderMapPage({ deferSidebar: true });
    markLayoutDirty();
    showStatus(`Saved line (${featureLengthKm(feat).toFixed(2)} km) to "${actLyr.name}"`, false);
    return;
  }

  if (drawShape === 'circle') {
    const rInput = document.getElementById('circle-radius-input');
    const uSelect = document.getElementById('circle-radius-unit');
    const rawR = rInput ? parseFloat(rInput.value) : NaN;
    if (isFinite(rawR) && rawR > 0) {
      const mul = (uSelect && uSelect.value === 'km') ? 1000 : 1;
      commitCircleWithExactRadius(rawR * mul);
    } else {
      showStatus('Tap on the map to set the circle edge or enter a radius.', true);
    }
    return;
  }

  if (draftPoints.length < 3) {
    showStatus('Place at least 3 vertices to close a polygon.', true);
    return;
  }
  const closed = [...draftPoints, [...draftPoints[0]]];
  if (ringAreaSqKm(closed) <= 1e-9) {
    showStatus('Polygon area is too small. Please draw again.', true);
    return;
  }
  pushUndo({ kind: 'layer-edit', layer: actLyr });
  const props = buildDefaultPropsForLayer(projData, actLyr, {});
  actLyr.features.push({
    type: 'Feature',
    properties: props,
    geometry: { type: 'MultiPolygon', coordinates: [[closed]] }
  });
  setSingleSelection(actLyr.id, props.uid);
  draftPoints = [];
  hoverPoint = null;
  mapMode = 'select';
  resetMapGestureState({ clearTouchAim: true });
  syncMapToolbarUI();
  saveStore();
  renderMapPage({ deferSidebar: true });
  markLayoutDirty();
  showStatus(`Saved feature to "${actLyr.name}"`, false);
}

function applyReshapeSketch() {
  const projData = currentProject();
  if (!selectedFeatureRef) {
    showStatus('Select a Polygon or Line feature first.', true);
    return false;
  }
  if (draftPoints.length < 2) {
    showStatus('Sketch a line with at least 2 points crossing the feature boundary.', true);
    return false;
  }
  const selLyr = projData.layers.find((l) => l.id === selectedFeatureRef.layerId);
  const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
  if (!selFeat || !selFeat.geometry) return false;

  const gKind = window.TGISGeo.geomKindOf(selFeat.geometry);
  let nextGeom = null;
  if (gKind === 'polygon') {
    nextGeom = window.TGISGeo.reshapePolygonByLine(selFeat.geometry, draftPoints);
  } else if (gKind === 'line') {
    nextGeom = window.TGISGeo.reshapeLineByLine(selFeat.geometry, draftPoints);
  } else {
    showStatus('Reshape applies to Polygon or Line features only.', true);
    return false;
  }
  if (!nextGeom) {
    showStatus('Reshape line must cross the feature boundary at least twice.', true);
    return false;
  }
  pushUndo({ kind: 'layer-edit', layer: selLyr });
  selFeat.geometry = nextGeom;
  selFeat.properties.updated = new Date().toISOString();
  invalidateLayerSpatialIndex(selLyr);
  draftPoints = [];
  hoverPoint = null;
  touchAimPoint = null;
  resetMapGestureState({ clearTouchAim: true });
  saveStore();
  syncMapToolbarUI();
  renderMapPage({ deferSidebar: true });
  markLayoutDirty();
  showStatus(`Reshaped feature in "${selLyr.name}"`, false);
  return true;
}

async function mergeSelectedFeaturesInActiveLayer() {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  if (!actLyr) return;
  const activeSelUids = selectedFeatureRefs
    .filter((r) => r.layerId === actLyr.id)
    .map((r) => r.uid);
  const targetFeats = liveFeatures(actLyr).filter((f) => f.properties && activeSelUids.includes(f.properties.uid));
  if (targetFeats.length < 2) {
    showStatus('Select at least 2 features in the active layer (use Multi-Select) to merge.', true);
    return;
  }
  const gKind = layerGeomType(actLyr);
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('merge-features') : 0;
  try {
    pushUndo({ kind: 'layer-edit', layer: actLyr });
    const keep = targetFeats[0];

    if (gKind === 'polygon' && window.TGISGeoprocessing && typeof window.TGISGeoprocessing.polyUnion === 'function') {
      const mpList = targetFeats
        .map((f) => {
          const norm = normalizeGeometry(f.geometry, store.utmZone || 47);
          return norm && norm.type === 'MultiPolygon' ? norm.coordinates : [];
        })
        .filter((m) => m.length > 0);
      const unioned = await window.TGISGeoprocessing.polyUnion(mpList);
      if (unioned && unioned.length) {
        keep.geometry = { type: 'MultiPolygon', coordinates: unioned };
      }
    } else {
      const mergedCoords = [];
      targetFeats.forEach((f) => {
        const norm = normalizeGeometry(f.geometry, store.utmZone || 47);
        if (norm && Array.isArray(norm.coordinates)) {
          norm.coordinates.forEach((part) => mergedCoords.push(JSON.parse(JSON.stringify(part))));
        }
      });
      const geomTypeName = gKind === 'point' ? 'MultiPoint' : (gKind === 'line' ? 'MultiLineString' : 'MultiPolygon');
      keep.geometry = { type: geomTypeName, coordinates: mergedCoords };
    }

    keep.properties.updated = new Date().toISOString();
    for (let i = 1; i < targetFeats.length; i++) {
      targetFeats[i].properties.deleted = true;
      targetFeats[i].properties.updated = new Date().toISOString();
    }
    setSingleSelection(actLyr.id, keep.properties.uid);
    saveStore();
    syncMapToolbarUI();
    renderMapPage({ deferSidebar: true });
    markLayoutDirty();
    showStatus(`Merged & fused ${targetFeats.length} features in "${actLyr.name}"`, false);
  } finally {
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}

// Report SVG Pointer Handlers
