// Mermaid diagrams in chat replies (David, 2026-12-07). A ```mermaid block shows as its diagram, with a Diagram/Code
// switch and Copy. The library (vendor/mermaid-vendor.js, ~5.6 MB) loads only when a reply has a diagram.
// Safety: Mermaid runs at securityLevel 'strict' (no clicks, no HTML in labels) and the result is shown through <img>,
// so nothing inside the SVG can run or load. A diagram that does not parse stays as code with a short note.
// While a reply streams, a block whose fence is not closed yet stays as code, so diagrams never draw half-written.
import { el } from './api.js';

let library = null;
let queue = Promise.resolve();
let counter = 0;
const results = new Map();   // theme + source -> { url } | { error }, or a pending promise
const MAX_RESULTS = 60;
const MAX_SOURCE = 50000;

function load() {
  return library ??= import('./vendor/mermaid-vendor.js').then(module => module.mermaid).catch(error => { library = null; throw error; });
}

function dark() {
  const color = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number) || [255, 255, 255];
  const [r, g, b] = color;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

function remember(key, value) {
  results.set(key, value);
  while (results.size > MAX_RESULTS) {
    const [oldest, entry] = results.entries().next().value;
    if (entry?.url) URL.revokeObjectURL(entry.url);
    results.delete(oldest);
  }
}

// Mermaid sizes its SVG width="100%" for inline use; through <img> that has no natural size, so give it the viewBox's.
function sized(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('The diagram could not be drawn.');
  const [, , width, height] = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  if (width > 0 && height > 0) {
    root.setAttribute('width', String(Math.ceil(width)));
    root.setAttribute('height', String(Math.ceil(height)));
    root.style.removeProperty('max-width');
  }
  return new XMLSerializer().serializeToString(root);
}

// One render at a time: Mermaid's settings are global and its renders measure text in the page.
function draw(source, theme) {
  const key = theme + '\n' + source;
  const known = results.get(key);
  if (known) return known instanceof Promise ? known : Promise.resolve(known);
  const job = queue.then(async () => {
    const mermaid = await load();
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme, htmlLabels: false,
      flowchart: { htmlLabels: false }, fontFamily: getComputedStyle(document.body).fontFamily,
    });
    const id = `kairos-mermaid-${++counter}`;
    try {
      const svg = sized((await mermaid.render(id, source)).svg);
      return { url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), svg };
    } catch (error) {
      return { error: String(error?.message || error || 'This diagram could not be drawn.').split('\n')[0].slice(0, 200) };
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById('d' + id)?.remove();
    }
  }).catch(() => ({ error: 'The diagram library could not load.' }));
  queue = job;
  remember(key, job);
  job.then(value => { if (results.get(key) === job) remember(key, value); });
  return job;
}

function show(block, result) {
  const view = block.querySelector('.chat-mermaid-view');
  const toggle = block.querySelector('.chat-mermaid-toggle');
  if (result.error) {
    block.classList.remove('is-diagram', 'is-pending');
    view.replaceChildren(el('div', { class: 'chat-mermaid-note', text: `Diagram not drawn: ${result.error}` }));
    toggle.hidden = true;
    return;
  }
  view.replaceChildren(el('img', { class: 'chat-mermaid-image', src: result.url, alt: 'Mermaid diagram', draggable: 'false' }));
  toggle.hidden = false;
  block.classList.remove('is-pending');
  if (!block.dataset.showCode) block.classList.add('is-diagram');
  toggle.textContent = block.classList.contains('is-diagram') ? 'Code' : 'Diagram';
}

// `block`: the .chat-code-block chatContent.js built around the ```mermaid code. `open`: its fence is not closed yet.
export function mountMermaid(block, source, { open = false } = {}) {
  if (open || !source.trim() || source.length > MAX_SOURCE) return;
  block.classList.add('chat-mermaid', 'is-pending');
  const toggle = el('button', { type: 'button', class: 'chat-mermaid-toggle', text: 'Code', hidden: true, onclick: () => {
    const diagram = !block.classList.contains('is-diagram');
    block.classList.toggle('is-diagram', diagram);
    if (diagram) delete block.dataset.showCode; else block.dataset.showCode = '1';
    toggle.textContent = diagram ? 'Code' : 'Diagram';
  } });
  block.querySelector('.chat-code-header button')?.before(toggle);
  block.append(el('div', { class: 'chat-mermaid-view' }));
  const theme = dark() ? 'dark' : 'default';
  const known = results.get(theme + '\n' + source);
  if (known && !(known instanceof Promise)) { show(block, known); return; }
  draw(source, theme).then(result => show(block, result));
}

// The SVG text behind a drawn diagram's image address (chat-smoke checks it; the page cannot fetch blob: addresses).
export function drawnSvg(url) {
  for (const entry of results.values()) if (entry?.url === url) return entry.svg;
  return null;
}

// Whether `text` ends inside an open code fence (the reply is streaming and the last block has not closed yet).
export function openFenceAtEnd(text) {
  let open = false;
  for (const line of text.split('\n')) if (/^ {0,3}(```|~~~)/.test(line)) open = !open;
  return open;
}
