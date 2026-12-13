// Kip (Kip K3, 2026-12-04): the companion page. One Kip, one thread: this is Kip's existing main conversation (the front desk's own
// bot page, botsShell.js) laid out as a companion, inside Kairos, not Bots mode. The sidebar row, Kip's card in Bots, a notification
// and a link all land here (app.js routeLegacy). Options: sessionId (a conversation to land on), messageId, panel (a settings section).
//
// The Bots stylesheets are scoped to [data-app-mode="bots"] (the bot page's chat, composer, cards and approvals are drawn by them, and so are
// the menus and panels it opens on the page's root). The app stays in Kairos mode: only <body> carries that scope while this page is open,
// so every Bots rule applies below it and nothing that reads the mode off <html> (the Bots welcome, the Bots popup, the sidebar) notices.
import { render as renderBotPage } from './botsShell.js';
import { companion, refreshCompanion } from '../kipCompanion.js';
import { loadBotsCss } from '../botsUi.js';
import { mountChatBackdrop } from '../chatBackdrop.js';

export async function render(container, tabId, options = {}) {
  container.classList.add('kip-view');
  await loadBotsCss('/static/css/kip-companion.css');
  const record = companion() || await refreshCompanion();
  if (!record) {
    const note = document.createElement('div');
    note.className = 'empty-state'; note.setAttribute('role', 'status');
    note.textContent = 'Kip is not set up on this account yet.';
    container.replaceChildren(note);
    return undefined;
  }
  // The scope goes on before the page draws, and comes off with the page (or at once if the page did not draw).
  document.body.dataset.appMode = 'bots';
  let result;
  try { result = await renderBotPage(container, 'kip', { ...options, agentId: record.bot_id, sessionId: options.sessionId || record.main_thread_id, companion: true }); }
  catch (error) { delete document.body.dataset.appMode; throw error; }
  if (typeof result !== 'function') { delete document.body.dataset.appMode; return result; }
  // The same background a chat has: its own backdrop, on the sky once there is a conversation (chat.js does the same for an open chat).
  const backdrop = mountChatBackdrop(container);
  backdrop.show('sky');
  return () => { try { result(); } finally { backdrop.dispose(); delete document.body.dataset.appMode; } };
}
