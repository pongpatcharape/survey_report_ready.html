/* ============================================================================
 * TGIS Flight Index Module 5/5 — Flights List, Timeline Drawer, Importer, Modals, Listeners & Boot (js/flight/fi-ui.js)
 * ============================================================================ */
'use strict';

// ------------------------------------------------------------------------
// Strip Timeline Drawer (Zero-Emoji, Clean English)
// ------------------------------------------------------------------------
function renderTimelineDrawer() {
  const drawer = document.getElementById('timeline-drawer');
  const c = state.corridors.find((x) => x.key === state.selectedCorridorKey);
  if (!state.timelineOpen || !c) { drawer.classList.add('hidden'); return; }
  drawer.classList.remove('hidden');

  const idx = state.corridors.indexOf(c);
  document.getElementById('tl-title').textContent = `Line ${c.index} / ${state.corridors.length} (${c.lineId})`;
  document.getElementById('btn-tl-prev').disabled = idx <= 0;
  document.getElementById('btn-tl-next').disabled = idx >= state.corridors.length - 1;

  const pill = document.getElementById('tl-status-pill');
  const isChecked = !!state.checkedCorridors[c.key];
  if (isChecked) { pill.textContent = 'DONE'; pill.className = 'badge ok'; }
  else if (c.status === 'empty') { pill.textContent = 'EMPTY'; pill.className = 'badge danger'; }
  else if (c.status === 'gap') { pill.textContent = `${c.gaps.length} GAP`; pill.className = 'badge warn'; }
  else if (c.status === 'multi') { pill.textContent = `${c.segments.length} SEGS`; pill.className = 'badge multi'; }
  else { pill.textContent = 'OK'; pill.className = 'badge ok'; }

  const chkBtn = document.getElementById('btn-tl-check');
  chkBtn.textContent = isChecked ? 'Done' : 'Mark Done';
  chkBtn.className = 'btn xs' + (isChecked ? ' ok' : '');

  const isEW = state.axis !== 'NS';
  const axisOf = (pt) => (isEW ? pt[0] : pt[1]);
  let minA = Infinity, maxA = -Infinity;
  const expandA = (v) => { if (isFinite(v)) { if (v < minA) minA = v; if (v > maxA) maxA = v; } };
  if (state.projectArea && state.projectArea.bbox) {
    expandA(isEW ? state.projectArea.bbox[0] : state.projectArea.bbox[1]);
    expandA(isEW ? state.projectArea.bbox[2] : state.projectArea.bbox[3]);
  }
  if (c.p0 && c.p1) { expandA(axisOf(c.p0)); expandA(axisOf(c.p1)); }
  for (const cd of c.candidates) { expandA(cd.minT); expandA(cd.maxT); }
  for (const s of c.segments) { expandA(axisOf(s.startCoord)); expandA(axisOf(s.endCoord)); }
  if (!isFinite(minA) || maxA <= minA) { minA = 0; maxA = 1; }
  const padA = (maxA - minA) * 0.03;
  minA -= padA; maxA += padA;
  const toPct = (v) => Math.max(0, Math.min(100, ((v - minA) / (maxA - minA)) * 100));

  const body = document.getElementById('tl-body');
  body.innerHTML = '';

  // Row 0: Final Stitched Track + Clickable Gaps
  const resRow = document.createElement('div'); resRow.className = 'tl-row';
  resRow.innerHTML = '<div class="tl-row-lbl" style="color:var(--fg-main);font-weight:700;">Result</div>';
  const resTrack = document.createElement('div'); resTrack.className = 'tl-track'; resTrack.style.height = '25px';

  for (const seg of c.segments) {
    const l = toPct(axisOf(seg.startCoord)), r = toPct(axisOf(seg.endCoord));
    const bar = document.createElement('div');
    bar.className = 'tl-bar';
    bar.style.left = l.toFixed(2) + '%'; bar.style.width = Math.max(1.5, r - l).toFixed(2) + '%';
    bar.style.background = seg.color;
    bar.title = `${seg.flightName}: ${seg.startPt.name} -> ${seg.endPt.name}`;
    bar.innerHTML = `<span>${escHtml(seg.startPt.name)}</span><span>${escHtml(seg.endPt.name)}</span>`;
    bar.addEventListener('click', () => setMapSidebarTab('inspector'));
    resTrack.appendChild(bar);
  }

  for (const g of (c.gaps || [])) {
    const l = toPct(Math.min(axisOf(g.startCoord), axisOf(g.endCoord)));
    const r = toPct(Math.max(axisOf(g.startCoord), axisOf(g.endCoord)));
    const gBar = document.createElement('div');
    gBar.className = 'tl-gap-bar';
    gBar.style.left = l.toFixed(2) + '%'; gBar.style.width = Math.max(3, r - l).toFixed(2) + '%';
    gBar.textContent = `+ Fill (${g.label})`;
    gBar.addEventListener('click', () => fillGapSegment(c, g));
    resTrack.appendChild(gBar);
  }
  resRow.appendChild(resTrack);
  body.appendChild(resRow);

  // Rows 1..K: Stacked Source Flights
  const ov = state.lineOverrides[c.key] || {};
  const disabledSet = new Set(ov.disabledFlights || []);
  const flMap = new Map(state.flights.map((f) => [f.id, f]));
  const byFlight = new Map();
  for (const cd of c.candidates) { if (!byFlight.has(cd.flightId)) byFlight.set(cd.flightId, []); byFlight.get(cd.flightId).push(cd); }

  for (const [fid, cands] of byFlight.entries()) {
    const fl = flMap.get(fid); if (!fl) continue;
    const isOff = disabledSet.has(fid);
    const row = document.createElement('div'); row.className = 'tl-row'; row.style.opacity = isOff ? '0.4' : '1';
    const lbl = document.createElement('div'); lbl.className = 'tl-row-lbl';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !isOff;
    cb.addEventListener('change', () => {
      pushUndoSnapshot();
      const curOv = state.lineOverrides[c.key] || {};
      const nextDis = new Set(curOv.disabledFlights || []);
      if (cb.checked) nextDis.delete(fid); else nextDis.add(fid);
      state.lineOverrides[c.key] = { ...curOv, disabledFlights: [...nextDis], manualSegments: null };
      recomputeAndRender();
    });
    const sw = document.createElement('span'); sw.style.cssText = `width:9px;height:9px;border-radius:2px;background:${sanitizeCssColor(fl.color, '#2563eb')};flex-shrink:0;`;
    const nm = document.createElement('span'); nm.style.cssText = 'overflow:hidden;text-overflow:ellipsis;'; nm.textContent = fl.legendName; nm.title = fl.legendName;
    lbl.append(cb, sw, nm);

    const trk = document.createElement('div'); trk.className = 'tl-track';
    for (const cd of cands) {
      const l = toPct(cd.minT), r = toPct(cd.maxT);
      const bar = document.createElement('div'); bar.className = 'tl-bar';
      bar.style.left = l.toFixed(2) + '%'; bar.style.width = Math.max(1.5, r - l).toFixed(2) + '%';
      bar.style.background = fl.color; bar.style.opacity = '0.82';
      bar.innerHTML = `<span>${escHtml(cd.ptsOrdered[0].name)}</span><span>${escHtml(cd.ptsOrdered[cd.ptsOrdered.length - 1].name)}</span>`;
      trk.appendChild(bar);
    }
    row.append(lbl, trk);
    body.appendChild(row);
  }
}

function fillGapSegment(c, gap) {
  pushUndoSnapshot();
  let flId = document.getElementById('sel-draw-flight').value;
  if (!flId) flId = addManualFlight(true).id;
  const ms = ensureManualSegmentsForCorridor(c);
  const item = { segKey: FI.makeId('mseg'), isManual: true, flightId: flId, startCoord: [...gap.startCoord], endCoord: [...gap.endCoord], startName: 'LS_START', endName: 'LS_END' };
  normalizeManualSegmentEndpoints(item, state.axis);
  ms.push(item);
  setMapSidebarTab('inspector');
  recomputeAndRender();
  showToast('Gap filled — edit photo names in Inspector');
}

// ------------------------------------------------------------------------
// Flights List & Inspector
// ------------------------------------------------------------------------
function addManualFlight(skipUndo = false) {
  if (!skipUndo) pushUndoSnapshot();
  const code = state.projectArea ? state.projectArea.codeStr : '';
  const aircraft = document.getElementById('inp-aircraft').value.trim() || 'BC305';
  const sensor = document.getElementById('inp-sensor').value.trim() || 'L52';
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const fl = {
    id: FI.makeId('fl_man'), fileName: 'Manual', relativePath: '', fromFolder: false, isManualFlight: true,
    dateStr: ymd, fixTag: 'fix01', seq: '1',
    legendName: [ymd, aircraft, sensor, code || null, 'fix01', '1'].filter(Boolean).join('_'),
    bsNote: '', showInLegend: true, sortKey: `99999999_${state.flights.length}`,
    color: FI.FLIGHT_COLORS[state.flights.length % FI.FLIGHT_COLORS.length],
    enabled: true, points: [], strips: []
  };
  state.flights.push(fl);
  recomputeAndRender();
  return fl;
}

function renderDrawFlightDropdown() {
  const sel = document.getElementById('sel-draw-flight');
  const prev = sel.value;
  sel.innerHTML = '';
  if (!state.flights.length) { sel.innerHTML = '<option value="">Auto-create manual flight</option>'; return; }
  for (const fl of state.flights) {
    const o = document.createElement('option'); o.value = fl.id; o.textContent = fl.legendName;
    if (fl.id === prev) o.selected = true; sel.appendChild(o);
  }
  if (!sel.value && state.flights.length) sel.value = state.flights[state.flights.length - 1].id;
}

let colorRecomputeTimer = null;
function scheduleColorInputRecompute() {
  if (colorRecomputeTimer) clearTimeout(colorRecomputeTimer);
  colorRecomputeTimer = setTimeout(() => {
    colorRecomputeTimer = null;
    recomputeAndRender(true);
  }, 80);
}

function renderFlightList() {
  const list = document.getElementById('flight-list');
  if (!state.flights.length) { list.innerHTML = '<div class="muted" style="text-align:center;padding:18px 6px;">Drop EO or FlightLines files above</div>'; return; }
  list.innerHTML = '';
  state.flights.forEach((fl, idx) => {
    const isSolo = state.soloFlightId === fl.id;
    const card = document.createElement('div');
    card.className = 'flight-card' + (fl.enabled === false ? ' disabled' : '') + (isSolo ? ' solo-active' : '');

    const top = document.createElement('div'); top.className = 'flight-card-top';
    const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = fl.enabled !== false;
    chk.addEventListener('change', () => { fl.enabled = chk.checked; recomputeAndRender(); });
    const col = document.createElement('input'); col.type = 'color'; col.value = fl.color;
    col.addEventListener('input', () => { fl.color = col.value; scheduleColorInputRecompute(); });
    col.addEventListener('change', () => { if (colorRecomputeTimer) { clearTimeout(colorRecomputeTimer); colorRecomputeTimer = null; } fl.color = col.value; recomputeAndRender(false); });
    const nameIn = document.createElement('input'); nameIn.type = 'text'; nameIn.className = 'flight-name-in'; nameIn.value = fl.legendName;
    nameIn.addEventListener('change', () => {
      fl.legendName = nameIn.value.trim() || fl.fileName;
      renderLegend(); renderDrawFlightDropdown(); renderLineInspector(); renderTimelineDrawer(); scheduleAutoSave();
    });
    top.append(chk, col, nameIn);

    const ctrls = document.createElement('div'); ctrls.className = 'flight-card-ctrls';
    const btnSolo = document.createElement('button');
    btnSolo.type = 'button'; btnSolo.className = 'btn xs icon-only' + (isSolo ? ' active-toggle' : '');
    btnSolo.title = isSolo ? 'Exit Solo' : 'Solo Flight';
    btnSolo.innerHTML = '<svg class="ico" style="width:13px;height:13px;" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    btnSolo.addEventListener('click', () => {
      state.soloFlightId = isSolo ? '' : fl.id;
      renderFlightList(); updateQaBadges(); renderMapCanvas();
    });

    const fixSel = document.createElement('select'); fixSel.className = 'mini-select';
    const curFix = (fl.legendName.match(/_(fix[0-9a-zA-Z]*)/i) || ['', ''])[1].toLowerCase();
    const opts = [['', 'Base'], ['fix01', 'fix01'], ['fix02', 'fix02'], ['fix03', 'fix03'], ['fix04', 'fix04'], ['fix', 'fix']];
    if (curFix && !opts.some((x) => x[0] === curFix)) opts.push([curFix, curFix]);
    for (const [v, l] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === curFix) o.selected = true; fixSel.appendChild(o); }
    fixSel.addEventListener('change', () => {
      fl.fixTag = fixSel.value; fl.legendName = FI.applyFixTagToLegendName(fl.legendName, fixSel.value);
      nameIn.value = fl.legendName;
      renderLegend(); renderDrawFlightDropdown(); renderLineInspector(); renderTimelineDrawer(); scheduleAutoSave();
    });

    const bsIn = document.createElement('input'); bsIn.type = 'text'; bsIn.className = 'bs-in'; bsIn.value = fl.bsNote || ''; bsIn.placeholder = 'BS';
    bsIn.addEventListener('input', () => { fl.bsNote = bsIn.value; renderLegend(); scheduleAutoSave(); });

    const btnEoSt = document.createElement('button');
    btnEoSt.type = 'button';
    btnEoSt.className = 'btn xs' + (fl.eoStyle ? ' active-toggle' : '');
    btnEoSt.textContent = 'EO';
    btnEoSt.title = fl.eoStyle ? 'Custom EO Point Style (Click to Edit)' : 'Per-Flight EO Point Style (Inherits Global)';
    btnEoSt.addEventListener('click', () => openEoStyleModal('flight', fl.id));

    const bU = document.createElement('button'); bU.type = 'button'; bU.className = 'btn xs icon-only'; bU.textContent = '↑'; bU.disabled = idx === 0;
    bU.style.marginLeft = 'auto';
    bU.addEventListener('click', () => { pushUndoSnapshot(); [state.flights[idx - 1], state.flights[idx]] = [state.flights[idx], state.flights[idx - 1]]; recomputeAndRender(); });
    const bD = document.createElement('button'); bD.type = 'button'; bD.className = 'btn xs icon-only'; bD.textContent = '↓'; bD.disabled = idx === state.flights.length - 1;
    bD.addEventListener('click', () => { pushUndoSnapshot(); [state.flights[idx + 1], state.flights[idx]] = [state.flights[idx], state.flights[idx + 1]]; recomputeAndRender(); });
    const bX = document.createElement('button'); bX.type = 'button'; bX.className = 'btn xs icon-only danger'; bX.textContent = '×';
    bX.addEventListener('click', () => { pushUndoSnapshot(); state.flights.splice(idx, 1); recomputeAndRender(); });

    ctrls.append(btnSolo, fixSel, bsIn, btnEoSt, bU, bD, bX);
    card.append(top, ctrls);
    list.appendChild(card);
  });
}

function renderCorridorDropdown() {
  const sel = document.getElementById('sel-corridor');
  sel.innerHTML = '<option value="">Select line...</option>';
  for (const c of state.corridors) {
    const o = document.createElement('option'); o.value = c.key;
    const tag = state.checkedCorridors[c.key] ? '[DONE]' : (c.status === 'empty' ? '[EMPTY]' : (c.status === 'gap' ? '[GAP]' : (c.status === 'multi' ? `[${c.segments.length} SEGS]` : '[OK]')));
    const firstPhoto = (c.segments && c.segments.length && c.segments[0].startPt && c.segments[0].startPt.name) ? ` · ${c.segments[0].startPt.name}` : '';
    o.textContent = `Line ${c.index} (${c.lineId}${firstPhoto}) ${tag}`;
    if (c.key === state.selectedCorridorKey) o.selected = true;
    sel.appendChild(o);
  }
}

function normalizeManualSegmentEndpoints(item, axis) {
  if (!item || !item.isManual || !item.startCoord || !item.endCoord) return item;
  const aVal = axis === 'NS' ? Number(item.startCoord[1]) : Number(item.startCoord[0]);
  const bVal = axis === 'NS' ? Number(item.endCoord[1]) : Number(item.endCoord[0]);
  if (isFinite(aVal) && isFinite(bVal) && aVal > bVal) {
    const tmpC = item.startCoord; item.startCoord = item.endCoord; item.endCoord = tmpC;
    const tmpN = item.startName; item.startName = item.endName; item.endName = tmpN;
  }
  return item;
}

function ensureManualSegmentsForCorridor(c) {
  if (!state.lineOverrides[c.key]) state.lineOverrides[c.key] = {};
  const ov = state.lineOverrides[c.key];
  if (!Array.isArray(ov.manualSegments)) {
    ov.manualSegments = (c.segments || []).map((s) => (s.isManual ? {
      segKey: s.segKey || FI.makeId('mseg'), isManual: true, flightId: s.flightId,
      startCoord: [...s.startCoord], endCoord: [...s.endCoord],
      startName: s.startPt.name, endName: s.endPt.name
    } : {
      segKey: s.segKey || FI.makeId('eseg'), isManual: false, candId: s.candId, flightId: s.flightId,
      startIdx: s.startIdx, endIdx: s.endIdx,
      customStartName: s.customStartName, customEndName: s.customEndName
    }));
  }
  const seen = new Set();
  for (const m of ov.manualSegments) {
    if (!m) continue;
    if (!m.segKey || seen.has(m.segKey)) m.segKey = FI.makeId(m.isManual ? 'mseg' : 'eseg');
    seen.add(m.segKey);
  }
  return ov.manualSegments;
}

function findManualSegByKey(c, segKey) {
  const ms = ensureManualSegmentsForCorridor(c);
  const idx = ms.findIndex((m) => m && m.segKey === segKey);
  return { ms, idx, item: idx >= 0 ? ms[idx] : null };
}

function renderLineInspector() {
  const empty = document.getElementById('line-inspector-empty');
  const body = document.getElementById('line-inspector-body');
  const c = state.corridors.find((x) => x.key === state.selectedCorridorKey);
  if (!c) { empty.classList.remove('hidden'); body.classList.add('hidden'); return; }
  empty.classList.add('hidden'); body.classList.remove('hidden');
  document.getElementById('insp-line-badge').textContent = `Line ${c.index} (${c.lineId}) · ${c.segments.length} seg`;

  const flWrap = document.getElementById('insp-line-flights-wrap');
  const flBox = document.getElementById('insp-line-flights');
  flBox.innerHTML = '';
  const ov = state.lineOverrides[c.key] || {};
  const hasLineEo = !!ov.eoStyle;
  const eoBadge = document.getElementById('insp-eo-style-badge');
  if (eoBadge) {
    eoBadge.textContent = hasLineEo ? 'Custom' : 'Inherit';
    eoBadge.className = 'badge' + (hasLineEo ? ' multi' : '');
  }
  const eoResetBtn = document.getElementById('btn-insp-eo-reset');
  if (eoResetBtn) eoResetBtn.classList.toggle('hidden', !hasLineEo);

  const disabledSet = new Set(ov.disabledFlights || []);
  const flMap = new Map(state.flights.map((f) => [f.id, f]));
  const uniqueFids = [...new Set(c.candidates.map((cd) => cd.flightId))];
  flWrap.classList.toggle('hidden', uniqueFids.length === 0);

  for (const fid of uniqueFids) {
    const fl = flMap.get(fid); if (!fl) continue;
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;padding:3px 6px;border:1px solid var(--bd-hairline);border-radius:5px;background:#fff;cursor:pointer;';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !disabledSet.has(fid);
    cb.addEventListener('change', () => {
      pushUndoSnapshot();
      cancelInteractiveModes(false);
      const curOv = state.lineOverrides[c.key] || {};
      const nextDis = new Set(curOv.disabledFlights || []);
      if (cb.checked) nextDis.delete(fid); else nextDis.add(fid);
      state.lineOverrides[c.key] = { ...curOv, disabledFlights: [...nextDis], manualSegments: null };
      recomputeAndRender();
    });
    const sw = document.createElement('span'); sw.style.cssText = `width:12px;height:3.5px;border-radius:2px;background:${sanitizeCssColor(fl.color, '#2563eb')};flex-shrink:0;`;
    const lbl = document.createElement('span'); lbl.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;'; lbl.textContent = fl.legendName;
    row.append(cb, sw, lbl); flBox.appendChild(row);
  }

  document.getElementById('btn-add-eo-seg').classList.toggle('hidden', c.candidates.length === 0);
  const segWrap = document.getElementById('insp-segments-list');
  segWrap.innerHTML = '';
  if (!c.segments.length) {
    segWrap.innerHTML = '<div class="muted" style="text-align:center;padding:8px;">No segments. Use Draw 2-Pt or Fill Line.</div>';
    return;
  }

  // Count how many strips each flight has on this corridor so multi-strip flights are disambiguated clearly
  const stripCountByFlight = new Map();
  for (const cd of c.candidates) stripCountByFlight.set(cd.flightId, (stripCountByFlight.get(cd.flightId) || 0) + 1);

  c.segments.forEach((seg) => {
    const segKey = seg.segKey;
    const isPickingThisSeg = !!(state.pickMode && state.pickMode.corridorKey === c.key && state.pickMode.segKey === segKey);
    const card = document.createElement('div');
    card.className = 'seg-card';
    card.dataset.segKey = segKey;
    if (isPickingThisSeg) card.style.borderColor = 'var(--accent)';
    const hd = document.createElement('div'); hd.className = 'seg-card-hd';
    const sw = document.createElement('span'); sw.style.cssText = `width:11px;height:11px;border-radius:3px;background:${sanitizeCssColor(seg.color, '#2563eb')};flex-shrink:0;`;
    const flSel = document.createElement('select'); flSel.style.cssText = 'flex:1;min-height:24px;padding:2px 5px;font-size:11px;font-weight:600;';
    if (seg.isManual) {
      for (const fl of state.flights) {
        const o = document.createElement('option'); o.value = fl.id; o.textContent = `[Manual] ${fl.legendName}`;
        if (fl.id === seg.flightId) o.selected = true; flSel.appendChild(o);
      }
      flSel.addEventListener('change', () => {
        pushUndoSnapshot();
        const { item } = findManualSegByKey(c, segKey);
        if (!item) return;
        item.flightId = flSel.value;
        recomputeAndRender();
      });
    } else {
      for (const cand of c.candidates) {
        const fl = flMap.get(cand.flightId); if (!fl) continue;
        const o = document.createElement('option');
        o.value = cand.candId;
        if ((stripCountByFlight.get(cand.flightId) || 0) > 1 && cand.ptsOrdered.length) {
          const firstNm = cand.ptsOrdered[0].name || '';
          const lastNm = cand.ptsOrdered[cand.ptsOrdered.length - 1].name || '';
          o.textContent = `${fl.legendName} (${cand.ptsOrdered.length} pts: ${firstNm}–${lastNm})`;
        } else {
          o.textContent = fl.legendName;
        }
        if (cand.candId === seg.candId) o.selected = true;
        flSel.appendChild(o);
      }
      flSel.addEventListener('change', () => {
        pushUndoSnapshot();
        cancelInteractiveModes(false);
        const { item } = findManualSegByKey(c, segKey);
        const tc = c.candidates.find((cd) => cd.candId === flSel.value);
        if (!item || !tc) return;
        item.candId = tc.candId;
        item.flightId = tc.flightId;
        item.startIdx = 0;
        item.endIdx = tc.ptsOrdered.length - 1;
        delete item.customStartName;
        delete item.customEndName;
        recomputeAndRender();
      });
    }
    const bDel = document.createElement('button'); bDel.type = 'button'; bDel.className = 'btn xs danger icon-only'; bDel.textContent = '×';
    bDel.title = 'Remove segment';
    bDel.addEventListener('click', () => {
      pushUndoSnapshot();
      cancelInteractiveModes(false);
      const { ms, idx } = findManualSegByKey(c, segKey);
      if (idx >= 0) ms.splice(idx, 1);
      recomputeAndRender();
    });
    hd.append(sw, flSel, bDel); card.appendChild(hd);

    const makeEndRow = (tagTxt, endKey, ptObj, idxVal, maxIdx) => {
      const r = document.createElement('div'); r.className = 'end-row';
      const tag = document.createElement('span'); tag.style.cssText = 'font-size:10.5px;font-weight:600;color:var(--fg-muted);'; tag.textContent = tagTxt;
      const nIn = document.createElement('input'); nIn.type = 'text'; nIn.className = 'end-name-in'; nIn.value = ptObj.name;
      nIn.addEventListener('change', () => {
        pushUndoSnapshot();
        const { item } = findManualSegByKey(c, segKey);
        if (!item) return;
        if (item.isManual) { if (endKey === 'start') item.startName = nIn.value.trim(); else item.endName = nIn.value.trim(); }
        else { if (endKey === 'start') item.customStartName = nIn.value.trim(); else item.customEndName = nIn.value.trim(); }
        recomputeAndRender();
      });
      if (seg.isManual) {
        const bMove = document.createElement('button');
        bMove.type = 'button';
        const isActiveMove = isPickingThisSeg && state.pickMode.isManual && state.pickMode.end === endKey;
        bMove.className = 'btn xs' + (isActiveMove ? ' active-toggle' : '');
        bMove.textContent = 'Move';
        bMove.addEventListener('click', () => {
          cancelInteractiveModes(false);
          state.pickMode = { corridorKey: c.key, segKey, end: endKey, isManual: true };
          document.getElementById('map-viewport').classList.add('draw-cursor');
          document.getElementById('stage-banner-text').textContent = `Line ${c.index}: Click new ${endKey} point on map (drag to pan)`;
          document.getElementById('stage-banner').classList.remove('hidden');
          renderLineInspector();
          renderMapCanvas();
        });
        const acts = document.createElement('div');
        acts.className = 'end-row-actions';
        acts.append(document.createElement('span'), document.createElement('span'), bMove);
        r.append(tag, nIn, acts);
      } else {
        const pts = seg.ptsOrdered || [];
        const prevTargetIdx = idxVal - 1;
        const nextTargetIdx = idxVal + 1;
        const bP = document.createElement('button'); bP.type = 'button'; bP.className = 'btn xs icon-only'; bP.textContent = '‹';
        bP.dataset.stepDir = 'prev';
        bP.dataset.endKey = endKey;
        bP.disabled = (endKey === 'start' ? idxVal <= 0 : idxVal <= seg.startIdx);
        bP.title = bP.disabled
          ? (endKey === 'start' ? 'At first EO point of this strip' : 'Matches Start point')
          : `Step to ${pts[prevTargetIdx] ? pts[prevTargetIdx].name : ('#' + (prevTargetIdx + 1))}`;
        bP.addEventListener('click', () => {
          pushUndoSnapshot();
          const { item } = findManualSegByKey(c, segKey);
          if (!item || item.isManual) return;
          const curS = Number.isFinite(Number(item.startIdx)) ? Math.round(Number(item.startIdx)) : seg.startIdx;
          const curE = Number.isFinite(Number(item.endIdx)) ? Math.round(Number(item.endIdx)) : seg.endIdx;
          if (endKey === 'start') {
            item.startIdx = Math.max(0, curS - 1);
            item.endIdx = Math.max(item.startIdx, curE);
            delete item.customStartName;
          } else {
            item.startIdx = curS;
            item.endIdx = Math.max(curS, curE - 1);
            delete item.customEndName;
          }
          recomputeAndRender();
        });
        const bN = document.createElement('button'); bN.type = 'button'; bN.className = 'btn xs icon-only'; bN.textContent = '›';
        bN.dataset.stepDir = 'next';
        bN.dataset.endKey = endKey;
        bN.disabled = (endKey === 'start' ? idxVal >= seg.endIdx : idxVal >= maxIdx);
        bN.title = bN.disabled
          ? (endKey === 'start' ? 'Matches End point' : 'At last EO point of this strip')
          : `Step to ${pts[nextTargetIdx] ? pts[nextTargetIdx].name : ('#' + (nextTargetIdx + 1))}`;
        bN.addEventListener('click', () => {
          pushUndoSnapshot();
          const { item } = findManualSegByKey(c, segKey);
          if (!item || item.isManual) return;
          const curS = Number.isFinite(Number(item.startIdx)) ? Math.round(Number(item.startIdx)) : seg.startIdx;
          const curE = Number.isFinite(Number(item.endIdx)) ? Math.round(Number(item.endIdx)) : seg.endIdx;
          if (endKey === 'start') {
            item.startIdx = Math.min(curE, curS + 1);
            item.endIdx = curE;
            delete item.customStartName;
          } else {
            item.startIdx = curS;
            item.endIdx = Math.min(maxIdx, curE + 1);
            delete item.customEndName;
          }
          recomputeAndRender();
        });
        const bPk = document.createElement('button');
        bPk.type = 'button';
        const isActivePick = isPickingThisSeg && !state.pickMode.isManual && state.pickMode.end === endKey;
        bPk.className = 'btn xs ' + (isActivePick ? 'active-toggle' : 'soft');
        bPk.textContent = 'Pick';
        bPk.dataset.endKey = endKey;
        bPk.addEventListener('click', () => {
          cancelInteractiveModes(false);
          state.pickMode = { corridorKey: c.key, segKey, end: endKey, candId: seg.candId, isManual: false };
          document.getElementById('stage-banner-text').textContent = `Line ${c.index}: Click EO point for ${endKey} (drag to pan)`;
          document.getElementById('stage-banner').classList.remove('hidden');
          renderLineInspector();
          renderMapCanvas();
        });
        const acts = document.createElement('div');
        acts.className = 'end-row-actions';
        acts.append(bP, bN, bPk);
        r.append(tag, nIn, acts);
      }
      return r;
    };

    card.append(makeEndRow('Start', 'start', seg.startPt, seg.startIdx, seg.ptsOrdered.length - 1), makeEndRow('End', 'end', seg.endPt, seg.endIdx, seg.ptsOrdered.length - 1));
    segWrap.appendChild(card);
  });
}


// ------------------------------------------------------------------------
// Reference Polygons UI & Importer (Map, Layout & High-Res Export + Labels)
// ------------------------------------------------------------------------
const openRefPolyStyleIds = new Set();

function zoomMapToRefPolygon(lyr) {
  if (!lyr || !lyr.bbox) return;
  const [minLon, minLat, maxLon, maxLat] = lyr.bbox;
  const vp = document.getElementById('map-viewport');
  if (!vp) return;
  const w = vp.clientWidth || 800, h = vp.clientHeight || 600;
  const baseTf = createMapTransform(state.extent, w, h, { zoom: 1, panX: 0, panY: 0 });
  const a = baseTf.project(minLon, maxLat);
  const b = baseTf.project(maxLon, minLat);
  const bw = Math.max(12, Math.abs(b[0] - a[0]));
  const bh = Math.max(12, Math.abs(b[1] - a[1]));
  const z = Math.max(0.4, Math.min(20, Math.min((w * 0.78) / bw, (h * 0.78) / bh)));
  const mid = baseTf.project((minLon + maxLon) / 2, (minLat + maxLat) / 2);
  state.mapCam = {
    zoom: z,
    panX: -(mid[0] - w / 2) * z,
    panY: -(mid[1] - h / 2) * z
  };
  document.getElementById('map-zoom-label').textContent = Math.round(z * 100) + '%';
  renderMapCanvas();
}

function buildRefPolyCardEl(lyr, idx, contextMode) {
  const card = document.createElement('div');
  card.className = 'ref-poly-card' + (lyr.visible === false ? ' disabled' : '');
  card.dataset.refPolyId = lyr.id;

  const redrawRefPoly = (useRaf = false) => {
    if (useRaf) {
      if (state.mode === 'map') scheduleMapCanvasRender(); else scheduleLayoutCanvasRender();
    } else {
      if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    }
    scheduleAutoSave();
  };

  // Row 1: Visible Checkbox + Color + Name + Count + Delete
  const top = document.createElement('div');
  top.className = 'ref-poly-top';

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = lyr.visible !== false;
  cb.title = 'Show / Hide Reference Polygon';
  cb.addEventListener('change', () => {
    pushUndoSnapshot();
    lyr.visible = cb.checked;
    renderRefPolyLists();
    redrawRefPoly(false);
  });

  const colIn = document.createElement('input');
  colIn.type = 'color';
  colIn.value = /^#[0-9a-f]{6}$/i.test(lyr.strokeColor || '') ? lyr.strokeColor : '#7c3aed';
  colIn.title = 'Polygon Border & Fill Color';
  colIn.addEventListener('input', () => {
    lyr.strokeColor = colIn.value;
    lyr.fillColor = colIn.value;
    redrawRefPoly(true);
  });

  const nameIn = document.createElement('input');
  nameIn.type = 'text';
  nameIn.className = 'ref-poly-name-in';
  nameIn.value = lyr.name || '';
  nameIn.title = lyr.name || '';
  nameIn.addEventListener('change', () => {
    lyr.name = nameIn.value.trim() || `Reference ${idx + 1}`;
    nameIn.value = lyr.name;
    renderRefPolyLists();
    scheduleAutoSave();
  });

  const meta = document.createElement('span');
  meta.className = 'ref-poly-meta';
  meta.textContent = `${(lyr.features || []).length}`;
  meta.title = `${(lyr.features || []).length} polygon feature(s)`;

  const bDel = document.createElement('button');
  bDel.type = 'button';
  bDel.className = 'btn xs icon-only danger';
  bDel.textContent = '×';
  bDel.title = 'Remove Reference Polygon Layer';
  bDel.addEventListener('click', () => {
    pushUndoSnapshot();
    openRefPolyStyleIds.delete(lyr.id);
    state.refPolygons = state.refPolygons.filter((x) => x.id !== lyr.id);
    renderRefPolyLists();
    redrawRefPoly(false);
  });

  top.append(cb, colIn, nameIn, meta, bDel);

  // Row 2: Label Toggle + Label Field Select + Style Drawer Toggle + Zoom
  const ctrls = document.createElement('div');
  ctrls.className = 'ref-poly-ctrls';

  const btnLbl = document.createElement('button');
  btnLbl.type = 'button';
  btnLbl.className = 'btn xs' + (lyr.showLabels ? ' active-toggle' : '');
  btnLbl.textContent = 'Label';
  btnLbl.setAttribute('aria-pressed', String(!!lyr.showLabels));
  btnLbl.title = lyr.showLabels ? 'Hide Polygon Labels' : 'Show Polygon Labels';
  btnLbl.addEventListener('click', () => {
    pushUndoSnapshot();
    lyr.showLabels = !lyr.showLabels;
    renderRefPolyLists();
    redrawRefPoly(false);
  });

  const fieldSel = document.createElement('select');
  fieldSel.className = 'ref-poly-field-sel';
  fieldSel.title = 'Attribute Field for Polygon Labels';
  const fields = Array.isArray(lyr.labelFields) ? lyr.labelFields : [];
  if (!fields.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '(No fields)';
    fieldSel.appendChild(o);
    fieldSel.disabled = true;
  } else {
    for (const f of fields) {
      const o = document.createElement('option');
      o.value = f;
      o.textContent = f;
      if (f === lyr.labelField) o.selected = true;
      fieldSel.appendChild(o);
    }
  }
  fieldSel.addEventListener('change', () => {
    pushUndoSnapshot();
    lyr.labelField = fieldSel.value;
    if (!lyr.showLabels) lyr.showLabels = true;
    renderRefPolyLists();
    redrawRefPoly(false);
  });

  const styleOpenKey = `${contextMode}:${lyr.id}`;
  const isStyleOpen = openRefPolyStyleIds.has(styleOpenKey);
  const btnStyle = document.createElement('button');
  btnStyle.type = 'button';
  btnStyle.className = 'btn xs' + (isStyleOpen ? ' active-toggle' : '');
  btnStyle.textContent = 'Style';
  btnStyle.title = 'Polygon Fill, Stroke, Label Size & Layout Options';
  btnStyle.addEventListener('click', () => {
    if (openRefPolyStyleIds.has(styleOpenKey)) openRefPolyStyleIds.delete(styleOpenKey);
    else openRefPolyStyleIds.add(styleOpenKey);
    renderRefPolyLists();
  });

  ctrls.append(btnLbl, fieldSel, btnStyle);
  if (contextMode === 'map') {
    const bZoom = document.createElement('button');
    bZoom.type = 'button';
    bZoom.className = 'btn xs icon-only';
    bZoom.title = 'Zoom to Reference Polygon';
    bZoom.innerHTML = '<svg class="ico" style="width:12px;height:12px;" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
    bZoom.addEventListener('click', () => zoomMapToRefPolygon(lyr));
    ctrls.appendChild(bZoom);
  }

  // Optional Expandable Style Drawer
  const drawer = document.createElement('div');
  drawer.className = 'ref-poly-style-drawer' + (isStyleOpen ? '' : ' hidden');
  if (isStyleOpen) {
    const rowA = document.createElement('div');
    rowA.className = 'grid-2';

    const fFill = document.createElement('div'); fFill.className = 'field';
    const fillPct = Math.round((Number(lyr.fillOpacity) || 0) * 100);
    fFill.innerHTML = `<label class="field-lbl"><span>Fill Opacity</span><span>${fillPct}%</span></label>`;
    const rFill = document.createElement('input');
    rFill.type = 'range'; rFill.min = '0'; rFill.max = '60'; rFill.step = '5'; rFill.value = String(fillPct);
    rFill.addEventListener('input', () => {
      lyr.fillOpacity = Number(rFill.value) / 100;
      const sp = fFill.querySelector('.field-lbl span:last-child');
      if (sp) sp.textContent = rFill.value + '%';
      redrawRefPoly(true);
    });
    fFill.appendChild(rFill);

    const fSw = document.createElement('div'); fSw.className = 'field';
    const swVal = Number(lyr.strokeWidth) || 1.5;
    fSw.innerHTML = `<label class="field-lbl"><span>Border</span><span>${swVal.toFixed(1)}</span></label>`;
    const rSw = document.createElement('input');
    rSw.type = 'range'; rSw.min = '0.5'; rSw.max = '4.5'; rSw.step = '0.25'; rSw.value = String(swVal);
    rSw.addEventListener('input', () => {
      lyr.strokeWidth = parseFloat(rSw.value);
      const sp = fSw.querySelector('.field-lbl span:last-child');
      if (sp) sp.textContent = lyr.strokeWidth.toFixed(1);
      redrawRefPoly(true);
    });
    fSw.appendChild(rSw);
    rowA.append(fFill, fSw);

    const rowB = document.createElement('div');
    rowB.className = 'grid-2';

    const fDash = document.createElement('div'); fDash.className = 'field';
    fDash.innerHTML = '<label class="field-lbl">Line Style</label>';
    const sDash = document.createElement('select');
    for (const [v, t] of [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']]) {
      const o = document.createElement('option'); o.value = v; o.textContent = t;
      if ((lyr.strokeDash || 'solid') === v) o.selected = true;
      sDash.appendChild(o);
    }
    sDash.addEventListener('change', () => {
      pushUndoSnapshot();
      lyr.strokeDash = sDash.value;
      redrawRefPoly(false);
    });
    fDash.appendChild(sDash);

    const fLsz = document.createElement('div'); fLsz.className = 'field';
    const lsz = Number(lyr.labelSize) || 11;
    fLsz.innerHTML = `<label class="field-lbl"><span>Label Size</span><span>${lsz}</span></label>`;
    const rLsz = document.createElement('input');
    rLsz.type = 'range'; rLsz.min = '7'; rLsz.max = '24'; rLsz.step = '1'; rLsz.value = String(lsz);
    rLsz.addEventListener('input', () => {
      lyr.labelSize = Number(rLsz.value);
      const sp = fLsz.querySelector('.field-lbl span:last-child');
      if (sp) sp.textContent = String(lyr.labelSize);
      redrawRefPoly(true);
    });
    fLsz.appendChild(rLsz);
    rowB.append(fDash, fLsz);

    const rowC = document.createElement('div');
    rowC.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

    const lblColWrap = document.createElement('label');
    lblColWrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;font-size:10.5px;color:var(--fg-secondary);';
    lblColWrap.textContent = 'Text';
    const lblColIn = document.createElement('input');
    lblColIn.type = 'color';
    lblColIn.style.cssText = 'width:22px;height:22px;';
    lblColIn.value = /^#[0-9a-f]{6}$/i.test(lyr.labelColor || '') ? lyr.labelColor : '#1e293b';
    lblColIn.addEventListener('input', () => {
      lyr.labelColor = lblColIn.value;
      redrawRefPoly(true);
    });
    lblColWrap.appendChild(lblColIn);

    const boldWrap = document.createElement('label');
    boldWrap.className = 'check-row';
    const boldCb = document.createElement('input');
    boldCb.type = 'checkbox';
    boldCb.checked = lyr.labelBold !== false;
    boldCb.addEventListener('change', () => { lyr.labelBold = boldCb.checked; redrawRefPoly(false); });
    const boldSp = document.createElement('span'); boldSp.textContent = 'Bold';
    boldWrap.append(boldCb, boldSp);

    const layWrap = document.createElement('label');
    layWrap.className = 'check-row';
    layWrap.style.marginLeft = 'auto';
    const layCb = document.createElement('input');
    layCb.type = 'checkbox';
    layCb.checked = lyr.showOnLayout !== false;
    layCb.addEventListener('change', () => {
      pushUndoSnapshot();
      lyr.showOnLayout = layCb.checked;
      redrawRefPoly(false);
    });
    const laySp = document.createElement('span'); laySp.textContent = 'Layout/Export';
    layWrap.append(layCb, laySp);

    rowC.append(lblColWrap, boldWrap, layWrap);
    drawer.append(rowA, rowB, rowC);
  }

  card.append(top, ctrls, drawer);
  return card;
}

function renderRefPolyLists() {
  const polys = Array.isArray(state.refPolygons) ? state.refPolygons : [];
  const mapPanel = document.getElementById('ref-poly-panel');
  const mapCount = document.getElementById('ref-poly-count');
  const mapList = document.getElementById('ref-poly-list');
  if (mapCount) mapCount.textContent = String(polys.length);
  if (mapPanel) mapPanel.classList.toggle('hidden', polys.length === 0);
  if (mapList) {
    mapList.innerHTML = '';
    polys.forEach((lyr, idx) => mapList.appendChild(buildRefPolyCardEl(lyr, idx, 'map')));
  }

  const layCount = document.getElementById('layout-ref-poly-count');
  const layList = document.getElementById('layout-ref-poly-list');
  if (layCount) layCount.textContent = String(polys.length);
  if (layList) {
    layList.innerHTML = '';
    if (!polys.length) {
      layList.innerHTML = '<div class="muted" style="font-size:11px;text-align:center;padding:6px 2px;">Import .shp / .zip / .geojson / .kml to display on Layout &amp; Export</div>';
    } else {
      polys.forEach((lyr, idx) => layList.appendChild(buildRefPolyCardEl(lyr, idx, 'layout')));
    }
  }
}

function maybeConvertUtmCoord(pt, utmZone) {
  const z = Number(utmZone) === 48 ? 48 : (Number(utmZone) === 47 ? 47 : getActiveUtmZone());
  const x = Number(pt && pt[0]), y = Number(pt && pt[1]);
  if (!isFinite(x) || !isFinite(y)) return null;
  if (Math.abs(x) > 180 || Math.abs(y) > 90) {
    if (window.TGISGeo && typeof window.TGISGeo.convertCoordIfUtm === 'function') {
      const ll = window.TGISGeo.convertCoordIfUtm([x, y], z);
      return (ll && isFinite(ll[0]) && isFinite(ll[1])) ? ll : null;
    }
    if (window.TGISGeo && typeof window.TGISGeo.utmToWgs84 === 'function') {
      const ll = window.TGISGeo.utmToWgs84(x, y, z);
      return (ll && isFinite(ll[0]) && isFinite(ll[1])) ? ll : null;
    }
  }
  return [x, y];
}

function extractPolygonFeaturesFromGeoJson(obj) {
  const out = [];
  const activeZone = getActiveUtmZone();
  const collectGeom = (geom, props) => {
    if (!geom || !geom.type) return;
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      const rings = geom.coordinates
        .map((ring) => (Array.isArray(ring) ? ring.map((pt) => maybeConvertUtmCoord(pt, activeZone)).filter(Boolean) : []))
        .filter((r) => r.length >= 3);
      if (rings.length) out.push({ type: 'Feature', properties: props || {}, geometry: { type: 'Polygon', coordinates: rings } });
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      const polys = geom.coordinates
        .map((poly) => (Array.isArray(poly) ? poly.map((ring) => (Array.isArray(ring) ? ring.map((pt) => maybeConvertUtmCoord(pt, activeZone)).filter(Boolean) : [])).filter((r) => r.length >= 3) : []))
        .filter((p) => p.length > 0);
      if (polys.length) out.push({ type: 'Feature', properties: props || {}, geometry: { type: 'MultiPolygon', coordinates: polys } });
    } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach((g) => collectGeom(g, props));
    }
  };
  if (!obj || typeof obj !== 'object') return out;
  if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
    obj.features.forEach((f) => { if (f && f.geometry) collectGeom(f.geometry, f.properties || {}); });
  } else if (obj.type === 'Feature' && obj.geometry) {
    collectGeom(obj.geometry, obj.properties || {});
  } else if (obj.type === 'Polygon' || obj.type === 'MultiPolygon' || obj.type === 'GeometryCollection') {
    collectGeom(obj, {});
  }
  return out;
}

function pushRefPolygonLayerFromParsed(name, features, styleHint) {
  if (!Array.isArray(features) || !features.length) return 0;
  const idx = state.refPolygons.length;
  const layer = normalizeRefPolygonLayer({
    name: String(name || `Reference ${idx + 1}`).replace(/\.[^.]+$/, ''),
    strokeColor: (styleHint && styleHint.strokeColor) || undefined,
    fillColor: (styleHint && styleHint.fillColor) || (styleHint && styleHint.strokeColor) || undefined,
    fillOpacity: (styleHint && isFinite(styleHint.fillOpacity)) ? styleHint.fillOpacity : 0.10,
    showOnLayout: true,
    features
  }, idx);
  if (!layer.features.length) return 0;
  state.refPolygons.push(layer);
  return layer.features.length;
}

async function extractPolygonLayersFromGpkgBytes(arrayBuffer, fallbackName) {
  const out = [];
  if (!window.TGISIO || typeof window.TGISIO.ensureSqlJs !== 'function' || !window.TGISGeo) return out;
  const SQL = await window.TGISIO.ensureSqlJs();
  const db = new SQL.Database(new Uint8Array(arrayBuffer));
  try {
    const tblRes = db.exec(`
      SELECT c.table_name, c.identifier, c.description, g.column_name, COALESCE(g.srs_id, c.srs_id, 4326) AS srs_id
      FROM gpkg_contents c
      JOIN gpkg_geometry_columns g ON c.table_name = g.table_name
      WHERE c.data_type = 'features';
    `);
    if (!tblRes.length || !tblRes[0].values.length) return out;
    const activeZone = getActiveUtmZone();
    for (const row of tblRes[0].values) {
      const [tableName, identifier, description, geomCol, rawSrsId] = row;
      const srsId = Number(rawSrsId) || 4326;
      const utmZone = (srsId === 24048 || srsId === 32648) ? 48 : ((srsId === 24047 || srsId === 32647) ? 47 : activeZone);
      const qTbl = window.TGISIO.quoteSqlIdent ? window.TGISIO.quoteSqlIdent(tableName) : `"${String(tableName).replace(/"/g, '""')}"`;
      const qRes = db.exec(`SELECT * FROM ${qTbl};`);
      if (!qRes.length) continue;
      const cols = qRes[0].columns;
      const geomIdx = cols.findIndex((c) => String(c).toLowerCase() === String(geomCol).toLowerCase());
      if (geomIdx < 0) continue;
      const feats = [];
      for (const vals of qRes[0].values) {
        const decoded = window.TGISGeo.decodeGeoPackageGeometry(vals[geomIdx]);
        const norm = window.TGISGeo.normalizeGeometry(decoded, { utmZone, srsId });
        if (!norm || (norm.type !== 'Polygon' && norm.type !== 'MultiPolygon')) continue;
        const props = {};
        for (let ci = 0; ci < cols.length; ci++) {
          if (ci === geomIdx) continue;
          const cn = String(cols[ci] || '');
          if (!cn || cn.toLowerCase() === 'fid' || cn.toLowerCase() === 'ogc_fid') continue;
          if (vals[ci] !== null && vals[ci] !== undefined) props[cn] = vals[ci];
        }
        feats.push({ type: 'Feature', properties: props, geometry: norm });
      }
      if (feats.length) {
        out.push({
          name: String(description || identifier || tableName || fallbackName || 'GeoPackage'),
          features: feats
        });
      }
    }
  } finally {
    db.close();
  }
  return out;
}

async function importReferencePolygonFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return 0;
  const zipFiles = [], jsonFiles = [], kmlFiles = [], kmzFiles = [], gpkgFiles = [];
  const looseShp = { shp: [], dbf: [], prj: [], cpg: [] };
  for (const f of files) {
    const l = f.name.toLowerCase();
    if (l.endsWith('.zip')) zipFiles.push(f);
    else if (l.endsWith('.gpkg')) gpkgFiles.push(f);
    else if (l.endsWith('.geojson') || l.endsWith('.json')) jsonFiles.push(f);
    else if (l.endsWith('.kml')) kmlFiles.push(f);
    else if (l.endsWith('.kmz')) kmzFiles.push(f);
    else if (l.endsWith('.shp')) looseShp.shp.push(f);
    else if (l.endsWith('.dbf')) looseShp.dbf.push(f);
    else if (l.endsWith('.prj')) looseShp.prj.push(f);
    else if (l.endsWith('.cpg')) looseShp.cpg.push(f);
  }

  let addedLayers = 0, addedFeats = 0;
  const beforeLen = state.refPolygons.length;
  const recordUndoOnce = () => { if (addedLayers === 0) pushUndoSnapshot(); };

  const activeZone = getActiveUtmZone();
  for (const zf of zipFiles) {
    try {
      const parsedZip = await window.TGISIO.parseShapefileZip(await zf.arrayBuffer(), zf.name, activeZone);
      const layers = Array.isArray(parsedZip) ? parsedZip : ((parsedZip && parsedZip.layers) || []);
      for (const lyr of layers) {
        if (lyr && lyr.geometryType === 'polygon' && Array.isArray(lyr.features) && lyr.features.length) {
          recordUndoOnce();
          const n = pushRefPolygonLayerFromParsed(lyr.name || zf.name, lyr.features, lyr.style);
          if (n > 0) { addedLayers++; addedFeats += n; }
        }
      }
    } catch (err) { showToast(`Polygon ZIP error (${zf.name}): ` + err.message); }
  }

  for (const sf of looseShp.shp) {
    try {
      const stem = sf.name.replace(/\.shp$/i, '').toLowerCase();
      const mate = (arr, ext) => arr.find((x) => x.name.replace(new RegExp(`\\.${ext}$`, 'i'), '').toLowerCase() === stem);
      const dbfF = mate(looseShp.dbf, 'dbf'), prjF = mate(looseShp.prj, 'prj'), cpgF = mate(looseShp.cpg, 'cpg');
      const parsed = window.TGISIO.parseSingleShapefileAsync
        ? await window.TGISIO.parseSingleShapefileAsync(
            new Uint8Array(await sf.arrayBuffer()), dbfF ? new Uint8Array(await dbfF.arrayBuffer()) : null,
            prjF ? await prjF.text() : '', cpgF ? await cpgF.text() : '', sf.name.replace(/\.shp$/i, ''), activeZone
          )
        : window.TGISIO.parseSingleShapefile(
            new Uint8Array(await sf.arrayBuffer()), dbfF ? new Uint8Array(await dbfF.arrayBuffer()) : null,
            prjF ? await prjF.text() : '', cpgF ? await cpgF.text() : '', sf.name.replace(/\.shp$/i, ''), activeZone
          );
      if (parsed && parsed.geometryType === 'polygon' && Array.isArray(parsed.features) && parsed.features.length) {
        recordUndoOnce();
        const n = pushRefPolygonLayerFromParsed(parsed.name || sf.name, parsed.features, parsed.style);
        if (n > 0) { addedLayers++; addedFeats += n; }
      }
    } catch (err) { showToast(`Polygon SHP error (${sf.name}): ` + err.message); }
  }

  for (const jf of jsonFiles) {
    try {
      const obj = JSON.parse(await jf.text());
      if (obj && obj.type === 'tgis-flight-index-v1') continue;
      if (obj && Array.isArray(obj.layers)) {
        for (const lyr of obj.layers) {
          if (!lyr || !Array.isArray(lyr.features)) continue;
          const feats = extractPolygonFeaturesFromGeoJson({ type: 'FeatureCollection', features: lyr.features });
          if (feats.length) {
            recordUndoOnce();
            const n = pushRefPolygonLayerFromParsed(lyr.name || jf.name, feats);
            if (n > 0) { addedLayers++; addedFeats += n; }
          }
        }
      } else {
        const feats = extractPolygonFeaturesFromGeoJson(obj);
        if (feats.length) {
          recordUndoOnce();
          const n = pushRefPolygonLayerFromParsed(jf.name, feats);
          if (n > 0) { addedLayers++; addedFeats += n; }
        }
      }
    } catch (err) { showToast(`GeoJSON error (${jf.name}): ` + err.message); }
  }

  for (const gf of gpkgFiles) {
    try {
      const gLayers = await extractPolygonLayersFromGpkgBytes(await gf.arrayBuffer(), gf.name);
      for (const gl of gLayers) {
        recordUndoOnce();
        const n = pushRefPolygonLayerFromParsed(gl.name || gf.name, gl.features);
        if (n > 0) { addedLayers++; addedFeats += n; }
      }
    } catch (err) { showToast(`GPKG error (${gf.name}): ` + err.message); }
  }

  for (const kf of kmlFiles) {
    try {
      const parsed = window.TGISIO.parseKmlText(await kf.text(), kf.name);
      const layers = Array.isArray(parsed) ? parsed : ((parsed && parsed.layers) || []);
      for (const lyr of layers) {
        if (lyr && lyr.geometryType === 'polygon' && Array.isArray(lyr.features) && lyr.features.length) {
          recordUndoOnce();
          const n = pushRefPolygonLayerFromParsed(lyr.name || kf.name, lyr.features, lyr.style);
          if (n > 0) { addedLayers++; addedFeats += n; }
        }
      }
    } catch (err) { showToast(`KML error (${kf.name}): ` + err.message); }
  }

  for (const kmzF of kmzFiles) {
    try {
      const parsed = await window.TGISIO.parseKmzBytes(await kmzF.arrayBuffer(), kmzF.name);
      const layers = Array.isArray(parsed) ? parsed : ((parsed && parsed.layers) || []);
      for (const lyr of layers) {
        if (lyr && lyr.geometryType === 'polygon' && Array.isArray(lyr.features) && lyr.features.length) {
          recordUndoOnce();
          const n = pushRefPolygonLayerFromParsed(lyr.name || kmzF.name, lyr.features, lyr.style);
          if (n > 0) { addedLayers++; addedFeats += n; }
        }
      }
    } catch (err) { showToast(`KMZ error (${kmzF.name}): ` + err.message); }
  }

  if (addedLayers > 0) {
    state.showRefPolygons = true;
    const chk = document.getElementById('chk-show-ref-polys');
    if (chk) chk.checked = true;
    if (!state.corridors.length && !state.projectArea && !state.plannedLines.length) {
      const rpExt = computeRefPolygonsExtent(state.refPolygons, state.frameMargin);
      if (rpExt) state.extent = rpExt;
      state.mapCam = { zoom: 1, panX: 0, panY: 0 };
    }
    renderRefPolyLists();
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
    showToast(`Imported ${addedLayers} ref polygon layer${addedLayers > 1 ? 's' : ''} (${addedFeats} polygons)`);
  } else if (state.refPolygons.length === beforeLen) {
    showToast('No Polygon geometries found in selected file(s)');
  }
  return addedFeats;
}

// ------------------------------------------------------------------------
// File Importer
// ------------------------------------------------------------------------
async function handleImportedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const txtFiles = [], zipFiles = [], jsonFiles = [], kmlFiles = [], kmzFiles = [];
  const looseShp = { shp: [], dbf: [], prj: [], cpg: [] };
  for (const f of files) {
    const l = f.name.toLowerCase();
    if (l.endsWith('.json') || l.endsWith('.geojson')) jsonFiles.push(f);
    else if (l.endsWith('.zip')) zipFiles.push(f);
    else if (l.endsWith('.kml')) kmlFiles.push(f);
    else if (l.endsWith('.kmz')) kmzFiles.push(f);
    else if (l.endsWith('.shp')) looseShp.shp.push(f);
    else if (l.endsWith('.dbf')) looseShp.dbf.push(f);
    else if (l.endsWith('.prj')) looseShp.prj.push(f);
    else if (l.endsWith('.cpg')) looseShp.cpg.push(f);
    else if (l.endsWith('.txt') || l.endsWith('.csv') || l.endsWith('.eo')) txtFiles.push(f);
  }

  let addedRefPolys = 0;
  for (const jf of jsonFiles) {
    try {
      const parsed = JSON.parse(await jf.text());
      if (parsed && parsed.type === 'tgis-flight-index-v1') { loadProjectPayload(parsed); showToast(`Loaded ${jf.name}`); return; }
      const polyFeats = extractPolygonFeaturesFromGeoJson(parsed);
      if (polyFeats.length) {
        addedRefPolys += pushRefPolygonLayerFromParsed(jf.name, polyFeats);
      }
    } catch (_) {}
  }

  let addedShp = 0;
  const activeZone = getActiveUtmZone();
  for (const zf of zipFiles) {
    try {
      const parsedZip = await window.TGISIO.parseShapefileZip(await zf.arrayBuffer(), zf.name, activeZone);
      const layers = Array.isArray(parsedZip) ? parsedZip : ((parsedZip && parsedZip.layers) || []);
      for (const lyr of layers) {
        if (lyr && lyr.geometryType === 'line') {
          const ex = FI.extractPlannedLinesFromFeatures(lyr.features);
          state.plannedLines.push(...ex); addedShp += ex.length; state.plannedSourceName = zf.name;
        } else if (lyr && lyr.geometryType === 'polygon' && Array.isArray(lyr.features) && lyr.features.length) {
          addedRefPolys += pushRefPolygonLayerFromParsed(lyr.name || zf.name, lyr.features, lyr.style);
        }
      }
    } catch (err) { showToast('ZIP import failed: ' + err.message); }
  }
  for (const sf of looseShp.shp) {
    try {
      const stem = sf.name.replace(/\.shp$/i, '').toLowerCase();
      const mate = (arr, ext) => arr.find((x) => x.name.replace(new RegExp(`\\.${ext}$`, 'i'), '').toLowerCase() === stem);
      const dbfF = mate(looseShp.dbf, 'dbf'), prjF = mate(looseShp.prj, 'prj'), cpgF = mate(looseShp.cpg, 'cpg');
      const parsed = window.TGISIO.parseSingleShapefileAsync
        ? await window.TGISIO.parseSingleShapefileAsync(
            new Uint8Array(await sf.arrayBuffer()), dbfF ? new Uint8Array(await dbfF.arrayBuffer()) : null,
            prjF ? await prjF.text() : '', cpgF ? await cpgF.text() : '', sf.name.replace(/\.shp$/i, ''), activeZone
          )
        : window.TGISIO.parseSingleShapefile(
            new Uint8Array(await sf.arrayBuffer()), dbfF ? new Uint8Array(await dbfF.arrayBuffer()) : null,
            prjF ? await prjF.text() : '', cpgF ? await cpgF.text() : '', sf.name.replace(/\.shp$/i, ''), activeZone
          );
      if (parsed && parsed.geometryType === 'line') {
        const ex = FI.extractPlannedLinesFromFeatures(parsed.features);
        state.plannedLines.push(...ex); addedShp += ex.length; state.plannedSourceName = sf.name;
      } else if (parsed && parsed.geometryType === 'polygon' && Array.isArray(parsed.features) && parsed.features.length) {
        addedRefPolys += pushRefPolygonLayerFromParsed(parsed.name || sf.name, parsed.features, parsed.style);
      }
    } catch (err) { showToast(`SHP error (${sf.name}): ` + err.message); }
  }
  for (const kf of kmlFiles) {
    try {
      const parsed = window.TGISIO.parseKmlText(await kf.text(), kf.name);
      const layers = Array.isArray(parsed) ? parsed : ((parsed && parsed.layers) || []);
      for (const lyr of layers) {
        if (lyr && lyr.geometryType === 'polygon' && Array.isArray(lyr.features) && lyr.features.length) {
          addedRefPolys += pushRefPolygonLayerFromParsed(lyr.name || kf.name, lyr.features, lyr.style);
        }
      }
    } catch (err) { showToast(`KML error (${kf.name}): ` + err.message); }
  }
  for (const kmzF of kmzFiles) {
    try {
      const parsed = await window.TGISIO.parseKmzBytes(await kmzF.arrayBuffer(), kmzF.name);
      const layers = Array.isArray(parsed) ? parsed : ((parsed && parsed.layers) || []);
      for (const lyr of layers) {
        if (lyr && lyr.geometryType === 'polygon' && Array.isArray(lyr.features) && lyr.features.length) {
          addedRefPolys += pushRefPolygonLayerFromParsed(lyr.name || kmzF.name, lyr.features, lyr.style);
        }
      }
    } catch (err) { showToast(`KMZ error (${kmzF.name}): ` + err.message); }
  }
  if (addedShp > 0) updateShpStatusUI();

  let addedFl = 0, totalPts = 0;
  const prefixCfg = { aircraft: document.getElementById('inp-aircraft').value.trim(), sensor: document.getElementById('inp-sensor').value.trim(), sheets: state.projectArea ? state.projectArea.codeStr : '' };
  for (const tf of txtFiles) {
    try {
      const pts = FI.parseEoText(await tf.text(), activeZone);
      if (!pts.length) continue;
      const meta = FI.extractFlightMeta(tf.name, tf.webkitRelativePath || tf.name, prefixCfg);
      state.flights.push({
        id: FI.makeId('fl'), fileName: meta.fileName, relativePath: meta.relativePath, fromFolder: meta.fromFolder, isManualFlight: false,
        dateStr: meta.dateStr, fixTag: meta.fixTag, seq: meta.seq, legendName: meta.legendName, bsNote: '', showInLegend: true,
        sortKey: meta.sortKey, color: FI.FLIGHT_COLORS[state.flights.length % FI.FLIGHT_COLORS.length], enabled: true,
        points: pts, strips: FI.segmentEoPoints(pts)
      });
      addedFl++; totalPts += pts.length;
    } catch (_) {}
  }
  if (addedFl > 0) {
    state.flights.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    state.flights.forEach((f, i) => { f.color = FI.FLIGHT_COLORS[i % FI.FLIGHT_COLORS.length]; });
  }
  if (!state.sheetsManuallyEdited && (addedFl > 0 || addedShp > 0)) {
    autoDetectSheets();
    if (state.projectArea && state.projectArea.codeStr) applyPrefixToBareFlights(false);
  }
  if (addedRefPolys > 0) state.showRefPolygons = true;
  recomputeAndRender();
  if (addedFl || addedShp || addedRefPolys) {
    const parts = [];
    if (addedFl) parts.push(`${addedFl} flights (${totalPts.toLocaleString()} pts)`);
    if (addedShp) parts.push(`${addedShp} lines`);
    if (addedRefPolys) parts.push(`${addedRefPolys} ref polygons`);
    showToast(`Imported ${parts.join(', ')}`);
  }
}

function applyPrefixToBareFlights(forceAll = false) {
  const mid = [document.getElementById('inp-aircraft').value.trim(), document.getElementById('inp-sensor').value.trim(), state.projectArea ? state.projectArea.codeStr : document.getElementById('inp-sheet-codes').value.trim()].filter(Boolean);
  for (const fl of state.flights) {
    if (!forceAll && fl.fromFolder) continue;
    if (fl.dateStr && mid.length) fl.legendName = [fl.dateStr, ...mid, fl.fixTag || null, fl.seq || '1'].filter(Boolean).join('_');
  }
  renderFlightList(); renderLegend(); renderDrawFlightDropdown(); scheduleAutoSave();
}

function updateShpStatusUI() {
  const txt = document.getElementById('shp-status-text'), btn = document.getElementById('btn-clear-shp');
  if (state.plannedLines.length) { txt.textContent = `FlightLines: ${state.plannedLines.length} lines`; btn.classList.remove('hidden'); }
  else { txt.textContent = 'FlightLines: None'; btn.classList.add('hidden'); }
}

async function collectDroppedFiles(dt) {
  const items = dt.items;
  if (!items || !items.length || !items[0].webkitGetAsEntry) return Array.from(dt.files || []);
  const out = [];
  async function walk(entry, pfx) {
    if (entry.isFile) {
      await new Promise((res) => entry.file((f) => { try { Object.defineProperty(f, 'webkitRelativePath', { value: pfx ? `${pfx}/${f.name}` : f.name }); } catch (_) {} out.push(f); res(); }, res));
    } else if (entry.isDirectory) {
      const reader = entry.createReader(), all = [];
      await new Promise((res) => { function b() { reader.readEntries((l) => { if (!l.length) res(); else { all.push(...l); b(); } }, res); } b(); });
      for (const ch of all) await walk(ch, pfx ? `${pfx}/${entry.name}` : entry.name);
    }
  }
  for (let i = 0; i < items.length; i++) { const e = items[i].webkitGetAsEntry(); if (e) await walk(e, ''); }
  return out;
}


// ------------------------------------------------------------------------
// Modals: Legend Table & Cloud Hub
// ------------------------------------------------------------------------
function openLegendModal() {
  document.getElementById('modal-legend-title').value = state.legendTitle;
  document.getElementById('modal-legend-note').value = state.legendNote;
  renderLegendModalTable();
  document.getElementById('legend-modal').classList.remove('hidden');
}

function renderLegendModalTable() {
  const tbody = document.getElementById('legend-modal-tbody');
  tbody.innerHTML = '';
  state.flights.forEach((fl, idx) => {
    const tr = document.createElement('tr');
    const tdS = document.createElement('td'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = fl.showInLegend !== false;
    cb.addEventListener('change', () => { fl.showInLegend = cb.checked; renderLegend(); scheduleAutoSave(); }); tdS.appendChild(cb);
    const tdC = document.createElement('td'); const col = document.createElement('input'); col.type = 'color'; col.value = fl.color;
    col.addEventListener('input', () => { fl.color = col.value; scheduleColorInputRecompute(); });
    col.addEventListener('change', () => { if (colorRecomputeTimer) { clearTimeout(colorRecomputeTimer); colorRecomputeTimer = null; } fl.color = col.value; recomputeAndRender(false); }); tdC.appendChild(col);
    const tdN = document.createElement('td'); const nIn = document.createElement('input'); nIn.type = 'text'; nIn.value = fl.legendName; nIn.style.cssText = 'font-family:var(--font-mono);font-weight:600;';
    nIn.addEventListener('input', () => { fl.legendName = nIn.value; renderLegend(); renderFlightList(); scheduleAutoSave(); }); tdN.appendChild(nIn);
    const tdF = document.createElement('td'); const fSel = document.createElement('select');
    const curFix = (fl.legendName.match(/_(fix[0-9a-zA-Z]*)/i) || ['', ''])[1].toLowerCase();
    [['', 'Base'], ['fix01', 'fix01'], ['fix02', 'fix02'], ['fix03', 'fix03'], ['fix04', 'fix04'], ['fix', 'fix']].forEach(([v, l]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === curFix) o.selected = true; fSel.appendChild(o);
    });
    fSel.addEventListener('change', () => { fl.fixTag = fSel.value; fl.legendName = FI.applyFixTagToLegendName(fl.legendName, fSel.value); nIn.value = fl.legendName; renderLegend(); renderFlightList(); scheduleAutoSave(); });
    tdF.appendChild(fSel);
    const tdB = document.createElement('td'); const bIn = document.createElement('input'); bIn.type = 'text'; bIn.value = fl.bsNote || ''; bIn.placeholder = 'BS01';
    bIn.addEventListener('input', () => { fl.bsNote = bIn.value; renderLegend(); renderFlightList(); scheduleAutoSave(); }); tdB.appendChild(bIn);
    const tdE = document.createElement('td');
    const bEo = document.createElement('button');
    bEo.type = 'button';
    bEo.className = 'btn xs' + (fl.eoStyle ? ' active-toggle' : '');
    bEo.textContent = fl.eoStyle ? 'Custom' : 'Inherit';
    bEo.addEventListener('click', () => openEoStyleModal('flight', fl.id));
    tdE.appendChild(bEo);
    const tdO = document.createElement('td'); tdO.style.whiteSpace = 'nowrap';
    const bU = document.createElement('button'); bU.type = 'button'; bU.className = 'btn xs icon-only'; bU.textContent = '↑'; bU.disabled = idx === 0;
    bU.addEventListener('click', () => { pushUndoSnapshot(); [state.flights[idx - 1], state.flights[idx]] = [state.flights[idx], state.flights[idx - 1]]; recomputeAndRender(); renderLegendModalTable(); });
    const bD = document.createElement('button'); bD.type = 'button'; bD.className = 'btn xs icon-only'; bD.textContent = '↓'; bD.disabled = idx === state.flights.length - 1; bD.style.marginLeft = '3px';
    bD.addEventListener('click', () => { pushUndoSnapshot(); [state.flights[idx + 1], state.flights[idx]] = [state.flights[idx], state.flights[idx + 1]]; recomputeAndRender(); renderLegendModalTable(); });
    tdO.append(bU, bD);
    tr.append(tdS, tdC, tdN, tdF, tdB, tdE, tdO); tbody.appendChild(tr);
  });
}

// ------------------------------------------------------------------------
// EO Point Style Modal (Global / Per-Flight / Per-Line 3-Tier Cascade)
// ------------------------------------------------------------------------
let eoModalCtx = { scope: 'global', targetId: '' };

function getEoModalTargetObj(createIfMissing = false) {
  if (eoModalCtx.scope === 'global') return state.eoPointStyle;
  if (eoModalCtx.scope === 'flight') {
    const fl = state.flights.find((f) => f.id === eoModalCtx.targetId);
    if (!fl) return null;
    if (createIfMissing && !fl.eoStyle) fl.eoStyle = { ...state.eoPointStyle };
    return fl.eoStyle || null;
  }
  if (eoModalCtx.scope === 'line') {
    const key = eoModalCtx.targetId;
    if (!key) return null;
    if (createIfMissing) {
      if (!state.lineOverrides[key]) state.lineOverrides[key] = {};
      if (!state.lineOverrides[key].eoStyle) {
        const c = state.corridors.find((x) => x.key === key);
        const firstFl = (c && c.segments && c.segments.length) ? state.flights.find((f) => f.id === c.segments[0].flightId) : null;
        const inherited = resolveEoPointStyle(firstFl, '');
        state.lineOverrides[key].eoStyle = {
          radius: inherited.radius,
          fillMode: inherited.fillMode,
          fillColor: inherited.fillColor,
          strokeColor: inherited.strokeColor,
          strokeWidth: inherited.strokeWidth,
          opacity: inherited.opacity
        };
      }
    }
    return (state.lineOverrides[key] && state.lineOverrides[key].eoStyle) || null;
  }
  return null;
}

function syncEoStyleModalUI() {
  const isGlobal = eoModalCtx.scope === 'global';
  const inheritRow = document.getElementById('eo-modal-inherit-row');
  const fieldsWrap = document.getElementById('eo-modal-fields');
  const resetDefBtn = document.getElementById('btn-eo-reset-defaults');
  inheritRow.classList.toggle('hidden', isGlobal);
  resetDefBtn.classList.toggle('hidden', !isGlobal);

  const customObj = getEoModalTargetObj(false);
  const hasCustom = isGlobal || !!customObj;
  if (!isGlobal) {
    document.getElementById('chk-eo-custom-override').checked = hasCustom;
  }
  fieldsWrap.style.opacity = hasCustom ? '1' : '0.45';
  fieldsWrap.style.pointerEvents = hasCustom ? 'auto' : 'none';

  let eff;
  if (isGlobal) {
    eff = state.eoPointStyle;
  } else if (eoModalCtx.scope === 'flight') {
    const fl = state.flights.find((f) => f.id === eoModalCtx.targetId);
    eff = resolveEoPointStyle(fl, '');
  } else {
    const c = state.corridors.find((x) => x.key === eoModalCtx.targetId);
    const firstFl = (c && c.segments && c.segments.length) ? state.flights.find((f) => f.id === c.segments[0].flightId) : null;
    eff = resolveEoPointStyle(firstFl, eoModalCtx.targetId);
  }

  document.getElementById('rng-eo-radius').value = eff.radius;
  document.getElementById('val-eo-radius').textContent = Number(eff.radius).toFixed(1);
  const opPct = Math.round((eff.opacity ?? 0.88) * 100);
  document.getElementById('rng-eo-opacity').value = opPct;
  document.getElementById('val-eo-opacity').textContent = opPct + '%';
  document.getElementById('sel-eo-fill-mode').value = eff.fillMode || 'flight';
  document.getElementById('inp-eo-fill-color').value = /^#[0-9a-f]{6}$/i.test(eff.fillColor || '') ? eff.fillColor : '#ffffff';
  document.getElementById('inp-eo-fill-color').disabled = (eff.fillMode || 'flight') !== 'custom';
  document.getElementById('inp-eo-stroke-color').value = /^#[0-9a-f]{6}$/i.test(eff.strokeColor || '') ? eff.strokeColor : '#0f172a';
  document.getElementById('rng-eo-stroke-width').value = eff.strokeWidth ?? 0.75;
  document.getElementById('val-eo-stroke-width').textContent = String(eff.strokeWidth ?? 0.75);
}

function openEoStyleModal(scope = 'global', targetId = '') {
  eoModalCtx = { scope, targetId };
  const titleEl = document.getElementById('eo-modal-title');
  const subEl = document.getElementById('eo-modal-subtitle');
  if (scope === 'flight') {
    const fl = state.flights.find((f) => f.id === targetId);
    titleEl.textContent = 'Per-Flight EO Points Style';
    subEl.textContent = fl ? fl.legendName : 'Flight Override (Overrides Global)';
  } else if (scope === 'line') {
    const c = state.corridors.find((x) => x.key === targetId);
    titleEl.textContent = 'Per-Line EO Points Style';
    subEl.textContent = c ? `Line ${c.index} (${c.lineId}) — Overrides Flight & Global` : 'Line Override';
  } else {
    titleEl.textContent = 'Global EO Points Style';
    subEl.textContent = 'Default style inherited by all flights and lines';
  }
  syncEoStyleModalUI();
  document.getElementById('eo-style-modal').classList.remove('hidden');
}

function applyEoStyleModalChange(mutator, recordUndo = false) {
  if (recordUndo) pushUndoSnapshot();
  const target = getEoModalTargetObj(true);
  if (!target) return;
  mutator(target);
  if (!state.showAllEoPoints) {
    state.showAllEoPoints = true;
    document.getElementById('chk-show-all-eo-map').checked = true;
    document.getElementById('chk-show-all-eo-lay').checked = true;
  }
  syncEoStyleModalUI();
  renderFlightList();
  renderLineInspector();
  if (!document.getElementById('legend-modal').classList.contains('hidden')) renderLegendModalTable();
  if (state.mode === 'map') scheduleMapCanvasRender(); else scheduleLayoutCanvasRender();
  scheduleAutoSave();
}

// ------------------------------------------------------------------------
// Label Properties Pro Modal Controller
// ------------------------------------------------------------------------
function syncLabelPropsModalUI() {
  const ls = state.labelStyle;
  document.getElementById('sel-lp-font-preset').value = ls.fontPreset || 'sarabun';
  const customIn = document.getElementById('inp-lp-font-custom');
  customIn.value = ls.customFont || '';
  customIn.disabled = (ls.fontPreset !== 'custom');
  document.getElementById('rng-lp-size').value = ls.fontSize;
  document.getElementById('val-lp-size').textContent = ls.fontSize;
  document.getElementById('chk-lp-bold').checked = ls.bold !== false;
  document.getElementById('chk-lp-italic').checked = !!ls.italic;
  document.getElementById('sel-lp-color-mode').value = ls.colorMode || 'solid';
  document.getElementById('inp-lp-color').value = /^#[0-9a-f]{6}$/i.test(ls.color || '') ? ls.color : '#0f172a';
  document.getElementById('inp-lp-color').disabled = ls.colorMode === 'flight';
  document.getElementById('inp-lp-angle').value = Number(ls.angle) || 0;
  document.querySelectorAll('.lp-angle-btn').forEach((b) => {
    b.classList.toggle('active-toggle', Number(b.dataset.lpAngle) === (Number(ls.angle) || 0));
  });
  document.getElementById('chk-lp-halo').checked = ls.haloEnabled !== false;
  document.getElementById('inp-lp-halo-color').value = /^#[0-9a-f]{6}$/i.test(ls.haloColor || '') ? ls.haloColor : '#ffffff';
  document.getElementById('rng-lp-halo-width').value = ls.haloWidth ?? 3.5;
  document.getElementById('val-lp-halo-width').textContent = String(ls.haloWidth ?? 3.5);
  document.getElementById('chk-lp-leader').checked = ls.leaderEnabled !== false;
  document.getElementById('sel-lp-leader-mode').value = ls.leaderColorMode || 'solid';
  document.getElementById('inp-lp-leader-color').value = /^#[0-9a-f]{6}$/i.test(ls.leaderColor || '') ? ls.leaderColor : '#475569';
  document.getElementById('inp-lp-leader-color').disabled = ls.leaderColorMode === 'flight';
  document.getElementById('rng-lp-leader-width').value = ls.leaderWidth ?? 0.85;
  document.getElementById('val-lp-leader-width').textContent = String(ls.leaderWidth ?? 0.85);
  document.getElementById('sel-lp-leader-dash').value = ls.leaderDash || 'solid';
}

function openLabelPropsModal() {
  syncLabelPropsModalUI();
  document.getElementById('label-props-modal').classList.remove('hidden');
}

function applyLabelPropsChange(mutator, recordUndo = false) {
  if (recordUndo) pushUndoSnapshot();
  mutator(state.labelStyle);
  state.labelSize = state.labelStyle.fontSize;
  state.labelColorByFlight = state.labelStyle.colorMode === 'flight';
  state.labelShowLeader = state.labelStyle.leaderEnabled !== false;
  syncAllInputsFromState();
  syncLabelPropsModalUI();
  if (state.mode === 'map') scheduleMapCanvasRender(); else { scheduleLayoutCanvasRender(); renderLabelFloatBar(); }
  scheduleAutoSave();
}

function computeFlightCloudSyncSig() {
  try {
    return JSON.stringify({
      n: state.projectName || '',
      pl: (state.plannedLines || []).length,
      fl: (state.flights || []).map((f) => [f.id, f.enabled !== false, f.legendName || '', f.color || '', f.bsNote || '', (f.points || []).length]),
      lo: state.lineOverrides || {},
      lb: state.labelOverrides || {},
      ft: state.fullTitle || '',
      ln: state.legendNote || '',
      ce: (state.customElements || []).length
    });
  } catch (_) { return ''; }
}

function updateCloudSaveHereBtnLabel() {
  const btn = document.getElementById('btn-cloud-save-here');
  const inp = document.getElementById('cloud-save-name');
  if (!btn || !inp) return;
  let fn = inp.value.trim() || 'FlightIndex.json';
  if (!/\.json$/i.test(fn)) fn += '.json';
  const files = Array.isArray(state.cloudFolderFiles) ? state.cloudFolderFiles : [];
  const exists = files.some((f) => String(f.name || '').toLowerCase() === fn.toLowerCase());
  btn.textContent = exists ? 'Overwrite Here' : 'Save Here';
}

let fiCloudSelectedFile = null;
let fiCloudActiveTab = 'browser';
let fiCloudImportBytesHelper = null;
let fiCloudRenderBookmarksHelper = null;

function setFiCloudStatus(msg, isErr = false) {
  const el = document.getElementById('fi-cloud-status');
  if (!el) return;
  el.textContent = msg || '';
  el.style.color = isErr ? 'var(--danger)' : 'var(--fg-muted)';
}

function clearFiCloudSelection() {
  fiCloudSelectedFile = null;
  const bar = document.getElementById('fi-cloud-import-bar');
  if (bar) bar.classList.add('hidden');
  document.querySelectorAll('#cloud-file-list .cloud-item.is-selected').forEach((el) => el.classList.remove('is-selected'));
}

function selectFiCloudFile(fileObj, rowEl) {
  fiCloudSelectedFile = fileObj || null;
  document.querySelectorAll('#cloud-file-list .cloud-item.is-selected').forEach((el) => el.classList.remove('is-selected'));
  if (rowEl && fiCloudSelectedFile) rowEl.classList.add('is-selected');
  const bar = document.getElementById('fi-cloud-import-bar');
  if (!bar) return;
  if (!fiCloudSelectedFile) {
    bar.classList.add('hidden');
    return;
  }
  const nameEl = document.getElementById('fi-cloud-sel-name');
  const metaEl = document.getElementById('fi-cloud-sel-meta');
  if (nameEl) nameEl.textContent = fiCloudSelectedFile.name || 'File';
  const sz = window.TGISCloud ? window.TGISCloud.formatFileSize(fiCloudSelectedFile.size) : '';
  const tm = (window.TGISCloud && window.TGISCloud.formatCloudTime) ? window.TGISCloud.formatCloudTime(fiCloudSelectedFile.updatedAt) : '';
  if (metaEl) metaEl.textContent = [sz, tm].filter(Boolean).join(' · ');
  bar.classList.remove('hidden');
}

function populateFiCloudSetupForm(profileId) {
  const sel = document.getElementById('fi-setup-profile-select');
  const nameInp = document.getElementById('fi-setup-name');
  const pinInp = document.getElementById('fi-setup-pin');
  const urlInp = document.getElementById('fi-setup-url');
  const delBtn = document.getElementById('btn-fi-setup-del');
  const profs = window.TGISCloud ? window.TGISCloud.getProfiles() : [];
  if (sel) {
    sel.innerHTML = profs.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`).join('') + '<option value="__new__">+ New Profile</option>';
  }
  const target = profileId === '__new__'
    ? null
    : (profs.find((p) => p.id === profileId) || (window.TGISCloud && window.TGISCloud.getActiveProfile()) || profs[0] || null);
  if (sel) sel.value = target ? target.id : '__new__';
  if (nameInp) nameInp.value = target ? (target.name || '') : '';
  if (pinInp) pinInp.value = target ? (target.pin || '') : '';
  if (urlInp) urlInp.value = target ? (target.url || '') : '';
  if (delBtn) delBtn.disabled = !target;
}

function setFiCloudTab(tab) {
  fiCloudActiveTab = (tab === 'setup' || tab === 'presets') ? tab : 'browser';
  document.querySelectorAll('[data-fi-cloud-tab]').forEach((b) => {
    const on = b.getAttribute('data-fi-cloud-tab') === fiCloudActiveTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.getElementById('fi-cloud-tab-browser')?.classList.toggle('hidden', fiCloudActiveTab !== 'browser');
  document.getElementById('fi-cloud-tab-setup')?.classList.toggle('hidden', fiCloudActiveTab !== 'setup');
  document.getElementById('fi-cloud-tab-presets')?.classList.toggle('hidden', fiCloudActiveTab !== 'presets');
  setFiCloudStatus('', false);
  if (fiCloudActiveTab === 'setup') {
    populateFiCloudSetupForm();
  } else if (fiCloudActiveTab === 'presets') {
    if (typeof fiCloudRenderBookmarksHelper === 'function') fiCloudRenderBookmarksHelper();
  } else {
    refreshFiCloudBrowserTab();
  }
}

async function refreshFiCloudBrowserTab() {
  const profiles = window.TGISCloud ? window.TGISCloud.getProfiles() : [];
  document.getElementById('cloud-no-profile')?.classList.toggle('hidden', profiles.length > 0);
  document.getElementById('cloud-connected-body')?.classList.toggle('hidden', !profiles.length);
  const pullBtn = document.getElementById('btn-fi-cloud-pull');
  if (pullBtn) pullBtn.classList.toggle('hidden', !state.cloudFileId);
  if (!profiles.length) return;
  const sel = document.getElementById('cloud-profile-select');
  const matched = (typeof window.TGISCloud.findMatchingProfile === 'function' && state.cloudFileId)
    ? window.TGISCloud.findMatchingProfile({
        profileId: state.cloudProfileId,
        profileUrl: state.cloudProfileUrl,
        rootFolderId: state.cloudRootFolderId
      })
    : window.TGISCloud.getActiveProfile();
  sel.innerHTML = '';
  for (const p of profiles) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    if (matched && p.id === matched.id) o.selected = true;
    sel.appendChild(o);
  }
  document.getElementById('cloud-save-name').value = state.cloudFileName || ((state.projectName || 'FlightIndex').replace(/[\s/\\:*?"<>|]+/g, '_') + '_FlightIndex.json');
  state.cloudBreadcrumb = [];
  state.cloudFolderFiles = [];
  const sameHub = matched && (typeof window.TGISCloud.isSameCloudProfile === 'function'
    ? window.TGISCloud.isSameCloudProfile({ profileId: state.cloudProfileId, profileUrl: state.cloudProfileUrl, rootFolderId: state.cloudRootFolderId }, matched)
    : state.cloudProfileId === sel.value);
  const initFolder = (sameHub && state.cloudFolderId) ? state.cloudFolderId : '';
  await browseCloudFolder(initFolder, false);
}

async function openCloudModal(initialTab = 'browser') {
  const modal = document.getElementById('cloud-modal');
  if (modal) modal.classList.remove('hidden');
  clearFiCloudSelection();
  setFiCloudTab(typeof initialTab === 'string' ? initialTab : 'browser');
}

function isFiCloudSupportedFile(name) {
  return /\.(json|geojson|gpkg|kml|kmz|zip)$/i.test(String(name || ''));
}

async function browseCloudFolder(folderId, forceRefresh = false) {
  const prof = window.TGISCloud.getProfileById(document.getElementById('cloud-profile-select').value);
  if (!prof) return;
  clearFiCloudSelection();
  const listEl = document.getElementById('cloud-file-list');
  listEl.innerHTML = '<div class="muted" style="padding:12px;text-align:center;">Loading…</div>';
  try {
    const res = await window.TGISCloud.listFolder(prof, folderId || '', {
      useCache: !forceRefresh,
      forceRefresh: Boolean(forceRefresh)
    });
    const resolvedFolderId = (res.folder && res.folder.id) || res.folderId || folderId || '';
    state.cloudBrowsedFolderId = resolvedFolderId;
    state.cloudFolderFiles = Array.isArray(res.files) ? res.files : [];
    if (Array.isArray(res.breadcrumb) && res.breadcrumb.length) {
      state.cloudBreadcrumb = res.breadcrumb;
    } else {
      state.cloudBreadcrumb = [{ id: resolvedFolderId, name: (res.folder && res.folder.name) || prof.rootFolderName || 'Root' }];
    }
    const bc = document.getElementById('cloud-breadcrumbs'); bc.innerHTML = '';
    state.cloudBreadcrumb.forEach((item, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = 'muted';
        sep.textContent = '/';
        bc.appendChild(sep);
      }
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn xs ghost'; b.textContent = item.name;
      b.addEventListener('click', () => browseCloudFolder(item.id, false));
      bc.appendChild(b);
    });
    listEl.innerHTML = '';
    const folders = res.folders || [];
    const files = state.cloudFolderFiles.filter((x) => isFiCloudSupportedFile(x.name));
    if (!folders.length && !files.length) {
      listEl.innerHTML = '<div class="muted" style="padding:14px;text-align:center;">Empty</div>';
    }
    for (const f of folders) {
      const row = document.createElement('div');
      row.className = 'cloud-item';
      row.style.cursor = 'pointer';
      row.innerHTML = `<span style="font-weight:600;">📁 ${escHtml(f.name)}</span><span class="muted">›</span>`;
      row.addEventListener('click', () => browseCloudFolder(f.id, false));
      listEl.appendChild(row);
    }
    for (const f of files) {
      const row = document.createElement('div');
      row.className = 'cloud-item';
      row.style.cursor = 'pointer';
      const timeStr = window.TGISCloud.formatCloudTime ? window.TGISCloud.formatCloudTime(f.updatedAt) : '';
      const extTag = String(f.name || '').split('.').pop().toUpperCase();
      row.innerHTML = `<div style="min-width:0;flex:1;"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(f.name)}</div><div class="muted" style="font-size:10.5px;">${escHtml(window.TGISCloud.formatFileSize(f.size))}${timeStr ? ' · ' + escHtml(timeStr) : ''}</div></div><span class="badge">${escHtml(extTag)}</span>`;
      row.addEventListener('click', () => selectFiCloudFile(f, row));
      listEl.appendChild(row);
    }
    updateCloudSaveHereBtnLabel();
  } catch (err) {
    listEl.innerHTML = `<div class="muted" style="color:var(--danger);padding:10px;">${escHtml(err && err.message ? err.message : err)}</div>`;
  }
}

async function importSelectedFiCloudFile() {
  if (!fiCloudSelectedFile) return;
  const f = fiCloudSelectedFile;
  const prof = window.TGISCloud.getProfileById(document.getElementById('cloud-profile-select').value);
  if (!prof) return;
  const impBtn = document.getElementById('btn-fi-cloud-import');
  if (impBtn) { impBtn.disabled = true; impBtn.textContent = 'Loading…'; }
  setFiCloudStatus(`Loading ${f.name}…`, false);
  try {
    const dl = await window.TGISCloud.readFile(prof, f.id);
    const fileObj = (dl && dl.file) ? dl.file : dl;
    if (!fileObj || fileObj.content === undefined) throw new Error('Empty file');
    const fname = fileObj.name || f.name || 'drive_file';
    const isJsonName = /\.json$/i.test(fname);
    if (isJsonName && fileObj.encoding !== 'base64') {
      const parsed = JSON.parse(String(fileObj.content));
      if (parsed && parsed.type === 'tgis-flight-index-v1') {
        loadProjectPayload(parsed);
        state.cloudProfileId = prof.id;
        state.cloudProfileUrl = prof.url || '';
        state.cloudRootFolderId = prof.rootFolderId || '';
        state.cloudFolderId = state.cloudBrowsedFolderId || '';
        state.cloudFileId = fileObj.id || f.id;
        state.cloudFileName = fname;
        state.cloudUpdatedAt = fileObj.updatedAt || f.updatedAt || '';
        state.cloudSyncedSig = computeFlightCloudSyncSig();
        await flushAutoSaveNow();
        document.getElementById('cloud-modal').classList.add('hidden');
        showToast(`Loaded ${fname}`);
        return;
      }
    }
    const bytes = fileObj.encoding === 'base64'
      ? window.TGISCloud.decodeBase64ToUint8Array(fileObj.content)
      : new TextEncoder().encode(String(fileObj.content));
    const added = typeof fiCloudImportBytesHelper === 'function'
      ? await fiCloudImportBytesHelper(bytes, fname)
      : 0;
    if (added > 0) {
      setFiCloudStatus('', false);
      document.getElementById('cloud-modal').classList.add('hidden');
    } else if (/\.zip$/i.test(fname)) {
      const file = new File([bytes], fname, { type: 'application/zip' });
      await importFiles([file]);
      setFiCloudStatus('', false);
      document.getElementById('cloud-modal').classList.add('hidden');
    } else {
      setFiCloudStatus('No polygons or Flight Index data found', true);
    }
  } catch (err) {
    setFiCloudStatus(err && err.message ? err.message : String(err), true);
  } finally {
    if (impBtn) { impBtn.disabled = false; impBtn.textContent = 'Import'; }
  }
}

// ------------------------------------------------------------------------
// Unified Sidebar / Portrait Drawer Controller
// ------------------------------------------------------------------------
function setSidebarCollapsed(wsId, collapsed, restoreFocus = false) {
  const ws = document.getElementById(wsId);
  if (!ws) return;
  const isCollapsed = !!collapsed;
  ws.classList.toggle('sidebar-collapsed', isCollapsed);
  const isMap = wsId === 'workspace-map';
  const toggleBtn = document.getElementById(isMap ? 'btn-toggle-map-sb' : 'btn-toggle-layout-sb');
  const backdrop = document.getElementById(isMap ? 'map-sidebar-backdrop' : 'layout-sidebar-backdrop');
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
    if (restoreFocus && isCollapsed) {
      try { toggleBtn.focus(); } catch (_) {}
    }
  }
  if (backdrop) {
    const showBackdrop = !isCollapsed && typeof isDrawerLayout === 'function' && isDrawerLayout();
    backdrop.classList.toggle('hidden', !showBackdrop);
  }
}

// ------------------------------------------------------------------------
// Wire Listeners
// ------------------------------------------------------------------------
function initListeners() {
  initViewports();
  initLayoutBoxDragResize();

  document.getElementById('toast-close').addEventListener('click', () => document.getElementById('toast-bar').classList.add('hidden'));
  document.getElementById('btn-undo').addEventListener('click', performUndo);

  const fiModals = ['export-modal', 'send-overview-modal', 'templates-modal', 'eo-style-modal', 'label-props-modal', 'legend-modal', 'proj-modal', 'cloud-modal'];
  const fiModalFocusObs = typeof MutationObserver === 'function' ? new MutationObserver((mutations) => {
    for (const m of mutations) {
      const el = m.target;
      if (!el || !el.classList) continue;
      const isHidden = el.classList.contains('hidden');
      if (!isHidden && !el.__tgisWasOpen) {
        el.__tgisWasOpen = true;
        el.__tgisPrevFocus = document.activeElement;
        requestAnimationFrame(() => {
          if (el.classList.contains('hidden') || el.contains(document.activeElement)) return;
          const first = el.querySelector('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]):not(.hidden), [tabindex]:not([tabindex="-1"])');
          if (first && first.offsetParent !== null) { try { first.focus(); } catch (_) {} }
        });
      } else if (isHidden && el.__tgisWasOpen) {
        el.__tgisWasOpen = false;
        const prev = el.__tgisPrevFocus;
        el.__tgisPrevFocus = null;
        if (prev && prev.isConnected && typeof prev.focus === 'function') { try { prev.focus(); } catch (_) {} }
      }
    }
  }) : null;
  fiModals.forEach((id) => {
    const m = document.getElementById(id);
    if (!m) return;
    if (fiModalFocusObs) {
      m.__tgisWasOpen = !m.classList.contains('hidden');
      fiModalFocusObs.observe(m, { attributes: true, attributeFilter: ['class'] });
    }
    m.addEventListener('click', (ev) => {
      if (ev.target === m) m.classList.add('hidden');
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const openDialogs = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]:not(.hidden)'));
    const activeModal = openDialogs[openDialogs.length - 1];
    if (!activeModal) return;
    const focusables = Array.from(activeModal.querySelectorAll(
      'button:not([disabled]):not(.hidden), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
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
  });

  document.addEventListener('keydown', (e) => {
    const isUndoKey = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey &&
      (e.code === 'KeyZ' || (e.key && e.key.toLowerCase() === 'z'));
    if (isUndoKey) {
      const el = e.target;
      const tag = (el && el.tagName) ? el.tagName.toLowerCase() : '';
      const inpType = tag === 'input' ? String(el.type || 'text').toLowerCase() : '';
      const isTextEditing = tag === 'textarea' || (el && el.isContentEditable) ||
        (tag === 'input' && /^(text|search|number|email|url|password|tel)$/.test(inpType));
      if (!isTextEditing) {
        e.preventDefault();
        if (undoStack.length) performUndo();
        else showToast('Nothing to undo', 1800);
        return;
      }
    }
    if (e.key === 'Escape') {
      const topExpMenu = document.getElementById('topbar-export-menu');
      const topExpBtn = document.getElementById('btn-topbar-export-menu');
      if (topExpMenu && !topExpMenu.classList.contains('hidden')) {
        topExpMenu.classList.add('hidden');
        if (topExpBtn) { topExpBtn.setAttribute('aria-expanded', 'false'); topExpBtn.focus(); }
        return;
      }
      const addMenuEl = document.getElementById('add-element-menu');
      const addBtnEl = document.getElementById('btn-add-element');
      if (addMenuEl && !addMenuEl.classList.contains('hidden')) {
        addMenuEl.classList.add('hidden');
        if (addBtnEl) { addBtnEl.setAttribute('aria-expanded', 'false'); addBtnEl.focus(); }
        return;
      }
      const openModalId = fiModals.find((id) => {
        const m = document.getElementById(id);
        return m && !m.classList.contains('hidden');
      });
      if (openModalId) {
        document.getElementById(openModalId).classList.add('hidden');
      } else {
        const activeWsId = state.mode === 'map' ? 'workspace-map' : 'workspace-layout';
        const activeWs = document.getElementById(activeWsId);
        if (typeof isDrawerLayout === 'function' && isDrawerLayout() && activeWs && !activeWs.classList.contains('sidebar-collapsed')) {
          setSidebarCollapsed(activeWsId, true, true);
        } else if (state.drawMode || state.pickMode) {
          cancelInteractiveModes(true);
        } else if (state.mode === 'map' && state.timelineOpen) {
          deselectCorridor();
        } else if (state.mode === 'map' && state.selectedCorridorKey) {
          deselectCorridor();
        } else if (state.mode === 'layout' && (state.selectedLabelKey || state.selectedBox)) {
          state.selectedLabelKey = ''; selectLayoutBox(''); renderLabelFloatBar(); renderLayoutCanvas();
        }
      }
    }
  });

  // Flush auto-save before switching studio apps, navigating back to TGIS, or leaving page
  let fiNavigatingAway = false;
  if (window.TGISPlatform && typeof window.TGISPlatform.registerBeforeNavigate === 'function') {
    window.TGISPlatform.registerBeforeNavigate(async () => {
      fiNavigatingAway = true;
      await flushPendingAutoSaveIfNeeded();
    });
  }
  document.querySelectorAll('#link-home-tgis, .topbar .brand-link').forEach((linkEl) => {
    linkEl.addEventListener('click', async (ev) => {
      ev.preventDefault();
      fiNavigatingAway = true;
      await flushPendingAutoSaveIfNeeded();
      window.location.href = './index.html';
    });
  });
  window.addEventListener('pagehide', () => { if (!fiNavigatingAway) flushPendingAutoSaveIfNeeded(); });
  document.addEventListener('visibilitychange', () => { if (!fiNavigatingAway && document.visibilityState === 'hidden') flushPendingAutoSaveIfNeeded(); });
  window.addEventListener('pageshow', async (ev) => {
    fiNavigatingAway = false;
    if (!ev.persisted || isBooting) return;
    try {
      const meta = loadProjectIndexMeta();
      if (meta && Array.isArray(meta.projects) && meta.projects.length) {
        const curEntry = state.projectIndex.find((p) => p.id === state.projectId);
        const targetId = meta.projects.some((p) => p.id === meta.activeProjectId) ? meta.activeProjectId : meta.projects[0].id;
        const latestEntry = meta.projects.find((p) => p.id === targetId);
        const curTs = curEntry && curEntry.updatedAt ? Date.parse(curEntry.updatedAt) : 0;
        const nextTs = latestEntry && latestEntry.updatedAt ? Date.parse(latestEntry.updatedAt) : 0;
        if (targetId !== state.projectId || (isFinite(nextTs) && nextTs > curTs)) {
          state.projectIndex = meta.projects;
          await switchActiveProject(targetId);
        }
      }
    } catch (_) {}
  });

  // Mode Switcher & Sidebar Toggles + Portrait Drawer Backdrops
  document.getElementById('mode-btn-map').addEventListener('click', () => setWorkspaceMode('map'));
  document.getElementById('mode-btn-layout').addEventListener('click', () => setWorkspaceMode('layout'));
  document.getElementById('stab-flights').addEventListener('click', () => setMapSidebarTab('flights'));
  document.getElementById('stab-inspector').addEventListener('click', () => setMapSidebarTab('inspector'));

  document.getElementById('btn-toggle-map-sb').addEventListener('click', () => {
    const ws = document.getElementById('workspace-map');
    setSidebarCollapsed('workspace-map', !ws.classList.contains('sidebar-collapsed'));
    if (!(typeof isDrawerLayout === 'function' && isDrawerLayout())) {
      setTimeout(renderMapCanvas, 35);
    }
  });
  document.getElementById('btn-toggle-layout-sb').addEventListener('click', () => {
    const ws = document.getElementById('workspace-layout');
    setSidebarCollapsed('workspace-layout', !ws.classList.contains('sidebar-collapsed'));
    if (!(typeof isDrawerLayout === 'function' && isDrawerLayout())) {
      setTimeout(fitLayoutPaper, 35);
    }
  });
  document.getElementById('map-sidebar-backdrop')?.addEventListener('click', () => {
    setSidebarCollapsed('workspace-map', true, true);
  });
  document.getElementById('layout-sidebar-backdrop')?.addEventListener('click', () => {
    setSidebarCollapsed('workspace-layout', true, true);
  });

  // Multi-Project Controls
  document.getElementById('project-select').addEventListener('change', (e) => switchActiveProject(e.target.value));
  document.getElementById('btn-new-proj').addEventListener('click', async () => {
    const defName = `Block ${state.projectIndex.length + 1}`;
    const name = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('New Flight Index project name:', defName)
      : prompt('New Flight Index project name:', defName);
    if (name !== null) createNewProject(name);
  });
  document.getElementById('btn-manage-proj').addEventListener('click', () => {
    document.getElementById('inp-proj-rename').value = state.projectName;
    const metaEl = document.getElementById('proj-modal-meta');
    if (metaEl) {
      metaEl.textContent = `${state.flights.length} flight${state.flights.length === 1 ? '' : 's'} · ${state.corridors.length} lines · ${state.projectIndex.length} saved project${state.projectIndex.length === 1 ? '' : 's'}`;
    }
    document.getElementById('proj-del-confirm-box').classList.add('hidden');
    document.getElementById('proj-del-confirm-chk').checked = false;
    document.getElementById('btn-do-delete-proj').disabled = true;
    document.getElementById('proj-modal').classList.remove('hidden');
  });
  document.getElementById('btn-close-proj-modal').addEventListener('click', () => document.getElementById('proj-modal').classList.add('hidden'));
  document.getElementById('btn-do-rename-proj').addEventListener('click', async () => {
    const v = document.getElementById('inp-proj-rename').value.trim();
    if (!v) return;
    state.projectName = v;
    const entry = state.projectIndex.find((p) => p.id === state.projectId);
    if (entry) entry.name = v;
    renderProjectSelect(); await flushAutoSaveNow();
    document.getElementById('proj-modal').classList.add('hidden');
    showToast('Project renamed');
  });
  document.getElementById('btn-do-clone-proj').addEventListener('click', async () => {
    const copyPayload = buildProjectPayload();
    // Unlink cloned Flight Index block from original Google Drive file so saving copy never overwrites source
    copyPayload.cloudLink = null;
    const oldName = state.projectName;
    await createNewProject(`${oldName} (Copy)`);
    loadProjectPayload(copyPayload);
    await flushAutoSaveNow();
    document.getElementById('proj-modal').classList.add('hidden');
    showToast('Project duplicated');
  });
  document.getElementById('btn-proj-open-export').addEventListener('click', () => {
    document.getElementById('proj-modal').classList.add('hidden');
    openFlightExportModal();
  });
  document.getElementById('btn-proj-clear-data').addEventListener('click', async () => {
    if (!confirm(`Clear all flights and lines inside "${state.projectName}"?`)) return;
    pushUndoSnapshot();
    resetStateForBlankProject({ preserveUndo: true });
    recomputeAndRender(true);
    await flushAutoSaveNow();
    document.getElementById('proj-modal').classList.add('hidden');
    showToast('Cleared project data (Undo available)');
  });
  document.getElementById('btn-proj-del-reveal').addEventListener('click', () => {
    if (state.projectIndex.length <= 1) {
      showToast('At least one project must remain. Use "Clear Flights & Lines" to empty it.');
      return;
    }
    const chk = document.getElementById('proj-del-confirm-chk');
    chk.checked = false;
    document.getElementById('btn-do-delete-proj').disabled = true;
    document.getElementById('proj-del-confirm-box').classList.remove('hidden');
  });
  document.getElementById('btn-proj-del-cancel').addEventListener('click', () => {
    document.getElementById('proj-del-confirm-box').classList.add('hidden');
    document.getElementById('proj-del-confirm-chk').checked = false;
    document.getElementById('btn-do-delete-proj').disabled = true;
  });
  document.getElementById('proj-del-confirm-chk').addEventListener('change', (e) => {
    document.getElementById('btn-do-delete-proj').disabled = !e.target.checked;
  });
  document.getElementById('btn-do-delete-proj').addEventListener('click', async () => {
    if (state.projectIndex.length <= 1) {
      showToast('At least one project must remain.');
      return;
    }
    if (!document.getElementById('proj-del-confirm-chk').checked) return;
    clearTimeout(saveTimer);
    const delId = state.projectId;
    const delName = state.projectName;
    state.projectIndex = state.projectIndex.filter((p) => p.id !== delId);
    state.projectId = '';
    await idbDelete(delId);
    await switchActiveProject(state.projectIndex[0].id, true);
    document.getElementById('proj-modal').classList.add('hidden');
    showToast(`Deleted project "${delName}"`);
  });

  // Map QA Bar & Zoom HUD
  document.getElementById('btn-toggle-gaps').addEventListener('click', () => { state.showGapsOverlay = !state.showGapsOverlay; updateQaBadges(); renderMapCanvas(); });
  document.getElementById('btn-next-issue').addEventListener('click', jumpToNextIssue);
  document.getElementById('btn-hud-deselect').addEventListener('click', deselectCorridor);
  document.getElementById('btn-deselect-line').addEventListener('click', deselectCorridor);
  document.getElementById('btn-clear-solo').addEventListener('click', () => { state.soloFlightId = ''; renderFlightList(); updateQaBadges(); renderMapCanvas(); });

  document.getElementById('btn-map-fit').addEventListener('click', resetMapCamera);
  document.getElementById('btn-map-zin').addEventListener('click', () => zoomMapAround(state.mapCam.zoom * 1.3));
  document.getElementById('btn-map-zout').addEventListener('click', () => zoomMapAround(state.mapCam.zoom / 1.3));

  // Layout Zoom HUD
  document.getElementById('btn-lay-fit').addEventListener('click', fitLayoutPaper);
  document.getElementById('btn-lay-zin').addEventListener('click', () => zoomLayoutAround(state.layCam.zoom * 1.25));
  document.getElementById('btn-lay-zout').addEventListener('click', () => zoomLayoutAround(state.layCam.zoom / 1.25));
  document.getElementById('btn-lay-200').addEventListener('click', () => zoomLayoutAround(2.0));

  // Timeline Controls
  document.getElementById('btn-tl-prev').addEventListener('click', () => { const i = state.corridors.findIndex((c) => c.key === state.selectedCorridorKey); if (i > 0) selectCorridor(state.corridors[i - 1].key, true); });
  document.getElementById('btn-tl-next').addEventListener('click', () => { const i = state.corridors.findIndex((c) => c.key === state.selectedCorridorKey); if (i >= 0 && i < state.corridors.length - 1) selectCorridor(state.corridors[i + 1].key, true); });
  document.getElementById('btn-tl-check').addEventListener('click', () => {
    if (!state.selectedCorridorKey) return;
    if (state.checkedCorridors[state.selectedCorridorKey]) delete state.checkedCorridors[state.selectedCorridorKey];
    else state.checkedCorridors[state.selectedCorridorKey] = true;
    renderCorridorDropdown(); renderTimelineDrawer(); renderMapCanvas(); scheduleAutoSave();
  });
  document.getElementById('btn-tl-zoom').addEventListener('click', () => { if (state.selectedCorridorKey) zoomMapToCorridor(state.selectedCorridorKey); });
  document.getElementById('btn-tl-next-issue').addEventListener('click', jumpToNextIssue);
  document.getElementById('btn-tl-deselect').addEventListener('click', deselectCorridor);

  // Imports & Line Order
  const inEo = document.getElementById('input-eo-files'), inDir = document.getElementById('input-eo-folder');
  const inShp = document.getElementById('input-shp-files'), inProj = document.getElementById('input-proj-json');
  const inRefPoly = document.getElementById('input-ref-poly-files');
  const cloudModalEl = document.getElementById('cloud-modal');
  const REFPOLY_BM_KEY = 'tgis_fi_refpoly_github_bookmarks_v1';

  const normalizeGitHubUrl = (raw) => {
    const s = String(raw || '').trim();
    if (!s) return '';
    const blobMatch = s.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i);
    if (blobMatch) {
      return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
    }
    return s;
  };

  const inferRefPolyFileName = (rawName, bytes) => {
    const clean = String(rawName || '').split('?')[0].split('#')[0].split('/').pop() || 'ref_polygon';
    if (/\.(gpkg|geojson|json|kml|kmz|zip|shp)$/i.test(clean)) return clean;
    if (bytes && bytes.length >= 16) {
      const head = String.fromCharCode(...bytes.slice(0, 16));
      if (head.startsWith('SQLite format 3')) return `${clean}.gpkg`;
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) return `${clean}.zip`;
      const trimmed = head.trimStart();
      if (trimmed.startsWith('<')) return `${clean}.kml`;
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) return `${clean}.geojson`;
    }
    return `${clean}.geojson`;
  };

  const importRefPolyFromUint8 = async (bytes, rawName) => {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const fname = inferRefPolyFileName(rawName, u8);
    const file = new File([u8], fname, { type: 'application/octet-stream' });
    return await importReferencePolygonFiles([file]);
  };
  fiCloudImportBytesHelper = importRefPolyFromUint8;

  const importRefPolyFromUrl = async (url, labelName) => {
    const fetchUrl = normalizeGitHubUrl(url);
    if (!fetchUrl) {
      setFiCloudStatus('Enter a URL', true);
      return;
    }
    setFiCloudStatus(`Loading ${labelName || fetchUrl.split('/').pop()}…`, false);
    try {
      const resp = await fetch(fetchUrl, { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const added = await importRefPolyFromUint8(new Uint8Array(buf), labelName || fetchUrl);
      if (added > 0) {
        setFiCloudStatus('', false);
        if (cloudModalEl) cloudModalEl.classList.add('hidden');
      } else {
        setFiCloudStatus('No polygons found in file', true);
      }
    } catch (err) {
      setFiCloudStatus(`Load failed: ${err && err.message ? err.message : err}`, true);
    }
  };

  const loadRefPolyBookmarks = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(REFPOLY_BM_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter((x) => x && x.url) : [];
    } catch (_) {
      return [];
    }
  };
  const saveRefPolyBookmarks = (list) => {
    try { localStorage.setItem(REFPOLY_BM_KEY, JSON.stringify(list)); } catch (_) {}
  };
  const renderRefPolyBookmarks = () => {
    const box = document.getElementById('refpoly-gh-bookmarks');
    if (!box) return;
    const list = loadRefPolyBookmarks();
    if (!list.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = list.map((bm, idx) => `
      <div class="refpoly-bm-row">
        <span class="refpoly-bm-name" title="${esc(bm.url)}">${esc(bm.name)}</span>
        <button type="button" class="btn xs soft" data-rp-bm-load="${idx}">Load</button>
        <button type="button" class="btn xs danger" data-rp-bm-del="${idx}" aria-label="Remove bookmark">×</button>
      </div>
    `).join('');
    box.querySelectorAll('[data-rp-bm-load]').forEach((b) => {
      b.addEventListener('click', () => {
        const bm = loadRefPolyBookmarks()[Number(b.getAttribute('data-rp-bm-load'))];
        if (bm) importRefPolyFromUrl(bm.url, bm.name);
      });
    });
    box.querySelectorAll('[data-rp-bm-del]').forEach((b) => {
      b.addEventListener('click', () => {
        const cur = loadRefPolyBookmarks();
        cur.splice(Number(b.getAttribute('data-rp-bm-del')), 1);
        saveRefPolyBookmarks(cur);
        renderRefPolyBookmarks();
      });
    });
  };
  fiCloudRenderBookmarksHelper = renderRefPolyBookmarks;

  const openRefPolyHub = () => openCloudModal('presets');

  document.getElementById('btn-add-eo').addEventListener('click', () => { inEo.value = ''; inEo.click(); });
  document.getElementById('btn-add-ref-poly')?.addEventListener('click', openRefPolyHub);
  document.getElementById('btn-add-ref-poly-2')?.addEventListener('click', openRefPolyHub);
  document.getElementById('btn-add-ref-poly-lay')?.addEventListener('click', openRefPolyHub);
  document.getElementById('btn-refpoly-pick-local')?.addEventListener('click', () => {
    if (inRefPoly) { inRefPoly.value = ''; inRefPoly.click(); }
  });
  document.getElementById('btn-refpoly-drive-url-load')?.addEventListener('click', async () => {
    const raw = (document.getElementById('refpoly-drive-url')?.value || '').trim();
    const idMatch = raw.match(/\/d\/([a-zA-Z0-9_-]{15,})/) || raw.match(/[?&]id=([a-zA-Z0-9_-]{15,})/) || (/^[a-zA-Z0-9_-]{20,}$/.test(raw) ? [null, raw] : null);
    if (!idMatch || !idMatch[1]) {
      setFiCloudStatus('Invalid Drive link', true);
      return;
    }
    const fileId = idMatch[1];
    const prof = window.TGISCloud && window.TGISCloud.getActiveProfile();
    setFiCloudStatus('Loading Drive link…', false);
    if (prof) {
      try {
        const readRes = await window.TGISCloud.readFile(prof, fileId);
        const f = readRes && readRes.file ? readRes.file : readRes;
        if (f && f.content !== undefined) {
          const bytes = f.encoding === 'base64'
            ? window.TGISCloud.decodeBase64ToUint8Array(f.content)
            : new TextEncoder().encode(String(f.content));
          const added = await importRefPolyFromUint8(bytes, f.name || `Drive_${fileId.slice(0, 6)}.geojson`);
          if (added > 0) {
            setFiCloudStatus('', false);
            cloudModalEl?.classList.add('hidden');
            return;
          }
        }
      } catch (_) {}
    }
    await importRefPolyFromUrl(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`, `Drive_${fileId.slice(0, 6)}`);
  });
  document.getElementById('btn-refpoly-gh-l7018')?.addEventListener('click', () => importRefPolyFromUrl('./index_l7018.json', 'index_l7018.json'));
  document.getElementById('btn-refpoly-gh-province')?.addEventListener('click', () => importRefPolyFromUrl('./province.json', 'province.json'));
  document.getElementById('btn-refpoly-gh-load')?.addEventListener('click', () => {
    const raw = (document.getElementById('refpoly-gh-url')?.value || '').trim();
    importRefPolyFromUrl(raw, '');
  });
  document.getElementById('btn-refpoly-gh-bookmark')?.addEventListener('click', () => {
    const raw = (document.getElementById('refpoly-gh-url')?.value || '').trim();
    const norm = normalizeGitHubUrl(raw);
    if (!norm) {
      setFiCloudStatus('Enter a GitHub URL first', true);
      return;
    }
    const name = decodeURIComponent(norm.split('?')[0].split('/').pop() || 'GitHub Layer');
    const list = loadRefPolyBookmarks().filter((x) => x.url !== norm);
    list.unshift({ name, url: norm });
    saveRefPolyBookmarks(list.slice(0, 20));
    renderRefPolyBookmarks();
    setFiCloudStatus(`Bookmarked "${name}"`, false);
  });
  inRefPoly?.addEventListener('change', async () => {
    const added = await importReferencePolygonFiles(inRefPoly.files);
    if (added > 0 && cloudModalEl) cloudModalEl.classList.add('hidden');
  });
  document.getElementById('btn-clear-ref-polys')?.addEventListener('click', () => {
    if (!state.refPolygons.length) return;
    pushUndoSnapshot();
    openRefPolyStyleIds.clear();
    state.refPolygons = [];
    renderRefPolyLists();
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
    showToast('Cleared reference polygons');
  });
  document.getElementById('btn-add-folder').addEventListener('click', () => { inDir.value = ''; inDir.click(); });
  document.getElementById('btn-add-shp').addEventListener('click', () => { inShp.value = ''; inShp.click(); });
  document.getElementById('btn-open-json').addEventListener('click', () => {
    document.getElementById('proj-modal').classList.add('hidden');
    inProj.value = ''; inProj.click();
  });
  inEo.addEventListener('change', () => handleImportedFiles(inEo.files));
  inDir.addEventListener('change', () => handleImportedFiles(inDir.files));
  inShp.addEventListener('change', () => handleImportedFiles(inShp.files));
  inProj.addEventListener('change', () => handleImportedFiles(inProj.files));

  const dz = document.getElementById('dropzone');
  ['dragenter', 'dragover'].forEach((n) => dz.addEventListener(n, (e) => { e.preventDefault(); dz.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach((n) => dz.addEventListener(n, (e) => { e.preventDefault(); dz.classList.remove('dragover'); }));
  dz.addEventListener('drop', async (e) => handleImportedFiles(await collectDroppedFiles(e.dataTransfer)));

  document.getElementById('sel-line-order').addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.lineOrder = e.target.value;
    recomputeAndRender();
  });
  document.getElementById('chk-show-line-num').addEventListener('change', (e) => {
    state.showLineNumbers = e.target.checked;
    if (state.mode === 'map') renderMapCanvas();
    scheduleAutoSave();
  });
  document.getElementById('btn-clear-shp').addEventListener('click', () => { pushUndoSnapshot(); state.plannedLines = []; state.plannedSourceName = ''; updateShpStatusUI(); recomputeAndRender(); });
  document.getElementById('btn-clear-all').addEventListener('click', () => {
    if (!confirm('Clear all flights, planned lines, and workspace edits? You can Undo afterward.')) return;
    pushUndoSnapshot();
    resetStateForBlankProject({ preserveUndo: true });
    recomputeAndRender();
    showToast('Cleared workspace (Undo available)');
  });
  document.getElementById('btn-add-manual-flight').addEventListener('click', () => { addManualFlight(); showToast('Manual flight added'); });
  document.getElementById('btn-sort-flights').addEventListener('click', () => { pushUndoSnapshot(); state.flights.sort((a, b) => a.sortKey.localeCompare(b.sortKey)); recomputeAndRender(); });
  document.getElementById('btn-apply-prefix').addEventListener('click', () => { applyPrefixToBareFlights(true); showToast('Prefix applied'); });

  // Line Inspector & Draw
  document.getElementById('sel-corridor').addEventListener('change', (e) => { if (e.target.value) selectCorridor(e.target.value, true); else deselectCorridor(); });
  document.getElementById('btn-zoom-line').addEventListener('click', () => { if (state.selectedCorridorKey) zoomMapToCorridor(state.selectedCorridorKey); });
  document.getElementById('btn-start-draw-seg').addEventListener('click', startDrawMode);
  document.getElementById('btn-fill-planned-line').addEventListener('click', fillSelectedPlannedLine);
  document.getElementById('btn-cancel-mode').addEventListener('click', () => cancelInteractiveModes(true));
  document.getElementById('chk-show-eo-dots').addEventListener('change', (e) => { state.showEoDotsOnSelected = e.target.checked; renderMapCanvas(); });
  document.getElementById('btn-reset-line').addEventListener('click', () => { if (!state.selectedCorridorKey) return; pushUndoSnapshot(); delete state.lineOverrides[state.selectedCorridorKey]; recomputeAndRender(); });
  document.getElementById('btn-reauto-all').addEventListener('click', () => { pushUndoSnapshot(); state.lineOverrides = {}; recomputeAndRender(); showToast('Reset all lines to Auto'); });
  document.getElementById('btn-add-eo-seg').addEventListener('click', () => {
    const c = state.corridors.find((x) => x.key === state.selectedCorridorKey);
    if (!c || !c.candidates.length) return;
    pushUndoSnapshot();
    const ms = ensureManualSegmentsForCorridor(c);
    const usedCands = new Set(ms.filter((m) => m && !m.isManual).map((m) => m.candId));
    const unused = c.candidates.filter((cd) => !usedCands.has(cd.candId));
    const pool = unused.length ? unused : c.candidates;
    const lc = [...pool].sort((a, b) => b.ptsOrdered.length - a.ptsOrdered.length)[0];
    const mid = Math.floor(lc.ptsOrdered.length / 2);
    ms.push({ segKey: FI.makeId('eseg'), isManual: false, candId: lc.candId, flightId: lc.flightId, startIdx: Math.max(0, mid - 3), endIdx: Math.min(lc.ptsOrdered.length - 1, mid + 3) });
    recomputeAndRender();
  });

  // Layout Labels & Page / Rotation Controls
  document.getElementById('btn-orient-land').addEventListener('click', () => setPageOrientation('landscape', true));
  document.getElementById('btn-orient-port').addEventListener('click', () => setPageOrientation('portrait', true));
  document.getElementById('sel-map-rotation').addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.mapRotation = Number(e.target.value) || 0;
    applyLayoutBoxesToDom();
    if (state.mode === 'layout') renderLayoutCanvas();
    scheduleAutoSave();
  });
  document.getElementById('rng-frame-margin').addEventListener('input', (e) => {
    const pct = Number(e.target.value) || 6;
    state.frameMargin = Math.max(0.02, Math.min(0.18, pct / 100));
    document.getElementById('val-frame-margin').textContent = pct + '%';
    state.extent = FI.computeFullExtent(state.corridors, state.projectArea, state.plannedLines, state.frameMargin);
    if (state.mode === 'layout') scheduleLayoutCanvasRender(); else scheduleMapCanvasRender();
    scheduleAutoSave();
  });
  document.getElementById('chk-center-guides').addEventListener('change', (e) => {
    state.showCenterGuides = e.target.checked;
    applyLayoutBoxesToDom();
  });
  document.getElementById('chk-show-north').addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.showNorthArrow = e.target.checked;
    applyLayoutBoxesToDom();
    scheduleAutoSave();
  });
  document.getElementById('btn-center-box-h').addEventListener('click', () => {
    if (!getSelectedBoxTarget()) selectLayoutBox('grid');
    alignSelectedBox('center-h');
    showToast('Centered horizontally');
  });

  // Phase B: + Add Element Menu, Page Setup, Page Border, Contextual Box Styling & Templates
  const addMenu = document.getElementById('add-element-menu');
  const btnAddEl = document.getElementById('btn-add-element');
  btnAddEl.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const isNowHidden = addMenu.classList.toggle('hidden');
    btnAddEl.setAttribute('aria-expanded', String(!isNowHidden));
  });
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#btn-add-element, #add-element-menu')) {
      addMenu.classList.add('hidden');
      btnAddEl.setAttribute('aria-expanded', 'false');
    }
  });
  document.querySelectorAll('[data-add-el]').forEach((btn) => {
    btn.addEventListener('click', () => {
      addMenu.classList.add('hidden');
      btnAddEl.setAttribute('aria-expanded', 'false');
      const el = addCustomElement(btn.dataset.addEl);
      if (el && el.type === 'image') {
        const inImg = document.getElementById('input-el-image');
        inImg.value = '';
        inImg.dataset.targetEl = el.id;
        inImg.click();
      }
    });
  });

  // Page Size & Page Border
  document.getElementById('sel-paper-size').addEventListener('change', (e) => {
    const v = e.target.value;
    document.getElementById('custom-paper-row').classList.toggle('hidden', v !== 'custom');
    if (v !== 'custom') setPageSize(v, null, null, null, true);
  });
  document.getElementById('btn-apply-custom-paper').addEventListener('click', () => {
    setPageSize(
      'custom',
      document.getElementById('inp-custom-w').value,
      document.getElementById('inp-custom-h').value,
      document.getElementById('sel-custom-unit').value,
      true
    );
  });
  const updatePageBorder = (mutator, recordUndo = false) => {
    if (recordUndo) pushUndoSnapshot();
    mutator(state.pageBorder);
    syncAllInputsFromState();
    applyPageBorderToDom();
    scheduleAutoSave();
  };
  document.getElementById('chk-page-border').addEventListener('change', (e) => updatePageBorder((pb) => { pb.enabled = e.target.checked; }, true));
  document.getElementById('sel-pb-style').addEventListener('change', (e) => updatePageBorder((pb) => { pb.style = e.target.value; }, true));
  document.getElementById('inp-pb-color').addEventListener('input', (e) => updatePageBorder((pb) => { pb.color = e.target.value; }));
  document.getElementById('rng-pb-width').addEventListener('input', (e) => updatePageBorder((pb) => { pb.width = parseFloat(e.target.value); }));
  document.getElementById('rng-pb-margin').addEventListener('input', (e) => updatePageBorder((pb) => { pb.margin = Number(e.target.value); }));

  document.getElementById('btn-grid-edit-sheets').addEventListener('click', () => selectLayoutBox('title'));
  document.getElementById('chk-title-wrap')?.addEventListener('change', (e) => {
    const tb = state.layoutBoxes.title;
    if (!tb) return;
    pushUndoSnapshot();
    tb.style = { ...getEffectiveBoxStyle(tb, 'title'), wrap: e.target.checked };
    applySelectedBoxStyleInPlace({ isCustom: false, key: 'title', type: 'title', obj: tb });
    scheduleAutoSave();
  });
  const updateGridStyle = (mutator, recordUndo = false) => {
    const gb = state.layoutBoxes.grid;
    if (!gb) return;
    if (recordUndo) pushUndoSnapshot();
    const cur = getEffectiveBoxStyle(gb, 'grid');
    mutator(cur);
    gb.style = cur;
    applySelectedBoxStyleInPlace({ isCustom: false, key: 'grid', type: 'grid', obj: gb });
    scheduleAutoSave();
  };
  document.getElementById('inp-grid-main-color')?.addEventListener('input', (e) => updateGridStyle((s) => { s.mainTextColor = e.target.value; }));
  document.getElementById('inp-grid-adj-color')?.addEventListener('input', (e) => updateGridStyle((s) => { s.textColor = e.target.value; }));
  document.getElementById('inp-grid-hl-color')?.addEventListener('input', (e) => updateGridStyle((s) => { s.highlightColor = e.target.value; }));

  const updateLegendBoxStyle = (mutator, recordUndo = false) => {
    const lb = state.layoutBoxes.legend;
    if (!lb) return;
    if (recordUndo) pushUndoSnapshot();
    const cur = getEffectiveBoxStyle(lb, 'legend');
    mutator(cur);
    lb.style = cur;
    applySelectedBoxStyleInPlace({ isCustom: false, key: 'legend', type: 'legend', obj: lb });
    scheduleAutoSave();
  };
  document.getElementById('rng-legend-hd-font')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    const valEl = document.getElementById('val-legend-hd-font');
    if (valEl) valEl.textContent = String(v);
    updateLegendBoxStyle((s) => { s.headerFontSize = v; });
  });
  document.getElementById('inp-legend-hd-color')?.addEventListener('input', (e) => updateLegendBoxStyle((s) => { s.headerColor = e.target.value; s.textColor = e.target.value; }));
  document.getElementById('inp-legend-item-color')?.addEventListener('input', (e) => updateLegendBoxStyle((s) => { s.itemColor = e.target.value; }));

  const updateNorthStyle = (mutator, recordUndo = false) => {
    const nb = state.layoutBoxes.north;
    if (!nb) return;
    if (recordUndo) pushUndoSnapshot();
    const cur = getEffectiveBoxStyle(nb, 'north');
    mutator(cur);
    nb.style = cur;
    applySelectedBoxStyleInPlace({ isCustom: false, key: 'north', type: 'north', obj: nb });
    scheduleAutoSave();
  };
  document.getElementById('inp-north-color').addEventListener('input', (e) => updateNorthStyle((s) => { s.textColor = e.target.value; }));
  document.getElementById('sel-north-font')?.addEventListener('change', (e) => updateNorthStyle((s) => { s.fontPreset = e.target.value; }, true));
  document.getElementById('rng-north-size')?.addEventListener('input', (e) => {
    const v = Number(e.target.value) || 14;
    const valEl = document.getElementById('val-north-size');
    if (valEl) valEl.textContent = String(v);
    updateNorthStyle((s) => { s.fontSize = v; });
  });

  // Custom Element Actions & Type-Specific Controls
  const updateSelectedCustomEl = (mutator, recordUndo = false) => {
    const target = getSelectedBoxTarget();
    if (!target || !target.isCustom) return;
    if (recordUndo) pushUndoSnapshot();
    mutator(target.obj);
    renderCustomElements();
    renderContextualInspector();
    scheduleAutoSave();
  };
  document.getElementById('btn-el-dup').addEventListener('click', () => { if (state.selectedBox) duplicateCustomElement(state.selectedBox); });
  document.getElementById('btn-el-del').addEventListener('click', () => { if (state.selectedBox) deleteCustomElement(state.selectedBox); });
  document.getElementById('btn-el-front').addEventListener('click', () => updateSelectedCustomEl((el) => { el.zIndex = (el.zIndex || 12) + 2; }, true));
  document.getElementById('btn-el-back').addEventListener('click', () => updateSelectedCustomEl((el) => { el.zIndex = Math.max(2, (el.zIndex || 12) - 2); }, true));

  document.getElementById('inp-el-text').addEventListener('input', (e) => {
    const target = getSelectedBoxTarget();
    if (!target || !target.isCustom) return;
    target.obj.content = e.target.value;
    applyCustomElementStyleInPlace(target.obj);
    scheduleAutoSave();
  });
  document.getElementById('sel-el-align').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.style = { ...(el.style || {}), align: e.target.value }; }, true));
  document.getElementById('chk-el-bold').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.style = { ...(el.style || {}), bold: e.target.checked }; }, true));
  document.getElementById('chk-el-italic').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.style = { ...(el.style || {}), italic: e.target.checked }; }, true));

  const inElImg = document.getElementById('input-el-image');
  document.getElementById('btn-el-upload-img').addEventListener('click', () => {
    if (!state.selectedBox) return;
    inElImg.value = '';
    inElImg.dataset.targetEl = state.selectedBox;
    inElImg.click();
  });
  inElImg.addEventListener('change', () => {
    const file = inElImg.files && inElImg.files[0];
    const targetId = inElImg.dataset.targetEl || state.selectedBox;
    const el = state.customElements.find((x) => x.id === targetId);
    if (!file || !el) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 800;
        let dataUrl = reader.result;
        if (img.naturalWidth > maxDim || img.naturalHeight > maxDim) {
          const s = Math.min(maxDim / img.naturalWidth, maxDim / img.naturalHeight);
          const c = document.createElement('canvas');
          c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          dataUrl = c.toDataURL('image/png');
        }
        pushUndoSnapshot();
        el.src = dataUrl;
        getCachedCustomImage(dataUrl);
        renderCustomElements();
        scheduleAutoSave();
        showToast('Logo / Image uploaded');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  document.getElementById('sel-el-img-fit').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.fit = e.target.value; }, true));

  document.getElementById('sel-el-scale-style').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.styleVariant = e.target.value; }, true));
  document.getElementById('sel-el-scale-units').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.units = e.target.value; }, true));
  document.getElementById('sel-el-scale-segs').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.segments = Number(e.target.value); }, true));

  document.getElementById('inp-el-sum-title').addEventListener('input', (e) => updateSelectedCustomEl((el) => { el.title = e.target.value; }));
  document.getElementById('chk-sum-flights').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.showFlights = e.target.checked; }, true));
  document.getElementById('chk-sum-lines').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.showLines = e.target.checked; }, true));
  document.getElementById('chk-sum-photos').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.showPhotos = e.target.checked; }, true));
  document.getElementById('chk-sum-dates').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.showDates = e.target.checked; }, true));
  document.getElementById('chk-sum-length').addEventListener('change', (e) => updateSelectedCustomEl((el) => { el.showLength = e.target.checked; }, true));

  // Shared Box Appearance Controls (Built-In + Custom Boxes — fast in-place style updates!)
  const updateSelectedBoxStyle = (mutator, recordUndo = false, syncInspector = false) => {
    const target = getSelectedBoxTarget();
    if (!target) return;
    if (recordUndo) pushUndoSnapshot();
    const cur = getEffectiveBoxStyle(target.obj, target.type);
    mutator(cur);
    target.obj.style = cur;
    applySelectedBoxStyleInPlace(target);
    if (syncInspector) renderContextualInspector();
    scheduleAutoSave();
  };
  document.getElementById('btn-box-style-reset').addEventListener('click', () => {
    const target = getSelectedBoxTarget();
    if (!target) return;
    pushUndoSnapshot();
    target.obj.style = defaultBoxStyle(target.type);
    applySelectedBoxStyleInPlace(target);
    renderContextualInspector();
    if (!target.isCustom && target.key === 'map') renderLayoutCanvas();
    scheduleAutoSave();
  });
  document.getElementById('sel-box-font').addEventListener('change', (e) => updateSelectedBoxStyle((s) => { s.fontPreset = e.target.value; }, true, true));
  document.getElementById('inp-box-text-color').addEventListener('input', (e) => updateSelectedBoxStyle((s) => { s.textColor = e.target.value; }));
  document.getElementById('rng-box-fontsize').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('val-box-fontsize').textContent = String(v);
    const numEl = document.getElementById('inp-box-fontsize');
    if (numEl && document.activeElement !== numEl) numEl.value = String(v);
    const autoBtn = document.getElementById('btn-box-fontsize-auto');
    if (autoBtn) autoBtn.classList.remove('active-toggle');
    updateSelectedBoxStyle((s) => { s.fontSize = v; });
  });
  document.getElementById('inp-box-fontsize')?.addEventListener('change', (e) => {
    const raw = parseFloat(e.target.value);
    if (!isFinite(raw)) return;
    const v = Math.max(8, Math.min(64, Math.round(raw)));
    e.target.value = String(v);
    document.getElementById('rng-box-fontsize').value = String(v);
    document.getElementById('val-box-fontsize').textContent = String(v);
    updateSelectedBoxStyle((s) => { s.fontSize = v; }, true, true);
  });
  document.getElementById('btn-box-fontsize-auto')?.addEventListener('click', () => {
    updateSelectedBoxStyle((s) => { s.fontSize = 0; }, true, true);
  });
  document.getElementById('btn-box-bold')?.addEventListener('click', () => {
    const target = getSelectedBoxTarget();
    if (!target) return;
    const cur = getEffectiveBoxStyle(target.obj, target.type);
    const wasBold = (target.type === 'title' || target.type === 'scalebar') ? (cur.bold !== false) : !!cur.bold;
    updateSelectedBoxStyle((s) => { s.bold = !wasBold; }, true, true);
  });
  document.getElementById('btn-box-italic')?.addEventListener('click', () => {
    const target = getSelectedBoxTarget();
    if (!target) return;
    const cur = getEffectiveBoxStyle(target.obj, target.type);
    updateSelectedBoxStyle((s) => { s.italic = !cur.italic; }, true, true);
  });
  document.querySelectorAll('[data-box-align]').forEach((btn) => {
    btn.addEventListener('click', () => {
      updateSelectedBoxStyle((s) => { s.align = btn.dataset.boxAlign; }, true, true);
    });
  });
  document.getElementById('rng-box-lineheight')?.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value) || 1.5;
    const lbl = document.getElementById('val-box-lineheight');
    if (lbl) lbl.textContent = v.toFixed(2);
    updateSelectedBoxStyle((s) => { s.lineHeight = v; });
  });
  document.getElementById('inp-box-bg').addEventListener('input', (e) => {
    document.getElementById('chk-box-bg-none').checked = false;
    updateSelectedBoxStyle((s) => { s.bgColor = e.target.value; s.bgTransparent = false; });
  });
  document.getElementById('chk-box-bg-none').addEventListener('change', (e) => updateSelectedBoxStyle((s) => { s.bgTransparent = e.target.checked; }, true, true));
  document.getElementById('sel-box-bstyle').addEventListener('change', (e) => updateSelectedBoxStyle((s) => { s.borderStyle = e.target.value; }, true, true));
  document.getElementById('inp-box-bcolor').addEventListener('input', (e) => updateSelectedBoxStyle((s) => { s.borderColor = e.target.value; }));
  document.getElementById('rng-box-bwidth').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    document.getElementById('val-box-bwidth').textContent = String(v);
    updateSelectedBoxStyle((s) => { s.borderWidth = v; });
  });
  document.getElementById('rng-box-radius').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('val-box-radius').textContent = String(v);
    updateSelectedBoxStyle((s) => { s.borderRadius = v; });
  });
  document.getElementById('rng-box-opacity').addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    document.getElementById('val-box-opacity').textContent = pct + '%';
    updateSelectedBoxStyle((s) => { s.opacity = pct / 100; });
  });
  // Exact Position / Size (X, Y, W, H) & Quick Align
  [['inp-box-x', 'x'], ['inp-box-y', 'y'], ['inp-box-w', 'w'], ['inp-box-h', 'h']].forEach(([id, prop]) => {
    document.getElementById(id)?.addEventListener('change', (e) => setSelectedBoxGeom(prop, e.target.value));
  });
  document.querySelectorAll('[data-align-box]').forEach((btn) => {
    btn.addEventListener('click', () => alignSelectedBox(btn.dataset.alignBox));
  });

  // Layout Templates Modal Listeners
  const inTpl = document.getElementById('input-tpl-json');
  document.getElementById('btn-open-templates').addEventListener('click', openTemplatesModal);
  document.getElementById('btn-close-templates').addEventListener('click', () => document.getElementById('templates-modal').classList.add('hidden'));
  document.getElementById('btn-tpl-save').addEventListener('click', () => {
    const nm = document.getElementById('inp-tpl-name').value.trim() || `${state.pageSetup.size} ${state.pageOrientation} Template`;
    const data = buildLayoutTemplatePayload(nm);
    const list = loadUserTemplates();
    list.unshift({ id: FI.makeId('tpl'), name: nm, savedAt: data.savedAt, data });
    saveUserTemplates(list);
    document.getElementById('inp-tpl-name').value = '';
    renderTemplatesModal();
    showToast(`Saved template "${nm}"`);
  });
  document.getElementById('btn-tpl-import').addEventListener('click', () => { inTpl.value = ''; inTpl.click(); });
  inTpl.addEventListener('change', async () => {
    const f = inTpl.files && inTpl.files[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      if (!parsed || parsed.type !== 'tgis-flight-layout-template-v1') throw new Error('Not a TGIS Layout Template JSON');
      const nm = parsed.name || f.name.replace(/\.json$/i, '');
      const list = loadUserTemplates();
      list.unshift({ id: FI.makeId('tpl'), name: nm, savedAt: new Date().toISOString(), data: parsed });
      saveUserTemplates(list);
      applyLayoutTemplate(parsed, nm);
      renderTemplatesModal();
      document.getElementById('templates-modal').classList.add('hidden');
    } catch (err) {
      showToast('Template import failed: ' + err.message);
    }
  });

  // Per-Label Override Float Bar Controls
  const updateSelectedLabelOverride = (mutator, recordUndo = false) => {
    const lbl = state.labels.find((l) => l.key === state.selectedLabelKey);
    if (!lbl) return;
    if (recordUndo) pushUndoSnapshot();
    const cur = { ...(state.labelOverrides[lbl.key] || {}) };
    mutator(cur, lbl);
    state.labelOverrides[lbl.key] = cur;
    renderLayoutCanvas();
    renderLabelFloatBar();
    scheduleAutoSave();
  };
  document.getElementById('inp-lbl-text').addEventListener('change', (e) => {
    updateSelectedLabelOverride((ov, lbl) => {
      const val = e.target.value.trim();
      if (!val || val === lbl.defaultText) delete ov.text; else ov.text = val;
    }, true);
  });
  document.getElementById('sel-lbl-font')?.addEventListener('change', (e) => {
    updateSelectedLabelOverride((ov) => {
      if (!e.target.value) delete ov.fontPreset; else ov.fontPreset = e.target.value;
    }, true);
  });
  document.getElementById('inp-lbl-size').addEventListener('change', (e) => {
    updateSelectedLabelOverride((ov) => {
      const v = parseFloat(e.target.value);
      if (isFinite(v) && v >= 6 && v <= 36) ov.fontSize = v; else delete ov.fontSize;
    }, true);
  });
  document.getElementById('btn-lbl-bold')?.addEventListener('click', () => {
    updateSelectedLabelOverride((ov, lbl) => {
      const rp = resolveLabelRenderProps(lbl);
      ov.bold = rp.fontWeight !== '700';
    }, true);
  });
  document.getElementById('btn-lbl-italic')?.addEventListener('click', () => {
    updateSelectedLabelOverride((ov, lbl) => {
      const rp = resolveLabelRenderProps(lbl);
      ov.italic = rp.fontStyle !== 'italic';
    }, true);
  });
  document.getElementById('inp-lbl-color').addEventListener('input', (e) => {
    updateSelectedLabelOverride((ov) => { ov.color = e.target.value; }, false);
  });
  document.getElementById('btn-lbl-color-auto').addEventListener('click', () => {
    updateSelectedLabelOverride((ov) => { delete ov.color; }, true);
  });
  document.getElementById('sel-lbl-angle').addEventListener('change', (e) => {
    updateSelectedLabelOverride((ov) => {
      if (e.target.value === '') delete ov.angle; else ov.angle = Number(e.target.value);
    }, true);
  });

  document.getElementById('btn-lbl-flip').addEventListener('click', () => {
    const lbl = state.labels.find((l) => l.key === state.selectedLabelKey); if (!lbl) return;
    pushUndoSnapshot();
    state.labelOverrides[lbl.key] = { ...(state.labelOverrides[lbl.key] || {}), dir: lbl.dir === 'up' ? 'down' : 'up', dy: 0 };
    renderLayoutCanvas(); renderLabelFloatBar(); scheduleAutoSave();
  });
  document.getElementById('btn-lbl-hide').addEventListener('click', () => {
    const lbl = state.labels.find((l) => l.key === state.selectedLabelKey); if (!lbl) return;
    pushUndoSnapshot();
    state.labelOverrides[lbl.key] = { ...(state.labelOverrides[lbl.key] || {}), hidden: !lbl.hidden };
    renderLayoutCanvas(); renderLabelFloatBar(); scheduleAutoSave();
  });
  document.getElementById('btn-lbl-reset').addEventListener('click', () => { if (!state.selectedLabelKey) return; pushUndoSnapshot(); delete state.labelOverrides[state.selectedLabelKey]; renderLayoutCanvas(); renderLabelFloatBar(); scheduleAutoSave(); });
  document.getElementById('btn-lbl-close').addEventListener('click', () => { state.selectedLabelKey = ''; renderLabelFloatBar(); renderLayoutCanvas(); });
  document.getElementById('btn-reset-all-labels').addEventListener('click', () => { pushUndoSnapshot(); state.labelOverrides = {}; renderLayoutCanvas(); renderLabelFloatBar(); scheduleAutoSave(); showToast('Labels reset'); });

  // All EO Points Controls (Map & Layout synced + 3-tier Style Modal)
  const setAllEoVisible = (checked) => {
    state.showAllEoPoints = !!checked;
    document.getElementById('chk-show-all-eo-map').checked = state.showAllEoPoints;
    document.getElementById('chk-show-all-eo-lay').checked = state.showAllEoPoints;
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
  };
  const setAllEoSource = (src) => {
    state.eoPointsSource = src === 'raw' ? 'raw' : 'stitched';
    document.getElementById('sel-eo-source-map').value = state.eoPointsSource;
    document.getElementById('sel-eo-source-lay').value = state.eoPointsSource;
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
  };
  document.getElementById('chk-show-all-eo-map').addEventListener('change', (e) => setAllEoVisible(e.target.checked));
  document.getElementById('chk-show-all-eo-lay').addEventListener('change', (e) => setAllEoVisible(e.target.checked));
  document.getElementById('sel-eo-source-map').addEventListener('change', (e) => setAllEoSource(e.target.value));
  document.getElementById('sel-eo-source-lay').addEventListener('change', (e) => setAllEoSource(e.target.value));
  const selUtmZone = document.getElementById('sel-utm-zone');
  if (selUtmZone) {
    selUtmZone.value = String(getActiveUtmZone());
    selUtmZone.addEventListener('change', (e) => {
      state.utmZone = Number(e.target.value) === 48 ? 48 : 47;
      scheduleAutoSave();
      showToast(`Import UTM Zone set to ${state.utmZone}N`);
    });
  }
  document.getElementById('btn-eo-style-global-map').addEventListener('click', () => openEoStyleModal('global'));
  document.getElementById('btn-eo-style-global-lay').addEventListener('click', () => openEoStyleModal('global'));
  document.getElementById('btn-insp-eo-edit').addEventListener('click', () => { if (state.selectedCorridorKey) openEoStyleModal('line', state.selectedCorridorKey); });
  document.getElementById('btn-insp-eo-reset').addEventListener('click', () => {
    if (!state.selectedCorridorKey || !state.lineOverrides[state.selectedCorridorKey]) return;
    pushUndoSnapshot();
    delete state.lineOverrides[state.selectedCorridorKey].eoStyle;
    renderLineInspector();
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
  });

  // EO Style Modal Listeners
  document.getElementById('btn-close-eo-modal').addEventListener('click', () => document.getElementById('eo-style-modal').classList.add('hidden'));
  document.getElementById('chk-eo-custom-override').addEventListener('change', (e) => {
    pushUndoSnapshot();
    if (e.target.checked) {
      getEoModalTargetObj(true);
    } else {
      if (eoModalCtx.scope === 'flight') {
        const fl = state.flights.find((f) => f.id === eoModalCtx.targetId);
        if (fl) fl.eoStyle = null;
      } else if (eoModalCtx.scope === 'line' && state.lineOverrides[eoModalCtx.targetId]) {
        delete state.lineOverrides[eoModalCtx.targetId].eoStyle;
      }
    }
    syncEoStyleModalUI();
    renderFlightList(); renderLineInspector();
    if (!document.getElementById('legend-modal').classList.contains('hidden')) renderLegendModalTable();
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
  });
  document.getElementById('btn-eo-reset-inherit').addEventListener('click', () => {
    document.getElementById('chk-eo-custom-override').checked = false;
    document.getElementById('chk-eo-custom-override').dispatchEvent(new Event('change'));
  });
  document.getElementById('btn-eo-reset-defaults').addEventListener('click', () => {
    pushUndoSnapshot();
    state.eoPointStyle = defaultEoPointStyle();
    syncEoStyleModalUI();
    if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas();
    scheduleAutoSave();
  });
  document.getElementById('rng-eo-radius').addEventListener('input', (e) => applyEoStyleModalChange((t) => { t.radius = parseFloat(e.target.value); }));
  document.getElementById('rng-eo-opacity').addEventListener('input', (e) => applyEoStyleModalChange((t) => { t.opacity = Number(e.target.value) / 100; }));
  document.getElementById('sel-eo-fill-mode').addEventListener('change', (e) => applyEoStyleModalChange((t) => { t.fillMode = e.target.value; }, true));
  document.getElementById('inp-eo-fill-color').addEventListener('input', (e) => applyEoStyleModalChange((t) => { t.fillMode = 'custom'; t.fillColor = e.target.value; }));
  document.getElementById('inp-eo-stroke-color').addEventListener('input', (e) => applyEoStyleModalChange((t) => { t.strokeColor = e.target.value; }));
  document.getElementById('rng-eo-stroke-width').addEventListener('input', (e) => applyEoStyleModalChange((t) => { t.strokeWidth = parseFloat(e.target.value); }));

  // Label Properties Pro Modal Listeners
  document.getElementById('btn-open-label-props').addEventListener('click', openLabelPropsModal);
  document.getElementById('btn-close-label-props').addEventListener('click', () => document.getElementById('label-props-modal').classList.add('hidden'));
  document.getElementById('sel-lp-font-preset').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.fontPreset = e.target.value; }, true));
  document.getElementById('inp-lp-font-custom').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.fontPreset = 'custom'; ls.customFont = e.target.value; }));
  document.getElementById('rng-lp-size').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.fontSize = parseFloat(e.target.value); }));
  document.getElementById('chk-lp-bold').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.bold = e.target.checked; }, true));
  document.getElementById('chk-lp-italic').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.italic = e.target.checked; }, true));
  document.getElementById('sel-lp-color-mode').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.colorMode = e.target.value; }, true));
  document.getElementById('inp-lp-color').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.colorMode = 'solid'; ls.color = e.target.value; }));
  document.querySelectorAll('.lp-angle-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyLabelPropsChange((ls) => { ls.angle = Number(btn.dataset.lpAngle) || 0; }, true));
  });
  document.getElementById('inp-lp-angle').addEventListener('change', (e) => applyLabelPropsChange((ls) => {
    const v = Number(e.target.value);
    ls.angle = isFinite(v) ? Math.max(-180, Math.min(180, v)) : 0;
  }, true));
  document.getElementById('chk-lp-halo').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.haloEnabled = e.target.checked; }, true));
  document.getElementById('inp-lp-halo-color').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.haloColor = e.target.value; }));
  document.getElementById('rng-lp-halo-width').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.haloWidth = parseFloat(e.target.value); }));
  document.getElementById('chk-lp-leader').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.leaderEnabled = e.target.checked; }, true));
  document.getElementById('sel-lp-leader-mode').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.leaderColorMode = e.target.value; }, true));
  document.getElementById('inp-lp-leader-color').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.leaderColorMode = 'solid'; ls.leaderColor = e.target.value; }));
  document.getElementById('rng-lp-leader-width').addEventListener('input', (e) => applyLabelPropsChange((ls) => { ls.leaderWidth = parseFloat(e.target.value); }));
  document.getElementById('sel-lp-leader-dash').addEventListener('change', (e) => applyLabelPropsChange((ls) => { ls.leaderDash = e.target.value; }, true));
  document.getElementById('btn-lp-reset-defaults').addEventListener('click', () => {
    pushUndoSnapshot();
    state.labelStyle = defaultLabelStyle();
    syncAllInputsFromState();
    syncLabelPropsModalUI();
    if (state.mode === 'map') renderMapCanvas(); else { renderLayoutCanvas(); renderLabelFloatBar(); }
    scheduleAutoSave();
    showToast('Label properties reset');
  });

  // Sheets, Title, Legend, Basemap
  document.getElementById('btn-auto-sheets').addEventListener('click', () => { state.sheetsManuallyEdited = false; autoDetectSheets(); recomputeAndRender(); });
  const applySheetInput = () => {
    const parsed = FI.parseSheetInputList(document.getElementById('inp-sheet-codes').value);
    if (!parsed.length) return showToast('Enter sheet codes e.g. 49442_50443');
    pushUndoSnapshot();
    state.sheetsManuallyEdited = true; updateSheetsFromList(parsed, true); recomputeAndRender();
  };
  document.getElementById('btn-apply-sheets').addEventListener('click', applySheetInput);
  document.getElementById('inp-sheet-codes').addEventListener('keydown', (e) => { if (e.key === 'Enter') applySheetInput(); });
  document.getElementById('inp-block-subtitle').addEventListener('input', (e) => { state.blockSubtitle = e.target.value; syncAutoTitle(); updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('inp-full-title').addEventListener('input', (e) => { state.fullTitle = e.target.value; state.titleManuallyEdited = true; updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('btn-sync-title').addEventListener('click', () => { state.titleManuallyEdited = false; syncAutoTitle(); updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('btn-reset-layout').addEventListener('click', () => {
    pushUndoSnapshot();
    state.layoutBoxes = defaultLayoutBoxes(state.pageOrientation, state.pageSetup);
    state.selectedBox = '';
    applyLayoutBoxesToDom(); renderSheetGrid(); renderCustomElements(); renderContextualInspector(); renderLayoutCanvas(); scheduleAutoSave(); showToast('Layout boxes reset');
  });

  document.getElementById('inp-legend-title').addEventListener('input', (e) => { state.legendTitle = e.target.value; updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('inp-legend-note').addEventListener('input', (e) => { state.legendNote = e.target.value; updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('sel-legend-cols').addEventListener('change', (e) => { state.legendCols = e.target.value; renderLegend(); scheduleAutoSave(); });
  document.getElementById('rng-legend-font').addEventListener('input', (e) => { state.legendFontSize = parseFloat(e.target.value); document.getElementById('val-legend-font').textContent = e.target.value; renderLegend(); scheduleAutoSave(); });

  document.getElementById('btn-open-legend-modal').addEventListener('click', openLegendModal);
  document.getElementById('btn-open-legend-modal-2').addEventListener('click', openLegendModal);
  document.getElementById('btn-close-legend-modal').addEventListener('click', () => document.getElementById('legend-modal').classList.add('hidden'));
  document.getElementById('modal-legend-title').addEventListener('input', (e) => { state.legendTitle = e.target.value; document.getElementById('inp-legend-title').value = e.target.value; updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('modal-legend-note').addEventListener('input', (e) => { state.legendNote = e.target.value; document.getElementById('inp-legend-note').value = e.target.value; updateQaBadges(); scheduleAutoSave(); });
  document.getElementById('btn-modal-add-custom').addEventListener('click', () => { addManualFlight(); renderLegendModalTable(); });

  const redrawCurrent = () => { if (state.mode === 'map') renderMapCanvas(); else renderLayoutCanvas(); scheduleAutoSave(); };
  const scheduleRedrawCurrent = () => { if (state.mode === 'map') scheduleMapCanvasRender(); else scheduleLayoutCanvasRender(); scheduleAutoSave(); };
  let basemapOpacityRaf = 0;
  const scheduleBasemapOpacityRedraw = () => {
    if (!basemapOpacityRaf) {
      basemapOpacityRaf = requestAnimationFrame(() => {
        basemapOpacityRaf = 0;
        if (state.mode === 'map') renderMapBasemapOnly(); else renderLayoutBasemapOnly();
      });
    }
    scheduleAutoSave();
  };
  document.getElementById('chk-snap-shp').addEventListener('change', (e) => { pushUndoSnapshot(); state.snapToPlanned = e.target.checked; recomputeAndRender(); });
  document.getElementById('chk-show-unflown').addEventListener('change', (e) => { pushUndoSnapshot(); state.showUnflown = e.target.checked; redrawCurrent(); });
  document.getElementById('chk-show-area').addEventListener('change', (e) => { pushUndoSnapshot(); state.showProjectArea = e.target.checked; redrawCurrent(); });
  document.getElementById('chk-show-dots').addEventListener('change', (e) => { pushUndoSnapshot(); state.showDots = e.target.checked; redrawCurrent(); });
  document.getElementById('chk-show-labels').addEventListener('change', (e) => { pushUndoSnapshot(); state.showLabels = e.target.checked; redrawCurrent(); });
  document.getElementById('chk-show-grid').addEventListener('change', (e) => { pushUndoSnapshot(); state.showSheetGrid = e.target.checked; renderSheetGrid(); scheduleAutoSave(); });
  document.getElementById('chk-label-color').addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.labelStyle.colorMode = e.target.checked ? 'flight' : 'solid';
    state.labelColorByFlight = e.target.checked;
    redrawCurrent();
  });
  document.getElementById('chk-label-leader').addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.labelStyle.leaderEnabled = e.target.checked;
    state.labelShowLeader = e.target.checked;
    redrawCurrent();
  });
  const toggleBasemapOnOff = () => {
    pushUndoSnapshot();
    const isCurrentlyOn = getEffectiveBasemapStyle() !== 'none';
    if (isCurrentlyOn) {
      state.showBasemap = false;
    } else {
      state.showBasemap = true;
      if (!state.basemapStyle || state.basemapStyle === 'none') {
        state.basemapStyle = 'esri_topo';
        document.getElementById('sel-basemap').value = state.basemapStyle;
      }
    }
    syncBasemapToggleButtons();
    scheduleBasemapOpacityRedraw();
    showToast(state.showBasemap ? 'Basemap: ON' : 'Basemap: OFF', 1400);
  };
  document.getElementById('btn-toggle-basemap-map')?.addEventListener('click', toggleBasemapOnOff);
  document.getElementById('btn-toggle-basemap-lay')?.addEventListener('click', toggleBasemapOnOff);
  document.getElementById('btn-toggle-basemap-lay-hud')?.addEventListener('click', toggleBasemapOnOff);
  document.getElementById('chk-show-ref-polys')?.addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.showRefPolygons = e.target.checked;
    redrawCurrent();
  });
  document.getElementById('sel-basemap').addEventListener('change', (e) => {
    pushUndoSnapshot();
    state.basemapStyle = e.target.value;
    state.showBasemap = e.target.value !== 'none';
    syncBasemapToggleButtons();
    scheduleBasemapOpacityRedraw();
  });
  document.getElementById('rng-basemap-opacity').addEventListener('input', (e) => { state.basemapOpacity = Number(e.target.value) / 100; document.getElementById('val-basemap-opacity').textContent = e.target.value + '%'; scheduleBasemapOpacityRedraw(); });
  document.getElementById('rng-line-width').addEventListener('input', (e) => { state.lineWidth = parseFloat(e.target.value); document.getElementById('val-line-width').textContent = e.target.value; scheduleRedrawCurrent(); });
  document.getElementById('rng-label-size').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    state.labelStyle.fontSize = v;
    state.labelSize = v;
    document.getElementById('val-label-size').textContent = e.target.value;
    scheduleRedrawCurrent();
  });

  // Shared TGIS Office GIS Export (GPKG / KML / KMZ / Shapefile .zip / GeoJSON) + Report JPG/PDF/JSON
  const FI_EXPORT_FORMATS = {
    gpkg: {
      label: 'Export GeoPackage (.gpkg)',
      hint: 'Exports selected layers into one standard OGC GeoPackage (WGS84 / EPSG:4326, UTF-8 Thai-safe) ready for ArcGIS Pro & QGIS.'
    },
    kml: {
      label: 'Export KML (.kml)',
      hint: 'Exports selected layers as Google Earth KML with preserved flight colors, labels & attributes.'
    },
    kmz: {
      label: 'Export KMZ (.kmz)',
      hint: 'Exports selected layers as a single compressed KMZ package ready for Google Earth & ArcGIS Pro.'
    },
    shp: {
      label: 'Export Shapefile (.zip)',
      hint: 'Exports selected layers as WGS84 (EPSG:4326) Shapefiles (.shp, .shx, .dbf, .prj, .cpg UTF-8) packaged in one .zip.'
    },
    geojson: {
      label: 'Export GeoJSON',
      hint: 'Exports 1 layer as .geojson (WGS84) or multiple layers cleanly packaged inside one .zip.'
    }
  };
  let activeFiExportFormat = 'gpkg';

  function readFiExportOptions() {
    return {
      format: activeFiExportFormat,
      splitByFlight: !document.getElementById('rad-exp-combined').checked,
      includeLines: document.getElementById('chk-exp-lines').checked,
      includeArea: document.getElementById('chk-exp-area').checked,
      includeEoPoints: document.getElementById('chk-exp-eo').checked,
      includePlanned: document.getElementById('chk-exp-planned').checked
    };
  }

  function buildFlightIndexExportLayers(opts) {
    const o = opts || readFiExportOptions();
    const geo = window.TGISGeo;
    const bridge = window.TGISBridge;
    if (!bridge) return { codeStr: 'FlightIndex', layers: [] };
    const handoff = bridge.buildFlightIndexHandoff(state, {
      splitByFlight: o.splitByFlight,
      includeLines: o.includeLines,
      includeArea: o.includeArea,
      includeEoPoints: o.includeEoPoints
    });
    const activeZone = getActiveUtmZone();
    const layers = (handoff.layers || []).map((spec) => {
      const st = spec.style || {};
      const normFeats = (spec.features || []).map((f) => {
        const normGeom = (geo && typeof geo.normalizeGeometry === 'function')
          ? geo.normalizeGeometry(f.geometry, activeZone)
          : f.geometry;
        return normGeom ? { type: 'Feature', properties: { ...(f.properties || {}) }, geometry: normGeom } : null;
      }).filter(Boolean);
      return {
        name: spec.name,
        group: spec.group || '',
        geometryType: spec.geometryType || 'line',
        features: normFeats,
        symbology: {
          mode: st.mode || 'single',
          single: {
            fillColor: st.fillColor || '#2457a7',
            fillOpacity: st.fillOpacity !== undefined ? st.fillOpacity : (spec.geometryType === 'polygon' ? 0.1 : 1),
            strokeColor: st.strokeColor || '#2457a7',
            strokeWidth: st.strokeWidth !== undefined ? st.strokeWidth : 2.6,
            pointSize: st.pointSize !== undefined ? st.pointSize : 4
          },
          categorized: {
            field: st.catField || 'flight',
            strokeWidth: st.catStrokeWidth !== undefined ? st.catStrokeWidth : 2.6,
            categories: Array.isArray(st.categories) ? st.categories : []
          }
        },
        labels: { field: spec.labelField || '' }
      };
    }).filter((l) => l.features.length > 0);

    if (o.includePlanned && Array.isArray(state.plannedLines) && state.plannedLines.length) {
      const pFeats = state.plannedLines.map((pl, idx) => {
        const rawG = { type: 'LineString', coordinates: [[Number(pl.p0[0]), Number(pl.p0[1])], [Number(pl.p1[0]), Number(pl.p1[1])]] };
        const normG = (geo && typeof geo.normalizeGeometry === 'function') ? geo.normalizeGeometry(rawG, activeZone) : rawG;
        return {
          type: 'Feature',
          properties: {
            line_id: pl.lineId || `L${idx + 1}`,
            axis: pl.axis || '',
            length_m: Math.round(Number(pl.lengthM) || 0)
          },
          geometry: normG
        };
      });
      layers.push({
        name: `${handoff.codeStr}_PlannedLines`,
        group: handoff.groupName || '',
        geometryType: 'line',
        features: pFeats,
        symbology: {
          mode: 'single',
          single: { fillColor: '#64748b', fillOpacity: 1, strokeColor: '#64748b', strokeWidth: 1.5, pointSize: 4 },
          categorized: { field: '', strokeWidth: 1.5, categories: [] }
        },
        labels: { field: 'line_id' }
      });
    }
    return { codeStr: handoff.codeStr || 'FlightIndex', layers };
  }

  function setActiveFiExportFormat(fmt) {
    activeFiExportFormat = FI_EXPORT_FORMATS[fmt] ? fmt : 'gpkg';
    const info = FI_EXPORT_FORMATS[activeFiExportFormat];
    document.querySelectorAll('#fi-export-format-pills [data-fi-exp-fmt]').forEach((b) => {
      b.classList.toggle('active-toggle', b.getAttribute('data-fi-exp-fmt') === activeFiExportFormat);
    });
    const hintEl = document.getElementById('fi-export-format-hint');
    if (hintEl) hintEl.textContent = info.hint;
    const btnEl = document.getElementById('btn-do-fi-export');
    if (btnEl) btnEl.textContent = info.label;
  }

  function updateFiExportPreview() {
    const sumEl = document.getElementById('fi-export-summary');
    const btnEl = document.getElementById('btn-do-fi-export');
    if (!sumEl) return;
    const built = buildFlightIndexExportLayers();
    if (!built.layers.length) {
      sumEl.textContent = 'No exportable layers selected. Import EO files or SHP lines first.';
      if (btnEl) btnEl.disabled = true;
      return;
    }
    if (btnEl) btnEl.disabled = false;
    const totalFeats = built.layers.reduce((s, l) => s + l.features.length, 0);
    const names = built.layers.slice(0, 4).map((l) => `${l.name} (${l.features.length})`).join(', ');
    const more = built.layers.length > 4 ? ` +${built.layers.length - 4} more` : '';
    sumEl.textContent = `${built.layers.length} layer${built.layers.length > 1 ? 's' : ''} (${totalFeats} features): ${names}${more}`;
  }

  function openFlightExportModal() {
    setActiveFiExportFormat(activeFiExportFormat);
    updateFiExportPreview();
    document.getElementById('export-modal').classList.remove('hidden');
  }

  async function saveExportBlob(filename, blob, mime) {
    if (window.TGISPlatform && typeof window.TGISPlatform.saveFile === 'function') {
      const res = await window.TGISPlatform.saveFile(filename, blob, mime);
      if (res && res.cancelled) return false;
      return true;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  }

  async function executeFlightIndexGisExport(optsOverride) {
    const IO = window.TGISIO;
    if (!IO) throw new Error('Shared TGISIO export engine unavailable.');
    const opts = optsOverride ? { ...readFiExportOptions(), ...optsOverride } : readFiExportOptions();
    const built = buildFlightIndexExportLayers(opts);
    if (!built.layers.length) {
      showToast('No layers selected to export.');
      return null;
    }
    const baseName = IO.sanitizeFilename(state.projectName || built.codeStr || 'FlightIndex', 'FlightIndex');
    const fmt = opts.format || 'gpkg';
    let filename = '';
    let mime = 'application/octet-stream';
    let bytes = null;

    if (fmt === 'gpkg') {
      showToast('Building GeoPackage (.gpkg)...', 0);
      bytes = await IO.exportLayersToGpkgBytes(built.layers);
      filename = `${baseName}_FlightIndex.gpkg`;
      mime = 'application/geopackage+sqlite3';
    } else if (fmt === 'kml') {
      const kmlText = IO.exportLayersToKmlAsync
        ? await IO.exportLayersToKmlAsync(built.layers, state.fullTitle || baseName)
        : IO.exportLayersToKml(built.layers, state.fullTitle || baseName);
      bytes = new TextEncoder().encode(kmlText);
      filename = `${baseName}_FlightIndex.kml`;
      mime = 'application/vnd.google-earth.kml+xml';
    } else if (fmt === 'kmz') {
      bytes = IO.exportLayersToKmzAsync
        ? await IO.exportLayersToKmzAsync(built.layers, state.fullTitle || baseName)
        : IO.exportLayersToKmz(built.layers, state.fullTitle || baseName);
      filename = `${baseName}_FlightIndex.kmz`;
      mime = 'application/vnd.google-earth.kmz';
    } else if (fmt === 'shp') {
      bytes = IO.exportLayersToShapefileZipAsync
        ? await IO.exportLayersToShapefileZipAsync(built.layers)
        : IO.exportLayersToShapefileZip(built.layers);
      filename = `${baseName}_FlightIndex_SHP.zip`;
      mime = 'application/zip';
    } else if (fmt === 'geojson') {
      const pkg = IO.exportLayersToGeoJsonPackageAsync
        ? await IO.exportLayersToGeoJsonPackageAsync(built.layers, `${baseName}_FlightIndex`)
        : IO.exportLayersToGeoJsonPackage(built.layers, `${baseName}_FlightIndex`);
      bytes = pkg.data;
      filename = pkg.filename;
      mime = pkg.mime;
    }

    if (opts.returnBytesOnly) {
      return { filename, mime, bytes, layerCount: built.layers.length };
    }
    const blob = new Blob([bytes], { type: mime });
    const saved = await saveExportBlob(filename, blob, mime);
    if (saved) {
      document.getElementById('export-modal').classList.add('hidden');
      showToast(`Exported ${filename} (${built.layers.length} layer${built.layers.length > 1 ? 's' : ''})`);
    }
    return { filename, mime, size: bytes.byteLength || bytes.length, layerCount: built.layers.length };
  }

  window.__TGIS_FLIGHT_EXPORT__ = executeFlightIndexGisExport;
  const topbarExportBtn = document.getElementById('btn-topbar-export-menu');
  const topbarExportMenu = document.getElementById('topbar-export-menu');
  const closeTopbarExportMenu = () => {
    if (topbarExportMenu) topbarExportMenu.classList.add('hidden');
    if (topbarExportBtn) topbarExportBtn.setAttribute('aria-expanded', 'false');
  };
  if (topbarExportBtn && topbarExportMenu) {
    topbarExportBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const willOpen = topbarExportMenu.classList.contains('hidden');
      topbarExportMenu.classList.toggle('hidden', !willOpen);
      topbarExportBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (ev) => {
      if (!ev.target.closest('#topbar-export-wrap')) closeTopbarExportMenu();
    });
  }
  document.getElementById('btn-open-export-modal').addEventListener('click', () => {
    closeTopbarExportMenu();
    openFlightExportModal();
  });
  document.getElementById('btn-close-export-modal').addEventListener('click', () => document.getElementById('export-modal').classList.add('hidden'));
  document.getElementById('btn-cancel-export-modal').addEventListener('click', () => document.getElementById('export-modal').classList.add('hidden'));
  document.querySelectorAll('#fi-export-format-pills [data-fi-exp-fmt]').forEach((b) => {
    b.addEventListener('click', () => setActiveFiExportFormat(b.getAttribute('data-fi-exp-fmt')));
  });
  ['rad-exp-split', 'rad-exp-combined', 'chk-exp-lines', 'chk-exp-area', 'chk-exp-eo', 'chk-exp-planned'].forEach((id) => {
    document.getElementById(id).addEventListener('change', updateFiExportPreview);
  });
  document.getElementById('btn-do-fi-export').addEventListener('click', async () => {
    try {
      await executeFlightIndexGisExport();
    } catch (err) {
      showToast('Export failed: ' + (err && err.message ? err.message : err), 5000);
    }
  });

  // Export & Local Save
  document.getElementById('btn-export-jpg').addEventListener('click', () => {
    closeTopbarExportMenu();
    exportReportJpg();
  });
  document.getElementById('btn-export-pdf-top')?.addEventListener('click', () => {
    closeTopbarExportMenu();
    exportReportPdf();
  });
  document.getElementById('btn-modal-export-jpg').addEventListener('click', () => {
    document.getElementById('export-modal').classList.add('hidden');
    exportReportJpg();
  });
  document.getElementById('btn-export-pdf').addEventListener('click', () => {
    document.getElementById('export-modal').classList.add('hidden');
    exportReportPdf();
  });
  document.getElementById('btn-save-json').addEventListener('click', async () => {
    const safeName = (state.projectName || 'FlightIndex').replace(/[\s/\\:*?"<>|]+/g, '_') + '_FlightIndex.json';
    const projBlob = new Blob([JSON.stringify(buildProjectPayload())], { type: 'application/json' });
    const saved = await saveExportBlob(safeName, projBlob, 'application/json');
    if (saved) {
      document.getElementById('export-modal').classList.add('hidden');
      showToast(`Saved ${safeName}`);
    }
  });

  // Cloud Hub (Unified 3-Tab: Drive / Profiles / Local & GitHub)
  document.getElementById('btn-cloud-hub').addEventListener('click', () => openCloudModal('browser'));
  document.getElementById('btn-close-cloud').addEventListener('click', () => document.getElementById('cloud-modal').classList.add('hidden'));
  document.querySelectorAll('[data-fi-cloud-tab]').forEach((b) => {
    b.addEventListener('click', () => setFiCloudTab(b.getAttribute('data-fi-cloud-tab')));
  });
  document.getElementById('btn-fi-cloud-goto-setup')?.addEventListener('click', () => setFiCloudTab('setup'));
  document.getElementById('btn-fi-cloud-import')?.addEventListener('click', importSelectedFiCloudFile);
  document.getElementById('btn-fi-cloud-trash')?.addEventListener('click', async () => {
    if (!fiCloudSelectedFile) return;
    const f = fiCloudSelectedFile;
    const prof = window.TGISCloud.getProfileById(document.getElementById('cloud-profile-select').value);
    if (!prof) return;
    if (!confirm(`Move "${f.name}" to Google Drive Trash?`)) return;
    try {
      await window.TGISCloud.trashFile(prof, f.id);
      if (state.cloudFileId === f.id) {
        state.cloudFileId = '';
        state.cloudUpdatedAt = '';
      }
      await browseCloudFolder(state.cloudBrowsedFolderId || '', true);
      showToast(`Moved ${f.name} to Trash`);
    } catch (err) { setFiCloudStatus(err && err.message ? err.message : String(err), true); }
  });
  document.getElementById('btn-fi-cloud-pull')?.addEventListener('click', async () => {
    if (!state.cloudFileId || !window.TGISCloud) return;
    const prof = (typeof window.TGISCloud.findMatchingProfile === 'function'
      ? window.TGISCloud.findMatchingProfile({ profileId: state.cloudProfileId, profileUrl: state.cloudProfileUrl, rootFolderId: state.cloudRootFolderId })
      : window.TGISCloud.getProfileById(state.cloudProfileId)) || window.TGISCloud.getActiveProfile();
    if (!prof) return;
    setFiCloudStatus('Syncing latest…', false);
    try {
      const dl = await window.TGISCloud.readFile(prof, state.cloudFileId);
      const fileObj = (dl && dl.file) ? dl.file : dl;
      if (!fileObj || !fileObj.content) throw new Error('Empty Drive file');
      loadProjectPayload(JSON.parse(String(fileObj.content)));
      state.cloudUpdatedAt = fileObj.updatedAt || new Date().toISOString();
      state.cloudSyncedSig = computeFlightCloudSyncSig();
      await flushAutoSaveNow();
      document.getElementById('cloud-modal').classList.add('hidden');
      showToast(`Synced ${state.cloudFileName || 'project'}`);
    } catch (err) {
      setFiCloudStatus(err && err.message ? err.message : String(err), true);
    }
  });
  document.getElementById('fi-setup-profile-select')?.addEventListener('change', (e) => {
    populateFiCloudSetupForm(e.target.value);
  });
  document.getElementById('btn-fi-setup-new')?.addEventListener('click', () => {
    populateFiCloudSetupForm('__new__');
    document.getElementById('fi-setup-name')?.focus();
  });
  document.getElementById('btn-fi-setup-del')?.addEventListener('click', () => {
    const id = document.getElementById('fi-setup-profile-select')?.value;
    if (!id || id === '__new__' || !window.TGISCloud) return;
    if (!confirm('Delete this Drive profile?')) return;
    window.TGISCloud.deleteProfile(id);
    populateFiCloudSetupForm();
    setFiCloudStatus('Profile deleted', false);
  });
  document.getElementById('btn-fi-setup-copy')?.addEventListener('click', async () => {
    const name = (document.getElementById('fi-setup-name')?.value || '').trim();
    const url = (document.getElementById('fi-setup-url')?.value || '').trim();
    if (!url || !window.TGISCloud || !window.TGISCloud.encodeShareConfig) {
      setFiCloudStatus('Enter Web App URL first', true);
      return;
    }
    const code = window.TGISCloud.encodeShareConfig({ name: name || 'TGIS Drive', url });
    try {
      await navigator.clipboard.writeText(code);
      setFiCloudStatus('Config copied', false);
    } catch (_) {
      prompt('Copy config code:', code);
    }
  });
  document.getElementById('btn-fi-setup-paste')?.addEventListener('click', async () => {
    if (!window.TGISCloud || !window.TGISCloud.decodeShareConfig) return;
    const raw = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('Paste shared config code:', '')
      : prompt('Paste shared config code:');
    if (!raw) return;
    try {
      const cfg = window.TGISCloud.decodeShareConfig(raw);
      populateFiCloudSetupForm('__new__');
      if (document.getElementById('fi-setup-name')) document.getElementById('fi-setup-name').value = cfg.name || '';
      if (document.getElementById('fi-setup-url')) document.getElementById('fi-setup-url').value = cfg.url || '';
      setFiCloudStatus('Config loaded — enter PIN & Save', false);
    } catch (err) {
      setFiCloudStatus(err && err.message ? err.message : 'Invalid config code', true);
    }
  });
  document.getElementById('btn-fi-setup-save')?.addEventListener('click', async () => {
    if (!window.TGISCloud) return;
    const selVal = document.getElementById('fi-setup-profile-select')?.value;
    const name = (document.getElementById('fi-setup-name')?.value || '').trim() || 'TGIS Drive';
    const pin = (document.getElementById('fi-setup-pin')?.value || '').trim();
    const url = (document.getElementById('fi-setup-url')?.value || '').trim();
    if (!url) { setFiCloudStatus('Web App URL required', true); return; }
    setFiCloudStatus('Testing connection…', false);
    try {
      const existing = (selVal && selVal !== '__new__') ? window.TGISCloud.getProfileById(selVal) : null;
      const draft = { ...(existing || {}), name, pin, url };
      const pingRes = await window.TGISCloud.ping(draft);
      if (pingRes && pingRes.rootFolderId) draft.rootFolderId = pingRes.rootFolderId;
      if (pingRes && pingRes.rootFolderName) draft.rootFolderName = pingRes.rootFolderName;
      const saved = window.TGISCloud.upsertProfile(draft);
      if (saved && saved.id) window.TGISCloud.setActiveProfile(saved.id);
      populateFiCloudSetupForm(saved && saved.id);
      setFiCloudStatus(`Connected (${draft.rootFolderName || 'Drive'})`, false);
    } catch (err) {
      setFiCloudStatus(err && err.message ? err.message : 'Connection failed', true);
    }
  });
  document.getElementById('cloud-profile-select').addEventListener('change', (e) => {
    if (window.TGISCloud) window.TGISCloud.setActiveProfile(e.target.value);
    state.cloudBreadcrumb = [];
    browseCloudFolder('', false);
  });
  document.getElementById('btn-cloud-refresh').addEventListener('click', () => {
    const prof = window.TGISCloud.getProfileById(document.getElementById('cloud-profile-select').value);
    if (prof && typeof window.TGISCloud.invalidateFolderCache === 'function') {
      window.TGISCloud.invalidateFolderCache(prof.id);
    }
    browseCloudFolder(state.cloudBrowsedFolderId || state.cloudFolderId || '', true);
  });
  document.getElementById('btn-cloud-new-folder').addEventListener('click', async () => {
    const name = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('New folder name:', '')
      : prompt('New folder name:');
    if (!name || !name.trim()) return;
    const prof = window.TGISCloud.getProfileById(document.getElementById('cloud-profile-select').value); if (!prof) return;
    const targetDir = state.cloudBrowsedFolderId || state.cloudFolderId || '';
    try { await window.TGISCloud.createFolder(prof, targetDir, name.trim()); await browseCloudFolder(targetDir, true); } catch (err) { showToast(err.message); }
  });
  document.getElementById('cloud-save-name').addEventListener('input', updateCloudSaveHereBtnLabel);
  document.getElementById('btn-cloud-save-here').addEventListener('click', async () => {
    const prof = window.TGISCloud.getProfileById(document.getElementById('cloud-profile-select').value); if (!prof) return;
    let fileName = document.getElementById('cloud-save-name').value.trim() || 'FlightIndex.json';
    if (!/\.json$/i.test(fileName)) fileName += '.json';
    const lowerName = fileName.toLowerCase();
    const targetFolderId = state.cloudBrowsedFolderId || '';
    const files = Array.isArray(state.cloudFolderFiles) ? state.cloudFolderFiles : [];
    const nameMatch = files.find((f) => String(f.name || '').toLowerCase() === lowerName);
    const sameProfile = typeof window.TGISCloud.isSameCloudProfile === 'function'
      ? window.TGISCloud.isSameCloudProfile({ profileId: state.cloudProfileId, profileUrl: state.cloudProfileUrl, rootFolderId: state.cloudRootFolderId }, prof)
      : (state.cloudProfileId === prof.id);
    const sameFolder = !targetFolderId || targetFolderId === state.cloudFolderId;
    let targetFileId = '';
    if (nameMatch && nameMatch.id) {
      targetFileId = nameMatch.id;
    } else if (
      state.cloudFileId &&
      sameProfile &&
      sameFolder &&
      String(state.cloudFileName || '').toLowerCase() === lowerName
    ) {
      targetFileId = state.cloudFileId;
    }
    const isOverwrite = Boolean(targetFileId);
    const expectedUpdatedAt = (targetFileId && targetFileId === state.cloudFileId) ? (state.cloudUpdatedAt || '') : '';
    const saveOnce = async (forceFlag) => {
      const payload = buildProjectPayload();
      if (!isOverwrite) payload.cloudLink = null;
      return await window.TGISCloud.saveTextFile(prof, {
        fileId: targetFileId,
        folderId: targetFolderId,
        fileName,
        content: JSON.stringify(payload),
        mimeType: 'application/json',
        expectedUpdatedAt,
        force: Boolean(forceFlag),
        overwriteByName: isOverwrite ? undefined : false
      });
    };
    showToast(`${isOverwrite ? 'Overwriting' : 'Uploading'} ${fileName}...`, 0);
    try {
      let res = await saveOnce(false);
      if (res && res.conflict) {
        const tStr = window.TGISCloud.formatCloudTime ? window.TGISCloud.formatCloudTime(res.remoteUpdatedAt) : res.remoteUpdatedAt;
        if (!confirm(`"${fileName}" was updated on Google Drive at ${tStr}. Overwrite Drive with this device's version?`)) {
          showToast('Save cancelled — click Load on the file to pull latest from Drive');
          return;
        }
        res = await saveOnce(true);
      }
      const savedFile = (res && res.file) || res || {};
      state.cloudProfileId = prof.id;
      state.cloudProfileUrl = prof.url || '';
      state.cloudRootFolderId = prof.rootFolderId || '';
      state.cloudFolderId = targetFolderId;
      state.cloudFileId = savedFile.id || targetFileId || state.cloudFileId;
      state.cloudFileName = savedFile.name || fileName;
      state.cloudUpdatedAt = savedFile.updatedAt || new Date().toISOString();
      state.cloudSyncedSig = computeFlightCloudSyncSig();
      await flushAutoSaveNow();
      await browseCloudFolder(targetFolderId, true);
      showToast(`${isOverwrite ? 'Overwrote' : 'Saved'} ${state.cloudFileName} on Drive`);
    } catch (err) { showToast(err.message); }
  });

  // 2-Way Add-to-Map Bridge (launched from TGIS Toolbox)
  function readSendOverviewOptions() {
    const split = !document.getElementById('rad-so-combined').checked;
    return {
      splitByFlight: split,
      includeLines: true,
      includeEndpoints: document.getElementById('chk-so-endpoints').checked,
      includeArea: document.getElementById('chk-so-area').checked,
      autoUpdateLayout: document.getElementById('chk-so-layout').checked,
      includeEoPoints: document.getElementById('chk-so-eo').checked
    };
  }

  function updateSendOverviewPreview() {
    const sumEl = document.getElementById('send-overview-summary');
    const btnEl = document.getElementById('btn-do-send-overview');
    const eoHint = document.getElementById('so-eo-count-hint');
    if (!sumEl || !window.TGISBridge) return;
    const opts = readSendOverviewOptions();
    const preview = window.TGISBridge.buildFlightIndexHandoff(state, opts);
    if (eoHint) {
      const cnt = preview.eoPointCount || 0;
      eoHint.textContent = cnt > 2000
        ? `(${cnt.toLocaleString()} pts — large, may slow down on iPad)`
        : (cnt > 0 ? `(${cnt.toLocaleString()} pts)` : '');
      eoHint.style.color = cnt > 2000 ? 'var(--warn)' : '';
    }
    const lineLayers = preview.layers.filter((l) => l.geometryType === 'line');
    const areaLayers = preview.layers.filter((l) => l.geometryType === 'polygon');
    const epLayers = preview.layers.filter((l) => l.bridgeKey && l.bridgeKey.startsWith('fi_endpoints::'));
    const eoLayers = preview.layers.filter((l) => l.bridgeKey && l.bridgeKey.startsWith('fi_eo::'));
    if (!preview.layers.length) {
      sumEl.textContent = 'No flight lines or L7018 sheets yet. Import EO or SHP first.';
      if (btnEl) btnEl.disabled = true;
      return;
    }
    if (btnEl) btnEl.disabled = false;
    const parts = [];
    if (lineLayers.length) {
      const totalSegs = lineLayers.reduce((s, l) => s + l.features.length, 0);
      parts.push(opts.splitByFlight
        ? `${lineLayers.length} flight line layer${lineLayers.length > 1 ? 's' : ''} (${totalSegs} seg)`
        : `1 combined flight layer (${totalSegs} seg)`);
    }
    if (epLayers.length) parts.push(`Endpoint Labels (${epLayers[0].features.length} pts)`);
    if (areaLayers.length) parts.push(`ProjectArea (${areaLayers[0].features.length} sheets)`);
    if (eoLayers.length) parts.push(`EO Points (${eoLayers[0].features.length.toLocaleString()} pts)`);
    if (opts.autoUpdateLayout) parts.push('Auto-fill Layout');
    sumEl.textContent = `Group "${preview.groupName}" — ${parts.join(' + ')}`;
  }

  function openSendOverviewModal() {
    updateSendOverviewPreview();
    document.getElementById('send-overview-modal').classList.remove('hidden');
  }

  async function executeSendToOverview(optsOverride) {
    if (!window.TGISBridge) return false;
    const opts = optsOverride || readSendOverviewOptions();
    const payload = window.TGISBridge.buildFlightIndexHandoff(state, opts);
    if (!payload || !payload.layers || !payload.layers.length) {
      showToast('No flight lines or area available to add.');
      return false;
    }
    document.getElementById('send-overview-modal').classList.add('hidden');
    fiNavigatingAway = true;
    clearTimeout(saveTimer);
    showToast('Adding to Main Map...', 0);
    await flushAutoSaveNow();
    const pushedOk = await window.TGISBridge.pushHandoff('to-overview', payload);
    if (!pushedOk) {
      fiNavigatingAway = false;
      showToast('Failed to transfer layers to Main Map (storage quota or IndexedDB blocked).', 6000);
      return false;
    }
    window.location.href = './index.html?bridge=from-flight';
    return true;
  }

  document.getElementById('btn-send-overview').addEventListener('click', openSendOverviewModal);
  document.getElementById('btn-close-send-overview').addEventListener('click', () => document.getElementById('send-overview-modal').classList.add('hidden'));
  document.getElementById('btn-cancel-send-overview').addEventListener('click', () => document.getElementById('send-overview-modal').classList.add('hidden'));
  document.getElementById('rad-so-split').addEventListener('change', updateSendOverviewPreview);
  document.getElementById('rad-so-combined').addEventListener('change', updateSendOverviewPreview);
  document.getElementById('chk-so-endpoints').addEventListener('change', updateSendOverviewPreview);
  document.getElementById('chk-so-area').addEventListener('change', updateSendOverviewPreview);
  document.getElementById('chk-so-layout').addEventListener('change', updateSendOverviewPreview);
  document.getElementById('chk-so-eo').addEventListener('change', updateSendOverviewPreview);
  document.getElementById('btn-do-send-overview').addEventListener('click', () => executeSendToOverview());

  let wasDrawerMode = typeof isDrawerLayout === 'function' ? isDrawerLayout() : (window.innerWidth <= 980);
  let lastResizeW = window.innerWidth;
  let viewportResizeTimer = null;
  const applyViewportResize = (forceRedraw = false) => {
    const curW = window.innerWidth;
    const widthChanged = curW !== lastResizeW;
    const nowDrawer = typeof isDrawerLayout === 'function' ? isDrawerLayout() : (curW <= 980);
    if (nowDrawer && !wasDrawerMode) {
      setSidebarCollapsed('workspace-map', true);
      setSidebarCollapsed('workspace-layout', true);
    } else if (!nowDrawer && wasDrawerMode) {
      document.getElementById('map-sidebar-backdrop')?.classList.add('hidden');
      document.getElementById('layout-sidebar-backdrop')?.classList.add('hidden');
    }
    wasDrawerMode = nowDrawer;
    lastResizeW = curW;
    // Ignore virtual-keyboard height-only resizes while typing on iPad/mobile
    const activeTag = document.activeElement ? document.activeElement.tagName : '';
    if (!forceRedraw && !widthChanged && (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT')) {
      return;
    }
    if (state.mode === 'map') scheduleMapCanvasRender(); else fitLayoutPaper();
  };
  const handleViewportResize = () => {
    clearTimeout(viewportResizeTimer);
    viewportResizeTimer = setTimeout(() => applyViewportResize(false), 100);
  };
  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('orientationchange', () => {
    clearTimeout(viewportResizeTimer);
    viewportResizeTimer = setTimeout(() => applyViewportResize(true), 120);
  });
}

window.__TGIS_FLIGHT_STATE__ = state;
window.__TGIS_FLIGHT_API__ = {
  handleImportedFiles, importReferencePolygonFiles, renderRefPolyLists, recomputeAndRender, renderHighResReportCanvas,
  buildProjectPayload, loadProjectPayload, selectCorridor, deselectCorridor,
  setWorkspaceMode, setMapSidebarTab, addManualFlight, flushAutoSaveNow,
  createNewProject, switchActiveProject, fitLayoutPaper, openLegendModal,
  performUndo, setPageOrientation, setPageSize, getSheetDims,
  openEoStyleModal, openLabelPropsModal, resolveEoPointStyle, resolveLabelRenderProps,
  drawAllEoPointsToCanvas, addCustomElement, deleteCustomElement, duplicateCustomElement,
  selectLayoutBox, renderContextualInspector, renderCustomElements,
  openTemplatesModal, buildLayoutTemplatePayload, applyLayoutTemplate,
  computeScaleBarSpec, computeMissionSummaryRows,
  sendToOverview: async (opts) => {
    if (!window.TGISBridge) return false;
    const payload = window.TGISBridge.buildFlightIndexHandoff(state, opts || { splitByFlight: true, includeLines: true, includeArea: true, includeEoPoints: false });
    if (!payload || !payload.layers || !payload.layers.length) return false;
    await flushAutoSaveNow();
    const pushedOk = await window.TGISBridge.pushHandoff('to-overview', payload);
    if (!pushedOk) {
      showToast('Failed to transfer layers to Main Map (storage quota or IndexedDB blocked).', 6000);
      return false;
    }
    window.location.href = './index.html?bridge=from-flight';
    return true;
  }
};

async function applyOverviewBridgeHandoff(payload) {
  if (!payload || !Array.isArray(payload.lines) || !payload.lines.length) return false;
  const desiredName = String(payload.sourceProjectName || payload.layerName || 'Overview Lines').trim();
  const isBlank = !state.flights.length && !state.plannedLines.length;
  if (isBlank) {
    state.projectName = desiredName;
    const curMeta = state.projectIndex.find((p) => p.id === state.projectId);
    if (curMeta) curMeta.name = desiredName;
  } else {
    await createNewProject(desiredName);
  }
  state.plannedLines = payload.lines;
  state.plannedSourceName = payload.layerName || 'Overview Layer';
  updateShpStatusUI();
  autoDetectSheets();
  recomputeAndRender(true);
  renderProjectSelect();
  await flushAutoSaveNow();
  showToast(`Loaded ${payload.lines.length} planned line${payload.lines.length > 1 ? 's' : ''} from Overview`);
  return true;
}

(async () => {
  initListeners();
  if (typeof isDrawerLayout === 'function' ? isDrawerLayout() : (window.innerWidth <= 980)) {
    setSidebarCollapsed('workspace-map', true);
    setSidebarCollapsed('workspace-layout', true);
  }
  updateDynamicPrintStyle();
  applyLayoutBoxesToDom();
  await (async () => {
    try { const r = await fetch('./index_l7018.json'); if (r.ok) state.l7018Idx = FI.prepareL7018Index(await r.json()); } catch (_) {}
  })();

  // Restore Auto-Saved Projects from IndexedDB!
  const meta = loadProjectIndexMeta();
  if (meta.projects.length) {
    state.projectIndex = meta.projects;
    const targetId = meta.projects.some((p) => p.id === meta.activeProjectId) ? meta.activeProjectId : meta.projects[0].id;
    await switchActiveProject(targetId);
  } else {
    const id = FI.makeId('proj');
    state.projectId = id;
    state.projectName = 'Untitled Block';
    state.projectIndex = [{ id, name: state.projectName, updatedAt: new Date().toISOString() }];
    resetStateForBlankProject();
    renderProjectSelect();
    recomputeAndRender(true);
  }
  isBooting = false;
  await flushAutoSaveNow();

  // Handle 2-way handoff from Overview Map (?bridge=from-overview)
  if (window.TGISBridge) {
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (params.get('bridge') === 'from-overview') {
        params.delete('bridge');
        const cleanUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '') + (window.location.hash || '');
        try { history.replaceState(null, '', cleanUrl); } catch (_) {}
        const payload = await window.TGISBridge.consumeHandoff('to-flight-index');
        if (payload) {
          await applyOverviewBridgeHandoff(payload);
        }
      }
    } catch (err) {
      console.warn('[TGISBridge] Failed to consume overview handoff:', err);
    }
  }
  // Background Auto-Sync check for Drive-linked Flight Index project
  let fiLastSyncCheckAt = 0;
  let fiSyncChecking = false;
  async function checkFlightIndexCloudUpdate(forceCheck = false) {
    if (fiSyncChecking || isBooting) return;
    if (!state.cloudFileId || !window.TGISCloud || typeof window.TGISCloud.getFileMeta !== 'function') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const now = Date.now();
    if (!forceCheck && (now - fiLastSyncCheckAt) < 15000) return;
    const prof = typeof window.TGISCloud.findMatchingProfile === 'function'
      ? window.TGISCloud.findMatchingProfile({
          profileId: state.cloudProfileId,
          profileUrl: state.cloudProfileUrl,
          rootFolderId: state.cloudRootFolderId
        })
      : window.TGISCloud.getActiveProfile();
    if (!prof || !prof.url) return;
    fiSyncChecking = true;
    fiLastSyncCheckAt = now;
    try {
      const metaRes = await window.TGISCloud.getFileMeta(prof, state.cloudFileId, {
        folderId: state.cloudFolderId || '',
        kind: 'project',
        timeoutMs: 10000
      });
      if (metaRes && metaRes.ok && metaRes.file && metaRes.file.updatedAt) {
        const rMs = Date.parse(metaRes.file.updatedAt);
        const lMs = Date.parse(state.cloudUpdatedAt || '');
        if (isFinite(rMs) && (!isFinite(lMs) || rMs > lMs + 1500)) {
          const isDirtyLocally = Boolean(state.cloudSyncedSig && state.cloudSyncedSig !== computeFlightCloudSyncSig());
          if (isDirtyLocally) {
            const tStr = window.TGISCloud.formatCloudTime ? window.TGISCloud.formatCloudTime(metaRes.file.updatedAt) : metaRes.file.updatedAt;
            if (!confirm(`Newer version of "${state.cloudFileName || state.projectName}" found on Google Drive (${tStr}).\nReplace local unsaved edits with the latest Drive version?`)) {
              return;
            }
          }
          const dl = await window.TGISCloud.readFile(prof, state.cloudFileId);
          const contentStr = (dl && dl.file && dl.file.content) || dl.content || '';
          if (contentStr) {
            loadProjectPayload(JSON.parse(contentStr));
            state.cloudProfileId = prof.id;
            state.cloudProfileUrl = prof.url || '';
            state.cloudRootFolderId = prof.rootFolderId || '';
            state.cloudFileId = (dl && dl.file && dl.file.id) || state.cloudFileId;
            state.cloudFileName = (dl && dl.file && dl.file.name) || state.cloudFileName;
            state.cloudUpdatedAt = (dl && dl.file && dl.file.updatedAt) || metaRes.file.updatedAt;
            state.cloudSyncedSig = computeFlightCloudSyncSig();
            await flushAutoSaveNow();
            const tStr = window.TGISCloud.formatCloudTime ? window.TGISCloud.formatCloudTime(state.cloudUpdatedAt) : '';
            showToast(`Synced latest Flight Index from Drive${tStr ? ' (' + tStr + ')' : ''}`);
          }
        }
      }
    } catch (_) {
    } finally {
      fiSyncChecking = false;
    }
  }
  setTimeout(() => checkFlightIndexCloudUpdate(true), 700);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkFlightIndexCloudUpdate(false);
  });
  window.addEventListener('focus', () => checkFlightIndexCloudUpdate(false));
})();
