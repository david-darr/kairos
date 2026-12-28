// A chat opened at its end stays there when a late picture gets its size (chatScrollAnchor.js followPictures): at once, in the frame
// that lays it out, not only when the picture's "load" is told, which can be a drawn frame later. What the person does ends it.
// The browser's part is stood in for: a list with a height, and an observer told by hand. Run: node scripts/test_chat_follow_pictures.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  let observers = [];
  globalThis.ResizeObserver = class { constructor(fn) { this.fn = fn; this.nodes = new Set(); observers.push(this); } observe(node) { this.nodes.add(node); } unobserve(node) { this.nodes.delete(node); } disconnect() { this.nodes.clear(); } };
  globalThis.requestAnimationFrame = () => 1; globalThis.cancelAnimationFrame = () => {};
  const { followPictures } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatScrollAnchor.js')));
  const picture = complete => ({ complete, matches: () => true });
  function chat(pictures) {
    observers = [];
    let top = 0; const heard = {};
    const list = { clientHeight: 800, scrollHeight: 5000, querySelectorAll: () => pictures,
      get scrollTop() { return top; }, set scrollTop(value) { top = Math.max(0, Math.min(value, list.scrollHeight - list.clientHeight)); },
      addEventListener(type, fn) { (heard[type] ||= new Set()).add(fn); }, removeEventListener(type, fn) { heard[type]?.delete(fn); } };
    list.scrollTop = 1e9;
    return { list, stop: followPictures(list), gap: () => list.scrollHeight - list.clientHeight - list.scrollTop,
      say: (type, target) => [...heard[type] || []].forEach(fn => fn({ target })),
      laidOut: (node, by) => { list.scrollHeight += by; for (const o of observers) if (o.nodes.has(node)) o.fn([{ target: node }]); } };
  }
  const late = picture(false), there = picture(true);
  let c = chat([late, there]);
  c.laidOut(late, 161); assert.equal(c.gap(), 0, 'at its end in the frame the picture gets its size, before its load');
  c.say('load', late); assert.equal(c.gap(), 0, 'and still once the load is told');
  assert.ok(!observers.some(o => o.nodes.has(there)), 'a picture that is there already is not watched');
  c.list.scrollHeight += 90; c.say('load', picture(false)); assert.equal(c.gap(), 0, 'one that came into the chat later is followed by its load, as before');

  for (const act of ['pointerdown', 'keydown', 'click']) {
    c = chat([late]); c.say(act, late); c.laidOut(late, 161); c.say('load', late);
    assert.equal(c.gap(), 161, `${act}: nothing moves the chat any more`);
  }
  c = chat([late]); c.list.scrollTop = 3000; c.laidOut(late, 161); assert.equal(c.list.scrollTop, 3000, 'scrolled up: not pulled back');
  c = chat([late]); c.stop(); c.laidOut(late, 161); assert.equal(c.gap(), 161, 'the chat was left');
  console.log('PASS: a chat at its end follows its late pictures in the same frame, until the person does something');
})().catch(error => { console.error(error); process.exit(1); });
