// What a call keeps, said before it starts and after it ends (2.4.0 Voice §5, Designs/Call setup; host feature
// call_kept_notice). Rows come from the call settings on this device, so the card never says something the call will not do.
import { el } from './api.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { callSetting, setCallSetting, callChoice } from './callSettings.js';

const SHOW_KEY = 'kairos:call-show-kept';
export const showKeptBeforeCall = () => { try { return localStorage.getItem(SHOW_KEY) !== 'off'; } catch { return true; } };
export function setShowKeptBeforeCall(on) { try { if (on) localStorage.removeItem(SHOW_KEY); else localStorage.setItem(SHOW_KEY, 'off'); } catch { /* this page only */ } }

// The rows, in plain words. `settings` is { transcript, keepDays, captions }. Pure.
export function keptRows({ transcript = true, keepDays = '', captions = true } = {}) {
  const days = String(keepDays || '');
  return [
    { id: 'audio', label: 'Your voice', text: 'Heard on this computer and turned into text. The sound itself is not saved.' },
    { id: 'transcript', label: 'The words', text: !transcript ? 'Not saved. Only the summary stays in the chat.'
      : days ? `Saved for ${days} days, then deleted.` : 'Saved until you delete them. Only you can see them.' },
    { id: 'summary', label: 'The summary', text: 'Two sentences, written into the chat when the call ends.' },
    { id: 'captions', label: 'Captions', text: captions ? 'Shown on this screen only. Never saved.' : 'Off.' },
  ];
}
// The chip a finished call carries. `details` is the call's saved details (message.call_details); null: it kept nothing known.
export function keptChip(details, now = Date.now()) {
  if (!details) return { text: 'Transcript saved', kind: 'saved' };
  const has = !!(String(details.transcript || '').trim() || (Array.isArray(details.lines) && details.lines.length));
  if (!has) return { text: 'Transcript not saved', kind: 'not-saved' };
  const days = Number(details.keep_days) || 0;
  return { text: days ? `Transcript saved for ${days} days` : 'Transcript saved', kind: 'saved' };
}

// The card above the prompt bar. Resolves true on Start call, false on Cancel, Close or Escape. `bar` is the prompt bar.
export function askKept({ bar, doc = document, settings = () => ({ transcript: callSetting('transcript'), keepDays: callChoice('keepDays'), captions: callSetting('captions') }) } = {}) {
  return new Promise(resolve => {
    const rows = keptRows(settings());
    const list = el('dl', { class: 'chat-call-kept-rows' });
    for (const row of rows) list.append(el('dt', { text: row.label }), el('dd', { text: row.text }));
    const every = el('input', { type: 'checkbox', id: 'chat-call-kept-every' }); every.checked = showKeptBeforeCall();
    const keep = el('label', { class: 'chat-call-kept-every', for: 'chat-call-kept-every' }, [every, el('span', { text: 'Show this before every call' })]);
    const tile = el('span', { class: 'chat-call-setup-tile', 'aria-hidden': 'true' }); tile.dataset.tone = 'gold'; tile.innerHTML = CALL_ICONS.info || CALL_ICONS.warning;
    const finish = answer => { setShowKeptBeforeCall(every.checked); root.remove(); bar.classList.remove('has-call-setup'); resolve(answer); };
    const start = el('button', { type: 'button', class: 'chat-call-setup-button is-gold', 'data-action': 'start', text: 'Start call', onclick: () => finish(true) });
    const cancel = el('button', { type: 'button', class: 'chat-call-setup-button', 'data-action': 'cancel', text: 'Cancel', onclick: () => finish(false) });
    const root = el('section', { class: 'chat-call-setup chat-call-kept', role: 'group', 'aria-label': 'What this call keeps', 'data-kind': 'kept', 'data-tone': 'plain' }, [
      el('div', { class: 'chat-call-setup-top' }, [tile, el('div', { class: 'chat-call-setup-words' }, [el('h3', { class: 'chat-call-setup-title', text: 'What this call keeps' }),
        el('p', { class: 'chat-call-setup-text', text: 'You can change these in the call settings at any time.' })])]),
      list, el('div', { class: 'chat-call-setup-foot' }, [keep, el('div', { class: 'chat-call-setup-buttons' }, [cancel, start])])]);
    root.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); } });
    bar.append(root); bar.classList.add('has-call-setup'); start.focus({ preventScroll: true });
  });
}
export { setCallSetting };
