// Static checks on what gets deployed: accessibility basics, no secrets, sizes, and that tests/backend aren't served.
const fs = require('fs'), path = require('path'), assert = require('assert'), { execSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
let passed = 0; const failed = [];
function check(name, fn) { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); } }
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const tracked = execSync('git ls-files -co --exclude-standard', { cwd: ROOT }).toString().trim().split('\n');

console.log('Static checks');
check('every image has alt text', () => { const bad = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/\balt="/.test(t)); assert.deepStrictEqual(bad, []); });
check('every icon-only button has a label', () => {
  const bad = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].filter((m) => !/aria-label=/.test(m[1]) && !m[2].replace(/<[^>]+>/g, '').replace(/\$\{[^}]*\}/g, 'x').trim()).map((m) => m[0].slice(0, 80));
  assert.deepStrictEqual(bad, []);
});
check('the page has a language, a title and the mobile viewport', () => { assert.match(html, /<html lang="en">/); assert.match(html, /<title>[^<]+<\/title>/); assert.match(html, /name="viewport"/); });
check('the app and the backend accept exactly the same emojis', () => {
  const gs = fs.readFileSync(path.join(ROOT, 'backend', 'Code.gs'), 'utf8');
  const chars = (t) => (/\^\(\?:\[\\p\{Extended_Pictographic\}[^\n]*?\$\/u/.exec(t) || [''])[0], look = (t) => (/\\p\{Emoji_Presentation\}\|\\uFE0F\|\\p\{Regional_Indicator\}\{2\}/.exec(t) || [''])[0];
  assert.ok(chars(html) && chars(html) === chars(gs), 'character rule differs'); assert.ok(look(html) && look(html) === look(gs), 'emoji-look rule differs');
  assert.match(html, /length <= 16/); assert.match(gs, /length > 16/);
});
check('search engines are told not to index it', () => { assert.match(html, /noindex/); assert.match(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'), /noindex/); });
check('no bot token, API key or password anywhere in the repo', () => {
  const pat = /\b\d{8,10}:[A-Za-z0-9_-]{35}\b|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|password\s*[:=]\s*['"][^'"]+/;
  const hits = tracked.filter((f) => /\.(js|gs|html|json|md|txt)$/.test(f) && f !== 'thumbs.json').filter((f) => pat.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepStrictEqual(hits, []);
});
check('the backend reads the token only from Script Properties', () => { const gs = fs.readFileSync(path.join(ROOT, 'backend/Code.gs'), 'utf8'); assert.match(gs, /getProperty\('BOT_TOKEN'\)/); });
check('.env files are git-ignored', () => assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^\.env$/m));
check('tests and backend source are not published by Vercel', () => { const v = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8'); assert.match(v, /^tests\/?$/m); assert.match(v, /^backend\/?$/m); });
check('no customer personal data fields in the app or sheet tabs', () => {
  const gs = fs.readFileSync(path.join(ROOT, 'backend/Code.gs'), 'utf8');
  assert.ok(!/phone|email address|nric|passport|address/i.test(gs.match(/var TABS = \{[\s\S]*?\};/)[0]));
});
check('no prices or commission in the app', () => assert.ok(!/\$\s?\d{2,}|commission|S\$/i.test(html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\$\{/g, ''))));
check('page weight is reasonable for a phone on mall Wi-Fi (< 1.2 MB before photos are cached)', () => {
  const files = ['index.html', 'config.js', 'mailroom.js', 'thumbs.json', 'landmark-bg.jpg', 'popup-poster.jpg', 'floor-a.jpg', 'floor-b.jpg'];
  const kb = files.reduce((a, f) => a + fs.statSync(path.join(ROOT, f)).size, 0) / 1024;
  console.log('      total ' + Math.round(kb) + ' KB'); assert.ok(kb < 1200);
});
console.log(`\nStatic: ${passed} passed, ${failed.length} failed`);
module.exports = { passed, failed };
if (require.main === module && failed.length) process.exit(1);
