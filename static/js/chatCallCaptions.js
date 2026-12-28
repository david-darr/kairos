// Private captions in a Chats call (2.4.0 Four call screens, host feature call_captions): the line being said, as one
// card over the call bar. On this screen only: nothing here is stored, sent or put in the chat, and the transcript switch
// does not move it (nor it the switch). Text size from the call settings (small, medium, large).
import { el } from './api.js';

export const CAPTION_SIZES = ['small', 'medium', 'large'];
const LAST_WORDS = 220;
// The one line to show: { who: 'kairos' | 'you', text } or null. `reply` is what Kairos is saying (null when it is not),
// `hearing` what the microphone is hearing from you. The voice comes first, since it is the one that moves. Pure.
export function captionLine({ active = false, micMuted = false, state = '', hearing = '' } = {}, reply = null) {
  if (!active) return null;
  const clip = text => { const flat = String(text || '').split(/\s+/).filter(Boolean).join(' '); return flat.length > LAST_WORDS ? '…' + flat.slice(-LAST_WORDS) : flat; };
  if (reply && clip(reply)) return { who: 'kairos', text: clip(reply) };
  if (!micMuted && state === 'listening' && clip(hearing)) return { who: 'you', text: clip(hearing) };
  return null;
}
export const captionSize = value => (CAPTION_SIZES.includes(value) ? value : 'medium');

// The card. `dock` is the composer dock. `on()` says whether captions are switched on (the setting and the host feature),
// `size()` the chosen text size. Returns { say(line), clear(), refresh(), remove() }.
export function mountCaptions({ dock, on = () => true, size = () => 'medium' }) {
  const who = el('span', { class: 'chat-call-captions-who' }), words = el('span', { class: 'chat-call-captions-words' });
  const root = el('div', { class: 'chat-call-captions', role: 'status', 'aria-live': 'off', 'aria-label': 'Captions', hidden: true }, [who, words]);
  dock.append(root);
  let line = null;
  function paint() {
    const show = !!line && on();
    root.hidden = !show; root.dataset.size = captionSize(size());
    if (show) { who.textContent = line.who === 'you' ? 'You' : 'Kairos'; root.dataset.who = line.who; words.textContent = line.text; }
  }
  return { say(next) { line = next; paint(); }, clear() { line = null; paint(); }, refresh: paint, remove() { root.remove(); }, root };
}
