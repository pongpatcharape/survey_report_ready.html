/* ============================================================================
 * TGIS Flight Index Studio Engine (js/flight-index.js)
 * 100% Client-Side Offline Pure-JS Aerial Survey Flight Index Processor:
 *  - Multi-file & Folder EO (.txt) parser (8-col SBET EO, auto WGS84/UTM)
 *  - Auto folder/filename flight legend naming:
 *      YYYYMMDD_Aircraft_Sensor_Sheets[_fixXX]_Seq
 *  - Continuous strip segmentation (GPSTime + spatial jump + heading)
 *  - Straight FlightLines.shp corridor matching & projection (fallback: EO track)
 *  - Chronological Auto-Stitch ("Latest Flight Wins") with per-line manual overrides
 *  - L7018 index auto-detection, outer boundary dissolve (ProjectArea),
 *    auto title prefix & Adjoining Sheet Grid (สารบัญระวางติดต่อ)
 *  - Anti-collision endpoint label auto-layout (Up/Down alternation + manual drag)
 * ============================================================================ */
(function (global) {
  'use strict';

  const FLIGHT_COLORS = [
    '#1d4ed8', // 1. Blue
    '#dc2626', // 2. Red
    '#9333ea', // 3. Purple
    '#22c55e', // 4. Green
    '#06b6d4', // 5. Cyan
    '#ec4899', // 6. Pink/Magenta
    '#eab308', // 7. Yellow/Gold
    '#f97316', // 8. Orange
    '#14b8a6', // 9. Teal
    '#6366f1', // 10. Indigo
    '#84cc16', // 11. Lime
    '#b45309'  // 12. Amber-Brown
  ];

  const ROMAN_TO_ARABIC = { I: '1', II: '2', III: '3', IV: '4' };
  const ARABIC_TO_ROMAN = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };

  function makeId(prefix) {
    return (prefix || 'fi') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function haversineMeters(lon1, lat1, lon2, lat2) {
    if (global.TGISGeo && typeof global.TGISGeo.haversineMeters === 'function') {
      return global.TGISGeo.haversineMeters(lon1, lat1, lon2, lat2);
    }
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLon = (lon2 - lon1) * toRad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function angleDiffDeg(a, b) {
    let d = Math.abs((a - b) % 360);
    if (d > 180) d = 360 - d;
    return d;
  }

  // --------------------------------------------------------------------------
  // 1. L7018 Sheet Conversion, Auto-Detection, Boundary & Adjoining Grid
  // --------------------------------------------------------------------------
  function romanSheetToArabic(sheetDash) {
    const m = String(sheetDash || '').trim().match(/^(\d{4})\s*(IV|III|II|I)$/i);
    if (!m) return String(sheetDash || '').trim();
    const r = m[2].toUpperCase();
    return m[1] + (ROMAN_TO_ARABIC[r] || r);
  }

  function arabicSheetToRoman(code) {
    const clean = String(code || '').trim().toUpperCase();
    const mArabic = clean.match(/^(\d{4})([1-4])$/);
    if (mArabic) return `${mArabic[1]} ${ARABIC_TO_ROMAN[mArabic[2]]}`;
    const mRoman = clean.match(/^(\d{4})\s*[-_]?\s*(IV|III|II|I)$/);
    if (mRoman) return `${mRoman[1]} ${mRoman[2]}`;
    return clean;
  }

  function parseSheetInputList(raw) {
    const text = String(raw || '').trim();
    if (!text) return [];
    // Matches "4944 II", "49442", "5044 III", "50443" separated by _, comma, space, semicolon
    const tokens = [];
    const re = /(\d{4}\s*(?:IV|III|II|I)|\d{5})/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      const roman = arabicSheetToRoman(m[1]);
      if (roman && !tokens.includes(roman)) tokens.push(roman);
    }
    return tokens;
  }

  function getPolyRings(geom) {
    if (!geom) return [];
    if (geom.type === 'Polygon') return geom.coordinates || [];
    if (geom.type === 'MultiPolygon') return (geom.coordinates || []).flat();
    return [];
  }

  function computeRingBbox(ring) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const x = ring[i][0], y = ring[i][1];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return [minX, minY, maxX, maxY];
  }

  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) &&
        (lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-15) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function prepareL7018Index(geojson) {
    const feats = (geojson && Array.isArray(geojson.features)) ? geojson.features : [];
    const sheets = [];
    const byRoman = new Map();
    const byArabic = new Map();
    const byGrid = new Map();

    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      const p = f.properties || {};
      const roman = String(p.Sheet_dash || p.SHEET_DASH || p.sheet_dash || '').trim();
      if (!roman) continue;
      const rings = getPolyRings(f.geometry);
      if (!rings.length || rings[0].length < 4) continue;
      const ring = rings[0];
      const bbox = computeRingBbox(ring);
      const cx = (bbox[0] + bbox[2]) / 2;
      const cy = (bbox[1] + bbox[3]) / 2;
      // L7018 sheets sit on exact 0.25 deg x 0.25 deg grid
      const gx = Math.round((cx - 0.125) * 4);
      const gy = Math.round((cy - 0.125) * 4);
      const arabic = romanSheetToArabic(roman);
      const item = {
        roman,
        arabic,
        name: String(p.SHEET_NAME || p.sheet_name || '').trim(),
        ring,
        bbox,
        cx,
        cy,
        gx,
        gy
      };
      sheets.push(item);
      byRoman.set(roman.toUpperCase(), item);
      byArabic.set(arabic, item);
      byGrid.set(`${gx},${gy}`, item);
    }

    return { sheets, byRoman, byArabic, byGrid };
  }

  function detectMainSheetsFromPoints(points, l7018Idx) {
    if (!l7018Idx || !l7018Idx.sheets.length || !points || !points.length) return [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (pt.lon < minX) minX = pt.lon;
      if (pt.lat < minY) minY = pt.lat;
      if (pt.lon > maxX) maxX = pt.lon;
      if (pt.lat > maxY) maxY = pt.lat;
    }

    const candidates = l7018Idx.sheets.filter((s) =>
      s.bbox[2] >= minX && s.bbox[0] <= maxX && s.bbox[3] >= minY && s.bbox[1] <= maxY
    );
    if (!candidates.length) return [];

    const counts = new Map();
    for (let i = 0; i < candidates.length; i++) counts.set(candidates[i].roman, 0);

    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      for (let j = 0; j < candidates.length; j++) {
        const s = candidates[j];
        if (pt.lon >= s.bbox[0] && pt.lon <= s.bbox[2] && pt.lat >= s.bbox[1] && pt.lat <= s.bbox[3]) {
          if (pointInRing(pt.lon, pt.lat, s.ring)) {
            counts.set(s.roman, counts.get(s.roman) + 1);
            break;
          }
        }
      }
    }

    let maxCnt = 0;
    counts.forEach((c) => { if (c > maxCnt) maxCnt = c; });
    if (maxCnt === 0) return [];

    // Ignore overshoot-only neighbor sheets (< 18% of max sheet count)
    const threshold = Math.max(3, Math.floor(maxCnt * 0.18));
    const chosen = candidates
      .filter((s) => (counts.get(s.roman) || 0) >= threshold)
      .sort((a, b) => (b.gy - a.gy) || (a.gx - b.gx));

    return chosen.map((s) => s.roman);
  }

  // Build exact outer dissolved boundary segments from selected L7018 grid cells
  // Removes shared interior edges so rectangular AND L-shaped blocks draw a clean outer black border!
  function buildProjectAreaFromSheets(selectedRomans, l7018Idx) {
    if (!l7018Idx || !selectedRomans || !selectedRomans.length) return null;
    const cells = [];
    const cellSet = new Set();
    for (const r of selectedRomans) {
      const s = l7018Idx.byRoman.get(String(r || '').toUpperCase()) || l7018Idx.byArabic.get(String(r || '').trim());
      if (s && !cellSet.has(`${s.gx},${s.gy}`)) {
        cellSet.add(`${s.gx},${s.gy}`);
        cells.push(s);
      }
    }
    if (!cells.length) return null;

    // Sort West->East, North->South for consistent code ordering
    cells.sort((a, b) => (b.gy - a.gy) || (a.gx - b.gx));

    // Compute outer edges in 0.25-deg grid space using exact sheet bboxes
    const edges = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of cells) {
      const [x0, y0, x1, y1] = c.bbox;
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
      if (!cellSet.has(`${c.gx},${c.gy + 1}`)) edges.push([[x0, y1], [x1, y1]]); // Top
      if (!cellSet.has(`${c.gx},${c.gy - 1}`)) edges.push([[x0, y0], [x1, y0]]); // Bottom
      if (!cellSet.has(`${c.gx - 1},${c.gy}`)) edges.push([[x0, y0], [x0, y1]]); // Left
      if (!cellSet.has(`${c.gx + 1},${c.gy}`)) edges.push([[x1, y0], [x1, y1]]); // Right
    }

    // Build adjoining sheet grid (1 cell padding around selected sheets)
    let minGx = Infinity, maxGx = -Infinity, minGy = Infinity, maxGy = -Infinity;
    for (const c of cells) {
      if (c.gx < minGx) minGx = c.gx;
      if (c.gx > maxGx) maxGx = c.gx;
      if (c.gy < minGy) minGy = c.gy;
      if (c.gy > maxGy) maxGy = c.gy;
    }

    const gridRows = [];
    for (let gy = maxGy + 1; gy >= minGy - 1; gy--) {
      const row = [];
      for (let gx = minGx - 1; gx <= maxGx + 1; gx++) {
        const key = `${gx},${gy}`;
        const sheet = l7018Idx.byGrid.get(key) || null;
        row.push({
          gx,
          gy,
          roman: sheet ? sheet.roman : '',
          arabic: sheet ? sheet.arabic : '',
          name: sheet ? sheet.name : '',
          isMain: cellSet.has(key)
        });
      }
      gridRows.push(row);
    }

    // Sheet code string like "49442_50443"
    const codeStr = cells.map((c) => c.arabic).join('_');

    return {
      cells,
      codeStr,
      romans: cells.map((c) => c.roman),
      bbox: [minX, minY, maxX, maxY],
      outerEdges: edges,
      gridRows,
      gridCols: (maxGx - minGx) + 3,
      gridRowCount: (maxGy - minGy) + 3,
      cellSet
    };
  }

  // --------------------------------------------------------------------------
  // 2. EO (.txt) Parser & Folder/Filename Naming Engine
  // --------------------------------------------------------------------------
  function extractFlightMeta(fileName, relativePath, prefixCfg) {
    const cleanFile = String(fileName || 'EO.txt').trim();
    const rel = String(relativePath || '').replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);

    // 1) Try to find standard mission folder name in relativePath:
    // e.g. 20261114_BC305_L52_49442_50443_1 or 20261120_BC305_L52_49442_50443_fix01_1
    let folderMissionName = '';
    for (let i = parts.length - 2; i >= 0; i--) {
      const seg = parts[i].trim();
      if (/^\d{8}_[A-Za-z0-9_-]+$/.test(seg)) {
        folderMissionName = seg;
        break;
      }
    }

    // 2) Extract date YYYYMMDD from folder or filename
    const dateMatch = (folderMissionName || rel || cleanFile).match(/(20\d{6})/);
    const dateStr = dateMatch ? dateMatch[1] : '';

    // 3) Extract fix tag if present (e.g. fix01, fix02, fix)
    const fixMatch = (folderMissionName || rel || cleanFile).match(/(?:^|[_\-\s])(fix\d*)(?:$|[_\-\s.])/i);
    const fixTag = fixMatch ? fixMatch[1].toLowerCase() : '';

    // 4) Extract sequence number at end if present
    const seqMatch = (folderMissionName || cleanFile.replace(/\.[^.]+$/, '')).match(/_(\d{1,2})$/);
    const seq = seqMatch ? seqMatch[1] : '1';

    // 5) Build default display legend name
    let legendName = folderMissionName;
    if (!legendName) {
      const pfx = prefixCfg || {};
      const aircraft = String(pfx.aircraft || '').trim();
      const sensor = String(pfx.sensor || '').trim();
      const sheets = String(pfx.sheets || '').trim();
      const midParts = [aircraft, sensor, sheets].filter(Boolean);
      if (dateStr && midParts.length) {
        legendName = [dateStr, ...midParts, fixTag || null, seq].filter(Boolean).join('_');
      } else if (dateStr) {
        legendName = [dateStr, fixTag || null, seq].filter(Boolean).join('_');
      } else {
        legendName = cleanFile.replace(/\.[^.]+$/, '');
      }
    }

    // 6) Extract numeric sort key: Date -> Non-fix before Fix -> Fix number -> Seq -> Name
    const fixNum = fixTag ? (parseInt(fixTag.replace(/\D/g, ''), 10) || 1) : 0;
    const sortKey = `${dateStr || '99999999'}_${fixTag ? '1' : '0'}_${String(fixNum).padStart(2, '0')}_${String(parseInt(seq, 10) || 1).padStart(2, '0')}_${legendName}`;

    return {
      fileName: cleanFile,
      relativePath: rel,
      fromFolder: !!folderMissionName,
      dateStr,
      fixTag,
      seq,
      legendName,
      sortKey
    };
  }

  function parseEoText(text, defaultUtmZone) {
    const lines = String(text || '').split(/\r?\n/);
    const points = [];
    const geo = global.TGISGeo;
    const zone = Number(defaultUtmZone) === 48 ? 48 : 47;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;
      // Split by whitespace, tab, or comma
      const cols = raw.split(/[\s,;]+/).filter(Boolean);
      if (cols.length < 4) continue;

      const rawName = cols[0];
      const name = rawName.replace(/\.(tif|tiff|jpg|jpeg|png|iiq|raw)$/i, '');

      // Try standard 8-column SBET EO: Name GPSTime Lat Lon [Alt Roll Pitch Heading]
      let gpsTime = parseFloat(cols[1]);
      let v2 = parseFloat(cols[2]);
      let v3 = parseFloat(cols[3]);

      // Skip header lines where numeric columns are NaN
      if (!isFinite(v2) || !isFinite(v3)) continue;

      let lat, lon, alt = null, heading = null;

      // Case 1: cols[1]=GPSTime, cols[2]=Lat, cols[3]=Lon
      if (isFinite(gpsTime) && Math.abs(v2) <= 90 && Math.abs(v3) <= 180 && (Math.abs(v2) > 0.1 || Math.abs(v3) > 0.1)) {
        // Check if lat/lon swapped (Thailand: lat 5..25, lon 95..110)
        if (v2 >= 90 && v2 <= 180 && v3 >= -90 && v3 <= 90) {
          lon = v2; lat = v3;
        } else {
          lat = v2; lon = v3;
        }
        if (cols.length >= 5 && isFinite(parseFloat(cols[4]))) alt = parseFloat(cols[4]);
        if (cols.length >= 8 && isFinite(parseFloat(cols[7]))) heading = parseFloat(cols[7]);
      } else if (isFinite(gpsTime) && (Math.abs(v2) > 180 || Math.abs(v3) > 180) && geo) {
        // Case 2: Name GPSTime Easting Northing (UTM)
        let e = v2, n = v3;
        if (v2 > 1000000 && v3 >= 100000 && v3 <= 900000) { e = v3; n = v2; }
        const ll = geo.utmToWgs84(e, n, zone);
        lon = ll[0]; lat = ll[1];
        if (cols.length >= 5 && isFinite(parseFloat(cols[4]))) alt = parseFloat(cols[4]);
        if (cols.length >= 8 && isFinite(parseFloat(cols[7]))) heading = parseFloat(cols[7]);
      } else {
        // Case 3: Name Lat Lon (3+ cols without GPSTime)
        const a = parseFloat(cols[1]);
        const b = parseFloat(cols[2]);
        if (!isFinite(a) || !isFinite(b)) continue;
        gpsTime = i * 5;
        if ((Math.abs(a) > 180 || Math.abs(b) > 180) && geo) {
          let e = a, n = b;
          if (a > 1000000 && b >= 100000 && b <= 900000) { e = b; n = a; }
          const ll = geo.utmToWgs84(e, n, zone);
          lon = ll[0]; lat = ll[1];
        } else if (a >= 90 && a <= 180 && b >= -90 && b <= 90) {
          lon = a; lat = b;
        } else {
          lat = a; lon = b;
        }
      }

      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      points.push({
        idx: points.length,
        name,
        gpsTime: isFinite(gpsTime) ? gpsTime : points.length * 5,
        lat,
        lon,
        alt,
        heading
      });
    }

    return points;
  }

  // --------------------------------------------------------------------------
  // 3. Continuous Strip Segmentation from EO Points
  // --------------------------------------------------------------------------
  function segmentEoPoints(points) {
    if (!points || !points.length) return [];
    const strips = [];
    let cur = [points[0]];

    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const pt = points[i];
      const dt = Math.abs(pt.gpsTime - prev.gpsTime);
      const dist = haversineMeters(prev.lon, prev.lat, pt.lon, pt.lat);
      const hdDiff = (prev.heading !== null && pt.heading !== null)
        ? angleDiffDeg(prev.heading, pt.heading)
        : 0;

      // Split into new continuous strip on time gap, large spatial jump, or turn-around
      if (dt > 25 || dist > 1800 || hdDiff > 65) {
        strips.push(cur);
        cur = [pt];
      } else {
        cur.push(pt);
      }
    }
    if (cur.length) strips.push(cur);

    return strips.map((pts, sIdx) => {
      let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
      let sumLon = 0, sumLat = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        sumLon += p.lon;
        sumLat += p.lat;
      }
      const meanLat = sumLat / pts.length;
      const meanLon = sumLon / pts.length;
      const spanX = (maxLon - minLon) * Math.cos(meanLat * Math.PI / 180);
      const spanY = maxLat - minLat;
      const axis = spanX >= spanY ? 'EW' : 'NS';
      return {
        localIdx: sIdx,
        points: pts,
        count: pts.length,
        axis,
        meanLat,
        meanLon,
        minLon,
        maxLon,
        minLat,
        maxLat
      };
    });
  }

  // --------------------------------------------------------------------------
  // 4. FlightLines.shp Normalization & Corridor Building + Auto-Stitch Engine
  // --------------------------------------------------------------------------
  function extractPlannedLinesFromFeatures(features) {
    const out = [];
    for (let i = 0; i < (features || []).length; i++) {
      const f = features[i];
      if (!f || !f.geometry) continue;
      const g = f.geometry;
      const parts = g.type === 'LineString'
        ? [g.coordinates]
        : (g.type === 'MultiLineString' ? g.coordinates : []);
      for (const coords of parts) {
        if (!coords || coords.length < 2) continue;
        const p0 = coords[0];
        const p1 = coords[coords.length - 1];
        if (!p0 || !p1 || !isFinite(p0[0]) || !isFinite(p1[0])) continue;
        const meanLat = (p0[1] + p1[1]) / 2;
        const meanLon = (p0[0] + p1[0]) / 2;
        const dx = Math.abs(p1[0] - p0[0]) * Math.cos(meanLat * Math.PI / 180);
        const dy = Math.abs(p1[1] - p0[1]);
        const axis = dx >= dy ? 'EW' : 'NS';
        // Normalize direction: West->East for EW, South->North for NS
        const a = (axis === 'EW' ? (p0[0] <= p1[0] ? p0 : p1) : (p0[1] <= p1[1] ? p0 : p1));
        const b = (a === p0 ? p1 : p0);
        const props = f.properties || {};
        out.push({
          id: makeId('pl'),
          lineId: String(props.LINEID || props.Line_ID || props.PARENTGUID || (out.length + 1)),
          axis,
          p0: [a[0], a[1]],
          p1: [b[0], b[1]],
          meanLat,
          meanLon,
          lengthM: haversineMeters(a[0], a[1], b[0], b[1])
        });
      }
    }
    return out;
  }

  function pointToLineProjection(lon, lat, p0, p1) {
    const cosLat = Math.cos(((p0[1] + p1[1]) / 2) * Math.PI / 180);
    const ax = p0[0] * cosLat, ay = p0[1];
    const bx = p1[0] * cosLat, by = p1[1];
    const px = lon * cosLat, py = lat;
    const vx = bx - ax, vy = by - ay;
    const len2 = vx * vx + vy * vy;
    if (len2 < 1e-14) {
      return { lon: p0[0], lat: p0[1], u: 0, perpM: haversineMeters(lon, lat, p0[0], p0[1]) };
    }
    const u = ((px - ax) * vx + (py - ay) * vy) / len2;
    const projLon = p0[0] + u * (p1[0] - p0[0]);
    const projLat = p0[1] + u * (p1[1] - p0[1]);
    const perpM = haversineMeters(lon, lat, projLon, projLat);
    return { lon: projLon, lat: projLat, u, perpM };
  }

  function detectDominantAxis(plannedLines, flights) {
    let ew = 0, ns = 0;
    for (const pl of (plannedLines || [])) {
      if (pl.axis === 'EW') ew += 2; else ns += 2;
    }
    for (const fl of (flights || [])) {
      for (const s of (fl.strips || [])) {
        if (s.count < 2) continue;
        if (s.axis === 'EW') ew++; else ns++;
      }
    }
    return ew >= ns ? 'EW' : 'NS';
  }

  // Build deduplicated straight corridors (from FlightLines.shp + any unmatched EO strips)
  // and run Chronological Auto-Stitch ("Latest Flight Wins") while respecting per-line manual overrides
  function buildCorridorsAndStitch(params) {
    const flights = (params.flights || []).filter((f) => f && f.enabled !== false);
    const plannedLines = params.plannedLines || [];
    const lineOverrides = params.lineOverrides || {};
    const minStripPts = Math.max(1, Number(params.minStripPts) || 2);
    const snapToPlanned = params.snapToPlanned !== false;
    const matchToleranceM = Number(params.matchToleranceM) || 380;
    const lineOrder = String(params.lineOrder || 'auto').toLowerCase();

    const axis = detectDominantAxis(plannedLines, flights);
    const getAxisVal = (pt) => (axis === 'EW' ? pt.lon : pt.lat);
    const getCrossVal = (pt) => (axis === 'EW' ? pt.lat : pt.lon);

    // 1) Deduplicate planned lines into corridors (handles multiple FlightLines.shp imports e.g. main + fix01)
    const corridors = [];
    const sortedPlanned = [...plannedLines].sort((a, b) => b.lengthM - a.lengthM);
    for (const pl of sortedPlanned) {
      const plCross = axis === 'EW' ? pl.meanLat : pl.meanLon;
      const existing = corridors.find((c) => {
        const distM = axis === 'EW'
          ? haversineMeters(pl.meanLon, pl.meanLat, pl.meanLon, c.crossVal)
          : haversineMeters(pl.meanLon, pl.meanLat, c.crossVal, pl.meanLat);
        return distM < 180;
      });
      if (existing) {
        // Extend straight corridor endpoints if this duplicate extends further
        const t0 = axis === 'EW' ? pl.p0[0] : pl.p0[1];
        const t1 = axis === 'EW' ? pl.p1[0] : pl.p1[1];
        const e0 = axis === 'EW' ? existing.p0[0] : existing.p0[1];
        const e1 = axis === 'EW' ? existing.p1[0] : existing.p1[1];
        if (t0 < e0) existing.p0 = [...pl.p0];
        if (t1 > e1) existing.p1 = [...pl.p1];
      } else {
        corridors.push({
          key: '',
          plannedId: pl.id || '',
          source: 'shp',
          lineId: pl.lineId,
          axis,
          p0: [...pl.p0],
          p1: [...pl.p1],
          crossVal: plCross,
          candidates: []
        });
      }
    }

    // 2) Assign every EO strip (length >= minStripPts) to its nearest corridor or create virtual corridor
    for (let fi = 0; fi < flights.length; fi++) {
      const fl = flights[fi];
      const strips = fl.strips || [];
      for (let si = 0; si < strips.length; si++) {
        const st = strips[si];
        if (!st.points || st.points.length < minStripPts) continue;
        // Order points along dominant axis (West->East for EW, South->North for NS)
        const ptsOrdered = [...st.points].sort((a, b) => getAxisVal(a) - getAxisVal(b));
        const midPt = ptsOrdered[Math.floor(ptsOrdered.length / 2)];
        const stCross = axis === 'EW' ? st.meanLat : st.meanLon;

        let bestCorridor = null;
        let bestDist = Infinity;
        for (const c of corridors) {
          let distM;
          if (c.p0 && c.p1) {
            distM = pointToLineProjection(midPt.lon, midPt.lat, c.p0, c.p1).perpM;
          } else {
            distM = axis === 'EW'
              ? haversineMeters(midPt.lon, midPt.lat, midPt.lon, c.crossVal)
              : haversineMeters(midPt.lon, midPt.lat, c.crossVal, midPt.lat);
          }
          if (distM < bestDist) {
            bestDist = distM;
            bestCorridor = c;
          }
        }

        if (!bestCorridor || bestDist > matchToleranceM) {
          // Create new virtual straight corridor from this EO strip
          const first = ptsOrdered[0];
          const last = ptsOrdered[ptsOrdered.length - 1];
          const c = {
            key: '',
            source: 'eo',
            lineId: '',
            axis,
            p0: axis === 'EW' ? [first.lon, st.meanLat] : [st.meanLon, first.lat],
            p1: axis === 'EW' ? [last.lon, st.meanLat] : [st.meanLon, last.lat],
            crossVal: stCross,
            candidates: []
          };
          corridors.push(c);
          bestCorridor = c;
        } else if (bestCorridor.source === 'eo') {
          // Expand virtual corridor endpoints to cover all matched strips
          const first = ptsOrdered[0];
          const last = ptsOrdered[ptsOrdered.length - 1];
          if (axis === 'EW') {
            if (first.lon < bestCorridor.p0[0]) bestCorridor.p0[0] = first.lon;
            if (last.lon > bestCorridor.p1[0]) bestCorridor.p1[0] = last.lon;
          } else {
            if (first.lat < bestCorridor.p0[1]) bestCorridor.p0[1] = first.lat;
            if (last.lat > bestCorridor.p1[1]) bestCorridor.p1[1] = last.lat;
          }
        }

        bestCorridor.candidates.push({
          candId: `${fl.id}::${si}`,
          flightId: fl.id,
          flightOrder: fi,
          stripIdx: si,
          ptsOrdered,
          minT: getAxisVal(ptsOrdered[0]),
          maxT: getAxisVal(ptsOrdered[ptsOrdered.length - 1])
        });
      }
    }

    // 3) Sort corridors according to user-selected Line Order
    const naturalCompare = (sa, sb) => {
      const aParts = String(sa || '').split(/(\d+)/);
      const bParts = String(sb || '').split(/(\d+)/);
      const len = Math.max(aParts.length, bParts.length);
      for (let i = 0; i < len; i++) {
        const pa = aParts[i] || '', pb = bParts[i] || '';
        const na = Number(pa), nb = Number(pb);
        if (pa !== '' && pb !== '' && !isNaN(na) && !isNaN(nb)) {
          if (na !== nb) return na - nb;
        } else if (pa !== pb) {
          return pa.localeCompare(pb);
        }
      }
      return 0;
    };

    const getCenterLat = (c) => (c.p0 && c.p1 ? (c.p0[1] + c.p1[1]) / 2 : (axis === 'EW' ? c.crossVal : 0));
    const getCenterLon = (c) => (c.p0 && c.p1 ? (c.p0[0] + c.p1[0]) / 2 : (axis === 'NS' ? c.crossVal : 0));

    corridors.sort((a, b) => {
      if (lineOrder === 'ns') return getCenterLat(b) - getCenterLat(a);
      if (lineOrder === 'sn') return getCenterLat(a) - getCenterLat(b);
      if (lineOrder === 'we') return getCenterLon(a) - getCenterLon(b);
      if (lineOrder === 'ew') return getCenterLon(b) - getCenterLon(a);
      if (lineOrder === 'lineid') {
        const cmp = naturalCompare(a.lineId, b.lineId);
        if (cmp !== 0) return cmp;
      }
      // Default 'auto': North -> South for EW, West -> East for NS
      return axis === 'EW' ? (b.crossVal - a.crossVal) : (a.crossVal - b.crossVal);
    });

    // Assign stable, guaranteed-unique corridor keys (survive sort & flight reordering without collisions)
    const usedCorridorKeys = new Set();
    corridors.forEach((c, idx) => {
      c.index = idx + 1;
      const baseKey = `L_${axis}_${Math.round(c.crossVal * 10000)}`;
      let uniqueKey = baseKey;
      let suffix = 2;
      while (usedCorridorKeys.has(uniqueKey)) {
        uniqueKey = `${baseKey}_${suffix++}`;
      }
      usedCorridorKeys.add(uniqueKey);
      c.key = uniqueKey;
      if (!c.lineId) c.lineId = `L${String(idx + 1).padStart(2, '0')}`;
    });

    const flightMap = new Map(flights.map((f) => [f.id, f]));

    // 4) Stitch each corridor (auto or manual override)
    for (const c of corridors) {
      const ov = lineOverrides[c.key] || null;
      const disabledFlights = new Set((ov && Array.isArray(ov.disabledFlights)) ? ov.disabledFlights : []);
      const customOrder = (ov && Array.isArray(ov.flightPriority)) ? ov.flightPriority : null;

      // Helper to resolve corridor coordinate for any EO point
      const resolvePtCoord = (pt) => {
        if (snapToPlanned && c.p0 && c.p1) {
          const proj = pointToLineProjection(pt.lon, pt.lat, c.p0, c.p1);
          return [proj.lon, proj.lat];
        }
        return [pt.lon, pt.lat];
      };

      const candById = new Map(c.candidates.map((cd) => [cd.candId, cd]));
      const pickBestCandForFlight = (flightId) => {
        let best = null;
        for (const cd of c.candidates) {
          if (cd.flightId !== flightId) continue;
          if (!best || cd.ptsOrdered.length > best.ptsOrdered.length) best = cd;
        }
        return best;
      };

      let rawSegments = [];

      if (ov && Array.isArray(ov.manualSegments)) {
        // Use user's manual segments directly (preserving every nudge/split/delete/manual-draw!)
        const usedSegKeys = new Set();
        for (const ms of ov.manualSegments) {
          if (!ms) continue;
          if (!ms.segKey || usedSegKeys.has(ms.segKey)) {
            ms.segKey = makeId(ms.isManual ? 'mseg' : 'eseg');
          }
          usedSegKeys.add(ms.segKey);

          if (ms.isManual) {
            if (!ms.startCoord || !ms.endCoord) continue;
            // Normalize ordering along primary axis AND keep ms endpoints synced so Move/Rename never invert
            const aPt = { lon: Number(ms.startCoord[0]), lat: Number(ms.startCoord[1]), name: String(ms.startName || '').trim() };
            const bPt = { lon: Number(ms.endCoord[0]), lat: Number(ms.endCoord[1]), name: String(ms.endName || '').trim() };
            if (!isFinite(aPt.lon) || !isFinite(aPt.lat) || !isFinite(bPt.lon) || !isFinite(bPt.lat)) continue;
            const swap = getAxisVal(aPt) > getAxisVal(bPt);
            const sPt = swap ? bPt : aPt;
            const ePt = swap ? aPt : bPt;
            if (swap) {
              ms.startCoord = [sPt.lon, sPt.lat];
              ms.endCoord = [ePt.lon, ePt.lat];
              ms.startName = sPt.name;
              ms.endName = ePt.name;
            }
            rawSegments.push({
              segKey: ms.segKey,
              isManual: true,
              candId: 'manual',
              flightId: ms.flightId,
              ptsOrdered: [sPt, ePt],
              startIdx: 0,
              endIdx: 1,
              startPt: sPt,
              endPt: ePt,
              startT: getAxisVal(sPt),
              endT: getAxisVal(ePt)
            });
            continue;
          }
          const cand = candById.get(ms.candId) || pickBestCandForFlight(ms.flightId);
          if (!cand || !flightMap.has(ms.flightId)) continue;
          if (ms.candId !== cand.candId) ms.candId = cand.candId;
          const pts = cand.ptsOrdered;
          const rawS = (ms.startIdx === null || ms.startIdx === undefined || ms.startIdx === '') ? 0 : Number(ms.startIdx);
          const rawE = (ms.endIdx === null || ms.endIdx === undefined || ms.endIdx === '') ? (pts.length - 1) : Number(ms.endIdx);
          const sIdx = Math.max(0, Math.min(pts.length - 1, Number.isFinite(rawS) ? Math.round(rawS) : 0));
          const eIdx = Math.max(sIdx, Math.min(pts.length - 1, Number.isFinite(rawE) ? Math.round(rawE) : (pts.length - 1)));
          ms.startIdx = sIdx;
          ms.endIdx = eIdx;
          const sPt = ms.customStartName !== undefined ? { ...pts[sIdx], name: ms.customStartName } : pts[sIdx];
          const ePt = ms.customEndName !== undefined ? { ...pts[eIdx], name: ms.customEndName } : pts[eIdx];
          rawSegments.push({
            segKey: ms.segKey,
            isManual: false,
            candId: cand.candId,
            flightId: ms.flightId,
            ptsOrdered: pts,
            startIdx: sIdx,
            endIdx: eIdx,
            startPt: sPt,
            endPt: ePt,
            customStartName: ms.customStartName,
            customEndName: ms.customEndName,
            startT: getAxisVal(pts[sIdx]),
            endT: getAxisVal(pts[eIdx])
          });
        }
        rawSegments.sort((a, b) => a.startT - b.startT);
      } else {
        // Chronological Auto-Stitch ("Latest Flight Wins")
        const activeCands = c.candidates
          .filter((cd) => !disabledFlights.has(cd.flightId))
          .sort((a, b) => {
            if (customOrder) {
              const ia = customOrder.indexOf(a.flightId);
              const ib = customOrder.indexOf(b.flightId);
              if (ia !== -1 && ib !== -1 && ia !== ib) return ia - ib;
            }
            return (a.flightOrder - b.flightOrder) || (a.minT - b.minT);
          });

        let intervals = [];
        for (const cand of activeCands) {
          const pts = cand.ptsOrdered;
          if (!pts.length) continue;
          const cMin = cand.minT;
          const cMax = cand.maxT;

          const nextIntervals = [];
          for (const iv of intervals) {
            if (iv.endT < cMin || iv.startT > cMax) {
              // No overlap
              nextIntervals.push(iv);
              continue;
            }
            // Left surviving piece (points strictly before cMin)
            if (iv.startT < cMin) {
              let leftEnd = iv.startIdx - 1;
              for (let k = iv.startIdx; k <= iv.endIdx; k++) {
                if (getAxisVal(iv.ptsOrdered[k]) < cMin) leftEnd = k;
                else break;
              }
              if (leftEnd - iv.startIdx + 1 >= minStripPts) {
                nextIntervals.push({
                  ...iv,
                  endIdx: leftEnd,
                  endPt: iv.ptsOrdered[leftEnd],
                  endT: getAxisVal(iv.ptsOrdered[leftEnd])
                });
              }
            }
            // Right surviving piece (points strictly after cMax)
            if (iv.endT > cMax) {
              let rightStart = iv.endIdx + 1;
              for (let k = iv.endIdx; k >= iv.startIdx; k--) {
                if (getAxisVal(iv.ptsOrdered[k]) > cMax) rightStart = k;
                else break;
              }
              if (iv.endIdx - rightStart + 1 >= minStripPts) {
                nextIntervals.push({
                  ...iv,
                  startIdx: rightStart,
                  startPt: iv.ptsOrdered[rightStart],
                  startT: getAxisVal(iv.ptsOrdered[rightStart])
                });
              }
            }
          }

          nextIntervals.push({
            candId: cand.candId,
            flightId: cand.flightId,
            ptsOrdered: pts,
            startIdx: 0,
            endIdx: pts.length - 1,
            startPt: pts[0],
            endPt: pts[pts.length - 1],
            startT: cMin,
            endT: cMax
          });

          intervals = nextIntervals;
        }

        intervals.sort((a, b) => a.startT - b.startT);
        rawSegments = intervals.map((iv, sIdx) => ({
          ...iv,
          segKey: `${c.key}_s${sIdx}_${iv.flightId}`
        }));
      }

      // Attach geometry coordinates & flight color to each final segment
      c.segments = rawSegments.map((seg, sIdx) => {
        const fl = flightMap.get(seg.flightId);
        let coords;
        if (seg.isManual) {
          coords = (snapToPlanned && c.p0 && c.p1)
            ? [resolvePtCoord(seg.startPt), resolvePtCoord(seg.endPt)]
            : [[seg.startPt.lon, seg.startPt.lat], [seg.endPt.lon, seg.endPt.lat]];
        } else if (snapToPlanned && c.p0 && c.p1) {
          coords = [resolvePtCoord(seg.startPt), resolvePtCoord(seg.endPt)];
        } else {
          coords = [];
          for (let k = seg.startIdx; k <= seg.endIdx; k++) {
            coords.push([seg.ptsOrdered[k].lon, seg.ptsOrdered[k].lat]);
          }
        }
        return {
          ...seg,
          segIndex: sIdx,
          color: fl ? fl.color : '#2563eb',
          flightName: fl ? fl.legendName : seg.flightId,
          coords,
          startCoord: coords[0],
          endCoord: coords[coords.length - 1],
          photoCount: seg.isManual ? 2 : (seg.endIdx - seg.startIdx + 1),
          startLabelKey: `${c.key}::${seg.segKey || seg.candId}::start`,
          endLabelKey: `${c.key}::${seg.segKey || seg.candId}::end`,
          legacyStartLabelKey: `${c.key}::${seg.segKey || seg.candId}::start::${sIdx}`,
          legacyEndLabelKey: `${c.key}::${seg.segKey || seg.candId}::end::${sIdx}`
        };
      });

      c.hasManualOverride = !!(ov && (
        Array.isArray(ov.manualSegments) ||
        (ov.disabledFlights && ov.disabledFlights.length > 0) ||
        (ov.flightPriority && ov.flightPriority.length > 0)
      ));
    }

    return { axis, corridors };
  }

  // --------------------------------------------------------------------------
  // 5. Smart Anti-Collision Label Placement (Horizontal & Vertical Screen-Space!)
  // --------------------------------------------------------------------------
  function computeEndpointLabels(corridors, projectFn, labelOverrides, opts) {
    const overrides = labelOverrides || {};
    const fontSize = (opts && opts.fontSize) || 10.5;
    const estCharW = fontSize * 0.58;
    const labels = [];

    for (const c of (corridors || [])) {
      const segs = c.segments || [];
      if (!segs.length) continue;

      const pFirst = projectFn(segs[0].startCoord[0], segs[0].startCoord[1]);
      const pLast = projectFn(segs[segs.length - 1].endCoord[0], segs[segs.length - 1].endCoord[1]);
      const isScreenHorizontal = Math.abs(pLast[0] - pFirst[0]) >= Math.abs(pLast[1] - pFirst[1]);

      if (isScreenHorizontal) {
        const leftToRight = pLast[0] >= pFirst[0];
        const lineLabels = [];
        for (let i = 0; i < segs.length; i++) {
          const seg = segs[i];
          const pStart = projectFn(seg.startCoord[0], seg.startCoord[1]);
          const pEnd = projectFn(seg.endCoord[0], seg.endCoord[1]);
          const isOuterStart = (i === 0);
          const isOuterEnd = (i === segs.length - 1);

          if (seg.startPt.name) {
            lineLabels.push({
              key: seg.startLabelKey, legacyKey: seg.legacyStartLabelKey, corridorKey: c.key, segIndex: i, side: 'start',
              text: seg.startPt.name, lon: seg.startCoord[0], lat: seg.startCoord[1],
              px: pStart[0], py: pStart[1], color: seg.color, isVertical: false,
              defaultDir: isOuterStart ? 'up' : 'down',
              defaultAlign: leftToRight ? 'start' : 'end'
            });
          }
          if (seg.endPt.name && (seg.endPt.name !== seg.startPt.name || seg.photoCount > 1)) {
            lineLabels.push({
              key: seg.endLabelKey, legacyKey: seg.legacyEndLabelKey, corridorKey: c.key, segIndex: i, side: 'end',
              text: seg.endPt.name, lon: seg.endCoord[0], lat: seg.endCoord[1],
              px: pEnd[0], py: pEnd[1], color: seg.color, isVertical: false,
              defaultDir: 'up',
              defaultAlign: leftToRight ? 'end' : 'start'
            });
          }
        }

        // Order left-to-right for collision pass
        lineLabels.sort((a, b) => a.px - b.px);
        const placedUp = [], placedDown = [];
        const getBox = (lbl, align) => {
          const w = Math.max(40, lbl.text.length * estCharW + 6);
          const x0 = align === 'start' ? (lbl.px - 4) : (align === 'end' ? (lbl.px + 4 - w) : (lbl.px - w / 2));
          return { x0, x1: x0 + w };
        };
        const collides = (box, arr) => arr.some((b) => !(box.x1 < b.x0 - 2 || box.x0 > b.x1 + 2));

        for (const lbl of lineLabels) {
          const ov = overrides[lbl.key] || (lbl.legacyKey && overrides[lbl.legacyKey]) || null;
          const displayText = (ov && typeof ov.text === 'string' && ov.text.trim() !== '') ? ov.text : lbl.text;
          const lblWithText = displayText !== lbl.text ? { ...lbl, text: displayText } : lbl;
          let dir = (ov && ov.dir) ? ov.dir : lbl.defaultDir;
          const align = (ov && ov.align) ? ov.align : lbl.defaultAlign;
          const hidden = !!(ov && ov.hidden);
          if (!ov || !ov.dir) {
            const bPref = getBox(lblWithText, align);
            const listPref = dir === 'up' ? placedUp : placedDown;
            const listAlt = dir === 'up' ? placedDown : placedUp;
            if (collides(bPref, listPref) && !collides(bPref, listAlt)) dir = (dir === 'up' ? 'down' : 'up');
          }
          const finalBox = getBox(lblWithText, align);
          if (!hidden) { if (dir === 'up') placedUp.push(finalBox); else placedDown.push(finalBox); }
          const baseDy = dir === 'up' ? -7 : (fontSize + 5);
          const baseDx = align === 'start' ? 2 : (align === 'end' ? -2 : 0);
          labels.push({
            ...lbl,
            defaultText: lbl.text,
            text: displayText,
            dir, align, hidden,
            dx: baseDx + (ov && isFinite(ov.dx) ? ov.dx : 0),
            dy: baseDy + (ov && isFinite(ov.dy) ? ov.dy : 0),
            customDx: (ov && isFinite(ov.dx)) ? ov.dx : 0,
            customDy: (ov && isFinite(ov.dy)) ? ov.dy : 0,
            customFontSize: (ov && isFinite(ov.fontSize) && ov.fontSize > 0) ? Number(ov.fontSize) : null,
            customColor: (ov && typeof ov.color === 'string' && ov.color.trim()) ? ov.color.trim() : '',
            customAngle: (ov && ov.angle !== null && ov.angle !== undefined && ov.angle !== '' && isFinite(Number(ov.angle))) ? Number(ov.angle) : null
          });
        }
      } else {
        // Visually Vertical corridor (North-South lines on Portrait 0°):
        // Outer top -> above; Outer bottom -> below; Inner seams -> alternate Left / Right!
        const lineLabels = [];
        for (let i = 0; i < segs.length; i++) {
          const seg = segs[i];
          const pStart = projectFn(seg.startCoord[0], seg.startCoord[1]);
          const pEnd = projectFn(seg.endCoord[0], seg.endCoord[1]);
          const isOuterStart = (i === 0);
          const isOuterEnd = (i === segs.length - 1);

          if (seg.startPt.name) {
            const isTop = isOuterStart && pStart[1] <= pLast[1];
            const isBot = isOuterStart && pStart[1] > pLast[1];
            lineLabels.push({
              key: seg.startLabelKey, legacyKey: seg.legacyStartLabelKey, corridorKey: c.key, segIndex: i, side: 'start',
              text: seg.startPt.name, lon: seg.startCoord[0], lat: seg.startCoord[1],
              px: pStart[0], py: pStart[1], color: seg.color, isVertical: true,
              defaultDir: isTop ? 'up' : (isBot ? 'down' : 'right'),
              defaultAlign: (isTop || isBot) ? 'middle' : 'start'
            });
          }
          if (seg.endPt.name && (seg.endPt.name !== seg.startPt.name || seg.photoCount > 1)) {
            const isTop = isOuterEnd && pEnd[1] < pFirst[1];
            const isBot = isOuterEnd && pEnd[1] >= pFirst[1];
            lineLabels.push({
              key: seg.endLabelKey, legacyKey: seg.legacyEndLabelKey, corridorKey: c.key, segIndex: i, side: 'end',
              text: seg.endPt.name, lon: seg.endCoord[0], lat: seg.endCoord[1],
              px: pEnd[0], py: pEnd[1], color: seg.color, isVertical: true,
              defaultDir: isTop ? 'up' : (isBot ? 'down' : 'left'),
              defaultAlign: (isTop || isBot) ? 'middle' : 'end'
            });
          }
        }

        for (const lbl of lineLabels) {
          const ov = overrides[lbl.key] || (lbl.legacyKey && overrides[lbl.legacyKey]) || null;
          const displayText = (ov && typeof ov.text === 'string' && ov.text.trim() !== '') ? ov.text : lbl.text;
          const dir = (ov && ov.dir) ? ov.dir : lbl.defaultDir;
          const align = dir === 'left' ? 'end' : (dir === 'right' ? 'start' : ((ov && ov.align) ? ov.align : lbl.defaultAlign));
          const hidden = !!(ov && ov.hidden);
          let baseDx = 0, baseDy = 0;
          if (dir === 'up') baseDy = -8;
          else if (dir === 'down') baseDy = fontSize + 6;
          else if (dir === 'left') { baseDx = -7; baseDy = Math.round(fontSize * 0.35); }
          else if (dir === 'right') { baseDx = 7; baseDy = Math.round(fontSize * 0.35); }
          labels.push({
            ...lbl,
            defaultText: lbl.text,
            text: displayText,
            dir, align, hidden,
            dx: baseDx + (ov && isFinite(ov.dx) ? ov.dx : 0),
            dy: baseDy + (ov && isFinite(ov.dy) ? ov.dy : 0),
            customDx: (ov && isFinite(ov.dx)) ? ov.dx : 0,
            customDy: (ov && isFinite(ov.dy)) ? ov.dy : 0,
            customFontSize: (ov && isFinite(ov.fontSize) && ov.fontSize > 0) ? Number(ov.fontSize) : null,
            customColor: (ov && typeof ov.color === 'string' && ov.color.trim()) ? ov.color.trim() : '',
            customAngle: (ov && ov.angle !== null && ov.angle !== undefined && ov.angle !== '' && isFinite(Number(ov.angle))) ? Number(ov.angle) : null
          });
        }
      }
    }

    return labels;
  }

  // --------------------------------------------------------------------------
  // 6. Bounding Box Utility for Full Report Map Framing
  // --------------------------------------------------------------------------
  function computeFullExtent(corridors, projectArea, plannedLines, padRatio) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const expand = (lon, lat) => {
      if (!isFinite(lon) || !isFinite(lat)) return;
      if (lon < minX) minX = lon;
      if (lat < minY) minY = lat;
      if (lon > maxX) maxX = lon;
      if (lat > maxY) maxY = lat;
    };

    if (projectArea && projectArea.bbox) {
      expand(projectArea.bbox[0], projectArea.bbox[1]);
      expand(projectArea.bbox[2], projectArea.bbox[3]);
    }
    for (const c of (corridors || [])) {
      for (const s of (c.segments || [])) {
        for (const pt of (s.coords || [])) expand(pt[0], pt[1]);
      }
    }
    for (const pl of (plannedLines || [])) {
      expand(pl.p0[0], pl.p0[1]);
      expand(pl.p1[0], pl.p1[1]);
    }
    if (!isFinite(minX)) return [99.5, 17.3, 100.5, 17.9];
    const r = isFinite(Number(padRatio)) ? Math.max(0.01, Math.min(0.25, Number(padRatio))) : 0.06;
    const padX = Math.max(0.01, (maxX - minX) * r);
    const padY = Math.max(0.01, (maxY - minY) * Math.max(r * 1.4, 0.04));
    return [minX - padX, minY - padY, maxX + padX, maxY + padY];
  }

  // --------------------------------------------------------------------------
  // 7. Auto Gap Detector (Empty Line, Interior Gap, Short Start/End vs ProjectArea)
  // --------------------------------------------------------------------------
  function detectCorridorGaps(corridors, projectArea, axis, opts) {
    const interiorThresholdM = (opts && opts.interiorThresholdM) || 1400;
    const borderMarginDeg = (opts && opts.borderMarginDeg) || 0.008; // ~850m inside ProjectArea border
    const bbox = (projectArea && projectArea.bbox) ? projectArea.bbox : null;
    const isEW = axis !== 'NS';

    const interpolateOnCorridor = (c, targetAxisVal) => {
      if (c.p0 && c.p1) {
        const a0 = isEW ? c.p0[0] : c.p0[1];
        const a1 = isEW ? c.p1[0] : c.p1[1];
        const span = (a1 - a0) || 1e-9;
        const u = (targetAxisVal - a0) / span;
        return [
          c.p0[0] + u * (c.p1[0] - c.p0[0]),
          c.p0[1] + u * (c.p1[1] - c.p0[1])
        ];
      }
      return isEW ? [targetAxisVal, c.crossVal] : [c.crossVal, targetAxisVal];
    };

    let totalGaps = 0;

    for (const c of (corridors || [])) {
      const gaps = [];
      const segs = c.segments || [];

      if (!segs.length) {
        if (c.p0 && c.p1) {
          const distKm = haversineMeters(c.p0[0], c.p0[1], c.p1[0], c.p1[1]) / 1000;
          gaps.push({
            id: `${c.key}_gap_empty`,
            type: 'empty',
            label: `Empty (${distKm.toFixed(1)} km)`,
            startCoord: [...c.p0],
            endCoord: [...c.p1],
            distKm: +distKm.toFixed(2)
          });
        }
      } else {
        // 1) Short start vs ProjectArea border
        if (bbox) {
          const bMinCross = isEW ? bbox[1] : bbox[0];
          const bMaxCross = isEW ? bbox[3] : bbox[2];
          const bMinAxis = isEW ? bbox[0] : bbox[1];
          const bMaxAxis = isEW ? bbox[2] : bbox[3];
          const inCross = (c.crossVal >= bMinCross - 0.003 && c.crossVal <= bMaxCross + 0.003);

          if (inCross) {
            const firstStart = segs[0].startCoord;
            const firstAxis = isEW ? firstStart[0] : firstStart[1];
            if (firstAxis > bMinAxis + borderMarginDeg) {
              const borderPt = interpolateOnCorridor(c, bMinAxis);
              const distKm = haversineMeters(borderPt[0], borderPt[1], firstStart[0], firstStart[1]) / 1000;
              gaps.push({
                id: `${c.key}_gap_start`,
                type: 'short_start',
                label: `Start gap ${distKm.toFixed(1)} km`,
                startCoord: borderPt,
                endCoord: [...firstStart],
                distKm: +distKm.toFixed(2)
              });
            }

            const lastEnd = segs[segs.length - 1].endCoord;
            const lastAxis = isEW ? lastEnd[0] : lastEnd[1];
            if (lastAxis < bMaxAxis - borderMarginDeg) {
              const borderPt = interpolateOnCorridor(c, bMaxAxis);
              const distKm = haversineMeters(lastEnd[0], lastEnd[1], borderPt[0], borderPt[1]) / 1000;
              gaps.push({
                id: `${c.key}_gap_end`,
                type: 'short_end',
                label: `End gap ${distKm.toFixed(1)} km`,
                startCoord: [...lastEnd],
                endCoord: borderPt,
                distKm: +distKm.toFixed(2)
              });
            }
          }
        }

        // 2) Interior gaps between consecutive segments
        for (let i = 0; i < segs.length - 1; i++) {
          const a = segs[i].endCoord;
          const b = segs[i + 1].startCoord;
          const distM = haversineMeters(a[0], a[1], b[0], b[1]);
          if (distM > interiorThresholdM) {
            const distKm = distM / 1000;
            gaps.push({
              id: `${c.key}_gap_mid_${i}`,
              type: 'interior',
              label: `Gap ${distKm.toFixed(1)} km`,
              startCoord: [...a],
              endCoord: [...b],
              distKm: +distKm.toFixed(2)
            });
          }
        }
      }

      c.gaps = gaps;
      totalGaps += gaps.length;
      if (!segs.length) c.status = 'empty';
      else if (gaps.length > 0) c.status = 'gap';
      else if (segs.length > 1) c.status = 'multi';
      else c.status = 'ok';
    }

    return { totalGaps };
  }

  // --------------------------------------------------------------------------
  // 8. Helper: Insert / Replace / Remove _fixXX tag cleanly in Legend Name
  // --------------------------------------------------------------------------
  function applyFixTagToLegendName(legendName, fixTag) {
    const cleanFix = String(fixTag || '').trim().replace(/^_+|_+$/g, '');
    let base = String(legendName || '').trim();
    if (!base) return cleanFix;
    // Strip any existing _fix or _fix01 segment
    base = base.replace(/_fix[0-9a-zA-Z]*/gi, '').replace(/__+/g, '_');
    if (!cleanFix) return base;
    // Insert right before trailing sequence number _1 / _2 if present
    const seqMatch = base.match(/^(.*?)(_\d{1,2})$/);
    if (seqMatch) return `${seqMatch[1]}_${cleanFix}${seqMatch[2]}`;
    return `${base}_${cleanFix}`;
  }

  global.TGISFlightIndex = {
    FLIGHT_COLORS,
    makeId,
    haversineMeters,
    romanSheetToArabic,
    arabicSheetToRoman,
    parseSheetInputList,
    prepareL7018Index,
    detectMainSheetsFromPoints,
    buildProjectAreaFromSheets,
    extractFlightMeta,
    applyFixTagToLegendName,
    parseEoText,
    segmentEoPoints,
    extractPlannedLinesFromFeatures,
    pointToLineProjection,
    buildCorridorsAndStitch,
    detectCorridorGaps,
    computeEndpointLabels,
    computeFullExtent
  };
})(typeof window !== 'undefined' ? window : globalThis);
