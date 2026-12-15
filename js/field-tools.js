/* ============================================================================
 * TGIS Field & Planning Tools Module (js/field-tools.js)
 * 100% Client-Side Offline Pure-JS:
 *  - Multi-Basemap Registry (Esri Satellite, Esri Hybrid, OSM Street, Esri Topo)
 *  - Smart Coordinate Parser (DD, DMS, UTM 47N/48N) & Multi-Layer Search (Roman/Arabic Sheet aware)
 *  - Geodesic Measure Engine (Distance m/km/NM, Azimuth °, Area km² + ไร่-งาน-ตร.ว.)
 * ============================================================================ */
(function (global) {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const EARTH_R = 6378137;

  // --------------------------------------------------------------------------
  // 1. Multi-Basemap Registry (all 4 CORS-friendly for Map, Layout & JPG Export)
  // --------------------------------------------------------------------------
  const BASEMAP_STYLES = {
    esri_sat: {
      id: 'esri_sat',
      label: 'Esri Satellite (ดาวเทียม)',
      urls: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      maxZoom: 19,
      layerMaxZooms: [19],
      attribution: 'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
    },
    esri_hybrid: {
      id: 'esri_hybrid',
      label: 'Satellite + Labels (ดาวเทียม+ชื่อสถานที่)',
      urls: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'
      ],
      maxZoom: 19,
      layerMaxZooms: [19, 18],
      attribution: 'Imagery & Labels: Esri, Maxar, Earthstar Geographics'
    },
    osm_street: {
      id: 'osm_street',
      label: 'OpenStreetMap (แผนที่ถนน)',
      urls: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      maxZoom: 19,
      layerMaxZooms: [19],
      attribution: '© OpenStreetMap contributors'
    },
    esri_topo: {
      id: 'esri_topo',
      label: 'Esri Topo (ภูมิประเทศ)',
      urls: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'],
      maxZoom: 19,
      layerMaxZooms: [19],
      attribution: 'Map: Esri, USGS, NOAA, Garmin, OpenStreetMap'
    }
  };

  function getBasemapStyle(styleId) {
    return BASEMAP_STYLES[styleId] || BASEMAP_STYLES.esri_sat;
  }

  function listBasemapStyles() {
    return Object.values(BASEMAP_STYLES);
  }

  // --------------------------------------------------------------------------
  // 2. Smart Coordinate Parser (DD, DMS, UTM 47N / 48N)
  // --------------------------------------------------------------------------
  function parseDmsToken(str) {
    const m = String(str || '').trim().match(/^([NSEW])?\s*([+-]?\d+(?:\.\d+)?)\s*(?:[°ºd\s]\s*(\d+(?:\.\d+)?))?\s*(?:['′’m\s]\s*(\d+(?:\.\d+)?))?\s*(?:["″”s])?\s*([NSEW])?$/i);
    if (!m) return null;
    const dir = (m[1] || m[5] || '').toUpperCase();
    const deg = parseFloat(m[2]);
    const min = m[3] !== undefined ? parseFloat(m[3]) : 0;
    const sec = m[4] !== undefined ? parseFloat(m[4]) : 0;
    if (!isFinite(deg) || !isFinite(min) || !isFinite(sec)) return null;
    if (min >= 60 || sec >= 60) return null;
    let dd = Math.abs(deg) + min / 60 + sec / 3600;
    if (deg < 0 || dir === 'S' || dir === 'W') dd = -dd;
    return { dd, dir };
  }

  function parseCoordinateQuery(raw, defaultUtmZone) {
    const text = String(raw || '').trim();
    if (!text) return null;
    const geo = global.TGISGeo;

    // 1) Check explicit UTM prefix: e.g. "47N 587420 1881540" or "UTM48 650000, 1750000"
    const utmExplicit = text.match(/^(?:utm\s*)?(47|48)\s*[nN]?\s*[,;\s]+\s*([0-9]{5,7}(?:\.\d+)?)\s*[,;\s]+\s*([0-9]{6,8}(?:\.\d+)?)$/);
    if (utmExplicit && geo) {
      const zone = parseInt(utmExplicit[1], 10);
      const e = parseFloat(utmExplicit[2]);
      const n = parseFloat(utmExplicit[3]);
      if (e >= 100000 && e <= 900000 && n >= 0 && n <= 10000000) {
        const [lon, lat] = geo.utmToWgs84(e, n, zone);
        if (isFinite(lon) && isFinite(lat)) {
          return { lon, lat, label: `UTM ${zone}N (${Math.round(e)}, ${Math.round(n)})`, format: `UTM ${zone}N` };
        }
      }
    }

    // 2) Check pure 2-number pair: either DD (lat, lon / lon, lat) or UTM (E, N)
    const twoNum = text.match(/^([+-]?\d+(?:\.\d+)?)\s*[,;\s]+\s*([+-]?\d+(?:\.\d+)?)$/);
    if (twoNum) {
      const a = parseFloat(twoNum[1]);
      const b = parseFloat(twoNum[2]);
      if (isFinite(a) && isFinite(b)) {
        // Large numbers (>180) -> UTM Easting, Northing
        if ((Math.abs(a) > 180 || Math.abs(b) > 180) && geo) {
          const zone = Number(defaultUtmZone) === 48 ? 48 : 47;
          // Auto-swap if user typed Northing, Easting
          let e = a, n = b;
          if (a > 1000000 && b >= 100000 && b <= 900000) { e = b; n = a; }
          if (e >= 100000 && e <= 900000 && n >= 0 && n <= 10000000) {
            const [lon, lat] = geo.utmToWgs84(e, n, zone);
            if (isFinite(lon) && isFinite(lat)) {
              return { lon, lat, label: `UTM ${zone}N (${Math.round(e)}, ${Math.round(n)})`, format: `UTM ${zone}N` };
            }
          }
          return null;
        }
        // Decimal Degrees: disambiguate Thailand (lat 5..25, lon 95..110)
        let lat = a, lon = b;
        if (a >= 90 && a <= 180 && b >= -90 && b <= 90) { lon = a; lat = b; }
        if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
          return { lon, lat, label: `${lat.toFixed(6)}, ${lon.toFixed(6)}`, format: 'WGS84 DD' };
        }
      }
    }

    // 3) Check DMS pair separated by comma or N/S boundary
    let parts = text.split(/\s*[,;]\s*/);
    if (parts.length !== 2) {
      const nsSplit = text.match(/^(.+?[NS])\s+(.+?[EW])$/i) || text.match(/^(.+?[EW])\s+(.+?[NS])$/i);
      if (nsSplit) parts = [nsSplit[1], nsSplit[2]];
    }
    if (parts.length === 2) {
      const p1 = parseDmsToken(parts[0]);
      const p2 = parseDmsToken(parts[1]);
      if (p1 && p2) {
        let lat = p1.dd, lon = p2.dd;
        if (p1.dir === 'E' || p1.dir === 'W' || p2.dir === 'N' || p2.dir === 'S') {
          lon = p1.dd; lat = p2.dd;
        } else if (Math.abs(p1.dd) > 90 && Math.abs(p2.dd) <= 90) {
          lon = p1.dd; lat = p2.dd;
        }
        if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
          return { lon, lat, label: `${lat.toFixed(6)}, ${lon.toFixed(6)}`, format: 'WGS84 DMS' };
        }
      }
    }

    return null;
  }

  // --------------------------------------------------------------------------
  // 3. Fast Multi-Layer Feature Search (Roman <-> Arabic L7018 Sheet aware!)
  // --------------------------------------------------------------------------
  function normalizeSearchToken(s) {
    let t = String(s || '').trim().toLowerCase();
    const romanMap = { i: '1', ii: '2', iii: '3', iv: '4' };
    t = t.replace(/(\d+)[\s\-_]+(iv|iii|ii|i)\b/g, (_, num, rom) => num + (romanMap[rom] || rom));
    return t.replace(/[\s\-_]+/g, '');
  }

  function searchProjectFeatures(projData, rawQuery, limit) {
    const q = String(rawQuery || '').trim();
    if (!q) return [];
    const maxHits = Number(limit) || 25;
    const qLower = q.toLowerCase();
    const qNorm = normalizeSearchToken(q);
    const geo = global.TGISGeo;
    const hits = [];

    const layers = (projData && projData.layers) || [];
    for (let li = 0; li < layers.length; li++) {
      const lyr = layers[li];
      const feats = (lyr.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
      const lblField = (lyr.labels && lyr.labels.field) || '';

      for (let fi = 0; fi < feats.length; fi++) {
        const f = feats[fi];
        const props = f.properties || {};
        let bestScore = 0;
        let matchedField = '';
        let matchedValue = '';

        const keys = Object.keys(props);
        for (let ki = 0; ki < keys.length; ki++) {
          const k = keys[ki];
          if (k === 'uid' || k === 'deleted' || k === 'updated' || k.startsWith('_lbl_')) continue;
          const v = props[k];
          if (v === undefined || v === null || v === '') continue;
          const vStr = String(v);
          const vLower = vStr.toLowerCase();
          const vNorm = normalizeSearchToken(vStr);

          let score = 0;
          if (vLower === qLower || (qNorm.length >= 3 && vNorm === qNorm)) score = 100;
          else if (vLower.startsWith(qLower) || (qNorm.length >= 3 && vNorm.startsWith(qNorm))) score = 70;
          else if (vLower.includes(qLower) || (qNorm.length >= 3 && vNorm.includes(qNorm))) score = 40;

          if (score > bestScore) {
            bestScore = score;
            matchedField = k;
            matchedValue = vStr;
            if (score === 100) break;
          }
        }

        if (bestScore > 0) {
          const primaryLabel = (lblField && props[lblField]) || props.Block_Code || props.Sheet_dash || props.SHEET_NAME || props.PROV_NAMT || props.Name || props.name || matchedValue;
          hits.push({
            score: bestScore,
            layerId: lyr.id,
            layerName: lyr.name,
            geometryType: lyr.geometryType || 'polygon',
            uid: props.uid,
            label: String(primaryLabel),
            matchedField,
            matchedValue,
            _feat: f
          });
        }
      }
    }

    hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label, 'th', { numeric: true }));
    const topHits = hits.slice(0, maxHits);
    for (let i = 0; i < topHits.length; i++) {
      const h = topHits[i];
      const m = geo ? geo.computeFeatureMetrics(h._feat) : { minLon: 100, maxLon: 100, minLat: 15, maxLat: 15, centroid: [100, 15] };
      h.bounds = { minLon: m.minLon, maxLon: m.maxLon, minLat: m.minLat, maxLat: m.maxLat };
      h.centroid = m.centroid || [(m.minLon + m.maxLon) / 2, (m.minLat + m.maxLat) / 2];
      delete h._feat;
    }
    return topHits;
  }

  // --------------------------------------------------------------------------
  // 4. Geodesic Interactive Measurement Engine (Distance, Azimuth, Area)
  // --------------------------------------------------------------------------
  function haversineDistanceMeters(p1, p2) {
    if (global.TGISGeo && typeof global.TGISGeo.haversineMeters === 'function') {
      return global.TGISGeo.haversineMeters(p1[0], p1[1], p2[0], p2[1]);
    }
    const lon1 = p1[0] * DEG2RAD, lat1 = p1[1] * DEG2RAD;
    const lon2 = p2[0] * DEG2RAD, lat2 = p2[1] * DEG2RAD;
    const dLat = lat2 - lat1;
    const dLon = lon2 - lon1;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function initialBearingDeg(p1, p2) {
    const lon1 = p1[0] * DEG2RAD, lat1 = p1[1] * DEG2RAD;
    const lon2 = p2[0] * DEG2RAD, lat2 = p2[1] * DEG2RAD;
    const y = Math.sin(lon2 - lon1) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
    return ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
  }

  function bearingCompass(deg) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return dirs[Math.round(deg / 45) % 8];
  }

  function formatThaiRaiNganWah(areaSqKm) {
    const totalSqM = Math.max(0, Number(areaSqKm) || 0) * 1e6;
    const totalWah = Math.round(totalSqM / 4);
    const rai = Math.floor(totalWah / 400);
    const remAfterRai = totalWah - rai * 400;
    const ngan = Math.floor(remAfterRai / 100);
    const wah = remAfterRai - ngan * 100;
    return `${rai.toLocaleString('en-US')} ไร่ ${ngan} งาน ${wah} ตร.ว.`;
  }

  function formatDistLabel(meters) {
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(2)} km`;
  }

  function computeMeasureMetrics(points, mode) {
    const pts = Array.isArray(points) ? points : [];
    const segments = [];
    let totalMeters = 0;

    for (let i = 1; i < pts.length; i++) {
      const distM = haversineDistanceMeters(pts[i - 1], pts[i]);
      const az = initialBearingDeg(pts[i - 1], pts[i]);
      totalMeters += distM;
      segments.push({
        from: pts[i - 1],
        to: pts[i],
        mid: [(pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2],
        distM,
        distKm: distM / 1000,
        distNm: distM / 1852,
        azimuthDeg: az,
        compass: bearingCompass(az),
        label: `${formatDistLabel(distM)} · ${az.toFixed(1)}°`
      });
    }

    let areaSqKm = 0;
    let perimeterMeters = totalMeters;
    if (mode === 'area' && pts.length >= 3) {
      const closingDist = haversineDistanceMeters(pts[pts.length - 1], pts[0]);
      perimeterMeters = totalMeters + closingDist;
      const ring = [...pts, pts[0]];
      const geo = global.TGISGeo;
      if (geo && typeof geo.computeFeatureMetrics === 'function') {
        const m = geo.computeFeatureMetrics({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} });
        areaSqKm = m.areaSqKm || 0;
      }
    }

    const lastSeg = segments.length ? segments[segments.length - 1] : null;
    return {
      mode: mode || 'distance',
      pointCount: pts.length,
      segments,
      totalMeters,
      totalKm: totalMeters / 1000,
      totalNm: totalMeters / 1852,
      lastAzimuthDeg: lastSeg ? lastSeg.azimuthDeg : null,
      lastCompass: lastSeg ? lastSeg.compass : '',
      areaSqKm,
      areaRai: areaSqKm * 625,
      thaiAreaText: formatThaiRaiNganWah(areaSqKm),
      perimeterKm: perimeterMeters / 1000
    };
  }

  global.TGISField = {
    BASEMAP_STYLES,
    getBasemapStyle,
    listBasemapStyles,
    parseDmsToken,
    parseCoordinateQuery,
    normalizeSearchToken,
    searchProjectFeatures,
    haversineDistanceMeters,
    initialBearingDeg,
    formatThaiRaiNganWah,
    computeMeasureMetrics
  };
})(typeof window !== 'undefined' ? window : globalThis);
