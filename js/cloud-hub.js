/* ============================================================================
 * TGIS Cloud Hub Client Module (js/cloud-hub.js)
 * Multi-Profile Google Drive Cloud Hub (via Google Apps Script Bridge)
 * + Local Device File Save Helper (File System Access API / iPad fallback)
 * ============================================================================ */
(function (global) {
  'use strict';

  const PROFILE_STORAGE_KEY = 'tgis_cloud_profiles_v1';
  const SHARE_PREFIX = 'TGIS-CLOUD-V1:';
  const localFileHandles = new Map(); // layerId -> FileSystemFileHandle (PC Chrome/Edge)

  function defaultProfileStore() {
    return {
      activeProfileId: null,
      profiles: []
    };
  }

  function loadProfileStore() {
    try {
      const raw = global.localStorage.getItem(PROFILE_STORAGE_KEY);
      if (!raw) return defaultProfileStore();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.profiles)) return defaultProfileStore();
      const profiles = parsed.profiles.map((p) => ({
        id: String(p.id || ('cp_' + Date.now().toString(36))),
        name: String(p.name || 'Cloud Hub').trim() || 'Cloud Hub',
        url: String(p.url || '').trim(),
        pin: String(p.pin || ''),
        rootFolderId: String(p.rootFolderId || ''),
        rootFolderName: String(p.rootFolderName || ''),
        layersFolderId: String(p.layersFolderId || ''),
        projectsFolderId: String(p.projectsFolderId || '')
      }));
      const activeId = profiles.some((p) => p.id === parsed.activeProfileId)
        ? parsed.activeProfileId
        : (profiles[0] ? profiles[0].id : null);
      return { activeProfileId: activeId, profiles };
    } catch (_) {
      return defaultProfileStore();
    }
  }

  function saveProfileStore(st) {
    try {
      global.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(st));
    } catch (_) {}
  }

  function getProfiles() {
    return loadProfileStore().profiles;
  }

  function getActiveProfile() {
    const st = loadProfileStore();
    return st.profiles.find((p) => p.id === st.activeProfileId) || st.profiles[0] || null;
  }

  function getProfileById(id) {
    if (!id) return getActiveProfile();
    return loadProfileStore().profiles.find((p) => p.id === id) || null;
  }

  function setActiveProfile(id) {
    const st = loadProfileStore();
    if (st.profiles.some((p) => p.id === id)) {
      st.activeProfileId = id;
      saveProfileStore(st);
    }
    return getActiveProfile();
  }

  function upsertProfile(prof) {
    const st = loadProfileStore();
    const clean = {
      id: String(prof.id || ('cp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5))),
      name: String(prof.name || 'ถังกลางแผนก').trim() || 'ถังกลางแผนก',
      url: String(prof.url || '').trim(),
      pin: String(prof.pin || '').trim(),
      rootFolderId: String(prof.rootFolderId || ''),
      rootFolderName: String(prof.rootFolderName || ''),
      layersFolderId: String(prof.layersFolderId || ''),
      projectsFolderId: String(prof.projectsFolderId || '')
    };
    const idx = st.profiles.findIndex((p) => p.id === clean.id);
    if (idx >= 0) st.profiles[idx] = clean;
    else st.profiles.push(clean);
    st.activeProfileId = clean.id;
    saveProfileStore(st);
    return clean;
  }

  function deleteProfile(id) {
    const st = loadProfileStore();
    st.profiles = st.profiles.filter((p) => p.id !== id);
    if (st.activeProfileId === id) {
      st.activeProfileId = st.profiles[0] ? st.profiles[0].id : null;
    }
    saveProfileStore(st);
    return st;
  }

  // Share config string WITHOUT PIN so sharing in team chat stays secure
  function encodeShareConfig(prof) {
    const payload = {
      name: String((prof && prof.name) || 'ถังกลางแผนก').trim(),
      url: String((prof && prof.url) || '').trim()
    };
    if (!payload.url) throw new Error('Enter Apps Script Web App URL first.');
    const utf8Bytes = new TextEncoder().encode(JSON.stringify(payload));
    let bin = '';
    for (let i = 0; i < utf8Bytes.length; i++) bin += String.fromCharCode(utf8Bytes[i]);
    return SHARE_PREFIX + btoa(bin);
  }

  function decodeShareConfig(rawStr) {
    const clean = String(rawStr || '').trim();
    if (!clean.startsWith(SHARE_PREFIX)) {
      throw new Error('Invalid config code (must start with TGIS-CLOUD-V1:).');
    }
    const b64 = clean.slice(SHARE_PREFIX.length);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    if (!parsed || !parsed.url) throw new Error('Config code is missing Web App URL.');
    return {
      name: String(parsed.name || 'ถังกลางแผนก').trim(),
      url: String(parsed.url || '').trim()
    };
  }

  // --------------------------------------------------------------------------
  // CORS-safe Google Apps Script Web App Bridge Transport
  // Uses Content-Type: text/plain so browsers skip OPTIONS preflight!
  // --------------------------------------------------------------------------
  async function callBridge(profile, payload) {
    if (!profile || !profile.url) {
      throw new Error('Cloud Hub is not configured. Open Setup tab to connect.');
    }
    const urlStr = String(profile.url).trim();
    let parsedUrl;
    try { parsedUrl = new URL(urlStr); } catch (_) {
      throw new Error('Invalid Cloud Hub Web App URL.');
    }
    const isLocal = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
    if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLocal)) {
      throw new Error('Cloud Hub URL must use https://.');
    }
    const body = JSON.stringify({
      ...payload,
      pin: profile.pin || ''
    });
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
    let resp;
    try {
      resp = await fetch(urlStr, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body,
        signal: controller ? controller.signal : undefined
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Cloud Hub request timed out (45s). Check internet connection and try again.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!resp.ok) {
      throw new Error(`Cloud Hub HTTP ${resp.status}`);
    }
    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error('Cloud Hub returned non-JSON response (check Apps Script "Who has access: Anyone" deployment).');
    }
    if (!data.ok && !data.conflict) {
      throw new Error(data.error || 'Cloud Hub request failed.');
    }
    return data;
  }

  async function ping(profile) {
    const res = await callBridge(profile, { action: 'ping' });
    if (profile.id) {
      upsertProfile({
        ...profile,
        rootFolderId: (res.root && res.root.id) || profile.rootFolderId,
        rootFolderName: (res.root && res.root.name) || profile.rootFolderName,
        layersFolderId: res.layersFolderId || profile.layersFolderId,
        projectsFolderId: res.projectsFolderId || profile.projectsFolderId
      });
    }
    return res;
  }

  async function listFolder(profile, folderId) {
    return await callBridge(profile, {
      action: 'list',
      folderId: folderId || ''
    });
  }

  async function createFolder(profile, parentId, name) {
    return await callBridge(profile, {
      action: 'createFolder',
      parentId: parentId || '',
      name: String(name || '').trim()
    });
  }

  async function readFile(profile, fileId) {
    return await callBridge(profile, {
      action: 'readFile',
      fileId
    });
  }

  async function saveTextFile(profile, opts) {
    return await callBridge(profile, {
      action: 'saveFile',
      fileId: opts.fileId || '',
      folderId: opts.folderId || '',
      fileName: opts.fileName || '',
      mimeType: opts.mimeType || 'application/geo+json',
      encoding: 'utf8',
      content: opts.content,
      expectedUpdatedAt: opts.expectedUpdatedAt || '',
      force: Boolean(opts.force)
    });
  }

  async function saveBinaryFile(profile, opts) {
    const bytes = opts.bytes instanceof Uint8Array ? opts.bytes : new Uint8Array(opts.bytes);
    let bin = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    const b64 = btoa(bin);
    return await callBridge(profile, {
      action: 'saveFile',
      fileId: opts.fileId || '',
      folderId: opts.folderId || '',
      fileName: opts.fileName || '',
      mimeType: opts.mimeType || 'application/octet-stream',
      encoding: 'base64',
      content: b64,
      expectedUpdatedAt: opts.expectedUpdatedAt || '',
      force: Boolean(opts.force)
    });
  }

  async function trashFile(profile, fileId) {
    return await callBridge(profile, {
      action: 'trashFile',
      fileId
    });
  }

  // --------------------------------------------------------------------------
  // Layer GeoJSON Serializer (QGIS/ArcGIS compatible + TGIS style metadata)
  // --------------------------------------------------------------------------
  function serializeLayerForCloud(layer) {
    const live = (layer.features || []).filter((f) => f && f.geometry && !(f.properties && f.properties.deleted));
    const fc = {
      type: 'FeatureCollection',
      name: layer.name,
      tgisLayerMeta: {
        version: 1,
        name: layer.name,
        group: layer.group || '',
        geometryType: layer.geometryType || 'polygon',
        visible: layer.visible !== false,
        symbology: layer.symbology || null,
        labels: layer.labels || null,
        fieldSchema: layer.fieldSchema || {}
      },
      features: live.map((f) => {
        const cleanProps = { ...(f.properties || {}) };
        delete cleanProps.deleted;
        return {
          type: 'Feature',
          properties: cleanProps,
          geometry: f.geometry
        };
      })
    };
    return JSON.stringify(fc);
  }

  function decodeBase64ToUint8Array(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function formatCloudTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  // --------------------------------------------------------------------------
  // Local Device File Save (File System Access API on PC, Download on iPad)
  // --------------------------------------------------------------------------
  function supportsDirectLocalFileSave() {
    return typeof global.showSaveFilePicker === 'function';
  }

  async function pickLocalFileHandle(suggestedName) {
    if (!supportsDirectLocalFileSave()) return null;
    return await global.showSaveFilePicker({
      suggestedName: suggestedName || 'TGIS_Layer.geojson',
      types: [{
        description: 'GeoJSON Layer',
        accept: { 'application/geo+json': ['.geojson', '.json'] }
      }]
    });
  }

  async function saveLayerToLocalFile(layer, fallbackDownloadFn) {
    const jsonStr = serializeLayerForCloud(layer);
    const safeName = ((layer.cloud && layer.cloud.fileName) || `${String(layer.name || 'Layer').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_')}.geojson`);
    if (supportsDirectLocalFileSave()) {
      let handle = localFileHandles.get(layer.id);
      if (!handle) {
        handle = await pickLocalFileHandle(safeName);
        if (!handle) return { saved: false, mode: 'cancelled' };
        localFileHandles.set(layer.id, handle);
      }
      const writable = await handle.createWritable();
      await writable.write(jsonStr);
      await writable.close();
      return { saved: true, mode: 'direct', fileName: handle.name || safeName };
    }
    // iPadOS Safari / Desktop fallback: download or native Save Dialog
    if (typeof fallbackDownloadFn === 'function') {
      const res = await fallbackDownloadFn(safeName, new Blob([jsonStr], { type: 'application/geo+json' }));
      if (res && res.cancelled) return { saved: false, mode: 'cancelled' };
    }
    return { saved: true, mode: 'download', fileName: safeName };
  }

  function setLocalFileHandle(layerId, handle) {
    if (layerId && handle) localFileHandles.set(layerId, handle);
  }

  async function fetchAppsScriptTemplate() {
    const resp = await fetch('./cloud/TGIS_Drive_Bridge.gs', { cache: 'no-store' });
    if (!resp.ok) throw new Error('Could not load cloud/TGIS_Drive_Bridge.gs');
    return await resp.text();
  }

  global.TGISCloud = {
    loadProfileStore,
    getProfiles,
    getActiveProfile,
    getProfileById,
    setActiveProfile,
    upsertProfile,
    deleteProfile,
    encodeShareConfig,
    decodeShareConfig,
    ping,
    listFolder,
    createFolder,
    readFile,
    saveTextFile,
    saveBinaryFile,
    trashFile,
    serializeLayerForCloud,
    decodeBase64ToUint8Array,
    formatCloudTime,
    formatFileSize,
    supportsDirectLocalFileSave,
    pickLocalFileHandle,
    saveLayerToLocalFile,
    setLocalFileHandle,
    fetchAppsScriptTemplate
  };
})(typeof window !== 'undefined' ? window : globalThis);
