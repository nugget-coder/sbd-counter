// The whole suite: backend, static checks, then the browser end-to-end tests (run several times to catch flaky timing).
// Usage: node tests/run-all.js [rounds]   (default 3 rounds of end-to-end)
const { spawnSync } = require('child_process'), path = require('path');
const rounds = +process.argv[2] || 3; const results = [];
function run(label, file) {
  const t = Date.now(); const r = spawnSync(process.execPath, [path.join(__dirname, file)], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  const tail = (r.stdout || '').trim().split('\n').pop();
  results.push({ label, ok: r.status === 0, tail, secs: ((Date.now() - t) / 1000).toFixed(1) });
  if (r.status !== 0) process.stdout.write(r.stdout + r.stderr);
}
run('Backend', 'backend.test.js');
run('Static', 'static.test.js');
for (let i = 1; i <= rounds; i++) run('End-to-end round ' + i, 'e2e.test.js');
run('Live backend', 'live.test.js');
console.log('\nSuite results');
results.forEach((r) => console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.label.padEnd(20)} ${r.tail}  (${r.secs}s)`));
const bad = results.filter((r) => !r.ok).length;
console.log(bad ? `\n${bad} part(s) failed` : '\nEverything passed');
process.exit(bad ? 1 : 0);
