// The Makes pane's live drafts, by behaviour (Makes unit C fix pass, 2026-12-01). Run: node scripts/test_makes_draft.cjs
// (scripts/test_make_drafts.py runs it too). Optional argument, for checking an older copy: <makesDraft.js>
//
// The real static/js/makesDraft.js runs against a small fake page (its imports are swapped for stubs; its own code is not
// touched). The pane hooks are recorded, the live feed's subscribeAll callback is driven by hand.
//   review L4  a draft of an earlier turn ends when a newer turn of the chat starts or ends, even if the viewer missed
//              both the draft's own end packet and its turn's end (a reset snapshot shows only the newer turn)
//              and it does not end while its own turn is still running
//   review L6a the badge takes only a real make type: a model's "constructor" or "toString" is just "Make"
//   plus      packets in order fill the draft as text; a gap stops it growing; done names the stored make; a draft
//             only opens for the chat on screen
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const draftPath = path.resolve(process.argv[2] || path.join(root, 'static/js/makesDraft.js'));

class Node {
  constructor(tag, text) {
    this.tagName = tag; this.children = []; this.parent = null; this.attrs = {}; this.dataset = {}; this.classList = new Set();
    this.listeners = {}; this.data = text; this.isText = text !== undefined; this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0;
    this.classList.add = this.classList.add.bind(this.classList);
  }
  get textContent() { return this.isText ? this.data : this.children.map(c => c.textContent).join(''); }
  set textContent(value) { if (this.isText) this.data = String(value); else this.replaceChildren(new Node('#text', String(value))); }
  get firstChild() { return this.children[0] || null; }
  get childElementCount() { return this.children.filter(c => !c.isText).length; }
  get isConnected() { let node = this; while (node.parent) node = node.parent; return node === globalThis.document.body; }
  appendData(text) { this.data += text; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  append(...nodes) { for (const n of nodes) if (n) { if (n.parent) n.remove(); n.parent = this; this.children.push(n); } }
  replaceChildren(...nodes) { for (const c of this.children) c.parent = null; this.children = []; this.append(...nodes); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; } }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  dispatchEvent(event) { for (const fn of this.listeners[event.type] || []) fn(event); return true; }
}
const body = new Node('body');
globalThis.document = { body, createTextNode: text => new Node('#text', text), addEventListener: (name, fn) => body.addEventListener(name, fn),
  dispatchEvent: event => body.dispatchEvent(event) };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0); globalThis.cancelAnimationFrame = id => clearTimeout(id);
globalThis.CustomEvent = class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };

let feed = null;   // chatStream.subscribeAll's callback
globalThis.__draftStubs = {
  el(tag, attrs = {}, children = []) {
    const node = new Node(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') node.textContent = value;
      else if (key === 'class') String(value).split(/\s+/).forEach(c => node.classList.add(c));
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  },
  api: async url => ({ title: 'Stored title', type: 'document', url }),
  subscribeAll: fn => { feed = fn; return () => {}; },
};
const stubs = {
  './api.js': 'export const el = (...a) => globalThis.__draftStubs.el(...a); export const api = (...a) => globalThis.__draftStubs.api(...a);',
  './chatStream.js': 'export const subscribeAll = fn => globalThis.__draftStubs.subscribeAll(fn);',
  './makesViewer.js': "export const MAKE_BADGES = { app: 'App', document: 'Doc', diagram: 'Diagram', code: 'Code' };",
};
const source = fs.readFileSync(draftPath, 'utf8').replace(/from '(\.\/[A-Za-z]+\.js)';/g, (whole, name) => {
  assert.ok(stubs[name], `a stub for ${name}`);
  return `from 'data:text/javascript,${encodeURIComponent(stubs[name]).replace(/'/g, '%27')}';`;
});

(async () => {
  const module = await import('data:text/javascript,' + encodeURIComponent(source));
  const calls = [];
  const tabs = new Map();
  const hooks = {
    current: () => 'chat1',
    open(sessionId, key, name, badge) {
      const tab = { container: new Node('div'), content: new Node('div'), title: new Node('h2'), badge: new Node('span'), detail: new Node('span'), name };
      tab.container.append(tab.content);
      body.append(tab.container);
      tab.badge.textContent = badge;
      tabs.set(key, tab);
      calls.push(['open', key, name, badge]);
      return tab;
    },
    finish(tab, url) { calls.push(['finish', url]); tab.container.remove(); },
    close(tab) { calls.push(['close']); tab.container.remove(); },
    nameOf: () => '',
  };
  module.installMakesDrafts(hooks);
  const send = packet => document.dispatchEvent(new CustomEvent('kairos:make-draft', { detail: { sessionId: 'chat1', turnId: 't1', ...packet } }));
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));   // one frame: draft text reaches the page once a frame
  const lines = key => tabs.get(key).content.children[0].children.map(line => line.children[1].textContent);

  // Order, text, done.
  send({ callId: 'c1', seq: 1, phase: 'start', tool: 'make_create', meta: { type: 'app', title: 'Tip' } });
  assert.deepEqual(calls.at(-1), ['open', 'c1', 'Tip', 'App']);
  send({ callId: 'c1', seq: 2, phase: 'text', text: '<p>one\ntwo' });
  send({ callId: 'c1', seq: 3, phase: 'text', text: ' and\nthree</p>' });
  await settle();
  assert.deepEqual(lines('c1'), ['<p>one', 'two and', 'three</p>']);
  send({ callId: 'c1', seq: 5, phase: 'text', text: 'after a gap' });
  await settle();
  assert.deepEqual(lines('c1'), ['<p>one', 'two and', 'three</p>'], 'a gap stops the live view growing');
  send({ callId: 'c1', seq: 6, phase: 'done', ok: true, makeId: '0123456789ab' });
  assert.deepEqual(calls.at(-1), ['finish', '/makes/0123456789ab']);
  // Packets that arrive together are written once: one read of the scroll position however many came.
  send({ callId: 'cb', seq: 1, phase: 'start', tool: 'make_create', meta: { type: 'document', title: 'Big' } });
  const box = tabs.get('cb').content; let reads = 0;
  Object.defineProperty(box, 'scrollHeight', { get() { reads++; return 0; } });
  for (let i = 0; i < 300; i++) send({ callId: 'cb', seq: 2 + i, phase: 'text', text: `line ${i}\n` });
  assert.equal(reads, 0, 'no packet reads the page while it arrives');
  await settle();
  assert.equal(reads, 2, '300 packets cost one follow (a read before, a read to move), not 600 reads');
  assert.equal(lines('cb').length, 301);
  assert.equal(lines('cb')[299], 'line 299');
  send({ callId: 'cb', seq: 302, phase: 'dropped' });
  // Another chat's draft never opens here.
  send({ callId: 'c9', seq: 1, phase: 'start', tool: 'make_create', sessionId: 'chat2' });
  assert.equal(tabs.has('c9'), false);

  // review L6a: the badge takes only a real make type.
  for (const [n, type] of ['constructor', 'toString', '__proto__', 'hasOwnProperty'].entries()) {
    send({ callId: `b${n}`, seq: 1, phase: 'start', tool: 'make_create', meta: { type, title: 'X' } });
    assert.deepEqual(calls.at(-1), ['open', `b${n}`, 'X', 'Make'], `type ${type} gives the plain badge`);
    send({ callId: `b${n}`, seq: 2, phase: 'dropped' });
  }

  // review L4: the draft of turn t1 lives while t1 runs, and ends when a newer turn shows, even though its own end was missed.
  send({ callId: 'c2', seq: 1, phase: 'start', tool: 'make_create', meta: { type: 'document', title: 'Notes' } });
  feed('chat1', { turnId: 't1', status: 'processing' });
  assert.equal(tabs.get('c2').container.isConnected, true, 'its own turn still running keeps the draft');
  feed('chat2', { turnId: 'other', status: 'done' });
  assert.equal(tabs.get('c2').container.isConnected, true, "another chat's turn never ends it");
  const before = calls.length;
  feed('chat1', { turnId: 't2', status: 'processing' });
  assert.deepEqual(calls.slice(before), [['close']], 'a newer turn starting ends the earlier draft');
  // And a newer turn that already ended (the viewer saw only its end) ends one too.
  send({ callId: 'c3', seq: 1, phase: 'start', tool: 'make_create', turnId: 't3' });
  feed('chat1', { turnId: 't4', status: 'done' });
  assert.equal(tabs.get('c3').container.isConnected, false, 'a newer, finished turn ends the earlier draft');
  // Its own turn ending still ends it.
  send({ callId: 'c4', seq: 1, phase: 'start', tool: 'make_create', turnId: 't5' });
  feed('chat1', { turnId: 't5', status: 'stopped' });
  assert.equal(tabs.get('c4').container.isConnected, false, 'its own turn ending ends it');

  console.log('PASS: Makes drafts in the pane: order, gaps, done, other chats; only real make types name the badge (L6a); an earlier turn\'s draft ends when a newer turn shows (L4).');
})().catch(error => { console.error(error); process.exit(1); });
