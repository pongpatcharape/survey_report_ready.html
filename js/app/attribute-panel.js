/* ============================================================================
 * TGIS App Module 4/6 — Attribute Table Pro, Safe Field Calculator & Formula Controller (js/app/attribute-panel.js)
 * ============================================================================ */
'use strict';

// =====================================================================
// =====================================================================
// ATTRIBUTE TABLE PRO (FIELD CALCULATOR, SORT, SELECT, EXPORT CSV)
// =====================================================================
const FIELD_CALC_PRESETS = {
  crs_area:     { name: 'Area_SqM',     expr: 'round($area, 2)',         type: 'float' },
  crs_length:   { name: 'Length_m',     expr: 'round($length, 2)',       type: 'float' },
  crs_x:        { name: 'Coord_X',      expr: 'round($x, 4)',            type: 'float' },
  crs_y:        { name: 'Coord_Y',      expr: 'round($y, 4)',            type: 'float' },
  area_km2:     { name: 'Area_SqKm',    expr: 'round($area_km2, 4)',     type: 'float' },
  area_rai:     { name: 'Area_Rai',     expr: 'round($area_rai, 2)',     type: 'float' },
  area_m2:      { name: 'Area_SqM',     expr: 'round($area_m2, 2)',      type: 'float' },
  perimeter_km: { name: 'Perimeter_km', expr: 'round($perimeter_km, 4)', type: 'float' },
  lat:          { name: 'Centroid_Lat', expr: 'round($lat, 6)',          type: 'float' },
  lon:          { name: 'Centroid_Lon', expr: 'round($lon, 6)',          type: 'float' },
  utm_e:        { name: 'UTM_E',        expr: 'round($utm_e, 2)',        type: 'float' },
  utm_n:        { name: 'UTM_N',        expr: 'round($utm_n, 2)',        type: 'float' },
  row_no:       { name: 'Row_No',       expr: '$row',                    type: 'integer' },
  today:        { name: 'Calc_Date',    expr: '$today',                  type: 'date' },
  date_th:      { name: 'Date_TH',      expr: '$date_th',                type: 'text' }
};

const ATTR_SUBPANEL_IDS = [
  'attr-calc-panel', 'attr-edit-col-bar', 'attr-csv-bar', 'attr-add-col-bar', 'attr-del-col-bar',
  'attr-cleanup-panel', 'attr-split-panel', 'attr-merge-panel', 'attr-utils-panel'
];

// กรอบด้านขวา (#attr-side-drawer) ต้องแสดงเมื่อมีแผงข้างในเปิดอยู่ และซ่อนเมื่อปิดหมด
(function watchAttrSideDrawer() {
  const drawer = document.getElementById('attr-side-drawer');
  if (!drawer) return;
  const sync = () => {
    drawer.classList.toggle('hidden', !drawer.querySelector('.attr-drawer-pane:not(.hidden)'));
  };
  new MutationObserver(sync).observe(drawer, { subtree: true, attributes: true, attributeFilter: ['class'] });
  sync();
})();

function syncAttrRibbonToggleButtons() {
  const pairs = [
    ['btn-attr-toggle-cleanup', 'attr-cleanup-panel'],
    ['btn-attr-toggle-split', 'attr-split-panel'],
    ['btn-attr-toggle-merge', 'attr-merge-panel'],
    ['btn-attr-toggle-calc', 'attr-calc-panel'],
    ['btn-attr-toggle-utils', 'attr-utils-panel'],
    ['btn-attr-add-col', 'attr-add-col-bar'],
    ['btn-attr-edit-col', 'attr-edit-col-bar'],
    ['btn-attr-del-col', 'attr-del-col-bar']
  ];
  pairs.forEach(([btnId, panelId]) => {
    const btn = document.getElementById(btnId);
    const pnl = document.getElementById(panelId);
    if (btn) btn.classList.toggle('active', Boolean(pnl && !pnl.classList.contains('hidden')));
  });
}

function closeAllAttrSubpanels(exceptId) {
  ATTR_SUBPANEL_IDS.forEach((id) => {
    if (id === exceptId) return;
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  syncAttrRibbonToggleButtons();
}

function syncAttrUndoButtonUI() {
  const btn = document.getElementById('btn-attr-undo');
  const lbl = document.getElementById('attr-undo-label');
  if (!btn) return;
  const proj = typeof currentProject === 'function' ? currentProject() : null;
  const count = (proj && Array.isArray(undoStack))
    ? undoStack.filter((e) => e && e.projectId === proj.id).length
    : 0;
  btn.disabled = count === 0;
  if (lbl) lbl.textContent = count > 0 ? `Undo (${count})` : 'Undo';
}

function undoAttrLayerEdit() {
  const mainUndo = document.getElementById('btn-undo');
  if (!mainUndo) return;
  const proj = currentProject();
  const hasUndo = Array.isArray(undoStack) && undoStack.some((e) => e && e.projectId === proj.id);
  if (!hasUndo) {
    showStatus('Nothing to undo in this project.', true);
    syncAttrUndoButtonUI();
    return;
  }
  if (attrEditingCell) commitActiveInlineEditor(false);
  mainUndo.click();
  const modal = document.getElementById('attr-modal');
  if (modal && !modal.classList.contains('hidden')) {
    const lyr = getAttrLayer();
    if (!lyr) {
      closeAttrModal();
      return;
    }
    renderAttrModalTable();
    if (window.TGISAttrTools) {
      window.TGISAttrTools.syncToolDropdowns(lyr);
      window.TGISAttrTools.refreshActiveSubpanelPreview();
    }
    syncAttrUndoButtonUI();
  }
}

function getAttrLayer() {
  const projData = currentProject();
  return projData.layers.find((l) => l.id === attrModalLayerId) || null;
}

function compareAttrValues(aVal, bVal, dir) {
  const aEmpty = aVal === null || aVal === undefined || aVal === '';
  const bEmpty = bVal === null || bVal === undefined || bVal === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  const aNum = typeof aVal === 'number' ? aVal : Number(String(aVal).replace(/,/g, ''));
  const bNum = typeof bVal === 'number' ? bVal : Number(String(bVal).replace(/,/g, ''));
  if (isFinite(aNum) && isFinite(bNum) && String(aVal).trim() !== '' && String(bVal).trim() !== '') {
    return (aNum - bNum) * dir;
  }
  return String(aVal).localeCompare(String(bVal), 'th', { numeric: true, sensitivity: 'base' }) * dir;
}

function getAttrComputedRows(lyr) {
  const allFeats = liveFeatures(lyr);
  const liveUidSet = new Set(allFeats.map((f) => f.properties && f.properties.uid).filter(Boolean));
  Array.from(attrCheckedUids).forEach((uid) => {
    if (!liveUidSet.has(uid)) attrCheckedUids.delete(uid);
  });

  const keys = getLayerPropertyKeys(lyr);
  const q = (attrSearchQuery || '').trim().toLowerCase();
  const filteredFeats = q
    ? allFeats.filter((f) => {
        const p = f.properties || {};
        return keys.some((k) => String(p[k] ?? '').toLowerCase().includes(q));
      })
    : allFeats.slice();

  let displayFeats = attrCheckedOnly
    ? filteredFeats.filter((f) => f.properties && attrCheckedUids.has(f.properties.uid))
    : filteredFeats.slice();

  if (attrSortKey) {
    displayFeats.sort((fa, fb) => {
      if (attrSortKey === '__area__') {
        return (featureAreaSqKm(fa) - featureAreaSqKm(fb)) * attrSortDir;
      }
      const av = fa.properties ? fa.properties[attrSortKey] : '';
      const bv = fb.properties ? fb.properties[attrSortKey] : '';
      return compareAttrValues(av, bv, attrSortDir);
    });
  }

  return { allFeats, filteredFeats, displayFeats, keys };
}

function getAttrScopeFeatures(lyr, scope) {
  const { allFeats, displayFeats } = getAttrComputedRows(lyr);
  if (scope === 'checked') {
    const checked = displayFeats.filter((f) => f.properties && attrCheckedUids.has(f.properties.uid));
    if (checked.length) return checked;
    return allFeats.filter((f) => f.properties && attrCheckedUids.has(f.properties.uid));
  }
  if (scope === 'filtered') {
    return displayFeats;
  }
  if (attrSortKey) {
    const sortedAll = allFeats.slice();
    sortedAll.sort((fa, fb) => {
      if (attrSortKey === '__area__') return (featureAreaSqKm(fa) - featureAreaSqKm(fb)) * attrSortDir;
      return compareAttrValues(fa.properties ? fa.properties[attrSortKey] : '', fb.properties ? fb.properties[attrSortKey] : '', attrSortDir);
    });
    return sortedAll;
  }
  return allFeats;
}

const FIELD_CALC_ALLOWED_FUNCS = new Set([
  'if', 'round', 'floor', 'ceil', 'abs', 'min', 'max', 'num',
  'str', 'concat', 'upper', 'lower', 'title', 'trim', 'replace', 'left', 'right', 'substr', 'len', 'pad',
  'coalesce', 'nullif', 'is_null', 'is_empty'
]);

const FIELD_CALC_ALLOWED_VARS = new Set([
  '$area', '$length', '$perimeter', '$x', '$y', '$crs',
  '$area_km2', '$area_rai', '$area_m2', '$perimeter_km', '$length_km', '$length_m',
  '$lat', '$lon', '$utm_e', '$utm_n', '$utm_zone',
  '$row', '$count', '$today', '$date_th', '$layer'
]);

function tokenizeFieldExpression(rawExpr) {
  const src = String(rawExpr || '');
  if (src.includes('`')) {
    throw new Error('Template literals (`) are not allowed in Field Calculator');
  }
  const tokens = [];
  let i = 0;
  const n = src.length;
  const multiOps = ['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '??', '**'];
  const singleOps = new Set(['+', '-', '*', '/', '%', '&', '<', '>', '!', '?', ':', '(', ')', ',']);

  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i += 1;
      let strVal = '';
      let closed = false;
      while (i < n) {
        const c = src[i];
        i += 1;
        if (c === '\\') {
          if (i >= n) throw new Error('Unterminated escape sequence in string');
          const esc = src[i];
          i += 1;
          if (esc === 'n') strVal += '\n';
          else if (esc === 'r') strVal += '\r';
          else if (esc === 't') strVal += '\t';
          else if (esc === '\\' || esc === '\'' || esc === '"') strVal += esc;
          else strVal += esc;
        } else if (c === quote) {
          closed = true;
          break;
        } else {
          strVal += c;
        }
      }
      if (!closed) throw new Error('Unterminated string literal');
      tokens.push({ type: 'string', value: strVal });
      continue;
    }
    if (ch === '[') {
      const endIdx = src.indexOf(']', i + 1);
      if (endIdx === -1) {
        throw new Error('Unclosed "[" in field reference');
      }
      const fieldName = src.slice(i + 1, endIdx);
      if (!fieldName.length) {
        throw new Error('Empty field reference "[]"');
      }
      tokens.push({ type: 'field', value: fieldName });
      i = endIdx + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(src[i + 1]))) {
      let j = i;
      let hasDot = false;
      while (j < n && (/[0-9]/.test(src[j]) || (src[j] === '.' && !hasDot))) {
        if (src[j] === '.') hasDot = true;
        j += 1;
      }
      if (j < n && (src[j] === 'e' || src[j] === 'E')) {
        let k = j + 1;
        if (k < n && (src[k] === '+' || src[k] === '-')) k += 1;
        const expStart = k;
        while (k < n && /[0-9]/.test(src[k])) k += 1;
        if (k > expStart) j = k;
      }
      const rawNum = src.slice(i, j);
      const numVal = Number(rawNum);
      if (!Number.isFinite(numVal)) throw new Error(`Invalid number "${rawNum}"`);
      tokens.push({ type: 'number', value: numVal });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
      const ident = src.slice(i, j);
      if (ident === 'true') tokens.push({ type: 'boolean', value: true });
      else if (ident === 'false') tokens.push({ type: 'boolean', value: false });
      else if (ident === 'null') tokens.push({ type: 'null', value: null });
      else tokens.push({ type: 'ident', value: ident });
      i = j;
      continue;
    }
    let matchedOp = '';
    for (let m = 0; m < multiOps.length; m++) {
      const op = multiOps[m];
      if (src.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      tokens.push({ type: 'op', value: matchedOp });
      i += matchedOp.length;
      continue;
    }
    if (singleOps.has(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in formula`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

function parseFieldExpressionAst(tokens) {
  let pos = 0;
  let depth = 0;
  const MAX_DEPTH = 64;
  const peek = () => tokens[pos] || { type: 'eof', value: '' };
  const consume = () => tokens[pos++];
  const matchOp = (op) => {
    const t = peek();
    if (t.type === 'op' && t.value === op) {
      pos += 1;
      return true;
    }
    return false;
  };
  const expectOp = (op, msg) => {
    if (!matchOp(op)) throw new Error(msg || `Expected "${op}"`);
  };
  const withDepth = (fn) => {
    depth += 1;
    if (depth > MAX_DEPTH) throw new Error('Formula nesting is too deep');
    try {
      return fn();
    } finally {
      depth -= 1;
    }
  };

  const parseExpr = () => withDepth(parseTernary);
  const parseTernary = () => {
    const test = parseNullish();
    if (matchOp('?')) {
      const consequent = parseExpr();
      expectOp(':', 'Expected ":" in conditional expression');
      const alternate = parseExpr();
      return { type: 'ternary', test, consequent, alternate };
    }
    return test;
  };
  const parseNullish = () => {
    let left = parseOr();
    while (matchOp('??')) {
      left = { type: 'logical', op: '??', left, right: parseOr() };
    }
    return left;
  };
  const parseOr = () => {
    let left = parseAnd();
    while (matchOp('||')) {
      left = { type: 'logical', op: '||', left, right: parseAnd() };
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseEquality();
    while (matchOp('&&')) {
      left = { type: 'logical', op: '&&', left, right: parseEquality() };
    }
    return left;
  };
  const parseEquality = () => {
    let left = parseRelational();
    while (peek().type === 'op' && (peek().value === '===' || peek().value === '!==' || peek().value === '==' || peek().value === '!=')) {
      const op = consume().value;
      left = { type: 'binary', op, left, right: parseRelational() };
    }
    return left;
  };
  const parseRelational = () => {
    let left = parseAdditive();
    while (peek().type === 'op' && (peek().value === '<' || peek().value === '<=' || peek().value === '>' || peek().value === '>=')) {
      const op = consume().value;
      left = { type: 'binary', op, left, right: parseAdditive() };
    }
    return left;
  };
  const parseAdditive = () => {
    let left = parseMultiplicative();
    while (peek().type === 'op' && (peek().value === '+' || peek().value === '-' || peek().value === '&')) {
      const op = consume().value;
      left = { type: 'binary', op, left, right: parseMultiplicative() };
    }
    return left;
  };
  const parseMultiplicative = () => {
    let left = parsePower();
    while (peek().type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      left = { type: 'binary', op, left, right: parsePower() };
    }
    return left;
  };
  const parsePower = () => {
    const base = parseUnary();
    if (matchOp('**')) {
      return { type: 'binary', op: '**', left: base, right: parsePower() };
    }
    return base;
  };
  const parseUnary = () => {
    if (peek().type === 'op' && (peek().value === '+' || peek().value === '-' || peek().value === '!')) {
      const op = consume().value;
      return { type: 'unary', op, arg: withDepth(parseUnary) };
    }
    return parsePrimary();
  };
  const parsePrimary = () => {
    const t = peek();
    if (t.type === 'number' || t.type === 'string' || t.type === 'boolean' || t.type === 'null') {
      consume();
      return { type: 'literal', value: t.value };
    }
    if (t.type === 'field') {
      consume();
      return { type: 'field', name: t.value };
    }
    if (t.type === 'ident') {
      consume();
      if (matchOp('(')) {
        if (!FIELD_CALC_ALLOWED_FUNCS.has(t.value)) {
          throw new Error(`Function "${t.value}" is not allowed in Field Calculator`);
        }
        const args = [];
        if (!matchOp(')')) {
          do {
            args.push(parseExpr());
          } while (matchOp(','));
          expectOp(')', `Expected ")" after arguments to "${t.value}"`);
        }
        return { type: 'call', name: t.value, args };
      }
      if (!FIELD_CALC_ALLOWED_VARS.has(t.value)) {
        throw new Error(`Identifier "${t.value}" is not allowed in Field Calculator`);
      }
      return { type: 'var', name: t.value };
    }
    if (matchOp('(')) {
      const expr = parseExpr();
      expectOp(')', 'Expected closing ")"');
      return expr;
    }
    throw new Error(t.type === 'eof' ? 'Unexpected end of formula' : `Unexpected token "${t.value}"`);
  };

  const ast = parseExpr();
  if (peek().type !== 'eof') {
    throw new Error(`Unexpected token "${peek().value}"`);
  }
  return ast;
}

function evalFieldAstNode(node, env) {
  switch (node.type) {
    case 'literal':
      return node.value;
    case 'field':
      return env.getField(node.name);
    case 'var':
      return Object.prototype.hasOwnProperty.call(env.vars, node.name) ? env.vars[node.name] : '';
    case 'unary': {
      const v = evalFieldAstNode(node.arg, env);
      if (node.op === '+') return Number(v);
      if (node.op === '-') return -Number(v);
      if (node.op === '!') return !v;
      return v;
    }
    case 'ternary':
      return evalFieldAstNode(node.test, env)
        ? evalFieldAstNode(node.consequent, env)
        : evalFieldAstNode(node.alternate, env);
    case 'logical': {
      const l = evalFieldAstNode(node.left, env);
      if (node.op === '&&') return l ? evalFieldAstNode(node.right, env) : l;
      if (node.op === '||') return l ? l : evalFieldAstNode(node.right, env);
      if (node.op === '??') return (l !== null && l !== undefined) ? l : evalFieldAstNode(node.right, env);
      return l;
    }
    case 'binary': {
      const l = evalFieldAstNode(node.left, env);
      const r = evalFieldAstNode(node.right, env);
      switch (node.op) {
        case '&': return String(l ?? '') + String(r ?? '');
        case '+': return (typeof l === 'string' || typeof r === 'string')
          ? (String(l ?? '') + String(r ?? ''))
          : (Number(l ?? 0) + Number(r ?? 0));
        case '-': return Number(l ?? 0) - Number(r ?? 0);
        case '*': return Number(l ?? 0) * Number(r ?? 0);
        case '/': return Number(l ?? 0) / Number(r ?? 0);
        case '%': return Number(l ?? 0) % Number(r ?? 0);
        case '**': return Math.pow(Number(l ?? 0), Number(r ?? 0));
        case '===': return l === r;
        case '!==': return l !== r;
        case '==': return (l ?? '') == (r ?? ''); // eslint-disable-line eqeqeq
        case '!=': return (l ?? '') != (r ?? ''); // eslint-disable-line eqeqeq
        case '<': return l < r;
        case '<=': return l <= r;
        case '>': return l > r;
        case '>=': return l >= r;
        default: return '';
      }
    }
    case 'call': {
      if (node.name === 'if') {
        const cond = node.args.length > 0 ? evalFieldAstNode(node.args[0], env) : false;
        if (cond) return node.args.length > 1 ? evalFieldAstNode(node.args[1], env) : '';
        return node.args.length > 2 ? evalFieldAstNode(node.args[2], env) : '';
      }
      if (!Object.prototype.hasOwnProperty.call(env.fns, node.name)) {
        throw new Error(`Function "${node.name}" is not allowed in Field Calculator`);
      }
      const evalArgs = node.args.map((a) => evalFieldAstNode(a, env));
      return env.fns[node.name](...evalArgs);
    }
    default:
      return '';
  }
}

function compileFieldExpression(rawExpr) {
  const trimmed = String(rawExpr || '').trim();
  if (!trimmed) throw new Error('Formula is empty');
  const tokens = tokenizeFieldExpression(trimmed);
  const ast = parseFieldExpressionAst(tokens);
  return (env) => evalFieldAstNode(ast, env);
}

function evaluateFieldExpression(compiledFn, feat, rowIdx, totalCount, lyr, crsOverride) {
  const props = (feat && feat.properties) || {};
  const tools = window.TGISAttrTools;
  const crsModeReq = crsOverride || ((document.getElementById('attr-calc-crs-mode') || {}).value) || 'auto';
  const crsInfo = tools
    ? tools.resolveLayerCrsMode(lyr, store.utmZone || 47, crsModeReq)
    : { mode: 'geodesic', utmZone: store.utmZone || 47, srsId: 4326, label: 'WGS84 Geodesic' };

  let m;
  if (tools && typeof tools.computeFeatureCrsMetrics === 'function') {
    m = tools.computeFeatureCrsMetrics(feat, crsInfo);
  } else {
    const sqkm = featureAreaSqKm(feat);
    const rai = sqKmToRai(sqkm);
    const sqm = sqkm * 1e6;
    const perimKm = featurePerimeterKm(feat);
    const lenKm = featureLengthKm(feat);
    const c = featureCentroidWgs84(feat);
    const zone = store.utmZone || 47;
    const utm = wgs84ToUtm(c.lon, c.lat, zone);
    m = {
      areaM2: sqm, areaSqKm: sqkm, areaRai: rai,
      lengthM: lenKm * 1000, lengthKm: lenKm,
      perimeterM: perimKm * 1000, perimeterKm: perimKm,
      x: c.lon, y: c.lat, lon: c.lon, lat: c.lat,
      utmE: utm.easting, utmN: utm.northing, utmZone: zone
    };
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const dateTh = formatThaiDate(todayIso);

  const getField = (name) => {
    if (!Object.prototype.hasOwnProperty.call(props, name)) return null;
    const v = props[name];
    if (v === undefined) return null;
    return v;
  };
  const num = (v) => {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    const n = Number(String(v ?? '').replace(/,/g, '').trim());
    return isFinite(n) ? n : 0;
  };
  const round = (v, d = 0) => {
    const n = num(v);
    const p = Math.pow(10, Math.max(0, Math.min(10, Number(d) || 0)));
    return Math.round(n * p) / p;
  };
  const floor = (v) => Math.floor(num(v));
  const ceil = (v) => Math.ceil(num(v));
  const abs = (v) => Math.abs(num(v));
  const min = (...args) => Math.min(...args.map(num));
  const max = (...args) => Math.max(...args.map(num));
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const concat = (...args) => args.map(str).join('');
  const upper = (v) => str(v).toUpperCase();
  const lower = (v) => str(v).toLowerCase();
  const title = (v) => str(v).replace(/[A-Za-z]+('[A-Za-z]+)?/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  const trim = (v) => str(v).trim();
  const replace = (v, find, rep) => str(v).split(str(find)).join(str(rep));
  const left = (v, n) => str(v).slice(0, Math.max(0, Number(n) || 0));
  const right = (v, n) => {
    const s = str(v);
    const k = Math.max(0, Number(n) || 0);
    return k === 0 ? '' : s.slice(-k);
  };
  const substr = (v, start1, length) => {
    const chars = Array.from(str(v));
    const st = Number(start1) || 1;
    const idx = st > 0 ? st - 1 : Math.max(0, chars.length + st);
    return length === undefined ? chars.slice(idx).join('') : chars.slice(idx, idx + Math.max(0, Number(length) || 0)).join('');
  };
  const len = (v) => Array.from(str(v)).length;
  const pad = (v, pLen, ch = '0') => str(v).padStart(Math.max(0, Number(pLen) || 0), str(ch) || '0');
  const coalesce = (...args) => {
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== null && args[i] !== undefined && args[i] !== '') return args[i];
    }
    return args.length && args[args.length - 1] === null ? null : '';
  };
  const nullif = (a, b) => ((a ?? '') === (b ?? '') ? null : a);
  const is_null = (v) => (v === null || v === undefined);
  const is_empty = (v) => (v === null || v === undefined || String(v) === '');

  const env = {
    getField,
    fns: {
      round, floor, ceil, abs, min, max, num,
      str, concat, upper, lower, title, trim, replace, left, right, substr, len, pad,
      coalesce, nullif, is_null, is_empty
    },
    vars: {
      $area: m.areaM2,
      $length: m.lengthM,
      $perimeter: m.perimeterM,
      $x: m.x,
      $y: m.y,
      $crs: `EPSG:${crsInfo.srsId || 4326}`,
      $area_km2: m.areaSqKm,
      $area_rai: m.areaRai,
      $area_m2: m.areaM2,
      $perimeter_km: m.perimeterKm,
      $length_km: m.lengthKm,
      $length_m: m.lengthM,
      $lat: m.lat,
      $lon: m.lon,
      $utm_e: m.utmE,
      $utm_n: m.utmN,
      $utm_zone: m.utmZone,
      $row: rowIdx + 1,
      $count: totalCount,
      $today: todayIso,
      $date_th: dateTh,
      $layer: (lyr && lyr.name) || ''
    }
  };

  const val = compiledFn(env);
  if (val === null) return null;
  if (val === undefined) return '';
  if (typeof val === 'number') return isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  return String(val);
}

function syncAttrSelectionAndScopeUI(lyr) {
  if (!lyr) return;
  const { allFeats, displayFeats, keys } = getAttrComputedRows(lyr);
  const checkedCount = attrCheckedUids.size;

  const chkBadge = document.getElementById('attr-modal-checked-badge');
  const clearChkBtn = document.getElementById('btn-attr-clear-checked');
  const filterChkBtn = document.getElementById('btn-attr-filter-checked');
  if (chkBadge) {
    chkBadge.textContent = `${checkedCount} checked`;
    chkBadge.classList.toggle('hidden', checkedCount === 0);
  }
  if (clearChkBtn) clearChkBtn.classList.toggle('hidden', checkedCount === 0);
  if (filterChkBtn) {
    filterChkBtn.classList.toggle('active', attrCheckedOnly);
    filterChkBtn.textContent = checkedCount > 0 ? `Checked (${checkedCount})` : 'Checked Only';
  }

  const updateScopeSelect = (selId, allowRange) => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prev = sel.value || 'all';
    const b = allowRange ? getAttrSelBounds() : null;
    const rangeCells = b ? ((b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1)) : 0;
    sel.innerHTML = `
      <option value="all">All rows (${allFeats.length})</option>
      <option value="filtered">Filtered rows (${displayFeats.length})</option>
      <option value="checked" ${checkedCount === 0 ? 'disabled' : ''}>Checked rows (${checkedCount})</option>
      ${allowRange ? `<option value="selected_range" ${rangeCells === 0 ? 'disabled' : ''}>Selected cells (${rangeCells})</option>` : ''}
    `;
    if ((prev === 'checked' && checkedCount === 0) || (prev === 'selected_range' && rangeCells === 0)) {
      sel.value = 'all';
    } else {
      sel.value = prev;
    }
  };
  updateScopeSelect('attr-calc-scope', false);
  updateScopeSelect('attr-csv-scope', true);

  // Sync Field Calculator field selectors
  const targetSel = document.getElementById('attr-calc-target-select');
  const newNameInp = document.getElementById('attr-calc-new-name');
  const newTypeSel = document.getElementById('attr-calc-new-type');
  const insertSel = document.getElementById('attr-calc-insert-field');
  if (targetSel) {
    const prevTarget = targetSel.value || '__new__';
    targetSel.innerHTML = `<option value="__new__">+ New Field...</option>` +
      keys.map((k) => `<option value="${escapeXml(k)}">Update: ${escapeXml(k)}</option>`).join('');
    targetSel.value = (prevTarget === '__new__' || keys.includes(prevTarget)) ? prevTarget : '__new__';
    const isNew = targetSel.value === '__new__';
    if (newNameInp) newNameInp.classList.toggle('hidden', !isNew);
    if (newTypeSel) newTypeSel.classList.toggle('hidden', !isNew);
  }
  if (insertSel) {
    insertSel.innerHTML = `<option value="">+ Insert Field</option>` +
      keys.map((k) => `<option value="${escapeXml(k)}">[${escapeXml(k)}]</option>`).join('');
  }
}

function updateAttrCalcPreview() {
  const previewEl = document.getElementById('attr-calc-preview');
  const warnEl = document.getElementById('attr-calc-warnings');
  const lyr = getAttrLayer();
  if (!previewEl || !lyr) return;
  const tools = window.TGISAttrTools;
  const crsMode = ((document.getElementById('attr-calc-crs-mode') || {}).value) || 'auto';
  const crsInfo = tools
    ? tools.resolveLayerCrsMode(lyr, store.utmZone || 47, crsMode)
    : { label: 'WGS84 Geodesic' };

  const expr = (document.getElementById('attr-calc-expr').value || '').trim();
  if (!expr) {
    previewEl.innerHTML = `<span style="color:var(--ui-fg-muted);">Enter an expression, e.g. <code>round($area / 1600, 2)</code><br>CRS: <strong>${escapeXml(crsInfo.label)}</strong></span>`;
    if (warnEl) warnEl.innerHTML = '';
    return;
  }
  const scope = document.getElementById('attr-calc-scope').value || 'all';
  const targetFeats = getAttrScopeFeatures(lyr, scope);
  if (!targetFeats.length) {
    previewEl.innerHTML = `<span style="color:var(--danger);">No rows match the selected scope.</span>`;
    if (warnEl) warnEl.innerHTML = '';
    return;
  }

  const targetMode = (document.getElementById('attr-calc-target-select') || {}).value || '__new__';
  const targetCol = targetMode === '__new__'
    ? ((document.getElementById('attr-calc-new-name') || {}).value || '').trim()
    : targetMode;
  const pickedType = targetMode === '__new__'
    ? (((document.getElementById('attr-calc-new-type') || {}).value) || 'auto')
    : getFieldSchema(lyr, targetCol).type;

  try {
    const fn = compileFieldExpression(expr);
    const evalLimit = Math.min(targetFeats.length, 2500);
    const sampleEvaluated = new Array(evalLimit);
    for (let i = 0; i < evalLimit; i++) {
      sampleEvaluated[i] = evaluateFieldExpression(fn, targetFeats[i], i, targetFeats.length, lyr, crsMode);
    }

    if (warnEl && tools) {
      let nameWarnHtml = '';
      if (targetMode === '__new__' && targetCol) {
        const vName = tools.validateColumnName(targetCol, getLayerPropertyKeys(lyr));
        if (!vName.ok) nameWarnHtml = `<div class="attr-warn-banner is-warn">${escapeXml(vName.error)}</div>`;
        else nameWarnHtml = vName.warnings.map((w) => `<div class="attr-warn-banner is-info">${escapeXml(w)}</div>`).join('');
      }
      const valRep = tools.validateBatchValues(sampleEvaluated, pickedType);
      warnEl.innerHTML = nameWarnHtml + tools.renderValidationWarningHtml(valRep);
    }

    const previewCount = Math.min(8, evalLimit);
    const hasPrevCol = targetMode !== '__new__' && Boolean(targetCol);
    const schemaForPreview = pickedType !== 'auto' ? { type: pickedType } : null;
    const rowsHtml = [];
    for (let idx = 0; idx < previewCount; idx++) {
      const feat = targetFeats[idx];
      const rawRes = sampleEvaluated[idx];
      const coerced = schemaForPreview ? coerceFieldValue(rawRes, schemaForPreview) : rawRes;
      const fmtCell = (v) => tools ? tools.renderDisplayCellBadge(v) : escapeXml(v === null ? 'NULL' : String(v ?? ''));
      const oldTd = hasPrevCol ? `<td>${fmtCell(feat.properties ? feat.properties[targetCol] : null)}</td><td>→</td>` : '';
      rowsHtml.push(`<tr><td class="tabular-stat">#${idx + 1}</td>${oldTd}<td><strong>${fmtCell(coerced)}</strong></td></tr>`);
    }

    previewEl.innerHTML = `
      <div style="width:100%;display:flex;flex-direction:column;gap:5px;overflow-x:auto;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span style="font-weight:700;color:var(--ui-accent);">Live Preview (${previewCount} of ${targetFeats.length} rows):</span>
          <span style="font-size:11px;color:var(--ui-fg-muted);">CRS: <strong>${escapeXml(crsInfo.label)}</strong> · Type: <strong>${escapeXml(pickedType.toUpperCase())}</strong></span>
        </div>
        <table class="attr-preview-table">
          <thead><tr><th>Row</th>${hasPrevCol ? `<th>Current [${escapeXml(targetCol)}]</th><th></th>` : ''}<th>New value</th></tr></thead>
          <tbody>${rowsHtml.join('')}</tbody>
        </table>
      </div>`;
  } catch (err) {
    if (warnEl) warnEl.innerHTML = '';
    previewEl.innerHTML = `<span style="color:var(--danger);font-weight:600;">Formula error: ${escapeXml(err.message)}</span>`;
  }
}

function runFieldCalculator() {
  const lyr = getAttrLayer();
  if (!lyr) return;
  const tools = window.TGISAttrTools;
  const targetMode = document.getElementById('attr-calc-target-select').value;
  const colName = targetMode === '__new__'
    ? (document.getElementById('attr-calc-new-name').value || '').trim()
    : targetMode;
  if (!colName) {
    showStatus('Please enter a target field name first.', true);
    const inp = document.getElementById('attr-calc-new-name');
    if (inp) inp.focus();
    return;
  }
  if (targetMode === '__new__' && tools) {
    const check = tools.validateColumnName(colName, getLayerPropertyKeys(lyr));
    if (!check.ok) {
      showStatus(check.error, true);
      return;
    }
  } else if (colName === 'uid' || colName === 'deleted' || colName === 'updated') {
    showStatus(`Column name "${colName}" is reserved.`, true);
    return;
  }
  const expr = (document.getElementById('attr-calc-expr').value || '').trim();
  if (!expr) {
    showStatus('Please select a preset or enter a formula.', true);
    return;
  }
  const scope = document.getElementById('attr-calc-scope').value || 'all';
  const crsMode = ((document.getElementById('attr-calc-crs-mode') || {}).value) || 'auto';
  const targetFeats = getAttrScopeFeatures(lyr, scope);
  if (!targetFeats.length) {
    showStatus('No rows in the selected scope to update.', true);
    return;
  }
  let compiledFn;
  try {
    compiledFn = compileFieldExpression(expr);
    // Dry-run validate all rows before mutating
    const rawResults = targetFeats.map((f, idx) => evaluateFieldExpression(compiledFn, f, idx, targetFeats.length, lyr, crsMode));
    pushUndo({ kind: 'layer-edit', layer: lyr });
    const nowIso = new Date().toISOString();

    let activeSchema = getFieldSchema(lyr, colName);
    if (targetMode === '__new__') {
      const pickedType = (document.getElementById('attr-calc-new-type') && document.getElementById('attr-calc-new-type').value) || 'auto';
      if (pickedType !== 'auto' && FIELD_TYPE_META[pickedType]) {
        setFieldSchema(lyr, colName, pickedType);
        activeSchema = getFieldSchema(lyr, colName);
      }
    }

    const targetSet = new Set(targetFeats);
    targetFeats.forEach((f, idx) => {
      if (!f.properties) f.properties = {};
      const shouldCoerce = targetMode !== '__new__' || (lyr.fieldSchema && lyr.fieldSchema[colName]);
      f.properties[colName] = shouldCoerce ? coerceFieldValue(rawResults[idx], activeSchema) : rawResults[idx];
      f.properties.updated = nowIso;
    });

    if (targetMode === '__new__') {
      liveFeatures(lyr).forEach((f) => {
        if (!targetSet.has(f)) {
          if (!f.properties) f.properties = {};
          if (!Object.prototype.hasOwnProperty.call(f.properties, colName)) {
            f.properties[colName] = null;
          }
        }
      });
      if (!(lyr.fieldSchema && lyr.fieldSchema[colName])) {
        setFieldSchema(lyr, colName, inferFieldTypeFromFeatures(targetFeats, colName));
      }
    }
    saveStore();
    // Switch target dropdown to the updated/created column cleanly
    renderAttrModalTable();
    const targetSel = document.getElementById('attr-calc-target-select');
    if (targetSel && Array.from(targetSel.options).some((o) => o.value === colName)) {
      targetSel.value = colName;
      document.getElementById('attr-calc-new-name').classList.add('hidden');
      const newTypeEl = document.getElementById('attr-calc-new-type');
      if (newTypeEl) newTypeEl.classList.add('hidden');
    }
    updateAttrCalcPreview();
    renderMapPage();
    markLayoutDirty();
    syncAttrUndoButtonUI();
    showStatus(`Field Calculator updated "${colName}" for ${targetFeats.length} rows`, false);
  } catch (err) {
    showStatus(`Field Calculator error: ${err.message}`, true);
  }
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function buildAttrCsvText(lyr, feats, keys, opts) {
  const includeArea = !!(opts && opts.includeArea);
  const includeCentroid = !!(opts && opts.includeCentroid);
  const useBom = !!(opts && opts.useBom);

  const existingLower = new Set(keys.map((k) => k.toLowerCase()));
  const extraCols = [];
  if (includeArea) {
    if (!existingLower.has('area_sqkm')) extraCols.push({ header: 'Area_SqKm', fn: (f) => +featureAreaSqKm(f).toFixed(4) });
    if (!existingLower.has('area_rai')) extraCols.push({ header: 'Area_Rai', fn: (f) => +sqKmToRai(featureAreaSqKm(f)).toFixed(2) });
  }
  if (includeCentroid) {
    if (!existingLower.has('centroid_lat')) extraCols.push({ header: 'Centroid_Lat', fn: (f) => +featureCentroidWgs84(f).lat.toFixed(6) });
    if (!existingLower.has('centroid_lon')) extraCols.push({ header: 'Centroid_Lon', fn: (f) => +featureCentroidWgs84(f).lon.toFixed(6) });
  }

  const headers = [...keys, ...extraCols.map((c) => c.header)];
  const lines = [headers.map(escapeCsvCell).join(',')];

  feats.forEach((f) => {
    const p = (f && f.properties) || {};
    const rowVals = [
      ...keys.map((k) => p[k] ?? ''),
      ...extraCols.map((c) => c.fn(f))
    ];
    lines.push(rowVals.map(escapeCsvCell).join(','));
  });

  return (useBom ? '\uFEFF' : '') + lines.join('\r\n');
}

// =====================================================================
// ATTRIBUTE TABLE STUDIO STATE & CONTROLLERS
// =====================================================================
let attrSelAnchor = null; // { r, c }
let attrSelEnd = null;    // { r, c }
let attrEditingCell = null; // { r, c, inputEl }
let attrRenderCache = { lyr: null, displayFeats: [], keys: [], canReorder: false, pageStart: 0, pageEnd: 0 };
let attrRangeDragging = false;
let attrRangeDragPointerId = null;
let attrPenSelectedOnDown = false;
let attrModalFullscreen = false;
let attrPage = 0;
let attrPageSize = 100;
let attrSuppressColSortUntil = 0;
let attrTableDelegationBound = false;
const attrMetricCache = new WeakMap();

function getCachedAttrMetric(feat, lyrKind, dec) {
  if (!feat || !feat.geometry) return '';
  const stamp = `${lyrKind}|${dec}|${(feat.properties && feat.properties.updated) || ''}`;
  let rec = attrMetricCache.get(feat.geometry);
  if (rec && rec.stamp === stamp) return rec.val;
  let val = '';
  if (lyrKind === 'point') {
    const c = featureCentroidWgs84(feat);
    val = `${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}`;
  } else if (lyrKind === 'line') {
    val = formatNum(featureLengthKm(feat), dec);
  } else {
    val = formatNum(featureAreaSqKm(feat), dec);
  }
  attrMetricCache.set(feat.geometry, { stamp, val });
  return val;
}

function getAttrSelBounds() {
  if (!attrSelAnchor || !attrSelEnd) return null;
  return {
    r1: Math.min(attrSelAnchor.r, attrSelEnd.r),
    r2: Math.max(attrSelAnchor.r, attrSelEnd.r),
    c1: Math.min(attrSelAnchor.c, attrSelEnd.c),
    c2: Math.max(attrSelAnchor.c, attrSelEnd.c)
  };
}

function syncAttrExportFormatUI() {
  const fmtSel = document.getElementById('attr-export-format');
  const delimSel = document.getElementById('attr-txt-delim');
  const bomWrap = document.getElementById('attr-export-bom-wrap');
  const areaWrap = document.getElementById('attr-export-area-wrap');
  const centWrap = document.getElementById('attr-export-centroid-wrap');
  const scopeSel = document.getElementById('attr-csv-scope');
  const dlBtn = document.getElementById('btn-attr-csv-download');
  if (!fmtSel) return;
  const fmt = fmtSel.value || 'xlsx';
  const isRange = scopeSel && scopeSel.value === 'selected_range';
  if (delimSel) delimSel.classList.toggle('hidden', fmt !== 'txt');
  if (bomWrap) bomWrap.classList.toggle('hidden', fmt !== 'csv' && fmt !== 'txt');
  if (areaWrap) areaWrap.classList.toggle('hidden', isRange);
  if (centWrap) centWrap.classList.toggle('hidden', isRange);
  if (dlBtn) {
    const extLbl = fmt === 'xlsx' ? '.xlsx' : (fmt === 'txt' ? '.txt' : (fmt === 'json' ? '.json' : '.csv'));
    dlBtn.innerHTML = `<span>Download ${extLbl}</span>`;
  }
}

function exportAttrTableCsv() {
  const lyr = getAttrLayer();
  if (!lyr) return;
  const studio = window.TGISAttrStudio;
  const fmt = (document.getElementById('attr-export-format') || {}).value || 'xlsx';
  const scope = (document.getElementById('attr-csv-scope') || {}).value || 'all';
  const delimRaw = (document.getElementById('attr-txt-delim') || {}).value || 'tab';
  const delimiter = delimRaw === 'tab' ? '\t' : delimRaw;
  const includeArea = Boolean((document.getElementById('attr-csv-inc-area') || {}).checked);
  const includeCentroid = Boolean((document.getElementById('attr-csv-inc-centroid') || {}).checked);
  const useBom = Boolean((document.getElementById('attr-csv-bom') || {}).checked);

  let headers = [];
  let rows = [];

  if (scope === 'selected_range') {
    const b = getAttrSelBounds();
    const { displayFeats, keys } = attrRenderCache;
    if (!b || !displayFeats.length || !keys.length) {
      showStatus('Select a cell range first to export selected cells.', true);
      return;
    }
    for (let c = b.c1; c <= b.c2; c++) headers.push(keys[c] || '');
    for (let r = b.r1; r <= b.r2; r++) {
      const f = displayFeats[r];
      const props = (f && f.properties) || {};
      const rowVals = [];
      for (let c = b.c1; c <= b.c2; c++) rowVals.push(props[keys[c]] ?? '');
      rows.push(rowVals);
    }
  } else {
    const feats = getAttrScopeFeatures(lyr, scope);
    if (!feats.length) {
      showStatus('No rows available to export in the selected scope.', true);
      return;
    }
    const keys = getLayerPropertyKeys(lyr);
    headers = [...keys];
    if (includeArea) headers.push('Area_SqKm', 'Area_Rai');
    if (includeCentroid) headers.push('Centroid_Lat', 'Centroid_Lon');
    const dec = getAreaDecimals(currentProject());
    rows = feats.map((f) => {
      const props = f.properties || {};
      const rowVals = keys.map((k) => props[k] ?? '');
      if (includeArea) {
        const sqkm = featureAreaSqKm(f);
        rowVals.push(+sqkm.toFixed(dec), +sqKmToRai(sqkm).toFixed(dec));
      }
      if (includeCentroid) {
        const cen = featureCentroidWgs84(f);
        rowVals.push(+cen.lat.toFixed(6), +cen.lon.toFixed(6));
      }
      return rowVals;
    });
  }

  const safeName = String(lyr.name || 'layer').replace(/[^a-zA-Z0-9\u0E00-\u0E7F_-]+/g, '_').replace(/^_+|_+$/g, '') || 'layer';
  if (studio && typeof studio.buildTableExport === 'function') {
    const out = studio.buildTableExport({
      format: fmt,
      headers,
      rows,
      delimiter,
      bom: useBom,
      sheetName: lyr.name || 'Attributes'
    });
    const filename = `${safeName}_attributes.${out.ext}`;
    const blob = new Blob([out.bytes], { type: out.mime });
    triggerFileDownload(filename, blob);
    showStatus(`Exported ${rows.length} rows to "${filename}"`, false);
  } else {
    const feats = getAttrScopeFeatures(lyr, scope === 'selected_range' ? 'all' : scope);
    const keys = getLayerPropertyKeys(lyr);
    const csvText = buildAttrCsvText(lyr, feats, keys, { includeArea, includeCentroid, useBom });
    const filename = `${safeName}_attributes.csv`;
    triggerFileDownload(filename, new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
    showStatus(`Exported ${feats.length} rows to "${filename}"`, false);
  }
}

function setAttrFullscreen(enable) {
  attrModalFullscreen = Boolean(enable);
  const backdrop = document.getElementById('attr-modal');
  const card = document.getElementById('attr-modal-card');
  const btn = document.getElementById('btn-attr-fullscreen');
  if (backdrop) backdrop.classList.toggle('is-fullscreen', attrModalFullscreen);
  if (card) card.classList.toggle('is-fullscreen', attrModalFullscreen);
  if (btn) {
    btn.classList.toggle('active', attrModalFullscreen);
    btn.setAttribute('aria-pressed', String(attrModalFullscreen));
    btn.title = attrModalFullscreen ? 'Exit Fullscreen (Esc)' : 'Fullscreen';
    btn.innerHTML = attrModalFullscreen
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
  }
}

function openAttrModal(layerId) {
  const projData = currentProject();
  const targetId = layerId || projData.activeLayerId || (projData.layers[0] && projData.layers[0].id);
  const lyr = projData.layers.find((l) => l.id === targetId);
  if (!lyr) {
    showStatus('No active layer available for Attribute Table', true);
    return;
  }
  projData.activeLayerId = lyr.id;
  attrModalLayerId = lyr.id;
  attrSearchQuery = '';
  attrSortKey = null;
  attrSortDir = 1;
  attrCheckedUids = new Set();

  // Auto-sync features currently selected on the Map Canvas into Checked rows
  const liveUidSet = new Set(liveFeatures(lyr).map((f) => f.properties && f.properties.uid).filter(Boolean));
  if (Array.isArray(selectedFeatureRefs)) {
    selectedFeatureRefs.forEach((ref) => {
      if (ref && ref.layerId === lyr.id && ref.uid && liveUidSet.has(ref.uid)) {
        attrCheckedUids.add(ref.uid);
      }
    });
  }
  if (selectedFeatureRef && selectedFeatureRef.layerId === lyr.id && selectedFeatureRef.uid && liveUidSet.has(selectedFeatureRef.uid)) {
    attrCheckedUids.add(selectedFeatureRef.uid);
  }

  attrCheckedOnly = false;
  attrSelAnchor = null;
  attrSelEnd = null;
  attrEditingCell = null;
  attrPage = 0;
  const searchInp = document.getElementById('attr-search-input');
  if (searchInp) searchInp.value = '';
  if (window.TGISAttrTools && typeof window.TGISAttrTools.mountSubpanelsIfNeeded === 'function') {
    window.TGISAttrTools.mountSubpanelsIfNeeded();
  }
  closeAllAttrSubpanels(null);
  syncAttrExportFormatUI();
  syncAttrUndoButtonUI();
  document.getElementById('attr-modal').classList.remove('hidden');
  renderAttrModalTable();
}

function closeAttrModal() {
  if (attrEditingCell) commitActiveInlineEditor(true);
  setAttrFullscreen(false);
  document.getElementById('attr-modal').classList.add('hidden');
  attrModalLayerId = null;
  attrSelAnchor = null;
  attrSelEnd = null;
  saveStore();
  renderMapPage();
  markLayoutDirty();
}

function getAttrCellFormula(lyr, uid, key) {
  if (!lyr || !lyr._cellFormulas || !uid || !lyr._cellFormulas[uid]) return '';
  const f = lyr._cellFormulas[uid][key];
  return typeof f === 'string' && f.trim().startsWith('=') ? f.trim() : '';
}

function setAttrCellFormula(lyr, uid, key, formulaStr) {
  if (!lyr || !uid || !key) return;
  const raw = String(formulaStr || '').trim();
  if (raw.startsWith('=')) {
    lyr._cellFormulas = lyr._cellFormulas || {};
    lyr._cellFormulas[uid] = lyr._cellFormulas[uid] || {};
    lyr._cellFormulas[uid][key] = raw;
  } else if (lyr._cellFormulas && lyr._cellFormulas[uid]) {
    delete lyr._cellFormulas[uid][key];
    if (!Object.keys(lyr._cellFormulas[uid]).length) delete lyr._cellFormulas[uid];
  }
}

function applyAttrSelectionVisuals() {
  const bodyEl = document.getElementById('attr-table-body');
  const fxRef = document.getElementById('attr-fx-ref');
  const fxInp = document.getElementById('attr-fx-input');
  const fxApply = document.getElementById('btn-attr-fx-apply');
  const fxCancel = document.getElementById('btn-attr-fx-cancel');
  const statsEl = document.getElementById('attr-range-stats');
  const studio = window.TGISAttrStudio;
  if (!bodyEl) return;

  // Clear existing range styles & corner handle
  bodyEl.querySelectorAll('td.sheet-cell.is-active-cell, td.sheet-cell.is-in-range').forEach((td) => {
    td.classList.remove('is-active-cell', 'is-in-range');
  });
  bodyEl.querySelectorAll('.sheet-range-handle').forEach((h) => h.remove());

  const b = getAttrSelBounds();
  const fxNullBtn = document.getElementById('btn-attr-fx-null');
  const { lyr, displayFeats, keys } = attrRenderCache;
  if (!b || !lyr || !displayFeats.length || !keys.length) {
    if (fxRef) fxRef.textContent = '—';
    if (fxInp) { fxInp.value = ''; fxInp.disabled = true; }
    if (fxNullBtn) fxNullBtn.disabled = true;
    if (fxApply) fxApply.classList.add('hidden');
    if (fxCancel) fxCancel.classList.add('hidden');
    if (statsEl) statsEl.innerHTML = `<span>${displayFeats.length} rows</span>`;
    return;
  }
  if (fxNullBtn) fxNullBtn.disabled = false;

  const anchorR = Math.max(0, Math.min(displayFeats.length - 1, attrSelAnchor.r));
  const anchorC = Math.max(0, Math.min(keys.length - 1, attrSelAnchor.c));
  const r1 = Math.max(0, Math.min(displayFeats.length - 1, b.r1));
  const r2 = Math.max(0, Math.min(displayFeats.length - 1, b.r2));
  const c1 = Math.max(0, Math.min(keys.length - 1, b.c1));
  const c2 = Math.max(0, Math.min(keys.length - 1, b.c2));

  const valuesMatrix = [];
  for (let r = r1; r <= r2; r++) {
    const rowVals = [];
    const feat = displayFeats[r];
    for (let c = c1; c <= c2; c++) {
      const td = bodyEl.querySelector(`td.sheet-cell[data-r="${r}"][data-c="${c}"]`);
      if (td) {
        if (r === anchorR && c === anchorC) td.classList.add('is-active-cell');
        if (r1 !== r2 || c1 !== c2) td.classList.add('is-in-range');
        if (r === r2 && c === c2 && !attrEditingCell) {
          const handle = document.createElement('span');
          handle.className = 'sheet-range-handle';
          handle.title = 'Drag to select range';
          handle.addEventListener('pointerdown', (ev) => {
            if (ev.button && ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            attrRangeDragging = true;
            attrRangeDragPointerId = ev.pointerId;
            // Capture on persistent bodyEl instead of handle (which gets replaced during selection redraw)
            try { bodyEl.setPointerCapture(ev.pointerId); } catch (_) {}
          });
          td.appendChild(handle);
        }
      }
      const k = keys[c];
      rowVals.push(feat && feat.properties ? (feat.properties[k] ?? '') : '');
    }
    valuesMatrix.push(rowVals);
  }

  // Sync Formula Bar (Zone 3)
  const actFeat = displayFeats[anchorR];
  const actKey = keys[anchorC];
  const actUid = actFeat && actFeat.properties ? actFeat.properties.uid : '';
  const colLetter = studio ? studio.colIndexToLetters(anchorC) : String(anchorC + 1);
  const refLabel = `${colLetter}${anchorR + 1}`;
  const rawFormula = getAttrCellFormula(lyr, actUid, actKey);
  const rawCellProp = actFeat && actFeat.properties ? actFeat.properties[actKey] : undefined;
  const cellVal = rawCellProp === null || rawCellProp === undefined ? '' : rawCellProp;

  if (fxRef) {
    fxRef.textContent = `${refLabel} · ${actKey}`;
    fxRef.title = `${refLabel} (${actKey})`;
  }
  if (fxInp) {
    fxInp.disabled = false;
    fxInp.placeholder = rawCellProp === null ? 'NULL (type value or formula to overwrite)' : 'Select a cell or enter value / formula (=SUM(A1:A5), =A1+B1)';
    if (document.activeElement !== fxInp) {
      fxInp.value = rawFormula || String(cellVal);
    }
  }

  // Sync Live Status Footer (Zone 4)
  if (statsEl && studio) {
    const st = studio.computeRangeStats(valuesMatrix);
    const rangeText = (r1 === r2 && c1 === c2)
      ? `${refLabel}`
      : `${studio.formatCellRef(r1, c1)}:${studio.formatCellRef(r2, c2)} (${st.cellCount} cells)`;
    const parts = [`<span class="attr-stat-chip"><strong>${escapeXml(rangeText)}</strong></span>`];
    if (st.cellCount > 1) {
      parts.push(`<span class="attr-stat-chip">Count: <strong>${st.nonEmptyCount}</strong></span>`);
    }
    if (st.numericCount > 0 && st.cellCount > 1) {
      const dec = getAreaDecimals(currentProject());
      parts.push(`<span class="attr-stat-chip">Sum: <strong>${formatNum(st.sum, dec)}</strong></span>`);
      parts.push(`<span class="attr-stat-chip">Avg: <strong>${formatNum(st.avg, dec)}</strong></span>`);
    }
    statsEl.innerHTML = parts.join('');
  }
}

function commitAttrCellValue(r, c, rawText, withUndo) {
  const { lyr, displayFeats, keys } = attrRenderCache;
  const studio = window.TGISAttrStudio;
  if (!lyr || !displayFeats[r] || !keys[c]) return;
  const feat = displayFeats[r];
  const key = keys[c];
  const uid = feat.properties && feat.properties.uid;
  if (!uid) return;

  if (withUndo) pushUndo({ kind: 'layer-edit', layer: lyr });

  if (rawText === null || rawText === '__TGIS_NULL__') {
    setAttrCellFormula(lyr, uid, key, '');
    feat.properties[key] = null;
    feat.properties.updated = new Date().toISOString();
  } else {
    const str = String(rawText ?? '');
    if (str.trim().startsWith('=')) {
      setAttrCellFormula(lyr, uid, key, str.trim());
    } else {
      setAttrCellFormula(lyr, uid, key, '');
      const sch = getFieldSchema(lyr, key);
      feat.properties[key] = coerceFieldValue(str, sch);
      feat.properties.updated = new Date().toISOString();
    }
  }

  if (studio && typeof studio.recalculateLayerFormulas === 'function' && lyr._cellFormulas) {
    const allLive = liveFeatures(lyr);
    const orderedForCalc = (attrSortKey || (attrSearchQuery || '').trim() || attrCheckedOnly) ? displayFeats : allLive;
    studio.recalculateLayerFormulas(lyr, orderedForCalc, keys, (val, targetLyr, targetKey) => {
      const sch = getFieldSchema(targetLyr, targetKey);
      return coerceFieldValue(val, sch);
    });
  }

  saveStore();
  renderMapVisualsOnly();
  markLayoutDirty();
  renderAttrModalTable();
}

function commitActiveInlineEditor(shouldSave) {
  if (!attrEditingCell) return;
  const { r, c, inputEl } = attrEditingCell;
  attrEditingCell = null;
  if (shouldSave && inputEl) {
    const val = inputEl.value;
    if (inputEl.parentNode) inputEl.remove();
    commitAttrCellValue(r, c, val, true);
  } else {
    if (inputEl && inputEl.parentNode) inputEl.remove();
    applyAttrSelectionVisuals();
  }
}

function openInlineCellEditor(r, c, initialChar) {
  if (attrEditingCell) commitActiveInlineEditor(true);
  const bodyEl = document.getElementById('attr-table-body');
  const { lyr, displayFeats, keys } = attrRenderCache;
  if (!bodyEl || !lyr || !displayFeats[r] || !keys[c]) return;
  const td = bodyEl.querySelector(`td.sheet-cell[data-r="${r}"][data-c="${c}"]`);
  if (!td) return;

  const feat = displayFeats[r];
  const key = keys[c];
  const uid = feat.properties && feat.properties.uid;
  const sch = getFieldSchema(lyr, key);
  const rawFormula = getAttrCellFormula(lyr, uid, key);
  const rawPropVal = feat.properties ? feat.properties[key] : undefined;
  const isCurNull = !rawFormula && rawPropVal === null;
  const curVal = rawFormula || String(rawPropVal ?? '');

  const catField = lyr.symbology.mode === 'categorized' ? lyr.symbology.categorized.field : '';
  const catOptions = lyr.symbology.mode === 'categorized' ? (lyr.symbology.categorized.categories || []) : [];

  let editor;
  if (!initialChar && sch && sch.type === 'dropdown' && Array.isArray(sch.options) && sch.options.length) {
    editor = document.createElement('select');
    editor.className = 'sheet-cell-editor';
    const opts = [...sch.options];
    if (curVal && !opts.includes(curVal)) opts.unshift(curVal);
    editor.innerHTML =
      `<option value="" ${(!isCurNull && curVal === '') ? 'selected' : ''}>— (empty "") —</option>` +
      `<option value="__TGIS_NULL__" ${isCurNull ? 'selected' : ''}>NULL</option>` +
      opts.map((o) => `<option value="${escapeXml(o)}" ${(!isCurNull && o === curVal) ? 'selected' : ''}>${escapeXml(o)}</option>`).join('');
    editor.addEventListener('change', () => commitActiveInlineEditor(true));
  } else if (!initialChar && key === catField && catOptions.length && (!sch || sch.type === 'text')) {
    editor = document.createElement('select');
    editor.className = 'sheet-cell-editor';
    const vals = catOptions.map((o) => String(o.value));
    if (curVal && !vals.includes(curVal)) vals.unshift(curVal);
    editor.innerHTML = `<option value="">—</option>` + vals.map((o) =>
      `<option value="${escapeXml(o)}" ${o === curVal ? 'selected' : ''}>${escapeXml(o)}</option>`
    ).join('');
    editor.addEventListener('change', () => commitActiveInlineEditor(true));
  } else if (!initialChar && sch && sch.type === 'date' && !rawFormula) {
    editor = document.createElement('input');
    editor.type = 'date';
    editor.className = 'sheet-cell-editor';
    editor.value = curVal;
    editor.addEventListener('change', () => commitActiveInlineEditor(true));
  } else {
    editor = document.createElement('input');
    editor.type = 'text';
    editor.className = 'sheet-cell-editor';
    editor.value = typeof initialChar === 'string' ? initialChar : curVal;
  }

  td.querySelectorAll('.sheet-range-handle').forEach((h) => h.remove());
  td.appendChild(editor);
  attrEditingCell = { r, c, inputEl: editor };
  editor.focus();
  if (editor.tagName === 'INPUT' && editor.type === 'text') {
    if (typeof initialChar === 'string') {
      try { editor.setSelectionRange(editor.value.length, editor.value.length); } catch (_) {}
    } else {
      editor.select();
    }
  }

  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const nextR = Math.min(displayFeats.length - 1, r + 1);
      commitActiveInlineEditor(true);
      attrSelAnchor = { r: nextR, c };
      attrSelEnd = { r: nextR, c };
      applyAttrSelectionVisuals();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const nextC = Math.max(0, Math.min(keys.length - 1, c + (e.shiftKey ? -1 : 1)));
      commitActiveInlineEditor(true);
      attrSelAnchor = { r, c: nextC };
      attrSelEnd = { r, c: nextC };
      applyAttrSelectionVisuals();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      commitActiveInlineEditor(false);
    }
  });
  editor.addEventListener('blur', () => {
    if (attrEditingCell && attrEditingCell.inputEl === editor) {
      commitActiveInlineEditor(true);
    }
  });
}

async function copyAttrSelectionToClipboard() {
  const studio = window.TGISAttrStudio;
  const { lyr, displayFeats, keys } = attrRenderCache;
  if (!studio || !lyr || !displayFeats.length || !keys.length) return;
  const b = getAttrSelBounds();
  const matrix = [];
  if (b) {
    for (let r = b.r1; r <= b.r2; r++) {
      const f = displayFeats[r];
      const row = [];
      for (let c = b.c1; c <= b.c2; c++) {
        row.push(f && f.properties ? (f.properties[keys[c]] ?? '') : '');
      }
      matrix.push(row);
    }
  } else if (attrCheckedUids.size > 0) {
    matrix.push([...keys]);
    displayFeats.forEach((f) => {
      if (f.properties && attrCheckedUids.has(f.properties.uid)) {
        matrix.push(keys.map((k) => f.properties[k] ?? ''));
      }
    });
  } else {
    showStatus('Select cells or check rows to copy.', true);
    return;
  }

  const tsv = studio.matrixToTsv(matrix);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(tsv);
    } else {
      const ta = document.createElement('textarea');
      ta.value = tsv;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    const totalCells = matrix.reduce((s, r) => s + r.length, 0);
    showStatus(`Copied ${totalCells} cell${totalCells > 1 ? 's' : ''} (Excel TSV)`, false);
  } catch (_) {
    showStatus('Clipboard copy blocked by browser.', true);
  }
}

function applyPastedTsvToTable(rawText) {
  const studio = window.TGISAttrStudio;
  const { lyr, displayFeats, keys } = attrRenderCache;
  if (!studio || !lyr || !displayFeats.length || !keys.length) return;
  const matrix = studio.parseTsvClipboard(rawText);
  if (!matrix.length) return;

  const startR = attrSelAnchor ? attrSelAnchor.r : 0;
  const startC = attrSelAnchor ? attrSelAnchor.c : 0;
  pushUndo({ kind: 'layer-edit', layer: lyr });

  let pasted = 0;
  let maxR = startR;
  let maxC = startC;
  matrix.forEach((rowVals, dr) => {
    const r = startR + dr;
    if (r >= displayFeats.length) return;
    const feat = displayFeats[r];
    const uid = feat && feat.properties && feat.properties.uid;
    if (!uid) return;
    rowVals.forEach((val, dc) => {
      const c = startC + dc;
      if (c >= keys.length) return;
      const key = keys[c];
      const str = String(val ?? '');
      if (str.trim().startsWith('=')) {
        setAttrCellFormula(lyr, uid, key, str.trim());
      } else {
        setAttrCellFormula(lyr, uid, key, '');
        const sch = getFieldSchema(lyr, key);
        feat.properties[key] = coerceFieldValue(str, sch);
        feat.properties.updated = new Date().toISOString();
      }
      pasted++;
      if (r > maxR) maxR = r;
      if (c > maxC) maxC = c;
    });
  });

  if (lyr._cellFormulas) {
    const orderedForCalc = (attrSortKey || (attrSearchQuery || '').trim() || attrCheckedOnly) ? displayFeats : liveFeatures(lyr);
    studio.recalculateLayerFormulas(lyr, orderedForCalc, keys, (val, tLyr, tKey) => coerceFieldValue(val, getFieldSchema(tLyr, tKey)));
  }

  attrSelAnchor = { r: startR, c: startC };
  attrSelEnd = { r: maxR, c: maxC };
  saveStore();
  renderMapVisualsOnly();
  markLayoutDirty();
  renderAttrModalTable();
  showStatus(`Pasted ${pasted} cell${pasted > 1 ? 's' : ''}`, false);
}

async function pasteAttrFromClipboard() {
  let text = '';
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      text = await navigator.clipboard.readText();
    }
  } catch (_) {}
  if (!text) {
    const manual = (window.TGISPlatform && window.TGISPlatform.promptText)
      ? await window.TGISPlatform.promptText('Paste tab-separated cells (from Excel / Sheets):', '')
      : window.prompt('Paste tab-separated cells (from Excel / Sheets):');
    if (!manual) return;
    text = manual;
  }
  applyPastedTsvToTable(text);
}

function startAttrColDrag(e, th, bodyEl) {
  const { lyr, displayFeats, keys } = attrRenderCache;
  if (!lyr || !keys.length) return;
  const fromIdx = Number(th.getAttribute('data-col-idx'));
  const colKey = th.getAttribute('data-col-key') || '';
  const onDragBar = Boolean(e.target.closest('[data-col-drag]'));
  // On touch, drag only from top drag bar so swiping headers/table scrolls natively at 120fps
  if (e.pointerType === 'touch' && !onDragBar) return;
  if (e.pointerType === 'touch' && onDragBar) e.preventDefault();

  const startX = e.clientX;
  const startY = e.clientY;
  const startScrollLeft = bodyEl.scrollLeft;
  const boxRect = bodyEl.getBoundingClientRect();
  const colRects = Array.from(bodyEl.querySelectorAll('thead th[data-col-idx]')).map((el) => {
    const r = el.getBoundingClientRect();
    return { el, idx: Number(el.getAttribute('data-col-idx')), left: r.left, right: r.right, mid: r.left + r.width / 2 };
  });

  let started = false;
  let ghost = null;
  let targetIdx = fromIdx;
  let placeAfter = false;
  let activeDropEl = null;
  let activeDropCls = '';
  let lastX = startX;
  let lastY = startY;
  let rafId = 0;

  const clearDrop = () => {
    if (activeDropEl && activeDropCls) {
      activeDropEl.classList.remove(activeDropCls);
    }
    activeDropEl = null;
    activeDropCls = '';
  };

  const applyFrame = () => {
    rafId = 0;
    if (!started) return;
    if (ghost) {
      ghost.style.transform = `translate3d(${Math.round(lastX + 12)}px, ${Math.round(lastY - 14)}px, 0)`;
    }
    // Gentle horizontal auto-scroll near viewport edges
    let scrolled = false;
    if (lastX < boxRect.left + 44 && bodyEl.scrollLeft > 0) {
      bodyEl.scrollLeft = Math.max(0, bodyEl.scrollLeft - 14);
      scrolled = true;
    } else if (lastX > boxRect.right - 44 && bodyEl.scrollLeft < bodyEl.scrollWidth - bodyEl.clientWidth) {
      bodyEl.scrollLeft = Math.min(bodyEl.scrollWidth - bodyEl.clientWidth, bodyEl.scrollLeft + 14);
      scrolled = true;
    }

    // Pure-math hit test against cached column rects (ZERO reflow / ZERO elementFromPoint!)
    const adjX = lastX + (bodyEl.scrollLeft - startScrollLeft);
    let matched = null;
    for (let i = 0; i < colRects.length; i++) {
      const cr = colRects[i];
      if (adjX >= cr.left && adjX <= cr.right) { matched = cr; break; }
    }
    if (!matched && colRects.length) {
      matched = adjX < colRects[0].left ? colRects[0] : colRects[colRects.length - 1];
    }
    if (matched) {
      targetIdx = matched.idx;
      placeAfter = adjX > matched.mid;
      const nextEl = matched.idx !== fromIdx ? matched.el : null;
      const nextCls = nextEl ? (placeAfter ? 'drop-col-after' : 'drop-col-before') : '';
      if (nextEl !== activeDropEl || nextCls !== activeDropCls) {
        clearDrop();
        if (nextEl && nextCls) {
          nextEl.classList.add(nextCls);
          activeDropEl = nextEl;
          activeDropCls = nextCls;
        }
      }
    }
    if (scrolled && started) {
      rafId = requestAnimationFrame(applyFrame);
    }
  };

  const onMove = (ev) => {
    lastX = ev.clientX;
    lastY = ev.clientY;
    if (!started) {
      if (Math.hypot(lastX - startX, lastY - startY) < 6) return;
      started = true;
      if (attrEditingCell) commitActiveInlineEditor(true);
      th.classList.add('is-col-dragging');
      ghost = document.createElement('div');
      ghost.className = 'col-drag-ghost';
      ghost.textContent = colKey;
      ghost.style.transform = `translate3d(${Math.round(lastX + 12)}px, ${Math.round(lastY - 14)}px, 0)`;
      document.body.appendChild(ghost);
    }
    if (!rafId) rafId = requestAnimationFrame(applyFrame);
  };

  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('blur', onUp);
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    th.classList.remove('is-col-dragging');
    clearDrop();
    if (ghost) { ghost.remove(); ghost = null; }
    if (!started) return;

    attrSuppressColSortUntil = Date.now() + 260;
    let destIdx = placeAfter ? targetIdx + 1 : targetIdx;
    if (destIdx > fromIdx) destIdx--;
    if (destIdx === fromIdx || destIdx < 0 || destIdx >= keys.length) return;

    pushUndo({ kind: 'layer-edit', layer: lyr });
    const nextOrder = [...keys];
    const [movedKey] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(destIdx, 0, movedKey);
    lyr._columnOrder = nextOrder;

    const studio = window.TGISAttrStudio;
    if (studio && lyr._cellFormulas) {
      const ordered = (attrSortKey || (attrSearchQuery || '').trim() || attrCheckedOnly) ? displayFeats : liveFeatures(lyr);
      studio.recalculateLayerFormulas(lyr, ordered, nextOrder, (val, tLyr, tKey) => coerceFieldValue(val, getFieldSchema(tLyr, tKey)));
    }
    if (attrSelAnchor) {
      attrSelAnchor = { r: attrSelAnchor.r, c: destIdx };
      attrSelEnd = { ...attrSelAnchor };
    }
    saveStore();
    renderAttrModalTable();
  };

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('blur', onUp);
}

function startAttrRowDrag(e, handle, bodyEl) {
  e.preventDefault();
  e.stopPropagation();
  const { lyr, displayFeats, keys, canReorder } = attrRenderCache;
  if (!lyr) return;
  if (!canReorder) {
    showStatus('Clear sort or search filter before reordering rows.', true);
    return;
  }
  if (attrEditingCell) commitActiveInlineEditor(true);
  const fromIdx = Number(handle.getAttribute('data-row-drag'));
  const srcTr = handle.closest('tr');
  if (!srcTr) return;

  const startScrollTop = bodyEl.scrollTop;
  const boxRect = bodyEl.getBoundingClientRect();
  const rowRects = Array.from(bodyEl.querySelectorAll('tbody tr[data-row-idx]')).map((el) => {
    const r = el.getBoundingClientRect();
    return { el, idx: Number(el.getAttribute('data-row-idx')), top: r.top, bottom: r.bottom, mid: r.top + r.height / 2 };
  });

  srcTr.classList.add('is-row-dragging');
  let targetIdx = fromIdx;
  let placeAfter = false;
  let activeDropEl = null;
  let activeDropCls = '';
  let lastY = e.clientY;
  let rafId = 0;
  let active = true;

  const clearDrop = () => {
    if (activeDropEl && activeDropCls) activeDropEl.classList.remove(activeDropCls);
    activeDropEl = null;
    activeDropCls = '';
  };

  const applyFrame = () => {
    rafId = 0;
    if (!active) return;
    let scrolled = false;
    if (lastY < boxRect.top + 54 && bodyEl.scrollTop > 0) {
      bodyEl.scrollTop = Math.max(0, bodyEl.scrollTop - 12);
      scrolled = true;
    } else if (lastY > boxRect.bottom - 36 && bodyEl.scrollTop < bodyEl.scrollHeight - bodyEl.clientHeight) {
      bodyEl.scrollTop = Math.min(bodyEl.scrollHeight - bodyEl.clientHeight, bodyEl.scrollTop + 12);
      scrolled = true;
    }
    const adjY = lastY + (bodyEl.scrollTop - startScrollTop);
    let matched = null;
    for (let i = 0; i < rowRects.length; i++) {
      const rr = rowRects[i];
      if (adjY >= rr.top && adjY <= rr.bottom) { matched = rr; break; }
    }
    if (!matched && rowRects.length) {
      matched = adjY < rowRects[0].top ? rowRects[0] : rowRects[rowRects.length - 1];
    }
    if (matched) {
      targetIdx = matched.idx;
      placeAfter = adjY > matched.mid;
      const nextEl = matched.idx !== fromIdx ? matched.el : null;
      const nextCls = nextEl ? (placeAfter ? 'drop-row-after' : 'drop-row-before') : '';
      if (nextEl !== activeDropEl || nextCls !== activeDropCls) {
        clearDrop();
        if (nextEl && nextCls) {
          nextEl.classList.add(nextCls);
          activeDropEl = nextEl;
          activeDropCls = nextCls;
        }
      }
    }
    if (scrolled && active) rafId = requestAnimationFrame(applyFrame);
  };

  const onMove = (ev) => {
    lastY = ev.clientY;
    if (!rafId) rafId = requestAnimationFrame(applyFrame);
  };

  const onUp = () => {
    active = false;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('blur', onUp);
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    srcTr.classList.remove('is-row-dragging');
    clearDrop();

    let destIdx = placeAfter ? targetIdx + 1 : targetIdx;
    if (destIdx > fromIdx) destIdx--;
    if (destIdx === fromIdx || destIdx < 0 || destIdx >= displayFeats.length) return;

    const movedFeat = displayFeats[fromIdx];
    const destFeat = displayFeats[destIdx];
    if (!movedFeat || !destFeat) return;

    pushUndo({ kind: 'layer-edit', layer: lyr });
    const rawFrom = lyr.features.indexOf(movedFeat);
    if (rawFrom >= 0) {
      lyr.features.splice(rawFrom, 1);
      let rawTo = lyr.features.indexOf(destFeat);
      if (rawTo < 0) rawTo = lyr.features.length;
      else if (destIdx > fromIdx) rawTo += 1;
      lyr.features.splice(rawTo, 0, movedFeat);
    }

    const studio = window.TGISAttrStudio;
    if (studio && lyr._cellFormulas) {
      studio.recalculateLayerFormulas(lyr, liveFeatures(lyr), keys, (val, tLyr, tKey) => coerceFieldValue(val, getFieldSchema(tLyr, tKey)));
    }
    attrSelAnchor = { r: destIdx, c: attrSelAnchor ? attrSelAnchor.c : 0 };
    attrSelEnd = { ...attrSelAnchor };
    saveStore();
    renderMapVisualsOnly();
    markLayoutDirty();
    renderAttrModalTable();
  };

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('blur', onUp);
}

function ensureAttrTableDelegation() {
  if (attrTableDelegationBound) return;
  const bodyEl = document.getElementById('attr-table-body');
  if (!bodyEl) return;
  attrTableDelegationBound = true;

  bodyEl.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.row-drag-handle');
    if (handle) {
      startAttrRowDrag(e, handle, bodyEl);
      return;
    }
    const th = e.target.closest('thead th[data-col-idx]');
    if (th) {
      if (e.button && e.button !== 0) return;
      startAttrColDrag(e, th, bodyEl);
      return;
    }
    const td = e.target.closest('td.sheet-cell');
    if (td) {
      if (e.target.closest('.sheet-cell-editor, .sheet-range-handle')) return;
      const r = Number(td.getAttribute('data-r'));
      const c = Number(td.getAttribute('data-c'));
      if (attrEditingCell && (attrEditingCell.r !== r || attrEditingCell.c !== c)) {
        commitActiveInlineEditor(true);
      }
      if (e.pointerType === 'touch') return;
      if (e.button !== 0) return;
      e.preventDefault();
      const wasSoleActive = Boolean(
        attrSelAnchor && attrSelEnd &&
        attrSelAnchor.r === r && attrSelAnchor.c === c &&
        attrSelEnd.r === r && attrSelEnd.c === c
      );
      attrPenSelectedOnDown = (e.pointerType === 'pen' && !wasSoleActive && !e.shiftKey);
      if (e.shiftKey && attrSelAnchor) {
        attrSelEnd = { r, c };
      } else {
        attrSelAnchor = { r, c };
        attrSelEnd = { r, c };
        attrRangeDragging = true;
        attrRangeDragPointerId = e.pointerId;
      }
      applyAttrSelectionVisuals();
    }
  });

  bodyEl.addEventListener('click', (e) => {
    const focusBtn = e.target.closest('[data-tbl-focus]');
    if (focusBtn) {
      const { lyr } = attrRenderCache;
      if (!lyr) return;
      const projData = currentProject();
      const uid = focusBtn.getAttribute('data-tbl-focus');
      const feat = liveFeatures(lyr).find((item) => item.properties && item.properties.uid === uid);
      if (!feat) return;
      selectedFeatureRef = { layerId: lyr.id, uid };
      selectedVertex = null;
      mapMode = 'select';
      syncMapToolbarUI();
      zoomToSpecificLayer(projData, { features: [feat] });
      closeAttrModal();
      return;
    }
    const delBtn = e.target.closest('[data-tbl-del]');
    if (delBtn) {
      const { lyr } = attrRenderCache;
      if (!lyr) return;
      const uid = delBtn.getAttribute('data-tbl-del');
      const feat = liveFeatures(lyr).find((item) => item.properties && item.properties.uid === uid);
      if (!feat) return;
      pushUndo({ kind: 'layer-edit', layer: lyr });
      feat.properties.deleted = true;
      feat.properties.updated = new Date().toISOString();
      attrCheckedUids.delete(uid);
      if (selectedFeatureRef && selectedFeatureRef.uid === uid) {
        selectedFeatureRef = null;
        selectedVertex = null;
      }
      saveStore();
      renderAttrModalTable();
      renderMapPage();
      markLayoutDirty();
      return;
    }
    const pillBtn = e.target.closest('[data-edit-col-schema]');
    if (pillBtn) {
      e.preventDefault();
      e.stopPropagation();
      const targetKey = pillBtn.getAttribute('data-edit-col-schema');
      if (targetKey && typeof window.__openAttrEditColForKey === 'function') {
        window.__openAttrEditColForKey(targetKey);
      }
      return;
    }
    const sortTh = e.target.closest('[data-tbl-sort]');
    if (sortTh) {
      if (Date.now() < attrSuppressColSortUntil) return;
      const k = sortTh.getAttribute('data-tbl-sort');
      if (attrSortKey === k) {
        if (attrSortDir === 1) attrSortDir = -1;
        else { attrSortKey = null; attrSortDir = 1; }
      } else {
        attrSortKey = k;
        attrSortDir = 1;
      }
      attrPage = 0;
      renderAttrModalTable();
      if (!document.getElementById('attr-calc-panel').classList.contains('hidden')) {
        updateAttrCalcPreview();
      }
      return;
    }
    const td = e.target.closest('td.sheet-cell');
    if (td) {
      if (e.target.closest('.sheet-cell-editor, .sheet-range-handle')) return;
      const r = Number(td.getAttribute('data-r'));
      const c = Number(td.getAttribute('data-c'));
      const alreadyActive = attrSelAnchor && attrSelEnd &&
        attrSelAnchor.r === r && attrSelAnchor.c === c &&
        attrSelEnd.r === r && attrSelEnd.c === c;
      if (attrPenSelectedOnDown) {
        attrPenSelectedOnDown = false;
        return;
      }
      if (!alreadyActive) {
        attrSelAnchor = { r, c };
        attrSelEnd = { r, c };
        applyAttrSelectionVisuals();
      } else if (e.pointerType === 'touch' || e.pointerType === 'pen' || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)) {
        openInlineCellEditor(r, c);
      }
    }
  });

  bodyEl.addEventListener('dblclick', (e) => {
    const td = e.target.closest('td.sheet-cell');
    if (!td || e.target.closest('.sheet-cell-editor')) return;
    const r = Number(td.getAttribute('data-r'));
    const c = Number(td.getAttribute('data-c'));
    attrSelAnchor = { r, c };
    attrSelEnd = { r, c };
    openInlineCellEditor(r, c);
  });

  bodyEl.addEventListener('change', (e) => {
    const { lyr, displayFeats } = attrRenderCache;
    if (!lyr) return;
    if (e.target.id === 'attr-chk-all') {
      const checked = e.target.checked;
      displayFeats.forEach((f) => {
        const uid = f.properties && f.properties.uid;
        if (!uid) return;
        if (checked) attrCheckedUids.add(uid);
        else attrCheckedUids.delete(uid);
      });
      renderAttrModalTable();
      if (!document.getElementById('attr-calc-panel').classList.contains('hidden')) {
        updateAttrCalcPreview();
      }
      if (window.TGISAttrTools) {
        window.TGISAttrTools.syncToolDropdowns(lyr);
        window.TGISAttrTools.refreshActiveSubpanelPreview();
      }
      return;
    }
    if (e.target.hasAttribute('data-tbl-chk')) {
      const uid = e.target.getAttribute('data-tbl-chk');
      if (e.target.checked) attrCheckedUids.add(uid);
      else attrCheckedUids.delete(uid);
      const tr = e.target.closest('tr');
      if (tr && !tr.classList.contains('is-row-selected')) {
        tr.classList.toggle('is-row-checked', e.target.checked);
      }
      syncAttrSelectionAndScopeUI(lyr);
      const chkAll = document.getElementById('attr-chk-all');
      if (chkAll) {
        chkAll.checked = displayFeats.length > 0 && displayFeats.every((f) => f.properties && attrCheckedUids.has(f.properties.uid));
      }
      if (!document.getElementById('attr-calc-panel').classList.contains('hidden')) {
        updateAttrCalcPreview();
      }
      if (window.TGISAttrTools) {
        window.TGISAttrTools.syncToolDropdowns(lyr);
        window.TGISAttrTools.refreshActiveSubpanelPreview();
      }
    }
  });
}

function renderAttrModalTable() {
  ensureAttrTableDelegation();
  const projData = currentProject();
  const lyr = projData.layers.find((l) => l.id === attrModalLayerId);
  if (!lyr) {
    closeAttrModal();
    return;
  }

  const studio = window.TGISAttrStudio;
  const { allFeats, displayFeats, keys } = getAttrComputedRows(lyr);
  const q = (attrSearchQuery || '').trim();
  const canReorder = !attrSortKey && !q && !attrCheckedOnly;

  // Smart Pagination for large layers (e.g. 830+ rows on iPad -> renders in <6ms, 120fps scroll!)
  const totalVis = displayFeats.length;
  const effPageSize = attrPageSize > 0 ? attrPageSize : Math.max(1, totalVis);
  const totalPages = Math.max(1, Math.ceil(totalVis / effPageSize));
  if (attrPage >= totalPages) attrPage = totalPages - 1;
  if (attrPage < 0) attrPage = 0;
  const pageStart = attrPage * effPageSize;
  const pageEnd = Math.min(totalVis, pageStart + effPageSize);

  attrRenderCache = { lyr, displayFeats, keys, canReorder, pageStart, pageEnd };

  document.getElementById('attr-modal-layer-badge').textContent = lyr.name;
  document.getElementById('attr-modal-count-badge').textContent = (q || attrCheckedOnly)
    ? `${totalVis} / ${allFeats.length} rows`
    : `${allFeats.length} rows · ${keys.length} cols`;

  const pagerEl = document.getElementById('attr-pager');
  if (pagerEl) {
    const showPager = totalVis > 100 || attrPageSize !== 100;
    pagerEl.classList.toggle('hidden', !showPager);
    if (showPager) {
      const infoEl = document.getElementById('attr-page-info');
      const prevBtn = document.getElementById('btn-attr-page-prev');
      const nextBtn = document.getElementById('btn-attr-page-next');
      const szSel = document.getElementById('attr-page-size');
      if (infoEl) infoEl.textContent = totalVis ? `${pageStart + 1}–${pageEnd} / ${totalVis}` : '0';
      if (prevBtn) prevBtn.disabled = attrPage <= 0;
      if (nextBtn) nextBtn.disabled = attrPage >= totalPages - 1;
      if (szSel) szSel.value = String(attrPageSize);
    }
  }

  const hintEl = document.getElementById('attr-footer-hint');
  if (hintEl) {
    hintEl.textContent = canReorder ? 'Drag ⋮⋮ rows or headers to reorder · Type = for formulas' : 'Drag headers to reorder · Clear sort/search for rows';
  }

  syncAttrSelectionAndScopeUI(lyr);

  const bodyEl = document.getElementById('attr-table-body');
  const prevScrollLeft = bodyEl.scrollLeft;
  const prevScrollTop = bodyEl.scrollTop;

  if (!allFeats.length) {
    bodyEl.innerHTML = `<div style="padding:28px;text-align:center;color:var(--ui-fg-subtle);font-size:12px;">No features</div>`;
    applyAttrSelectionVisuals();
    return;
  }
  if (!totalVis) {
    bodyEl.innerHTML = `<div style="padding:28px;text-align:center;color:var(--ui-fg-subtle);font-size:12px;">No matching rows</div>`;
    applyAttrSelectionVisuals();
    return;
  }

  const allVisChecked = totalVis > 0 && displayFeats.every((f) => f.properties && attrCheckedUids.has(f.properties.uid));
  const sortIcon = (k) => (attrSortKey === k ? (attrSortDir > 0 ? ' ▲' : ' ▼') : '');
  const lyrKind = layerGeomType(lyr);
  const metricColLabel = lyrKind === 'point' ? 'Lat, Lon' : (lyrKind === 'line' ? 'Length (km)' : 'Area (km²)');
  const dec = getAreaDecimals(projData);

  const ZOOM_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>`;
  const TRASH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
  const COL_GRIP_SVG = `<svg class="sheet-th-grip" viewBox="0 0 16 10" fill="currentColor" aria-hidden="true"><circle cx="4" cy="3" r="1.1"/><circle cx="8" cy="3" r="1.1"/><circle cx="12" cy="3" r="1.1"/><circle cx="4" cy="7" r="1.1"/><circle cx="8" cy="7" r="1.1"/><circle cx="12" cy="7" r="1.1"/></svg>`;

  const keyMeta = keys.map((k) => {
    const sch = getFieldSchema(lyr, k);
    return { key: k, escKey: escapeXml(k), isNumCol: sch.type === 'integer' || sch.type === 'float' };
  });

  const parts = [`<table class="attr-grid is-sheet"><thead><tr>
    <th class="col-gutter"><div class="gutter-cell-flex" style="height:36px;"><span style="width:22px;"></span><input id="attr-chk-all" type="checkbox" class="lyr-vis-chk" ${allVisChecked ? 'checked' : ''} aria-label="Select all visible rows"><span class="gutter-row-num">#</span></div></th>`];

  keys.forEach((k, ci) => {
    const letter = studio ? studio.colIndexToLetters(ci) : String(ci + 1);
    const hasExplicit = !!(lyr.fieldSchema && lyr.fieldSchema[k]);
    const sch = hasExplicit ? getFieldSchema(lyr, k) : { type: inferFieldTypeFromFeatures(allFeats, k), options: [] };
    const meta = FIELD_TYPE_META[sch.type] || FIELD_TYPE_META.text;
    const pillCls = sch.type === 'dropdown' ? 'is-dropdown' : (sch.type === 'date' ? 'is-date' : ((sch.type === 'integer' || sch.type === 'float') ? 'is-num' : ''));
    const pillHtml = `<span class="field-type-pill ${pillCls} ${hasExplicit ? '' : 'is-inferred'}" data-edit-col-schema="${keyMeta[ci].escKey}" title="${escapeXml(meta.label)} — Click to set type or dropdown list">${escapeXml(meta.short)}</span>`;
    parts.push(`<th class="sortable" data-col-idx="${ci}" data-col-key="${keyMeta[ci].escKey}" data-tbl-sort="${keyMeta[ci].escKey}" title="Click to sort · Drag top bar to reorder column">
      <div class="sheet-th-inner">
        <div class="sheet-th-drag-bar" data-col-drag="${ci}">${COL_GRIP_SVG}<span class="sheet-th-letter">${letter}</span></div>
        <span class="sheet-th-name">${keyMeta[ci].escKey}${pillHtml}${sortIcon(k)}</span>
      </div>
    </th>`);
  });

  parts.push(`<th class="sortable" data-tbl-sort="__area__" style="width:110px;text-align:right;" title="Sort by ${metricColLabel}">
      <div class="sheet-th-inner" style="align-items:flex-end;">
        <span class="sheet-th-letter">GEO</span>
        <span class="sheet-th-name">${metricColLabel}${sortIcon('__area__')}</span>
      </div>
    </th>
    <th style="width:68px;text-align:center;"><div class="sheet-th-simple">Row</div></th>
  </tr></thead><tbody>`);

  const dragCls = canReorder ? '' : 'is-disabled';
  const dragTitle = canReorder ? 'Drag to reorder row' : 'Clear sort/search to reorder';

  for (let visIdx = pageStart; visIdx < pageEnd; visIdx++) {
    const f = displayFeats[visIdx];
    const props = f.properties || {};
    const uid = props.uid;
    const escUid = escapeXml(uid);
    const isSel = selectedFeatureRef && selectedFeatureRef.layerId === lyr.id && selectedFeatureRef.uid === uid;
    const isChk = attrCheckedUids.has(uid);
    const metricStr = getCachedAttrMetric(f, lyrKind, dec);

    parts.push(`<tr data-row-idx="${visIdx}" data-row-uid="${escUid}" class="${isSel ? 'is-row-selected' : (isChk ? 'is-row-checked' : '')}">
      <td class="col-gutter"><div class="gutter-cell-flex"><button type="button" class="row-drag-handle ${dragCls}" data-row-drag="${visIdx}" title="${dragTitle}" aria-label="Drag row ${visIdx + 1}">⋮⋮</button><input type="checkbox" class="lyr-vis-chk" data-tbl-chk="${escUid}" ${isChk ? 'checked' : ''} aria-label="Check row ${visIdx + 1}"><span class="gutter-row-num tabular-stat">${visIdx + 1}</span></div></td>`);

    const rowFormulas = lyr._cellFormulas && lyr._cellFormulas[uid];
    for (let ci = 0; ci < keyMeta.length; ci++) {
      const km = keyMeta[ci];
      const rawProp = Object.prototype.hasOwnProperty.call(props, km.key) ? props[km.key] : undefined;
      const isNullVal = rawProp === null;
      const val = rawProp ?? '';
      const rawF = rowFormulas && typeof rowFormulas[km.key] === 'string' && rowFormulas[km.key].trim().startsWith('=') ? rowFormulas[km.key].trim() : '';
      const isErr = studio && studio.isFormulaError(val);
      const isNum = !isNullVal && !isErr && (km.isNumCol || typeof rawProp === 'number');
      const cellInnerHtml = isNullVal
        ? `<span class="cell-null-pill">NULL</span>`
        : escapeXml(val === '' ? '' : String(val));
      parts.push(`<td class="sheet-cell ${rawF ? 'has-formula' : ''} ${isNullVal ? 'is-null-cell' : ''}" data-r="${visIdx}" data-c="${ci}" data-uid="${escUid}" data-key="${km.escKey}"><div class="sheet-cell-display ${isNum ? 'is-num' : ''} ${isErr ? 'is-err' : ''}">${cellInnerHtml}</div></td>`);
    }

    parts.push(`<td class="sheet-metric-td tabular-stat">${metricStr}</td>
      <td class="sheet-actions-td"><button type="button" data-tbl-focus="${escUid}" class="sheet-row-act-btn" title="Zoom to feature" aria-label="Zoom to feature">${ZOOM_SVG}</button><button type="button" data-tbl-del="${escUid}" class="sheet-row-act-btn danger" title="Delete row" aria-label="Delete row">${TRASH_SVG}</button></td>
    </tr>`);
  }

  parts.push(`</tbody></table>`);
  bodyEl.innerHTML = parts.join('');
  bodyEl.scrollLeft = prevScrollLeft;
  bodyEl.scrollTop = prevScrollTop;

  applyAttrSelectionVisuals();
  syncAttrUndoButtonUI();
  syncAttrRibbonToggleButtons();

  if (!document.getElementById('attr-calc-panel').classList.contains('hidden')) {
    updateAttrCalcPreview();
  }
  if (window.TGISAttrTools) {
    window.TGISAttrTools.syncToolDropdowns(lyr);
    window.TGISAttrTools.refreshActiveSubpanelPreview();
  }
}

window.__TGIS_ATTR_BRIDGE = {
  getLayer: getAttrLayer,
  getLiveFeatures: (layer) => liveFeatures(layer),
  getComputedRows: (layer) => getAttrComputedRows(layer),
  getScopeFeatures: (layer, scope) => getAttrScopeFeatures(layer, scope),
  getCheckedCount: () => attrCheckedUids.size,
  setCheckedUids: (uids) => {
    attrCheckedUids = new Set(Array.isArray(uids) ? uids : []);
    renderAttrModalTable();
  },
  hasActiveSearch: () => Boolean((attrSearchQuery || '').trim()),
  getSelectionBounds: getAttrSelBounds,
  getFieldSchema: (layer, col) => getFieldSchema(layer, col),
  setFieldSchema: (layer, col, type, opts) => setFieldSchema(layer, col, type, opts),
  coerceFieldValue: (val, sch) => coerceFieldValue(val, sch),
  inferFieldType: (feats, col) => inferFieldTypeFromFeatures(feats, col),
  pushUndo: (layer) => pushUndo({ kind: 'layer-edit', layer }),
  closeAllSubpanels: closeAllAttrSubpanels,
  showStatus: (msg, isErr) => showStatus(msg, isErr),
  commitAndRefresh: (msg) => {
    saveStore();
    renderAttrModalTable();
    renderMapPage();
    markLayoutDirty();
    syncAttrUndoButtonUI();
    if (msg) showStatus(msg, false);
  }
};

function calculateAreaColumnsForLayer(layer) {
  const feats = liveFeatures(layer);
  if (!feats.length) {
    showStatus('No features in this layer to calculate area', true);
    return 0;
  }
  pushUndo({ kind: 'layer-edit', layer });
  const dec = getAreaDecimals(currentProject());
  const numType = dec === 0 ? 'integer' : 'float';
  setFieldSchema(layer, 'Area_SqKm', numType);
  setFieldSchema(layer, 'Area_Rai', numType);
  let count = 0;
  feats.forEach((f) => {
    const sqkm = featureAreaSqKm(f);
    const rai = sqKmToRai(sqkm);
    if (!f.properties) f.properties = {};
    f.properties.Area_SqKm = +sqkm.toFixed(dec);
    f.properties.Area_Rai = +rai.toFixed(dec);
    f.properties.updated = new Date().toISOString();
    count += 1;
  });
  saveStore();
  return count;
}
