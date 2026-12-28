// Pointer, click rings and zoom of a screen recording (static/motion/screen.js). Run: node scripts/test_motion_screen.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const S = await import(pathToFileURL(path.join(__dirname, '../static/motion/screen.js')));
  const box = (x, y, w = 160, h = 40) => [x - w / 2, y - h / 2, w, h], fps = 60, seconds = 10;
  const way = [...Array(60).fill([200, 600]), ...S.pathOf([200, 600], [900, 200], fps)];
  while (way.length < fps * seconds) way.push([900, 200]);
  const down = (t, x, y, b) => ({ t, kind: 'down', x, y, target: { name: 'Save', role: 'button', box: b } });
  const rec = { view: { width: 1280, height: 720 }, size: [2560, 1440], fps, seconds, frames: way.length, pointer: way,
    index: way.map((_, i) => Math.min(i, 300)), events: [down(3, 900, 200, box(900, 200)), { t: 3.1, kind: 'up' }], marks: [{ name: 'the reply card', t: 5, box: [100, 100, 500, 280] }] };
  const wide = { w: 1920, h: 942, window: true }, full = { ...wide, window: false }, tall = { w: 1080, h: 1635, window: true }, square = { w: 1080, h: 942, window: true };

  // The path: starts and ends at rest, never jumps, arrives exactly.
  for (const [a, b] of [[[0, 0], [1280, 720]], [[600, 300], [640, 300]], [[900, 10], [900, 700]]]) {
    const p = [a, ...S.pathOf(a, b, fps)], step = p.slice(1).map((q, i) => Math.hypot(q[0] - p[i][0], q[1] - p[i][1])), far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    assert.ok(Math.hypot(p.at(-1)[0] - b[0], p.at(-1)[1] - b[1]) < 1e-6, 'arrives');
    assert.ok(step[0] < far * .01 && step.at(-1) < far * .01, 'at rest at both ends');
    assert.ok(Math.max(...step) < far * .09, 'no jump');
    assert.ok(p.length - 1 >= .45 * fps && p.length - 1 <= .9 * fps);
  }
  assert.deepEqual(S.pathOf([5, 5], [5, 5], fps), [[5, 5]]);

  assert.equal(S.pictureAt(rec, 1), 60); assert.equal(S.pictureAt(rec, 99), 300, 'the last picture holds'); assert.equal(S.pictureAt(rec, -1), 0);
  assert.deepEqual(S.pointerAt(rec, 0), { x: 200, y: 600 });
  const a = S.pointerAt(rec, 70 / 60), b = S.pointerAt(rec, 71 / 60), half = S.pointerAt(rec, 70.5 / 60);
  assert.ok(Math.abs(half.x - (a.x + b.x) / 2) < 1e-6, 'between two frames');

  // A click: one ring that ends, a short dip.
  assert.equal(S.cursorAt(rec, 2.99).rings.length, 0);
  assert.equal(S.cursorAt(rec, 3.1).rings.length, 1);
  assert.ok(S.cursorAt(rec, 3.1).size < .9 && S.cursorAt(rec, 3).size === 1 && S.cursorAt(rec, 3.6).size === 1);
  assert.equal(S.cursorAt(rec, 3.6).rings.length, 0);
  // Zoom by itself, in a recording without named moments (with them: further down).
  const plain = { ...rec, marks: [] }, [z, ...none] = S.autoZooms(plain, wide);
  assert.equal(none.length, 0); assert.equal(z.at, 2.5); assert.equal(z.until, 4.2);
  assert.equal(z.scale, 2, 'never more than twice'); assert.equal(z.name, 'Save');
  assert.ok(Math.abs(S.autoZooms({ ...plain, size: [1280, 720] }, wide)[0].scale - 1.25 / S.restScale(rec, wide)) < 1e-9, 'nor far past its own pixels');
  assert.equal(S.autoZooms({ ...plain, events: [down(3, 640, 360, [0, 0, 1280, 720])] }, wide).length, 0, 'nothing to zoom to for the whole page');
  const near = { ...plain, events: [down(3, 900, 200, box(900, 200)), down(4, 1000, 260, box(1000, 260))] };
  assert.equal(S.autoZooms(near, wide).length, 1, 'two close ones share a zoom'); assert.equal(S.autoZooms(near, wide)[0].until, 5.2);
  const far = S.autoZooms({ ...plain, events: [down(3, 900, 200, box(900, 200)), down(5, 100, 650, box(100, 650))] }, wide);
  assert.equal(far.length, 2); assert.ok(far[0].until <= far[1].at, 'one ends before the next begins');
  const fast = S.autoZooms({ ...plain, events: [down(3, 900, 200, box(900, 200)), down(3.8, 100, 650, box(100, 650))] }, wide);
  assert.ok(fast.length === 1 && fast[0].scale < 1.35, 'fast and far apart: one gentle zoom holds both, the picture does not race across');

  // At rest: the window as the board draws it, at 0.8 of the frame and centred above the band; a full frame has no border.
  const near2 = (a, b, what) => assert.ok(Math.abs(a - b) < 3, `${what}: ${a} is not about ${b}`);
  const still = S.placeAt(rec, [], wide, 5); near2(still.s * 1280, 1536, 'width'); near2(still.x, 192, 'left'); near2(still.y, 39, 'top');
  const whole = S.placeAt(rec, [], full, 0); assert.equal(whole.s, 1.5); assert.equal(whole.x, 0); assert.ok(whole.y <= 0);
  near2(S.restScale(rec, tall) * 720, 1101, 'a tall film shows the app about this high');
  const phone = { ...rec, view: { width: 390, height: 844 }, size: [1170, 2532] };
  for (const stage of [wide, full, tall]) assert.ok(S.restScale(phone, stage) * 844 <= stage.h + .5 || stage.window === false, 'a phone is shown whole');
  assert.ok(S.restScale(phone, full) * 844 <= full.h + .5, 'also where filling the frame would show a strip of it');

  // Moving: no edge inside the stage where the app is larger, no jump from frame to frame, the click's part in it.
  const two = { ...rec, events: [down(3, 1270, 5, box(1200, 20)), down(4.8, 100, 650, box(100, 650)), down(6.6, 1200, 40, box(1200, 40))] };
  for (const [name, r, stage] of [['wide', rec, wide], ['full', rec, full], ['tall', rec, tall], ['square', rec, square], ['two', two, wide], ['two tall', two, { ...tall, window: false }]]) {
    const zooms = S.autoZooms(r, stage), smallest = S.restScale(r, stage); let last = null;
    assert.ok(zooms.length, name);
    for (let i = 0; i < fps * seconds; i++) {
      const v = S.placeAt(r, zooms, stage, i / fps);
      assert.ok(v.s >= smallest - 1e-9);
      for (const [at, size, room] of [[v.x, 1280 * v.s, stage.w], [v.y, 720 * v.s, stage.h]]) if (smallest * size / v.s >= room) assert.ok(at <= 1e-6 && at + size >= room - 1e-6, name + ': no edge shows');
      if (last) assert.ok(Math.hypot(v.x - last.x, v.y - last.y) < stage.w * .11 && Math.abs(v.s / last.s - 1) < .06, `${name}: no jump at ${i / fps}`);
      last = v;
    }
    for (const c of zooms) if (c.until - c.at > S.ZOOM.move) {
      const v = S.placeAt(r, zooms, stage, c.until), x = v.x + (c.box[0] + c.box[2] / 2) * v.s, y = v.y + (c.box[1] + c.box[3] / 2) * v.s;
      assert.ok(x > 0 && x < stage.w && y > 0 && y < stage.h, name + ': shows its part');
    }
  }
  const followed = S.placeAt(rec, [], tall, 9); assert.ok(followed.x + 900 * followed.s > 0 && followed.x + 900 * followed.s < 1080, 'a tall film keeps the pointer in the frame');

  // By hand: names, a box, a name that is gone.
  assert.deepEqual(S.beatZooms(rec, 'none', wide), { zooms: [], missing: [] });
  // The last thing that changes stays in view and large until its line has gone, which is the end: what the last named moment shows.
  const list = { ...phone, seconds: 12, events: [down(3, 300, 700, [260, 680, 90, 48])], marks: [{ name: 'Add your own', t: 2, box: [20, 640, 120, 40] }, { name: 'It joins your list', t: 5, box: [300, 200, 60, 30] }] };
  const kept = S.autoZooms(list, wide), rest = S.restScale(list, wide);
  assert.deepEqual(kept.map(z => [z.name, z.until]), [['Save', 4.2], ['It joins your list', 12]]);
  for (let t = 5 + S.ZOOM.move; t <= 12; t += .1) { const p = S.placeAt(list, kept, wide, t), y = p.y + 215 * p.s; assert.ok(p.s > rest * 1.5 && y > 0 && y < wide.h, `still large and in view at ${t.toFixed(1)}`); }
  // Shown while the zoom before still holds: the picture goes straight there and does not draw back in between.
  const soon = { ...list, marks: [{ name: 'It joins your list', t: 3.9, box: [300, 200, 60, 30] }] }, quick = S.autoZooms(soon, wide);
  for (let t = 3.8; t <= 6; t += .05) assert.ok(S.placeAt(soon, quick, wide, t).s > rest * 1.9, `no drawing back at ${t.toFixed(2)}`);
  assert.equal(S.autoZooms({ ...list, marks: [{ name: 'Save it', t: 2.5 }] }, wide)[0].until, 12, 'used under the last line: it stays too');
  assert.equal(S.autoZooms({ ...list, marks: [{ name: 'All of it', t: 5, box: [0, 0, 390, 844] }] }, wide).length, 1, 'the whole page asks for no zoom');
  assert.equal(S.autoZooms({ ...list, marks: [] }, wide)[0].until, 4.2, 'without named moments as before');
  // A page narrower than the film stays in its middle while it is enlarged; only the way it does not fit does it turn.
  const narrow = { ...phone, events: [down(3, 300, 700, [260, 680, 90, 48])] }, close = S.placeAt(narrow, S.beatZooms(narrow, 'auto', wide).zooms, wide, 4);
  assert.ok(close.s > S.restScale(narrow, wide) * 1.2 && Math.abs(close.x * 2 + 390 * close.s - wide.w) < 1e-6, 'centred');
  // One film, every shape: a zoom may be given for each, and by itself a phone's page zooms in a wide film and stands still in a tall one,
  // where it is seen whole and large enough to read. A desk's page needs its zooms in both.
  const press = { ...phone, marks: [], events: [down(3, 200, 700, [40, 680, 310, 48])] };
  assert.equal(S.beatZooms(press, 'auto', wide).zooms.length, 1); assert.equal(S.beatZooms(press, 'auto', square).zooms.length, 1); assert.equal(S.beatZooms(press, 'auto', tall).zooms.length, 0);
  assert.equal(S.beatZooms(plain, 'auto', tall).zooms.length, 1);
  assert.equal(S.autoZooms(press, tall).length, 1, 'by hand they are still there to start from');
  const each = { '16:9': [{ at: 1, until: 2, to: [0, 0, 200, 100] }], '9:16': 'none' };
  assert.deepEqual([wide, tall, square].map(stage => S.beatZooms(rec, each, stage).zooms.map(z => z.at)), [[1], [], S.beatZooms(rec, 'auto', square).zooms.map(z => z.at)], 'a shape it does not name chooses for itself');
  assert.equal(S.beatZooms(plain, 'auto', wide).zooms.length, 1); assert.equal(S.beatZooms(plain, undefined, wide).zooms.length, 1);
  const own = S.beatZooms(rec, [{ at: 6, until: 8, to: [0, 0, 300, 200], scale: 1.5 }, { at: 2, until: 4, to: 'the reply card' }, { at: 1, until: 2, to: 'Save' }, { at: 1, until: 2, to: 'Gone' }], wide);
  assert.deepEqual(own.missing, ['Gone']); assert.deepEqual(own.zooms.map(q => q.at), [1, 2, 6]);
  assert.equal(own.zooms[2].scale, 1.5); assert.equal(S.beatZooms({ ...rec, size: [1280, 720] }, [{ at: 1, until: 2, to: 'Save', scale: 2 }], wide).zooms[0].scale < 1.1, true, 'a scale by hand stays within the pixels too');
  const same = JSON.stringify([S.placeAt(rec, own.zooms, wide, 3.21), S.cursorAt(rec, 3.21)]);
  assert.equal(JSON.stringify([S.placeAt(rec, own.zooms, wide, 3.21), S.cursorAt(rec, 3.21)]), same);
  console.log('screen motion: ok');
})().catch(error => { console.error(error); process.exit(1); });
