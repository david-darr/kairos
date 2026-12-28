// Films on the same made-up briefs, without a style, with full freedom and with one named style, made the way Studio's Create makes
// them and rendered, with stills side by side. Real model calls on a signed-in CLI, so only with --send. Without it a stand-in answers.
//   node scripts/run-electron-test.cjs studio-direction-proof --keep <folder> [--send --model claude-opus-5-6] [--only tides-own-1,...]
// A film that is already in the folder is not made again. The backend half is studio_direction_proof.py; with --chat it is
// studio_chat_film_live.py: films with recordings, asked for in a chat in plain words (--only app,kairos).
const { app, session } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { exitAfterFlush } = require('./electron-exit.cjs');
const worker = require('../electron/designRender');
const makes = require('../electron/makesFrameGuard');

const ROOT = path.join(__dirname, '..');
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(ROOT, 'data', 'studio-direction-profile'), { removeAtExit: true }));
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, win) => win.webContents.on('console-message', event => { if (event.level === 'error') console.log('page:', String(event.message).slice(0, 300)); }));
let backend;
function finish(code, message) {
  worker.stop();
  if (backend && backend.exitCode === null) backend.kill();
  (code ? console.error : console.log)(message);
  exitAfterFlush(code);
}
process.on('unhandledRejection', error => finish(1, error.stack));

app.whenReady().then(async () => {
  const port = await new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const at = s.address().port; s.close(() => done(at)); }); });
  const url = `http://127.0.0.1:${port}`, token = crypto.randomBytes(24).toString('hex');
  await makes.installMakesHost({ app, session, origin: url });
  backend = spawn(path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
    ['-B', '-X', 'utf8', path.join(__dirname, process.argv.includes('--chat') ? 'studio_chat_film_live.py' : 'studio_direction_proof.py'), '--port', String(port), ...process.argv.slice(2)],
    { cwd: ROOT, env: { ...process.env, KAIROS_RENDER_TOKEN: token }, stdio: 'inherit', windowsHide: true });
  worker.start({ backendUrl: url, token });
  backend.on('exit', code => finish(code ? 1 : 0, code ? 'FAIL: studio direction proof' : 'PASS: studio direction proof'));
});
