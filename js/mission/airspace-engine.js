/* ============================================================================
 * TGIS Mission Control — Pure-JS Airspace & Police Engine
 * (js/mission/airspace-engine.js)
 * 100% Serverless & Offline-First Client-Side Port of AeroFocus nofly-layer.js:
 *  - Lazy-loads compact PDR Airspace, Aerodrome Radius & Local Police datasets
 *  - Exact pure-JS Polygon/Line intersection (supports BOTH Airplane & UAV areas)
 *  - Nearby local police station finder (Whitelist/Blacklist สภ./สน., sorted by km)
 *  - Zero @turf/turf or Leaflet CDN dependencies
 * ============================================================================ */
(function (global) {
  'use strict';

  const POLICE_BLACKLIST = [
    'กองบัญชาการ', 'กบก.', 'กองบังคับการ', 'บก.', 'กองกำกับการ', 'กก.',
    'กองคลัง', 'กองเกษตร', 'กองร้อย', 'กองงาน', 'ศูนย์', 'สถาบัน', 'มหาวิทยาลัย',
    'ทางหลวง', 'หน่วยปฏิบัติการพิเศษ', 'นปพ.', 'ศูนย์ฝึก', 'สืบสวน',
    'พิสูจน์หลักฐาน', 'ตชด.', 'ตระเวนชายแดน', 'ท่องเที่ยว',
    'ตรวจคนเข้าเมือง', 'ตม.', 'คอมมานโด', 'สายตรวจ', 'สอบสวนกลาง',
    'ภาค 1', 'ภาค 2', 'ภาค 3', 'ภาค 4', 'ภาค 5', 'ภาค 6', 'ภาค 7', 'ภาค 8', 'ภาค 9'
  ];

  function isValidLocalPoliceStation(name) {
    if (!name) return false;
    const s = String(name).trim();
    if (!(s.includes('สถานีตำรวจ') || s.includes('สน.') || s.includes('สภ.'))) return false;
    for (let i = 0; i < POLICE_BLACKLIST.length; i++) {
      if (s.includes(POLICE_BLACKLIST[i])) return false;
    }
    return true;
  }

  // --------------------------------------------------------------------------
  // 1. Pure-JS 2D Geometry Intersection Primitives
  // --------------------------------------------------------------------------
  function bboxOfRings(rings) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      for (let i = 0; i < ring.length; i++) {
        const x = ring[i][0], y = ring[i][1];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    return [minX, minY, maxX, maxY];
  }

  function bboxesOverlap(a, b) {
    return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
  }

  function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const hit = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-15) + xi);
      if (hit) inside = !inside;
    }
    return inside;
  }

  function pointInPolyRings(x, y, polyRings) {
    if (!polyRings || !polyRings.length) return false;
    if (!pointInRing(x, y, polyRings[0])) return false;
    for (let h = 1; h < polyRings.length; h++) {
      if (pointInRing(x, y, polyRings[h])) return false;
    }
    return true;
  }

  function segmentsIntersect(a1, a2, b1, b2) {
    if (global.TGISGeo && typeof global.TGISGeo.segmentIntersection === 'function') {
      return Boolean(global.TGISGeo.segmentIntersection(a1, a2, b1, b2));
    }
    const x1 = a1[0], y1 = a1[1], x2 = a2[0], y2 = a2[1];
    const x3 = b1[0], y3 = b1[1], x4 = b2[0], y4 = b2[1];
    const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(denom) < 1e-14) return false;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
    const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;
    return t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9;
  }

  function polyIntersectsPoly(ringsA, ringsB) {
    if (!ringsA || !ringsA.length || !ringsB || !ringsB.length) return false;
    const outerA = ringsA[0];
    const outerB = ringsB[0];
    if (!outerA || outerA.length < 4 || !outerB || outerB.length < 4) return false;

    // 1. Any vertex of A inside B (respecting B's holes)
    for (let i = 0; i < outerA.length - 1; i++) {
      if (pointInPolyRings(outerA[i][0], outerA[i][1], ringsB)) return true;
    }
    // 2. Any vertex of B inside A (respecting A's holes)
    for (let i = 0; i < outerB.length - 1; i++) {
      if (pointInPolyRings(outerB[i][0], outerB[i][1], ringsA)) return true;
    }
    // 3. Any boundary edge of A crosses any boundary edge of B
    for (let ra = 0; ra < ringsA.length; ra++) {
      const rA = ringsA[ra];
      for (let i = 0; i < rA.length - 1; i++) {
        const a1 = rA[i], a2 = rA[i + 1];
        const aMinX = Math.min(a1[0], a2[0]), aMaxX = Math.max(a1[0], a2[0]);
        const aMinY = Math.min(a1[1], a2[1]), aMaxY = Math.max(a1[1], a2[1]);
        for (let rb = 0; rb < ringsB.length; rb++) {
          const rB = ringsB[rb];
          for (let j = 0; j < rB.length - 1; j++) {
            const b1 = rB[j], b2 = rB[j + 1];
            if (aMaxX < Math.min(b1[0], b2[0]) || aMinX > Math.max(b1[0], b2[0]) ||
                aMaxY < Math.min(b1[1], b2[1]) || aMinY > Math.max(b1[1], b2[1])) {
              continue;
            }
            if (segmentsIntersect(a1, a2, b1, b2)) return true;
          }
        }
      }
    }
    return false;
  }

  function polyIntersectsLine(polyRings, lineCoords) {
    if (!polyRings || !polyRings.length || !lineCoords || lineCoords.length < 2) return false;
    // 1. Any line vertex inside polygon
    for (let i = 0; i < lineCoords.length; i++) {
      if (pointInPolyRings(lineCoords[i][0], lineCoords[i][1], polyRings)) return true;
    }
    // 2. Any line segment crosses polygon edges
    for (let i = 0; i < lineCoords.length - 1; i++) {
      const l1 = lineCoords[i], l2 = lineCoords[i + 1];
      const lMinX = Math.min(l1[0], l2[0]), lMaxX = Math.max(l1[0], l2[0]);
      const lMinY = Math.min(l1[1], l2[1]), lMaxY = Math.max(l1[1], l2[1]);
      for (let r = 0; r < polyRings.length; r++) {
        const ring = polyRings[r];
        for (let j = 0; j < ring.length - 1; j++) {
          const p1 = ring[j], p2 = ring[j + 1];
          if (lMaxX < Math.min(p1[0], p2[0]) || lMinX > Math.max(p1[0], p2[0]) ||
              lMaxY < Math.min(p1[1], p2[1]) || lMinY > Math.max(p1[1], p2[1])) {
            continue;
          }
          if (segmentsIntersect(l1, l2, p1, p2)) return true;
        }
      }
    }
    return false;
  }

  function extractTargetPolys(input) {
    if (!input) return [];
    // Direct ring: [[lon,lat], ...]
    if (Array.isArray(input) && input.length >= 3 && Array.isArray(input[0]) && typeof input[0][0] === 'number') {
      const ring = input.map((c) => [Number(c[0]), Number(c[1])]);
      if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
        ring.push([ring[0][0], ring[0][1]]);
      }
      return [[ring]];
    }
    // GeoJSON Feature / FeatureCollection / Geometry
    const geom = input.type === 'Feature' ? input.geometry : input;
    if (geom && geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      return [geom.coordinates];
    }
    if (geom && geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      return geom.coordinates;
    }
    if (input.type === 'FeatureCollection' && Array.isArray(input.features)) {
      const out = [];
      for (let i = 0; i < input.features.length; i++) {
        const sub = extractTargetPolys(input.features[i]);
        for (let j = 0; j < sub.length; j++) out.push(sub[j]);
      }
      return out;
    }
    return [];
  }

  function computePolysCentroid(polys) {
    let sx = 0, sy = 0, cnt = 0;
    for (let pi = 0; pi < polys.length; pi++) {
      const outer = polys[pi] && polys[pi][0];
      if (!outer || outer.length < 4) continue;
      if (global.TGISMissionUav && typeof global.TGISMissionUav.ringCentroid2D === 'function') {
        const c = global.TGISMissionUav.ringCentroid2D(outer);
        sx += c[0]; sy += c[1]; cnt++;
      } else {
        const n = outer.length - 1;
        let rx = 0, ry = 0;
        for (let i = 0; i < n; i++) { rx += outer[i][0]; ry += outer[i][1]; }
        sx += rx / n; sy += ry / n; cnt++;
      }
    }
    return cnt ? [sx / cnt, sy / cnt] : null;
  }

  function haversineKmFallback(lon1, lat1, lon2, lat2) {
    if (global.TGISGeo && typeof global.TGISGeo.haversineKm === 'function') {
      return global.TGISGeo.haversineKm(lon1, lat1, lon2, lat2);
    }
    const R = 6371.0088;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // --------------------------------------------------------------------------
  // 2. Dataset Loader & Cache
  // --------------------------------------------------------------------------
  const cache = {
    pdr: null,
    aerodrome: null,
    police: null,
    loadingPromise: null
  };

  async function loadAirspaceDatasets(opts) {
    const o = opts || {};
    if (o.pdrData) cache.pdr = Array.isArray(o.pdrData.items) ? o.pdrData.items : (Array.isArray(o.pdrData) ? o.pdrData : []);
    if (o.aerodromeData) cache.aerodrome = Array.isArray(o.aerodromeData.items) ? o.aerodromeData.items : (Array.isArray(o.aerodromeData) ? o.aerodromeData : []);
    if (o.policeData) cache.police = Array.isArray(o.policeData.items) ? o.policeData.items : (Array.isArray(o.policeData) ? o.policeData : []);

    if (cache.pdr && cache.aerodrome && cache.police) {
      return { pdr: cache.pdr, aerodrome: cache.aerodrome, police: cache.police };
    }
    if (cache.loadingPromise) return cache.loadingPromise;

    const base = String(o.basePath || './data/').replace(/\/+$/, '') + '/';
    cache.loadingPromise = (async () => {
      try {
        const [rPdr, rAero, rPol] = await Promise.all([
          cache.pdr ? Promise.resolve(null) : fetch(`${base}airspace_pdr.json`).catch(() => null),
          cache.aerodrome ? Promise.resolve(null) : fetch(`${base}aerodrome.json`).catch(() => null),
          cache.police ? Promise.resolve(null) : fetch(`${base}police_local.json`).catch(() => null)
        ]);
        if (rPdr && rPdr.ok) {
          const j = await rPdr.json();
          cache.pdr = Array.isArray(j.items) ? j.items : [];
        } else if (!cache.pdr) {
          cache.pdr = [];
        }
        if (rAero && rAero.ok) {
          const j = await rAero.json();
          cache.aerodrome = Array.isArray(j.items) ? j.items : [];
        } else if (!cache.aerodrome) {
          cache.aerodrome = [];
        }
        if (rPol && rPol.ok) {
          const j = await rPol.json();
          cache.police = Array.isArray(j.items) ? j.items : [];
        } else if (!cache.police) {
          cache.police = [];
        }
        return { pdr: cache.pdr, aerodrome: cache.aerodrome, police: cache.police };
      } finally {
        cache.loadingPromise = null;
      }
    })();

    return cache.loadingPromise;
  }

  function getLoadedDatasets() {
    return {
      loaded: Boolean(cache.pdr && cache.aerodrome && cache.police),
      pdr: cache.pdr || [],
      aerodrome: cache.aerodrome || [],
      police: cache.police || []
    };
  }

  // --------------------------------------------------------------------------
  // 3. Overlap Analysis (Works for BOTH Airplane NOTAM & UAV Polygons)
  // --------------------------------------------------------------------------
  function findOverlappingZones(targetPolys, datasetItems, includeLines) {
    if (!targetPolys.length || !Array.isArray(datasetItems) || !datasetItems.length) return [];
    const targetBboxes = targetPolys.map((p) => bboxOfRings(p));
    const matches = [];

    for (let i = 0; i < datasetItems.length; i++) {
      const item = datasetItems[i];
      if (!item || !item.b || !item.g) continue;
      if (item.geomType === 'line' && includeLines === false) continue;

      let hit = false;
      for (let ti = 0; ti < targetPolys.length && !hit; ti++) {
        if (!bboxesOverlap(targetBboxes[ti], item.b)) continue;
        if (item.geomType === 'line') {
          for (let li = 0; li < item.g.length; li++) {
            if (polyIntersectsLine(targetPolys[ti], item.g[li])) { hit = true; break; }
          }
        } else {
          for (let pi = 0; pi < item.g.length; pi++) {
            if (polyIntersectsPoly(targetPolys[ti], item.g[pi])) { hit = true; break; }
          }
        }
      }
      if (hit) {
        matches.push({
          id: item.id,
          source: item.source || item.category,
          category: item.category || 'PDR',
          geomType: item.geomType || 'polygon',
          name: item.name || 'Unnamed Zone',
          icao: item.icao || '',
          type: item.type || '',
          altLimit: item.altLimit || ''
        });
      }
    }
    return matches;
  }

  function findNearbyPoliceStations(centerLonLat, policeItems, opts) {
    if (!Array.isArray(centerLonLat) || !Array.isArray(policeItems) || !policeItems.length) return [];
    const o = opts || {};
    const maxResults = Math.max(1, Number(o.maxResults) || 3);
    const maxDistanceKm = Math.max(1, Number(o.maxDistanceKm) || 25);
    const cLon = Number(centerLonLat[0]);
    const cLat = Number(centerLonLat[1]);
    if (!isFinite(cLon) || !isFinite(cLat)) return [];

    // Fast degree bbox pre-filter (~1 deg ~ 111 km)
    const degPad = (maxDistanceKm / 100) + 0.05;
    const found = [];

    for (let i = 0; i < policeItems.length; i++) {
      const st = policeItems[i];
      if (!st || !isFinite(st.lat) || !isFinite(st.lng)) continue;
      if (Math.abs(st.lat - cLat) > degPad || Math.abs(st.lng - cLon) > degPad * 1.15) continue;
      const distKm = haversineKmFallback(cLon, cLat, st.lng, st.lat);
      if (distKm <= maxDistanceKm) {
        found.push({
          name: st.name,
          phone: st.phone || '191',
          address: st.address || '',
          distanceKm: +distKm.toFixed(2),
          lat: st.lat,
          lng: st.lng
        });
      }
    }

    found.sort((a, b) => a.distanceKm - b.distanceKm);
    return found.slice(0, maxResults);
  }

  async function analyzeAirspaceAndPolice(targetGeometryOrRing, opts) {
    const o = opts || {};
    const ds = await loadAirspaceDatasets(o);
    const targetPolys = extractTargetPolys(targetGeometryOrRing);
    if (!targetPolys.length) {
      return {
        ok: false,
        error: 'No valid flight area polygon to analyze.',
        zones: [],
        pdrZones: [],
        aerodromes: [],
        policeStations: [],
        centroid: null
      };
    }

    const pdrZones = findOverlappingZones(targetPolys, ds.pdr, o.includeFirLines !== false);
    const aerodromes = findOverlappingZones(targetPolys, ds.aerodrome, false);
    const zones = pdrZones.concat(aerodromes);
    const centroid = computePolysCentroid(targetPolys);
    const policeStations = centroid
      ? findNearbyPoliceStations(centroid, ds.police, {
          maxResults: o.maxPolice || 3,
          maxDistanceKm: o.maxPoliceKm || 25
        })
      : [];

    return {
      ok: true,
      isSafe: zones.length === 0,
      zones,
      pdrZones,
      aerodromes,
      policeStations,
      centroid
    };
  }

  global.TGISMissionAirspace = {
    isValidLocalPoliceStation,
    loadAirspaceDatasets,
    getLoadedDatasets,
    findOverlappingZones,
    findNearbyPoliceStations,
    analyzeAirspaceAndPolice,
    polyIntersectsPoly,
    polyIntersectsLine
  };
})(typeof window !== 'undefined' ? window : globalThis);
