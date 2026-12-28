// Formulas in replies (host feature chat_maths). chatMathModel.js finds them as marked reads the reply; this draws them
// with KaTeX (vendor/katex-vendor.js and ../vendor/katex, about 600 KB with its fonts), loaded only when a reply has one.
// Safety: the sanitizer has already run, a formula reaches here as plain text, and KaTeX builds nodes itself with `trust`
// off (no links, pictures, classes or styles from a formula). One that cannot be drawn stays as its source.
// No flicker: once the library is in, a formula is drawn inside the same paint as its paragraph, from a copy kept here; one
// still being written shows as far as it last read well.
import { el, toast } from './api.js';
import { marked } from './vendor/chat-vendor.js';
import { mediaFeatures } from './chatMediaFeatures.js';
import { keepEndAcross } from './chatScrollAnchor.js';
import { mathExtensions, KATEX_OPTIONS, outOfBounds, texSource, MATH_CLASSES } from './chatMathModel.js';

let live = null;
marked.use({ extensions: mathExtensions(() => ({ on: mediaFeatures().maths, live })) });

// Reads or parses Markdown whose end is still being written (`text`), or finished (null).
export function readingLive(text, read) {
  const before = live;
  live = text;
  try { return read(); } finally { live = before; }
}

let katex = null, loading = null, failures = 0, retryAt = 0;
const drawn = new Map();   // how + source -> the drawn node, or null when KaTeX refuses it
const MAX_DRAWN = 400;
const FACES = ['1em KaTeX_Main', 'italic 1em KaTeX_Math', '1em KaTeX_Size1', '1em KaTeX_Size2'];

function load() {
  if (loading) return loading;
  if (Date.now() < retryAt) return Promise.reject(new Error('The maths library could not load.'));
  const again = failures ? `?retry=${failures}` : '';
  const styles = new Promise((resolve, reject) => {
    const link = el('link', { rel: 'stylesheet', href: `/static/vendor/katex/katex.min.css${again}` });
    link.onload = resolve;
    link.onerror = () => { link.remove(); reject(new Error('The maths styles could not load.')); };
    document.head.append(link);
  });
  // The faces almost every formula needs come first, so its first paint is its final one.
  return loading = Promise.all([import(`./vendor/katex-vendor.js${again}`), styles.then(() => Promise.allSettled(FACES.map(face => document.fonts.load(face))))])
    .then(([module]) => { failures = 0; katex = module.katex; document.addEventListener('copy', copySource); }, error => {
      loading = null;
      retryAt = Date.now() + Math.min(30000, 1000 * 2 ** failures++);
      throw error;
    });
}

function draw(tex, display, keep = true) {
  const key = (display ? 'B' : 'i') + tex;
  let node = drawn.get(key);
  if (node === undefined) {
    node = el('span');
    try {
      if (outOfBounds(tex)) throw new Error('A size in this formula is out of bounds.');
      katex.render(tex, node, KATEX_OPTIONS(display));
    } catch { node = null; }
    if (!keep) return node;
  } else drawn.delete(key);
  drawn.set(key, node);
  if (drawn.size > MAX_DRAWN) drawn.delete(drawn.keys().next().value);
  return node && node.cloneNode(true);
}

const showSource = (view, tex) => view.replaceChildren(el('code', { class: 'chat-math-source', text: tex, title: 'This formula could not be drawn' }));

function build(tex, display, open, body) {
  const view = el('span', { class: 'chat-math-view' });
  const box = el('span', { class: `chat-math${display ? ' is-block' : ''}` }, [view]);
  box.dataset.tex = tex;
  if (display) {
    view.tabIndex = 0;   // a formula wider than the reply scrolls by itself
    if (!open) box.append(el('button', { type: 'button', class: 'chat-math-copy', text: 'Copy', 'aria-label': 'Copy the formula\u2019s source', onclick: async () => {
      try { await navigator.clipboard.writeText(texSource(tex, true)); toast('Copied to clipboard', 'success'); }
      catch { toast('Clipboard unavailable. Select the formula to copy it.', 'error'); }
    } }));
  }
  const fill = () => {
    const node = tex ? draw(tex, display, !open) : null;
    if (node) { view.replaceChildren(...node.childNodes); if (open) body._mathOpen = { tex, view: view.cloneNode(true) }; return; }
    if (!open) { showSource(view, tex); return; }
    // Half a command ("\fra"): what it last read well as, until it reads well again.
    const last = body._mathOpen;
    if (last && tex.startsWith(last.tex)) view.replaceChildren(...last.view.cloneNode(true).childNodes);
  };
  if (katex) { fill(); return box; }
  box.classList.add('is-pending');
  view.textContent = tex;
  const settle = work => keepEndAcross(box, () => { box.classList.remove('is-pending'); work(); });
  load().then(() => settle(fill), () => settle(() => open ? view.replaceChildren() : showSource(view, tex)));
  return box;
}

// Puts each formula of a sanitized fragment in place. `openFence`: a live reply ends inside a code fence.
export function mountMath(fragment, body, { openFence = false } = {}) {
  const fences = [...fragment.querySelectorAll('pre > code')];
  for (const code of fences) {
    if (!code.classList.contains('language-math')) continue;
    const tex = code.textContent.trim(), paragraph = el('p', {}, [build(tex, true, openFence && code === fences.at(-1), body)]);
    code.parentElement.replaceWith(paragraph);
  }
  for (const code of fragment.querySelectorAll('code[class^="language-kairos-math"]')) {
    if (code.parentElement?.tagName === 'PRE') continue;
    const name = code.className, display = name.startsWith(MATH_CLASSES.block);
    code.replaceWith(build(code.textContent, display, name.endsWith(MATH_CLASSES.open), body));
  }
}

// Copying a selection gives each formula back as its source, whole, in place of the pieces it is drawn from.
function copySource(event) {
  const selection = getSelection();
  if (event.defaultPrevented || !selection?.rangeCount || selection.isCollapsed || event.target?.closest?.('input, textarea')) return;
  const range = selection.getRangeAt(0).cloneRange();
  const formula = node => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.chat-math');
  const from = formula(range.startContainer), to = formula(range.endContainer);
  if (from) range.setStartBefore(from);
  if (to) range.setEndAfter(to);
  const picked = range.cloneContents();
  const formulas = picked.querySelectorAll('.chat-math');
  if (!formulas.length || !event.clipboardData) return;
  for (const box of formulas) {
    const block = box.classList.contains('is-block');
    box.replaceWith(el(block ? 'div' : 'span', { style: 'white-space:pre-wrap', text: texSource(box.dataset.tex, block) }));
  }
  for (const button of picked.querySelectorAll('button')) button.remove();
  // Laid out off screen for a moment, so the text keeps its lines and lists.
  const host = el('div', { style: 'position:fixed;left:-9999px;top:0;width:640px', 'aria-hidden': 'true' }, [picked]);
  document.body.append(host);
  const text = host.innerText, html = host.innerHTML;
  host.remove();
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData('text/html', html);
  event.preventDefault();
}
