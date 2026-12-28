// The dock on Kip's page (2.4.0, Designs/Kip "Kairos Kip", host feature kip_page): what Kip has going.
// A small vertical card at the right edge of the conversation, centred: Kip's face with the count of running things, then one round
// mark per piece of work with a status dot (working, needs you, done). Pressing it opens "Kip has going" beside it: the title, who has
// it, and the time or state; picking one opens it in the right side card. Empty: only the face, no count. Hidden under 700 px of page
// width (More has the same list then) and until Kip's setup is done. The data is /api/front-desk/work (dockItems in kipPageModel.js).
// Styles: ../css/kip-page.css.
import { h } from './botsUi.js';
import { agentAvatar } from './agentAvatar.js';
import { dockItems } from './kipPageModel.js';

const SVG = 'viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICONS = {
  kip: `<svg ${SVG}><path d="M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z"/></svg>`,
  bot: `<svg ${SVG}><circle cx="9" cy="9" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M15 5.5a3 3 0 0 1 0 6M17 19a5 5 0 0 0-2-4"/></svg>`,
};
const icon = (name, className) => { const span = h('span', { class: className, 'aria-hidden': 'true' }); span.innerHTML = ICONS[name]; return span; };
const sharedApi = async (...args) => (await import('./api.js')).api(...args);
export const DOCK_MIN_WIDTH = 700;

// host: the page node the dock floats in (position: relative). options: { api, kipName(), kipAgent(), ready(), openWork(taskId, opener), onItems(list) }.
export function mountKipDock(host, { api = sharedApi, kipName = () => 'Kip', kipAgent = () => null, ready = () => true, openWork, onItems } = {}) {
  const menu = h('div', { class: 'kd-menu', role: 'menu', 'aria-label': `${kipName()} has going`, hidden: true });
  const face = h('button', { type: 'button', class: 'kd-face rd-press', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const marks = h('div', { class: 'kd-marks' });
  const card = h('div', { class: 'kd-card', role: 'group', 'aria-label': `What ${kipName()} has going` }, [face, marks]);
  const dock = h('div', { class: 'kd-dock', hidden: true }, [menu, card]);
  host.append(dock);
  let list = { items: [], running: 0 }, disposed = false, timer = 0, faceKey = '', watched = null;

  const close = ({ focus = false } = {}) => {
    if (menu.hidden) return;
    menu.hidden = true; face.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (focus) face.focus();
  };
  const outside = event => { if (!dock.contains(event.target)) close(); };
  const open = () => {
    if (!list.items.length) return;
    menu.hidden = false; face.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    menu.querySelector('.kd-row')?.focus();
  };
  const pick = (id, opener) => { close(); openWork?.(id, opener || face); };
  face.addEventListener('click', () => (menu.hidden ? open() : close()));
  dock.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) { event.stopPropagation(); close({ focus: true }); return; }
    if (menu.hidden || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const rows = [...menu.querySelectorAll('.kd-row')], at = rows.indexOf(document.activeElement);
    rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
    event.preventDefault();
  });

  // Drawn again every few seconds while something runs: the keyboard stays on the same piece of work, or on what took its place.
  const focusedAt = () => {
    const at = document.activeElement, box = [menu, marks].find(part => part.contains(at)), id = at?.dataset?.taskId;
    if (!box || !id) return null;
    const place = [...box.querySelectorAll('[data-task-id]')].indexOf(at);
    return () => { const now = [...box.querySelectorAll('[data-task-id]')]; (now.find(row => row.dataset.taskId === id) || now[Math.min(place, now.length - 1)])?.focus({ preventScroll: true }); };
  };
  const paint = () => {
    const refocus = focusedAt();
    const agent = kipAgent();
    const key = JSON.stringify([agent?.avatar, agent?.avatar_image]);
    if (agent && key !== faceKey) { faceKey = key; face.replaceChildren(h('span', { class: 'kd-face-img' }, [agentAvatar(agent, 22)])); }
    face.querySelector('.kd-count')?.remove();
    if (list.running) face.append(h('span', { class: 'kd-count', 'aria-hidden': 'true', text: list.running > 9 ? '9+' : String(list.running) }));
    face.setAttribute('aria-label', list.running ? `${kipName()} · ${list.running} running` : `${kipName()} · nothing running`);
    face.disabled = !list.items.length;
    marks.replaceChildren(...list.items.map(item => h('button', { type: 'button', class: 'kd-mark', 'aria-label': `${item.title}, ${item.tail}`, title: item.title,
      'data-status': item.status, 'data-task-id': item.id, onclick: event => pick(item.id, event.currentTarget) }, [
      h('span', { class: 'kd-ring' }, [icon(item.bot ? 'bot' : 'kip', 'kd-ring-icon')]), h('span', { class: 'kd-dot', 'aria-hidden': 'true' })])));
    menu.setAttribute('aria-label', `${kipName()} has going`); card.setAttribute('aria-label', `What ${kipName()} has going`);   // a name given meanwhile
    menu.replaceChildren(h('span', { class: 'kd-menu-head', text: `${kipName()} has going` }), ...list.items.map(item => h('button', { type: 'button', class: 'kd-row', role: 'menuitem',
      'data-status': item.status, 'data-task-id': item.id, onclick: event => pick(item.id, event.currentTarget) }, [
      icon(item.bot ? 'bot' : 'kip', 'kd-row-icon'),
      h('span', { class: 'kd-row-text' }, [h('span', { class: 'kd-row-title', text: item.title }), h('span', { class: 'kd-row-who', text: item.who })]),
      h('span', { class: 'kd-row-tail', text: item.tail })])));
    if (!list.items.length) close(); else refocus?.();
  };
  // Under 700 px it hides (the spec); it also hides where it would cover the conversation's column ("nothing overlaps"), as when the side card is open.
  const fits = () => {
    const box = host.getBoundingClientRect();
    if (box.width < DOCK_MIN_WIDTH) return false;
    const log = host.querySelector('.bots-log');
    if (!log) return true;
    if (log !== watched) { watched = log; sized.observe(log); }
    const edge = log.getBoundingClientRect().right - (parseFloat(getComputedStyle(log).paddingRight) || 0);
    return edge <= box.right - 8 - 42 - 8;
  };
  const place = () => { dock.hidden = !ready() || !fits(); if (dock.hidden) close(); };
  const refresh = async () => {
    clearTimeout(timer);
    if (disposed) return;
    try {
      const work = await api('/api/front-desk/work', { cache: 'no-store', toast: false });
      if (disposed) return;
      list = dockItems(work, kipName());
      paint(); place(); onItems?.(list);
    } catch { /* The dock keeps what it last showed; the next read tries again. */ }
    clearTimeout(timer);   // reads can overlap (the timer's and a change to Kip): one next read, whichever ends last
    if (!disposed) timer = setTimeout(refresh, list.running ? 5000 : 20000);
  };
  const sized = new ResizeObserver(place);
  sized.observe(host);
  paint(); refresh();
  return {
    node: dock, refresh, list: () => list,
    dispose() { disposed = true; clearTimeout(timer); sized.disconnect(); close(); dock.remove(); },
  };
}
