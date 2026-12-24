// Home scenes (2.4.0 beta, host feature home_scenes, on by default; David: "the option for the homescreen background to
// expand ... along with the option that rotates"). Files: static/js/homeScenes.js, the picker in views/appearancePanel.js
// (Appearance > Home scene), the source in chatBackdrop.js (mounted with { homeScenes: true } by views/chat.js only).
// Run with `ui-smoke.cjs --home-scenes-only`; the timer, shuffle and fallback rules are scripts/test_home_scenes.cjs.
//   default     nothing changes until a person picks: the backdrop shows home-figure.webp
//   picker      six tiles (the figure, four paintings, Rotate), one checked; a click picks and saves
//   scenes      each painting is the backdrop's source on Home; a failed one falls back to the figure
//   rotate      a swap lands on another of the five, through the existing dissolve
//   pictures    the picker, Meridian and The Threshold, in Night and Parchment, to HOME_SCENES_SHOTS
//               (default data/ui-review/home-scenes).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, root }) => {
  const folder = process.env.HOME_SCENES_SHOTS || path.join(root, 'data', 'ui-review', 'home-scenes');
  fs.mkdirSync(folder, { recursive: true });
  const q = (s) => JSON.stringify(s);
  const shot = async (name) => { await delay(700); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const A = "import('/static/js/appearance.js')";
  const set = async (patch) => { await js(`${A}.then(m => m.updateAppearance(${q(patch)}))`); await delay(250); };
  const src = () => js("document.querySelector('.chat-layout > .chat-backdrop')?.dataset.halftoneSrc || ''");
  const waitSrc = (tail) => waitFor(`(document.querySelector('.chat-layout > .chat-backdrop')?.dataset.halftoneSrc || '').endsWith(${q(tail)})`);
  const goHome = async () => { await navigate('chat'); await waitFor("document.querySelector('#chat-main')?.classList.contains('is-empty') && !!document.querySelector('.chat-layout > .chat-backdrop canvas')"); await delay(500); };

  try { win.webContents.debugger.attach('1.3'); } catch { /* attached by an earlier check */ }
  const before = await js(`${A}.then(m => { const a = m.getAppearance(); return { mode: a.mode, scene: a.homeScene }; })`);
  win.setContentSize(1440, 900); await delay(400);
  await set({ mode: 'night', homeScene: 'figure', backgroundEffect: 'dithered', halftone: true });

  // default
  await goHome();
  assert.ok((await src()).endsWith('/static/img/home-figure.webp'), 'default: the current figure, got ' + await src());

  // picker
  const openPicker = async () => {
    await js("document.querySelector('.sidebar-settings-btn').click()");
    await waitFor("!!document.querySelector('[data-section=appearance]')");
    await js("document.querySelector('[data-section=appearance]').click()");
    await waitFor("!!document.querySelector('.appearance-scenes:not([hidden])')");
    await js("document.querySelector('.appearance-scenes').scrollIntoView({ block: 'center' })"); await delay(300);
  };
  await openPicker();
  const tiles = await js("[...document.querySelectorAll('.appearance-scene')].map(n => [n.dataset.scene, n.getAttribute('aria-checked'), n.querySelector('.appearance-scene-name').textContent])");
  assert.deepEqual(tiles.map((t) => t[0]), ['figure', 'meridian', 'threshold', 'vigil', 'first-wind', 'rotate'], 'five scenes and Rotate');
  assert.deepEqual(tiles.filter((t) => t[1] === 'true').map((t) => t[0]), ['figure'], 'the figure is checked by default');
  assert.equal(tiles[5][2], 'Rotate');
  const radius = await js("getComputedStyle(document.querySelector('.appearance-scene')).borderRadius");
  assert.equal(radius, '12px', 'one 12 px corner');
  await shot('picker-night');
  await js("document.querySelector('.appearance-scene[data-scene=vigil]').click()"); await delay(300);
  assert.equal(await js(`${A}.then(m => m.getAppearance().homeScene)`), 'vigil', 'a click picks and saves');
  assert.equal(await js("document.querySelector('.appearance-scene[data-scene=vigil]').getAttribute('aria-checked')"), 'true');
  await set({ mode: 'default', homeScene: 'first-wind' });
  await openPicker(); await delay(700);
  await js("document.querySelector('.appearance-scenes').scrollIntoView({ block: 'center' })"); await shot('picker-parchment');
  for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Escape' });
  await waitFor("!document.querySelector('.modal-backdrop:not(.hidden) .settings-nav')");
  await set({ homeScene: 'figure' });

  // scenes, in both palettes
  for (const [mode, look] of [['night', 'night'], ['default', 'parchment']]) {
    await set({ mode, homeScene: 'meridian' });
    await goHome(); await waitSrc('/static/img/home/meridian.webp');
    await shot(`meridian-${look}`);
    await set({ homeScene: 'threshold' });
    await waitSrc('/static/img/home/threshold.webp'); await shot(`threshold-${look}`);
    assert.equal(await js(`${A}.then(m => m.getAppearance().mode)`), mode, 'the palette is kept when the scene changes');
  }
  await set({ mode: 'night', homeScene: 'figure' });
  await waitSrc('/static/img/home-figure.webp');

  // another effect: the built-in scene does not apply
  await set({ homeScene: 'meridian', backgroundEffect: 'ascii' }); await delay(400);
  assert.ok((await src()).endsWith('/static/img/home-figure.webp'), 'only the dithered effect uses scenes');
  await set({ backgroundEffect: 'dithered' });
  await waitSrc('/static/img/home/meridian.webp');

  // rotate: a swap lands on another scene
  await set({ homeScene: 'rotate' }); await delay(600);
  const first = await src();
  assert.match(first, /\/static\/img\/(home-figure|home\/[a-z-]+)\.webp$/);
  const seen = new Set([first]);
  for (let i = 0; i < 4; i++) {
    const was = await src();
    await js("import('/static/js/homeScenes.js').then(m => m.rotateNow())");
    await waitFor(`document.querySelector('.chat-layout > .chat-backdrop')?.dataset.halftoneSrc !== ${q(was)}`);
    await delay(900);
    seen.add(await src());
  }
  assert.equal(seen.size, 5, 'five swaps in a row show all five scenes');

  // a painting that will not load falls back to the figure
  await js("import('/static/js/homeScenes.js').then(m => m.homeSceneFailed('/static/img/home/vigil.webp'))");
  await set({ homeScene: 'vigil' }); await delay(500);
  assert.ok((await src()).endsWith('/static/img/home-figure.webp'), 'a failed painting falls back to the figure');

  await set({ mode: before.mode, homeScene: before.scene });
  console.log(`home scenes: pictures in ${folder}`);
};
