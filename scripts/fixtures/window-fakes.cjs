// A page module of static/js (or tabs/) in plain Node: its imports are stand-ins and its DOM is this small one, so a check
// can hold back an answer, let a read fail, press a button and see what the page did. No Electron, no server.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

class Node {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.childNodes = []; this.parentNode = null; this.attributes = {}; this.dataset = {}; this.listeners = {};
    this.style = { setProperty() {}, removeProperty() {} }; this.className = ''; this.value = ''; this._text = ''; this.scrollTop = 0; this.hidden = false; this.disabled = false;
    const names = () => new Set(this.className.split(/\s+/).filter(Boolean)), write = set => { this.className = [...set].join(' '); };
    this.classList = { contains: n => names().has(n), add: (...n) => write(new Set([...names(), ...n])), remove: (...n) => write(new Set([...names()].filter(x => !n.includes(x)))),
      toggle: (n, on = !names().has(n)) => { const set = names(); if (on) set.add(n); else set.delete(n); write(set); return on; } };
  }
  get children() { return this.childNodes.filter(n => n instanceof Node); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] || null; } get lastChild() { return this.childNodes.at(-1) || null; }
  get firstElementChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === document.body; }
  get textContent() { return this._text + this.childNodes.map(n => (n instanceof Node ? n.textContent : String(n))).join(''); }
  set textContent(text) { this.replaceChildren(); this._text = String(text ?? ''); }
  set innerHTML(html) { this.replaceChildren(); this.html = html; }
  drop(node) { const at = this.childNodes.indexOf(node); if (at >= 0) this.childNodes.splice(at, 1); node.parentNode = null; if (node.contains?.(document.activeElement)) document.activeElement = document.body; }
  put(nodes, at) { for (const node of nodes) { if (node == null) continue; if (node instanceof Node) { node.parentNode?.drop(node); node.parentNode = this; } this.childNodes.splice(at++, 0, node); } }
  append(...nodes) { this.put(nodes, this.childNodes.length); } appendChild(node) { this.append(node); return node; } prepend(...nodes) { this.put(nodes, 0); }
  replaceChildren(...nodes) { for (const node of [...this.childNodes]) { if (node instanceof Node) this.drop(node); } this.childNodes = []; this._text = ''; this.append(...nodes); }
  replaceWith(...nodes) { const to = this.parentNode, at = to.childNodes.indexOf(this); to.drop(this); to.put(nodes, at); }
  before(...nodes) { this.parentNode.put(nodes, this.parentNode.childNodes.indexOf(this)); } after(...nodes) { this.parentNode.put(nodes, this.parentNode.childNodes.indexOf(this) + 1); }
  insertAdjacentHTML() {}
  remove() { this.parentNode?.drop(this); }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = String(value);
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; } hasAttribute(name) { return name in this.attributes; } removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn, options) { (this.listeners[type] ||= []).push({ fn, once: !!options?.once }); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(l => l.fn !== fn); }
  dispatchEvent(event) { event.target ||= this; const heard = [];
    for (let n = this; n; n = n.parentNode) { for (const l of [...(n.listeners?.[event.type] || [])]) { if (l.once) n.removeEventListener(event.type, l.fn); heard.push(l.fn.call(n, event)); } const own = n[`on${event.type}`]; if (typeof own === 'function') heard.push(own.call(n, event)); if (event.bubbles === false) break; }
    this.heard = heard; return true; }
  fire(type, more = {}) { this.dispatchEvent({ type, preventDefault() {}, stopPropagation() {}, currentTarget: this, ...more }); return Promise.allSettled(this.heard); }
  click() { return this.disabled ? Promise.resolve([]) : this.fire('click'); }
  focus() { const was = document.activeElement; document.activeElement = this; if (was && was !== this) was.fire?.('focusout', { relatedTarget: this }); }
  blur() { document.activeElement = document.body; this.fire('focusout', { relatedTarget: null }); }
  setSelectionRange(from, to) { this.selectionStart = from; this.selectionEnd = to; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; } getClientRects() { return [1]; } scrollIntoView() {}
  is(selector) {
    return selector.split(',').some(one => { const parts = one.trim().split(/\s+/); if (!this.isOne(parts.at(-1))) return false;
      let up = this.parentNode; for (const part of parts.slice(0, -1).reverse()) { while (up && !up.isOne(part)) up = up.parentNode; if (!up) return false; up = up.parentNode; } return true; });
  }
  matches(selector) { return this.is(selector); }
  isOne(part) {
    const not = [...part.matchAll(/:not\(([^)]*)\)/g)].map(m => m[1]); part = part.replace(/:not\([^)]*\)/g, '');
    if (not.some(n => this.isOne(n))) return false;
    for (const [, name, op, , value] of part.matchAll(/\[([\w-]+)(?:([\^*]?=)(["']?)([^\]"']*)\3)?\]/g)) {
      const has = name === 'disabled' ? (this.disabled ? '' : null) : this.getAttribute(name) ?? (name.startsWith('data-') ? this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] ?? null : null);
      if (has == null || (op === '=' && has !== value) || (op === '^=' && !has.startsWith(value)) || (op === '*=' && !has.includes(value))) return false;
    }
    part = part.replace(/\[[^\]]*\]/g, '');
    const tag = /^[a-z][\w-]*/i.exec(part)?.[0]; if (tag && tag.toUpperCase() !== this.tagName) return false;
    return [...part.matchAll(/([.#])([\w-]+)/g)].every(([, kind, name]) => (kind === '.' ? this.classList.contains(name) : (this.id || this.getAttribute('id')) === name));
  }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (n.is(selector)) return n; return null; }
  querySelectorAll(selector) { const out = []; const walk = n => { for (const c of n.children) { if (c.is(selector)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const document = new Node('document');
document.body = new Node('body'); document.head = new Node('head'); document.documentElement = new Node('html'); document.activeElement = document.body;
document.createElement = tag => new Node(tag);
document.getElementById = id => document.body.querySelector(`#${id}`);
const inPage = document.querySelectorAll.bind(document);
document.querySelectorAll = selector => [...inPage(selector), ...document.body.querySelectorAll(selector)]; document.querySelector = selector => document.querySelectorAll(selector)[0] || null;

// api.js el(), over this DOM.
function el(tag, attrs = {}, children = []) {
  const node = new Node(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name === 'class') node.className = value; else if (name === 'text') node._text = String(value ?? ''); else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (['value', 'checked', 'disabled', 'hidden', 'rows'].includes(name)) node[name] = name === 'value' ? value : value === '' ? true : value; else node.setAttribute(name, value);
  }
  node.append(...[].concat(children)); return node;
}
class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
class Event { constructor(type) { this.type = type; } }
const page = { document, el, CustomEvent, Event, window: document, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), CSS: { escape: String },
  requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, getComputedStyle: () => ({ getPropertyValue: () => '' }), MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} } };

// Anything a check did not name: callable, and every property of it is the same again.
const anything = () => new Proxy(function () {}, { get: (t, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? function* () {} : anything()), apply: () => anything(), construct: () => ({}) });
/** A whole module: `imports` by file name ("api.js": { api, el }), `globals` over the page's own. Returns its exports. */
function load(file, imports = {}, globals = {}) {
  const names = [];
  const code = source(file)
    .replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"];?/gm, (_, name, from) => `const ${name} = __from(${JSON.stringify(path.basename(from))});`)
    .replace(/^import\s+\{([^}]*)\}\s+from\s+['"]([^'"]+)['"];?/gm, (_, list, from) => `const {${list.replace(/\s+as\s+/g, ': ')}} = __from(${JSON.stringify(path.basename(from))});`)
    .replace(/^import\s+['"][^'"]+['"];?/gm, '').replace(/\bimport\(/g, '__import(')
    .replace(/^export\s+\{([^}]*)\}(?:\s+from\s+['"][^'"]+['"])?;?/gm, '')
    .replace(/^export\s+((?:async\s+)?function\*?|class|const|let)\s+(\w+)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
  const from = name => new Proxy(imports[name] || {}, { get: (named, key) => (key in named ? named[key] : key === 'then' ? undefined : anything()) });
  const all = { ...page, ...globals, __from: from, __import: async name => from(path.basename(name)) };
  return new Function(...Object.keys(all), `return (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();`)(...Object.values(all));
}
/** The text of a module between two marks, `to` not included: for a function inside a view too big to load whole. */
function between(file, from, to) {
  const text = source(file), start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`${file}: "${start < 0 ? from : to}" is not there any more`);
  return text.slice(start, end);
}
/** Runs that text with `scope`'s names in reach and returns what `result` names. */
const run = (code, scope, result) => { const all = { ...page, ...scope }; return new Function(...Object.keys(all), `${code.replace(/\bimport\(/g, '__import(')}\nreturn ${result};`)(...Object.values(all)); };
const later = () => { let done, fail; const promise = new Promise((a, b) => { done = a; fail = b; }); return { promise, done, fail }; };
const wait = (ms = 0) => new Promise(done => setTimeout(done, ms));
/** check(name, fn) in order; the summary says how many passed, and one failure fails the run. */
function suite(title) {
  const list = [];
  return { check: (name, fn) => list.push([name, fn]), async run() {
    let bad = 0; process.exitCode = 1;   // until the last line is printed: a check that never ends would let Node leave quietly with 0
    for (const [name, fn] of list) { try { document.body.replaceChildren(); document.activeElement = document.body; await fn(); console.log(`ok   ${name}`); } catch (error) { bad++; console.log(`FAIL ${name}\n     ${String(error?.stack || error).split('\n').slice(0, 6).join('\n     ')}`); } }
    console.log(`${title}: ${list.length - bad} of ${list.length} passed`); process.exit(bad ? 1 : 0);
  } };
}
module.exports = { Node, document, el, load, between, run, later, wait, suite, source, page };
