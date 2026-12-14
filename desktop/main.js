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
    webSyncUrl: String(pkgMeta.tgisWebSyncUrl || '').trim()
  };
  try {
    const cfgPath = getConfigPath();
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return { ...defaults, ...parsed };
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
    throw new Error('รูปแบบ URL ไม่ถูกต้อง (ต้องขึ้นต้นด้วย https://)');
  }
  const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new Error('เพื่อความปลอดภัย รองรับเฉพาะ https:// (หรือ http://localhost สำหรับทดสอบ)');
  }
  // Strip trailing index.html or flight-index.html if user pasted full page URL
  let p = u.pathname || '/';
  p = p.replace(/\/(index|flight-index)\.html$/i, '/');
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
    return { ok: false, error: 'กำลังตรวจสอบอัปเดตอยู่แล้ว' };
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
    return { ok: false, notConfigured: true, error: 'ยังไม่ได้ตั้งค่า Web Update URL' };
  }

  syncInProgress = true;
  const stagingDir = path.join(app.getPath('userData'), 'web-cache-staging');
  try {
    // 1) Fetch remote sw.js to read version & file manifest
    const bust = `?t=${Date.now()}`;
    const swResp = await fetchWithTimeout(`${baseUrl}sw.js${bust}`, 12000);
    if (!swResp.ok) {
      throw new Error(`โหลด sw.js ไม่สำเร็จ (HTTP ${swResp.status})`);
    }
    const swText = await swResp.text();
    const parsed = parseSwManifest(swText);
    const swHash = sha256Hex(swText);

    // Also fingerprint index.html & flight-index.html headers so updates are caught even if CACHE_NAME wasn't bumped
    let pageStamp = '';
    for (const corePage of ['index.html', 'flight-index.html']) {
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
      'index.html', 'flight-index.html', 'manifest.json', 'sw.js',
      'css/tokens.css', 'css/base.css', 'css/components.css',
      'css/workspace.css', 'css/modals.css', 'css/layout-print.css', 'css/flight-index.css',
      'js/platform-bridge.js', 'js/spatial-index.js', 'js/zip-utils.js', 'js/storage-idb.js',
      'js/basemap-tiles.js', 'js/gis-worker.js', 'js/geometry-core.js', 'js/geoprocessing.js',
      'js/notam.js', 'js/attribute-studio.js', 'js/io-formats.js', 'js/cloud-hub.js', 'js/tgis-bridge.js',
      'js/field-tools.js', 'js/flight-index.js', 'js/layout-union.js',
      'js/app/state-store.js', 'js/app/map-engine.js', 'js/app/layout-studio.js',
      'js/app/attribute-panel.js', 'js/app/io-cloud-bridge.js', 'js/app/ui-controllers.js',
      'js/flight/fi-state.js', 'js/flight/fi-map-renderer.js', 'js/flight/fi-layout-composer.js',
      'js/flight/fi-export.js', 'js/flight/fi-ui.js',
      'cloud/TGIS_Drive_Bridge.gs'
    ];
    const manifestFiles = parsed.files.length ? parsed.files : defaultCore;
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
            throw new Error(`โหลด ${rel} ไม่สำเร็จ (HTTP ${resp.status})`);
          }
          continue;
        }
        buf = Buffer.from(await resp.arrayBuffer());
      }

      // Sanity check HTML & JS files aren't a 404/error page
      const headSample = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
      if (rel === 'index.html' || rel === 'flight-index.html') {
        if (!headSample.includes('<!doctype html') && !headSample.includes('<html')) {
          throw new Error(`ไฟล์ ${rel} จากเว็บไม่ใช่ HTML ที่ถูกต้อง`);
        }
      } else if (rel.endsWith('.js')) {
        if (headSample.startsWith('<!doctype html') || headSample.startsWith('<html')) {
          throw new Error(`ไฟล์สคริปต์ ${rel} จากเว็บเสียหาย (ได้รับหน้า HTML 404)`);
        }
      } else if (rel.endsWith('.css')) {
        if (headSample.startsWith('<!doctype html') || headSample.startsWith('<html')) {
          throw new Error(`ไฟล์สไตล์ ${rel} จากเว็บเสียหาย (ได้รับหน้า HTML 404)`);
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
      throw new Error('ไม่พบ index.html ในชุดอัปเดต');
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
    title: 'เปิดไฟล์ GIS ใน TGIS - GEOWORKSPACE',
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
    backgroundColor: '#edf3f7',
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
                message: 'ไม่สามารถตรวจสอบอัปเดตจากเว็บได้',
                detail: `${res.error}\n\nURL: ${status.url}`
              });
            } else if (!res.updated) {
              dialog.showMessageBox(win, {
                type: 'info',
                title: 'Web Update Check',
                message: 'TGIS เป็นเวอร์ชันล่าสุดแล้ว',
                detail: `เวอร์ชัน: ${res.version}\nURL: ${status.url}`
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
          label: 'Reset Web Cache (กลับไปใช้ไฟล์ในตัว .exe)',
          click: async (_item, focusedWin) => {
            const win = focusedWin || mainWindow;
            const confirm = await dialog.showMessageBox(win, {
              type: 'question',
              buttons: ['ยกเลิก', 'รีเซ็ตและรีโหลด'],
              defaultId: 0,
              title: 'Reset Web Cache',
              message: 'ต้องการล้างแคชอัปเดตจากเว็บและกลับไปใช้ไฟล์เริ่มต้นในตัว .exe ใช่ไหม?',
              detail: 'ข้อมูลโปรเจกต์ใน IndexedDB และโปรไฟล์ Cloud Hub จะไม่ถูกลบ'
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
                `Web Sync URL: ${sync.url || '(ยังไม่ตั้งค่า — ใช้โหมดออฟไลน์ในตัว .exe)'}`,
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

  const saveRes = await dialog.showSaveDialog(win, {
    title: 'บันทึกไฟล์ PDF จาก TGIS - GEOWORKSPACE',
    defaultPath: path.join(lastSaveDir, defaultName),
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
  });
  if (saveRes.canceled || !saveRes.filePath) {
    return { ok: false, cancelled: true };
  }

  lastSaveDir = path.dirname(saveRes.filePath);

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

function registerIpcHandlers() {
  ipcMain.handle('tgis:save-file', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const filename = path.basename(String((payload && payload.filename) || 'TGIS_Export')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_') || 'TGIS_Export';
    const saveRes = await dialog.showSaveDialog(win, {
      title: 'บันทึกไฟล์จาก TGIS - GEOWORKSPACE',
      defaultPath: path.join(lastSaveDir, filename),
      filters: buildSaveFilters(filename)
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, cancelled: true };
    }
    lastSaveDir = path.dirname(saveRes.filePath);
    const bytes = payload && payload.bytes ? Buffer.from(payload.bytes) : Buffer.alloc(0);
    await fs.promises.writeFile(saveRes.filePath, bytes);
    return { ok: true, filePath: saveRes.filePath };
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
              const iconFontResp = await fetch('./vendor/fonts/font_24.woff2');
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

              // Test zoom persistence across Map -> Layout -> Map tab switch + localStorage mapView + Union Layout rendering
              document.getElementById('btn-zoom-in').click();
              document.getElementById('btn-zoom-in').click();
              await new Promise(r => setTimeout(r, 320));
              const mapViewStored = Boolean(localStorage.getItem('tgis_mapview_v1'));
              const zoomBefore = (document.getElementById('map-world') && document.getElementById('map-world').getAttribute('transform')) || '';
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
              const zoomAfter = (document.getElementById('map-world') && document.getElementById('map-world').getAttribute('transform')) || '';

              return {
                title: document.title,
                runtime: window.TGISPlatform && window.TGISPlatform.getRuntimeName(),
                isDesktop: window.TGISPlatform && window.TGISPlatform.isDesktopApp(),
                hasGeo: Boolean(window.TGISGeo),
                hasNotam: Boolean(window.TGISNotam),
                hasIO: Boolean(window.TGISIO),
                hasOfficeBridge: Boolean(window.TGISBridge && typeof window.TGISBridge.buildFlightIndexHandoff === 'function'),
                hasLayoutUnion: Boolean(window.TGISLayoutUnion && typeof window.TGISLayoutUnion.drawExtraElementCanvas === 'function'),
                hasExportPdfHook: typeof window.__tgisExportReportPdf === 'function',
                hasExtLabels,
                hasFlightTab,
                hasUnionLayoutBtns,
                noRoomSwitcher,
                mapViewStored,
                layoutBoxesCount,
                layoutBoxesAdded: layoutBoxesCount >= 3,
                zoomLockedAcrossLayout: Boolean(zoomBefore && zoomBefore === zoomAfter),
                provinceOk: provResp.ok,
                l7018Ok: l7018Resp.ok,
                wasmOk: wasmResp.ok,
                polyOk: polyResp.ok,
                fontOk: fontResp.ok,
                iconFontOk: iconFontResp.ok,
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
                hasBackToMap: Boolean(document.getElementById('link-home-tgis')),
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
