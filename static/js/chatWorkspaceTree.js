import { el } from './api.js';

// The workspace pane's file tree (chat workspace, 2026-12-03). The first half is pure (tested by
// scripts/test_chat_workspace_tree.cjs): grouping, the common parent, status marks, tab and arrow-key rules.
// The second half draws the tree: "Changed in this chat" first, then the folder, one level read at a time.

const STATUS = {
  added: { mark: 'A', label: 'Added in this chat', cls: 'is-added' },
  modified: { mark: 'M', label: 'Changed in this chat', cls: 'is-modified' },
  deleted: { mark: 'D', label: 'Deleted in this chat', cls: 'is-deleted' },
};
export function statusMark(status, live = false) {
  if (live) return { mark: '●', label: 'Being written now', cls: 'is-live' };
  return STATUS[status] || { mark: '', label: '', cls: '' };
}

export const baseName = path => String(path || '').split('/').pop();
export const dirName = path => String(path || '').split('/').slice(0, -1).join('/');
export const joinPath = (folder, name) => folder ? `${folder}/${name}` : name;

// The files this chat changed, as the tree's first group: the one being written first, then newest.
export function changedRows(files) {
  return (Array.isArray(files) ? files : []).filter(file => file && typeof file.path === 'string').map(file => ({
    path: file.path, name: baseName(file.path), dir: dirName(file.path), status: file.status || 'modified',
    live: !!file.live, added: file.added ?? null, removed: file.removed ?? null, last: file.last_changed ?? 0,
    viaShell: !!file.via_shell, uncertain: !!file.uncertain,
  })).sort((a, b) => (b.live - a.live) || (b.last - a.last) || a.path.localeCompare(b.path));
}

// The folder a vault chat's tree opens at: the deepest folder holding every changed file ('' for the top).
export function commonParent(paths) {
  const lists = (paths || []).map(path => String(path).split('/').slice(0, -1));
  if (!lists.length) return '';
  const first = lists[0];
  let length = first.length;
  for (const list of lists) {
    let at = 0;
    while (at < length && at < list.length && list[at] === first[at]) at++;
    length = at;
  }
  return first.slice(0, length).join('/');
}

// The folders from the top of the tree down to a file, so a file opened from the changed list can be shown in the folder.
export function ancestors(path) {
  const parts = String(path || '').split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

export const tabKey = (root, path) => `${root || 'root'}:${path}`;

// Tabs: opening a file already open just selects it; closing the selected tab selects its right neighbour, else its left.
export function openTab(tabs, tab) {
  const found = tabs.find(item => item.key === tab.key);
  return { tabs: found ? tabs : [...tabs, tab], active: tab.key };
}
export function closeTab(tabs, active, key) {
  const index = tabs.findIndex(item => item.key === key);
  if (index < 0) return { tabs, active };
  const rest = tabs.filter(item => item.key !== key);
  if (active !== key) return { tabs: rest, active };
  const next = rest[index] || rest[index - 1] || null;
  return { tabs: rest, active: next ? next.key : null };
}

// Arrow keys in a list of count rows: the index to move to (rows are not wrapped).
export function nextIndex(count, index, key) {
  if (!count) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return Math.min(count - 1, index < 0 ? 0 : index + 1);
  if (key === 'ArrowUp') return Math.max(0, index < 0 ? 0 : index - 1);
  return index;
}

// -- the workspace's views (2026-12-04) ------------------------------------------------------------------------------------
// What a file opens as: a Markdown file is a document, an HTML file a web page, everything else code.
export function kindOf(path) {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(baseName(path)) || [])[1]?.toLowerCase() || '';
  return ['md', 'markdown', 'mdx'].includes(ext) ? 'doc' : ['html', 'htm'].includes(ext) ? 'web' : 'code';
}
export const viewFor = path => ({ doc: 'document', web: 'website', code: 'code' })[kindOf(path)];

// The file a Document or Website view shows when none was picked: the one being written, else the newest change of
// that kind (an index page first for a website). Null when this chat has changed none.
export function pickFile(files, kind) {
  const rows = changedRows(files).filter(row => row.status !== 'deleted' && kindOf(row.path) === kind);
  if (kind === 'web' && !rows[0]?.live) rows.sort((a, b) => (/^index\.html?$/i.test(b.name) - /^index\.html?$/i.test(a.name)));
  return rows[0]?.path || null;
}

// A unified diff as rows for the Changes view: hunk headers, kept, added and removed lines with their line numbers.
export function diffRows(patch) {
  const rows = [];
  let before = 0, after = 0;
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('\\') || (!line && !rows.length)) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]); rows.push({ type: 'hunk', text: line }); continue; }
    if (!rows.length) continue;
    if (line.startsWith('+')) rows.push({ type: 'add', text: line.slice(1), line: after++ });
    else if (line.startsWith('-')) rows.push({ type: 'del', text: line.slice(1), line: before++ });
    else { rows.push({ type: 'same', text: line.slice(1), line: after++ }); before++; }
  }
  while (rows.length && rows[rows.length - 1].type === 'same' && !rows[rows.length - 1].text) rows.pop();
  return rows;
}

// A path as a reply's file card names it, as a path inside the workspace folder: the card may give the whole path on
// this computer or one from the folder. Null when it lies outside the folder.
export function cardPath(path, rootPath = '') {
  const clean = value => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
  let file = clean(path).replace(/^\.\//, '');
  const root = clean(rootPath);
  const absolute = /^([A-Za-z]:)?\//.test(file);
  if (absolute) {
    if (!root || !file.toLowerCase().startsWith(root.toLowerCase() + '/')) return null;
    file = file.slice(root.length + 1);
  }
  if (!file || file.split('/').some(part => part === '..' || part === '')) return null;
  return file;
}

// Whether the workspace opens by itself when this chat writes a file: once per chat, on a desktop window with room,
// never over another side pane, never after the person closed it, and never while it is already there.
export function shouldAutoOpen({ width, phone, opened, dismissed, paneOpen, showing }) {
  return !phone && width >= 1101 && !opened && !dismissed && !paneOpen && !showing;
}

// The Markdown blocks (each `start-end` lines) that hold a line this chat added.
export const blockIsNew = (start, end, added) => (added || []).some(line => line >= start && line <= end);

const FOLDER_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const CARET = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

// The tree. `load(path)` returns {entries}; `onOpen(path)` opens a file. Everything is a button in one roving-tabindex tree.
export function createTree({ load, onOpen }) {
  const element = el('div', { class: 'cw-tree', role: 'tree', 'aria-label': 'Files' });
  const state = { changed: [], outside: [], rootLabel: 'Folder', start: '', open: new Set(), cache: new Map(), selected: null, errors: new Map() };
  let token = 0;

  const rowButton = ({ path, name, directory, depth, mark, expanded, group, hint, attribution }) => {
    const button = el('button', { type: 'button', class: `cw-row${directory ? ' is-folder' : ''}`, role: 'treeitem', tabindex: '-1',
      'data-path': path, 'data-group': group, 'aria-level': String(depth + 1), style: `--cw-depth:${depth}`,
      'aria-selected': 'false', title: hint || path });
    if (directory) {
      button.setAttribute('aria-expanded', String(!!expanded));
      const caret = el('span', { class: 'cw-caret', 'aria-hidden': 'true' }); caret.innerHTML = CARET;
      const icon = el('span', { class: 'cw-icon', 'aria-hidden': 'true' }); icon.innerHTML = FOLDER_ICON;
      button.append(caret, icon);
    }
    button.append(el('span', { class: 'cw-name', text: name }));
    if (attribution) button.append(el('span', { class: 'cw-attribution', text: attribution }));
    if (mark?.mark) button.append(el('span', { class: `cw-status ${mark.cls}`, text: mark.mark, title: mark.label, 'aria-label': mark.label }));
    return button;
  };

  function label(text) { return el('div', { class: 'cw-label', role: 'presentation', text }); }

  function paintFolder(into, folder, depth) {
    const list = state.cache.get(folder);
    if (state.errors.has(folder)) { into.append(el('div', { class: 'cw-note', role: 'presentation', style: `--cw-depth:${depth}`, text: state.errors.get(folder) })); return; }
    if (!list) { into.append(el('div', { class: 'cw-note', role: 'presentation', style: `--cw-depth:${depth}`, text: 'Loading…' })); return; }
    if (!list.entries.length) { into.append(el('div', { class: 'cw-note', role: 'presentation', style: `--cw-depth:${depth}`, text: 'Empty folder' })); return; }
    for (const entry of list.entries) {
      const expanded = entry.directory && state.open.has(entry.path);
      into.append(rowButton({ path: entry.path, name: entry.name, directory: entry.directory, depth, group: 'folder', expanded,
        mark: entry.changed ? statusMark(entry.changed) : null }));
      if (expanded) paintFolder(into, entry.path, depth + 1);
    }
    if (list.truncated) into.append(el('div', { class: 'cw-note', role: 'presentation', style: `--cw-depth:${depth}`, text: 'More files than are shown' }));
  }

  function paint() {
    const focused = element.contains(document.activeElement) ? document.activeElement.dataset.path + '|' + document.activeElement.dataset.group : null;
    const scroll = element.scrollTop;
    element.replaceChildren();
    const rows = changedRows(state.changed);
    if (rows.length) {
      element.append(label('Changed in this chat'));
      for (const row of rows) {
        const attribution = row.uncertain ? 'changed during this reply (not certain)' : row.viaShell ? 'via shell' : '';
        const mark = { ...statusMark(row.status, row.live) };
        if (row.uncertain && !row.live) mark.label = mark.label.replace(' in this chat', '');
        element.append(rowButton({ path: row.path, name: row.name, directory: false, depth: 0, group: 'changed', hint: row.path,
          attribution, mark }));
      }
    }
    if (state.outside.length) {
      element.append(label('Outside this folder'));
      for (const item of state.outside) element.append(el('div', { class: 'cw-outside', role: 'presentation', title: item.name, text: item.name.split(/[\\/]/).pop() }));
      element.append(el('div', { class: 'cw-note', role: 'presentation', text: 'Written by a command outside this chat’s folder. Not opened here.' }));
    }
    element.append(label(state.start ? `${state.rootLabel} · ${state.start}` : state.rootLabel));
    paintFolder(element, state.start, 0);
    for (const row of element.querySelectorAll('.cw-row')) {
      const on = row.dataset.path === state.selected && !row.classList.contains('is-folder');
      row.setAttribute('aria-selected', String(on)); row.classList.toggle('on', on);
    }
    const all = rowsInOrder();
    const keep = focused && all.find(row => row.dataset.path + '|' + row.dataset.group === focused);
    const current = keep || all.find(row => row.getAttribute('aria-selected') === 'true') || all[0];
    all.forEach(row => { row.tabIndex = row === current ? 0 : -1; });
    if (keep) keep.focus({ preventScroll: true });
    element.scrollTop = scroll;
  }

  const rowsInOrder = () => [...element.querySelectorAll('.cw-row')];

  async function expand(path) {
    state.open.add(path);
    if (!state.cache.has(path)) await read(path); else paint();
  }
  async function read(path) {
    const mine = token;
    paint();
    try {
      const list = await load(path);
      if (mine !== token) return;
      state.cache.set(path, list); state.errors.delete(path);
    } catch (error) {
      if (mine !== token) return;
      state.errors.set(path, String(error.message || 'Could not read this folder').replace(/^\d+: /, ''));
    }
    paint();
  }

  element.addEventListener('click', event => {
    const row = event.target.closest('.cw-row');
    if (!row) return;
    row.focus();
    if (row.classList.contains('is-folder')) { toggle(row.dataset.path); return; }
    onOpen(row.dataset.path);
  });
  const toggle = path => { if (state.open.has(path)) { state.open.delete(path); paint(); } else expand(path); };
  element.addEventListener('keydown', event => {
    const row = event.target.closest?.('.cw-row');
    if (!row || event.ctrlKey || event.metaKey || event.altKey) return;
    const all = rowsInOrder(), index = all.indexOf(row);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = all[nextIndex(all.length, index, event.key)];
      if (next) { all.forEach(r => { r.tabIndex = r === next ? 0 : -1; }); next.focus(); }
    } else if (event.key === 'ArrowRight' && row.classList.contains('is-folder')) {
      event.preventDefault();
      if (!state.open.has(row.dataset.path)) expand(row.dataset.path);
      else { const next = all[index + 1]; if (next) { next.tabIndex = 0; row.tabIndex = -1; next.focus(); } }
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.classList.contains('is-folder') && state.open.has(row.dataset.path)) toggle(row.dataset.path);
      else {
        const parent = row.dataset.group === 'folder' ? all.find(r => r.dataset.group === 'folder' && r.classList.contains('is-folder') && r.dataset.path === dirName(row.dataset.path)) : null;
        if (parent) { parent.tabIndex = 0; row.tabIndex = -1; parent.focus(); }
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (row.classList.contains('is-folder')) toggle(row.dataset.path); else onOpen(row.dataset.path);
    }
  });

  return {
    element,
    // The roots answer: its label and where the tree opens.
    async setRoot({ label: text, start }) {
      state.rootLabel = text || 'Folder';
      if (state.start !== (start || '')) { state.start = start || ''; state.open.clear(); state.cache.clear(); state.errors.clear(); token++; }
      await read(state.start);
    },
    setChanges(files, outside) { state.changed = files || []; state.outside = outside || []; paint(); },
    // Re-read the folders that are open (after a write).
    async refresh() {
      const mine = ++token;
      const folders = [state.start, ...state.open];
      const results = await Promise.all(folders.map(path => load(path).then(list => [path, list], () => [path, null])));
      if (mine !== token) return;
      for (const [path, list] of results) if (list) state.cache.set(path, list);
      paint();
    },
    // Show the file in the folder: open every folder above it, then mark the row.
    async reveal(path) {
      state.selected = path;
      // Only folders below where the tree opens can be shown; the start folder itself is always listed.
      const inside = ancestors(path).filter(folder => folder !== state.start && (!state.start || folder.startsWith(state.start + '/')));
      for (const folder of inside) {
        state.open.add(folder);
        if (!state.cache.has(folder)) { try { state.cache.set(folder, await load(folder)); } catch { state.errors.set(folder, 'Could not read this folder'); } }
      }
      paint();
    },
    select(path) { state.selected = path; paint(); },
    focus() { (rowsInOrder().find(row => row.tabIndex === 0) || rowsInOrder()[0])?.focus(); },
    dispose() { token++; element.remove(); },
  };
}
