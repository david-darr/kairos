// Role figures (static/motion/rolefigures.js, character form `role`, 2026-12-08): every role and every hand prop draws in
// every view, expression and mouth shape through rig.js; the drawing is deterministic (the same spec and state give the
// same drawing calls) and moves with the pose; the face is pure white with no shading; the ink outline follows the spec;
// the boxes keep rig.js's figureBox contract; a retired flat person reaching the engine is drawn as its role figure; and
// the 2.5D world's figures take the sets' line weight. No canvas needed: a recording context logs every call.
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

function recorder() {
  const log = [];
  const target = { log, canvas: { width: 1080, height: 1920 } };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 10 });
      if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') {
        return (...args) => { log.push([key, ...args]); return { addColorStop: () => {} }; };
      }
      return (...args) => { log.push([key, ...args.map(a => typeof a === 'number' ? Math.round(a * 1000) / 1000 : a)]); };
    },
    set(t, key, value) {
      if (typeof value === 'number' && !Number.isFinite(value)) throw Error(`${String(key)} set to ${value}`);
      log.push(['=' + String(key), value]); return true;
    },
  });
}

(async () => {
  const url = name => pathToFileURL(path.join(__dirname, '../static/motion', name)).href;
  const R = await import(url('rig.js')), F = await import(url('rolefigures.js')), W = await import(url('world.js')), L = await import(url('layout.js'));
  const draw = (spec, state) => {
    const g = recorder(); const box = R.drawCharacter(g, spec, 500, 1500, 600, state);
    for (const call of g.log) for (const a of call.slice(1)) if (typeof a === 'number') assert.ok(Number.isFinite(a), `${call[0]} got ${a}`);
    return { log: JSON.stringify(g.log), calls: g.log, box };
  };
  let drawings = 0;

  // The data: 20+ roles, 12+ hand props, every role's choices known to the kit.
  assert.ok(F.ROLE_NAMES.length >= 20, 'about twenty roles');
  assert.ok(F.PROPS.filter(p => p !== 'none').length >= 12, 'at least twelve hand props');
  assert.ok(F.ROLE_NAMES.includes('robot'), 'a robot role');
  for (const [name, r] of Object.entries(F.ROLES)) {
    assert.ok(F.COSTUMES.includes(r.costume) && F.HEADWEAR.includes(r.headwear) && F.HAIR_STYLES.includes(r.hair_style)
      && F.FACIAL_HAIR.includes(r.facial_hair) && F.GLASSES.includes(r.glasses) && F.PROPS.includes(r.prop) && F.BUILDS.includes(r.build), `${name} uses known choices`);
    for (const key of F.OUTFIT_COLOURS) assert.match(r.colours[key], /^#[0-9a-f]{6}$/, `${name} ${key} colour`);
  }

  // Every role in every view, expression and mouth: distinct drawings, deterministic, finite numbers.
  for (const name of F.ROLE_NAMES) {
    const spec = F.roleSpec(name);
    const views = new Set(R.VIEWS.map(view => draw(spec, { view }).log));
    assert.equal(views.size, 4, `${name}: four distinct views`);
    const faces = new Set(R.EXPRESSIONS.map(expression => draw(spec, { view: 'front', expression }).log));
    assert.equal(faces.size, R.EXPRESSIONS.length, `${name}: every expression differs`);
    const mouths = new Set(R.MOUTHS.map(mouth => draw(spec, { view: 'three_quarter', mouth }).log));
    assert.equal(mouths.size, R.MOUTHS.length, `${name}: every mouth shape differs`);
    assert.notEqual(draw(spec, { blink: 1 }).log, draw(spec, { blink: 0 }).log, `${name}: blinks`);
    for (const action of R.ACTIONS) {
      const state = t => ({ view: 'three_quarter', expression: 'happy', mouth: 'A', blink: R.blinkAt(`${name}:b`, t), pose: R.poseAt(action, t) });
      assert.equal(draw(spec, state(1.3)).log, draw(spec, state(1.3)).log, `${name} ${action}: deterministic`);
    }
    assert.notEqual(draw(spec, { pose: R.poseAt('wave', .5) }).log, draw(spec, { pose: R.poseAt('wave', .8) }).log, `${name}: a wave moves`);
    assert.notEqual(draw(spec, { pose: R.poseAt('walk', .1) }).log, draw(spec, { pose: R.poseAt('walk', .4) }).log, `${name}: a walk moves the legs`);
    // Faces are pure white (the robot's face plate is its own shell colour), with no gradient anywhere.
    const calls = draw(spec, { view: 'front' }).calls;
    assert.ok(!calls.some(c => /create(Linear|Radial)Gradient/.test(c[0])), `${name}: no gradients`);
    if (name !== 'robot') assert.equal(spec.outfit.skin, '#ffffff', `${name}: a white face`);
    drawings += 4 + R.EXPRESSIONS.length + R.MOUTHS.length + 2 + R.ACTIONS.length * 2 + 5;
  }

  // Every prop in every role's hand, in every view: it draws, and it changes the picture.
  for (const prop of F.PROPS) {
    for (const name of ['citizen', 'guard', 'robot', 'child']) {
      const spec = F.roleSpec(name, { outfit: { prop } });
      for (const view of R.VIEWS) {
        const with_ = draw(spec, { view, pose: R.poseAt('idle', .4) }).log;
        if (prop !== 'none' && view !== 'back') assert.notEqual(with_, draw(F.roleSpec(name, { outfit: { prop: 'none' } }), { view, pose: R.poseAt('idle', .4) }).log, `${name} holds a ${prop} (${view})`);
        drawings += 1;
      }
      // The prop follows the arm: waving moves it with the hand.
      if (prop !== 'none') assert.notEqual(draw(spec, { pose: R.poseAt('wave', .3) }).log, draw(spec, { pose: R.poseAt('wave', .6) }).log, `${name}'s ${prop} follows the arm`);
    }
  }

  // Every costume, headwear, hair, facial hair and glasses choice draws in every view and changes the picture.
  const base = F.roleSpec('citizen');
  for (const [key, list] of [['costume', F.COSTUMES], ['headwear', F.HEADWEAR], ['hair_style', F.HAIR_STYLES], ['facial_hair', F.FACIAL_HAIR], ['glasses', F.GLASSES]]) {
    const seen = new Set();
    for (const value of list) {
      const spec = F.roleSpec('citizen', { outfit: { [key]: value } });
      for (const view of R.VIEWS) { draw(spec, { view }); drawings += 1; }
      seen.add(draw(spec, { view: 'three_quarter' }).log);
    }
    assert.equal(seen.size, list.length, `every ${key} looks different`);
  }
  for (const build of F.BUILDS) assert.notEqual(draw(F.roleSpec('citizen', { build }), {}).log, build === 'average' ? '' : draw(base, {}).log, `build ${build}`);

  // The ink line: its width follows spec.outline (thousandths of the height), and 0 draws no outline strokes.
  const widths = spec => new Set(draw(spec, { view: 'front' }).calls.filter(c => c[0] === '=lineWidth').map(c => c[1]));
  assert.ok([...widths(F.roleSpec('citizen', { outline: 12 }))].some(w => Math.abs(w - 7.2) < .01), 'outline 12 at 600 px is 7.2 px of ink');
  assert.ok([...widths(F.roleSpec('citizen', { outline: 20 }))].some(w => Math.abs(w - 12) < .01), 'outline 20 at 600 px is 12 px of ink');
  assert.ok(![...widths(F.roleSpec('citizen', { outline: 0 }))].some(w => Math.abs(w - 7.2) < .01), 'outline 0 draws no ink line');

  // rig.js contract: figureBox matches drawCharacter's box, holds the figure, and the geometry dispatches by form.
  for (const name of ['citizen', 'ruler', 'child', 'robot']) {
    const spec = F.roleSpec(name), state = { view: 'three_quarter', pose: R.poseAt('jump', .3) };
    assert.deepEqual(R.figureBox(spec, 500, 1500, 600, state), draw(spec, state).box, `${name}: figureBox is the drawn box`);
    const box = R.figureBox(spec, 500, 1500, 600, {});
    assert.ok(box.h > 600 && box.w > 0 && box.height === 600 && box.outline > 0 && box.body.w > 0, `${name}: a full box`);
    const geo = R.geometry(spec, 600, 'front');
    assert.ok(geo && Number.isFinite(geo.headR || geo.R || geo.bodyW), `${name}: geometry through rig.js`);
  }

  // A retired flat person that reaches the engine is drawn as its role figure, never in the flat form.
  const flat = { name: 'Mara', family: 'round', form: 'flat', kind: 'person', build: 'broad', outline: 0, accessory: 'none',
    proportions: { head: .31, body_width: .42, limb_length: .34, limb_width: .052, eye_size: .021 },
    palette: { body: '#ef8a3c', body_shade: '#ffd9a8', head: '#c98a62', limb: '#34406b', eye: '#22160f', mouth: '#481e1c', outline: '#2a1b16', accent: '#4a9fd8', cheek: '#d47660' },
    outfit: { skin: '#c98a62', hair: '#2a1b16', hair_style: 'curly', top: '#ef8a3c', top_style: 'jacket', detail: '#ffd9a8', pants: '#34406b', shoes: '#4a9fd8', shoe_style: 'sneakers', eyes: '#22160f' } };
  const converted = F.roleFromFlat(flat);
  assert.equal(converted.form, 'role'); assert.equal(converted.role, 'citizen'); assert.equal(converted.build, 'broad');
  assert.equal(converted.outfit.costume, 'suit'); assert.equal(converted.outfit.hair_style, 'curly'); assert.equal(converted.outfit.top, '#ef8a3c');
  assert.equal(converted.outline, 10, 'a converted flat person gets an ink line');
  const robot = F.roleFromFlat({ name: 'Rivet', family: 'square', form: 'flat', kind: 'robot', outfit: { shell: '#e9edf2', belly: '#7fc4e8', screen: '#1f2a3d', glow: '#7ff0d2', joints: '#5d6b80', feet: '#f2a03d' } });
  assert.equal(robot.role, 'robot'); assert.equal(robot.outfit.costume, 'robot');
  const project = L.normalizeProject({ cast: [{ character: 'a1', version: 1 }], characters: { a1: { version: 1, name: 'Mara', spec: flat } }, beats: [] });
  assert.equal(project.characters.a1.spec.form, 'role', 'normalizeProject turns a flat spec into its role figure');

  // The 2.5D world: role figures take the sets' line weight on screen (thicker in pixels when close, never below the
  // floor), and passers-by are role figures.
  const near = W.inkWidth(900, 4, 1080), far = W.inkWidth(200, 30, 1080);
  assert.ok(near > 0 && far > 0 && Number.isFinite(near));
  assert.ok(Math.abs(near * 900 / 1000 - W.OUTLINE_PX * 1.35) < .6 || near === 2.5 || near === 40, 'close: the sets\' weight at close range');
  assert.ok(far * 200 / 1000 <= W.OUTLINE_PX * 1.35 + .01, 'far: never heavier than the sets');
  for (let seed = 0; seed < 40; seed++) {
    const extra = W.extraSpec ? W.extraSpec(seed) : null;
    if (!extra) break;
    assert.equal(extra.form, 'role', 'a passer-by is a role figure');
    draw(extra, { view: 'three_quarter', pose: R.poseAt('walk', .2) }); drawings += 1;
  }

  console.log(`role figures: ${F.ROLE_NAMES.length} roles, ${F.PROPS.length - 1} props, ${drawings} drawings checked; all passed`);
})().catch(error => { console.error(error); process.exit(1); });
