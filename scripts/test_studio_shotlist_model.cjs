// Pure checks for Studio's shot list words, keys and report groups (static/js/studioShotListModel.js, S7).
// Run: node scripts/test_studio_shotlist_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const S = await import(pathToFileURL(path.join(__dirname, '../static/js/studioShotListModel.js')).href);

  // The camera, in words, for every kind of shot.
  assert.equal(S.cameraWords({ kind: 'shot', shot: { environment: 'mist', camera: [{ lens: 24, fstop: 2.8 }, { lens: 50, fstop: 2.8 }] } }), '24 to 50 mm, f/2.8, 2 keys set by hand');
  assert.match(S.cameraWords({ kind: 'shot', shot: { environment: 'galaxy' } }), /mm, f\/[\d.]+( to f\/[\d.]+)?, the environment's own move$/);
  assert.equal(S.cameraWords({ kind: 'world', world: { camera: [{ shot: 'wide', move: 'push' }, { shot: 'close', move: 'still', cut: true }, { shot: 'medium', move: 'orbit' }] } }),
    'Wide push, cut to close still, then medium orbit');
  assert.equal(S.cameraWords({ kind: 'world', world: {} }), 'Wide push');
  assert.equal(S.cameraWords({ kind: 'story', story: { shots: [{ shot: 'wide', push: true }, { shot: 'close', shake: true }] } }), 'Wide with a push, cut to close, shaking');
  assert.equal(S.cameraWords({ kind: 'scene', scene: { shot: 'close' }, camera: 'push' }), 'Close shot, push in');
  assert.equal(S.cameraWords({ kind: 'title', camera: 'pan' }), 'Pan');
  assert.equal(S.cameraWords({ kind: 'statement' }), 'Still');

  // The hand-off into the next shot.
  const film = (into, seconds) => ({ kind: 'shot', shot: { into_next: into, into_seconds: seconds } });
  assert.equal(S.intoWords(film('dissolve', 1.2), { kind: 'shot' }), 'Dissolve, 1.2 s');
  assert.equal(S.intoWords(film('cut'), { kind: 'shot' }), 'Cut');
  assert.equal(S.intoWords(film('match', .8), { kind: 'title' }), 'Match cut, 0.8 s (a cross-fade: the next beat is not a film shot)');
  assert.equal(S.intoWords(film('match', .8), { kind: 'shot' }), 'Match cut, 0.8 s');
  assert.equal(S.intoWords({ kind: 'title', transition: 'whip' }, { kind: 'title' }), 'Whip pan');
  assert.equal(S.intoWords({ kind: 'world' }, { kind: 'title' }), 'Cut');
  assert.equal(S.intoWords({ kind: 'title', transition: 'whip' }, undefined), 'Ends the video');

  // Thumbnail keys: the same shot in the same look is the same key; a change to the shot, the look or the aspect is not.
  const p = { look: 'cinema', bpm: 120, beats: [] }, beat = { id: 'a', kind: 'title', text: 'Hi', bars: 1 };
  const key = S.thumbKey(p, beat, '16:9');
  assert.match(key, /^[0-9a-f]{16}$/);
  assert.equal(S.thumbKey(p, { ...beat }, '16:9'), key);
  assert.equal(S.thumbKey(p, { ...beat, id: 'other' }, '16:9'), key, 'The id alone does not change what the thumbnail shows');
  assert.notEqual(S.thumbKey(p, { ...beat, text: 'Hello' }, '16:9'), key);
  assert.notEqual(S.thumbKey({ ...p, look: 'paper' }, beat, '16:9'), key);
  assert.notEqual(S.thumbKey(p, beat, '9:16'), key);
  assert.equal(S.thumbTime(4), 2);
  assert.equal(S.thumbTime(undefined), 0);

  // The route line.
  const route = { fps: 30, three_d: true,
    workprint: { width: 960, height: 540, renderer: 'threejs', renderer_label: 'three.js', supersampled: false, encoder_label: 'NVENC (the graphics card)' },
    master: { width: 1920, height: 1080, renderer: 'blender', renderer_label: 'Blender 4.2', supersampled: true, encoder_label: 'x264' } };
  assert.equal(S.routeWords(route, 'workprint', { tier: 'high' }),
    'Workprint: 960 x 540 at 30 frames a second; 3D shots drawn by three.js, quality tier high, measured on this computer, no supersampling; encoded on NVENC (the graphics card).');
  assert.match(S.routeWords(route, 'workprint', { tier: 'plain' }), /quality tier plain \(the fallback without depth of field or volumetrics\)/);
  assert.match(S.routeWords(route, 'workprint', { standIn: true }), /measured when the render starts/);
  assert.equal(S.routeWords(route, 'master', null), 'Master: 1920 x 1080 at 30 frames a second; 3D shots drawn by Blender 4.2; encoded on x264.');
  assert.equal(S.routeWords({ fps: 30, three_d: false, master: { width: 1920, height: 1080, encoder_label: '' } }, 'master'),
    'Master: 1920 x 1080 at 30 frames a second; drawn by Kairos\'s 2D engine; needs FFmpeg to encode.');
  assert.equal(S.routeWords(null, 'master'), '');

  // Whether Content may post a file.
  assert.equal(S.publishState('16-9-v3.mp4', null, null).state, 'ok');
  assert.equal(S.publishState('16-9-v3.mp4', null, 'This file has not had its delivery checks.').state, 'unchecked');
  assert.equal(S.publishState('16-9-v3.mp4', null, 'Publishing is blocked: 2 problems.').state, 'blocked');
  assert.equal(S.publishState('16-9-w3.mp4', null, 'This is a workprint: a draft.').state, 'draft');
  assert.equal(S.publishState('16-9-w3.mp4', { ok: true, kind: 'workprint' }).state, 'draft');
  assert.equal(S.publishState('16-9-v3.mp4', { ok: false }).state, 'blocked');
  assert.equal(S.publishState('16-9-v3.mp4', { ok: true }).state, 'ok');
  assert.equal(S.publishState('16-9-v3.mp4', null).state, 'unchecked');

  // Report groups and join pairs.
  const report = { checks: [{ ok: true, label: 'Size' }, { ok: false, label: 'Loudness' }, { ok: true, note: true, label: 'Captions' }],
    stills: [{ what: 'first frame', time: 0 }, { what: 'after a join', join: 2, time: 6, before: 'b', after: 'c', url: 'a2' },
      { what: 'before a join', join: 1, time: 1.9, before: 'a', after: 'b', url: 'b1' }, { what: 'after a join', join: 1, time: 2, before: 'a', after: 'b', url: 'a1' },
      { what: 'before a join', join: 2, time: 5.9, before: 'b', after: 'c', url: 'b2' }] };
  const groups = S.checkGroups(report);
  assert.deepEqual([groups.problems, groups.notes, groups.passes].map(g => g.map(c => c.label)), [['Loudness'], ['Captions'], ['Size']]);
  const pairs = S.joinPairs(report);
  assert.deepEqual(pairs.map(j => [j.join, j.from, j.to, j.before.url, j.after.url, j.time]), [[1, 'a', 'b', 'b1', 'a1', 2], [2, 'b', 'c', 'b2', 'a2', 6]]);
  assert.deepEqual(S.joinPairs({}), []);

  console.log('studio shot list model: all checks passed');
})().catch(error => { console.error(error); process.exit(1); });
