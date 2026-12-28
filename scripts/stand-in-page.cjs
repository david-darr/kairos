// A small stand-in for the page, for node tests that run a view's own code without a window (test_studio_file_cuts_page.cjs,
// test_studio_empty_line.cjs). It holds elements, text, attributes and clicks; no layout and no styles, so how a view looks is
// checked in the desktop checks.
class Style { setProperty(k, v) { this[k] = v; } }
class Element extends EventTarget {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.childNodes = []; this.attributes = {}; this.dataset = {}; this.style = new Style(); this.hidden = false; this.disabled = false; this.parentNode = null; }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v);
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  get className() { return this.attributes.class || ''; }
  get isConnected() { return true; }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? new Text(n) : n); }
  appendChild(n) { n.parentNode?.childNodes.splice(n.parentNode.childNodes.indexOf(n), 1); n.parentNode = this; this.childNodes.push(n); return n; }
  replaceChildren(...nodes) { for (const n of this.childNodes) n.parentNode = null; this.childNodes = []; this.append(...nodes); }
  after(n) { this.parentNode.appendChild(n); }
  remove() { if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); this.parentNode = null; }
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { const all = this.parentNode?.childNodes || []; return all[all.indexOf(this) + 1] || null; }
  insertBefore(n, at) { n.remove(); const i = at ? this.childNodes.indexOf(at) : this.childNodes.length; n.parentNode = this; this.childNodes.splice(i, 0, n); return n; }
  prepend(n) { this.insertBefore(n, this.firstChild); }
  get textContent() { return this.childNodes.map(n => n.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new Text(String(v))); }
  set innerHTML(v) { this.markup = v; }
  all(test) { return this.childNodes.filter(n => n instanceof Element).flatMap(n => [...(test(n) ? [n] : []), ...n.all(test)]); }
  matches(sel) { return sel.startsWith('.') ? this.className.split(/\s+/).includes(sel.slice(1)) : false; }
  querySelector(sel) { return this.all(n => n.matches(sel))[0] || null; }
  querySelectorAll(sel) { return this.all(n => n.matches(sel)); }
  contains(n) { return n === this || this.childNodes.some(c => c === n || (c instanceof Element && c.contains(n))); }
  getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
  focus() {}
  click() { const event = new Event('click'); this.onclick?.(event); this.dispatchEvent(event); }
}
class Text { constructor(t) { this.textContent = t; this.parentNode = null; } remove() { this.parentNode?.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); } }
const body = new Element('body'), page = new EventTarget();
Object.assign(page, { createElement: t => new Element(t), createElementNS: (_, t) => new Element(t), createTextNode: t => new Text(t), body, documentElement: new Element('html'), head: new Element('head'),
  querySelector: sel => body.querySelector(sel), querySelectorAll: sel => body.querySelectorAll(sel), getElementById: () => null, hidden: false });
const world = new EventTarget();
Object.assign(globalThis, { document: page, window: globalThis, innerHeight: 900, innerWidth: 1400, requestAnimationFrame: f => setTimeout(f, 0), matchMedia: () => ({ matches: false, addEventListener() {} }),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, addEventListener: world.addEventListener.bind(world), removeEventListener: world.removeEventListener.bind(world) });
module.exports = { Element, Text, body };
