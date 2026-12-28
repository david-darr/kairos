import { api, el } from './api.js';
import { paneIsOpen, closePaneKind } from './chatPaneStack.js';
import { showArtifactPane } from './chatContent.js';
import { ICONS } from './icons.js';
import { openBrowser, closeBrowser, isBrowserOpen } from './browserPane.js';
import { openChatWorkspace, isChatWorkspaceOpen, workspaceChangedCount, refreshWorkspace, hasWorkspace, openWorkspaceFile } from './chatWorkspacePane.js';
import { chatSidePanel } from './chatSidePanel.js';

// How long a chat change waits for the Session Rail's counts before reading the design and make lists itself.
const OUTPUTS_WAIT_MS = 2500;
// The latest counts the Session Rail announced, per chat, kept here because a toolbar mounted after the announcement
// (a chat opening) would otherwise miss it. A change to a chat's designs or makes drops its entry.
const knownOutputs = new Map();
let movedRuns = new Set();   // the chats whose run changed in the latest snapshot
if (typeof document !== 'undefined') {
  document.addEventListener('kairos:chat-outputs', event => {
    const { sessionId, designs, makes } = event.detail || {};
    if (sessionId) knownOutputs.set(sessionId, { designs: Number.isFinite(designs) ? designs : 0, makes: Number.isFinite(makes) ? makes : 0 });
  });
  const drop = event => { if (event.detail?.sessionId) knownOutputs.delete(event.detail.sessionId); else knownOutputs.clear(); };
  document.addEventListener('kairos:design-changed', drop);
  document.addEventListener('kairos:make-changed', drop);
  // Which chats' runs moved on in each snapshot, remembered across toolbars (one is mounted per chat opened), so a
  // toolbar asks again only for a run that changed, not for one that finished before it was there.
  const runsSeen = new Map();
  document.addEventListener('kairos:live-snapshot', event => {
    const moved = new Set();
    for (const [sid, run] of Object.entries(event.detail?.runs || {})) {
      const key = `${run?.turnId || ''}:${run?.status || ''}:${run?.revision || 0}`;
      if (runsSeen.has(sid) && runsSeen.get(sid) !== key) moved.add(sid);
      runsSeen.set(sid, key);
    }
    movedRuns = moved;
  });
}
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
  header.insertBefore(toolbar, header.querySelector(':scope > .chat-phone-tools')); header.insertBefore(newWindow, header.querySelector(':scope > .chat-phone-tools'));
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
  // chat changes and when one of them changes, not every second. On a chat change the counts come with the Session Rail's
  // family read (`kairos:chat-outputs`, chatSessionRail.js), so a switch costs no requests here (g2's switch budget); only
  // when that answer does not come (an older server, no rail) are the two lists read after a short wait.
  let fallback = 0, changedAt = -1;   // changedAt: when a design or make last changed here
  async function refresh(force = false) {
    const sid = getSessionId();
    if (sid !== session && !force) {
      session = sid; ++revision; designs = makes = 0;
      clearTimeout(fallback);
      const known = sid && knownOutputs.get(sid);
      if (known) ({ designs, makes } = known);
      else if (sid) fallback = setTimeout(() => { if (!disposed && getSessionId() === sid) refresh(true); }, OUTPUTS_WAIT_MS);
    } else if (sid !== session || force) {
      const changed = sid !== session; session = sid; const request = ++revision;
      if (changed) designs = makes = 0;
      clearTimeout(fallback);
      if (sid) {
        const [found, made] = await Promise.all([api(`/api/designs?chat=${encodeURIComponent(sid)}`).catch(() => []),
          api(`/api/makes?chat=${encodeURIComponent(sid)}`).catch(() => [])]);
        if (disposed || request !== revision || getSessionId() !== sid) return;
        designs = Array.isArray(found) ? found.length : 0;
        makes = Array.isArray(made) ? made.length : 0;
        knownOutputs.set(sid, { designs, makes });
      }
    }
    if (!disposed) paint();
  }
  const changedDesign = event => {
    const sid = event.detail?.sessionId;
    if ((event.type === 'kairos:design-changed' || event.type === 'kairos:make-changed') && sid && sid !== getSessionId()) return;
    changedAt = performance.now();
    refresh(true);
  };
  const outputs = event => {
    const { sessionId: sid, designs: d, makes: m, asked } = event.detail || {};
    if (disposed || !sid || sid !== getSessionId()) return;
    if (asked < changedAt) return;   // asked before the last change: its counts are the old ones, and that change reads its own
    session = sid; ++revision; clearTimeout(fallback);
    designs = Number.isFinite(d) ? d : 0;
    makes = Number.isFinite(m) ? m : 0;
    paint();
  };
  // A snapshot makes up for a dropped design packet, which only a chat whose run moved on since the last snapshot can have
  // missed. Every chat's run is remembered, so switching to a chat whose run finished earlier asks nothing.
  const snapshot = event => { if (movedRuns.has(getSessionId())) refresh(true); };
  document.addEventListener('kairos:design-changed', changedDesign);
  document.addEventListener('kairos:make-changed', changedDesign);
  const switched = () => refresh();
  document.addEventListener('kairos:chat-session', switched);
  document.addEventListener('kairos:chat-outputs', outputs);
  document.addEventListener('kairos:live-snapshot', snapshot);
  const REPAINT = ['kairos:chat-panes', 'kairos:background-ui', 'kairos:makes-changed', 'kairos:workspace-count', 'kairos:workspace-reason', 'kairos:chat-side-panel'];
  for (const event of REPAINT) document.addEventListener(event, paint);
  const wrote = event => {
    if (event.detail?.sessionId !== getSessionId()) return;
    // The workspace never opens by itself (2026-12-04, David): a write refreshes it and its button, nothing more.
    refreshWorkspace(event.detail.sessionId);
    paint();
  };
  // A file card under a reply or a file in the work strip: the workspace opens at that file, in whichever root it is in.
  const openCard = event => {
    const { sessionId, path, view } = event.detail || {};
    if (sessionId && sessionId === getSessionId() && path && openWorkspaceFile(sessionId, path, view || '')) event.preventDefault();
  };
  document.addEventListener('kairos:open-workspace-file', openCard);
  document.addEventListener('kairos:workspace-changed', wrote);
  refresh();
  return () => { disposed = true; revision++; toolbar.remove(); newWindow.remove(); menuItem.remove();
    document.removeEventListener('kairos:design-changed', changedDesign);
    document.removeEventListener('kairos:make-changed', changedDesign);
    document.removeEventListener('kairos:chat-session', switched);
    document.removeEventListener('kairos:chat-outputs', outputs);
    document.removeEventListener('kairos:live-snapshot', snapshot);
    clearTimeout(fallback);
    for (const event of REPAINT) document.removeEventListener(event, paint);
    document.removeEventListener('kairos:open-workspace-file', openCard);
    document.removeEventListener('kairos:workspace-changed', wrote);
  };
}
