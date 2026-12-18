/* ============================================================================
 * TGIS Unified Union Layout Module (js/layout-union.js)
 * Combines Print Layout features from Overview + Flight Index Studio:
 *  - Page Border (Solid / Double / Dashed + Color + Width + Inset)
 *  - 5 Additional Modular Elements (SVG Preview + High-Res Canvas Export):
 *      north_arrow | adjoining_grid (3x3 L7018) | scale_bar | image | frame
 *  - Upgraded Legend Box (1–2 columns + Right Note e.g. BS01)
 *  - Layout Templates (Built-in Presets + Save/Load/Export/Import JSON)
 * ============================================================================ */
(function (global) {
  'use strict';

  const TPL_STORAGE_KEY = 'tgis_layout_templates_v1';
  const MAX_IMG_CACHE = 32;
  const imgCache = new Map();
  const l7018CentroidCache = new WeakMap();
  const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/i;

  function isSafeImageDataUrl(url) {
    return typeof url === 'string' && SAFE_DATA_IMAGE_RE.test(url.trim());
  }

  function escXml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function haversineM(lon1, lat1, lon2, lat2) {
    if (global.TGISGeo && typeof global.TGISGeo.haversineMeters === 'function') {
      return global.TGISGeo.haversineMeters(lon1, lat1, lon2, lat2);
    }
    const R = 6371000;
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // --------------------------------------------------------------------------
  // 1. Page Border (SVG + Canvas)
  // --------------------------------------------------------------------------
  function normalizePageBorder(pb) {
    const src = (pb && typeof pb === 'object') ? pb : {};
    return {
      enabled: Boolean(src.enabled),
      style: (src.style === 'double' || src.style === 'dashed') ? src.style : 'solid',
      color: src.color || '#0f172a',
      width: Math.max(0.5, Math.min(8, Number(src.width) || 1.5)),
      inset: Math.max(4, Math.min(60, Number(src.inset) || 14))
    };
  }

  function renderPageBorderSvg(fr, pbRaw) {
    const pb = normalizePageBorder(pbRaw);
    if (!pb.enabled) return '';
    const x = pb.inset;
    const y = pb.inset;
    const w = Math.max(20, fr.pageW - pb.inset * 2);
    const h = Math.max(20, fr.pageH - pb.inset * 2);
    if (pb.style === 'double') {
      const gap = Math.max(3, pb.width * 2);
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${escXml(pb.color)}" stroke-width="${pb.width}"/>` +
        `<rect x="${x + gap}" y="${y + gap}" width="${Math.max(10, w - gap * 2)}" height="${Math.max(10, h - gap * 2)}" fill="none" stroke="${escXml(pb.color)}" stroke-width="${Math.max(0.8, pb.width * 0.65)}"/>`;
    }
    const dash = pb.style === 'dashed' ? ` stroke-dasharray="${pb.width * 5} ${pb.width * 3}"` : '';
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${escXml(pb.color)}" stroke-width="${pb.width}"${dash}/>`;
  }

  function drawPageBorderCanvas(ctx, fr, pbRaw) {
    const pb = normalizePageBorder(pbRaw);
    if (!pb.enabled) return;
    const x = pb.inset;
    const y = pb.inset;
    const w = Math.max(20, fr.pageW - pb.inset * 2);
    const h = Math.max(20, fr.pageH - pb.inset * 2);
    ctx.save();
    ctx.strokeStyle = pb.color;
    ctx.lineWidth = pb.width;
    if (pb.style === 'dashed') {
      ctx.setLineDash([pb.width * 5, pb.width * 3]);
      ctx.strokeRect(x, y, w, h);
    } else if (pb.style === 'double') {
      const gap = Math.max(3, pb.width * 2);
      ctx.strokeRect(x, y, w, h);
      ctx.lineWidth = Math.max(0.8, pb.width * 0.65);
      ctx.strokeRect(x + gap, y + gap, Math.max(10, w - gap * 2), Math.max(10, h - gap * 2));
    } else {
      ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // 2. Adjoining Sheet Grid 3x3 (L7018 สารบัญระวางติดต่อ)
  // --------------------------------------------------------------------------
  function parseSheetTokens(raw) {
    if (Array.isArray(raw)) return raw.map((s) => String(s || '').trim()).filter(Boolean);
    const text = String(raw || '').trim();
    if (!text) return [];
    const romanMap = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
    const out = [];
    for (const m of text.matchAll(/(\d{4})\s*[-_]?\s*(IV|III|II|I|[1-4])/gi)) {
      const r = romanMap[m[2]] || m[2].toUpperCase();
      const tok = `${m[1]} ${r}`;
      if (!out.includes(tok)) out.push(tok);
    }
    if (!out.length) {
      text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean).forEach((s) => out.push(s));
    }
    return out;
  }

  function computeL7018Grid3x3(sheetsInput, l7018Features) {
    const mainList = parseSheetTokens(sheetsInput);
    const mainSet = new Set(mainList.map((s) => s.replace(/\s+/g, ' ').toUpperCase()));

    // Try spatial lookup from index_l7018 features if available (cached per features array)
    if (Array.isArray(l7018Features) && l7018Features.length && mainList.length) {
      let items = l7018CentroidCache.get(l7018Features);
      if (!items) {
        items = [];
        for (let i = 0; i < l7018Features.length; i++) {
          const f = l7018Features[i];
          if (!f || !f.geometry || (f.properties && f.properties.deleted)) continue;
          const p = f.properties || {};
          const codeRaw = String(p.sheet_dash || p.SHEET_DASH || p.sheet || p.SHEET || p.mapsheet || '').trim();
          if (!codeRaw) continue;
          const normCode = parseSheetTokens(codeRaw)[0] || codeRaw;
          // Fast ring bbox
          const ring = f.geometry.type === 'Polygon'
            ? f.geometry.coordinates[0]
            : (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates[0][0] : null);
          if (!ring || !ring.length) continue;
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (let k = 0; k < ring.length; k++) {
            const x = ring[k][0], y = ring[k][1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
          items.push({ code: normCode, key: normCode.toUpperCase(), cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 });
        }
        l7018CentroidCache.set(l7018Features, items);
      }
      const matched = items.filter((it) => mainSet.has(it.key));
      if (matched.length) {
        const avgLon = matched.reduce((s, x) => s + x.cx, 0) / matched.length;
        const avgLat = matched.reduce((s, x) => s + x.cy, 0) / matched.length;
        // Snap center to nearest main sheet
        let center = matched[0];
        let bestD = Infinity;
        for (const m of matched) {
          const d = Math.hypot(m.cx - avgLon, m.cy - avgLat);
          if (d < bestD) { bestD = d; center = m; }
        }
        // Standard L7018 1:50,000 sheet step is 0.25° x 0.25° (15' x 15')
        const step = 0.25;
        const cells = [];
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            const targetLon = center.cx + (c - 1) * step;
            const targetLat = center.cy + (1 - r) * step;
            let best = null;
            let dMin = 0.14;
            for (let i = 0; i < items.length; i++) {
              const d = Math.hypot(items[i].cx - targetLon, items[i].cy - targetLat);
              if (d < dMin) { dMin = d; best = items[i]; }
            }
            cells.push({
              r, c,
              label: best ? best.code : '',
              isMain: Boolean(best && mainSet.has(best.key))
            });
          }
        }
        return cells;
      }
    }

    // Fallback: display entered sheet codes neatly in 3x3 cells centered
    const cells = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        cells.push({ r, c, label: '', isMain: false });
      }
    }
    const order = [4, 5, 3, 1, 7, 2, 0, 8, 6];
    mainList.slice(0, 9).forEach((code, idx) => {
      const slot = cells[order[idx]];
      slot.label = code;
      slot.isMain = true;
    });
    return cells;
  }

  // --------------------------------------------------------------------------
  // 3. Geodesic Scale Bar Calculator
  // --------------------------------------------------------------------------
  function computeScaleBarSpec(fr, reportProj, maxWidthPx) {
    if (!fr || !reportProj) return { label: '10 km', midLabel: '5', widthPx: Math.min(160, maxWidthPx || 160) };
    const cx = fr.frameCx;
    const cy = fr.frameCy;
    const lonA = reportProj.toLon(cx - 50);
    const lonB = reportProj.toLon(cx + 50);
    const lat = reportProj.toLat(cy);
    const dist100px = Math.max(1, haversineM(lonA, lat, lonB, lat));
    const mPerPx = dist100px / 100;

    const targetPx = Math.max(70, Math.min(260, (maxWidthPx || 180) - 28));
    const rawMeters = mPerPx * targetPx;
    const niceSteps = [
      50, 100, 200, 250, 500,
      1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000,
      100000, 200000, 250000, 500000, 1000000
    ];
    let chosen = niceSteps[0];
    for (const s of niceSteps) {
      if (s <= rawMeters * 1.15) chosen = s;
    }
    const barW = Math.max(40, Math.min(targetPx, chosen / mPerPx));
    const isKm = chosen >= 1000;
    const fullVal = isKm ? (chosen / 1000) : chosen;
    const midVal = fullVal / 2;
    const unit = isKm ? 'km' : 'm';
    const fmt = (v) => Number.isInteger(v) ? String(v) : v.toFixed(1);
    return {
      widthPx: barW,
      midLabel: fmt(midVal),
      endLabel: `${fmt(fullVal)} ${unit}`
    };
  }

  // --------------------------------------------------------------------------
  // 4. Unified SVG & Canvas Element Renderers
  // --------------------------------------------------------------------------
  function getLoadedImage(dataUrl, onLoaded) {
    if (!isSafeImageDataUrl(dataUrl)) return null;
    let entry = imgCache.get(dataUrl);
    if (entry) {
      // Promote LRU entry
      imgCache.delete(dataUrl);
      imgCache.set(dataUrl, entry);
      if (!entry.loaded && !entry.failed && typeof onLoaded === 'function' && entry.listeners) {
        entry.listeners.add(onLoaded);
      }
      return entry.loaded ? entry.img : null;
    }
    if (imgCache.size >= MAX_IMG_CACHE) {
      const oldestKey = imgCache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = imgCache.get(oldestKey);
        imgCache.delete(oldestKey);
        if (evicted && evicted.listeners) evicted.listeners.clear();
        if (evicted && evicted.img) {
          try { evicted.img.src = ''; } catch (_) {}
        }
      }
    }
    const img = new Image();
    const listeners = new Set();
    if (typeof onLoaded === 'function') listeners.add(onLoaded);
    entry = { img, loaded: false, failed: false, listeners };
    img.onload = () => {
      entry.loaded = true;
      const cbs = Array.from(entry.listeners);
      entry.listeners.clear();
      for (const cb of cbs) { try { cb(); } catch (_) {} }
    };
    img.onerror = () => {
      entry.failed = true;
      imgCache.delete(dataUrl);
      const cbs = Array.from(entry.listeners);
      entry.listeners.clear();
      for (const cb of cbs) { try { cb(); } catch (_) {} }
    };
    img.src = dataUrl;
    imgCache.set(dataUrl, entry);
    return entry.loaded ? entry.img : null;
  }

  function renderExtraElementSvg(el, ctxInfo) {
    const { fr, reportProj, fscale, mapRotation, l7018Features, vars, fillPlaceholders, fontFamily } = ctxInfo;
    const ex = Number(el.x) || 0;
    const ey = Number(el.y) || 0;
    const ew = Number(el.w) || 140;
    const eh = Number(el.h) || 100;
    const sz = (Number(el.fontSize) || 12) * fscale;
    const fillBg = el.transparentBg ? 'none' : escXml(el.fill || '#ffffff');
    const bCol = escXml(el.borderColor || '#1e293b');
    const bW = Math.max(0.5, Number(el.borderWidth) || 1.3);
    const strokeCol = el.border !== false ? bCol : 'none';
    const elFont = escXml(el.fontFamily || fontFamily || '');
    const fontAttr = elFont ? ` font-family="${elFont}"` : '';
    const fStyleAttr = el.italic ? ' font-style="italic"' : '';

    if (el.type === 'north_arrow') {
      const col = el.color || '#0f172a';
      const rot = Number(mapRotation) || 0;
      const cx = ex + ew / 2;
      const cy = ey + eh / 2;
      const r = Math.max(16, Math.min(ew, eh) * 0.34);
      let out = el.border ? `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${fillBg}" stroke="${bCol}" stroke-width="${bW}"/>` : `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${el.transparentBg ? 'transparent' : (el.fill && el.fill !== '#ffffff' ? fillBg : 'transparent')}"/>`;
      out += `<g transform="translate(${cx.toFixed(1)}, ${(cy + r * 0.18).toFixed(1)}) rotate(${rot})">`;
      out += `<polygon points="0,${(-r).toFixed(1)} ${(r * 0.42).toFixed(1)},${(r * 0.65).toFixed(1)} 0,${(r * 0.25).toFixed(1)}" fill="${escXml(col)}"/>`;
      out += `<polygon points="0,${(-r).toFixed(1)} ${(-r * 0.42).toFixed(1)},${(r * 0.65).toFixed(1)} 0,${(r * 0.25).toFixed(1)}" fill="#ffffff" stroke="${escXml(col)}" stroke-width="1.5"/>`;
      out += `</g>`;
      out += `<text x="${cx.toFixed(1)}" y="${(ey + Math.max(15, eh * 0.2)).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="${escXml(col)}" font-size="${Math.max(12, Math.min(24, r * 0.62)).toFixed(1)}" font-weight="800"${fontAttr}>N</text>`;
      return out;
    }

    if (el.type === 'adjoining_grid') {
      const cells = computeL7018Grid3x3(el.sheets || [], l7018Features);
      const titleStr = (fillPlaceholders ? fillPlaceholders(el.title || 'สารบัญระวางติดต่อ', vars) : (el.title || 'สารบัญระวางติดต่อ'));
      const headerH = Math.max(22, sz * 1.6);
      const pad = 8;
      const gw = Math.max(60, ew - pad * 2);
      const gh = Math.max(54, eh - headerH - pad);
      const cw = gw / 3;
      const ch = gh / 3;
      const tCol = escXml(el.textColor || '#0f172a');
      const tWeight = Number(el.fontWeight) || 700;
      let out = `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${fillBg}" stroke="${strokeCol}" stroke-width="${bW}"/>`;
      out += `<text x="${(ex + ew / 2).toFixed(1)}" y="${(ey + headerH * 0.58).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="${tCol}" font-size="${Math.max(10, sz * 0.95).toFixed(1)}" font-weight="${tWeight}"${fStyleAttr}${fontAttr}>${escXml(titleStr)}</text>`;
      const gx = ex + pad;
      const gy = ey + headerH;
      const cellFont = Math.max(8, Math.min(13, cw * 0.19));
      cells.forEach((cell) => {
        const cx = gx + cell.c * cw;
        const cy = gy + cell.r * ch;
        const bg = cell.isMain ? '#dbeafe' : '#ffffff';
        const fw = cell.isMain ? '700' : '500';
        const fg = cell.isMain ? '#1e3a8a' : '#334155';
        out += `<rect x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" fill="${bg}" stroke="#475569" stroke-width="${cell.isMain ? '1.6' : '0.9'}"/>`;
        if (cell.label) {
          out += `<text x="${(cx + cw / 2).toFixed(1)}" y="${(cy + ch / 2).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="${fg}" font-size="${cellFont.toFixed(1)}" font-weight="${fw}"${fontAttr}>${escXml(cell.label)}</text>`;
        }
      });
      return out;
    }

    if (el.type === 'scale_bar') {
      const spec = computeScaleBarSpec(fr, reportProj, ew);
      const barH = Math.max(7, Math.min(12, eh * 0.22));
      const bx = ex + (ew - spec.widthPx) / 2;
      const by = ey + eh * 0.56;
      const segW = spec.widthPx / 4;
      const col = el.color || '#0f172a';
      const txtCol = escXml(el.textColor || col);
      const tWeight = Number(el.fontWeight) || 700;
      const fSize = Math.max(9, Math.min(16, sz * 0.88));
      let out = `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${fillBg}" stroke="${strokeCol}" stroke-width="${bW}"/>`;
      for (let i = 0; i < 4; i++) {
        out += `<rect x="${(bx + i * segW).toFixed(1)}" y="${by.toFixed(1)}" width="${segW.toFixed(1)}" height="${barH.toFixed(1)}" fill="${i % 2 === 0 ? escXml(col) : '#ffffff'}" stroke="${escXml(col)}" stroke-width="1.1"/>`;
      }
      const ty = by - 6;
      out += `<text x="${bx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" fill="${txtCol}" font-size="${fSize.toFixed(1)}" font-weight="${tWeight}"${fStyleAttr}${fontAttr}>0</text>`;
      out += `<text x="${(bx + spec.widthPx / 2).toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" fill="${txtCol}" font-size="${fSize.toFixed(1)}" font-weight="${tWeight}"${fStyleAttr}${fontAttr}>${escXml(spec.midLabel)}</text>`;
      out += `<text x="${(bx + spec.widthPx).toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" fill="${txtCol}" font-size="${fSize.toFixed(1)}" font-weight="${tWeight}"${fStyleAttr}${fontAttr}>${escXml(spec.endLabel)}</text>`;
      return out;
    }

    if (el.type === 'image') {
      const fit = el.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet';
      let out = `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${fillBg}" stroke="${strokeCol}" stroke-width="${bW}"/>`;
      if (isSafeImageDataUrl(el.dataUrl)) {
        out += `<image href="${escXml(el.dataUrl)}" x="${ex + 2}" y="${ey + 2}" width="${Math.max(4, ew - 4)}" height="${Math.max(4, eh - 4)}" preserveAspectRatio="${fit}"/>`;
      } else {
        out += `<text x="${(ex + ew / 2).toFixed(1)}" y="${(ey + eh / 2).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="#64748b" font-size="12" font-weight="600">Image / Logo</text>`;
      }
      return out;
    }

    if (el.type === 'frame') {
      const style = el.frameStyle || 'solid';
      const sw = Math.max(0.8, Number(el.strokeWidth) || 1.6);
      const sc = el.strokeColor || '#0f172a';
      const fill = el.transparentBg ? 'none' : escXml(el.fill || '#ffffff');
      if (style === 'double') {
        const g = Math.max(3, sw * 2);
        return `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${fill}" stroke="${escXml(sc)}" stroke-width="${sw}"/>` +
          `<rect x="${ex + g}" y="${ey + g}" width="${Math.max(4, ew - g * 2)}" height="${Math.max(4, eh - g * 2)}" fill="none" stroke="${escXml(sc)}" stroke-width="${Math.max(0.7, sw * 0.65)}"/>`;
      }
      const dash = style === 'dashed' ? ` stroke-dasharray="${sw * 4} ${sw * 3}"` : '';
      return `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${fill}" stroke="${escXml(sc)}" stroke-width="${sw}"${dash}/>`;
    }

    return '';
  }

  function drawExtraElementCanvas(ctx, el, ctxInfo) {
    const { fr, reportProj, fscale, mapRotation, l7018Features, vars, fillPlaceholders, fontFamily, drawTextAligned } = ctxInfo;
    const ex = Number(el.x) || 0;
    const ey = Number(el.y) || 0;
    const ew = Number(el.w) || 140;
    const eh = Number(el.h) || 100;
    const sz = (Number(el.fontSize) || 12) * fscale;
    const fillBg = el.fill || '#ffffff';
    const hasBorder = el.border !== false;
    const bCol = el.borderColor || '#1e293b';
    const bW = Math.max(0.5, Number(el.borderWidth) || 1.3);
    const activeFont = el.fontFamily || fontFamily;
    const italicPrefix = el.italic ? 'italic ' : '';

    ctx.save();
    if (el.type === 'north_arrow') {
      const col = el.color || '#0f172a';
      const rot = ((Number(mapRotation) || 0) * Math.PI) / 180;
      const cx = ex + ew / 2;
      const cy = ey + eh / 2;
      const r = Math.max(16, Math.min(ew, eh) * 0.34);
      if (el.border) {
        if (!el.transparentBg) { ctx.fillStyle = fillBg; ctx.fillRect(ex, ey, ew, eh); }
        ctx.strokeStyle = bCol; ctx.lineWidth = bW; ctx.strokeRect(ex, ey, ew, eh);
      }
      ctx.save();
      ctx.translate(cx, cy + r * 0.18);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.moveTo(0, -r); ctx.lineTo(r * 0.42, r * 0.65); ctx.lineTo(0, r * 0.25); ctx.closePath();
      ctx.fillStyle = col; ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, -r); ctx.lineTo(-r * 0.42, r * 0.65); ctx.lineTo(0, r * 0.25); ctx.closePath();
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.restore();
      ctx.fillStyle = col;
      ctx.font = `800 ${Math.max(12, Math.min(24, r * 0.62)).toFixed(1)}px ${activeFont}`;
      ctx.textBaseline = 'middle';
      drawTextAligned(ctx, 'N', cx, ey + Math.max(15, eh * 0.2), 'center');
    } else if (el.type === 'adjoining_grid') {
      const cells = computeL7018Grid3x3(el.sheets || [], l7018Features);
      const titleStr = (fillPlaceholders ? fillPlaceholders(el.title || 'สารบัญระวางติดต่อ', vars) : (el.title || 'สารบัญระวางติดต่อ'));
      const headerH = Math.max(22, sz * 1.6);
      const pad = 8;
      const gw = Math.max(60, ew - pad * 2);
      const gh = Math.max(54, eh - headerH - pad);
      const cw = gw / 3;
      const ch = gh / 3;
      if (!el.transparentBg) { ctx.fillStyle = fillBg; ctx.fillRect(ex, ey, ew, eh); }
      if (hasBorder) { ctx.strokeStyle = bCol; ctx.lineWidth = bW; ctx.strokeRect(ex, ey, ew, eh); }
      ctx.fillStyle = el.textColor || '#0f172a';
      ctx.font = `${italicPrefix}${Number(el.fontWeight) || 700} ${Math.max(10, sz * 0.95).toFixed(1)}px ${activeFont}`;
      ctx.textBaseline = 'middle';
      drawTextAligned(ctx, titleStr, ex + ew / 2, ey + headerH * 0.58, 'center');
      const gx = ex + pad;
      const gy = ey + headerH;
      const cellFont = Math.max(8, Math.min(13, cw * 0.19));
      cells.forEach((cell) => {
        const cx = gx + cell.c * cw;
        const cy = gy + cell.r * ch;
        ctx.fillStyle = cell.isMain ? '#dbeafe' : '#ffffff';
        ctx.fillRect(cx, cy, cw, ch);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = cell.isMain ? 1.6 : 0.9;
        ctx.strokeRect(cx, cy, cw, ch);
        if (cell.label) {
          ctx.fillStyle = cell.isMain ? '#1e3a8a' : '#334155';
          ctx.font = `${cell.isMain ? '700' : '500'} ${cellFont.toFixed(1)}px ${activeFont}`;
          drawTextAligned(ctx, cell.label, cx + cw / 2, cy + ch / 2, 'center');
        }
      });
    } else if (el.type === 'scale_bar') {
      const spec = computeScaleBarSpec(fr, reportProj, ew);
      const barH = Math.max(7, Math.min(12, eh * 0.22));
      const bx = ex + (ew - spec.widthPx) / 2;
      const by = ey + eh * 0.56;
      const segW = spec.widthPx / 4;
      const col = el.color || '#0f172a';
      const txtCol = el.textColor || col;
      const fSize = Math.max(9, Math.min(16, sz * 0.88));
      if (!el.transparentBg) { ctx.fillStyle = fillBg; ctx.fillRect(ex, ey, ew, eh); }
      if (hasBorder) { ctx.strokeStyle = bCol; ctx.lineWidth = bW; ctx.strokeRect(ex, ey, ew, eh); }
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = i % 2 === 0 ? col : '#ffffff';
        ctx.fillRect(bx + i * segW, by, segW, barH);
        ctx.strokeStyle = col; ctx.lineWidth = 1.1;
        ctx.strokeRect(bx + i * segW, by, segW, barH);
      }
      ctx.fillStyle = txtCol;
      ctx.font = `${italicPrefix}${Number(el.fontWeight) || 700} ${fSize.toFixed(1)}px ${activeFont}`;
      ctx.textBaseline = 'alphabetic';
      const ty = by - 6;
      drawTextAligned(ctx, '0', bx, ty, 'center');
      drawTextAligned(ctx, spec.midLabel, bx + spec.widthPx / 2, ty, 'center');
      drawTextAligned(ctx, spec.endLabel, bx + spec.widthPx, ty, 'center');
    } else if (el.type === 'image') {
      if (!el.transparentBg) { ctx.fillStyle = fillBg; ctx.fillRect(ex, ey, ew, eh); }
      if (hasBorder) { ctx.strokeStyle = bCol; ctx.lineWidth = bW; ctx.strokeRect(ex, ey, ew, eh); }
      const img = getLoadedImage(el.dataUrl);
      if (img && img.naturalWidth > 0) {
        const iw = ew - 4, ih = eh - 4;
        const scale = el.fit === 'cover'
          ? Math.max(iw / img.naturalWidth, ih / img.naturalHeight)
          : Math.min(iw / img.naturalWidth, ih / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        const dx = ex + 2 + (iw - dw) / 2;
        const dy = ey + 2 + (ih - dh) / 2;
        ctx.save();
        ctx.beginPath(); ctx.rect(ex + 2, ey + 2, iw, ih); ctx.clip();
        ctx.drawImage(img, dx, dy, dw, dh);
        ctx.restore();
      }
    } else if (el.type === 'frame') {
      const style = el.frameStyle || 'solid';
      const sw = Math.max(0.8, Number(el.strokeWidth) || 1.6);
      const sc = el.strokeColor || '#0f172a';
      if (!el.transparentBg) { ctx.fillStyle = fillBg; ctx.fillRect(ex, ey, ew, eh); }
      ctx.strokeStyle = sc; ctx.lineWidth = sw;
      if (style === 'dashed') {
        ctx.setLineDash([sw * 4, sw * 3]);
        ctx.strokeRect(ex, ey, ew, eh);
      } else if (style === 'double') {
        const g = Math.max(3, sw * 2);
        ctx.strokeRect(ex, ey, ew, eh);
        ctx.lineWidth = Math.max(0.7, sw * 0.65);
        ctx.strokeRect(ex + g, ey + g, Math.max(4, ew - g * 2), Math.max(4, eh - g * 2));
      } else {
        ctx.strokeRect(ex, ey, ew, eh);
      }
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // 5. Layout Templates (Built-in Presets + User Saved JSON)
  // --------------------------------------------------------------------------
  function getBuiltInTemplates() {
    return [
      {
        id: 'preset_a4_port',
        name: 'A4 Portrait — Standard GIS Report',
        builtIn: true,
        data: {
          pageConfig: { preset: 'a4_portrait', w: 830, h: 1170, margin: 48 },
          pageBorder: { enabled: false, style: 'solid', color: '#0f172a', width: 1.5, inset: 14 },
          mapRotation: 0,
          layoutElements: [
            { id: 'el_title', type: 'text', label: 'Report Title Box', x: 110, y: 66, w: 610, h: 74, fontSize: 19, bold: true, align: 'center', fill: '#ffffff', border: true, text: '{project_name}\nรายงานสรุปผลการดำเนินงาน ({date})' },
            { id: 'el_north', type: 'north_arrow', label: 'North Arrow', x: 716, y: 66, w: 54, h: 70, fontSize: 13, fill: '#ffffff', border: false, color: '#0f172a' },
            { id: 'el_scale', type: 'scale_bar', label: 'Scale Bar', x: 64, y: 1054, w: 190, h: 48, fontSize: 11, fill: '#ffffff', border: true, color: '#0f172a' },
            { id: 'el_legend', type: 'legend', label: 'Legend Box', x: 430, y: 922, w: 334, h: 180, fontSize: 13, fill: '#ffffff', border: true, title: 'คำอธิบายสัญลักษณ์', columns: 1, rightNote: '', items: [{ symbol: 'fill', color: '#2457a7', strokeColor: '#1e3a8a', text: 'พื้นที่ดำเนินการ ({total} km²)' }] }
          ]
        }
      },
      {
        id: 'preset_a4_land_fi',
        name: 'A4 Landscape — Flight Index Block Report',
        builtIn: true,
        data: {
          pageConfig: { preset: 'a4_landscape', w: 1170, h: 830, margin: 44 },
          pageBorder: { enabled: true, style: 'solid', color: '#0f172a', width: 1.5, inset: 14 },
          mapRotation: 0,
          layoutElements: [
            { id: 'el_title', type: 'text', label: 'Block Title', x: 180, y: 54, w: 810, h: 58, fontSize: 18, bold: true, align: 'center', fill: '#ffffff', border: true, text: 'สารบัญแนวบินถ่ายภาพทางอากาศ — {project_name}' },
            { id: 'el_north', type: 'north_arrow', label: 'North Arrow', x: 58, y: 616, w: 62, h: 78, fontSize: 13, fill: '#ffffff', border: false, color: '#0f172a' },
            { id: 'el_grid', type: 'adjoining_grid', label: 'Adjoining Sheet Grid 3×3', x: 132, y: 608, w: 190, h: 164, fontSize: 11, fill: '#ffffff', border: true, title: 'สารบัญระวางติดต่อ', sheets: [] },
            { id: 'el_scale', type: 'scale_bar', label: 'Scale Bar', x: 58, y: 722, w: 190, h: 48, fontSize: 11, fill: '#ffffff', border: true, color: '#0f172a' },
            { id: 'el_legend', type: 'legend', label: 'Legend Box', x: 676, y: 608, w: 436, h: 164, fontSize: 12, fill: '#ffffff', border: true, title: 'คำอธิบายสัญลักษณ์', columns: 2, rightNote: 'ทั้งหมดใช้ BS01', items: [] }
          ]
        }
      },
      {
        id: 'preset_a3_land',
        name: 'A3 Landscape — Executive Print Sheet',
        builtIn: true,
        data: {
          pageConfig: { preset: 'a3_landscape', w: 1654, h: 1170, margin: 54 },
          pageBorder: { enabled: true, style: 'double', color: '#1e293b', width: 2.0, inset: 18 },
          mapRotation: 0,
          layoutElements: [
            { id: 'el_title', type: 'text', label: 'Executive Title', x: 260, y: 68, w: 1134, h: 72, fontSize: 22, bold: true, align: 'center', fill: '#ffffff', border: true, text: '{project_name}\nรายงานแสดงขอบเขตและผลการดำเนินงาน ({date})' },
            { id: 'el_north', type: 'north_arrow', label: 'North Arrow', x: 74, y: 920, w: 78, h: 96, fontSize: 15, fill: '#ffffff', border: false, color: '#0f172a' },
            { id: 'el_grid', type: 'adjoining_grid', label: 'Adjoining Sheet Grid 3×3', x: 168, y: 912, w: 230, h: 188, fontSize: 12, fill: '#ffffff', border: true, title: 'สารบัญระวางติดต่อ', sheets: [] },
            { id: 'el_scale', type: 'scale_bar', label: 'Scale Bar', x: 416, y: 1044, w: 240, h: 56, fontSize: 12, fill: '#ffffff', border: true, color: '#0f172a' },
            { id: 'el_legend', type: 'legend', label: 'Legend Box', x: 1020, y: 912, w: 560, h: 188, fontSize: 14, fill: '#ffffff', border: true, title: 'คำอธิบายสัญลักษณ์', columns: 2, rightNote: '', items: [] }
          ]
        }
      }
    ];
  }

  function loadUserTemplates() {
    try {
      const raw = JSON.parse(global.localStorage.getItem(TPL_STORAGE_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (_) { return []; }
  }

  function saveUserTemplates(list) {
    try { global.localStorage.setItem(TPL_STORAGE_KEY, JSON.stringify(list || [])); } catch (_) {}
  }

  global.TGISLayoutUnion = {
    normalizePageBorder,
    renderPageBorderSvg,
    drawPageBorderCanvas,
    parseSheetTokens,
    computeL7018Grid3x3,
    computeScaleBarSpec,
    getLoadedImage,
    renderExtraElementSvg,
    drawExtraElementCanvas,
    getBuiltInTemplates,
    loadUserTemplates,
    saveUserTemplates
  };
})(typeof window !== 'undefined' ? window : globalThis);
