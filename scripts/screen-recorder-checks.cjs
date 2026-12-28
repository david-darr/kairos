// Real screen recordings for a film, through the app's own path (electron/screenRecorder.js, core/video_screen_recorder.py):
// made-up apps and Kairos's own demo in the closed, hidden window. Even movement by CSS, animation frames and timers, real clicks
// and typing, private and covered parts refused, nothing reaching the outside, nothing left after a stop or a hang.
// Run: node scripts/run-electron-test.cjs screen-recorder-checks [--only names,planner,scrolled,frames,demo,drawn,tiny,film,slow,stopped] [--keep folder] [--demo-steps json]
const { app, session, BrowserWindow, netLog } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { exitAfterFlush } = require('./electron-exit.cjs');
const worker = require('../electron/designRender');
const makes = require('../electron/makesFrameGuard');

const ROOT = path.join(__dirname, '..');
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(ROOT, 'data', 'screen-recorder-profile'), { removeAtExit: true }));
app.on('window-all-closed', () => {});
let backend, most = 0;
// Which of the made-up names of this run were looked up, the control name of Kairos's own session among them.
const nonce = crypto.randomBytes(5).toString('hex'), nameLog = path.join(os.tmpdir(), `kairos-recorder-names-${nonce}.json`);
async function namesLookedUp() {
  await session.defaultSession.resolveHost(`control-${nonce}.kdns.example.com`).catch(() => null);
  await netLog.stopLogging();
  const { constants, events } = JSON.parse(fs.readFileSync(nameLog, 'utf8'));
  fs.rmSync(nameLog, { force: true });
  const types = Object.fromEntries(Object.entries(constants.logEventTypes).map(([k, v]) => [v, k])), seen = new Set();
  for (const event of events) if (/^HOST_RESOLVER/.test(types[event.type] || '')) for (const [, name] of JSON.stringify(event.params || {}).matchAll(new RegExp(`([a-z]+)-${nonce}\\.kdns`, 'g'))) seen.add(name);
  return [...seen];
}
if (process.env.KAIROS_RECORDER_TALK) {       // to find out where a recording stands still
  const real = globalThis.fetch;
  globalThis.fetch = async (url, more) => { const answer = await real(url, more); console.log('worker:', String(url).split('/').slice(4).join('/'), answer.status, more?.headers?.['X-Kairos-Render-Error'] || ''); return answer; };
}
app.on('browser-window-created', (_event, win) => {
  most = Math.max(most, BrowserWindow.getAllWindows().length);
  if (process.env.KAIROS_RECORDER_TALK) {
    win.webContents.on('console-message', event => console.log('page:', event.level, String(event.message).slice(0, 200)));
    win.webContents.on('did-frame-finish-load', () => console.log('frames:', win.webContents.mainFrame.framesInSubtree.map(f => `${f.url.slice(0, 30)} in ${f.processId}`).join(' | ')));
    for (const name of ['did-finish-load', 'did-fail-load', 'render-process-gone']) win.webContents.on(name, (_e, ...rest) => console.log('page', name, JSON.stringify(rest).slice(0, 200)));
  }
});
function finish(code, message) {
  worker.stop();
  if (backend && backend.exitCode === null) backend.kill();
  (code ? console.error : console.log)(message);
  exitAfterFlush(code);
}
process.on('unhandledRejection', error => finish(1, error.stack));
setTimeout(() => finish(1, 'Screen recorder checks timed out'), Number(process.env.KAIROS_RECORDER_TALK) * 1000 || 900000);

app.whenReady().then(async () => {
  const port = await new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const at = s.address().port; s.close(() => done(at)); }); });
  const url = `http://127.0.0.1:${port}`, token = crypto.randomBytes(24).toString('hex');
  await makes.installMakesHost({ app, session, origin: url });
  const only = process.argv.indexOf('--only') < 0 ? null : process.argv[process.argv.indexOf('--only') + 1].split(','), watching = !only || only.includes('names');
  let names = null;
  if (watching) await netLog.startLogging(nameLog, { captureMode: 'default' });
  backend = spawn(path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
    ['-B', '-X', 'utf8', path.join(__dirname, 'screen_recorder_smoke.py'), '--port', String(port), ...process.argv.slice(2)],
    { cwd: ROOT, env: { ...process.env, KAIROS_RENDER_TOKEN: token, KAIROS_NAMES: nonce }, stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true });
  backend.stdout.on('data', part => { process.stdout.write(part); if (watching && !names && String(part).includes('NAMES RECORDED')) names = namesLookedUp(); });
  worker.start({ backendUrl: url, token });
  backend.on('exit', async code => {
    if (watching) {
      const seen = names ? await names : [];
      const right = seen.length === 1 && seen[0] === 'control';
      console.log(`${right ? 'ok  ' : 'FAIL'} no name written in a recorded app is looked up, and the log sees the control name: ${seen.join(', ') || 'nothing seen'}`);
      if (!right) code = code || 1;
    }
    const open = BrowserWindow.getAllWindows().length;
    if (open || most > 1) { console.error(`FAIL windows: ${open} left open, ${most} at once`); code = code || 1; }
    finish(code ? 1 : 0, code ? 'FAIL: screen recorder checks' : 'PASS: screen recorder checks');
  });
});
