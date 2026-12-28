// Pure checks for Studio's video editor (static/js/studioEditorModel.js).
// Run: node scripts/test_studio_editor_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '../static/js/studioEditorModel.js')).href);
  const p = { bpm: 120, beats: [
    { id: 'a', kind: 'title', text: 'Hello', bars: 1 },
    { id: 'b', kind: 'statement', text: 'Spoken', bars: 1, say: 'A line.', seconds: 3.4, spoken: { key: 'k', seconds: 2.7, parts: [[.25, 2.95, 'A line.']] } },
    { id: 'c', kind: 'scene', bars: 2, scene: { setting: 'lab', shot: 'close' } }],
    chapters: [{ id: 'c1', title: 'One', start: 'a' }, { id: 'c2', title: 'Two', start: 'c' }] };

  // Clips: bars at the tempo, narrated beats at their measured length.
  const list = M.clips(p);
  assert.deepEqual(list.map(c => [c.start, c.end]), [[0, 2], [2, 5.4], [5.4, 9.4]]);
  assert.deepEqual(list.map(c => c.narrated), [false, true, false]);
  assert.equal(list[2].label, 'lab, close shot');
  assert.equal(M.totalSeconds(p), 9.4);
  // An undo step is saved as the next version of what is on the screen, never as the version it was copied at.
  const step = { id: 'v', title: 'Before', version: 3, updated: 10, beats: [] }, now = { id: 'v', title: 'After', version: 5, updated: 20, beats: [] };
  assert.deepEqual(M.asNextSave(step, now), { id: 'v', title: 'Before', version: 5, updated: 20, beats: [] });
  assert.equal(step.version, 3, 'the step itself is left as it was');
  // The steps kept from before the editor closed, or before a run, are never carried over another device's version.
  const open = { p: { version: 5, title: 'Mine', beats: [] }, undo: [step], redo: [step] };
  assert.deepEqual(M.stepsAfter({ p: null, undo: [], redo: [] }, { version: 5 }), { undo: [], redo: [] }, 'the first opening');
  assert.deepEqual(M.stepsAfter(open, { version: 5 }), { undo: [step], redo: [step] }, 'opened again, nothing changed: Undo still works');
  assert.deepEqual(M.stepsAfter(open, { version: 6 }), { undo: [], redo: [] }, 'opened again after another device saved once');
  assert.deepEqual(M.stepsAfter(open, { version: 6 }, true), { undo: [step, open.p], redo: [] }, "this page's own one version is stepped back over");
  assert.deepEqual(M.stepsAfter(open, { version: 7 }, true), { undo: [], redo: [] }, 'another device saved just before this page did');
  assert.equal(M.stepsAfter({ ...open, undo: Array(30).fill(step) }, { version: 6 }, true).undo.length, 30);
  // Narrate: only lines spoken is this page's version; any other difference came from elsewhere.
  const quiet = { version: 5, updated: 1, title: 'T', beats: [{ id: 'a', say: 'Hi.', bars: 1 }] };
  const spoken = { beats: [{ bars: 1, id: 'a', say: 'Hi.', seconds: 2, spoken: { key: 'k' } }], title: 'T', version: 6, updated: 2 };
  assert.equal(M.onlyNarrated(quiet, spoken), true);
  assert.equal(M.onlyNarrated(quiet, { ...spoken, title: 'Theirs' }), false);
  assert.equal(M.onlyNarrated(quiet, { ...spoken, beats: [{ ...spoken.beats[0], say: 'Theirs.' }] }), false);
  assert.deepEqual(M.chapterMarks(p, list).map(m => [m.title, m.time]), [['One', 0], ['Two', 5.4]]);
  assert.equal(M.clipAt(list, 2).id, 'b'); assert.equal(M.clipAt(list, 99).id, 'c');

  // Timecodes and frame steps at 30 fps.
  assert.equal(M.timecode(0), '00:00.00');
  assert.equal(M.timecode(65.5), '01:05.15');
  assert.equal(M.timecode(3725), '1:02:05.00');
  assert.equal(M.stepFrames(1, 1, 10), 1 + 1 / 30);
  assert.equal(M.stepFrames(0, -10, 10), 0);
  assert.equal(M.stepFrames(9.99, 10, 10), 299 / 30, 'Stepping stops on the last frame');
  assert.equal(M.spokenTime(65.25), '1 min 5.3 s');

  // Zoom: clamped, the slider is logarithmic both ways, fit shows the whole video.
  assert.equal(M.clampZoom(1), M.ZOOM.min); assert.equal(M.clampZoom(9999), M.ZOOM.max);
  for (const z of [4, 30, 60, 200, 480]) assert.ok(Math.abs(M.sliderToZoom(M.zoomToSlider(z)) - z) / z < .01, 'slider round trip ' + z);
  assert.ok(M.fitZoom(10, 1024) * 10 <= 1000);
  assert.equal(M.zoomBy(60, 2), 120);

  // Ruler: labels stay apart at every zoom; ticks start at 0 and include the end.
  for (const z of [4, 20, 60, 200, 480]) {
    const { major, minor } = M.rulerStep(z);
    assert.ok(major * z >= 72 || major === 600, 'labels apart at ' + z); assert.ok(minor <= major);
  }
  const ticks = M.rulerTicks(60, 9.4);
  assert.equal(ticks[0].t, 0); assert.ok(ticks[0].major); assert.equal(ticks[0].label, '0:00');
  assert.ok(ticks.filter(t => t.major).map(t => t.label).includes('0:08'));
  assert.equal(M.rulerLabel(1 + 1 / 30, 1 / 15), '01.01');

  // Snapping: within 8 px only; the nearest target wins.
  const targets = M.snapTargets(list, { playhead: 4, marks: M.chapterMarks(p, list) });
  assert.deepEqual(targets, [0, 2, 4, 5.4, 9.4]);
  assert.deepEqual(M.snap(2.1, targets, 60), { t: 2, snapped: true });
  assert.deepEqual(M.snap(2.3, targets, 60), { t: 2.3, snapped: false });
  assert.deepEqual(M.snap(3.95, targets, 60), { t: 4, snapped: true });

  // Trimming: half-bar steps from 0.5 to 8 at the tempo.
  assert.equal(M.barsFor(2, 120), 1); assert.equal(M.barsFor(2.6, 120), 1.5); assert.equal(M.barsFor(.1, 120), .5); assert.equal(M.barsFor(99, 120), 8);
  // Dropping a dragged clip.
  assert.equal(M.dropIndex(list, 8, 0), 2, 'First clip dropped after the last');
  assert.equal(M.dropIndex(list, .5, 2), 0, 'Last clip dropped at the start');
  assert.equal(M.dropIndex(list, 3, 1), 1, 'Dropped on itself stays');

  // J/K/L and playback in the work area.
  assert.deepEqual([M.shuttle(0, 'l'), M.shuttle(1, 'l'), M.shuttle(4, 'l'), M.shuttle(8, 'l')], [1, 2, 8, 8]);
  assert.deepEqual([M.shuttle(2, 'j'), M.shuttle(-1, 'j'), M.shuttle(-8, 'j'), M.shuttle(-2, 'k')], [-1, -2, -8, 0]);
  assert.deepEqual(M.playRange(10, 2, 5), { start: 2, end: 5 });
  assert.deepEqual(M.playRange(10, 5, 5), { start: 0, end: 10 }, 'An empty work area plays everything');
  assert.deepEqual(M.advance(4.9, .2, 1, { start: 2, end: 5 }, true).t.toFixed(2), '2.10');
  assert.deepEqual(M.advance(4.9, .2, 1, { start: 2, end: 5 }, false), { t: 5, stopped: true });
  assert.equal(M.advance(2.1, .2, -1, { start: 2, end: 5 }, true).t.toFixed(2), '4.90');

  // Keys.
  const k = (key, extra = {}) => M.keyAction({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });
  assert.equal(k(' '), 'play'); assert.equal(k('J'), 'shuttle-j'); assert.equal(k('k'), 'shuttle-k');
  assert.equal(k('ArrowLeft'), 'back-1'); assert.equal(k('ArrowRight', { shiftKey: true }), 'forward-10');
  assert.equal(k('i'), 'mark-in'); assert.equal(k('o'), 'mark-out'); assert.equal(k('x', { altKey: true }), 'clear-work-area');
  assert.equal(k('Delete'), 'delete'); assert.equal(k('d', { ctrlKey: true }), 'duplicate');
  assert.equal(k('z', { ctrlKey: true }), 'undo'); assert.equal(k('Z', { ctrlKey: true, shiftKey: true }), 'redo'); assert.equal(k('y', { metaKey: true }), 'redo');
  assert.equal(k('ArrowRight', { altKey: true }), 'move-later'); assert.equal(k('?', { shiftKey: true }), 'shortcuts');
  assert.equal(k('s', { ctrlKey: true }), null); assert.equal(k('q'), null);
  for (const [keys] of M.SHORTCUTS) assert.ok(!keys.includes('—'), 'No em-dashes');
  assert.equal(M.isTyping({ tagName: 'INPUT', type: 'text' }), true); assert.equal(M.isTyping({ tagName: 'INPUT', type: 'range' }), false);
  const slider = { tagName: 'INPUT', type: 'range' };
  assert.equal(M.sliderKey({ target: slider, key: 'ArrowRight' }), true, 'a focused slider keeps its arrows');
  assert.equal(M.sliderKey({ target: slider, key: ' ' }), false, 'Space still plays from a slider');
  assert.equal(M.sliderKey({ target: slider, key: 'ArrowRight', altKey: true }), false, 'Alt + arrows still move the beat');
  assert.equal(M.sliderKey({ target: { tagName: 'DIV' }, key: 'ArrowRight' }), false);
  assert.equal(M.isTyping({ tagName: 'TEXTAREA' }), true); assert.equal(M.isTyping({ tagName: 'BUTTON' }), false);
  assert.equal(M.edgeTime(list, 3, 1), 5.4); assert.equal(M.edgeTime(list, 5.4, -1), 2); assert.equal(M.edgeTime(list, 0, -1), 0); assert.equal(M.edgeTime(list, 9.4, 1), 9.4);

  // Panes: clamped, the preview keeps room, bad stored values fall back, flags default on.
  assert.deepEqual(M.clampPanes({}, { width: 1440, height: 900 }), { left: 248, right: 340, timeline: 236, guides: true, snap: true, ripple: false });
  assert.equal(M.clampPanes({ ripple: true }).ripple, true); assert.equal(M.clampPanes({ ripple: 'yes' }).ripple, false);
  const tight = M.clampPanes({ left: 500, right: 600 }, { width: 1000, height: 700 });
  assert.ok(tight.left + tight.right <= 1000 - 332 + 1 || tight.left === M.PANES.left[0]);
  assert.equal(M.clampPanes({ left: 'x', timeline: 9999 }, { width: 1440, height: 700 }).timeline, 440);
  assert.deepEqual(M.clampPanes({ leftTab: 'assets', rightTab: '<x>', snap: false }).leftTab, 'assets');
  assert.equal(M.clampPanes({ rightTab: '<x>' }).rightTab, undefined);
  assert.equal(M.clampPanes({ snap: false }).snap, false);
  assert.equal(M.panesKey('Alex'), 'kairos:studio-editor:v1:Alex');

  // Narration spans and the music bed ducking under them.
  assert.deepEqual(M.speechSpans(p, list), [{ beat: 'b', start: 2.25, end: 4.95 }]);
  const spans = M.speechSpans(p, list);
  assert.equal(M.musicLevel(1, spans, .8), .8);
  assert.ok(Math.abs(M.musicLevel(3, spans, .8) - .2) < 1e-9, 'Ducked under the voice');
  assert.ok(M.musicLevel(5.1, spans, .8) > .2 && M.musicLevel(5.1, spans, .8) < .8, 'Releases after the line');
  assert.equal(M.musicLevel(2.16, spans, .8) < .8, true, 'Opens early');

  // The scene lists are the server's (scripts/test_studio_tab.py compares them with core).
  assert.equal(M.SETTINGS.length, 7); assert.equal(M.ACTIONS.length, 8);   // paper joined the settings in 9c45821e
  // Tracks and clips (step 3): split, trim both edges, ripple delete, room on a track, new clips and the keys.
  const q = { bpm: 120, beats: [{ id: 'a', kind: 'title', bars: 2 }], tracks: [{ id: 't1', kind: 'overlay', name: 'Titles', clips: [
    { id: 'k1', kind: 'text', start: 1, in: 0, out: 2, fade_in: .5, fade_out: .5, text: 'Hi' }, { id: 'k2', kind: 'text', start: 4, in: 0, out: 1, fade_in: 0, fade_out: 0, text: 'Yo' }] }] };
  const t1 = q.tracks[0], k1 = t1.clips[0];
  assert.equal(M.clipEnd(k1), 3); assert.equal(M.findClip(q, 'k2').index, 1); assert.equal(M.findClip(q, 'zz'), null);
  assert.equal(M.uniqueId(q, 'k'), 'k3'); assert.equal(M.uniqueId(q, 't'), 't2');
  assert.equal(M.fits(t1, 3, 1), true); assert.equal(M.fits(t1, 2.5, 1), false); assert.equal(M.fits(t1, 2.5, 1, 'k1'), true);
  assert.equal(M.freeStart(t1, 1.5, 1), 3); assert.equal(M.freeStart(t1, 2.5, 1.5), 5);
  const copy = structuredClone(k1), second = M.splitClip(copy, 2.25, 'k1-1');
  assert.deepEqual([copy.start, copy.in, copy.out, copy.fade_in, copy.fade_out], [1, 0, 1.25, .5, 0]);
  assert.deepEqual([second.start, second.in, second.out, second.fade_in, second.fade_out], [2.25, 1.25, 2, 0, .5]);
  assert.equal(M.splitClip(structuredClone(k1), 1.01, 'x'), null, 'No split inside the first frame');
  assert.deepEqual(M.trimClip(k1, 'left', 2, { track: t1 }), { start: 2, in: 1, out: 2, fade_in: .5, fade_out: .5 });
  assert.equal(M.trimClip(k1, 'left', 0, { track: t1 }).start, 1, 'A left edge never goes before in 0');
  assert.equal(M.trimClip(k1, 'right', 9, { track: t1 }).out, 3, 'A right edge stops at the next clip');
  assert.equal(M.trimClip({ ...k1, id: 'snd' }, 'right', 9, { limit: 2.5 }).out, 2.5, 'A sound stays inside its file');
  assert.equal(M.trimClip(k1, 'right', 1, { track: t1 }).out, .0333, 'At least one frame (to 4 places, as the server keeps it)');
  const rippled = structuredClone(t1); M.removeClip(rippled, 'k1', true); assert.deepEqual(rippled.clips.map(c => [c.id, c.start]), [['k2', 2]]);
  const kept = structuredClone(t1); M.removeClip(kept, 'k1'); assert.equal(kept.clips[0].start, 4);
  // The new editor's "More timeline tools" menu: everything the old tool bar had, and each track's own controls.
  const values = items => items.filter(i => !i.heading).map(i => i.value), row = (items, value) => items.find(i => i.value === value);
  const plain = M.timelineMenu({ total: 9.4, tracks: q.tracks });
  assert.deepEqual(values(plain), ['mark-in', 'mark-out', 'clear-work-area', 'add-overlay', 'add-audio', 'track', 'shortcuts']);
  assert.equal(row(plain, 'clear-work-area').disabled, true, 'Nothing to clear'); assert.equal(plain[0].heading, 'Work area');
  const marked = M.timelineMenu({ inPoint: 2, total: 9, tracks: [] });
  assert.equal(marked[0].heading, `Work area ${M.timecode(2)} to ${M.timecode(9)}`); assert.equal(row(marked, 'clear-work-area').disabled, false);
  const eight = M.timelineMenu({ tracks: Array.from({ length: M.MAX_TRACKS }, (_, i) => ({ id: 't' + i, kind: 'audio', name: 'Sound', hidden: true, locked: true, clips: [] })) });
  assert.equal(row(eight, 'add-overlay').disabled && row(eight, 'add-audio').disabled, true, 'No ninth track'); assert.equal(row(eight, 'track').note, 'Muted, Locked');
  assert.deepEqual(values(M.timelineMenu({ tracks: q.tracks, showTracks: false })), ['mark-in', 'mark-out', 'clear-work-area', 'shortcuts'], 'A phone shows no tracks');
  assert.deepEqual(values(M.trackMenu(t1)), ['hidden', 'locked', 'rename', 'remove']); assert.equal(row(M.trackMenu(t1), 'hidden').name, 'Hide');
  const shut = M.trackMenu({ kind: 'audio', name: 'S', hidden: true, locked: true });
  assert.deepEqual(shut.slice(1).map(i => [i.name, !!i.disabled]), [['Unmute', false], ['Unlock', false], ['Rename', true], ['Remove', true]]);
  const made = M.newClip(q, 'text', 2.5);
  assert.deepEqual([made.id, made.start, made.out, made.style, made.box.x], ['k3', 2.5, 3, 'card', .1]);
  assert.equal(M.newClip(q, 'sound', 0, { audio: 'assets/x.wav', out: 1.2 }).out, 1.2);
  assert.equal(M.clipLabel({ kind: 'sound', audio: 'assets/abc.wav' }, { 'assets/abc.wav': { title: 'Ding' } }), 'Ding');
  assert.ok(M.clipSnapTargets(q, M.clips(q), {}, 'k1').includes(5) && !M.clipSnapTargets(q, M.clips(q), {}, 'k1').includes(3));
  assert.equal(k('s'), 'split'); assert.equal(k('c'), 'comment'); assert.equal(k('Escape'), 'escape');
  assert.equal(M.pinVisible({ t: 2 }, 3.4), true); assert.equal(M.pinVisible({ t: 2 }, 3.6), false);
  assert.deepEqual(M.CLIP_COLORS, ['text', 'dim', 'accent', 'accent-2', 'bg', 'surface', 'white', 'black']);
  // Step 5: keyframes in the clip's own time, values from the engine's own curves, canvas snapping, nudges, keys.
  const moving = { id: 'm', kind: 'text', start: 2, in: .5, out: 3.5, opacity: 1, box: { x: .1, y: .2, w: .3, h: .1 } };
  assert.equal(M.ownTime(moving, 3), 1.5); assert.equal(M.timelineTime(moving, 1.5), 3);
  assert.deepEqual(M.keyAll(moving, 2.5), ['x', 'y', 'scale', 'rotation', 'opacity'], 'No animated property yet: A keys them all');
  assert.ok(M.KEY_PROPS.every(k => moving.keys[k][0].t === 1), 'At the clip\'s own time');
  M.applyValues(moving, 4, { x: .5 });
  assert.deepEqual(moving.keys.x.map(k => [k.t, k.v]), [[1, .1], [2.5, .5]], 'An animated property gets a key where it changes');
  assert.ok(Math.abs(M.clipValues(moving, 3.25).x - .3) < 1e-9, 'Linear half way');
  moving.keys.x[0].ease = 'out';
  assert.ok(Math.abs(M.clipValues(moving, 3.25).x - (.1 + .4 * (1 - Math.pow(.5, 3)))) < 1e-9, 'Ease out from the first key');
  assert.equal(M.clipValues(moving, 9).x, .5, 'Holds after the last key');
  const plainClip = { id: 'p', kind: 'shape', start: 0, in: 0, out: 2, opacity: 1, box: { x: .1, y: .1, w: .2, h: .2 } };
  M.applyValues(plainClip, 1, { x: .95, scale: 1, rotation: 30 });
  assert.equal(plainClip.box.x, .8, 'A plain move stays inside the frame'); assert.equal(plainClip.scale, undefined, 'Scale 1 is not stored');
  assert.equal(plainClip.rotation, 30); assert.equal(plainClip.keys, undefined, 'Auto-record stays off');
  assert.deepEqual(M.keyMoments(moving).map(m => [m.own, m.t, m.props.length]), [[1, 2.5, 5], [2.5, 4, 1]]);
  M.moveKeys(moving, 2.5, 2);
  assert.deepEqual(moving.keys.x.map(k => k.t), [1, 2], 'A keyframe moved');
  const copied = M.copyKeys(moving, [1, 2]);
  assert.deepEqual(copied.keys.x.map(k => [k.dt, k.v]), [[0, .1], [1, .5]]);
  const pasted = M.pasteKeys(moving, copied, 4.5);
  assert.deepEqual(pasted, [3, 4], 'Pasted with its spacing at the playhead');
  assert.equal(M.removeKeys(moving, pasted), 6, 'x twice, the rest once at 3');
  assert.equal(M.nextKeyTime(moving, 2.5, 1), 3.5); assert.equal(M.nextKeyTime(moving, 3.5, -1), 2.5); assert.equal(M.nextKeyTime(moving, 4, 1), null);
  M.unanimate(moving, 'x', 4);
  assert.equal(moving.keys.x, undefined); assert.ok(Math.abs(moving.box.x - .5) < 1e-9, 'Animation off keeps the value shown at the playhead');
  const lines = M.canvasLines({ x: .05, y: .05, w: .9, h: .73 });
  const snapped = M.snapMove({ x: .345, y: .5, w: .3, h: .1 }, lines, .01, .01);
  assert.equal(snapped.x, .35); assert.deepEqual(snapped.guides, { x: .5, y: .5 }, 'Centre to the centre line, top to the middle');
  assert.equal(M.snapMove({ x: .2, y: .3, w: .1, h: .1 }, lines, .01, .01).guides.x, null, 'Nothing near: no snap');
  assert.deepEqual(M.nudge({ x: .1, y: .1 }, 10, -1, 1920, 1080), { x: .1 + 10 / 1920, y: .1 - 1 / 1080 });
  assert.equal(M.angleOf(0, 0, 10, 0), 90); assert.equal(M.angleOf(0, 0, 10, 1, 15), 90);
  assert.equal(k('a'), 'keyframe'); assert.equal(k('['), 'previous-key'); assert.equal(k(']'), 'next-key');
  assert.equal(M.keyAction({ key: 'c', ctrlKey: true }), 'copy-keys'); assert.equal(M.keyAction({ key: 'v', ctrlKey: true }), 'paste-keys');
  assert.equal(k('k'), 'shuttle-k', 'K stays the shuttle stop');
  const vid = M.videoClip(q, 1, 'media/' + 'f'.repeat(64), { seconds: 42 });
  assert.deepEqual([vid.kind, vid.out, vid.fit, vid.start], ['video', 30, 'cover', 1], 'A video clip lasts its file, at most 30 s');
  assert.equal(M.clipLabel(vid, {}, { [vid.video]: { title: 'Waves' } }), 'Waves');
  // The story form's words and moments (core/video_store.py clause_words): punctuation alone is not a word.
  assert.deepEqual(M.clauseWords('Help me, I am - slipping!'), ['Help', 'me,', 'I', 'am', 'slipping!']);
  assert.deepEqual(M.clauseWords('Ça va? Ünïcode ok'), ['Ça', 'va?', 'Ünïcode', 'ok']);
  assert.deepEqual(M.clauseWords(''), []);
  assert.equal(M.momentText({ word: 1 }, 'Help me now'), 'word 2 (me)');
  assert.equal(M.momentText({ word: 2, after: .4 }, 'Help me now'), 'word 3 (now) + 0.4 s');
  assert.equal(M.momentText({ t: 1.2 }, ''), '1.2 s in');
  assert.deepEqual(M.keysFrom(' edge, help ,, sorry'), ['edge', 'help', 'sorry']);
  assert.equal(M.keysText(['edge', 'help']), 'edge, help');

  // 2.4.0 audit gaps (Studio editor): scope, the shared clock, stable reorder, the loupe, status labels, the job drawer, the
  // sound clip's extras, the model switch note, camera checks and the reviewer packet.
  // Row 29: the scope pick. A range needs a work area; a pick that cannot be used falls back to a shot.
  const scopes = M.scopeChoices({ hasRange: false });
  assert.deepEqual(scopes.map(c => [c.id, c.disabled]), [['shot', false], ['range', true], ['film', false]]);
  assert.equal(M.scopeNow('range', scopes), 'shot', 'No work area: a range falls back to the shot');
  assert.equal(M.scopeNow('range', M.scopeChoices({ hasRange: true })), 'range');
  assert.equal(M.scopeNow('film', scopes), 'film');
  assert.equal(M.scopeNow('shot', M.scopeChoices({ hasShot: false, hasRange: false })), 'film', 'Nothing chosen: only the whole film is left');
  assert.deepEqual(['shot', 'range', 'film'].map(M.scopeWords), ['This shot', 'Selected range', 'Whole film']);
  assert.match(M.newRunId(), /^r[0-9a-f]{10}$/, 'An Ask names its own run: r and ten hex digits');
  assert.notEqual(M.newRunId(), M.newRunId());
  // Row 31: frames are half-open and every reader gets the same shot at the same frame.
  const clk = { fps: 30, frames: 270, beats: [{ id: 'a', first_frame: 0, end_frame: 60, frames: 60 }, { id: 'b', first_frame: 60, end_frame: 162, frames: 102 }, { id: 'c', first_frame: 162, end_frame: 270, frames: 108 }] };
  assert.equal(M.shotAtFrame(clk, 59), 0); assert.equal(M.shotAtFrame(clk, 60), 1, 'Frame 60 belongs to the next shot, never both');
  assert.equal(M.shotAtFrame(clk, 269), 2); assert.equal(M.shotAtFrame(clk, 270), -1);
  assert.equal(M.frameOfTime(clk, 2), 60); assert.equal(M.frameOfTime(clk, 1.9999999), 59, 'A moment just before 2 s is still frame 59');
  assert.equal(M.frameOfTime(clk, 99), 269, 'Past the end is the last frame');
  assert.equal(M.shotRangeWords(clk.beats[1]), 'Frames 60 to 161 (102 frames)');
  assert.equal(M.cursorWords(clk, 2, 1), 'Frame 60, shot 2');
  assert.equal(M.cursorWords(clk, 1, 1), 'Frame 30, shot 1 (shot 2 chosen)');
  assert.equal(M.cursorWords(null, 1, 0), '');
  // Stable reorder: ids kept, the moved shot stays chosen, the playhead stays on the same moment of the same shot.
  const rp = { bpm: 120, beats: [{ id: 'a', kind: 'title', text: 'A', bars: 1 }, { id: 'b', kind: 'title', text: 'B', bars: 2 }, { id: 'c', kind: 'title', text: 'C', bars: 1 }] };
  const moved = M.reorderShots(rp, 0, 2, 'a', 1);
  assert.deepEqual(moved.beats.map(b => b.id), ['b', 'c', 'a'], 'The ids are kept and only the order changes');
  assert.equal(moved.selected, 2, 'The moved shot stays chosen');
  assert.equal(moved.time, 7, 'The playhead stays 1 s into shot a: a now starts at 6 s');
  assert.deepEqual(rp.beats.map(b => b.id), ['a', 'b', 'c'], 'The original is not touched');
  assert.equal(M.reorderShots(rp, 1, 1, 'b', 3).time, 3, 'No move, no jump');
  assert.equal(M.reorderShots(rp, 0, 9, 'a', 3).beats.length, 3, 'Out of range changes nothing');
  assert.equal(M.reorderShots(rp, 2, 0, 'c', 6.5).time, 0.5, 'Half a second into c, c now starts at 0');
  // The trim loupe.
  assert.deepEqual(M.loupeWords({ edge: 'right', time: 2.2667, start: 0, length: 2.2667, was: 2.3667 }), { frame: 68, line: 'End at frame 68', length: '2.27 s', change: '-3 frames' });
  assert.equal(M.loupeWords({ edge: 'left', time: 1, start: 1, length: 2, was: 2 }).change, 'No change');
  assert.equal(M.loupeWords({ edge: 'left', time: 1, start: 1, length: 2.0333, was: 2 }).change, '+1 frame');
  // Row 41: the four labels and their tones; no label (feature off) draws nothing.
  assert.deepEqual(M.STATUS_LABELS.map(M.statusTone), ['quiet', 'ok', 'note', 'problem']);
  assert.equal(M.statusLine({ checks: [] }), null);
  assert.deepEqual(M.statusLine({ status_label: 'Review incomplete', status_reasons: ['No reviewer ran.', 7] }), { label: 'Review incomplete', tone: 'note', reasons: ['No reviewer ran.'] });
  // Rows 42 and 43: the job drawer words, the machine, the ETA range, what a retry costs and the host line.
  assert.equal(M.elapsedWords(42.4), '42 s'); assert.equal(M.elapsedWords(125), '2 min 05 s');
  assert.equal(M.etaWords(null), 'No estimate yet'); assert.equal(M.etaWords({ low: 40, high: 70, from: 5 }), '40 s to 70 s'); assert.equal(M.etaWords({ low: 100, high: 200 }), '2 min to 3 min'); assert.equal(M.etaWords({ low: 61.2, high: 61.4 }), 'About 61 s');
  const job = { id: 'job_1', kind: 'render', mode: 'master', aspect: '16:9', state: 'workprint', step: 'workprint', elapsed: 33, eta: { low: 40, high: 70 }, last_verified: 'queued' };
  assert.deepEqual(M.jobRow(job, 'Studio PC'), { id: 'job_1', title: 'Master · 16:9', state: 'Making the workprint', tone: 'live', machine: 'On Studio PC', elapsed: '33 s', eta: '40 s to 70 s', last: 'Last step done: Waiting', cancel: true, retry: false, live: true });
  const failed = M.jobRow({ ...job, state: 'failed', error: { message: 'FFmpeg stopped.' } });
  assert.deepEqual([failed.tone, failed.cancel, failed.retry, failed.last, failed.eta, failed.machine], ['problem', false, true, 'FFmpeg stopped.', '', '']);
  assert.equal(M.jobRow({ ...job, state: 'failed', error: { class: 'render', detail: 'Out of disk.' } }).last, 'Out of disk.', 'the error as the server keeps it');
  assert.equal(M.jobRow({ ...job, state: 'proposed' }).cancel, true, 'A job waiting for you can be cancelled');
  assert.equal(M.jobRow({ ...job, state: 'ready' }).retry, false);
  assert.match(M.retryWords({ kind: 'create', last_verified: 'planning' }), /model connection/); assert.match(M.retryWords({ kind: 'render' }), /No model is asked/);
  const draws = { id: 'job_2', kind: 'draw', state: 'drawing', step: 'drawing', elapsed: 200, progress: { shot: 2, of: 5 }, eta: { low: 480, high: 840 }, last_verified: null };
  assert.deepEqual([M.jobRow(draws).title, M.jobRow(draws).state, M.jobRow(draws).last, M.jobRow(draws).eta, M.jobRow(draws).cancel], ['Drawn shots', 'Drawing the shots', 'Shot 2 of 5', '8 to 14 min left', true]);
  // Shots an AI camera films (core/video_filmed.py): the question is the person's turn, and Retry says that nothing is paid twice.
  const films = { ...draws, kind: 'film', state: 'asking', eta: null };
  assert.deepEqual([M.jobRow(films).title, M.jobRow(films).state, M.jobRow(films).cancel], ['Filmed shots', 'Needs you', true]);
  assert.equal(M.jobRow({ ...films, state: 'filming' }).last, 'Shot 2 of 5');
  assert.equal(M.jobRow(films).last, 'Answer the question in the chat or in the Inbox.');
  const shot = { beat: 'd1', shot: 'Shot 02', service: 'Higgsfield', url: 'https://higgsfield.ai/', words: 'A grey sea', model: 'Long Two', seconds: 5, aspect: '16:9', looked: 'none', answer: null };
  assert.deepEqual(M.filmAsk(shot, '12 credits · asked today at 2:14 PM'), { title: 'Shot 02', state: 'No answer', tone: 'live', text: 'Higgsfield doesn’t show it either. Did it go through?',
    lines: ['A grey sea', '5 seconds, 16:9 · Long Two · 12 credits · asked today at 2:14 PM'], look: { label: 'Look in Higgsfield', url: 'https://higgsfield.ai/' },
    answers: [{ went: false, label: 'It didn’t go through' }, { went: true, label: 'It went through' }], undo: false });
  assert.match(M.filmAsk({ ...shot, looked: 'cannot' }).text, /can’t look in the account it was sent with\. Did it go through\?/);
  assert.deepEqual(['none', 'cannot'].map(looked => M.filmAsk({ ...shot, looked, answer: 'went' }).text), ['You said that it went through. Retry looks for it in Higgsfield and brings it in. It is not sent or paid for again.',
    'You said that it went through. The clip is in Higgsfield, not in this film. It is not sent or paid for again.']);
  assert.deepEqual(['went', 'not'].map(answer => { const said = M.filmAsk({ ...shot, answer }); return [said.state, said.undo, said.answers.length, said.look]; }), [['Went through', true, 0, null], ['Not made', true, 0, null]]);
  assert.match(M.retryWords(films), /not paid again.*asks you first, with the price/);
  assert.equal(M.filmedWords({ drawn: { filmed: { prompt: 'x', clip: 'c', by: { service: 'Higgsfield', model: 'One' } } } }), 'Filmed by AI (Higgsfield, One)');
  assert.deepEqual([M.filmedWords({ drawn: { filmed: { prompt: 'x' } } }), M.filmedWords({ drawn: { page: 'p' } })], ['Waits to be filmed by AI', '']);
  assert.equal(M.drawingWords({ ...draws, state: 'interrupted' }), '', 'A stopped job never says that it still draws');
  assert.equal(M.jobRow({ ...draws, state: 'interrupted', error: { detail: 'stopped at drawing' } }).retry, true); assert.match(M.retryWords(draws), /shots that are there stay.*model connection/);
  assert.deepEqual(M.drawTimeWords({ shots: 5, low: 600, high: 1020, from: 0 }), { time: 'About 10 to 17 min for 5 shots', from: 'Measured with Claude, not yet on this computer' });
  assert.deepEqual(M.drawTimeWords({ shots: 1, low: 40, high: 70, from: 4 }), { time: 'About 40 s to 70 s for one shot', from: 'Measured on 4 shots drawn here with this model' });
  assert.equal(M.drawTimeWords(undefined), null);
  const four = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  assert.equal(M.undrawnWords(four, { waits: ['d', 'b', 'c'], failed: { a: 'It shows nothing.' } }), 'Shots 2, 3 and 4 still wait to be drawn. Ask Kairos for them; a drawing that was stopped goes on with Retry under Render. Shot 1 could not be drawn: It shows nothing.');
  assert.match(M.undrawnWords(four, { waits: ['c'], failed: {} }), /^Shot 3 still waits to be drawn\. Ask Kairos for it;/); assert.equal(M.undrawnWords(four, { waits: [], failed: {} }), '');
  // A shot that waits for the AI camera is never called one to be drawn: it may be paid for.
  const film = id => ({ id, kind: 'drawn', drawn: { filmed: { prompt: 'x' } } }), mixed = [{ id: 'a', kind: 'drawn', drawn: {} }, film('b'), film('c')];
  assert.equal(M.undrawnWords(mixed, { waits: ['c', 'b'] }), 'Shots 2 and 3 wait to be filmed by AI. Under Render you see how far that is; filming that was stopped goes on with Retry there.');
  assert.equal(M.undrawnWords(mixed, { waits: ['a', 'b'] }), 'Shot 1 still waits to be drawn. Ask Kairos for it; a drawing that was stopped goes on with Retry under Render. Shot 2 waits to be filmed by AI. Under Render you see how far that is; filming that was stopped goes on with Retry there.');
  assert.deepEqual([['b', 'c'], ['a', 'b'], []].map(ids => M.drawsItself(mixed, ids)), [false, true, false]);
  assert.match(M.retryWords({ kind: 'create', last_verified: 'proposed' }), /No model is asked/, 'A create that got its plan does not ask the model again');
  assert.deepEqual(M.syncWords({ host: { name: 'Studio PC' }, rendering: [{ id: 'j' }], version: 5 }, 5), { host: 'Studio PC', rendering: 'Rendering on Studio PC', behind: false, behindWords: '' });
  assert.equal(M.syncWords({ host: { name: 'Studio PC' }, rendering: [], version: 5 }, 4).behindWords, 'This copy is behind. Studio PC has cut 5.');
  assert.equal(M.syncWords({ host: { name: 'X' }, rendering: [], version: 5, behind: true }, undefined).behind, true);
  assert.equal(M.syncWords(null, 1), null);
  // Row 36: the link body and the words for a link, a snap and a short sound.
  assert.deepEqual(M.linkBody('b', 'end', 'out'), { to: 'b', edge: 'end', fade: 'out' }); assert.deepEqual(M.linkBody('b', 'start', 'in', 0.5), { to: 'b', edge: 'start', fade: 'in', offset: 0.5 });
  assert.equal(M.linkWords(null, rp.beats), 'Not linked'); assert.equal(M.linkWords({ to: 'b', edge: 'end', fade: 'out' }, rp.beats), 'Fade out at the end of shot 2');
  assert.match(M.linkWords({ to: 'gone', edge: 'end', fade: 'out' }, rp.beats), /gone: the fade stays as it was/);
  assert.equal(M.snapWords({ snapped: true, t: 1.25, to: { kind: 'word', edge: 'start' } }), 'Snapped to the start of a word at 1.25 s');
  assert.equal(M.snapWords({ snapped: false }), 'No word or cut within a quarter second');
  assert.deepEqual(Object.keys(M.SHORT_NAMES), ['replace', 'shorten', 'silence', 'loop']);
  assert.equal(M.shortWords({ short: false }), ''); assert.equal(M.shortWords({ short: true, message: 'Short by 3 s.' }), 'Short by 3 s.');
  // Row 17: what a model switch sends and never sends.
  assert.deepEqual(M.switchWords({ connection: 'Claude (opus)', sends: ['The request'], never_sends: ['Your files'], resume: { dropped: ['Codex thread'] } }),
    { title: 'Switching to Claude (opus)', sends: ['The request'], never: ['Your files'], dropped: ['Codex thread from the other model is not reused'] });
  assert.equal(M.switchWords(null), null);
  // Camera checks and the reviewer packet.
  assert.deepEqual(M.cameraWords({ joins: [{ findings: [{ severity: 'note' }] }, { findings: [{ severity: 'noticeable' }] }], measured: true }), { count: 2, bad: 1, line: '1 of 2 joins to look at' });
  assert.equal(M.cameraWords({ joins: [], measured: true }).line, 'One shot: no joins to check');
  assert.match(M.cameraWords({ joins: [{ findings: [] }], measured: false }).line, /^1 join checked \(from the numbers/);
  assert.equal(M.packetWords({ covered: [{ from: 0, to: 20 }], omitted: [{ from: 20, to: 28 }], statement: 'Not every frame was inspected.' }), '20 s shown to the reviewer, 8 s left out. Not every frame was inspected.');
  assert.equal(M.packetWords(null), '');
  assert.equal(M.frameWords(1.5), '00:01.15'); assert.equal(M.frameWords(NaN), ''); assert.equal(M.shortClock(65.4), '1:05');

  // Stop and Cancel render: whichever answer comes first, the last word stays.
  {
    const held = () => { let give, fail; const answer = new Promise((ok, no) => { give = ok; fail = no; }); return { answer, give, fail }; };
    const list = () => [{ id: 'a', status: 'rendering 5/100' }, { id: 'b', status: 'queued' }];
    // A poll that was asked before the stop answers after it.
    let jobs = list(), book = M.jobBook(() => jobs);
    let asOf = book.now(), stop = held(), stopping = book.stop('a', () => stop.answer);
    stop.give({ id: 'a', status: 'failed: cancelled' }); await stopping;
    assert.equal(book.take({ id: 'a', status: 'rendering 9/100' }, asOf), false, 'asked before the stop: it says what was');
    assert.equal(book.take({ id: 'b', status: 'rendering 1/100' }, asOf), true, 'another job is not held up');
    assert.deepEqual(jobs.map(j => j.status), ['failed: cancelled', 'rendering 1/100']);
    assert.equal(book.take({ id: 'a', status: 'failed: cancelled', seconds: 3 }, book.now()), true, 'asked after it: taken');
    // One asked while the stop was on its way, and answered after it.
    jobs = list(); book = M.jobBook(() => jobs); stop = held(); stopping = book.stop('a', () => stop.answer); asOf = book.now();
    stop.give({ id: 'a', status: 'failed: cancelled' }); await stopping;
    assert.equal(book.take({ id: 'a', status: 'rendering 6/100' }, asOf), false);
    // The poll comes first and the stop's own answer late: the entry was replaced meanwhile, and what has ended stays ended.
    jobs = list(); book = M.jobBook(() => jobs); stop = held(); stopping = book.stop('a', () => stop.answer);
    assert.equal(book.take({ id: 'a', status: 'rendering 7/100' }, book.now()), true);
    stop.give({ id: 'a', status: 'failed: cancelled' }); await stopping;
    assert.equal(jobs[0].status, 'failed: cancelled', 'the stop reaches the entry that is there now');
    jobs = list(); book = M.jobBook(() => jobs); stop = held(); stopping = book.stop('a', () => stop.answer);
    book.take({ id: 'a', status: 'ready', file: '16-9-v1.mp4' }, book.now());
    stop.give({ id: 'a', status: 'rendering 99/100' }); await stopping;
    assert.deepEqual(jobs[0], { id: 'a', status: 'ready', file: '16-9-v1.mp4' }, 'an older answer never brings a finished render back');
    // A stop that fails says so, and the polls go on being heard.
    jobs = list(); book = M.jobBook(() => jobs);
    await assert.rejects(book.stop('a', () => Promise.reject(Error('offline'))), /offline/);
    assert.equal(book.take({ id: 'a', status: 'rendering 8/100' }, book.now()), true);
    // A long render stops as "paused" and goes on under the same id: a poll from while it was paused does not pause it again.
    jobs = [{ id: 'l', kind: 'long', status: 'paused' }]; book = M.jobBook(() => jobs); asOf = book.now();
    book.started({ id: 'l', kind: 'long', status: 'queued' });
    assert.equal(jobs.length, 1);
    assert.equal(book.take({ id: 'l', kind: 'long', status: 'paused' }, asOf), false);
    assert.equal(jobs[0].status, 'queued');
    book.started({ id: 'n', status: 'queued' }); assert.equal(jobs.length, 2);
    assert.equal(book.take({ id: 'n', status: 'queued' }, book.now()), false, 'nothing new: nothing to draw again');
    assert.equal(book.take({ id: 'gone', status: 'ready' }, book.now()), false, 'a job that is not on the list is not added');
  }
  // A restarted server no longer knows a render: it is over, not running for ever. Any other trouble says nothing new.
  {
    const known = [{ id: 'a', status: 'rendering 40/100' }, { id: 'b', status: 'queued' }, { id: 'c', status: 'queued' }, { id: 'd', kind: 'long', status: 'paused' }, { id: 'e', status: 'ready' }, { id: 'f', status: 'failed: x' }], asked = [];
    const said = await M.askJobs(known, async jobId => {
      asked.push(jobId);
      if (jobId === 'a') throw Error('404: Render job not found.');
      if (jobId === 'b') throw Error('503: 404 things to do');
      return { id: jobId, status: 'rendering 1/100' };
    });
    assert.deepEqual(asked, ['a', 'b', 'c'], 'what has ended is not asked for');
    assert.deepEqual(said, [{ id: 'a', status: 'interrupted' }, { id: 'c', status: 'rendering 1/100' }]);
    let jobs = known.map(j => ({ ...j })); const book = M.jobBook(() => jobs), asOf = book.now();
    for (const answer of said) book.take(answer, asOf);
    assert.deepEqual(jobs.map(M.renderOver), [true, false, false, true, true, true]);
  }
  // What the person typed for an edit that was refused: only words, only their own, and none that the newest version has.
  {
    const base = { title: 'Film', look: 'sport', beats: [{ id: 'a', kind: 'list', text: 'One', items: ['x', 'y'], camera: 'still' }, { id: 'b', kind: 'title', text: 'Two' }] };
    const edited = change => { const p = structuredClone(base); change(p); return p; };
    const theirs = edited(p => { p.beats[0].text = 'Theirs'; });
    assert.deepEqual(M.typedWords(base, edited(p => { p.beats[0].text = 'Mine'; p.beats[0].items[1] = 'z'; p.beats[0].camera = 'push'; p.look = 'calm'; }), theirs), ['Mine', 'z']);
    assert.deepEqual(M.typedWords(base, edited(p => { p.beats.reverse(); }), theirs), [], 'a moved shot is no typing');
    assert.deepEqual(M.typedWords(base, edited(p => { p.beats[0].text = 'Theirs'; p.beats[1].text = ' '; }), theirs), [], 'what the newest version has, and an emptied field');
    assert.deepEqual(M.typedWords(base, edited(p => { p.beats.push({ id: 'c', kind: 'title', text: 'New', say: 'A line' }); p.tracks = [{ id: 't', clips: [{ id: 'k', kind: 'text', text: 'On top' }] }]; }), theirs), ['New', 'A line', 'On top']);
    assert.deepEqual(M.typedWords(null, base, theirs), [], 'nothing known of what was there');
  }
  console.log('studio editor model ok');
})().catch(error => { console.error(error); process.exit(1); });
