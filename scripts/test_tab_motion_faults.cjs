// The rules of tab-motion-checks.cjs on made-up records: a good move has no fault, and a move that did not happen, or not as a
// movement, has one. No window. Run: node scripts/test_tab_motion_faults.cjs
const assert = require('node:assert/strict');
const { faults, unmoved, moving } = require('./tab-motion-checks.cjs');

const A = 'a1a1a1a1a1a1', B = 'b2b2b2b2b2b2', FRAMES = 40, START = 5, STEPS = 15;
const to = { tab: 'two', route: `/chats/${B}`, chat: B };
const ease = x => 1 - (1 - x) ** 3, mid = (a, b, k) => Math.round((a + (b - a) * k) * 10) / 10;
// Two chats in two tabs: from the first to the second, the notch on its way in fifteen frames, the page in after ten.
const frame = (i, { way = ease(Math.min(1, Math.max(0, (i - START) / STEPS))), pressed = i >= START, there = i >= 10 } = {}) => ({
  t: i * 16, page: { k: i === 9 ? .4 : 1, what: 'Stall' }, over: [], strip: 1, faint: '', add: { l: 520, r: 550, k: 1 },
  kept: { history: { l: 10, r: 40, k: 1 }, send: { l: 900, r: 930, k: 1 } },
  tabs: [{ id: 'one', open: !pressed, l: 100, r: 300, k: 1 }, { id: 'two', open: pressed, l: 300, r: 500, k: 1 }],
  notch: [mid(100, 300, way), mid(300, 500, way)], scroll: 900, home: {}, lines: there ? { 60: 200, 61: 700 } : { 70: 300, 71: 800 },
  chat: there ? B : A, view: 'chat', shown: 'chat', address: `/chats/${pressed ? B : A}` });
const record = (make = () => ({}), length = FRAMES) => ({ frames: Array.from({ length }, (_, i) => frame(i, make(i))) });
const judge = (rec, more = {}) => faults(rec, { same: true, scrolls: true, to, ...more });
const all = found => Object.entries(found).filter(([kind, n]) => typeof n === 'number' && kind !== 'frames' && n > 0).map(([kind]) => kind);

const good = judge(record());
assert.deepEqual(all(good), [], 'a good move has no fault: ' + good.notes.join('; '));
const fails = (what, rec, words, more) => { const found = judge(rec, more); assert.ok(found.undone > 0, `${what} fails`); assert.match(found.notes.join('\n'), words, what); };
fails('nothing happens at all', record(() => ({ way: 0, pressed: false, there: false })), /the open tab is one.*\n.*the chat on the page/);
fails('everything in its place in one frame', record(i => ({ way: i < START ? 0 : 1, pressed: i >= START, there: i >= START })), /in 0 places on its way/);
fails('one single frame', { frames: [frame(FRAMES)] }, /only 1 frames/);
fails('the tab changes and the page stays the chat before', record(() => ({ there: false })), /the chat on the page is "a1/);
// The same, as the page at the end of a move to another kind of page.
fails('another page\'s address', record(), /the address is/, { to: { ...to, route: '/calendar', chat: '' } });
// Reduced motion: in one frame, and still the right page.
assert.deepEqual(all(judge(record(i => ({ way: i < START ? 0 : 1, pressed: i >= START, there: i >= START })), { calm: true })), []);
assert.ok(judge(record(() => ({ way: 0, pressed: false, there: false })), { calm: true }).undone, 'reduced motion: nothing happened');

// The round that is only timed: a slide of the tabs and a fade of the page, in pictures.
const at = Array.from({ length: 30 }, (_, i) => i * 16), run = (what, from, end) => ({ what, seen: 2, from, to: end, ms: end - from });
const timed = runs => moving({ at, runs, epoch: 0 }, at);
assert.deepEqual(unmoved(timed([run('strip', 48, 288), run('fade', 32, 92), run('fade', 96, 216)])), []);
assert.deepEqual(unmoved(timed([])), ['no slide of the tabs', 'no fade of the page']);
assert.deepEqual(unmoved(timed([run('strip', 48, 288)]), { page: false }), []);
assert.deepEqual(unmoved(moving({ at, runs: [run('strip', 48, 288), run('fade', 32, 92)], epoch: 0 }, [0, 400])), ['the fade in 0 pictures']);
// The longest time between two pictures of the fade, with pictures that are told of late, one by one or several at once.
const F = 1000 / 60, pictures = Array.from({ length: 24 }, (_, i) => 40 + i * F), fading = told => moving({ at, runs: [run('fade', 32, 92), run('fade', 96, 216)], epoch: 0 }, told).fade;
assert.equal(fading(pictures), 17);
assert.equal(fading(pictures.map((t, i) => i >= 3 && i < 8 ? pictures[7] + i : t)), 17, 'five told of at once are five pictures');
assert.equal(fading(pictures.filter((_, i) => i !== 5)), 33, 'one is missing: two frames');
for (let i = 0; i < 9; i++) {
  const less = pictures.filter((_, n) => n !== i && n !== i + 1);
  assert.ok(fading(less) > 34, `pictures ${i} and ${i + 1} are missing`);
  if (i > 1) assert.ok(fading(less.map((t, n) => n === i - 1 ? t + 14 : t)) > 34, `pictures ${i} and ${i + 1} are missing, and the one before is told of late`);
}
console.log('PASS: the tab recorder takes a good move and refuses a still one, a jump, a single frame and the wrong page');
