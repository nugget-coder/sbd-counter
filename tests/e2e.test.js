// End-to-end checks: the real app in Chromium, talking over HTTP to the real backend (Code.gs) on an in-memory
// sheet. Telegram is stood in for by a small script that hands the app launch data signed exactly as Telegram signs it.
// Run: node tests/e2e.test.js   (uses the Chromium that Playwright provides)
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require('playwright');
const { makeGas, initData } = require('./gas-harness');
const ROOT = path.join(__dirname, '..');
const CODE = path.join(ROOT, 'backend', 'Code.gs');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };

const ann = { id: 111, first_name: 'Ann', last_name: 'Tan', username: 'ann_t' };
const ben = { id: 333, first_name: 'Ben', username: 'benny', photo_url: 'http://localhost:0/none.jpg' };
const out = { id: 222, first_name: 'Outsider' };

let gas, apiHits = 0, apiMode = 'ok';   // 'ok' | 'down'
function freshSheet() { gas = makeGas(CODE, { members: { 111: 'member', 333: 'member', 555: 'member' } }); gas.ctx.setup(); }
const EMO = { 111: '🔥', 333: '🎀' };   // the emoji each test promoter picks the first time

// app files (like Vercel) and the backend (like Apps Script) on two different ports, so the cross-site request is real
const files = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
});
const api = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => {
    apiHits++;
    if (apiMode === 'down') { res.writeHead(503, { 'Access-Control-Allow-Origin': '*' }); return res.end('down'); }
    const reply = req.method === 'POST' ? gas.call(body) : JSON.parse(gas.ctx.doGet().s);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(reply));
  });
});

let passed = 0; const failed = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + String(e && e.message || e).split('\n').slice(0, 4).join('\n      ')); }
}
const until = async (cond, ms = 6000, what = 'condition') => { const t = Date.now(); while (Date.now() - t < ms) { if (await cond()) return; await new Promise((r) => setTimeout(r, 60)); } throw new Error('timed out waiting for ' + what); };
const rows = (tab) => gas.sheets[tab].rows.slice(1);
const sum = (tab, f = () => true) => rows(tab).filter(f).reduce((a, r) => a + Number(r[4]), 0);

let browser, FILES, API;
// A page as Telegram would open it. user=null: opened outside Telegram.
async function open({ user = ann, apiUrl, width = 390, height = 844, keepStorage = null } = {}) {
  const ctx = keepStorage || await browser.newContext({ viewport: { width, height }, hasTouch: true });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  page.errors = []; page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|cdnjs|telegram\.org|ERR_|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  const data = user ? initData(user) : '';
  await page.route('https://telegram.org/js/telegram-web-app.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `
    window.__tg = { calls: [] };
    const __rec = (n) => (...a) => window.__tg.calls.push(n);
    window.Telegram = { WebApp: { initData: ${JSON.stringify(data)}, initDataUnsafe: ${JSON.stringify(user ? { user } : {})},
      ready: __rec('ready'), expand: __rec('expand'), setHeaderColor: __rec('header'), setBackgroundColor: __rec('bg'), setBottomBarColor: __rec('bottombar'),
      disableVerticalSwipes: __rec('swipes-off'), enableVerticalSwipes: __rec('swipes-on'), onEvent: __rec('onEvent'),
      HapticFeedback: { impactOccurred: __rec('haptic') } } };` }));
  await page.route(FILES + '/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `window.LO_CONFIG = { API_URL: ${JSON.stringify(apiUrl === undefined ? API + '/exec' : apiUrl)} };` }));
  await page.goto(FILES + '/');
  page.ctx = ctx; page.emo = user && EMO[user.id]; return page;
}
/** Get Started; the first time, answer the two questions (keep the name, pick their emoji). */
async function signIn(page) {
  await page.click('#go');
  await page.waitForSelector('#count:not([hidden]), #setup:not([hidden])', { timeout: 6000 });
  if (await page.isVisible('#setup')) { await page.fill('#sEmoji', page.emo); await page.click('#sGo'); await page.waitForSelector('#count:not([hidden])'); }
}
const groupList = () => { const c = gas.tg.chat; return c.length ? c[c.length - 1].text.split('\n').slice(3) : []; };
const num = (page, k) => page.$eval('#n-' + k, (x) => +x.textContent);
const queued = (page) => page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('lo.v1.')); return k ? JSON.parse(localStorage.getItem(k)).queue.length : -1; });
async function tab(page, name) { await page.click(`[data-tab="${name}"]`); await page.waitForSelector(`#v-${name === 'sold' ? 'sold' : name}:not([hidden])`); }
async function pickStations(page, list = ['sonos']) { for (const k of list) await page.click(`#sheetBody [data-stn="${k}"]`); await page.click('#stDone'); }
async function pickEngagement(page, src, stations) { await page.click('[data-add="eng"]'); await page.click(`#sheetBody [data-src="${src}"]`); await pickStations(page, stations); }

(async () => {
  freshSheet();
  await new Promise((r) => files.listen(0, r)); await new Promise((r) => api.listen(0, r));
  FILES = 'http://localhost:' + files.address().port; API = 'http://localhost:' + api.address().port;
  browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });

  console.log('Smoke');
  await check('every file the app needs is there (no 404s)', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"#:]+?)"/g)].map((m) => m[1]).filter((u) => !u.startsWith('http') && !u.includes('$'));
    ['thumbs.json'].forEach((x) => refs.push(x));
    for (const u of new Set(refs)) assert.ok(fs.existsSync(path.join(ROOT, u)), 'missing ' + u);
    assert.ok(refs.length >= 3, 'only found: ' + refs.join(', '));
  });
  await check('page loads with no script errors; welcome screen and Get Started showing', async () => {
    const p = await open(); await p.waitForTimeout(400);
    assert.ok(await p.isVisible('#welcome')); assert.ok(await p.isEnabled('#go')); assert.ok(await p.isHidden('#count'));
    assert.deepStrictEqual(p.errors, []);
    const calls = await p.evaluate(() => window.__tg.calls);
    ['ready', 'expand', 'header'].forEach((c) => assert.ok(calls.includes(c), 'Telegram ' + c + ' not called'));
    await p.ctx.close();
  });
  await check('no duplicate element IDs', async () => {
    const p = await open(); const d = await p.evaluate(() => { const s = {}, dup = []; document.querySelectorAll('[id]').forEach((e) => { if (s[e.id]) dup.push(e.id); s[e.id] = 1; }); return dup; });
    assert.deepStrictEqual(d, []); await p.ctx.close();
  });
  await check('the app\'s own script also passes a strict syntax check', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const js = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
    new (require('vm').Script)(js);
  });

  console.log('Sign-in and access');
  await check('not connected yet (no /exec URL): clear message, stays on welcome', async () => {
    const p = await open({ apiUrl: 'PASTE_THE_EXEC_URL_HERE' }); await p.click('#go');
    await p.waitForSelector('#werr:not([hidden])'); assert.match(await p.textContent('#werr'), /isn’t connected/);
    assert.ok(await p.isHidden('#count')); await p.ctx.close();
  });
  await check('opened in a normal browser, not Telegram: refused with a message', async () => {
    const p = await open({ user: null }); await p.click('#go');
    await p.waitForSelector('#werr:not([hidden])'); assert.match(await p.textContent('#werr'), /from the promoter group/); await p.ctx.close();
  });
  await check('someone outside the promoter group: refused with a message', async () => {
    const p = await open({ user: out }); await p.click('#go');
    await p.waitForSelector('#werr:not([hidden])'); assert.match(await p.textContent('#werr'), /only for the Landmark Orchard promoter group/);
    assert.ok(await p.isHidden('#count')); assert.strictEqual(rows('Promoters').length, 0); await p.ctx.close();
  });
  await check('backend down: "can\'t connect" message, and Get Started works again after', async () => {
    apiMode = 'down'; const p = await open(); await p.click('#go');
    await p.waitForSelector('#werr:not([hidden])'); assert.match(await p.textContent('#werr'), /Can’t connect/);
    apiMode = 'ok'; await signIn(p); await p.ctx.close();
  });
  await check('until the new backend is pasted in, the app still lets promoters straight in (no questions)', async () => {
    const p = await open({ user: { id: 555, first_name: 'Cy' } });
    await p.route(API + '/exec', async (route) => {           // answers the way the previous Code.gs did
      const res = await route.fetch(), j = await res.json(); delete j.taken; delete j.profile;
      return route.fulfill({ response: res, body: JSON.stringify(j) });
    });
    await p.click('#go'); await p.waitForSelector('#count:not([hidden])'); assert.ok(await p.isHidden('#setup'));
    assert.deepStrictEqual(p.errors, []); await p.ctx.close();
  });
  freshSheet();
  gas.call({ action: 'profile', initData: initData({ id: 555, first_name: 'Cy' }), name: 'Cy', emoji: '🐝' });   // someone already set up
  let A;
  console.log('Name and emoji (first time only)');
  await check('after Get Started, a first-timer gets the two questions; name filled in from Telegram', async () => {
    A = await open(); await A.click('#go'); await A.waitForSelector('#setup:not([hidden])');
    assert.ok(await A.isHidden('#count')); assert.ok(await A.isHidden('#welcome'));
    assert.strictEqual(await A.inputValue('#sName'), 'Ann');
    assert.strictEqual(await A.inputValue('#sEmoji'), '');
    assert.strictEqual(await A.textContent('#sPrev'), '1. Arc Ultra White', 'no "…" before an emoji is typed');
    assert.ok(await A.isDisabled('#sGo'), 'Let\'s go should wait for an emoji');
  });
  await check('no list of taken emojis on screen (kept short)', async () => { assert.strictEqual(await A.$('#sTaken'), null); assert.ok(!(await A.textContent('#setup')).includes('🐝')); });
  await check('letters or numbers are refused with a hint', async () => {
    await A.fill('#sEmoji', 'ok'); assert.strictEqual(await A.inputValue('#sEmoji'), ''); assert.match(await A.textContent('#sHint'), /Emoji only/); assert.ok(await A.isDisabled('#sGo'));
    await A.fill('#sEmoji', '=1+1'); assert.strictEqual(await A.inputValue('#sEmoji'), '');
  });
  await check('typing a taken emoji: told it is taken, Let\'s go stays off', async () => {
    await A.fill('#sEmoji', '🐝'); assert.match(await A.textContent('#sHint'), /🐝 is taken/); assert.ok(await A.isDisabled('#sGo'));
  });
  await check('typing a second emoji replaces the first (one each)', async () => {
    await A.fill('#sEmoji', '🐝🎄'); assert.strictEqual(await A.inputValue('#sEmoji'), '🎄'); assert.ok(await A.isHidden('#sHint'));
  });
  await check('same beige as the counter screen', async () => {
    assert.strictEqual(await A.$eval('#setup', (x) => getComputedStyle(x).backgroundColor), 'rgb(243, 239, 231)');
  });
  await check('the preview shows how their sales will look in the group', async () => {
    assert.strictEqual(await A.textContent('#sPrev'), '1. Arc Ultra White 🎄'); assert.ok(await A.isEnabled('#sGo'));
  });
  await check('an empty name blocks Let\'s go', async () => {
    await A.fill('#sName', '   '); assert.ok(await A.isDisabled('#sGo')); await A.fill('#sName', 'Ann');
  });
  await check('while the questions are open, Telegram\'s swipe-to-close is off', async () => {
    assert.ok((await A.evaluate(() => window.__tg.calls)).includes('swipes-off'));
  });
  await check('someone grabs the same emoji first: clear message, it fades, pick again', async () => {
    gas.call({ action: 'profile', initData: initData(ben), name: 'Ben', emoji: '🎄' });
    await A.click('#sGo'); await A.waitForSelector('#serr:not([hidden])');
    assert.match(await A.textContent('#serr'), /Someone just took that emoji/);
    assert.strictEqual(await A.inputValue('#sEmoji'), ''); assert.ok(await A.isDisabled('#sGo'));
    await A.fill('#sEmoji', '🎄'); assert.match(await A.textContent('#sHint'), /🎄 is taken/); assert.ok(await A.isDisabled('#sGo'));
    assert.ok(await A.isVisible('#setup'));
    gas.call({ action: 'profile', initData: initData(ben), name: 'Ben', emoji: '🎀' });   // Ben settles on his usual one
  });
  await check('Let\'s go: saved to the Promoters tab, straight into the counter at 0 and 0', async () => {
    await A.fill('#sEmoji', '🔥'); await A.click('#sGo'); await A.waitForSelector('#count:not([hidden])');
    assert.ok(await A.isHidden('#setup'));
    const me = rows('Promoters').find((r) => r[0] === '111'); assert.strictEqual(me[5], 'Ann'); assert.strictEqual(me[6], '🔥');
    assert.strictEqual(await num(A, 'eng'), 0); assert.strictEqual(await num(A, 'sales'), 0);
    const c = await A.evaluate(() => window.__tg.calls.filter((x) => x.startsWith('swipes'))); assert.strictEqual(c[c.length - 1], 'swipes-on');
  });
  await check('promoter recorded once in the Promoters tab, with their Telegram name', async () => {
    assert.ok(await A.isDisabled('[data-undo="eng"]')); assert.ok(await A.isDisabled('[data-undo="sales"]'));
    assert.strictEqual(rows('Promoters').filter((r) => r[0] === '111').length, 1); assert.strictEqual(rows('Promoters').find((r) => r[0] === '111')[1], 'Ann Tan');
  });

  console.log('Engagements');
  await check('+1 with "Mall signs…": tile shows 1, one row in the sheet', async () => {
    await pickEngagement(A, 'mall'); assert.strictEqual(await num(A, 'eng'), 1);
    await until(() => rows('Engagements').length === 1, 6000, 'row');
    const r = rows('Engagements')[0]; assert.strictEqual(r[2], '111'); assert.strictEqual(r[4], 1); assert.strictEqual(r[5], 'Mall signs, screens or banners');
  });
  await check('Undo on the message: tile back to 0, a -1 row saved', async () => {
    await A.click('#toastUndo'); assert.strictEqual(await num(A, 'eng'), 0);
    await until(() => rows('Engagements').length === 2); assert.strictEqual(sum('Engagements'), 0);
  });
  await check('after "how did they hear", it asks which stations: 4 choices; the button says Skip until one is ticked, then Done', async () => {
    await A.click('[data-add="eng"]'); await A.click('#sheetBody [data-src="walked"]');
    assert.strictEqual(await A.textContent('#sheetTitle'), 'Which station did they visit?');
    assert.deepStrictEqual(await A.$$eval('#sheetBody [data-stn] .sl', (l) => l.map((x) => x.textContent)), ['Christmas Gifts', 'Sonos', 'Santa’s Mail Room', 'Marshall / Bowers & Wilkins']);
    assert.strictEqual(await A.textContent('#stDone'), 'Skip');
    await A.click('#sheetBody [data-stn="gifts"]'); assert.strictEqual(await A.textContent('#stDone'), 'Done');
    await A.click('#sheetBody [data-stn="gifts"]'); assert.strictEqual(await A.textContent('#stDone'), 'Skip');   // tap again to untick
    assert.strictEqual(await num(A, 'eng'), 0);                                               // nothing counted yet
  });
  await check('closing at the stations step counts nothing', async () => {
    const before = rows('Engagements').length;
    await A.click('#sheetClose'); assert.ok(await A.isHidden('#sheet')); assert.strictEqual(await num(A, 'eng'), 0);
    await A.waitForTimeout(700); assert.strictEqual(rows('Engagements').length, before);
  });
  await check('Skip (no station visited) still counts the engagement, with no stations', async () => {
    await A.click('[data-add="eng"]'); await A.click('#sheetBody [data-src="telegram"]'); await A.click('#stDone');
    assert.strictEqual(await num(A, 'eng'), 1); assert.strictEqual(await A.textContent('#toastText'), '+1 Telegram');
    await until(() => rows('Engagements').some((r) => r[5] === 'Telegram'));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(rows('Engagements').find((r) => r[5] === 'Telegram').slice(8, 12))), ['', '', '', '']);
    await A.click('#toastUndo'); assert.strictEqual(await num(A, 'eng'), 0);
    await until(() => sum('Engagements', (r) => r[5] === 'Telegram') === 0);
  });
  await check('ticking 3 stations saves 1 under each of them in the sheet', async () => {
    await pickEngagement(A, 'walked', ['gifts', 'mailroom', 'mb']); assert.strictEqual(await num(A, 'eng'), 1);
    assert.match(await A.textContent('#toastText'), /3 stations/);
    await until(() => rows('Engagements').some((r) => r[5] === 'Just walked past'));
    const r = rows('Engagements').find((x) => x[5] === 'Just walked past');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.slice(8, 12))), [1, '', 1, 1]);
  });
  await check('taking it back with − cancels the same 3 stations; Undo puts them back', async () => {
    await A.click('[data-undo="eng"]'); await A.click('#sheetBody [data-src="walked"]'); assert.strictEqual(await num(A, 'eng'), 0);
    await A.click('#toastUndo'); assert.strictEqual(await num(A, 'eng'), 1);
    await until(() => rows('Engagements').filter((r) => r[5] === 'Just walked past').length === 3);
    const w = rows('Engagements').filter((r) => r[5] === 'Just walked past').map((r) => JSON.parse(JSON.stringify(r.slice(8, 12))));
    assert.deepStrictEqual(w, [[1, '', 1, 1], [-1, '', -1, -1], [1, '', 1, 1]]);
    await A.click('[data-undo="eng"]'); await A.click('#sheetBody [data-src="walked"]');   // leave it at 0 for the next checks
    await until(() => sum('Engagements', (r) => r[5] === 'Just walked past') === 0);
  });
  await check('"Other" asks what it was and saves the typed answer', async () => {
    await A.click('[data-add="eng"]'); await A.click('#sheetBody [data-src="other"]');
    await A.fill('#otherText', 'Saw it on the news'); await A.click('#otherAdd'); await pickStations(A);
    await until(() => rows('Engagements').some((r) => r[6] === 'Saw it on the news'));
    assert.strictEqual(await num(A, 'eng'), 1);
  });
  await check('the − on Engagements lists only answers used today, and takes one back', async () => {
    await pickEngagement(A, 'friend'); await A.waitForTimeout(100);
    await A.click('[data-undo="eng"]');
    const listed = await A.$$eval('#sheetBody [data-src]', (l) => l.map((x) => x.dataset.src).sort());
    assert.deepStrictEqual(listed, ['friend', 'other']);
    await A.click('#sheetBody [data-src="friend"]'); assert.strictEqual(await num(A, 'eng'), 1);
    await until(() => sum('Engagements', (r) => r[5] === 'Friend or family') === 0 && rows('Engagements').filter((r) => r[5] === 'Friend or family').length === 2);
  });
  await check('typed HTML in "Other" shows as text and never runs', async () => {
    await A.click('[data-add="eng"]'); await A.click('#sheetBody [data-src="other"]');
    await A.fill('#otherText', '<img src=x onerror="window.__pwned=1">'); await A.click('#otherAdd'); await pickStations(A);
    await A.waitForTimeout(300); assert.strictEqual(await A.evaluate(() => window.__pwned), undefined);
    await until(() => rows('Engagements').some((r) => String(r[6]).startsWith('<img')));
  });
  await check('a formula typed in "Other" is saved as plain text in the sheet', async () => {
    await A.click('[data-add="eng"]'); await A.click('#sheetBody [data-src="other"]');
    await A.fill('#otherText', '=IMPORTXML("http://x")'); await A.click('#otherAdd'); await pickStations(A);
    await until(() => rows('Engagements').some((r) => r[6] === `'=IMPORTXML("http://x")`));
  });

  console.log('Sales and Basket');
  await check('search, pick colours (2 × Era 300 Black, 1 × White), add 3 in one go', async () => {
    await A.click('[data-add="sales"]'); await A.waitForSelector('#picker:not([hidden])');
    await A.fill('#pkSearch', 'era 300');
    await A.click('#pkList .pmain[data-p="Sonos Era 300"]');
    await A.click('#pkList [data-p="Sonos Era 300"][data-c="Black"]'); await A.click('#pkList [data-p="Sonos Era 300"][data-c="Black"]');
    await A.click('#pkList [data-p="Sonos Era 300"][data-c="White"]');
    assert.match(await A.textContent('#pkTray'), /3 picked/);
    await A.click('[data-commit]'); assert.ok(await A.isHidden('#picker'));
    assert.strictEqual(await num(A, 'sales'), 3); assert.match(await A.textContent('#toastText'), /3 added to basket/);
    await until(() => rows('Sales').length === 3, 6000, '3 sale rows');
    const b = new Set(rows('Sales').map((r) => r[8])); assert.strictEqual(b.size, 1, 'one batch ID for the basket'); assert.ok([...b][0]);
    assert.deepStrictEqual(rows('Sales').map((r) => r[6] + '|' + r[7]).sort(), ['Sonos Era 300|Black', 'Sonos Era 300|Black', 'Sonos Era 300|White']);
  });
  await check('a product with one finish is picked with one tap (Sonos Amp)', async () => {
    await A.click('[data-add="sales"]'); await A.fill('#pkSearch', 'amp');
    await A.click('#pkList .pmain[data-p="Sonos Amp"]'); assert.match(await A.textContent('#pkTray'), /1 picked/);
    await A.click('[data-commit]'); await until(() => rows('Sales').some((r) => r[6] === 'Sonos Amp' && r[7] === 'Black'));
  });
  await check('closing with items picked asks first; Discard saves nothing', async () => {
    const before = rows('Sales').length;
    await A.click('[data-add="sales"]'); await A.fill('#pkSearch', 'emberton iii sage'); await A.click('#pkList [data-c="Sage"]');
    await A.click('#pkClose'); assert.match(await A.textContent('#pkTray'), /Discard 1 picked item/);
    await A.click('[data-keep]'); assert.ok(await A.isVisible('#picker'));
    await A.click('#pkClose'); await A.click('[data-discard]'); assert.ok(await A.isHidden('#picker'));
    await A.waitForTimeout(800); assert.strictEqual(rows('Sales').length, before);
  });
  await check('while the picker is open, Telegram\'s swipe-to-close is off; back on after', async () => {
    await A.evaluate(() => { window.__tg.calls = []; });
    await A.click('[data-add="sales"]'); await A.waitForTimeout(50); await A.click('#pkClose'); await A.waitForTimeout(50);
    const c = await A.evaluate(() => window.__tg.calls.filter((x) => x.startsWith('swipes')));
    assert.deepStrictEqual(c, ['swipes-off', 'swipes-on']);
  });
  await check('Basket lists today\'s items with product photos and the right counts', async () => {
    await tab(A, 'sold');
    const items = await A.$$eval('#basket .blist li', (l) => l.map((x) => x.querySelector('.bname b').textContent + '|' + x.querySelector('.bname span').textContent + '|' + x.querySelector('.bqty').textContent));
    assert.deepStrictEqual(items.sort(), ['Sonos Amp|Black|×1', 'Sonos Era 300|Black|×2', 'Sonos Era 300|White|×1']);
    await until(() => A.$$eval('#basket img.bthumb', (l) => l.length === 3 && l.every((i) => i.complete && i.naturalWidth > 0)), 4000, 'photos');
    assert.match(await A.textContent('.bsum'), /4\s*items sold today/);
  });
  await check('fixing a sale: ×2 → − → ×1, saved as -1; + saved as +1', async () => {
    const row = '#basket li[data-k="Sonos Era 300|Black"]';
    await A.click(row + ' [data-q]'); await A.click(row + ' [data-dec]');
    assert.strictEqual(await A.textContent(row + ' .bstep .n'), '1');
    await until(() => sum('Sales', (r) => r[6] === 'Sonos Era 300' && r[7] === 'Black') === 1);
    await A.click(row + ' [data-inc]'); await until(() => sum('Sales', (r) => r[6] === 'Sonos Era 300' && r[7] === 'Black') === 2);
    assert.strictEqual(await num(A, 'sales'), 4);
  });
  await check('at 1 the − is a bin: row removed, -1 saved; Undo puts it back', async () => {
    const row = '#basket li[data-k="Sonos Amp|Black"]';
    await A.click(row + ' [data-q]'); assert.match(await A.getAttribute(row + ' [data-dec]', 'aria-label'), /Remove/);
    await A.click(row + ' [data-dec]'); await A.waitForSelector(row, { state: 'detached' });
    await until(() => sum('Sales', (r) => r[6] === 'Sonos Amp') === 0);
    await A.click('#toastUndo'); await A.waitForSelector(row);
    await until(() => sum('Sales', (r) => r[6] === 'Sonos Amp') === 1);
  });
  await check('brand filter pills appear once two brands are sold, and filter the list', async () => {
    await tab(A, 'home'); await A.click('[data-add="sales"]'); await A.fill('#pkSearch', 'stanmore iv cream');
    await A.click('#pkList [data-c="Cream"]'); await A.click('[data-commit]');
    await tab(A, 'sold'); await A.waitForSelector('.bfilt');
    await A.click('.bfilt [data-bb="Marshall"]');
    const names = await A.$$eval('#basket .blist li .bname b', (l) => l.map((x) => x.textContent));
    assert.deepStrictEqual(names, ['Marshall Stanmore IV']);
    await A.click('.bfilt [data-bb="All"]');
  });
  await check('the − on the Items Sold tile opens the Basket with the latest sale ready to fix', async () => {
    await tab(A, 'home'); await A.click('[data-undo="sales"]');
    await A.waitForSelector('#v-sold:not([hidden])'); await A.waitForSelector('#basket li.open');
    assert.strictEqual(await A.getAttribute('#basket li.open', 'data-k'), 'Marshall Stanmore IV|Cream');
  });
  await check('app and sheet agree after all of that', async () => {
    await until(async () => (await queued(A)) === 0, 6000, 'queue to empty');
    assert.strictEqual(await num(A, 'sales'), sum('Sales')); assert.strictEqual(await num(A, 'eng'), sum('Engagements'));
  });
  await check('the bot\'s list in the group matches the basket, one line per item with 🔥, newest list only', async () => {
    const lines = groupList();
    assert.strictEqual(lines.length, await num(A, 'sales')); assert.strictEqual(gas.tg.chat.length, 1);
    lines.forEach((l, i) => assert.match(l, new RegExp('^' + (i + 1) + '\\. .+ 🔥$')));
    const items = lines.map((l) => l.replace(/^\d+\. /, '')).sort();
    assert.deepStrictEqual(items, ['Amp Black 🔥', 'Era 300 Black 🔥', 'Era 300 Black 🔥', 'Era 300 White 🔥', 'Stanmore IV Cream 🔥']);
    assert.strictEqual(lines[lines.length - 1], '5. Stanmore IV Cream 🔥', 'newest sale last');
  });

  console.log('Weak signal, retries and reopening');
  await check('offline: taps still count on screen, wait on the phone, then save exactly once', async () => {
    await tab(A, 'home');
    const engBefore = sum('Engagements'), rowsBefore = rows('Engagements').length, shown = await num(A, 'eng');
    apiMode = 'down';
    for (let i = 0; i < 3; i++) { await pickEngagement(A, 'walked'); await A.waitForTimeout(80); }
    assert.strictEqual(await num(A, 'eng'), shown + 3);
    await A.waitForTimeout(700); assert.strictEqual(await queued(A), 3); assert.strictEqual(rows('Engagements').length, rowsBefore);
    apiMode = 'ok'; await A.evaluate(() => window.dispatchEvent(new Event('online')));
    await until(() => rows('Engagements').length === rowsBefore + 3, 8000, 'rows after reconnect');
    await A.waitForTimeout(1200); assert.strictEqual(rows('Engagements').length, rowsBefore + 3, 'no doubles');
    assert.strictEqual(sum('Engagements'), engBefore + 3); assert.strictEqual(await queued(A), 0);
  });
  await check('reply lost after the sheet saved it: the retry does not count it twice', async () => {
    let dropped = false;
    await A.route(API + '/exec', async (route) => {
      const res = await route.fetch();                    // reaches the backend, which saves it…
      if (!dropped && /"sync"/.test(route.request().postData() || '')) { dropped = true; return route.abort('connectionreset'); }   // …but the phone never hears back
      return route.fulfill({ response: res });
    });
    const before = rows('Engagements').length;
    await pickEngagement(A, 'email');
    await until(() => dropped, 4000, 'dropped reply');
    await A.evaluate(() => window.dispatchEvent(new Event('online')));
    await until(async () => (await queued(A)) === 0, 10000, 'retry to finish');
    assert.strictEqual(rows('Engagements').length, before + 1); await A.unroute(API + '/exec');
  });
  await check('closing and reopening the app: straight to the counter, same numbers', async () => {
    const e = await num(A, 'eng'), s = await num(A, 'sales');
    await A.reload(); await A.waitForSelector('#count:not([hidden])', { timeout: 4000 });
    assert.ok(await A.isHidden('#welcome')); assert.strictEqual(await num(A, 'eng'), e); assert.strictEqual(await num(A, 'sales'), s);
  });
  await check('closing the app while offline keeps the unsaved taps and saves them on reopening', async () => {
    const before = rows('Engagements').length;
    apiMode = 'down'; await pickEngagement(A, 'telegram'); await A.waitForTimeout(500); assert.strictEqual(await queued(A), 1);
    apiMode = 'ok'; await A.reload(); await A.waitForSelector('#count:not([hidden])');
    await until(() => rows('Engagements').length === before + 1, 8000, 'saved after reopening');
  });
  await check('numbers added on another phone show up when the app comes back to the front', async () => {
    gas.call({ action: 'sync', initData: initData(ann), events: [{ id: 'other-phone-1', kind: 'eng', delta: 1, source: 'social' }] });
    const want = sum('Engagements');
    await A.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await until(async () => (await num(A, 'eng')) === want, 5000, 'refresh');
  });
  await check('a stale day on the phone is not shown as today', async () => {
    await A.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('lo.v1.')); const v = JSON.parse(localStorage.getItem(k)); v.day = '2000-01-01'; v.counts = { eng: 999, sales: 999 }; localStorage.setItem(k, JSON.stringify(v)); });
    await A.reload(); await A.waitForSelector('#welcome:not([hidden])'); await signIn(A);
    assert.strictEqual(await num(A, 'eng'), sum('Engagements'));
  });

  console.log('Two promoters');
  let B;
  await check('a second promoter starts at zero and never sees the first one\'s basket', async () => {
    B = await open({ user: ben }); await signIn(B);
    assert.strictEqual(await num(B, 'eng'), 0); assert.strictEqual(await num(B, 'sales'), 0);
    await pickEngagement(B, 'mall'); await until(() => rows('Engagements').some((r) => r[2] === '333'));
    await tab(B, 'sold'); assert.match(await B.textContent('#basket'), /Nothing sold yet today/);
  });
  await check('removed from the group mid-shift: the next save is refused and the app shows why', async () => {
    gas.members[333] = 'left'; delete gas.cache['mem:333'];
    await tab(B, 'home'); await pickEngagement(B, 'mall');
    await B.waitForSelector('#welcome:not([hidden])', { timeout: 6000 }); assert.match(await B.textContent('#werr'), /only for the Landmark Orchard promoter group/);
    gas.members[333] = 'member'; delete gas.cache['mem:333'];
    await B.ctx.close();
  });

  console.log('Profile');
  await check('name, @username, initials when there is no photo; whole-event totals', async () => {
    gas.sheets.Sales.rows.push(['10:00:00', '2026-12-01', '111', 'Ann Tan', 1, 'Sonos', 'Sonos Era 100', 'Black', '', 'past-1']);
    await A.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await A.waitForTimeout(800); await tab(A, 'me');
    assert.strictEqual(await A.textContent('.mewho b'), 'Ann'); assert.match(await A.textContent('.mewho'), /@ann_t/); assert.strictEqual((await A.textContent('.ava')).trim(), 'A');
    assert.strictEqual(await A.textContent('.aemo'), '🔥');
    const stats = await A.$$eval('.mestat', (l) => l.map((x) => x.querySelector('.ml').textContent + '=' + x.querySelector('b').textContent));
    assert.deepStrictEqual(stats, ['Engagements=' + sum('Engagements', (r) => r[2] === '111'), 'Items sold=' + sum('Sales', (r) => r[2] === '111')]);
    assert.ok(sum('Sales', (r) => r[2] === '111') > await num(A, 'sales'), 'includes an earlier day');
  });
  await check('hours row stays hidden until the schedule is linked', async () => { assert.strictEqual(await A.$$eval('.mestat', (l) => l.length), 2); });
  await check('Change name or emoji: Cancel changes nothing', async () => {
    await A.click('#meEdit'); await A.waitForSelector('#setup:not([hidden])');
    assert.strictEqual(await A.inputValue('#sName'), 'Ann'); assert.strictEqual(await A.inputValue('#sEmoji'), '🔥');
    assert.ok(await A.isEnabled('#sGo'), 'your own emoji is not "taken"');
    await A.fill('#sEmoji', '🎀'); assert.match(await A.textContent('#sHint'), /🎀 is taken/); assert.ok(await A.isDisabled('#sGo'));
    await A.click('#sBack'); await A.waitForSelector('#v-me:not([hidden])'); assert.strictEqual(rows('Promoters').find((r) => r[0] === '111')[6], '🔥');
  });
  await check('Change name or emoji: saved, Profile updates, and the group list re-posts with the new emoji', async () => {
    await A.click('#meEdit'); await A.fill('#sName', 'Annie'); await A.fill('#sEmoji', '🧑🏽‍🎄'); await A.click('#sGo');
    await A.waitForSelector('#v-me:not([hidden])'); await A.waitForSelector('#setup', { state: 'hidden' });
    assert.strictEqual(await A.textContent('.mewho b'), 'Annie'); assert.strictEqual(await A.textContent('.aemo'), '🧑🏽‍🎄');
    const me = rows('Promoters').find((r) => r[0] === '111'); assert.strictEqual(me[5], 'Annie'); assert.strictEqual(me[6], '🧑🏽‍🎄');
    assert.ok(groupList().every((l) => l.endsWith('🧑🏽‍🎄'))); assert.strictEqual(gas.tg.chat.length, 1);
  });

  console.log('Prices');
  await check('Prices tab: no Prices tab in the sheet yet, says so (no crash)', async () => {
    await tab(A, 'price');
    await A.waitForFunction(() => /No prices in the sheet yet/.test(document.getElementById('prList').textContent), null, { timeout: 6000 });
  });
  await check('Prices tab shows the sheet\'s list: RRP and final price per product (final = RRP when there is no offer)', async () => {
    const sh = gas.ctx.SpreadsheetApp.getActiveSpreadsheet().insertSheet('Prices');   // made-up prices, for the test only
    sh.rows.push(['Brand', 'Category', 'Product', 'RRP', 'Pop-up price', 'Voucher', 'Final price'],
      ['Sonos', 'Single unit', 'Test Speaker One', 500, 450, 50, 400], ['Sonos', 'Single unit', 'Test Speaker Two', 300, '', '', ''],
      ['Marshall', 'TWS', 'Test Buds', 200, 180, 0, 180], ['Bowers & Wilkins', 'Headphones', 'Test Cans', 1000, 900, 0, 900]);
    await tab(A, 'home'); await tab(A, 'price');                        // opening the tab again fetches the list
    await A.waitForSelector('#prList .prow2', { timeout: 6000 });
    const rowsShown = await A.$$eval('#prList .prow2', (l) => l.map((x) => [x.querySelector('b').textContent, x.querySelector('.rrp').textContent, x.querySelector('strong').textContent].join(' | ')));
    assert.strictEqual(rowsShown.length, 4);
    assert.strictEqual(rowsShown[0], 'Test Speaker One | $500 | $400');
    assert.strictEqual(rowsShown[1], 'Test Speaker Two | $300 | $300');
    assert.strictEqual(rowsShown[2], 'Test Buds | $200 | $180');
    assert.deepStrictEqual(await A.$$eval('#prList h4 .hc', (l) => l.map((x) => x.textContent)), ['Single unit', 'TWS', 'Headphones']);
    assert.deepStrictEqual(await A.$$eval('#prList h3', (l) => l.map((x) => x.textContent)), ['Sonos', 'Marshall', 'Bowers & Wilkins']);
  });
  await check('search and brand buttons narrow the list', async () => {
    await A.fill('#prSearch', 'buds'); assert.deepStrictEqual(await A.$$eval('#prList .prow2 b', (l) => l.map((x) => x.textContent)), ['Test Buds']);
    await A.fill('#prSearch', 'nothing like this'); assert.match(await A.textContent('#prList'), /No product matches/);
    await A.fill('#prSearch', ''); await A.click('#prBrands [data-brand="Bowers & Wilkins"]');
    assert.deepStrictEqual(await A.$$eval('#prList .prow2 b', (l) => l.map((x) => x.textContent)), ['Test Cans']);
    await A.click('#prBrands [data-brand="All"]');
  });
  await check('tab bar: all four tabs open the right screen', async () => {
    for (const t of ['home', 'sold', 'price', 'me']) { await tab(A, t); const vis = await A.$$eval('.view', (l) => l.filter((v) => !v.hidden).map((v) => v.id)); assert.deepStrictEqual(vis, ['v-' + t]); }
  });
  console.log('View as a promoter (admins only)');
  await check('not an admin: no "View as a promoter" list', async () => { await tab(A, 'me'); assert.strictEqual(await A.$$eval('.meteam', (l) => l.length), 0); });
  let mine;
  await check('admin (ADMINS in Script Properties): the Me tab lists the other promoters, not yourself', async () => {
    gas.props.ADMINS = '111';
    await A.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await A.waitForSelector('.meteam [data-view]', { timeout: 6000 });
    const ids = await A.$$eval('.meteam [data-view]', (l) => l.map((x) => x.dataset.view));
    assert.ok(ids.includes('333') && !ids.includes('111'), ids.join(','));
    mine = { eng: await num(A, 'eng'), sales: await num(A, 'sales') };
  });
  await check('tap a promoter: their Home, Sold and Me, with a "Viewing as" banner', async () => {
    await A.click('.meteam [data-view="333"]'); await A.waitForSelector('#viewbar:not([hidden])');
    assert.match(await A.textContent('#vbText'), /^Viewing as 🎀 Ben$/);
    assert.ok(await A.isVisible('#v-home'));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' }).format(new Date());
    assert.strictEqual(await num(A, 'eng'), sum('Engagements', (r) => r[2] === '333' && r[1] === today));
    assert.strictEqual(await num(A, 'sales'), 0);
    await tab(A, 'sold'); assert.match(await A.textContent('#basket'), /Nothing sold yet today/);
    await tab(A, 'me'); assert.strictEqual(await A.textContent('.mewho b'), 'Ben'); assert.match(await A.textContent('.me .mesec'), /Ben’s stats/);
    assert.strictEqual(await A.$$eval('.meteam', (l) => l.length), 0);
  });
  await check('while viewing, nothing can be counted and nothing is saved', async () => {
    const before = [rows('Engagements').length, rows('Sales').length];
    await tab(A, 'home'); await A.click('[data-add="eng"]'); await A.click('[data-add="sales"]');
    assert.ok(await A.isHidden('#sheet') && await A.isHidden('#picker'));
    assert.match(await A.textContent('#toastText'), /Read-only/);
    await A.waitForTimeout(600); assert.deepStrictEqual([rows('Engagements').length, rows('Sales').length], before);
    const stored = await A.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('lo.v1.') && !x.endsWith('.prices')); return JSON.parse(localStorage.getItem(k)).counts; });
    assert.deepStrictEqual(stored, mine, 'your own saved numbers are untouched');
  });
  await check('Back to me: your own numbers return and counting works again', async () => {
    await A.click('#vbBack'); await A.waitForSelector('#viewbar', { state: 'hidden' });
    assert.strictEqual(await A.textContent('.mewho b'), 'Annie');
    await tab(A, 'home'); assert.strictEqual(await num(A, 'eng'), mine.eng); assert.strictEqual(await num(A, 'sales'), mine.sales);
    const n0 = rows('Engagements').length; await pickEngagement(A, 'email'); await until(() => rows('Engagements').length === n0 + 1);
    delete gas.props.ADMINS;
  });
  await check('no script errors during the whole session', async () => { assert.deepStrictEqual(A.errors, [], A.errors.join(' | ')); });
  await A.ctx.close();

  console.log('Phone sizes');
  for (const [w, h, name] of [[320, 568, 'small (iPhone SE 1st gen)'], [375, 667, 'iPhone SE'], [390, 844, 'iPhone 14'], [430, 932, 'iPhone Pro Max'], [360, 780, 'Android']]) {
    await check(`${name} ${w}×${h}: nothing cut off or scrolling sideways`, async () => {
      const p = await open({ user: ann, width: w, height: h });
      const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      assert.ok(await fits(), 'welcome scrolls sideways'); assert.ok(await p.isVisible('#go'));
      const go = await p.$eval('#go', (b) => b.getBoundingClientRect().bottom); assert.ok(go <= window_h(h), 'Get Started below the screen');
      await signIn(p); assert.ok(await fits(), 'counter scrolls sideways');
      const r = await p.evaluate(() => ({ tabs: document.getElementById('tabs').getBoundingClientRect(), sales: document.getElementById('t-sales').getBoundingClientRect(), h: innerHeight }));
      assert.ok(r.tabs.bottom <= r.h && r.sales.bottom <= r.tabs.top + 4, 'tiles hidden under the tab bar');
      await p.click('[data-add="sales"]'); const card = await p.$eval('.pcard', (c) => c.getBoundingClientRect()); assert.ok(card.bottom <= h && card.right <= w);
      await p.ctx.close();
    });
  }
  function window_h(h) { return h; }
  await check('small phone 320×568: the questions fit, nothing sideways, Let\'s go reachable', async () => {
    const p = await open({ user: { id: 555, first_name: 'Cy' }, width: 320, height: 568 });
    gas.sheets.Promoters.rows.find((r) => r[0] === '555')[6] = '';                // Cy is new again
    await p.click('#go'); await p.waitForSelector('#setup:not([hidden])');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.fill('#sEmoji', '🚀');
    const b = await p.$eval('#sGo', (x) => x.getBoundingClientRect()); assert.ok(b.bottom <= 568 && b.right <= 320);
    const g = await p.$eval('.erow', (x) => x.getBoundingClientRect()); assert.ok(g.right <= 320);
    await p.click('#sGo'); await p.waitForSelector('#count:not([hidden])'); await p.ctx.close();
  });

  await browser.close(); files.close(); api.close();
  console.log(`\nEnd-to-end: ${passed} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
