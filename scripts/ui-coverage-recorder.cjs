// What each ui-smoke unit actually uses of the files every screen loads at start (2.4.0, David 2026-12-16: "fix the
// test mapping first"). ui-smoke.cjs --record-coverage=<file> already lists the files a unit loads; every unit loads
// the ~260 start-up files (prompt-bar.css, views/chat.js), so that list cannot narrow a change to them. This records,
// for each window of the run:
//   js:     the lines of each start-up script that ran (Chromium's precise code coverage, block level);
//   tokens: every class, id, tag and short attribute value the page's DOM held at any moment, so a changed CSS rule
//           (old or new) picks the units whose pages could have matched its selector (scripts/test_changed.py).
// Written beside the file list as <file>.detail.json. Recording only: a normal run never loads this module.
//
// Code coverage is read every second, before each navigation and at the end; a page dropped between two reads loses
// at most that slice. test_changed.py treats changed lines no unit was seen running as unmapped (the old, wider
// choice), so a lost slice can widen a selection, never narrow it. DOM tokens are sent from the page as they appear
// (a CDP binding), so a reload loses none of them.
const fs = require('fs');
const path = require('path');

// Loaded as an extra preload (session.registerPreloadScript), so it runs in each window's main frame before the page's
// own scripts, and never in a sub-frame: as a page script it was added to sandboxed frames too, whose "Blocked script
// execution" errors failed the checks that count renderer errors (2026-12-16). It reports through IPC.
const RECORDER = `const send = payload => require('electron').ipcRenderer.send('__kcov', payload);
(() => {
  if (window.__kcovOn) return; window.__kcovOn = true;
  const seen = new Set(); let batch = [];
  const flush = () => { if (batch.length) { try { send(JSON.stringify(batch)); } catch {} batch = []; } };
  const add = t => { if (t && t.length <= 80 && !seen.has(t)) { seen.add(t); batch.push(t); } };
  const note = el => {
    if (el.nodeType !== 1) return;
    add('<' + el.localName);
    for (const a of el.attributes) {
      if (a.name === 'class') { for (const c of el.classList) add('.' + c); }
      else if (a.name === 'id') add('#' + a.value);
      else if (a.name !== 'style') { add('@' + a.name); if (a.value.length <= 60) add('@' + a.name + '=' + a.value); }
    }
  };
  const walk = root => { note(root); if (root.querySelectorAll) for (const el of root.querySelectorAll('*')) note(el); if (root.shadowRoot) walk(root.shadowRoot); };
  let queued = false;
  const later = () => { if (!queued) { queued = true; queueMicrotask(() => { queued = false; flush(); }); } };
  new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'attributes') note(m.target);
      else for (const n of m.addedNodes) if (n.nodeType === 1) walk(n);
    }
    later();
  }).observe(document, { subtree: true, childList: true, attributes: true });
  const start = () => { walk(document.documentElement); flush(); };
  if (document.documentElement) start(); else document.addEventListener('readystatechange', start, { once: true });
})();`;

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}
function lineOf(starts, offset) {  // 1-based
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

// root: the checkout; base: the app's origin (http://127.0.0.1:port); detailFile: where to write; app: Electron's app,
// whose new windows are recorded too. Lines are recorded for every static/ and tabs/ script; test_changed.py keeps
// those of the start-up files.
function createRecorder({ root, base, detailFile, app, fresh = true }) {
  // A split full run's later parts add to what the earlier parts wrote.
  const prior = !fresh && fs.existsSync(detailFile) ? JSON.parse(fs.readFileSync(detailFile, 'utf8')) : { js: {}, tokens: [] };
  const ran = new Map();      // file -> Set of line numbers that ran
  for (const [file, ranges] of Object.entries(prior.js || {})) { const s = new Set(); for (const [a, b] of ranges) for (let l = a; l <= b; l++) s.add(l); ran.set(file, s); }
  const tokens = new Set(prior.tokens || []);
  const sources = new Map();  // file -> { text, starts }
  const attached = new Set();
  const attaching = new Map();  // webContents -> its attach, so a second caller waits for the first
  const source = file => {
    if (!sources.has(file)) {
      let text = null; try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch {}
      sources.set(file, text === null ? null : { text, starts: lineStarts(text) });
    }
    return sources.get(file);
  };
  const fileOf = url => {
    if (!url || !url.startsWith(base + '/')) return null;
    const file = decodeURIComponent(new URL(url).pathname).replace(/^\//, '');
    return /^(static|tabs)\/.+\.m?js$/.test(file) ? file : null;
  };
  const absorb = result => {
    for (const script of result || []) {
      const file = fileOf(script.url); if (!file) continue;
      const src = source(file); if (!src) continue;
      // Innermost range wins (V8 block coverage: a function's range first, then its blocks, nested ranges later).
      const state = new Int8Array(src.text.length + 1);
      for (const fn of script.functions) for (const r of fn.ranges) state.fill(r.count > 0 ? 1 : 2, r.startOffset, Math.min(r.endOffset, src.text.length));
      let lines = ran.get(file); if (!lines) ran.set(file, lines = new Set());
      for (let i = 0; i < state.length; i++) if (state[i] === 1) {
        const line = lineOf(src.starts, i); lines.add(line);
        const next = src.starts[line] ?? state.length; i = next - 1;  // the rest of this line counts already
      }
    }
  };
  // A CDP command to a window with no page yet waits until it has one: never let one window hold up another, or the end.
  const send = (wc, method, params) => Promise.race([wc.debugger.sendCommand(method, params),
    new Promise((_, no) => setTimeout(() => no(new Error(method + ' timed out')), 5000))]);
  let incomplete = false;  // a window whose start-up code ran before recording began: test_changed.py always picks the unit
  const armed = new Map();  // webContents -> the renderer process its coverage was started in
  const chains = new Map();
  const take = wc => {
    const next = (chains.get(wc) || Promise.resolve()).then(async () => {
      if (wc.isDestroyed() || !armed.has(wc)) return;
      const pid = wc.getOSProcessId();
      if (pid !== armed.get(wc)) {
        // A navigation moved the page to another renderer process: its coverage started over, after its start-up ran.
        incomplete = true; armed.set(wc, pid);
        await send(wc, 'Profiler.enable').catch(() => {});
        await send(wc, 'Profiler.startPreciseCoverage', { callCount: false, detailed: true }).catch(() => {});
        if (process.env.KCOV_DEBUG) console.log('(kcov: renderer changed, re-armed', wc.id, ')');
        return;
      }
      try { absorb((await send(wc, 'Profiler.takePreciseCoverage')).result); }
      catch (error) { if (process.env.KCOV_DEBUG) console.log('(kcov take failed', error.message, ')'); }
    });
    chains.set(wc, next);
    return next;
  };
  const attach = (wc, { main = false } = {}) => {
    if (!['window', 'offscreen'].includes(wc.getType())) return Promise.resolve();  // the test windows are offscreen
    if (!attaching.has(wc)) attaching.set(wc, start(wc, main).catch(error => { incomplete = true; console.log(`(coverage recorder: ${error.message})`); }));
    return attaching.get(wc);
  };
  // The main window is attached on a blank page, before the app loads (ui-smoke.cjs). Any other window a check opens is
  // attached as it is made, so its first page may run before recording starts: the unit is marked incomplete.
  const start = async (wc, main) => {
    if (!main) incomplete = true;
    attached.add(wc);
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    await send(wc, 'Profiler.enable');
    await send(wc, 'Profiler.startPreciseCoverage', { callCount: false, detailed: true });
    armed.set(wc, wc.getOSProcessId());
    if (process.env.KCOV_DEBUG) console.log('(kcov attached', wc.id, wc.getURL(), ')');
    wc.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) take(wc); });
    wc.once('destroyed', () => { attached.delete(wc); attaching.delete(wc); armed.delete(wc); chains.delete(wc); });
  };
  // Other windows (a second app window, a pop-out) once they exist; the main window is attached by ui-smoke.cjs.
  let mainWindow = null;
  // The page tokens: the preload above, for every session's windows, read here.
  const { ipcMain, session } = require('electron');
  const preload = path.join(require('os').tmpdir(), `kairos-kcov-${process.pid}.js`);
  fs.writeFileSync(preload, RECORDER);
  const register = ses => { try { ses.registerPreloadScript({ type: 'frame', id: 'kairos-kcov', filePath: preload }); } catch (error) { incomplete = true; console.log(`(coverage recorder: ${error.message})`); } };
  register(session.defaultSession);
  app.on('session-created', register);
  ipcMain.on('__kcov', (_event, payload) => { try { for (const t of JSON.parse(payload)) tokens.add(t); } catch {} });
  app.on('web-contents-created', (_e, wc) => { setTimeout(() => { if (wc !== mainWindow && !wc.isDestroyed()) attach(wc); }, 0); });
  let finished = null;
  const timer = setInterval(() => { for (const wc of attached) take(wc); }, 1000);
  const write = () => {
    const js = {};
    for (const [file, set] of [...ran].sort()) {
      const lines = [...set].sort((a, b) => a - b), out = [];
      for (const l of lines) { const last = out[out.length - 1]; if (last && last[1] === l - 1) last[1] = l; else out.push([l, l]); }
      js[file] = out;
    }
    fs.writeFileSync(detailFile, JSON.stringify({ js, tokens: [...tokens].sort(), incomplete: incomplete || !!prior.incomplete }));
  };
  return {
    // Name the main window as soon as it exists (before anything awaits), then attach it once it has a blank page.
    setMain: wc => { mainWindow = wc; },
    attachMain: wc => { mainWindow = wc; return attach(wc, { main: true }); },
    // Before the window closes: one last read of every window, then the file.
    finish() {
      return finished ||= (async () => {
        clearInterval(timer);
        await Promise.all([...attached].map(take));
        write();
        try { fs.unlinkSync(preload); } catch {}
      })();
    },
  };
}

module.exports = { createRecorder, RECORDER };
