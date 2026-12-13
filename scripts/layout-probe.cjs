// A forced-layout counter for the render speed checks (phases 3-5, 2026-12-12). `await js(LAYOUT_PROBE)` once, then
//   __probe.start(); ...run the code...; const n = __probe.stop();   // n = reads of a size or position that came after a write
// A write (hidden, class, attribute, style, adding or removing nodes, text) marks the layout stale; the next size or position
// read (offsetWidth, clientHeight, scrollWidth, getBoundingClientRect ...) then makes the browser lay the page out on the spot, and
// is counted once; a read with nothing written since is free. It counts the reads that cost a layout, not milliseconds, so it
// gives the same number on a slow or a fast machine.
const LAYOUT_PROBE = `(() => {
  if (window.__probe) return true;
  const state = { on: false, dirty: false, forced: 0 };
  const READS = ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft', 'clientWidth', 'clientHeight', 'clientTop', 'clientLeft', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft'];
  for (const name of READS) {
    const d = Object.getOwnPropertyDescriptor(Element.prototype, name) || Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
    if (!d || !d.get) continue;
    Object.defineProperty(d === Object.getOwnPropertyDescriptor(Element.prototype, name) ? Element.prototype : HTMLElement.prototype, name, { ...d, get() {
      if (state.on) { if (state.dirty) state.forced++; state.dirty = false; } return d.get.call(this); } });
  }
  for (const name of ['getBoundingClientRect', 'getClientRects']) {
    const real = Element.prototype[name];
    Element.prototype[name] = function (...a) { if (state.on) { if (state.dirty) state.forced++; state.dirty = false; } return real.apply(this, a); };
  }
  const mark = (proto, name) => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d) return;
    if (d.set) Object.defineProperty(proto, name, { ...d, set(v) { if (state.on) state.dirty = true; return d.set.call(this, v); } });
    else if (typeof d.value === 'function') proto[name] = function (...a) { if (state.on) state.dirty = true; return d.value.apply(this, a); };
  };
  for (const n of ['hidden']) mark(HTMLElement.prototype, n);
  for (const n of ['className', 'innerHTML', 'outerHTML', 'setAttribute', 'removeAttribute', 'append', 'prepend', 'replaceChildren', 'remove', 'before', 'after', 'insertAdjacentElement', 'insertAdjacentHTML', 'toggleAttribute']) mark(Element.prototype, n);
  for (const n of ['appendChild', 'removeChild', 'insertBefore', 'replaceChild', 'textContent']) mark(Node.prototype, n);
  for (const n of ['add', 'remove', 'toggle', 'replace']) mark(DOMTokenList.prototype, n);
  for (const n of ['setProperty', 'removeProperty', 'cssText']) mark(CSSStyleDeclaration.prototype, n);
  window.__probe = { start() { state.forced = 0; state.dirty = true; state.on = true; }, stop() { state.on = false; return state.forced; } };
  return true;
})()`;
module.exports = { LAYOUT_PROBE };
