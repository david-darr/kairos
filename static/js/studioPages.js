// Studio 2.4's page frame (Codex's "Studio 2.4 - Neutral" layout, and the screens drawn after it): a breadcrumb row
// with the page's two actions, the page title and its one-line summary, the main column, and the panel on the right
// with its rows and its two buttons at the foot. Create, the Library, the Shot plan, Compare cuts and the Delivery
// check all use it, so they line up and collapse the same way (studio-pages.css).
import { el } from './api.js';

let styles;
export function loadPageStyles() {
  styles ||= new Promise(resolve => {
    const link = el('link', { rel: 'stylesheet', href: '/static/css/studio-pages.css' });
    link.addEventListener('load', () => resolve(), { once: true }); link.addEventListener('error', () => resolve(), { once: true });
    document.head.append(link);
  });
  return styles;
}

// el() sets attributes only: the fixed icons below go in as markup through this one helper.
export function icon(name, attrs = {}) {
  const node = el('span', { 'aria-hidden': 'true', class: 'stu-icon', ...attrs });
  node.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return node;
}
const ICONS = {
  film: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  style: '<rect x="3" y="6" width="8" height="12" rx="2"/><path d="M14 9a3 3 0 1 1 0 6"/><path d="M19 9a3 3 0 1 1 0 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1"/><path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  model: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16"/>',
  library: '<path d="M5 4v16M9 4v16M13 5l5 15"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  shots: '<path d="M9 7h11M9 12h11M9 17h11M4 7h1M4 12h1M4 17h1"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>',
  redo: '<path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20 4v5h-5"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8"/><path d="M4 4v5h5M12 8v4l3 2"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
  sort: '<path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  save: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  brush: '<path d="M4 20c3 0 4-2 4-4l9-11 3 3-11 9c-2 0-4 1-5 3z"/>',
  doc: '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h3"/>',
  folder: '<path d="M4 7h6l2 2h8v9H4z"/>',
  expand: '<path d="M5 10V5h5M19 14v5h-5M5 5l6 6M19 19l-6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  // The prompt bar's knobs (2.4.0 prompt bar mockup): Style's star and Format's frame.
  star: '<path d="M12 3l2.2 5.6L20 9.5l-4.5 3.8 1.4 5.7L12 16l-4.9 3 1.4-5.7L4 9.5l5.8-.9z"/>',
  format: '<rect x="4" y="6" width="16" height="12" rx="2"/><path d="M8 10h3M13 14h3"/>',
};

// A JSON call that keeps a refusal's structured detail (api() flattens it to text): a 409's current draft or version.
export async function call(path, method = 'GET', body) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null; try { data = await res.json(); } catch { /* an empty body */ }
  if (!res.ok) {
    const detail = data?.detail;
    const error = new Error(detail?.message || (typeof detail === 'string' ? detail : Array.isArray(detail) ? detail.map(d => d.msg).join(' ') : res.statusText));
    error.status = res.status; error.current = detail?.current; error.currentVersion = detail?.current_version;
    throw error;
  }
  return data;
}

// Which of Studio's 2.4.0 parts are on here (tabs/studio/routes.py /features). Off, or an older Kairos: all false.
// A failed read counts as off and is asked again.
let featureRead;
export function studioFeatures() {
  featureRead ||= call('/api/tab-studio/features').catch(error => { if (error.status !== 404) featureRead = null; return {}; });
  return featureRead;
}

export function button(label, action, { primary = false, glyph = null, ...attrs } = {}) {
  const node = el('button', { type: 'button', class: 'stu-btn' + (primary ? ' stu-primary' : ''), ...attrs }, [...(glyph ? [icon(glyph)] : []), label]);
  if (action) node.addEventListener('click', async () => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(); } finally { if (node.isConnected) node.disabled = false; }
  });
  return node;
}

// A row of the right panel: its icon in a square, a title and a note under it; a button when it does something.
export function row(glyph, title, note, action, attrs = {}) {
  const node = el(action ? 'button' : 'div', { class: 'stu-row', ...(action ? { type: 'button' } : {}), ...attrs },
    [icon(glyph, { class: 'stu-icon stu-row-icon' }), el('span', { class: 'stu-row-text' }, [el('strong', { text: title }), el('span', { class: 'stu-row-note', text: note })])]);
  if (action) node.addEventListener('click', action);
  return node;
}

// A small menu under its button: one choice, Escape or a click outside closes it and focus goes back to the button.
export function menu(anchor, label, items, onPick) {
  document.querySelector('.stu-menu')?.remove();
  const list = el('div', { class: 'stu-menu', role: 'menu', 'aria-label': label });
  const close = () => { list.remove(); removeEventListener('pointerdown', outside, true); anchor.setAttribute('aria-expanded', 'false'); anchor.focus(); };
  const outside = event => { if (!list.contains(event.target) && event.target !== anchor) close(); };
  for (const item of items) {
    if (item.heading) { list.append(el('div', { class: 'stu-menu-heading', role: 'presentation', text: item.heading })); continue; }
    const choice = el('button', { type: 'button', role: 'menuitemradio', class: 'stu-menu-item', 'aria-checked': String(!!item.on), disabled: !!item.disabled },
      [el('span', { text: item.name }), item.note ? el('span', { class: 'stu-menu-note', text: item.note, ...(item.noteTone ? { 'data-tone': item.noteTone } : {}) }) : '']);
    choice.addEventListener('click', () => { close(); onPick(item); });
    list.append(choice);
  }
  list.addEventListener('keydown', event => {
    const rows = [...list.querySelectorAll('.stu-menu-item:not([disabled])')], at = rows.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus(); }
  });
  anchor.after(list); anchor.setAttribute('aria-expanded', 'true');
  addEventListener('pointerdown', outside, true);
  (list.querySelector('[aria-checked=true]:not([disabled])') || list.querySelector('.stu-menu-item:not([disabled])'))?.focus();
}

/**
 * The page: { crumb, actions: [buttons], title, meta, main: [nodes], side: { title, rows: [nodes or groups], note, foot: [buttons] } }.
 * Returns { node, main, side, setMeta(text) }. A side group is an array of rows, drawn with a line under it.
 */
export function page({ crumb, actions = [], title, meta = '', main = [], side = null, label = crumb }) {
  const metaLine = el('p', { class: 'stu-meta', text: meta });
  const mainNode = el('section', { class: 'stu-page-main', 'aria-label': label }, [
    el('header', { class: 'stu-top' }, [
      el('nav', { class: 'stu-crumbs', 'aria-label': 'Studio' }, [el('span', { text: 'Studio' }), el('span', { 'aria-hidden': 'true', text: '/' }), el('strong', { 'aria-current': 'page', text: crumb })]),
      el('div', { class: 'stu-top-actions' }, actions)]),
    ...(title ? [el('h1', { class: 'stu-page-title', text: title }), metaLine] : []),
    ...main]);
  const sideNode = el('aside', { class: 'stu-side', 'aria-label': side?.title || 'Details' });
  const node = el('div', { class: 'stu-page' + (side ? '' : ' stu-page-wide') }, [mainNode, ...(side ? [sideNode] : [])]);
  const drawSide = next => {
    if (!next) return;
    sideNode.setAttribute('aria-label', next.title || 'Details');
    sideNode.replaceChildren(
      el('div', { class: 'stu-side-head' }, [next.lead || el('h2', { class: 'stu-side-title', text: next.title })]),
      ...(next.rows || []).map(group => Array.isArray(group) ? el('div', { class: 'stu-rows' }, group) : group),
      el('div', { class: 'stu-side-foot' }, [...(next.note ? [el('p', { class: 'stu-side-note', text: next.note })] : []), ...(next.foot || [])]));
  };
  drawSide(side);
  return { node, main: mainNode, side: sideNode, drawSide, setMeta: text => { metaLine.textContent = text; } };
}

export const clock = s => { const n = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
export const secondsText = s => `${Number.isInteger(Math.round(s * 10) / 10) ? Math.round(s) : (Math.round(s * 10) / 10).toFixed(1)} s`;
export const pad2 = n => String(n).padStart(2, '0');
export function ago(epochSeconds) {
  const minutes = Math.round((Date.now() / 1000 - epochSeconds) / 60);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  if (minutes < 60 * 48) return 'yesterday';
  return new Date(epochSeconds * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
// A picture the server sent as base64 (a compare frame): PNG or JPEG, by its first bytes.
export const dataPicture = b64 => b64 ? `data:${b64.startsWith('/9j') ? 'image/jpeg' : 'image/png'};base64,${b64}` : '';

// A picture full size, in a dialog that Escape closes.
export function showPicture(src, caption) {
  const dialog = el('dialog', { class: 'stu-lightbox', 'aria-label': caption });
  dialog.append(el('div', { class: 'stu-lightbox-head' }, [el('strong', { text: caption }), el('button', { type: 'button', class: 'stu-btn', text: 'Close', onclick: () => dialog.close() })]),
    el('img', { src, alt: caption }));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog); dialog.showModal();
}
