import { mountChatPane } from './chatPaneLayout.js';
import { api, el } from './api.js';
import { panelHead } from './popupKit.js';
import { forgeVendor } from './forgeEditor.js';
import { baseName, closeTab, createTree, openTab, tabKey } from './chatWorkspaceTree.js';

// The chat workspace pane (2026-12-03): the files a chat works on, read only. W2 is the Code view: a tree on the left,
// tabs, and a viewer with syntax colours and line numbers, with the lines this chat added tinted green and removed
// lines shown in red. The data is the owner-only /api/sessions/{id}/workspace routes (services/chat_workspace.py).

let pane = null;
// How many files each chat has changed, as far as this window has read it (the header button's dot).
const counts = new Map();
export const workspaceChangedCount = sessionId => counts.get(sessionId) || 0;
export function noteWorkspaceCount(sessionId, count) {
  if (counts.get(sessionId) === count) return;
  counts.set(sessionId, count);
  document.dispatchEvent(new CustomEvent('kairos:workspace-count', { detail: { sessionId } }));
}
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
export const isChatWorkspaceOpen = () => !!pane;
export const chatWorkspaceSession = () => pane?.sessionId || null;

export function closeChatWorkspace() {
  if (!pane) return;
  const current = pane; pane = null;
  document.removeEventListener('keydown', current.onKey);
  current.dispose(); current.tree.dispose(); current.view?.destroy();
  current.layout.dispose(); current.panel.remove();
}

const LANGUAGES = {
  python: cm => cm.python(), javascript: cm => cm.javascript(), jsx: cm => cm.javascript({ jsx: true }),
  typescript: cm => cm.javascript({ typescript: true }), tsx: cm => cm.javascript({ typescript: true, jsx: true }),
  json: cm => cm.json(), markdown: cm => cm.markdown(), html: cm => cm.html(), css: cm => cm.css(), sql: cm => cm.sql(),
  yaml: cm => cm.yaml(), rust: cm => cm.rust(), go: cm => cm.go(), java: cm => cm.java(), c: cm => cm.cpp(), cpp: cm => cm.cpp(),
};
const LABELS = { python: 'Python', javascript: 'JavaScript', jsx: 'JSX', typescript: 'TypeScript', tsx: 'TSX', json: 'JSON', markdown: 'Markdown',
  html: 'HTML', css: 'CSS', sql: 'SQL', yaml: 'YAML', rust: 'Rust', go: 'Go', java: 'Java', c: 'C', cpp: 'C++', shell: 'Shell',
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

const FILES_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const CLOSE_ICON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

export async function openChatWorkspace(sessionId, { path = '' } = {}) {
  if (!sessionId) return;
  if (pane?.sessionId === sessionId) { if (path) pane.openFile(path); else pane.tree.focus(); return; }
  closeChatWorkspace();
  const host = document.querySelector('.chat-layout');
  if (!host) return;
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/workspace`;
  const read = path => api(base + path, { cache: 'no-store' });
  const tree = createTree({
    load: folder => read(`/tree?${new URLSearchParams({ path: folder })}`),
    onOpen: file => openFile(file),
  });
  const head = panelHead({ title: 'Workspace', sub: '', onClose: closeChatWorkspace, closeLabel: 'Close workspace' });
  head.head.classList.add('artifact-header');
  const filesToggle = el('button', { type: 'button', class: 'cw-files-toggle', 'aria-label': 'Files', 'aria-expanded': 'false', title: 'Files' });
  filesToggle.innerHTML = FILES_ICON;
  const tabs = el('div', { class: 'cw-tabs', role: 'tablist', 'aria-label': 'Open files' });
  const tabBar = el('div', { class: 'cw-tabbar' }, [filesToggle, tabs]);
  const cmHost = el('div', { class: 'cw-cm', hidden: true });
  const message = el('div', { class: 'cw-message', role: 'status' });
  const status = el('div', { class: 'cw-status-bar' });
  const editor = el('div', { class: 'cw-editor' }, [tabBar, el('div', { class: 'cw-view' }, [cmHost, message]), status]);
  const body = el('div', { class: 'cw-body rd-panel-body' }, [el('div', { class: 'cw-tree-wrap' }, [tree.element]), editor]);
  const panel = el('aside', { class: 'artifact-panel chat-workspace-pane', role: 'region', 'aria-label': 'Workspace for this chat' }, [head.head, body]);

  const state = { tabs: [], active: null, files: new Map(), changes: null };
  let view = null, disposed = false, initializing = true, timer, refreshId = 0;

  const onKey = event => {
    if (event.defaultPrevented) return;
    const focused = event.target.closest?.('.chat-stacked-pane');
    if (focused && focused !== panel) return;
    if (!panel.contains(event.target)) return;
    if (event.key === 'Escape') { event.preventDefault(); closeChatWorkspace(); }
    else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'w' && state.active) {
      event.preventDefault(); closeFile(state.active);
    }
  };
  const layout = mountChatPane(host, panel, closeChatWorkspace, { kind: 'workspace' });
  const current = pane = { panel, layout, sessionId, tree, onKey, get view() { return view; }, openFile, state,
    refresh() {
      clearTimeout(timer);
      const revision = ++refreshId;
      timer = setTimeout(() => refresh(revision), 200);
    },
    dispose() { disposed = true; clearTimeout(timer); },
  };
  document.addEventListener('keydown', onKey);
  filesToggle.onclick = () => {
    const open = !body.classList.contains('show-tree');
    body.classList.toggle('show-tree', open); filesToggle.setAttribute('aria-expanded', String(open));
    if (open) tree.focus();
  };

  // -- tabs ---------------------------------------------------------------------------------------------------
  function paintTabs() {
    tabs.replaceChildren();
    for (const tab of state.tabs) {
      const selected = tab.key === state.active;
      const main = el('button', { type: 'button', class: 'cw-tab-main', role: 'tab', 'aria-selected': String(selected), tabindex: selected ? '0' : '-1',
        title: tab.path }, [el('span', { class: 'cw-tab-name', text: tab.name })]);
      main.onclick = () => activate(tab.key);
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
  }

  function openFile(file) {
    const tab = { key: tabKey(state.rootId, file), root: state.rootId, path: file, name: baseName(file) };
    const next = openTab(state.tabs, tab);
    state.tabs = next.tabs;
    activate(tab.key);
    tree.reveal(file);
  }

  function closeFile(key) {
    const wasActive = state.active === key;
    const next = closeTab(state.tabs, state.active, key);
    state.tabs = next.tabs; state.files.delete(key);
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

  async function loadFile(tab) {
    const previous = state.files.get(tab.key);
    const request = previous?.data ? { ...previous } : { loading: true };
    state.files.set(tab.key, request);
    try {
      const [cmod, data] = await Promise.all([forgeVendor(), read(`/file?${new URLSearchParams({ path: tab.path, root: tab.root })}`)]);
      if (disposed || state.files.get(tab.key) !== request) return;
      if (state.active === tab.key) stash();
      tab.cm = null;
      state.files.set(tab.key, { data, cmod });
      if (state.active === tab.key) show(tab);
    } catch (error) {
      if (disposed || state.files.get(tab.key) !== request) return;
      tab.cm = null;
      state.files.set(tab.key, { error: String(error.message || 'Could not open this file').replace(/^\d+: /, '') });
      if (state.active === tab.key) show(tab);
    }
  }

  function activate(key) {
    if (state.active && state.active !== key) stash();
    state.active = key;
    paintTabs();
    const tab = state.tabs.find(item => item.key === key);
    if (tab && !state.files.has(key)) loadFile(tab);
    tree.select(tab ? tab.path : null);
    if (tab) show(tab); else show(null);
  }

  async function refresh(revision) {
    if (initializing) return;  // the initial load replays pending refreshes when ready
    try {
      const [roots, changes] = await Promise.all([read('/roots'), read('/changes')]);
      if (disposed || revision !== refreshId) return;
      state.changes = changes;
      noteWorkspaceCount(sessionId, Number(roots.changed) || 0);
      tree.setChanges(changes.files, changes.outside);
      tree.refresh();
      for (const tab of state.tabs) {
        if (tab.key === state.active) loadFile(tab);
        else { tab.cm = null; state.files.delete(tab.key); }
      }
      if (!state.active) show(null);
    } catch { /* the next write or completed turn retries */ }
  }

  function showMessage(text) {
    cmHost.hidden = true; message.hidden = false; message.textContent = text; status.replaceChildren();
  }

  function show(tab) {
    if (!tab) {
      showMessage(state.changes?.files?.length ? 'Choose a file to read it.' : 'Choose a file to read it. Nothing has changed in this chat yet.');
      return;
    }
    const entry = state.files.get(tab.key);
    if (!entry || entry.loading) { showMessage('Loading…'); return; }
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
    status.replaceChildren(el('span', { text: 'Read only' }), ...(legend ? [legend] : []),
      el('span', { class: 'cw-status-end', text: `${LABELS[data.language] || 'Text'} · UTF-8 · ${sizeLabel(data.size)}` }));
  }

  // -- first paint --------------------------------------------------------------------------------------------
  showMessage('Loading…');
  try {
    const [roots, changes] = await Promise.all([read('/roots'), read('/changes').catch(() => null)]);
    if (disposed || pane !== current) return;
    const root = roots.roots[0];
    state.rootId = root.id; state.changes = changes;
    noteWorkspaceCount(sessionId, changes?.files?.length ?? (Number(roots.changed) || 0));
    head.setSub(root.kind === 'vault' ? 'Vault' : root.label);
    tree.setChanges(changes?.files || [], changes?.outside || []);
    await tree.setRoot({ label: root.kind === 'vault' ? 'Vault' : root.label, start: root.start });
    if (disposed || pane !== current) return;
    const first = path || changes?.files?.[0]?.path;
    if (first) openFile(first); else show(null);
    tree.focus();
  } catch (error) {
    if (disposed || pane !== current) return;
    showMessage(String(error.message || 'Could not open the workspace').replace(/^\d+: /, ''));
  } finally {
    initializing = false;
    if (!disposed && state.rootId && refreshId) current.refresh();
  }
}
