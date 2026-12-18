/* ============================================================================
 * TGIS Geometry Core Module (js/geometry-core.js)
 * Pure client-side WGS84 / UTM 47N-48N, Multi-Geometry (Point, Line, Polygon),
 * Geodesic metrics (Area, Perimeter, Length, Vincenty Direct), Reshape, and
 * OGC GeoPackage 1.3 WKB Encoder/Decoder.
 * ============================================================================ */
(function (global) {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const WGS84_A = 6378137.0;
  const WGS84_F = 1 / 298.257223563;
  const WGS84_B = WGS84_A * (1 - WGS84_F);
  const WGS84_E2 = WGS84_F * (2 - WGS84_F);
  const WGS84_E = Math.sqrt(WGS84_E2);
  const EARTH_R = 6371007.1809;

  // Indian 1975 (Everest 1830 - 1937 Adjustment) & Official Thailand Geocentric Shift (EPSG:1215)
  const EVEREST_A = 6377276.345;
  const EVEREST_F = 1 / 300.8017;
  const EVEREST_E2 = EVEREST_F * (2 - EVEREST_F);
  const IND75_TO_WGS84_DX = 210.0;
  const IND75_TO_WGS84_DY = 814.0;
  const IND75_TO_WGS84_DZ = 289.0;
  const WEB_MERCATOR_HALF_WORLD = 20037508.342789244;

  function authLatTerm(latDeg) {
    const s = Math.sin(latDeg * DEG2RAD);
    return (1 - WGS84_E2) * (
      s / (1 - WGS84_E2 * s * s) -
      Math.log((1 - WGS84_E * s) / (1 + WGS84_E * s)) / (2 * WGS84_E)
    );
  }
  const QP_TERM = authLatTerm(90);

  // --------------------------------------------------------------------------
  // Coordinate Conversions: WGS84 UTM, Indian 1975 (Everest 1830), EPSG:3857
  // --------------------------------------------------------------------------
  function normalizeUtmZone(zone) {
    const n = Number(zone);
    if (Number.isInteger(n) && n >= 1 && n <= 60) return n;
    return n === 48 ? 48 : 47;
  }

  function utmToGeographicOnEllipsoid(easting, northing, zone, a, e2) {
    const z = normalizeUtmZone(zone);
    const k0 = 0.9996;
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    const x = easting - 500000.0;
    const y = northing;
    const M = y / k0;
    const mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * Math.pow(e2, 3) / 256));

    const phi1 = mu
      + (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu)
      + (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu)
      + (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu)
      + (1097 * Math.pow(e1, 4) / 512) * Math.sin(8 * mu);

    const sin1 = Math.sin(phi1);
    const cos1 = Math.cos(phi1);
    const tan1 = Math.tan(phi1);
    const ep2 = e2 / (1 - e2);
    const C1 = ep2 * cos1 * cos1;
    const T1 = tan1 * tan1;
    const N1 = a / Math.sqrt(1 - e2 * sin1 * sin1);
    const R1 = a * (1 - e2) / Math.pow(1 - e2 * sin1 * sin1, 1.5);
    const D = x / (N1 * k0);

    const latRad = phi1 - (N1 * tan1 / R1) * (
      D * D / 2
      - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * Math.pow(D, 4) / 24
      + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * Math.pow(D, 6) / 720
    );

    const lon0 = (z * 6 - 183) * DEG2RAD;
    const lonRad = lon0 + (
      D
      - (1 + 2 * T1 + C1) * Math.pow(D, 3) / 6
      + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * Math.pow(D, 5) / 120
    ) / cos1;

    return [lonRad / DEG2RAD, latRad / DEG2RAD];
  }

  function geographicToUtmOnEllipsoid(lon, lat, zone, a, e2) {
    const z = normalizeUtmZone(zone);
    const k0 = 0.9996;
    const ep2 = e2 / (1 - e2);
    const phi = lat * DEG2RAD;
    const lam = lon * DEG2RAD;
    const lon0 = (z * 6 - 183) * DEG2RAD;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const tanP = Math.tan(phi);
    const N = a / Math.sqrt(1 - e2 * sinP * sinP);
    const T = tanP * tanP;
    const C = ep2 * cosP * cosP;
    const A = cosP * (lam - lon0);
    const M = a * (
      (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * Math.pow(e2, 3) / 256) * phi
      - (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * Math.pow(e2, 3) / 1024) * Math.sin(2 * phi)
      + (15 * e2 * e2 / 256 + 45 * Math.pow(e2, 3) / 1024) * Math.sin(4 * phi)
      - (35 * Math.pow(e2, 3) / 3072) * Math.sin(6 * phi)
    );
    const easting = 500000.0 + k0 * N * (
      A
      + (1 - T + C) * Math.pow(A, 3) / 6
      + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120
    );
    let northing = k0 * (
      M + N * tanP * (
        A * A / 2
        + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24
        + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720
      )
    );
    if (lat < 0) northing += 10000000.0;
    return { easting, northing, zone: z };
  }

  function geodeticToEcef(lonDeg, latDeg, a, e2) {
    const phi = latDeg * DEG2RAD;
    const lam = lonDeg * DEG2RAD;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const N = a / Math.sqrt(1 - e2 * sinP * sinP);
    return [
      N * cosP * Math.cos(lam),
      N * cosP * Math.sin(lam),
      N * (1 - e2) * sinP
    ];
  }

  function ecefToGeodetic(X, Y, Z, a, e2) {
    const p = Math.hypot(X, Y);
    const lon = Math.atan2(Y, X);
    let lat = Math.atan2(Z, p * (1 - e2));
    for (let iter = 0; iter < 12; iter++) {
      const sinP = Math.sin(lat);
      const N = a / Math.sqrt(1 - e2 * sinP * sinP);
      const nextLat = Math.atan2(Z + e2 * N * sinP, p);
      if (Math.abs(nextLat - lat) < 1e-12) {
        lat = nextLat;
        break;
      }
      lat = nextLat;
    }
    return [lon / DEG2RAD, lat / DEG2RAD];
  }

  function indian1975GeoToWgs84(lon, lat) {
    const [X, Y, Z] = geodeticToEcef(lon, lat, EVEREST_A, EVEREST_E2);
    const [wLon, wLat] = ecefToGeodetic(
      X + IND75_TO_WGS84_DX,
      Y + IND75_TO_WGS84_DY,
      Z + IND75_TO_WGS84_DZ,
      WGS84_A,
      WGS84_E2
    );
    return [+wLon.toFixed(6), +wLat.toFixed(6)];
  }

  function wgs84GeoToIndian1975(lon, lat) {
    const [X, Y, Z] = geodeticToEcef(lon, lat, WGS84_A, WGS84_E2);
    const [iLon, iLat] = ecefToGeodetic(
      X - IND75_TO_WGS84_DX,
      Y - IND75_TO_WGS84_DY,
      Z - IND75_TO_WGS84_DZ,
      EVEREST_A,
      EVEREST_E2
    );
    return [+iLon.toFixed(6), +iLat.toFixed(6)];
  }

  function indian1975UtmToWgs84(easting, northing, zone) {
    const [iLon, iLat] = utmToGeographicOnEllipsoid(easting, northing, zone, EVEREST_A, EVEREST_E2);
    return indian1975GeoToWgs84(iLon, iLat);
  }

  function wgs84ToIndian1975Utm(lon, lat, zone) {
    const [iLon, iLat] = wgs84GeoToIndian1975(lon, lat);
    return geographicToUtmOnEllipsoid(iLon, iLat, zone, EVEREST_A, EVEREST_E2);
  }

  function webMercatorToWgs84(x, y) {
    const lon = (x / WEB_MERCATOR_HALF_WORLD) * 180.0;
    const lat = (2 * Math.atan(Math.exp((y / WEB_MERCATOR_HALF_WORLD) * Math.PI)) - Math.PI / 2) / DEG2RAD;
    return [+lon.toFixed(6), +lat.toFixed(6)];
  }

  function wgs84ToWebMercator(lon, lat) {
    const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const x = (lon / 180.0) * WEB_MERCATOR_HALF_WORLD;
    const y = Math.log(Math.tan((90.0 + clampedLat) * DEG2RAD / 2)) * (WEB_MERCATOR_HALF_WORLD / Math.PI);
    return [x, y];
  }

  function utmToWgs84(easting, northing, zone) {
    const [lon, lat] = utmToGeographicOnEllipsoid(easting, northing, zone, WGS84_A, WGS84_E2);
    return [+lon.toFixed(6), +lat.toFixed(6)];
  }

  function wgs84ToUtm(lon, lat, zone) {
    return geographicToUtmOnEllipsoid(lon, lat, zone, WGS84_A, WGS84_E2);
  }

  function vincentyDirect(lonDeg, latDeg, azimuthDeg, distMeters) {
    if (!distMeters || Math.abs(distMeters) < 1e-9) return [lonDeg, latDeg];
    const phi1 = latDeg * DEG2RAD;
    const lam1 = lonDeg * DEG2RAD;
    const alpha1 = azimuthDeg * DEG2RAD;
    const s = distMeters;

    const sinA1 = Math.sin(alpha1);
    const cosA1 = Math.cos(alpha1);
    const tanU1 = (1 - WGS84_F) * Math.tan(phi1);
    const cosU1 = 1 / Math.sqrt(1 + tanU1 * tanU1);
    const sinU1 = tanU1 * cosU1;

    const sigma1 = Math.atan2(tanU1, cosA1);
    const sinAlpha = cosU1 * sinA1;
    const cosSqAlpha = 1 - sinAlpha * sinAlpha;
    const uSq = cosSqAlpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B) / (WGS84_B * WGS84_B);
    const A = 1 + uSq / 16384 * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    const B = uSq / 1024 * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));

    let sigma = s / (WGS84_B * A);
    let sinSigma = 0, cosSigma = 0, cos2SigmaM = 0;
    for (let iter = 0; iter < 100; iter++) {
      cos2SigmaM = Math.cos(2 * sigma1 + sigma);
      sinSigma = Math.sin(sigma);
      cosSigma = Math.cos(sigma);
      const deltaSigma = B * sinSigma * (
        cos2SigmaM + B / 4 * (
          cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
          B / 6 * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)
        )
      );
      const prev = sigma;
      sigma = s / (WGS84_B * A) + deltaSigma;
      if (Math.abs(sigma - prev) < 1e-12) break;
    }

    const tmp = sinU1 * sinSigma - cosU1 * cosSigma * cosA1;
    const phi2 = Math.atan2(sinU1 * cosSigma + cosU1 * sinSigma * cosA1, (1 - WGS84_F) * Math.sqrt(sinAlpha * sinAlpha + tmp * tmp));
    const lambda = Math.atan2(sinSigma * sinA1, cosU1 * cosSigma - sinU1 * sinSigma * cosA1);
    const C = WGS84_F / 16 * cosSqAlpha * (4 + WGS84_F * (4 - 3 * cosSqAlpha));
    const L = lambda - (1 - C) * WGS84_F * sinAlpha * (
      sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM))
    );
    const lon2 = ((lam1 + L) / DEG2RAD + 540) % 360 - 180;
    const lat2 = phi2 / DEG2RAD;
    return [lon2, lat2];
  }

  // --------------------------------------------------------------------------
  // Multi-Geometry Classification & Normalization
  // --------------------------------------------------------------------------
  function geomKindOf(geom) {
    if (!geom || !geom.type) return 'polygon';
    const t = String(geom.type);
    if (t === 'Point' || t === 'MultiPoint') return 'point';
    if (t === 'LineString' || t === 'MultiLineString') return 'line';
    return 'polygon';
  }

  function resolveCrsContext(utmZoneOrOpts) {
    if (utmZoneOrOpts && typeof utmZoneOrOpts === 'object') {
      const srsId = Number(utmZoneOrOpts.srsId) || 0;
      const datum = String(utmZoneOrOpts.datum || '').toLowerCase();
      let zone = normalizeUtmZone(utmZoneOrOpts.utmZone || 47);
      if (srsId === 24048 || srsId === 32648) zone = 48;
      else if (srsId === 24047 || srsId === 32647) zone = 47;
      else if (srsId >= 32601 && srsId <= 32660) zone = srsId - 32600;
      return { srsId, datum, utmZone: zone };
    }
    return { srsId: 0, datum: '', utmZone: normalizeUtmZone(utmZoneOrOpts || 47) };
  }

  function convertCoordIfUtm(pt, utmZoneOrOpts) {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!isFinite(x) || !isFinite(y)) return null;
    const ctx = resolveCrsContext(utmZoneOrOpts);
    const isProjected = Math.abs(x) > 100000 || Math.abs(y) > 500000 || Math.abs(x) > 180 || Math.abs(y) > 90;

    if (ctx.srsId === 3857 || ctx.srsId === 900913 || ctx.datum === 'webmercator') {
      return isProjected ? webMercatorToWgs84(x, y) : [x, y];
    }
    if (ctx.srsId === 4240) {
      return isProjected ? indian1975UtmToWgs84(x, y, ctx.utmZone) : indian1975GeoToWgs84(x, y);
    }
    if (ctx.srsId === 24047 || ctx.srsId === 24048 || ctx.datum === 'indian1975') {
      return isProjected ? indian1975UtmToWgs84(x, y, ctx.utmZone) : indian1975GeoToWgs84(x, y);
    }
    if (isProjected) {
      // Auto-detect Web Mercator (EPSG:3857) ONLY when |x| > 2,000,000 m so extended UTM
      // datasets (e.g. Thailand province.json UTM 47N reaching ~1,213,659 m in Ubon) stay UTM.
      if (!ctx.srsId && Math.abs(x) > 2000000 && Math.abs(x) <= 20037508.5 && Math.abs(y) <= 20037508.5) {
        return webMercatorToWgs84(x, y);
      }
      return utmToWgs84(x, y, ctx.utmZone);
    }
    return [x, y];
  }

  function convertCoordsArray(arr, utmZoneOrOpts, closeRing) {
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const c = convertCoordIfUtm(arr[i], utmZoneOrOpts);
      if (c) out.push(c);
    }
    if (closeRing && out.length >= 3) {
      const first = out[0];
      const last = out[out.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        out.push([first[0], first[1]]);
      }
    }
    return out;
  }

  function normalizeGeometry(geom, utmZoneOrOpts) {
    if (!geom || !geom.type || !geom.coordinates) return null;
    const crsCtx = utmZoneOrOpts || 47;
    const t = geom.type;
    if (t === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      const polys = geom.coordinates
        .map((poly) => (Array.isArray(poly) ? poly.map((r) => convertCoordsArray(r, crsCtx, true)).filter((r) => r.length >= 4) : []))
        .filter((poly) => poly.length > 0);
      return polys.length ? { type: 'MultiPolygon', coordinates: polys } : null;
    }
    if (t === 'Polygon' && Array.isArray(geom.coordinates)) {
      const poly = geom.coordinates.map((r) => convertCoordsArray(r, crsCtx, true)).filter((r) => r.length >= 4);
      return poly.length ? { type: 'MultiPolygon', coordinates: [poly] } : null;
    }
    if (t === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      const lines = geom.coordinates
        .map((line) => (Array.isArray(line) ? convertCoordsArray(line, crsCtx, false) : []))
        .filter((line) => line.length >= 2);
      return lines.length ? { type: 'MultiLineString', coordinates: lines } : null;
    }
    if (t === 'LineString' && Array.isArray(geom.coordinates)) {
      const line = convertCoordsArray(geom.coordinates, crsCtx, false);
      return line.length >= 2 ? { type: 'MultiLineString', coordinates: [line] } : null;
    }
    if (t === 'MultiPoint' && Array.isArray(geom.coordinates)) {
      const pts = convertCoordsArray(geom.coordinates, crsCtx, false);
      return pts.length ? { type: 'MultiPoint', coordinates: pts } : null;
    }
    if (t === 'Point' && Array.isArray(geom.coordinates)) {
      const pt = convertCoordIfUtm(geom.coordinates, crsCtx);
      return pt ? { type: 'MultiPoint', coordinates: [pt] } : null;
    }
    return null;
  }

  function inferLayerGeomType(features, fallback) {
    if (Array.isArray(features)) {
      for (let i = 0; i < features.length; i++) {
        const f = features[i];
        if (f && f.geometry && f.geometry.type) {
          return geomKindOf(f.geometry);
        }
      }
    }
    return fallback || 'polygon';
  }

  // --------------------------------------------------------------------------
  // Geodesic Metrics (Area, Perimeter, Length, Centroid, BBox)
  // --------------------------------------------------------------------------
  function haversineKm(lon1, lat1, lon2, lat2) {
    const R = 6371.0088;
    const dLat = (lat2 - lat1) * DEG2RAD;
    const dLon = (lon2 - lon1) * DEG2RAD;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function ringAreaSqKm(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const p1 = ring[i];
      const p2 = ring[i + 1];
      sum += (p2[0] - p1[0]) * DEG2RAD * (authLatTerm(p1[1]) + authLatTerm(p2[1])) / QP_TERM;
    }
    return Math.abs(sum) * EARTH_R * EARTH_R / 2 / 1e6;
  }

  function polylineLengthKm(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return 0;
    let km = 0;
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1], b = coords[i];
      if (a && b && isFinite(a[0]) && isFinite(a[1]) && isFinite(b[0]) && isFinite(b[1])) {
        km += haversineKm(a[0], a[1], b[0], b[1]);
      }
    }
    return km;
  }

  function computeFeatureMetrics(feat) {
    const empty = {
      minLon: Infinity, minLat: Infinity, maxLon: -Infinity, maxLat: -Infinity,
      areaSqKm: 0, lengthKm: 0, perimeterKm: 0, centroid: { lon: 0, lat: 0 }
    };
    if (!feat || !feat.geometry || !Array.isArray(feat.geometry.coordinates)) return empty;

    const g = feat.geometry;
    const kind = geomKindOf(g);
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    const extendPt = (pt) => {
      if (!pt) return;
      const lon = pt[0], lat = pt[1];
      if (typeof lon === 'number' && typeof lat === 'number' && isFinite(lon) && isFinite(lat)) {
        if (lon < minLon) minLon = lon;
        if (lat < minLat) minLat = lat;
        if (lon > maxLon) maxLon = lon;
        if (lat > maxLat) maxLat = lat;
      }
    };

    if (kind === 'point') {
      const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates;
      let sx = 0, sy = 0, cnt = 0;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        extendPt(pt);
        if (pt && isFinite(pt[0]) && isFinite(pt[1])) {
          sx += pt[0]; sy += pt[1]; cnt++;
        }
      }
      const centroid = cnt ? { lon: sx / cnt, lat: sy / cnt } : { lon: 0, lat: 0 };
      return { minLon, minLat, maxLon, maxLat, areaSqKm: 0, lengthKm: 0, perimeterKm: 0, centroid };
    }

    if (kind === 'line') {
      const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
      let totalKm = 0;
      let bestLine = null, bestLen = -1;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        if (!Array.isArray(line)) continue;
        for (let i = 0; i < line.length; i++) extendPt(line[i]);
        const len = polylineLengthKm(line);
        totalKm += len;
        if (len > bestLen) { bestLen = len; bestLine = line; }
      }
      let centroid = { lon: 0, lat: 0 };
      if (bestLine && bestLine.length >= 2) {
        // Midpoint along longest line
        const half = bestLen / 2;
        let acc = 0;
        centroid = { lon: bestLine[0][0], lat: bestLine[0][1] };
        for (let i = 1; i < bestLine.length; i++) {
          const seg = haversineKm(bestLine[i - 1][0], bestLine[i - 1][1], bestLine[i][0], bestLine[i][1]);
          if (acc + seg >= half && seg > 0) {
            const t = (half - acc) / seg;
            centroid = {
              lon: bestLine[i - 1][0] + (bestLine[i][0] - bestLine[i - 1][0]) * t,
              lat: bestLine[i - 1][1] + (bestLine[i][1] - bestLine[i - 1][1]) * t
            };
            break;
          }
          acc += seg;
        }
      } else if (isFinite(minLon) && isFinite(maxLon)) {
        centroid = { lon: (minLon + maxLon) / 2, lat: (minLat + maxLat) / 2 };
      }
      return { minLon, minLat, maxLon, maxLat, areaSqKm: 0, lengthKm: totalKm, perimeterKm: totalKm, centroid };
    }

    // Polygon / MultiPolygon
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    let totalArea = 0;
    let totalPerim = 0;
    let bestRing = null, bestRingArea = -1;
    for (let p = 0; p < polys.length; p++) {
      const poly = polys[p];
      if (!Array.isArray(poly)) continue;
      for (let r = 0; r < poly.length; r++) {
        const ring = poly[r];
        if (!Array.isArray(ring) || !ring.length) continue;
        const a = ringAreaSqKm(ring);
        totalArea += (r === 0 ? 1 : -1) * a;
        totalPerim += polylineLengthKm(ring);
        if (r === 0 && a > bestRingArea) { bestRingArea = a; bestRing = ring; }
        for (let i = 0; i < ring.length; i++) extendPt(ring[i]);
      }
    }

    let centroid = { lon: 0, lat: 0 };
    if (bestRing && bestRing.length >= 3) {
      let twiceArea = 0, cx = 0, cy = 0;
      for (let i = 0; i < bestRing.length - 1; i++) {
        const x0 = bestRing[i][0], y0 = bestRing[i][1];
        const x1 = bestRing[i + 1][0], y1 = bestRing[i + 1][1];
        const f = x0 * y1 - x1 * y0;
        twiceArea += f;
        cx += (x0 + x1) * f;
        cy += (y0 + y1) * f;
      }
      if (Math.abs(twiceArea) > 1e-12) {
        const lon = cx / (3 * twiceArea);
        const lat = cy / (3 * twiceArea);
        if (isFinite(lon) && isFinite(lat)) centroid = { lon, lat };
      } else if (isFinite(minLon) && isFinite(maxLon)) {
        centroid = { lon: (minLon + maxLon) / 2, lat: (minLat + maxLat) / 2 };
      }
    } else if (isFinite(minLon) && isFinite(maxLon)) {
      centroid = { lon: (minLon + maxLon) / 2, lat: (minLat + maxLat) / 2 };
    }

    return { minLon, minLat, maxLon, maxLat, areaSqKm: Math.max(0, totalArea), lengthKm: 0, perimeterKm: totalPerim, centroid };
  }

  // --------------------------------------------------------------------------
  // Geometry Editing Helpers: Translate (Move), Hit Testing, Reshape
  // --------------------------------------------------------------------------
  function translateGeometry(geom, dLon, dLat) {
    if (!geom || !geom.coordinates) return;
    const t = geom.type;
    if (t === 'Point') {
      geom.coordinates[0] += dLon;
      geom.coordinates[1] += dLat;
    } else if (t === 'MultiPoint' || t === 'LineString') {
      geom.coordinates.forEach((pt) => { pt[0] += dLon; pt[1] += dLat; });
    } else if (t === 'MultiLineString' || t === 'Polygon') {
      geom.coordinates.forEach((part) => part.forEach((pt) => { pt[0] += dLon; pt[1] += dLat; }));
    } else if (t === 'MultiPolygon') {
      geom.coordinates.forEach((poly) => poly.forEach((ring) => ring.forEach((pt) => { pt[0] += dLon; pt[1] += dLat; })));
    }
  }

  function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 0) t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const cx = ax + t * dx, cy = ay + t * dy;
    return (px - cx) * (px - cx) + (py - cy) * (py - cy);
  }

  function segmentIntersection(a1, a2, b1, b2) {
    const x1 = a1[0], y1 = a1[1], x2 = a2[0], y2 = a2[1];
    const x3 = b1[0], y3 = b1[1], x4 = b2[0], y4 = b2[1];
    const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(denom) < 1e-14) return null;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
    const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;
    if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
      return {
        pt: [x1 + t * (x2 - x1), y1 + t * (y2 - y1)],
        t: Math.max(0, Math.min(1, t)),
        u: Math.max(0, Math.min(1, u))
      };
    }
    return null;
  }

  function signedRingAreaPlanar(ring) {
    let a = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    return a / 2;
  }

  function reshapePolygonByLine(multiPolyGeom, sketchLine) {
    if (!multiPolyGeom || !Array.isArray(sketchLine) || sketchLine.length < 2) return null;
    const polys = multiPolyGeom.type === 'Polygon' ? [multiPolyGeom.coordinates] : multiPolyGeom.coordinates;
    let reshapedAny = false;
    const outPolys = polys.map((poly) => {
      const outer = poly[0];
      if (!Array.isArray(outer) || outer.length < 4) return poly;

      // Find all intersections between sketchLine segments and outer ring edges
      const hits = [];
      for (let si = 0; si < sketchLine.length - 1; si++) {
        for (let ri = 0; ri < outer.length - 1; ri++) {
          const hit = segmentIntersection(sketchLine[si], sketchLine[si + 1], outer[ri], outer[ri + 1]);
          if (hit) {
            hits.push({
              sketchPos: si + hit.t,
              ringPos: ri + hit.u,
              si, ri, t: hit.t, u: hit.u,
              pt: hit.pt
            });
          }
        }
      }
      if (hits.length < 2) return poly;

      hits.sort((a, b) => a.sketchPos - b.sketchPos);
      // Deduplicate hits that are virtually identical (at shared vertex)
      const uniqHits = [hits[0]];
      for (let i = 1; i < hits.length; i++) {
        const prev = uniqHits[uniqHits.length - 1];
        const d = Math.hypot(hits[i].pt[0] - prev.pt[0], hits[i].pt[1] - prev.pt[1]);
        if (d > 1e-9) uniqHits.push(hits[i]);
      }
      if (uniqHits.length < 2) return poly;

      const h1 = uniqHits[0];
      const h2 = uniqHits[uniqHits.length - 1];

      // Build sketch path strictly between h1 and h2
      const sketchMid = [h1.pt];
      for (let k = Math.floor(h1.sketchPos) + 1; k <= Math.floor(h2.sketchPos); k++) {
        if (k < sketchLine.length) sketchMid.push([sketchLine[k][0], sketchLine[k][1]]);
      }
      sketchMid.push(h2.pt);

      // Extract the two candidate arcs of the closed outer ring between h1.ringPos and h2.ringPos
      const nVerts = outer.length - 1; // last vertex repeats [0]
      const walkRingArc = (fromHit, toHit) => {
        const arc = [fromHit.pt];
        let idx = (fromHit.ri + 1) % nVerts;
        let guard = 0;
        const targetNext = (toHit.ri + 1) % nVerts;
        if (fromHit.ri === toHit.ri && fromHit.u < toHit.u) {
          arc.push(toHit.pt);
          return arc;
        }
        while (guard++ <= nVerts + 2) {
          arc.push([outer[idx][0], outer[idx][1]]);
          if (idx === toHit.ri) break;
          idx = (idx + 1) % nVerts;
          if (idx === targetNext && fromHit.ri === toHit.ri) break;
        }
        arc.push(toHit.pt);
        return arc;
      };

      const arcA = walkRingArc(h1, h2); // h1 -> h2 along ring
      const arcB = walkRingArc(h2, h1); // h2 -> h1 along ring

      // Candidate 1: keep arcB (h2->h1) + sketchMid (h1->h2)
      const cand1 = [...arcB, ...sketchMid.slice(1)];
      if (cand1[0][0] !== cand1[cand1.length - 1][0] || cand1[0][1] !== cand1[cand1.length - 1][1]) {
        cand1.push([cand1[0][0], cand1[0][1]]);
      }
      // Candidate 2: keep arcA (h1->h2) + reversed sketchMid (h2->h1)
      const sketchRev = sketchMid.slice().reverse();
      const cand2 = [...arcA, ...sketchRev.slice(1)];
      if (cand2[0][0] !== cand2[cand2.length - 1][0] || cand2[0][1] !== cand2[cand2.length - 1][1]) {
        cand2.push([cand2[0][0], cand2[0][1]]);
      }

      // ArcGIS/QGIS Reshape rule: keep the candidate with the LARGER area (preserves the main body!)
      const a1 = Math.abs(signedRingAreaPlanar(cand1));
      const a2 = Math.abs(signedRingAreaPlanar(cand2));
      const chosen = a1 >= a2 ? cand1 : cand2;
      if (chosen.length >= 4 && Math.max(a1, a2) > 1e-12) {
        reshapedAny = true;
        return [chosen, ...poly.slice(1)];
      }
      return poly;
    });

    return reshapedAny ? { type: 'MultiPolygon', coordinates: outPolys } : null;
  }

  function reshapeLineByLine(multiLineGeom, sketchLine) {
    if (!multiLineGeom || !Array.isArray(sketchLine) || sketchLine.length < 2) return null;
    const lines = multiLineGeom.type === 'LineString' ? [multiLineGeom.coordinates] : multiLineGeom.coordinates;
    let reshapedAny = false;
    const outLines = lines.map((line) => {
      if (!Array.isArray(line) || line.length < 2) return line;
      const hits = [];
      for (let si = 0; si < sketchLine.length - 1; si++) {
        for (let li = 0; li < line.length - 1; li++) {
          const hit = segmentIntersection(sketchLine[si], sketchLine[si + 1], line[li], line[li + 1]);
          if (hit) hits.push({ sketchPos: si + hit.t, linePos: li + hit.u, si, li, pt: hit.pt });
        }
      }
      if (hits.length < 2) return line;
      hits.sort((a, b) => a.sketchPos - b.sketchPos);
      const h1 = hits[0], h2 = hits[hits.length - 1];
      const sketchMid = [h1.pt];
      for (let k = Math.floor(h1.sketchPos) + 1; k <= Math.floor(h2.sketchPos); k++) {
        if (k < sketchLine.length) sketchMid.push([sketchLine[k][0], sketchLine[k][1]]);
      }
      sketchMid.push(h2.pt);

      const forward = h1.linePos <= h2.linePos;
      const firstH = forward ? h1 : h2;
      const lastH = forward ? h2 : h1;
      const replacement = forward ? sketchMid : sketchMid.slice().reverse();

      const before = line.slice(0, Math.floor(firstH.linePos) + 1).map((p) => [p[0], p[1]]);
      const after = line.slice(Math.floor(lastH.linePos) + 1).map((p) => [p[0], p[1]]);
      reshapedAny = true;
      return [...before, ...replacement, ...after];
    });
    return reshapedAny ? { type: 'MultiLineString', coordinates: outLines } : null;
  }

  // --------------------------------------------------------------------------
  // OGC GeoPackage 1.3 WKB Encoder & Decoder (Point, Line, Polygon & Multi*)
  // --------------------------------------------------------------------------
  function encodeGeoPackageGeometry(geom) {
    if (!geom || !geom.type || !geom.coordinates) return null;
    const kind = geomKindOf(geom);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const trackPt = (pt) => {
      if (pt[0] < minX) minX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] > maxY) maxY = pt[1];
    };

    if (kind === 'point') {
      const pts = (geom.type === 'Point' ? [geom.coordinates] : geom.coordinates)
        .filter((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]));
      if (!pts.length) return null;
      pts.forEach(trackPt);
      const headerLen = 40;
      const wkbLen = 9 + pts.length * 21; // MultiPoint header(9) + N * Point(1+4+16)
      const buf = new ArrayBuffer(headerLen + wkbLen);
      const dv = new DataView(buf);
      dv.setUint8(0, 0x47); dv.setUint8(1, 0x50); dv.setUint8(2, 0x00); dv.setUint8(3, 0x03);
      dv.setInt32(4, 4326, true);
      dv.setFloat64(8, minX, true); dv.setFloat64(16, maxX, true); dv.setFloat64(24, minY, true); dv.setFloat64(32, maxY, true);
      let off = 40;
      dv.setUint8(off, 1); off += 1;
      dv.setUint32(off, 4, true); off += 4; // MultiPoint
      dv.setUint32(off, pts.length, true); off += 4;
      for (let i = 0; i < pts.length; i++) {
        dv.setUint8(off, 1); off += 1;
        dv.setUint32(off, 1, true); off += 4; // Point
        dv.setFloat64(off, pts[i][0], true); off += 8;
        dv.setFloat64(off, pts[i][1], true); off += 8;
      }
      return { bytes: new Uint8Array(buf), minX, minY, maxX, maxY };
    }

    if (kind === 'line') {
      const lines = (geom.type === 'LineString' ? [geom.coordinates] : geom.coordinates)
        .map((l) => (Array.isArray(l) ? l.filter((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1])) : []))
        .filter((l) => l.length >= 2);
      if (!lines.length) return null;
      let wkbLen = 9;
      lines.forEach((l) => {
        l.forEach(trackPt);
        wkbLen += 9 + l.length * 16;
      });
      const buf = new ArrayBuffer(40 + wkbLen);
      const dv = new DataView(buf);
      dv.setUint8(0, 0x47); dv.setUint8(1, 0x50); dv.setUint8(2, 0x00); dv.setUint8(3, 0x03);
      dv.setInt32(4, 4326, true);
      dv.setFloat64(8, minX, true); dv.setFloat64(16, maxX, true); dv.setFloat64(24, minY, true); dv.setFloat64(32, maxY, true);
      let off = 40;
      dv.setUint8(off, 1); off += 1;
      dv.setUint32(off, 5, true); off += 4; // MultiLineString
      dv.setUint32(off, lines.length, true); off += 4;
      for (let li = 0; li < lines.length; li++) {
        const l = lines[li];
        dv.setUint8(off, 1); off += 1;
        dv.setUint32(off, 2, true); off += 4; // LineString
        dv.setUint32(off, l.length, true); off += 4;
        for (let i = 0; i < l.length; i++) {
          dv.setFloat64(off, l[i][0], true); off += 8;
          dv.setFloat64(off, l[i][1], true); off += 8;
        }
      }
      return { bytes: new Uint8Array(buf), minX, minY, maxX, maxY };
    }

    // Polygon / MultiPolygon
    const rawPolys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    const cleanPolys = [];
    for (let p = 0; p < rawPolys.length; p++) {
      const poly = rawPolys[p];
      if (!Array.isArray(poly)) continue;
      const cleanRings = [];
      for (let r = 0; r < poly.length; r++) {
        const ring = poly[r];
        if (!Array.isArray(ring) || ring.length < 3) continue;
        const pts = [];
        for (let i = 0; i < ring.length; i++) {
          const x = Number(ring[i][0]), y = Number(ring[i][1]);
          if (isFinite(x) && isFinite(y)) {
            pts.push([x, y]);
            trackPt([x, y]);
          }
        }
        if (pts.length < 3) continue;
        const f0 = pts[0], fl = pts[pts.length - 1];
        if (f0[0] !== fl[0] || f0[1] !== fl[1]) pts.push([f0[0], f0[1]]);
        cleanRings.push(pts);
      }
      if (cleanRings.length) cleanPolys.push(cleanRings);
    }
    if (!cleanPolys.length) return null;

    let wkbLen = 9;
    cleanPolys.forEach((poly) => {
      wkbLen += 9;
      poly.forEach((ring) => { wkbLen += 4 + ring.length * 16; });
    });
    const buf = new ArrayBuffer(40 + wkbLen);
    const dv = new DataView(buf);
    dv.setUint8(0, 0x47); dv.setUint8(1, 0x50); dv.setUint8(2, 0x00); dv.setUint8(3, 0x03);
    dv.setInt32(4, 4326, true);
    dv.setFloat64(8, minX, true); dv.setFloat64(16, maxX, true); dv.setFloat64(24, minY, true); dv.setFloat64(32, maxY, true);
    let off = 40;
    dv.setUint8(off, 1); off += 1;
    dv.setUint32(off, 6, true); off += 4; // MultiPolygon
    dv.setUint32(off, cleanPolys.length, true); off += 4;
    for (let p = 0; p < cleanPolys.length; p++) {
      const poly = cleanPolys[p];
      dv.setUint8(off, 1); off += 1;
      dv.setUint32(off, 3, true); off += 4; // Polygon
      dv.setUint32(off, poly.length, true); off += 4;
      for (let r = 0; r < poly.length; r++) {
        const ring = poly[r];
        dv.setUint32(off, ring.length, true); off += 4;
        for (let i = 0; i < ring.length; i++) {
          dv.setFloat64(off, ring[i][0], true); off += 8;
          dv.setFloat64(off, ring[i][1], true); off += 8;
        }
      }
    }
    return { bytes: new Uint8Array(buf), minX, minY, maxX, maxY };
  }

  function decodeGeoPackageGeometry(rawBytes) {
    if (!rawBytes || rawBytes.byteLength < 10) return null;
    const u8 = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let off = 0;
    if (u8[0] === 0x47 && u8[1] === 0x50) {
      const flags = u8[3];
      if ((flags & 0x10) !== 0) return null; // Empty geometry
      const envCode = (flags >> 1) & 0x07;
      const envBytesMap = [0, 32, 48, 48, 64];
      off = 8 + (envBytesMap[envCode] || 0);
    }

    function readWkbGeometry() {
      if (off + 5 > u8.byteLength) return null;
      const le = dv.getUint8(off) === 1; off += 1;
      const rawType = dv.getUint32(off, le); off += 4;
      let dims = 2;
      let baseType = rawType;
      if ((rawType & 0x80000000) !== 0) dims += 1;
      if ((rawType & 0x40000000) !== 0) dims += 1;
      if ((rawType & 0x20000000) !== 0) off += 4; // EWKB SRID
      baseType = rawType & 0x0fffffff;
      if (baseType >= 3000) { dims = 4; baseType -= 3000; }
      else if (baseType >= 2000) { dims = 3; baseType -= 2000; }
      else if (baseType >= 1000) { dims = 3; baseType -= 1000; }
      const stride = dims * 8;

      const readPt = () => {
        const x = dv.getFloat64(off, le);
        const y = dv.getFloat64(off + 8, le);
        off += stride;
        return [x, y];
      };

      if (baseType === 1) { // Point
        return { type: 'MultiPoint', coordinates: [readPt()] };
      }
      if (baseType === 2) { // LineString
        const n = dv.getUint32(off, le); off += 4;
        const pts = [];
        for (let i = 0; i < n; i++) pts.push(readPt());
        return { type: 'MultiLineString', coordinates: [pts] };
      }
      if (baseType === 3) { // Polygon
        const numRings = dv.getUint32(off, le); off += 4;
        const rings = [];
        for (let r = 0; r < numRings; r++) {
          const numPts = dv.getUint32(off, le); off += 4;
          const ring = [];
          for (let i = 0; i < numPts; i++) ring.push(readPt());
          rings.push(ring);
        }
        return { type: 'MultiPolygon', coordinates: [rings] };
      }
      if (baseType === 4) { // MultiPoint
        const n = dv.getUint32(off, le); off += 4;
        const pts = [];
        for (let i = 0; i < n; i++) {
          const sub = readWkbGeometry();
          if (sub && sub.coordinates) sub.coordinates.forEach((p) => pts.push(p));
        }
        return { type: 'MultiPoint', coordinates: pts };
      }
      if (baseType === 5) { // MultiLineString
        const n = dv.getUint32(off, le); off += 4;
        const lines = [];
        for (let i = 0; i < n; i++) {
          const sub = readWkbGeometry();
          if (sub && sub.coordinates) sub.coordinates.forEach((l) => lines.push(l));
        }
        return { type: 'MultiLineString', coordinates: lines };
      }
      if (baseType === 6) { // MultiPolygon
        const n = dv.getUint32(off, le); off += 4;
        const polys = [];
        for (let i = 0; i < n; i++) {
          const sub = readWkbGeometry();
          if (sub && sub.coordinates) sub.coordinates.forEach((poly) => polys.push(poly));
        }
        return { type: 'MultiPolygon', coordinates: polys };
      }
      return null;
    }

    try {
      return readWkbGeometry();
    } catch (_) {
      return null;
    }
  }

  global.TGISGeo = {
    DEG2RAD,
    WGS84_A,
    WGS84_F,
    WGS84_E2,
    WGS84_E,
    EARTH_R,
    QP_TERM,
    authLatTerm,
    utmToWgs84,
    wgs84ToUtm,
    indian1975GeoToWgs84,
    wgs84GeoToIndian1975,
    indian1975UtmToWgs84,
    wgs84ToIndian1975Utm,
    webMercatorToWgs84,
    wgs84ToWebMercator,
    vincentyDirect,
    geomKindOf,
    convertCoordIfUtm,
    convertCoordsArray,
    normalizeGeometry,
    inferLayerGeomType,
    haversineKm,
    haversineMeters: (lon1, lat1, lon2, lat2) => haversineKm(lon1, lat1, lon2, lat2) * 1000,
    ringAreaSqKm,
    polylineLengthKm,
    computeFeatureMetrics,
    translateGeometry,
    pointToSegmentDistSq,
    segmentIntersection,
    reshapePolygonByLine,
    reshapeLineByLine,
    encodeGeoPackageGeometry,
    decodeGeoPackageGeometry
  };
})(typeof window !== 'undefined' ? window : globalThis);
