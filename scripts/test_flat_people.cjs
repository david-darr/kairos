// Flat people (static/motion/flatpeople.js, character form `flat`, retired from every video on 2026-12-08: the engine
// draws any flat spec as its role figure, scripts/test_role_figures.cjs; the module stays for old data): the drawing is deterministic (the same spec and state
// give the same drawing calls, so the same pixels), it covers every view, expression, mouth shape, action and outfit
// style, it uses no gradient, rig.js dispatches to it, and a scene lays a flat character out like any other.
// No canvas needed: a recording context logs every call and property set.
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

function recorder() {
  const log = [];
  const target = { log, canvas: { width: 1920, height: 1080 } };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'measureText') return text => ({ width: String(text).length * 10 });
      if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') {
        return (...args) => { log.push([key, ...args]); return { addColorStop: () => {} }; };
      }
      return (...args) => { log.push([key, ...args.map(a => typeof a === 'number' ? Math.round(a * 1000) / 1000 : a)]); };
    },
    set(t, key, value) { log.push(['=' + String(key), value]); return true; },
  });
}

(async () => {
  const url = name => pathToFileURL(path.join(__dirname, '../static/motion', name)).href;
  const R = await import(url('rig.js')), F = await import(url('flatpeople.js')), S = await import(url('scene.js')), L = await import(url('layout.js'));
  const proportions = { person: { head: .31, body_width: .42, limb_length: .34, limb_width: .052, eye_size: .021 },
    robot: { head: .36, body_width: .44, limb_length: .29, limb_width: .036, eye_size: .03 } };
  const person = (outfit = {}, extra = {}) => ({ name: 'Mara', family: 'round', form: 'flat', kind: 'person', build: 'average', outline: 0,
    accessory: 'none', proportions: proportions.person,
    palette: { body: '#ef8a3c', body_shade: '#ffd9a8', head: '#c98a62', limb: '#34406b', eye: '#22160f', mouth: '#481e1c', outline: '#2a1b16', accent: '#4a9fd8', cheek: '#d47660' },
    outfit: { skin: '#c98a62', hair: '#2a1b16', hair_style: 'curly', top: '#ef8a3c', top_style: 'hoodie', detail: '#ffd9a8', pants: '#34406b',
      shoes: '#4a9fd8', shoe_style: 'sneakers', eyes: '#22160f', ...outfit }, ...extra });
  const robot = { name: 'Rivet', family: 'square', form: 'flat', kind: 'robot', build: 'average', outline: 0, accessory: 'none', proportions: proportions.robot,
    palette: { body: '#e9edf2', body_shade: '#7fc4e8', head: '#1f2a3d', limb: '#5d6b80', eye: '#7ff0d2', mouth: '#7ff0d2', outline: '#696b6d', accent: '#f2a03d', cheek: '#416f71' },
    outfit: { shell: '#e9edf2', belly: '#7fc4e8', screen: '#1f2a3d', glow: '#7ff0d2', joints: '#5d6b80', feet: '#f2a03d' } };
  const draw = (spec, state) => { const g = recorder(); const box = R.drawCharacter(g, spec, 500, 900, 400, state); return { log: JSON.stringify(g.log), calls: g.log, box }; };

  // Deterministic: the same spec and state draw the same calls; time changes the pose and the drawing.
  for (const spec of [person(), robot]) {
    for (const action of R.ACTIONS) {
      const state = t => ({ view: 'three_quarter', expression: 'happy', mouth: 'A', blink: R.blinkAt('mara:b1', t), pose: R.poseAt(action, t) });
      assert.equal(draw(spec, state(1.3)).log, draw(spec, state(1.3)).log, `${spec.kind} ${action} is deterministic`);
    }
    assert.notEqual(draw(spec, { pose: R.poseAt('wave', .5) }).log, draw(spec, { pose: R.poseAt('wave', .8) }).log, 'a wave moves');
    assert.notEqual(draw(spec, { pose: R.poseAt('walk', .1) }).log, draw(spec, { pose: R.poseAt('walk', .4) }).log, 'a walk moves');
  }

  // Coverage: every view, expression, mouth and action, for people in every outfit style and for the robot.
  const variants = [robot];
  for (const hair_style of ['short', 'messy', 'curly', 'long', 'bun', 'buzz', 'bald']) variants.push(person({ hair_style }));
  for (const top_style of ['hoodie', 'tee', 'jacket', 'sweater']) variants.push(person({ top_style }));
  variants.push(person({ shoe_style: 'boots' }), person({}, { outline: 8 }), person({}, { build: 'round', proportions: { ...proportions.person, body_width: .54 } }));
  for (const spec of variants) {
    const seen = { views: new Set(), expressions: new Set(), mouths: new Set() };
    for (const view of R.VIEWS) seen.views.add(draw(spec, { view }).log);
    for (const expression of R.EXPRESSIONS) seen.expressions.add(draw(spec, { expression }).log);
    for (const mouth of R.MOUTHS) seen.mouths.add(draw(spec, { mouth }).log);
    assert.equal(seen.views.size, 4, 'four distinct views');
    assert.equal(seen.expressions.size, 5, 'five distinct expressions');
    assert.equal(seen.mouths.size, 6, 'six distinct mouth shapes');
    for (const action of R.ACTIONS) for (const view of R.VIEWS) for (const facing of ['left', 'right']) {
      const { calls, box } = draw(spec, { view, facing, pose: R.poseAt(action, .7) });
      assert.ok(calls.length > 40, 'a full figure is drawn');
      assert.ok(!calls.some(c => /Gradient|Pattern/.test(c[0])), 'solid fills only, no gradient');
      assert.ok(Object.values(box).every(v => typeof v !== 'number' || Number.isFinite(v)) && box.body.h > 0);
    }
    assert.notEqual(draw(spec, { blink: 1 }).log, draw(spec, { blink: 0 }).log, 'a blink closes the eyes');
  }
  // Shape controls (Reference Video Styles unit 3): every new choice draws a full, deterministic, gradient-free figure in
  // every view, expression, mouth and action; a shape at its defaults draws exactly the original kit; each choice changes
  // the drawing.
  const shaped = [];
  const PERSON_SHAPES = { head_shape: ['round', 'oval', 'square'], eye_style: ['oval', 'none'], nose_style: ['line', 'round', 'none'],
    mouth_style: ['wide', 'small'], top_cut: ['boxy', 'fitted'], bottom_style: ['shorts', 'skirt'], hand_style: ['round'] };
  const ROBOT_SHAPES = { head_shape: ['round', 'dome'], eye_style: ['dot', 'bar', 'none'], mouth_style: ['grille', 'none'],
    antenna: ['none', 'twin'], body_shape: ['box', 'barrel'], hand_style: ['claw', 'round'] };
  for (const [key, list] of Object.entries(PERSON_SHAPES)) for (const value of list) shaped.push([person({}, { shape: { [key]: value } }), key, value]);
  for (const [key, list] of Object.entries(ROBOT_SHAPES)) for (const value of list) shaped.push([{ ...robot, shape: { [key]: value } }, key, value]);
  for (const hair_style of ['afro', 'ponytail', 'spiky', 'bob']) shaped.push([person({ hair_style }), 'hair_style', hair_style]);
  shaped.push([person({}, { shape: { head_size: 1.3 }, proportions: { ...proportions.person, head: .403, limb_width: .036 } }), 'head_size', 1.3]);
  const allDefaults = person({}, { shape: { head_shape: 'pill', eye_style: 'dot', nose_style: 'dot', mouth_style: 'curve', top_cut: 'regular', bottom_style: 'pants', hand_style: 'mitten' } });
  const robotDefaults = { ...robot, shape: { head_shape: 'box', eye_style: 'pill', mouth_style: 'glow', antenna: 'ball', body_shape: 'rounded', hand_style: 'mitten' } };
  for (const view of R.VIEWS) for (const expression of R.EXPRESSIONS) {
    const state = { view, expression, mouth: 'O', pose: R.poseAt('wave', .4) };
    assert.equal(draw(allDefaults, state).log, draw(person(), state).log, 'a person shape at its defaults is the original kit');
    assert.equal(draw(robotDefaults, state).log, draw(robot, state).log, 'a robot shape at its defaults is the original kit');
  }
  for (const [spec, key, value] of shaped) {
    const base = spec.kind === 'robot' ? robot : person();
    const differs = [...R.VIEWS].some(view => draw(spec, { view, mouth: 'A', expression: 'neutral' }).log !== draw(base, { view, mouth: 'A', expression: 'neutral' }).log);
    assert.ok(differs, `${spec.kind} ${key} ${value} changes the drawing`);
    for (const view of R.VIEWS) for (const expression of R.EXPRESSIONS) for (const mouth of ['rest', 'A', 'MBP']) {
      const state = t => ({ view, expression, mouth, blink: R.blinkAt('ref:b1', t), pose: R.poseAt('walk', t) });
      const a = draw(spec, state(.9)), b = draw(spec, state(.9));
      assert.equal(a.log, b.log, `${key} ${value} is deterministic`);
      assert.ok(a.calls.length > 40, `${key} ${value} draws a full figure`);
      assert.ok(!a.calls.some(c => /Gradient|Pattern/.test(c[0])), 'solid fills only');
      assert.ok(Object.values(a.box).every(v => typeof v !== 'number' || Number.isFinite(v)) && a.box.body.h > 0);
    }
  }
  assert.deepEqual(F.shapeOf(person()), { head_shape: 'pill', eye_style: 'dot', nose_style: 'dot', mouth_style: 'curve', top_cut: 'regular', bottom_style: 'pants', hand_style: 'mitten' });
  assert.equal(F.shapeOf({ ...robot, shape: { antenna: 'twin' } }).antenna, 'twin');

  // An outline is drawn only when the spec has one.
  const strokes = spec => draw(spec, {}).calls.filter(c => c[0] === 'stroke').length;
  assert.ok(strokes(person({}, { outline: 8 })) > strokes(person()) + 10, 'outlines add strokes');

  // rig.js dispatches by form: the same box from figureBox and drawCharacter, and the same geometry.
  const pose = R.poseAt('jump', .5), state = { view: 'side', pose };
  const box = R.figureBox(person(), 500, 900, 400, state);
  assert.deepEqual(box, F.flatBox(person(), 500, 900, 400, state));
  assert.deepEqual(draw(person(), state).box, box);
  assert.deepEqual(R.geometry(person(), 400, 'front'), F.flatGeometry(person(), 400, 'front'));
  assert.equal(box.outline, 0);
  assert.ok(box.body.cy < 900 && box.body.cy > 900 - 400 && box.y < 900 - 400, 'the box holds the figure above its feet');
  assert.equal(F.shade('#ff8000'), '#cc6600', 'the same shade as core/character_store.shade');
  assert.equal(F.mix('#000000', '#ffffff', .5), '#808080');

  // A scene lays out and draws a flat cast like any other: boxes for the checks, deterministic frames.
  const project = L.normalizeProject({ palette: 'paper', characters: { aaaaaaaaaaaa: { version: 1, spec: person() }, bbbbbbbbbbbb: { version: 1, spec: robot } },
    beats: [{ id: 's', kind: 'scene', seconds: 3, spoken: { mouth: 'XXAAEEOOMMFF' }, scene: { setting: 'room', shot: 'medium',
      cast: [{ character: 'aaaaaaaaaaaa', speaking: true, action: 'wave', x: .3 }, { character: 'bbbbbbbbbbbb', action: 'nod', x: .7, view: 'three_quarter' }] } }] });
  const beat = project.beats[0];
  const boxes = S.sceneBoxes(beat, project, 1920, 1080, 900, 1, .5).filter(b => b.kind === 'character');
  assert.equal(boxes.length, 2);
  assert.ok(boxes.every(b => Math.abs(b.height / 1080 - .46) < .05), 'a medium shot is about 46% of the short side');
  const frame = () => { const g = recorder(); const out = S.drawScene(g, beat, project, 1920, 1080, 900, 1, .5); return [JSON.stringify(g.log), out]; };
  const [a, drawn] = frame(), [b] = frame();
  assert.equal(a, b, 'a scene frame is deterministic');
  assert.deepEqual(drawn.filter(x => x.kind === 'character').map(x => [x.x, x.y, x.h]), boxes.map(x => [x.x, x.y, x.h]), 'drawn where layout says');
  console.log('flat people ok');
})().catch(error => { console.error(error); process.exit(1); });
