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

console.log('Name, emoji and the sales list in the group');
{
  const h = makeGas(CODE, { members: { 111: 'member', 333: 'member', 555: 'member' } }); h.ctx.setup();
  const A = () => initData(ann), B = () => initData({ id: 333, first_name: 'Ben' }), C = () => initData({ id: 555, first_name: 'Cy' });
  const sale = (who, product, colour, delta = 1) => h.call({ action: 'sync', initData: who(), events: [{ id: id(), kind: 'sale', delta, product, colour }] });
  const chat = () => h.tg.chat.map((m) => m.text);
  let x;
  check('first sign-in: no name or emoji yet, nothing taken', () => { x = h.call({ action: 'init', initData: A() }); assert.strictEqual(x.profile, null); assert.deepStrictEqual(x.taken, []); });
  check('promoter tab has the two new headings', () => assert.deepStrictEqual(h.sheets.Promoters.rows[0].slice(5), ['Name in app', 'Emoji']));
  check('saving name and emoji', () => { x = h.call({ action: 'profile', initData: A(), name: '  Ann  ', emoji: '🔥' }); assert.ok(x.ok); assert.deepStrictEqual(x.profile, { name: 'Ann', emoji: '🔥' }); assert.deepStrictEqual(JSON.parse(JSON.stringify(h.sheets.Promoters.rows[1].slice(5))), ['Ann', '🔥']); assert.strictEqual(h.sheets.Promoters.rows.length, 2); });
  check('next sign-in remembers them', () => { x = h.call({ action: 'init', initData: A() }); assert.deepStrictEqual(x.profile, { name: 'Ann', emoji: '🔥' }); assert.strictEqual(x.name, 'Ann'); });
  check('someone else sees 🔥 as taken, and cannot pick it', () => {
    x = h.call({ action: 'init', initData: B() }); assert.deepStrictEqual(x.taken, ['🔥']);
    x = h.call({ action: 'profile', initData: B(), name: 'Ben', emoji: '🔥' }); assert.strictEqual(x.error, 'emoji_taken'); assert.deepStrictEqual(x.taken, ['🔥']);
  });
  check('empty name: refused', () => assert.strictEqual(h.call({ action: 'profile', initData: B(), name: '   ', emoji: '🎀' }).error, 'bad_name'));
  check('anything that is not an emoji: refused', () => {
    ['', 'x', 'A', '1', '12', ':)', '<b>', '=1+1', '🔥x', 'hi🔥', '#', '©', '™', '❤', '🔥'.repeat(9), ' '].forEach((e) =>
      assert.strictEqual(h.call({ action: 'profile', initData: B(), name: 'Ben', emoji: e }).error, 'bad_emoji', JSON.stringify(e)));
  });
  check('any emoji they type is fine: skin tones, flags, keycaps, joined ones', () => {
    const g2 = makeGas(CODE, { members: { 900: 'member' } }); g2.ctx.setup(); const U = () => initData({ id: 900, first_name: 'U' });
    ['💩', '👍🏽', '🇸🇬', '1️⃣', '👩‍🍳', '❤️', '🧑🏻‍🎄', '🫶'].forEach((e) => assert.ok(g2.call({ action: 'profile', initData: U(), name: 'U', emoji: e }).ok, e));
  });
  check('the same emoji typed slightly differently still counts as taken', () => {
    assert.ok(h.call({ action: 'profile', initData: B(), name: 'Ben', emoji: '❤️' }).ok);
    assert.strictEqual(h.call({ action: 'profile', initData: A(), name: 'Ann', emoji: '❤️' }).error, 'emoji_taken');
    assert.strictEqual(h.call({ action: 'profile', initData: A(), name: 'Ann', emoji: '❤\uFE0F\uFE0F' }).error, 'emoji_taken');
    assert.ok(h.call({ action: 'profile', initData: B(), name: 'Ben', emoji: '🐸' }).ok);
  });
  check('a name that looks like a formula is stored as text', () => { h.call({ action: 'profile', initData: C(), name: '=IMPORTXML("x")', emoji: '🐙' }); assert.ok(h.sheets.Promoters.rows[3][5].startsWith("'=")); });
  check('changing your own emoji is fine (it is not "taken" by yourself)', () => { assert.ok(h.call({ action: 'profile', initData: B(), name: 'Ben', emoji: '🎀' }).ok); });
  check('no sales yet: the bot has posted nothing', () => assert.deepStrictEqual(h.tg.posts, []));
  check('engagements alone never post', () => { h.call({ action: 'sync', initData: A(), events: [{ id: id(), kind: 'eng', delta: 1, source: 'mall' }] }); assert.deepStrictEqual(h.tg.posts, []); });
  check('first sale: the bot posts a list with one line and the seller\'s emoji', () => {
    sale(A, 'Sonos Arc Ultra', 'White');
    assert.strictEqual(chat().length, 1); const t = chat()[0].split('\n');
    assert.match(t[0], /^🎄 LANDMARK ORCHARD POP-UP/); assert.match(t[1], /^🛍️ 1 item sold · \w{3} \d{1,2} \w{3}$/);
    assert.strictEqual(t[2], ''); assert.strictEqual(t[3], '1. Arc Ultra White 🔥');
  });
  check('second sale by someone else: list grows, old list deleted, only the newest is left', () => {
    sale(B, 'Sonos Roam 2', 'Black');
    assert.strictEqual(chat().length, 1); assert.strictEqual(h.tg.deletes.length, 1);
    assert.deepStrictEqual(chat()[0].split('\n').slice(3), ['1. Arc Ultra White 🔥', '2. Roam 2 Black 🎀']);
    assert.match(chat()[0], /2 items sold/);
  });
  check('a basket of 3 in one go posts once, not three times', () => {
    const before = h.tg.posts.length, b = 'bk';
    h.call({ action: 'sync', initData: C(), events: [
      { id: id(), kind: 'sale', delta: 1, product: 'Bowers & Wilkins Px8 S2', colour: 'Warm Stone', batch: b },
      { id: id(), kind: 'sale', delta: 1, product: 'Marshall Emberton III', colour: 'Cream', batch: b },
      { id: id(), kind: 'sale', delta: 1, product: 'Sonos Era 300', colour: '', batch: b }] });
    assert.strictEqual(h.tg.posts.length, before + 1);
    assert.deepStrictEqual(chat()[0].split('\n').slice(5), ['3. Px8 S2 Warm Stone 🐙', '4. Emberton III Cream 🐙', '5. Era 300 🐙']);
  });
  check('a sale taken back (−1) drops that line and renumbers', () => {
    sale(B, 'Sonos Roam 2', 'Black', -1);
    const l = chat()[0].split('\n').slice(3); assert.strictEqual(l.length, 4); assert.strictEqual(l[1], '2. Px8 S2 Warm Stone 🐙'); assert.match(chat()[0], /4 items sold/);
  });
  check('a −1 removes the seller\'s own item, never someone else\'s identical one', () => {
    sale(A, 'Sonos Era 300', ''); sale(A, 'Sonos Era 300', '', -1);
    assert.ok(chat()[0].includes('Era 300 🐙')); assert.ok(!chat()[0].includes('Era 300 🔥'));
  });
  check('changing emoji updates the lines already in the list', () => {
    h.call({ action: 'profile', initData: A(), name: 'Ann', emoji: '🦊' });
    assert.ok(chat()[0].includes('1. Arc Ultra White 🦊')); assert.strictEqual(chat().length, 1);
  });
  check('sales rows use the name they chose', () => assert.strictEqual(h.sheets.Sales.rows.at(-1)[3], 'Ann'));
  check('no prices or customer details in the posted list', () => assert.ok(!/\$|SGD|\d+\.\d\d|@/.test(chat()[0])));
  check('Telegram down: the sale is still saved, the old list stays, next sale catches up', () => {
    const n = h.sheets.Sales.rows.length, keep = chat()[0];
    h.tg.down = true; const r2 = sale(B, 'Sonos Roam 2', 'Olive'); h.tg.down = false;
    assert.ok(r2.ok); assert.strictEqual(h.sheets.Sales.rows.length, n + 1); assert.strictEqual(chat()[0], keep);
    sale(B, 'Sonos Era 100', 'Black');
    assert.strictEqual(chat().length, 1); assert.ok(chat()[0].includes('Roam 2 Olive 🎀')); assert.ok(chat()[0].includes('Era 100 Black 🎀'));
  });
  check('all sales taken back: the list is removed', () => {
    const t = h.call({ action: 'init', initData: A() });
    t.sold.forEach((s) => { for (let k = 0; k < s.n; k++) sale(A, s.product, s.colour, -1); });
    ['B', 'C'].forEach((w) => { const f = w === 'B' ? B : C; const r3 = h.call({ action: 'init', initData: f() }); r3.sold.forEach((s) => { for (let k = 0; k < s.n; k++) sale(f, s.product, s.colour, -1); }); });
    assert.deepStrictEqual(chat(), []);
  });
  check('a new day starts a new list and leaves yesterday\'s alone', () => {
    sale(A, 'Sonos Arc Ultra', 'Black'); const keep = h.tg.chat[0].message_id;
    h.props.LIST_MSG = JSON.stringify({ date: '2026-12-01', ids: [keep] });
    sale(A, 'Sonos Arc Ultra', 'Black');
    assert.strictEqual(chat().length, 2); assert.ok(!h.tg.deletes.includes(keep));
  });
  check('a long day is split across messages under Telegram\'s size limit', () => {
    const ev = []; for (let i = 0; i < 160; i++) ev.push({ id: id(), kind: 'sale', delta: 1, product: 'Bowers & Wilkins Px7 S3', colour: 'Canvas White' });
    h.call({ action: 'sync', initData: A(), events: ev });
    const mine = h.tg.chat.slice(1).map((m) => m.text); assert.ok(mine.length >= 2); mine.forEach((m) => assert.ok(m.length <= 4096));
    assert.ok(mine.at(-1).includes('162. Px7 S3 Canvas White 🦊'));
  });
  check('no crashes logged (only the expected "Telegram down" note)', () => assert.deepStrictEqual(h.errors.map(String), ['sales list not posted: Too Many Requests']));
}

console.log('Backend: which station they visited');
{
  const h = makeGas(CODE, { members: { 111: 'member' } });
  h.ctx.setup();
  const E = () => h.sheets.Engagements.rows;
  const st = (row) => row.slice(8, 12);
  const sync = (events) => h.call({ action: 'sync', initData: initData(ann), events });
  check('Engagements has the four station columns, in order', () => assert.deepStrictEqual(E()[0].slice(8), ['Station 1: Christmas Gifts', 'Station 2: Sonos', "Station 3: Santa's Mail Room", 'Station 4: Marshall / Bowers & Wilkins']));
  check('a +1 marks each ticked station with 1, the rest left blank', () => {
    sync([{ id: id(), kind: 'eng', delta: 1, source: 'walked', stations: ['sonos', 'gifts'] }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-1)))), [1, 1, '', '']);
  });
  check('all four, one, and unknown keys ignored', () => {
    sync([{ id: id(), kind: 'eng', delta: 1, source: 'mall', stations: ['gifts', 'sonos', 'mailroom', 'mb'] },
          { id: id(), kind: 'eng', delta: 1, source: 'walked', stations: ['mb', 'mb', 'hack', '=X'] }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-2)))), [1, 1, 1, 1]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-1)))), ['', '', '', 1]);
  });
  check('a -1 cancels the stations of that source\'s latest engagement', () => {
    sync([{ id: id(), kind: 'eng', delta: -1, source: 'walked' }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-1)))), ['', '', '', -1]);
    sync([{ id: id(), kind: 'eng', delta: -1, source: 'walked' }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-1)))), [-1, -1, '', '']);
  });
  check('Undo after a -1 puts the same stations back (same batch and next batch)', () => {
    sync([{ id: id(), kind: 'eng', delta: -1, source: 'mall' }]);
    sync([{ id: id(), kind: 'eng', delta: 1, source: 'mall', restore: true }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-1)))), [1, 1, 1, 1]);
    sync([{ id: id(), kind: 'eng', delta: -1, source: 'mall' }, { id: id(), kind: 'eng', delta: 1, source: 'mall', restore: true }]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st(E().at(-1)))), [1, 1, 1, 1]);
  });
  check('station totals add up to what is still counted', () => {
    const tot = [0, 0, 0, 0]; E().slice(1).forEach((r) => st(r).forEach((v, i) => { tot[i] += Number(v || 0); }));
    assert.deepStrictEqual(tot, [1, 1, 1, 1]);   // only the "mall" engagement is left, with all four
  });
  check('an older sheet with 8 columns gets the station columns added, rows kept', () => {
    const o = makeGas(CODE, { members: { 111: 'member' } }); o.ctx.setup();
    const sh = o.sheets.Engagements; sh.rows[0] = sh.rows[0].slice(0, 8); sh.maxc = 8;
    sh.rows.push(['09:00:00', '2026-12-12', '111', 'Ann Tan', 1, 'Email', '', 'old-x']);
    o.ctx.stationColsOk_ = false;
    const r = o.call({ action: 'sync', initData: initData(ann), events: [{ id: 'new-1', kind: 'eng', delta: 1, source: 'email', stations: ['mailroom'] }] });
    assert.ok(r.ok); assert.strictEqual(sh.maxc, 12); assert.strictEqual(sh.rows[0][8], 'Station 1: Christmas Gifts');
    assert.strictEqual(sh.rows[1][7], 'old-x'); assert.deepStrictEqual(JSON.parse(JSON.stringify(sh.rows.at(-1).slice(8))), ['', '', 1, '']);
  });
  check('an older engagement (no stations) taken back: -1 with no stations', () => {
    const o = makeGas(CODE, { members: { 111: 'member' } }); o.ctx.setup();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' }).format(new Date());
    o.sheets.Engagements.rows.push(['09:00:00', today, '111', 'Ann Tan', 1, 'Email', '', 'old-y']);
    const r = o.call({ action: 'sync', initData: initData(ann), events: [{ id: 'n-2', kind: 'eng', delta: -1, source: 'email' }] });
    assert.strictEqual(r.counts.eng, 0); assert.deepStrictEqual(JSON.parse(JSON.stringify(o.sheets.Engagements.rows.at(-1).slice(8))), ['', '', '', '']);
  });
  check('no crashes logged', () => assert.deepStrictEqual(h.errors, []));
}

console.log('Backend: prices');
{
  const h = makeGas(CODE, { members: { 111: 'member' } }); h.ctx.setup();
  check('no Prices tab yet: an empty list, no crash', () => { const r = h.call({ action: 'prices', initData: initData(ann) }); assert.ok(r.ok); assert.strictEqual(r.prices.length, 0); });
  check('Prices tab: rows come back cleaned ($ and commas, blanks as no offer, empty rows skipped)', () => {
    const sh = h.ctx.SpreadsheetApp.getActiveSpreadsheet().insertSheet('Prices');
    sh.rows.push(['Brand', 'Category', 'Product', 'RRP', 'Pop-up price', 'Voucher', 'Final price'],
      ['Sonos', 'Single unit', 'Arc Ultra', '$1,899', 1699, 50, 1649], ['Sonos', 'Single unit', 'Ace Ultra', 699, '', '', ''], ['', '', '', '', '', '', ''], ['Marshall', 'TWS', 'Minor IV', 199, 179, 0, 179]);
    const r = h.call({ action: 'prices', initData: initData(ann) });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.prices)), [['Sonos', 'Single unit', 'Arc Ultra', 1899, 1699, 50, 1649], ['Sonos', 'Single unit', 'Ace Ultra', 699, null, null, null], ['Marshall', 'TWS', 'Minor IV', 199, 179, 0, 179]]);
  });
  check('prices only for signed-in group members', () => {
    assert.strictEqual(h.call({ action: 'prices', initData: '' }).error, 'not_verified');
    assert.strictEqual(h.call({ action: 'prices', initData: initData({ id: 999, first_name: 'X' }) }).error, 'not_member');
  });
}

console.log('Backend: view as a promoter (admins only)');
{
  const h = makeGas(CODE, { props: { ADMINS: '111, 999' }, members: { 111: 'member', 555: 'member', 666: 'member' } }); h.ctx.setup();
  const boss = initData(ann), cy = initData({ id: 555, first_name: 'Cy' }), di = { id: 666, first_name: 'Di' };
  h.call({ action: 'profile', initData: cy, name: 'Cy', emoji: '🐝' });
  h.call({ action: 'sync', initData: cy, events: [{ id: 'v1', kind: 'eng', delta: 1, source: 'mall' }, { id: 'v2', kind: 'eng', delta: 1, source: 'email' },
    { id: 'v3', kind: 'sale', delta: 1, product: 'Sonos Era 100', colour: 'Black' }] });
  h.call({ action: 'init', initData: initData(di) });
  check('an admin gets the team list when signing in (A to Z, with emoji)', () => {
    const r = h.call({ action: 'init', initData: boss });
    assert.ok(r.admin); assert.deepStrictEqual(r.team.map((x) => [x.id, x.name, x.emoji]), [['111', 'Ann Tan', ''], ['555', 'Cy', '🐝'], ['666', 'Di', '']]);
  });
  check('a promoter who is not an admin gets no team list', () => { const r = h.call({ action: 'init', initData: cy }); assert.ok(r.ok); assert.ok(!r.admin && !r.team); });
  check('admin views a promoter: their today counts, sources and sold list, nothing of the admin', () => {
    const r = h.call({ action: 'viewas', initData: boss, id: '555' });
    assert.ok(r.ok); assert.strictEqual(r.name, 'Cy'); assert.strictEqual(r.emoji, '🐝');
    assert.deepStrictEqual(r.counts, { eng: 2, sales: 1 }); assert.deepStrictEqual(r.sources, { mall: 1, email: 1 });
    assert.deepStrictEqual(r.sold.map((x) => [x.product, x.colour, x.n]), [['Sonos Era 100', 'Black', 1]]); assert.ok(!('taken' in r));
  });
  check('viewing changes nothing in the sheet', () => {
    const before = JSON.stringify([h.sheets.Engagements.rows, h.sheets.Sales.rows, h.sheets.Promoters.rows]);
    h.call({ action: 'viewas', initData: boss, id: '666' });
    assert.strictEqual(JSON.stringify([h.sheets.Engagements.rows, h.sheets.Sales.rows, h.sheets.Promoters.rows]), before);
  });
  check('a promoter cannot view others', () => assert.strictEqual(h.call({ action: 'viewas', initData: cy, id: '111' }).error, 'not_admin'));
  check('unknown promoter: not found', () => assert.strictEqual(h.call({ action: 'viewas', initData: boss, id: '42' }).error, 'not_found'));
  check('no ADMINS set: nobody can view others', () => {
    const h2 = makeGas(CODE, { members: { 111: 'member' } }); h2.ctx.setup();
    assert.ok(!h2.call({ action: 'init', initData: boss }).admin);
    assert.strictEqual(h2.call({ action: 'viewas', initData: boss, id: '111' }).error, 'not_admin');
  });
}

console.log('Backend setup errors');
check('no BOT_TOKEN in Script Properties: "not set up"', () => { const g2 = makeGas(CODE, { props: { BOT_TOKEN: '' }, members: { 111: 'member' } }); assert.strictEqual(g2.call({ action: 'init', initData: initData(ann) }).error, 'not_configured'); });
check('no GROUP_ID: nobody gets in', () => { const g3 = makeGas(CODE, { props: { GROUP_ID: '' }, members: { 111: 'member' } }); assert.strictEqual(g3.call({ action: 'init', initData: initData(ann) }).error, 'not_member'); });
check('GET (opening the URL in a browser) answers, without data', () => { const o = JSON.parse(g.ctx.doGet().s); assert.ok(o.ok && !o.counts); });

console.log(`\nBackend: ${passed} passed, ${failed.length} failed`);
module.exports = { passed, failed };
if (require.main === module && failed.length) process.exit(1);
