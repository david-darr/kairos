// The popup family's small helper (2026-11-24, chat popups). redesign-parts.css draws the parts (.rd-menu, .rd-menu-row,
// .rd-panel and their pieces); this file gives every popup the same behaviour, so each one does not keep its own copy:
//
//   menuRow()      a row: icon, label, hint, and a check or chevron at the end.
//   menuKeys()     arrow keys, Home and End move between rows; Escape closes and focus returns to the opener; Tab closes.
//   trapTab()      Tab and Shift+Tab stay inside a modal panel (a dialog, a sheet) and never reach the page behind it.
//   panelHead()    a panel's header: title, a line under it, actions, and the close button.
//   iconButton()   the round hairline button used in headers.
//   restoreFocus() send focus back to the control that opened a popup, if focus was inside it or nowhere.
import { el } from './api.js';
import { ICONS } from './icons.js';

const ROWS = '.rd-menu-row, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], .overflow-menu-item, .model-picker-item, .custom-select-item, .context-menu-item';
const FOCUSABLE = 'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const shown = node => node.getClientRects().length > 0 && !node.closest('[hidden], .hidden, [inert]');

/** The controls a person can reach with Tab inside `root`, in order. */
export const tabStops = root => [...root.querySelectorAll(FOCUSABLE)].filter(node => !node.disabled && shown(node) && node.tabIndex >= 0);

/** The rows an arrow key moves between inside a menu. */
export const menuRows = menu => [...menu.querySelectorAll(ROWS)].filter(node => !node.disabled && node.getAttribute('aria-disabled') !== 'true' && shown(node));

/** The element focus should go back to: what had focus when a popup opened, if it is a real control. */
export function openerNow() {
  const node = document.activeElement;
  return node && node !== document.body && node !== document.documentElement && node.isConnected ? node : null;
}

/** Return focus to `opener` when focus is inside `popup` or has nowhere to be (the popup's own button just went away). */
export function restoreFocus(opener, popup = null) {
  if (!opener?.isConnected || !shown(opener)) return false;
  const active = document.activeElement;
  const lost = !active || active === document.body || active === document.documentElement;
  if (!lost && !(popup && popup.contains(active))) return false;
  opener.focus({ preventScroll: true });
  return true;
}

/** One menu row. `end` is 'check' (drawn from aria-checked), 'chevron', or a node. */
export function menuRow({ icon = '', label, hint = '', end = '', onclick, role = '', className = '', checked = null, disabled = false } = {}) {
  const row = el('button', { type: 'button', class: `rd-menu-row${className ? ' ' + className : ''}`, disabled });
  if (typeof onclick === 'function') row.addEventListener('click', onclick);
  if (role) row.setAttribute('role', role);
  if (checked !== null) row.setAttribute('aria-checked', String(checked));
  if (icon) row.insertAdjacentHTML('afterbegin', icon);
  const text = el('span', { class: 'rd-menu-text' }, [el('strong', { text: label })]);
  if (hint) text.append(el('small', { text: hint }));
  row.append(text);
  if (end === 'chevron') row.append(el('span', { class: 'rd-menu-end rd-menu-chevron', 'aria-hidden': 'true' }));
  else if (end && typeof end !== 'string') row.append(end);
  return row;
}

/**
 * Keyboard for a menu: ArrowDown and ArrowUp (and Home, End) step through its rows, Escape closes it and puts focus back on
 * the button that opened it, and Tab closes it and carries on to the next control. Returns a function that removes it.
 * `close` hides the menu; `opener` is a node or a function that returns one (the menu may be opened from different places).
 */
export function menuKeys(menu, { close, opener, rows = menuRows, typing = 'textarea, [contenteditable]' } = {}) {
  const onKey = event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const list = rows(menu);
    const at = list.indexOf(document.activeElement);
    // Arrow keys belong to a field where they move the caret; Home and End to any text input.
    const blocked = !!event.target.matches?.(typing), isField = !!event.target.matches?.('input, textarea, [contenteditable]');
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      const back = typeof opener === 'function' ? opener() : opener;
      close?.();
      if (back?.isConnected) back.focus({ preventScroll: true });
    } else if (event.key === 'Tab') {
      // Tab leaves the menu: it closes, and focus carries on from the control that opened it.
      const back = typeof opener === 'function' ? opener() : opener;
      close?.();
      if (back?.isConnected) back.focus({ preventScroll: true });
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && list.length && !blocked) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      list[at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length].focus();
    } else if ((event.key === 'Home' || event.key === 'End') && list.length && !isField) {
      event.preventDefault();
      list[event.key === 'Home' ? 0 : list.length - 1].focus();
    }
  };
  menu.addEventListener('keydown', onKey);
  return () => menu.removeEventListener('keydown', onKey);
}

/** Keep Tab and Shift+Tab inside `panel` while it is open. Returns a function that removes it. */
export function trapTab(panel) {
  const onKey = event => {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const stops = tabStops(panel);
    if (!stops.length) { event.preventDefault(); panel.focus?.(); return; }
    const first = stops[0], last = stops[stops.length - 1];
    if (!panel.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  return () => document.removeEventListener('keydown', onKey, true);
}

/** The round hairline button used in panel and popup headers. `icon` is an ICONS key or an svg string. */
export function iconButton({ label, icon = '', text = '', onclick, className = '', pressed = null } = {}) {
  const button = el('button', { type: 'button', class: `rd-icon-btn rd-press rd-press-round${className ? ' ' + className : ''}`, title: label, 'aria-label': label });
  if (typeof onclick === 'function') button.addEventListener('click', onclick);
  if (icon) button.innerHTML = ICONS[icon] || icon; else button.textContent = text;
  if (pressed !== null) button.setAttribute('aria-pressed', String(pressed));
  return button;
}

/**
 * A panel's header: a title with an optional line under it on the left, then actions and the close button.
 * Returns { head, title, sub, actions, close }, so a pane can keep updating its title and line.
 */
export function panelHead({ title = '', sub = '', actions = [], onClose, closeLabel = 'Close', icon = '' } = {}) {
  const titleNode = el('strong', { class: 'rd-panel-title', text: title });
  const subNode = el('small', { class: 'rd-panel-sub', text: sub, hidden: !sub });
  const close = onClose ? iconButton({ label: closeLabel, icon: 'close', onclick: onClose, className: 'rd-panel-close' }) : null;
  const actionBar = el('div', { class: 'rd-panel-actions' }, [...actions, close].filter(Boolean));
  const mark = icon ? el('span', { class: 'rd-panel-mark', 'aria-hidden': 'true' }) : null;
  if (mark) mark.innerHTML = icon;
  const head = el('header', { class: 'rd-panel-head' }, [
    mark,
    el('span', { class: 'rd-panel-heading' }, [titleNode, subNode]),
    actionBar,
  ].filter(Boolean));
  const setSub = text => { subNode.textContent = text || ''; subNode.hidden = !text; };
  return { head, title: titleNode, sub: subNode, setSub, actions: actionBar, close };
}
