// Which frame of a video file a clip shows (static/motion/overlay.js): 30 a second, or the file's own rate when its entry
// says one (host feature studio_smooth_film). Run: node scripts/test_overlay_frames.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const O = await import(pathToFileURL(path.join(__dirname, '../static/motion/overlay.js')));
  const sha = 'a'.repeat(64), clip = { id: 'v', kind: 'video', start: 1, in: .2, out: 2, video: 'media/' + sha };
  const laid = entry => O.normalizeTracks([{ id: 't', kind: 'overlay', clips: [clip] }], { [sha]: entry })[0];
  const plain = laid({ frames: 60, width: 1280, height: 720 });
  assert.ok(!('fps' in plain), 'an older file says nothing');
  assert.equal(O.frameIndex(plain, 1.5), 21);
  const fast = laid({ frames: 120, width: 1920, height: 1080, fps: 60 });
  assert.equal(O.frameIndex(fast, 1.5), 42);
  // A film at 60 shows every frame of a 60 file once, and every frame of a 30 file twice.
  const shown = c => Array.from({ length: 30 }, (_, i) => O.frameIndex(c, 1 + i / 60));
  assert.equal(new Set(shown(fast)).size, 30);
  assert.equal(new Set(shown(plain)).size, 15);
  assert.equal(O.frameIndex(laid({ frames: 48, fps: 24 }), 2), 28, 'floor((0.2 + 1) x 24)');
  assert.equal(O.frameIndex(fast, 99), 119, 'never past the last frame');
  assert.ok(!('fps' in laid({ frames: 60, fps: 'fast' })) && laid({ frames: 60, fps: 500 }).fps === 60);
  // The editor hands the player the same facts as the render page (AR98: it left the rate out, so a 60 clip ran at half speed).
  const M = await import(pathToFileURL(path.join(__dirname, '../static/js/studioEditorModel.js')));
  const kept = { seconds: 2, frames: 120, width: 1920, height: 1080, fps: 60, title: 'Recording', bytes: 5 }, older = { seconds: 2, frames: 60, width: 1280, height: 720, title: 'Old' };
  const given = M.playerMedia({ ['media/' + sha]: kept, ['media/' + 'b'.repeat(64)]: older });
  assert.deepEqual(given, { [sha]: { frames: 120, width: 1920, height: 1080, fps: 60 }, ['b'.repeat(64)]: { frames: 60, width: 1280, height: 720 } });
  assert.equal(O.frameIndex(O.normalizeTracks([{ id: 't', kind: 'overlay', clips: [{ ...clip, in: 0, start: 0 }] }], given)[0], 1), 60, 'at one second its 60th picture');
  const view = require('node:fs').readFileSync(path.join(__dirname, '../tabs/studio/view.js'), 'utf8');
  assert.match(view, /mediaFrames = \(\) => M\.playerMedia\(media\)/, 'and the page uses it');
  console.log('overlay frames: ok');
})().catch(error => { console.error(error); process.exit(1); });
