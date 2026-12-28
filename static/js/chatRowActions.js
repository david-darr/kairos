// One set of actions for a chat row's menu (its right-click, its ⋯, the keyboard's menu key), shared by the Chats popout
// (chatHistoryPopout.js) and the sidebar's Recent and Active lists (sidebarNav.js), 2026-12-09. Each action reuses the chat
// list's own routes, confirmations and rename (views/chat.js); showConversationMenu adds Open and Open in new window.
import { api } from './api.js';
import { ARCHIVE_ICONS, archiveChats, archiveIsOn } from './chatArchive.js';
import { showConversationMenu } from './redesignConversations.js';
import { canSplit, openSideChat, sideChatSessionId } from './sideChat.js';

/**
 * @param {object} o
 * @param {object} o.session
 * @param {HTMLElement} o.row        the row's button: the menu's anchor, and what a rename stands in for
 * @param {() => any} o.reload       reads the list again and redraws it
 * @param {() => (object[]|Promise<object[]>)} o.projects  the projects, for Move to Project
 * @param {() => void} [o.beforeSide]  runs before Open side by side (the popout closes unless Keep open)
 * @param {(() => void)|null} [o.select]  starts choosing several chats at once (the Chats card, while chats can be archived)
 */
export function chatRowActions({ session, row, reload, projects, beforeSide = () => {}, select = null }) {
  const forge = !!(session?.is_forge || session?.forge);
  return [
    { label: 'Rename', icon: '✎', run: async () => {
      const chat = await import('./views/chat.js');
      let field = null;
      // The field takes the row's place and its indent: a nested chat's row is set in by its level (chat-family.css),
      // which the field's own class does not carry.
      const indent = getComputedStyle(row).marginInlineStart, width = row.getBoundingClientRect().width;
      chat.startRename(row, session, null, null, async () => {
        // The rename field stands where the row was until the list redraws; a list that holds still while a rename is
        // open would otherwise keep the field for good. Put the row back, with focus, then read the list again.
        // Focus goes back to the row only from Enter or Escape, never away from what a click outside chose.
        if (field?.isConnected) {
          const keep = document.activeElement === field || document.activeElement === document.body;
          field.replaceWith(row);
          if (keep) row.focus({ preventScroll: true });
        }
        await reload();
      });
      field = document.activeElement?.classList?.contains('session-rename-input') ? document.activeElement : null;
      if (field && parseFloat(indent) > 0) Object.assign(field.style, { marginInlineStart: indent, width: `${width}px`, maxWidth: `${width}px` });
    } },
    { label: session.starred ? 'Unstar' : 'Star', icon: '☆', run: async () => {
      await api(`/api/sessions/${session.id}/star`, { method: 'POST', body: JSON.stringify({ starred: !session.starred }) });
      reload();
    } },
    { label: 'Move to Project', icon: '□', run: async () => {
      const list = (await projects()) || [];
      if (!row.isConnected) return;
      showConversationMenu({ row, session, actions: [{ id: null, name: 'No Project' }, ...list].map(p => ({
        label: p.name, icon: session.project_id === p.id ? '✓' : '□', run: async () => {
          await api(`/api/sessions/${session.id}/project`, { method: 'POST', body: JSON.stringify({ project_id: p.id }) });
          reload();
        } })) });
    } },
    ...(!forge && canSplit() && ['chat', 'home'].includes(document.documentElement.dataset.view) && sideChatSessionId() !== session.id
      && document.querySelector('#chat-messages')?.dataset.sessionId !== session.id
      ? [{ label: 'Open side by side', icon: '◫', run: () => { beforeSide(); openSideChat(session.id); } }] : []),
    ...(select && archiveIsOn() ? [{ label: 'Select', svg: ARCHIVE_ICONS.select, run: select }] : []),
    // Archive asks nothing; its notice has Undo (chatArchive.js). Forge keeps its own sessions.
    ...(!forge && archiveIsOn() ? [{ label: 'Archive', svg: ARCHIVE_ICONS.archive, run: () => archiveChats([session]) }] : []),
    { label: 'Delete', icon: '×', danger: true, run: async () => {
      const chat = await import('./views/chat.js');
      // Resolves true once the chat is gone and the list has been read again (the sidebar then moves focus on).
      if (!(await chat.deleteSession(session))) return false;
      await reload();
      return true;
    } },
  ];
}
