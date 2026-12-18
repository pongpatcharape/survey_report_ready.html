'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, protocol, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const pkgMeta = require('./package.json');

const APP_SCHEME = 'app';
const APP_HOST = 'tgis';
const SUPPORTED_GIS_EXTS = new Set([
  '.geojson', '.json', '.kml', '.kmz', '.gpx', '.gpkg',
  '.shp', '.dbf', '.prj', '.cpg', '.zip', '.csv'
]);

// Store user workspace (IndexedDB / LocalStorage / Cloud profiles / web-cache) safely in %APPDATA%\TGIS Studio
app.setName('TGIS Studio');

// Register secure custom protocol BEFORE app is ready (required for IndexedDB, fetch, WASM)
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

function getDefaultSaveDir() {
  for (const key of ['documents', 'desktop', 'home', 'userData']) {
    try {
      const p = app.getPath(key);
      if (p) return p;
    } catch (_) {}
  }
  return process.cwd();
}

let mainWindow = null;
let lastSaveDir = getDefaultSaveDir();
let pendingExternalPaths = [];
let syncInProgress = false;

const CATALOG_GIS_EXTS = new Set(['.gpkg', '.geojson', '.json', '.kml', '.kmz', '.gpx', '.shp', '.zip']);
const CATALOG_IGNORE_NAMES = new Set(['$recycle.bin', 'system volume information', 'thumbs.db', 'desktop.ini']);

function getWebRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'web');
  }
  return path.resolve(__dirname, '..');
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function getWebCacheDir() {
  return path.join(app.getPath('userData'), 'web-cache');
}

function getSyncMetaPath() {
  return path.join(getWebCacheDir(), 'sync-meta.json');
}

function loadDesktopConfig() {
  const defaults = {
    webSyncUrl: String(pkgMeta.tgisWebSyncUrl || '').trim(),
    lastSaveDir: '',
    lastGpkgDir: '',
    catalogFolders: []
  };
  try {
    const cfgPath = getConfigPath();
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        const merged = { ...defaults, ...parsed };
        if (!Array.isArray(merged.catalogFolders)) merged.catalogFolders = [];
        return merged;
      }
    }
  } catch (err) {
    console.warn('[TGIS Config Read Error]', err.message);
  }
  return defaults;
}

function saveDesktopConfig(partial) {
  const next = { ...loadDesktopConfig(), ...(partial || {}) };
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const cfgPath = getConfigPath();
  const tmpPath = `${cfgPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmpPath, cfgPath);
  return next;
}

function isExistingDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch (_) {
    return false;
  }
}

function resolveSaveDir(preferredDir, category) {
  const cfg = loadDesktopConfig();
  const candidates = [];
  if (preferredDir) candidates.push(preferredDir);
  if (category === 'gpkg' && cfg.lastGpkgDir) candidates.push(cfg.lastGpkgDir);
  if (cfg.lastSaveDir) candidates.push(cfg.lastSaveDir);
  if (lastSaveDir) candidates.push(lastSaveDir);
  candidates.push(getDefaultSaveDir());
  for (const c of candidates) {
    if (isExistingDir(c)) return c;
  }
  return getDefaultSaveDir();
}

function rememberSaveDir(savedFilePath, category) {
  if (!savedFilePath) return;
  const dir = path.dirname(savedFilePath);
  if (!isExistingDir(dir)) return;
  lastSaveDir = dir;
  const isGpkg = category === 'gpkg' || path.extname(savedFilePath).toLowerCase() === '.gpkg';
  try {
    const patch = { lastSaveDir: dir };
    if (isGpkg) patch.lastGpkgDir = dir;
    saveDesktopConfig(patch);
  } catch (err) {
    console.warn('[TGIS SaveDir Persist Error]', err.message);
  }
}

function loadSyncMeta() {
  try {
    const p = getSyncMetaPath();
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch (_) {}
  return null;
}

function normalizeSyncBaseUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let u;
  try {
    u = new URL(trimmed);
  } catch (_) {
    throw new Error('Invalid URL format (must start with https://)');
  }
  const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new Error('Only https:// URLs (or http://localhost for local testing) are allowed');
  }
  // Strip trailing index.html, flight-index.html, or mission-control.html if user pasted full page URL
  let p = u.pathname || '/';
  p = p.replace(/\/(index|flight-index|mission-control)\.html$/i, '/');
  if (!p.endsWith('/')) p += '/';
  u.pathname = p;
  u.search = '';
  u.hash = '';
  return u.toString();
}

function getIconPath() {
  const ico = path.join(getWebRoot(), 'icons', 'icon.ico');
  if (fs.existsSync(ico)) return ico;
  return path.join(getWebRoot(), 'logo.png');
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.geojson': 'application/geo+json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.gs': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8'
  };
  return map[ext] || 'application/octet-stream';
}

function resolveServedFilePath(safeRel) {
  const webRoot = path.resolve(getWebRoot());
  const cacheDir = path.resolve(getWebCacheDir());

  // In packaged .exe mode (or when explicitly enabled in dev for testing), prefer synced web-cache overlay
  const allowCacheOverlay = app.isPackaged || process.env.TGIS_USE_WEB_CACHE === '1';
  if (allowCacheOverlay) {
    const cachedCandidate = path.resolve(cacheDir, safeRel);
    if (
      cachedCandidate.startsWith(cacheDir + path.sep) &&
      fs.existsSync(cachedCandidate) &&
      !fs.statSync(cachedCandidate).isDirectory()
    ) {
      return cachedCandidate;
    }
  }

  const bundledCandidate = path.resolve(webRoot, safeRel);
  if (!bundledCandidate.startsWith(webRoot + path.sep) && bundledCandidate !== webRoot) {
    return null;
  }
  if (fs.existsSync(bundledCandidate) && !fs.statSync(bundledCandidate).isDirectory()) {
    return bundledCandidate;
  }
  return null;
}

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const urlObj = new URL(request.url);
      let reqPath = decodeURIComponent(urlObj.pathname || '/');
      if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

      const safeRel = reqPath.replace(/^\/+/, '');
      const fullPath = resolveServedFilePath(safeRel);
      if (!fullPath) {
        return new Response('Not Found', { status: 404 });
      }

      const data = await fs.promises.readFile(fullPath);
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': getMimeType(fullPath),
          'Cache-Control': 'no-cache'
        }
      });
    } catch (err) {
      console.error('[TGIS Protocol Error]', err);
      return new Response('Internal Server Error', { status: 500 });
    }
  });
}

// ============================================================================
// Auto Web-Sync Engine (downloads updated HTML/JS from hosted web into web-cache)
// ============================================================================
async function fetchWithTimeout(url, timeoutMs = 12000, method = 'GET') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method,
      cache: 'no-store',
      signal: controller.signal,
      headers: { 'Cache-Control': 'no-cache' }
    });
  } finally {
    clearTimeout(timer);
  }
}

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex').slice(0, 16);
}

function parseSwManifest(swText) {
  let cacheName = '';
  const nameMatch = swText.match(/CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
  if (nameMatch) cacheName = nameMatch[1].trim();

  const files = [];
  const shellMatch = swText.match(/APP_SHELL\s*=\s*\[([\s\S]*?)\]/);
  if (shellMatch) {
    for (const m of shellMatch[1].matchAll(/['"]([^'"]+)['"]/g)) {
      const rel = m[1].replace(/^\.\//, '').trim();
      if (rel && !rel.startsWith('/') && !rel.includes('..')) {
        files.push(rel);
      }
    }
  }
  return { cacheName, files };
}

function isHeavyImmutableAsset(relPath) {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  return (
    norm.startsWith('vendor/fonts/') ||
    norm.startsWith('vendor/sqljs/') ||
    norm.startsWith('vendor/polygon-clipping/') ||
    norm.startsWith('icons/') ||
    norm === 'province.json' ||
    norm === 'index_l7018.json' ||
    norm === 'logo.png'
  );
}

function hasLocalCopy(relPath) {
  const cachePath = path.resolve(getWebCacheDir(), relPath);
  if (fs.existsSync(cachePath)) return true;
  const bundledPath = path.resolve(getWebRoot(), relPath);
  return fs.existsSync(bundledPath);
}

async function copyDirRecursive(src, dst) {
  await fs.promises.mkdir(dst, { recursive: true });
  const entries = await fs.promises.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(s, d);
    } else {
      await fs.promises.copyFile(s, d);
    }
  }
}

function broadcastToWindows(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

async function checkWebUpdate(options = {}) {
  if (syncInProgress) {
    return { ok: false, error: 'Update check already in progress' };
  }

  const cfg = loadDesktopConfig();
  const rawUrl = options.url !== undefined ? options.url : cfg.webSyncUrl;
  let baseUrl = '';
  try {
    baseUrl = normalizeSyncBaseUrl(rawUrl);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!baseUrl) {
    return { ok: false, notConfigured: true, error: 'Web Update URL is not configured' };
  }

  syncInProgress = true;
  const stagingDir = path.join(app.getPath('userData'), 'web-cache-staging');
  try {
    // 1) Fetch remote sw.js to read version & file manifest
    const bust = `?t=${Date.now()}`;
    const swResp = await fetchWithTimeout(`${baseUrl}sw.js${bust}`, 12000);
    if (!swResp.ok) {
      throw new Error(`Failed to fetch sw.js (HTTP ${swResp.status})`);
    }
    const swText = await swResp.text();
    const parsed = parseSwManifest(swText);
    const swHash = sha256Hex(swText);

    // Also fingerprint core HTML & modular JS headers so updates are caught even if CACHE_NAME wasn't bumped
    let pageStamp = '';
    for (const corePage of ['index.html', 'flight-index.html', 'mission-control.html', 'js/app/ui-controllers.js', 'js/flight/fi-ui.js', 'js/mission/mc-ui.js']) {
      try {
        const headResp = await fetchWithTimeout(`${baseUrl}${corePage}${bust}`, 8000, 'HEAD');
        if (headResp.ok) {
          const etag = headResp.headers.get('etag') || '';
          const lm = headResp.headers.get('last-modified') || '';
          const len = headResp.headers.get('content-length') || '';
          pageStamp += `${corePage}:${etag}|${lm}|${len};`;
        }
      } catch (_) {}
    }

    const remoteVersion = parsed.cacheName || `web-${swHash.slice(0, 8)}`;
    const remoteFingerprint = sha256Hex(`${remoteVersion}|${swHash}|${pageStamp}`);
    const prevMeta = loadSyncMeta();

    // Check against bundled sw.js version if never synced yet
    let bundledSwHash = '';
    try {
      const bundledSw = fs.readFileSync(path.join(getWebRoot(), 'sw.js'), 'utf8');
      bundledSwHash = sha256Hex(bundledSw);
    } catch (_) {}

    if (!options.force && prevMeta && prevMeta.url === baseUrl && prevMeta.fingerprint === remoteFingerprint) {
      return { ok: true, updated: false, version: remoteVersion, syncedAt: prevMeta.syncedAt };
    }

    // 2) Decide which files to download (always sync code/HTML/JS/manifest; skip heavy immutable vendor/data if already local)
    const defaultCore = [
      'index.html', 'flight-index.html', 'mission-control.html', 'manifest.json', 'sw.js',
      'css/tokens.css', 'css/base.css', 'css/components.css',
      'css/workspace.css', 'css/modals.css', 'css/layout-print.css', 'css/flight-index.css', 'css/mission-control.css',
      'js/platform-bridge.js', 'js/spatial-index.js', 'js/zip-utils.js', 'js/storage-idb.js',
      'js/basemap-tiles.js', 'js/gis-worker.js', 'js/geometry-core.js', 'js/geoprocessing.js',
      'js/notam.js', 'js/attribute-studio.js', 'js/io-formats.js', 'js/cloud-hub.js', 'js/tgis-bridge.js',
      'js/field-tools.js', 'js/flight-index.js', 'js/layout-union.js',
      'js/app/state-store.js', 'js/app/map-engine.js', 'js/app/layout-studio.js',
      'js/app/attribute-panel.js', 'js/app/io-cloud-bridge.js', 'js/app/ui-controllers.js',
      'js/app/desktop-catalog.js',
      'js/flight/fi-state.js', 'js/flight/fi-map-renderer.js', 'js/flight/fi-layout-composer.js',
      'js/flight/fi-export.js', 'js/flight/fi-ui.js',
      'js/mission/uav-engine.js', 'js/mission/airspace-engine.js',
      'js/mission/form-compositor.js', 'js/mission/official-forms.js', 'js/mission/mc-ui.js',
      'cloud/TGIS_Drive_Bridge.gs'
    ];
    const manifestFiles = parsed.files.length
      ? (parsed.files.includes('sw.js') ? parsed.files : [...parsed.files, 'sw.js'])
      : defaultCore;
    const filesToFetch = manifestFiles.filter((rel) => {
      if (isHeavyImmutableAsset(rel) && hasLocalCopy(rel)) return false;
      return true;
    });

    // Clean staging directory
    await fs.promises.rm(stagingDir, { recursive: true, force: true });
    await fs.promises.mkdir(stagingDir, { recursive: true });

    let downloadedCount = 0;
    let changedCount = 0;
    for (const rel of filesToFetch) {
      const destPath = path.resolve(stagingDir, rel);
      if (!destPath.startsWith(path.resolve(stagingDir) + path.sep)) continue;

      let buf;
      if (rel === 'sw.js') {
        buf = Buffer.from(swText, 'utf8');
      } else {
        const resp = await fetchWithTimeout(`${baseUrl}${rel}${bust}`, 20000);
        if (!resp.ok) {
          // Critical pages must succeed; optional files can skip
          if (rel === 'index.html' || rel === 'flight-index.html') {
            throw new Error(`Failed to fetch ${rel} (HTTP ${resp.status})`);
          }
          continue;
        }
        buf = Buffer.from(await resp.arrayBuffer());
      }

      // Sanity check HTML & JS files aren't a 404/error page
      const headSample = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
      if (rel === 'index.html' || rel === 'flight-index.html') {
        if (!headSample.includes('<!doctype html') && !headSample.includes('<html')) {
          throw new Error(`Invalid HTML response for ${rel}`);
        }
      } else if (rel.endsWith('.js')) {
        if (headSample.startsWith('<!doctype html') || headSample.startsWith('<html')) {
          throw new Error(`Invalid script response for ${rel} (received HTML 404)`);
        }
      } else if (rel.endsWith('.css')) {
        if (headSample.startsWith('<!doctype html') || headSample.startsWith('<html')) {
          throw new Error(`Invalid stylesheet response for ${rel} (received HTML 404)`);
        }
      }

      // Detect whether content actually differs from currently served file
      const curPath = resolveServedFilePath(rel);
      let isDifferent = true;
      if (curPath && fs.existsSync(curPath)) {
        try {
          const curBuf = await fs.promises.readFile(curPath);
          if (curBuf.length === buf.length && sha256Hex(curBuf) === sha256Hex(buf)) {
            isDifferent = false;
          }
        } catch (_) {}
      }

      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      await fs.promises.writeFile(destPath, buf);
      downloadedCount += 1;
      if (isDifferent) changedCount += 1;
    }

    // Verify staged index.html exists before committing
    if (!fs.existsSync(path.join(stagingDir, 'index.html'))) {
      throw new Error('Missing index.html in update bundle');
    }

    const cacheDir = getWebCacheDir();
    await copyDirRecursive(stagingDir, cacheDir);

    const nextMeta = {
      url: baseUrl,
      version: remoteVersion,
      fingerprint: remoteFingerprint,
      swHash,
      bundledSwHash,
      downloadedCount,
      changedCount,
      syncedAt: new Date().toISOString()
    };
    await fs.promises.writeFile(getSyncMetaPath(), JSON.stringify(nextMeta, null, 2), 'utf8');
    await fs.promises.rm(stagingDir, { recursive: true, force: true });

    const actuallyUpdated = changedCount > 0;
    if (actuallyUpdated && !options.silent) {
      broadcastToWindows('tgis:web-update-ready', {
        version: remoteVersion,
        changedCount,
        syncedAt: nextMeta.syncedAt
      });
    }

    return {
      ok: true,
      updated: actuallyUpdated,
      version: remoteVersion,
      changedCount,
      downloadedCount,
      syncedAt: nextMeta.syncedAt
    };
  } catch (err) {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, error: err && err.message ? err.message : String(err) };
  } finally {
    syncInProgress = false;
  }
}

async function resetWebCache() {
  const cacheDir = getWebCacheDir();
  await fs.promises.rm(cacheDir, { recursive: true, force: true });
  return { ok: true };
}

function getWebSyncStatus() {
  const cfg = loadDesktopConfig();
  const meta = loadSyncMeta();
  return {
    url: cfg.webSyncUrl || '',
    hasCache: Boolean(meta && fs.existsSync(path.join(getWebCacheDir(), 'index.html'))),
    version: (meta && meta.version) || null,
    syncedAt: (meta && meta.syncedAt) || null,
    changedCount: (meta && meta.changedCount) || 0,
    isPackaged: app.isPackaged
  };
}

// ============================================================================
// File Open-With & Windows Integration
// ============================================================================
function extractCliFilePaths(argv) {
  const results = [];
  for (const arg of argv || []) {
    if (!arg || arg.startsWith('-')) continue;
    const ext = path.extname(arg).toLowerCase();
    if (SUPPORTED_GIS_EXTS.has(ext) && fs.existsSync(arg)) {
      results.push(path.resolve(arg));
    }
  }
  return results;
}

function sendFilesToMainWindow(filePaths) {
  if (!filePaths || !filePaths.length) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingExternalPaths.push(...filePaths);
    return;
  }

  const payloads = [];
  for (const fp of filePaths) {
    try {
      const buf = fs.readFileSync(fp);
      // Pass Uint8Array directly via IPC structured clone (zero Array.from memory bloat for large GPKG/SHP)
      payloads.push({
        name: path.basename(fp),
        mimeType: getMimeType(fp),
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      });
    } catch (err) {
      console.warn('[TGIS Open File Error]', fp, err.message);
    }
  }
  if (payloads.length) {
    mainWindow.webContents.send('tgis:open-files', payloads);
  }
}

async function promptOpenGisFiles() {
  const targetWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getFocusedWindow();
  const result = await dialog.showOpenDialog(targetWin, {
    title: 'Open GIS Files — TGIS - GEOWORKSPACE',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'GIS & Spatial Files',
        extensions: ['geojson', 'json', 'kml', 'kmz', 'gpx', 'gpkg', 'zip', 'shp', 'dbf', 'prj', 'cpg', 'csv']
      },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (!result.canceled && result.filePaths.length) {
    result.filePaths.forEach((fp) => approveCatalogPath(fp));
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
    mainWindow.focus();
    sendFilesToMainWindow(result.filePaths);
  }
}

function createWindow(pageFile, title, opts = {}) {
  const win = new BrowserWindow({
    width: opts.width || 1440,
    height: opts.height || 900,
    minWidth: 960,
    minHeight: 620,
    title: title || 'TGIS - GEOWORKSPACE',
    icon: getIconPath(),
    backgroundColor: '#f7f8fa',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  // Open external http/https links in the default OS browser; allow ONLY same-origin app://tgis/ popups
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    if (url.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) {
      return { action: 'allow' };
    }
    return { action: 'deny' };
  });

  // Prevent navigation away from app://tgis/ origin (blocks file://, javascript:, or untrusted redirects)
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) {
      event.preventDefault();
      if (targetUrl.startsWith('http://') || targetUrl.startsWith('https://')) {
        shell.openExternal(targetUrl);
      }
    }
  });

  win.loadURL(`${APP_SCHEME}://${APP_HOST}/${pageFile}`);
  return win;
}

function createMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    return mainWindow;
  }
  mainWindow = createWindow('index.html', 'TGIS - GEOWORKSPACE');
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  return mainWindow;
}

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open GIS File... (GeoJSON / KML / SHP / GPKG / CSV)',
          accelerator: 'CmdOrCtrl+O',
          click: () => promptOpenGisFiles()
        },
        { type: 'separator' },
        {
          label: 'Export Current Page to PDF...',
          accelerator: 'CmdOrCtrl+P',
          click: (_item, focusedWin) => {
            if (!focusedWin || focusedWin.isDestroyed()) return;
            focusedWin.webContents.send('tgis:menu-export-pdf');
          }
        },
        {
          label: 'Open App Data Folder (%APPDATA%)',
          click: () => shell.openPath(app.getPath('userData'))
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit TGIS - GEOWORKSPACE' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { label: 'Main TGIS - GEOWORKSPACE', click: () => createMainWindow() },
        { type: 'separator' },
        { role: 'minimize' },
        { role: 'close' }
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check for Web Updates Now...',
          click: async (_item, focusedWin) => {
            const win = focusedWin || mainWindow;
            const status = getWebSyncStatus();
            if (!status.url) {
              if (win && !win.isDestroyed()) {
                win.webContents.send('tgis:open-sync-url-modal', status);
              }
              return;
            }
            const res = await checkWebUpdate({ manual: true });
            if (!res.ok) {
              dialog.showMessageBox(win, {
                type: 'warning',
                title: 'Web Update Check',
                message: 'Failed to check for web updates',
                detail: `${res.error}\n\nURL: ${status.url}`
              });
            } else if (!res.updated) {
              dialog.showMessageBox(win, {
                type: 'info',
                title: 'Web Update Check',
                message: 'TGIS is up to date',
                detail: `Version: ${res.version}\nURL: ${status.url}`
              });
            }
          }
        },
        {
          label: 'Set Web Update URL (Auto Web-Sync)...',
          click: (_item, focusedWin) => {
            const win = focusedWin || mainWindow;
            if (win && !win.isDestroyed()) {
              win.webContents.send('tgis:open-sync-url-modal', getWebSyncStatus());
            }
          }
        },
        {
          label: 'Reset Web Cache (Restore Built-in Build)',
          click: async (_item, focusedWin) => {
            const win = focusedWin || mainWindow;
            const confirm = await dialog.showMessageBox(win, {
              type: 'question',
              buttons: ['Cancel', 'Reset & Reload'],
              defaultId: 0,
              title: 'Reset Web Cache',
              message: 'Clear cached web updates and restore the built-in offline build?',
              detail: 'Projects in IndexedDB and Cloud Hub profiles will not be deleted.'
            });
            if (confirm.response === 1) {
              await resetWebCache();
              for (const w of BrowserWindow.getAllWindows()) {
                if (w && !w.isDestroyed()) w.webContents.reloadIgnoringCache();
              }
            }
          }
        },
        { type: 'separator' },
        {
          label: 'About TGIS - GEOWORKSPACE',
          click: () => {
            const sync = getWebSyncStatus();
            dialog.showMessageBox({
              type: 'info',
              title: 'About TGIS - GEOWORKSPACE',
              message: `TGIS - GEOWORKSPACE Desktop v${app.getVersion()}`,
              detail: [
                'Offline-First GIS Mapping, Geodetic Area, NOTAM & Flight Index Studio',
                `Web Sync URL: ${sync.url || '(Not configured — built-in offline mode)'}`,
                `Synced Web Version: ${sync.version || 'Built-in Bundle'}`,
                `Data Folder: ${app.getPath('userData')}`,
                `Engine: Electron ${process.versions.electron} / Chromium ${process.versions.chrome}`
              ].join('\n')
            });
          }
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildSaveFilters(filename) {
  const ext = path.extname(filename || '').replace(/^\./, '').toLowerCase();
  const labels = {
    geojson: 'GeoJSON File',
    json: 'JSON File',
    zip: 'ZIP Archive (Shapefile / NOTAM / Layers)',
    kml: 'Google Earth KML',
    kmz: 'Google Earth KMZ',
    gpx: 'GPX Track/Waypoints',
    gpkg: 'OGC GeoPackage',
    csv: 'CSV Spreadsheet',
    jpg: 'JPEG Image',
    jpeg: 'JPEG Image',
    png: 'PNG Image',
    pdf: 'PDF Document'
  };
  const filters = [];
  if (ext) {
    filters.push({ name: labels[ext] || `${ext.toUpperCase()} File`, extensions: [ext] });
  }
  filters.push({ name: 'All Files', extensions: ['*'] });
  return filters;
}

function normalizePdfPageSize(rawSize) {
  const validStrings = new Set(['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'Legal', 'Letter', 'Tabloid', 'Ledger']);
  if (typeof rawSize === 'string' && validStrings.has(rawSize)) {
    return rawSize;
  }
  if (rawSize && typeof rawSize === 'object') {
    const width = Number(rawSize.width);
    const height = Number(rawSize.height);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 1 && height > 1) {
      return { width, height };
    }
  }
  return 'A4';
}

async function handleExportPdf(win, options) {
  const opts = options || {};
  const rawName = path.basename(String(opts.filename || 'TGIS_Print_Layout.pdf')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_') || 'TGIS_Print_Layout.pdf';
  const defaultName = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
  const startDir = resolveSaveDir(opts.defaultDir, 'pdf');

  const saveRes = await dialog.showSaveDialog(win, {
    title: 'Export PDF — TGIS - GEOWORKSPACE',
    defaultPath: path.join(startDir, defaultName),
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
  });
  if (saveRes.canceled || !saveRes.filePath) {
    return { ok: false, cancelled: true };
  }

  rememberSaveDir(saveRes.filePath, 'pdf');

  const pageSize = normalizePdfPageSize(opts.pageSize);
  const pdfBuffer = await win.webContents.printToPDF({
    printBackground: true,
    landscape: Boolean(opts.landscape),
    pageSize,
    preferCSSPageSize: true,
    margins: { marginType: 'none' }
  });

  await fs.promises.writeFile(saveRes.filePath, pdfBuffer);
  return { ok: true, filePath: saveRes.filePath };
}

// ============================================================================
// Desktop Catalog & Read-Only GeoPackage Engine (node:sqlite built-in)
// ============================================================================
let cachedDatabaseSync = null;
function getDatabaseSync() {
  if (cachedDatabaseSync) return cachedDatabaseSync;
  const mod = require('node:sqlite');
  if (!mod || typeof mod.DatabaseSync !== 'function') {
    throw new Error('SQLite runtime (node:sqlite) is unavailable in this Electron build.');
  }
  cachedDatabaseSync = mod.DatabaseSync;
  return cachedDatabaseSync;
}

function quoteSqlIdentMain(ident) {
  return `"${String(ident || '').replace(/"/g, '""')}"`;
}

function openGpkgReadOnly(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('Invalid GeoPackage file path');
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    throw new Error(`GeoPackage file not found: ${path.basename(resolved)}`);
  }
  const DatabaseSync = getDatabaseSync();
  let db = null;
  try {
    db = new DatabaseSync(resolved, { readOnly: true });
  } catch (err) {
    // Fallback for read-only folders/media where SQLite cannot open -shm sidecar
    const uriPath = resolved.replace(/\\/g, '/').replace(/#/g, '%23').replace(/\?/g, '%3F');
    const fileUri = uriPath.startsWith('/') ? `file://${uriPath}?immutable=1` : `file:///${uriPath}?immutable=1`;
    db = new DatabaseSync(fileUri, { readOnly: true });
  }
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 2000;');
  } catch (_) {}
  return db;
}

function readTgisMetaSafe(db) {
  try {
    const hasTbl = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tgis_project_meta' LIMIT 1").get();
    if (!hasTbl) return null;
    const row = db.prepare("SELECT value FROM tgis_project_meta WHERE key = 'tgis_project' LIMIT 1").get();
    if (row && row.value) {
      return JSON.parse(String(row.value));
    }
  } catch (_) {}
  return null;
}

function inspectGpkgMetadata(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  const db = openGpkgReadOnly(resolved);
  try {
    const hasContents = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_contents' LIMIT 1").get();
    if (!hasContents) {
      return { ok: false, error: 'Not a valid OGC GeoPackage (missing gpkg_contents table)' };
    }
    const hasGeomCols = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_geometry_columns' LIMIT 1").get());
    const hasSrs = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_spatial_ref_sys' LIMIT 1").get());

    const sql = hasGeomCols
      ? `SELECT c.table_name, c.data_type, c.identifier, c.description, c.srs_id,
                c.min_x, c.min_y, c.max_x, c.max_y,
                g.column_name AS geom_column, g.geometry_type_name, g.srs_id AS geom_srs_id
                ${hasSrs ? ', s.organization, s.organization_coordsys_id, s.srs_name' : ''}
         FROM gpkg_contents c
         LEFT JOIN gpkg_geometry_columns g ON c.table_name = g.table_name
         ${hasSrs ? 'LEFT JOIN gpkg_spatial_ref_sys s ON COALESCE(g.srs_id, c.srs_id) = s.srs_id' : ''}
         WHERE LOWER(COALESCE(c.data_type, '')) = 'features'`
      : `SELECT table_name, data_type, identifier, description, srs_id,
                min_x, min_y, max_x, max_y
         FROM gpkg_contents
         WHERE LOWER(COALESCE(data_type, '')) = 'features'`;

    const rawRows = db.prepare(sql).all();
    const tgisMeta = readTgisMetaSafe(db);

    const byTable = new Map();
    for (const r of rawRows) {
      const tableName = String(r.table_name || '');
      if (!tableName || byTable.has(tableName)) continue;
      const lyrMeta = tgisMeta && tgisMeta.layers && tgisMeta.layers[tableName] ? tgisMeta.layers[tableName] : null;
      const srsId = r.geom_srs_id !== undefined && r.geom_srs_id !== null ? Number(r.geom_srs_id) : (r.srs_id !== undefined && r.srs_id !== null ? Number(r.srs_id) : null);
      const displayName = (lyrMeta && lyrMeta.name) || String(r.description || '').trim() || String(r.identifier || '').trim() || tableName;
      byTable.set(tableName, {
        tableName,
        displayName,
        identifier: r.identifier ? String(r.identifier) : tableName,
        description: r.description ? String(r.description) : '',
        geomColumn: r.geom_column ? String(r.geom_column) : 'geom',
        geometryType: r.geometry_type_name ? String(r.geometry_type_name).toUpperCase() : 'GEOMETRY',
        srsId: Number.isFinite(srsId) ? srsId : null,
        srsName: r.srs_name ? String(r.srs_name) : '',
        organization: r.organization ? String(r.organization) : '',
        orgCoordsysId: r.organization_coordsys_id !== undefined && r.organization_coordsys_id !== null ? Number(r.organization_coordsys_id) : null,
        minX: Number.isFinite(Number(r.min_x)) ? Number(r.min_x) : null,
        minY: Number.isFinite(Number(r.min_y)) ? Number(r.min_y) : null,
        maxX: Number.isFinite(Number(r.max_x)) ? Number(r.max_x) : null,
        maxY: Number.isFinite(Number(r.max_y)) ? Number(r.max_y) : null
      });
    }

    const ordered = [];
    if (tgisMeta && Array.isArray(tgisMeta.layerOrder)) {
      for (const tn of tgisMeta.layerOrder) {
        if (byTable.has(tn)) {
          ordered.push(byTable.get(tn));
          byTable.delete(tn);
        }
      }
    }
    for (const item of byTable.values()) ordered.push(item);

    return {
      ok: true,
      filePath: resolved,
      fileName: path.basename(resolved),
      layers: ordered
    };
  } finally {
    try { db.close(); } catch (_) {}
  }
}

function readGpkgSingleLayer(filePath, tableName) {
  const resolved = path.resolve(String(filePath || ''));
  const targetTable = String(tableName || '');
  if (!targetTable) {
    return { ok: false, error: 'Layer table name not specified' };
  }

  const db = openGpkgReadOnly(resolved);
  try {
    // Validate tableName against gpkg_contents before touching any table
    const metaRow = db.prepare(`
      SELECT c.table_name, c.identifier, c.description, c.srs_id,
             g.column_name AS geom_column, g.geometry_type_name, g.srs_id AS geom_srs_id
      FROM gpkg_contents c
      LEFT JOIN gpkg_geometry_columns g ON c.table_name = g.table_name
      WHERE c.table_name = ? AND LOWER(COALESCE(c.data_type, '')) = 'features'
      LIMIT 1
    `).get(targetTable);

    if (!metaRow) {
      return { ok: false, error: `Layer "${targetTable}" not found in ${path.basename(resolved)}` };
    }

    const qTable = quoteSqlIdentMain(metaRow.table_name);
    const pragmaRows = db.prepare(`PRAGMA table_info(${qTable});`).all();
    const columns = [];
    const columnTypes = {};
    for (const pr of pragmaRows) {
      const colName = String(pr.name || '');
      if (!colName) continue;
      columns.push(colName);
      columnTypes[colName] = String(pr.type || '').toUpperCase();
    }

    let geomColumn = metaRow.geom_column ? String(metaRow.geom_column) : '';
    if (!geomColumn) {
      const guess = columns.find((c) => /^(geom|geometry|wkb_geometry|shape)$/i.test(c));
      geomColumn = guess || 'geom';
    }
    const geomIdx = columns.findIndex((c) => c.toLowerCase() === geomColumn.toLowerCase());
    if (geomIdx < 0) {
      return { ok: false, error: `Geometry column "${geomColumn}" not found in layer "${targetTable}"` };
    }

    const tgisMeta = readTgisMetaSafe(db);
    const layerMeta = tgisMeta && tgisMeta.layers && tgisMeta.layers[metaRow.table_name]
      ? tgisMeta.layers[metaRow.table_name]
      : null;

    const rawRows = db.prepare(`SELECT * FROM ${qTable};`).all();
    const rows = new Array(rawRows.length);
    for (let i = 0; i < rawRows.length; i++) {
      const obj = rawRows[i];
      const arr = new Array(columns.length);
      for (let c = 0; c < columns.length; c++) {
        const val = obj[columns[c]];
        if (val instanceof Uint8Array) {
          // Ensure clean Uint8Array copy safe for IPC structured clone
          arr[c] = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
        } else if (typeof val === 'bigint') {
          arr[c] = Number(val);
        } else {
          arr[c] = val === undefined ? null : val;
        }
      }
      rows[i] = arr;
    }

    const rawSrs = metaRow.geom_srs_id !== undefined && metaRow.geom_srs_id !== null
      ? Number(metaRow.geom_srs_id)
      : (metaRow.srs_id !== undefined && metaRow.srs_id !== null ? Number(metaRow.srs_id) : 4326);

    return {
      ok: true,
      filePath: resolved,
      fileName: path.basename(resolved),
      tableName: String(metaRow.table_name),
      identifier: metaRow.identifier ? String(metaRow.identifier) : String(metaRow.table_name),
      description: metaRow.description ? String(metaRow.description) : '',
      geomColumn: columns[geomIdx],
      geomIdx,
      geometryType: metaRow.geometry_type_name ? String(metaRow.geometry_type_name).toUpperCase() : 'GEOMETRY',
      srsId: Number.isFinite(rawSrs) ? rawSrs : 4326,
      columns,
      columnTypes,
      layerMeta,
      rows
    };
  } finally {
    try { db.close(); } catch (_) {}
  }
}

const GPKG_WGS84_WKT_MAIN = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';

function parseGpkgBlobEnvelope(blob) {
  if (!blob || blob.byteLength < 8) return null;
  const u8 = blob instanceof Uint8Array ? blob : new Uint8Array(blob);
  if (u8[0] !== 0x47 || u8[1] !== 0x50) return null;
  const flags = u8[3];
  const isEmpty = (flags & 0x10) !== 0;
  if (isEmpty) return { isEmpty: true, minX: null, maxX: null, minY: null, maxY: null };
  const le = (flags & 0x01) === 1;
  const envCode = (flags >> 1) & 0x07;
  if (envCode >= 1 && envCode <= 4 && u8.byteLength >= 40) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return {
      isEmpty: false,
      minX: dv.getFloat64(8, le),
      maxX: dv.getFloat64(16, le),
      minY: dv.getFloat64(24, le),
      maxY: dv.getFloat64(32, le)
    };
  }
  return { isEmpty: false, minX: null, maxX: null, minY: null, maxY: null };
}

function registerGpkgSpatialFunctions(db) {
  if (!db || typeof db.function !== 'function') return;
  try {
    db.function('ST_IsEmpty', (blob) => {
      const env = parseGpkgBlobEnvelope(blob);
      return (!env || env.isEmpty) ? 1 : 0;
    });
    db.function('ST_MinX', (blob) => {
      const env = parseGpkgBlobEnvelope(blob);
      return env && env.minX !== null ? env.minX : null;
    });
    db.function('ST_MaxX', (blob) => {
      const env = parseGpkgBlobEnvelope(blob);
      return env && env.maxX !== null ? env.maxX : null;
    });
    db.function('ST_MinY', (blob) => {
      const env = parseGpkgBlobEnvelope(blob);
      return env && env.minY !== null ? env.minY : null;
    });
    db.function('ST_MaxY', (blob) => {
      const env = parseGpkgBlobEnvelope(blob);
      return env && env.maxY !== null ? env.maxY : null;
    });
  } catch (_) {}
}

function createSafetyBackupForGpkg(resolvedPath) {
  try {
    const backupDir = path.join(app.getPath('userData'), 'gpkg-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const base = path.basename(resolvedPath, '.gpkg').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_').slice(0, 48) || 'gpkg';
    const hash = sha256Hex(resolvedPath.toLowerCase()).slice(0, 8);
    const bakPath = path.join(backupDir, `${base}_${hash}.gpkg.bak`);
    fs.copyFileSync(resolvedPath, bakPath);
    return bakPath;
  } catch (err) {
    console.warn('[TGIS GPKG Backup Warning]', err.message);
    return '';
  }
}

function writeGpkgSingleLayer(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Invalid save payload' };
  }
  const resolved = path.resolve(String(payload.filePath || ''));
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return { ok: false, error: `GeoPackage file not found: ${path.basename(resolved)}` };
  }

  const rawTable = String(payload.tableName || '').trim();
  if (!rawTable || /^gpkg_/i.test(rawTable) || /^sqlite_/i.test(rawTable)) {
    return { ok: false, error: 'Invalid table name (cannot start with gpkg_ or sqlite_)' };
  }

  const columns = Array.isArray(payload.columns) ? payload.columns : [];
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const gpkgGeomName = String(payload.geometryType || 'MULTIPOLYGON').toUpperCase();
  const validGeomNames = new Set(['POINT', 'LINESTRING', 'POLYGON', 'MULTIPOINT', 'MULTILINESTRING', 'MULTIPOLYGON', 'GEOMETRY']);
  const safeGeomName = validGeomNames.has(gpkgGeomName) ? gpkgGeomName : 'MULTIPOLYGON';
  const geomCol = String(payload.geomColumn || 'geom').trim() || 'geom';
  const description = String(payload.description || rawTable);

  const DatabaseSync = getDatabaseSync();
  let db = null;
  let inTx = false;
  let backupPath = '';

  try {
    db = new DatabaseSync(resolved, { readOnly: false });
    db.exec('PRAGMA busy_timeout = 2500;');
    registerGpkgSpatialFunctions(db);

    const hasContents = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_contents' LIMIT 1").get());
    if (!hasContents) {
      return { ok: false, error: 'Not a valid OGC GeoPackage (missing gpkg_contents table)' };
    }

    // Check if target table already exists & inspect its CRS before modifying anything
    const existingContent = db.prepare('SELECT table_name, data_type, identifier, srs_id FROM gpkg_contents WHERE table_name = ? LIMIT 1').get(rawTable);
    const hasGeomCols = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_geometry_columns' LIMIT 1").get());
    const existingGeom = hasGeomCols
      ? db.prepare('SELECT column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns WHERE table_name = ? LIMIT 1').get(rawTable)
      : null;

    if (existingContent && String(existingContent.data_type || '').toLowerCase() !== 'features') {
      return { ok: false, error: `Table "${rawTable}" is not a feature layer (${existingContent.data_type}) and cannot be overwritten` };
    }

    const existingSrsId = existingGeom && existingGeom.srs_id !== null && existingGeom.srs_id !== undefined
      ? Number(existingGeom.srs_id)
      : (existingContent && existingContent.srs_id !== null && existingContent.srs_id !== undefined ? Number(existingContent.srs_id) : 4326);

    if (existingContent && Number.isFinite(existingSrsId) && existingSrsId !== 4326 && !payload.allowCrsChange) {
      let existingSrsName = '';
      try {
        const sRow = db.prepare('SELECT srs_name FROM gpkg_spatial_ref_sys WHERE srs_id = ? LIMIT 1').get(existingSrsId);
        if (sRow && sRow.srs_name) existingSrsName = String(sRow.srs_name);
      } catch (_) {}
      return {
        ok: false,
        needsCrsConfirm: true,
        existingSrsId,
        existingSrsName,
        tableName: rawTable
      };
    }

    // Create silent rotating backup in %APPDATA%\TGIS Studio\gpkg-backups before starting write transaction
    backupPath = createSafetyBackupForGpkg(resolved);

    // Acquire write lock atomically — fails cleanly if QGIS/ArcGIS Pro holds a write lock
    db.exec('BEGIN IMMEDIATE;');
    inTx = true;

    // Ensure EPSG:4326 exists in gpkg_spatial_ref_sys
    const hasSrsTbl = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_spatial_ref_sys' LIMIT 1").get());
    if (hasSrsTbl) {
      const has4326 = db.prepare('SELECT srs_id FROM gpkg_spatial_ref_sys WHERE srs_id = 4326 LIMIT 1').get();
      if (!has4326) {
        db.prepare('INSERT INTO gpkg_spatial_ref_sys (srs_name, srs_id, organization, organization_coordsys_id, definition, description) VALUES (?, ?, ?, ?, ?, ?);')
          .run('WGS 84 geodetic', 4326, 'EPSG', 4326, GPKG_WGS84_WKT_MAIN, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid');
      }
    }

    const qTable = quoteSqlIdentMain(rawTable);
    const qGeomCol = quoteSqlIdentMain(geomCol);

    // Clean up ONLY triggers & R-Tree index belonging to this specific target table (other tables remain 100% untouched!)
    const tblTriggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?;").all(rawTable);
    for (const trg of tblTriggers) {
      db.exec(`DROP TRIGGER IF EXISTS ${quoteSqlIdentMain(trg.name)};`);
    }

    const oldGeomCol = (existingGeom && existingGeom.column_name) ? String(existingGeom.column_name) : geomCol;
    const rtreeNames = new Set([`rtree_${rawTable}_${oldGeomCol}`, `rtree_${rawTable}_${geomCol}`]);
    for (const rtName of rtreeNames) {
      const rtExists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(rtName);
      if (rtExists) {
        db.exec(`DROP TABLE IF EXISTS ${quoteSqlIdentMain(rtName)};`);
      }
    }
    const hasExtTbl = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_extensions' LIMIT 1").get());
    if (hasExtTbl) {
      db.prepare("DELETE FROM gpkg_extensions WHERE table_name = ? AND extension_name = 'gpkg_rtree_index';").run(rawTable);
    }

    // Recreate ONLY the target feature table with current schema
    db.exec(`DROP TABLE IF EXISTS ${qTable};`);

    const safeCols = [];
    const seenCols = new Set(['fid', geomCol.toLowerCase()]);
    for (let idx = 0; idx < columns.length; idx++) {
      const c = columns[idx];
      const sqlCol = String((c && c.sqlCol) || '').trim();
      if (!sqlCol || seenCols.has(sqlCol.toLowerCase())) continue;
      seenCols.add(sqlCol.toLowerCase());
      const t = String((c && c.sqlType) || 'TEXT').toUpperCase();
      const sqlType = (t === 'INTEGER' || t === 'REAL' || t === 'DATE') ? t : 'TEXT';
      safeCols.push({ sqlCol, sqlType, srcIdx: idx });
    }

    const colsSql = safeCols.map((c) => `, ${quoteSqlIdentMain(c.sqlCol)} ${c.sqlType}`).join('');
    db.exec(`CREATE TABLE ${qTable} ("fid" INTEGER PRIMARY KEY AUTOINCREMENT, ${qGeomCol} ${safeGeomName}${colsSql});`);

    const placeholders = ['?'].concat(safeCols.map(() => '?')).join(', ');
    const insertColsSql = [qGeomCol].concat(safeCols.map((c) => quoteSqlIdentMain(c.sqlCol))).join(', ');
    const insStmt = db.prepare(`INSERT INTO ${qTable} (${insertColsSql}) VALUES (${placeholders});`);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let writtenCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const geomBytes = r.geom instanceof Uint8Array ? r.geom : (r.geom ? new Uint8Array(r.geom) : null);
      if (!geomBytes || !geomBytes.byteLength) continue;
      const env = parseGpkgBlobEnvelope(geomBytes);
      if (env && !env.isEmpty && env.minX !== null) {
        if (env.minX < minX) minX = env.minX;
        if (env.minY < minY) minY = env.minY;
        if (env.maxX > maxX) maxX = env.maxX;
        if (env.maxY > maxY) maxY = env.maxY;
      }
      const attrs = Array.isArray(r.values) ? r.values : [];
      const params = [geomBytes];
      for (let ci = 0; ci < safeCols.length; ci++) {
        const v = attrs[safeCols[ci].srcIdx];
        params.push(v === undefined ? null : v);
      }
      insStmt.run(...params);
      writtenCount += 1;
    }

    const nowIso = new Date().toISOString();
    const bMinX = Number.isFinite(minX) ? minX : null;
    const bMinY = Number.isFinite(minY) ? minY : null;
    const bMaxX = Number.isFinite(maxX) ? maxX : null;
    const bMaxY = Number.isFinite(maxY) ? maxY : null;

    if (existingContent) {
      db.prepare(`
        UPDATE gpkg_contents
        SET description = ?, last_change = ?, min_x = ?, min_y = ?, max_x = ?, max_y = ?, srs_id = 4326
        WHERE table_name = ?;
      `).run(description, nowIso, bMinX, bMinY, bMaxX, bMaxY, rawTable);
    } else {
      // Ensure unique identifier in gpkg_contents
      let identifier = rawTable;
      const dupIdent = db.prepare('SELECT table_name FROM gpkg_contents WHERE identifier = ? LIMIT 1').get(identifier);
      if (dupIdent) identifier = `${rawTable}_${Date.now().toString(36)}`;
      db.prepare(`
        INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id)
        VALUES (?, 'features', ?, ?, ?, ?, ?, ?, ?, 4326);
      `).run(rawTable, identifier, description, nowIso, bMinX, bMinY, bMaxX, bMaxY);
    }

    if (hasGeomCols) {
      db.prepare('DELETE FROM gpkg_geometry_columns WHERE table_name = ?;').run(rawTable);
      db.prepare(`
        INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m)
        VALUES (?, ?, ?, 4326, 0, 0);
      `).run(rawTable, geomCol, safeGeomName);
    }

    // Update GDAL/QGIS feature count cache if present
    const hasOgrContents = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gpkg_ogr_contents' LIMIT 1").get());
    if (hasOgrContents) {
      const hasOgrRow = db.prepare('SELECT table_name FROM gpkg_ogr_contents WHERE table_name = ? LIMIT 1').get(rawTable);
      if (hasOgrRow) {
        db.prepare('UPDATE gpkg_ogr_contents SET feature_count = ? WHERE table_name = ?;').run(writtenCount, rawTable);
      } else {
        db.prepare('INSERT INTO gpkg_ogr_contents (table_name, feature_count) VALUES (?, ?);').run(rawTable, writtenCount);
      }
    }

    // Update optional tgis_project_meta entry ONLY for this table if the table already exists
    if (payload.layerMeta && typeof payload.layerMeta === 'object') {
      const existingMeta = readTgisMetaSafe(db);
      if (existingMeta && typeof existingMeta === 'object') {
        if (!existingMeta.layers || typeof existingMeta.layers !== 'object') existingMeta.layers = {};
        existingMeta.layers[rawTable] = payload.layerMeta;
        if (!Array.isArray(existingMeta.layerOrder)) existingMeta.layerOrder = [];
        if (!existingMeta.layerOrder.includes(rawTable)) existingMeta.layerOrder.push(rawTable);
        existingMeta.exportedAt = nowIso;
        db.prepare("UPDATE tgis_project_meta SET value = ? WHERE key = 'tgis_project';").run(JSON.stringify(existingMeta));
      }
    }

    db.exec('COMMIT;');
    inTx = false;
    // Flush WAL frames into main .gpkg file if the database uses WAL journal mode
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch (_) {}

    return {
      ok: true,
      filePath: resolved,
      fileName: path.basename(resolved),
      tableName: rawTable,
      geomColumn: geomCol,
      geometryType: safeGeomName,
      srsId: 4326,
      featureCount: writtenCount,
      overwritten: Boolean(existingContent),
      backupPath
    };
  } catch (err) {
    if (inTx && db) {
      try { db.exec('ROLLBACK;'); } catch (_) {}
    }
    const rawMsg = err && err.message ? err.message : String(err);
    const isLocked = /busy|locked|readonly|permission|eperm|ebusy/i.test(rawMsg);
    return {
      ok: false,
      locked: isLocked,
      error: isLocked
        ? `Cannot save: "${path.basename(resolved)}" is locked by another application (e.g. QGIS / ArcGIS Pro). Close or exit Edit mode and try again.`
        : `Failed to write GeoPackage: ${rawMsg}`
    };
  } finally {
    if (db) {
      try { db.close(); } catch (_) {}
    }
  }
}

function getCatalogFoldersList() {
  const cfg = loadDesktopConfig();
  const seen = new Set();
  const out = [];
  for (const raw of cfg.catalogFolders || []) {
    if (!raw || typeof raw !== 'string') continue;
    const resolved = path.resolve(raw);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      path: resolved,
      name: path.basename(resolved) || resolved,
      exists: isExistingDir(resolved)
    });
  }
  return out;
}

async function listCatalogDirectory(dirPath) {
  const resolved = path.resolve(String(dirPath || ''));
  if (!isExistingDir(resolved)) {
    return { ok: false, error: `Folder not found: ${resolved}` };
  }
  const entries = await fs.promises.readdir(resolved, { withFileTypes: true });
  const folders = [];
  const files = [];

  for (const entry of entries) {
    const name = entry.name;
    if (!name || name.startsWith('.')) continue;
    const lower = name.toLowerCase();
    if (CATALOG_IGNORE_NAMES.has(lower)) continue;
    if (lower.endsWith('.gpkg-wal') || lower.endsWith('.gpkg-shm') || lower.endsWith('.gpkg-journal')) continue;

    const full = path.join(resolved, name);
    if (entry.isDirectory()) {
      folders.push({ name, path: full });
      continue;
    }
    if (entry.isFile()) {
      const ext = path.extname(lower);
      if (!CATALOG_GIS_EXTS.has(ext)) continue;
      let size = 0;
      let mtimeMs = 0;
      try {
        const st = await fs.promises.stat(full);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch (_) {}
      files.push({
        name,
        path: full,
        ext,
        kind: ext === '.gpkg' ? 'gpkg' : 'gis',
        size,
        mtimeMs
      });
    }
  }

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  folders.sort((a, b) => collator.compare(a.name, b.name));
  files.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'gpkg' ? -1 : 1;
    return collator.compare(a.name, b.name);
  });

  return { ok: true, dirPath: resolved, folders, files };
}

async function readCatalogGisFile(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return { ok: false, error: `File not found: ${path.basename(resolved)}` };
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!SUPPORTED_GIS_EXTS.has(ext)) {
    return { ok: false, error: `Unsupported file extension ${ext}` };
  }

  const targets = [resolved];
  if (ext === '.shp') {
    const baseNoExt = resolved.slice(0, -4);
    for (const sideExt of ['.dbf', '.prj', '.cpg']) {
      const cand = baseNoExt + sideExt;
      if (fs.existsSync(cand) && !fs.statSync(cand).isDirectory()) {
        targets.push(cand);
      }
    }
  }

  const files = [];
  for (const fp of targets) {
    const buf = await fs.promises.readFile(fp);
    files.push({
      name: path.basename(fp),
      mimeType: getMimeType(fp),
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    });
  }
  return { ok: true, files };
}

const approvedCatalogPaths = new Set();

function normalizeCatalogPathKey(rawPath) {
  const resolved = path.resolve(String(rawPath || ''));
  let canonical = resolved;
  try {
    if (fs.existsSync(resolved)) {
      canonical = fs.realpathSync(resolved);
    } else {
      const parent = path.dirname(resolved);
      if (parent && parent !== resolved && fs.existsSync(parent)) {
        canonical = path.join(fs.realpathSync(parent), path.basename(resolved));
      }
    }
  } catch (_) {}
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function approveCatalogPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return;
  approvedCatalogPaths.add(normalizeCatalogPathKey(filePath));
}

function isPathInsideRoot(targetKey, rootKey) {
  if (!targetKey || !rootKey) return false;
  if (targetKey === rootKey) return true;
  const rel = path.relative(rootKey, targetKey);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertCatalogPathAllowed(targetPath, opts) {
  const raw = String(targetPath || '').trim();
  if (!raw) throw new Error('File or folder path is required');
  const targetKey = normalizeCatalogPathKey(raw);
  if (approvedCatalogPaths.has(targetKey)) {
    return path.resolve(raw);
  }
  const cfg = loadDesktopConfig();
  const roots = Array.isArray(cfg.catalogFolders) ? cfg.catalogFolders : [];
  for (let i = 0; i < roots.length; i++) {
    const r = String(roots[i] || '').trim();
    if (!r) continue;
    const rootKey = normalizeCatalogPathKey(r);
    if (isPathInsideRoot(targetKey, rootKey)) {
      return path.resolve(raw);
    }
  }
  const allowApprovedParent = opts && opts.allowApprovedSibling;
  if (allowApprovedParent) {
    const parentKey = normalizeCatalogPathKey(path.dirname(raw));
    for (const ap of approvedCatalogPaths) {
      if (normalizeCatalogPathKey(path.dirname(ap)) === parentKey) {
        return path.resolve(raw);
      }
    }
  }
  throw new Error('Access denied: path is outside connected Catalog folders');
}

function registerIpcHandlers() {
  ipcMain.handle('tgis:save-file', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const filename = path.basename(String((payload && payload.filename) || 'TGIS_Export')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_') || 'TGIS_Export';
    const category = (payload && payload.category) || (path.extname(filename).toLowerCase() === '.gpkg' ? 'gpkg' : 'default');
    const startDir = resolveSaveDir(payload && payload.defaultDir, category);
    const dialogTitle = (payload && payload.title) || (category === 'gpkg'
      ? 'Save GeoPackage (.gpkg) — TGIS'
      : 'Save File — TGIS - GEOWORKSPACE');
    const saveRes = await dialog.showSaveDialog(win, {
      title: dialogTitle,
      defaultPath: path.join(startDir, filename),
      filters: buildSaveFilters(filename)
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, cancelled: true };
    }
    let outPath = saveRes.filePath;
    if (category === 'gpkg' && !outPath.toLowerCase().endsWith('.gpkg')) {
      outPath += '.gpkg';
    }
    rememberSaveDir(outPath, category);
    approveCatalogPath(outPath);
    const bytes = payload && payload.bytes ? Buffer.from(payload.bytes) : Buffer.alloc(0);
    await fs.promises.writeFile(outPath, bytes);
    return { ok: true, filePath: outPath, dirPath: path.dirname(outPath) };
  });

  ipcMain.handle('tgis:get-last-gpkg-dir', () => {
    return { ok: true, dirPath: resolveSaveDir('', 'gpkg') };
  });

  ipcMain.handle('tgis:catalog-get-folders', () => {
    return { ok: true, folders: getCatalogFoldersList() };
  });

  ipcMain.handle('tgis:catalog-pick-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const res = await dialog.showOpenDialog(win, {
      title: 'Add Folder Connection — TGIS',
      defaultPath: resolveSaveDir('', 'gpkg'),
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) {
      return { ok: false, cancelled: true };
    }
    const picked = path.resolve(res.filePaths[0]);
    const cfg = loadDesktopConfig();
    const list = Array.isArray(cfg.catalogFolders) ? cfg.catalogFolders.slice() : [];
    const normKey = process.platform === 'win32' ? picked.toLowerCase() : picked;
    const existsAlready = list.some((p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)) === normKey);
    if (!existsAlready) {
      list.push(picked);
      saveDesktopConfig({ catalogFolders: list });
    }
    return {
      ok: true,
      added: { path: picked, name: path.basename(picked) || picked, exists: true },
      folders: getCatalogFoldersList()
    };
  });

  ipcMain.handle('tgis:catalog-remove-folder', (_event, folderPath) => {
    const target = path.resolve(String(folderPath || ''));
    const targetKey = process.platform === 'win32' ? target.toLowerCase() : target;
    const cfg = loadDesktopConfig();
    const nextList = (cfg.catalogFolders || []).filter((p) => {
      const k = process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
      return k !== targetKey;
    });
    saveDesktopConfig({ catalogFolders: nextList });
    return { ok: true, folders: getCatalogFoldersList() };
  });

  ipcMain.handle('tgis:catalog-list-dir', async (_event, dirPath) => {
    try {
      const safeDir = assertCatalogPathAllowed(dirPath);
      return await listCatalogDirectory(safeDir);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tgis:catalog-inspect-gpkg', async (_event, filePath) => {
    try {
      const safePath = assertCatalogPathAllowed(filePath);
      return inspectGpkgMetadata(safePath);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tgis:catalog-read-gpkg-layer', async (_event, payload) => {
    try {
      const fp = assertCatalogPathAllowed(payload && payload.filePath);
      const tbl = payload && payload.tableName;
      return readGpkgSingleLayer(fp, tbl);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tgis:catalog-write-gpkg-layer', async (_event, payload) => {
    try {
      const fp = assertCatalogPathAllowed(payload && payload.filePath);
      return writeGpkgSingleLayer({ ...(payload || {}), filePath: fp });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tgis:catalog-read-gis-file', async (_event, filePath) => {
    try {
      const safePath = assertCatalogPathAllowed(filePath, { allowApprovedSibling: true });
      return await readCatalogGisFile(safePath);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tgis:catalog-reveal-path', async (_event, targetPath) => {
    try {
      const resolved = assertCatalogPathAllowed(targetPath);
      if (!fs.existsSync(resolved)) return { ok: false, error: 'File or folder not found' };
      shell.showItemInFolder(resolved);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('tgis:export-pdf', async (event, options) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    return await handleExportPdf(win, options);
  });

  ipcMain.handle('tgis:open-data-folder', async () => {
    await shell.openPath(app.getPath('userData'));
    return { ok: true, path: app.getPath('userData') };
  });

  ipcMain.handle('tgis:websync-status', () => getWebSyncStatus());

  ipcMain.handle('tgis:websync-set-url', (_event, rawUrl) => {
    try {
      const normalized = normalizeSyncBaseUrl(rawUrl);
      saveDesktopConfig({ webSyncUrl: normalized });
      return { ok: true, url: normalized };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('tgis:websync-check', async (_event, opts) => {
    return await checkWebUpdate(opts || {});
  });

  ipcMain.handle('tgis:websync-reset', async () => {
    return await resetWebCache();
  });

  ipcMain.on('tgis:renderer-ready', () => {
    if (pendingExternalPaths.length) {
      const batch = pendingExternalPaths.splice(0, pendingExternalPaths.length);
      sendFilesToMainWindow(batch);
    }
  });
}

// Single-instance lock so double-clicking GIS files reuses the running TGIS window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    createMainWindow();
    const files = extractCliFilePaths(commandLine);
    if (files.length) sendFilesToMainWindow(files);
  });

  pendingExternalPaths.push(...extractCliFilePaths(process.argv.slice(1)));

  app.whenReady().then(() => {
    // Match TGIS light glass aesthetic on Windows 10/11 title bar
    nativeTheme.themeSource = 'light';
    registerAppProtocol();
    registerIpcHandlers();
    buildAppMenu();
    createMainWindow();

    // Background Auto Web-Sync check 3 seconds after launch (silent when offline or unconfigured)
    if (process.env.TGIS_SMOKE_TEST !== '1') {
      setTimeout(() => {
        const st = getWebSyncStatus();
        if (st.url) {
          checkWebUpdate({ manual: false }).catch(() => {});
        }
      }, 3000);
    }

    // Smoke-test mode for automated verification: verify index.html + Union Layout + Toolbox Flight Index + offline assets
    if (process.env.TGIS_SMOKE_TEST === '1') {
      const consoleErrors = [];
      mainWindow.webContents.on('console-message', (ev, level, message) => {
        const lvl = typeof level === 'number' ? level : (ev && typeof ev.level === 'string' ? (ev.level === 'error' ? 3 : 0) : 0);
        const msg = typeof message === 'string' ? message : (ev && ev.message) || '';
        if (lvl >= 3) consoleErrors.push(msg);
      });
      mainWindow.webContents.once('did-finish-load', async () => {
        try {
          await new Promise((r) => setTimeout(r, 350));
          const check = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const provResp = await fetch('./province.json');
              const l7018Resp = await fetch('./index_l7018.json');
              const wasmResp = await fetch('./vendor/sqljs/sql-wasm.wasm');
              const polyResp = await fetch('./vendor/polygon-clipping/polygon-clipping.umd.min.js');
              const fontResp = await fetch('./vendor/fonts/fonts.css');
              const uiV2FontResp = await fetch('./vendor/fonts/ui-v2-fonts.css');
              const iconFontResp = await fetch('./vendor/fonts/font_24.woff2');
              const wsCssResp = await fetch('./css/workspace.css');
              const fiCssResp = await fetch('./css/flight-index.css');
              const workerResp = await fetch('./js/gis-worker.js');
              const markResp = await fetch('./icons/tgis-mark.svg');
              const bridgeResp = await fetch('./js/tgis-bridge.js');
              const unionResp = await fetch('./js/layout-union.js');
              const fiResp = await fetch('./flight-index.html');
              const syncSt = await window.tgisDesktop.getWebSyncStatus();

              const hasExtLabels = Boolean(
                document.getElementById('lbl-font-select') &&
                document.getElementById('lbl-bg-enabled-chk') &&
                document.getElementById('lbl-overlap-chk') &&
                document.getElementById('lbl-rotation')
              );
              const hasFlightTab = Boolean(
                document.getElementById('btn-tb-tab-fi') &&
                document.getElementById('btn-launch-flight-editor') &&
                document.getElementById('fi-tb-planned-layer')
              );
              const hasUnionLayoutBtns = Boolean(
                document.getElementById('btn-add-north-box') &&
                document.getElementById('btn-add-grid-box') &&
                document.getElementById('btn-add-scale-box') &&
                document.getElementById('btn-add-image-box') &&
                document.getElementById('btn-add-frame-box') &&
                document.getElementById('btn-open-layout-tpls') &&
                document.getElementById('btn-export-pdf') &&
                document.getElementById('rep-rotation-select') &&
                document.getElementById('pb-enabled-chk')
              );
              const noRoomSwitcher = !document.getElementById('office-room-switcher');

              // Verify PC Desktop Catalog Panel UI + iPad isolation gate
              const catTabBtn = document.getElementById('btn-right-tab-catalog');
              const inspTabBtn = document.getElementById('btn-right-tab-inspector');
              const catPane = document.getElementById('right-pane-catalog');
              const inspPane = document.getElementById('right-pane-inspector');
              const catRailBtn = document.getElementById('btn-rail-catalog');
              const newBlankBtn = document.getElementById('btn-export-new-blank-gpkg');
              const hasCatalogUi = Boolean(catTabBtn && inspTabBtn && catPane && inspPane && catRailBtn && newBlankBtn);
              let catalogTabSwitchOk = false;
              let ipadIsolationOk = false;
              if (hasCatalogUi) {
                catTabBtn.click();
                const catVisible = !catPane.classList.contains('hidden') && getComputedStyle(catPane).display !== 'none';
                // Test Expand -> Collapse -> Re-Expand cycle on connected folder, subfolder, and .gpkg if present
                let treeReexpandOk = true;
                await new Promise(r => setTimeout(r, 180));
                const rootRow = document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="root"]');
                if (rootRow) {
                  // Ensure expanded first
                  if (!rootRow.classList.contains('is-expanded')) {
                    rootRow.click();
                    await new Promise(r => setTimeout(r, 160));
                  }
                  const subRow = document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="folder"]');
                  if (subRow) {
                    const subPath = subRow.dataset.catPath;
                    // 1) Expand subfolder
                    subRow.click();
                    await new Promise(r => setTimeout(r, 160));
                    const gpkgRow1 = document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="gpkg"]');
                    // 2) Collapse subfolder
                    document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="folder"]').click();
                    await new Promise(r => setTimeout(r, 80));
                    const gpkgHiddenAfterCollapse = !document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="gpkg"]');
                    // 3) Re-expand subfolder (cached!)
                    document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="folder"]').click();
                    await new Promise(r => setTimeout(r, 120));
                    const gpkgRow2 = document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="gpkg"]');
                    let gpkgCycleOk = true;
                    if (gpkgRow2) {
                      gpkgRow2.click(); // expand gpkg
                      await new Promise(r => setTimeout(r, 180));
                      const lyr1 = Boolean(document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="layer"]'));
                      document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="gpkg"]').click(); // collapse gpkg
                      await new Promise(r => setTimeout(r, 80));
                      const lyrHidden = !document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="layer"]');
                      document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="gpkg"]').click(); // re-expand gpkg (cached!)
                      await new Promise(r => setTimeout(r, 100));
                      const lyr2 = Boolean(document.querySelector('#catalog-tree-root .cat-row[data-cat-kind="layer"]'));
                      gpkgCycleOk = lyr1 && lyrHidden && lyr2;
                    }
                    treeReexpandOk = Boolean(subPath && gpkgRow1 && gpkgHiddenAfterCollapse && gpkgRow2 && gpkgCycleOk);
                  }
                }
                inspTabBtn.click();
                const inspVisible = !inspPane.classList.contains('hidden') && catPane.classList.contains('hidden');
                catalogTabSwitchOk = catVisible && inspVisible && treeReexpandOk;

                // Simulate iPad Safari runtime attribute and confirm all desktop-only UI is strictly display:none
                const prevRt = document.documentElement.dataset.tgisRuntime;
                document.documentElement.dataset.tgisRuntime = 'ipad-browser';
                const tabsEl = document.querySelector('.right-dock-tabs');
                const saveBarEl = document.getElementById('desktop-gpkg-save-bar');
                ipadIsolationOk =
                  getComputedStyle(tabsEl).display === 'none' &&
                  getComputedStyle(catPane).display === 'none' &&
                  getComputedStyle(catRailBtn).display === 'none' &&
                  getComputedStyle(newBlankBtn).display === 'none' &&
                  getComputedStyle(saveBarEl).display === 'none';
                document.documentElement.dataset.tgisRuntime = prevRt;
              }

              // Optional end-to-end read-only + write-back GPKG IPC test when env vars are set
              const testGpkgPath = ${JSON.stringify(process.env.TGIS_TEST_GPKG || '')};
              const testGpkgCopyPath = ${JSON.stringify(process.env.TGIS_TEST_GPKG_COPY || '')};
              let catalogGpkgE2e = null;
              if (testGpkgPath && window.tgisDesktop && typeof window.tgisDesktop.catalogInspectGpkg === 'function') {
                const inspRes = await window.tgisDesktop.catalogInspectGpkg(testGpkgPath);
                const fbRes = await window.tgisDesktop.catalogReadGpkgLayer(testGpkgPath, 'Flight_Blocks');
                const grpRes = await window.tgisDesktop.catalogReadGpkgLayer(testGpkgPath, 'GROUP');
                const provRes = await window.tgisDesktop.catalogReadGpkgLayer(testGpkgPath, 'province_2556');
                const beforeLyrCount = (currentProject().layers || []).length;
                const lyrFb = importGpkgSingleLayerPayload(fbRes, { zoom: true });
                const lyrGrp = importGpkgSingleLayerPayload(grpRes, { zoom: false });
                const lyrProv = importGpkgSingleLayerPayload(provRes, { zoom: false });
                const afterLyrCount = (currentProject().layers || []).length;
                catalogGpkgE2e = {
                  inspectOk: Boolean(inspRes && inspRes.ok && inspRes.layers.length === 9),
                  addedCount: afterLyrCount - beforeLyrCount,
                  fbFeatures: lyrFb ? lyrFb.features.length : 0,
                  grpFeatures: lyrGrp ? lyrGrp.features.length : 0,
                  provFeatures: lyrProv ? lyrProv.features.length : 0
                };
              }
              let writeBackE2e = null;
              if (testGpkgCopyPath && typeof saveLayerToLocalGpkgDesktop === 'function') {
                const fbRead = await window.tgisDesktop.catalogReadGpkgLayer(testGpkgCopyPath, 'Flight_Blocks');
                const lyrEdit = importGpkgSingleLayerPayload(fbRead, { zoom: false });
                const saveBarShown = !document.getElementById('desktop-gpkg-save-bar').classList.contains('hidden');
                // Edit existing feature attribute + add 1 new polygon feature
                if (lyrEdit && lyrEdit.features.length) {
                  lyrEdit.features[0].properties.test_note = 'ทดสอบเซฟทับ_2026';
                  lyrEdit.features.push({
                    type: 'Feature',
                    properties: { uid: 'feat_new_test_1', deleted: false, test_note: 'แปลงใหม่ที่เพิ่ม' },
                    geometry: { type: 'MultiPolygon', coordinates: [[[[100.1, 14.1], [100.2, 14.1], [100.2, 14.2], [100.1, 14.2], [100.1, 14.1]]]] }
                  });
                }
                const owRes = await saveLayerToLocalGpkgDesktop(lyrEdit, {});
                const reRead = await window.tgisDesktop.catalogReadGpkgLayer(testGpkgCopyPath, 'Flight_Blocks');
                // Append new layer into same .gpkg
                const appendRes = await saveLayerToLocalGpkgDesktop(lyrEdit, { filePath: testGpkgCopyPath, tableName: 'New_Survey_2026' });
                const inspAfter = await window.tgisDesktop.catalogInspectGpkg(testGpkgCopyPath);
                // Verify CRS guard on province_2556 (EPSG:24047)
                const crsGuardRes = await saveLayerToLocalGpkgDesktop(lyrEdit, { filePath: testGpkgCopyPath, tableName: 'province_2556' });
                writeBackE2e = {
                  saveBarShown,
                  overwriteOk: Boolean(owRes && owRes.ok && owRes.overwritten && owRes.featureCount === 11),
                  backupCreated: Boolean(owRes && owRes.backupPath),
                  reReadCount: reRead && reRead.rows ? reRead.rows.length : 0,
                  thaiAttrPreserved: Boolean(reRead && reRead.columns && reRead.rows && reRead.rows[0][reRead.columns.indexOf('test_note')] === 'ทดสอบเซฟทับ_2026'),
                  appendOk: Boolean(appendRes && appendRes.ok && !appendRes.overwritten),
                  totalLayersAfterAppend: inspAfter && inspAfter.layers ? inspAfter.layers.length : 0,
                  crsGuardTriggered: Boolean(crsGuardRes && crsGuardRes.needsCrsConfirm && crsGuardRes.existingSrsId === 24047)
                };
              }

              // Test zoom persistence across Map -> Layout -> Map tab switch + localStorage mapView + Union Layout rendering
              document.getElementById('btn-zoom-in').click();
              document.getElementById('btn-zoom-in').click();
              await new Promise(r => setTimeout(r, 320));
              const mvBefore = localStorage.getItem('tgis_mapview_v1') || '';
              const mapViewStored = Boolean(mvBefore);
              document.getElementById('tab-layout').click();
              await new Promise(r => setTimeout(r, 150));
              // Exercise Union Layout element additions & border toggle
              document.getElementById('btn-add-north-box').click();
              document.getElementById('btn-add-grid-box').click();
              document.getElementById('btn-add-scale-box').click();
              await new Promise(r => setTimeout(r, 120));
              const layoutBoxesCount = document.querySelectorAll('#report-elements > g').length;
              document.getElementById('tab-map').click();
              await new Promise(r => setTimeout(r, 150));
              const mvAfter = localStorage.getItem('tgis_mapview_v1') || '';

              return {
                title: document.title,
                runtime: window.TGISPlatform && window.TGISPlatform.getRuntimeName(),
                isDesktop: window.TGISPlatform && window.TGISPlatform.isDesktopApp(),
                hasGeo: Boolean(window.TGISGeo),
                hasNotam: Boolean(window.TGISNotam),
                hasIO: Boolean(window.TGISIO),
                hasAttrStudio: Boolean(window.TGISAttrStudio),
                hasSpatial: Boolean(window.TGISSpatialIndex),
                hasZip: Boolean(window.TGISZip),
                hasStorageIdb: Boolean(window.TGISStorage),
                hasBasemap: Boolean(window.TGISBasemap),
                hasOfficeBridge: Boolean(window.TGISBridge && typeof window.TGISBridge.buildFlightIndexHandoff === 'function'),
                hasLayoutUnion: Boolean(window.TGISLayoutUnion && typeof window.TGISLayoutUnion.drawExtraElementCanvas === 'function'),
                hasExportPdfHook: typeof window.__tgisExportReportPdf === 'function',
                hasExtLabels,
                hasFlightTab,
                hasUnionLayoutBtns,
                noRoomSwitcher,
                hasCatalogUi,
                catalogTabSwitchOk,
                ipadIsolationOk,
                catalogGpkgE2e,
                writeBackE2e,
                mapViewStored,
                layoutBoxesCount,
                layoutBoxesAdded: layoutBoxesCount >= 3,
                zoomLockedAcrossLayout: Boolean(mvBefore && mvBefore === mvAfter),
                provinceOk: provResp.ok,
                l7018Ok: l7018Resp.ok,
                wasmOk: wasmResp.ok,
                polyOk: polyResp.ok,
                fontOk: fontResp.ok,
                uiV2FontOk: uiV2FontResp.ok,
                iconFontOk: iconFontResp.ok,
                wsCssOk: wsCssResp.ok,
                fiCssOk: fiCssResp.ok,
                workerFileOk: workerResp.ok,
                markSvgOk: markResp.ok,
                officeBridgeFileOk: bridgeResp.ok,
                layoutUnionFileOk: unionResp.ok,
                flightIndexPageOk: fiResp.ok,
                webSyncReady: Boolean(syncSt && typeof syncSt.hasCache === 'boolean')
              };
            })()
          `);
          // Also navigate to flight-index.html to verify full Flight Index Studio (Map/Layout + Multi-Block New Project + Export)
          await mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/flight-index.html`);
          await new Promise((r) => setTimeout(r, 350));
          const fiCheck = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const seg = document.querySelector('.seg-control');
              const jpgBtn = document.getElementById('btn-export-jpg');
              const pdfBtn = document.getElementById('btn-export-pdf-top');
              const sel = document.getElementById('project-select');
              const beforeCount = sel ? sel.options.length : 0;

              // Test switching to Flight Index Layout mode
              document.getElementById('mode-btn-layout').click();
              await new Promise(r => setTimeout(r, 120));
              const fiLayoutActivated = !document.getElementById('workspace-layout').classList.contains('hidden');
              document.getElementById('mode-btn-map').click();
              await new Promise(r => setTimeout(r, 80));

              // Test clicking '+' New Project / Block button in Electron (uses TGISPlatform.promptText modal)
              document.getElementById('btn-new-proj').click();
              await new Promise(r => setTimeout(r, 80));
              const modal = document.getElementById('tgis-prompt-modal');
              let fiNewBlockCreated = false;
              if (modal) {
                const inp = modal.querySelector('input');
                const okBtn = modal.querySelectorAll('button')[1];
                if (inp) inp.value = 'Block Smoke Test';
                if (okBtn) okBtn.click();
                await new Promise(r => setTimeout(r, 180));
                fiNewBlockCreated = sel && sel.options.length === beforeCount + 1;
              }

              return {
                fiTitle: document.title,
                hasBackToMap: Boolean(document.querySelector('a.brand-link[href="./index.html"]')),
                fiLayoutToggleVisible: Boolean(seg && !seg.classList.contains('hidden')),
                fiLayoutActivated,
                fiExportJpgVisible: Boolean(jpgBtn && !jpgBtn.classList.contains('hidden')),
                fiExportPdfVisible: Boolean(pdfBtn && !pdfBtn.classList.contains('hidden')),
                fiNewBlockCreated,
                hasAddToMap: Boolean(document.getElementById('btn-send-overview')),
                hasEndpointOpt: Boolean(document.getElementById('chk-so-endpoints')),
                hasLayoutOpt: Boolean(document.getElementById('chk-so-layout')),
                hasEoOpt: Boolean(document.getElementById('chk-so-eo')),
                hasPromptBridge: Boolean(window.TGISPlatform && typeof window.TGISPlatform.promptText === 'function'),
                hasFlightEngine: Boolean(window.TGISFlightIndex)
              };
            })()
          `);
          Object.assign(check, fiCheck);
          check.consoleErrors = consoleErrors;
          check.zeroConsoleErrors = consoleErrors.length === 0;
          console.log('SMOKE_TEST_RESULT:' + JSON.stringify(check));
          if (!check.zeroConsoleErrors) process.exitCode = 1;
        } catch (err) {
          console.error('SMOKE_TEST_ERROR:', err);
          process.exitCode = 1;
        } finally {
          setTimeout(() => app.quit(), 300);
        }
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
}
