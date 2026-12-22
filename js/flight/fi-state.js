/* ============================================================================
 * TGIS Flight Index Module 1/5 — State, Multi-Project IDB Auto-Save, Undo & Serialization (js/flight/fi-state.js)
 * ============================================================================ */
'use strict';


const FI = window.TGISFlightIndex;
const REPORT_FONT = '"TH Sarabun New", "THSarabunNew", "Sarabun", sans-serif';
const FONT_PRESETS = {
  sarabun: '"TH Sarabun New", "THSarabunNew", "Sarabun", sans-serif',
  anuphan: '"Anuphan", "Sarabun", sans-serif',
  ibm_thai: '"IBM Plex Sans Thai", "Sarabun", sans-serif',
  jakarta: '"Plus Jakarta Sans", "Anuphan", sans-serif',
  inter: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  arial: 'Arial, Helvetica, sans-serif',
  tahoma: 'Tahoma, Geneva, sans-serif',
  segoe: '"Segoe UI", Tahoma, sans-serif'
};
const IDB_NAME = 'tgis_flight_index_db_v1';
const IDB_STORE = 'projects';
const META_KEY = 'tgis_fi_meta_v1';
const TPL_KEY = 'tgis_fi_templates_v1';
const MM_TO_PX = 1120 / 297;
const MAX_UNDO = 40;
const customImgCache = new Map();
const REF_POLY_COLORS = ['#7c3aed', '#0d9488', '#d97706', '#e11d48', '#2563eb', '#059669', '#9333ea', '#0284c7'];

function getEffectiveBasemapStyle() {
  if (state.showBasemap === false || !state.basemapStyle || state.basemapStyle === 'none') return 'none';
  return state.basemapStyle;
}

function syncBasemapToggleButtons() {
  const isOn = getEffectiveBasemapStyle() !== 'none';
  const ids = ['btn-toggle-basemap-map', 'btn-toggle-basemap-lay', 'btn-toggle-basemap-lay-hud'];
  for (const id of ids) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.classList.toggle('active-toggle', isOn);
    btn.setAttribute('aria-pressed', String(isOn));
    const lbl = btn.querySelector('[data-basemap-lbl]');
    if (lbl) lbl.textContent = isOn ? 'Basemap: ON' : 'Basemap: OFF';
  }
  const sel = document.getElementById('sel-basemap');
  if (sel) sel.style.opacity = isOn ? '1' : '0.58';
  const rng = document.getElementById('rng-basemap-opacity');
  if (rng) rng.style.opacity = isOn ? '1' : '0.58';
}

function computeRingAreaAndCentroid(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return { area: 0, cx: 0, cy: 0 };
  let a2 = 0, cx = 0, cy = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % n];
    const x0 = Number(p0[0]), y0 = Number(p0[1]);
    const x1 = Number(p1[0]), y1 = Number(p1[1]);
    if (!isFinite(x0) || !isFinite(y0)) continue;
    if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
    if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
    if (!isFinite(x1) || !isFinite(y1)) continue;
    const cross = x0 * y1 - x1 * y0;
    a2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  const area = Math.abs(a2) * 0.5;
  if (Math.abs(a2) > 1e-12) {
    return { area, cx: cx / (3 * a2), cy: cy / (3 * a2), bbox: [minX, minY, maxX, maxY] };
  }
  return { area: 0, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, bbox: [minX, minY, maxX, maxY] };
}

function pointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = Number(ring[i][0]), yi = Number(ring[i][1]);
    const xj = Number(ring[j][0]), yj = Number(ring[j][1]);
    const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-15) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function computePolygonLabelPoint(polygons) {
  let bestPoly = null;
  let bestInfo = null;
  for (const poly of (polygons || [])) {
    if (!Array.isArray(poly) || !poly.length || !Array.isArray(poly[0]) || poly[0].length < 3) continue;
    const info = computeRingAreaAndCentroid(poly[0]);
    if (!bestInfo || info.area > bestInfo.area) {
      bestInfo = info;
      bestPoly = poly;
    }
  }
  if (!bestPoly || !bestInfo) return null;
  const outer = bestPoly[0];
  const holes = bestPoly.slice(1);
  const isInside = (x, y) => pointInRing(x, y, outer) && !holes.some((h) => pointInRing(x, y, h));
  if (isFinite(bestInfo.cx) && isFinite(bestInfo.cy) && isInside(bestInfo.cx, bestInfo.cy)) {
    return [bestInfo.cx, bestInfo.cy];
  }
  // Concave polygon fallback: widest horizontal interior span along centroid Y or bbox mid Y
  const bb = bestInfo.bbox || [bestInfo.cx, bestInfo.cy, bestInfo.cx, bestInfo.cy];
  const tryYs = [bestInfo.cy, (bb[1] + bb[3]) / 2, bb[1] + (bb[3] - bb[1]) * 0.35, bb[1] + (bb[3] - bb[1]) * 0.65];
  for (const ty of tryYs) {
    const xs = [];
    for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
      const x0 = Number(outer[i][0]), y0 = Number(outer[i][1]);
      const x1 = Number(outer[j][0]), y1 = Number(outer[j][1]);
      if ((y0 > ty) !== (y1 > ty)) {
        xs.push(x0 + ((ty - y0) / (y1 - y0)) * (x1 - x0));
      }
    }
    xs.sort((a, b) => a - b);
    let bestSpan = -1, bestMid = null;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const mid = (xs[k] + xs[k + 1]) / 2;
      const span = xs[k + 1] - xs[k];
      if (span > bestSpan && isInside(mid, ty)) { bestSpan = span; bestMid = mid; }
    }
    if (bestMid !== null) return [bestMid, ty];
  }
  return [bestInfo.cx, bestInfo.cy];
}

function detectBestRefPolyLabelField(fields) {
  if (!Array.isArray(fields) || !fields.length) return '';
  const priority = [
    /^name(_?t|_?th|_?en)?$/i,
    /^(tam|amp|prov|changwat|amphoe|tambon|block|sheet|zone|area|parcel|lot|plot|sect).*name/i,
    /name|title|label/i,
    /^(block|sheet|code|map_?sheet|line_?id|fid|id|no)$/i
  ];
  for (const rx of priority) {
    const found = fields.find((f) => rx.test(f));
    if (found) return found;
  }
  return fields[0];
}

function normalizeRefPolygonLayer(raw, idx = 0) {
  const paletteColor = REF_POLY_COLORS[idx % REF_POLY_COLORS.length];
  const rawFeats = Array.isArray(raw && raw.features) ? raw.features : [];
  const fieldSet = new Set();
  const skipKeys = new Set(['uid', 'deleted', 'updated', '_id', 'shape_leng', 'shape_area']);
  const features = [];
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;

  for (const rf of rawFeats) {
    let polygons = [];
    if (Array.isArray(rf && rf.polygons)) {
      polygons = rf.polygons;
    } else if (rf && rf.geometry) {
      const g = rf.geometry;
      if (g.type === 'Polygon' && Array.isArray(g.coordinates)) polygons = [g.coordinates];
      else if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) polygons = g.coordinates;
    }
    const cleanPolys = [];
    for (const poly of polygons) {
      if (!Array.isArray(poly)) continue;
      const cleanRings = [];
      for (const ring of poly) {
        if (!Array.isArray(ring) || ring.length < 3) continue;
        const pts = [];
        for (const pt of ring) {
          const lon = Number(pt && pt[0]), lat = Number(pt && pt[1]);
          if (!isFinite(lon) || !isFinite(lat)) continue;
          if (lon < minLon) minLon = lon; if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
          pts.push([+lon.toFixed(6), +lat.toFixed(6)]);
        }
        if (pts.length >= 3) cleanRings.push(pts);
      }
      if (cleanRings.length) cleanPolys.push(cleanRings);
    }
    if (!cleanPolys.length) continue;

    const srcProps = (rf && (rf.props || rf.properties)) || {};
    const props = {};
    for (const [k, v] of Object.entries(srcProps)) {
      if (v === null || v === undefined || v === '') continue;
      if (typeof v === 'object') continue;
      const kl = String(k).toLowerCase();
      if (skipKeys.has(kl)) continue;
      const s = String(v).trim();
      if (!s) continue;
      props[k] = s;
      fieldSet.add(k);
    }

    const lp = (Array.isArray(rf && rf.labelPoint) && rf.labelPoint.length >= 2 && isFinite(rf.labelPoint[0]) && isFinite(rf.labelPoint[1]))
      ? [Number(rf.labelPoint[0]), Number(rf.labelPoint[1])]
      : computePolygonLabelPoint(cleanPolys);

    features.push({
      polygons: cleanPolys,
      labelPoint: lp,
      props
    });
  }

  const labelFields = Array.isArray(raw && raw.labelFields) && raw.labelFields.length
    ? raw.labelFields.filter((f) => fieldSet.size === 0 || fieldSet.has(f))
    : Array.from(fieldSet);
  for (const k of fieldSet) { if (!labelFields.includes(k)) labelFields.push(k); }

  const strokeColor = sanitizeCssColor(raw && raw.strokeColor, paletteColor);
  const fillColor = sanitizeCssColor(raw && raw.fillColor, strokeColor);
  const detectedField = (raw && raw.labelField && labelFields.includes(raw.labelField))
    ? raw.labelField
    : detectBestRefPolyLabelField(labelFields);

  return {
    id: (raw && raw.id) || FI.makeId('refpoly'),
    name: String((raw && raw.name) || `Reference ${idx + 1}`).trim() || `Reference ${idx + 1}`,
    visible: raw ? raw.visible !== false : true,
    showOnLayout: raw ? raw.showOnLayout !== false : true,
    strokeColor,
    strokeWidth: sanitizeNum(raw && raw.strokeWidth, 1.5, 0.4, 6),
    strokeDash: (raw && (raw.strokeDash === 'dashed' || raw.strokeDash === 'dotted')) ? raw.strokeDash : 'solid',
    fillColor,
    fillOpacity: sanitizeNum(raw && raw.fillOpacity, 0.10, 0, 0.75),
    showLabels: !!(raw && raw.showLabels),
    labelField: detectedField,
    labelFields,
    labelSize: sanitizeNum(raw && raw.labelSize, 11, 7, 26),
    labelColor: sanitizeCssColor(raw && raw.labelColor, '#1e293b'),
    labelBold: raw ? raw.labelBold !== false : true,
    bbox: isFinite(minLon) ? [minLon, minLat, maxLon, maxLat] : null,
    features
  };
}

function computeRefPolygonsExtent(layers, margin = 0.06) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const lyr of (layers || [])) {
    if (!lyr || lyr.visible === false || !lyr.bbox) continue;
    if (lyr.bbox[0] < minLon) minLon = lyr.bbox[0];
    if (lyr.bbox[1] < minLat) minLat = lyr.bbox[1];
    if (lyr.bbox[2] > maxLon) maxLon = lyr.bbox[2];
    if (lyr.bbox[3] > maxLat) maxLat = lyr.bbox[3];
  }
  if (!isFinite(minLon)) return null;
  const dx = Math.max(0.005, maxLon - minLon);
  const dy = Math.max(0.005, maxLat - minLat);
  const pad = Math.max(0.02, Math.min(0.22, Number(margin) || 0.06));
  return [minLon - dx * pad, minLat - dy * pad, maxLon + dx * pad, maxLat + dy * pad];
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeCssColor(val, fallback) {
  const fb = fallback || '#0f172a';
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

function defaultPageSetup() {
  return { size: 'A4', orientation: 'landscape', customW: 297, customH: 210, unit: 'mm' };
}

function defaultPageBorder() {
  return { enabled: false, color: '#0f172a', width: 1.5, margin: 14, style: 'solid' };
}

function defaultBoxStyle(keyOrType) {
  if (keyOrType === 'title') {
    return { bgColor: '#ffffff', bgTransparent: true, borderColor: '#1e293b', borderWidth: 0, borderStyle: 'none', borderRadius: 0, textColor: '#0f172a', fontPreset: 'sarabun', fontSize: 0, bold: true, italic: false, align: 'center', wrap: false, lineHeight: 1.45, opacity: 1 };
  }
  if (keyOrType === 'map') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#1e293b', borderWidth: 1.5, borderStyle: 'solid', borderRadius: 0, opacity: 1 };
  }
  if (keyOrType === 'grid') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#1e293b', borderWidth: 1.4, borderStyle: 'solid', borderRadius: 0, textColor: '#334155', mainTextColor: '#0f172a', highlightColor: '#dc2626', fontPreset: 'sarabun', fontSize: 0, bold: false, italic: false, opacity: 1 };
  }
  if (keyOrType === 'legend') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#1e293b', borderWidth: 1.4, borderStyle: 'solid', borderRadius: 0, textColor: '#0f172a', headerColor: '#0f172a', itemColor: '#1e293b', headerFontSize: 15, fontPreset: 'sarabun', bold: false, italic: false, lineHeight: 1.55, opacity: 1 };
  }
  if (keyOrType === 'north') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#1e293b', borderWidth: 0, borderStyle: 'none', borderRadius: 6, textColor: '#0f172a', fontPreset: 'inter', fontSize: 14, opacity: 0.92 };
  }
  if (keyOrType === 'text') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#cbd5e1', borderWidth: 1, borderStyle: 'solid', borderRadius: 4, textColor: '#0f172a', fontPreset: 'sarabun', fontSize: 13, bold: false, italic: false, align: 'left', lineHeight: 1.55, opacity: 1 };
  }
  if (keyOrType === 'image') {
    return { bgColor: '#ffffff', bgTransparent: true, borderColor: '#cbd5e1', borderWidth: 0, borderStyle: 'none', borderRadius: 0, opacity: 1 };
  }
  if (keyOrType === 'scalebar') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#cbd5e1', borderWidth: 1, borderStyle: 'solid', borderRadius: 4, textColor: '#0f172a', fontPreset: 'sarabun', fontSize: 11, bold: true, italic: false, opacity: 0.95 };
  }
  if (keyOrType === 'summary') {
    return { bgColor: '#ffffff', bgTransparent: false, borderColor: '#1e293b', borderWidth: 1.2, borderStyle: 'solid', borderRadius: 0, textColor: '#0f172a', fontPreset: 'sarabun', fontSize: 12, bold: false, italic: false, lineHeight: 1.55, opacity: 1 };
  }
  return { bgColor: '#ffffff', bgTransparent: true, borderColor: '#1e293b', borderWidth: 1.5, borderStyle: 'solid', borderRadius: 0, opacity: 1 };
}

function getEffectiveBoxStyle(boxObj, keyOrType) {
  return { ...defaultBoxStyle(keyOrType), ...((boxObj && boxObj.style) || {}) };
}

function defaultEoPointStyle() {
  return {
    radius: 2.2,
    fillMode: 'flight',
    fillColor: '#ffffff',
    strokeColor: '#0f172a',
    strokeWidth: 0.75,
    opacity: 0.88
  };
}

function defaultLabelStyle() {
  return {
    fontPreset: 'sarabun',
    customFont: '',
    fontSize: 12,
    bold: true,
    italic: false,
    colorMode: 'solid',
    color: '#0f172a',
    haloEnabled: true,
    haloColor: '#ffffff',
    haloWidth: 3.5,
    leaderEnabled: true,
    leaderColorMode: 'solid',
    leaderColor: '#475569',
    leaderWidth: 0.85,
    leaderDash: 'solid',
    angle: 0
  };
}

function resolveLabelFontFamily(ls) {
  const s = ls || state.labelStyle;
  if (s.fontPreset === 'custom' && s.customFont && s.customFont.trim()) {
    const cleaned = s.customFont.trim().replace(/"/g, '');
    return `"${cleaned}", "TH Sarabun New", "Sarabun", sans-serif`;
  }
  return FONT_PRESETS[s.fontPreset] || REPORT_FONT;
}

function resolveEoPointStyle(flight, corridorKey) {
  const g = state.eoPointStyle || defaultEoPointStyle();
  const fOv = (flight && flight.eoStyle) ? flight.eoStyle : null;
  const lOv = (corridorKey && state.lineOverrides[corridorKey] && state.lineOverrides[corridorKey].eoStyle)
    ? state.lineOverrides[corridorKey].eoStyle
    : null;
  const merged = {
    ...g,
    ...(fOv || {}),
    ...(lOv || {})
  };
  const fill = merged.fillMode === 'custom'
    ? (merged.fillColor || '#ffffff')
    : ((flight && flight.color) ? flight.color : '#1d4ed8');
  return {
    radius: Math.max(0.8, Math.min(8, Number(merged.radius) || 2.2)),
    fillMode: merged.fillMode || 'flight',
    fillColor: merged.fillColor || '#ffffff',
    fill,
    strokeColor: merged.strokeColor || '#0f172a',
    strokeWidth: isFinite(Number(merged.strokeWidth)) ? Math.max(0, Number(merged.strokeWidth)) : 0.75,
    opacity: isFinite(Number(merged.opacity)) ? Math.max(0.05, Math.min(1, Number(merged.opacity))) : 0.88
  };
}

function resolveLabelRenderProps(lbl) {
  const ls = state.labelStyle || defaultLabelStyle();
  const ov = (lbl && state.labelOverrides)
    ? (state.labelOverrides[lbl.key] || (lbl.legacyKey && state.labelOverrides[lbl.legacyKey]) || null)
    : null;
  const fontFamily = (ov && ov.fontPreset && FONT_PRESETS[ov.fontPreset])
    ? FONT_PRESETS[ov.fontPreset]
    : resolveLabelFontFamily(ls);
  const fontSize = (lbl && isFinite(lbl.customFontSize) && lbl.customFontSize > 0) ? lbl.customFontSize : (Number(ls.fontSize) || 12);
  const isBold = (ov && typeof ov.bold === 'boolean') ? ov.bold : (ls.bold !== false);
  const isItalic = (ov && typeof ov.italic === 'boolean') ? ov.italic : !!ls.italic;
  const fontWeight = isBold ? '700' : '400';
  const fontStyle = isItalic ? 'italic' : 'normal';
  const fillColor = (lbl && lbl.customColor)
    ? lbl.customColor
    : (ls.colorMode === 'flight' ? (lbl ? lbl.color : '#0f172a') : (ls.color || '#0f172a'));
  const angle = (lbl && lbl.customAngle !== null && lbl.customAngle !== undefined && isFinite(lbl.customAngle))
    ? lbl.customAngle
    : (Number(ls.angle) || 0);
  const leaderColor = ls.leaderColorMode === 'flight' ? (lbl ? lbl.color : '#475569') : (ls.leaderColor || '#475569');
  return {
    fontFamily,
    fontSize,
    fontWeight,
    fontStyle,
    fillColor,
    angle,
    haloEnabled: ls.haloEnabled !== false,
    haloColor: ls.haloColor || '#ffffff',
    haloWidth: isFinite(Number(ls.haloWidth)) ? Math.max(0, Number(ls.haloWidth)) : 3.5,
    leaderEnabled: ls.leaderEnabled !== false,
    leaderColor,
    leaderWidth: isFinite(Number(ls.leaderWidth)) ? Math.max(0.2, Number(ls.leaderWidth)) : 0.85,
    leaderDash: ls.leaderDash || 'solid'
  };
}

function getLeaderDashSvg(dash) {
  if (dash === 'dashed') return '4 3';
  if (dash === 'dotted') return '1.5 2.5';
  return '';
}

function getLeaderDashCanvas(dash, ps) {
  if (dash === 'dashed') return [4 * ps, 3 * ps];
  if (dash === 'dotted') return [1.5 * ps, 2.5 * ps];
  return [];
}

function getSheetDims(orientOverride, setupOverride) {
  const ps = setupOverride || (typeof state !== 'undefined' && state.pageSetup) || defaultPageSetup();
  const orient = orientOverride || ps.orientation || (typeof state !== 'undefined' && state.pageOrientation) || 'landscape';
  if (ps.size === 'A3') {
    return orient === 'portrait'
      ? { w: 1120, h: 1584, mmW: 297, mmH: 420 }
      : { w: 1584, h: 1120, mmW: 420, mmH: 297 };
  }
  if (ps.size === 'custom') {
    const rawW = Math.max(80, Number(ps.customW) || 297);
    const rawH = Math.max(80, Number(ps.customH) || 210);
    const unit = ps.unit === 'px' ? 'px' : 'mm';
    let wPx = unit === 'mm' ? Math.round(rawW * MM_TO_PX) : Math.round(rawW);
    let hPx = unit === 'mm' ? Math.round(rawH * MM_TO_PX) : Math.round(rawH);
    wPx = Math.max(480, Math.min(2400, wPx));
    hPx = Math.max(480, Math.min(2400, hPx));
    if (orient === 'portrait' && wPx > hPx) [wPx, hPx] = [hPx, wPx];
    if (orient === 'landscape' && hPx > wPx) [wPx, hPx] = [hPx, wPx];
    return { w: wPx, h: hPx, mmW: +(wPx / MM_TO_PX).toFixed(1), mmH: +(hPx / MM_TO_PX).toFixed(1) };
  }
  return orient === 'portrait'
    ? { w: 792, h: 1120, mmW: 210, mmH: 297 }
    : { w: 1120, h: 792, mmW: 297, mmH: 210 };
}

function defaultLayoutBoxes(orient, setupOverride) {
  const { w: sw, h: sh } = getSheetDims(orient, setupOverride);
  const isPort = sh > sw;
  const m = Math.round(Math.max(20, Math.min(36, sw * 0.022)));
  const titleH = Math.round(Math.max(42, Math.min(60, sh * 0.056)));
  const footerH = isPort ? Math.round(Math.max(132, sh * 0.128)) : Math.round(Math.max(112, sh * 0.145));
  const mapY = m + titleH + 6;
  const mapH = Math.max(220, sh - mapY - footerH - m - 10);
  const footY = mapY + mapH + 10;

  if (isPort) {
    const northW = Math.round(Math.max(58, sw * 0.08));
    const gridW = Math.round(Math.max(166, sw * 0.22));
    const legX = m + northW + 14 + gridW + 14;
    return {
      title:  { x: m, y: m, w: sw - m * 2, h: titleH },
      map:    { x: m, y: mapY, w: sw - m * 2, h: mapH },
      north:  { x: m + 4, y: footY + 12, w: northW, h: Math.round(northW * 1.2) },
      grid:   { x: m + northW + 14, y: footY, w: gridW, h: footerH },
      legend: { x: legX, y: footY, w: Math.max(200, sw - m - legX), h: footerH }
    };
  }
  const gridW = Math.round(Math.max(176, sw * 0.157));
  const legW = Math.round(Math.max(360, sw * 0.357));
  const northW = Math.round(Math.max(66, sw * 0.06));
  return {
    title:  { x: m, y: Math.round(m * 0.55), w: sw - m * 2, h: titleH },
    map:    { x: m, y: Math.round(m * 0.55) + titleH + 4, w: sw - m * 2, h: mapH + Math.round(m * 0.45) },
    north:  { x: m + 20, y: footY + 6, w: northW, h: Math.round(northW * 1.2) },
    grid:   { x: Math.round((sw - gridW) / 2), y: footY, w: gridW, h: footerH },
    legend: { x: sw - m - legW, y: footY, w: legW, h: footerH }
  };
}

function detectInitialUtmZone() {
  try {
    const raw = localStorage.getItem('tgis_geostudio_v2');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Number(parsed.utmZone) === 48) return 48;
    }
  } catch (_) {}
  return 47;
}

function getActiveUtmZone() {
  return Number(state && state.utmZone) === 48 ? 48 : 47;
}

const state = {
  utmZone: detectInitialUtmZone(),
  l7018Idx: null,
  mode: 'map',           // 'map' | 'layout'
  mapTab: 'flights',     // 'flights' | 'inspector'
  // Project store metadata
  projectId: '',
  projectName: 'Untitled Block',
  projectIndex: [],      // [{ id, name, updatedAt }]
  // Core data
  flights: [],
  plannedLines: [],
  plannedSourceName: '',
  lineOrder: 'auto',     // 'auto' | 'ns' | 'sn' | 'we' | 'ew' | 'lineid'
  selectedSheets: [],
  sheetsManuallyEdited: false,
  projectArea: null,
  blockSubtitle: '',
  fullTitle: '',
  titleManuallyEdited: false,
  // Page Setup, Border & Rotation (v2.1 + Phase B)
  pageSetup: defaultPageSetup(),
  pageBorder: defaultPageBorder(),
  pageOrientation: 'landscape', // synced mirror of pageSetup.orientation
  mapRotation: 0,               // 0 | 90 | -90 | 180
  frameMargin: 0.06,            // 0.02..0.18
  showNorthArrow: true,
  showCenterGuides: false,
  showLineNumbers: true,
  // All EO Points (Canvas 60fps + 3-Tier Cascade)
  showAllEoPoints: false,
  eoPointsSource: 'stitched', // 'stitched' | 'raw'
  eoPointStyle: defaultEoPointStyle(),
  // Label Properties Pro
  labelStyle: defaultLabelStyle(),
  // Legend & Styling
  legendTitle: 'คำอธิบายสัญลักษณ์',
  legendNote: 'ทั้งหมดใช้ BS01',
  legendCols: 'auto',
  legendFontSize: 12.5,
  basemapStyle: 'esri_topo',
  basemapOpacity: 0.35,
  showBasemap: true,
  showRefPolygons: true,
  refPolygons: [],
  lineWidth: 2.4,
  labelSize: 12,
  labelColorByFlight: false,
  labelShowLeader: true,
  snapToPlanned: true,
  showUnflown: true,
  showProjectArea: true,
  showDots: true,
  showLabels: true,
  showSheetGrid: true,
  showEoDotsOnSelected: true,
  // QA & Preview
  showGapsOverlay: true,
  soloFlightId: '',
  checkedCorridors: {},
  timelineOpen: false,
  // Layout Boxes & Unlimited Custom Modular Elements
  layoutBoxes: defaultLayoutBoxes('landscape', defaultPageSetup()),
  customElements: [],
  selectedBox: '',
  // Overrides
  lineOverrides: {},
  labelOverrides: {},
  // Computed
  axis: 'EW',
  corridors: [],
  totalGaps: 0,
  labels: [],
  extent: [99.5, 17.3, 100.5, 17.9],
  layoutMapRect: { w: 1072, h: 590 },
  selectedCorridorKey: '',
  selectedLabelKey: '',
  hoveredLabelKey: '',
  pickMode: null,
  drawMode: null,
  // Map Mode Camera (zoom & pan relative to fitted base extent)
  mapCam: { zoom: 1, panX: 0, panY: 0 },
  // Layout Mode Paper Camera
  layCam: { zoom: 1, panX: 0, panY: 0 },
  // Cloud
  cloudFileId: '',
  cloudFolderId: '',
  cloudBrowsedFolderId: '',
  cloudFileName: '',
  cloudProfileId: '',
  cloudProfileUrl: '',
  cloudRootFolderId: '',
  cloudUpdatedAt: '',
  cloudSyncedSig: '',
  cloudBreadcrumb: []
};

const MAX_TILE_CACHE = 400;
const TILE_RETRY_COOLDOWN_MS = 15000;
const MAX_CUSTOM_IMG_CACHE = 32;
const sharedTileCache = (window.TGISBasemap && typeof window.TGISBasemap.createTileCache === 'function')
  ? window.TGISBasemap.createTileCache({ maxTiles: MAX_TILE_CACHE, retryCooldownMs: TILE_RETRY_COOLDOWN_MS })
  : null;
const fiIdbStore = (window.TGISStorage && typeof window.TGISStorage.createIdbStore === 'function')
  ? window.TGISStorage.createIdbStore({ dbName: IDB_NAME, storeName: IDB_STORE, version: 1, keyPath: 'id', timeoutMs: 4000 })
  : null;
let toastTimer = null;
let idbWriteChain = Promise.resolve();
let saveTimer = null;
let isBooting = true;
const undoStack = [];

function updateUndoBtn() {
  const btn = document.getElementById('btn-undo');
  if (btn) btn.disabled = undoStack.length === 0;
}

function captureUndoSnapshot() {
  const liteCustomElements = (state.customElements || []).map((el) => {
    if (el && el.type === 'image' && typeof el.src === 'string' && el.src.length > 256) {
      return {
        ...el,
        src: `__IMG_REF__:${el.id}:${el.src.length}:${el.src.slice(-24)}`
      };
    }
    return el;
  });
  return JSON.stringify({
    lineOrder: state.lineOrder,
    pageSetup: state.pageSetup,
    pageBorder: state.pageBorder,
    pageOrientation: state.pageOrientation,
    mapRotation: state.mapRotation,
    frameMargin: state.frameMargin,
    showNorthArrow: state.showNorthArrow,
    showAllEoPoints: state.showAllEoPoints,
    eoPointsSource: state.eoPointsSource,
    eoPointStyle: state.eoPointStyle,
    labelStyle: state.labelStyle,
    snapToPlanned: state.snapToPlanned,
    showUnflown: state.showUnflown,
    showProjectArea: state.showProjectArea,
    showDots: state.showDots,
    showLabels: state.showLabels,
    showSheetGrid: state.showSheetGrid,
    basemapStyle: state.basemapStyle,
    basemapOpacity: state.basemapOpacity,
    showBasemap: state.showBasemap !== false,
    showRefPolygons: state.showRefPolygons !== false,
    refPolygonsMeta: (state.refPolygons || []).map((rp) => ({
      id: rp.id, name: rp.name, visible: rp.visible !== false, showOnLayout: rp.showOnLayout !== false,
      strokeColor: rp.strokeColor, strokeWidth: rp.strokeWidth, strokeDash: rp.strokeDash,
      fillColor: rp.fillColor, fillOpacity: rp.fillOpacity,
      showLabels: !!rp.showLabels, labelField: rp.labelField, labelFields: rp.labelFields || [],
      labelSize: rp.labelSize, labelColor: rp.labelColor, labelBold: rp.labelBold !== false,
      bbox: rp.bbox || null
    })),
    lineWidth: state.lineWidth,
    selectedSheets: state.selectedSheets,
    sheetsManuallyEdited: state.sheetsManuallyEdited,
    fullTitle: state.fullTitle,
    titleManuallyEdited: state.titleManuallyEdited,
    blockSubtitle: state.blockSubtitle,
    legendTitle: state.legendTitle,
    legendNote: state.legendNote,
    layoutBoxes: state.layoutBoxes,
    customElements: liteCustomElements,
    checkedCorridors: state.checkedCorridors,
    lineOverrides: state.lineOverrides,
    labelOverrides: state.labelOverrides,
    plannedLines: state.plannedLines,
    plannedSourceName: state.plannedSourceName,
    flightsMeta: state.flights.map((f) => ({
      id: f.id, fileName: f.fileName, relativePath: f.relativePath, fromFolder: f.fromFolder,
      isManualFlight: !!f.isManualFlight, dateStr: f.dateStr, fixTag: f.fixTag, seq: f.seq,
      legendName: f.legendName, bsNote: f.bsNote || '', showInLegend: f.showInLegend !== false,
      eoStyle: f.eoStyle || null,
      sortKey: f.sortKey, color: f.color, enabled: f.enabled
    }))
  });
}

function pushUndoSnapshot() {
  if (isBooting) return;
  const snap = captureUndoSnapshot();
  if (undoStack.length && undoStack[undoStack.length - 1].snap === snap) return;
  const ptsById = new Map(state.flights.map((f) => [f.id, f.points]));
  const refPolyFeatsById = new Map((state.refPolygons || []).map((rp) => [rp.id, rp.features]));
  const imgSrcById = new Map();
  for (const el of (state.customElements || [])) {
    if (el && el.type === 'image' && typeof el.src === 'string' && el.src.length > 256) {
      imgSrcById.set(el.id, el.src);
    }
  }
  undoStack.push({ snap, ptsById, refPolyFeatsById, imgSrcById });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  updateUndoBtn();
}

function performUndo() {
  if (!undoStack.length) return;
  cancelInteractiveModes(false);
  const entry = undoStack.pop();
  updateUndoBtn();
  try {
    const d = JSON.parse(entry.snap);
    const curPts = new Map(state.flights.map((f) => [f.id, f.points]));
    state.lineOrder = d.lineOrder || 'auto';
    state.pageSetup = { ...defaultPageSetup(), ...(d.pageSetup || {}), orientation: d.pageOrientation === 'portrait' ? 'portrait' : ((d.pageSetup && d.pageSetup.orientation) || 'landscape') };
    state.pageBorder = { ...defaultPageBorder(), ...(d.pageBorder || {}) };
    state.pageOrientation = state.pageSetup.orientation;
    state.mapRotation = Number(d.mapRotation) || 0;
    state.frameMargin = isFinite(d.frameMargin) ? d.frameMargin : 0.06;
    state.showNorthArrow = d.showNorthArrow !== false;
    state.showAllEoPoints = !!d.showAllEoPoints;
    state.eoPointsSource = d.eoPointsSource === 'raw' ? 'raw' : 'stitched';
    state.eoPointStyle = { ...defaultEoPointStyle(), ...(d.eoPointStyle || {}) };
    state.labelStyle = { ...defaultLabelStyle(), ...(d.labelStyle || {}) };
    state.labelSize = state.labelStyle.fontSize;
    state.labelColorByFlight = state.labelStyle.colorMode === 'flight';
    state.labelShowLeader = state.labelStyle.leaderEnabled !== false;
    if (d.snapToPlanned !== undefined) state.snapToPlanned = !!d.snapToPlanned;
    if (d.showUnflown !== undefined) state.showUnflown = !!d.showUnflown;
    if (d.showProjectArea !== undefined) state.showProjectArea = !!d.showProjectArea;
    if (d.showDots !== undefined) state.showDots = !!d.showDots;
    if (d.showLabels !== undefined) state.showLabels = !!d.showLabels;
    if (d.showSheetGrid !== undefined) state.showSheetGrid = !!d.showSheetGrid;
    if (d.basemapStyle !== undefined) state.basemapStyle = d.basemapStyle;
    if (isFinite(d.basemapOpacity)) state.basemapOpacity = Number(d.basemapOpacity);
    if (d.showBasemap !== undefined) state.showBasemap = !!d.showBasemap;
    if (d.showRefPolygons !== undefined) state.showRefPolygons = !!d.showRefPolygons;
    if (Array.isArray(d.refPolygonsMeta)) {
      const curRpFeats = new Map((state.refPolygons || []).map((rp) => [rp.id, rp.features]));
      state.refPolygons = d.refPolygonsMeta.map((rm) => ({
        ...rm,
        features: curRpFeats.get(rm.id) || (entry.refPolyFeatsById && entry.refPolyFeatsById.get(rm.id)) || []
      }));
    }
    if (isFinite(d.lineWidth)) state.lineWidth = Number(d.lineWidth);
    state.sheetsManuallyEdited = !!d.sheetsManuallyEdited;
    state.fullTitle = d.fullTitle || '';
    state.titleManuallyEdited = !!d.titleManuallyEdited;
    state.blockSubtitle = d.blockSubtitle || '';
    state.legendTitle = d.legendTitle || 'คำอธิบายสัญลักษณ์';
    state.legendNote = d.legendNote ?? 'ทั้งหมดใช้ BS01';
    const curImgSrc = new Map();
    for (const el of (state.customElements || [])) {
      if (el && el.type === 'image' && el.src) curImgSrc.set(el.id, el.src);
    }
    state.layoutBoxes = { ...defaultLayoutBoxes(state.pageOrientation, state.pageSetup), ...(d.layoutBoxes || {}) };
    state.customElements = Array.isArray(d.customElements)
      ? d.customElements.map((el) => {
          if (el && el.type === 'image' && typeof el.src === 'string' && el.src.startsWith('__IMG_REF__:')) {
            const resolved = (entry.imgSrcById && entry.imgSrcById.get(el.id)) || curImgSrc.get(el.id) || '';
            return { ...el, src: resolved };
          }
          return el;
        })
      : [];
    if (state.selectedBox && state.selectedBox.startsWith('el_') && !state.customElements.some((x) => x.id === state.selectedBox)) {
      state.selectedBox = '';
    }
    state.checkedCorridors = d.checkedCorridors || {};
    state.lineOverrides = d.lineOverrides || {};
    state.labelOverrides = d.labelOverrides || {};
    state.plannedLines = Array.isArray(d.plannedLines) ? d.plannedLines : [];
    state.plannedSourceName = d.plannedSourceName || '';
    state.flights = (d.flightsMeta || []).map((fm) => {
      const pts = curPts.get(fm.id) || entry.ptsById.get(fm.id) || [];
      return { ...fm, points: pts, strips: FI.segmentEoPoints(pts) };
    });
    syncAllInputsFromState();
    updateSheetsFromList(Array.isArray(d.selectedSheets) ? d.selectedSheets : [], false);
    updateDynamicPrintStyle();
    recomputeAndRender();
    if (state.mode === 'layout') fitLayoutPaper();
    showToast('Undone');
  } catch (err) {
    showToast('Undo failed: ' + err.message);
  }
}

function updateDynamicPrintStyle() {
  let el = document.getElementById('dynamic-print-style');
  if (!el) {
    el = document.createElement('style');
    el.id = 'dynamic-print-style';
    document.head.appendChild(el);
  }
  const dims = getSheetDims();
  const ps = state.pageSetup || defaultPageSetup();
  const sizeCss = (ps.size === 'A3' || ps.size === 'A4')
    ? `${ps.size} ${state.pageOrientation}`
    : `${dims.mmW}mm ${dims.mmH}mm`;
  el.textContent = `@media print { @page { size: ${sizeCss}; margin: 0; } }`;
}

function setPageOrientation(orient, resetBoxes = true) {
  const next = orient === 'portrait' ? 'portrait' : 'landscape';
  if (state.pageOrientation === next && !resetBoxes) return;
  pushUndoSnapshot();
  state.pageOrientation = next;
  state.pageSetup.orientation = next;
  if (resetBoxes) state.layoutBoxes = defaultLayoutBoxes(next, state.pageSetup);
  state.selectedBox = '';
  updateDynamicPrintStyle();
  syncAllInputsFromState();
  applyLayoutBoxesToDom();
  renderSheetGrid();
  renderCustomElements();
  renderContextualInspector();
  if (state.mode === 'layout') {
    fitLayoutPaper();
    renderLayoutCanvas();
  }
  scheduleAutoSave();
}

function setPageSize(size, customW, customH, unit, resetBoxes = true) {
  pushUndoSnapshot();
  state.pageSetup.size = (size === 'A3' || size === 'custom') ? size : 'A4';
  if (size === 'custom') {
    if (isFinite(Number(customW))) state.pageSetup.customW = Number(customW);
    if (isFinite(Number(customH))) state.pageSetup.customH = Number(customH);
    if (unit === 'px' || unit === 'mm') state.pageSetup.unit = unit;
  }
  if (resetBoxes) state.layoutBoxes = defaultLayoutBoxes(state.pageOrientation, state.pageSetup);
  state.selectedBox = '';
  updateDynamicPrintStyle();
  syncAllInputsFromState();
  applyLayoutBoxesToDom();
  renderSheetGrid();
  renderCustomElements();
  renderContextualInspector();
  if (state.mode === 'layout') {
    fitLayoutPaper();
    renderLayoutCanvas();
  }
  scheduleAutoSave();
}

function showToast(msg, ms = 2400) {
  const bar = document.getElementById('toast-bar');
  document.getElementById('toast-msg').textContent = msg;
  bar.classList.remove('hidden');
  clearTimeout(toastTimer);
  if (ms > 0) toastTimer = setTimeout(() => bar.classList.add('hidden'), ms);
}

// ------------------------------------------------------------------------
// Multi-Project IndexedDB Auto-Save Engine (delegated to shared TGISStorage)
// ------------------------------------------------------------------------
async function idbGet(id) {
  if (fiIdbStore) {
    const db = await fiIdbStore.open();
    if (db) return fiIdbStore.get(id);
  }
  try { return JSON.parse(localStorage.getItem('tgis_fi_proj_' + id) || 'null'); } catch (_) { return null; }
}

async function idbPut(rec) {
  if (fiIdbStore) {
    const db = await fiIdbStore.open();
    if (db) {
      const ok = await fiIdbStore.put(rec);
      if (!ok) console.warn('[FlightIndex] IndexedDB save error:', fiIdbStore.getLastError());
      return ok;
    }
  }
  try {
    localStorage.setItem('tgis_fi_proj_' + rec.id, JSON.stringify(rec));
    return true;
  } catch (err) {
    console.warn('[FlightIndex] localStorage save failed:', err);
    return false;
  }
}

async function idbDelete(id) {
  if (fiIdbStore) {
    const db = await fiIdbStore.open();
    if (db) return fiIdbStore.del(id);
  }
  try { localStorage.removeItem('tgis_fi_proj_' + id); return true; } catch (_) { return false; }
}

function saveProjectIndexMeta() {
  try {
    localStorage.setItem(META_KEY, JSON.stringify({
      activeProjectId: state.projectId,
      projects: state.projectIndex
    }));
    return true;
  } catch (err) {
    console.warn('[FlightIndex] Failed to save project index meta:', err);
    return false;
  }
}

function loadProjectIndexMeta() {
  try {
    const raw = JSON.parse(localStorage.getItem(META_KEY) || 'null');
    if (raw && Array.isArray(raw.projects) && raw.projects.length) return raw;
  } catch (_) {}
  return { activeProjectId: '', projects: [] };
}

function renderProjectSelect() {
  const sel = document.getElementById('project-select');
  sel.innerHTML = '';
  for (const p of state.projectIndex) {
    const o = document.createElement('option');
    o.value = p.id; o.textContent = p.name;
    if (p.id === state.projectId) o.selected = true;
    sel.appendChild(o);
  }
}

let fiPendingSave = false;

async function flushAutoSaveNow() {
  if (isBooting || !state.projectId) return false;
  clearTimeout(saveTimer);
  saveTimer = null;
  fiPendingSave = false;
  const nowIso = new Date().toISOString();
  const rec = {
    id: state.projectId,
    name: state.projectName,
    updatedAt: nowIso,
    payload: buildProjectPayload()
  };
  const entry = state.projectIndex.find((p) => p.id === state.projectId);
  if (entry) { entry.name = state.projectName; entry.updatedAt = nowIso; }
  else state.projectIndex.unshift({ id: state.projectId, name: state.projectName, updatedAt: nowIso });
  const metaOk = saveProjectIndexMeta();
  const savePromise = idbWriteChain.then(() => idbPut(rec));
  idbWriteChain = savePromise.catch(() => false);
  const putOk = await savePromise;
  const statusEl = document.getElementById('autosave-status');
  if (putOk && metaOk) {
    if (statusEl) statusEl.textContent = 'Saved';
    return true;
  }
  if (statusEl) statusEl.textContent = 'Save failed';
  showToast('Auto-save failed (storage full or IndexedDB blocked). Please export a JSON backup.', 6000);
  return false;
}

async function flushPendingAutoSaveIfNeeded() {
  if (isBooting || !state.projectId) return false;
  if (fiPendingSave || saveTimer) {
    return flushAutoSaveNow();
  }
  await idbWriteChain.catch(() => false);
  return true;
}

function scheduleAutoSave() {
  if (isBooting) return;
  fiPendingSave = true;
  const statusEl = document.getElementById('autosave-status');
  if (statusEl) statusEl.textContent = 'Saving...';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushAutoSaveNow();
  }, 300);
}

function resetStateForBlankProject(opts) {
  const preserveUndo = Boolean(opts && opts.preserveUndo);
  state.flights = [];
  state.plannedLines = [];
  state.plannedSourceName = '';
  state.lineOrder = 'auto';
  state.pageSetup = defaultPageSetup();
  state.pageBorder = defaultPageBorder();
  state.pageOrientation = 'landscape';
  state.mapRotation = 0;
  state.frameMargin = 0.06;
  state.showNorthArrow = true;
  state.showCenterGuides = false;
  state.showLineNumbers = true;
  state.showAllEoPoints = false;
  state.eoPointsSource = 'stitched';
  state.eoPointStyle = defaultEoPointStyle();
  state.labelStyle = defaultLabelStyle();
  state.selectedSheets = [];
  state.sheetsManuallyEdited = false;
  state.projectArea = null;
  state.blockSubtitle = '';
  state.fullTitle = 'Flight Index Report';
  state.titleManuallyEdited = false;
  state.legendTitle = 'คำอธิบายสัญลักษณ์';
  state.legendNote = 'ทั้งหมดใช้ BS01';
  state.legendCols = 'auto';
  state.legendFontSize = 12.5;
  state.basemapStyle = 'esri_topo';
  state.basemapOpacity = 0.35;
  state.showBasemap = true;
  state.showRefPolygons = true;
  state.refPolygons = [];
  state.lineWidth = 2.4;
  state.labelSize = 12;
  state.labelColorByFlight = false;
  state.labelShowLeader = true;
  state.snapToPlanned = true;
  state.showUnflown = true;
  state.showProjectArea = true;
  state.showDots = true;
  state.showLabels = true;
  state.showSheetGrid = true;
  state.layoutBoxes = defaultLayoutBoxes('landscape', state.pageSetup);
  state.customElements = [];
  state.selectedBox = '';
  state.checkedCorridors = {};
  state.lineOverrides = {};
  state.labelOverrides = {};
  state.selectedCorridorKey = '';
  state.selectedLabelKey = '';
  state.soloFlightId = '';
  state.timelineOpen = false;
  state.cloudFileId = '';
  state.cloudFileName = '';
  state.cloudFolderId = '';
  state.cloudBrowsedFolderId = '';
  state.cloudProfileId = '';
  state.cloudProfileUrl = '';
  state.cloudRootFolderId = '';
  state.cloudUpdatedAt = '';
  state.cloudSyncedSig = '';
  state.mapCam = { zoom: 1, panX: 0, panY: 0 };
  if (!preserveUndo) undoStack.length = 0;
  updateUndoBtn();
  updateDynamicPrintStyle();
  updateShpStatusUI();
  syncAllInputsFromState();
}

async function switchActiveProject(projId, skipSaveCurrent = false) {
  clearTimeout(saveTimer);
  if (!skipSaveCurrent && state.projectId && state.projectId !== projId) {
    await flushAutoSaveNow();
  }
  const rec = await idbGet(projId);
  state.projectId = projId;
  const metaEntry = state.projectIndex.find((p) => p.id === projId);
  state.projectName = (rec && rec.name) || (metaEntry && metaEntry.name) || 'Untitled Block';
  if (rec && rec.payload) {
    loadProjectPayload(rec.payload, true);
  } else {
    resetStateForBlankProject();
    recomputeAndRender(true);
  }
  saveProjectIndexMeta();
  renderProjectSelect();
  document.getElementById('autosave-status').textContent = 'Saved';
}

async function createNewProject(name) {
  if (state.projectId) await flushAutoSaveNow();
  const id = FI.makeId('proj');
  const cleanName = String(name || '').trim() || `Block ${state.projectIndex.length + 1}`;
  state.projectId = id;
  state.projectName = cleanName;
  state.projectIndex.unshift({ id, name: cleanName, updatedAt: new Date().toISOString() });
  resetStateForBlankProject();
  recomputeAndRender(true);
  renderProjectSelect();
  await flushAutoSaveNow();
  showToast(`Created project "${cleanName}"`);
}

// ------------------------------------------------------------------------
// Mode Switching (Map | Layout) & Clean Deselect
// ------------------------------------------------------------------------
let dirtyMapUi = true;
let dirtyLayoutUi = true;

function setWorkspaceMode(mode) {
  state.mode = mode === 'layout' ? 'layout' : 'map';
  const btnMap = document.getElementById('mode-btn-map');
  const btnLay = document.getElementById('mode-btn-layout');
  btnMap.classList.toggle('active', state.mode === 'map');
  btnLay.classList.toggle('active', state.mode === 'layout');
  btnMap.setAttribute('aria-selected', String(state.mode === 'map'));
  btnLay.setAttribute('aria-selected', String(state.mode === 'layout'));
  document.getElementById('workspace-map').classList.toggle('hidden', state.mode !== 'map');
  document.getElementById('workspace-layout').classList.toggle('hidden', state.mode !== 'layout');
  cancelInteractiveModes(false);

  if (state.mode === 'map') {
    if (dirtyMapUi) {
      dirtyMapUi = false;
      renderFlightList();
      if (typeof renderRefPolyLists === 'function') renderRefPolyLists();
      renderDrawFlightDropdown();
      renderCorridorDropdown();
      renderLineInspector();
      renderTimelineDrawer();
    }
    syncBasemapToggleButtons();
    renderMapCanvas();
  } else {
    dirtyLayoutUi = false;
    applyLayoutBoxesToDom();
    fitLayoutPaper();
    renderLayoutCanvas();
    renderSheetGrid();
    renderLegend();
    renderCustomElements();
    renderContextualInspector();
    if (typeof renderRefPolyLists === 'function') renderRefPolyLists();
    syncBasemapToggleButtons();
  }
}

function setMapSidebarTab(tab) {
  state.mapTab = tab === 'inspector' ? 'inspector' : 'flights';
  const tFl = document.getElementById('stab-flights');
  const tIn = document.getElementById('stab-inspector');
  tFl.classList.toggle('active', state.mapTab === 'flights');
  tIn.classList.toggle('active', state.mapTab === 'inspector');
  tFl.setAttribute('aria-selected', String(state.mapTab === 'flights'));
  tIn.setAttribute('aria-selected', String(state.mapTab === 'inspector'));
  document.getElementById('mpane-flights').classList.toggle('hidden', state.mapTab !== 'flights');
  document.getElementById('mpane-inspector').classList.toggle('hidden', state.mapTab !== 'inspector');
}

function deselectCorridor() {
  if (!state.selectedCorridorKey && !state.timelineOpen) return;
  state.selectedCorridorKey = '';
  state.timelineOpen = false;
  cancelInteractiveModes(false);
  renderCorridorDropdown();
  renderLineInspector();
  renderTimelineDrawer();
  updateQaBadges();
  renderMapCanvas();
}

function selectCorridor(corridorKey, openTimeline = true, openInspector = false) {
  state.selectedCorridorKey = corridorKey || '';
  cancelInteractiveModes(false);
  state.timelineOpen = !!(openTimeline && corridorKey);
  if (openInspector && corridorKey && state.mode === 'map') {
    setMapSidebarTab('inspector');
  }
  renderCorridorDropdown();
  renderLineInspector();
  renderTimelineDrawer();
  updateQaBadges();
  renderMapCanvas();
}


// ------------------------------------------------------------------------
// Core Recompute Pipeline
// ------------------------------------------------------------------------
function syncAutoTitle() {
  const code = state.projectArea ? state.projectArea.codeStr : '';
  const sub = state.blockSubtitle.trim();
  const autoTitle = [code, sub].filter(Boolean).join('   ') || 'Flight Index Report';
  if (!state.titleManuallyEdited) {
    state.fullTitle = autoTitle;
    document.getElementById('inp-full-title').value = autoTitle;
  }
  // Auto-name Untitled project when sheets are detected
  if (code && /^Untitled|^Block \d+$/.test(state.projectName)) {
    state.projectName = [code, sub].filter(Boolean).join(' ');
    const entry = state.projectIndex.find((p) => p.id === state.projectId);
    if (entry) entry.name = state.projectName;
    renderProjectSelect();
  }
}

function updateSheetsFromList(romanList, autoSyncTitle) {
  state.selectedSheets = romanList;
  state.projectArea = FI.buildProjectAreaFromSheets(romanList, state.l7018Idx);
  document.getElementById('inp-sheet-codes').value = state.projectArea ? state.projectArea.codeStr : '';
  if (autoSyncTitle !== false) syncAutoTitle();
  renderSheetPills();
}

function autoDetectSheets() {
  if (!state.l7018Idx) return;
  const allPts = [];
  for (const fl of state.flights) { if (fl.enabled !== false) for (const pt of fl.points) allPts.push(pt); }
  if (!allPts.length && state.plannedLines.length) {
    for (const pl of state.plannedLines) {
      for (let k = 1; k <= 20; k++) {
        const u = k / 21;
        allPts.push({ lon: pl.p0[0] + (pl.p1[0] - pl.p0[0]) * u, lat: pl.p0[1] + (pl.p1[1] - pl.p0[1]) * u });
      }
    }
  }
  const detected = FI.detectMainSheetsFromPoints(allPts, state.l7018Idx);
  if (detected.length) updateSheetsFromList(detected, true);
}

function recomputeAndRender(skipAutoSave = false) {
  const res = FI.buildCorridorsAndStitch({
    flights: state.flights,
    plannedLines: state.plannedLines,
    lineOverrides: state.lineOverrides,
    snapToPlanned: state.snapToPlanned,
    lineOrder: state.lineOrder,
    minStripPts: 2
  });
  state.axis = res.axis;
  state.corridors = res.corridors;
  state.totalGaps = FI.detectCorridorGaps(state.corridors, state.projectArea, state.axis).totalGaps;
  state.extent = FI.computeFullExtent(state.corridors, state.projectArea, state.plannedLines, state.frameMargin);
  if (!state.corridors.length && !state.projectArea && !state.plannedLines.length && state.refPolygons.length) {
    const rpExt = computeRefPolygonsExtent(state.refPolygons, state.frameMargin);
    if (rpExt) state.extent = rpExt;
  }

  if (state.selectedCorridorKey && !state.corridors.some((c) => c.key === state.selectedCorridorKey)) {
    state.selectedCorridorKey = '';
    state.timelineOpen = false;
  }
  if (state.soloFlightId && !state.flights.some((f) => f.id === state.soloFlightId)) state.soloFlightId = '';

  updateQaBadges();
  if (state.mode === 'map') {
    dirtyMapUi = false;
    dirtyLayoutUi = true;
    renderFlightList();
    if (typeof renderRefPolyLists === 'function') renderRefPolyLists();
    renderDrawFlightDropdown();
    renderCorridorDropdown();
    renderLineInspector();
    renderTimelineDrawer();
    renderMapCanvas();
  } else {
    dirtyLayoutUi = false;
    dirtyMapUi = true;
    applyLayoutBoxesToDom();
    renderSheetGrid();
    renderLegend();
    renderCustomElements();
    renderContextualInspector();
    if (typeof renderRefPolyLists === 'function') renderRefPolyLists();
    renderLayoutCanvas();
  }

  if (!skipAutoSave) scheduleAutoSave();
}

function updateQaBadges() {
  document.getElementById('flight-count').textContent = String(state.flights.length);
  document.getElementById('report-title-display').textContent = state.fullTitle || 'Flight Index Report';
  document.getElementById('legend-title-display').textContent = state.legendTitle || 'คำอธิบายสัญลักษณ์';
  document.getElementById('legend-note-display').textContent = state.legendNote || '';

  const gapBtn = document.getElementById('btn-toggle-gaps');
  document.getElementById('gap-count-badge').textContent = String(state.totalGaps);
  gapBtn.classList.toggle('active-toggle', state.showGapsOverlay && state.totalGaps > 0);
  gapBtn.classList.toggle('warn', !state.showGapsOverlay || state.totalGaps === 0);

  document.getElementById('btn-hud-deselect').classList.toggle('hidden', !state.selectedCorridorKey);
  document.getElementById('btn-deselect-line').classList.toggle('hidden', !state.selectedCorridorKey);

  const soloBtn = document.getElementById('btn-clear-solo');
  if (state.soloFlightId) {
    const fl = state.flights.find((f) => f.id === state.soloFlightId);
    soloBtn.textContent = `Solo: ${(fl ? fl.legendName : '').slice(0, 22)} ×`;
    soloBtn.classList.remove('hidden');
  } else {
    soloBtn.classList.add('hidden');
  }
}


// ------------------------------------------------------------------------
// Project Payload Serialization
// ------------------------------------------------------------------------
function buildProjectPayload() {
  return {
    type: 'tgis-flight-index-v1',
    savedAt: new Date().toISOString(),
    utmZone: getActiveUtmZone(),
    lineOrder: state.lineOrder,
    pageSetup: state.pageSetup,
    pageBorder: state.pageBorder,
    pageOrientation: state.pageOrientation,
    mapRotation: state.mapRotation,
    frameMargin: state.frameMargin,
    showNorthArrow: state.showNorthArrow,
    showLineNumbers: state.showLineNumbers,
    showAllEoPoints: state.showAllEoPoints,
    eoPointsSource: state.eoPointsSource,
    eoPointStyle: state.eoPointStyle,
    labelStyle: state.labelStyle,
    fullTitle: state.fullTitle, titleManuallyEdited: state.titleManuallyEdited,
    blockSubtitle: state.blockSubtitle, selectedSheets: state.selectedSheets,
    sheetsManuallyEdited: state.sheetsManuallyEdited,
    legendTitle: state.legendTitle, legendNote: state.legendNote,
    legendCols: state.legendCols, legendFontSize: state.legendFontSize,
    basemapStyle: state.basemapStyle, basemapOpacity: state.basemapOpacity,
    showBasemap: state.showBasemap !== false,
    showRefPolygons: state.showRefPolygons !== false,
    refPolygons: state.refPolygons,
    lineWidth: state.lineWidth, labelSize: state.labelStyle.fontSize,
    labelColorByFlight: state.labelStyle.colorMode === 'flight',
    labelShowLeader: state.labelStyle.leaderEnabled !== false,
    snapToPlanned: state.snapToPlanned, showUnflown: state.showUnflown,
    showProjectArea: state.showProjectArea, showDots: state.showDots,
    showLabels: state.showLabels, showSheetGrid: state.showSheetGrid,
    layoutBoxes: state.layoutBoxes,
    customElements: state.customElements,
    checkedCorridors: state.checkedCorridors,
    plannedSourceName: state.plannedSourceName, plannedLines: state.plannedLines,
    flights: state.flights.map((f) => ({
      id: f.id, fileName: f.fileName, relativePath: f.relativePath, fromFolder: f.fromFolder,
      isManualFlight: !!f.isManualFlight, dateStr: f.dateStr, fixTag: f.fixTag, seq: f.seq,
      legendName: f.legendName, bsNote: f.bsNote || '', showInLegend: f.showInLegend !== false,
      eoStyle: f.eoStyle || null,
      sortKey: f.sortKey, color: f.color, enabled: f.enabled, points: f.points
    })),
    lineOverrides: state.lineOverrides, labelOverrides: state.labelOverrides,
    cloudLink: state.cloudFileId ? {
      profileId: state.cloudProfileId || '',
      profileUrl: state.cloudProfileUrl || '',
      rootFolderId: state.cloudRootFolderId || '',
      folderId: state.cloudFolderId || '',
      fileId: state.cloudFileId || '',
      fileName: state.cloudFileName || '',
      updatedAt: state.cloudUpdatedAt || '',
      syncedSig: state.cloudSyncedSig || ''
    } : null
  };
}

function syncAllInputsFromState() {
  const ps = state.pageSetup || defaultPageSetup();
  const pb = state.pageBorder || defaultPageBorder();
  document.getElementById('sel-paper-size').value = ps.size || 'A4';
  document.getElementById('custom-paper-row').classList.toggle('hidden', ps.size !== 'custom');
  document.getElementById('inp-custom-w').value = ps.customW || 297;
  document.getElementById('inp-custom-h').value = ps.customH || 210;
  document.getElementById('sel-custom-unit').value = ps.unit || 'mm';
  document.getElementById('chk-page-border').checked = !!pb.enabled;
  document.getElementById('page-border-fields').style.opacity = pb.enabled ? '1' : '0.45';
  document.getElementById('sel-pb-style').value = pb.style || 'solid';
  document.getElementById('inp-pb-color').value = /^#[0-9a-f]{6}$/i.test(pb.color || '') ? pb.color : '#0f172a';
  document.getElementById('rng-pb-width').value = pb.width ?? 1.5;
  document.getElementById('val-pb-width').textContent = String(pb.width ?? 1.5);
  document.getElementById('rng-pb-margin').value = pb.margin ?? 14;
  document.getElementById('val-pb-margin').textContent = String(pb.margin ?? 14);
  document.getElementById('sel-line-order').value = state.lineOrder;
  const selUtm = document.getElementById('sel-utm-zone');
  if (selUtm) selUtm.value = String(getActiveUtmZone());
  document.getElementById('chk-show-line-num').checked = state.showLineNumbers;
  document.getElementById('chk-show-all-eo-map').checked = !!state.showAllEoPoints;
  document.getElementById('chk-show-all-eo-lay').checked = !!state.showAllEoPoints;
  document.getElementById('sel-eo-source-map').value = state.eoPointsSource || 'stitched';
  document.getElementById('sel-eo-source-lay').value = state.eoPointsSource || 'stitched';
  document.getElementById('sel-map-rotation').value = String(state.mapRotation || 0);
  const fmPct = Math.round((state.frameMargin || 0.06) * 100);
  document.getElementById('rng-frame-margin').value = fmPct;
  document.getElementById('val-frame-margin').textContent = fmPct + '%';
  document.getElementById('chk-center-guides').checked = !!state.showCenterGuides;
  document.getElementById('chk-show-north').checked = state.showNorthArrow !== false;
  document.getElementById('inp-block-subtitle').value = state.blockSubtitle;
  document.getElementById('inp-full-title').value = state.fullTitle;
  document.getElementById('inp-legend-title').value = state.legendTitle;
  document.getElementById('inp-legend-note').value = state.legendNote;
  document.getElementById('sel-legend-cols').value = state.legendCols;
  document.getElementById('rng-legend-font').value = state.legendFontSize;
  document.getElementById('val-legend-font').textContent = state.legendFontSize;
  document.getElementById('sel-basemap').value = state.basemapStyle;
  document.getElementById('rng-basemap-opacity').value = Math.round(state.basemapOpacity * 100);
  document.getElementById('val-basemap-opacity').textContent = Math.round(state.basemapOpacity * 100) + '%';
  syncBasemapToggleButtons();
  const chkRefPolys = document.getElementById('chk-show-ref-polys');
  if (chkRefPolys) chkRefPolys.checked = state.showRefPolygons !== false;
  document.getElementById('rng-line-width').value = state.lineWidth;
  document.getElementById('val-line-width').textContent = state.lineWidth;
  state.labelSize = state.labelStyle.fontSize;
  state.labelColorByFlight = state.labelStyle.colorMode === 'flight';
  state.labelShowLeader = state.labelStyle.leaderEnabled !== false;
  document.getElementById('rng-label-size').value = Math.min(18, Math.max(8, state.labelStyle.fontSize));
  document.getElementById('val-label-size').textContent = state.labelStyle.fontSize;
  document.getElementById('chk-label-color').checked = state.labelColorByFlight;
  document.getElementById('chk-label-leader').checked = state.labelShowLeader;
  document.getElementById('chk-snap-shp').checked = state.snapToPlanned;
  document.getElementById('chk-show-unflown').checked = state.showUnflown;
  document.getElementById('chk-show-area').checked = state.showProjectArea;
  document.getElementById('chk-show-dots').checked = state.showDots;
  document.getElementById('chk-show-labels').checked = state.showLabels;
  document.getElementById('chk-show-grid').checked = state.showSheetGrid;
  updateShpStatusUI();
}

function loadProjectPayload(p, skipSave = false) {
  if (!p || p.type !== 'tgis-flight-index-v1') throw new Error('Invalid Flight Index project file');
  state.utmZone = Number(p.utmZone) === 48 ? 48 : (Number(p.utmZone) === 47 ? 47 : detectInitialUtmZone());
  state.lineOrder = p.lineOrder || 'auto';
  state.pageSetup = {
    ...defaultPageSetup(),
    ...(p.pageSetup || {}),
    orientation: (p.pageSetup && p.pageSetup.orientation) || (p.pageOrientation === 'portrait' ? 'portrait' : 'landscape')
  };
  state.pageOrientation = state.pageSetup.orientation === 'portrait' ? 'portrait' : 'landscape';
  state.pageBorder = { ...defaultPageBorder(), ...(p.pageBorder || {}) };
  state.mapRotation = Number(p.mapRotation) || 0;
  state.frameMargin = isFinite(p.frameMargin) ? p.frameMargin : 0.06;
  state.showNorthArrow = p.showNorthArrow !== false;
  state.showLineNumbers = p.showLineNumbers !== false;
  state.showAllEoPoints = !!p.showAllEoPoints;
  state.eoPointsSource = p.eoPointsSource === 'raw' ? 'raw' : 'stitched';
  state.eoPointStyle = { ...defaultEoPointStyle(), ...(p.eoPointStyle || {}) };
  const baseLs = defaultLabelStyle();
  if (p.labelStyle && typeof p.labelStyle === 'object') {
    state.labelStyle = { ...baseLs, ...p.labelStyle };
  } else {
    state.labelStyle = {
      ...baseLs,
      fontSize: isFinite(p.labelSize) ? p.labelSize : baseLs.fontSize,
      colorMode: p.labelColorByFlight ? 'flight' : 'solid',
      leaderEnabled: p.labelShowLeader !== false
    };
  }
  state.fullTitle = p.fullTitle || ''; state.titleManuallyEdited = !!p.titleManuallyEdited;
  state.blockSubtitle = p.blockSubtitle || ''; state.sheetsManuallyEdited = !!p.sheetsManuallyEdited;
  state.legendTitle = p.legendTitle || 'คำอธิบายสัญลักษณ์'; state.legendNote = p.legendNote ?? 'ทั้งหมดใช้ BS01';
  state.legendCols = p.legendCols || 'auto'; state.legendFontSize = Number(p.legendFontSize) || 12.5;
  state.basemapStyle = p.basemapStyle || 'esri_topo'; state.basemapOpacity = isFinite(p.basemapOpacity) ? p.basemapOpacity : 0.35;
  state.showBasemap = p.showBasemap !== undefined ? !!p.showBasemap : (state.basemapStyle !== 'none');
  state.showRefPolygons = p.showRefPolygons !== false;
  state.refPolygons = Array.isArray(p.refPolygons) ? p.refPolygons.map((rp, i) => normalizeRefPolygonLayer(rp, i)).filter((rp) => rp.features.length > 0) : [];
  state.lineWidth = isFinite(p.lineWidth) ? p.lineWidth : 2.4;
  state.labelSize = state.labelStyle.fontSize;
  state.labelColorByFlight = state.labelStyle.colorMode === 'flight';
  state.labelShowLeader = state.labelStyle.leaderEnabled !== false;
  state.snapToPlanned = p.snapToPlanned !== false; state.showUnflown = p.showUnflown !== false;
  state.showProjectArea = p.showProjectArea !== false; state.showDots = p.showDots !== false;
  state.showLabels = p.showLabels !== false; state.showSheetGrid = p.showSheetGrid !== false;
  state.layoutBoxes = p.layoutBoxes ? { ...defaultLayoutBoxes(state.pageOrientation, state.pageSetup), ...p.layoutBoxes } : defaultLayoutBoxes(state.pageOrientation, state.pageSetup);
  state.customElements = Array.isArray(p.customElements) ? p.customElements : [];
  state.selectedBox = '';
  state.checkedCorridors = p.checkedCorridors || {};
  state.plannedSourceName = p.plannedSourceName || ''; state.plannedLines = Array.isArray(p.plannedLines) ? p.plannedLines : [];
  state.flights = (p.flights || []).map((f) => ({ ...f, bsNote: f.bsNote || '', eoStyle: f.eoStyle || null, showInLegend: f.showInLegend !== false, strips: FI.segmentEoPoints(f.points || []) }));
  state.lineOverrides = p.lineOverrides || {}; state.labelOverrides = p.labelOverrides || {};
  if (p.cloudLink && p.cloudLink.fileId) {
    state.cloudProfileId = p.cloudLink.profileId || '';
    state.cloudProfileUrl = p.cloudLink.profileUrl || '';
    state.cloudRootFolderId = p.cloudLink.rootFolderId || '';
    state.cloudFolderId = p.cloudLink.folderId || '';
    state.cloudFileId = p.cloudLink.fileId || '';
    state.cloudFileName = p.cloudLink.fileName || '';
    state.cloudUpdatedAt = p.cloudLink.updatedAt || '';
    state.cloudSyncedSig = p.cloudLink.syncedSig || '';
  } else {
    state.cloudProfileId = '';
    state.cloudProfileUrl = '';
    state.cloudRootFolderId = '';
    state.cloudFolderId = '';
    state.cloudFileId = '';
    state.cloudFileName = '';
    state.cloudUpdatedAt = '';
    state.cloudSyncedSig = '';
  }
  state.selectedCorridorKey = ''; state.selectedLabelKey = ''; state.timelineOpen = false;
  state.mapCam = { zoom: 1, panX: 0, panY: 0 };
  undoStack.length = 0;
  updateUndoBtn();
  updateDynamicPrintStyle();

  syncAllInputsFromState();
  updateSheetsFromList(Array.isArray(p.selectedSheets) ? p.selectedSheets : [], false);
  recomputeAndRender(skipSave);
}
