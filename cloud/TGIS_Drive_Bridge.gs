/**
 * ============================================================================
 * TGIS GeoStudio — Google Drive Cloud Hub Bridge (Google Apps Script)
 * ============================================================================
 * วิธีตั้งค่า (3 นาที):
 *   1. สร้างโฟลเดอร์ใน Google Drive (เช่น TGIS_Central_Hub) แล้วคัดลอก Folder ID จาก URL
 *   2. ใส่ค่า ROOT_FOLDER_ID และ DEPARTMENT_PIN ด้านล่างให้เรียบร้อย
 *   3. กด Deploy > New deployment > Web app
 *      - Execute as: Me (บัญชีเจ้าของ Drive)
 *      - Who has access: Anyone (เพื่อให้เข้าถึงผ่านรหัส PIN ได้จาก iPad โดยไม่ต้องล็อกอินซ้ำทุกชม.)
 *   4. คัดลอก Web App URL ไปใส่ใน TGIS > Cloud Hub > Setup พร้อม PIN
 *
 * ความปลอดภัย:
 *   - ตรวจรหัส PIN ทุกคำขอ
 *   - บังคับตรวจสอบว่าทุกโฟลเดอร์และไฟล์อยู่ภายใน ROOT_FOLDER_ID เท่านั้น (ไม่มีทางเห็นไฟล์อื่นใน Drive)
 *   - การลบไฟล์ใช้ setTrashed(true) ย้ายลงถังขยะ Google Drive (กู้คืนได้ 30 วัน)
 * ============================================================================
 */

const ROOT_FOLDER_ID = 'PASTE_YOUR_GOOGLE_DRIVE_FOLDER_ID_HERE';
const DEPARTMENT_PIN = '1234'; // เปลี่ยนเป็นรหัสผ่านแผนกหรือรหัสส่วนตัวของคุณ

const ALLOWED_EXT_RE = /\.(geojson|json|gpkg|kml|kmz|zip|csv|gpx)$/i;
const BINARY_EXT_RE = /\.(gpkg|kmz|zip)$/i;

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getRootFolder() {
  if (!ROOT_FOLDER_ID || ROOT_FOLDER_ID === 'PASTE_YOUR_GOOGLE_DRIVE_FOLDER_ID_HERE') {
    throw new Error('ROOT_FOLDER_ID is not configured in Apps Script.');
  }
  return DriveApp.getFolderById(ROOT_FOLDER_ID);
}

function ensureSubfolder(parent, name) {
  const it = parent.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent.createFolder(name);
}

/**
 * Security Jail: verify folder or file is strictly inside ROOT_FOLDER_ID
 */
function isFolderInsideRoot(folder, rootId, depth) {
  const d = depth || 0;
  if (d > 15) return false;
  if (folder.getId() === rootId) return true;
  const parents = folder.getParents();
  while (parents.hasNext()) {
    const p = parents.next();
    if (isFolderInsideRoot(p, rootId, d + 1)) return true;
  }
  return false;
}

function isFileInsideRoot(file, rootId) {
  const parents = file.getParents();
  while (parents.hasNext()) {
    if (isFolderInsideRoot(parents.next(), rootId, 0)) return true;
  }
  return false;
}

function resolveSafeFolder(folderId, root) {
  if (!folderId || folderId === root.getId()) return root;
  const f = DriveApp.getFolderById(folderId);
  if (!isFolderInsideRoot(f, root.getId(), 0)) {
    throw new Error('Access denied: folder is outside the configured TGIS Cloud Hub.');
  }
  return f;
}

function buildBreadcrumb(folder, root) {
  const trail = [];
  let cur = folder;
  let guard = 0;
  while (cur && guard < 15) {
    trail.unshift({ id: cur.getId(), name: cur.getName() });
    if (cur.getId() === root.getId()) break;
    const parents = cur.getParents();
    let next = null;
    while (parents.hasNext()) {
      const p = parents.next();
      if (isFolderInsideRoot(p, root.getId(), 0)) {
        next = p;
        break;
      }
    }
    cur = next;
    guard++;
  }
  return trail;
}

function doGet() {
  return jsonOut({
    ok: true,
    service: 'TGIS Drive Cloud Hub Bridge',
    version: 2,
    supportsMeta: true,
    configured: Boolean(ROOT_FOLDER_ID && ROOT_FOLDER_ID !== 'PASTE_YOUR_GOOGLE_DRIVE_FOLDER_ID_HERE')
  });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const req = JSON.parse(raw);

    if (String(req.pin || '') !== String(DEPARTMENT_PIN)) {
      return jsonOut({ ok: false, error: 'Invalid Passcode / PIN.' });
    }

    const root = getRootFolder();
    const action = String(req.action || 'ping');

    if (action === 'ping') {
      const layersFolder = ensureSubfolder(root, 'Layers');
      const projectsFolder = ensureSubfolder(root, 'Projects');
      return jsonOut({
        ok: true,
        root: { id: root.getId(), name: root.getName() },
        layersFolderId: layersFolder.getId(),
        projectsFolderId: projectsFolder.getId()
      });
    }

    if (action === 'list') {
      const isRootReq = !req.folderId || req.folderId === root.getId();
      if (isRootReq) {
        ensureSubfolder(root, 'Layers');
        ensureSubfolder(root, 'Projects');
      }
      const folder = resolveSafeFolder(req.folderId, root);

      const folders = [];
      const fIt = folder.getFolders();
      while (fIt.hasNext()) {
        const sf = fIt.next();
        if (sf.isTrashed()) continue;
        folders.push({
          id: sf.getId(),
          name: sf.getName(),
          updatedAt: sf.getLastUpdated().toISOString()
        });
      }
      folders.sort((a, b) => a.name.localeCompare(b.name, 'th'));

      const files = [];
      const fiIt = folder.getFiles();
      while (fiIt.hasNext()) {
        const fl = fiIt.next();
        if (fl.isTrashed()) continue;
        const fname = fl.getName();
        if (!ALLOWED_EXT_RE.test(fname)) continue;
        files.push({
          id: fl.getId(),
          name: fname,
          size: fl.getSize(),
          mimeType: fl.getMimeType(),
          updatedAt: fl.getLastUpdated().toISOString()
        });
      }
      files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

      return jsonOut({
        ok: true,
        folder: { id: folder.getId(), name: folder.getName() },
        breadcrumb: buildBreadcrumb(folder, root),
        folders,
        files
      });
    }

    if (action === 'listIndex') {
      const maxDepth = Math.min(5, Math.max(1, Number(req.maxDepth) || 4));
      const maxFiles = Math.min(500, Math.max(50, Number(req.maxFiles) || 400));
      const maxFolders = 60;
      const queue = [{ folder: root, path: root.getName(), depth: 0 }];
      const visited = {};
      const files = [];
      let folderCount = 0;
      let truncated = false;

      while (queue.length > 0 && folderCount < maxFolders) {
        const cur = queue.shift();
        const curId = cur.folder.getId();
        if (visited[curId]) continue;
        visited[curId] = true;
        folderCount++;

        const fiIt = cur.folder.getFiles();
        while (fiIt.hasNext()) {
          if (files.length >= maxFiles) {
            truncated = true;
            break;
          }
          const fl = fiIt.next();
          if (fl.isTrashed()) continue;
          const fname = fl.getName();
          if (!ALLOWED_EXT_RE.test(fname)) continue;
          files.push({
            id: fl.getId(),
            name: fname,
            size: fl.getSize(),
            mimeType: fl.getMimeType(),
            updatedAt: fl.getLastUpdated().toISOString(),
            folderId: curId,
            folderPath: cur.path
          });
        }
        if (truncated) break;

        if (cur.depth < maxDepth) {
          const fIt = cur.folder.getFolders();
          while (fIt.hasNext()) {
            const sf = fIt.next();
            if (sf.isTrashed()) continue;
            queue.push({
              folder: sf,
              path: cur.path + ' / ' + sf.getName(),
              depth: cur.depth + 1
            });
          }
        }
      }
      if (queue.length > 0) truncated = true;
      files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

      return jsonOut({
        ok: true,
        root: { id: root.getId(), name: root.getName() },
        files,
        folderCount,
        truncated
      });
    }

    if (action === 'createFolder') {
      const parent = resolveSafeFolder(req.parentId, root);
      const cleanName = String(req.name || '').trim().replace(/[\/\\:*?"<>|]+/g, '_');
      if (!cleanName) return jsonOut({ ok: false, error: 'Folder name is required.' });
      const created = ensureSubfolder(parent, cleanName);
      return jsonOut({
        ok: true,
        folder: {
          id: created.getId(),
          name: created.getName(),
          updatedAt: created.getLastUpdated().toISOString()
        }
      });
    }

    if (action === 'getFileMeta') {
      const fileId = String(req.fileId || '').trim();
      if (!fileId) return jsonOut({ ok: false, error: 'fileId is required.' });
      const file = DriveApp.getFileById(fileId);
      if (file.isTrashed() || !isFileInsideRoot(file, root.getId())) {
        return jsonOut({ ok: false, notFound: true, error: 'Access denied or file not found in Cloud Hub.' });
      }
      let parentId = '';
      try {
        const pIt = file.getParents();
        if (pIt.hasNext()) parentId = pIt.next().getId();
      } catch (_) {}
      return jsonOut({
        ok: true,
        file: {
          id: file.getId(),
          name: file.getName(),
          size: file.getSize(),
          mimeType: file.getMimeType(),
          updatedAt: file.getLastUpdated().toISOString(),
          folderId: parentId
        }
      });
    }

    if (action === 'readFile') {
      const fileId = String(req.fileId || '').trim();
      if (!fileId) return jsonOut({ ok: false, error: 'fileId is required.' });
      const file = DriveApp.getFileById(fileId);
      if (file.isTrashed() || !isFileInsideRoot(file, root.getId())) {
        return jsonOut({ ok: false, error: 'Access denied or file not found in Cloud Hub.' });
      }
      const fname = file.getName();
      const isBinary = BINARY_EXT_RE.test(fname);
      const blob = file.getBlob();
      return jsonOut({
        ok: true,
        file: {
          id: file.getId(),
          name: fname,
          size: file.getSize(),
          mimeType: file.getMimeType(),
          updatedAt: file.getLastUpdated().toISOString(),
          encoding: isBinary ? 'base64' : 'utf8',
          content: isBinary ? Utilities.base64Encode(blob.getBytes()) : blob.getDataAsString('UTF-8')
        }
      });
    }

    if (action === 'saveFile') {
      const content = String(req.content || '');
      const encoding = String(req.encoding || 'utf8');
      const mimeType = String(req.mimeType || 'application/geo+json');
      const fileId = String(req.fileId || '').trim();
      const force = Boolean(req.force);
      const expectedUpdatedAt = String(req.expectedUpdatedAt || '').trim();

      if (fileId) {
        const existing = DriveApp.getFileById(fileId);
        if (existing.isTrashed() || !isFileInsideRoot(existing, root.getId())) {
          return jsonOut({ ok: false, error: 'Target file is not in Cloud Hub or was deleted.' });
        }
        const remoteUpdatedAt = existing.getLastUpdated().toISOString();
        if (!force && expectedUpdatedAt && remoteUpdatedAt !== expectedUpdatedAt) {
          const rMs = Date.parse(remoteUpdatedAt);
          const eMs = Date.parse(expectedUpdatedAt);
          if (isFinite(rMs) && isFinite(eMs) && rMs > eMs + 1500) {
            return jsonOut({
              ok: false,
              conflict: true,
              fileId: existing.getId(),
              fileName: existing.getName(),
              remoteUpdatedAt
            });
          }
        }
        if (encoding === 'base64') {
          const rawBytes = Utilities.base64Decode(content);
          const parentIt = existing.getParents();
          const parentFolder = parentIt.hasNext() ? parentIt.next() : root;
          const keepName = req.fileName ? String(req.fileName).trim() : existing.getName();
          // Create new binary file FIRST so data is never lost if Drive quota fails
          const created = parentFolder.createFile(Utilities.newBlob(rawBytes, mimeType, keepName));
          try { existing.setTrashed(true); } catch (_) {}
          return jsonOut({
            ok: true,
            file: {
              id: created.getId(),
              name: created.getName(),
              size: created.getSize(),
              updatedAt: created.getLastUpdated().toISOString()
            }
          });
        } else {
          existing.setContent(content);
          if (req.fileName && String(req.fileName).trim()) {
            const safeRename = String(req.fileName).trim().replace(/[\/\\:*?"<>|]+/g, '_');
            if (ALLOWED_EXT_RE.test(safeRename) && safeRename !== existing.getName()) {
              existing.setName(safeRename);
            }
          }
          return jsonOut({
            ok: true,
            file: {
              id: existing.getId(),
              name: existing.getName(),
              size: existing.getSize(),
              updatedAt: existing.getLastUpdated().toISOString()
            }
          });
        }
      }

      // Create new file inside folderId — or overwrite same-name file in-place if present
      const targetFolder = resolveSafeFolder(req.folderId, root);
      const cleanName = String(req.fileName || 'TGIS_Layer.geojson').trim().replace(/[\/\\:*?"<>|]+/g, '_');
      if (!ALLOWED_EXT_RE.test(cleanName)) {
        return jsonOut({ ok: false, error: 'File extension is not allowed in Cloud Hub.' });
      }

      if (req.overwriteByName !== false) {
        const dupIt = targetFolder.getFilesByName(cleanName);
        while (dupIt.hasNext()) {
          const sameFile = dupIt.next();
          if (sameFile.isTrashed()) continue;
          if (encoding === 'base64') {
            const rawBytes = Utilities.base64Decode(content);
            const replaced = targetFolder.createFile(Utilities.newBlob(rawBytes, mimeType, cleanName));
            try { sameFile.setTrashed(true); } catch (_) {}
            return jsonOut({
              ok: true,
              overwritten: true,
              file: {
                id: replaced.getId(),
                name: replaced.getName(),
                size: replaced.getSize(),
                updatedAt: replaced.getLastUpdated().toISOString()
              }
            });
          } else {
            sameFile.setContent(content);
            return jsonOut({
              ok: true,
              overwritten: true,
              file: {
                id: sameFile.getId(),
                name: sameFile.getName(),
                size: sameFile.getSize(),
                updatedAt: sameFile.getLastUpdated().toISOString()
              }
            });
          }
        }
      }

      let blob;
      if (encoding === 'base64') {
        blob = Utilities.newBlob(Utilities.base64Decode(content), mimeType, cleanName);
      } else {
        blob = Utilities.newBlob(content, mimeType, cleanName);
      }
      const newFile = targetFolder.createFile(blob);
      return jsonOut({
        ok: true,
        file: {
          id: newFile.getId(),
          name: newFile.getName(),
          size: newFile.getSize(),
          updatedAt: newFile.getLastUpdated().toISOString()
        }
      });
    }

    if (action === 'trashFile') {
      const fileId = String(req.fileId || '').trim();
      if (!fileId) return jsonOut({ ok: false, error: 'fileId is required.' });
      const file = DriveApp.getFileById(fileId);
      if (!isFileInsideRoot(file, root.getId())) {
        return jsonOut({ ok: false, error: 'Access denied: file is outside Cloud Hub.' });
      }
      file.setTrashed(true);
      return jsonOut({ ok: true, trashedId: fileId, name: file.getName() });
    }

    return jsonOut({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}
