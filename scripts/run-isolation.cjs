// Per-run folders and free ports for Electron suites (2026-12-10), so two runs side by side (two Electron test slots,
// scripts/electron-slots.cjs) never share a profile, an output folder or a port, even from the same worktree.
//
//   perRunDir(base)            `${base}-${pid}`; first removes the folders earlier runs left (`${base}-<pid>` whose
//                              process is gone). With { removeAtExit: true } (a profile) it also removes its own at exit.
//   freePortsSync(n)           n distinct free loopback ports, none next to another (a port reserved as "port + 1",
//                              electron/browser-browse.js kairosPorts, never lands on another), known before any URL
//                              is built from them. Works under plain Node and in Electron's main process.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

function sweep(base) {
  const parent = path.dirname(base), stem = path.basename(base);
  let names = [];
  try { names = fs.readdirSync(parent); } catch { return; }
  const pattern = new RegExp('^' + stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-(\\d+)$');
  for (const name of names) {
    const match = name.match(pattern);
    if (!match || Number(match[1]) === process.pid || pidAlive(Number(match[1]))) continue;
    try { fs.rmSync(path.join(parent, name), { recursive: true, force: true, maxRetries: 2 }); } catch { /* in use; next run */ }
  }
}

function perRunDir(base, { removeAtExit = false } = {}) {
  sweep(base);
  const dir = `${base}-${process.pid}`;
  if (removeAtExit) process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still in use; the next run's sweep */ } });
  return dir;
}

const PORTS_CHILD = `const net = require('node:net'); const n = Number(process.argv[1]); const servers = [], ports = [];
for (let i = 0; i < n; i++) { const s = net.createServer(); servers.push(s);
  s.listen(0, '127.0.0.1', () => { ports.push(s.address().port); if (ports.length === n) { process.stdout.write(JSON.stringify(ports)); servers.forEach(x => x.close()); } }); }`;

function freePortsSync(count) {
  // All held open at once in a child, so they are distinct; ask for extra so adjacent ones can be skipped.
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const offered = JSON.parse(execFileSync(process.execPath, ['-e', PORTS_CHILD, String(count * 4)], { env, encoding: 'utf8', windowsHide: true }));
  const chosen = [];
  for (const port of offered) {
    if (chosen.length === count) break;
    if (chosen.every(p => Math.abs(p - port) > 1)) chosen.push(port);
  }
  if (chosen.length < count) throw new Error(`freePortsSync: could not find ${count} free ports apart (got ${offered.join(', ')})`);
  return chosen;
}

module.exports = { perRunDir, freePortsSync };
