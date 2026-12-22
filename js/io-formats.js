/* ============================================================================
 * TGIS Multi-Format I/O Module (js/io-formats.js)
 * 100% Client-Side Offline Pure-JS Import & Export Engine:
 *  - ZIP Reader (Stored + Deflate via DecompressionStream) & Writer (UTF-8 CRC-32)
 *  - KML (.kml) & KMZ (.kmz): Import (mixed-geom auto-split + styles) & Export
 *  - Shapefile (.zip or loose .shp/.dbf/.prj/.cpg):
 *      Import (Point/Line/Polygon+Holes, UTF-8 & Thai Windows-874/TIS-620 DBF, UTM .prj)
 *      Export (WGS84 EPSG:4326 + .shp/.shx/.dbf/.prj/.cpg UTF-8 in 1 .zip)
 *  - CSV Coordinates (.csv): Smart parser + Lat/Lon & UTM 47N/48N column auto-detect
 *  - GPX (.gpx): Import (wpt/trk/rte) & Export
 *  - GeoJSON (.geojson / multi-layer .zip) Export
 * ============================================================================ */
(function (global) {
  'use strict';

  const textEnc = new TextEncoder();
  const textDecUtf8 = new TextDecoder('utf-8', { fatal: false });
  let textDecThai = null;
  try { textDecThai = new TextDecoder('windows-874'); } catch (_) {
    try { textDecThai = new TextDecoder('tis-620'); } catch (_2) { textDecThai = textDecUtf8; }
  }

  function getGeo() {
    if (!global.TGISGeo) throw new Error('TGISGeo (geometry-core.js) is required');
    return global.TGISGeo;
  }

  function sanitizeFilename(raw, fallback) {
    const s = String(raw || '').trim()
      .replace(/[\s\/\\:*?"<>|]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return s || fallback || 'TGIS_Export';
  }

  function stripExt(name) {
    return String(name || 'Layer').replace(/\.[^.]+$/, '');
  }

  function escXml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function makeUid(prefix) {
    return (prefix || 'f') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  // --------------------------------------------------------------------------
  // 1. CRC-32 & ZIP Writer / Reader (delegated to shared js/zip-utils.js TGISZip)
  // --------------------------------------------------------------------------
  function getZip() {
    if (!global.TGISZip) throw new Error('TGISZip (zip-utils.js) is required.');
    return global.TGISZip;
  }

  function crc32(bytes) {
    return getZip().crc32(bytes);
  }

  function buildZipBytes(entries) {
    return getZip().buildZipBytes(entries);
  }

  async function readZipEntries(arrayBuffer) {
    return getZip().readZipEntries(arrayBuffer);
  }

  function isValidUtf8Bytes(bytes) {
    let i = 0;
    let hasMultibyte = false;
    while (i < bytes.length) {
      const b = bytes[i];
      if (b <= 0x7f) { i++; continue; }
      hasMultibyte = true;
      if ((b & 0xe0) === 0xc0) {
        if (i + 1 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80) return { valid: false, hasMultibyte };
        i += 2;
      } else if ((b & 0xf0) === 0xe0) {
        if (i + 2 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80 || (bytes[i + 2] & 0xc0) !== 0x80) return { valid: false, hasMultibyte };
        i += 3;
      } else if ((b & 0xf8) === 0xf0) {
        if (i + 3 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80 || (bytes[i + 2] & 0xc0) !== 0x80 || (bytes[i + 3] & 0xc0) !== 0x80) return { valid: false, hasMultibyte };
        i += 4;
      } else {
        return { valid: false, hasMultibyte };
      }
    }
    return { valid: true, hasMultibyte };
  }

  function decodeSmartText(bytes, cpgHint) {
    const hint = String(cpgHint || '').toLowerCase();
    if (hint.includes('874') || hint.includes('tis')) return textDecThai.decode(bytes);
    if (hint.includes('utf')) return textDecUtf8.decode(bytes);
    const check = isValidUtf8Bytes(bytes);
    if (check.valid) return textDecUtf8.decode(bytes);
    return textDecThai.decode(bytes);
  }

  // --------------------------------------------------------------------------
  // 2. KML / KMZ Parser & Exporter
  // --------------------------------------------------------------------------
  function kmlColorToHexAlpha(kmlColor) {
    const clean = String(kmlColor || '').trim().replace(/^#/, '');
    if (clean.length !== 8 || !/^[0-9a-fA-F]{8}$/.test(clean)) return null;
    // KML is AABBGGRR
    const aa = parseInt(clean.slice(0, 2), 16) / 255;
    const bb = clean.slice(2, 4);
    const gg = clean.slice(4, 6);
    const rr = clean.slice(6, 8);
    return { hex: `#${rr}${gg}${bb}`.toLowerCase(), alpha: +aa.toFixed(2) };
  }

  function hexAlphaToKmlColor(hex, alpha) {
    const clean = String(hex || '#2563eb').trim().replace(/^#/, '');
    const full = clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : (clean.length === 6 ? clean : '2563eb');
    const a = Math.max(0, Math.min(255, Math.round((Number(alpha ?? 1)) * 255)));
    const aa = a.toString(16).padStart(2, '0');
    const rr = full.slice(0, 2);
    const gg = full.slice(2, 4);
    const bb = full.slice(4, 6);
    return (aa + bb + gg + rr).toLowerCase();
  }

  function parseKmlCoords(coordText) {
    const out = [];
    const tokens = String(coordText || '').trim().split(/\s+/);
    for (let i = 0; i < tokens.length; i++) {
      const parts = tokens[i].split(',');
      if (parts.length < 2) continue;
      const lon = parseFloat(parts[0]);
      const lat = parseFloat(parts[1]);
      if (isFinite(lon) && isFinite(lat)) out.push([lon, lat]);
    }
    return out;
  }

  function closeRingCoords(ring) {
    if (ring.length < 3) return null;
    const first = ring[0], last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      return [...ring, [first[0], first[1]]];
    }
    return ring.length >= 4 ? ring : null;
  }

  function childByLocalName(el, localName) {
    const target = localName.toLowerCase();
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 1 && (n.localName || n.nodeName).toLowerCase() === target) return n;
    }
    return null;
  }

  function childrenByLocalName(el, localName) {
    const target = localName.toLowerCase();
    const out = [];
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 1 && (n.localName || n.nodeName).toLowerCase() === target) out.push(n);
    }
    return out;
  }

  const xmlTagIndexCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

  function allByLocalName(root, localName) {
    const target = localName.toLowerCase();
    if (xmlTagIndexCache && root && typeof root === 'object') {
      let byTag = xmlTagIndexCache.get(root);
      if (!byTag) {
        byTag = new Map();
        const all = root.getElementsByTagName('*');
        for (let i = 0; i < all.length; i++) {
          const el = all[i];
          const k = (el.localName || el.nodeName).toLowerCase();
          let arr = byTag.get(k);
          if (!arr) { arr = []; byTag.set(k, arr); }
          arr.push(el);
        }
        xmlTagIndexCache.set(root, byTag);
      }
      return byTag.get(target) || [];
    }
    const all = root.getElementsByTagName('*');
    const out = [];
    for (let i = 0; i < all.length; i++) {
      if ((all[i].localName || all[i].nodeName).toLowerCase() === target) out.push(all[i]);
    }
    return out;
  }

  function parseStyleNode(styleEl) {
    const st = {};
    const ls = childByLocalName(styleEl, 'LineStyle');
    if (ls) {
      const col = childByLocalName(ls, 'color');
      const w = childByLocalName(ls, 'width');
      const parsed = col ? kmlColorToHexAlpha(col.textContent) : null;
      if (parsed) st.strokeColor = parsed.hex;
      if (w && isFinite(parseFloat(w.textContent))) st.strokeWidth = Math.max(0.8, Math.min(8, parseFloat(w.textContent)));
    }
    const ps = childByLocalName(styleEl, 'PolyStyle');
    if (ps) {
      const col = childByLocalName(ps, 'color');
      const fill = childByLocalName(ps, 'fill');
      const outline = childByLocalName(ps, 'outline');
      const parsed = col ? kmlColorToHexAlpha(col.textContent) : null;
      if (parsed) {
        st.fillColor = parsed.hex;
        st.fillOpacity = parsed.alpha;
      }
      if (fill && fill.textContent.trim() === '0') st.fillOpacity = 0;
      if (outline && outline.textContent.trim() === '0') st.strokeWidth = 0;
    }
    const is = childByLocalName(styleEl, 'IconStyle');
    if (is) {
      const col = childByLocalName(is, 'color');
      const parsed = col ? kmlColorToHexAlpha(col.textContent) : null;
      if (parsed) st.pointColor = parsed.hex;
    }
    return st;
  }

  function parseKmlText(kmlText, filename) {
    if (typeof DOMParser === 'undefined') throw new Error('DOMParser is required to parse KML.');
    const doc = new DOMParser().parseFromString(kmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) {
      throw new Error(`Invalid KML XML in "${filename}"`);
    }

    const stylesById = new Map();
    allByLocalName(doc, 'Style').forEach((s) => {
      const id = s.getAttribute('id');
      if (id) stylesById.set('#' + id, parseStyleNode(s));
    });
    allByLocalName(doc, 'StyleMap').forEach((sm) => {
      const id = sm.getAttribute('id');
      if (!id) return;
      const pairs = childrenByLocalName(sm, 'Pair');
      let normalUrl = '';
      pairs.forEach((p) => {
        const k = childByLocalName(p, 'key');
        const u = childByLocalName(p, 'styleUrl');
        if (k && k.textContent.trim() === 'normal' && u) normalUrl = u.textContent.trim();
      });
      if (normalUrl && stylesById.has(normalUrl)) {
        stylesById.set('#' + id, stylesById.get(normalUrl));
      }
    });

    const buckets = {
      point: { features: [], style: null },
      line: { features: [], style: null },
      polygon: { features: [], style: null }
    };

    const nowIso = new Date().toISOString();
    const placemarks = allByLocalName(doc, 'Placemark');

    function extractGeoms(node, acc) {
      for (let i = 0; i < node.childNodes.length; i++) {
        const ch = node.childNodes[i];
        if (ch.nodeType !== 1) continue;
        const ln = (ch.localName || ch.nodeName).toLowerCase();
        if (ln === 'point') {
          const c = childByLocalName(ch, 'coordinates');
          const pts = c ? parseKmlCoords(c.textContent) : [];
          if (pts.length) acc.points.push(...pts);
        } else if (ln === 'linestring') {
          const c = childByLocalName(ch, 'coordinates');
          const pts = c ? parseKmlCoords(c.textContent) : [];
          if (pts.length >= 2) acc.lines.push(pts);
        } else if (ln === 'polygon') {
          const outerEl = childByLocalName(ch, 'outerBoundaryIs');
          const outerLr = outerEl ? childByLocalName(outerEl, 'LinearRing') : null;
          const outerCoord = outerLr ? childByLocalName(outerLr, 'coordinates') : null;
          const outerRing = outerCoord ? closeRingCoords(parseKmlCoords(outerCoord.textContent)) : null;
          if (outerRing) {
            const rings = [outerRing];
            childrenByLocalName(ch, 'innerBoundaryIs').forEach((inEl) => {
              const lr = childByLocalName(inEl, 'LinearRing');
              const ic = lr ? childByLocalName(lr, 'coordinates') : null;
              const ring = ic ? closeRingCoords(parseKmlCoords(ic.textContent)) : null;
              if (ring) rings.push(ring);
            });
            acc.polygons.push(rings);
          }
        } else if (ln === 'multigeometry') {
          extractGeoms(ch, acc);
        }
      }
    }

    placemarks.forEach((pm) => {
      const props = {
        uid: makeUid('kml'),
        deleted: false,
        updated: nowIso
      };
      const nameEl = childByLocalName(pm, 'name');
      if (nameEl && nameEl.textContent.trim()) props.Name = nameEl.textContent.trim();
      const descEl = childByLocalName(pm, 'description');
      if (descEl && descEl.textContent.trim()) props.Description = descEl.textContent.trim();

      // Parent folder name (helpful metadata)
      let pNode = pm.parentNode;
      while (pNode && pNode.nodeType === 1) {
        if ((pNode.localName || pNode.nodeName).toLowerCase() === 'folder') {
          const fn = childByLocalName(pNode, 'name');
          if (fn && fn.textContent.trim()) {
            props.Folder = fn.textContent.trim();
            break;
          }
        }
        pNode = pNode.parentNode;
      }

      // ExtendedData (<Data name="..."><value>...</value></Data> & <SimpleData name="...">...</SimpleData>)
      const extEl = childByLocalName(pm, 'ExtendedData');
      if (extEl) {
        allByLocalName(extEl, 'Data').forEach((d) => {
          const k = d.getAttribute('name');
          const v = childByLocalName(d, 'value');
          if (k && v) props[k] = v.textContent.trim();
        });
        allByLocalName(extEl, 'SimpleData').forEach((sd) => {
          const k = sd.getAttribute('name');
          if (k) props[k] = sd.textContent.trim();
        });
      }

      // Resolve style
      let pmStyle = null;
      const inlineStyle = childByLocalName(pm, 'Style');
      if (inlineStyle) {
        pmStyle = parseStyleNode(inlineStyle);
      } else {
        const su = childByLocalName(pm, 'styleUrl');
        if (su) {
          const key = su.textContent.trim();
          pmStyle = stylesById.get(key) || stylesById.get('#' + key.replace(/^#/, '')) || null;
        }
      }

      const acc = { points: [], lines: [], polygons: [] };
      extractGeoms(pm, acc);

      if (acc.points.length) {
        buckets.point.features.push({
          type: 'Feature',
          properties: { ...props, uid: makeUid('kml_pt') },
          geometry: { type: 'MultiPoint', coordinates: acc.points }
        });
        if (!buckets.point.style && pmStyle) buckets.point.style = pmStyle;
      }
      if (acc.lines.length) {
        buckets.line.features.push({
          type: 'Feature',
          properties: { ...props, uid: makeUid('kml_ln') },
          geometry: { type: 'MultiLineString', coordinates: acc.lines }
        });
        if (!buckets.line.style && pmStyle) buckets.line.style = pmStyle;
      }
      if (acc.polygons.length) {
        buckets.polygon.features.push({
          type: 'Feature',
          properties: { ...props, uid: makeUid('kml_py') },
          geometry: { type: 'MultiPolygon', coordinates: acc.polygons }
        });
        if (!buckets.polygon.style && pmStyle) buckets.polygon.style = pmStyle;
      }
    });

    const baseName = stripExt(filename);
    const activeKinds = ['polygon', 'line', 'point'].filter((k) => buckets[k].features.length > 0);
    if (!activeKinds.length) throw new Error(`No supported geometries found in "${filename}".`);

    const isMixed = activeKinds.length > 1;
    const suffixMap = { point: 'Points', line: 'Lines', polygon: 'Polygons' };
    const layers = activeKinds.map((kind) => {
      const b = buckets[kind];
      const st = b.style || {};
      const opts = { geometryType: kind };
      if (kind === 'polygon') {
        if (st.fillColor) opts.fillColor = st.fillColor;
        if (st.fillOpacity !== undefined) opts.fillOpacity = st.fillOpacity;
        if (st.strokeColor) opts.strokeColor = st.strokeColor;
        if (st.strokeWidth !== undefined) opts.strokeWidth = st.strokeWidth;
      } else if (kind === 'line') {
        if (st.strokeColor) opts.strokeColor = st.strokeColor;
        if (st.strokeWidth !== undefined) opts.strokeWidth = st.strokeWidth;
      } else if (kind === 'point') {
        if (st.pointColor || st.fillColor || st.strokeColor) {
          opts.fillColor = st.pointColor || st.fillColor || st.strokeColor;
        }
      }
      return {
        name: isMixed ? `${baseName}_${suffixMap[kind]}` : baseName,
        group: isMixed ? baseName : '',
        geometryType: kind,
        features: b.features,
        styleOptions: opts
      };
    });

    return { layers, groupName: isMixed ? baseName : '' };
  }

  async function unzipKmzToKmlText(arrayBuffer, filename) {
    const entries = await readZipEntries(arrayBuffer);
    const kmlEntry = entries.find((e) => /^doc\.kml$/i.test(e.name)) ||
      entries.find((e) => /\.kml$/i.test(e.name));
    if (!kmlEntry) throw new Error(`No .kml file found inside KMZ "${filename}".`);
    return decodeSmartText(kmlEntry.data);
  }

  async function parseKmzBytes(arrayBuffer, filename) {
    const kmlText = await runIoWorkerOrLocal('unzipKmzToKmlText', unzipKmzToKmlText, [arrayBuffer, filename]);
    return parseKmlText(kmlText, filename);
  }

  function exportLayersToKml(layers, docTitle) {
    const geo = getGeo();
    const styleDefs = [];
    const folders = [];

    layers.forEach((lyr, li) => {
      const kind = (lyr.geometryType || 'polygon').toLowerCase();
      const s = (lyr.symbology && lyr.symbology.single) || {};
      const fillHex = s.fillColor || '#2563eb';
      const fillOp = s.fillOpacity !== undefined ? Number(s.fillOpacity) : 0.35;
      const strokeHex = s.strokeColor || fillHex;
      const strokeW = Math.max(1, Number(s.strokeWidth) || 2);
      const styleId = `tgis_st_${li}`;

      if (kind === 'point') {
        styleDefs.push(`
    <Style id="${styleId}">
      <IconStyle>
        <color>${hexAlphaToKmlColor(fillHex, 1)}</color>
        <scale>1.0</scale>
        <Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon>
      </IconStyle>
    </Style>`);
      } else if (kind === 'line') {
        styleDefs.push(`
    <Style id="${styleId}">
      <LineStyle>
        <color>${hexAlphaToKmlColor(strokeHex, 1)}</color>
        <width>${strokeW.toFixed(1)}</width>
      </LineStyle>
    </Style>`);
      } else {
        styleDefs.push(`
    <Style id="${styleId}">
      <LineStyle>
        <color>${hexAlphaToKmlColor(strokeHex, 1)}</color>
        <width>${strokeW.toFixed(1)}</width>
      </LineStyle>
      <PolyStyle>
        <color>${hexAlphaToKmlColor(fillHex, fillOp)}</color>
        <fill>${fillOp > 0 ? 1 : 0}</fill>
        <outline>${strokeW > 0 ? 1 : 0}</outline>
      </PolyStyle>
    </Style>`);
      }

      const live = (lyr.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
      const lblField = (lyr.labels && lyr.labels.field) || '';

      const placemarks = live.map((f, fi) => {
        const props = f.properties || {};
        const pName = (lblField && props[lblField]) || props.Name || props.name || props.Block_Code || props.SHEET_NAME || `${lyr.name}_${fi + 1}`;
        const extData = Object.keys(props)
          .filter((k) => k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_'))
          .map((k) => `<Data name="${escXml(k)}"><value>${escXml(props[k])}</value></Data>`)
          .join('');

        const fKind = geo.geomKindOf(f.geometry);
        let geomXml = '';
        if (fKind === 'point') {
          const pts = f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates;
          const parts = pts.map((pt) => `<Point><coordinates>${Number(pt[0]).toFixed(6)},${Number(pt[1]).toFixed(6)},0</coordinates></Point>`);
          geomXml = parts.length === 1 ? parts[0] : `<MultiGeometry>${parts.join('')}</MultiGeometry>`;
        } else if (fKind === 'line') {
          const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
          const parts = lines.map((ln) => `<LineString><tessellate>1</tessellate><coordinates>${ln.map((pt) => `${Number(pt[0]).toFixed(6)},${Number(pt[1]).toFixed(6)},0`).join(' ')}</coordinates></LineString>`);
          geomXml = parts.length === 1 ? parts[0] : `<MultiGeometry>${parts.join('')}</MultiGeometry>`;
        } else {
          const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
          const parts = polys.map((poly) => {
            if (!poly || !poly.length) return '';
            const ringStr = (r) => r.map((pt) => `${Number(pt[0]).toFixed(6)},${Number(pt[1]).toFixed(6)},0`).join(' ');
            const outer = `<outerBoundaryIs><LinearRing><coordinates>${ringStr(poly[0])}</coordinates></LinearRing></outerBoundaryIs>`;
            const inners = poly.slice(1).map((h) => `<innerBoundaryIs><LinearRing><coordinates>${ringStr(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('');
            return `<Polygon><tessellate>1</tessellate>${outer}${inners}</Polygon>`;
          }).filter(Boolean);
          geomXml = parts.length === 1 ? parts[0] : `<MultiGeometry>${parts.join('')}</MultiGeometry>`;
        }

        return `
      <Placemark>
        <name>${escXml(pName)}</name>
        <styleUrl>#${styleId}</styleUrl>
        ${extData ? `<ExtendedData>${extData}</ExtendedData>` : ''}
        ${geomXml}
      </Placemark>`;
      }).join('');

      folders.push(`
    <Folder>
      <name>${escXml(lyr.name)}</name>${placemarks}
    </Folder>`);
    });

    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escXml(docTitle || 'TGIS Export')}</name>${styleDefs.join('')}${folders.join('')}
  </Document>
</kml>`;
  }

  function exportLayersToKmz(layers, docTitle) {
    const kmlText = exportLayersToKml(layers, docTitle);
    return buildZipBytes([{ name: 'doc.kml', data: kmlText }]);
  }

  // --------------------------------------------------------------------------
  // 3. Shapefile (.shp + .shx + .dbf + .prj + .cpg) Reader & Writer
  // --------------------------------------------------------------------------
  const WGS84_PRJ = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

  function ringSignedArea(ring) {
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
    }
    return sum / 2; // > 0 = clockwise (SHP outer ring), < 0 = CCW (SHP hole)
  }

  function pointInRingSimple(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > pt[1]) !== (yj > pt[1])) &&
        (pt[0] < ((xj - xi) * (pt[1] - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function detectPrjUtmZone(prjText) {
    const t = String(prjText || '');
    if (!t) return null;
    if (/UTM[_\s]*Zone[_\s]*47N|EPSG.*?32647|EPSG.*?24047|Zone_47N/i.test(t)) return 47;
    if (/UTM[_\s]*Zone[_\s]*48N|EPSG.*?32648|EPSG.*?24048|Zone_48N/i.test(t)) return 48;
    const m = t.match(/UTM[_\s]*Zone[_\s]*(\d{1,2})N/i);
    if (m) return parseInt(m[1], 10);
    return null;
  }

  function detectPrjCrs(prjText) {
    const t = String(prjText || '');
    if (!t) return null;
    if (/3857|900913|Pseudo[\s_-]*Mercator|Popular[\s_-]*Visualisation|Web[\s_-]*Mercator/i.test(t)) {
      return { datum: 'webmercator', srsId: 3857, utmZone: null };
    }
    const isIndian1975 = /Indian[\s_-]*1975|Everest|EPSG.*?24047|EPSG.*?24048|EPSG.*?4240/i.test(t);
    const zone = detectPrjUtmZone(t);
    if (isIndian1975) {
      if (zone) return { datum: 'indian1975', srsId: zone === 48 ? 24048 : 24047, utmZone: zone };
      return { datum: 'indian1975', srsId: 4240, utmZone: null };
    }
    if (zone) {
      return { datum: 'wgs84', srsId: 32600 + zone, utmZone: zone };
    }
    return null;
  }

  function parseDbfBytes(dbfBytes, cpgHint) {
    const bytes = dbfBytes instanceof Uint8Array ? dbfBytes : new Uint8Array(dbfBytes);
    if (bytes.length < 32) return [];
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numRecords = dv.getUint32(4, true);
    const headerLen = dv.getUint16(8, true);
    const recordLen = dv.getUint16(10, true);
    const ldid = bytes[29];
    const effectiveCpg = cpgHint || (ldid === 0x57 || ldid === 0x7c ? 'windows-874' : '');

    const fields = [];
    let pos = 32;
    while (pos + 32 <= headerLen && bytes[pos] !== 0x0d) {
      let nameEnd = pos;
      while (nameEnd < pos + 11 && bytes[nameEnd] !== 0) nameEnd++;
      const fieldName = decodeSmartText(bytes.subarray(pos, nameEnd), effectiveCpg).trim();
      const fieldType = String.fromCharCode(bytes[pos + 11]);
      const fieldLen = bytes[pos + 16];
      const fieldDec = bytes[pos + 17];
      fields.push({ name: fieldName || `F_${fields.length}`, type: fieldType, len: fieldLen, dec: fieldDec });
      pos += 32;
    }

    const records = [];
    let recPos = headerLen;
    for (let r = 0; r < numRecords; r++) {
      if (recPos + recordLen > bytes.length) break;
      const flag = bytes[recPos];
      const row = {};
      let fOff = recPos + 1;
      for (let fi = 0; fi < fields.length; fi++) {
        const f = fields[fi];
        const rawSlice = bytes.subarray(fOff, fOff + f.len);
        // Strip NULs and trailing spaces
        let end = rawSlice.length;
        while (end > 0 && (rawSlice[end - 1] === 0 || rawSlice[end - 1] === 0x20)) end--;
        let start = 0;
        while (start < end && rawSlice[start] === 0x20) start++;
        const str = decodeSmartText(rawSlice.subarray(start, end), effectiveCpg);
        if (f.type === 'N' || f.type === 'F') {
          const n = str === '' ? '' : Number(str);
          row[f.name] = (str !== '' && isFinite(n)) ? n : str;
        } else if (f.type === 'D' && /^\d{8}$/.test(str)) {
          row[f.name] = `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
        } else if (f.type === 'L') {
          row[f.name] = /^[YyTt1]$/.test(str) ? 'true' : (/^[NnFf0]$/.test(str) ? 'false' : '');
        } else {
          row[f.name] = str;
        }
        fOff += f.len;
      }
      if (flag !== 0x2a) records.push(row);
      else records.push(null);
      recPos += recordLen;
    }
    return records;
  }

  function parseShpRecordGeometry(dv, offset, shapeType, coordTransform) {
    const tr = (x, y) => coordTransform ? coordTransform(x, y) : [x, y];
    if (shapeType === 0) return null;

    if (shapeType === 1 || shapeType === 11 || shapeType === 21) {
      const x = dv.getFloat64(offset, true);
      const y = dv.getFloat64(offset + 8, true);
      if (!isFinite(x) || !isFinite(y)) return null;
      return { kind: 'point', geometry: { type: 'MultiPoint', coordinates: [tr(x, y)] } };
    }

    if (shapeType === 8 || shapeType === 18 || shapeType === 28) {
      const numPts = dv.getInt32(offset + 32, true);
      const pts = [];
      let p = offset + 36;
      for (let i = 0; i < numPts; i++) {
        pts.push(tr(dv.getFloat64(p, true), dv.getFloat64(p + 8, true)));
        p += 16;
      }
      return pts.length ? { kind: 'point', geometry: { type: 'MultiPoint', coordinates: pts } } : null;
    }

    if (shapeType === 3 || shapeType === 13 || shapeType === 23 || shapeType === 5 || shapeType === 15 || shapeType === 25) {
      const isPoly = (shapeType === 5 || shapeType === 15 || shapeType === 25);
      const numParts = dv.getInt32(offset + 32, true);
      const numPts = dv.getInt32(offset + 36, true);
      const parts = [];
      let p = offset + 40;
      for (let i = 0; i < numParts; i++) {
        parts.push(dv.getInt32(p, true));
        p += 4;
      }
      const allPts = [];
      for (let i = 0; i < numPts; i++) {
        allPts.push(tr(dv.getFloat64(p, true), dv.getFloat64(p + 8, true)));
        p += 16;
      }
      const rings = [];
      for (let i = 0; i < numParts; i++) {
        const start = parts[i];
        const end = (i + 1 < numParts) ? parts[i + 1] : numPts;
        const seq = allPts.slice(start, end);
        if (isPoly) {
          const closed = closeRingCoords(seq);
          if (closed) rings.push(closed);
        } else if (seq.length >= 2) {
          rings.push(seq);
        }
      }
      if (!rings.length) return null;
      if (!isPoly) {
        return { kind: 'line', geometry: { type: 'MultiLineString', coordinates: rings } };
      }

      // Group SHP outer rings (CW -> signedArea >= 0) and holes (CCW -> signedArea < 0)
      const outers = [];
      const holes = [];
      rings.forEach((r) => {
        if (ringSignedArea(r) >= 0) outers.push([r]);
        else holes.push(r);
      });
      if (!outers.length) {
        // Fallback: some non-compliant SHPs store CCW outers
        holes.forEach((r) => outers.push([r]));
      } else if (holes.length) {
        const computeRingBox = (ring) => {
          if (global.TGISSpatialIndex && global.TGISSpatialIndex.bboxOfRing) {
            return global.TGISSpatialIndex.bboxOfRing(ring);
          }
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (let i = 0; i < ring.length; i++) {
            const p = ring[i];
            if (p[0] < minX) minX = p[0];
            if (p[1] < minY) minY = p[1];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] > maxY) maxY = p[1];
          }
          return [minX, minY, maxX, maxY];
        };
        const outerMeta = outers.map((o) => ({ poly: o, bbox: computeRingBox(o[0]) }));
        const outerIdx = (global.TGISSpatialIndex && outerMeta.length >= 24)
          ? global.TGISSpatialIndex.createSpatialIndex(outerMeta, (m) => m.bbox)
          : null;
        holes.forEach((h) => {
          const testPt = h[0];
          const cands = outerIdx ? outerIdx.queryPoint(testPt[0], testPt[1]) : outerMeta;
          let parent = null;
          for (let i = 0; i < cands.length; i++) {
            const c = cands[i];
            const b = c.bbox;
            if (!outerIdx && (testPt[0] < b[0] || testPt[0] > b[2] || testPt[1] < b[1] || testPt[1] > b[3])) continue;
            if (pointInRingSimple(testPt, c.poly[0])) {
              parent = c.poly;
              break;
            }
          }
          if (parent) parent.push(h);
          else outers.push([h]);
        });
      }
      return { kind: 'polygon', geometry: { type: 'MultiPolygon', coordinates: outers } };
    }

    return null;
  }

  function parseSingleShapefile(shpBytes, dbfBytes, prjText, cpgText, layerName, defaultUtmZone) {
    const geo = getGeo();
    const bytes = shpBytes instanceof Uint8Array ? shpBytes : new Uint8Array(shpBytes);
    if (bytes.length < 100) throw new Error(`Invalid Shapefile "${layerName}" (too small).`);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const fileCode = dv.getInt32(0, false);
    if (fileCode !== 9994) throw new Error(`Invalid Shapefile header in "${layerName}".`);

    const minX = dv.getFloat64(36, true);
    const minY = dv.getFloat64(44, true);
    const maxX = dv.getFloat64(52, true);
    const maxY = dv.getFloat64(60, true);

    const prjCrs = detectPrjCrs(prjText);
    const isOutsideWgs84 = Math.abs(minX) > 180 || Math.abs(maxX) > 180 || Math.abs(minY) > 90 || Math.abs(maxY) > 90;
    let utmZone = (prjCrs && prjCrs.utmZone) || null;
    let coordTransform = null;

    if (prjCrs && prjCrs.datum === 'webmercator') {
      coordTransform = (x, y) => geo.webMercatorToWgs84(x, y);
    } else if (prjCrs && prjCrs.datum === 'indian1975') {
      if (isOutsideWgs84) {
        utmZone = utmZone || Number(defaultUtmZone) || 47;
        coordTransform = (x, y) => geo.indian1975UtmToWgs84(x, y, utmZone);
      } else {
        coordTransform = (x, y) => geo.indian1975GeoToWgs84(x, y);
      }
    } else if (utmZone) {
      coordTransform = (x, y) => geo.utmToWgs84(x, y, utmZone);
    } else if (isOutsideWgs84) {
      if ((Math.abs(minX) > 1000000 || Math.abs(maxX) > 1000000) && Math.abs(maxX) <= 20037508.5 && Math.abs(maxY) <= 20037508.5) {
        coordTransform = (x, y) => geo.webMercatorToWgs84(x, y);
      } else {
        utmZone = Number(defaultUtmZone) || 47;
        coordTransform = (x, y) => geo.utmToWgs84(x, y, utmZone);
      }
    }

    const dbfRows = dbfBytes ? parseDbfBytes(dbfBytes, cpgText) : [];
    const features = [];
    let detectedKind = null;
    const nowIso = new Date().toISOString();

    let pos = 100;
    let recIdx = 0;
    while (pos + 8 <= bytes.length) {
      const contentWords = dv.getInt32(pos + 4, false);
      const contentBytes = contentWords * 2;
      pos += 8;
      if (contentBytes < 4 || pos + contentBytes > bytes.length) break;

      const recType = dv.getInt32(pos, true);
      const parsed = parseShpRecordGeometry(dv, pos + 4, recType, coordTransform);
      const attrs = (dbfRows[recIdx] && typeof dbfRows[recIdx] === 'object') ? dbfRows[recIdx] : {};
      if (parsed && parsed.geometry) {
        if (!detectedKind) detectedKind = parsed.kind;
        features.push({
          type: 'Feature',
          properties: {
            uid: makeUid('shp'),
            deleted: false,
            updated: nowIso,
            ...attrs
          },
          geometry: parsed.geometry
        });
      }
      pos += contentBytes;
      recIdx++;
    }

    if (!features.length) throw new Error(`No geometries found in Shapefile "${layerName}".`);
    const resolvedSrsId = (prjCrs && prjCrs.srsId) || (utmZone ? (32600 + utmZone) : 4326);
    return {
      name: layerName,
      geometryType: detectedKind || 'polygon',
      features,
      utmConverted: utmZone || null,
      sourceSrsId: resolvedSrsId
    };
  }

  async function parseShapefileZip(arrayBuffer, filename, defaultUtmZone) {
    const entries = await readZipEntries(arrayBuffer);
    const groups = new Map();

    entries.forEach((e) => {
      const m = e.name.match(/^(.*)\.(shp|dbf|prj|cpg)$/i);
      if (!m) return;
      const key = m[1].toLowerCase();
      const ext = m[2].toLowerCase();
      if (!groups.has(key)) {
        const base = m[1].split(/[\/\\]/).pop() || stripExt(filename);
        groups.set(key, { baseName: base });
      }
      groups.get(key)[ext] = e.data;
    });

    const shpGroups = Array.from(groups.values()).filter((g) => g.shp);
    if (!shpGroups.length) throw new Error(`No .shp file found inside "${filename}".`);

    const zipBase = stripExt(filename);
    const isMulti = shpGroups.length > 1;
    const layers = shpGroups.map((g) => {
      const prjText = g.prj ? decodeSmartText(g.prj) : '';
      const cpgText = g.cpg ? decodeSmartText(g.cpg).trim() : '';
      const parsed = parseSingleShapefile(g.shp, g.dbf || null, prjText, cpgText, g.baseName, defaultUtmZone);
      return {
        ...parsed,
        group: isMulti ? zipBase : ''
      };
    });
    return { layers, groupName: isMulti ? zipBase : '' };
  }

  // Binary Shapefile Writer (WGS84 EPSG:4326 + UTF-8 DBF + .prj + .cpg)
  function buildDbfBytes(features) {
    const keySet = new Set();
    features.forEach((f) => {
      const p = (f && f.properties) || {};
      Object.keys(p).forEach((k) => {
        if (k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_')) keySet.add(k);
      });
    });
    const rawKeys = Array.from(keySet);
    if (!rawKeys.length) rawKeys.push('ID');

    const usedNames = new Set();
    const fields = rawKeys.map((k, idx) => {
      // DBF field names max 10 bytes ASCII
      let shortName = String(k).replace(/[^\x20-\x7e]/g, '_').replace(/\s+/g, '_').slice(0, 10) || `F${idx + 1}`;
      let uniq = shortName;
      let n = 1;
      while (usedNames.has(uniq.toUpperCase())) {
        const suf = String(n++);
        uniq = shortName.slice(0, 10 - suf.length) + suf;
      }
      usedNames.add(uniq.toUpperCase());

      let maxLen = 10;
      let isNum = true;
      let hasDec = false;
      let nonEmpty = false;
      features.forEach((f) => {
        const v = f.properties ? f.properties[k] : '';
        if (v === undefined || v === null || v === '') return;
        nonEmpty = true;
        const s = String(v);
        const bLen = textEnc.encode(s).length;
        if (bLen > maxLen) maxLen = bLen;
        if (typeof v !== 'number' && !/^-?\d+(\.\d+)?$/.test(s.trim())) {
          isNum = false;
        } else if (s.includes('.')) {
          hasDec = true;
        }
      });

      if (nonEmpty && isNum) {
        return { srcKey: k, name: uniq, type: 'N', len: hasDec ? 19 : 14, dec: hasDec ? 6 : 0 };
      }
      return { srcKey: k, name: uniq, type: 'C', len: Math.min(254, Math.max(10, maxLen)), dec: 0 };
    });

    const headerLen = 32 + fields.length * 32 + 1;
    const recordLen = 1 + fields.reduce((s, f) => s + f.len, 0);
    const totalBytes = headerLen + features.length * recordLen + 1;
    const out = new Uint8Array(totalBytes);
    const dv = new DataView(out.buffer);
    const now = new Date();

    out[0] = 3; // dBASE III
    out[1] = Math.max(0, now.getFullYear() - 1900) & 0xff;
    out[2] = now.getMonth() + 1;
    out[3] = now.getDate();
    dv.setUint32(4, features.length, true);
    dv.setUint16(8, headerLen, true);
    dv.setUint16(10, recordLen, true);
    out[29] = 0x00; // UTF-8 via companion .cpg

    let pos = 32;
    fields.forEach((f) => {
      const nb = textEnc.encode(f.name);
      out.set(nb.subarray(0, 10), pos);
      out[pos + 11] = f.type.charCodeAt(0);
      out[pos + 16] = f.len;
      out[pos + 17] = f.dec;
      pos += 32;
    });
    out[pos++] = 0x0d;

    features.forEach((feat, ri) => {
      out[pos++] = 0x20; // active record
      fields.forEach((f) => {
        const rawVal = feat.properties && feat.properties[f.srcKey] !== undefined ? feat.properties[f.srcKey] : (f.srcKey === 'ID' ? (ri + 1) : '');
        const str = rawVal === null || rawVal === undefined ? '' : (
          f.type === 'N' && rawVal !== '' && isFinite(Number(rawVal))
            ? (f.dec > 0 ? Number(rawVal).toFixed(f.dec) : String(Math.round(Number(rawVal))))
            : String(rawVal)
        );
        const valBytes = textEnc.encode(str);
        out.fill(0x20, pos, pos + f.len);
        if (f.type === 'N') {
          const copyLen = Math.min(f.len, valBytes.length);
          out.set(valBytes.subarray(0, copyLen), pos + f.len - copyLen);
        } else {
          out.set(valBytes.subarray(0, Math.min(f.len, valBytes.length)), pos);
        }
        pos += f.len;
      });
    });
    out[pos] = 0x1a; // EOF marker
    return out;
  }

  function buildShpAndShxForLayer(layer) {
    const geo = getGeo();
    const kind = (layer.geometryType || 'polygon').toLowerCase();
    const shapeType = kind === 'point' ? 1 : (kind === 'line' ? 3 : 5);
    const live = (layer.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
    if (!live.length) return null;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const recBuffers = [];
    const exportedFeats = [];

    live.forEach((feat) => {
      const fKind = geo.geomKindOf(feat.geometry);
      if (shapeType === 1 && fKind === 'point') {
        const pts = feat.geometry.type === 'Point' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
        const pt = pts[0];
        if (!pt || !isFinite(pt[0]) || !isFinite(pt[1])) return;
        const x = Number(pt[0]), y = Number(pt[1]);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        const buf = new Uint8Array(20);
        const dv = new DataView(buf.buffer);
        dv.setInt32(0, 1, true);
        dv.setFloat64(4, x, true);
        dv.setFloat64(12, y, true);
        recBuffers.push(buf);
        exportedFeats.push(feat);
      } else if (shapeType === 3 && fKind === 'line') {
        const lines = feat.geometry.type === 'LineString' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
        const valid = lines.filter((l) => Array.isArray(l) && l.length >= 2);
        if (!valid.length) return;
        const parts = [];
        const pts = [];
        let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
        valid.forEach((ln) => {
          parts.push(pts.length);
          ln.forEach(([x, y]) => {
            pts.push([Number(x), Number(y)]);
            if (x < rMinX) rMinX = x; if (x > rMaxX) rMaxX = x;
            if (y < rMinY) rMinY = y; if (y > rMaxY) rMaxY = y;
          });
        });
        if (rMinX < minX) minX = rMinX; if (rMaxX > maxX) maxX = rMaxX;
        if (rMinY < minY) minY = rMinY; if (rMaxY > maxY) maxY = rMaxY;
        const buf = new Uint8Array(44 + parts.length * 4 + pts.length * 16);
        const dv = new DataView(buf.buffer);
        dv.setInt32(0, 3, true);
        dv.setFloat64(4, rMinX, true); dv.setFloat64(12, rMinY, true);
        dv.setFloat64(20, rMaxX, true); dv.setFloat64(28, rMaxY, true);
        dv.setInt32(36, parts.length, true);
        dv.setInt32(40, pts.length, true);
        let p = 44;
        parts.forEach((idx) => { dv.setInt32(p, idx, true); p += 4; });
        pts.forEach(([x, y]) => { dv.setFloat64(p, x, true); dv.setFloat64(p + 8, y, true); p += 16; });
        recBuffers.push(buf);
        exportedFeats.push(feat);
      } else if (shapeType === 5 && fKind === 'polygon') {
        const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
        const parts = [];
        const pts = [];
        let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
        polys.forEach((poly) => {
          poly.forEach((ring, ri) => {
            const closed = closeRingCoords(ring);
            if (!closed) return;
            // Enforce SHP winding: outer ring CW (signedArea >= 0), holes CCW (signedArea < 0)
            const area = ringSignedArea(closed);
            const ordered = ((ri === 0 && area < 0) || (ri > 0 && area > 0)) ? [...closed].reverse() : closed;
            parts.push(pts.length);
            ordered.forEach(([x, y]) => {
              pts.push([Number(x), Number(y)]);
              if (x < rMinX) rMinX = x; if (x > rMaxX) rMaxX = x;
              if (y < rMinY) rMinY = y; if (y > rMaxY) rMaxY = y;
            });
          });
        });
        if (!parts.length) return;
        if (rMinX < minX) minX = rMinX; if (rMaxX > maxX) maxX = rMaxX;
        if (rMinY < minY) minY = rMinY; if (rMaxY > maxY) maxY = rMaxY;
        const buf = new Uint8Array(44 + parts.length * 4 + pts.length * 16);
        const dv = new DataView(buf.buffer);
        dv.setInt32(0, 5, true);
        dv.setFloat64(4, rMinX, true); dv.setFloat64(12, rMinY, true);
        dv.setFloat64(20, rMaxX, true); dv.setFloat64(28, rMaxY, true);
        dv.setInt32(36, parts.length, true);
        dv.setInt32(40, pts.length, true);
        let p = 44;
        parts.forEach((idx) => { dv.setInt32(p, idx, true); p += 4; });
        pts.forEach(([x, y]) => { dv.setFloat64(p, x, true); dv.setFloat64(p + 8, y, true); p += 16; });
        recBuffers.push(buf);
        exportedFeats.push(feat);
      }
    });

    if (!recBuffers.length) return null;
    if (!isFinite(minX)) { minX = minY = maxX = maxY = 0; }

    const shpTotalBytes = 100 + recBuffers.reduce((s, b) => s + 8 + b.length, 0);
    const shxTotalBytes = 100 + recBuffers.length * 8;
    const shp = new Uint8Array(shpTotalBytes);
    const shx = new Uint8Array(shxTotalBytes);

    function writeHeader(arr, totalBytes) {
      const dv = new DataView(arr.buffer);
      dv.setInt32(0, 9994, false);
      dv.setInt32(24, totalBytes / 2, false);
      dv.setInt32(28, 1000, true);
      dv.setInt32(32, shapeType, true);
      dv.setFloat64(36, minX, true);
      dv.setFloat64(44, minY, true);
      dv.setFloat64(52, maxX, true);
      dv.setFloat64(60, maxY, true);
    }

    writeHeader(shp, shpTotalBytes);
    writeHeader(shx, shxTotalBytes);

    const shpDv = new DataView(shp.buffer);
    const shxDv = new DataView(shx.buffer);
    let shpPos = 100;
    let shxPos = 100;
    recBuffers.forEach((buf, idx) => {
      shxDv.setInt32(shxPos, shpPos / 2, false);
      shxDv.setInt32(shxPos + 4, buf.length / 2, false);
      shxPos += 8;

      shpDv.setInt32(shpPos, idx + 1, false);
      shpDv.setInt32(shpPos + 4, buf.length / 2, false);
      shp.set(buf, shpPos + 8);
      shpPos += 8 + buf.length;
    });

    const dbf = buildDbfBytes(exportedFeats);
    return { shp, shx, dbf, count: exportedFeats.length };
  }

  function exportLayersToShapefileZip(layers) {
    const entries = [];
    const usedBases = new Set();
    layers.forEach((lyr, idx) => {
      const built = buildShpAndShxForLayer(lyr);
      if (!built) return;
      let base = sanitizeFilename(lyr.name, `Layer_${idx + 1}`);
      let uniq = base;
      let n = 2;
      while (usedBases.has(uniq.toLowerCase())) uniq = `${base}_${n++}`;
      usedBases.add(uniq.toLowerCase());

      entries.push({ name: `${uniq}.shp`, data: built.shp });
      entries.push({ name: `${uniq}.shx`, data: built.shx });
      entries.push({ name: `${uniq}.dbf`, data: built.dbf });
      entries.push({ name: `${uniq}.prj`, data: WGS84_PRJ });
      entries.push({ name: `${uniq}.cpg`, data: 'UTF-8' });
    });
    if (!entries.length) throw new Error('No exportable features in the selected layers.');
    return buildZipBytes(entries);
  }

  // --------------------------------------------------------------------------
  // 4. Tabular Coordinate Parser (CSV / TXT / TSV / XLSX) & Point Builder
  // --------------------------------------------------------------------------
  function normalizeTableHeaders(rawHeaderRow, colCount) {
    const used = new Set();
    const out = [];
    const len = Math.max(colCount || 0, Array.isArray(rawHeaderRow) ? rawHeaderRow.length : 0);
    for (let i = 0; i < len; i++) {
      const base = (rawHeaderRow && rawHeaderRow[i] !== undefined && String(rawHeaderRow[i]).trim() !== '')
        ? String(rawHeaderRow[i]).trim()
        : `Col_${i + 1}`;
      let uniq = base;
      let n = 2;
      while (used.has(uniq)) uniq = `${base}_${n++}`;
      used.add(uniq);
      out.push(uniq);
    }
    return out;
  }

  function extractTableFromRawRows(rawRows, hasHeader) {
    const nonEmpty = (Array.isArray(rawRows) ? rawRows : []).filter((r) =>
      Array.isArray(r) && r.some((c) => c !== undefined && c !== null && String(c).trim() !== '')
    );
    const useHeader = hasHeader !== false;
    if (useHeader && nonEmpty.length < 2) {
      throw new Error('Table must have at least a header row and 1 data row (or uncheck "First row is header").');
    }
    if (!useHeader && nonEmpty.length < 1) {
      throw new Error('Table has no data rows.');
    }
    let maxCols = 0;
    for (let i = 0; i < nonEmpty.length; i++) {
      if (nonEmpty[i].length > maxCols) maxCols = nonEmpty[i].length;
    }
    const headers = useHeader
      ? normalizeTableHeaders(nonEmpty[0], maxCols)
      : normalizeTableHeaders([], maxCols);
    const body = useHeader ? nonEmpty.slice(1) : nonEmpty;
    const dataRows = body.map((r) => {
      const obj = {};
      for (let i = 0; i < headers.length; i++) {
        const v = r[i];
        obj[headers[i]] = (v !== undefined && v !== null) ? String(v).trim() : '';
      }
      return obj;
    });
    return { headers, rows: dataRows, hasHeader: useHeader, rawRowCount: nonEmpty.length };
  }

  function detectTextDelimiter(text) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 5);
    if (!lines.length) return ',';
    const candidates = ['\t', ';', ',', '|'];
    const counts = { '\t': 0, ';': 0, ',': 0, '|': 0 };
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') { inQ = !inQ; continue; }
        if (!inQ && counts[ch] !== undefined) counts[ch]++;
      }
    }
    let bestDelim = ',';
    let bestCnt = 0;
    for (let i = 0; i < candidates.length; i++) {
      const d = candidates[i];
      if (counts[d] > bestCnt) {
        bestCnt = counts[d];
        bestDelim = d;
      }
    }
    if (bestCnt > 0) return bestDelim;
    // No standard delimiter found -> check whitespace-separated survey TXT
    const wsCols = lines[0].split(/\s+/).filter(Boolean).length;
    if (wsCols >= 2) return ' ';
    return ',';
  }

  function parseWhitespaceRows(text) {
    const lines = String(text || '').split(/\r?\n/);
    const rows = [];
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (!line) continue;
      const row = [];
      let field = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"') {
            if (line[i + 1] === '"') { field += '"'; i++; }
            else inQuotes = false;
          } else {
            field += ch;
          }
        } else if (ch === '"' && field === '') {
          inQuotes = true;
        } else if (ch === ' ' || ch === '\t') {
          if (field !== '') {
            row.push(field.trim());
            field = '';
          }
        } else {
          field += ch;
        }
      }
      if (field !== '') row.push(field.trim());
      if (row.length) rows.push(row);
    }
    return rows;
  }

  function parseCsvText(rawText, opts) {
    const o = opts || {};
    const text = String(rawText || '').replace(/^\uFEFF/, '');
    const reqDelim = o.delimiter && o.delimiter !== 'auto' ? o.delimiter : null;
    const delim = reqDelim || detectTextDelimiter(text);
    const hasHeader = o.hasHeader !== false;

    let rows;
    if (delim === ' ') {
      rows = parseWhitespaceRows(text);
    } else {
      rows = [];
      let row = [];
      let field = '';
      let inQuotes = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
          if (ch === '"') {
            if (text[i + 1] === '"') { field += '"'; i++; }
            else inQuotes = false;
          } else {
            field += ch;
          }
        } else {
          if (ch === '"' && field.trim() === '') {
            inQuotes = true;
            field = '';
          } else if (ch === delim) {
            row.push(field.trim());
            field = '';
          } else if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            row.push(field.trim());
            if (row.some((c) => c !== '')) rows.push(row);
            row = [];
            field = '';
          } else {
            field += ch;
          }
        }
      }
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
    }

    const extracted = extractTableFromRawRows(rows, hasHeader);
    return {
      headers: extracted.headers,
      rows: extracted.rows,
      delimiter: delim,
      hasHeader: extracted.hasHeader,
      rawRowCount: extracted.rawRowCount
    };
  }

  function parseCoordScalar(rawVal) {
    const s = String(rawVal ?? '').trim();
    if (!s) return null;
    // Fast path: plain decimal number (optional thousands separator like 587,420.5)
    const cleanNum = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cleanNum)) {
      const n = parseFloat(cleanNum);
      if (isFinite(n)) return { value: n, isDms: false, dir: '' };
    }
    // DMS path: reuse TGISField.parseDmsToken when available, plus standalone fallback for Worker/Node
    if (global.TGISField && typeof global.TGISField.parseDmsToken === 'function') {
      const parsed = global.TGISField.parseDmsToken(s);
      if (parsed && isFinite(parsed.dd)) {
        return { value: parsed.dd, isDms: true, dir: parsed.dir || '' };
      }
    }
    const m = s.match(/^([NSEW])?\s*([+-]?\d+(?:\.\d+)?)\s*(?:[°ºd\s]\s*(\d+(?:\.\d+)?))?\s*(?:['′’m\s]\s*(\d+(?:\.\d+)?))?\s*(?:["″”s])?\s*([NSEW])?$/i);
    if (!m) return null;
    const dir = (m[1] || m[5] || '').toUpperCase();
    const deg = parseFloat(m[2]);
    const min = m[3] !== undefined ? parseFloat(m[3]) : 0;
    const sec = m[4] !== undefined ? parseFloat(m[4]) : 0;
    if (!isFinite(deg) || !isFinite(min) || !isFinite(sec)) return null;
    if (min >= 60 || sec >= 60) return null;
    let dd = Math.abs(deg) + min / 60 + sec / 3600;
    if (deg < 0 || dir === 'S' || dir === 'W') dd = -dd;
    return { value: dd, isDms: Boolean(dir || m[3] !== undefined), dir };
  }

  function detectCsvCoordConfig(headers, rows, defaultUtmZone) {
    const findCol = (patterns) => {
      for (const re of patterns) {
        const hit = headers.find((h) => re.test(h.trim()));
        if (hit) return hit;
      }
      return '';
    };
    let xCol = findCol([
      /^(lon|lng|long|longitude|centroid_lon|lon_dd|lon_dms)$/i,
      /^(easting|utm_e|utm_x|coord_x|^e$|^x$)$/i,
      /(longitude|lon|lng|easting|ลองจิจูด|ตะวันออก)/i
    ]);
    let yCol = findCol([
      /^(lat|latitude|centroid_lat|lat_dd|lat_dms)$/i,
      /^(northing|utm_n|utm_y|coord_y|^n$|^y$)$/i,
      /(latitude|lat|northing|ละติจูด|เหนือ)/i
    ]);

    const sample = rows.slice(0, 20);
    // Fallback for headerless or non-standard column names: inspect sample coordinate values
    if ((!xCol || !yCol) && headers.length >= 2 && sample.length > 0) {
      const colStats = headers.map((h) => {
        let valid = 0, ewHits = 0, nsHits = 0, sumAbs = 0, utmE = 0, utmN = 0, lonLike = 0, latLike = 0;
        for (let i = 0; i < sample.length; i++) {
          const p = parseCoordScalar(sample[i][h]);
          if (!p) continue;
          valid++;
          sumAbs += Math.abs(p.value);
          if (p.dir === 'E' || p.dir === 'W') ewHits++;
          if (p.dir === 'N' || p.dir === 'S') nsHits++;
          if (p.value >= 100000 && p.value <= 900000) utmE++;
          if (p.value > 900000 && p.value <= 10000000) utmN++;
          if (p.value >= 90 && p.value <= 180) lonLike++;
          if (p.value >= -90 && p.value <= 90) latLike++;
        }
        return { h, valid, ewHits, nsHits, avgAbs: valid ? sumAbs / valid : 0, utmE, utmN, lonLike, latLike };
      }).filter((s) => s.valid >= Math.max(1, Math.floor(sample.length * 0.5)));

      if (!xCol) {
        const ew = colStats.find((s) => s.ewHits > 0 && s.h !== yCol);
        const ue = colStats.find((s) => s.utmE > 0 && s.utmN === 0 && s.h !== yCol);
        const ll = colStats.find((s) => s.lonLike > 0 && s.h !== yCol);
        xCol = (ew || ue || ll || colStats.find((s) => s.h !== yCol) || { h: headers[0] || '' }).h;
      }
      if (!yCol) {
        const ns = colStats.find((s) => s.nsHits > 0 && s.h !== xCol);
        const un = colStats.find((s) => s.utmN > 0 && s.h !== xCol);
        const la = colStats.find((s) => s.latLike > 0 && s.lonLike === 0 && s.h !== xCol);
        yCol = (ns || un || la || colStats.find((s) => s.h !== xCol) || { h: headers[1] || headers[0] || '' }).h;
      }
    }

    if (!xCol) xCol = headers[0] || '';
    if (!yCol) yCol = headers[1] || headers[0] || '';

    // Guess CRS from sample values
    let crs = 'wgs84';
    let utmHits = 0;
    let dmsHits = 0;
    for (let i = 0; i < sample.length; i++) {
      const px = parseCoordScalar(sample[i][xCol]);
      const py = parseCoordScalar(sample[i][yCol]);
      if (px && py) {
        if (px.isDms || py.isDms) dmsHits++;
        if (Math.abs(px.value) > 180 || Math.abs(py.value) > 90) {
          utmHits++;
        }
      }
    }
    if (utmHits > 0) {
      crs = (Number(defaultUtmZone) === 48) ? 'utm48' : 'utm47';
    }
    return { xCol, yCol, crs, isDms: dmsHits > 0 };
  }

  function buildPointFeaturesFromCsv(headers, rows, opts) {
    const geo = getGeo();
    const xCol = opts.xCol;
    const yCol = opts.yCol;
    const crs = opts.crs || 'wgs84';
    const selectedFields = Array.isArray(opts.selectedFields)
      ? opts.selectedFields
      : (opts.selectedFields instanceof Set ? Array.from(opts.selectedFields) : null);
    const features = [];
    let skipped = 0;
    const nowIso = new Date().toISOString();

    rows.forEach((r) => {
      const px = parseCoordScalar(r[xCol]);
      const py = parseCoordScalar(r[yCol]);
      if (!px || !py) { skipped++; return; }

      let rawX = px.value;
      let rawY = py.value;
      let lon = rawX, lat = rawY;
      if (crs === 'utm47' || crs === 'utm48') {
        const zone = crs === 'utm48' ? 48 : 47;
        [lon, lat] = geo.utmToWgs84(rawX, rawY, zone);
      } else if (px.dir && py.dir) {
        // Auto-correct if user mapped Lat(N/S) into X and Lon(E/W) into Y
        if ((px.dir === 'N' || px.dir === 'S') && (py.dir === 'E' || py.dir === 'W')) {
          lat = rawX;
          lon = rawY;
        }
      }
      if (!isFinite(lon) || !isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
        skipped++;
        return;
      }
      const userProps = {};
      if (selectedFields) {
        for (let i = 0; i < selectedFields.length; i++) {
          const k = selectedFields[i];
          if (k in r) userProps[k] = r[k];
        }
      } else {
        Object.assign(userProps, r);
      }
      features.push({
        type: 'Feature',
        properties: {
          uid: makeUid('pt'),
          deleted: false,
          updated: nowIso,
          ...userProps
        },
        geometry: { type: 'MultiPoint', coordinates: [[+lon.toFixed(7), +lat.toFixed(7)]] }
      });
    });

    if (!features.length) throw new Error('No valid coordinate rows found with the selected X/Y columns and CRS.');
    return { features, skipped };
  }

  // --------------------------------------------------------------------------
  // 4b. Pure-JS Offline Excel (.xlsx) Reader (OOXML via TGISZip)
  // --------------------------------------------------------------------------
  function xlsxColLettersToIndex(letters) {
    let idx = 0;
    const up = String(letters || '').toUpperCase();
    for (let i = 0; i < up.length; i++) {
      const code = up.charCodeAt(i);
      if (code >= 65 && code <= 90) {
        idx = idx * 26 + (code - 64);
      }
    }
    return Math.max(0, idx - 1);
  }

  function xmlUnescape(str) {
    return String(str || '')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function parseXlsxXmlDoc(xmlStr) {
    if (typeof DOMParser !== 'undefined') {
      const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
      if (!doc.getElementsByTagName('parsererror').length) return doc;
    }
    return null;
  }

  function parseXlsxSharedStrings(xmlStr) {
    const out = [];
    if (!xmlStr) return out;
    const doc = parseXlsxXmlDoc(xmlStr);
    if (doc) {
      const sis = allByLocalName(doc, 'si');
      for (let i = 0; i < sis.length; i++) {
        const ts = allByLocalName(sis[i], 't');
        let s = '';
        for (let j = 0; j < ts.length; j++) s += ts[j].textContent || '';
        out.push(s);
      }
      return out;
    }
    // Regex fallback (Node / Worker without DOMParser)
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let m;
    while ((m = siRe.exec(xmlStr)) !== null) {
      const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/gi;
      let s = '';
      let tm;
      while ((tm = tRe.exec(m[1])) !== null) s += xmlUnescape(tm[1]);
      out.push(s);
    }
    return out;
  }

  function parseXlsxWorksheetRows(xmlStr, sharedStrings) {
    const rawRows = [];
    if (!xmlStr) return rawRows;
    const doc = parseXlsxXmlDoc(xmlStr);
    if (doc) {
      const rowEls = allByLocalName(doc, 'row');
      for (let ri = 0; ri < rowEls.length; ri++) {
        const cells = childrenByLocalName(rowEls[ri], 'c');
        const arr = [];
        let fallbackCol = 0;
        for (let ci = 0; ci < cells.length; ci++) {
          const c = cells[ci];
          const ref = c.getAttribute('r') || '';
          const colMatch = ref.match(/^([A-Za-z]+)/);
          const colIdx = colMatch ? xlsxColLettersToIndex(colMatch[1]) : fallbackCol;
          fallbackCol = colIdx + 1;
          const t = c.getAttribute('t') || '';
          let val = '';
          if (t === 's') {
            const vEl = childByLocalName(c, 'v');
            const si = vEl ? parseInt(vEl.textContent, 10) : -1;
            val = (si >= 0 && sharedStrings[si] !== undefined) ? sharedStrings[si] : '';
          } else if (t === 'inlineStr') {
            const isEl = childByLocalName(c, 'is');
            if (isEl) {
              const ts = allByLocalName(isEl, 't');
              val = ts.map((el) => el.textContent || '').join('');
            }
          } else if (t === 'b') {
            const vEl = childByLocalName(c, 'v');
            val = (vEl && vEl.textContent.trim() === '1') ? 'TRUE' : 'FALSE';
          } else if (t === 'e') {
            val = '';
          } else {
            const vEl = childByLocalName(c, 'v');
            val = vEl ? (vEl.textContent || '') : '';
          }
          arr[colIdx] = val;
        }
        if (arr.some((v) => v !== undefined && v !== null && String(v).trim() !== '')) {
          for (let k = 0; k < arr.length; k++) if (arr[k] === undefined) arr[k] = '';
          rawRows.push(arr);
        }
      }
      return rawRows;
    }

    // Regex fallback (Node / Worker without DOMParser)
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rm;
    while ((rm = rowRe.exec(xmlStr)) !== null) {
      const arr = [];
      let fallbackCol = 0;
      const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      let cm;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const attrs = cm[1] || '';
        const body = cm[2] || '';
        const refM = attrs.match(/\br="([A-Za-z]+)\d+"/i);
        const colIdx = refM ? xlsxColLettersToIndex(refM[1]) : fallbackCol;
        fallbackCol = colIdx + 1;
        const typeM = attrs.match(/\bt="([^"]+)"/i);
        const t = typeM ? typeM[1] : '';
        let val = '';
        if (t === 's') {
          const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
          const si = vm ? parseInt(vm[1], 10) : -1;
          val = (si >= 0 && sharedStrings[si] !== undefined) ? sharedStrings[si] : '';
        } else if (t === 'inlineStr') {
          const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/gi;
          let tm;
          while ((tm = tRe.exec(body)) !== null) val += xmlUnescape(tm[1]);
        } else if (t === 'b') {
          const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
          val = (vm && vm[1].trim() === '1') ? 'TRUE' : 'FALSE';
        } else if (t !== 'e') {
          const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
          val = vm ? xmlUnescape(vm[1]) : '';
        }
        arr[colIdx] = val;
      }
      if (arr.some((v) => v !== undefined && v !== null && String(v).trim() !== '')) {
        for (let k = 0; k < arr.length; k++) if (arr[k] === undefined) arr[k] = '';
        rawRows.push(arr);
      }
    }
    return rawRows;
  }

  async function parseXlsxArrayBuffer(arrayBuffer) {
    const entries = await readZipEntries(arrayBuffer);
    const byPath = new Map();
    for (let i = 0; i < entries.length; i++) {
      const norm = String(entries[i].name || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      byPath.set(norm, entries[i].data);
    }

    const ssEntry = byPath.get('xl/sharedstrings.xml');
    const sharedStrings = ssEntry ? parseXlsxSharedStrings(decodeSmartText(ssEntry)) : [];

    // Resolve sheet names & target paths from workbook.xml + workbook.xml.rels
    const relMap = new Map();
    const relsBytes = byPath.get('xl/_rels/workbook.xml.rels');
    if (relsBytes) {
      const relsXml = decodeSmartText(relsBytes);
      const doc = parseXlsxXmlDoc(relsXml);
      if (doc) {
        allByLocalName(doc, 'Relationship').forEach((el) => {
          const id = el.getAttribute('Id') || '';
          const target = el.getAttribute('Target') || '';
          if (id && target) relMap.set(id, target);
        });
      } else {
        const re = /<Relationship\b[^>]*>/gi;
        let m;
        while ((m = re.exec(relsXml)) !== null) {
          const idM = m[0].match(/\bId="([^"]+)"/i);
          const tgM = m[0].match(/\bTarget="([^"]+)"/i);
          if (idM && tgM) relMap.set(idM[1], tgM[1]);
        }
      }
    }

    const sheetSpecs = [];
    const wbBytes = byPath.get('xl/workbook.xml');
    if (wbBytes) {
      const wbXml = decodeSmartText(wbBytes);
      const doc = parseXlsxXmlDoc(wbXml);
      if (doc) {
        allByLocalName(doc, 'sheet').forEach((el, idx) => {
          const name = el.getAttribute('name') || `Sheet${idx + 1}`;
          const rid = el.getAttribute('r:id') || el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || '';
          let target = relMap.get(rid) || `worksheets/sheet${idx + 1}.xml`;
          target = target.replace(/\\/g, '/').replace(/^\/+/, '');
          if (!target.toLowerCase().startsWith('xl/')) target = 'xl/' + target.replace(/^\.\.\//, '');
          sheetSpecs.push({ name, path: target.toLowerCase() });
        });
      } else {
        const re = /<sheet\b[^>]*>/gi;
        let m;
        let idx = 0;
        while ((m = re.exec(wbXml)) !== null) {
          idx++;
          const nm = m[0].match(/\bname="([^"]+)"/i);
          const ridM = m[0].match(/\br:id="([^"]+)"/i);
          const name = nm ? xmlUnescape(nm[1]) : `Sheet${idx}`;
          let target = (ridM && relMap.get(ridM[1])) || `worksheets/sheet${idx}.xml`;
          target = target.replace(/\\/g, '/').replace(/^\/+/, '');
          if (!target.toLowerCase().startsWith('xl/')) target = 'xl/' + target.replace(/^\.\.\//, '');
          sheetSpecs.push({ name, path: target.toLowerCase() });
        }
      }
    }

    // Fallback: discover any xl/worksheets/sheet*.xml if workbook.xml didn't map them
    if (!sheetSpecs.length) {
      Array.from(byPath.keys())
        .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
        .sort()
        .forEach((p, idx) => sheetSpecs.push({ name: `Sheet${idx + 1}`, path: p }));
    }

    const sheets = [];
    for (let i = 0; i < sheetSpecs.length; i++) {
      const sp = sheetSpecs[i];
      const bytes = byPath.get(sp.path);
      if (!bytes) continue;
      const xml = decodeSmartText(bytes);
      const rawRows = parseXlsxWorksheetRows(xml, sharedStrings);
      sheets.push({ name: sp.name, rawRows });
    }

    if (!sheets.length) {
      throw new Error('No readable worksheet found inside this .xlsx file.');
    }
    return { sheets };
  }

  // --------------------------------------------------------------------------
  // 5. GPX (.gpx) Parser & Exporter
  // --------------------------------------------------------------------------
  function parseGpxText(gpxText, filename) {
    if (typeof DOMParser === 'undefined') throw new Error('DOMParser is required to parse GPX.');
    const doc = new DOMParser().parseFromString(gpxText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) {
      throw new Error(`Invalid GPX XML in "${filename}"`);
    }

    const nowIso = new Date().toISOString();
    const pointFeats = [];
    const lineFeats = [];

    allByLocalName(doc, 'wpt').forEach((wpt) => {
      const lat = parseFloat(wpt.getAttribute('lat'));
      const lon = parseFloat(wpt.getAttribute('lon'));
      if (!isFinite(lat) || !isFinite(lon)) return;
      const props = { uid: makeUid('gpx_pt'), deleted: false, updated: nowIso };
      ['name', 'desc', 'cmt', 'sym', 'ele', 'time'].forEach((tag) => {
        const el = childByLocalName(wpt, tag);
        if (el && el.textContent.trim()) props[tag] = el.textContent.trim();
      });
      pointFeats.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'MultiPoint', coordinates: [[lon, lat]] }
      });
    });

    allByLocalName(doc, 'trk').forEach((trk) => {
      const lines = [];
      childrenByLocalName(trk, 'trkseg').forEach((seg) => {
        const pts = [];
        childrenByLocalName(seg, 'trkpt').forEach((tp) => {
          const lat = parseFloat(tp.getAttribute('lat'));
          const lon = parseFloat(tp.getAttribute('lon'));
          if (isFinite(lat) && isFinite(lon)) pts.push([lon, lat]);
        });
        if (pts.length >= 2) lines.push(pts);
      });
      if (!lines.length) return;
      const props = { uid: makeUid('gpx_trk'), deleted: false, updated: nowIso, Type: 'Track' };
      ['name', 'desc', 'cmt'].forEach((tag) => {
        const el = childByLocalName(trk, tag);
        if (el && el.textContent.trim()) props[tag] = el.textContent.trim();
      });
      lineFeats.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'MultiLineString', coordinates: lines }
      });
    });

    allByLocalName(doc, 'rte').forEach((rte) => {
      const pts = [];
      childrenByLocalName(rte, 'rtept').forEach((rp) => {
        const lat = parseFloat(rp.getAttribute('lat'));
        const lon = parseFloat(rp.getAttribute('lon'));
        if (isFinite(lat) && isFinite(lon)) pts.push([lon, lat]);
      });
      if (pts.length < 2) return;
      const props = { uid: makeUid('gpx_rte'), deleted: false, updated: nowIso, Type: 'Route' };
      ['name', 'desc', 'cmt'].forEach((tag) => {
        const el = childByLocalName(rte, tag);
        if (el && el.textContent.trim()) props[tag] = el.textContent.trim();
      });
      lineFeats.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'MultiLineString', coordinates: [pts] }
      });
    });

    const baseName = stripExt(filename);
    const layers = [];
    const isMixed = pointFeats.length > 0 && lineFeats.length > 0;
    if (lineFeats.length) {
      layers.push({
        name: isMixed ? `${baseName}_Tracks` : baseName,
        group: isMixed ? baseName : '',
        geometryType: 'line',
        features: lineFeats
      });
    }
    if (pointFeats.length) {
      layers.push({
        name: isMixed ? `${baseName}_Waypoints` : baseName,
        group: isMixed ? baseName : '',
        geometryType: 'point',
        features: pointFeats
      });
    }
    if (!layers.length) throw new Error(`No waypoints, tracks, or routes found in "${filename}".`);
    return { layers, groupName: isMixed ? baseName : '' };
  }

  function exportLayersToGpx(layers, docTitle) {
    const geo = getGeo();
    const wpts = [];
    const trks = [];

    layers.forEach((lyr) => {
      const live = (lyr.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
      const lblField = (lyr.labels && lyr.labels.field) || '';
      live.forEach((f, fi) => {
        const p = f.properties || {};
        const name = (lblField && p[lblField]) || p.name || p.Name || p.Block_Code || `${lyr.name}_${fi + 1}`;
        const desc = p.desc || p.Description || p.Sheets || '';
        const fKind = geo.geomKindOf(f.geometry);

        if (fKind === 'point') {
          const pts = f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates;
          pts.forEach(([lon, lat]) => {
            wpts.push(`  <wpt lat="${Number(lat).toFixed(6)}" lon="${Number(lon).toFixed(6)}"><name>${escXml(name)}</name>${desc ? `<desc>${escXml(desc)}</desc>` : ''}</wpt>`);
          });
        } else if (fKind === 'line') {
          const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
          const segs = lines.map((ln) => `    <trkseg>${ln.map(([lon, lat]) => `<trkpt lat="${Number(lat).toFixed(6)}" lon="${Number(lon).toFixed(6)}"/>`).join('')}</trkseg>`).join('\n');
          trks.push(`  <trk>\n    <name>${escXml(name)}</name>${desc ? `\n    <desc>${escXml(desc)}</desc>` : ''}\n${segs}\n  </trk>`);
        } else if (fKind === 'polygon') {
          const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
          const segs = polys.map((poly) => {
            const outer = poly[0] || [];
            return `    <trkseg>${outer.map(([lon, lat]) => `<trkpt lat="${Number(lat).toFixed(6)}" lon="${Number(lon).toFixed(6)}"/>`).join('')}</trkseg>`;
          }).join('\n');
          trks.push(`  <trk>\n    <name>${escXml(name)}</name>${desc ? `\n    <desc>${escXml(desc)}</desc>` : ''}\n${segs}\n  </trk>`);
        }
      });
    });

    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="TGIS GeoStudio" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escXml(docTitle || 'TGIS Export')}</name></metadata>
${wpts.join('\n')}
${trks.join('\n')}
</gpx>`;
  }

  // --------------------------------------------------------------------------
  // 6. GeoJSON Exporter (Single .geojson or Multi-layer .zip)
  // --------------------------------------------------------------------------
  function layerToGeoJsonString(lyr) {
    const live = (lyr.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
    return JSON.stringify({
      type: 'FeatureCollection',
      name: lyr.name,
      features: live.map((f) => {
        const cleanProps = {};
        Object.keys(f.properties || {}).forEach((k) => {
          if (k !== 'deleted' && !k.startsWith('_lbl_')) cleanProps[k] = f.properties[k];
        });
        return { type: 'Feature', properties: cleanProps, geometry: f.geometry };
      })
    }, null, 2);
  }

  function exportLayersToGeoJsonPackage(layers, projectName) {
    if (layers.length === 1) {
      const base = sanitizeFilename(layers[0].name, 'Layer');
      return {
        filename: `${base}.geojson`,
        mime: 'application/geo+json',
        data: textEnc.encode(layerToGeoJsonString(layers[0]))
      };
    }
    const used = new Set();
    const entries = layers.map((lyr, idx) => {
      let base = sanitizeFilename(lyr.name, `Layer_${idx + 1}`);
      let uniq = base;
      let n = 2;
      while (used.has(uniq.toLowerCase())) uniq = `${base}_${n++}`;
      used.add(uniq.toLowerCase());
      return { name: `${uniq}.geojson`, data: layerToGeoJsonString(lyr) };
    });
    return {
      filename: `${sanitizeFilename(projectName, 'TGIS')}_GeoJSON.zip`,
      mime: 'application/zip',
      data: buildZipBytes(entries)
    };
  }

  // ---------------------------------------------------------------------------
  // 7. Shared OGC GeoPackage (.gpkg) Writer (ArcGIS Pro & QGIS Compatible)
  // ---------------------------------------------------------------------------
  const GPKG_WGS84_WKT = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';
  let sharedSqlJsPromise = null;

  function loadSqlJsScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (typeof document === 'undefined') return reject(new Error('DOM unavailable'));
      const existing = document.querySelector(`script[data-tgis-sqljs="${src}"]`);
      if (existing) {
        if (global.initSqlJs) return resolve();
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.setAttribute('data-tgis-sqljs', src);
      s.onload = () => resolve();
      s.onerror = () => { s.remove(); reject(new Error(`Failed to load ${src}`)); };
      document.head.appendChild(s);
    });
  }

  async function ensureSqlJs() {
    if (global.__TGIS_SQL_FACTORY) return global.__TGIS_SQL_FACTORY();
    if (sharedSqlJsPromise) return sharedSqlJsPromise;
    sharedSqlJsPromise = (async () => {
      const bases = [
        './vendor/sqljs/',
        './',
        'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/',
        'https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/'
      ];
      let lastErr = null;
      for (const base of bases) {
        try {
          if (typeof global.initSqlJs !== 'function') {
            await loadSqlJsScriptOnce(base + 'sql-wasm.js');
          }
          const SQL = await global.initSqlJs({ locateFile: (file) => base + file });
          return SQL;
        } catch (err) {
          lastErr = err;
        }
      }
      sharedSqlJsPromise = null;
      throw new Error('Could not load GeoPackage engine (sql.js): ' + (lastErr ? lastErr.message : ''));
    })();
    return sharedSqlJsPromise;
  }

  function sanitizeGpkgIdent(raw, usedSet, prefix) {
    let base = String(raw || '').trim()
      .replace(/[\s\-\/\\.,:;!?()\[\]{}'"`]+/g, '_')
      .replace(/[^a-zA-Z0-9\u0E00-\u0E7F_]/g, '')
      .replace(/^_+|_+$/g, '');
    if (!base || /^[0-9]/.test(base) || /^gpkg_/i.test(base) || /^sqlite_/i.test(base)) {
      base = (prefix || 'lyr') + (base ? '_' + base : '');
    }
    let candidate = base.slice(0, 60);
    let n = 2;
    while (usedSet.has(candidate.toLowerCase())) {
      candidate = `${base.slice(0, 54)}_${n++}`;
    }
    usedSet.add(candidate.toLowerCase());
    return candidate;
  }

  function quoteSqlIdent(ident) {
    return `"${String(ident).replace(/"/g, '""')}"`;
  }

  function inferGpkgSqlType(features, key) {
    let seenAny = false;
    let allInt = true;
    let allNum = true;
    for (let i = 0; i < features.length; i++) {
      const v = features[i] && features[i].properties ? features[i].properties[key] : null;
      if (v === undefined || v === null || v === '') continue;
      seenAny = true;
      if (typeof v === 'number' && isFinite(v)) {
        if (!Number.isInteger(v)) allInt = false;
      } else {
        allInt = false;
        allNum = false;
        break;
      }
    }
    if (!seenAny) return 'TEXT';
    if (allInt) return 'INTEGER';
    if (allNum) return 'REAL';
    return 'TEXT';
  }

  async function exportLayersToGpkgBytes(layers, opts) {
    const geo = getGeo();
    if (!geo || typeof geo.encodeGeoPackageGeometry !== 'function') {
      throw new Error('TGISGeo geometry encoder is required for GeoPackage export.');
    }
    const SQL = (opts && opts.SQL) || await ensureSqlJs();
    const db = new SQL.Database();
    try {
      db.run('PRAGMA application_id = 1196444487;');
      db.run('PRAGMA user_version = 10300;');
      db.run(`
        CREATE TABLE gpkg_spatial_ref_sys (
          srs_name TEXT NOT NULL,
          srs_id INTEGER NOT NULL PRIMARY KEY,
          organization TEXT NOT NULL,
          organization_coordsys_id INTEGER NOT NULL,
          definition TEXT NOT NULL,
          description TEXT
        );
        CREATE TABLE gpkg_contents (
          table_name TEXT NOT NULL PRIMARY KEY,
          data_type TEXT NOT NULL,
          identifier TEXT UNIQUE,
          description TEXT DEFAULT '',
          last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE,
          srs_id INTEGER,
          CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
        );
        CREATE TABLE gpkg_geometry_columns (
          table_name TEXT NOT NULL,
          column_name TEXT NOT NULL,
          geometry_type_name TEXT NOT NULL,
          srs_id INTEGER NOT NULL,
          z TINYINT NOT NULL,
          m TINYINT NOT NULL,
          CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
          CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
          CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
        );
      `);
      const srsStmt = db.prepare('INSERT INTO gpkg_spatial_ref_sys (srs_name, srs_id, organization, organization_coordsys_id, definition, description) VALUES (?, ?, ?, ?, ?, ?);');
      srsStmt.run(['Undefined cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system']);
      srsStmt.run(['Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system']);
      srsStmt.run(['WGS 84 geodetic', 4326, 'EPSG', 4326, GPKG_WGS84_WKT, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid']);
      srsStmt.free();

      const usedTables = new Set(['gpkg_spatial_ref_sys', 'gpkg_contents', 'gpkg_geometry_columns']);
      const nowIso = new Date().toISOString();
      db.run('BEGIN TRANSACTION;');

      for (let li = 0; li < layers.length; li++) {
        const lyr = layers[li];
        const feats = (lyr.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
        if (!feats.length) continue;

        const gType = (lyr.geometryType || geo.inferLayerGeomType(feats, 'line')).toLowerCase();
        const gpkgGeomName = gType === 'point' ? 'MULTIPOINT' : (gType === 'line' ? 'MULTILINESTRING' : 'MULTIPOLYGON');
        const tableName = sanitizeGpkgIdent(lyr.name || `Layer_${li + 1}`, usedTables, 'layer');

        const keySet = new Set();
        if (lyr.fieldSchema && typeof lyr.fieldSchema === 'object') {
          Object.keys(lyr.fieldSchema).forEach((k) => {
            if (k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_')) keySet.add(k);
          });
        }
        feats.forEach((f) => {
          const p = f.properties || {};
          Object.keys(p).forEach((k) => {
            if (k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_')) keySet.add(k);
          });
        });
        const schemaToSql = { text: 'TEXT', dropdown: 'TEXT', integer: 'INTEGER', float: 'REAL', date: 'DATE' };
        const usedCols = new Set(['fid', 'geom']);
        const colDefs = [...keySet].map((k) => {
          const rawSch = lyr.fieldSchema && lyr.fieldSchema[k];
          const explicitSql = rawSch && rawSch.type && schemaToSql[rawSch.type];
          return {
            rawKey: k,
            sqlCol: sanitizeGpkgIdent(k, usedCols, 'col'),
            sqlType: explicitSql || inferGpkgSqlType(feats, k)
          };
        });

        const colsSql = colDefs.map((c) => `, ${quoteSqlIdent(c.sqlCol)} ${c.sqlType}`).join('');
        db.run(`CREATE TABLE ${quoteSqlIdent(tableName)} ("fid" INTEGER PRIMARY KEY AUTOINCREMENT, "geom" ${gpkgGeomName}${colsSql});`);

        const placeholders = ['?'].concat(colDefs.map(() => '?')).join(', ');
        const insertColsSql = ['"geom"'].concat(colDefs.map((c) => quoteSqlIdent(c.sqlCol))).join(', ');
        const insStmt = db.prepare(`INSERT INTO ${quoteSqlIdent(tableName)} (${insertColsSql}) VALUES (${placeholders});`);

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let fi = 0; fi < feats.length; fi++) {
          const f = feats[fi];
          const norm = geo.normalizeGeometry(f.geometry, 47);
          if (!norm) continue;
          const enc = geo.encodeGeoPackageGeometry(norm);
          if (!enc) continue;
          if (enc.minX < minX) minX = enc.minX;
          if (enc.minY < minY) minY = enc.minY;
          if (enc.maxX > maxX) maxX = enc.maxX;
          if (enc.maxY > maxY) maxY = enc.maxY;

          const props = f.properties || {};
          const vals = [enc.bytes];
          for (let ci = 0; ci < colDefs.length; ci++) {
            const cd = colDefs[ci];
            const v = props[cd.rawKey];
            if (v === undefined || v === null) {
              vals.push(null);
            } else if (cd.sqlType === 'INTEGER') {
              const t = String(v).trim();
              if (t === '') vals.push(null);
              else {
                const n = Number(t.replace(/,/g, ''));
                vals.push(isFinite(n) ? Math.round(n) : null);
              }
            } else if (cd.sqlType === 'REAL') {
              const t = String(v).trim();
              if (t === '') vals.push(null);
              else {
                const n = Number(t.replace(/,/g, ''));
                vals.push(isFinite(n) ? n : null);
              }
            } else if (cd.sqlType === 'DATE') {
              const t = String(v).trim();
              vals.push(t === '' ? null : t);
            } else {
              vals.push(String(v));
            }
          }
          insStmt.run(vals);
        }
        insStmt.free();

        const cStmt = db.prepare('INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);');
        cStmt.run([
          tableName, 'features', tableName, lyr.name || tableName, nowIso,
          isFinite(minX) ? minX : null, isFinite(minY) ? minY : null,
          isFinite(maxX) ? maxX : null, isFinite(maxY) ? maxY : null,
          4326
        ]);
        cStmt.free();

        const gStmt = db.prepare('INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m) VALUES (?, ?, ?, ?, ?, ?);');
        gStmt.run([tableName, 'geom', gpkgGeomName, 4326, 0, 0]);
        gStmt.free();
      }

      db.run('COMMIT;');
      return db.export();
    } finally {
      db.close();
    }
  }

  async function runIoWorkerOrLocal(methodName, localFn, args) {
    if (!global.TGIS_IS_WORKER && global.TGISSpatialIndex && global.TGISSpatialIndex.canUseWorker()) {
      try {
        return await global.TGISSpatialIndex.runGisWorkerTask('io', methodName, args);
      } catch (err) {
        const msg = (err && err.message) || '';
        if (msg && !/GIS_WORKER_UNAVAILABLE|GIS Worker|Unsupported|clone|serialize/i.test(msg)) {
          throw err;
        }
      }
    }
    return localFn.apply(null, args);
  }

  async function parseShapefileZipWithWorker(arrayBuffer, filename, defaultUtmZone) {
    return runIoWorkerOrLocal('parseShapefileZip', parseShapefileZip, [arrayBuffer, filename, defaultUtmZone]);
  }

  async function parseSingleShapefileAsync(shpBytes, dbfBytes, prjText, cpgText, layerName, defaultUtmZone) {
    return runIoWorkerOrLocal('parseSingleShapefile', parseSingleShapefile, [shpBytes, dbfBytes, prjText, cpgText, layerName, defaultUtmZone]);
  }

  async function parseCsvTextAsync(rawText, opts) {
    return runIoWorkerOrLocal('parseCsvText', parseCsvText, opts ? [rawText, opts] : [rawText]);
  }

  async function exportLayersToShapefileZipAsync(layers) {
    return runIoWorkerOrLocal('exportLayersToShapefileZip', exportLayersToShapefileZip, [layers]);
  }

  async function exportLayersToKmlAsync(layers, docTitle) {
    return runIoWorkerOrLocal('exportLayersToKml', exportLayersToKml, [layers, docTitle]);
  }

  async function exportLayersToKmzAsync(layers, docTitle) {
    return runIoWorkerOrLocal('exportLayersToKmz', exportLayersToKmz, [layers, docTitle]);
  }

  async function exportLayersToGeoJsonPackageAsync(layers, projectName) {
    return runIoWorkerOrLocal('exportLayersToGeoJsonPackage', exportLayersToGeoJsonPackage, [layers, projectName]);
  }

  async function exportLayersToGpxAsync(layers, docTitle) {
    return runIoWorkerOrLocal('exportLayersToGpx', exportLayersToGpx, [layers, docTitle]);
  }

  global.TGISIO = {
    sanitizeFilename,
    stripExt,
    decodeSmartText,
    buildZipBytes,
    readZipEntries,
    unzipKmzToKmlText,
    parseKmlText,
    parseKmzBytes,
    exportLayersToKml,
    exportLayersToKmz,
    parseSingleShapefile,
    parseShapefileZip: parseShapefileZipWithWorker,
    exportLayersToShapefileZip,
    parseCsvText,
    extractTableFromRawRows,
    parseXlsxArrayBuffer,
    parseCoordScalar,
    detectCsvCoordConfig,
    buildPointFeaturesFromCsv,
    parseGpxText,
    exportLayersToGpx,
    exportLayersToGeoJsonPackage,
    ensureSqlJs,
    sanitizeGpkgIdent,
    quoteSqlIdent,
    GPKG_WGS84_WKT,
    exportLayersToGpkgBytes,
    parseSingleShapefileAsync,
    parseCsvTextAsync,
    exportLayersToShapefileZipAsync,
    exportLayersToKmlAsync,
    exportLayersToKmzAsync,
    exportLayersToGeoJsonPackageAsync,
    exportLayersToGpxAsync
  };
})(typeof window !== 'undefined' ? window : globalThis);
