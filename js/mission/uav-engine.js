/* ============================================================================
 * TGIS Mission Control — Pure-JS UAV Engine (js/mission/uav-engine.js)
 * 100% Serverless & Offline-First Client-Side Port of AeroFocus main.py:
 *  - UTM Miter Buffer (join_style=2, Shapely-equivalent via TGISGeo + polygon-clipping)
 *  - Offline Tambon / Amphoe / Province Reverse Geocoding (delta-compact PIP)
 *  - Open-Meteo SRTM Terrain Elevation (20x20 grid + boundary, chunked w/ cache)
 *  - Geodesic Vincenty UAV Line-of-Sight (LOS) Profile + Native Canvas 2D Chart
 *  - Pure-JS Offline UAV Package ZIP (Mission KML + Buffer/Pins KML + Mission_Data.xlsx)
 * ============================================================================ */
(function (global) {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

  function getGeo() {
    if (!global.TGISGeo) throw new Error('TGISGeo (js/geometry-core.js) is required');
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

  // --------------------------------------------------------------------------
  // 1. Geodesic Inverse (Vincenty) & Bearing Helpers
  // --------------------------------------------------------------------------
  function vincentyInverse(lon1Deg, lat1Deg, lon2Deg, lat2Deg) {
    const geo = getGeo();
    const a = geo.WGS84_A || 6378137.0;
    const f = geo.WGS84_F || (1 / 298.257223563);
    const b = a * (1 - f);

    const phi1 = lat1Deg * DEG2RAD;
    const phi2 = lat2Deg * DEG2RAD;
    const L = (lon2Deg - lon1Deg) * DEG2RAD;

    if (Math.abs(phi1 - phi2) < 1e-12 && Math.abs(L) < 1e-12) {
      return { distanceM: 0, azimuthDeg: 0, compass: 'N' };
    }

    const U1 = Math.atan((1 - f) * Math.tan(phi1));
    const U2 = Math.atan((1 - f) * Math.tan(phi2));
    const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
    const sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);

    let lam = L;
    let sinSigma = 0, cosSigma = 0, sigma = 0;
    let sinAlpha = 0, cosSqAlpha = 0, cos2SigmaM = 0;
    let sinLam = 0, cosLam = 0;
    let converged = false;

    for (let iter = 0; iter < 100; iter++) {
      sinLam = Math.sin(lam);
      cosLam = Math.cos(lam);
      const t1 = cosU2 * sinLam;
      const t2 = cosU1 * sinU2 - sinU1 * cosU2 * cosLam;
      sinSigma = Math.sqrt(t1 * t1 + t2 * t2);
      if (sinSigma === 0) {
        return { distanceM: 0, azimuthDeg: 0, compass: 'N' };
      }
      cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
      sigma = Math.atan2(sinSigma, cosSigma);
      sinAlpha = (cosU1 * cosU2 * sinLam) / sinSigma;
      cosSqAlpha = 1 - sinAlpha * sinAlpha;
      cos2SigmaM = cosSqAlpha !== 0 ? (cosSigma - (2 * sinU1 * sinU2) / cosSqAlpha) : 0;
      const C = (f / 16) * cosSqAlpha * (4 + f * (4 - 3 * cosSqAlpha));
      const lamPrev = lam;
      lam = L + (1 - C) * f * sinAlpha * (
        sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM))
      );
      if (Math.abs(lam - lamPrev) < 1e-12) {
        converged = true;
        break;
      }
    }

    if (!converged) {
      const distM = geo.haversineKm(lon1Deg, lat1Deg, lon2Deg, lat2Deg) * 1000;
      const y = Math.sin(L) * Math.cos(phi2);
      const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(L);
      const az = ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
      return { distanceM: distM, azimuthDeg: az, compass: COMPASS_8[Math.round(az / 45) % 8] };
    }

    const uSq = (cosSqAlpha * (a * a - b * b)) / (b * b);
    const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
    const deltaSigma = B * sinSigma * (
      cos2SigmaM + (B / 4) * (
        cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
        (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)
      )
    );
    const distanceM = b * A * (sigma - deltaSigma);
    const azRad = Math.atan2(cosU2 * sinLam, cosU1 * sinU2 - sinU1 * cosU2 * cosLam);
    const azimuthDeg = ((azRad * RAD2DEG) + 360) % 360;
    return {
      distanceM,
      azimuthDeg,
      compass: COMPASS_8[Math.round(azimuthDeg / 45) % 8]
    };
  }

  // --------------------------------------------------------------------------
  // 2. Planar Ring Helpers & Point-in-Polygon (Ray Casting)
  // --------------------------------------------------------------------------
  function normalizeClosedRing(coords) {
    if (!Array.isArray(coords)) return [];
    const pts = [];
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      if (!Array.isArray(c) || c.length < 2) continue;
      const x = Number(c[0]), y = Number(c[1]);
      if (!isFinite(x) || !isFinite(y)) continue;
      if (!pts.length || Math.abs(pts[pts.length - 1][0] - x) > 1e-11 || Math.abs(pts[pts.length - 1][1] - y) > 1e-11) {
        pts.push([x, y]);
      }
    }
    if (pts.length > 1 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-11 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-11) {
      pts.pop();
    }
    if (pts.length < 3) return [];
    pts.push([pts[0][0], pts[0][1]]);
    return pts;
  }

  function signedArea2D(ring) {
    let a = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    return a * 0.5;
  }

  function ringCentroid2D(ring) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const x0 = ring[i][0], y0 = ring[i][1];
      const x1 = ring[i + 1][0], y1 = ring[i + 1][1];
      const cross = x0 * y1 - x1 * y0;
      a += cross;
      cx += (x0 + x1) * cross;
      cy += (y0 + y1) * cross;
    }
    if (Math.abs(a) < 1e-12) {
      let sx = 0, sy = 0;
      const n = Math.max(1, ring.length - 1);
      for (let i = 0; i < n; i++) { sx += ring[i][0]; sy += ring[i][1]; }
      return [sx / n, sy / n];
    }
    return [cx / (3 * a), cy / (3 * a)];
  }

  function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-15) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInPolygonRings(x, y, rings) {
    if (!rings || !rings.length) return false;
    if (!pointInRing(x, y, rings[0])) return false;
    for (let h = 1; h < rings.length; h++) {
      if (pointInRing(x, y, rings[h])) return false;
    }
    return true;
  }

  function lineIntersect2D(p1, d1, p2, d2) {
    const denom = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(denom) < 1e-12) return null;
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const t = (dx * d2[1] - dy * d2[0]) / denom;
    return [p1[0] + t * d1[0], p1[1] + t * d1[1]];
  }

  // --------------------------------------------------------------------------
  // 3. Pure-JS UTM Miter Buffer (Shapely buffer(d, join_style=2) equivalent)
  // --------------------------------------------------------------------------
  function bufferPlanarMiter(utmRingClosed, distMeters, miterLimit) {
    const d = Number(distMeters) || 0;
    if (d <= 0) return utmRingClosed.map((p) => [p[0], p[1]]);
    const mLim = Number(miterLimit) > 0 ? Number(miterLimit) : 5.0;

    // Ensure CCW winding so outward normal of edge (dx, dy) is (dy/L, -dx/L)
    let pts = utmRingClosed.slice(0, -1).map((p) => [p[0], p[1]]);
    if (signedArea2D(utmRingClosed) < 0) {
      pts.reverse();
    }
    const n = pts.length;
    if (n < 3) return utmRingClosed;

    // Precompute edge directions & outward unit normals
    const edges = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      const ux = dx / len, uy = dy / len;
      const nx = uy, ny = -ux; // outward normal for CCW ring
      edges.push({
        a, b, ux, uy, nx, ny,
        oa: [a[0] + nx * d, a[1] + ny * d],
        ob: [b[0] + nx * d, b[1] + ny * d]
      });
    }
    const m = edges.length;
    if (m < 3) return utmRingClosed;

    // Use polygonClipping union of (original + edge quads + convex miter triangles)
    // to guarantee zero self-intersections on concave/complex UAV polygons!
    const pc = global.polygonClipping;
    if (pc && typeof pc.union === 'function') {
      try {
        const shapes = [];
        const baseClosed = pts.concat([pts[0]]);
        shapes.push([[baseClosed]]);

        for (let i = 0; i < m; i++) {
          const e = edges[i];
          // Outward quad along edge e
          shapes.push([[[e.a, e.b, e.ob, e.oa, e.a]]]);

          // Corner join at e.b between edge e and next edge eNext
          const eNext = edges[(i + 1) % m];
          const cross = e.ux * eNext.uy - e.uy * eNext.ux;
          if (cross > 1e-7) {
            // Convex corner (left turn in CCW): exact miter or bevel if exceeding miterLimit
            const inter = lineIntersect2D(e.oa, [e.ux, e.uy], eNext.oa, [eNext.ux, eNext.uy]);
            if (inter) {
              const miterDist = Math.hypot(inter[0] - e.b[0], inter[1] - e.b[1]);
              if (miterDist <= mLim * d) {
                shapes.push([[[e.b, e.ob, inter, eNext.oa, e.b]]]);
              } else {
                // Bevel fallback when spike exceeds Shapely's default mitre_limit=5.0
                const bx = (e.nx + eNext.nx);
                const by = (e.ny + eNext.ny);
                const bl = Math.hypot(bx, by) || 1;
                const bnx = bx / bl, bny = by / bl;
                const bevelBase = [e.b[0] + bnx * (mLim * d), e.b[1] + bny * (mLim * d)];
                const bDir = [-bny, bnx];
                const c1 = lineIntersect2D(e.oa, [e.ux, e.uy], bevelBase, bDir) || e.ob;
                const c2 = lineIntersect2D(eNext.oa, [eNext.ux, eNext.uy], bevelBase, bDir) || eNext.oa;
                shapes.push([[[e.b, e.ob, c1, c2, eNext.oa, e.b]]]);
              }
            } else {
              shapes.push([[[e.b, e.ob, eNext.oa, e.b]]]);
            }
          }
        }

        const unioned = pc.union(...shapes);
        if (Array.isArray(unioned) && unioned.length) {
          // Pick largest outer ring (eliminates any degenerate slivers)
          let bestRing = null;
          let bestArea = -1;
          for (let i = 0; i < unioned.length; i++) {
            const outer = unioned[i] && unioned[i][0];
            if (!outer || outer.length < 4) continue;
            const area = Math.abs(signedArea2D(outer));
            if (area > bestArea) {
              bestArea = area;
              bestRing = outer;
            }
          }
          if (bestRing) {
            // Clean near-collinear redundant vertices from quad joins (< 0.02 m deviation)
            return simplifyCollinearPlanar(bestRing, 0.02);
          }
        }
      } catch (_) {
        // Fallback to direct miter ring below
      }
    }

    // Direct miter ring fallback (works with zero external libraries)
    const out = [];
    for (let i = 0; i < m; i++) {
      const ePrev = edges[(i - 1 + m) % m];
      const eCur = edges[i];
      const inter = lineIntersect2D(ePrev.oa, [ePrev.ux, ePrev.uy], eCur.oa, [eCur.ux, eCur.uy]);
      if (inter) {
        const miterDist = Math.hypot(inter[0] - eCur.a[0], inter[1] - eCur.a[1]);
        if (miterDist <= mLim * d) {
          out.push(inter);
        } else {
          out.push(ePrev.ob, eCur.oa);
        }
      } else {
        out.push(eCur.oa);
      }
    }
    if (out.length < 3) return utmRingClosed;
    out.push([out[0][0], out[0][1]]);
    return out;
  }

  function simplifyCollinearPlanar(closedRing, epsMeters) {
    const pts = closedRing.slice(0, -1);
    if (pts.length <= 3) return closedRing;
    const kept = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const next = pts[(i + 1) % n];
      if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) < epsMeters) continue;
      const dx = next[0] - prev[0];
      const dy = next[1] - prev[1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-9) {
        const perp = Math.abs((cur[0] - prev[0]) * dy - (cur[1] - prev[1]) * dx) / len;
        if (perp < epsMeters) continue;
      }
      kept.push(cur);
    }
    if (kept.length < 3) return closedRing;
    kept.push([kept[0][0], kept[0][1]]);
    return kept;
  }

  function computeUavAreaAndBuffer(coordsLonLat, bufferMeters) {
    const geo = getGeo();
    const innerRing = normalizeClosedRing(coordsLonLat);
    if (innerRing.length < 4) {
      throw new Error('Need at least 3 distinct coordinates for UAV mission polygon.');
    }
    const bufM = Math.max(0, Number(bufferMeters) || 0);
    const centroid = ringCentroid2D(innerRing);
    const utmZone = Math.floor((centroid[0] + 180) / 6) + 1;

    const utmRing = innerRing.map((c) => {
      const u = geo.wgs84ToUtm(c[0], c[1], utmZone);
      return [u.easting, u.northing];
    });
    const bufUtm = bufferPlanarMiter(utmRing, bufM, 5.0);
    const bufferRing = bufUtm.map((p) => geo.utmToWgs84(p[0], p[1], utmZone));
    // Ensure exact closure
    if (bufferRing.length >= 3) {
      bufferRing[bufferRing.length - 1] = [bufferRing[0][0], bufferRing[0][1]];
    }

    const innerAreaSqKm = typeof geo.ringAreaSqKm === 'function' ? geo.ringAreaSqKm(innerRing) : 0;
    const bufferAreaSqKm = typeof geo.ringAreaSqKm === 'function' ? geo.ringAreaSqKm(bufferRing) : 0;

    return {
      innerCoords: innerRing,
      bufferCoords: bufferRing,
      centroid: [+centroid[0].toFixed(6), +centroid[1].toFixed(6)],
      utmZone,
      bufferMeters: bufM,
      innerAreaSqKm,
      bufferAreaSqKm
    };
  }

  // --------------------------------------------------------------------------
  // 4. Offline Tambon / Amphoe / Province Reverse Geocoder (Lazy-Loaded)
  // --------------------------------------------------------------------------
  let tambonCache = null;
  let tambonLoadPromise = null;

  function decodeTambonItemV2(it, invScale) {
    const bb = it[3];
    const flatPolys = it[4];
    const polys = new Array(flatPolys.length);
    for (let pi = 0; pi < flatPolys.length; pi++) {
      const fRings = flatPolys[pi];
      const rings = new Array(fRings.length);
      for (let ri = 0; ri < fRings.length; ri++) {
        const arr = fRings[ri];
        const nPts = arr.length >> 1;
        const ring = new Array(nPts);
        let px = 0, py = 0;
        for (let k = 0; k < nPts; k++) {
          const dx = arr[k * 2];
          const dy = arr[k * 2 + 1];
          if (k === 0) { px = dx; py = dy; }
          else { px += dx; py += dy; }
          ring[k] = [px * invScale, py * invScale];
        }
        rings[ri] = ring;
      }
      polys[pi] = rings;
    }
    return {
      t: it[0] || '',
      a: it[1] || '',
      p: it[2] || '',
      minX: bb[0] * invScale,
      minY: bb[1] * invScale,
      maxX: bb[2] * invScale,
      maxY: bb[3] * invScale,
      polys
    };
  }

  function decodeTambonDataset(raw) {
    if (!raw || !Array.isArray(raw.items)) return [];
    const isV2 = raw.version === 2 && raw.encoding === 'delta_flat';
    const invScale = isV2 ? (1 / (raw.scale || 10000)) : 1;
    const out = new Array(raw.items.length);

    if (isV2) {
      for (let i = 0; i < raw.items.length; i++) {
        out[i] = decodeTambonItemV2(raw.items[i], invScale);
      }
      return out;
    }

    // Legacy v1 object format support
    for (let i = 0; i < raw.items.length; i++) {
      const it = raw.items[i];
      const bb = it.b || [0, 0, 0, 0];
      out[i] = {
        t: it.t || '',
        a: it.a || '',
        p: it.p || '',
        minX: bb[0],
        minY: bb[1],
        maxX: bb[2],
        maxY: bb[3],
        polys: it.g || []
      };
    }
    return out;
  }

  async function decodeTambonDatasetAsync(raw) {
    if (!raw || !Array.isArray(raw.items)) return [];
    const isV2 = raw.version === 2 && raw.encoding === 'delta_flat';
    if (!isV2 || raw.items.length < 512) return decodeTambonDataset(raw);
    const invScale = 1 / (raw.scale || 10000);
    const total = raw.items.length;
    const out = new Array(total);
    const nowFn = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? () => performance.now()
      : () => Date.now();
    let sliceStart = nowFn();
    for (let i = 0; i < total; i++) {
      out[i] = decodeTambonItemV2(raw.items[i], invScale);
      if ((i & 127) === 127 && (nowFn() - sliceStart) > 10) {
        await new Promise((r) => setTimeout(r, 0));
        sliceStart = nowFn();
      }
    }
    return out;
  }

  async function loadTambonDataset(urlOrData) {
    if (urlOrData && typeof urlOrData === 'object' && Array.isArray(urlOrData.items)) {
      tambonCache = decodeTambonDataset(urlOrData);
      return tambonCache;
    }
    if (tambonCache) return tambonCache;
    if (tambonLoadPromise) return tambonLoadPromise;
    const url = typeof urlOrData === 'string' && urlOrData ? urlOrData : './data/tambon_compact.json';
    tambonLoadPromise = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        tambonCache = await decodeTambonDatasetAsync(json);
        return tambonCache;
      } catch (err) {
        tambonLoadPromise = null;
        throw err;
      }
    })();
    return tambonLoadPromise;
  }

  function reverseGeocodeTambonSync(lon, lat, dataset, opts) {
    const items = dataset || tambonCache;
    if (!items || !items.length || !isFinite(lon) || !isFinite(lat)) return null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (lon < it.minX || lon > it.maxX || lat < it.minY || lat > it.maxY) continue;
      for (let pi = 0; pi < it.polys.length; pi++) {
        if (pointInPolygonRings(lon, lat, it.polys[pi])) {
          const parts = [it.t, it.a, it.p].filter(Boolean);
          return {
            tambon: it.t,
            amphoe: it.a,
            province: it.p,
            fullName: parts.join(' ').trim(),
            nearest: false
          };
        }
      }
    }
    // Optional coastal / boundary-gap fallback (within ~1.5 km)
    const fallbackDeg = (opts && opts.nearestFallbackDeg !== undefined) ? Number(opts.nearestFallbackDeg) : 0.015;
    if (fallbackDeg > 0) {
      let best = null;
      let bestD2 = fallbackDeg * fallbackDeg;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (lon < it.minX - fallbackDeg || lon > it.maxX + fallbackDeg || lat < it.minY - fallbackDeg || lat > it.maxY + fallbackDeg) continue;
        const cx = (it.minX + it.maxX) * 0.5;
        const cy = (it.minY + it.maxY) * 0.5;
        const d2 = (lon - cx) * (lon - cx) + (lat - cy) * (lat - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          best = it;
        }
      }
      if (best) {
        const parts = [best.t, best.a, best.p].filter(Boolean);
        return {
          tambon: best.t,
          amphoe: best.a,
          province: best.p,
          fullName: parts.join(' ').trim(),
          nearest: true
        };
      }
    }
    return null;
  }

  async function reverseGeocodeTambon(lon, lat, urlOrData) {
    const items = await loadTambonDataset(urlOrData);
    return reverseGeocodeTambonSync(lon, lat, items);
  }

  // --------------------------------------------------------------------------
  // 5. Open-Meteo SRTM Elevation (Chunked + Rate-Limited + Offline Safe)
  // --------------------------------------------------------------------------
  const elevationCache = new Map();

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function fetchOpenMeteoElevations(lats, lons, opts) {
    const o = opts || {};
    if (!Array.isArray(lats) || !lats.length) return { ok: true, elevations: [] };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, offline: true, error: 'Offline — terrain elevation requires internet access.' };
    }
    const fetchFn = typeof o.fetchFn === 'function' ? o.fetchFn : (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) {
      return { ok: false, offline: true, error: 'Fetch API unavailable.' };
    }

    const chunkSize = Math.max(10, Math.min(100, Number(o.chunkSize) || 80));
    const delayMs = o.delayMs !== undefined ? Number(o.delayMs) : 200;
    const timeoutMs = Number(o.timeoutMs) || 12000;
    const out = [];

    for (let i = 0; i < lats.length; i += chunkSize) {
      if (o.signal && o.signal.aborted) {
        return { ok: false, aborted: true, error: 'Elevation request cancelled.' };
      }
      const cLats = lats.slice(i, i + chunkSize);
      const cLons = lons.slice(i, i + chunkSize);
      const url = `https://api.open-meteo.com/v1/elevation?latitude=${cLats.join(',')}&longitude=${cLons.join(',')}`;

      let controller = null;
      let timer = null;
      try {
        if (typeof AbortController === 'function' && !o.signal) {
          controller = new AbortController();
          timer = setTimeout(() => controller.abort(), timeoutMs);
        }
        const resp = await fetchFn(url, {
          signal: o.signal || (controller ? controller.signal : undefined)
        });
        if (!resp || !resp.ok) {
          throw new Error(`Open-Meteo HTTP ${resp ? resp.status : 'error'}`);
        }
        const json = await resp.json();
        const arr = Array.isArray(json && json.elevation) ? json.elevation : [];
        if (arr.length !== cLats.length) {
          throw new Error('Unexpected elevation response length');
        }
        for (let k = 0; k < arr.length; k++) {
          const v = Number(arr[k]);
          out.push(isFinite(v) ? v : 10.0);
        }
      } catch (err) {
        return {
          ok: false,
          offline: /failed to fetch|network|abort/i.test(String(err && err.message)),
          error: (err && err.message) || 'Elevation lookup failed'
        };
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (i + chunkSize < lats.length && delayMs > 0) {
        await sleepMs(delayMs);
      }
    }
    return { ok: true, elevations: out };
  }

  function samplePolygonElevationPoints(coordsLonLat, gridSteps) {
    const ring = normalizeClosedRing(coordsLonLat);
    if (ring.length < 4) return { lats: [], lons: [] };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      if (ring[i][0] < minX) minX = ring[i][0];
      if (ring[i][1] < minY) minY = ring[i][1];
      if (ring[i][0] > maxX) maxX = ring[i][0];
      if (ring[i][1] > maxY) maxY = ring[i][1];
    }

    const steps = Math.max(4, Math.min(25, Number(gridSteps) || 20));
    const stepX = (maxX - minX) > 1e-7 ? (maxX - minX) / steps : 0.005;
    const stepY = (maxY - minY) > 1e-7 ? (maxY - minY) / steps : 0.005;

    const seen = new Set();
    const lats = [];
    const lons = [];
    const addPt = (lon, lat) => {
      const rLat = Math.round(lat * 1e5) / 1e5;
      const rLon = Math.round(lon * 1e5) / 1e5;
      const key = `${rLat},${rLon}`;
      if (seen.has(key)) return;
      seen.add(key);
      lats.push(rLat);
      lons.push(rLon);
    };

    // 1. Interior grid points
    for (let y = minY; y <= maxY + stepY * 0.5; y += stepY) {
      for (let x = minX; x <= maxX + stepX * 0.5; x += stepX) {
        if (pointInRing(x, y, ring)) addPt(x, y);
      }
    }

    // 2. Vertices & edge midpoints (ensures peaks along boundary aren't missed)
    for (let i = 0; i < ring.length - 1; i++) {
      const p1 = ring[i];
      const p2 = ring[i + 1];
      addPt(p1[0], p1[1]);
      addPt((p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5);
    }

    return { lats, lons };
  }

  async function computePolygonElevation(coordsLonLat, opts) {
    const o = opts || {};
    const ring = normalizeClosedRing(coordsLonLat);
    if (ring.length < 4) {
      return { ok: false, error: 'Need at least 3 coordinates.' };
    }
    const sig = ring.map((c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`).join('|');
    if (!o.force && elevationCache.has(sig)) {
      return { ...elevationCache.get(sig), cached: true };
    }

    const { lats, lons } = samplePolygonElevationPoints(ring, o.gridSteps || 20);
    const res = await fetchOpenMeteoElevations(lats, lons, o);
    if (!res.ok) return res;

    let minE = Infinity, maxE = -Infinity;
    for (let i = 0; i < res.elevations.length; i++) {
      const e = res.elevations[i];
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
    const result = {
      ok: true,
      minElevation: isFinite(minE) ? Math.round(minE * 10) / 10 : 10.0,
      maxElevation: isFinite(maxE) ? Math.round(maxE * 10) / 10 : 50.0,
      sampleCount: res.elevations.length
    };
    elevationCache.set(sig, result);
    return result;
  }

  // --------------------------------------------------------------------------
  // 6. UAV Line-of-Sight (LOS) Geodesic Analyzer + Native Canvas 2D Chart
  // --------------------------------------------------------------------------
  async function analyzeUavLos(baseLonLat, targetLonLat, opts) {
    const geo = getGeo();
    const o = opts || {};
    if (!Array.isArray(baseLonLat) || !Array.isArray(targetLonLat)) {
      return { ok: false, error: 'Missing Base or Target coordinate.' };
    }
    const lon1 = Number(baseLonLat[0]), lat1 = Number(baseLonLat[1]);
    const lon2 = Number(targetLonLat[0]), lat2 = Number(targetLonLat[1]);
    if (!isFinite(lon1) || !isFinite(lat1) || !isFinite(lon2) || !isFinite(lat2)) {
      return { ok: false, error: 'Invalid Base or Target coordinate.' };
    }

    const antennaHeight = isFinite(Number(o.antennaHeight)) ? Number(o.antennaHeight) : 5.0;
    const droneAltAgl = isFinite(Number(o.droneAltAgl)) ? Number(o.droneAltAgl) : 100.0;
    const numSamples = Math.max(5, Math.min(60, Number(o.numSamples) || 25));

    const inv = vincentyInverse(lon1, lat1, lon2, lat2);
    const totalDistM = inv.distanceM;
    const azimuthDeg = inv.azimuthDeg;

    const sampledCoords = [];
    const lats = [];
    const lons = [];
    for (let i = 0; i < numSamples; i++) {
      const frac = i / (numSamples - 1);
      let pt;
      if (i === 0) pt = [lon1, lat1];
      else if (i === numSamples - 1) pt = [lon2, lat2];
      else pt = geo.vincentyDirect(lon1, lat1, azimuthDeg, totalDistM * frac);
      sampledCoords.push([+pt[0].toFixed(6), +pt[1].toFixed(6)]);
      lats.push(+pt[1].toFixed(5));
      lons.push(+pt[0].toFixed(5));
    }

    let elevations = null;
    if (Array.isArray(o.mockElevations) && o.mockElevations.length === numSamples) {
      elevations = o.mockElevations.map(Number);
    } else {
      const elevRes = await fetchOpenMeteoElevations(lats, lons, o);
      if (!elevRes.ok) {
        return {
          ok: false,
          offline: Boolean(elevRes.offline),
          error: elevRes.error,
          totalDistanceM: Math.round(totalDistM * 10) / 10,
          azimuthDeg: Math.round(azimuthDeg * 10) / 10,
          compass: inv.compass
        };
      }
      elevations = elevRes.elevations;
    }

    const zStartMsl = elevations[0] + antennaHeight;
    const zEndMsl = elevations[elevations.length - 1] + droneAltAgl;

    const profile = [];
    const obstructions = [];
    let isBlocked = false;
    let minClearanceM = Infinity;

    for (let i = 0; i < numSamples; i++) {
      const frac = i / (numSamples - 1);
      const distFromBase = totalDistM * frac;
      const losAltMsl = zStartMsl + frac * (zEndMsl - zStartMsl);
      const terrainAltMsl = elevations[i];
      const clearanceM = losAltMsl - terrainAltMsl;
      if (clearanceM < minClearanceM) minClearanceM = clearanceM;
      const blocked = terrainAltMsl > losAltMsl;
      if (blocked) {
        isBlocked = true;
        obstructions.push({
          distanceM: Math.round(distFromBase * 10) / 10,
          terrainM: Math.round(terrainAltMsl * 10) / 10,
          losM: Math.round(losAltMsl * 10) / 10,
          deficitM: Math.round((terrainAltMsl - losAltMsl) * 10) / 10,
          coord: sampledCoords[i]
        });
      }
      profile.push({
        distanceM: Math.round(distFromBase * 10) / 10,
        terrainM: Math.round(terrainAltMsl * 10) / 10,
        losM: Math.round(losAltMsl * 10) / 10,
        blocked,
        coord: sampledCoords[i]
      });
    }

    const baseLoc = tambonCache ? reverseGeocodeTambonSync(lon1, lat1) : null;

    return {
      ok: true,
      isBlocked,
      totalDistanceM: Math.round(totalDistM * 10) / 10,
      azimuthDeg: Math.round(azimuthDeg * 10) / 10,
      compass: inv.compass,
      minClearanceM: Math.round(minClearanceM * 10) / 10,
      baseInfo: {
        coord: [lon1, lat1],
        antennaHeightM: antennaHeight,
        terrainElevationM: Math.round(elevations[0] * 10) / 10,
        totalAntennaMsl: Math.round(zStartMsl * 10) / 10,
        locationName: baseLoc ? baseLoc.fullName : ''
      },
      targetInfo: {
        coord: [lon2, lat2],
        droneAltAglM: droneAltAgl,
        terrainElevationM: Math.round(elevations[elevations.length - 1] * 10) / 10,
        totalDroneMsl: Math.round(zEndMsl * 10) / 10
      },
      profile,
      obstructions,
      obstructionsCount: obstructions.length
    };
  }

  /**
   * Instant synchronous LOS recalculation when Antenna or Drone AGL changes
   * without re-fetching SRTM terrain elevations.
   */
  function recomputeUavLosFromProfile(losResult, antennaHeightM, droneAltAglM) {
    if (!losResult || !losResult.ok || !Array.isArray(losResult.profile) || losResult.profile.length < 2) {
      return losResult;
    }
    const antM = Math.max(0, isFinite(Number(antennaHeightM)) ? Number(antennaHeightM) : 0);
    const aglM = Math.max(0, isFinite(Number(droneAltAglM)) ? Number(droneAltAglM) : 0);
    const srcProfile = losResult.profile;
    const n = srcProfile.length;
    const zStartMsl = srcProfile[0].terrainM + antM;
    const zEndMsl = srcProfile[n - 1].terrainM + aglM;

    const profile = [];
    const obstructions = [];
    let isBlocked = false;
    let minClearanceM = Infinity;

    for (let i = 0; i < n; i++) {
      const pt = srcProfile[i];
      const frac = i / (n - 1);
      const losAltMsl = zStartMsl + frac * (zEndMsl - zStartMsl);
      const terrainAltMsl = pt.terrainM;
      const clearanceM = losAltMsl - terrainAltMsl;
      if (clearanceM < minClearanceM) minClearanceM = clearanceM;
      const blocked = terrainAltMsl > losAltMsl;
      if (blocked) {
        isBlocked = true;
        obstructions.push({
          distanceM: pt.distanceM,
          terrainM: terrainAltMsl,
          losM: Math.round(losAltMsl * 10) / 10,
          deficitM: Math.round((terrainAltMsl - losAltMsl) * 10) / 10,
          coord: pt.coord
        });
      }
      profile.push({
        distanceM: pt.distanceM,
        terrainM: terrainAltMsl,
        losM: Math.round(losAltMsl * 10) / 10,
        blocked,
        coord: pt.coord
      });
    }

    return {
      ...losResult,
      isBlocked,
      minClearanceM: Math.round(minClearanceM * 10) / 10,
      baseInfo: {
        ...(losResult.baseInfo || {}),
        antennaHeightM: Math.round(antM * 100) / 100,
        totalAntennaMsl: Math.round(zStartMsl * 10) / 10
      },
      targetInfo: {
        ...(losResult.targetInfo || {}),
        droneAltAglM: Math.round(aglM * 100) / 100,
        totalDroneMsl: Math.round(zEndMsl * 10) / 10
      },
      profile,
      obstructions,
      obstructionsCount: obstructions.length
    };
  }

  /**
   * Native Canvas 2D renderer for UAV LOS Elevation Profile (zero Chart.js CDN,
   * crisp HiDPI & touch-zoom/pan friendly on iPad Safari & Desktop).
   */
  function renderLosProfileCanvas(canvas, losResult, viewState) {
    if (!canvas || !losResult || !Array.isArray(losResult.profile) || !losResult.profile.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
    const cssW = Math.round((rect && rect.width) || canvas.clientWidth || canvas.width || 520);
    const cssH = Math.round((rect && rect.height) || canvas.clientHeight || canvas.height || 320);
    if (cssW < 20 || cssH < 20) return;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.save();
    ctx.scale(dpr, dpr);

    const profile = losResult.profile;
    const totalKm = Math.max(0.001, (losResult.totalDistanceM || profile[profile.length - 1].distanceM || 1) / 1000);
    const v = viewState || {};
    const unit = v.unit === 'ft' ? 'ft' : 'm';
    const unitFactor = unit === 'ft' ? 3.280839895 : 1;
    const hasXMin = typeof v.xMin === 'number' && Number.isFinite(v.xMin);
    const hasXMax = typeof v.xMax === 'number' && Number.isFinite(v.xMax);
    const xMin = hasXMin ? Math.max(0, Math.min(totalKm - 0.001, v.xMin)) : 0;
    const xMax = hasXMax ? Math.min(totalKm, Math.max(xMin + 0.01, v.xMax)) : totalKm;

    let maxElev = 50;
    let minElev = Infinity;
    for (let i = 0; i < profile.length; i++) {
      const p = profile[i];
      if (p.terrainM > maxElev) maxElev = p.terrainM;
      if (p.losM > maxElev) maxElev = p.losM;
      if (p.terrainM < minElev) minElev = p.terrainM;
    }
    const maxDisp = maxElev * unitFactor;
    const minDisp = Math.min(minElev, 0) * unitFactor;
    const yStepMin = unit === 'ft' ? 50 : 20;
    const yStepMax = unit === 'ft' ? 200 : 50;
    const yPadTop = unit === 'ft' ? 120 : 35;
    const yMinDisp = Math.max(0, Math.floor((minDisp - yStepMin * 0.5) / yStepMin) * yStepMin);
    const yMaxDisp = Math.ceil((maxDisp + yPadTop) / yStepMax) * yStepMax;
    const yMin = yMinDisp / unitFactor;
    const yMax = yMaxDisp / unitFactor;

    const padL = unit === 'ft' ? 60 : 52, padR = 16, padT = 34, padB = 30;
    const pw = Math.max(40, cssW - padL - padR);
    const ph = Math.max(40, cssH - padT - padB);
    const sx = (km) => padL + ((km - xMin) / (xMax - xMin)) * pw;
    const sy = (m) => padT + ph - ((m - yMin) / Math.max(1, yMax - yMin)) * ph;

    // Background
    ctx.fillStyle = v.bgColor || '#f8fafc';
    ctx.fillRect(0, 0, cssW, cssH);

    // Gridlines & Y labels
    ctx.strokeStyle = v.gridColor || '#e2e8f0';
    ctx.fillStyle = v.axisColor || '#64748b';
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.lineWidth = 1;
    const yTicks = ph >= 260 ? 6 : 4;
    for (let i = 0; i <= yTicks; i++) {
      const valDisp = Math.round(yMinDisp + ((yMaxDisp - yMinDisp) * i) / yTicks);
      const y = sy(valDisp / unitFactor);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(cssW - padR, y); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${valDisp} ${unit}`, padL - 7, y + 3.5);
    }

    // X ticks
    const xTicks = pw >= 460 ? 6 : 5;
    for (let i = 0; i <= xTicks; i++) {
      const km = xMin + ((xMax - xMin) * i) / xTicks;
      const x = sx(km);
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      ctx.textAlign = i === xTicks ? 'right' : 'center';
      ctx.fillText(`${km.toFixed(2)} km`, i === xTicks ? Math.min(x + 6, cssW - 2) : x, cssH - 11);
    }

    // Compact legend along top bar
    if (cssW >= 340) {
      ctx.save();
      ctx.font = '600 10.5px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let lx = padL;
      const ly = 17;
      const drawLegendItem = (color, dashed, label) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.2;
        ctx.setLineDash(dashed ? [5, 3] : []);
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(lx + 16, ly);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#475569';
        ctx.fillText(label, lx + 20, ly + 0.5);
        lx += 26 + ctx.measureText(label).width;
      };
      drawLegendItem('#dc2626', false, `Terrain (MSL, ${unit})`);
      drawLegendItem(losResult.isBlocked ? '#dc2626' : '#059669', true, 'LOS Ray');
      ctx.restore();
    }

    // Clip plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Terrain area fill
    ctx.beginPath();
    ctx.moveTo(sx(profile[0].distanceM / 1000), sy(yMin));
    for (let i = 0; i < profile.length; i++) {
      ctx.lineTo(sx(profile[i].distanceM / 1000), sy(profile[i].terrainM));
    }
    ctx.lineTo(sx(profile[profile.length - 1].distanceM / 1000), sy(yMin));
    ctx.closePath();
    ctx.fillStyle = 'rgba(239, 68, 68, 0.18)';
    ctx.fill();

    // Terrain outline
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < profile.length; i++) {
      const x = sx(profile[i].distanceM / 1000);
      const y = sy(profile[i].terrainM);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // LOS ray
    ctx.strokeStyle = losResult.isBlocked ? '#dc2626' : '#059669';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx(0), sy(profile[0].losM));
    ctx.lineTo(sx(totalKm), sy(profile[profile.length - 1].losM));
    ctx.stroke();
    ctx.setLineDash([]);

    // Obstruction markers
    if (losResult.isBlocked) {
      ctx.fillStyle = '#dc2626';
      for (let i = 0; i < profile.length; i++) {
        if (!profile[i].blocked) continue;
        ctx.beginPath();
        ctx.arc(sx(profile[i].distanceM / 1000), sy(profile[i].terrainM), 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore(); // end plot clip

    // Base & Target dots — drawn outside the plot clip so end markers are not cut in half
    const bX = sx(0), bY = sy(profile[0].losM);
    const tX = sx(totalKm), tY = sy(profile[profile.length - 1].losM);
    const inView = (x) => x >= padL - 0.5 && x <= padL + pw + 0.5;
    if (inView(bX)) {
      ctx.fillStyle = '#2563eb';
      ctx.beginPath(); ctx.arc(bX, bY, 4.5, 0, Math.PI * 2); ctx.fill();
    }
    if (inView(tX)) {
      ctx.fillStyle = '#9333ea';
      ctx.beginPath(); ctx.arc(tX, tY, 4.5, 0, Math.PI * 2); ctx.fill();
    }

    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // 7. Pure-JS Offline UAV ZIP Package (KML + Buffer/Pins KML + Mission_Data.xlsx)
  // --------------------------------------------------------------------------
  function buildUavMissionKml(projectName, innerCoords) {
    const coordStr = innerCoords.map((c) => `${c[0].toFixed(6)},${c[1].toFixed(6)},0`).join(' ');
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escXml(projectName)}_Mission_Area</name>
    <Style id="uavMissionStyle">
      <LineStyle><color>ff00a5ff</color><width>3</width></LineStyle>
      <PolyStyle><color>4000a5ff</color></PolyStyle>
    </Style>
    <Placemark>
      <name>${escXml(projectName)}_Mission_Area</name>
      <styleUrl>#uavMissionStyle</styleUrl>
      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>${coordStr}</coordinates></LinearRing></outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;
  }

  function buildUavBufferKml(projectName, bufferMeters, bufferCoords) {
    const ddToDms = global.TGISNotam && global.TGISNotam.ddToDms
      ? global.TGISNotam.ddToDms
      : (dd, isLat) => `${Number(dd).toFixed(6)} ${isLat ? 'N' : 'E'}`;
    const coordStr = bufferCoords.map((c) => `${c[0].toFixed(6)},${c[1].toFixed(6)},0`).join(' ');
    const openVerts = bufferCoords.length > 1 ? bufferCoords.slice(0, -1) : bufferCoords;
    const pinsXml = openVerts.map((pt, idx) => {
      const lon = pt[0], lat = pt[1];
      const desc = `Lat: ${lat.toFixed(6)}, Lon: ${lon.toFixed(6)}\nDMS: ${ddToDms(lat, true)}, ${ddToDms(lon, false)}`;
      return `    <Placemark>
      <name>Buf_Pt_${idx + 1}</name>
      <description>${escXml(desc)}</description>
      <Point><coordinates>${lon.toFixed(6)},${lat.toFixed(6)},0</coordinates></Point>
    </Placemark>`;
    }).join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escXml(projectName)}_Buffer_${bufferMeters}m</name>
    <Style id="uavBufferStyle">
      <LineStyle><color>ff0000ef</color><width>2</width></LineStyle>
      <PolyStyle><color>400000ef</color></PolyStyle>
    </Style>
    <Placemark>
      <name>${escXml(projectName)}_Buffer_${bufferMeters}m</name>
      <styleUrl>#uavBufferStyle</styleUrl>
      <Polygon>
        <outerBoundaryIs><LinearRing><coordinates>${coordStr}</coordinates></LinearRing></outerBoundaryIs>
      </Polygon>
    </Placemark>
${pinsXml}
  </Document>
</kml>`;
  }

  function buildUavZipPackage(params) {
    const notam = global.TGISNotam;
    if (!notam || typeof notam.buildStyledTableXlsxBytes !== 'function' || typeof notam.buildZipBytes !== 'function') {
      throw new Error('TGISNotam (js/notam.js) is required for UAV ZIP export.');
    }
    const p = params || {};
    const projectName = notam.sanitizeFilename(p.projectName || 'UAV_PROJECT', 'UAV_PROJECT');
    const locationName = String(p.locationName || '-').trim() || '-';
    const uavRes = p.uavResult || computeUavAreaAndBuffer(p.coordinates, p.bufferMeters || 50);
    const bufferMeters = uavRes.bufferMeters;
    const centroidLon = uavRes.centroid[0];
    const centroidLat = uavRes.centroid[1];

    const basePt = p.basePoint || null;
    const hasBase = basePt && isFinite(Number(basePt.lat)) && isFinite(Number(basePt.lng));
    const tkLatDd = hasBase ? +Number(basePt.lat).toFixed(6) : '-';
    const tkLngDd = hasBase ? +Number(basePt.lng).toFixed(6) : '-';
    const tkLatDms = hasBase ? notam.ddToDms(Number(basePt.lat), true) : '-';
    const tkLngDms = hasBase ? notam.ddToDms(Number(basePt.lng), false) : '-';

    const minElevText = isFinite(Number(p.minElevation)) ? `${Number(p.minElevation)} Meters MSL` : '-';
    const maxElevText = isFinite(Number(p.maxElevation)) ? `${Number(p.maxElevation)} Meters MSL` : '-';

    const metaRows = [
      ['Project Name:', projectName],
      ['Location:', locationName],
      ['Take-off Latitude:', tkLatDms, tkLatDd],
      ['Take-off Longitude:', tkLngDms, tkLngDd],
      ['Centroid Latitude:', notam.ddToDms(centroidLat, true), +centroidLat.toFixed(6)],
      ['Centroid Longitude:', notam.ddToDms(centroidLon, false), +centroidLon.toFixed(6)],
      ['Buffer Distance:', `${bufferMeters} Meters`],
      ['Min Elevation (SRTM):', minElevText],
      ['Max Elevation (SRTM):', maxElevText]
    ];

    const openBuf = uavRes.bufferCoords.length > 1 ? uavRes.bufferCoords.slice(0, -1) : uavRes.bufferCoords;
    const tableRows = openBuf.map((pt, idx) => [
      `Point ${idx + 1}`,
      notam.ddToDms(pt[1], true),
      notam.ddToDms(pt[0], false),
      +pt[1].toFixed(6),
      +pt[0].toFixed(6)
    ]);

    const xlsxBytes = notam.buildStyledTableXlsxBytes({
      sheetName: 'Mission_Data',
      showGridLines: false,
      headerFillRgb: 'FFD96B27',
      colWidths: [22, 22, 22, 18, 18],
      metaRows,
      tableHeader: ['Buffer Vertex', 'Latitude (DMS)', 'Longitude (DMS)', 'Latitude (DD)', 'Longitude (DD)'],
      tableRows
    });

    const missionKmlName = `${projectName}_Mission_Area.kml`;
    const bufferKmlName = `${projectName}_Buffer_${bufferMeters}m.kml`;
    const xlsxName = `${projectName}_coordinates.xlsx`;

    const missionKml = buildUavMissionKml(projectName, uavRes.innerCoords);
    const bufferKml = buildUavBufferKml(projectName, bufferMeters, uavRes.bufferCoords);

    const zipBytes = notam.buildZipBytes([
      { name: missionKmlName, data: missionKml },
      { name: bufferKmlName, data: bufferKml },
      { name: xlsxName, data: xlsxBytes }
    ]);

    return {
      zipFilename: `${projectName}_UAV_Package.zip`,
      zipBytes,
      files: [missionKmlName, bufferKmlName, xlsxName],
      missionKml,
      bufferKml,
      xlsxBytes
    };
  }

  global.TGISMissionUav = {
    vincentyInverse,
    normalizeClosedRing,
    ringCentroid2D,
    pointInRing,
    pointInPolygonRings,
    computeUavAreaAndBuffer,
    loadTambonDataset,
    reverseGeocodeTambonSync,
    reverseGeocodeTambon,
    fetchOpenMeteoElevations,
    samplePolygonElevationPoints,
    computePolygonElevation,
    analyzeUavLos,
    recomputeUavLosFromProfile,
    renderLosProfileCanvas,
    buildUavMissionKml,
    buildUavBufferKml,
    buildUavZipPackage
  };
})(typeof window !== 'undefined' ? window : globalThis);
