'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tgisDesktop', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },

  /** Save binary/text file using native Windows Save Dialog */
  saveFile: (payload) => ipcRenderer.invoke('tgis:save-file', payload),

  /** Last remembered GeoPackage save directory */
  getLastGpkgDir: () => ipcRenderer.invoke('tgis:get-last-gpkg-dir'),

  /** PC Desktop Catalog Panel APIs (Read-Only GeoPackage & Folder Tree) */
  catalogGetFolders: () => ipcRenderer.invoke('tgis:catalog-get-folders'),
  catalogPickFolder: () => ipcRenderer.invoke('tgis:catalog-pick-folder'),
  catalogRemoveFolder: (folderPath) => ipcRenderer.invoke('tgis:catalog-remove-folder', folderPath),
  catalogListDir: (dirPath) => ipcRenderer.invoke('tgis:catalog-list-dir', dirPath),
  catalogInspectGpkg: (filePath) => ipcRenderer.invoke('tgis:catalog-inspect-gpkg', filePath),
  catalogReadGpkgLayer: (filePath, tableName) => ipcRenderer.invoke('tgis:catalog-read-gpkg-layer', { filePath, tableName }),
  catalogWriteGpkgLayer: (payload) => ipcRenderer.invoke('tgis:catalog-write-gpkg-layer', payload),
  catalogReadGisFile: (filePath) => ipcRenderer.invoke('tgis:catalog-read-gis-file', filePath),
  catalogRevealPath: (targetPath) => ipcRenderer.invoke('tgis:catalog-reveal-path', targetPath),

  /** Export current Print Layout page directly to PDF via Chromium printToPDF */
  exportPdf: (options) => ipcRenderer.invoke('tgis:export-pdf', options),

  /** Open local Windows data folder (%APPDATA%\TGIS Studio) */
  openDataFolder: () => ipcRenderer.invoke('tgis:open-data-folder'),

  /** Auto Web-Sync APIs */
  getWebSyncStatus: () => ipcRenderer.invoke('tgis:websync-status'),
  setWebSyncUrl: (url) => ipcRenderer.invoke('tgis:websync-set-url', url),
  checkWebUpdate: (options) => ipcRenderer.invoke('tgis:websync-check', options),
  resetWebCache: () => ipcRenderer.invoke('tgis:websync-reset'),

  /** Receive external GIS files opened via Windows Explorer or File -> Open */
  onOpenFiles: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('tgis:open-files', (_event, files) => callback(files));
    ipcRenderer.send('tgis:renderer-ready');
  },

  /** Menu Ctrl+P / Export PDF hook so Flight Index renders high-res sheet before printToPDF */
  onMenuExportPdf: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('tgis:menu-export-pdf', () => callback());
  },

  /** Notify renderer when Auto Web-Sync finished caching a newer web version */
  onWebUpdateReady: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('tgis:web-update-ready', (_event, info) => callback(info));
  },

  /** Open in-app modal to configure Web Update URL */
  onOpenSyncUrlModal: (callback) => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('tgis:open-sync-url-modal', (_event, info) => callback(info));
  }
});
