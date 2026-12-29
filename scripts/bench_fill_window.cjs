// Fill-the-window bench (2.4.0 Chats item 6, audit row 37): how steady the Workspace's grow-to-fill animation is, at 100% and at
// 200% zoom. Not a test; it measures and prints (and writes JSON with --out).
//
//   node scripts/bench_fill_window.cjs [--out file.json] [--runs 12]        (run with the repo's Electron; takes one test slot)
//
// It loads the REAL chat-workspace-fill.css and the real `cw-grow` keyframes on a layout of the filled card (the 250 px scope column,
// the editor, the 330 px notes column, with its narrow-window rules: Designs/Chats "6. Desktop states"), toggles the `cw-growing` class as chatWorkspaceFill.js does,
// and reads every frame of the 380 ms animation through requestAnimationFrame. Reported per zoom:
//   frames      frames drawn in the animation window, and the share later than 1.5 frames (dropped)
//   worst       the longest gap between two frames (ms)
//   drift       how far the card's right edge and the scope column's left edge are from where the layout says, after it settles (px;
//               must be 0 at 100% and within half a device pixel at 200%)
//   zoom        the same read after setZoomFactor(2): the three columns still fit the window, the editor never goes under 0 px
// The numbers are for THIS computer's GPU and display and are not a pass mark on another; the ones recorded for the audit are in
// the notes (results-gaps-chats.md). The real app in a full chat is a separate run (ui-smoke --desktop-states-only).
const { app, BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');
const fs = require('node:fs');
const path = require('node:path');
const slots = require('./electron-slots.cjs');
const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : fallback; };
const RUNS = Number(arg('runs', 12)), OUT = arg('out', '');
const css = fs.readFileSync(path.join(root, 'static/css/chat-workspace-fill.css'), 'utf8');
const page = `<!doctype html><meta charset="utf-8"><style>${css}
html,body{margin:0;height:100%;background:#1b1713;font:13px system-ui}
#frame{position:fixed;inset:0;display:flex;gap:12px;padding:12px;box-sizing:border-box}
#chat{flex:1;min-width:0;background:#26201a;border-radius:12px}
.chat-side-panel{flex:none;width:calc(100% - 24px);height:100%;background:#2d261f;border-radius:12px;position:relative;display:flex}
.cw-root{flex:1;min-width:0;height:100%}
.cw-changes{background:#352d25}.cw-pane:not(.cw-changes){background:#3d342b;min-width:0}.cw-full-side{background:#352d25}
</style><div id="frame"><div id="chat"></div><div class="chat-side-panel" id="panel"><div class="cw-root cw-full" data-mode="files"><div class="cw-changes" id="scope"></div><div class="cw-pane" id="editor"></div><div class="cw-full-side" id="notes"></div></div></div></div>`;

async function measure(win) {
  return win.webContents.executeJavaScript(`new Promise(resolve => {
    const panel = document.getElementById('panel'), frames = [];
    let last = performance.now(); const start = last;
    panel.classList.remove('cw-growing'); void panel.offsetWidth; panel.classList.add('cw-growing');
    const tick = now => { frames.push(now - last); last = now; if (now - start < 460) requestAnimationFrame(tick); else finish(); };
    const finish = () => {
      panel.classList.remove('cw-growing');
      const p = panel.getBoundingClientRect(), s = document.getElementById('scope').getBoundingClientRect(), e = document.getElementById('editor').getBoundingClientRect();
      const n = document.getElementById('notes').getBoundingClientRect();
      resolve({ frames, right: p.right, innerWidth, scopeLeft: s.left, panelLeft: p.left, editorW: e.width, notesRight: n.right });
    };
    requestAnimationFrame(tick);
  })`);
}
const stats = (runs, label, zoom) => {
  const gaps = runs.flatMap(r => r.frames.slice(1)), budget = 1000 / 60;
  const dropped = gaps.filter(g => g > budget * 1.5).length;
  const drift = Math.max(...runs.map(r => Math.max(Math.abs(r.right - (r.innerWidth - 12)), Math.abs(r.scopeLeft - (r.panelLeft)))));
  return { label, zoom, frames: gaps.length, dropped, droppedShare: +(dropped / Math.max(1, gaps.length)).toFixed(4), worstMs: +Math.max(...gaps).toFixed(1),
    meanMs: +(gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length)).toFixed(2), driftPx: +drift.toFixed(2), editorMinPx: +Math.min(...runs.map(r => r.editorW)).toFixed(1),
    columnsFit: runs.every(r => r.notesRight <= r.innerWidth + 0.5 && r.editorW > 0) };
};
app.whenReady().then(async () => {
  slots.takeSlots({ suite: 'bench_fill_window' });
  const results = [];
  try {
    const win = new BrowserWindow({ width: 1440, height: 900, show: true, opacity: 0, x: 40, y: 40, focusable: false, webPreferences: { backgroundThrottling: false } });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
    for (const zoom of [1, 2]) {
      win.webContents.setZoomFactor(zoom); await new Promise(r => setTimeout(r, 400));
      const runs = [];
      for (let i = 0; i < RUNS; i++) { runs.push(await measure(win)); await new Promise(r => setTimeout(r, 120)); }
      results.push(stats(runs, zoom === 1 ? '100%' : '200% zoom', zoom));
    }
  } finally { slots.releaseSlots(); }
  const report = { when: new Date().toISOString(), electron: process.versions.electron, runs: RUNS, results };
  console.log(JSON.stringify(report, null, 1));
  if (OUT) { fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(report, null, 1)); }
  app.exit(results.every(r => r.columnsFit) ? 0 : 1);
}).catch(error => { slots.releaseSlots(); console.error(error); app.exit(1); });
