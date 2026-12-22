/* ============================================================================
 * TGIS Mission Control — Offline Canvas 2D Form Compositor & Pure-JS A4 PDF Writer
 * (js/mission/form-compositor.js)
 *
 * Guarantees pixel-identical official forms across Windows Electron, Chrome,
 * and iPadOS Safari — 100% offline, zero CDN, zero html2canvas:
 *  - Fixed A4 200 DPI bitmap (1654 x 2339 px, DPR = 1, 3.87 MP — safe on iPad)
 *  - Uses TGIS's bundled Sarabun WOFF2 font (./vendor/fonts/fonts.css)
 *  - Crisp vector checkmarks (never emoji/symbol fallback)
 *  - Direct-on-paper editing overlay with clean TGIS guides & ΔY/Font calibration
 *  - Pure-JS PDF 1.4 binary writer wrapping exact Canvas JPEG page streams
 * ============================================================================ */
(function (global) {
  'use strict';

  const A4_W = 1654;
  const A4_H = 2339;
  const REF_W = 2484;
  const REF_H = 3511;
  const SX = A4_W / REF_W;
  const SY = A4_H / REF_H;
  const A4_PT_W = 595.28;
  const A4_PT_H = 841.89;

  // Sarabun (Google Fonts) has slightly larger cap-height than Windows TH Sarabun New (~1.34x).
  // Calibrating by 0.74 matches original TH Sarabun New optical size on official CAAT scans.
  const SARABUN_OPTICAL_RATIO = 0.74;
  const LS_CAL_KEY = 'tgis_mc_form_cal_v1';

  const imageCache = new Map();
  let fontsReadyPromise = null;
  let inkProbeCanvas = null;
  let inkProbeCtx = null;
  const inkBoundsCache = new Map();

  // Active preview session state
  let activeSpec = null;
  let activeValues = {};
  let activeGuidesOn = true;
  let activeFullscreen = false;
  let activeCal = { dy: 0, fontScale: 1.0 };
  let modalWired = false;
  let renderSeq = 0;

  const $ = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

  // --------------------------------------------------------------------------
  // 1. Calibration Persistence (per template id)
  // --------------------------------------------------------------------------
  function loadCalibration(templateId) {
    try {
      const all = JSON.parse(localStorage.getItem(LS_CAL_KEY) || '{}');
      const rec = all && all[templateId];
      if (rec && typeof rec === 'object') {
        return {
          dy: Math.max(-30, Math.min(30, Number(rec.dy) || 0)),
          fontScale: Math.max(0.8, Math.min(1.2, Number(rec.fontScale) || 1.0))
        };
      }
    } catch (_) {}
    return { dy: 0, fontScale: 1.0 };
  }

  function saveCalibration(templateId, cal) {
    try {
      const all = JSON.parse(localStorage.getItem(LS_CAL_KEY) || '{}');
      all[templateId] = { dy: cal.dy, fontScale: cal.fontScale };
      localStorage.setItem(LS_CAL_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // 2. Offline Font & Local Background Image Loaders
  // --------------------------------------------------------------------------
  async function ensureSarabunReady() {
    if (typeof document === 'undefined' || !document.fonts) return true;
    if (!fontsReadyPromise) {
      fontsReadyPromise = (async () => {
        try {
          await Promise.all([
            document.fonts.load('400 28px "Sarabun"', 'กขคงจฉชซ 0123456789 ABC'),
            document.fonts.load('600 28px "Sarabun"', 'กขคงจฉชซ 0123456789 ABC'),
            document.fonts.load('700 28px "Sarabun"', 'กขคงจฉชซ 0123456789 ABC')
          ]);
        } catch (_) {}
        try {
          await document.fonts.ready;
        } catch (_) {}
        return true;
      })();
    }
    return fontsReadyPromise;
  }

  function loadBackgroundImage(src) {
    if (!src) return Promise.resolve(null);
    if (imageCache.has(src)) return imageCache.get(src);
    const p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => {
        imageCache.delete(src);
        reject(new Error(`Failed to load form template image: ${src}`));
      };
      img.src = src;
    });
    imageCache.set(src, p);
    return p;
  }

  // --------------------------------------------------------------------------
  // 3. Canvas 2D Drawing Primitives (Text Auto-Fit, Thai Line Wrap, Vector Check)
  // --------------------------------------------------------------------------
  function drawVectorCheckmark(ctx, x, y, size) {
    ctx.save();
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = Math.max(2.6, size * 0.14);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x + size * 0.16, y + size * 0.54);
    ctx.lineTo(x + size * 0.42, y + size * 0.80);
    ctx.lineTo(x + size * 0.88, y + size * 0.18);
    ctx.stroke();
    ctx.restore();
  }

  function wrapLinesToWidth(ctx, text, maxWidthPx) {
    const paragraphs = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    const limit = Math.max(40, maxWidthPx);

    for (let pi = 0; pi < paragraphs.length; pi++) {
      const para = paragraphs[pi];
      if (!para) {
        out.push('');
        continue;
      }
      if (ctx.measureText(para).width <= limit) {
        out.push(para);
        continue;
      }
      // Split by spaces while preserving indentation; if a single Thai token is wider than limit, wrap char-by-char
      const tokens = para.split(/(\s+)/);
      let line = '';
      for (let ti = 0; ti < tokens.length; ti++) {
        const tok = tokens[ti];
        if (!tok) continue;
        const test = line + tok;
        if (ctx.measureText(test).width <= limit) {
          line = test;
        } else if (line && ctx.measureText(tok.trimStart()).width <= limit) {
          out.push(line.trimEnd());
          line = tok.trimStart();
        } else {
          // Break long Thai/unspaced token cleanly
          for (let ci = 0; ci < tok.length; ci++) {
            const ch = tok[ci];
            const next = line + ch;
            if (line && ctx.measureText(next).width > limit) {
              out.push(line);
              line = ch === ' ' ? '' : ch;
            } else {
              line = next;
            }
          }
        }
      }
      if (line) out.push(line);
    }
    return out;
  }

  /**
   * Measures exact rendered ink bounds for a string using textAlign='left' on a tiny
   * offscreen canvas. Completely bypasses WebKit/iPadOS Safari's complex-script (Thai)
   * Canvas 2D textAlign='center'/'right' and measureText discrepancies.
   * Falls back seamlessly to ctx.measureText() in headless/mock test environments.
   */
  function measureVisualTextBounds(ctx, text, fontStr, pxSize, maxW) {
    const str = String(text ?? '');
    ctx.font = fontStr;
    ctx.textAlign = 'left';
    const advanceW = Math.max(0, Number(ctx.measureText(str).width) || 0);
    if (!str) {
      return { inkWidth: 0, leftBearing: 0, rightExtent: 0, centerOffset: 0, advanceW: 0 };
    }

    const cacheKey = `${fontStr}\u0000${str}`;
    const cached = inkBoundsCache.get(cacheKey);
    if (cached) return cached;

    let result = null;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        if (!inkProbeCanvas) {
          inkProbeCanvas = document.createElement('canvas');
          inkProbeCtx = inkProbeCanvas.getContext('2d', { willReadFrequently: true });
        }
        if (inkProbeCtx && typeof inkProbeCtx.getImageData === 'function') {
          const px = Math.max(8, Number(pxSize) || 24);
          const pad = Math.max(24, Math.ceil(px * 1.4));
          const estW = Math.max(advanceW * 1.35, str.length * px * 0.95, Number(maxW) || 0, px * 4);
          const cw = Math.min(2048, Math.max(128, Math.ceil(estW + pad * 2)));
          const ch = Math.min(256, Math.max(64, Math.ceil(px * 2.8)));
          const baseY = Math.ceil(px * 1.65);

          if (inkProbeCanvas.width !== cw || inkProbeCanvas.height !== ch) {
            inkProbeCanvas.width = cw;
            inkProbeCanvas.height = ch;
          } else {
            inkProbeCtx.clearRect(0, 0, cw, ch);
          }

          inkProbeCtx.save();
          inkProbeCtx.setTransform(1, 0, 0, 1, 0, 0);
          inkProbeCtx.font = fontStr;
          inkProbeCtx.textAlign = 'left';
          inkProbeCtx.textBaseline = 'alphabetic';
          inkProbeCtx.fillStyle = '#000000';
          inkProbeCtx.fillText(str, pad, baseY);
          inkProbeCtx.restore();

          const data = inkProbeCtx.getImageData(0, 0, cw, ch).data;
          let minX = cw;
          let maxX = -1;

          outerLeft:
          for (let x = 0; x < cw; x++) {
            let idx = x * 4 + 3;
            for (let y = 0; y < ch; y++) {
              if (data[idx] > 12) {
                minX = x;
                break outerLeft;
              }
              idx += cw * 4;
            }
          }

          if (minX < cw) {
            outerRight:
            for (let x = cw - 1; x >= minX; x--) {
              let idx = x * 4 + 3;
              for (let y = 0; y < ch; y++) {
                if (data[idx] > 12) {
                  maxX = x;
                  break outerRight;
                }
                idx += cw * 4;
              }
            }
          }

          if (maxX >= minX) {
            const leftBearing = minX - pad;
            const rightExtent = (maxX + 1) - pad;
            const inkWidth = Math.max(1, rightExtent - leftBearing);
            result = {
              inkWidth,
              leftBearing,
              rightExtent,
              centerOffset: (leftBearing + rightExtent) * 0.5,
              advanceW: Math.max(advanceW, rightExtent)
            };
          }
        }
      } catch (_) {
        result = null;
      }
    }

    if (!result) {
      result = {
        inkWidth: advanceW,
        leftBearing: 0,
        rightExtent: advanceW,
        centerOffset: advanceW * 0.5,
        advanceW
      };
    }

    if (inkBoundsCache.size >= 300) inkBoundsCache.clear();
    inkBoundsCache.set(cacheKey, result);
    return result;
  }

  function drawAlignedText(ctx, text, boxLeft, boxW, drawY, align, fontStr, pxSize) {
    const str = String(text ?? '');
    if (!str) return;
    const a = align || 'left';
    ctx.font = fontStr;
    ctx.textAlign = 'left';
    let drawX = boxLeft;
    if (a === 'center') {
      const bounds = measureVisualTextBounds(ctx, str, fontStr, pxSize, boxW);
      drawX = (boxLeft + boxW * 0.5) - bounds.centerOffset;
    } else if (a === 'right') {
      const bounds = measureVisualTextBounds(ctx, str, fontStr, pxSize, boxW);
      drawX = (boxLeft + boxW) - bounds.rightExtent;
    }
    ctx.fillText(str, drawX, drawY);
  }

  function drawSingleLineField(ctx, field, rawText, cal) {
    const text = String(rawText ?? '').trim();
    if (!text) return;
    const refFont = field.fontSize || 55;
    const weight = field.bold ? '700' : (field.weight || '400');
    const opticalRatio = field.rawFontPx ? 1.0 : SARABUN_OPTICAL_RATIO;
    let px = refFont * opticalRatio * (cal.fontScale || 1.0) * SX;
    const boxLeft = field.x * SX;
    const boxW = (field.w || 300) * SX;
    const maxW = Math.max(20, boxW);
    let fontStr = `${weight} ${px.toFixed(2)}px "Sarabun", sans-serif`;

    ctx.save();
    ctx.fillStyle = field.color || '#111827';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.font = fontStr;

    // Measure actual rendered ink width (accurate for Thai complex shaping on iPadOS Safari)
    let bounds = measureVisualTextBounds(ctx, text, fontStr, px, maxW);
    const measured = Math.max(bounds.inkWidth, bounds.advanceW);
    if (measured > maxW && measured > 0) {
      const shrink = Math.max(0.62, (maxW - 2) / measured);
      px = px * shrink;
      fontStr = `${weight} ${px.toFixed(2)}px "Sarabun", sans-serif`;
      ctx.font = fontStr;
      bounds = measureVisualTextBounds(ctx, text, fontStr, px, maxW);
    }

    const align = field.align || 'left';
    let drawX = boxLeft;
    if (align === 'center') {
      drawX = (boxLeft + boxW * 0.5) - bounds.centerOffset;
    } else if (align === 'right') {
      drawX = (boxLeft + boxW) - bounds.rightExtent;
    }

    const boxH = field.h || refFont;
    const baselineFrac = field.baselineFrac !== undefined ? field.baselineFrac : 0.78;
    const drawY = (field.y + (cal.dy || 0) + boxH * baselineFrac) * SY;

    ctx.fillText(text, drawX, drawY);
    ctx.restore();
  }

  function drawMultilineField(ctx, field, rawText, cal) {
    const text = String(rawText ?? '');
    if (!text.trim()) return;
    const refFont = field.fontSize || 48;
    const weight = field.bold ? '700' : (field.weight || '400');
    const opticalRatio = field.rawFontPx ? 1.0 : SARABUN_OPTICAL_RATIO;
    const px = refFont * opticalRatio * (cal.fontScale || 1.0) * SX;
    const lineHeightPx = px * (field.lineHeight || 1.48);
    const boxLeft = field.x * SX;
    const boxW = (field.w || 1600) * SX;
    const maxW = Math.max(40, boxW);
    const maxLines = field.maxLines || 20;
    const fontStr = `${weight} ${px.toFixed(2)}px "Sarabun", sans-serif`;
    const align = field.align || 'left';

    ctx.save();
    ctx.fillStyle = field.color || '#111827';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.font = fontStr;

    const lines = wrapLinesToWidth(ctx, text, maxW).slice(0, maxLines);
    let curY = (field.y + (cal.dy || 0)) * SY + px * 0.92;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        if (align === 'left') ctx.fillText(lines[i], boxLeft, curY);
        else drawAlignedText(ctx, lines[i], boxLeft, boxW, curY, align, fontStr, px);
      }
      curY += lineHeightPx;
    }
    ctx.restore();
  }

  /**
   * Core deterministic A4 200 DPI renderer (forced DPR = 1).
   * Identical pixel output on Windows Electron, Chrome, and iPadOS Safari.
   */
  async function renderFormToCanvas(canvas, docSpec, values, cal) {
    if (!canvas || !docSpec) return;
    const seq = ++renderSeq;
    await ensureSarabunReady();
    let bgImg = null;
    if (docSpec.bgImage) {
      bgImg = await loadBackgroundImage(docSpec.bgImage);
    }
    if (seq !== renderSeq) return; // newer render supersedes

    if (canvas.width !== A4_W || canvas.height !== A4_H) {
      canvas.width = A4_W;
      canvas.height = A4_H;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const vals = values || docSpec.values || {};
    const c = cal || { dy: 0, fontScale: 1.0 };

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, A4_W, A4_H);

    // 1. Background scan OR vector document layout
    if (bgImg) {
      // Stretch onto exact A4 reference grid (matches vtr1.html & notam_form.html 2484x3511 wrapper 1:1)
      ctx.drawImage(bgImg, 0, 0, A4_W, A4_H);
    } else if (typeof docSpec.drawVectorLayout === 'function') {
      docSpec.drawVectorLayout(ctx, {
        A4_W, A4_H, REF_W, REF_H, SX, SY,
        values: vals,
        cal: c,
        wrapLinesToWidth,
        measureVisualTextBounds,
        drawAlignedText
      });
    }

    // 2. Render all fields & checkboxes in order
    const fields = Array.isArray(docSpec.fields) ? docSpec.fields : [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f || f.hiddenOnCanvas) continue;
      if (f.type === 'checkbox') {
        if (vals[f.id]) {
          const size = (f.size || 45) * SX;
          drawVectorCheckmark(ctx, f.x * SX, (f.y + (c.dy || 0)) * SY, size);
        }
      } else if (f.multiline) {
        drawMultilineField(ctx, f, vals[f.id], c);
      } else {
        drawSingleLineField(ctx, f, vals[f.id], c);
      }
    }

    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // 4. Zero-Dependency Pure-JS A4 PDF 1.4 Writer (JPEG XObject Stream)
  // --------------------------------------------------------------------------
  function parseJpegDimensions(bytes) {
    if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return { width: A4_W, height: A4_H };
    }
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (len < 2) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        if (width > 0 && height > 0) return { width, height };
      }
      i += 2 + len;
    }
    return { width: A4_W, height: A4_H };
  }

  function buildA4PdfBytesFromJpegPages(jpegPages) {
    if (!Array.isArray(jpegPages) || !jpegPages.length) {
      throw new Error('At least 1 JPEG page is required to build PDF.');
    }
    const enc = new TextEncoder();
    const chunks = [];
    let offset = 0;

    const pushBytes = (u8) => {
      chunks.push(u8);
      offset += u8.length;
    };
    const pushStr = (s) => pushBytes(enc.encode(s));

    // PDF 1.4 binary header
    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const pageCount = jpegPages.length;
    // Object numbering:
    // 1: Catalog, 2: Pages
    // For page p (0-based): pageObj = 3 + p*3, imgObj = 4 + p*3, contentObj = 5 + p*3
    const totalObjs = 2 + pageCount * 3;
    const xrefOffsets = new Array(totalObjs + 1).fill(0);

    const beginObj = (num) => {
      xrefOffsets[num] = offset;
      pushStr(`${num} 0 obj\n`);
    };

    // Obj 1: Catalog
    beginObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    // Obj 2: Pages
    const kids = [];
    for (let p = 0; p < pageCount; p++) kids.push(`${3 + p * 3} 0 R`);
    beginObj(2);
    pushStr(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>\nendobj\n`);

    // Each A4 Page
    for (let p = 0; p < pageCount; p++) {
      const jpg = jpegPages[p] instanceof Uint8Array ? jpegPages[p] : new Uint8Array(jpegPages[p]);
      const dim = parseJpegDimensions(jpg);
      const pageObj = 3 + p * 3;
      const imgObj = 4 + p * 3;
      const contentObj = 5 + p * 3;
      const streamStr = `q\n${A4_PT_W.toFixed(2)} 0 0 ${A4_PT_H.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
      const streamBytes = enc.encode(streamStr);

      beginObj(pageObj);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_PT_W.toFixed(2)} ${A4_PT_H.toFixed(2)}] ` +
        `/Resources << /XObject << /Im0 ${imgObj} 0 R >> /ProcSet [/PDF /ImageC] >> ` +
        `/Contents ${contentObj} 0 R >>\nendobj\n`
      );

      beginObj(imgObj);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${dim.width} /Height ${dim.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`
      );
      pushBytes(jpg);
      pushStr('\nendstream\nendobj\n');

      beginObj(contentObj);
      pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
      pushBytes(streamBytes);
      pushStr('endstream\nendobj\n');
    }

    // XRef table
    const xrefStart = offset;
    pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
    for (let n = 1; n <= totalObjs; n++) {
      pushStr(`${String(xrefOffsets[n]).padStart(10, '0')} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

    const merged = new Uint8Array(offset);
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    return merged;
  }

  function dataUrlToUint8Array(dataUrl) {
    const commaIdx = dataUrl.indexOf(',');
    const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function canvasToJpegBytes(canvas, quality) {
    const q = quality !== undefined ? quality : 0.94;
    if (typeof canvas.toBlob === 'function') {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));
      if (blob) {
        const ab = await blob.arrayBuffer();
        return new Uint8Array(ab);
      }
    }
    return dataUrlToUint8Array(canvas.toDataURL('image/jpeg', q));
  }

  async function exportCanvasAsPdfBytes(canvas, quality) {
    const jpgBytes = await canvasToJpegBytes(canvas, quality !== undefined ? quality : 0.94);
    return buildA4PdfBytesFromJpegPages([jpgBytes]);
  }

  async function saveExportBytes(filename, bytes, mimeType) {
    const blob = new Blob([bytes], { type: mimeType });
    if (global.TGISPlatform && typeof global.TGISPlatform.saveFile === 'function') {
      try {
        const res = await global.TGISPlatform.saveFile(filename, blob, mimeType);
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
  // 5. Direct-on-Paper Interactive Preview Modal (TGIS Clean Light UI)
  // --------------------------------------------------------------------------
  function setPreviewStatus(msg, isErr) {
    const el = $('fp-status');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = isErr ? 'var(--ui-danger)' : 'var(--ui-fg-muted)';
  }

  function updateCalibrateReadout() {
    const dyInp = $('inp-fp-cal-dy');
    const dyLbl = $('lbl-fp-cal-dy');
    const fsInp = $('inp-fp-cal-fs');
    const fsLbl = $('lbl-fp-cal-fs');
    if (dyInp) dyInp.value = String(activeCal.dy);
    if (dyLbl) dyLbl.textContent = `${activeCal.dy >= 0 ? '+' : ''}${activeCal.dy} px`;
    const pct = Math.round((activeCal.fontScale || 1) * 100);
    if (fsInp) fsInp.value = String(pct);
    if (fsLbl) fsLbl.textContent = `${pct}%`;
  }

  function syncFullscreenClass() {
    const shell = $('fp-shell');
    const btn = $('btn-fp-fullscreen');
    const lbl = $('lbl-fp-fullscreen');
    if (shell) shell.classList.toggle('is-fullscreen', activeFullscreen);
    if (btn) {
      btn.classList.toggle('soft-active', activeFullscreen);
      btn.setAttribute('aria-pressed', activeFullscreen ? 'true' : 'false');
      btn.title = activeFullscreen ? 'Exit Full Screen' : 'Expand Preview to Full Screen';
    }
    if (lbl) lbl.textContent = activeFullscreen ? 'Exit' : 'Expand';
  }

  function syncGuidesClass() {
    const overlay = $('fp-overlay');
    const btn = $('btn-fp-guides');
    if (overlay) overlay.classList.toggle('is-guides-off', !activeGuidesOn);
    if (btn) {
      btn.classList.toggle('soft-active', activeGuidesOn);
      btn.setAttribute('aria-pressed', activeGuidesOn ? 'true' : 'false');
    }
  }

  let previewRedrawRaf = 0;
  let previewRenderInFlight = false;
  let previewRenderDirty = false;

  async function redrawActivePreview() {
    if (previewRedrawRaf) {
      cancelAnimationFrame(previewRedrawRaf);
      previewRedrawRaf = 0;
    }
    const cvs = $('fp-canvas');
    if (!cvs || !activeSpec) return;
    if (previewRenderInFlight) {
      previewRenderDirty = true;
      return;
    }
    previewRenderInFlight = true;
    try {
      do {
        previewRenderDirty = false;
        await renderFormToCanvas(cvs, activeSpec, activeValues, activeCal);
      } while (previewRenderDirty && activeSpec);
    } catch (err) {
      setPreviewStatus(`Render error: ${err.message}`, true);
    } finally {
      previewRenderInFlight = false;
    }
  }

  function scheduleRedrawActivePreview() {
    if (previewRedrawRaf) return;
    previewRedrawRaf = requestAnimationFrame(() => {
      previewRedrawRaf = 0;
      redrawActivePreview();
    });
  }

  function buildDirectEditOverlay(docSpec) {
    const overlay = $('fp-overlay');
    if (!overlay) return;
    overlay.innerHTML = '';

    const fields = Array.isArray(docSpec.fields) ? docSpec.fields : [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f) continue;

      if (f.type === 'checkbox') {
        const size = f.size || 45;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mc-fp-hotspot is-check' + (activeValues[f.id] ? ' is-checked' : '');
        btn.style.left = `${(f.x / REF_W) * 100}%`;
        btn.style.top = `${(f.y / REF_H) * 100}%`;
        btn.style.width = `${(size / REF_W) * 100}%`;
        btn.style.height = `${(size / REF_H) * 100}%`;
        btn.title = f.label || 'Toggle checkmark';
        btn.setAttribute('aria-label', f.label || 'Toggle checkmark');
        btn.setAttribute('aria-pressed', activeValues[f.id] ? 'true' : 'false');
        btn.addEventListener('click', () => {
          activeValues[f.id] = !activeValues[f.id];
          btn.classList.toggle('is-checked', Boolean(activeValues[f.id]));
          btn.setAttribute('aria-pressed', activeValues[f.id] ? 'true' : 'false');
          redrawActivePreview();
        });
        overlay.appendChild(btn);
        continue;
      }

      const hRef = f.h || (f.multiline ? (f.fontSize || 48) * (f.maxLines || 3) * 1.15 : Math.max(58, (f.fontSize || 55) * 1.15));
      const el = f.multiline ? document.createElement('textarea') : document.createElement('input');
      if (!f.multiline) el.type = 'text';
      el.className = 'mc-fp-hotspot is-text' + (f.multiline ? ' is-multiline' : '');
      el.style.left = `${(f.x / REF_W) * 100}%`;
      el.style.top = `${(f.y / REF_H) * 100}%`;
      el.style.width = `${((f.w || 300) / REF_W) * 100}%`;
      el.style.height = `${(hRef / REF_H) * 100}%`;
      if (f.align) el.style.textAlign = f.align;
      el.value = String(activeValues[f.id] ?? '');
      el.title = f.label || 'Click to edit';
      el.setAttribute('aria-label', f.label || f.id);
      el.spellcheck = false;

      el.addEventListener('input', () => {
        activeValues[f.id] = el.value;
        scheduleRedrawActivePreview();
      });
      el.addEventListener('focus', () => {
        el.classList.add('is-editing');
      });
      el.addEventListener('blur', () => {
        el.classList.remove('is-editing');
      });

      overlay.appendChild(el);
    }
    syncGuidesClass();
  }

  function wirePreviewModalOnce() {
    if (modalWired) return;
    modalWired = true;

    const modal = $('form-preview-modal');
    const calPop = $('fp-calibrate-popover');

    const closeModal = () => {
      modal?.classList.add('hidden');
      calPop?.classList.add('hidden');
      if (activeFullscreen) {
        activeFullscreen = false;
        syncFullscreenClass();
      }
    };

    $('btn-fp-close')?.addEventListener('click', closeModal);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    $('btn-fp-fullscreen')?.addEventListener('click', () => {
      activeFullscreen = !activeFullscreen;
      syncFullscreenClass();
    });

    $('btn-fp-guides')?.addEventListener('click', () => {
      activeGuidesOn = !activeGuidesOn;
      syncGuidesClass();
    });

    $('btn-fp-calibrate')?.addEventListener('click', (e) => {
      e.stopPropagation();
      calPop?.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (calPop && !calPop.classList.contains('hidden')) {
        if (!e.target.closest('#fp-calibrate-wrap')) calPop.classList.add('hidden');
      }
    });

    $('inp-fp-cal-dy')?.addEventListener('input', (e) => {
      activeCal.dy = Number(e.target.value) || 0;
      updateCalibrateReadout();
      if (activeSpec) saveCalibration(activeSpec.id, activeCal);
      scheduleRedrawActivePreview();
    });

    $('inp-fp-cal-fs')?.addEventListener('input', (e) => {
      activeCal.fontScale = (Number(e.target.value) || 100) / 100;
      updateCalibrateReadout();
      if (activeSpec) saveCalibration(activeSpec.id, activeCal);
      scheduleRedrawActivePreview();
    });

    $('btn-fp-cal-reset')?.addEventListener('click', () => {
      activeCal = { dy: 0, fontScale: 1.0 };
      updateCalibrateReadout();
      if (activeSpec) saveCalibration(activeSpec.id, activeCal);
      redrawActivePreview();
    });

    $('btn-fp-save-pdf')?.addEventListener('click', async () => {
      const cvs = $('fp-canvas');
      if (!cvs || !activeSpec) return;
      setPreviewStatus('Generating A4 PDF…');
      try {
        await renderFormToCanvas(cvs, activeSpec, activeValues, activeCal);
        const pdfBytes = await exportCanvasAsPdfBytes(cvs, 0.94);
        const base = String(activeSpec.filenameBase || activeSpec.id || 'TGIS_Form').replace(/\.pdf$/i, '');
        const res = await saveExportBytes(`${base}.pdf`, pdfBytes, 'application/pdf');
        if (res && res.cancelled) setPreviewStatus('PDF save cancelled.');
        else setPreviewStatus(`Saved ${base}.pdf`);
      } catch (err) {
        setPreviewStatus(`PDF export failed: ${err.message}`, true);
      }
    });

    $('btn-fp-save-jpg')?.addEventListener('click', async () => {
      const cvs = $('fp-canvas');
      if (!cvs || !activeSpec) return;
      setPreviewStatus('Generating A4 JPG…');
      try {
        await renderFormToCanvas(cvs, activeSpec, activeValues, activeCal);
        const jpgBytes = await canvasToJpegBytes(cvs, 0.94);
        const base = String(activeSpec.filenameBase || activeSpec.id || 'TGIS_Form').replace(/\.jpe?g$/i, '');
        const res = await saveExportBytes(`${base}.jpg`, jpgBytes, 'image/jpeg');
        if (res && res.cancelled) setPreviewStatus('JPG save cancelled.');
        else setPreviewStatus(`Saved ${base}.jpg`);
      } catch (err) {
        setPreviewStatus(`JPG export failed: ${err.message}`, true);
      }
    });

    $('btn-fp-print')?.addEventListener('click', async () => {
      const cvs = $('fp-canvas');
      const printImg = $('mc-form-print-img');
      if (!cvs || !activeSpec) return;
      setPreviewStatus('Preparing A4 print sheet…');
      try {
        await renderFormToCanvas(cvs, activeSpec, activeValues, activeCal);
        const dataUrl = cvs.toDataURL('image/jpeg', 0.96);
        if (printImg) {
          await new Promise((resolve) => {
            printImg.onload = resolve;
            printImg.onerror = resolve;
            printImg.src = dataUrl;
          });
        }
        document.body.classList.add('is-printing-form');
        const cleanup = () => document.body.classList.remove('is-printing-form');
        window.addEventListener('afterprint', cleanup, { once: true });
        setTimeout(() => {
          window.print();
          setTimeout(cleanup, 1200);
        }, 60);
        setPreviewStatus('Sent exact A4 sheet to printer.');
      } catch (err) {
        setPreviewStatus(`Print failed: ${err.message}`, true);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
        closeModal();
      }
    });
  }

  async function openPreviewModal(docSpec) {
    if (!docSpec) return;
    wirePreviewModalOnce();

    activeSpec = docSpec;
    activeValues = { ...(docSpec.values || {}) };
    activeCal = loadCalibration(docSpec.id || 'default');
    activeGuidesOn = true;
    activeFullscreen = false;
    syncFullscreenClass();

    if ($('fp-title')) $('fp-title').textContent = docSpec.title || 'Form Preview';
    setPreviewStatus('');
    $('fp-calibrate-popover')?.classList.add('hidden');
    updateCalibrateReadout();
    buildDirectEditOverlay(docSpec);

    const modal = $('form-preview-modal');
    if (modal) modal.classList.remove('hidden');

    await redrawActivePreview();
  }

  global.TGISMissionFormCompositor = {
    A4_W,
    A4_H,
    REF_W,
    REF_H,
    SX,
    SY,
    ensureSarabunReady,
    loadBackgroundImage,
    measureVisualTextBounds,
    drawAlignedText,
    wrapLinesToWidth,
    renderFormToCanvas,
    parseJpegDimensions,
    buildA4PdfBytesFromJpegPages,
    canvasToJpegBytes,
    exportCanvasAsPdfBytes,
    openPreviewModal
  };
})(typeof window !== 'undefined' ? window : globalThis);
