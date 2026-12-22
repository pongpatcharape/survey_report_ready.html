/* ============================================================================
 * TGIS Cross-Platform Bridge (js/platform-bridge.js)
 * Unified adapter for:
 *  - PC Desktop App (Electron via window.tgisDesktop preload API)
 *  - iPad / PC Pro PWA (Standalone Service Worker + Persistent IndexedDB)
 *  - Standard Web Browser
 * ============================================================================ */
(function (global) {
  'use strict';

  function getDesktopApi() {
    return (global.tgisDesktop && typeof global.tgisDesktop === 'object') ? global.tgisDesktop : null;
  }

  function isDesktopApp() {
    return Boolean(getDesktopApi());
  }

  function isIPadOrIOS() {
    const ua = navigator.userAgent || '';
    const isAppleTouch = /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return isAppleTouch;
  }

  function isStandalonePWA() {
    if (isDesktopApp()) return false;
    return Boolean(
      (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) ||
      navigator.standalone === true
    );
  }

  function getRuntimeName() {
    if (isDesktopApp()) return 'desktop-electron';
    if (isStandalonePWA()) return isIPadOrIOS() ? 'ipad-pwa' : 'desktop-pwa';
    return isIPadOrIOS() ? 'ipad-browser' : 'web-browser';
  }

  async function toUint8Array(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      const ab = await data.arrayBuffer();
      return new Uint8Array(ab);
    }
    if (typeof data === 'string') {
      return new TextEncoder().encode(data);
    }
    throw new Error('Unsupported file payload type');
  }

  function browserDownloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || 'TGIS_Export';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Generous delay so iPad Safari never revokes before hand-off
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { ok: true, mode: 'browser-download', filename };
  }

  /**
   * Save a Blob, Uint8Array, ArrayBuffer, or String to disk.
   * - On PC Electron Desktop App: opens Native Windows Save Dialog & writes directly to disk.
   * - On iPad / Web PWA: triggers clean browser download synchronously inside user gesture.
   */
  async function saveFile(filename, data, mimeType, options) {
    const safeName = String(filename || 'TGIS_Export').trim() || 'TGIS_Export';
    const opts = options && typeof options === 'object' ? options : {};
    const desktop = getDesktopApi();
    if (desktop && typeof desktop.saveFile === 'function') {
      try {
        const bytes = await toUint8Array(data);
        const payload = {
          filename: safeName,
          bytes,
          mimeType: mimeType || (data && data.type) || 'application/octet-stream'
        };
        if (opts.defaultDir) payload.defaultDir = String(opts.defaultDir);
        if (opts.category) payload.category = String(opts.category);
        if (opts.title) payload.title = String(opts.title);

        const res = await desktop.saveFile(payload);
        if (res && res.cancelled) {
          return { ok: false, cancelled: true, mode: 'electron-dialog' };
        }
        if (res && res.ok) {
          return {
            ok: true,
            mode: 'electron-dialog',
            path: res.filePath,
            dirPath: res.dirPath || '',
            filename: safeName
          };
        }
        throw new Error((res && res.error) || 'Desktop save failed');
      } catch (err) {
        console.warn('[TGISPlatform] Electron saveFile fallback:', err);
      }
    }

    const blob = (typeof Blob !== 'undefined' && data instanceof Blob)
      ? data
      : new Blob([data], { type: mimeType || 'application/octet-stream' });
    return browserDownloadBlob(safeName, blob);
  }

  /**
   * Desktop-only Catalog & Read-Only GeoPackage API accessor.
   * Always returns null on iPad Safari, tablet, or standard web browsers.
   */
  function getDesktopCatalogApi() {
    const desktop = getDesktopApi();
    if (!desktop || typeof desktop.catalogGetFolders !== 'function') return null;
    return {
      getLastGpkgDir: () => typeof desktop.getLastGpkgDir === 'function' ? desktop.getLastGpkgDir() : Promise.resolve({ ok: false }),
      getFolders: () => desktop.catalogGetFolders(),
      pickFolder: () => desktop.catalogPickFolder(),
      removeFolder: (folderPath) => desktop.catalogRemoveFolder(folderPath),
      listDir: (dirPath) => desktop.catalogListDir(dirPath),
      inspectGpkg: (filePath) => desktop.catalogInspectGpkg(filePath),
      readGpkgLayer: (filePath, tableName) => desktop.catalogReadGpkgLayer(filePath, tableName),
      writeGpkgLayer: typeof desktop.catalogWriteGpkgLayer === 'function'
        ? (payload) => desktop.catalogWriteGpkgLayer(payload)
        : null,
      readGisFile: (filePath) => desktop.catalogReadGisFile(filePath),
      revealPath: (targetPath) => desktop.catalogRevealPath(targetPath)
    };
  }

  /**
   * Export PDF from Print Layout Studio (or print on web/iPad).
   * - On PC Electron Desktop App: renders crisp PDF via webContents.printToPDF() and saves via Save Dialog.
   * - On iPad / Web PWA: invokes window.print().
   */
  async function printOrExportPdf(options) {
    const opts = options || {};
    const desktop = getDesktopApi();
    if (desktop && typeof desktop.exportPdf === 'function') {
      try {
        const res = await desktop.exportPdf({
          filename: opts.filename || 'TGIS_Print_Layout.pdf',
          landscape: Boolean(opts.landscape),
          pageSize: opts.pageSize || 'A4'
        });
        if (res && res.cancelled) return { ok: false, cancelled: true, mode: 'electron-pdf' };
        if (res && res.ok) return { ok: true, mode: 'electron-pdf', path: res.filePath };
      } catch (err) {
        console.warn('[TGISPlatform] Electron exportPdf fallback to window.print():', err);
      }
    }
    global.print();
    return { ok: true, mode: 'browser-print' };
  }

  /**
   * Open Flight Index Editor within the current window.
   */
  async function openFlightIndex() {
    global.location.href = './flight-index.html';
    return true;
  }

  /**
   * Ask OS/Browser for persistent storage so iPadOS / Chrome avoid evicting IndexedDB workspaces.
   */
  async function requestPersistentStorage() {
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        const already = typeof navigator.storage.persisted === 'function'
          ? await navigator.storage.persisted()
          : false;
        if (!already) {
          return await navigator.storage.persist();
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  /**
   * Inject external File objects (from Electron Open-With or PWA file_handlers) into TGIS's file input.
   */
  function dispatchExternalFiles(fileList) {
    if (!fileList || !fileList.length) return false;
    const input = document.getElementById('file-json-input');
    if (input) {
      try {
        const dt = new DataTransfer();
        for (const f of fileList) dt.items.add(f);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch (err) {
        console.warn('[TGISPlatform] Could not dispatch external files:', err);
        return false;
      }
    }
    if (global.__TGIS_FLIGHT_API__ && typeof global.__TGIS_FLIGHT_API__.handleImportedFiles === 'function') {
      try {
        global.__TGIS_FLIGHT_API__.handleImportedFiles(Array.from(fileList));
        return true;
      } catch (err) {
        console.warn('[TGISPlatform] Could not dispatch external files to Flight Index:', err);
      }
    }
    return false;
  }

  /**
   * Show a lightweight floating toast for PWA/Web-Sync updates or desktop notifications.
   */
  function showBridgeToast(message, actionLabel, onAction) {
    try {
      let bar = document.getElementById('tgis-platform-toast');
      if (bar) bar.remove();
      bar = document.createElement('div');
      bar.id = 'tgis-platform-toast';
      bar.style.cssText = [
        'position:fixed',
        'right:16px',
        'bottom:max(70px, env(safe-area-inset-bottom, 16px) + 16px)',
        'z-index:99999',
        'background:#182536',
        'color:#ffffff',
        'padding:10px 14px',
        'border-radius:10px',
        'box-shadow:0 8px 24px rgba(15,23,42,0.28)',
        'font-family:Inter,Sarabun,sans-serif',
        'font-size:13px',
        'display:flex',
        'align-items:center',
        'gap:10px',
        'max-width:min(420px, calc(100vw - 32px))'
      ].join(';');

      const span = document.createElement('span');
      span.textContent = message;
      bar.appendChild(span);

      if (actionLabel && typeof onAction === 'function') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = actionLabel;
        btn.style.cssText = 'background:#3b82f6;color:#fff;border:none;border-radius:6px;padding:5px 10px;font-weight:600;cursor:pointer;white-space:nowrap;';
        btn.addEventListener('click', () => {
          bar.remove();
          onAction();
        });
        bar.appendChild(btn);
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '×';
      closeBtn.setAttribute('aria-label', 'Close');
      closeBtn.style.cssText = 'background:transparent;color:#94a3b8;border:none;font-size:18px;line-height:1;cursor:pointer;padding:0 2px;';
      closeBtn.addEventListener('click', () => bar.remove());
      bar.appendChild(closeBtn);

      document.body.appendChild(bar);
      if (!actionLabel) {
        setTimeout(() => { if (bar.parentNode) bar.remove(); }, 5500);
      }
    } catch (_) {}
  }

  /**
   * Cross-platform async text input modal (replaces window.prompt(), which Electron does not support).
   * Returns entered string on confirm, or null if cancelled.
   */
  function promptText(message, defaultValue, options) {
    const opts = options || {};
    return new Promise((resolve) => {
      try {
        const existing = document.getElementById('tgis-prompt-modal');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'tgis-prompt-modal';
        overlay.style.cssText = [
          'position:fixed', 'inset:0', 'z-index:100001',
          'background:rgba(15,23,42,0.45)', 'backdrop-filter:blur(4px)',
          '-webkit-backdrop-filter:blur(4px)',
          'display:flex', 'align-items:center', 'justify-content:center', 'padding:16px'
        ].join(';');

        const card = document.createElement('div');
        card.style.cssText = [
          'background:#ffffff', 'color:#182536', 'width:min(420px, 100%)',
          'border-radius:14px', 'box-shadow:0 20px 50px rgba(15,23,42,0.28)',
          'border:1px solid #e2e8f0', 'padding:18px 20px',
          'font-family:Inter,Sarabun,-apple-system,sans-serif', 'font-size:13.5px'
        ].join(';');

        const titleEl = document.createElement('div');
        titleEl.textContent = String(message || 'Enter value:');
        titleEl.style.cssText = 'font-weight:700;font-size:14.5px;margin-bottom:10px;color:#0f172a;';

        const inputEl = document.createElement('input');
        inputEl.type = 'text';
        inputEl.value = defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : '';
        if (opts.placeholder) inputEl.placeholder = String(opts.placeholder);
        inputEl.style.cssText = [
          'width:100%', 'padding:9px 11px', 'border:1px solid #cbd5e1',
          'border-radius:8px', 'font-size:13.5px', 'font-family:inherit',
          'color:#0f172a', 'background:#ffffff', 'outline:none', 'box-sizing:border-box'
        ].join(';');
        inputEl.addEventListener('focus', () => { inputEl.style.borderColor = '#2457a7'; });
        inputEl.addEventListener('blur', () => { inputEl.style.borderColor = '#cbd5e1'; });

        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:14px;';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.textContent = opts.cancelLabel || 'Cancel';
        cancelBtn.style.cssText = 'padding:7px 14px;border-radius:8px;border:1px solid #cbd5e1;background:#ffffff;color:#334155;font-weight:600;font-size:13px;cursor:pointer;';

        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.textContent = opts.okLabel || 'OK';
        okBtn.style.cssText = 'padding:7px 16px;border-radius:8px;border:none;background:#2457a7;color:#ffffff;font-weight:600;font-size:13px;cursor:pointer;';

        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(okBtn);
        card.appendChild(titleEl);
        card.appendChild(inputEl);
        card.appendChild(btnRow);
        overlay.appendChild(card);
        document.body.appendChild(overlay);

        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', onKeyDown, true);
          overlay.remove();
          resolve(val);
        };
        const onKeyDown = (ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            finish(null);
          } else if (ev.key === 'Enter') {
            ev.preventDefault();
            finish(inputEl.value);
          }
        };

        document.addEventListener('keydown', onKeyDown, true);
        cancelBtn.addEventListener('click', () => finish(null));
        okBtn.addEventListener('click', () => finish(inputEl.value));
        overlay.addEventListener('click', (ev) => { if (ev.target === overlay) finish(null); });

        setTimeout(() => {
          inputEl.focus();
          inputEl.select();
        }, 15);
      } catch (_) {
        resolve(null);
      }
    });
  }

  /**
   * Lightweight in-app modal for configuring Desktop Auto Web-Sync URL (GitHub Pages / HTTPS).
   */
  function showWebSyncConfigModal(info) {
    const desktop = getDesktopApi();
    if (!desktop || typeof desktop.setWebSyncUrl !== 'function') return;

    const existing = document.getElementById('tgis-websync-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'tgis-websync-modal';
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:100000',
      'background:rgba(15,23,42,0.48)', 'backdrop-filter:blur(4px)',
      'display:flex', 'align-items:center', 'justify-content:center', 'padding:16px'
    ].join(';');

    const card = document.createElement('div');
    card.style.cssText = [
      'background:#ffffff', 'color:#182536', 'width:min(480px, 100%)',
      'border-radius:14px', 'box-shadow:0 20px 50px rgba(15,23,42,0.28)',
      'padding:20px 22px', 'font-family:Inter,Sarabun,sans-serif', 'font-size:13.5px'
    ].join(';');

    const curUrl = (info && info.url) || '';
    const lastSync = (info && info.syncedAt)
      ? `Last synced: ${new Date(info.syncedAt).toLocaleString()} (${info.version || '-'})`
      : 'Not synced (using bundled offline build)';

    card.innerHTML = `
      <div style="font-size:16px;font-weight:700;margin-bottom:10px;">Auto Web-Sync</div>
      <label style="display:block;font-weight:600;margin-bottom:6px;">Web URL</label>
      <input id="tgis-websync-input" type="url" placeholder="https://username.github.io/tgis/"
        style="width:100%;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;outline:none;box-sizing:border-box;">
      <div id="tgis-websync-status" style="margin-top:8px;font-size:12px;color:#475569;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
        <button id="tgis-websync-cancel" type="button" style="padding:8px 14px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;cursor:pointer;font-weight:600;">Close</button>
        <button id="tgis-websync-save" type="button" style="padding:8px 14px;border-radius:8px;border:none;background:#2457a7;color:#fff;cursor:pointer;font-weight:600;">Save &amp; Check</button>
      </div>
    `;

    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const inputEl = card.querySelector('#tgis-websync-input');
    const statusEl = card.querySelector('#tgis-websync-status');
    const saveBtn = card.querySelector('#tgis-websync-save');
    const cancelBtn = card.querySelector('#tgis-websync-cancel');

    inputEl.value = curUrl;
    statusEl.textContent = lastSync;
    inputEl.focus();

    const closeModal = () => overlay.remove();
    cancelBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

    saveBtn.addEventListener('click', async () => {
      const nextUrl = inputEl.value.trim();
      saveBtn.disabled = true;
      saveBtn.textContent = 'Checking...';
      statusEl.style.color = '#2457a7';
      statusEl.textContent = nextUrl ? 'Saving URL and checking for updates...' : 'Disabling Auto Web-Sync...';
      try {
        const res = await desktop.setWebSyncUrl(nextUrl);
        if (!res || !res.ok) {
          statusEl.style.color = '#c2414b';
          statusEl.textContent = (res && res.error) || 'Failed to save URL';
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save & Check';
          return;
        }
        if (!nextUrl) {
          closeModal();
          showBridgeToast('Auto Web-Sync disabled');
          return;
        }
        const syncRes = await desktop.checkWebUpdate({ manual: true });
        closeModal();
        if (syncRes && syncRes.updated) {
          showBridgeToast(
            `Web update ready (${syncRes.version || 'latest'})`,
            'Reload',
            () => global.location.reload()
          );
        } else if (syncRes && syncRes.ok) {
          showBridgeToast(`Already up to date (${syncRes.version || 'latest'})`);
        } else {
          showBridgeToast(`URL saved, update check failed: ${(syncRes && syncRes.error) || 'check network or URL'}`);
        }
      } catch (err) {
        statusEl.style.color = '#c2414b';
        statusEl.textContent = 'Error: ' + err.message;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save & Check';
      }
    });
  }

  function initPlatformIntegration() {
    document.documentElement.dataset.tgisRuntime = getRuntimeName();
    requestPersistentStorage();

    // 1) Electron Desktop integrations
    const desktop = getDesktopApi();
    if (desktop) {
      if (typeof desktop.onOpenFiles === 'function') {
        desktop.onOpenFiles((items) => {
          if (!Array.isArray(items) || !items.length) return;
          const files = items.map((item) => {
            const bytes = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
            return new File([bytes], item.name || 'imported.geojson', {
              type: item.mimeType || 'application/octet-stream'
            });
          });
          const tryDispatch = () => {
            if (!dispatchExternalFiles(files)) {
              setTimeout(() => dispatchExternalFiles(files), 800);
            }
          };
          if (document.readyState === 'complete') tryDispatch();
          else global.addEventListener('load', tryDispatch, { once: true });
        });
      }

      // Menu Ctrl+P / Export Current Page to PDF: run page-specific PDF renderer first (fixes blank PDF on Flight Index)
      if (typeof desktop.onMenuExportPdf === 'function') {
        desktop.onMenuExportPdf(() => {
          if (typeof global.__tgisExportReportPdf === 'function') {
            global.__tgisExportReportPdf();
          } else {
            printOrExportPdf({ filename: 'TGIS_Workspace.pdf', landscape: true, pageSize: 'A4' });
          }
        });
      }

      // Auto Web-Sync notifications & config modal
      if (typeof desktop.onWebUpdateReady === 'function') {
        desktop.onWebUpdateReady((info) => {
          const ver = (info && info.version) ? ` (${info.version})` : '';
          showBridgeToast(
            `TGIS update downloaded${ver}`,
            'Reload',
            () => global.location.reload()
          );
        });
      }
      if (typeof desktop.onOpenSyncUrlModal === 'function') {
        desktop.onOpenSyncUrlModal((info) => showWebSyncConfigModal(info));
      }
    }

    // 2) PC PWA File Handling API (double-click .geojson/.kml/.gpkg on Windows when installed as PWA)
    if ('launchQueue' in global && global.launchQueue && typeof global.launchQueue.setConsumer === 'function') {
      global.launchQueue.setConsumer(async (launchParams) => {
        if (!launchParams || !Array.isArray(launchParams.files) || !launchParams.files.length) return;
        try {
          const files = await Promise.all(launchParams.files.map((handle) => handle.getFile()));
          dispatchExternalFiles(files);
        } catch (err) {
          console.warn('[TGISPlatform] launchQueue file read error:', err);
        }
      });
    }

    // 3) Register Service Worker ONLY outside Electron Desktop App (Electron reads from local disk / web-cache)
    if (!isDesktopApp() && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      global.addEventListener('load', () => {
        let updateToastShown = false;
        let reloadingForUpdate = false;
        let lastSwUpdateCheckAt = Date.now();
        const hadInitialController = Boolean(navigator.serviceWorker.controller);

        const triggerReloadForSw = (reg) => {
          if (reloadingForUpdate) return;
          reloadingForUpdate = true;
          if (reg && reg.waiting) {
            try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (_) {}
            setTimeout(() => global.location.reload(), 650);
          } else {
            global.location.reload();
          }
        };

        const promptSwUpdate = (reg) => {
          if (updateToastShown || reloadingForUpdate) return;
          updateToastShown = true;
          showBridgeToast('New TGIS update available', 'Reload', () => {
            triggerReloadForSw(reg);
          });
        };

        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (reloadingForUpdate) {
            global.location.reload();
          } else if (hadInitialController) {
            promptSwUpdate(null);
          }
        });

        navigator.serviceWorker.register('./sw.js').then((reg) => {
          // Catch an update that finished installing while the PWA was previously closed
          if (reg.waiting && navigator.serviceWorker.controller) {
            promptSwUpdate(reg);
          }
          reg.addEventListener('updatefound', () => {
            const next = reg.installing;
            if (!next) return;
            next.addEventListener('statechange', () => {
              if (next.state === 'installed' && navigator.serviceWorker.controller) {
                promptSwUpdate(reg);
              }
            });
          });
          // Re-check for SW updates when resuming a standalone iPad Home Screen PWA
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return;
            const now = Date.now();
            if ((now - lastSwUpdateCheckAt) < 60000) return;
            lastSwUpdateCheckAt = now;
            reg.update().catch(() => {});
          });
        }).catch(() => {});
      });
    }
  }

  const beforeNavigateHooks = new Set();
  let studioNavInFlight = false;

  function registerBeforeNavigate(fn) {
    if (typeof fn !== 'function') return () => {};
    beforeNavigateHooks.add(fn);
    return () => { beforeNavigateHooks.delete(fn); };
  }

  async function runBeforeNavigateHooks(timeoutMs = 1800) {
    if (!beforeNavigateHooks.size) return;
    const tasks = Array.from(beforeNavigateHooks).map((fn) =>
      Promise.resolve().then(() => fn()).catch((err) => {
        console.warn('[TGISPlatform] beforeNavigate hook error:', err);
      })
    );
    await Promise.race([
      Promise.allSettled(tasks),
      new Promise((resolve) => setTimeout(resolve, timeoutMs))
    ]);
  }

  function initStudioSwitcher() {
    const wire = () => {
      const wraps = document.querySelectorAll('.studio-switcher-wrap');
      if (!wraps.length) return;
      wraps.forEach((wrap) => {
        if (wrap.dataset.switcherWired === '1') return;
        const btn = wrap.querySelector('.studio-switcher-btn');
        const menu = wrap.querySelector('.studio-switcher-menu');
        if (!btn || !menu) return;
        wrap.dataset.switcherWired = '1';

        const setOpen = (open) => {
          menu.classList.toggle('hidden', !open);
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        };

        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const willOpen = menu.classList.contains('hidden');
          setOpen(willOpen);
        });
        menu.addEventListener('click', async (e) => {
          const link = e.target && e.target.closest ? e.target.closest('a.studio-switcher-item[href]') : null;
          if (!link) return;
          if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          if (link.target && link.target !== '_self') return;
          if (link.classList.contains('is-current') || link.getAttribute('aria-current') === 'page') {
            e.preventDefault();
            setOpen(false);
            return;
          }
          const targetHref = link.href;
          if (!targetHref) return;
          e.preventDefault();
          setOpen(false);
          if (studioNavInFlight) return;
          studioNavInFlight = true;
          try {
            await runBeforeNavigateHooks();
          } finally {
            studioNavInFlight = false;
          }
          global.location.href = targetHref;
        });
        document.addEventListener('click', (e) => {
          if (!wrap.contains(e.target)) setOpen(false);
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
            setOpen(false);
            btn.focus();
          }
        });
        global.addEventListener('pageshow', () => {
          studioNavInFlight = false;
          setOpen(false);
        });
      });
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', wire, { once: true });
    } else {
      wire();
    }
  }

  // Expose globally
  global.TGISPlatform = {
    isDesktopApp,
    isIPadOrIOS,
    isStandalonePWA,
    getRuntimeName,
    saveFile,
    getDesktopCatalogApi,
    printOrExportPdf,
    openFlightIndex,
    requestPersistentStorage,
    dispatchExternalFiles,
    showBridgeToast,
    promptText,
    showWebSyncConfigModal,
    initStudioSwitcher,
    registerBeforeNavigate,
    runBeforeNavigateHooks
  };

  initPlatformIntegration();
  initStudioSwitcher();
})(window);
