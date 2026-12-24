// Electron half of scripts/test_mascot.cjs (run that, not this). Serves the
// repo's static files and a review page written to data/mascot-review/ (not
// shipped), renders Ajar and Kip in every state, size and four appearances,
// asserts what only a browser can show, and writes the captures there.
const { app, BrowserWindow, session } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'data', 'mascot-review');
const THEMES = [['light', null], ['dark', '#533c32'], ['forest', '#23302e'], ['graphite', '#202127']];
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mascot review</title>
<link rel="stylesheet" href="/static/css/kairos-theme.css"><link rel="stylesheet" href="/static/css/style.css"><link rel="stylesheet" href="/static/css/appearance.css"><link rel="stylesheet" href="/static/css/mascot.css">
<style>body>:not(canvas){position:relative;z-index:1} body{margin:0;padding:20px;background:var(--bg);color:var(--text);font:13px var(--font-sans)} h2{font:italic 500 26px var(--font-display);margin:0 0 10px}
table{border-collapse:collapse} td,th{padding:6px 10px;text-align:center;vertical-align:middle;border-bottom:1px solid var(--hairline-soft)} th{font-weight:500;color:var(--text-dim)}
.panel{background:var(--bg-panel-solid);border:1px solid var(--hairline-soft);border-radius:16px;padding:12px;display:inline-block;margin:0 12px 12px 0;vertical-align:top}
.kip{image-rendering:pixelated;width:48px;height:48px}.row{display:flex;gap:14px;align-items:flex-end;flex-wrap:wrap}.row figure{margin:0;text-align:center}</style></head>
<body><h2 id="title">Ajar</h2><div class="panel"><table id="grid"></table></div><div class="panel"><div class="row" id="bots"></div></div><div class="panel"><div class="row" id="kips"></div></div><div class="panel"><div class="row" id="shapes"></div></div><div class="panel"><div class="row" id="parts"></div></div>
<script type="module">
import * as M from '/static/js/mascot.js';
import { initAppearance, updateAppearance } from '/static/js/appearance.js';
window.M = M;
const q = new URLSearchParams(location.search);
await initAppearance('mascot-review');
updateAppearance(q.get('color') ? { mode: 'color', color: q.get('color'), halftone: false } : { mode: 'default', halftone: false });
document.getElementById('title').textContent = 'Kip · ' + (q.get('name') || 'light');
const grid = document.getElementById('grid');
const head = document.createElement('tr'); head.innerHTML = '<th>State</th><th>16</th><th>28</th><th>72</th><th>176</th><th>Static 72</th><th>Halftone style 96</th><th>Pixel 16</th><th>Pixel 28</th><th>Pixel 96</th><th>Pixel 176</th>'; grid.append(head);
for (const state of M.MASCOT_STATES) {
  const tr = document.createElement('tr'); const th = document.createElement('th'); th.textContent = M.STATE_WORDS[state]; tr.append(th);
  for (const size of [16, 28, 72, 176]) { const td = document.createElement('td'); td.append(M.createMascot({ state, size, decorative: false, finish: 'flat' })); tr.append(td); }
  const td = document.createElement('td'); const img = document.createElement('img'); img.width = img.height = 72; img.alt = ''; img.src = M.mascotUrl(M.KAIROS_SPEC, state); td.append(img); tr.append(td);
  const tone = document.createElement('td'); tone.append(M.createMascot({ state, size: 96, finish: 'halftone' })); tr.append(tone);
  for (const size of [16, 28, 96, 176]) { const td = document.createElement('td'); td.append(M.createMascot({ state, size, finish: 'pixel' })); tr.append(td); }
  grid.append(tr);
}
const PRESETS = [['Scout', '#B9D2E3', 'spectacles', 'round'], ['Quill', '#E8C39E', 'quill', 'tall'], ['Atlas', '#B5C7A5', 'laurel', 'squircle'], ['Sol', '#D9B260', 'rays', 'round'], ['Rosa', '#D99A92', 'scarf', 'tall'], ['Iris', '#CDBFD9', 'none', 'squircle']];
for (const [name, color, acc, shape] of PRESETS) {
  const spec = { version: 3, character: 'ajar', shape, color, acc, finish: 'flat' };
  const fig = document.createElement('figure'); fig.append(M.createMascot({ spec, size: 72, label: name, decorative: false, state: name === 'Scout' ? 'needs' : 'idle' }));
  const cap = document.createElement('figcaption'); cap.textContent = name; fig.append(cap); document.getElementById('bots').append(fig);
}
for (const state of ['idle', 'thinking', 'needs', 'success', 'error', 'sleeping', 'walk']) for (const [name, color, acc, shape] of PRESETS.slice(0, 2)) {
  const fig = document.createElement('figure'); const img = document.createElement('img'); img.className = 'kip'; img.alt = '';
  img.src = M.kipUrl({ version: 3, character: 'ajar', shape, color, acc, finish: 'flat' }, state); fig.append(img);
  const cap = document.createElement('figcaption'); cap.textContent = state; fig.append(cap); document.getElementById('kips').append(fig);
}
// Every shape in every finish and a few poses: the sheet that shows the eight bodies side by side.
for (const finish of ['flat', 'halftone', 'pixel']) for (const state of ['idle', 'needs', 'sleeping']) for (const shape of M.AJAR_SHAPES) {
  const spec = { version: 3, character: 'ajar', shape, color: M.AJAR_COLORS[M.AJAR_SHAPES.indexOf(shape) % 6], acc: shape === 'wide' ? 'spectacles' : shape === 'ghost' ? 'scarf' : 'none', finish };
  const fig = document.createElement('figure'); fig.className = 'shape-fig'; fig.dataset.shape = shape; fig.dataset.finish = finish; fig.dataset.pose = state;
  fig.append(M.createMascot({ spec, size: 96, state, finish }));
  const cap = document.createElement('figcaption'); cap.textContent = shape + ' ' + finish + ' ' + state; fig.append(cap); document.getElementById('shapes').append(fig);
}
// Look v4 parts (Kip companion update K0): every eye in the poses that swap the eye, then glasses, extras, textures, colours.
const BASE4 = { version: 4, character: 'ajar', shape: 'round', color: '#E8C39E', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' };
const part = (spec, label, state = 'idle', size = 72) => {
  const fig = document.createElement('figure'); fig.className = 'part-fig'; fig.dataset.label = label;
  fig.append(M.createMascot({ spec: { ...BASE4, ...spec }, size, state, finish: undefined }));
  const cap = document.createElement('figcaption'); cap.textContent = label; fig.append(cap); document.getElementById('parts').append(fig);
};
for (const state of ['idle', 'success', 'sleeping', 'needs']) for (const eyes of M.EYES) part({ eyes }, eyes + ' ' + state, state);
for (const glasses of M.GLASSES) part({ glasses }, 'glasses ' + glasses);
for (const extra of M.EXTRAS) part({ extra }, 'extra ' + extra);
for (const texture of M.TEXTURES) part({ texture }, 'texture ' + texture, 'idle', 96);
for (const color of [...M.KIP_COLORS, 'ink']) part({ color, eyes: 'bright' }, color);
for (const shape of M.AJAR_SHAPES) part({ shape, extra: 'forelock', glasses: 'visor', eyes: 'wide' }, shape + ' forelock visor');
for (const shape of M.AJAR_SHAPES) part({ shape, extra: 'wings', glasses: 'half', eyes: 'sleepy', texture: 'grain' }, shape + ' wings half');
window.ready = true;
</script></body></html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/review.html') { res.setHeader('Content-Type', 'text/html'); res.end(page); return; }
  const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.setHeader('Content-Type', { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg' }[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
});
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setPath('userData', path.join(out, 'profile'));
const delay = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'review.html'), page);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb(d.url.startsWith(base) || d.url.startsWith('data:') ? {} : { cancel: true }));
  const win = new BrowserWindow({ width: 1180, height: 3300, show: false, useContentSize: true, webPreferences: { offscreen: true } });
  const errors = [];
  win.webContents.on('console-message', d => { if (d.level === 'error') errors.push(d.message); });
  const js = code => win.webContents.executeJavaScript(code);
  const waitFor = async c => { for (let i = 0; i < 100; i++) { if (await js(c)) return; await delay(50); } throw new Error('Timed out: ' + c); };
  const results = [];
  const check = async (name, fn) => { await fn(); results.push(name); };
  try {
    win.webContents.debugger.attach('1.3');
    for (const [name, color] of THEMES) {
      await win.loadURL(`${base}/review.html?name=${name}${color ? '&color=' + encodeURIComponent(color) : ''}`);
      await waitFor('window.ready === true && [...document.images].every(i => i.complete && i.naturalWidth > 0)');
      await delay(400);
      const picture = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, `ajar-${name}.png`), picture.toPNG());
      // The look v4 parts sit below the fold of the offscreen window: show only them and capture again.
      await js(`document.querySelectorAll('.panel').forEach(p => { p.style.display = p.querySelector('#parts') ? '' : 'none'; })`);
      await delay(100);
      fs.writeFileSync(path.join(out, `ajar-parts-${name}.png`), (await win.webContents.capturePage()).toPNG());
      await js(`document.querySelectorAll('.panel').forEach(p => { p.style.display = ''; })`);
    }
    await check('every state renders at every size', async () => {
      const missing = await js(`window.M.MASCOT_STATES.flatMap(s => [16, 28, 72, 176].map(size => {
        const node = [...document.querySelectorAll('kairos-mascot')].find(n => n.getAttribute('state') === s && n.getAttribute('size') === String(size));
        const box = node?.querySelector('svg.ajar')?.getBoundingClientRect();
        return node && node.querySelector('svg').dataset.state === s && Math.round(box.width) === size ? null : s + '@' + size; })).filter(Boolean)`);
      assert.deepEqual(missing, []);
    });
    await check('the pixel style renders every state at every size, crisp and readable', async () => {
      const bad = await js(`window.M.MASCOT_STATES.flatMap(s => [16, 28, 96, 176].map(size => {
        const node = [...document.querySelectorAll('kairos-mascot')].find(n => n.getAttribute('state') === s && n.getAttribute('size') === String(size) && n.querySelector('svg')?.dataset.finish === 'pixel');
        const svg = node?.querySelector('svg.ajar');
        if (!svg) return s + '@' + size + ' missing';
        const body = svg.querySelector('.aj-body path').getBoundingClientRect(), eye = svg.querySelector('.aj-eye').getBoundingClientRect(), point = svg.querySelector('.aj-point').getBoundingClientRect();
        return getComputedStyle(svg).shapeRendering.toLowerCase() === 'crispedges' && body.width > size * .55 && (s === 'success' || s === 'sleeping' || eye.height >= size * .05) && point.width >= size * .05 ? null : [s + '@' + size, getComputedStyle(svg).shapeRendering, Math.round(body.width), Math.round(eye.height), Math.round(point.width)].join(' '); })).filter(Boolean)`);
      assert.deepEqual(bad, []);
      assert.equal(await js("document.querySelectorAll('kairos-mascot[size=\"16\"] svg[data-finish=pixel] image, kairos-mascot svg[data-finish=pixel] .aj-tone').length"), 0, 'no raster in the pixel style');
      assert.equal(await js("(() => { const draw = size => { const n = window.M.createMascot({ state: 'idle', size }); document.body.append(n); const finish = n.querySelector('svg').dataset.finish; n.remove(); return finish; }; return draw(16) + ' ' + draw(96); })()"), 'flat flat', 'the default Soft light style draws flat at every size');
    });
    await check('every shape draws in every finish and pose, and its SVG path is the geometry the pixel sampler uses', async () => {
      const bad = await js(`window.M.AJAR_SHAPES.flatMap(shape => ['flat', 'pixel'].flatMap(finish => // Halftone is retired: it draws as Classic (flat)
         ['idle', 'needs', 'sleeping'].map(state => {
        const node = document.querySelector('.shape-fig[data-shape=' + shape + '][data-finish=' + finish + '][data-pose=' + state + '] svg.ajar');
        const box = node?.querySelector('.aj-body')?.getBoundingClientRect();
        // Capsule, the narrowest shape (2026-12-18), is 38 px wide in Pixel at this size; every other shape is wider.
        return node && node.dataset.shape === shape && node.dataset.finish === finish && box.width > 36 ? null : shape + ' ' + finish + ' ' + state + ' ' + Math.round(box?.width) + 'px'; }))).filter(Boolean)`);
      assert.deepEqual(bad, []);
      
      const off = await js(`(() => { const out = [];
        for (const shape of window.M.AJAR_SHAPES) {
          const svg = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg">' + window.M.SHAPE_PATHS[shape] + '</svg>', 'image/svg+xml').documentElement;
          const holder = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); holder.setAttribute('viewBox', '0 0 140 140'); holder.innerHTML = svg.innerHTML; document.body.append(holder);
          const el = holder.firstElementChild; let wrong = 0;
          for (let y = 0; y < 140; y += 1.5) for (let x = 0; x < 140; x += 1.5) {
            if (Math.hypot(x - 100, y - 36) < 24) continue;  // the bite
            const d = window.M.insideBody(shape, x, y);
            if (Math.abs(d) < 1.6) continue;  // within the edge: rounding only
            const point = new DOMPoint(x, y);
            if (el.isPointInFill(point) !== (d < 0)) wrong++;
          }
          holder.remove(); if (wrong) out.push(shape + ' ' + wrong);
        } return out; })()`);
      assert.deepEqual(off, [], 'the sampler and the SVG shape agree');
    });
    await check('static images load for every state', async () => {
      assert.equal(await js("[...document.querySelectorAll('#grid img')].filter(i => i.naturalWidth > 0).length"), 8);
    });
    await check('the label is the name and the state, as text', async () => {
      assert.equal(await js("document.querySelector('#bots kairos-mascot').getAttribute('aria-label')"), 'Scout, needs you');
      assert.equal(await js("document.querySelector('#bots kairos-mascot').getAttribute('role')"), 'img');
      assert.equal(await js("(() => { const n = window.M.createMascot({ label: '<b>x</b>', decorative: false }); document.body.append(n); const ok = n.getAttribute('aria-label') === '<b>x</b>, idle' && !n.querySelector('b'); n.remove(); return ok; })()"), true);
      assert.equal(await js("document.querySelector('#grid td:last-child kairos-mascot').getAttribute('aria-hidden')"), 'true', 'decorative mascots are hidden from assistive tech');
    });
    await check('no SVG filter but the flat finish soft shadow, no canvas per instance', async () => {
      // The 3D materials (2026-12-18) draw through one shared WebGL renderer into a plain canvas per face (kipStage.js); every
      // 2D style stays SVG with no canvas.
      assert.equal(await js("[...document.querySelectorAll('kairos-mascot canvas')].filter(c => !/^(soft3d|fluffy|clay|glass|plush)$/.test(c.closest('kairos-mascot').querySelector('svg.ajar')?.dataset.finish || '')).length"), 0, 'a canvas only in a 3D face');
      assert.equal(await js("document.querySelectorAll('kairos-mascot canvas.kip-model').length === document.querySelectorAll('kairos-mascot canvas').length"), true, 'the only canvas is the 3D picture');
      assert.equal(await js("[...document.querySelectorAll('kairos-mascot svg.ajar')].filter(svg => svg.querySelectorAll('filter').length !== (/^(flat|soft3d|fluffy|clay|glass|plush)$/.test(svg.dataset.finish) ? 1 : 0)).length"), 0, 'one filter in a flat face and in a 3D face (its flat fallback), none in any other finish');
      assert.equal(await js("[...document.images].some(i => (decodeURIComponent(i.src).match(/<filter/g) || []).length > 1 || decodeURIComponent(i.src).includes('feTurbulence'))"), false);
    });
    await check('motion runs, and reduced motion leaves none', async () => {
      assert.ok(await js("document.getAnimations().filter(a => a.effect?.target?.closest?.('kairos-mascot')).length > 0"), 'animations run when motion is allowed');
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await delay(500);
      assert.equal(await js("document.getAnimations().filter(a => a.effect?.target?.closest?.('kairos-mascot') && a.playState === 'running').length"), 0);
      const picture = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, 'ajar-reduced-motion.png'), picture.toPNG());
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    });
    await check('every state is a distinct still pose', async () => {
      const poses = await js(`window.M.MASCOT_STATES.map(s => decodeURIComponent(window.M.mascotUrl(window.M.KAIROS_SPEC, s)))`);
      assert.equal(new Set(poses).size, 8);
    });
    await check('success plays once, then settles to idle', async () => {
      await js("window.settled = 0; window.mx = window.M.createMascot({ state: 'success' }); window.mx.addEventListener('mascot-settled', () => window.settled++); document.body.append(window.mx)");
      await waitFor("window.mx.getAttribute('state') === 'idle'");
      assert.equal(await js('window.settled'), 1);
    });
    await check('off-screen mascots pause', async () => {
      await js("window.far = window.M.createMascot({ state: 'thinking' }); window.far.style.cssText = 'position:absolute;top:9000px'; document.body.append(window.far)");
      await waitFor("window.far.hasAttribute('data-offscreen')");
      assert.ok(await js("window.far.getAnimations({ subtree: true }).every(a => a.playState === 'paused')"));
    });
    await check('a voice level drives the speaking pose', async () => {
      await js("window.sp = window.M.createMascot({ state: 'speaking', size: 120 }); document.body.append(window.sp)");
      const quiet = await js("window.sp.querySelector('.aj-eye').getBoundingClientRect().height");
      await js("window.sp.style.setProperty('--level', '1')"); await delay(300);
      const loud = await js("window.sp.querySelector('.aj-eye').getBoundingClientRect().height");
      assert.ok(loud < quiet * .8, `eyes squash with the level (${quiet} -> ${loud})`);
    });
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ passed: true, results }, null, 2));
    console.log('PASS render: ' + results.join('; '));
    console.log('Captures: ' + out);
    app.exit(0);
  } catch (error) {
    console.error(error.stack || error.message);
    console.error('Passed before failing: ' + results.join('; '));
    app.exit(1);
  }
});
