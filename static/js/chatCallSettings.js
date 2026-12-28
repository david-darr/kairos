// The Call settings card of a call in a chat (2.4.0; Designs\Call setup\spec.md "Call settings during a call" and the
// design chat's answers, 2026-12-18). A sliders button on the call bar, between Mute the voice and End, opens a card
// upward, right-aligned to it and 6 px above the bar, like the device menus: 340 px (Four call screens, 2026-12-18),
// the rows of callSettings.js in three groups split by thin lines: other parts' rows (addCallSettingRow: the Notch's
// "Show calls in the notch") and the bubbles; Private captions with Text size; Save the transcript with Keep it.
// It opens downward when there is no room above; a click outside, Esc or the button again closes it. Switches and
// choices act at once; a choice is dimmed while its switch is off.
import { el } from './api.js';
import { engineRows } from './callVoiceStatus.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { topCall, onPhone } from './callBrowserFloat.js';
import { topRow } from './callTopModel.js';
import { CALL_SETTINGS, CALL_CHOICES, callGroups, callSetting, setCallSetting, callChoice, setCallChoice, onCallSetting, extraCallSettingRows } from './callSettings.js';

const ROOM_ABOVE = 400;   // the card's height with its three groups and a little air

// One row of the card: the words on the left, the switch on the right. Exported for rows other parts make.
// With `fixed` it only says something: no switch, the title dim.
export function callSettingRow({ title, sub = '', on = false, disabled = false, fixed = false, onChange }) {
  const said = el('span', { class: 'chat-call-set-text' }, [el('span', { class: 'chat-call-set-title', text: title }), sub ? el('span', { class: 'chat-call-set-sub', text: sub }) : null]);
  if (fixed) return el('div', { class: 'chat-call-set-row is-fixed' }, [said]);
  const swatch = el('button', { type: 'button', role: 'switch', class: 'chat-call-set-switch', 'aria-checked': String(!!on), 'aria-label': title });
  swatch.disabled = disabled;
  swatch.append(el('span', { class: 'chat-call-set-knob', 'aria-hidden': 'true' }));
  swatch.addEventListener('click', () => {
    const next = swatch.getAttribute('aria-checked') !== 'true';
    swatch.setAttribute('aria-checked', String(next)); onChange?.(next);
  });
  return el('div', { class: `chat-call-set-row${disabled ? ' is-dim' : ''}` }, [said, swatch]);
}

// A choice of a few options side by side (Text size, Keep it): a radio group of buttons. `cls` is the place's own.
export function callChoiceControl(name, { cls = '' } = {}) {
  const spec = CALL_CHOICES[name];
  const box = el('div', { class: `chat-call-seg ${cls}`.trim(), role: 'radiogroup', 'aria-label': spec.title, 'data-choice': name });
  const paint = value => { for (const item of box.children) { const on = item.dataset.value === value; item.setAttribute('aria-checked', String(on)); item.tabIndex = on ? 0 : -1; } };
  spec.options.forEach((option, at) => {
    const item = el('button', { type: 'button', role: 'radio', class: `chat-call-seg-item${name === 'captionSize' ? ` is-size-${at}` : ''}`,
      'data-value': option.value, 'aria-label': option.name || option.label, text: option.label, onclick: () => { setCallChoice(name, option.value); paint(option.value); } });
    box.append(item);
  });
  // Arrow keys move along the group, as a radio group does.
  box.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const items = [...box.children], at = items.findIndex(item => item.getAttribute('aria-checked') === 'true');
    const next = items[(at + step + items.length) % items.length]; next.click(); next.focus();
  });
  paint(callChoice(name));
  box.paint = paint;
  return box;
}
const choiceRow = name => el('div', { class: 'chat-call-set-choice', 'data-choice-row': name }, [el('span', { class: 'chat-call-set-choice-label', text: CALL_CHOICES[name].title }), callChoiceControl(name)]);

export function callSettingsCard({ group, down = () => false, onOpen = () => {}, engines = () => null }) {
  let card = null, offSetting = null;
  const button = el('button', { type: 'button', class: 'chat-call-icon chat-call-settings', 'aria-label': 'Call settings', title: 'Call settings',
    'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: event => { event.stopPropagation(); if (card) close(); else open(); } });
  button.innerHTML = CALL_ICONS.sliders;
  group.append(button);

  function close({ focus = false } = {}) {
    if (!card) return;
    card.remove(); card = null; offSetting?.(); offSetting = null;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', keys, true);
    if (focus) button.focus();
  }
  const outside = event => { if (card && !card.contains(event.target) && !button.contains(event.target)) close(); };
  const keys = event => { if (event.key === 'Escape' && card) { event.stopPropagation(); close({ focus: true }); } };

  // What this browser can do about Keep the call on top (null in the desktop app); known long before the card is opened.
  let top = null;
  topCall().setting().then(value => { top = value; });

  async function open() {
    close(); onOpen();
    const mine = el('div', { class: 'chat-call-settings-card', role: 'dialog', 'aria-label': 'Call settings' }, [el('span', { class: 'chat-call-settings-title', text: 'Call settings' })]);
    card = mine;
    const spec = name => CALL_SETTINGS.find(item => item.name === name);
    const about = topRow(top, { phone: onPhone() });
    const groups = callGroups(top).map(({ settings, choice, extra }) => {
      const box = el('div', { class: 'chat-call-set-group', ...(extra ? { 'data-extra': 'true' } : {}) });
      for (const name of settings) {
        const row = callSettingRow({ title: spec(name).title, sub: name === 'onTop' ? about.sub : spec(name).sub, fixed: name === 'onTop' && !about.can, on: callSetting(name), onChange: on => setCallSetting(name, on) });
        row.dataset.setting = name;
        box.append(row);
      }
      if (choice) { const row = choiceRow(choice); row.classList.toggle('is-dim', !callSetting(settings[0])); row.dataset.of = settings[0]; box.append(row); }
      return box;
    });
    // A change made here or in Settings while the card is open shows here.
    offSetting = onCallSetting((name, value) => {
      if (!card) return;
      if (typeof value === 'boolean') {
        card.querySelector(`[data-setting="${name}"] [role=switch]`)?.setAttribute('aria-checked', String(value));
        card.querySelector(`[data-of="${name}"]`)?.classList.toggle('is-dim', !value);
      } else card.querySelector(`[data-choice="${name}"]`)?.paint(value);
    });
    mine.append(...groups);
    // What is doing each job on this call (host feature voice_events): the model, hearing you, the voice and the audio, apart.
    const rows = engineRows(engines());
    if (rows.length) mine.append(el('dl', { class: 'chat-call-set-engines', 'aria-label': 'How this call works' }, rows.flatMap(row => [el('dt', { text: row.label }), el('dd', { text: row.text })])));
    mine.classList.toggle('is-down', !!down() || group.getBoundingClientRect().top < ROOM_ABOVE);
    group.append(mine);
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', keys, true);
    mine.querySelector('[role=switch]')?.focus({ preventScroll: true });
    const extra = await extraCallSettingRows('card');
    if (card === mine && extra.length) mine.querySelector('.chat-call-set-group[data-extra]')[top ? 'append' : 'prepend'](...extra);
  }
  return { button, close, isOpen: () => !!card, dispose() { close(); button.remove(); } };
}
