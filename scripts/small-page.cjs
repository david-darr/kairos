// A small page of plain objects for Node tests that run the real modules of static/js without a browser: the parts of the DOM
// those modules touch, fields that keep what is typed, focus, bubbling clicks and keys, and a faked server.
//   const page = require('./small-page.cjs');   page.serve(answers)   const host = page.host();   page.type(field, 'text')
// Selectors: a tag, #id, .class and [attr="value"], with descendants and commas; ":not(" and other colons never match.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
// STATIC_JS=<folder> runs the same cases on another copy of static/js (a commit before a repair).
const js = file => pathToFileURL(path.join(process.env.STATIC_JS || path.join(__dirname, '..', 'static', 'js'), file)).href;

const camel = name => name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
class Listens {
  constructor() { this.on = {}; }
  addEventListener(type, fn, options = {}) {
    const entry = { fn, once: options === Object(options) && options.once };
    (this.on[type] ||= []).push(entry);
    options?.signal?.addEventListener('abort', () => { this.on[type] = this.on[type].filter(e => e !== entry); });
  }
  removeEventListener(type, fn) { this.on[type] = (this.on[type] || []).filter(e => e.fn !== fn); }
  hear(event) {
    const said = [];
    for (const entry of [...(this.on[event.type] || [])]) {
      if (entry.once) this.removeEventListener(event.type, entry.fn);
      event.currentTarget = this;
      said.push(entry.fn(event));
      if (event.cut) break;
    }
    return said;
  }
}
const eventOf = (type, extra = {}) => ({ type, isTrusted: true, detail: 1, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
  stopImmediatePropagation() { this.stopped = true; this.cut = true; }, ...extra });

class Node_ extends Listens {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase(); this.kids = []; this.dataset = {}; this.attrs = {}; this.className = ''; this.words = ''; this.parentElement = null; this.scrollTop = 0;
    this.style = { setProperty() {}, removeProperty() {} };
    const list = () => this.className.split(/\s+/).filter(Boolean), keep = names => { this.className = [...new Set(names)].join(' '); };
    this.classList = { add: (...n) => keep([...list(), ...n]), remove: (...n) => keep(list().filter(x => !n.includes(x))), contains: n => list().includes(n),
      toggle: (n, on = !list().includes(n)) => { keep(on ? [...list(), n] : list().filter(x => x !== n)); return on; } };
  }
  get children() { return this.kids.filter(k => k instanceof Node_); }
  get childNodes() { return this.kids; }
  get childElementCount() { return this.children.length; }
  get parentNode() { return this.parentElement; }
  get firstChild() { return this.kids[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children.at(-1) || null; }
  get isConnected() { let at = this; while (at.parentElement) at = at.parentElement; return at === documentElement; }
  set textContent(value) { this.words = String(value ?? ''); this.kids = []; }
  get textContent() { return this.words + this.kids.map(k => k.textContent ?? String(k)).join(''); }
  set innerHTML(value) { this.markup = value; this.words = ''; this.kids = []; }
  get innerHTML() { return this.markup || ''; }
  // Fields: the value typed, apart from the value the page wrote. A select reads its options.
  get defaultValue() { return this.written ?? (this.tagName === 'TEXTAREA' ? this.words : this.attrs.value ?? ''); }
  set defaultValue(value) { this.written = String(value); }
  get value() { if (this.typed !== undefined) return this.typed; if (this.tagName === 'SELECT') { const options = this.querySelectorAll('option'); return (options.find(o => 'selected' in o.attrs) || options[0])?.value ?? ''; } return this.defaultValue; }
  set value(text) { this.typed = String(text ?? ''); }
  get options() { return this.querySelectorAll('option'); }
  get disabled() { return 'disabled' in this.attrs; }
  set disabled(on) { this.toggleAttribute('disabled', !!on); }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(on) { this.toggleAttribute('hidden', !!on); }
  get tabIndex() { return Number(this.attrs.tabindex ?? 0); }
  set tabIndex(n) { this.attrs.tabindex = String(n); }
  get title() { return this.attrs.title || ''; }
  set title(text) { this.attrs.title = String(text); }
  checkValidity() {
    if (this.attrs.type !== 'number' || this.value === '') return true;
    const n = Number(this.value);
    return Number.isFinite(n) && !(n < Number(this.attrs.min ?? -Infinity)) && !(n > Number(this.attrs.max ?? Infinity));
  }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  take(nodes) { return nodes.filter(n => n !== undefined).map(n => (n instanceof Node_ || n?.text_ ? n : { text_: true, textContent: String(n) })).map(n => { if (n instanceof Node_) { n.remove(); n.parentElement = this; } return n; }); }
  append(...nodes) { this.kids.push(...this.take(nodes)); for (const n of nodes) if (n?.tagName === 'LINK') setTimeout(() => { n.onload?.(); n.dispatchEvent(eventOf('load')); }, 0); }   // a stylesheet always loads
  insertAdjacentHTML(where, markup) { this.markup = (this.markup || '') + markup; }
  prepend(...nodes) { this.kids.unshift(...this.take(nodes)); }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, before) { const [one] = this.take([node]), at = this.kids.indexOf(before); this.kids.splice(at < 0 ? this.kids.length : at, 0, one); return node; }
  after(...nodes) { const p = this.parentElement; if (p) p.kids.splice(p.kids.indexOf(this) + 1, 0, ...p.take(nodes)); }
  before(...nodes) { const p = this.parentElement; if (p) p.kids.splice(p.kids.indexOf(this), 0, ...p.take(nodes)); }
  replaceChildren(...nodes) { for (const k of this.children) k.gone(); this.words = ''; this.kids = []; this.append(...nodes); }
  replaceWith(...nodes) { const p = this.parentElement; if (!p) return; const at = p.kids.indexOf(this); this.gone(); p.kids.splice(at, 1, ...p.take(nodes)); }
  remove() { const p = this.parentElement; if (p) { p.kids = p.kids.filter(k => k !== this); this.gone(); } }
  // Out of the page, and the focus with it, as in a browser.
  gone() { this.parentElement = null; if (document.activeElement && this.all().includes(document.activeElement)) document.activeElement = body; }
  contains(node) { return this.all().includes(node); }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'class') this.className = String(value); if (name === 'id') this.id = String(value); if (name.startsWith('data-')) this.dataset[camel(name)] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  toggleAttribute(name, on) { if (on) this.attrs[name] = ''; else delete this.attrs[name]; }
  dispatchEvent(event) {
    event.target ||= this;
    const said = [];
    for (let at = this; at && !event.stopped; at = at.parentElement) { said.push(...at.hear(event)); if (event.bubbles === false) break; }
    this.said = said;
    return !event.defaultPrevented;
  }
  focus() { if (!this.isConnected || this.disabled) return; document.activeElement = this; }
  blur() { if (document.activeElement === this) document.activeElement = body; }
  scrollIntoView() {} setPointerCapture() {} releasePointerCapture() {} select() {}
  getClientRects() { return this.isConnected ? [{}] : []; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  getContext() { return null; }
  getAnimations() { return []; }
  animate() { return { finished: Promise.resolve(), cancel() {}, addEventListener() {} }; }
  cloneNode() { const copy = new Node_(this.tagName); for (const [k, v] of Object.entries(this.attrs)) copy.setAttribute(k, v); copy.className = this.className; copy.words = this.words; copy.append(...this.kids.map(k => (k instanceof Node_ ? k.cloneNode() : k))); return copy; }
  all() { return [this, ...this.children.flatMap(c => c.all())]; }
  is(part) {
    if (part.replace(/\[[^\]]*\]/g, '').includes(':')) return false;
    const tag = part.match(/^[a-z][\w-]*/i)?.[0], id = part.match(/#([\w-]+)/)?.[1];
    return (!tag || this.tagName === tag.toUpperCase()) && (!id || this.id === id) && [...part.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].every(m => this.classList.contains(m[1]))
      && [...part.matchAll(/\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)].every(m => { const v = m[1].startsWith('data-') ? this.dataset[camel(m[1])] : this.attrs[m[1]]; return v !== undefined && (m[2] === undefined || String(v) === m[2]); });
  }
  matches(selector) { return selector.split(',').some(one => { const parts = one.trim().replace(/\[[^\]]*\]/g, a => a.replace(/ /g, '\u0001')).split(/\s+/).map(p => p.replace(/\u0001/g, ' ')); if (!this.is(parts.pop())) return false; let up = this.parentElement;
    while (parts.length) { while (up && !up.is(parts.at(-1))) up = up.parentElement; if (!up) return false; parts.pop(); up = up.parentElement; } return true; }); }
  closest(selector) { let at = this; while (at && !at.matches(selector)) at = at.parentElement; return at; }
  querySelectorAll(selector) { return this.all().slice(1).filter(n => n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const documentElement = new Node_('html'), body = new Node_('body'), head = new Node_('head');
documentElement.append(head, body);
Object.assign(globalThis, { Node: Node_, HTMLElement: Node_, Element: Node_, HTMLButtonElement: class {}, HTMLInputElement: class {},
  customElements: { get: () => true, define() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} },
  IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} }, requestAnimationFrame: fn => setTimeout(() => fn(Date.now()), 0), cancelAnimationFrame: clearTimeout,
  getComputedStyle: () => ({ getPropertyValue: () => '' }), CSS: { escape: String }, CustomEvent: class { constructor(type, options = {}) { Object.assign(this, eventOf(type), { detail: options.detail }); } } });
globalThis.document = Object.assign(new Listens(), { createElement: tag => new Node_(tag), createElementNS: (n, tag) => new Node_(tag), createTextNode: text => ({ text_: true, textContent: String(text) }),
  createDocumentFragment: () => new Node_('fragment'), documentElement, body, head, activeElement: body, hidden: false, visibilityState: 'visible',
  dispatchEvent(event) { event.target ||= document; this.hear(event); return true; }, contains: node => documentElement.contains(node),
  querySelector: s => documentElement.querySelector(s), querySelectorAll: s => documentElement.querySelectorAll(s), getElementById: id => documentElement.all().find(n => n.id === id) || null });
globalThis.window = globalThis;
globalThis.innerWidth = 1400; globalThis.innerHeight = 900;
const pageListens = new Listens();
globalThis.addEventListener = (...a) => pageListens.addEventListener(...a);
globalThis.removeEventListener = (...a) => pageListens.removeEventListener(...a);
globalThis.location ||= { origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' };
globalThis.history ||= { length: 1, back() {}, state: null };

const settle = async (rounds = 14) => { for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 1)); };
const gone = () => { throw new TypeError('Failed to fetch'); };
// answers(path, method, body) gives what the server says: a value, an Error('409: words') for a refusal, or it throws gone() for no connection.
// Every write is kept in `sent`: { method, path, body } with the body as it went over the wire.
const sent = [];
function serve(answers) {
  sent.length = 0;
  globalThis.fetch = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase(), route = String(url);
    let wire = options.body;
    if (typeof wire === 'string') { try { wire = JSON.parse(wire); } catch { /* kept as it is */ } } else if (wire !== undefined) wire = String(wire);
    if (method !== 'GET') sent.push({ method, path: route, body: wire });
    const said = await answers(route, method, wire);
    const refusal = said instanceof Error ? /^(\d{3}): ([\s\S]*)$/.exec(said.message) : null;
    if (said instanceof Error && !refusal) throw said;
    const status = refusal ? Number(refusal[1]) : 200;
    return { ok: !refusal, status, statusText: refusal?.[2] || 'OK', headers: { get: name => (/content-type/i.test(name) ? 'application/json' : null) },
      json: async () => (refusal ? { detail: refusal[2] } : structuredClone(said ?? null)), text: async () => JSON.stringify(said ?? null) };
  };
}
const host = () => { const node = new Node_('div'); body.append(node); return node; };
// What a person does: type into a field, press a button (a disabled one does nothing), press a key.
function type(field, text, { change = false } = {}) { field.focus(); field.value = text; field.setSelectionRange(text.length, text.length); field.dispatchEvent(eventOf('input')); if (change) field.dispatchEvent(eventOf('change')); }
function choose(field, value) { field.value = value; field.dispatchEvent(eventOf('change')); }
function press(node) { if (!node) throw new Error('nothing to press'); if (node.disabled) return; node.dispatchEvent(eventOf('click')); return Promise.all(node.said).then(() => {}); }
function key(name, on = document.activeElement || body) { const event = eventOf('keydown', { key: name, target: on }); document.hear(event); if (!event.stopped) on.dispatchEvent(event); return event; }
const button = (node, words) => node.querySelectorAll('button').find(b => b.textContent.trim() === words);
const labelled = (node, label) => node.all().find(n => n.attrs['aria-label'] === label);
// A field on the page by its label.
const field = label => document.body.querySelectorAll('input').concat(document.body.querySelectorAll('textarea'), document.body.querySelectorAll('select')).find(f => f.attrs['aria-label'] === label);
const alerts = node => node.all().filter(n => n.attrs.role === 'alert').map(n => n.textContent);
const later = () => { let done, fail; const promise = new Promise((a, b) => { done = a; fail = b; }); return { promise, done, fail }; };
const load = file => import(js(file));
async function freshly() { (await load('api.js')).clearSharedReads(); }

// Runs the cases one after another, says each that fails, and ends the process with their number as its result.
const cases = [];
const test = (name, run) => cases.push([name, run]);
async function run(title) {
  let bad = 0;
  const only = process.env.ONLY;
  process.on('unhandledRejection', () => {});   // a failed read a module left alone; each case checks what the page says
  for (const [name, fn] of cases) {
    if (only && !name.includes(only)) continue;
    body.replaceChildren(); document.activeElement = body;
    await freshly();
    let timer;
    try { await Promise.race([fn(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('took more than 15 s')), 15000); })]); console.log(`ok   ${name}`); }
    catch (error) { bad += 1; console.log(`FAIL ${name}\n     ${String(error?.stack || error).split('\n').slice(0, 6).join('\n     ')}`); }
    finally { clearTimeout(timer); }
  }
  console.log(bad ? `${title}: ${bad} of ${cases.length} failed` : `${title}: ${cases.length} passed`);
  process.exit(bad ? 1 : 0);
}

module.exports = { Node_, js, load, host, serve, sent, settle, gone, type, choose, press, key, button, labelled, field, alerts, later, freshly, test, run, eventOf };
