// The Kairos mascot (vault: "Kairos Mascot (Build Spec)", phase 1).
// Run: node scripts/test_mascot.cjs          (all checks, then the renderer)
//      node scripts/test_mascot.cjs --no-render
// Plain-Node checks load static/js/mascot.js and kip.js straight from disk;
// the browser checks (every state renders, reduced motion stops everything,
// captures in four appearances at 16/28/72/176px) run in Electron through
// scripts/mascot-render.cjs and write to data/mascot-review/.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(\s*\d/;
// Soft light (2026-12-12): the flat finish draws exactly one SVG filter, the floor shadow's blur; no other finish draws any.
const filters = svg => (svg.match(/<filter/g) || []).length;
const passed = [];
const check = async (name, fn) => { await fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(root, 'static/js/mascot.js')).href);
  const K = await import(pathToFileURL(path.join(root, 'static/js/kip.js')).href);
  const P = await import(pathToFileURL(path.join(root, 'static/js/kipParts.js')).href);
  const base4 = () => ({ version: 4, character: 'ajar', shape: 'round', color: '#B5C7A5', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' });
  const bot = { version: 3, character: 'ajar', shape: 'tall', color: '#D99A92', acc: 'scarf', finish: 'flat' };

  await check('every state has its own markup, for Kairos and a bot', () => {
    for (const spec of [M.KAIROS_SPEC, bot]) {
      const all = M.MASCOT_STATES.map(state => M.ajarMarkup(spec, { state, clipId: 'c' }));
      M.MASCOT_STATES.forEach((state, i) => assert.ok(all[i].includes(`data-state="${state}"`), state));
      assert.equal(new Set(all).size, 8);
    }
    assert.ok(M.ajarMarkup({ ...bot, state: 'nonsense' }, { state: 'nonsense' }).includes('data-state="idle"'), 'an unknown state falls back to idle');
  });
  await check('Soft light: the flat finish lights the body and the point with per-instance gradients; no other finish does; a static picture names no var() in them', () => {
    const idsOf = svg => [...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
    const a = M.ajarMarkup(bot, { clipId: 'a1', style: M.liveStyle(bot) }), b = M.ajarMarkup(M.KAIROS_SPEC, { clipId: 'b2', style: M.liveStyle(M.KAIROS_SPEC) });
    for (const [svg, id] of [[a, 'a1'], [b, 'b2']]) {
      assert.ok(svg.includes('data-finish="flat"'));
      assert.equal((svg.match(/<radialGradient/g) || []).length, 2, 'a body gradient and a point gradient');
      assert.ok(svg.includes(`id="${id}-g"`) && svg.includes(`id="${id}-p"`) && svg.includes(`id="${id}-b"`), 'ids derive from the instance id');
      assert.ok(svg.includes(`--aj-bodyfill:url(#${id}-g)`) && svg.includes(`--aj-pointfill:url(#${id}-p)`) && svg.includes(`filter="url(#${id}-b)"`), 'the body, point and shadow use them');
      assert.ok(svg.includes('stdDeviation="3"') && svg.includes('cy="128" rx="32" ry="5"'), 'the shadow is a soft ellipse');
    }
    const ids = [...idsOf(a), ...idsOf(b)];
    assert.equal(new Set(ids).size, ids.length, 'two Kips on one page share no id');
    assert.match(M.POSE_CSS, /\.ajar\[data-finish=flat\] \.aj-body\{fill:var\(--aj-bodyfill,var\(--m-body\)\)\}/);
    assert.match(M.POSE_CSS, /\.ajar\[data-finish=flat\] \.aj-point\{fill:var\(--aj-pointfill,var\(--m-point\)\)\}/);
    for (const texture of ['pixel']) {
      const svg = M.ajarMarkup({ ...base4(), texture }, { clipId: 'x' });
      assert.ok(!svg.includes('Gradient') && !svg.includes('<filter') && !svg.includes('--aj-bodyfill') && !svg.includes('filter='), texture + ' draws no soft light');
    }
    const halftone = M.ajarMarkup({ ...base4(), texture: 'halftone' }, { clipId: 'x', tone: 'data:image/png;base64,AA==' });
    assert.ok(halftone.includes('data-finish="flat"'));
    const still = M.ajarMarkup(bot, { clipId: 'ajc', standalone: true, style: '--m-body:rgb(217, 154, 146)', resolved: { body: 'rgb(217, 154, 146)', point: 'rgb(226, 177, 84)' } });
    const defs = still.slice(still.indexOf('<defs>'), still.indexOf('</defs>'));
    assert.ok(defs.includes('Gradient') && !defs.includes('var('), 'a static picture resolves the gradient colours');
    assert.ok(!still.replace(M.POSE_CSS, '').includes('var('), 'a static picture names no var() outside the shared pose styles');
  });
  await check('the notch poses: open widens the bite into a lid, carry trails the point', () => {
    assert.deepEqual(M.MASCOT_POSES, [...M.MASCOT_STATES, 'open', 'carry', 'walk']);
    assert.deepEqual(M.MASCOT_STATES.length, 8, 'the bot statuses are unchanged');
    for (const spec of [M.KAIROS_SPEC, bot]) {
      const all = M.MASCOT_POSES.map(state => M.ajarMarkup(spec, { state, clipId: 'c' }));
      assert.equal(new Set(all).size, M.MASCOT_POSES.length, 'every pose is its own picture');
      for (const pose of ['open', 'carry']) {
        const svg = M.ajarMarkup(spec, { state: pose, style: M.liveStyle(spec) });
        assert.ok(svg.includes(`data-state="${pose}"`), pose);
        assert.ok(filters(svg) === 1 && !COLOR.test(svg), pose + ' names no colour and draws only the soft shadow filter');
      }
    }
    assert.ok(M.ajarMarkup(M.KAIROS_SPEC).includes('class="aj-bite"'), 'the bite is addressable');
    assert.match(M.POSE_CSS, /\.ajar\[data-state=open\] \.aj-bite\{d:path\("[^"]*a27 27/, 'open widens the bite');
    assert.match(M.POSE_CSS, /\.ajar\[data-state=carry\] \.aj-orbit\{transform:rotate\(-150deg\)\}/, 'carry trails the point behind');
    assert.ok(!COLOR.test(M.POSE_CSS) && !/anim/.test(M.POSE_CSS), 'still poses, no colour');
    for (const pose of ['open', 'carry']) assert.ok(M.STATE_WORDS[pose], pose + ' has words');
    const css = fs.readFileSync(path.join(root, 'static/css/mascot.css'), 'utf8');
    const start = css.indexOf('@media (prefers-reduced-motion: no-preference)');
    const gate = css.slice(start, css.indexOf('\n}\n', start));
    assert.ok(/data-state=open\] \.aj-pt \{ animation: aj-lid/.test(gate) && /data-state=carry\] \.aj-pt \{ animation: aj-trail/.test(gate),
      'their movement is inside the motion gate');
  });
  await check('no raw colours in the mascot sources or markup, and no SVG filter but the flat floor shadow blur', () => {
    for (const file of ['static/js/mascot.js', 'static/js/kip.js', 'static/js/kipStyle.js', 'static/js/kipPicker.js', 'static/css/mascot.css', 'static/js/agentAvatar.js']) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      if (file === 'static/js/mascot.js') assert.ok(!/feTurbulence/.test(text) && (text.match(/feGaussianBlur/g) || []).length === 1, file + ' uses only the soft shadow blur');
      else assert.ok(!/<filter|feTurbulence|feGaussianBlur/.test(text), file + ' uses no SVG filters');
      const lines = text.split('\n').filter(line => COLOR.test(line) && !/^\s*(\/\/|\/\*|\*)/.test(line));
      assert.deepEqual(lines, [], file + ' names no colour');
    }
    for (const state of M.MASCOT_STATES) {
      const svg = M.ajarMarkup(bot, { state, style: M.liveStyle(bot) }) + M.POSE_CSS;
      assert.equal(filters(svg), 1);
      assert.ok(!COLOR.test(svg), state + ' markup names no colour');
    }
  });
  await check('the theme tokens behind every body colour exist', () => {
    const theme = fs.readFileSync(path.join(root, 'static/css/kairos-theme.css'), 'utf8');
    for (const key of M.AJAR_COLOR_KEYS) assert.match(theme, new RegExp(`--m-body-${key}:\\s*#${key}`, 'i'));
    for (const key of M.KIP_COLOR_KEYS.filter(key => !M.AJAR_COLOR_KEYS.includes(key))) {
      assert.match(theme, new RegExp(`--m-kip-body-${key}:\\s*#${key}`, 'i'));
      assert.ok(M.liveStyle({ color: `#${key}` }).includes(`var(--m-kip-body-${key})`));
    }
    const css = fs.readFileSync(path.join(root, 'static/css/mascot.css'), 'utf8');
    for (const name of ['--m-point', '--m-stage', '--m-shadow', '--m-halo', '--m-danger', '--m-ripple', '--m-dim', '--m-faint', '--m-gold-hi', '--m-gold-text', '--m-rose', '--m-line', '--m-ink-body', '--m-ink-eye', '--m-pastel-eye', '--m-ink-fixed'])
      assert.ok(css.includes(name + ':'), name);
  });
  await check('reduced motion: every animation is gated on prefers-reduced-motion', () => {
    const css = fs.readFileSync(path.join(root, 'static/css/mascot.css'), 'utf8');
    const gate = css.indexOf('@media (prefers-reduced-motion: no-preference)');
    const end = css.indexOf('\n}\n', gate);
    const outside = css.slice(0, gate) + css.slice(end);
    assert.ok(!/animation:\s*aj-/.test(outside), 'no keyframe runs outside the motion gate');
    assert.ok(!/animation/.test(M.POSE_CSS), 'still poses carry no animation');
  });
  await check('labels are text: the markup carries no name', () => {
    const svg = M.ajarMarkup(bot, { state: 'needs' });
    assert.ok(svg.includes('aria-hidden="true"'));
    assert.deepEqual(M.STATE_WORDS.needs, 'needs you');
  });
  await check('the eight shapes: the original three first, every shape x pose x finish draws, and the sprites follow', () => {
    assert.deepEqual(M.AJAR_SHAPES, ['round', 'squircle', 'tall', 'dome', 'wide', 'hex', 'scallop', 'ghost', 'pebble', 'capsule', 'star', 'cloud', 'diamond', 'sprout', 'mochi', 'shield', 'cat', 'octopus']);
    assert.deepEqual(M.LEGACY_SEED_SHAPES, ['round', 'squircle', 'tall']);
    for (const shape of M.AJAR_SHAPES) {
      assert.ok(M.AJAR_SHAPE_NAMES[shape] && M.SHAPE_PATHS[shape], shape + ' has a name and a path');
      for (const finish of ['flat', 'pixel']) for (const pose of M.MASCOT_POSES) {
        const svg = M.ajarMarkup({ ...bot, shape, finish }, { state: pose, clipId: 'c', style: M.liveStyle(bot) });
        assert.ok(svg.includes(`data-shape="${shape}"`) && svg.includes(`data-state="${pose}"`) && !COLOR.test(svg), `${shape} ${finish} ${pose}`);
        if (finish === 'flat') assert.ok(svg.includes(M.SHAPE_PATHS[shape]), shape + ' draws its path');
      }
      const halftone = M.ajarMarkup({ ...bot, shape, finish: 'halftone' }, { state: 'idle', clipId: 'c', tone: 'data:image/png;base64,AA==' });
      assert.ok(halftone.includes('data-finish="flat"') && halftone.includes(M.SHAPE_PATHS[shape]), shape + ' halftone');
      assert.ok(M.insideBody(shape, 70, 76) < 0 && M.insideBody(shape, 100, 36) > 0 && M.insideBody(shape, 5, 5) > 0, shape + ' sampler: centre in, bite out, corner out');
      const pal = { body: '#3a2a20', eye: '#fbf6ee', gold: '#b8893b', goldHi: '#d9b260', goldText: '#83601f', rose: '#d99a92', danger: '#a8432f', inkDim: '#6b5646', inkFaint: '#7a6553', stage: '#fbf6ee', inkFixed: '#3a2a20' };
      for (const [grid, frame] of [[24, K.kipFrame('idle', 0, { shape, acc: 'none' }, pal)], [12, K.kipMiniFrame('idle', 0, { shape, acc: 'none' }, pal)]]) {
        assert.ok(frame.size > 20, shape + ' sprite ' + grid + ' draws');
        for (const key of frame.keys()) { const [x, y] = key.split(',').map(Number); assert.ok(x >= 0 && y >= 0 && x < grid && y < grid, shape + ' stays in the ' + grid + ' grid'); }
      }
    }
    assert.equal(new Set(M.AJAR_SHAPES.map(shape => M.ajarMarkup({ ...bot, shape }, { clipId: 'c' }))).size, 18, 'eighteen different pictures');
    assert.match(M.SHAPE_PATHS.hex, /A10 10 0 0 1/, 'the hex rounds its corners with radius 10');
    assert.equal((M.SHAPE_PATHS.scallop.match(/a15 15/g) || []).length, 16, 'the scallop adds eight r15 circles');
  });
  await check('no stored bot changes shape: the seed stays over the original three, and old forms are not mapped to the new shapes', () => {
    for (let n = 0; n < 40; n++) {
      const id = 'agent-' + n, seed = M.hashId(id);
      const seeded = ['round', 'squircle', 'tall'][seed % 3];  // a literal, so editing the code's constant cannot move the test
      assert.equal(M.toAjarSpec(null, { id }).shape, seeded, id);
      for (const form of ['scallop', 'hexagon', 'cloud']) assert.equal(M.toAjarSpec({ form }, { id }).shape, seeded, form + ' keeps its seed shape');
      assert.equal(M.toAjarSpec({ ...bot, shape: 'bogus' }, { id }).shape, seeded, 'an unknown shape falls back to the seed');
    }
    for (const shape of M.AJAR_SHAPES) assert.equal(M.toAjarSpec({ ...bot, shape }).shape, shape, shape + ' is kept');
  });
  await check('v3 specs normalise and hostile values never reach the markup', () => {
    assert.deepEqual(M.toAjarSpec(bot), { version: 4, character: 'ajar', shape: 'tall', color: '#D99A92', eyes: 'pill', glasses: 'none', extra: 'scarf', texture: 'flat' }, 'a v3 look reads as v4');
    const hostile = M.toAjarSpec({ ...bot, shape: '"><script>', color: '#D99A92"/><x', acc: 'onload=1' }, { id: 'x' });
    assert.ok(M.AJAR_SHAPES.includes(hostile.shape) && M.AJAR_COLORS.includes(hostile.color) && hostile.extra === 'none' && hostile.glasses === 'none');
    assert.ok(!M.ajarMarkup(hostile).includes('<script'));
  });
  await check('v2 dot faces still read, as their nearest Ajar', () => {
    const v2 = { form: 'pill', color: '#FA70AB', finish: 'plush', face: 'smile', accessory: 'glasses' };
    assert.deepEqual(M.toAjarSpec(v2, { id: 'a1' }), { version: 4, character: 'ajar', shape: 'tall', color: '#D99A92', eyes: 'pill', glasses: 'round', extra: 'none', texture: 'flat' });
    assert.deepEqual(M.toAjarSpec(null, { id: 'a1', color: '#b9d2e3' }).color, '#B9D2E3');
  });
  await check('v2 and v3 specs both validate in the backend, the same way', () => {
    const python = process.env.KAIROS_TEST_PYTHON || path.join(root, '.venv', 'Scripts', 'python.exe');
    const script = `import json, sys
from services.agent_service import validate_avatar, nearest_ajar_color, ajar_from_legacy, avatar_as_v4
v2 = {'form': 'pill', 'color': '#FA70AB', 'finish': 'plush', 'face': 'smile', 'accessory': 'glasses'}
v3 = ${JSON.stringify(bot)}
out = {'v2': avatar_as_v4(validate_avatar(v2, 'a1')), 'v3': validate_avatar(v3), 'none': avatar_as_v4(ajar_from_legacy(None, 'a1', '#d9b260')),
       'near': [nearest_ajar_color(c) for c in ['#FA70AB', '#DD6ADC', '#A25BFF', '#4778FF', '#00B1FF', '#04BB9F', '#B6D80B', '#FFCC38', '#FF8066', '#777777']]}
bad = 0
for value in [{**v3, 'color': 'ink'}, {**v3, 'acc': 'bow'}, {**v3, 'x': 1}, {**v2, 'form': 'octopus'}]:
    try: validate_avatar(value)
    except ValueError: bad += 1
out['refused'] = bad
print(json.dumps(out))`;
    const result = spawnSync(fs.existsSync(python) ? python : 'python', ['-c', script], { cwd: root, encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: root, JARVIS_DATA_DIR: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mascot-')) } });
    assert.equal(result.status, 0, result.stderr);
    const out = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.deepEqual(out.v2, M.toAjarSpec({ form: 'pill', color: '#FA70AB', finish: 'plush', face: 'smile', accessory: 'glasses' }, { id: 'a1' }));
    assert.deepEqual(out.v3, bot, 'a v3 look is stored as v3');
    assert.deepEqual(out.none, M.toAjarSpec(null, { id: 'a1', color: '#d9b260' }), 'the default from an id agrees');
    assert.deepEqual(out.near, ['#FA70AB', '#DD6ADC', '#A25BFF', '#4778FF', '#00B1FF', '#04BB9F', '#B6D80B', '#FFCC38', '#FF8066', '#777777'].map(M.nearestAjarColor));
    assert.equal(out.refused, 4);
  });
  await check('Kip draws every state inside its grid, at both sizes', () => {
    const pal = { body: '#3a2a20', eye: '#fbf6ee', gold: '#b8893b', goldHi: '#d9b260', goldText: '#83601f', rose: '#d99a92', danger: '#a8432f', inkDim: '#6b5646', inkFaint: '#7a6553', stage: '#fbf6ee', inkFixed: '#3a2a20' };
    for (const state of [...M.MASCOT_STATES, 'walk']) for (let f = 0; f < K.KIP_LOOPS[state]; f++) {
      for (const [grid, frame] of [[24, K.kipFrame(state, f, bot, pal)], [12, K.kipMiniFrame(state, f, bot, pal)]]) {
        assert.ok(frame.size > 20, `${state} ${f} draws`);
        for (const key of frame.keys()) { const [x, y] = key.split(',').map(Number); assert.ok(x >= 0 && y >= 0 && x < grid && y < grid); }
      }
    }
    const lines = K.kipHalfBlocks(K.kipFrame('idle', 0, bot, pal), { color: false });
    assert.ok(lines.length <= 12 && lines.every(line => /^[ ▀▄█]*$/.test(line)));
  });
  // -- the pixel style --------------------------------------------------------------------
  // The body path is runs of square cells ('M x y h w v s h-w z'); a point is inside when a run covers it.
  const cellsOf = svg => [...svg.matchAll(/<path (?:class="aj-px-hi" )?d="([^"]*)"/g)].map(match => [...match[1].matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h-[\d.]+z/g)].map(run => run.slice(1).map(Number)));
  const covers = (runs, x, y) => runs.some(([rx, ry, w, h]) => x >= rx && x < rx + w && y >= ry && y < ry + h);
  await check('the pixel finish draws a crisp grid body for every shape, grid and state', () => {
    assert.ok(M.AJAR_FINISHES.includes('pixel'));
    for (const shape of M.AJAR_SHAPES) for (const grid of [14, 20]) {
      const size = 140 / grid;
      const svg = M.ajarMarkup({ ...bot, shape, finish: 'pixel' }, { state: 'idle', grid });
      assert.ok(svg.includes('data-finish="pixel"'), 'the finish is on the svg');
      assert.ok(!svg.includes('clip-path') && !svg.includes('<image'), 'no clipped shape, no raster');
      const [body, light] = cellsOf(svg);
      assert.ok(body.length > (['wide','cloud','mochi'].includes(shape) ? 7 : 8), shape + ' ' + grid + ' draws rows of cells');
      for (const [x, y, w, h] of [...body, ...light]) {
        assert.ok(Math.abs(x / size - Math.round(x / size)) < 1e-9 && Math.abs(y / size - Math.round(y / size)) < 1e-9 && Math.abs(w / size - Math.round(w / size)) < 1e-9 && Math.abs(h - size) < 1e-9, 'every run sits on the grid');
        assert.ok(x >= 0 && y >= 0 && x + w <= 140 && y + h <= 140, 'inside the face');
      }
      assert.ok(covers(body, 70, 76), shape + ' ' + grid + ': the body covers the centre');
      assert.ok(!covers(body, 100, 36), shape + ' ' + grid + ': the bite is cut out for the point');
      assert.ok(light.length > 0 && light.every(([x, y]) => covers(body, x + size / 2, y + size / 2)), 'the light cells stay on the body');
      assert.ok(covers(body, 55, 75) && covers(body, 79, 75), shape + ' ' + grid + ': the body sits behind both eyes');
    }
    const states = M.MASCOT_STATES.map(state => M.ajarMarkup({ ...bot, finish: 'pixel' }, { state }));
    assert.equal(new Set(states).size, 8, 'every state is its own pixel Kip');
    for (const svg of states) {
      assert.ok(svg.includes('class="aj-eye"') && svg.includes('aj-pt') && svg.includes('aj-point') && svg.includes('aj-mouth'), 'eyes, point and mouth are still there');
      assert.ok(!COLOR.test(svg) && !svg.includes('<filter'), 'the pixel markup names no colour and uses no filter');
    }
    assert.ok(M.ajarMarkup(M.KAIROS_SPEC, { finish: 'pixel' }).includes('data-finish="flat"'), 'a flat spec is unchanged');
    assert.equal(M.pixelGrid(16), 14); assert.equal(M.pixelGrid(40), 14); assert.equal(M.pixelGrid(96), 20); assert.equal(M.pixelGrid(0), 20);
    assert.equal(M.pixelBody('round', 20), M.pixelBody('round', 20), 'a body is built once per shape and grid');
    const kairos = M.ajarMarkup({ ...M.KAIROS_SPEC, texture: 'pixel' }, { state: 'needs' });
    assert.ok(kairos.includes('data-finish="pixel"') && kairos.includes('data-state="needs"'), 'Kairos itself draws in the pixel style');
  });
  await check('the pixel pose sheet keeps the eyes and point readable and stays crisp', () => {
    for (const rule of ['.ajar[data-finish=pixel]{shape-rendering:crispEdges}', '.ajar[data-finish=pixel] :is(.aj-eye,.aj-mouth){rx:0}'])
      assert.ok(M.POSE_CSS.includes(rule), rule);
    assert.ok(!/anim/.test(M.POSE_CSS), 'still poses carry no animation');
    const css = fs.readFileSync(path.join(root, 'static/css/mascot.css'), 'utf8');
    assert.ok(/kairos-mascot\[still\] \* \{ animation: none !important/.test(css), 'a still pixel Kip does not move');
    assert.ok(/@media \(prefers-reduced-motion: reduce\) \{\s*kairos-mascot, kairos-mascot \* \{ animation: none !important/.test(css), 'reduced motion stops it');
    assert.ok(/kip-swap/.test(css.slice(0, css.indexOf('@media (prefers-reduced-motion: reduce)'))), 'the style crossfade is inside the motion gate');
  });
  // -- look v4: the parts (Kip companion update K0) ----------------------------------------------
  await check('v3 drawings preserve original hashes or the Classic equivalent for retired finishes', () => {
    const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'mascot-v3-golden.json'), 'utf8'));
    const crypto = require('node:crypto');
    const hash = svg => crypto.createHash('sha1').update(svg.replace(/ data-acc="[^"]*"/, '').replace(/ data-eyes="[^"]*" data-glasses="[^"]*" data-extra="[^"]*"/, '')).digest('hex').slice(0, 16);
    let count = 0;
    for (const [key, expected] of Object.entries(golden)) {
      const [shape, acc, finish, state, color] = key.split('|');
      const svg = M.ajarMarkup({ version: 3, character: 'ajar', shape, color, acc, finish }, { state, clipId: 'c', style: '', tone: 'data:image/png;base64,AA==' });
      assert.equal(hash(svg), finish === 'halftone' ? golden[key.replace('|halftone|', '|flat|')] : expected, key);
      count++;
    }
    assert.equal(count, 1440, 'every shape x accessory x finish x pose x (pastel, ink)');
  });
  await check('look v4 vocabulary, defaults and the colour tokens', () => {
    assert.deepEqual(P.EYES, ['pill', 'round', 'wide', 'bright', 'level', 'sleepy', 'smiling', 'small', 'determined', 'curious', 'robotic']);
    assert.deepEqual(P.GLASSES, ['none', 'round', 'half', 'frames', 'visor', 'shades', 'monocle', 'square']);
    assert.deepEqual(P.EXTRAS, ['none', 'laurel', 'quill', 'rays', 'scarf', 'wings', 'forelock', 'sprig', 'beanie', 'crown', 'headphones', 'wizard', 'halo', 'bowtie', 'cape', 'backpack']);
    assert.deepEqual(P.TEXTURES, ['flat', 'pixel', 'soft3d', 'fluffy', 'clay', 'glass', 'sketch', 'plush', 'neon', 'paper', 'retro', 'mono']);
    assert.deepEqual(P.KIP_COLOR_KEYS.slice(0, 6), M.AJAR_COLOR_KEYS, 'the six pastels stay first, so no seed moves');
    assert.deepEqual(P.KIP_COLOR_KEYS.slice(6), ['a9c9c2', 'c9a08a', 'a7a3c9'], 'Mist, Clay and Dusk');
    assert.deepEqual(M.KAIROS_SPEC, { version: 4, character: 'ajar', shape: 'round', color: 'ink', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' });
    assert.deepEqual(P.LAYER_ORDER, ['back', 'body', 'texture', 'neck', 'eyes', 'glasses', 'front', 'point']);
    assert.deepEqual(P.partsFromV3('spectacles', 'pixel'), { glasses: 'round', extra: 'none', texture: 'pixel' });
    assert.deepEqual(P.partsFromV3('quill', 'flat'), { glasses: 'none', extra: 'quill', texture: 'flat' });
    assert.equal(P.legacyAccessory({ glasses: 'round', extra: 'none' }), 'spectacles');
  });
  await check('every v4 combination draws in every pose, with the bite and the point, no filter and no colour', () => {
    const base = { version: 4, character: 'ajar', shape: 'round', color: '#B5C7A5', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' };
    const one = (spec, state, extra = {}) => {
      const svg = M.ajarMarkup(spec, { state, clipId: 'k', style: M.liveStyle(spec), tone: 'data:image/png;base64,AA==', ...extra });
      assert.ok(svg.includes('class="aj-bite"') && svg.includes('class="aj-point"'), 'the bite and the point are always drawn');
      assert.ok(filters(svg) === (spec.texture === 'flat' ? 1 : 0) && !COLOR.test(svg) && !/NaN|undefined/.test(svg), JSON.stringify(spec) + ' ' + state);
      const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
      assert.equal(new Set(ids).size, ids.length, 'ids are unique');
      for (const id of ids) assert.ok(svg.includes(`url(#${id})`) || (id === 'k' && spec.texture === 'pixel'), id + ' is used');
      return svg;
    };
    let drawn = 0;
    for (const eyes of P.EYES) for (const glasses of P.GLASSES) for (const extra of P.EXTRAS) for (const texture of P.TEXTURES) {
      const spec = { ...base, eyes, glasses, extra, texture };
      for (const state of drawn % 7 === 0 ? M.MASCOT_POSES : ['idle', 'sleeping']) { one(spec, state); drawn++; }
    }
    assert.ok(drawn > 1600, 'every combination drew: ' + drawn);
    for (const eyes of P.EYES) for (const state of M.MASCOT_POSES) {
      const svg = one({ ...base, eyes }, state);
      assert.ok(svg.includes(`data-eyes="${eyes}"`) && svg.includes('class="aj-happy"') && svg.includes('class="aj-shut"'), `${eyes} has its shut and happy forms`);
      assert.ok(svg.includes('class="aj-eye') , `${eyes} has an eye`);
    }
    for (const color of [...M.KIP_COLORS, 'ink']) one({ ...base, color }, 'idle');
  });
  await check('the layers run back extras, body, texture, neck, eyes, glasses, front extras, point', () => {
    const spec = { ...base4(), texture: 'engraved', extra: 'scarf', glasses: 'half' };
    const svg = M.ajarMarkup(spec, { clipId: 'k', style: '' });
    const at = text => { const i = svg.indexOf(text); assert.ok(i >= 0, text); return i; };
    assert.ok(at('class="aj-body"') < at('acc-scarf') && at('acc-scarf') < at('class="aj-eyes"')
      && at('class="aj-eyes"') < at('acc-glasses') && at('acc-glasses') < at('class="aj-orbit"'), 'body, texture, neck, eyes, glasses, point');
    const back = M.ajarMarkup({ ...base4(), extra: 'wings' }, { clipId: 'k' }), front = M.ajarMarkup({ ...base4(), extra: 'sprig' }, { clipId: 'k' });
    assert.ok(back.indexOf('acc-wings') < back.indexOf('class="aj-body"'), 'wings are a back extra');
    assert.ok(front.indexOf('acc-sprig') > front.indexOf('class="aj-face"') && front.indexOf('acc-sprig') < front.indexOf('class="aj-orbit"'), 'a sprig is a front extra');
    assert.ok(!M.ajarMarkup({ ...base4(), texture: 'flat' }, { clipId: 'k' }).includes('<pattern'), 'flat has no pattern');
    const pixel = M.ajarMarkup({ ...base4(), texture: 'pixel', extra: 'wings', eyes: 'bright' }, { clipId: 'k' });
    assert.ok(pixel.includes('data-finish="pixel"') && pixel.includes('acc-wings'), 'pixel draws the body as cells and keeps the new parts as drawn');
    for (const texture of ['engraved', 'grain']) {
      assert.ok(M.ajarMarkup({ ...base4(), texture }, { clipId: 'k' }).includes(`data-finish="flat"`), texture);
    }
  });
  await check('unknown part names never reach the markup', () => {
    const hostile = M.toAjarSpec({ version: 4, character: 'ajar', shape: 'round', color: '#B5C7A5', eyes: '"><script>', glasses: 'onload=1', extra: 'bow', texture: 'x' });
    assert.deepEqual([hostile.eyes, hostile.glasses, hostile.extra, hostile.texture], ['pill', 'none', 'none', 'flat']);
    assert.ok(!M.ajarMarkup({ ...hostile, eyes: '"><script>' }).includes('<script'));
    assert.equal(M.toAjarSpec({ version: 4, character: 'ajar', shape: 'round', color: '#A9C9C2' }).color, '#A9C9C2', 'Mist is a colour');
  });
  await check('the bite and the point cannot be turned off, and unknown parts are refused by the server', () => {
    const python = process.env.KAIROS_TEST_PYTHON || path.join(root, '.venv', 'Scripts', 'python.exe');
    const script = `import json
from services.agent_service import validate_avatar, avatar_as_v4
good = {'version': 4, 'character': 'ajar', 'shape': 'dome', 'color': '#B5C7A5', 'eyes': 'wide', 'glasses': 'visor', 'extra': 'wings', 'texture': 'paper'}
out = {'good': validate_avatar(good), 'v3like': validate_avatar({**good, 'eyes': 'pill', 'glasses': 'round', 'extra': 'none', 'texture': 'halftone'}),
       'v3back': avatar_as_v4(validate_avatar({'version': 3, 'character': 'ajar', 'shape': 'tall', 'color': '#D99A92', 'acc': 'spectacles', 'finish': 'halftone'})),
       'mist_bot': 0, 'mist_kip': validate_avatar({**good, 'color': '#A9C9C2'}, kip=True)['color'], 'ink_kip': validate_avatar({**good, 'color': 'ink'}, kip=True)['color']}
bad = 0
for value in [{**good, 'eyes': 'x'}, {**good, 'glasses': 'invalid'}, {**good, 'extra': 'bow'}, {**good, 'texture': 'plaid'}, {**good, 'bite': False},
              {**good, 'point': None}, {**good, 'bite': 'off'}, {**good, 'color': 'ink'}, {**good, 'color': '#A9C9C2'}, {**good, 'color': '#123456'},
              {'version': 4, 'character': 'ajar', 'shape': 'round'}, {**good, 'character': 'robot'}, {**good, 'eyes': ['pill']}]:
    try: validate_avatar(value)
    except ValueError: bad += 1
out['refused'] = bad
print(json.dumps(out))`;
    const result = spawnSync(fs.existsSync(python) ? python : 'python', ['-c', script], { cwd: root, encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: root, JARVIS_DATA_DIR: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mascot4-')) } });
    assert.equal(result.status, 0, result.stderr);
    const out = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(out.refused, 13, 'every bad look is refused (bite and point are not fields; ink and the muted colours are Kip-only)');
    assert.deepEqual(out.good, { version: 4, character: 'ajar', shape: 'dome', color: '#B5C7A5', eyes: 'wide', glasses: 'visor', extra: 'wings', texture: 'paper' });
    assert.deepEqual(out.v3like, { version: 3, character: 'ajar', shape: 'dome', color: '#B5C7A5', acc: 'spectacles', finish: 'flat' }, 'a look a v3 record can say stays v3');
    assert.deepEqual(out.v3back, M.toAjarSpec({ version: 3, character: 'ajar', shape: 'tall', color: '#D99A92', acc: 'spectacles', finish: 'halftone' }), 'the server and the client read v3 as the same v4');
    assert.deepEqual([out.mist_kip, out.ink_kip], ['#A9C9C2', 'ink']);
  });
  await check('compactLook says a look the way the server stores it: v3 when a v3 record can, else v4', () => {
    const base = base4();
    const cases = [{}, { extra: 'scarf' }, { glasses: 'round' }, { glasses: 'round', extra: 'quill' }, { glasses: 'half' }, { eyes: 'wide' }, { extra: 'wings' },
      { texture: 'pixel' }, { texture: 'flat' }, { texture: 'paper' }, { color: '#A9C9C2' }, { color: 'ink' }, { color: '#D9B260', extra: 'laurel', texture: 'flat' }]
      .map(change => ({ ...base, ...change }));
    const python = process.env.KAIROS_TEST_PYTHON || path.join(root, '.venv', 'Scripts', 'python.exe');
    const script = `import json, sys
from services.agent_service import validate_avatar
out = []
for look in json.loads(sys.argv[1]):
    try: out.append(validate_avatar(look, kip=True))
    except ValueError: out.append(None)
print(json.dumps(out))`;
    const result = spawnSync(fs.existsSync(python) ? python : 'python', ['-c', script, JSON.stringify(cases)], { cwd: root, encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: root, JARVIS_DATA_DIR: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mascot-compact-')) } });
    assert.equal(result.status, 0, result.stderr);
    const stored = JSON.parse(result.stdout.trim().split('\n').pop());
    cases.forEach((look, i) => assert.deepEqual(P.compactLook(look), stored[i], JSON.stringify(look)));
    assert.equal(P.compactLook(base).version, 3, 'the plain look is a v3 look');
    assert.equal(P.compactLook({ ...base, eyes: 'round' }).version, 4);
    // The picker's accessory group keeps the old attribute for the old checks and readers.
    const svg = M.ajarMarkup({ ...base, glasses: 'round' }, { clipId: 'k' });
    assert.ok(svg.includes('data-acc="spectacles"') && M.ajarMarkup({ ...base, extra: 'quill' }, { clipId: 'k' }).includes('data-acc="quill"'));
  });
  // -- the Kip style setting ---------------------------------------------------------------
  const S = await import(pathToFileURL(path.join(root, 'static/js/kipStyle.js')).href);
  await check('the Kip style setting has four values and migrates the old on/off', () => {
    assert.deepEqual(S.KIP_STYLES, [...M.AJAR_FINISHES, 'hidden']);
    assert.deepEqual(M.AJAR_FINISHES, ['flat', 'pixel', 'soft3d', 'fluffy', 'clay', 'glass', 'sketch', 'plush', 'neon', 'paper', 'retro', 'mono'], 'every visible style is a finish');
    for (const style of S.KIP_STYLES) assert.equal(S.kipStyleOf({ kip: style }), style);
    assert.equal(S.kipStyleOf({ mascot: false }), 'hidden', 'the old off is hidden');
    assert.equal(S.kipStyleOf({ mascot: true }), S.DEFAULT_KIP_STYLE, 'the old on keeps the current look (Soft light on Home)');
    assert.equal(S.DEFAULT_KIP_STYLE, 'flat', 'Home defaults to Soft light (David, 2026-12-12)'); assert.equal(S.kipStyleOf({ kip: 'halftone' }), 'flat', 'retired choices use Classic');
    assert.equal(S.kipStyleOf({}), S.DEFAULT_KIP_STYLE); assert.equal(S.kipStyleOf(null), S.DEFAULT_KIP_STYLE);
    assert.equal(S.kipStyleOf({ kip: 'unlisted', mascot: false }), 'hidden', 'an unknown style falls back to the old switch');
    assert.equal(S.kipStyleOf({ kip: 'pixel', mascot: false }), 'pixel', 'the new setting wins over the old one');
    for (const style of S.KIP_STYLES) assert.ok(S.KIP_STYLE_NAMES[style], style + ' has a name');
  });
  await check('appearance keeps the style with the other choices and derives the on/off from it', () => {
    const text = fs.readFileSync(path.join(root, 'static/js/appearance.js'), 'utf8');
    assert.ok(text.includes('value.kip = kipStyleOf(raw);') && text.includes("value.mascot = value.kip !== 'hidden';"), 'normalize derives mascot from the style');
    assert.ok(text.includes('root.dataset.kip = settings.kip;') && text.includes("root.dataset.mascot = settings.mascot ? 'on' : 'off';"), 'the root carries both');
    assert.ok(text.includes("typeof patch.mascot === 'boolean' && !('kip' in patch)"), 'the old updateAppearance({ mascot }) still works');
    const notch = fs.readFileSync(path.join(root, 'static/js/notchShell.js'), 'utf8');
    assert.ok(notch.includes('kipStyleOf(settings)') && !/finish: 'flat'/.test(notch), 'the notch follows the style');
  });
  await check('the Home switcher and the Appearance control share one picker', () => {
    const picker = fs.readFileSync(path.join(root, 'static/js/kipPicker.js'), 'utf8');
    assert.ok(picker.includes("role: 'radiogroup'") && picker.includes("role: 'radio'") && picker.includes('ArrowRight'), 'a keyboard-operable radio group');
    assert.ok(picker.includes('openMobileSheet') && picker.includes("class: 'kip-menu'"), 'a sheet on phones, a popover on desktop');
    assert.ok(picker.includes("'Show Kip'"), 'hidden reads Show Kip');
    assert.match(fs.readFileSync(path.join(root, 'static/js/mobileShell.js'), 'utf8'), /wireKipSwitch\(kipButton/, 'the phone launch Kip is the switch');
    assert.match(fs.readFileSync(path.join(root, 'static/js/views/appearancePanel.js'), 'utf8'), /kipChoices\(\)/, 'Appearance uses the same choices');
  });
  await check('the CLI assets are current', () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'build_kip_assets.cjs'), '--check'], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
  console.log('PASS: ' + passed.join('; '));

  if (process.argv.includes('--no-render')) return;
  const electron = process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron');
  const render = spawnSync(electron, [path.join(__dirname, 'mascot-render.cjs')], { stdio: 'inherit', windowsHide: true, timeout: 240000 });
  if (render.status !== 0) { console.error('FAIL: renderer checks'); process.exit(1); }
})().catch(error => { console.error(error.stack || error.message); console.error('Passed before failing: ' + passed.join('; ')); process.exit(1); });
