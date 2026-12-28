// The picture of a connected app's screen (electron/app-picture.js): only for the window's own page, only of that window.
// Run: node scripts/test_app_picture.cjs
const assert = require('node:assert/strict');
const { install, clip } = require('../electron/app-picture.js');

(async () => {
  assert.deepEqual(clip({ x: -5, y: 10.4, width: 700, height: 900 }, [600, 500]), { x: 0, y: 10, width: 600, height: 490 });
  for (const bad of [null, {}, { x: 0, y: 0, width: 'a', height: 5 }, { x: 0, y: 0, width: 10, height: 10 }, { x: 700, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: NaN, height: 90 }]) assert.equal(clip(bad, [600, 500]), null);

  let handler, asked = [], clock = 1000, size = 100, seen = true;
  const image = { isEmpty: () => false, resize: options => { asked.push(options.width); return { toPNG: () => Buffer.alloc(size) }; } };
  const win = { isDestroyed: () => false, isVisible: () => seen, isMinimized: () => false, getContentSize: () => [600, 500] };
  const page = { mainFrame: {}, getZoomFactor: () => 1.25, capturePage: async area => { asked.push(area); return image; } };
  install({ ipcMain: { handle: (name, fn) => { assert.equal(name, 'app:picture'); handler = fn; } }, windowOf: event => (event.sender === page ? win : null), now: () => clock });
  const area = { x: 40, y: 40, width: 200, height: 160 }, own = { sender: page, senderFrame: page.mainFrame };
  assert.equal((await handler(own, area)).length, 100);
  assert.deepEqual(asked, [{ x: 50, y: 50, width: 250, height: 200 }, 200]);      // zoomed page pixels in, the page's own size out
  assert.equal(await handler(own, area), null, 'not again at once');
  clock += 1000;
  assert.equal(await handler({ sender: page, senderFrame: {} }, area), null, 'a frame inside the page gets nothing');
  assert.equal(await handler({ sender: { mainFrame: own.senderFrame }, senderFrame: own.senderFrame }, area), null, 'another window gets nothing');
  seen = false; assert.equal(await handler(own, area), null, 'a hidden window'); seen = true;
  size = 3 * 1024 * 1024; assert.equal(await handler(own, area), null, 'too large');
  console.log('PASS: the picture of an app\'s screen');
})().catch(error => { console.error(error); process.exit(1); });
