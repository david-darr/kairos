// The Makes pane's parts (2026-11-25, Makes unit A). One pane beside a chat holds everything the chat makes: designs and files.
// chatContent.js owns what is open and which make is showing; this file draws the pieces they share:
//
//   createMakesControls()  the shared header controls: make picker, Preview/Code switch, version stepper, Copy, Download/Export,
//                          Maximize, Full screen and Close, and the row of open makes as tabs. One set, moved into whichever make is showing.
//   makesPickerRow()       one row of the picker menu: type badge, name, a line under it, a check, and close for an open one.
//   fullscreenPane()       a true overlay: the pane covers the window, Escape (handled by the caller) leaves, focus comes back.
//   fadeIn()               the cross-fade when a version changes, on --rd-dur-fade, off under reduced motion.
//   createMakesPhoneBar()  a phone's controls (600px and under, 2026-12-07): the make covers the screen under floating pills, close on
//                          the left, comments, share and more on the right, then the make's name, its version and its view.
//   openMakesSheet()       a bottom sheet of rows (mobileSheet.js) for a phone's comments, share and export, versions and more.
//
// The look is the popup family's (redesign-parts.css) with makes-pane.css on top. Colours live in kairos-theme.css only.
import { el } from './api.js';
import { iconButton } from './popupKit.js';
import { motionMs, motionCurve } from './motionTokens.js';
import { openMobileSheet } from './mobileSheet.js';

const S = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICON = {
  copy: `<svg ${S}><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15"/></svg>`,
  download: `<svg ${S}><path d="M12 4v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/></svg>`,
  export: `<svg ${S}><path d="M12 15V4"/><path d="m7.5 8 4.5-4.5L16.5 8"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/></svg>`,
  maximize: `<svg ${S}><path d="M14 4h6v6"/><path d="M10 20H4v-6"/><path d="m20 4-7 7"/><path d="m4 20 7-7"/></svg>`,
  fullscreen: `<svg ${S}><path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/></svg>`,
  prev: `<svg ${S}><path d="m14.5 6-6 6 6 6"/></svg>`,
  next: `<svg ${S}><path d="m9.5 6 6 6-6 6"/></svg>`,
  stack: `<svg ${S}><path d="m12 4 8.5 4.5L12 13 3.5 8.5z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/></svg>`,
  close: `<svg ${S}><path d="m6 6 12 12"/><path d="m18 6-12 12"/></svg>`,
  message: `<svg ${S}><path d="M5 5h14v11H10l-5 4z"/></svg>`,
  play: `<svg ${S}><path d="m8 6 9 6-9 6z"/></svg>`,
  comment: `<svg ${S}><path d="M12 4.5c4.4 0 8 3.1 8 7s-3.6 7-8 7H5.5a1.5 1.5 0 0 1-1.5-1.5v-5.5c0-3.9 3.6-7 8-7z"/></svg>`,
  more: `<svg ${S}><circle cx="5.5" cy="12" r="1.1"/><circle cx="12" cy="12" r="1.1"/><circle cx="18.5" cy="12" r="1.1"/></svg>`,
  eye: `<svg ${S}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>`,
  code: `<svg ${S}><path d="m8.5 7-5 5 5 5"/><path d="m15.5 7 5 5-5 5"/></svg>`,
  plus: `<svg ${S}><path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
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
export function createMakesControls({ onPicker, onView, onStep, onCopy, onExport, onMaximize, onFullscreen, onClose, onTab, onTabClose, onMessage, onRun, onWidth }) {
  const pickerCount = el('span', { class: 'makes-picker-count', text: '0' });
  const picker = el('button', { type: 'button', class: 'makes-picker-btn rd-press rd-press-row', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
    title: 'Switch between what this chat made', 'aria-label': 'Makes in this chat', onclick: () => onPicker?.(picker) });
  picker.insertAdjacentHTML('afterbegin', ICON.stack);
  picker.append(el('span', { class: 'makes-picker-text', text: 'Makes' }), pickerCount);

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
  // Only in the side card as drawn (setSided): the message that made it, and for an app its width, its sandbox and Run.
  const message = iconButton({ label: 'Go to the message that made it', icon: ICON.message, className: 'msc-go', onclick: () => onMessage?.() });
  message.hidden = true;
  const widths = ['Desktop', 'Phone'].map(text => el('button', { type: 'button', class: 'msc-width', text, 'aria-pressed': String(text === 'Desktop'),
    onclick: event => { widths.forEach(each => each.setAttribute('aria-pressed', String(each === event.currentTarget))); onWidth?.(text.toLowerCase()); } }));
  const run = el('button', { type: 'button', class: 'msc-run', onclick: () => onRun?.() });
  const sandbox = el('span', { class: 'msc-sandbox' });
  sandbox.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/></svg><span>Runs in its own sandbox</span>';
  const app = el('div', { class: 'msc-app', hidden: true }, [sandbox,
    el('span', { class: 'msc-widths', role: 'group', 'aria-label': 'Width' }, widths), run]);

  const bar = el('div', { class: 'makes-bar' }, [picker, switchNode, stepper, app]);
  const actions = el('div', { class: 'makes-actions' }, [message, copy, download, exportBtn, maximize, fullscreen, close]);

  // The open makes as tabs (2026-12-09; David: "add the tab functionality of switching between opened documents instead of always
  // clicking the dropdown menu"). One tab per open make, the showing one highlighted. A click switches; the x, a middle click or Delete
  // closes; the arrow keys, Home and End move along (and switch, as tabs do). The row scrolls sideways and keeps the showing tab in
  // view. The picker stays: it opens what is not open yet. A switch or close started in the row keeps the focus in the row.
  const tabs = el('div', { class: 'makes-tabs', role: 'tablist', 'aria-label': 'Open makes', hidden: true });
  let refocus = false;
  const fromRow = (run, ...args) => { refocus = tabs.contains(document.activeElement) || refocus; run?.(...args); setTimeout(() => { refocus = false; }); };
  const keepInView = node => {
    const left = node.offsetLeft, right = left + node.offsetWidth;
    if (left < tabs.scrollLeft) tabs.scrollLeft = Math.max(0, left - 8);
    else if (right > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = right - tabs.clientWidth + 8;
  };
  const tabNode = (item, index, count) => {
    const button = el('button', { type: 'button', role: 'tab', class: 'makes-tab-btn', id: `${item.id}-tab`, 'aria-selected': String(item.active),
      'aria-controls': item.panelId, tabindex: item.active ? '0' : '-1', title: item.name, 'aria-keyshortcuts': 'Delete Backspace' }, [
      el('span', { class: 'makes-tab-badge', text: item.badge, 'aria-hidden': 'true' }),
      el('span', { class: 'makes-tab-name', text: item.name }),
    ]);
    button.addEventListener('click', () => { button.focus({ preventScroll: true }); fromRow(onTab, index); });
    button.addEventListener('keydown', event => {
      const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: count - 1 }[event.key];
      if (to !== undefined) { event.preventDefault(); fromRow(onTab, (to + count) % count); return; }
      // Delete closes the tab (Backspace too: a Mac keyboard's delete key sends it).
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); event.stopPropagation(); fromRow(onTabClose, index); }
    });
    const shut = iconButton({ label: `Close ${item.name}`, icon: ICON.close, className: 'makes-tab-close', onclick: event => { event.stopPropagation(); button.focus({ preventScroll: true }); fromRow(onTabClose, index); } });
    // The x is for the mouse and out of the accessibility tree, so the tablist holds only tabs: the tab itself closes with Delete
    // or Backspace (aria-keyshortcuts), as the picker's rows do.
    shut.tabIndex = -1; shut.setAttribute('aria-hidden', 'true');
    const node = el('div', { class: `makes-tab${item.active ? ' is-active' : ''}`, role: 'presentation' }, [button, shut]);
    // A middle click closes (and never starts the browser's scroll mode).
    node.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
    node.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); fromRow(onTabClose, index); } });
    return node;
  };

  // The actions come first in the markup: the header's top row is the title and these, the bar (picker, switch, stepper) is the row
  // under it, and the tabs are the header's last row.
  const root = el('div', { class: 'makes-controls' }, [actions, bar, tabs]);
  let shownTabs = '', tabsHeader = null;

  return {
    root, picker, switchNode, stepper, copy, download, exportBtn, maximize, fullscreen, close, prev, next, tabs,
    // items: [{ id, panelId, name, badge, active }], in the order the makes were opened.
    setTabs(items) {
      // The same tabs in the same header need no rebuild (a streamed reply calls this for each version check).
      const key = JSON.stringify(items) + '|' + (root.parentNode ? 1 : 0);
      if (key === shownTabs && tabsHeader === root.parentNode) return;
      shownTabs = key; tabsHeader = root.parentNode;
      tabs.hidden = !items.length;
      // Rebuilt on every change (a make finishing its load, a rename): a tab that had the focus hands it to the showing tab.
      if (tabs.contains(document.activeElement)) refocus = true;
      tabs.replaceChildren(...items.map((item, index) => tabNode(item, index, items.length)));
      const active = tabs.querySelector('.makes-tab.is-active');
      if (!active) return;
      if (refocus) { refocus = false; active.firstElementChild.focus({ preventScroll: true }); }
      // Every rebuild: the row moves with the controls into the showing make's header, which starts it at its left end again.
      requestAnimationFrame(() => { if (active.isConnected) keepInView(active); });
    },
    setCount(count) { pickerCount.textContent = String(count); picker.setAttribute('aria-label', `Makes in this chat, ${count} open`); },
    // views: null hides the switch; otherwise the current mode.
    setView(mode) {
      switchNode.hidden = !mode;
      root.classList.toggle('is-source', mode === 'code');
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
    /** The side card as drawn: null for the pane's own header; else { app: the version an app runs as, or null; width }. */
    setSided(sided) {
      root.classList.toggle('is-sided', !!sided);
      if (sided && stepper.parentNode !== actions) actions.prepend(stepper);
      else if (!sided && stepper.parentNode !== bar) app.before(stepper);
      message.hidden = !sided;
      app.hidden = !sided?.app;
      if (sided?.app) {
        run.textContent = `Run ${sided.app}`; run.insertAdjacentHTML('beforeend', ICON.play);
        widths.forEach((each, index) => each.setAttribute('aria-pressed', String((sided.width === 'phone') === (index === 1))));
      }
      buttons[1].textContent = sided ? 'Source' : 'Code'; buttons[1].setAttribute('aria-label', sided ? 'Source' : 'Code');
      const fill = fullscreen.getAttribute('aria-pressed') === 'true' ? 'Leave full screen' : sided ? 'Fill the window' : 'Full screen';
      fullscreen.title = fill; fullscreen.setAttribute('aria-label', fill);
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
      const label = on ? 'Leave full screen' : root.classList.contains('is-sided') ? 'Fill the window' : 'Full screen';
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

// -- phones (2026-12-07) ----------------------------------------------------------------------------------------------
// At 600px and under a make or a design covers the screen, and its controls are floating pills (makes-pane.css "Phones:
// full screen"). Wider windows never see this bar: CSS shows it only at that width.
export const makesPhone = window.matchMedia('(max-width: 600px)');
export const makesPhoneOn = () => makesPhone.matches;

/**
 * The phone bar. Handlers get the button that was pressed: onClose, onComments, onShare, onMore, onPicker, onVersions,
 * onView(mode), onZoom(-1 | 0 | 1) (0 fits). `picker: false` shows the name as plain words (Library has one make open).
 * set({ name, badge, version, view, comments, share, zoom }) paints it: version is a label or null, view 'preview' | 'code' | null,
 * comments a count, true or null (no comments here), zoom a percentage or null.
 */
export function createMakesPhoneBar({ picker = true, onClose, onComments, onShare, onMore, onPicker, onVersions, onView, onZoom } = {}) {
  const press = (label, icon, name, run) => {
    const button = iconButton({ label, icon, className: `makes-phone-btn makes-phone-${name}`, onclick: () => run?.(button) });
    return button;
  };
  const close = press('Close', ICON.close, 'close', onClose);
  const comments = press('Comments', ICON.comment, 'comments', onComments);
  const count = el('span', { class: 'makes-phone-count', hidden: true });
  comments.append(count);
  const share = press('Share and export', ICON.export, 'share', onShare);
  const more = press('More', ICON.more, 'more', onMore);
  for (const node of [comments, share, more]) node.setAttribute('aria-haspopup', 'dialog');
  const name = el('span', { class: 'makes-phone-name', text: 'Makes' });
  const badge = el('span', { class: 'makes-phone-badge', hidden: true });
  const title = picker
    ? el('button', { type: 'button', class: 'makes-phone-title rd-press rd-press-row', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': 'Makes in this chat',
      onclick: () => onPicker?.(title) }, [name, badge])
    : el('div', { class: 'makes-phone-title' }, [name, badge]);
  const version = el('button', { type: 'button', class: 'makes-phone-version rd-press rd-press-row', 'aria-haspopup': 'dialog', hidden: true, onclick: () => onVersions?.(version) });
  let mode = null;
  const view = press('Show the code', ICON.code, 'view', () => onView?.(mode === 'code' ? 'preview' : 'code'));
  const zoomOut = el('button', { type: 'button', class: 'makes-phone-btn makes-phone-zoom-out rd-press rd-press-round', text: '−', 'aria-label': 'Zoom out', onclick: () => onZoom?.(-1) });
  const zoomLabel = el('button', { type: 'button', class: 'makes-phone-zoom rd-press rd-press-row', text: '100%', 'aria-label': 'Fit all boards', onclick: () => onZoom?.(0) });
  const zoomIn = el('button', { type: 'button', class: 'makes-phone-btn makes-phone-zoom-in rd-press rd-press-round', text: '+', 'aria-label': 'Zoom in', onclick: () => onZoom?.(1) });
  const right = el('div', { class: 'makes-phone-pill makes-phone-tools' }, [view, zoomOut, zoomLabel, zoomIn]);
  const root = el('div', { class: 'makes-phone-bar', role: 'toolbar', 'aria-label': 'This make' }, [
    el('div', { class: 'makes-phone-row' }, [el('div', { class: 'makes-phone-pill makes-phone-round' }, [close]), el('div', { class: 'makes-phone-pill makes-phone-actions' }, [comments, share, more])]),
    el('div', { class: 'makes-phone-row' }, [el('div', { class: 'makes-phone-pill makes-phone-identity' }, [title, version]), right]),
  ]);
  return {
    root, close, comments, share, more, title, version, view, zoomLabel,
    set(state = {}) {
      name.textContent = state.name || 'Makes';
      badge.textContent = state.badge || ''; badge.hidden = !state.badge;
      if (picker) title.setAttribute('aria-label', state.name ? `${state.name}. Makes in this chat` : 'Makes in this chat');
      version.hidden = !state.version;
      if (state.version) { version.textContent = state.version.replace(/ of \d+$/, ''); version.setAttribute('aria-label', `Version history, ${state.version}`); }
      mode = state.view || null;
      view.hidden = !mode;
      const label = mode === 'code' ? 'Show the preview' : 'Show the code';
      view.innerHTML = mode === 'code' ? ICON.eye : ICON.code; view.title = label; view.setAttribute('aria-label', label);
      const zoomed = Number.isFinite(state.zoom);
      zoomOut.hidden = zoomLabel.hidden = zoomIn.hidden = !zoomed;
      if (zoomed) zoomLabel.textContent = `${Math.round(state.zoom)}%`;
      right.hidden = !mode && !zoomed;
      comments.hidden = state.comments === null || state.comments === undefined;
      const n = typeof state.comments === 'number' ? state.comments : 0;
      count.hidden = !n; count.textContent = n ? String(n) : '';
      comments.setAttribute('aria-label', n ? `Comments, ${n}` : 'Comments');
      share.hidden = state.share === false;
    },
  };
}

/**
 * A bottom sheet of rows for a phone. rows: { text, hint, badge, active, disabled, danger, href, filename, run }. A row with
 * `href` is a download link; any other runs after the sheet has closed. `add` puts a + in the sheet's header ({ label, run }).
 * Null on anything wider than a phone (mobileSheet.js), so callers can fall back.
 */
export function openMakesSheet({ title, opener, rows = [], empty = '', note = '', kind = '', add = null }) {
  const list = el('div', { class: 'makes-sheet-list', role: 'list' });
  const content = el('div', { class: `makes-sheet${kind ? ` makes-sheet-${kind}` : ''}`, 'data-makes-sheet': kind || 'list' }, [note ? el('p', { class: 'makes-sheet-note', text: note }) : null, list].filter(Boolean));
  const sheet = openMobileSheet({ title, content, opener });
  if (!sheet) return null;
  const leave = run => { sheet.close(); if (run) setTimeout(run, 0); };
  for (const row of rows) {
    const words = el('span', { class: 'makes-sheet-text' }, [el('strong', { text: row.text }), row.hint ? el('small', { text: row.hint }) : null].filter(Boolean));
    const parts = [row.badge ? el('span', { class: 'makes-sheet-badge', text: row.badge, 'aria-hidden': 'true' }) : null, words,
      row.active ? el('span', { class: 'makes-sheet-check', text: '✓', 'aria-hidden': 'true' }) : null].filter(Boolean);
    const cls = `makes-sheet-row${row.danger ? ' danger' : ''}${row.active ? ' is-active' : ''}`;
    const node = row.href
      ? el('a', { class: cls, role: 'listitem', href: row.href, download: row.filename || '', onclick: () => setTimeout(() => sheet.close(), 0) }, parts)
      : el('button', { type: 'button', class: cls, role: 'listitem', disabled: !!row.disabled, onclick: () => leave(row.run) }, parts);
    if (row.id) node.dataset.row = row.id;
    if (row.active) node.setAttribute('aria-current', 'true');
    list.append(node);
  }
  if (!rows.length) list.replaceWith(el('div', { class: 'makes-sheet-empty' }, [el('span', { class: 'makes-sheet-empty-mark', 'aria-hidden': 'true' }), el('p', { text: empty || 'Nothing here yet.' })]));
  if (!rows.length) content.querySelector('.makes-sheet-empty-mark').innerHTML = kind === 'comments' ? ICON.comment : ICON.stack;
  if (add) {
    const plus = iconButton({ label: add.label, icon: ICON.plus, className: 'makes-sheet-add ms-glass', onclick: () => leave(add.run) });
    sheet.dialog.querySelector('.ms-sheet-header')?.insertBefore(plus, sheet.dismiss);
  }
  return sheet;
}
