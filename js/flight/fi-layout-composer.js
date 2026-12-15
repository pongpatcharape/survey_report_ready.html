/* ============================================================================
 * TGIS Flight Index Module 3/5 — Layout Composer, Custom Elements, Inspector, Templates & Snap Guides (js/flight/fi-layout-composer.js)
 * ============================================================================ */
'use strict';

// ------------------------------------------------------------------------
// WORKSPACE 2 RENDERER: Layout Print Composer (Free Boxes + 60fps Label Drag)
// ------------------------------------------------------------------------
let layTileRedrawPending = false;
let lastScaleBarSpecSig = '';

function renderLayoutBasemapOnly() {
  if (state.mode !== 'layout') return;
  const { w, h } = state.layoutMapRect;
  const tf = createMapTransform(state.extent, w, h, null, state.mapRotation);
  const canvas = document.getElementById('layout-basemap-canvas');
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(w * dpr), targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBasemapToCanvas(ctx, tf, getEffectiveBasemapStyle(), state.basemapOpacity, scheduleLayTileRedraw);
}

function scheduleLayTileRedraw() {
  if (layTileRedrawPending || state.mode !== 'layout') return;
  layTileRedrawPending = true;
  requestAnimationFrame(() => { layTileRedrawPending = false; renderLayoutBasemapOnly(); });
}

function applyBoxStyleToDomEl(el, st) {
  el.style.backgroundColor = st.bgTransparent ? 'transparent' : (st.bgColor || '#ffffff');
  const bw = st.borderStyle === 'none' ? 0 : (Number(st.borderWidth) || 0);
  el.style.borderStyle = bw > 0 ? (st.borderStyle || 'solid') : 'none';
  el.style.borderWidth = bw + 'px';
  el.style.borderColor = st.borderColor || '#1e293b';
  el.style.borderRadius = (Number(st.borderRadius) || 0) + 'px';
  el.style.opacity = String(isFinite(st.opacity) ? st.opacity : 1);
}

function applyPageBorderToDom() {
  const el = document.getElementById('page-border-frame');
  if (!el) return;
  const pb = state.pageBorder || defaultPageBorder();
  if (!pb.enabled) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const m = Math.max(2, Number(pb.margin) || 14);
  const w = Math.max(0.5, Number(pb.width) || 1.5);
  el.style.left = m + 'px';
  el.style.top = m + 'px';
  el.style.right = m + 'px';
  el.style.bottom = m + 'px';
  el.style.borderStyle = pb.style || 'solid';
  el.style.borderWidth = (pb.style === 'double' ? Math.max(3, w * 2) : w) + 'px';
  el.style.borderColor = pb.color || '#0f172a';
}

function applyBuiltInBoxTypography(key, el, b, st) {
  if (!el || !b) return;
  const fontFam = FONT_PRESETS[st.fontPreset] || REPORT_FONT;
  if (key === 'title') {
    el.style.color = st.textColor || '#0f172a';
    el.style.fontFamily = fontFam;
    const autoFs = Math.max(14, Math.min(64, Math.round(b.h * 0.72)));
    el.style.fontSize = (st.fontSize && st.fontSize > 0 ? st.fontSize : autoFs) + 'px';
    el.style.fontWeight = st.bold === false ? '400' : '700';
    el.style.fontStyle = st.italic ? 'italic' : 'normal';
    const align = st.align || 'center';
    el.style.textAlign = align;
    el.style.justifyContent = align === 'left' ? 'flex-start' : (align === 'right' ? 'flex-end' : 'center');
    el.style.lineHeight = String(isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.45);
    el.classList.toggle('title-wrap', !!st.wrap);
  } else if (key === 'legend') {
    el.style.fontFamily = fontFam;
    const hdFs = isFinite(Number(st.headerFontSize)) ? Number(st.headerFontSize) : 15;
    const hdColor = st.headerColor || st.textColor || '#0f172a';
    const itemColor = st.itemColor || '#1e293b';
    const lh = isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55;
    const lt = document.getElementById('legend-title-display');
    const ln = document.getElementById('legend-note-display');
    if (lt) {
      lt.style.color = hdColor;
      lt.style.fontSize = hdFs + 'px';
      lt.style.fontStyle = st.italic ? 'italic' : 'normal';
    }
    if (ln) {
      ln.style.color = hdColor;
      ln.style.fontSize = Math.max(9, hdFs - 0.5) + 'px';
      ln.style.fontStyle = st.italic ? 'italic' : 'normal';
    }
    const itemsWrap = document.getElementById('legend-items');
    if (itemsWrap) {
      const itemNodes = itemsWrap.querySelectorAll('.legend-item');
      itemNodes.forEach((node) => {
        node.style.color = itemColor;
        node.style.fontSize = state.legendFontSize + 'px';
        node.style.fontWeight = st.bold ? '700' : '600';
        node.style.fontStyle = st.italic ? 'italic' : 'normal';
        node.style.lineHeight = String(lh);
      });
    }
  } else if (key === 'grid') {
    el.style.fontFamily = fontFam;
    updateSheetGridStylesInPlace();
  } else if (key === 'north') {
    const nc = st.textColor || '#0f172a';
    const nFontFam = FONT_PRESETS[st.fontPreset] || FONT_PRESETS.inter;
    const nFs = isFinite(Number(st.fontSize)) && Number(st.fontSize) > 0 ? Number(st.fontSize) : 14;
    const nTxt = document.getElementById('north-arrow-n');
    const nPolys = el.querySelectorAll('#north-arrow-rot polygon');
    if (nTxt) {
      nTxt.setAttribute('fill', nc);
      nTxt.setAttribute('font-family', nFontFam);
      nTxt.setAttribute('font-size', String(nFs));
    }
    if (nPolys[0]) { nPolys[0].setAttribute('fill', nc); nPolys[0].setAttribute('stroke', nc); }
    if (nPolys[1]) { nPolys[1].setAttribute('stroke', nc); }
  }
}

function updateSheetGridStylesInPlace() {
  const inner = document.getElementById('sheet-grid-inner');
  const pa = state.projectArea;
  const gb = state.layoutBoxes.grid;
  if (!inner || !pa || !gb || !pa.gridRowCount) return;
  const st = getEffectiveBoxStyle(gb, 'grid');
  const fontFam = FONT_PRESETS[st.fontPreset] || REPORT_FONT;
  const autoPx = Math.max(8, Math.min(20, Math.round((gb.h / pa.gridRowCount) * 0.34)));
  const fontPx = (st.fontSize && st.fontSize > 0) ? Number(st.fontSize) : autoPx;
  const adjColor = st.textColor || '#334155';
  const mainColor = st.mainTextColor || '#0f172a';
  const hlColor = st.highlightColor || '#dc2626';
  const cells = inner.children;
  let idx = 0;
  const isMainAt = (gx, gy) => pa.cellSet.has(`${gx},${gy}`);
  for (const row of pa.gridRows) {
    for (const cell of row) {
      const div = cells[idx++];
      if (!div) continue;
      div.style.fontFamily = fontFam;
      div.style.fontSize = fontPx + 'px';
      div.style.fontStyle = st.italic ? 'italic' : 'normal';
      div.style.fontWeight = cell.isMain ? '800' : (st.bold ? '700' : '600');
      div.style.color = cell.isMain ? mainColor : adjColor;
      if (cell.isMain) {
        const hlBorder = `2.4px solid ${hlColor}`;
        div.style.borderTop = !isMainAt(cell.gx, cell.gy + 1) ? hlBorder : '';
        div.style.borderBottom = !isMainAt(cell.gx, cell.gy - 1) ? hlBorder : '';
        div.style.borderLeft = !isMainAt(cell.gx - 1, cell.gy) ? hlBorder : '';
        div.style.borderRight = !isMainAt(cell.gx + 1, cell.gy) ? hlBorder : '';
      }
    }
  }
}

function applyLayoutBoxesToDom() {
  const { w: sw, h: sh } = getSheetDims();
  const sheet = document.getElementById('report-sheet');
  sheet.style.width = sw + 'px';
  sheet.style.height = sh + 'px';
  applyPageBorderToDom();

  for (const key of ['title', 'map', 'grid', 'legend', 'north']) {
    const el = document.getElementById('box-' + key);
    const b = state.layoutBoxes[key];
    if (!el || !b) continue;
    el.style.left = Math.round(b.x) + 'px';
    el.style.top = Math.round(b.y) + 'px';
    el.style.width = Math.round(b.w) + 'px';
    el.style.height = Math.round(b.h) + 'px';
    el.classList.toggle('box-selected', state.selectedBox === key);
    const st = getEffectiveBoxStyle(b, key);
    applyBoxStyleToDomEl(el, st);
    applyBuiltInBoxTypography(key, el, b, st);
  }
  const northEl = document.getElementById('box-north');
  if (northEl) northEl.style.display = state.showNorthArrow ? 'flex' : 'none';
  const northDeg = Number(state.mapRotation) || 0;
  const northRot = document.getElementById('north-arrow-rot');
  if (northRot) northRot.setAttribute('transform', `rotate(${northDeg} 32 38)`);
  const northN = document.getElementById('north-arrow-n');
  if (northN) northN.setAttribute('transform', `rotate(${-northDeg} 32 10.5)`);

  const staticGuides = document.getElementById('paper-guides-static');
  if (staticGuides) staticGuides.classList.toggle('hidden', !state.showCenterGuides);

  const bLand = document.getElementById('btn-orient-land');
  const bPort = document.getElementById('btn-orient-port');
  if (bLand && bPort) {
    bLand.classList.toggle('active', state.pageOrientation !== 'portrait');
    bPort.classList.toggle('active', state.pageOrientation === 'portrait');
  }

  const mb = state.layoutBoxes.map;
  const mapBw = getEffectiveBoxStyle(mb, 'map').borderStyle === 'none' ? 0 : (Number(getEffectiveBoxStyle(mb, 'map').borderWidth) || 0);
  state.layoutMapRect = { w: Math.max(120, Math.round(mb.w - mapBw * 2)), h: Math.max(120, Math.round(mb.h - mapBw * 2)) };
}

// ------------------------------------------------------------------------
// Phase B: Modular Layout Elements (Text, Image/Logo, Auto Scale Bar, Auto Summary, Frame)
// ------------------------------------------------------------------------
function computeScaleBarSpec(el) {
  const mw = Math.max(120, state.layoutMapRect.w || 800);
  const mh = Math.max(120, state.layoutMapRect.h || 500);
  const tf = createMapTransform(state.extent, mw, mh, null, state.mapRotation);
  const llA = tf.unproject(mw / 2 - 50, mh / 2);
  const llB = tf.unproject(mw / 2 + 50, mh / 2);
  const metersPerPx = Math.max(0.01, FI.haversineMeters(llA[0], llA[1], llB[0], llB[1]) / 100);
  const maxBarPx = Math.max(44, (el ? el.w : 200) - 34);
  const maxMeters = maxBarPx * metersPerPx;
  const niceSteps = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 2500, 4000, 5000, 8000, 10000, 15000, 20000, 25000, 40000, 50000, 100000, 200000, 500000];
  let niceMeters = niceSteps[0];
  for (const s of niceSteps) { if (s <= maxMeters) niceMeters = s; else break; }
  const barPx = Math.max(24, Math.min(maxBarPx, niceMeters / metersPerPx));
  const units = (el && el.units === 'm') ? 'm' : 'km';
  const segs = (el && Number(el.segments) === 2) ? 2 : 4;
  const fmtVal = (m) => {
    if (units === 'm' || niceMeters < 1000) return `${Math.round(m)}`;
    const km = m / 1000;
    return Number.isInteger(km) ? String(km) : km.toFixed(1);
  };
  const unitLbl = (units === 'm' || niceMeters < 1000) ? 'm' : 'km';
  const rf = Math.max(100, Math.round((metersPerPx * 1000 * MM_TO_PX) / 100) * 100);
  return {
    niceMeters, barPx, segs, unitLbl, rf,
    startLabel: '0',
    midLabel: fmtVal(niceMeters / 2),
    endLabel: `${fmtVal(niceMeters)} ${unitLbl}`
  };
}

function computeMissionSummaryRows(el) {
  const enabledFlights = state.flights.filter((f) => f.enabled !== false);
  const totalLines = state.corridors.length;
  const flownLines = state.corridors.filter((c) => c.segments && c.segments.length > 0).length;
  let stitchedPhotos = 0, totalM = 0;
  for (const c of state.corridors) {
    for (const s of (c.segments || [])) {
      stitchedPhotos += (s.photoCount || 0);
      if (s.startCoord && s.endCoord) {
        totalM += FI.haversineMeters(s.startCoord[0], s.startCoord[1], s.endCoord[0], s.endCoord[1]);
      }
    }
  }
  const rawPhotos = enabledFlights.reduce((acc, f) => acc + ((f.points && f.points.length) || 0), 0);
  const dates = enabledFlights.map((f) => f.dateStr).filter((d) => /^\d{8}$/.test(d)).sort();
  const fmtD = (d) => `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}`;
  const dateRange = dates.length ? (dates[0] === dates[dates.length - 1] ? fmtD(dates[0]) : `${fmtD(dates[0])} – ${fmtD(dates[dates.length - 1])}`) : '—';

  const rows = [];
  if (el.showFlights !== false) rows.push(['Flights', String(enabledFlights.length)]);
  if (el.showLines !== false) rows.push(['Flight Lines', `${flownLines} / ${totalLines}`]);
  if (el.showPhotos !== false) rows.push(['Photos', `${stitchedPhotos.toLocaleString()} (${rawPhotos.toLocaleString()} raw)`]);
  if (el.showDates !== false) rows.push(['Flight Dates', dateRange]);
  if (el.showLength !== false) rows.push(['Total Length', `${(totalM / 1000).toFixed(1)} km`]);
  return rows;
}

function getCachedCustomImage(src) {
  if (!src) return null;
  if (customImgCache.has(src)) {
    const hit = customImgCache.get(src);
    customImgCache.delete(src);
    customImgCache.set(src, hit);
    return hit;
  }
  if (customImgCache.size >= MAX_CUSTOM_IMG_CACHE) {
    const oldestKey = customImgCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = customImgCache.get(oldestKey);
      customImgCache.delete(oldestKey);
      if (evicted && evicted.img) {
        try { evicted.img.src = ''; } catch (_) {}
      }
    }
  }
  const entry = { img: new Image(), loaded: false, promise: null };
  entry.promise = new Promise((res) => {
    entry.img.onload = () => { entry.loaded = true; res(entry); };
    entry.img.onerror = () => { customImgCache.delete(src); res(entry); };
  });
  entry.img.src = src;
  customImgCache.set(src, entry);
  return entry;
}

function findCustomElementDom(elId) {
  const layer = document.getElementById('custom-elements-layer');
  if (!layer) return null;
  for (let i = 0; i < layer.children.length; i++) {
    if (layer.children[i].dataset && layer.children[i].dataset.box === elId) {
      return layer.children[i];
    }
  }
  return null;
}

function applyCustomElementStyleInPlace(el) {
  const box = findCustomElementDom(el.id);
  if (!box) { renderCustomElements(); return; }
  const st = getEffectiveBoxStyle(el, el.type);
  box.style.left = Math.round(el.x) + 'px';
  box.style.top = Math.round(el.y) + 'px';
  box.style.width = Math.round(el.w) + 'px';
  box.style.height = Math.round(el.h) + 'px';
  box.style.zIndex = String(el.zIndex || 12);
  applyBoxStyleToDomEl(box, st);
  const fontFam = FONT_PRESETS[st.fontPreset] || REPORT_FONT;
  if (el.type === 'text') {
    const inner = box.querySelector('.el-text-inner');
    if (inner) {
      inner.style.fontFamily = fontFam;
      inner.style.fontSize = (st.fontSize || 13) + 'px';
      inner.style.fontWeight = st.bold ? '700' : '500';
      inner.style.fontStyle = st.italic ? 'italic' : 'normal';
      inner.style.color = st.textColor || '#0f172a';
      inner.style.textAlign = st.align || 'left';
      inner.style.lineHeight = String(isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55);
      inner.textContent = el.content || 'Text Box';
    }
  } else if (el.type === 'summary') {
    const inner = box.querySelector('.el-summary-inner');
    if (inner) {
      const fs = st.fontSize || 12;
      const lh = isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55;
      inner.style.fontFamily = fontFam;
      inner.style.fontSize = fs + 'px';
      inner.style.color = st.textColor || '#0f172a';
      inner.style.fontStyle = st.italic ? 'italic' : 'normal';
      const hd = inner.querySelector('.el-summary-title');
      if (hd) {
        hd.style.fontSize = (fs + 1) + 'px';
        hd.style.color = st.textColor || '#0f172a';
        hd.style.lineHeight = String(lh);
      }
      inner.querySelectorAll('.el-summary-tbl td').forEach((td, i) => {
        td.style.lineHeight = String(lh);
        if (i % 2 === 1) {
          td.style.color = st.textColor || '#0f172a';
          td.style.fontWeight = st.bold === false ? '600' : '700';
        }
      });
    }
  } else if (el.type === 'scalebar') {
    renderCustomElements();
  }
}

function applySelectedBoxStyleInPlace(target) {
  if (!target) return;
  if (target.isCustom) {
    applyCustomElementStyleInPlace(target.obj);
    return;
  }
  const key = target.key;
  const el = document.getElementById('box-' + key);
  const b = target.obj;
  if (!el || !b) return;
  const st = getEffectiveBoxStyle(b, key);
  el.style.left = Math.round(b.x) + 'px';
  el.style.top = Math.round(b.y) + 'px';
  el.style.width = Math.round(b.w) + 'px';
  el.style.height = Math.round(b.h) + 'px';
  applyBoxStyleToDomEl(el, st);
  applyBuiltInBoxTypography(key, el, b, st);
  if (key === 'map') {
    const mapBw = st.borderStyle === 'none' ? 0 : (Number(st.borderWidth) || 0);
    state.layoutMapRect = { w: Math.max(120, Math.round(b.w - mapBw * 2)), h: Math.max(120, Math.round(b.h - mapBw * 2)) };
    scheduleLayoutCanvasRender();
  }
}

function renderCustomElements() {
  const layer = document.getElementById('custom-elements-layer');
  if (!layer) return;
  layer.innerHTML = '';
  const sorted = [...state.customElements].sort((a, b) => (a.zIndex || 10) - (b.zIndex || 10));

  for (const el of sorted) {
    const st = getEffectiveBoxStyle(el, el.type);
    const box = document.createElement('div');
    box.className = 'layout-box custom-el-box' + (state.selectedBox === el.id ? ' box-selected' : '');
    box.dataset.box = el.id;
    box.tabIndex = 0;
    box.style.left = Math.round(el.x) + 'px';
    box.style.top = Math.round(el.y) + 'px';
    box.style.width = Math.round(el.w) + 'px';
    box.style.height = Math.round(el.h) + 'px';
    box.style.zIndex = String(el.zIndex || 12);
    applyBoxStyleToDomEl(box, st);

    const fontFam = FONT_PRESETS[st.fontPreset] || REPORT_FONT;

    if (el.type === 'text') {
      const inner = document.createElement('div');
      inner.className = 'el-text-inner';
      inner.style.fontFamily = fontFam;
      inner.style.fontSize = (st.fontSize || 13) + 'px';
      inner.style.fontWeight = st.bold ? '700' : '500';
      inner.style.fontStyle = st.italic ? 'italic' : 'normal';
      inner.style.color = st.textColor || '#0f172a';
      inner.style.textAlign = st.align || 'left';
      inner.style.lineHeight = String(isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55);
      inner.textContent = el.content || 'Text Box';
      box.appendChild(inner);
    } else if (el.type === 'image') {
      if (el.src) {
        getCachedCustomImage(el.src);
        const img = document.createElement('img');
        img.className = 'el-img-inner';
        img.src = el.src;
        img.style.objectFit = el.fit === 'cover' ? 'cover' : 'contain';
        box.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.style.cssText = 'flex:1;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:#64748b;font-family:Inter,sans-serif;border:1px dashed #94a3b8;margin:4px;border-radius:4px;';
        ph.textContent = 'Upload Logo / Image';
        box.appendChild(ph);
      }
    } else if (el.type === 'scalebar') {
      const spec = computeScaleBarSpec(el);
      const col = sanitizeCssColor(st.textColor, '#0f172a');
      const fs = sanitizeNum(st.fontSize, 11, 6, 72);
      const fw = st.bold === false ? '500' : '700';
      const fStyle = st.italic ? 'italic' : 'normal';
      const inner = document.createElement('div');
      inner.className = 'el-scale-inner';
      inner.style.fontFamily = fontFam;
      inner.style.color = col;
      inner.style.fontStyle = fStyle;
      const barW = Math.round(sanitizeNum(spec.barPx, 100, 10, 4000));
      const svgH = 26;
      const svgW = barW + 18;
      let svgContent = '';
      if (el.styleVariant === 'line') {
        svgContent += `<line x1="9" y1="14" x2="${9 + barW}" y2="14" stroke="${col}" stroke-width="1.6"/>`;
        for (let i = 0; i <= spec.segs; i++) {
          const tx = 9 + (barW * i) / spec.segs;
          svgContent += `<line x1="${tx.toFixed(1)}" y1="${i === 0 || i === spec.segs ? 7 : 10}" x2="${tx.toFixed(1)}" y2="15" stroke="${col}" stroke-width="1.4"/>`;
        }
      } else {
        const segW = barW / spec.segs;
        for (let i = 0; i < spec.segs; i++) {
          const rx = 9 + i * segW;
          const fill = i % 2 === 0 ? col : '#ffffff';
          svgContent += `<rect x="${rx.toFixed(1)}" y="9" width="${segW.toFixed(1)}" height="6" fill="${fill}" stroke="${col}" stroke-width="1"/>`;
        }
      }
      inner.innerHTML = `
        <div style="width:${barW}px;display:flex;justify-content:space-between;font-size:${fs}px;font-weight:${fw};line-height:1.3;">
          <span>${escHtml(spec.startLabel)}</span><span>${escHtml(spec.midLabel)}</span><span>${escHtml(spec.endLabel)}</span>
        </div>
        <svg width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" style="display:block;overflow:visible;">${svgContent}</svg>
        <div style="font-size:${Math.max(9, fs - 1)}px;color:${col};opacity:0.78;font-weight:600;line-height:1.3;margin-top:-5px;">1 : ${escHtml(spec.rf.toLocaleString())}</div>
      `;
      box.appendChild(inner);
    } else if (el.type === 'summary') {
      const rows = computeMissionSummaryRows(el);
      const fs = st.fontSize || 12;
      const lh = isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.55;
      const txtCol = sanitizeCssColor(st.textColor, '#0f172a');
      const inner = document.createElement('div');
      inner.className = 'el-summary-inner';
      inner.style.fontFamily = fontFam;
      inner.style.fontSize = fs + 'px';
      inner.style.color = txtCol;
      inner.style.fontStyle = st.italic ? 'italic' : 'normal';
      const hd = document.createElement('div');
      hd.className = 'el-summary-title';
      hd.style.fontSize = (fs + 1) + 'px';
      hd.style.color = txtCol;
      hd.style.lineHeight = String(lh);
      hd.textContent = el.title || 'สรุปข้อมูลการบิน';
      const tbl = document.createElement('table');
      tbl.className = 'el-summary-tbl';
      for (const [k, v] of rows) {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td style="line-height:${lh};">${escHtml(k)}</td><td style="line-height:${lh};color:${txtCol};font-weight:${st.bold === false ? '600' : '700'};">${escHtml(v)}</td>`;
        tbl.appendChild(tr);
      }
      inner.append(hd, tbl);
      box.appendChild(inner);
    }

    const rhE = document.createElement('div');
    rhE.className = 'box-resize-edge edge-e';
    rhE.dataset.resizeCustom = el.id;
    rhE.dataset.resizeEdge = 'e';
    const rhS = document.createElement('div');
    rhS.className = 'box-resize-edge edge-s';
    rhS.dataset.resizeCustom = el.id;
    rhS.dataset.resizeEdge = 's';
    const rh = document.createElement('div');
    rh.className = 'box-resize-handle';
    rh.dataset.resizeCustom = el.id;
    box.append(rhE, rhS, rh);

    box.addEventListener('pointerdown', (ev) => {
      if (ev.target.dataset.resizeCustom) return;
      startCustomElementOp(ev, el.id, 'move');
    });
    rhE.addEventListener('pointerdown', (ev) => startCustomElementOp(ev, el.id, 'resize-e'));
    rhS.addEventListener('pointerdown', (ev) => startCustomElementOp(ev, el.id, 'resize-s'));
    rh.addEventListener('pointerdown', (ev) => startCustomElementOp(ev, el.id, 'resize'));
    layer.appendChild(box);
  }
}

function startCustomElementOp(ev, elId, mode) {
  if (ev.button !== undefined && ev.button !== 0) return;
  ev.stopPropagation(); ev.preventDefault();
  const el = state.customElements.find((x) => x.id === elId);
  if (!el) return;
  const activePointerId = ev.pointerId;
  selectLayoutBox(elId);
  const boxEl = findCustomElementDom(elId);
  const init = { x: el.x, y: el.y, w: el.w, h: el.h, cx: ev.clientX, cy: ev.clientY };
  let pushedUndo = false;
  let moveRaf = 0;
  const minW = el.type === 'scalebar' ? 110 : 40;
  const minH = el.type === 'scalebar' ? 38 : 26;

  const applyBoxGeom = () => {
    moveRaf = 0;
    if (!boxEl) {
      renderCustomElements();
      return;
    }
    boxEl.style.left = Math.round(el.x) + 'px';
    boxEl.style.top = Math.round(el.y) + 'px';
    boxEl.style.width = Math.round(el.w) + 'px';
    boxEl.style.height = Math.round(el.h) + 'px';
  };

  const onMove = (mev) => {
    if (mev.pointerId !== activePointerId) return;
    const { w: sw, h: sh } = getSheetDims();
    const dx = (mev.clientX - init.cx) / state.layCam.zoom;
    const dy = (mev.clientY - init.cy) / state.layCam.zoom;
    if (!pushedUndo && Math.hypot(dx, dy) > 2) { pushUndoSnapshot(); pushedUndo = true; }
    if (mode === 'move') {
      el.x = Math.max(0, Math.min(sw - el.w, init.x + dx));
      el.y = Math.max(0, Math.min(sh - el.h, init.y + dy));
      applySmartSnap(el, elId);
    } else {
      if (mode !== 'resize-s') el.w = Math.max(minW, Math.min(sw - el.x, init.w + dx));
      if (mode !== 'resize-e') el.h = Math.max(minH, Math.min(sh - el.y, init.h + dy));
    }
    if (!moveRaf) moveRaf = requestAnimationFrame(applyBoxGeom);
  };
  const onUp = (uev) => {
    if (uev && uev.pointerId !== undefined && uev.pointerId !== activePointerId) return;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('blur', onUp);
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    hideSnapGuides();
    if (pushedUndo) {
      if ((mode !== 'move') && el.type === 'scalebar') renderCustomElements();
      else if (boxEl) applyBoxGeom();
      syncSelectedBoxGeomInputs();
      renderContextualInspector();
      scheduleAutoSave();
    }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('blur', onUp);
}

function addCustomElement(type) {
  pushUndoSnapshot();
  const { w: sw, h: sh } = getSheetDims();
  const offset = (state.customElements.length % 5) * 14;
  const maxZ = state.customElements.reduce((m, e) => Math.max(m, e.zIndex || 12), 12);
  const id = FI.makeId('el');
  let el;
  if (type === 'text') {
    el = { id, type: 'text', label: 'Text', x: 130 + offset, y: Math.max(60, sh - 122) - offset, w: 230, h: 66, zIndex: maxZ + 1, content: 'Prepared by: Survey Section\nNote: WGS84 / UTM Zone 47N', style: defaultBoxStyle('text') };
  } else if (type === 'image') {
    el = { id, type: 'image', label: 'Logo', x: 32 + offset, y: 14 + offset, w: 72, h: 72, zIndex: maxZ + 1, src: '', fit: 'contain', style: defaultBoxStyle('image') };
  } else if (type === 'scalebar') {
    el = { id, type: 'scalebar', label: 'Scale', x: 128 + offset, y: Math.max(60, sh - 118), w: 220, h: 52, zIndex: maxZ + 1, styleVariant: 'alternating', units: 'km', segments: 4, style: defaultBoxStyle('scalebar') };
  } else if (type === 'summary') {
    el = { id, type: 'summary', label: 'Summary', x: Math.max(30, sw - 260), y: 74 + offset, w: 226, h: 126, zIndex: maxZ + 1, title: 'สรุปข้อมูลการบิน', showFlights: true, showLines: true, showPhotos: true, showDates: true, showLength: true, style: defaultBoxStyle('summary') };
  } else {
    el = { id, type: 'frame', label: 'Frame', x: 40 + offset, y: Math.max(80, sh - 134), w: 320, h: 112, zIndex: Math.max(5, maxZ - 2), style: defaultBoxStyle('frame') };
  }
  state.customElements.push(el);
  renderCustomElements();
  selectLayoutBox(el.id);
  scheduleAutoSave();
  showToast(`Added ${el.label} element`);
  return el;
}

function deleteCustomElement(id) {
  const idx = state.customElements.findIndex((x) => x.id === id);
  if (idx < 0) return;
  pushUndoSnapshot();
  state.customElements.splice(idx, 1);
  if (state.selectedBox === id) state.selectedBox = '';
  renderCustomElements();
  renderContextualInspector();
  scheduleAutoSave();
  showToast('Element removed');
}

function duplicateCustomElement(id) {
  const src = state.customElements.find((x) => x.id === id);
  if (!src) return;
  pushUndoSnapshot();
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = FI.makeId('el');
  copy.x = Math.min(getSheetDims().w - copy.w, copy.x + 18);
  copy.y = Math.min(getSheetDims().h - copy.h, copy.y + 18);
  copy.zIndex = (copy.zIndex || 12) + 1;
  state.customElements.push(copy);
  renderCustomElements();
  selectLayoutBox(copy.id);
  scheduleAutoSave();
}

function selectLayoutBox(key) {
  state.selectedBox = key || '';
  for (const k of ['title', 'map', 'grid', 'legend', 'north']) {
    const el = document.getElementById('box-' + k);
    if (el) el.classList.toggle('box-selected', state.selectedBox === k);
  }
  const customLayer = document.getElementById('custom-elements-layer');
  if (customLayer) {
    for (let i = 0; i < customLayer.children.length; i++) {
      const ch = customLayer.children[i];
      ch.classList.toggle('box-selected', !!(ch.dataset && ch.dataset.box === state.selectedBox));
    }
  }
  renderContextualInspector();
}

function syncSelectedBoxGeomInputs() {
  const target = getSelectedBoxTarget();
  if (!target) return;
  const b = target.obj;
  const map = [
    ['inp-box-x', Math.round(b.x)],
    ['inp-box-y', Math.round(b.y)],
    ['inp-box-w', Math.round(b.w)],
    ['inp-box-h', Math.round(b.h)]
  ];
  for (const [id, val] of map) {
    const inp = document.getElementById(id);
    if (inp && document.activeElement !== inp) inp.value = String(val);
  }
}

function getBoxMinDims(target) {
  if (!target) return { w: 40, h: 26 };
  if (target.isCustom) {
    return target.type === 'scalebar' ? { w: 110, h: 38 } : { w: 40, h: 26 };
  }
  const minS = {
    title: { w: 140, h: 26 },
    map: { w: 280, h: 180 },
    grid: { w: 80, h: 64 },
    legend: { w: 160, h: 60 },
    north: { w: 34, h: 42 }
  };
  return minS[target.key] || { w: 40, h: 26 };
}

function setSelectedBoxGeom(prop, rawVal) {
  const target = getSelectedBoxTarget();
  if (!target) return;
  const n = Number(rawVal);
  if (!isFinite(n)) return;
  const { w: sw, h: sh } = getSheetDims();
  const minD = getBoxMinDims(target);
  const b = target.obj;
  pushUndoSnapshot();
  if (prop === 'x') b.x = Math.max(0, Math.min(sw - b.w, Math.round(n)));
  else if (prop === 'y') b.y = Math.max(0, Math.min(sh - b.h, Math.round(n)));
  else if (prop === 'w') b.w = Math.max(minD.w, Math.min(sw - b.x, Math.round(n)));
  else if (prop === 'h') b.h = Math.max(minD.h, Math.min(sh - b.y, Math.round(n)));
  applySelectedBoxStyleInPlace(target);
  syncSelectedBoxGeomInputs();
  if (!target.isCustom && target.key === 'map') renderLayoutCanvas();
  scheduleAutoSave();
}

function alignSelectedBox(alignment) {
  const target = getSelectedBoxTarget();
  if (!target) return;
  const { w: sw, h: sh } = getSheetDims();
  const m = Math.round(Math.max(16, Math.min(32, sw * 0.022)));
  const b = target.obj;
  pushUndoSnapshot();
  if (alignment === 'left') b.x = m;
  else if (alignment === 'center-h') b.x = Math.max(0, Math.min(sw - b.w, Math.round((sw - b.w) / 2)));
  else if (alignment === 'right') b.x = Math.max(0, sw - m - b.w);
  else if (alignment === 'top') b.y = m;
  else if (alignment === 'center-v') b.y = Math.max(0, Math.min(sh - b.h, Math.round((sh - b.h) / 2)));
  else if (alignment === 'bottom') b.y = Math.max(0, sh - m - b.h);
  else if (alignment === 'full-w') { b.x = m; b.w = Math.max(getBoxMinDims(target).w, sw - m * 2); }
  applySelectedBoxStyleInPlace(target);
  syncSelectedBoxGeomInputs();
  if (!target.isCustom && target.key === 'map') renderLayoutCanvas();
  scheduleAutoSave();
}

// ------------------------------------------------------------------------
// Figma-Style Contextual Inspector (Layout Sidebar)
// ------------------------------------------------------------------------
function getSelectedBoxTarget() {
  const k = state.selectedBox;
  if (!k) return null;
  if (state.layoutBoxes[k]) return { isCustom: false, key: k, type: k, obj: state.layoutBoxes[k] };
  const el = state.customElements.find((x) => x.id === k);
  if (el) return { isCustom: true, key: el.id, type: el.type, obj: el };
  return null;
}

let lastCtxChipSig = '';
function renderContextualInspector() {
  const nav = document.getElementById('ctx-nav-bar');
  if (!nav) return;
  const sel = state.selectedBox || '';
  const chipSig = state.customElements.map((e, i) => `${e.id}:${e.label || e.type}:${i}`).join('|');

  if (chipSig !== lastCtxChipSig || !nav.children.length) {
    lastCtxChipSig = chipSig;
    nav.innerHTML = '';
    const builtIns = [
      ['', 'Page'],
      ['title', 'Title'],
      ['map', 'Map'],
      ['grid', 'Grid'],
      ['legend', 'Legend'],
      ['north', 'North']
    ];
    for (const [k, lbl] of builtIns) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ctx-chip' + (sel === k ? ' active' : '');
      chip.dataset.ctxKey = k;
      chip.textContent = lbl;
      chip.addEventListener('click', () => selectLayoutBox(k));
      nav.appendChild(chip);
    }
    state.customElements.forEach((el, idx) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ctx-chip custom' + (sel === el.id ? ' active' : '');
      chip.dataset.ctxKey = el.id;
      chip.textContent = `${el.label || el.type} ${idx + 1}`;
      chip.addEventListener('click', () => selectLayoutBox(el.id));
      nav.appendChild(chip);
    });
  } else {
    for (let i = 0; i < nav.children.length; i++) {
      const ch = nav.children[i];
      ch.classList.toggle('active', (ch.dataset.ctxKey || '') === sel);
    }
  }

  const target = getSelectedBoxTarget();
  const paneMap = {
    page: !target,
    title: !!(target && !target.isCustom && target.key === 'title'),
    map: !!(target && !target.isCustom && target.key === 'map'),
    grid: !!(target && !target.isCustom && target.key === 'grid'),
    legend: !!(target && !target.isCustom && target.key === 'legend'),
    north: !!(target && !target.isCustom && target.key === 'north'),
    custom: !!(target && target.isCustom),
    boxstyle: !!target
  };
  for (const [pKey, show] of Object.entries(paneMap)) {
    const pEl = document.getElementById('ctx-pane-' + pKey);
    if (pEl) pEl.classList.toggle('hidden', !show);
  }

  if (target && !target.isCustom && target.key === 'title') {
    const st = getEffectiveBoxStyle(target.obj, 'title');
    const wrapChk = document.getElementById('chk-title-wrap');
    if (wrapChk) wrapChk.checked = !!st.wrap;
  }

  if (target && !target.isCustom && target.key === 'grid') {
    const st = getEffectiveBoxStyle(target.obj, 'grid');
    const mainIn = document.getElementById('inp-grid-main-color');
    const adjIn = document.getElementById('inp-grid-adj-color');
    const hlIn = document.getElementById('inp-grid-hl-color');
    if (mainIn) mainIn.value = /^#[0-9a-f]{6}$/i.test(st.mainTextColor || '') ? st.mainTextColor : '#0f172a';
    if (adjIn) adjIn.value = /^#[0-9a-f]{6}$/i.test(st.textColor || '') ? st.textColor : '#334155';
    if (hlIn) hlIn.value = /^#[0-9a-f]{6}$/i.test(st.highlightColor || '') ? st.highlightColor : '#dc2626';
  }

  if (target && !target.isCustom && target.key === 'legend') {
    const st = getEffectiveBoxStyle(target.obj, 'legend');
    const hdFs = isFinite(Number(st.headerFontSize)) ? Number(st.headerFontSize) : 15;
    const hdRng = document.getElementById('rng-legend-hd-font');
    const hdVal = document.getElementById('val-legend-hd-font');
    const hdCol = document.getElementById('inp-legend-hd-color');
    const itCol = document.getElementById('inp-legend-item-color');
    if (hdRng) hdRng.value = String(hdFs);
    if (hdVal) hdVal.textContent = String(hdFs);
    if (hdCol) hdCol.value = /^#[0-9a-f]{6}$/i.test(st.headerColor || st.textColor || '') ? (st.headerColor || st.textColor) : '#0f172a';
    if (itCol) itCol.value = /^#[0-9a-f]{6}$/i.test(st.itemColor || '') ? st.itemColor : '#1e293b';
  }

  if (target && !target.isCustom && target.key === 'north') {
    const st = getEffectiveBoxStyle(target.obj, 'north');
    document.getElementById('inp-north-color').value = /^#[0-9a-f]{6}$/i.test(st.textColor || '') ? st.textColor : '#0f172a';
    const nFontSel = document.getElementById('sel-north-font');
    const nSzRng = document.getElementById('rng-north-size');
    const nSzVal = document.getElementById('val-north-size');
    if (nFontSel) nFontSel.value = st.fontPreset || 'inter';
    const nFs = isFinite(Number(st.fontSize)) && Number(st.fontSize) > 0 ? Number(st.fontSize) : 14;
    if (nSzRng) nSzRng.value = String(nFs);
    if (nSzVal) nSzVal.textContent = String(nFs);
  }

  if (target && target.isCustom) {
    const el = target.obj;
    const st = getEffectiveBoxStyle(el, el.type);
    const typeNames = { text: 'Text Box', image: 'Image / Logo', scalebar: 'Scale Bar', summary: 'Summary Table', frame: 'Frame / Border' };
    document.getElementById('ctx-custom-title').textContent = typeNames[el.type] || 'Element';
    ['text', 'image', 'scalebar', 'summary', 'frame'].forEach((t) => {
      document.getElementById('el-props-' + t).classList.toggle('hidden', el.type !== t);
    });
    if (el.type === 'text') {
      const ta = document.getElementById('inp-el-text');
      if (document.activeElement !== ta) ta.value = el.content || '';
      document.getElementById('sel-el-align').value = st.align || 'left';
      document.getElementById('chk-el-bold').checked = !!st.bold;
      document.getElementById('chk-el-italic').checked = !!st.italic;
    } else if (el.type === 'image') {
      document.getElementById('sel-el-img-fit').value = el.fit || 'contain';
    } else if (el.type === 'scalebar') {
      document.getElementById('sel-el-scale-style').value = el.styleVariant || 'alternating';
      document.getElementById('sel-el-scale-units').value = el.units || 'km';
      document.getElementById('sel-el-scale-segs').value = String(el.segments || 4);
      const spec = computeScaleBarSpec(el);
      document.getElementById('el-scale-info').textContent = `Auto scale: 0 – ${spec.endLabel} (1 : ${spec.rf.toLocaleString()})`;
    } else if (el.type === 'summary') {
      const sumIn = document.getElementById('inp-el-sum-title');
      if (document.activeElement !== sumIn) sumIn.value = el.title || 'สรุปข้อมูลการบิน';
      document.getElementById('chk-sum-flights').checked = el.showFlights !== false;
      document.getElementById('chk-sum-lines').checked = el.showLines !== false;
      document.getElementById('chk-sum-photos').checked = el.showPhotos !== false;
      document.getElementById('chk-sum-dates').checked = el.showDates !== false;
      document.getElementById('chk-sum-length').checked = el.showLength !== false;
    }
  }

  if (target) {
    const st = getEffectiveBoxStyle(target.obj, target.type);
    const showTypo = ['title', 'grid', 'legend', 'text', 'scalebar', 'summary'].includes(target.type);
    const showFontSize = ['title', 'grid', 'text', 'scalebar', 'summary'].includes(target.type);
    const supportsAutoSize = ['title', 'grid'].includes(target.type);
    const showTextColor = ['title', 'text', 'scalebar', 'summary'].includes(target.type);
    const showAlign = ['title', 'text'].includes(target.type);
    const showLineHeight = ['title', 'legend', 'text', 'summary'].includes(target.type);

    document.getElementById('box-typo-row').classList.toggle('hidden', !showTypo);
    const textColField = document.getElementById('box-text-color-field');
    if (textColField) textColField.classList.toggle('hidden', !showTextColor);
    document.getElementById('box-fontsize-row').classList.toggle('hidden', !showFontSize);

    const textStyleRow = document.getElementById('box-text-style-row');
    if (textStyleRow) textStyleRow.classList.toggle('hidden', !showTypo);
    const alignGrp = document.getElementById('box-align-group');
    if (alignGrp) alignGrp.classList.toggle('hidden', !showAlign);
    const lhRow = document.getElementById('box-lineheight-row');
    if (lhRow) lhRow.classList.toggle('hidden', !showLineHeight);

    if (showTypo) {
      document.getElementById('sel-box-font').value = st.fontPreset || 'sarabun';
      if (showTextColor) {
        document.getElementById('inp-box-text-color').value = /^#[0-9a-f]{6}$/i.test(st.textColor || '') ? st.textColor : '#0f172a';
      }
      const isBold = target.type === 'title' ? (st.bold !== false) : (target.type === 'scalebar' ? st.bold !== false : !!st.bold);
      const bBold = document.getElementById('btn-box-bold');
      const bItal = document.getElementById('btn-box-italic');
      if (bBold) { bBold.classList.toggle('active-toggle', isBold); bBold.setAttribute('aria-pressed', String(isBold)); }
      if (bItal) { bItal.classList.toggle('active-toggle', !!st.italic); bItal.setAttribute('aria-pressed', String(!!st.italic)); }
      if (showAlign) {
        const curAlign = st.align || (target.type === 'title' ? 'center' : 'left');
        document.querySelectorAll('[data-box-align]').forEach((btn) => {
          btn.classList.toggle('active-toggle', btn.dataset.boxAlign === curAlign);
        });
      }
      if (showLineHeight) {
        const lh = isFinite(Number(st.lineHeight)) ? Number(st.lineHeight) : 1.5;
        const lhRng = document.getElementById('rng-box-lineheight');
        const lhVal = document.getElementById('val-box-lineheight');
        if (lhRng) lhRng.value = String(lh);
        if (lhVal) lhVal.textContent = lh.toFixed(2);
      }
    }
    if (showFontSize) {
      let autoFs = 13;
      if (target.type === 'title') autoFs = Math.max(14, Math.min(64, Math.round(target.obj.h * 0.72)));
      else if (target.type === 'grid' && state.projectArea && state.projectArea.gridRowCount) {
        autoFs = Math.max(8, Math.min(20, Math.round((target.obj.h / state.projectArea.gridRowCount) * 0.34)));
      }
      const isAuto = supportsAutoSize && (!st.fontSize || st.fontSize <= 0);
      const fsVal = isAuto ? autoFs : Number(st.fontSize || autoFs);
      document.getElementById('rng-box-fontsize').value = Math.max(8, Math.min(64, fsVal));
      document.getElementById('val-box-fontsize').textContent = String(fsVal);
      const fsNum = document.getElementById('inp-box-fontsize');
      if (fsNum && document.activeElement !== fsNum) fsNum.value = String(fsVal);
      const autoBtn = document.getElementById('btn-box-fontsize-auto');
      if (autoBtn) {
        autoBtn.classList.toggle('hidden', !supportsAutoSize);
        autoBtn.classList.toggle('active-toggle', isAuto);
      }
    }
    document.getElementById('inp-box-bg').value = /^#[0-9a-f]{6}$/i.test(st.bgColor || '') ? st.bgColor : '#ffffff';
    document.getElementById('chk-box-bg-none').checked = !!st.bgTransparent;
    document.getElementById('inp-box-bg').disabled = !!st.bgTransparent;
    document.getElementById('sel-box-bstyle').value = st.borderStyle || 'solid';
    document.getElementById('inp-box-bcolor').value = /^#[0-9a-f]{6}$/i.test(st.borderColor || '') ? st.borderColor : '#1e293b';
    document.getElementById('rng-box-bwidth').value = st.borderWidth ?? 1.5;
    document.getElementById('val-box-bwidth').textContent = String(st.borderWidth ?? 1.5);
    document.getElementById('rng-box-radius').value = st.borderRadius ?? 0;
    document.getElementById('val-box-radius').textContent = String(st.borderRadius ?? 0);
    const opPct = Math.round((isFinite(st.opacity) ? st.opacity : 1) * 100);
    document.getElementById('rng-box-opacity').value = opPct;
    document.getElementById('val-box-opacity').textContent = opPct + '%';
    syncSelectedBoxGeomInputs();
  }
}

// ------------------------------------------------------------------------
// Layout Templates Engine (Save / Apply / Export / Import .json)
// ------------------------------------------------------------------------
function getBuiltInTemplates() {
  const a4L = { size: 'A4', orientation: 'landscape', customW: 297, customH: 210, unit: 'mm' };
  const a4P = { size: 'A4', orientation: 'portrait', customW: 210, customH: 297, unit: 'mm' };
  const a3L = { size: 'A3', orientation: 'landscape', customW: 420, customH: 297, unit: 'mm' };
  return [
    {
      id: 'preset_a4_std', name: 'Standard A4 Landscape', builtin: true,
      desc: 'Classic horizontal report with Title, Map, North Arrow, Sheet Grid & Legend',
      data: {
        type: 'tgis-flight-layout-template-v1',
        pageSetup: a4L, pageBorder: defaultPageBorder(), mapRotation: 0, frameMargin: 0.06,
        showNorthArrow: true, showSheetGrid: true,
        layoutBoxes: defaultLayoutBoxes('landscape', a4L), customElements: []
      }
    },
    {
      id: 'preset_a4_port_scale', name: 'A4 Portrait + Scale Bar & Border', builtin: true,
      desc: 'Vertical A4 sheet with crisp page border and automatic ground Scale Bar',
      data: {
        type: 'tgis-flight-layout-template-v1',
        pageSetup: a4P, pageBorder: { enabled: true, color: '#0f172a', width: 1.5, margin: 12, style: 'solid' },
        mapRotation: 0, frameMargin: 0.06, showNorthArrow: true, showSheetGrid: true,
        layoutBoxes: defaultLayoutBoxes('portrait', a4P),
        customElements: [
          { id: 'el_p_scale', type: 'scalebar', label: 'Scale', x: 36, y: 874, w: 206, h: 52, zIndex: 14, styleVariant: 'alternating', units: 'km', segments: 4, style: defaultBoxStyle('scalebar') }
        ]
      }
    },
    {
      id: 'preset_a3_exec', name: 'A3 Executive (Scale + Summary + Notes)', builtin: true,
      desc: 'Large A3 Landscape with double page border, auto Scale Bar, Mission Summary & Author box',
      data: {
        type: 'tgis-flight-layout-template-v1',
        pageSetup: a3L, pageBorder: { enabled: true, color: '#1e293b', width: 1.5, margin: 16, style: 'double' },
        mapRotation: 0, frameMargin: 0.06, showNorthArrow: true, showSheetGrid: true,
        layoutBoxes: defaultLayoutBoxes('landscape', a3L),
        customElements: [
          { id: 'el_a3_scale', type: 'scalebar', label: 'Scale', x: 168, y: 956, w: 240, h: 54, zIndex: 14, styleVariant: 'alternating', units: 'km', segments: 4, style: defaultBoxStyle('scalebar') },
          { id: 'el_a3_sum', type: 'summary', label: 'Summary', x: 1300, y: 100, w: 236, h: 134, zIndex: 14, title: 'สรุปข้อมูลการบิน', showFlights: true, showLines: true, showPhotos: true, showDates: true, showLength: true, style: defaultBoxStyle('summary') },
          { id: 'el_a3_note', type: 'text', label: 'Notes', x: 168, y: 1020, w: 240, h: 62, zIndex: 14, content: 'Prepared by: Aerial Survey Section\nCRS: WGS84 / UTM Zone 47N', style: defaultBoxStyle('text') }
        ]
      }
    }
  ];
}

function loadUserTemplates() {
  try {
    const arr = JSON.parse(localStorage.getItem(TPL_KEY) || '[]');
    if (Array.isArray(arr)) return arr;
  } catch (_) {}
  return [];
}

function saveUserTemplates(arr) {
  try { localStorage.setItem(TPL_KEY, JSON.stringify(arr)); } catch (_) {}
}

function buildLayoutTemplatePayload(name) {
  return {
    type: 'tgis-flight-layout-template-v1',
    name: String(name || 'Custom Layout').trim() || 'Custom Layout',
    savedAt: new Date().toISOString(),
    pageSetup: JSON.parse(JSON.stringify(state.pageSetup)),
    pageBorder: JSON.parse(JSON.stringify(state.pageBorder)),
    mapRotation: state.mapRotation,
    frameMargin: state.frameMargin,
    showNorthArrow: state.showNorthArrow,
    showSheetGrid: state.showSheetGrid,
    showProjectArea: state.showProjectArea,
    showDots: state.showDots,
    showLabels: state.showLabels,
    showAllEoPoints: state.showAllEoPoints,
    eoPointsSource: state.eoPointsSource,
    eoPointStyle: JSON.parse(JSON.stringify(state.eoPointStyle)),
    labelStyle: JSON.parse(JSON.stringify(state.labelStyle)),
    basemapStyle: state.basemapStyle,
    basemapOpacity: state.basemapOpacity,
    showBasemap: state.showBasemap !== false,
    showRefPolygons: state.showRefPolygons !== false,
    lineWidth: state.lineWidth,
    legendTitle: state.legendTitle,
    legendNote: state.legendNote,
    legendCols: state.legendCols,
    legendFontSize: state.legendFontSize,
    layoutBoxes: JSON.parse(JSON.stringify(state.layoutBoxes)),
    customElements: JSON.parse(JSON.stringify(state.customElements))
  };
}

function applyLayoutTemplate(tplData, tplName) {
  const d = (tplData && tplData.data) ? tplData.data : tplData;
  if (!d || d.type !== 'tgis-flight-layout-template-v1') throw new Error('Invalid layout template JSON');
  pushUndoSnapshot();
  // Strictly applies layout & styling ONLY — NEVER overwrites flights, SHP lines, sheets, or line/label overrides!
  state.pageSetup = { ...defaultPageSetup(), ...(d.pageSetup || {}) };
  state.pageOrientation = state.pageSetup.orientation === 'portrait' ? 'portrait' : 'landscape';
  state.pageBorder = { ...defaultPageBorder(), ...(d.pageBorder || {}) };
  if (isFinite(d.mapRotation)) state.mapRotation = Number(d.mapRotation);
  if (isFinite(d.frameMargin)) state.frameMargin = Number(d.frameMargin);
  if (d.showNorthArrow !== undefined) state.showNorthArrow = !!d.showNorthArrow;
  if (d.showSheetGrid !== undefined) state.showSheetGrid = !!d.showSheetGrid;
  if (d.showProjectArea !== undefined) state.showProjectArea = !!d.showProjectArea;
  if (d.showDots !== undefined) state.showDots = !!d.showDots;
  if (d.showLabels !== undefined) state.showLabels = !!d.showLabels;
  if (d.showAllEoPoints !== undefined) state.showAllEoPoints = !!d.showAllEoPoints;
  if (d.eoPointsSource) state.eoPointsSource = d.eoPointsSource === 'raw' ? 'raw' : 'stitched';
  if (d.eoPointStyle) state.eoPointStyle = { ...defaultEoPointStyle(), ...d.eoPointStyle };
  if (d.labelStyle) {
    state.labelStyle = { ...defaultLabelStyle(), ...d.labelStyle };
    state.labelSize = state.labelStyle.fontSize;
    state.labelColorByFlight = state.labelStyle.colorMode === 'flight';
    state.labelShowLeader = state.labelStyle.leaderEnabled !== false;
  }
  if (d.basemapStyle) state.basemapStyle = d.basemapStyle;
  if (isFinite(d.basemapOpacity)) state.basemapOpacity = Number(d.basemapOpacity);
  if (d.showBasemap !== undefined) state.showBasemap = !!d.showBasemap;
  if (d.showRefPolygons !== undefined) state.showRefPolygons = !!d.showRefPolygons;
  if (isFinite(d.lineWidth)) state.lineWidth = Number(d.lineWidth);
  if (d.legendTitle !== undefined) state.legendTitle = d.legendTitle;
  if (d.legendNote !== undefined) state.legendNote = d.legendNote;
  if (d.legendCols) state.legendCols = d.legendCols;
  if (isFinite(d.legendFontSize)) state.legendFontSize = Number(d.legendFontSize);

  state.layoutBoxes = d.layoutBoxes
    ? { ...defaultLayoutBoxes(state.pageOrientation, state.pageSetup), ...JSON.parse(JSON.stringify(d.layoutBoxes)) }
    : defaultLayoutBoxes(state.pageOrientation, state.pageSetup);
  state.customElements = Array.isArray(d.customElements)
    ? JSON.parse(JSON.stringify(d.customElements)).map((e) => ({ ...e, id: FI.makeId('el') }))
    : [];
  state.selectedBox = '';

  updateDynamicPrintStyle();
  syncAllInputsFromState();
  state.extent = FI.computeFullExtent(state.corridors, state.projectArea, state.plannedLines, state.frameMargin);
  applyLayoutBoxesToDom();
  renderSheetGrid();
  renderLegend();
  renderCustomElements();
  renderContextualInspector();
  updateQaBadges();
  if (state.mode === 'layout') { fitLayoutPaper(); renderLayoutCanvas(); }
  else renderMapCanvas();
  scheduleAutoSave();
  showToast(`Applied template: ${tplName || d.name || 'Layout'}`);
}

function exportTemplateJson(tplObj) {
  const payload = tplObj.data ? { ...tplObj.data, name: tplObj.name } : tplObj;
  const safe = (payload.name || 'Layout_Template').replace(/[\s/\\:*?"<>|]+/g, '_');
  const tplBlob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  if (window.TGISPlatform && typeof window.TGISPlatform.saveFile === 'function') {
    window.TGISPlatform.saveFile(`${safe}_LayoutTemplate.json`, tplBlob, 'application/json');
  } else {
    const url = URL.createObjectURL(tplBlob);
    const a = document.createElement('a'); a.href = url; a.download = `${safe}_LayoutTemplate.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  showToast(`Exported ${safe}_LayoutTemplate.json`);
}

function renderTemplatesModal() {
  const userList = document.getElementById('tpl-user-list');
  const presetList = document.getElementById('tpl-preset-list');
  const users = loadUserTemplates();
  userList.innerHTML = '';
  if (!users.length) {
    userList.innerHTML = '<div class="muted" style="font-size:11px;padding:6px 2px;">No saved templates yet. Save your current layout above.</div>';
  } else {
    for (const tpl of users) {
      const ps = tpl.data?.pageSetup || defaultPageSetup();
      const elCount = (tpl.data?.customElements || []).length;
      const card = document.createElement('div'); card.className = 'tpl-card';
      card.innerHTML = `<div><div class="tpl-card-title">${escHtml(tpl.name)}</div><div class="tpl-card-meta">${escHtml(ps.size)} ${escHtml(ps.orientation)} · ${elCount} custom elements</div></div>`;
      const acts = document.createElement('div'); acts.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
      const bApply = document.createElement('button'); bApply.type = 'button'; bApply.className = 'btn xs primary'; bApply.textContent = 'Apply';
      bApply.addEventListener('click', () => { applyLayoutTemplate(tpl.data, tpl.name); document.getElementById('templates-modal').classList.add('hidden'); });
      const bExp = document.createElement('button'); bExp.type = 'button'; bExp.className = 'btn xs'; bExp.textContent = 'Export';
      bExp.addEventListener('click', () => exportTemplateJson(tpl));
      const bDel = document.createElement('button'); bDel.type = 'button'; bDel.className = 'btn xs danger'; bDel.textContent = 'Del';
      bDel.addEventListener('click', () => { saveUserTemplates(loadUserTemplates().filter((x) => x.id !== tpl.id)); renderTemplatesModal(); });
      acts.append(bApply, bExp, bDel);
      card.appendChild(acts);
      userList.appendChild(card);
    }
  }

  presetList.innerHTML = '';
  for (const preset of getBuiltInTemplates()) {
    const card = document.createElement('div'); card.className = 'tpl-card';
    card.innerHTML = `<div><div class="tpl-card-title">${escHtml(preset.name)}</div><div class="tpl-card-meta">${escHtml(preset.desc)}</div></div>`;
    const acts = document.createElement('div'); acts.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
    const bApply = document.createElement('button'); bApply.type = 'button'; bApply.className = 'btn xs soft'; bApply.textContent = 'Apply';
    bApply.addEventListener('click', () => { applyLayoutTemplate(preset.data, preset.name); document.getElementById('templates-modal').classList.add('hidden'); });
    const bExp = document.createElement('button'); bExp.type = 'button'; bExp.className = 'btn xs'; bExp.textContent = 'Export';
    bExp.addEventListener('click', () => exportTemplateJson(preset));
    acts.append(bApply, bExp);
    card.appendChild(acts);
    presetList.appendChild(card);
  }
}

function openTemplatesModal() {
  document.getElementById('inp-tpl-name').value = '';
  renderTemplatesModal();
  document.getElementById('templates-modal').classList.remove('hidden');
}

let layoutCanvasRaf = 0;
function scheduleLayoutCanvasRender() {
  if (layoutCanvasRaf) return;
  layoutCanvasRaf = requestAnimationFrame(() => {
    layoutCanvasRaf = 0;
    renderLayoutCanvas();
  });
}

function renderLayoutCanvas() {
  if (layoutCanvasRaf) {
    cancelAnimationFrame(layoutCanvasRaf);
    layoutCanvasRaf = 0;
  }
  const { w, h } = state.layoutMapRect;
  const tf = createMapTransform(state.extent, w, h, null, state.mapRotation);

  const canvas = document.getElementById('layout-basemap-canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(w * dpr), targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBasemapToCanvas(ctx, tf, getEffectiveBasemapStyle(), state.basemapOpacity, scheduleLayTileRedraw);

  const svg = document.getElementById('layout-svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.replaceChildren();
  appendRefPolygonsToSvg(svg, tf, true);

  const activeLbl = state.labels.find((l) => l.key === (state.hoveredLabelKey || state.selectedLabelKey)) || null;

  // 1) Boundary
  if (state.showProjectArea && state.projectArea && state.projectArea.outerEdges.length) {
    const g = svgEl('g');
    for (const edge of state.projectArea.outerEdges) {
      const a = tf.project(edge[0][0], edge[0][1]), b = tf.project(edge[1][0], edge[1][1]);
      g.appendChild(svgEl('line', { x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1), stroke: '#0f172a', 'stroke-width': 1.8, 'stroke-linecap': 'square' }));
    }
    svg.appendChild(g);
  }

  // 2) Colored Flight Lines (Clean Print View — NO gaps or selection noise!)
  const gLines = svgEl('g');
  for (const c of state.corridors) {
    for (const seg of (c.segments || [])) {
      if (!seg.coords || seg.coords.length < 2) continue;
      const ptsStr = seg.coords.map((pt) => { const p = tf.project(pt[0], pt[1]); return `${p[0].toFixed(1)},${p[1].toFixed(1)}`; }).join(' ');
      const isLblParent = activeLbl && activeLbl.corridorKey === c.key && activeLbl.segIndex === seg.segIndex;
      if (isLblParent) {
        gLines.appendChild(svgEl('polyline', { points: ptsStr, fill: 'none', stroke: 'rgba(29,78,216,0.34)', 'stroke-width': (state.lineWidth + 7).toFixed(1), 'stroke-linecap': 'round' }));
      }
      gLines.appendChild(svgEl('polyline', { points: ptsStr, fill: 'none', stroke: seg.color, 'stroke-width': state.lineWidth.toFixed(1), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    }
  }
  svg.appendChild(gLines);

  // 3) All EO Points on dedicated 60fps Canvas (strictly ABOVE flight lines, BELOW endpoints & labels!)
  const eoCanvas = document.getElementById('layout-eo-canvas');
  if (eoCanvas.width !== targetW || eoCanvas.height !== targetH) {
    eoCanvas.width = targetW;
    eoCanvas.height = targetH;
  }
  const eoCtx = eoCanvas.getContext('2d');
  eoCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  eoCtx.clearRect(0, 0, w, h);
  drawAllEoPointsToCanvas(eoCtx, tf, { scaleMult: 1, soloFlightId: '', snapToPlanned: state.snapToPlanned });

  const ovSvg = document.getElementById('layout-overlay-svg');
  ovSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  ovSvg.replaceChildren();

  // 4) Endpoint Markers
  if (state.showDots) {
    const gDots = svgEl('g');
    for (const c of state.corridors) {
      for (const seg of (c.segments || [])) {
        const ends = [{ coord: seg.startCoord, side: 'start' }];
        if (seg.photoCount > 1 || seg.endPt.name !== seg.startPt.name || seg.isManual) ends.push({ coord: seg.endCoord, side: 'end' });
        for (const item of ends) {
          const p = tf.project(item.coord[0], item.coord[1]);
          const isHi = activeLbl && activeLbl.corridorKey === c.key && activeLbl.segIndex === seg.segIndex && activeLbl.side === item.side;
          if (isHi) gDots.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 8, fill: 'rgba(29,78,216,0.2)', stroke: '#1d4ed8', 'stroke-width': 1.6 }));
          gDots.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 3.7, fill: '#fff', stroke: isHi ? '#1d4ed8' : '#0f172a', 'stroke-width': isHi ? 1.8 : 1.1 }));
          gDots.appendChild(svgEl('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 1.15, fill: isHi ? '#1d4ed8' : '#0f172a' }));
        }
      }
    }
    ovSvg.appendChild(gDots);
  }

  // 4b) Reference Polygon Labels (WYSIWYG on Layout & Export!)
  appendRefPolygonLabelsToSvg(ovSvg, tf, true);

  // 5) Draggable Labels with Leader Lines (Label Properties Pro + Per-Label Overrides!)
  state.labels = FI.computeEndpointLabels(state.corridors, (lon, lat) => tf.project(lon, lat), state.labelOverrides, { fontSize: state.labelStyle.fontSize * 0.84 });
  if (state.showLabels) {
    const gLabels = svgEl('g');
    for (const lbl of state.labels) {
      if (lbl.hidden) continue;
      const lx = lbl.px + lbl.dx, ly = lbl.py + lbl.dy;
      const anchor = lbl.align === 'start' ? 'start' : (lbl.align === 'end' ? 'end' : 'middle');
      const rp = resolveLabelRenderProps(lbl);
      const grp = svgEl('g', { class: 'lbl-group' + (lbl.key === state.selectedLabelKey ? ' selected' : '') + (lbl.key === state.hoveredLabelKey ? ' hovered' : ''), 'data-label-key': lbl.key });
      const dragDist = Math.hypot(lbl.customDx || 0, lbl.customDy || 0);
      const dashSvg = getLeaderDashSvg(rp.leaderDash);
      const leaderAttrs = {
        x1: lbl.px.toFixed(1), y1: lbl.py.toFixed(1),
        x2: lx.toFixed(1), y2: (ly - 3).toFixed(1),
        stroke: rp.leaderColor, 'stroke-width': rp.leaderWidth,
        opacity: (rp.leaderEnabled && dragDist > 6) ? 0.88 : 0
      };
      if (dashSvg) leaderAttrs['stroke-dasharray'] = dashSvg;
      const leaderEl = svgEl('line', leaderAttrs);
      const rotAttr = rp.angle ? { transform: `rotate(${rp.angle} ${lx.toFixed(1)} ${ly.toFixed(1)})` } : {};
      const halo = svgEl('text', {
        x: lx.toFixed(1), y: ly.toFixed(1), 'text-anchor': anchor,
        'font-size': rp.fontSize, 'font-weight': rp.fontWeight, 'font-style': rp.fontStyle,
        'font-family': rp.fontFamily, stroke: rp.haloColor,
        'stroke-width': (rp.haloEnabled && rp.haloWidth > 0) ? rp.haloWidth : 0,
        'stroke-linejoin': 'round', fill: rp.haloColor,
        opacity: (rp.haloEnabled && rp.haloWidth > 0) ? 1 : 0, ...rotAttr
      });
      halo.textContent = lbl.text;
      const fg = svgEl('text', {
        class: 'lbl-fg', x: lx.toFixed(1), y: ly.toFixed(1), 'text-anchor': anchor,
        'font-size': rp.fontSize, 'font-weight': rp.fontWeight, 'font-style': rp.fontStyle,
        'font-family': rp.fontFamily, fill: rp.fillColor, ...rotAttr
      });
      fg.textContent = lbl.text;
      grp.append(leaderEl, halo, fg);
      attachLayoutLabelDrag(grp, lbl, halo, fg, leaderEl, rp);
      gLabels.appendChild(grp);
    }
    ovSvg.appendChild(gLabels);
  }

  svg.onclick = (ev) => {
    ev.stopPropagation();
    state.selectedLabelKey = '';
    selectLayoutBox('map');
    renderLabelFloatBar();
    renderLayoutCanvas();
  };
  const scaleEls = state.customElements.filter((e) => e.type === 'scalebar');
  if (scaleEls.length) {
    const sig = scaleEls.map((e) => {
      const sp = computeScaleBarSpec(e);
      return `${e.id}:${sp.niceMeters}:${Math.round(sp.barPx)}:${sp.rf}`;
    }).join('|');
    if (sig !== lastScaleBarSpecSig) {
      lastScaleBarSpecSig = sig;
      renderCustomElements();
    }
  } else {
    lastScaleBarSpecSig = '';
  }
}

function attachLayoutLabelDrag(grp, lbl, halo, fg, leaderEl, rp) {
  grp.addEventListener('pointerenter', () => { state.hoveredLabelKey = lbl.key; grp.classList.add('hovered'); });
  grp.addEventListener('pointerleave', () => { if (state.hoveredLabelKey === lbl.key) state.hoveredLabelKey = ''; grp.classList.remove('hovered'); });
  grp.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    ev.stopPropagation();
    const activePointerId = ev.pointerId;
    try { grp.setPointerCapture(activePointerId); } catch (_) {}
    const startX = ev.clientX, startY = ev.clientY;
    const initCustomDx = lbl.customDx || 0, initCustomDy = lbl.customDy || 0;
    const baseDx = lbl.dx - initCustomDx, baseDy = lbl.dy - initCustomDy;
    let curDx = initCustomDx, curDy = initCustomDy, moved = false;
    const deg = rp ? rp.angle : 0;
    const showLeader = rp ? rp.leaderEnabled : true;

    const placeAt = (dxVal, dyVal) => {
      const nx = lbl.px + baseDx + dxVal, ny = lbl.py + baseDy + dyVal;
      halo.setAttribute('x', nx.toFixed(1)); halo.setAttribute('y', ny.toFixed(1));
      fg.setAttribute('x', nx.toFixed(1)); fg.setAttribute('y', ny.toFixed(1));
      if (deg) {
        const rotStr = `rotate(${deg} ${nx.toFixed(1)} ${ny.toFixed(1)})`;
        halo.setAttribute('transform', rotStr);
        fg.setAttribute('transform', rotStr);
      }
      leaderEl.setAttribute('x2', nx.toFixed(1)); leaderEl.setAttribute('y2', (ny - 3).toFixed(1));
      leaderEl.setAttribute('opacity', (showLeader && Math.hypot(dxVal, dyVal) > 6) ? '0.88' : '0');
    };

    const onMove = (mev) => {
      if (mev.pointerId !== activePointerId) return;
      const dx = (mev.clientX - startX) / state.layCam.zoom;
      const dy = (mev.clientY - startY) / state.layCam.zoom;
      if (Math.hypot(dx, dy) > 2) moved = true;
      if (!moved) return;
      curDx = initCustomDx + dx; curDy = initCustomDy + dy;
      placeAt(curDx, curDy);
    };
    const onUp = (uev) => {
      if (uev && uev.pointerId !== undefined && uev.pointerId !== activePointerId) return;
      try { grp.releasePointerCapture(activePointerId); } catch (_) {}
      grp.removeEventListener('pointermove', onMove);
      grp.removeEventListener('pointerup', onUp);
      grp.removeEventListener('pointercancel', onUp);
      if (uev && uev.type === 'pointercancel') {
        placeAt(initCustomDx, initCustomDy);
        return;
      }
      if (moved) {
        pushUndoSnapshot();
        state.labelOverrides[lbl.key] = { ...(state.labelOverrides[lbl.key] || {}), dx: curDx, dy: curDy };
        scheduleAutoSave();
      }
      state.selectedLabelKey = lbl.key;
      renderLabelFloatBar();
      renderLayoutCanvas();
    };
    grp.addEventListener('pointermove', onMove);
    grp.addEventListener('pointerup', onUp);
    grp.addEventListener('pointercancel', onUp);
  });
}

function renderLabelFloatBar() {
  const bar = document.getElementById('label-float-bar');
  const lbl = state.labels.find((l) => l.key === state.selectedLabelKey);
  if (!lbl || state.mode !== 'layout') { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  const ov = state.labelOverrides[lbl.key] || {};
  const rp = resolveLabelRenderProps(lbl);
  document.getElementById('lbl-float-dot').style.background = lbl.color;
  const textIn = document.getElementById('inp-lbl-text');
  if (document.activeElement !== textIn) textIn.value = lbl.text;
  const fontSel = document.getElementById('sel-lbl-font');
  if (fontSel) fontSel.value = ov.fontPreset || '';
  const sizeIn = document.getElementById('inp-lbl-size');
  if (document.activeElement !== sizeIn) {
    sizeIn.value = (isFinite(ov.fontSize) && ov.fontSize > 0) ? String(ov.fontSize) : '';
    sizeIn.placeholder = String(state.labelStyle.fontSize);
  }
  const bBold = document.getElementById('btn-lbl-bold');
  const bItal = document.getElementById('btn-lbl-italic');
  const isBold = rp.fontWeight === '700';
  const isItal = rp.fontStyle === 'italic';
  if (bBold) { bBold.classList.toggle('active-toggle', isBold); bBold.setAttribute('aria-pressed', String(isBold)); }
  if (bItal) { bItal.classList.toggle('active-toggle', isItal); bItal.setAttribute('aria-pressed', String(isItal)); }
  document.getElementById('inp-lbl-color').value = /^#[0-9a-f]{6}$/i.test(rp.fillColor) ? rp.fillColor : '#0f172a';
  document.getElementById('btn-lbl-color-auto').classList.toggle('active-toggle', !ov.color);
  const angSel = document.getElementById('sel-lbl-angle');
  angSel.value = (ov.angle !== null && ov.angle !== undefined && ov.angle !== '') ? String(ov.angle) : '';
  document.getElementById('btn-lbl-hide').textContent = lbl.hidden ? 'Show' : 'Hide';
}

// ------------------------------------------------------------------------
// Column-Major Top-to-Bottom Legend & Sheet Grid
// ------------------------------------------------------------------------
function getVisibleLegendFlights() { return state.flights.filter((f) => f.enabled !== false && f.showInLegend !== false); }
function formatFlightLegendText(fl) { const bs = String(fl.bsNote || '').trim(); return bs ? `${fl.legendName} (${bs})` : fl.legendName; }

function renderLegend() {
  const wrap = document.getElementById('legend-items');
  const items = getVisibleLegendFlights();
  const useSingle = state.legendCols === '1' || (state.legendCols === 'auto' && items.length <= 4);
  const cols = useSingle ? 1 : 2;
  const rowsPerCol = cols === 1 ? Math.max(1, items.length) : Math.max(1, Math.ceil(items.length / 2));
  const lSt = getEffectiveBoxStyle(state.layoutBoxes.legend, 'legend');
  const itemColor = lSt.itemColor || '#1e293b';
  const lh = isFinite(Number(lSt.lineHeight)) ? Number(lSt.lineHeight) : 1.55;

  // Column-major: items fill Top -> Bottom in Col 1, then Top -> Bottom in Col 2!
  wrap.style.gridAutoFlow = 'column';
  wrap.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  wrap.style.gridTemplateRows = `repeat(${rowsPerCol}, auto)`;
  wrap.innerHTML = '';

  for (const fl of items) {
    const item = document.createElement('div');
    item.className = 'legend-item';
    item.style.fontSize = state.legendFontSize + 'px';
    item.style.color = itemColor;
    item.style.fontWeight = lSt.bold ? '700' : '600';
    item.style.fontStyle = lSt.italic ? 'italic' : 'normal';
    item.style.lineHeight = String(lh);
    const sw = document.createElement('span');
    sw.className = 'legend-swatch'; sw.style.background = fl.color;
    const txt = document.createElement('span');
    txt.textContent = fl.legendName;
    item.append(sw, txt);
    if (fl.bsNote && fl.bsNote.trim()) {
      const bs = document.createElement('span');
      bs.className = 'legend-bs-tag';
      bs.style.color = itemColor;
      bs.textContent = `(${fl.bsNote.trim()})`;
      item.appendChild(bs);
    }
    wrap.appendChild(item);
  }
}

function renderSheetGrid() {
  const box = document.getElementById('box-grid');
  const inner = document.getElementById('sheet-grid-inner');
  if (!state.showSheetGrid || !state.projectArea || !state.projectArea.gridRows.length) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  const pa = state.projectArea;
  const gb = state.layoutBoxes.grid;
  const gSt = getEffectiveBoxStyle(gb, 'grid');
  const fontFam = FONT_PRESETS[gSt.fontPreset] || REPORT_FONT;
  const autoPx = Math.max(8, Math.min(20, Math.round((gb.h / pa.gridRowCount) * 0.34)));
  const fontPx = (gSt.fontSize && gSt.fontSize > 0) ? Number(gSt.fontSize) : autoPx;
  const adjColor = gSt.textColor || '#334155';
  const mainColor = gSt.mainTextColor || '#0f172a';
  const hlColor = gSt.highlightColor || '#dc2626';

  inner.style.gridTemplateColumns = `repeat(${pa.gridCols}, 1fr)`;
  inner.style.gridTemplateRows = `repeat(${pa.gridRowCount}, 1fr)`;
  inner.innerHTML = '';
  const isMainAt = (gx, gy) => pa.cellSet.has(`${gx},${gy}`);

  for (const row of pa.gridRows) {
    for (const cell of row) {
      const div = document.createElement('div');
      div.className = 'sheet-grid-cell' + (cell.isMain ? ' is-main' : '');
      div.style.fontFamily = fontFam;
      div.style.fontSize = fontPx + 'px';
      div.style.fontStyle = gSt.italic ? 'italic' : 'normal';
      div.style.fontWeight = cell.isMain ? '800' : (gSt.bold ? '700' : '600');
      div.style.color = cell.isMain ? mainColor : adjColor;
      div.textContent = cell.roman || '';
      if (cell.isMain) {
        const hlBorder = `2.4px solid ${hlColor}`;
        if (!isMainAt(cell.gx, cell.gy + 1)) div.style.borderTop = hlBorder;
        if (!isMainAt(cell.gx, cell.gy - 1)) div.style.borderBottom = hlBorder;
        if (!isMainAt(cell.gx - 1, cell.gy)) div.style.borderLeft = hlBorder;
        if (!isMainAt(cell.gx + 1, cell.gy)) div.style.borderRight = hlBorder;
      }
      if (cell.roman) {
        div.tabIndex = 0;
        div.setAttribute('role', 'button');
        div.setAttribute('aria-pressed', String(!!cell.isMain));
        const toggleCell = (ev) => {
          if (box.dataset.justDragged) return;
          ev.stopPropagation();
          const cur = new Set(state.selectedSheets);
          if (cur.has(cell.roman)) { if (cur.size > 1) cur.delete(cell.roman); } else cur.add(cell.roman);
          state.sheetsManuallyEdited = true;
          updateSheetsFromList([...cur], true);
          recomputeAndRender();
        };
        div.addEventListener('click', toggleCell);
        div.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleCell(ev); }
        });
      }
      inner.appendChild(div);
    }
  }
}

function renderSheetPills() {
  const wrap = document.getElementById('sheet-pills');
  wrap.innerHTML = '';
  for (const roman of state.selectedSheets) {
    const pill = document.createElement('span');
    pill.className = 'sheet-pill';
    pill.innerHTML = `<span>${escHtml(roman)} (${escHtml(FI.romanSheetToArabic(roman))})</span>`;
    const b = document.createElement('button'); b.type = 'button'; b.textContent = '×';
    b.addEventListener('click', () => {
      state.sheetsManuallyEdited = true;
      updateSheetsFromList(state.selectedSheets.filter((r) => r !== roman), true);
      recomputeAndRender();
    });
    pill.appendChild(b); wrap.appendChild(pill);
  }
}


// ------------------------------------------------------------------------
// Free Layout Box Drag & Resize + Smart Center & Edge Snap Guides
// ------------------------------------------------------------------------
function hideSnapGuides() {
  const gv = document.getElementById('snap-guide-v');
  const gh = document.getElementById('snap-guide-h');
  if (gv) gv.style.display = 'none';
  if (gh) gh.style.display = 'none';
}

function applySmartSnap(box, key) {
  const { w: sw, h: sh } = getSheetDims();
  const mb = state.layoutBoxes.map;
  const SNAP_T = 6;
  const gv = document.getElementById('snap-guide-v');
  const gh = document.getElementById('snap-guide-h');

  // Vertical alignment targets (X coordinates)
  const xTargets = [sw / 2];
  if (key !== 'map' && mb) {
    xTargets.push(mb.x, mb.x + mb.w, mb.x + mb.w / 2);
  }
  let bestVx = null, bestVd = SNAP_T + 1, snapX = box.x;
  for (const tx of xTargets) {
    const dCenter = Math.abs((box.x + box.w / 2) - tx);
    if (dCenter < bestVd) { bestVd = dCenter; bestVx = tx; snapX = tx - box.w / 2; }
    const dLeft = Math.abs(box.x - tx);
    if (dLeft < bestVd) { bestVd = dLeft; bestVx = tx; snapX = tx; }
    const dRight = Math.abs((box.x + box.w) - tx);
    if (dRight < bestVd) { bestVd = dRight; bestVx = tx; snapX = tx - box.w; }
  }
  if (bestVx !== null) {
    box.x = Math.max(0, Math.min(sw - box.w, snapX));
    if (gv) { gv.style.left = Math.round(bestVx) + 'px'; gv.style.display = 'block'; }
  } else if (gv) {
    gv.style.display = 'none';
  }

  // Horizontal alignment targets (Y coordinates)
  const yTargets = [sh / 2];
  if (key !== 'map' && mb) {
    yTargets.push(mb.y, mb.y + mb.h);
  }
  let bestHy = null, bestHd = SNAP_T + 1, snapY = box.y;
  for (const ty of yTargets) {
    const dCenter = Math.abs((box.y + box.h / 2) - ty);
    if (dCenter < bestHd) { bestHd = dCenter; bestHy = ty; snapY = ty - box.h / 2; }
    const dTop = Math.abs(box.y - ty);
    if (dTop < bestHd) { bestHd = dTop; bestHy = ty; snapY = ty; }
    const dBot = Math.abs((box.y + box.h) - ty);
    if (dBot < bestHd) { bestHd = dBot; bestHy = ty; snapY = ty - box.h; }
  }
  if (bestHy !== null) {
    box.y = Math.max(0, Math.min(sh - box.h, snapY));
    if (gh) { gh.style.top = Math.round(bestHy) + 'px'; gh.style.display = 'block'; }
  } else if (gh) {
    gh.style.display = 'none';
  }
}

function initLayoutBoxDragResize() {
  const minS = {
    title: { w: 140, h: 26 },
    map: { w: 280, h: 180 },
    grid: { w: 80, h: 64 },
    legend: { w: 160, h: 60 },
    north: { w: 34, h: 42 }
  };
  const startOp = (ev, key, mode) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    ev.stopPropagation(); ev.preventDefault();
    const activePointerId = ev.pointerId;
    selectLayoutBox(key);
    const boxEl = document.getElementById('box-' + key);
    const b = state.layoutBoxes[key], init = { ...b, cx: ev.clientX, cy: ev.clientY };
    let pushedUndo = false;
    let frameRaf = 0;

    const applyFrame = () => {
      frameRaf = 0;
      if (!boxEl) return;
      boxEl.style.left = Math.round(b.x) + 'px';
      boxEl.style.top = Math.round(b.y) + 'px';
      if (mode !== 'move') {
        boxEl.style.width = Math.round(b.w) + 'px';
        boxEl.style.height = Math.round(b.h) + 'px';
        if (key === 'title') {
          const st = getEffectiveBoxStyle(b, 'title');
          if (!st.fontSize || st.fontSize <= 0) {
            boxEl.style.fontSize = Math.max(14, Math.min(64, Math.round(b.h * 0.72))) + 'px';
          }
        } else if (key === 'grid') {
          // Fast in-place font update — ZERO innerHTML teardown during drag/resize!
          updateSheetGridStylesInPlace();
        } else if (key === 'map') {
          const mSt = getEffectiveBoxStyle(b, 'map');
          const mapBw = mSt.borderStyle === 'none' ? 0 : (Number(mSt.borderWidth) || 0);
          state.layoutMapRect = { w: Math.max(120, Math.round(b.w - mapBw * 2)), h: Math.max(120, Math.round(b.h - mapBw * 2)) };
          scheduleLayoutCanvasRender();
        }
      }
    };

    const onMove = (mev) => {
      if (mev.pointerId !== activePointerId) return;
      const { w: sw, h: sh } = getSheetDims();
      const dx = (mev.clientX - init.cx) / state.layCam.zoom, dy = (mev.clientY - init.cy) / state.layCam.zoom;
      if (!pushedUndo && Math.hypot(dx, dy) > 2) { pushUndoSnapshot(); pushedUndo = true; }
      if (mode === 'move') {
        b.x = Math.max(0, Math.min(sw - b.w, init.x + dx));
        b.y = Math.max(0, Math.min(sh - b.h, init.y + dy));
        applySmartSnap(b, key);
      } else {
        if (mode !== 'resize-s') b.w = Math.max(minS[key].w, Math.min(sw - b.x, init.w + dx));
        if (mode !== 'resize-e') b.h = Math.max(minS[key].h, Math.min(sh - b.y, init.h + dy));
      }
      if (!frameRaf) frameRaf = requestAnimationFrame(applyFrame);
    };
    const onUp = (uev) => {
      if (uev && uev.pointerId !== undefined && uev.pointerId !== activePointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      if (frameRaf) { cancelAnimationFrame(frameRaf); frameRaf = 0; applyFrame(); }
      hideSnapGuides();
      if (key === 'map' && mode !== 'move') renderLayoutCanvas();
      if (pushedUndo) {
        syncSelectedBoxGeomInputs();
        scheduleAutoSave();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };

  ['title', 'grid', 'legend', 'north'].forEach((key) => {
    const el = document.getElementById('box-' + key);
    if (!el) return;
    el.addEventListener('pointerdown', (ev) => {
      if (ev.target.dataset.resize) return;
      if (key === 'grid' && ev.target.classList.contains('sheet-grid-cell')) {
        if (ev.button !== undefined && ev.button !== 0) return;
        const activePointerId = ev.pointerId;
        const sx = ev.clientX, sy = ev.clientY, b = state.layoutBoxes.grid, init = { x: b.x, y: b.y };
        let dragged = false, pushedUndo = false, frameRaf = 0;
        selectLayoutBox('grid');
        const applyGridPos = () => {
          frameRaf = 0;
          el.style.left = Math.round(b.x) + 'px';
          el.style.top = Math.round(b.y) + 'px';
        };
        const onMove = (mev) => {
          if (mev.pointerId !== activePointerId) return;
          const { w: sw, h: sh } = getSheetDims();
          const dx = (mev.clientX - sx) / state.layCam.zoom, dy = (mev.clientY - sy) / state.layCam.zoom;
          if (Math.hypot(dx, dy) > 4) dragged = true;
          if (!dragged) return;
          if (!pushedUndo) { pushUndoSnapshot(); pushedUndo = true; }
          b.x = Math.max(0, Math.min(sw - b.w, init.x + dx));
          b.y = Math.max(0, Math.min(sh - b.h, init.y + dy));
          applySmartSnap(b, 'grid');
          if (!frameRaf) frameRaf = requestAnimationFrame(applyGridPos);
        };
        const onUp = (uev) => {
          if (uev && uev.pointerId !== undefined && uev.pointerId !== activePointerId) return;
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          window.removeEventListener('blur', onUp);
          if (frameRaf) { cancelAnimationFrame(frameRaf); frameRaf = 0; applyGridPos(); }
          hideSnapGuides();
          if (dragged) {
            el.dataset.justDragged = '1';
            setTimeout(() => { delete el.dataset.justDragged; }, 80);
            syncSelectedBoxGeomInputs();
            scheduleAutoSave();
          }
        };
        ev.stopPropagation();
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        window.addEventListener('blur', onUp);
        return;
      }
      startOp(ev, key, 'move');
    });
  });
  document.querySelector('[data-move-map]').addEventListener('pointerdown', (ev) => startOp(ev, 'map', 'move'));
  document.querySelectorAll('[data-resize]').forEach((h) => {
    const edge = h.dataset.resizeEdge;
    const mode = edge === 'e' ? 'resize-e' : (edge === 's' ? 'resize-s' : 'resize');
    h.addEventListener('pointerdown', (ev) => startOp(ev, h.dataset.resize, mode));
  });

  // Clicking blank paper background returns Contextual Inspector to Page Setup!
  document.getElementById('report-sheet').addEventListener('click', (ev) => {
    if (ev.target === document.getElementById('report-sheet')) {
      state.selectedLabelKey = '';
      selectLayoutBox('');
      renderLabelFloatBar();
    }
  });
}
