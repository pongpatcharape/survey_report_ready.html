/* ============================================================================
 * TGIS Attribute Management Tools Engine & Right Drawer UI (js/attr-tools.js)
 * 100% Client-Side Offline Pure-JS (PC Electron .exe + iPad/Android PWA + Node):
 *  - CP874 (Windows-874 / TIS-620) Byte-Length & Character Validator + Sanitizer
 *  - SQLite / OGC GeoPackage (.gpkg) Column & Type Compatibility Guard
 *  - 1. Text Cleanup (Trim, Collapse, Newlines, Affixes, Find/Replace, Case, NULL vs "")
 *  - 2. Split Column (Delimiter / RFC-4180 CSV / 1-based Position & Breakpoints)
 *  - 3. Merge Columns (Orderable Multi-Column + Smart Skip Null/Empty)
 *  - 4. CRS-Aware Geometry Metrics (Planar UTM 47N/48N vs Geodesic WGS84) & Batch Validator
 *  - 5. Visual Dropdown List Manager & Table Utilities (Fill/Series, Rename/Dup, Audit, Stats)
 * ============================================================================ */
(function (global) {
  'use strict';

  const RESERVED_COL_NAMES = new Set([
    'uid', 'deleted', 'updated', 'fid', 'ogc_fid', 'geom', 'geometry'
  ]);

  // Windows-874 (CP874) special punctuation code points outside ASCII & Thai block
  const CP874_EXTRA_CODEPOINTS = new Set([
    0x00A0, // NBSP
    0x20AC, // € (0x80)
    0x2026, // … (0x85)
    0x2018, // ‘ (0x91)
    0x2019, // ’ (0x92)
    0x201C, // “ (0x93)
    0x201D, // ” (0x94)
    0x2022, // • (0x95)
    0x2013, // – (0x96)
    0x2014  // — (0x97)
  ]);

  const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function utf8ByteLength(str) {
    const s = String(str ?? '');
    if (utf8Encoder) return utf8Encoder.encode(s).length;
    return Buffer.byteLength(s, 'utf8');
  }

  function isCp874CodePoint(cp) {
    if (cp >= 0x00 && cp <= 0x7F) return true;
    if (cp >= 0x0E01 && cp <= 0x0E3A) return true;
    if (cp >= 0x0E3F && cp <= 0x0E5B) return true;
    return CP874_EXTRA_CODEPOINTS.has(cp);
  }

  function inspectCp874String(val) {
    if (val === null || val === undefined || typeof val === 'number' || typeof val === 'boolean') {
      const s = (val === null || val === undefined) ? '' : String(val);
      return {
        ok: true,
        cp874Bytes: s.length,
        utf8Bytes: s.length,
        nonCp874Chars: [],
        exceedsDbf254: s.length > 254
      };
    }
    const s = String(val);
    let cp874Bytes = 0;
    const badSet = new Set();
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (isCp874CodePoint(cp)) {
        cp874Bytes += 1;
      } else {
        cp874Bytes += 1;
        if (badSet.size < 8) {
          if (cp === 0x200B) badSet.add('ZWSP');
          else if (cp === 0xFEFF) badSet.add('BOM');
          else if (cp <= 0x1F || (cp >= 0x7F && cp <= 0x9F)) badSet.add(`0x${cp.toString(16).toUpperCase()}`);
          else badSet.add(ch);
        }
      }
    }
    const u8Bytes = utf8ByteLength(s);
    const nonCp874Chars = Array.from(badSet);
    const exceedsDbf254 = cp874Bytes > 254 || u8Bytes > 254;
    return {
      ok: nonCp874Chars.length === 0 && !exceedsDbf254,
      cp874Bytes,
      utf8Bytes: u8Bytes,
      nonCp874Chars,
      exceedsDbf254
    };
  }

  function sanitizeForCp874(raw) {
    if (raw === null || raw === undefined) return raw;
    let s = String(raw);
    s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, '');
    s = s.replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
    s = s
      .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2039\u203A]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
      .replace(/\u2026/g, '...')
      .replace(/\u2022/g, '*');
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (isCp874CodePoint(cp)) out += ch;
    }
    return out;
  }

  function validateColumnName(rawName, existingKeys, opts) {
    const o = opts || {};
    const name = String(rawName ?? '').trim();
    if (!name) {
      return { ok: false, error: 'Column name is required.' };
    }
    const low = name.toLowerCase();
    if (RESERVED_COL_NAMES.has(low) || low.startsWith('_lbl_')) {
      return { ok: false, error: `"${name}" is a reserved column name.` };
    }
    if (/^gpkg_/i.test(name) || /^sqlite_/i.test(name)) {
      return { ok: false, error: 'Column name cannot start with gpkg_ or sqlite_.' };
    }
    const keys = Array.isArray(existingKeys) ? existingKeys : [];
    if (!o.allowExisting) {
      const dup = keys.find((k) => k !== o.ignoreKey && k.toLowerCase() === low);
      if (dup) {
        return { ok: false, error: `Column "${dup}" already exists.` };
      }
    }
    let gpkgCol = name;
    if (global.TGISIO && typeof global.TGISIO.sanitizeGpkgIdent === 'function') {
      gpkgCol = global.TGISIO.sanitizeGpkgIdent(name, new Set(['fid', 'geom']), 'col');
    }
    const warnings = [];
    if (gpkgCol !== name) {
      warnings.push(`SQLite name: "${gpkgCol}"`);
    }
    if (utf8ByteLength(name) > 10) {
      warnings.push('>10 chars (truncated in .dbf only)');
    }
    return { ok: true, name, gpkgCol, warnings };
  }

  function validateBatchValues(values, targetType) {
    const type = String(targetType || 'text').toLowerCase();
    let typeMismatchCount = 0;
    let nonCp874Count = 0;
    let dbfTruncateCount = 0;
    let nullCount = 0;
    let emptyStrCount = 0;
    const badCharsSample = new Set();

    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === null || v === undefined) {
        nullCount++;
        continue;
      }
      const s = String(v);
      if (s === '') {
        if (type === 'integer' || type === 'float' || type === 'date') nullCount++;
        else emptyStrCount++;
        continue;
      }
      const trimmed = s.trim();
      if (type === 'integer') {
        const n = Number(trimmed.replace(/,/g, ''));
        if (trimmed === '' || !isFinite(n)) typeMismatchCount++;
      } else if (type === 'float' || type === 'real') {
        const n = Number(trimmed.replace(/,/g, ''));
        if (trimmed === '' || !isFinite(n)) typeMismatchCount++;
      } else if (type === 'date') {
        if (trimmed !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
          const d = new Date(trimmed);
          if (Number.isNaN(d.getTime())) typeMismatchCount++;
        }
      }

      if (type === 'text' || type === 'dropdown' || type === 'auto') {
        const cpInfo = inspectCp874String(s);
        if (cpInfo.nonCp874Chars.length > 0) {
          nonCp874Count++;
          cpInfo.nonCp874Chars.forEach((c) => {
            if (badCharsSample.size < 6) badCharsSample.add(c);
          });
        }
        if (cpInfo.exceedsDbf254) {
          dbfTruncateCount++;
        }
      }
    }

    return {
      total: values.length,
      typeMismatchCount,
      nonCp874Count,
      dbfTruncateCount,
      nullCount,
      emptyStrCount,
      badChars: Array.from(badCharsSample)
    };
  }

  function coerceToTargetType(rawVal, targetType) {
    const t = String(targetType || 'text').toLowerCase();
    if (rawVal === null) return null;
    if (rawVal === undefined) return (t === 'integer' || t === 'float' || t === 'real' || t === 'date') ? null : '';
    if (t === 'integer') {
      const s = String(rawVal).trim();
      if (!s) return null;
      const n = Number(s.replace(/,/g, ''));
      return isFinite(n) ? Math.round(n) : null;
    }
    if (t === 'float' || t === 'real') {
      const s = String(rawVal).trim();
      if (!s) return null;
      const n = Number(s.replace(/,/g, ''));
      return isFinite(n) ? n : null;
    }
    if (t === 'date') {
      const s = String(rawVal).trim();
      if (!s) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const d = new Date(s);
      return !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
    }
    return String(rawVal);
  }

  // --------------------------------------------------------------------------
  // 1. Trim & Text Cleanup Engine
  // --------------------------------------------------------------------------
  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function toLatinTitleCase(str) {
    return String(str).replace(/[A-Za-z]+('[A-Za-z]+)?/g, (word) =>
      word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    );
  }

  function parseAffixTokens(rawList) {
    if (Array.isArray(rawList)) return rawList.map((t) => String(t)).filter(Boolean);
    return String(rawList || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function cleanSingleTextValue(rawVal, opts) {
    const o = opts || {};
    const emptyMode = o.emptyMode || 'keep';

    if (rawVal === null || rawVal === undefined) {
      if (emptyMode === 'null_to_empty') return '';
      return rawVal === null ? null : (emptyMode === 'empty_to_null' ? null : '');
    }
    if (typeof rawVal === 'number' || typeof rawVal === 'boolean') {
      return rawVal;
    }

    let s = String(rawVal);

    if (o.stripControl) {
      s = s.replace(/[\r\n\t]+/g, ' ');
      s = s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
    }
    if (o.cp874Clean) {
      s = sanitizeForCp874(s);
    }
    if (o.collapseSpaces) {
      s = s.replace(/[ \t\u00A0]{2,}/g, ' ');
    }
    if (o.trim) {
      s = s.trim();
    }

    const prefixes = parseAffixTokens(o.stripPrefixes);
    const suffixes = parseAffixTokens(o.stripSuffixes);
    const caseSens = Boolean(o.caseSensitive);

    if (prefixes.length) {
      let changed = true;
      let guard = 0;
      while (changed && guard++ < 32) {
        changed = false;
        for (let i = 0; i < prefixes.length; i++) {
          const p = prefixes[i];
          if (!p || s.length < p.length) continue;
          const head = s.slice(0, p.length);
          if (caseSens ? head === p : head.toLowerCase() === p.toLowerCase()) {
            s = s.slice(p.length);
            if (o.trim) s = s.trim();
            changed = true;
          }
        }
      }
    }

    if (suffixes.length) {
      let changed = true;
      let guard = 0;
      while (changed && guard++ < 32) {
        changed = false;
        for (let i = 0; i < suffixes.length; i++) {
          const sf = suffixes[i];
          if (!sf || s.length < sf.length) continue;
          const tail = s.slice(s.length - sf.length);
          if (caseSens ? tail === sf : tail.toLowerCase() === sf.toLowerCase()) {
            s = s.slice(0, s.length - sf.length);
            if (o.trim) s = s.trim();
            changed = true;
          }
        }
      }
    }

    const findStr = String(o.findText ?? '');
    if (findStr !== '') {
      const repStr = String(o.replaceText ?? '');
      if (caseSens) {
        s = s.split(findStr).join(repStr);
      } else {
        const re = new RegExp(escapeRegExp(findStr), 'gi');
        s = s.replace(re, () => repStr);
      }
    }

    if (o.collapseSpaces) s = s.replace(/[ \t\u00A0]{2,}/g, ' ');
    if (o.trim) s = s.trim();

    if (o.letterCase === 'upper') s = s.toUpperCase();
    else if (o.letterCase === 'lower') s = s.toLowerCase();
    else if (o.letterCase === 'title') s = toLatinTitleCase(s);

    if (s === '' && emptyMode === 'empty_to_null') {
      return null;
    }
    return s;
  }

  // --------------------------------------------------------------------------
  // 2. Split Column Engine (Delimiter / CSV / Fixed Position & Breakpoints)
  // --------------------------------------------------------------------------
  function splitCsvLineQuoteAware(line) {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"' && cur.trim() === '') {
        inQ = true;
        cur = '';
      } else if (ch === ',') {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function parsePositionSpec(specStr, subMode) {
    const raw = String(specStr || '').trim();
    if (!raw) return [];
    const tokens = raw.split(/[,;]+/).map((t) => t.trim()).filter(Boolean);
    const isRangeSyntax = subMode === 'ranges' || tokens.some((t) => t.includes(':'));

    if (isRangeSyntax) {
      const ranges = [];
      for (let i = 0; i < tokens.length; i++) {
        const m = tokens[i].match(/^([+-]?\d+)\s*(?::|\.\.)\s*(\d+)?$/);
        if (!m) throw new Error(`Invalid range "${tokens[i]}" (e.g. 1:4, 5:2)`);
        const start1 = parseInt(m[1], 10);
        if (start1 === 0) throw new Error('Start index is 1-based (cannot be 0)');
        const len = m[2] !== undefined ? parseInt(m[2], 10) : null;
        ranges.push({ kind: 'range', start1, len });
      }
      return ranges;
    }

    const breaks = tokens.map((t) => {
      const n = parseInt(t, 10);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`Invalid break index "${t}" (e.g. 4, 6)`);
      }
      return n;
    }).sort((a, b) => a - b);

    const dedup = [];
    breaks.forEach((b) => {
      if (!dedup.length || dedup[dedup.length - 1] !== b) dedup.push(b);
    });
    const segments = [];
    let prev = 0;
    for (let i = 0; i < dedup.length; i++) {
      segments.push({ kind: 'slice', from: prev, to: dedup[i] });
      prev = dedup[i];
    }
    segments.push({ kind: 'slice', from: prev, to: null });
    return segments;
  }

  function splitSingleValue(rawVal, opts) {
    const o = opts || {};
    const mode = o.mode === 'position' ? 'position' : 'delimiter';
    const trimParts = o.trimParts !== false;
    const emptyAsNull = Boolean(o.emptyAsNull);

    if (rawVal === null || rawVal === undefined) {
      const count = mode === 'position'
        ? Math.max(1, (o.parsedPositions || parsePositionSpec(o.positionSpec, o.positionSubMode)).length || 2)
        : Math.max(2, Number(o.colCount) || 2);
      return new Array(count).fill(null);
    }

    const str = String(rawVal);

    if (mode === 'position') {
      const specs = o.parsedPositions || parsePositionSpec(o.positionSpec, o.positionSubMode);
      if (!specs.length) throw new Error('Enter position specs.');
      const chars = Array.from(str);
      return specs.map((sp) => {
        let part = '';
        if (sp.kind === 'slice') {
          part = sp.to === null ? chars.slice(sp.from).join('') : chars.slice(sp.from, sp.to).join('');
        } else {
          const startIdx = sp.start1 > 0 ? (sp.start1 - 1) : Math.max(0, chars.length + sp.start1);
          part = (sp.len === null || sp.len === undefined)
            ? chars.slice(startIdx).join('')
            : chars.slice(startIdx, startIdx + sp.len).join('');
        }
        if (trimParts) part = part.trim();
        if (part === '' && emptyAsNull) return null;
        return part;
      });
    }

    const colCount = Math.max(2, Math.min(20, Number(o.colCount) || 2));
    const overflow = o.overflowMode === 'truncate' ? 'truncate' : 'remainder';
    const preset = o.delimiterPreset || '_';
    let parts = [];
    let joiner = '_';

    if (str === '') {
      return new Array(colCount).fill(emptyAsNull ? null : '');
    }

    if (preset === 'csv') {
      parts = splitCsvLineQuoteAware(str);
      joiner = ',';
    } else if (preset === 'space') {
      parts = str.trim().split(/\s+/);
      joiner = ' ';
    } else {
      const delim = preset === 'custom' ? String(o.customDelimiter ?? '') : preset;
      if (!delim) throw new Error('Enter a delimiter.');
      joiner = delim;
      parts = str.split(delim);
    }

    const out = new Array(colCount);
    for (let i = 0; i < colCount; i++) {
      let val = '';
      if (i < parts.length) {
        if (i === colCount - 1 && parts.length > colCount && overflow === 'remainder') {
          val = parts.slice(i).join(joiner);
        } else {
          val = parts[i];
        }
      }
      if (trimParts) val = val.trim();
      out[i] = (val === '' && emptyAsNull) ? null : val;
    }
    return out;
  }

  function buildAutoSplitColNames(sourceCol, count, existingKeys, customNames) {
    const base = String(sourceCol || 'col').trim() || 'col';
    const used = new Set((existingKeys || []).map((k) => k.toLowerCase()));
    const names = [];
    for (let i = 0; i < count; i++) {
      const userCustom = Array.isArray(customNames) && customNames[i] ? String(customNames[i]).trim() : '';
      if (userCustom) {
        names.push(userCustom);
        used.add(userCustom.toLowerCase());
        continue;
      }
      let cand = `${base}_${i + 1}`;
      let suffix = 2;
      while (used.has(cand.toLowerCase())) {
        cand = `${base}_${i + 1}_${suffix++}`;
      }
      used.add(cand.toLowerCase());
      names.push(cand);
    }
    return names;
  }

  // --------------------------------------------------------------------------
  // 3. Merge Columns Engine
  // --------------------------------------------------------------------------
  function mergeRowValues(props, sourceCols, opts) {
    const o = opts || {};
    const cols = Array.isArray(sourceCols) ? sourceCols : [];
    const delim = o.delimiter !== undefined ? String(o.delimiter) : '_';
    const skipEmpty = o.skipEmpty !== false;
    const trimParts = Boolean(o.trimParts);
    const targetType = String(o.targetType || 'text').toLowerCase();

    let sawNonNull = false;
    const pieces = [];

    for (let i = 0; i < cols.length; i++) {
      const k = cols[i];
      const raw = props ? props[k] : undefined;
      if (raw !== null && raw !== undefined) {
        sawNonNull = true;
      }
      if (raw === null || raw === undefined) {
        if (!skipEmpty) pieces.push('');
        continue;
      }
      const str = trimParts ? String(raw).trim() : String(raw);
      if (str === '' && skipEmpty) {
        continue;
      }
      pieces.push(str);
    }

    if (pieces.length === 0) {
      if (!sawNonNull) return null;
      return (targetType === 'integer' || targetType === 'float' || targetType === 'real') ? null : '';
    }

    const joined = pieces.join(delim);
    return coerceToTargetType(joined, targetType);
  }

  // --------------------------------------------------------------------------
  // 4. CRS-Aware Geometry Metrics
  // --------------------------------------------------------------------------
  const planarMetricsCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

  function resolveLayerCrsMode(layer, projectUtmZone, requestedMode) {
    const req = String(requestedMode || 'auto').toLowerCase();
    if (req === 'utm47') return { mode: 'utm', utmZone: 47, srsId: 32647, label: 'UTM 47N (EPSG:32647)' };
    if (req === 'utm48') return { mode: 'utm', utmZone: 48, srsId: 32648, label: 'UTM 48N (EPSG:32648)' };
    if (req === 'geodesic') return { mode: 'geodesic', utmZone: Number(projectUtmZone) === 48 ? 48 : 47, srsId: 4326, label: 'Geodesic (EPSG:4326)' };

    const srsId = Number(
      (layer && layer.sourceSrsId) ||
      (layer && layer.localGpkgSource && layer.localGpkgSource.srsId) ||
      4326
    );
    if (srsId === 32647 || srsId === 24047) {
      return { mode: 'utm', utmZone: 47, srsId, label: `UTM 47N (EPSG:${srsId})` };
    }
    if (srsId === 32648 || srsId === 24048) {
      return { mode: 'utm', utmZone: 48, srsId, label: `UTM 48N (EPSG:${srsId})` };
    }
    return {
      mode: 'geodesic',
      utmZone: Number(projectUtmZone) === 48 ? 48 : 47,
      srsId: srsId || 4326,
      label: `Geodesic (EPSG:${srsId || 4326})`
    };
  }

  function planarRingAreaAndPerim(ring, zone, projFn) {
    if (!Array.isArray(ring) || ring.length < 3) return { areaM2: 0, perimM: 0, cx: 0, cy: 0, pts: 0 };
    const utmPts = new Array(ring.length);
    let sx = 0, sy = 0;
    for (let i = 0; i < ring.length; i++) {
      const u = projFn(ring[i][0], ring[i][1], zone);
      utmPts[i] = [u.easting, u.northing];
      sx += u.easting;
      sy += u.northing;
    }
    let area2 = 0;
    let perim = 0;
    for (let i = 0; i < utmPts.length; i++) {
      const a = utmPts[i];
      const b = utmPts[(i + 1) % utmPts.length];
      area2 += a[0] * b[1] - b[0] * a[1];
      if (i < utmPts.length - 1) {
        perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
    }
    return {
      areaM2: Math.abs(area2) * 0.5,
      perimM: perim,
      cx: sx / utmPts.length,
      cy: sy / utmPts.length,
      pts: utmPts.length
    };
  }

  function computeFeatureCrsMetrics(feat, crsInfo, geoEngine) {
    const geo = geoEngine || global.TGISGeo;
    const zone = (crsInfo && crsInfo.utmZone) || 47;
    const isUtm = crsInfo && crsInfo.mode === 'utm';
    const isIndian1975 = crsInfo && (crsInfo.srsId === 24047 || crsInfo.srsId === 24048);
    if (!feat || !feat.geometry || !geo) {
      return {
        areaM2: 0, areaSqKm: 0, areaRai: 0,
        lengthM: 0, lengthKm: 0,
        perimeterM: 0, perimeterKm: 0,
        x: 0, y: 0, lon: 0, lat: 0, utmE: 0, utmN: 0, utmZone: zone
      };
    }

    const projFn = (isIndian1975 && typeof geo.wgs84ToIndian1975Utm === 'function')
      ? (lon, lat, z) => geo.wgs84ToIndian1975Utm(lon, lat, z)
      : (lon, lat, z) => geo.wgs84ToUtm(lon, lat, z);

    const stamp = `${isUtm ? 'utm' : 'geo'}|${crsInfo ? crsInfo.srsId : 4326}|${zone}|${(feat.properties && feat.properties.updated) || ''}`;
    if (planarMetricsCache && feat.geometry && typeof feat.geometry === 'object') {
      const hit = planarMetricsCache.get(feat.geometry);
      if (hit && hit.stamp === stamp) return hit.data;
    }

    const base = geo.computeFeatureMetrics(feat);
    const cLon = (base.centroid && base.centroid.lon) || 0;
    const cLat = (base.centroid && base.centroid.lat) || 0;
    const cUtm = projFn(cLon, cLat, zone);

    let areaM2 = base.areaSqKm * 1e6;
    let lengthM = base.lengthKm * 1000;
    let perimeterM = base.perimeterKm * 1000;
    let utmE = cUtm.easting;
    let utmN = cUtm.northing;

    if (isUtm) {
      const g = feat.geometry;
      const kind = geo.geomKindOf(g);
      if (kind === 'polygon') {
        const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        let totArea = 0;
        let totPerim = 0;
        for (let pi = 0; pi < polys.length; pi++) {
          const rings = polys[pi] || [];
          for (let ri = 0; ri < rings.length; ri++) {
            const m = planarRingAreaAndPerim(rings[ri], zone, projFn);
            if (ri === 0) totArea += m.areaM2;
            else totArea -= m.areaM2;
            totPerim += m.perimM;
          }
        }
        areaM2 = Math.max(0, totArea);
        perimeterM = totPerim;
        lengthM = 0;
      } else if (kind === 'line') {
        const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
        let totLen = 0;
        for (let li = 0; li < lines.length; li++) {
          const ln = lines[li] || [];
          let prev = null;
          for (let i = 0; i < ln.length; i++) {
            const u = projFn(ln[i][0], ln[i][1], zone);
            if (prev) totLen += Math.hypot(u.easting - prev.easting, u.northing - prev.northing);
            prev = u;
          }
        }
        lengthM = totLen;
        perimeterM = totLen;
        areaM2 = 0;
      } else if (kind === 'point') {
        areaM2 = 0;
        lengthM = 0;
        perimeterM = 0;
      }
    }

    const data = {
      areaM2,
      areaSqKm: areaM2 / 1e6,
      areaRai: (areaM2 / 1e6) * 625,
      lengthM,
      lengthKm: lengthM / 1000,
      perimeterM,
      perimeterKm: perimeterM / 1000,
      x: isUtm ? utmE : cLon,
      y: isUtm ? utmN : cLat,
      lon: cLon,
      lat: cLat,
      utmE,
      utmN,
      utmZone: zone
    };

    if (planarMetricsCache && feat.geometry && typeof feat.geometry === 'object') {
      planarMetricsCache.set(feat.geometry, { stamp, data });
    }
    return data;
  }

  // --------------------------------------------------------------------------
  // 5. Spreadsheet & GIS Table Operations
  // --------------------------------------------------------------------------
  function computeColumnQuickStats(features, colName) {
    const feats = Array.isArray(features) ? features : [];
    let nullCount = 0;
    let emptyStrCount = 0;
    let nonEmptyCount = 0;
    let numCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    const freq = new Map();

    for (let i = 0; i < feats.length; i++) {
      const p = feats[i] && feats[i].properties;
      const v = p ? p[colName] : undefined;
      if (v === null || v === undefined) {
        nullCount++;
        continue;
      }
      const s = String(v);
      if (s === '') {
        emptyStrCount++;
        continue;
      }
      nonEmptyCount++;
      freq.set(s, (freq.get(s) || 0) + 1);

      const trimmed = s.trim().replace(/,/g, '');
      const n = typeof v === 'number' ? v : (trimmed !== '' ? Number(trimmed) : NaN);
      if (isFinite(n)) {
        numCount++;
        sum += n;
        if (n < min) min = n;
        if (n > max) max = n;
      }
    }

    const topValues = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'th', { numeric: true }))
      .slice(0, 8)
      .map(([value, count]) => ({ value, count }));

    const duplicateGroups = Array.from(freq.entries()).filter(([, c]) => c > 1);
    const duplicateRowCount = duplicateGroups.reduce((acc, [, c]) => acc + c, 0);

    return {
      totalRows: feats.length,
      nonEmptyCount,
      nullCount,
      emptyStrCount,
      uniqueCount: freq.size,
      duplicateValueCount: duplicateGroups.length,
      duplicateRowCount,
      numCount,
      sum: numCount ? sum : 0,
      avg: numCount ? sum / numCount : 0,
      min: numCount ? min : 0,
      max: numCount ? max : 0,
      topValues
    };
  }

  function findDuplicateFeatureUids(features, colName, opts) {
    const o = opts || {};
    const caseSens = Boolean(o.caseSensitive);
    const includeEmpty = Boolean(o.includeEmpty);
    const buckets = new Map();

    (features || []).forEach((f) => {
      const p = f && f.properties;
      const uid = p && p.uid;
      if (!uid) return;
      const v = p[colName];
      if (v === null || v === undefined) {
        if (!includeEmpty) return;
        const k = '__NULL__';
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(uid);
        return;
      }
      const s = String(v);
      if (s === '' && !includeEmpty) return;
      const normKey = 'S:' + (caseSens ? s : s.toLowerCase());
      if (!buckets.has(normKey)) buckets.set(normKey, []);
      buckets.get(normKey).push(uid);
    });

    const dupUids = [];
    let groupCount = 0;
    buckets.forEach((uids) => {
      if (uids.length > 1) {
        groupCount++;
        dupUids.push(...uids);
      }
    });
    return { uids: dupUids, groupCount };
  }

  function findNullOrEmptyFeatureUids(features, colName, matchKind) {
    const kind = matchKind || 'both';
    const uids = [];
    (features || []).forEach((f) => {
      const p = f && f.properties;
      const uid = p && p.uid;
      if (!uid) return;
      const v = p[colName];
      const isNull = (v === null || v === undefined);
      const isEmptyStr = (v === '');
      if (kind === 'null_only' && isNull) uids.push(uid);
      else if (kind === 'empty_only' && isEmptyStr) uids.push(uid);
      else if (kind === 'both' && (isNull || isEmptyStr)) uids.push(uid);
    });
    return uids;
  }

  function generateAutoSeriesValues(count, opts) {
    const o = opts || {};
    const prefix = String(o.prefix ?? '');
    const suffix = String(o.suffix ?? '');
    const start = Number.isFinite(Number(o.start)) ? Number(o.start) : 1;
    const step = Number.isFinite(Number(o.step)) ? Number(o.step) : 1;
    const padDigits = Math.max(0, Math.min(12, Math.floor(Number(o.padDigits) || 0)));
    const pureNumeric = prefix === '' && suffix === '' && padDigits === 0;

    const out = new Array(Math.max(0, count));
    for (let i = 0; i < out.length; i++) {
      const num = start + i * step;
      if (pureNumeric) {
        out[i] = num;
      } else {
        const numStr = padDigits > 0 ? String(Math.trunc(num)).padStart(padDigits, '0') : String(num);
        out[i] = `${prefix}${numStr}${suffix}`;
      }
    }
    return out;
  }

  function renameLayerColumnInPlace(layer, oldName, newName, existingKeys) {
    const check = validateColumnName(newName, existingKeys, { ignoreKey: oldName });
    if (!check.ok) return check;
    if (oldName === check.name) return { ok: true, name: check.name, unchanged: true, warnings: [] };

    const target = check.name;
    const nowIso = new Date().toISOString();

    (layer.features || []).forEach((f) => {
      if (!f || !f.properties || !Object.prototype.hasOwnProperty.call(f.properties, oldName)) return;
      const nextProps = {};
      Object.keys(f.properties).forEach((k) => {
        if (k === oldName) nextProps[target] = f.properties[oldName];
        else nextProps[k] = f.properties[k];
      });
      nextProps.updated = nowIso;
      f.properties = nextProps;
    });

    if (layer.fieldSchema && typeof layer.fieldSchema === 'object' && Object.prototype.hasOwnProperty.call(layer.fieldSchema, oldName)) {
      const nextSchema = {};
      Object.keys(layer.fieldSchema).forEach((k) => {
        nextSchema[k === oldName ? target : k] = layer.fieldSchema[k];
      });
      layer.fieldSchema = nextSchema;
    }

    if (Array.isArray(layer._columnOrder)) {
      layer._columnOrder = layer._columnOrder.map((k) => (k === oldName ? target : k));
    }

    if (layer.symbology && layer.symbology.categorized && layer.symbology.categorized.field === oldName) {
      layer.symbology.categorized.field = target;
    }
    if (layer.labels && layer.labels.field === oldName) {
      layer.labels.field = target;
    }

    if (layer._cellFormulas && typeof layer._cellFormulas === 'object') {
      const tokenRe = new RegExp(`\\[${escapeRegExp(oldName)}\\]`, 'g');
      Object.keys(layer._cellFormulas).forEach((uid) => {
        const rowMap = layer._cellFormulas[uid];
        if (!rowMap || typeof rowMap !== 'object') return;
        const nextRowMap = {};
        Object.keys(rowMap).forEach((colKey) => {
          const expr = typeof rowMap[colKey] === 'string'
            ? rowMap[colKey].replace(tokenRe, `[${target}]`)
            : rowMap[colKey];
          nextRowMap[colKey === oldName ? target : colKey] = expr;
        });
        layer._cellFormulas[uid] = nextRowMap;
      });
    }

    return { ok: true, name: target, warnings: check.warnings || [] };
  }

  // ==========================================================================
  // 6. Right Side Drawer UI Controller (Concise English, Zero Clutter)
  // ==========================================================================
  let uiMounted = false;
  let mergeOrderedCols = [];
  let splitCustomNames = [];
  let dropdownDraftItems = [];
  let activeUtilityTab = 'fill';

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderDisplayCellBadge(val) {
    if (val === null) return `<span class="cell-null-pill">NULL</span>`;
    if (val === undefined) return `<span class="cell-null-pill">—</span>`;
    if (val === '') return `<span class="cell-empty-pill">""</span>`;
    return escHtml(String(val));
  }

  function renderValidationWarningHtml(valReport) {
    if (!valReport) return '';
    const alerts = [];
    if (valReport.typeMismatchCount > 0) {
      alerts.push(
        `<div class="attr-warn-banner is-warn"><strong>Type mismatch:</strong> ${valReport.typeMismatchCount} row(s) → <code>NULL</code></div>`
      );
    }
    if (valReport.nonCp874Count > 0) {
      const sample = valReport.badChars.length ? ` (${escHtml(valReport.badChars.join(' '))})` : '';
      alerts.push(
        `<div class="attr-warn-banner is-info"><strong>Non-CP874:</strong> ${valReport.nonCp874Count} row(s)${sample}</div>`
      );
    }
    if (valReport.dbfTruncateCount > 0) {
      alerts.push(
        `<div class="attr-warn-banner is-info"><strong>&gt;254 bytes:</strong> ${valReport.dbfTruncateCount} row(s) (DBF limit)</div>`
      );
    }
    return alerts.join('');
  }

  function getBridge() {
    return global.__TGIS_ATTR_BRIDGE || null;
  }

  function buildScopeOptionsHtml(lyr, scopeEl) {
    const br = getBridge();
    if (!br || !lyr || !scopeEl) return;
    const { allFeats, displayFeats } = br.getComputedRows(lyr);
    const checkedCount = br.getCheckedCount();
    const prev = scopeEl.value || '';
    scopeEl.innerHTML =
      `<option value="all">All rows (${allFeats.length})</option>` +
      `<option value="checked" ${checkedCount === 0 ? 'disabled' : ''}>Checked (${checkedCount})</option>` +
      `<option value="filtered">Filtered (${displayFeats.length})</option>`;
    if (prev && !(prev === 'checked' && checkedCount === 0) && Array.from(scopeEl.options).some((o) => o.value === prev)) {
      scopeEl.value = prev;
    } else if (checkedCount > 0) {
      scopeEl.value = 'checked';
    } else if (br.hasActiveSearch() && displayFeats.length < allFeats.length) {
      scopeEl.value = 'filtered';
    } else {
      scopeEl.value = 'all';
    }
  }

  function mountSubpanelsIfNeeded() {
    if (uiMounted || typeof document === 'undefined') return;
    let host = document.getElementById('attr-tools-subpanels-host');
    if (!host) {
      const drawer = document.getElementById('attr-side-drawer');
      if (!drawer) return;
      host = document.createElement('div');
      host.id = 'attr-tools-subpanels-host';
      host.style.display = 'contents';
      drawer.appendChild(host);
    }
    uiMounted = true;

    host.innerHTML = `
      <!-- 1. TEXT CLEANUP DRAWER PANE -->
      <div id="attr-cleanup-panel" class="attr-drawer-pane hidden">
        <div class="attr-drawer-header">
          <span class="attr-drawer-title">Text Cleanup</span>
          <button type="button" class="attr-drawer-close" data-close-subpanel="attr-cleanup-panel" title="Close" aria-label="Close">×</button>
        </div>

        <div class="attr-drawer-body">
          <div class="attr-sp-row2">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-clean-scope">Scope</label>
              <select id="attr-clean-scope" class="attr-sp-select"></select>
            </div>
            <div class="attr-sp-field">
              <label class="field-label" for="attr-clean-col">Column</label>
              <select id="attr-clean-col" class="attr-sp-select is-bold"></select>
            </div>
          </div>

          <div class="attr-sp-checks-grid">
            <label class="tb-check-row"><input id="attr-clean-trim" type="checkbox" class="lyr-vis-chk" checked><span>Trim ends</span></label>
            <label class="tb-check-row"><input id="attr-clean-collapse" type="checkbox" class="lyr-vis-chk" checked><span>Collapse spaces</span></label>
            <label class="tb-check-row"><input id="attr-clean-ctrl" type="checkbox" class="lyr-vis-chk" checked><span>Strip newlines</span></label>
            <label class="tb-check-row"><input id="attr-clean-cp874" type="checkbox" class="lyr-vis-chk"><span>CP874 safe</span></label>
          </div>

          <div class="attr-sp-row2">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-clean-case">Case</label>
              <select id="attr-clean-case" class="attr-sp-select">
                <option value="none">No change</option>
                <option value="upper">UPPERCASE</option>
                <option value="lower">lowercase</option>
                <option value="title">Title Case</option>
              </select>
            </div>
            <div class="attr-sp-field">
              <label class="field-label" for="attr-clean-empty">Empty / Null</label>
              <select id="attr-clean-empty" class="attr-sp-select">
                <option value="keep">Keep as-is</option>
                <option value="empty_to_null">"" → NULL</option>
                <option value="null_to_empty">NULL → ""</option>
              </select>
            </div>
          </div>

          <div class="attr-sp-field">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <label class="field-label" for="attr-clean-suffix" style="margin:0;">Strip Suffixes</label>
              <button type="button" class="calc-chip is-compact" data-clean-suf-chip=".tif, _clip">.tif, _clip</button>
            </div>
            <input id="attr-clean-suffix" type="text" placeholder=".tif, _clip, .shp" class="attr-sp-input">
          </div>

          <div class="attr-sp-field">
            <label class="field-label" for="attr-clean-prefix">Strip Prefixes</label>
            <input id="attr-clean-prefix" type="text" placeholder="tmp_, raw_" class="attr-sp-input">
          </div>

          <div class="attr-sp-field">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <label class="field-label" for="attr-clean-find" style="margin:0;">Find &amp; Replace</label>
              <label class="tb-check-row"><input id="attr-clean-casesens" type="checkbox" class="lyr-vis-chk"><span>Match case</span></label>
            </div>
            <div class="attr-sp-row2">
              <input id="attr-clean-find" type="text" placeholder="Find" class="attr-sp-input">
              <input id="attr-clean-replace" type="text" placeholder="Replace" class="attr-sp-input">
            </div>
          </div>

          <div id="attr-clean-warnings"></div>
          <div id="attr-clean-preview" class="calc-preview-box"></div>
        </div>

        <div class="attr-drawer-footer">
          <button id="btn-attr-clean-apply" type="button" class="touch-btn active sm" style="width:100%;">Apply Cleanup</button>
        </div>
      </div>

      <!-- 2. SPLIT COLUMN DRAWER PANE -->
      <div id="attr-split-panel" class="attr-drawer-pane hidden">
        <div class="attr-drawer-header">
          <span class="attr-drawer-title">Split Column</span>
          <button type="button" class="attr-drawer-close" data-close-subpanel="attr-split-panel" title="Close" aria-label="Close">×</button>
        </div>

        <div class="attr-drawer-body">
          <div class="attr-sp-row2">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-split-scope">Scope</label>
              <select id="attr-split-scope" class="attr-sp-select"></select>
            </div>
            <div class="attr-sp-field">
              <label class="field-label" for="attr-split-src">Source</label>
              <select id="attr-split-src" class="attr-sp-select is-bold"></select>
            </div>
          </div>

          <div class="attr-sp-field">
            <label class="field-label" for="attr-split-mode">Method</label>
            <select id="attr-split-mode" class="attr-sp-select">
              <option value="delimiter">By Delimiter</option>
              <option value="position">By Position</option>
            </select>
          </div>

          <div id="attr-split-delim-wrap" class="attr-sp-field">
            <label class="field-label" for="attr-split-delim">Delimiter</label>
            <div style="display:flex;gap:5px;">
              <select id="attr-split-delim" class="attr-sp-select" style="flex:1;">
                <option value="_">Underscore ( _ )</option>
                <option value="-">Hyphen ( - )</option>
                <option value="/">Slash ( / )</option>
                <option value="space">Space</option>
                <option value="csv">Comma (CSV)</option>
                <option value="custom">Custom...</option>
              </select>
              <input id="attr-split-custom-delim" type="text" placeholder="Char" class="attr-sp-input hidden" style="width:68px;">
            </div>
          </div>

          <div id="attr-split-count-wrap" class="attr-sp-row2">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-split-count">Columns</label>
              <input id="attr-split-count" type="number" min="2" max="16" value="2" class="attr-sp-input">
            </div>
            <div class="attr-sp-field">
              <label class="field-label" for="attr-split-overflow">Overflow</label>
              <select id="attr-split-overflow" class="attr-sp-select">
                <option value="remainder">Merge remainder</option>
                <option value="truncate">Truncate extra</option>
              </select>
            </div>
          </div>

          <div id="attr-split-pos-wrap" class="attr-sp-field hidden">
            <label class="field-label" for="attr-split-pos-spec">Positions (1-based)</label>
            <select id="attr-split-pos-submode" class="attr-sp-select">
              <option value="ranges">Start:Length (e.g. 1:4, 5:2)</option>
              <option value="breaks">Break indices (e.g. 4, 6)</option>
            </select>
            <input id="attr-split-pos-spec" type="text" value="1:4, 5:4" placeholder="1:4, 5:2, -4:4" class="attr-sp-input is-mono">
          </div>

          <div class="attr-sp-field">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span class="field-label" style="margin:0;">Output Names</span>
              <select id="attr-split-type" class="attr-sp-select is-compact" aria-label="Output Type">
                <option value="text">Type: Text</option>
                <option value="auto">Type: Auto</option>
              </select>
            </div>
            <div id="attr-split-names-row" class="attr-sp-row2"></div>
          </div>

          <div class="attr-sp-checks-grid">
            <label class="tb-check-row"><input id="attr-split-keep" type="checkbox" class="lyr-vis-chk" checked><span>Keep source</span></label>
            <label class="tb-check-row"><input id="attr-split-empty-null" type="checkbox" class="lyr-vis-chk"><span>Empty → NULL</span></label>
          </div>

          <div id="attr-split-warnings"></div>
          <div id="attr-split-preview" class="calc-preview-box"></div>
        </div>

        <div class="attr-drawer-footer">
          <button id="btn-attr-split-apply" type="button" class="touch-btn active sm" style="width:100%;">Apply Split</button>
        </div>
      </div>

      <!-- 3. MERGE COLUMNS DRAWER PANE -->
      <div id="attr-merge-panel" class="attr-drawer-pane hidden">
        <div class="attr-drawer-header">
          <span class="attr-drawer-title">Merge Columns</span>
          <button type="button" class="attr-drawer-close" data-close-subpanel="attr-merge-panel" title="Close" aria-label="Close">×</button>
        </div>

        <div class="attr-drawer-body">
          <div class="attr-sp-row2">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-merge-scope">Scope</label>
              <select id="attr-merge-scope" class="attr-sp-select"></select>
            </div>
            <div class="attr-sp-field">
              <label class="field-label" for="attr-merge-delim">Separator</label>
              <div style="display:flex;gap:4px;">
                <select id="attr-merge-delim" class="attr-sp-select" style="flex:1;">
                  <option value="_">Underscore ( _ )</option>
                  <option value="-">Hyphen ( - )</option>
                  <option value="/">Slash ( / )</option>
                  <option value=" ">Space</option>
                  <option value="">None</option>
                  <option value="custom">Custom...</option>
                </select>
                <input id="attr-merge-custom-delim" type="text" placeholder="Sep" class="attr-sp-input hidden" style="width:58px;">
              </div>
            </div>
          </div>

          <div class="attr-merge-col-box">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span class="field-label" style="margin:0;">Source Columns</span>
              <button id="btn-attr-merge-clear-cols" type="button" class="calc-chip is-compact">Clear</button>
            </div>
            <div id="attr-merge-avail-chips" class="calc-chip-row"></div>
            <div id="attr-merge-order-list" class="attr-order-list"></div>
          </div>

          <div class="attr-sp-field">
            <label class="field-label" for="attr-merge-target">Target Column</label>
            <select id="attr-merge-target" class="attr-sp-select is-bold"></select>
          </div>

          <div id="attr-merge-new-row" class="attr-sp-row2">
            <input id="attr-merge-new-name" type="text" placeholder="New column name" class="attr-sp-input">
            <select id="attr-merge-new-type" class="attr-sp-select" aria-label="Target Type">
              <option value="text">Text</option>
              <option value="integer">Integer</option>
              <option value="float">Real (Float)</option>
            </select>
          </div>

          <div class="attr-sp-checks-grid">
            <label class="tb-check-row"><input id="attr-merge-skip-empty" type="checkbox" class="lyr-vis-chk" checked><span>Skip null/empty</span></label>
            <label class="tb-check-row"><input id="attr-merge-trim" type="checkbox" class="lyr-vis-chk" checked><span>Trim parts</span></label>
            <label class="tb-check-row"><input id="attr-merge-keep-src" type="checkbox" class="lyr-vis-chk" checked><span>Keep sources</span></label>
          </div>

          <div id="attr-merge-warnings"></div>
          <div id="attr-merge-preview" class="calc-preview-box"></div>
        </div>

        <div class="attr-drawer-footer">
          <button id="btn-attr-merge-apply" type="button" class="touch-btn active sm" style="width:100%;">Apply Merge</button>
        </div>
      </div>

      <!-- 5. TABLE TOOLS DRAWER PANE (FILL, COLUMN, AUDIT, STATS) -->
      <div id="attr-utils-panel" class="attr-drawer-pane hidden">
        <div class="attr-drawer-header">
          <span class="attr-drawer-title">Table Tools</span>
          <button type="button" class="attr-drawer-close" data-close-subpanel="attr-utils-panel" title="Close" aria-label="Close">×</button>
        </div>

        <div class="attr-drawer-body">
          <div class="attr-util-tabs">
            <button type="button" class="attr-util-tab is-active" data-util-tab="fill">Fill</button>
            <button type="button" class="attr-util-tab" data-util-tab="column">Column</button>
            <button type="button" class="attr-util-tab" data-util-tab="audit">Audit</button>
            <button type="button" class="attr-util-tab" data-util-tab="stats">Stats</button>
          </div>

          <div class="attr-sp-field">
            <label class="field-label" for="attr-util-scope">Scope</label>
            <select id="attr-util-scope" class="attr-sp-select"></select>
          </div>

          <!-- Tab A: Fill & Series -->
          <div id="attr-util-pane-fill" class="attr-util-pane">
            <div class="attr-sp-row2">
              <div class="attr-sp-field">
                <label class="field-label" for="attr-fill-col">Column</label>
                <select id="attr-fill-col" class="attr-sp-select is-bold"></select>
              </div>
              <div class="attr-sp-field">
                <label class="field-label" for="attr-fill-mode">Mode</label>
                <select id="attr-fill-mode" class="attr-sp-select">
                  <option value="series">Auto-Series</option>
                  <option value="fill_down">Fill Down</option>
                  <option value="constant">Constant</option>
                  <option value="set_null">Set NULL</option>
                  <option value="set_empty">Set Empty ""</option>
                </select>
              </div>
            </div>

            <div id="attr-series-inputs" style="display:flex;flex-direction:column;gap:8px;">
              <div class="attr-sp-row2">
                <div class="attr-sp-field">
                  <label class="field-label" for="attr-series-prefix">Prefix</label>
                  <input id="attr-series-prefix" type="text" placeholder="BLK-" class="attr-sp-input">
                </div>
                <div class="attr-sp-field">
                  <label class="field-label" for="attr-series-suffix">Suffix</label>
                  <input id="attr-series-suffix" type="text" placeholder="Optional" class="attr-sp-input">
                </div>
              </div>
              <div class="attr-sp-row3">
                <div class="attr-sp-field">
                  <label class="field-label" for="attr-series-start">Start</label>
                  <input id="attr-series-start" type="number" value="1" class="attr-sp-input">
                </div>
                <div class="attr-sp-field">
                  <label class="field-label" for="attr-series-step">Step</label>
                  <input id="attr-series-step" type="number" value="1" class="attr-sp-input">
                </div>
                <div class="attr-sp-field">
                  <label class="field-label" for="attr-series-pad">Digits</label>
                  <input id="attr-series-pad" type="number" min="0" max="10" value="3" class="attr-sp-input">
                </div>
              </div>
            </div>

            <div id="attr-const-inputs" class="attr-sp-field hidden">
              <label class="field-label" for="attr-fill-const-val">Value</label>
              <input id="attr-fill-const-val" type="text" placeholder="Enter value" class="attr-sp-input">
            </div>

            <div id="attr-fill-preview" class="calc-preview-box"></div>
            <button id="btn-attr-fill-apply" type="button" class="touch-btn active sm" style="width:100%;">Apply Fill</button>
          </div>

          <!-- Tab B: Rename & Duplicate Column -->
          <div id="attr-util-pane-column" class="attr-util-pane hidden">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-ren-src">Column</label>
              <select id="attr-ren-src" class="attr-sp-select is-bold"></select>
            </div>
            <div class="attr-sp-field">
              <label class="field-label" for="attr-ren-new">New Name</label>
              <input id="attr-ren-new" type="text" placeholder="Column name" class="attr-sp-input">
            </div>
            <div class="attr-sp-row2">
              <button id="btn-attr-rename-col" type="button" class="touch-btn active sm">Rename</button>
              <button id="btn-attr-dup-col" type="button" class="touch-btn soft-active sm">Duplicate</button>
            </div>
          </div>

          <!-- Tab C: Audit (Duplicates & Blanks) -->
          <div id="attr-util-pane-audit" class="attr-util-pane hidden">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-audit-col">Column</label>
              <select id="attr-audit-col" class="attr-sp-select is-bold"></select>
            </div>
            <div class="attr-sp-row2">
              <button id="btn-attr-find-dupes" type="button" class="touch-btn active sm">Duplicates</button>
              <button id="btn-attr-find-nulls" type="button" class="touch-btn soft-active sm">NULL Rows</button>
              <button id="btn-attr-find-empty" type="button" class="touch-btn soft-active sm">Empty ""</button>
              <button id="btn-attr-find-any-blank" type="button" class="touch-btn sm">All Blank</button>
            </div>
            <div id="attr-audit-result" class="calc-preview-box">Select an option to check matching rows.</div>
          </div>

          <!-- Tab D: Column Quick Stats -->
          <div id="attr-util-pane-stats" class="attr-util-pane hidden">
            <div class="attr-sp-field">
              <label class="field-label" for="attr-stats-col">Column</label>
              <select id="attr-stats-col" class="attr-sp-select is-bold"></select>
            </div>
            <div id="attr-stats-box" class="calc-preview-box"></div>
          </div>
        </div>
      </div>
    `;

    bindSubpanelEvents();
    mountVisualDropdownEditor();
  }

  function mountVisualDropdownEditor() {
    const optsRow = document.getElementById('attr-edit-col-opts-row');
    if (!optsRow || document.getElementById('attr-dd-visual-wrap')) return;

    const wrap = document.createElement('div');
    wrap.id = 'attr-dd-visual-wrap';
    wrap.className = 'attr-dd-visual-wrap';
    wrap.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <span class="field-label" style="margin:0;">Options</span>
        <button id="btn-attr-dd-extract" type="button" class="calc-chip is-compact">Extract Unique</button>
      </div>
      <div id="attr-dd-items-list" class="attr-dd-items-list"></div>
      <div style="display:flex;gap:5px;align-items:center;">
        <input id="attr-dd-add-input" type="text" placeholder="Add option..." class="attr-sp-input" style="flex:1;">
        <button id="btn-attr-dd-add" type="button" class="touch-btn soft-active sm">+ Add</button>
      </div>
      <label class="tb-check-row">
        <input id="attr-dd-sync-rename" type="checkbox" class="lyr-vis-chk" checked>
        <span>Update rows on rename</span>
      </label>
    `;
    optsRow.innerHTML = '';
    optsRow.appendChild(wrap);

    const addInp = document.getElementById('attr-dd-add-input');
    const addBtn = document.getElementById('btn-attr-dd-add');
    const extBtn = document.getElementById('btn-attr-dd-extract');
    const listEl = document.getElementById('attr-dd-items-list');

    const addDraftOption = (rawText) => {
      const t = String(rawText ?? '').trim();
      if (!t) return;
      if (dropdownDraftItems.some((it) => it.text === t)) {
        const br = getBridge();
        if (br) br.showStatus(`Option "${t}" already exists.`, true);
        return;
      }
      dropdownDraftItems.push({ id: 'dd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), orig: null, text: t });
      if (addInp) addInp.value = '';
      renderDropdownDraftList();
    };

    if (addBtn) addBtn.addEventListener('click', () => addDraftOption(addInp ? addInp.value : ''));
    if (addInp) {
      addInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addDraftOption(addInp.value);
        }
      });
    }
    if (extBtn) {
      extBtn.addEventListener('click', () => {
        const br = getBridge();
        const lyr = br && br.getLayer();
        const colSel = document.getElementById('attr-edit-col-select');
        const col = colSel && colSel.value;
        if (!lyr || !col) return;
        const existingSet = new Set(dropdownDraftItems.map((d) => d.text));
        let added = 0;
        br.getLiveFeatures(lyr).forEach((f) => {
          const v = f.properties ? f.properties[col] : null;
          if (v === null || v === undefined) return;
          const s = String(v).trim();
          if (s && !existingSet.has(s)) {
            existingSet.add(s);
            dropdownDraftItems.push({ id: 'dd_' + added + '_' + Date.now(), orig: s, text: s });
            added++;
          }
        });
        renderDropdownDraftList();
        br.showStatus(added > 0 ? `Extracted ${added} option(s) from "${col}".` : `All values in "${col}" are already listed.`, false);
      });
    }
    if (listEl) {
      listEl.addEventListener('input', (e) => {
        const inp = e.target.closest('[data-dd-edit]');
        if (!inp) return;
        const idx = Number(inp.getAttribute('data-dd-edit'));
        if (dropdownDraftItems[idx]) dropdownDraftItems[idx].text = inp.value;
      });
      listEl.addEventListener('click', (e) => {
        const upBtn = e.target.closest('[data-dd-up]');
        if (upBtn) {
          const idx = Number(upBtn.getAttribute('data-dd-up'));
          if (idx > 0) {
            [dropdownDraftItems[idx - 1], dropdownDraftItems[idx]] = [dropdownDraftItems[idx], dropdownDraftItems[idx - 1]];
            renderDropdownDraftList();
          }
          return;
        }
        const dnBtn = e.target.closest('[data-dd-dn]');
        if (dnBtn) {
          const idx = Number(dnBtn.getAttribute('data-dd-dn'));
          if (idx >= 0 && idx < dropdownDraftItems.length - 1) {
            [dropdownDraftItems[idx + 1], dropdownDraftItems[idx]] = [dropdownDraftItems[idx], dropdownDraftItems[idx + 1]];
            renderDropdownDraftList();
          }
          return;
        }
        const delBtn = e.target.closest('[data-dd-del]');
        if (delBtn) {
          const idx = Number(delBtn.getAttribute('data-dd-del'));
          if (idx >= 0 && idx < dropdownDraftItems.length) {
            dropdownDraftItems.splice(idx, 1);
            renderDropdownDraftList();
          }
        }
      });
    }
  }

  function loadDropdownDraftForColumn(optionsList) {
    mountVisualDropdownEditor();
    const arr = Array.isArray(optionsList) ? optionsList : [];
    dropdownDraftItems = arr.map((opt, idx) => ({
      id: `dd_init_${idx}`,
      orig: String(opt),
      text: String(opt)
    }));
    renderDropdownDraftList();
  }

  function getDropdownDraftPayload() {
    const options = [];
    const seen = new Set();
    const renameMap = new Map();
    dropdownDraftItems.forEach((item) => {
      const t = String(item.text ?? '').trim();
      if (!t) return;
      if (!seen.has(t)) {
        seen.add(t);
        options.push(t);
      }
      if (item.orig && item.orig !== t) {
        renameMap.set(item.orig, t);
      }
    });
    const syncChk = document.getElementById('attr-dd-sync-rename');
    return {
      options,
      renameMap,
      syncExistingRows: Boolean(syncChk && syncChk.checked)
    };
  }

  function renderDropdownDraftList() {
    const listEl = document.getElementById('attr-dd-items-list');
    if (!listEl) return;
    if (!dropdownDraftItems.length) {
      listEl.innerHTML = `<div class="attr-dd-empty">No options yet.</div>`;
      return;
    }
    listEl.innerHTML = dropdownDraftItems.map((item, idx) => `
      <div class="attr-dd-item">
        <span class="attr-dd-idx tabular-stat">${idx + 1}</span>
        <input type="text" class="attr-sp-input attr-dd-item-inp" data-dd-edit="${idx}" value="${escHtml(item.text)}" aria-label="Option ${idx + 1}">
        <button type="button" class="attr-mini-icon-btn" data-dd-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="Move up" aria-label="Move option up">↑</button>
        <button type="button" class="attr-mini-icon-btn" data-dd-dn="${idx}" ${idx === dropdownDraftItems.length - 1 ? 'disabled' : ''} title="Move down" aria-label="Move option down">↓</button>
        <button type="button" class="attr-mini-icon-btn is-danger" data-dd-del="${idx}" title="Remove" aria-label="Remove option">×</button>
      </div>
    `).join('');
  }

  // --------------------------------------------------------------------------
  // Interactive Previews & Apply Handlers
  // --------------------------------------------------------------------------
  function readCleanupOptsFromDom() {
    return {
      trim: Boolean((document.getElementById('attr-clean-trim') || {}).checked),
      collapseSpaces: Boolean((document.getElementById('attr-clean-collapse') || {}).checked),
      stripControl: Boolean((document.getElementById('attr-clean-ctrl') || {}).checked),
      cp874Clean: Boolean((document.getElementById('attr-clean-cp874') || {}).checked),
      stripSuffixes: (document.getElementById('attr-clean-suffix') || {}).value || '',
      stripPrefixes: (document.getElementById('attr-clean-prefix') || {}).value || '',
      findText: (document.getElementById('attr-clean-find') || {}).value || '',
      replaceText: (document.getElementById('attr-clean-replace') || {}).value || '',
      caseSensitive: Boolean((document.getElementById('attr-clean-casesens') || {}).checked),
      letterCase: (document.getElementById('attr-clean-case') || {}).value || 'none',
      emptyMode: (document.getElementById('attr-clean-empty') || {}).value || 'keep'
    };
  }

  function resolveCleanupTargetColumns(lyr, keys) {
    const br = getBridge();
    const selVal = (document.getElementById('attr-clean-col') || {}).value || '';
    if (selVal === '__all_text__') {
      return keys.filter((k) => {
        const sch = br.getFieldSchema(lyr, k);
        return !sch || sch.type === 'text' || sch.type === 'dropdown';
      });
    }
    return selVal && keys.includes(selVal) ? [selVal] : (keys[0] ? [keys[0]] : []);
  }

  function updateCleanupPreview() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    const prevEl = document.getElementById('attr-clean-preview');
    const warnEl = document.getElementById('attr-clean-warnings');
    if (!br || !lyr || !prevEl) return;

    const { keys } = br.getComputedRows(lyr);
    const cols = resolveCleanupTargetColumns(lyr, keys);
    const scope = (document.getElementById('attr-clean-scope') || {}).value || 'all';
    const feats = br.getScopeFeatures(lyr, scope);
    if (!cols.length || !feats.length) {
      prevEl.innerHTML = `<span class="attr-preview-muted">No rows in scope.</span>`;
      if (warnEl) warnEl.innerHTML = '';
      return;
    }

    const opts = readCleanupOptsFromDom();
    let changedCells = 0;
    const sampleDiffs = [];
    const afterVals = [];

    for (let r = 0; r < feats.length; r++) {
      const p = feats[r].properties || {};
      for (let c = 0; c < cols.length; c++) {
        const col = cols[c];
        const before = Object.prototype.hasOwnProperty.call(p, col) ? p[col] : '';
        const after = cleanSingleTextValue(before, opts);
        afterVals.push(after);
        if (before !== after) {
          changedCells++;
          if (sampleDiffs.length < 6) {
            sampleDiffs.push({ row: r + 1, col, before, after });
          }
        }
      }
    }

    if (warnEl) {
      const rep = validateBatchValues(afterVals, 'text');
      warnEl.innerHTML = renderValidationWarningHtml(rep);
    }

    if (changedCells === 0) {
      prevEl.innerHTML = `<span class="attr-preview-muted">Preview (${feats.length} rows): No changes.</span>`;
      return;
    }

    const rowsHtml = sampleDiffs.map((d) =>
      `<tr><td class="tabular-stat">#${d.row}</td><td>${renderDisplayCellBadge(d.before)}</td><td>→</td><td><strong>${renderDisplayCellBadge(d.after)}</strong></td></tr>`
    ).join('');

    prevEl.innerHTML = `
      <div class="attr-preview-stack">
        <span class="attr-preview-head">Preview · ${changedCells} cell(s) changed</span>
        <table class="attr-preview-table">
          <thead><tr><th>#</th><th>Before</th><th></th><th>After</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
  }

  function applyCleanupAction() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    if (!br || !lyr) return;
    const { keys } = br.getComputedRows(lyr);
    const cols = resolveCleanupTargetColumns(lyr, keys);
    const scope = (document.getElementById('attr-clean-scope') || {}).value || 'all';
    const feats = br.getScopeFeatures(lyr, scope);
    if (!cols.length || !feats.length) {
      br.showStatus('No rows in selected scope.', true);
      return;
    }
    const opts = readCleanupOptsFromDom();
    br.pushUndo(lyr);
    const nowIso = new Date().toISOString();
    let changed = 0;
    feats.forEach((f) => {
      if (!f.properties) f.properties = {};
      cols.forEach((col) => {
        const before = Object.prototype.hasOwnProperty.call(f.properties, col) ? f.properties[col] : '';
        const after = cleanSingleTextValue(before, opts);
        if (before !== after) {
          f.properties[col] = after;
          f.properties.updated = nowIso;
          changed++;
        }
      });
    });
    br.commitAndRefresh(`Cleaned ${changed} cell(s) across ${feats.length} row(s).`);
    updateCleanupPreview();
  }

  // --- Split UI ---
  function readSplitConfigFromDom(lyr, keys) {
    const srcCol = (document.getElementById('attr-split-src') || {}).value || keys[0] || '';
    const mode = (document.getElementById('attr-split-mode') || {}).value || 'delimiter';
    const delimiterPreset = (document.getElementById('attr-split-delim') || {}).value || '_';
    const customDelimiter = (document.getElementById('attr-split-custom-delim') || {}).value || '';
    const colCount = Math.max(2, Math.min(16, Number((document.getElementById('attr-split-count') || {}).value) || 2));
    const overflowMode = (document.getElementById('attr-split-overflow') || {}).value || 'remainder';
    const positionSubMode = (document.getElementById('attr-split-pos-submode') || {}).value || 'ranges';
    const positionSpec = (document.getElementById('attr-split-pos-spec') || {}).value || '';
    const keepSource = Boolean((document.getElementById('attr-split-keep') || {}).checked);
    const emptyAsNull = Boolean((document.getElementById('attr-split-empty-null') || {}).checked);
    const targetType = (document.getElementById('attr-split-type') || {}).value || 'text';
    const parsedPositions = mode === 'position' ? parsePositionSpec(positionSpec, positionSubMode) : null;
    const effectiveCount = mode === 'position' ? Math.max(1, parsedPositions.length) : colCount;
    const existingForAuto = keepSource ? keys : keys.filter((k) => k !== srcCol);
    const targetNames = buildAutoSplitColNames(srcCol, effectiveCount, existingForAuto, splitCustomNames);

    return {
      srcCol, mode, delimiterPreset, customDelimiter, colCount, overflowMode,
      positionSubMode, positionSpec, parsedPositions, effectiveCount,
      keepSource, emptyAsNull, targetType, targetNames
    };
  }

  function syncSplitNameInputs(cfg) {
    const row = document.getElementById('attr-split-names-row');
    if (!row) return;
    const count = cfg.effectiveCount;
    while (splitCustomNames.length < count) splitCustomNames.push('');
    const existingInputs = row.querySelectorAll('input[data-split-name-idx]');
    if (existingInputs.length === count) {
      existingInputs.forEach((inp, idx) => {
        if (!splitCustomNames[idx] && document.activeElement !== inp) {
          inp.placeholder = cfg.targetNames[idx];
        }
      });
      return;
    }
    row.innerHTML = cfg.targetNames.map((nm, idx) =>
      `<input type="text" class="attr-sp-input" data-split-name-idx="${idx}" value="${escHtml(splitCustomNames[idx] || '')}" placeholder="${escHtml(nm)}" aria-label="Output column ${idx + 1}">`
    ).join('');
  }

  function updateSplitPreview() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    const prevEl = document.getElementById('attr-split-preview');
    const warnEl = document.getElementById('attr-split-warnings');
    if (!br || !lyr || !prevEl) return;

    const { keys } = br.getComputedRows(lyr);
    const mode = (document.getElementById('attr-split-mode') || {}).value || 'delimiter';
    const delimPreset = (document.getElementById('attr-split-delim') || {}).value || '_';
    document.getElementById('attr-split-delim-wrap').classList.toggle('hidden', mode !== 'delimiter');
    document.getElementById('attr-split-count-wrap').classList.toggle('hidden', mode !== 'delimiter');
    document.getElementById('attr-split-pos-wrap').classList.toggle('hidden', mode !== 'position');
    document.getElementById('attr-split-custom-delim').classList.toggle('hidden', delimPreset !== 'custom');

    try {
      const cfg = readSplitConfigFromDom(lyr, keys);
      syncSplitNameInputs(cfg);

      const scope = (document.getElementById('attr-split-scope') || {}).value || 'all';
      const feats = br.getScopeFeatures(lyr, scope);
      if (!feats.length || !cfg.srcCol) {
        prevEl.innerHTML = `<span class="attr-preview-muted">No rows in scope.</span>`;
        if (warnEl) warnEl.innerHTML = '';
        return;
      }

      const existingCheck = cfg.keepSource ? keys : keys.filter((k) => k !== cfg.srcCol);
      const seenNew = new Set();
      const nameWarnings = [];
      for (let i = 0; i < cfg.targetNames.length; i++) {
        const nm = cfg.targetNames[i];
        const vRes = validateColumnName(nm, existingCheck);
        if (!vRes.ok) throw new Error(vRes.error);
        if (seenNew.has(nm.toLowerCase())) throw new Error(`Duplicate name "${nm}".`);
        seenNew.add(nm.toLowerCase());
        vRes.warnings.forEach((w) => { if (!nameWarnings.includes(w)) nameWarnings.push(w); });
      }
      if (warnEl) {
        warnEl.innerHTML = nameWarnings.map((w) => `<div class="attr-warn-banner is-info">${escHtml(w)}</div>`).join('');
      }

      const sampleFeats = feats.slice(0, 6);
      const thCols = cfg.targetNames.map((n) => `<th>${escHtml(n)}</th>`).join('');
      const trRows = sampleFeats.map((f, idx) => {
        const raw = f.properties ? f.properties[cfg.srcCol] : null;
        const parts = splitSingleValue(raw, cfg);
        const tds = parts.map((p) => `<td><strong>${renderDisplayCellBadge(p)}</strong></td>`).join('');
        return `<tr><td class="tabular-stat">#${idx + 1}</td>${tds}</tr>`;
      }).join('');

      prevEl.innerHTML = `
        <div class="attr-preview-stack">
          <span class="attr-preview-head">Preview (${feats.length} rows → ${cfg.targetNames.length} cols)</span>
          <table class="attr-preview-table">
            <thead><tr><th>#</th>${thCols}</tr></thead>
            <tbody>${trRows}</tbody>
          </table>
        </div>`;
    } catch (err) {
      prevEl.innerHTML = `<span style="color:var(--ui-danger);font-weight:600;">${escHtml(err.message)}</span>`;
    }
  }

  function applySplitAction() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    if (!br || !lyr) return;
    const { allFeats, keys } = br.getComputedRows(lyr);
    try {
      const cfg = readSplitConfigFromDom(lyr, keys);
      const scope = (document.getElementById('attr-split-scope') || {}).value || 'all';
      const targetFeats = br.getScopeFeatures(lyr, scope);
      if (!targetFeats.length) {
        br.showStatus('No rows in selected scope.', true);
        return;
      }

      const existingCheck = cfg.keepSource ? keys : keys.filter((k) => k !== cfg.srcCol);
      const seenNew = new Set();
      cfg.targetNames.forEach((nm) => {
        const vRes = validateColumnName(nm, existingCheck);
        if (!vRes.ok) throw new Error(vRes.error);
        if (seenNew.has(nm.toLowerCase())) throw new Error(`Duplicate name "${nm}".`);
        seenNew.add(nm.toLowerCase());
      });

      const targetSet = new Set(targetFeats);
      br.pushUndo(lyr);
      const nowIso = new Date().toISOString();

      allFeats.forEach((f) => {
        if (!f.properties) f.properties = {};
        if (targetSet.has(f)) {
          const parts = splitSingleValue(f.properties[cfg.srcCol], cfg);
          cfg.targetNames.forEach((nm, idx) => {
            f.properties[nm] = parts[idx];
          });
          if (!cfg.keepSource) delete f.properties[cfg.srcCol];
          f.properties.updated = nowIso;
        } else {
          cfg.targetNames.forEach((nm) => {
            if (!Object.prototype.hasOwnProperty.call(f.properties, nm)) {
              f.properties[nm] = null;
            }
          });
          if (!cfg.keepSource) delete f.properties[cfg.srcCol];
        }
      });

      cfg.targetNames.forEach((nm) => {
        const colType = cfg.targetType === 'auto' ? br.inferFieldType(targetFeats, nm) : 'text';
        br.setFieldSchema(lyr, nm, colType);
        if (colType !== 'text') {
          const sch = br.getFieldSchema(lyr, nm);
          targetFeats.forEach((f) => {
            f.properties[nm] = br.coerceFieldValue(f.properties[nm], sch);
          });
        }
      });

      const nextOrder = [...keys];
      const srcIdx = nextOrder.indexOf(cfg.srcCol);
      if (srcIdx >= 0) {
        if (cfg.keepSource) nextOrder.splice(srcIdx + 1, 0, ...cfg.targetNames);
        else nextOrder.splice(srcIdx, 1, ...cfg.targetNames);
        lyr._columnOrder = nextOrder;
      }
      if (!cfg.keepSource && lyr.fieldSchema) {
        delete lyr.fieldSchema[cfg.srcCol];
      }

      splitCustomNames = [];
      br.commitAndRefresh(`Split "${cfg.srcCol}" into ${cfg.targetNames.join(', ')}.`);
      syncToolDropdowns(lyr);
      updateSplitPreview();
    } catch (err) {
      br.showStatus(err.message, true);
    }
  }

  // --- Merge UI ---
  function renderMergeColumnsPicker(keys) {
    mergeOrderedCols = mergeOrderedCols.filter((k) => keys.includes(k));
    if (mergeOrderedCols.length === 0 && keys.length >= 2) {
      mergeOrderedCols = [keys[0], keys[1]];
    }
    const chipsEl = document.getElementById('attr-merge-avail-chips');
    const orderEl = document.getElementById('attr-merge-order-list');
    if (chipsEl) {
      chipsEl.innerHTML = keys.map((k) => {
        const ordIdx = mergeOrderedCols.indexOf(k);
        const active = ordIdx >= 0;
        return `<button type="button" class="calc-chip ${active ? 'is-preset-active' : ''}" data-merge-toggle="${escHtml(k)}">${active ? `${ordIdx + 1}. ` : '+ '}${escHtml(k)}</button>`;
      }).join('');
    }
    if (orderEl) {
      if (!mergeOrderedCols.length) {
        orderEl.innerHTML = `<div class="attr-dd-empty">Select 2+ columns above.</div>`;
      } else {
        orderEl.innerHTML = mergeOrderedCols.map((k, idx) => `
          <span class="attr-order-pill">
            <strong class="tabular-stat">${idx + 1}.</strong> ${escHtml(k)}
            <button type="button" class="attr-mini-icon-btn" data-merge-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="Move up">↑</button>
            <button type="button" class="attr-mini-icon-btn" data-merge-dn="${idx}" ${idx === mergeOrderedCols.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
            <button type="button" class="attr-mini-icon-btn is-danger" data-merge-rm="${idx}" title="Remove">×</button>
          </span>
        `).join('');
      }
    }
  }

  function readMergeConfigFromDom(keys) {
    const delimSel = (document.getElementById('attr-merge-delim') || {}).value ?? '_';
    const delimiter = delimSel === 'custom'
      ? ((document.getElementById('attr-merge-custom-delim') || {}).value ?? '')
      : delimSel;
    const targetMode = (document.getElementById('attr-merge-target') || {}).value || '__new__';
    const isNew = targetMode === '__new__';
    const colName = isNew
      ? ((document.getElementById('attr-merge-new-name') || {}).value || '').trim()
      : targetMode;
    const targetType = isNew
      ? ((document.getElementById('attr-merge-new-type') || {}).value || 'text')
      : 'existing';
    const skipEmpty = Boolean((document.getElementById('attr-merge-skip-empty') || {}).checked);
    const trimParts = Boolean((document.getElementById('attr-merge-trim') || {}).checked);
    const keepSources = Boolean((document.getElementById('attr-merge-keep-src') || {}).checked);
    return {
      sourceCols: mergeOrderedCols.filter((k) => keys.includes(k)),
      delimiter,
      isNew,
      colName,
      targetType,
      skipEmpty,
      trimParts,
      keepSources
    };
  }

  function updateMergePreview() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    const prevEl = document.getElementById('attr-merge-preview');
    const warnEl = document.getElementById('attr-merge-warnings');
    if (!br || !lyr || !prevEl) return;

    const delimSel = (document.getElementById('attr-merge-delim') || {}).value ?? '_';
    document.getElementById('attr-merge-custom-delim').classList.toggle('hidden', delimSel !== 'custom');
    const targetMode = (document.getElementById('attr-merge-target') || {}).value || '__new__';
    document.getElementById('attr-merge-new-row').classList.toggle('hidden', targetMode !== '__new__');

    const { keys } = br.getComputedRows(lyr);
    const cfg = readMergeConfigFromDom(keys);
    const scope = (document.getElementById('attr-merge-scope') || {}).value || 'all';
    const feats = br.getScopeFeatures(lyr, scope);

    if (cfg.sourceCols.length < 2) {
      prevEl.innerHTML = `<span class="attr-preview-muted">Select at least 2 columns.</span>`;
      if (warnEl) warnEl.innerHTML = '';
      return;
    }
    if (!feats.length) {
      prevEl.innerHTML = `<span class="attr-preview-muted">No rows in scope.</span>`;
      if (warnEl) warnEl.innerHTML = '';
      return;
    }

    const effType = cfg.isNew ? cfg.targetType : br.getFieldSchema(lyr, cfg.colName).type;
    const allComputed = feats.map((f) => mergeRowValues(f.properties || {}, cfg.sourceCols, {
      delimiter: cfg.delimiter,
      skipEmpty: cfg.skipEmpty,
      trimParts: cfg.trimParts,
      targetType: effType
    }));

    if (warnEl) {
      const rep = validateBatchValues(allComputed, effType);
      let nameHtml = '';
      if (cfg.isNew && cfg.colName) {
        const checkKeys = cfg.keepSources ? keys : keys.filter((k) => !cfg.sourceCols.includes(k));
        const vRes = validateColumnName(cfg.colName, checkKeys);
        if (!vRes.ok) nameHtml = `<div class="attr-warn-banner is-warn">${escHtml(vRes.error)}</div>`;
        else nameHtml = vRes.warnings.map((w) => `<div class="attr-warn-banner is-info">${escHtml(w)}</div>`).join('');
      }
      warnEl.innerHTML = nameHtml + renderValidationWarningHtml(rep);
    }

    const samples = feats.slice(0, 6).map((_, idx) =>
      `<tr><td class="tabular-stat">#${idx + 1}</td><td><strong>${renderDisplayCellBadge(allComputed[idx])}</strong></td></tr>`
    ).join('');

    prevEl.innerHTML = `
      <div class="attr-preview-stack">
        <span class="attr-preview-head">Preview (${feats.length} rows · ${escHtml(effType.toUpperCase())})</span>
        <table class="attr-preview-table">
          <thead><tr><th>#</th><th>${escHtml(cfg.colName || 'Result')}</th></tr></thead>
          <tbody>${samples}</tbody>
        </table>
      </div>`;
  }

  function applyMergeAction() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    if (!br || !lyr) return;
    const { allFeats, keys } = br.getComputedRows(lyr);
    const cfg = readMergeConfigFromDom(keys);
    if (cfg.sourceCols.length < 2) {
      br.showStatus('Select at least 2 columns to merge.', true);
      return;
    }
    if (!cfg.colName) {
      br.showStatus('Enter a target column name.', true);
      const inp = document.getElementById('attr-merge-new-name');
      if (inp) inp.focus();
      return;
    }
    if (cfg.isNew) {
      const checkKeys = cfg.keepSources ? keys : keys.filter((k) => !cfg.sourceCols.includes(k));
      const vRes = validateColumnName(cfg.colName, checkKeys);
      if (!vRes.ok) {
        br.showStatus(vRes.error, true);
        return;
      }
    }

    const scope = (document.getElementById('attr-merge-scope') || {}).value || 'all';
    const targetFeats = br.getScopeFeatures(lyr, scope);
    if (!targetFeats.length) {
      br.showStatus('No rows in selected scope.', true);
      return;
    }

    const effType = cfg.isNew ? cfg.targetType : br.getFieldSchema(lyr, cfg.colName).type;
    const targetSet = new Set(targetFeats);
    br.pushUndo(lyr);
    const nowIso = new Date().toISOString();

    if (cfg.isNew) {
      br.setFieldSchema(lyr, cfg.colName, effType);
    }

    allFeats.forEach((f) => {
      if (!f.properties) f.properties = {};
      if (targetSet.has(f)) {
        f.properties[cfg.colName] = mergeRowValues(f.properties, cfg.sourceCols, {
          delimiter: cfg.delimiter,
          skipEmpty: cfg.skipEmpty,
          trimParts: cfg.trimParts,
          targetType: effType
        });
        f.properties.updated = nowIso;
      } else if (cfg.isNew && !Object.prototype.hasOwnProperty.call(f.properties, cfg.colName)) {
        f.properties[cfg.colName] = null;
      }
      if (!cfg.keepSources) {
        cfg.sourceCols.forEach((sc) => {
          if (sc !== cfg.colName) delete f.properties[sc];
        });
      }
    });

    if (!cfg.keepSources && lyr.fieldSchema) {
      cfg.sourceCols.forEach((sc) => {
        if (sc !== cfg.colName) delete lyr.fieldSchema[sc];
      });
    }

    br.commitAndRefresh(`Merged ${cfg.sourceCols.length} columns into "${cfg.colName}".`);
    syncToolDropdowns(lyr);
    updateMergePreview();
  }

  // --- Utilities UI ---
  function updateFillSeriesPreview() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    const prevEl = document.getElementById('attr-fill-preview');
    if (!br || !lyr || !prevEl) return;
    const mode = (document.getElementById('attr-fill-mode') || {}).value || 'series';
    document.getElementById('attr-series-inputs').classList.toggle('hidden', mode !== 'series');
    document.getElementById('attr-const-inputs').classList.toggle('hidden', mode !== 'constant');

    const scope = (document.getElementById('attr-util-scope') || {}).value || 'all';
    const feats = br.getScopeFeatures(lyr, scope);

    if (mode === 'series') {
      const sample = generateAutoSeriesValues(Math.min(4, Math.max(3, feats.length)), {
        prefix: (document.getElementById('attr-series-prefix') || {}).value || '',
        suffix: (document.getElementById('attr-series-suffix') || {}).value || '',
        start: (document.getElementById('attr-series-start') || {}).value,
        step: (document.getElementById('attr-series-step') || {}).value,
        padDigits: (document.getElementById('attr-series-pad') || {}).value
      });
      prevEl.innerHTML = `<span class="attr-preview-head">Preview (${feats.length} rows):</span> ` +
        sample.map((v) => `<code>${escHtml(String(v))}</code>`).join(' → ') +
        (feats.length > sample.length ? ' …' : '');
    } else if (mode === 'fill_down') {
      const bounds = br.getSelectionBounds();
      if (bounds && bounds.r2 > bounds.r1) {
        prevEl.innerHTML = `<span>Selected range: <strong>${bounds.r2 - bounds.r1 + 1} × ${bounds.c2 - bounds.c1 + 1}</strong> cells</span>`;
      } else {
        prevEl.innerHTML = `<span>Copy Row 1 down across <strong>${feats.length}</strong> row(s)</span>`;
      }
    } else if (mode === 'set_null') {
      prevEl.innerHTML = `<span>Set <span class="cell-null-pill">NULL</span> on <strong>${feats.length}</strong> row(s)</span>`;
    } else if (mode === 'set_empty') {
      prevEl.innerHTML = `<span>Set <code>""</code> on <strong>${feats.length}</strong> row(s)</span>`;
    } else {
      const val = (document.getElementById('attr-fill-const-val') || {}).value || '';
      prevEl.innerHTML = `<span>Set <strong>"${escHtml(val)}"</strong> on <strong>${feats.length}</strong> row(s)</span>`;
    }
  }

  function applyFillSeriesAction() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    if (!br || !lyr) return;
    const mode = (document.getElementById('attr-fill-mode') || {}).value || 'series';
    const col = (document.getElementById('attr-fill-col') || {}).value || '';
    const scope = (document.getElementById('attr-util-scope') || {}).value || 'all';
    const feats = br.getScopeFeatures(lyr, scope);

    if (mode === 'fill_down') {
      const bounds = br.getSelectionBounds();
      const { displayFeats, keys } = br.getComputedRows(lyr);
      if (bounds && bounds.r2 > bounds.r1 && displayFeats.length) {
        br.pushUndo(lyr);
        const nowIso = new Date().toISOString();
        let count = 0;
        for (let c = bounds.c1; c <= bounds.c2; c++) {
          const k = keys[c];
          if (!k) continue;
          const topFeat = displayFeats[bounds.r1];
          const topVal = topFeat && topFeat.properties ? topFeat.properties[k] : null;
          for (let r = bounds.r1 + 1; r <= bounds.r2; r++) {
            const f = displayFeats[r];
            if (!f) continue;
            if (!f.properties) f.properties = {};
            f.properties[k] = topVal === undefined ? '' : topVal;
            f.properties.updated = nowIso;
            count++;
          }
        }
        br.commitAndRefresh(`Filled down ${count} cell(s).`);
        return;
      }
    }

    if (!col || !feats.length) {
      br.showStatus('No target column or rows.', true);
      return;
    }

    const sch = br.getFieldSchema(lyr, col);
    br.pushUndo(lyr);
    const nowIso = new Date().toISOString();

    if (mode === 'series') {
      const vals = generateAutoSeriesValues(feats.length, {
        prefix: (document.getElementById('attr-series-prefix') || {}).value || '',
        suffix: (document.getElementById('attr-series-suffix') || {}).value || '',
        start: (document.getElementById('attr-series-start') || {}).value,
        step: (document.getElementById('attr-series-step') || {}).value,
        padDigits: (document.getElementById('attr-series-pad') || {}).value
      });
      feats.forEach((f, idx) => {
        if (!f.properties) f.properties = {};
        f.properties[col] = br.coerceFieldValue(vals[idx], sch);
        f.properties.updated = nowIso;
      });
      br.commitAndRefresh(`Filled series in "${col}" (${feats.length} rows).`);
    } else if (mode === 'fill_down') {
      const firstVal = feats[0].properties ? feats[0].properties[col] : null;
      feats.slice(1).forEach((f) => {
        if (!f.properties) f.properties = {};
        f.properties[col] = firstVal === undefined ? '' : firstVal;
        f.properties.updated = nowIso;
      });
      br.commitAndRefresh(`Filled down "${col}" (${Math.max(0, feats.length - 1)} rows).`);
    } else if (mode === 'set_null') {
      feats.forEach((f) => {
        if (!f.properties) f.properties = {};
        f.properties[col] = null;
        f.properties.updated = nowIso;
      });
      br.commitAndRefresh(`Set NULL in "${col}" (${feats.length} rows).`);
    } else if (mode === 'set_empty') {
      const val = (sch.type === 'integer' || sch.type === 'float' || sch.type === 'date') ? null : '';
      feats.forEach((f) => {
        if (!f.properties) f.properties = {};
        f.properties[col] = val;
        f.properties.updated = nowIso;
      });
      br.commitAndRefresh(`Cleared "${col}" (${feats.length} rows).`);
    } else {
      const rawConst = (document.getElementById('attr-fill-const-val') || {}).value ?? '';
      const coerced = br.coerceFieldValue(rawConst, sch);
      feats.forEach((f) => {
        if (!f.properties) f.properties = {};
        f.properties[col] = coerced;
        f.properties.updated = nowIso;
      });
      br.commitAndRefresh(`Updated "${col}" (${feats.length} rows).`);
    }
  }

  function renderQuickStatsPane() {
    const br = getBridge();
    const lyr = br && br.getLayer();
    const box = document.getElementById('attr-stats-box');
    const col = (document.getElementById('attr-stats-col') || {}).value || '';
    if (!br || !lyr || !box || !col) return;

    const scope = (document.getElementById('attr-util-scope') || {}).value || 'all';
    const feats = br.getScopeFeatures(lyr, scope);
    const st = computeColumnQuickStats(feats, col);

    const numHtml = st.numCount > 0
      ? `<div class="attr-stat-kv"><span>Sum</span><strong>${st.sum.toLocaleString('en-US', { maximumFractionDigits: 4 })}</strong></div>
         <div class="attr-stat-kv"><span>Avg</span><strong>${st.avg.toLocaleString('en-US', { maximumFractionDigits: 4 })}</strong></div>
         <div class="attr-stat-kv"><span>Min</span><strong>${st.min.toLocaleString('en-US', { maximumFractionDigits: 4 })}</strong></div>
         <div class="attr-stat-kv"><span>Max</span><strong>${st.max.toLocaleString('en-US', { maximumFractionDigits: 4 })}</strong></div>`
      : '';

    const topChips = st.topValues.map((tv) =>
      `<button type="button" class="calc-chip" data-stat-pick-val="${escHtml(tv.value)}" title="Check matching rows">${escHtml(tv.value)} <span class="tabular-stat" style="opacity:0.7;">(${tv.count})</span></button>`
    ).join('');

    box.innerHTML = `
      <div class="attr-preview-stack">
        <div class="attr-stats-grid">
          <div class="attr-stat-kv"><span>Rows</span><strong>${st.totalRows}</strong></div>
          <div class="attr-stat-kv"><span>Populated</span><strong>${st.nonEmptyCount}</strong></div>
          <div class="attr-stat-kv"><span>NULL</span><strong>${st.nullCount}</strong></div>
          <div class="attr-stat-kv"><span>Empty ""</span><strong>${st.emptyStrCount}</strong></div>
          <div class="attr-stat-kv"><span>Unique</span><strong>${st.uniqueCount}</strong></div>
          <div class="attr-stat-kv"><span>Duplicates</span><strong>${st.duplicateRowCount}</strong></div>
          ${numHtml}
        </div>
        ${topChips ? `<div class="calc-chip-row" style="padding-top:4px;">${topChips}</div>` : ''}
      </div>`;
  }

  function syncToolDropdowns(lyr) {
    mountSubpanelsIfNeeded();
    const br = getBridge();
    if (!br || !lyr || typeof document === 'undefined') return;
    const { keys } = br.getComputedRows(lyr);

    ['attr-clean-scope', 'attr-split-scope', 'attr-merge-scope', 'attr-util-scope'].forEach((id) => {
      buildScopeOptionsHtml(lyr, document.getElementById(id));
    });

    const fillSelect = (id, includeAllText) => {
      const el = document.getElementById(id);
      if (!el) return;
      const prev = el.value;
      const head = includeAllText ? `<option value="__all_text__">All Text Columns</option>` : '';
      el.innerHTML = head + keys.map((k) => `<option value="${escHtml(k)}">${escHtml(k)}</option>`).join('');
      if (prev && (prev === '__all_text__' || keys.includes(prev))) el.value = prev;
      else if (keys.length) el.value = keys[0];
    };

    fillSelect('attr-clean-col', true);
    fillSelect('attr-split-src', false);
    fillSelect('attr-fill-col', false);
    fillSelect('attr-ren-src', false);
    fillSelect('attr-audit-col', false);
    fillSelect('attr-stats-col', false);

    const mergeTarget = document.getElementById('attr-merge-target');
    if (mergeTarget) {
      const prev = mergeTarget.value || '__new__';
      mergeTarget.innerHTML = `<option value="__new__">+ New Column...</option>` +
        keys.map((k) => `<option value="${escHtml(k)}">Overwrite: ${escHtml(k)}</option>`).join('');
      mergeTarget.value = (prev === '__new__' || keys.includes(prev)) ? prev : '__new__';
      document.getElementById('attr-merge-new-row').classList.toggle('hidden', mergeTarget.value !== '__new__');
    }

    renderMergeColumnsPicker(keys);
  }

  function refreshActiveSubpanelPreview() {
    if (!uiMounted || typeof document === 'undefined') return;
    const isOpen = (id) => {
      const el = document.getElementById(id);
      return Boolean(el && !el.classList.contains('hidden'));
    };
    if (isOpen('attr-cleanup-panel')) updateCleanupPreview();
    if (isOpen('attr-split-panel')) updateSplitPreview();
    if (isOpen('attr-merge-panel')) updateMergePreview();
    if (isOpen('attr-utils-panel')) {
      if (activeUtilityTab === 'fill') updateFillSeriesPreview();
      if (activeUtilityTab === 'stats') renderQuickStatsPane();
    }
  }

  function openSubpanel(panelId, opts) {
    mountSubpanelsIfNeeded();
    const br = getBridge();
    const lyr = br && br.getLayer();
    if (!br || !lyr) return;
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const willOpen = (opts && opts.forceOpen) ? true : panel.classList.contains('hidden');
    br.closeAllSubpanels(willOpen ? panelId : null);
    panel.classList.toggle('hidden', !willOpen);
    br.closeAllSubpanels(willOpen ? panelId : null);
    if (willOpen) {
      syncToolDropdowns(lyr);
      if (opts && opts.utilTab) switchUtilityTab(opts.utilTab);
      if (opts && opts.column) {
        ['attr-clean-col', 'attr-split-src', 'attr-fill-col', 'attr-ren-src', 'attr-audit-col', 'attr-stats-col'].forEach((id) => {
          const el = document.getElementById(id);
          if (el && Array.from(el.options).some((o) => o.value === opts.column)) el.value = opts.column;
        });
      }
      refreshActiveSubpanelPreview();
    }
  }

  function switchUtilityTab(tabName) {
    activeUtilityTab = tabName || 'fill';
    document.querySelectorAll('[data-util-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-util-tab') === activeUtilityTab);
    });
    ['fill', 'column', 'audit', 'stats'].forEach((t) => {
      const pane = document.getElementById(`attr-util-pane-${t}`);
      if (pane) pane.classList.toggle('hidden', t !== activeUtilityTab);
    });
    if (activeUtilityTab === 'fill') updateFillSeriesPreview();
    if (activeUtilityTab === 'stats') renderQuickStatsPane();
    if (activeUtilityTab === 'column') {
      const src = document.getElementById('attr-ren-src');
      const inp = document.getElementById('attr-ren-new');
      if (src && inp) inp.value = src.value || '';
    }
  }

  function bindSubpanelEvents() {
    const host = document.getElementById('attr-tools-subpanels-host');
    if (!host) return;

    host.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-subpanel]');
      if (closeBtn) {
        const br = getBridge();
        if (br) br.closeAllSubpanels(null);
        return;
      }
      const sufChip = e.target.closest('[data-clean-suf-chip]');
      if (sufChip) {
        const inp = document.getElementById('attr-clean-suffix');
        if (inp) {
          inp.value = sufChip.getAttribute('data-clean-suf-chip');
          updateCleanupPreview();
        }
        return;
      }
      const mergeToggle = e.target.closest('[data-merge-toggle]');
      if (mergeToggle) {
        const k = mergeToggle.getAttribute('data-merge-toggle');
        const idx = mergeOrderedCols.indexOf(k);
        if (idx >= 0) mergeOrderedCols.splice(idx, 1);
        else mergeOrderedCols.push(k);
        const br = getBridge();
        const lyr = br && br.getLayer();
        if (lyr) renderMergeColumnsPicker(br.getComputedRows(lyr).keys);
        updateMergePreview();
        return;
      }
      const mUp = e.target.closest('[data-merge-up]');
      if (mUp) {
        const idx = Number(mUp.getAttribute('data-merge-up'));
        if (idx > 0) {
          [mergeOrderedCols[idx - 1], mergeOrderedCols[idx]] = [mergeOrderedCols[idx], mergeOrderedCols[idx - 1]];
          const br = getBridge();
          if (br && br.getLayer()) renderMergeColumnsPicker(br.getComputedRows(br.getLayer()).keys);
          updateMergePreview();
        }
        return;
      }
      const mDn = e.target.closest('[data-merge-dn]');
      if (mDn) {
        const idx = Number(mDn.getAttribute('data-merge-dn'));
        if (idx >= 0 && idx < mergeOrderedCols.length - 1) {
          [mergeOrderedCols[idx + 1], mergeOrderedCols[idx]] = [mergeOrderedCols[idx], mergeOrderedCols[idx + 1]];
          const br = getBridge();
          if (br && br.getLayer()) renderMergeColumnsPicker(br.getComputedRows(br.getLayer()).keys);
          updateMergePreview();
        }
        return;
      }
      const mRm = e.target.closest('[data-merge-rm]');
      if (mRm) {
        const idx = Number(mRm.getAttribute('data-merge-rm'));
        mergeOrderedCols.splice(idx, 1);
        const br = getBridge();
        if (br && br.getLayer()) renderMergeColumnsPicker(br.getComputedRows(br.getLayer()).keys);
        updateMergePreview();
        return;
      }
      const utilTab = e.target.closest('[data-util-tab]');
      if (utilTab) {
        switchUtilityTab(utilTab.getAttribute('data-util-tab'));
        return;
      }
      const statPick = e.target.closest('[data-stat-pick-val]');
      if (statPick) {
        const targetVal = statPick.getAttribute('data-stat-pick-val');
        const col = (document.getElementById('attr-stats-col') || {}).value;
        const br = getBridge();
        const lyr = br && br.getLayer();
        if (br && lyr && col) {
          const scope = (document.getElementById('attr-util-scope') || {}).value || 'all';
          const feats = br.getScopeFeatures(lyr, scope);
          const uids = feats
            .filter((f) => f.properties && String(f.properties[col] ?? '') === targetVal)
            .map((f) => f.properties.uid)
            .filter(Boolean);
          br.setCheckedUids(uids);
          br.showStatus(`Checked ${uids.length} row(s) where [${col}] = "${targetVal}".`, false);
        }
      }
    });

    ['attr-clean-scope', 'attr-clean-col', 'attr-clean-case', 'attr-clean-empty',
      'attr-clean-trim', 'attr-clean-collapse', 'attr-clean-ctrl', 'attr-clean-cp874', 'attr-clean-casesens'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateCleanupPreview);
    });
    ['attr-clean-suffix', 'attr-clean-prefix', 'attr-clean-find', 'attr-clean-replace'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', updateCleanupPreview);
    });
    document.getElementById('btn-attr-clean-apply').addEventListener('click', applyCleanupAction);

    document.getElementById('attr-split-src').addEventListener('change', () => {
      splitCustomNames = [];
      updateSplitPreview();
    });
    ['attr-split-scope', 'attr-split-mode', 'attr-split-delim', 'attr-split-overflow',
      'attr-split-pos-submode', 'attr-split-type', 'attr-split-keep', 'attr-split-empty-null'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateSplitPreview);
    });
    ['attr-split-custom-delim', 'attr-split-count', 'attr-split-pos-spec'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', updateSplitPreview);
    });
    document.getElementById('attr-split-names-row').addEventListener('input', (e) => {
      const inp = e.target.closest('input[data-split-name-idx]');
      if (!inp) return;
      const idx = Number(inp.getAttribute('data-split-name-idx'));
      splitCustomNames[idx] = inp.value;
      updateSplitPreview();
    });
    document.getElementById('btn-attr-split-apply').addEventListener('click', applySplitAction);

    document.getElementById('btn-attr-merge-clear-cols').addEventListener('click', () => {
      mergeOrderedCols = [];
      const br = getBridge();
      if (br && br.getLayer()) renderMergeColumnsPicker(br.getComputedRows(br.getLayer()).keys);
      updateMergePreview();
    });
    ['attr-merge-scope', 'attr-merge-delim', 'attr-merge-target', 'attr-merge-new-type',
      'attr-merge-skip-empty', 'attr-merge-trim', 'attr-merge-keep-src'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateMergePreview);
    });
    ['attr-merge-custom-delim', 'attr-merge-new-name'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', updateMergePreview);
    });
    document.getElementById('btn-attr-merge-apply').addEventListener('click', applyMergeAction);

    document.getElementById('attr-util-scope').addEventListener('change', () => {
      updateFillSeriesPreview();
      renderQuickStatsPane();
    });
    ['attr-fill-col', 'attr-fill-mode'].forEach((id) => {
      document.getElementById(id).addEventListener('change', updateFillSeriesPreview);
    });
    ['attr-series-prefix', 'attr-series-start', 'attr-series-step', 'attr-series-pad', 'attr-series-suffix', 'attr-fill-const-val'].forEach((id) => {
      document.getElementById(id).addEventListener('input', updateFillSeriesPreview);
    });
    document.getElementById('btn-attr-fill-apply').addEventListener('click', applyFillSeriesAction);

    document.getElementById('attr-ren-src').addEventListener('change', (e) => {
      const inp = document.getElementById('attr-ren-new');
      if (inp) inp.value = e.target.value || '';
    });

    document.getElementById('btn-attr-rename-col').addEventListener('click', () => {
      const br = getBridge();
      const lyr = br && br.getLayer();
      if (!br || !lyr) return;
      const oldCol = document.getElementById('attr-ren-src').value;
      const newCol = document.getElementById('attr-ren-new').value.trim();
      const { keys } = br.getComputedRows(lyr);
      const check = validateColumnName(newCol, keys, { ignoreKey: oldCol });
      if (!check.ok) {
        br.showStatus(check.error, true);
        return;
      }
      if (oldCol === check.name) {
        br.showStatus('Column name is unchanged.', true);
        return;
      }
      br.pushUndo(lyr);
      const res = renameLayerColumnInPlace(lyr, oldCol, check.name, keys);
      if (!res.ok) {
        br.showStatus(res.error, true);
        return;
      }
      br.commitAndRefresh(`Renamed "${oldCol}" → "${res.name}".`);
      syncToolDropdowns(lyr);
      document.getElementById('attr-ren-src').value = res.name;
      document.getElementById('attr-ren-new').value = res.name;
    });

    document.getElementById('btn-attr-dup-col').addEventListener('click', () => {
      const br = getBridge();
      const lyr = br && br.getLayer();
      if (!br || !lyr) return;
      const srcCol = document.getElementById('attr-ren-src').value;
      const desired = document.getElementById('attr-ren-new').value.trim();
      const { allFeats, keys } = br.getComputedRows(lyr);
      let newName = (desired && desired !== srcCol) ? desired : `${srcCol}_copy`;
      let n = 2;
      while (keys.some((k) => k.toLowerCase() === newName.toLowerCase())) {
        newName = `${srcCol}_copy_${n++}`;
      }
      const check = validateColumnName(newName, keys);
      if (!check.ok) {
        br.showStatus(check.error, true);
        return;
      }
      br.pushUndo(lyr);
      const sch = br.getFieldSchema(lyr, srcCol);
      br.setFieldSchema(lyr, check.name, sch.type, sch.options);
      const nowIso = new Date().toISOString();
      allFeats.forEach((f) => {
        if (!f.properties) f.properties = {};
        f.properties[check.name] = Object.prototype.hasOwnProperty.call(f.properties, srcCol) ? f.properties[srcCol] : null;
        f.properties.updated = nowIso;
      });
      const nextOrder = [...keys];
      const idx = nextOrder.indexOf(srcCol);
      if (idx >= 0) {
        nextOrder.splice(idx + 1, 0, check.name);
        lyr._columnOrder = nextOrder;
      }
      br.commitAndRefresh(`Duplicated "${srcCol}" → "${check.name}".`);
      syncToolDropdowns(lyr);
    });

    document.getElementById('btn-attr-find-dupes').addEventListener('click', () => {
      const br = getBridge();
      const lyr = br && br.getLayer();
      const col = document.getElementById('attr-audit-col').value;
      const resEl = document.getElementById('attr-audit-result');
      if (!br || !lyr || !col) return;
      const scope = document.getElementById('attr-util-scope').value || 'all';
      const feats = br.getScopeFeatures(lyr, scope);
      const found = findDuplicateFeatureUids(feats, col, { caseSensitive: false, includeEmpty: false });
      br.setCheckedUids(found.uids);
      if (resEl) {
        resEl.innerHTML = found.uids.length > 0
          ? `<span style="color:var(--ui-accent);font-weight:700;">Checked ${found.uids.length} duplicate row(s) (${found.groupCount} value(s)).</span>`
          : `<span class="attr-preview-muted">No duplicate values in [${escHtml(col)}].</span>`;
      }
      br.showStatus(found.uids.length ? `Checked ${found.uids.length} duplicate row(s) in "${col}".` : `No duplicates in "${col}".`, false);
    });

    const runBlankFinder = (kind, label) => {
      const br = getBridge();
      const lyr = br && br.getLayer();
      const col = document.getElementById('attr-audit-col').value;
      const resEl = document.getElementById('attr-audit-result');
      if (!br || !lyr || !col) return;
      const scope = document.getElementById('attr-util-scope').value || 'all';
      const feats = br.getScopeFeatures(lyr, scope);
      const uids = findNullOrEmptyFeatureUids(feats, col, kind);
      br.setCheckedUids(uids);
      if (resEl) {
        resEl.innerHTML = uids.length > 0
          ? `<span style="color:var(--ui-accent);font-weight:700;">Checked ${uids.length} ${label} row(s).</span>`
          : `<span class="attr-preview-muted">No ${label} rows in [${escHtml(col)}].</span>`;
      }
      br.showStatus(uids.length ? `Checked ${uids.length} ${label} row(s).` : `No ${label} rows found.`, false);
    };

    document.getElementById('btn-attr-find-nulls').addEventListener('click', () => runBlankFinder('null_only', 'NULL'));
    document.getElementById('btn-attr-find-empty').addEventListener('click', () => runBlankFinder('empty_only', 'empty ""'));
    document.getElementById('btn-attr-find-any-blank').addEventListener('click', () => runBlankFinder('both', 'blank'));

    document.getElementById('attr-stats-col').addEventListener('change', renderQuickStatsPane);
  }

  global.TGISAttrTools = {
    SUBPANEL_IDS: ['attr-cleanup-panel', 'attr-split-panel', 'attr-merge-panel', 'attr-utils-panel'],
    isCp874CodePoint,
    inspectCp874String,
    sanitizeForCp874,
    validateColumnName,
    validateBatchValues,
    coerceToTargetType,
    cleanSingleTextValue,
    parsePositionSpec,
    splitSingleValue,
    buildAutoSplitColNames,
    mergeRowValues,
    resolveLayerCrsMode,
    computeFeatureCrsMetrics,
    computeColumnQuickStats,
    findDuplicateFeatureUids,
    findNullOrEmptyFeatureUids,
    generateAutoSeriesValues,
    renameLayerColumnInPlace,
    renderDisplayCellBadge,
    renderValidationWarningHtml,
    mountSubpanelsIfNeeded,
    openSubpanel,
    syncToolDropdowns,
    refreshActiveSubpanelPreview,
    loadDropdownDraftForColumn,
    getDropdownDraftPayload
  };
})(typeof window !== 'undefined' ? window : globalThis);
