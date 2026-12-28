// The chat workspace tree's rules (static/js/chatWorkspaceTree.js): each change's note on its row, the common parent a vault chat
// opens at, status marks, tab opening and closing, and arrow keys. Run: node scripts/test_chat_workspace_tree.cjs
const assert = require('node:assert'); // loose deepEqual: the code runs in a vm realm, so its arrays have another prototype
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/js/chatWorkspaceTree.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/export /g, '');
const context = {};
vm.createContext(context);
vm.runInContext(source + '\nthis.api = { statusMark, baseName, dirName, joinPath, changedRows, commonParent, ancestors, tabKey, openTab, closeTab, nextIndex, createTree, splitWidth, docRows };\nthis.views = { kindOf, viewFor, pickFile, diffRows, blockIsNew };', context);
const { statusMark, baseName, dirName, joinPath, changedRows, commonParent, ancestors, tabKey, openTab, closeTab, nextIndex, createTree, splitWidth, docRows } = context.api;

// -- the Document view's list: changed documents first (being written, then newest), then the open document tabs --------
const listed = docRows([
  { path: 'docs/old.md', status: 'modified', last_changed: 100 },
  { path: 'src/App.jsx', status: 'modified', last_changed: 900 },
  { path: 'docs/new.md', status: 'added', last_changed: 300 },
  { path: 'docs/gone.md', status: 'deleted', last_changed: 500 },
  { path: 'live.markdown', status: 'modified', last_changed: 1, live: true },
], [{ root: 'folder', path: 'README.md' }, { root: 'folder', path: 'docs/new.md' }, { root: 'vault', path: 'elsewhere.md' }, { root: 'folder', path: 'site/index.html' }, null], 'folder');
assert.deepEqual(listed.map(row => [row.path, row.status]), [['live.markdown', 'modified'], ['docs/new.md', 'added'], ['docs/old.md', 'modified'], ['README.md', '']],
  'documents only: changed ones first, then open tabs of this folder; each once; no deleted file, no other folder\'s tab');
assert.deepEqual([listed[1].name, listed[1].dir, listed[0].live], ['new.md', 'docs', true]);
assert.deepEqual(docRows(undefined, undefined, 'folder'), []);

// -- a split's width (the Files tree's drag handle): inside its limits, the default when nothing usable is remembered ----
const TREE_SPLIT = { min: 140, max: 480, fallback: 208 };
assert.equal(splitWidth(null, TREE_SPLIT), 208, 'nothing remembered is the board\'s 208 px');
assert.equal(splitWidth('', TREE_SPLIT), 208);
assert.equal(splitWidth('wide', TREE_SPLIT), 208, 'a remembered value that is not a number is the default');
assert.equal(splitWidth('300', TREE_SPLIT), 300, 'a remembered width is read back');
assert.equal(splitWidth(255.6, TREE_SPLIT), 256, 'whole pixels');
assert.equal(splitWidth(20, TREE_SPLIT), 140, 'never under the minimum');
assert.equal(splitWidth(9000, TREE_SPLIT), 480, 'never over the maximum');
assert.equal(splitWidth(300, { ...TREE_SPLIT, max: 180 }), 180, 'a narrow card lowers the maximum');
assert.equal(splitWidth(null, { ...TREE_SPLIT, max: 180 }), 180, 'and the default follows it');

// -- status marks --------------------------------------------------------------------------------------------------
assert.deepEqual([statusMark('added').mark, statusMark('modified').mark, statusMark('deleted').mark], ['A', 'M', 'D']);
assert.equal(statusMark('modified', true).cls, 'is-live', 'a file being written shows the live mark whatever its status');
assert.equal(statusMark('modified', true).mark, '●');
assert.deepEqual(statusMark('nonsense'), { mark: '', label: '', cls: '' }, 'an unknown status draws nothing');
assert.ok(statusMark('added').label && statusMark('deleted').label, 'every mark has words for a screen reader');

// -- paths ---------------------------------------------------------------------------------------------------------
assert.equal(baseName('a/b/c.txt'), 'c.txt');
assert.equal(baseName('c.txt'), 'c.txt');
assert.equal(dirName('a/b/c.txt'), 'a/b');
assert.equal(dirName('c.txt'), '');
assert.equal(joinPath('', 'x'), 'x');
assert.equal(joinPath('a/b', 'x'), 'a/b/x');
assert.deepEqual(ancestors('a/b/c.txt'), ['a', 'a/b']);
assert.deepEqual(ancestors('c.txt'), []);

// -- the changed group ---------------------------------------------------------------------------------------------
const rows = changedRows([
  { path: 'db/schema.sql', status: 'modified', last_changed: 100, added: 5, removed: 0 },
  { path: 'src/App.jsx', status: 'added', last_changed: 300 },
  { path: 'src/Live.jsx', status: 'modified', last_changed: 50, live: true },
  { path: 'a.md', status: 'deleted', last_changed: 300 },
  { notAFile: true },
  null,
]);
assert.deepEqual(rows.map(r => r.path), ['src/Live.jsx', 'a.md', 'src/App.jsx', 'db/schema.sql'], 'the file being written first, then newest, ties by path');
assert.deepEqual([rows[0].name, rows[0].dir, rows[0].live, rows[3].added], ['Live.jsx', 'src', true, 5]);
assert.deepEqual(changedRows(undefined), []);
assert.deepEqual(changedRows([]), []);

context.document = { activeElement: null };
context.el = (tag, attrs = {}) => ({
  tag, attrs, children: [], dataset: { path: attrs['data-path'], group: attrs['data-group'] },
  classList: { contains: () => false, toggle() {} },
  append(...children) { this.children.push(...children); },
  replaceChildren() { this.children = []; },
  querySelectorAll(selector) { return this.children.filter(child => child.attrs.class === selector.slice(1)); },
  setAttribute(name, value) { this.attrs[name] = value; },
  getAttribute(name) { return this.attrs[name]; },
  contains: () => false,
  addEventListener() {},
});
// One tree (Chats spec, 2026-12-16): each changed file's note sits on its row where it is in the folder.
const files = ['overlap.txt', 'shell.txt', 'structured.txt'].map(name => ({ name, path: name, directory: false, changed: 'modified' }));
const treeCheck = (async () => {
  const tree = createTree({ load: async () => ({ entries: files, truncated: false }) });
  await tree.setRoot({ label: 'capstone', start: '' });
  tree.setChanges([
    { path: 'shell.txt', via_shell: true },
    { path: 'overlap.txt', uncertain: true },
    { path: 'structured.txt' },
  ]);
  const renderedLabels = Object.fromEntries(tree.element.querySelectorAll('.cw-row').map(row => [
    row.dataset.path, row.children.find(child => child.attrs.class === 'cw-attribution')?.attrs.text,
  ]));
  assert.deepEqual(renderedLabels, {
    'shell.txt': 'via shell',
    'overlap.txt': 'changed during this reply (not certain)',
    'structured.txt': undefined,
  });
})();

// -- where a vault chat's tree opens ------------------------------------------------------------------------------
assert.equal(commonParent(['12 - Northwind/Week 1/lesson.md', '12 - Northwind/Capstone/plan.md']), '12 - Northwind');
assert.equal(commonParent(['12 - Northwind/Week 1/lesson.md']), '12 - Northwind/Week 1');
assert.equal(commonParent(['a/x.md', 'b/y.md']), '', 'files in different folders open the vault at its top');
assert.equal(commonParent(['top.md', 'a/y.md']), '');
assert.equal(commonParent(['a/b/c/x.md', 'a/b/y.md']), 'a/b');
assert.equal(commonParent([]), '');

// -- tabs ----------------------------------------------------------------------------------------------------------
const tab = name => ({ key: tabKey('folder', name), path: name });
assert.equal(tabKey('folder', 'a/b.js'), 'folder:a/b.js');
let state = { tabs: [], active: null };
for (const name of ['a', 'b', 'c']) state = openTab(state.tabs, tab(name));
assert.deepEqual(state.tabs.map(t => t.path), ['a', 'b', 'c']);
assert.equal(state.active, 'folder:c');
state = openTab(state.tabs, tab('a'));
assert.deepEqual(state.tabs.map(t => t.path), ['a', 'b', 'c'], 'opening a file that is open selects it, it is not added twice');
assert.equal(state.active, 'folder:a');
// Closing the selected tab: its right neighbour, else its left; closing another tab keeps the selection.
let closed = closeTab(state.tabs, 'folder:b', 'folder:b');
assert.deepEqual([closed.tabs.map(t => t.path), closed.active], [['a', 'c'], 'folder:c']);
closed = closeTab(closed.tabs, closed.active, 'folder:c');
assert.deepEqual([closed.tabs.map(t => t.path), closed.active], [['a'], 'folder:a'], 'the last tab on the right: the left neighbour');
closed = closeTab(closed.tabs, closed.active, 'folder:a');
assert.deepEqual([closed.tabs, closed.active], [[], null], 'no tabs left, nothing selected');
closed = closeTab(state.tabs, 'folder:a', 'folder:c');
assert.deepEqual([closed.tabs.map(t => t.path), closed.active], [['a', 'b'], 'folder:a'], 'closing a background tab keeps the selection');
closed = closeTab(state.tabs, 'folder:a', 'folder:nope');
assert.equal(closed.tabs.length, 3, 'closing a tab that is not open changes nothing');

// -- arrow keys ----------------------------------------------------------------------------------------------------
assert.equal(nextIndex(5, 2, 'ArrowDown'), 3);
assert.equal(nextIndex(5, 4, 'ArrowDown'), 4, 'not wrapped at the end');
assert.equal(nextIndex(5, 0, 'ArrowUp'), 0, 'not wrapped at the start');
assert.equal(nextIndex(5, 2, 'Home'), 0);
assert.equal(nextIndex(5, 2, 'End'), 4);
assert.equal(nextIndex(5, -1, 'ArrowDown'), 0, 'nothing focused: the first row');
assert.equal(nextIndex(0, -1, 'ArrowDown'), -1, 'no rows');
assert.equal(nextIndex(5, 2, 'Tab'), 2, 'another key moves nothing');

// -- the views (2026-12-04) ----------------------------------------------------------------------------------------
const { kindOf, viewFor, pickFile, diffRows, blockIsNew } = context.views;
assert.deepEqual(['docs/a.MD', 'site/index.html', 'src/a.jsx', 'Makefile', 'x.htm'].map(kindOf), ['doc', 'web', 'code', 'code', 'web']);
assert.deepEqual(['a.md', 'a.html', 'a.py'].map(viewFor), ['document', 'website', 'code']);
assert.equal(pickFile([{ path: 'a.html', last_changed: 5 }, { path: 'site/index.html', last_changed: 1 }, { path: 'b.md', last_changed: 9 }], 'web'), 'site/index.html', 'an index page first');
assert.equal(pickFile([{ path: 'a.html', last_changed: 5, live: true }, { path: 'index.html', last_changed: 1 }], 'web'), 'a.html', 'the page being written first');
assert.equal(pickFile([{ path: 'a.md', last_changed: 1 }, { path: 'b.md', last_changed: 2 }, { path: 'c.md', last_changed: 3, status: 'deleted' }], 'doc'), 'b.md', 'the newest, never a deleted file');
assert.equal(pickFile([{ path: 'a.py' }], 'doc'), null);
assert.deepEqual(diffRows('--- a/x\n+++ b/x\n@@ -4,2 +4,3 @@ head\n keep\n-old\n+new\n+more\n\\ No newline at end of file\n'), [
  { type: 'hunk', text: '@@ -4,2 +4,3 @@ head' }, { type: 'same', text: 'keep', line: 4 }, { type: 'del', text: 'old', line: 5 },
  { type: 'add', text: 'new', line: 5 }, { type: 'add', text: 'more', line: 6 }]);
assert.deepEqual(diffRows(''), []);
assert.equal(blockIsNew(3, 5, [5, 9]), true);
assert.equal(blockIsNew(3, 5, [6]), false);
assert.equal(blockIsNew(3, 5, null), false);

async function workspaceRefresh() {
  const modules = ['chatWorkspaceKeep', 'chatWorkspacePane', 'chatPaneToolbar'].map(name =>
    fs.readFileSync(path.join(__dirname, `../static/js/${name}.js`), 'utf8')
      .replace(/^import .*;\r?\n/gm, '').replace(/export /g, ''));
  const listeners = new Map(), timers = new Map(), requests = [];
  let timer = 0, treeRefreshes = 0, changed = 0;
  // A stand-in element: it keeps its children and attributes, and answers every query with nothing.
  const el = (tag, attrs = {}, children = []) => {
    const node = {
      tag, children: [...children], dataset: {}, style: { setProperty() {} }, hidden: false, isConnected: true,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      append(...more) { node.children.push(...more); }, prepend() {}, before() {}, after() {},
      replaceChildren(...more) { node.children = [...more]; }, remove() {}, insertBefore() {},
      setAttribute() {}, removeAttribute() {}, getAttribute: () => null, toggleAttribute() {},
      addEventListener() {}, removeEventListener() {}, focus() {}, scrollIntoView() {}, contains: () => false,
      // Only a child found by its data-id is ever answered (the view buttons); every other query finds nothing.
      querySelector: selector => { const id = /^.data-id="(.+)".$/.exec(selector); return id ? node.children.find(child => child.dataset?.id === id[1]) || null : null; },
      querySelectorAll: () => [], getClientRects: () => [], closest: () => null,
    };
    for (const [key, value] of Object.entries(attrs || {})) if (key.startsWith('data-')) node.dataset[key.slice(5)] = value;
    return node;
  };
  // The chat's side panel (chatSidePanel.js), as far as the workspace view uses it.
  const shown = new Set();
  const side = { panel: { root: el() },
    register: id => ({ update() {}, remove() { shown.delete(id); } }),
    request(id) { shown.add(id); }, dismiss(id) { shown.delete(id); }, sync() {},
    isShowing: id => shown.has(id), steppedAside: () => false, view: () => [...shown][0] || null,
  };
  const document = {
    querySelector(selector) { return selector === '.chat-layout' ? el() : null; },
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    dispatchEvent(event) { for (const callback of listeners.get(event.type) || []) callback(event); },
  };
  class CustomEvent {
    constructor(type, { detail }) { Object.assign(this, { type, detail, defaultPrevented: false }); }
    preventDefault() { this.defaultPrevented = true; }
  }
  const sandbox = vm.createContext({
    document, CustomEvent, el, URLSearchParams, baseName, closeTab, openTab, tabKey, chatSidePanel: () => side,
    blockIsNew, diffRows, dirName, kindOf, pickFile, viewFor, splitWidth, paneStorageKey: base => base, docRows, nextIndex, docRowButton: row => el('button', { 'data-path': row.path }),
    setTimeout(callback) { timers.set(++timer, callback); return timer; },
    clearTimeout(id) { timers.delete(id); },
    window: {}, matchMedia: () => ({ matches: false }), ICONS: {},
    paneIsOpen: () => false, isBrowserOpen: () => false,
    // The one host answer (hostCheck.js, 9bb5d5c6): the test computer is the host, so the Website view is never the far-phone note.
    isOnHost: () => true, refusedAway: () => false,
    mountChatPane: () => ({ dispose() {} }),
    // The website view (chatWorkspacePreview.js, wave 4 W5), as far as the pane uses it.
    createWebsitePreview: () => ({ node: el(), show() {}, hide() {}, dispose() {} }),
    // The Terminal section (chatWorkspaceTerminal.js), as far as the pane uses it: this chat has none.
    TERMINAL_ICON: '', createWorkspaceTerminal: () => ({ node: el(), show() {}, hide() {}, refresh() {}, focus: () => false, dispose() {} }),
    panelHead: () => ({ head: el(), setSub() {} }),
    // Kairos working on files (chatWorkingFiles.js), as far as the pane uses it: every screen off, so the pane is as it was.
    attachWorkingFiles: () => ({ paintChanges: () => false, afterChanges() {}, tabMark: () => null, extensions: () => [], shown() {}, foot() {}, hidden() {}, keep: () => null, restore() {}, holdFocus: () => () => {}, dispose() {} }),
    // The Workspace filling the window (chatWorkspaceFill.js): off, so Fill the window is as it was.
    attachFillWindow: () => ({ head: [el(), el()], filled() {}, full: () => false, dispose() {} }),
    createTree: () => ({ element: el(), select() {}, reveal() {}, focus() {}, setRoot() {}, setRepo() {},
      dispose() {}, refresh() { treeRefreshes++; }, setChanges() {} }),
    forgeVendor: async () => null,
    api: async (url, options) => {
      if (!url.includes('/workspace/')) return [];
      requests.push([url, options.cache]);
      if (url.endsWith('/roots')) return { roots: [{ id: 'folder', kind: 'folder', path: 'C:/work' }, { id: 'p0123456789ab', kind: 'folder', label: 'deliverables', path: 'C:/repo' }], changed };
      if (url.includes('/changes?')) return { files: [], outside: [] };
      if (url.includes('/locate?')) return { root: 'p0123456789ab', path: 'notes/plan.md' };
      return { name: 'Test', binary: true, size: 1 };
    },
  });
  vm.runInContext(modules.join('\n') + '\nthis.getPane = () => pane; this.getCount = workspaceChangedCount; this.SPLITS = SPLITS;', sandbox);
  const dispose = sandbox.mountChatPaneToolbar({
    header: el(), host: el(), getSessionId: () => 'mine', getComputer: () => null, menu: el(),
    backgroundTasks: { getState: () => ({ available: false }) },
  });
  // A file written in this chat never opens the workspace by itself (2026-12-04): it only refreshes the count.
  document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 'mine', finished: false } }));
  for (const callback of [...timers.values()]) await callback();
  timers.clear();
  assert.equal(sandbox.getPane(), null, 'no automatic open');
  assert.equal(shown.size, 0);
  await sandbox.openChatWorkspace('mine', { path: 'first.txt' });
  sandbox.getPane().openFile('selected.txt');
  await Promise.resolve();
  for (const finished of [false, true]) {
    requests.length = 0;
    changed++;
    document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 'other', finished } }));
    assert.equal(timers.size, 0, 'other chats do not refresh this pane');
    document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 'mine', finished } }));
    const pending = [...timers.values()];
    timers.clear();
    await Promise.all(pending.map(callback => callback()));
    assert.equal(sandbox.getPane().state.active, 'folder:selected.txt');
    assert.deepEqual(sandbox.getPane().state.tabs.map(tab => tab.path), ['first.txt', 'selected.txt']);
    assert.ok(requests.some(([url]) => url.includes('/changes?root=folder')));
    assert.ok(requests.some(([url]) => url.includes('/file?path=selected.txt')));
    assert.ok(requests.every(([, cache]) => cache === 'no-store'));
    assert.equal(sandbox.getCount('mine'), changed);
  }
  assert.equal(treeRefreshes, 2);
  // A file card: the workspace takes it (never Chat files), finds its root on the server and opens it there.
  const card = new CustomEvent('kairos:open-workspace-file', { detail: { sessionId: 'mine', path: 'C:\\repo\\notes\\plan.md' }, cancelable: true });
  document.dispatchEvent(card);
  assert.equal(card.defaultPrevented, true, 'the workspace takes a file card');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.ok(requests.some(([url]) => url.includes('/locate?path=C%3A%5Crepo%5Cnotes%5Cplan.md')));
  assert.equal(sandbox.getPane().state.rootId, 'p0123456789ab', 'switched to the root the file is in');
  assert.equal(sandbox.getPane().state.doc, 'notes/plan.md', 'a Markdown file opens as a page');
  assert.ok(requests.some(([url]) => url.includes('/changes?root=p0123456789ab')));
  // Browser-style tabs: every open file is a tab in one strip, each knowing its folder; they come back with the workspace.
  const open = () => sandbox.getPane().state.tabs.map(tab => [tab.root, tab.path, tab.view]);
  assert.deepEqual(open(), [['folder', 'first.txt', 'code'], ['folder', 'selected.txt', 'code'], ['p0123456789ab', 'notes/plan.md', 'document']]);
  sandbox.closeChatWorkspace();
  await sandbox.openChatWorkspace('mine');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.deepEqual(open(), [['folder', 'first.txt', 'code'], ['folder', 'selected.txt', 'code'], ['p0123456789ab', 'notes/plan.md', 'document']], 'tabs kept per chat');
  assert.equal(sandbox.getPane().state.active, 'p0123456789ab:notes/plan.md');
  // Each split inside the card has its own remembered width, the board's default and limits that leave the other side room.
  const splits = sandbox.SPLITS;
  assert.deepEqual(Object.keys(splits), ['tree', 'docs'], 'the Files tree and the Documents list each have their own');
  assert.deepEqual([splits.docs.key, splits.docs.fallback, splits.docs.min, splits.docs.max, splits.docs.rest], ['kairos:workspace-split:docs', 208, 140, 480, 240]);
  assert.deepEqual([splits.tree.key, splits.tree.fallback, splits.tree.min, splits.tree.max, splits.tree.rest], ['kairos:workspace-split:tree', 208, 140, 480, 240]);
  sandbox.closeChatWorkspace();
  dispose();
}

workspaceRefresh().then(() => console.log('PASS: chat workspace tree and refresh rules'))
  .catch(error => { console.error(error); process.exitCode = 1; });
treeCheck.catch(error => { console.error(error); process.exit(1); });
