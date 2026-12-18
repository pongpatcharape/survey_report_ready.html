/* ============================================================================
 * TGIS Flight Index Module 2/5 — Projection, Basemap, EO Canvas, Map Renderer & Viewport Pan/Pinch (js/flight/fi-map-renderer.js)
 * ============================================================================ */
'use strict';

// ------------------------------------------------------------------------
// Projection & Camera Math (with Layout Map Rotation support)
// ------------------------------------------------------------------------
function lonToMercX(lon) { return window.TGISBasemap.lonToMercX(lon); }
function latToMercY(lat) { return window.TGISBasemap.latToMercY(lat); }

function createMapTransform(extent, w, h, cam, rotationDeg = 0) {
  const [minLon, minLat, maxLon, maxLat] = extent;
  const mx0 = lonToMercX(minLon), mx1 = lonToMercX(maxLon);
  const my0 = latToMercY(maxLat), my1 = latToMercY(minLat);
  const spanX = Math.max(1e-7, mx1 - mx0);
  const spanY = Math.max(1e-7, my1 - my0);
  const rad = (Number(rotationDeg) || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotSpanX = spanX * Math.abs(cos) + spanY * Math.abs(sin);
  const rotSpanY = spanX * Math.abs(sin) + spanY * Math.abs(cos);
  const baseScale = Math.min(w / Math.max(1e-7, rotSpanX), h / Math.max(1e-7, rotSpanY));
  const cx = (mx0 + mx1) / 2, cy = (my0 + my1) / 2;
  const zoom = cam ? cam.zoom : 1;
  const panX = cam ? cam.panX : 0;
  const panY = cam ? cam.panY : 0;
  const scale = baseScale * zoom;
  const ox = w / 2 + panX;
  const oy = h / 2 + panY;
  return {
    w, h, scale, rotationDeg: Number(rotationDeg) || 0, rad, cos, sin,
    cx: cx - (panX * cos + panY * sin) / scale,
    cy: cy - (-panX * sin + panY * cos) / scale,
    project(lon, lat) {
      const dx = lonToMercX(lon) - cx;
      const dy = latToMercY(lat) - cy;
      const rx = dx * cos - dy * sin;
      const ry = dx * sin + dy * cos;
      return [ox + rx * scale, oy + ry * scale];
    },
    unproject(px, py) {
      const rx = (px - ox) / scale;
      const ry = (py - oy) / scale;
      const mx = cx + rx * cos + ry * sin;
      const my = cy - rx * sin + ry * cos;
      const n = Math.PI - 2 * Math.PI * my;
      return [mx * 360 - 180, (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))];
    }
  };
}

let lastMapRenderCam = { zoom: 1, panX: 0, panY: 0 };
let lastMapRenderTf = null;
let mapInteractRaf = 0;
let mapSettleTimer = null;

function getMapStageLayers() {
  return [
    document.getElementById('map-basemap-canvas'),
    document.getElementById('map-svg'),
    document.getElementById('map-eo-canvas'),
    document.getElementById('map-overlay-svg')
  ];
}

function clearMapInteractTransform() {
  if (mapInteractRaf) {
    cancelAnimationFrame(mapInteractRaf);
    mapInteractRaf = 0;
  }
  if (mapSettleTimer) {
    clearTimeout(mapSettleTimer);
    mapSettleTimer = null;
  }
  for (const el of getMapStageLayers()) {
    if (el) {
      el.style.transform = '';
      el.style.transformOrigin = '';
    }
  }
}

function applyMapInteractTransform() {
  const vp = document.getElementById('map-viewport');
  if (!vp) return;
  const w = vp.clientWidth || 800, h = vp.clientHeight || 600;
  const z0 = lastMapRenderCam.zoom || 1;
  const z1 = state.mapCam.zoom || 1;
  const ratio = z1 / z0;
  const tx = (w / 2 + state.mapCam.panX) - (w / 2 + lastMapRenderCam.panX) * ratio;
  const ty = (h / 2 + state.mapCam.panY) - (h / 2 + lastMapRenderCam.panY) * ratio;
  const tr = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${ratio.toFixed(5)})`;
  for (const el of getMapStageLayers()) {
    if (el) {
      el.style.transformOrigin = '0 0';
      el.style.transform = tr;
    }
  }
}

let mapZoomLabelEl = null;
let lastMapZoomLabelTxt = '';

function scheduleMapInteractFrame() {
  if (mapInteractRaf) return;
  mapInteractRaf = requestAnimationFrame(() => {
    mapInteractRaf = 0;
    applyMapInteractTransform();
    const zTxt = Math.round(state.mapCam.zoom * 100) + '%';
    if (zTxt !== lastMapZoomLabelTxt) {
      lastMapZoomLabelTxt = zTxt;
      if (!mapZoomLabelEl || !mapZoomLabelEl.isConnected) {
        mapZoomLabelEl = document.getElementById('map-zoom-label');
      }
      if (mapZoomLabelEl) mapZoomLabelEl.textContent = zTxt;
    }
  });
}

function scheduleMapSettleRender(delayMs = 110) {
  if (mapSettleTimer) clearTimeout(mapSettleTimer);
  mapSettleTimer = setTimeout(() => {
    mapSettleTimer = null;
    renderMapCanvas();
  }, delayMs);
}

function zoomMapAround(nextZoom, clientX, clientY, interactive = false) {
  const vp = document.getElementById('map-viewport');
  const rect = vp.getBoundingClientRect();
  const w = vp.clientWidth || 800, h = vp.clientHeight || 600;
  const sx = clientX !== undefined ? (clientX - rect.left) : w / 2;
  const sy = clientY !== undefined ? (clientY - rect.top) : h / 2;
  const clamped = Math.max(0.5, Math.min(8.0, nextZoom));
  const oldZ = state.mapCam.zoom;
  const ratio = clamped / oldZ;
  state.mapCam.panX = sx - w / 2 - (sx - w / 2 - state.mapCam.panX) * ratio;
  state.mapCam.panY = sy - h / 2 - (sy - h / 2 - state.mapCam.panY) * ratio;
  state.mapCam.zoom = clamped;
  document.getElementById('map-zoom-label').textContent = Math.round(clamped * 100) + '%';
  if (interactive) {
    scheduleMapInteractFrame();
    scheduleMapSettleRender(120);
  } else {
    renderMapCanvas();
  }
}

function resetMapCamera() {
  state.mapCam = { zoom: 1, panX: 0, panY: 0 };
  document.getElementById('map-zoom-label').textContent = '100%';
  renderMapCanvas();
}

function zoomMapToCorridor(corridorKey) {
  const c = state.corridors.find((x) => x.key === corridorKey);
  if (!c) return;
  const vp = document.getElementById('map-viewport');
  const w = vp.clientWidth || 800, h = vp.clientHeight || 600;
  let lon, lat;
  if (c.segments && c.segments.length) {
    const a = c.segments[0].startCoord, b = c.segments[c.segments.length - 1].endCoord;
    lon = (a[0] + b[0]) / 2; lat = (a[1] + b[1]) / 2;
  } else if (c.p0 && c.p1) {
    lon = (c.p0[0] + c.p1[0]) / 2; lat = (c.p0[1] + c.p1[1]) / 2;
  } else return;
  const tfBase = createMapTransform(state.extent, w, h, { zoom: 1, panX: 0, panY: 0 });
  const basePt = tfBase.project(lon, lat);
  const z = 2.6;
  state.mapCam = {
    zoom: z,
    panX: -(basePt[0] - w / 2) * z,
    panY: -(basePt[1] - h / 2) * z
  };
  document.getElementById('map-zoom-label').textContent = Math.round(z * 100) + '%';
  renderMapCanvas();
}

let layInteractRaf = 0;
function applyLayoutPaperTransform() {
  if (layInteractRaf) {
    cancelAnimationFrame(layInteractRaf);
    layInteractRaf = 0;
  }
  const layer = document.getElementById('paper-layer');
  if (layer) {
    layer.style.transform = `translate3d(${state.layCam.panX.toFixed(1)}px, ${state.layCam.panY.toFixed(1)}px, 0) scale(${state.layCam.zoom.toFixed(4)})`;
  }
  const lbl = document.getElementById('lay-zoom-label');
  if (lbl) lbl.textContent = Math.round(state.layCam.zoom * 100) + '%';
}

function scheduleLayoutPaperTransform() {
  if (layInteractRaf) return;
  layInteractRaf = requestAnimationFrame(() => {
    layInteractRaf = 0;
    const layer = document.getElementById('paper-layer');
    if (layer) {
      layer.style.transform = `translate3d(${state.layCam.panX.toFixed(1)}px, ${state.layCam.panY.toFixed(1)}px, 0) scale(${state.layCam.zoom.toFixed(4)})`;
    }
    const lbl = document.getElementById('lay-zoom-label');
    if (lbl) lbl.textContent = Math.round(state.layCam.zoom * 100) + '%';
  });
}

function fitLayoutPaper() {
  const vp = document.getElementById('layout-viewport');
  const vw = Math.max(300, vp.clientWidth), vh = Math.max(200, vp.clientHeight);
  const { w: sw, h: sh } = getSheetDims();
  const pad = 28;
  const z = Math.max(0.28, Math.min((vw - pad * 2) / sw, (vh - pad * 2) / sh, 1.2));
  state.layCam = { zoom: z, panX: (vw - sw * z) / 2, panY: (vh - sh * z) / 2 };
  applyLayoutPaperTransform();
}

function zoomLayoutAround(nextZoom, clientX, clientY) {
  const vp = document.getElementById('layout-viewport');
  const rect = vp.getBoundingClientRect();
  const sx = clientX !== undefined ? (clientX - rect.left) : rect.width / 2;
  const sy = clientY !== undefined ? (clientY - rect.top) : rect.height / 2;
  const clamped = Math.max(0.35, Math.min(4.0, nextZoom));
  const px = (sx - state.layCam.panX) / state.layCam.zoom;
  const py = (sy - state.layCam.panY) / state.layCam.zoom;
  state.layCam = { zoom: clamped, panX: sx - px * clamped, panY: sy - py * clamped };
  applyLayoutPaperTransform();
}

// ------------------------------------------------------------------------
// Basemap Tile Loader
// ------------------------------------------------------------------------
function getTileImage(url) {
  return sharedTileCache.getTile(url);
}

function drawBasemapToCanvas(ctx, tf, styleId, opacity, onTileReady) {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, tf.w, tf.h);
  if (!styleId || styleId === 'none' || opacity <= 0.01 || !window.TGISField) { ctx.restore(); return []; }
  const style = window.TGISField.getBasemapStyle(styleId);
  if (!style || !style.urls || !style.urls.length) { ctx.restore(); return []; }
  let z = Math.max(5, Math.min(style.maxZoom || 16, Math.round(Math.log2(tf.scale / 256))));
  const absC = Math.abs(tf.cos ?? 1), absS = Math.abs(tf.sin ?? 0);
  const halfW = (tf.w * absC + tf.h * absS) / 2;
  const halfH = (tf.w * absS + tf.h * absC) / 2;
  const mxMin = tf.cx - halfW / tf.scale, mxMax = tf.cx + halfW / tf.scale;
  const myMin = tf.cy - halfH / tf.scale, myMax = tf.cy + halfH / tf.scale;
  let n = Math.pow(2, z);
  let x0 = Math.floor(mxMin * n), x1 = Math.floor(mxMax * n);
  let y0 = Math.max(0, Math.floor(myMin * n)), y1 = Math.min(n - 1, Math.floor(myMax * n));
  while ((x1 - x0 + 1) * (y1 - y0 + 1) > 72 && z > 5) {
    z--; n = Math.pow(2, z);
    x0 = Math.floor(mxMin * n); x1 = Math.floor(mxMax * n);
    y0 = Math.max(0, Math.floor(myMin * n)); y1 = Math.min(n - 1, Math.floor(myMax * n));
  }
  if (tf.rad) {
    ctx.translate(tf.w / 2, tf.h / 2);
    ctx.rotate(tf.rad);
    ctx.translate(-tf.w / 2, -tf.h / 2);
  }
  const pending = [];
  ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
  for (const tpl of style.urls) {
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;
        const url = tpl.replace('{z}', z).replace('{x}', wx).replace('{y}', ty);
        const px = tf.w / 2 + (tx / n - tf.cx) * tf.scale;
        const py = tf.h / 2 + (ty / n - tf.cy) * tf.scale;
        const size = tf.scale / n;
        const entry = getTileImage(url);
        if (entry.loaded) ctx.drawImage(entry.img, px, py, size + 0.6, size + 0.6);
        else if (!entry.failed) {
          pending.push(entry.promise);
          if (onTileReady && entry.listeners) entry.listeners.add(onTileReady);
        }
      }
    }
  }
  ctx.restore();
  return pending;
}

// ------------------------------------------------------------------------
// 60fps Canvas All EO Points Renderer (Stitched / All Raw + 3-Tier Style Cascade)
// ------------------------------------------------------------------------
function drawAllEoPointsToCanvas(ctx, tf, opts = {}) {
  const scaleMult = opts.scaleMult || 1;
  const soloId = opts.soloFlightId || '';
  const snapToPlanned = opts.snapToPlanned !== false;
  if (!state.showAllEoPoints) return 0;

  const flMap = new Map(state.flights.map((f) => [f.id, f]));
  const batches = new Map(); // styleKey -> { style, coords: [x,y,x,y,...] }
  const margin = 24 * scaleMult;
  const maxW = tf.w + margin, maxH = tf.h + margin;
  let totalDrawn = 0;

  const addPoint = (lon, lat, fl, corridorKey, dimmed) => {
    const p = tf.project(lon, lat);
    if (p[0] < -margin || p[0] > maxW || p[1] < -margin || p[1] > maxH) return;
    const st = resolveEoPointStyle(fl, corridorKey);
    const alpha = dimmed ? Math.min(0.14, st.opacity * 0.2) : st.opacity;
    const r = st.radius * scaleMult;
    const sw = st.strokeWidth * scaleMult;
    const key = `${r.toFixed(2)}|${st.fill}|${st.strokeColor}|${sw.toFixed(2)}|${alpha.toFixed(2)}`;
    let batch = batches.get(key);
    if (!batch) {
      batch = { r, fill: st.fill, strokeColor: st.strokeColor, sw, alpha, coords: [] };
      batches.set(key, batch);
    }
    batch.coords.push(p[0], p[1]);
    totalDrawn++;
  };

  if (state.eoPointsSource === 'raw') {
    // Optional corridor lookup if any corridor has a per-line eoStyle override
    const hasLineEoOv = state.corridors.some((c) => state.lineOverrides[c.key] && state.lineOverrides[c.key].eoStyle);
    let ptToCorridor = null;
    if (hasLineEoOv) {
      ptToCorridor = new Map();
      for (const c of state.corridors) {
        if (!(state.lineOverrides[c.key] && state.lineOverrides[c.key].eoStyle)) continue;
        for (const cand of (c.candidates || [])) {
          for (const pt of (cand.ptsOrdered || [])) ptToCorridor.set(pt, c.key);
        }
      }
    }
    for (const fl of state.flights) {
      if (fl.enabled === false) continue;
      const dimmed = !!(soloId && fl.id !== soloId);
      for (const pt of (fl.points || [])) {
        const cKey = ptToCorridor ? (ptToCorridor.get(pt) || '') : '';
        addPoint(pt.lon, pt.lat, fl, cKey, dimmed);
      }
    }
  } else {
    // Stitched: only EO points actually used inside final stitched segments
    for (const c of state.corridors) {
      const canSnap = !!(snapToPlanned && c.p0 && c.p1);
      for (const seg of (c.segments || [])) {
        const fl = flMap.get(seg.flightId) || null;
        const dimmed = !!(soloId && seg.flightId !== soloId);
        if (seg.isManual) {
          if (seg.startCoord) addPoint(seg.startCoord[0], seg.startCoord[1], fl, c.key, dimmed);
          if (seg.endCoord) addPoint(seg.endCoord[0], seg.endCoord[1], fl, c.key, dimmed);
          continue;
        }
        const pts = seg.ptsOrdered || [];
        const i0 = Math.max(0, seg.startIdx || 0);
        const i1 = Math.min(pts.length - 1, isFinite(seg.endIdx) ? seg.endIdx : pts.length - 1);
        for (let k = i0; k <= i1; k++) {
          const pt = pts[k];
          if (canSnap) {
            const pr = FI.pointToLineProjection(pt.lon, pt.lat, c.p0, c.p1);
            addPoint(pr.lon, pr.lat, fl, c.key, dimmed);
          } else {
            addPoint(pt.lon, pt.lat, fl, c.key, dimmed);
          }
        }
      }
    }
  }

  if (!totalDrawn) return 0;
  ctx.save();
  for (const b of batches.values()) {
    ctx.globalAlpha = b.alpha;
    ctx.fillStyle = b.fill;
    ctx.beginPath();
    const arr = b.coords;
    const r = b.r;
    const twoPi = Math.PI * 2;
    for (let i = 0; i < arr.length; i += 2) {
      const x = arr[i], y = arr[i + 1];
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, twoPi);
    }
    ctx.fill();
    if (b.sw > 0.05) {
      ctx.strokeStyle = b.strokeColor;
      ctx.lineWidth = b.sw;
      ctx.stroke();
    }
  }
  ctx.restore();
  return totalDrawn;
}

function svgEl(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
  return el;
}


// ------------------------------------------------------------------------
// WORKSPACE 1 RENDERER: Full-Bleed Interactive Map Canvas
// ------------------------------------------------------------------------
let mapTileRedrawPending = false;
let mapCanvasRaf = 0;

function renderMapBasemapOnly() {
  if (state.mode !== 'map') return;
  const vp = document.getElementById('map-viewport');
  if (!vp) return;
  const w = vp.clientWidth || 800, h = vp.clientHeight || 600;
  const tf = lastMapRenderTf || createMapTransform(state.extent, w, h, state.mapCam);
  const canvas = document.getElementById('map-basemap-canvas');
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(w * dpr), targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBasemapToCanvas(ctx, tf, getEffectiveBasemapStyle(), state.basemapOpacity, scheduleMapTileRedraw);
}

function getRefPolyDashSvg(style) {
  if (style === 'dashed') return '7 4';
  if (style === 'dotted') return '2 3';
  return '';
}

function getRefPolyDashCanvas(style, sc) {
  if (style === 'dashed') return [7 * sc, 4 * sc];
  if (style === 'dotted') return [2 * sc, 3 * sc];
  return [];
}

function resolveRefPolyFeatureLabel(feat, lyr) {
  if (!feat || !feat.props) return '';
  if (lyr.labelField && feat.props[lyr.labelField] !== undefined && feat.props[lyr.labelField] !== '') {
    return String(feat.props[lyr.labelField]);
  }
  const vals = Object.values(feat.props);
  return vals.length ? String(vals[0]) : '';
}

function appendRefPolygonsToSvg(svg, tf, forLayout = false) {
  if (state.showRefPolygons === false || !Array.isArray(state.refPolygons) || !state.refPolygons.length) return;
  const gRoot = svgEl('g', { class: 'ref-poly-layer', 'pointer-events': 'none' });
  for (const lyr of state.refPolygons) {
    if (!lyr || lyr.visible === false) continue;
    if (forLayout && lyr.showOnLayout === false) continue;
    const strokeColor = sanitizeCssColor(lyr.strokeColor, '#7c3aed');
    const fillColor = sanitizeCssColor(lyr.fillColor, strokeColor);
    const fillOp = Math.max(0, Math.min(0.75, Number(lyr.fillOpacity) || 0));
    const sw = Math.max(0.4, Math.min(6, Number(lyr.strokeWidth) || 1.5));
    const dash = getRefPolyDashSvg(lyr.strokeDash);
    const gLyr = svgEl('g', { 'data-ref-poly-id': lyr.id });
    for (const feat of (lyr.features || [])) {
      let d = '';
      for (const poly of (feat.polygons || [])) {
        for (const ring of poly) {
          if (!ring || ring.length < 3) continue;
          for (let i = 0; i < ring.length; i++) {
            const p = tf.project(ring[i][0], ring[i][1]);
            d += (i === 0 ? 'M' : 'L') + p[0].toFixed(1) + ',' + p[1].toFixed(1);
          }
          d += 'Z';
        }
      }
      if (!d) continue;
      const attrs = {
        d,
        fill: fillOp > 0.005 ? fillColor : 'none',
        'fill-opacity': fillOp > 0.005 ? fillOp.toFixed(2) : '0',
        'fill-rule': 'evenodd',
        stroke: strokeColor,
        'stroke-width': sw.toFixed(1),
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round'
      };
      if (dash) attrs['stroke-dasharray'] = dash;
      gLyr.appendChild(svgEl('path', attrs));
    }
    gRoot.appendChild(gLyr);
  }
  if (gRoot.childNodes.length) svg.appendChild(gRoot);
}

function appendRefPolygonLabelsToSvg(ovSvg, tf, forLayout = false) {
  if (state.showRefPolygons === false || !Array.isArray(state.refPolygons) || !state.refPolygons.length) return;
  const gRoot = svgEl('g', { class: 'ref-poly-labels-layer', 'pointer-events': 'none' });
  const fontFam = REPORT_FONT;
  for (const lyr of state.refPolygons) {
    if (!lyr || lyr.visible === false || !lyr.showLabels) continue;
    if (forLayout && lyr.showOnLayout === false) continue;
    const fs = Math.max(7, Math.min(26, Number(lyr.labelSize) || 11));
    const fw = lyr.labelBold === false ? '500' : '700';
    const col = sanitizeCssColor(lyr.labelColor, '#1e293b');
    const haloW = Math.max(2.2, fs * 0.28).toFixed(1);
    for (const feat of (lyr.features || [])) {
      if (!feat.labelPoint || feat.labelPoint.length < 2) continue;
      const txt = resolveRefPolyFeatureLabel(feat, lyr);
      if (!txt) continue;
      const p = tf.project(feat.labelPoint[0], feat.labelPoint[1]);
      if (p[0] < -60 || p[0] > tf.w + 60 || p[1] < -40 || p[1] > tf.h + 40) continue;
      const halo = svgEl('text', {
        x: p[0].toFixed(1), y: p[1].toFixed(1),
        'text-anchor': 'middle', 'dominant-baseline': 'central',
        'font-size': fs, 'font-weight': fw, 'font-family': fontFam,
        stroke: '#ffffff', 'stroke-width': haloW, 'stroke-linejoin': 'round', fill: '#ffffff'
      });
      halo.textContent = txt;
      gRoot.appendChild(halo);
      const fg = svgEl('text', {
        x: p[0].toFixed(1), y: p[1].toFixed(1),
        'text-anchor': 'middle', 'dominant-baseline': 'central',
        'font-size': fs, 'font-weight': fw, 'font-family': fontFam,
        fill: col
      });
      fg.textContent = txt;
      gRoot.appendChild(fg);
    }
  }
  if (gRoot.childNodes.length) ovSvg.appendChild(gRoot);
}

function drawRefPolygonsToCanvas(ctx, tf, sc, forLayout = true) {
  if (state.showRefPolygons === false || !Array.isArray(state.refPolygons) || !state.refPolygons.length) return;
  for (const lyr of state.refPolygons) {
    if (!lyr || lyr.visible === false) continue;
    if (forLayout && lyr.showOnLayout === false) continue;
    const strokeColor = sanitizeCssColor(lyr.strokeColor, '#7c3aed');
    const fillColor = sanitizeCssColor(lyr.fillColor, strokeColor);
    const fillOp = Math.max(0, Math.min(0.75, Number(lyr.fillOpacity) || 0));
    const sw = Math.max(0.4, Math.min(6, Number(lyr.strokeWidth) || 1.5)) * sc;
    const dash = getRefPolyDashCanvas(lyr.strokeDash, sc);
    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = sw;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (dash.length) ctx.setLineDash(dash);
    for (const feat of (lyr.features || [])) {
      ctx.beginPath();
      let hasPath = false;
      for (const poly of (feat.polygons || [])) {
        for (const ring of poly) {
          if (!ring || ring.length < 3) continue;
          for (let i = 0; i < ring.length; i++) {
            const p = tf.project(ring[i][0], ring[i][1]);
            if (i === 0) ctx.moveTo(p[0], p[1]);
            else ctx.lineTo(p[0], p[1]);
          }
          ctx.closePath();
          hasPath = true;
        }
      }
      if (!hasPath) continue;
      if (fillOp > 0.005) {
        ctx.save();
        ctx.globalAlpha = fillOp;
        ctx.fillStyle = fillColor;
        ctx.fill('evenodd');
        ctx.restore();
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawRefPolygonLabelsToCanvas(ctx, tf, sc, forLayout = true) {
  if (state.showRefPolygons === false || !Array.isArray(state.refPolygons) || !state.refPolygons.length) return;
  for (const lyr of state.refPolygons) {
    if (!lyr || lyr.visible === false || !lyr.showLabels) continue;
    if (forLayout && lyr.showOnLayout === false) continue;
    const fs = Math.max(7, Math.min(26, Number(lyr.labelSize) || 11)) * sc;
    const fw = lyr.labelBold === false ? '500' : '700';
    const col = sanitizeCssColor(lyr.labelColor, '#1e293b');
    const haloW = Math.max(2.2 * sc, fs * 0.28);
    ctx.save();
    ctx.font = `${fw} ${fs.toFixed(1)}px ${REPORT_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const feat of (lyr.features || [])) {
      if (!feat.labelPoint || feat.labelPoint.length < 2) continue;
      const txt = resolveRefPolyFeatureLabel(feat, lyr);
      if (!txt) continue;
      const p = tf.project(feat.labelPoint[0], feat.labelPoint[1]);
      if (p[0] < -80 * sc || p[0] > tf.w + 80 * sc || p[1] < -50 * sc || p[1] > tf.h + 50 * sc) continue;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = haloW;
      ctx.strokeText(txt, p[0], p[1]);
      ctx.fillStyle = col;
      ctx.fillText(txt, p[0], p[1]);
    }
    ctx.restore();
  }
}

function scheduleMapTileRedraw() {
  if (mapTileRedrawPending || state.mode !== 'map') return;
  mapTileRedrawPending = true;
  requestAnimationFrame(() => { mapTileRedrawPending = false; renderMapBasemapOnly(); });
}

function scheduleMapCanvasRender() {
  if (mapCanvasRaf) return;
  mapCanvasRaf = requestAnimationFrame(() => {
    mapCanvasRaf = 0;
    renderMapCanvas();
  });
}

function pointToSegDistPx(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function computeSafeHitWidth(corridors, tf) {
  if (!corridors || corridors.length < 2) return 14;
  const coords = [];
  for (const c of corridors) {
    const a = (c.segments && c.segments.length) ? c.segments[0].startCoord : c.p0;
    const b = (c.segments && c.segments.length) ? c.segments[c.segments.length - 1].endCoord : c.p1;
    if (!a || !b) continue;
    const p0 = tf.project(a[0], a[1]), p1 = tf.project(b[0], b[1]);
    coords.push(state.axis === 'NS' ? (p0[0] + p1[0]) / 2 : (p0[1] + p1[1]) / 2);
  }
  if (coords.length < 2) return 14;
  coords.sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < coords.length; i++) {
    const d = coords[i] - coords[i - 1];
    if (d > 1.5 && d < minGap) minGap = d;
  }
  if (!isFinite(minGap)) return 14;
  return Math.max(5, Math.min(14, Math.floor(minGap * 0.72)));
}

function findClosestCorridorAtClient(clientX, clientY, tf, fallbackKey) {
  const vp = document.getElementById('map-viewport');
  const rect = vp.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  let bestKey = fallbackKey || '';
  let bestDist = Infinity;
  for (const c of state.corridors) {
    let d = Infinity;
    if (c.segments && c.segments.length) {
      for (const seg of c.segments) {
        if (!seg.coords || seg.coords.length < 2) continue;
        for (let i = 1; i < seg.coords.length; i++) {
          const p0 = tf.project(seg.coords[i - 1][0], seg.coords[i - 1][1]);
          const p1 = tf.project(seg.coords[i][0], seg.coords[i][1]);
          const sd = pointToSegDistPx(px, py, p0[0], p0[1], p1[0], p1[1]);
          if (sd < d) d = sd;
        }
      }
    }
    if (state.showUnflown && c.source === 'shp' && c.p0 && c.p1) {
      const p0 = tf.project(c.p0[0], c.p0[1]);
      const p1 = tf.project(c.p1[0], c.p1[1]);
      const sd = pointToSegDistPx(px, py, p0[0], p0[1], p1[0], p1[1]);
      if (sd < d) d = sd;
    }
    if (state.showGapsOverlay && !state.soloFlightId && !state.checkedCorridors[c.key] && c.gaps && c.gaps.length) {
      for (const g of c.gaps) {
        const p0 = tf.project(g.startCoord[0], g.startCoord[1]);
        const p1 = tf.project(g.endCoord[0], g.endCoord[1]);
        const sd = pointToSegDistPx(px, py, p0[0], p0[1], p1[0], p1[1]);
        if (sd < d) d = sd;
      }
    }
    if (d < bestDist) { bestDist = d; bestKey = c.key; }
  }
  return bestDist <= 22 ? bestKey : (fallbackKey || '');
}

function renderMapCanvas() {
  clearMapInteractTransform();
  const vp = document.getElementById('map-viewport');
  const w = vp.clientWidth || 800, h = vp.clientHeight || 600;
  const tf = createMapTransform(state.extent, w, h, state.mapCam);
  lastMapRenderCam = { zoom: state.mapCam.zoom, panX: state.mapCam.panX, panY: state.mapCam.panY };
  lastMapRenderTf = tf;

  const canvas = document.getElementById('map-basemap-canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(w * dpr), targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBasemapToCanvas(ctx, tf, getEffectiveBasemapStyle(), state.basemapOpacity, scheduleMapTileRedraw);

  const svg = document.getElementById('map-svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.replaceChildren();
  appendRefPolygonsToSvg(svg, tf, false);

  const soloId = state.soloFlightId;
  const hitW = computeSafeHitWidth(state.corridors, tf);
  if (!svg._tgisDelegatedClick) {
    svg._tgisDelegatedClick = true;
    svg.addEventListener('click', (ev) => {
      if (mapJustPanned) return;
      const eoDot = ev.target && ev.target.closest && ev.target.closest('[data-eo-pick="1"]');
      if (eoDot) {
        ev.stopPropagation();
        pickNearestEoPointAtClient(ev.clientX, ev.clientY);
        return;
      }
      const lineNum = ev.target && ev.target.closest && ev.target.closest('[data-line-num-key]');
      if (lineNum) {
        if (state.drawMode || state.pickMode) return;
        ev.stopPropagation();
        selectCorridor(lineNum.getAttribute('data-line-num-key'), true, true);
        return;
      }
      const hitEl = ev.target && ev.target.closest && ev.target.closest('[data-corridor-key]');
      if (hitEl) {
        if (state.drawMode || state.pickMode) return;
        ev.stopPropagation();
        const fallbackKey = hitEl.getAttribute('data-corridor-key');
        const exactKey = lastMapRenderTf
          ? findClosestCorridorAtClient(ev.clientX, ev.clientY, lastMapRenderTf, fallbackKey)
          : fallbackKey;
        if (exactKey) selectCorridor(exactKey, true, true);
      }
    });
  }

  // 1) Unflown SHP Lines
  if (state.showUnflown && state.corridors.length) {
    const g = svgEl('g');
    for (const c of state.corridors) {
      if (c.source !== 'shp' || !c.p0 || !c.p1) continue;
      const a = tf.project(c.p0[0], c.p0[1]), b = tf.project(c.p1[0], c.p1[1]);
      if (c.key === state.selectedCorridorKey && !c.segments.length) {
        g.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: 'rgba(29,78,216,0.28)', 'stroke-width': 8, 'stroke-linecap': 'round' }));
      }
      g.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: '#cbd5e1', 'stroke-width': 1.1, 'stroke-dasharray': '5 4', opacity: c.segments.length ? 0.4 : 0.85 }));
      if (!c.segments.length) {
        g.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), class: 'seg-hit', 'stroke-width': hitW, 'data-corridor-key': c.key }));
      }
    }
    svg.appendChild(g);
  }

  // 2) ProjectArea Black Boundary
  if (state.showProjectArea && state.projectArea && state.projectArea.outerEdges.length) {
    const g = svgEl('g');
    for (const edge of state.projectArea.outerEdges) {
      const a = tf.project(edge[0][0], edge[0][1]), b = tf.project(edge[1][0], edge[1][1]);
      g.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: '#0f172a', 'stroke-width': 1.8, 'stroke-linecap': 'square' }));
    }
    svg.appendChild(g);
  }

  // 3) Colored Flight Segments
  const gLines = svgEl('g');
  for (const c of state.corridors) {
    const isSel = c.key === state.selectedCorridorKey;
    for (const seg of (c.segments || [])) {
      if (!seg.coords || seg.coords.length < 2) continue;
      const ptsStr = seg.coords.map((pt) => { const p = tf.project(pt[0], pt[1]); return `${p[0].toFixed(1)},${p[1].toFixed(1)}`; }).join(' ');
      const dimmed = soloId && seg.flightId !== soloId;
      if (isSel) {
        const isPickingSeg = !!(state.pickMode && state.pickMode.corridorKey === c.key && state.pickMode.segKey === seg.segKey);
        gLines.appendChild(svgEl('polyline', {
          points: ptsStr, fill: 'none',
          stroke: isPickingSeg ? 'rgba(245,158,11,0.38)' : 'rgba(29,78,216,0.24)',
          'stroke-width': (state.lineWidth + (isPickingSeg ? 9 : 7)).toFixed(1),
          'stroke-linecap': 'round'
        }));
      }
      gLines.appendChild(svgEl('polyline', { points: ptsStr, fill: 'none', stroke: seg.color, 'stroke-width': (dimmed ? state.lineWidth * 0.75 : state.lineWidth).toFixed(1), 'stroke-linecap': 'round', opacity: dimmed ? 0.14 : 1 }));
      gLines.appendChild(svgEl('polyline', { points: ptsStr, class: 'seg-hit', 'stroke-width': hitW, 'data-corridor-key': c.key }));
    }
  }
  svg.appendChild(gLines);

  // 4) Gap Overlay (Map QA Mode only)
  if (state.showGapsOverlay && !soloId) {
    const gGaps = svgEl('g');
    for (const c of state.corridors) {
      if (state.checkedCorridors[c.key]) continue;
      for (const g of (c.gaps || [])) {
        const a = tf.project(g.startCoord[0], g.startCoord[1]), b = tf.project(g.endCoord[0], g.endCoord[1]);
        gGaps.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: '#dc2626', 'stroke-width': 2.8, 'stroke-dasharray': '7 5', opacity: 0.76 }));
        const hit = svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), class: 'gap-hit', 'stroke-width': hitW, 'data-corridor-key': c.key });
        const t = svgEl('title'); t.textContent = g.label; hit.appendChild(t);
        gGaps.appendChild(hit);
      }
    }
    svg.appendChild(gGaps);
  }

  // 6) Draw mode first point marker
  if (state.drawMode && state.drawMode.startCoord) {
    const p = tf.project(state.drawMode.startCoord[0], state.drawMode.startCoord[1]);
    const fl = state.flights.find((f) => f.id === state.drawMode.flightId);
    svg.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 6, fill: fl ? fl.color : '#1d4ed8', stroke: '#fff', 'stroke-width': 2 }));
  }

  // 7) All EO Points on dedicated 60fps Canvas (strictly ABOVE flight lines, BELOW endpoints & labels!)
  const eoCanvas = document.getElementById('map-eo-canvas');
  if (eoCanvas.width !== targetW || eoCanvas.height !== targetH) {
    eoCanvas.width = targetW;
    eoCanvas.height = targetH;
  }
  const eoCtx = eoCanvas.getContext('2d');
  eoCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  eoCtx.clearRect(0, 0, w, h);
  drawAllEoPointsToCanvas(eoCtx, tf, { scaleMult: 1, soloFlightId: soloId, snapToPlanned: state.snapToPlanned });

  // Overlay SVG (Endpoint Markers & Labels sit cleanly ABOVE EO Points!)
  const ovSvg = document.getElementById('map-overlay-svg');
  ovSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  ovSvg.replaceChildren();

  // 8) Endpoint Markers
  if (state.showDots) {
    const gDots = svgEl('g');
    for (const c of state.corridors) {
      for (const seg of (c.segments || [])) {
        const dimmed = soloId && seg.flightId !== soloId;
        const ends = [seg.startCoord];
        if (seg.photoCount > 1 || seg.endPt.name !== seg.startPt.name || seg.isManual) ends.push(seg.endCoord);
        for (const coord of ends) {
          const p = tf.project(coord[0], coord[1]);
          gDots.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 3.6, fill: '#fff', stroke: '#0f172a', 'stroke-width': 1.1, opacity: dimmed ? 0.14 : 1 }));
          gDots.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 1.1, fill: '#0f172a', opacity: dimmed ? 0.14 : 1 }));
        }
      }
    }
    ovSvg.appendChild(gDots);
  }

  // 8b) Reference Polygon Labels (sit cleanly above EO points & below endpoint labels)
  appendRefPolygonLabelsToSvg(ovSvg, tf, false);

  // 9) Crisp Endpoint Labels (using Label Properties Pro + Per-Label Overrides)
  const mapLabels = FI.computeEndpointLabels(state.corridors, (lon, lat) => tf.project(lon, lat), state.labelOverrides, { fontSize: state.labelStyle.fontSize * 0.84 });
  if (state.showLabels) {
    const gL = svgEl('g', { 'pointer-events': 'none' });
    const segFl = new Map();
    for (const c of state.corridors) for (const s of c.segments) segFl.set(`${c.key}::${s.segIndex}`, s.flightId);
    for (const lbl of mapLabels) {
      if (lbl.hidden) continue;
      const dimmed = soloId && segFl.get(`${lbl.corridorKey}::${lbl.segIndex}`) !== soloId;
      const lx = lbl.px + lbl.dx, ly = lbl.py + lbl.dy;
      const anchor = lbl.align === 'start' ? 'start' : (lbl.align === 'end' ? 'end' : 'middle');
      const rp = resolveLabelRenderProps(lbl);
      const rotAttr = rp.angle ? { transform: `rotate(${rp.angle} ${lx.toFixed(1)} ${ly.toFixed(1)})` } : {};
      if (rp.haloEnabled && rp.haloWidth > 0) {
        const halo = svgEl('text', {
          x: lx.toFixed(1), y: ly.toFixed(1), 'text-anchor': anchor,
          'font-size': rp.fontSize, 'font-weight': rp.fontWeight, 'font-style': rp.fontStyle,
          'font-family': rp.fontFamily, stroke: rp.haloColor, 'stroke-width': rp.haloWidth,
          'stroke-linejoin': 'round', fill: rp.haloColor, opacity: dimmed ? 0.12 : 1, ...rotAttr
        });
        halo.textContent = lbl.text;
        gL.appendChild(halo);
      }
      const fg = svgEl('text', {
        x: lx.toFixed(1), y: ly.toFixed(1), 'text-anchor': anchor,
        'font-size': rp.fontSize, 'font-weight': rp.fontWeight, 'font-style': rp.fontStyle,
        'font-family': rp.fontFamily, fill: rp.fillColor, opacity: dimmed ? 0.12 : 1, ...rotAttr
      });
      fg.textContent = lbl.text;
      gL.appendChild(fg);
    }
    ovSvg.appendChild(gL);
  }

  // 10) Preview-Only Line # Badges (Map Mode only — reflects Line Sort Order live!)
  if (state.showLineNumbers && state.corridors.length) {
    const gNum = svgEl('g', { class: 'line-num-layer' });
    for (const c of state.corridors) {
      const cStart = (c.segments && c.segments.length) ? c.segments[0].startCoord : c.p0;
      const cEnd = (c.segments && c.segments.length) ? c.segments[c.segments.length - 1].endCoord : c.p1;
      if (!cStart || !cEnd) continue;
      const p0 = tf.project(cStart[0], cStart[1]);
      const p1 = tf.project(cEnd[0], cEnd[1]);
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const len = Math.hypot(dx, dy) || 1;
      const bx = p0[0] - (dx / len) * 18;
      const by = p0[1] - (dy / len) * 18;
      const txtStr = String(c.index);
      const pillW = Math.max(17, txtStr.length * 6.5 + 8);
      const pillH = 15;
      const isSel = c.key === state.selectedCorridorKey;
      const grp = svgEl('g', { style: 'cursor:pointer;', 'data-line-num': txtStr, 'data-line-num-key': c.key });
      grp.appendChild(svgEl('rect', {
        x: (bx - pillW / 2).toFixed(1), y: (by - pillH / 2).toFixed(1),
        width: pillW.toFixed(1), height: pillH, rx: 4,
        fill: isSel ? '#1d4ed8' : '#0f172a', opacity: isSel ? 1 : 0.84
      }));
      const t = svgEl('text', {
        x: bx.toFixed(1), y: (by + 3.4).toFixed(1),
        'text-anchor': 'middle', 'font-size': 9.5, 'font-weight': '700',
        'font-family': 'Inter, sans-serif', fill: '#ffffff'
      });
      t.textContent = txtStr;
      grp.appendChild(t);
      gNum.appendChild(grp);
    }
    svg.appendChild(gNum);
  }

  // 11) Raw EO Dots for selected corridor / Pick EO mode (ALWAYS topmost in #map-svg!)
  const isEoPicking = !!(state.pickMode && !state.pickMode.isManual);
  const eoCorKey = isEoPicking ? state.pickMode.corridorKey : state.selectedCorridorKey;
  if (eoCorKey && (state.showEoDotsOnSelected || isEoPicking)) {
    const selCor = state.corridors.find((c) => c.key === eoCorKey);
    if (selCor) {
      const gEo = svgEl('g', isEoPicking ? {} : { 'pointer-events': 'none' });
      const targetCandId = isEoPicking ? state.pickMode.candId : null;
      const activeSeg = isEoPicking ? selCor.segments.find((s) => s.segKey === state.pickMode.segKey) : null;
      const flMap = new Map(state.flights.map((f) => [f.id, f]));
      for (const cand of selCor.candidates) {
        if (targetCandId && cand.candId !== targetCandId) continue;
        if (!isEoPicking && soloId && cand.flightId !== soloId) continue;
        const fl = flMap.get(cand.flightId);
        const col = fl ? fl.color : '#1d4ed8';
        for (let idx = 0; idx < cand.ptsOrdered.length; idx++) {
          const pt = cand.ptsOrdered[idx];
          const xy = (state.snapToPlanned && selCor.p0 && selCor.p1)
            ? (() => { const pr = FI.pointToLineProjection(pt.lon, pt.lat, selCor.p0, selCor.p1); return tf.project(pr.lon, pr.lat); })()
            : tf.project(pt.lon, pt.lat);
          const isCurStart = !!(activeSeg && !activeSeg.isManual && idx === activeSeg.startIdx);
          const isCurEnd = !!(activeSeg && !activeSeg.isManual && idx === activeSeg.endIdx);
          const isActiveTarget = (state.pickMode && state.pickMode.end === 'start' && isCurStart) || (state.pickMode && state.pickMode.end === 'end' && isCurEnd);
          const dot = svgEl('circle', {
            cx: xy[0].toFixed(1), cy: xy[1].toFixed(1),
            r: isEoPicking ? (isActiveTarget ? 6.2 : ((isCurStart || isCurEnd) ? 5.2 : 4.4)) : 2.6,
            fill: isEoPicking ? (isActiveTarget ? '#f59e0b' : '#ffffff') : col,
            stroke: isEoPicking ? (isActiveTarget ? '#0f172a' : col) : '#ffffff',
            'stroke-width': isEoPicking ? (isActiveTarget ? 2.2 : 1.8) : 0.8,
            opacity: isEoPicking ? 1 : 0.78,
            class: isEoPicking ? 'eo-pick-dot' : '',
            ...(isEoPicking ? { 'data-eo-pick': '1' } : {})
          });
          const tEl = svgEl('title');
          tEl.textContent = `${pt.name} (#${idx + 1}/${cand.ptsOrdered.length} · ${fl ? fl.legendName : ''})`;
          dot.appendChild(tEl);
          gEo.appendChild(dot);
        }
      }
      svg.appendChild(gEo);
    }
  }
}


// ------------------------------------------------------------------------
// Map Draw / Pick / Unselect Interactions
// ------------------------------------------------------------------------
function clientToMainMapCoord(clientX, clientY) {
  const vp = document.getElementById('map-viewport');
  const rect = vp.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  return createMapTransform(state.extent, vp.clientWidth || 800, vp.clientHeight || 600, state.mapCam).unproject(px, py);
}

function findNearestCorridor(lon, lat) {
  let best = null, bestD = Infinity;
  for (const c of state.corridors) {
    if (!c.p0 || !c.p1) continue;
    const pr = FI.pointToLineProjection(lon, lat, c.p0, c.p1);
    if (pr.perpM < bestD) { bestD = pr.perpM; best = c; }
  }
  return bestD < 650 ? best : null;
}

function startDrawMode() {
  let flId = document.getElementById('sel-draw-flight').value;
  if (!flId) flId = addManualFlight().id;
  cancelInteractiveModes(false);
  // Do NOT pre-lock to previously selected corridor: first click picks the line the user actually clicks!
  state.drawMode = { flightId: flId, corridorKey: '', startCoord: null };
  document.getElementById('map-viewport').classList.add('draw-cursor');
  document.getElementById('stage-banner-text').textContent = 'Draw mode: Click start point on target line (drag to pan)';
  document.getElementById('stage-banner').classList.remove('hidden');
  renderMapCanvas();
}

function handleMapDrawClick(ev) {
  const ll = clientToMainMapCoord(ev.clientX, ev.clientY);
  const dm = state.drawMode;
  let targetCor = null;
  let snapped = [ll[0], ll[1]];

  if (!dm.startCoord) {
    // First click: pick the corridor closest to where the user actually clicked
    targetCor = findNearestCorridor(ll[0], ll[1]);
    if (targetCor && targetCor.p0 && targetCor.p1) {
      const pr = FI.pointToLineProjection(ll[0], ll[1], targetCor.p0, targetCor.p1);
      if (pr.perpM < 650) {
        snapped = [pr.lon, pr.lat];
        dm.corridorKey = targetCor.key;
      } else {
        targetCor = null;
      }
    }
    dm.startCoord = snapped;
    document.getElementById('stage-banner-text').textContent = targetCor
      ? `Draw on Line ${targetCor.index}: Click end point`
      : 'Draw new line: Click end point';
    renderMapCanvas();
    return;
  }

  // Second click: snap to the corridor locked by click 1 (if any)
  if (dm.corridorKey) {
    targetCor = state.corridors.find((c) => c.key === dm.corridorKey) || null;
    if (targetCor && targetCor.p0 && targetCor.p1) {
      const pr = FI.pointToLineProjection(ll[0], ll[1], targetCor.p0, targetCor.p1);
      snapped = [pr.lon, pr.lat];
    }
  }

  const startCoord = dm.startCoord, endCoord = snapped, flId = dm.flightId;
  pushUndoSnapshot();
  if (!targetCor) {
    const meanLat = (startCoord[1] + endCoord[1]) / 2, meanLon = (startCoord[0] + endCoord[0]) / 2;
    const axis = Math.abs(endCoord[0] - startCoord[0]) * Math.cos(meanLat * Math.PI / 180) >= Math.abs(endCoord[1] - startCoord[1]) ? 'EW' : 'NS';
    const p0 = (axis === 'EW' ? (startCoord[0] <= endCoord[0] ? startCoord : endCoord) : (startCoord[1] <= endCoord[1] ? startCoord : endCoord));
    const p1 = p0 === startCoord ? endCoord : startCoord;
    const newPlId = FI.makeId('pl_man');
    state.plannedLines.push({ id: newPlId, lineId: `M${state.plannedLines.length + 1}`, axis, p0: [...p0], p1: [...p1], meanLat, meanLon, lengthM: FI.haversineMeters(p0[0], p0[1], p1[0], p1[1]) });
    recomputeAndRender(true);
    targetCor = state.corridors.find((c) => c.plannedId === newPlId) || findNearestCorridor(meanLon, meanLat);
  }
  if (targetCor) {
    const newSeg = { segKey: FI.makeId('mseg'), isManual: true, flightId: flId, startCoord: [...startCoord], endCoord: [...endCoord], startName: 'LS_START', endName: 'LS_END' };
    normalizeManualSegmentEndpoints(newSeg, state.axis);
    ensureManualSegmentsForCorridor(targetCor).push(newSeg);
    state.selectedCorridorKey = targetCor.key;
    state.timelineOpen = true;
  }
  cancelInteractiveModes(false);
  setMapSidebarTab('inspector');
  recomputeAndRender();
  showToast(targetCor ? `Segment added to Line ${targetCor.index}` : 'Segment added');
}

function handleManualRepickClick(ev) {
  const pm = state.pickMode;
  const c = state.corridors.find((x) => x.key === pm.corridorKey);
  if (!c) return cancelInteractiveModes();
  const ll = clientToMainMapCoord(ev.clientX, ev.clientY);
  let snapped = [ll[0], ll[1]];
  if (state.snapToPlanned && c.p0 && c.p1) { const pr = FI.pointToLineProjection(ll[0], ll[1], c.p0, c.p1); snapped = [pr.lon, pr.lat]; }
  pushUndoSnapshot();
  const { item } = findManualSegByKey(c, pm.segKey);
  if (item && item.isManual) {
    if (pm.end === 'start') item.startCoord = snapped;
    else item.endCoord = snapped;
    normalizeManualSegmentEndpoints(item, state.axis);
  }
  cancelInteractiveModes(false);
  recomputeAndRender();
}

function pickNearestEoPointAtClient(clientX, clientY) {
  const pm = state.pickMode;
  if (!pm || pm.isManual) return false;
  const c = state.corridors.find((x) => x.key === pm.corridorKey);
  if (!c) { cancelInteractiveModes(); return false; }
  const cand = c.candidates.find((cd) => cd.candId === pm.candId);
  if (!cand || !cand.ptsOrdered.length) return false;
  const vp = document.getElementById('map-viewport');
  const rect = vp.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  const tf = createMapTransform(state.extent, vp.clientWidth || 800, vp.clientHeight || 600, state.mapCam);
  let bestIdx = -1, bestDist = Infinity;
  for (let i = 0; i < cand.ptsOrdered.length; i++) {
    const pt = cand.ptsOrdered[i];
    const xy = (state.snapToPlanned && c.p0 && c.p1)
      ? (() => { const pr = FI.pointToLineProjection(pt.lon, pt.lat, c.p0, c.p1); return tf.project(pr.lon, pr.lat); })()
      : tf.project(pt.lon, pt.lat);
    const d = Math.hypot(xy[0] - px, xy[1] - py);
    if (d < bestDist) { bestDist = d; bestIdx = i; }
  }
  if (bestIdx >= 0 && bestDist <= 26) {
    applyPickedEoPoint(bestIdx);
    return true;
  }
  showToast('Click closer to an EO point on the highlighted line (or drag to pan)', 2000);
  return false;
}

function applyPickedEoPoint(ptIdx) {
  const pm = state.pickMode;
  if (!pm) return;
  const c = state.corridors.find((x) => x.key === pm.corridorKey);
  if (!c) return cancelInteractiveModes();
  pushUndoSnapshot();
  const { item } = findManualSegByKey(c, pm.segKey);
  if (item && !item.isManual) {
    const curS = Number.isFinite(Number(item.startIdx)) ? Math.round(Number(item.startIdx)) : 0;
    const curE = Number.isFinite(Number(item.endIdx)) ? Math.round(Number(item.endIdx)) : ptIdx;
    if (pm.end === 'start') {
      item.startIdx = ptIdx;
      delete item.customStartName;
      item.endIdx = Math.max(ptIdx, curE);
    } else {
      item.endIdx = ptIdx;
      delete item.customEndName;
      item.startIdx = Math.min(ptIdx, curS);
    }
  }
  cancelInteractiveModes(false);
  recomputeAndRender();
}

function cancelInteractiveModes(redraw = true) {
  const hadPick = !!state.pickMode;
  state.drawMode = null; state.pickMode = null;
  document.getElementById('map-viewport').classList.remove('draw-cursor');
  document.getElementById('stage-banner').classList.add('hidden');
  if (redraw) {
    if (hadPick) renderLineInspector();
    if (state.mode === 'map') renderMapCanvas();
  }
}

function fillSelectedPlannedLine() {
  const c = state.corridors.find((x) => x.key === state.selectedCorridorKey);
  if (!c || !c.p0 || !c.p1) return showToast('Select a flight line first');
  pushUndoSnapshot();
  let flId = document.getElementById('sel-draw-flight').value;
  if (!flId) flId = addManualFlight(true).id;
  const item = { segKey: FI.makeId('mseg'), isManual: true, flightId: flId, startCoord: [...c.p0], endCoord: [...c.p1], startName: 'LS_START', endName: 'LS_END' };
  normalizeManualSegmentEndpoints(item, state.axis);
  ensureManualSegmentsForCorridor(c).push(item);
  recomputeAndRender();
  showToast('Line filled');
}

function jumpToNextIssue() {
  const issues = state.corridors.filter((c) => (c.status === 'empty' || c.status === 'gap') && !state.checkedCorridors[c.key]);
  const pool = issues.length ? issues : state.corridors.filter((c) => c.status === 'empty' || c.status === 'gap');
  if (!pool.length) return showToast('No gaps detected');
  const curIdx = pool.findIndex((c) => c.key === state.selectedCorridorKey);
  const next = pool[(curIdx + 1) % pool.length];
  selectCorridor(next.key, true, true);
  zoomMapToCorridor(next.key);
}


// ------------------------------------------------------------------------
// Viewport Interactions (Hardened Multi-Touch Pinch/Pan + Palm/Cancel Safe)
// ------------------------------------------------------------------------
let mapJustPanned = false;

function isDrawerLayout() {
  return window.matchMedia('(max-width: 980px), (max-width: 1080px) and (orientation: portrait)').matches;
}

function isPalmTouch(ev) {
  return Boolean(ev && ev.pointerType === 'touch' && ((ev.width || 0) > 70 || (ev.height || 0) > 70));
}

function initViewports() {
  const closePortraitDrawerIfOpen = (wsId) => {
    if (!isDrawerLayout()) return;
    if (typeof setSidebarCollapsed === 'function') {
      setSidebarCollapsed(wsId, true);
    } else {
      const ws = document.getElementById(wsId);
      if (ws && !ws.classList.contains('sidebar-collapsed')) {
        ws.classList.add('sidebar-collapsed');
      }
    }
  };

  // Prevent native iPadOS Safari pinch zoom & Windows Chromium middle-click autoscroll
  const blockNativeGesture = (ev) => { ev.preventDefault(); };
  const blockMiddleAutoscroll = (ev) => { if (ev.button === 1) ev.preventDefault(); };

  // 1) Map Viewport: Wheel zoom, hardened 2-finger pinch-zoom & smooth 2<->1 finger / middle-mouse pan
  const mv = document.getElementById('map-viewport');
  mv.addEventListener('gesturestart', blockNativeGesture, { passive: false });
  mv.addEventListener('gesturechange', blockNativeGesture, { passive: false });
  mv.addEventListener('mousedown', blockMiddleAutoscroll);
  mv.addEventListener('auxclick', blockMiddleAutoscroll);
  mv.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    zoomMapAround(state.mapCam.zoom * (ev.deltaY < 0 ? 1.18 : 1 / 1.18), ev.clientX, ev.clientY, true);
  }, { passive: false });

  const mapPointers = new Map();
  let mPan = null;
  let mPinch = null;
  let mDidTransform = false;

  const seedMapPinch = () => {
    const entries = Array.from(mapPointers.entries());
    if (entries.length < 2) { mPinch = null; return; }
    const [id0, p0] = entries[0];
    const [id1, p1] = entries[1];
    const rect = mv.getBoundingClientRect();
    const mx0 = (p0.x + p1.x) / 2;
    const my0 = (p0.y + p1.y) / 2;
    mPinch = {
      pairIds: [id0, id1],
      d0: Math.max(8, Math.hypot(p1.x - p0.x, p1.y - p0.y)),
      rectLeft: rect.left,
      rectTop: rect.top,
      viewW: mv.clientWidth || rect.width || 800,
      viewH: mv.clientHeight || rect.height || 600,
      sx0: mx0 - rect.left,
      sy0: my0 - rect.top,
      zoom0: state.mapCam.zoom,
      panX0: state.mapCam.panX,
      panY0: state.mapCam.panY
    };
    mv.classList.add('panning');
  };

  const resetAllMapGestures = (settle = true) => {
    if (mPan && mPan.captured) { try { mv.releasePointerCapture(mPan.pointerId); } catch (_) {} }
    mapPointers.clear();
    mPan = null;
    mPinch = null;
    mv.classList.remove('panning');
    if (settle && mDidTransform) {
      mDidTransform = false;
      renderMapCanvas();
    } else {
      mDidTransform = false;
    }
  };

  mv.addEventListener('pointerdown', (ev) => {
    const isMiddleMouse = (ev.pointerType === 'mouse' || ev.pointerType === undefined) && ev.button === 1;
    if (ev.button !== undefined && ev.button !== 0 && !isMiddleMouse) return;
    if (isMiddleMouse && ev.cancelable) ev.preventDefault();
    if (isPalmTouch(ev)) return;
    if (ev.target.closest('button, input, select, .hud-tl, .hud-br, .mode-banner')) return;
    if (mapSettleTimer) { clearTimeout(mapSettleTimer); mapSettleTimer = null; }
    closePortraitDrawerIfOpen('workspace-map');
    mapPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (mapPointers.size >= 2) {
      if (mPan && mPan.captured) { try { mv.releasePointerCapture(mPan.pointerId); } catch (_) {} }
      mPan = null;
      if (mapPointers.size === 2 || !mPinch) seedMapPinch();
      return;
    }
    if (mapPointers.size === 1) {
      mPan = {
        pointerId: ev.pointerId, captured: false,
        x: ev.clientX, y: ev.clientY, px: state.mapCam.panX, py: state.mapCam.panY,
        moved: false, onEmpty: (ev.target === mv || ev.target.id === 'map-svg'),
        isMiddlePan: isMiddleMouse
      };
      if (isMiddleMouse) {
        mv.classList.add('panning');
        try { mv.setPointerCapture(ev.pointerId); mPan.captured = true; } catch (_) {}
      }
    }
  });

  mv.addEventListener('pointermove', (ev) => {
    if (!mapPointers.has(ev.pointerId)) return;
    if (isPalmTouch(ev)) {
      finishMapPan(ev, true);
      return;
    }
    mapPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (mapPointers.size >= 2) {
      if (!mPinch || !mapPointers.has(mPinch.pairIds[0]) || !mapPointers.has(mPinch.pairIds[1])) {
        seedMapPinch();
      }
      if (!mPinch) return;
      const p0 = mapPointers.get(mPinch.pairIds[0]);
      const p1 = mapPointers.get(mPinch.pairIds[1]);
      if (!p0 || !p1) return;
      const w = mPinch.viewW;
      const h = mPinch.viewH;
      const d = Math.max(8, Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const sx = (p0.x + p1.x) / 2 - mPinch.rectLeft;
      const sy = (p0.y + p1.y) / 2 - mPinch.rectTop;
      const clamped = Math.max(0.5, Math.min(8.0, mPinch.zoom0 * (d / mPinch.d0)));
      const ratio = clamped / mPinch.zoom0;
      state.mapCam.zoom = clamped;
      state.mapCam.panX = sx - w / 2 - (mPinch.sx0 - w / 2 - mPinch.panX0) * ratio;
      state.mapCam.panY = sy - h / 2 - (mPinch.sy0 - h / 2 - mPinch.panY0) * ratio;
      mDidTransform = true;
      scheduleMapInteractFrame();
      return;
    }
    if (!mPan || ev.pointerId !== mPan.pointerId) return;
    if (mPan.isMiddlePan && ev.buttons === 0) {
      finishMapPan(ev, false);
      return;
    }
    const dx = ev.clientX - mPan.x, dy = ev.clientY - mPan.y;
    const panThreshold = mPan.isMiddlePan ? 2 : 4;
    if (!mPan.moved && Math.hypot(dx, dy) > panThreshold) {
      mPan.moved = true;
      mv.classList.add('panning');
      if (!mPan.captured) {
        try { mv.setPointerCapture(mPan.pointerId); mPan.captured = true; } catch (_) {}
      }
    }
    if (mPan.moved) {
      state.mapCam.panX = mPan.px + dx;
      state.mapCam.panY = mPan.py + dy;
      mDidTransform = true;
      scheduleMapInteractFrame();
    }
  });

  const finishMapPan = (ev, isCancel) => {
    if (ev) mapPointers.delete(ev.pointerId);
    if (mPinch) {
      if (mapPointers.size >= 2) {
        if (!mapPointers.has(mPinch.pairIds[0]) || !mapPointers.has(mPinch.pairIds[1])) {
          seedMapPinch();
        }
        return;
      }
      mPinch = null;
      if (!isCancel && mapPointers.size === 1) {
        // Smooth 2 -> 1 finger transition: continue panning seamlessly without jumping!
        const [remId, remPt] = mapPointers.entries().next().value;
        mPan = {
          pointerId: remId, captured: false,
          x: remPt.x, y: remPt.y, px: state.mapCam.panX, py: state.mapCam.panY,
          moved: true, onEmpty: false
        };
        mv.classList.add('panning');
        mapJustPanned = true;
        setTimeout(() => { mapJustPanned = false; }, 120);
        return;
      }
      if (isCancel) mapPointers.clear();
      mPan = null;
      mv.classList.remove('panning');
      if (mDidTransform) {
        mDidTransform = false;
        renderMapCanvas();
      }
      mapJustPanned = true;
      setTimeout(() => { mapJustPanned = false; }, 120);
      return;
    }
    if (!mPan || (ev && ev.pointerId !== mPan.pointerId)) {
      if (isCancel && mapPointers.size === 0) resetAllMapGestures(true);
      return;
    }
    if (mPan.captured) { try { mv.releasePointerCapture(mPan.pointerId); } catch (_) {} }
    const didPan = mPan.moved;
    const wasClickOnEmpty = !isCancel && !didPan && !mPan.isMiddlePan && mPan.onEmpty && !state.drawMode && !state.pickMode;
    mPan = null;
    mv.classList.remove('panning');
    if (didPan || mDidTransform) {
      mDidTransform = false;
      renderMapCanvas();
      mapJustPanned = true;
      setTimeout(() => { mapJustPanned = false; }, 80);
    }
    if (wasClickOnEmpty) deselectCorridor();
  };

  mv.addEventListener('pointerup', (ev) => finishMapPan(ev, false));
  mv.addEventListener('pointercancel', (ev) => finishMapPan(ev, true));
  mv.addEventListener('lostpointercapture', (ev) => {
    if (mPan && ev.pointerId === mPan.pointerId) finishMapPan(ev, true);
  });
  mv.addEventListener('click', (ev) => {
    if (mapJustPanned) return;
    if (ev.target.closest('button, .hud-tl, .hud-br, .mode-banner')) return;
    if (state.drawMode) { ev.stopPropagation(); handleMapDrawClick(ev); return; }
    if (state.pickMode && state.pickMode.isManual) { ev.stopPropagation(); handleManualRepickClick(ev); return; }
    if (state.pickMode && !state.pickMode.isManual) { ev.stopPropagation(); pickNearestEoPointAtClient(ev.clientX, ev.clientY); }
  });

  // 2) Layout Viewport: Wheel zoom, hardened 2-finger pinch-zoom & rAF-throttled pan
  const lv = document.getElementById('layout-viewport');
  lv.addEventListener('gesturestart', blockNativeGesture, { passive: false });
  lv.addEventListener('gesturechange', blockNativeGesture, { passive: false });
  lv.addEventListener('mousedown', blockMiddleAutoscroll);
  lv.addEventListener('auxclick', blockMiddleAutoscroll);
  lv.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    zoomLayoutAround(state.layCam.zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15), ev.clientX, ev.clientY);
  }, { passive: false });

  const layPointers = new Map();
  let lPan = null;
  let lPinch = null;

  const seedLayPinch = () => {
    const entries = Array.from(layPointers.entries());
    if (entries.length < 2) { lPinch = null; return; }
    const [id0, p0] = entries[0];
    const [id1, p1] = entries[1];
    const rect = lv.getBoundingClientRect();
    const mx0 = (p0.x + p1.x) / 2;
    const my0 = (p0.y + p1.y) / 2;
    lPinch = {
      pairIds: [id0, id1],
      d0: Math.max(8, Math.hypot(p1.x - p0.x, p1.y - p0.y)),
      rectLeft: rect.left,
      rectTop: rect.top,
      sx0: mx0 - rect.left,
      sy0: my0 - rect.top,
      zoom0: state.layCam.zoom,
      panX0: state.layCam.panX,
      panY0: state.layCam.panY
    };
    lv.classList.add('panning');
  };

  const resetAllLayGestures = () => {
    if (lPan && lPan.captured) { try { lv.releasePointerCapture(lPan.pointerId); } catch (_) {} }
    layPointers.clear();
    lPan = null;
    lPinch = null;
    lv.classList.remove('panning');
  };

  lv.addEventListener('pointerdown', (ev) => {
    const isMiddleMouse = (ev.pointerType === 'mouse' || ev.pointerType === undefined) && ev.button === 1;
    if (ev.button !== undefined && ev.button !== 0 && !isMiddleMouse) return;
    if (isMiddleMouse && ev.cancelable) ev.preventDefault();
    if (isPalmTouch(ev)) return;
    if (isMiddleMouse) {
      if (ev.target.closest('button, input, select')) return;
    } else if (ev.target.closest('.lbl-group, .layout-box.draggable, .box-resize-handle, .box-resize-edge, .map-move-handle, button, input, select')) {
      return;
    }
    closePortraitDrawerIfOpen('workspace-layout');
    layPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (layPointers.size >= 2) {
      if (lPan && lPan.captured) { try { lv.releasePointerCapture(lPan.pointerId); } catch (_) {} }
      lPan = null;
      if (layPointers.size === 2 || !lPinch) seedLayPinch();
      return;
    }
    if (layPointers.size === 1) {
      lPan = { pointerId: ev.pointerId, captured: false, x: ev.clientX, y: ev.clientY, px: state.layCam.panX, py: state.layCam.panY, moved: false, isMiddlePan: isMiddleMouse };
      if (isMiddleMouse) {
        lv.classList.add('panning');
        try { lv.setPointerCapture(ev.pointerId); lPan.captured = true; } catch (_) {}
      }
    }
  });

  lv.addEventListener('pointermove', (ev) => {
    if (!layPointers.has(ev.pointerId)) return;
    if (isPalmTouch(ev)) {
      finishLayPan(ev, true);
      return;
    }
    layPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (layPointers.size >= 2) {
      if (!lPinch || !layPointers.has(lPinch.pairIds[0]) || !layPointers.has(lPinch.pairIds[1])) {
        seedLayPinch();
      }
      if (!lPinch) return;
      const p0 = layPointers.get(lPinch.pairIds[0]);
      const p1 = layPointers.get(lPinch.pairIds[1]);
      if (!p0 || !p1) return;
      const d = Math.max(8, Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const sx = (p0.x + p1.x) / 2 - lPinch.rectLeft;
      const sy = (p0.y + p1.y) / 2 - lPinch.rectTop;
      const clamped = Math.max(0.25, Math.min(4.0, lPinch.zoom0 * (d / lPinch.d0)));
      const ratio = clamped / lPinch.zoom0;
      state.layCam.zoom = clamped;
      state.layCam.panX = sx - (lPinch.sx0 - lPinch.panX0) * ratio;
      state.layCam.panY = sy - (lPinch.sy0 - lPinch.panY0) * ratio;
      scheduleLayoutPaperTransform();
      return;
    }
    if (!lPan || ev.pointerId !== lPan.pointerId) return;
    if (lPan.isMiddlePan && ev.buttons === 0) {
      finishLayPan(ev, false);
      return;
    }
    const dx = ev.clientX - lPan.x, dy = ev.clientY - lPan.y;
    const panThreshold = lPan.isMiddlePan ? 2 : 4;
    if (!lPan.moved && Math.hypot(dx, dy) > panThreshold) {
      lPan.moved = true;
      lv.classList.add('panning');
      if (!lPan.captured) {
        try { lv.setPointerCapture(lPan.pointerId); lPan.captured = true; } catch (_) {}
      }
    }
    if (lPan.moved) {
      state.layCam.panX = lPan.px + dx;
      state.layCam.panY = lPan.py + dy;
      scheduleLayoutPaperTransform();
    }
  });

  const finishLayPan = (ev, isCancel) => {
    if (ev) layPointers.delete(ev.pointerId);
    if (lPinch) {
      if (layPointers.size >= 2) {
        if (!layPointers.has(lPinch.pairIds[0]) || !layPointers.has(lPinch.pairIds[1])) {
          seedLayPinch();
        }
        return;
      }
      lPinch = null;
      if (!isCancel && layPointers.size === 1) {
        const [remId, remPt] = layPointers.entries().next().value;
        lPan = {
          pointerId: remId, captured: false,
          x: remPt.x, y: remPt.y, px: state.layCam.panX, py: state.layCam.panY,
          moved: true
        };
        lv.classList.add('panning');
        return;
      }
      if (isCancel) layPointers.clear();
      lPan = null;
      lv.classList.remove('panning');
      applyLayoutPaperTransform();
      return;
    }
    if (!lPan || (ev && ev.pointerId !== lPan.pointerId)) {
      if (isCancel && layPointers.size === 0) resetAllLayGestures();
      return;
    }
    if (lPan.captured) { try { lv.releasePointerCapture(lPan.pointerId); } catch (_) {} }
    lPan = null;
    lv.classList.remove('panning');
    applyLayoutPaperTransform();
  };

  lv.addEventListener('pointerup', (ev) => finishLayPan(ev, false));
  lv.addEventListener('pointercancel', (ev) => finishLayPan(ev, true));
  lv.addEventListener('lostpointercapture', (ev) => {
    if (lPan && ev.pointerId === lPan.pointerId) finishLayPan(ev, true);
  });

  const handleGlobalViewportPointerEnd = (ev) => {
    const isCancel = ev.type === 'pointercancel';
    if (mapPointers.has(ev.pointerId) && !(mv && mv.contains && mv.contains(ev.target))) {
      finishMapPan(ev, isCancel);
    }
    if (layPointers.has(ev.pointerId) && !(lv && lv.contains && lv.contains(ev.target))) {
      finishLayPan(ev, isCancel);
    }
  };
  window.addEventListener('pointerup', handleGlobalViewportPointerEnd, true);
  window.addEventListener('pointercancel', handleGlobalViewportPointerEnd, true);

  window.addEventListener('blur', () => {
    resetAllMapGestures(true);
    resetAllLayGestures();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      resetAllMapGestures(false);
      resetAllLayGestures();
    }
  });
}
