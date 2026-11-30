// The Makes pane's parts (2026-11-25, Makes unit A). One pane beside a chat holds everything the chat makes: designs and files.
// chatContent.js owns what is open and which make is showing; this file draws the pieces they share:
//
//   createMakesControls()  the shared header controls: make picker, Preview/Code switch, version stepper, Copy, Download/Export,
//                          Maximize, Full screen and Close. One set, moved into whichever make is showing.
//   makesPickerRow()       one row of the picker menu: type badge, name, a line under it, a check, and close for an open one.
//   fullscreenPane()       a true overlay: the pane covers the window, Escape (handled by the caller) leaves, focus comes back.
//   fadeIn()               the cross-fade when a version changes, on --rd-dur-fade, off under reduced motion.
//
// The look is the popup family's (redesign-parts.css) with makes-pane.css on top. Colours live in kairos-theme.css only.
import { el } from './api.js';
import { iconButton } from './popupKit.js';
import { motionMs, motionCurve } from './motionTokens.js';

const S = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICON = {
  copy: `<svg ${S}><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15"/></svg>`,
  download: `<svg ${S}><path d="M12 4v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/></svg>`,
  export: `<svg ${S}><path d="M12 15V4"/><path d="m7.5 8 4.5-4.5L16.5 8"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/></svg>`,
  maximize: `<svg ${S}><path d="M14 4h6v6"/><path d="M10 20H4v-6"/><path d="m20 4-7 7"/><path d="m4 20 7-7"/></svg>`,
  fullscreen: `<svg ${S}><path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/></svg>`,
  prev: `<svg ${S}><path d="m14.5 6-6 6 6 6"/></svg>`,
  next: `<svg ${S}><path d="m9.5 6 6 6-6 6"/></svg>`,
  chevron: `<svg ${S}><path d="m7 10 5 5 5-5"/></svg>`,
  stack: `<svg ${S}><path d="m12 4 8.5 4.5L12 13 3.5 8.5z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/></svg>`,
  close: `<svg ${S}><path d="m6 6 12 12"/><path d="m18 6-12 12"/></svg>`,
};
export const MAKES_ICON = ICON;

const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The version-change cross-fade: the make's body fades in on --rd-dur-fade. Nothing under reduced motion. */
export function fadeIn(node) {
  if (!node?.animate || reduced()) return;
  node.getAnimations?.().filter(a => a.id === 'makes-fade').forEach(a => a.cancel());
  const animation = node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionMs('--rd-dur-fade', 200), easing: motionCurve('--rd-ease', 'cubic-bezier(.2,.8,.2,1)') });
  animation.id = 'makes-fade';
}

/**
 * The shared header controls. Everything is built once and handed to whichever make is showing.
 * Handlers: onPicker(button), onView('preview'|'code'), onStep(-1|1), onCopy(), onExport(button), onMaximize(), onFullscreen(), onClose().
 */
export function createMakesControls({ onPicker, onView, onStep, onCopy, onExport, onMaximize, onFullscreen, onClose }) {
  const pickerCount = el('span', { class: 'makes-picker-count', text: '0' });
  const picker = el('button', { type: 'button', class: 'makes-picker-btn rd-press rd-press-row', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
    title: 'Switch between what this chat made', 'aria-label': 'Makes in this chat', onclick: () => onPicker?.(picker) });
  picker.insertAdjacentHTML('afterbegin', ICON.stack);
  picker.append(el('span', { class: 'makes-picker-text', text: 'Makes' }), pickerCount);
  picker.insertAdjacentHTML('beforeend', ICON.chevron);

  // Preview / Code: the shared glass switch (redesign-parts.css .rd-segmented); its thumb slides on the snappy spring.
  const modes = [['preview', 'Preview'], ['code', 'Code']];
  const buttons = modes.map(([value, text], index) => el('button', { type: 'button', role: 'radio', class: 'makes-view-btn', 'data-view': value, text, 'aria-label': text,
    onclick: () => onView?.(value),
    onkeydown: event => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
      onView?.(modes[next][0]); buttons[next].focus();
    } }));
  const thumb = el('span', { class: 'rd-segmented-thumb', 'aria-hidden': 'true' });
  const switchNode = el('div', { class: 'rd-segmented makes-switch', role: 'radiogroup', 'aria-label': 'Preview or code', hidden: true }, [thumb, ...buttons]);
  switchNode.style.setProperty('--rd-segments', '2'); switchNode.style.setProperty('--rd-selected', '0');

  // ‹ vN of M ›
  const prev = iconButton({ label: 'Older version', icon: ICON.prev, className: 'makes-step makes-step-prev', onclick: () => onStep?.(-1) });
  const next = iconButton({ label: 'Newer version', icon: ICON.next, className: 'makes-step makes-step-next', onclick: () => onStep?.(1) });
  const stepLabel = el('span', { class: 'makes-step-label', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
  const stepper = el('div', { class: 'makes-stepper', role: 'group', 'aria-label': 'Version', hidden: true }, [prev, stepLabel, next]);

  const copy = iconButton({ label: 'Copy', icon: ICON.copy, className: 'makes-copy', onclick: () => onCopy?.() });
  // Download is a link for a file, and the Export menu's button for a design; one shows at a time.
  const download = el('a', { class: 'rd-icon-btn rd-press rd-press-round makes-download', title: 'Download', 'aria-label': 'Download', hidden: true });
  download.innerHTML = ICON.download;
  const exportBtn = iconButton({ label: 'Export', icon: ICON.export, className: 'makes-export', onclick: () => onExport?.(exportBtn) });
  exportBtn.setAttribute('aria-haspopup', 'menu'); exportBtn.hidden = true;
  const maximize = iconButton({ label: 'Maximize Makes', icon: ICON.maximize, className: 'artifact-maximize makes-maximize', pressed: false, onclick: () => onMaximize?.() });
  const fullscreen = iconButton({ label: 'Full screen', icon: ICON.fullscreen, className: 'makes-fullscreen-btn', pressed: false, onclick: () => onFullscreen?.() });
  const close = iconButton({ label: 'Close Makes', icon: ICON.close, className: 'makes-close', onclick: () => onClose?.() });
  copy.hidden = true;

  const bar = el('div', { class: 'makes-bar' }, [picker, switchNode, stepper]);
  const actions = el('div', { class: 'makes-actions' }, [copy, download, exportBtn, maximize, fullscreen, close]);
  // The actions come first in the markup: the header's top row is the title and these, and the bar (picker, switch, stepper) is the row under it.
  const root = el('div', { class: 'makes-controls' }, [actions, bar]);

  return {
    root, picker, switchNode, stepper, copy, download, exportBtn, maximize, fullscreen, close, prev, next,
    setCount(count) { pickerCount.textContent = String(count); picker.setAttribute('aria-label', `Makes in this chat, ${count} open`); },
    // views: null hides the switch; otherwise the current mode.
    setView(mode) {
      switchNode.hidden = !mode;
      if (!mode) return;
      const index = mode === 'code' ? 1 : 0;
      switchNode.style.setProperty('--rd-selected', String(index));
      buttons.forEach((button, i) => { button.setAttribute('aria-checked', String(i === index)); button.tabIndex = i === index ? 0 : -1; });
    },
    // version: null hides the stepper; otherwise { label, canPrev, canNext }.
    setVersion(version) {
      stepper.hidden = !version;
      if (!version) return;
      stepLabel.textContent = version.label;
      prev.disabled = !version.canPrev; next.disabled = !version.canNext;
    },
    setCopy(on) { copy.hidden = !on; },
    // download: null, { href, filename } for a file, or 'export' for a design.
    setDownload(value) {
      download.hidden = !value || value === 'export' || !value.href;
      exportBtn.hidden = value !== 'export';
      if (value && value.href) { download.href = value.href; download.setAttribute('download', value.filename || ''); } else download.removeAttribute('href');
    },
    setMaximized(on, label) { maximize.setAttribute('aria-pressed', String(on)); maximize.title = label; maximize.setAttribute('aria-label', label); },
    setFullscreen(on) {
      fullscreen.setAttribute('aria-pressed', String(on));
      const label = on ? 'Leave full screen' : 'Full screen';
      fullscreen.title = label; fullscreen.setAttribute('aria-label', label);
    },
  };
}

/** One picker row: an open make has a close button; every row opens its make. */
export function makesPickerRow({ name, badge = '', hint = '', active = false, open = false, index = -1, onPick, onClose }) {
  const pick = el('button', { type: 'button', role: 'option', class: `custom-select-item makes-pick${active ? ' active' : ''}`, 'aria-selected': String(active), title: name }, [
    el('span', { class: 'makes-row-badge', text: badge, 'aria-hidden': 'true' }),
    el('span', { class: 'makes-row-text' }, [el('strong', { text: name }), hint ? el('small', { text: hint }) : null].filter(Boolean)),
  ]);
  pick.addEventListener('click', event => { event.stopPropagation(); onPick?.(); });
  const row = el('div', { class: `makes-row${active ? ' is-active' : ''}`, role: 'presentation', 'data-open': String(open) }, [pick]);
  if (index >= 0) row.dataset.tabIndex = String(index);
  if (open) {
    const close = iconButton({ label: `Close ${name}`, icon: ICON.close, className: 'makes-pick-close', onclick: event => { event.stopPropagation(); onClose?.(row); } });
    close.tabIndex = -1; close.setAttribute('aria-hidden', 'true');  // for the mouse; the keyboard has Delete
    pick.setAttribute('aria-keyshortcuts', 'Delete');
    row.append(close);
    // Delete closes the row you are on, as it closed a tab before.
    pick.addEventListener('keydown', event => { if (event.key === 'Delete') { event.preventDefault(); event.stopPropagation(); onClose?.(row); } });
    row.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); onClose?.(row); } });
  }
  return row;
}

/**
 * Full screen as a true overlay. The pane moves to the end of <body> (a state-preserving move where the browser has one, so a frame keeps its
 * page) and covers the window; leaving moves it back to where it was. Escape is the caller's: it calls leave() when isOn().
 */
export function fullscreenPane(panel, { onChange } = {}) {
  let on = false, home = null, after = null, opener = null, held = [];
  const move = (parent, ref) => {
    if (parent.moveBefore && panel.isConnected) { try { parent.moveBefore(panel, ref); return; } catch { /* Not movable in place: insert it. */ } }
    parent.insertBefore(panel, ref);
  };
  const enter = () => {
    if (on) return;
    on = true; home = panel.parentElement; after = panel.nextSibling;
    opener = document.activeElement;
    move(document.body, null);
    panel.classList.add('makes-fullscreen');
    // A modal: a dialog the rest of the page cannot reach. Everything else under <body> is inert while it is up (menus and toasts opened
    // meanwhile are new nodes, so they work), which also keeps Tab inside it.
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    held = [...document.body.children].filter(node => node !== panel && !node.inert && !node.matches('#toast-host, script, style'));
    for (const node of held) node.inert = true;
    document.documentElement.classList.add('makes-fullscreen-open');
    onChange?.(true);
  };
  const leave = () => {
    if (!on) return;
    on = false;
    panel.classList.remove('makes-fullscreen');
    panel.removeAttribute('role'); panel.removeAttribute('aria-modal');
    for (const node of held) node.inert = false;
    held = [];
    document.documentElement.classList.remove('makes-fullscreen-open');
    if (home?.isConnected) move(home, after?.parentElement === home ? after : null);
    home = after = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
    onChange?.(false);
  };
  return { isOn: () => on, enter, leave, toggle: () => (on ? leave() : enter()) };
}
