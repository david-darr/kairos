import { FRAME_SCROLLBARS } from './frameScrollbars.js';
import { isOnHost, refusedAway } from './hostCheck.js';
import { api, el, toast } from './api.js';
import { forgeVendor } from './forgeEditor.js';
import { chatSidePanel } from './chatSidePanel.js';
import { paneStorageKey } from './chatPaneStack.js';
import { createWebsitePreview } from './chatWorkspacePreview.js';
import { TERMINAL_ICON, createWorkspaceTerminal } from './chatWorkspaceTerminal.js';
import { attachWorkingFiles } from './chatWorkingFiles.js';
import { attachFillWindow, desktopStateNow } from './chatWorkspaceFill.js';
import { reconnectCard } from './chatWorkspaceReconnect.js';
import { windowOf, worthWindowing } from './virtualRows.js';
import { keepTab, openWith, placeTabs, sameFile } from './chatWorkspaceKeep.js';
import { baseName, blockIsNew, closeTab, createTree, diffRows, dirName, docRowButton, docRows, kindOf, nextIndex, openTab, pickFile, splitWidth, tabKey, viewFor } from './chatWorkspaceTree.js';

// The chat workspace (2026-12-03; one panel, four views, 2026-12-04): the files a chat works on, read only. It is the
// `workspace` view of the chat's ONE right-side panel (chatSidePanel.js, the shared shell): the same box, header and
// close button as the Session view, wider. Four views, as in the concept:
//   Code      a tree on the left, tabs, and a viewer with syntax colours; lines this chat added are green, removed red
//   Changes   every file this chat changed, each with its diff, newest reply first
//   Document  a Markdown file as a page, the blocks this chat added tinted
//   Website   the chat's running site (chatWorkspacePreview.js: Start, Stop, Reload, widths, in the Electron viewer; drawn as on the
//             Workspace card by chatWorkspaceSite.js while host feature workspace_website is on), or an HTML file as a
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
// The tabs each chat had open, kept while this window is open: the workspace comes back with them, their unsaved text,
// selected lines and scroll place (chatWorkspaceKeep.js), a note being written, and, when the Session view only took its
// place, the view that was on.
const remembered = new Map();
/** Forget the tabs kept for one chat (or every chat): its workspace then opens fresh. */
export const forgetWorkspaceTabs = sessionId => { if (sessionId) remembered.delete(sessionId); else remembered.clear(); };
export const workspaceChangedCount = sessionId => counts.get(sessionId) || 0;
export const workspaceTotals = sessionId => totals.get(sessionId) || null;
export const workspaceReason = sessionId => reasons.get(sessionId) || null;
/** The same, or null while nobody has said yet (windowTabStrip.js: how much room the tabs will have there). */
export const offersWorkspace = sessionId => hasWorkspace(sessionId) || (reasons.has(sessionId) ? false : null);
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
  if (sessionId && reason === undefined) reasons.delete(sessionId);   // nobody knows (any more)
  else if (sessionId) reasons.set(sessionId, reason || null);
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

export function closeChatWorkspace({ aside = false } = {}) {
  if (!pane) return;
  const current = pane; pane = null;
  current.dispose({ aside });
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
    '&.cm-focused': { outline: 'none' },   // the caret says where the keyboard is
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
  // The + and − column between the line numbers and the text (Designs/Chats "Working on files" boards): a changed line's
  // sign in its own gutter, and its tint across the gutters too, so the text stays where it is and the meaning is never
  // colour alone. A removed line is a block widget, so its sign and tint come from the widget hooks.
  class Sign extends cm.GutterMarker {
    constructor(kind) { super(); this.kind = kind; this.elementClass = `cw-gut-${kind}`; }
    eq(other) { return other.kind === this.kind; }
    toDOM() { return el('span', { class: `cw-sign is-${this.kind}`, text: this.kind === 'add' ? '+' : '\u2212', 'aria-hidden': 'true' }); }
  }
  class Tint extends cm.GutterMarker {
    constructor(kind) { super(); this.elementClass = `cw-gut-${kind}`; }
  }
  // The column's width comes from a hidden spacer: a bare sign, with no tint and no meaning of its own.
  class Spacer extends cm.GutterMarker { toDOM() { return el('span', { class: 'cw-sign', text: '+', 'aria-hidden': 'true' }); } }
  const ADD = new Sign('add'), DEL = new Sign('del'), ADD_TINT = new Tint('add'), DEL_TINT = new Tint('del');
  const added = (state, from) => { let found = false; state.field(field).between(from, from, (start, _, value) => { if (start === from && value.spec.class === 'cw-line-add') found = true; }); return found; };
  const signs = [
    cm.gutter({ class: 'cw-sign-gutter', initialSpacer: () => new Spacer(),
      lineMarker: (view, line) => added(view.state, line.from) ? ADD : null,
      widgetMarker: (view, widget) => widget instanceof Removed ? DEL : null,
      lineMarkerChange: update => update.transactions.some(t => t.effects.some(e => e.is(setMarks))) }),
    cm.gutterLineClass.compute([field], state => {
      const builder = new cm.RangeSetBuilder();
      state.field(field).between(0, state.doc.length, (from, _, value) => { if (value.spec.class === 'cw-line-add') builder.add(from, from, ADD_TINT); });
      return builder.finish();
    }),
    cm.gutterWidgetClass.of((view, widget) => widget instanceof Removed ? DEL_TINT : null),
  ];
  // A range of a large file (Chats spec, "Undrawn Workspace states"): a line too long to show whole ends in a faint
  // "… cut off", and where the range stops one faint centred line says which lines follow, with Next lines.
  class Cut extends cm.WidgetType {
    eq() { return true; }
    toDOM() { return el('span', { class: 'cw-cut', text: '\u2026 cut off' }); }
  }
  class Follow extends cm.WidgetType {
    constructor(text, next) { super(); this.text = text; this.next = next; }
    eq(other) { return other.text === this.text; }
    toDOM() {
      return el('div', { class: 'cw-range-more' }, [el('span', { text: this.text }),
        el('button', { type: 'button', class: 'cw-link', text: 'Next lines', onclick: () => this.next() })]);
    }
  }
  kit = { setMarks, field, theme, highlight, Removed, signs, Cut, Follow };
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

// One file's uncommitted diff (GET .../workspace/repo/diff: {kind '+'|'-'|' ', old, new, text}) in marksFor's shape.
function repoMarks(lines) {
  const added = [], removed = [];
  (lines || []).forEach((line, index) => {
    if (line.kind === '+') added.push(line.new);
    else if (line.kind === '-') {
      const next = lines.slice(index + 1).find(item => item.new != null);
      removed.push({ at: next ? next.new : Number.MAX_SAFE_INTEGER, text: line.text });
    }
  });
  return { added_lines: added, removed_lines: removed };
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
const CLOSE_ICON = svg(10, '<path d="M6 6l12 12M18 6 6 18"/>', 2.4);
const BRANCH_ICON = svg(12, '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.2v9.6M18 10.2c0 4-6 3-11.5 6"/>', 1.9);
const PLUS_ICON = svg(14, '<path d="M12 5v14M5 12h14"/>', 2);
const CHEVRON_ICON = svg(10, '<path d="m6 9 6 6 6-6"/>', 2.4);
const CHECK_ICON = svg(14, '<path d="m5 12 5 5 9-10"/>', 2.2);
const RELOAD_ICON = svg(15, '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>', 1.9);
const MODES = [['code', 'Code'], ['changes', 'Changes'], ['document', 'Document'], ['terminal', 'Terminal'], ['website', 'Website']];
// The boards' icons (Designs/Chats, Workspace, 2026-12-16): 1.7 stroke, 14 px in the section switch and the tree, 16 px for header buttons.
const boardIcon = (size, body) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
export const MODE_ICONS = {
  code: boardIcon(14, '<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>'),
  changes: boardIcon(14, '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5"/>'),
  document: boardIcon(14, '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h3"/>'),
  terminal: TERMINAL_ICON,   // the board's Terminal icon, the one the section's own file draws
  website: boardIcon(14, '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.5 2.6 2.5 13.4 0 16M12 4c-2.5 2.6-2.5 13.4 0 16"/>'),
};
const BOARD_FOLDER = boardIcon(14, '<path d="M4 7h6l2 2h8v10H4z"/>');
const DRAWN_RELOAD_ICON = boardIcon(16, '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5"/>');   // the Website line's Reload
const FILES_ICON = boardIcon(15, '<path d="M4 7h6l2 2h8v10H4z"/>');   // the Files button at the left of the tabs (narrow card, phone)
const FIND_ICON = boardIcon(16, '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>');
const NEW_ICON = boardIcon(16, '<path d="M12 5v14M5 12h14"/>');
const FILL_ICON = boardIcon(16, '<path d="M14 5h5v5M10 19H5v-5M19 5l-6 6M5 19l6-6"/>');
const UNFILL_ICON = boardIcon(16, '<path d="M19 5l-6 6M13 6v5h5M5 19l6-6M11 18v-5H6"/>');
const COMMIT_ICON = boardIcon(14, '<path d="M5 12.5l4.5 4.5L19 7.5"/>');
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
// Away from that computer (a paired phone, another computer, the public address) the server refuses the Workspace.
export const AWAY_NOTE = 'The Workspace works only at the Kairos computer. Open this chat in Kairos there to see its files, change them, commit, or start an app.';
export const FAR_PHONE_NOTE = 'Open on your computer to see this page. The Website view runs on the computer Kairos is on.';

const segment = (items, label, cls, onPick) => {
  const group = el('div', { class: cls, role: 'group', 'aria-label': label });
  for (const [id, text] of items) {
    const drawn = MODE_ICONS[id] && cls === 'cw-modes';
    const button = el('button', { type: 'button', 'data-id': id, 'aria-pressed': 'false', onclick: () => onPick(id), ...(drawn ? { title: text } : {}) },
      [drawn ? icon(MODE_ICONS[id], 'cw-mode-icon') : null, el('span', { class: 'cw-mode-label', text })].filter(Boolean));
    group.append(button);
  }
  return group;
};
const press = (group, id) => { for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.id === id)); };
const icon = (svgText, cls) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = svgText; return node; };
const spinner = () => el('span', { class: 'cw-spin', 'aria-hidden': 'true' });

// The splits inside the card (2026-12-16, David: "each section needs to be adjustable"): a side-by-side split gets a thin
// handle, as the one between the chat and the panel (chatSidePanel.js): drag it, ArrowLeft and ArrowRight move it 24 px,
// a double-click goes back to the board's width. Each split remembers its own width in this browser.
export const SPLITS = {
  tree: { key: 'kairos:workspace-split:tree', fallback: 208, min: 140, max: 480, rest: 240, label: 'Resize the file list' },
  docs: { key: 'kairos:workspace-split:docs', fallback: 208, min: 140, max: 480, rest: 240, label: 'Resize the documents list' },
};
/** A handle that sizes `target` (the left side of `container`); the width is the container's `--cw-split-<id>`. */
function splitHandle(id, target, container, onSize = () => {}) {
  const spec = SPLITS[id], name = paneStorageKey(spec.key);
  const handle = el('div', { class: 'cw-split', 'data-split': id, tabindex: '0', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': spec.label, title: 'Drag to resize. Double-click to reset.' });
  let preferred = null, pointer = null, startX = 0, startWidth = 0, frame = 0;
  try { const saved = localStorage.getItem(name); if (saved != null) preferred = splitWidth(saved, spec); } catch { /* storage can be off */ }
  // The other side keeps `rest` px, so a narrow card never loses its editor to a wide tree.
  const limits = () => { const room = container.clientWidth || 0; return { ...spec, max: room ? Math.max(spec.min, Math.min(spec.max, room - spec.rest)) : spec.max }; };
  function size() {
    const now = limits(), value = splitWidth(preferred, now);
    container.style.setProperty(`--cw-split-${id}`, `${value}px`);
    handle.setAttribute('aria-valuemin', String(now.min)); handle.setAttribute('aria-valuemax', String(now.max));
    handle.setAttribute('aria-valuenow', String(value)); handle.setAttribute('aria-valuetext', `${value} pixels`);
    onSize(value);
    return value;
  }
  const save = () => { try { if (preferred === null) localStorage.removeItem(name); else localStorage.setItem(name, String(preferred)); } catch { /* best effort */ } };
  const stop = () => {
    if (pointer === null) return;
    const held = pointer; pointer = null;
    try { if (handle.hasPointerCapture(held)) handle.releasePointerCapture(held); } catch { /* already gone */ }
    container.classList.remove('cw-splitting'); save();
  };
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); handle.focus({ preventScroll: true });
    pointer = event.pointerId; startX = event.clientX; startWidth = target.getBoundingClientRect().width;
    try { handle.setPointerCapture(pointer); } catch { /* a pointer that cannot be held still drags over the handle */ }
    container.classList.add('cw-splitting');
  });
  handle.addEventListener('pointermove', event => { if (event.pointerId === pointer) { preferred = splitWidth(startWidth + event.clientX - startX, limits()); size(); } });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, stop);
  handle.addEventListener('dblclick', () => { preferred = null; size(); save(); });
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    preferred = splitWidth(size() + (event.key === 'ArrowRight' ? 24 : -24), limits()); size(); save();
  });
  // The card changing width (the window, the chat's own divider, Fill the window) keeps the split inside its limits.
  const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; size(); }); }) : null;
  watcher?.observe(container);
  size();
  return { handle, size, dispose() { watcher?.disconnect(); if (frame) cancelAnimationFrame(frame); } };
}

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
  const rootQuery = () => new URLSearchParams({ root: state.rootId || '' });
  // What a step that changes something is asked for in: the root and its real path as shown when it was offered. The
  // server refuses it when the chat has another folder by then (409); the card then reads again, and nothing is repeated.
  const place = () => ({ query: rootQuery(), root: state.rootId, folder: state.rootPath || undefined });
  const movedOn = error => { const other = /^409:/.test(error?.message || ''); if (other && !disposed) current.refresh(); return other; };
  const state = { mode: 'code', tabs: [], active: null, files: new Map(), changes: null, rootId: null, rootPath: null, roots: [],
    doc: null, web: null, webPage: false, device: 'desktop', openChanges: null, note: '', repo: undefined, repoFailed: false, commitDraft: '', repoActions: false,
    launch: null, showChanges: new Set() };
  let view = null, onScreen = null, ready = false, disposed = false, initializing = true, timer, refreshId = 0, webTicket = 0, docTicket = 0, locateTicket = 0, pendingRefresh = false;

  // -- the header's own parts (the shell owns the title and the close button) -------------------------------------------
  // The repository button (Chats spec, Switch repository): the folder shown, its name and branch; no arrow. Its menu lists
  // "Repositories" (each folder this chat worked in or the person opened: name, path, branch, a check on the current one),
  // then "Open a folder" while the repository actions are on (host feature workspace_repo_actions).
  const rootName = el('span', { class: 'cw-root-name' });
  const rootIcon = el('span', { class: 'cw-root-icon', 'aria-hidden': 'true' });
  rootIcon.innerHTML = BOARD_FOLDER;
  const rootBranch = el('span', { class: 'cw-root-branch', hidden: true });
  // A long folder or branch name scrolls sideways inside the button instead of being cut (2026-12-16, David): a thin bar, the
  // wheel turned sideways, ArrowLeft and ArrowRight from the keyboard. The focus stays on the button (the part is no tab stop).
  const rootScroll = el('span', { class: 'cw-root-scroll', tabindex: '-1' }, [rootName, rootBranch]);
  const rootButton = el('button', { type: 'button', class: 'cw-root-btn', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, [rootIcon, rootScroll]);
  const rootMenu = el('div', { class: 'cw-root-menu', role: 'menu', hidden: true, 'aria-label': 'Repositories' });
  const rootPick = el('span', { class: 'cw-root-pick', hidden: true }, [rootButton, rootMenu]);
  const closeRootMenu = () => { rootMenu.hidden = true; rootButton.setAttribute('aria-expanded', 'false'); };
  rootButton.onclick = () => {
    if (!rootMenu.hidden) { closeRootMenu(); return; }
    const items = state.roots.map(item => {
      const check = el('span', { class: 'cw-root-item-check', 'aria-hidden': 'true' });
      if (item.id === state.rootId) check.innerHTML = CHECK_ICON;
      return el('button', { type: 'button', role: 'menuitemradio', class: 'cw-root-item', 'data-root': item.id,
        'aria-checked': String(item.id === state.rootId), title: item.path, onclick: () => { closeRootMenu(); rootButton.focus(); switchRoot(item.id); } },
      [icon(BOARD_FOLDER, 'cw-root-item-icon'),
        // Two lines: the name across the row, then the path and the branch (" · branch", drawn by the style sheet) as one part.
        // Each line scrolls sideways when it is longer than the row; the check stays at the right.
        el('span', { class: 'cw-root-item-text' }, [el('span', { class: 'cw-root-item-name', tabindex: '-1', text: rootLabel(item) }),
          el('span', { class: 'cw-root-item-sub', tabindex: '-1' }, [el('span', { class: 'cw-root-item-path', text: item.path }), item.branch ? el('span', { class: 'cw-root-item-branch', text: item.branch }) : null].filter(Boolean))]),
        check].filter(Boolean));
    });
    const open = state.repoActions ? el('button', { type: 'button', role: 'menuitem', class: 'cw-root-open', onclick: openFolder }, [icon(NEW_ICON, 'cw-root-open-icon'), el('span', { text: 'Open a folder' })]) : null;
    rootMenu.replaceChildren(el('div', { class: 'cw-root-heading', 'aria-hidden': 'true', text: 'Repositories' }), ...items,
      ...(open ? [el('div', { class: 'cw-root-sep', role: 'separator' }), open] : []));
    rootMenu.hidden = false; rootButton.setAttribute('aria-expanded', 'true');
    rootMenu.querySelector('[aria-checked="true"]')?.focus();
  };
  // The part of the button, or of a menu row, that scrolls sideways when its words are longer than it is.
  const LONG_PARTS = '.cw-root-scroll, .cw-root-item-name, .cw-root-item-sub';
  const isLong = part => !!part && part.scrollWidth > part.clientWidth + 1;
  rootPick.addEventListener('wheel', event => {
    const over = event.target.closest?.(LONG_PARTS), part = isLong(over) ? over : null, by = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!part || !by || event.ctrlKey) return;
    event.preventDefault(); part.scrollLeft += by;
  }, { passive: false });
  rootPick.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const on = document.activeElement, parts = rootPick.contains(on) && on.tagName === 'BUTTON' ? [...on.querySelectorAll(LONG_PARTS)].filter(isLong) : [];
      if (parts.length) { event.preventDefault(); for (const part of parts) part.scrollLeft += event.key === 'ArrowRight' ? 48 : -48; }
      return;
    }
    if (rootMenu.hidden) return;
    if (event.key === 'Escape') { event.stopPropagation(); closeRootMenu(); rootButton.focus(); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...rootMenu.querySelectorAll('button')], at = rows.indexOf(document.activeElement);
    event.preventDefault();
    rows[(at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
  });
  // Open a folder: the desktop app's own folder picker; in a browser, the folder's path typed in the menu. The server
  // vets it as it does a chat's own folder (services/chat_workspace.open_folder); the chat's tools keep their folder.
  async function openFolder() {
    let folder = null;
    if (window.jarvis?.pickVaultFolder) {
      closeRootMenu(); rootButton.focus();
      folder = await window.jarvis.pickVaultFolder().catch(() => null);
    } else {
      const field = el('input', { type: 'text', class: 'cw-root-path', placeholder: 'C:\\Users\\you\\Projects\\site', 'aria-label': 'Folder path', spellcheck: 'false' });
      const go = el('button', { type: 'button', class: 'cw-root-path-go', text: 'Open' });
      const form = el('div', { class: 'cw-root-pathbar' }, [field, go]);
      rootMenu.querySelector('.cw-root-open')?.replaceWith(form);
      field.focus();
      folder = await new Promise(resolve => {
        go.onclick = () => resolve(field.value.trim() || null);
        field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); resolve(field.value.trim() || null); } });
        rootMenu.addEventListener('focusout', () => setTimeout(() => { if (!rootMenu.contains(document.activeElement)) resolve(null); }), { once: false });
      });
      closeRootMenu(); rootButton.focus();
    }
    if (!folder || disposed) return;
    let opened;
    try { opened = await api(`${base}/open`, { method: 'POST', body: JSON.stringify({ path: folder }) }); } catch { return; }
    const roots = await read('/roots').catch(() => null);
    if (disposed || !roots) return;
    paintRoots(roots.roots || []);
    switchRoot(opened.root);
  }
  const outside = event => {
    if (!rootMenu.hidden && !rootPick.contains(event.target)) closeRootMenu();
    if (!picker.hidden && !picker.contains(event.target) && event.target !== plus && !plus.contains(event.target)) closePicker();
  };
  document.addEventListener('pointerdown', outside, true);
  const live = el('span', { class: 'cw-live', hidden: true, role: 'status' }, [spinner(), el('span', { text: 'Live' })]);
  const headModes = segment(MODES, 'Workspace view', 'cw-modes', id => setMode(id, { focus: true }));
  const barModes = segment(MODES, 'Workspace view', 'cw-modes', id => setMode(id, { focus: true }));
  press(headModes, 'code'); press(barModes, 'code');
  // Terminal (chatWorkspaceTerminal.js) is offered only when the server says this chat may have one.
  const terminalButtons = [headModes, barModes].map(group => [group, group.querySelector('[data-id="terminal"]')]);
  const offerTerminal = on => {
    for (const [group, item] of terminalButtons) { if (on) { group.insertBefore(item, group.querySelector('[data-id="website"]')); press(group, state.mode); } else item.remove(); }
    if (!on && state.mode === 'terminal') setMode('code');
  };
  const terminal = createWorkspaceTerminal({ sessionId, root: () => ({ id: state.rootId, path: state.rootPath }), onRefused: error => movedOn(error), onAvailable: on => { if (!disposed) offerTerminal(on); } });
  offerTerminal(false);

  // -- Code ---------------------------------------------------------------------------------------------------
  const tree = createTree({
    virtual: () => !!desktopStateNow(sessionId).large_repos,
    load: folder => read(`/tree?${new URLSearchParams({ path: folder, root: state.rootId || '' })}`),
    // A tree opened from the Files button (a card under 520 px, a phone) shuts when a file is picked: the file is under it.
    onOpen: file => { if (codeView.classList.contains('show-tree')) { codeView.classList.remove('show-tree'); filesToggle.setAttribute('aria-expanded', 'false'); } openFile(file); },
  });
  const filesToggle = el('button', { type: 'button', class: 'cw-files-toggle', 'aria-label': 'Files', 'aria-expanded': 'false', title: 'Files' });
  filesToggle.innerHTML = FILES_ICON;
  // Open files, browser style (2026-12-04, David): one strip, each tab with its name and a close button (middle-click
  // closes too). In Code it sits over the text only, beside the tree; in Document at the top of the view (placeBar).
  const tabs = el('div', { class: 'cw-tabs', role: 'tablist', 'aria-label': 'Open files' });
  const plus = el('button', { type: 'button', class: 'cw-icon-btn cw-find-file', 'aria-label': 'Find a file', title: 'Find a file', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
  plus.innerHTML = FIND_ICON;
  const newFile = el('button', { type: 'button', class: 'cw-icon-btn cw-new-file', 'aria-label': 'New file', title: 'New file', hidden: true });
  newFile.innerHTML = NEW_ICON;
  const treeHead = el('div', { class: 'cw-tree-head' }, [el('span', { class: 'cw-tree-title', text: 'Files' }), plus, newFile]);
  const pickInput = el('input', { type: 'search', class: 'cw-pick-input', placeholder: 'Find a file this chat worked on', 'aria-label': 'Find a file' });
  const pickList = el('div', { class: 'cw-pick-list', role: 'listbox', 'aria-label': 'Files' });
  const picker = el('div', { class: 'cw-pick', hidden: true }, [pickInput, pickList]);
  const changesToggle = el('button', { type: 'button', class: 'cw-text-btn cw-show-changes', hidden: true, 'aria-pressed': 'false' });
  const discardFile = el('button', { type: 'button', class: 'cw-text-btn cw-discard-file', text: 'Discard', hidden: true });
  // Start app (host feature workspace_launch_app): the repository's app, started as the Website section starts it.
  const launchCode = el('button', { type: 'button', class: 'cw-text-btn cw-launch-app', text: 'Start app', hidden: true });
  const fileActions = el('div', { class: 'cw-file-actions' }, [launchCode, changesToggle, discardFile]);
  const fileBar = el('div', { class: 'cw-tabbar cw-filebar' }, [filesToggle, tabs, fileActions]);
  const cmHost = el('div', { class: 'cw-cm', hidden: true });
  const message = el('div', { class: 'cw-message', role: 'status' });
  const status = el('div', { class: 'cw-status-bar' });
  const editor = el('div', { class: 'cw-editor' }, [fileBar, el('div', { class: 'cw-view' }, [cmHost, message]), status]);
  const treeWrap = el('div', { class: 'cw-tree-wrap', id: 'cw-tree-wrap' }, [treeHead, picker, tree.element]);
  const codeView = el('div', { class: 'cw-body cw-pane', 'data-pane': 'code' }, [treeWrap, editor]);
  // The Files tree's width is dragged (208 px, the board's, until then).
  const treeSplit = splitHandle('tree', treeWrap, codeView, () => view?.requestMeasure());
  treeSplit.handle.setAttribute('aria-controls', 'cw-tree-wrap');
  treeWrap.after(treeSplit.handle);
  // -- Changes, Document, Website -------------------------------------------------------------------------------
  const changesView = el('div', { class: 'cw-changes cw-pane', 'data-pane': 'changes', hidden: true });
  const docLive = el('span', { class: 'cw-live', hidden: true }, [spinner(), el('span', { text: 'Live preview' })]);
  const docSwitch = segment([['preview', 'Preview'], ['source', 'Source']], 'Show the document as', 'cw-switch', id => { if (id === 'source' && state.doc) openFile(state.doc, 'code'); });
  press(docSwitch, 'preview');
  const docPage = el('div', { class: 'cw-doc-page', tabindex: '0', role: 'document' });
  const docStatus = el('div', { class: 'cw-status-bar' });
  // "Documents" (the Document board): the chat's documents on the left, 208 px until its handle is dragged; rows as in the
  // Files tree. Under the tab strip, beside the page. On a phone it opens over the page from the strip's button, as the tree does.
  const docRowsBox = el('div', { class: 'cw-doc-rows', role: 'listbox', 'aria-label': 'Documents' });
  const docList = el('div', { class: 'cw-tree-wrap cw-doc-list', id: 'cw-doc-list' }, [el('div', { class: 'cw-tree-head cw-doc-head' }, [el('span', { class: 'cw-tree-title', text: 'Documents' })]), docRowsBox]);
  const docMain = el('div', { class: 'cw-doc-main' }, [el('div', { class: 'cw-tabbar cw-doc-bar' }, [el('div', { class: 'cw-bar-end' }, [docLive, docSwitch])]), docPage, docStatus]);
  const docBody = el('div', { class: 'cw-doc-body' }, [docList, docMain]);
  const docSplit = splitHandle('docs', docList, docBody);
  docSplit.handle.setAttribute('aria-controls', 'cw-doc-list');
  docList.after(docSplit.handle);
  const docView = el('div', { class: 'cw-doc cw-pane', 'data-pane': 'document', hidden: true }, [docBody]);
  const docRowNodes = () => [...docRowsBox.querySelectorAll('.cw-doc-row')];
  function paintDocList() {
    const held = docRowsBox.contains(document.activeElement) ? document.activeElement.dataset.path : null;
    const rows = docRows(state.changes?.files, state.tabs, state.rootId);
    if (state.doc && !rows.some(row => row.path === state.doc)) rows.push({ path: state.doc, name: baseName(state.doc), dir: dirName(state.doc), status: '', live: false });
    docRowsBox.replaceChildren(...(rows.length ? rows.map(row => docRowButton(row, row.path === state.doc))
      : [el('p', { class: 'cw-note', text: 'No documents in this chat yet.' })]));
    const nodes = docRowNodes();
    if (nodes.length && !nodes.some(node => node.tabIndex === 0)) nodes[0].tabIndex = 0;
    if (held) nodes.find(node => node.dataset.path === held)?.focus({ preventScroll: true });
  }
  docRowsBox.addEventListener('click', event => {
    const row = event.target.closest?.('.cw-doc-row');
    if (!row) return;
    docBody.classList.remove('show-tree'); filesToggle.setAttribute('aria-expanded', 'false');
    openFile(row.dataset.path, 'document');
    docRowNodes().find(node => node.dataset.path === row.dataset.path)?.focus({ preventScroll: true });
  });
  docRowsBox.addEventListener('keydown', event => {
    const row = event.target.closest?.('.cw-doc-row');
    if (!row || event.ctrlKey || event.metaKey || event.altKey || !['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter' || event.key === ' ') { row.click(); return; }
    const all = docRowNodes(), next = all[nextIndex(all.length, all.indexOf(row), event.key)];
    if (next) { all.forEach(node => { node.tabIndex = node === next ? 0 : -1; }); next.focus(); }
  });
  const reload = el('button', { type: 'button', class: 'cw-icon-btn', 'aria-label': 'Reload the page', title: 'Reload', onclick: () => { if (state.web) { state.files.delete(tabKey(state.rootId, state.web)); state.note = ''; paintWeb(); } } });
  reload.innerHTML = RELOAD_ICON;
  const address = el('span', { class: 'cw-addr' });
  const devices = segment(DEVICES, 'Page width', 'cw-switch cw-devices', id => { state.device = id; press(devices, id); viewport.dataset.dev = id; });
  press(devices, 'desktop');
  const viewport = el('div', { class: 'cw-viewport', 'data-dev': 'desktop' });
  const webStatus = el('div', { class: 'cw-status-bar' });
  const pageBox = el('div', { class: 'cw-page-box', hidden: true }, [el('div', { class: 'cw-web-bar' }, [reload, address, devices]), viewport, webStatus]);
  // The running site (W5): the viewer and its controls; the still page above stays for an HTML file with no server.
  // Drawn as on the card (host feature workspace_website; chatWorkspaceSite.js), the still page wears the same line: the
  // address with its dot, Desktop / Phone (no Tablet), the framed view (chat-workspace-site.css, .cw-site-drawn).
  const onDrawn = on => { root.classList.toggle('cw-site-drawn', on); reload.innerHTML = on ? DRAWN_RELOAD_ICON : RELOAD_ICON; if (on && state.device === 'tablet') { state.device = 'desktop'; press(devices, 'desktop'); viewport.dataset.dev = 'desktop'; } };
  const preview = createWebsitePreview({ sessionId, onDrawn, pageHint: () => pickFile(state.changes?.files, 'web') || '', onPage: file => { state.web = file; state.webPage = true; if (state.mode === 'website') paintWeb(); } });
  const webView = el('div', { class: 'cw-web cw-pane', 'data-pane': 'website', hidden: true }, [preview.node, pageBox]);
  const views = { code: codeView, changes: changesView, document: docView, terminal: terminal.node, website: webView };
  const root = el('div', { class: 'cw-root chat-workspace-pane', 'data-mode': 'code' }, [el('div', { class: 'cw-modebar' }, [barModes]), codeView, changesView, docView, terminal.node, webView]);

  // Kairos working on files (2.4.0, chatWorkingFiles.js; four host features, on by default): This turn in Changes,
  // Following, the files' marks and line notes. Each hook does nothing while its screen is off.
  let filled = null;
  const working = attachWorkingFiles({ sessionId, base, read, state, root, fileBar, editor, status, tree, changesView,
    viewBox: cmHost.parentNode, view: () => view, cmod: () => state.files.get(state.active)?.cmod || null,
    fileData: tab => state.files.get(tab.key)?.data || null, shownTab: () => (state.mode === 'code' ? state.tabs.find(tab => tab.key === state.active) || null : null),
    refresh: () => current.refresh(), openIn: (rootId, file, as) => openIn(rootId, file, as), paintTabs: () => paintTabs(), paintChanges: () => paintChanges(), render: () => render(),
    full: () => !!filled?.full() });
  // The Workspace filling the window (2.4.0 Chats item 6, chatWorkspaceFill.js; host feature workspace_fill_window, on by default).
  filled = attachFillWindow({ sessionId, root, changesView, working, unfill: () => setFill(false), render: () => render(),
    where: () => { const item = state.roots.find(r => r.id === state.rootId); return [item?.kind === 'vault' ? 'Vault' : item?.label, item?.branch].filter(Boolean).join(' · '); } });

  // The one tab strip goes where the view wants it: over the code in Code, at the top of Document (2026-12-16, David:
  // "Documents should still keep the tabs bar towards the top"). Moved, never copied, and the focus in it is kept.
  function placeBar(parent) {
    if (fileBar.parentNode === parent) return;
    const held = fileBar.contains(document.activeElement) ? document.activeElement : null;
    if (parent.moveBefore && fileBar.isConnected && parent.isConnected) parent.moveBefore(fileBar, parent.firstChild); else parent.prepend(fileBar);
    if (held && document.activeElement !== held) held.focus({ preventScroll: true });
  }

  const onKey = event => {
    if (event.defaultPrevented || !root.contains(event.target)) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'w' && state.mode === 'code' && state.active) {
      event.preventDefault(); closeFile(state.active);
    }
  };
  document.addEventListener('keydown', onKey);
  // A phone: the strip's first button opens the list of the view shown over it (the Files tree in Code, Documents in Document).
  const listBody = () => (state.mode === 'document' ? docBody : codeView);
  filesToggle.onclick = () => {
    const body = listBody(), open = !body.classList.contains('show-tree');
    body.classList.toggle('show-tree', open); filesToggle.setAttribute('aria-expanded', String(open));
    if (!open) return;
    if (body === codeView) tree.focus(); else (docRowNodes().find(node => node.tabIndex === 0) || docRowNodes()[0])?.focus();
  };

  const fill = el('button', { type: 'button', class: 'cw-icon-btn cw-fill', 'aria-label': 'Fill the window', title: 'Fill the window', 'aria-pressed': 'false' });
  fill.innerHTML = FILL_ICON;
  const setFill = on => {
    root.closest('.chat-layout')?.classList.toggle('cw-filled', on);
    fill.setAttribute('aria-pressed', String(on)); fill.innerHTML = on ? UNFILL_ICON : FILL_ICON;
    fill.setAttribute('aria-label', on ? 'Back beside the chat' : 'Fill the window'); fill.title = fill.getAttribute('aria-label');
    filled.filled(on);
    view?.requestMeasure();
  };
  fill.onclick = () => setFill(fill.getAttribute('aria-pressed') !== 'true');
  const handle = side.register('workspace', {
    title: 'Workspace', label: 'Workspace for this chat', node: root, priority: 2, wide: true, panelWidth: 720,
    actions: [filled.head[0], headModes, el('span', { class: 'cw-head-gap' }), live, rootPick, fill, filled.head[1]],
    wanted: () => !disposed,
    dismiss(how) { closeChatWorkspace(how); },
    opener: () => document.querySelector('.chat-pane-toolbar [data-pane-button="workspace"]'),
    focus() { focusView(); return true; },
    onShow() { treeSplit.size(); docSplit.size(); view?.requestMeasure(); if (pendingRefresh) { pendingRefresh = false; current.refresh(); } },
  });
  const current = pane = { sessionId, tree, state, root, get view() { return view; }, get rootPath() { return state.rootPath; }, openFile, goto,
    refresh() {
      clearTimeout(timer);
      const revision = ++refreshId;
      timer = setTimeout(() => refresh(revision), 200);
    },
    dispose({ aside = false } = {}) {
      if (ready) {   // closed before its files were read: what was kept before stays
        stash();
        for (const tab of state.tabs) hold(tab);
        const { active, rootId, doc, web, webPage, openChanges, showChanges, commitDraft } = state;
        remembered.set(sessionId, { tabs: state.tabs.map(tab => keepTab(tab, state.files.get(tab.key))), active, rootId, rootPath: state.rootPath, commitDraft, showChanges, working: working.keep(),
          mode: aside ? state.mode : 'code', doc: aside ? doc : null, web: aside ? web : null, webPage: aside && webPage, openChanges: aside ? openChanges : null });
      }
      disposed = true; clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', outside, true);
      setFill(false); state.veil?.remove();
      filled.dispose(); working.dispose(); tree.dispose(); treeSplit.dispose(); docSplit.dispose(); view?.destroy(); docPage._disposeRenderer?.(); preview.dispose(); terminal.dispose();
      handle.remove();
    },
  };
  if (focus) side.request('workspace'); else side.sync();

  // -- which view ------------------------------------------------------------------------------------------------
  function setMode(mode, { focus: take = false } = {}) {
    if (!views[mode]) return;
    if (state.mode === 'code' && mode !== 'code') { stash(); onScreen = null; }
    state.mode = mode; root.dataset.mode = mode;
    press(headModes, mode); press(barModes, mode);
    for (const [id, node] of Object.entries(views)) node.hidden = id !== mode;
    if (mode === 'document') placeBar(docView); else if (mode === 'code') placeBar(editor);
    if (mode === 'document' || mode === 'code') {
      const name = mode === 'document' ? 'Documents' : 'Files';
      filesToggle.setAttribute('aria-label', name); filesToggle.title = name;
      filesToggle.setAttribute('aria-expanded', String(listBody().classList.contains('show-tree')));
    }
    if (mode !== 'website') preview.hide();
    if (mode !== 'terminal') terminal.hide();
    render();
    // Coming back to Changes reads the repository again (a commit or a change made outside Kairos).
    if (mode === 'changes' && (state.repo !== undefined || state.repoFailed)) loadRepo();
    if (mode !== 'code') { changesToggle.hidden = true; discardFile.hidden = true; }
    if (mode === 'code' || mode === 'changes') loadLaunch(); else launchCode.hidden = true;
    if (take) focusView();
  }
  function focusView() {
    if (state.mode === 'terminal' && terminal.focus()) return;
    if (state.mode === 'code' && !matchMedia('(max-width: 768px)').matches && tree.element.querySelector('.cw-row')) { tree.focus(); return; }
    const bar = barModes.offsetParent ? barModes : headModes;
    (bar.querySelector('[aria-pressed="true"]') || bar.firstElementChild)?.focus({ preventScroll: true });
  }
  function render() {
    if (state.mode === 'code') { show(state.tabs.find(tab => tab.key === state.active) || null); view?.requestMeasure(); }
    else if (state.mode === 'changes') paintChanges();
    else if (state.mode === 'document') paintDoc();
    else if (state.mode === 'terminal') terminal.show();
    else paintWeb();
    // The window-filling Workspace keeps the changes in its left column whatever the view.
    if (state.mode !== 'changes' && filled) { changesView.hidden = !filled.full(); if (filled.full()) paintChanges(); }
  }
  function paintHead() {
    const files = state.changes?.files || [];
    const running = !!state.changes?.running || files.some(file => file.live);
    live.hidden = !running; docLive.hidden = !running;
    const count = state.repoActions && state.repo ? (state.repo.files || []).length : files.length;
    for (const group of [headModes, barModes]) {
      const button = group.querySelector('[data-id="changes"]');
      button.querySelector('.cw-count')?.remove();
      if (count) button.append(el('span', { class: 'cw-count', text: String(count) }));
      button.setAttribute('aria-label', count ? `Changes, ${count} ${count === 1 ? 'file' : 'files'}` : 'Changes');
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
    if (state.tabs.find(item => item.key === key)?.dirty && previous?.data) return;
    const request = previous?.data ? { ...previous } : { loading: true };
    state.files.set(key, request);
    const tab = state.tabs.find(item => item.key === key);
    try {
      const root = key.slice(0, key.indexOf(':')) || state.rootId;
      const [cmod, whole] = await Promise.all([forgeVendor(), read(`/file?${new URLSearchParams({ path: file, root })}`)]);
      // Too large to read whole: its first lines, a range at a time (host feature workspace_line_ranges; off: 404, and
      // the file is named as too large, as before).
      // Read again after a write, it stays at the range on screen.
      const data = whole.too_large && !whole.binary ? await readRange(file, root, previous?.data?.range?.start || 1).catch(() => whole) : whole;
      if (disposed || state.files.get(key) !== request) return;
      if (tab?.folder && data.folder && tab.folder !== data.folder) current.refresh();   // the chat has another folder now
      if (tab?.dirty && request.data) return;   // typed in while it was read: the edit stays, on the version it was made on
      if (tab && data.folder) tab.folder = data.folder;
      if (tab?.cm) {
        stash();
        if (!sameFile(request.data, data)) { hold(tab); tab.cm = null; }
      }
      state.files.set(key, { data, cmod });
    } catch (error) {
      if (disposed || state.files.get(key) !== request) return;
      if (tab?.dirty && request.data) return;   // the same when that read failed
      if (tab) tab.cm = null;
      state.files.set(key, { error: cleanError(error, 'Could not open this file') });
    }
    render();
  }
  const readRange = (file, root, start) => read(`/file/lines?${new URLSearchParams({ path: file, root, start: String(start) })}`);
  // Another range of a large file: the lines before or after the ones shown. The tab starts again at its top.
  // A range's own parts: the faint "… cut off" and "Lines … follow" (with Next lines), and the foot line kept in step
  // with the cursor, which decides whether the cut-off line is named there.
  // Lines follow this range: the file goes on past its last line (not only the rest of one cut-off last line).
  const follows = ({ end, more, total }) => more && !(total && end >= total);
  function rangeParts(tab, data, doc, cmod, kitted) {
    const { end, total } = data.range, count = n => n.toLocaleString(), marks = [];
    if (data.cut) marks.push(cmod.Decoration.widget({ widget: new kitted.Cut(), side: 1 }).range(doc.length));
    if (follows(data.range)) {
      const text = total ? `Lines ${count(end + 1)}\u2013${count(total)} follow` : 'More lines follow';
      marks.push(cmod.Decoration.widget({ widget: new kitted.Follow(text, () => moveRange(tab, end + 1)), block: true, side: 2 }).range(doc.length));
    }
    return [cmod.EditorView.decorations.of(cmod.Decoration.set(marks, true)),
      cmod.EditorView.updateListener.of(update => { if (update.selectionSet && state.active === tab.key) paintStatus(tab, data, update.state); })];
  }
  async function moveRange(tab, start) {
    const entry = state.files.get(tab.key);
    if (!entry?.data?.range) return;
    let data;
    try { data = await readRange(tab.path, tab.root || state.rootId, Math.max(1, start)); }
    catch (error) { toast(cleanError(error, 'Could not read those lines'), 'error'); return; }
    if (disposed || state.files.get(tab.key) !== entry) return;
    state.files.set(tab.key, { data, cmod: entry.cmod });
    tab.cm = null; tab.scroll = 0;
    if (state.active === tab.key && state.mode === 'code') show(tab);
  }
  // The entry for a file, starting its read when there is none. Null while it loads.
  // A tab reads from its own root (a vault note stays a vault note after the switcher goes back to the folder).
  function entryFor(file, root = state.rootId) {
    const key = tabKey(root, file), entry = state.files.get(key);
    if (!entry) { load(key, file); return null; }
    return entry.loading ? null : entry;
  }

  // -- tabs ---------------------------------------------------------------------------------------------------
  function paintTabs() {
    tabs.replaceChildren();
    for (const tab of state.tabs) {
      const selected = tab.key === state.active;
      const main = el('button', { type: 'button', class: 'cw-tab-main', role: 'tab', 'aria-selected': String(selected), tabindex: selected ? '0' : '-1',
        title: `${tab.away ? tab.folder : rootTitle(tab.root)} · ${tab.path}${tab.dirty ? ' · unsaved' : ''}` }, [el('span', { class: 'cw-tab-name', text: tab.name }),
        working.tabMark(tab), tab.dirty ? el('span', { class: 'cw-tab-dot', 'aria-label': 'unsaved', title: 'Unsaved' }) : null].filter(Boolean));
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
    if (fresh) state.tabs = openTab(state.tabs, { key, root: state.rootId, folder: state.rootPath, path: file, name: baseName(file), view: as }).tabs;
    if (fresh || state.active !== key) { state.active = key; paintTabs(); }
  }
  const rootTitle = id => { const item = state.roots.find(r => r.id === id); return item ? rootLabel(item) : ''; };

  // -- New file (repository actions on): a name or a path in the folder, typed under "Files" ------------------------
  newFile.onclick = () => {
    if (treeHead.nextElementSibling?.classList.contains('cw-new-row')) { treeHead.nextElementSibling.querySelector('input').focus(); return; }
    const field = el('input', { type: 'text', class: 'cw-new-name', placeholder: 'Name, e.g. src/notes.md', 'aria-label': 'New file name', spellcheck: 'false' });
    const row = el('div', { class: 'cw-new-row' }, [field]);
    treeHead.after(row); field.focus();
    const at = place();
    const done = () => { row.remove(); newFile.focus(); };
    field.addEventListener('keydown', async event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done(); return; }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const name = field.value.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      if (!name) { done(); return; }
      field.disabled = true;
      try { await api(`${base}/file?${at.query}`, { method: 'POST', body: JSON.stringify({ path: name, text: '', folder: at.folder }) }); }
      catch (error) { movedOn(error); field.disabled = false; field.focus(); return; }
      if (disposed) return;
      row.remove();
      if (state.rootId !== at.root || (state.rootPath || undefined) !== at.folder) return;   // another folder since: the file is in the first
      tree.refresh(); loadRepo(); openFile(name);
    });
    field.addEventListener('blur', () => setTimeout(() => { if (row.isConnected && !field.disabled && document.activeElement !== field) row.remove(); }, 0));
  };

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
    const tab = { key: tabKey(state.rootId, file), root: state.rootId, folder: state.rootPath, path: file, name: baseName(file), view: as };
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
  // Only the tab whose text the editor holds (`onScreen`): one just picked may still be loading.
  function stash() {
    const tab = state.tabs.find(item => item.key === onScreen);
    if (tab && view && tab.cm) { tab.cm = view.state; if (view.scrollDOM.clientHeight) tab.scroll = view.scrollDOM.scrollTop; }
  }
  // Before a tab's editor state is dropped: its text and selection, for the state that replaces it (chatWorkspaceKeep.js).
  function hold(tab) {
    if (!tab.cm) return;
    const { anchor, head } = tab.cm.selection.main;
    tab.hold = { text: tab.cm.doc.toString(), anchor, head };
  }
  // The chat's folders were read again: each tab goes by the folder it was read from (chatWorkspaceKeep.js placeTabs).
  // Unsaved text whose folder is gone from the card stays in its own tab, read only: it is said, and it is never saved here.
  function settleTabs(list, options) {
    stash();
    const was = new Map(state.roots.map(item => [item.id, item.path])), moved = [], keys = new Map();
    const placed = placeTabs(state.tabs, list, options).map(item => ({ ...item, entry: state.files.get(item.tab.key) }));
    const other = new Set(list.filter(item => was.has(item.id) && was.get(item.id) !== item.path).map(item => item.id));
    for (const key of [...state.files.keys()]) if (other.has(key.slice(0, key.indexOf(':')))) state.files.delete(key);
    for (const { tab, root: id, away, entry } of placed) {
      const key = tabKey(id, tab.path);
      keys.set(tab.key, key);
      if (away !== !!tab.away) { hold(tab); tab.cm = null; if (away) moved.push(tab); }
      if (key !== tab.key) state.files.delete(tab.key);
      if (entry?.data) state.files.set(key, entry);
      Object.assign(tab, { root: id, key, away });
    }
    state.tabs = placed.map(item => item.tab);
    state.showChanges = new Set([...state.showChanges].filter(key => keys.has(key)).map(key => keys.get(key)));
    state.active = keys.get(state.active) || null;
    onScreen = keys.get(onScreen) || null;
    if (moved.length) toast(`${moved.map(tab => tab.name).join(', ')}: your unsaved text was typed in ${moved[0].folder || 'another folder'}, which this chat no longer shows. It stays in its tab to copy.`, 'info');
    return other.size > 0;
  }

  async function activate(key) {
    const tab = state.tabs.find(item => item.key === key);
    if (tab && tab.root !== state.rootId) { await switchRoot(tab.root, { quiet: true }); if (disposed) return; }
    if (state.mode === 'code' && onScreen !== key) stash();
    state.active = key;
    paintTabs();
    tree.select(tab && !tab.away ? tab.path : null);
    if (tab?.view === 'document') { state.doc = tab.path; if (state.mode !== 'document') setMode('document'); else paintDoc(); return; }
    if (tab?.view === 'website') { if (state.web !== tab.path) state.note = ''; state.web = tab.path; state.webPage = true; if (state.mode !== 'website') setMode('website'); else paintWeb(); return; }
    if (state.mode !== 'code') { setMode('code'); return; }
    show(tab || null);
  }

  function showMessage(text) {
    stash(); onScreen = null;
    cmHost.hidden = true; message.hidden = false; message.textContent = text; status.replaceChildren(); working.hidden();
  }

  function show(tab) {
    if (!tab) {
      showMessage(state.changes?.files?.length ? 'Choose a file to read it.' : 'Choose a file to read it. Nothing has changed in this chat yet.');
      return;
    }
    const entry = entryFor(tab.path, tab.root || state.rootId);
    if (!entry) { showMessage('Loading…'); return; }
    if (entry.error) { showMessage(entry.error); return; }
    const { data, cmod } = entry;
    if (data.binary) {
      showMessage(`${data.name} is a binary file, so it isn't shown here.`);
      status.replaceChildren(el('span', { text: 'Binary file' }), el('span', { class: 'cw-status-end', text: sizeLabel(data.size) }));
      return;
    }
    if (data.too_large && !data.range) { showMessage(`${data.name} is too large to show here (${sizeLabel(data.size)}).`); return; }
    const kitted = viewerKit(cmod);
    message.hidden = true; cmHost.hidden = false;
    // A range of a large file is read only: saving it would cut the file to the lines shown.
    const editable = state.repoActions && !data.range && !tab.away;
    const numbered = data.range?.start > 1 && cmod.lineNumbers ? [cmod.lineNumbers({ formatNumber: n => String(n + data.range.start - 1) })] : [];
    if (onScreen === tab.key) stash();   // drawn again as it is, not as it was when last left
    if (tab.cm && editable && !tab.editable) { hold(tab); tab.cm = null; }   // whether files can be edited is known only now
    if (!tab.cm) {
      const language = LANGUAGES[data.language]?.(cmod) || [];
      const doc = cmod.EditorState.create({ doc: data.content }).doc;
      const mode = editable ? [
        cmod.keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { saveTab(tab); return true; } }]),
        cmod.EditorView.updateListener.of(update => {
          if (update.docChanged) {
            const dirty = update.state.doc.toString() !== tab.saved;
            if (dirty !== !!tab.dirty) { tab.dirty = dirty; paintTabs(); }
          }
          if ((update.docChanged || update.selectionSet) && state.active === tab.key) paintStatus(tab, data, update.state);
        }),
        cmod.EditorView.theme({ '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'rgba(var(--ink-rgb), .05)' } }),
        cmod.EditorView.contentAttributes.of({ 'aria-label': `${tab.path}, editable. Ctrl+S saves` })]
        : [cmod.EditorState.readOnly.of(true), cmod.EditorView.contentAttributes.of({ 'aria-label': `${tab.path}, read only`, 'aria-readonly': 'true' }),
          ...(data.range ? rangeParts(tab, data, doc, cmod, kitted) : [])];
      const start = openWith(tab, data.content);
      tab.hold = null; tab.editable = editable;
      tab.saved = data.content;
      tab.cm = cmod.EditorState.create({ doc: start.doc, ...(start.selection ? { selection: start.selection } : {}), extensions: [cmod.basicSetup, ...numbered, language, ...mode, kitted.field, ...(cmod.gutter ? kitted.signs : []), kitted.theme, kitted.highlight, ...working.extensions(cmod)] });
      // Editable: no marks until Show changes asks for the uncommitted ones. Read only: this chat's own, as before.
      if (!editable && !data.range && !tab.away) tab.cm = tab.cm.update({ effects: kitted.setMarks.of(marksFor(cmod, doc, data)) }).state;
    }
    const typing = working.holdFocus();
    if (!view) view = cmod.EditorView.findFromDOM?.(cmHost) || new cmod.EditorView({ parent: cmHost, state: tab.cm });
    else if (view.state !== tab.cm) view.setState(tab.cm);
    onScreen = tab.key;
    view.scrollDOM.scrollTop = tab.scroll || 0;
    paintStatus(tab, data);
    paintFileActions(tab);
    if (editable && state.showChanges.has(tab.key)) markChanges(tab);
    working.shown(tab, data);
    typing();
  }

  // -- editing (workspace_repo_actions) --------------------------------------------------------------------------------
  const inRepo = tab => state.repoActions && !tab.away && !!state.repo?.files?.some(file => file.path === tab.path && file.status !== 'D');
  function paintFileActions(tab) {
    const can = !!tab && state.mode === 'code' && inRepo(tab), on = !!tab && state.showChanges.has(tab.key);
    changesToggle.hidden = !can; discardFile.hidden = !can || !on;
    changesToggle.textContent = on ? 'Hide changes' : 'Show changes';
    changesToggle.setAttribute('aria-pressed', String(on));
  }
  changesToggle.onclick = () => {
    const tab = state.tabs.find(item => item.key === state.active);
    if (!tab) return;
    if (state.showChanges.has(tab.key)) { state.showChanges.delete(tab.key); unmark(tab); } else { state.showChanges.add(tab.key); markChanges(tab); }
    paintFileActions(tab);
  };
  let markTicket = 0;
  async function markChanges(tab) {
    const ticket = ++markTicket, entry = state.files.get(tab.key);
    const found = await read(`/repo/diff?${new URLSearchParams({ path: tab.path, root: tab.root })}`).catch(() => null);
    if (found?.folder && tab.folder && found.folder !== tab.folder) { if (!disposed) current.refresh(); return; }   // another folder's lines
    if (disposed || ticket !== markTicket || !found || !entry?.cmod || !view || state.active !== tab.key || !state.showChanges.has(tab.key)) return;
    const { setMarks } = viewerKit(entry.cmod);
    view.dispatch({ effects: setMarks.of(marksFor(entry.cmod, view.state.doc, repoMarks(found.lines))) });
    tab.cm = view.state;
  }
  function unmark(tab) {
    const entry = state.files.get(tab.key);
    if (!entry?.cmod || !view || state.active !== tab.key) return;
    view.dispatch({ effects: viewerKit(entry.cmod).setMarks.of(entry.cmod.Decoration.none) });
    tab.cm = view.state;
  }
  async function saveTab(tab) {
    const entry = state.files.get(tab.key), typed = () => (onScreen === tab.key && view ? view.state.doc.toString() : tab.cm ? tab.cm.doc.toString() : tab.hold?.text);
    if (!tab.dirty || tab.away || !entry?.data || tab.saving) return;
    const text = typed();
    if (text == null) return;
    tab.saving = true;
    let saved;
    try { saved = await api(`${base}/file?${new URLSearchParams({ root: tab.root })}`, { method: 'PUT', body: JSON.stringify({ path: tab.path, text, base: entry.data.base, folder: entry.data.folder || tab.folder || undefined }) }); }
    catch { if (!disposed) current.refresh(); return; }  // api() shows the reason (changed on disk since it was read, another folder, too large, not text)
    finally { tab.saving = false; }
    if (disposed) return;
    entry.data = { ...entry.data, content: text, base: saved.base, size: saved.size };
    tab.saved = text;
    tab.dirty = typed() !== text;
    paintTabs();
    if (state.active === tab.key) paintStatus(tab, entry.data);
    await loadRepo();
    if (!disposed && state.showChanges.has(tab.key)) markChanges(tab);
    if (!disposed && state.active === tab.key) paintFileActions(tab);
  }
  // Discard one file asks first, in the same card as Discard all.
  discardFile.onclick = () => {
    const tab = state.tabs.find(item => item.key === state.active);
    if (!tab) return;
    const { root, folder } = tab;
    askFirst({ title: `Discard changes to ${tab.name}?`, text: 'It goes back to the last commit. This cannot be undone.', action: 'Discard',
      run: async () => {
        await api(`${base}/repo/discard?${new URLSearchParams({ root })}`, { method: 'POST', body: JSON.stringify({ path: tab.path, folder: folder || undefined }) });
        tab.dirty = false; tab.cm = null; tab.hold = null; state.showChanges.delete(tab.key); state.files.delete(tab.key);
        toast(`${tab.name} back to the last commit`, 'success');
        await loadRepo(); if (!disposed) { paintTabs(); current.refresh(); render(); }
      } });
  };

  function paintStatus(tab, data, now = null) {
    if (tab.away) {
      status.replaceChildren(el('span', { class: 'cw-foot-path', text: `${tab.folder} · ${tab.path}`, title: tab.folder }),
        el('span', { class: 'cw-foot-saved is-unsaved', text: 'Not saved · from another folder', title: 'Typed in a folder this chat no longer shows. Copy it from here.' }));
      return;
    }
    if (state.repoActions && !data.binary && !data.too_large) {
      const cmState = now || (state.active === tab.key && view ? view.state : tab.cm);
      const head = cmState?.selection.main.head ?? 0, line = cmState ? cmState.doc.lineAt(head) : null;
      status.replaceChildren(el('span', { class: 'cw-foot-path', text: tab.path.split('/').join(' / ') }),
        el('span', { class: `cw-foot-saved${tab.dirty ? ' is-unsaved' : ''}`, text: tab.dirty ? 'Unsaved · Ctrl+S' : 'Saved' }),
        el('span', { class: 'cw-status-end', text: `${line ? `Ln ${line.number}, Col ${head - line.from + 1} · ` : ''}${LABELS[data.language] || 'Text'}` }));
      working.foot();
      return;
    }
    if (data.range) {
      const { start, end, more, total } = data.range, count = n => n.toLocaleString();
      const lines = `${start === end ? `Line ${count(start)}` : `Lines ${count(start)}\u2013${count(end)}`}${total ? ` of ${count(total)}` : ''}`;
      // The last line was too long to show whole: the foot line says so only while the cursor is on it.
      const cmState = now || (state.active === tab.key && view ? view.state : tab.cm);
      const onCut = data.cut && cmState && cmState.doc.lineAt(cmState.selection.main.head).number === cmState.doc.lines;
      const span = Math.max(1, end - start + 1);
      status.replaceChildren(el('span', { text: `Read only \u00b7 ${lines}` }),
        ...(onCut ? [el('span', { class: 'cw-legend', text: `Line ${count(end)} is too long to show whole` })] : []),
        ...(start > 1 ? [el('button', { type: 'button', class: 'cw-link', text: 'Earlier lines', onclick: () => moveRange(tab, start - Math.max(span, 2000)) })] : []),
        ...(follows(data.range) ? [el('button', { type: 'button', class: 'cw-link', text: 'Next lines', onclick: () => moveRange(tab, end + 1) })] : []),
        el('span', { class: 'cw-status-end', text: `${LABELS[data.language] || 'Text'} · UTF-8 · ${sizeLabel(data.size)}` }));
      return;
    }
    const legend = (data.added_lines?.length || data.removed_lines?.length)
      ? el('span', { class: 'cw-legend', text: '+ added in this chat · \u2212 removed' }) : null;
    const kind = kindOf(tab.path);
    const preview = kind === 'code' ? null : el('button', { type: 'button', class: 'cw-link', text: kind === 'doc' ? 'Show as a page' : 'Show the page',
      onclick: () => goto({ path: tab.path }) });
    status.replaceChildren(el('span', { text: 'Read only' }), ...(legend ? [legend] : []), ...(preview ? [preview] : []),
      el('span', { class: 'cw-status-end', text: `${LABELS[data.language] || 'Text'} · UTF-8 · ${sizeLabel(data.size)}` }));
    working.foot();
  }

  // -- Changes: each file this chat changed, with its diff ----------------------------------------------------------------------
  function diffNode(row) {
    if (row.unavailable) return el('p', { class: 'cw-chg-note', text: row.unavailable });
    if (row.binary) return el('p', { class: 'cw-chg-note', text: 'A binary file. Its lines are not shown.' });
    if (row.too_large) return el('p', { class: 'cw-chg-note', text: 'Too large to show line by line.' });
    const lines = diffRows(row.patch);
    if (!lines.length) return el('p', { class: 'cw-chg-note', text: 'No line changes to show.' });
    const block = el('div', { class: 'cw-diff', role: 'group', 'aria-label': `Changes to ${row.path}` });
    const lineNode = line => {
      if (line.type === 'hunk') return el('div', { class: 'cw-diff-hunk', text: line.text });
      return (el('div', { class: `cw-diff-line is-${line.type}` }, [el('span', { class: 'cw-diff-no', 'aria-hidden': 'true', text: line.type === 'del' ? '' : String(line.line) }),
        // Text beside the colour: + added, − removed (a screen reader hears the word).
        el('span', { class: 'cw-diff-sign', text: line.type === 'add' ? '+' : line.type === 'del' ? '\u2212' : ' ',
          ...(line.type === 'add' || line.type === 'del' ? { title: line.type === 'add' ? 'Added' : 'Removed', 'aria-label': line.type === 'add' ? 'Added' : 'Removed' } : { 'aria-hidden': 'true' }) }),
        el('span', { class: 'cw-diff-text', text: line.text || ' ' })]));
    };
    if (desktopStateNow(sessionId).large_repos && worthWindowing(lines.length)) {
      // A long diff draws only the lines near the screen, 20 px each, with overscan (workspace_large_repos; virtualRows.js).
      block.classList.add('is-virtual');
      let drawn = '';
      const draw = () => {
        const w = windowOf({ count: lines.length, rowHeight: 20, scrollTop: block.scrollTop, viewHeight: block.clientHeight || 480 });
        if (`${w.start}|${w.end}` === drawn) return;
        drawn = `${w.start}|${w.end}`;
        block.replaceChildren(el('div', { class: 'cw-pad', 'aria-hidden': 'true', style: `height:${w.padTop}px` }), ...lines.slice(w.start, w.end).map(lineNode),
          el('div', { class: 'cw-pad', 'aria-hidden': 'true', style: `height:${w.padBottom}px` }));
      };
      let queued = 0;
      block.addEventListener('scroll', () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; draw(); }); });
      requestAnimationFrame(draw); draw();
    } else for (const line of lines) block.append(lineNode(line));
    if (row.patch_truncated) block.append(el('div', { class: 'cw-diff-hunk', text: 'The rest of this change is too long to show.' }));
    return block;
  }
  // -- Start app from Code or Changes (Integrated Plan §3; host feature workspace_launch_app, on by default) ------------
  // The repository's app is the chat's pinned folder's (root "folder"), the one the Website section runs. Start app there
  // presses the Website section's own Start with the command it found (chatWorkspacePreview.js startFound): the same
  // approval, bound to that exact command and folder (services/forge_apps.py), and the same "Waiting for your approval…",
  // running site or "Running in its own window". While the app runs the button reads Show app and only shows the section.
  // Off, or a phone away from the computer (the Website section shows a page there), there is no button.
  const offerLaunch = () => !!state.launch && state.rootId === 'folder' && !(matchMedia('(max-width: 768px)').matches && !onHost());
  let launchTicket = 0;
  async function loadLaunch() {
    const ticket = ++launchTicket;
    const status = await api(`${base}/app/status`, { cache: 'no-store', toast: false }).catch(() => null);
    if (disposed || ticket !== launchTicket) return;
    const before = JSON.stringify(state.launch);
    state.launch = status?.launch_app ? { running: !!status.running } : null;
    paintLaunch();
    if (state.mode === 'changes' && state.repo && JSON.stringify(state.launch) !== before) paintRepo();
  }
  const launchText = () => state.launch?.running ? 'Show app' : 'Start app';
  function paintLaunch() {
    launchCode.hidden = state.mode !== 'code' || !offerLaunch();
    launchCode.textContent = launchText();
  }
  const launchButton = cls => el('button', { type: 'button', class: cls, text: launchText(), onclick: launchApp });
  function launchApp() {
    const start = !state.launch?.running;
    state.webPage = false;
    setMode('website', { focus: true });
    if (start) preview.startFound();
  }
  launchCode.onclick = launchApp;

  // -- Changes in the repository (2.4.0 Workspace card; host feature workspace_repo_actions, on by default) ---------------
  // Every uncommitted change in the viewed repository, not only this chat's: "Not committed yet" and the totals, one line
  // per file (its letter, name, folder and line counts), Commit with a message (every listed file; no staging; never
  // pushes) and Discard all, which asks first. With the feature off, or a folder that is not a git repository, the route
  // answers 404 or repo: null and this chat's own changes show as before.
  let repoTicket = 0, otherRepo = '';
  async function loadRepo() {
    const ticket = ++repoTicket;
    let off = false, failed = false;
    const answer = await read(`/repo?${rootQuery()}`).catch(error => { off = /^404:/.test(error?.message || ''); failed = !off; return null; });
    if (disposed || ticket !== repoTicket) return;
    // Not read: the list, Commit and editing stay as they were; with nothing read before, Changes says so.
    state.repoFailed = failed && state.repo === undefined;
    if (failed) { if (state.repoFailed && state.mode === 'changes') paintChanges(); return; }
    // The changes of another folder than the one shown: the chat's folder has changed, so the card reads again (once for each).
    if (answer?.folder && state.rootPath && answer.folder !== state.rootPath && answer.folder !== otherRepo) { otherRepo = answer.folder; current.refresh(); return; }
    const could = state.repoActions;
    state.repoActions = !off && !!answer;
    state.repo = answer?.repo ? answer : null;
    newFile.hidden = !state.repoActions;
    tree.setRepo(state.repo?.files || []);
    paintHead();
    if (state.mode === 'changes') paintChanges();
    else if (state.mode === 'code' && state.repoActions && !could) render();   // a file already shown can be edited now
  }
  function paintRepo() {
    const data = state.repo, files = data.files || [], total = data.totals || {};
    const count = n => `${n} ${n === 1 ? 'file' : 'files'}`;
    const discardAll = files.length ? el('button', { type: 'button', class: 'cw-repo-discard-all', text: 'Discard all', onclick: askDiscardAll }) : null;
    const launch = offerLaunch() ? launchButton('cw-repo-launch') : null;
    const head = el('div', { class: 'cw-repo-head' }, [el('span', { text: 'Not committed yet' }),
      el('span', { class: 'cw-repo-sum' }, [files.length ? el('span', { text: `${count(total.files ?? files.length)} · +${total.added || 0} −${total.removed || 0}` }) : null, launch, discardAll].filter(Boolean))]);
    const rows = files.map(file => {
      const folder = dirName(file.path).split('/').filter(Boolean).join(' / ');
      const row = el('button', { type: 'button', role: 'listitem', class: 'cw-repo-file', 'data-path': file.path, title: file.path, disabled: file.status === 'D',
        onclick: () => { state.showChanges.add(tabKey(state.rootId, file.path)); goto({ path: file.path, view: 'code' }); } }, [
        el('span', { class: `cw-repo-tile is-${file.status}`, text: file.status, title: { M: 'Changed', A: 'Added', D: 'Deleted' }[file.status] || '' }),
        el('span', { class: 'cw-repo-names' }, [el('span', { class: 'cw-repo-name', text: baseName(file.path) }), folder ? el('span', { class: 'cw-repo-dir', text: folder }) : null].filter(Boolean)),
        el('span', { class: 'cw-repo-lines', text: file.added == null ? 'new' : `+${file.added} −${file.removed || 0}` })]);
      return row;
    });
    const list = el('div', { class: 'cw-repo-list', role: 'list', 'aria-label': 'Changes not committed yet' },
      rows.length ? rows : [el('p', { class: 'cw-message cw-repo-none', text: 'No changes since the last commit.' })]);
    if (data.truncated) list.append(el('p', { class: 'cw-chg-note', text: 'There are more changes than are shown here.' }));
    const message = el('input', { type: 'text', class: 'cw-repo-message', placeholder: 'Commit message', 'aria-label': 'Commit message', maxlength: '4000', value: state.commitDraft });
    const commit = el('button', { type: 'button', class: 'cw-repo-commit' }, [icon(COMMIT_ICON, 'cw-repo-commit-icon'), el('span', { text: 'Commit' })]);
    const at = place();
    const sync = () => { state.commitDraft = message.value; commit.disabled = !message.value.trim() || !files.length; };
    message.addEventListener('input', sync);
    message.addEventListener('keydown', event => { if (event.key === 'Enter' && !commit.disabled) { event.preventDefault(); commit.click(); } });
    commit.onclick = async () => {
      commit.disabled = true;
      let done;
      try { done = await api(`${base}/repo/commit?${at.query}`, { method: 'POST', body: JSON.stringify({ message: message.value.trim(), folder: at.folder }) }); }
      catch (error) { movedOn(error); sync(); return; }
      state.commitDraft = '';
      toast(`Committed ${count(done.files)} (${done.commit})`, 'success');
      loadRepo(); current.refresh();
    };
    sync();
    const foot = el('div', { class: 'cw-repo-commitbar' }, [message, commit]);
    const status = el('div', { class: 'cw-status-bar cw-repo-status' }, [el('span', { class: 'cw-repo-where', text: `${data.repo.name} · ${data.repo.branch}` }),
      files.length ? el('span', { text: 'Opens in Code' }) : null].filter(Boolean));
    // Nothing to commit (the "no changes" board): the line in the middle and the foot, no commit line.
    const held = document.activeElement, writing = held?.classList.contains('cw-repo-message') && changesView.contains(held) ? [held.selectionStart, held.selectionEnd] : null;
    changesView.replaceChildren(el('div', { class: `cw-repo${files.length ? '' : ' is-empty'}` }, files.length ? [head, list] : [list]), ...(files.length ? [foot] : []), status);
    if (writing && files.length) { message.focus({ preventScroll: true }); message.setSelectionRange(...writing); }   // a commit message being typed
  }
  // Discard all (and Discard one file) asks first, in a small card over the Workspace; Cancel has the focus.
  function askDiscardAll() {
    const n = state.repo?.files?.length || 0, at = place();
    askFirst({ title: 'Discard all changes?', text: `${n} ${n === 1 ? 'file goes' : 'files go'} back to the last commit. This cannot be undone.`, action: 'Discard all',
      back: () => changesView.querySelector('.cw-repo-discard-all'),
      run: async () => {
        const done = await api(`${base}/repo/discard-all?${at.query}`, { method: 'POST', body: JSON.stringify({ confirm: true, folder: at.folder }) });
        toast(`${done.discarded} ${done.discarded === 1 ? 'file' : 'files'} back to the last commit`, 'success');
        for (const tab of state.tabs) if (tab.root === at.root) { tab.dirty = false; tab.cm = null; tab.hold = null; }   // unsaved text of another folder stays
        for (const key of [...state.files.keys()]) if (!state.tabs.some(tab => tab.key === key && tab.dirty)) state.files.delete(key);
        state.showChanges.clear(); loadRepo(); current.refresh();
      } });
  }
  function askFirst({ title, text, action, run, back = () => null }) {
    const opener = document.activeElement;
    const cancel = el('button', { type: 'button', class: 'btn quiet', text: 'Cancel' });
    const go = el('button', { type: 'button', class: 'btn danger cw-repo-confirm', text: action });
    const card = el('div', { class: 'cw-repo-ask', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'cw-repo-ask-title', 'aria-describedby': 'cw-repo-ask-text' }, [
      el('h3', { id: 'cw-repo-ask-title', text: title }),
      el('p', { id: 'cw-repo-ask-text', text }),
      el('div', { class: 'cw-repo-ask-actions' }, [cancel, go])]);
    const veil = el('div', { class: 'cw-repo-veil' }, [card]);
    const close = () => { veil.remove(); (back() || (opener?.isConnected ? opener : null))?.focus(); };
    cancel.onclick = close;
    veil.addEventListener('pointerdown', event => { if (event.target === veil) close(); });
    veil.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Tab') { event.preventDefault(); (document.activeElement === cancel ? go : cancel).focus(); }
    });
    go.onclick = async () => {
      go.disabled = true;
      // Asked about a folder the chat no longer shows: the question goes, it is not asked again about the other folder.
      try { await run(); } catch (error) { if (movedOn(error)) close(); else go.disabled = false; return; }
      veil.remove();
    };
    // Over the whole card, header too (the Discard all board).
    state.veil = veil;
    (root.closest('.chat-side-panel') || root).append(veil);
    cancel.focus();
  }

  function paintChanges() {
    if (working.paintChanges()) return;
    paintChangesNow();
    working.afterChanges();
  }
  function paintChangesNow() {
    if (state.repo === undefined && state.repoFailed) { changesView.replaceChildren(el('p', { class: 'cw-message', text: 'The changes could not be read. They are read again after the next reply.' })); return; }
    if (state.repo === undefined) { changesView.replaceChildren(el('p', { class: 'cw-message', text: 'Loading…' })); loadRepo(); return; }
    if (state.repo) { paintRepo(); return; }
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
    paintDocList();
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
    docStatus.replaceChildren(el('span', { text: 'Read only' }), ...(tinted ? [el('span', { class: 'cw-legend', text: '+ added in this chat' })] : []),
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
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}"><style>${FRAME_SCROLLBARS}body{margin:24px;font-family:system-ui;color:#202124;background:white}</style>${css}${html}`;
    viewport.replaceChildren(el('div', { class: 'cw-site-frame' }, [frame]));
    viewport.dataset.path = file;
    webStatus.replaceChildren(el('span', { text: shown ? `A still preview: scripts and links are off; ${shown} of its own ${shown === 1 ? 'picture' : 'pictures'} shown` : 'A still preview: scripts and links are off' }), ...(state.note ? [el('span', { class: 'cw-legend', text: state.note })] : []),
      el('button', { type: 'button', class: 'cw-link cw-status-end', text: 'Show the source', onclick: () => openFile(file, 'code') }),
      el('button', { type: 'button', class: 'cw-link cw-run-site', text: 'Run the site', onclick: () => { state.webPage = false; preview.show({ rerun: true }); paintWeb(); } }));
  }

  // -- after a write: read what changed again ------------------------------------------------------------------------------
  async function refresh(revision) {
    if (initializing || state.gone) return;  // the initial load replays pending refreshes when ready
    if (!side.isShowing('workspace')) { pendingRefresh = true; refreshWorkspaceCount(sessionId); return; }   // stepped aside: read when it is back
    try {
      const [roots, changes] = await Promise.all([read('/roots'), read(changesRoute()).catch(error => error)]);
      if (disposed || revision !== refreshId) return;
      const list = roots.roots || [], here = list.find(item => item.id === state.rootId);
      const gone = !here && changes instanceof Error && list.length > 0;   // e.g. the chat was given a folder in place of the vault
      const others = settleTabs(list, { reopened: gone });
      if (gone || (here && (here.path || '') !== state.rootPath)) {   // the chat's folder is another one: the card starts again in it
        state.roots = list; otherRepo = '';
        // What was begun in the folder before is not carried into this one: its question, a file's name being typed.
        state.veil?.remove();
        if (treeHead.nextElementSibling?.classList.contains('cw-new-row')) treeHead.nextElementSibling.remove();
        working.foldersChanged();
        noteWorkspaceCount(sessionId, Number(roots.changed) || 0);
        paintTabs();
        await switchRoot((here || list[0]).id, { quiet: true });
        if (disposed) return;
        loadRepo(); render();
        return;
      }
      if (changes instanceof Error) throw changes;
      paintRoots(list);
      if (others) working.foldersChanged();
      const before = new Map((state.changes?.files || []).map(file => [file.path, file.last_changed]));
      state.changes = changes;
      noteWorkspaceCount(sessionId, Number(roots.changed) || 0); noteTotals(sessionId, changes.totals);
      paintHead();
      tree.setChanges(changes.files, changes.outside);
      tree.refresh();
      const shownNow = state.mode === 'code' ? state.tabs.find(tab => tab.key === state.active && !tab.away)?.path : state.mode === 'document' ? state.doc : state.mode === 'website' ? state.web : null;
      for (const key of [...state.files.keys()]) {
        const tab = state.tabs.find(item => item.key === key);
        if (tab?.dirty) continue;   // unsaved text is never dropped for a read: its save says when the file changed since
        if (tab && tab.path !== shownNow) { stash(); hold(tab); tab.cm = null; }
        if (key !== tabKey(state.rootId, shownNow)) state.files.delete(key);
      }
      if (state.mode === 'website' && state.web) {
        const moved = (changes.files || []).find(file => before.get(file.path) !== file.last_changed || file.live);
        state.note = moved ? `Reloaded after ${baseName(moved.path)} changed · ${timeLabel(Date.now())}` : state.note;
      }
      if (shownNow) load(tabKey(state.rootId, shownNow), shownNow); else render();
      if (state.repo !== undefined || state.repoFailed) loadRepo();
    } catch { /* the next write or completed turn retries */ }
  }

  // -- roots ------------------------------------------------------------------------------------------------------
  function changesRoute() { return `/changes?${new URLSearchParams({ root: state.rootId || '' })}`; }
  function rootLabel(item) { return item.kind === 'vault' ? 'Vault' : item.label; }
  function paintRoots(list) {
    state.roots = list;
    const shown = list.find(item => item.id === state.rootId) || list[0];
    const many = list.length > 1;
    rootPick.hidden = !shown;
    if (!shown) return;
    rootName.textContent = rootLabel(shown);
    rootButton.title = [shown.path, shown.branch && `Branch: ${shown.branch}`].filter(Boolean).join(' · ');
    rootButton.setAttribute('aria-label', `Repository: ${rootLabel(shown)}${shown.branch ? `, branch ${shown.branch}` : ''}. ${list.length === 1 ? 'One folder' : `${list.length} folders`}; switch`);
    const name = rootLabel(shown);
    handle.update({ title: many ? 'Workspace' : name, label: `Workspace for this chat: ${name}` });
    rootBranch.hidden = !shown.branch;
    if (shown.branch) { rootBranch.replaceChildren(el('span', { class: 'cw-branch-icon', 'aria-hidden': 'true' }), el('span', { class: 'cw-root-branch-name', text: shown.branch })); rootBranch.firstChild.innerHTML = BRANCH_ICON; }
  }
  // Show one root: its tree and its changes (the open tabs stay; each knows its root). `quiet` leaves the view to the caller (a card opening a file).
  async function switchRoot(id, { quiet = false } = {}) {
    const next = state.roots.find(item => item.id === id);
    if (!next || disposed) return;
    if (state.rootId !== id || state.rootPath !== (next.path || '')) {
      stash();
      state.rootId = next.id; state.rootPath = next.path || '';
      state.doc = null; state.web = null; state.webPage = false; state.openChanges = null; state.changes = null; state.repo = undefined; state.repoFailed = false;
    }
    paintRoots(state.roots);
    paintLaunch();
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
    // The pinned folder is gone (host feature workspace_reconnect): say so and offer Reconnect in place of the files.
    const states = await api(`${base}/desktop-states`, { cache: 'no-store', toast: false }).catch(() => null);
    const gone = states?.reconnect ? await api(`${base}/root-state`, { cache: 'no-store', toast: false }).catch(() => null) : null;
    if (disposed || pane !== current) return;
    // Away from the Kairos computer there is no Reconnect to offer: the roots read says so (below).
    const away = gone?.state === 'missing' && await read('/roots').then(() => false, refusedAway);
    if (disposed || pane !== current) return;
    if (gone?.state === 'missing' && !away) {
      initializing = false; state.gone = true; setMode('code'); showMessage(''); codeView.classList.add('is-gone');
      message.replaceChildren(reconnectCard({ base, name: gone.name, onDone: () => { closeChatWorkspace(); openChatWorkspace(sessionId); } }));
      return;
    }
    const roots = await read('/roots');
    if (disposed || pane !== current) return;
    const first = roots.roots[0];
    state.rootId = first.id; state.rootPath = first.path || '';
    paintRoots(roots.roots);
    loadLaunch();
    const changes = await read(changesRoute()).catch(() => null);
    if (disposed || pane !== current) return;
    state.changes = changes;
    noteWorkspaceCount(sessionId, Number(roots.changed) || changes?.files?.length || 0);
    if (changes?.totals) noteTotals(sessionId, changes.totals);
    paintHead();
    tree.setChanges(changes?.files || [], changes?.outside || []);
    await tree.setRoot({ label: rootLabel(first), start: first.start });
    loadRepo();  // learns whether the repository actions are on (Open a folder, Commit) and reads the changes
    if (disposed || pane !== current) return;
    initializing = false;
    const named = card || current.pendingCard || '';
    const namedView = current.pendingView || wantView;
    current.pendingCard = ''; current.pendingView = '';
    const saved = remembered.get(sessionId);
    let active = null;
    if (saved?.tabs?.length) {
      state.tabs = saved.tabs.map(({ entry, ...t }) => {
        const key = tabKey(t.root, t.path);
        if (entry?.data) state.files.set(key, entry);   // the version unsaved text was typed on
        return { ...t, key, name: baseName(t.path) };
      });
      state.showChanges = new Set(saved.showChanges); state.commitDraft = saved.commitDraft || '';
      state.active = saved.active;
      settleTabs(state.roots, { reopened: true });
      active = state.active; state.active = null;
      paintTabs();
    }
    if (saved?.working) working.restore(saved.working);
    ready = true;
    if (named || path) goto({ path, card: named, view: namedView });
    else if (wantView && wantView !== 'code') render();
    else if (!wantView && saved?.mode && saved.mode !== 'code') {
      // Back from the Session view: the view that was on, with what it showed.
      const same = state.roots.find(r => r.id === saved.rootId && (r.path || '') === (saved.rootPath || ''));
      if (same && same.id !== state.rootId) await switchRoot(same.id, { quiet: true });
      if (disposed) return;
      state.active = active;
      if (same) Object.assign(state, { doc: saved.doc, web: saved.web, webPage: saved.webPage, openChanges: saved.openChanges });
      paintTabs(); setMode(saved.mode);
    }
    else if (active) {
      // Reopened with its tabs: show the active file inside its folder, as a fresh open does.
      const tab = state.tabs.find(t => t.key === active);
      activate(active).then(() => { if (!disposed && !tab.away) tree.reveal(tab.path); });
    }
    else { const file = changes?.files?.find(item => item.status !== 'deleted')?.path; if (file) openFile(file); else show(null); }
    if (focus && side.isShowing('workspace') && root.contains(document.activeElement) === false && side.panel.root.contains(document.activeElement)) focusView();
  } catch (error) {
    if (disposed || pane !== current) return;
    initializing = false;
    setMode('code');
    if (refusedAway(error)) { state.gone = true; codeView.classList.add('is-gone'); showMessage(AWAY_NOTE); return; }
    showMessage(cleanError(error, 'Could not open the workspace'));
  } finally {
    initializing = false;
    if (!disposed && state.rootId && refreshId) current.refresh();
  }
}
