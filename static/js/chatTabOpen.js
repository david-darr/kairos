// A chat in its own window tab (David, 2026-12-11): "Open in new tab" in a conversation's menu (redesignConversations.js),
// middle-click on a chat row opens it in a tab and switches to it, as a browser does with a link; Ctrl+click opens it in a
// background tab. A chat already open in a tab is switched to (or left where it is, in the background), never doubled.
// In T3 the tab joins the shelf. Off when window tabs are off (no wt-on on <html>).
import { formatRoute } from './routes.js';

const ROWS = '.rd-chat-row[data-session-id], .rd-history-open[data-session-id], .session-item[data-session-id]';

export const chatTabsOn = () => document.documentElement.classList.contains('wt-on');

// The address of a conversation: Forge's chats open in Forge, the rest in Chats. Null when the id is not one an address
// can carry.
export function sessionRoute(session) {
  const id = session?.id || '';
  const route = session?.forge || session?.is_forge ? formatRoute('forgeShell', { sessionId: id }) : formatRoute('chat', { sessionId: id });
  return id && route.endsWith(`/${id}`) ? route : null;
}

export async function openSessionInTab(session, { background = false } = {}) {
  const route = sessionRoute(session);
  if (!route) return null;
  const tabs = await import('./tabSwitcher.js');
  return tabs.openTab(route, { background });
}

// Middle-click and Ctrl+click on any chat row. Capture phase, so the row's own click (open here) does not also run.
let installed = false;
export function installChatRowTabClicks() {
  if (installed) return;
  installed = true;
  const rowOf = event => {
    if (!chatTabsOn()) return null;
    const row = event.target.closest?.(ROWS);
    if (!row || event.target.closest('.rd-history-more, .session-rename-input, input, textarea')) return null;
    return { id: row.dataset.sessionId, forge: row.classList.contains('is-forge') || row.closest('.rd-history-row')?.classList.contains('is-forge') };
  };
  // A middle press would otherwise start the browser's autoscroll.
  document.addEventListener('mousedown', event => { if (event.button === 1 && rowOf(event)) event.preventDefault(); }, true);
  document.addEventListener('auxclick', event => {
    if (event.button !== 1) return;
    const session = rowOf(event);
    if (!session || !sessionRoute(session)) return;
    event.preventDefault(); event.stopPropagation();
    openSessionInTab(session);
  }, true);
  document.addEventListener('click', event => {
    if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    const session = rowOf(event);
    if (!session || !sessionRoute(session)) return;
    event.preventDefault(); event.stopPropagation();
    openSessionInTab(session, { background: true });
  }, true);
}
