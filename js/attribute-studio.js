/* ============================================================================
 * TGIS Attribute Table Studio Engine (js/attribute-studio.js)
 * 100% Client-Side Offline Pure-JS (Browser + Electron + Node-testable):
 *  - Excel Column Letter / Cell Reference Utilities (A1, B2:D10, [Field])
 *  - Safe Recursive-Descent Excel Formula Evaluator (=SUM, =AVERAGE, =MIN,
 *    =MAX, =COUNT, =COUNTA, =ROUND, =ABS, =INT, =CEIL, =FLOOR, =SQRT, =IF,
 *    =CONCAT, =LEN, =UPPER, =LOWER, =TRIM, =LEFT, =RIGHT, =MOD, =POW)
 *  - Dependency-Aware Formula Recalculation with Circular Reference Guard
 *  - Range Aggregate Statistics (Count, Sum, Avg, Min, Max)
 *  - Excel-Compatible TSV Clipboard Formatter & Parser
 *  - Offline 4-Format Exporter: .xlsx (Styled OOXML), .csv, .txt, .json
 * ============================================================================ */
(function (global) {
  'use strict';

  // --------------------------------------------------------------------------
  // 1. Excel Column Letters & Cell References
  // --------------------------------------------------------------------------
  function colIndexToLetters(index) {
    let n = Math.floor(Number(index));
    if (!isFinite(n) || n < 0) return 'A';
    let out = '';
    while (n >= 0) {
      out = String.fromCharCode(65 + (n % 26)) + out;
      n = Math.floor(n / 26) - 1;
    }
    return out;
  }

  function lettersToColIndex(letters) {
    const s = String(letters || '').trim().toUpperCase();
    if (!/^[A-Z]+$/.test(s)) return -1;
    let acc = 0;
    for (let i = 0; i < s.length; i++) {
      acc = acc * 26 + (s.charCodeAt(i) - 64);
    }
    return acc - 1;
  }

  function parseCellRef(token) {
    const m = String(token || '').trim().match(/^\$?([A-Za-z]{1,3})\$?(\d+)$/);
    if (!m) return null;
    const col = lettersToColIndex(m[1]);
    const row = parseInt(m[2], 10) - 1;
    if (col < 0 || row < 0) return null;
    return { row, col };
  }

  function formatCellRef(rowIdx, colIdx) {
    return `${colIndexToLetters(colIdx)}${Number(rowIdx) + 1}`;
  }

  // --------------------------------------------------------------------------
  // 2. Safe Recursive-Descent Excel Formula Tokenizer & Evaluator
  // --------------------------------------------------------------------------
  function isNumericString(v) {
    if (typeof v === 'number') return isFinite(v);
    if (typeof v !== 'string') return false;
    const s = v.trim();
    if (!s) return false;
    return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s);
  }

  function toNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v === null || v === undefined) return 0;
    const s = String(v).trim().replace(/,/g, '');
    if (!s) return 0;
    const n = Number(s);
    return isFinite(n) ? n : 0;
  }

  function tokenizeFormula(expr) {
    const tokens = [];
    let i = 0;
    const len = expr.length;

    while (i < len) {
      const ch = expr[i];
      if (/\s/.test(ch)) { i++; continue; }

      // String literal ("..." or '...')
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i++;
        let str = '';
        while (i < len) {
          if (expr[i] === quote) {
            if (expr[i + 1] === quote) { str += quote; i += 2; continue; }
            i++;
            break;
          }
          str += expr[i++];
        }
        tokens.push({ type: 'str', value: str });
        continue;
      }

      // Field reference in same row: [Field Name]
      if (ch === '[') {
        const end = expr.indexOf(']', i + 1);
        if (end === -1) throw new Error('Unclosed [field]');
        tokens.push({ type: 'field', value: expr.slice(i + 1, end).trim() });
        i = end + 1;
        continue;
      }

      // Number literal
      if (/\d/.test(ch) || (ch === '.' && /\d/.test(expr[i + 1] || ''))) {
        let j = i;
        while (j < len && /[\d.]/.test(expr[j])) j++;
        if (j < len && (expr[j] === 'e' || expr[j] === 'E')) {
          let k = j + 1;
          if (expr[k] === '+' || expr[k] === '-') k++;
          if (/\d/.test(expr[k] || '')) {
            while (k < len && /\d/.test(expr[k])) k++;
            j = k;
          }
        }
        tokens.push({ type: 'num', value: parseFloat(expr.slice(i, j)) });
        i = j;
        continue;
      }

      // Multi-char operators
      const two = expr.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '<>' || two === '!=' || two === '==') {
        tokens.push({ type: 'op', value: two });
        i += 2;
        continue;
      }

      // Single-char operators & punctuation
      if ('+-*/^&=<>(),:'.includes(ch)) {
        tokens.push({ type: ch === '(' || ch === ')' || ch === ',' || ch === ':' ? ch : 'op', value: ch });
        i++;
        continue;
      }

      // Identifier / Cell Ref ($A$1, SUM, TRUE, FALSE)
      if (/[$A-Za-z_]/.test(ch)) {
        let j = i;
        while (j < len && /[$A-Za-z0-9_]/.test(expr[j])) j++;
        tokens.push({ type: 'ident', value: expr.slice(i, j) });
        i = j;
        continue;
      }

      throw new Error(`Unexpected token: ${ch}`);
    }
    return tokens;
  }

  function flattenNumericArgs(args) {
    const nums = [];
    const walk = (item) => {
      if (Array.isArray(item)) {
        item.forEach(walk);
      } else if (typeof item === 'number' && isFinite(item)) {
        nums.push(item);
      } else if (typeof item === 'string' && isNumericString(item)) {
        nums.push(parseFloat(item.trim()));
      }
    };
    args.forEach(walk);
    return nums;
  }

  function flattenAllArgs(args) {
    const out = [];
    const walk = (item) => {
      if (Array.isArray(item)) item.forEach(walk);
      else out.push(item);
    };
    args.forEach(walk);
    return out;
  }

  function callExcelFunc(name, args) {
    const fn = String(name || '').toUpperCase();
    switch (fn) {
      case 'SUM': {
        const nums = flattenNumericArgs(args);
        return nums.reduce((a, b) => a + b, 0);
      }
      case 'AVERAGE':
      case 'AVG': {
        const nums = flattenNumericArgs(args);
        if (!nums.length) return '#DIV/0!';
        return nums.reduce((a, b) => a + b, 0) / nums.length;
      }
      case 'MIN': {
        const nums = flattenNumericArgs(args);
        if (!nums.length) return 0;
        let mn = nums[0];
        for (let i = 1; i < nums.length; i++) if (nums[i] < mn) mn = nums[i];
        return mn;
      }
      case 'MAX': {
        const nums = flattenNumericArgs(args);
        if (!nums.length) return 0;
        let mx = nums[0];
        for (let i = 1; i < nums.length; i++) if (nums[i] > mx) mx = nums[i];
        return mx;
      }
      case 'COUNT':
        return flattenNumericArgs(args).length;
      case 'COUNTA':
        return flattenAllArgs(args).filter((v) => v !== null && v !== undefined && String(v).trim() !== '').length;
      case 'ROUND': {
        const v = toNum(args[0]);
        const d = Math.max(0, Math.min(10, Math.floor(toNum(args[1] ?? 0))));
        const f = Math.pow(10, d);
        return Math.round(v * f) / f;
      }
      case 'ABS':
        return Math.abs(toNum(args[0]));
      case 'INT':
      case 'FLOOR':
        return Math.floor(toNum(args[0]));
      case 'CEIL':
      case 'CEILING':
        return Math.ceil(toNum(args[0]));
      case 'SQRT': {
        const v = toNum(args[0]);
        return v < 0 ? '#ERR!' : Math.sqrt(v);
      }
      case 'POW':
      case 'POWER':
        return Math.pow(toNum(args[0]), toNum(args[1] ?? 1));
      case 'MOD': {
        const b = toNum(args[1]);
        if (b === 0) return '#DIV/0!';
        return toNum(args[0]) % b;
      }
      case 'IF': {
        const cond = args[0];
        const truthy = typeof cond === 'boolean'
          ? cond
          : (typeof cond === 'number' ? cond !== 0 : (String(cond ?? '').trim() !== '' && String(cond).toUpperCase() !== 'FALSE'));
        return truthy ? (args[1] !== undefined ? args[1] : true) : (args[2] !== undefined ? args[2] : false);
      }
      case 'CONCAT':
      case 'CONCATENATE':
        return flattenAllArgs(args).map((v) => (v === null || v === undefined ? '' : String(v))).join('');
      case 'LEN':
        return String(args[0] ?? '').length;
      case 'UPPER':
        return String(args[0] ?? '').toUpperCase();
      case 'LOWER':
        return String(args[0] ?? '').toLowerCase();
      case 'TRIM':
        return String(args[0] ?? '').trim();
      case 'LEFT':
        return String(args[0] ?? '').slice(0, Math.max(0, Math.floor(toNum(args[1] ?? 1))));
      case 'RIGHT': {
        const s = String(args[0] ?? '');
        const n = Math.max(0, Math.floor(toNum(args[1] ?? 1)));
        return n === 0 ? '' : s.slice(-n);
      }
      default:
        throw new Error(`Unknown function: ${fn}`);
    }
  }

  function isFormulaError(val) {
    return typeof val === 'string' && /^#(DIV\/0!|CYCLE!|ERR!|REF!)$/.test(val);
  }

  function evaluateCellFormula(rawFormula, ctx) {
    const raw = String(rawFormula ?? '').trim();
    if (!raw.startsWith('=')) return raw;
    const expr = raw.slice(1).trim();
    if (!expr) return '';

    const tokens = tokenizeFormula(expr);
    let pos = 0;

    const peek = () => tokens[pos] || null;
    const consume = () => tokens[pos++];

    const resolveCell = (r, c) => {
      if (ctx && typeof ctx.resolveCell === 'function') {
        return ctx.resolveCell(r, c);
      }
      return '';
    };

    const resolveField = (fieldName) => {
      if (ctx && typeof ctx.resolveField === 'function') {
        return ctx.resolveField(fieldName);
      }
      return '';
    };

    function parseComparison() {
      let left = parseConcat();
      while (peek() && peek().type === 'op' && ['=', '==', '<>', '!=', '<', '>', '<=', '>='].includes(peek().value)) {
        const op = consume().value;
        const right = parseConcat();
        if (isFormulaError(left)) return left;
        if (isFormulaError(right)) return right;
        const bothNum = isNumericString(left) && isNumericString(right);
        const l = bothNum ? toNum(left) : String(left ?? '');
        const r = bothNum ? toNum(right) : String(right ?? '');
        if (op === '=' || op === '==') left = (l === r);
        else if (op === '<>' || op === '!=') left = (l !== r);
        else if (op === '<') left = (l < r);
        else if (op === '>') left = (l > r);
        else if (op === '<=') left = (l <= r);
        else if (op === '>=') left = (l >= r);
      }
      return left;
    }

    function parseConcat() {
      let left = parseAddSub();
      while (peek() && peek().type === 'op' && peek().value === '&') {
        consume();
        const right = parseAddSub();
        if (isFormulaError(left)) return left;
        if (isFormulaError(right)) return right;
        left = String(left ?? '') + String(right ?? '');
      }
      return left;
    }

    function parseAddSub() {
      let left = parseMulDiv();
      while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseMulDiv();
        if (isFormulaError(left)) return left;
        if (isFormulaError(right)) return right;
        left = op === '+' ? (toNum(left) + toNum(right)) : (toNum(left) - toNum(right));
      }
      return left;
    }

    function parseMulDiv() {
      let left = parsePower();
      while (peek() && peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
        const op = consume().value;
        const right = parsePower();
        if (isFormulaError(left)) return left;
        if (isFormulaError(right)) return right;
        if (op === '/') {
          const denom = toNum(right);
          if (denom === 0) return '#DIV/0!';
          left = toNum(left) / denom;
        } else {
          left = toNum(left) * toNum(right);
        }
      }
      return left;
    }

    function parsePower() {
      let left = parseUnary();
      if (peek() && peek().type === 'op' && peek().value === '^') {
        consume();
        const right = parsePower();
        if (isFormulaError(left)) return left;
        if (isFormulaError(right)) return right;
        return Math.pow(toNum(left), toNum(right));
      }
      return left;
    }

    function parseUnary() {
      if (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const val = parseUnary();
        if (isFormulaError(val)) return val;
        return op === '-' ? -toNum(val) : toNum(val);
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (!tok) throw new Error('Unexpected end of formula');

      if (tok.type === 'num') { consume(); return tok.value; }
      if (tok.type === 'str') { consume(); return tok.value; }
      if (tok.type === 'field') { consume(); return resolveField(tok.value); }

      if (tok.type === '(') {
        consume();
        const val = parseComparison();
        if (!peek() || peek().type !== ')') throw new Error('Missing )');
        consume();
        return val;
      }

      if (tok.type === 'ident') {
        consume();
        const upper = tok.value.toUpperCase();
        if (upper === 'TRUE') return true;
        if (upper === 'FALSE') return false;

        // Function call: FUNC(arg1, arg2, ...)
        if (peek() && peek().type === '(') {
          consume();
          const args = [];
          if (peek() && peek().type !== ')') {
            while (true) {
              args.push(parseComparison());
              if (peek() && peek().type === ',') {
                consume();
                continue;
              }
              break;
            }
          }
          if (!peek() || peek().type !== ')') throw new Error('Missing ) after args');
          consume();
          // Propagate formula errors inside args (except IF which only checks condition)
          if (upper !== 'IF') {
            for (const a of flattenAllArgs(args)) {
              if (isFormulaError(a)) return a;
            }
          }
          return callExcelFunc(upper, args);
        }

        // Cell ref or Cell Range: A1 or A1:C5
        const refA = parseCellRef(tok.value);
        if (!refA) throw new Error(`Unknown identifier: ${tok.value}`);

        if (peek() && peek().type === ':') {
          consume();
          const tokB = consume();
          if (!tokB || tokB.type !== 'ident') throw new Error('Invalid range end');
          const refB = parseCellRef(tokB.value);
          if (!refB) throw new Error(`Invalid cell ref: ${tokB.value}`);
          const r1 = Math.min(refA.row, refB.row);
          const r2 = Math.max(refA.row, refB.row);
          const c1 = Math.min(refA.col, refB.col);
          const c2 = Math.max(refA.col, refB.col);
          const vals = [];
          for (let r = r1; r <= r2; r++) {
            for (let c = c1; c <= c2; c++) {
              vals.push(resolveCell(r, c));
            }
          }
          return vals;
        }

        return resolveCell(refA.row, refA.col);
      }

      throw new Error(`Invalid token: ${tok.value}`);
    }

    try {
      const result = parseComparison();
      if (pos < tokens.length) throw new Error('Unexpected trailing tokens');
      if (typeof result === 'number') {
        if (!isFinite(result)) return '#DIV/0!';
        // Clean floating point noise like 0.1 + 0.2 = 0.30000000000000004
        return Math.abs(result) < 1e-12 ? 0 : Number(result.toPrecision(12));
      }
      return result;
    } catch (_) {
      return '#ERR!';
    }
  }

  // --------------------------------------------------------------------------
  // 3. Layer Formula Recalculation Engine (Dependency + Cycle Protection)
  // --------------------------------------------------------------------------
  function recalculateLayerFormulas(layer, orderedFeats, keys, coerceFn) {
    if (!layer || !layer._cellFormulas || !Array.isArray(orderedFeats) || !Array.isArray(keys)) {
      return { updatedCount: 0, errors: 0 };
    }
    const formulasMap = layer._cellFormulas;
    const computedCache = new Map();
    const visiting = new Set();
    let updatedCount = 0;
    let errors = 0;

    function getRawFormulaAt(r, c) {
      const feat = orderedFeats[r];
      const key = keys[c];
      if (!feat || !feat.properties || !key) return null;
      const uid = feat.properties.uid;
      const fObj = uid && formulasMap[uid];
      return fObj && typeof fObj[key] === 'string' && fObj[key].trim().startsWith('=') ? fObj[key].trim() : null;
    }

    function resolveCell(r, c) {
      if (r < 0 || r >= orderedFeats.length || c < 0 || c >= keys.length) return '#REF!';
      const cacheKey = `${r}:${c}`;
      if (computedCache.has(cacheKey)) return computedCache.get(cacheKey);
      if (visiting.has(cacheKey)) return '#CYCLE!';

      const rawF = getRawFormulaAt(r, c);
      if (!rawF) {
        const feat = orderedFeats[r];
        const v = feat && feat.properties ? feat.properties[keys[c]] : '';
        return v === undefined || v === null ? '' : v;
      }

      visiting.add(cacheKey);
      const val = evaluateCellFormula(rawF, {
        resolveCell,
        resolveField: (fieldName) => {
          const idx = keys.indexOf(fieldName);
          if (idx >= 0) return resolveCell(r, idx);
          const feat = orderedFeats[r];
          return feat && feat.properties && feat.properties[fieldName] !== undefined ? feat.properties[fieldName] : '';
        }
      });
      visiting.delete(cacheKey);
      computedCache.set(cacheKey, val);
      return val;
    }

    orderedFeats.forEach((feat, r) => {
      const uid = feat && feat.properties && feat.properties.uid;
      if (!uid || !formulasMap[uid]) return;
      keys.forEach((key, c) => {
        const rawF = getRawFormulaAt(r, c);
        if (!rawF) return;
        const val = resolveCell(r, c);
        if (isFormulaError(val)) errors++;
        const finalVal = (typeof coerceFn === 'function' && !isFormulaError(val))
          ? coerceFn(val, layer, key)
          : val;
        if (feat.properties[key] !== finalVal) {
          feat.properties[key] = finalVal;
          feat.properties.updated = new Date().toISOString();
          updatedCount++;
        }
      });
    });

    return { updatedCount, errors };
  }

  // --------------------------------------------------------------------------
  // 4. Range Aggregate Stats & Excel TSV Clipboard Helpers
  // --------------------------------------------------------------------------
  function computeRangeStats(valuesMatrix) {
    let cellCount = 0;
    let nonEmptyCount = 0;
    const nums = [];
    (valuesMatrix || []).forEach((row) => {
      (row || []).forEach((v) => {
        cellCount++;
        if (v !== null && v !== undefined && String(v).trim() !== '') {
          nonEmptyCount++;
          if (isNumericString(v)) nums.push(toNum(v));
        }
      });
    });
    let sum = 0, mn = Infinity, mx = -Infinity;
    for (let i = 0; i < nums.length; i++) {
      const v = nums[i];
      sum += v;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    return {
      cellCount,
      nonEmptyCount,
      numericCount: nums.length,
      sum,
      avg: nums.length ? sum / nums.length : 0,
      min: nums.length ? mn : 0,
      max: nums.length ? mx : 0
    };
  }

  function matrixToTsv(matrix) {
    return (matrix || []).map((row) =>
      (row || []).map((v) => {
        const s = v === null || v === undefined ? '' : String(v);
        if (s.includes('\t') || s.includes('\n') || s.includes('\r') || s.includes('"')) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      }).join('\t')
    ).join('\r\n');
  }

  function parseTsvClipboard(text) {
    const raw = String(text ?? '');
    if (!raw) return [];
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (inQuotes) {
        if (ch === '"') {
          if (raw[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else {
          cell += ch;
        }
      } else {
        if (ch === '"' && cell === '') {
          inQuotes = true;
        } else if (ch === '\t') {
          row.push(cell);
          cell = '';
        } else if (ch === '\r' || ch === '\n') {
          if (ch === '\r' && raw[i + 1] === '\n') i++;
          row.push(cell);
          rows.push(row);
          row = [];
          cell = '';
        } else {
          cell += ch;
        }
      }
    }
    if (cell !== '' || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    // Strip trailing empty line commonly added by Excel copy
    while (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
      rows.pop();
    }
    return rows;
  }

  // --------------------------------------------------------------------------
  // 5. Offline 4-Format Exporter (.xlsx, .csv, .txt, .json)
  // --------------------------------------------------------------------------
  function xmlEscape(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  // Fallback self-contained PKZIP 2.0 STORE + CRC-32 (used if window.TGISNotam.buildZipBytes is absent)
  const CRC32_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function fallbackBuildZipBytes(entries) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;

    entries.forEach((entry) => {
      const nameBytes = enc.encode(entry.name);
      const dataBytes = typeof entry.data === 'string' ? enc.encode(entry.data) : new Uint8Array(entry.data);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, 0, true); // STORE
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);

      parts.push(lh, dataBytes);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      central.push(ch);

      offset += lh.length + dataBytes.length;
    });

    const centralOffset = offset;
    let centralSize = 0;
    central.forEach((c) => { parts.push(c); centralSize += c.length; });

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    parts.push(eocd);

    const totalLen = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(totalLen);
    let pOff = 0;
    parts.forEach((p) => { out.set(p, pOff); pOff += p.length; });
    return out;
  }

  function buildStyledXlsxBytes(headers, rows, sheetName) {
    const safeSheet = String(sheetName || 'Attributes')
      .replace(/[\\/*?:[\]]/g, '_')
      .slice(0, 31) || 'Attributes';

    // Compute auto-fit column widths
    const colWidths = headers.map((h, ci) => {
      let maxLen = String(h ?? '').length + 2;
      for (let r = 0; r < Math.min(rows.length, 250); r++) {
        const s = String((rows[r] && rows[r][ci]) ?? '');
        if (s.length + 2 > maxLen) maxLen = s.length + 2;
      }
      return Math.max(10, Math.min(48, maxLen));
    });

    const colsXml = `<cols>` + colWidths.map((w, i) =>
      `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
    ).join('') + `</cols>`;

    const buildCellXml = (val, rIdx, cIdx, styleId) => {
      const ref = formatCellRef(rIdx, cIdx);
      if (val === null || val === undefined || val === '') {
        return `<c r="${ref}" s="${styleId}"/>`;
      }
      if (typeof val === 'number' && isFinite(val)) {
        return `<c r="${ref}" s="${styleId}" t="n"><v>${val}</v></c>`;
      }
      if (typeof val === 'string' && isNumericString(val) && !/^0\d+/.test(val.trim())) {
        return `<c r="${ref}" s="${styleId}" t="n"><v>${Number(val.trim())}</v></c>`;
      }
      return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(val)}</t></is></c>`;
    };

    const rowXmlParts = [];
    // Row 1: Styled Header
    rowXmlParts.push(
      `<row r="1" ht="22" customHeight="1">` +
      headers.map((h, ci) =>
        `<c r="${formatCellRef(0, ci)}" s="1" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(h)}</t></is></c>`
      ).join('') +
      `</row>`
    );

    // Data rows
    rows.forEach((row, r) => {
      const rNum = r + 2;
      rowXmlParts.push(
        `<row r="${rNum}">` +
        headers.map((_, ci) => buildCellXml(row ? row[ci] : '', r + 1, ci, 2)).join('') +
        `</row>`
      );
    });

    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="19"/>
  ${colsXml}
  <sheetData>${rowXmlParts.join('')}</sheetData>
</worksheet>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><color rgb="FF111827"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF15366B"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEEF4FC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE6E8EC"/></left>
      <right style="thin"><color rgb="FFE6E8EC"/></right>
      <top style="thin"><color rgb="FFE6E8EC"/></top>
      <bottom style="thin"><color rgb="FFD0D5DD"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${xmlEscape(safeSheet)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

    const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    const zipFn = (global.TGISNotam && typeof global.TGISNotam.buildZipBytes === 'function')
      ? global.TGISNotam.buildZipBytes
      : fallbackBuildZipBytes;

    return zipFn([
      { name: '[Content_Types].xml', data: contentTypesXml },
      { name: '_rels/.rels', data: relsXml },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
      { name: 'xl/styles.xml', data: stylesXml },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
    ]);
  }

  function escapeDelimitedCell(val, delim) {
    const s = val === null || val === undefined ? '' : String(val);
    if (s.includes(delim) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function buildTableExport(opts) {
    const format = String((opts && opts.format) || 'xlsx').toLowerCase();
    const headers = (opts && opts.headers) || [];
    const rows = (opts && opts.rows) || [];
    const bom = opts && opts.bom !== false;
    const sheetName = (opts && opts.sheetName) || 'Attributes';
    const enc = new TextEncoder();

    if (format === 'xlsx') {
      return {
        bytes: buildStyledXlsxBytes(headers, rows, sheetName),
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ext: 'xlsx'
      };
    }

    if (format === 'json') {
      const objects = rows.map((row) => {
        const obj = {};
        headers.forEach((h, i) => {
          obj[h] = row && row[i] !== undefined ? row[i] : '';
        });
        return obj;
      });
      return {
        bytes: enc.encode(JSON.stringify(objects, null, 2)),
        mime: 'application/json;charset=utf-8;',
        ext: 'json'
      };
    }

    const delim = format === 'txt'
      ? (opts && opts.delimiter === ',' ? ',' : (opts && opts.delimiter === ';' ? ';' : '\t'))
      : ',';
    const lines = [
      headers.map((h) => escapeDelimitedCell(h, delim)).join(delim),
      ...rows.map((r) => headers.map((_, i) => escapeDelimitedCell(r ? r[i] : '', delim)).join(delim))
    ];
    const text = (bom ? '\uFEFF' : '') + lines.join('\r\n');
    return {
      bytes: enc.encode(text),
      mime: format === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;',
      ext: format === 'txt' ? 'txt' : 'csv'
    };
  }

  const api = {
    colIndexToLetters,
    lettersToColIndex,
    parseCellRef,
    formatCellRef,
    evaluateCellFormula,
    recalculateLayerFormulas,
    computeRangeStats,
    matrixToTsv,
    parseTsvClipboard,
    buildStyledXlsxBytes,
    buildTableExport,
    isFormulaError
  };

  global.TGISAttrStudio = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
