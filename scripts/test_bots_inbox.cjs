// The Bots Inbox view (static/js/botsInbox.js) and the notification feed view
// (botsNotifications.js), driven in plain Node over a small stand-in DOM and a
// scripted server. Run: node scripts/test_bots_inbox.cjs
//   - Needs you / News / Done with counts; unread first; search
//   - opening an item marks it read (and nothing else)
//   - a reply needs text; an answer carries the revision the person saw
//   - a refused or stale answer keeps the item open and says why
//   - a question card sends complete answers only
//   - Mark done files it without answering
//   - Escape in the reading view goes back; Open in chat hands over the exact target
//   - the feed: unread count, filters, pinning, mark-all-read, open target
// The real drawer is clicked in scripts/bots-attention-checks.cjs.
// Noon today: the day groups are checked with rows a few minutes and 25 hours old, which near midnight fall on other days.
const RealDate = Date;
const toNoon = new RealDate().setHours(12, 0, 0, 0) - RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + toNoon); }
  static now() { return RealDate.now() + toNoon; }
};

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// -- A stand-in DOM, enough for these views ---------------------------------------
class Node {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this._text = ''; this.value = ''; this.checked = false; this.disabled = false; this.parent = null; this.tabIndex = 0; this.style = {}; }
  get classList() { const node = this; return { add: c => { const set = new Set((node.attrs.class || '').split(/\s+/).filter(Boolean)); set.add(c); node.attrs.class = [...set].join(' '); } }; }
  get className() { return this.attrs.class || ''; } set className(v) { this.attrs.class = v; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set innerHTML(v) { const svg = new Node('svg'); this.children = [svg]; svg.parent = this; this._html = v; }
  get firstElementChild() { return this.children[0]; }
  append(...kids) { for (const kid of kids) { if (kid === null || kid === undefined) continue; if (typeof kid === 'string') { this.children.push(kid); continue; } kid.parent = this; this.children.push(kid); } }
  replaceChildren(...kids) { this.children = []; this._text = ''; this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'disabled') this.disabled = true; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  remove() {}
  focus() { Node.focused = this; document.activeElement = this; }
  contains(other) { return other === this || this.all().includes(other); }
  click() { return this.fire('click'); }
  fire(type, extra = {}) { const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...extra }; for (let n = this; n; n = n.parent) { for (const fn of n.listeners[type] || []) fn(event); } return event; }
  all() { return this.children.flatMap(c => (typeof c === 'string' ? [] : [c, ...c.all()])); }
  has(cls) { return (this.attrs.class || '').split(/\s+/).includes(cls); }
  find(pred) { return this.all().find(pred); }
  filter(pred) { return this.all().filter(pred); }
  querySelector() { return null; }
  querySelectorAll(sel) { return sel === 'input[type=radio]' ? this.all().filter(n => n.tag === 'input' && n.attrs.type === 'radio') : []; }
  get dataset() { return new Proxy({}, { get: (_, k) => this.attrs[`data-${k}`], set: (_, k, v) => { this.attrs[`data-${k}`] = v; return true; } }); }
}
global.document = { createElement: tag => new Node(tag), hidden: false, events: [], dispatchEvent(event) { this.events.push(event.type); }, addEventListener() {}, removeEventListener() {} };
global.matchMedia = () => ({ matches: false });
// The mascot drawing reads its colours from the page; the stand-in answers one fixed colour (the look is checked through data-avatar-spec).
global.getComputedStyle = () => ({ color: 'rgb(10, 20, 30)' });
document.documentElement = new Node('html');
const timers = [];
const realSet = global.setInterval;
global.setInterval = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
global.clearInterval = () => {};
void realSet;

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', file)).href);
const tick = () => new Promise(resolve => setImmediate(resolve));
const passed = [];
const named = async (name, fn) => { await fn(); passed.push(name); };

const row = (id, bucket, extra = {}) => ({
  id, source_id: id, bucket, kind: 'question', status: bucket === 'done' ? 'resolved' : 'open', subject: `Subject ${id}`, snippet: `Snippet ${id}`, body: `Body ${id}`,
  sender: { id: 'a1', name: 'Scout' }, at: Date.now() / 1000 - 120, read: false, done: bucket === 'done', revision: `rev-${id}`, questions: [],
  actions: ['reply', 'close'], target: { tab: 'botsShell', agentId: 'a1', sessionId: 's1', messageId: 'm1' }, ...extra,
});

function makeCtx(rows, args = {}) {
  const calls = [];
  const state = { rows, failNext: null };
  const ctx = {
    args, calls, state, counts: [], opened: [], panels: [], closed: 0,
    get: async url => {
      calls.push(['GET', url]);
      if (url.endsWith('/inbox')) return { rows: state.rows, count: state.rows.filter(r => r.bucket === 'needs-you').length };
      if (url.endsWith('/notifications')) return { rows: state.feed, unread: state.feed.filter(r => !r.read).length };
      throw new Error('404: unknown');
    },
    post: async (url, body) => {
      calls.push(['POST', url, body]);
      if (state.failNext) { const error = state.failNext; state.failNext = null; throw error; }
      return { ok: true };
    },
    setCounts: counts => ctx.counts.push(counts), openTarget: target => { ctx.opened.push(target); return true; }, open: (name, args) => { ctx.panels.push([name, args]); return true; }, close: () => { ctx.closed += 1; },
    errorText: e => String(e.message).replace(/^\d+: /, ''),
  };
  return ctx;
}
const text = node => node.textContent;
const button = (root, label) => root.find(n => n.tag === 'button' && text(n).includes(label));
const posts = ctx => ctx.calls.filter(c => c[0] === 'POST');

(async () => {
  const Inbox = await load('js/botsInbox.js');
  const Feed = await load('js/botsNotifications.js');

  await named('Needs you, News and Done carry counts; the list shows the first bucket, unread first', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you', { read: true }), row('item:2', 'needs-you'), row('item:3', 'news', { kind: 'report', actions: ['reply', 'open'] }), row('item:4', 'done')]);
    const view = await Inbox.mount(root, ctx);
    const tabs = root.filter(n => n.attrs.role === 'radio').map(text);
    assert.deepEqual(tabs, ['Needs you 2', 'All 1', 'Done'], 'Needs you counts what waits; All counts the unread reports');
    assert.deepEqual(root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']), ['item:2', 'item:1'], 'unread first');
    assert.deepEqual(ctx.counts.at(-1), { inbox: 2 });
    root.find(n => n.attrs['data-value'] === 'all').click();
    assert.deepEqual(root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']), ['item:2', 'item:3', 'item:4', 'item:1'], 'All keeps every bucket, unread first');
    root.find(n => n.attrs['data-value'] === 'done').click();
    assert.deepEqual(root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']), ['item:4']);
    view.dispose();
  });

  await named('opening an item reads it and answers nothing', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you')]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click();
    await tick();
    assert.ok(root.find(n => n.has('bots-attn-read')), 'the reading view is open');
    assert.deepEqual(posts(ctx).map(c => c[1]), ['/api/bot-attention/inbox/item%3A1/read']);
    assert.ok(text(root).includes('Body item:1'));
  });

  await named('a reply needs text, then carries the revision the person saw', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you')]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    button(root, 'Send reply').click(); await tick();
    assert.equal(posts(ctx).filter(c => c[1].endsWith('/respond')).length, 0, 'an empty reply sends nothing');
    assert.ok(text(root).includes('Write a reply first.'));
    root.find(n => n.tag === 'textarea').value = 'Tuesday works';
    ctx.state.rows = [row('item:1', 'done', { status: 'resolved', answer: 'Tuesday works' })];
    button(root, 'Send reply').click(); await tick(); await tick();
    const sent = posts(ctx).find(c => c[1].endsWith('/respond'));
    assert.deepEqual(sent[2], { action: 'reply', expected_revision: 'rev-item:1', text: 'Tuesday works' });
    assert.ok(!root.find(n => n.has('bots-attn-read')), 'answered: back to the list');
  });

  await named('a refused answer keeps the item open, says why, and rereads the source', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you')]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    root.find(n => n.tag === 'textarea').value = 'Tuesday';
    ctx.state.failNext = new Error('409: That request is no longer available. Reload and try again.');
    const before = ctx.calls.filter(c => c[0] === 'GET').length;
    button(root, 'Send reply').click(); await tick(); await tick();
    assert.ok(root.find(n => n.has('bots-attn-read')), 'still open');
    assert.ok(text(root).includes('no longer available'));
    assert.equal(button(root, 'Send reply').disabled, false, 'it can be tried again');
    assert.ok(ctx.calls.filter(c => c[0] === 'GET').length > before, 'the inbox was reread');
    assert.equal(root.find(n => n.has('bots-attn-read')).find(n => n.attrs.role === 'alert')?.textContent.includes('no longer available'), true);
  });

  await named('an item that left the inbox is reported, not shown stale', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you')]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    root.find(n => n.tag === 'textarea').value = 'x';
    ctx.state.rows = [];
    ctx.state.failNext = new Error('409: gone');
    button(root, 'Send reply').click(); await tick(); await tick();
    assert.ok(!root.find(n => n.has('bots-attn-read')));
    assert.ok(text(root).includes('no longer in your inbox'));
  });

  await named('a review offers Approve and Request changes; Approve sends the approve action', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('review:c1', 'needs-you', { kind: 'review', actions: ['approve', 'reply', 'open'] })]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    assert.ok(button(root, 'Request changes'));
    button(root, 'Approve').click(); await tick();
    assert.deepEqual(posts(ctx).find(c => c[1].endsWith('/respond'))[2], { action: 'approve', expected_revision: 'rev-review:c1' });
  });

  await named('a permission request offers Allow once and Deny, never Approve', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('permission:p1', 'needs-you', { kind: 'approval', actions: ['allow', 'deny'] })]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    assert.ok(button(root, 'Allow once') && button(root, 'Deny'));
    assert.ok(!button(root, 'Approve') && !button(root, 'Send reply'));
  });

  await named('a question card sends complete answers only', async () => {
    const root = new Node('div');
    const questions = [{ question: 'Which slot?', header: '', multiSelect: false, options: [{ label: 'Tue', description: '' }, { label: 'Wed', description: '' }] }];
    const ctx = makeCtx([row('permission:q1', 'needs-you', { actions: ['respond', 'skip'], questions })]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    button(root, 'Send answers').click(); await tick();
    assert.equal(posts(ctx).filter(c => c[1].endsWith('/respond')).length, 0);
    assert.ok(text(root).includes('Answer every question first.'));
    const radio = root.find(n => n.tag === 'input' && n.attrs.type === 'radio' && n.attrs.value === 'Wed');
    radio.checked = true; radio.fire('change');
    button(root, 'Send answers').click(); await tick();
    assert.deepEqual(posts(ctx).find(c => c[1].endsWith('/respond'))[2], { action: 'respond', expected_revision: 'rev-permission:q1', answers: { 'Which slot?': 'Wed' } });
  });

  await named('a typed answer survives closing the reading view and clears once sent', async () => {
    const store = {};
    global.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
    const questions = [{ question: 'Why?', header: '', multiSelect: false, options: [] }];
    const rows = [row('permission:d1', 'needs-you', { actions: ['respond', 'skip'], questions })];
    const root = new Node('div');
    const ctx = makeCtx(rows);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    const typedBox = () => root.find(n => n.tag === 'input' && n.attrs.type === 'text');
    typedBox().value = 'half typed'; typedBox().fire('input');
    root.find(n => n.attrs['data-action'] === 'back').click(); await tick();
    assert.ok(store['kairos.questionDrafts.v1'].includes('half typed'), 'the draft is in localStorage');
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    assert.equal(typedBox().value, 'half typed', 'reopening restores the draft');
    button(root, 'Send answers').click(); await tick();
    assert.equal(posts(ctx).find(c => c[1].endsWith('/respond'))[2].answers['Why?'], 'half typed');
    assert.equal(store['kairos.questionDrafts.v1'], undefined, 'sending clears the draft');
    // Settled elsewhere: a draft for a question that left the open list is dropped on the next load.
    const root2 = new Node('div');
    const ctx2 = makeCtx(rows);
    const view2 = await Inbox.mount(root2, ctx2);
    root2.find(n => n.has('bots-attn-row')).click(); await tick();
    root2.find(n => n.tag === 'input' && n.attrs.type === 'text').value = 'again'; root2.find(n => n.tag === 'input' && n.attrs.type === 'text').fire('input');
    assert.ok(store['kairos.questionDrafts.v1'].includes('again'));
    ctx2.state.rows = []; await view2.refresh();
    assert.equal(store['kairos.questionDrafts.v1'], undefined, 'a question answered elsewhere drops its draft');
    delete global.localStorage;
  });

  await named('Mark done files it and approves nothing', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('review:c1', 'needs-you', { kind: 'review', actions: ['approve', 'reply', 'open'] })]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    button(root, 'Mark done').click(); await tick(); await tick();
    const urls = posts(ctx).map(c => c[1]);
    assert.ok(urls.some(u => u.endsWith('/done')));
    assert.ok(!urls.some(u => u.endsWith('/respond')), 'Done never answers');
  });

  await named('Escape goes back; Open in chat hands over the exact target', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you')]);
    await Inbox.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    button(root, 'Open in chat').click();
    assert.deepEqual(ctx.opened, [{ tab: 'botsShell', agentId: 'a1', sessionId: 's1', messageId: 'm1' }]);
    const read = root.find(n => n.has('bots-attn-read'));
    const event = read.fire('keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, true, 'the reading view handled Escape, so the drawer stays open');
    assert.ok(!root.find(n => n.has('bots-attn-read')));
  });

  await named('the inbox can be narrowed to one bot', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you'), row('item:2', 'needs-you', { sender: { id: 'a2', name: 'Archivist' } })], { agentId: 'a2' });
    await Inbox.mount(root, ctx);
    assert.deepEqual(root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']), ['item:2']);
  });

  const report = (id, extra = {}) => row(id, 'news', { kind: 'report', actions: ['reply', 'open'], ...extra });

  await named('opening a report reads it and files it done: no reply box, no Mark done, Home told to look again', async () => {
    const root = new Node('div');
    document.events.length = 0;
    const ctx = makeCtx([report('item:r1')]);
    await Inbox.mount(root, ctx);
    root.find(n => n.attrs['data-value'] === 'all').click();
    root.find(n => n.has('bots-attn-row')).click(); await tick(); await tick();
    assert.ok(root.find(n => n.has('bots-attn-read')), 'the reading view is open');
    assert.deepEqual(posts(ctx).map(c => c[1]), ['/api/bot-attention/inbox/item%3Ar1/done'], 'done files and reads; the report is not left half-filed');
    const shown = label => root.find(n => n.tag === 'button' && text(n).includes(label) && n.attrs.hidden === undefined);
    assert.ok(!root.find(n => n.tag === 'textarea') && !shown('Mark done') && !shown('Send reply'), 'a report is read, not answered');
    assert.ok(button(root, 'Open in chat'));
    assert.ok(document.events.includes('jarvis:agents-changed'), 'Home and the sidebar re-read the inbox');
  });

  await named('Review names the report: the Inbox opens that row on News and files it', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:q', 'needs-you'), report('item:r1'), report('item:r2', { subject: 'The other report' })], { agentId: 'a1', sourceId: 'item:r2' });
    await Inbox.mount(root, ctx);
    const reading = root.find(n => n.has('bots-attn-read'));
    assert.equal(reading.attrs['data-id'], 'item:r2', 'the clicked report, not the first row');
    assert.ok(text(root).includes('The other report'));
    assert.deepEqual(posts(ctx).map(c => c[1]), ['/api/bot-attention/inbox/item%3Ar2/done']);
    root.find(n => n.attrs['data-action'] === 'back').click();
    assert.deepEqual(root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']), ['item:q', 'item:r1', 'item:r2'], 'back lands on All, where news lives: the other report is listed, and the filed one sits last as read');
    assert.equal(Node.focused?.attrs['data-id'], 'item:r2', 'back returns focus to the row that was open');
  });

  await named('a report that changed under the reader is not filed: the 409 reloads it and the newer text is filed', async () => {
    const root = new Node('div');
    const ctx = makeCtx([report('item:r1', { body: 'Run one', revision: 'rev-1' })], { agentId: 'a1', sourceId: 'item:r1' });
    const realPost = ctx.post;
    ctx.post = async (url, body) => {
      if (url.endsWith('/done') && body.expected_revision === 'rev-1') {
        ctx.calls.push(['POST', url, body]);
        ctx.state.rows = [report('item:r1', { body: 'Run two', revision: 'rev-2', runs: 2 })];   // the routine ran again
        throw new Error('409: That report changed while you were reading it. Reload to see the newer one.');
      }
      return realPost(url, body);
    };
    await Inbox.mount(root, ctx);
    assert.deepEqual(posts(ctx).map(c => c[2].expected_revision), ['rev-1', 'rev-2'], 'it filed only the revision it had shown');
    assert.ok(text(root).includes('Run two') && !text(root).includes('Run one'), 'and the person is reading the newer text');
  });

  await named('a named item that is gone says so instead of opening something else', async () => {
    const root = new Node('div');
    const ctx = makeCtx([report('item:r1')], { agentId: 'a1', sourceId: 'item:missing' });
    await Inbox.mount(root, ctx);
    assert.ok(!root.find(n => n.has('bots-attn-read')));
    assert.ok(text(root).includes('no longer in your inbox'));
    assert.equal(posts(ctx).length, 0);
  });

  await named('a repeated routine shows how many runs its one report covers', async () => {
    const root = new Node('div');
    const ctx = makeCtx([report('item:r1', { runs: 4 })]);
    await Inbox.mount(root, ctx);
    root.find(n => n.attrs['data-value'] === 'all').click();
    assert.ok(text(root).includes('4 runs'));
  });

  // -- the 2026-11-24 redesign: faces, names, kinds, filters, groups, the detail view ------------------
  const botsList = [{ id: 'a1', name: 'Scout', color: 'd9b260' }, { id: 'a2', name: 'Archivist', color: 'b9d2e3' }, { id: 'kip', name: 'Kip', builtin: 'front_desk' }];
  const withBots = ctx => { const get = ctx.get; ctx.get = async url => (url === '/api/agents' ? botsList : get(url)); return ctx; };
  const mixed = () => [
    row('item:1', 'needs-you', { kind: 'question' }),
    row('item:2', 'needs-you', { kind: 'approval', sender: { id: 'a2', name: 'Archivist' }, actions: ['allow', 'deny'], at: Date.now() / 1000 - 300 }),
    row('item:3', 'needs-you', { kind: 'review', sender: { id: 'kip', name: 'Kip' }, actions: ['approve', 'reply', 'open'], at: Date.now() / 1000 - 400 }),
    row('item:4', 'news', { kind: 'report', actions: ['reply', 'open'], runs: 2, at: Date.now() / 1000 - 3 * 86400 }),
    row('item:5', 'done', { kind: 'question', read: true, sender: { id: 'a2', name: 'Archivist' }, at: Date.now() / 1000 - 86400 - 3600 }),
  ];
  const rowsOf = root => root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']);
  const rowNode = (root, id) => root.find(n => n.has('bots-attn-row') && n.attrs['data-id'] === id);

  await named('every row shows the sending bot face and name, a kind mark, the subject and a dot', async () => {
    const root = new Node('div');
    await Inbox.mount(root, withBots(makeCtx(mixed())));
    root.find(n => n.attrs['data-value'] === 'all').click();
    for (const [id, name, kind] of [['item:1', 'Scout', 'Question'], ['item:2', 'Archivist', 'Approval'], ['item:3', 'Kip', 'Review'], ['item:4', 'Scout', 'Report']]) {
      const node = rowNode(root, id);
      assert.ok(node.find(n => n.has('bots-attn-face') && n.find(m => m.tag === 'img')), `${id} has a drawn face`);
      assert.equal(node.find(n => n.has('bots-attn-sender')).textContent, name);
      assert.equal(node.find(n => n.has('bots-attn-kind')).textContent, kind);
      assert.equal(node.find(n => n.has('bots-attn-subject')).textContent, `Subject ${id}`);
      assert.ok(node.find(n => n.has('bots-attn-snippet')) && node.find(n => n.has('bots-attn-age')) && node.find(n => n.has('bots-attn-dot')));
    }
    assert.ok(rowNode(root, 'item:1').has('unread'), 'an unread row is marked');
    assert.ok(rowNode(root, 'item:1').has('needs'), 'a row waiting on you is marked');
    assert.ok(!rowNode(root, 'item:5').has('needs'), 'a done row is not');
  });

  await named('the face is the bot look: Kip is the front desk Kip, each bot keeps its own colour', async () => {
    const root = new Node('div');
    await Inbox.mount(root, withBots(makeCtx(mixed())));
    root.find(n => n.attrs['data-value'] === 'all').click();
    const spec = id => JSON.parse(rowNode(root, id).find(n => n.attrs['data-avatarSpec']).attrs['data-avatarSpec']);
    assert.equal(spec('item:3').color, 'ink', 'Kip draws as the front desk');
    assert.notEqual(spec('item:1').color, spec('item:2').color, 'two bots, two looks');
  });

  await named('rows are grouped by day: Today, Yesterday, Earlier', async () => {
    const root = new Node('div');
    await Inbox.mount(root, withBots(makeCtx(mixed())));
    root.find(n => n.attrs['data-value'] === 'all').click();
    assert.deepEqual(root.filter(n => n.has('bots-attn-day-label')).map(text), ['Today', 'Yesterday', 'Earlier']);
    assert.deepEqual(rowsOf(root), ['item:1', 'item:2', 'item:3', 'item:5', 'item:4']);
  });

  await named('the list narrows by bot (a row of faces), by kind, and clears', async () => {
    const root = new Node('div');
    await Inbox.mount(root, withBots(makeCtx(mixed())));
    root.find(n => n.attrs['data-value'] === 'all').click();
    const faces = root.filter(n => n.has('bots-attn-bot'));
    assert.deepEqual(faces.map(n => n.attrs['aria-label'] || n.textContent), ['Every bot', 'Scout', 'Archivist', 'Kip']);
    const pick = name => root.find(n => n.has('bots-attn-bot') && n.attrs['aria-label'] === name);
    const archivist = pick('Archivist');
    archivist.focus(); archivist.click();
    assert.deepEqual(rowsOf(root), ['item:2', 'item:5']);
    assert.equal(pick('Archivist').attrs['aria-pressed'], 'true');
    assert.ok(root.all().includes(archivist) && Node.focused === archivist, 'choosing a bot keeps the same button, and focus on it');
    pick('Archivist').click();
    assert.equal(rowsOf(root).length, 5, 'choosing the chosen bot again clears it');
    pick('Kip').click();
    assert.deepEqual(rowsOf(root), ['item:3']);
    root.find(n => n.has('bots-attn-bot') && n.has('all')).click();
    const kinds = root.find(n => n.has('bots-attn-kinds'));
    assert.deepEqual(kinds.children.map(text), ['All kinds', 'Question', 'Approval', 'Review', 'Report']);
    kinds.value = 'question'; kinds.fire('change');
    assert.deepEqual(rowsOf(root), ['item:1', 'item:5']);
    pick('Archivist').click();
    assert.deepEqual(rowsOf(root), ['item:5'], 'bot and kind together');
  });

  await named('an empty list says what is empty; a filter with no match offers Clear filters', async () => {
    const root = new Node('div');
    await Inbox.mount(root, withBots(makeCtx([row('item:9', 'done', { read: true })])));
    assert.ok(text(root).includes('You are all caught up') && text(root).includes('Nothing is waiting on you.'));
    root.find(n => n.attrs['data-value'] === 'all').click();
    const search = root.find(n => n.attrs.type === 'search');
    search.value = 'zzz'; search.fire('input');
    assert.ok(text(root).includes('Nothing matches'));
    root.find(n => n.attrs['data-action'] === 'clear-filters').click();
    assert.deepEqual(rowsOf(root), ['item:9']);
    assert.equal(search.value, '');
  });

  await named('a plain question has a gold Send reply; with an Approve beside it the reply is not gold', async () => {
    const root = new Node('div');
    await Inbox.mount(root, makeCtx([row('item:1', 'needs-you'), row('review:1', 'needs-you', { kind: 'review', actions: ['approve', 'reply', 'open'] })]));
    rowNode(root, 'item:1').click(); await tick();
    assert.ok(button(root, 'Send reply').has('primary'), 'the reply is the primary on a question');
    root.find(n => n.attrs['data-action'] === 'back').click();
    rowNode(root, 'review:1').click(); await tick();
    assert.ok(button(root, 'Approve').has('primary') && !button(root, 'Request changes').has('primary'), 'one gold button');
  });

  await named('the All tab counts unread reports (the server count wins); filing one lowers it; the bot list is read once', async () => {
    const root = new Node('div');
    const ctx = withBots(makeCtx([row('item:q', 'needs-you'), report('item:r1'), report('item:r2')]));
    const get = ctx.get; let agentReads = 0;
    ctx.get = async url => { if (url === '/api/agents') agentReads += 1; const out = await get(url); return url.endsWith('/inbox') ? { ...out, unread_reports: 5 } : out; };
    const view = await Inbox.mount(root, ctx);
    const tabs = () => root.filter(n => n.attrs.role === 'radio').map(text);
    assert.deepEqual(tabs(), ['Needs you 1', 'All 5', 'Done']);
    await view.refresh(); await view.refresh();
    assert.equal(agentReads, 1, 'polling does not refetch the bots');
    root.find(n => n.attrs['data-value'] === 'all').click();
    rowNode(root, 'item:r1').click(); await tick(); await tick();
    root.find(n => n.attrs['data-action'] === 'back').click();
    assert.equal(tabs()[1], 'All 4', 'opening a report files it, so one fewer is unread');
  });

  await named('Clear filters and an emptied list leave focus on the chosen tab, not the page', async () => {
    const root = new Node('div');
    await Inbox.mount(root, withBots(makeCtx([row('item:9', 'done', { read: true })])));
    root.find(n => n.attrs['data-value'] === 'all').click();
    const search = root.find(n => n.attrs.type === 'search');
    search.value = 'zzz'; search.fire('input');
    root.find(n => n.attrs['data-action'] === 'clear-filters').click();
    assert.equal(Node.focused?.attrs['data-value'], 'all', 'focus is on the checked tab');
  });

  await named('a bot the list lacks is drawn without writing a record into the mascot registry', async () => {
    const root = new Node('div');
    const ctx = makeCtx([row('item:1', 'needs-you', { sender: { id: 'ghost', name: 'Ghost' } })]);
    await Inbox.mount(root, ctx);
    const face = rowNode(root, 'item:1').find(n => n.has('bots-attn-face'));
    assert.ok(face.find(n => n.tag === 'img') && face.find(n => n.attrs['data-avatarSpec']), 'it still has a seeded face');
  });

  await named('opening shows the bot face, name, kind and time with the body, and Back keeps focus on the row', async () => {
    const root = new Node('div');
    const ctx = withBots(makeCtx(mixed()));
    await Inbox.mount(root, ctx);
    rowNode(root, 'item:2').click(); await tick();
    const reading = root.find(n => n.has('bots-attn-read'));
    assert.equal(reading.find(n => n.has('bots-attn-read-name')).textContent, 'Archivist');
    assert.ok(reading.find(n => n.has('bots-attn-face') && n.find(m => m.tag === 'img')), 'the detail shows the face');
    assert.equal(reading.find(n => n.has('bots-attn-kind')).textContent, 'Approval');
    assert.ok(reading.find(n => n.has('bots-attn-age')).textContent.length > 0, 'and a time');
    assert.ok(reading.find(n => n.has('bots-attn-body-card')).textContent.includes('Body item:2'), 'the body is a readable card');
    assert.ok(button(root, 'Allow once').has('primary') && button(root, 'Deny').has('danger') && !button(root, 'Deny').has('primary'), 'gold for the primary only');
    root.find(n => n.attrs['data-action'] === 'back').click();
    assert.deepEqual(rowsOf(root), ['item:1', 'item:3', 'item:2'], 'the one just read drops below the unread');
    assert.equal(Node.focused?.attrs['data-id'], 'item:2', 'focus is back on the row that was open');
  });

  // -- the feed ---------------------------------------------------------------------
  const note = (id, extra = {}) => ({ id, kind: 'question', agent_id: 'a1', title: `Alert ${id}`, body: '', at: Date.now() / 1000, read: false, pinned: false,
    target: { tab: 'botsShell', agentId: 'a1', sessionId: 's1', messageId: 'm' + id }, ...extra });

  await named('the feed shows the unread count, filters, and marks all read', async () => {
    const root = new Node('div');
    const ctx = makeCtx([]);
    ctx.state.feed = [note('n1'), note('n2', { read: true }), note('n3', { kind: 'turn-failed' })];
    await Feed.mount(root, ctx);
    assert.ok(text(root).includes('2 unread'));
    root.find(n => n.attrs['data-value'] === 'problems').click();
    assert.deepEqual(root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']), ['n3']);
    root.find(n => n.attrs['data-value'] === 'all').click();
    button(root, 'Mark all read').click(); await tick();
    assert.ok(text(root).includes('All caught up'));
    assert.deepEqual(posts(ctx).map(c => c[1]), ['/api/bot-attention/notifications/read-all']);
    assert.deepEqual(ctx.counts.at(-1), { notifications: 0 });
  });

  await named('an alert opens its exact conversation and message, and reads itself', async () => {
    const root = new Node('div');
    const ctx = makeCtx([]);
    ctx.state.feed = [note('n7')];
    await Feed.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    assert.deepEqual(ctx.opened, [{ tab: 'botsShell', agentId: 'a1', sessionId: 's1', messageId: 'mn7' }]);
    assert.deepEqual(posts(ctx).map(c => c[1]), ['/api/bot-attention/notifications/n7/read']);
  });

  await named('a reports notification opens that report in the Inbox, not a chat', async () => {
    const root = new Node('div');
    const ctx = makeCtx([]);
    ctx.state.feed = [note('n8', { kind: 'done', inbox_id: 'item:r8' })];
    await Feed.mount(root, ctx);
    root.find(n => n.has('bots-attn-row')).click(); await tick();
    assert.deepEqual(ctx.panels, [['inbox', { agentId: 'a1', sourceId: 'item:r8' }]]);
    assert.deepEqual(ctx.opened, [], 'no conversation is opened');
  });

  await named('a report that says something failed opens too, a real problem opens its conversation', async () => {
    const root = new Node('div');
    const ctx = makeCtx([]);
    ctx.state.feed = [note('n9', { kind: 'incident', inbox_id: 'item:r9' }), note('n10', { kind: 'incident', inbox_id: 'incident:i1' })];
    await Feed.mount(root, ctx);
    const rows = root.filter(n => n.has('bots-attn-row'));
    rows.find(n => n.attrs['data-id'] === 'n9').click(); await tick();
    assert.deepEqual(ctx.panels, [['inbox', { agentId: 'a1', sourceId: 'item:r9' }]]);
    assert.deepEqual(ctx.opened, [], 'the report opens, not a conversation');
    rows.find(n => n.attrs['data-id'] === 'n10').click(); await tick();
    assert.equal(ctx.panels.length, 1);
    assert.deepEqual(ctx.opened.map(t => t.messageId), ['mn10']);
  });

  await named('pinning moves an alert to the top and a failed pin rolls back', async () => {
    const root = new Node('div');
    const ctx = makeCtx([]);
    ctx.state.feed = [note('n1', { at: 300 }), note('n2', { at: 200 }), note('n3', { at: 100 })];
    await Feed.mount(root, ctx);
    const order = () => root.filter(n => n.has('bots-attn-row')).map(n => n.attrs['data-id']);
    assert.deepEqual(order(), ['n1', 'n2', 'n3']);
    root.filter(n => n.has('bots-attn-pin'))[2].click(); await tick();
    assert.deepEqual(order(), ['n3', 'n1', 'n2']);
    assert.deepEqual(posts(ctx).at(-1).slice(1), ['/api/bot-attention/notifications/n3/pin', { pinned: true }]);
    ctx.state.failNext = new Error('500: broke');
    root.filter(n => n.has('bots-attn-pin'))[2].click(); await tick(); await tick();
    assert.deepEqual(order(), ['n3', 'n1', 'n2'], 'a failed unpin changes nothing');
    assert.ok(text(root).includes('broke'));
  });

  console.log(`Bots inbox and feed views: ${passed.length} checks passed.`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
