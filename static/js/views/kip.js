// Kip (Kip K3, 2026-12-04): the companion page. One Kip, one thread: this is Kip's existing main conversation (the front desk's own
// bot page, botsShell.js) laid out as a companion, inside Kairos, not Bots mode. The sidebar row, Kip's card in Bots, a notification
// and a link all land here (app.js routeLegacy). Options: sessionId (a conversation to land on), messageId, panel (a settings section).
//
// The Bots stylesheets are scoped to [data-app-mode="bots"] (the bot page's chat, composer, cards and approvals are drawn by them, and so are
// the menus and panels it opens on the page's root). The app stays in Kairos mode: only <body> carries that scope while this page is open,
// so every Bots rule applies below it and nothing that reads the mode off <html> (the Bots welcome, the Bots popup, the sidebar) notices.
import { render as renderBotPage } from './botsShell.js';
import { companion, kipUnread, refreshCompanion } from '../kipCompanion.js';
import { loadBotsCss } from '../botsUi.js';
import { mountChatBackdrop } from '../chatBackdrop.js';

// The designed sheets override the companion's at the same specificity, so they must come after it in the page. A bot's page can
// load kip-page.css first (its Routines list and Its computer are Kip's cards, botsShell.js); then the companion's rules won, and
// Kip's face got the old page's top margin and padding and a filled box on hover (David, 2026-12-18). Moved after it, they win again.
const SHEET = name => [...document.querySelectorAll('link[rel="stylesheet"]')].find(link => link.getAttribute('href') === `/static/css/${name}`);
export async function designedAfterCompanion() {
  const base = SHEET('kip-companion.css');
  if (!base) return false;
  const late = ['kip-page.css', 'kip-call.css'].map(SHEET).filter(link => link && (base.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_PRECEDING));
  if (!late.length) return false;
  await Promise.all(late.map(link => new Promise(done => {
    link.addEventListener('load', done, { once: true }); link.addEventListener('error', done, { once: true });
    setTimeout(done, 1500);   // a sheet from the cache may not say it loaded again
    document.head.append(link);
  })));
  return true;
}

export async function render(container, tabId, options = {}) {
  container.classList.add('kip-view');
  await loadBotsCss('/static/css/kip-companion.css');
  const record = companion() || await refreshCompanion();
  if (!record && kipUnread()) {
    let shown = null, left = false;
    const note = document.createElement('div'), words = document.createElement('p'), again = document.createElement('button');
    note.className = 'empty-state'; words.setAttribute('role', 'alert'); words.textContent = 'Kip could not load. Try again in a moment.';
    again.type = 'button'; again.className = 'btn'; again.textContent = 'Try again';
    again.addEventListener('click', async () => { again.disabled = true; const made = await render(container, tabId, options); if (left) made?.(); else shown = made; });
    note.append(words, again); container.replaceChildren(note);
    return () => { left = true; shown?.(); };
  }
  if (!record) {
    const note = document.createElement('div');
    note.className = 'empty-state'; note.setAttribute('role', 'status');
    note.textContent = 'Kip is not set up on this account yet.';
    container.replaceChildren(note);
    return undefined;
  }
  // Kip's page as designed (2.4.0, host feature kip_page, read from the companion record): its own stylesheet over the companion's.
  const designed = !!record.page?.designed;
  container.classList.toggle('kip-designed', designed);
  if (designed) { await Promise.all([loadBotsCss('/static/css/kip-page.css'), loadBotsCss('/static/css/kip-call.css')]); await designedAfterCompanion(); }
  // The scope goes on before the page draws, and comes off with the page (or at once if the page did not draw).
  document.body.dataset.appMode = 'bots';
  let result;
  try { result = await renderBotPage(container, 'kip', { ...options, agentId: record.bot_id, sessionId: options.sessionId || record.main_thread_id, companion: true, designed }); }
  catch (error) { delete document.body.dataset.appMode; throw error; }
  if (typeof result !== 'function') { delete document.body.dataset.appMode; return result; }
  // The same background a chat has: its own backdrop, on the sky once there is a conversation (chat.js does the same for an open chat).
  const backdrop = mountChatBackdrop(container);
  backdrop.show('sky');
  return () => { try { result(); } finally { backdrop.dispose(); delete document.body.dataset.appMode; } };
}
