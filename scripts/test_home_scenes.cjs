// Home scenes (2.4.0, host feature home_scenes), without Electron: node scripts/test_home_scenes.cjs
//   - the shuffle: every scene once per cycle, never the previous scene first (the cycle boundary), 300 cycles
//   - resolve: custom pictures, other effects and the feature off keep the figure; a failed painting falls back to it
//   - the rotate timer on a fake clock: 5 minutes, paused while hidden or unfocused, never swaps over typed text
//     (waits for it to be empty), restarts fresh on return
//   - appearance.js accepts the same choices homeScenes.js lists
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '..');
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  global.document = new EventTarget();
  global.window = global;
  const H = await import(pathToFileURL(path.join(root, 'static', 'js', 'homeScenes.js')).href);

  // A tiny seeded generator, so a failure repeats.
  const seeded = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

  check('five scenes, figure first, files exist', () => {
    assert.deepEqual(H.SCENE_IDS, ['figure', 'meridian', 'threshold', 'vigil', 'first-wind']);
    for (const scene of H.SCENES) assert.ok(fs.existsSync(path.join(root, scene.src.replace(/^\//, ''))), scene.src);
    assert.equal(H.ROTATE_MS, 300000);
  });
  check('shuffle keeps every scene and never starts on the last one', () => {
    const rand = seeded(7);
    for (let i = 0; i < 300; i++) {
      const last = H.SCENE_IDS[i % 5];
      const list = H.shuffled(H.SCENE_IDS, last, rand);
      assert.deepEqual([...list].sort(), [...H.SCENE_IDS].sort());
      assert.notEqual(list[0], last);
    }
  });
  check('rotation shows all five before a repeat and never twice in a row', () => {
    const rotation = H.createRotation({ rand: seeded(42) });
    let previous = null;
    for (let cycle = 0; cycle < 200; cycle++) {
      const seen = [];
      for (let i = 0; i < 5; i++) { const id = rotation.next(); assert.notEqual(id, previous); seen.push(id); previous = id; }
      assert.equal(new Set(seen).size, 5);
    }
  });
  check('resolve: the default, custom, other effects and failures stay on the figure', () => {
    const base = { featureOn: true, choice: 'meridian', current: 'vigil', custom: false, dithered: true };
    assert.equal(H.resolveFigure(base).src, '/static/img/home/meridian.webp');
    assert.equal(H.resolveFigure({ ...base, choice: 'rotate' }).src, '/static/img/home/vigil.webp');
    assert.equal(H.resolveFigure({ ...base, choice: 'figure' }).src, '/static/img/home-figure.webp');
    for (const off of [{ featureOn: false }, { custom: true }, { dithered: false }]) {
      assert.deepEqual(H.resolveFigure({ ...base, ...off }), { id: 'figure', src: '/static/img/home-figure.webp' });
    }
    assert.equal(H.resolveFigure({ ...base, failed: new Set(['/static/img/home/meridian.webp']) }).id, 'figure');
  });
  check('a failed decode is remembered once and never for the fallback', () => {
    assert.equal(H.homeSceneFailed('/static/img/home-figure.webp'), false);
    assert.equal(H.homeSceneFailed('/somewhere/else.webp'), false);
    assert.equal(H.homeSceneFailed('/static/img/home/first-wind.webp'), true);
    assert.equal(H.homeSceneFailed('/static/img/home/first-wind.webp'), false);
  });

  // Timer on a fake clock.
  const clock = () => {
    let now = 0, id = 0; const timers = new Map();
    return {
      setTimer: (fn, ms) => { timers.set(++id, [now + ms, fn]); return id; },
      clearTimer: (h) => timers.delete(h),
      advance(ms) {
        const end = now + ms;
        for (;;) {
          const next = [...timers].filter(([, [at]]) => at <= end).sort((a, b) => a[1][0] - b[1][0])[0];
          if (!next) break;
          timers.delete(next[0]); now = next[1][0]; next[1][1]();
        }
        now = end;
      },
      get pending() { return timers.size; },
    };
  };
  const build = (over = {}) => {
    const c = clock(), env = { run: true, empty: true, swaps: 0 };
    const timer = H.createRotateTimer({ shouldRun: () => env.run, composerEmpty: () => env.empty, onSwap: () => env.swaps++,
      setTimer: c.setTimer, clearTimer: c.clearTimer, ...over });
    return { c, env, timer };
  };
  const MIN = 60000;
  check('swaps every five minutes while Home shows', () => {
    const { c, env, timer } = build(); timer.sync();
    c.advance(4 * MIN + 59000); assert.equal(env.swaps, 0);
    c.advance(1000); assert.equal(env.swaps, 1);
    c.advance(10 * MIN); assert.equal(env.swaps, 3);
  });
  check('hidden or unfocused: no timer at all, and a fresh five minutes on return', () => {
    const { c, env, timer } = build(); timer.sync();
    c.advance(3 * MIN); env.run = false; timer.sync();
    assert.equal(c.pending, 0); c.advance(60 * MIN); assert.equal(env.swaps, 0);
    env.run = true; timer.sync(); c.advance(4 * MIN); assert.equal(env.swaps, 0); c.advance(MIN); assert.equal(env.swaps, 1);
  });
  check('never swaps mid-typing: waits for an empty box, then swaps', () => {
    const { c, env, timer } = build(); timer.sync(); env.empty = false;
    c.advance(5 * MIN); c.advance(2 * MIN); assert.equal(env.swaps, 0);
    env.empty = true; c.advance(5000); assert.equal(env.swaps, 1);
  });
  check('a swap that was waiting is dropped when Home stops showing', () => {
    const { c, env, timer } = build(); timer.sync(); env.empty = false; c.advance(5 * MIN);
    env.run = false; c.advance(10000); assert.equal(env.swaps, 0); assert.equal(c.pending, 0);
  });
  check('sync twice does not double the timer', () => {
    const { c, env, timer } = build(); timer.sync(); timer.sync(); c.advance(5 * MIN); assert.equal(env.swaps, 1);
  });
  check('appearance.js accepts exactly the listed choices', () => {
    const text = fs.readFileSync(path.join(root, 'static', 'js', 'appearance.js'), 'utf8');
    const m = /const HOME_SCENE_CHOICES = (\[[^\]]*\])/.exec(text);
    assert.ok(m);
    assert.deepEqual(eval(m[1]), [...H.CHOICES]);
    assert.equal(H.normalizeChoice('nonsense'), 'figure');
  });
  console.log(`home scenes: ${passed.length} checks passed`);
})().catch((error) => { console.error(error); process.exit(1); });
