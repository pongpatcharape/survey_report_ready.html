/* ============================================================================
 * TGIS PC Desktop Catalog Panel & New GeoPackage Controller
 * (js/app/desktop-catalog.js)
 *
 * Strictly active ONLY on Electron PC Desktop (.exe) where
 * window.TGISPlatform.isDesktopApp() === true.
 * Completely inert on iPad Safari, tablets, and web browsers.
 * ============================================================================ */
(function initDesktopCatalog(global) {
  'use strict';

  if (!global.TGISPlatform || typeof global.TGISPlatform.isDesktopApp !== 'function' || !global.TGISPlatform.isDesktopApp()) {
    return;
  }
  const catalogApi = typeof global.TGISPlatform.getDesktopCatalogApi === 'function'
    ? global.TGISPlatform.getDesktopCatalogApi()
    : null;
  if (!catalogApi) return;

  const TAB_STORE_KEY = 'tgis_right_dock_tab_v1';

  const state = {
    activeTab: 'inspector',
    folders: [],              // [{ path, name, exists }]
    expanded: new Set(),      // expanded dir paths & gpkg file paths
    loading: new Set(),       // currently loading paths
    dirCache: new Map(),      // dirPath -> { folders, files, error }
    gpkgCache: new Map(),     // filePath -> { layers, error }
    importingKey: null,       // `${filePath}::${tableName}` while importing
    searchQuery: '',
    gpkgOnly: false,
    selectedKey: '',
    newGpkgDefaultDir: ''
  };

  function escHtml(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normKey(p) {
    return String(p || '').replace(/\//g, '\\').toLowerCase();
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function geomSvgIcon(rawType) {
    const t = String(rawType || '').toUpperCase();
    if (t.includes('POINT')) {
      return '<svg class="cat-node-ico is-point" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor" fill-opacity="0.28"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/></svg>';
    }
    if (t.includes('LINE')) {
      return '<svg class="cat-node-ico is-line" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2.2,12 6.2,6.2 10.2,9.5 13.8,3.8"/></svg>';
    }
    return '<svg class="cat-node-ico is-poly" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><polygon points="3,4.2 12.6,3 13.5,11.6 7.4,13.2 2.4,10.2" fill="currentColor" fill-opacity="0.18"/></svg>';
  }

  const ICONS = {
    chevron: '<svg class="cat-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>',
    folderRoot: '<svg class="cat-node-ico is-folder-root" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2a1.2 1.2 0 0 1 1.2-1.2h3.2l1.3 1.5h5.5a1.2 1.2 0 0 1 1.2 1.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2V4.2Z" fill="currentColor" fill-opacity="0.14"/></svg>',
    folder: '<svg class="cat-node-ico is-folder" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 4.2a1.2 1.2 0 0 1 1.2-1.2h3.1l1.2 1.4h5.7a1.2 1.2 0 0 1 1.2 1.2v6.2a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2V4.2Z" fill="currentColor" fill-opacity="0.1"/></svg>',
    gpkg: '<svg class="cat-node-ico is-gpkg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="3.8" rx="5.2" ry="2" fill="currentColor" fill-opacity="0.16"/><path d="M2.8 3.8v8.4c0 1.1 2.33 2 5.2 2s5.2-.9 5.2-2V3.8"/><path d="M2.8 8c0 1.1 2.33 2 5.2 2s5.2-.9 5.2-2"/></svg>',
    gisFile: '<svg class="cat-node-ico is-gis" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2h5.2L12.8 5.6V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z"/><path d="M9 2v3.8h3.8"/></svg>',
    plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 3.2v9.6"/><path d="M3.2 8h9.6"/></svg>'
  };

  // ==========================================================================
  // Right Dock Tab Switching (Inspector | Catalog)
  // ==========================================================================
  function setRightDockTab(tabName, opts) {
    const next = tabName === 'catalog' ? 'catalog' : 'inspector';
    state.activeTab = next;

    const btnInsp = document.getElementById('btn-right-tab-inspector');
    const btnCat = document.getElementById('btn-right-tab-catalog');
    const paneInsp = document.getElementById('right-pane-inspector');
    const paneCat = document.getElementById('right-pane-catalog');
    const railCat = document.getElementById('btn-rail-catalog');

    if (btnInsp) {
      btnInsp.classList.toggle('active', next === 'inspector');
      btnInsp.setAttribute('aria-selected', String(next === 'inspector'));
    }
    if (btnCat) {
      btnCat.classList.toggle('active', next === 'catalog');
      btnCat.setAttribute('aria-selected', String(next === 'catalog'));
    }
    if (paneInsp) paneInsp.classList.toggle('hidden', next !== 'inspector');
    if (paneCat) paneCat.classList.toggle('hidden', next !== 'catalog');
    if (railCat) railCat.classList.toggle('active', next === 'catalog');

    if (!opts || opts.persist !== false) {
      try { localStorage.setItem(TAB_STORE_KEY, next); } catch (_) {}
    }
    if (next === 'catalog' && !state.folders.length) {
      loadConnectedFolders();
    }
  }

  // ==========================================================================
  // Catalog Data Loading (Lazy Directory & Read-Only GPKG Metadata)
  // ==========================================================================
  async function loadConnectedFolders() {
    try {
      const res = await catalogApi.getFolders();
      state.folders = (res && res.ok && Array.isArray(res.folders)) ? res.folders : [];
      // Auto-expand first folder if only 1 connected folder and nothing expanded yet
      if (state.folders.length === 1 && state.expanded.size === 0 && state.folders[0].exists) {
        const firstPath = state.folders[0].path;
        state.expanded.add(firstPath);
        await ensureDirLoaded(firstPath, false);
      }
      renderTree();
    } catch (err) {
      console.warn('[TGIS Catalog] loadConnectedFolders error:', err);
      renderTree();
    }
  }

  async function ensureDirLoaded(dirPath, force) {
    if (!dirPath) return null;
    const cached = state.dirCache.get(dirPath);
    if (!force && cached && !cached.error) return cached;
    if (state.loading.has(dirPath)) return null;
    state.loading.add(dirPath);
    renderTree();
    try {
      const res = await catalogApi.listDir(dirPath);
      if (res && res.ok) {
        const entry = { folders: res.folders || [], files: res.files || [], error: null };
        state.dirCache.set(dirPath, entry);
        return entry;
      }
      const errEntry = { folders: [], files: [], error: (res && res.error) || 'Failed to read folder' };
      state.dirCache.set(dirPath, errEntry);
      return errEntry;
    } catch (err) {
      const errEntry = { folders: [], files: [], error: err && err.message ? err.message : String(err) };
      state.dirCache.set(dirPath, errEntry);
      return errEntry;
    } finally {
      state.loading.delete(dirPath);
      renderTree();
    }
  }

  async function ensureGpkgInspected(filePath, force) {
    if (!filePath) return null;
    const cached = state.gpkgCache.get(filePath);
    if (!force && cached && !cached.error) return cached;
    if (state.loading.has(filePath)) return null;
    state.loading.add(filePath);
    renderTree();
    try {
      const res = await catalogApi.inspectGpkg(filePath);
      if (res && res.ok) {
        const entry = { layers: res.layers || [], error: null };
        state.gpkgCache.set(filePath, entry);
        return entry;
      }
      const errEntry = { layers: [], error: (res && res.error) || 'Failed to read GeoPackage' };
      state.gpkgCache.set(filePath, errEntry);
      return errEntry;
    } catch (err) {
      const errEntry = { layers: [], error: err && err.message ? err.message : String(err) };
      state.gpkgCache.set(filePath, errEntry);
      return errEntry;
    } finally {
      state.loading.delete(filePath);
      renderTree();
    }
  }

  async function toggleFolderNode(dirPath) {
    if (!dirPath) return;
    if (state.expanded.has(dirPath)) {
      state.expanded.delete(dirPath);
      renderTree();
      return;
    }
    state.expanded.add(dirPath);
    renderTree();
    await ensureDirLoaded(dirPath, false);
  }

  async function toggleGpkgNode(filePath) {
    if (!filePath) return;
    if (state.expanded.has(filePath)) {
      state.expanded.delete(filePath);
      renderTree();
      return;
    }
    state.expanded.add(filePath);
    renderTree();
    await ensureGpkgInspected(filePath, false);
  }

  async function refreshAllCatalog() {
    state.dirCache.clear();
    state.gpkgCache.clear();
    const res = await catalogApi.getFolders();
    state.folders = (res && res.ok && Array.isArray(res.folders)) ? res.folders : [];
    const expandedList = Array.from(state.expanded);
    renderTree();
    for (const p of expandedList) {
      if (p.toLowerCase().endsWith('.gpkg')) {
        await ensureGpkgInspected(p, true);
      } else {
        await ensureDirLoaded(p, true);
      }
    }
    renderTree();
  }

  async function refreshSingleDir(dirPath) {
    state.dirCache.delete(dirPath);
    if (!state.expanded.has(dirPath)) state.expanded.add(dirPath);
    await ensureDirLoaded(dirPath, true);
  }

  async function refreshSingleGpkg(filePath) {
    state.gpkgCache.delete(filePath);
    if (!state.expanded.has(filePath)) state.expanded.add(filePath);
    await ensureGpkgInspected(filePath, true);
  }

  // Called automatically after Save/Export/Create .gpkg so connected folders update immediately
  function notifySavedFile(savedFilePath) {
    if (!savedFilePath || typeof savedFilePath !== 'string') return;
    const savedNorm = normKey(savedFilePath);
    const parentDir = savedFilePath.replace(/[\\/][^\\/]+$/, '');
    const parentNorm = normKey(parentDir);

    // Refresh any cached directory that matches parentDir
    for (const cachedDir of Array.from(state.dirCache.keys())) {
      if (normKey(cachedDir) === parentNorm) {
        state.dirCache.delete(cachedDir);
        if (state.expanded.has(cachedDir)) {
          ensureDirLoaded(cachedDir, true);
        }
      }
    }
    // Refresh cached GPKG metadata if the saved file itself was expanded
    for (const cachedGpkg of Array.from(state.gpkgCache.keys())) {
      if (normKey(cachedGpkg) === savedNorm) {
        state.gpkgCache.delete(cachedGpkg);
        if (state.expanded.has(cachedGpkg)) {
          ensureGpkgInspected(cachedGpkg, true);
        }
      }
    }
  }

  // ==========================================================================
  // Add-to-Map Actions (Single GPKG Layer Read-Only / Full GIS File)
  // ==========================================================================
  async function addGpkgLayerToMap(filePath, tableName) {
    const key = `${filePath}::${tableName}`;
    if (state.importingKey === key) return;
    state.importingKey = key;
    renderTree();
    try {
      const payload = await catalogApi.readGpkgLayer(filePath, tableName);
      if (!payload || !payload.ok) {
        if (typeof global.showStatus === 'function') {
          global.showStatus((payload && payload.error) || `Failed to read layer "${tableName}"`, true);
        }
        return;
      }
      if (typeof global.importGpkgSingleLayerPayload === 'function') {
        global.importGpkgSingleLayerPayload(payload, { zoom: true });
      }
    } catch (err) {
      if (typeof global.showStatus === 'function') {
        global.showStatus(`Failed to import layer: ${err.message}`, true);
      }
    } finally {
      state.importingKey = null;
      renderTree();
    }
  }

  async function addAllGpkgLayersToMap(filePath) {
    const key = `file::${filePath}`;
    if (state.importingKey === key) return;
    state.importingKey = key;
    renderTree();
    try {
      const meta = await ensureGpkgInspected(filePath, false);
      const layers = meta && Array.isArray(meta.layers) ? meta.layers : [];
      if (!layers.length) {
        if (typeof global.showStatus === 'function') {
          global.showStatus('No vector layers found in this GeoPackage', true);
        }
        return;
      }
      const added = [];
      for (let i = 0; i < layers.length; i++) {
        const tbl = layers[i].tableName;
        if (!tbl) continue;
        const payload = await catalogApi.readGpkgLayer(filePath, tbl);
        if (payload && payload.ok && typeof global.importGpkgSingleLayerPayload === 'function') {
          const lyr = global.importGpkgSingleLayerPayload(payload, { zoom: false });
          if (lyr) added.push(lyr);
        }
      }
      if (added.length) {
        if (typeof global.zoomToLayers === 'function' && typeof global.currentProject === 'function') {
          try { global.zoomToLayers(global.currentProject(), added); } catch (_) {}
        }
        if (typeof global.showStatus === 'function') {
          const fname = filePath.split(/[\\/]/).pop() || filePath;
          global.showStatus(`Added ${added.length} layer(s) from "${fname}" (linked to .gpkg)`, false);
        }
      }
    } catch (err) {
      if (typeof global.showStatus === 'function') {
        global.showStatus(`Failed to import .gpkg layers: ${err.message}`, true);
      }
    } finally {
      state.importingKey = null;
      renderTree();
    }
  }

  async function addGisFileToMap(filePath) {
    const key = `file::${filePath}`;
    if (state.importingKey === key) return;
    state.importingKey = key;
    renderTree();
    try {
      const res = await catalogApi.readGisFile(filePath);
      if (!res || !res.ok || !Array.isArray(res.files) || !res.files.length) {
        if (typeof global.showStatus === 'function') {
          global.showStatus((res && res.error) || 'Failed to open GIS file', true);
        }
        return;
      }
      const files = res.files.map((item) => {
        const bytes = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
        return new File([bytes], item.name || 'imported.geojson', {
          type: item.mimeType || 'application/octet-stream'
        });
      });
      global.TGISPlatform.dispatchExternalFiles(files);
    } catch (err) {
      if (typeof global.showStatus === 'function') {
        global.showStatus(`Failed to open file: ${err.message}`, true);
      }
    } finally {
      state.importingKey = null;
      renderTree();
    }
  }

  function showLayerInfoDialog(filePath, tableName) {
    const cached = state.gpkgCache.get(filePath);
    const layer = cached && Array.isArray(cached.layers)
      ? cached.layers.find((l) => l.tableName === tableName)
      : null;
    if (!layer) return;

    const existing = document.getElementById('tgis-cat-info-modal');
    if (existing) existing.remove();

    const srsText = layer.srsId
      ? `${layer.organization || 'EPSG'}:${layer.orgCoordsysId || layer.srsId}${layer.srsName ? ` (${layer.srsName})` : ''}`
      : 'Unknown';
    const extentText = (layer.minX !== null && layer.maxX !== null)
      ? `${layer.minX.toFixed(5)}, ${layer.minY.toFixed(5)} → ${layer.maxX.toFixed(5)}, ${layer.maxY.toFixed(5)}`
      : 'Not specified (empty or uncomputed)';

    const backdrop = document.createElement('div');
    backdrop.id = 'tgis-cat-info-modal';
    backdrop.className = 'attr-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.innerHTML = `
      <div class="attr-modal-card" style="width:min(440px, 94vw);height:auto;">
        <div class="attr-modal-header">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;">
            ${geomSvgIcon(layer.geometryType)}
            <h2 class="card-title" style="margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(layer.displayName)}</h2>
          </div>
          <button type="button" class="touch-btn sm" data-close-info>Close</button>
        </div>
        <div class="attr-modal-body" style="padding:14px;display:flex;flex-direction:column;gap:8px;font-size:12.5px;">
          <div class="cat-info-row"><span class="cat-info-k">Table Name</span><code class="cat-info-v">${escHtml(layer.tableName)}</code></div>
          <div class="cat-info-row"><span class="cat-info-k">Geometry</span><span class="cat-info-v">${escHtml(layer.geometryType)} (<code>${escHtml(layer.geomColumn)}</code>)</span></div>
          <div class="cat-info-row"><span class="cat-info-k">CRS / SRID</span><span class="cat-info-v">${escHtml(srsText)}</span></div>
          <div class="cat-info-row"><span class="cat-info-k">Extent</span><span class="cat-info-v tabular-stat" style="font-size:11.5px;">${escHtml(extentText)}</span></div>
          <div class="cat-info-row"><span class="cat-info-k">Source File</span><span class="cat-info-v" style="word-break:break-all;font-size:11.5px;">${escHtml(filePath)}</span></div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
            <button type="button" class="touch-btn sm" data-close-info>Close</button>
            <button type="button" class="touch-btn sm active" data-add-info-layer>Add to Map</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();
    backdrop.querySelectorAll('[data-close-info]').forEach((b) => b.addEventListener('click', close));
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    const addBtn = backdrop.querySelector('[data-add-info-layer]');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        close();
        addGpkgLayerToMap(filePath, tableName);
      });
    }
  }

  // ==========================================================================
  // Tree Rendering
  // ==========================================================================
  function matchesFilter(text) {
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return true;
    return String(text || '').toLowerCase().includes(q);
  }

  function renderGpkgChildrenHtml(filePath, depth) {
    if (state.loading.has(filePath)) {
      return `<div class="cat-tree-msg" style="padding-left:${depth * 14 + 14}px;"><span class="cat-spinner"></span>Reading gpkg_contents…</div>`;
    }
    const cached = state.gpkgCache.get(filePath);
    if (!cached) return '';
    if (cached.error) {
      return `<div class="cat-tree-msg is-err" style="padding-left:${depth * 14 + 14}px;">${escHtml(cached.error)}</div>`;
    }
    const layers = cached.layers || [];
    const filtered = layers.filter((l) => matchesFilter(l.displayName) || matchesFilter(l.tableName));
    if (!filtered.length) {
      return `<div class="cat-tree-msg" style="padding-left:${depth * 14 + 14}px;">${layers.length ? 'No matching layers' : '(No feature layers)'}</div>`;
    }

    return filtered.map((layer) => {
      const impKey = `${filePath}::${layer.tableName}`;
      const isBusy = state.importingKey === impKey;
      const isSelected = state.selectedKey === impKey;
      const srsBadge = layer.srsId && layer.srsId !== 4326
        ? `<span class="cat-crs-pill is-proj" title="${escHtml(layer.srsName || `EPSG:${layer.srsId}`)}">${escHtml(layer.srsId)}</span>`
        : '';
      const tip = `${layer.displayName} (${layer.tableName} • ${layer.geometryType} • EPSG:${layer.srsId || '?'}) — Double-click to Add to Map`;
      return `
        <div class="cat-row is-layer${isSelected ? ' is-selected' : ''}${isBusy ? ' is-busy' : ''}"
             tabindex="0"
             style="padding-left:${depth * 14 + 12}px;"
             data-cat-kind="layer"
             data-cat-file="${escHtml(filePath)}"
             data-cat-table="${escHtml(layer.tableName)}"
             title="${escHtml(tip)}">
          <span class="cat-chev-spacer"></span>
          ${isBusy ? '<span class="cat-spinner"></span>' : geomSvgIcon(layer.geometryType)}
          <span class="cat-row-label">${escHtml(layer.displayName)}</span>
          ${srsBadge}
          <button type="button" class="cat-quick-add" data-cat-add-layer="1" title="Add to Map" aria-label="Add ${escHtml(layer.displayName)} to Map">${ICONS.plus}</button>
        </div>
      `;
    }).join('');
  }

  function renderDirChildrenHtml(dirPath, depth) {
    if (state.loading.has(dirPath)) {
      return `<div class="cat-tree-msg" style="padding-left:${depth * 14 + 14}px;"><span class="cat-spinner"></span>Scanning folder…</div>`;
    }
    const cached = state.dirCache.get(dirPath);
    if (!cached) return '';
    if (cached.error) {
      return `<div class="cat-tree-msg is-err" style="padding-left:${depth * 14 + 14}px;">${escHtml(cached.error)}</div>`;
    }

    const q = state.searchQuery.trim().toLowerCase();
    const parts = [];

    for (const sub of cached.folders || []) {
      const isExp = state.expanded.has(sub.path);
      const isSel = state.selectedKey === sub.path;
      const subMatches = !q || matchesFilter(sub.name) || isExp;
      if (!subMatches) continue;
      parts.push(`
        <div class="cat-row is-folder${isExp ? ' is-expanded' : ''}${isSel ? ' is-selected' : ''}"
             tabindex="0"
             style="padding-left:${depth * 14 + 6}px;"
             data-cat-kind="folder"
             data-cat-path="${escHtml(sub.path)}"
             title="${escHtml(sub.path)}">
          <span class="cat-chev-wrap">${ICONS.chevron}</span>
          ${ICONS.folder}
          <span class="cat-row-label">${escHtml(sub.name)}</span>
        </div>
      `);
      if (isExp) {
        parts.push(renderDirChildrenHtml(sub.path, depth + 1));
      }
    }

    for (const f of cached.files || []) {
      if (state.gpkgOnly && f.kind !== 'gpkg') continue;
      const isGpkg = f.kind === 'gpkg';
      const isExp = isGpkg && state.expanded.has(f.path);
      const isSel = state.selectedKey === f.path;
      const isBusy = state.importingKey === `file::${f.path}`;

      // When searching, keep expanded GPKGs visible so matching inner layers show up
      let gpkgLayerMatches = false;
      if (q && isGpkg && state.gpkgCache.has(f.path)) {
        const gCached = state.gpkgCache.get(f.path);
        gpkgLayerMatches = (gCached.layers || []).some((l) => matchesFilter(l.displayName) || matchesFilter(l.tableName));
      }
      if (q && !matchesFilter(f.name) && !gpkgLayerMatches) continue;

      const sizeTxt = formatBytes(f.size);
      if (isGpkg) {
        parts.push(`
          <div class="cat-row is-gpkg${isExp ? ' is-expanded' : ''}${isSel ? ' is-selected' : ''}"
               tabindex="0"
               style="padding-left:${depth * 14 + 6}px;"
               data-cat-kind="gpkg"
               data-cat-path="${escHtml(f.path)}"
               title="${escHtml(f.path)} (${sizeTxt}) — Click to browse layers">
            <span class="cat-chev-wrap">${ICONS.chevron}</span>
            ${ICONS.gpkg}
            <span class="cat-row-label">${escHtml(f.name)}</span>
            ${sizeTxt ? `<span class="cat-size-meta tabular-stat">${escHtml(sizeTxt)}</span>` : ''}
          </div>
        `);
        if (isExp) {
          parts.push(renderGpkgChildrenHtml(f.path, depth + 1));
        }
      } else {
        parts.push(`
          <div class="cat-row is-gis-file${isSel ? ' is-selected' : ''}${isBusy ? ' is-busy' : ''}"
               tabindex="0"
               style="padding-left:${depth * 14 + 6}px;"
               data-cat-kind="gis"
               data-cat-path="${escHtml(f.path)}"
               title="${escHtml(f.path)} (${sizeTxt}) — Double-click to Add to Map">
            <span class="cat-chev-spacer"></span>
            ${isBusy ? '<span class="cat-spinner"></span>' : ICONS.gisFile}
            <span class="cat-row-label">${escHtml(f.name)}</span>
            <button type="button" class="cat-quick-add" data-cat-add-gis="1" title="Add to Map" aria-label="Add ${escHtml(f.name)} to Map">${ICONS.plus}</button>
          </div>
        `);
      }
    }

    if (!parts.length) {
      const msg = state.gpkgOnly
        ? '(No .gpkg files)'
        : (q ? 'No matching files' : '(No GIS files)');
      return `<div class="cat-tree-msg" style="padding-left:${depth * 14 + 14}px;">${msg}</div>`;
    }
    return parts.join('');
  }

  function renderTree() {
    const root = document.getElementById('catalog-tree-root');
    if (!root) return;

    if (!state.folders.length) {
      root.innerHTML = `
        <div class="cat-empty-state">
          <div class="cat-empty-ico">${ICONS.folderRoot}</div>
          <div class="cat-empty-title">No folders connected</div>
          <button type="button" class="touch-btn sm active" id="btn-catalog-empty-add" style="margin-top:6px;">
            <span aria-hidden="true" class="ms-icon" style="font-size:15px;">create_new_folder</span>
            <span>Add Folder Connection</span>
          </button>
        </div>
      `;
      const emptyBtn = document.getElementById('btn-catalog-empty-add');
      if (emptyBtn) emptyBtn.addEventListener('click', handlePickFolder);
      return;
    }

    const html = state.folders.map((folder) => {
      const isExp = state.expanded.has(folder.path);
      const isSel = state.selectedKey === folder.path;
      const missingBadge = folder.exists ? '' : '<span class="cat-crs-pill is-warn" title="Folder not found on disk">Missing</span>';
      let chunk = `
        <div class="cat-row is-root${isExp ? ' is-expanded' : ''}${isSel ? ' is-selected' : ''}"
             tabindex="0"
             style="padding-left:4px;"
             data-cat-kind="root"
             data-cat-path="${escHtml(folder.path)}"
             title="${escHtml(folder.path)}">
          <span class="cat-chev-wrap">${ICONS.chevron}</span>
          ${ICONS.folderRoot}
          <span class="cat-row-label">${escHtml(folder.name)}</span>
          ${missingBadge}
        </div>
      `;
      if (isExp) {
        chunk += renderDirChildrenHtml(folder.path, 1);
      }
      return chunk;
    }).join('');

    const getRowKey = (el) => {
      if (!el) return '';
      return el.dataset.catKind === 'layer'
        ? `${el.dataset.catFile || ''}::${el.dataset.catTable || ''}`
        : (el.dataset.catPath || '');
    };
    const activeRowBefore = (document.activeElement && root.contains(document.activeElement))
      ? document.activeElement.closest('.cat-row')
      : null;
    const restoreKey = state.pendingFocusKey || (activeRowBefore ? getRowKey(activeRowBefore) : '');
    state.pendingFocusKey = '';

    const prevScrollTop = root.scrollTop;
    root.innerHTML = html;
    root.scrollTop = prevScrollTop;

    if (restoreKey) {
      const targetRow = Array.from(root.querySelectorAll('.cat-row')).find((r) => getRowKey(r) === restoreKey);
      if (targetRow) {
        try { targetRow.focus({ preventScroll: true }); } catch (_) {}
      }
    }
  }

  // ==========================================================================
  // Context Menu (Right-Click)
  // ==========================================================================
  function hideContextMenu() {
    const menu = document.getElementById('catalog-context-menu');
    if (menu) {
      menu.classList.add('hidden');
      menu.innerHTML = '';
    }
  }

  function showContextMenu(clientX, clientY, items) {
    const menu = document.getElementById('catalog-context-menu');
    if (!menu || !items || !items.length) return;

    menu.innerHTML = items.map((item, idx) => {
      if (item.sep) return '<div class="cat-ctx-sep"></div>';
      return `
        <button type="button" class="cat-ctx-item${item.danger ? ' is-danger' : ''}" data-ctx-idx="${idx}">
          <span>${escHtml(item.label)}</span>
          ${item.meta ? `<span class="cat-ctx-meta">${escHtml(item.meta)}</span>` : ''}
        </button>
      `;
    }).join('');

    menu.classList.remove('hidden');
    menu.style.left = '0px';
    menu.style.top = '0px';

    const rect = menu.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.min(clientX, maxX)}px`;
    menu.style.top = `${Math.min(clientY, maxY)}px`;

    menu.querySelectorAll('[data-ctx-idx]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const item = items[Number(btn.getAttribute('data-ctx-idx'))];
        hideContextMenu();
        if (item && typeof item.action === 'function') item.action();
      });
    });
  }

  // ==========================================================================
  // New GeoPackage (.gpkg) Modal
  // ==========================================================================
  async function openNewGpkgModal(defaultDir) {
    const modal = document.getElementById('new-gpkg-modal');
    if (!modal) return;

    let targetDir = defaultDir || '';
    if (!targetDir) {
      try {
        const res = await catalogApi.getLastGpkgDir();
        if (res && res.ok && res.dirPath) targetDir = res.dirPath;
      } catch (_) {}
    }
    state.newGpkgDefaultDir = targetDir;

    const dirHint = document.getElementById('new-gpkg-dir-hint');
    if (dirHint) {
      dirHint.textContent = targetDir ? `Folder: ${targetDir}` : '';
    }
    const statusEl = document.getElementById('new-gpkg-status');
    if (statusEl) statusEl.textContent = '';

    const fileInp = document.getElementById('new-gpkg-filename');
    const lyrInp = document.getElementById('new-gpkg-layername');
    if (fileInp && !fileInp.value.trim()) fileInp.value = 'New_GeoPackage.gpkg';
    if (lyrInp && !lyrInp.value.trim()) lyrInp.value = 'Survey_Area';

    modal.classList.remove('hidden');
    setTimeout(() => {
      if (fileInp) {
        fileInp.focus();
        fileInp.select();
      }
    }, 20);
  }

  async function handleCreateBlankGpkgSubmit() {
    const fileInp = document.getElementById('new-gpkg-filename');
    const lyrInp = document.getElementById('new-gpkg-layername');
    const geomSel = document.getElementById('new-gpkg-geomtype');
    const fieldsInp = document.getElementById('new-gpkg-fields');
    const addChk = document.getElementById('new-gpkg-add-to-map');
    const statusEl = document.getElementById('new-gpkg-status');
    const btn = document.getElementById('btn-new-gpkg-create');

    const filename = (fileInp && fileInp.value.trim()) || 'New_GeoPackage.gpkg';
    const layerName = (lyrInp && lyrInp.value.trim()) || 'New_Layer';
    const geometryType = (geomSel && geomSel.value) || 'polygon';
    const addToMap = Boolean(addChk && addChk.checked);

    const rawFieldNames = String((fieldsInp && fieldsInp.value) || 'name, note')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const fields = rawFieldNames.map((n) => ({ name: n, type: 'TEXT' }));

    if (btn) btn.disabled = true;
    if (statusEl) {
      statusEl.style.color = 'var(--accent)';
      statusEl.textContent = 'Creating GeoPackage (.gpkg)…';
    }
    try {
      const res = await global.createBlankGpkgDesktop({
        filename,
        layerName,
        geometryType,
        fields,
        addToMap,
        defaultDir: state.newGpkgDefaultDir || undefined
      });
      if (res && res.cancelled) {
        if (statusEl) {
          statusEl.style.color = 'var(--fg-muted)';
          statusEl.textContent = 'Cancelled';
        }
        return;
      }
      if (!res || !res.ok) {
        throw new Error((res && res.error) || 'Failed to create .gpkg file');
      }
      if (statusEl) {
        statusEl.style.color = 'var(--success)';
        statusEl.textContent = `Created: ${res.filePath || res.filename}`;
      }
      setTimeout(() => {
        const modal = document.getElementById('new-gpkg-modal');
        if (modal) modal.classList.add('hidden');
      }, 650);
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = 'Error: ' + err.message;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ==========================================================================
  // Save Active Layer Back / Save Into Existing GeoPackage (.gpkg)
  // ==========================================================================
  let saveIntoState = { filePath: '', existingTables: [] };

  function getActiveMapLayer() {
    try {
      if (typeof global.currentProject !== 'function') return null;
      const proj = global.currentProject();
      if (!proj || !Array.isArray(proj.layers) || !proj.layers.length) return null;
      return proj.layers.find((l) => l.id === proj.activeLayerId) || proj.layers[0] || null;
    } catch (_) {
      return null;
    }
  }

  function getLinkedGpkgLayers() {
    try {
      const proj = typeof global.currentProject === 'function' ? global.currentProject() : null;
      if (!proj || !Array.isArray(proj.layers)) return [];
      return proj.layers.filter((l) => l && l.localGpkgSource && l.localGpkgSource.filePath && l.localGpkgSource.tableName);
    } catch (_) {
      return [];
    }
  }

  function isGpkgLayerDirty(lyr) {
    return Boolean(typeof global.isLayerGpkgDirty === 'function' && global.isLayerGpkgDirty(lyr));
  }

  let gpkgSavingInFlight = false;

  function syncSaveGpkgBar() {
    const bar = document.getElementById('desktop-gpkg-save-bar');
    const lbl = document.getElementById('desktop-gpkg-save-label');
    const btn = document.getElementById('btn-desktop-save-gpkg-back');
    if (!bar || !lbl) return;

    const linked = getLinkedGpkgLayers();
    if (!linked.length) {
      bar.classList.add('hidden');
      bar.title = '';
      return;
    }

    const dirty = linked.filter((l) => isGpkgLayerDirty(l));
    const dirtyIds = new Set(dirty.map((l) => l.id));

    // Sync subtle dirty dot on layer rows without triggering a full sidebar re-render
    const listEl = document.getElementById('layers-panel-list');
    if (listEl) {
      listEl.querySelectorAll('[data-lyr-row]').forEach((rowEl) => {
        const lid = rowEl.getAttribute('data-lyr-row');
        const dot = rowEl.querySelector('.layer-gpkg-dot');
        if (dot) dot.classList.toggle('hidden', !dirtyIds.has(lid));
      });
    }

    if (dirty.length > 0) {
      lbl.textContent = `${dirty.length} / ${linked.length} .gpkg edited`;
      bar.classList.add('has-dirty');
      bar.title = `Edited: ${dirty.map((l) => l.name).join(', ')}`;
      if (btn && !gpkgSavingInFlight) {
        btn.textContent = `Save All (${dirty.length})`;
        btn.classList.remove('is-synced');
      }
    } else {
      lbl.textContent = `${linked.length} .gpkg synced`;
      bar.classList.remove('has-dirty');
      bar.title = 'All linked .gpkg layers are synced';
      if (btn && !gpkgSavingInFlight) {
        btn.textContent = 'Save All';
        btn.classList.add('is-synced');
      }
    }
    bar.classList.remove('hidden');
  }

  function confirmCrsOverwriteDialog(info) {
    return new Promise((resolve) => {
      const existing = document.getElementById('tgis-gpkg-crs-confirm');
      if (existing) existing.remove();

      const backdrop = document.createElement('div');
      backdrop.id = 'tgis-gpkg-crs-confirm';
      backdrop.className = 'attr-modal-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      const srsLabel = `EPSG:${info.existingSrsId}${info.existingSrsName ? ` (${info.existingSrsName})` : ''}`;
      backdrop.innerHTML = `
        <div class="attr-modal-card" style="width:min(440px, 94vw);height:auto;">
          <div class="attr-modal-header">
            <h2 class="card-title" style="margin:0;color:var(--ui-warning);">Confirm CRS Conversion</h2>
            <button type="button" class="touch-btn sm" data-crs-cancel>Close</button>
          </div>
          <div class="attr-modal-body" style="padding:14px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;line-height:1.5;">
            <div>
              Table <code>${escHtml(info.tableName)}</code> uses <strong>${escHtml(srsLabel)}</strong>.
              TGIS stores and edits geometry in <strong>WGS 84 (EPSG:4326)</strong>.
            </div>
            <div style="color:var(--fg-muted);font-size:12px;">
              Confirming will overwrite this table as <strong>EPSG:4326</strong> (a backup is saved to AppData first).
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
              <button type="button" class="touch-btn sm" data-crs-cancel>Cancel</button>
              <button type="button" class="touch-btn sm active" data-crs-ok>Save as EPSG:4326</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        backdrop.remove();
        resolve(val);
      };
      backdrop.querySelectorAll('[data-crs-cancel]').forEach((b) => b.addEventListener('click', () => finish(false)));
      const okBtn = backdrop.querySelector('[data-crs-ok]');
      if (okBtn) okBtn.addEventListener('click', () => finish(true));
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) finish(false); });
    });
  }

  async function saveSingleLayerBackToSourceGpkg(targetLayer) {
    const lyr = targetLayer || getActiveMapLayer();
    if (!lyr || !lyr.localGpkgSource || !lyr.localGpkgSource.filePath) {
      if (typeof global.showStatus === 'function') {
        global.showStatus('Layer is not linked to a .gpkg file', true);
      }
      return { ok: false };
    }
    if (gpkgSavingInFlight) return { ok: false };
    gpkgSavingInFlight = true;
    try {
      let res = await global.saveLayerToLocalGpkgDesktop(lyr, {});
      if (res && res.needsCrsConfirm) {
        const confirmed = await confirmCrsOverwriteDialog(res);
        if (!confirmed) {
          if (typeof global.showStatus === 'function') global.showStatus('Cancelled .gpkg save', false);
          return { ok: false, cancelled: true };
        }
        res = await global.saveLayerToLocalGpkgDesktop(lyr, { allowCrsChange: true });
      }
      return res || { ok: false };
    } catch (err) {
      if (typeof global.showStatus === 'function') {
        global.showStatus(`Failed to save .gpkg: ${err && err.message ? err.message : err}`, true);
      }
      return { ok: false };
    } finally {
      gpkgSavingInFlight = false;
      syncSaveGpkgBar();
    }
  }

  async function saveAllDirtyGpkgLayers() {
    if (gpkgSavingInFlight) return;
    const linked = getLinkedGpkgLayers();
    if (!linked.length) return;
    const dirty = linked.filter((l) => isGpkgLayerDirty(l));
    if (!dirty.length) {
      if (typeof global.showStatus === 'function') {
        global.showStatus('All .gpkg layers synced', false);
      }
      syncSaveGpkgBar();
      return;
    }

    const btn = document.getElementById('btn-desktop-save-gpkg-back');
    gpkgSavingInFlight = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Saving…';
    }

    let okCount = 0;
    let failCount = 0;
    try {
      for (let i = 0; i < dirty.length; i++) {
        const lyr = dirty[i];
        try {
          let res = await global.saveLayerToLocalGpkgDesktop(lyr, {});
          if (res && res.needsCrsConfirm) {
            const confirmed = await confirmCrsOverwriteDialog(res);
            if (!confirmed) continue;
            res = await global.saveLayerToLocalGpkgDesktop(lyr, { allowCrsChange: true });
          }
          if (res && res.ok) okCount += 1;
          else failCount += 1;
        } catch (_) {
          failCount += 1;
        }
      }
    } finally {
      gpkgSavingInFlight = false;
      if (btn) {
        btn.disabled = false;
        if (okCount > 0 && failCount === 0) {
          btn.textContent = 'Saved ✓';
          btn.style.background = 'var(--ui-success)';
          setTimeout(() => {
            btn.style.background = '';
            syncSaveGpkgBar();
          }, 1400);
        } else {
          btn.style.background = '';
          syncSaveGpkgBar();
        }
      } else {
        syncSaveGpkgBar();
      }
      if (okCount > 0 && typeof global.showStatus === 'function') {
        global.showStatus(
          failCount > 0
            ? `Saved ${okCount} .gpkg layer(s), ${failCount} failed`
            : `Saved ${okCount} .gpkg layer(s)`,
          failCount > 0
        );
      }
    }
  }

  function updateSaveIntoModeBadge() {
    const tblInp = document.getElementById('save-to-gpkg-table');
    const badgeEl = document.getElementById('save-to-gpkg-mode-badge');
    const confirmBtn = document.getElementById('btn-save-to-gpkg-confirm');
    if (!tblInp || !badgeEl) return;

    const val = tblInp.value.trim();
    if (!val) {
      badgeEl.style.color = 'var(--danger)';
      badgeEl.textContent = 'Enter a table name';
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }
    if (/^(gpkg_|sqlite_)/i.test(val)) {
      badgeEl.style.color = 'var(--danger)';
      badgeEl.textContent = 'Table name cannot start with gpkg_ or sqlite_';
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }
    if (confirmBtn) confirmBtn.disabled = false;

    const existing = saveIntoState.existingTables.find((t) => t.tableName.toLowerCase() === val.toLowerCase());
    if (existing) {
      badgeEl.style.color = 'var(--ui-warning)';
      badgeEl.textContent = `Overwrite: replaces table "${existing.tableName}" (other tables untouched)`;
    } else {
      badgeEl.style.color = 'var(--ui-success)';
      badgeEl.textContent = `Append: creates new table "${val}"`;
    }
  }

  async function openSaveIntoGpkgModal(filePath, presetTableName) {
    const active = getActiveMapLayer();
    if (!active) {
      if (typeof global.showStatus === 'function') {
        global.showStatus('No active layer in current project', true);
      }
      return;
    }
    const modal = document.getElementById('save-to-gpkg-modal');
    if (!modal) return;

    const inspected = await ensureGpkgInspected(filePath, true);
    const existingTables = (inspected && Array.isArray(inspected.layers)) ? inspected.layers : [];
    saveIntoState = { filePath, existingTables };

    const srcEl = document.getElementById('save-to-gpkg-src-layer');
    const fileEl = document.getElementById('save-to-gpkg-file');
    const tblInp = document.getElementById('save-to-gpkg-table');
    const statusEl = document.getElementById('save-to-gpkg-status');

    const count = typeof global.liveFeatures === 'function' ? global.liveFeatures(active).length : (active.features ? active.features.length : 0);
    if (srcEl) srcEl.textContent = `${active.name} (${count} features)`;
    if (fileEl) fileEl.textContent = filePath;
    if (statusEl) statusEl.textContent = '';

    const defaultTable = presetTableName
      || (active.localGpkgSource && normKey(active.localGpkgSource.filePath) === normKey(filePath) && active.localGpkgSource.tableName)
      || (global.TGISIO && typeof global.TGISIO.sanitizeGpkgIdent === 'function'
        ? global.TGISIO.sanitizeGpkgIdent(active.name, new Set(), 'layer')
        : active.name.replace(/\s+/g, '_'));

    if (tblInp) tblInp.value = defaultTable;
    updateSaveIntoModeBadge();

    modal.classList.remove('hidden');
    setTimeout(() => {
      if (tblInp) {
        tblInp.focus();
        tblInp.select();
      }
    }, 20);
  }

  async function handleSaveIntoGpkgConfirm() {
    const active = getActiveMapLayer();
    const modal = document.getElementById('save-to-gpkg-modal');
    const tblInp = document.getElementById('save-to-gpkg-table');
    const statusEl = document.getElementById('save-to-gpkg-status');
    const btn = document.getElementById('btn-save-to-gpkg-confirm');
    if (!active || !saveIntoState.filePath || !tblInp) return;

    const rawInput = tblInp.value.trim();
    if (!rawInput) return;
    // Match exact casing if overwriting an existing table
    const matched = saveIntoState.existingTables.find((t) => t.tableName.toLowerCase() === rawInput.toLowerCase());
    const targetTable = matched ? matched.tableName : rawInput;

    if (btn) btn.disabled = true;
    if (statusEl) {
      statusEl.style.color = 'var(--accent)';
      statusEl.textContent = `Saving table "${targetTable}"…`;
    }
    try {
      let res = await global.saveLayerToLocalGpkgDesktop(active, {
        filePath: saveIntoState.filePath,
        tableName: targetTable
      });
      if (res && res.needsCrsConfirm) {
        const confirmed = await confirmCrsOverwriteDialog(res);
        if (!confirmed) {
          if (statusEl) {
            statusEl.style.color = 'var(--fg-muted)';
            statusEl.textContent = 'Cancelled';
          }
          return;
        }
        res = await global.saveLayerToLocalGpkgDesktop(active, {
          filePath: saveIntoState.filePath,
          tableName: targetTable,
          allowCrsChange: true
        });
      }
      if (!res || !res.ok) {
        if (statusEl) {
          statusEl.style.color = 'var(--danger)';
          statusEl.textContent = (res && res.error) || 'Save failed';
        }
        return;
      }
      if (statusEl) {
        statusEl.style.color = 'var(--success)';
        statusEl.textContent = `Saved "${res.tableName}" (${res.featureCount} features)`;
      }
      setTimeout(() => {
        if (modal) modal.classList.add('hidden');
      }, 600);
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = 'Error: ' + (err && err.message ? err.message : err);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ==========================================================================
  // Toolbar & Event Wiring
  // ==========================================================================
  async function handlePickFolder() {
    try {
      const res = await catalogApi.pickFolder();
      if (!res || res.cancelled || !res.ok) return;
      state.folders = res.folders || [];
      if (res.added && res.added.path) {
        state.expanded.add(res.added.path);
        await ensureDirLoaded(res.added.path, true);
      } else {
        renderTree();
      }
    } catch (err) {
      if (typeof global.showStatus === 'function') {
        global.showStatus('Failed to connect folder: ' + err.message, true);
      }
    }
  }

  function wireEvents() {
    // 1) Right Dock Tabs
    const btnInsp = document.getElementById('btn-right-tab-inspector');
    const btnCat = document.getElementById('btn-right-tab-catalog');
    if (btnInsp) btnInsp.addEventListener('click', () => setRightDockTab('inspector'));
    if (btnCat) btnCat.addEventListener('click', () => setRightDockTab('catalog'));

    // 2) Right Rail quick-open buttons
    const railCat = document.getElementById('btn-rail-catalog');
    if (railCat) {
      railCat.addEventListener('click', () => {
        if (typeof global.__tgisExpandRightDock === 'function') global.__tgisExpandRightDock();
        setRightDockTab('catalog');
      });
    }
    document.querySelectorAll('#right-rail-strip [data-rail-section]').forEach((btn) => {
      btn.addEventListener('click', () => setRightDockTab('inspector'));
    });

    // 3) Catalog Action Buttons
    const btnAddFolder = document.getElementById('btn-catalog-add-folder');
    const btnNewGpkg = document.getElementById('btn-catalog-new-gpkg');
    const btnRefresh = document.getElementById('btn-catalog-refresh');
    const searchInp = document.getElementById('catalog-search-input');
    const gpkgOnlyBtn = document.getElementById('btn-catalog-gpkg-only');

    if (btnAddFolder) btnAddFolder.addEventListener('click', handlePickFolder);
    if (btnNewGpkg) btnNewGpkg.addEventListener('click', () => openNewGpkgModal(''));
    if (btnRefresh) btnRefresh.addEventListener('click', refreshAllCatalog);
    if (searchInp) {
      searchInp.addEventListener('input', () => {
        state.searchQuery = searchInp.value || '';
        renderTree();
      });
    }
    if (gpkgOnlyBtn) {
      gpkgOnlyBtn.addEventListener('click', () => {
        state.gpkgOnly = !state.gpkgOnly;
        gpkgOnlyBtn.classList.toggle('active', state.gpkgOnly);
        gpkgOnlyBtn.setAttribute('aria-pressed', String(state.gpkgOnly));
        renderTree();
      });
    }

    // 4) Export Modal Desktop Shortcut ("New Blank .gpkg...")
    const btnExportBlank = document.getElementById('btn-export-new-blank-gpkg');
    if (btnExportBlank) {
      btnExportBlank.addEventListener('click', () => {
        const expModal = document.getElementById('export-modal');
        if (expModal) expModal.classList.add('hidden');
        openNewGpkgModal('');
      });
    }

    // 5) New GeoPackage Modal controls
    const newModal = document.getElementById('new-gpkg-modal');
    const btnCloseNew = document.getElementById('btn-new-gpkg-close');
    const btnCancelNew = document.getElementById('btn-new-gpkg-cancel');
    const btnCreateNew = document.getElementById('btn-new-gpkg-create');
    const btnFromLayers = document.getElementById('btn-new-gpkg-from-layers');

    const closeNewModal = () => { if (newModal) newModal.classList.add('hidden'); };
    if (btnCloseNew) btnCloseNew.addEventListener('click', closeNewModal);
    if (btnCancelNew) btnCancelNew.addEventListener('click', closeNewModal);
    if (newModal) {
      newModal.addEventListener('click', (e) => { if (e.target === newModal) closeNewModal(); });
    }
    if (btnCreateNew) btnCreateNew.addEventListener('click', handleCreateBlankGpkgSubmit);
    if (btnFromLayers) {
      btnFromLayers.addEventListener('click', () => {
        closeNewModal();
        if (typeof global.openExportModal === 'function') {
          global.openExportModal(null, { format: 'gpkg', defaultDir: state.newGpkgDefaultDir || undefined });
        }
      });
    }

    // 6) Tree Event Delegation (Click, Double-Click, Right-Click Context Menu)
    const treeRoot = document.getElementById('catalog-tree-root');
    if (treeRoot) {
      treeRoot.addEventListener('click', (ev) => {
        hideContextMenu();
        const addLayerBtn = ev.target.closest('[data-cat-add-layer]');
        if (addLayerBtn) {
          ev.stopPropagation();
          const row = addLayerBtn.closest('.cat-row');
          if (row) addGpkgLayerToMap(row.dataset.catFile, row.dataset.catTable);
          return;
        }
        const addGisBtn = ev.target.closest('[data-cat-add-gis]');
        if (addGisBtn) {
          ev.stopPropagation();
          const row = addGisBtn.closest('.cat-row');
          if (row) addGisFileToMap(row.dataset.catPath);
          return;
        }

        const row = ev.target.closest('.cat-row');
        if (!row) return;
        const kind = row.dataset.catKind;
        if (kind === 'root' || kind === 'folder') {
          state.selectedKey = row.dataset.catPath || '';
          state.pendingFocusKey = state.selectedKey;
          toggleFolderNode(row.dataset.catPath);
        } else if (kind === 'gpkg') {
          state.selectedKey = row.dataset.catPath || '';
          state.pendingFocusKey = state.selectedKey;
          toggleGpkgNode(row.dataset.catPath);
        } else if (kind === 'layer') {
          state.selectedKey = `${row.dataset.catFile}::${row.dataset.catTable}`;
          state.pendingFocusKey = state.selectedKey;
          renderTree();
        } else if (kind === 'gis') {
          state.selectedKey = row.dataset.catPath || '';
          state.pendingFocusKey = state.selectedKey;
          renderTree();
        }
      });

      treeRoot.addEventListener('keydown', (ev) => {
        const row = ev.target && ev.target.closest ? ev.target.closest('.cat-row') : null;
        if (!row) return;
        const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
        const rows = Array.from(treeRoot.querySelectorAll('.cat-row'));
        const idx = rows.indexOf(row);
        const kind = row.dataset.catKind;
        const keyOf = (r) => (r.dataset.catKind === 'layer' ? `${r.dataset.catFile || ''}::${r.dataset.catTable || ''}` : (r.dataset.catPath || ''));
        if (ev.key === 'ArrowDown' && idx >= 0 && rows[idx + 1]) {
          ev.preventDefault();
          const nextRow = rows[idx + 1];
          state.selectedKey = keyOf(nextRow);
          rows.forEach((r) => r.classList.toggle('is-selected', r === nextRow));
          nextRow.focus();
        } else if (ev.key === 'ArrowUp' && idx > 0 && rows[idx - 1]) {
          ev.preventDefault();
          const prevRow = rows[idx - 1];
          state.selectedKey = keyOf(prevRow);
          rows.forEach((r) => r.classList.toggle('is-selected', r === prevRow));
          prevRow.focus();
        } else if ((ev.key === 'Enter' || ev.key === ' ') && tag !== 'button') {
          ev.preventDefault();
          state.selectedKey = keyOf(row);
          state.pendingFocusKey = state.selectedKey;
          if (kind === 'root' || kind === 'folder') toggleFolderNode(row.dataset.catPath);
          else if (kind === 'gpkg') toggleGpkgNode(row.dataset.catPath);
          else if (kind === 'layer') addGpkgLayerToMap(row.dataset.catFile, row.dataset.catTable);
          else if (kind === 'gis') addGisFileToMap(row.dataset.catPath);
        } else if (ev.key === 'ArrowRight') {
          state.selectedKey = keyOf(row);
          state.pendingFocusKey = state.selectedKey;
          if ((kind === 'root' || kind === 'folder') && !state.expanded.has(row.dataset.catPath)) {
            ev.preventDefault();
            toggleFolderNode(row.dataset.catPath);
          } else if (kind === 'gpkg' && !state.expanded.has(row.dataset.catPath)) {
            ev.preventDefault();
            toggleGpkgNode(row.dataset.catPath);
          }
        } else if (ev.key === 'ArrowLeft') {
          state.selectedKey = keyOf(row);
          state.pendingFocusKey = state.selectedKey;
          if ((kind === 'root' || kind === 'folder') && state.expanded.has(row.dataset.catPath)) {
            ev.preventDefault();
            toggleFolderNode(row.dataset.catPath);
          } else if (kind === 'gpkg' && state.expanded.has(row.dataset.catPath)) {
            ev.preventDefault();
            toggleGpkgNode(row.dataset.catPath);
          }
        }
      });

      treeRoot.addEventListener('dblclick', (ev) => {
        const row = ev.target.closest('.cat-row');
        if (!row) return;
        const kind = row.dataset.catKind;
        if (kind === 'layer') {
          addGpkgLayerToMap(row.dataset.catFile, row.dataset.catTable);
        } else if (kind === 'gis') {
          addGisFileToMap(row.dataset.catPath);
        }
      });

      treeRoot.addEventListener('contextmenu', (ev) => {
        const row = ev.target.closest('.cat-row');
        if (!row) return;
        ev.preventDefault();
        const kind = row.dataset.catKind;

        if (kind === 'root' || kind === 'folder') {
          const dirPath = row.dataset.catPath;
          state.selectedKey = dirPath;
          renderTree();
          const items = [
            { label: 'New GeoPackage (.gpkg) Here…', action: () => openNewGpkgModal(dirPath) },
            { label: 'Export Project Layers to .gpkg Here…', action: () => global.openExportModal && global.openExportModal(null, { format: 'gpkg', defaultDir: dirPath }) },
            { sep: true },
            { label: 'Refresh Folder', action: () => refreshSingleDir(dirPath) },
            { label: 'Show in Explorer', action: () => catalogApi.revealPath(dirPath) }
          ];
          if (kind === 'root') {
            items.push({ sep: true });
            items.push({
              label: 'Remove Folder Connection',
              danger: true,
              action: async () => {
                const res = await catalogApi.removeFolder(dirPath);
                state.expanded.delete(dirPath);
                state.dirCache.delete(dirPath);
                state.folders = (res && res.ok && res.folders) ? res.folders : [];
                renderTree();
              }
            });
          }
          showContextMenu(ev.clientX, ev.clientY, items);
        } else if (kind === 'gpkg') {
          const filePath = row.dataset.catPath;
          state.selectedKey = filePath;
          renderTree();
          showContextMenu(ev.clientX, ev.clientY, [
            { label: state.expanded.has(filePath) ? 'Refresh Layers (Read-only)' : 'Expand Layers (Read-only)', action: () => refreshSingleGpkg(filePath) },
            { label: 'Add All Layers to Map', action: () => addAllGpkgLayersToMap(filePath) },
            { sep: true },
            { label: 'Save Active Layer into this .gpkg…', action: () => openSaveIntoGpkgModal(filePath, '') },
            { sep: true },
            { label: 'Show in Explorer', action: () => catalogApi.revealPath(filePath) }
          ]);
        } else if (kind === 'layer') {
          const filePath = row.dataset.catFile;
          const tableName = row.dataset.catTable;
          state.selectedKey = `${filePath}::${tableName}`;
          renderTree();
          showContextMenu(ev.clientX, ev.clientY, [
            { label: 'Add to Map', meta: 'Double-click', action: () => addGpkgLayerToMap(filePath, tableName) },
            { label: 'Overwrite with Active Map Layer…', action: () => openSaveIntoGpkgModal(filePath, tableName) },
            { label: 'Layer Info (CRS / Extent)…', action: () => showLayerInfoDialog(filePath, tableName) },
            { sep: true },
            { label: 'Refresh GeoPackage', action: () => refreshSingleGpkg(filePath) }
          ]);
        } else if (kind === 'gis') {
          const filePath = row.dataset.catPath;
          state.selectedKey = filePath;
          renderTree();
          showContextMenu(ev.clientX, ev.clientY, [
            { label: 'Add to Map', meta: 'Double-click', action: () => addGisFileToMap(filePath) },
            { sep: true },
            { label: 'Show in Explorer', action: () => catalogApi.revealPath(filePath) }
          ]);
        }
      });
    }

    // 7) Desktop Save All (.gpkg) Bar & Save-Into-GPKG Modal controls
    const btnQuickSave = document.getElementById('btn-desktop-save-gpkg-back');
    if (btnQuickSave) btnQuickSave.addEventListener('click', saveAllDirtyGpkgLayers);

    const saveIntoModal = document.getElementById('save-to-gpkg-modal');
    const btnCloseSaveInto = document.getElementById('btn-save-to-gpkg-close');
    const btnCancelSaveInto = document.getElementById('btn-save-to-gpkg-cancel');
    const btnConfirmSaveInto = document.getElementById('btn-save-to-gpkg-confirm');
    const saveIntoTableInp = document.getElementById('save-to-gpkg-table');
    const closeSaveIntoModal = () => { if (saveIntoModal) saveIntoModal.classList.add('hidden'); };
    if (btnCloseSaveInto) btnCloseSaveInto.addEventListener('click', closeSaveIntoModal);
    if (btnCancelSaveInto) btnCancelSaveInto.addEventListener('click', closeSaveIntoModal);
    if (saveIntoModal) {
      saveIntoModal.addEventListener('click', (e) => { if (e.target === saveIntoModal) closeSaveIntoModal(); });
    }
    if (btnConfirmSaveInto) btnConfirmSaveInto.addEventListener('click', handleSaveIntoGpkgConfirm);
    if (saveIntoTableInp) saveIntoTableInp.addEventListener('input', updateSaveIntoModeBadge);

    // Observe #layers-panel-list so Quick-Save Bar stays in sync whenever active layer changes (without modifying map-engine.js)
    const layersListEl = document.getElementById('layers-panel-list');
    if (layersListEl && typeof MutationObserver === 'function') {
      const obs = new MutationObserver(() => syncSaveGpkgBar());
      obs.observe(layersListEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }

    document.addEventListener('click', hideContextMenu);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        hideContextMenu();
        if (newModal && !newModal.classList.contains('hidden')) closeNewModal();
        if (saveIntoModal && !saveIntoModal.classList.contains('hidden')) closeSaveIntoModal();
      } else if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 's') {
        const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        const linked = getLinkedGpkgLayers();
        if (linked.length > 0) {
          ev.preventDefault();
          saveAllDirtyGpkgLayers();
        }
      }
    });
  }

  // Expose minimal hooks for Export / Popover / Smoke Tests
  global.__tgisCatalogNotifySavedFile = notifySavedFile;
  global.__tgisCatalogSyncSaveBar = syncSaveGpkgBar;
  global.__tgisCatalogSaveSingleGpkgLayer = saveSingleLayerBackToSourceGpkg;
  global.__tgisCatalogSaveAllDirtyGpkg = saveAllDirtyGpkgLayers;
  global.__tgisOpenCatalogTab = () => {
    if (typeof global.__tgisExpandRightDock === 'function') global.__tgisExpandRightDock();
    setRightDockTab('catalog');
  };
  global.__tgisOpenNewGpkgModal = openNewGpkgModal;

  function boot() {
    wireEvents();
    let initialTab = 'inspector';
    try {
      const saved = localStorage.getItem(TAB_STORE_KEY);
      if (saved === 'catalog') initialTab = 'catalog';
    } catch (_) {}
    setRightDockTab(initialTab, { persist: false });
    loadConnectedFolders();
    setTimeout(syncSaveGpkgBar, 120);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})(window);
