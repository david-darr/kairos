// A small page for Node suites: enough of the DOM for the app's own el()-built screens, and a loader that runs the real
// static/js modules in it with stand-ins for chosen imports. No layout, no CSS: what needs a real page is a ui-smoke area.
// The suite must run with --experimental-vm-modules: call relaunch(__filename) first.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const js = path.resolve(__dirname, '..', '..', 'static', 'js');

function relaunch(file) {
  if (vm.SourceTextModule) return;
  const r = require('node:child_process').spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', file, ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const camel = name => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const kebab = name => name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

class Event {
  constructor(type, init = {}) { this.type = type; Object.assign(this, { bubbles: false, detail: undefined, isTrusted: true, defaultPrevented: false }, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = this.stoppedNow = true; }
}
class Target {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn, options) { const list = this.listeners.get(type) || []; list.push({ fn, once: options?.once, capture: options === true || options?.capture }); this.listeners.set(type, list); options?.signal?.addEventListener('abort', () => this.removeEventListener(type, fn)); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item.fn !== fn)); }
  _fire(event) { for (const item of [...(this.listeners.get(event.type) || [])]) { if (item.once) this.removeEventListener(event.type, item.fn); event.currentTarget = this; (item.fn.handleEvent || item.fn).call(this, event); if (event.stoppedNow) return; } this['on' + event.type]?.(event); }
  dispatchEvent(event) {
    event.target ||= this;
    for (let node = this; node; node = event.bubbles ? node.parentNode || (node === node.ownerDocument?.documentElement ? node.ownerDocument : null) : null) { node._fire(event); if (event.stopped) break; }
    return !event.defaultPrevented;
  }
}

function matches(node, selector) {
  // Quoted attribute values may hold spaces and commas: they are set aside while the selector is split.
  const quoted = [], plain = selector.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => `"${quoted.push(a ?? b) - 1}"`);
  return plain.split(',').some(part => {
    const steps = part.trim().replace(/\s*>\s*/g, ' >').split(/\s+/);
    const one = (el, simple) => {
      if (!el || el.nodeType !== 1) return false;
      let rest = simple; const not = [];
      rest = rest.replace(/:not\(([^)]*)\)/g, (_, inner) => { not.push(inner); return ''; }).replace(/:scope/g, '');
      if (not.some(inner => matches(el, inner.replace(/"(\d+)"/g, (_, at) => `"${quoted[at]}"`)))) return false;
      const attrs = []; rest = rest.replace(/\[([\w-]+)(?:=(?:"(\d+)"|([^\]]*)))?\]/g, (_, name, at, bare) => { attrs.push([name, at === undefined ? bare : quoted[at]]); return ''; });
      for (const [name, value] of attrs) if (value === undefined ? !el.hasAttribute(name) : el.getAttribute(name) !== value) return false;
      if (/:disabled/.test(rest)) { if (!el.disabled) return false; rest = rest.replace(':disabled', ''); }
      for (const [, mark, name] of rest.matchAll(/([.#])([\w-]+)/g)) if (mark === '.' ? !el.classList.contains(name) : el.id !== name) return false;
      const tag = /^[a-z][\w-]*/i.exec(rest)?.[0];
      return !tag || el.tagName.toLowerCase() === tag.toLowerCase();
    };
    const walk = (el, at) => {
      const direct = steps[at].startsWith('>'), simple = direct ? steps[at].slice(1) : steps[at];
      if (!one(el, simple)) return false;
      if (at === 0) return true;
      if (direct) return walk(el.parentNode, at - 1);
      for (let up = el.parentNode; up; up = up.parentNode) if (walk(up, at - 1)) return true;
      return false;
    };
    return walk(node, steps.length - 1);
  });
}

function makeDom() {
  class Node extends Target {
    constructor(type) { super(); this.nodeType = type; this.parentNode = null; this.childNodes = []; }
    get ownerDocument() { return document; }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get isConnected() { for (let node = this; node; node = node.parentNode) if (node === document.documentElement) return true; return false; }
    contains(other) { for (let node = other; node; node = node?.parentNode) if (node === this) return true; return false; }
    remove() { if (!this.parentNode) return; if (this.contains(document.activeElement) && this.isConnected) document.activeElement = document.body; this.parentNode.childNodes = this.parentNode.childNodes.filter(n => n !== this); this.parentNode = null; }
    get nextSibling() { const list = this.parentNode?.childNodes || []; return list[list.indexOf(this) + 1] || null; }
    get nextElementSibling() { const list = this.parentNode?.children || []; return list[list.indexOf(this) + 1] || null; }
    get previousElementSibling() { const list = this.parentNode?.children || []; return list[list.indexOf(this) - 1] || null; }
  }
  class Text extends Node { constructor(value) { super(3); this.data = String(value); } get textContent() { return this.data; } set textContent(v) { this.data = String(v); } }
  class Element extends Node {
    constructor(tag) {
      super(1); this.tagName = tag.toUpperCase(); this.attrs = new Map(); this.html = '';
      const self = this;
      const own = {};
      this.style = new Proxy(own, { get: (o, k) => k === 'setProperty' ? (n, v) => { o[n] = v; } : k === 'removeProperty' ? n => { delete o[n]; } : k === 'getPropertyValue' ? n => o[n] || '' : o[k] ?? '', set: (o, k, v) => { o[k] = v; return true; } });
      this.dataset = new Proxy({}, { get: (_, k) => self.attrs.get('data-' + kebab(String(k))), set: (_, k, v) => { self.attrs.set('data-' + kebab(k), String(v)); return true; },
        deleteProperty: (_, k) => { self.attrs.delete('data-' + kebab(k)); return true; }, has: (_, k) => self.attrs.has('data-' + kebab(String(k))) });
      this.classList = { _set: () => new Set((self.attrs.get('class') || '').split(/\s+/).filter(Boolean)), _put(set) { self.attrs.set('class', [...set].join(' ')); },
        contains(n) { return this._set().has(n); }, add(...n) { const s = this._set(); n.forEach(x => s.add(x)); this._put(s); }, remove(...n) { const s = this._set(); n.forEach(x => s.delete(x)); this._put(s); },
        toggle(n, on = !this.contains(n)) { on ? this.add(n) : this.remove(n); return on; } };
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(this.tagName)) this.value = '';
    }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] || null; } get lastElementChild() { return this.children.at(-1) || null; }
    get firstChild() { return this.childNodes[0] || null; }
    get className() { return this.attrs.get('class') || ''; } set className(v) { this.attrs.set('class', String(v)); }
    get id() { return this.attrs.get('id') || ''; } set id(v) { this.attrs.set('id', String(v)); }
    get hidden() { return this.attrs.has('hidden'); } set hidden(v) { v ? this.attrs.set('hidden', '') : this.attrs.delete('hidden'); }
    get disabled() { return this.attrs.has('disabled'); } set disabled(v) { v ? this.attrs.set('disabled', '') : this.attrs.delete('disabled'); }
    get title() { return this.attrs.get('title') || ''; } set title(v) { this.attrs.set('title', String(v)); }
    get tabIndex() { return Number(this.attrs.get('tabindex') ?? 0); } set tabIndex(v) { this.attrs.set('tabindex', String(v)); }
    get textContent() { return this.childNodes.map(n => n.textContent).join(''); }
    set textContent(v) { for (const n of [...this.childNodes]) n.remove(); if (v !== '' && v != null) this.append(String(v)); this.html = ''; }
    get innerHTML() { return this.html; } set innerHTML(v) { this.textContent = ''; this.html = String(v); }
    get offsetWidth() { return 0; } get offsetHeight() { return 0; } get clientWidth() { return 0; } get clientHeight() { return 0; } get scrollHeight() { return 0; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'value') this.value = String(v); } getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); } removeAttribute(k) { this.attrs.delete(k); }
    toggleAttribute(k, on = !this.attrs.has(k)) { on ? this.attrs.set(k, '') : this.attrs.delete(k); return on; }
    _in(nodes) { return nodes.filter(n => n !== null && n !== undefined).map(n => (n instanceof Node ? n : new Text(n))); }
    _place(at, nodes) { for (const n of nodes) { n.remove(); n.parentNode = this; } this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, ...nodes); }
    append(...nodes) { this._place(-1, this._in(nodes).flatMap(n => (n.fragment ? [...n.childNodes] : [n]))); }
    appendChild(n) { this.append(n); return n; } removeChild(n) { n.remove(); return n; }
    prepend(...nodes) { this._place(0, this._in(nodes)); }
    insertBefore(n, ref) { n.remove(); this._place(ref ? this.childNodes.indexOf(ref) : -1, [n]); return n; }
    before(...nodes) { const p = this.parentNode; if (p) for (const n of this._in(nodes)) p.insertBefore(n, this); }
    after(...nodes) { const p = this.parentNode, ref = this.nextSibling; if (p) for (const n of this._in(nodes)) p.insertBefore(n, ref); }
    replaceWith(...nodes) { this.before(...nodes); this.remove(); }
    replaceChildren(...nodes) { const next = this._in(nodes); for (const n of [...this.childNodes]) n.remove(); this.append(...next); this.html = ''; }
    querySelectorAll(selector) { const out = []; const walk = n => { for (const c of n.children) { if (matches(c, selector)) out.push(c); walk(c); } }; walk(this); return out; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    matches(selector) { return matches(this, selector); }
    closest(selector) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (matches(n, selector)) return n; return null; }
    getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
    getAnimations() { return []; } animate() { return { finished: Promise.resolve(), cancel() {} }; }
    getContext() { return new Proxy({}, { get: () => () => ({}) }); }
    focus() { if (!this.isConnected || this.disabled || document.activeElement === this) return; const was = document.activeElement; document.activeElement = this; was?.dispatchEvent?.(new Event('blur')); this.dispatchEvent(new Event('focus')); this.dispatchEvent(new Event('focusin', { bubbles: true })); }
    blur() { if (document.activeElement === this) { document.activeElement = document.body; this.dispatchEvent(new Event('blur')); } }
    click() { if (!this.disabled) this.dispatchEvent(new Event('click', { bubbles: true, detail: 1, clientX: 0, clientY: 0 })); }
    setSelectionRange() {} scrollIntoView() {} scrollTo() {}
    showModal() { this.setAttribute('open', ''); } show() { this.setAttribute('open', ''); } close() { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); }
    showPopover() {} hidePopover() {} getRootNode() { return document; }
  }
  const document = new Target();
  Object.assign(document, { nodeType: 9, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), createTextNode: v => new Text(v),
    createDocumentFragment: () => Object.assign(new Element('fragment'), { fragment: true }), visibilityState: 'visible', hidden: false, hasFocus: () => true });
  document.documentElement = new Element('html'); document.head = new Element('head'); document.body = new Element('body');
  document.documentElement.append(document.head, document.body); document.activeElement = document.body;
  document.getElementById = id => document.documentElement.querySelector('#' + id);
  document.querySelector = s => document.documentElement.querySelector(s); document.querySelectorAll = s => document.documentElement.querySelectorAll(s);
  document.contains = n => document.documentElement.contains(n);
  return { document, Element, Node, Event, CustomEvent: Event, HTMLElement: Element };
}

// A page of its own: `run(file)` loads static/js/<file> with every import real unless `stubs` names it (by file name).
function makePage({ stubs = {}, globals = {} } = {}) {
  const dom = makeDom(), window = new Target(), store = new Map();
  const storage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear(), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
  const context = vm.createContext({ console, URL, URLSearchParams, TextEncoder, TextDecoder, structuredClone, crypto: globalThis.crypto, performance, AbortController, AbortSignal, FormData, Blob,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, requestAnimationFrame: fn => setTimeout(() => fn(performance.now()), 0), cancelAnimationFrame: clearTimeout,
    ...dom, localStorage: storage, sessionStorage: storage, location: { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' }, navigator: { userAgent: 'node', platform: 'Win32', mediaDevices: { addEventListener() {}, removeEventListener() {}, enumerateDevices: async () => [] } },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), getComputedStyle: () => ({ getPropertyValue: () => '' }), innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    CSS: { escape: String, supports: () => false }, ResizeObserver: class { observe() {} disconnect() {} unobserve() {} }, IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} }, MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    customElements: { define() {}, get() {}, whenDefined: async () => {} }, fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), ...globals });
  context.window = context; context.globalThis = context; context.self = context;
  context.addEventListener = (...a) => window.addEventListener(...a); context.removeEventListener = (...a) => window.removeEventListener(...a); context.dispatchEvent = e => window.dispatchEvent(e);
  if (globals.window) Object.assign(context, globals.window);
  const made = new Map();
  const importedNames = (source, from) => {
    const names = new Set();
    for (const [, list, name] of source.matchAll(/(?:import|export)\s*(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) if (path.posix.basename(name) === path.posix.basename(from)) for (const part of list.split(',')) if (part.trim()) names.add(part.trim().split(/\s+as\s+/)[0]);
    return names;
  };
  const sources = [];
  function load(file) {
    if (made.has(file)) return made.get(file);
    const base = path.posix.basename(file), stub = stubs[file] || stubs[base];
    const work = (async () => {
      if (stub) {
        const names = new Set(Object.keys(stub)); for (const source of sources) for (const name of importedNames(source, base)) names.add(name);
        return new vm.SyntheticModule([...names], function () { for (const name of names) this.setExport(name, name in stub ? stub[name] : () => {}); }, { context, identifier: file });
      }
      const source = fs.readFileSync(path.join(js, file), 'utf8'); sources.push(source);
      return new vm.SourceTextModule(source, { context, identifier: file, importModuleDynamically: async name => { const module = await ready(path.posix.join(path.posix.dirname(file), name)); return module; } });
    })();
    made.set(file, work); return work;
  }
  // Every source reachable is read first, so a stand-in exports each name anyone imports from it.
  async function gather(file, seen = new Set()) {
    if (seen.has(file)) return; seen.add(file);
    if (stubs[file] || stubs[path.posix.basename(file)]) return;
    const source = fs.readFileSync(path.join(js, file), 'utf8'); sources.push(source);
    for (const [, name] of source.matchAll(/^\s*(?:import|export)\b[^;'"]*?(?:from\s*)?["'](\.[^"']+)["']/gm)) await gather(path.posix.join(path.posix.dirname(file), name), seen);
  }
  async function ready(file) {
    if (!made.has(file)) await gather(file);
    const module = await load(file);
    if (module.status === 'unlinked') await module.link((name, from) => load(path.posix.join(path.posix.dirname(from.identifier), name)));
    if (module.status === 'linked') await module.evaluate();
    return module;
  }
  return { context, document: dom.document, window, Event, storage, run: async file => (await ready(file)).namespace };
}
const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

module.exports = { relaunch, makeDom, makePage, settle, Event, camel };
