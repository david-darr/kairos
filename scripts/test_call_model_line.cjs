// The model a call talks on, as one small line on the call screens (AR26), only while host feature bot_model_choice is on: the
// server then says `model_line` in the call's view. Off, the screens stay as the boards draw them. The drawn stage (kipCall.js:
// a bot, Kip, a room) is mounted here on a small stand-in for the page; of the older call screen (agentCall.js) its record handler
// runs and the line's place is read. How it looks is for the window checks. Run: node scripts/test_call_model_line.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

class El extends EventTarget {
  constructor(tag) { super(); Object.assign(this, { tag, kids: [], attrs: {}, dataset: {}, hidden: false, disabled: false, value: '', words: '', title: '', parent: null, isConnected: true });
    this.style = { setProperty() {}, removeProperty() {} };
    const has = new Set(); this.classList = { add: (...c) => c.forEach(x => has.add(x)), remove: (...c) => c.forEach(x => has.delete(x)), contains: c => has.has(c), toggle: (c, on = !has.has(c)) => (on ? has.add(c) : has.delete(c), on) }; this.has = has; }
  set className(v) { this.has.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => this.has.add(c)); }
  setAttribute(k, v) { if (k === 'class') this.className = v; this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...kids) { for (const k of kids.flat()) if (k != null) { if (k instanceof El) k.parent = this; this.kids.push(k); } }
  prepend(...kids) { this.append(...kids); }
  appendChild(k) { this.append(k); return k; }
  replaceChildren(...kids) { this.kids = []; this.words = ''; this.append(...kids); }
  insertAdjacentHTML() {}
  remove() { if (this.parent) this.parent.kids = this.parent.kids.filter(k => k !== this); }
  set innerHTML(v) { this.kids = []; }
  set textContent(v) { this.kids = []; this.words = String(v); }
  get textContent() { return this.words + this.kids.map(k => (typeof k === 'string' ? k : k.textContent)).join(''); }
  get children() { return this.kids.filter(k => k instanceof El); }
  get childElementCount() { return this.children.length; }
  get options() { return this.children; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
  find(cls) { for (const k of this.children) { const hit = k.has.has(cls) ? k : k.find(cls); if (hit) return hit; } return null; }
  querySelector(s) { return this.find(s.split(/[ .]/).filter(Boolean).at(-1)); }
  querySelectorAll() { return []; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
}
const page = Object.assign(new EventTarget(), { createElement: t => new El(t), createElementNS: (_n, t) => new El(t), createTextNode: t => String(t), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  documentElement: new El('html'), body: new El('body'), head: new El('head'), hidden: false, visibilityState: 'visible', hasFocus: () => true });
const store = { getItem: () => null, setItem() {}, removeItem() {} };
const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
put('document', page); put('HTMLElement', El); put('Element', El); put('Node', El); put('localStorage', store); put('sessionStorage', store);
put('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
put('location', { protocol: 'http:', hostname: '127.0.0.1', host: '127.0.0.1', origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '', href: 'http://127.0.0.1/' });
put('fetch', async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
put('window', Object.assign(new EventTarget(), { document: page, localStorage: store, sessionStorage: store, matchMedia: globalThis.matchMedia, location: globalThis.location, innerWidth: 1200, innerHeight: 800 }));

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)).href);
const screen = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'agentCall.js'), 'utf8');
const RUNS = { name: 'Opus 5.6', reason: 'Claude is at its limit' }, LINE = 'Opus 5.6 · Claude is at its limit';

(async () => {
  const { mountKipCall, _slot } = await load('kipCall.js');
  const { callModelLine } = await load('callSummaryDetails.js');
  assert.equal(callModelLine({ runs_on: RUNS, model_line: true }), LINE);
  assert.equal(callModelLine({ runs_on: RUNS }), '', 'bot_model_choice off');
  assert.equal(callModelLine({ model_line: true }), '', 'not known');

  // What the engine tells its surface about the call's record: the words, or none.
  const given = /modelLine: ([^\n]*?), sharing:/.exec(screen)?.[1];
  const told = record => new Function('record', 'callModelLine', `return ${given};`)(record, callModelLine);
  for (const members of [null, () => [{ id: 'a', name: 'Ada', face: () => new El('i') }, { id: 'b', name: 'Bo', face: () => new El('i') }]]) {
    const which = members ? 'a room' : 'a bot or Kip', host = new El('div'), id = members ? 'room' : 'bot';
    mountKipCall({ page: host, agentId: id, name: () => 'Pia', face: () => new El('i'), controls: () => null, members });
    const update = record => _slot(id).live.target.surface.update({ active: true, state: 'listening', startedAt: Date.now(), modelLine: told(record) });
    const stage = () => host.find('kcl-stage').children, order = () => stage().map(k => [...k.has][0]);
    update({ runs_on: RUNS, model_line: true });
    const line = host.find('kcl-model');
    assert.equal(line.textContent, LINE, which); assert.equal(line.hidden, false);
    assert.equal(order()[order().indexOf('kcl-status') + 1], 'kcl-model', `${which}: right under the status`);
    assert.equal(host.find('kcl-words').textContent, '', 'never in the conversation');
    update({ runs_on: RUNS });
    assert.equal(line.textContent, ''); assert.equal(line.hidden, true, `${which}: as drawn while the feature is off`);
    update({ runs_on: { name: '<b>x</b>', reason: '' }, model_line: true });
    assert.equal(line.textContent, '<b>x</b>', 'as text');
    update(null); assert.equal(line.hidden, true);
    _slot(id).live.target.surface.update({ active: false });
  }

  // The older call screen: the same words from the same record, in its scene, and nothing to see without them.
  const handler = /^    modelText\.textContent = .*$/m.exec(screen)?.[0];
  const drawn = record => { const modelText = new El('p'); new Function('record', 'modelText', 'callModelLine', handler)(record, modelText, callModelLine); return modelText.textContent; };
  assert.equal(drawn({ runs_on: RUNS, model_line: true }), LINE);
  assert.equal(drawn({ runs_on: RUNS }), '');
  assert.match(screen, /class: 'agent-call-scene' \}, \[[^\n]*status, modelText, /);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'static', 'css', 'agents-messages.css'), 'utf8'), /\.agent-call-model-line:empty[^{]*\{ display: none; \}/);

  // Realtime voice (AR31): the page says so when the call starts, so its record names no model until the provider is ready.
  const { callTransport } = await load('callTransport.js');
  const sent = [];
  put('fetch', async (url, options = {}) => { if (options.method === 'POST' && url === '/api/agent-calls') sent.push(JSON.parse(options.body)); return new Response('{"id":"c1","jobs":[],"ended":true}', { status: 200, headers: { 'content-type': 'application/json' } }); });
  const transport = callTransport({ ensureSession: async () => 's1' }, () => {});
  await transport.start({ id: 'a1' }, 'e1', 'm1', null, true);
  await transport.start({ id: 'a1' }, 'e1', 'm1');
  assert.deepEqual(sent.map(body => body.realtime), [true, undefined]);
  assert.match(screen, /transport\.start\(agent,[^\n]*,ringOpening,isCloud\(\)\);/);
  assert.match(screen, /await live\.start\([^\n]*\n[^\n]*\n\s*transport\.refresh\(\);/, 'the name comes as soon as it is ready');

  // A long name ends in dots, on one line inside the screen's width.
  for (const [file, cls] of [['kip-call.css', 'kcl-model'], ['agents-messages.css', 'agent-call-model-line']]) {
    const css = fs.readFileSync(path.join(__dirname, '..', 'static', 'css', file), 'utf8');
    const rule = [...css.matchAll(new RegExp(`^[^{\\n]*\\.${cls} \\{([^}]*)\\}`, 'gm'))].map(m => m[1]).join(' ');
    for (const part of ['max-width: 100%', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap']) assert.ok(rule.includes(part), `${cls}: ${part}`);
  }
  console.log('PASS call model line: a bot, Kip, a room and the older call screen, with bot_model_choice on and off');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
