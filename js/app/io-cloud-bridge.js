/* ============================================================================
 * TGIS App Module 5/6 — Multi-Format Import/Export, GeoPackage, Cloud Hub & Repo Presets (js/app/io-cloud-bridge.js)
 * ============================================================================ */
'use strict';

// =====================================================================
// IMPORT / EXPORT HANDLERS
// =====================================================================
async function triggerFileDownload(filename, blob, options) {
  try {
    if (window.TGISPlatform && typeof window.TGISPlatform.saveFile === 'function') {
      const res = await window.TGISPlatform.saveFile(filename, blob, blob && blob.type, options);
      if (res && res.cancelled) return { ok: false, cancelled: true };
      if (res && res.path && typeof window.__tgisCatalogNotifySavedFile === 'function') {
        try { window.__tgisCatalogNotifySavedFile(res.path); } catch (_) {}
      }
      showStatus(res && res.path ? `Saved ${filename} (${res.path})` : `Downloaded ${filename}`, false);
      return res || { ok: true };
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showStatus(`Downloaded ${filename}`, false);
    return { ok: true };
  } catch (err) {
    showStatus('Download failed: ' + err.message, true);
    return { ok: false, error: err.message };
  }
}


function exportFullProjectJson() {
  const projData = currentProject();
  const payload = {
    type: 'GISReportStudioProject',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: projData
  };
  const safeName = (projData.name || 'project').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_');
  triggerFileDownload(`${safeName}.json`, new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
}

// =====================================================================
// OGC GEOPACKAGE (.GPKG) EXPORT & IMPORT ENGINE (DELEGATED TO TGISIO / TGISGeo)
// =====================================================================
const GPKG_WGS84_WKT = (window.TGISIO && window.TGISIO.GPKG_WGS84_WKT)
  || 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';

async function ensureSqlJs() {
  if (window.__TGIS_SQL_FACTORY) return window.__TGIS_SQL_FACTORY();
  return window.TGISIO.ensureSqlJs();
}

function sanitizeGpkgIdent(raw, usedSet, prefix) {
  return window.TGISIO.sanitizeGpkgIdent(raw, usedSet, prefix);
}

function quoteSqlIdent(ident) {
  return window.TGISIO.quoteSqlIdent(ident);
}

function encodeGeoPackageGeometry(geom) {
  return window.TGISGeo.encodeGeoPackageGeometry(geom);
}

function decodeGeoPackageGeometry(rawBlob) {
  return window.TGISGeo.decodeGeoPackageGeometry(rawBlob);
}

function buildGpkgDatabaseBytes(SQL, projData, selectedLayers, includeMeta) {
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

    const usedTables = new Set(['gpkg_spatial_ref_sys', 'gpkg_contents', 'gpkg_geometry_columns', 'tgis_project_meta']);
    const layerMetaMap = {};
    const nowIso = new Date().toISOString();

    db.run('BEGIN TRANSACTION;');

    for (let li = 0; li < selectedLayers.length; li++) {
      const lyr = selectedLayers[li];
      const feats = liveFeatures(lyr);
      const tableName = sanitizeGpkgIdent(lyr.name, usedTables, 'layer');

      // Collect clean user attribute keys (exclude internal TGIS keys)
      const rawKeys = getLayerPropertyKeys(lyr).filter((k) => k !== '_lbl_lon' && k !== '_lbl_lat' && k !== '_lbl_dx' && k !== '_lbl_dy');
      const usedCols = new Set(['fid', 'geom']);
      const colDefs = rawKeys.map((k) => {
        const sqlCol = sanitizeGpkgIdent(k, usedCols, 'col');
        const hasExplicit = !!(lyr.fieldSchema && lyr.fieldSchema[k]);
        const fieldType = hasExplicit
          ? getFieldSchema(lyr, k).type
          : inferFieldTypeFromFeatures(feats, k);
        const sqlType = (FIELD_TYPE_META[fieldType] && FIELD_TYPE_META[fieldType].gpkg) || 'TEXT';
        return { rawKey: k, sqlCol, sqlType };
      });

      const gType = layerGeomType(lyr);
      const gpkgGeomName = gType === 'point' ? 'MULTIPOINT' : (gType === 'line' ? 'MULTILINESTRING' : 'MULTIPOLYGON');
      const colsSql = colDefs.map((c) => `, ${quoteSqlIdent(c.sqlCol)} ${c.sqlType}`).join('');
      db.run(`CREATE TABLE ${quoteSqlIdent(tableName)} ("fid" INTEGER PRIMARY KEY AUTOINCREMENT, "geom" ${gpkgGeomName}${colsSql});`);

      const placeholders = ['?'].concat(colDefs.map(() => '?')).join(', ');
      const insertColsSql = ['"geom"'].concat(colDefs.map((c) => quoteSqlIdent(c.sqlCol))).join(', ');
      const insStmt = db.prepare(`INSERT INTO ${quoteSqlIdent(tableName)} (${insertColsSql}) VALUES (${placeholders});`);

      let lyrMinX = Infinity, lyrMinY = Infinity, lyrMaxX = -Infinity, lyrMaxY = -Infinity;
      const labelPositions = {};

      for (let fi = 0; fi < feats.length; fi++) {
        const f = feats[fi];
        const enc = encodeGeoPackageGeometry(f.geometry);
        if (!enc) continue;
        if (enc.minX < lyrMinX) lyrMinX = enc.minX;
        if (enc.minY < lyrMinY) lyrMinY = enc.minY;
        if (enc.maxX > lyrMaxX) lyrMaxX = enc.maxX;
        if (enc.maxY > lyrMaxY) lyrMaxY = enc.maxY;

        const vals = [enc.bytes];
        const props = f.properties || {};
        for (let ci = 0; ci < colDefs.length; ci++) {
          const cd = colDefs[ci];
          const rawV = props[cd.rawKey];
          if (rawV === undefined || rawV === null) {
            vals.push(null);
          } else if (cd.sqlType === 'INTEGER') {
            const trimmed = String(rawV).trim();
            if (trimmed === '') vals.push(null);
            else {
              const n = Number(trimmed.replace(/,/g, ''));
              vals.push(isFinite(n) ? Math.round(n) : null);
            }
          } else if (cd.sqlType === 'REAL') {
            const trimmed = String(rawV).trim();
            if (trimmed === '') vals.push(null);
            else {
              const n = Number(trimmed.replace(/,/g, ''));
              vals.push(isFinite(n) ? n : null);
            }
          } else if (cd.sqlType === 'DATE') {
            const trimmed = String(rawV).trim();
            vals.push(trimmed === '' ? null : trimmed);
          } else {
            vals.push(String(rawV));
          }
        }
        insStmt.run(vals);

        if (props._lbl_lon !== undefined && props._lbl_lat !== undefined) {
          labelPositions[fi] = [Number(props._lbl_lon), Number(props._lbl_lat)];
        }
      }
      insStmt.free();

      const cStmt = db.prepare('INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);');
      cStmt.run([
        tableName,
        'features',
        tableName,
        lyr.name || tableName,
        nowIso,
        isFinite(lyrMinX) ? lyrMinX : null,
        isFinite(lyrMinY) ? lyrMinY : null,
        isFinite(lyrMaxX) ? lyrMaxX : null,
        isFinite(lyrMaxY) ? lyrMaxY : null,
        4326
      ]);
      cStmt.free();

      const gStmt = db.prepare('INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m) VALUES (?, ?, ?, ?, ?, ?);');
      gStmt.run([tableName, 'geom', gpkgGeomName, 4326, 0, 0]);
      gStmt.free();

      layerMetaMap[tableName] = {
        name: lyr.name,
        group: lyr.group || '',
        geometryType: gType,
        sourceSrsId: Number(lyr.sourceSrsId || (lyr.localGpkgSource && lyr.localGpkgSource.srsId)) || 4326,
        visible: lyr.visible !== false,
        symbology: lyr.symbology,
        labels: lyr.labels,
        fieldSchema: lyr.fieldSchema && typeof lyr.fieldSchema === 'object' ? lyr.fieldSchema : {},
        colKeyMap: Object.fromEntries(colDefs.map((c) => [c.sqlCol, c.rawKey])),
        labelPositions
      };
    }

    if (includeMeta) {
      db.run('CREATE TABLE tgis_project_meta (key TEXT PRIMARY KEY, value TEXT);');
      const metaPayload = {
        type: 'TGISGeoPackageMeta',
        version: 1,
        exportedAt: nowIso,
        projectName: projData.name,
        reportDate: projData.reportDate,
        dmsStepDeg: projData.dmsStepDeg,
        areaDecimals: getAreaDecimals(projData),
        pageConfig: projData.pageConfig,
        reportMapView: projData.reportMapView,
        basemap: projData.basemap,
        reportOptions: projData.reportOptions,
        layoutElements: projData.layoutElements,
        layerGroups: projData.layerGroups || [],
        groupStates: projData.groupStates || {},
        layerOrder: Object.keys(layerMetaMap),
        layers: layerMetaMap
      };
      const mStmt = db.prepare('INSERT INTO tgis_project_meta (key, value) VALUES (?, ?);');
      mStmt.run(['tgis_project', JSON.stringify(metaPayload)]);
      mStmt.free();
    }

    db.run('COMMIT;');
    return db.export();
  } finally {
    db.close();
  }
}

const EXPORT_FORMAT_META = {
  gpkg: {
    label: 'Export GeoPackage (.gpkg)',
    hint: 'Exports selected layers into one standard OGC GeoPackage (WGS84 / EPSG:4326, UTF-8 Thai-safe).'
  },
  shp: {
    label: 'Export Shapefile (.zip)',
    hint: 'Exports selected layers as WGS84 (EPSG:4326) Shapefiles (.shp, .shx, .dbf, .prj, .cpg UTF-8) in one .zip.'
  },
  kml: {
    label: 'Export KML (.kml)',
    hint: 'Exports selected layers as Google Earth KML with preserved fill/stroke colors, labels & attributes.'
  },
  kmz: {
    label: 'Export KMZ (.kmz)',
    hint: 'Exports selected layers as a single compressed KMZ package ready for Google Earth & iPad sharing.'
  },
  geojson: {
    label: 'Export GeoJSON',
    hint: 'Exports 1 layer as .geojson (WGS84) or multiple selected layers packaged cleanly inside one .zip.'
  },
  gpx: {
    label: 'Export GPX (.gpx)',
    hint: 'Exports Points as Waypoints (<wpt>) and Lines / Polygon outlines as GPS Tracks (<trk>).'
  }
};
let activeExportFormat = 'gpkg';

function setActiveExportFormat(fmt) {
  activeExportFormat = EXPORT_FORMAT_META[fmt] ? fmt : 'gpkg';
  const info = EXPORT_FORMAT_META[activeExportFormat];
  document.querySelectorAll('#export-format-pills [data-exp-fmt]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-exp-fmt') === activeExportFormat);
  });
  const hintEl = document.getElementById('export-format-hint');
  if (hintEl) hintEl.textContent = info.hint;
  const lblEl = document.getElementById('btn-export-primary-label');
  if (lblEl) lblEl.textContent = info.label;
  const metaRow = document.getElementById('gpkg-meta-row');
  if (metaRow) metaRow.classList.toggle('hidden', activeExportFormat !== 'gpkg');
}

let pendingExportDefaultDir = '';

function openExportModal(onlyLayerId, opts) {
  const proj = currentProject();
  const listEl = document.getElementById('gpkg-layer-checklist');
  const statusEl = document.getElementById('export-modal-status');
  if (statusEl) statusEl.textContent = '';

  const options = opts && typeof opts === 'object' ? opts : {};
  pendingExportDefaultDir = (window.TGISPlatform && window.TGISPlatform.isDesktopApp() && options.defaultDir)
    ? String(options.defaultDir)
    : '';
  setActiveExportFormat(options.format || activeExportFormat);

  const refKeys = new Set(['province', 'index_l7018']);
  const layers = proj.layers || [];
  const singleId = typeof onlyLayerId === 'string' && onlyLayerId ? onlyLayerId : null;
  if (!layers.length) {
    listEl.innerHTML = `<div style="font-size:12.5px;color:var(--fg-muted);padding:8px;text-align:center;">No layers in this project yet.</div>`;
  } else {
    const hasWorkLayers = layers.some((l) => !refKeys.has(String(l.name || '').toLowerCase()));
    listEl.innerHTML = layers.map((lyr) => {
      const count = liveFeatures(lyr).length;
      const isRef = refKeys.has(String(lyr.name || '').toLowerCase());
      const checked = singleId ? (lyr.id === singleId) : (hasWorkLayers ? !isRef : true);
      return `
        <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:8px;border:1px solid var(--bd-hairline);background:var(--bg-panel);cursor:pointer;">
          <span style="display:flex;align-items:center;gap:8px;min-width:0;">
            <input type="checkbox" data-gpkg-lyr="${escapeXml(lyr.id)}" ${checked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--accent);flex-shrink:0;">
            <span style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(lyr.name)}</span>
            ${lyr.group ? `<span class="badge" style="background:#eef4fa;color:var(--accent);">${escapeXml(lyr.group)}</span>` : ''}
            ${isRef ? '<span class="badge" style="background:var(--bg-low);color:var(--fg-muted);">Ref</span>' : ''}
          </span>
          <span class="badge tabular-stat">${count}</span>
        </label>
      `;
    }).join('');
  }
  document.getElementById('export-modal').classList.remove('hidden');
}

function buildEmptyGpkgBytes(SQL, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const rawLayerName = String(options.layerName || 'New_Layer').trim() || 'New_Layer';
  const gType = options.geometryType === 'point' || options.geometryType === 'line' ? options.geometryType : 'polygon';
  const gpkgGeomName = gType === 'point' ? 'MULTIPOINT' : (gType === 'line' ? 'MULTILINESTRING' : 'MULTIPOLYGON');
  const rawFields = Array.isArray(options.fields) && options.fields.length
    ? options.fields
    : [{ name: 'name', type: 'TEXT' }, { name: 'note', type: 'TEXT' }];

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

    const usedTables = new Set(['gpkg_spatial_ref_sys', 'gpkg_contents', 'gpkg_geometry_columns', 'tgis_project_meta']);
    const tableName = sanitizeGpkgIdent(rawLayerName, usedTables, 'layer');
    const usedCols = new Set(['fid', 'geom']);
    const colDefs = [];
    for (const f of rawFields) {
      const fName = String((f && f.name) || f || '').trim();
      if (!fName) continue;
      const sqlCol = sanitizeGpkgIdent(fName, usedCols, 'col');
      const rawType = String((f && f.type) || 'TEXT').toUpperCase();
      const sqlType = (rawType === 'INTEGER' || rawType === 'REAL' || rawType === 'DATE') ? rawType : 'TEXT';
      colDefs.push({ rawKey: fName, sqlCol, sqlType });
    }

    const colsSql = colDefs.map((c) => `, ${quoteSqlIdent(c.sqlCol)} ${c.sqlType}`).join('');
    db.run(`CREATE TABLE ${quoteSqlIdent(tableName)} ("fid" INTEGER PRIMARY KEY AUTOINCREMENT, "geom" ${gpkgGeomName}${colsSql});`);

    const nowIso = new Date().toISOString();
    const cStmt = db.prepare('INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);');
    cStmt.run([tableName, 'features', tableName, rawLayerName, nowIso, null, null, null, null, 4326]);
    cStmt.free();

    const gStmt = db.prepare('INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m) VALUES (?, ?, ?, ?, ?, ?);');
    gStmt.run([tableName, 'geom', gpkgGeomName, 4326, 0, 0]);
    gStmt.free();

    return { bytes: db.export(), tableName, layerName: rawLayerName, geometryType: gType, colDefs };
  } finally {
    db.close();
  }
}

async function createBlankGpkgDesktop(opts) {
  if (!window.TGISPlatform || !window.TGISPlatform.isDesktopApp()) {
    return { ok: false, error: 'Desktop only feature' };
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const rawFile = String(options.filename || options.layerName || 'New_GeoPackage').trim() || 'New_GeoPackage';
  const safeBase = window.TGISIO.sanitizeFilename(rawFile.replace(/\.gpkg$/i, ''), 'New_GeoPackage');
  const filename = `${safeBase}.gpkg`;

  const SQL = await ensureSqlJs();
  const built = buildEmptyGpkgBytes(SQL, options);
  const saveRes = await triggerFileDownload(
    filename,
    new Blob([built.bytes], { type: 'application/geopackage+sqlite3' }),
    {
      category: 'gpkg',
      defaultDir: options.defaultDir || undefined,
      title: 'New GeoPackage (.gpkg) — TGIS'
    }
  );
  if (!saveRes || saveRes.cancelled || !saveRes.ok) {
    return saveRes || { ok: false, cancelled: true };
  }

  if (options.addToMap) {
    const projData = currentProject();
    const color = CATEGORY_PALETTE[(projData.layers.length) % CATEGORY_PALETTE.length];
    const gType = built.geometryType;
    const lyr = createDefaultLayer(built.layerName, [], {
      geometryType: gType,
      fillColor: color,
      fillOpacity: gType === 'point' ? 0.85 : 0.35,
      strokeColor: gType === 'point' ? '#ffffff' : color,
      strokeWidth: gType === 'line' ? 2.4 : 1.8
    });
    const schema = {};
    for (const c of built.colDefs) {
      schema[c.rawKey] = {
        type: c.sqlType === 'INTEGER' ? 'integer' : (c.sqlType === 'REAL' ? 'float' : (c.sqlType === 'DATE' ? 'date' : 'text'))
      };
    }
    lyr.fieldSchema = schema;
    if (built.colDefs.length) lyr.labels.field = built.colDefs[0].rawKey;
    if (saveRes.path) {
      lyr.localGpkgSource = {
        filePath: saveRes.path,
        fileName: filename,
        tableName: built.tableName,
        geomColumn: 'geom',
        geometryType: gType === 'point' ? 'MULTIPOINT' : (gType === 'line' ? 'MULTILINESTRING' : 'MULTIPOLYGON'),
        srsId: 4326
      };
    }

    pushUndo({ kind: 'layer-add', layerId: lyr.id, prevActiveLayerId: projData.activeLayerId });
    projData.layers.unshift(lyr);
    projData.activeLayerId = lyr.id;
    selectedFeatureRef = null;
    selectedVertex = null;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  }

  return { ok: true, filePath: saveRes.path || '', filename, tableName: built.tableName };
}

async function exportProjectGpkgFromModal() {
  const projData = currentProject();
  const statusEl = document.getElementById('export-modal-status');
  const btn = document.getElementById('btn-export-gpkg');
  const checkedIds = new Set(
    Array.from(document.querySelectorAll('#gpkg-layer-checklist input[data-gpkg-lyr]:checked'))
      .map((el) => el.getAttribute('data-gpkg-lyr'))
  );
  const selectedLayers = (projData.layers || []).filter((l) => checkedIds.has(l.id));
  if (!selectedLayers.length) {
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = 'Select at least one layer to export.';
    return;
  }

  const safeBase = selectedLayers.length === 1
    ? window.TGISIO.sanitizeFilename(selectedLayers[0].name, 'Layer')
    : window.TGISIO.sanitizeFilename(projData.name, 'project');
  const datePart = (projData.reportDate || '').replace(/-/g, '');
  const isDesktop = Boolean(window.TGISPlatform && window.TGISPlatform.isDesktopApp());

  btn.disabled = true;
  statusEl.style.color = 'var(--accent)';
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('export-file') : 0;
  try {
    let saveRes = null;
    let exportedLabel = '';
    if (activeExportFormat === 'gpkg') {
      const includeMeta = Boolean(document.getElementById('gpkg-include-meta')?.checked);
      statusEl.textContent = 'Loading SQLite / GeoPackage engine…';
      const SQL = await ensureSqlJs();
      statusEl.textContent = `Building GeoPackage (${selectedLayers.length} layer${selectedLayers.length > 1 ? 's' : ''})…`;
      await new Promise((r) => setTimeout(r, 20));
      const bytes = buildGpkgDatabaseBytes(SQL, projData, selectedLayers, includeMeta);
      const filename = `${safeBase}_${datePart || 'export'}.gpkg`;
      if (isDesktop) statusEl.textContent = 'Choose save location in Save Dialog…';
      saveRes = await triggerFileDownload(
        filename,
        new Blob([bytes], { type: 'application/geopackage+sqlite3' }),
        isDesktop ? { category: 'gpkg', defaultDir: pendingExportDefaultDir || undefined } : undefined
      );
      exportedLabel = `${filename} (${(bytes.byteLength / 1024).toFixed(0)} KB)`;
    } else if (activeExportFormat === 'shp') {
      statusEl.textContent = `Building WGS84 Shapefile ZIP (${selectedLayers.length} layer${selectedLayers.length > 1 ? 's' : ''})…`;
      await new Promise((r) => setTimeout(r, 15));
      const zipBytes = window.TGISIO.exportLayersToShapefileZipAsync
        ? await window.TGISIO.exportLayersToShapefileZipAsync(selectedLayers)
        : window.TGISIO.exportLayersToShapefileZip(selectedLayers);
      const filename = `${safeBase}_SHP.zip`;
      saveRes = await triggerFileDownload(filename, new Blob([zipBytes], { type: 'application/zip' }));
      exportedLabel = `${filename} (${(zipBytes.byteLength / 1024).toFixed(0)} KB)`;
    } else if (activeExportFormat === 'kml') {
      const kmlXml = window.TGISIO.exportLayersToKmlAsync
        ? await window.TGISIO.exportLayersToKmlAsync(selectedLayers, safeBase)
        : window.TGISIO.exportLayersToKml(selectedLayers, safeBase);
      const filename = `${safeBase}.kml`;
      saveRes = await triggerFileDownload(filename, new Blob([kmlXml], { type: 'application/vnd.google-earth.kml+xml' }));
      exportedLabel = filename;
    } else if (activeExportFormat === 'kmz') {
      const kmzBytes = window.TGISIO.exportLayersToKmzAsync
        ? await window.TGISIO.exportLayersToKmzAsync(selectedLayers, safeBase)
        : window.TGISIO.exportLayersToKmz(selectedLayers, safeBase);
      const filename = `${safeBase}.kmz`;
      saveRes = await triggerFileDownload(filename, new Blob([kmzBytes], { type: 'application/vnd.google-earth.kmz' }));
      exportedLabel = `${filename} (${(kmzBytes.byteLength / 1024).toFixed(0)} KB)`;
    } else if (activeExportFormat === 'geojson') {
      const pkg = window.TGISIO.exportLayersToGeoJsonPackageAsync
        ? await window.TGISIO.exportLayersToGeoJsonPackageAsync(selectedLayers, safeBase)
        : window.TGISIO.exportLayersToGeoJsonPackage(selectedLayers, safeBase);
      saveRes = await triggerFileDownload(pkg.filename, new Blob([pkg.data], { type: pkg.mime }));
      exportedLabel = pkg.filename;
    } else if (activeExportFormat === 'gpx') {
      const gpxXml = window.TGISIO.exportLayersToGpxAsync
        ? await window.TGISIO.exportLayersToGpxAsync(selectedLayers, safeBase)
        : window.TGISIO.exportLayersToGpx(selectedLayers, safeBase);
      const filename = `${safeBase}.gpx`;
      saveRes = await triggerFileDownload(filename, new Blob([gpxXml], { type: 'application/gpx+xml' }));
      exportedLabel = filename;
    }

    if (saveRes && saveRes.cancelled) {
      statusEl.style.color = 'var(--fg-muted)';
      statusEl.textContent = 'Export cancelled.';
      return;
    }
    if (saveRes && saveRes.ok === false) {
      throw new Error(saveRes.error || 'Save failed');
    }

    pendingExportDefaultDir = '';
    statusEl.style.color = 'var(--success)';
    statusEl.textContent = saveRes && saveRes.path
      ? `Saved ${exportedLabel} → ${saveRes.path}`
      : `Exported ${exportedLabel}`;

    setTimeout(() => {
      document.getElementById('export-modal').classList.add('hidden');
    }, 650);
  } catch (err) {
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = 'Export error: ' + err.message;
  } finally {
    btn.disabled = false;
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}

function detectUtmZoneFromSrsId(srsId) {
  const id = Number(srsId);
  if (id === 24048 || id === 32648) return 48;
  if (id === 24047 || id === 32647) return 47;
  return store.utmZone === 48 ? 48 : 47;
}

function inferGeomKindFromGpkgName(rawTypeName) {
  const t = String(rawTypeName || '').toUpperCase();
  if (t.includes('POINT')) return 'point';
  if (t.includes('LINE')) return 'line';
  return 'polygon';
}

function computeLayerGpkgSig(lyr) {
  if (!lyr) return '';
  if (window.TGISCloud && typeof window.TGISCloud.computeLayerSignature === 'function') {
    return window.TGISCloud.computeLayerSignature(lyr);
  }
  const feats = typeof liveFeatures === 'function' ? liveFeatures(lyr) : (lyr.features || []);
  const str = JSON.stringify({
    n: lyr.name || '',
    s: lyr.fieldSchema || {},
    l: lyr.labels || {},
    y: lyr.symbology || {},
    f: feats.map((f) => [f && f.geometry, f && f.properties])
  });
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${feats.length}:${(h >>> 0).toString(36)}`;
}

function isLayerGpkgDirty(lyr) {
  const src = lyr && lyr.localGpkgSource;
  if (!src || !src.filePath || !src.tableName) return false;
  const curSig = computeLayerGpkgSig(lyr);
  if (!src.syncedSig) {
    src.syncedSig = curSig;
    return false;
  }
  return curSig !== src.syncedSig;
}
window.computeLayerGpkgSig = computeLayerGpkgSig;
window.isLayerGpkgDirty = isLayerGpkgDirty;

function makeUniqueLayerName(projData, desiredName) {
  const base = String(desiredName || 'Layer').trim() || 'Layer';
  const existing = new Set((projData.layers || []).map((l) => String(l.name || '').toLowerCase()));
  if (!existing.has(base.toLowerCase())) return base;
  let n = 2;
  while (existing.has(`${base} (${n})`.toLowerCase())) n += 1;
  return `${base} (${n})`;
}

/**
 * Import a single GeoPackage layer read via PC Desktop read-only SQLite IPC.
 * Always adds ONLY the selected layer into the current project (never replaces project).
 */
function importGpkgSingleLayerPayload(payload, opts) {
  if (!payload || !payload.ok) {
    showStatus((payload && payload.error) || 'Failed to read GeoPackage layer', true);
    return null;
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('import-gpkg-layer') : 0;
  try {
    const importZone = detectUtmZoneFromSrsId(payload.srsId);
    const importCrsOpts = { utmZone: importZone, srsId: Number(payload.srsId) || 0 };
    const lyrMeta = payload.layerMeta && typeof payload.layerMeta === 'object' ? payload.layerMeta : null;
    const colKeyMap = (lyrMeta && lyrMeta.colKeyMap) || {};
    const cols = Array.isArray(payload.columns) ? payload.columns : [];
    const colTypes = payload.columnTypes && typeof payload.columnTypes === 'object' ? payload.columnTypes : {};
    const geomIdx = Number.isInteger(payload.geomIdx) ? payload.geomIdx : -1;
    const geomColLower = String(payload.geomColumn || 'geom').toLowerCase();

    const inferredFieldSchema = {};
    for (let ci = 0; ci < cols.length; ci++) {
      const sqlColName = String(cols[ci] || '');
      const low = sqlColName.toLowerCase();
      if (!sqlColName || low === 'fid' || low === 'ogc_fid' || low === geomColLower) continue;
      const sqlColType = String(colTypes[sqlColName] || '').toUpperCase();
      const targetKey = colKeyMap[sqlColName] || sqlColName;
      if (sqlColType.includes('DATE')) inferredFieldSchema[targetKey] = { type: 'date' };
      else if (sqlColType.includes('INT')) inferredFieldSchema[targetKey] = { type: 'integer' };
      else if (sqlColType.includes('REAL') || sqlColType.includes('DOUBLE') || sqlColType.includes('FLOAT') || sqlColType.includes('NUM')) {
        inferredFieldSchema[targetKey] = { type: 'float' };
      }
    }

    const features = [];
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    for (let ri = 0; ri < rows.length; ri++) {
      const row = rows[ri];
      if (!Array.isArray(row) || geomIdx < 0) continue;
      const rawGeom = row[geomIdx];
      const decoded = decodeGeoPackageGeometry(rawGeom);
      const mp = normalizeGeometry(decoded, importCrsOpts);
      if (!mp) continue;

      const props = {
        uid: `feat_${Date.now().toString(36)}_cat_${ri}_${Math.random().toString(36).slice(2, 4)}`,
        deleted: false,
        updated: new Date().toISOString()
      };
      for (let ci = 0; ci < cols.length; ci++) {
        if (ci === geomIdx) continue;
        const colName = cols[ci];
        const low = String(colName || '').toLowerCase();
        if (low === 'fid' || low === 'ogc_fid') continue;
        const v = row[ci];
        const targetKey = colKeyMap[colName] || colName;
        if (v === null) {
          props[targetKey] = null;
        } else if (v !== undefined) {
          props[targetKey] = v;
        }
      }
      if (lyrMeta && lyrMeta.labelPositions && lyrMeta.labelPositions[ri]) {
        props._lbl_lon = lyrMeta.labelPositions[ri][0];
        props._lbl_lat = lyrMeta.labelPositions[ri][1];
      }
      features.push({ type: 'Feature', properties: props, geometry: mp });
    }

    const projData = currentProject();
    const color = CATEGORY_PALETTE[(projData.layers.length) % CATEGORY_PALETTE.length];
    const rawName = (lyrMeta && lyrMeta.name) || String(payload.description || '').trim() || String(payload.identifier || '').trim() || payload.tableName;
    const layerName = makeUniqueLayerName(projData, rawName);
    const fallbackKind = inferGeomKindFromGpkgName(payload.geometryType);
    const inferredGeomType = (lyrMeta && lyrMeta.geometryType)
      || (features.length ? window.TGISGeo.inferLayerGeomType(features, fallbackKind) : fallbackKind);

    const lyr = createDefaultLayer(layerName, features, {
      geometryType: inferredGeomType,
      fillColor: color,
      fillOpacity: inferredGeomType === 'point' ? 0.85 : 0.35,
      strokeColor: inferredGeomType === 'point' ? '#ffffff' : color,
      strokeWidth: inferredGeomType === 'line' ? 2.4 : 1.8
    });

    if (lyrMeta) {
      lyr.visible = lyrMeta.visible !== false;
      if (lyrMeta.symbology) lyr.symbology = lyrMeta.symbology;
      if (lyrMeta.labels) lyr.labels = lyrMeta.labels;
      lyr.fieldSchema = { ...inferredFieldSchema, ...(lyrMeta.fieldSchema || {}) };
      if (typeof normalizeLayer === 'function') normalizeLayer(lyr);
    } else {
      lyr.fieldSchema = inferredFieldSchema;
      const keys = getLayerPropertyKeys(lyr);
      if (keys.length) lyr.labels.field = keys[0];
    }

    lyr.sourceSrsId = (lyrMeta && Number(lyrMeta.sourceSrsId)) || (Number.isFinite(Number(payload.srsId)) && Number(payload.srsId) > 0 ? Number(payload.srsId) : 4326);

    // Remember local PC GeoPackage origin so user can Save edits back to this table
    if (payload.filePath && payload.tableName) {
      lyr.localGpkgSource = {
        filePath: String(payload.filePath),
        fileName: String(payload.fileName || ''),
        tableName: String(payload.tableName),
        geomColumn: String(payload.geomColumn || 'geom'),
        geometryType: String(payload.geometryType || 'MULTIPOLYGON'),
        srsId: Number.isFinite(Number(payload.srsId)) ? Number(payload.srsId) : 4326,
        syncedSig: computeLayerGpkgSig(lyr)
      };
    }

    pushUndo({
      kind: 'layer-add',
      layerId: lyr.id,
      prevActiveLayerId: projData.activeLayerId
    });
    projData.layers.unshift(lyr);
    projData.activeLayerId = lyr.id;
    selectedFeatureRef = null;
    selectedVertex = null;
    saveStore();
    renderMapPage();
    if (features.length && options.zoom !== false && typeof zoomToLayers === 'function') {
      zoomToLayers(projData, [lyr]);
    }
    markLayoutDirty();

    const srsTag = payload.srsId ? `EPSG:${payload.srsId}` : 'WGS84';
    showStatus(`Added "${layerName}" (${features.length} features, ${srsTag}) from ${payload.fileName}`, false);
    if (typeof window.__tgisCatalogSyncSaveBar === 'function') {
      try { window.__tgisCatalogSyncSaveBar(); } catch (_) {}
    }
    return lyr;
  } finally {
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}

/**
 * Serialize a single TGIS map layer into OGC GeoPackage 1.3 table rows + schema
 * for atomic single-table write on PC Desktop (.exe).
 */
function serializeLayerForGpkgWrite(lyr, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const feats = liveFeatures(lyr);
  const gType = layerGeomType(lyr);
  const gpkgGeomName = gType === 'point' ? 'MULTIPOINT' : (gType === 'line' ? 'MULTILINESTRING' : 'MULTIPOLYGON');
  const geomColumn = String(options.geomColumn || (lyr.localGpkgSource && lyr.localGpkgSource.geomColumn) || 'geom').trim() || 'geom';

  const rawKeys = getLayerPropertyKeys(lyr).filter((k) => k !== '_lbl_lon' && k !== '_lbl_lat' && k !== '_lbl_dx' && k !== '_lbl_dy');
  const usedCols = new Set(['fid', geomColumn.toLowerCase()]);
  const colDefs = rawKeys.map((k) => {
    const sqlCol = sanitizeGpkgIdent(k, usedCols, 'col');
    const hasExplicit = !!(lyr.fieldSchema && lyr.fieldSchema[k]);
    const fieldType = hasExplicit
      ? getFieldSchema(lyr, k).type
      : inferFieldTypeFromFeatures(feats, k);
    const sqlType = (FIELD_TYPE_META[fieldType] && FIELD_TYPE_META[fieldType].gpkg) || 'TEXT';
    return { rawKey: k, sqlCol, sqlType };
  });

  const rows = [];
  const labelPositions = {};
  for (let fi = 0; fi < feats.length; fi++) {
    const f = feats[fi];
    const enc = encodeGeoPackageGeometry(f.geometry);
    if (!enc) continue;
    const props = f.properties || {};
    const values = new Array(colDefs.length);
    for (let ci = 0; ci < colDefs.length; ci++) {
      const cd = colDefs[ci];
      const rawV = props[cd.rawKey];
      if (rawV === undefined || rawV === null) {
        values[ci] = null;
      } else if (cd.sqlType === 'INTEGER') {
        const trimmed = String(rawV).trim();
        if (trimmed === '') values[ci] = null;
        else {
          const n = Number(trimmed.replace(/,/g, ''));
          values[ci] = isFinite(n) ? Math.round(n) : null;
        }
      } else if (cd.sqlType === 'REAL') {
        const trimmed = String(rawV).trim();
        if (trimmed === '') values[ci] = null;
        else {
          const n = Number(trimmed.replace(/,/g, ''));
          values[ci] = isFinite(n) ? n : null;
        }
      } else if (cd.sqlType === 'DATE') {
        const trimmed = String(rawV).trim();
        values[ci] = trimmed === '' ? null : trimmed;
      } else {
        values[ci] = String(rawV);
      }
    }
    if (props._lbl_lon !== undefined && props._lbl_lat !== undefined) {
      labelPositions[rows.length] = [Number(props._lbl_lon), Number(props._lbl_lat)];
    }
    rows.push({ geom: enc.bytes, values });
  }

  const layerMeta = {
    name: lyr.name,
    group: lyr.group || '',
    geometryType: gType,
    sourceSrsId: Number(lyr.sourceSrsId || (lyr.localGpkgSource && lyr.localGpkgSource.srsId)) || 4326,
    visible: lyr.visible !== false,
    symbology: lyr.symbology,
    labels: lyr.labels,
    fieldSchema: lyr.fieldSchema && typeof lyr.fieldSchema === 'object' ? lyr.fieldSchema : {},
    colKeyMap: Object.fromEntries(colDefs.map((c) => [c.sqlCol, c.rawKey])),
    labelPositions
  };

  return {
    geometryType: gpkgGeomName,
    geomColumn,
    columns: colDefs.map((c) => ({ sqlCol: c.sqlCol, sqlType: c.sqlType })),
    rows,
    description: lyr.name || '',
    layerMeta
  };
}

/**
 * Save a TGIS layer directly into a local .gpkg file (overwrite existing table or append new table).
 * Strictly PC Desktop (.exe) only.
 */
async function saveLayerToLocalGpkgDesktop(lyr, targetOpts) {
  const catalogApi = window.TGISPlatform && typeof window.TGISPlatform.getDesktopCatalogApi === 'function'
    ? window.TGISPlatform.getDesktopCatalogApi()
    : null;
  if (!catalogApi || typeof catalogApi.writeGpkgLayer !== 'function') {
    const msg = 'Please restart TGIS Desktop to load the .gpkg writer module.';
    showStatus(msg, true);
    return { ok: false, needsRestart: true, error: msg };
  }
  if (!lyr) {
    const msg = 'No layer selected.';
    showStatus(msg, true);
    return { ok: false, error: msg };
  }

  const opts = targetOpts && typeof targetOpts === 'object' ? targetOpts : {};
  const src = lyr.localGpkgSource || {};
  const filePath = String(opts.filePath || src.filePath || '').trim();
  const tableName = String(opts.tableName || src.tableName || sanitizeGpkgIdent(lyr.name, new Set(), 'layer')).trim();
  if (!filePath || !tableName) {
    const msg = 'Target .gpkg file or table name not specified.';
    showStatus(msg, true);
    return { ok: false, error: msg };
  }

  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('save-gpkg-layer') : 0;
  try {
    const serialized = serializeLayerForGpkgWrite(lyr, {
      geomColumn: opts.geomColumn || src.geomColumn || 'geom'
    });
    const res = await catalogApi.writeGpkgLayer({
      filePath,
      tableName,
      geomColumn: serialized.geomColumn,
      geometryType: serialized.geometryType,
      columns: serialized.columns,
      rows: serialized.rows,
      description: serialized.description,
      layerMeta: serialized.layerMeta,
      allowCrsChange: Boolean(opts.allowCrsChange)
    });

    if (res && res.needsCrsConfirm) {
      return res;
    }
    if (!res || !res.ok) {
      showStatus((res && res.error) || 'Failed to save layer to .gpkg', true);
      return res || { ok: false, error: 'Unknown write error' };
    }

    lyr.localGpkgSource = {
      filePath: res.filePath,
      fileName: res.fileName,
      tableName: res.tableName,
      geomColumn: res.geomColumn,
      geometryType: res.geometryType,
      srsId: 4326,
      syncedSig: computeLayerGpkgSig(lyr)
    };
    saveStore();
    if (typeof window.__tgisCatalogNotifySavedFile === 'function') {
      try { window.__tgisCatalogNotifySavedFile(res.filePath); } catch (_) {}
    }
    if (typeof window.__tgisCatalogSyncSaveBar === 'function') {
      try { window.__tgisCatalogSyncSaveBar(); } catch (_) {}
    }

    const actionWord = res.overwritten ? 'Updated' : 'Saved new layer';
    showStatus(`${actionWord} "${res.tableName}" (${res.featureCount} features, EPSG:4326) in ${res.fileName}`, false);
    return res;
  } catch (err) {
    const errMsg = err && err.message ? err.message : String(err);
    const friendly = /No handler registered|is not a function/i.test(errMsg)
      ? 'Please restart TGIS Desktop to load the latest .gpkg writer.'
      : `Failed to save .gpkg: ${errMsg}`;
    showStatus(friendly, true);
    return { ok: false, error: friendly };
  } finally {
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}

async function importGpkgArrayBuffer(arrayBuffer, filename) {
  showStatus(`Loading GeoPackage "${filename}"…`, false);
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('import-gpkg') : 0;
  let db = null;
  try {
    const SQL = await ensureSqlJs();
    db = new SQL.Database(new Uint8Array(arrayBuffer));
    // 1. Check optional TGIS project metadata
    let tgisMeta = null;
    try {
      const metaRes = db.exec("SELECT value FROM tgis_project_meta WHERE key = 'tgis_project' LIMIT 1;");
      if (metaRes.length && metaRes[0].values.length) {
        tgisMeta = JSON.parse(String(metaRes[0].values[0][0]));
      }
    } catch (_) {}

    // 2. Discover all feature layers from gpkg_contents + gpkg_geometry_columns (including per-layer srs_id)
    const tblRes = db.exec(`
      SELECT c.table_name, c.identifier, c.description, g.column_name, COALESCE(g.srs_id, c.srs_id, 4326) AS srs_id
      FROM gpkg_contents c
      JOIN gpkg_geometry_columns g ON c.table_name = g.table_name
      WHERE c.data_type = 'features';
    `);
    if (!tblRes.length || !tblRes[0].values.length) {
      showStatus(`No vector feature layers found in "${filename}"`, true);
      return;
    }

    const importedLayers = [];
    const rowsByTable = new Map();
    tblRes[0].values.forEach((row) => rowsByTable.set(String(row[0]), row));

    // Preserve TGIS layer order if present
    const orderedNames = [];
    if (tgisMeta && Array.isArray(tgisMeta.layerOrder)) {
      tgisMeta.layerOrder.forEach((tn) => { if (rowsByTable.has(tn)) orderedNames.push(tn); });
    }
    rowsByTable.forEach((_, tn) => { if (!orderedNames.includes(tn)) orderedNames.push(tn); });

    for (let ti = 0; ti < orderedNames.length; ti++) {
      const tableName = orderedNames[ti];
      const [, identifier, description, geomCol, rawSrsId] = rowsByTable.get(tableName);
      const layerSrsId = Number(rawSrsId) || 4326;
      const layerCrsOpts = { utmZone: detectUtmZoneFromSrsId(layerSrsId), srsId: layerSrsId };
      const lyrMeta = (tgisMeta && tgisMeta.layers && tgisMeta.layers[tableName]) || null;
      const colKeyMap = (lyrMeta && lyrMeta.colKeyMap) || {};

      const inferredFieldSchema = {};
      try {
        const infoRes = db.exec(`PRAGMA table_info(${quoteSqlIdent(tableName)});`);
        if (infoRes.length && infoRes[0].values) {
          infoRes[0].values.forEach((infoRow) => {
            const sqlColName = String(infoRow[1] || '');
            const sqlColType = String(infoRow[2] || '').toUpperCase();
            if (!sqlColName || sqlColName.toLowerCase() === 'fid' || sqlColName.toLowerCase() === 'ogc_fid' || sqlColName.toLowerCase() === String(geomCol).toLowerCase()) return;
            const targetKey = colKeyMap[sqlColName] || sqlColName;
            if (sqlColType.includes('DATE')) inferredFieldSchema[targetKey] = { type: 'date' };
            else if (sqlColType.includes('INT')) inferredFieldSchema[targetKey] = { type: 'integer' };
            else if (sqlColType.includes('REAL') || sqlColType.includes('DOUBLE') || sqlColType.includes('FLOAT') || sqlColType.includes('NUM')) inferredFieldSchema[targetKey] = { type: 'float' };
          });
        }
      } catch (_) {}

      const qRes = db.exec(`SELECT * FROM ${quoteSqlIdent(tableName)};`);
      if (!qRes.length) continue;
      const cols = qRes[0].columns;
      const geomIdx = cols.findIndex((c) => c.toLowerCase() === String(geomCol).toLowerCase());
      if (geomIdx < 0) continue;

      const features = [];
      const vals = qRes[0].values;
      for (let ri = 0; ri < vals.length; ri++) {
        const row = vals[ri];
        const rawGeom = row[geomIdx];
        const decoded = decodeGeoPackageGeometry(rawGeom);
        const mp = normalizeGeometry(decoded, layerCrsOpts);
        if (!mp) continue;

        const props = {
          uid: `feat_${Date.now().toString(36)}_${ti}_${ri}_${Math.random().toString(36).slice(2, 4)}`,
          deleted: false,
          updated: new Date().toISOString()
        };
        for (let ci = 0; ci < cols.length; ci++) {
          if (ci === geomIdx) continue;
          const colName = cols[ci];
          if (colName.toLowerCase() === 'fid' || colName.toLowerCase() === 'ogc_fid') continue;
          const v = row[ci];
          const targetKey = colKeyMap[colName] || colName;
          if (v === null) {
            props[targetKey] = null;
          } else if (v !== undefined) {
            props[targetKey] = v;
          }
        }
        if (lyrMeta && lyrMeta.labelPositions && lyrMeta.labelPositions[ri]) {
          props._lbl_lon = lyrMeta.labelPositions[ri][0];
          props._lbl_lat = lyrMeta.labelPositions[ri][1];
        }
        features.push({ type: 'Feature', properties: props, geometry: mp });
      }

      if (!features.length && !lyrMeta) continue;
      const color = CATEGORY_PALETTE[(importedLayers.length) % CATEGORY_PALETTE.length];
      const layerName = (lyrMeta && lyrMeta.name) || description || identifier || tableName;
      const inferredGeomType = (lyrMeta && lyrMeta.geometryType)
        || window.TGISGeo.inferLayerGeomType(features, 'polygon');
      const lyr = createDefaultLayer(layerName, features, {
        geometryType: inferredGeomType,
        fillColor: color,
        fillOpacity: inferredGeomType === 'point' ? 0.85 : 0.35,
        strokeColor: inferredGeomType === 'point' ? '#ffffff' : color,
        strokeWidth: inferredGeomType === 'line' ? 2.4 : 1.8
      });
      lyr.sourceSrsId = (lyrMeta && Number(lyrMeta.sourceSrsId)) || layerSrsId || 4326;
      if (lyrMeta) {
        lyr.visible = lyrMeta.visible !== false;
        lyr.group = String(lyrMeta.group || '').trim();
        if (lyrMeta.symbology) lyr.symbology = lyrMeta.symbology;
        if (lyrMeta.labels) lyr.labels = lyrMeta.labels;
        lyr.fieldSchema = { ...inferredFieldSchema, ...(lyrMeta.fieldSchema || {}) };
        if (typeof normalizeLayer === 'function') normalizeLayer(lyr);
      } else {
        lyr.fieldSchema = inferredFieldSchema;
        const keys = getLayerPropertyKeys(lyr);
        if (keys.length) lyr.labels.field = keys[0];
      }
      importedLayers.push(lyr);
    }

    if (!importedLayers.length) {
      showStatus(`No Polygon/MultiPolygon features found in "${filename}"`, true);
      return;
    }

    if (tgisMeta && tgisMeta.type === 'TGISGeoPackageMeta') {
      // Restore as a full TGIS Studio project (preserving styles & layout!)
      const newProj = createProject(tgisMeta.projectName || filename.replace(/\.gpkg$/i, ''));
      newProj.reportDate = tgisMeta.reportDate || newProj.reportDate;
      newProj.dmsStepDeg = tgisMeta.dmsStepDeg || newProj.dmsStepDeg;
      if (tgisMeta.areaDecimals !== undefined) newProj.areaDecimals = Number(tgisMeta.areaDecimals);
      if (tgisMeta.pageConfig) newProj.pageConfig = { ...newProj.pageConfig, ...tgisMeta.pageConfig };
      if (tgisMeta.reportMapView) newProj.reportMapView = { ...newProj.reportMapView, ...tgisMeta.reportMapView };
      if (tgisMeta.basemap) newProj.basemap = { ...newProj.basemap, ...tgisMeta.basemap };
      if (Array.isArray(tgisMeta.layerGroups)) newProj.layerGroups = tgisMeta.layerGroups;
      if (tgisMeta.groupStates && typeof tgisMeta.groupStates === 'object') newProj.groupStates = tgisMeta.groupStates;
      if (tgisMeta.reportOptions) newProj.reportOptions = { ...newProj.reportOptions, ...tgisMeta.reportOptions };
      if (Array.isArray(tgisMeta.layoutElements) && tgisMeta.layoutElements.length) {
        newProj.layoutElements = tgisMeta.layoutElements;
      }
      newProj.layers = importedLayers;
      newProj.activeLayerId = importedLayers[0].id;
      store.projects.push(newProj);
      store.activeProjectId = newProj.id;
      selectedFeatureRef = null;
      selectedVertex = null;
      selectedElementId = newProj.layoutElements[0] ? newProj.layoutElements[0].id : null;
      mapView = { tx: 60, ty: 50, k: 1 };
      saveStore();
      renderProjectDropdown();
      renderMapPage();
      markLayoutDirty();
      showStatus(`Imported GeoPackage project "${newProj.name}" (${importedLayers.length} layers)`, false);
    } else {
      // External QGIS/ArcGIS GeoPackage -> add all polygon layers to current project
      const projData = currentProject();
      pushUndo({
        kind: 'layer-batch-add',
        layerIds: importedLayers.map((l) => l.id),
        prevActiveLayerId: projData.activeLayerId
      });
      for (let i = importedLayers.length - 1; i >= 0; i--) {
        projData.layers.unshift(importedLayers[i]);
      }
      projData.activeLayerId = importedLayers[0].id;
      selectedFeatureRef = null;
      selectedVertex = null;
      mapView = { tx: 60, ty: 50, k: 1 };
      saveStore();
      renderMapPage();
      markLayoutDirty();
      showStatus(`Imported ${importedLayers.length} layer(s) from "${filename}"`, false);
    }
  } finally {
    if (db) db.close();
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}



function importJsonFileObject(data, filename, opts) {
  if (!data || typeof data !== 'object') {
    showStatus(`"${filename}" is not a valid JSON file`, true);
    return;
  }
  const importOpts = (opts && typeof opts === 'object') ? opts : {};

  const projData = currentProject();

  // Full Studio Project restore
  if (data.type === 'GISReportStudioProject' && data.project && Array.isArray(data.project.layers)) {
    const importedProj = typeof normalizeProject === 'function' ? normalizeProject(data.project) : data.project;
    importedProj.id = 'proj_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
    const legacyCloudFileId = (importedProj.cloud && typeof importedProj.cloud === 'object' && importedProj.cloud.fileId)
      ? String(importedProj.cloud.fileId).trim()
      : '';
    importedProj.projectDriveFileId = typeof importedProj.projectDriveFileId === 'string'
      ? importedProj.projectDriveFileId.trim()
      : (importedProj.projectDriveFileId ? String(importedProj.projectDriveFileId).trim() : legacyCloudFileId);
    if (importedProj.cloud && typeof importedProj.cloud === 'object') {
      if (!importedProj.cloud.fileId && importedProj.projectDriveFileId) {
        importedProj.cloud.fileId = importedProj.projectDriveFileId;
      }
    } else {
      importedProj.cloud = importedProj.projectDriveFileId
        ? { provider: 'gdrive', fileId: importedProj.projectDriveFileId }
        : null;
    }
    store.projects.push(importedProj);
    store.activeProjectId = importedProj.id;
    selectedFeatureRef = null;
    selectedVertex = null;
    selectedElementId = importedProj.layoutElements && importedProj.layoutElements[0] ? importedProj.layoutElements[0].id : null;
    mapView = { tx: 60, ty: 50, k: 1 };
    saveStore();
    renderProjectDropdown();
    renderMapPage();
    markLayoutDirty();
    showStatus(`Imported project "${importedProj.name}"`, false);
    return;
  }

  // Extract GeoJSON / FeatureCollection features
  let rawList = [];
  if (Array.isArray(data.features)) {
    rawList = data.features;
  } else if (Array.isArray(data)) {
    rawList = data;
  } else if (data.type === 'Feature' && data.geometry) {
    rawList = [data];
  }

  const importZone = store.utmZone === 48 ? 48 : 47;
  const features = importOpts.preNormalized
    ? rawList.filter((f) => f && f.geometry)
    : rawList
        .map((f, idx) => {
          const mp = normalizeGeometry(f.geometry || f, importZone);
          if (!mp) return null;
          const props = { ...(f.properties || {}) };
          if (!props.uid) props.uid = `feat_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
          props.deleted = Boolean(props.deleted);
          return {
            type: 'Feature',
            properties: props,
            geometry: mp
          };
        })
        .filter(Boolean);

  if (!features.length) {
    showStatus(`No Point, Line, or Polygon features found in "${filename}"`, true);
    return;
  }

  // Group features by geometry kind so mixed GeoJSON cleanly becomes typed layers
  const byKind = { polygon: [], line: [], point: [] };
  features.forEach((f) => {
    const k = window.TGISGeo.geomKindOf(f.geometry);
    byKind[k].push(f);
  });
  const nonEmptyKinds = Object.keys(byKind).filter((k) => byKind[k].length > 0);
  const cleanName = (data.name || filename || 'New Layer').replace(/\.(geo)?json$/i, '');
  const prevActive = projData.activeLayerId;
  let firstAdded = null;

  nonEmptyKinds.forEach((kind) => {
    const subFeats = byKind[kind];
    const color = CATEGORY_PALETTE[projData.layers.length % CATEGORY_PALETTE.length];
    const suffix = nonEmptyKinds.length > 1 ? ` (${kind})` : '';
    const newLayer = createDefaultLayer(cleanName + suffix, subFeats, {
      geometryType: kind,
      fillColor: color,
      fillOpacity: kind === 'point' ? 0.85 : 0.35,
      strokeColor: kind === 'point' ? '#ffffff' : color,
      strokeWidth: kind === 'line' ? 2.4 : 1.8
    });
    const keys = getLayerPropertyKeys(newLayer);
    if (keys.length) newLayer.labels.field = keys[0];
    if (!importOpts.skipUndo) {
      pushUndo({ kind: 'layer-add', layerId: newLayer.id, prevActiveLayerId: prevActive });
    }
    projData.layers.unshift(newLayer);
    if (!firstAdded) firstAdded = newLayer;
  });

  projData.activeLayerId = firstAdded.id;
  selectedFeatureRef = null;
  selectedFeatureRefs = [];
  selectedVertex = null;
  mapView = { tx: 60, ty: 50, k: 1 };

  saveStore();
  renderMapPage();
  markLayoutDirty();
  showStatus(`Added "${cleanName}" (${features.length} features, UTM ${importZone}N)`, false);
}

// =====================================================================
// NAVIGATION & EVENT WIRING

// =====================================================================
// GOOGLE DRIVE LINK PARSER & IMPORT HELPER (IPAD & DESKTOP)
// =====================================================================
function extractGoogleDriveFileId(urlStr) {
  const s = String(urlStr || '').trim();
  if (!s) return null;
  const m1 = s.match(/\/d\/([a-zA-Z0-9_-]{15,})/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{15,})/);
  if (m2) return m2[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
  return null;
}

async function importFromGoogleDriveUrl() {
  const urlInp = document.getElementById('gdrive-url-input');
  const nameInp = document.getElementById('gdrive-layer-name');
  const statusEl = document.getElementById('gdrive-modal-status');
  const fetchBtn = document.getElementById('btn-gdrive-fetch');

  const rawUrl = (urlInp.value || '').trim();
  if (!rawUrl) {
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = 'Paste a Google Drive link or JSON URL first.';
    return;
  }

  const fileId = extractGoogleDriveFileId(rawUrl);
  const candidates = fileId
    ? [
        `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`,
        `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`
      ]
    : [rawUrl];

  fetchBtn.disabled = true;
  statusEl.style.color = 'var(--accent)';
  statusEl.textContent = 'Step 1/2: Downloading from Google Drive…';
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('drive-url-import') : 0;

  let parsedJson = null;
  let gpkgBuf = null;
  let lastErr = null;
  try {
    for (const targetUrl of candidates) {
      try {
        const resp = await fetch(targetUrl, { mode: 'cors', credentials: 'omit' });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const buf = await resp.arrayBuffer();
        statusEl.textContent = 'Step 2/2: Parsing data…';
        await new Promise((r) => setTimeout(r, 16));
        const head = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
        const headStr = String.fromCharCode(...head);
        if (headStr.startsWith('SQLite format 3')) {
          gpkgBuf = buf;
          break;
        }
        const text = new TextDecoder('utf-8').decode(buf);
        if (text.trim().startsWith('<')) {
          throw new Error('Google Drive returned an access page. Set sharing to "Anyone with the link" or use Option 1.');
        }
        parsedJson = JSON.parse(text);
        break;
      } catch (err) {
        lastErr = err;
      }
    }
  } finally {
    fetchBtn.disabled = false;
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }

  if (!parsedJson && !gpkgBuf) {
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = `Fetch failed: ${lastErr ? lastErr.message : 'Unknown error'} — try Option 1 (Choose File) above.`;
    return;
  }

  if (gpkgBuf) {
    const customName = (nameInp.value || '').trim() || (fileId ? `Drive_${fileId.slice(0, 6)}.gpkg` : 'Drive_Project.gpkg');
    await importGpkgArrayBuffer(gpkgBuf, customName);
  } else {
    const customName = (nameInp.value || '').trim() || (fileId ? `Drive_${fileId.slice(0, 6)}.json` : 'Drive_Layer.json');
    importJsonFileObject(parsedJson, customName);
  }
  urlInp.value = '';
  nameInp.value = '';
  statusEl.textContent = '';
  document.getElementById('gdrive-modal').classList.add('hidden');
}


const REPO_PRESET_MAP = {
  province: { path: './province.json', count: 77 },
  index_l7018: { path: './index_l7018.json', count: 830 }
};

function detectUnmodifiedPresetPath(lyr) {
  if (!lyr || lyr._repoPresetDirty) return '';
  const allFeats = Array.isArray(lyr.features) ? lyr.features : [];
  const live = liveFeatures(lyr);
  // If any feature was soft-deleted or had a label moved, never strip its features
  if (live.length !== allFeats.length) return '';
  if (live.some((f) => f && f.properties && (f.properties._lbl_lon !== undefined || f.properties._lbl_lat !== undefined))) {
    return '';
  }
  if (lyr._repoPreset && lyr._repoPreset.path) {
    if (live.length !== lyr._repoPreset.count) return '';
    const loadedMs = Number(lyr._repoPreset.loadedAt) || 0;
    const edited = live.some((f) => {
      const u = f.properties && f.properties.updated ? Date.parse(f.properties.updated) : 0;
      if (!isFinite(u) || u <= 0) return false;
      // If loadedAt is missing (legacy IDB snapshot), treat any explicit updated timestamp as edited
      return loadedMs > 0 ? (u > loadedMs + 2500) : true;
    });
    return edited ? '' : lyr._repoPreset.path;
  }
  const key = String(lyr.name || '').trim().toLowerCase();
  const preset = REPO_PRESET_MAP[key];
  if (preset && live.length === preset.count && !lyr.cloud) {
    const hasUpdated = live.some((f) => f && f.properties && f.properties.updated);
    if (hasUpdated) return '';
    return preset.path;
  }
  return '';
}

function buildSmartCloudProjectJson(projData, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  let strippedRefs = 0;
  const lightLayers = (projData.layers || []).map((lyr) => {
    const cleanLyr = { ...lyr };
    delete cleanLyr._cloudRemoteNewer;
    const refPath = detectUnmodifiedPresetPath(lyr);
    if (refPath) {
      strippedRefs++;
      return {
        ...cleanLyr,
        features: [],
        _repoPresetRef: refPath
      };
    }
    return cleanLyr;
  });
  const projSnap = {
    ...projData,
    layers: lightLayers
  };
  delete projSnap._cloudRemoteNewer;
  if (o.stripProjectCloudLink) {
    projSnap.projectDriveFileId = '';
    projSnap.cloud = null;
  }
  const payload = {
    type: 'GISReportStudioProject',
    version: 1,
    smartRef: strippedRefs > 0,
    exportedAt: new Date().toISOString(),
    project: projSnap
  };
  return { json: JSON.stringify(payload), strippedRefs };
}

async function rehydrateSmartProjectPayload(parsed) {
  if (!parsed || parsed.type !== 'GISReportStudioProject' || !parsed.project || !Array.isArray(parsed.project.layers)) {
    return parsed;
  }
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('project-rehydrate') : 0;
  try {
    for (const lyr of parsed.project.layers) {
      if (lyr && lyr._repoPresetRef && (!Array.isArray(lyr.features) || !lyr.features.length)) {
        try {
          const resp = await fetch(lyr._repoPresetRef, { cache: 'force-cache' });
          if (resp.ok) {
            const rawJson = await resp.json();
            const rawFeats = Array.isArray(rawJson.features) ? rawJson.features : [];
            const nowIso = new Date().toISOString();
            const restored = [];
            rawFeats.forEach((f, idx) => {
              if (!f || !f.geometry) return;
              const norm = normalizeGeometry(f.geometry, store.utmZone);
              if (!norm) return;
              restored.push({
                type: 'Feature',
                properties: {
                  uid: (f.properties && f.properties.uid) || `pre_${Date.now().toString(36)}_${idx}`,
                  deleted: false,
                  updated: nowIso,
                  ...(f.properties || {})
                },
                geometry: norm
              });
            });
            lyr.features = restored;
            lyr._repoPreset = { path: lyr._repoPresetRef, count: restored.length, loadedAt: Date.now() };
            delete lyr._repoPresetRef;
          }
        } catch (_) {}
      }
    }
    return parsed;
  } finally {
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
}

async function fetchRepoPresetLayer(relPath, fallbackName, silentIfMissing) {
  try {
    if (!silentIfMissing) showStatus(`Loading ${fallbackName} from repository...`, false);
    const cachedFeats = await loadPresetFeaturesCached(relPath, store.utmZone || 47);
    const clonedFeats = cachedFeats.map((f) => ({
      type: 'Feature',
      properties: { ...f.properties },
      geometry: f.geometry
    }));
    importJsonFileObject(
      { type: 'FeatureCollection', features: clonedFeats },
      fallbackName,
      { preNormalized: true, skipUndo: Boolean(silentIfMissing) }
    );
    const proj = currentProject();
    const newest = proj && proj.layers && proj.layers[0];
    if (newest) {
      newest._repoPreset = { path: relPath, count: liveFeatures(newest).length, loadedAt: Date.now() };
      saveStore();
    }
    return true;
  } catch (err) {
    if (!silentIfMissing) {
      showStatus(`Failed to load "${fallbackName}": ${err.message}`, true);
    }
    return false;
  }
}

async function autoLoadGithubReferenceLayersIfNeeded() {
  const proj = currentProject();
  const existingNames = new Set((proj.layers || []).map((l) => String(l.name || '').toLowerCase()));
  const presets = [
    { path: './index_l7018.json', name: 'index_l7018.json', key: 'index_l7018' },
    { path: './province.json', name: 'province.json', key: 'province' }
  ];
  for (const p of presets) {
    if (!existingNames.has(p.key)) {
      await fetchRepoPresetLayer(p.path, p.name, true);
    }
  }
}
