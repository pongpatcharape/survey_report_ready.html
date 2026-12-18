/* ============================================================================
 * TGIS Cloud Hub Client Module (js/cloud-hub.js)
 * Multi-Profile Google Drive Cloud Hub (via Google Apps Script Bridge)
 * + Local Device File Save Helper (File System Access API / iPad fallback)
 * ============================================================================ */
(function (global) {
  'use strict';

  const PROFILE_STORAGE_KEY = 'tgis_cloud_profiles_v1';
  const DIR_CACHE_STORAGE_KEY = 'tgis_cloud_dir_cache_v1';
  const RECENT_STORAGE_KEY = 'tgis_cloud_recent_v1';
  const DIR_CACHE_TTL_MS = 5 * 60 * 1000;          // Fresh for 5 minutes
  const DIR_CACHE_STALE_MAX_MS = 24 * 60 * 60 * 1000; // Usable for instant SWR render up to 24h
  const MAX_RECENT_FILES = 12;
  const SHARE_PREFIX = 'TGIS-CLOUD-V1:';
  const localFileHandles = new Map(); // layerId -> FileSystemFileHandle (PC Chrome/Edge)

  // In-memory folder/index cache (mirrored to lightweight localStorage for instant reopen)
  const folderCacheMem = new Map(); // `${profileId}::${folderId || '__ROOT__'}` -> { cachedAt, data }
  const indexCacheMem = new Map();  // profileId -> { cachedAt, data }
  const inflightFolderReqs = new Map();
  const legacyBridgeProfiles = new Set(); // profiles whose deployed Apps Script lacks `listIndex`
  const legacyMetaProfiles = new Set();   // profiles whose deployed Apps Script lacks `getFileMeta`
  let sessionCacheHydrated = false;
  let prefetchTimerId = null;
  let cacheEpoch = 0;

  function folderCacheKey(profileId, folderId) {
    return `${String(profileId || '')}::${String(folderId || '__ROOT__')}`;
  }

  function getCacheStorage() {
    return global.localStorage || global.sessionStorage || null;
  }

  function hydrateSessionCache() {
    if (sessionCacheHydrated) return;
    sessionCacheHydrated = true;
    try {
      const st = getCacheStorage();
      const raw = st && st.getItem(DIR_CACHE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      const now = Date.now();
      if (parsed.folders && typeof parsed.folders === 'object') {
        Object.keys(parsed.folders).forEach((k) => {
          const ent = parsed.folders[k];
          if (ent && ent.data && Number.isFinite(ent.cachedAt) && (now - ent.cachedAt) < DIR_CACHE_STALE_MAX_MS) {
            folderCacheMem.set(k, ent);
          }
        });
      }
      if (parsed.indexes && typeof parsed.indexes === 'object') {
        Object.keys(parsed.indexes).forEach((k) => {
          const ent = parsed.indexes[k];
          if (ent && ent.data && Number.isFinite(ent.cachedAt) && (now - ent.cachedAt) < DIR_CACHE_STALE_MAX_MS) {
            indexCacheMem.set(k, ent);
          }
        });
      }
    } catch (_) {}
  }

  function persistSessionCache() {
    try {
      const st = getCacheStorage();
      if (!st) return;
      const now = Date.now();
      const folders = {};
      let count = 0;
      folderCacheMem.forEach((ent, k) => {
        if (count >= 30) return;
        if (ent && ent.data && (now - ent.cachedAt) < DIR_CACHE_STALE_MAX_MS) {
          folders[k] = ent;
          count++;
        }
      });
      const indexes = {};
      indexCacheMem.forEach((ent, k) => {
        if (ent && ent.data && (now - ent.cachedAt) < DIR_CACHE_STALE_MAX_MS) {
          indexes[k] = ent;
        }
      });
      st.setItem(DIR_CACHE_STORAGE_KEY, JSON.stringify({ folders, indexes }));
    } catch (_) {}
  }

  function getCachedFolderEntry(profileId, folderId) {
    hydrateSessionCache();
    const ent = folderCacheMem.get(folderCacheKey(profileId, folderId));
    if (!ent) return null;
    const age = Date.now() - ent.cachedAt;
    if (age >= DIR_CACHE_STALE_MAX_MS) return null;
    return { data: ent.data, cachedAt: ent.cachedAt, isFresh: age < DIR_CACHE_TTL_MS };
  }

  function setCachedFolderEntry(profileId, folderId, data) {
    hydrateSessionCache();
    const now = Date.now();
    const entry = { cachedAt: now, data };
    folderCacheMem.set(folderCacheKey(profileId, folderId), entry);
    if (!folderId && data && data.folder && data.folder.id) {
      folderCacheMem.set(folderCacheKey(profileId, data.folder.id), entry);
    }
    persistSessionCache();
    return now;
  }

  function invalidateFolderCache(profileId, folderId) {
    hydrateSessionCache();
    cacheEpoch += 1;
    if (prefetchTimerId) {
      clearTimeout(prefetchTimerId);
      prefetchTimerId = null;
    }
    const pid = String(profileId || '');
    if (!pid) {
      folderCacheMem.clear();
      indexCacheMem.clear();
      inflightFolderReqs.clear();
      persistSessionCache();
      return;
    }
    indexCacheMem.delete(pid);
    if (folderId !== undefined && folderId !== null) {
      const fidStr = String(folderId);
      // Read root alias BEFORE deleting so both '' and <rootFolderId> are invalidated together
      const rootEnt = folderCacheMem.get(folderCacheKey(pid, ''));
      const rootRealId = (rootEnt && rootEnt.data && rootEnt.data.folder && rootEnt.data.folder.id) ? String(rootEnt.data.folder.id) : '';
      const targetKey = folderCacheKey(pid, fidStr);
      folderCacheMem.delete(targetKey);
      inflightFolderReqs.delete(targetKey);
      if (!fidStr && rootRealId) {
        const realKey = folderCacheKey(pid, rootRealId);
        folderCacheMem.delete(realKey);
        inflightFolderReqs.delete(realKey);
      } else if (fidStr && rootRealId && fidStr === rootRealId) {
        const aliasKey = folderCacheKey(pid, '');
        folderCacheMem.delete(aliasKey);
        inflightFolderReqs.delete(aliasKey);
      }
    } else {
      const prefix = `${pid}::`;
      Array.from(folderCacheMem.keys()).forEach((k) => {
        if (k.startsWith(prefix)) folderCacheMem.delete(k);
      });
      Array.from(inflightFolderReqs.keys()).forEach((k) => {
        if (k.startsWith(prefix)) inflightFolderReqs.delete(k);
      });
    }
    persistSessionCache();
  }

  // Keep in-memory cache synchronized across concurrent tabs (index.html <-> flight-index.html)
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('storage', (ev) => {
      if (ev && ev.key === DIR_CACHE_STORAGE_KEY) {
        folderCacheMem.clear();
        indexCacheMem.clear();
        sessionCacheHydrated = false;
        hydrateSessionCache();
      }
    });
  }

  function formatCacheAge(cachedAt) {
    const ts = Number(cachedAt) || 0;
    if (!ts) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 15) return 'Just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    return `${mins}m ago`;
  }

  function loadRecentStore() {
    try {
      const raw = global.localStorage.getItem(RECENT_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveRecentStore(map) {
    try {
      global.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function getRecentFiles(profileId) {
    const pid = String(profileId || '');
    if (!pid) return [];
    const map = loadRecentStore();
    return Array.isArray(map[pid]) ? map[pid] : [];
  }

  function recordRecentFile(profileId, fileMeta) {
    const pid = String(profileId || '');
    if (!pid || !fileMeta || !fileMeta.id) return [];
    const map = loadRecentStore();
    const list = Array.isArray(map[pid]) ? map[pid] : [];
    const clean = {
      id: String(fileMeta.id),
      name: String(fileMeta.name || 'Untitled'),
      size: Number(fileMeta.size) || 0,
      mimeType: String(fileMeta.mimeType || ''),
      updatedAt: String(fileMeta.updatedAt || new Date().toISOString()),
      folderId: String(fileMeta.folderId || ''),
      folderPath: String(fileMeta.folderPath || ''),
      kind: String(fileMeta.kind || ''),
      lastUsedAt: new Date().toISOString()
    };
    const next = [clean, ...list.filter((x) => x && x.id !== clean.id)].slice(0, MAX_RECENT_FILES);
    map[pid] = next;
    saveRecentStore(map);
    return next;
  }

  function removeRecentFile(profileId, fileId) {
    const pid = String(profileId || '');
    const fid = String(fileId || '');
    if (!pid || !fid) return;
    const map = loadRecentStore();
    if (!Array.isArray(map[pid])) return;
    map[pid] = map[pid].filter((x) => x && x.id !== fid);
    saveRecentStore(map);
  }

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

  function normalizeCloudUrl(raw) {
    return String(raw || '').trim().replace(/\/+$/, '').toLowerCase();
  }

  function getProfileById(id) {
    if (!id) return getActiveProfile();
    return loadProfileStore().profiles.find((p) => p.id === id) || null;
  }

  /**
   * Cross-device profile resolver (PC <-> iPad).
   * Each device generates its own random `profile.id`, so match in order:
   * 1) exact profileId, 2) normalized Web App URL, 3) rootFolderId, 4) active profile fallback.
   */
  function findMatchingProfile(hint) {
    const profiles = loadProfileStore().profiles;
    if (!profiles.length) return null;
    if (typeof hint === 'string') {
      return profiles.find((p) => p.id === hint) || getActiveProfile();
    }
    const h = (hint && typeof hint === 'object') ? hint : {};
    if (h.profileId) {
      const byId = profiles.find((p) => p.id === h.profileId);
      if (byId) return byId;
    }
    const targetUrl = normalizeCloudUrl(h.profileUrl || h.url);
    if (targetUrl) {
      const byUrl = profiles.find((p) => normalizeCloudUrl(p.url) === targetUrl);
      if (byUrl) return byUrl;
    }
    const targetRoot = String(h.rootFolderId || '').trim();
    if (targetRoot) {
      const byRoot = profiles.find((p) => p.rootFolderId && p.rootFolderId === targetRoot);
      if (byRoot) return byRoot;
    }
    return h.fallbackToActive === false ? null : getActiveProfile();
  }

  function isSameCloudProfile(metaOrProfileA, profileB) {
    if (!metaOrProfileA || !profileB) return false;
    const idA = metaOrProfileA.profileId || metaOrProfileA.id || '';
    const idB = profileB.id || profileB.profileId || '';
    if (idA && idB && idA === idB) return true;
    const urlA = normalizeCloudUrl(metaOrProfileA.profileUrl || metaOrProfileA.url);
    const urlB = normalizeCloudUrl(profileB.url || profileB.profileUrl);
    if (urlA && urlB && urlA === urlB) return true;
    const rootA = String(metaOrProfileA.rootFolderId || '').trim();
    const rootB = String(profileB.rootFolderId || '').trim();
    if (rootA && rootB && rootA === rootB) return true;
    // If only a single Drive profile exists on this device and metadata came from another device
    // that didn't store profileUrl/rootFolderId yet, treat as same hub so fileId survives cross-device
    if (!urlA && !rootA && loadProfileStore().profiles.length === 1) return true;
    return false;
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
      name: String(prof.name || 'Shared Drive').trim() || 'Shared Drive',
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
      name: String((prof && prof.name) || 'Shared Drive').trim(),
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
      name: String(parsed.name || 'Shared Drive').trim(),
      url: String(parsed.url || '').trim()
    };
  }

  // --------------------------------------------------------------------------
  // CORS-safe Google Apps Script Web App Bridge Transport
  // Uses Content-Type: text/plain so browsers skip OPTIONS preflight!
  // Smart Timeout + Safe Auto-Retry (idempotent read actions only)
  // --------------------------------------------------------------------------
  function makeUserAbortError() {
    const abErr = new Error('Request cancelled.');
    abErr.name = 'AbortError';
    abErr.isUserAbort = true;
    return abErr;
  }

  function isRetryableBridgeError(err) {
    if (!err || err.isUserAbort) return false;
    if (err.isTimeout) return true;
    if (err.httpStatus === 429 || err.httpStatus === 502 || err.httpStatus === 503 || err.httpStatus === 504) {
      return true;
    }
    if (err.name === 'TypeError') return true;
    return false;
  }

  function sleepWithSignal(ms, extSignal) {
    return new Promise((resolve, reject) => {
      if (extSignal && extSignal.aborted) {
        reject(makeUserAbortError());
        return;
      }
      const onAbort = () => {
        clearTimeout(tid);
        reject(makeUserAbortError());
      };
      const tid = setTimeout(() => {
        if (extSignal) extSignal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      if (extSignal) extSignal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function callBridgeOnce(urlStr, body, timeoutMs, extSignal) {
    if (extSignal && extSignal.aborted) throw makeUserAbortError();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let userAborted = false;
    const onExtAbort = () => {
      userAborted = true;
      if (controller) controller.abort();
    };
    if (extSignal) extSignal.addEventListener('abort', onExtAbort, { once: true });
    const timer = controller ? setTimeout(() => {
      controller.abort();
    }, timeoutMs) : null;
    let resp;
    try {
      resp = await fetch(urlStr, {
        method: 'POST',
        redirect: 'follow',
        cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body,
        signal: controller ? controller.signal : undefined
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        if (userAborted || (extSignal && extSignal.aborted)) {
          throw makeUserAbortError();
        }
        const secs = Math.round(timeoutMs / 1000);
        const toErr = new Error(`Cloud Hub request timed out (${secs}s). Check internet connection and try again.`);
        toErr.isTimeout = true;
        throw toErr;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (extSignal) extSignal.removeEventListener('abort', onExtAbort);
    }
    if (!resp.ok) {
      const httpErr = new Error(`Cloud Hub HTTP ${resp.status}`);
      httpErr.httpStatus = resp.status;
      throw httpErr;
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

  async function callBridge(profile, payload, opts) {
    const o = opts || {};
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
    const baseTimeoutMs = Math.max(500, Number(o.timeoutMs) || 45000);
    const retryTimeoutMs = Math.max(baseTimeoutMs, Number(o.retryTimeoutMs) || baseTimeoutMs);
    const maxRetries = Math.max(0, Math.min(2, Number(o.retries) || 0));
    const retryDelayMs = Math.max(50, Number(o.retryDelayMs) || 350);
    const extSignal = o.signal || null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const attemptTimeout = attempt === 0 ? baseTimeoutMs : retryTimeoutMs;
      try {
        return await callBridgeOnce(urlStr, body, attemptTimeout, extSignal);
      } catch (err) {
        if (attempt < maxRetries && isRetryableBridgeError(err)) {
          if (typeof o.onRetry === 'function') {
            try {
              o.onRetry({
                attempt: attempt + 1,
                maxAttempts: maxRetries + 1,
                reason: err.isTimeout ? 'timeout' : 'network',
                error: err
              });
            } catch (_) {}
          }
          await sleepWithSignal(retryDelayMs, extSignal);
          continue;
        }
        throw err;
      }
    }
  }

  async function ping(profile, opts) {
    const o = opts || {};
    const res = await callBridge(profile, { action: 'ping' }, {
      timeoutMs: o.timeoutMs || 15000,
      retryTimeoutMs: o.retryTimeoutMs || 25000,
      retries: o.retries !== undefined ? o.retries : 1,
      retryDelayMs: o.retryDelayMs,
      onRetry: o.onRetry,
      signal: o.signal
    });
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

  async function listFolder(profile, folderId, opts) {
    const o = opts || {};
    const pid = profile && profile.id ? profile.id : '';
    const fid = folderId || '';
    const useCache = Boolean(o.useCache) && !o.forceRefresh;

    if (useCache && pid) {
      const cached = getCachedFolderEntry(pid, fid);
      if (cached && cached.isFresh) {
        return { ...cached.data, _fromCache: true, _cachedAt: cached.cachedAt };
      }
    }

    const reqKey = pid ? folderCacheKey(pid, fid) : '';
    if (reqKey && !o.forceRefresh && !o.signal && inflightFolderReqs.has(reqKey)) {
      return await inflightFolderReqs.get(reqKey);
    }

    const isBg = Boolean(o.isBackground);
    const reqEpoch = cacheEpoch;
    const run = (async () => {
      const res = await callBridge(profile, {
        action: 'list',
        folderId: fid
      }, {
        timeoutMs: o.timeoutMs || 15000,
        retryTimeoutMs: o.retryTimeoutMs || 25000,
        retries: o.retries !== undefined ? o.retries : (isBg ? 0 : 1),
        retryDelayMs: o.retryDelayMs,
        onRetry: o.onRetry,
        signal: o.signal
      });
      const cachedAt = (pid && reqEpoch === cacheEpoch) ? setCachedFolderEntry(pid, fid, res) : Date.now();
      return { ...res, _fromCache: false, _cachedAt: cachedAt };
    })();

    if (reqKey && !o.signal) {
      inflightFolderReqs.set(reqKey, run);
      const cleanup = () => {
        if (inflightFolderReqs.get(reqKey) === run) inflightFolderReqs.delete(reqKey);
      };
      run.then(cleanup, cleanup);
    }
    return await run;
  }

  function searchCachedEntries(profileId, query) {
    hydrateSessionCache();
    const pid = String(profileId || '');
    if (!pid) return [];
    const q = String(query || '').trim().toLowerCase();
    const byId = new Map();

    // 1. Prefer full index cache if present
    const idxEnt = indexCacheMem.get(pid);
    if (idxEnt && idxEnt.data && Array.isArray(idxEnt.data.files)) {
      idxEnt.data.files.forEach((f) => {
        if (f && f.id) byId.set(f.id, f);
      });
    }

    // 2. Merge all cached folder entries (captures newly created/saved files even before full re-index)
    const prefix = `${pid}::`;
    folderCacheMem.forEach((ent, k) => {
      if (!k.startsWith(prefix) || !ent || !ent.data) return;
      const data = ent.data;
      const folderId = (data.folder && data.folder.id) || '';
      const crumbs = Array.isArray(data.breadcrumb) ? data.breadcrumb : [];
      const folderPath = crumbs.length
        ? crumbs.map((c) => c.name).join(' / ')
        : ((data.folder && data.folder.name) || 'Drive');
      (data.files || []).forEach((f) => {
        if (!f || !f.id) return;
        if (!byId.has(f.id)) {
          byId.set(f.id, { ...f, folderId, folderPath });
        }
      });
    });

    const out = [];
    byId.forEach((f) => {
      if (!q || String(f.name || '').toLowerCase().includes(q) || String(f.folderPath || '').toLowerCase().includes(q)) {
        out.push(f);
      }
    });
    out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return out;
  }

  async function listAllFilesIndex(profile, opts) {
    const o = opts || {};
    const pid = profile && profile.id ? profile.id : '';
    hydrateSessionCache();

    if (pid && !o.forceRefresh) {
      const cached = indexCacheMem.get(pid);
      if (cached && cached.data && (Date.now() - cached.cachedAt) < DIR_CACHE_TTL_MS) {
        return { ...cached.data, _fromCache: true, _cachedAt: cached.cachedAt };
      }
    }

    // Attempt fast single-call server index first (falls back cleanly for v1 Apps Script)
    if (!legacyBridgeProfiles.has(pid)) {
      try {
        const res = await callBridge(profile, {
          action: 'listIndex',
          maxDepth: o.maxDepth || 4,
          maxFiles: o.maxFiles || 400
        }, {
          timeoutMs: o.timeoutMs || 20000,
          retryTimeoutMs: o.retryTimeoutMs || 30000,
          retries: o.retries !== undefined ? o.retries : 1,
          retryDelayMs: o.retryDelayMs,
          onRetry: o.onRetry,
          signal: o.signal
        });
        const now = Date.now();
        if (pid) {
          indexCacheMem.set(pid, { cachedAt: now, data: res });
          persistSessionCache();
        }
        return { ...res, _fromCache: false, _cachedAt: now, _viaFallback: false };
      } catch (err) {
        if (err && err.isUserAbort) throw err;
        const msg = String((err && err.message) || '');
        if (/unknown action/i.test(msg)) {
          if (pid) legacyBridgeProfiles.add(pid);
        } else {
          throw err;
        }
      }
    }

    // Backward-compatible fallback: bounded concurrent BFS using existing `list` action
    const maxFolders = 12;
    const maxDepth = 3;
    const queue = [{ id: profile.rootFolderId || '', depth: 0 }];
    const visited = new Set();
    const fileMap = new Map();
    let scanned = 0;

    while (queue.length > 0 && scanned < maxFolders) {
      if (o.signal && o.signal.aborted) {
        const abErr = new Error('Request cancelled.');
        abErr.name = 'AbortError';
        abErr.isUserAbort = true;
        throw abErr;
      }
      const batch = [];
      while (batch.length < 2 && queue.length > 0 && scanned + batch.length < maxFolders) {
        const next = queue.shift();
        const key = next.id || '__ROOT__';
        if (visited.has(key)) continue;
        visited.add(key);
        batch.push(next);
      }
      if (!batch.length) break;

      const results = await Promise.all(
        batch.map((item) => listFolder(profile, item.id, {
          useCache: !o.forceRefresh,
          forceRefresh: Boolean(o.forceRefresh),
          signal: o.signal
        }).then((res) => ({ item, res })).catch((err) => {
          if (err && err.isUserAbort) throw err;
          return { item, res: null };
        }))
      );

      for (const { item, res } of results) {
        scanned++;
        if (!res) continue;
        const fid = (res.folder && res.folder.id) || item.id || '';
        if (fid) visited.add(fid);
        const crumbs = Array.isArray(res.breadcrumb) ? res.breadcrumb : [];
        const folderPath = crumbs.length
          ? crumbs.map((c) => c.name).join(' / ')
          : ((res.folder && res.folder.name) || 'Drive');
        (res.files || []).forEach((f) => {
          if (f && f.id) fileMap.set(f.id, { ...f, folderId: fid, folderPath });
        });
        if (item.depth < maxDepth) {
          (res.folders || []).forEach((sf) => {
            if (sf && sf.id && !visited.has(sf.id)) {
              queue.push({ id: sf.id, depth: item.depth + 1 });
            }
          });
        }
      }
    }

    const files = Array.from(fileMap.values()).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const payload = {
      ok: true,
      files,
      folderCount: scanned,
      truncated: queue.length > 0
    };
    const now = Date.now();
    if (pid) {
      indexCacheMem.set(pid, { cachedAt: now, data: payload });
      persistSessionCache();
    }
    return { ...payload, _fromCache: false, _cachedAt: now, _viaFallback: true };
  }

  function prefetchCommonFolders(profile) {
    if (!profile || !profile.id || !profile.url) return;
    if (prefetchTimerId) clearTimeout(prefetchTimerId);
    const targets = [profile.layersFolderId, profile.projectsFolderId].filter(Boolean);
    if (!targets.length) return;
    // Delay & run sequentially so background warming never contends with active Apps Script calls
    prefetchTimerId = setTimeout(async () => {
      prefetchTimerId = null;
      for (let i = 0; i < targets.length; i++) {
        const fid = targets[i];
        const cached = getCachedFolderEntry(profile.id, fid);
        if (cached && cached.isFresh) continue;
        try {
          await listFolder(profile, fid, { useCache: true, isBackground: true, retries: 0 });
        } catch (_) {}
      }
    }, 1200);
  }

  async function createFolder(profile, parentId, name, opts) {
    const o = opts || {};
    const res = await callBridge(profile, {
      action: 'createFolder',
      parentId: parentId || '',
      name: String(name || '').trim()
    }, { ...o, retries: 0 });
    if (profile && profile.id) invalidateFolderCache(profile.id, parentId || '');
    return res;
  }

  async function getFileMeta(profile, fileId, opts) {
    const o = opts || {};
    const fid = String(fileId || '').trim();
    if (!fid) throw new Error('fileId is required.');
    const pid = profile && profile.id ? profile.id : '';

    // 1) Fast lightweight Apps Script v2 `getFileMeta` (~200 bytes)
    if (!legacyMetaProfiles.has(pid)) {
      try {
        const res = await callBridge(profile, {
          action: 'getFileMeta',
          fileId: fid
        }, {
          timeoutMs: o.timeoutMs || 10000,
          retries: o.retries !== undefined ? o.retries : 0,
          signal: o.signal
        });
        return { ...res, _viaFallback: false };
      } catch (err) {
        if (err && err.isUserAbort) throw err;
        const msg = String((err && err.message) || '');
        if (/unknown action/i.test(msg)) {
          if (pid) legacyMetaProfiles.add(pid);
        } else {
          throw err;
        }
      }
    }

    // 2) Seamless fallback for existing Apps Script v1 deployments (no redeploy needed!)
    const candidates = [];
    const pushCand = (id) => {
      const s = String(id || '');
      if (!candidates.includes(s)) candidates.push(s);
    };
    if (o.folderId) pushCand(o.folderId);
    if (o.kind === 'layer' && profile.layersFolderId) pushCand(profile.layersFolderId);
    if (o.kind !== 'layer' && profile.projectsFolderId) pushCand(profile.projectsFolderId);
    pushCand(profile.rootFolderId || '');

    for (let i = 0; i < candidates.length; i++) {
      const folderCand = candidates[i];
      try {
        const listRes = await listFolder(profile, folderCand, {
          useCache: false,
          forceRefresh: true,
          isBackground: true,
          retries: 0,
          timeoutMs: o.timeoutMs || 12000,
          signal: o.signal
        });
        const hit = (listRes.files || []).find((f) => f && f.id === fid);
        if (hit) {
          return {
            ok: true,
            file: {
              id: hit.id,
              name: hit.name,
              size: hit.size,
              mimeType: hit.mimeType,
              updatedAt: hit.updatedAt,
              folderId: (listRes.folder && listRes.folder.id) || folderCand
            },
            _viaFallback: true
          };
        }
      } catch (err) {
        if (err && err.isUserAbort) throw err;
      }
    }
    return { ok: false, notFound: true, _viaFallback: true };
  }

  async function readFile(profile, fileId, opts) {
    const o = opts || {};
    return await callBridge(profile, {
      action: 'readFile',
      fileId
    }, {
      timeoutMs: o.timeoutMs || 35000,
      retryTimeoutMs: o.retryTimeoutMs || 60000,
      retries: o.retries !== undefined ? o.retries : 1,
      retryDelayMs: o.retryDelayMs,
      onRetry: o.onRetry,
      signal: o.signal
    });
  }

  async function saveTextFile(profile, opts) {
    const body = {
      action: 'saveFile',
      fileId: opts.fileId || '',
      folderId: opts.folderId || '',
      fileName: opts.fileName || '',
      mimeType: opts.mimeType || 'application/geo+json',
      encoding: 'utf8',
      content: opts.content,
      expectedUpdatedAt: opts.expectedUpdatedAt || '',
      force: Boolean(opts.force)
    };
    if (opts.overwriteByName !== undefined) {
      body.overwriteByName = Boolean(opts.overwriteByName);
    }
    const res = await callBridge(profile, body, {
      timeoutMs: opts.timeoutMs || 60000,
      retries: 0,
      signal: opts.signal
    });
    if (profile && profile.id && res && res.ok) {
      invalidateFolderCache(profile.id, opts.folderId || undefined);
    }
    return res;
  }

  async function saveBinaryFile(profile, opts) {
    const bytes = opts.bytes instanceof Uint8Array ? opts.bytes : new Uint8Array(opts.bytes);
    let bin = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    const b64 = btoa(bin);
    const body = {
      action: 'saveFile',
      fileId: opts.fileId || '',
      folderId: opts.folderId || '',
      fileName: opts.fileName || '',
      mimeType: opts.mimeType || 'application/octet-stream',
      encoding: 'base64',
      content: b64,
      expectedUpdatedAt: opts.expectedUpdatedAt || '',
      force: Boolean(opts.force)
    };
    if (opts.overwriteByName !== undefined) {
      body.overwriteByName = Boolean(opts.overwriteByName);
    }
    const res = await callBridge(profile, body, {
      timeoutMs: opts.timeoutMs || 90000,
      signal: opts.signal
    });
    if (profile && profile.id && res && res.ok) {
      invalidateFolderCache(profile.id, opts.folderId || undefined);
    }
    return res;
  }

  async function trashFile(profile, fileId, opts) {
    const res = await callBridge(profile, {
      action: 'trashFile',
      fileId
    }, opts);
    if (profile && profile.id && res && res.ok) {
      invalidateFolderCache(profile.id);
      removeRecentFile(profile.id, fileId);
    }
    return res;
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
    // Electron Desktop uses native IPC Save Dialog via fallbackDownloadFn, not showSaveFilePicker
    if (global.TGISPlatform && global.TGISPlatform.isDesktop) return false;
    if (global.tgisDesktop) return false;
    return typeof global.showSaveFilePicker === 'function';
  }

  async function pickLocalFileHandle(suggestedName) {
    if (!supportsDirectLocalFileSave()) return null;
    try {
      return await global.showSaveFilePicker({
        suggestedName: suggestedName || 'TGIS_Layer.geojson',
        types: [{
          description: 'GeoJSON Layer',
          accept: { 'application/geo+json': ['.geojson', '.json'] }
        }]
      });
    } catch (err) {
      if (err && err.name === 'AbortError') return null;
      throw err;
    }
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
    findMatchingProfile,
    isSameCloudProfile,
    setActiveProfile,
    upsertProfile,
    deleteProfile,
    encodeShareConfig,
    decodeShareConfig,
    ping,
    listFolder,
    listAllFilesIndex,
    searchCachedEntries,
    getCachedFolderEntry,
    invalidateFolderCache,
    prefetchCommonFolders,
    formatCacheAge,
    getRecentFiles,
    recordRecentFile,
    removeRecentFile,
    createFolder,
    getFileMeta,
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
