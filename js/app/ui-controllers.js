/* ============================================================================
 * TGIS App Module 6/6 — Page Navigation, Event Wiring, Modals, Docks & App Boot (js/app/ui-controllers.js)
 * ============================================================================ */
'use strict';

// =====================================================================
function setActivePage(pageName) {
  // Lock current map zoom/pan on the active project before switching tabs
  syncMapViewToProject(false);
  if (pageName === 'layout' && typeof resetMapGestureState === 'function') {
    resetMapGestureState({ rollbackDrag: true, clearTouchAim: true });
  }
  store.activePage = pageName === 'layout' ? 'layout' : 'map';
  const isMap = store.activePage === 'map';
  document.getElementById('page-map').classList.toggle('hidden', !isMap);
  document.getElementById('page-layout').classList.toggle('hidden', isMap);
  document.getElementById('tab-map').classList.toggle('active', isMap);
  document.getElementById('tab-map').setAttribute('aria-pressed', String(isMap));
  document.getElementById('tab-layout').classList.toggle('active', !isMap);
  document.getElementById('tab-layout').setAttribute('aria-pressed', String(!isMap));
  saveStore();
  if (isMap) {
    if (typeof invalidateSvgCtmCache === 'function') invalidateSvgCtmCache();
    renderMapPage();
    // Ensure crisp canvas redraw after CSS Grid layout settles on PC
    requestAnimationFrame(() => {
      const p = currentProject();
      if (p && store.activePage === 'map') renderMapCanvas(p, getEditorProjection(p));
    });
  } else {
    renderLayoutPage();
  }
}

function renderProjectDropdown() {
  const sel = document.getElementById('project-select');
  sel.innerHTML = store.projects.map((p) =>
    `<option value="${escapeXml(p.id)}" ${p.id === store.activeProjectId ? 'selected' : ''}>${escapeXml(p.name)}</option>`
  ).join('');
  if (typeof refreshProjectCloudStatusUI === 'function') refreshProjectCloudStatusUI();
}

function syncMapToolbarUI() {
  const projData = currentProject();
  const actLyr = activeLayer(projData);
  const actKind = layerGeomType(actLyr);

  // Auto-align drawShape with active layer geometry type when entering Create mode
  if (mapMode === 'create' && drawShape !== 'copy') {
    if (actKind === 'point' && drawShape !== 'point') drawShape = 'point';
    else if (actKind === 'line' && drawShape !== 'line' && drawShape !== 'extend') drawShape = 'line';
    else if (actKind === 'polygon' && (drawShape === 'point' || drawShape === 'line' || drawShape === 'extend')) drawShape = 'poly';
  }

  document.querySelectorAll('[data-map-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-map-mode') === mapMode);
  });

  const selSub = document.getElementById('select-submodes');
  const drawSub = document.getElementById('draw-submodes');
  const editSub = document.getElementById('edit-submodes');
  if (selSub) selSub.classList.toggle('hidden', mapMode !== 'select');
  if (drawSub) drawSub.classList.toggle('hidden', mapMode !== 'create');
  if (editSub) editSub.classList.toggle('hidden', mapMode !== 'edit');

  // Show only Create shape buttons matching Active Layer geometry type
  document.querySelectorAll('[data-draw-shape]').forEach((btn) => {
    const sh = btn.getAttribute('data-draw-shape');
    let visible = true;
    if (sh === 'poly' || sh === 'rect2' || sh === 'rect3' || sh === 'circle') visible = (actKind === 'polygon');
    else if (sh === 'line' || sh === 'extend') visible = (actKind === 'line');
    else if (sh === 'point') visible = (actKind === 'point');
    btn.classList.toggle('hidden', !visible);
    btn.classList.toggle('soft-active', sh === drawShape);
  });

  // Contextual Continue Line Start/End controls
  const extCtrl = document.getElementById('extend-end-controls');
  const extCtx = (mapMode === 'create' && drawShape === 'extend' && actKind === 'line' && typeof getResolvedLineExtendContext === 'function')
    ? getResolvedLineExtendContext(projData)
    : null;
  if (extCtrl) {
    extCtrl.classList.toggle('hidden', !extCtx);
    if (extCtx) {
      const btnS = document.getElementById('btn-extend-start');
      const btnE = document.getElementById('btn-extend-end');
      if (btnS) btnS.classList.toggle('soft-active', extCtx.end === 'start');
      if (btnE) btnE.classList.toggle('soft-active', extCtx.end === 'end');
    }
  }

  // Contextual Circle exact radius controls (visible once center point is placed)
  const cirCtrl = document.getElementById('circle-radius-controls');
  if (cirCtrl) {
    const showCir = mapMode === 'create' && drawShape === 'circle' && actKind === 'polygon' && draftPoints.length === 1;
    cirCtrl.classList.toggle('hidden', !showCir);
  }

  // Show Undo Pt / Finish / Cancel in Create bar only for multi-point drafting
  const undoDraftBtn = document.getElementById('btn-undo-draft-pt');
  const finPoly = document.getElementById('btn-finish-poly');
  const canPoly = document.getElementById('btn-cancel-poly');
  const drawSep = document.getElementById('draw-actions-sep');
  const showPolyDraftBtns = mapMode === 'create' && drawShape !== 'copy' && drawShape !== 'point';
  const showUndoDraft = showPolyDraftBtns && draftPoints.length > 0;
  const showFinishBtn = showPolyDraftBtns && drawShape !== 'circle';
  if (undoDraftBtn) undoDraftBtn.classList.toggle('hidden', !showUndoDraft);
  if (finPoly) finPoly.classList.toggle('hidden', !showFinishBtn);
  if (canPoly) canPoly.classList.toggle('hidden', !showPolyDraftBtns);
  if (drawSep) drawSep.classList.toggle('hidden', !showPolyDraftBtns);

  // Edit sub-mode buttons
  document.querySelectorAll('[data-edit-tool]').forEach((btn) => {
    btn.classList.toggle('soft-active', btn.getAttribute('data-edit-tool') === editTool);
  });

  // Selection indicators & Clear button
  const selCount = selectedFeatureRefs.length || (selectedFeatureRef ? 1 : 0);
  const clearBtn = document.getElementById('btn-clear-selection');
  if (clearBtn) clearBtn.disabled = (selCount === 0);
  const multiBtn = document.getElementById('btn-multi-select');
  if (multiBtn) multiBtn.classList.toggle('active', multiSelectEnabled);
  const selPill = document.getElementById('sel-count-pill');
  if (selPill) {
    selPill.textContent = String(selCount);
    selPill.title = `${selCount} selected`;
    selPill.classList.toggle('hidden', selCount === 0);
  }

  // Merge Selected button (visible when >=2 features selected in Active Layer)
  const mergeBtn = document.getElementById('btn-edit-merge-sel');
  if (mergeBtn) {
    const actSelCount = actLyr ? selectedFeatureRefs.filter((r) => r.layerId === actLyr.id).length : 0;
    mergeBtn.classList.toggle('hidden', actSelCount < 2);
  }

  // Reshape Undo Pt / Apply / Cancel buttons & separator
  const undoReshape = document.getElementById('btn-undo-reshape-pt');
  const finReshape = document.getElementById('btn-finish-reshape');
  const canReshape = document.getElementById('btn-cancel-reshape');
  const showReshapeBtns = mapMode === 'edit' && editTool === 'reshape' && draftPoints.length > 0;
  if (undoReshape) undoReshape.classList.toggle('hidden', !showReshapeBtns);
  if (finReshape) finReshape.classList.toggle('hidden', !showReshapeBtns);
  if (canReshape) canReshape.classList.toggle('hidden', !showReshapeBtns);
  const editSep = document.getElementById('edit-actions-sep');
  if (editSep) {
    const showMerge = mergeBtn && !mergeBtn.classList.contains('hidden');
    editSep.classList.toggle('hidden', !showMerge && !showReshapeBtns);
  }

  // Cursor feedback
  const svg = document.getElementById('map-svg');
  if (svg) {
    if (mapMode === 'create') {
      svg.style.cursor = drawShape === 'copy' ? 'copy' : 'crosshair';
    } else if (mapMode === 'edit') {
      if (editTool === 'move' || editTool === 'move_label') svg.style.cursor = 'grab';
      else if (editTool === 'reshape') svg.style.cursor = 'crosshair';
      else svg.style.cursor = 'default';
    } else {
      svg.style.cursor = 'default';
    }
  }

  // ---- iPad / Touch & Apple Pencil Controls (Strictly Hidden on Non-Touch PC!) ----
  const touchPenUi = typeof isTouchPenUiActive === 'function' ? isTouchPenUiActive() : false;
  const inputSep = document.getElementById('cap-input-sep');
  const btnInputMode = document.getElementById('btn-input-mode');
  const btnDrawFreehand = document.getElementById('btn-draw-freehand');
  const btnReshapeFreehand = document.getElementById('btn-reshape-freehand');
  const drawDock = document.getElementById('map-draw-dock');

  if (!touchPenUi) {
    if (inputSep) inputSep.classList.add('hidden');
    if (btnInputMode) btnInputMode.classList.add('hidden');
    if (btnDrawFreehand) btnDrawFreehand.classList.add('hidden');
    if (btnReshapeFreehand) btnReshapeFreehand.classList.add('hidden');
    if (drawDock) drawDock.classList.add('hidden');
    document.body.classList.remove('has-draw-dock');
    return;
  }

  const isPencilMode = stylusInputMode === 'pencil';
  if (inputSep) inputSep.classList.remove('hidden');
  if (btnInputMode) {
    btnInputMode.classList.remove('hidden');
    btnInputMode.classList.toggle('is-pencil', isPencilMode);
    btnInputMode.classList.toggle('is-touch', !isPencilMode);
    btnInputMode.setAttribute('aria-pressed', String(isPencilMode));
    const icPen = btnInputMode.querySelector('.icon-input-pencil');
    const icTouch = btnInputMode.querySelector('.icon-input-touch');
    const lbl = document.getElementById('input-mode-lbl');
    if (icPen) icPen.classList.toggle('hidden', !isPencilMode);
    if (icTouch) icTouch.classList.toggle('hidden', isPencilMode);
    if (lbl) lbl.textContent = isPencilMode ? 'Pencil' : 'Touch';
  }

  const canCreateFreehand = mapMode === 'create' && (drawShape === 'poly' || drawShape === 'line' || drawShape === 'extend');
  if (btnDrawFreehand) {
    btnDrawFreehand.classList.toggle('hidden', !canCreateFreehand);
    btnDrawFreehand.classList.toggle('soft-active', Boolean(penFreehandEnabled));
    btnDrawFreehand.setAttribute('aria-pressed', String(Boolean(penFreehandEnabled)));
  }

  const canReshapeFreehand = mapMode === 'edit' && editTool === 'reshape';
  if (btnReshapeFreehand) {
    btnReshapeFreehand.classList.toggle('hidden', !canReshapeFreehand);
    btnReshapeFreehand.classList.toggle('soft-active', Boolean(penFreehandEnabled));
    btnReshapeFreehand.setAttribute('aria-pressed', String(Boolean(penFreehandEnabled)));
  }

  // Lightweight fast-path for updating draft vertex count & dock buttons during rapid drawing
  // (avoids full querySelectorAll toolbar scan on every single vertex tap!)
  syncMapDrawDockOnly();
}

function syncMapDrawDockOnly() {
  // Keep top bar draft action buttons synced for PC Mouse users too
  const undoDraftBtn = document.getElementById('btn-undo-draft-pt');
  const showPolyDraftBtns = mapMode === 'create' && drawShape !== 'copy' && drawShape !== 'point';
  if (undoDraftBtn) undoDraftBtn.classList.toggle('hidden', !(showPolyDraftBtns && draftPoints.length > 0));

  const undoReshape = document.getElementById('btn-undo-reshape-pt');
  const finReshape = document.getElementById('btn-finish-reshape');
  const canReshape = document.getElementById('btn-cancel-reshape');
  const showReshapeBtns = mapMode === 'edit' && editTool === 'reshape' && draftPoints.length > 0;
  if (undoReshape) undoReshape.classList.toggle('hidden', !showReshapeBtns);
  if (finReshape) finReshape.classList.toggle('hidden', !showReshapeBtns);
  if (canReshape) canReshape.classList.toggle('hidden', !showReshapeBtns);
  const editSep = document.getElementById('edit-actions-sep');
  const mergeBtn = document.getElementById('btn-edit-merge-sel');
  if (editSep) {
    const showMerge = mergeBtn && !mergeBtn.classList.contains('hidden');
    editSep.classList.toggle('hidden', !showMerge && !showReshapeBtns);
  }

  const touchPenUi = typeof isTouchPenUiActive === 'function' ? isTouchPenUiActive() : false;
  const drawDock = document.getElementById('map-draw-dock');
  if (!touchPenUi || !drawDock) return;

  const isPencilMode = stylusInputMode === 'pencil';
  const canCreateFreehand = mapMode === 'create' && (drawShape === 'poly' || drawShape === 'line' || drawShape === 'extend');
  const canReshapeFreehand = mapMode === 'edit' && editTool === 'reshape';

  const isCreateSketch = mapMode === 'create' && drawShape !== 'copy';
  const isReshapeSketch = mapMode === 'edit' && editTool === 'reshape';
  const isVertexSelected = mapMode === 'edit' && editTool === 'vertex' && Boolean(selectedFeatureRef && selectedVertex);
  const showDrawDock = isCreateSketch || isReshapeSketch || isVertexSelected;

  drawDock.classList.toggle('hidden', !showDrawDock);
  document.body.classList.toggle('has-draw-dock', showDrawDock);
  if (!showDrawDock) return;

  const statusEl = document.getElementById('dock-draw-status');
  const btnAddPt = document.getElementById('btn-dock-add-pt');
  const btnUndoPt = document.getElementById('btn-dock-undo-pt');
  const btnFinish = document.getElementById('btn-dock-finish');
  const finishLbl = document.getElementById('dock-finish-lbl');
  const btnDelVtx = document.getElementById('btn-dock-del-vtx');
  const btnCancel = document.getElementById('btn-dock-cancel');

  const isMultiPtSketch = (isCreateSketch && drawShape !== 'point') || isReshapeSketch;
  const ptCount = draftPoints.length;
  const hasAim = Boolean(touchAimPoint);

  if (statusEl) {
    if (isVertexSelected) {
      statusEl.textContent = 'Vertex · Ready';
    } else if (penFreehandEnabled && isPencilMode && (canCreateFreehand || canReshapeFreehand)) {
      statusEl.textContent = 'Freehand · Draw';
    } else if (!isPencilMode) {
      statusEl.textContent = hasAim
        ? `Aim Ready · ${ptCount} pt${ptCount === 1 ? '' : 's'}`
        : `Touch · ${ptCount} pt${ptCount === 1 ? '' : 's'}`;
    } else {
      statusEl.textContent = drawShape === 'point' && isCreateSketch
        ? 'Pencil · Tap to place'
        : `Pencil · ${ptCount} pt${ptCount === 1 ? '' : 's'}`;
    }
  }

  // Show "Add Pt" button in Touch Draw mode (or whenever touchAimPoint is parked)
  const showAddPt = (isCreateSketch || isReshapeSketch) && (!isPencilMode || hasAim);
  if (btnAddPt) {
    btnAddPt.classList.toggle('hidden', !showAddPt);
    btnAddPt.classList.toggle('active', hasAim);
    btnAddPt.classList.toggle('soft-active', !hasAim);
  }

  if (btnUndoPt) {
    btnUndoPt.classList.toggle('hidden', !(isMultiPtSketch && ptCount > 0));
  }

  const showFinish = (isCreateSketch && drawShape !== 'point' && drawShape !== 'circle' && ptCount > 0) || (isReshapeSketch && ptCount > 0);
  if (btnFinish) {
    btnFinish.classList.toggle('hidden', !showFinish);
    let minReq = 2;
    if (isReshapeSketch) minReq = 2;
    else if (drawShape === 'extend') minReq = 1;
    else if (drawShape === 'poly') minReq = 3;
    else if (drawShape === 'rect2') minReq = 2;
    else if (drawShape === 'rect3') minReq = 3;
    btnFinish.disabled = ptCount < minReq;
    if (finishLbl) finishLbl.textContent = isReshapeSketch ? 'Reshape' : 'Finish';
  }

  if (btnDelVtx) {
    btnDelVtx.classList.toggle('hidden', !isVertexSelected);
  }

  if (btnCancel) {
    btnCancel.classList.toggle('hidden', !(ptCount > 0 || hasAim));
  }

  // Hide separator inside bottom dock when no action button is currently visible (e.g. "Pencil · 0 จุด")
  const dockSep = drawDock.querySelector('.draw-dock-sep');
  if (dockSep) {
    const anyBtnVisible =
      (btnAddPt && !btnAddPt.classList.contains('hidden')) ||
      (btnUndoPt && !btnUndoPt.classList.contains('hidden')) ||
      (btnFinish && !btnFinish.classList.contains('hidden')) ||
      (btnDelVtx && !btnDelVtx.classList.contains('hidden')) ||
      (btnCancel && !btnCancel.classList.contains('hidden'));
    dockSep.classList.toggle('hidden', !anyBtnVisible);
  }
}



function bindEvents() {
  document.getElementById('tab-map').addEventListener('click', () => setActivePage('map'));
  document.getElementById('tab-layout').addEventListener('click', () => setActivePage('layout'));
  document.getElementById('status-close').addEventListener('click', hideStatus);

  // UTM Zone (47N / 48N) Selector Sync (Topbar & Import Modal)
  const handleUtmZoneChange = (val) => {
    store.utmZone = Number(val) === 48 ? 48 : 47;
    syncUtmZoneUI();
    saveStore();
    showStatus(`Import CRS set to WGS84 / UTM Zone ${store.utmZone}N`, false);
  };
  const topUtmSel = document.getElementById('utm-zone-select');
  const modUtmSel = document.getElementById('modal-utm-zone-select');
  if (topUtmSel) topUtmSel.addEventListener('change', (e) => handleUtmZoneChange(e.target.value));
  if (modUtmSel) modUtmSel.addEventListener('change', (e) => handleUtmZoneChange(e.target.value));

  // Multi-project controls
  document.getElementById('project-select').addEventListener('change', (e) => {
    store.activeProjectId = e.target.value;
    selectedFeatureRef = null;
    selectedVertex = null;
    lineExtendTarget = null;
    draftPoints = [];
    const proj = currentProject();
    selectedElementId = proj.layoutElements[0] ? proj.layoutElements[0].id : null;
    if (!restoreMapViewFromProject(proj)) {
      mapView = { tx: 60, ty: 50, k: 1 };
    }
    projectCloudLastError = '';
    saveStore();
    renderMapPage();
    markLayoutDirty();
    if (typeof refreshProjectCloudStatusUI === 'function') refreshProjectCloudStatusUI();
    if (typeof checkAndSyncProjectFromCloud === 'function') {
      checkAndSyncProjectFromCloud(proj, { silent: true, forceCheck: true, autoPullIfClean: true });
    }
  });

  const topbarSaveProjBtn = document.getElementById('btn-topbar-save-project');
  if (topbarSaveProjBtn) {
    topbarSaveProjBtn.addEventListener('click', () => {
      saveProjectToCloud(currentProject());
    });
  }

  const topbarSyncProjBtn = document.getElementById('btn-topbar-sync-project');
  if (topbarSyncProjBtn) {
    topbarSyncProjBtn.addEventListener('click', () => {
      if (typeof checkAndSyncProjectFromCloud === 'function') {
        checkAndSyncProjectFromCloud(currentProject(), { silent: false, forceCheck: true, autoPullIfClean: true });
      }
    });
  }

  document.getElementById('btn-new-project').addEventListener('click', async () => {
    const defaultName = `Project ${store.projects.length + 1}`;
    const typed = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('Enter new project name:', defaultName)
      : window.prompt('Enter new project name:', defaultName);
    if (typed === null) return;
    const fresh = createProject((typed || '').trim() || defaultName);
    store.projects.push(fresh);
    store.activeProjectId = fresh.id;
    selectedFeatureRef = null;
    selectedVertex = null;
    draftPoints = [];
    selectedElementId = fresh.layoutElements[0] ? fresh.layoutElements[0].id : null;
    saveStore();
    renderProjectDropdown();
    renderMapPage();
    markLayoutDirty();
    showStatus(`Created "${fresh.name}"`, false);
  });

  // Project Management & Safe Double-Check Delete Modal
  function openProjectManageModal() {
    const proj = currentProject();
    const featTotal = (proj.layers || []).reduce((sum, l) => sum + liveFeatures(l).length, 0);
    document.getElementById('proj-manage-name').value = proj.name || '';
    document.getElementById('proj-manage-summary').textContent = `${(proj.layers || []).length} layers · ${featTotal} features`;
    const canDelete = store.projects.length > 1;
    const revealBtn = document.getElementById('btn-proj-del-reveal');
    const onlyOneHint = document.getElementById('proj-del-only-one-hint');
    const confirmBox = document.getElementById('proj-del-confirm-box');
    const confirmChk = document.getElementById('proj-del-confirm-chk');
    const delBtn = document.getElementById('btn-del-project');
    confirmBox.classList.add('hidden');
    confirmChk.checked = false;
    delBtn.disabled = true;
    revealBtn.disabled = !canDelete;
    onlyOneHint.classList.toggle('hidden', canDelete);
    document.getElementById('proj-del-warning-text').innerHTML =
      `Permanently delete <b>"${escapeXml(proj.name || 'Untitled')}"</b> (${(proj.layers || []).length} layers, ${featTotal} features). Export <b>Backup (.gpkg)</b> first if needed.`;

    // Update Storage Health Meter
    const badgeEl = document.getElementById('proj-storage-badge');
    const detailEl = document.getElementById('proj-storage-detail');
    const barEl = document.getElementById('proj-storage-bar-fill');
    if (badgeEl && detailEl && barEl) {
      try {
        const leanProj = typeof buildDehydratedProjectSnapshot === 'function'
          ? buildDehydratedProjectSnapshot(proj).project
          : proj;
        const leanStore = typeof buildDehydratedStoreSnapshot === 'function'
          ? buildDehydratedStoreSnapshot(store)
          : store;
        const projBytes = new Blob([JSON.stringify(leanProj)]).size;
        const allBytes = new Blob([JSON.stringify(leanStore)]).size;
        const fmtMb = (b) => b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / (1024 * 1024)).toFixed(2)} MB`;
        badgeEl.textContent = `This project: ${fmtMb(projBytes)}`;
        detailEl.textContent = `Workspace total (${store.projects.length} project${store.projects.length > 1 ? 's' : ''}): ${fmtMb(allBytes)}`;
        const softLimit = 100 * 1024 * 1024; // 100 MB comfort bar
        const pct = Math.max(3, Math.min(100, Math.round((allBytes / softLimit) * 100)));
        barEl.style.width = `${pct}%`;
        barEl.style.background = pct > 75 ? 'var(--danger)' : (pct > 45 ? '#d97706' : 'var(--accent)');
        if (navigator.storage && typeof navigator.storage.estimate === 'function') {
          navigator.storage.estimate().then((est) => {
            if (est && est.quota) {
              const usedMb = ((est.usage || allBytes) / (1024 * 1024)).toFixed(1);
              const quotaMb = (est.quota / (1024 * 1024)).toFixed(0);
              detailEl.textContent = `Workspace (${store.projects.length} proj): ${fmtMb(allBytes)} · Browser cache: ${usedMb} / ${quotaMb} MB`;
            }
          }).catch(() => {});
        }
      } catch (_) {}
    }
    document.getElementById('project-manage-modal').classList.remove('hidden');
  }

  function closeProjectManageModal() {
    document.getElementById('project-manage-modal').classList.add('hidden');
  }

  document.getElementById('btn-manage-project').addEventListener('click', openProjectManageModal);
  document.getElementById('btn-project-manage-close').addEventListener('click', closeProjectManageModal);
  document.getElementById('project-manage-modal').addEventListener('click', (e) => {
    if (e.target.id === 'project-manage-modal') closeProjectManageModal();
  });

  document.getElementById('btn-rename-project').addEventListener('click', () => {
    const proj = currentProject();
    const nextName = (document.getElementById('proj-manage-name').value || '').trim();
    if (!nextName) {
      showStatus('Please enter a project name.', true);
      return;
    }
    proj.name = nextName;
    saveStore();
    renderProjectDropdown();
    renderMapPage();
    closeProjectManageModal();
    showStatus(`Renamed project to "${nextName}"`, false);
  });

  document.getElementById('btn-dup-project').addEventListener('click', () => {
    const src = currentProject();
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = 'proj_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
    copy.name = `${src.name} (Copy)`;
    // Unlink cloned project and its layers from original Drive files & local .gpkg tables so saving copy never overwrites source
    copy.projectDriveFileId = '';
    copy.cloud = null;
    delete copy._cloudRemoteNewer;
    if (Array.isArray(copy.layers)) {
      copy.layers.forEach((lyr) => {
        if (!lyr || typeof lyr !== 'object') return;
        delete lyr.cloud;
        delete lyr.localGpkgSource;
        delete lyr._cloudRemoteNewer;
      });
    }
    store.projects.push(copy);
    store.activeProjectId = copy.id;
    saveStore();
    renderProjectDropdown();
    renderMapPage();
    markLayoutDirty();
    closeProjectManageModal();
    showStatus(`Cloned as "${copy.name}"`, false);
  });

  document.getElementById('btn-proj-backup-gpkg').addEventListener('click', () => {
    closeProjectManageModal();
    openExportModal();
  });

  document.getElementById('btn-proj-del-reveal').addEventListener('click', () => {
    if (store.projects.length <= 1) {
      showStatus('At least one project must remain.', true);
      return;
    }
    const confirmBox = document.getElementById('proj-del-confirm-box');
    const confirmChk = document.getElementById('proj-del-confirm-chk');
    const delBtn = document.getElementById('btn-del-project');
    confirmChk.checked = false;
    delBtn.disabled = true;
    confirmBox.classList.remove('hidden');
  });

  document.getElementById('btn-proj-del-cancel').addEventListener('click', () => {
    document.getElementById('proj-del-confirm-box').classList.add('hidden');
    document.getElementById('proj-del-confirm-chk').checked = false;
    document.getElementById('btn-del-project').disabled = true;
  });

  document.getElementById('proj-del-confirm-chk').addEventListener('change', (e) => {
    document.getElementById('btn-del-project').disabled = !e.target.checked;
  });

  document.getElementById('btn-del-project').addEventListener('click', () => {
    if (store.projects.length <= 1) {
      showStatus('At least one project must remain.', true);
      return;
    }
    if (!document.getElementById('proj-del-confirm-chk').checked) return;
    const cur = currentProject();
    store.projects = store.projects.filter((p) => p.id !== cur.id);
    store.activeProjectId = store.projects[0].id;
    selectedFeatureRef = null;
    selectedVertex = null;
    saveStore();
    renderProjectDropdown();
    renderMapPage();
    markLayoutDirty();
    closeProjectManageModal();
    showStatus(`Deleted project "${cur.name}"`, false);
  });

  document.getElementById('project-name-input').addEventListener('input', (e) => {
    const proj = currentProject();
    proj.name = e.target.value || 'Untitled Project';
    saveStore();
    renderProjectDropdown();
  });

  // Cloud Hub Modal Controls (Fast 2-Step Google Drive Picker, Cache, Search, Recent & Project Sync)
  let activeCloudTab = 'browser';
  let cloudCurrentFolderId = '';
  let cloudCurrentFolderPath = '';
  let cloudCurrentFolders = [];
  let cloudCurrentFiles = [];
  let cloudJumpMode = 'root'; // 'root' | 'layers' | 'projects' | 'recent'
  let cloudSearchQuery = '';
  let cloudSelectedFile = null;
  let isCloudImporting = false;
  let cloudImportAbortCtrl = null;
  let cloudEditingProfileId = null;

  function fileExtBadge(name) {
    const m = String(name || '').match(/\.([a-z0-9]+)$/i);
    return m ? m[1].toUpperCase() : 'FILE';
  }

  function syncCloudJumpPills() {
    document.querySelectorAll('[data-cloud-jump]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-cloud-jump') === cloudJumpMode && !cloudSearchQuery);
    });
  }

  function updateCloudCacheBadge(cachedAt, fromCache) {
    const el = document.getElementById('cloud-cache-badge');
    if (!el) return;
    if (!cachedAt) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    const age = window.TGISCloud && window.TGISCloud.formatCacheAge
      ? window.TGISCloud.formatCacheAge(cachedAt)
      : '';
    el.textContent = fromCache ? `Cached · ${age}` : `Updated · ${age || 'Just now'}`;
    el.classList.remove('hidden');
  }

  function setCloudBrowserLocked(locked) {
    const ids = [
      'cloud-active-profile-select',
      'btn-cloud-new-folder',
      'btn-cloud-refresh',
      'cloud-search-input',
      'btn-cloud-scan-all',
      'btn-cloud-save-active-layer'
    ];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = Boolean(locked);
    });
    document.querySelectorAll('[data-cloud-jump]').forEach((b) => {
      b.disabled = Boolean(locked);
    });
  }

  function renderCloudSelectionBar() {
    const bar = document.getElementById('cloud-import-bar');
    const readyView = document.getElementById('cloud-import-ready-view');
    const progView = document.getElementById('cloud-import-progress-view');
    if (!bar || !readyView || !progView) return;

    if (!cloudSelectedFile && !isCloudImporting) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    readyView.classList.toggle('hidden', isCloudImporting);
    progView.classList.toggle('hidden', !isCloudImporting);

    if (!isCloudImporting && cloudSelectedFile) {
      const nameEl = document.getElementById('cloud-selected-name');
      const metaEl = document.getElementById('cloud-selected-meta');
      if (nameEl) nameEl.textContent = cloudSelectedFile.name || 'File';
      if (metaEl) {
        const parts = [
          window.TGISCloud.formatFileSize(cloudSelectedFile.size),
          window.TGISCloud.formatCloudTime(cloudSelectedFile.updatedAt)
        ];
        if (cloudSelectedFile.folderPath) parts.push(cloudSelectedFile.folderPath);
        metaEl.textContent = parts.join(' · ');
      }
      const impBtn = document.getElementById('btn-cloud-import-selected');
      const trBtn = document.getElementById('btn-cloud-trash-selected');
      if (impBtn) impBtn.disabled = false;
      if (trBtn) trBtn.disabled = false;
    }
  }

  function setCloudImportProgress(phase, text, pct) {
    const lbl = document.getElementById('cloud-import-phase-label');
    const fill = document.getElementById('cloud-import-progress-fill');
    const cancelBtn = document.getElementById('btn-cloud-import-cancel');
    if (phase === 'idle') {
      isCloudImporting = false;
      cloudImportAbortCtrl = null;
      setCloudBrowserLocked(false);
      renderCloudSelectionBar();
      return;
    }
    isCloudImporting = true;
    setCloudBrowserLocked(true);
    renderCloudSelectionBar();
    if (lbl) lbl.textContent = text || '';
    if (fill) {
      if (phase === 'downloading') {
        fill.classList.add('is-indeterminate');
        fill.style.width = '';
      } else {
        fill.classList.remove('is-indeterminate');
        fill.style.width = `${Math.max(10, Math.min(100, Number(pct) || 80))}%`;
      }
    }
    if (cancelBtn) {
      cancelBtn.disabled = (phase !== 'downloading');
    }
  }

  function selectCloudFileItem(fileItem) {
    if (isCloudImporting) return;
    cloudSelectedFile = fileItem || null;
    const listEl = document.getElementById('cloud-items-list');
    if (listEl) {
      const selId = cloudSelectedFile ? cloudSelectedFile.id : '';
      listEl.querySelectorAll('[data-cloud-select-file]').forEach((row) => {
        const isSel = Boolean(selId) && row.getAttribute('data-cloud-select-file') === selId;
        row.classList.toggle('is-selected', isSel);
        row.setAttribute('aria-selected', isSel ? 'true' : 'false');
      });
    }
    renderCloudSelectionBar();
  }

  function renderCloudItemsList(profile, folders, files, opts) {
    const o = opts || {};
    const listEl = document.getElementById('cloud-items-list');
    if (!listEl) return;

    if (!folders.length && !files.length) {
      const emptyMsg = o.emptyText || 'Folder is empty.';
      listEl.innerHTML = `<div style="padding:18px;text-align:center;color:var(--fg-muted);font-size:12.5px;border:1px dashed var(--bd-hairline);border-radius:9px;">${escapeXml(emptyMsg)}</div>`;
      return;
    }

    const selId = cloudSelectedFile ? cloudSelectedFile.id : '';
    const folderHtml = folders.map((f) => `
      <div class="cloud-item-row" data-cloud-open-folder="${escapeXml(f.id)}">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
          <span aria-hidden="true" class="ms-icon" style="font-size:19px;color:var(--accent);flex-shrink:0;">folder</span>
          <span style="font-weight:650;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(f.name)}</span>
        </div>
        <span aria-hidden="true" class="ms-icon" style="font-size:18px;color:var(--fg-muted);">chevron_right</span>
      </div>
    `).join('');

    const fileHtml = files.map((f) => {
      const isSel = selId === f.id;
      const metaParts = [
        window.TGISCloud.formatFileSize(f.size),
        window.TGISCloud.formatCloudTime(f.updatedAt)
      ];
      if (o.showPath && f.folderPath) metaParts.push(f.folderPath);
      return `
        <div class="cloud-item-row ${isSel ? 'is-selected' : ''}" role="option" aria-selected="${isSel ? 'true' : 'false'}" data-cloud-select-file="${escapeXml(f.id)}">
          <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
            <span aria-hidden="true" class="ms-icon" style="font-size:18px;color:${isSel ? 'var(--accent)' : 'var(--fg-secondary)'};flex-shrink:0;">description</span>
            <div style="min-width:0;">
              <div style="font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(f.name)}</div>
              <div style="font-size:11px;color:var(--fg-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(metaParts.join(' · '))}</div>
            </div>
          </div>
          <span class="badge" style="flex-shrink:0;font-size:10.5px;">${escapeXml(fileExtBadge(f.name))}</span>
        </div>
      `;
    }).join('');

    listEl.innerHTML = folderHtml + fileHtml;

    listEl.querySelectorAll('[data-cloud-open-folder]').forEach((row) => {
      row.addEventListener('click', () => {
        if (isCloudImporting) return;
        cloudSearchQuery = '';
        const sInp = document.getElementById('cloud-search-input');
        if (sInp) sInp.value = '';
        refreshCloudHubBrowser(row.getAttribute('data-cloud-open-folder'), { useCache: true });
      });
    });

    listEl.querySelectorAll('[data-cloud-select-file]').forEach((row) => {
      row.addEventListener('click', () => {
        const fid = row.getAttribute('data-cloud-select-file');
        const item = files.find((x) => x.id === fid);
        if (item) selectCloudFileItem(item);
      });
    });
  }

  function renderCloudSearchOrRecentView() {
    const profile = window.TGISCloud.getActiveProfile();
    if (!profile || !profile.url) return;
    const statusEl = document.getElementById('cloud-browser-status');
    const crumbEl = document.getElementById('cloud-breadcrumb');
    const q = String(cloudSearchQuery || '').trim();

    if (q) {
      if (crumbEl) crumbEl.classList.add('hidden');
      const cachedMatches = window.TGISCloud.searchCachedEntries(profile.id, q);
      // Merge current folder files in case current folder wasn't in cache yet
      const mergedMap = new Map();
      cachedMatches.forEach((f) => mergedMap.set(f.id, f));
      const qLower = q.toLowerCase();
      cloudCurrentFiles.forEach((f) => {
        if (f && f.id && !mergedMap.has(f.id) && String(f.name || '').toLowerCase().includes(qLower)) {
          mergedMap.set(f.id, { ...f, folderId: cloudCurrentFolderId, folderPath: cloudCurrentFolderPath });
        }
      });
      const results = Array.from(mergedMap.values());
      renderCloudItemsList(profile, [], results, {
        showPath: true,
        emptyText: `No files matching "${q}".`
      });
      if (statusEl) {
        statusEl.style.color = 'var(--fg-muted)';
        statusEl.textContent = `${results.length} match(es)`;
      }
      syncCloudJumpPills();
      return;
    }

    if (cloudJumpMode === 'recent') {
      if (crumbEl) crumbEl.classList.add('hidden');
      updateCloudCacheBadge(0, false);
      const recents = window.TGISCloud.getRecentFiles(profile.id);
      renderCloudItemsList(profile, [], recents, {
        showPath: true,
        emptyText: 'No recent files yet.'
      });
      if (statusEl) {
        statusEl.style.color = 'var(--fg-muted)';
        statusEl.textContent = `${recents.length} recent file(s)`;
      }
      syncCloudJumpPills();
    }
  }

  function setCloudHubTab(tab) {
    activeCloudTab = (tab === 'setup' || tab === 'presets') ? tab : 'browser';
    document.querySelectorAll('[data-cloud-tab]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-cloud-tab') === activeCloudTab);
    });
    document.getElementById('cloud-tab-browser').classList.toggle('hidden', activeCloudTab !== 'browser');
    document.getElementById('cloud-tab-setup').classList.toggle('hidden', activeCloudTab !== 'setup');
    document.getElementById('cloud-tab-presets').classList.toggle('hidden', activeCloudTab !== 'presets');
    if (activeCloudTab === 'browser') {
      refreshProjectCloudStatusUI();
      refreshCloudHubBrowser(cloudCurrentFolderId, { useCache: true });
    }
    if (activeCloudTab === 'setup') syncCloudSetupForm();
  }

  function renderCloudProfileDropdowns() {
    const profiles = window.TGISCloud.getProfiles();
    const active = window.TGISCloud.getActiveProfile();
    const browserSel = document.getElementById('cloud-active-profile-select');
    const setupSel = document.getElementById('cloud-setup-profile-select');
    const opts = profiles.length
      ? profiles.map((p) => `<option value="${escapeXml(p.id)}">${escapeXml(p.name)}</option>`).join('')
      : '<option value="">-- No Profile --</option>';
    if (browserSel) {
      browserSel.innerHTML = opts;
      if (active) browserSel.value = active.id;
    }
    if (setupSel) {
      setupSel.innerHTML = opts;
      if (cloudEditingProfileId && profiles.some((p) => p.id === cloudEditingProfileId)) {
        setupSel.value = cloudEditingProfileId;
      } else if (active) {
        setupSel.value = active.id;
        cloudEditingProfileId = active.id;
      } else {
        cloudEditingProfileId = null;
      }
    }
  }

  function syncCloudSetupForm(forceNew) {
    renderCloudProfileDropdowns();
    const prof = forceNew ? null : window.TGISCloud.getProfileById(cloudEditingProfileId);
    document.getElementById('cloud-setup-name').value = prof ? prof.name : (window.TGISCloud.getProfiles().length ? 'Personal Drive' : 'Team Drive');
    document.getElementById('cloud-setup-url').value = prof ? prof.url : '';
    document.getElementById('cloud-setup-pin').value = prof ? prof.pin : '';
    document.getElementById('btn-cloud-del-profile').disabled = !prof;
    if (forceNew) cloudEditingProfileId = null;
  }

  async function loadCloudFileIntoProject(profile, fileItem, fallbackFolderId) {
    if (!profile || !fileItem || !fileItem.id || isCloudImporting) return;
    const statusEl = document.getElementById('cloud-browser-status');
    const sizeStr = fileItem.size ? ` (${window.TGISCloud.formatFileSize(fileItem.size)})` : '';
    const targetFolderId = fileItem.folderId || fallbackFolderId || '';
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    cloudImportAbortCtrl = abortCtrl;

    setCloudImportProgress('downloading', `Step 1/2: Downloading "${fileItem.name}"${sizeStr}…`, 35);
    if (statusEl) {
      statusEl.style.color = 'var(--accent)';
      statusEl.textContent = `Downloading "${fileItem.name}"…`;
    }
    const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-load', 95000) : 0;
    try {
      const res = await window.TGISCloud.readFile(profile, fileItem.id, {
        signal: abortCtrl ? abortCtrl.signal : undefined,
        timeoutMs: 35000,
        retryTimeoutMs: 60000,
        retries: 1,
        onRetry: () => {
          setCloudImportProgress('downloading', `Step 1/2: Reconnecting & downloading "${fileItem.name}"…`, 35);
          if (statusEl) {
            statusEl.style.color = 'var(--accent)';
            statusEl.textContent = `Reconnecting to ${profile.name}…`;
          }
        }
      });
      const f = res.file;
      setCloudImportProgress('parsing', `Step 2/2: Parsing "${f.name}"…`, 80);
      if (statusEl) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = `Parsing "${f.name}"…`;
      }
      // Yield one paint cycle so Phase 2 progress renders cleanly before synchronous parsing
      await new Promise((r) => setTimeout(r, 20));

      const lower = f.name.toLowerCase();
      let recordKind = 'file';
      if (lower.endsWith('.gpkg')) {
        recordKind = 'gpkg';
        const bytes = window.TGISCloud.decodeBase64ToUint8Array(f.content);
        await importGpkgArrayBuffer(bytes.buffer, f.name);
      } else if (lower.endsWith('.kmz')) {
        const bytes = window.TGISCloud.decodeBase64ToUint8Array(f.content);
        const parsed = await window.TGISIO.parseKmzBytes(bytes.buffer, f.name);
        addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, f.name);
      } else if (lower.endsWith('.zip')) {
        const bytes = window.TGISCloud.decodeBase64ToUint8Array(f.content);
        const parsed = await window.TGISIO.parseShapefileZip(bytes.buffer, f.name, store.utmZone);
        addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, f.name);
      } else if (lower.endsWith('.kml')) {
        const parsed = window.TGISIO.parseKmlText(f.content, f.name);
        addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, f.name);
      } else if (lower.endsWith('.gpx')) {
        const parsed = window.TGISIO.parseGpxText(f.content, f.name);
        addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, f.name);
      } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
        const parsedCsv = window.TGISIO.parseCsvText(f.content);
        window.TGISCloud.recordRecentFile(profile.id, {
          id: f.id, name: f.name, size: f.size, updatedAt: f.updatedAt,
          folderId: targetFolderId, folderPath: fileItem.folderPath || cloudCurrentFolderPath, kind: 'csv'
        });
        document.getElementById('gdrive-modal').classList.add('hidden');
        openCsvImportModal({ ...parsedCsv, kind: 'delimited', rawText: f.content }, f.name);
        return;
      } else if (lower.endsWith('.xlsx')) {
        const bytes = window.TGISCloud.decodeBase64ToUint8Array(f.content);
        const parsedWb = await window.TGISIO.parseXlsxArrayBuffer(bytes.buffer);
        window.TGISCloud.recordRecentFile(profile.id, {
          id: f.id, name: f.name, size: f.size, updatedAt: f.updatedAt,
          folderId: targetFolderId, folderPath: fileItem.folderPath || cloudCurrentFolderPath, kind: 'xlsx'
        });
        document.getElementById('gdrive-modal').classList.add('hidden');
        openXlsxImportModal(parsedWb, f.name);
        return;
      } else {
        const parsed = JSON.parse(f.content);
        if (parsed && parsed.type === 'GISReportStudioProject') {
          recordKind = 'project';
          await rehydrateSmartProjectPayload(parsed);
          const existingProj = (store.projects || []).find((p) => getProjectDriveFileId(p) === f.id);
          if (existingProj && parsed.project && Array.isArray(parsed.project.layers)) {
            // Smart Upsert: update existing Drive-linked project in-place instead of creating duplicates in dropdown
            const remote = typeof normalizeProject === 'function' ? normalizeProject(parsed.project) : parsed.project;
            const keepId = existingProj.id;
            Object.keys(existingProj).forEach((k) => { delete existingProj[k]; });
            Object.assign(existingProj, remote, { id: keepId });
            if (typeof normalizeProject === 'function') normalizeProject(existingProj);
            if (Array.isArray(undoStack)) {
              for (let i = undoStack.length - 1; i >= 0; i--) {
                if (undoStack[i] && undoStack[i].projectId === keepId) undoStack.splice(i, 1);
              }
            }
            store.activeProjectId = keepId;
            markProjectCloudSynced(existingProj, {
              profileId: profile.id,
              profileUrl: profile.url || '',
              rootFolderId: profile.rootFolderId || '',
              fileId: f.id,
              folderId: targetFolderId || profile.projectsFolderId || profile.rootFolderId || '',
              fileName: f.name,
              updatedAt: f.updatedAt
            });
            selectedFeatureRef = null;
            selectedFeatureRefs = [];
            selectedVertex = null;
            selectedElementId = existingProj.layoutElements && existingProj.layoutElements[0] ? existingProj.layoutElements[0].id : null;
            if (!restoreMapViewFromProject(existingProj)) {
              mapView = { tx: 60, ty: 50, k: 1 };
            }
            saveStore();
            renderProjectDropdown();
            renderMapPage();
            markLayoutDirty();
            refreshProjectCloudStatusUI();
            showStatus(`Synced project "${existingProj.name}" from ${profile.name}`, false);
          } else {
            importJsonFileObject(parsed, f.name);
            const loadedProj = currentProject();
            if (loadedProj) {
              markProjectCloudSynced(loadedProj, {
                profileId: profile.id,
                profileUrl: profile.url || '',
                rootFolderId: profile.rootFolderId || '',
                fileId: f.id,
                folderId: targetFolderId || profile.projectsFolderId || profile.rootFolderId || '',
                fileName: f.name,
                updatedAt: f.updatedAt
              });
              saveStore();
              refreshProjectCloudStatusUI();
            }
          }
        } else {
          recordKind = 'layer';
          const proj = currentProject();
          const wasEmpty = !proj.layers.length;
          const rawFeats = Array.isArray(parsed.features) ? parsed.features : [];
          const normFeats = [];
          rawFeats.forEach((feat, idx) => {
            if (!feat || !feat.geometry) return;
            const norm = normalizeGeometry(feat.geometry, store.utmZone);
            if (!norm) return;
            normFeats.push({
              type: 'Feature',
              properties: {
                uid: (feat.properties && feat.properties.uid) || `cld_${Date.now().toString(36)}_${idx}`,
                deleted: false,
                updated: (feat.properties && feat.properties.updated) || f.updatedAt,
                ...(feat.properties || {})
              },
              geometry: norm
            });
          });
          const meta = parsed.tgisLayerMeta || {};
          const existingLyr = (proj.layers || []).find((l) => l && l.cloud && l.cloud.fileId === f.id);
          if (existingLyr) {
            // Smart Upsert: update existing Drive-linked layer in-place instead of duplicating
            pushUndo({ kind: 'layer-edit', layer: existingLyr });
            existingLyr.features = normFeats;
            if (meta.symbology) existingLyr.symbology = meta.symbology;
            if (meta.labels) existingLyr.labels = meta.labels;
            if (meta.fieldSchema) existingLyr.fieldSchema = meta.fieldSchema;
            if (meta.group !== undefined) existingLyr.group = String(meta.group || '').trim();
            if (meta.visible !== undefined) existingLyr.visible = Boolean(meta.visible);
            if (typeof normalizeLayer === 'function') normalizeLayer(existingLyr);
            invalidateLayerSpatialIndex(existingLyr);
            markLayerCloudSynced(existingLyr, {
              provider: 'gdrive',
              profileId: profile.id,
              profileUrl: profile.url || '',
              rootFolderId: profile.rootFolderId || '',
              fileId: f.id,
              folderId: targetFolderId || profile.layersFolderId || profile.rootFolderId || '',
              fileName: f.name,
              updatedAt: f.updatedAt
            });
            proj.activeLayerId = existingLyr.id;
            saveStore();
            syncMapToolbarUI();
            renderMapPage();
            markLayoutDirty();
            showStatus(`Synced "${existingLyr.name}" from ${profile.name}`, false);
          } else {
            const color = CATEGORY_PALETTE[proj.layers.length % CATEGORY_PALETTE.length];
            const gKind = meta.geometryType || window.TGISGeo.inferLayerGeomType(normFeats, 'polygon');
            const lyr = createDefaultLayer(meta.name || window.TGISIO.stripExt(f.name), normFeats, {
              group: meta.group || '',
              geometryType: gKind,
              fillColor: color,
              fillOpacity: gKind === 'point' ? 0.85 : 0.35,
              strokeColor: gKind === 'point' ? '#ffffff' : color,
              strokeWidth: gKind === 'line' ? 2.4 : 1.8
            });
            if (meta.symbology) lyr.symbology = meta.symbology;
            if (meta.labels) lyr.labels = meta.labels;
            if (meta.fieldSchema) lyr.fieldSchema = meta.fieldSchema;
            if (meta.visible !== undefined) lyr.visible = Boolean(meta.visible);
            if (typeof normalizeLayer === 'function') normalizeLayer(lyr);
            markLayerCloudSynced(lyr, {
              provider: 'gdrive',
              profileId: profile.id,
              profileUrl: profile.url || '',
              rootFolderId: profile.rootFolderId || '',
              fileId: f.id,
              folderId: targetFolderId || profile.layersFolderId || profile.rootFolderId || '',
              fileName: f.name,
              updatedAt: f.updatedAt
            });
            pushUndo({ kind: 'layer-add', layerId: lyr.id, prevActiveLayerId: proj.activeLayerId });
            proj.layers.unshift(lyr);
            proj.activeLayerId = lyr.id;
            saveStore();
            syncMapToolbarUI();
            if (wasEmpty) { proj.baseBounds = null; resetMapView(); }
            renderMapPage();
            markLayoutDirty();
            showStatus(`Loaded "${lyr.name}" from ${profile.name}`, false);
          }
        }
      }
      window.TGISCloud.recordRecentFile(profile.id, {
        id: f.id,
        name: f.name,
        size: f.size,
        updatedAt: f.updatedAt,
        folderId: targetFolderId,
        folderPath: fileItem.folderPath || cloudCurrentFolderPath,
        kind: recordKind
      });
      cloudSelectedFile = null;
      document.getElementById('gdrive-modal').classList.add('hidden');
    } catch (err) {
      if (err && err.isUserAbort) {
        if (statusEl) {
          statusEl.style.color = 'var(--fg-muted)';
          statusEl.textContent = 'Import cancelled.';
        }
      } else {
        if (statusEl) {
          statusEl.style.color = 'var(--danger)';
          statusEl.textContent = 'Import failed: ' + err.message;
        }
      }
    } finally {
      setCloudImportProgress('idle');
      if (typeof endMapBusy === 'function') endMapBusy(busyId);
    }
  }

  async function refreshCloudHubBrowser(targetFolderId, opts) {
    const o = opts || {};
    renderCloudProfileDropdowns();
    refreshProjectCloudStatusUI();
    const profile = window.TGISCloud.getActiveProfile();
    const notCfg = document.getElementById('cloud-not-configured-box');
    const panel = document.getElementById('cloud-browser-panel');
    if (!profile || !profile.url) {
      notCfg.classList.remove('hidden');
      panel.classList.add('hidden');
      updateCloudCacheBadge(0, false);
      return;
    }
    notCfg.classList.add('hidden');
    panel.classList.remove('hidden');

    if (cloudJumpMode === 'recent' && !o.forceRefresh && targetFolderId === undefined) {
      renderCloudSearchOrRecentView();
      return;
    }

    if (targetFolderId !== undefined) cloudCurrentFolderId = targetFolderId;
    const statusEl = document.getElementById('cloud-browser-status');
    const crumbEl = document.getElementById('cloud-breadcrumb');
    const useCache = o.useCache !== false && !o.forceRefresh;
    const cachedEntry = useCache ? window.TGISCloud.getCachedFolderEntry(profile.id, cloudCurrentFolderId) : null;

    const applyFolderPayload = (res, isStaleSync) => {
      cloudCurrentFolderId = (res.folder && res.folder.id) || cloudCurrentFolderId;
      const crumbs = Array.isArray(res.breadcrumb) ? res.breadcrumb : [];
      cloudCurrentFolderPath = crumbs.length
        ? crumbs.map((c) => c.name).join(' / ')
        : ((res.folder && res.folder.name) || 'Drive');

      // Keep quick-jump pill highlight aligned with current folder
      if (profile.layersFolderId && cloudCurrentFolderId === profile.layersFolderId) cloudJumpMode = 'layers';
      else if (profile.projectsFolderId && cloudCurrentFolderId === profile.projectsFolderId) cloudJumpMode = 'projects';
      else cloudJumpMode = 'root';
      syncCloudJumpPills();

      if (crumbEl) {
        crumbEl.classList.toggle('hidden', Boolean(cloudSearchQuery));
        crumbEl.innerHTML = crumbs.map((c, idx) =>
          `${idx > 0 ? '<span style="color:var(--fg-muted);font-size:12px;">/</span>' : ''}<button type="button" class="cloud-crumb-btn" data-cloud-crumb="${escapeXml(c.id)}">${escapeXml(c.name)}</button>`
        ).join('');
        crumbEl.querySelectorAll('[data-cloud-crumb]').forEach((b) => {
          b.addEventListener('click', () => {
            if (isCloudImporting) return;
            refreshCloudHubBrowser(b.getAttribute('data-cloud-crumb'), { useCache: true });
          });
        });
      }

      const folders = res.folders || [];
      const files = res.files || [];
      cloudCurrentFolders = folders;
      cloudCurrentFiles = files;

      // Clear selection if selected file is not in this folder (unless searching)
      if (cloudSelectedFile && !cloudSearchQuery && !files.some((f) => f.id === cloudSelectedFile.id)) {
        cloudSelectedFile = null;
        renderCloudSelectionBar();
      }

      updateCloudCacheBadge(res._cachedAt, res._fromCache);
      if (isStaleSync) {
        const bEl = document.getElementById('cloud-cache-badge');
        if (bEl) {
          bEl.textContent = 'Syncing…';
          bEl.classList.remove('hidden');
        }
      }

      if (cloudSearchQuery) {
        renderCloudSearchOrRecentView();
      } else {
        renderCloudItemsList(profile, folders, files, {
          showPath: false,
          emptyText: 'Folder is empty.'
        });
        statusEl.style.color = 'var(--fg-muted)';
        statusEl.textContent = `${folders.length} folder(s) · ${files.length} file(s)`;
      }
    };

    // Stale-While-Revalidate: if a cached snapshot exists (even >5m old), render it IMMEDIATELY (<5ms)
    if (cachedEntry && cachedEntry.data) {
      applyFolderPayload({ ...cachedEntry.data, _fromCache: true, _cachedAt: cachedEntry.cachedAt }, !cachedEntry.isFresh);
      if (cachedEntry.isFresh) {
        window.TGISCloud.prefetchCommonFolders(profile);
        return;
      }
      // Stale snapshot rendered -> silently refresh in background without blocking UI
      const reqFolderId = cloudCurrentFolderId;
      const reqProfileId = profile.id;
      window.TGISCloud.listFolder(profile, reqFolderId, { useCache: false, forceRefresh: true, isBackground: true, retries: 0 }).then((freshRes) => {
        const activeProf = window.TGISCloud.getActiveProfile();
        if (!activeProf || activeProf.id !== reqProfileId) return;
        if (isCloudImporting || cloudJumpMode === 'recent') return;
        if (cloudCurrentFolderId !== reqFolderId) return;
        applyFolderPayload(freshRes, false);
      }).catch(() => {
        updateCloudCacheBadge(cachedEntry.cachedAt, true);
      });
      return;
    }

    statusEl.style.color = 'var(--accent)';
    statusEl.textContent = `Loading ${profile.name}…`;
    const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-browse') : 0;

    try {
      const res = await window.TGISCloud.listFolder(profile, cloudCurrentFolderId, {
        useCache,
        forceRefresh: Boolean(o.forceRefresh),
        onRetry: () => {
          if (statusEl) {
            statusEl.style.color = 'var(--accent)';
            statusEl.textContent = `Reconnecting to ${profile.name}…`;
          }
        }
      });
      applyFolderPayload(res, false);
      // Quietly warm Layers & Projects cache after a short idle delay
      window.TGISCloud.prefetchCommonFolders(profile);
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Error: ' + err.message;
    } finally {
      if (typeof endMapBusy === 'function') endMapBusy(busyId);
    }
  }

  onCloudProjectSaved = () => {
    const modal = document.getElementById('gdrive-modal');
    if (modal && !modal.classList.contains('hidden') && activeCloudTab === 'browser') {
      if (cloudJumpMode === 'recent') renderCloudSearchOrRecentView();
      else refreshCloudHubBrowser(cloudCurrentFolderId, { forceRefresh: true });
    }
  };

  openCloudHubModal = function (defaultTab) {
    syncUtmZoneUI();
    document.getElementById('gdrive-modal-status').textContent = '';
    document.getElementById('cloud-setup-status').textContent = '';
    document.getElementById('gdrive-modal').classList.remove('hidden');
    const hasProfile = Boolean(window.TGISCloud.getActiveProfile()?.url);
    setCloudHubTab(defaultTab || (hasProfile ? 'browser' : 'setup'));
  };

  function closeCloudHubModal() {
    if (isCloudImporting && cloudImportAbortCtrl) {
      cloudImportAbortCtrl.abort();
    }
    document.getElementById('gdrive-modal').classList.add('hidden');
  }

  document.getElementById('btn-gdrive-import').addEventListener('click', () => openCloudHubModal());
  document.getElementById('btn-gdrive-close').addEventListener('click', closeCloudHubModal);
  document.getElementById('gdrive-modal').addEventListener('click', (e) => {
    if (e.target.id === 'gdrive-modal' && !isCloudImporting) closeCloudHubModal();
  });
  document.querySelectorAll('[data-cloud-tab]').forEach((b) => {
    b.addEventListener('click', () => {
      if (isCloudImporting) return;
      setCloudHubTab(b.getAttribute('data-cloud-tab'));
    });
  });
  document.getElementById('btn-cloud-goto-setup').addEventListener('click', () => setCloudHubTab('setup'));
  document.getElementById('cloud-active-profile-select').addEventListener('change', (e) => {
    if (isCloudImporting) return;
    window.TGISCloud.setActiveProfile(e.target.value);
    cloudCurrentFolderId = '';
    cloudJumpMode = 'root';
    cloudSearchQuery = '';
    cloudSelectedFile = null;
    const sInp = document.getElementById('cloud-search-input');
    if (sInp) sInp.value = '';
    renderCloudSelectionBar();
    refreshCloudHubBrowser('', { useCache: true });
  });

  // Quick-Jump pills (Root / Layers / Projects / Recent)
  document.querySelectorAll('[data-cloud-jump]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (isCloudImporting) return;
      const profile = window.TGISCloud.getActiveProfile();
      if (!profile || !profile.url) return setCloudHubTab('setup');
      const mode = btn.getAttribute('data-cloud-jump') || 'root';
      cloudJumpMode = mode;
      cloudSearchQuery = '';
      cloudSelectedFile = null;
      renderCloudSelectionBar();
      const sInp = document.getElementById('cloud-search-input');
      if (sInp) sInp.value = '';
      syncCloudJumpPills();

      if (mode === 'recent') {
        renderCloudSearchOrRecentView();
        return;
      }
      if (mode === 'root') {
        refreshCloudHubBrowser(profile.rootFolderId || '', { useCache: true });
        return;
      }
      // Resolve Layers / Projects folder ID (backfills older profiles seamlessly via ping)
      let targetId = mode === 'layers' ? profile.layersFolderId : profile.projectsFolderId;
      if (!targetId) {
        try {
          const pingRes = await window.TGISCloud.ping(profile);
          targetId = mode === 'layers' ? pingRes.layersFolderId : pingRes.projectsFolderId;
        } catch (_) {}
      }
      refreshCloudHubBrowser(targetId || '', { useCache: true });
    });
  });

  // Instant Search across current & cached folders
  const cloudSearchInp = document.getElementById('cloud-search-input');
  if (cloudSearchInp) {
    cloudSearchInp.addEventListener('input', (e) => {
      cloudSearchQuery = (e.target.value || '').trim();
      if (cloudSearchQuery) {
        renderCloudSearchOrRecentView();
      } else if (cloudJumpMode === 'recent') {
        renderCloudSearchOrRecentView();
      } else {
        const crumbEl = document.getElementById('cloud-breadcrumb');
        if (crumbEl) crumbEl.classList.remove('hidden');
        const profile = window.TGISCloud.getActiveProfile();
        renderCloudItemsList(profile, cloudCurrentFolders, cloudCurrentFiles, {
          showPath: false,
          emptyText: 'Folder is empty.'
        });
        const statusEl = document.getElementById('cloud-browser-status');
        if (statusEl) {
          statusEl.style.color = 'var(--fg-muted)';
          statusEl.textContent = `${cloudCurrentFolders.length} folder(s) · ${cloudCurrentFiles.length} file(s)`;
        }
        syncCloudJumpPills();
      }
    });
  }

  // Index all subfolders (uses fast `listIndex` or automatic v1 `list` fallback)
  const cloudScanBtn = document.getElementById('btn-cloud-scan-all');
  if (cloudScanBtn) {
    cloudScanBtn.addEventListener('click', async () => {
      if (isCloudImporting) return;
      const profile = window.TGISCloud.getActiveProfile();
      if (!profile || !profile.url) return setCloudHubTab('setup');
      const statusEl = document.getElementById('cloud-browser-status');
      cloudScanBtn.disabled = true;
      if (statusEl) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = 'Indexing subfolders…';
      }
      const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('cloud-index') : 0;
      try {
        const idxRes = await window.TGISCloud.listAllFilesIndex(profile, { forceRefresh: true });
        updateCloudCacheBadge(idxRes._cachedAt, idxRes._fromCache);
        if (cloudSearchQuery) {
          renderCloudSearchOrRecentView();
        } else {
          const crumbEl = document.getElementById('cloud-breadcrumb');
          if (crumbEl) crumbEl.classList.add('hidden');
          renderCloudItemsList(profile, [], idxRes.files || [], {
            showPath: true,
            emptyText: 'No GIS files found.'
          });
          if (statusEl) {
            statusEl.style.color = 'var(--fg-muted)';
            statusEl.textContent = `Indexed ${(idxRes.files || []).length} file(s) across ${idxRes.folderCount || 1} folder(s)`;
          }
        }
      } catch (err) {
        if (statusEl) {
          statusEl.style.color = 'var(--danger)';
          statusEl.textContent = 'Index failed: ' + err.message;
        }
      } finally {
        cloudScanBtn.disabled = false;
        if (typeof endMapBusy === 'function') endMapBusy(busyId);
      }
    });
  }

  // Refresh button: explicitly clears cache and fetches fresh Drive data
  document.getElementById('btn-cloud-refresh').addEventListener('click', () => {
    if (isCloudImporting) return;
    const profile = window.TGISCloud.getActiveProfile();
    if (!profile || !profile.url) return setCloudHubTab('setup');
    window.TGISCloud.invalidateFolderCache(profile.id);
    if (cloudJumpMode === 'recent') cloudJumpMode = 'root';
    refreshCloudHubBrowser(cloudCurrentFolderId, { forceRefresh: true });
  });

  // 2-Step Import & Trash Actions for Selected File
  document.getElementById('btn-cloud-import-selected').addEventListener('click', () => {
    if (isCloudImporting || !cloudSelectedFile) return;
    const profile = window.TGISCloud.getActiveProfile();
    if (!profile || !profile.url) return setCloudHubTab('setup');
    loadCloudFileIntoProject(profile, cloudSelectedFile, cloudCurrentFolderId);
  });

  document.getElementById('btn-cloud-import-cancel').addEventListener('click', () => {
    if (cloudImportAbortCtrl) cloudImportAbortCtrl.abort();
  });

  document.getElementById('btn-cloud-trash-selected').addEventListener('click', async () => {
    if (isCloudImporting || !cloudSelectedFile) return;
    const profile = window.TGISCloud.getActiveProfile();
    if (!profile || !profile.url) return setCloudHubTab('setup');
    const item = cloudSelectedFile;
    if (!confirm(`Move "${item.name}" to Google Drive Trash?`)) return;
    const statusEl = document.getElementById('cloud-browser-status');
    statusEl.style.color = 'var(--accent)';
    statusEl.textContent = `Moving "${item.name}" to Trash…`;
    try {
      await window.TGISCloud.trashFile(profile, item.id);
      cloudSelectedFile = null;
      renderCloudSelectionBar();
      if (cloudJumpMode === 'recent') renderCloudSearchOrRecentView();
      else await refreshCloudHubBrowser(cloudCurrentFolderId, { forceRefresh: true });
      showStatus(`Moved "${item.name}" to Google Drive Trash`, false);
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Trash failed: ' + err.message;
    }
  });

  document.getElementById('btn-cloud-new-folder').addEventListener('click', async () => {
    if (isCloudImporting) return;
    const profile = window.TGISCloud.getActiveProfile();
    if (!profile || !profile.url) return setCloudHubTab('setup');
    const name = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('New subfolder name:', '')
      : prompt('New subfolder name:');
    if (!name || !name.trim()) return;
    const statusEl = document.getElementById('cloud-browser-status');
    statusEl.style.color = 'var(--accent)';
    statusEl.textContent = `Creating folder "${name.trim()}"…`;
    try {
      await window.TGISCloud.createFolder(profile, cloudCurrentFolderId, name.trim());
      await refreshCloudHubBrowser(cloudCurrentFolderId, { forceRefresh: true });
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Create folder failed: ' + err.message;
    }
  });

  document.getElementById('btn-cloud-save-active-layer').addEventListener('click', async () => {
    if (isCloudImporting) return;
    const profile = window.TGISCloud.getActiveProfile();
    const act = activeLayer(currentProject());
    if (!act) { showStatus('No active layer to save.', true); return; }
    const ok = await saveLayerToStorage(act, { profile, folderId: cloudCurrentFolderId, folderFiles: cloudCurrentFiles });
    if (ok) await refreshCloudHubBrowser(cloudCurrentFolderId, { forceRefresh: true });
  });

  document.getElementById('btn-cloud-save-project').addEventListener('click', async () => {
    if (isCloudImporting) return;
    const profile = window.TGISCloud.getActiveProfile();
    if (!profile || !profile.url) return setCloudHubTab('setup');
    await saveProjectToCloud(currentProject(), {
      profile,
      folderId: cloudCurrentFolderId || undefined
    });
  });

  const pullProjBtn = document.getElementById('btn-cloud-pull-project');
  if (pullProjBtn) {
    pullProjBtn.addEventListener('click', async () => {
      if (isCloudImporting) return;
      if (typeof checkAndSyncProjectFromCloud === 'function') {
        const res = await checkAndSyncProjectFromCloud(currentProject(), {
          silent: false,
          forceCheck: true,
          autoPullIfClean: true
        });
        if (res && res.projectPulled) {
          document.getElementById('gdrive-modal').classList.add('hidden');
        }
      }
    });
  }

  const saveProjCopyBtn = document.getElementById('btn-cloud-save-project-copy');
  if (saveProjCopyBtn) {
    saveProjCopyBtn.addEventListener('click', async () => {
      if (isCloudImporting) return;
      const profile = window.TGISCloud.getActiveProfile();
      if (!profile || !profile.url) return setCloudHubTab('setup');
      await saveProjectToCloud(currentProject(), {
        profile,
        folderId: cloudCurrentFolderId || undefined,
        saveAsNew: true
      });
    });
  }

  // Cloud Setup Tab Listeners
  document.getElementById('cloud-setup-profile-select').addEventListener('change', (e) => {
    cloudEditingProfileId = e.target.value || null;
    syncCloudSetupForm(false);
  });
  document.getElementById('btn-cloud-new-profile').addEventListener('click', () => syncCloudSetupForm(true));
  document.getElementById('btn-cloud-del-profile').addEventListener('click', () => {
    if (!cloudEditingProfileId) return;
    const p = window.TGISCloud.getProfileById(cloudEditingProfileId);
    if (p && !confirm(`Delete Cloud Profile "${p.name}" from this device? (Files on Google Drive stay untouched)`)) return;
    window.TGISCloud.deleteProfile(cloudEditingProfileId);
    cloudEditingProfileId = window.TGISCloud.getActiveProfile()?.id || null;
    cloudCurrentFolderId = '';
    syncCloudSetupForm(false);
    document.getElementById('cloud-setup-status').textContent = 'Profile removed from this device.';
  });
  document.getElementById('btn-cloud-save-test').addEventListener('click', async () => {
    const statusEl = document.getElementById('cloud-setup-status');
    const name = (document.getElementById('cloud-setup-name').value || '').trim() || 'Team Drive';
    const url = (document.getElementById('cloud-setup-url').value || '').trim();
    const pin = (document.getElementById('cloud-setup-pin').value || '').trim();
    if (!url) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Please paste your Google Apps Script Web App URL.';
      return;
    }
    statusEl.style.color = 'var(--accent)';
    statusEl.textContent = 'Testing connection to Google Drive…';
    try {
      const saved = window.TGISCloud.upsertProfile({ id: cloudEditingProfileId, name, url, pin });
      cloudEditingProfileId = saved.id;
      const pingRes = await window.TGISCloud.ping(saved);
      cloudCurrentFolderId = pingRes.root ? pingRes.root.id : '';
      renderCloudProfileDropdowns();
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = `Connected to "${(pingRes.root && pingRes.root.name) || name}"! (Layers & Projects folders ready)`;
      showStatus(`Connected Cloud Hub "${name}"`, false);
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Connection failed: ' + err.message;
    }
  });
  document.getElementById('btn-cloud-copy-config').addEventListener('click', async () => {
    const statusEl = document.getElementById('cloud-setup-status');
    try {
      const code = window.TGISCloud.encodeShareConfig({
        name: document.getElementById('cloud-setup-name').value,
        url: document.getElementById('cloud-setup-url').value
      });
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(code);
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = 'Copied Config Code (without PIN) — send to teammates & tell them the PIN!';
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = err.message;
    }
  });
  document.getElementById('btn-cloud-paste-config').addEventListener('click', async () => {
    const raw = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('Paste TGIS Cloud Config Code (TGIS-CLOUD-V1:...):', '')
      : prompt('Paste TGIS Cloud Config Code (TGIS-CLOUD-V1:...):');
    if (!raw) return;
    const statusEl = document.getElementById('cloud-setup-status');
    try {
      const cfg = window.TGISCloud.decodeShareConfig(raw);
      cloudEditingProfileId = null;
      document.getElementById('cloud-setup-name').value = cfg.name;
      document.getElementById('cloud-setup-url').value = cfg.url;
      document.getElementById('cloud-setup-pin').value = '';
      document.getElementById('cloud-setup-pin').focus();
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = `Imported "${cfg.name}" — now enter PIN and click Save & Test Connection.`;
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = err.message;
    }
  });
  document.getElementById('btn-cloud-copy-script').addEventListener('click', async () => {
    const statusEl = document.getElementById('cloud-setup-status');
    try {
      const code = await window.TGISCloud.fetchAppsScriptTemplate();
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(code);
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = 'Copied TGIS_Drive_Bridge.gs to clipboard! Paste into script.google.com.';
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = err.message;
    }
  });

  // Cloud Conflict Resolution Modal Listeners
  document.getElementById('btn-cloud-conflict-close').addEventListener('click', closeCloudConflictModal);
  document.getElementById('cloud-conflict-modal').addEventListener('click', (e) => {
    if (e.target.id === 'cloud-conflict-modal') closeCloudConflictModal();
  });
  document.getElementById('btn-conflict-pull').addEventListener('click', () => {
    const fn = pendingCloudConflict && pendingCloudConflict.onPull;
    closeCloudConflictModal();
    if (fn) fn();
  });
  document.getElementById('btn-conflict-overwrite').addEventListener('click', () => {
    const fn = pendingCloudConflict && pendingCloudConflict.onOverwrite;
    closeCloudConflictModal();
    if (fn) fn();
  });
  document.getElementById('btn-conflict-copy').addEventListener('click', () => {
    const fn = pendingCloudConflict && pendingCloudConflict.onCopy;
    closeCloudConflictModal();
    if (fn) fn();
  });

  document.getElementById('btn-gdrive-browse-files').addEventListener('click', () => {
    document.getElementById('gdrive-modal').classList.add('hidden');
    document.getElementById('file-json-input').click();
  });
  document.getElementById('btn-gdrive-fetch').addEventListener('click', importFromGoogleDriveUrl);

  document.getElementById('btn-fetch-gh-l7018').addEventListener('click', () => {
    document.getElementById('gdrive-modal').classList.add('hidden');
    fetchRepoPresetLayer('./index_l7018.json', 'index_l7018.json', false);
  });
  document.getElementById('btn-fetch-gh-province').addEventListener('click', () => {
    document.getElementById('gdrive-modal').classList.add('hidden');
    fetchRepoPresetLayer('./province.json', 'province.json', false);
  });

  // Multi-Format File Upload (GeoJSON, GPKG, KML, KMZ, Shapefile .zip/.shp, CSV, GPX)
  let pendingCsvImport = null;

  function addImportedLayerSpecsToProject(specs, groupName, sourceLabel) {
    const proj = currentProject();
    const wasEmpty = !proj.layers.length;
    const prevActive = proj.activeLayerId;
    const prevLayerGroups = [...(proj.layerGroups || [])];
    const added = [];
    if (groupName) {
      proj.layerGroups = proj.layerGroups || [];
      if (!proj.layerGroups.includes(groupName)) proj.layerGroups.push(groupName);
    }
    specs.forEach((sp, idx) => {
      const color = CATEGORY_PALETTE[(proj.layers.length + idx) % CATEGORY_PALETTE.length];
      const gKind = sp.geometryType || 'polygon';
      const stOpts = sp.styleOptions || {};
      const lyr = createDefaultLayer(sp.name || 'Imported Layer', sp.features, {
        group: sp.group || groupName || '',
        geometryType: gKind,
        fillColor: stOpts.fillColor || color,
        fillOpacity: stOpts.fillOpacity !== undefined ? stOpts.fillOpacity : (gKind === 'point' ? 0.85 : 0.35),
        strokeColor: stOpts.strokeColor || (gKind === 'point' ? '#ffffff' : color),
        strokeWidth: stOpts.strokeWidth !== undefined ? stOpts.strokeWidth : (gKind === 'line' ? 2.4 : 1.8)
      });
      if (sp.sourceSrsId) lyr.sourceSrsId = Number(sp.sourceSrsId) || 4326;
      const keys = getLayerPropertyKeys(lyr);
      if (keys.length) lyr.labels.field = keys[0];
      proj.layers.unshift(lyr);
      added.push(lyr);
    });
    if (added.length) {
      pushUndo({
        kind: 'layer-batch-add',
        layerIds: added.map((l) => l.id),
        prevLayerGroups,
        prevActiveLayerId: prevActive
      });
      proj.activeLayerId = added[0].id;
      saveStore();
      syncMapToolbarUI();
      if (wasEmpty) {
        proj.baseBounds = null;
        resetMapView();
      }
      renderMapPage();
      markLayoutDirty();
      const totalFeats = added.reduce((s, l) => s + l.features.length, 0);
      const grpNote = groupName ? ` in group "${groupName}"` : '';
      showStatus(`Imported ${sourceLabel}: ${added.length} layer(s), ${totalFeats} feature(s)${grpNote}`, false);
    }
  }

  function renderTabularFieldChecklist() {
    const box = document.getElementById('tabular-fields-list');
    const cntEl = document.getElementById('tabular-fields-count');
    if (!box || !pendingCsvImport) return;
    const headers = pendingCsvImport.headers || [];
    const selSet = pendingCsvImport.selectedFields || new Set(headers);
    if (cntEl) cntEl.textContent = `${selSet.size}/${headers.length}`;
    box.innerHTML = headers.map((h, idx) => `
      <label class="tabular-field-chip">
        <input type="checkbox" data-tab-field-idx="${idx}" ${selSet.has(h) ? 'checked' : ''}>
        <span>${escapeXml(h)}</span>
      </label>
    `).join('');
  }

  function updateCsvImportPreview() {
    if (!pendingCsvImport) return;
    const xCol = document.getElementById('csv-col-x').value;
    const yCol = document.getElementById('csv-col-y').value;
    const crs = document.getElementById('csv-crs-select').value;
    const tblEl = document.getElementById('csv-preview-table');
    const statusEl = document.getElementById('csv-import-status');
    const selFields = pendingCsvImport.selectedFields
      ? pendingCsvImport.headers.filter((h) => pendingCsvImport.selectedFields.has(h))
      : pendingCsvImport.headers;
    const cntEl = document.getElementById('tabular-fields-count');
    if (cntEl) cntEl.textContent = `${selFields.length}/${pendingCsvImport.headers.length}`;

    const sample = pendingCsvImport.rows.slice(0, 3);
    const otherCols = selFields.filter((h) => h !== xCol && h !== yCol).slice(0, 4);
    const uniqueCols = Array.from(new Set([xCol, yCol, ...otherCols].filter(Boolean)));
    tblEl.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;">
        <thead>
          <tr>${uniqueCols.map((c) => `<th style="padding:5px 7px;text-align:left;background:var(--bg-low);border-bottom:1px solid var(--bd-hairline);">${escapeXml(c)}${c === xCol ? ' (X)' : (c === yCol ? ' (Y)' : '')}</th>`).join('')}</tr>
        </thead>
        <tbody>
          ${sample.map((r) => `<tr>${uniqueCols.map((c) => `<td style="padding:4px 7px;border-bottom:1px solid var(--bd-hairline);">${escapeXml(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>
    `;
    try {
      const test = window.TGISIO.buildPointFeaturesFromCsv(pendingCsvImport.headers, pendingCsvImport.rows, {
        xCol, yCol, crs, selectedFields: selFields
      });
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = `Valid: ${test.features.length} point(s)` +
        (test.skipped ? ` (${test.skipped} skipped)` : '') +
        ` · ${selFields.length} field(s)`;
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = err.message;
    }
  }

  function applyTabularDataToModal(headers, rows, preserveLayerName) {
    if (!pendingCsvImport) return;
    pendingCsvImport.headers = headers;
    pendingCsvImport.rows = rows;
    pendingCsvImport.selectedFields = new Set(headers);
    const detected = window.TGISIO.detectCsvCoordConfig(headers, rows, store.utmZone);
    if (!preserveLayerName) {
      const baseName = window.TGISIO.stripExt(pendingCsvImport.filename);
      const sheetSuffix = (pendingCsvImport.kind === 'xlsx' && pendingCsvImport.sheets && pendingCsvImport.sheets.length > 1)
        ? `_${pendingCsvImport.sheets[pendingCsvImport.sheetIdx || 0].name}`
        : '';
      document.getElementById('csv-layer-name').value = baseName + sheetSuffix;
    }
    const optHtml = headers.map((h) => `<option value="${escapeXml(h)}">${escapeXml(h)}</option>`).join('');
    const selX = document.getElementById('csv-col-x');
    const selY = document.getElementById('csv-col-y');
    const selCrs = document.getElementById('csv-crs-select');
    selX.innerHTML = optHtml;
    selY.innerHTML = optHtml;
    selX.value = detected.xCol;
    selY.value = detected.yCol;
    selCrs.value = detected.crs;
    renderTabularFieldChecklist();
    updateCsvImportPreview();
  }

  function reparsePendingTabular(preserveLayerName) {
    if (!pendingCsvImport) return;
    const hasHeader = Boolean(document.getElementById('tabular-has-header')?.checked);
    const statusEl = document.getElementById('csv-import-status');
    try {
      if (pendingCsvImport.kind === 'xlsx') {
        const idx = parseInt(document.getElementById('tabular-sheet-select').value, 10) || 0;
        pendingCsvImport.sheetIdx = idx;
        const sheet = pendingCsvImport.sheets[idx] || pendingCsvImport.sheets[0];
        const extracted = window.TGISIO.extractTableFromRawRows(sheet.rawRows, hasHeader);
        applyTabularDataToModal(extracted.headers, extracted.rows, preserveLayerName);
      } else {
        const delim = document.getElementById('tabular-delim-select').value || 'auto';
        const parsed = window.TGISIO.parseCsvText(pendingCsvImport.rawText, { delimiter: delim, hasHeader });
        pendingCsvImport.delimiter = parsed.delimiter;
        applyTabularDataToModal(parsed.headers, parsed.rows, preserveLayerName);
      }
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = err.message;
      }
    }
  }

  function openCsvImportModal(parsedCsv, filename) {
    pendingCsvImport = {
      kind: parsedCsv.kind || 'delimited',
      rawText: parsedCsv.rawText || '',
      delimiter: parsedCsv.delimiter || 'auto',
      headers: parsedCsv.headers || [],
      rows: parsedCsv.rows || [],
      selectedFields: new Set(parsedCsv.headers || []),
      filename
    };
    document.getElementById('csv-import-filename').textContent = filename;
    document.getElementById('tabular-sheet-wrap').classList.add('hidden');
    document.getElementById('tabular-delim-wrap').classList.toggle('hidden', !pendingCsvImport.rawText);
    const delimSel = document.getElementById('tabular-delim-select');
    if (delimSel) delimSel.value = pendingCsvImport.delimiter || 'auto';
    const hdrChk = document.getElementById('tabular-has-header');
    if (hdrChk) hdrChk.checked = parsedCsv.hasHeader !== false;
    applyTabularDataToModal(pendingCsvImport.headers, pendingCsvImport.rows, false);
    document.getElementById('csv-import-modal').classList.remove('hidden');
  }

  function openXlsxImportModal(parsedWb, filename) {
    const sheets = (parsedWb && parsedWb.sheets) || [];
    if (!sheets.length) throw new Error('No worksheets found in Excel file.');
    const sheetSel = document.getElementById('tabular-sheet-select');
    sheetSel.innerHTML = sheets.map((s, idx) =>
      `<option value="${idx}">${escapeXml(s.name)} (${s.rawRows.length} rows)</option>`
    ).join('');
    sheetSel.value = '0';
    document.getElementById('csv-import-filename').textContent = filename;
    document.getElementById('tabular-sheet-wrap').classList.remove('hidden');
    document.getElementById('tabular-delim-wrap').classList.add('hidden');
    const hdrChk = document.getElementById('tabular-has-header');
    if (hdrChk) hdrChk.checked = true;

    pendingCsvImport = {
      kind: 'xlsx',
      sheets,
      sheetIdx: 0,
      headers: [],
      rows: [],
      selectedFields: new Set(),
      filename
    };
    reparsePendingTabular(false);
    document.getElementById('csv-import-modal').classList.remove('hidden');
  }

  ['csv-col-x', 'csv-col-y', 'csv-crs-select'].forEach((id) => {
    document.getElementById(id).addEventListener('change', updateCsvImportPreview);
  });
  document.getElementById('tabular-sheet-select').addEventListener('change', () => reparsePendingTabular(false));
  document.getElementById('tabular-delim-select').addEventListener('change', () => reparsePendingTabular(true));
  document.getElementById('tabular-has-header').addEventListener('change', () => reparsePendingTabular(true));
  document.getElementById('tabular-fields-list').addEventListener('change', (e) => {
    if (!pendingCsvImport) return;
    const inp = e.target && e.target.closest('input[data-tab-field-idx]');
    if (!inp) return;
    const idx = parseInt(inp.getAttribute('data-tab-field-idx'), 10);
    const col = pendingCsvImport.headers[idx];
    if (!col) return;
    if (!pendingCsvImport.selectedFields) pendingCsvImport.selectedFields = new Set(pendingCsvImport.headers);
    if (inp.checked) pendingCsvImport.selectedFields.add(col);
    else pendingCsvImport.selectedFields.delete(col);
    updateCsvImportPreview();
  });
  document.getElementById('btn-tabular-fields-all').addEventListener('click', () => {
    if (!pendingCsvImport) return;
    pendingCsvImport.selectedFields = new Set(pendingCsvImport.headers);
    renderTabularFieldChecklist();
    updateCsvImportPreview();
  });
  document.getElementById('btn-tabular-fields-none').addEventListener('click', () => {
    if (!pendingCsvImport) return;
    pendingCsvImport.selectedFields = new Set();
    renderTabularFieldChecklist();
    updateCsvImportPreview();
  });
  document.getElementById('btn-csv-import-close').addEventListener('click', () => {
    pendingCsvImport = null;
    document.getElementById('csv-import-modal').classList.add('hidden');
  });
  document.getElementById('csv-import-modal').addEventListener('click', (e) => {
    if (e.target.id === 'csv-import-modal') {
      pendingCsvImport = null;
      document.getElementById('csv-import-modal').classList.add('hidden');
    }
  });
  document.getElementById('btn-csv-import-confirm').addEventListener('click', () => {
    if (!pendingCsvImport) return;
    const xCol = document.getElementById('csv-col-x').value;
    const yCol = document.getElementById('csv-col-y').value;
    const crs = document.getElementById('csv-crs-select').value;
    const lyrName = (document.getElementById('csv-layer-name').value || '').trim() || window.TGISIO.stripExt(pendingCsvImport.filename);
    const selFields = pendingCsvImport.selectedFields
      ? pendingCsvImport.headers.filter((h) => pendingCsvImport.selectedFields.has(h))
      : pendingCsvImport.headers;
    try {
      const built = window.TGISIO.buildPointFeaturesFromCsv(pendingCsvImport.headers, pendingCsvImport.rows, {
        xCol, yCol, crs, selectedFields: selFields
      });
      addImportedLayerSpecsToProject([{
        name: lyrName,
        geometryType: 'point',
        features: built.features,
        sourceSrsId: crs === 'utm48' ? 32648 : (crs === 'utm47' ? 32647 : 4326)
      }], '', pendingCsvImport.filename);
      // Prefer a non-coordinate selected field (e.g. Name / ID / Station) as default label field
      const proj = currentProject();
      const addedLyr = proj && proj.layers && proj.layers[0];
      if (addedLyr && selFields.length) {
        const niceLabel = selFields.find((h) => h !== xCol && h !== yCol);
        if (niceLabel) {
          addedLyr.labels.field = niceLabel;
          saveStore();
        }
      }
      pendingCsvImport = null;
      document.getElementById('csv-import-modal').classList.add('hidden');
    } catch (err) {
      const statusEl = document.getElementById('csv-import-status');
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = err.message;
    }
  });

  document.getElementById('btn-new-layer-group').addEventListener('click', async () => {
    const name = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('New Layer Group name:', '')
      : prompt('New Layer Group name:');
    if (!name || !name.trim()) return;
    const grp = name.trim();
    const proj = currentProject();
    proj.layerGroups = proj.layerGroups || [];
    if (!proj.layerGroups.includes(grp)) proj.layerGroups.push(grp);
    saveStore();
    renderMapPage();
    showStatus(`Created layer group "${grp}" — hold & drag any layer onto it`, false);
  });

  document.getElementById('btn-upload-json').addEventListener('click', () => {
    document.getElementById('file-json-input').click();
  });

  document.getElementById('file-json-input').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('file-import') : 0;
    try {

    // Group loose Shapefile sidecar files (.shp + .dbf + .prj + .cpg) by base name
    const shpSets = new Map();
    const otherFiles = [];
    files.forEach((file) => {
      const m = file.name.match(/^(.*)\.(shp|dbf|prj|cpg)$/i);
      if (m) {
        const key = m[1].toLowerCase();
        const ext = m[2].toLowerCase();
        if (!shpSets.has(key)) shpSets.set(key, { baseName: m[1] });
        shpSets.get(key)[ext] = file;
      } else {
        otherFiles.push(file);
      }
    });

    for (const set of shpSets.values()) {
      if (!set.shp) continue;
      try {
        const shpBuf = new Uint8Array(await set.shp.arrayBuffer());
        const dbfBuf = set.dbf ? new Uint8Array(await set.dbf.arrayBuffer()) : null;
        const prjTxt = set.prj ? await set.prj.text() : '';
        const cpgTxt = set.cpg ? (await set.cpg.text()).trim() : '';
        const parsed = window.TGISIO.parseSingleShapefileAsync
          ? await window.TGISIO.parseSingleShapefileAsync(shpBuf, dbfBuf, prjTxt, cpgTxt, set.baseName, store.utmZone)
          : window.TGISIO.parseSingleShapefile(shpBuf, dbfBuf, prjTxt, cpgTxt, set.baseName, store.utmZone);
        addImportedLayerSpecsToProject([parsed], '', `${set.baseName}.shp`);
      } catch (err) {
        showStatus(`Failed to read Shapefile "${set.baseName}": ${err.message}`, true);
      }
    }

    for (const file of otherFiles) {
      try {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.gpkg')) {
          const buf = await file.arrayBuffer();
          await importGpkgArrayBuffer(buf, file.name);
        } else if (lower.endsWith('.kml')) {
          const buf = new Uint8Array(await file.arrayBuffer());
          const text = window.TGISIO.decodeSmartText(buf);
          const parsed = window.TGISIO.parseKmlText(text, file.name);
          addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, file.name);
        } else if (lower.endsWith('.kmz')) {
          const buf = await file.arrayBuffer();
          const parsed = await window.TGISIO.parseKmzBytes(buf, file.name);
          addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, file.name);
        } else if (lower.endsWith('.zip')) {
          const buf = await file.arrayBuffer();
          const parsed = await window.TGISIO.parseShapefileZip(buf, file.name, store.utmZone);
          addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, file.name);
        } else if (lower.endsWith('.gpx')) {
          const text = await file.text();
          const parsed = window.TGISIO.parseGpxText(text, file.name);
          addImportedLayerSpecsToProject(parsed.layers, parsed.groupName, file.name);
        } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
          const buf = new Uint8Array(await file.arrayBuffer());
          const text = window.TGISIO.decodeSmartText(buf);
          const parsedCsv = window.TGISIO.parseCsvTextAsync
            ? await window.TGISIO.parseCsvTextAsync(text)
            : window.TGISIO.parseCsvText(text);
          openCsvImportModal({ ...parsedCsv, kind: 'delimited', rawText: text }, file.name);
        } else if (lower.endsWith('.xlsx')) {
          const buf = await file.arrayBuffer();
          const parsedWb = await window.TGISIO.parseXlsxArrayBuffer(buf);
          openXlsxImportModal(parsedWb, file.name);
        } else if (lower.endsWith('.json') || lower.endsWith('.geojson')) {
          const text = await file.text();
          const parsedJson = JSON.parse(text);
          if (parsedJson && parsedJson.type === 'GISReportStudioProject') {
            await rehydrateSmartProjectPayload(parsedJson);
          }
          importJsonFileObject(parsedJson, file.name);
        } else {
          // Fallback: sniff SQLite/GeoPackage magic header in case iPad stripped extension
          const headBuf = await file.slice(0, 16).arrayBuffer();
          const headStr = String.fromCharCode(...new Uint8Array(headBuf));
          if (headStr.startsWith('SQLite format 3')) {
            const buf = await file.arrayBuffer();
            await importGpkgArrayBuffer(buf, file.name);
          } else {
            showStatus(`Unsupported file "${file.name}" — supported: .gpkg, .json, .geojson, .kml, .kmz, .zip/.shp, .csv, .txt, .tsv, .xlsx, .gpx`, true);
          }
        }
      } catch (err) {
        showStatus(`Failed to read "${file.name}": ${err.message}`, true);
      }
    }
    } finally {
      if (typeof endMapBusy === 'function') endMapBusy(busyId);
    }
  });

  // Export Studio Modal Controls (GPKG, Shapefile, KML, KMZ, GeoJSON, GPX, JSON, JPG)
  const expModal = document.getElementById('export-modal');
  document.getElementById('btn-open-export-modal').addEventListener('click', () => openExportModal());
  document.getElementById('btn-export-modal-close').addEventListener('click', () => expModal.classList.add('hidden'));
  expModal.addEventListener('click', (e) => {
    if (e.target.id === 'export-modal') expModal.classList.add('hidden');
  });
  document.querySelectorAll('#export-format-pills [data-exp-fmt]').forEach((btn) => {
    btn.addEventListener('click', () => setActiveExportFormat(btn.getAttribute('data-exp-fmt')));
  });
  document.getElementById('btn-gpkg-sel-all').addEventListener('click', () => {
    expModal.querySelectorAll('input[data-gpkg-lyr]').forEach((chk) => { chk.checked = true; });
  });
  document.getElementById('btn-gpkg-sel-work').addEventListener('click', () => {
    const proj = currentProject();
    const refKeys = new Set(['province', 'index_l7018']);
    expModal.querySelectorAll('input[data-gpkg-lyr]').forEach((chk) => {
      const lyr = (proj.layers || []).find((l) => l.id === chk.getAttribute('data-gpkg-lyr'));
      chk.checked = Boolean(lyr && !refKeys.has(String(lyr.name || '').toLowerCase()));
    });
  });
  document.getElementById('btn-export-gpkg').addEventListener('click', exportProjectGpkgFromModal);
  document.getElementById('btn-modal-export-jpg').addEventListener('click', () => {
    expModal.classList.add('hidden');
    exportReportJpg();
  });
  document.getElementById('btn-export-json').addEventListener('click', () => {
    expModal.classList.add('hidden');
    exportFullProjectJson();
  });
  document.getElementById('btn-export-png').addEventListener('click', exportReportJpg);

  // Esri Satellite Basemap Controls (Map & Layout)
  const handleBasemapToggle = (checked) => {
    const p = currentProject();
    p.basemap = p.basemap || { enabled: false, opacity: 0.65 };
    p.basemap.enabled = Boolean(checked);
    syncBasemapControlsUI(p);
    saveStore();
    if (store.activePage === 'map') {
      renderMapVisualsOnly();
      layoutDirty = true;
    } else {
      updateReportAttribution(p);
      scheduleLayoutMapAndGridRender();
    }
  };
  const handleBasemapOpacity = (val) => {
    const p = currentProject();
    p.basemap = p.basemap || { enabled: false, opacity: 0.65 };
    const num = Number(val);
    if (!Number.isNaN(num)) {
      p.basemap.opacity = Math.max(0, Math.min(1, num));
      syncBasemapControlsUI(p);
      saveStore();
      if (store.activePage === 'map') {
        renderMapVisualsOnly();
        layoutDirty = true;
      } else {
        scheduleLayoutMapAndGridRender();
      }
    }
  };
  const handleBasemapStyle = (val) => {
    const p = currentProject();
    p.basemap = p.basemap || { enabled: false, opacity: 0.65, style: 'esri_sat' };
    p.basemap.style = val || 'esri_sat';
    p.basemap.enabled = true;
    syncBasemapControlsUI(p);
    saveStore();
    if (store.activePage === 'map') {
      renderMapVisualsOnly();
      layoutDirty = true;
    } else {
      updateReportAttribution(p);
      scheduleLayoutMapAndGridRender();
    }
  };
  document.getElementById('map-basemap-enabled').addEventListener('change', (e) => handleBasemapToggle(e.target.checked));
  document.getElementById('rep-basemap-enabled').addEventListener('change', (e) => handleBasemapToggle(e.target.checked));
  document.getElementById('map-basemap-style').addEventListener('change', (e) => handleBasemapStyle(e.target.value));
  document.getElementById('rep-basemap-style').addEventListener('change', (e) => handleBasemapStyle(e.target.value));
  document.getElementById('map-basemap-opacity').addEventListener('input', (e) => handleBasemapOpacity(e.target.value));
  document.getElementById('rep-basemap-opacity').addEventListener('input', (e) => handleBasemapOpacity(e.target.value));

  // Attribute Table Studio Controls (Fullscreen, Copy/Paste, Formula Bar, Keyboard & Range Drag)
  document.getElementById('btn-open-attr-active').addEventListener('click', () => {
    openAttrModal();
  });
  document.getElementById('btn-attr-close').addEventListener('click', closeAttrModal);
  document.getElementById('attr-modal').addEventListener('click', (e) => {
    if (e.target.id === 'attr-modal') closeAttrModal();
  });
  const btnAttrFs = document.getElementById('btn-attr-fullscreen');
  if (btnAttrFs) {
    btnAttrFs.addEventListener('click', () => setAttrFullscreen(!attrModalFullscreen));
  }
  const btnAttrCopy = document.getElementById('btn-attr-copy-range');
  if (btnAttrCopy) btnAttrCopy.addEventListener('click', copyAttrSelectionToClipboard);
  const btnAttrPaste = document.getElementById('btn-attr-paste-range');
  if (btnAttrPaste) btnAttrPaste.addEventListener('click', pasteAttrFromClipboard);

  const attrExpFmt = document.getElementById('attr-export-format');
  if (attrExpFmt) attrExpFmt.addEventListener('change', syncAttrExportFormatUI);
  const attrExpScope = document.getElementById('attr-csv-scope');
  if (attrExpScope) attrExpScope.addEventListener('change', syncAttrExportFormatUI);

  // Zone 3: Formula Bar Input Controls
  const attrFxInp = document.getElementById('attr-fx-input');
  const attrFxApply = document.getElementById('btn-attr-fx-apply');
  const attrFxCancel = document.getElementById('btn-attr-fx-cancel');
  const setFxEditingBtns = (show) => {
    if (attrFxApply) attrFxApply.classList.toggle('hidden', !show);
    if (attrFxCancel) attrFxCancel.classList.toggle('hidden', !show);
  };
  if (attrFxInp) {
    attrFxInp.addEventListener('focus', () => {
      if (attrSelAnchor) setFxEditingBtns(true);
    });
    attrFxInp.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== attrFxApply && document.activeElement !== attrFxCancel) {
          setFxEditingBtns(false);
        }
      }, 120);
    });
    attrFxInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && attrSelAnchor) {
        e.preventDefault();
        commitAttrCellValue(attrSelAnchor.r, attrSelAnchor.c, attrFxInp.value, true);
        attrFxInp.blur();
        setFxEditingBtns(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        attrFxInp.blur();
        setFxEditingBtns(false);
        applyAttrSelectionVisuals();
      }
    });
  }
  if (attrFxApply) {
    attrFxApply.addEventListener('pointerdown', (e) => e.preventDefault());
    attrFxApply.addEventListener('click', () => {
      if (attrSelAnchor && attrFxInp) {
        commitAttrCellValue(attrSelAnchor.r, attrSelAnchor.c, attrFxInp.value, true);
        attrFxInp.blur();
        setFxEditingBtns(false);
      }
    });
  }
  if (attrFxCancel) {
    attrFxCancel.addEventListener('pointerdown', (e) => e.preventDefault());
    attrFxCancel.addEventListener('click', () => {
      if (attrFxInp) attrFxInp.blur();
      setFxEditingBtns(false);
      applyAttrSelectionVisuals();
    });
  }

  function setAttrSelectedRangeToNull() {
    const { lyr, displayFeats, keys } = attrRenderCache;
    const b = getAttrSelBounds();
    if (!lyr || !b || !displayFeats.length || !keys.length) return;
    pushUndo({ kind: 'layer-edit', layer: lyr });
    const nowIso = new Date().toISOString();
    let count = 0;
    for (let r = b.r1; r <= b.r2; r++) {
      const feat = displayFeats[r];
      const uid = feat && feat.properties && feat.properties.uid;
      if (!uid) continue;
      for (let c = b.c1; c <= b.c2; c++) {
        const k = keys[c];
        setAttrCellFormula(lyr, uid, k, '');
        feat.properties[k] = null;
        feat.properties.updated = nowIso;
        count++;
      }
    }
    if (window.TGISAttrStudio && lyr._cellFormulas) {
      const ordered = (attrSortKey || (attrSearchQuery || '').trim() || attrCheckedOnly) ? displayFeats : liveFeatures(lyr);
      window.TGISAttrStudio.recalculateLayerFormulas(lyr, ordered, keys, (val, tLyr, tKey) => coerceFieldValue(val, getFieldSchema(tLyr, tKey)));
    }
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
    renderAttrModalTable();
    showStatus(`Set ${count} cell(s) to NULL.`, false);
  }

  const attrFxNullBtn = document.getElementById('btn-attr-fx-null');
  if (attrFxNullBtn) {
    attrFxNullBtn.addEventListener('pointerdown', (e) => e.preventDefault());
    attrFxNullBtn.addEventListener('click', setAttrSelectedRangeToNull);
  }
  const attrUndoBtn = document.getElementById('btn-attr-undo');
  if (attrUndoBtn) {
    attrUndoBtn.addEventListener('click', () => {
      if (typeof undoAttrLayerEdit === 'function') undoAttrLayerEdit();
    });
  }

  // Global Pointer Tracking for Desktop & iPad Corner-Handle Range Drag (rAF-throttled)
  let attrRangeRaf = 0;
  let attrRangeLastX = 0;
  let attrRangeLastY = 0;
  window.addEventListener('pointermove', (e) => {
    if (!attrRangeDragging) return;
    attrRangeLastX = e.clientX;
    attrRangeLastY = e.clientY;
    if (attrRangeRaf) return;
    attrRangeRaf = requestAnimationFrame(() => {
      attrRangeRaf = 0;
      if (!attrRangeDragging) return;
      const el = document.elementFromPoint(attrRangeLastX, attrRangeLastY);
      const td = el && el.closest ? el.closest('#attr-table-body td.sheet-cell') : null;
      if (!td) return;
      const r = Number(td.getAttribute('data-r'));
      const c = Number(td.getAttribute('data-c'));
      if (!attrSelEnd || attrSelEnd.r !== r || attrSelEnd.c !== c) {
        attrSelEnd = { r, c };
        applyAttrSelectionVisuals();
      }
    });
  }, { passive: true });
  const stopAttrRangeDrag = (ev) => {
    if (!attrRangeDragging) return;
    if (ev && ev.type !== 'blur' && attrRangeDragPointerId !== null && ev.pointerId !== undefined && ev.pointerId !== attrRangeDragPointerId) {
      return;
    }
    const bodyEl = document.getElementById('attr-table-body');
    if (bodyEl && attrRangeDragPointerId !== null) {
      try {
        if (bodyEl.hasPointerCapture && bodyEl.hasPointerCapture(attrRangeDragPointerId)) {
          bodyEl.releasePointerCapture(attrRangeDragPointerId);
        }
      } catch (_) {}
    }
    attrRangeDragging = false;
    attrRangeDragPointerId = null;
    if (attrRangeRaf) { cancelAnimationFrame(attrRangeRaf); attrRangeRaf = 0; }
  };
  window.addEventListener('touchmove', (e) => {
    if (attrRangeDragging && e.cancelable) e.preventDefault();
  }, { passive: false });
  window.addEventListener('pointerup', stopAttrRangeDrag);
  window.addEventListener('pointercancel', stopAttrRangeDrag);
  window.addEventListener('blur', stopAttrRangeDrag);

  // Attribute Table Pager Controls
  const attrPrevBtn = document.getElementById('btn-attr-page-prev');
  const attrNextBtn = document.getElementById('btn-attr-page-next');
  const attrPageSzSel = document.getElementById('attr-page-size');
  if (attrPrevBtn) {
    attrPrevBtn.addEventListener('click', () => {
      if (attrPage > 0) {
        attrPage--;
        const b = document.getElementById('attr-table-body');
        if (b) b.scrollTop = 0;
        renderAttrModalTable();
      }
    });
  }
  if (attrNextBtn) {
    attrNextBtn.addEventListener('click', () => {
      attrPage++;
      const b = document.getElementById('attr-table-body');
      if (b) b.scrollTop = 0;
      renderAttrModalTable();
    });
  }
  if (attrPageSzSel) {
    attrPageSzSel.addEventListener('change', (e) => {
      attrPageSize = Number(e.target.value) || 0;
      attrPage = 0;
      const b = document.getElementById('attr-table-body');
      if (b) b.scrollTop = 0;
      renderAttrModalTable();
    });
  }

  // Excel-Style Keyboard Navigation, Direct Typing, Delete & Copy/Paste
  document.addEventListener('keydown', (e) => {
    const modal = document.getElementById('attr-modal');
    if (!modal || modal.classList.contains('hidden')) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'Escape' && !inInput) {
      e.preventDefault();
      if (attrModalFullscreen) setAttrFullscreen(false);
      else closeAttrModal();
      return;
    }
    if (inInput) return;

    const { lyr, displayFeats, keys } = attrRenderCache;
    const isMod = e.ctrlKey || e.metaKey;
    if (isMod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (typeof undoAttrLayerEdit === 'function') undoAttrLayerEdit();
      return;
    }
    if (!lyr || !displayFeats.length || !keys.length) return;

    if (isMod && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      copyAttrSelectionToClipboard();
      return;
    }
    if (isMod && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      pasteAttrFromClipboard();
      return;
    }

    if (!attrSelAnchor) {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.key)) {
        e.preventDefault();
        attrSelAnchor = { r: 0, c: 0 };
        attrSelEnd = { r: 0, c: 0 };
        applyAttrSelectionVisuals();
      }
      return;
    }

    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.key)) {
      e.preventDefault();
      const dr = e.key === 'ArrowUp' ? -1 : (e.key === 'ArrowDown' ? 1 : 0);
      const dc = (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) ? -1
        : ((e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) ? 1 : 0);
      if (e.shiftKey && e.key !== 'Tab') {
        const nr = Math.max(0, Math.min(displayFeats.length - 1, (attrSelEnd ? attrSelEnd.r : attrSelAnchor.r) + dr));
        const nc = Math.max(0, Math.min(keys.length - 1, (attrSelEnd ? attrSelEnd.c : attrSelAnchor.c) + dc));
        attrSelEnd = { r: nr, c: nc };
      } else {
        const nr = Math.max(0, Math.min(displayFeats.length - 1, attrSelAnchor.r + dr));
        const nc = Math.max(0, Math.min(keys.length - 1, attrSelAnchor.c + dc));
        attrSelAnchor = { r: nr, c: nc };
        attrSelEnd = { r: nr, c: nc };
      }
      applyAttrSelectionVisuals();
      const td = document.querySelector(`#attr-table-body td.sheet-cell[data-r="${attrSelEnd.r}"][data-c="${attrSelEnd.c}"]`);
      if (td) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }

    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      openInlineCellEditor(attrSelAnchor.r, attrSelAnchor.c);
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (e.shiftKey) {
        setAttrSelectedRangeToNull();
        return;
      }
      const b = getAttrSelBounds();
      if (!b) return;
      pushUndo({ kind: 'layer-edit', layer: lyr });
      const nowIso = new Date().toISOString();
      for (let r = b.r1; r <= b.r2; r++) {
        const feat = displayFeats[r];
        const uid = feat && feat.properties && feat.properties.uid;
        if (!uid) continue;
        for (let c = b.c1; c <= b.c2; c++) {
          const k = keys[c];
          const sch = getFieldSchema(lyr, k);
          setAttrCellFormula(lyr, uid, k, '');
          feat.properties[k] = (sch.type === 'integer' || sch.type === 'float' || sch.type === 'date') ? null : '';
          feat.properties.updated = nowIso;
        }
      }
      if (window.TGISAttrStudio && lyr._cellFormulas) {
        const ordered = (attrSortKey || (attrSearchQuery || '').trim() || attrCheckedOnly) ? displayFeats : liveFeatures(lyr);
        window.TGISAttrStudio.recalculateLayerFormulas(lyr, ordered, keys, (val, tLyr, tKey) => coerceFieldValue(val, getFieldSchema(tLyr, tKey)));
      }
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
      renderAttrModalTable();
      return;
    }

    if (!isMod && !e.altKey && e.key.length === 1) {
      e.preventDefault();
      openInlineCellEditor(attrSelAnchor.r, attrSelAnchor.c, e.key);
    }
  });

  let attrSearchTimer = 0;
  document.getElementById('attr-search-input').addEventListener('input', (e) => {
    attrSearchQuery = e.target.value;
    attrPage = 0;
    if (attrSearchTimer) clearTimeout(attrSearchTimer);
    attrSearchTimer = setTimeout(() => {
      attrSearchTimer = 0;
      renderAttrModalTable();
    }, 120);
  });

  document.getElementById('btn-attr-filter-checked').addEventListener('click', () => {
    if (!attrCheckedOnly && attrCheckedUids.size === 0) {
      showStatus('Check one or more rows first to filter checked items.', true);
      return;
    }
    attrCheckedOnly = !attrCheckedOnly;
    attrPage = 0;
    renderAttrModalTable();
  });
  document.getElementById('btn-attr-clear-checked').addEventListener('click', () => {
    attrCheckedUids.clear();
    attrCheckedOnly = false;
    attrPage = 0;
    renderAttrModalTable();
  });

  // Modular Attribute Tools Subpanels (Cleanup, Split, Merge, Tools)
  const bindAttrToolBtn = (btnId, panelId) => {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.addEventListener('click', () => {
      if (window.TGISAttrTools && typeof window.TGISAttrTools.openSubpanel === 'function') {
        const anchorCol = (attrSelAnchor && attrRenderCache && attrRenderCache.keys)
          ? attrRenderCache.keys[attrSelAnchor.c]
          : '';
        window.TGISAttrTools.openSubpanel(panelId, { column: anchorCol });
        if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
      }
    });
  };
  bindAttrToolBtn('btn-attr-toggle-cleanup', 'attr-cleanup-panel');
  bindAttrToolBtn('btn-attr-toggle-split', 'attr-split-panel');
  bindAttrToolBtn('btn-attr-toggle-merge', 'attr-merge-panel');
  bindAttrToolBtn('btn-attr-toggle-utils', 'attr-utils-panel');

  // Field Calculator Panel Toggle & Controls
  document.getElementById('btn-attr-toggle-calc').addEventListener('click', () => {
    const panel = document.getElementById('attr-calc-panel');
    const willOpen = panel.classList.contains('hidden');
    closeAllAttrSubpanels('attr-calc-panel');
    panel.classList.toggle('hidden');
    if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
    if (willOpen) {
      const lyr = getAttrLayer();
      if (lyr) {
        syncAttrSelectionAndScopeUI(lyr);
        const scopeSel = document.getElementById('attr-calc-scope');
        if (scopeSel && attrCheckedUids.size > 0) scopeSel.value = 'checked';
        else if (scopeSel && (attrSearchQuery || '').trim()) scopeSel.value = 'filtered';
        updateAttrCalcPreview();
      }
    }
  });
  document.getElementById('btn-attr-calc-close').addEventListener('click', () => {
    document.getElementById('attr-calc-panel').classList.add('hidden');
    if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
  });
  const calcHelpersBtn = document.getElementById('btn-attr-calc-helpers');
  if (calcHelpersBtn) {
    calcHelpersBtn.addEventListener('click', () => {
      const wrap = document.getElementById('attr-calc-helpers-wrap');
      if (!wrap) return;
      const nowHidden = wrap.classList.toggle('hidden');
      calcHelpersBtn.classList.toggle('is-preset-active', !nowHidden);
      calcHelpersBtn.setAttribute('aria-expanded', String(!nowHidden));
      calcHelpersBtn.textContent = nowHidden ? 'Presets ▾' : 'Hide presets ▴';
    });
  }
  document.getElementById('attr-calc-target-select').addEventListener('change', (e) => {
    const isNew = e.target.value === '__new__';
    const newInp = document.getElementById('attr-calc-new-name');
    const newTypeSel = document.getElementById('attr-calc-new-type');
    newInp.classList.toggle('hidden', !isNew);
    if (newTypeSel) newTypeSel.classList.toggle('hidden', !isNew);
    if (isNew) newInp.focus();
    updateAttrCalcPreview();
  });
  document.getElementById('attr-calc-new-name').addEventListener('input', updateAttrCalcPreview);
  document.getElementById('attr-calc-new-type').addEventListener('change', updateAttrCalcPreview);
  const calcCrsSel = document.getElementById('attr-calc-crs-mode');
  if (calcCrsSel) calcCrsSel.addEventListener('change', updateAttrCalcPreview);
  document.getElementById('attr-calc-scope').addEventListener('change', updateAttrCalcPreview);
  document.getElementById('attr-calc-expr').addEventListener('input', updateAttrCalcPreview);
  document.getElementById('attr-calc-expr').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runFieldCalculator();
    }
  });

  function insertTextAtCursor(inputEl, snippet) {
    const start = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : inputEl.value.length;
    const end = typeof inputEl.selectionEnd === 'number' ? inputEl.selectionEnd : inputEl.value.length;
    inputEl.value = inputEl.value.slice(0, start) + snippet + inputEl.value.slice(end);
    const nextPos = start + snippet.length;
    inputEl.focus();
    try { inputEl.setSelectionRange(nextPos, nextPos); } catch (_) {}
    updateAttrCalcPreview();
  }

  document.getElementById('attr-calc-insert-field').addEventListener('change', (e) => {
    const fname = e.target.value;
    if (!fname) return;
    insertTextAtCursor(document.getElementById('attr-calc-expr'), `[${fname}]`);
    e.target.value = '';
  });

  document.querySelectorAll('[data-calc-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-calc-preset');
      const preset = FIELD_CALC_PRESETS[key];
      if (!preset) return;
      document.querySelectorAll('[data-calc-preset]').forEach((b) => b.classList.toggle('is-preset-active', b === btn));
      document.getElementById('attr-calc-expr').value = preset.expr;
      const targetSel = document.getElementById('attr-calc-target-select');
      const newNameInp = document.getElementById('attr-calc-new-name');
      const newTypeSel = document.getElementById('attr-calc-new-type');
      if (targetSel && targetSel.value === '__new__') {
        if (newNameInp) newNameInp.value = preset.name;
        if (newTypeSel && preset.type) newTypeSel.value = preset.type;
      }
      updateAttrCalcPreview();
    });
  });

  document.querySelectorAll('[data-calc-snip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const snip = btn.getAttribute('data-calc-snip') || '';
      insertTextAtCursor(document.getElementById('attr-calc-expr'), snip);
    });
  });

  document.getElementById('btn-attr-calc-run').addEventListener('click', runFieldCalculator);

  // Export Table Panel Toggle & Download (XLSX / CSV / TXT / JSON)
  document.getElementById('btn-attr-toggle-csv').addEventListener('click', () => {
    const bar = document.getElementById('attr-csv-bar');
    const willOpen = bar.classList.contains('hidden');
    closeAllAttrSubpanels('attr-csv-bar');
    bar.classList.toggle('hidden');
    if (willOpen) {
      const lyr = getAttrLayer();
      if (lyr) {
        syncAttrSelectionAndScopeUI(lyr);
        const scopeSel = document.getElementById('attr-csv-scope');
        const b = getAttrSelBounds();
        const hasMultiRange = b && (b.r1 !== b.r2 || b.c1 !== b.c2);
        if (scopeSel && hasMultiRange) scopeSel.value = 'selected_range';
        else if (scopeSel && attrCheckedUids.size > 0) scopeSel.value = 'checked';
        else if (scopeSel && (attrSearchQuery || '').trim()) scopeSel.value = 'filtered';
        syncAttrExportFormatUI();
      }
    }
  });
  document.getElementById('btn-attr-csv-close').addEventListener('click', () => {
    document.getElementById('attr-csv-bar').classList.add('hidden');
  });
  document.getElementById('btn-attr-csv-download').addEventListener('click', exportAttrTableCsv);

  document.getElementById('btn-attr-calc-area').addEventListener('click', () => {
    const proj = currentProject();
    const lyr = proj.layers.find((l) => l.id === attrModalLayerId);
    if (!lyr) return;
    const count = calculateAreaColumnsForLayer(lyr);
    renderAttrModalTable();
    renderMapPage();
    markLayoutDirty();
    showStatus(`Calculated geodetic area for ${count} features (Area_SqKm & Area_Rai)`, false);
  });

  // Field Type & Visual Dropdown List Settings Panel
  function syncEditColTypePanel(lyr, colName) {
    if (!lyr || !colName) return;
    if (window.TGISAttrTools && typeof window.TGISAttrTools.mountSubpanelsIfNeeded === 'function') {
      window.TGISAttrTools.mountSubpanelsIfNeeded();
    }
    const hasExplicit = !!(lyr.fieldSchema && lyr.fieldSchema[colName]);
    const sch = hasExplicit
      ? getFieldSchema(lyr, colName)
      : { type: inferFieldTypeFromFeatures(liveFeatures(lyr), colName), options: [] };
    const typeSel = document.getElementById('attr-edit-col-type');
    const optsRow = document.getElementById('attr-edit-col-opts-row');
    const optsInp = document.getElementById('attr-edit-col-options');
    typeSel.value = sch.type;
    optsRow.classList.toggle('hidden', sch.type !== 'dropdown');
    if (window.TGISAttrTools && typeof window.TGISAttrTools.loadDropdownDraftForColumn === 'function') {
      window.TGISAttrTools.loadDropdownDraftForColumn(sch.options || []);
    } else if (optsInp) {
      optsInp.value = (sch.options || []).join(', ');
    }
  }

  function openEditColPanelForKey(preferredCol) {
    const lyr = getAttrLayer();
    if (!lyr) return;
    const keys = getLayerPropertyKeys(lyr);
    if (!keys.length) {
      showStatus('No columns available yet — click "+ Col" to create one first.', true);
      return;
    }
    const bar = document.getElementById('attr-edit-col-bar');
    const isAlreadyOpen = !bar.classList.contains('hidden');
    if (!preferredCol && isAlreadyOpen) {
      bar.classList.add('hidden');
      if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
      return;
    }
    closeAllAttrSubpanels('attr-edit-col-bar');
    bar.classList.remove('hidden');
    if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
    const sel = document.getElementById('attr-edit-col-select');
    sel.innerHTML = keys.map((k) => `<option value="${escapeXml(k)}">${escapeXml(k)}</option>`).join('');
    const targetCol = (preferredCol && keys.includes(preferredCol))
      ? preferredCol
      : ((attrSelAnchor && attrRenderCache && attrRenderCache.keys && attrRenderCache.keys[attrSelAnchor.c]) || keys[0]);
    if (targetCol && keys.includes(targetCol)) sel.value = targetCol;
    syncEditColTypePanel(lyr, sel.value);
  }
  window.__openAttrEditColForKey = openEditColPanelForKey;

  document.getElementById('btn-attr-edit-col').addEventListener('click', () => openEditColPanelForKey(null));
  document.getElementById('btn-attr-cancel-edit-col').addEventListener('click', () => {
    document.getElementById('attr-edit-col-bar').classList.add('hidden');
    if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
  });
  document.getElementById('attr-edit-col-select').addEventListener('change', (e) => {
    const lyr = getAttrLayer();
    if (lyr) syncEditColTypePanel(lyr, e.target.value);
  });
  document.getElementById('attr-edit-col-type').addEventListener('change', (e) => {
    const isDd = e.target.value === 'dropdown';
    document.getElementById('attr-edit-col-opts-row').classList.toggle('hidden', !isDd);
    if (isDd && window.TGISAttrTools) {
      const payload = window.TGISAttrTools.getDropdownDraftPayload();
      if (!payload.options.length) {
        const lyr = getAttrLayer();
        const col = document.getElementById('attr-edit-col-select').value;
        if (lyr && col) {
          const uniq = [];
          const seen = new Set();
          liveFeatures(lyr).forEach((f) => {
            const v = f.properties ? f.properties[col] : null;
            if (v === null || v === undefined) return;
            const s = String(v).trim();
            if (s && !seen.has(s) && uniq.length < 30) { seen.add(s); uniq.push(s); }
          });
          window.TGISAttrTools.loadDropdownDraftForColumn(uniq);
        }
      }
    }
  });
  const legacyAutofillBtn = document.getElementById('btn-attr-autofill-opts');
  if (legacyAutofillBtn) {
    legacyAutofillBtn.addEventListener('click', () => {
      const lyr = getAttrLayer();
      if (!lyr) return;
      const col = document.getElementById('attr-edit-col-select').value;
      if (!col) return;
      const uniq = [];
      const seen = new Set();
      liveFeatures(lyr).forEach((f) => {
        const v = f.properties ? String(f.properties[col] ?? '').trim() : '';
        if (v && !seen.has(v)) { seen.add(v); uniq.push(v); }
      });
      const legacyInp = document.getElementById('attr-edit-col-options');
      if (legacyInp) legacyInp.value = uniq.join(', ');
    });
  }
  document.getElementById('btn-attr-confirm-edit-col').addEventListener('click', () => {
    const lyr = getAttrLayer();
    if (!lyr) return;
    const col = document.getElementById('attr-edit-col-select').value;
    const nextType = document.getElementById('attr-edit-col-type').value || 'text';
    const shouldConvert = document.getElementById('attr-edit-col-convert').checked;
    if (!col) return;

    let parsedOpts = [];
    let renameMap = null;
    let syncExistingRows = false;
    if (nextType === 'dropdown') {
      if (window.TGISAttrTools && typeof window.TGISAttrTools.getDropdownDraftPayload === 'function') {
        const draft = window.TGISAttrTools.getDropdownDraftPayload();
        parsedOpts = draft.options;
        renameMap = draft.renameMap;
        syncExistingRows = draft.syncExistingRows;
      } else {
        const rawOpts = (document.getElementById('attr-edit-col-options') || {}).value || '';
        parsedOpts = parseDropdownOptionsInput(rawOpts);
      }
      if (!parsedOpts.length) {
        showStatus('Add at least one dropdown option, or use "Extract Unique".', true);
        const addInp = document.getElementById('attr-dd-add-input') || document.getElementById('attr-edit-col-options');
        if (addInp) addInp.focus();
        return;
      }
    }

    pushUndo({ kind: 'layer-edit', layer: lyr });
    setFieldSchema(lyr, col, nextType, parsedOpts);
    const nowIso = new Date().toISOString();
    let renamedCount = 0;

    if (nextType === 'dropdown' && syncExistingRows && renameMap && renameMap.size > 0) {
      liveFeatures(lyr).forEach((f) => {
        if (!f.properties || !(col in f.properties)) return;
        const cur = f.properties[col];
        if (cur !== null && cur !== undefined && renameMap.has(String(cur))) {
          f.properties[col] = renameMap.get(String(cur));
          f.properties.updated = nowIso;
          renamedCount++;
        }
      });
    } else if (shouldConvert) {
      const sch = getFieldSchema(lyr, col);
      liveFeatures(lyr).forEach((f) => {
        if (f.properties && col in f.properties) {
          f.properties[col] = coerceFieldValue(f.properties[col], sch);
          f.properties.updated = nowIso;
        }
      });
    }
    document.getElementById('attr-edit-col-bar').classList.add('hidden');
    if (typeof syncAttrRibbonToggleButtons === 'function') syncAttrRibbonToggleButtons();
    saveStore();
    renderAttrModalTable();
    renderMapPage();
    markLayoutDirty();
    const typeLbl = (FIELD_TYPE_META[nextType] && FIELD_TYPE_META[nextType].label) || nextType;
    const renNote = renamedCount > 0 ? ` · updated ${renamedCount} row(s) to the new option names` : '';
    showStatus(`Updated "${col}" type to ${typeLbl}${nextType === 'dropdown' ? ` (${parsedOpts.length} options)` : ''}${renNote}`, false);
  });

  // Add Column with Field Type & Dropdown Options
  const syncAddColTypeInputs = () => {
    const t = document.getElementById('attr-new-col-type').value || 'text';
    const optsRow = document.getElementById('attr-new-col-opts-row');
    const defInp = document.getElementById('attr-new-col-default');
    optsRow.classList.toggle('hidden', t !== 'dropdown');
    if (t === 'date') {
      defInp.type = 'date';
      defInp.placeholder = 'Default date';
    } else if (t === 'integer' || t === 'float') {
      defInp.type = 'number';
      defInp.step = t === 'integer' ? '1' : 'any';
      defInp.placeholder = t === 'integer' ? 'Default integer (optional)' : 'Default decimal (optional)';
    } else {
      defInp.type = 'text';
      defInp.removeAttribute('step');
      defInp.placeholder = t === 'dropdown' ? 'Default option (optional)' : 'Default value (optional)';
    }
  };
  document.getElementById('attr-new-col-type').addEventListener('change', syncAddColTypeInputs);

  document.getElementById('btn-attr-add-col').addEventListener('click', () => {
    closeAllAttrSubpanels('attr-add-col-bar');
    const bar = document.getElementById('attr-add-col-bar');
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) {
      syncAddColTypeInputs();
      document.getElementById('attr-new-col-name').focus();
    }
  });
  document.getElementById('btn-attr-cancel-col').addEventListener('click', () => {
    document.getElementById('attr-add-col-bar').classList.add('hidden');
  });
  document.getElementById('btn-attr-confirm-col').addEventListener('click', () => {
    const proj = currentProject();
    const lyr = proj.layers.find((l) => l.id === attrModalLayerId);
    if (!lyr) return;
    const colName = document.getElementById('attr-new-col-name').value.trim();
    const colType = document.getElementById('attr-new-col-type').value || 'text';
    const rawOpts = document.getElementById('attr-new-col-options').value || '';
    const rawDefVal = document.getElementById('attr-new-col-default').value;
    if (!colName) {
      showStatus('Enter a new column name first.', true);
      return;
    }
    if (colName === 'uid' || colName === 'deleted' || colName === 'updated') {
      showStatus('This column name is reserved.', true);
      return;
    }
    const parsedOpts = colType === 'dropdown' ? parseDropdownOptionsInput(rawOpts) : [];
    if (colType === 'dropdown' && !parsedOpts.length) {
      showStatus('Enter at least one dropdown option (comma-separated).', true);
      document.getElementById('attr-new-col-options').focus();
      return;
    }
    pushUndo({ kind: 'layer-edit', layer: lyr });
    setFieldSchema(lyr, colName, colType, parsedOpts);
    const sch = getFieldSchema(lyr, colName);
    const coercedDef = coerceFieldValue(rawDefVal, sch);
    const nowIso = new Date().toISOString();
    liveFeatures(lyr).forEach((f) => {
      if (!f.properties) f.properties = {};
      if (!(colName in f.properties)) {
        f.properties[colName] = coercedDef;
      }
      f.properties.updated = nowIso;
    });
    document.getElementById('attr-new-col-name').value = '';
    document.getElementById('attr-new-col-default').value = '';
    document.getElementById('attr-new-col-options').value = '';
    document.getElementById('attr-new-col-type').value = 'text';
    syncAddColTypeInputs();
    document.getElementById('attr-add-col-bar').classList.add('hidden');
    saveStore();
    renderAttrModalTable();
    renderMapPage();
    markLayoutDirty();
    const typeLbl = (FIELD_TYPE_META[colType] && FIELD_TYPE_META[colType].label) || colType;
    showStatus(`Added "${colName}" (${typeLbl})`, false);
  });

  document.getElementById('btn-attr-del-col').addEventListener('click', () => {
    const proj = currentProject();
    const lyr = proj.layers.find((l) => l.id === attrModalLayerId);
    if (!lyr) return;
    const keys = getLayerPropertyKeys(lyr);
    if (!keys.length) {
      showStatus('No columns available to delete.', true);
      return;
    }
    closeAllAttrSubpanels('attr-del-col-bar');
    const sel = document.getElementById('attr-del-col-select');
    sel.innerHTML = keys.map((k) => `<option value="${escapeXml(k)}">${escapeXml(k)}</option>`).join('');
    document.getElementById('attr-del-col-bar').classList.remove('hidden');
  });
  document.getElementById('btn-attr-cancel-del-col').addEventListener('click', () => {
    document.getElementById('attr-del-col-bar').classList.add('hidden');
  });
  document.getElementById('btn-attr-confirm-del-col').addEventListener('click', () => {
    const proj = currentProject();
    const lyr = proj.layers.find((l) => l.id === attrModalLayerId);
    if (!lyr) return;
    const targetCol = document.getElementById('attr-del-col-select').value;
    if (!targetCol) return;
    pushUndo({ kind: 'layer-edit', layer: lyr });
    if (lyr.fieldSchema && targetCol in lyr.fieldSchema) {
      delete lyr.fieldSchema[targetCol];
    }
    liveFeatures(lyr).forEach((f) => {
      if (f.properties && targetCol in f.properties) {
        delete f.properties[targetCol];
        f.properties.updated = new Date().toISOString();
      }
    });
    document.getElementById('attr-del-col-bar').classList.add('hidden');
    saveStore();
    renderAttrModalTable();
    renderMapPage();
    markLayoutDirty();
    showStatus(`Deleted column "${targetCol}"`, false);
  });

  // Create New Layer Modal (Polygon / Line / Point + Storage Location)
  let pendingNewLayerGeom = 'polygon';
  let pendingNewLayerStorage = 'app';

  async function syncNewLayerStorageUI() {
    document.querySelectorAll('[data-new-storage]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-new-storage') === pendingNewLayerStorage);
    });
    const cloudBox = document.getElementById('new-layer-cloud-box');
    const localHint = document.getElementById('new-layer-localfile-hint');
    cloudBox.classList.toggle('hidden', pendingNewLayerStorage !== 'cloud');
    localHint.classList.toggle('hidden', pendingNewLayerStorage !== 'localfile');

    if (pendingNewLayerStorage === 'cloud') {
      const prof = window.TGISCloud.getActiveProfile();
      const lbl = document.getElementById('new-layer-cloud-profile-lbl');
      const sel = document.getElementById('new-layer-cloud-folder');
      if (!prof || !prof.url) {
        lbl.textContent = 'Not connected — click Setup';
        sel.innerHTML = '<option value="">-- Configure Cloud Hub first --</option>';
        return;
      }
      lbl.textContent = `Cloud Profile: ${prof.name}`;
      const defaultFid = prof.layersFolderId || prof.rootFolderId || '';
      sel.innerHTML = `<option value="${escapeXml(defaultFid)}">Layers/ (Default)</option>`;
      try {
        const listRes = await window.TGISCloud.listFolder(prof, defaultFid, { useCache: true });
        const subs = listRes.folders || [];
        sel.innerHTML = `<option value="${escapeXml(defaultFid)}">${escapeXml((listRes.folder && listRes.folder.name) || 'Layers')}/ (Root)</option>` +
          subs.map((sf) => `<option value="${escapeXml(sf.id)}">${escapeXml((listRes.folder && listRes.folder.name) || 'Layers')}/${escapeXml(sf.name)}</option>`).join('');
      } catch (_) {}
    }
  }

  function openNewLayerModal() {
    const proj = currentProject();
    pendingNewLayerGeom = 'polygon';
    pendingNewLayerStorage = 'app';
    document.getElementById('new-layer-name-input').value = `New Layer ${proj.layers.length + 1}`;
    document.getElementById('new-layer-status').textContent = '';
    document.querySelectorAll('[data-new-geom]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-new-geom') === pendingNewLayerGeom);
    });
    syncNewLayerStorageUI();
    document.getElementById('new-layer-modal').classList.remove('hidden');
    document.getElementById('new-layer-name-input').focus();
  }
  function closeNewLayerModal() {
    document.getElementById('new-layer-modal').classList.add('hidden');
  }
  document.getElementById('btn-new-empty-layer').addEventListener('click', openNewLayerModal);
  document.getElementById('btn-new-layer-close').addEventListener('click', closeNewLayerModal);
  document.getElementById('btn-new-layer-cancel').addEventListener('click', closeNewLayerModal);
  document.getElementById('new-layer-modal').addEventListener('click', (e) => {
    if (e.target.id === 'new-layer-modal') closeNewLayerModal();
  });
  document.querySelectorAll('[data-new-geom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pendingNewLayerGeom = btn.getAttribute('data-new-geom') || 'polygon';
      document.querySelectorAll('[data-new-geom]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  document.querySelectorAll('[data-new-storage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pendingNewLayerStorage = btn.getAttribute('data-new-storage') || 'app';
      syncNewLayerStorageUI();
    });
  });
  document.getElementById('btn-new-layer-cloud-setup').addEventListener('click', () => {
    closeNewLayerModal();
    openCloudHubModal('setup');
  });
  document.getElementById('btn-new-layer-confirm').addEventListener('click', async () => {
    const proj = currentProject();
    const prevActive = proj.activeLayerId;
    const color = CATEGORY_PALETTE[proj.layers.length % CATEGORY_PALETTE.length];
    const typedName = (document.getElementById('new-layer-name-input').value || '').trim() || `New Layer ${proj.layers.length + 1}`;
    const statusEl = document.getElementById('new-layer-status');
    const confirmBtn = document.getElementById('btn-new-layer-confirm');

    if (pendingNewLayerStorage === 'cloud') {
      const prof = window.TGISCloud.getActiveProfile();
      if (!prof || !prof.url) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = 'Connect Google Drive Cloud Hub in Setup first.';
        return;
      }
    }

    const lyr = createDefaultLayer(typedName, [], {
      geometryType: pendingNewLayerGeom,
      fillColor: color,
      fillOpacity: pendingNewLayerGeom === 'point' ? 0.85 : 0.45,
      strokeColor: pendingNewLayerGeom === 'point' ? '#ffffff' : color,
      strokeWidth: pendingNewLayerGeom === 'line' ? 2.6 : 1.8
    });

    if (pendingNewLayerStorage === 'cloud') {
      confirmBtn.disabled = true;
      statusEl.style.color = 'var(--accent)';
      statusEl.textContent = 'Creating layer file on Google Drive…';
      const prof = window.TGISCloud.getActiveProfile();
      const folderId = document.getElementById('new-layer-cloud-folder').value || prof.layersFolderId || prof.rootFolderId || '';
      const ok = await saveLayerToStorage(lyr, { profile: prof, folderId, overwriteByName: false });
      confirmBtn.disabled = false;
      if (!ok) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = 'Could not create file on Google Drive.';
        return;
      }
    } else if (pendingNewLayerStorage === 'localfile') {
      const safeName = `${window.TGISIO.sanitizeFilename(lyr.name, 'Layer')}.geojson`;
      if (window.TGISCloud.supportsDirectLocalFileSave()) {
        try {
          const handle = await window.TGISCloud.pickLocalFileHandle(safeName);
          if (handle) {
            window.TGISCloud.setLocalFileHandle(lyr.id, handle);
            markLayerCloudSynced(lyr, { provider: 'localfile', fileName: handle.name || safeName, updatedAt: new Date().toISOString() });
            await window.TGISCloud.saveLayerToLocalFile(lyr, triggerFileDownload);
          } else {
            markLayerCloudSynced(lyr, { provider: 'localfile', fileName: safeName, updatedAt: new Date().toISOString() });
          }
        } catch (_) {
          markLayerCloudSynced(lyr, { provider: 'localfile', fileName: safeName, updatedAt: new Date().toISOString() });
        }
      } else {
        markLayerCloudSynced(lyr, { provider: 'localfile', fileName: safeName, updatedAt: new Date().toISOString() });
      }
    }

    pushUndo({ kind: 'layer-add', layerId: lyr.id, prevActiveLayerId: prevActive });
    proj.layers.unshift(lyr);
    proj.activeLayerId = lyr.id;
    closeNewLayerModal();
    saveStore();
    syncMapToolbarUI();
    renderMapPage();
    markLayoutDirty();
    const stNote = pendingNewLayerStorage === 'cloud' ? ' (linked to Google Drive)' : (pendingNewLayerStorage === 'localfile' ? ' (Local File)' : '');
    showStatus(`Created ${pendingNewLayerGeom} layer "${lyr.name}"${stNote}`, false);
  });

  // Toolbox Modal (Geoprocessing 7 Tools + NOTAM Area Generator)
  let activeToolboxTab = 'gp';
  let activeGpTool = 'dissolve';

  const GP_TOOL_INFO = {
    dissolve:     { desc: 'Merge adjacent or overlapping polygons into one layer (all or by field).', suffix: '_dissolved' },
    merge:        { desc: 'Combine two or more layers of the same geometry type into one layer.', suffix: '_merged' },
    clip:         { desc: 'Clip input features to the boundary of a mask polygon layer.', suffix: '_clipped' },
    erase:        { desc: 'Subtract areas overlapping an erase polygon layer.', suffix: '_erased' },
    intersect:    { desc: 'Extract overlapping geometry and combine attributes from both layers.', suffix: '_intersect' },
    buffer:       { desc: 'Generate buffer zones around features (m, km, or NM).', suffix: '_buffer' },
    spatial_join: { desc: 'Transfer attributes from a join layer onto target features.', suffix: '_sjoin' }
  };

  function getScopedFeaturesForLayer(lyr, scope) {
    const all = liveFeatures(lyr);
    if (scope === 'selected') {
      const selUids = new Set(selectedFeatureRefs.filter((r) => r.layerId === lyr.id).map((r) => r.uid));
      if (selectedFeatureRef && selectedFeatureRef.layerId === lyr.id) selUids.add(selectedFeatureRef.uid);
      return all.filter((f) => f.properties && selUids.has(f.properties.uid));
    }
    return all;
  }

  function populateFlightToolboxSelect() {
    const sel = document.getElementById('fi-tb-planned-layer');
    if (!sel) return;
    const proj = currentProject();
    const lineLayers = ((proj && proj.layers) || []).filter((l) => layerGeomType(l) === 'line' && liveFeatures(l).length > 0);
    sel.innerHTML = `<option value="">Open Flight Index Studio directly</option>` +
      lineLayers.map((l) => `<option value="${escapeXml(l.id)}">${escapeXml(l.name)} (${liveFeatures(l).length} lines)</option>`).join('');
  }

  const TB_TOOL_TITLES = {
    dissolve: 'Dissolve',
    merge: 'Merge Layers',
    clip: 'Clip',
    erase: 'Erase',
    intersect: 'Intersect',
    buffer: 'Buffer',
    spatial_join: 'Spatial Join',
    notam: 'NOTAM Area',
    fi: 'Flight Index Studio'
  };
  const TB_EXTRA_HELP = {
    notam: 'Generate 4-corner NOTAM boundary (DMS) and export KML/Excel ZIP.',
    fi: 'Import EO (.txt), stitch flight lines, check gaps, and export print layouts.'
  };

  function syncToolboxHeader() {
    const titleEl = document.getElementById('tb-active-title');
    const descEl = document.getElementById('gp-tool-desc');
    if (activeToolboxTab === 'gp') {
      const info = GP_TOOL_INFO[activeGpTool] || GP_TOOL_INFO.dissolve;
      if (titleEl) titleEl.textContent = TB_TOOL_TITLES[activeGpTool] || 'Geoprocessing';
      if (descEl) descEl.textContent = info.desc || '';
    } else {
      if (titleEl) titleEl.textContent = TB_TOOL_TITLES[activeToolboxTab] || 'Toolbox';
      if (descEl) descEl.textContent = TB_EXTRA_HELP[activeToolboxTab] || '';
    }
  }

  function setToolboxTab(tab) {
    activeToolboxTab = tab === 'notam' ? 'notam' : (tab === 'fi' ? 'fi' : 'gp');
    document.querySelectorAll('[data-tb-tab]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tb-tab') === activeToolboxTab);
    });
    document.querySelectorAll('[data-gp-tool]').forEach((b) => {
      b.classList.toggle('active', activeToolboxTab === 'gp' && b.getAttribute('data-gp-tool') === activeGpTool);
    });
    document.getElementById('toolbox-tab-gp').classList.toggle('hidden', activeToolboxTab !== 'gp');
    document.getElementById('toolbox-tab-notam').classList.toggle('hidden', activeToolboxTab !== 'notam');
    const fiTabEl = document.getElementById('toolbox-tab-fi');
    if (fiTabEl) fiTabEl.classList.toggle('hidden', activeToolboxTab !== 'fi');
    syncToolboxHeader();
    if (activeToolboxTab === 'notam') updateNotamPreview();
    if (activeToolboxTab === 'fi') populateFlightToolboxSelect();
  }

  function syncGpToolUI() {
    const proj = currentProject();
    const layers = proj.layers || [];
    const polyLayers = layers.filter((l) => layerGeomType(l) === 'polygon');
    const info = GP_TOOL_INFO[activeGpTool] || GP_TOOL_INFO.dissolve;

    document.querySelectorAll('[data-gp-tool]').forEach((b) => {
      b.classList.toggle('active', activeToolboxTab === 'gp' && b.getAttribute('data-gp-tool') === activeGpTool);
    });
    syncToolboxHeader();

    const isMerge = activeGpTool === 'merge';
    const needsB = activeGpTool === 'clip' || activeGpTool === 'erase' || activeGpTool === 'intersect' || activeGpTool === 'spatial_join';
    document.getElementById('gp-row-input-a').classList.toggle('hidden', isMerge);
    document.getElementById('gp-row-merge-list').classList.toggle('hidden', !isMerge);
    document.getElementById('gp-row-input-b').classList.toggle('hidden', !needsB);
    document.getElementById('gp-row-dissolve-field').classList.toggle('hidden', activeGpTool !== 'dissolve');
    document.getElementById('gp-row-buffer').classList.toggle('hidden', activeGpTool !== 'buffer');
    document.getElementById('gp-row-sjoin').classList.toggle('hidden', activeGpTool !== 'spatial_join');

    const lblA = document.getElementById('gp-label-input-a');
    const lblB = document.getElementById('gp-label-input-b');
    if (activeGpTool === 'clip') { lblA.textContent = 'Input Layer'; lblB.textContent = 'Clip Mask (Polygon)'; }
    else if (activeGpTool === 'erase') { lblA.textContent = 'Base Layer'; lblB.textContent = 'Erase Layer (Polygon)'; }
    else if (activeGpTool === 'intersect') { lblA.textContent = 'Input Layer A'; lblB.textContent = 'Overlay Layer B'; }
    else if (activeGpTool === 'spatial_join') { lblA.textContent = 'Target Layer'; lblB.textContent = 'Join Layer (Polygon)'; }
    else { lblA.textContent = 'Input Layer'; }

    const selA = document.getElementById('gp-input-a');
    const selB = document.getElementById('gp-input-b');
    const prevA = selA.value || proj.activeLayerId || (layers[0] && layers[0].id) || '';
    const prevB = selB.value || '';

    const renderLyrOpt = (l) => `<option value="${escapeXml(l.id)}">${escapeXml(l.name)} (${layerGeomType(l)}, ${liveFeatures(l).length})</option>`;
    selA.innerHTML = layers.length ? layers.map(renderLyrOpt).join('') : '<option value="">-- No layers --</option>';
    if (layers.some((l) => l.id === prevA)) selA.value = prevA;

    selB.innerHTML = polyLayers.length ? polyLayers.map(renderLyrOpt).join('') : '<option value="">-- No Polygon layers --</option>';
    if (polyLayers.some((l) => l.id === prevB)) {
      selB.value = prevB;
    } else {
      const altPoly = polyLayers.find((l) => l.id !== selA.value) || polyLayers[0];
      if (altPoly) selB.value = altPoly.id;
    }

    // Update scope counts & dissolve field options based on selected Input A
    const lyrA = layers.find((l) => l.id === selA.value) || null;
    const scopeSel = document.getElementById('gp-scope-a');
    if (lyrA && scopeSel) {
      const allCnt = liveFeatures(lyrA).length;
      const selCnt = getScopedFeaturesForLayer(lyrA, 'selected').length;
      const prevScope = scopeSel.value;
      scopeSel.innerHTML = `
        <option value="all">All features (${allCnt})</option>
        <option value="selected" ${selCnt === 0 ? 'disabled' : ''}>Selected only (${selCnt})</option>
      `;
      scopeSel.value = (prevScope === 'selected' && selCnt > 0) ? 'selected' : (selCnt > 0 && (activeGpTool === 'dissolve' || activeGpTool === 'buffer') ? 'selected' : 'all');
    }

    const dFieldSel = document.getElementById('gp-dissolve-field');
    if (dFieldSel && lyrA) {
      const keys = getLayerPropertyKeys(lyrA);
      dFieldSel.innerHTML = `<option value="">Dissolve all (1 feature)</option>` +
        keys.map((k) => `<option value="${escapeXml(k)}">Group by: ${escapeXml(k)}</option>`).join('');
    }

    // Merge checklist
    const mergeListEl = document.getElementById('gp-merge-checklist');
    if (mergeListEl && isMerge) {
      const actKind = layerGeomType(activeLayer(proj));
      mergeListEl.innerHTML = layers.map((l) => {
        const lk = layerGeomType(l);
        const checked = (lk === actKind && layers.filter((x) => layerGeomType(x) === actKind).length >= 2) ? 'checked' : '';
        return `
          <label class="touch-btn sm" style="justify-content:space-between;background:var(--bg-panel);">
            <span style="display:flex;align-items:center;gap:7px;min-width:0;">
              <input type="checkbox" data-gp-merge="${escapeXml(l.id)}" ${checked} style="width:15px;height:15px;accent-color:var(--accent);">
              <span style="font-weight:650;overflow:hidden;text-overflow:ellipsis;">${escapeXml(l.name)}</span>
              <span class="field-type-pill">${lk}</span>
            </span>
            <span class="badge tabular-stat">${liveFeatures(l).length}</span>
          </label>
        `;
      }).join('');
    }

    // Suggested output layer name
    const baseName = isMerge ? 'Merged_Layers' : ((lyrA && lyrA.name) || 'Output');
    document.getElementById('gp-output-name').value = `${baseName}${info.suffix}`;
  }

  let notamNameManuallyEdited = false;

  function suggestNextNotamBlockCode(proj) {
    const blkLayer = (proj.layers || []).find((l) => l.name === 'NOTAM_Blocks' && layerGeomType(l) === 'polygon');
    if (!blkLayer) return 'A01';
    let bestPrefix = 'A';
    let bestNum = 0;
    let bestPad = 2;
    liveFeatures(blkLayer).forEach((f) => {
      const code = String((f.properties && f.properties.Block_Code) || '').trim();
      const m = code.match(/^([A-Za-z]+)(\d+)$/);
      if (m) {
        const num = parseInt(m[2], 10);
        if (num >= bestNum) {
          bestNum = num;
          bestPrefix = m[1];
          bestPad = Math.max(2, m[2].length);
        }
      }
    });
    return bestPrefix + String(bestNum + 1).padStart(bestPad, '0');
  }

  function refreshAutoNotamName() {
    const proj = currentProject();
    const lyrId = document.getElementById('notam-source-layer').value;
    const lyr = (proj.layers || []).find((l) => l.id === lyrId) || null;
    const scope = document.getElementById('notam-scope').value || 'all';
    const sheetField = document.getElementById('notam-sheet-field').value || '';
    const blockCode = (document.getElementById('notam-block-code').value || '').trim() || 'A01';
    const feats = lyr ? getScopedFeaturesForLayer(lyr, scope) : [];
    const extracted = feats.length ? window.TGISNotam.extractSheetCodes(feats, sheetField) : { field: '', sheets: [] };
    const composed = window.TGISNotam.composeNotamBlockName(blockCode, extracted.sheets);
    if (!notamNameManuallyEdited) {
      document.getElementById('notam-name-input').value = composed;
    }
    const badge = document.getElementById('notam-sheets-badge');
    if (badge) {
      badge.textContent = extracted.sheets.length
        ? `Sheets (${extracted.sheets.length}): ${extracted.sheets.join(', ')}`
        : 'No sheet codes detected';
    }
  }

  function syncNotamSelectors(isModalOpen) {
    const proj = currentProject();
    const polyLayers = (proj.layers || []).filter((l) => layerGeomType(l) === 'polygon');
    const sel = document.getElementById('notam-source-layer');
    const prev = sel.value || '';

    sel.innerHTML = polyLayers.length
      ? polyLayers.map((l) => `<option value="${escapeXml(l.id)}">${escapeXml(l.name)} (${liveFeatures(l).length} polygons)</option>`).join('')
      : '<option value="">-- No Polygon layers --</option>';

    if (isModalOpen) {
      // Prefer active polygon layer if it has selected features, else any polygon layer with selected features, else non-NOTAM_Blocks polygon layer
      const actPoly = polyLayers.find((l) => l.id === proj.activeLayerId);
      const selectedPoly = (actPoly && getScopedFeaturesForLayer(actPoly, 'selected').length > 0)
        ? actPoly
        : polyLayers.find((l) => l.name !== 'NOTAM_Blocks' && getScopedFeaturesForLayer(l, 'selected').length > 0);
      const fallbackPoly = (actPoly && actPoly.name !== 'NOTAM_Blocks')
        ? actPoly
        : (polyLayers.find((l) => l.name !== 'NOTAM_Blocks') || polyLayers[0] || null);
      if (selectedPoly) sel.value = selectedPoly.id;
      else if (fallbackPoly) sel.value = fallbackPoly.id;

      document.getElementById('notam-block-code').value = suggestNextNotamBlockCode(proj);
      notamNameManuallyEdited = false;
    } else if (polyLayers.some((l) => l.id === prev)) {
      sel.value = prev;
    }

    const lyr = polyLayers.find((l) => l.id === sel.value) || null;
    const scopeSel = document.getElementById('notam-scope');
    const sheetSel = document.getElementById('notam-sheet-field');
    if (lyr && scopeSel) {
      const allFeats = liveFeatures(lyr);
      const allCnt = allFeats.length;
      const selCnt = getScopedFeaturesForLayer(lyr, 'selected').length;
      scopeSel.innerHTML = `
        <option value="all">All features (${allCnt})</option>
        <option value="selected" ${selCnt === 0 ? 'disabled' : ''}>Selected only (${selCnt})</option>
      `;
      scopeSel.value = selCnt > 0 ? 'selected' : 'all';

      if (sheetSel) {
        const keys = getLayerPropertyKeys(lyr);
        const detected = window.TGISNotam.detectSheetField(allFeats);
        sheetSel.innerHTML = `<option value="__none__">(None — Block Code only)</option>` +
          keys.map((k) => `<option value="${escapeXml(k)}">${escapeXml(k)}</option>`).join('');
        sheetSel.value = (detected && keys.includes(detected)) ? detected : '__none__';
      }
    } else if (sheetSel) {
      sheetSel.innerHTML = '<option value="__none__">(None)</option>';
    }

    notamNameManuallyEdited = false;
    refreshAutoNotamName();
    updateNotamPreview();
  }

  function getCurrentNotamComputation() {
    const proj = currentProject();
    const lyrId = document.getElementById('notam-source-layer').value;
    const lyr = (proj.layers || []).find((l) => l.id === lyrId);
    if (!lyr) return { error: 'Select a Polygon layer first.' };
    const scope = document.getElementById('notam-scope').value || 'all';
    const feats = getScopedFeaturesForLayer(lyr, scope);
    if (!feats.length) return { error: 'No features match the selected scope.' };
    const blockCode = (document.getElementById('notam-block-code').value || '').trim() || 'A01';
    const sheetField = document.getElementById('notam-sheet-field').value || '__none__';
    const notamName = (document.getElementById('notam-name-input').value || '').trim();
    const offsetNsNm = Number(document.getElementById('notam-offset-ns').value);
    const offsetEwNm = Number(document.getElementById('notam-offset-ew').value);
    try {
      const result = window.TGISNotam.computeNotamArea(feats, {
        blockCode,
        sheetField,
        notamName,
        offsetNsNm,
        offsetEwNm
      });
      return { lyr, feats, result };
    } catch (err) {
      return { error: err.message };
    }
  }

  function updateNotamPreview() {
    const tblWrap = document.getElementById('notam-preview-table');
    const comp = getCurrentNotamComputation();
    if (comp.error) {
      tblWrap.innerHTML = `<div style="color:var(--danger);font-weight:600;">${escapeXml(comp.error)}</div>`;
      return;
    }
    const r = comp.result;
    const badge = document.getElementById('notam-sheets-badge');
    if (badge) {
      badge.textContent = r.sheets.length
        ? `Sheets (${r.sheets.length}): ${r.sheetsText}`
        : 'No sheet codes detected';
    }
    tblWrap.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:0 0 8px 0;font-size:12px;color:var(--fg-secondary);">
        <span><strong>Block:</strong> ${escapeXml(r.notamName)}</span>
        <span class="tabular-stat" style="color:var(--fg-muted);">ZIP: ${escapeXml(r.safeName)}.zip (3 files)</span>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;text-align:center;">
        <thead>
          <tr>
            <th style="padding:6px 8px;background:#4682B4;color:#ffffff;border:1px solid #ffffff;">Corner Position</th>
            <th style="padding:6px 8px;background:#4196B4;color:#ffffff;border:1px solid #ffffff;">Latitude (DMS)</th>
            <th style="padding:6px 8px;background:#4196B4;color:#ffffff;border:1px solid #ffffff;">Longitude (DMS)</th>
            <th style="padding:6px 8px;background:#1F497D;color:#ffffff;border:1px solid #ffffff;">Lat (DD)</th>
            <th style="padding:6px 8px;background:#1F497D;color:#ffffff;border:1px solid #ffffff;">Lon (DD)</th>
          </tr>
        </thead>
        <tbody class="tabular-stat">
          ${r.corners.map((c) => `
            <tr>
              <td style="padding:5px 8px;background:#E6F0FA;font-weight:700;border:1px solid #ffffff;">${escapeXml(c.cornerName)}</td>
              <td style="padding:5px 8px;background:#E0F2F1;border:1px solid #ffffff;">${escapeXml(c.latDms)}</td>
              <td style="padding:5px 8px;background:#E0F2F1;border:1px solid #ffffff;">${escapeXml(c.lonDms)}</td>
              <td style="padding:5px 8px;background:#DCE6F1;border:1px solid #ffffff;">${c.latDd.toFixed(6)}</td>
              <td style="padding:5px 8px;background:#DCE6F1;border:1px solid #ffffff;">${c.lonDd.toFixed(6)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  async function addNotamBlockToProject(inputFeatures, result) {
    const proj = currentProject();
    const prevActive = proj.activeLayerId;
    const blockFeat = await window.TGISNotam.buildDissolvedBlockFeature(inputFeatures, result);
    const layerName = 'NOTAM_Blocks';
    let targetLayer = (proj.layers || []).find((l) => l.name === layerName && layerGeomType(l) === 'polygon');
    let action = 'added';

    if (!targetLayer) {
      targetLayer = createDefaultLayer(layerName, [blockFeat], {
        geometryType: 'polygon',
        fillColor: '#f59e0b',
        fillOpacity: 0.28,
        strokeColor: '#d97706',
        strokeWidth: 2.2,
        fieldSchema: {
          Block_Code: { type: 'text' },
          Block_Name: { type: 'text' },
          Sheets: { type: 'text' },
          Sheet_Count: { type: 'integer' },
          Offset_NS_NM: { type: 'float' },
          Offset_EW_NM: { type: 'float' },
          NW_Lat: { type: 'text' }, NW_Lon: { type: 'text' },
          NE_Lat: { type: 'text' }, NE_Lon: { type: 'text' },
          SE_Lat: { type: 'text' }, SE_Lon: { type: 'text' },
          SW_Lat: { type: 'text' }, SW_Lon: { type: 'text' }
        }
      });
      targetLayer.labels.enabled = true;
      targetLayer.labels.field = 'Block_Code';
      targetLayer.labels.fontSize = 12;
      targetLayer.labels.color = '#92400e';

      pushUndo({ kind: 'layer-add', layerId: targetLayer.id, prevActiveLayerId: prevActive });
      proj.layers.unshift(targetLayer);
    } else {
      pushUndo({ kind: 'layer-edit', layer: targetLayer });
      const normCode = String(result.blockCode || '').trim().toLowerCase();
      const existingIdx = targetLayer.features.findIndex((f) =>
        !f.properties?.deleted &&
        String(f.properties?.Block_Code || '').trim().toLowerCase() === normCode
      );
      if (existingIdx >= 0) {
        blockFeat.properties.uid = targetLayer.features[existingIdx].properties.uid;
        targetLayer.features[existingIdx] = blockFeat;
        action = 'updated';
      } else {
        targetLayer.features.push(blockFeat);
      }
      targetLayer.visible = true;
    }

    saveStore();
    syncMapToolbarUI();
    renderMapPage();
    markLayoutDirty();
    return { layer: targetLayer, feature: blockFeat, action, totalCount: liveFeatures(targetLayer).length };
  }

  function openToolboxModal(tab) {
    syncGpToolUI();
    syncNotamSelectors(true);
    setToolboxTab(tab || activeToolboxTab);
    document.getElementById('gp-status').style.color = 'var(--ui-fg-muted)';
    document.getElementById('gp-status').textContent = '';
    const notamSt = document.getElementById('notam-status');
    if (notamSt) notamSt.textContent = '';
    const helpBox = document.getElementById('tb-help-box');
    const helpBtn = document.getElementById('btn-tb-help-toggle');
    if (helpBox) helpBox.classList.add('hidden');
    if (helpBtn) {
      helpBtn.classList.remove('is-open');
      helpBtn.setAttribute('aria-expanded', 'false');
    }
    document.getElementById('toolbox-modal').classList.remove('hidden');
  }

  const tbHelpBtn = document.getElementById('btn-tb-help-toggle');
  if (tbHelpBtn) {
    tbHelpBtn.addEventListener('click', () => {
      const box = document.getElementById('tb-help-box');
      if (!box) return;
      const willShow = box.classList.contains('hidden');
      box.classList.toggle('hidden', !willShow);
      tbHelpBtn.classList.toggle('is-open', willShow);
      tbHelpBtn.setAttribute('aria-expanded', String(willShow));
    });
  }

  document.getElementById('btn-open-toolbox').addEventListener('click', () => openToolboxModal());
  document.getElementById('btn-toolbox-close').addEventListener('click', () => {
    document.getElementById('toolbox-modal').classList.add('hidden');
  });
  document.getElementById('toolbox-modal').addEventListener('click', (e) => {
    if (e.target.id === 'toolbox-modal') document.getElementById('toolbox-modal').classList.add('hidden');
  });

  document.querySelectorAll('[data-tb-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setToolboxTab(btn.getAttribute('data-tb-tab')));
  });
  const launchFiBtn = document.getElementById('btn-launch-flight-editor');
  if (launchFiBtn) {
    launchFiBtn.addEventListener('click', async () => {
      const proj = currentProject();
      const selId = (document.getElementById('fi-tb-planned-layer') || {}).value || '';
      document.getElementById('toolbox-modal').classList.add('hidden');
      if (selId && proj) {
        const lyr = (proj.layers || []).find((l) => l.id === selId);
        if (lyr) {
          await sendLineLayerToFlightIndex(proj, lyr);
          return;
        }
      }
      isNavigatingAway = true;
      syncMapViewToProject(true);
      if (idbSaveTimer) { clearTimeout(idbSaveTimer); idbSaveTimer = null; }
      if (idbPendingSave) {
        idbPendingSave = false;
        await writeStoreToIdb(store);
      }
      window.location.href = './flight-index.html';
    });
  }
  document.querySelectorAll('[data-gp-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeGpTool = btn.getAttribute('data-gp-tool') || 'dissolve';
      setToolboxTab('gp');
      syncGpToolUI();
    });
  });
  document.getElementById('gp-input-a').addEventListener('change', syncGpToolUI);

  document.getElementById('btn-gp-run').addEventListener('click', async () => {
    const proj = currentProject();
    const statusEl = document.getElementById('gp-status');
    const runBtn = document.getElementById('btn-gp-run');
    const outName = (document.getElementById('gp-output-name').value || '').trim() || `GP_${activeGpTool}`;

    runBtn.disabled = true;
    statusEl.style.color = 'var(--accent)';
    statusEl.textContent = `Running ${activeGpTool}…`;
    const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('geoprocessing') : 0;

    try {
      let res = null;
      if (activeGpTool === 'merge') {
        const checkedIds = Array.from(document.querySelectorAll('#gp-merge-checklist input[data-gp-merge]:checked'))
          .map((el) => el.getAttribute('data-gp-merge'));
        const chosen = (proj.layers || []).filter((l) => checkedIds.includes(l.id));
        res = await window.TGISGeoprocessing.runMerge(chosen);
      } else {
        const lyrA = (proj.layers || []).find((l) => l.id === document.getElementById('gp-input-a').value);
        if (!lyrA) throw new Error('Select an Input Layer first.');
        const scopeA = document.getElementById('gp-scope-a').value || 'all';
        const featsA = getScopedFeaturesForLayer(lyrA, scopeA);
        if (!featsA.length) throw new Error('Input layer has no features in the selected scope.');

        if (activeGpTool === 'dissolve') {
          const field = document.getElementById('gp-dissolve-field').value || '';
          res = await window.TGISGeoprocessing.runDissolve(featsA, { field });
        } else if (activeGpTool === 'buffer') {
          const distance = Number(document.getElementById('gp-buffer-dist').value);
          const unit = document.getElementById('gp-buffer-unit').value || 'km';
          const dissolve = document.getElementById('gp-buffer-dissolve').checked;
          res = await window.TGISGeoprocessing.runBuffer(featsA, { distance, unit, dissolve });
        } else {
          const lyrB = (proj.layers || []).find((l) => l.id === document.getElementById('gp-input-b').value);
          if (!lyrB) throw new Error('Select an Overlay / Mask Polygon Layer.');
          const featsB = liveFeatures(lyrB);
          if (!featsB.length) throw new Error('Overlay / Mask layer has no features.');
          if (activeGpTool === 'clip') {
            res = await window.TGISGeoprocessing.runClip(featsA, featsB);
          } else if (activeGpTool === 'erase') {
            res = await window.TGISGeoprocessing.runErase(featsA, featsB);
          } else if (activeGpTool === 'intersect') {
            res = await window.TGISGeoprocessing.runIntersect(featsA, featsB, { prefixB: 'b_' });
          } else if (activeGpTool === 'spatial_join') {
            const keepUnmatched = document.getElementById('gp-sjoin-keep-unmatched').checked;
            res = await window.TGISGeoprocessing.runSpatialJoin(featsA, featsB, { prefix: 'join_', keepUnmatched });
          }
        }
      }

      if (!res || !res.features || !res.features.length) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = 'No output features produced (no overlap or empty result).';
        return;
      }

      const prevActive = proj.activeLayerId;
      const color = CATEGORY_PALETTE[proj.layers.length % CATEGORY_PALETTE.length];
      const outGeomType = res.geometryType || 'polygon';
      const newLyr = createDefaultLayer(outName, res.features, {
        geometryType: outGeomType,
        fieldSchema: res.fieldSchema || {},
        fillColor: color,
        fillOpacity: outGeomType === 'point' ? 0.85 : 0.38,
        strokeColor: outGeomType === 'point' ? '#ffffff' : color,
        strokeWidth: outGeomType === 'line' ? 2.4 : 1.8
      });
      const outKeys = getLayerPropertyKeys(newLyr);
      if (outKeys.length) newLyr.labels.field = outKeys[0];

      pushUndo({ kind: 'layer-add', layerId: newLyr.id, prevActiveLayerId: prevActive });
      proj.layers.unshift(newLyr);
      proj.activeLayerId = newLyr.id;
      saveStore();
      syncMapToolbarUI();
      renderMapPage();
      markLayoutDirty();

      statusEl.style.color = 'var(--success)';
      statusEl.textContent = `Created "${newLyr.name}" (${newLyr.features.length} features)!`;
      showStatus(`Geoprocessing "${activeGpTool}" created "${newLyr.name}" (${newLyr.features.length} features)`, false);
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Error: ' + err.message;
    } finally {
      runBtn.disabled = false;
      if (typeof endMapBusy === 'function') endMapBusy(busyId);
    }
  });

  // NOTAM Tab live preview & actions
  document.getElementById('notam-source-layer').addEventListener('change', () => {
    syncNotamSelectors(false);
  });
  ['notam-scope', 'notam-sheet-field'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      notamNameManuallyEdited = false;
      refreshAutoNotamName();
      updateNotamPreview();
    });
  });
  document.getElementById('notam-block-code').addEventListener('input', () => {
    notamNameManuallyEdited = false;
    refreshAutoNotamName();
    updateNotamPreview();
  });
  document.getElementById('notam-name-input').addEventListener('input', () => {
    notamNameManuallyEdited = true;
    updateNotamPreview();
  });
  ['notam-offset-ns', 'notam-offset-ew'].forEach((id) => {
    document.getElementById(id).addEventListener('input', updateNotamPreview);
  });

  document.getElementById('btn-notam-copy-dms').addEventListener('click', async () => {
    const comp = getCurrentNotamComputation();
    const statusEl = document.getElementById('notam-status');
    if (comp.error) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = comp.error;
      return;
    }
    const txt = window.TGISNotam.formatNotamCopyText(comp.result);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(txt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = txt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = 'Copied 4-corner NOTAM coordinates (DMS & DD) to clipboard!';
    } catch (_) {
      statusEl.style.color = 'var(--accent)';
      statusEl.textContent = 'Ready to copy from preview table above.';
    }
  });

  document.getElementById('btn-notam-add-map').addEventListener('click', async () => {
    const comp = getCurrentNotamComputation();
    const statusEl = document.getElementById('notam-status');
    const btn = document.getElementById('btn-notam-add-map');
    if (comp.error) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = comp.error;
      return;
    }
    btn.disabled = true;
    try {
      const res = await addNotamBlockToProject(comp.feats, comp.result);
      statusEl.style.color = 'var(--success)';
      const verb = res.action === 'updated' ? 'Updated' : 'Added';
      statusEl.textContent = `${verb} dissolved block "${comp.result.blockCode}" in "${res.layer.name}" (${res.totalCount} total).`;
      showStatus(`${verb} flight block "${comp.result.notamName}" in NOTAM_Blocks`, false);
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'Error adding block: ' + err.message;
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-notam-download-zip').addEventListener('click', async () => {
    const comp = getCurrentNotamComputation();
    const statusEl = document.getElementById('notam-status');
    const btn = document.getElementById('btn-notam-download-zip');
    if (comp.error) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = comp.error;
      return;
    }
    btn.disabled = true;
    statusEl.style.color = 'var(--accent)';
    statusEl.textContent = 'Generating 2 KMLs + Styled Excel (.xlsx) ZIP package…';
    try {
      if (document.getElementById('notam-add-layers-chk').checked) {
        await addNotamBlockToProject(comp.feats, comp.result);
      }
      const pkg = await window.TGISNotam.buildNotamZipPackage(comp.lyr.name, comp.feats, comp.result);
      triggerFileDownload(pkg.zipFilename, new Blob([pkg.zipBytes], { type: 'application/zip' }));
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = `Downloaded ${pkg.zipFilename} (${pkg.files.join(' · ')})`;
      showStatus(`Exported NOTAM package "${pkg.zipFilename}"`, false);
    } catch (err) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = 'NOTAM Export Error: ' + err.message;
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btn-notam-open-mc')?.addEventListener('click', async () => {
    const statusEl = document.getElementById('notam-status');
    const comp = getCurrentNotamComputation();
    if (comp.error) {
      if (statusEl) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = comp.error;
      }
      return;
    }
    if (!window.TGISBridge || typeof window.TGISBridge.pushHandoff !== 'function') {
      if (typeof flushStoreForNavigation === 'function') await flushStoreForNavigation();
      window.location.href = './mission-control.html';
      return;
    }

    const r = comp.result;
    const isL7018Sheets = Array.isArray(r.sheets) && r.sheets.length > 0 &&
      r.sheets.every((s) => /^\d{4}[1-4]$/.test(String(s || '')));

    let payload = null;
    if (isL7018Sheets) {
      const rawBlock = String(r.blockCode || 'NOTAM_A01').trim();
      const baseCode = /^notam_/i.test(rawBlock) ? rawBlock : `NOTAM_${rawBlock}`;
      payload = {
        source: 'overview',
        mode: 'airplane',
        blockCode: baseCode,
        sheets: r.sheets.slice(),
        offsetNsNm: r.offsetNsNm,
        offsetEwNm: r.offsetEwNm
      };
    } else {
      // Custom polygon layer -> open directly in UAV mode with its outer ring
      let ring = null;
      for (const f of (comp.feats || [])) {
        const g = f && f.geometry;
        if (!g || !g.coordinates) continue;
        if (g.type === 'Polygon' && Array.isArray(g.coordinates[0]) && g.coordinates[0].length >= 3) {
          ring = g.coordinates[0];
          break;
        }
        if (g.type === 'MultiPolygon' && g.coordinates[0] && g.coordinates[0][0] && g.coordinates[0][0].length >= 3) {
          ring = g.coordinates[0][0];
          break;
        }
      }
      if (!ring) {
        if (statusEl) {
          statusEl.style.color = 'var(--danger)';
          statusEl.textContent = 'No valid polygon geometry to send.';
        }
        return;
      }
      const open = ring.map((c) => [+Number(c[0]).toFixed(6), +Number(c[1]).toFixed(6)]);
      if (open.length > 1 && open[0][0] === open[open.length - 1][0] && open[0][1] === open[open.length - 1][1]) {
        open.pop();
      }
      payload = {
        source: 'overview',
        mode: 'uav',
        missionName: (comp.lyr && comp.lyr.name) || r.safeName || 'UAV_Mission_01',
        uavPoints: open
      };
    }

    if (typeof flushStoreForNavigation === 'function') {
      await flushStoreForNavigation();
    }
    const ok = await window.TGISBridge.pushHandoff('to-mission', payload);
    if (!ok) {
      isNavigatingAway = false;
      if (statusEl) {
        statusEl.style.color = 'var(--danger)';
        statusEl.textContent = 'Bridge storage unavailable.';
      }
      return;
    }
    window.location.href = './mission-control.html?bridge=from-overview';
  });

  // Map Toolbar Controls (Select · Create · Edit · Clear · Multi-Select)
  document.querySelectorAll('[data-map-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mapMode = btn.getAttribute('data-map-mode');
      draftPoints = [];
      hoverPoint = null;
      touchAimPoint = null;
      selectedVertex = null;
      if (mapMode !== 'create') lineExtendTarget = null;
      if (typeof resetMapGestureState === 'function') resetMapGestureState({ clearTouchAim: true });
      syncMapToolbarUI();
      renderMapPage();
    });
  });

  document.querySelectorAll('[data-draw-shape]').forEach((btn) => {
    btn.addEventListener('click', () => {
      drawShape = btn.getAttribute('data-draw-shape');
      draftPoints = [];
      hoverPoint = null;
      touchAimPoint = null;
      if (drawShape !== 'extend') {
        lineExtendTarget = null;
      } else {
        const ctx = typeof getResolvedLineExtendContext === 'function' ? getResolvedLineExtendContext(currentProject()) : null;
        if (!ctx) {
          showStatus('Tap an existing line in the active layer to choose Start (S) or End (E) to continue drawing.', false);
        } else {
          showStatus(`Continue Line ready (${ctx.end === 'start' ? 'START' : 'END'}) — tap S/E handle or toggle to switch side.`, false);
        }
      }
      if (typeof resetMapGestureState === 'function') resetMapGestureState({ clearTouchAim: true });
      syncMapToolbarUI();
      renderMapPage();
    });
  });

  // Apple Pencil / Touch Input Mode Toggle (iPad / Touch only)
  const btnInputMode = document.getElementById('btn-input-mode');
  if (btnInputMode) {
    btnInputMode.addEventListener('click', () => {
      stylusInputMode = stylusInputMode === 'pencil' ? 'touch' : 'pencil';
      touchAimPoint = null;
      hoverPoint = null;
      if (typeof resetMapGestureState === 'function') resetMapGestureState({ clearTouchAim: true });
      syncMapToolbarUI();
      showStatus(
        stylusInputMode === 'pencil'
          ? 'Apple Pencil mode: pen draws/edits · 1–2 fingers pan/zoom'
          : 'Touch Draw mode: drag reticle and tap "Add Pt" · 2 fingers zoom',
        false
      );
    });
  }

  // Freehand Mode Toggle (Apple Pencil continuous stroke)
  const toggleFreehandMode = () => {
    penFreehandEnabled = !penFreehandEnabled;
    touchAimPoint = null;
    hoverPoint = null;
    syncMapToolbarUI();
    renderMapDraftPreviewOnly();
    renderMapReticleOnly();
    showStatus(
      penFreehandEnabled
        ? 'Freehand enabled — drag continuously with Apple Pencil to draw'
        : 'Freehand disabled — tap to place vertices',
      false
    );
  };
  const btnDrawFreehand = document.getElementById('btn-draw-freehand');
  const btnReshapeFreehand = document.getElementById('btn-reshape-freehand');
  if (btnDrawFreehand) btnDrawFreehand.addEventListener('click', toggleFreehandMode);
  if (btnReshapeFreehand) btnReshapeFreehand.addEventListener('click', toggleFreehandMode);

  // Floating iPad Bottom Drawing Dock Actions
  const btnDockAddPt = document.getElementById('btn-dock-add-pt');
  const btnDockUndoPt = document.getElementById('btn-dock-undo-pt');
  const btnDockFinish = document.getElementById('btn-dock-finish');
  const btnDockDelVtx = document.getElementById('btn-dock-del-vtx');
  const btnDockCancel = document.getElementById('btn-dock-cancel');
  if (btnDockAddPt) {
    btnDockAddPt.addEventListener('click', () => {
      if (typeof commitTouchAimPoint === 'function') commitTouchAimPoint();
    });
  }
  if (btnDockUndoPt) btnDockUndoPt.addEventListener('click', undoLastDraftPoint);
  if (btnDockFinish) {
    btnDockFinish.addEventListener('click', () => {
      if (mapMode === 'edit' && editTool === 'reshape') applyReshapeSketch();
      else finishDraftPolygon();
    });
  }
  if (btnDockDelVtx) {
    btnDockDelVtx.addEventListener('click', () => {
      deleteSelectedVertex();
    });
  }
  if (btnDockCancel) {
    btnDockCancel.addEventListener('click', () => {
      draftPoints = [];
      hoverPoint = null;
      touchAimPoint = null;
      if (typeof resetMapGestureState === 'function') resetMapGestureState({ clearTouchAim: true });
      syncMapToolbarUI();
      renderMapPage();
    });
  }

  // Continue Line Start/End/Pick controls
  const btnExtStart = document.getElementById('btn-extend-start');
  const btnExtEnd = document.getElementById('btn-extend-end');
  const btnExtPick = document.getElementById('btn-extend-pick');
  if (btnExtStart) btnExtStart.addEventListener('click', () => setLineExtendEnd('start'));
  if (btnExtEnd) btnExtEnd.addEventListener('click', () => setLineExtendEnd('end'));
  if (btnExtPick) {
    btnExtPick.addEventListener('click', () => {
      lineExtendTarget = null;
      draftPoints = [];
      hoverPoint = null;
      clearAllMapSelection();
      syncMapToolbarUI();
      renderMapPage();
      showStatus('Tap an existing line in the active layer to continue drawing.', false);
    });
  }

  // Circle exact radius Apply control
  const applyExactCircleRadius = () => {
    const inp = document.getElementById('circle-radius-input');
    const unit = document.getElementById('circle-radius-unit');
    const val = inp ? parseFloat(inp.value) : NaN;
    if (!isFinite(val) || val <= 0) {
      showStatus('Enter a positive radius (m or km).', true);
      if (inp) inp.focus();
      return;
    }
    const mul = (unit && unit.value === 'km') ? 1000 : 1;
    if (commitCircleWithExactRadius(val * mul) && inp) {
      inp.value = '';
    }
  };
  const btnCircleApply = document.getElementById('btn-circle-apply');
  const inpCircleRadius = document.getElementById('circle-radius-input');
  if (btnCircleApply) btnCircleApply.addEventListener('click', applyExactCircleRadius);
  if (inpCircleRadius) {
    inpCircleRadius.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyExactCircleRadius();
      }
    });
  }

  // Undo last drafted vertex buttons (Create & Reshape)
  const btnUndoDraftPt = document.getElementById('btn-undo-draft-pt');
  const btnUndoReshapePt = document.getElementById('btn-undo-reshape-pt');
  if (btnUndoDraftPt) btnUndoDraftPt.addEventListener('click', undoLastDraftPoint);
  if (btnUndoReshapePt) btnUndoReshapePt.addEventListener('click', undoLastDraftPoint);

  document.querySelectorAll('[data-edit-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editTool = btn.getAttribute('data-edit-tool') || 'vertex';
      draftPoints = [];
      hoverPoint = null;
      touchAimPoint = null;
      selectedVertex = null;
      if (typeof resetMapGestureState === 'function') resetMapGestureState({ clearTouchAim: true });
      syncMapToolbarUI();
      renderMapPage();
    });
  });

  document.getElementById('btn-clear-selection').addEventListener('click', () => {
    lineExtendTarget = null;
    clearAllMapSelection();
    syncMapToolbarUI();
    renderMapPage();
  });

  document.getElementById('btn-multi-select').addEventListener('click', () => {
    multiSelectEnabled = !multiSelectEnabled;
    syncMapToolbarUI();
  });

  document.getElementById('btn-edit-merge-sel').addEventListener('click', mergeSelectedFeaturesInActiveLayer);
  document.getElementById('btn-finish-reshape').addEventListener('click', applyReshapeSketch);
  document.getElementById('btn-cancel-reshape').addEventListener('click', () => {
    draftPoints = [];
    hoverPoint = null;
    touchAimPoint = null;
    syncMapToolbarUI();
    renderMapPage();
  });

  document.getElementById('btn-finish-poly').addEventListener('click', finishDraftPolygon);
  document.getElementById('btn-cancel-poly').addEventListener('click', () => {
    draftPoints = [];
    hoverPoint = null;
    touchAimPoint = null;
    syncMapToolbarUI();
    renderMapPage();
  });

  document.getElementById('btn-snap').addEventListener('click', () => {
    snapEnabled = !snapEnabled;
    document.getElementById('btn-snap').classList.toggle('active', snapEnabled);
    renderMapPage();
  });

  // Quick Search & Coordinate Go-To
  function zoomMapToBounds(projData, bounds) {
    if (!bounds || !isFinite(bounds.minLon) || !isFinite(bounds.maxLon)) return;
    const proj = getEditorProjection(projData);
    const x1 = proj.px(bounds.minLon);
    const x2 = proj.px(bounds.maxLon);
    const y1 = proj.py(bounds.maxLat);
    const y2 = proj.py(bounds.minLat);
    const bw = Math.max(1e-4, Math.abs(x2 - x1));
    const bh = Math.max(1e-4, Math.abs(y2 - y1));
    const fitMax = typeof getFitMaxMapK === 'function' ? getFitMaxMapK(projData) : 45;
    const k = Math.max(0.5, Math.min(fitMax, Math.min(680 / bw, 520 / bh)));
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    mapView = { tx: 450 - cx * k, ty: 360 - cy * k, k };
    renderMapPage();
  }

  function updateSearchPinFooter() {
    const row = document.getElementById('map-search-pin-row');
    const lbl = document.getElementById('map-search-pin-lbl');
    if (!row || !lbl) return;
    if (searchTargetPin) {
      row.classList.remove('hidden');
      lbl.textContent = `Pin: ${searchTargetPin.label}`;
    } else {
      row.classList.add('hidden');
    }
  }

  function renderSearchResults() {
    const q = (document.getElementById('map-search-input').value || '').trim();
    const box = document.getElementById('map-search-results');
    if (!q) {
      box.innerHTML = 'Search sheet code (e.g. 52441, 5244 I), province, or DD / DMS / UTM coordinates';
      return;
    }
    const projData = currentProject();
    const coordHit = window.TGISField.parseCoordinateQuery(q, store.utmZone);
    const featHits = window.TGISField.searchProjectFeatures(projData, q, 25);

    let html = '';
    if (coordHit) {
      html += `
        <button type="button" class="search-hit-item coord-hit" data-goto-coord="1">
          <div style="min-width:0;">
            <div style="font-weight:700;color:var(--accent);font-size:12.5px;">Go to ${escapeXml(coordHit.format)}</div>
            <div class="tabular-stat" style="font-size:11.5px;color:var(--fg-secondary);">${coordHit.lat.toFixed(6)}, ${coordHit.lon.toFixed(6)}</div>
          </div>
          <span class="badge" style="background:var(--accent);color:#fff;">Pin</span>
        </button>
      `;
    }
    if (featHits.length) {
      html += featHits.map((h, idx) => `
        <button type="button" class="search-hit-item" data-search-hit="${idx}">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:650;color:var(--fg-main);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(h.label)}</div>
            <div style="font-size:11px;color:var(--fg-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(h.matchedField)}: ${escapeXml(h.matchedValue)}</div>
          </div>
          <span class="badge" style="flex-shrink:0;max-width:96px;overflow:hidden;text-overflow:ellipsis;">${escapeXml(h.layerName)}</span>
        </button>
      `).join('');
    }
    if (!html) {
      html = `<div style="padding:8px;text-align:center;color:var(--fg-muted);">No results for "${escapeXml(q)}"</div>`;
    }
    box.innerHTML = html;

    const coordBtn = box.querySelector('[data-goto-coord]');
    if (coordBtn && coordHit) {
      coordBtn.addEventListener('click', () => {
        searchTargetPin = { lon: coordHit.lon, lat: coordHit.lat, label: coordHit.label };
        updateSearchPinFooter();
        zoomMapToBounds(projData, {
          minLon: coordHit.lon - 0.04,
          maxLon: coordHit.lon + 0.04,
          minLat: coordHit.lat - 0.04,
          maxLat: coordHit.lat + 0.04
        });
        showStatus(`Pinned ${coordHit.label}`, false);
      });
    }

    box.querySelectorAll('[data-search-hit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hit = featHits[Number(btn.getAttribute('data-search-hit'))];
        if (!hit) return;
        const lyr = projData.layers.find((l) => l.id === hit.layerId);
        if (lyr && lyr.visible === false) lyr.visible = true;
        projData.activeLayerId = hit.layerId;
        setSingleSelection(hit.layerId, hit.uid);
        searchTargetPin = { lon: hit.centroid[0], lat: hit.centroid[1], label: `${hit.label} (${hit.layerName})` };
        updateSearchPinFooter();
        const pad = Math.max(0.02, (hit.bounds.maxLon - hit.bounds.minLon) * 0.25);
        zoomMapToBounds(projData, {
          minLon: hit.bounds.minLon - pad,
          maxLon: hit.bounds.maxLon + pad,
          minLat: hit.bounds.minLat - pad,
          maxLat: hit.bounds.maxLat + pad
        });
        saveStore();
        syncMapToolbarUI();
        showStatus(`Found "${hit.label}" in ${hit.layerName}`, false);
      });
    });
  }

  document.getElementById('btn-toggle-search').addEventListener('click', () => {
    const panel = document.getElementById('map-search-panel');
    const open = panel.classList.toggle('hidden') === false;
    document.getElementById('btn-toggle-search').classList.toggle('active', open);
    if (open) {
      updateSearchPinFooter();
      document.getElementById('map-search-input').focus();
    }
  });
  document.getElementById('map-search-input').addEventListener('input', renderSearchResults);
  document.getElementById('map-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const firstBtn = document.querySelector('#map-search-results button');
      if (firstBtn) firstBtn.click();
    } else if (e.key === 'Escape') {
      document.getElementById('map-search-panel').classList.add('hidden');
      document.getElementById('btn-toggle-search').classList.remove('active');
    }
  });
  document.getElementById('btn-map-search-clear').addEventListener('click', () => {
    document.getElementById('map-search-input').value = '';
    renderSearchResults();
    document.getElementById('map-search-input').focus();
  });
  document.getElementById('btn-clear-search-pin').addEventListener('click', () => {
    searchTargetPin = null;
    updateSearchPinFooter();
    renderMapHandlesOnly(currentProject(), activeLayer(currentProject()), getEditorProjection(currentProject()));
  });

  // Interactive Measure Tool (Distance / Azimuth / Area)
  updateMeasureBarUI = function () {
    document.getElementById('btn-toggle-measure').classList.toggle('active', measureActive);
    document.getElementById('map-measure-bar').classList.toggle('hidden', !measureActive);
    document.querySelectorAll('[data-measure-mode]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-measure-mode') === measureMode);
    });
    const out = document.getElementById('measure-readout');
    if (!measurePoints.length) {
      out.textContent = measureMode === 'area' ? 'Tap 3+ points on map to measure area' : 'Tap 2+ points on map to measure distance';
      return;
    }
    const m = window.TGISField.computeMeasureMetrics(measurePoints, measureMode);
    if (measureMode === 'area') {
      if (measurePoints.length < 3) {
        out.textContent = `${measurePoints.length} pt(s) — tap ${3 - measurePoints.length} more for area`;
      } else {
        out.textContent = `${m.areaSqKm.toFixed(3)} km² · ${m.thaiAreaText} (Perimeter ${m.perimeterKm.toFixed(2)} km)`;
      }
    } else {
      if (measurePoints.length < 2) {
        out.textContent = '1 pt — tap next point';
      } else {
        const distStr = m.totalMeters < 1000 ? `${Math.round(m.totalMeters)} m` : `${m.totalKm.toFixed(2)} km`;
        out.textContent = `${distStr} · ${m.totalNm.toFixed(2)} NM · Az ${m.lastAzimuthDeg.toFixed(1)}° ${m.lastCompass}`;
      }
    }
  };

  document.getElementById('btn-toggle-measure').addEventListener('click', () => {
    measureActive = !measureActive;
    if (!measureActive) measurePoints = [];
    updateMeasureBarUI();
    renderMapHandlesOnly(currentProject(), activeLayer(currentProject()), getEditorProjection(currentProject()));
  });
  document.querySelectorAll('[data-measure-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      measureMode = btn.getAttribute('data-measure-mode') || 'distance';
      updateMeasureBarUI();
      renderMapHandlesOnly(currentProject(), activeLayer(currentProject()), getEditorProjection(currentProject()));
    });
  });
  document.getElementById('btn-measure-undo').addEventListener('click', () => {
    if (measurePoints.length) measurePoints.pop();
    updateMeasureBarUI();
    renderMapHandlesOnly(currentProject(), activeLayer(currentProject()), getEditorProjection(currentProject()));
  });
  document.getElementById('btn-measure-clear').addEventListener('click', () => {
    measurePoints = [];
    updateMeasureBarUI();
    renderMapHandlesOnly(currentProject(), activeLayer(currentProject()), getEditorProjection(currentProject()));
  });
  document.getElementById('btn-measure-close').addEventListener('click', () => {
    measureActive = false;
    measurePoints = [];
    updateMeasureBarUI();
    renderMapHandlesOnly(currentProject(), activeLayer(currentProject()), getEditorProjection(currentProject()));
  });

  document.getElementById('btn-undo').addEventListener('click', () => {
    // While actively sketching a line/polygon/circle/reshape, Undo removes ONLY the last drafted point
    if (
      store.activePage === 'map' &&
      draftPoints.length > 0 &&
      ((mapMode === 'create' && drawShape !== 'copy') || (mapMode === 'edit' && editTool === 'reshape'))
    ) {
      undoLastDraftPoint();
      return;
    }

    const proj = currentProject();
    let idx = -1;
    for (let i = undoStack.length - 1; i >= 0; i--) {
      if (undoStack[i] && undoStack[i].projectId === proj.id) {
        idx = i;
        break;
      }
    }
    if (idx < 0) {
      showStatus('Nothing to undo in this project.', true);
      return;
    }
    const entry = undoStack.splice(idx, 1)[0];
    if (entry.kind === 'layout') {
      proj.layoutElements = entry.layoutElements || proj.layoutElements;
    } else if (entry.kind === 'layout-view') {
      proj.reportMapView = entry.reportMapView || proj.reportMapView;
    } else if (entry.kind === 'layer-edit') {
      const restored = JSON.parse(entry.layerJson);
      const li = proj.layers.findIndex((l) => l.id === entry.layerId);
      if (li >= 0) {
        // Preserve latest cloud sync metadata & localGpkgSource so Undo after Save never reverts updatedAt
        const curLyr = proj.layers[li];
        if (curLyr && curLyr.cloud) restored.cloud = { ...curLyr.cloud };
        if (curLyr && curLyr.localGpkgSource) restored.localGpkgSource = { ...curLyr.localGpkgSource };
        proj.layers[li] = restored;
      } else {
        proj.layers.unshift(restored);
      }
      invalidateLayerSpatialIndex(restored);
    } else if (entry.kind === 'layer-add') {
      proj.layers = proj.layers.filter((l) => l.id !== entry.layerId);
      proj.activeLayerId = entry.prevActiveLayerId || (proj.layers[0] ? proj.layers[0].id : null);
    } else if (entry.kind === 'layer-del') {
      const insertAt = Math.max(0, Math.min(proj.layers.length, entry.index));
      proj.layers.splice(insertAt, 0, entry.layer);
      proj.activeLayerId = entry.prevActiveLayerId || entry.layer.id;
    } else if (entry.kind === 'layer-swap') {
      if (proj.layers[entry.i] && proj.layers[entry.j]) {
        [proj.layers[entry.i], proj.layers[entry.j]] = [proj.layers[entry.j], proj.layers[entry.i]];
      }
    } else if (entry.kind === 'layer-meta' && Array.isArray(entry.order)) {
      const byId = new Map((proj.layers || []).map((l) => [l.id, l]));
      const restored = [];
      entry.order.forEach((item) => {
        const lyr = byId.get(item.id);
        if (lyr) {
          lyr.group = item.group || '';
          restored.push(lyr);
          byId.delete(item.id);
        }
      });
      byId.forEach((lyr) => restored.push(lyr));
      proj.layers = restored;
      proj.layerGroups = Array.isArray(entry.layerGroups) ? [...entry.layerGroups] : [];
      proj.groupStates = entry.groupStates ? JSON.parse(JSON.stringify(entry.groupStates)) : {};
      if (entry.activeLayerId !== undefined) proj.activeLayerId = entry.activeLayerId;
    } else if (entry.kind === 'group-del' && Array.isArray(entry.removed)) {
      const sorted = [...entry.removed].sort((a, b) => a.index - b.index);
      sorted.forEach((item) => {
        if (!item || !item.layer) return;
        const insertAt = Math.max(0, Math.min(proj.layers.length, item.index));
        proj.layers.splice(insertAt, 0, item.layer);
      });
      proj.layerGroups = Array.isArray(entry.layerGroups) ? [...entry.layerGroups] : [];
      proj.groupStates = entry.groupStates ? JSON.parse(JSON.stringify(entry.groupStates)) : {};
      if (entry.prevActiveLayerId !== undefined) proj.activeLayerId = entry.prevActiveLayerId;
    } else if (entry.kind === 'layer-batch-add' && Array.isArray(entry.layerIds)) {
      const dropIds = new Set(entry.layerIds);
      proj.layers = (proj.layers || []).filter((l) => !dropIds.has(l.id));
      if (Array.isArray(entry.prevLayerGroups)) proj.layerGroups = [...entry.prevLayerGroups];
      proj.activeLayerId = entry.prevActiveLayerId || (proj.layers[0] ? proj.layers[0].id : null);
    } else if (entry.kind === 'feature-edit' && entry.layerId && entry.uid && entry.featureJson) {
      const lyr = (proj.layers || []).find((l) => l.id === entry.layerId);
      if (lyr && Array.isArray(lyr.features)) {
        const fi = lyr.features.findIndex((f) => f && f.properties && f.properties.uid === entry.uid);
        const restoredFeat = JSON.parse(entry.featureJson);
        if (fi >= 0) lyr.features[fi] = restoredFeat;
        else lyr.features.push(restoredFeat);
        invalidateLayerSpatialIndex(lyr);
      }
    } else if (entry.kind === 'full' && entry.dataJson) {
      const snap = JSON.parse(entry.dataJson);
      proj.layers = snap.layers || [];
      proj.layoutElements = snap.layoutElements || proj.layoutElements;
    }
    selectedFeatureRef = null;
    selectedVertex = null;
    draftPoints = [];
    saveStore();
    if (store.activePage === 'map') {
      renderMapPage();
      layoutDirty = true;
    } else {
      renderLayoutPage();
    }
    showStatus('Undid last action', false);
  });

  const btnRepUndo = document.getElementById('btn-rep-undo');
  if (btnRepUndo) {
    btnRepUndo.addEventListener('click', () => {
      const mainUndo = document.getElementById('btn-undo');
      if (mainUndo) mainUndo.click();
    });
  }

  // Global Ctrl+Z / Cmd+Z Undo + Map Drafting shortcuts (Backspace, Enter, Escape)
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    const tag = (el && el.tagName) ? el.tagName.toLowerCase() : '';
    const inpType = tag === 'input' ? String(el.type || 'text').toLowerCase() : '';
    const isTextEditing = tag === 'textarea' || (el && el.isContentEditable) ||
      (tag === 'input' && /^(text|search|number|email|url|password|tel)$/.test(inpType));
    if (isTextEditing) return;
    const openModal = document.querySelector('.attr-modal-backdrop:not(.hidden), .modal-backdrop:not(.hidden)');
    if (openModal) return;

    const isUndoKey = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey &&
      (e.code === 'KeyZ' || (e.key && e.key.toLowerCase() === 'z'));
    if (isUndoKey) {
      e.preventDefault();
      const undoBtn = document.getElementById('btn-undo');
      if (undoBtn) undoBtn.click();
      return;
    }

    if (store.activePage === 'map' && draftPoints.length > 0) {
      const isCreateDraft = mapMode === 'create' && drawShape !== 'copy';
      const isReshapeDraft = mapMode === 'edit' && editTool === 'reshape';
      if (isCreateDraft || isReshapeDraft) {
        if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          undoLastDraftPoint();
          return;
        }
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          if (isReshapeDraft) applyReshapeSketch();
          else finishDraftPolygon();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          draftPoints = [];
          hoverPoint = null;
          touchAimPoint = null;
          if (typeof resetMapGestureState === 'function') resetMapGestureState({ clearTouchAim: true });
          syncMapToolbarUI();
          renderMapPage();
          showStatus('Draft cancelled', false);
          return;
        }
      }
    }
  });

  document.getElementById('btn-zoom-in').addEventListener('click', () => zoomMapAround(450, 360, 1.35));
  document.getElementById('btn-zoom-out').addEventListener('click', () => zoomMapAround(450, 360, 1 / 1.35));
  document.getElementById('btn-zoom-fit').addEventListener('click', () => {
    const proj = currentProject();
    const vis = (proj.layers || []).filter((l) => l.visible !== false && liveFeatures(l).length > 0);
    if (vis.length) {
      zoomToLayers(proj, vis);
    } else {
      mapView = { tx: 60, ty: 50, k: 1 };
      renderMapPage();
    }
  });

  // Symbology & Labels Controls
  document.getElementById('layer-sym-mode').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.mode = e.target.value;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  document.getElementById('single-fill-color').addEventListener('input', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.single.fillColor = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('single-fill-opacity').addEventListener('input', (e) => {
    const lyr = activeLayer();
    const v = Number(e.target.value);
    if (lyr && !Number.isNaN(v)) {
      lyr.symbology.single.fillOpacity = Math.max(0, Math.min(1, v));
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    }
  });

  document.getElementById('single-stroke-color').addEventListener('input', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.single.strokeColor = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('single-stroke-width').addEventListener('input', (e) => {
    const lyr = activeLayer();
    const v = Number(e.target.value);
    if (lyr && !Number.isNaN(v) && v >= 0) {
      lyr.symbology.single.strokeWidth = v;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    }
  });

  document.getElementById('single-stroke-dash').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.single.strokeDash = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  const singleLineCasingEl = document.getElementById('single-line-casing');
  if (singleLineCasingEl) {
    singleLineCasingEl.addEventListener('change', (e) => {
      const lyr = activeLayer();
      if (!lyr) return;
      lyr.symbology.single.lineCasing = Boolean(e.target.checked);
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    });
  }
  const singleCasingColorEl = document.getElementById('single-casing-color');
  if (singleCasingColorEl) {
    singleCasingColorEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      if (!lyr) return;
      lyr.symbology.single.lineCasingColor = e.target.value;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    });
  }
  const singleCasingWidthEl = document.getElementById('single-casing-width');
  if (singleCasingWidthEl) {
    singleCasingWidthEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      const v = Number(e.target.value);
      if (lyr && !Number.isNaN(v) && v >= 0 && v <= 12) {
        lyr.symbology.single.lineCasingWidth = v;
        saveStore();
        renderMapVisualsOnly();
        markLayoutDirty();
      }
    });
  }

  document.getElementById('single-point-shape').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.single.pointShape = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('single-point-size').addEventListener('input', (e) => {
    const lyr = activeLayer();
    const v = Number(e.target.value);
    if (lyr && !Number.isNaN(v) && v >= 2 && v <= 30) {
      lyr.symbology.single.pointSize = v;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    }
  });

  const singlePointRotEl = document.getElementById('single-point-rotation');
  if (singlePointRotEl) {
    singlePointRotEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      const v = Number(e.target.value);
      if (lyr && !Number.isNaN(v)) {
        lyr.symbology.single.pointRotation = ((v % 360) + 360) % 360;
        saveStore();
        renderMapVisualsOnly();
        markLayoutDirty();
      }
    });
  }

  document.getElementById('cat-field-select').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.categorized.field = e.target.value;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  document.getElementById('cat-stroke-width').addEventListener('input', (e) => {
    const lyr = activeLayer();
    const v = Number(e.target.value);
    if (lyr && !Number.isNaN(v) && v >= 0) {
      lyr.symbology.categorized.strokeWidth = v;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    }
  });

  document.getElementById('cat-stroke-dash').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.symbology.categorized.strokeDash = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  const catLineCasingEl = document.getElementById('cat-line-casing');
  if (catLineCasingEl) {
    catLineCasingEl.addEventListener('change', (e) => {
      const lyr = activeLayer();
      if (!lyr) return;
      lyr.symbology.categorized.lineCasing = Boolean(e.target.checked);
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    });
  }
  const catCasingColorEl = document.getElementById('cat-casing-color');
  if (catCasingColorEl) {
    catCasingColorEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      if (!lyr) return;
      lyr.symbology.categorized.lineCasingColor = e.target.value;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    });
  }
  const catCasingWidthEl = document.getElementById('cat-casing-width');
  if (catCasingWidthEl) {
    catCasingWidthEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      const v = Number(e.target.value);
      if (lyr && !Number.isNaN(v) && v >= 0 && v <= 12) {
        lyr.symbology.categorized.lineCasingWidth = v;
        saveStore();
        renderMapVisualsOnly();
        markLayoutDirty();
      }
    });
  }
  const catPointShapeEl = document.getElementById('cat-point-shape');
  if (catPointShapeEl) {
    catPointShapeEl.addEventListener('change', (e) => {
      const lyr = activeLayer();
      if (!lyr) return;
      lyr.symbology.categorized.pointShape = e.target.value;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    });
  }
  const catPointSizeEl = document.getElementById('cat-point-size');
  if (catPointSizeEl) {
    catPointSizeEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      const v = Number(e.target.value);
      if (lyr && !Number.isNaN(v) && v >= 2 && v <= 30) {
        lyr.symbology.categorized.pointSize = v;
        saveStore();
        renderMapVisualsOnly();
        markLayoutDirty();
      }
    });
  }
  const catPointRotEl = document.getElementById('cat-point-rotation');
  if (catPointRotEl) {
    catPointRotEl.addEventListener('input', (e) => {
      const lyr = activeLayer();
      const v = Number(e.target.value);
      if (lyr && !Number.isNaN(v)) {
        lyr.symbology.categorized.pointRotation = ((v % 360) + 360) % 360;
        saveStore();
        renderMapVisualsOnly();
        markLayoutDirty();
      }
    });
  }

  // Visual SVG Icon Pickers for Point Shapes (12) & Line Styles (6)
  const POINT_SHAPE_PICKER_ITEMS = [
    { val: 'circle', tip: 'Circle', svg: '<circle cx="10" cy="10" r="6" fill="currentColor"/>' },
    { val: 'square', tip: 'Square', svg: '<rect x="4.5" y="4.5" width="11" height="11" rx="1" fill="currentColor"/>' },
    { val: 'triangle', tip: 'Triangle Up', svg: '<polygon points="10,3.2 16.5,15.8 3.5,15.8" fill="currentColor"/>' },
    { val: 'triangle_down', tip: 'Triangle Down', svg: '<polygon points="10,16.8 16.5,4.2 3.5,4.2" fill="currentColor"/>' },
    { val: 'diamond', tip: 'Diamond', svg: '<polygon points="10,3 16.5,10 10,17 3.5,10" fill="currentColor"/>' },
    { val: 'star', tip: 'Star', svg: '<polygon points="10,2.5 12.1,7.3 17.3,7.7 13.3,11.1 14.5,16.2 10,13.4 5.5,16.2 6.7,11.1 2.7,7.7 7.9,7.3" fill="currentColor"/>' },
    { val: 'pentagon', tip: 'Pentagon', svg: '<polygon points="10,3 16.6,7.8 14.1,15.6 5.9,15.6 3.4,7.8" fill="currentColor"/>' },
    { val: 'hexagon', tip: 'Hexagon', svg: '<polygon points="10,3 16,6.5 16,13.5 10,17 4,13.5 4,6.5" fill="currentColor"/>' },
    { val: 'plus', tip: 'Plus', svg: '<path d="M8,3.5 h4 v4.5 h4.5 v4 h-4.5 v4.5 h-4 v-4.5 h-4.5 v-4 h4.5 z" fill="currentColor"/>' },
    { val: 'x', tip: 'X-Mark', svg: '<path d="M5.2,3.4 L10,8.2 L14.8,3.4 L16.6,5.2 L11.8,10 L16.6,14.8 L14.8,16.6 L10,11.8 L5.2,16.6 L3.4,14.8 L8.2,10 L3.4,5.2 Z" fill="currentColor"/>' },
    { val: 'pin', tip: 'Map Pin', svg: '<path d="M10,2.4 C6.7,2.4 4.2,4.9 4.2,8.1 C4.2,12.2 10,17.8 10,17.8 C10,17.8 15.8,12.2 15.8,8.1 C15.8,4.9 13.3,2.4 10,2.4 Z M10,10.2 C8.8,10.2 7.8,9.2 7.8,8 C7.8,6.8 8.8,5.8 10,5.8 C11.2,5.8 12.2,6.8 12.2,8 C12.2,9.2 11.2,10.2 10,10.2 Z" fill="currentColor"/>' },
    { val: 'ring', tip: 'Ring / Target', svg: '<circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="2.1"/><circle cx="10" cy="10" r="2.2" fill="currentColor"/>' }
  ];

  const LINE_STYLE_PICKER_ITEMS = [
    { val: 'solid', tip: 'Solid', svg: '<line x1="2" y1="6" x2="42" y2="6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>' },
    { val: 'dashed', tip: 'Dashed', svg: '<line x1="2" y1="6" x2="42" y2="6" stroke="currentColor" stroke-width="2.4" stroke-dasharray="7 4.5" stroke-linecap="round"/>' },
    { val: 'dotted', tip: 'Dotted', svg: '<line x1="3" y1="6" x2="41" y2="6" stroke="currentColor" stroke-width="2.6" stroke-dasharray="1.4 5.2" stroke-linecap="round"/>' },
    { val: 'dashdot', tip: 'Dash-Dot', svg: '<line x1="2" y1="6" x2="42" y2="6" stroke="currentColor" stroke-width="2.4" stroke-dasharray="9 3.8 1.5 3.8" stroke-linecap="round"/>' },
    { val: 'longdash', tip: 'Long Dash', svg: '<line x1="2" y1="6" x2="42" y2="6" stroke="currentColor" stroke-width="2.4" stroke-dasharray="14 5" stroke-linecap="round"/>' },
    { val: 'double', tip: 'Double Line', svg: '<line x1="2" y1="3.5" x2="42" y2="3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><line x1="2" y1="8.5" x2="42" y2="8.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' }
  ];

  function initSymVisualPickers() {
    document.querySelectorAll('[data-shape-picker]').forEach((grid) => {
      const targetId = grid.getAttribute('data-shape-picker');
      grid.innerHTML = POINT_SHAPE_PICKER_ITEMS.map((item) => `
        <button type="button" class="sym-swatch-btn" data-sym-val="${item.val}" title="${item.tip}" aria-label="${item.tip}" aria-pressed="false">
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">${item.svg}</svg>
        </button>
      `).join('');
      grid.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest('[data-sym-val]');
        if (!btn) return;
        const sel = document.getElementById(targetId);
        if (!sel) return;
        sel.value = btn.getAttribute('data-sym-val');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        syncSymVisualPickers();
      });
    });

    document.querySelectorAll('[data-line-picker]').forEach((grid) => {
      const targetId = grid.getAttribute('data-line-picker');
      grid.innerHTML = LINE_STYLE_PICKER_ITEMS.map((item) => `
        <button type="button" class="sym-swatch-btn" data-sym-val="${item.val}" title="${item.tip}" aria-label="${item.tip}" aria-pressed="false">
          <svg width="44" height="12" viewBox="0 0 44 12" aria-hidden="true">${item.svg}</svg>
        </button>
      `).join('');
      grid.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest('[data-sym-val]');
        if (!btn) return;
        const sel = document.getElementById(targetId);
        if (!sel) return;
        sel.value = btn.getAttribute('data-sym-val');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        syncSymVisualPickers();
      });
    });
  }

  window.syncSymVisualPickers = function syncSymVisualPickers() {
    document.querySelectorAll('[data-shape-picker], [data-line-picker]').forEach((grid) => {
      const targetId = grid.getAttribute('data-shape-picker') || grid.getAttribute('data-line-picker');
      const sel = document.getElementById(targetId);
      const curVal = sel ? sel.value : '';
      grid.querySelectorAll('[data-sym-val]').forEach((btn) => {
        const on = btn.getAttribute('data-sym-val') === curVal;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', String(on));
      });
    });
  };

  initSymVisualPickers();
  window.syncSymVisualPickers();

  document.getElementById('btn-classify-values').addEventListener('click', () => {
    const proj = currentProject();
    const lyr = activeLayer(proj);
    if (!lyr) return;
    const field = lyr.symbology.categorized.field;
    if (!field) {
      showStatus('Select a category field before classifying.', true);
      return;
    }
    const count = classifyLayerValues(lyr, field, true);
    if (lyr.symbology.categorized.categories[0]) {
      proj.activeCategoryValue = lyr.symbology.categorized.categories[0].value;
    }
    saveStore();
    renderMapPage();
    markLayoutDirty();
    showStatus(`Classified ${count} unique categories from "${field}"`, false);
  });

  document.getElementById('btn-add-category').addEventListener('click', () => {
    const proj = currentProject();
    const lyr = activeLayer(proj);
    if (!lyr) return;
    const cats = lyr.symbology.categorized.categories;
    const val = `cat_${cats.length + 1}`;
    cats.push({
      value: val,
      label: `Category ${cats.length + 1}`,
      visible: true,
      fillColor: CATEGORY_PALETTE[cats.length % CATEGORY_PALETTE.length],
      fillOpacity: 0.68,
      strokeColor: '#0f172a'
    });
    proj.activeCategoryValue = val;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  // Labels Listeners
  document.getElementById('lbl-enabled-chk').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.labels.enabled = e.target.checked;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('lbl-field-select').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.labels.field = e.target.value;
    if (e.target.value) lyr.labels.enabled = true;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  document.getElementById('lbl-size-input').addEventListener('input', (e) => {
    const lyr = activeLayer();
    const v = Number(e.target.value);
    if (lyr && !Number.isNaN(v) && v >= 6) {
      lyr.labels.fontSize = v;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    }
  });

  document.getElementById('lbl-color-input').addEventListener('input', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.labels.color = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('lbl-halo-color').addEventListener('input', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.labels.haloColor = e.target.value;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('lbl-halo-width').addEventListener('input', (e) => {
    const lyr = activeLayer();
    const v = Number(e.target.value);
    if (lyr && !Number.isNaN(v) && v >= 0) {
      lyr.labels.haloWidth = v;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    }
  });

  document.getElementById('lbl-bold-chk').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.labels.bold = e.target.checked;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  document.getElementById('lbl-autohide-chk').addEventListener('change', (e) => {
    const lyr = activeLayer();
    if (!lyr) return;
    lyr.labels.autoHide = e.target.checked;
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
  });

  // Extended Per-Layer Label Properties Listeners
  const bindLblProp = (id, eventName, applyFn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener(eventName, (e) => {
      const lyr = activeLayer();
      if (!lyr) return;
      lyr.labels = lyr.labels || {};
      if (applyFn(lyr.labels, e.target) === false) return;
      saveStore();
      renderMapVisualsOnly();
      markLayoutDirty();
    });
  };
  bindLblProp('lbl-prefix-input', 'input', (lbl, el) => { lbl.prefix = el.value; });
  bindLblProp('lbl-suffix-input', 'input', (lbl, el) => { lbl.suffix = el.value; });
  bindLblProp('lbl-font-select', 'change', (lbl, el) => { lbl.fontFamily = el.value; });
  bindLblProp('lbl-opacity-input', 'input', (lbl, el) => {
    const pct = Math.max(10, Math.min(100, Number(el.value) || 100));
    lbl.opacity = +(pct / 100).toFixed(2);
    const vEl = document.getElementById('lbl-opacity-val');
    if (vEl) vEl.textContent = String(pct);
  });
  bindLblProp('lbl-italic-chk', 'change', (lbl, el) => { lbl.italic = el.checked; });
  bindLblProp('lbl-upper-chk', 'change', (lbl, el) => { lbl.uppercase = el.checked; });
  bindLblProp('lbl-bg-enabled-chk', 'change', (lbl, el) => { lbl.bgEnabled = el.checked; });
  bindLblProp('lbl-bg-color', 'input', (lbl, el) => { lbl.bgColor = el.value; });
  bindLblProp('lbl-bg-border', 'input', (lbl, el) => { lbl.bgBorderColor = el.value; });
  bindLblProp('lbl-bg-opacity', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v) || v < 0.05 || v > 1) return false;
    lbl.bgOpacity = v;
  });
  bindLblProp('lbl-bg-padding', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v) || v < 0) return false;
    lbl.bgPadding = v;
  });
  bindLblProp('lbl-bg-radius', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v) || v < 0) return false;
    lbl.bgRadius = v;
  });
  bindLblProp('lbl-offset-x', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v)) return false;
    lbl.offsetX = v;
  });
  bindLblProp('lbl-offset-y', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v)) return false;
    lbl.offsetY = v;
  });
  bindLblProp('lbl-rotation', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v)) return false;
    lbl.rotation = v;
  });
  bindLblProp('lbl-align-select', 'change', (lbl, el) => { lbl.align = el.value; });
  bindLblProp('lbl-minzoom', 'input', (lbl, el) => {
    const v = Number(el.value);
    if (!Number.isFinite(v) || v < 0) return false;
    lbl.minZoom = v;
  });
  bindLblProp('lbl-overlap-chk', 'change', (lbl, el) => { lbl.avoidOverlap = el.checked; });

  const resetStyleBtn = document.getElementById('btn-reset-label-style');
  if (resetStyleBtn) {
    resetStyleBtn.addEventListener('click', () => {
      const lyr = activeLayer();
      if (!lyr) return;
      const keepEnabled = Boolean(lyr.labels && lyr.labels.enabled);
      const keepField = (lyr.labels && lyr.labels.field) || '';
      lyr.labels = {
        enabled: keepEnabled,
        field: keepField,
        fontFamily: "'Inter', 'Sarabun', sans-serif",
        fontSize: 13,
        color: '#0f172a',
        haloColor: '#ffffff',
        haloWidth: 2.5,
        bold: true,
        italic: false,
        uppercase: false,
        opacity: 1,
        prefix: '',
        suffix: '',
        bgEnabled: false,
        bgColor: '#ffffff',
        bgBorderColor: '#cbd5e1',
        bgOpacity: 0.88,
        bgPadding: 4,
        bgRadius: 4,
        rotation: 0,
        offsetX: 0,
        offsetY: 0,
        align: 'center',
        minZoom: 0,
        autoHide: true,
        avoidOverlap: false
      };
      saveStore();
      renderMapPage();
      markLayoutDirty();
      showStatus(`Reset label style for "${lyr.name}"`, false);
    });
  }

  const resetPosBtn = document.getElementById('btn-reset-label-pos');
  if (resetPosBtn) {
    resetPosBtn.addEventListener('click', () => {
      const proj = currentProject();
      const lyr = activeLayer(proj);
      if (!lyr) return;
      pushUndo({ kind: 'layer-edit', layer: lyr });
      let count = 0;
      liveFeatures(lyr).forEach((f) => {
        if (f.properties && (f.properties._lbl_lon !== undefined || f.properties._lbl_lat !== undefined || f.properties._lbl_dx !== undefined)) {
          delete f.properties._lbl_lon;
          delete f.properties._lbl_lat;
          delete f.properties._lbl_dx;
          delete f.properties._lbl_dy;
          count++;
        }
      });
      saveStore();
      renderMapPage();
      markLayoutDirty();
      showStatus(`Reset position for ${count} labels.`, false);
    });
  }

  // Add New Attribute to Selected Feature
  document.getElementById('btn-add-prop').addEventListener('click', () => {
    const proj = currentProject();
    if (!selectedFeatureRef) return;
    const selLyr = proj.layers.find((l) => l.id === selectedFeatureRef.layerId);
    const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
    if (!selFeat) return;

    const kInp = document.getElementById('new-prop-key');
    const vInp = document.getElementById('new-prop-val');
    const key = kInp.value.trim();
    if (!key) {
      showStatus('Enter a field name first.', true);
      return;
    }
    pushUndo({ kind: 'layer-edit', layer: selLyr });
    selFeat.properties[key] = vInp.value;
    selFeat.properties.updated = new Date().toISOString();
    kInp.value = '';
    vInp.value = '';
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  // Delete Selected Vertex / Feature
  function deleteSelectedVertex() {
    const proj = currentProject();
    if (!selectedFeatureRef || !selectedVertex) {
      showStatus('Switch to Edit → Vertex and tap a red vertex node first.', true);
      return;
    }
    const selLyr = proj.layers.find((l) => l.id === selectedFeatureRef.layerId);
    const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
    if (!selFeat || !selFeat.geometry) return;

    const [pi, ri, vi] = selectedVertex;
    const gKind = window.TGISGeo.geomKindOf(selFeat.geometry);
    if (gKind === 'point') {
      const pts = selFeat.geometry.type === 'Point' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
      if (pts.length <= 1) {
        showStatus('Use "Delete Feature" to remove a single-point feature.', true);
        return;
      }
      pushUndo({ kind: 'layer-edit', layer: selLyr });
      pts.splice(vi, 1);
    } else if (gKind === 'line') {
      const lines = selFeat.geometry.type === 'LineString' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
      const line = lines[pi];
      if (!line || line.length <= 2) {
        showStatus('A line requires at least 2 vertices.', true);
        return;
      }
      pushUndo({ kind: 'layer-edit', layer: selLyr });
      line.splice(vi, 1);
    } else {
      const polys = selFeat.geometry.type === 'Polygon' ? [selFeat.geometry.coordinates] : selFeat.geometry.coordinates;
      const ring = polys[pi] && polys[pi][ri];
      if (!ring || ring.length <= 4) {
        showStatus('A polygon requires at least 3 vertices.', true);
        return;
      }
      pushUndo({ kind: 'layer-edit', layer: selLyr });
      ring.splice(vi, 1);
      if (vi === 0 || vi === ring.length) ring[ring.length - 1] = [...ring[0]];
    }
    selectedVertex = null;
    selFeat.properties.updated = new Date().toISOString();
    invalidateLayerSpatialIndex(selLyr);
    saveStore();
    syncMapToolbarUI();
    renderMapPage();
    markLayoutDirty();
  }

  document.getElementById('btn-del-vertex').addEventListener('click', deleteSelectedVertex);

  document.getElementById('btn-del-feature').addEventListener('click', () => {
    const proj = currentProject();
    if (!selectedFeatureRef) return;
    const selLyr = proj.layers.find((l) => l.id === selectedFeatureRef.layerId);
    const selFeat = selLyr && liveFeatures(selLyr).find((f) => f.properties && f.properties.uid === selectedFeatureRef.uid);
    if (!selFeat) return;
    pushUndo({ kind: 'layer-edit', layer: selLyr });
    selFeat.properties.deleted = true;
    selFeat.properties.updated = new Date().toISOString();
    selectedFeatureRefs = selectedFeatureRefs.filter((r) => !(r.layerId === selLyr.id && r.uid === selFeat.properties.uid));
    selectedFeatureRef = selectedFeatureRefs.length ? selectedFeatureRefs[selectedFeatureRefs.length - 1] : null;
    selectedVertex = null;
    saveStore();
    syncMapToolbarUI();
    renderMapPage();
    markLayoutDirty();
    showStatus('Deleted selected feature', false);
  });

  // Dynamic Stats Layer Selectors
  document.getElementById('stats-target-layer').addEventListener('change', (e) => {
    const proj = currentProject();
    proj.statsTargetLayerId = e.target.value;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  document.getElementById('stats-ref-layer').addEventListener('change', (e) => {
    const proj = currentProject();
    proj.statsRefLayerId = e.target.value;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  document.getElementById('stats-area-decimals').addEventListener('change', (e) => {
    const proj = currentProject();
    proj.areaDecimals = Math.max(0, Math.min(4, Math.round(Number(e.target.value) || 0)));
    cachedLayoutVars = null;
    saveStore();
    renderMapPage();
    markLayoutDirty();
  });

  // Report Layout Controls
  document.getElementById('btn-rep-mode-map').addEventListener('click', () => {
    reportInteractionMode = 'map';
    activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: '' };
    syncReportModeButtons();
    const p = currentProject();
    renderLayoutElementsOnly(p);
    renderLayoutFrameHandles(p);
    renderLayoutGuides(p);
  });

  document.getElementById('btn-rep-mode-box').addEventListener('click', () => {
    reportInteractionMode = 'box';
    syncReportModeButtons();
    const p = currentProject();
    renderLayoutElementsOnly(p);
    renderLayoutFrameHandles(p);
    renderLayoutGuides(p);
  });

  const guidesBtn = document.getElementById('btn-rep-guides');
  if (guidesBtn) {
    guidesBtn.addEventListener('click', () => {
      showLayoutGuides = !showLayoutGuides;
      guidesBtn.classList.toggle('soft-active', showLayoutGuides);
      if (!showLayoutGuides) activeSnapGuides = { cx: false, cy: false, frameCx: false, badge: '' };
      renderLayoutGuides(currentProject());
    });
  }

  const getFrameCenter = () => {
    const fr = getReportFrame(currentProject());
    return [fr.frameCx, fr.frameCy];
  };

  document.getElementById('btn-rep-zoom-in').addEventListener('click', () => {
    const [cx, cy] = getFrameCenter();
    zoomReportMapAround(currentProject(), cx, cy, 1.25, false);
  });
  document.getElementById('btn-rep-zoom-out').addEventListener('click', () => {
    const [cx, cy] = getFrameCenter();
    zoomReportMapAround(currentProject(), cx, cy, 1 / 1.25, false);
  });

  const fitReport = () => {
    const p = currentProject();
    const vis = (p.layers || []).filter((l) => l.visible !== false && liveFeatures(l).length > 0);
    if (!vis.length) {
      p.reportMapView = { ...(p.reportMapView || {}), zoom: 1, panX: 0, panY: 0 };
    } else {
      const fr = getReportFrame(p);
      const baseProj = getReportBaseProjection(p);
      const vb = computeBoundsForLayers(vis);
      const x1 = baseProj.px(vb.minLon);
      const x2 = baseProj.px(vb.maxLon);
      const y1 = baseProj.py(vb.maxLat);
      const y2 = baseProj.py(vb.minLat);
      const bw = Math.max(10, Math.abs(x2 - x1));
      const bh = Math.max(10, Math.abs(y2 - y1));
      const zoom = Math.min(20, Math.max(0.25, Math.min((fr.frameW * 0.84) / bw, (fr.frameH * 0.84) / bh)));
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      p.reportMapView = {
        ...(p.reportMapView || {}),
        zoom: +zoom.toFixed(3),
        panX: +(-cx * zoom).toFixed(1),
        panY: +(-cy * zoom).toFixed(1)
      };
    }
    saveStore();
    scheduleLayoutMapAndGridRender();
    syncLayoutViewInputs(p);
  };
  const centerReport = () => {
    const p = currentProject();
    p.reportMapView = p.reportMapView || { zoom: 1, panX: 0, panY: 0 };
    p.reportMapView.panX = 0;
    p.reportMapView.panY = 0;
    saveStore();
    scheduleLayoutMapAndGridRender();
    syncLayoutViewInputs(p);
  };

  document.getElementById('btn-rep-fit').addEventListener('click', fitReport);
  document.getElementById('btn-side-rep-fit').addEventListener('click', fitReport);
  document.getElementById('btn-rep-center').addEventListener('click', centerReport);
  document.getElementById('btn-side-rep-center').addEventListener('click', centerReport);

  document.getElementById('rep-zoom-slider').addEventListener('input', (e) => {
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v) && v >= 0.2) {
      p.reportMapView.zoom = v;
      saveStore();
      scheduleLayoutMapAndGridRender();
    }
  });

  document.getElementById('rep-pan-x-input').addEventListener('input', (e) => {
    if (e.target.value === '' || e.target.value === '-') return;
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v)) {
      p.reportMapView.panX = v;
      saveStore();
      scheduleLayoutMapAndGridRender();
    }
  });

  document.getElementById('rep-pan-y-input').addEventListener('input', (e) => {
    if (e.target.value === '' || e.target.value === '-') return;
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v)) {
      p.reportMapView.panY = v;
      saveStore();
      scheduleLayoutMapAndGridRender();
    }
  });

  document.getElementById('page-preset-select').addEventListener('change', (e) => {
    const p = currentProject();
    const preset = e.target.value;
    p.pageConfig.preset = preset;
    if (preset !== 'custom' && PAGE_PRESETS[preset]) {
      p.pageConfig.w = PAGE_PRESETS[preset].w;
      p.pageConfig.h = PAGE_PRESETS[preset].h;
      p.pageConfig.margin = PAGE_PRESETS[preset].margin;
    }
    saveStore();
    renderLayoutPage();
  });

  document.getElementById('page-w-input').addEventListener('input', (e) => {
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v) && v >= 300) {
      p.pageConfig.w = v;
      saveStore();
      scheduleLayoutMapAndGridRender();
    }
  });

  document.getElementById('page-h-input').addEventListener('input', (e) => {
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v) && v >= 300) {
      p.pageConfig.h = v;
      saveStore();
      scheduleLayoutMapAndGridRender();
    }
  });

  document.getElementById('page-margin-input').addEventListener('input', (e) => {
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v) && v >= 16) {
      p.pageConfig.margin = v;
      saveStore();
      scheduleLayoutMapAndGridRender();
    }
  });

  document.getElementById('dms-step-select').addEventListener('change', (e) => {
    const p = currentProject();
    if (e.target.value === 'custom') {
      p.dmsCustomMode = true;
      document.getElementById('custom-dms-box').classList.remove('hidden');
      const parsed = parseDmsSpacingInput(document.getElementById('dms-custom-input').value);
      if (parsed) p.dmsStepDeg = parsed;
    } else {
      p.dmsCustomMode = false;
      document.getElementById('custom-dms-box').classList.add('hidden');
      p.dmsStepDeg = Number(e.target.value) || 0.5;
    }
    saveStore();
    renderLayoutGridTicks(p);
  });

  document.getElementById('dms-custom-input').addEventListener('input', (e) => {
    const p = currentProject();
    p.dmsCustomMode = true;
    p.dmsCustomRaw = e.target.value;
    const parsed = parseDmsSpacingInput(e.target.value);
    if (parsed && parsed >= 0.0005 && parsed <= 90) {
      p.dmsStepDeg = parsed;
      saveStore();
      renderLayoutGridTicks(p);
    }
  });

  document.getElementById('report-date-input').addEventListener('change', (e) => {
    const p = currentProject();
    if (e.target.value) {
      p.reportDate = e.target.value;
      cachedLayoutVars = buildPlaceholderMap(p);
      saveStore();
      renderLayoutElementsOnly(p, cachedLayoutVars);
    }
  });

  document.getElementById('report-fscale-input').addEventListener('input', (e) => {
    const p = currentProject();
    const v = Number(e.target.value);
    if (!Number.isNaN(v) && v >= 0.4) {
      p.reportOptions.fscale = v;
      document.getElementById('report-fscale-val').textContent = v.toFixed(2);
      saveStore();
      scheduleLayoutMapAndGridRender();
      scheduleLayoutElementsRender();
    }
  });

  document.getElementById('report-font-select').addEventListener('change', (e) => {
    const p = currentProject();
    p.reportOptions.fontFamily = e.target.value;
    saveStore();
    renderLayoutVisualsOnly();
  });

  document.getElementById('opt-show-dms').addEventListener('change', (e) => {
    const p = currentProject();
    p.reportOptions.showDmsGrid = e.target.checked;
    document.getElementById('grid-edges-box').classList.toggle('hidden', !e.target.checked);
    saveStore();
    renderLayoutGridTicks(p);
  });

  ['l', 'r', 't', 'b'].forEach((k) => {
    const edgeMap = { l: 'left', r: 'right', t: 'top', b: 'bottom' };
    const el = document.getElementById(`grid-edge-${k}`);
    if (el) {
      el.addEventListener('change', (e) => {
        const p = currentProject();
        if (!p.reportOptions.gridEdges) p.reportOptions.gridEdges = { left: true, bottom: true, top: false, right: false };
        p.reportOptions.gridEdges[edgeMap[k]] = e.target.checked;
        saveStore();
        renderLayoutGridTicks(p);
      });
    }
  });

  const applyDmsOffset = (rawVal) => {
    if (rawVal === '' || rawVal === '-') return;
    const v = Number(rawVal);
    if (Number.isNaN(v)) return;
    const clamped = Math.max(-40, Math.min(80, Math.round(v)));
    const p = currentProject();
    p.reportOptions = p.reportOptions || {};
    p.reportOptions.dmsOffset = clamped;
    const rEl = document.getElementById('dms-offset-range');
    const nEl = document.getElementById('dms-offset-num');
    const vEl = document.getElementById('dms-offset-val');
    if (rEl && document.activeElement !== rEl) rEl.value = String(Math.max(-30, Math.min(50, clamped)));
    if (nEl && document.activeElement !== nEl) nEl.value = String(clamped);
    if (vEl) vEl.textContent = `${clamped} px`;
    saveStore();
    renderLayoutGridTicks(p);
  };
  const dmsOffRange = document.getElementById('dms-offset-range');
  const dmsOffNum = document.getElementById('dms-offset-num');
  if (dmsOffRange) dmsOffRange.addEventListener('input', (e) => applyDmsOffset(e.target.value));
  if (dmsOffNum) dmsOffNum.addEventListener('input', (e) => applyDmsOffset(e.target.value));

  ['w', 'h', 'x', 'y'].forEach((k) => {
    const el = document.getElementById(`rep-frame-${k}`);
    if (el) {
      el.addEventListener('input', (e) => {
        if (e.target.value === '' || e.target.value === '-') return;
        const p = currentProject();
        const v = Number(e.target.value);
        if (!Number.isNaN(v)) {
          if (!p.reportMapView) p.reportMapView = { zoom: 1, panX: 0, panY: 0 };
          if (k === 'w') p.reportMapView.customFrameW = v;
          if (k === 'h') p.reportMapView.customFrameH = v;
          if (k === 'x') p.reportMapView.customFrameX = v;
          if (k === 'y') p.reportMapView.customFrameY = v;
          saveStore();
          scheduleLayoutMapAndGridRender();
        }
      });
    }
  });

  const resetBtn = document.getElementById('btn-reset-frame');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const p = currentProject();
      if (p.reportMapView) {
        delete p.reportMapView.customFrameW;
        delete p.reportMapView.customFrameH;
        delete p.reportMapView.customFrameX;
        delete p.reportMapView.customFrameY;
      }
      saveStore();
      renderLayoutPage();
    });
  }

  document.getElementById('btn-add-text-box').addEventListener('click', () => {
    const p = currentProject();
    pushUndo({ kind: 'layout' });
    const el = {
      id: 'el_txt_' + Date.now().toString(36),
      type: 'text',
      label: `Text Box ${p.layoutElements.length + 1}`,
      x: Math.round((p.pageConfig.w || 830) * 0.18),
      y: (p.pageConfig.margin || 48) + 120,
      w: 440,
      h: 76,
      fontSize: 18,
      bold: true,
      align: 'center',
      fill: '#ffffff',
      border: true,
      text: 'Title / Description'
    };
    p.layoutElements.push(el);
    selectedElementId = el.id;
    reportInteractionMode = 'box';
    syncReportModeButtons();
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  });

  document.getElementById('btn-add-legend-box').addEventListener('click', () => {
    const p = currentProject();
    pushUndo({ kind: 'layout' });
    const el = {
      id: 'el_leg_' + Date.now().toString(36),
      type: 'legend',
      label: `Legend Box ${p.layoutElements.length + 1}`,
      x: (p.pageConfig.margin || 48) + 18,
      y: Math.max(120, (p.pageConfig.h || 1170) - 300),
      w: 360,
      h: 190,
      fontSize: 14,
      fill: '#ffffff',
      border: true,
      title: 'Legend',
      items: []
    };
    p.layoutElements.push(el);
    selectedElementId = el.id;
    reportInteractionMode = 'box';
    syncReportModeButtons();
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  });

  document.getElementById('btn-delete-element').addEventListener('click', () => {
    const p = currentProject();
    if (!selectedElementId) return;
    pushUndo({ kind: 'layout' });
    p.layoutElements = p.layoutElements.filter((e) => e.id !== selectedElementId);
    selectedElementId = p.layoutElements[0] ? p.layoutElements[0].id : null;
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  });

  // Union Layout Controls: New Elements, Arrangement, Rotation, Page Border, Templates, PDF Export
  const addUnionLayoutEl = (elObj) => {
    const p = currentProject();
    pushUndo({ kind: 'layout' });
    p.layoutElements = Array.isArray(p.layoutElements) ? p.layoutElements : [];
    p.layoutElements.push(elObj);
    selectedElementId = elObj.id;
    reportInteractionMode = 'box';
    syncReportModeButtons();
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  };

  document.getElementById('btn-add-north-box')?.addEventListener('click', () => {
    const p = currentProject();
    const pc = p.pageConfig || { w: 830, h: 1170, margin: 48 };
    addUnionLayoutEl({
      id: 'el_north_' + Date.now().toString(36),
      type: 'north_arrow', label: 'North Arrow',
      x: (pc.w || 830) - (pc.margin || 48) - 78, y: (pc.margin || 48) + 18,
      w: 62, h: 78, fontSize: 13, fill: '#ffffff', border: false, color: '#0f172a'
    });
  });

  document.getElementById('btn-add-grid-box')?.addEventListener('click', () => {
    const p = currentProject();
    const pc = p.pageConfig || { w: 830, h: 1170, margin: 48 };
    addUnionLayoutEl({
      id: 'el_grid_' + Date.now().toString(36),
      type: 'adjoining_grid', label: 'Adjoining Sheet Grid 3×3',
      x: (pc.margin || 48) + 16, y: Math.max(120, (pc.h || 1170) - (pc.margin || 48) - 186),
      w: 192, h: 168, fontSize: 11, fill: '#ffffff', border: true,
      title: 'สารบัญระวางติดต่อ', sheets: []
    });
  });

  document.getElementById('btn-add-scale-box')?.addEventListener('click', () => {
    const p = currentProject();
    const pc = p.pageConfig || { w: 830, h: 1170, margin: 48 };
    addUnionLayoutEl({
      id: 'el_scale_' + Date.now().toString(36),
      type: 'scale_bar', label: 'Scale Bar',
      x: (pc.margin || 48) + 16, y: Math.max(120, (pc.h || 1170) - (pc.margin || 48) - 66),
      w: 196, h: 48, fontSize: 11, fill: '#ffffff', border: true, color: '#0f172a'
    });
  });

  document.getElementById('btn-add-image-box')?.addEventListener('click', () => {
    const p = currentProject();
    const pc = p.pageConfig || { w: 830, h: 1170, margin: 48 };
    addUnionLayoutEl({
      id: 'el_img_' + Date.now().toString(36),
      type: 'image', label: 'Image / Logo',
      x: (pc.margin || 48) + 16, y: (pc.margin || 48) + 16,
      w: 120, h: 90, fontSize: 12, fill: '#ffffff', border: false, fit: 'contain', dataUrl: ''
    });
    const inp = document.getElementById('input-layout-el-img');
    if (inp) { inp.value = ''; inp.click(); }
  });

  document.getElementById('btn-add-frame-box')?.addEventListener('click', () => {
    const p = currentProject();
    const pc = p.pageConfig || { w: 830, h: 1170, margin: 48 };
    addUnionLayoutEl({
      id: 'el_frame_' + Date.now().toString(36),
      type: 'frame', label: 'Decorative Frame',
      x: (pc.margin || 48) + 20, y: (pc.margin || 48) + 20,
      w: 240, h: 140, fontSize: 12, fill: '#ffffff', border: true,
      frameStyle: 'solid', strokeColor: '#0f172a', strokeWidth: 1.6, transparentBg: true
    });
  });

  document.getElementById('input-layout-el-img')?.addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const p = currentProject();
    const selEl = (p.layoutElements || []).find((el) => el.id === selectedElementId && el.type === 'image');
    if (!selEl) return;
    const reader = new FileReader();
    reader.onload = () => {
      selEl.dataUrl = String(reader.result || '');
      saveStore();
      if (window.TGISLayoutUnion) window.TGISLayoutUnion.getLoadedImage(selEl.dataUrl, () => scheduleLayoutElementsRender());
      scheduleLayoutElementsRender();
    };
    reader.readAsDataURL(f);
  });

  // Element Arrangement: Center H, Duplicate, Up (Bring Forward), Dn (Send Backward)
  document.getElementById('btn-el-center-h')?.addEventListener('click', () => {
    const p = currentProject();
    const selEl = (p.layoutElements || []).find((el) => el.id === selectedElementId);
    if (!selEl) return;
    pushUndo({ kind: 'layout' });
    const fr = getReportFrame(p);
    selEl.x = Math.round((fr.pageW - (Number(selEl.w) || 200)) / 2);
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  });
  document.getElementById('btn-el-dup')?.addEventListener('click', () => {
    const p = currentProject();
    const selEl = (p.layoutElements || []).find((el) => el.id === selectedElementId);
    if (!selEl) return;
    const copy = JSON.parse(JSON.stringify(selEl));
    copy.id = 'el_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
    copy.label = (selEl.label || 'Box') + ' (Copy)';
    copy.x = (Number(selEl.x) || 0) + 18;
    copy.y = (Number(selEl.y) || 0) + 18;
    addUnionLayoutEl(copy);
  });
  document.getElementById('btn-el-up')?.addEventListener('click', () => {
    const p = currentProject();
    const arr = p.layoutElements || [];
    const idx = arr.findIndex((el) => el.id === selectedElementId);
    if (idx < 0 || idx >= arr.length - 1) return;
    pushUndo({ kind: 'layout' });
    [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  });
  document.getElementById('btn-el-dn')?.addEventListener('click', () => {
    const p = currentProject();
    const arr = p.layoutElements || [];
    const idx = arr.findIndex((el) => el.id === selectedElementId);
    if (idx <= 0) return;
    pushUndo({ kind: 'layout' });
    [arr[idx], arr[idx - 1]] = [arr[idx - 1], arr[idx]];
    saveStore();
    const vars = cachedLayoutVars || buildPlaceholderMap(p);
    renderLayoutElementsOnly(p, vars);
    renderLayoutSidebar(p, vars);
  });

  // Map Rotation & Page Border Controls
  document.getElementById('rep-rotation-select')?.addEventListener('change', (e) => {
    const p = currentProject();
    p.reportMapView = p.reportMapView || { zoom: 1, panX: 0, panY: 0 };
    p.reportMapView.rotation = Number(e.target.value) || 0;
    saveStore();
    renderLayoutVisualsOnly();
  });

  const updatePageBorderProp = (mutator) => {
    const p = currentProject();
    p.reportOptions = p.reportOptions || {};
    p.reportOptions.pageBorder = window.TGISLayoutUnion
      ? window.TGISLayoutUnion.normalizePageBorder(p.reportOptions.pageBorder)
      : { enabled: false, style: 'solid', color: '#0f172a', width: 1.5, inset: 14, ...(p.reportOptions.pageBorder || {}) };
    mutator(p.reportOptions.pageBorder);
    saveStore();
    renderLayoutGridTicks(p);
  };
  document.getElementById('pb-enabled-chk')?.addEventListener('change', (e) => updatePageBorderProp((pb) => { pb.enabled = e.target.checked; }));
  document.getElementById('pb-style-select')?.addEventListener('change', (e) => updatePageBorderProp((pb) => { pb.style = e.target.value; }));
  document.getElementById('pb-color-input')?.addEventListener('input', (e) => updatePageBorderProp((pb) => { pb.color = e.target.value; }));
  document.getElementById('pb-width-input')?.addEventListener('input', (e) => updatePageBorderProp((pb) => { const v = Number(e.target.value); if (v >= 0.5) pb.width = v; }));
  document.getElementById('pb-inset-input')?.addEventListener('input', (e) => updatePageBorderProp((pb) => { const v = Number(e.target.value); if (v >= 4) pb.inset = v; }));

  // Export PDF button
  document.getElementById('btn-export-pdf')?.addEventListener('click', exportReportPdf);

  // Layout Templates Modal (Presets + Save + Load + Export/Import JSON)
  function applyLayoutTemplateData(tplData) {
    if (!tplData || typeof tplData !== 'object') return;
    const p = currentProject();
    pushUndo({ kind: 'layout' });
    if (tplData.pageConfig) p.pageConfig = { ...p.pageConfig, ...JSON.parse(JSON.stringify(tplData.pageConfig)) };
    if (tplData.pageBorder) {
      p.reportOptions = p.reportOptions || {};
      p.reportOptions.pageBorder = JSON.parse(JSON.stringify(tplData.pageBorder));
    }
    if (tplData.mapRotation !== undefined) {
      p.reportMapView = p.reportMapView || { zoom: 1, panX: 0, panY: 0 };
      p.reportMapView.rotation = Number(tplData.mapRotation) || 0;
    }
    if (Array.isArray(tplData.layoutElements)) {
      p.layoutElements = JSON.parse(JSON.stringify(tplData.layoutElements)).map((el, i) => ({
        ...el,
        id: 'el_' + Date.now().toString(36) + '_' + i
      }));
      selectedElementId = p.layoutElements[0] ? p.layoutElements[0].id : null;
    }
    saveStore();
    renderLayoutPage();
    showStatus('Applied Layout Template', false);
  }

  function renderLayoutTemplatesModal() {
    const box = document.getElementById('layout-tpl-list');
    if (!box || !window.TGISLayoutUnion) return;
    const all = [
      ...window.TGISLayoutUnion.getBuiltInTemplates(),
      ...window.TGISLayoutUnion.loadUserTemplates()
    ];
    box.innerHTML = all.map((t) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--bd-hairline);border-radius:9px;background:var(--bg-subtle);">
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeXml(t.name)}</div>
          <div style="font-size:11px;color:var(--fg-muted);">${t.builtIn ? 'Built-in Preset' : 'Saved Template'} · ${(t.data.layoutElements || []).length} boxes</div>
        </div>
        <div style="display:flex;gap:5px;">
          <button type="button" class="touch-btn soft-active sm" data-tpl-apply="${escapeXml(t.id)}">Apply</button>
          ${t.builtIn ? '' : `<button type="button" class="touch-btn danger sm" data-tpl-del="${escapeXml(t.id)}">Del</button>`}
        </div>
      </div>
    `).join('');
    box.querySelectorAll('[data-tpl-apply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tpl-apply');
        const found = all.find((x) => x.id === id);
        if (found) {
          applyLayoutTemplateData(found.data);
          document.getElementById('layout-tpl-modal').classList.add('hidden');
        }
      });
    });
    box.querySelectorAll('[data-tpl-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tpl-del');
        const next = window.TGISLayoutUnion.loadUserTemplates().filter((x) => x.id !== id);
        window.TGISLayoutUnion.saveUserTemplates(next);
        renderLayoutTemplatesModal();
      });
    });
  }

  document.getElementById('btn-open-layout-tpls')?.addEventListener('click', () => {
    renderLayoutTemplatesModal();
    document.getElementById('layout-tpl-modal').classList.remove('hidden');
  });
  document.getElementById('btn-layout-tpl-close')?.addEventListener('click', () => {
    document.getElementById('layout-tpl-modal').classList.add('hidden');
  });
  document.getElementById('layout-tpl-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'layout-tpl-modal') document.getElementById('layout-tpl-modal').classList.add('hidden');
  });
  document.getElementById('btn-layout-tpl-save')?.addEventListener('click', () => {
    if (!window.TGISLayoutUnion) return;
    const p = currentProject();
    const name = (document.getElementById('inp-layout-tpl-name').value || '').trim() || `Template ${new Date().toLocaleDateString('th-TH')}`;
    const list = window.TGISLayoutUnion.loadUserTemplates();
    list.unshift({
      id: 'utpl_' + Date.now().toString(36),
      name,
      builtIn: false,
      data: {
        pageConfig: JSON.parse(JSON.stringify(p.pageConfig || {})),
        pageBorder: JSON.parse(JSON.stringify((p.reportOptions && p.reportOptions.pageBorder) || {})),
        mapRotation: Number((p.reportMapView && p.reportMapView.rotation) || 0),
        layoutElements: JSON.parse(JSON.stringify(p.layoutElements || []))
      }
    });
    window.TGISLayoutUnion.saveUserTemplates(list);
    document.getElementById('inp-layout-tpl-name').value = '';
    renderLayoutTemplatesModal();
    showStatus(`Saved layout template "${name}"`, false);
  });
  document.getElementById('btn-layout-tpl-export')?.addEventListener('click', () => {
    const p = currentProject();
    const name = (document.getElementById('inp-layout-tpl-name').value || p.name || 'TGIS_Layout').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_');
    const payload = {
      type: 'tgis-union-layout-template-v1',
      name,
      data: {
        pageConfig: p.pageConfig || {},
        pageBorder: (p.reportOptions && p.reportOptions.pageBorder) || {},
        mapRotation: Number((p.reportMapView && p.reportMapView.rotation) || 0),
        layoutElements: p.layoutElements || []
      }
    };
    triggerFileDownload(`${name}_LayoutTemplate.json`, new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  });
  document.getElementById('btn-layout-tpl-import')?.addEventListener('click', () => {
    const inp = document.getElementById('input-layout-tpl-json');
    if (inp) { inp.value = ''; inp.click(); }
  });
  document.getElementById('input-layout-tpl-json')?.addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      applyLayoutTemplateData(parsed.data || parsed);
      document.getElementById('layout-tpl-modal').classList.add('hidden');
    } catch (err) {
      showStatus('Invalid layout template JSON: ' + err.message, true);
    }
  });
}

// Initialize
bindEvents();
syncUtmZoneUI();
syncMapToolbarUI();
syncReportModeButtons();
renderProjectDropdown();
setActivePage(store.activePage);

let viewportStageRedrawRaf = 0;
function scheduleViewportStageRedraw() {
  if (viewportStageRedrawRaf) return;
  viewportStageRedrawRaf = requestAnimationFrame(() => {
    viewportStageRedrawRaf = 0;
    if (typeof invalidateSvgCtmCache === 'function') invalidateSvgCtmCache();
    const p = currentProject();
    if (!p) return;
    if (store.activePage === 'map') {
      renderMapCanvas(p, getEditorProjection(p));
    } else {
      scheduleLayoutMapAndGridRender();
    }
  });
}

window.addEventListener('resize', scheduleViewportStageRedraw, { passive: true });

if (typeof ResizeObserver !== 'undefined') {
  const stageRo = new ResizeObserver(scheduleViewportStageRedraw);
  const mapSt = document.getElementById('mapStage');
  const repWrap = document.getElementById('report-paper-wrap');
  if (mapSt) stageRo.observe(mapSt);
  if (repWrap) stageRo.observe(repWrap);
}

async function sendLineLayerToFlightIndex(projData, lyr) {
  if (!window.TGISBridge || !lyr) return false;
  const payload = window.TGISBridge.extractPlannedLinesFromGeoLayer(lyr, projData ? projData.name : '');
  if (!payload || !payload.lines || !payload.lines.length) {
    showStatus('Layer has no valid line features to send to Flight Index.', true);
    return false;
  }
  try {
    isNavigatingAway = true;
    syncMapViewToProject(true);
    if (idbSaveTimer) { clearTimeout(idbSaveTimer); idbSaveTimer = null; }
    idbPendingSave = false;
    await writeStoreToIdb(store);
    const pushedOk = await window.TGISBridge.pushHandoff('to-flight-index', payload);
    if (!pushedOk) {
      isNavigatingAway = false;
      showStatus('Failed to transfer layer to Flight Index (storage quota or IndexedDB blocked).', true);
      return false;
    }
    window.location.href = './flight-index.html?bridge=from-overview';
    return true;
  } catch (err) {
    isNavigatingAway = false;
    showStatus('Failed to send layer to Flight Index: ' + (err && err.message ? err.message : err), true);
    return false;
  }
}

async function applyFlightIndexBridgeHandoff(payload) {
  if (!payload || !Array.isArray(payload.layers) || !payload.layers.length) return 0;
  const proj = currentProject();
  if (!proj) return 0;
  proj.layers = Array.isArray(proj.layers) ? proj.layers : [];
  proj.layerGroups = Array.isArray(proj.layerGroups) ? proj.layerGroups : [];
  proj.groupStates = (proj.groupStates && typeof proj.groupStates === 'object') ? proj.groupStates : {};

  const groupName = String(payload.groupName || '').trim();
  if (groupName && !proj.layerGroups.includes(groupName)) {
    proj.layerGroups.push(groupName);
  }
  if (groupName) {
    proj.groupStates[groupName] = { ...(proj.groupStates[groupName] || {}), collapsed: false };
  }

  const importedLayers = [];
  const zoomFeats = [];
  let updatedCount = 0;
  let createdCount = 0;
  const nowIso = new Date().toISOString();

  for (const spec of payload.layers) {
    const normFeats = [];
    const rawFeats = Array.isArray(spec.features) ? spec.features : [];
    for (let i = 0; i < rawFeats.length; i++) {
      const rf = rawFeats[i];
      if (!rf || !rf.geometry) continue;
      const mp = normalizeGeometry(rf.geometry, store.utmZone || 47);
      if (!mp) continue;
      const props = { ...(rf.properties || {}) };
      props.uid = props.uid || ('fi_' + Date.now().toString(36) + '_' + i + '_' + Math.random().toString(36).slice(2, 5));
      props.deleted = false;
      props.updated = nowIso;
      normFeats.push({ type: 'Feature', properties: props, geometry: mp });
    }
    if (!normFeats.length) continue;
    zoomFeats.push(...normFeats);

    const st = spec.style || {};
    let existing = spec.bridgeKey
      ? proj.layers.find((l) => l.bridgeKey && l.bridgeKey === spec.bridgeKey)
      : null;
    if (!existing && spec.matchLayerName && spec.name) {
      const targetName = String(spec.name).trim().toLowerCase();
      const targetGeom = spec.geometryType || '';
      existing = proj.layers.find((l) =>
        String(l.name || '').trim().toLowerCase() === targetName &&
        (!targetGeom || layerGeomType(l) === targetGeom)
      ) || null;
      if (existing && spec.bridgeKey) existing.bridgeKey = spec.bridgeKey;
    }

    if (existing) {
      if (spec.mergeMode === 'upsert') {
        // Merge features into the existing shared layer (upsert by key field, preserving all other missions)
        existing.features = Array.isArray(existing.features) ? existing.features : [];
        const keyField = String(spec.upsertKeyField || '').trim();
        if (keyField) {
          const incomingKeys = new Set(
            normFeats
              .map((f) => String((f.properties && f.properties[keyField]) || '').trim().toLowerCase())
              .filter(Boolean)
          );
          if (incomingKeys.size) {
            // Preserve uid for 1-to-1 single-feature replacements
            if (normFeats.length === 1) {
              const onlyKey = Array.from(incomingKeys)[0];
              const matchFeat = existing.features.find((f) =>
                !f.properties?.deleted &&
                String((f.properties && f.properties[keyField]) || '').trim().toLowerCase() === onlyKey
              );
              if (matchFeat && matchFeat.properties && matchFeat.properties.uid) {
                normFeats[0].properties.uid = matchFeat.properties.uid;
              }
            }
            existing.features = existing.features.filter((f) => {
              if (f.properties?.deleted) return true;
              const k = String((f.properties && f.properties[keyField]) || '').trim().toLowerCase();
              return !incomingKeys.has(k);
            });
          }
        }
        existing.features.push(...normFeats);
        if (spec.fieldSchema && typeof spec.fieldSchema === 'object') {
          existing.fieldSchema = { ...(existing.fieldSchema || {}), ...JSON.parse(JSON.stringify(spec.fieldSchema)) };
        }
        if (!existing.group && (spec.group || groupName)) {
          existing.group = String(spec.group || groupName || '').trim();
        }
        existing.visible = true;
        if (typeof invalidateLayerSpatialIndex === 'function') invalidateLayerSpatialIndex(existing);
      } else {
        existing.name = spec.name || existing.name;
        existing.group = String(spec.group || groupName || existing.group || '').trim();
        existing.geometryType = spec.geometryType || existing.geometryType;
        existing.features = normFeats;
        existing.visible = true;
        if (typeof invalidateLayerSpatialIndex === 'function') invalidateLayerSpatialIndex(existing);
        if (existing.symbology) {
          existing.symbology.mode = st.mode || existing.symbology.mode || 'single';
          if (existing.symbology.single) {
            if (st.fillColor) existing.symbology.single.fillColor = st.fillColor;
            if (st.fillOpacity !== undefined) existing.symbology.single.fillOpacity = st.fillOpacity;
            if (st.strokeColor) existing.symbology.single.strokeColor = st.strokeColor;
            if (st.strokeWidth !== undefined) existing.symbology.single.strokeWidth = st.strokeWidth;
            if (st.pointSize !== undefined) existing.symbology.single.pointSize = st.pointSize;
          }
          if (st.mode === 'categorized' && existing.symbology.categorized) {
            existing.symbology.categorized.field = st.catField || 'flight';
            existing.symbology.categorized.strokeWidth = st.catStrokeWidth !== undefined ? st.catStrokeWidth : 2.6;
            existing.symbology.categorized.categories = Array.isArray(st.categories) ? st.categories : [];
          }
        }
        if (spec.labelConfig && typeof spec.labelConfig === 'object') {
          existing.labels = { ...(existing.labels || {}), ...spec.labelConfig };
        } else if (spec.labelField && existing.labels) {
          existing.labels.field = spec.labelField;
        }
      }
      importedLayers.push(existing);
      updatedCount++;
    } else {
      const isDenseEoLayer = String(spec.bridgeKey || '').startsWith('fi_eo::') && normFeats.length > 500;
      const newLyr = createDefaultLayer(spec.name || 'Flight Index Layer', normFeats, {
        group: String(spec.group || groupName || '').trim(),
        geometryType: spec.geometryType || 'line',
        fieldSchema: spec.fieldSchema,
        mode: st.mode || 'single',
        fillColor: st.fillColor,
        fillOpacity: st.fillOpacity,
        strokeColor: st.strokeColor,
        strokeWidth: st.strokeWidth,
        pointSize: st.pointSize,
        catField: st.catField,
        catStrokeWidth: st.catStrokeWidth,
        categories: st.categories,
        labelField: spec.labelField || '',
        labelMinZoom: isDenseEoLayer ? 6 : 0,
        labelAvoidOverlap: isDenseEoLayer
      });
      if (spec.labelConfig && typeof spec.labelConfig === 'object') {
        newLyr.labels = { ...(newLyr.labels || {}), ...spec.labelConfig };
      }
      if (spec.bridgeKey) newLyr.bridgeKey = spec.bridgeKey;
      proj.layers.unshift(newLyr);
      importedLayers.push(newLyr);
      createdCount++;
    }
  }

  // Auto-populate Unified Layout elements (Adjoining Grid 3x3 & Flight Legend) when requested
  if (payload.autoUpdateLayout && importedLayers.length) {
    proj.layoutElements = Array.isArray(proj.layoutElements) ? proj.layoutElements : [];
    const pc = proj.pageConfig || { w: 830, h: 1170, margin: 48 };
    if (Array.isArray(payload.mainSheets) && payload.mainSheets.length) {
      let gridEl = proj.layoutElements.find((e) => e.type === 'adjoining_grid');
      if (!gridEl) {
        gridEl = {
          id: 'el_grid_' + Date.now().toString(36),
          type: 'adjoining_grid',
          label: 'Adjoining Sheet Grid 3×3',
          x: (pc.margin || 48) + 14,
          y: Math.max(120, (pc.h || 1170) - (pc.margin || 48) - 185),
          w: 185,
          h: 170,
          fontSize: 11,
          fill: '#ffffff',
          border: true,
          title: 'สารบัญระวางติดต่อ',
          sheets: [...payload.mainSheets]
        };
        proj.layoutElements.push(gridEl);
      } else {
        gridEl.sheets = [...payload.mainSheets];
      }
    }
    if (Array.isArray(payload.flightLegendRows) && payload.flightLegendRows.length) {
      let legEl = proj.layoutElements.find((e) => e.type === 'legend');
      if (legEl) {
        legEl.title = payload.legendTitle || legEl.title || 'คำอธิบายสัญลักษณ์';
        if (payload.legendNote !== undefined) legEl.rightNote = payload.legendNote;
        legEl.items = payload.flightLegendRows.map((r) => ({
          symbol: 'line',
          kind: 'line',
          color: r.color || '#2457a7',
          text: r.bsNote ? `${r.label} (${r.bsNote})` : r.label
        }));
      }
    }
  }

  if (importedLayers.length) {
    proj.activeLayerId = importedLayers[0].id;
    if (idbSaveTimer) { clearTimeout(idbSaveTimer); idbSaveTimer = null; }
    idbPendingSave = false;
    await writeStoreToIdb(store);
    if (typeof refreshLayerCloudBadges === 'function') refreshLayerCloudBadges();
    if (typeof refreshProjectCloudStatusUI === 'function') refreshProjectCloudStatusUI();
    setActivePage('map');
    renderMapPage();
    zoomToLayers(proj, zoomFeats.length ? [{ features: zoomFeats }] : importedLayers);
    markLayoutDirty();
    const srcLabel = payload.source === 'mission-control' ? 'Mission Control' : 'Flight Index';
    const ctxName = payload.codeStr || payload.groupName || 'Block';
    const summary = updatedCount && !createdCount
      ? `Updated ${updatedCount} ${srcLabel} layer${updatedCount > 1 ? 's' : ''} (${ctxName})`
      : createdCount && !updatedCount
        ? `Imported ${createdCount} ${srcLabel} layer${createdCount > 1 ? 's' : ''} (${ctxName})`
        : `Synced ${importedLayers.length} ${srcLabel} layers (${createdCount} new, ${updatedCount} updated)`;
    showStatus(summary, false);
  }
  return importedLayers.length;
}

// Flight Index Editor is launched cleanly from TGIS Toolbox (no duplicate topbar room switcher)

window.__TGIS_OVERVIEW_BRIDGE__ = {
  getStore: () => store,
  sendLayerToFlightIndex: (layerId) => {
    const p = currentProject();
    const lyr = p && p.layers.find((l) => l.id === layerId);
    return sendLineLayerToFlightIndex(p, lyr);
  },
  importBridgePayload: (payload) => applyFlightIndexBridgeHandoff(payload)
};

(async function hydrateFromIndexedDb() {
  const busyId = typeof beginMapBusy === 'function' ? beginMapBusy('hydrate-db') : 0;
  try {
    const savedIdb = await readStoreFromIdb();
    if (savedIdb && Array.isArray(savedIdb.projects) && savedIdb.projects.length) {
      localStoreSavedAt = Number(savedIdb._savedAt) || 0;
      store = normalizeLoadedStore(savedIdb);
      idbHydrated = true;
      restoreMapViewFromProject(currentProject());
      syncUtmZoneUI();
      renderProjectDropdown();
      setActivePage(store.activePage);
      await rehydratePresetLayers(store);
      renderMapPage();
      markLayoutDirty();
    } else {
      idbHydrated = true;
      if (!currentProject().layers.length) {
        await autoLoadGithubReferenceLayersIfNeeded();
      }
      await writeStoreToIdb(store);
    }
    // Clean up any stale oversized localStorage backup once IndexedDB is active
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}

    // Handle 2-way handoff from Flight Index Studio
    if (window.TGISBridge) {
      try {
        const params = new URLSearchParams(window.location.search || '');
        if (params.get('bridge') === 'from-flight') {
          params.delete('bridge');
          const cleanUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '') + (window.location.hash || '');
          try { history.replaceState(null, '', cleanUrl); } catch (_) {}
          const payload = await window.TGISBridge.consumeHandoff('to-overview');
          if (payload) {
            await applyFlightIndexBridgeHandoff(payload);
          }
        }
      } catch (err) {
        console.warn('[TGISBridge] Failed to consume flight handoff:', err);
      }
    }

    // Background Auto-Sync check on startup so PC/iPad immediately picks up newer Drive edits
    if (typeof checkAndSyncProjectFromCloud === 'function') {
      setTimeout(() => {
        checkAndSyncProjectFromCloud(currentProject(), { silent: true, forceCheck: true, autoPullIfClean: true });
      }, 650);
    }
  } finally {
    idbHydrated = true;
    if (typeof endMapBusy === 'function') endMapBusy(busyId);
  }
})();

// Recover cleanly from browser Back/Forward Cache (bfcache) without stuck navigation flags or stale memory
window.addEventListener('pageshow', async (ev) => {
  isNavigatingAway = false;
  if (!ev.persisted || !idbHydrated) return;
  try {
    const latest = await readStoreFromIdb();
    if (latest && Array.isArray(latest.projects) && latest.projects.length) {
      const latestTs = Number(latest._savedAt) || 0;
      if (latestTs > (localStoreSavedAt || 0)) {
        localStoreSavedAt = latestTs;
        store = normalizeLoadedStore(latest);
        restoreMapViewFromProject(currentProject());
        syncUtmZoneUI();
        renderProjectDropdown();
        setActivePage(store.activePage);
        await rehydratePresetLayers(store);
        renderMapPage();
        markLayoutDirty();
      }
    }
  } catch (_) {}
});

// Background Auto-Sync check when returning to TGIS tab / window (e.g., after editing on iPad)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && idbHydrated && typeof checkAndSyncProjectFromCloud === 'function') {
    checkAndSyncProjectFromCloud(currentProject(), { silent: true, forceCheck: false, autoPullIfClean: true });
  }
});
window.addEventListener('focus', () => {
  if (idbHydrated && typeof checkAndSyncProjectFromCloud === 'function') {
    checkAndSyncProjectFromCloud(currentProject(), { silent: true, forceCheck: false, autoPullIfClean: true });
  }
});

// Landscape / Desktop Collapsible Sidebar Handles
(function initLandscapeDockToggles() {
  const DOCK_KEY = 'tgis_dock_layout_v1';
  const pageMap = document.getElementById('page-map');
  const pageLayout = document.getElementById('page-layout');
  const btnLeft = document.getElementById('btn-toggle-left-dock');
  const btnRight = document.getElementById('btn-toggle-right-dock');
  const btnLayoutRight = document.getElementById('btn-toggle-layout-dock');

  let dockState = { mapLeft: false, mapRight: false, layoutRight: false };
  try {
    const saved = JSON.parse(localStorage.getItem(DOCK_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      dockState = {
        mapLeft: Boolean(saved.mapLeft),
        mapRight: Boolean(saved.mapRight),
        layoutRight: Boolean(saved.layoutRight)
      };
    }
  } catch (_) {}

  function applyDockState(redraw) {
    if (pageMap) {
      pageMap.classList.toggle('hide-left', dockState.mapLeft);
      pageMap.classList.toggle('hide-right', dockState.mapRight);
    }
    if (pageLayout) {
      pageLayout.classList.toggle('hide-right', dockState.layoutRight);
    }
    if (btnLeft) {
      btnLeft.classList.toggle('is-collapsed', dockState.mapLeft);
      btnLeft.setAttribute('aria-expanded', String(!dockState.mapLeft));
      btnLeft.title = dockState.mapLeft ? 'Show Layers Sidebar' : 'Hide Layers Sidebar';
    }
    if (btnRight) {
      btnRight.classList.toggle('is-collapsed', dockState.mapRight);
      btnRight.setAttribute('aria-expanded', String(!dockState.mapRight));
      btnRight.title = dockState.mapRight ? 'Show Inspector Sidebar' : 'Hide Inspector Sidebar';
    }
    if (btnLayoutRight) {
      btnLayoutRight.classList.toggle('is-collapsed', dockState.layoutRight);
      btnLayoutRight.setAttribute('aria-expanded', String(!dockState.layoutRight));
      btnLayoutRight.title = dockState.layoutRight ? 'Show Layout Sidebar' : 'Hide Layout Sidebar';
    }
    if (redraw) {
      requestAnimationFrame(() => {
        const p = currentProject();
        if (!p) return;
        if (store.activePage === 'map') {
          renderMapCanvas(p, getEditorProjection(p));
        } else {
          renderLayoutMapCanvas(p);
        }
      });
    }
  }

  function isPortraitSheetViewport() {
    return Boolean(window.matchMedia && window.matchMedia('(max-width: 980px), (max-width: 1080px) and (orientation: portrait)').matches);
  }

  function isCompactLandscape() {
    return !isPortraitSheetViewport() && window.innerWidth >= 981 && window.innerWidth <= 1260;
  }

  function saveDockState() {
    try { localStorage.setItem(DOCK_KEY, JSON.stringify(dockState)); } catch (_) {}
  }

  function toggleMapLeft(forceCollapsed) {
    dockState.mapLeft = typeof forceCollapsed === 'boolean' ? forceCollapsed : !dockState.mapLeft;
    if (!dockState.mapLeft && isCompactLandscape()) {
      dockState.mapRight = true;
    }
    saveDockState();
    applyDockState(true);
  }
  function toggleMapRight(forceCollapsed) {
    dockState.mapRight = typeof forceCollapsed === 'boolean' ? forceCollapsed : !dockState.mapRight;
    if (!dockState.mapRight && isCompactLandscape()) {
      dockState.mapLeft = true;
    }
    saveDockState();
    applyDockState(true);
  }

  if (btnLeft) btnLeft.addEventListener('click', () => toggleMapLeft());
  if (btnRight) btnRight.addEventListener('click', () => toggleMapRight());
  document.querySelectorAll('[data-dock-toggle="left"]').forEach((el) => {
    el.addEventListener('click', () => toggleMapLeft());
  });
  document.querySelectorAll('[data-dock-toggle="right"]').forEach((el) => {
    el.addEventListener('click', () => toggleMapRight());
  });
  window.__tgisExpandRightDock = () => {
    if (dockState.mapRight) toggleMapRight(false);
    else if (isCompactLandscape() && !dockState.mapLeft) {
      dockState.mapLeft = true;
      applyDockState(true);
    }
  };

  function toggleLayoutRight(forceCollapsed) {
    dockState.layoutRight = typeof forceCollapsed === 'boolean' ? forceCollapsed : !dockState.layoutRight;
    saveDockState();
    applyDockState(true);
  }
  if (btnLayoutRight) btnLayoutRight.addEventListener('click', () => toggleLayoutRight());
  document.querySelectorAll('[data-dock-toggle="layout-right"]').forEach((el) => {
    el.addEventListener('click', () => toggleLayoutRight());
  });
  window.__tgisExpandLayoutRightDock = () => {
    if (dockState.layoutRight) toggleLayoutRight(false);
  };

  if (isCompactLandscape() && !dockState.mapLeft && !dockState.mapRight) {
    dockState.mapRight = true;
  }
  const handleViewportChange = () => {
    let changed = false;
    if (isCompactLandscape() && !dockState.mapLeft && !dockState.mapRight) {
      dockState.mapRight = true;
      changed = true;
    }
    if (changed) {
      applyDockState(true);
      return;
    }
    scheduleViewportStageRedraw();
  };
  window.addEventListener('resize', handleViewportChange, { passive: true });
  window.addEventListener('orientationchange', handleViewportChange, { passive: true });

  applyDockState(false);
})();

// Service Worker & Desktop/PWA integration are handled by js/platform-bridge.js

  
// ===================== Mobile bottom nav / sheets =====================
(function initMobileShell() {
  const nav = document.getElementById('mobile-nav');
  const topbar = document.querySelector('.topbar');
  const menu = document.getElementById('btn-menu');
  if (!nav || !topbar) return;
  const body = document.body;
  const btn = (s) => nav.querySelector('[data-sheet="' + s + '"]');
  const onLayout = () => !document.getElementById('page-layout').classList.contains('hidden');
  const cur = () => (body.classList.contains('sheet-left') ? 'left' : body.classList.contains('sheet-right') ? 'right' : 'none');
  const sheetSizeBtns = Array.from(document.querySelectorAll('[data-toggle-sheet-size]'));
  function syncSheetSizeButtons() {
    const exp = body.classList.contains('sheet-expanded');
    sheetSizeBtns.forEach((b) => {
      b.textContent = exp ? 'Half' : 'Expand';
      b.setAttribute('aria-expanded', String(exp));
    });
  }
  function setSheet(s) {
    body.classList.toggle('sheet-left', s === 'left');
    body.classList.toggle('sheet-right', s === 'right');
    if (s === 'none') {
      body.classList.remove('sheet-expanded');
      syncSheetSizeButtons();
    }
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.sheet === s));
  }
  sheetSizeBtns.forEach((sizeBtn) => {
    sizeBtn.addEventListener('click', () => {
      body.classList.toggle('sheet-expanded');
      syncSheetSizeButtons();
    });
  });
  function syncNav() {
    const L = onLayout();
    btn('left').classList.toggle('nav-hide', L);
    const noneIcon = btn('none').querySelector('.ms-icon');
    const rightIcon = btn('right').querySelector('.ms-icon');
    if (noneIcon) noneIcon.textContent = L ? 'grid_view' : 'map';
    btn('none').querySelector('.nl').textContent = L ? 'Paper' : 'Map';
    if (rightIcon) rightIcon.textContent = L ? 'settings' : 'tune';
    btn('right').querySelector('.nl').textContent = L ? 'Settings' : 'Inspector';
    setSheet('none');
    topbar.classList.remove('open');
    if (menu) menu.setAttribute('aria-expanded', 'false');
  }
  document.querySelectorAll('[data-close-sheet]').forEach((closeBtn) => {
    closeBtn.addEventListener('click', () => setSheet('none'));
  });
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sheet]');
    if (!b) return;
    const s = b.dataset.sheet;
    setSheet(s !== 'none' && cur() === s ? 'none' : s);
  });
  ['tab-map', 'tab-layout'].forEach((id) => document.getElementById(id).addEventListener('click', () => setTimeout(syncNav, 0)));
  document.addEventListener('pointerdown', (e) => {
    if (cur() !== 'none' && e.target.closest && e.target.closest('.stage-col')) setSheet('none');
    if (topbar.classList.contains('open') && e.target.closest && !e.target.closest('.topbar')) {
      topbar.classList.remove('open');
      if (menu) menu.setAttribute('aria-expanded', 'false');
    }
  }, true);
  document.addEventListener('click', (e) => {
    if (cur() !== 'none' && e.target.closest && e.target.closest('[data-lyr-zoom], [data-tbl-focus]')) {
      setSheet('none');
    }
  });
  if (menu) menu.addEventListener('click', () => {
    const o = topbar.classList.toggle('open');
    menu.setAttribute('aria-expanded', String(o));
  });
  topbar.addEventListener('click', (e) => {
    if (e.target.closest('#btn-topbar-export-menu')) return;
    if (e.target.closest('.topbar-group:last-child button, #btn-new-project, #btn-manage-project')) {
      setTimeout(() => topbar.classList.remove('open'), 0);
    }
  });
  // Clean up Portrait bottom-sheet & menu state when rotating iPad to Landscape
  window.addEventListener('resize', () => {
    const isPortraitSheet = Boolean(window.matchMedia && window.matchMedia('(max-width: 980px), (max-width: 1080px) and (orientation: portrait)').matches);
    if (!isPortraitSheet) {
      if (cur() !== 'none') setSheet('none');
      if (topbar.classList.contains('open')) {
        topbar.classList.remove('open');
        if (menu) menu.setAttribute('aria-expanded', 'false');
      }
    } else if (window.innerWidth >= 740 && topbar.classList.contains('open')) {
      topbar.classList.remove('open');
      if (menu) menu.setAttribute('aria-expanded', 'false');
    }
  });
  syncNav();
})();

// =====================================================================
// UI v2 Controller: Export Popover, Topbar Search Pill & Collapsible Right Dock
// =====================================================================
(function initUiV2Shell() {
  // 1. Unified Export Popover
  const expWrap = document.getElementById('topbar-export-wrap');
  const expTrigger = document.getElementById('btn-topbar-export-menu');
  const expMenu = document.getElementById('topbar-export-menu');
  const closeExportMenu = () => {
    if (!expMenu || !expTrigger) return;
    expMenu.classList.add('hidden');
    expTrigger.setAttribute('aria-expanded', 'false');
  };
  if (expTrigger && expMenu) {
    expTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = expMenu.classList.contains('hidden');
      expMenu.classList.toggle('hidden', !willOpen);
      expTrigger.setAttribute('aria-expanded', String(willOpen));
    });
    expMenu.addEventListener('click', (e) => {
      if (e.target.closest('button')) setTimeout(closeExportMenu, 0);
    });
    document.addEventListener('click', (e) => {
      if (expWrap && !expWrap.contains(e.target)) closeExportMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeExportMenu();
    });
  }

  // 2. Topbar Search Pill <-> Map Quick Search Panel Bridge
  const topSearch = document.getElementById('topbar-search-input');
  const mapSearchPanel = document.getElementById('map-search-panel');
  const mapSearchInput = document.getElementById('map-search-input');
  const mapSearchBtn = document.getElementById('btn-toggle-search');
  const mapSearchClear = document.getElementById('btn-map-search-clear');
  if (topSearch && mapSearchPanel && mapSearchInput) {
    const openMapSearchFromTopbar = () => {
      // Ensure Map tab is visible when searching
      const pageMap = document.getElementById('page-map');
      const tabMap = document.getElementById('tab-map');
      if (pageMap && pageMap.classList.contains('hidden') && tabMap) {
        tabMap.click();
      }
      mapSearchPanel.classList.remove('hidden');
      if (mapSearchBtn) mapSearchBtn.classList.add('active');
    };
    topSearch.addEventListener('focus', () => {
      openMapSearchFromTopbar();
      if (topSearch.value !== mapSearchInput.value) {
        mapSearchInput.value = topSearch.value;
        mapSearchInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    topSearch.addEventListener('input', () => {
      openMapSearchFromTopbar();
      mapSearchInput.value = topSearch.value;
      mapSearchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    topSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        mapSearchPanel.classList.add('hidden');
        if (mapSearchBtn) mapSearchBtn.classList.remove('active');
        topSearch.blur();
      } else if (e.key === 'Enter') {
        const firstHit = mapSearchPanel.querySelector('.search-hit-item');
        if (firstHit) firstHit.click();
      }
    });
    mapSearchInput.addEventListener('input', () => {
      if (topSearch.value !== mapSearchInput.value) topSearch.value = mapSearchInput.value;
    });
    if (mapSearchClear) {
      mapSearchClear.addEventListener('click', () => { topSearch.value = ''; });
    }
  }

  // 3. Right Sidebar Collapsible Sections (Map Dock + Layout Dock, Multi-Open + localStorage)
  const COLLAPSE_KEY = 'tgis_right_dock_collapse_v2';
  let savedState = {};
  try {
    savedState = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}') || {};
  } catch (_) {}

  document.querySelectorAll('#map-right-dock .ui-collapse[data-collapse-key], #layout-right-dock .ui-collapse[data-collapse-key]').forEach((sec) => {
    const key = sec.dataset.collapseKey;
    const trigger = sec.querySelector('.ui-collapse-trigger');
    if (!trigger) return;

    if (savedState[key] === true) {
      sec.classList.add('is-collapsed');
      trigger.setAttribute('aria-expanded', 'false');
    }

    trigger.addEventListener('click', () => {
      const collapsed = sec.classList.toggle('is-collapsed');
      trigger.setAttribute('aria-expanded', String(!collapsed));
      savedState[key] = collapsed;
      try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(savedState)); } catch (_) {}
    });
  });

  // 4. Starline Collapsed Icon Rail Interactions (Left Proxy Actions, Basemap Toggle & Right Quick-Open)
  document.querySelectorAll('[data-rail-proxy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.getAttribute('data-rail-proxy'));
      if (target) target.click();
    });
  });

  const railBmBtn = document.getElementById('btn-rail-basemap');
  if (railBmBtn) {
    railBmBtn.addEventListener('click', () => {
      const chk = document.getElementById('map-basemap-enabled');
      if (!chk) return;
      chk.checked = !chk.checked;
      chk.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  document.querySelectorAll('#right-rail-strip [data-rail-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-rail-section');
      if (typeof window.__tgisExpandRightDock === 'function') {
        window.__tgisExpandRightDock();
      }
      const card = document.querySelector(`#map-right-dock .ui-collapse[data-collapse-key="${key}"]`);
      if (card) {
        card.classList.remove('is-collapsed');
        const trig = card.querySelector('.ui-collapse-trigger');
        if (trig) trig.setAttribute('aria-expanded', 'true');
        savedState[key] = false;
        try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(savedState)); } catch (_) {}
        requestAnimationFrame(() => {
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
    });
  });

  // 5. Page 2 Layout: + Add Element Popover & 48px Right Icon Rail
  const layAddWrap = document.getElementById('layout-add-wrap');
  const layAddBtn = document.getElementById('btn-layout-add-menu');
  const layAddMenu = document.getElementById('layout-add-menu');
  const closeLayAddMenu = () => {
    if (!layAddMenu || !layAddBtn) return;
    layAddMenu.classList.add('hidden');
    layAddBtn.setAttribute('aria-expanded', 'false');
  };
  if (layAddBtn && layAddMenu) {
    layAddBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = layAddMenu.classList.contains('hidden');
      layAddMenu.classList.toggle('hidden', !willOpen);
      layAddBtn.setAttribute('aria-expanded', String(willOpen));
    });
    layAddMenu.addEventListener('click', (e) => {
      if (e.target.closest('button')) setTimeout(closeLayAddMenu, 0);
    });
    document.addEventListener('click', (e) => {
      if (layAddWrap && !layAddWrap.contains(e.target)) closeLayAddMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeLayAddMenu();
    });
  }

  // 5b. Page 2 Layout: 2-Tab Switcher (Element | Page & Map)
  const layTabBtns = Array.from(document.querySelectorAll('.layout-dock-tab[data-lay-tab]'));
  const layPaneEl = document.getElementById('layout-pane-el');
  const layPanePage = document.getElementById('layout-pane-page');
  const setLayoutDockTab = (tab) => {
    const isPage = tab === 'page';
    if (layPaneEl) layPaneEl.classList.toggle('hidden', isPage);
    if (layPanePage) layPanePage.classList.toggle('hidden', !isPage);
    layTabBtns.forEach((b) => {
      const active = b.getAttribute('data-lay-tab') === (isPage ? 'page' : 'el');
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
  };
  window.__tgisSetLayoutDockTab = setLayoutDockTab;
  layTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => setLayoutDockTab(btn.getAttribute('data-lay-tab')));
  });

  document.querySelectorAll('#layout-right-rail-strip [data-layout-rail-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-layout-rail-section');
      if (typeof window.__tgisExpandLayoutRightDock === 'function') {
        window.__tgisExpandLayoutRightDock();
      }
      setLayoutDockTab((key === 'layout_stack' || key === 'layout_selected_box') ? 'el' : 'page');
      const card = document.querySelector(`#layout-right-dock .ui-collapse[data-collapse-key="${key}"]`);
      if (card) {
        card.classList.remove('is-collapsed');
        const trig = card.querySelector('.ui-collapse-trigger');
        if (trig) trig.setAttribute('aria-expanded', 'true');
        savedState[key] = false;
        try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(savedState)); } catch (_) {}
        requestAnimationFrame(() => {
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
    });
  });
  // 6. Global Escape Key Handler for All Backdrop Modals
  const ESC_CLOSE_MODALS = [
    { modalId: 'cloud-conflict-modal', closeBtnId: 'btn-cloud-conflict-close' },
    { modalId: 'save-to-gpkg-modal', closeBtnId: 'btn-save-to-gpkg-close' },
    { modalId: 'new-gpkg-modal', closeBtnId: 'btn-new-gpkg-close' },
    { modalId: 'csv-import-modal', closeBtnId: 'btn-csv-import-close' },
    { modalId: 'new-layer-modal', closeBtnId: 'btn-new-layer-close' },
    { modalId: 'project-manage-modal', closeBtnId: 'btn-project-manage-close' },
    { modalId: 'layout-tpl-modal', closeBtnId: 'btn-layout-tpl-close' },
    { modalId: 'export-modal', closeBtnId: 'btn-export-modal-close' },
    { modalId: 'toolbox-modal', closeBtnId: 'btn-toolbox-close' },
    { modalId: 'gdrive-modal', closeBtnId: 'btn-gdrive-close' },
    { modalId: 'attr-modal', closeBtnId: 'btn-attr-close' }
  ];
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      const openModals = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]:not(.hidden)'));
      const activeModal = openModals[openModals.length - 1];
      if (activeModal) {
        const focusables = Array.from(activeModal.querySelectorAll(
          'button:not([disabled]):not(.hidden), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )).filter((el) => el.offsetParent !== null);
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (!activeModal.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
          } else if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }
    if (e.key !== 'Escape') return;
    for (let i = 0; i < ESC_CLOSE_MODALS.length; i++) {
      const item = ESC_CLOSE_MODALS[i];
      const modalEl = document.getElementById(item.modalId);
      if (modalEl && !modalEl.classList.contains('hidden')) {
        e.preventDefault();
        const closeBtn = document.getElementById(item.closeBtnId);
        if (closeBtn) closeBtn.click();
        else modalEl.classList.add('hidden');
        return;
      }
    }
  });

  // 7. Automatic Focus Management (Move focus into opened modal & restore trigger focus on close)
  if (typeof MutationObserver === 'function') {
    const modalFocusObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const el = m.target;
        if (!el || !el.classList) continue;
        const isHidden = el.classList.contains('hidden');
        if (!isHidden && !el.__tgisWasOpen) {
          el.__tgisWasOpen = true;
          el.__tgisPrevFocus = document.activeElement;
          requestAnimationFrame(() => {
            if (el.classList.contains('hidden') || el.contains(document.activeElement)) return;
            const first = el.querySelector(
              'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]):not(.hidden), [tabindex]:not([tabindex="-1"])'
            );
            if (first && first.offsetParent !== null) {
              try { first.focus(); } catch (_) {}
            }
          });
        } else if (isHidden && el.__tgisWasOpen) {
          el.__tgisWasOpen = false;
          const prev = el.__tgisPrevFocus;
          el.__tgisPrevFocus = null;
          if (prev && prev.isConnected && typeof prev.focus === 'function') {
            try { prev.focus(); } catch (_) {}
          }
        }
      }
    });
    document.querySelectorAll('[role="dialog"][aria-modal="true"]').forEach((dlg) => {
      dlg.__tgisWasOpen = !dlg.classList.contains('hidden');
      modalFocusObserver.observe(dlg, { attributes: true, attributeFilter: ['class'] });
    });
  }
})();
