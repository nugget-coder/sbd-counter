/**
 * Landmark Orchard Pop-Up counter: backend for the Telegram Mini App.
 * Lives in the Google Sheet "Landmark Pop-up Data" (Extensions > Apps Script).
 *
 * One-time setup
 *   1. Project Settings > Script Properties, add:
 *        BOT_TOKEN  the bot's token from @BotFather (never paste it into this file)
 *        GROUP_ID   the promoter Telegram group's chat id, e.g. -1001234567890
 *   2. Choose doGet in the function menu and press Run once, so Google asks you to allow access.
 *      (The tabs below already exist. setup() only rebuilds any that go missing; it never deletes data.)
 *   3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *      ("Anyone" only lets the app reach the script. Every request is still checked:
 *       it must be signed by Telegram for this bot, from a member of the promoter group.)
 *      Copy the /exec URL into the app's config.js (API_URL).
 *
 * Tabs
 *   Promoters    one row per promoter: Telegram ID, name shown in Telegram, first and last seen
 *   Engagements  one row per tap: +1, or -1 when a promoter takes one back
 *   Sales        one row per item: +1, or -1 when a promoter removes it in the Basket
 *   Summary      live totals (formulas), per day and per promoter, and per product
 *
 * Nothing here stores customer details. The free-text "Other" answer is the only typed field.
 */

var TZ = 'Asia/Singapore';
var SOURCES = {
  social: 'Social media', mall: 'Mall signs, screens or banners', email: 'Email', telegram: 'Telegram',
  influencer: 'An influencer', friend: 'Friend or family', walked: 'Just walked past', other: 'Other'
};
var BRANDS = ['Bowers & Wilkins', 'Marshall', 'Sonos'];
var TABS = {
  Promoters: ['Telegram ID', 'Name', 'Username', 'First seen', 'Last seen'],
  Engagements: ['Time', 'Date', 'Telegram ID', 'Promoter', 'Change', 'Came from', 'Other (typed)', 'Event ID'],
  Sales: ['Time', 'Date', 'Telegram ID', 'Promoter', 'Change', 'Brand', 'Product', 'Colour', 'Batch ID', 'Event ID']
};

// ---------------------------------------------------------------- web app

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = handle_(req);
  } catch (err) {
    console.error(err && err.stack || err);
    out = { ok: false, error: 'server' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, app: 'Landmark Orchard Pop-Up counter' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN');
  if (!token) return { ok: false, error: 'not_configured' };

  var user = verifyInitData_(String(req.initData || ''), token);
  if (!user) return { ok: false, error: 'not_verified' };
  if (!isMember_(user.id, token, props.getProperty('GROUP_ID'))) return { ok: false, error: 'not_member' };

  var who = { id: String(user.id), name: tgName_(user), username: user.username || '' };
  if (req.action === 'init') { touchPromoter_(who); return today_(who); }
  if (req.action === 'sync') { applyEvents_(who, req.events); return today_(who); }
  return { ok: false, error: 'bad_action' };
}

// ---------------------------------------------------------------- Telegram checks

/** Telegram signs the Mini App's launch data with the bot token. Returns the user, or null. */
function verifyInitData_(initData, token) {
  if (!initData) return null;
  var pairs = {}, hash = '';
  initData.split('&').forEach(function (kv) {
    var i = kv.indexOf('='); if (i < 0) return;
    var k = decodeURIComponent(kv.slice(0, i)), v = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, '%20'));
    if (k === 'hash') hash = v; else pairs[k] = v;
  });
  if (!hash) return null;
  var check = Object.keys(pairs).sort().map(function (k) { return k + '=' + pairs[k]; }).join('\n');
  var secret = Utilities.computeHmacSha256Signature(Utilities.newBlob(token).getBytes(), Utilities.newBlob('WebAppData').getBytes());
  var sig = Utilities.computeHmacSha256Signature(Utilities.newBlob(check).getBytes(), secret);
  var hex = sig.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  if (hex !== hash) return null;
  var age = Date.now() / 1000 - Number(pairs.auth_date || 0);
  if (!(age < 86400)) return null;                               // launch data older than a day: open the app again
  try { return JSON.parse(pairs.user); } catch (e) { return null; }
}

/** Only members of the promoter group get in. Checked with Telegram, remembered for 10 minutes. */
function isMember_(userId, token, groupId) {
  if (!groupId) return false;
  var cache = CacheService.getScriptCache(), key = 'mem:' + userId;
  var hit = cache.get(key); if (hit) return hit === '1';
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getChatMember?chat_id=' + encodeURIComponent(groupId) + '&user_id=' + encodeURIComponent(userId), { muteHttpExceptions: true });
  var ok = false;
  try {
    var j = JSON.parse(res.getContentText());
    var st = j.ok && j.result && j.result.status;
    ok = st === 'creator' || st === 'administrator' || st === 'member' || (st === 'restricted' && j.result.is_member === true);
  } catch (e) { ok = false; }
  cache.put(key, ok ? '1' : '0', ok ? 600 : 60);
  return ok;
}

function tgName_(u) { return clean_([u.first_name, u.last_name].filter(Boolean).join(' '), 60) || ('Promoter ' + u.id); }

// ---------------------------------------------------------------- writing

/** events: [{ id, kind: 'eng'|'sale', delta: 1|-1, source, note, product, colour, batch }] */
function applyEvents_(who, events) {
  if (!Array.isArray(events) || !events.length) return;
  events = events.slice(0, 200);
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    var now = new Date(), time = Utilities.formatDate(now, TZ, 'HH:mm:ss'), date = sgDate_();
    var seen = recentIds_();
    var mine = mineToday_(who.id, date);                         // current totals, so a -1 never goes below zero
    var engRows = [], saleRows = [];
    events.forEach(function (ev) {
      var id = clean_(ev && ev.id, 64);
      if (!id || seen[id]) return;                               // already saved (the app may send a tap twice)
      var d = Number(ev.delta) === -1 ? -1 : 1;
      if (ev.kind === 'eng') {
        var src = SOURCES[ev.source] ? ev.source : null; if (!src) return;
        if (d < 0 && !((mine.sources[src] || 0) > 0)) return;
        mine.sources[src] = (mine.sources[src] || 0) + d;
        engRows.push([time, date, who.id, who.name, d, SOURCES[src], src === 'other' ? clean_(ev.note, 80) : '', id]);
      } else if (ev.kind === 'sale') {
        var product = clean_(ev.product, 80), colour = clean_(ev.colour, 40);
        var brand = brandOf_(product); if (!brand) return;
        var key = product + '|' + colour;
        if (d < 0 && !((mine.sold[key] || 0) > 0)) return;
        mine.sold[key] = (mine.sold[key] || 0) + d;
        saleRows.push([time, date, who.id, who.name, d, brand, product, colour, clean_(ev.batch, 64), id]);
      } else return;
      seen[id] = true;
    });
    append_('Engagements', engRows); append_('Sales', saleRows);
    rememberIds_(engRows.map(function (r) { return r[7]; }).concat(saleRows.map(function (r) { return r[9]; })));
  } finally { lock.releaseLock(); }
}

function append_(tab, rows) {
  if (!rows.length) return;
  var sh = sheet_(tab);
  var at = sh.getLastRow() + 1, need = at + rows.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 500);   // the tab is full: add room for the next 500 rows
  sh.getRange(at, 1, rows.length, rows[0].length).setValues(rows);
}

/** Event IDs saved recently: from the cache, else from the last rows of each tab. */
function recentIds_() {
  var seen = {}, c = CacheService.getScriptCache().get('ids');
  if (c) JSON.parse(c).forEach(function (x) { seen[x] = true; });
  [['Engagements', 8], ['Sales', 10]].forEach(function (t) {
    var sh = sheet_(t[0]), last = sh.getLastRow(); if (last < 2) return;
    var from = Math.max(2, last - 1500);
    sh.getRange(from, t[1], last - from + 1, 1).getValues().forEach(function (r) { if (r[0]) seen[r[0]] = true; });
  });
  return seen;
}
function rememberIds_(ids) {
  if (!ids.length) return;
  var cache = CacheService.getScriptCache(), c = cache.get('ids'), list = c ? JSON.parse(c) : [];
  list = list.concat(ids).slice(-800);
  cache.put('ids', JSON.stringify(list), 21600);
}

function touchPromoter_(who) {
  var sh = sheet_('Promoters'), last = sh.getLastRow(), now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  var ids = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === who.id) { sh.getRange(i + 2, 2, 1, 4).setValues([[who.name, who.username, sh.getRange(i + 2, 4).getValue(), now]]); return; }
  }
  sh.appendRow([who.id, who.name, who.username, now, now]);
}

// ---------------------------------------------------------------- reading

/** This promoter's totals for today, sent back to the app after every sync. */
function today_(who) {
  var date = sgDate_(), m = mineToday_(who.id, date);
  var eng = 0; Object.keys(m.sources).forEach(function (k) { eng += m.sources[k]; });
  var sold = [], sales = 0;
  m.order.forEach(function (k) {                                 // most recent first
    var n = m.sold[k]; if (n > 0) { var p = k.split('|'); sold.push({ product: p[0], colour: p[1], n: n }); sales += n; }
  });
  return { ok: true, date: date, name: who.name, counts: { eng: eng, sales: sales }, sources: m.sources, sold: sold,
    totals: m.totals, hoursMin: null };                          // hours: to come from the promoter schedule (not linked yet)
}

/** Today's numbers for one promoter, plus their totals for the whole pop-up (for the Profile tab). */
function mineToday_(id, date) {
  var sources = {}, sold = {}, last = {}, totals = { eng: 0, sales: 0 };
  rows_('Engagements').forEach(function (r) {
    if (String(r[2]) !== id) return;
    totals.eng += Number(r[4] || 0);
    if (day_(r[1]) !== date) return;
    var k = keyOfSource_(r[5]); if (k) sources[k] = (sources[k] || 0) + Number(r[4] || 0);
  });
  rows_('Sales').forEach(function (r, i) {
    if (String(r[2]) !== id) return;
    totals.sales += Number(r[4] || 0);
    if (day_(r[1]) !== date) return;
    var k = r[6] + '|' + r[7]; sold[k] = (sold[k] || 0) + Number(r[4] || 0);
    if (Number(r[4]) > 0) last[k] = i;
  });
  var order = Object.keys(sold).sort(function (a, b) { return (last[b] || 0) - (last[a] || 0); });
  return { sources: sources, sold: sold, order: order, totals: totals };
}

function rows_(tab) {
  var sh = sheet_(tab), last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, 1, last - 1, TABS[tab].length).getValues();
}

// ---------------------------------------------------------------- helpers

function sgDate_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
/** Dates are stored as plain text; if someone retypes one and Sheets turns it into a date, read it back the same way. */
function day_(v) { return Object.prototype.toString.call(v) === '[object Date]' ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v); }
function keyOfSource_(label) { for (var k in SOURCES) if (SOURCES[k] === label) return k; return null; }
function brandOf_(product) { for (var i = 0; i < BRANDS.length; i++) if (product.indexOf(BRANDS[i] + ' ') === 0) return BRANDS[i]; return null; }
/** Trim, cap the length, and stop text that starts with = + - @ from running as a sheet formula. */
function clean_(v, max) {
  var s = String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(name);
  if (!sh) { setup(); sh = ss.getSheetByName(name); }
  return sh;
}

// ---------------------------------------------------------------- one-time setup

/** Creates the tabs and the Summary. Run once from the editor; running again changes nothing that exists. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
      sh.getRange('A:C').setNumberFormat('@');                    // time, date and Telegram ID stay as typed text
    }
  });
  if (!ss.getSheetByName('Summary')) {
    var s = ss.insertSheet('Summary');
    s.getRange('A1').setValue('Per day and promoter').setFontWeight('bold');
    s.getRange('A2').setFormula("=IFERROR(QUERY(ARRAYFORMULA({Engagements!B2:B,Engagements!D2:D,Engagements!E2:E*1,Engagements!E2:E*0;Sales!B2:B,Sales!D2:D,Sales!E2:E*0,Sales!E2:E*1}),\"select Col1, Col2, sum(Col3), sum(Col4) where Col1 <> '' group by Col1, Col2 order by Col1 desc label Col1 'Date', Col2 'Promoter', sum(Col3) 'Engagements', sum(Col4) 'Sales'\",0),\"No taps yet\")");
    s.getRange('G1').setValue('Came from (all days)').setFontWeight('bold');
    s.getRange('G2').setFormula("=IFERROR(QUERY(Engagements!A:H,\"select F, sum(E) where F <> '' group by F order by sum(E) desc label F 'Came from', sum(E) 'Engagements'\",1),\"No taps yet\")");
    s.getRange('J1').setValue('Products sold (all days)').setFontWeight('bold');
    s.getRange('J2').setFormula("=IFERROR(QUERY(Sales!A:J,\"select F, G, H, sum(E) where G <> '' group by F, G, H order by sum(E) desc label F 'Brand', G 'Product', H 'Colour', sum(E) 'Sold'\",1),\"No sales yet\")");
    s.setFrozenRows(1);
  }
  var blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1 && blank.getLastRow() === 0) ss.deleteSheet(blank);
}
