// The parts a bot's page is built from (round 2, 2026-11-17): the glass switch, a row, a status pill, press-and-hold and a
// side sheet. They draw what the desktop mock draws (kairos-desktop-redesign/index.html: .gswitch, .row, .spill, .hold,
// .sheet) on the shared look (redesign-parts.css: .rd-segmented, .rd-side-sheet) and are styled by bots-page.css.
// None keeps state outside its node, so a section can rebuild a row on every poll.
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { motionMs } from './motionTokens.js';

const hasDom = typeof document !== 'undefined';
export const reducedMotion = () => hasDom && typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// -- The glass switch ---------------------------------------------------------------------------
// options: [{ value, label, badge? }]. kind 'tabs' makes a tablist (the four sections), 'radio' a radio group (Approvals).
// The raised thumb slides on the snappy spring (the shared .rd-segmented moves it with --rd-selected).
export function GlassSwitch({ options, value, onChange, label = '', kind = 'radio', gold = false, className = '' } = {}) {
  const tabs = kind === 'tabs';
  const pick = options.findIndex(option => option.value === value);
  const thumb = h('span', { class: 'rd-segmented-thumb', 'aria-hidden': 'true' });
  const buttons = options.map((option, at) => {
    const on = at === Math.max(0, pick);
    const badge = h('span', { class: 'bots-glass-count', hidden: !option.badge, text: option.badge ? String(option.badge) : '' });
    const attrs = { type: 'button', role: tabs ? 'tab' : 'radio', 'data-value': String(option.value), tabindex: on ? '0' : '-1',
      title: option.title || undefined, disabled: option.disabled || undefined };
    attrs[tabs ? 'aria-selected' : 'aria-checked'] = on ? 'true' : 'false';
    if (option.controls) attrs['aria-controls'] = option.controls;
    if (option.id) attrs.id = option.id;
    // option.icon: the icon stands for the name, which stays as the tooltip and the button's text for screen readers.
    if (option.icon && !attrs.title) attrs.title = option.label;
    return h('button', attrs, [option.icon ? h('span', { class: 'bots-glass-icon', 'aria-hidden': 'true' }, [icon(option.icon, { size: 16 })]) : null,
      h('span', { class: 'bots-glass-label', text: option.label }), badge]);
  });
  const node = h('div', { class: `rd-segmented bots-glass${gold ? ' is-gold' : ''}${options.some(o => o.icon) ? ' is-icons' : ''}${className ? ` ${className}` : ''}`, role: tabs ? 'tablist' : 'radiogroup',
    'aria-label': label || undefined }, [thumb, ...buttons]);
  node.style.setProperty('--rd-segments', String(options.length));
  node.style.setProperty('--rd-selected', String(Math.max(0, pick)));
  let current = options[Math.max(0, pick)]?.value;
  const paint = next => {
    const at = Math.max(0, options.findIndex(option => option.value === next));
    buttons.forEach((button, index) => {
      const on = index === at;
      button.setAttribute(tabs ? 'aria-selected' : 'aria-checked', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
    });
    node.style.setProperty('--rd-selected', String(at));
    current = options[at]?.value;
  };
  const choose = button => {
    const next = options[buttons.indexOf(button)];
    if (!next || next.value === current || next.disabled) return;
    const before = options.findIndex(option => option.value === current);
    paint(next.value);
    onChange?.(next.value, { from: before, to: buttons.indexOf(button) });
  };
  buttons.forEach(button => button.addEventListener('click', () => choose(button)));
  node.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const enabled = buttons.filter(button => !button.disabled);
    if (!enabled.length || (!step && event.key !== 'Home' && event.key !== 'End')) return;
    event.preventDefault();
    const at = Math.max(0, enabled.findIndex(button => button.tabIndex === 0));
    const target = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1) : enabled[(at + step + enabled.length) % enabled.length];
    target.focus(); choose(target);
  });
  node.select = next => paint(next);
  node.setBadge = (key, count) => {
    const at = options.findIndex(option => option.value === key);
    const badge = buttons[at]?.querySelector('.bots-glass-count');
    if (!badge) return;
    const text = count ? String(count) : '';
    if (badge.textContent !== text) badge.textContent = text;
    badge.hidden = !count;
  };
  node.setDisabled = (key, disabled) => { const at = options.findIndex(option => option.value === key); if (buttons[at]) buttons[at].disabled = !!disabled; };
  Object.defineProperty(node, 'value', { get: () => current });
  node.buttons = buttons;
  return node;
}

// -- Rows and pills ------------------------------------------------------------------------------
// A pill: ok (green), warn (gold), off (quiet). The word is always there, so colour is never the only signal.
export const Pill = (text, tone = 'off') => h('span', { class: `bots-spill is-${tone}`, text });

// One row of a group: a tinted icon tile, a title with one line under it, an optional value or pill, and a chevron when it goes somewhere.
export function Row({ iconName = '', title, hint = '', value = '', pill = null, onClick = null, label = '', className = '' } = {}) {
  const parts = [
    iconName ? h('span', { class: 'bots-grow-ico', 'aria-hidden': 'true' }, [icon(iconName, { size: 17 })]) : null,
    h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-title', text: title }), hint ? h('span', { class: 'bots-grow-hint', text: hint }) : null]),
    value ? h('span', { class: 'bots-grow-value', text: value }) : null,
    pill,
    onClick ? h('span', { class: 'bots-grow-chev', 'aria-hidden': 'true' }, [icon('chevron-right', { size: 14 })]) : null,
  ];
  const node = h(onClick ? 'button' : 'div', { class: `bots-grow${onClick ? ' rd-press rd-press-row' : ''}${className ? ` ${className}` : ''}`,
    type: onClick ? 'button' : undefined, 'aria-label': label || undefined }, parts);
  if (onClick) node.addEventListener('click', onClick);
  return node;
}
export const Group = (children, { className = '' } = {}) => h('div', { class: `bots-ggroup${className ? ` ${className}` : ''}` }, children);
export const Caps = text => h('div', { class: 'bots-gcaps', text });

// -- Press and hold -------------------------------------------------------------------------------
// For an action that leaves the computer or widens what a bot may do on its own: it needs a deliberate hold (0.9 s by default).
// A click, a tap or a single Enter does nothing. The bar fills while the button is held; letting go or leaving cancels.
export function HoldButton({ label, holdLabel = 'Keep holding', ms = 900, onDone, className = '', describedBy = '' } = {}) {
  const fill = h('span', { class: 'bots-hold-fill', 'aria-hidden': 'true' });
  const text = h('span', { class: 'bots-hold-label', text: label });
  const node = h('button', { type: 'button', class: `bots-hold rd-press${className ? ` ${className}` : ''}`, 'aria-describedby': describedBy || undefined }, [fill, text]);
  node.style.setProperty('--hold-ms', `${ms}ms`);
  let timer = 0, holding = false;
  const stop = () => {
    if (!holding) return;
    holding = false; clearTimeout(timer);
    node.classList.remove('is-holding'); text.textContent = label;
  };
  const start = () => {
    if (holding || node.disabled) return;
    holding = true; node.classList.add('is-holding'); text.textContent = holdLabel;
    timer = setTimeout(() => { holding = false; node.classList.remove('is-holding'); text.textContent = label; onDone?.(); }, ms);
  };
  node.addEventListener('pointerdown', event => { if (event.button === 0) start(); });
  for (const name of ['pointerup', 'pointerleave', 'pointercancel']) node.addEventListener(name, stop);
  node.addEventListener('keydown', event => { if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); start(); } });
  node.addEventListener('keyup', event => { if (event.key === ' ' || event.key === 'Enter') stop(); });
  node.addEventListener('blur', stop);
  node.addEventListener('click', event => event.preventDefault());
  node.dispose = stop;
  return node;
}

// -- Side sheet --------------------------------------------------------------------------------------
// The desktop form of the phone's sheet (.rd-side-sheet): it slides in from the right on the sheet spring over a scrim, Escape or the
// scrim closes it, and focus goes back to what opened it. build(sheet, { close }) fills it. Returns { close, node }.
// The exit plays for --rd-dur-fade (bots-page.css), then the sheet is removed.
const exitMs = () => motionMs('--rd-dur-fade', 200);
export function openSideSheet({ label, build, opener = null, onClose } = {}) {
  document.querySelector('.bots-side-sheet')?.dispatchEvent(new CustomEvent('bots-sheet-close', { detail: { restoreFocus: false } }));
  const scrim = h('div', { class: 'bots-side-scrim rd-scrim-in' });
  const sheet = h('aside', { class: 'rd-side-sheet bots-side-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label || 'Details', tabindex: '-1' });
  let closed = false;
  const onKey = event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (document.querySelector('.bots-menu, dialog[open], .modal-panel')) return;
    event.preventDefault(); event.stopPropagation(); close();
  };
  function close({ restoreFocus = true } = {}) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    const finish = () => { sheet.remove(); scrim.remove(); onClose?.(); };
    if (reducedMotion()) finish();
    else { sheet.dataset.closing = ''; scrim.dataset.closing = ''; sheet.inert = true; setTimeout(finish, exitMs()); }
    // opener may be a function: the list behind the sheet can redraw while it is open (a poll, a change event), and the
    // button that opened it is then a new node; focus goes to that one rather than to nothing (2026-12-02).
    const back = typeof opener === 'function' ? opener() : opener;
    if (restoreFocus && back?.isConnected) back.focus({ preventScroll: true });
  }
  sheet.addEventListener('bots-sheet-close', event => close(event.detail || {}));
  scrim.addEventListener('click', () => close());
  document.addEventListener('keydown', onKey, true);
  // Tab stays inside the sheet.
  sheet.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const items = [...sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(n => !n.disabled && !n.hidden && n.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  build(sheet, { close });
  document.body.append(scrim, sheet);
  sheet.focus({ preventScroll: true });
  return { close, node: sheet };
}

export const ago = seconds => {
  if (!seconds) return '';
  const diff = Math.max(0, Date.now() / 1000 - Number(seconds));
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 172800) return 'Yesterday';
  return new Date(seconds * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
