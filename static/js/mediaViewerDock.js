import { api, el, toast } from './api.js';
import { showPermissionPrompt } from './permissionPrompt.js';
import { addMediaCopy, mediaFeatures } from './chatMediaFeatures.js';
import { contentURL } from './mediaItems.js';
import { chipLabel, linkedSize, markWidth, markWords, normalBox } from './mediaReplyModel.js';

// The viewer's dock in the document look (Designs/Chats "Replies with media", the viewer, approved 2026-12-18):
// the tool bar (Mark up, Comment, Remove background, Erase, Resize) over a message box that carries the picture
// as a chip. Remove background, Erase and Resize make a new copy on the server and leave the original as it is;
// Mark up and Comment attach the marks, or the marked area, to the message. Every tool asks first through the one
// permission gate (routes/chat_media_routes.py), and its card opens inside the viewer.

const svg = (paths, size = 14, width = 1.8) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  markup: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
  comment: '<path d="M5 6h14v9H10l-4 3v-3H5z"/>',
  remove_background: '<circle cx="7" cy="17" r="2.5"/><circle cx="17" cy="17" r="2.5"/><path d="M8.8 15.2L18 5M15.2 15.2L6 5"/>',
  erase: '<path d="M14 5l5 5-8 8H7l-3-3z"/><path d="M11 18h8"/>',
  resize: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M14 10l-4 4M10 10v4h4"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  remove: '<path d="M18 6L6 18M6 6l12 12"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
};
const TOOLS = [
  { id: 'markup', label: 'Mark up', needs: 'tools', title: 'Draw on the picture; the marks go with your message' },
  { id: 'comment', label: 'Comment', needs: 'tools', title: 'Mark an area; it goes with your message' },
  { id: 'remove_background', label: 'Remove background', needs: 'cutout', title: 'Make a copy without its plain background' },
  { id: 'erase', label: 'Erase', needs: 'cutout', title: 'Mark an area, then make a copy with it filled in' },
  { id: 'resize', label: 'Resize', needs: 'tools', title: 'Make a resized copy' },
];
const NS = 'http://www.w3.org/2000/svg';
const svgNode = (name, attrs = {}) => { const node = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); return node; };
const errorText = detail => Array.isArray(detail) ? detail.map(d => d?.msg).filter(Boolean).join(' ') : typeof detail === 'string' ? detail : '';

// One gated request: POST, answer the permission card it streams (shown in `mount`), and return its result.
export async function gatedPost(url, body, mount, signal) {
  const response = await fetch(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) {
    let detail = '';
    try { detail = errorText((await response.json()).detail); } catch { /* not JSON */ }
    throw new Error(detail || `The picture tool did not start (${response.status}).`);
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let pending = '', card = null;
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value || new Uint8Array(), { stream: !done });
      let at;
      while ((at = pending.indexOf('\n\n')) >= 0) {
        const text = pending.slice(0, at); pending = pending.slice(at + 2);
        if (!text.startsWith('data: ')) continue;
        const packet = JSON.parse(text.slice(6));
        if (packet.error) throw new Error(packet.error);
        if (packet.status) return packet.status;
        if (packet.permission?.id) card = showPermissionPrompt(packet.permission, null, { mount, context: 'A picture tool in the viewer' });
      }
      if (done) break;
    }
    throw new Error('The picture tool stopped before it finished.');
  } finally {
    if (card?.open) card.close();
    reader.releaseLock();
  }
}

/** The dock under the viewer's stage. `viewer` gives { root, content, item(), insertAfter(item) }. */
export function createViewerDock(viewer) {
  let item = null, mode = null, marks = null, eraseBox = null, attached = true, busy = false, overlay = null;
  let controller = null;

  const toolButtons = TOOLS.map(tool => {
    const button = el('button', { type: 'button', class: `mv-tool mv-tool-${tool.id}`, title: tool.title, 'data-tool': tool.id, 'aria-pressed': 'false',
      onclick: () => pick(tool.id) });
    button.innerHTML = svg(ICONS[tool.id]);
    button.append(el('span', { text: tool.label }));
    return button;
  });
  const toolbar = el('div', { class: 'mv-toolbar', role: 'toolbar', 'aria-label': 'Picture tools' }, toolButtons);
  const pop = el('div', { class: 'mv-pop', hidden: '' });

  const chipThumb = el('img', { alt: '', draggable: 'false' });
  const chipText = el('span', { class: 'mv-chip-label' });
  const chipRemove = el('button', { type: 'button', class: 'mv-chip-remove', 'aria-label': 'Take the picture off the message', title: 'Take off',
    onclick: () => { attached = false; paintChip(); input.focus(); } });
  chipRemove.innerHTML = svg(ICONS.remove, 14);
  const chip = el('div', { class: 'mv-chip' }, [chipThumb, chipText, chipRemove]);
  const input = el('textarea', { class: 'mv-input', rows: '1', 'aria-label': 'Ask about this picture', placeholder: 'Ask about this picture…' });
  const send = el('button', { type: 'button', class: 'mv-send', 'aria-label': 'Send', title: 'Send', onclick: () => submit() });
  send.innerHTML = svg(ICONS.send, 16, 2);
  const box = el('div', { class: 'mv-compose' }, [chip, el('div', { class: 'mv-compose-line' }, [input, send])]);
  const node = el('div', { class: 'mv-dock' }, [pop, toolbar, box]);

  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
  });

  const features = () => mediaFeatures();
  const chatOpen = () => document.getElementById('chat-messages')?.dataset.sessionId === item?.sessionId;
  const isPicture = () => item?.kind === 'image' && item.url && item.sessionId && /^\/generated-images\//.test(item.url);

  function paintChip() {
    chip.hidden = !attached || !item || item.kind !== 'image';
    if (chip.hidden) return;
    chipThumb.src = item.src || '';
    chipText.textContent = chipLabel(item.name, marks && hasMarks() ? marks.tool : null);
  }
  const hasMarks = () => !!marks && (marks.tool === 'markup' ? marks.strokes.length > 0 : !!marks.box && !marks.box.empty);

  function paintTools() {
    const on = features();
    const shown = isPicture();
    toolbar.hidden = !shown || !on.tools;
    for (const button of toolButtons) {
      const tool = TOOLS.find(t => t.id === button.dataset.tool);
      button.hidden = !on[tool.needs];
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(mode === tool.id));
    }
    box.hidden = !item?.sessionId || !chatOpen();
    node.hidden = toolbar.hidden && box.hidden;
    node.setAttribute('aria-busy', String(busy));
    send.disabled = busy;
    viewer.content.dataset.selecting = mode ? 'true' : 'false';
    viewer.root.classList.toggle('is-marking', !!mode);
  }

  // -- drawing on the picture, in the picture's own pixels ---------------------------------------------------------
  function picture() { return viewer.content.querySelector('.artifact-image-viewport img'); }
  function ensureOverlay() {
    const img = picture();
    if (!img?.naturalWidth) return null;
    if (overlay?.img === img && overlay.svg.isConnected) return overlay;
    overlay?.dispose();
    const surface = svgNode('svg', { class: 'mv-marks', viewBox: `0 0 ${img.naturalWidth} ${img.naturalHeight}`, preserveAspectRatio: 'none' });
    const layer = svgNode('g');
    surface.append(layer);
    img.parentElement.append(surface);
    const place = () => {
      Object.assign(surface.style, { left: `${img.offsetLeft}px`, top: `${img.offsetTop}px`, width: `${img.offsetWidth}px`, height: `${img.offsetHeight}px` });
    };
    const watcher = new ResizeObserver(place); watcher.observe(img); watcher.observe(img.parentElement);
    place();
    const toNatural = event => {
      const rect = surface.getBoundingClientRect();
      return { x: (event.clientX - rect.left) / rect.width * img.naturalWidth, y: (event.clientY - rect.top) / rect.height * img.naturalHeight };
    };
    let drag = null;
    surface.addEventListener('pointerdown', event => {
      if (!mode || event.button !== 0 || busy) return;
      event.preventDefault(); event.stopPropagation();
      try { surface.setPointerCapture(event.pointerId); } catch { /* a pointer the page did not see start */ }
      const at = toNatural(event);
      if (mode === 'markup') {
        if (marks?.tool !== 'markup') marks = { tool: 'markup', strokes: [] };
        const stroke = [at]; marks.strokes.push(stroke); drag = { stroke };
      } else drag = { from: at };
      attached = true;
      paint();
    });
    surface.addEventListener('pointermove', event => {
      if (!drag) return;
      const at = toNatural(event);
      if (drag.stroke) drag.stroke.push(at);
      else if (mode === 'comment') marks = { tool: 'comment', box: normalBox(drag.from, at, img.naturalWidth, img.naturalHeight) };
      else if (mode === 'erase') eraseBox = normalBox(drag.from, at, img.naturalWidth, img.naturalHeight);
      paint();
    });
    const end = () => {
      if (!drag) return;
      drag = null;
      if (mode === 'erase' && eraseBox && !eraseBox.empty) openErase();
      paint(); paintChip();
    };
    surface.addEventListener('pointerup', end);
    surface.addEventListener('pointercancel', end);
    overlay = { img, svg: surface, layer, dispose() { watcher.disconnect(); surface.remove(); } };
    return overlay;
  }

  function paint() {
    const layer = ensureOverlay();
    if (!layer) return;
    const { img } = layer;
    const line = markWidth(img.naturalWidth, img.naturalHeight);
    layer.svg.classList.toggle('is-active', !!mode);
    layer.layer.replaceChildren();
    if (marks?.tool === 'markup') for (const stroke of marks.strokes) {
      const d = stroke.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
      layer.layer.append(svgNode('path', { class: 'mv-mark-pen', d: stroke.length === 1 ? `${d} l0.1 0` : d, 'stroke-width': line }));
    }
    const rect = (b, cls) => svgNode('rect', { class: cls, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top,
      rx: line * 2, 'stroke-width': Math.max(2, line * .6), 'stroke-dasharray': `${line * 2.2} ${line * 1.6}` });
    if (marks?.tool === 'comment' && marks.box && !marks.box.empty) layer.layer.append(rect(marks.box, 'mv-mark-box'));
    if (mode === 'erase' && eraseBox && !eraseBox.empty) layer.layer.append(rect(eraseBox, 'mv-mark-erase'));
    paintChip();
  }

  // -- the tools ---------------------------------------------------------------------------------------------------
  function pick(tool) {
    if (busy || !isPicture()) return;
    closePop();
    if (tool === 'remove_background') { setMode(null); return makeCopy('remove_background', {}); }
    if (tool === 'resize') { setMode(null); return openResize(); }
    if (mode === tool) { setMode(null); return; }
    if ((tool === 'markup' || tool === 'comment') && marks && marks.tool !== tool) marks = null;
    eraseBox = null;
    setMode(tool);
    if (tool === 'markup' || tool === 'comment') attached = true;
    paint();
  }
  function setMode(next) { mode = next; if (!next) eraseBox = null; paintTools(); paint(); }

  function closePop() { pop.hidden = true; pop.replaceChildren(); }
  const popButton = (text, onclick, primary = false) => el('button', { type: 'button', class: `mv-pop-btn${primary ? ' is-primary' : ''}`, text, onclick });

  function openErase() {
    pop.replaceChildren(el('span', { class: 'mv-pop-text', text: 'Fill in the marked area in a new copy?' }),
      popButton('Cancel', () => { eraseBox = null; closePop(); paint(); }),
      popButton('Erase', () => { const b = eraseBox; closePop(); makeCopy('erase', { box: [b.left, b.top, b.right, b.bottom] }); }, true));
    pop.hidden = false;
  }

  function openResize() {
    const img = picture();
    const natural = { width: img?.naturalWidth || 1, height: img?.naturalHeight || 1 };
    let size = { ...natural }, linked = true;
    const field = (name, value) => el('input', { type: 'number', class: 'mv-pop-num', min: '1', max: '8000', step: '1', value: String(value), 'aria-label': name === 'width' ? 'Width' : 'Height' });
    const width = field('width', size.width), height = field('height', size.height);
    const link = el('button', { type: 'button', class: 'mv-pop-link', 'aria-pressed': 'true', 'aria-label': 'Keep the shape', title: 'Keep the shape' });
    link.innerHTML = svg(ICONS.link, 14);
    link.onclick = () => { linked = !linked; link.setAttribute('aria-pressed', String(linked)); if (linked) sync('width'); };
    const sync = changed => {
      const value = Number((changed === 'width' ? width : height).value);
      if (!(value >= 1)) return;
      size = linked ? linkedSize(changed, value, natural) : { ...size, [changed]: Math.min(8000, Math.round(value)) };
      if (changed === 'width') height.value = String(size.height); else width.value = String(size.width);
    };
    width.addEventListener('input', () => sync('width'));
    height.addEventListener('input', () => sync('height'));
    const go = () => {
      const w = Math.round(Number(width.value)), h = Math.round(Number(height.value));
      if (!(w >= 1 && h >= 1 && w <= 8000 && h <= 8000)) { toast('Use a size from 1 to 8000 pixels.', 'error'); return; }
      closePop(); makeCopy('resize', { width: w, height: h });
    };
    for (const f of [width, height]) f.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); go(); } });
    pop.replaceChildren(el('span', { class: 'mv-pop-text', text: 'Resize a copy to' }), width, el('span', { class: 'mv-pop-times', text: '×' }), height, link,
      popButton('Cancel', closePop), popButton('Make a copy', go, true));
    pop.hidden = false;
    width.focus(); width.select();
  }

  async function run(work) {
    busy = true; paintTools();
    controller = new AbortController();
    try { return await work(controller.signal); }
    catch (error) { if (error?.name !== 'AbortError') toast(error.message || 'The picture tool did not finish.', 'error'); return null; }
    finally { busy = false; controller = null; if (node.isConnected) paintTools(); }
  }

  async function makeCopy(tool, params) {
    const source = item;
    const copy = await run(signal => gatedPost(`/api/chat/media/${encodeURIComponent(source.sessionId)}/edit`, { tool, url: source.url, ...params }, viewer.root, signal));
    if (!copy?.url) return;
    if (tool === 'erase') { eraseBox = null; setMode(null); }
    addMediaCopy(source.sessionId, copy);
    toast(`Made a copy: ${copy.name}`, 'success');
    viewer.insertAfter({ kind: 'image', name: copy.name, url: copy.url, sessionId: source.sessionId, src: contentURL(source.sessionId, copy.url), copy: copy.tool });
  }

  // -- sending -----------------------------------------------------------------------------------------------------
  async function markedPicture() {
    const img = picture();
    if (!img?.naturalWidth) throw new Error('The picture has not loaded yet.');
    const canvas = el('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0);
    const line = markWidth(img.naturalWidth, img.naturalHeight);
    const gold = getComputedStyle(viewer.root).getPropertyValue('--mv-mark').trim() || getComputedStyle(document.documentElement).getPropertyValue('--k-night-gold').trim() || 'currentColor';
    g.strokeStyle = gold; g.lineCap = 'round'; g.lineJoin = 'round';
    if (marks.tool === 'markup') {
      g.lineWidth = line;
      for (const stroke of marks.strokes) { g.beginPath(); stroke.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); if (stroke.length === 1) g.lineTo(stroke[0].x + .1, stroke[0].y); g.stroke(); }
    } else {
      const b = marks.box;
      g.lineWidth = Math.max(2, line * .6); g.setLineDash([line * 2.2, line * 1.6]);
      g.beginPath(); g.roundRect ? g.roundRect(b.left, b.top, b.right - b.left, b.bottom - b.top, line * 2) : g.rect(b.left, b.top, b.right - b.left, b.bottom - b.top); g.stroke();
    }
    const blob = await new Promise((resolve, reject) => canvas.toBlob(png => png ? resolve(png) : reject(new Error('The marked picture could not be made.')), 'image/png'));
    const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });
    return { blob, dataUrl };
  }

  async function submit() {
    if (busy || !item?.sessionId) return;
    const text = input.value.trim();
    const withPicture = attached && item.kind === 'image';
    if (!text && !withPicture) { input.focus(); return; }
    const source = item, marked = withPicture && hasMarks() ? marks.tool : null;
    const label = chipLabel(source.name, marked);
    const staged = await run(async signal => {
      if (!withPicture) return [];
      if (marked) {
        const { blob, dataUrl } = await markedPicture();
        const found = await gatedPost(`/api/chat/media/${encodeURIComponent(source.sessionId)}/marks`,
          { tool: marked, url: source.url, image: dataUrl, label, note: text.slice(0, 2000) }, viewer.root, signal);
        return [{ ...found, file: new File([blob], found.filename || 'marked.png', { type: 'image/png' }) }];
      }
      const response = await fetch(source.src || contentURL(source.sessionId, source.url), { signal });
      if (!response.ok) throw new Error('The picture could not be attached.');
      const blob = await response.blob();
      const file = new File([blob], source.name || 'picture.png', { type: blob.type || 'image/png' });
      const form = new FormData(); form.append('file', file);
      const found = await api('/api/chat/attachments', { method: 'POST', headers: {}, body: form });
      return [{ ...found, file }];
    });
    if (!staged) return;
    const detail = { sessionId: source.sessionId, text: text || (marked ? markWords(marked) : ''), staged, sent: false };
    document.dispatchEvent(new CustomEvent('kairos:viewer-send', { detail }));
    if (!detail.sent) { toast('Open this chat to send about the picture.', 'error'); return; }
    input.value = ''; input.style.height = '';
    marks = null; setMode(null);
    viewer.close();
  }

  return {
    node,
    // A new item is on the stage: its marks, mode and chip start over.
    show(next) {
      controller?.abort();
      item = next; mode = null; marks = null; eraseBox = null; attached = true;
      overlay?.dispose(); overlay = null;
      closePop(); paintTools(); paintChip();
    },
    // The stage drew its picture: put the marks layer over it.
    drawn() { if (isPicture()) paint(); },
    // Escape leaves a tool, or a small window, before it closes the viewer.
    escape() {
      if (!pop.hidden) { if (eraseBox) eraseBox = null; closePop(); paint(); return true; }
      if (mode) { setMode(null); return true; }
      return false;
    },
    dispose() { controller?.abort(); overlay?.dispose(); },
  };
}
