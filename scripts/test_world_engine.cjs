// The 2.5D World pack's data side (static/motion/world.js), pure in Node: sets built the same from the same seed, the
// camera path (always moving, continuous, travelling on from the last beat in the same set), white ink faces, punch
// caption chunks, word times as core/video_world.py has them, ambient life and the hardware tiers. No canvas or WebGL:
// the drawn frames are checked by video-render-smoke --world (two mounts draw the same frames).
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
(async () => {
  const moduleURL = name => pathToFileURL(path.join(__dirname, '../static/motion', name)).href;
  const L = await import(moduleURL('layout.js')), W = await import(moduleURL('world.js'));
  const spec = (skin, kind = 'person') => ({ form: 'flat', kind, outline: 0, outfit: { skin, top: '#ef8a3c' }, palette: { head: skin, body: '#ef8a3c', outline: '#2a1b16', cheek: '#d9967a' } });
  const characters = { a00000000001: { spec: spec('#c98a62') }, b00000000002: { spec: spec('#f2cfb1') }, c00000000003: { spec: spec('#1f2a3d', 'robot') } };
  const cast = [{ character: 'a00000000001', x: -.5, y: .2 }, { character: 'b00000000002', x: 0, y: .5, facing: 0 }, { character: 'c00000000003', x: .5, y: .3 }];
  const say = 'Three friends walk to the busy market at noon today.';
  const world = (more = {}) => ({ set: 'market', seed: 4, extras: 4, cast, camera: [{ shot: 'wide', move: 'dolly' }, { at: { word: 3 }, shot: 'medium', move: 'orbit' },
    { at: { word: 6 }, shot: 'close', move: 'push', on: 1 }], actions: [{ at: { word: 2 }, on: 0, action: 'jump', sfx: 'pop' }, { at: { word: 5 }, on: 1, expression: 'surprised', sfx: 'gasp' }], ...more });
  const project = L.normalizeProject({ bpm: 120, fps: 30, aspects: ['9:16'], beats: [
    { id: 'a', kind: 'world', seconds: 4, say, world: world(), transition: 'cut' },
    { id: 'b', kind: 'world', seconds: 3, say: 'And then they stayed.', world: world({ camera: [{ shot: 'medium', move: 'hold' }] }), transition: 'whip' },
    { id: 'c', kind: 'world', seconds: 3, world: world({ set: 'street', camera: [{ shot: 'wide', move: 'crane' }] }) }] });
  const [A, B, C] = project.beats;
  assert.equal(A.kind, 'world'); assert.equal(A.world.cast.length, 3); assert.equal(A.world.camera[0].on, 'all');

  // Sets: every set and time builds, from code only, the same from the same seed and differently from another.
  for (const set of W.SETS) for (const time of W.TIMES) {
    const beat = { ...A, world: { ...A.world, set, time } }, m = W.worldModel(beat, characters);
    assert.ok(m.prims.length > 40, `${set} ${time} has a set`);
    for (const p of m.prims) { assert.ok([...p.pos, ...p.size].every(Number.isFinite), `${set}: finite primitives`); assert.match(p.color, /^#[0-9a-f]{6}$/i); }
    assert.equal(JSON.stringify(W.worldModel(beat, characters)), JSON.stringify(m), `${set} ${time} builds the same twice`);
    if (time === 'day' && set !== 'office') assert.ok(m.birds > 0, `${set}: birds in the day sky`);
  }
  const m = W.worldModel(A, characters);
  assert.notEqual(JSON.stringify(W.worldModel({ ...A, world: { ...A.world, seed: 5 } }, characters).prims), JSON.stringify(m.prims), 'another seed, another set');
  assert.equal(W.worldModel(B, characters).key, m.key, 'beats in the same set, time, seed and props share one world');
  assert.notEqual(W.worldModel(C, characters).key, m.key);
  assert.ok(m.prims.some(p => p.outline) && m.prims.some(p => p.anim), 'outlined primitives and animated ones');

  // Ink look (2026-12-08): every person is a role figure with a dark ink outline and a pure white face (a robot keeps its
  // own face plate). These specs are retired flat people, so they are drawn as their role figures, never flat.
  const ink = W.inkSpec(characters.a00000000001.spec, 'white');
  assert.equal(ink.form, 'role'); assert.equal(ink.outfit.skin, '#ffffff'); assert.equal(ink.palette.head, '#ffffff'); assert.equal(ink.palette.outline, W.INK);
  assert.ok(ink.outline >= 10); assert.equal(characters.a00000000001.spec.outfit.skin, '#c98a62', 'the spec itself is unchanged');
  const robot = W.inkSpec(characters.c00000000003.spec, 'white');
  assert.equal(robot.role, 'robot'); assert.notEqual(robot.outfit.skin, '#ffffff', 'a robot keeps its face plate');
  assert.equal(W.inkSpec(characters.a00000000001.spec, 'own').outfit.skin, '#c98a62');
  const role = W.inkSpec({ form: 'role', role: 'farmer', outfit: { skin: '#c98a62', prop: 'pitchfork' }, palette: { head: '#c98a62' } }, 'white');
  assert.equal(role.outfit.skin, '#ffffff'); assert.equal(role.outfit.prop, 'pitchfork');
  // The figures' line is the sets' weight on screen: in output pixels it matches the hull's width at that depth.
  for (const [px, depth] of [[300, 6], [900, 3], [120, 25]]) {
    const pxLine = W.inkWidth(px, depth, 1080) * px / 1000, hull = W.OUTLINE_PX * Math.min(1.35, Math.max(.4, 11 / depth));
    assert.ok(Math.abs(pxLine - hull) < .01 || W.inkWidth(px, depth, 1080) === 2.5 || W.inkWidth(px, depth, 1080) === 40, `line at ${px} px, ${depth} m`);
  }
  // Passers-by are role figures too.
  for (let s = 0; s < 12; s++) assert.equal(W.extraSpec(s).form, 'role');

  // Word times: before alignment the line shares its speech by letters after the .25 s lead (core/video_world.word_times).
  const words = say.split(' '), speech = 4 - .25 - .45, letters = words.reduce((n, w) => n + w.length + 1, 0);
  let at = .25; const want = words.map(w => { const s = at; at += speech * (w.length + 1) / letters; return s; });
  W.wordTimes(A).forEach((t, i) => assert.ok(Math.abs(t - want[i]) < 1e-9, `word ${i}`));
  assert.ok(Math.abs(W.timeOf(A, { word: 3, after: .1 }) - want[3] - .1) < 1e-9); assert.equal(W.timeOf(A, { t: 99 }), 4);

  // The camera: the same pose for the same moment, moving on every frame of a moving key, no jump on travel, and a beat
  // that follows in the same set on a cut starts where the last one was going.
  const opts = { feet: .8 }, w = 1080, h = 1920;
  const pose = (beat, t, before) => W.worldPose(W.worldModel(beat, characters), beat, t, w, h, { ...opts, before });
  assert.equal(JSON.stringify(pose(A, 1.234)), JSON.stringify(pose(A, 1.234)), 'deterministic in t');
  let still = 0, jump = 0;
  for (let f = 0; f < 4 * 30 - 1; f++) {
    const p0 = pose(A, f / 30).camera, p1 = pose(A, (f + 1) / 30).camera;
    const d = Math.hypot(...p0.pos.map((v, i) => v - p1.pos[i])) + Math.hypot(...p0.target.map((v, i) => v - p1.target[i]));
    if (d < 1e-4) still++;
    jump = Math.max(jump, d);
  }
  assert.equal(still, 0, 'the camera moves on every frame of a beat without holds');
  assert.ok(jump < .6, `no camera jump between frames when it travels to a new key (largest step ${jump.toFixed(3)} m)`);
  const before = { beat: A, model: W.worldModel(A, characters) };
  const end = pose(A, 4).camera, start = pose(B, 0, before).camera;
  assert.ok(Math.hypot(...end.pos.map((v, i) => v - start.pos[i])) < .05, 'the next beat in the same set picks the camera up where it was');
  assert.ok(pose(B, .5, before).camera.travelling, 'and travels on to its own key');
  const held = pose(B, 2.5, before).camera, held2 = pose(B, 2.6, before).camera;
  assert.equal(JSON.stringify(held.pos), JSON.stringify(held2.pos), 'a hold key holds once it has arrived');

  // Figures: the cast and the passers-by, three or more in frame on the wide key, a burst on a word action.
  const wide = pose(A, .3);
  assert.equal(wide.actors.length, 3 + 4);
  assert.ok(wide.actors.filter(a => W.onScreen(a, h)).length >= 3, 'three or more figures in the wide shot');
  const jumpAt = W.timeOf(A, { word: 2 }), hit = pose(A, jumpAt + .1).actors[0];
  assert.equal(hit.action, 'jump'); assert.ok(hit.burst > 0 && hit.burst < 1, 'the action lands with a burst');
  assert.equal(pose(A, jumpAt + 2.5).actors[0].action, 'idle', 'the action ends after its seconds');
  assert.equal(pose(A, 3.9).actors[1].expression, 'surprised', 'an expression change stays');
  assert.equal(pose(A, 1).actors[1].state.facing === 'left' || pose(A, 1).actors[1].state.facing === 'right', true);
  // Passers-by keep out of the cast's part of the picture: across the beat no passer-by covers a cast member's box by
  // more than a sliver (they pace a free stretch of their path or step aside), and none stands in front of one.
  let worst = 0, seen = 0;
  for (let f = 0; f < 4 * 30; f++) {
    const all = pose(A, f / 30).actors, cast3 = all.filter(a => !a.extra && a.box), extras = all.filter(a => a.extra && W.onScreen(a, h));
    seen += extras.length;
    for (const e of extras) for (const c of cast3) {
      const ix = Math.max(0, Math.min(e.box.x + e.box.w, c.box.x + c.box.w) - Math.max(e.box.x, c.box.x)), iy = Math.max(0, Math.min(e.box.y + e.box.h, c.box.y + c.box.h) - Math.max(e.box.y, c.box.y));
      const share = ix * iy / (e.box.w * e.box.h);
      if (share > .05) assert.ok(e.box.depth > c.box.depth, 'a passer-by never stands in front of the cast');
      worst = Math.max(worst, share);
    }
  }
  assert.ok(worst < .3, `passers-by keep clear of the cast (largest cover ${worst.toFixed(2)})`);
  assert.equal(JSON.stringify(pose(A, 2.2).actors.map(a => [a.x, a.y])), JSON.stringify(W.worldPose(W.worldModel(A, characters), A, 2.2, w, h, opts).actors.map(a => [a.x, a.y])), 'the same places from a fresh model');

  // The near ground is dressed in every set (no bare ground under the captions), and kept low where the camera looks:
  // within |x| < 5.5 nothing in front of the cast stands taller than a grass tuft.
  for (const set of W.SETS) {
    const near = W.worldModel({ ...A, world: { ...A.world, set } }, characters).prims.filter(p => p.pos[1] < -.8 && p.pos[1] > -7.5 && Math.abs(p.pos[0]) < 8 && p.size[0] < 8 && p.size[1] < 8 && p.pos[2] - p.size[2] / 2 < .5);
    assert.ok(near.length >= 8, `${set}: the near ground has detail (${near.length})`);
    for (const p of near) if (Math.abs(p.pos[0]) < 5.5) assert.ok(p.pos[2] + p.size[2] / 2 <= .36, `${set}: low near the lens (${p.shape} at ${p.pos.map(v => v.toFixed(2))})`);
  }
  const events = W.beatEvents(A);
  assert.ok(events.every((e, i) => !i || e.t >= events[i - 1].t), 'events in time order');
  assert.equal(events.filter(e => e.kind === 'camera').length, 3); assert.equal(events.filter(e => e.kind === 'action').length, 2);
  assert.equal(events.filter(e => e.kind === 'sfx').length, 2);

  // The background stays alive: particles and birds move with the clock, the same at the same moment.
  const dots0 = W.particlesAt(m, 1), dots1 = W.particlesAt(m, 1.5);
  assert.ok(dots0.length > 20); assert.equal(JSON.stringify(W.particlesAt(m, 1)), JSON.stringify(dots0));
  assert.notEqual(JSON.stringify(dots1), JSON.stringify(dots0));
  assert.ok(W.particlesAt(m, 1, .5).length < dots0.length, 'a lower tier draws fewer particles');
  assert.notEqual(JSON.stringify(W.birdsAt(m, 0)), JSON.stringify(W.birdsAt(m, .5)));
  const swayed = m.prims.find(p => p.anim?.kind === 'sway');
  assert.notDeepEqual(W.primAt(swayed, 0).pos, W.primAt(swayed, 1).pos, 'leaves sway');

  // Punch captions: one or two words at a time, on the words.
  const part = { text: 'So it grew, into a town!', words: [[0, .3], [.32, .5], [.52, .9], [1.3, 1.5], [1.52, 1.6], [1.62, 2]].map(([s, e]) => ({ start: s, end: e })) };
  const chunks = W.punchChunks(part);
  assert.deepEqual(chunks.map(c => c.text), ['So it', 'grew,', 'into a', 'town!']);
  assert.ok(chunks.every(c => c.count <= 2));
  assert.equal(W.punchAt(part, .4).text, 'So it'); assert.equal(W.punchAt(part, 1.0).text, 'grew,'); assert.equal(W.punchAt(part, 3), null);
  assert.deepEqual(W.punchChunks({ text: 'no times' }), []);

  // Hardware tiers from a measured test frame, stepping down only.
  assert.equal(W.tierFor(20), 'high'); assert.equal(W.tierFor(80), 'standard'); assert.equal(W.tierFor(200), 'low');
  assert.equal(W.tierFor(60, 'standard'), 'standard'); assert.equal(W.tierFor(90, 'standard'), 'low'); assert.equal(W.tierFor(5, 'low'), 'low');
  for (const tier of Object.values(W.TIERS)) assert.ok(tier.ss >= 1 && tier.texture >= 256 && tier.particles > 0);
  console.log(`World engine checks passed (${W.SETS.length} sets x ${W.TIMES.length} times, ${m.prims.length} primitives in the market, camera largest step ${jump.toFixed(3)} m).`);
})().catch(error => { console.error(error); process.exit(1); });
