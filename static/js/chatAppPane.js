// A connected app's own screen beside the chat ("Larger", chatAppScreen.js; Designs/Chats/Connected apps, board Beside). In Chats it
// is one of the chat's side panes, in the chat's one side card (chatPaneLayout.js); in a bot's chat and Kip's, whose own card
// is narrow, a card of its own at the page's right edge. Its header says whose screen it is, always. One at a time.
import { el } from './api.js';
import { mountChatPane } from './chatPaneLayout.js';
import { SCREEN_ICONS } from './chatAppScreen.js';

let shown = null;
const icon = (name, label, onclick) => { const node = el('button', { type: 'button', class: 'as-icon', 'aria-label': label, title: label, onclick }); node.innerHTML = SCREEN_ICONS[name]; return node; };

/** { from, name, head, more, dead, onClose } -> { holder, dead, focused, focus(), close() }, or null where there is no place. */
export function openAppPane({ from, name, head = [], more, dead = null, onClose }) {
  shown?.close();
  const chat = from.closest('.chat-layout'), host = chat || from.closest('.bots-shell') || document.querySelector('#content') || document.body;
  const holder = el('div', { class: 'as-app' });
  const fill = icon('fill', 'Fill the window', () => (layout ? layout.setMaximized(!layout.isMaximized()) : setFill(!panel.classList.contains('is-filling'))));
  const away = icon('close', 'Back into the chat', () => { api.focused = true; close(); });
  const foot = dead ? el('div', { class: 'as-dead' }, [el('span', { class: 'as-dead-words', text: dead.words }),
    dead.link ? el('button', { type: 'button', class: 'as-btn', text: dead.label, onclick: () => dead.open(dead.link) }) : null].filter(Boolean)) : null;
  const panel = el('aside', { class: `artifact-panel as-pane${chat ? '' : ' is-own'}`, role: 'region', 'aria-label': name },
    [el('div', { class: 'as-head' }, [...head, el('span', { class: 'ar-gap' }), fill, more, away]), holder, foot].filter(Boolean));
  let layout = null, closed = false;
  const setFill = on => { panel.classList.toggle('is-filling', on); told(on); };
  const told = on => { const label = on ? 'Back beside the chat' : 'Fill the window'; fill.setAttribute('aria-label', label); fill.title = label; fill.setAttribute('aria-pressed', String(on)); };
  const keys = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !panel.contains(event.target)) return;
    event.preventDefault(); event.stopPropagation();
    if (panel.classList.contains('is-filling')) setFill(false); else { api.focused = true; close(); }
  };
  function close() {
    if (closed) return;
    closed = true;
    if (shown === api) shown = null;
    onClose?.();                    // the frame goes back into the message before its place here is gone
    layout?.dispose(); panel.remove();
  }
  const api = { holder, dead: foot, focused: false, close, focus() { (panel.querySelector('.as-name') || away).focus({ preventScroll: true }); } };
  shown = api;
  panel.addEventListener('keydown', keys);
  panel.addEventListener('pane-maximize', event => told(!!event.detail));
  if (chat) layout = mountChatPane(chat, panel, close, { kind: 'app', keepNarrow: true }); else host.append(panel);
  if (!panel.isConnected) { close(); return null; }
  return api;
}
