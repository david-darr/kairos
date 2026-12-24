// The Library's custom controls (Library Redesign build spec, section 4; phase 1, 2026-12-10).
// David's rule: no control in the Library shows the browser's or the operating system's own UI. Each part
// here is a Kairos component with its WAI-ARIA pattern, styled by ../css/library-controls.css from the
// theme tokens only, in Night and Light. Popups sit on <body>, placed by fitMenu() or openOptionMenu(),
// close on Escape and hand focus back to their opener.
//
// Built on what already exists, never a second copy: the Select is api.js customSelect() and
// openOptionMenu(); the Menu and context menu are botsUi.js openMenu(); the Switch is switchControl.js;
// the segmented control is kairosParts.js segmented(); dialogs are api.js openPanelDialog() and
// confirmDialog(). scripts/library-controls-checks.cjs keeps native controls and title= out of this file.
import { el, customSelect } from './api.js';
import { ICONS } from './icons.js';
import { fitMenu } from './menuFit.js';
import { openMenu } from './botsUi.js';
import { switchButton } from './switchControl.js';
import { segmented as kairosSegmented } from './kairosParts.js';

export { openPanelDialog, confirmDialog, toast } from './api.js';

let uid = 0;
const nextId = prefix => `${prefix}-${++uid}`;
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const svg = name => {
  const span = el('span', { class: 'kc-icon', 'aria-hidden': 'true' });
  span.insertAdjacentHTML('beforeend', ICONS[name] || '');
  return span;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
// Rounds to the step's own decimals, so 0.1 + 0.2 shows as 0.3.
const roundTo = (value, step) => {
  const places = (String(step).split('.')[1] || '').length;
  return Number(value.toFixed(places));
};
const setBusy = (node, on) => { if (on) node.setAttribute('aria-busy', 'true'); else node.removeAttribute('aria-busy'); };

// -- Icon button --------------------------------------------------------------------------------
// A round icon button with a tooltip instead of title=. `label` is its accessible name and its tooltip.
export function iconButton({ iconName, label, onClick, disabled = false, pressed, className = '' } = {}) {
  const button = el('button', { type: 'button', class: `kc-icon-btn${className ? ` ${className}` : ''}`, 'aria-label': label }, [svg(iconName)]);
  if (disabled) button.disabled = true;
  if (pressed !== undefined) button.setAttribute('aria-pressed', String(!!pressed));
  if (onClick) button.addEventListener('click', onClick);
  tooltip(button, label);
  return button;
}

// A text button in the Library's look: 'primary' (gold), 'secondary' (hairline) or 'quiet'.
export function textButton({ label, kind = 'secondary', iconName = '', onClick, disabled = false, busy = false } = {}) {
  const button = el('button', { type: 'button', class: `kc-btn kc-btn-${kind}` }, [iconName ? svg(iconName) : null, el('span', { text: label })]);
  if (disabled) button.disabled = true;
  setBusy(button, busy);
  if (onClick) button.addEventListener('click', event => { if (button.getAttribute('aria-busy') !== 'true') onClick(event); });
  button.setBusy = on => setBusy(button, on);
  return button;
}

// -- Select (listbox button) --------------------------------------------------------------------
// options: [{ value, text, icon (an icons.js name), description, disabled } | { heading }]
export function select({ label, options = [], value, onChange, disabled = false, busy = false, className = '' } = {}) {
  const optionEls = [];
  let group = null;
  for (const option of options) {
    if (option.heading !== undefined) { group = el('optgroup', { label: option.heading }); optionEls.push(group); continue; }
    const node = el('option', { value: option.value, text: option.text });
    if (option.value === value) node.setAttribute('selected', '');
    if (option.disabled) node.setAttribute('disabled', '');
    if (option.icon && ICONS[option.icon]) node.dataset.icon = ICONS[option.icon];
    if (option.description) node.dataset.description = option.description;
    if (group) group.append(node); else optionEls.push(node);
  }
  const wrap = customSelect({ class: `kc-select${className ? ` ${className}` : ''}`, 'aria-label': label, check: true, menuClass: 'kc-select-menu',
    onchange: () => onChange?.(wrap.value) }, optionEls);
  if (disabled) wrap.disabled = true;
  if (busy) wrap.busy = true;
  return wrap;
}

// -- Menu and context menu ----------------------------------------------------------------------
// items: botsUi.js Menu items ({ label, iconName, meta, danger, checked, disabled, onSelect }, { separator },
// { heading }, { note }). Opened under its button; Escape closes it and focus returns to the button.
export function menuButton({ label, iconName = 'dots', items, align = 'end', text = '' } = {}) {
  const button = text
    ? textButton({ label: text, kind: 'quiet', iconName: iconName || '' })
    : iconButton({ iconName, label });
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  if (text) button.setAttribute('aria-label', label || text);
  button.addEventListener('click', () => openMenu(button, typeof items === 'function' ? items() : items, { align, className: 'kc-menu' }));
  button.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    button.click();
  });
  return button;
}

// Right-click, the context-menu key or Shift+F10 on `target` opens the Menu at the pointer (or under the
// target from the keyboard). itemsFor(event) returns the items, or nothing to leave the event alone.
export function contextMenu(target, itemsFor) {
  const open = (event, at) => {
    const items = itemsFor(event);
    if (!items?.length) return;
    event.preventDefault();
    openMenu(target, items, { at, className: 'kc-menu' });
  };
  const onContext = event => open(event, event.button === 2 || event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
  const onKey = event => { if (event.key === 'F10' && event.shiftKey) open(event, null); };
  target.addEventListener('contextmenu', onContext);
  target.addEventListener('keydown', onKey);
  return () => { target.removeEventListener('contextmenu', onContext); target.removeEventListener('keydown', onKey); };
}

// -- Switch ---------------------------------------------------------------------------------------
export function switchControl({ checked = false, onChange, disabled = false, label = '', labelledBy = '', busy = false } = {}) {
  return switchButton({ checked, onChange, disabled, label, labelledBy, busy, className: 'kc-switch' });
}
// A row with a label, an optional hint and a switch; the whole row toggles.
export function switchRow({ title, hint = '', checked = false, onChange, disabled = false, busy = false } = {}) {
  const titleId = nextId('kc-switch-title');
  const control = switchControl({ checked, onChange, disabled, labelledBy: titleId, busy });
  const row = el('div', { class: `kc-switch-row${disabled ? ' is-disabled' : ''}` }, [
    el('div', { class: 'kc-row-text' }, [el('span', { class: 'kc-row-title', id: titleId, text: title }), hint ? el('span', { class: 'kc-row-hint', text: hint }) : null]),
    control,
  ]);
  row.addEventListener('click', event => { if (event.target !== control) control.click(); });
  row.control = control;
  return row;
}

// -- Segmented control ------------------------------------------------------------------------------
export function segmented(options) { return kairosSegmented({ ...options, className: `kc-segmented${options.className ? ` ${options.className}` : ''}` }); }

// -- Number field -----------------------------------------------------------------------------------
// A text field with − and + (WAI-ARIA spinbutton). Arrow keys step, Shift steps by ten, Page Up and Down by
// ten, Home and End go to the ends. Dragging sideways on the label scrubs the value. Never a native spinner.
export function numberField({ label, value = 0, min = -Infinity, max = Infinity, step = 1, unit = '', onChange, disabled = false, busy = false } = {}) {
  const id = nextId('kc-number');
  let current = clamp(Number(value) || 0, min, max);
  const labelNode = el('label', { class: 'kc-number-label', for: id, text: label });
  const input = el('input', { class: 'kc-number-input', id, type: 'text', inputmode: 'decimal', role: 'spinbutton', autocomplete: 'off', spellcheck: 'false' });
  const down = el('button', { type: 'button', class: 'kc-number-step', 'aria-label': `Less ${label.toLowerCase()}`, tabindex: '-1' }, [svg('minus')]);
  const up = el('button', { type: 'button', class: 'kc-number-step', 'aria-label': `More ${label.toLowerCase()}`, tabindex: '-1' }, [svg('plus')]);
  const box = el('div', { class: 'kc-number-box' }, [down, input, unit ? el('span', { class: 'kc-number-unit', 'aria-hidden': 'true', text: unit }) : null, up]);
  const root = el('div', { class: 'kc-number' }, [labelNode, box]);
  if (Number.isFinite(min)) input.setAttribute('aria-valuemin', String(min));
  if (Number.isFinite(max)) input.setAttribute('aria-valuemax', String(max));
  const show = () => {
    input.value = String(current);
    input.setAttribute('aria-valuenow', String(current));
    input.setAttribute('aria-valuetext', unit ? `${current} ${unit}` : String(current));
    down.disabled = input.disabled || current <= min;
    up.disabled = input.disabled || current >= max;
  };
  const set = (next, notify = true) => {
    const value2 = roundTo(clamp(next, min, max), step);
    if (value2 === current) { show(); return; }
    current = value2; show();
    if (notify) onChange?.(current);
  };
  input.addEventListener('keydown', event => {
    if (root.getAttribute('aria-busy') === 'true') return;
    const big = step * 10;
    const moves = { ArrowUp: event.shiftKey ? big : step, ArrowDown: -(event.shiftKey ? big : step), PageUp: big, PageDown: -big };
    if (event.key in moves) { event.preventDefault(); set(current + moves[event.key]); }
    else if (event.key === 'Home' && Number.isFinite(min)) { event.preventDefault(); set(min); }
    else if (event.key === 'End' && Number.isFinite(max)) { event.preventDefault(); set(max); }
    else if (event.key === 'Enter') { event.preventDefault(); commit(); }
    else if (event.key === 'Escape') { input.value = String(current); }
  });
  const commit = () => { const typed = parseFloat(input.value.replace(',', '.')); if (Number.isFinite(typed)) set(typed); else show(); };
  input.addEventListener('blur', commit);
  // Holding − or + repeats after a short wait.
  const hold = (button, sign) => {
    let timer = 0;
    const stopHold = () => { clearTimeout(timer); timer = 0; };
    button.addEventListener('pointerdown', event => {
      if (button.disabled || event.button !== 0) return;
      event.preventDefault();
      const tick = (wait) => { set(current + sign * (event.shiftKey ? step * 10 : step)); timer = setTimeout(() => tick(60), wait); };
      tick(400);
      input.focus({ focusVisible: false });
    });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stopHold);
  };
  hold(down, -1); hold(up, 1);
  // Scrub: drag left or right on the label; each 4 px is one step (Shift: ten).
  labelNode.addEventListener('pointerdown', event => {
    if (event.button !== 0 || input.disabled) return;
    const startX = event.clientX, startValue = current;
    let moved = false;
    labelNode.setPointerCapture?.(event.pointerId);
    const move = e => {
      const steps = Math.round((e.clientX - startX) / 4);
      if (!moved && Math.abs(e.clientX - startX) < 3) return;
      moved = true; root.classList.add('is-scrubbing');
      set(startValue + steps * (e.shiftKey ? step * 10 : step));
    };
    const end = () => {
      labelNode.removeEventListener('pointermove', move);
      root.classList.remove('is-scrubbing');
      if (moved) input.focus({ focusVisible: false });
    };
    labelNode.addEventListener('pointermove', move);
    labelNode.addEventListener('pointerup', end, { once: true });
    labelNode.addEventListener('pointercancel', end, { once: true });
  });
  const setDisabled = on => { input.disabled = !!on; root.classList.toggle('is-disabled', !!on); show(); };
  setDisabled(disabled);
  setBusy(root, busy);
  root.setDisabled = setDisabled;
  root.setBusy = on => setBusy(root, on);
  root.setValue = next => set(Number(next), false);
  Object.defineProperty(root, 'value', { get: () => current });
  root.input = input;
  return root;
}

// -- Slider ---------------------------------------------------------------------------------------------
// A track and a handle (WAI-ARIA slider). Arrow keys step, Page Up and Down step by ten, Home and End go to
// the ends; clicking or dragging the track moves the handle.
export function slider({ label, value = 0, min = 0, max = 100, step = 1, valueText, onChange, disabled = false, showValue = true } = {}) {
  let current = clamp(Number(value), min, max);
  const labelId = nextId('kc-slider-label');
  const handle = el('div', { class: 'kc-slider-handle', role: 'slider', tabindex: '0', 'aria-labelledby': labelId,
    'aria-valuemin': String(min), 'aria-valuemax': String(max), 'aria-orientation': 'horizontal' });
  const fill = el('div', { class: 'kc-slider-fill', 'aria-hidden': 'true' });
  const track = el('div', { class: 'kc-slider-track' }, [fill, handle]);
  const out = el('span', { class: 'kc-slider-value', 'aria-hidden': 'true' });
  const root = el('div', { class: 'kc-slider' }, [
    el('div', { class: 'kc-slider-head' }, [el('span', { class: 'kc-field-label', id: labelId, text: label }), showValue ? out : null]),
    track,
  ]);
  const show = () => {
    const share = max === min ? 0 : (current - min) / (max - min);
    root.style.setProperty('--kc-slider-at', `${share * 100}%`);
    const text = valueText ? valueText(current) : String(current);
    handle.setAttribute('aria-valuenow', String(current));
    handle.setAttribute('aria-valuetext', text);
    out.textContent = text;
  };
  const set = (next, notify = true) => {
    const snapped = roundTo(clamp(Math.round((next - min) / step) * step + min, min, max), step);
    if (snapped === current) return;
    current = snapped; show();
    if (notify) onChange?.(current);
  };
  handle.addEventListener('keydown', event => {
    if (handle.getAttribute('aria-disabled') === 'true') return;
    const big = Math.max(step, (max - min) / 10);
    const moves = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big };
    if (event.key in moves) { event.preventDefault(); set(current + moves[event.key]); }
    else if (event.key === 'Home') { event.preventDefault(); set(min); }
    else if (event.key === 'End') { event.preventDefault(); set(max); }
  });
  const fromPointer = event => {
    const box = track.getBoundingClientRect();
    set(min + clamp((event.clientX - box.left) / Math.max(1, box.width), 0, 1) * (max - min));
  };
  track.addEventListener('pointerdown', event => {
    if (event.button !== 0 || handle.getAttribute('aria-disabled') === 'true') return;
    event.preventDefault();
    track.setPointerCapture?.(event.pointerId);
    root.classList.add('is-dragging');
    fromPointer(event);
    handle.focus({ focusVisible: false });
    const move = e => fromPointer(e);
    const end = () => { track.removeEventListener('pointermove', move); root.classList.remove('is-dragging'); };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', end, { once: true });
    track.addEventListener('pointercancel', end, { once: true });
  });
  const setDisabled = on => {
    handle.setAttribute('aria-disabled', String(!!on));
    handle.tabIndex = on ? -1 : 0;
    root.classList.toggle('is-disabled', !!on);
  };
  setDisabled(disabled);
  show();
  root.setValue = next => set(Number(next), false);
  root.setDisabled = setDisabled;
  Object.defineProperty(root, 'value', { get: () => current });
  root.handle = handle;
  return root;
}

// -- Swatch picker ---------------------------------------------------------------------------------------
// A row of theme swatches (WAI-ARIA radio group): a ring marks the picked one; arrow keys move the choice.
// swatches: [{ value, name, color }] where color is a theme token, e.g. 'var(--rd-gold)'.
export function swatchPicker({ label, swatches = [], value, onChange, disabled = false } = {}) {
  const group = el('div', { class: 'kc-swatches', role: 'radiogroup', 'aria-label': label });
  let selected = Math.max(0, swatches.findIndex(s => s.value === value));
  const buttons = swatches.map((swatch, index) => {
    const button = el('button', { type: 'button', role: 'radio', class: 'kc-swatch', 'aria-label': swatch.name }, [
      el('span', { class: 'kc-swatch-chip', 'aria-hidden': 'true' })]);
    button.style.setProperty('--kc-swatch', swatch.color);
    button.addEventListener('click', () => pick(index, true));
    button.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      let next = event.key === 'Home' ? 0 : event.key === 'End' ? swatches.length - 1 : step ? (selected + step + swatches.length) % swatches.length : -1;
      if (next < 0) return;
      event.preventDefault();
      pick(next, true);
      buttons[next].focus();
    });
    tooltip(button, swatch.name);
    return button;
  });
  const pick = (index, notify) => {
    if (group.getAttribute('aria-disabled') === 'true') return;
    selected = index;
    buttons.forEach((b, i) => { b.setAttribute('aria-checked', String(i === index)); b.tabIndex = i === index ? 0 : -1; });
    if (notify) onChange?.(swatches[index].value);
  };
  group.append(...buttons);
  pick(selected, false);
  if (disabled) { group.setAttribute('aria-disabled', 'true'); buttons.forEach(b => { b.disabled = true; }); }
  group.setValue = v => { const index = swatches.findIndex(s => s.value === v); if (index >= 0) pick(index, false); };
  return group;
}

// -- Underline tabs ------------------------------------------------------------------------------------
// A quiet row of text tabs (WAI-ARIA tablist, automatic activation) with a thin gold underline that slides
// to the current one. tabs: [{ id, text, disabled }]. Panels are the caller's; each tab's aria-controls is
// `${id}-panel` when `panels` is true.
export function underlineTabs({ label, tabs = [], value, onChange, panels = false } = {}) {
  const list = el('div', { class: 'kc-tabs', role: 'tablist', 'aria-label': label });
  const bar = el('span', { class: 'kc-tabs-underline', 'aria-hidden': 'true' });
  let current = tabs.some(t => t.id === value) ? value : tabs[0]?.id;
  const buttons = tabs.map(tab => {
    const button = el('button', { type: 'button', role: 'tab', class: 'kc-tab', id: `${tab.id}-tab`, text: tab.text });
    if (panels) button.setAttribute('aria-controls', `${tab.id}-panel`);
    if (tab.disabled) { button.disabled = true; button.setAttribute('aria-disabled', 'true'); }
    button.addEventListener('click', () => choose(tab.id, true));
    button.addEventListener('keydown', event => {
      const usable = buttons.filter(b => !b.disabled);
      const at = usable.indexOf(button);
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      const next = event.key === 'Home' ? usable[0] : event.key === 'End' ? usable.at(-1) : step ? usable[(at + step + usable.length) % usable.length] : null;
      if (!next) return;
      event.preventDefault();
      next.focus();
      next.click();
    });
    return button;
  });
  const place = () => {
    const active = buttons[tabs.findIndex(t => t.id === current)];
    if (!active || !list.isConnected) return;
    list.style.setProperty('--kc-tab-x', `${active.offsetLeft}px`);
    list.style.setProperty('--kc-tab-w', `${active.offsetWidth}px`);
  };
  const choose = (id, notify) => {
    current = id;
    buttons.forEach((b, i) => {
      const on = tabs[i].id === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    place();
    if (notify) onChange?.(id);
  };
  list.append(...buttons, bar);
  choose(current, false);
  // The underline is measured once the row is laid out, and again whenever its size changes.
  if (typeof ResizeObserver === 'function') new ResizeObserver(place).observe(list);
  requestAnimationFrame(place);
  list.setValue = id => choose(id, false);
  return list;
}

// -- Library tab strip -------------------------------------------------------------------------------------
// The open items (spec 2.2): the same shape as the top bar's tabs. The active tab joins the content below,
// inactive tabs have no box, and close shows on hover, keyboard focus and the active tab. Drag to reorder,
// middle-click closes, and tabs that do not fit move into an overflow menu. No new keyboard shortcut.
// tabs: [{ id, title, iconName }]. The caller keeps the list; the strip reports onSelect, onClose and onReorder.
export function libraryTabStrip({ label = 'Open items', tabs = [], active, onSelect, onClose, onReorder } = {}) {
  let items = tabs.slice();
  // `active: null` is allowed: no tab is open while a section page shows.
  let current = active === undefined ? items[0]?.id : active;
  const list = el('div', { class: 'kc-libtabs-list', role: 'tablist', 'aria-label': label });
  const overflow = el('button', { type: 'button', class: 'kc-icon-btn kc-libtabs-more', 'aria-label': 'More open items', 'aria-haspopup': 'menu', 'aria-expanded': 'false', hidden: true }, [svg('chevronDown')]);
  tooltip(overflow, 'More open items');
  const strip = el('div', { class: 'kc-libtabs' }, [list, overflow]);
  let dragId = null;

  const close = id => {
    const index = items.findIndex(t => t.id === id);
    if (index < 0) return;
    const wasActive = id === current;
    // A caller that keeps the list itself (and has already called setTabs) returns true: the strip only redraws.
    if (onClose?.(id) === true) {
      draw();
      const target = list.querySelector('.kc-libtab-open[tabindex="0"]');
      (target || overflow.hidden === false && overflow || null)?.focus();
      return;
    }
    items.splice(index, 1);
    if (wasActive) {
      const next = items[index] || items[index - 1];
      current = next?.id;
      if (next) onSelect?.(next.id);
    }
    draw();
    const focusTarget = list.querySelector(`[data-tab-id="${CSS.escape(String(current ?? ''))}"] .kc-libtab-open`);
    focusTarget?.focus();
  };
  // The caller hears first, while focus is still on the tab it came from (it may draw the page again).
  const choose = id => { current = id; onSelect?.(id); draw(); };

  const draw = () => {
    // With no open item (a section page shows), the first tab is the one Tab reaches.
    const reachable = items.some(t => t.id === current) ? current : items[0]?.id;
    list.replaceChildren(...items.map(tab => {
      const on = tab.id === current;
      const open = el('button', { type: 'button', role: 'tab', class: 'kc-libtab-open', 'aria-selected': String(on), tabindex: tab.id === reachable ? '0' : '-1' }, [
        tab.iconName ? svg(tab.iconName) : null, el('span', { class: 'kc-libtab-title', text: tab.title })]);
      const shut = el('button', { type: 'button', class: 'kc-libtab-close', 'aria-label': `Close ${tab.title}`, tabindex: '-1' }, [svg('close')]);
      tooltip(shut, `Close ${tab.title}`);
      const feet = ['is-left', 'is-right'].map(side => el('span', { class: `kc-libtab-foot ${side}`, 'aria-hidden': 'true' }));
      const node = el('div', { class: `kc-libtab${on ? ' is-active' : ''}`, draggable: 'true' }, [open, shut, ...feet]);
      node.dataset.tabId = tab.id;
      node.dataset.kind = tab.kind || '';
      open.addEventListener('click', () => choose(tab.id));
      shut.addEventListener('click', event => { event.stopPropagation(); close(tab.id); });
      node.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); close(tab.id); } });
      node.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
      open.addEventListener('keydown', event => {
        const at = items.findIndex(t => t.id === tab.id);
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        let next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : step ? (at + step + items.length) % items.length : -1;
        if (event.key === 'Delete') { event.preventDefault(); close(tab.id); return; }
        if (next < 0) return;
        event.preventDefault();
        choose(items[next].id);
        list.querySelectorAll('.kc-libtab-open')[next]?.focus();
      });
      // Drag to reorder (pointer only; the order is also the caller's to change from a menu).
      node.addEventListener('dragstart', event => { dragId = tab.id; node.classList.add('is-dragging'); event.dataTransfer?.setData('text/plain', String(tab.id)); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; });
      node.addEventListener('dragend', () => { dragId = null; node.classList.remove('is-dragging'); list.querySelectorAll('.is-drop-target').forEach(n => n.classList.remove('is-drop-target')); });
      node.addEventListener('dragover', event => { if (dragId === null || dragId === tab.id) return; event.preventDefault(); node.classList.add('is-drop-target'); });
      node.addEventListener('dragleave', () => node.classList.remove('is-drop-target'));
      node.addEventListener('drop', event => {
        event.preventDefault();
        node.classList.remove('is-drop-target');
        if (dragId === null || dragId === tab.id) return;
        const from = items.findIndex(t => t.id === dragId), to = items.findIndex(t => t.id === tab.id);
        const [moved] = items.splice(from, 1);
        items.splice(to, 0, moved);
        draw();
        onReorder?.(items.map(t => t.id));
      });
      return node;
    }));
    fit();
  };
  // Tabs past the strip's right edge hide; the overflow menu lists them (the active one always stays in view).
  // Measured in one pass, written in another: every width is read before any tab is hidden (hiding a tab and then reading the
  // next one's width made the browser lay the strip out again for each tab), and only the tabs that change are written.
  const fit = () => {
    if (!strip.isConnected) return;
    const nodes = [...list.children];
    for (const n of nodes) if (n.hidden) n.hidden = false;
    overflow.hidden = true;
    const room = list.clientWidth;
    if (list.scrollWidth <= room + 1) return;
    overflow.hidden = false;
    const roomNow = list.clientWidth;
    const widths = nodes.map(n => n.offsetWidth + 4);
    // Room for the active tab is kept first; the others fill what is left in order, and the rest go to the menu.
    const active = nodes.findIndex(n => n.classList.contains('is-active'));
    let used = active >= 0 ? widths[active] : 0;
    let full = false;
    const hide = [];
    nodes.forEach((node, i) => {
      if (i === active) return;
      if (full || used + widths[i] > roomNow) { hide.push(node); full = true; }
      else used += widths[i];
    });
    for (const node of hide) node.hidden = true;
  };
  overflow.addEventListener('click', () => {
    const hidden = [...list.children].filter(n => n.hidden).map(n => items.find(t => String(t.id) === n.dataset.tabId)).filter(Boolean);
    openMenu(overflow, hidden.map(tab => ({ label: tab.title, onSelect: () => choose(tab.id) })), { align: 'end', className: 'kc-menu' });
  });
  const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
  watcher?.observe(strip);
  strip.dispose = () => watcher?.disconnect();
  draw();
  strip.setTabs = (next, nextActive = current) => { items = next.slice(); current = nextActive; draw(); };
  strip.getTabs = () => items.map(t => t.id);
  return strip;
}

// -- Disclosure section ---------------------------------------------------------------------------------------
// A button with aria-expanded and a chevron that turns (WAI-ARIA disclosure), replacing <details>/<summary>.
export function disclosure({ title, open = false, content, meta = '', onToggle, level = 0 } = {}) {
  const panelId = nextId('kc-disclosure');
  const button = el('button', { type: 'button', class: 'kc-disclosure-btn', 'aria-expanded': String(!!open), 'aria-controls': panelId }, [
    svg('chevronDown'), el('span', { class: 'kc-disclosure-title', text: title }), meta ? el('span', { class: 'kc-disclosure-meta', text: meta }) : null]);
  const panel = el('div', { class: 'kc-disclosure-panel', id: panelId }, [].concat(content || []));
  panel.hidden = !open;
  const root = el('div', { class: `kc-disclosure${open ? ' is-open' : ''}` }, [level ? el('div', { role: 'heading', 'aria-level': String(level) }, [button]) : button, panel]);
  const set = (next, notify) => {
    button.setAttribute('aria-expanded', String(next));
    panel.hidden = !next;
    root.classList.toggle('is-open', next);
    if (notify) onToggle?.(next);
  };
  button.addEventListener('click', () => set(button.getAttribute('aria-expanded') !== 'true', true));
  root.setOpen = next => set(!!next, false);
  root.button = button;
  return root;
}

// -- Popover --------------------------------------------------------------------------------------------------------
// One floating panel for a comment thread, the Map's hover card, the Ask Kairos bar: a non-modal dialog on
// <body>, placed by fitMenu() beside its anchor. Escape or a click outside closes it; focus goes back to the anchor.
let openPopoverHandle = null;
export function openPopover(anchor, content, { label, prefer = 'below', align = 'start', focus = true, onClose, className = '' } = {}) {
  openPopoverHandle?.close(true);
  const pop = el('div', { class: `kc-popover${className ? ` ${className}` : ''}`, role: 'dialog', 'aria-label': label, tabindex: '-1' }, [].concat(content));
  let closed = false;
  const close = (silent = false) => {
    if (closed) return;
    closed = true;
    openPopoverHandle = null;
    document.removeEventListener('keydown', key, true);
    document.removeEventListener('pointerdown', outside, true);
    anchor.setAttribute?.('aria-expanded', 'false');
    const finish = () => pop.remove();
    if (reducedMotion()) finish(); else { pop.dataset.closing = ''; setTimeout(finish, 160); }
    if (!silent && anchor?.isConnected && focus) anchor.focus?.();
    onClose?.();
  };
  const key = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } };
  const outside = event => { if (!pop.contains(event.target) && !anchor.contains?.(event.target)) close(true); };
  document.body.append(pop);
  fitMenu(pop, anchor, { fixed: true, prefer, gap: 8, margin: 12, align });
  anchor.setAttribute?.('aria-expanded', 'true');
  document.addEventListener('keydown', key, true);
  document.addEventListener('pointerdown', outside, true);
  if (focus) (pop.querySelector('button, [href], input, textarea, [tabindex]:not([tabindex="-1"])') || pop).focus();
  openPopoverHandle = { close, pop };
  return { pop, close: () => close() };
}

// -- Tooltip --------------------------------------------------------------------------------------------------
// Shown after a short wait on hover and at once on keyboard focus; the target's aria-describedby points at it.
// Replaces every title= in the Library. Escape hides it. Returns a function that detaches it.
const TOOLTIP_WAIT = 500;
// Tooltips live in <body>; one whose target has left the page (a list drawn again) goes on the next tooltip made.
const placedTips = new Set();
function sweepTips() {
  const now = Date.now();
  for (const entry of placedTips) {
    if (entry.target.isConnected) continue;
    // Placed and orphaned, or never placed and long gone: either way it is let go.
    if (entry.tip.isConnected || now - entry.at > 5000) { entry.tip.remove(); placedTips.delete(entry); }
  }
}
export function tooltip(target, text, { wait = TOOLTIP_WAIT, prefer = 'above' } = {}) {
  sweepTips();
  const tip = el('div', { class: 'kc-tooltip', role: 'tooltip', id: nextId('kc-tooltip'), text });
  const entry = { tip, target, at: Date.now() };
  placedTips.add(entry);
  tip.hidden = true;
  let timer = 0;
  const show = () => {
    clearTimeout(timer);
    if (!target.isConnected) return;
    if (!tip.isConnected) document.body.append(tip);
    tip.hidden = false;
    fitMenu(tip, target, { fixed: true, prefer, gap: 6, margin: 8, align: 'start', cap: 120 });
    // Centred over the target, then kept inside the window.
    const a = target.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.left = `${clamp(a.left + a.width / 2 - w / 2, 8, innerWidth - w - 8)}px`;
  };
  const hide = () => { clearTimeout(timer); tip.hidden = true; };
  const later = () => { clearTimeout(timer); timer = setTimeout(show, wait); };
  const onKey = event => { if (event.key === 'Escape' && !tip.hidden) hide(); };
  const onFocus = () => { if (target.matches(':focus-visible')) show(); };
  const ensure = () => { if (!tip.isConnected) { tip.hidden = true; document.body.append(tip); } };
  // A tooltip that only repeats the target's name (an icon button's) names it instead of describing it,
  // so a screen reader does not read the same words twice.
  const describe = () => {
    if (target.getAttribute('aria-label') === text) { target.setAttribute('aria-labelledby', tip.id); return; }
    const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    if (!ids.includes(tip.id)) target.setAttribute('aria-describedby', [...ids, tip.id].join(' '));
  };
  // The tooltip node joins <body> once the target is on the page, so aria-describedby always resolves.
  if (typeof queueMicrotask === 'function') queueMicrotask(() => { if (target.isConnected) ensure(); });
  describe();
  target.addEventListener('pointerenter', later);
  target.addEventListener('pointerleave', hide);
  target.addEventListener('pointerdown', hide);
  target.addEventListener('focus', () => { ensure(); onFocus(); });
  target.addEventListener('blur', hide);
  target.addEventListener('keydown', onKey);
  target._kcTooltip = tip;
  target.setTooltip = next => { tip.textContent = next; };
  return () => { hide(); tip.remove(); placedTips.delete(entry); target.removeEventListener('pointerenter', later); target.removeEventListener('pointerleave', hide); };
}

// -- Text field and search ----------------------------------------------------------------------------------------
// One styled field. `search: true` adds the magnifier and makes it a searchbox; either way the field has its own
// clear button (shown once there is text) and never the browser's. Escape in a search field clears it first.
export function textField({ label, value = '', placeholder = '', search = false, onInput, onClear, disabled = false, busy = false, hideLabel = search } = {}) {
  const id = nextId('kc-field');
  const input = el('input', { class: 'kc-field-input', id, type: 'text', placeholder, autocomplete: 'off', spellcheck: search ? 'false' : 'true' });
  if (search) input.setAttribute('role', 'searchbox');
  input.value = value;
  const clear = el('button', { type: 'button', class: 'kc-field-clear', 'aria-label': search ? 'Clear search' : `Clear ${label.toLowerCase()}`, tabindex: '-1' }, [svg('close')]);
  const box = el('div', { class: `kc-field-box${search ? ' is-search' : ''}` }, [search ? svg('search') : null, input, clear]);
  const labelNode = el('label', { class: `kc-field-label${hideLabel ? ' kc-visually-hidden' : ''}`, for: id, text: label });
  const root = el('div', { class: 'kc-field' }, [labelNode, box]);
  const sync = () => { clear.hidden = !input.value || input.disabled; };
  input.addEventListener('input', () => { sync(); onInput?.(input.value); });
  clear.addEventListener('click', () => { input.value = ''; sync(); onInput?.(''); onClear?.(); input.focus({ focusVisible: false }); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && search && input.value) { event.preventDefault(); event.stopPropagation(); clear.click(); }
  });
  const setDisabled = on => { input.disabled = !!on; root.classList.toggle('is-disabled', !!on); sync(); };
  setDisabled(disabled);
  setBusy(root, busy);
  root.setBusy = on => setBusy(root, on);
  root.setDisabled = setDisabled;
  root.input = input;
  Object.defineProperty(root, 'value', { get: () => input.value, set: v => { input.value = v; sync(); } });
  return root;
}

// -- Text area ----------------------------------------------------------------------------------------------------
// Grows with its text up to maxRows, then scrolls; styled like the field. Ctrl+Enter (or Cmd+Enter) calls onSubmit.
export function textArea({ label, value = '', placeholder = '', minRows = 2, maxRows = 8, onInput, onSubmit, disabled = false, hideLabel = false } = {}) {
  const id = nextId('kc-area');
  const area = el('textarea', { class: 'kc-area-input', id, placeholder, rows: String(minRows) });
  area.value = value;
  const root = el('div', { class: 'kc-field kc-area' }, [
    el('label', { class: `kc-field-label${hideLabel ? ' kc-visually-hidden' : ''}`, for: id, text: label }),
    el('div', { class: 'kc-field-box kc-area-box' }, [area]),
  ]);
  const grow = () => {
    const style = getComputedStyle(area);
    const line = parseFloat(style.lineHeight) || 20;
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    area.style.height = 'auto';
    const want = clamp(area.scrollHeight, line * minRows + pad, line * maxRows + pad);
    area.style.height = `${want}px`;
    area.style.overflowY = area.scrollHeight > want + 1 ? 'auto' : 'hidden';
  };
  area.addEventListener('input', () => { grow(); onInput?.(area.value); });
  area.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSubmit?.(area.value); } });
  requestAnimationFrame(grow);
  if (disabled) { area.disabled = true; root.classList.add('is-disabled'); }
  root.textarea = area;
  root.grow = grow;
  return root;
}

// -- Resize handle --------------------------------------------------------------------------------------------------
// Between two panes (WAI-ARIA window splitter: a focusable separator with aria-valuenow). Dragging changes the
// size; past `min` it collapses to 0; arrow keys move 16 px (Shift: 64); Enter collapses or restores; a
// double-click restores the default. onChange(size) gets every new size; the caller applies and remembers it.
export function resizeHandle({ label, value, min = 160, max = 520, defaultValue = value, collapsible = true, edge = 'start', onChange, disabled = false } = {}) {
  let current = value;
  let beforeCollapse = value || defaultValue;
  const handle = el('div', { class: 'kc-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': label,
    'aria-valuemin': String(collapsible ? 0 : min), 'aria-valuemax': String(max) });
  // edge: which side of the handle the pane sits on. 'start' (pane on the left): dragging right grows it.
  const sign = edge === 'start' ? 1 : -1;
  const set = (next, notify = true) => {
    let size = Math.round(next);
    if (collapsible && size < min * 0.6) size = 0; else size = clamp(size, min, max);
    if (size) beforeCollapse = size;
    current = size;
    handle.setAttribute('aria-valuenow', String(size));
    handle.classList.toggle('is-collapsed', size === 0);
    if (notify) onChange?.(size);
  };
  handle.addEventListener('keydown', event => {
    if (handle.getAttribute('aria-disabled') === 'true') return;
    const step = event.shiftKey ? 64 : 16;
    const moves = { ArrowRight: step * sign, ArrowLeft: -step * sign };
    if (event.key in moves) { event.preventDefault(); set((current || (moves[event.key] > 0 ? min - step : 0)) + moves[event.key]); }
    else if (event.key === 'Home') { event.preventDefault(); set(collapsible ? 0 : min); }
    else if (event.key === 'End') { event.preventDefault(); set(max); }
    else if (event.key === 'Enter' && collapsible) { event.preventDefault(); set(current ? 0 : beforeCollapse); }
  });
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || handle.getAttribute('aria-disabled') === 'true') return;
    event.preventDefault();
    const startX = event.clientX, startSize = current;
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add('is-dragging');
    document.documentElement.classList.add('kc-resizing');
    const move = e => set(startSize + (e.clientX - startX) * sign);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.classList.remove('is-dragging');
      document.documentElement.classList.remove('kc-resizing');
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end, { once: true });
    handle.addEventListener('pointercancel', end, { once: true });
  });
  handle.addEventListener('dblclick', () => set(defaultValue));
  tooltip(handle, `${label}: drag to resize, double-click to reset`);
  if (disabled) { handle.setAttribute('aria-disabled', 'true'); handle.tabIndex = -1; }
  set(value, false);
  handle.setValue = v => set(v, false);
  Object.defineProperty(handle, 'value', { get: () => current });
  return handle;
}

// -- Avatar stack -------------------------------------------------------------------------------------------------
// Owners or presence: overlapping initials, at most `max`, then +N. The group is one image with a full name list.
export function avatarStack({ people = [], max = 3, size = 'md' } = {}) {
  const shown = people.slice(0, max), rest = people.length - shown.length;
  const names = people.map(p => p.name);
  const label = names.length <= 1 ? (names[0] || 'No one') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const root = el('div', { class: `kc-avatars kc-avatars-${size}`, role: 'img', 'aria-label': label });
  shown.forEach((person, index) => {
    const initials = person.initials || person.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    const chip = el('span', { class: `kc-avatar kc-avatar-tone-${(person.tone ?? index) % 4}`, 'aria-hidden': 'true', text: initials });
    root.append(chip);
  });
  if (rest > 0) root.append(el('span', { class: 'kc-avatar kc-avatar-more', 'aria-hidden': 'true', text: `+${rest}` }));
  return root;
}

// -- Busy spinner -------------------------------------------------------------------------------------------------
export function spinner(label = 'Working') { return el('span', { class: 'kc-spinner', role: 'status', 'aria-label': label }); }

// -- Themed scrollbars --------------------------------------------------------------------------------------------
// Marks a scrolling pane so it gets the app's thin themed scrollbar (library-controls.css .kc-scroll).
export function themedScroll(node) { node.classList.add('kc-scroll'); return node; }

