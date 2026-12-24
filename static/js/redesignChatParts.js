import { el } from './api.js';
import { emptyState } from './kairosParts.js';
import { createMascot } from './mascot.js';
import * as chatStream from './chatStream.js';
import { mountConversations } from './redesignConversations.js';
import { mountHomeCards } from './homeCards.js';
import { mobileOn } from './mobileShared.js';
import { currentHomeWords } from './homeWords.js';

export function chatAge(timestamp) {
  if (!Number.isFinite(Number(timestamp)) || !timestamp) return '';
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - Number(timestamp)) / 60));
  return minutes < 1 ? 'Now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

// Only the stream's real processing sessions appear here. Static roster faces
// are deliberately avoided so live activity and the mascot preference agree.
export function workingChats(sessions, open) {
  const live = sessions.filter(session => chatStream.getInFlight(session.id)?.status === 'processing');
  const section = el('section', { class: 'rd-chat-working', 'aria-label': 'Working now', hidden: !live.length });
  section.append(el('h2', { text: 'Working now' }));
  const row = el('div', { class: 'rd-chat-working-row' });
  for (const session of live) {
    const title = session.title || 'Untitled conversation';
    const button = el('button', { type: 'button', title, 'aria-label': `Open working chat: ${title}`, onclick: () => open(session.id) });
    if (document.documentElement.dataset.mascot !== 'off') button.append(createMascot({ state: 'thinking', size: 42, decorative: true }));
    button.append(el('span', { text: title })); row.append(button);
  }
  section.append(row); return section;
}

// Presentation outside #chat-messages: it must stay empty on New so the
// controller's figure/sky choice and reading-position anchor remain intact.
export function mountChatParts(container, { deferCards = false } = {}) {
  const main = container.querySelector('#chat-main');
  const list = container.querySelector('#sessions-list');
  const panel = container.querySelector('#chat-sessions');
  if (!main || !list || !panel) return () => {};
  // The chat's menus are the popup family's (.rd-menu, redesign-parts.css), which opens and closes by itself; no entrance class here.
  // The heading rotates each time Home opens (homeWords.js; David, 2026-12-18); views/chat.js rolls it.
  const idle = emptyState({ mascotState: 'sleeping', title: currentHomeWords().heading, text: 'Kip is resting until you need it.' });
  idle.classList.add('rd-chat-idle'); idle.hidden = true;
  // The phone launch shell already owns its idle content and bottom dock.
  const dock = container.classList.contains('ms-launch-chat') ? null : main.querySelector('.chat-composer-dock');
  const idleLayout = el('div', { class: 'rd-chat-idle-layout' });
  // .has-board on the layout and on #chat-main, which pads for it (redesign-newchat.css; a class, not :has(), 2026-12-11).
  const showBoard = on => { idleLayout.classList.toggle('has-board', on); main.classList.toggle('has-board', on); };
  // The cards under the composer (homeCards.js): the New chat screen's "At a glance" board. The phone's
  // launch page draws its own below its composer (mobileShell.js).
  // Opening a saved chat (deferCards), the cards wait for `kairos:chat-landed` and mount only if the chat
  // is still empty then, so they read nothing for a start screen nobody sees.
  let cards = null, cardsHost = null, landed = !deferCards;
  const mountCards = () => {
    if (cards || !cardsHost) return;
    cards = mountHomeCards({ host: cardsHost });
    // Kip resting shows only once every read is back and the board is still empty, never for a draw part way through.
    cardsHost.addEventListener('nc:drawn', event => showBoard(!cardsHost.classList.contains('is-empty') || event.detail?.pending > 0));
  };
  if (dock) {
    dock.before(idleLayout);
    idleLayout.append(idle, dock);
    if (!mobileOn()) {
      cardsHost = el('div', { class: 'nc-host', role: 'region', 'aria-label': 'At a glance' });
      cardsHost.hidden = !landed;  // an empty, deferred host takes no room under the composer
      // Until the board has drawn, the start screen is laid out as if it has one: the title alone. The sleeping Kip and
      // "Kip is resting" are only for a board that drew empty (nc:drawn below). Without this they showed for a moment
      // each time Home opened, before the cards arrived (David, 2026-12-11).
      showBoard(true);
      idleLayout.append(cardsHost);
      if (landed) mountCards();
    }
  }
  const disposeConversations = mountConversations(container);

  let wasEmpty = main.classList.contains('is-empty');
  const sync = () => {
    const empty = main.classList.contains('is-empty');
    idle.hidden = !empty;
    if (empty && landed && !cards) { if (cardsHost) cardsHost.hidden = false; mountCards(); }
    else if (cards && empty !== wasEmpty) { if (empty) cards.show(); else if (cardsHost) cardsHost.hidden = true; }
    wasEmpty = empty;
    const busy = chatStream.listInFlight().some(entry => entry.status === 'processing');
    idle.querySelector('p').textContent = busy ? 'Start something new while your other work continues.' : 'Kip is resting until you need it.';
    idle.querySelector('kairos-mascot')?.setAttribute('state', busy ? 'idle' : 'sleeping');
  };
  // The first message is about to land: the cards and the greeting drop away (homeCards.js leave()).
  const onLeave = event => { cards?.leave({ greeting: idle, signal: event.detail }); };
  main.addEventListener('kairos:chat-leave', onLeave);
  const onLanded = () => { landed = true; sync(); };
  if (!landed) main.addEventListener('kairos:chat-landed', onLanded, { once: true });
  const state = new MutationObserver(sync); state.observe(main, { attributes: true, attributeFilter: ['class'] });
  const detach = chatStream.subscribeAll(sync);
  document.addEventListener('kairos:appearance', sync);
  sync();
  return () => {
    disposeConversations(); state.disconnect(); detach();
    main.removeEventListener('kairos:chat-leave', onLeave); main.removeEventListener('kairos:chat-landed', onLanded); cards?.dispose();
    document.removeEventListener('kairos:appearance', sync);
    if (dock) idleLayout.before(dock);
    idleLayout.remove();
    idle.remove();
  };
}
