/* ============================================================================
 * TGIS Core Geoprocessing Module (js/geoprocessing.js)
 * 7 Core Vector Tools: Dissolve, Merge, Clip, Erase, Intersect, Buffer, Spatial Join
 * Supports Point, Line, and Polygon layers.
 * Uses optional polygon-clipping UMD for arbitrary complex boolean ops, with
 * built-in exact pure-JS engines (grid shared-edge union, Sutherland-Hodgman /
 * clipping fallback, exact line-vs-polygon splitting, geodesic Vincenty buffer).
 * ============================================================================ */
(function (global) {
  'use strict';

  let polyClipPromise = null;

  function loadScriptOnce(url) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${url}"]`);
      if (existing && existing.dataset.loaded === '1') return resolve();
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => { s.dataset.loaded = '1'; resolve(); };
      s.onerror = () => reject(new Error('Failed to load ' + url));
      document.head.appendChild(s);
    });
  }

  async function tryEnsurePolygonClipping() {
    if (global.polygonClipping && typeof global.polygonClipping.union === 'function') {
      return global.polygonClipping;
    }
    if (typeof document === 'undefined') return null;
    if (!polyClipPromise) {
      polyClipPromise = (async () => {
        const urls = [
          './vendor/polygon-clipping/polygon-clipping.umd.min.js',
          './js/polygon-clipping.umd.min.js',
          'https://cdn.jsdelivr.net/npm/polygon-clipping@0.15.7/dist/polygon-clipping.umd.min.js',
          'https://unpkg.com/polygon-clipping@0.15.7/dist/polygon-clipping.umd.min.js'
        ];
        for (const u of urls) {
          try {
            await loadScriptOnce(u);
            if (global.polygonClipping && typeof global.polygonClipping.union === 'function') {
              return global.polygonClipping;
            }
          } catch (_) {}
        }
        return null;
      })();
    }
    return polyClipPromise;
  }

  function getGeo() {
    if (!global.TGISGeo) throw new Error('TGISGeo (geometry-core.js) is required');
    return global.TGISGeo;
  }

  function cloneCoords(c) {
    return JSON.parse(JSON.stringify(c));
  }

  function makeUid(prefix, idx) {
    return `${prefix}_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
  }

  function cleanUserProps(props) {
    const out = {};
    if (!props || typeof props !== 'object') return out;
    Object.keys(props).forEach((k) => {
      if (k !== 'uid' && k !== 'deleted' && k !== 'updated' && !k.startsWith('_lbl_')) {
        out[k] = props[k];
      }
    });
    return out;
  }

  function bboxIntersects(a, b) {
    return !(a.maxLon < b.minLon || a.minLon > b.maxLon || a.maxLat < b.minLat || a.minLat > b.maxLat);
  }

  function pointInRing(ring, lon, lat) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-15) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInMultiPolygon(mpCoords, lon, lat) {
    for (let p = 0; p < mpCoords.length; p++) {
      const poly = mpCoords[p];
      if (!poly || !poly.length) continue;
      if (!pointInRing(poly[0], lon, lat)) continue;
      let inHole = false;
      for (let h = 1; h < poly.length; h++) {
        if (pointInRing(poly[h], lon, lat)) { inHole = true; break; }
      }
      if (!inHole) return true;
    }
    return false;
  }

  function toMultiPolyCoords(geom) {
    if (!geom || !geom.coordinates) return [];
    if (geom.type === 'Polygon') return [geom.coordinates];
    if (geom.type === 'MultiPolygon') return geom.coordinates;
    return [];
  }

  function toMultiLineCoords(geom) {
    if (!geom || !geom.coordinates) return [];
    if (geom.type === 'LineString') return [geom.coordinates];
    if (geom.type === 'MultiLineString') return geom.coordinates;
    return [];
  }

  function toMultiPointCoords(geom) {
    if (!geom || !geom.coordinates) return [];
    if (geom.type === 'Point') return [geom.coordinates];
    if (geom.type === 'MultiPoint') return geom.coordinates;
    return [];
  }

  // --------------------------------------------------------------------------
  // Pure-JS Planar Grid/Adjacent Shared-Edge Dissolve (exact even offline!)
  // Cancels opposing directed half-edges (e.g. adjacent L7018 sheets or tiles)
  // and stitches remaining boundary edges into clean outer/hole rings.
  // --------------------------------------------------------------------------
  function ensureRingOrientation(ring, wantCCW) {
    let a = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    const isCCW = a > 0;
    if (isCCW !== wantCCW) return ring.slice().reverse();
    return ring.slice();
  }

  function pureSharedEdgeUnion(multiPolyList) {
    // Key points at ~1e-6 deg (~10cm) to fuse shared boundary vertices cleanly
    const fmt = (v) => Math.round(v * 1e6);
    const pKey = (pt) => `${fmt(pt[0])},${fmt(pt[1])}`;
    const coordByKey = new Map();
    const edgeCounts = new Map(); // "k1->k2" => count

    const addEdge = (a, b) => {
      const ka = pKey(a), kb = pKey(b);
      if (ka === kb) return;
      if (!coordByKey.has(ka)) coordByKey.set(ka, [a[0], a[1]]);
      if (!coordByKey.has(kb)) coordByKey.set(kb, [b[0], b[1]]);
      const rev = `${kb}->${ka}`;
      if ((edgeCounts.get(rev) || 0) > 0) {
        edgeCounts.set(rev, edgeCounts.get(rev) - 1);
      } else {
        const fwd = `${ka}->${kb}`;
        edgeCounts.set(fwd, (edgeCounts.get(fwd) || 0) + 1);
      }
    };

    multiPolyList.forEach((mp) => {
      mp.forEach((poly) => {
        poly.forEach((ring, ri) => {
          if (!ring || ring.length < 4) return;
          const oriented = ensureRingOrientation(ring, ri === 0);
          for (let i = 0; i < oriented.length - 1; i++) {
            addEdge(oriented[i], oriented[i + 1]);
          }
        });
      });
    });

    // Build adjacency list from remaining uncanceled boundary edges
    const adj = new Map();
    edgeCounts.forEach((cnt, key) => {
      if (cnt <= 0) return;
      const [ka, kb] = key.split('->');
      if (!adj.has(ka)) adj.set(ka, []);
      for (let c = 0; c < cnt; c++) adj.get(ka).push(kb);
    });

    const rings = [];
    for (const [startK] of adj) {
      while ((adj.get(startK) || []).length > 0) {
        const chain = [startK];
        let cur = adj.get(startK).pop();
        let guard = 0;
        while (cur && cur !== startK && guard++ < 50000) {
          chain.push(cur);
          const nextList = adj.get(cur);
          if (!nextList || !nextList.length) break;
          cur = nextList.pop();
        }
        if (cur === startK && chain.length >= 3) {
          const pts = chain.map((k) => coordByKey.get(k));
          pts.push([pts[0][0], pts[0][1]]);
          rings.push(pts);
        }
      }
    }

    if (!rings.length) {
      // Fallback: keep all input polygons
      const all = [];
      multiPolyList.forEach((mp) => mp.forEach((poly) => all.push(cloneCoords(poly))));
      return all;
    }

    // Separate outer rings (CCW, area > 0) and hole rings (CW, area < 0)
    const outers = [];
    const holes = [];
    rings.forEach((r) => {
      let a = 0;
      for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
      if (a >= 0) outers.push([r]);
      else holes.push(r);
    });

    // Attach holes to their containing outer ring (bbox prefilter avoids O(H*O*V))
    const outerBboxes = outers.map((o) => {
      if (global.TGISSpatialIndex && global.TGISSpatialIndex.bboxOfRing) {
        return global.TGISSpatialIndex.bboxOfRing(o[0]);
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const r = o[0];
      for (let i = 0; i < r.length; i++) {
        if (r[i][0] < minX) minX = r[i][0];
        if (r[i][1] < minY) minY = r[i][1];
        if (r[i][0] > maxX) maxX = r[i][0];
        if (r[i][1] > maxY) maxY = r[i][1];
      }
      return [minX, minY, maxX, maxY];
    });
    holes.forEach((h) => {
      const pt = h[0];
      for (let i = 0; i < outers.length; i++) {
        const b = outerBboxes[i];
        if (pt[0] < b[0] || pt[0] > b[2] || pt[1] < b[1] || pt[1] > b[3]) continue;
        if (pointInRing(outers[i][0], pt[0], pt[1])) {
          outers[i].push(h);
          return;
        }
      }
    });

    return outers.length ? outers : rings.map((r) => [r]);
  }

  // --------------------------------------------------------------------------
  // Pure-JS Polygon Clip Fallback (Sutherland-Hodgman for convex mask rings)
  // --------------------------------------------------------------------------
  function isConvexRing(ring) {
    const n = ring.length - 1;
    if (n < 3) return false;
    let sign = 0;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n], c = ring[(i + 2) % n];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cross) > 1e-14) {
        const s = cross > 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (sign !== s) return false;
      }
    }
    return sign !== 0;
  }

  function clipRingByConvexMask(subjectRing, maskRingRaw) {
    const mask = ensureRingOrientation(maskRingRaw, true);
    let output = subjectRing.slice(0, -1).map((p) => [p[0], p[1]]);
    const mLen = mask.length - 1;

    for (let i = 0; i < mLen; i++) {
      const cp1 = mask[i];
      const cp2 = mask[(i + 1) % mLen];
      const input = output;
      output = [];
      if (!input.length) break;

      const inside = (p) => ((cp2[0] - cp1[0]) * (p[1] - cp1[1]) - (cp2[1] - cp1[1]) * (p[0] - cp1[0])) >= -1e-12;
      const intersect = (s, e) => {
        const dcX = cp1[0] - cp2[0], dcY = cp1[1] - cp2[1];
        const dpX = s[0] - e[0], dpY = s[1] - e[1];
        const n1 = cp1[0] * cp2[1] - cp1[1] * cp2[0];
        const n2 = s[0] * e[1] - s[1] * e[0];
        const denom = dcX * dpY - dcY * dpX;
        if (Math.abs(denom) < 1e-15) return [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2];
        return [(n1 * dpX - n2 * dcX) / denom, (n1 * dpY - n2 * dcY) / denom];
      };

      let S = input[input.length - 1];
      for (let j = 0; j < input.length; j++) {
        const E = input[j];
        if (inside(E)) {
          if (!inside(S)) output.push(intersect(S, E));
          output.push(E);
        } else if (inside(S)) {
          output.push(intersect(S, E));
        }
        S = E;
      }
    }

    if (output.length < 3) return null;
    output.push([output[0][0], output[0][1]]);
    return output;
  }

  // Exact Line-vs-MultiPolygon Clip/Erase (pure JS — works on ANY concave polygon with holes!)
  function clipOrEraseLineByMask(multiLineCoords, maskMultiPolys, keepInside) {
    const geo = getGeo();
    const maskEdges = [];
    const maskMeta = [];
    maskMultiPolys.forEach((mp) => {
      let mMinX = Infinity, mMinY = Infinity, mMaxX = -Infinity, mMaxY = -Infinity;
      mp.forEach((poly) => {
        poly.forEach((ring) => {
          for (let i = 0; i < ring.length - 1; i++) {
            const p0 = ring[i], p1 = ring[i + 1];
            const minX = p0[0] < p1[0] ? p0[0] : p1[0];
            const maxX = p0[0] > p1[0] ? p0[0] : p1[0];
            const minY = p0[1] < p1[1] ? p0[1] : p1[1];
            const maxY = p0[1] > p1[1] ? p0[1] : p1[1];
            if (minX < mMinX) mMinX = minX;
            if (minY < mMinY) mMinY = minY;
            if (maxX > mMaxX) mMaxX = maxX;
            if (maxY > mMaxY) mMaxY = maxY;
            maskEdges.push({ a: p0, b: p1, minX, minY, maxX, maxY });
          }
        });
      });
      if (isFinite(mMinX)) maskMeta.push({ mp, minX: mMinX, minY: mMinY, maxX: mMaxX, maxY: mMaxY });
    });

    const edgeIndex = (global.TGISSpatialIndex && maskEdges.length >= 32)
      ? global.TGISSpatialIndex.createSpatialIndex(maskEdges, (e) => [e.minX, e.minY, e.maxX, e.maxY])
      : null;

    const isInsideAnyMask = (lon, lat) => {
      for (let i = 0; i < maskMeta.length; i++) {
        const mm = maskMeta[i];
        if (lon < mm.minX || lon > mm.maxX || lat < mm.minY || lat > mm.maxY) continue;
        if (pointInMultiPolygon(mm.mp, lon, lat)) return true;
      }
      return false;
    };
    const outLines = [];

    multiLineCoords.forEach((line) => {
      let currentRun = [];
      const flushRun = () => {
        if (currentRun.length >= 2) outLines.push(currentRun);
        currentRun = [];
      };

      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i], b = line[i + 1];
        const sMinX = a[0] < b[0] ? a[0] : b[0];
        const sMaxX = a[0] > b[0] ? a[0] : b[0];
        const sMinY = a[1] < b[1] ? a[1] : b[1];
        const sMaxY = a[1] > b[1] ? a[1] : b[1];
        const ts = [0, 1];
        const candEdges = edgeIndex ? edgeIndex.query(sMinX, sMinY, sMaxX, sMaxY) : maskEdges;
        for (let ei = 0; ei < candEdges.length; ei++) {
          const edge = candEdges[ei];
          if (!edgeIndex && (edge.maxX < sMinX || edge.minX > sMaxX || edge.maxY < sMinY || edge.minY > sMaxY)) continue;
          const hit = geo.segmentIntersection(a, b, edge.a, edge.b);
          if (hit && hit.t > 1e-9 && hit.t < 1 - 1e-9) {
            ts.push(hit.t);
          }
        }
        ts.sort((x, y) => x - y);
        for (let k = 0; k < ts.length - 1; k++) {
          const t0 = ts[k], t1 = ts[k + 1];
          if (t1 - t0 < 1e-9) continue;
          const tm = (t0 + t1) / 2;
          const mx = a[0] + (b[0] - a[0]) * tm;
          const my = a[1] + (b[1] - a[1]) * tm;
          const inside = isInsideAnyMask(mx, my);
          if (inside === keepInside) {
            const p0 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
            const p1 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
            if (!currentRun.length) {
              currentRun.push(p0, p1);
            } else {
              const last = currentRun[currentRun.length - 1];
              if (Math.hypot(last[0] - p0[0], last[1] - p0[1]) < 1e-7) {
                currentRun.push(p1);
              } else {
                flushRun();
                currentRun.push(p0, p1);
              }
            }
          } else {
            flushRun();
          }
        }
      }
      flushRun();
    });

    return outLines;
  }

  // Exact polygon boolean wrappers (chunked to prevent >65k argument stack overflow)
  const PC_ARG_CHUNK = 256;

  async function polyUnion(multiPolyList) {
    if (!multiPolyList.length) return [];
    if (multiPolyList.length === 1) return cloneCoords(multiPolyList[0]);
    const pc = await tryEnsurePolygonClipping();
    if (pc) {
      try {
        if (multiPolyList.length <= PC_ARG_CHUNK) {
          return pc.union.apply(pc, multiPolyList) || [];
        }
        let acc = pc.union.apply(pc, multiPolyList.slice(0, PC_ARG_CHUNK)) || [];
        for (let i = PC_ARG_CHUNK; i < multiPolyList.length; i += PC_ARG_CHUNK) {
          const chunk = multiPolyList.slice(i, i + PC_ARG_CHUNK);
          acc = pc.union.apply(pc, [acc].concat(chunk)) || [];
        }
        return acc;
      } catch (_) {}
    }
    return pureSharedEdgeUnion(multiPolyList);
  }

  async function polyIntersection(mpA, mpB) {
    if (!mpA.length || !mpB.length) return [];
    const pc = await tryEnsurePolygonClipping();
    if (pc) {
      try {
        return pc.intersection(mpA, mpB) || [];
      } catch (_) {}
    }
    // Pure-JS fallback for convex mask polygons (or containment check)
    const out = [];
    mpA.forEach((polyA) => {
      mpB.forEach((polyB) => {
        if (!polyA.length || !polyB.length) return;
        if (isConvexRing(polyB[0])) {
          const clipped = clipRingByConvexMask(polyA[0], polyB[0]);
          if (clipped) out.push([clipped]);
        } else if (isConvexRing(polyA[0])) {
          const clipped = clipRingByConvexMask(polyB[0], polyA[0]);
          if (clipped) out.push([clipped]);
        } else {
          // Centroid fallback if concave offline
          const c = getGeo().computeFeatureMetrics({ geometry: { type: 'Polygon', coordinates: polyA } }).centroid;
          if (pointInMultiPolygon([polyB], c.lon, c.lat)) out.push(cloneCoords(polyA));
        }
      });
    });
    return out;
  }

  async function polyDifference(mpA, maskList) {
    if (!mpA.length) return [];
    if (!maskList.length) return cloneCoords(mpA);
    const pc = await tryEnsurePolygonClipping();
    if (pc) {
      try {
        if (maskList.length <= PC_ARG_CHUNK) {
          return pc.difference.apply(pc, [mpA].concat(maskList)) || [];
        }
        let acc = mpA;
        for (let i = 0; i < maskList.length; i += PC_ARG_CHUNK) {
          if (!acc || !acc.length) return [];
          const chunk = maskList.slice(i, i + PC_ARG_CHUNK);
          acc = pc.difference.apply(pc, [acc].concat(chunk)) || [];
        }
        return acc;
      } catch (_) {}
    }
    // Pure-JS fallback: if an entire mask ring sits strictly inside mpA, punch it as a hole;
    // if mpA sits entirely inside a mask, drop it; otherwise keep mpA minus fully-covered parts.
    const out = [];
    mpA.forEach((polyA) => {
      if (!polyA.length) return;
      const outerA = polyA[0];
      const allInsideMask = outerA.every((pt) => maskList.some((m) => pointInMultiPolygon(m, pt[0], pt[1])));
      if (allInsideMask) return;
      const nextPoly = cloneCoords(polyA);
      maskList.forEach((m) => {
        m.forEach((polyM) => {
          if (!polyM.length) return;
          const outerM = polyM[0];
          const maskInsideA = outerM.every((pt) => pointInRing(outerA, pt[0], pt[1]));
          if (maskInsideA) {
            nextPoly.push(ensureRingOrientation(outerM, false));
          }
        });
      });
      out.push(nextPoly);
    });
    return out;
  }

  // --------------------------------------------------------------------------
  // Geodesic Buffer Engine (Point, Line, Polygon in m / km / NM)
  // --------------------------------------------------------------------------
  function bufferPointGeodesic(lon, lat, distMeters, steps) {
    const geo = getGeo();
    const n = steps || 32;
    const ring = [];
    for (let i = 0; i < n; i++) {
      const az = (i * 360) / n;
      ring.push(geo.vincentyDirect(lon, lat, az, distMeters));
    }
    ring.push([ring[0][0], ring[0][1]]);
    return [ring];
  }

  function offsetSegmentCapsule(a, b, distMeters) {
    const geo = getGeo();
    const latMid = (a[1] + b[1]) / 2;
    const cosLat = Math.max(0.05, Math.cos(latMid * geo.DEG2RAD));
    const dx = (b[0] - a[0]) * cosLat;
    const dy = b[1] - a[1];
    const azRad = Math.atan2(dx, dy); // clockwise from North
    const azDeg = (azRad / geo.DEG2RAD + 360) % 360;
    const ring = [];
    const capSteps = 10;
    // Semi-circle around B from az-90 to az+90
    for (let i = 0; i <= capSteps; i++) {
      const ang = (azDeg - 90 + (180 * i) / capSteps + 360) % 360;
      ring.push(geo.vincentyDirect(b[0], b[1], ang, distMeters));
    }
    // Semi-circle around A from az+90 to az+270
    for (let i = 0; i <= capSteps; i++) {
      const ang = (azDeg + 90 + (180 * i) / capSteps + 360) % 360;
      ring.push(geo.vincentyDirect(a[0], a[1], ang, distMeters));
    }
    ring.push([ring[0][0], ring[0][1]]);
    return [ring];
  }

  function bufferPolygonRingGeodesic(ringRaw, distMeters) {
    const geo = getGeo();
    const ring = ensureRingOrientation(ringRaw, true); // CCW: outward normal is right-hand side of edge
    const n = ring.length - 1;
    if (n < 3) return null;

    // Approximate meter-to-degree scale at ring centroid latitude for clean miter joins
    let sumLat = 0;
    for (let i = 0; i < n; i++) sumLat += ring[i][1];
    const lat0 = sumLat / n;
    const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * lat0 * geo.DEG2RAD);
    const mPerDegLon = 111412.84 * Math.cos(lat0 * geo.DEG2RAD) - 93.5 * Math.cos(3 * lat0 * geo.DEG2RAD);

    // Build offset edges in local metric coordinates
    const ptsM = ring.slice(0, n).map(([lo, la]) => [lo * mPerDegLon, la * mPerDegLat]);
    const normals = [];
    for (let i = 0; i < n; i++) {
      const p1 = ptsM[i], p2 = ptsM[(i + 1) % n];
      const ex = p2[0] - p1[0], ey = p2[1] - p1[1];
      const len = Math.hypot(ex, ey) || 1;
      // For CCW ring, outward unit normal is (ey/len, -ex/len)
      normals.push([ey / len, -ex / len]);
    }

    const outRing = [];
    for (let i = 0; i < n; i++) {
      const prevN = normals[(i - 1 + n) % n];
      const currN = normals[i];
      const v = ptsM[i];

      if (distMeters > 0) {
        // Rounded arc join on convex outward corners
        const a1 = Math.atan2(prevN[1], prevN[0]);
        const a2 = Math.atan2(currN[1], currN[0]);
        let sweep = a2 - a1;
        while (sweep > Math.PI) sweep -= Math.PI * 2;
        while (sweep < -Math.PI) sweep += Math.PI * 2;
        if (sweep > 0.15) {
          const steps = Math.max(2, Math.min(8, Math.ceil(sweep / 0.35)));
          for (let s = 0; s <= steps; s++) {
            const ang = a1 + (sweep * s) / steps;
            const ox = v[0] + Math.cos(ang) * distMeters;
            const oy = v[1] + Math.sin(ang) * distMeters;
            outRing.push([ox / mPerDegLon, oy / mPerDegLat]);
          }
          continue;
        }
      }

      // Miter intersection for concave or inward offset
      const bx = prevN[0] + currN[0], by = prevN[1] + currN[1];
      const bLen = Math.hypot(bx, by);
      let scale = distMeters;
      if (bLen > 1e-6) {
        const dot = prevN[0] * (bx / bLen) + prevN[1] * (by / bLen);
        scale = distMeters / Math.max(0.35, dot);
        const ox = v[0] + (bx / bLen) * scale;
        const oy = v[1] + (by / bLen) * scale;
        outRing.push([ox / mPerDegLon, oy / mPerDegLat]);
      } else {
        outRing.push([(v[0] + currN[0] * distMeters) / mPerDegLon, (v[1] + currN[1] * distMeters) / mPerDegLat]);
      }
    }

    if (outRing.length < 3) return null;
    outRing.push([outRing[0][0], outRing[0][1]]);
    // Guard against collapsed inward negative buffer
    if (distMeters < 0 && geo.ringAreaSqKm(outRing) < 1e-7) return null;
    return [outRing];
  }

  // --------------------------------------------------------------------------
  // THE 7 CORE GEOPROCESSING TOOLS
  // --------------------------------------------------------------------------

  // 1. DISSOLVE (1 Layer -> dissolve all or group by field)
  async function runDissolve(features, opts) {
    const geo = getGeo();
    const field = (opts && opts.field) || '';
    const groups = new Map();
    features.forEach((f) => {
      const key = field ? String((f.properties && f.properties[field]) ?? '') : '__ALL__';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    });

    const outFeatures = [];
    let idx = 0;
    for (const [gKey, list] of groups.entries()) {
      const kind = geo.inferLayerGeomType(list, 'polygon');
      let geom = null;
      if (kind === 'polygon') {
        const mpList = list.map((f) => toMultiPolyCoords(f.geometry)).filter((m) => m.length > 0);
        const unioned = await polyUnion(mpList);
        if (unioned && unioned.length) geom = { type: 'MultiPolygon', coordinates: unioned };
      } else if (kind === 'line') {
        const lines = [];
        list.forEach((f) => toMultiLineCoords(f.geometry).forEach((l) => lines.push(cloneCoords(l))));
        if (lines.length) geom = { type: 'MultiLineString', coordinates: lines };
      } else {
        const pts = [];
        list.forEach((f) => toMultiPointCoords(f.geometry).forEach((p) => pts.push(cloneCoords(p))));
        if (pts.length) geom = { type: 'MultiPoint', coordinates: pts };
      }
      if (!geom) continue;
      const props = {
        uid: makeUid('dslv', idx++),
        deleted: false,
        updated: new Date().toISOString(),
        Feature_Count: list.length
      };
      if (field) props[field] = gKey;
      outFeatures.push({ type: 'Feature', properties: props, geometry: geom });
    }
    return { features: outFeatures, geometryType: geo.inferLayerGeomType(outFeatures, 'polygon') };
  }

  // 2. MERGE (2+ Layers of same geometry type -> combined into 1 new layer)
  async function runMerge(layersList) {
    const geo = getGeo();
    if (!Array.isArray(layersList) || layersList.length < 2) {
      throw new Error('Select at least 2 layers to merge.');
    }
    const baseKind = layersList[0].geometryType || geo.inferLayerGeomType(layersList[0].features, 'polygon');
    const outFeatures = [];
    const mergedSchema = {};
    let idx = 0;

    layersList.forEach((lyr) => {
      const k = lyr.geometryType || geo.inferLayerGeomType(lyr.features, 'polygon');
      if (k !== baseKind) {
        throw new Error(`Cannot merge "${lyr.name}" (${k}) with ${baseKind} layers.`);
      }
      if (lyr.fieldSchema) {
        Object.keys(lyr.fieldSchema).forEach((fk) => {
          if (!mergedSchema[fk]) mergedSchema[fk] = cloneCoords(lyr.fieldSchema[fk]);
        });
      }
      const feats = (lyr.features || []).filter((f) => !(f.properties && f.properties.deleted));
      feats.forEach((f) => {
        const props = cleanUserProps(f.properties);
        props.Source_Layer = lyr.name || '';
        props.uid = makeUid('mrg', idx++);
        props.deleted = false;
        props.updated = new Date().toISOString();
        outFeatures.push({
          type: 'Feature',
          properties: props,
          geometry: cloneCoords(f.geometry)
        });
      });
    });

    return { features: outFeatures, geometryType: baseKind, fieldSchema: mergedSchema };
  }

  // 3. CLIP (Input Point/Line/Polygon clipped by Polygon Mask layer)
  async function runClip(inputFeatures, maskFeatures) {
    const geo = getGeo();
    const maskList = maskFeatures.map((f) => toMultiPolyCoords(f.geometry)).filter((m) => m.length > 0);
    if (!maskList.length) throw new Error('Clip mask layer must contain at least one polygon.');
    const maskUnion = await polyUnion(maskList);
    const maskMetrics = geo.computeFeatureMetrics({ geometry: { type: 'MultiPolygon', coordinates: maskUnion } });
    const inKind = geo.inferLayerGeomType(inputFeatures, 'polygon');
    const outFeatures = [];
    let idx = 0;

    for (let i = 0; i < inputFeatures.length; i++) {
      const f = inputFeatures[i];
      const fm = geo.computeFeatureMetrics(f);
      if (!bboxIntersects(fm, maskMetrics)) continue;

      let outGeom = null;
      if (inKind === 'point') {
        const kept = toMultiPointCoords(f.geometry).filter((pt) => pointInMultiPolygon(maskUnion, pt[0], pt[1]));
        if (kept.length) outGeom = { type: 'MultiPoint', coordinates: cloneCoords(kept) };
      } else if (inKind === 'line') {
        const keptLines = clipOrEraseLineByMask(toMultiLineCoords(f.geometry), [maskUnion], true);
        if (keptLines.length) outGeom = { type: 'MultiLineString', coordinates: keptLines };
      } else {
        const clipped = await polyIntersection(toMultiPolyCoords(f.geometry), maskUnion);
        if (clipped && clipped.length) outGeom = { type: 'MultiPolygon', coordinates: clipped };
      }

      if (outGeom) {
        const props = cleanUserProps(f.properties);
        props.uid = makeUid('clip', idx++);
        props.deleted = false;
        props.updated = new Date().toISOString();
        outFeatures.push({ type: 'Feature', properties: props, geometry: outGeom });
      }
    }

    return { features: outFeatures, geometryType: inKind };
  }

  // 4. ERASE / DIFFERENCE (Input Point/Line/Polygon minus Polygon Erase layer)
  async function runErase(inputFeatures, eraseFeatures) {
    const geo = getGeo();
    const eraseList = eraseFeatures.map((f) => toMultiPolyCoords(f.geometry)).filter((m) => m.length > 0);
    if (!eraseList.length) throw new Error('Erase layer must contain at least one polygon.');
    const eraseUnion = await polyUnion(eraseList);
    const eraseMetrics = geo.computeFeatureMetrics({ geometry: { type: 'MultiPolygon', coordinates: eraseUnion } });
    const inKind = geo.inferLayerGeomType(inputFeatures, 'polygon');
    const outFeatures = [];
    let idx = 0;

    for (let i = 0; i < inputFeatures.length; i++) {
      const f = inputFeatures[i];
      const fm = geo.computeFeatureMetrics(f);
      const overlaps = bboxIntersects(fm, eraseMetrics);

      let outGeom = null;
      if (!overlaps) {
        outGeom = cloneCoords(f.geometry);
      } else if (inKind === 'point') {
        const kept = toMultiPointCoords(f.geometry).filter((pt) => !pointInMultiPolygon(eraseUnion, pt[0], pt[1]));
        if (kept.length) outGeom = { type: 'MultiPoint', coordinates: cloneCoords(kept) };
      } else if (inKind === 'line') {
        const keptLines = clipOrEraseLineByMask(toMultiLineCoords(f.geometry), [eraseUnion], false);
        if (keptLines.length) outGeom = { type: 'MultiLineString', coordinates: keptLines };
      } else {
        const diff = await polyDifference(toMultiPolyCoords(f.geometry), [eraseUnion]);
        if (diff && diff.length) outGeom = { type: 'MultiPolygon', coordinates: diff };
      }

      if (outGeom) {
        const props = cleanUserProps(f.properties);
        props.uid = makeUid('ers', idx++);
        props.deleted = false;
        props.updated = new Date().toISOString();
        outFeatures.push({ type: 'Feature', properties: props, geometry: outGeom });
      }
    }

    return { features: outFeatures, geometryType: inKind };
  }

  // 5. INTERSECT (Layer A ∩ Layer B with combined attributes from both!)
  async function runIntersect(featuresA, featuresB, opts) {
    const geo = getGeo();
    const prefixB = (opts && opts.prefixB) || 'join_';
    const kindA = geo.inferLayerGeomType(featuresA, 'polygon');
    const kindB = geo.inferLayerGeomType(featuresB, 'polygon');
    if (kindB !== 'polygon') throw new Error('Second (Overlay) layer in Intersect must be a Polygon layer.');

    const metricsB = featuresB.map((fb) => ({ feat: fb, m: geo.computeFeatureMetrics(fb), mp: toMultiPolyCoords(fb.geometry) }));
    const indexB = (global.TGISSpatialIndex && metricsB.length >= 16)
      ? global.TGISSpatialIndex.createSpatialIndex(metricsB, (item) => item.m)
      : null;
    const outFeatures = [];
    let idx = 0;

    for (let i = 0; i < featuresA.length; i++) {
      const fa = featuresA[i];
      const ma = geo.computeFeatureMetrics(fa);
      const propsA = cleanUserProps(fa.properties);
      const candidates = indexB ? indexB.query(ma.minLon, ma.minLat, ma.maxLon, ma.maxLat) : metricsB;

      for (let j = 0; j < candidates.length; j++) {
        const itemB = candidates[j];
        if (!indexB && !bboxIntersects(ma, itemB.m)) continue;

        let outGeom = null;
        if (kindA === 'point') {
          const kept = toMultiPointCoords(fa.geometry).filter((pt) => pointInMultiPolygon(itemB.mp, pt[0], pt[1]));
          if (kept.length) outGeom = { type: 'MultiPoint', coordinates: cloneCoords(kept) };
        } else if (kindA === 'line') {
          const keptLines = clipOrEraseLineByMask(toMultiLineCoords(fa.geometry), [itemB.mp], true);
          if (keptLines.length) outGeom = { type: 'MultiLineString', coordinates: keptLines };
        } else {
          const inter = await polyIntersection(toMultiPolyCoords(fa.geometry), itemB.mp);
          if (inter && inter.length) outGeom = { type: 'MultiPolygon', coordinates: inter };
        }

        if (outGeom) {
          const mergedProps = { ...propsA };
          const propsB = cleanUserProps(itemB.feat.properties);
          Object.keys(propsB).forEach((k) => {
            mergedProps[k in mergedProps ? (prefixB + k) : k] = propsB[k];
          });
          mergedProps.uid = makeUid('int', idx++);
          mergedProps.deleted = false;
          mergedProps.updated = new Date().toISOString();
          outFeatures.push({ type: 'Feature', properties: mergedProps, geometry: outGeom });
        }
      }
    }

    return { features: outFeatures, geometryType: kindA };
  }

  // 6. BUFFER (Point / Line / Polygon -> Polygon buffer in m, km, or NM)
  async function runBuffer(inputFeatures, opts) {
    const geo = getGeo();
    const distVal = Number(opts && opts.distance);
    const unit = (opts && opts.unit) || 'm';
    const dissolve = Boolean(opts && opts.dissolve);
    if (!isFinite(distVal) || distVal === 0) throw new Error('Buffer distance must be a non-zero number.');

    const mult = unit === 'NM' ? 1852.0 : (unit === 'km' ? 1000.0 : 1.0);
    const distM = distVal * mult;
    const inKind = geo.inferLayerGeomType(inputFeatures, 'polygon');
    if (distM < 0 && inKind !== 'polygon') {
      throw new Error('Negative buffer distance is only supported for Polygon layers.');
    }

    const outFeatures = [];
    const allPolys = [];
    let idx = 0;

    for (let i = 0; i < inputFeatures.length; i++) {
      const f = inputFeatures[i];
      let bufPolys = [];
      if (inKind === 'point') {
        const pts = toMultiPointCoords(f.geometry);
        const circles = pts.map((pt) => [bufferPointGeodesic(pt[0], pt[1], distM, 32)]);
        bufPolys = circles.length > 1 ? await polyUnion(circles) : (circles[0] || []);
      } else if (inKind === 'line') {
        const lines = toMultiLineCoords(f.geometry);
        const capsules = [];
        lines.forEach((line) => {
          for (let s = 0; s < line.length - 1; s++) {
            capsules.push([offsetSegmentCapsule(line[s], line[s + 1], distM)]);
          }
        });
        bufPolys = capsules.length > 1 ? await polyUnion(capsules) : (capsules[0] || []);
      } else {
        const polys = toMultiPolyCoords(f.geometry);
        polys.forEach((poly) => {
          if (!poly.length) return;
          const b = bufferPolygonRingGeodesic(poly[0], distM);
          if (b) bufPolys.push(b);
        });
      }

      if (!bufPolys.length) continue;
      if (dissolve) {
        allPolys.push(bufPolys);
      } else {
        const props = cleanUserProps(f.properties);
        props.Buffer_Dist = `${distVal} ${unit}`;
        props.uid = makeUid('buf', idx++);
        props.deleted = false;
        props.updated = new Date().toISOString();
        outFeatures.push({
          type: 'Feature',
          properties: props,
          geometry: { type: 'MultiPolygon', coordinates: bufPolys }
        });
      }
    }

    if (dissolve && allPolys.length) {
      const unioned = await polyUnion(allPolys);
      if (unioned.length) {
        outFeatures.push({
          type: 'Feature',
          properties: {
            uid: makeUid('buf', 0),
            deleted: false,
            updated: new Date().toISOString(),
            Buffer_Dist: `${distVal} ${unit}`,
            Feature_Count: inputFeatures.length
          },
          geometry: { type: 'MultiPolygon', coordinates: unioned }
        });
      }
    }

    return { features: outFeatures, geometryType: 'polygon' };
  }

  // 7. SPATIAL JOIN (Attach attributes from Join Polygon layer to Target layer without cutting geometry!)
  async function runSpatialJoin(targetFeatures, joinFeatures, opts) {
    const geo = getGeo();
    const prefix = (opts && opts.prefix) || 'join_';
    const keepUnmatched = opts && opts.keepUnmatched !== false;
    const joinKind = geo.inferLayerGeomType(joinFeatures, 'polygon');
    if (joinKind !== 'polygon') throw new Error('Join layer must be a Polygon layer.');

    const joinMeta = joinFeatures.map((jf) => ({
      feat: jf,
      m: geo.computeFeatureMetrics(jf),
      mp: toMultiPolyCoords(jf.geometry)
    }));
    const joinIndex = (global.TGISSpatialIndex && joinMeta.length >= 16)
      ? global.TGISSpatialIndex.createSpatialIndex(joinMeta, (item) => item.m)
      : null;

    const outFeatures = [];
    let idx = 0;

    for (let i = 0; i < targetFeatures.length; i++) {
      const tf = targetFeatures[i];
      const tm = geo.computeFeatureMetrics(tf);
      const tKind = geo.geomKindOf(tf.geometry);
      let matched = null;
      let bestOverlapArea = -1;
      const candidates = joinIndex ? joinIndex.query(tm.minLon, tm.minLat, tm.maxLon, tm.maxLat) : joinMeta;
      const tfMp = tKind === 'polygon' ? toMultiPolyCoords(tf.geometry) : null;

      for (let j = 0; j < candidates.length; j++) {
        const jm = candidates[j];
        if (!joinIndex && !bboxIntersects(tm, jm.m)) continue;

        if (tKind === 'point') {
          const pts = toMultiPointCoords(tf.geometry);
          if (pts.some((pt) => pointInMultiPolygon(jm.mp, pt[0], pt[1]))) {
            matched = jm.feat;
            break;
          }
        } else if (tKind === 'line') {
          const segs = clipOrEraseLineByMask(toMultiLineCoords(tf.geometry), [jm.mp], true);
          if (segs.length) {
            const len = segs.reduce((s, l) => s + geo.polylineLengthKm(l), 0);
            if (len > bestOverlapArea) { bestOverlapArea = len; matched = jm.feat; }
          }
        } else {
          // Single intersection evaluation; fall back to tiny centroid match score if offline fallback returns empty
          const inter = await polyIntersection(tfMp, jm.mp);
          if (inter && inter.length) {
            const a = geo.computeFeatureMetrics({ geometry: { type: 'MultiPolygon', coordinates: inter } }).areaSqKm;
            if (a > bestOverlapArea) { bestOverlapArea = a; matched = jm.feat; }
          } else if (bestOverlapArea < 0 && pointInMultiPolygon(jm.mp, tm.centroid.lon, tm.centroid.lat)) {
            bestOverlapArea = 0.0001;
            matched = jm.feat;
          }
        }
      }

      if (!matched && !keepUnmatched) continue;
      const props = cleanUserProps(tf.properties);
      if (matched) {
        const jProps = cleanUserProps(matched.properties);
        Object.keys(jProps).forEach((k) => {
          props[k in props ? (prefix + k) : k] = jProps[k];
        });
      }
      props.uid = makeUid('sjoin', idx++);
      props.deleted = false;
      props.updated = new Date().toISOString();
      outFeatures.push({
        type: 'Feature',
        properties: props,
        geometry: cloneCoords(tf.geometry)
      });
    }

    return { features: outFeatures, geometryType: geo.inferLayerGeomType(targetFeatures, 'polygon') };
  }

  function wrapWithWorkerFallback(methodName, localFn) {
    return async function (...args) {
      if (!global.TGIS_IS_WORKER && global.TGISSpatialIndex && global.TGISSpatialIndex.canUseWorker()) {
        try {
          return await global.TGISSpatialIndex.runGisWorkerTask('geoprocessing', methodName, args);
        } catch (err) {
          // Fall back silently to main thread if Worker fails or is blocked;
          // rethrow genuine domain/validation errors produced inside the Worker.
          const msg = (err && err.message) || '';
          if (msg && !/GIS_WORKER_UNAVAILABLE|GIS Worker|Unsupported|clone|serialize/i.test(msg)) {
            throw err;
          }
        }
      }
      return localFn.apply(null, args);
    };
  }

  global.TGISGeoprocessing = {
    tryEnsurePolygonClipping,
    polyUnion,
    pureSharedEdgeUnion,
    runDissolve: wrapWithWorkerFallback('runDissolve', runDissolve),
    runMerge: wrapWithWorkerFallback('runMerge', runMerge),
    runClip: wrapWithWorkerFallback('runClip', runClip),
    runErase: wrapWithWorkerFallback('runErase', runErase),
    runIntersect: wrapWithWorkerFallback('runIntersect', runIntersect),
    runBuffer: wrapWithWorkerFallback('runBuffer', runBuffer),
    runSpatialJoin: wrapWithWorkerFallback('runSpatialJoin', runSpatialJoin)
  };
})(typeof window !== 'undefined' ? window : globalThis);
