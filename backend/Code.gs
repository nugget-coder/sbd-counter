/**
 * Landmark Orchard Pop-Up counter: backend for the Telegram Mini App.
 * Lives in the Google Sheet "Landmark Pop-up Data" (Extensions > Apps Script).
 *
 * One-time setup
 *   1. Project Settings > Script Properties, add:
 *        BOT_TOKEN  the bot's token from @BotFather (never paste it into this file)
 *        GROUP_ID   the promoter Telegram group's chat id, e.g. -1001234567890
 *        ADMINS     optional: Telegram IDs (comma-separated) who may view the app as any promoter, read-only
 *   2. Choose doGet in the function menu and press Run once, so Google asks you to allow access.
 *      (The tabs below already exist. setup() only rebuilds any that go missing; it never deletes data.)
 *   3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *      ("Anyone" only lets the app reach the script. Every request is still checked:
 *       it must be signed by Telegram for this bot, from a member of the promoter group.)
 *      Copy the /exec URL into the app's config.js (API_URL).
 *
 * Tabs
 *   Promoters    one row per promoter: Telegram ID, name shown in Telegram, first and last seen,
 *                and the name and emoji they chose when they first opened the app
 *   Engagements  one row per tap: +1, or -1 when a promoter takes one back. The last four columns are the
 *                stations the visitor went to (1 when ticked; on a -1 row, -1 under the same stations it cancels)
 *   Sales        one row per item: +1, or -1 when a promoter removes it in the Basket
 *   Summary      live totals (formulas), per day and per promoter, and per product
 *   Prices       the pop-up price list, typed in by the team: Brand, Category, Product, RRP, Pop-up price,
 *                Voucher, Final price. A blank Final price means no pop-up offer. The app's Prices tab shows it to
 *                signed-in promoters only (prices are never in the app's own code, which is public).
 *
 * Sales list in the group
 *   Each time the items sold change, the bot posts today's list to the promoter group, one line per item with
 *   the seller's emoji ("1. Arc Ultra White 🔥"), and deletes its previous list, so the newest list is always
 *   the last message. Item names and colours only: no prices, no customer details.
 *
 * Nothing here stores customer details. The free-text "Other" answer and the promoter's chosen name are the only typed fields.
 */

var TZ = 'Asia/Singapore';
var SOURCES = {
  social: 'Social media', mall: 'Mall signs, screens or banners', email: 'Email', telegram: 'Telegram',
  influencer: 'An influencer', friend: 'Friend or family', walked: 'Just walked past', other: 'Other'
};
var BRANDS = ['Bowers & Wilkins', 'Marshall', 'Sonos'];
// The four stations, in the order of the columns on Engagements (I to L)
var STATIONS = [['gifts', 'Station 1: Christmas Gifts'], ['sonos', 'Station 2: Sonos'],
  ['mailroom', "Station 3: Santa's Mail Room"], ['mb', 'Station 4: Marshall / Bowers & Wilkins']];
var EVENT_START = '2026-12-12', EVENT_DAYS = 16;               // 12 to 27 Dec: "Day 1" to "Day 16" in the group list
var TABS = {
  Promoters: ['Telegram ID', 'Name', 'Username', 'First seen', 'Last seen', 'Name in app', 'Emoji'],
  Engagements: ['Time', 'Date', 'Telegram ID', 'Promoter', 'Change', 'Came from', 'Other (typed)', 'Event ID'].concat(STATIONS.map(function (x) { return x[1]; })),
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
  if (req.action === 'prices') return { ok: true, prices: prices_() };

  var who = { id: String(user.id), tgName: tgName_(user), username: user.username || '' };
  var team = promoters_();
  who.profile = team.byId[who.id] || null;
  who.name = who.profile ? who.profile.name : who.tgName;      // the name they chose, else their Telegram name
  var admin = isAdmin_(props, who.id);
  if (req.action === 'init') {
    touchPromoter_(who);
    var out = today_(who, team);
    if (admin) { out.admin = true; out.team = teamList_(); }
    return out;
  }
  if (req.action === 'viewas') {                                  // an admin sees one promoter's app, read-only
    if (!admin) return { ok: false, error: 'not_admin' };
    var id = String(req.id || ''), p = teamList_().filter(function (x) { return x.id === id; })[0];
    if (!p) return { ok: false, error: 'not_found' };
    var v = today_({ id: id, name: p.name, profile: team.byId[id] || null }, team);
    delete v.taken; v.emoji = p.emoji;
    return v;
  }
  if (req.action === 'sync') {
    if (applyEvents_(who, req.events)) postSalesList_(token, props);
    return today_(who, team);
  }
  if (req.action === 'profile') {
    var res = saveProfile_(who, req.name, req.emoji);
    if (!res.ok) return { ok: false, error: res.error, taken: takenBy_(promoters_(), who.id) };
    who.profile = res.profile; who.name = res.profile.name;
    postSalesList_(token, props, true);                           // a new emoji shows on their earlier lines too
    return today_(who, promoters_());
  }
  return { ok: false, error: 'bad_action' };
}

// ---------------------------------------------------------------- admins

/** ADMINS in Script Properties: Telegram IDs, comma- or space-separated. */
function isAdmin_(props, id) {
  return String(props.getProperty('ADMINS') || '').split(/[\s,]+/).filter(Boolean).indexOf(String(id)) >= 0;
}
/** Everyone who has opened the app: id, the name they chose (else their Telegram name), emoji. A to Z. */
function teamList_() {
  return rows_('Promoters').filter(function (r) { return String(r[0]) !== ''; }).map(function (r) {
    return { id: String(r[0]), name: String(r[5] || r[1] || '').replace(/^'/, ''), emoji: String(r[6] || '') };
  }).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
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

/** events: [{ id, kind: 'eng'|'sale', delta: 1|-1, source, note, stations, restore, product, colour, batch }]
 *  stations: the station keys ticked for a +1. A -1 takes the stations of that promoter's latest engagement from the
 *  same source; a +1 with restore (the Undo after a -1) puts back the stations that -1 took. 
 *  Returns true when the items sold changed (so the group list needs posting again). */
function applyEvents_(who, events) {
  if (!Array.isArray(events) || !events.length) return false;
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
        var st, live = mine.live[src] || (mine.live[src] = []);
        if (d > 0) { st = ev.restore ? (mine.lastOff[src] || []) : stationKeys_(ev.stations); live.push(st); }
        else { st = live.pop() || []; mine.lastOff[src] = st; }
        engRows.push([time, date, who.id, who.name, d, SOURCES[src], src === 'other' ? clean_(ev.note, 80) : '', id]
          .concat(STATIONS.map(function (x) { return st.indexOf(x[0]) >= 0 ? d : ''; })));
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
    return saleRows.length > 0;
  } finally { lock.releaseLock(); }
}

/** The station keys the app sent, cleaned: known keys only, each once. */
function stationKeys_(list) {
  if (!Array.isArray(list)) return [];
  return STATIONS.map(function (x) { return x[0]; }).filter(function (k) { return list.indexOf(k) >= 0; });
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

/** Adds the promoter on first sign-in, else updates their Telegram name and "last seen". Returns their row number. */
function touchPromoter_(who) {
  var sh = sheet_('Promoters'), last = sh.getLastRow(), now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  var ids = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === who.id) { sh.getRange(i + 2, 2, 1, 4).setValues([[who.tgName, who.username, sh.getRange(i + 2, 4).getValue(), now]]); return i + 2; }
  }
  sh.appendRow([who.id, who.tgName, who.username, now, now, '', '']);
  return sh.getLastRow();
}

/** Everyone's chosen name and emoji, by Telegram ID. */
function promoters_() {
  var byId = {};
  rows_('Promoters').forEach(function (r) {
    var name = String(r[5] || '').replace(/^'/, ''), emoji = String(r[6] || '');
    if (r[0] !== '' && emoji) byId[String(r[0])] = { name: name, emoji: emoji };
  });
  return { byId: byId };
}
function takenBy_(team, exceptId) {
  return Object.keys(team.byId).filter(function (id) { return id !== exceptId; }).map(function (id) { return team.byId[id].emoji; });
}

/**
 * One emoji, typed by the promoter: emoji characters only (skin tones, flags, keycaps and joined emojis like 👩‍🍳
 * are fine), no letters, numbers or symbols, at most 16 characters long.
 */
function isEmoji_(e) {
  if (!e || e.length > 16) return false;
  if (!/^(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\u20E3#*0-9])+$/u.test(e)) return false;
  return /\p{Emoji_Presentation}|\uFE0F|\p{Regional_Indicator}{2}/u.test(e);   // drawn as an emoji, not as text like © or ™
}
/** ❤ and ❤️ are the same emoji to a person: compare without the "show as emoji" marker. */
function sameEmoji_(a, b) { return String(a).replace(/\uFE0F/g, '') === String(b).replace(/\uFE0F/g, ''); }

/** The two questions after Get Started: the name to show and an emoji nobody else has. */
function saveProfile_(who, name, emoji) {
  name = clean_(name, 24); emoji = String(emoji || '').trim();
  if (!name) return { ok: false, error: 'bad_name' };
  if (!isEmoji_(emoji)) return { ok: false, error: 'bad_emoji' };
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    if (takenBy_(promoters_(), who.id).some(function (t) { return sameEmoji_(t, emoji); })) return { ok: false, error: 'emoji_taken' };
    ensurePromoterCols_();
    var row = touchPromoter_(who);
    sheet_('Promoters').getRange(row, 6, 1, 2).setValues([[name, emoji]]);
    return { ok: true, profile: { name: name.replace(/^'/, ''), emoji: emoji } };
  } finally { lock.releaseLock(); }
}
/** Sheets made before the name/emoji questions have 5 headings on Promoters: add the 2 new ones. */
function ensurePromoterCols_() {
  var sh = sheet_('Promoters'), h = sh.getRange(1, 6, 1, 2).getValues()[0];
  if (!h[0] || !h[1]) sh.getRange(1, 6, 1, 2).setValues([[TABS.Promoters[5], TABS.Promoters[6]]]).setFontWeight('bold');
}

// ---------------------------------------------------------------- the sales list in the group

/** Today's items sold by everyone, oldest first. A -1 takes away that promoter's latest matching item. */
function salesListToday_(date) {
  var items = [];
  rows_('Sales').forEach(function (r) {
    if (day_(r[1]) !== date) return;
    var id = String(r[2]), product = String(r[6]), colour = String(r[7]);
    if (Number(r[4]) > 0) { items.push({ id: id, product: product, colour: colour }); return; }
    for (var i = items.length - 1; i >= 0; i--) {
      if (items[i].id === id && items[i].product === product && items[i].colour === colour) { items.splice(i, 1); return; }
    }
  });
  return items;
}

/** The message text: a heading, then "1. Arc Ultra White 🔥" per item. Long days are split into several messages. */
function salesListText_(date, items, team) {
  var p = date.split('-').map(Number), when = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  var s = EVENT_START.split('-').map(Number), n = Math.round((when - Date.UTC(s[0], s[1] - 1, s[2])) / 86400000) + 1;
  var label = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][when.getUTCDay()] + ' ' + p[2] + ' ' +
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p[1] - 1];
  var head = '🎄 LANDMARK ORCHARD POP-UP' + (n >= 1 && n <= EVENT_DAYS ? ' · DAY ' + n : '') + '\n' +
    '🛍️ ' + items.length + (items.length === 1 ? ' item' : ' items') + ' sold · ' + label;
  var lines = items.map(function (it, i) {
    var who = team.byId[it.id];
    return (i + 1) + '. ' + [shortName_(it.product), it.colour].filter(Boolean).join(' ') + ' ' + (who ? who.emoji : '🙂');
  });
  var parts = [head + '\n'], cur = 0;
  lines.forEach(function (l) {
    if ((parts[cur] + '\n' + l).length > 3900) { parts.push(''); cur++; }
    parts[cur] += (parts[cur] ? '\n' : '') + l;
  });
  return parts;
}
function shortName_(product) {
  for (var i = 0; i < BRANDS.length; i++) if (product.indexOf(BRANDS[i] + ' ') === 0) return product.slice(BRANDS[i].length + 1);
  return product;
}

/**
 * Posts today's list to the group and deletes the bot's previous list of today, so the latest list is the last
 * message in the chat. Earlier days' lists stay. If Telegram is unreachable, the next sale posts it again.
 * onlyIfPosted: re-post only when there is already a list today (used after someone changes their emoji).
 */
function postSalesList_(token, props, onlyIfPosted) {
  var group = props.getProperty('GROUP_ID'); if (!group) return;
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    var date = sgDate_(), prev = {};
    try { prev = JSON.parse(props.getProperty('LIST_MSG') || '{}'); } catch (e) { prev = {}; }
    var old = prev.date === date && Array.isArray(prev.ids) ? prev.ids : [];
    if (onlyIfPosted && !old.length) return;
    var items = salesListToday_(date), ids = [];
    if (items.length) {
      var parts = salesListText_(date, items, promoters_());
      for (var i = 0; i < parts.length; i++) {
        var r = tgCall_(token, 'sendMessage', { chat_id: group, text: parts[i] });
        if (!(r && r.ok)) { console.error('sales list not posted: ' + (r && r.description)); return; }   // keep the old list
        ids.push(r.result.message_id);
      }
    }
    props.setProperty('LIST_MSG', JSON.stringify({ date: date, ids: ids }));
    if (old.length) UrlFetchApp.fetchAll(old.map(function (m) {
      return tgReq_(token, 'deleteMessage', { chat_id: group, message_id: m });
    }));
  } catch (err) {
    console.error(err && err.stack || err);                       // never lose a sale because the list failed
  } finally { lock.releaseLock(); }
}
function tgReq_(token, method, body) {
  return { url: 'https://api.telegram.org/bot' + token + '/' + method, method: 'post', contentType: 'application/json',
    payload: JSON.stringify(body), muteHttpExceptions: true };
}
function tgCall_(token, method, body) {
  var q = tgReq_(token, method, body), url = q.url; delete q.url;
  try { return JSON.parse(UrlFetchApp.fetch(url, q).getContentText()); } catch (e) { return null; }
}

// ---------------------------------------------------------------- reading

/** The Prices tab as rows of [brand, category, product, RRP, pop-up price, voucher, final]; numbers or null. */
function prices_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Prices');
  if (!sh || sh.getLastRow() < 2) return [];
  var num = function (v) {
    if (v === '' || v == null) return null;
    var n = Number(String(v).replace(/[$,\s]/g, '')); return isFinite(n) ? n : null;
  };
  return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues()
    .filter(function (r) { return String(r[0]).trim() && String(r[2]).trim(); })
    .map(function (r) { return [String(r[0]).trim(), String(r[1]).trim(), String(r[2]).trim(), num(r[3]), num(r[4]), num(r[5]), num(r[6])]; });
}

/** This promoter's totals for today, sent back to the app after every sync. */
function today_(who, team) {
  var date = sgDate_(), m = mineToday_(who.id, date);
  var eng = 0; Object.keys(m.sources).forEach(function (k) { eng += m.sources[k]; });
  var sold = [], sales = 0;
  m.order.forEach(function (k) {                                 // most recent first
    var n = m.sold[k]; if (n > 0) { var p = k.split('|'); sold.push({ product: p[0], colour: p[1], n: n }); sales += n; }
  });
  return { ok: true, date: date, name: who.name, counts: { eng: eng, sales: sales }, sources: m.sources, sold: sold,
    totals: m.totals, hoursMin: null,
    profile: who.profile, taken: takenBy_(team, who.id) };                          // hours: to come from the promoter schedule (not linked yet)
}

/** Today's numbers for one promoter, plus their totals for the whole pop-up (for the Profile tab). */
function mineToday_(id, date) {
  var sources = {}, sold = {}, last = {}, totals = { eng: 0, sales: 0 };
  var live = {}, lastOff = {};                                   // per source: stations of each engagement still counted, newest last
  rows_('Engagements').forEach(function (r) {
    if (String(r[2]) !== id) return;
    totals.eng += Number(r[4] || 0);
    if (day_(r[1]) !== date) return;
    var k = keyOfSource_(r[5]); if (!k) return;
    var d = Number(r[4] || 0); sources[k] = (sources[k] || 0) + d;
    var st = STATIONS.filter(function (x, i) { return r[8 + i] !== '' && r[8 + i] != null; }).map(function (x) { return x[0]; });
    var stack = live[k] || (live[k] = []);
    if (d > 0) stack.push(st); else if (d < 0) { stack.pop(); lastOff[k] = st; }
  });
  rows_('Sales').forEach(function (r, i) {
    if (String(r[2]) !== id) return;
    totals.sales += Number(r[4] || 0);
    if (day_(r[1]) !== date) return;
    var k = r[6] + '|' + r[7]; sold[k] = (sold[k] || 0) + Number(r[4] || 0);
    if (Number(r[4]) > 0) last[k] = i;
  });
  var order = Object.keys(sold).sort(function (a, b) { return (last[b] || 0) - (last[a] || 0); });
  return { sources: sources, sold: sold, order: order, totals: totals, live: live, lastOff: lastOff };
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
  if (name === 'Engagements') ensureStationCols_(sh);
  return sh;
}
/** Sheets made before the stations question have 8 columns on Engagements: add the 4 station columns (I to L). */
var stationColsOk_ = false;                                     // checked once per request
function ensureStationCols_(sh) {
  if (stationColsOk_) return; stationColsOk_ = true;
  var want = TABS.Engagements.length, have = sh.getMaxColumns();
  if (have < want) sh.insertColumnsAfter(have, want - have);
  var h = sh.getRange(1, 9, 1, STATIONS.length).getValues()[0];
  if (h.some(function (x, i) { return x !== STATIONS[i][1]; }))
    sh.getRange(1, 9, 1, STATIONS.length).setValues([STATIONS.map(function (x) { return x[1]; })]).setFontWeight('bold');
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
  ensurePromoterCols_();
  var blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1 && blank.getLastRow() === 0) ss.deleteSheet(blank);
}

// ---------------------------------------------------------------- one-off announcement

/**
 * Posts one message from the bot to the promoter group, with a button that opens Robert.
 * Run it by hand from the editor (choose announceApp in the function menu, press Run). It posts each time you run it.
 */
function announceApp() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN'), group = props.getProperty('GROUP_ID');
  if (!token || !group) throw new Error('Add BOT_TOKEN and GROUP_ID in Project Settings > Script Properties first.');
  var text = '🎄 The Landmark Orchard pop-up counter is live!\n\n' +
    'Use it to log every engagement and sale:\n' +
    '1. Tap "Open the counter" below, or open a chat with @sbd_robert_bot\n' +
    '2. Tap the app button to open it\n' +
    '3. The first time, enter your name and pick an emoji\n\n' +
    'Every sale you add shows up in this group with your emoji. 🛍️';
  var r = tgCall_(token, 'sendMessage', { chat_id: group, text: text,
    reply_markup: { inline_keyboard: [[{ text: 'Open the counter', url: 'https://t.me/sbd_robert_bot' }]] } });
  if (!(r && r.ok)) throw new Error('Telegram said: ' + (r && r.description));
  console.log('Posted to the group.');
}

// ---------------------------------------------------------------- troubleshooting

/**
 * Checks why the sales list might not reach the group, without posting anything.
 * Run it from the editor (choose checkGroup in the function menu, press Run) and read the Execution log.
 */
function checkGroup() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN'), group = props.getProperty('GROUP_ID');
  if (!token) return console.log('❌ BOT_TOKEN is missing from Script Properties.');
  if (!group) return console.log('❌ GROUP_ID is missing from Script Properties.');
  var me = tgCall_(token, 'getMe', {});
  if (!(me && me.ok)) return console.log('❌ The bot token does not work: ' + (me && me.description));
  console.log('Bot: @' + me.result.username);
  var chat = tgCall_(token, 'getChat', { chat_id: group });
  if (!(chat && chat.ok)) return console.log('❌ Telegram cannot find GROUP_ID ' + group + ': ' + (chat && chat.description) +
    (chat && chat.parameters && chat.parameters.migrate_to_chat_id ? '\n   → The group was upgraded. Set GROUP_ID to ' + chat.parameters.migrate_to_chat_id : ''));
  var c = chat.result, perms = c.permissions || {};
  console.log('Group: "' + c.title + '" (' + c.type + (c.is_forum ? ', with topics' : '') + ')');
  var mem = tgCall_(token, 'getChatMember', { chat_id: group, user_id: me.result.id });
  var st = mem && mem.ok ? mem.result : {};
  console.log('Bot in the group: ' + (st.status || 'unknown'));
  var canSend = st.status === 'administrator' || st.status === 'creator' ||
    (st.status === 'restricted' ? st.can_send_messages : (st.status === 'member' && perms.can_send_messages !== false));
  console.log(canSend ? '✅ The bot is allowed to send messages here.'
    : '❌ The bot is NOT allowed to send messages. Make Robert an admin of the group, or let members send messages.');
  var date = sgDate_(), items = salesListToday_(date), last = props.getProperty('LIST_MSG') || '(none yet)';
  console.log('Sales on today\'s list: ' + items.length + ' | last list the bot posted: ' + last);
}

// ---------------------------------------------------------------- invite link for new promoters

/**
 * Makes a link to join the promoter group, and writes it to the Execution log. Run it from the editor
 * (choose makeInviteLink in the function menu, press Run). Robert must be a group admin allowed to invite users.
 * People who tap the link ask to join; a group admin approves each one in Telegram, so a forwarded link lets no one in.
 * The link stops working after the pop-up ends (28 Dec 2026).
 */
function makeInviteLink() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN'), group = props.getProperty('GROUP_ID');
  if (!token || !group) throw new Error('Add BOT_TOKEN and GROUP_ID in Project Settings > Script Properties first.');
  var r = tgCall_(token, 'createChatInviteLink', { chat_id: group, name: 'Landmark promoters (Dec 2026)',
    creates_join_request: true, expire_date: Math.floor(Date.UTC(2026, 11, 27, 16, 0, 0) / 1000) });   // 28 Dec 00:00 Singapore
  if (!(r && r.ok)) throw new Error('Telegram said: ' + (r && r.description) +
    '. Make Robert a group admin with "Invite users via link" switched on.');
  console.log('Send this link to the new promoters. Approve each join request in the group:\n' + r.result.invite_link);
}
