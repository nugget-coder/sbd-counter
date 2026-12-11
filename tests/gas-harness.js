// Runs backend/Code.gs in Node with stand-ins for Google's services (Sheets, Cache, Lock, Properties,
// UrlFetch to Telegram), so the real backend code can be tested end to end without touching the live sheet.
// The HMAC is the real one, so a launch signature that passes here passes in Apps Script.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto');

const TOKEN = '123456:TEST-ONLY-NOT-A-REAL-TOKEN';   // made up; the real token only ever lives in Script Properties
const GROUP = '-100555';

function makeGas(codePath, opts = {}) {
  const members = Object.assign({}, opts.members || {});
  const props = Object.assign({ BOT_TOKEN: TOKEN, GROUP_ID: GROUP }, opts.props || {});
  const stats = { fetches: 0, inserted: 0 };
  const sheets = {};
  function makeSheet(name) {
    const rows = [];
    const sh = {
      name, rows, max: 6,
      getLastRow: () => rows.length,
      getMaxRows() { return this.max; }, insertRowsAfter(after, n) { this.max += n; stats.inserted += n; },
      getRange(a, c, nr, nc) {
        if (typeof a === 'string') return { setValues(v) { v.forEach((r, i) => { rows[i] = r.slice(); }); return this; }, setFontWeight() { return this; }, setNumberFormat() { return this; }, setValue() { return this; }, setFormula() { return this; } };
        return {
          setValues(v) {
            if (a - 1 + v.length > sh.max) throw new Error('Range exceeds sheet rows');   // like Sheets: no writing past the last row
            v.forEach((r, i) => { const row = rows[a - 1 + i] || (rows[a - 1 + i] = []); r.forEach((x, j) => { row[c - 1 + j] = x; }); }); return this;
          },
          getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = rows[a - 1 + i] || []; out.push(Array.from({ length: nc }, (_, j) => row[c - 1 + j] === undefined ? '' : row[c - 1 + j])); } return out; },
          getValue() { return (rows[a - 1] || [])[c - 1]; },
          setFontWeight() { return this; }, setNumberFormat() { return this; }
        };
      },
      appendRow(r) { rows.push(r.slice()); if (rows.length > sh.max) sh.max = rows.length; }, setFrozenRows() {}
    };
    return sh;
  }
  const ss = { getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = makeSheet(n)), getSheets: () => Object.values(sheets), deleteSheet: (s) => { delete sheets[s.name]; } };
  const cache = {};
  const bytes = (b) => Array.from(b).map((x) => (x > 127 ? x - 256 : x));
  const errors = [];
  const ctx = {
    console: { log: console.log, warn: console.warn, error: (e) => errors.push(e) },   // the backend logs crashes; tests read them
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      newBlob: (s) => ({ getBytes: () => bytes(Buffer.from(s, 'utf8')) }),
      computeHmacSha256Signature: (v, k) => bytes(crypto.createHmac('sha256', Buffer.from(k.map((x) => x & 255))).update(Buffer.from(v.map((x) => x & 255))).digest()),
      formatDate: (d, tz, f) => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d); const g = (t) => p.find((x) => x.type === t).value; return f.replace('yyyy', g('year')).replace('MM', g('month')).replace('dd', g('day')).replace('HH', g('hour')).replace('mm', g('minute')).replace('ss', g('second')); }
    },
    UrlFetchApp: { fetch: (url) => {
      stats.fetches++;
      const id = /user_id=(\d+)/.exec(url)[1], chat = decodeURIComponent(/chat_id=([^&]+)/.exec(url)[1]);
      const st = chat === props.GROUP_ID ? (members[id] || 'left') : 'left';
      return { getContentText: () => JSON.stringify({ ok: true, result: { status: st } }) };
    } },
    ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 'json' } }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(codePath, 'utf8'), ctx);
  const call = (body) => JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).s);
  return { ctx, sheets, cache, stats, members, props, call, errors };
}

/** Launch data exactly as Telegram builds and signs it. */
function initData(user, token = TOKEN, age = 0) {
  const f = { auth_date: String(Math.floor(Date.now() / 1000) - age), query_id: 'AAE', user: JSON.stringify(user) };
  const check = Object.keys(f).sort().map((k) => k + '=' + f[k]).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return Object.entries({ ...f, hash }).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
}

module.exports = { makeGas, initData, TOKEN, GROUP };
