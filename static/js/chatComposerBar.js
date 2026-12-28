// The prompt bar of a chat, as one piece (2026-12-04). Chats (views/chat.js) builds its bar here, and Kip's conversation
// (botsComposer.js, bar mode) builds the same one, so the two cannot drift: the same elements, ids and classes, styled by the same
// rules (style.css, interface.css, chat.css and the prompt rules in redesign-chat.css, which name both views).
//
//   .glass.chat-input-bar.border-beam
//     .chat-input-top       > textarea#chat-input
//     .chat-input-bottom
//       .chat-input-left    > .overflow-wrapper > button#overflow-plus-btn      (the + menu; its owner adds the menu)
//       .chat-input-right   > button#chat-mic (Dictate), button#chat-send       (its owner may add more round buttons before Send)
//
// Only one view is on screen at a time (app.js replaces #view-content), so the ids stay unique. This file draws and never decides:
// what + opens, what Dictate and Send do and when Send becomes Stop belong to the owner. No imports, so Node can load it.

export const BAR_ICONS = {
  plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  stop: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  mic: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
  send: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
};

function make(tag, attrs = {}, children = [], html = '') {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) node.setAttribute(key, value);
  for (const child of children) node.append(child);
  if (html) node.insertAdjacentHTML('beforeend', html);
  return node;
}

// placeholder and label are the textarea's; menuId is the id of the menu the + button opens, when it has one.
export function createComposerBar({ placeholder = '', label = 'Message', menuId = '' } = {}) {
  const input = make('textarea', { id: 'chat-input', rows: '1', placeholder, 'aria-label': label });
  const top = make('div', { class: 'chat-input-top' }, [input]);
  const plus = make('button', { type: 'button', class: 'input-icon-btn', id: 'overflow-plus-btn', title: 'More', 'aria-label': 'Composer options',
    'aria-controls': menuId || undefined, 'aria-expanded': 'false' }, [], BAR_ICONS.plus);
  const plusWrap = make('div', { class: 'overflow-wrapper' }, [plus]);
  const send = make('button', { class: 'btn', id: 'chat-send', title: 'Send', 'aria-label': 'Send message' }, [], BAR_ICONS.send);
  const mic = make('button', { type: 'button', class: 'input-icon-btn chat-mic-btn rd-press', id: 'chat-mic', title: 'Dictate', 'aria-label': 'Dictate a message', 'aria-pressed': 'false' }, [], BAR_ICONS.mic);
  const left = make('div', { class: 'chat-input-left' }, [plusWrap]);
  const right = make('div', { class: 'chat-input-right' }, [mic, send]);
  const bottom = make('div', { class: 'chat-input-bottom' }, [left, right]);
  const bar = make('div', { class: 'glass chat-input-bar border-beam' }, [top, bottom]);
  watchText(bar, input);
  return { bar, input, top, bottom, left, right, plus, plusWrap, mic, send };
}

// .has-text on the bar while the prompt has something in it (its placeholder is not showing): Send turns gold
// (redesign-chat.css). A class, not :has(#chat-input:not(:placeholder-shown)), 2026-12-11: that was checked again on every
// change anywhere in the bar. Typing, and every script that sets the value (a draft put back, the prompt cleared on
// send, dictation), passes through `input` or the value setter wrapped here; setRangeText callers send `input` too.
function watchText(bar, input) {
  if (typeof input.matches !== 'function') return;  // Node tests' stand-in DOM
  const sync = () => {
    const on = !input.matches(':placeholder-shown');
    if (bar.classList.contains('has-text') !== on) bar.classList.toggle('has-text', on);
  };
  const own = typeof HTMLTextAreaElement === 'function' && Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  if (own) Object.defineProperty(input, 'value', { configurable: true, enumerable: true,
    get() { return own.get.call(this); }, set(value) { own.set.call(this, value); sync(); } });
  input.addEventListener('input', sync);
  if (typeof MutationObserver === 'function') new MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ['placeholder'] });
  sync();
}

// Send or Stop. The icon is swapped only when the mode really changes: a new <svg> restarts its pop-in (redesign-chat.css), and this
// runs on every streamed chunk in Chats. Only a swapped one pops in (.is-swapped): on a new page the arrow is there with the bar, and so
// it is where the same bar goes to another conversation (sendMoved): Stop there and Send here is no reply that ended.
const movedTo = new WeakSet();
export const sendMoved = send => { if (send) movedTo.add(send); };
export function paintSend(send, busy) {
  if (!send) return;
  const mode = busy ? 'stop' : 'send';
  const moved = movedTo.delete(send), before = moved ? '' : send.dataset.mode, changed = send.dataset.mode !== mode || !send.firstChild;
  send.dataset.mode = mode;
  send.title = busy ? 'Stop' : 'Send';
  send.setAttribute('aria-label', busy ? 'Stop response' : 'Send message');
  if (changed) { send.classList.toggle('is-swapped', !!before); send.replaceChildren(); send.insertAdjacentHTML('beforeend', busy ? BAR_ICONS.stop : BAR_ICONS.send); }
  else if (moved) send.classList.remove('is-swapped');
}
