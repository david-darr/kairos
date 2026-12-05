// Runs scripts/design-bench.cjs in Electron under the machine-wide Electron lock (data/electron.lock in the main
// checkout, the same folder lock scripts/run-electron-test.cjs takes): it waits while another run holds the lock and
// removes it only if this process made it. Arguments pass straight through to design-bench.cjs.
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function lockPath() {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: __dirname, encoding: 'utf8' }).trim();
    return path.join(path.dirname(common), 'data', 'electron.lock');
  } catch { return path.join(__dirname, '..', 'data', 'electron.lock'); }
}
function stale(lock) {
  try {
    const { pid } = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8'));
    try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
  } catch {
    try { return Date.now() - fs.statSync(lock).mtimeMs > 35 * 60000; } catch { return false; }
  }
}
const lock = lockPath();
let held = false, told = false;
fs.mkdirSync(path.dirname(lock), { recursive: true });
for (;;) {
  try { fs.mkdirSync(lock); held = true; fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString() })); break; }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (stale(lock)) { try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* another runner cleared it */ } continue; }
    if (!told) { console.log('Waiting for another Electron run to finish (' + lock + ').'); told = true; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  }
}
const release = () => { if (held) { try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ } held = false; } };
process.on('exit', release);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, () => { release(); process.exit(130); });
const result = spawnSync(require('../electron/node_modules/electron'), [path.join(__dirname, 'design-bench.cjs'), ...process.argv.slice(2)],
  { stdio: 'inherit', windowsHide: true, timeout: 60 * 60000 });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
