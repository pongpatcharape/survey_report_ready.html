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
   * - On iPad / Web PWA: triggers clean browser download.
   */
  async function saveFile(filename, data, mimeType) {
    const safeName = String(filename || 'TGIS_Export').trim() || 'TGIS_Export';
    const desktop = getDesktopApi();
    if (desktop && typeof desktop.saveFile === 'function') {
      try {
        const bytes = await toUint8Array(data);
        const res = await desktop.saveFile({
          filename: safeName,
          bytes,
          mimeType: mimeType || (data && data.type) || 'application/octet-stream'
        });
        if (res && res.cancelled) {
          return { ok: false, cancelled: true, mode: 'electron-dialog' };
        }
        if (res && res.ok) {
          return { ok: true, mode: 'electron-dialog', path: res.filePath, filename: safeName };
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
   * Open Flight Index Studio.
   * - On Electron when openInNewWindow=true: spawns a separate desktop window (dual-monitor ready).
   * - Otherwise navigates within current window.
   */
  async function openFlightIndex(openInNewWindow) {
    const desktop = getDesktopApi();
    if (openInNewWindow && desktop && typeof desktop.openFlightIndexWindow === 'function') {
      await desktop.openFlightIndexWindow();
      return true;
    }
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
    if (!input) return false;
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

  /**
   * Show a lightweight floating toast for PWA updates or desktop events.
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
        'max-width:min(380px, calc(100vw - 32px))'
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
        setTimeout(() => { if (bar.parentNode) bar.remove(); }, 5000);
      }
    } catch (_) {}
  }

  function initPlatformIntegration() {
    document.documentElement.dataset.tgisRuntime = getRuntimeName();
    requestPersistentStorage();

    // 1) Electron Desktop: listen for files opened via Windows Explorer / File Menu
    const desktop = getDesktopApi();
    if (desktop && typeof desktop.onOpenFiles === 'function') {
      desktop.onOpenFiles((items) => {
        if (!Array.isArray(items) || !items.length) return;
        const files = items.map((item) => new File(
          [new Uint8Array(item.bytes)],
          item.name || 'imported.geojson',
          { type: item.mimeType || 'application/octet-stream' }
        ));
        // Wait briefly if page is still hydrating
        const tryDispatch = () => {
          if (!dispatchExternalFiles(files)) {
            setTimeout(() => dispatchExternalFiles(files), 800);
          }
        };
        if (document.readyState === 'complete') tryDispatch();
        else global.addEventListener('load', tryDispatch, { once: true });
      });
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

    // 3) Register Service Worker ONLY outside Electron Desktop App (Electron reads directly from local disk)
    if (!isDesktopApp() && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      global.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').then((reg) => {
          reg.addEventListener('updatefound', () => {
            const next = reg.installing;
            if (!next) return;
            next.addEventListener('statechange', () => {
              if (next.state === 'installed' && navigator.serviceWorker.controller) {
                showBridgeToast('มี TGIS เวอร์ชันใหม่พร้อมใช้งานแล้ว', 'รีโหลดอัปเดต', () => {
                  global.location.reload();
                });
              }
            });
          });
        }).catch(() => {});
      });
    }

    // 4) Enhance Flight Index link in Electron: Ctrl+Click or desktop helper opens in a 2nd window
    if (isDesktopApp()) {
      global.addEventListener('DOMContentLoaded', () => {
        const flightTab = document.getElementById('tab-flight-index');
        if (flightTab) {
          flightTab.title = 'Open Flight Index Studio (Ctrl+Click to open in a 2nd desktop window)';
          flightTab.addEventListener('click', (e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey) {
              e.preventDefault();
              openFlightIndex(true);
            }
          });
        }
      });
    }
  }

  // Expose globally
  global.TGISPlatform = {
    isDesktopApp,
    isIPadOrIOS,
    isStandalonePWA,
    getRuntimeName,
    saveFile,
    printOrExportPdf,
    openFlightIndex,
    requestPersistentStorage,
    dispatchExternalFiles,
    showBridgeToast
  };

  initPlatformIntegration();
})(window);
