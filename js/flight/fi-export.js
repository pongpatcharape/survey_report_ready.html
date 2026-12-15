/* ============================================================================
 * TGIS Flight Index Module 4/5 — High-Res WYSIWYG Report Canvas, PDF/JPG Export & Print Cleanup (js/flight/fi-export.js)
 * ============================================================================ */
'use strict';

// ------------------------------------------------------------------------
// High-Res WYSIWYG Report Export (A4/A3/Custom + Page Border + Custom Elements)
// ------------------------------------------------------------------------
function traceRoundRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (rad <= 0.1) { ctx.rect(x, y, w, h); return; }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawStyledBoxCanvas(ctx, x, y, w, h, st, sc, fillOnly = false, borderOnly = false) {
  const rad = (Number(st.borderRadius) || 0) * sc;
  const bw = st.borderStyle === 'none' ? 0 : (Number(st.borderWidth) || 0) * sc;
  ctx.save();
  ctx.globalAlpha = isFinite(st.opacity) ? st.opacity : 1;
  if (!borderOnly && !st.bgTransparent) {
    traceRoundRect(ctx, x, y, w, h, rad);
    ctx.fillStyle = st.bgColor || '#ffffff';
    ctx.fill();
  }
  if (!fillOnly && bw > 0.05) {
    ctx.strokeStyle = st.borderColor || '#1e293b';
    if (st.borderStyle === 'dashed') {
      ctx.setLineDash([6 * sc, 4 * sc]);
      ctx.lineWidth = bw;
      traceRoundRect(ctx, x, y, w, h, rad);
      ctx.stroke();
    } else if (st.borderStyle === 'double') {
      const lw = Math.max(1 * sc, bw * 0.42);
      const inset = Math.max(2.5 * sc, bw * 1.15);
      ctx.lineWidth = lw;
      traceRoundRect(ctx, x, y, w, h, rad);
      ctx.stroke();
      traceRoundRect(ctx, x + inset, y + inset, Math.max(2, w - inset * 2), Math.max(2, h - inset * 2), Math.max(0, rad - inset));
      ctx.stroke();
    } else {
      ctx.lineWidth = bw;
      traceRoundRect(ctx, x, y, w, h, rad);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function wrapCanvasLines(ctx, text, maxW) {
  const out = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    if (!rawLine) { out.push(''); continue; }
    const words = rawLine.split(' ');
    let cur = '';
    for (const wd of words) {
      const test = cur ? (cur + ' ' + wd) : wd;
      if (ctx.measureText(test).width > maxW && cur) {
        out.push(cur);
        cur = wd;
      } else cur = test;
    }
    if (cur) out.push(cur);
  }
  return out;
}

function isIosLikeDevice() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
}

function clampExportCanvasDims(rawW, rawH) {
  let outW = Math.max(1, Math.round(Number(rawW) || 1));
  let outH = Math.max(1, Math.round(Number(rawH) || 1));
  const ios = isIosLikeDevice();
  const maxPixels = ios ? 15500000 : 25000000;
  const maxDim = ios ? 4096 : 8192;
  let factor = 1;
  if (outW * outH > maxPixels) {
    factor = Math.min(factor, Math.sqrt(maxPixels / (outW * outH)));
  }
  if (outW > maxDim || outH > maxDim) {
    factor = Math.min(factor, maxDim / Math.max(outW, outH));
  }
  if (factor < 1) {
    outW = Math.max(1, Math.floor(outW * factor));
    outH = Math.max(1, Math.floor(outH * factor));
  }
  return { outW, outH };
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
  const img = document.getElementById('print-sheet-img');
  if (img) {
    img.onload = null;
    img.onerror = null;
    img.removeAttribute('src');
    img.src = '';
  }
  if (activePrintBlobUrl) {
    try { URL.revokeObjectURL(activePrintBlobUrl); } catch (_) {}
    activePrintBlobUrl = null;
  }
}

async function renderHighResReportCanvas(targetW, targetH) {
  const dims = getSheetDims();
  const longEdge = 3200;
  const defaultW = dims.w >= dims.h ? longEdge : Math.round(longEdge * (dims.w / dims.h));
  const defaultH = dims.h > dims.w ? longEdge : Math.round(longEdge * (dims.h / dims.w));
  const clamped = clampExportCanvasDims(targetW || defaultW, targetH || defaultH);
  const outW = clamped.outW;
  const outH = clamped.outH;
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1200))]);

  // Preload any custom image elements
  const imgWaits = [];
  for (const el of state.customElements) {
    if (el.type === 'image' && el.src) {
      const en = getCachedCustomImage(el.src);
      if (en && !en.loaded && en.promise) imgWaits.push(en.promise);
    }
  }
  if (imgWaits.length) await Promise.race([Promise.allSettled(imgWaits), new Promise((r) => setTimeout(r, 2000))]);

  // Ensure layout labels are freshly computed for current layoutMapRect & mapRotation
  const previewTf = createMapTransform(state.extent, state.layoutMapRect.w, state.layoutMapRect.h, null, state.mapRotation);
  const exportLabels = FI.computeEndpointLabels(state.corridors, (lon, lat) => previewTf.project(lon, lat), state.labelOverrides, { fontSize: state.labelStyle.fontSize * 0.84 });

  const sc = outW / dims.w;
  const canvas = document.createElement('canvas');
  canvas.width = outW; canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, outW, outH);

  // 0) Page Border (WYSIWYG — shared with js/layout-union.js when available)
  const pb = state.pageBorder || defaultPageBorder();
  if (pb.enabled) {
    if (window.TGISLayoutUnion && typeof window.TGISLayoutUnion.drawPageBorderCanvas === 'function') {
      ctx.save();
      ctx.scale(sc, sc);
      window.TGISLayoutUnion.drawPageBorderCanvas(ctx, { pageW: dims.w, pageH: dims.h }, {
        enabled: true,
        style: pb.style || 'solid',
        color: pb.color || '#0f172a',
        width: Math.max(0.5, Number(pb.width) || 1.5),
        inset: Math.max(2, Number(pb.margin) || 14)
      });
      ctx.restore();
    } else {
      const pm = Math.max(2, Number(pb.margin) || 14) * sc;
      drawStyledBoxCanvas(ctx, pm, pm, outW - pm * 2, outH - pm * 2, {
        bgTransparent: true, borderColor: pb.color || '#0f172a',
        borderWidth: pb.width || 1.5, borderStyle: pb.style || 'solid', borderRadius: 0, opacity: 1
      }, sc, false, true);
    }
  }

  // 1) Title
  const tb = state.layoutBoxes.title;
  const tSt = getEffectiveBoxStyle(tb, 'title');
  drawStyledBoxCanvas(ctx, tb.x * sc, tb.y * sc, tb.w * sc, tb.h * sc, tSt, sc);
  ctx.save();
  ctx.globalAlpha = isFinite(tSt.opacity) ? tSt.opacity : 1;
  ctx.fillStyle = tSt.textColor || '#0f172a';
  const titleFs = (tSt.fontSize && tSt.fontSize > 0) ? tSt.fontSize : Math.max(14, Math.min(64, Math.round(tb.h * 0.72)));
  const titleFont = FONT_PRESETS[tSt.fontPreset] || REPORT_FONT;
  const titleWeight = tSt.bold === false ? '400' : '700';
  const titleStyle = tSt.italic ? 'italic' : 'normal';
  const titleAlign = tSt.align || 'center';
  const titlePadX = 8 * sc;
  ctx.font = `${titleStyle} ${titleWeight} ${titleFs * sc}px ${titleFont}`;
  ctx.textAlign = titleAlign;
  ctx.textBaseline = 'middle';
  const titleX = titleAlign === 'left'
    ? (tb.x * sc + titlePadX)
    : (titleAlign === 'right' ? ((tb.x + tb.w) * sc - titlePadX) : ((tb.x + tb.w / 2) * sc));
  const titleText = state.fullTitle || 'Flight Index Report';
  if (tSt.wrap) {
    const lines = wrapCanvasLines(ctx, titleText, Math.max(20, tb.w * sc - titlePadX * 2));
    const lh = titleFs * sc * (isFinite(Number(tSt.lineHeight)) ? Number(tSt.lineHeight) : 1.45);
    const totalH = (lines.length - 1) * lh;
    const startY = (tb.y + tb.h / 2) * sc - totalH / 2;
    lines.forEach((ln, idx) => ctx.fillText(ln, titleX, startY + idx * lh));
  } else {
    ctx.fillText(titleText, titleX, (tb.y + tb.h / 2) * sc);
  }
  ctx.restore();

  // 2) Map Frame (with Map Rotation!)
  const mb = state.layoutBoxes.map;
  const mSt = getEffectiveBoxStyle(mb, 'map');
  const mapX = mb.x * sc, mapY = mb.y * sc, mapW = mb.w * sc, mapH = mb.h * sc;
  const tf = createMapTransform(state.extent, mapW, mapH, null, state.mapRotation);

  ctx.save(); ctx.beginPath(); ctx.rect(mapX, mapY, mapW, mapH); ctx.clip(); ctx.translate(mapX, mapY);
  const effBasemap = getEffectiveBasemapStyle();
  const pending = drawBasemapToCanvas(ctx, tf, effBasemap, state.basemapOpacity, null);
  if (pending.length) { await Promise.race([Promise.allSettled(pending), new Promise((r) => setTimeout(r, 4500))]); drawBasemapToCanvas(ctx, tf, effBasemap, state.basemapOpacity, null); }

  // 2a) Reference Polygons (WYSIWYG below flight lines & boundary)
  drawRefPolygonsToCanvas(ctx, tf, sc, true);

  if (state.showProjectArea && state.projectArea && state.projectArea.outerEdges.length) {
    ctx.save(); ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.8 * sc; ctx.lineCap = 'square';
    for (const edge of state.projectArea.outerEdges) { const a = tf.project(edge[0][0], edge[0][1]), b = tf.project(edge[1][0], edge[1][1]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
    ctx.restore();
  }
  ctx.save(); ctx.lineWidth = state.lineWidth * sc; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const c of state.corridors) {
    for (const seg of (c.segments || [])) {
      if (!seg.coords || seg.coords.length < 2) continue;
      ctx.strokeStyle = seg.color; ctx.beginPath();
      seg.coords.forEach((pt, i) => { const p = tf.project(pt[0], pt[1]); if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.stroke();
    }
  }
  ctx.restore();

  // 2b) All EO Points (Canvas 60fps, WYSIWYG ABOVE flight lines, BELOW endpoints & labels!)
  drawAllEoPointsToCanvas(ctx, tf, { scaleMult: sc, soloFlightId: '', snapToPlanned: state.snapToPlanned });

  if (state.showDots) {
    for (const c of state.corridors) {
      for (const seg of (c.segments || [])) {
        const ends = [seg.startCoord];
        if (seg.photoCount > 1 || seg.endPt.name !== seg.startPt.name || seg.isManual) ends.push(seg.endCoord);
        for (const coord of ends) {
          const p = tf.project(coord[0], coord[1]);
          ctx.beginPath(); ctx.arc(p[0], p[1], 3.7 * sc, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
          ctx.lineWidth = 1.1 * sc; ctx.strokeStyle = '#0f172a'; ctx.stroke();
          ctx.beginPath(); ctx.arc(p[0], p[1], 1.15 * sc, 0, Math.PI * 2); ctx.fillStyle = '#0f172a'; ctx.fill();
        }
      }
    }
  }

  // 2c) Reference Polygon Labels (WYSIWYG above EO points & below endpoint labels)
  drawRefPolygonLabelsToCanvas(ctx, tf, mapW / (state.layoutMapRect.w || dims.w), true);

  if (state.showLabels) {
    const ps = mapW / (state.layoutMapRect.w || dims.w);
    ctx.textBaseline = 'alphabetic';
    for (const lbl of exportLabels) {
      if (lbl.hidden) continue;
      const p = tf.project(lbl.lon, lbl.lat);
      const lx = p[0] + lbl.dx * ps, ly = p[1] + lbl.dy * ps;
      const rp = resolveLabelRenderProps(lbl);
      ctx.textAlign = lbl.align === 'start' ? 'left' : (lbl.align === 'end' ? 'right' : 'center');
      if (rp.leaderEnabled && Math.hypot(lbl.customDx || 0, lbl.customDy || 0) > 6) {
        ctx.save();
        ctx.strokeStyle = rp.leaderColor;
        ctx.lineWidth = rp.leaderWidth * ps;
        ctx.setLineDash(getLeaderDashCanvas(rp.leaderDash, ps));
        ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(lx, ly - 3 * ps); ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.font = `${rp.fontStyle} ${rp.fontWeight} ${(rp.fontSize * ps).toFixed(1)}px ${rp.fontFamily}`;
      ctx.translate(lx, ly);
      if (rp.angle) ctx.rotate(rp.angle * Math.PI / 180);
      if (rp.haloEnabled && rp.haloWidth > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = rp.haloWidth * ps;
        ctx.strokeStyle = rp.haloColor;
        ctx.strokeText(lbl.text, 0, 0);
      }
      ctx.fillStyle = rp.fillColor;
      ctx.fillText(lbl.text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
  drawStyledBoxCanvas(ctx, mapX, mapY, mapW, mapH, mSt, sc, false, true);

  // 3) Sheet Grid (Always North-Up!)
  if (state.showSheetGrid && state.projectArea && state.projectArea.gridRows.length) {
    const pa = state.projectArea, gb = state.layoutBoxes.grid;
    const gSt = getEffectiveBoxStyle(gb, 'grid');
    const gFont = FONT_PRESETS[gSt.fontPreset] || REPORT_FONT;
    const gStyle = gSt.italic ? 'italic' : 'normal';
    const gx0 = gb.x * sc, gy0 = gb.y * sc, gw = gb.w * sc, gh = gb.h * sc;
    const cw = gw / pa.gridCols, ch = gh / pa.gridRowCount;
    const autoGridFs = Math.max(8, Math.min(20, Math.round((gb.h / pa.gridRowCount) * 0.34)));
    const cFont = ((gSt.fontSize && gSt.fontSize > 0) ? Number(gSt.fontSize) : autoGridFs) * sc;
    const adjColor = gSt.textColor || '#334155';
    const mainColor = gSt.mainTextColor || '#0f172a';
    const hlColor = gSt.highlightColor || '#dc2626';
    drawStyledBoxCanvas(ctx, gx0, gy0, gw, gh, gSt, sc, true, false);
    const isMainAt = (gx, gy) => pa.cellSet.has(`${gx},${gy}`);
    for (let r = 0; r < pa.gridRows.length; r++) {
      for (let colIdx = 0; colIdx < pa.gridRows[r].length; colIdx++) {
        const cell = pa.gridRows[r][colIdx], cx = gx0 + colIdx * cw, cy = gy0 + r * ch;
        if (cell.isMain) { ctx.fillStyle = 'rgba(254,226,226,0.22)'; ctx.fillRect(cx, cy, cw, ch); }
        ctx.strokeStyle = '#475569'; ctx.lineWidth = 0.7 * sc; ctx.strokeRect(cx, cy, cw, ch);
        if (cell.roman) {
          ctx.fillStyle = cell.isMain ? mainColor : adjColor;
          const cwWeight = cell.isMain ? 800 : (gSt.bold ? 700 : 600);
          ctx.font = `${gStyle} ${cwWeight} ${cFont}px ${gFont}`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(cell.roman, cx + cw / 2, cy + ch / 2);
        }
      }
    }
    drawStyledBoxCanvas(ctx, gx0, gy0, gw, gh, gSt, sc, false, true);
    ctx.strokeStyle = hlColor; ctx.lineWidth = 2.6 * sc; ctx.lineCap = 'square';
    for (let r = 0; r < pa.gridRows.length; r++) {
      for (let colIdx = 0; colIdx < pa.gridRows[r].length; colIdx++) {
        const cell = pa.gridRows[r][colIdx]; if (!cell.isMain) continue;
        const cx = gx0 + colIdx * cw, cy = gy0 + r * ch;
        if (!isMainAt(cell.gx, cell.gy + 1)) { ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + cw, cy); ctx.stroke(); }
        if (!isMainAt(cell.gx, cell.gy - 1)) { ctx.beginPath(); ctx.moveTo(cx, cy + ch); ctx.lineTo(cx + cw, cy + ch); ctx.stroke(); }
        if (!isMainAt(cell.gx - 1, cell.gy)) { ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy + ch); ctx.stroke(); }
        if (!isMainAt(cell.gx + 1, cell.gy)) { ctx.beginPath(); ctx.moveTo(cx + cw, cy); ctx.lineTo(cx + cw, cy + ch); ctx.stroke(); }
      }
    }
  }

  // 4) Legend (Strict Column-Major Top-to-Bottom!)
  const items = getVisibleLegendFlights(), lb = state.layoutBoxes.legend;
  const lSt = getEffectiveBoxStyle(lb, 'legend');
  const lFont = FONT_PRESETS[lSt.fontPreset] || REPORT_FONT;
  const lStyle = lSt.italic ? 'italic' : 'normal';
  const hdFs = isFinite(Number(lSt.headerFontSize)) ? Number(lSt.headerFontSize) : 15;
  const hdColor = lSt.headerColor || lSt.textColor || '#0f172a';
  const itemColor = lSt.itemColor || '#1e293b';
  const lLh = isFinite(Number(lSt.lineHeight)) ? Number(lSt.lineHeight) : 1.55;
  const legX = lb.x * sc, legY = lb.y * sc, legW = lb.w * sc, legH = lb.h * sc;
  drawStyledBoxCanvas(ctx, legX, legY, legW, legH, lSt, sc);
  ctx.save();
  ctx.globalAlpha = isFinite(lSt.opacity) ? lSt.opacity : 1;
  ctx.fillStyle = hdColor; ctx.font = `${lStyle} 700 ${Math.round(hdFs * sc)}px ${lFont}`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(state.legendTitle || 'คำอธิบายสัญลักษณ์', legX + 10 * sc, legY + 5 * sc);
  if (state.legendNote) {
    ctx.textAlign = 'right';
    ctx.font = `${lStyle} 700 ${Math.round(Math.max(9, hdFs - 0.5) * sc)}px ${lFont}`;
    ctx.fillText(state.legendNote, legX + legW - 10 * sc, legY + 5 * sc);
  }

  const useSingle = state.legendCols === '1' || (state.legendCols === 'auto' && items.length <= 4);
  const cols = useSingle ? 1 : 2;
  const rowsPerCol = cols === 1 ? Math.max(1, items.length) : Math.max(1, Math.ceil(items.length / 2));
  const colW = (legW - 20 * sc) / cols;
  const headerOffset = Math.max(28, hdFs * 1.85) * sc;
  const desiredRowH = state.legendFontSize * lLh * sc;
  const rowH = Math.min(desiredRowH, Math.max(14 * sc, (legH - headerOffset - 4 * sc) / rowsPerCol));
  const startY = legY + headerOffset + rowH * 0.35;
  ctx.font = `${lStyle} ${lSt.bold ? 700 : 600} ${Math.round(state.legendFontSize * sc)}px ${lFont}`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';

  items.forEach((fl, i) => {
    const cIdx = cols === 1 ? 0 : Math.floor(i / rowsPerCol);
    const rIdx = cols === 1 ? i : (i % rowsPerCol);
    if (cIdx >= cols) return;
    const ix = legX + 10 * sc + cIdx * colW, iy = startY + rIdx * rowH;
    ctx.strokeStyle = fl.color; ctx.lineWidth = 3.2 * sc; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(ix, iy); ctx.lineTo(ix + 22 * sc, iy); ctx.stroke();
    ctx.fillStyle = itemColor; ctx.fillText(formatFlightLegendText(fl), ix + 28 * sc, iy + 0.5 * sc, colW - 34 * sc);
  });
  ctx.restore();

  // 5) North Arrow (Auto-Rotates with Map Rotation!)
  if (state.showNorthArrow && state.layoutBoxes.north) {
    const nb = state.layoutBoxes.north;
    const nSt = getEffectiveBoxStyle(nb, 'north');
    const nc = nSt.textColor || '#0f172a';
    const nFont = FONT_PRESETS[nSt.fontPreset] || FONT_PRESETS.inter;
    const nFs = isFinite(Number(nSt.fontSize)) && Number(nSt.fontSize) > 0 ? Number(nSt.fontSize) : 14;
    const nx = nb.x * sc, ny = nb.y * sc, nw = nb.w * sc, nh = nb.h * sc;
    drawStyledBoxCanvas(ctx, nx, ny, nw, nh, nSt, sc);
    const ns = Math.min(nw / 64, nh / 76);
    const deg = Number(state.mapRotation) || 0;
    ctx.save();
    ctx.globalAlpha = isFinite(nSt.opacity) ? nSt.opacity : 1;
    ctx.translate(nx + nw / 2, ny + nh / 2);
    ctx.rotate(deg * Math.PI / 180);
    ctx.scale(ns, ns);
    ctx.translate(-32, -38);
    ctx.save();
    ctx.translate(32, 10.5);
    ctx.rotate(-deg * Math.PI / 180);
    ctx.fillStyle = nc;
    ctx.font = `800 ${nFs}px ${nFont}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, 0);
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(32, 20); ctx.lineTo(42, 60); ctx.lineTo(32, 50); ctx.closePath();
    ctx.fillStyle = nc; ctx.fill();
    ctx.lineWidth = 1.2; ctx.strokeStyle = nc; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(32, 20); ctx.lineTo(22, 60); ctx.lineTo(32, 50); ctx.closePath();
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 6) Custom Modular Elements (sorted by zIndex — 100% WYSIWYG!)
  const sortedCustom = [...state.customElements].sort((a, b) => (a.zIndex || 10) - (b.zIndex || 10));
  for (const el of sortedCustom) {
    const st = getEffectiveBoxStyle(el, el.type);
    const ex = el.x * sc, ey = el.y * sc, ew = el.w * sc, eh = el.h * sc;
    const fontFam = FONT_PRESETS[st.fontPreset] || REPORT_FONT;
    drawStyledBoxCanvas(ctx, ex, ey, ew, eh, st, sc);

    ctx.save();
    ctx.globalAlpha = isFinite(st.opacity) ? st.opacity : 1;
    traceRoundRect(ctx, ex, ey, ew, eh, (Number(st.borderRadius) || 0) * sc);
    ctx.clip();

    if (el.type === 'text') {
      const padX = 8 * sc, padY = 6 * sc;
      const fs = (st.fontSize || 13) * sc;
      const lhMult = isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55;
      ctx.font = `${st.italic ? 'italic' : 'normal'} ${st.bold ? '700' : '500'} ${fs}px ${fontFam}`;
      ctx.fillStyle = st.textColor || '#0f172a';
      ctx.textBaseline = 'top';
      const align = st.align || 'left';
      ctx.textAlign = align;
      const tx = align === 'center' ? (ex + ew / 2) : (align === 'right' ? (ex + ew - padX) : (ex + padX));
      const lines = wrapCanvasLines(ctx, el.content || '', Math.max(20, ew - padX * 2));
      const lh = fs * lhMult;
      lines.forEach((ln, idx) => ctx.fillText(ln, tx, ey + padY + idx * lh));
    } else if (el.type === 'image' && el.src) {
      const en = getCachedCustomImage(el.src);
      if (en && en.loaded && en.img.naturalWidth > 0) {
        const iw = en.img.naturalWidth, ih = en.img.naturalHeight;
        const scale = el.fit === 'cover' ? Math.max(ew / iw, eh / ih) : Math.min(ew / iw, eh / ih);
        const dw = iw * scale, dh = ih * scale;
        ctx.drawImage(en.img, ex + (ew - dw) / 2, ey + (eh - dh) / 2, dw, dh);
      }
    } else if (el.type === 'scalebar') {
      const spec = computeScaleBarSpec(el);
      const col = st.textColor || '#0f172a';
      const fs = (st.fontSize || 11) * sc;
      const fw = st.bold === false ? '500' : '700';
      const fStyle = st.italic ? 'italic' : 'normal';
      const barW = spec.barPx * sc;
      const bx0 = ex + (ew - barW) / 2;
      const midY = ey + eh * 0.50;
      ctx.font = `${fStyle} ${fw} ${fs}px ${fontFam}`;
      ctx.fillStyle = col;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left'; ctx.fillText(spec.startLabel, bx0, midY - 4 * sc);
      ctx.textAlign = 'center'; ctx.fillText(spec.midLabel, bx0 + barW / 2, midY - 4 * sc);
      ctx.textAlign = 'right'; ctx.fillText(spec.endLabel, bx0 + barW, midY - 4 * sc);
      if (el.styleVariant === 'line') {
        ctx.strokeStyle = col; ctx.lineWidth = 1.6 * sc;
        ctx.beginPath(); ctx.moveTo(bx0, midY + 4 * sc); ctx.lineTo(bx0 + barW, midY + 4 * sc); ctx.stroke();
        for (let i = 0; i <= spec.segs; i++) {
          const tx = bx0 + (barW * i) / spec.segs;
          const topTick = (i === 0 || i === spec.segs) ? (midY - 3 * sc) : (midY);
          ctx.beginPath(); ctx.moveTo(tx, topTick); ctx.lineTo(tx, midY + 5 * sc); ctx.stroke();
        }
      } else {
        const segW = barW / spec.segs;
        const bh = 6 * sc;
        for (let i = 0; i < spec.segs; i++) {
          ctx.fillStyle = i % 2 === 0 ? col : '#ffffff';
          ctx.fillRect(bx0 + i * segW, midY, segW, bh);
          ctx.strokeStyle = col; ctx.lineWidth = 1 * sc;
          ctx.strokeRect(bx0 + i * segW, midY, segW, bh);
        }
      }
      ctx.save();
      ctx.globalAlpha = (isFinite(st.opacity) ? st.opacity : 1) * 0.78;
      ctx.font = `${fStyle} 600 ${Math.max(9 * sc, fs - 1 * sc)}px ${fontFam}`;
      ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(`1 : ${spec.rf.toLocaleString()}`, ex + ew / 2, midY + 9 * sc);
      ctx.restore();
    } else if (el.type === 'summary') {
      const rows = computeMissionSummaryRows(el);
      const padX = 8 * sc, padY = 6 * sc;
      const fs = (st.fontSize || 12) * sc;
      const lhMult = isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55;
      const fStyle = st.italic ? 'italic' : 'normal';
      ctx.fillStyle = st.textColor || '#0f172a';
      ctx.font = `${fStyle} 700 ${fs + 1 * sc}px ${fontFam}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(el.title || 'สรุปข้อมูลการบิน', ex + padX, ey + padY);
      const divY = ey + padY + (fs * lhMult + 2 * sc);
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1 * sc;
      ctx.beginPath(); ctx.moveTo(ex + padX, divY); ctx.lineTo(ex + ew - padX, divY); ctx.stroke();
      const rowH = fs * lhMult;
      rows.forEach(([k, v], idx) => {
        const ry = divY + 4 * sc + idx * rowH;
        ctx.font = `${fStyle} 600 ${fs}px ${fontFam}`; ctx.fillStyle = '#475569'; ctx.textAlign = 'left';
        ctx.fillText(k, ex + padX, ry);
        ctx.font = `${fStyle} ${st.bold === false ? 600 : 700} ${fs}px ${fontFam}`; ctx.fillStyle = st.textColor || '#0f172a'; ctx.textAlign = 'right';
        ctx.fillText(v, ex + ew - padX, ry);
      });
    }
    ctx.restore();
  }

  return canvas;
}

async function exportReportJpg() {
  showToast('Rendering High-Res JPG...', 0);
  let canvas = null;
  try {
    const dims = getSheetDims();
    const longEdge = 3200;
    const w = dims.w >= dims.h ? longEdge : Math.round(longEdge * (dims.w / dims.h));
    const h = dims.h > dims.w ? longEdge : Math.round(longEdge * (dims.h / dims.w));
    canvas = await renderHighResReportCanvas(w, h);
    const exportW = canvas.width;
    const exportH = canvas.height;
    const safeName = (state.fullTitle || 'Flight_Index_Report').replace(/[\s/\\:*?"<>|]+/g, '_');
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.94));
    canvas.width = 0; canvas.height = 0; canvas = null;
    if (!blob) throw new Error('Failed to encode JPG image');
    if (window.TGISPlatform && typeof window.TGISPlatform.saveFile === 'function') {
      const res = await window.TGISPlatform.saveFile(`${safeName}.jpg`, blob, 'image/jpeg');
      if (res && res.cancelled) { showToast('Export cancelled'); return; }
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `${safeName}.jpg`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    showToast(`Exported ${safeName}.jpg (${exportW}x${exportH})`);
  } catch (err) {
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    showToast('Export failed: ' + err.message);
  }
}

async function exportReportPdf() {
  showToast('Preparing PDF...', 0);
  let canvas = null;
  try {
    cleanupPrintSheetResource();
    updateDynamicPrintStyle();
    const dims = getSheetDims();
    const longEdge = 2800;
    const w = dims.w >= dims.h ? longEdge : Math.round(longEdge * (dims.w / dims.h));
    const h = dims.h > dims.w ? longEdge : Math.round(longEdge * (dims.h / dims.w));
    canvas = await renderHighResReportCanvas(w, h);
    const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    canvas.width = 0; canvas.height = 0; canvas = null;
    if (!pngBlob) throw new Error('Failed to encode PDF image');

    const blobUrl = URL.createObjectURL(pngBlob);
    activePrintBlobUrl = blobUrl;
    const img = document.getElementById('print-sheet-img');
    await new Promise((r) => {
      let done = false;
      const finish = () => { if (!done) { done = true; r(); } };
      img.onload = finish;
      img.onerror = finish;
      img.src = blobUrl;
      if (typeof img.decode === 'function') {
        img.decode().then(finish).catch(() => {});
      }
      setTimeout(finish, 1200);
    });
    document.getElementById('toast-bar').classList.add('hidden');

    activePrintAfterHandler = () => {
      setTimeout(cleanupPrintSheetResource, 250);
    };
    window.addEventListener('afterprint', activePrintAfterHandler, { once: true });
    window.addEventListener('pagehide', activePrintAfterHandler, { once: true });
    activePrintCleanupTimer = setTimeout(cleanupPrintSheetResource, 60000);

    const safeName = (state.fullTitle || 'Flight_Index_Report').replace(/[\s/\\:*?"<>|]+/g, '_');
    if (window.TGISPlatform && typeof window.TGISPlatform.printOrExportPdf === 'function') {
      const ps = state.pageSetup || {};
      const isCustom = ps.size === 'custom';
      const pdfPageSize = isCustom
        ? { width: +(dims.mmW / 25.4).toFixed(3), height: +(dims.mmH / 25.4).toFixed(3) }
        : (ps.size === 'A3' ? 'A3' : 'A4');
      const res = await window.TGISPlatform.printOrExportPdf({
        filename: `${safeName}.pdf`,
        landscape: isCustom ? false : (dims.w >= dims.h),
        pageSize: pdfPageSize
      });
      if (res && res.mode === 'electron-pdf') {
        cleanupPrintSheetResource();
        if (res.ok) showToast(`Exported PDF: ${safeName}.pdf`);
      }
    } else {
      window.print();
    }
  } catch (err) {
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    cleanupPrintSheetResource();
    showToast('PDF failed: ' + err.message);
  }
}
window.__tgisExportReportPdf = exportReportPdf;
