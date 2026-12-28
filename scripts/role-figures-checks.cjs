// Role figures, in Electron (David, 2026-12-08; replaces the flat people checks): every role's reference sheet drawn by
// the real sheet page (sheet.html + sheet.js through rig.js and rolefigures.js) and measured by the real sheet check
// (core/character_checks.sheet_metrics); scene frames drawn by the real player (engine.js + scene.js), drawn the same
// twice and passed by the real frame check (frame_notes), with a video's own retired flat design drawn as its role figure;
// and the gallery of every role (front and three-quarter, the expressions, every hand prop) for a person to look at.
// Standalone: node scripts/role-figures-checks.cjs (or give this file to Electron). The caller takes and releases one
// machine-wide slot (by default, data/electron.lock or data/electron.lock.2 in the main checkout).
// Writes data/ui-review/role-<name>-sheet.png, role-scene-<t>.png and role-gallery.png (ROLE_SHEETS_DIR also gets the
// gallery and the sheets).
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const binary = process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(binary, [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 400000 });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, session } = require('electron');
require('./electron-exit.cjs');   // an uncaught error fails the run instead of opening an error box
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
// Every role (as a figure of its own), the three starters, and one retired flat person a video designed for itself.
const setup = py(`import json
from core import character_store as cs, character_sheet
roles = [cs.starter_role("square" if r != "robot" else "round", role=r, name=r.replace("_", " ").title()) for r in cs.ROLES]
print(json.dumps({"layout": character_sheet.LAYOUT, "roles": roles, "starters": [cs.starter_role(f) for f in ("round", "triangle", "square")],
                  "flat": cs.starter_flat("round", name="Old Flat"), "flat_as_role": cs.role_from_flat(cs.starter_flat("round", name="Old Flat"))}))`);
const sheetSpecs = [...setup.starters, ...setup.roles];
const cast = [...setup.starters, setup.flat];
const ids = cast.map((_, i) => 'a' + String(i + 1).padStart(11, '0'));
// The player gets what the server sends: a library pin's spec, and a video's own design as it was saved (here flat).
const characters = Object.fromEntries(cast.map((spec, i) => [ids[i], { version: 1, spec }]));
const project = { id: 'role-check', title: 'Role figures', bpm: 120, fps: 30, aspects: ['16:9'], palette: 'paper', characters, beats: [
  { id: 'talk', kind: 'scene', seconds: 3, spoken: { mouth: 'XXAAEEOOMMFFAAEEOOXX' }, scene: { setting: 'room', shot: 'medium', cast: [
    { character: ids[0], x: .22, action: 'wave', expression: 'happy', speaking: true },
    { character: ids[2], x: .5, action: 'nod', expression: 'neutral', view: 'three_quarter' },
    { character: ids[1], x: .78, action: 'point', expression: 'thinking', view: 'three_quarter', facing: 'left' }] } },
  { id: 'wide', kind: 'scene', seconds: 3, scene: { setting: 'city', shot: 'wide', cast: [
    { character: ids[1], x: .3, action: 'walk' }, { character: ids[3], x: .5, action: 'shrug' }, { character: ids[2], x: .7, action: 'jump' }] } },
  { id: 'close', kind: 'scene', seconds: 3, spoken: { mouth: 'XXAAEEOOMMFFAAEEOOXX' }, scene: { setting: 'meadow', shot: 'close', cast: [
    { character: ids[3], x: .5, action: 'idle', expression: 'surprised', speaking: true }] } },
  { id: 'end', kind: 'end', bars: 1, text: 'Role figures' }] };
const tokens = { '--ds-bg': '#fbf3f6', '--ds-surface': '#ffffff', '--ds-text': '#3b2a3f', '--ds-text-dim': '#6e5a72', '--ds-accent': '#a54a7c', '--ds-accent-2': '#8fb9a8',
  '--ds-on-accent': '#ffffff', '--ds-font-display': 'Georgia, serif', '--ds-font-sans': 'Arial, sans-serif', '--ds-radius-m': '20px', '--ds-label-case': 'none', '--ds-display-weight': '500' };
const player = fs.readFileSync(path.join(root, 'static/motion/player.html'), 'utf8');
const sheet = fs.readFileSync(path.join(root, 'static/motion/sheet.html'), 'utf8');
// The gallery: every role in a grid, front (cycling the expressions) and three-quarter (happy, its prop raised), then a
// strip of every hand prop, all drawn by rig.js's drawCharacter on one canvas.
const gallery = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#f4efe6"><canvas id="g"></canvas><script type="module">
import { drawCharacter, poseAt, EXPRESSIONS } from '/static/motion/rig.js';
import { roleSpec, ROLE_NAMES, PROPS } from '/static/motion/rolefigures.js';
const specs = ${JSON.stringify(setup.roles)};
const cols = 6, cellW = 600, cellH = 600, H = 380, rows = Math.ceil(specs.length / cols), propRow = 520;
const c = document.getElementById('g'); c.width = cols * cellW; c.height = 120 + rows * cellH + propRow;
const g = c.getContext('2d');
g.fillStyle = '#f4efe6'; g.fillRect(0, 0, c.width, c.height);
g.fillStyle = '#17141c'; g.font = '700 56px Arial'; g.fillText('Kairos role figures: ' + specs.length + ' roles, ' + (PROPS.length - 1) + ' hand props', 40, 78);
specs.forEach((spec, i) => {
  const x = (i % cols) * cellW, y = 120 + Math.floor(i / cols) * cellH;
  g.fillStyle = i % 2 ? '#ebe3d6' : '#efe8dc'; g.fillRect(x + 8, y + 8, cellW - 16, cellH - 16);
  drawCharacter(g, spec, x + 165, y + cellH - 70, H, { view: 'front', expression: EXPRESSIONS[i % EXPRESSIONS.length], mouth: i % 3 ? 'rest' : 'A', pose: poseAt('idle', .3) });
  drawCharacter(g, spec, x + 425, y + cellH - 70, H, { view: 'three_quarter', expression: 'happy', mouth: 'E', pose: poseAt(['spear', 'staff', 'pitchfork'].includes(spec.outfit.prop) ? 'idle' : 'wave', .45) });
  g.fillStyle = '#17141c'; g.font = '700 34px Arial'; g.textAlign = 'center'; g.fillText(spec.name + ' (' + spec.outfit.prop.replace('_', ' ') + ')', x + cellW / 2, y + cellH - 22); g.textAlign = 'left';
});
const props = PROPS.filter(p => p !== 'none'), py0 = 120 + rows * cellH, step = c.width / props.length;
g.fillStyle = '#17141c'; g.font = '700 40px Arial'; g.fillText('Every hand prop, held by a citizen', 40, py0 + 50);
props.forEach((prop, i) => {
  drawCharacter(g, roleSpec('citizen', { outfit: { prop, hair_style: ['short', 'curly', 'long', 'bun', 'tuft', 'side'][i % 6] } }), step * i + step / 2, py0 + propRow - 70, 250,
    { view: i % 2 ? 'three_quarter' : 'front', expression: 'neutral', pose: poseAt('idle', .2) });
  g.fillStyle = '#17141c'; g.font = '600 24px Arial'; g.textAlign = 'center'; g.fillText(prop.replace('_', ' '), step * i + step / 2, py0 + propRow - 25); g.textAlign = 'left';
});
document.body.dataset.ready = '1';
</script>`;
function serve(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/player') {
    res.setHeader('Content-Type', 'text/html');
    res.end(player.replace('<!--KD-TOKENS-->', `<style>:root{${Object.entries(tokens).map(([k, v]) => `${k}:${v}`).join(';')}}</style>`)
      .replace('<!--KD-PROJECT-->', `<script type="application/json" id="kd-project">${JSON.stringify(project).replace(/</g, '\\u003c')}</script>`)); return;
  }
  if (url.pathname === '/gallery') { res.setHeader('Content-Type', 'text/html'); res.end(gallery); return; }
  const sheetMatch = /^\/sheet\/(\d+)$/.exec(url.pathname);
  if (sheetMatch) {
    const data = { spec: sheetSpecs[+sheetMatch[1]], layout: setup.layout, version: 1, status: 'draft' };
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
const keep = file => { if (process.env.ROLE_SHEETS_DIR) { fs.mkdirSync(process.env.ROLE_SHEETS_DIR, { recursive: true }); fs.copyFileSync(file, path.join(process.env.ROLE_SHEETS_DIR, path.basename(file))); } };
app.setPath('userData', path.join(output, `role-profile-${process.pid}`));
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
  for (const [i, spec] of sheetSpecs.entries()) {
    await win.loadURL(`${base}/sheet/${i}`);
    for (let n = 0; n < 200 && !await js('!!document.body.dataset.ready || !!document.body.dataset.error'); n++) await pause(25);
    assert.equal(await js('document.body.dataset.error || ""'), '', `${spec.name}: the sheet page drew without an error`);
    const file = path.join(output, `role-${spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-sheet.png`);
    fs.writeFileSync(file, await png('#kd-sheet'));
    keep(file);
    sheets.push(file);
  }
  const metrics = py(`import json, sys
from core import character_checks, character_sheet
data = json.loads(sys.stdin.read())
print(json.dumps([character_checks.sheet_metrics(open(f, "rb").read(), s, character_sheet.LAYOUT) for f, s in zip(data["files"], data["specs"])], default=float))`,
  JSON.stringify({ files: sheets, specs: sheetSpecs }));
  for (const [i, m] of metrics.entries()) {
    assert.ok(m.ok, `${sheetSpecs[i].name}'s sheet passes its own checks: ${m.problems.join(' ')}`);
  }
  // 2. Scene frames: the real player draws the cast (the flat design as its role figure); the real frame check compares
  // them with the sheets.
  await win.loadURL(`${base}/player?aspect=16:9`);
  for (let n = 0; n < 200 && !await js('!!window.kdReady'); n++) await pause(25);
  await js('Promise.race([window.kdReady, new Promise((_, reject) => setTimeout(() => reject(Error("kdReady timeout")), 20000))]).then(() => true)');
  const frames = [];
  for (const t of [1.2, 2.4, 4.1, 5.3, 7.2, 8.4]) {
    const result = await js(`(async () => { await kdDrawFrame(${t}); const c = document.getElementById('kd-canvas');
      const a = c.toDataURL('image/png'); await kdDrawFrame(${t}); return { png: a, again: c.toDataURL('image/png'), layout: kdLayout(${t}) }; })()`);
    assert.equal(result.png, result.again, `frame ${t} is drawn the same twice`);
    const file = path.join(output, `role-scene-${String(t).replace('.', '_')}.png`);
    fs.writeFileSync(file, Buffer.from(result.png.split(',')[1], 'base64'));
    const boxes = (Array.isArray(result.layout) ? result.layout : result.layout.elements || []).filter(b => ['character', 'prop', 'text'].includes(b.kind));
    assert.ok(boxes.some(b => b.kind === 'character'), `frame ${t} lays out its cast`);
    frames.push({ file, boxes });
  }
  // The frame check reads the specs the render resolves (character_store.resolve: the flat design as its role figure).
  const drawn = [...setup.starters, setup.flat_as_role];
  const sheetOf = Object.fromEntries(setup.starters.map((s, i) => [s.name, metrics[i]]));
  const notes = py(`import json, sys
from core import character_checks
data = json.loads(sys.stdin.read())
cast = {cid: {"spec": spec, "name": spec["name"], "metrics": m} for cid, spec, m in zip(data["ids"], data["specs"], data["metrics"])}
print(json.dumps([character_checks.frame_notes(open(f["file"], "rb").read(), f["boxes"], cast) for f in data["frames"]]))`,
  JSON.stringify({ ids, specs: drawn, metrics: drawn.map(s => sheetOf[s.name] || null), frames }));
  assert.deepEqual(notes, frames.map(() => []), 'the cast matches its sheets in every sampled frame: ' + JSON.stringify(notes));
  // 3. The gallery of every role and prop.
  await win.loadURL(`${base}/gallery`);
  for (let n = 0; n < 200 && !await js('!!document.body.dataset.ready'); n++) await pause(25);
  assert.equal(await js('document.body.dataset.ready || ""'), '1', 'the gallery drew');
  const file = path.join(output, 'role-gallery.png');
  fs.writeFileSync(file, await png('#g'));
  keep(file);
  console.log(`role figures checks ok: ${sheets.length} sheets, ${frames.length} frames, gallery (${path.relative(root, output)})`);
  win.destroy(); server.close(); app.exit(0);
}).catch(error => { console.error(error); try { win?.destroy(); server?.close(); } catch {} app.exit(1); });
