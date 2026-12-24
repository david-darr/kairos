// 2.4.0 Studio: a video as Chat, Shot plan and Timeline (Designs/Studio - Editor/spec.md, approved 2026-12-15),
// behind the studio_editor_v2 feature. The editor (tabs/studio/view.js editor()) keeps its state, saving, undo,
// playback and every form; this module draws the approved shell around them: the top line, the three sections, the
// prompt bar under each, and the right panel (the video in Chat, the inspector elsewhere).
import { el } from './api.js';

const PATHS = {
  back: '<path d="M14.5 6l-6 6 6 6"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  plan: '<path d="M9 7h10M9 12h10M9 17h10M5 7h.01M5 12h.01M5 17h.01"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  undo: '<path d="M8 6L4 10l4 4"/><path d="M4 10h10a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="M16 6l4 4-4 4"/><path d="M20 10H10a5 5 0 0 0 0 10h3"/>',
  compare: '<rect x="3" y="5" width="8" height="14" rx="2"/><rect x="13" y="5" width="8" height="14" rx="2"/>',
  delivery: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="M9 12l2.2 2.2L15 10.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="2.4"/>',
  start: '<path d="M6 5v14M19 5l-9 7 9 7z"/>',
  frameBack: '<path d="M15 6l-7 6 7 6z"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  frameForward: '<path d="M9 6l7 6-7 6z"/>',
  end: '<path d="M18 5v14M5 5l9 7-9 7z"/>',
  loop: '<path d="M17 3l3 3-3 3"/><path d="M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3"/><path d="M20 13v2a3 3 0 0 1-3 3H4"/>',
  sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/>',
  guides: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h10v6H7z" stroke-dasharray="2 2"/>',
  note: '<path d="M5 5h14v10H10l-5 4z"/>',
  trim: '<path d="M7 4v16M17 4v16M3 12h4M17 12h4M10 9l-3 3 3 3M14 9l3 3-3 3"/>',
  split: '<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="M8 8.5L20 17M8 15.5L20 7"/>',
  replace: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/>',
  chapter: '<path d="M6 21V4M6 5h11l-2 4 2 4H6"/>',
  zoomOut: '<path d="M5 12h14"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  voice: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 16l5-5 4 4 3-3 4 4"/><circle cx="9" cy="9.5" r="1.3"/>',
  sparkle: '<path d="M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z"/>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  delete: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 19h14"/>',
  upload: '<path d="M12 20V9M7 14l5-5 5 5M5 5h14"/>',
};

export function icon(name, size = 16) {
  const node = el('span', { class: 'stv-i', 'aria-hidden': 'true' });
  node.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ''}</svg>`;
  return node;
}

// Buttons in the board's four shapes: a quiet icon square, an outlined button, the gold button and a 28 px pill.
function act(node, action, report) {
  if (action) node.addEventListener('click', async event => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(event); } catch (error) { report?.(error); } finally { if (node.isConnected) node.disabled = false; }
  });
  return node;
}
export function makeButtons(report) {
  return {
    iconBtn: (name, label, action, extra = {}) => act(el('button', { type: 'button', class: 'stv-icon', 'aria-label': label, title: label, ...extra }, [icon(name)]), action, report),
    outline: (label, action, { glyph, ...extra } = {}) => act(el('button', { type: 'button', class: 'stv-btn', ...extra }, [...(glyph ? [icon(glyph)] : []), el('span', { text: label })]), action, report),
    gold: (label, action, { glyph, ...extra } = {}) => act(el('button', { type: 'button', class: 'stv-btn stv-gold', ...extra }, [...(glyph ? [icon(glyph)] : []), el('span', { text: label })]), action, report),
    wide: (label, action, { glyph, gold = false, ...extra } = {}) => act(el('button', { type: 'button', class: 'stv-wide' + (gold ? ' stv-gold' : ''), ...extra }, [...(glyph ? [icon(glyph)] : []), el('span', { text: label })]), action, report),
    pill: (label, on, action, extra = {}) => act(el('button', { type: 'button', class: 'stv-pill', 'aria-pressed': String(!!on), text: label, ...extra }), action, report),
  };
}

// A label and its value on one line, with a hairline above all but the first.
export function row(label, ...value) {
  return el('div', { class: 'stv-row' }, [el('span', { class: 'stv-row-label', text: label }), el('span', { class: 'stv-row-value' }, value)]);
}
export function stepper(label, value, step, onChange) {
  const out = el('span', { class: 'stv-step-value', text: String(value) });
  const go = sign => onChange(sign);
  return el('span', { class: 'stv-stepper', role: 'group', 'aria-label': label }, [
    el('button', { type: 'button', 'aria-label': `Less ${label.toLowerCase()}`, text: '-', onclick: () => go(-step) }), out,
    el('button', { type: 'button', 'aria-label': `More ${label.toLowerCase()}`, text: '+', onclick: () => go(step) })]);
}
// A 96 px gold slider with its value beside it; the range input stays a real control for keys and screen readers.
export function slider(label, value, { min, max, step, words }, onInput) {
  const input = el('input', { type: 'range', class: 'stv-range', min, max, step, value, 'aria-label': label });
  input.value = value;
  const out = el('span', { class: 'stv-range-value', text: words(value) });
  const paint = () => input.style.setProperty('--fill', ((Number(input.value) - min) / (max - min) * 100) + '%');
  input.addEventListener('input', () => { paint(); out.textContent = words(Number(input.value)); onInput(Number(input.value)); });
  paint();
  return [input, out];
}
export function toggle(label, on, onChange) {
  const node = el('button', { type: 'button', role: 'switch', class: 'stv-switch', 'aria-checked': String(!!on), 'aria-label': label }, [el('span')]);
  node.addEventListener('click', () => { const next = node.getAttribute('aria-checked') !== 'true'; node.setAttribute('aria-checked', String(next)); onChange(next); });
  return node;
}
// The Kip mark: two short bars on a pale disc (the board's mark, the same as the sidebar's).
export function kipMark(size = 24) { return el('span', { class: 'stv-mark', 'aria-hidden': 'true', style: `--mark:${size}px` }, [el('span'), el('span')]); }

const pad2 = n => String(n).padStart(2, '0');
export function clockText(t) { const s = Math.max(0, Math.round(Number(t) || 0)); return `${Math.floor(s / 60)}:${pad2(s % 60)}`; }
// The transport's time: whole seconds and frames, "0:15.18".
export function frameClock(t, fps = 30) { const whole = Math.floor(Math.max(0, t) + 1e-6), f = Math.floor((Math.max(0, t) - whole) * fps + 1e-6); return `${Math.floor(whole / 60)}:${pad2(whole % 60)}.${pad2(f)}`; }

// A frame for a shot: its thumbnail when it comes, a quiet fill until then.
export function frame(src, { ratio = '16 / 9', badge = '', cls = '' } = {}) {
  const node = el('span', { class: 'stv-frame ' + cls, 'aria-hidden': 'true', style: `aspect-ratio:${ratio}` });
  if (src) node.style.backgroundImage = `url("${src}")`;
  if (badge) node.append(el('span', { class: 'stv-badge', text: badge }));
  return node;
}
export const pad = n => String(n).padStart(2, '0');

// "Shot" for "beat" in every label (David, 2026-12-15): the editor's own forms still say beat, so the shell rewrites
// their text, labels, titles and placeholders where it shows them.
const WORDS = [[/\bBeats\b/g, 'Shots'], [/\bbeats\b/g, 'shots'], [/\bBeat\b/g, 'Shot'], [/\bbeat\b/g, 'shot'], [/\bKairos's\b/g, "Kip's"]];
const reword = text => WORDS.reduce((t, [from, to]) => t.replace(from, to), text);
export function shotWords(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (/beat|Kairos's/i.test(node.nodeValue)) node.nodeValue = reword(node.nodeValue);
  for (const node of root.querySelectorAll('[aria-label],[title],[placeholder]')) for (const name of ['aria-label', 'title', 'placeholder']) {
    const value = node.getAttribute(name);
    if (value && /beat|Kairos's/i.test(value)) node.setAttribute(name, reword(value));
  }
}
