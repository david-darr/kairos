// The screen shot in the motion engine: its band, label, place, captions and pictures (static/motion/screenshot.js).
// Run: node scripts/test_motion_screenshot.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const load = name => import(pathToFileURL(path.join(__dirname, '../static/motion', name)).href);
  const S = await load('screenshot.js'), L = await load('layout.js'), K = await load('kit.js');
  const id = 'rec-0123456789ab', measure = (text, size) => text.length * size * .5;
  const raw = { view: { width: 1280, height: 720 }, size: [2560, 1440], fps: 30, seconds: 4, index: Array.from({ length: 120 }, (_, i) => i), pointer: Array(120).fill([640, 300]), sample: true,
    events: [{ t: 1, kind: 'down', x: 640, y: 300, target: { name: 'Search', box: [560, 280, 160, 40] } }], marks: [] };
  const film = (screen = {}, more = {}, beat = {}) => ({ aspects: ['16:9', '9:16', '1:1'], beats: [{ id: 'a', kind: 'title', text: 'Hello', bars: 1 },
    { id: 'b', kind: 'screen', text: 'Plants', sub: 'Find it, then water it', seconds: 4, screen: { recording: id, in: 0, out: 4, ...screen }, ...beat },
    { id: 'c', kind: 'screen', text: 'Beds', seconds: 4, screen: { recording: id, in: 1, out: 3, speed: .5 } }], ...more });
  const p = L.normalizeProject(film()), [, b, c] = p.beats, rec = S.normalizeRecording(raw);

  // The part of the recording it shows, at its speed; the last picture holds.
  assert.equal(S.pictureOf(b.screen, rec, 0), 0); assert.equal(S.pictureOf(b.screen, rec, 2), 60); assert.equal(S.pictureOf(b.screen, rec, 99), 119);
  assert.equal(S.pictureOf(c.screen, rec, 0), 30); assert.equal(S.pictureOf(c.screen, rec, 2), 60, 'half speed'); assert.equal(S.pictureOf(c.screen, rec, 9), 89, 'never past its end');

  // The band: without chapters the shot's own words and a bar for each screen shot; with them the chapter's name.
  assert.deepEqual(S.bandOf(p, b, b.start + 1), { name: 'Plants', line: 'Find it, then water it', bars: [.25, 0] });
  assert.deepEqual(S.bandOf(p, c, c.start + 2).bars, [1, .5]);
  const chaptered = L.normalizeProject(film({}, { chapters: [{ id: 'c1', title: 'Start', start: 'a' }, { id: 'c2', title: 'Garden', start: 'b' }] }));
  assert.deepEqual(S.bandOf(chaptered, chaptered.beats[1], chaptered.beats[1].start), { name: 'Garden', line: 'Plants', bars: [1, 0] });
  assert.equal(S.bandOf(L.normalizeProject(film({ chapter_line: false })), L.normalizeProject(film({ chapter_line: false })).beats[1], 3), null);
  const silent = L.normalizeProject(film({}, {}, { text: '', sub: '' })); assert.equal(S.bandOf(silent, silent.beats[1], 3), null, 'nothing to say, no band');

  // Named moments: the shot's own line until the first, then each one's name, all in one size; one after the shot's end is left out.
  const named = S.normalizeRecording({ ...raw, marks: [{ name: 'Tap Watered', t: 1 }, { name: 'Add a new plant to the list', t: 2.5 }, { name: 'Never shown', t: 3.5 }] });
  const steps = L.normalizeProject(film({ out: 3 })), s = steps.beats[1], said = (project, beat, at) => { const { name, line } = S.bandOf(project, beat, 3, named, at); return [name, line]; };
  assert.deepEqual([0, .9, 1, 2.4, 2.5, 3].map(at => said(steps, s, at)), [['Plants', 'Find it, then water it'], ['Plants', 'Find it, then water it'], ['Tap Watered', ''], ['Tap Watered', ''], ['Add a new plant to the list', ''], ['Add a new plant to the list', '']]);
  assert.deepEqual(said(chaptered, chaptered.beats[1], 1.2), ['Garden', 'Tap Watered'], 'a chapter keeps its name, its line follows');
  assert.equal(S.bandOf(silent, silent.beats[1], 3, named, 0).name, '', 'a shot without words of its own keeps the band, empty, until the first moment');
  for (const [w, h] of Object.values(L.SIZES)) {
    const shown = [.2, 1.5, 2.9].map(at => S.screenState(steps, s, named, at, s.start + at, w, h, measure));
    assert.equal(new Set(shown.map(x => x.words.name.size)).size, 1, 'one size for all lines'); assert.equal(new Set(shown.map(x => x.stage.h)).size, 1, 'the app never moves for them');
  }
  // Type never measures quite in proportion to its size: a line made smaller to fit is still whole, it does not lose its last letters.
  const snug = S.normalizeRecording({ ...raw, marks: [{ name: 'See which ones need water today', t: 1 }] }), uneven = (text, size) => text.length * (size * .56 + (size < 63 ? .4 : 0));
  const fits = S.screenState(steps, s, snug, 2, s.start + 2, 1080, 1920, uneven).words.name;
  assert.equal(fits.text, 'See which ones need water today'); assert.ok(!fits.short && fits.w <= 960 && fits.size >= 63 * .72);
  const wordy = S.normalizeRecording({ ...raw, marks: [{ name: 'A caption that is far too long for the narrow strip under a tall film', t: 1 }] }), over = S.screenState(steps, s, wordy, 2, s.start + 2, 1080, 1920, measure);
  const cutName = S.screenLayout(over, s, { bg: '#0f1f17', text: '#f5f1e4', accent: '#c75b37' })[0]; assert.ok(cutName.truncated && cutName.text.endsWith('…') && measure(cutName.text, cutName.fontSize) <= 960, 'too long is cut, and the checks say so');

  for (const [aspect, [w, h]] of Object.entries(L.SIZES)) {
    const state = S.screenState(p, b, rec, 3.9, b.start + 3.9, w, h, measure), tall = h > w * 1.2;
    assert.equal(state.stage.h, h - (tall ? 285 : 138), aspect);
    const boxes = S.screenLayout(state, b, { bg: '#0f1f17', text: '#f5f1e4', accent: '#c75b37' }), words = boxes.filter(x => x.kind === 'text');
    assert.deepEqual(words.map(x => x.text), ['Plants', 'Find it, then water it', 'Sample data'], aspect);
    for (const x of words) { assert.ok(x.x >= 0 && x.x + x.w <= w && x.y >= 0 && x.y + x.h <= h, `${aspect}: ${x.text} is inside the frame`); assert.ok(K.contrast(x.color, x.bg) >= 4.5, x.text); }
    const label = words[2]; assert.ok(label.y + label.h <= state.stage.h, 'the label stands over the app, not the band');
    const early = S.screenState(p, b, rec, 1.4, b.start + 1.4, w, h, measure);
    assert.ok(early.place.s > state.place.s, 'enlarged at the click'); assert.deepEqual([early.label.w, early.label.h], [label.w, label.h], 'the label does not grow with it');
    const long = L.normalizeProject(film({}, {}, { sub: 'A very long line that goes on and on about plants and beds and water and everything else there is' })), cut = S.screenState(long, long.beats[1], rec, 0, 3, w, h, measure);
    const line = S.screenLayout(cut, long.beats[1], { bg: '#0f1f17', text: '#f5f1e4', accent: '#c75b37' })[1]; assert.ok(line.x + measure(line.text, line.fontSize) <= w + 1, 'a long line is cut, not run off'); assert.equal(line.truncated, line.text.endsWith('…'));
  }
  assert.equal(S.screenState(p, b, { ...rec, sample: false }, 0, 3, 1920, 1080, measure).label, null, 'an app of the person\'s has no label');
  // "Sample data" never lies on what the shot shows being used, and stands in one place from its first picture to its last.
  const corner = [1090, 520, 160, 70], away = Array(120).fill([200, 120]), meets = (l, place, box) => l.x < place.x + (box[0] + box[2]) * place.s && l.x + l.w > place.x + box[0] * place.s && l.y < place.y + (box[1] + box[3]) * place.s && l.y + l.h > place.y + box[1] * place.s;
  const using = box => S.normalizeRecording({ ...raw, pointer: away, events: [{ t: 1, kind: 'down', x: box[0] + 5, y: box[1] + 5, target: { name: 'Send', box } }] });
  const [W, H] = L.SIZES['16:9'], still = L.normalizeProject(film({ zoom: 'none' })), at = (project, r, n) => S.screenState(project, project.beats[1], r, n, project.beats[1].start + n, W, H, measure);
  const usual = at(still, using([560, 280, 160, 40]), 0).label, moved = [0, .6, 1, 1.9, 3.9].map(n => at(still, using(corner), n));
  assert.ok(meets(usual, moved[0].place, corner), 'its usual corner is where this one is clicked');
  for (const m of moved) { assert.ok(!meets(m.label, m.place, corner)); assert.deepEqual([m.label.x, m.label.y], [moved[0].label.x, moved[0].label.y], 'one place for the whole shot'); }
  assert.equal(moved[0].label.y, usual.y, 'the next free corner');
  for (const [w, h] of Object.values(L.SIZES)) {                        // no corner is free while everything is shown: under the app, or beside the words in the band
    const filled = L.normalizeProject(film({ zoom: [{ to: [0, 0, 1280, 720], at: 0, until: 4 }] }, {}, { sub: '' })), full = S.screenState(filled, filled.beats[1], using(corner), 2, filled.beats[1].start + 2, w, h, measure), { label, words } = full;
    assert.ok(!meets(label, full.place, [0, 0, 1280, 720]) && label.y + label.h <= h && label.x + label.w <= w && (label.y + label.h <= full.stage.h || label.x >= words.name.x + words.name.w), `${w}x${h}: ${JSON.stringify(label)}`);
  }
  // A light look still gives a dark ground with readable words.
  const light = S.groundOf({ bg: '#faf7f0', text: '#22303c' }); assert.ok(K.luminance(light.ground) < .05 && K.contrast(light.ink, light.ground) >= 4.5);
  // A film with its own direction stands on the ground that was chosen, light or dark, without a glow of ours.
  const chosen = S.groundOf({ plain: true, bg: '#faf7f0', text: '#22303c' }); assert.deepEqual(chosen, { ground: '#faf7f0', ink: '#22303c', deep: '#faf7f0', mid: '#faf7f0', glow: '#faf7f0' });
  // Waiting for a recording: drawn as an empty place, said in the layout.
  const waiting = L.normalizeProject(film({ recording: undefined })), state = S.screenState(waiting, waiting.beats[1], null, 0, 2, 1920, 1080, measure);
  assert.ok(S.screenLayout(state, waiting.beats[1], { bg: '#000', text: '#fff', accent: '#f00' }).some(x => x.waiting));
  assert.equal(S.normalizeRecording({ ...raw, pointer: [] }), null, 'a broken recording is none'); assert.equal(S.normalizeScreen({ recording: '../x' }).recording, '');
  assert.deepEqual(S.normalizeScreen({ zoom: { '16:9': [{ to: 'Save', at: 1, until: 2 }], '9:16': 'none', '1:1': 7, other: 'none' } }).zoom, { '16:9': [{ to: 'Save', at: 1, until: 2 }], '9:16': 'none', '1:1': 'auto' });

  // Mounted: the exact picture at each time, asked for by its own address, and strict drawing never shows a wrong one.
  const drawn = [], context = new Proxy({ measureText: text => ({ width: measure(text, 40) }), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
    drawImage: img => { if (img.src) drawn.push(img.src); } }, { get: (o, k) => k in o ? o[k] : () => {}, set: (o, k, v) => { o[k] = v; return true; } });
  const doc = { URL: 'http://localhost/player?rt=tok', baseURI: 'http://localhost/api/videos/abc/player', documentElement: {}, body: { append() {} }, fonts: { load: async () => [], ready: Promise.resolve() },
    createElement: () => ({ style: { setProperty() {} }, remove() {}, getContext: () => context }) };
  global.getComputedStyle = e => ({ color: e.style?.color?.includes('CanvasText') ? '#ffffff' : '#101418', fontFamily: 'sans-serif', getPropertyValue: () => '' });
  global.Path2D = class {}; global.Image = class { set src(v) { this._src = v; queueMicrotask(() => this.onload()); } get src() { return this._src; } };
  const { mount } = await load('engine.js'), asked = [];
  global.fetch = async url => { asked.push(url); return { ok: true, json: async () => raw }; };
  const player = mount({ ownerDocument: doc, getContext: () => context }, film(), { strict: true, assetsBase: 'http://localhost/api/videos/abc/assets/' });
  await player.ready;
  assert.deepEqual(asked, [`http://localhost/api/videos/abc/assets/recording/${id}?rt=tok`], 'read once, with the page\'s own right');
  for (const [t, n] of [[2.5, 15], [4, 60], [6.5, 37]]) { drawn.length = 0; await player.drawWhenReady(t); assert.deepEqual(drawn, [`http://localhost/api/videos/abc/assets/recording/${id}/${n}.jpg?rt=tok`], `second ${t}`); }
  assert.throws(() => player.drawFrame(5.2), /was not ready/);
  assert.ok(player.layout(3).some(x => x.kind === 'screen' && x.picture === 30));
  asked.length = 0; const brought = mount({ ownerDocument: doc, getContext: () => context }, { ...film(), recordings: { [id]: raw } }, { strict: true, assetsBase: 'http://localhost/x/' }); await brought.ready;
  assert.deepEqual(asked, [], 'what the page brings is not asked for again');
  // A shot a model drew: its pictures for the film's shape fill the frame from its first second; nothing else of it is known here.
  const wide = 'rec-' + 'c'.repeat(12), high = 'rec-' + 'd'.repeat(12), gone = 'rec-' + 'e'.repeat(12);
  const own = made => ({ aspects: ['16:9', '9:16'], beats: [{ id: 'a', kind: 'title', text: 'Hello', bars: 1 }, { id: 'd', kind: 'drawn', text: 'never drawn by us', camera: 'push', seconds: 4, drawn: { page: 'page-1', made } }], recordings: { [wide]: raw, [high]: raw } });
  for (const [aspect, name] of [['16:9', wide], ['9:16', high]]) {
    const film = mount({ ownerDocument: doc, getContext: () => context }, own({ '16:9': wide, '9:16': high }), { strict: true, aspect, assetsBase: 'http://localhost/x/' }); await film.ready;
    for (const [t, n] of [[2.5, 15], [5.99, 119]]) { drawn.length = 0; await film.drawWhenReady(t); assert.deepEqual(drawn, [`http://localhost/x/recording/${name}/${n}.jpg?rt=tok`], `${aspect} at ${t}`); }
    assert.ok(film.layout(3).every(x => x.beat !== 'd' || (x.kind === 'drawn' && x.pictures === true)), 'no words of ours over it');
  }
  global.fetch = async () => ({ ok: false });
  const empty = mount({ ownerDocument: doc, getContext: () => context }, own({ '16:9': gone, '9:16': '../x' }), { strict: true, assetsBase: 'http://localhost/x/' }); await empty.ready;
  drawn.length = 0; await empty.drawWhenReady(3); assert.deepEqual(drawn, []); assert.ok(empty.layout(3).some(x => x.kind === 'drawn' && x.pictures === false), 'without its pictures it is an empty place');
  assert.deepEqual(empty.undrawn(), ['d']);
  console.log('screen shot: ok');
})().catch(error => { console.error(error); process.exit(1); });
