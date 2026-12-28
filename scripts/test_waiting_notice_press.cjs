// Pressing a "Needs you" notice (host feature kip_notices): a step that waits for an answer opens in the Bots Inbox, from
// the notch's panel and from Kip's Inbox; a card of Kip's still goes to Kip. Neither press answers anything.
// Run: node scripts/test_waiting_notice_press.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const js = file => pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)).href;

// The few parts of a page these two modules touch.
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.style = {}; this.attrs = {}; this.on = {}; this.className = ''; this.text = '';
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(c => c.textContent ?? String(c)).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  insertBefore(node, before) { const at = this.children.indexOf(before); this.children.splice(at < 0 ? this.children.length : at, 0, node); return node; }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  removeAttribute(name) { delete this.attrs[name]; }
  toggleAttribute() {}
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
  remove() {}
  querySelectorAll() { return []; }
  querySelector() { return null; }
  all() { return [this, ...this.children.flatMap(c => (c.all ? c.all() : []))]; }
  async press() { for (const fn of this.on.click || []) await fn({ isTrusted: true, detail: 1, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }); }
}
globalThis.Node = Node_; globalThis.HTMLElement = Node_;
globalThis.customElements = { get: () => true, define() {} };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.document = { createElement: tag => new Node_(tag), createElementNS: (n, tag) => new Node_(tag), createTextNode: text => ({ textContent: String(text) }),
  documentElement: new Node_('html'), body: new Node_('body'), head: new Node_('head'), addEventListener() {}, dispatchEvent() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null };
globalThis.window = globalThis;
globalThis.addEventListener ||= () => {};
globalThis.location ||= { origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' };

const WAITING = { key: 'step:0f', kind: 'needs', label: 'Needs you', title: 'Send the invoice', detail: 'To the client', unread: true, waiting: true };
const CARD = { key: 'fd-1', kind: 'needs', label: 'Needs you', title: 'Mara is waiting', unread: true };

(async () => {
  const { noticePanel } = await import(js('notchPanels.js'));
  const seen = [];
  const deps = { v2: true, openKip: () => seen.push('kip'), openInbox: id => seen.push(['inbox', id]), dismiss: key => seen.push(['dismiss', key]),
    post: async (url, body) => { seen.push([url, body]); return { ok: true, status: 200 }; } };
  const press = async (notice, label) => {
    seen.length = 0;
    const panel = noticePanel({ key: `notice:${notice.key}`, notice }, deps);
    const button = panel.actions.all().find(n => n.tag === 'button' && n.textContent === label);
    assert.ok(button, `the panel has ${label}: ${panel.actions.textContent}`);
    await button.press(); await new Promise(resolve => setTimeout(resolve, 0));
    return seen;
  };
  const opened = await press(WAITING, 'Open Inbox');
  assert.deepEqual(opened[0], ['inbox', 'step:0f'], 'the waiting step opens in the Inbox');
  assert.ok(!JSON.stringify(opened).includes('respond') && !JSON.stringify(opened).includes('/answer'), 'and is not answered');
  assert.equal((await press(CARD, 'Open Kip'))[0], 'kip', "a card of Kip's still goes to Kip");

  const { drawInbox } = await import(js('kipMore.js'));
  const calls = [], went = [], picked = [];
  const body = new Node_('div');
  drawInbox(body, { api: async (url, options) => { calls.push([url, options?.body]); return { notices: [WAITING, CARD] }; }, navigate: (...a) => went.push(a), onPick: item => picked.push(item.key) });
  await new Promise(resolve => setTimeout(resolve, 0));
  const rows = body.all().filter(n => n.attrs['data-key']);
  assert.deepEqual(rows.map(n => n.attrs['data-key']), ['step:0f', 'fd-1']);
  await rows[0].press();
  assert.deepEqual(went, [['botsInbox', { attentionPanel: 'inbox', attentionArgs: { itemId: 'step:0f' } }]], 'the waiting step opens in the Bots Inbox');
  assert.deepEqual(picked, [], 'it is not looked for in the conversation');
  assert.deepEqual(calls.slice(1), [['/api/front-desk/notices/read', JSON.stringify({ keys: ['step:0f'] })]], 'opening it reads it and nothing else');
  await rows[1].press();
  assert.deepEqual([picked, went.length], [['fd-1'], 1]);
  console.log('PASS: a waiting step opens in the Inbox from the notch and from Kip; a card goes to Kip; no press answers');
})().catch(error => { console.error(error.stack || error.message); process.exit(1); });
