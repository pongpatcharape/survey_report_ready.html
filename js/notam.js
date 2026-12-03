/* ============================================================================
 * TGIS NOTAM Area Generator Module (js/notam.js)
 * 100% faithful client-side port of NOTAM_area.atbx (ArcGIS Pro):
 *  - Geodesic Vincenty N-S / E-W offset in Nautical Miles (NM * 1852 m)
 *  - Generates Red NOTAM Buffer Polygon + 4 Corner Point Markers (NW, NE, SE, SW)
 *  - Pure-JS offline KML 2.2 (Yellow Dissolved Original + Red NOTAM + 4 Pins)
 *  - Pure-JS offline Styled Excel (.xlsx) matching exact color theme
 *  - Pure-JS offline ZIP packager (UTF-8 Thai-safe CRC-32)
 * ============================================================================ */
(function (global) {
  'use strict';

  function getGeo() {
    if (!global.TGISGeo) throw new Error('TGISGeo (geometry-core.js) is required');
    return global.TGISGeo;
  }

  function escXml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function sanitizeFilename(raw, fallback) {
    const cleaned = String(raw || '').trim()
      .replace(/[\s\-\.\/\\:*?"<>|]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return cleaned || fallback || 'NOTAM_Area';
  }

  function normalizeSheetCode(raw) {
    let s = String(raw ?? '').trim();
    if (!s) return '';
    const romanMap = { I: '1', II: '2', III: '3', IV: '4' };
    s = s.replace(/([\d]+)[\s\-_]+(IV|III|II|I)\b/i, (_, num, rom) => num + (romanMap[rom.toUpperCase()] || rom));
    return s.replace(/[\s\-]+/g, '');
  }

  function detectSheetField(features) {
    if (!Array.isArray(features) || !features.length) return '';
    const keys = new Set();
    for (let i = 0; i < Math.min(features.length, 20); i++) {
      const p = (features[i] && features[i].properties) || {};
      Object.keys(p).forEach((k) => {
        if (k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_')) keys.add(k);
      });
    }
    const keyList = Array.from(keys);
    const preferred = ['sheet_dash', 'mapsheet', 'sheet_no', 'sheet', 'sheet_code', 'ระวาง', 'sheet_name'];
    for (let pi = 0; pi < preferred.length; pi++) {
      const found = keyList.find((k) => k.toLowerCase() === preferred[pi]);
      if (found) return found;
    }
    const partial = keyList.find((k) => /sheet|ระวาง/i.test(k));
    return partial || keyList[0] || '';
  }

  function extractSheetCodes(features, sheetField) {
    if (sheetField === '__none__') return { field: '', sheets: [] };
    const field = sheetField || detectSheetField(features);
    if (!field || !Array.isArray(features)) return { field: field || '', sheets: [] };
    const seen = new Set();
    const list = [];
    features.forEach((f) => {
      const raw = f && f.properties ? f.properties[field] : '';
      const code = normalizeSheetCode(raw);
      if (code && !seen.has(code)) {
        seen.add(code);
        list.push(code);
      }
    });
    list.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    return { field, sheets: list };
  }

  function composeNotamBlockName(blockCode, sheets) {
    const cleanCode = sanitizeFilename(blockCode, 'A01');
    if (Array.isArray(sheets) && sheets.length) {
      return `${cleanCode}_${sheets.join('_')}`;
    }
    return cleanCode;
  }

  function ddToDms(dd, isLatitude) {
    const dir = isLatitude ? (dd >= 0 ? 'N' : 'S') : (dd >= 0 ? 'E' : 'W');
    const abs = Math.abs(dd);
    let deg = Math.floor(abs);
    const minDec = (abs - deg) * 60;
    let min = Math.floor(minDec);
    let sec = (minDec - min) * 60;
    if (Number(sec.toFixed(2)) >= 60) {
      sec = 0;
      min += 1;
      if (min >= 60) { min = 0; deg += 1; }
    }
    return `${deg}° ${min}' ${sec.toFixed(2)}" ${dir}`;
  }

  // --------------------------------------------------------------------------
  // 1. Core Geodesic NOTAM Calculation (exact match to ArcGIS Pro script)
  // --------------------------------------------------------------------------
  function computeNotamArea(features, opts) {
    const geo = getGeo();
    if (!Array.isArray(features) || !features.length) {
      throw new Error('No features available to generate NOTAM area.');
    }

    const blockCode = String((opts && opts.blockCode) || '').trim();
    const extracted = extractSheetCodes(features, opts && opts.sheetField);
    const sheetCodes = Array.isArray(opts && opts.sheets) ? opts.sheets : extracted.sheets;
    const autoName = blockCode ? composeNotamBlockName(blockCode, sheetCodes) : '';
    const notamName = String((opts && opts.notamName) || autoName || 'NOTAM_Area').trim() || 'NOTAM_Area';
    const safeName = sanitizeFilename(notamName, 'NOTAM_Area');
    const offsetNsNm = Number(opts && opts.offsetNsNm);
    const offsetEwNm = Number(opts && opts.offsetEwNm);
    if (!isFinite(offsetNsNm) || offsetNsNm < 0 || !isFinite(offsetEwNm) || offsetEwNm < 0) {
      throw new Error('Offset N-S and E-W (NM) must be non-negative numbers.');
    }

    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    features.forEach((f) => {
      const m = geo.computeFeatureMetrics(f);
      if (m.minLon < minLon) minLon = m.minLon;
      if (m.minLat < minLat) minLat = m.minLat;
      if (m.maxLon > maxLon) maxLon = m.maxLon;
      if (m.maxLat > maxLat) maxLat = m.maxLat;
    });
    if (!isFinite(minLon) || !isFinite(minLat) || !isFinite(maxLon) || !isFinite(maxLat)) {
      throw new Error('Invalid feature extent for NOTAM calculation.');
    }

    const distYM = offsetNsNm * 1852.0;
    const distXM = offsetEwNm * 1852.0;

    // Exact ArcGIS pointFromAngleAndDistance(270/90/0/180, dist, "GEODESIC") equivalent on WGS84
    const newNw = [
      geo.vincentyDirect(minLon, maxLat, 270, distXM)[0],
      geo.vincentyDirect(minLon, maxLat, 0, distYM)[1]
    ];
    const newNe = [
      geo.vincentyDirect(maxLon, maxLat, 90, distXM)[0],
      geo.vincentyDirect(maxLon, maxLat, 0, distYM)[1]
    ];
    const newSe = [
      geo.vincentyDirect(maxLon, minLat, 90, distXM)[0],
      geo.vincentyDirect(maxLon, minLat, 180, distYM)[1]
    ];
    const newSw = [
      geo.vincentyDirect(minLon, minLat, 270, distXM)[0],
      geo.vincentyDirect(minLon, minLat, 180, distYM)[1]
    ];

    const cornersRaw = [
      { key: 'NW', name: 'NW (บน-ซ้าย)', coord: newNw },
      { key: 'NE', name: 'NE (บน-ขวา)', coord: newNe },
      { key: 'SE', name: 'SE (ล่าง-ขวา)', coord: newSe },
      { key: 'SW', name: 'SW (ล่าง-ซ้าย)', coord: newSw }
    ];

    const dmsResults = {};
    const corners = cornersRaw.map((c) => {
      const latDd = +c.coord[1].toFixed(6);
      const lonDd = +c.coord[0].toFixed(6);
      const latDms = ddToDms(c.coord[1], true);
      const lonDms = ddToDms(c.coord[0], false);
      dmsResults[`${c.key}_Lat`] = latDms;
      dmsResults[`${c.key}_Lon`] = lonDms;
      return {
        key: c.key,
        cornerName: c.name,
        latDms,
        lonDms,
        latDd,
        lonDd,
        coord: [lonDd, latDd]
      };
    });

    const bufferRing = [
      corners[0].coord,
      corners[1].coord,
      corners[2].coord,
      corners[3].coord,
      [corners[0].coord[0], corners[0].coord[1]]
    ];

    const nowIso = new Date().toISOString();
    const bufferFeature = {
      type: 'Feature',
      properties: {
        uid: 'notam_buf_' + Date.now().toString(36),
        deleted: false,
        updated: nowIso,
        NOTAM_Name: notamName,
        Offset_NS_NM: offsetNsNm,
        Offset_EW_NM: offsetEwNm,
        ...dmsResults
      },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [[bufferRing]]
      }
    };

    const cornerFeatures = corners.map((c, idx) => ({
      type: 'Feature',
      properties: {
        uid: `notam_pt_${Date.now().toString(36)}_${idx}`,
        deleted: false,
        updated: nowIso,
        Corner_Name: c.cornerName,
        Lat_DMS: c.latDms,
        Lon_DMS: c.lonDms,
        Lat_DD: c.latDd,
        Lon_DD: c.lonDd
      },
      geometry: {
        type: 'MultiPoint',
        coordinates: [c.coord]
      }
    }));

    return {
      blockCode: blockCode || safeName,
      sheetField: extracted.field,
      sheets: sheetCodes,
      sheetsText: sheetCodes.join(', '),
      notamName,
      safeName,
      offsetNsNm,
      offsetEwNm,
      extent: { minLon, minLat, maxLon, maxLat },
      corners,
      dmsResults,
      bufferFeature,
      cornerFeatures
    };
  }

  // --------------------------------------------------------------------------
  // 2. KML 2.2 Builders (Yellow Original + Red Buffer with 4 Corner Pins)
  // --------------------------------------------------------------------------
  function ringToKmlCoordStr(ring) {
    return ring.map((pt) => `${Number(pt[0]).toFixed(6)},${Number(pt[1]).toFixed(6)},0`).join(' ');
  }

  function multiPolygonToKmlXml(mpCoords) {
    const polys = mpCoords.map((poly) => {
      if (!poly || !poly.length) return '';
      const outer = `<outerBoundaryIs><LinearRing><coordinates>${ringToKmlCoordStr(poly[0])}</coordinates></LinearRing></outerBoundaryIs>`;
      const inners = poly.slice(1).map((hole) =>
        `<innerBoundaryIs><LinearRing><coordinates>${ringToKmlCoordStr(hole)}</coordinates></LinearRing></innerBoundaryIs>`
      ).join('');
      return `<Polygon><tessellate>1</tessellate>${outer}${inners}</Polygon>`;
    }).filter(Boolean);
    if (polys.length === 1) return polys[0];
    return `<MultiGeometry>${polys.join('')}</MultiGeometry>`;
  }

  function buildOriginalYellowKml(layerName, multiPolyCoords) {
    // KML color is AABBGGRR -> Yellow (#FFFF00) = ff00ffff
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escXml(layerName)}</name>
    <Style id="orig_yellow_style">
      <LineStyle>
        <color>ff00ffff</color>
        <width>2</width>
      </LineStyle>
      <PolyStyle>
        <fill>0</fill>
        <outline>1</outline>
      </PolyStyle>
    </Style>
    <Placemark>
      <name>${escXml(layerName)}</name>
      <styleUrl>#orig_yellow_style</styleUrl>
      ${multiPolygonToKmlXml(multiPolyCoords)}
    </Placemark>
  </Document>
</kml>`;
  }

  function buildCombinedNotamKml(result) {
    // KML color AABBGGRR -> Red (#FF0000) = ff0000ff
    const bufExtData = Object.keys(result.dmsResults).map((k) =>
      `<Data name="${escXml(k)}"><value>${escXml(result.dmsResults[k])}</value></Data>`
    ).join('');

    const pinPlacemarks = result.corners.map((c) => `
      <Placemark>
        <name>${escXml(c.cornerName)}</name>
        <description>${escXml(`Lat: ${c.latDms} (${c.latDd.toFixed(6)})\nLon: ${c.lonDms} (${c.lonDd.toFixed(6)})`)}</description>
        <styleUrl>#corner_pin_style</styleUrl>
        <ExtendedData>
          <Data name="Corner_Name"><value>${escXml(c.cornerName)}</value></Data>
          <Data name="Lat_DMS"><value>${escXml(c.latDms)}</value></Data>
          <Data name="Lon_DMS"><value>${escXml(c.lonDms)}</value></Data>
          <Data name="Lat_DD"><value>${c.latDd.toFixed(6)}</value></Data>
          <Data name="Lon_DD"><value>${c.lonDd.toFixed(6)}</value></Data>
        </ExtendedData>
        <Point><coordinates>${c.lonDd.toFixed(6)},${c.latDd.toFixed(6)},0</coordinates></Point>
      </Placemark>`).join('');

    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escXml(result.safeName)}_Group</name>
    <Style id="notam_red_style">
      <LineStyle>
        <color>ff0000ff</color>
        <width>2</width>
      </LineStyle>
      <PolyStyle>
        <fill>0</fill>
        <outline>1</outline>
      </PolyStyle>
    </Style>
    <Style id="corner_pin_style">
      <IconStyle>
        <color>ff0000ff</color>
        <scale>1.0</scale>
        <Icon><href>http://maps.google.com/mapfiles/kml/pushpin/red-pushpin.png</href></Icon>
      </IconStyle>
    </Style>
    <Folder>
      <name>${escXml(result.safeName)}_Buffer</name>
      <Placemark>
        <name>${escXml(result.safeName)}_Buffer</name>
        <styleUrl>#notam_red_style</styleUrl>
        <ExtendedData>${bufExtData}</ExtendedData>
        ${multiPolygonToKmlXml(result.bufferFeature.geometry.coordinates)}
      </Placemark>
    </Folder>
    <Folder>
      <name>${escXml(result.safeName)}_Corners</name>${pinPlacemarks}
    </Folder>
  </Document>
</kml>`;
  }

  // --------------------------------------------------------------------------
  // 3. Pure-JS ZIP Packager (PKZIP 2.0 STORE + exact CRC-32 + UTF-8 flag)
  // --------------------------------------------------------------------------
  const CRC32_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function encodeUtf8(str) {
    return new TextEncoder().encode(String(str));
  }

  function buildZipBytes(entries) {
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (let i = 0; i < entries.length; i++) {
      const nameBytes = encodeUtf8(entries[i].name);
      const dataBytes = entries[i].data instanceof Uint8Array ? entries[i].data : encodeUtf8(entries[i].data);
      const checksum = crc32(dataBytes);
      const len = dataBytes.length;

      // Local File Header (30 bytes + name)
      const lh = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);      // version needed
      ldv.setUint16(6, 0x0800, true);  // UTF-8 filename flag
      ldv.setUint16(8, 0, true);       // STORE (no compression)
      ldv.setUint16(10, dosTime, true);
      ldv.setUint16(12, dosDate, true);
      ldv.setUint32(14, checksum, true);
      ldv.setUint32(18, len, true);
      ldv.setUint32(22, len, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localParts.push(lh, dataBytes);

      // Central Directory Header (46 bytes + name)
      const ch = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, dosTime, true);
      cdv.setUint16(14, dosDate, true);
      cdv.setUint32(16, checksum, true);
      cdv.setUint32(20, len, true);
      cdv.setUint32(24, len, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      centralParts.push(ch);
      offset += lh.length + dataBytes.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    centralParts.forEach((p) => { centralSize += p.length; });

    // End of Central Directory (22 bytes)
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, centralSize, true);
    edv.setUint32(16, centralOffset, true);
    edv.setUint16(20, 0, true);

    const totalLen = centralOffset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    localParts.forEach((p) => { out.set(p, pos); pos += p.length; });
    centralParts.forEach((p) => { out.set(p, pos); pos += p.length; });
    out.set(eocd, pos);
    return out;
  }

  // --------------------------------------------------------------------------
  // 4. Pure-JS Styled Excel (.xlsx) matching NOTAM_area.atbx color theme 100%
  // --------------------------------------------------------------------------
  function buildStyledNotamXlsxBytes(result) {
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="NOTAM_Coordinates" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

    const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    // Exact styles from NOTAM_area.atbx:
    // Fills: 0=none, 1=gray125, 2=4682B4(HdrA), 3=4196B4(HdrBC), 4=1F497D(HdrDE),
    //        5=E6F0FA(DatA), 6=E0F2F1(DatBC), 7=DCE6F1(DatDE)
    // Fonts: 0=Calibri 11 regular, 1=Calibri 11 bold white, 2=Calibri 11 bold black
    // Borders: 0=none, 1=thin white all sides
    // CellXfs:
    //   0=default
    //   1=Hdr A (font1, fill2, border1, center)
    //   2=Hdr B/C (font1, fill3, border1, center)
    //   3=Hdr D/E (font1, fill4, border1, center)
    //   4=Data A (font2, fill5, border1, center)
    //   5=Data B/C (font0, fill6, border1, center)
    //   6=Data D/E (font0, fill7, border1, center, numFmt 0.000000)
    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="0.000000"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  </fonts>
  <fills count="8">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF4682B4"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF4196B4"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F497D"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE6F0FA"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE0F2F1"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFFFFFFF"/></left>
      <right style="thin"><color rgb="FFFFFFFF"/></right>
      <top style="thin"><color rgb="FFFFFFFF"/></top>
      <bottom style="thin"><color rgb="FFFFFFFF"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="7" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

    const strCell = (ref, styleIdx, text) =>
      `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t>${escXml(text)}</t></is></c>`;
    const numCell = (ref, styleIdx, val) =>
      `<c r="${ref}" s="${styleIdx}"><v>${Number(val)}</v></c>`;

    const headerRow = `<row r="1" ht="24" customHeight="1">${
      strCell('A1', 1, 'Corner Position') +
      strCell('B1', 2, 'Latitude (DMS)') +
      strCell('C1', 2, 'Longitude (DMS)') +
      strCell('D1', 3, 'Latitude (DD)') +
      strCell('E1', 3, 'Longitude (DD)')
    }</row>`;

    const dataRows = result.corners.map((c, idx) => {
      const r = idx + 2;
      return `<row r="${r}" ht="21" customHeight="1">${
        strCell(`A${r}`, 4, c.cornerName) +
        strCell(`B${r}`, 5, c.latDms) +
        strCell(`C${r}`, 5, c.lonDms) +
        numCell(`D${r}`, 6, c.latDd) +
        numCell(`E${r}`, 6, c.lonDd)
      }</row>`;
    }).join('');

    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="21" customWidth="1"/>
    <col min="2" max="2" width="23" customWidth="1"/>
    <col min="3" max="3" width="23" customWidth="1"/>
    <col min="4" max="4" width="19" customWidth="1"/>
    <col min="5" max="5" width="19" customWidth="1"/>
  </cols>
  <sheetData>${headerRow}${dataRows}</sheetData>
</worksheet>`;

    return buildZipBytes([
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
      { name: 'xl/styles.xml', data: stylesXml },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
    ]);
  }

  async function dissolveInputPolygons(inputFeatures) {
    let origDissolvedCoords = [];
    if (global.TGISGeoprocessing && typeof global.TGISGeoprocessing.runDissolve === 'function') {
      const d = await global.TGISGeoprocessing.runDissolve(inputFeatures, { field: '' });
      if (d && d.features && d.features.length) {
        d.features.forEach((f) => {
          if (f.geometry && f.geometry.type === 'MultiPolygon') {
            f.geometry.coordinates.forEach((p) => origDissolvedCoords.push(p));
          }
        });
      }
    }
    if (!origDissolvedCoords.length) {
      inputFeatures.forEach((f) => {
        if (!f || !f.geometry) return;
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : []);
        polys.forEach((p) => origDissolvedCoords.push(p));
      });
    }
    return origDissolvedCoords;
  }

  async function buildDissolvedBlockFeature(inputFeatures, result) {
    const coords = await dissolveInputPolygons(inputFeatures);
    if (!coords.length) throw new Error('Could not dissolve input polygon features.');
    return {
      type: 'Feature',
      properties: {
        uid: 'blk_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
        deleted: false,
        updated: new Date().toISOString(),
        Block_Code: result.blockCode || result.safeName,
        Block_Name: result.notamName,
        Sheets: result.sheetsText || '',
        Sheet_Count: (result.sheets && result.sheets.length) || inputFeatures.length,
        Offset_NS_NM: result.offsetNsNm,
        Offset_EW_NM: result.offsetEwNm,
        ...result.dmsResults
      },
      geometry: {
        type: 'MultiPolygon',
        coordinates: coords
      }
    };
  }

  // --------------------------------------------------------------------------
  // 5. Build Complete NOTAM ZIP Package (2 KML + 1 Styled Excel .xlsx)
  // --------------------------------------------------------------------------
  async function buildNotamZipPackage(inputLayerName, inputFeatures, result) {
    const origDissolvedCoords = await dissolveInputPolygons(inputFeatures);

    const kmlOrigName = `${result.safeName}_area.kml`;
    const kmlNotamName = `${result.safeName}.kml`;
    const xlsxName = `${result.safeName}_coordinates.xlsx`;

    const kmlOrigXml = buildOriginalYellowKml(result.safeName, origDissolvedCoords);
    const kmlNotamXml = buildCombinedNotamKml(result);
    const xlsxBytes = buildStyledNotamXlsxBytes(result);

    const zipBytes = buildZipBytes([
      { name: kmlOrigName, data: kmlOrigXml },
      { name: kmlNotamName, data: kmlNotamXml },
      { name: xlsxName, data: xlsxBytes }
    ]);

    return {
      zipFilename: `${result.safeName}.zip`,
      zipBytes,
      files: [kmlOrigName, kmlNotamName, xlsxName],
      xlsxBytes,
      kmlOrigXml,
      kmlNotamXml
    };
  }

  function formatNotamCopyText(result) {
    const lines = [
      `Block: ${result.notamName}`,
      result.sheetsText ? `Sheets: ${result.sheetsText}` : null,
      `Offset: N-S ${result.offsetNsNm} NM / E-W ${result.offsetEwNm} NM`,
      '----------------------------------------'
    ].filter(Boolean);
    result.corners.forEach((c) => {
      lines.push(`${c.cornerName}: ${c.latDms}, ${c.lonDms} (${c.latDd.toFixed(6)}, ${c.lonDd.toFixed(6)})`);
    });
    return lines.join('\n');
  }

  global.TGISNotam = {
    ddToDms,
    sanitizeFilename,
    normalizeSheetCode,
    detectSheetField,
    extractSheetCodes,
    composeNotamBlockName,
    computeNotamArea,
    dissolveInputPolygons,
    buildDissolvedBlockFeature,
    buildOriginalYellowKml,
    buildCombinedNotamKml,
    buildStyledNotamXlsxBytes,
    buildZipBytes,
    buildNotamZipPackage,
    formatNotamCopyText
  };
})(typeof window !== 'undefined' ? window : globalThis);
