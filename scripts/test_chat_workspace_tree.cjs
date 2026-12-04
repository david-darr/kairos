// The chat workspace tree's rules (static/js/chatWorkspaceTree.js): the changed group, the common parent a vault chat
// opens at, status marks, tab opening and closing, and arrow keys. Run: node scripts/test_chat_workspace_tree.cjs
const assert = require('node:assert'); // loose deepEqual: the code runs in a vm realm, so its arrays have another prototype
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/js/chatWorkspaceTree.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/export /g, '');
const context = {};
vm.createContext(context);
vm.runInContext(source + '\nthis.api = { statusMark, baseName, dirName, joinPath, changedRows, commonParent, ancestors, tabKey, openTab, closeTab, nextIndex, createTree };', context);
const { statusMark, baseName, dirName, joinPath, changedRows, commonParent, ancestors, tabKey, openTab, closeTab, nextIndex, createTree } = context.api;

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
const tree = createTree({});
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

// -- where a vault chat's tree opens ------------------------------------------------------------------------------
assert.equal(commonParent(['12 - Fedstack/Week 1/lesson.md', '12 - Fedstack/Capstone/plan.md']), '12 - Fedstack');
assert.equal(commonParent(['12 - Fedstack/Week 1/lesson.md']), '12 - Fedstack/Week 1');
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

async function workspaceRefresh() {
  const modules = ['chatWorkspacePane', 'chatPaneToolbar'].map(name =>
    fs.readFileSync(path.join(__dirname, `../static/js/${name}.js`), 'utf8')
      .replace(/^import .*;\r?\n/gm, '').replace(/export /g, ''));
  const listeners = new Map(), timers = new Map(), requests = [];
  let timer = 0, treeRefreshes = 0, changed = 0;
  const el = () => ({
    classList: { add() {}, toggle() {}, contains: () => false },
    append() {}, replaceChildren() {}, remove() {}, setAttribute() {}, insertBefore() {},
    querySelector: () => null,
  });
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
    constructor(type, { detail }) { Object.assign(this, { type, detail }); }
  }
  const sandbox = vm.createContext({
    document, CustomEvent, el, URLSearchParams, baseName, closeTab, openTab, tabKey,
    setTimeout(callback) { timers.set(++timer, callback); return timer; },
    clearTimeout(id) { timers.delete(id); },
    window: {}, matchMedia: () => ({ matches: false }), ICONS: {},
    paneIsOpen: () => false, isBrowserOpen: () => false,
    mountChatPane: () => ({ dispose() {} }),
    panelHead: () => ({ head: el(), setSub() {} }),
    createTree: () => ({ element: el(), select() {}, reveal() {}, focus() {}, setRoot() {},
      dispose() {}, refresh() { treeRefreshes++; }, setChanges() {} }),
    forgeVendor: async () => null,
    api: async (url, options) => {
      if (!url.includes('/workspace/')) return [];
      requests.push([url, options.cache]);
      if (url.endsWith('/roots')) return { roots: [{ id: 'folder', kind: 'folder' }], changed };
      if (url.endsWith('/changes')) return { files: [], outside: [] };
      return { name: 'Test', binary: true, size: 1 };
    },
  });
  vm.runInContext(modules.join('\n') + '\nthis.getPane = () => pane; this.getCount = workspaceChangedCount;', sandbox);
  const dispose = sandbox.mountChatPaneToolbar({
    header: el(), host: el(), getSessionId: () => 'mine', getComputer: () => null, menu: el(),
    backgroundTasks: { getState: () => ({ available: false }) },
  });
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
    assert.ok(requests.some(([url]) => url.endsWith('/changes')));
    assert.ok(requests.some(([url]) => url.includes('/file?path=selected.txt')));
    assert.ok(requests.every(([, cache]) => cache === 'no-store'));
    assert.equal(sandbox.getCount('mine'), changed);
  }
  assert.equal(treeRefreshes, 2);
  sandbox.closeChatWorkspace();
  dispose();
}

workspaceRefresh().then(() => console.log('PASS: chat workspace tree and refresh rules'))
  .catch(error => { console.error(error); process.exitCode = 1; });
