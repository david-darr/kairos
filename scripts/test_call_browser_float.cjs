// The call in a browser (2.4.0 audit row 32): tab title, Document Picture-in-Picture, float on a tab switch. Plain node, fakes for the browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const src = 'const callFeature=async()=>true;\n' + fs.readFileSync('static/js/callBrowserFloat.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const m = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  assert.equal(m.clock(134), '2:14'); assert.equal(m.clock(62), '1:02'); assert.equal(m.clock(3729), '1:02:09'); assert.equal(m.clock(-5), '0:00'); assert.equal(m.clock('x'), '0:00');
  assert.equal(m.tabTitle({ active: true, seconds: 134 }), '● Call · 2:14'); assert.equal(m.tabTitle({ active: false }), null);
  // The title follows the call and gives the page its own back.
  let at = 1000000; const doc = { title: 'Kairos' }, timers = [];
  const watch = m.watchTabTitle({ doc, now: () => at, setTimer: fn => (timers.push(fn), timers.length), clearTimer: () => {} });
  watch.set({ active: true, startedAt: at - 134000 }); assert.equal(doc.title, '● Call · 2:14');
  at += 1000; timers.at(-1)(); assert.equal(doc.title, '● Call · 2:15');
  watch.set({ active: false }); assert.equal(doc.title, 'Kairos', 'the page title comes back when the call ends');
  watch.set({ active: true, startedAt: at }); doc.title = 'Chat'; watch.stop(); assert.equal(doc.title, 'Kairos', 'stop() restores what it replaced');
  // Picture-in-picture: the float's root moves in, and back when the window closes.
  const added = [], pipWindow = { document: { head: { append: n => added.push(n) }, body: { append: n => { root.parentNode = pipWindow; added.push('root'); } }, documentElement: { dataset: {} } },
    addEventListener(name, fn) { this.hide = fn; }, close() { this.closed = true; this.hide?.(); } };
  const body = { append: n => { n.parentNode = body; } }; const root = { parentNode: body };
  const win = { documentPictureInPicture: { requestWindow: async size => { win.asked = size; return pipWindow; } }, document: { querySelectorAll: () => [{ cloneNode: () => 'sheet' }], documentElement: { dataset: { appearance: 'dark' } } } };
  const pip = m.pipFloat({ float: { root }, host: body, win });
  assert.equal(await pip.open(), true); assert.equal(pip.isOpen(), true); assert.equal(root.parentNode, pipWindow); assert.ok(added.includes('sheet'), 'the page styles go with it');
  assert.equal(await pip.open(), false, 'already open');
  pip.close(); assert.equal(pip.isOpen(), false); assert.equal(root.parentNode, body, 'back in the page'); assert.equal(pipWindow.closed, true);
  assert.equal(await m.pipFloat({ float: { root }, host: body, win: {} }).open(), false, 'no such window in this browser: no, not an error');
  const refuse = { documentPictureInPicture: { requestWindow: async () => { throw new Error('needs a click'); } } };
  assert.equal(await m.pipFloat({ float: { root }, host: body, win: refuse }).open(), false, 'a refusal is just no');
  // Wiring: the key, the media-session action and the tab switch.
  const handlers = {}, listeners = {}, key = { remove() { key.gone = true; }, addEventListener: (n, f) => { key.click = f; } };
  const row = { appended: [], append(n) { this.appended.push(n); } };
  const dom = { body, visibilityState: 'visible', createElement: () => key, addEventListener: (n, f) => { listeners[n] = f; }, removeEventListener: n => { delete listeners[n]; } };
  const w = { ...win, navigator: { mediaSession: { setActionHandler: (n, f) => { handlers[n] = f; } } } };
  const off = await m.mountBrowserFloat({ float: { root, row }, win: w, doc: dom });
  assert.equal(row.appended[0], key); assert.equal(key.title, 'Keep the call on top'); assert.equal(typeof handlers.enterpictureinpicture, 'function');
  dom.visibilityState = 'hidden'; listeners.visibilitychange(); await new Promise(r => setImmediate(r)); assert.equal(root.parentNode, pipWindow, 'switching browser tabs puts the call on top');
  off(); assert.equal(key.gone, true); assert.equal(handlers.enterpictureinpicture, null); assert.equal(listeners.visibilitychange, undefined);
  const none = await m.mountBrowserFloat({ float: { root, row }, win: {}, doc: dom }); none(); // a browser without the window: nothing offered
  const offFeature = await m.mountBrowserFloat({ float: { root, row }, win: w, doc: dom, feature: async () => false }); offFeature();
  const chat = fs.readFileSync('static/js/chatCall.js', 'utf8'); assert.match(chat, /mountBrowserFloat\(\{ float: mine \}\)/);
  assert.match(fs.readFileSync('static/js/app.js', 'utf8'), /startTabTitle\(\)/);
  console.log('call browser float: ok');
})().catch(e => { console.error(e); process.exit(1); });
