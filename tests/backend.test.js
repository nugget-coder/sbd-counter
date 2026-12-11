// Backend checks: runs the real backend/Code.gs against an in-memory sheet.
const path = require('path'), assert = require('assert');
const { makeGas, initData, TOKEN } = require('./gas-harness');
const CODE = path.join(__dirname, '..', 'backend', 'Code.gs');
let passed = 0; const failed = [];
function check(name, fn) { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); } }
const ann = { id: 111, first_name: 'Ann', last_name: 'Tan', username: 'ann_t' };
let n = 0; const id = () => 'ev-' + (++n);

console.log('Backend (Code.gs)');
const g = makeGas(CODE, { members: { 111: 'member', 222: 'left', 333: 'administrator', 444: 'restricted' } });
const { sheets, call, stats, cache } = g;
g.ctx.setup();

check('setup creates the four tabs', () => assert.deepStrictEqual(Object.keys(sheets).sort(), ['Engagements', 'Promoters', 'Sales', 'Summary']));
check('setup is safe to run twice (no data lost)', () => { sheets.Sales.rows.push(['x']); g.ctx.setup(); assert.strictEqual(sheets.Sales.rows.length, 2); sheets.Sales.rows.pop(); });
check('no launch data: refused', () => assert.strictEqual(call({ action: 'init', initData: '' }).error, 'not_verified'));
check('signed with another bot\'s token: refused', () => assert.strictEqual(call({ action: 'init', initData: initData(ann, '999:WRONG') }).error, 'not_verified'));
check('launch data older than a day: refused', () => assert.strictEqual(call({ action: 'init', initData: initData(ann, TOKEN, 90000) }).error, 'not_verified'));
check('tampered user field: refused', () => { const d = initData(ann).replace(encodeURIComponent('"id":111'), encodeURIComponent('"id":333')); assert.strictEqual(call({ action: 'init', initData: d }).error, 'not_verified'); });
check('not in the promoter group: refused', () => assert.strictEqual(call({ action: 'init', initData: initData({ id: 222, first_name: 'Left' }) }).error, 'not_member'));
check('restricted user who left: refused', () => assert.strictEqual(call({ action: 'init', initData: initData({ id: 444, first_name: 'R' }) }).error, 'not_member'));
check('garbage request body: safe error, no crash', () => assert.strictEqual(call('{not json').error, 'server'));

let r;
check('member signs in and starts at zero', () => { r = call({ action: 'init', initData: initData(ann) }); assert.ok(r.ok); assert.strictEqual(r.name, 'Ann Tan'); assert.deepStrictEqual(r.counts, { eng: 0, sales: 0 }); assert.deepStrictEqual(r.totals, { eng: 0, sales: 0 }); });
check('promoter recorded once, with username', () => { call({ action: 'init', initData: initData(ann) }); assert.strictEqual(sheets.Promoters.rows.length, 2); assert.strictEqual(sheets.Promoters.rows[1][2], 'ann_t'); });
check('group check is cached (one Telegram call per 10 min)', () => { const f = stats.fetches; call({ action: 'init', initData: initData(ann) }); assert.strictEqual(stats.fetches, f); });
check('unknown action: refused', () => assert.strictEqual(call({ action: 'nope', initData: initData(ann) }).error, 'bad_action'));

check('engagements: count, Other text kept, bad input ignored', () => {
  r = call({ action: 'sync', initData: initData(ann), events: [
    { id: id(), kind: 'eng', delta: 1, source: 'mall' },
    { id: id(), kind: 'eng', delta: 1, source: 'other', note: '=HYPERLINK("x")  saw it on the news' },
    { id: id(), kind: 'eng', delta: -1, source: 'walked' },   // nothing to take back
    { id: id(), kind: 'eng', delta: 1, source: 'hacker' },     // not a real answer
    { id: '', kind: 'eng', delta: 1, source: 'mall' },          // no ID
    { id: id(), kind: 'nope', delta: 1 }] });
  assert.strictEqual(r.counts.eng, 2); assert.deepStrictEqual(r.sources, { mall: 1, other: 1 });
  assert.strictEqual(sheets.Engagements.rows.length, 3);
  assert.strictEqual(sheets.Engagements.rows[1][5], 'Mall signs, screens or banners');
});
check('typed text that looks like a formula is stored as text', () => assert.ok(sheets.Engagements.rows[2][6].startsWith("'=")));
check('a delta other than -1 counts as +1 (never +5)', () => { r = call({ action: 'sync', initData: initData(ann), events: [{ id: id(), kind: 'eng', delta: 5, source: 'email' }] }); assert.strictEqual(r.counts.eng, 3); assert.strictEqual(sheets.Engagements.rows[3][4], 1); });

const batch = [
  { id: id(), kind: 'sale', delta: 1, product: 'Sonos Arc Ultra', colour: 'Black', batch: 'b1' },
  { id: id(), kind: 'sale', delta: 1, product: 'Sonos Era 300', colour: 'Black', batch: 'b1' },
  { id: id(), kind: 'sale', delta: 1, product: 'Sonos Era 300', colour: 'Black', batch: 'b1' },
  { id: id(), kind: 'sale', delta: 1, product: 'Marshall Emberton III', colour: 'Sage', batch: 'b1' },
  { id: id(), kind: 'sale', delta: 1, product: 'Klipsch Something', colour: 'Black', batch: 'b1' }];
check('sales: a basket saved together, brand filled in, other brands ignored', () => { r = call({ action: 'sync', initData: initData(ann), events: batch }); assert.strictEqual(r.counts.sales, 4); assert.strictEqual(sheets.Sales.rows[1][5], 'Sonos'); assert.strictEqual(sheets.Sales.rows[4][5], 'Marshall'); assert.strictEqual(sheets.Sales.rows[1][8], 'b1'); });
check('same request sent twice (phone retried): not counted twice', () => { r = call({ action: 'sync', initData: initData(ann), events: batch }); assert.strictEqual(r.counts.sales, 4); assert.strictEqual(sheets.Sales.rows.length, 5); });
check('…and still not after the cache is cleared', () => { delete cache.ids; r = call({ action: 'sync', initData: initData(ann), events: batch }); assert.strictEqual(r.counts.sales, 4); });
check('basket fixes: -1, remove, and an extra -1 that is ignored', () => {
  r = call({ action: 'sync', initData: initData(ann), events: [
    { id: id(), kind: 'sale', delta: -1, product: 'Sonos Era 300', colour: 'Black' },
    { id: id(), kind: 'sale', delta: -1, product: 'Marshall Emberton III', colour: 'Sage' },
    { id: id(), kind: 'sale', delta: -1, product: 'Marshall Emberton III', colour: 'Sage' }] });
  assert.strictEqual(r.counts.sales, 2); assert.strictEqual(sheets.Sales.rows.length, 7);
  assert.deepStrictEqual(r.sold.map((x) => x.product + '|' + x.n).sort(), ['Sonos Arc Ultra|1', 'Sonos Era 300|1']);
});
check('basket comes back most-recent first', () => { r = call({ action: 'sync', initData: initData(ann), events: [{ id: id(), kind: 'sale', delta: 1, product: 'Sonos Arc Ultra', colour: 'Black' }] }); assert.strictEqual(r.sold[0].product, 'Sonos Arc Ultra'); });
check('each promoter sees only their own numbers', () => { r = call({ action: 'init', initData: initData({ id: 333, first_name: 'Ben' }) }); assert.deepStrictEqual(r.counts, { eng: 0, sales: 0 }); });
check('whole-event totals include earlier days; today does not', () => {
  sheets.Sales.rows.push(['10:00:00', '2026-12-01', '111', 'Ann Tan', 1, 'Sonos', 'Sonos Era 100', 'Black', '', 'old-1']);
  sheets.Engagements.rows.push(['10:00:00', '2026-12-01', '111', 'Ann Tan', 1, 'Email', '', 'old-2']);
  r = call({ action: 'init', initData: initData(ann) });
  assert.strictEqual(r.totals.sales, r.counts.sales + 1); assert.strictEqual(r.totals.eng, r.counts.eng + 1);
  assert.ok(!r.sold.some((x) => x.product === 'Sonos Era 100'));
});
check('hours are not sent until the schedule is linked', () => assert.strictEqual(r.hoursMin, null));
check('a date someone retyped in the sheet still counts', () => { const before = call({ action: 'init', initData: initData(ann) }).counts.sales; sheets.Sales.rows[1][1] = new Date(); assert.strictEqual(call({ action: 'init', initData: initData(ann) }).counts.sales, before); });
check('a full tab grows instead of failing', () => { const ev = []; for (let i = 0; i < 40; i++) ev.push({ id: id(), kind: 'eng', delta: 1, source: 'friend' }); r = call({ action: 'sync', initData: initData(ann), events: ev }); assert.ok(stats.inserted > 0); assert.strictEqual(r.sources.friend, 40); });
check('at most 200 events per request', () => { const ev = []; for (let i = 0; i < 250; i++) ev.push({ id: id(), kind: 'eng', delta: 1, source: 'telegram' }); r = call({ action: 'sync', initData: initData(ann), events: ev }); assert.strictEqual(r.sources.telegram, 200); });

console.log('Backend setup errors');
check('no BOT_TOKEN in Script Properties: "not set up"', () => { const g2 = makeGas(CODE, { props: { BOT_TOKEN: '' }, members: { 111: 'member' } }); assert.strictEqual(g2.call({ action: 'init', initData: initData(ann) }).error, 'not_configured'); });
check('no GROUP_ID: nobody gets in', () => { const g3 = makeGas(CODE, { props: { GROUP_ID: '' }, members: { 111: 'member' } }); assert.strictEqual(g3.call({ action: 'init', initData: initData(ann) }).error, 'not_member'); });
check('GET (opening the URL in a browser) answers, without data', () => { const o = JSON.parse(g.ctx.doGet().s); assert.ok(o.ok && !o.counts); });

console.log(`\nBackend: ${passed} passed, ${failed.length} failed`);
module.exports = { passed, failed };
if (require.main === module && failed.length) process.exit(1);
