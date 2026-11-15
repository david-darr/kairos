// Flat people, in Electron (Flat People Characters build spec, unit 6): the starters' reference sheets drawn by the real
// sheet page (sheet.html + sheet.js through rig.js) and a scene frame drawn by the real player (engine.js + scene.js), then
// measured by the real sheet-match checks (core/character_checks.sheet_metrics and frame_notes) in Python.
// Standalone: node scripts/flat-people-checks.cjs (or give this file to Electron). The caller holds the shared Electron
// lock (data/electron.lock in the main checkout); this suite never takes or removes it.
// Writes data/ui-review/flat-<name>-sheet.png and flat-scene-<t>.png (FLAT_SHEETS_DIR also gets the sheets).
// Reference Video Styles (unit 3): three shaped variants (new head, eye, nose, mouth, hair, cut, limb and hand fields) get
// their sheets drawn and checked the same way.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const binary = process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(binary, [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 300000 });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, session } = require('electron');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const output = path.join(root, 'data/ui-review');
const python = [path.join(root, '.venv/Scripts/python.exe'), path.join(root, '.venv/bin/python')].find(p => fs.existsSync(p)) || 'python';
const py = (code, input) => {
  const r = spawnSync(python, ['-B', '-X', 'utf8', '-c', code], { cwd: root, input, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, PYTHONPATH: root } });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
};
// The starters and the sheet layout, from the store itself.
const setup = py(`import json
from core import character_store as cs, character_sheet
shaped = [cs.starter_flat("round", name="Shaped Ada", outfit={"hair_style": "afro", "top_style": "sweater"},
                         shape={"head_shape": "round", "head_size": 1.25, "eye_style": "oval", "nose_style": "round", "mouth_style": "wide",
                                "top_cut": "boxy", "bottom_style": "skirt", "limb_thickness": .8, "hand_style": "round"}),
          cs.starter_flat("triangle", name="Shaped Kit", outfit={"hair_style": "spiky", "top_style": "tee"},
                         shape={"head_shape": "square", "head_size": .9, "eye_style": "none", "nose_style": "line", "mouth_style": "small",
                                "top_cut": "fitted", "bottom_style": "shorts", "limb_thickness": 1.4}),
          cs.starter_flat("square", name="Shaped Bolt", shape={"head_shape": "dome", "head_size": 1.15, "eye_style": "bar", "mouth_style": "grille",
                                                               "antenna": "twin", "body_shape": "barrel", "limb_thickness": 1.5, "hand_style": "claw"})]
print(json.dumps({"layout": character_sheet.LAYOUT, "specs": [cs.starter_flat(f) for f in ("round", "triangle", "square")] + shaped}))`);
const ids = setup.specs.map((_, i) => 'a' + String(i + 1).padStart(11, '0'));
const characters = Object.fromEntries(setup.specs.map((spec, i) => [ids[i], { version: 1, spec }]));
const project = { id: 'flat-check', title: 'Flat people', bpm: 120, fps: 30, aspects: ['16:9'], palette: 'paper', characters, beats: [
  { id: 'talk', kind: 'scene', seconds: 3, spoken: { mouth: 'XXAAEEOOMMFFAAEEOOXX' }, scene: { setting: 'room', shot: 'medium', cast: [
    { character: ids[0], x: .22, action: 'wave', expression: 'happy', speaking: true },
    { character: ids[2], x: .5, action: 'nod', expression: 'neutral', view: 'three_quarter' },
    { character: ids[1], x: .78, action: 'point', expression: 'thinking', view: 'three_quarter', facing: 'left' }] } },
  { id: 'wide', kind: 'scene', seconds: 3, scene: { setting: 'city', shot: 'wide', cast: [
    { character: ids[1], x: .3, action: 'idle' }, { character: ids[2], x: .7, action: 'jump' }] } },
  { id: 'shaped', kind: 'scene', seconds: 3, spoken: { mouth: 'XXAAEEOOMMFFAAEEOOXX' }, scene: { setting: 'meadow', shot: 'medium', cast: [
    { character: ids[3], x: .25, action: 'wave', expression: 'happy', speaking: true }, { character: ids[4], x: .5, action: 'idle', view: 'three_quarter' },
    { character: ids[5], x: .76, action: 'nod', view: 'three_quarter', facing: 'left' }] } },
  { id: 'end', kind: 'end', bars: 1, text: 'Flat people' }] };
const tokens = { '--ds-bg': '#fbf3f6', '--ds-surface': '#ffffff', '--ds-text': '#3b2a3f', '--ds-text-dim': '#6e5a72', '--ds-accent': '#a54a7c', '--ds-accent-2': '#8fb9a8',
  '--ds-on-accent': '#ffffff', '--ds-font-display': 'Georgia, serif', '--ds-font-sans': 'Arial, sans-serif', '--ds-radius-m': '20px', '--ds-label-case': 'none', '--ds-display-weight': '500' };
const player = fs.readFileSync(path.join(root, 'static/motion/player.html'), 'utf8');
const sheet = fs.readFileSync(path.join(root, 'static/motion/sheet.html'), 'utf8');
function serve(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/player') {
    res.setHeader('Content-Type', 'text/html');
    res.end(player.replace('<!--KD-TOKENS-->', `<style>:root{${Object.entries(tokens).map(([k, v]) => `${k}:${v}`).join(';')}}</style>`)
      .replace('<!--KD-PROJECT-->', `<script type="application/json" id="kd-project">${JSON.stringify(project).replace(/</g, '\\u003c')}</script>`)); return;
  }
  const sheetMatch = /^\/sheet\/(\d+)$/.exec(url.pathname);
  if (sheetMatch) {
    const data = { spec: setup.specs[+sheetMatch[1]], layout: setup.layout, version: 1, status: 'draft' };
    res.setHeader('Content-Type', 'text/html');
    res.end(sheet.replace('<!--KD-SHEET-->', `<script type="application/json" id="kd-sheet-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`)); return;
  }
  const name = path.posix.basename(url.pathname);
  if (url.pathname === `/static/motion/${name}` && /^[a-z0-9]+\.js$/.test(name) && fs.existsSync(path.join(root, 'static/motion', name))) {
    res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(path.join(root, 'static/motion', name))); return;
  }
  res.writeHead(404); res.end();
}
let win, server;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
app.setPath('userData', path.join(output, `flat-profile-${process.pid}`));
app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  server = http.createServer(serve); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith(base + '/') && !details.url.startsWith('data:') && details.url !== 'about:blank' }));
  win = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  const js = code => win.webContents.executeJavaScript(code);
  const png = async selector => Buffer.from((await js(`document.querySelector(${JSON.stringify(selector)}).toDataURL('image/png')`)).split(',')[1], 'base64');
  // 1. The sheets: drawn by the real sheet page, measured by the real sheet check.
  const sheets = [];
  for (const [i, spec] of setup.specs.entries()) {
    await win.loadURL(`${base}/sheet/${i}`);
    for (let n = 0; n < 200 && !await js('!!document.body.dataset.ready || !!document.body.dataset.error'); n++) await pause(25);
    assert.equal(await js('document.body.dataset.error || ""'), '', `${spec.name}: the sheet page drew without an error`);
    const file = path.join(output, `flat-${spec.name.toLowerCase()}-sheet.png`);
    fs.writeFileSync(file, await png('#kd-sheet'));
    if (process.env.FLAT_SHEETS_DIR) { fs.mkdirSync(process.env.FLAT_SHEETS_DIR, { recursive: true }); fs.copyFileSync(file, path.join(process.env.FLAT_SHEETS_DIR, path.basename(file))); }
    sheets.push(file);
  }
  const metrics = py(`import json, sys
from core import character_checks, character_sheet
data = json.loads(sys.stdin.read())
print(json.dumps([character_checks.sheet_metrics(open(f, "rb").read(), s, character_sheet.LAYOUT) for f, s in zip(data["files"], data["specs"])], default=float))`,
  JSON.stringify({ files: sheets, specs: setup.specs }));
  for (const [i, m] of metrics.entries()) {
    assert.ok(m.ok, `${setup.specs[i].name}'s sheet passes its own checks: ${m.problems.join(' ')}`);
    assert.equal(m.outline_ratio, 0, 'no outline measured');
  }
  // 2. Scene frames: the real player draws the flat cast; the real frame check compares them with the sheets.
  await win.loadURL(`${base}/player?aspect=16:9`);
  for (let n = 0; n < 200 && !await js('!!window.kdReady'); n++) await pause(25);
  await js('Promise.race([window.kdReady, new Promise((_, reject) => setTimeout(() => reject(Error("kdReady timeout")), 20000))]).then(() => true)');
  const frames = [];
  for (const t of [1.2, 2.4, 4.1, 5.3, 7.2, 8.4]) {
    const result = await js(`(async () => { await kdDrawFrame(${t}); const c = document.getElementById('kd-canvas');
      const a = c.toDataURL('image/png'); await kdDrawFrame(${t}); return { png: a, again: c.toDataURL('image/png'), layout: kdLayout(${t}) }; })()`);
    assert.equal(result.png, result.again, `frame ${t} is drawn the same twice`);
    const file = path.join(output, `flat-scene-${String(t).replace('.', '_')}.png`);
    fs.writeFileSync(file, Buffer.from(result.png.split(',')[1], 'base64'));
    const boxes = (Array.isArray(result.layout) ? result.layout : result.layout.elements || []).filter(b => ['character', 'prop', 'text'].includes(b.kind));
    assert.ok(boxes.some(b => b.kind === 'character'), `frame ${t} lays out its flat cast`);
    frames.push({ file, boxes });
  }
  const notes = py(`import json, sys
from core import character_checks
data = json.loads(sys.stdin.read())
cast = {cid: {"spec": spec, "name": spec["name"], "metrics": m} for cid, spec, m in zip(data["ids"], data["specs"], data["metrics"])}
print(json.dumps([character_checks.frame_notes(open(f["file"], "rb").read(), f["boxes"], cast) for f in data["frames"]]))`,
  JSON.stringify({ ids, specs: setup.specs, metrics, frames }));
  assert.deepEqual(notes, frames.map(() => []), 'the flat cast matches its sheets in every sampled frame: ' + JSON.stringify(notes));
  console.log(`flat people checks ok: ${sheets.length} sheets, ${frames.length} frames (${path.relative(root, output)})`);
  win.destroy(); server.close(); app.exit(0);
}).catch(error => { console.error(error); try { win?.destroy(); server?.close(); } catch {} app.exit(1); });
