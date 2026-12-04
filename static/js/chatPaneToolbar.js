import { api, el } from './api.js';
import { paneIsOpen, closePaneKind } from './chatPaneStack.js';
import { showArtifactPane } from './chatContent.js';
import { ICONS } from './icons.js';
import { openBrowser, closeBrowser, isBrowserOpen } from './browserPane.js';
import { openChatWorkspace, isChatWorkspaceOpen, workspaceChangedCount, refreshWorkspace, hasWorkspace, maybeAutoOpenWorkspace, openWorkspaceFile } from './chatWorkspacePane.js';
import { chatSidePanel } from './chatSidePanel.js';

const ICON_CODE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5 10.5 19"/></svg>';
const ICON_GLOBE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';

export function mountChatPaneToolbar({ header, host, getSessionId, backgroundTasks, getComputer, openComputer, menu }) {
  let session = null, designs = 0, makes = 0, disposed = false, revision = 0;
  const toolbar = el('div', { class: 'chat-pane-toolbar', role: 'group', 'aria-label': 'Side panes' });
  const buttons = {};
  // The browser pane is the side browser (browserPane.js), tracked there. Makes (designs and files in one pane) is the stack's 'documents' pane.
  // The Makes pane is the stack's 'documents' pane, or its 'design' pane while it holds a design (that one stacks beside Browser and Computer).
  const kindsOf = kind => kind === 'makes' ? ['documents', 'design'] : [kind];
  const isOpen = kind => kind === 'browser' ? isBrowserOpen() : kind === 'workspace' ? isChatWorkspaceOpen() : kindsOf(kind).some(k => paneIsOpen(host, k));
  const toggle = (kind, open) => {
    if (kind === 'browser') { if (isBrowserOpen()) closeBrowser(); else open(); }
    else if (kind === 'workspace') { if (isChatWorkspaceOpen()) chatSidePanel()?.dismiss('workspace'); else open(); }
    else if (isOpen(kind)) kindsOf(kind).forEach(k => closePaneKind(host, k)); else open();
    paint();
  };
  for (const [kind, label, icon, open] of [
    ['makes', 'Makes', ICONS.library, () => showArtifactPane(buttons.makes)],
    ['workspace', 'Workspace', ICON_CODE, () => openChatWorkspace(getSessionId())],
    ['background', 'Background tasks', ICONS.tasks, () => backgroundTasks.toggle()],
    ['browser', 'Browser', ICON_GLOBE, () => openBrowser('')],
    ['computer', 'Computer', ICONS.computer, openComputer],
  ]) {
    const button = buttons[kind] = el('button', { type: 'button', class: 'chat-pane-icon', 'data-pane-button': kind, title: label, 'aria-label': label, 'aria-pressed': 'false',
      onclick: () => kind === 'background' ? backgroundTasks.toggle() : toggle(kind, open) });
    button.innerHTML = icon || '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="4" y="4" width="16" height="16" rx="3"/></svg>';
    toolbar.append(button);
  }
  const newWindow = el('button', { type: 'button', class: 'chat-pane-icon chat-new-window', title: 'Open chat in new window', 'aria-label': 'Open chat in new window',
    onclick: () => { if (getSessionId()) window.jarvis?.openChatWindow?.(getSessionId()); } });
  newWindow.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="7" width="13" height="13" rx="2"/><path d="M9 3h12v12"/></svg>';
  const menuItem = el('button', { type: 'button', class: 'overflow-menu-item chat-window-menu-item', text: 'Open chat in new window', onclick: () => { menu.classList.add('hidden'); newWindow.click(); } });
  menu.append(menuItem);
  header.insertBefore(toolbar, header.querySelector('.chat-phone-tools')); header.insertBefore(newWindow, header.querySelector('.chat-phone-tools'));
  function paint() {
    const bg = backgroundTasks.getState();
    buttons.background.hidden = !bg.available; buttons.computer.hidden = !getComputer();
    for (const [kind, button] of Object.entries(buttons)) button.setAttribute('aria-pressed', String(isOpen(kind)));
    // The Makes button says there is something in it: this chat has a design, or a make is open.
    const open = Number(document.querySelector('.makes-pane')?.dataset.count || 0);
    buttons.makes.classList.toggle('has-makes', designs > 0 || makes > 0 || open > 0);
    const made = designs + makes;
    buttons.makes.title = open ? `Makes (${open} open)` : made ? `Makes (${made} in this chat)` : 'Makes';
    // The Workspace button says this chat has changed files.
    // Known from the pane's own reads and from file-write packets: opening or switching to a chat costs no extra request.
    // It is offered only in a chat with a reason for one (a folder, or files it made or changed): the family read says so.
    buttons.workspace.hidden = !hasWorkspace(getSessionId());
    const changedFiles = workspaceChangedCount(getSessionId());
    buttons.workspace.classList.toggle('has-changes', changedFiles > 0);
    buttons.workspace.title = changedFiles ? `Workspace (${changedFiles} changed)` : 'Workspace';
    buttons.background.classList.toggle('has-running', bg.count > 0);
    buttons.background.setAttribute('aria-label', `Background tasks${bg.count ? `, ${bg.count} running` : ''}`);
    newWindow.hidden = menuItem.hidden = !window.jarvis?.openChatWindow || !getSessionId() || matchMedia('(max-width: 768px)').matches;
  }
  // Event-driven (2026-11-25): a chat's designs (and, since Makes unit B, its apps, documents, diagrams and code) are read when the
  // chat changes and when one of them changes, not every second.
  async function refresh(force = false) {
    const sid = getSessionId();
    if (sid !== session || force) {
      const changed = sid !== session; session = sid; const request = ++revision;
      if (changed) designs = makes = 0;
      if (sid) {
        const [found, made] = await Promise.all([api(`/api/designs?chat=${encodeURIComponent(sid)}`).catch(() => []),
          api(`/api/makes?chat=${encodeURIComponent(sid)}`).catch(() => [])]);
        if (disposed || request !== revision || getSessionId() !== sid) return;
        designs = Array.isArray(found) ? found.length : 0;
        makes = Array.isArray(made) ? made.length : 0;
      }
    }
    if (!disposed) paint();
  }
  const changedDesign = event => {
    const sid = event.detail?.sessionId;
    if ((event.type === 'kairos:design-changed' || event.type === 'kairos:make-changed') && sid && sid !== getSessionId()) return;
    refresh(true);
  };
  document.addEventListener('kairos:design-changed', changedDesign);
  document.addEventListener('kairos:make-changed', changedDesign);
  document.addEventListener('kairos:chat-session', changedDesign);
  document.addEventListener('kairos:live-snapshot', changedDesign);  // a dropped design packet is made up for by the next snapshot
  const REPAINT = ['kairos:chat-panes', 'kairos:background-ui', 'kairos:makes-changed', 'kairos:workspace-count', 'kairos:workspace-reason', 'kairos:chat-side-panel'];
  for (const event of REPAINT) document.addEventListener(event, paint);
  const wrote = event => {
    if (event.detail?.sessionId !== getSessionId()) return;
    refreshWorkspace(event.detail.sessionId);
    // The first file a chat writes brings its workspace up beside the chat, without taking focus (never on a phone,
    // never over another side pane, never again after the person closed it).
    maybeAutoOpenWorkspace(event.detail.sessionId);
    paint();
  };
  // A file card under a reply: in a chat with a workspace it opens there, at that file. Otherwise the default runs (Chat files).
  const openCard = event => {
    const { sessionId, path } = event.detail || {};
    if (sessionId && sessionId === getSessionId() && path && openWorkspaceFile(sessionId, path)) event.preventDefault();
  };
  document.addEventListener('kairos:open-workspace-file', openCard);
  document.addEventListener('kairos:workspace-changed', wrote);
  refresh();
  return () => { disposed = true; revision++; toolbar.remove(); newWindow.remove(); menuItem.remove();
    document.removeEventListener('kairos:design-changed', changedDesign);
    document.removeEventListener('kairos:make-changed', changedDesign);
    document.removeEventListener('kairos:chat-session', changedDesign);
    document.removeEventListener('kairos:live-snapshot', changedDesign);
    for (const event of REPAINT) document.removeEventListener(event, paint);
    document.removeEventListener('kairos:open-workspace-file', openCard);
    document.removeEventListener('kairos:workspace-changed', wrote);
  };
}
