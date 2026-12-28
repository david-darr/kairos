// Large repositories (2.4.0 Chats Workspace): the window of rows and the batching of change events, without a browser.
//   node scripts/test_large_repos.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', name)).href);
let passed = 0;
const check = (name, fn) => { fn(); passed++; };
(async () => {
  const V = await load('virtualRows.js'), B = await load('changeBatch.js');
  check('the window draws the screen plus its overscan and keeps the scroll height', () => {
    const w = V.windowOf({ count: 100000, scrollTop: 28 * 5000, viewHeight: 560 });
    assert.equal(w.start, 5000 - V.OVERSCAN); assert.equal(w.end, 5000 + 20 + V.OVERSCAN);
    assert.equal(w.padTop + (w.end - w.start) * 28 + w.padBottom, 100000 * 28);
    assert.deepEqual(V.windowOf({ count: 0 }), { start: 0, end: 0, padTop: 0, padBottom: 0 });
  });
  check('the edges are clamped', () => {
    const top = V.windowOf({ count: 1000, scrollTop: 0, viewHeight: 560 }); assert.equal(top.start, 0); assert.equal(top.padTop, 0);
    const bottom = V.windowOf({ count: 1000, scrollTop: 28 * 1000, viewHeight: 560 }); assert.equal(bottom.end, 1000); assert.equal(bottom.padBottom, 0);
    assert.ok(V.windowOf({ count: 50, scrollTop: 1e9, viewHeight: 560 }).end <= 50);
  });
  check('a short list is not windowed; a row off screen is scrolled to', () => {
    assert.equal(V.worthWindowing(299), false); assert.equal(V.worthWindowing(300), true);
    assert.equal(V.scrollFor(100, { scrollTop: 0, viewHeight: 560 }), 100 * 28 + 28 - 560);
    assert.equal(V.scrollFor(2, { scrollTop: 0, viewHeight: 560 }), 0); assert.equal(V.scrollFor(1, { scrollTop: 500, viewHeight: 560 }), 28);
  });
  check('a burst is one flush at most 200 ms after its first event', () => {
    let t = 0; const timers = []; const flushed = [];
    const b = B.createBatcher(batch => flushed.push([t, batch.length]), { now: () => t, setTimer: (fn, ms) => { timers.push({ fn, at: t + ms }); return timers.length; }, clearTimer: id => { if (timers[id - 1]) timers[id - 1].fn = null; } });
    const advance = to => { while (true) { const next = timers.filter(x => x.fn && x.at <= to).sort((a, b) => a.at - b.at)[0]; if (!next) break; t = next.at; const fn = next.fn; next.fn = null; fn(); } t = to; };
    for (let i = 0; i < 100; i++) { b.push({ i }); advance(t + 2); }       // 500 per second for 200 ms
    advance(t + 300);
    assert.equal(flushed.length >= 1 && flushed.length <= 2, true, JSON.stringify(flushed));
    assert.equal(flushed.reduce((s, [, n]) => s + n, 0), 100, 'nothing is lost');
    assert.ok(flushed[0][0] <= 200 + 2, 'the first flush is within 200 ms of the first event');
  });
  check('merge keeps the newest packet and counts the paths once', () => {
    const m = B.merge([{ turnId: 't', files: [{ root: 'a', path: 'x' }] }, { turnId: 't', files: [{ root: 'a', path: 'x' }, { root: 'a', path: 'y' }] }]);
    assert.equal(m.batched, 2); assert.equal(m.pathCount, 2); assert.equal(m.turnId, 't');
  });
  console.log(`PASS ${passed} checks`);
})().catch(e => { console.error(e); process.exit(1); });
