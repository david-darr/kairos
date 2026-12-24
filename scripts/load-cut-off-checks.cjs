// A first page load cut off is not "Kairos couldn't start" (2026-12-10, David saw the box when a check quit the app
// while its first page still loaded). Real Electron loads, cut off the ways the app meets them, and the real
// rejections given to electron/load-errors.js, the rule electron/main.js applies to its first load:
//   - the window closes (or the app quits) while the page loads: ERR_FAILED from the stopped load, cut off
//   - another navigation takes over (a reload, the page's own redirect): ERR_ABORTED, cut off
//   - nothing answers at the address, the window still open: a real failure, still reported
//
//   node scripts/run-electron-test.cjs load-cut-off-checks
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { exitAfterFlush } = require('./electron-exit.cjs');
const { isCutOffLoad } = require('../electron/load-errors.js');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const rejection = promise => promise.then(() => null, error => error);
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// Closing the only window must not end the run (Electron quits on the last window by default), and an exit before the
// verdict is a failure, never a silent pass.
app.on('window-all-closed', () => {});
let verdict = false;
process.on('exit', code => { if (!verdict && code === 0) { console.error('FAIL: ended before the verdict'); process.exitCode = 1; } });

app.whenReady().then(async () => {
  let failed = false;
  const check = (value, message) => { assert.ok(value, message); console.log(`ok - ${message}`); };
  const held = [];
  const slow = http.createServer((req, res) => { held.push(res); });   // answers nothing: the load stays in progress
  const port = await listen(slow);
  const url = `http://127.0.0.1:${port}/`;
  try {
    let win = new BrowserWindow({ show: false });
    let pending = rejection(win.loadURL(url));
    await sleep(500);
    win.destroy();
    let error = await pending;
    check(error && /^ERR_/.test(error.code), `closing the window mid-load rejects the load (${error && error.code})`);
    check(isCutOffLoad(error, { windowGone: win.isDestroyed() }), 'and that is a cut-off load, not "couldn\'t start"');

    win = new BrowserWindow({ show: false });
    pending = rejection(win.loadURL(url));
    await sleep(500);
    await win.loadURL('data:text/html,<p>next</p>');
    error = await pending;
    check(error && error.code === 'ERR_ABORTED', `another navigation taking over rejects the first load (${error && error.code})`);
    check(isCutOffLoad(error, { windowGone: win.isDestroyed() }), 'and that is a cut-off load too');

    const closed = net.createServer();
    const deadPort = await listen(closed);
    await new Promise(resolve => closed.close(resolve));
    error = await rejection(win.loadURL(`http://127.0.0.1:${deadPort}/`));
    check(error && /^ERR_/.test(error.code) && error.code !== 'ERR_ABORTED', `nothing at the address rejects the load (${error && error.code})`);
    check(!isCutOffLoad(error, { windowGone: win.isDestroyed() }), 'and that is a real failure, still reported');
    check(!isCutOffLoad(new Error('tray icon missing'), { windowGone: true }), 'an error that is not a page load is always reported');
    win.destroy();
    const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const first = main.slice(main.indexOf('await win.loadURL(require("./lastAddress")') - 300, main.indexOf('await win.loadURL(require("./lastAddress")') + 700);
    check(/try \{\s*await win\.loadURL/.test(first) && /isCutOffLoad\(err, \{ windowGone: win\.isDestroyed\(\), quitting: isQuitting \}\)/.test(first),
      'main.js gives its first load\'s rejection to this rule before reporting anything');
  } catch (error) {
    failed = true;
    console.error(`FAIL: ${error.stack || error.message}`);
  } finally {
    for (const res of held) res.destroy();
    slow.close();
  }
  verdict = true;
  console.log(failed ? 'FAILED' : 'PASS: a cut-off first load is told from a real failure');
  exitAfterFlush(failed ? 1 : 0);
});
