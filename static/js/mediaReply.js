import { el } from './api.js';
import { contentURL, itemData } from './mediaItems.js';
import { copiesOf, documentFacts, groupKind, isBeforeAfter, isDocument, pageKind, pairShape, playerTime } from './mediaReplyModel.js';
import { mediaCopies } from './chatMediaFeatures.js';

// Replies laid out like a document (Designs/Chats "Replies with pictures, video and files", design A, approved by
// David 2026-12-18; host feature chat_reply_media). In a reply from Kairos, pictures and video players sit in place
// at the width of the text (up to 640 px), two pictures stack or stand side by side, three or more show one large with
// thumbnails beside it, a document shows its first page with Save and Open, and other files are gold links in the
// text. A press opens today's viewer (mediaViewer.js) with the whole chat. The person's own attachments keep today's
// cards (mediaInline.js). chatContent.js calls `replyMediaNode` for each linked file and `arrangeReply` once per
// paint; nodes are kept across paints of a streaming reply, so a picture never reloads and a video keeps playing.
// Looks: static/css/media-reply.css.

const svg = (path, size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  expand: svg('<path d="M14 5h5v5M10 19H5v-5M19 5l-6 6M5 19l6-6"/>'),
  play: svg('<path d="M8 5l11 7-11 7z"/>', 16),
  bigPlay: svg('<path d="M8 5l11 7-11 7z"/>', 18),
  pause: svg('<path d="M8 5v14M16 5v14"/>', 16),
  sound: svg('<path d="M5 10v4h3l4 4V6L8 10H5z"/><path d="M16 9.5a3.5 3.5 0 0 1 0 5"/>', 16),
  muted: svg('<path d="M5 10v4h3l4 4V6L8 10H5z"/><path d="M16 10l4 4M20 10l-4 4"/>', 16),
  fill: svg('<path d="M14 5h5v5M10 19H5v-5M19 5l-6 6M5 19l6-6"/>', 16),
  save: svg('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14"/>', 16),
  document: svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>', 16),
  file: svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>'),
  picture: svg('<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M5 17l5-4 4 3 2-2 3 3"/>'),
  video: svg('<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>'),
  open: svg('<path d="M8 16L16 8M10 8h6v6"/>'),
};
const icon = (name, cls = '') => { const span = el('span', { class: `mr-icon ${cls}`.trim(), 'aria-hidden': 'true' }); span.innerHTML = ICONS[name]; return span; };

let gallery = null;
const openViewer = (node, event) => {
  if (event && (event.ctrlKey || event.metaKey) && node.dataset.viewerUrl && node.dataset.viewerSession) {
    import('./chatContent.js').then(m => m.openArtifact(node.dataset.viewerSession, node.dataset.viewerUrl, node.dataset.viewerName, node, { background: true }));
    return;
  }
  (gallery ||= import('./mediaInline.js')).then(m => m.openGallery(node));
};

// -- one picture -----------------------------------------------------------------------------------------------
function picture(item) {
  const img = el('img', { src: item.src, alt: item.name, loading: 'lazy', decoding: 'async', draggable: 'false' });
  const expand = el('span', { class: 'mr-expand', 'aria-hidden': 'true' });
  expand.innerHTML = ICONS.expand;
  const node = el('button', { type: 'button', class: 'mr-picture', 'aria-label': `Open ${item.name} in the viewer`, ...itemData(item) }, [img, expand]);
  img.addEventListener('load', () => {
    node.dataset.ratio = String(img.naturalWidth / Math.max(1, img.naturalHeight));
    node.classList.add('is-loaded');
    node.dispatchEvent(new CustomEvent('mr-measured', { bubbles: true }));
  });
  img.addEventListener('error', () => node.classList.add('is-broken'));
  node.addEventListener('click', event => {
    if (node._choose) node._choose(event); else openViewer(node, event);
  });
  return node;
}

// -- a video: the frame with a round play button, then the 44 px control line ------------------------------------
function video(item) {
  const media = el('video', { src: item.src, preload: 'metadata', playsinline: true, 'aria-label': item.name });
  const big = el('button', { type: 'button', class: 'mr-video-play', 'aria-label': `Play ${item.name}` });
  big.innerHTML = ICONS.bigPlay;
  const labels = isBeforeAfter(item.name)
    ? [el('span', { class: 'mr-video-half is-before', text: 'BEFORE' }), el('span', { class: 'mr-video-half is-after', text: 'AFTER' })] : [];
  const frame = el('div', { class: 'mr-video-frame' }, [media, ...labels, big]);
  const play = el('button', { type: 'button', class: 'mr-ctl', 'aria-label': 'Play' });
  play.innerHTML = ICONS.play;
  const played = el('span', { class: 'mr-track-played' });
  const handle = el('span', { class: 'mr-track-handle' });
  const track = el('span', { class: 'mr-track', role: 'slider', tabindex: '0', 'aria-label': 'Position', 'aria-valuemin': '0', 'aria-valuemax': '0', 'aria-valuenow': '0' }, [played, handle]);
  const time = el('span', { class: 'mr-time', text: playerTime(0, 0) });
  const sound = el('button', { type: 'button', class: 'mr-ctl', 'aria-label': 'Sound off' });
  sound.innerHTML = ICONS.sound;
  const fill = el('button', { type: 'button', class: 'mr-ctl', 'aria-label': 'Fill the screen' });
  fill.innerHTML = ICONS.fill;
  const controls = el('div', { class: 'mr-video-controls' }, [play, track, time, sound, fill]);
  const node = el('figure', { class: 'mr-video', role: 'group', 'aria-label': `Video: ${item.name}`, ...itemData(item) }, [frame, controls]);
  const paint = () => {
    const total = Number.isFinite(media.duration) ? media.duration : 0;
    const at = media.currentTime || 0;
    const part = total ? Math.min(1, at / total) : 0;
    played.style.width = `${part * 100}%`;
    handle.style.left = `${part * 100}%`;
    time.textContent = playerTime(at, total);
    track.setAttribute('aria-valuemax', String(Math.round(total)));
    track.setAttribute('aria-valuenow', String(Math.round(at)));
    const playing = !media.paused && !media.ended;
    node.classList.toggle('is-playing', playing);
    play.innerHTML = playing ? ICONS.pause : ICONS.play;
    play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    sound.innerHTML = media.muted ? ICONS.muted : ICONS.sound;
    sound.setAttribute('aria-label', media.muted ? 'Sound on' : 'Sound off');
  };
  const toggle = () => { if (media.paused || media.ended) media.play().catch(() => {}); else media.pause(); };
  for (const type of ['timeupdate', 'loadedmetadata', 'play', 'pause', 'ended', 'volumechange', 'durationchange']) media.addEventListener(type, paint);
  media.addEventListener('loadedmetadata', () => node.style.setProperty('--mr-video-ratio', String(media.videoWidth / Math.max(1, media.videoHeight) || 16 / 9)));
  media.addEventListener('error', () => node.classList.add('is-broken'));
  big.addEventListener('click', toggle);
  media.addEventListener('click', toggle);
  play.addEventListener('click', toggle);
  sound.addEventListener('click', () => { media.muted = !media.muted; });
  fill.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else (node.requestFullscreen?.() || Promise.resolve()).catch(() => openViewer(node));
  });
  const seekTo = clientX => {
    const box = track.getBoundingClientRect();
    if (!box.width || !Number.isFinite(media.duration)) return;
    media.currentTime = Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * media.duration;
    paint();
  };
  track.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    track.setPointerCapture(event.pointerId); seekTo(event.clientX);
    const move = e => seekTo(e.clientX);
    const up = () => { track.removeEventListener('pointermove', move); track.removeEventListener('pointerup', up); };
    track.addEventListener('pointermove', move); track.addEventListener('pointerup', up);
  });
  track.addEventListener('keydown', event => {
    if (!Number.isFinite(media.duration)) return;
    const step = { ArrowRight: 5, ArrowLeft: -5, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    media.currentTime = Math.min(media.duration, Math.max(0, media.currentTime + step));
  });
  return node;
}

// -- a document: its first page on a tinted backdrop, then name, facts, Save and Open ------------------------------
function documentCard(item, label, { openInPane } = {}) {
  const page = el('div', { class: 'mr-page', 'aria-hidden': 'true' }, [el('div', { class: 'mr-page-lines' }, Array.from({ length: 6 }, () => el('span')))]);
  const preview = el('button', { type: 'button', class: 'mr-doc-preview', 'aria-label': `Open ${item.name}` }, [page]);
  const facts = el('span', { class: 'mr-doc-facts', text: documentFacts({ name: item.name }) });
  const name = el('strong', { class: 'mr-doc-name', text: label && label !== item.name && !/^https?:/.test(label) ? label : item.name });
  const save = el('a', { class: 'mr-ctl mr-doc-save', href: contentURL(item.sessionId, item.url, true), download: item.name, 'aria-label': `Save ${item.name}`, title: 'Save' });
  save.innerHTML = ICONS.save;
  const open = el('button', { type: 'button', class: 'mr-doc-open', text: 'Open' });
  const line = el('div', { class: 'mr-doc-line' }, [icon('document', 'mr-doc-icon'), el('span', { class: 'mr-doc-text' }, [name, facts]), save, open]);
  const node = el('figure', { class: 'mr-doc', role: 'group', 'aria-label': `Document: ${item.name}`, ...itemData(item) }, [preview, line]);
  const show = event => {
    if (event && (event.ctrlKey || event.metaKey) && openInPane) { openInPane(item.sessionId, item.url, item.name, event.currentTarget, { background: true }); return; }
    openViewer(node, event);
  };
  // A middle click opens it beside the chat too, as on the plain file card (mediaInline.js fileCard).
  for (const button of [preview, open]) {
    button.addEventListener('click', show);
    button.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
    button.addEventListener('auxclick', event => { if (event.button !== 1 || !openInPane) return; event.preventDefault(); openInPane(item.sessionId, item.url, item.name, button, { background: true }); });
  }
  drawFirstPage(node, page, facts, item);
  return node;
}

// The first page is drawn once the card comes near the screen: a PDF's real page, a text file's first lines, an
// Office file's opening outline. Anything that cannot be read keeps the grey lines.
function drawFirstPage(node, page, facts, item) {
  const kind = pageKind(item.name);
  if (kind === 'none' || typeof IntersectionObserver === 'undefined') return;
  const watch = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    watch.disconnect();
    const src = contentURL(item.sessionId, item.url);
    if (kind === 'pdf') pdfPage(page, facts, item, src).catch(() => {});
    else if (kind === 'text') fetch(src).then(res => res.ok ? res.text() : '').then(text => textPage(page, text, item.name)).catch(() => {});
    else fetch(`/api/chat/artifacts/office?${new URLSearchParams({ session_id: item.sessionId, url: item.url })}`)
      .then(res => res.ok ? res.json() : null).then(data => officePage(page, data, item.name)).catch(() => {});
  }, { rootMargin: '400px' });
  watch.observe(node);
}

async function pdfPage(page, facts, item, src) {
  const pdfjs = await import('./vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/static/js/vendor/pdf.worker.mjs';
  const pdf = await pdfjs.getDocument({ url: src, isEvalSupported: false, enableXfa: false,
    standardFontDataUrl: '/static/js/vendor/pdf-assets/standard_fonts/', wasmUrl: '/static/js/vendor/pdf-assets/wasm/' }).promise;
  facts.textContent = documentFacts({ name: item.name, pages: pdf.numPages });
  const first = await pdf.getPage(1);
  const natural = first.getViewport({ scale: 1 });
  const scale = Math.min(3, (400 * Math.min(2, devicePixelRatio || 1)) / natural.width);
  const viewport = first.getViewport({ scale });
  const canvas = el('canvas', { class: 'mr-page-canvas', width: String(Math.floor(viewport.width)), height: String(Math.floor(viewport.height)) });
  await first.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  page.replaceChildren(canvas);
  page.classList.add('is-drawn');
  pdf.destroy?.();
}

function textPage(page, text, name) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 14);
  if (!lines.length) return;
  const [first, ...rest] = lines;
  const title = first.replace(/^#+\s*/, '') || name;
  page.replaceChildren(el('strong', { class: 'mr-page-title', text: title.slice(0, 80) }),
    ...rest.map(line => el('p', { class: /^#+\s/.test(line) ? 'mr-page-head' : '', text: line.replace(/^#+\s*|^[-*]\s+/g, '').slice(0, 120) })));
  page.classList.add('is-drawn');
}

function officePage(page, data, name) {
  if (!data) return;
  const texts = [];
  const walk = value => {
    if (texts.length > 14 || value == null) return;
    if (typeof value === 'string') { if (value.trim()) texts.push(value.trim()); return; }
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value === 'object') for (const key of ['title', 'heading', 'text', 'paragraphs', 'blocks', 'slides', 'sheets', 'rows', 'cells', 'items']) if (key in value) walk(value[key]);
  };
  walk(data);
  textPage(page, [name.replace(/\.[a-z0-9]+$/i, ''), ...texts].join('\n'), name);
}

// -- a file that is not shown: a gold link in the text -------------------------------------------------------------
function fileLink(item, label, { openInPane } = {}) {
  const kind = item.kind === 'image' ? 'picture' : item.kind === 'video' ? 'video' : 'file';
  const text = label && !/^https?:/.test(label) ? label : item.name;
  const node = el('a', { class: 'mr-link', href: contentURL(item.sessionId, item.url), role: 'button', ...itemData(item) }, [icon(kind), el('span', { text })]);
  node.addEventListener('click', event => {
    event.preventDefault();
    if ((event.ctrlKey || event.metaKey) && openInPane) openInPane(item.sessionId, item.url, item.name, node, { background: true });
    else openViewer(node, event);
  });
  node.addEventListener('auxclick', event => { if (event.button !== 1 || !openInPane) return; event.preventDefault(); openInPane(item.sessionId, item.url, item.name, node, { background: true }); });
  return node;
}

// One node per linked file. `label` is the link's words; a link whose words differ from the file's name and sit in
// a sentence ("Concept art, full size") stays a gold link to that file instead of drawing it again.
export function replyMediaNode(item, label, { reuse = null, used = null, inline = false, openInPane = null } = {}) {
  const key = `mr ${item.kind} ${item.url} ${inline ? 'link' : 'show'}`;
  const kept = reuse?.get(key);
  if (kept && !used?.has(key)) { used?.add(key); return kept; }
  let node;
  if (inline) node = fileLink(item, label, { openInPane });
  else if (item.kind === 'image') node = picture(item);
  else if (item.kind === 'video') node = video(item);
  else if (item.kind === 'audio') node = null;   // audio keeps today's player (mediaInline.js)
  else if (isDocument(item.name)) node = documentCard(item, label, { openInPane });
  else node = fileLink(item, label, { openInPane });
  if (node && reuse && !used?.has(key)) { reuse.set(key, node); used?.add(key); }
  return node;
}

// A picture link written inside a sentence stays a link; one on its own line (or a Markdown picture) is shown.
export function linkIsInline(node) {
  if (node.tagName === 'IMG') return false;
  const block = node.parentElement;
  if (!block) return false;
  const words = [...block.childNodes].filter(child => child !== node && (child.nodeType === Node.TEXT_NODE ? child.textContent.trim() : child.nodeName !== 'BR'));
  return words.length > 0 && words.some(child => child.nodeType === Node.TEXT_NODE ? /[a-z]{3}/i.test(child.textContent) : !child.matches?.('a, .mr-link'));
}

// The copies the viewer's tools made of this picture follow it (services/chat_media_edits.py).
export function copiesAfter(item) {
  return copiesOf(mediaCopies(item.sessionId), item.url).map(copy => ({ kind: 'image', name: copy.name, url: copy.url, sessionId: item.sessionId,
    src: contentURL(item.sessionId, copy.url), copy: copy.tool }));
}

// -- arranging a painted reply -------------------------------------------------------------------------------------
const SHOWN = '.mr-picture, .mr-video, .mr-doc, .media-card-audio';
const isBlank = node => node.nodeType === Node.TEXT_NODE ? !node.textContent.trim() : node.nodeName === 'BR';
const isPicture = node => node?.classList?.contains('mr-picture');

function pictureGroup(pictures, state) {
  const kind = groupKind(pictures.length);
  if (kind === 'single') return el('figure', { class: 'mr-group is-single' }, [el('div', { class: 'mr-frame' }, pictures)]);
  if (kind === 'pair') {
    const frame = el('div', { class: 'mr-frame mr-pair' }, pictures);
    const group = el('figure', { class: 'mr-group is-pair' }, [frame]);
    const shape = () => { frame.dataset.shape = pairShape(Number(pictures[0].dataset.ratio), Number(pictures[1].dataset.ratio)); };
    shape();
    frame.addEventListener('mr-measured', shape);
    return group;
  }
  // Three or more: the chosen one large, every picture as a thumbnail beside it (the chosen with a gold ring).
  const key = pictures.map(p => p.dataset.viewerUrl || p.dataset.viewerSrc).join('|');
  if (!state.has(key)) state.set(key, { chosen: 0 });
  const memo = state.get(key);
  const large = el('button', { type: 'button', class: 'mr-large' }, [el('img', { alt: '', draggable: 'false', decoding: 'async' })]);
  const expand = el('span', { class: 'mr-expand', 'aria-hidden': 'true' });
  expand.innerHTML = ICONS.expand;
  large.append(expand);
  const thumbs = el('div', { class: 'mr-thumbs', role: 'group', 'aria-label': `${pictures.length} pictures` }, pictures);
  const paint = () => {
    const chosen = pictures[memo.chosen] || pictures[0];
    const img = large.querySelector('img');
    const src = chosen.querySelector('img')?.getAttribute('src') || '';
    if (img.getAttribute('src') !== src) img.setAttribute('src', src);
    img.alt = chosen.dataset.viewerName || '';
    large.setAttribute('aria-label', `Open ${chosen.dataset.viewerName || 'the picture'} in the viewer`);
    pictures.forEach((p, i) => { p.setAttribute('aria-pressed', String(i === memo.chosen)); p.setAttribute('aria-label', `Show ${p.dataset.viewerName}`); });
  };
  pictures.forEach((p, i) => { p._choose = () => { memo.chosen = i; paint(); }; });
  large.addEventListener('click', event => openViewer(pictures[memo.chosen] || pictures[0], event));
  paint();
  return el('figure', { class: 'mr-group is-thumbs' }, [el('div', { class: 'mr-thumbs-row' }, [large, thumbs])]);
}

// Shown things leave the paragraph they were written in; a run of pictures becomes one group at the first one's
// place, with an italic line right after it as its caption. Paragraphs of nothing but file links become a link row.
export function arrangeReply(fragment, state = new Map()) {
  const shown = [...fragment.querySelectorAll(SHOWN)];
  const lifted = new Map();
  for (const node of shown) {
    let block = node;
    while (block.parentNode && block.parentNode !== fragment) block = block.parentNode;
    if (block === node) continue;
    const anchor = lifted.get(block) || block;
    anchor.after(node); lifted.set(block, node);
    if ([...block.childNodes].every(isBlank)) block.remove();
  }
  for (const node of [...fragment.childNodes]) if (isPicture(node)) node._choose = null;
  let run = [];
  const flush = () => {
    const pictures = run.filter(isPicture); run = [];
    if (!pictures.length) return;
    const place = document.createComment('pictures');
    pictures[0].before(place);
    const group = pictureGroup(pictures, state);
    place.replaceWith(group);
    let next = group.nextSibling;
    while (next && isBlank(next)) next = next.nextSibling;
    if (next?.nodeName === 'P' && next.childNodes.length === 1 && next.firstChild.nodeName === 'EM') {
      group.append(el('figcaption', { class: 'mr-caption', text: next.textContent.trim() }));
      next.remove();
    }
  };
  for (const node of [...fragment.childNodes]) {
    if (isPicture(node)) run.push(node);
    else if (run.length && isBlank(node)) run.push(node);
    else flush();
  }
  flush();
  for (const block of fragment.querySelectorAll('p')) {
    if (block.querySelector('.mr-link') && [...block.childNodes].every(child => isBlank(child) || child.classList?.contains('mr-link') || /^[\s·|,]*$/.test(child.textContent || ''))) {
      block.classList.add('mr-links');
      for (const child of [...block.childNodes]) if (!child.classList?.contains('mr-link')) child.remove();
    }
  }
}

