// Smoke test against the REAL deployed backend (the /exec URL in config.js), from a real browser.
// It can only check what an outsider sees: the app reaches the backend through Google's redirect,
// and a request without genuine Telegram launch data is refused. It writes nothing to the sheet.
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..');
const URL_ = /API_URL:\s*'([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8'))[1];
let passed = 0; const failed = [];
async function check(name, fn) { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); } }
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg' };
const files = http.createServer((q, r) => { const p = path.join(ROOT, q.url === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(p)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r); });
(async () => {
  console.log('Live backend (' + URL_.slice(0, 60) + '…)');
  await check('config.js points at a deployed Apps Script web app', () => assert.match(URL_, /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/));
  await check('backend answers', async () => { const j = await (await fetch(URL_)).json(); assert.strictEqual(j.ok, true); });
  await check('bot token is set (unsigned request is refused as not verified, not "not set up")', async () => {
    const j = await (await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: '{"action":"init","initData":""}' })).json();
    assert.strictEqual(j.error, 'not_verified');
  });
  await check('forged Telegram launch data is refused', async () => {
    const j = await (await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'sync', initData: 'auth_date=' + Math.floor(Date.now() / 1000) + '&user=%7B%22id%22%3A1%7D&hash=' + 'a'.repeat(64), events: [{ id: 'x', kind: 'eng', delta: 1, source: 'mall' }] }) })).json();
    assert.strictEqual(j.error, 'not_verified');
  });
  await new Promise((r) => files.listen(0, r));
  const b = await chromium.launch(); const p = await b.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.route('https://telegram.org/js/telegram-web-app.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.Telegram={WebApp:{initData:"",initDataUnsafe:{},ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},HapticFeedback:{impactOccurred(){}}}}' }));
  await check('the app in a browser reaches the real backend and shows the right message', async () => {
    await p.goto('http://localhost:' + files.address().port + '/'); await p.click('#go');
    await p.waitForSelector('#werr:not([hidden])', { timeout: 30000 }); assert.match(await p.textContent('#werr'), /from the promoter group/);
    assert.deepStrictEqual(errs, []);
  });
  await b.close(); files.close();
  console.log(`\nLive: ${passed} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
})();
