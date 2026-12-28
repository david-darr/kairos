// Mermaid diagrams in chat replies (David, 2026-12-07). A ```mermaid block shows as its diagram, with a Diagram/Code
// switch and Copy. The library (vendor/mermaid-vendor.js, ~5.6 MB) loads only when a reply has a diagram.
// Safety: Mermaid runs at securityLevel 'strict' (no clicks, no HTML in labels) and the result is shown through <img>,
// so nothing inside the SVG can run or load. A diagram that does not parse stays as code with a short note.
// While a reply streams, a block whose fence is not closed yet stays as code, so diagrams never draw half-written.
import { el } from './api.js';
import { marked } from './vendor/chat-vendor.js';
import { keepEndAcross } from './chatScrollAnchor.js';
import { mediaFeatures } from './chatMediaFeatures.js';

let library = null;
let loadFailures = 0, loadRetryAt = 0;
let queue = Promise.resolve();
let counter = 0;
const results = new Map();   // theme + source -> { url, svg, width, height } | { error }, or a pending promise
const MAX_RESULTS = 60;
const MAX_SOURCE = 50000;
const MAX_LOAD_TRIES = 6;    // per block: with the waits below, about a minute of trying before the note stays
const LOAD_ERROR = 'The diagram library could not load.';

// A load that fails (a phone on a weak connection) is tried again, but not before a wait that doubles from 1 s to
// 30 s, however many diagrams ask. A failed import can stay failed under its address, so a retry uses a new one.
function load() {
  if (library) return library;
  if (Date.now() < loadRetryAt) return Promise.reject(new Error(LOAD_ERROR));
  const asked = loadFailures ? import(`./vendor/mermaid-vendor.js?retry=${loadFailures}`) : import('./vendor/mermaid-vendor.js');
  return library = asked.then(module => { loadFailures = 0; return module.mermaid; }, error => {
    library = null;
    loadRetryAt = Date.now() + Math.min(30000, 1000 * 2 ** loadFailures++);
    throw error;
  });
}

function dark() {
  const color = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number) || [255, 255, 255];
  const [r, g, b] = color;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

// The diagram is shown through <img>, where the page's own web fonts (Jost) do not exist. Mermaid measures each label
// in the page to size its box, so it has to measure in a font the image gets too: the page's stack without the
// families the page itself supplies, which leaves the fonts of the system.
function fontStack() {
  const plain = family => family.trim().replace(/^["']|["']$/g, '').toLowerCase();
  const supplied = new Set([...document.fonts].map(face => plain(face.family)));
  const system = getComputedStyle(document.body).fontFamily.split(',').map(family => family.trim())
    .filter(family => family && !supplied.has(plain(family)));
  return system.join(', ') || 'system-ui, sans-serif';
}

// Kairos's own colours for a diagram (host feature reply_shapes), whichever model wrote it: the reply's text, tiles of the
// accent as a note box has them, and quiet lines. Read from the theme on screen, as plain hex: Mermaid mixes its own shades from them.
function colours() {
  const probe = document.createElement('i'), canvas = document.createElement('canvas');
  probe.hidden = true; document.body.append(probe); canvas.width = canvas.height = 1;
  const ink = canvas.getContext('2d', { willReadFrequently: true });
  const hex = value => {
    probe.style.color = ''; probe.style.color = value;
    ink.clearRect(0, 0, 1, 1); ink.fillStyle = getComputedStyle(probe).color; ink.fillRect(0, 0, 1, 1);
    return '#' + [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3).map(n => n.toString(16).padStart(2, '0')).join('');
  };
  const page = 'var(--bg)', accent = 'var(--point, var(--accent))', mix = (share, over = page) => hex(`color-mix(in srgb, ${accent} ${share}%, ${over})`);
  const text = hex('var(--text)'), line = hex(`color-mix(in srgb, var(--text) 55%, ${page})`), tile = mix(14), edge = mix(70), paper = hex(page);
  probe.remove();
  return { darkMode: dark(), background: paper, primaryColor: tile, primaryTextColor: text, primaryBorderColor: edge, secondaryColor: mix(24), secondaryTextColor: text,
    secondaryBorderColor: edge, tertiaryColor: mix(6), tertiaryTextColor: text, tertiaryBorderColor: line, lineColor: line, textColor: text, mainBkg: tile, nodeBorder: edge,
    clusterBkg: mix(6), clusterBorder: line, titleColor: text, edgeLabelBackground: paper, noteBkgColor: mix(24), noteTextColor: text, noteBorderColor: edge,
    actorBkg: tile, actorBorder: edge, actorTextColor: text, signalColor: line, signalTextColor: text, labelBoxBkgColor: tile, labelTextColor: text, loopTextColor: text,
    transitionColor: line, transitionLabelColor: text, stateLabelColor: text, specialStateColor: line };
}

// Least recently used goes first; a diagram still being drawn is never dropped (its finished image would leak).
function remember(key, value) {
  results.delete(key);
  results.set(key, value);
  for (const [oldest, entry] of results) {
    if (results.size <= MAX_RESULTS) break;
    if (entry instanceof Promise) continue;
    if (entry.url) URL.revokeObjectURL(entry.url);
    results.delete(oldest);
  }
}

function recall(key) {
  const known = results.get(key);
  if (known && !(known instanceof Promise)) remember(key, known);
  return known;
}

// Mermaid sizes its SVG width="100%" for inline use; through <img> that has no natural size, so give it the viewBox's.
function sized(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('The diagram could not be drawn.');
  const [, , width, height] = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const size = width > 0 && height > 0 ? { width: Math.ceil(width), height: Math.ceil(height) } : {};
  if (size.width) {
    root.setAttribute('width', String(size.width));
    root.setAttribute('height', String(size.height));
    root.style.removeProperty('max-width');
  }
  return { svg: new XMLSerializer().serializeToString(root), ...size };
}

// One render at a time: Mermaid's settings are global and its renders measure text in the page.
// A result with `retryIn` (ms) is a library that did not load: it is not kept, so the next render asks again.
function draw(source, theme, colour = null) {
  const key = theme + '\n' + source;
  const known = recall(key);
  if (known) return Promise.resolve(known);
  const job = queue.then(async () => {
    let mermaid;
    try {
      mermaid = await load();
    } catch {
      return { error: LOAD_ERROR, retryIn: Math.max(0, loadRetryAt - Date.now()) };
    }
    const id = `kairos-mermaid-${++counter}`;
    try {
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: colour ? 'base' : theme, themeVariables: colour || {}, htmlLabels: false,
        flowchart: { htmlLabels: false }, fontFamily: fontStack(),
      });
      const drawn = sized((await mermaid.render(id, source)).svg);
      return { ...drawn, url: URL.createObjectURL(new Blob([drawn.svg], { type: 'image/svg+xml' })) };
    } catch (error) {
      return { error: String(error?.message || error || 'This diagram could not be drawn.').split('\n')[0].slice(0, 200) };
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById('d' + id)?.remove();
    }
  }).catch(() => ({ error: 'This diagram could not be drawn.' }));
  queue = job;
  remember(key, job);
  job.then(value => {
    if (results.get(key) !== job) { if (value.url) URL.revokeObjectURL(value.url); return; }
    if (value.retryIn === undefined) remember(key, value); else results.delete(key);
  });
  return job;
}

// The swap changes the block's height after its paint (the first draw can take seconds): a transcript that was at
// its end, or following its reply, stays there (chatScrollAnchor.js). The image carries its size, so the block has
// its final height at once, not when the image has loaded.
function show(block, result) {
  const view = block.querySelector('.chat-mermaid-view');
  const toggle = block.querySelector('.chat-mermaid-toggle');
  keepEndAcross(block, () => {
    if (result.error) {
      block.classList.remove('is-diagram', 'is-pending');
      view.replaceChildren(el('div', { class: 'chat-mermaid-note', text: `Diagram not drawn: ${result.error}` }));
      toggle.hidden = true;
      return;
    }
    const image = el('img', { class: 'chat-mermaid-image', src: result.url, alt: 'Mermaid diagram', draggable: 'false' });
    if (result.width) { image.width = result.width; image.height = result.height; }
    view.replaceChildren(image);
    toggle.hidden = false;
    block.classList.remove('is-pending');
    if (!block.dataset.showCode) block.classList.add('is-diagram');
    toggle.textContent = block.classList.contains('is-diagram') ? 'Code' : 'Diagram';
  });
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
  const colour = mediaFeatures().shapes ? colours() : null, theme = colour ? JSON.stringify(colour) : dark() ? 'dark' : 'default';
  const known = recall(theme + '\n' + source);
  if (known && !(known instanceof Promise)) { show(block, known); return; }
  const attempt = tries => draw(source, theme, colour).then(result => {
    show(block, result);
    // The library did not load: this block asks again by itself once the wait is over, while it is still on screen
    // (a block the next paint replaced has left the page, and its replacement asks for itself).
    if (result.retryIn !== undefined && tries < MAX_LOAD_TRIES) {
      setTimeout(() => { if (block.isConnected) attempt(tries + 1); }, result.retryIn + 50);
    }
  });
  attempt(1);
}

// The SVG text behind a drawn diagram's image address (chat-smoke checks it; the page cannot fetch blob: addresses).
export function drawnSvg(url) {
  for (const entry of results.values()) if (entry?.url === url) return entry.svg;
  return null;
}

// Whether `text` ends inside an open code fence (the reply is streaming and the last block has not closed yet).
// Asked of marked's own reading of the text, the one that draws the reply: the last block, followed down through
// list items and quotes, is a fenced code block whose text does not end with its closing fence. Counting fence lines
// got this wrong inside nested lists, under "10." items, in quotes, and when a ``` block held a ~~~ line.
export function openFenceAtEnd(text) {
  let tokens;
  try { tokens = marked.lexer(text, { gfm: true, breaks: false }); } catch { return false; }
  for (;;) {
    const last = tokens.findLast(token => token.type !== 'space');
    if (last?.type === 'list') tokens = last.items.at(-1)?.tokens || [];
    else if (last?.type === 'blockquote') tokens = last.tokens || [];
    else if (last?.type === 'code' && last.codeBlockStyle !== 'indented') {
      const fence = last.raw.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      const lines = last.raw.replace(/\n+$/, '').split('\n');
      return !!fence && (lines.length < 2 || !new RegExp(`^ {0,3}${fence}[~\`]* *$`).test(lines.at(-1)));
    } else return false;
  }
}
