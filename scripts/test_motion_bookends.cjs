// How a film with a recorded app opens and ends (static/motion/bookends.js): where its words and pages are in every format, that
// nothing is cut off or covered, and that a card without `show` is drawn as before. Run: node scripts/test_motion_bookends.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const load = name => import(pathToFileURL(path.join(__dirname, '../static/motion', name)).href);
  const B = await load('bookends.js'), L = await load('layout.js'), K = await load('kit.js'), S = await load('screenshot.js');
  const id = 'rec-0123456789ab', ph = 'rec-ba9876543210', measure = (text, size) => text.length * size * .5;
  const box = (x, y, w, h) => [x, y, w, h];
  const desk = S.normalizeRecording({ view: { width: 1280, height: 720 }, size: [2560, 1440], fps: 30, index: Array.from({ length: 180 }, (_, i) => i), pointer: Array(180).fill([640, 300]), sample: true,
    events: [{ t: 1, kind: 'down', x: 640, y: 50, target: { name: 'Search', box: box(560, 28, 160, 40) } }], marks: [{ name: 'Card', t: 1, box: box(240, 200, 300, 200) }, { name: 'In it', t: 1, box: box(260, 220, 50, 20) }, { name: 'All', t: 1, box: box(0, 0, 1280, 720) }] });
  const phone = S.normalizeRecording({ view: { width: 390, height: 844 }, size: [780, 1688], fps: 30, index: [0, 1], pointer: [[0, 0], [0, 0]], events: [], marks: [], sample: false });
  const film = (kind, show, more = {}) => ({ aspects: ['16:9'], bpm: 120, beats: [{ id: 'a', kind, text: 'Sprigbook', sub: 'Your garden, planned', bars: 3, show, ...more }] });

  // Only what was picked, only where it belongs.
  assert.equal(L.normalizeProject(film('title')).beats[0].show, undefined, 'a plain card stays one');
  assert.equal(L.normalizeProject(film('statement', { style: 'close', recordings: [id] })).beats[0].show, undefined);
  assert.equal(L.normalizeProject(film('title', { style: 'scenes', recordings: [id] })).beats[0].show, undefined, 'an ending is no opening');
  assert.deepEqual(L.normalizeProject(film('title', { style: 'close', recordings: [id, '../x'] })).beats[0].show, { style: 'close', recordings: [id] });
  assert.equal(B.canShow('two', [desk]), false); assert.equal(B.canShow('two', [desk, phone]), true); assert.equal(B.canShow('press', []), true); assert.equal(B.canShow('close', []), false);
  assert.deepEqual(B.partsOf(desk), [box(240, 200, 300, 200), box(560, 28, 160, 40)], 'not the whole page, not a part inside a part');

  const style = { bg: '#f5f1e4', text: '#1b2a21', accent: '#c75b37', palette: ['#f5f1e4', '#1b2a21', '#c75b37'] }, dark = { bg: '#0f1f17', text: '#f5f1e4', accent: '#c75b37', palette: ['#0f1f17', '#f5f1e4', '#c75b37'] };
  const names = ['Sprigbook', 'The garden planner for small places'], length = 5;
  for (const [aspect, [w, h]] of Object.entries(L.SIZES)) for (const styleName of [...B.OPENINGS, ...B.ENDINGS]) for (const text of names) for (const foot of [h, L.captionBand(aspect).y]) {
    const recs = styleName === 'two' ? [desk, phone] : [desk], beat = { id: 'a', text, sub: 'sprigbook.example' }, show = { style: styleName, recordings: [] }, where = `${styleName} ${aspect} ${foot < h ? 'captions' : ''} ${text.length}`;
    let seenName = 0, seenLine = 0;
    for (let t = 0; t <= length + 1e-6; t += .1) {
      const state = B.showState(show, beat, recs, t, length, { w, h, foot, measure }), boxes = B.showLayout(show, state, beat, style).filter(b => b.kind === 'text'), full = boxes.filter(b => b.opacity > .95);
      for (const b of full) {
        assert.ok(b.x >= w * .03 && b.x + b.w <= w * .985 && b.y >= 0 && b.y + b.h <= foot + 1, `${where} at ${t.toFixed(1)}: "${b.text}" is inside the frame and above the captions (${[b.x, b.y, b.w, b.h].map(Math.round)})`);
        for (const look of [style, dark]) { const same = B.showLayout(show, state, beat, look).filter(o => o.kind === 'text').find(o => o.text === b.text); assert.ok(K.contrast(same.color, same.bg) >= 4.5, `${where}: "${b.text}" is readable`); }
        assert.ok(!b.truncated, `${where}: "${b.text}" is not cut`);
      }
      for (let i = 0; i < full.length; i++) for (let j = i + 1; j < full.length; j++) { const [p, q] = [full[i], full[j]]; assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y + 2 || q.y + q.h <= p.y + 2, `${where} at ${t.toFixed(1)}: "${p.text}" and "${q.text}" do not touch`); }
      if (full.some(b => b.text.startsWith(text.slice(0, 6)))) seenName += .1; if (full.some(b => b.text === beat.sub)) seenLine += .1;
      assert.ok(boxes.some(b => b.role === 'label'), 'made-up data is said the whole time');
      for (const [i, n] of B.showPictures(show, recs, t)) assert.ok(recs[i] && n >= 0 && n <= recs[i].index.at(-1), `${where}: a picture the recording has`);
      const asked = new Set(B.showPictures(show, recs, t).map(String));
      for (const a of [...state.apps, ...(state.grid?.cells || []), ...(state.picture?.app ? [state.picture.app] : [])]) assert.ok(asked.has(String([a.rec, a.picture])), `${where}: what is drawn was loaded`);
    }
    assert.ok(seenName >= 1, `${where}: the name stands a second or more (${seenName.toFixed(1)})`); assert.ok(seenLine >= .9, `${where}: the line stands (${seenLine.toFixed(1)})`);
  }
  // An app of the person's own has no label; a longer shot holds; nothing jumps between two frames.
  assert.equal(B.showState({ style: 'close' }, { text: 'A' }, [{ ...desk, sample: false }], 1, 5, { w: 1920, h: 1080, measure }).label, undefined);
  for (const styleName of ['close', 'layers', 'two']) {
    const recs = [desk, phone]; let last = null;
    for (let f = 0; f <= 150; f++) {
      const [a] = B.showState({ style: styleName }, { text: 'A' }, recs, f / 30, 5, { w: 1920, h: 1080, measure }).apps;
      if (last) assert.ok(Math.abs(a.x - last.x) < 150 && Math.abs(a.s / last.s - 1) < .12, `${styleName}: frame ${f} moves on softly`);
      last = a;
    }
  }
  // Where the name opens: in the middle of a stroke.
  const found = B.opening({ size: 100 }, [80, 40], (cols, rows) => { const d = new Uint8ClampedArray(cols * rows * 4); for (let y = 2; y < 8; y++) for (let x = 4; x < 9; x++) d[(y * cols + x) * 4 + 3] = 255; return d; });
  assert.ok(found.x > 20 && found.x < 34 && found.y > 14 && found.y < 28 && found.r >= 8, JSON.stringify(found));
  assert.deepEqual(B.opening({ size: 100 }, [80, 40], null), { x: 40, y: 20, r: 5 });
  console.log('bookends motion: ok');
})().catch(error => { console.error(error); process.exit(1); });
