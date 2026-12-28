// A connected app chosen for one message (host feature chat_app_results; Designs/Chats/Connected apps, section 5, boards Mention
// and Pb-chip; core/turn_apps.py). What chatReferences.js draws with: the "@" list's rows, the chip inside the prompt's first
// line, the chip in the sent message, and the way to an app's own row in Settings > Connectors.
import { api, el } from './api.js';
import { fieldFeatureOn } from './fieldFeatures.js';
import { agentAvatar } from './agentHandoff.js';
import { builtinMark, connectorMark } from './connectorMarks.js';

export const APP = 'app';
export const appsOn = () => fieldFeatureOn('chat_app_results');

// -- the "@" list -----------------------------------------------------------------------------------------------------
const CHAT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
const PLUS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const BUILTIN = { skill: 'skills', tool: 'other', automation: 'terminal', document: 'read', file: 'read', note: 'edit' };
/** What the row's right edge asks for, in the accent, when the app cannot be used yet. */
export const NEEDS = { sign_in: 'Sign in', review: 'Look over its tools' };
export const CONNECT = { kind: 'connect', id: 'connect', label: 'Connect an app' };

function rowMark(item) {
  if (item.kind === APP) return connectorMark({ ...item, name: item.label }, 24);
  if (item.kind === 'agent') return agentAvatar(item.label, item.color, item.id, item.avatar_spec, 24);
  if (item.kind === 'chat') { const mark = builtinMark('other', 24); mark.innerHTML = CHAT; return mark; }
  return builtinMark(BUILTIN[item.kind] || 'other', 24);
}

/** One row's insides: mark, name, what it is, and at the right the account or what it needs first. */
export function fillRow(button, item) {
  button.dataset.kind = item.kind;
  if (item.kind === CONNECT.kind) {
    const plus = el('span', { class: 'chat-at-plus', 'aria-hidden': 'true' });
    plus.innerHTML = PLUS;
    button.append(plus, el('span', { class: 'chat-reference-name', text: item.label }));
    return;
  }
  const need = item.kind === APP && NEEDS[item.state];
  button.append(rowMark(item), el('span', { class: 'chat-reference-name', text: item.label }),
    el('span', { class: 'chat-reference-detail', text: String(item.detail || '').replace(/\.$/, '') }),
    ...(need || item.account ? [el('span', { class: `chat-at-end${need ? ' is-need' : ''}`, text: need || item.account })] : []));
}

// -- the chips --------------------------------------------------------------------------------------------------------
// The message keeps an app's name and mark, not the picture its server sent, which can be large: that is read once from the
// connector, while it is there. Until then, and after the app has gone, the brand's own mark or the first letter shows.
let icons = null;
const readIcons = () => (icons ||= api('/api/mcp-connectors/accounts', { toast: false })
  .then(data => new Map((data.connectors || []).flatMap(group => group.accounts || []).filter(a => a.icon).map(a => [a.id, a.icon])))
  .catch(() => { icons = null; return new Map(); }));

function chipMark(item, size) {
  const mark = connectorMark({ ...item, name: item.label }, size);
  if (!item.icon && !mark.classList.contains('is-logo')) {
    readIcons().then(found => { const icon = found.get(item.id); if (icon) mark.replaceWith(connectorMark({ ...item, icon, name: item.label }, size)); });
  }
  return mark;
}
const named = item => item.account ? `${item.label}, ${item.account}` : item.label;

/** The sent message's apps, inside its first line. `body` is the drawn message; a message with no app is left as it is. */
export function addAppChips(body, references = []) {
  const chosen = (references || []).filter(item => item.kind === APP);
  if (!chosen.length) return false;
  const first = body.firstElementChild?.tagName === 'P' ? body.firstElementChild : body;
  first.prepend(...chosen.map(item => el('span', { class: 'chat-app-chip', title: named(item) }, [chipMark(item, 17), el('span', { text: item.label })])));
  return true;
}

/** The chosen apps in the prompt's own first line: the box's text starts after them. Pressing one takes it off, and so does
    Backspace at the start of the text. remove(item) is the picker's. */
export function mountAppChips(input, host, remove) {
  const strip = el('div', { class: 'chat-app-chips', 'aria-label': 'Apps for this message', role: 'group', hidden: true });
  host.append(strip);
  let chosen = [];
  const place = () => {
    if (strip.hidden) { input.style.textIndent = ''; return; }
    const style = getComputedStyle(input), line = parseFloat(style.lineHeight) || 20;
    const left = input.offsetLeft + parseFloat(style.paddingLeft), room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    strip.style.maxWidth = `${Math.max(60, Math.floor(room * .7))}px`;
    strip.style.left = `${left}px`;
    strip.style.top = `${input.offsetTop + parseFloat(style.paddingTop) + line / 2 - strip.offsetHeight / 2 - input.scrollTop}px`;
    strip.style.visibility = input.scrollTop > line / 2 ? 'hidden' : '';   // the first line is out of sight
    input.style.textIndent = `${strip.offsetWidth + 6}px`;
  };
  const watch = new ResizeObserver(place);
  watch.observe(input); watch.observe(strip);
  const onKey = event => {
    if (event.key !== 'Backspace' || event.defaultPrevented || event.isComposing || !chosen.length || input.selectionStart || input.selectionEnd) return;
    event.preventDefault(); remove(chosen.at(-1));
  };
  input.addEventListener('scroll', place); input.addEventListener('keydown', onKey);
  return {
    paint(items) {
      chosen = items;
      strip.replaceChildren(...items.map(item => el('button', { type: 'button', class: 'chat-app-chip', title: `Take ${named(item)} off this message`,
        'aria-label': `Remove ${named(item)}`, onclick: () => { remove(item); input.focus(); } }, [chipMark(item, 18), el('span', { text: item.label })])));
      strip.hidden = !items.length;
      place();
    },
    dispose() { watch.disconnect(); input.removeEventListener('scroll', place); input.removeEventListener('keydown', onKey); input.style.textIndent = ''; strip.remove(); },
  };
}
