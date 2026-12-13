import { isOnHost } from './hostCheck.js';
import { api, el } from './api.js';
import { forgeVendor } from './forgeEditor.js';
import { chatSidePanel } from './chatSidePanel.js';
import { createWebsitePreview } from './chatWorkspacePreview.js';
import { baseName, blockIsNew, closeTab, createTree, diffRows, dirName, kindOf, openTab, pickFile, tabKey, viewFor } from './chatWorkspaceTree.js';

// The chat workspace (2026-12-03; one panel, four views, 2026-12-04): the files a chat works on, read only. It is the
// `workspace` view of the chat's ONE right-side panel (chatSidePanel.js, the shared shell): the same box, header and
// close button as the Session view, wider. Four views, as in the concept:
//   Code      a tree on the left, tabs, and a viewer with syntax colours; lines this chat added are green, removed red
//   Changes   every file this chat changed, each with its diff, newest reply first
//   Document  a Markdown file as a page, the blocks this chat added tinted
//   Website   the chat's running site (chatWorkspacePreview.js: Start, Stop, Reload, widths, in the Electron viewer), or an HTML file as a
//             still page at desktop, tablet or phone width (scripts and links are off)
// The data is the owner-only /api/sessions/{id}/workspace routes (services/chat_workspace.py).
//
// A chat has a workspace only when it has a reason for one (it works in a folder, or it made or changed files anywhere):
// the family and rail answers say so (`kairos:workspace-reason`), and a file being written says so too. It follows the
// files (2026-12-04, David): its roots are wherever this chat's own tools wrote (a git repo, the vault, a folder), the
// newest first, switched in the header. It never opens by itself: only the Workspace button, a file card or a file in the
// work strip, or "View changes" open it.

let pane = null;
// What this window knows about each chat: how many files it changed, the totals, and whether it has a workspace at all.
const counts = new Map(), totals = new Map(), reasons = new Map();
// The tabs each chat had open, kept while this window is open: the workspace comes back with them.
const remembered = new Map();
/** Forget the tabs kept for one chat (or every chat): its workspace then opens fresh. */
export const forgetWorkspaceTabs = sessionId => { if (sessionId) remembered.delete(sessionId); else remembered.clear(); };
export const workspaceChangedCount = sessionId => counts.get(sessionId) || 0;
export const workspaceTotals = sessionId => totals.get(sessionId) || null;
export const workspaceReason = sessionId => reasons.get(sessionId) || null;
/** Whether this chat has a reason to offer its workspace. */
export const hasWorkspace = sessionId => !!sessionId && (!!reasons.get(sessionId)?.show || workspaceChangedCount(sessionId) > 0 || pane?.sessionId === sessionId);
const announce = sessionId => document.dispatchEvent(new CustomEvent('kairos:workspace-count', { detail: { sessionId } }));
export function noteWorkspaceCount(sessionId, count) {
  if (counts.get(sessionId) === count) return;
  counts.set(sessionId, count);
  announce(sessionId);
}
function noteTotals(sessionId, next) {
  const now = totals.get(sessionId);
  if (now && next && now.files === next.files && now.added === next.added && now.removed === next.removed) return;
  if (next) totals.set(sessionId, { files: next.files, added: next.added, removed: next.removed }); else totals.delete(sessionId);
  announce(sessionId);
}
document.addEventListener('kairos:workspace-reason', event => {
  const { sessionId, reason } = event.detail || {};
  if (sessionId) reasons.set(sessionId, reason || null);
});
let counting = null;
export function refreshWorkspaceCount(sessionId) {
  clearTimeout(counting);
  counting = setTimeout(() => api(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/roots`, { cache: 'no-store' })
    .then(roots => noteWorkspaceCount(sessionId, Number(roots?.changed) || 0)).catch(() => {}), 400);
}
export function refreshWorkspace(sessionId) {
  if (pane?.sessionId === sessionId) pane.refresh();
  else refreshWorkspaceCount(sessionId);
}
/** Whether the workspace is on screen (it can be open and have stepped aside for another side pane). */
export const isChatWorkspaceOpen = () => !!pane && !!chatSidePanel()?.isShowing('workspace');
export const chatWorkspaceSession = () => pane?.sessionId || null;

export function closeChatWorkspace() {
  if (!pane) return;
  const current = pane; pane = null;
  current.dispose();
}

/** A file this chat wrote was clicked (a card under a reply, a file in the work strip): the workspace opens at it, in
 * whichever root it is in. True when the workspace took it; Chat files is only for attachments and uploads. */
export function openWorkspaceFile(sessionId, path, view = '') {
  if (!sessionId || !path || !chatSidePanel()) return false;
  openChatWorkspace(sessionId, { card: path, view });
  return true;
}

const LANGUAGES = {
  python: cm => cm.python(), javascript: cm => cm.javascript(), jsx: cm => cm.javascript({ jsx: true }),
  typescript: cm => cm.javascript({ typescript: true }), tsx: cm => cm.javascript({ typescript: true, jsx: true }),
  json: cm => cm.json(), markdown: cm => cm.markdown(), html: cm => cm.html(), css: cm => cm.css(), sql: cm => cm.sql(),
  yaml: cm => cm.yaml(), rust: cm => cm.rust(), go: cm => cm.go(), java: cm => cm.java(), kotlin: cm => cm.java(), c: cm => cm.cpp(), cpp: cm => cm.cpp(),
};
const LABELS = { python: 'Python', javascript: 'JavaScript', jsx: 'JSX', typescript: 'TypeScript', tsx: 'TSX', json: 'JSON', markdown: 'Markdown',
  html: 'HTML', css: 'CSS', sql: 'SQL', yaml: 'YAML', rust: 'Rust', go: 'Go', java: 'Java', kotlin: 'Kotlin', c: 'C', cpp: 'C++', shell: 'Shell',
  powershell: 'PowerShell', toml: 'TOML', ruby: 'Ruby', php: 'PHP', csharp: 'C#', text: 'Text' };

// One read-only CodeMirror, with a field that holds the green and red lines. Built once per page load.
let kit;
function viewerKit(cm) {
  if (kit) return kit;
  const setMarks = cm.StateEffect.define();
  class Removed extends cm.WidgetType {
    constructor(text) { super(); this.text = text; }
    eq(other) { return other.text === this.text; }
    toDOM() { return el('div', { class: 'cw-line-del', text: this.text || ' ', 'aria-label': `Removed line: ${this.text}` }); }
  }
  const field = cm.StateField.define({
    create: () => cm.Decoration.none,
    update(value, transaction) {
      for (const effect of transaction.effects) if (effect.is(setMarks)) return effect.value;
      return value.map(transaction.changes);
    },
    provide: f => cm.EditorView.decorations.from(f),
  });
  const theme = cm.EditorView.theme({
    '&': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent', fontSize: '12.5px' },
    '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono, ui-monospace, Consolas, monospace)', lineHeight: '1.6' },
    '.cm-content': { caretColor: 'var(--text)' }, '.cm-cursor': { borderLeftColor: 'var(--text)' },
    '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-faint, var(--text-dim))', border: '0' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--accent-dim)' },
    '.cm-panels, .cm-tooltip': { backgroundColor: 'var(--bg-panel-solid)', color: 'var(--text)' },
  });
  const highlight = cm.syntaxHighlighting(cm.HighlightStyle.define([
    { tag: [cm.tags.keyword, cm.tags.operator, cm.tags.modifier], color: 'var(--cw-tok-key, var(--accent))' },
    { tag: [cm.tags.string, cm.tags.regexp], color: 'var(--cw-tok-str, var(--success))' },
    { tag: [cm.tags.number, cm.tags.bool, cm.tags.null], color: 'var(--cw-tok-num, var(--warn))' },
    { tag: [cm.tags.comment, cm.tags.meta], color: 'var(--text-dim)', fontStyle: 'italic' },
    { tag: [cm.tags.function(cm.tags.variableName), cm.tags.definition(cm.tags.variableName), cm.tags.className, cm.tags.typeName], color: 'var(--cw-tok-fn, var(--rd-working, var(--accent)))' },
    { tag: [cm.tags.heading, cm.tags.strong], color: 'var(--text)', fontWeight: '600' },
    { tag: cm.tags.link, color: 'var(--cw-tok-fn, var(--accent))', textDecoration: 'underline' },
  ]));
  kit = { setMarks, field, theme, highlight, Removed };
  return kit;
}

// Green lines and red removed lines for one answer of the file route, as a decoration set.
function marksFor(cm, doc, data) {
  const ranges = [];
  for (const line of data.added_lines || []) {
    if (line >= 1 && line <= doc.lines) ranges.push(cm.Decoration.line({ class: 'cw-line-add' }).range(doc.line(line).from));
  }
  const { Removed } = kit;
  for (const item of data.removed_lines || []) {
    const at = Math.max(1, item.at), end = at > doc.lines;
    const widget = cm.Decoration.widget({ widget: new Removed(item.text), block: true, side: end ? 1 : -1 });
    ranges.push(widget.range(end ? doc.line(doc.lines).to : doc.line(at).from));
  }
  return cm.Decoration.set(ranges, true);
}

function sizeLabel(size) {
  if (size == null) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
// "4:12 PM" for a change made today, "Dec 3, 4:12 PM" for an older one. The server sends seconds.
function timeLabel(stamp) {
  const value = Number(stamp);
  if (!value) return '';
  const date = new Date(value < 1e12 ? value * 1000 : value), today = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === today.toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}
const cleanError = (error, fallback) => String(error?.message || fallback).replace(/^\d+: /, '');

const svg = (size, body, width = 1.7) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const FILES_ICON = svg(16, '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>');
const CLOSE_ICON = svg(10, '<path d="M6 6l12 12M18 6 6 18"/>', 2.4);
const BRANCH_ICON = svg(12, '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.2v9.6M18 10.2c0 4-6 3-11.5 6"/>', 1.9);
const PLUS_ICON = svg(14, '<path d="M12 5v14M5 12h14"/>', 2);
const CHEVRON_ICON = svg(10, '<path d="m6 9 6 6 6-6"/>', 2.4);
const RELOAD_ICON = svg(15, '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>', 1.9);
const MODES = [['code', 'Code'], ['changes', 'Changes'], ['document', 'Document'], ['website', 'Website']];
const DEVICES = [['desktop', 'Desktop'], ['tablet', 'Tablet'], ['phone', 'Phone']];
// The page a Website view is shown in: nothing runs and nothing loads. Scripts, frames, forms and links are taken out
// before it gets here; this policy and the frame's empty sandbox are the second and third locks.
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";
const MAX_STYLESHEETS = 6;
// The page's own pictures (2026-12-05): local images only, read through the workspace's preview-image route and put in
// the page as data: addresses (the page itself loads nothing). At most this many per page.
const MAX_IMAGES = 24;
// The Website view shows a page on a phone only when the phone is the computer running Kairos (chat P1, 2026-12-05): the
// desktop app, or a page served from this machine. A phone reaching Kairos from elsewhere is told to open it there.
// `window.__kairosOnHost` lets the UI checks play the far phone.
// One answer for every view (hostCheck.js): a remote account (another computer's Kairos shown here) is a far device too.
const onHost = isOnHost;
export const FAR_PHONE_NOTE = 'Open on your computer to see this page. The Website view runs on the computer Kairos is on.';

const segment = (items, label, cls, onPick) => {
  const group = el('div', { class: cls, role: 'group', 'aria-label': label });
  for (const [id, text] of items) {
    group.append(el('button', { type: 'button', 'data-id': id, 'aria-pressed': 'false', onclick: () => onPick(id) }, [el('span', { text })]));
  }
  return group;
};
const press = (group, id) => { for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.id === id)); };
const spinner = () => el('span', { class: 'cw-spin', 'aria-hidden': 'true' });

/**
 * Open the workspace of one chat in the chat's side panel, or bring it forward.
 * `path` opens a file (in the view it belongs to), `card` a file as a reply's card names it, `view` picks the view,
 * `focus: false` shows it without taking focus (a file written while the person types).
 */
export async function openChatWorkspace(sessionId, { path = '', card = '', view: wantView = '', focus = true } = {}) {
  const side = chatSidePanel();
  if (!sessionId || !side) return;
  if (pane?.sessionId === sessionId) {
    pane.goto({ path, card, view: wantView });
    if (focus) side.request('workspace'); else side.sync();
    return;
  }
  closeChatWorkspace();
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/workspace`;
  const read = route => api(base + route, { cache: 'no-store' });
  const state = { mode: 'code', tabs: [], active: null, files: new Map(), changes: null, rootId: null, rootPath: null, roots: [],
    doc: null, web: null, webPage: false, device: 'desktop', openChanges: null, note: '' };
  let view = null, disposed = false, initializing = true, timer, refreshId = 0, webTicket = 0, docTicket = 0, locateTicket = 0, pendingRefresh = false;

  // -- the header's own parts (the shell owns the title and the close button) -------------------------------------------
  // The roots: with more than one, a pill names the one shown and opens a short list of the others.
  const rootName = el('span', { class: 'cw-root-name' });
  const rootIcon = el('span', { class: 'cw-root-icon', 'aria-hidden': 'true' }), rootChev = el('span', { class: 'cw-root-chev', 'aria-hidden': 'true' });
  rootIcon.innerHTML = FILES_ICON; rootChev.innerHTML = CHEVRON_ICON;
  const rootButton = el('button', { type: 'button', class: 'cw-root-btn', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, [rootIcon, rootName, rootChev]);
  const rootMenu = el('div', { class: 'cw-root-menu', role: 'menu', hidden: true, 'aria-label': 'Folders this chat worked in' });
  const rootPick = el('span', { class: 'cw-root-pick', hidden: true }, [rootButton, rootMenu]);
  const closeRootMenu = () => { rootMenu.hidden = true; rootButton.setAttribute('aria-expanded', 'false'); };
  rootButton.onclick = () => {
    if (!rootMenu.hidden) { closeRootMenu(); return; }
    rootMenu.replaceChildren(...state.roots.map(item => el('button', { type: 'button', role: 'menuitemradio', class: 'cw-root-item',
      'aria-checked': String(item.id === state.rootId), title: item.path, onclick: () => { closeRootMenu(); rootButton.focus(); switchRoot(item.id); } },
    [el('span', { class: 'cw-root-item-name', text: rootLabel(item) }), el('span', { class: 'cw-root-item-path', text: item.path }),
      item.changed ? el('span', { class: 'cw-root-item-count', text: `${item.changed} changed` }) : null].filter(Boolean))));
    rootMenu.hidden = false; rootButton.setAttribute('aria-expanded', 'true');
    rootMenu.querySelector('[aria-checked="true"]')?.focus();
  };
  rootPick.addEventListener('keydown', event => { if (event.key === 'Escape' && !rootMenu.hidden) { event.stopPropagation(); closeRootMenu(); rootButton.focus(); } });
  const outside = event => {
    if (!rootMenu.hidden && !rootPick.contains(event.target)) closeRootMenu();
    if (!picker.hidden && !picker.contains(event.target) && event.target !== plus && !plus.contains(event.target)) closePicker();
  };
  document.addEventListener('pointerdown', outside, true);
  const branch = el('span', { class: 'cw-branch', hidden: true });
  const live = el('span', { class: 'cw-live', hidden: true, role: 'status' }, [spinner(), el('span', { text: 'Live' })]);
  const headModes = segment(MODES, 'Workspace view', 'cw-modes', id => setMode(id, { focus: true }));
  const barModes = segment(MODES, 'Workspace view', 'cw-modes', id => setMode(id, { focus: true }));
  press(headModes, 'code'); press(barModes, 'code');

  // -- Code ---------------------------------------------------------------------------------------------------
  const tree = createTree({
    load: folder => read(`/tree?${new URLSearchParams({ path: folder, root: state.rootId || '' })}`),
    onOpen: file => openFile(file),
  });
  const filesToggle = el('button', { type: 'button', class: 'cw-files-toggle', 'aria-label': 'Files', 'aria-expanded': 'false', title: 'Files' });
  filesToggle.innerHTML = FILES_ICON;
  // Open files, browser style (2026-12-04, David): one strip over every view, each tab with its name and a close
  // button (middle-click closes too), and + at the end for a quick picker over this chat's folders and files.
  const tabs = el('div', { class: 'cw-tabs', role: 'tablist', 'aria-label': 'Open files' });
  const plus = el('button', { type: 'button', class: 'cw-tab-plus', 'aria-label': 'Open another file', title: 'Open another file', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
  plus.innerHTML = PLUS_ICON;
  const pickInput = el('input', { type: 'search', class: 'cw-pick-input', placeholder: 'Find a file this chat worked on', 'aria-label': 'Find a file' });
  const pickList = el('div', { class: 'cw-pick-list', role: 'listbox', 'aria-label': 'Files' });
  const picker = el('div', { class: 'cw-pick', hidden: true }, [pickInput, pickList]);
  const fileBar = el('div', { class: 'cw-tabbar cw-filebar' }, [filesToggle, tabs, plus, picker]);
  const cmHost = el('div', { class: 'cw-cm', hidden: true });
  const message = el('div', { class: 'cw-message', role: 'status' });
  const status = el('div', { class: 'cw-status-bar' });
  const editor = el('div', { class: 'cw-editor' }, [el('div', { class: 'cw-view' }, [cmHost, message]), status]);
  const codeView = el('div', { class: 'cw-body cw-pane', 'data-pane': 'code' }, [el('div', { class: 'cw-tree-wrap' }, [tree.element]), editor]);
  // -- Changes, Document, Website -------------------------------------------------------------------------------
  const changesView = el('div', { class: 'cw-changes cw-pane', 'data-pane': 'changes', hidden: true });
  const docLive = el('span', { class: 'cw-live', hidden: true }, [spinner(), el('span', { text: 'Live preview' })]);
  const docSwitch = segment([['preview', 'Preview'], ['source', 'Source']], 'Show the document as', 'cw-switch', id => { if (id === 'source' && state.doc) openFile(state.doc, 'code'); });
  press(docSwitch, 'preview');
  const docPage = el('div', { class: 'cw-doc-page', tabindex: '0', role: 'document' });
  const docStatus = el('div', { class: 'cw-status-bar' });
  const docView = el('div', { class: 'cw-doc cw-pane', 'data-pane': 'document', hidden: true },
    [el('div', { class: 'cw-tabbar cw-doc-bar' }, [el('div', { class: 'cw-bar-end' }, [docLive, docSwitch])]), docPage, docStatus]);
  const reload = el('button', { type: 'button', class: 'cw-icon-btn', 'aria-label': 'Reload the page', title: 'Reload', onclick: () => { if (state.web) { state.files.delete(tabKey(state.rootId, state.web)); state.note = ''; paintWeb(); } } });
  reload.innerHTML = RELOAD_ICON;
  const address = el('span', { class: 'cw-addr' });
  const devices = segment(DEVICES, 'Page width', 'cw-switch cw-devices', id => { state.device = id; press(devices, id); viewport.dataset.dev = id; });
  press(devices, 'desktop');
  const viewport = el('div', { class: 'cw-viewport', 'data-dev': 'desktop' });
  const webStatus = el('div', { class: 'cw-status-bar' });
  const pageBox = el('div', { class: 'cw-page-box', hidden: true }, [el('div', { class: 'cw-web-bar' }, [reload, address, devices]), viewport, webStatus]);
  // The running site (W5): the viewer and its controls; the still page above stays for an HTML file with no server.
  const preview = createWebsitePreview({ sessionId, pageHint: () => pickFile(state.changes?.files, 'web') || '', onPage: file => { state.web = file; state.webPage = true; if (state.mode === 'website') paintWeb(); } });
  const webView = el('div', { class: 'cw-web cw-pane', 'data-pane': 'website', hidden: true }, [preview.node, pageBox]);
  const views = { code: codeView, changes: changesView, document: docView, website: webView };
  const root = el('div', { class: 'cw-root chat-workspace-pane', 'data-mode': 'code' }, [el('div', { class: 'cw-modebar' }, [barModes]), fileBar, codeView, changesView, docView, webView]);

  const onKey = event => {
    if (event.defaultPrevented || !root.contains(event.target)) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'w' && state.mode === 'code' && state.active) {
      event.preventDefault(); closeFile(state.active);
    }
  };
  document.addEventListener('keydown', onKey);
  filesToggle.onclick = () => {
    const open = !codeView.classList.contains('show-tree');
    codeView.classList.toggle('show-tree', open); filesToggle.setAttribute('aria-expanded', String(open));
    if (open) tree.focus();
  };

  const handle = side.register('workspace', {
    title: 'Workspace', label: 'Workspace for this chat', node: root, priority: 2, wide: true,
    actions: [rootPick, branch, live, headModes],
    wanted: () => !disposed,
    dismiss() { closeChatWorkspace(); },
    opener: () => document.querySelector('.chat-pane-toolbar [data-pane-button="workspace"]'),
    focus() { focusView(); return true; },
    onShow() { view?.requestMeasure(); if (pendingRefresh) { pendingRefresh = false; current.refresh(); } },
  });
  const current = pane = { sessionId, tree, state, root, get view() { return view; }, get rootPath() { return state.rootPath; }, openFile, goto,
    refresh() {
      clearTimeout(timer);
      const revision = ++refreshId;
      timer = setTimeout(() => refresh(revision), 200);
    },
    dispose() {
      remembered.set(sessionId, { tabs: state.tabs.map(({ root: r, path: f, view: v }) => ({ root: r, path: f, view: v })), active: state.active });
      disposed = true; clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', outside, true);
      tree.dispose(); view?.destroy(); docPage._disposeRenderer?.(); preview.dispose();
      handle.remove();
    },
  };
  if (focus) side.request('workspace'); else side.sync();

  // -- which view ------------------------------------------------------------------------------------------------
  function setMode(mode, { focus: take = false } = {}) {
    if (!views[mode]) return;
    if (state.mode === 'code' && mode !== 'code') stash();
    state.mode = mode; root.dataset.mode = mode;
    press(headModes, mode); press(barModes, mode);
    for (const [id, node] of Object.entries(views)) node.hidden = id !== mode;
    if (mode !== 'website') preview.hide();
    render();
    if (take) focusView();
  }
  function focusView() {
    if (state.mode === 'code' && !matchMedia('(max-width: 768px)').matches && tree.element.querySelector('.cw-row')) { tree.focus(); return; }
    const bar = barModes.offsetParent ? barModes : headModes;
    (bar.querySelector('[aria-pressed="true"]') || bar.firstElementChild)?.focus({ preventScroll: true });
  }
  function render() {
    if (state.mode === 'code') { show(state.tabs.find(tab => tab.key === state.active) || null); view?.requestMeasure(); }
    else if (state.mode === 'changes') paintChanges();
    else if (state.mode === 'document') paintDoc();
    else paintWeb();
  }
  function paintHead() {
    const files = state.changes?.files || [];
    const running = !!state.changes?.running || files.some(file => file.live);
    live.hidden = !running; docLive.hidden = !running;
    const added = state.changes?.totals?.added || 0;
    for (const group of [headModes, barModes]) {
      const button = group.querySelector('[data-id="changes"]');
      button.querySelector('.cw-plus')?.remove();
      if (added) button.append(el('span', { class: 'cw-plus', text: `+${added}` }));
      button.setAttribute('aria-label', files.length ? `Changes, ${files.length} ${files.length === 1 ? 'file' : 'files'}` : 'Changes');
    }
  }

  // One place a view goes to: a file by its path in the folder, a file as a reply's card names it, a view by name.
  function goto({ path: file = '', card: named = '', view: wanted = '' } = {}) {
    if (named) {
      if (state.rootPath == null) { current.pendingCard = named; current.pendingView = wanted; return; }
      const ticket = ++locateTicket;
      read(`/locate?${new URLSearchParams({ path: named })}`).then(async found => {
        if (disposed || ticket !== locateTicket) return;
        if (found.root !== state.rootId) await switchRoot(found.root, { quiet: true });
        // "3 files changed · View" (a phone) wants the Changes view of that file's folder, not the file.
        if (!disposed && ticket === locateTicket) { if (wanted === 'changes') setMode('changes'); else goto({ path: found.path, view: wanted }); }
      }, error => {
        if (disposed || ticket !== locateTicket) return;
        setMode('code'); state.active = null; paintTabs(); showMessage(cleanError(error, 'This file could not be found.'));
      });
      return;
    }
    if (file) openFile(file, wanted || viewFor(file));
    else if (wanted) setMode(wanted);
  }

  // -- files: one read per file, kept until the chat writes again --------------------------------------------------------------
  async function load(key, file) {
    const previous = state.files.get(key);
    const request = previous?.data ? { ...previous } : { loading: true };
    state.files.set(key, request);
    const tab = state.tabs.find(item => item.key === key);
    try {
      const [cmod, data] = await Promise.all([forgeVendor(), read(`/file?${new URLSearchParams({ path: file, root: key.slice(0, key.indexOf(':')) || state.rootId })}`)]);
      if (disposed || state.files.get(key) !== request) return;
      if (tab && state.active === key && state.mode === 'code') stash();
      if (tab) tab.cm = null;
      state.files.set(key, { data, cmod });
    } catch (error) {
      if (disposed || state.files.get(key) !== request) return;
      if (tab) tab.cm = null;
      state.files.set(key, { error: cleanError(error, 'Could not open this file') });
    }
    render();
  }
  // The entry for a file, starting its read when there is none. Null while it loads.
  function entryFor(file) {
    const key = tabKey(state.rootId, file), entry = state.files.get(key);
    if (!entry) { load(key, file); return null; }
    return entry.loading ? null : entry;
  }

  // -- tabs ---------------------------------------------------------------------------------------------------
  function paintTabs() {
    tabs.replaceChildren();
    for (const tab of state.tabs) {
      const selected = tab.key === state.active;
      const main = el('button', { type: 'button', class: 'cw-tab-main', role: 'tab', 'aria-selected': String(selected), tabindex: selected ? '0' : '-1',
        title: `${rootTitle(tab.root)} · ${tab.path}` }, [el('span', { class: 'cw-tab-name', text: tab.name })]);
      main.onclick = () => activate(tab.key);
      main.onmousedown = event => { if (event.button === 1) event.preventDefault(); };   // no autoscroll
      main.onauxclick = event => { if (event.button === 1) { event.preventDefault(); closeFile(tab.key); } };
      main.onkeydown = event => {
        const index = state.tabs.indexOf(tab);
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = state.tabs[(index + step + state.tabs.length) % state.tabs.length];
        activate(next.key); tabs.querySelector('[aria-selected="true"]')?.focus();
      };
      const close = el('button', { type: 'button', class: 'cw-tab-x', 'aria-label': `Close ${tab.name}`, title: `Close ${tab.name}`, tabindex: '-1', onclick: event => { event.stopPropagation(); closeFile(tab.key); } });
      close.innerHTML = CLOSE_ICON;
      tabs.append(el('div', { class: `cw-tab${selected ? ' on' : ''}`, 'data-key': tab.key }, [main, close]));
    }
    fileBar.classList.toggle('is-empty', !state.tabs.length);
  }
  // The page a view shows is a tab too, and the one in front.
  function showsTab(file, as) {
    const key = tabKey(state.rootId, file);
    const fresh = !state.tabs.some(tab => tab.key === key);
    if (fresh) state.tabs = openTab(state.tabs, { key, root: state.rootId, path: file, name: baseName(file), view: as }).tabs;
    if (fresh || state.active !== key) { state.active = key; paintTabs(); }
  }
  const rootTitle = id => { const item = state.roots.find(r => r.id === id); return item ? rootLabel(item) : ''; };

  // -- the + picker: the files this chat changed, in every folder it worked in, filtered as you type ----------------
  let pickItems = [], pickTicket = 0;
  function closePicker() { picker.hidden = true; plus.setAttribute('aria-expanded', 'false'); }
  function paintPicker() {
    const words = pickInput.value.trim().toLowerCase();
    const shown = pickItems.filter(item => !words || `${item.label} ${item.path}`.toLowerCase().includes(words)).slice(0, 60);
    pickList.replaceChildren(...(shown.length ? shown.map(item => el('button', { type: 'button', role: 'option', class: 'cw-pick-item', title: item.path,
      onclick: () => { closePicker(); openIn(item.root, item.path); } }, [el('span', { class: 'cw-pick-name', text: baseName(item.path) }),
      el('span', { class: 'cw-pick-path', text: `${item.label} · ${item.path}` })]))
      : [el('p', { class: 'cw-pick-empty', text: pickItems.length ? 'No file matches.' : 'Nothing has changed in this chat yet. Open a file from the tree.' })]));
  }
  plus.onclick = async () => {
    if (!picker.hidden) { closePicker(); return; }
    picker.hidden = false; plus.setAttribute('aria-expanded', 'true'); pickInput.value = ''; pickItems = [];
    pickList.replaceChildren(el('p', { class: 'cw-pick-empty', text: 'Loading…' }));
    pickInput.focus();
    const ticket = ++pickTicket;
    const lists = await Promise.all(state.roots.map(item => (item.id === state.rootId && state.changes ? Promise.resolve(state.changes)
      : read(`/changes?${new URLSearchParams({ root: item.id })}`).catch(() => null)).then(found => (found?.files || [])
      .filter(file => file.status !== 'deleted').map(file => ({ root: item.id, label: rootLabel(item), path: file.path })))));
    if (disposed || ticket !== pickTicket || picker.hidden) return;
    pickItems = lists.flat();
    paintPicker();
  };
  pickInput.addEventListener('input', paintPicker);
  pickInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePicker(); plus.focus(); }
    else if (event.key === 'Enter') { event.preventDefault(); pickList.querySelector('.cw-pick-item')?.click(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); pickList.querySelector('.cw-pick-item')?.focus(); }
  });
  // A file in a root, opened as a tab (switching to that root first).
  async function openIn(rootId, file, view = '') {
    if (rootId && rootId !== state.rootId) await switchRoot(rootId, { quiet: true });
    if (!disposed) openFile(file, view || viewFor(file));
  }

  // Open a file as a tab, in the view it asks for: Code, or a Markdown file as a page, an HTML file as a site.
  function openFile(file, as = 'code') {
    const tab = { key: tabKey(state.rootId, file), root: state.rootId, path: file, name: baseName(file), view: as };
    state.tabs = openTab(state.tabs, tab).tabs;
    const kept = state.tabs.find(item => item.key === tab.key);
    if (kept) kept.view = as;
    activate(tab.key);
    tree.reveal(file);
  }

  function closeFile(key) {
    const wasActive = state.active === key;
    const next = closeTab(state.tabs, state.active, key);
    state.tabs = next.tabs;
    if (wasActive) activate(next.active); else paintTabs();
    if (!state.tabs.length) tree.select(null);
    // The closed tab's button is gone: focus goes to the tab now showing, or the tree when none is left.
    if (state.tabs.length) tabs.querySelector('[aria-selected="true"]')?.focus(); else tree.focus();
  }

  // Keep the outgoing tab's scroll place and selection so coming back to it looks as it was left.
  function stash() {
    const tab = state.tabs.find(item => item.key === state.active);
    if (tab && view && tab.cm) { tab.cm = view.state; tab.scroll = view.scrollDOM.scrollTop; }
  }

  async function activate(key) {
    const tab = state.tabs.find(item => item.key === key);
    if (tab && tab.root !== state.rootId) { await switchRoot(tab.root, { quiet: true }); if (disposed) return; }
    if (state.mode === 'code' && state.active && state.active !== key) stash();
    state.active = key;
    paintTabs();
    tree.select(tab ? tab.path : null);
    if (tab?.view === 'document') { state.doc = tab.path; if (state.mode !== 'document') setMode('document'); else paintDoc(); return; }
    if (tab?.view === 'website') { if (state.web !== tab.path) state.note = ''; state.web = tab.path; state.webPage = true; if (state.mode !== 'website') setMode('website'); else paintWeb(); return; }
    if (state.mode !== 'code') { setMode('code'); return; }
    show(tab || null);
  }

  function showMessage(text) {
    cmHost.hidden = true; message.hidden = false; message.textContent = text; status.replaceChildren();
  }

  function show(tab) {
    if (!tab) {
      showMessage(state.changes?.files?.length ? 'Choose a file to read it.' : 'Choose a file to read it. Nothing has changed in this chat yet.');
      return;
    }
    const entry = entryFor(tab.path);
    if (!entry) { showMessage('Loading…'); return; }
    if (entry.error) { showMessage(entry.error); return; }
    const { data, cmod } = entry;
    if (data.binary) { showMessage(`${data.name} is a binary file (${sizeLabel(data.size)}). It is not shown here.`); return; }
    if (data.too_large) { showMessage(`${data.name} is too large to show here (${sizeLabel(data.size)}).`); return; }
    const kitted = viewerKit(cmod);
    message.hidden = true; cmHost.hidden = false;
    if (!tab.cm) {
      const language = LANGUAGES[data.language]?.(cmod) || [];
      const doc = cmod.EditorState.create({ doc: data.content }).doc;
      tab.cm = cmod.EditorState.create({ doc: data.content, extensions: [cmod.basicSetup, language, cmod.EditorState.readOnly.of(true),
        kitted.field, kitted.theme, kitted.highlight,
        cmod.EditorView.contentAttributes.of({ 'aria-label': `${tab.path}, read only`, 'aria-readonly': 'true' })] });
      tab.cm = tab.cm.update({ effects: kitted.setMarks.of(marksFor(cmod, doc, data)) }).state;
    }
    if (!view) view = cmod.EditorView.findFromDOM?.(cmHost) || new cmod.EditorView({ parent: cmHost, state: tab.cm });
    else if (view.state !== tab.cm) view.setState(tab.cm);
    view.scrollDOM.scrollTop = tab.scroll || 0;
    paintStatus(tab, data);
  }

  function paintStatus(tab, data) {
    const legend = (data.added_lines?.length || data.removed_lines?.length)
      ? el('span', { class: 'cw-legend', text: 'Green: added in this chat · Red: removed' }) : null;
    const kind = kindOf(tab.path);
    const preview = kind === 'code' ? null : el('button', { type: 'button', class: 'cw-link', text: kind === 'doc' ? 'Show as a page' : 'Show the page',
      onclick: () => goto({ path: tab.path }) });
    status.replaceChildren(el('span', { text: 'Read only' }), ...(legend ? [legend] : []), ...(preview ? [preview] : []),
      el('span', { class: 'cw-status-end', text: `${LABELS[data.language] || 'Text'} · UTF-8 · ${sizeLabel(data.size)}` }));
  }

  // -- Changes: each file this chat changed, with its diff ----------------------------------------------------------------------
  function diffNode(row) {
    if (row.unavailable) return el('p', { class: 'cw-chg-note', text: row.unavailable });
    if (row.binary) return el('p', { class: 'cw-chg-note', text: 'A binary file. Its lines are not shown.' });
    if (row.too_large) return el('p', { class: 'cw-chg-note', text: 'Too large to show line by line.' });
    const lines = diffRows(row.patch);
    if (!lines.length) return el('p', { class: 'cw-chg-note', text: 'No line changes to show.' });
    const block = el('div', { class: 'cw-diff', role: 'group', 'aria-label': `Changes to ${row.path}` });
    for (const line of lines) {
      if (line.type === 'hunk') block.append(el('div', { class: 'cw-diff-hunk', text: line.text }));
      else block.append(el('div', { class: `cw-diff-line is-${line.type}` }, [el('span', { class: 'cw-diff-no', 'aria-hidden': 'true', text: line.type === 'del' ? '' : String(line.line) }),
        el('span', { class: 'cw-diff-text', text: line.text || ' ' })]));
    }
    if (row.patch_truncated) block.append(el('div', { class: 'cw-diff-hunk', text: 'The rest of this change is too long to show.' }));
    return block;
  }
  function paintChanges() {
    const changes = state.changes, scroll = changesView.scrollTop;
    const focused = changesView.contains(document.activeElement) ? document.activeElement.closest('.cw-chg')?.dataset.path : null;
    if (!changes) { changesView.replaceChildren(el('p', { class: 'cw-message', text: initializing ? 'Loading…' : 'The changes could not be read. They are read again after the next reply.' })); return; }
    const files = changes.files || [];
    if (!files.length) {
      changesView.replaceChildren(el('p', { class: 'cw-message', text: 'Nothing has changed in this chat yet. Files this chat writes are listed here with what changed.' }));
      return;
    }
    const byPath = new Map();
    for (const turn of changes.turns || []) for (const row of turn.files || []) {
      if (!byPath.has(row.path)) byPath.set(row.path, []);
      byPath.get(row.path).push({ turn, row });
    }
    if (!state.openChanges) state.openChanges = new Set([files[0].path]);
    const total = changes.totals || {};
    const nodes = [el('div', { class: 'cw-chg-head' }, [el('span', { class: 'cw-label', text: 'Since this chat started' }),
      el('span', { class: 'cw-plus', text: `+${total.added || 0}` }), el('span', { class: 'cw-minus', text: `−${total.removed || 0}` }),
      el('span', { class: 'cw-chg-count', text: `${files.length} ${files.length === 1 ? 'file' : 'files'}` })])];
    for (const file of files) {
      const parts = byPath.get(file.path) || [];
      const when = file.live ? el('span', { class: 'cw-chg-when is-live', text: 'being written' })
        : file.last_changed ? el('span', { class: 'cw-chg-when', text: `reply at ${timeLabel(file.last_changed)}` }) : null;
      const summary = el('summary', {}, [file.live ? spinner() : null, el('code', { class: 'cw-chg-path', text: file.path, title: file.path }),
        file.added != null ? el('span', { class: 'cw-plus', text: `+${file.added}` }) : null,
        file.removed != null ? el('span', { class: 'cw-minus', text: `−${file.removed}` }) : null,
        file.status === 'added' ? el('span', { class: 'cw-chg-pill', text: 'new' }) : file.status === 'deleted' ? el('span', { class: 'cw-chg-pill', text: 'deleted' }) : null,
        file.uncertain ? el('span', { class: 'cw-chg-pill', text: 'not certain' }) : file.via_shell ? el('span', { class: 'cw-chg-pill', text: 'via shell' }) : null,
        when].filter(Boolean));
      const body = el('div', { class: 'cw-chg-body' });
      if (!parts.length) body.append(el('p', { class: 'cw-chg-note', text: file.too_large ? 'Too large to show line by line.' : file.binary ? 'A binary file. Its lines are not shown.' : 'The lines of this change are not kept.' }));
      for (const { turn, row } of parts) {
        if (parts.length > 1) body.append(el('div', { class: 'cw-chg-turn', text: turn.running ? 'This reply, so far' : `Reply at ${timeLabel(turn.finished || turn.created)}` }));
        body.append(diffNode(row));
      }
      if (file.status !== 'deleted') body.append(el('div', { class: 'cw-chg-foot' }, [el('button', { type: 'button', class: 'cw-link', text: 'Open the file', onclick: () => goto({ path: file.path, view: 'code' }) })]));
      const details = el('details', { class: 'cw-chg', 'data-path': file.path }, [summary, body]);
      details.open = state.openChanges.has(file.path);
      details.addEventListener('toggle', () => { if (details.open) state.openChanges.add(file.path); else state.openChanges.delete(file.path); });
      nodes.push(details);
    }
    if (changes.truncated) nodes.push(el('p', { class: 'cw-chg-note', text: 'There are more changes than are shown here.' }));
    changesView.replaceChildren(...nodes);
    changesView.scrollTop = scroll;
    if (focused) [...changesView.querySelectorAll('.cw-chg')].find(node => node.dataset.path === focused)?.querySelector('summary')?.focus({ preventScroll: true });
  }

  // -- Document: a Markdown file as a page --------------------------------------------------------------------------------
  const emptyPage = (into, bar, text) => { into._disposeRenderer?.(); into._disposeRenderer = null; into.replaceChildren(el('p', { class: 'cw-message', text })); bar.replaceChildren(); };
  async function paintDoc() {
    const ticket = ++docTicket;
    if (!state.doc || kindOf(state.doc) !== 'doc') state.doc = pickFile(state.changes?.files, 'doc') || state.tabs.filter(tab => tab.root === state.rootId).map(tab => tab.path).find(file => kindOf(file) === 'doc') || null;
    docSwitch.hidden = !state.doc;
    if (state.doc) showsTab(state.doc, 'document');
    if (!state.doc) { docPage.dataset.path = ''; emptyPage(docPage, docStatus, 'No document in this chat yet. A Markdown file this chat writes, or one you open from the Code view, is shown here as a page.'); return; }
    const entry = entryFor(state.doc);
    if (!entry) { if (docPage.dataset.path !== state.doc) emptyPage(docPage, docStatus, 'Loading…'); return; }
    if (entry.error) { docPage.dataset.path = ''; emptyPage(docPage, docStatus, entry.error); return; }
    const { data } = entry;
    if (data.binary || data.too_large) { docPage.dataset.path = ''; emptyPage(docPage, docStatus, `${data.name} is too large to show as a page (${sizeLabel(data.size)}).`); return; }
    const { renderMarkdown } = await import('./artifactViewer.js');
    if (disposed || ticket !== docTicket) return;
    // The page keeps its place when the file changes under it.
    const scroll = docPage.dataset.path === state.doc ? docPage.scrollTop : 0;
    renderMarkdown(docPage, data.content);
    docPage.dataset.path = state.doc;
    let tinted = 0;
    for (const block of docPage.querySelectorAll('[data-pick^="md:lines="]')) {
      const [start, end] = block.dataset.pick.slice('md:lines='.length).split('-').map(Number);
      if (blockIsNew(start, end, data.added_lines)) { block.classList.add('cw-doc-new'); tinted++; }
    }
    docPage.scrollTop = scroll;
    docPage.setAttribute('aria-label', state.doc);
    docStatus.replaceChildren(el('span', { text: 'Read only' }), ...(tinted ? [el('span', { class: 'cw-legend', text: 'Tinted: added in this chat' })] : []),
      el('span', { class: 'cw-status-end', text: `${state.doc} · ${sizeLabel(data.size)}` }));
  }

  // -- Website: an HTML file as a still page ----------------------------------------------------------------------------
  // The page's own style sheets, when they are files in this folder: read through the same route and put in the page.
  // A local reference in the page, as a path in its folder (from the page's own folder; a leading / is the root), or null
  // for anything that is not a file here: a web address, data:, or a path that leaves the folder.
  function localPath(ref, file) {
    let href = (ref || '').split(/[?#]/)[0].trim();
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
    try { href = decodeURIComponent(href); } catch { /* kept as written */ }
    const parts = href.startsWith('/') ? [] : dirName(file).split('/').filter(Boolean);
    for (const part of href.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(part);
    }
    return parts.length ? parts.join('/') : null;
  }
  function sheetPaths(parsed, file) {
    const out = [];
    for (const link of parsed.querySelectorAll('link[rel~="stylesheet" i][href]')) {
      const found = localPath(link.getAttribute('href'), file);
      if (found && !out.includes(found)) out.push(found);
      if (out.length >= MAX_STYLESHEETS) break;
    }
    return out;
  }
  // Each local <img> once: its path, read as a data: address (null when the route refuses it: missing, too large, not a picture).
  async function pageImages(parsed, file) {
    const wanted = new Map();
    for (const img of parsed?.querySelectorAll('img[src]') || []) {
      const found = localPath(img.getAttribute('src'), file);
      if (!found) continue;
      img.setAttribute('data-cw-img', found);
      if (!wanted.has(found) && wanted.size < MAX_IMAGES) wanted.set(found, null);
    }
    await Promise.all([...wanted.keys()].map(async found => {
      try {
        const res = await fetch(`${base}/preview-image?${new URLSearchParams({ root: state.rootId || '', path: found })}`, { cache: 'no-store', credentials: 'same-origin' });
        if (!res.ok || !(res.headers.get('content-type') || '').startsWith('image/')) return;
        const blob = await res.blob();
        wanted.set(found, await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => resolve(null); reader.readAsDataURL(blob); }));
      } catch { /* left out */ }
    }));
    return wanted;
  }
  async function paintWeb() {
    const ticket = ++webTicket;
    const far = matchMedia('(max-width: 768px)').matches && !onHost();
    // The running site first; a page is shown when a file was opened as one, or when the site is only a plain HTML file.
    if (!far && !state.webPage) { pageBox.hidden = true; preview.show(); return; }
    preview.hide(); pageBox.hidden = false;
    if (!state.web || kindOf(state.web) !== 'web') state.web = pickFile(state.changes?.files, 'web') || state.tabs.filter(tab => tab.root === state.rootId).map(tab => tab.path).find(file => kindOf(file) === 'web') || null;
    const file = state.web;
    if (far) {
      address.textContent = file || ''; reload.disabled = true; devices.hidden = true; viewport.dataset.path = '';
      emptyPage(viewport, webStatus, FAR_PHONE_NOTE); return;
    }
    if (file) showsTab(file, 'website');
    address.textContent = file || 'No page yet'; address.title = file || '';
    reload.disabled = !file; devices.hidden = !file;
    if (!file) { viewport.dataset.path = ''; emptyPage(viewport, webStatus, 'No web page in this chat yet. An HTML file this chat writes, or one you open from the Code view, is shown here as a page.'); return; }
    const entry = entryFor(file);
    if (!entry) { if (viewport.dataset.path !== file) emptyPage(viewport, webStatus, 'Loading…'); return; }
    if (entry.error) { viewport.dataset.path = ''; emptyPage(viewport, webStatus, entry.error); return; }
    const { data } = entry;
    if (data.binary || data.too_large) { viewport.dataset.path = ''; emptyPage(viewport, webStatus, `${data.name} is too large to show as a page (${sizeLabel(data.size)}).`); return; }
    let parsed = null;
    try { parsed = new DOMParser().parseFromString(data.content, 'text/html'); } catch { /* shown as it is */ }
    const [{ DOMPurify }, images, sheets] = await Promise.all([import('./vendor/chat-vendor.js'), pageImages(parsed, file),
      Promise.all((parsed ? sheetPaths(parsed, file) : []).map(sheet => read(`/file?${new URLSearchParams({ path: sheet, root: state.rootId })}`).then(found => found?.content || '', () => '')))]);
    if (disposed || ticket !== webTicket) return;
    // A link keeps its look (its class and style) and loses what makes it a link: nothing in the page goes anywhere.
    for (const link of parsed?.querySelectorAll('a') || []) {
      const span = parsed.createElement('span');
      for (const name of ['class', 'id', 'style', 'title']) if (link.hasAttribute(name)) span.setAttribute(name, link.getAttribute(name));
      span.append(...link.childNodes);
      link.replaceWith(span);
    }
    const safe = DOMPurify.sanitize(parsed ? parsed.documentElement.outerHTML : data.content, { WHOLE_DOCUMENT: true, FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link', 'a'],
      FORBID_ATTR: ['srcset', 'src', 'href', 'poster', 'background'], RETURN_DOM: true });
    // The page's own pictures go back in as the data: addresses read above; nothing else gets a source.
    let shown = 0;
    for (const img of safe.querySelectorAll('img[data-cw-img]')) {
      const data = images.get(img.getAttribute('data-cw-img'));
      img.removeAttribute('data-cw-img');
      if (data && /^data:image\//.test(data)) { img.setAttribute('src', data); shown++; }
    }
    const html = safe.outerHTML;
    const css = sheets.filter(Boolean).map(text => `<style>${text.replace(/<\/style/gi, '<\\/style')}</style>`).join('');
    const frame = el('iframe', { class: 'cw-site', title: `Preview of ${file}`, referrerpolicy: 'no-referrer' });
    frame.setAttribute('sandbox', '');
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}"><style>body{margin:24px;font-family:system-ui;color:#202124;background:white}</style>${css}${html}`;
    viewport.replaceChildren(el('div', { class: 'cw-site-frame' }, [frame]));
    viewport.dataset.path = file;
    webStatus.replaceChildren(el('span', { text: shown ? `A still preview: scripts and links are off; ${shown} of its own ${shown === 1 ? 'picture' : 'pictures'} shown` : 'A still preview: scripts and links are off' }), ...(state.note ? [el('span', { class: 'cw-legend', text: state.note })] : []),
      el('button', { type: 'button', class: 'cw-link cw-status-end', text: 'Show the source', onclick: () => openFile(file, 'code') }),
      el('button', { type: 'button', class: 'cw-link cw-run-site', text: 'Run the site', onclick: () => { state.webPage = false; preview.show({ rerun: true }); paintWeb(); } }));
  }

  // -- after a write: read what changed again ------------------------------------------------------------------------------
  async function refresh(revision) {
    if (initializing) return;  // the initial load replays pending refreshes when ready
    if (!side.isShowing('workspace')) { pendingRefresh = true; refreshWorkspaceCount(sessionId); return; }   // stepped aside: read when it is back
    try {
      const [roots, changes] = await Promise.all([read('/roots'), read(changesRoute())]);
      if (disposed || revision !== refreshId) return;
      paintRoots(roots.roots || []);
      const before = new Map((state.changes?.files || []).map(file => [file.path, file.last_changed]));
      state.changes = changes;
      noteWorkspaceCount(sessionId, Number(roots.changed) || 0); noteTotals(sessionId, changes.totals);
      paintHead();
      tree.setChanges(changes.files, changes.outside);
      tree.refresh();
      const shownNow = state.mode === 'code' ? state.tabs.find(tab => tab.key === state.active)?.path : state.mode === 'document' ? state.doc : state.mode === 'website' ? state.web : null;
      for (const key of [...state.files.keys()]) {
        const tab = state.tabs.find(item => item.key === key);
        if (tab && tab.path !== shownNow) tab.cm = null;
        if (key !== tabKey(state.rootId, shownNow)) state.files.delete(key);
      }
      if (state.mode === 'website' && state.web) {
        const moved = (changes.files || []).find(file => before.get(file.path) !== file.last_changed || file.live);
        state.note = moved ? `Reloaded after ${baseName(moved.path)} changed · ${timeLabel(Date.now())}` : state.note;
      }
      if (shownNow) load(tabKey(state.rootId, shownNow), shownNow); else render();
    } catch { /* the next write or completed turn retries */ }
  }

  // -- roots ------------------------------------------------------------------------------------------------------
  function changesRoute() { return `/changes?${new URLSearchParams({ root: state.rootId || '' })}`; }
  function rootLabel(item) { return item.kind === 'vault' ? 'Vault' : item.label; }
  function paintRoots(list) {
    state.roots = list;
    const shown = list.find(item => item.id === state.rootId) || list[0];
    const many = list.length > 1;
    rootPick.hidden = !many;
    if (!shown) return;
    rootName.textContent = rootLabel(shown);
    rootButton.title = `${shown.path}${many ? ' · switch folder' : ''}`;
    rootButton.setAttribute('aria-label', `Folder: ${rootLabel(shown)}. ${list.length} folders this chat worked in`);
    const name = rootLabel(shown);
    handle.update({ title: many ? 'Workspace' : name, label: `Workspace for this chat: ${name}` });
    branch.hidden = !shown.branch;
    if (shown.branch) { branch.replaceChildren(el('span', { class: 'cw-branch-icon', 'aria-hidden': 'true' }), el('span', { text: shown.branch })); branch.firstChild.innerHTML = BRANCH_ICON; branch.title = `Branch: ${shown.branch}`; }
  }
  // Show one root: its tree and its changes (the open tabs stay; each knows its root). `quiet` leaves the view to the caller (a card opening a file).
  async function switchRoot(id, { quiet = false } = {}) {
    const next = state.roots.find(item => item.id === id);
    if (!next || disposed) return;
    if (state.rootId !== id) {
      stash();
      state.rootId = next.id; state.rootPath = next.path || '';
      state.doc = null; state.web = null; state.webPage = false; state.openChanges = null; state.changes = null;
    }
    paintRoots(state.roots);
    const changes = await read(changesRoute()).catch(() => null);
    if (disposed || state.rootId !== next.id) return;
    state.changes = changes;
    if (changes?.totals) noteTotals(sessionId, changes.totals);
    paintHead();
    tree.setChanges(changes?.files || [], changes?.outside || []);
    await tree.setRoot({ label: rootLabel(next), start: next.start, reset: true });
    if (disposed || quiet) return;
    const file = changes?.files?.find(item => item.status !== 'deleted')?.path;
    if (state.mode === 'code' && file) openFile(file); else render();
  }

  // -- first paint --------------------------------------------------------------------------------------------
  showMessage('Loading…');
  if (wantView && wantView !== 'code') setMode(wantView);
  try {
    const roots = await read('/roots');
    if (disposed || pane !== current) return;
    const first = roots.roots[0];
    state.rootId = first.id; state.rootPath = first.path || '';
    paintRoots(roots.roots);
    const changes = await read(changesRoute()).catch(() => null);
    if (disposed || pane !== current) return;
    state.changes = changes;
    noteWorkspaceCount(sessionId, Number(roots.changed) || changes?.files?.length || 0);
    if (changes?.totals) noteTotals(sessionId, changes.totals);
    paintHead();
    tree.setChanges(changes?.files || [], changes?.outside || []);
    await tree.setRoot({ label: rootLabel(first), start: first.start });
    if (disposed || pane !== current) return;
    initializing = false;
    const named = card || current.pendingCard || '';
    const namedView = current.pendingView || wantView;
    current.pendingCard = ''; current.pendingView = '';
    const saved = remembered.get(sessionId);
    if (saved?.tabs?.length) {
      state.tabs = saved.tabs.filter(t => state.roots.some(r => r.id === t.root)).map(t => ({ ...t, key: tabKey(t.root, t.path), name: baseName(t.path) }));
      paintTabs();
    }
    if (named || path) goto({ path, card: named, view: namedView });
    else if (wantView && wantView !== 'code') render();
    else if (state.tabs.some(t => t.key === saved?.active)) {
      // Reopened with its tabs: show the active file inside its folder, as a fresh open does.
      const tab = state.tabs.find(t => t.key === saved.active);
      activate(saved.active).then(() => { if (!disposed) tree.reveal(tab.path); });
    }
    else { const file = changes?.files?.find(item => item.status !== 'deleted')?.path; if (file) openFile(file); else show(null); }
    if (focus && side.isShowing('workspace') && root.contains(document.activeElement) === false && side.panel.root.contains(document.activeElement)) focusView();
  } catch (error) {
    if (disposed || pane !== current) return;
    initializing = false;
    setMode('code'); showMessage(cleanError(error, 'Could not open the workspace'));
  } finally {
    initializing = false;
    if (!disposed && state.rootId && refreshId) current.refresh();
  }
}
