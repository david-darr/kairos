// The Cinematic film pack's player checks and its frame tool (Studio Film and Video Upgrade plan, step S3).
//   node scripts/run-electron-test.cjs film-checks                      the checks, at the low tier and the plain fallback
//   node scripts/run-electron-test.cjs film-checks --frames <folder> [--times 1,2.5,...] [--tier low|standard|high|plain] [--joins] [--measure]
// The checks draw the acceptance film (core/film_sample.py) in the real player page with the real engine and three.js:
// every frame is the same picture whenever and in whatever order it is drawn (deterministic), every shot and every
// hand-off draws something, the wordmark is reported, the tier is the one asked for, and the plain fallback draws too.
// --frames writes JPEG frames for a look pass: the given times, or with --joins the first and last frame, both sides and
// the middle of every hand-off and each shot's middle. --measure prints each shot's frame time at the tier.
// Caller owns the shared machine-wide Electron lock (run-electron-test.cjs takes it).
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { app, BrowserWindow, session } = require('electron');
const { spawnSync } = require('node:child_process');
const http = require('node:http');
const assert = require('node:assert/strict');
const { exitAfterFlush } = require('./electron-exit.cjs');

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const framesDir = flag('--frames'), tierArg = flag('--tier');
const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const made = spawnSync(python, ['-B', '-X', 'utf8', '-c', 'import json; from core import film_sample, video_store; print(json.dumps(video_store.validate(film_sample.project())))'],
  { cwd: root, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
if (made.status !== 0) { console.error(made.stderr); process.exit(1); }
const project = flag('--project') ? JSON.parse(fs.readFileSync(flag('--project'), 'utf8')) : JSON.parse(made.stdout);
const tokens = { '--ds-bg': '#0d0f12', '--ds-surface': '#171a1f', '--ds-text': '#ffffff', '--ds-text-dim': '#b4bdc8', '--ds-accent': '#9ad0ff', '--ds-accent-2': '#ff8a5c',
  '--ds-on-accent': '#0d0f12', '--ds-font-display': 'Arial, sans-serif', '--ds-font-sans': 'Arial, sans-serif', '--ds-radius-m': '8px', '--ds-display-weight': '600' };
const template = fs.readFileSync(path.join(root, 'static/motion/player.html'), 'utf8');
const TYPES = { '.js': 'text/javascript', '.html': 'text/html' };
function serve(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/videos/film/player') {
    res.setHeader('Content-Type', 'text/html');
    res.end(template.replace('<!--KD-TOKENS-->', `<style>:root{${Object.entries(tokens).map(([k, v]) => `${k}:${v}`).join(';')}}</style>`)
      .replace('<!--KD-PROJECT-->', `<script type="application/json" id="kd-project">${JSON.stringify(project)}</script>`)); return;
  }
  // The engine and the vendored three.js, as the app serves them.
  if (/^\/static\/(motion|vendor\/three)\/[\w./-]+\.js$/.test(url.pathname) && !url.pathname.includes('..')) {
    const file = path.join(root, url.pathname.slice(1));
    if (fs.existsSync(file)) { res.setHeader('Content-Type', TYPES[path.extname(file)]); res.end(fs.readFileSync(file)); return; }
  }
  res.writeHead(404); res.end();
}
let win, server;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function finish(code, message) {
  if (win && !win.isDestroyed()) win.destroy();
  server?.close();
  (code ? console.error : console.log)(message);
  exitAfterFlush(code);
}
process.on('unhandledRejection', error => finish(1, error.stack || String(error)));
app.setPath('userData', path.join(root, 'data', 'ui-review', 'film-profile'));
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  server = http.createServer(serve); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith(base + '/') && !details.url.startsWith('data:') && details.url !== 'about:blank' }));
  win = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  const messages = [];
  win.webContents.on('console-message', (event, level, message) => { const text = event.message ?? message; messages.push(text); if (/error|warn|THREE/i.test(text)) console.log('player console:', text); });
  const js = code => win.webContents.executeJavaScript(code, true);
  const load = async tier => {
    await win.loadURL(`${base}/api/videos/film/player?aspect=${encodeURIComponent(project.aspects[0])}${tier ? '&tier=' + tier : ''}`);
    for (let i = 0; i < 200 && !await js('!!window.kdReady'); i++) await pause(50);
    await js('Promise.race([window.kdReady, new Promise((_, reject) => setTimeout(() => reject(Error("kdReady timeout")), 60000))]).then(() => true)');
    return { info: await js('window.kdInfo'), film: await js('window.kdFilmInfo()') };
  };
  const windows = () => js(`import('/static/motion/layout.js').then(L => L.transitionWindows(L.normalizeProject(JSON.parse(document.getElementById('kd-project').textContent))))`);

  if (framesDir) {
    fs.mkdirSync(framesDir, { recursive: true });
    const { info, film } = await load(tierArg);
    console.log(JSON.stringify(film));
    let times = (flag('--times') || '').split(',').filter(Boolean).map(Number);
    if (args.includes('--joins') || !times.length) {
      const frame = 1 / info.fps;
      times = [0, info.duration - frame];
      for (const w of await windows()) times.push(w.start - frame, w.start + (w.end - w.start) * .25, w.cut, w.start + (w.end - w.start) * .75, w.end);
      for (const b of info.beats) times.push((b.start + b.end) / 2);
    }
    times = [...new Set(times.map(t => Math.round(Math.max(0, Math.min(info.duration - 1 / info.fps, t)) * 1000) / 1000))].sort((a, b) => a - b);
    for (const t of times) {
      const began = Date.now();
      const data = await js(`Promise.resolve(window.kdDrawFrame(${t})).then(() => document.getElementById('kd-canvas').toDataURL('image/jpeg', 0.9))`);
      const file = path.join(framesDir, `film-${t.toFixed(3).padStart(7, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
      console.log(`${t.toFixed(3)} s -> ${path.basename(file)} (${Date.now() - began} ms)`);
    }
    if (args.includes('--measure')) for (const b of info.beats) console.log(`${b.id}: ${await js(`window.kdFilmMeasure(${JSON.stringify(b.id)}, 1, 5)`)} ms a frame at tier ${film.tier}`);
    return finish(0, `Frames in ${framesDir}`);
  }

  // The checks, at the low tier (what an ordinary machine draws).
  const hashAt = `async t => { await window.kdDrawFrame(t); const c = document.getElementById('kd-canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let sum = 0, peak = 0; for (let i = 0; i < d.length; i += 4 * 97) { const l = d[i] + d[i + 1] + d[i + 2]; sum += l; if (l > peak) peak = l; }
    const digest = await crypto.subtle.digest('SHA-256', d);
    return { hash: [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join(''), mean: sum / (d.length / (4 * 97)) / 3, peak: peak / 3 }; }`;
  const { info, film } = await load('low');
  assert.equal(film.tier, 'low'); assert.equal(film.tierFrom, 'given'); assert.equal(film.webgl2, true);
  assert.equal(info.renderer, 'threejs'); assert.equal(info.fps, 30); assert.deepEqual([info.width, info.height], [1920, 1080]);
  assert.equal(info.duration, 30); assert.equal(info.beats.length, 8);
  const joins = await windows();
  assert.deepEqual(joins.map(w => w.kind), ['particles', 'dissolve', 'particles', 'match', 'zoomblur', 'match', 'fade-black']);
  assert.ok(joins.every(w => w.film && w.end > w.start));
  // Each shot's middle, each hand-off's quarter points and its cut.
  const shotTimes = info.beats.map(b => (b.start + b.end) / 2), joinTimes = joins.flatMap(w => [w.start + (w.end - w.start) * .25, w.cut, w.start + (w.end - w.start) * .75]);
  const times = [...shotTimes, ...joinTimes];
  const draw = order => js(`(async () => { const at = ${hashAt}, out = {}; for (const t of ${JSON.stringify(order)}) out[t] = await at(t); return out; })()`);
  const first = await draw(times), again = await draw([...times].reverse());
  for (const t of times) assert.equal(first[t].hash, again[t].hash, `frame ${t} s is not the same picture when drawn again in another order`);
  assert.equal(new Set(times.map(t => first[t].hash)).size, times.length, 'two different moments drew the same picture');
  // Every shot shows something (the wordmark's ground is black by design), and nothing is blown out to white.
  info.beats.forEach((b, i) => {
    const frame = first[shotTimes[i]];
    if (b.id !== 'mark') assert.ok(frame.mean > 4, `shot ${b.id} is black (mean ${frame.mean.toFixed(1)})`);
    assert.ok(frame.mean < 215, `shot ${b.id} is blown out (mean ${frame.mean.toFixed(1)})`);
  });
  // A hand-off between two lit shots is never a black frame, except the fade to black at its cut.
  joins.forEach((w, i) => {
    const [early, cut, late] = [0, 1, 2].map(k => first[joinTimes[i * 3 + k]]);
    if (w.kind === 'fade-black') assert.ok(cut.mean < 3, `the fade to black is not black at its cut (mean ${cut.mean.toFixed(1)})`);
    else assert.ok(Math.min(early.mean, cut.mean, late.mean) > 2.5, `the ${w.kind} hand-off at ${w.cut} s goes black`);
  });
  // The wordmark: reported as white text, on screen at the end, and lit pixels where it is drawn.
  const layout = await js(`Promise.resolve(window.kdDrawFrame(29.9)).then(() => window.kdLayout(29.9))`);
  const mark = layout.find(b => b.kind === 'text' && b.film);
  assert.ok(mark && mark.text === 'KAIROS' && mark.color === '#ffffff' && mark.opacity === 1, 'the wordmark is not reported at the end');
  assert.ok(mark.x >= 0 && mark.x + mark.w <= 1920 && Math.abs(mark.x + mark.w / 2 - 960) < 40, 'the wordmark is not centred');
  const end = await js(`(${hashAt})(29.9)`);
  assert.ok(end.peak > 250 && end.mean < 30, `the end card is not a white wordmark on black (mean ${end.mean.toFixed(1)}, peak ${end.peak})`);
  const shotBox = (await js(`Promise.resolve(window.kdDrawFrame(2)).then(() => window.kdLayout(2))`)).find(b => b.kind === 'shot');
  assert.ok(shotBox && shotBox.environment === 'mist' && shotBox.subject === 'hand' && shotBox.tier === 'low' && shotBox.path > .3 && shotBox.path < .7);
  const lowMs = {};
  for (const b of info.beats) lowMs[b.id] = await js(`window.kdFilmMeasure(${JSON.stringify(b.id)}, 1, 3)`);
  assert.equal((await js('window.kdStageInfo()')).lost, 0, 'the WebGL context was lost');

  // The plain fallback (no depth of field, no volumetrics): still a picture for every shot, still deterministic.
  const plain = await load('plain');
  assert.equal(plain.film.tier, 'plain'); assert.equal(plain.film.ss, 1);
  const p1 = await draw(shotTimes), p2 = await draw([...shotTimes].reverse());
  info.beats.forEach((b, i) => {
    assert.equal(p1[shotTimes[i]].hash, p2[shotTimes[i]].hash, `plain tier: frame ${shotTimes[i]} s differs when drawn again`);
    if (b.id !== 'mark') assert.ok(p1[shotTimes[i]].mean > 4, `plain tier: shot ${b.id} is black`);
  });
  // Left to itself the renderer measures this machine and picks a tier.
  const auto = await load('');
  assert.equal(auto.film.tierFrom, 'measured'); assert.ok(['low', 'standard', 'high'].includes(auto.film.tier)); assert.ok(auto.film.probeMs > 0);
  // A program info log that only carries the HLSL translator's precision warnings (X4122) is not an error.
  const errors = messages.filter(m => /Shader Error|WebGL: INVALID|GL_INVALID|THREE\.WebGLProgram(?!: Program Info Log)/i.test(m));
  assert.equal(errors.length, 0, 'the player logged WebGL errors: ' + errors.slice(0, 3).join(' | '));
  finish(0, `Film checks passed: ${times.length} frames the same on a second pass in reverse order at the low tier, ${shotTimes.length} at the plain fallback; ` +
    `low tier frame times (ms) ${JSON.stringify(lowMs)}; this machine measured ${auto.film.probeMs} ms on the probe and picked ${auto.film.tier} (${auto.film.renderer}).`);
}).catch(error => finish(1, error.stack || String(error)));
