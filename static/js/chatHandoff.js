import { el } from './api.js';

// A long chat that continued in a new one (2.4.0 field reports, host feature chat_auto_handoff; services/chat_handoff.py;
// Designs/Field reports/spec.md, section 1). Three pieces, all drawn only from what the server saved or sent, so with the
// feature off none of them ever appears:
//   handoffNote(message)     the old chat's closing card, from the note that carries `handed_off_to`
//   handoffSummary(message)  the new chat's first reply, from the message that carries `handoff_summary`
//   handoffMoved(...)        the toast after the tab moved by itself, with Back to the old one
const FORK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v2a3 3 0 003 3h6a3 3 0 003-3V7M12 12v5"/></svg>';
const openChat = (sessionId) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId } }));
const forkIcon = (cls) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = FORK; return node; };

export function handoffNote(message) {
  const title = message.handed_off_title || 'the new chat';
  const card = el('div', { class: 'chat-handoff-note', role: 'note', 'data-handed-off-to': message.handed_off_to }, [
    forkIcon('chat-handoff-note-icon'),
    el('div', { class: 'chat-handoff-note-text' }, [
      el('div', { class: 'chat-handoff-note-title', text: 'This chat got long, so it continues in a new one' }),
      el('div', { class: 'chat-handoff-note-sub', text: `${title} · with a summary of this one` }),
    ]),
    el('button', { type: 'button', class: 'btn primary chat-handoff-open', text: 'Open', 'aria-label': `Open ${title}`,
      onclick: () => openChat(message.handed_off_to) }),
  ]);
  const row = el('div', { class: 'msg assistant chat-handoff-row' }, [card]);
  if (message.ts) row.dataset.ts = String(message.ts);
  return row;
}

// The summary's points, as the server picked them (services/chat_handoff.py summary_points): at most six, plain text.
export function summaryPoints(info) {
  return Array.isArray(info?.points) ? info.points.slice(0, 6).map(String) : [];
}

export function handoffSummary(message) {
  const info = message.handoff_summary || {};
  const from = info.from_title || 'the earlier chat';
  const link = el('button', { type: 'button', class: 'chat-handoff-from', text: from, onclick: () => openChat(message.continued_from) });
  const count = Number(info.messages) ? ` · ${info.messages} messages` : '';
  const body = el('div', { class: 'chat-handoff-summary-body' }, [
    el('div', { class: 'chat-handoff-summary-heading', text: 'Where we are' }),
    el('ul', { class: 'chat-handoff-points' }, summaryPoints(info).map(point => el('li', { text: point }))),
    (info.files || []).length ? el('div', { class: 'chat-handoff-files',
      text: `Files in play: ${info.files.map(f => String(f).split(/[\\/]/).pop()).join(', ')}` }) : null,
  ]);
  const hide = el('button', { type: 'button', class: 'chat-handoff-hide', text: 'Hide', 'aria-expanded': 'true' });
  const card = el('section', { class: 'chat-handoff-summary', 'aria-label': 'Summary of the earlier chat' }, [
    el('div', { class: 'chat-handoff-summary-top' }, [forkIcon('chat-handoff-summary-icon'),
      el('span', { class: 'chat-handoff-summary-line' }, ['Continued from ', link, count]), hide]),
    body,
  ]);
  hide.addEventListener('click', () => {
    const hidden = !body.hidden;
    body.hidden = hidden;
    hide.textContent = hidden ? 'Show' : 'Hide';
    hide.setAttribute('aria-expanded', String(!hidden));
    card.classList.toggle('is-folded', hidden);
  });
  return card;
}

let moved = null;
export function handoffMoved(oldSessionId, host = document.body) {
  moved?.remove();
  const toast = el('div', { class: 'chat-handoff-toast', role: 'status' }, [
    el('span', { text: 'Moved to a new chat, with a summary' }),
    el('button', { type: 'button', class: 'chat-handoff-back', text: 'Back to the old one', onclick: () => { toast.remove(); openChat(oldSessionId); } }),
  ]);
  host.append(toast);
  moved = toast;
  setTimeout(() => { if (moved === toast) moved = null; toast.remove(); }, 6000);
  return toast;
}
