// The notch redesign's prompt bar (host feature notch_redesign; Designs/Notch boards Dark-composer, Dark-model and
// Dark-reply): the Home prompt bar in the notch. One 48 px bar (Add, the field, Dictate, Voice chat, Send) and, for a
// new chat, the knob row under it: the folder ("Choose a folder", admin only), where it runs ("Local"), the
// permission mode ("Ask first"), then the model's usage and the model button, whose list shows each model's usage.
// The reply panel uses the bar alone. Pure building: notchComposer.js owns the draft, sending and the keyboard.
import { modelLogo } from './notchModelMarks.js';

const svg = (size, body, width = '1.8') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const BAR_ICONS = {
  add: svg(16, '<path d="M12 5v14M5 12h14"/>'),
  dictate: svg(16, '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  voice: svg(16, '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>'),
  send: svg(16, '<path d="M12 19V5M6 11l6-6 6 6"/>', '2'),
  folder: svg(14, '<path d="M4 7h6l2 2h8v10H4z"/>'),
  place: svg(14, '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 9h16"/>'),
  shield: svg(14, '<path d="M12 3l7 3v6c0 4-3 7-7 9c-4-2-7-5-7-9V6z"/>'),
  close: svg(12, '<path d="M6 6l12 12M18 6 6 18"/>', '2'),
};
// The permission modes a new chat can start in (routes/session_routes.py permission-mode; Full access is admin only).
export const MODES = [{ id: 'base', label: 'Ask first' }, { id: 'auto', label: 'Full access', admin: true }];
export const modeLabel = id => (MODES.find(mode => mode.id === id) || MODES[0]).label;
// The folder knob's words: the folder's own name, or the invitation.
export function folderLabel(path) {
  const name = String(path || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return name || 'Choose a folder';
}
// A model's quota provider (core/quota_usage.py), by its kind.
const PROVIDER_OF = { claude_cli: 'claude', codex_cli: 'codex', antigravity_cli: 'antigravity' };
export const providerOf = model => model?.provider || PROVIDER_OF[model?.kind] || null;
// "5h 14% · Week 34%": a quota's session and weekly windows, as the Home prompt bar says them.
export function usageWords(snap) {
  const windows = snap?.windows || [];
  const pct = w => `${Math.round(Math.min(Math.max(w.used || 0, 0), 1) * 100)}%`;
  const session = windows.find(w => w.id === 'session'), week = windows.find(w => w.id === 'week' || w.id === 'weekly');
  return [session && `5h ${pct(session)}`, week && `Week ${pct(week)}`].filter(Boolean).join(' · ');
}
export function usedOf(snap) {
  const windows = snap?.windows || [];
  const head = windows.find(w => w.id === 'session') || windows[0];
  return head ? Math.round(Math.min(Math.max(head.used || 0, 0), 1) * 100) : null;
}
// The usage mark: two rings, the outer the 5-hour window, the inner the week.
function usageRings(snap) {
  const windows = snap?.windows || [];
  const share = id => Math.min(Math.max((windows.find(w => w.id === id || (id === 'week' && w.id === 'weekly'))?.used) || 0, 0), 1);
  const ring = (r, used, tone) => `<circle cx="9" cy="9" r="${r}" stroke="var(--n2-line-soft)"/><circle cx="9" cy="9" r="${r}" stroke="${tone}" stroke-dasharray="${(2 * Math.PI * r * used).toFixed(1)} 60" transform="rotate(-90 9 9)"/>`;
  return `<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true">${ring(7, share('session'), 'var(--n2-gold)')}${ring(3.6, share('week'), 'var(--n2-dim)')}</svg>`;
}

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function iconButton(className, label, icon, onClick) {
  const button = h('button', className); button.type = 'button';
  button.setAttribute('aria-label', label); button.innerHTML = icon;
  button.addEventListener('click', event => { event.stopPropagation(); onClick(event); });
  return button;
}

// The bar. `value` and `placeholder` fill the field; the handlers are the composer's.
export function promptBar({ placeholder, value = '', listening = false, sending = false, canSend = true,
  onInput, onKeyDown, onAdd, onDictate, onVoice, onSend, onFieldFocus }) {
  const bar = h('div', 'n2-bar');
  const field = h('textarea', 'n2-field');
  field.rows = 1; field.maxLength = 20000; field.value = value; field.placeholder = placeholder;
  field.setAttribute('aria-label', placeholder);
  field.addEventListener('input', () => onInput?.(field.value));
  field.addEventListener('keydown', event => onKeyDown?.(event));
  // Whether the field has the keyboard (the reply panel asks the window for it only then). It never sends.
  if (onFieldFocus) {
    field.addEventListener('mousedown', () => onFieldFocus(true));
    field.addEventListener('focus', () => onFieldFocus(true));
    field.addEventListener('blur', () => onFieldFocus(false));
  }
  const send = iconButton('n2-send', 'Send message', BAR_ICONS.send, () => onSend?.());
  send.disabled = sending || !canSend;
  bar.append(...[onAdd && iconButton('n2-bar-ic', 'Add', BAR_ICONS.add, onAdd), field,
    onDictate && iconButton(`n2-bar-ic${listening ? ' on' : ''}`, listening ? 'Stop dictation' : 'Dictate', BAR_ICONS.dictate, onDictate),
    onVoice && iconButton('n2-bar-ic', 'Voice chat', BAR_ICONS.voice, onVoice), send].filter(Boolean));
  return { node: bar, field };
}

// The row under the bar. `knobs` is { folder, mode, admin, model, models, snapOf, menu } and the handlers.
export function knobRow({ folder, mode, admin, model, snapOf, onFolder, onMode, onModel, modeMenu }) {
  const row = h('div', 'n2-knobs');
  const start = h('span', 'n2-knobs-start'), end = h('span', 'n2-knobs-end');
  const knob = (icon, text, label, onClick) => {
    const button = h('button', 'n2-knob'); button.type = 'button'; button.setAttribute('aria-label', label);
    const mark = h('span', 'n2-knob-ic'); mark.innerHTML = icon;
    button.append(mark, h('span', 'n2-knob-text', text));
    if (onClick) button.addEventListener('click', event => { event.stopPropagation(); onClick(event); }); else button.disabled = true;
    return button;
  };
  // The folder is admin only (POST /api/sessions/{id}/workspace); without it the chat works in the vault.
  const folderKnob = knob(BAR_ICONS.folder, folderLabel(folder), folder ? `Folder: ${folder}. Click to change.` : 'Choose a folder', admin ? onFolder : null);
  if (!admin) folderKnob.title = 'Folders need an admin account';
  const place = h('span', 'n2-knob n2-knob-static'); const placeMark = h('span', 'n2-knob-ic'); placeMark.innerHTML = BAR_ICONS.place;
  place.append(placeMark, h('span', 'n2-knob-text', 'Local')); place.title = 'Runs on this device';
  const modeKnob = knob(BAR_ICONS.shield, modeLabel(mode), `Permission mode: ${modeLabel(mode)}`, onMode);
  modeKnob.setAttribute('aria-haspopup', 'menu'); modeKnob.setAttribute('aria-expanded', String(!!modeMenu));
  start.append(folderKnob, place, modeKnob);
  const snap = model ? snapOf(model) : null, words = usageWords(snap);
  if (words) {
    const usage = h('span', 'n2-usage'); usage.innerHTML = usageRings(snap);
    usage.append(h('span', '', words)); usage.setAttribute('aria-label', `Usage: ${words}`);
    end.append(usage);
  }
  const modelButton = h('button', 'n2-model'); modelButton.type = 'button';
  modelButton.setAttribute('aria-haspopup', 'menu');
  if (model) {
    modelButton.append(modelLogo(model, 14), h('span', 'n2-model-name', model.name));
    if (model.effort) modelButton.append(h('span', 'n2-model-effort', model.effort));
    modelButton.setAttribute('aria-label', `Model: ${model.name}. Choose another.`);
  } else { modelButton.append(h('span', 'n2-model-name', 'No model')); modelButton.disabled = true; }
  modelButton.addEventListener('click', event => { event.stopPropagation(); onModel?.(modelButton); });
  end.append(modelButton);
  row.append(start, end);
  return { node: row, modelButton, modeKnob };
}

// A menu under a knob: rows 36 px, the current one shaded. `items` are { id, label, logo?, note? }.
export function menu({ label, items, current, onPick }) {
  const node = h('div', 'n2-menu'); node.setAttribute('role', 'menu'); node.setAttribute('aria-label', label);
  for (const item of items) {
    const row = h('button', 'n2-menu-row'); row.type = 'button'; row.setAttribute('role', 'menuitemradio');
    row.setAttribute('aria-checked', String(item.id === current));
    if (item.logo) row.append(item.logo);
    row.append(h('span', 'n2-menu-name', item.label));
    if (item.note) row.append(h('span', 'n2-menu-note', item.note));
    row.addEventListener('click', event => { event.stopPropagation(); onPick(item.id); });
    node.append(row);
  }
  return node;
}
// The model list (board Dark-model): each model's logo, name and how much of its quota is used.
export function modelMenu({ models, current, snapOf, onPick }) {
  return menu({ label: 'Models', current, onPick, items: models.map(model => {
    const used = usedOf(snapOf(model));
    return { id: model.id, label: model.name, logo: modelLogo(model, 14), note: used === null ? '' : `${used}%` };
  }) });
}
