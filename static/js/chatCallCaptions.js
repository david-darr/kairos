// Private captions in a Chats call (2.4.0 Four call screens, host feature call_captions): the line being said, as one
// card between the chat and the call bar. On this screen only: nothing here is stored, sent or put in the chat, and the
// transcript switch does not move it (nor it the switch). Text size from the call settings (small, medium, large).
// It has its own room, so it never covers the chat, and it is there only for words that are not in view already
// (`captionNeeded`). Whole lines, growing to a limit, then the newest (chat-call.css .chat-call-captions-view).
import { el } from './api.js';

export const CAPTION_SIZES = ['small', 'medium', 'large'];
const LAST_WORDS = 700;   // more than the card's lines hold at any size and width
/** The end of a long text, from a whole word on. Pure. */
export function newestWords(text, most = LAST_WORDS) {
  const flat = String(text || '').split(/\s+/).filter(Boolean).join(' ');
  if (flat.length <= most) return flat;
  const at = flat.indexOf(' ', flat.length - most);
  return at < 0 ? flat.slice(-most) : flat.slice(at + 1);
}
// The one line to show: { who: 'kairos' | 'you', text } or null. `reply` is what Kairos is saying (null when it is not),
// `hearing` what the microphone is hearing from you. The voice comes first, since it is the one that moves. Pure.
export function captionLine({ active = false, micMuted = false, state = '', hearing = '' } = {}, reply = null) {
  if (!active) return null;
  const said = newestWords(reply), heard = newestWords(hearing);
  if (said) return { who: 'kairos', text: said };
  if (!micMuted && state === 'listening' && heard) return { who: 'you', text: heard };
  return null;
}
/**
 * Whether the card is needed. `inChat`: the chat shows these words in view; `inBar`: the call bar holds all of yours.
 * Large text is a choice to read them here, so it always is. Your words, once shown, stay until they are over. Pure.
 */
export function captionNeeded(line, { inChat = false, inBar = false, size = 'medium', shownFor = '' } = {}) {
  if (!line) return false;
  if (size === 'large') return true;
  return line.who === 'you' ? shownFor === 'you' || !inBar : !inChat;
}
export const captionSize = value => (CAPTION_SIZES.includes(value) ? value : 'medium');

// The card. `before` is what it stands over (the prompt bar). `on()` says whether captions are switched on (the setting
// and the host feature), `size()` the chosen text size, `seen(line)` what is in view already ({ inChat, inBar }),
// `room(change)` runs a change of the card's height so the chat keeps its place. Returns { say(line), clear(), refresh(), remove() }.
export function mountCaptions({ before, on = () => true, size = () => 'medium', seen = () => ({}), room = change => change() }) {
  const who = el('span', { class: 'chat-call-captions-who' }), words = el('span', { class: 'chat-call-captions-words' }), text = document.createTextNode('');
  words.append(text);
  const root = el('div', { class: 'chat-call-captions', role: 'status', 'aria-live': 'off', 'aria-label': 'Captions', hidden: true },
    [who, el('span', { class: 'chat-call-captions-view' }, [words])]);
  before.before(root);
  let line = null, shownFor = '';
  function paint() {
    const as = captionSize(size()), show = !!line && on() && captionNeeded(line, { ...seen(line), size: as, shownFor });
    shownFor = show ? line.who : '';
    if (!show) { if (!root.hidden) room(() => { root.hidden = true; }); return; }
    if (!root.hidden && text.data === line.text && root.dataset.who === line.who && root.dataset.size === as) return;
    room(() => { root.dataset.size = as; root.dataset.who = line.who; who.textContent = line.who === 'you' ? 'You' : 'Kairos'; text.data = line.text; root.hidden = false; });
  }
  return { say(next) { line = next; paint(); }, clear() { line = null; paint(); }, refresh: paint, remove() { root.remove(); }, root };
}
