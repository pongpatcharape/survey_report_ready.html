/* ============================================================================
 * TGIS App Module 3/6 — Print Layout Studio, Hybrid Canvas/SVG Renderer & PDF/JPG Export (js/app/layout-studio.js)
 * ============================================================================ */
'use strict';

// =====================================================================
// HYBRID LAYOUT RENDERER (CANVAS FOR MAP + LIGHTWEIGHT SVG FOR BOXES/GRID)
// =====================================================================
let cachedLayoutVars = null;
let layoutMapRaf = 0;
let layoutElemsRaf = 0;

function markLayoutDirty() {
  layoutDirty = true;
  cachedLayoutVars = null;
  if (store.activePage === 'layout') {
    renderLayoutPage();
  }
}

// Shared map drawing function used by both Live Layout Canvas & Export JPG
function drawReportMapToCanvas(ctx, projData, opts) {
  const fr = getReportFrame(projData);
  const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
  const zoom = Math.max(0.2, Math.min(25, Number(view.zoom) || 1));
  const panX = Number(view.panX) || 0;
  const panY = Number(view.panY) || 0;
  const ropts = projData.reportOptions || {};
  const fscale = Number(ropts.fscale) || 1.15;
  const fontFamily = ropts.fontFamily || "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

  // Crisp white paper sheet
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, fr.pageW, fr.pageH);

  // Clip everything to the map frame rectangle
  ctx.save();
  ctx.beginPath();
  ctx.rect(fr.fX, fr.fY, fr.frameW, fr.frameH);
  ctx.clip();

  // Optional Map Rotation (0 / 90 / -90 / 180 deg around frame center)
  const mapRotDeg = Number(view.rotation) || 0;
  if (mapRotDeg) {
    ctx.translate(fr.frameCx, fr.frameCy);
    ctx.rotate((mapRotDeg * Math.PI) / 180);
    ctx.translate(-fr.frameCx, -fr.frameCy);
  }

  const bmOn = Boolean(projData.basemap && projData.basemap.enabled);
  if (bmOn) {
    try {
      const repProj = getReportProjection(projData);
      const repBounds = {
        minLon: Math.min(repProj.toLon(fr.fX), repProj.toLon(fr.fX + fr.frameW)),
        maxLon: Math.max(repProj.toLon(fr.fX), repProj.toLon(fr.fX + fr.frameW)),
        minLat: Math.min(repProj.toLat(fr.fY + fr.frameH), repProj.toLat(fr.fY)),
        maxLat: Math.max(repProj.toLat(fr.fY + fr.frameH), repProj.toLat(fr.fY))
      };
      const vt = (opts && opts.basemapViewTransform) || { tx: 0, ty: 0, k: 1 };
      drawEsriBasemapToCanvas(ctx, projData, repProj, vt, repBounds, opts && opts.onTileLoaded, {
        maxTiles: (opts && opts.maxTiles) || 180,
        tileMap: opts && opts.tileMap,
        pad: 0.6
      });
    } catch (bmErr) {
      console.warn('Layout basemap render skipped:', bmErr);
    }
  }

  const baseProj = getReportBaseProjection(projData);
  const invZ = 1 / zoom;
  const originX = fr.frameCx + panX;
  const originY = fr.frameCy + panY;

  // Visible frustum in baseProj coordinates
  const padBase = 24 * invZ;
  const visMinX = (fr.fX - originX) * invZ - padBase;
  const visMaxX = (fr.fX + fr.frameW - originX) * invZ + padBase;
  const visMinY = (fr.fY - originY) * invZ - padBase;
  const visMaxY = (fr.fY + fr.frameH - originY) * invZ + padBase;

  const ordered = [...projData.layers].reverse();
  const labelQueue = [];

  ctx.save();
  ctx.translate(originX, originY);
  ctx.scale(zoom, zoom);

  for (let li = 0; li < ordered.length; li++) {
    const lyr = ordered[li];
    if (lyr.visible === false) continue;
    const feats = liveFeatures(lyr);
    if (!feats.length) continue;

    const lbl = lyr.labels || {};
    const wantLabels = Boolean(lbl.enabled && lbl.field);

    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      const st = getFeatureRenderStyle(lyr, f);
      if (st.hidden) continue;

      const cache = getFeaturePathCache(reportCanvasPathCache, f, baseProj, baseProj.sig);
      if (cache.maxX < visMinX || cache.minX > visMaxX || cache.maxY < visMinY || cache.minY > visMaxY) {
        continue;
      }

      drawFeatureCacheOnCanvas(ctx, cache, st, fscale * invZ, false);

      if (wantLabels) {
        const minZ = Number(lbl.minZoom) || 0;
        const rawVal = (minZ <= 0 || zoom >= minZ) && f.properties ? f.properties[lbl.field] : '';
        const textStr = formatLayerLabelText(rawVal, lbl);
        if (textStr !== '') {
          let skip = false;
          if (lbl.autoHide) {
            const screenW = (cache.screenW * zoom) / fscale;
            const estTextW = textStr.length * (Number(lbl.fontSize) || 13) * 0.52;
            if (screenW < Math.max(26, estTextW * 0.7)) skip = true;
          }
          if (!skip) {
            let bx = cache.cx;
            let by = cache.cy;
            if (f.properties && f.properties._lbl_lon !== undefined) {
              bx = baseProj.px(f.properties._lbl_lon);
              by = baseProj.py(f.properties._lbl_lat);
            }
            // Convert to paper coordinates so font size never hits browser min-font clamping
            const px = originX + bx * zoom;
            const py = originY + by * zoom;
            if (px >= fr.fX - 100 && px <= fr.fX + fr.frameW + 100 && py >= fr.fY - 40 && py <= fr.fY + fr.frameH + 40) {
              labelQueue.push({
                text: textStr,
                x: px,
                y: py,
                fontFamily: lbl.fontFamily || fontFamily,
                fontSize: (Number(lbl.fontSize) || 13) * fscale,
                color: lbl.color || '#0f172a',
                haloColor: lbl.haloColor || '#ffffff',
                haloWidth: (lbl.haloWidth !== undefined ? Number(lbl.haloWidth) : 2.5) * fscale,
                bold: lbl.bold !== false,
                italic: Boolean(lbl.italic),
                opacity: lbl.opacity !== undefined ? Number(lbl.opacity) : 1,
                bgEnabled: Boolean(lbl.bgEnabled),
                bgColor: lbl.bgColor || '#ffffff',
                bgBorderColor: lbl.bgBorderColor || '#cbd5e1',
                bgOpacity: lbl.bgOpacity !== undefined ? Number(lbl.bgOpacity) : 0.88,
                bgPadding: (Number(lbl.bgPadding ?? 4)) * fscale,
                bgRadius: (Number(lbl.bgRadius ?? 4)) * fscale,
                rotation: Number(lbl.rotation) || 0,
                offsetX: (Number(lbl.offsetX) || 0) * fscale,
                offsetY: (Number(lbl.offsetY) || 0) * fscale,
                align: lbl.align || 'center',
                avoidOverlap: Boolean(lbl.avoidOverlap)
              });
            }
          }
        }
      }
    }
  }
  ctx.restore();

  // Draw labels crisply in paper space (still clipped to frame)
  if (labelQueue.length) {
    const placedBoxes = [];
    for (let i = 0; i < labelQueue.length; i++) {
      drawStyledCanvasLabel(ctx, labelQueue[i], placedBoxes);
    }
  }

  ctx.restore(); // end map frame clip
}

function renderLayoutMapCanvas(projData) {
  const canvas = document.getElementById('report-canvas');
  const wrap = document.getElementById('report-paper-wrap');
  if (!canvas || !wrap) return;

  const rect = wrap.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width));
  const cssH = Math.max(1, Math.round(rect.height));
  if (cssW < 2 || cssH < 2) return;

  let dpr = Math.min(2.5, window.devicePixelRatio || 1);
  // Protect iOS Safari GPU memory when paper preview is zoomed (<= 12 MP preview canvas)
  const rawPixels = cssW * cssH * dpr * dpr;
  if (rawPixels > 12000000) {
    dpr = Math.max(0.75, Math.sqrt(12000000 / (cssW * cssH)));
  }
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const fr = getReportFrame(projData);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetW, targetH);

  // Match SVG viewBox="0 0 pageW pageH" preserveAspectRatio="xMidYMid meet"
  const fitScale = Math.min(cssW / fr.pageW, cssH / fr.pageH);
  const offX = (cssW - fr.pageW * fitScale) / 2;
  const offY = (cssH - fr.pageH * fitScale) / 2;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.translate(offX, offY);
  ctx.scale(fitScale, fitScale);

  drawReportMapToCanvas(ctx, projData, { onTileLoaded: scheduleLayoutTileRedraw });

  ctx.restore();
}

function renderLayoutGridTicks(projData) {
  const fr = getReportFrame(projData);
  const reportSvgEl = document.getElementById('report-svg');
  reportSvgEl.setAttribute('viewBox', `0 0 ${fr.pageW} ${fr.pageH}`);
  reportSvgEl.style.fontFamily = (projData.reportOptions && projData.reportOptions.fontFamily) || "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

  const paperBg = document.getElementById('report-paper-bg');
  if (paperBg) {
    paperBg.setAttribute('width', String(fr.pageW));
    paperBg.setAttribute('height', String(fr.pageH));
    paperBg.setAttribute('fill', 'transparent');
  }

  ['report-clip-rect', 'report-map-hitarea', 'report-frame-rect'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.setAttribute('x', String(fr.fX));
      el.setAttribute('y', String(fr.fY));
      el.setAttribute('width', String(fr.frameW));
      el.setAttribute('height', String(fr.frameH));
    }
  });

  // Clear any legacy SVG map children (map is rendered on #report-canvas)
  ['report-basemap-root', 'report-layers-root', 'report-labels-root'].forEach((id) => {
    const el = document.getElementById(id);
    if (el && el.firstChild) el.innerHTML = '';
  });

  updateReportAttribution(projData);

  const opts = projData.reportOptions || {};
  const fscale = Number(opts.fscale) || 1.15;
  const dmsOffset = Number(opts.dmsOffset !== undefined ? opts.dmsOffset : 18);
  const gridEl = document.getElementById('report-grid-ticks');
  if (opts.showDmsGrid === false) {
    gridEl.innerHTML = '';
  } else {
    const proj = getReportProjection(projData);
    const stepDeg = Math.max(0.0005, Number(projData.dmsStepDeg) || 0.5);
    const leftEdge = fr.fX;
    const topEdge = fr.fY;
    const rightEdge = fr.fX + fr.frameW;
    const bottomEdge = fr.fY + fr.frameH;
    const edges = opts.gridEdges || { left: true, bottom: true, top: false, right: false };

    let ticksHtml = '';
    const lonMin = proj.toLon(leftEdge);
    const lonMax = proj.toLon(rightEdge);
    const firstLon = Math.ceil((Math.min(lonMin, lonMax) - 1e-9) / stepDeg) * stepDeg;
    const lastLon = Math.max(lonMin, lonMax) + 1e-9;

    let safetyLon = 0;
    for (let lo = firstLon; lo <= lastLon && safetyLon < 80; lo += stepDeg, safetyLon++) {
      const x = proj.px(lo);
      if (x >= leftEdge + 14 && x <= rightEdge - 14) {
        const dmsText = formatDms(lo, 'lon');
        if (edges.bottom) {
          const ty = Math.max(8, Math.min(fr.pageH - 8, bottomEdge + dmsOffset));
          ticksHtml += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${bottomEdge}" y2="${bottomEdge + 7}" stroke="#0f172a" stroke-width="1.4"/>`;
          ticksHtml += `<text x="${x.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="#0f172a" font-size="${12 * fscale}" font-weight="700">${escapeXml(dmsText)}</text>`;
        }
        if (edges.top) {
          const ty = Math.max(8, Math.min(fr.pageH - 8, topEdge - dmsOffset));
          ticksHtml += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${topEdge - 7}" y2="${topEdge}" stroke="#0f172a" stroke-width="1.4"/>`;
          ticksHtml += `<text x="${x.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="#0f172a" font-size="${12 * fscale}" font-weight="700">${escapeXml(dmsText)}</text>`;
        }
      }
    }

    const latA = proj.toLat(bottomEdge);
    const latB = proj.toLat(topEdge);
    const latMin = Math.min(latA, latB);
    const latMax = Math.max(latA, latB);
    const firstLat = Math.ceil((latMin - 1e-9) / stepDeg) * stepDeg;

    let safetyLat = 0;
    for (let la = firstLat; la <= latMax + 1e-9 && safetyLat < 80; la += stepDeg, safetyLat++) {
      const y = proj.py(la);
      if (y >= topEdge + 16 && y <= bottomEdge - 16) {
        const dmsText = formatDms(la, 'lat');
        if (edges.left) {
          const tx = Math.max(8, Math.min(fr.pageW - 8, leftEdge - dmsOffset));
          ticksHtml += `<line x1="${leftEdge - 7}" x2="${leftEdge}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#0f172a" stroke-width="1.4"/>`;
          ticksHtml += `<text x="0" y="0" transform="translate(${tx.toFixed(1)}, ${y.toFixed(1)}) rotate(-90)" text-anchor="middle" dominant-baseline="middle" fill="#0f172a" font-size="${12 * fscale}" font-weight="700">${escapeXml(dmsText)}</text>`;
        }
        if (edges.right) {
          const tx = Math.max(8, Math.min(fr.pageW - 8, rightEdge + dmsOffset));
          ticksHtml += `<line x1="${rightEdge}" x2="${rightEdge + 7}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#0f172a" stroke-width="1.4"/>`;
          ticksHtml += `<text x="0" y="0" transform="translate(${tx.toFixed(1)}, ${y.toFixed(1)}) rotate(90)" text-anchor="middle" dominant-baseline="middle" fill="#0f172a" font-size="${12 * fscale}" font-weight="700">${escapeXml(dmsText)}</text>`;
        }
      }
    }
    gridEl.innerHTML = ticksHtml;
  }

  const pbEl = document.getElementById('report-page-border');
  if (pbEl && window.TGISLayoutUnion) {
    pbEl.innerHTML = window.TGISLayoutUnion.renderPageBorderSvg(fr, opts.pageBorder);
  }

  renderLayoutFrameHandles(projData);
  renderLayoutGuides(projData);
}

function renderLayoutFrameHandles(projData) {
  const root = document.getElementById('report-frame-handles');
  if (!root) return;
  if (reportInteractionMode !== 'box') {
    if (root.firstChild) root.innerHTML = '';
    return;
  }
  const fr = getReportFrame(projData);
  const x1 = fr.fX;
  const y1 = fr.fY;
  const x2 = fr.fX + fr.frameW;
  const y2 = fr.fY + fr.frameH;
  const mx = fr.frameCx;
  const my = fr.frameCy;
  const isResizing = Boolean(repDrag && repDrag.kind === 'resize-frame');
  const col = isResizing ? '#0891b2' : '#0d9488';

  let html = `<rect x="${x1}" y="${y1}" width="${fr.frameW}" height="${fr.frameH}" fill="none" stroke="${col}" stroke-width="${isResizing ? '2.2' : '1.6'}" stroke-dasharray="7 5" pointer-events="none"/>`;

  // 4 Edge mid-handles (wide touch hit area for iPad fingertips)
  const edges = [
    { id: 'n', x: mx, y: y1, w: 30, h: 8, hw: 54, hh: 30, cur: 'ns-resize' },
    { id: 's', x: mx, y: y2, w: 30, h: 8, hw: 54, hh: 30, cur: 'ns-resize' },
    { id: 'w', x: x1, y: my, w: 8, h: 30, hw: 30, hh: 54, cur: 'ew-resize' },
    { id: 'e', x: x2, y: my, w: 8, h: 30, hw: 30, hh: 54, cur: 'ew-resize' }
  ];
  edges.forEach((ed) => {
    html += `<rect data-frame-handle="${ed.id}" x="${(ed.x - ed.hw / 2).toFixed(1)}" y="${(ed.y - ed.hh / 2).toFixed(1)}" width="${ed.hw}" height="${ed.hh}" fill="transparent" style="cursor:${ed.cur};"/>`;
    html += `<rect data-frame-handle="${ed.id}" x="${(ed.x - ed.w / 2).toFixed(1)}" y="${(ed.y - ed.h / 2).toFixed(1)}" width="${ed.w}" height="${ed.h}" rx="4" fill="#ffffff" stroke="${col}" stroke-width="2.2" style="cursor:${ed.cur};"/>`;
  });

  // 4 Corner handles (large invisible touch ring + crisp visible node)
  const corners = [
    { id: 'nw', x: x1, y: y1, cur: 'nwse-resize' },
    { id: 'ne', x: x2, y: y1, cur: 'nesw-resize' },
    { id: 'sw', x: x1, y: y2, cur: 'nesw-resize' },
    { id: 'se', x: x2, y: y2, cur: 'nwse-resize' }
  ];
  corners.forEach((c) => {
    html += `<circle data-frame-handle="${c.id}" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="22" fill="transparent" style="cursor:${c.cur};"/>`;
    html += `<circle data-frame-handle="${c.id}" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="8.5" fill="${col}" stroke="#ffffff" stroke-width="2.4" style="cursor:${c.cur};"/>`;
  });

  root.innerHTML = html;
}

function renderLayoutGuides(projData) {
  const root = document.getElementById('report-guides');
  if (!root) return;
  const fr = getReportFrame(projData);
  const pageCx = fr.pageW / 2;
  const pageCy = fr.pageH / 2;
  const snap = activeSnapGuides || {};
  const showAny = showLayoutGuides || snap.cx || snap.cy || snap.frameCx || Boolean(snap.badge);
  if (!showAny) {
    if (root.firstChild) root.innerHTML = '';
    return;
  }

  let html = '';
  // Base page center crosshairs (subtle blue when idle, bright magenta when snapped!)
  if (showLayoutGuides || snap.cx) {
    const stroke = snap.cx ? '#ec4899' : '#2457a7';
    const op = snap.cx ? '0.92' : '0.28';
    const sw = snap.cx ? '1.8' : '1.1';
    const dash = snap.cx ? '' : 'stroke-dasharray="6 5"';
    html += `<line x1="${pageCx.toFixed(1)}" x2="${pageCx.toFixed(1)}" y1="0" y2="${fr.pageH}" stroke="${stroke}" stroke-width="${sw}" opacity="${op}" ${dash}/>`;
  }
  if (showLayoutGuides || snap.cy) {
    const stroke = snap.cy ? '#ec4899' : '#2457a7';
    const op = snap.cy ? '0.92' : '0.28';
    const sw = snap.cy ? '1.8' : '1.1';
    const dash = snap.cy ? '' : 'stroke-dasharray="6 5"';
    html += `<line x1="0" x2="${fr.pageW}" y1="${pageCy.toFixed(1)}" y2="${pageCy.toFixed(1)}" stroke="${stroke}" stroke-width="${sw}" opacity="${op}" ${dash}/>`;
  }
  if (showLayoutGuides) {
    const cCol = (snap.cx || snap.cy) ? '#ec4899' : '#2457a7';
    const cOp = (snap.cx || snap.cy) ? '0.95' : '0.35';
    html += `<circle cx="${pageCx.toFixed(1)}" cy="${pageCy.toFixed(1)}" r="5" fill="none" stroke="${cCol}" stroke-width="1.3" opacity="${cOp}"/>`;
  }

  // Secondary snap guide if aligned with custom (off-center) Map Frame center
  if (snap.frameCx) {
    html += `<line x1="${fr.frameCx.toFixed(1)}" x2="${fr.frameCx.toFixed(1)}" y1="${fr.fY}" y2="${fr.fY + fr.frameH}" stroke="#0891b2" stroke-width="1.8" opacity="0.9"/>`;
  }

  // Floating pill badge (shows live Frame dimensions or CENTER snap confirmation)
  const badgeText = snap.badge || (snap.cx && snap.cy ? 'CENTER X · Y' : snap.cx ? 'CENTER X' : snap.cy ? 'CENTER Y' : snap.frameCx ? 'FRAME CENTER' : '');
  if (badgeText) {
    const pillW = Math.max(96, badgeText.length * 8.2 + 18);
    const pillH = 22;
    const bx = Math.round(pageCx - pillW / 2);
    const by = 12;
    const bgCol = snap.badge && !snap.cx && !snap.cy ? '#0f766e' : (snap.frameCx && !snap.cx ? '#0891b2' : '#db2777');
    html += `<rect x="${bx}" y="${by}" width="${pillW}" height="${pillH}" rx="6" fill="${bgCol}" opacity="0.94"/>`;
    html += `<text x="${pageCx.toFixed(1)}" y="${by + 11.5}" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-size="11" font-weight="700">${escapeXml(badgeText)}</text>`;
  }

  root.innerHTML = html;
}

function renderLayoutElementsOnly(projData, varsOpt) {
  const opts = projData.reportOptions || {};
  const fscale = Number(opts.fscale) || 1.15;
  const vars = varsOpt || cachedLayoutVars || (cachedLayoutVars = buildPlaceholderMap(projData));

  if (!selectedElementId && projData.layoutElements && projData.layoutElements[0]) {
    selectedElementId = projData.layoutElements[0].id;
  }

  const fr = getReportFrame(projData);
  const repProj = getReportProjection(projData);
  const mapRotation = Number((projData.reportMapView && projData.reportMapView.rotation) || 0);
  const reportDefaultFont = (projData.reportOptions && projData.reportOptions.fontFamily) || "'Sarabun', 'TH Sarabun New', sans-serif";
  const l7018Lyr = (projData.layers || []).find((l) => /l7018|sheet/i.test(String(l.name || '')) && liveFeatures(l).length > 0);
  const l7018Feats = l7018Lyr ? liveFeatures(l7018Lyr) : [];
  const extraCtx = { fr, reportProj: repProj, fscale, mapRotation, l7018Features: l7018Feats, vars, fillPlaceholders, fontFamily: reportDefaultFont };

  const boxModeActive = reportInteractionMode === 'box';
  const peAttr = boxModeActive ? 'all' : 'none';
  const cursorStyle = boxModeActive ? 'cursor:move;' : 'cursor:grab;';
  let elsHtml = '';
  (projData.layoutElements || []).forEach((el) => {
    const isSel = el.id === selectedElementId;
    const ex = sanitizeNum(el.x, 0);
    const ey = sanitizeNum(el.y, 0);
    const ew = sanitizeNum(el.w, 120, 1);
    const sz = sanitizeNum(el.fontSize, 15, 4, 200) * fscale;
    const lineH = sz * 1.28;
    const fillBg = el.transparentBg ? 'none' : sanitizeCssColor(el.fill, '#ffffff');
    const bCol = sanitizeCssColor(el.borderColor, '#1e293b');
    const bW = Math.max(0.5, sanitizeNum(el.borderWidth, 1.4, 0.5, 40));
    const strokeCol = el.border !== false ? bCol : 'none';
    const elFontAttr = el.fontFamily ? ` font-family="${escapeXml(el.fontFamily)}"` : '';
    const elWeight = sanitizeNum(el.fontWeight, el.bold ? 700 : 400, 100, 900);
    const elStyleAttr = el.italic ? ' font-style="italic"' : '';
    const elColor = sanitizeCssColor(el.textColor, '#0f172a');

    if (el.type === 'legend') {
      const items = Array.isArray(el.items) ? el.items : [];
      const titleStr = fillPlaceholders(el.title || 'Legend', vars);
      const rightNote = fillPlaceholders(el.rightNote || '', vars);
      const titleSz = sanitizeNum(el.titleFontSize, Math.round(sanitizeNum(el.fontSize, 15, 4, 200) * 1.15), 4, 200) * fscale;
      const titleWeight = sanitizeNum(el.titleWeight, 700, 100, 900);
      const titleColor = sanitizeCssColor(el.titleColor || el.textColor, '#0f172a');
      const cols = Number(el.columns) === 2 && items.length > 1 ? 2 : 1;
      const rowH = Math.max(28, lineH + 9);
      const headerH = Math.max(44, titleSz * 1.65 + 14);
      const rowsPerCol = cols === 2 ? Math.ceil(items.length / 2) : items.length;
      const computedH = Math.max(sanitizeNum(el.h, 140, 20), headerH + rowsPerCol * rowH + 14);
      el.h = computedH;
      let inner = `<rect x="${ex}" y="${ey}" width="${ew}" height="${computedH}" fill="${fillBg}" stroke="${strokeCol}" stroke-width="${bW}"/>`;
      const titleY = ey + Math.max(26, titleSz * 1.2 + 6);
      if (rightNote) {
        inner += `<text x="${ex + 14}" y="${titleY}" text-anchor="start" fill="${titleColor}" font-size="${titleSz}" font-weight="${titleWeight}"${elFontAttr}>${escapeXml(titleStr)}</text>`;
        inner += `<text x="${ex + ew - 14}" y="${titleY}" text-anchor="end" fill="#475569" font-size="${sz * 0.92}" font-weight="600"${elFontAttr}>${escapeXml(rightNote)}</text>`;
      } else {
        inner += `<text x="${ex + ew / 2}" y="${titleY}" text-anchor="middle" fill="${titleColor}" font-size="${titleSz}" font-weight="${titleWeight}"${elFontAttr}>${escapeXml(titleStr)}</text>`;
      }
      const colW = ew / cols;
      items.forEach((item, idx) => {
        const ci = cols === 2 ? Math.floor(idx / rowsPerCol) : 0;
        const ri = cols === 2 ? (idx % rowsPerCol) : idx;
        const baseX = ex + ci * colW;
        const curY = ey + headerH + ri * rowH;
        const txt = fillPlaceholders(item.text || '', vars);
        const lines = txt.split('\n');
        const sym = item.symbol || item.kind || 'fill';
        const col = sanitizeCssColor(item.color, '#2563eb');
        const sc = sanitizeCssColor(item.strokeColor || col, col);
        const fOp = sanitizeNum(item.fillOpacity, 0.85, 0, 1);
        if (sym === 'outline') inner += `<rect x="${baseX + 14}" y="${curY + 5}" width="28" height="16" fill="none" stroke="${sc}" stroke-width="2.4"/>`;
        else if (sym === 'line') inner += `<line x1="${baseX + 14}" x2="${baseX + 42}" y1="${curY + 13}" y2="${curY + 13}" stroke="${sc}" stroke-width="3"/>`;
        else if (sym === 'fill') inner += `<rect x="${baseX + 14}" y="${curY + 5}" width="28" height="16" fill="${col}" fill-opacity="${fOp}" stroke="${sc}" stroke-width="1.2"/>`;
        const textStartX = sym === 'none' ? baseX + 14 : baseX + 50;
        const itemWeight = item.bold ? 700 : elWeight;
        lines.forEach((ln, lIdx) => {
          inner += `<text x="${textStartX}" y="${curY + 17 + lIdx * lineH}" fill="${elColor}" font-size="${sz}" font-weight="${itemWeight}"${elStyleAttr}${elFontAttr}>${escapeXml(ln)}</text>`;
        });
      });
      if (isSel && boxModeActive) {
        inner += `<rect x="${ex - 3}" y="${ey - 3}" width="${ew + 6}" height="${computedH + 6}" fill="none" stroke="#2563eb" stroke-width="2.4" stroke-dasharray="6 4"/>`;
        inner += `<circle data-resize-el="${escapeXml(el.id)}" cx="${ex + ew}" cy="${ey + computedH}" r="22" fill="transparent" stroke="none"/><circle data-resize-el="${escapeXml(el.id)}" cx="${ex + ew}" cy="${ey + computedH}" r="12" fill="#2563eb" stroke="#ffffff" stroke-width="2"/>`;
      }
      elsHtml += `<g data-layout-el="${escapeXml(el.id)}" pointer-events="${peAttr}" style="${cursorStyle}">${inner}</g>`;
    } else if (window.TGISLayoutUnion && ['north_arrow', 'adjoining_grid', 'scale_bar', 'image', 'frame'].includes(el.type)) {
      const hVal = sanitizeNum(el.h, 100, 10);
      let inner = window.TGISLayoutUnion.renderExtraElementSvg(el, extraCtx);
      if (isSel && boxModeActive) {
        inner += `<rect x="${ex - 3}" y="${ey - 3}" width="${ew + 6}" height="${hVal + 6}" fill="none" stroke="#2563eb" stroke-width="2.4" stroke-dasharray="6 4"/>`;
        inner += `<circle data-resize-el="${escapeXml(el.id)}" cx="${ex + ew}" cy="${ey + hVal}" r="22" fill="transparent" stroke="none"/><circle data-resize-el="${escapeXml(el.id)}" cx="${ex + ew}" cy="${ey + hVal}" r="12" fill="#2563eb" stroke="#ffffff" stroke-width="2"/>`;
      }
      elsHtml += `<g data-layout-el="${escapeXml(el.id)}" pointer-events="${peAttr}" style="${cursorStyle}">${inner}</g>`;
    } else {
      const hVal = sanitizeNum(el.h, 84, 10);
      const txt = fillPlaceholders(el.text || '', vars);
      const lines = txt.split('\n');
      const anchor = el.align === 'center' ? 'middle' : (el.align === 'right' ? 'end' : 'start');
      const tx = el.align === 'center' ? ex + ew / 2 : (el.align === 'right' ? ex + ew - 14 : ex + 14);
      const blockH = lines.length * lineH;
      const startY = ey + (hVal - blockH) / 2 + sz * 0.85;
      let inner = `<rect x="${ex}" y="${ey}" width="${ew}" height="${hVal}" fill="${fillBg}" stroke="${strokeCol}" stroke-width="${bW}"/>`;
      lines.forEach((ln, idx) => {
        inner += `<text x="${tx}" y="${startY + idx * lineH}" text-anchor="${anchor}" fill="${elColor}" font-size="${sz}" font-weight="${elWeight}"${elStyleAttr}${elFontAttr}>${escapeXml(ln)}</text>`;
      });
      if (isSel && boxModeActive) {
        inner += `<rect x="${ex - 3}" y="${ey - 3}" width="${ew + 6}" height="${hVal + 6}" fill="none" stroke="#2563eb" stroke-width="2.4" stroke-dasharray="6 4"/>`;
        inner += `<circle data-resize-el="${escapeXml(el.id)}" cx="${ex + ew}" cy="${ey + hVal}" r="22" fill="transparent" stroke="none"/><circle data-resize-el="${escapeXml(el.id)}" cx="${ex + ew}" cy="${ey + hVal}" r="12" fill="#2563eb" stroke="#ffffff" stroke-width="2"/>`;
      }
      elsHtml += `<g data-layout-el="${escapeXml(el.id)}" pointer-events="${peAttr}" style="${cursorStyle}">${inner}</g>`;
    }
  });
  const container = document.getElementById('report-elements');
  container.setAttribute('pointer-events', boxModeActive ? 'auto' : 'none');
  container.innerHTML = elsHtml;
  return vars;
}

function renderLayoutSvgCanvas(projData) {
  cachedLayoutVars = buildPlaceholderMap(projData);
  renderLayoutMapCanvas(projData);
  renderLayoutGridTicks(projData);
  renderLayoutElementsOnly(projData, cachedLayoutVars);
  return cachedLayoutVars;
}

function scheduleLayoutMapAndGridRender() {
  if (layoutMapRaf) return;
  layoutMapRaf = requestAnimationFrame(() => {
    layoutMapRaf = 0;
    const projData = currentProject();
    renderLayoutMapCanvas(projData);
    renderLayoutGridTicks(projData);
    const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
    document.getElementById('rep-zoom-badge').textContent = `${(Number(view.zoom) || 1).toFixed(2)}x`;
  });
}

function scheduleLayoutElementsRender() {
  if (layoutElemsRaf) return;
  layoutElemsRaf = requestAnimationFrame(() => {
    layoutElemsRaf = 0;
    const p = currentProject();
    renderLayoutElementsOnly(p);
    renderLayoutGuides(p);
  });
}

function renderLayoutVisualsOnly() {
  const projData = currentProject();
  renderLayoutMapCanvas(projData);
  renderLayoutGridTicks(projData);
  renderLayoutElementsOnly(projData);
  const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
  document.getElementById('rep-zoom-badge').textContent = `${(Number(view.zoom) || 1).toFixed(2)}x`;
  const opts = projData.reportOptions || {};
  document.getElementById('report-fscale-val').textContent = Number(opts.fscale || 1.15).toFixed(2);
}


// =====================================================================
// RENDER PAGE 2: PRINT LAYOUT STUDIO
// =====================================================================
function buildPlaceholderMap(projData) {
  const st = computeDynamicStats(projData);
  const dec = getAreaDecimals(projData);
  const map = {
    date: formatThaiDate(projData.reportDate),
    total: formatNum(st.refLyr ? st.refTotal : st.targetTotal, dec),
    layer_total: formatNum(st.targetTotal, dec),
    layer_rai: formatNum(st.targetTotalRai, dec),
    ref_total: formatNum(st.refTotal, dec),
    pct: st.overallPct.toFixed(dec)
  };
  st.breakdown.forEach((b) => {
    map[b.value] = formatNum(b.sqkm, dec);
    map[b.value + '_rai'] = formatNum(b.rai, dec);
    map[b.value + '_pct'] = b.pct.toFixed(dec);
  });
  return map;
}

function fillPlaceholders(text, vars) {
  return String(text || '').replace(/\{([^}]+)\}/g, (m, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : m
  );
}

function syncReportModeButtons() {
  const isMap = reportInteractionMode === 'map';
  const isBox = reportInteractionMode === 'box';
  const isPaper = reportInteractionMode === 'paper';
  const mapBtn = document.getElementById('btn-rep-mode-map');
  const boxBtn = document.getElementById('btn-rep-mode-box');
  const paperBtn = document.getElementById('btn-paper-pan');
  if (mapBtn) mapBtn.classList.toggle('active', isMap);
  if (boxBtn) boxBtn.classList.toggle('active', isBox);
  if (paperBtn) {
    paperBtn.classList.toggle('active', isPaper);
    paperBtn.setAttribute('aria-pressed', String(isPaper));
  }
  const repSvg = document.getElementById('report-svg');
  if (repSvg) repSvg.style.cursor = (isMap || isPaper) ? 'grab' : 'default';
}

function syncLayoutViewInputs(projData) {
  const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
  const zVal = Number(view.zoom) || 1;
  const badge = document.getElementById('rep-zoom-badge');
  if (badge) badge.textContent = `${zVal.toFixed(2)}x`;
  const zSlider = document.getElementById('rep-zoom-slider');
  if (zSlider && document.activeElement !== zSlider) zSlider.value = String(zVal);
  const pxInp = document.getElementById('rep-pan-x-input');
  const pyInp = document.getElementById('rep-pan-y-input');
  if (pxInp && document.activeElement !== pxInp) pxInp.value = String(Math.round(view.panX || 0));
  if (pyInp && document.activeElement !== pyInp) pyInp.value = String(Math.round(view.panY || 0));
}

function syncLayoutFrameInputs(projData) {
  const fr = getReportFrame(projData);
  const fWInp = document.getElementById('rep-frame-w');
  const fHInp = document.getElementById('rep-frame-h');
  const fXInp = document.getElementById('rep-frame-x');
  const fYInp = document.getElementById('rep-frame-y');
  if (fWInp && document.activeElement !== fWInp) fWInp.value = String(Math.round(fr.frameW));
  if (fHInp && document.activeElement !== fHInp) fHInp.value = String(Math.round(fr.frameH));
  if (fXInp && document.activeElement !== fXInp) fXInp.value = String(Math.round(fr.fX));
  if (fYInp && document.activeElement !== fYInp) fYInp.value = String(Math.round(fr.fY));
}

function zoomReportMapAround(projData, svgX, svgY, factor, interactive) {
  const fr = getReportFrame(projData);
  const view = projData.reportMapView || (projData.reportMapView = { zoom: 1, panX: 0, panY: 0 });
  const oldZoom = Math.max(0.2, Math.min(25, Number(view.zoom) || 1));
  const nextZoom = Math.max(0.2, Math.min(18, +(oldZoom * factor).toFixed(3)));
  const ratio = nextZoom / oldZoom;

  const oldCx = fr.frameCx + (Number(view.panX) || 0);
  const oldCy = fr.frameCy + (Number(view.panY) || 0);
  const newCx = svgX - (svgX - oldCx) * ratio;
  const newCy = svgY - (svgY - oldCy) * ratio;

  view.zoom = nextZoom;
  view.panX = Math.round(newCx - fr.frameCx);
  view.panY = Math.round(newCy - fr.frameCy);
  if (interactive) {
    scheduleLayoutMapAndGridRender();
  } else {
    saveStore();
    scheduleLayoutMapAndGridRender();
    syncLayoutViewInputs(projData);
  }
}

function renderLayoutPage() {
  const projData = currentProject();
  if (projData.layoutElements) projData.layoutElements = projData.layoutElements.filter(e => e.type !== 'annotation');
  layoutDirty = false;
  syncBasemapControlsUI(projData);
  const vars = renderLayoutSvgCanvas(projData);
  renderLayoutSidebar(projData, vars);
}

function renderLayoutSidebar(projData, vars) {
  const view = projData.reportMapView || { zoom: 1, panX: 0, panY: 0 };
  const zVal = Number(view.zoom) || 1;
  document.getElementById('rep-zoom-badge').textContent = `${zVal.toFixed(2)}x`;
  const zSlider = document.getElementById('rep-zoom-slider');
  if (document.activeElement !== zSlider) zSlider.value = String(zVal);
  const pxInp = document.getElementById('rep-pan-x-input');
  const pyInp = document.getElementById('rep-pan-y-input');
  if (document.activeElement !== pxInp) pxInp.value = String(Math.round(view.panX || 0));
  if (document.activeElement !== pyInp) pyInp.value = String(Math.round(view.panY || 0));

  const pc = projData.pageConfig || { preset: 'a4_portrait', w: 830, h: 1170, margin: 48 };
  const opts = projData.reportOptions || {};

  const rotSel = document.getElementById('rep-rotation-select');
  if (rotSel) rotSel.value = String(Number(view.rotation) || 0);

  const pb = (window.TGISLayoutUnion ? window.TGISLayoutUnion.normalizePageBorder(opts.pageBorder) : (opts.pageBorder || {}));
  const pbChk = document.getElementById('pb-enabled-chk');
  if (pbChk) pbChk.checked = Boolean(pb.enabled);
  const pbStyle = document.getElementById('pb-style-select');
  if (pbStyle) pbStyle.value = pb.style || 'solid';
  const pbCol = document.getElementById('pb-color-input');
  if (pbCol) pbCol.value = pb.color || '#0f172a';
  const pbW = document.getElementById('pb-width-input');
  if (pbW && document.activeElement !== pbW) pbW.value = String(pb.width ?? 1.5);
  const pbIns = document.getElementById('pb-inset-input');
  if (pbIns && document.activeElement !== pbIns) pbIns.value = String(pb.inset ?? 14);

  const presetSel = document.getElementById('page-preset-select');
  presetSel.value = pc.preset || 'a4_portrait';
  document.getElementById('custom-page-dims').classList.toggle('hidden', presetSel.value !== 'custom');

  const wInp = document.getElementById('page-w-input');
  const hInp = document.getElementById('page-h-input');
  const mInp = document.getElementById('page-margin-input');
  if (document.activeElement !== wInp) wInp.value = String(pc.w);
  if (document.activeElement !== hInp) hInp.value = String(pc.h);
  if (document.activeElement !== mInp) mInp.value = String(pc.margin);

  const curStep = Number(projData.dmsStepDeg) || 0.5;
  const presetSteps = [1, 0.5, 0.25, 0.125];
  const isPresetStep = presetSteps.some((ps) => Math.abs(ps - curStep) < 1e-6);
  const dmsSel = document.getElementById('dms-step-select');
  const customDmsBox = document.getElementById('custom-dms-box');
  const customDmsInp = document.getElementById('dms-custom-input');
  if (isPresetStep) {
    dmsSel.value = String(curStep);
    if (!projData.dmsCustomMode) customDmsBox.classList.add('hidden');
    else {
      dmsSel.value = 'custom';
      customDmsBox.classList.remove('hidden');
    }
  } else {
    dmsSel.value = 'custom';
    customDmsBox.classList.remove('hidden');
  }
  if (customDmsInp && document.activeElement !== customDmsInp) {
    customDmsInp.value = projData.dmsCustomRaw || String(curStep);
  }
  document.getElementById('report-date-input').value = projData.reportDate || '';
  const fscaleInp = document.getElementById('report-fscale-input');
  if (document.activeElement !== fscaleInp) {
    fscaleInp.value = Number(opts.fscale || 1.15).toFixed(2);
  }
  document.getElementById('report-fscale-val').textContent = Number(opts.fscale || 1.15).toFixed(2);
  document.getElementById('report-font-select').value = opts.fontFamily || "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";
  document.getElementById('opt-show-dms').checked = opts.showDmsGrid !== false;
  
  const edgesBox = document.getElementById('grid-edges-box');
  if (edgesBox) edgesBox.classList.toggle('hidden', opts.showDmsGrid === false);
  const edges = opts.gridEdges || { left: true, bottom: true, top: false, right: false };
  const elL = document.getElementById('grid-edge-l'); if(elL) elL.checked = edges.left;
  const elB = document.getElementById('grid-edge-b'); if(elB) elB.checked = edges.bottom;
  const elT = document.getElementById('grid-edge-t'); if(elT) elT.checked = edges.top;
  const elR = document.getElementById('grid-edge-r'); if(elR) elR.checked = edges.right;

  const dmsOff = Number(opts.dmsOffset !== undefined ? opts.dmsOffset : 18);
  const offRange = document.getElementById('dms-offset-range');
  const offNum = document.getElementById('dms-offset-num');
  const offVal = document.getElementById('dms-offset-val');
  if (offRange && document.activeElement !== offRange) offRange.value = String(Math.max(-30, Math.min(50, dmsOff)));
  if (offNum && document.activeElement !== offNum) offNum.value = String(dmsOff);
  if (offVal) offVal.textContent = `${dmsOff} px`;

  syncLayoutFrameInputs(projData);

  // Element Inspector (Organized 4-Section Studio Inspector: Content · Typography · Box & Border · Position & Size)
  const bodyEl = document.getElementById('layout-inspector-body');
  const selEl = (projData.layoutElements || []).find((e) => e.id === selectedElementId) || (projData.layoutElements && projData.layoutElements[0]);

  if (!selEl) {
    bodyEl.innerHTML = `<div style="font-size:12px;color:var(--fg-muted);padding:4px 0;">Add an element from <b>+ Add</b> on the top bar, or click any box on the page.</div>`;
  } else {
    selectedElementId = selEl.id;
    const elType = selEl.type || 'text';
    const curWeight = Number(selEl.fontWeight) || (selEl.bold ? 700 : 400);
    const curFont = selEl.fontFamily || '';
    const curTextCol = selEl.textColor || '#0f172a';
    const curFill = selEl.fill || '#ffffff';
    const curBorderCol = selEl.borderColor || '#1e293b';
    const curBorderW = Number(selEl.borderWidth) || 1.4;
    const borderChecked = elType === 'north_arrow' ? Boolean(selEl.border) : (selEl.border !== false);
    const hasTypography = ['text', 'legend', 'adjoining_grid', 'scale_bar', 'annotation'].includes(elType);

    const weightOpts = (selectedW) => [
      [300, 'Light (300)'],
      [400, 'Regular (400)'],
      [500, 'Medium (500)'],
      [600, 'SemiBold (600)'],
      [700, 'Bold (700)'],
      [800, 'ExtraBold (800)']
    ].map(([w, lbl]) => `<option value="${w}" ${Number(selectedW) === w ? 'selected' : ''}>${lbl}</option>`).join('');

    const fontOpts = (selectedF) => [
      ['', 'Report Default'],
      ["'Sarabun', 'TH Sarabun New', sans-serif", 'Sarabun (Official)'],
      ["'Inter', 'IBM Plex Sans Thai', sans-serif", 'Inter + IBM Plex Thai'],
      ["'Plus Jakarta Sans', 'Anuphan', sans-serif", 'Plus Jakarta + Anuphan'],
      ["'Inter', sans-serif", 'Inter (EN)'],
      ['Tahoma, sans-serif', 'Tahoma']
    ].map(([val, lbl]) => `<option value="${escapeXml(val)}" ${selectedF === val ? 'selected' : ''}>${lbl}</option>`).join('');

    // ── SECTION 1: CONTENT ──
    let contentHtml = `
      <div>
        <label class="field-label">Box Name</label>
        <input id="el-prop-label" type="text" value="${escapeXml(selEl.label || '')}">
      </div>
    `;

    if (elType === 'legend') {
      selEl.items = Array.isArray(selEl.items) ? selEl.items : [];
      contentHtml += `
        <div class="grid-2">
          <div>
            <label class="field-label">Legend Title</label>
            <input id="el-legend-title" type="text" value="${escapeXml(selEl.title || '')}">
          </div>
          <div>
            <label class="field-label">Right Note</label>
            <input id="el-legend-note" type="text" value="${escapeXml(selEl.rightNote || '')}" placeholder="e.g. BS01">
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label class="field-label">Columns</label>
            <select id="el-legend-cols">
              <option value="1" ${(Number(selEl.columns) || 1) === 1 ? 'selected' : ''}>1 Column</option>
              <option value="2" ${Number(selEl.columns) === 2 ? 'selected' : ''}>2 Columns</option>
            </select>
          </div>
          <div>
            <label class="field-label">Sync Layer</label>
            <div style="display:flex;gap:4px;align-items:center;">
              <select id="lg-import-layer-sel" aria-label="Source Layer" style="flex:1;min-width:0;">
                ${projData.layers.map((l) => `<option value="${escapeXml(l.id)}">${escapeXml(l.name)}</option>`).join('')}
              </select>
              <button id="btn-lg-sync-layer" type="button" class="touch-btn soft-active sm" title="Sync Layer Categories" ${!projData.layers.length ? 'disabled' : ''} style="padding:0 7px;flex-shrink:0;">
                <span aria-hidden="true" class="ms-icon" style="font-size:15px;">sync</span>
              </button>
            </div>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;padding-top:6px;border-top:1px solid var(--ui-border-subtle);">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span style="font-size:11px;font-weight:650;color:var(--ui-fg-secondary);">Legend Items (${selEl.items.length})</span>
            <button id="btn-add-legend-row" type="button" class="touch-btn sm" style="padding:2px 8px;min-height:24px;font-size:11px;">
              <span aria-hidden="true" class="ms-icon" style="font-size:14px;">add</span>
              <span>Add Item</span>
            </button>
          </div>
          ${selEl.items.map((item, idx) => `
            <div style="padding:6px;border-radius:8px;border:1px solid var(--bd-hairline);background:var(--bg-subtle);display:flex;flex-direction:column;gap:4px;">
              <div style="display:grid;grid-template-columns:4fr 2.5fr 2.5fr auto;gap:4px;align-items:center;">
                <select data-lg-sym="${idx}" style="padding:3px 6px;min-height:26px;font-size:11px;">
                  <option value="fill" ${(item.symbol || 'fill') === 'fill' ? 'selected' : ''}>Fill</option>
                  <option value="outline" ${item.symbol === 'outline' ? 'selected' : ''}>Outline</option>
                  <option value="line" ${item.symbol === 'line' ? 'selected' : ''}>Line</option>
                  <option value="none" ${item.symbol === 'none' ? 'selected' : ''}>None</option>
                </select>
                <input type="color" data-lg-col="${idx}" value="${escapeXml(item.color || '#2563eb')}" title="Fill Color" style="height:26px;min-height:26px;">
                <input type="color" data-lg-sc="${idx}" value="${escapeXml(item.strokeColor || item.color || '#1e3a8a')}" title="Stroke Color" style="height:26px;min-height:26px;">
                <button type="button" data-lg-del="${idx}" class="touch-btn danger sm" title="Remove Item" aria-label="Remove Item" style="padding:2px 5px;min-height:26px;">
                  <span aria-hidden="true" class="ms-icon" style="font-size:14px;">close</span>
                </button>
              </div>
              <div style="display:flex;align-items:center;gap:3px;">
                <input type="text" data-lg-txt="${idx}" value="${escapeXml(item.text || '')}" placeholder="Legend label..." style="flex:1;min-width:0;padding:4px 7px;min-height:26px;background:var(--bg-panel);font-size:11.5px;">
                <button type="button" data-lg-bold="${idx}" class="insp-seg-btn ${item.bold ? 'active' : ''}" title="Bold This Item" aria-pressed="${item.bold ? 'true' : 'false'}" style="flex:0 0 24px;min-width:24px;height:26px;border:1px solid var(--ui-border-default);border-radius:6px;font-weight:800;">B</button>
                <button type="button" data-lg-up="${idx}" class="touch-btn sm" ${idx === 0 ? 'disabled' : ''} title="Move Up" aria-label="Move Up" style="padding:2px 4px;min-height:26px;">
                  <span aria-hidden="true" class="ms-icon" style="font-size:14px;">arrow_upward</span>
                </button>
                <button type="button" data-lg-down="${idx}" class="touch-btn sm" ${idx === selEl.items.length - 1 ? 'disabled' : ''} title="Move Down" aria-label="Move Down" style="padding:2px 4px;min-height:26px;">
                  <span aria-hidden="true" class="ms-icon" style="font-size:14px;">arrow_downward</span>
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (elType === 'north_arrow') {
      contentHtml += `
        <div>
          <label class="field-label">Arrow Color</label>
          <div class="insp-color-chip">
            <input id="el-extra-color" type="color" value="${escapeXml(selEl.color || '#0f172a')}">
            <span class="insp-color-hex" data-hex-for="el-extra-color">${escapeXml(selEl.color || '#0f172a')}</span>
          </div>
        </div>
      `;
    } else if (elType === 'adjoining_grid') {
      const sheetsStr = Array.isArray(selEl.sheets) ? selEl.sheets.join(', ') : String(selEl.sheets || '');
      contentHtml += `
        <div>
          <label class="field-label">Grid Title</label>
          <input id="el-legend-title" type="text" value="${escapeXml(selEl.title || 'สารบัญระวางติดต่อ')}">
        </div>
        <div>
          <label class="field-label">Main L7018 Sheets (e.g. 4944 II, 5044 III)</label>
          <input id="el-grid-sheets" type="text" value="${escapeXml(sheetsStr)}" placeholder="4944 II, 5044 III">
        </div>
      `;
    } else if (elType === 'scale_bar') {
      contentHtml += `
        <div>
          <label class="field-label">Bar Color</label>
          <div class="insp-color-chip">
            <input id="el-extra-color" type="color" value="${escapeXml(selEl.color || '#0f172a')}">
            <span class="insp-color-hex" data-hex-for="el-extra-color">${escapeXml(selEl.color || '#0f172a')}</span>
          </div>
        </div>
      `;
    } else if (elType === 'image') {
      contentHtml += `
        <button id="btn-el-upload-img" type="button" class="touch-btn soft-active sm" style="width:100%;">
          <span aria-hidden="true" class="ms-icon" style="font-size:15px;">upload_file</span>
          <span>Upload / Replace Logo (PNG / JPG)</span>
        </button>
        <div>
          <label class="field-label">Image Fit</label>
          <select id="el-img-fit">
            <option value="contain" ${selEl.fit !== 'cover' ? 'selected' : ''}>Contain</option>
            <option value="cover" ${selEl.fit === 'cover' ? 'selected' : ''}>Cover</option>
          </select>
        </div>
      `;
    } else if (elType === 'annotation') {
      contentHtml += `
        <div>
          <label class="field-label">Text</label>
          <input id="el-prop-text" type="text" value="${escapeXml(selEl.text || '')}">
        </div>
        <div class="grid-2">
          <div>
            <label class="field-label">Halo Color</label>
            <div class="insp-color-chip">
              <input id="el-prop-halocolor" type="color" value="${escapeXml(selEl.haloColor || '#ffffff')}">
              <span class="insp-color-hex" data-hex-for="el-prop-halocolor">${escapeXml(selEl.haloColor || '#ffffff')}</span>
            </div>
          </div>
          <div>
            <label class="field-label">Halo Width</label>
            <input id="el-prop-halowidth" type="number" step="0.5" value="${Number(selEl.haloWidth || 2.5)}">
          </div>
        </div>
      `;
    } else if (elType !== 'frame') {
      contentHtml += `
        <div>
          <label class="field-label">Text</label>
          <textarea id="el-prop-text" rows="3">${escapeXml(selEl.text || '')}</textarea>
        </div>
      `;
    }

    // ── SECTION 2: TYPOGRAPHY ──
    let typoHtml = '';
    if (hasTypography) {
      if (elType === 'legend') {
        const titleSz = Number(selEl.titleFontSize) || Math.round((Number(selEl.fontSize) || 15) * 1.15);
        const titleW = Number(selEl.titleWeight) || 700;
        const titleCol = selEl.titleColor || curTextCol;
        typoHtml = `
          <div class="insp-sec">
            <div class="insp-sec-hd"><span>Typography</span></div>
            <div>
              <label class="field-label">Font Family</label>
              <select id="el-prop-font">${fontOpts(curFont)}</select>
            </div>
            <div style="font-size:10.5px;font-weight:650;color:var(--ui-fg-secondary);margin-top:2px;">Title Text</div>
            <div class="grid-3">
              <div>
                <label class="field-label">Size</label>
                <input id="el-lg-title-size" type="number" min="8" max="96" value="${titleSz}">
              </div>
              <div>
                <label class="field-label">Weight</label>
                <select id="el-lg-title-weight">${weightOpts(titleW)}</select>
              </div>
              <div>
                <label class="field-label">Color</label>
                <div class="insp-color-chip">
                  <input id="el-lg-title-color" type="color" value="${escapeXml(titleCol)}">
                  <span class="insp-color-hex" data-hex-for="el-lg-title-color">${escapeXml(titleCol)}</span>
                </div>
              </div>
            </div>
            <div style="font-size:10.5px;font-weight:650;color:var(--ui-fg-secondary);margin-top:2px;">Item Text</div>
            <div class="grid-2">
              <div>
                <label class="field-label">Size (px)</label>
                <input id="el-prop-size" type="number" min="6" max="96" value="${Number(selEl.fontSize || 15)}">
              </div>
              <div>
                <label class="field-label">Weight</label>
                <select id="el-prop-weight">${weightOpts(curWeight)}</select>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr auto;gap:6px;align-items:end;">
              <div>
                <label class="field-label">Text Color</label>
                <div class="insp-color-chip">
                  <input id="el-prop-textcolor" type="color" value="${escapeXml(curTextCol)}">
                  <span class="insp-color-hex" data-hex-for="el-prop-textcolor">${escapeXml(curTextCol)}</span>
                </div>
              </div>
              <div class="insp-seg" style="height:28px;">
                <button id="el-prop-bold" type="button" class="insp-seg-btn ${curWeight >= 600 ? 'active' : ''}" title="Bold (700)" aria-pressed="${curWeight >= 600 ? 'true' : 'false'}" style="font-weight:800;min-width:28px;">B</button>
                <button id="el-prop-italic" type="button" class="insp-seg-btn ${selEl.italic ? 'active' : ''}" title="Italic" aria-pressed="${selEl.italic ? 'true' : 'false'}" style="font-style:italic;min-width:28px;">I</button>
              </div>
            </div>
          </div>
        `;
      } else {
        const curAlign = selEl.align || 'left';
        typoHtml = `
          <div class="insp-sec">
            <div class="insp-sec-hd"><span>Typography</span></div>
            <div>
              <label class="field-label">Font Family</label>
              <select id="el-prop-font">${fontOpts(curFont)}</select>
            </div>
            <div class="grid-2">
              <div>
                <label class="field-label">Size (px)</label>
                <input id="el-prop-size" type="number" min="6" max="120" value="${Number(selEl.fontSize || 15)}">
              </div>
              <div>
                <label class="field-label">Weight</label>
                <select id="el-prop-weight">${weightOpts(curWeight)}</select>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr auto;gap:6px;align-items:end;">
              <div>
                <label class="field-label">Text Color</label>
                <div class="insp-color-chip">
                  <input id="el-prop-textcolor" type="color" value="${escapeXml(curTextCol)}">
                  <span class="insp-color-hex" data-hex-for="el-prop-textcolor">${escapeXml(curTextCol)}</span>
                </div>
              </div>
              <div class="insp-seg" style="height:28px;">
                <button id="el-prop-bold" type="button" class="insp-seg-btn ${curWeight >= 600 ? 'active' : ''}" title="Bold (700)" aria-pressed="${curWeight >= 600 ? 'true' : 'false'}" style="font-weight:800;min-width:28px;">B</button>
                <button id="el-prop-italic" type="button" class="insp-seg-btn ${selEl.italic ? 'active' : ''}" title="Italic" aria-pressed="${selEl.italic ? 'true' : 'false'}" style="font-style:italic;min-width:28px;">I</button>
              </div>
            </div>
            ${elType === 'text' ? `
              <div>
                <label class="field-label">Align</label>
                <div id="el-prop-align" class="insp-seg" style="width:100%;" role="group" aria-label="Text Alignment">
                  <button type="button" class="insp-seg-btn ${curAlign === 'left' ? 'active' : ''}" data-el-align="left" title="Align Left" aria-label="Align Left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/></svg></button>
                  <button type="button" class="insp-seg-btn ${curAlign === 'center' ? 'active' : ''}" data-el-align="center" title="Align Center" aria-label="Align Center"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg></button>
                  <button type="button" class="insp-seg-btn ${curAlign === 'right' ? 'active' : ''}" data-el-align="right" title="Align Right" aria-label="Align Right"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="6" y1="18" x2="21" y2="18"/></svg></button>
                </div>
              </div>
            ` : ''}
          </div>
        `;
      }
    }

    // ── SECTION 3: BOX & BORDER ──
    let boxHtml = '';
    if (elType === 'frame') {
      boxHtml = `
        <div class="insp-sec">
          <div class="insp-sec-hd"><span>Box &amp; Border</span></div>
          <div class="grid-2">
            <div>
              <label class="field-label">Style</label>
              <select id="el-frame-style">
                <option value="solid" ${(selEl.frameStyle || 'solid') === 'solid' ? 'selected' : ''}>Solid</option>
                <option value="double" ${selEl.frameStyle === 'double' ? 'selected' : ''}>Double</option>
                <option value="dashed" ${selEl.frameStyle === 'dashed' ? 'selected' : ''}>Dashed</option>
              </select>
            </div>
            <div>
              <label class="field-label">Stroke Width</label>
              <input id="el-frame-width" type="number" step="0.5" min="0.5" max="8" value="${Number(selEl.strokeWidth || 1.6)}">
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label">Stroke Color</label>
              <div class="insp-color-chip">
                <input id="el-frame-stroke" type="color" value="${escapeXml(selEl.strokeColor || '#0f172a')}">
                <span class="insp-color-hex" data-hex-for="el-frame-stroke">${escapeXml(selEl.strokeColor || '#0f172a')}</span>
              </div>
            </div>
            <div>
              <label class="field-label">Fill Color</label>
              <div class="insp-color-chip">
                <input id="el-prop-fill" type="color" value="${escapeXml(curFill)}">
                <span class="insp-color-hex" data-hex-for="el-prop-fill">${escapeXml(curFill)}</span>
              </div>
            </div>
          </div>
          <label class="touch-btn sm" style="justify-content:flex-start;gap:7px;">
            <input id="el-frame-transparent" type="checkbox" class="lyr-vis-chk" ${selEl.transparentBg ? 'checked' : ''}>
            <span>Transparent Background</span>
          </label>
        </div>
      `;
    } else if (elType !== 'annotation') {
      boxHtml = `
        <div class="insp-sec">
          <div class="insp-sec-hd"><span>Box &amp; Border</span></div>
          <div class="grid-2" style="align-items:end;">
            <div>
              <label class="field-label">Fill Color</label>
              <div class="insp-color-chip">
                <input id="el-prop-fill" type="color" value="${escapeXml(curFill)}">
                <span class="insp-color-hex" data-hex-for="el-prop-fill">${escapeXml(curFill)}</span>
              </div>
            </div>
            <label class="touch-btn sm" style="justify-content:flex-start;gap:6px;height:28px;min-height:28px;">
              <input id="el-prop-transparent" type="checkbox" class="lyr-vis-chk" ${selEl.transparentBg ? 'checked' : ''}>
              <span>Transparent</span>
            </label>
          </div>
          <label class="touch-btn sm" style="justify-content:flex-start;gap:6px;min-height:28px;">
            <input id="el-prop-border" type="checkbox" class="lyr-vis-chk" ${borderChecked ? 'checked' : ''}>
            <span>Show Border</span>
          </label>
          <div id="el-border-style-row" class="grid-2 ${borderChecked ? '' : 'hidden'}">
            <div>
              <label class="field-label">Border Color</label>
              <div class="insp-color-chip">
                <input id="el-prop-border-col" type="color" value="${escapeXml(curBorderCol)}">
                <span class="insp-color-hex" data-hex-for="el-prop-border-col">${escapeXml(curBorderCol)}</span>
              </div>
            </div>
            <div>
              <label class="field-label">Border Width</label>
              <input id="el-prop-border-w" type="number" step="0.2" min="0.5" max="8" value="${curBorderW}">
            </div>
          </div>
        </div>
      `;
    }

    // ── SECTION 4: POSITION & SIZE (Collapsible) ──
    const posHtml = `
      <div class="insp-sec">
        <details class="nested-details">
          <summary><span>Position &amp; Size</span><span style="font-family:var(--ui-font-mono);font-size:10.5px;color:var(--ui-fg-subtle);margin-left:auto;">${Math.round(selEl.w)} × ${Math.round(selEl.h || 90)}</span></summary>
          <div class="nested-details-body">
            <div class="grid-2">
              <div>
                <label class="field-label">X</label>
                <input id="el-prop-x" type="number" value="${Math.round(selEl.x)}">
              </div>
              <div>
                <label class="field-label">Y</label>
                <input id="el-prop-y" type="number" value="${Math.round(selEl.y)}">
              </div>
            </div>
            <div class="grid-2">
              <div>
                <label class="field-label">Width (W)</label>
                <input id="el-prop-w" type="number" value="${Math.round(selEl.w)}">
              </div>
              <div>
                <label class="field-label">Height (H)</label>
                <input id="el-prop-h" type="number" value="${Math.round(selEl.h || 90)}">
              </div>
            </div>
          </div>
        </details>
      </div>
    `;

    bodyEl.innerHTML = `<div class="insp-sec"><div class="insp-sec-hd"><span>Content</span></div>${contentHtml}</div>${typoHtml}${boxHtml}${posHtml}`;

    const syncHex = (id, val) => {
      const sp = bodyEl.querySelector(`[data-hex-for="${id}"]`);
      if (sp) sp.textContent = String(val || '');
    };

    const bindNum = (id, key, minVal) => {
      const node = document.getElementById(id);
      if (!node) return;
      node.addEventListener('input', (e) => {
        if (e.target.value === '' || e.target.value === '-') return;
        const v = Number(e.target.value);
        if (!Number.isNaN(v)) {
          selEl[key] = minVal !== undefined ? Math.max(minVal, v) : v;
          saveStore();
          scheduleLayoutElementsRender();
        }
      });
    };
    bindNum('el-prop-x', 'x');
    bindNum('el-prop-y', 'y');
    bindNum('el-prop-w', 'w', 10);
    bindNum('el-prop-h', 'h', 10);
    bindNum('el-prop-size', 'fontSize', 6);
    bindNum('el-lg-title-size', 'titleFontSize', 6);
    bindNum('el-prop-border-w', 'borderWidth', 0.5);
    bindNum('el-prop-halowidth', 'haloWidth', 0);

    const bindDirect = (id, ev, prop, getVal, afterFn) => {
      const node = document.getElementById(id);
      if (node) {
        node.addEventListener(ev, (e) => {
          pushUndo({ kind: 'layout' });
          selEl[prop] = getVal(e);
          if (afterFn) afterFn(e);
          saveStore();
          scheduleLayoutElementsRender();
        });
      }
    };
    const bindVisualDirect = (id, ev, prop, getVal) => {
      const node = document.getElementById(id);
      if (node) {
        node.addEventListener(ev, (e) => {
          const v = getVal(e);
          selEl[prop] = v;
          syncHex(id, v);
          saveStore();
          scheduleLayoutElementsRender();
        });
      }
    };

    bindVisualDirect('el-prop-fill', 'input', 'fill', (e) => e.target.value);
    bindVisualDirect('el-prop-label', 'input', 'label', (e) => e.target.value);
    bindVisualDirect('el-prop-text', 'input', 'text', (e) => e.target.value);
    bindVisualDirect('el-prop-textcolor', 'input', 'textColor', (e) => e.target.value);
    bindVisualDirect('el-lg-title-color', 'input', 'titleColor', (e) => e.target.value);
    bindVisualDirect('el-prop-border-col', 'input', 'borderColor', (e) => e.target.value);
    bindVisualDirect('el-prop-halocolor', 'input', 'haloColor', (e) => e.target.value);
    bindDirect('el-prop-font', 'change', 'fontFamily', (e) => e.target.value);
    bindDirect('el-prop-weight', 'change', 'fontWeight', (e) => Number(e.target.value) || 400, (e) => {
      const w = Number(e.target.value) || 400;
      selEl.bold = w >= 600;
      const bBtn = document.getElementById('el-prop-bold');
      if (bBtn) {
        bBtn.classList.toggle('active', selEl.bold);
        bBtn.setAttribute('aria-pressed', String(selEl.bold));
      }
    });
    bindDirect('el-lg-title-weight', 'change', 'titleWeight', (e) => Number(e.target.value) || 700);
    bindDirect('el-prop-transparent', 'change', 'transparentBg', (e) => e.target.checked);
    bindDirect('el-prop-border', 'change', 'border', (e) => e.target.checked, (e) => {
      const row = document.getElementById('el-border-style-row');
      if (row) row.classList.toggle('hidden', !e.target.checked);
    });

    const boldBtn = document.getElementById('el-prop-bold');
    if (boldBtn) {
      boldBtn.addEventListener('click', () => {
        pushUndo({ kind: 'layout' });
        const nextBold = !((Number(selEl.fontWeight) || (selEl.bold ? 700 : 400)) >= 600);
        selEl.bold = nextBold;
        selEl.fontWeight = nextBold ? 700 : 400;
        boldBtn.classList.toggle('active', nextBold);
        boldBtn.setAttribute('aria-pressed', String(nextBold));
        const wSel = document.getElementById('el-prop-weight');
        if (wSel) wSel.value = String(selEl.fontWeight);
        saveStore();
        scheduleLayoutElementsRender();
      });
    }

    const italicBtn = document.getElementById('el-prop-italic');
    if (italicBtn) {
      italicBtn.addEventListener('click', () => {
        pushUndo({ kind: 'layout' });
        selEl.italic = !selEl.italic;
        italicBtn.classList.toggle('active', Boolean(selEl.italic));
        italicBtn.setAttribute('aria-pressed', selEl.italic ? 'true' : 'false');
        saveStore();
        scheduleLayoutElementsRender();
      });
    }

    bodyEl.querySelectorAll('[data-el-align]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = btn.getAttribute('data-el-align');
        pushUndo({ kind: 'layout' });
        selEl.align = a;
        bodyEl.querySelectorAll('[data-el-align]').forEach((b) => b.classList.toggle('active', b === btn));
        saveStore();
        scheduleLayoutElementsRender();
      });
    });

    bindVisualDirect('el-legend-title', 'input', 'title', (e) => e.target.value);
    bindVisualDirect('el-legend-note', 'input', 'rightNote', (e) => e.target.value);
    bindDirect('el-legend-cols', 'change', 'columns', (e) => Number(e.target.value) === 2 ? 2 : 1);
    bindVisualDirect('el-extra-color', 'input', 'color', (e) => e.target.value);
    bindVisualDirect('el-grid-sheets', 'input', 'sheets', (e) => window.TGISLayoutUnion ? window.TGISLayoutUnion.parseSheetTokens(e.target.value) : e.target.value.split(',').map((s) => s.trim()).filter(Boolean));
    bindDirect('el-img-fit', 'change', 'fit', (e) => e.target.value);
    bindDirect('el-frame-style', 'change', 'frameStyle', (e) => e.target.value);
    bindVisualDirect('el-frame-stroke', 'input', 'strokeColor', (e) => e.target.value);
    bindVisualDirect('el-frame-width', 'input', 'strokeWidth', (e) => Math.max(0.5, Number(e.target.value) || 1.6));
    bindDirect('el-frame-transparent', 'change', 'transparentBg', (e) => e.target.checked);
    const upImgBtn = document.getElementById('btn-el-upload-img');
    if (upImgBtn) {
      upImgBtn.addEventListener('click', () => {
        const inp = document.getElementById('input-layout-el-img');
        if (inp) { inp.value = ''; inp.click(); }
      });
    }

    const syncLgBtn = document.getElementById('btn-lg-sync-layer');
    if (syncLgBtn) {
      syncLgBtn.addEventListener('click', () => {
        const lyrId = document.getElementById('lg-import-layer-sel').value;
        const lyr = projData.layers.find((l) => l.id === lyrId);
        if (!lyr) return;
        pushUndo({ kind: 'layout' });
        if (lyr.symbology.mode === 'categorized' && (lyr.symbology.categorized.categories || []).length) {
          lyr.symbology.categorized.categories.forEach((c) => {
            if (c.visible === false) return;
            selEl.items.push({
              symbol: 'fill',
              color: c.fillColor,
              strokeColor: c.strokeColor || '#0f172a',
              fillOpacity: c.fillOpacity ?? 0.85,
              text: `${c.label || c.value}: {${c.value}} km² ({${c.value}_pct}%)`
            });
          });
        } else {
          const s = lyr.symbology.single;
          const isOutline = (s.fillOpacity ?? 0) <= 0.05;
          selEl.items.push({
            symbol: isOutline ? 'outline' : 'fill',
            color: s.fillColor,
            strokeColor: s.strokeColor,
            fillOpacity: s.fillOpacity ?? 0.8,
            text: `${lyr.name} ({total} km²)`
          });
        }
        saveStore();
        renderLayoutElementsOnly(projData, vars);
        renderLayoutSidebar(projData, vars);
      });
    }

    const addLgRowBtn = document.getElementById('btn-add-legend-row');
    if (addLgRowBtn) {
      addLgRowBtn.addEventListener('click', () => {
        pushUndo({ kind: 'layout' });
        selEl.items.push({
          symbol: 'fill',
          color: '#2563eb',
          strokeColor: '#1e3a8a',
          text: 'New Legend Item'
        });
        saveStore();
        renderLayoutElementsOnly(projData, vars);
        renderLayoutSidebar(projData, vars);
      });
    }

    bodyEl.querySelectorAll('[data-lg-sym]').forEach((el) => {
      el.addEventListener('change', (e) => {
        pushUndo({ kind: 'layout' });
        selEl.items[Number(e.target.getAttribute('data-lg-sym'))].symbol = e.target.value;
        saveStore();
        scheduleLayoutElementsRender();
      });
    });
    bodyEl.querySelectorAll('[data-lg-col]').forEach((el) => {
      el.addEventListener('input', (e) => {
        selEl.items[Number(e.target.getAttribute('data-lg-col'))].color = e.target.value;
        saveStore();
        scheduleLayoutElementsRender();
      });
    });
    bodyEl.querySelectorAll('[data-lg-sc]').forEach((el) => {
      el.addEventListener('input', (e) => {
        selEl.items[Number(e.target.getAttribute('data-lg-sc'))].strokeColor = e.target.value;
        saveStore();
        scheduleLayoutElementsRender();
      });
    });
    bodyEl.querySelectorAll('[data-lg-txt]').forEach((el) => {
      el.addEventListener('input', (e) => {
        selEl.items[Number(e.target.getAttribute('data-lg-txt'))].text = e.target.value;
        saveStore();
        scheduleLayoutElementsRender();
      });
    });
    bodyEl.querySelectorAll('[data-lg-bold]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-lg-bold'));
        pushUndo({ kind: 'layout' });
        selEl.items[i].bold = !selEl.items[i].bold;
        btn.classList.toggle('active', Boolean(selEl.items[i].bold));
        btn.setAttribute('aria-pressed', selEl.items[i].bold ? 'true' : 'false');
        saveStore();
        scheduleLayoutElementsRender();
      });
    });
    bodyEl.querySelectorAll('[data-lg-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-lg-up'));
        if (i > 0) {
          pushUndo({ kind: 'layout' });
          [selEl.items[i - 1], selEl.items[i]] = [selEl.items[i], selEl.items[i - 1]];
          saveStore();
          renderLayoutElementsOnly(projData, vars);
          renderLayoutSidebar(projData, vars);
        }
      });
    });
    bodyEl.querySelectorAll('[data-lg-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-lg-down'));
        if (i < selEl.items.length - 1) {
          pushUndo({ kind: 'layout' });
          [selEl.items[i + 1], selEl.items[i]] = [selEl.items[i], selEl.items[i + 1]];
          saveStore();
          renderLayoutElementsOnly(projData, vars);
          renderLayoutSidebar(projData, vars);
        }
      });
    });
    bodyEl.querySelectorAll('[data-lg-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-lg-del'));
        pushUndo({ kind: 'layout' });
        selEl.items.splice(i, 1);
        saveStore();
        renderLayoutElementsOnly(projData, vars);
        renderLayoutSidebar(projData, vars);
      });
    });
  }

  // Element stack order
  const stackEl = document.getElementById('layout-element-list');
  const elements = projData.layoutElements || [];
  stackEl.innerHTML = elements.map((el, idx) => {
    const active = el.id === selectedElementId;
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;padding:6px 8px;border-radius:9px;border:1px solid ${active ? 'rgba(36, 87, 167, 0.28)' : 'var(--bd-hairline)'};background:${active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};">
        <button type="button" data-pick-el="${escapeXml(el.id)}" style="flex:1;text-align:left;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:none;background:transparent;color:var(--fg-main);font-family:inherit;cursor:pointer;touch-action:manipulation;">
          ${escapeXml(el.label || el.id)}
        </button>
        <button type="button" data-move-up="${idx}" class="touch-btn sm" ${idx === 0 ? 'disabled' : ''} title="Move Up" aria-label="Move Up" style="padding:4px 6px;"><span aria-hidden="true" class="ms-icon" style="font-size:15px;">arrow_upward</span></button>
        <button type="button" data-move-down="${idx}" class="touch-btn sm" ${idx === elements.length - 1 ? 'disabled' : ''} title="Move Down" aria-label="Move Down" style="padding:4px 6px;"><span aria-hidden="true" class="ms-icon" style="font-size:15px;">arrow_downward</span></button>
      </div>
    `;
  }).join('');

  stackEl.querySelectorAll('[data-pick-el]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedElementId = btn.getAttribute('data-pick-el');
      reportInteractionMode = 'box';
      syncReportModeButtons();
      if (typeof window.__tgisSetLayoutDockTab === 'function') window.__tgisSetLayoutDockTab('el');
      renderLayoutElementsOnly(projData, vars);
      renderLayoutSidebar(projData, vars);
    });
  });
  stackEl.querySelectorAll('[data-move-up]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-move-up'));
      if (idx > 0) {
        pushUndo({ kind: 'layout' });
        [elements[idx - 1], elements[idx]] = [elements[idx], elements[idx - 1]];
        saveStore();
        renderLayoutElementsOnly(projData, vars);
        renderLayoutSidebar(projData, vars);
      }
    });
  });
  stackEl.querySelectorAll('[data-move-down]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-move-down'));
      if (idx < elements.length - 1) {
        pushUndo({ kind: 'layout' });
        [elements[idx + 1], elements[idx]] = [elements[idx], elements[idx + 1]];
        saveStore();
        renderLayoutElementsOnly(projData, vars);
        renderLayoutSidebar(projData, vars);
      }
    });
  });

  // Dynamic variables hint (collapsible so sidebar stays clean)
  const availableTokens = Object.keys(vars).map((k) => `<code>{${escapeXml(k)}}</code>`).join(' ');
  document.getElementById('placeholder-help-box').innerHTML = `<details style="margin-top:4px;"><summary style="cursor:pointer;font-weight:600;color:var(--fg-muted);">Dynamic Variables</summary><div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;">${availableTokens}</div></details>`;
}

// =====================================================================

const reportSvg = document.getElementById('report-svg');
let repPinched = false;
let repPinchTarget = 'map';
let repWheelSaveTimer = null;

// Independent Document Paper View state (Zoom & Pan whole sheet without moving map frame)
const paperView = { scale: 1, tx: 0, ty: 0 };
let paperRedrawTimer = null;
let lastNonPaperReportMode = 'map';

function clampPaperView() {
  paperView.scale = Math.max(0.5, Math.min(4, Number(paperView.scale) || 1));
  const stage = document.getElementById('repStage');
  if (stage && paperView.scale > 1.005) {
    const maxX = Math.round((stage.clientWidth * (paperView.scale - 1)) / 2 + stage.clientWidth * 0.35);
    const maxY = Math.round((stage.clientHeight * (paperView.scale - 1)) / 2 + stage.clientHeight * 0.35);
    paperView.tx = Math.max(-maxX, Math.min(maxX, paperView.tx));
    paperView.ty = Math.max(-maxY, Math.min(maxY, paperView.ty));
  } else {
    paperView.tx = 0;
    paperView.ty = 0;
  }
}

function syncPaperZoomHudUI() {
  const readout = document.getElementById('btn-paper-zoom-reset');
  if (readout) {
    const isFit = Math.abs(paperView.scale - 1) < 0.01 && Math.abs(paperView.tx) < 2 && Math.abs(paperView.ty) < 2;
    readout.textContent = isFit ? 'Fit' : `${Math.round(paperView.scale * 100)}%`;
  }
  document.querySelectorAll('.paper-zoom-btn[data-paper-zoom]').forEach((b) => {
    const match = Math.abs(Number(b.getAttribute('data-paper-zoom')) - paperView.scale) < 0.05;
    b.classList.toggle('active', match);
    b.setAttribute('aria-pressed', String(match));
  });
}

function applyPaperViewTransform(redrawDelayMs) {
  const stage = document.getElementById('repStage');
  const wrap = document.getElementById('report-paper-wrap');
  if (!stage || !wrap) return;
  clampPaperView();
  const isTransformed = Math.abs(paperView.scale - 1) > 0.005 || Math.abs(paperView.tx) > 0.5 || Math.abs(paperView.ty) > 0.5;
  stage.classList.toggle('is-paper-zoomed', paperView.scale > 1.01);
  wrap.style.width = '100%';
  wrap.style.height = '100%';
  wrap.style.flexShrink = '';
  wrap.style.transformOrigin = 'center center';
  wrap.style.transform = isTransformed
    ? `translate3d(${paperView.tx.toFixed(1)}px, ${paperView.ty.toFixed(1)}px, 0) scale(${paperView.scale.toFixed(4)})`
    : '';
  syncPaperZoomHudUI();

  if (redrawDelayMs === false) return;
  if (paperRedrawTimer) clearTimeout(paperRedrawTimer);
  const doRedraw = () => {
    paperRedrawTimer = null;
    if (typeof currentProject === 'function') {
      const proj = currentProject();
      if (proj && store.activePage === 'layout') renderLayoutMapCanvas(proj);
    }
  };
  if (!redrawDelayMs) {
    requestAnimationFrame(doRedraw);
  } else {
    paperRedrawTimer = setTimeout(doRedraw, redrawDelayMs);
  }
}

function zoomPaperAround(clientX, clientY, nextScale, redrawDelayMs) {
  const wrap = document.getElementById('report-paper-wrap');
  const prevScale = paperView.scale || 1;
  const clamped = Math.max(0.5, Math.min(4, Number(nextScale) || 1));
  if (wrap && clamped > 1.005) {
    const wRect = wrap.getBoundingClientRect();
    const cx = wRect.left + wRect.width / 2;
    const cy = wRect.top + wRect.height / 2;
    const fx = clientX - cx;
    const fy = clientY - cy;
    const ratio = clamped / prevScale;
    paperView.tx += fx * (1 - ratio);
    paperView.ty += fy * (1 - ratio);
  } else if (clamped <= 1.005) {
    paperView.tx = 0;
    paperView.ty = 0;
  }
  paperView.scale = clamped;
  applyPaperViewTransform(redrawDelayMs);
}

function enterPaperViewMode() {
  if (reportInteractionMode !== 'paper') {
    lastNonPaperReportMode = reportInteractionMode === 'box' ? 'box' : 'map';
    reportInteractionMode = 'paper';
    activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: '' };
    syncReportModeButtons();
    const p = currentProject();
    if (p) {
      renderLayoutElementsOnly(p);
      renderLayoutFrameHandles(p);
      renderLayoutGuides(p);
    }
  }
}

// Prevent native Windows/Chromium middle-click autoscroll icon on Print Layout SVG
reportSvg.addEventListener('mousedown', (e) => {
  if (e.button === 1) e.preventDefault();
});
reportSvg.addEventListener('auxclick', (e) => {
  if (e.button === 1) e.preventDefault();
});

function isReportPalmTouch(e) {
  return Boolean(e && e.pointerType === 'touch' && ((e.width || 0) > 70 || (e.height || 0) > 70));
}

reportSvg.addEventListener('pointerdown', (e) => {
  const ptrType = e.pointerType || 'mouse';
  const isMiddleMouse = ptrType === 'mouse' && e.button === 1;
  if (ptrType === 'mouse' && e.button !== 0 && !isMiddleMouse) return;
  if (isReportPalmTouch(e)) return;

  const projData = currentProject();
  const [sx, sy] = svgPoint(reportSvg, e.clientX, e.clientY);

  repPointers.set(e.pointerId, { sx, sy, clientX: e.clientX, clientY: e.clientY });

  // 2 fingers -> pinch-to-zoom Paper (in Paper/Box mode) or Map (in Pan Map mode)
  if (repPointers.size >= 2) {
    repDrag = null;
    repPinched = true;
    repPinchTarget = reportInteractionMode === 'map' ? 'map' : 'paper';
    return;
  }

  // PC Mouse Middle-Button (Scroll-wheel press) -> Pan Map (in Map mode) or Pan Paper (in Paper/zoomed Box mode)
  if (isMiddleMouse) {
    if (e.cancelable) e.preventDefault();
    if (reportInteractionMode === 'map') {
      try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
      reportSvg.style.cursor = 'grabbing';
      const view = projData.reportMapView || (projData.reportMapView = { zoom: 1, panX: 0, panY: 0 });
      repDrag = { kind: 'pan-map', startX: sx, startY: sy, origPanX: Number(view.panX) || 0, origPanY: Number(view.panY) || 0, moved: false };
    } else if (reportInteractionMode === 'paper' || paperView.scale > 1.01) {
      try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
      reportSvg.style.cursor = 'grabbing';
      repDrag = {
        kind: 'pan-paper',
        startClientX: e.clientX,
        startClientY: e.clientY,
        origTx: paperView.tx,
        origTy: paperView.ty,
        moved: false
      };
    } else {
      repPointers.delete(e.pointerId);
    }
    return;
  }

  // Dedicated Document Paper Pan mode (never moves map frame)
  if (reportInteractionMode === 'paper') {
    try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
    reportSvg.style.cursor = 'grabbing';
    repDrag = {
      kind: 'pan-paper',
      startClientX: e.clientX,
      startClientY: e.clientY,
      origTx: paperView.tx,
      origTy: paperView.ty,
      moved: false
    };
    return;
  }

  // Only interact with Title/Legend boxes & Map Frame handles when in "Edit Boxes / Frame" mode
  if (reportInteractionMode === 'box') {
    const resizeId = e.target && e.target.getAttribute && e.target.getAttribute('data-resize-el');
    if (resizeId) {
      const el = (projData.layoutElements || []).find((item) => item.id === resizeId);
      if (el) {
        try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
        selectedElementId = el.id;
        if (typeof window.__tgisSetLayoutDockTab === 'function') window.__tgisSetLayoutDockTab('el');
        repDrag = {
          kind: 'resize-box',
          el,
          startX: sx,
          startY: sy,
          origW: Number(el.w) || 220,
          origH: Number(el.h) || 100,
          beforeLayoutJson: JSON.stringify(projData.layoutElements || []),
          moved: false
        };
        renderLayoutElementsOnly(projData);
      }
      return;
    }

    const elGroup = e.target && e.target.closest && e.target.closest('[data-layout-el]');
    if (elGroup) {
      const elId = elGroup.getAttribute('data-layout-el');
      const el = (projData.layoutElements || []).find((item) => item.id === elId);
      if (el) {
        try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
        const changedSel = selectedElementId !== el.id;
        selectedElementId = el.id;
        if (typeof window.__tgisSetLayoutDockTab === 'function') window.__tgisSetLayoutDockTab('el');
        repDrag = {
          kind: 'move-box',
          el,
          startX: sx,
          startY: sy,
          origX: Number(el.x) || 0,
          origY: Number(el.y) || 0,
          beforeLayoutJson: JSON.stringify(projData.layoutElements || []),
          moved: false,
          changedSel
        };
        renderLayoutElementsOnly(projData);
      }
      return;
    }

    const frameHandle = e.target && e.target.getAttribute && e.target.getAttribute('data-frame-handle');
    if (frameHandle) {
      try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
      const fr = getReportFrame(projData);
      repDrag = {
        kind: 'resize-frame',
        handle: frameHandle,
        startX: sx,
        startY: sy,
        origX: fr.fX,
        origY: fr.fY,
        origW: fr.frameW,
        origH: fr.frameH,
        beforeViewJson: JSON.stringify(projData.reportMapView || { zoom: 1, panX: 0, panY: 0 }),
        moved: false
      };
      activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: `Frame: ${Math.round(fr.frameW)} × ${Math.round(fr.frameH)}` };
      renderLayoutFrameHandles(projData);
      renderLayoutGuides(projData);
      return;
    }

    // Empty paper area in Edit Boxes mode: pan paper if zoomed, never accidentally move map
    if (paperView.scale > 1.01) {
      try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
      reportSvg.style.cursor = 'grabbing';
      repDrag = {
        kind: 'pan-paper',
        startClientX: e.clientX,
        startClientY: e.clientY,
        origTx: paperView.tx,
        origTy: paperView.ty,
        moved: false
      };
    }
    return;
  }

  if (repPointers.size === 1) {
    try { reportSvg.setPointerCapture(e.pointerId); } catch (_) {}
    if (reportInteractionMode === 'map') reportSvg.style.cursor = 'grabbing';
    const view = projData.reportMapView || (projData.reportMapView = { zoom: 1, panX: 0, panY: 0 });
    repDrag = { kind: 'pan-map', startX: sx, startY: sy, origPanX: Number(view.panX) || 0, origPanY: Number(view.panY) || 0, moved: false };
  }
});

reportSvg.addEventListener('pointermove', (e) => {
  if (isReportPalmTouch(e)) {
    if (repPointers.has(e.pointerId)) handleReportPointerEnd(e);
    return;
  }
  const projData = currentProject();
  const fr = getReportFrame(projData);
  const pageW = fr.pageW;
  const pageH = fr.pageH;
  const [sx, sy] = svgPoint(reportSvg, e.clientX, e.clientY);
  const p = repPointers.get(e.pointerId);
  if (!p) return;

  if (repPointers.size === 2) {
    repDrag = null;
    repPinched = true;
    const others = [...repPointers.entries()].filter(([id]) => id !== e.pointerId);
    if (others.length === 1) {
      const [, o] = others[0];
      if (repPinchTarget === 'paper') {
        const dist0 = Math.hypot(p.clientX - o.clientX, p.clientY - o.clientY);
        const dist1 = Math.hypot(e.clientX - o.clientX, e.clientY - o.clientY);
        const mid0X = (p.clientX + o.clientX) / 2;
        const mid0Y = (p.clientY + o.clientY) / 2;
        const mid1X = (e.clientX + o.clientX) / 2;
        const mid1Y = (e.clientY + o.clientY) / 2;
        paperView.tx += (mid1X - mid0X);
        paperView.ty += (mid1Y - mid0Y);
        if (dist0 > 2) {
          zoomPaperAround(mid1X, mid1Y, paperView.scale * (dist1 / dist0), 160);
        } else {
          applyPaperViewTransform(160);
        }
      } else {
        const dist0 = Math.hypot(p.sx - o.sx, p.sy - o.sy);
        const dist1 = Math.hypot(sx - o.sx, sy - o.sy);
        if (dist0 > 2) {
          zoomReportMapAround(projData, (sx + o.sx) / 2, (sy + o.sy) / 2, dist1 / dist0, true);
        }
      }
    }
    p.sx = sx;
    p.sy = sy;
    p.clientX = e.clientX;
    p.clientY = e.clientY;
    return;
  }

  if (!repDrag) {
    p.sx = sx;
    p.sy = sy;
    p.clientX = e.clientX;
    p.clientY = e.clientY;
    return;
  }

  if (repDrag.kind === 'pan-paper') {
    const cdx = e.clientX - repDrag.startClientX;
    const cdy = e.clientY - repDrag.startClientY;
    if (!repDrag.moved && Math.hypot(cdx, cdy) >= 2) repDrag.moved = true;
    paperView.tx = repDrag.origTx + cdx;
    paperView.ty = repDrag.origTy + cdy;
    applyPaperViewTransform(false);
    p.clientX = e.clientX;
    p.clientY = e.clientY;
    return;
  }

  const dx = sx - repDrag.startX;
  const dy = sy - repDrag.startY;
  if (!repDrag.moved && Math.hypot(dx, dy) >= 2) {
    repDrag.moved = true;
  }

  const snapTol = 7;

  if (repDrag.kind === 'pan-map') {
    const view = projData.reportMapView;
    view.panX = Math.round(repDrag.origPanX + dx);
    view.panY = Math.round(repDrag.origPanY + dy);
    scheduleLayoutMapAndGridRender();
  } else if (repDrag.kind === 'resize-frame') {
    const h = repDrag.handle;
    const minSize = 140;
    const edgePad = 12;
    let x1 = repDrag.origX;
    let y1 = repDrag.origY;
    let x2 = repDrag.origX + repDrag.origW;
    let y2 = repDrag.origY + repDrag.origH;

    if (h.includes('w')) x1 = Math.max(edgePad, Math.min(x2 - minSize, repDrag.origX + dx));
    if (h.includes('e')) x2 = Math.min(pageW - edgePad, Math.max(x1 + minSize, repDrag.origX + repDrag.origW + dx));
    if (h.includes('n')) y1 = Math.max(edgePad, Math.min(y2 - minSize, repDrag.origY + dy));
    if (h.includes('s')) y2 = Math.min(pageH - edgePad, Math.max(y1 + minSize, repDrag.origY + repDrag.origH + dy));

    let snapCx = false;
    let snapCy = false;
    if (showLayoutGuides) {
      // Soft-snap dragged edge so frame becomes horizontally/vertically centered on page
      if (h.includes('w') && !h.includes('e') && Math.abs((pageW - x2) - x1) <= snapTol) {
        x1 = pageW - x2;
        snapCx = true;
      } else if (h.includes('e') && !h.includes('w') && Math.abs((pageW - x2) - x1) <= snapTol) {
        x2 = pageW - x1;
        snapCx = true;
      }
      if (h.includes('n') && !h.includes('s') && Math.abs((pageH - y2) - y1) <= snapTol) {
        y1 = pageH - y2;
        snapCy = true;
      } else if (h.includes('s') && !h.includes('n') && Math.abs((pageH - y2) - y1) <= snapTol) {
        y2 = pageH - y1;
        snapCy = true;
      }
    }

    const view = projData.reportMapView || (projData.reportMapView = { zoom: 1, panX: 0, panY: 0 });
    view.customFrameX = Math.round(x1);
    view.customFrameY = Math.round(y1);
    view.customFrameW = Math.round(Math.max(minSize, x2 - x1));
    view.customFrameH = Math.round(Math.max(minSize, y2 - y1));
    activeSnapGuides = {
      cx: snapCx,
      cy: snapCy,
      frameCx: false,
      badge: `Frame: ${view.customFrameW} × ${view.customFrameH}`
    };
    scheduleLayoutMapAndGridRender();
  } else if (repDrag.kind === 'move-box') {
    const elW = Number(repDrag.el.w) || 200;
    const elH = Number(repDrag.el.h) || 80;
    let nextX = Math.max(8, Math.min(pageW - elW - 8, repDrag.origX + dx));
    let nextY = Math.max(8, Math.min(pageH - elH - 8, repDrag.origY + dy));
    let snapCx = false;
    let snapCy = false;
    let snapFrameCx = false;

    if (showLayoutGuides) {
      const boxCx = nextX + elW / 2;
      const boxCy = nextY + elH / 2;
      if (Math.abs(boxCx - pageW / 2) <= snapTol) {
        nextX = (pageW - elW) / 2;
        snapCx = true;
      } else if (Math.abs(fr.frameCx - pageW / 2) > 4 && Math.abs(boxCx - fr.frameCx) <= snapTol) {
        nextX = fr.frameCx - elW / 2;
        snapFrameCx = true;
      }
      if (Math.abs(boxCy - pageH / 2) <= snapTol) {
        nextY = (pageH - elH) / 2;
        snapCy = true;
      }
    }

    repDrag.el.x = Math.round(nextX);
    repDrag.el.y = Math.round(nextY);
    activeSnapGuides = { cx: snapCx, cy: snapCy, frameCx: snapFrameCx, badge: '' };
    scheduleLayoutElementsRender();
  } else if (repDrag.kind === 'resize-box') {
    let nextW = Math.max(120, Math.min(pageW - (Number(repDrag.el.x) || 0) - 8, repDrag.origW + dx));
    let nextH = Math.max(50, Math.min(pageH - (Number(repDrag.el.y) || 0) - 8, repDrag.origH + dy));
    let snapCx = false;
    if (showLayoutGuides) {
      const ex = Number(repDrag.el.x) || 0;
      // Snap width so box becomes symmetrically centered on the page
      if (Math.abs((pageW - (ex + nextW)) - ex) <= snapTol) {
        nextW = pageW - ex * 2;
        snapCx = true;
      }
    }
    repDrag.el.w = Math.round(Math.max(120, nextW));
    repDrag.el.h = Math.round(Math.max(50, nextH));
    activeSnapGuides = { cx: snapCx, cy: false, frameCx: false, badge: `${repDrag.el.w} × ${repDrag.el.h}` };
    scheduleLayoutElementsRender();
  }

  p.sx = sx;
  p.sy = sy;
  p.clientX = e.clientX;
  p.clientY = e.clientY;
});

function handleReportPointerEnd(e) {
  repPointers.delete(e.pointerId);
  try {
    if (reportSvg.hasPointerCapture && reportSvg.hasPointerCapture(e.pointerId)) {
      reportSvg.releasePointerCapture(e.pointerId);
    }
  } catch (_) {}

  reportSvg.style.cursor = (reportInteractionMode === 'map' || reportInteractionMode === 'paper') ? 'grab' : 'default';

  if (repPointers.size === 0 && repPinched) {
    repPinched = false;
    if (repPinchTarget === 'paper') {
      applyPaperViewTransform(0);
    } else {
      const projData = currentProject();
      saveStore();
      syncLayoutViewInputs(projData);
    }
    return;
  }

  if (repDrag) {
    const ds = repDrag;
    repDrag = null;
    activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: '' };
    if (ds.kind === 'pan-paper') {
      if (ds.moved) applyPaperViewTransform(0);
      return;
    }
    const projData = currentProject();
    if (ds.kind === 'pan-map') {
      if (ds.moved) {
        saveStore();
        syncLayoutViewInputs(projData);
      }
    } else if (ds.kind === 'resize-frame') {
      if (ds.moved && ds.beforeViewJson) {
        undoStack.push({
          projectId: projData.id,
          kind: 'layout-view',
          reportMapView: JSON.parse(ds.beforeViewJson)
        });
        if (undoStack.length > 25) undoStack.shift();
        saveStore();
      }
      renderLayoutMapCanvas(projData);
      renderLayoutGridTicks(projData);
      syncLayoutFrameInputs(projData);
    } else {
      if (ds.moved && ds.beforeLayoutJson) {
        undoStack.push({
          projectId: projData.id,
          kind: 'layout',
          layoutElements: JSON.parse(ds.beforeLayoutJson)
        });
        if (undoStack.length > 25) undoStack.shift();
        saveStore();
      }
      const vars = cachedLayoutVars || buildPlaceholderMap(projData);
      renderLayoutElementsOnly(projData, vars);
      renderLayoutGuides(projData);
      renderLayoutSidebar(projData, vars);
    }
  }
}

reportSvg.addEventListener('pointerup', handleReportPointerEnd);
reportSvg.addEventListener('pointercancel', handleReportPointerEnd);
reportSvg.addEventListener('lostpointercapture', handleReportPointerEnd);
const handleGlobalReportPointerEnd = (e) => {
  if (e.target === reportSvg || (reportSvg && reportSvg.contains && reportSvg.contains(e.target))) return;
  if (repPointers.has(e.pointerId)) {
    handleReportPointerEnd(e);
  }
};
window.addEventListener('pointerup', handleGlobalReportPointerEnd, true);
window.addEventListener('pointercancel', handleGlobalReportPointerEnd, true);
window.addEventListener('blur', () => {
  if (repPointers.size === 0 && !repDrag && !repPinched) return;
  repPointers.forEach((_, pid) => {
    try {
      if (reportSvg.hasPointerCapture && reportSvg.hasPointerCapture(pid)) {
        reportSvg.releasePointerCapture(pid);
      }
    } catch (_) {}
  });
  repPointers.clear();
  repDrag = null;
  repPinched = false;
  activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: '' };
  reportSvg.style.cursor = (reportInteractionMode === 'map' || reportInteractionMode === 'paper') ? 'grab' : 'default';
});
reportSvg.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (reportInteractionMode === 'paper' || reportInteractionMode === 'box' || e.ctrlKey || e.metaKey) {
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomPaperAround(e.clientX, e.clientY, paperView.scale * factor, 160);
    return;
  }
  const projData = currentProject();
  const [sx, sy] = svgPoint(reportSvg, e.clientX, e.clientY);
  zoomReportMapAround(projData, sx, sy, e.deltaY < 0 ? 1.15 : 1 / 1.15, true);
  if (repWheelSaveTimer) clearTimeout(repWheelSaveTimer);
  repWheelSaveTimer = setTimeout(() => {
    repWheelSaveTimer = null;
    saveStore();
    syncLayoutViewInputs(currentProject());
  }, 180);
}, { passive: false });


async function loadTileImageForExport(url) {
  const cached = basemapTileCache.get(url);
  if (cached && cached.status === 'loaded' && cached.img.naturalWidth > 0) {
    return cached.img;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctrl.signal });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = objUrl;
      });
      return img;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function preloadBasemapTilesForExport(projData, scaleMul) {
  if (!(projData.basemap && projData.basemap.enabled)) {
    return { tileMap: null, total: 0, failed: 0 };
  }
  const fr = getReportFrame(projData);
  const repProj = getReportProjection(projData);
  const repBounds = {
    minLon: Math.min(repProj.toLon(fr.fX), repProj.toLon(fr.fX + fr.frameW)),
    maxLon: Math.max(repProj.toLon(fr.fX), repProj.toLon(fr.fX + fr.frameW)),
    minLat: Math.min(repProj.toLat(fr.fY + fr.frameH), repProj.toLat(fr.fY)),
    maxLat: Math.max(repProj.toLat(fr.fY + fr.frameH), repProj.toLat(fr.fY))
  };
  const specs = computeBasemapTileSpecs(repProj, { tx: 0, ty: 0, k: scaleMul }, repBounds, {
    maxTiles: 450,
    pad: 0.6,
    styleId: (projData.basemap && projData.basemap.style) || 'esri_sat'
  });
  if (!specs.length) return { tileMap: new Map(), total: 0, failed: 0 };

  const tileMap = new Map();
  const queue = [...specs];
  let done = 0, failed = 0;
  const worker = async () => {
    while (queue.length) {
      const spec = queue.shift();
      try {
        const img = await loadTileImageForExport(spec.url);
        tileMap.set(spec.url, img);
      } catch (_) {
        failed++;
      }
      done++;
      if (done % 8 === 0 || done === specs.length) {
        showStatus(`Preparing satellite tiles for JPG… ${done}/${specs.length}`, false);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { tileMap, total: specs.length, failed };
}

function drawReportOverlaysToCanvas(ctx, projData, vars) {
  const fr = getReportFrame(projData);
  const opts = projData.reportOptions || {};
  const fscale = Number(opts.fscale) || 1.15;
  const fontFamily = opts.fontFamily || "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

  // 1. Map Frame Border
  ctx.save();
  ctx.strokeStyle = '#182536';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(fr.fX, fr.fY, fr.frameW, fr.frameH);
  ctx.restore();

  // 2. DMS Grid Ticks & Edge Labels
  if (opts.showDmsGrid !== false) {
    const proj = getReportProjection(projData);
    const stepDeg = Math.max(0.0005, Number(projData.dmsStepDeg) || 0.5);
    const dmsOffset = Number(opts.dmsOffset !== undefined ? opts.dmsOffset : 18);
    const leftEdge = fr.fX;
    const topEdge = fr.fY;
    const rightEdge = fr.fX + fr.frameW;
    const bottomEdge = fr.fY + fr.frameH;
    const edges = opts.gridEdges || { left: true, bottom: true, top: false, right: false };

    ctx.save();
    ctx.strokeStyle = '#0f172a';
    ctx.fillStyle = '#0f172a';
    ctx.lineWidth = 1.4;
    ctx.font = `700 ${(12 * fscale).toFixed(1)}px ${fontFamily}`;
    ctx.textBaseline = 'middle';

    const lonMin = proj.toLon(leftEdge);
    const lonMax = proj.toLon(rightEdge);
    const firstLon = Math.ceil((Math.min(lonMin, lonMax) - 1e-9) / stepDeg) * stepDeg;
    const lastLon = Math.max(lonMin, lonMax) + 1e-9;

    let safetyLon = 0;
    for (let lo = firstLon; lo <= lastLon && safetyLon < 80; lo += stepDeg, safetyLon++) {
      const x = proj.px(lo);
      if (x >= leftEdge + 14 && x <= rightEdge - 14) {
        const dmsText = formatDms(lo, 'lon');
        if (edges.bottom) {
          const ty = Math.max(8, Math.min(fr.pageH - 8, bottomEdge + dmsOffset));
          ctx.beginPath();
          ctx.moveTo(x, bottomEdge);
          ctx.lineTo(x, bottomEdge + 7);
          ctx.stroke();
          drawCanvasTextAligned(ctx, dmsText, x, ty, 'center');
        }
        if (edges.top) {
          const ty = Math.max(8, Math.min(fr.pageH - 8, topEdge - dmsOffset));
          ctx.beginPath();
          ctx.moveTo(x, topEdge - 7);
          ctx.lineTo(x, topEdge);
          ctx.stroke();
          drawCanvasTextAligned(ctx, dmsText, x, ty, 'center');
        }
      }
    }

    const latA = proj.toLat(bottomEdge);
    const latB = proj.toLat(topEdge);
    const latMin = Math.min(latA, latB);
    const latMax = Math.max(latA, latB);
    const firstLat = Math.ceil((latMin - 1e-9) / stepDeg) * stepDeg;

    let safetyLat = 0;
    for (let la = firstLat; la <= latMax + 1e-9 && safetyLat < 80; la += stepDeg, safetyLat++) {
      const y = proj.py(la);
      if (y >= topEdge + 16 && y <= bottomEdge - 16) {
        const dmsText = formatDms(la, 'lat');
        if (edges.left) {
          const tx = Math.max(8, Math.min(fr.pageW - 8, leftEdge - dmsOffset));
          ctx.beginPath();
          ctx.moveTo(leftEdge - 7, y);
          ctx.lineTo(leftEdge, y);
          ctx.stroke();
          ctx.save();
          ctx.translate(tx, y);
          ctx.rotate(-Math.PI / 2);
          drawCanvasTextAligned(ctx, dmsText, 0, 0, 'center');
          ctx.restore();
        }
        if (edges.right) {
          const tx = Math.max(8, Math.min(fr.pageW - 8, rightEdge + dmsOffset));
          ctx.beginPath();
          ctx.moveTo(rightEdge, y);
          ctx.lineTo(rightEdge + 7, y);
          ctx.stroke();
          ctx.save();
          ctx.translate(tx, y);
          ctx.rotate(Math.PI / 2);
          drawCanvasTextAligned(ctx, dmsText, 0, 0, 'center');
          ctx.restore();
        }
      }
    }
    ctx.restore();
  }

  // 2b. Page Border (if enabled)
  if (window.TGISLayoutUnion) {
    window.TGISLayoutUnion.drawPageBorderCanvas(ctx, fr, opts.pageBorder);
  }

  // 3. Layout Elements (All 7 Union Element Types — no selection outlines)
  const repProjForEx = getReportProjection(projData);
  const mapRotForEx = Number((projData.reportMapView && projData.reportMapView.rotation) || 0);
  const l7018LyrEx = (projData.layers || []).find((l) => /l7018|sheet/i.test(String(l.name || '')) && liveFeatures(l).length > 0);
  const l7018FeatsEx = l7018LyrEx ? liveFeatures(l7018LyrEx) : [];
  const extraCanvasCtx = {
    fr, reportProj: repProjForEx, fscale, mapRotation: mapRotForEx,
    l7018Features: l7018FeatsEx, vars, fillPlaceholders, fontFamily,
    drawTextAligned: drawCanvasTextAligned
  };

  (projData.layoutElements || []).forEach((el) => {
    if (el.type === 'annotation') return;
    const ex = Number(el.x) || 0;
    const ey = Number(el.y) || 0;
    const ew = Number(el.w) || 200;
    const sz = (Number(el.fontSize) || 15) * fscale;
    const lineH = sz * 1.28;
    const fillBg = el.fill || '#ffffff';
    const hasBorder = el.border !== false;
    const bCol = el.borderColor || '#1e293b';
    const bW = Math.max(0.5, Number(el.borderWidth) || 1.4);
    const activeFont = el.fontFamily || fontFamily;
    const elWeight = Number(el.fontWeight) || (el.bold ? 700 : 400);
    const italicPrefix = el.italic ? 'italic ' : '';
    const elColor = el.textColor || '#0f172a';

    ctx.save();
    ctx.textBaseline = 'alphabetic';
    if (el.type === 'legend') {
      const items = Array.isArray(el.items) ? el.items : [];
      const titleStr = fillPlaceholders(el.title || 'Legend', vars);
      const rightNote = fillPlaceholders(el.rightNote || '', vars);
      const titleSz = (Number(el.titleFontSize) || Math.round((Number(el.fontSize) || 15) * 1.15)) * fscale;
      const titleWeight = Number(el.titleWeight) || 700;
      const titleColor = el.titleColor || el.textColor || '#0f172a';
      const cols = Number(el.columns) === 2 && items.length > 1 ? 2 : 1;
      const rowH = Math.max(28, lineH + 9);
      const headerH = Math.max(44, titleSz * 1.65 + 14);
      const rowsPerCol = cols === 2 ? Math.ceil(items.length / 2) : items.length;
      const computedH = Math.max(Number(el.h) || 140, headerH + rowsPerCol * rowH + 14);

      if (!el.transparentBg) {
        ctx.fillStyle = fillBg;
        ctx.fillRect(ex, ey, ew, computedH);
      }
      if (hasBorder) {
        ctx.strokeStyle = bCol;
        ctx.lineWidth = bW;
        ctx.strokeRect(ex, ey, ew, computedH);
      }

      const titleY = ey + Math.max(26, titleSz * 1.2 + 6);
      ctx.fillStyle = titleColor;
      if (rightNote) {
        ctx.font = `${titleWeight} ${titleSz.toFixed(1)}px ${activeFont}`;
        drawCanvasTextAligned(ctx, titleStr, ex + 14, titleY, 'left');
        ctx.fillStyle = '#475569';
        ctx.font = `600 ${(sz * 0.92).toFixed(1)}px ${activeFont}`;
        drawCanvasTextAligned(ctx, rightNote, ex + ew - 14, titleY, 'right');
      } else {
        ctx.font = `${titleWeight} ${titleSz.toFixed(1)}px ${activeFont}`;
        drawCanvasTextAligned(ctx, titleStr, ex + ew / 2, titleY, 'center');
      }

      const colW = ew / cols;
      items.forEach((item, idx) => {
        const ci = cols === 2 ? Math.floor(idx / rowsPerCol) : 0;
        const ri = cols === 2 ? (idx % rowsPerCol) : idx;
        const baseX = ex + ci * colW;
        const curY = ey + headerH + ri * rowH;
        const txt = fillPlaceholders(item.text || '', vars);
        const lines = txt.split('\n');
        const sym = item.symbol || item.kind || 'fill';
        const col = item.color || '#2563eb';
        const sc = item.strokeColor || col;

        if (sym === 'outline') {
          ctx.strokeStyle = sc;
          ctx.lineWidth = 2.4;
          ctx.strokeRect(baseX + 14, curY + 5, 28, 16);
        } else if (sym === 'line') {
          ctx.strokeStyle = sc;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(baseX + 14, curY + 13);
          ctx.lineTo(baseX + 42, curY + 13);
          ctx.stroke();
        } else if (sym === 'fill') {
          ctx.save();
          ctx.globalAlpha = Number(item.fillOpacity ?? 0.85);
          ctx.fillStyle = col;
          ctx.fillRect(baseX + 14, curY + 5, 28, 16);
          ctx.restore();
          ctx.strokeStyle = sc;
          ctx.lineWidth = 1.2;
          ctx.strokeRect(baseX + 14, curY + 5, 28, 16);
        }

        const textStartX = sym === 'none' ? baseX + 14 : baseX + 50;
        const itemWeight = item.bold ? 700 : elWeight;
        ctx.fillStyle = elColor;
        ctx.font = `${italicPrefix}${itemWeight} ${sz.toFixed(1)}px ${activeFont}`;
        lines.forEach((ln, lIdx) => {
          drawCanvasTextAligned(ctx, ln, textStartX, curY + 17 + lIdx * lineH, 'left');
        });
      });
    } else if (window.TGISLayoutUnion && ['north_arrow', 'adjoining_grid', 'scale_bar', 'image', 'frame'].includes(el.type)) {
      window.TGISLayoutUnion.drawExtraElementCanvas(ctx, el, extraCanvasCtx);
    } else {
      const hVal = Number(el.h) || 84;
      const txt = fillPlaceholders(el.text || '', vars);
      const lines = txt.split('\n');
      const align = el.align === 'center' ? 'center' : (el.align === 'right' ? 'right' : 'left');
      const tx = align === 'center' ? ex + ew / 2 : (align === 'right' ? ex + ew - 14 : ex + 14);
      const blockH = lines.length * lineH;
      const startY = ey + (hVal - blockH) / 2 + sz * 0.85;

      if (!el.transparentBg) {
        ctx.fillStyle = fillBg;
        ctx.fillRect(ex, ey, ew, hVal);
      }
      if (hasBorder) {
        ctx.strokeStyle = bCol;
        ctx.lineWidth = bW;
        ctx.strokeRect(ex, ey, ew, hVal);
      }

      ctx.fillStyle = elColor;
      ctx.font = `${italicPrefix}${elWeight} ${sz.toFixed(1)}px ${activeFont}`;
      lines.forEach((ln, idx) => {
        drawCanvasTextAligned(ctx, ln, tx, startY + idx * lineH, align);
      });
    }
    ctx.restore();
  });

  // 4. Esri Attribution (when basemap is enabled)
  if (projData.basemap && projData.basemap.enabled) {
    ctx.save();
    ctx.font = `400 8.5px ${fontFamily}`;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    const attrText = getActiveBasemapStyleDef(projData).attribution;
    const ax = fr.fX + fr.frameW - 6;
    const ay = fr.fY + fr.frameH - 6;
    ctx.fillStyle = '#182536';
    drawCanvasTextAligned(ctx, attrText, ax, ay, 'right', '#ffffff', 2.6);
    ctx.restore();
  }
}

function isIosLikeDevice() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
}

function clampReportCanvasScale(pageW, pageH, requestedScale) {
  const w0 = Math.max(1, Number(pageW) || 1);
  const h0 = Math.max(1, Number(pageH) || 1);
  const req = Math.max(0.25, Number(requestedScale) || 1);
  const ios = isIosLikeDevice();
  const maxPixels = ios ? 15500000 : 25000000;
  const maxDim = ios ? 4096 : 8192;
  let outW = Math.max(1, Math.round(w0 * req));
  let outH = Math.max(1, Math.round(h0 * req));
  let factor = 1;
  if (outW * outH > maxPixels) {
    factor = Math.min(factor, Math.sqrt(maxPixels / (outW * outH)));
  }
  if (outW > maxDim || outH > maxDim) {
    factor = Math.min(factor, maxDim / Math.max(outW, outH));
  }
  if (factor < 1) {
    const effScale = req * factor;
    outW = Math.max(1, Math.floor(w0 * effScale));
    outH = Math.max(1, Math.floor(h0 * effScale));
    return { scaleMul: effScale, outW, outH, wasCapped: true };
  }
  return { scaleMul: req, outW, outH, wasCapped: false };
}

let activePrintBlobUrl = null;
let activePrintCleanupTimer = null;
let activePrintAfterHandler = null;

function cleanupPrintSheetResource() {
  if (activePrintCleanupTimer) {
    clearTimeout(activePrintCleanupTimer);
    activePrintCleanupTimer = null;
  }
  if (activePrintAfterHandler) {
    window.removeEventListener('afterprint', activePrintAfterHandler);
    window.removeEventListener('pagehide', activePrintAfterHandler);
    activePrintAfterHandler = null;
  }
  const imgEl = document.getElementById('print-sheet-img');
  if (imgEl) {
    imgEl.onload = null;
    imgEl.onerror = null;
    imgEl.removeAttribute('src');
    imgEl.src = '';
  }
  if (activePrintBlobUrl) {
    try { URL.revokeObjectURL(activePrintBlobUrl); } catch (_) {}
    activePrintBlobUrl = null;
  }
}

async function renderReportCompositeCanvas(projData, scaleMul) {
  const fr = getReportFrame(projData);
  const sized = clampReportCanvasScale(fr.pageW, fr.pageH, scaleMul);
  const effScale = sized.scaleMul;
  const outW = sized.outW;
  const outH = sized.outH;

  if (document.fonts) {
    try {
      const ff = (projData.reportOptions && projData.reportOptions.fontFamily) || "'Sarabun', sans-serif";
      await Promise.allSettled([
        document.fonts.load(`400 16px ${ff}`),
        document.fonts.load(`700 16px ${ff}`),
        document.fonts.ready
      ]);
    } catch (_) {}
  }

  // Preload any custom Image/Logo elements before drawing onto Canvas
  const imgPreloads = (projData.layoutElements || [])
    .filter((e) => e.type === 'image' && e.dataUrl && window.TGISLayoutUnion)
    .map((e) => new Promise((res) => {
      if (window.TGISLayoutUnion.getLoadedImage(e.dataUrl, res)) res();
      else setTimeout(res, 1200);
    }));
  if (imgPreloads.length) await Promise.allSettled(imgPreloads);

  const bmInfo = await preloadBasemapTilesForExport(projData, effScale);
  const vars = buildPlaceholderMap(projData);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable (page size too large)');

  ctx.save();
  ctx.scale(effScale, effScale);
  drawReportMapToCanvas(ctx, projData, {
    tileMap: bmInfo.tileMap,
    basemapViewTransform: { tx: 0, ty: 0, k: effScale },
    maxTiles: 450
  });
  drawReportOverlaysToCanvas(ctx, projData, vars);
  ctx.restore();
  return { canvas, fr, bmInfo, wasCapped: sized.wasCapped };
}

async function exportReportJpg() {
  let exportWarn = '';
  try {
    const projData = currentProject();
    const { canvas, bmInfo } = await renderReportCompositeCanvas(projData, 2);
    if (bmInfo.failed) {
      exportWarn = `${bmInfo.failed}/${bmInfo.total} satellite tiles failed to load (offline or slow network).`;
    }

    canvas.toBlob((jpgBlob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (!jpgBlob) {
        showStatus('Failed to create JPG image', true);
        return;
      }
      const safeProj = (projData.name || 'report').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_');
      const datePart = (projData.reportDate || '').replace(/-/g, '');
      triggerFileDownload(`${safeProj}_${datePart || 'export'}.jpg`, jpgBlob);
      if (exportWarn) setTimeout(() => showStatus(exportWarn, true), 200);
    }, 'image/jpeg', 0.90);
  } catch (err) {
    showStatus('JPG export error: ' + err.message, true);
  }
}

async function exportReportPdf() {
  let exportCanvas = null;
  try {
    cleanupPrintSheetResource();
    const projData = currentProject();
    showStatus('Preparing crisp PDF layout…', false);
    const { canvas, fr } = await renderReportCompositeCanvas(projData, 2.2);
    exportCanvas = canvas;
    const isLand = fr.pageW >= fr.pageH;
    const preset = (projData.pageConfig && projData.pageConfig.preset) || 'a4_portrait';
    const isA3 = preset.startsWith('a3');
    const isCustom = preset === 'custom';

    // Update dynamic @page CSS for browser/iPad print
    const dynStyle = document.getElementById('dynamic-print-page-style');
    if (dynStyle) {
      const cssSize = isCustom
        ? `${(fr.pageW / 3.95).toFixed(1)}mm ${(fr.pageH / 3.95).toFixed(1)}mm`
        : `${isA3 ? 'A3' : 'A4'} ${isLand ? 'landscape' : 'portrait'}`;
      dynStyle.textContent = `@media print { @page { size: ${cssSize}; margin: 0; } }`;
    }

    const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    canvas.width = 0;
    canvas.height = 0;
    exportCanvas = null;
    if (!pngBlob) throw new Error('Failed to encode PDF image');

    const blobUrl = URL.createObjectURL(pngBlob);
    activePrintBlobUrl = blobUrl;
    const imgEl = document.getElementById('print-sheet-img');
    await new Promise((res) => {
      let done = false;
      const finish = () => { if (!done) { done = true; res(); } };
      imgEl.onload = finish;
      imgEl.onerror = finish;
      imgEl.src = blobUrl;
      if (typeof imgEl.decode === 'function') {
        imgEl.decode().then(finish).catch(() => {});
      }
      setTimeout(finish, 1200);
    });
    hideStatus();

    activePrintAfterHandler = () => {
      setTimeout(cleanupPrintSheetResource, 250);
    };
    window.addEventListener('afterprint', activePrintAfterHandler, { once: true });
    window.addEventListener('pagehide', activePrintAfterHandler, { once: true });
    activePrintCleanupTimer = setTimeout(cleanupPrintSheetResource, 60000);

    const safeProj = (projData.name || 'TGIS_Report').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_');
    const datePart = (projData.reportDate || '').replace(/-/g, '');
    const pdfName = `${safeProj}_${datePart || 'layout'}.pdf`;

    if (window.TGISPlatform && typeof window.TGISPlatform.printOrExportPdf === 'function') {
      const pdfPageSize = isCustom
        ? { width: +(fr.pageW / 100).toFixed(3), height: +(fr.pageH / 100).toFixed(3) }
        : (isA3 ? 'A3' : 'A4');
      const res = await window.TGISPlatform.printOrExportPdf({
        filename: pdfName,
        landscape: isCustom ? false : isLand,
        pageSize: pdfPageSize
      });
      if (res && res.mode === 'electron-pdf') {
        cleanupPrintSheetResource();
        if (res.ok) showStatus(`Saved PDF "${pdfName}"`, false);
      }
    } else {
      window.print();
    }
  } catch (err) {
    if (exportCanvas) {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    }
    cleanupPrintSheetResource();
    showStatus('PDF export error: ' + err.message, true);
  }
}
window.__tgisExportReportPdf = exportReportPdf;

// Independent Document Paper Preview Zoom & Pan (50% - 400%, synced with Sidebar presets & Floating HUD)
(function initLayoutPaperZoom() {
  const stage = document.getElementById('repStage');
  const wrap = document.getElementById('report-paper-wrap');
  const btns = Array.from(document.querySelectorAll('.paper-zoom-btn[data-paper-zoom]'));
  const panBtn = document.getElementById('btn-paper-pan');
  const zoomInBtn = document.getElementById('btn-paper-zoom-in');
  const zoomOutBtn = document.getElementById('btn-paper-zoom-out');
  const resetBtn = document.getElementById('btn-paper-zoom-reset');
  if (!stage || !wrap) return;

  const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4];

  function setLayoutPaperZoom(scaleVal, opts) {
    const s = Math.max(0.5, Math.min(4, Number(scaleVal) || 1));
    const isReset = Math.abs(s - 1) < 0.01;
    if (isReset) {
      paperView.scale = 1;
      paperView.tx = 0;
      paperView.ty = 0;
      applyPaperViewTransform(0);
    } else {
      const stRect = stage.getBoundingClientRect();
      zoomPaperAround(stRect.left + stRect.width / 2, stRect.top + stRect.height / 2, s, 0);
      if ((!opts || opts.autoEnterPaper !== false) && reportInteractionMode === 'map' && s > 1.01) {
        enterPaperViewMode();
      }
    }
  }

  function stepPaperZoom(dir) {
    const cur = paperView.scale || 1;
    let target = cur;
    if (dir > 0) {
      target = ZOOM_STEPS.find((v) => v > cur + 0.04) || ZOOM_STEPS[ZOOM_STEPS.length - 1];
    } else {
      const rev = [...ZOOM_STEPS].reverse();
      target = rev.find((v) => v < cur - 0.04) || ZOOM_STEPS[0];
    }
    setLayoutPaperZoom(target);
  }

  btns.forEach((btn) => {
    btn.addEventListener('click', () => setLayoutPaperZoom(btn.getAttribute('data-paper-zoom')));
  });

  if (panBtn) {
    panBtn.addEventListener('click', () => {
      if (reportInteractionMode === 'paper') {
        reportInteractionMode = lastNonPaperReportMode === 'box' ? 'box' : 'map';
        syncReportModeButtons();
        const p = currentProject();
        if (p) {
          renderLayoutElementsOnly(p);
          renderLayoutFrameHandles(p);
          renderLayoutGuides(p);
        }
      } else {
        enterPaperViewMode();
      }
    });
  }
  if (zoomInBtn) zoomInBtn.addEventListener('click', () => stepPaperZoom(1));
  if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => stepPaperZoom(-1));
  if (resetBtn) resetBtn.addEventListener('click', () => setLayoutPaperZoom(1, { autoEnterPaper: false }));

  // Allow dragging from gray stage backdrop outside SVG when in Paper mode (or middle-button when zoomed)
  stage.addEventListener('mousedown', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  stage.addEventListener('auxclick', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  stage.addEventListener('pointerdown', (e) => {
    const ptrType = e.pointerType || 'mouse';
    const isMiddleMouse = ptrType === 'mouse' && e.button === 1;
    if (ptrType === 'mouse' && e.button !== 0 && !isMiddleMouse) return;
    if (e.target !== stage) return;
    if (!isMiddleMouse && reportInteractionMode !== 'paper') return;
    if (isMiddleMouse && reportInteractionMode !== 'paper' && paperView.scale <= 1.01) return;
    if (isMiddleMouse && e.cancelable) e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origTx = paperView.tx;
    const origTy = paperView.ty;
    let moved = false;
    stage.classList.add('is-paper-panning');
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) >= 2) moved = true;
      paperView.tx = origTx + dx;
      paperView.ty = origTy + dy;
      applyPaperViewTransform(false);
    };
    const onUp = (ev) => {
      stage.classList.remove('is-paper-panning');
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      if (ev && ev.pointerId !== undefined) {
        try { if (stage.hasPointerCapture(ev.pointerId)) stage.releasePointerCapture(ev.pointerId); } catch (_) {}
      }
      if (moved) applyPaperViewTransform(0);
    };
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  });

  syncPaperZoomHudUI();
  window.__tgisSetLayoutPaperZoom = setLayoutPaperZoom;
})();
