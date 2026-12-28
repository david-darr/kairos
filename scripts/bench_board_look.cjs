// How long a model waits for its picture of a board: bench_board_look.py with the app's real render window.
//   node scripts/bench_board_look.cjs [--runs 7] [--root <another checkout, to compare>]
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const flag = (name, other) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : other; };
const root = path.resolve(flag('--root', path.join(__dirname, '..')));
if (!process.versions.electron) {
  const slots = require('./electron-slots.cjs');
  slots.takeSlots({ suite: 'bench_board_look' });
  const run = spawnSync(require('../electron/node_modules/electron'), [__filename, ...args], { stdio: 'inherit', windowsHide: true, timeout: 110000 });
  slots.releaseSlots();
  process.exitCode = run.status ?? 1;
} else {
  const { app } = require('electron');
  const worker = require(path.join(root, 'electron', 'designRender'));
  const token = require('node:crypto').randomBytes(24).toString('hex');
  app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(__dirname, '..', 'data', 'board-look-bench'), { removeAtExit: true }));
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const port = await new Promise(resolve => { const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
    const python = path.join(__dirname, '..', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const backend = spawn(python, ['-B', '-X', 'utf8', path.join(__dirname, 'bench_board_look.py'), '--port', String(port), '--root', root, '--runs', flag('--runs', '7')],
      { env: { ...process.env, KAIROS_RENDER_TOKEN: token }, stdio: 'inherit', windowsHide: true });
    const ended = new Promise(resolve => backend.on('exit', resolve));
    process.on('exit', () => backend.kill());
    for (let i = 0; i < 200; i++) { try { await fetch(`http://127.0.0.1:${port}/static/css/style.css`); break; } catch { await new Promise(r => setTimeout(r, 150)); } }
    worker.start({ backendUrl: `http://127.0.0.1:${port}`, token });
    const code = await ended;
    worker.stop();
    require('./electron-exit.cjs').exitAfterFlush(code ?? 1);
  });
}
