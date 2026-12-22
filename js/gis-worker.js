/* ============================================================================
 * TGIS Background GIS Web Worker (js/gis-worker.js)
 * Offloads CPU-heavy Geoprocessing (Dissolve, Merge, Clip, Erase, Intersect,
 * Buffer, Spatial Join) and GIS I/O (Shapefile ZIP/SHP, CSV, KMZ unzip,
 * SHP/KML/KMZ/GeoJSON/GPX export) off the main UI thread.
 * Main thread falls back gracefully if Workers are unavailable (e.g. file://).
 * ============================================================================ */
self.TGIS_IS_WORKER = true;

importScripts('./spatial-index.js', './zip-utils.js', './geometry-core.js');
try {
  importScripts('../vendor/polygon-clipping/polygon-clipping.umd.min.js');
} catch (_) {
  // Pure-JS fallback inside geoprocessing.js handles offline / missing vendor cleanly
}
importScripts('./geoprocessing.js', './io-formats.js');

const GEOPROCESSING_ALLOWLIST = new Set([
  'runDissolve',
  'runMerge',
  'runClip',
  'runErase',
  'runIntersect',
  'runBuffer',
  'runSpatialJoin'
]);

const IO_ALLOWLIST = new Set([
  'parseShapefileZip',
  'parseSingleShapefile',
  'parseCsvText',
  'unzipKmzToKmlText',
  'exportLayersToShapefileZip',
  'exportLayersToKml',
  'exportLayersToKmz',
  'exportLayersToGeoJsonPackage',
  'exportLayersToGpx'
]);

self.onmessage = async (ev) => {
  const msg = ev && ev.data;
  if (!msg || !msg.id) return;
  const { id, namespace, method, args } = msg;
  try {
    let result;
    if (namespace === 'geoprocessing') {
      if (!GEOPROCESSING_ALLOWLIST.has(method) || !self.TGISGeoprocessing || typeof self.TGISGeoprocessing[method] !== 'function') {
        throw new Error(`Unsupported geoprocessing worker method: ${method}`);
      }
      result = await self.TGISGeoprocessing[method](...(Array.isArray(args) ? args : []));
    } else if (namespace === 'io') {
      if (!IO_ALLOWLIST.has(method) || !self.TGISIO || typeof self.TGISIO[method] !== 'function') {
        throw new Error(`Unsupported IO worker method: ${method}`);
      }
      result = await self.TGISIO[method](...(Array.isArray(args) ? args : []));
    } else if (namespace === 'preset' && method === 'fetchAndNormalizeGeoJson') {
      const [absUrl, utmZone] = Array.isArray(args) ? args : [];
      if (!absUrl || typeof absUrl !== 'string') {
        throw new Error('Invalid preset GeoJSON URL');
      }
      const resp = await fetch(absUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const rawFeats = Array.isArray(json && json.features) ? json.features : [];
      const normFeats = [];
      const zone = Number(utmZone) === 48 ? 48 : 47;
      for (let i = 0; i < rawFeats.length; i++) {
        const rf = rawFeats[i];
        if (!rf || !rf.geometry) continue;
        const mp = self.TGISGeo.normalizeGeometry(rf.geometry, zone);
        if (!mp) continue;
        const props = { ...(rf.properties || {}) };
        if (!props.uid) props.uid = 'ref_' + i;
        props.deleted = false;
        normFeats.push({ type: 'Feature', properties: props, geometry: mp });
      }
      result = normFeats;
    } else {
      throw new Error(`Unknown GIS worker namespace: ${namespace}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err && err.message) ? err.message : String(err) });
  }
};
