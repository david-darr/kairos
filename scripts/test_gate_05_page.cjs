// Combined check 05, the page without a window: 284 files in six areas change while a person reads and works in a chat.
// The real modules run here (chatWorkspacePane.js, chatWorkingFiles.js, chatTurnCard.js, chatWorkStrip.js and their rules)
// with CodeMirror's real editor state on a small stand-in page; what needs a drawn window is scripts/gate-05-checks.cjs.
//   - no flood: one card, six areas, folded lists, one line for the steps before the newest
//   - unsaved text, selected lines, tabs, the view and a note being written survive the writes, the Session (Context) view
//     and Close
//   - unsaved text stays with the folder it was typed in when the chat gets another one (AR41), and stays when a read
//     that was under way fails (AR42)
//   - "This turn" stays on its turn when it ends; a note is checked although its file came early in a burst
//   - one jump control, and what it and the working-files parts do under reduced motion
// Run: node scripts/test_gate_05_page.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '..');
const source = name => fs.readFileSync(path.join(root, 'static', name), 'utf8');

// -- a small page ------------------------------------------------------------------------------------------------------
class Node0 {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.childNodes = []; this.parentNode = null; this.attrs = {}; this.dataset = {}; this.on = {}; this.hidden = false; this.value = ''; this.scrollTop = 0; this._text = '';
    this.clientHeight = 400; this.clientWidth = 900;
    this.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' };
    const names = () => new Set(this.className.split(/\s+/).filter(Boolean)), set = all => { this.className = [...all].join(' '); };
    this.className = '';
    this.classList = { contains: n => names().has(n), add: (...n) => set(new Set([...names(), ...n])), remove: (...n) => { const all = names(); n.forEach(x => all.delete(x)); set(all); },
      toggle: (n, on = !names().has(n)) => { this.classList[on ? 'add' : 'remove'](n); return on; } }; }
  get children() { return this.childNodes.filter(n => n.tagName !== '#TEXT'); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] || null; } get firstElementChild() { return this.children[0] || null; }
  get nextElementSibling() { const all = this.parentNode?.children || []; return all[all.indexOf(this) + 1] || null; }
  get parentElement() { return this.parentNode; }
  get isConnected() { return document.body.contains(this); }
  get textContent() { return this._text + this.childNodes.map(n => n.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  set innerHTML(value) { this.replaceChildren(); this._text = ''; } get innerHTML() { return ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); else if (k === 'id') this.id = String(v); else if (k === 'value') this.value = String(v); else if (k === 'tabindex') this.tabIndex = Number(v);
    else if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; } removeAttribute(k) { delete this.attrs[k]; } hasAttribute(k) { return k in this.attrs; }
  _put(nodes, at) { for (const given of nodes) { const n = typeof given === 'string' ? document.createTextNode(given) : given; n.remove(); n.parentNode = this; this.childNodes.splice(at++, 0, n); } }
  append(...n) { this._put(n, this.childNodes.length); } appendChild(n) { this.append(n); return n; } prepend(...n) { this._put(n, 0); }
  before(...n) { this.parentNode._put(n, this.parentNode.childNodes.indexOf(this)); } after(...n) { this.parentNode._put(n, this.parentNode.childNodes.indexOf(this) + 1); }
  insertBefore(n, ref) { if (ref) ref.before(n); else this.append(n); }
  replaceChildren(...n) { for (const c of [...this.childNodes]) c.remove(); this._text = ''; this.append(...n.filter(x => x != null)); }
  remove() { if (!this.parentNode) return; const all = this.parentNode.childNodes; all.splice(all.indexOf(this), 1); if (this.contains(document.activeElement)) document.activeElement = document.body; this.parentNode = null; }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  matches(sel) {
    return sel.split(',').some(one => {
      const last = one.trim().split(/[\s>]+/).pop(), attrs = [...last.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)], rest = last.replace(/\[[^\]]*\]/g, '');
      const tag = /^[\w-]+/.exec(rest)?.[0];
      return !rest.includes(':') && (!tag || tag.toUpperCase() === this.tagName) && attrs.every(([, k, v]) => (v === undefined ? k in this.attrs : this.attrs[k] === v))
        && [...rest.matchAll(/\.([\w-]+)/g)].every(([, c]) => this.classList.contains(c)) && [...rest.matchAll(/#([\w-]+)/g)].every(([, i]) => this.id === i);
    });
  }
  querySelectorAll(sel) { const out = []; const walk = n => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches?.(sel)) return n; return null; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); } removeEventListener(t, f) { this.on[t] = (this.on[t] || []).filter(x => x !== f); }
  dispatchEvent(e) { for (const f of [...(this.on[e.type] || [])]) f(e); if (typeof this[`on${e.type}`] === 'function') this[`on${e.type}`](e); return true; }
  click() { this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} }); }
  focus() { document.activeElement = this; } blur() {} scrollIntoView() {} getClientRects() { return [{}]; } getBoundingClientRect() { return { width: 900, height: 400, top: 0, left: 0 }; }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  set open(v) { const was = 'open' in this.attrs; if (v) this.attrs.open = ''; else delete this.attrs.open; if (was !== !!v) this.dispatchEvent({ type: 'toggle' }); } get open() { return 'open' in this.attrs; }
}
class Text0 extends Node0 { constructor(t) { super('#text'); this._text = t; } }
const document = globalThis.document = Object.assign(new Node0('html'), { createElement: t => new Node0(t), createTextNode: t => new Text0(t), createDocumentFragment: () => new Node0('fragment') });
document.documentElement = document; document.body = new Node0('body'); document.append(document.body); document.activeElement = document.body;
globalThis.window = globalThis; globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0); globalThis.cancelAnimationFrame = clearTimeout;
globalThis.CSS ||= { escape: s => s };
globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() {} };
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
const kept = {}; globalThis.localStorage = { getItem: k => kept[k] ?? null, setItem: (k, v) => { kept[k] = String(v); }, removeItem: k => { delete kept[k]; } };
const el = (tag, attrs = {}, children = []) => { const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'text') n.textContent = v; else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v); else if (typeof v === 'boolean') { if (k in n) n[k] = v; else if (v) n.setAttribute(k, ''); } else n.setAttribute(k, v); }
  n.append(...[].concat(children).filter(Boolean)); return n; };

// A module's own code with its imports handed in, so the real files run beside stand-ins.
function load(name, given = {}, more = '') {
  const text = source(`js/${name}.js`), names = [...text.matchAll(/^export (?:async )?(?:function|const|let|class) (\w+)/gm)].map(m => m[1]);
  for (const [, list] of text.matchAll(/^export const (\w+ = [^,;\n]+(?:, \w+ = [^,;\n]+)+);/gm)) for (const [, n] of list.matchAll(/(\w+) =/g)) names.push(n);
  const body = text.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  return new Function(...Object.keys(given), `${body}\nreturn { ${[...new Set(names)].join(', ')}${more} };`)(...Object.values(given));
}

// -- the made-up project: 284 files in six areas ---------------------------------------------------------------------------
const SIZES = { src: 120, styles: 60, tests: 44, docs: 30, assets: 20, tools: 10 };
const NAMES = Object.entries(SIZES).flatMap(([area, n]) => Array.from({ length: n }, (_, i) => `${area}/part-${String(i + 1).padStart(3, '0')}.js`));
const TOP = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const disk = new Map(NAMES.map(name => [name, { content: TOP, base: 'a1' }]));
const [A, B, C] = NAMES;
const turnRows = () => NAMES.map(name => ({ path: name, status: 'modified', added: 1, removed: 1, area: name.split('/')[0] }));
const turnView = running => ({ found: true, turn: { id: 'cp1', running, files: turnRows() }, areas: Object.entries(SIZES).map(([area, files]) => ({ area, files })), totals: { files: 284, added: 284, removed: 284 } });
let running = false;
const asked = [], checked = [];
let where = 'C:/work', vaultAt = null, saves = [], did = [], uncommitted = [];   // the chat's folder; its vault when that is a root too; what was asked for
let slowRead = null;    // a file's read held back, then answered or failed by a step
let checkSays = { status: 'same' };
let slowCheck = null;   // held back until a step lets it answer
async function api(url, options = {}) {
  asked.push(url);
  const at = new URL(url, 'http://x'), what = at.pathname.split('/workspace/')[1] || at.pathname, q = at.searchParams, body = options.body ? JSON.parse(options.body) : null;
  if (what === 'roots') return { roots: [...(where ? [{ id: 'folder', kind: 'folder', label: 'work', path: where, branch: 'main' }] : []), ...(vaultAt ? [{ id: 'vault', kind: 'vault', label: 'Vault', path: vaultAt }] : [])], changed: 284 };
  if (q.get('root') === 'folder' && !where) throw Error('404: root not found');
  if (what === 'changes' && q.get('turn')) return q.get('turn') === 'running' && !running ? { found: false } : turnView(running);
  if (what === 'changes') return { files: turnRows(), turns: [], index: [{ id: 'cp1', created: 1, finished: 100, running: false }, { id: 'cp0', created: 0, finished: 0.5, running: false }], outside: [], totals: { files: 284, added: 284, removed: 284 }, running };
  if (what === 'file' && options.method === 'PUT') { saves.push({ root: q.get('root'), ...body }); const file = disk.get(body.path); if (body.folder && body.folder !== (q.get('root') === 'vault' ? vaultAt : where)) throw Error('409: another folder'); if (file.base !== body.base) throw Error('409: The file changed since it was read.'); return { base: 'saved', size: 1 }; }
  if (options.method === 'POST' && /^(repo\/|file$|comments\/|terminals$)/.test(what)) {   // a step in a root: the server compares the folder it names
    const root = q.get('root') || body.root; did.push({ what, root, ...body });
    if (body.folder !== (root === 'vault' ? vaultAt : where)) throw Error('409: This chat shows another folder now. Nothing was done.');
  }
  if (what === 'file' && options.method === 'POST') return { path: body.path };
  if (what === 'file') { if (slowRead) await slowRead; const file = disk.get(q.get('path')); return { folder: q.get('root') === 'vault' ? vaultAt : where, name: q.get('path').split('/').pop(), language: 'javascript', size: file.content.length, ...file }; }
  if (what === 'repo/commit') return { commit: 'abc', files: 1 };
  if (what === 'repo/discard-all') return { discarded: 1 };
  if (what === 'repo/diff') return { folder: where, lines: [] };
  if (what === 'repo') return { folder: q.get('root') === 'vault' ? vaultAt : where, repo: { name: 'work', branch: 'main' }, files: uncommitted, totals: { files: uncommitted.length } };
  if (what === 'working-files') return { turn_card: true, following: false, file_marks: true, line_notes: true };
  if (what === 'file-status') return { turnId: null, seq: 0, files: [] };
  if (what === 'comments/anchor') return { ...body, base: disk.get(body.path).base, selected: disk.get(body.path).content.split('\n').slice(body.start - 1, body.end) };
  if (what === 'comments/check') { checked.push(...body.anchors.map(a => a.path)); await slowCheck; return { results: body.anchors.map(() => checkSays) }; }
  if (what === 'desktop-states') return {};
  return {};
}
const until = async (ok, what) => { for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(`never: ${what}`); };
const rest = ms => new Promise(r => setTimeout(r, ms));

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };

(async () => {
  process.removeAllListeners('warning');
  const module0 = name => import(pathToFileURL(path.join(root, 'static', 'js', `${name}.js`)).href);
  const cm = await import(pathToFileURL(path.join(root, 'static/js/vendor/forge-vendor.js')).href);
  // The editor's view: the real state, its listeners and its block widgets; nothing is measured or drawn.
  class View {
    constructor({ state }) { this.dom = el('div', { class: 'cm-editor' }); this.scrollDOM = el('div'); this.swaps = 0; document.body.append(this.dom); this.state = state; this.draw(); }
    draw() { const nodes = []; for (const set of this.state.facet(cm.EditorView.decorations)) if (typeof set !== 'function') for (const i = set.iter(); i.value; i.next()) if (i.value.spec.widget) nodes.push(i.value.spec.widget.toDOM(this));
      if (nodes.length !== this.dom.childNodes.length || nodes.some((n, i) => n !== this.dom.childNodes[i])) this.dom.replaceChildren(...nodes); }
    setState(state) { this.swaps++; this.state = state; this.dom.replaceChildren(); this.scrollDOM.scrollTop = 0; this.draw(); }
    dispatch(spec) { const tr = this.state.update(spec); this.state = tr.state; this.draw(); for (const f of this.state.facet(cm.EditorView.updateListener)) f({ view: this, state: tr.state, docChanged: tr.docChanged, selectionSet: !!tr.selection, transactions: [tr] }); }
    requestMeasure() {} focus() {} destroy() { this.dom.remove(); }
  }
  for (const key of Object.getOwnPropertyNames(cm.EditorView)) if (!['length', 'name', 'prototype', 'findFromDOM'].includes(key)) View[key] = cm.EditorView[key];
  const vendor = { ...cm, EditorView: View };

  // -- the modules -----------------------------------------------------------------------------------------------------
  const M = await module0('chatWorkingFilesModel'), keep = await module0('chatWorkspaceKeep'), batch = await module0('changeBatch'), work = await module0('chatWorkModel');
  const live = { entry: null, listeners: new Set() };
  const chatStream = { getInFlight: () => live.entry, subscribeState: fn => { live.listeners.add(fn); return () => live.listeners.delete(fn); } };
  const states = () => ({ peek: true, fill_window: true, large_repos: true });
  const marks = load('chatFileMarks', { el, markFor: M.markFor });
  const working = load('chatWorkingFiles', { api, el, toast() {}, chatStream, fileMark: marks.fileMark, PEN: marks.PEN, M, ...batch, desktopStateNow: states });
  const treeOf = load('chatWorkspaceTree', { el });
  const views = new Map(); let shownView = null;
  const side = { panel: { root: el('div') }, isShowing: id => shownView === id, sync() {}, steppedAside: () => false,
    register(id, view) { views.set(id, view); document.body.append(view.node); return { update() {}, remove() { views.delete(id); view.node.remove(); } }; }, request(id) { shownView = id; } };
  const pane = load('chatWorkspacePane', { FRAME_SCROLLBARS: '', isOnHost: () => true, refusedAway: () => false, api, el, toast() {}, forgeVendor: async () => vendor, chatSidePanel: () => side, paneStorageKey: k => k,
    createWebsitePreview: () => ({ node: el('div'), show() {}, hide() {}, dispose() {} }), TERMINAL_ICON: '', createWorkspaceTerminal: () => ({ node: el('div'), show() {}, hide() {}, focus: () => false, dispose() {} }),
    attachWorkingFiles: working.attachWorkingFiles, attachFillWindow: () => ({ head: [el('span'), el('span')], filled() {}, full: () => false, dispose() {} }), desktopStateNow: states, reconnectCard: () => el('div'),
    windowOf() {}, worthWindowing: () => false, ...treeOf, ...keep,
    createTree: () => ({ element: el('div'), select() {}, reveal() {}, focus() {}, setRoot: async () => {}, setRepo() {}, setChanges() {}, refresh() {}, dispose() {} }) }, ', openPane: () => pane');

  // Hands on the pane: its editor is the one on the page.
  let P = null;
  const opened = async (sid, options) => { await pane.openChatWorkspace(sid, options); P = pane.openPane(); };
  const tabOf = name => P.state.tabs.find(tab => tab.path === name);
  const show = async name => { P.openFile(name, 'code'); await until(() => P.state.active === `folder:${name}` && tabOf(name).cm && P.view?.state.doc.eq(tabOf(name).cm.doc), `${name} is on screen`); };
  const select = (from, to) => { const doc = P.view.state.doc; P.view.dispatch({ selection: { anchor: doc.line(from).from, head: doc.line(to).to } }); };
  const picked = state => { const { from, to } = state.selection.main; return state.doc.sliceString(from, to); };
  const wrote = (names, more = {}) => document.dispatchEvent({ type: 'kairos:workspace-changed', detail: { sessionId: 's', turnId: 't1', checkpoint: 'cp1', paths: names.map(p => ({ root: 'folder', path: p })), ...more } });
  const again = async () => { const before = asked.length; P.refresh(); await until(() => asked.slice(before).some(u => u.includes('/workspace/file?')) || P.state.mode !== 'code' || asked.slice(before).some(u => u.includes('/repo')), 'the pane read again'); await rest(60); };

  await check('the plain rules: a selection moves with its text, else keeps its lines', () => {
    const at = (text, a, b) => ({ anchor: text.indexOf(a), head: text.indexOf(b) + b.length });
    const said = (text, { anchor, head }) => text.slice(anchor, head);
    const before = 'a\nb\ntitle one\ntitle two\nc\nd\n', sel = at(before, 'title one', 'title two');
    for (const after of ['new\nnew\n' + before, before + 'more\n', 'x\n' + before.replace('c\n', 'c!\n'), before.replace('a\n', '')]) assert.equal(said(after, keep.carrySelection(before, after, sel)), 'title one\ntitle two');
    assert.equal(said(before.replace('title one', 'headline'), keep.carrySelection(before, before.replace('title one', 'headline'), sel)).includes('title two'), true);
    assert.deepEqual(keep.carrySelection(before, '', sel), { anchor: 0, head: 0 }, 'an emptied file has only its start');
    const back = { anchor: sel.head, head: sel.anchor }; assert.deepEqual(keep.carrySelection(before, 'z\n' + before, back), { anchor: back.anchor + 2, head: back.head + 2 }, 'the end the person dragged stays the end');
    assert.deepEqual(keep.openWith({ hold: { text: 'a\nb', anchor: 2, head: 3 } }, 'x\r\na\r\nb').selection, { anchor: 4, head: 5 }, 'the editor counts a Windows line end once');
  });

  running = true; live.entry = { status: 'processing', turnId: 't1', toolSteps: [] };
  await opened('s', { path: A });
  await until(() => tabOf(A)?.cm && P.view && P.state.repoActions && tabOf(A).editable, 'the first file can be edited');

  await check('unsaved text in a tab that is not in front survives 284 writes', async () => {
    await show(A);
    P.view.dispatch({ changes: { from: 0, insert: 'my own words\n' } });
    assert.equal(tabOf(A).dirty, true);
    await show(B); select(5, 7);
    await show(C); select(10, 12);
    for (const name of NAMES) if (name !== C) disk.set(name, { content: 'kairos one\nkairos two\n' + TOP, base: 'b2' });
    wrote(NAMES.slice(0, 200)); wrote(NAMES.slice(200));
    const swaps = P.view.swaps;
    await again();
    assert.equal(P.view.swaps, swaps, 'the file on screen did not change: its editor is left alone');
    assert.equal(picked(P.view.state), 'line 10\nline 11\nline 12');
    assert.deepEqual(P.state.tabs.map(tab => tab.path), [A, B, C], 'the tabs are as they were');
    await show(A);
    assert.ok(P.view.state.doc.toString().startsWith('my own words\n'), 'the unsaved words are still there');
    assert.equal(tabOf(A).dirty, true);
    assert.equal(P.state.files.get(`folder:${A}`).data.base, 'a1', 'and a save is still checked against the version they were typed on');
  });

  await check('selected lines follow their text when Kairos wrote above them', async () => {
    await show(B);
    assert.equal(picked(P.view.state), 'line 5\nline 6\nline 7', 'a tab that was not in front');
    await show(C);
    disk.set(C, { content: 'kairos one\n' + TOP, base: 'b2' });
    await again();
    assert.equal(picked(P.view.state), 'line 10\nline 11\nline 12', 'the tab in front');
    assert.ok(P.view.state.doc.toString().startsWith('kairos one\n'), 'which shows the file as it is now');
  });

  await check('a note being written keeps its words, its focus and its caret while its file is written', async () => {
    select(11, 11);
    document.body.querySelector('.wf-add-note').click();
    await until(() => document.activeElement.tagName === 'TEXTAREA', 'the note card is open');
    const text = document.activeElement;
    text.value = 'Make this shorter'; text.dispatchEvent({ type: 'input' }); text.setSelectionRange(4, 8);
    disk.set(C, { content: 'kairos zero\nkairos one\n' + TOP, base: 'c3' });
    await again();
    assert.ok(P.view.state.doc.toString().startsWith('kairos zero\n'));
    assert.ok(P.view.dom.contains(text), 'the card is under its lines'); assert.equal(text.value, 'Make this shorter');
    assert.equal(document.activeElement, text); assert.deepEqual([text.selectionStart, text.selectionEnd], [4, 8]);
  });

  await check('a note is checked when its file was the first of a burst', async () => {
    checked.length = 0;
    wrote([C]); for (const name of NAMES.slice(5)) wrote([name]);
    await until(() => checked.length, 'the note\'s file was checked');
    assert.deepEqual([...new Set(checked)], [C]);
    // And when it is written again while that check still runs.
    await rest(400); checked.length = 0;
    let answer; slowCheck = new Promise(done => { answer = done; });
    wrote([C]); await until(() => checked.length === 1, 'the first check is on its way');
    wrote([C]); await rest(700); assert.equal(checked.length, 1, 'one check at a time');
    slowCheck = null; answer(); await until(() => checked.length === 2, 'the write during the check is checked after it');
    const packet = batch.merge([{ paths: [{ root: 'r', path: 'a' }], finished: true }, { paths: [{ root: 'r', path: 'b' }] }]);
    assert.deepEqual([packet.paths.map(p => p.path), packet.finished], [['a', 'b'], true], 'one packet stands for the whole burst');
  });

  await check('This turn: one line for 284 files, six areas, one open at three files', async () => {
    working.requestTurnView('s', { turn: 'running', title: 'Restyle' });
    pane.openChatWorkspace('s', { view: 'changes' });
    await until(() => document.body.querySelectorAll('.wf-area').length === 6, 'the six areas');
    assert.match(document.body.querySelector('.wf-turn-line').textContent, /Restyle · 284 files · /);
    assert.deepEqual(document.body.querySelectorAll('.wf-area-count').map(n => n.textContent), ['120 files', '60 files', '44 files', '30 files', '20 files', '10 files']);
    assert.equal(document.body.querySelectorAll('.wf-file').length, 3); assert.equal(document.body.querySelector('.wf-more').textContent, '117 more');
    document.body.querySelectorAll('.wf-area')[2].click();
    assert.equal(document.body.querySelectorAll('.wf-file').length, 6);
  });

  await check('to the Session view (Context) and back: the view, tabs, unsaved text, lines and the note are as left', async () => {
    views.get('workspace').dismiss({ aside: true });
    assert.equal(pane.openPane(), null);
    await opened('s');
    await until(() => document.body.querySelectorAll('.wf-area').length === 6, 'back on This turn');
    assert.equal(P.state.mode, 'changes'); assert.equal(document.body.querySelectorAll('.wf-file').length, 6, 'the area opened by hand is still open');
    assert.deepEqual(P.state.tabs.map(tab => tab.path), [A, B, C]);
    await show(C);
    assert.equal(picked(P.view.state), 'line 10');
    assert.equal(P.view.dom.querySelector('textarea').value, 'Make this shorter');
    await show(B); assert.equal(picked(P.view.state), 'line 5\nline 6\nline 7');
    await show(A); assert.ok(P.view.state.doc.toString().startsWith('my own words\n')); assert.equal(tabOf(A).dirty, true);
    await until(() => tabOf(A).editable, 'and it can still be edited');
    assert.equal(P.state.files.get(`folder:${A}`).data.base, 'a1');
  });

  await check('closed and opened again: Code as before, and nothing typed is lost', async () => {
    pane.closeChatWorkspace();
    pane.openChatWorkspace('s'); pane.closeChatWorkspace();   // closed again before its files were read
    await opened('s');
    assert.equal(P.state.mode, 'code');
    await show(A); assert.ok(P.view.state.doc.toString().startsWith('my own words\n'));
    await show(C); assert.equal(P.view.dom.querySelector('textarea').value, 'Make this shorter');
  });

  await check('when the turn ends, This turn stays on it', async () => {
    working.requestTurnView('s', { turn: 'running' }); pane.openChatWorkspace('s', { view: 'changes' });
    await until(() => document.body.querySelectorAll('.wf-area').length === 6, 'This turn');
    running = false; live.entry = { ...live.entry, status: 'done' };
    asked.length = 0;
    for (const fn of [...live.listeners]) fn('s', live.entry);
    wrote([], { finished: true });
    await until(() => asked.some(u => u.includes('turn=cp1')), 'asked for by its own id'); await rest(300);
    assert.equal(document.body.querySelectorAll('.wf-area').length, 6); assert.match(document.body.querySelector('.wf-turn-foot').textContent, /This turn$/);
    assert.ok(!asked.some(u => u.includes('turn=running')));
  });
  pane.closeChatWorkspace();

  // -- another folder for the chat (AR41): the id stays "folder", src/part-001.js is in both with the same content -----------
  const TYPED = 'typed in the first folder\n';
  const press = async () => { for (const { key, run } of P.view.state.facet(cm.keymap).flat()) if (key === 'Mod-s') run(P.view); await rest(60); };
  const typeIn = async (sid, id = 'folder') => {
    disk.set(A, { content: TOP, base: 'same' }); saves = [];
    await opened(sid, { path: A }); await until(() => tabOf(A)?.editable && P.view?.state === tabOf(A).cm, 'the file can be edited');
    assert.equal(tabOf(A).root, id); P.view.dispatch({ changes: { from: 0, insert: TYPED } }); assert.equal(tabOf(A).dirty, true);
  };
  const apart = async what => {
    await until(() => P.state.tabs.some(tab => tab.away) && P.state.repoActions, `${what}: the text has a tab of its own`);
    const mine = P.state.tabs.find(tab => tab.away);
    assert.ok(!P.state.tabs.some(tab => !tab.away && tab.dirty), `${what}: nothing unsaved under the other folder`);
    P.openFile(A, 'code'); await until(() => P.state.active === `folder:${A}` && P.view.state === P.state.tabs.find(tab => tab.key === P.state.active)?.cm, 'the other folder\'s file');
    assert.equal(P.view.state.doc.toString(), TOP, `${what}: the other folder's file is shown as it is`);
    await press(); assert.deepEqual(saves, [], `${what}: Ctrl+S sends nothing to it`);
    document.body.querySelectorAll('.cw-tab-main').find(n => n.getAttribute('title').startsWith('C:/work ·')).click();
    await until(() => P.view.state === mine.cm, 'the kept text');
    assert.ok(P.view.state.doc.toString().startsWith(TYPED), `${what}: the text can be read and copied`);
    assert.equal(P.view.state.readOnly, true); assert.match(document.body.querySelector('.cw-foot-saved').textContent, /Not saved · from another folder/);
    await press(); assert.deepEqual(saves, [], `${what}: and is saved nowhere`);
    await again(); assert.ok(P.view.state.doc.toString().startsWith(TYPED), `${what}: a later write leaves it`);
  };

  await check('AR41: another folder while the card is closed: the text is not in its file, stays readable, and saves at home', async () => {
    where = 'C:/work'; await typeIn('f1'); pane.closeChatWorkspace();
    where = 'C:/copy'; await opened('f1'); await apart('closed');
    pane.closeChatWorkspace(); await opened('f1'); await apart('closed twice');
    pane.closeChatWorkspace(); where = 'C:/work'; await opened('f1');
    await until(() => P.state.tabs.some(tab => tab.dirty && tab.root === 'folder' && !tab.away), 'the first folder is back');
    await show(A); await until(() => tabOf(A).editable, 'it can be edited again'); assert.ok(P.view.state.doc.toString().startsWith(TYPED));
    await press(); assert.deepEqual(saves.map(s => [s.root, s.path, s.folder, s.base]), [['folder', A, 'C:/work', 'same']]); assert.equal(tabOf(A).dirty, false);
    pane.closeChatWorkspace();
  });
  await check('AR41: another folder while the card is open: on the next read, and at once when a save is refused', async () => {
    where = 'C:/work'; await typeIn('f2'); where = 'C:/copy'; await again(); await apart('open');
    assert.equal(P.state.rootPath, 'C:/copy'); pane.closeChatWorkspace();
    where = 'C:/work'; await typeIn('f3'); where = 'C:/copy'; await press();
    assert.deepEqual(saves.map(s => s.folder), ['C:/work'], 'the save names the folder the text was read from'); saves = [];
    await apart('refused'); pane.closeChatWorkspace();
  });
  await check('AR41: another vault, and a folder in place of the vault', async () => {
    where = null; vaultAt = 'C:/work'; await typeIn('v1', 'vault'); pane.closeChatWorkspace();
    vaultAt = 'C:/vault two'; await opened('v1'); await until(() => P.state.tabs.some(tab => tab.away), 'the text has a tab of its own');
    assert.ok(!P.state.tabs.some(tab => tab.root === 'vault' && tab.dirty)); pane.closeChatWorkspace();
    vaultAt = 'C:/work'; await typeIn('v2', 'vault'); pane.closeChatWorkspace();
    where = 'C:/copy'; vaultAt = null; await opened('v2'); await apart('a folder now'); pane.closeChatWorkspace();
    where = 'C:/work'; vaultAt = null;
  });
  await check('AR41: the rules: by path, never by id alone; a folder known by another id takes its text along', () => {
    const tab = more => ({ root: 'folder', folder: 'C:/a', path: 'x', dirty: true, ...more }), of = (t, roots, how) => keep.placeTabs([t], roots, how).map(({ root: id, away }) => [id, away]);
    const a = { id: 'folder', path: 'C:/a' }, b = { id: 'folder', path: 'C:/b' };
    assert.deepEqual(of(tab(), [a]), [['folder', false]]); assert.deepEqual(of(tab(), [b, { id: 'p1', path: 'C:/a' }]), [['p1', false]]);
    assert.equal(of(tab(), [b])[0][1], true); assert.deepEqual(of(tab({ dirty: false }), [b]), [], 'nothing typed: nothing to keep');
    assert.deepEqual(of(tab({ root: 'p9' }), [b]), [['p9', false]], 'open and only missing from the list: left alone'); assert.equal(of(tab({ root: 'p9' }), [b], { reopened: true })[0][1], true);
    assert.deepEqual(of(tab({ folder: '' }), [b]), [['folder', false]], 'a tab that knows no folder goes by its id; the server checks its version');
  });
  await check('AR42: text typed while the file is read again stays when that read fails', async () => {
    disk.set(A, { content: TOP, base: 'a1' }); await opened('r1', { path: A }); await until(() => tabOf(A)?.editable && P.view.state === tabOf(A).cm, 'the file can be edited');
    let fail; slowRead = new Promise((_, no) => { fail = no; }); slowRead.catch(() => {});
    await again(); P.view.dispatch({ changes: { from: 0, insert: TYPED } });
    slowRead = null; fail(Error('500: the disk was busy')); await rest(60);
    assert.ok(tabOf(A).cm, 'its editor stays'); assert.ok(P.view.state.doc.toString().startsWith(TYPED)); assert.equal(P.state.files.get(`folder:${A}`).data?.base, 'a1');
    await show(B); await show(A); assert.ok(P.view.state.doc.toString().startsWith(TYPED), 'also after another tab');
    saves = []; await press(); assert.equal(saves[0]?.base, 'a1', 'and it can be saved'); assert.ok(saves[0].text.startsWith(TYPED));
    pane.closeChatWorkspace();
  });

  // -- the card's other steps, and line notes, in a chat that got another folder -------------------------------------------
  const changesOf = async sid => {
    where = 'C:/work'; disk.set(A, { content: TOP, base: 'same' }); uncommitted = [{ path: A, status: 'M', added: 1, removed: 0 }];
    await opened(sid, { path: A }); await until(() => tabOf(A)?.editable && P.state.repo, 'the card is read');
    P.goto({ view: 'changes' }); await until(() => document.body.querySelector('.cw-repo-commit'), 'the changes are listed'); did = [];
  };
  const one = sel => document.body.querySelector(sel);
  const other = () => until(() => P.state.rootPath === 'C:/copy' && P.state.repo, 'the card has read the other folder');
  // Only the refused step went out, for the folder it was offered in; then the card read the other one and did nothing there.
  const refusedOnce = async (what, more = {}) => { await other(); await rest(300); assert.deepEqual(did.map(d => [d.what, d.folder]), [[what, 'C:/work']]); for (const [k, v] of Object.entries(more)) assert.deepEqual(did[0][k], v); };

  await check('Discard all: named, refused in another folder, its question goes, and nothing is discarded there', async () => {
    await changesOf('d1'); one('.cw-repo-discard-all').click(); one('.cw-repo-confirm').click(); await rest(60);
    assert.deepEqual(did.map(d => [d.what, d.folder, d.confirm]), [['repo/discard-all', 'C:/work', true]], 'its own folder: done'); pane.closeChatWorkspace();
    await changesOf('d2'); one('.cw-repo-discard-all').click(); where = 'C:/copy'; one('.cw-repo-confirm').click();
    await refusedOnce('repo/discard-all'); assert.equal(one('.cw-repo-ask'), null, 'the question is gone'); pane.closeChatWorkspace();
    await changesOf('d3'); one('.cw-repo-discard-all').click(); const late = one('.cw-repo-confirm'); where = 'C:/copy'; P.refresh(); await other();
    assert.equal(one('.cw-repo-ask'), null, 'also when the card read again under it'); late.click(); await rest(60);
    assert.deepEqual(did.map(d => d.folder), ['C:/work'], 'even pressed then, it speaks of the first folder'); pane.closeChatWorkspace();
  });
  await check('Discard one file, Commit and New file: the same', async () => {
    const lineOf = async sid => { await changesOf(sid); await show(A); if (!P.state.showChanges.has(`folder:${A}`)) one('.cw-show-changes').click(); one('.cw-discard-file').click(); };
    await lineOf('e1'); one('.cw-repo-confirm').click(); await rest(60); assert.deepEqual(did.map(d => [d.what, d.path, d.folder]), [['repo/discard', A, 'C:/work']]); pane.closeChatWorkspace();
    await lineOf('e2'); where = 'C:/copy'; one('.cw-repo-confirm').click(); await refusedOnce('repo/discard', { path: A }); assert.equal(one('.cw-repo-ask'), null); pane.closeChatWorkspace();
    const commit = () => { const line = one('.cw-repo-message'); line.value = 'my words'; line.dispatchEvent({ type: 'input' }); one('.cw-repo-commit').click(); };
    await changesOf('c1'); commit(); await rest(60); assert.deepEqual(did.map(d => [d.what, d.message, d.folder]), [['repo/commit', 'my words', 'C:/work']]); pane.closeChatWorkspace();
    await changesOf('c2'); where = 'C:/copy'; commit(); await refusedOnce('repo/commit'); assert.equal(one('.cw-repo-message').value, 'my words', 'the message is kept, not sent'); pane.closeChatWorkspace();
    const make = () => { one('.cw-new-file').click(); const field = one('.cw-new-name'); field.value = 'made.js'; return () => field.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} }); };
    disk.set('made.js', { content: '', base: 'n' });
    await changesOf('m1'); make()(); await until(() => tabOf('made.js'), 'the new file is open'); assert.deepEqual([did[0].what, did[0].folder], ['file', 'C:/work']); pane.closeChatWorkspace();
    await changesOf('m2'); const enter = make(); where = 'C:/copy'; enter(); await refusedOnce('file', { path: 'made.js' }); assert.equal(tabOf('made.js'), undefined); assert.equal(one('.cw-new-name'), null); pane.closeChatWorkspace();
  });
  await check('changes read from another folder than the one shown: the card reads again before it lists them', async () => {
    await changesOf('g1'); P.goto({ view: 'code' }); where = 'C:/copy'; P.goto({ view: 'changes' }); await other(); pane.closeChatWorkspace();
  });
  await check('a new terminal names the folder shown, and one refused starts no shell and reads the card again', async () => {
    where = 'C:/work'; did = []; const refused = [];
    const terminal = load('chatWorkspaceTerminal', { api, el, mountForgeTerminal: () => assert.fail('no terminal opens'), showConversationMenu() {} })
      .createWorkspaceTerminal({ sessionId: 't', root: () => ({ id: 'folder', path: 'C:/work' }), onAvailable() {}, onRefused: error => refused.push(error.message) });
    await terminal.ready; where = 'C:/copy'; terminal.node.querySelector('.cwt-new').click(); await rest(60);
    assert.deepEqual(did.map(d => [d.what, d.root, d.folder]), [['terminals', 'folder', 'C:/work']]); assert.match(refused[0], /^409:/); terminal.dispose();
    assert.match(source('js/chatWorkspacePane.js'), /createWorkspaceTerminal\(\{[^\n]*onRefused: error => movedOn\(error\)/);
  });

  const sentNotes = []; document.addEventListener('kairos:send-workspace-notes', event => { sentNotes.push(event.detail.text); event.detail.sent = Promise.resolve(true); });
  const write = async (words, add) => {
    select(3, 4); one('.wf-add-note').click(); await until(() => document.activeElement.tagName === 'TEXTAREA', 'the note card is open');
    const text = document.activeElement; text.value = words; text.dispatchEvent({ type: 'input' }); if (add) one('.wf-note-card').querySelector('.is-gold').click();
  };
  const notesIn = async (sid, add) => { where = 'C:/work'; disk.set(A, { content: TOP, base: 'same' }); did = []; sentNotes.length = 0; await opened(sid, { path: A }); await until(() => tabOf(A)?.editable && P.root.classList.contains('has-wf-notes'), 'the file is open'); await write(`words of ${sid}`, add); };
  const heldBack = async (sid, what) => {
    const box = working.waitingNotes(sid); assert.deepEqual(box.map(n => [n.text, n.folder]), [[`words of ${sid}`, 'C:/work']], `${what}: kept with its folder`);
    await until(() => P.state.repoActions, 'read'); P.openFile(A, 'code'); await until(() => P.state.active === `folder:${A}` && P.view.state === tabOf(A).cm, 'the other file'); await rest(60);
    assert.equal(one('.wf-note-card'), null, `${what}: not on the other folder's file`);
    one('.wf-notes-btn').click(); assert.match(one('.wf-pop').textContent, /words of .*/); assert.match(one('.wf-pop').textContent, /from another folder/);
    const send = one('.wf-send'); assert.ok(send.disabled || 'disabled' in send.attrs, `${what}: Send is off`); send.click(); await rest(60); assert.deepEqual(sentNotes, [], `${what}: not sent`);
  };

  await check('a line note being written keeps its folder: open, closed, and waiting to be sent', async () => {
    await notesIn('n1', false); where = 'C:/copy'; P.refresh(); await other(); await heldBack('n1', 'open'); pane.closeChatWorkspace();
    await notesIn('n2', false); pane.closeChatWorkspace(); where = 'C:/copy'; await opened('n2'); await other(); await heldBack('n2', 'closed'); pane.closeChatWorkspace();
    await notesIn('n3', true); where = 'C:/copy'; P.refresh(); await other(); await heldBack('n3', 'waiting');
    // A note on the other folder's own file goes alone; the first one stays, and goes when its folder is back.
    await write('for the copy', true); did = []; one('.wf-notes-btn').click(); if (!one('.wf-send')) one('.wf-notes-btn').click();
    assert.equal(one('.wf-send').textContent, 'Send 1 note'); one('.wf-send').click(); await until(() => sentNotes.length === 1, 'sent');
    assert.match(sentNotes[0], /for the copy/); assert.doesNotMatch(sentNotes[0], /words of n3/); assert.deepEqual(did.map(d => [d.what, d.folder, d.anchors.length]), [['comments/check', 'C:/copy', 1]]);
    pane.closeChatWorkspace(); where = 'C:/work'; await opened('n3'); await until(() => P.state.repoActions && P.root.classList.contains('has-wf-notes'), 'the first folder is back');
    one('.wf-notes-btn').click(); one('.wf-send').click(); await until(() => sentNotes.length === 2, 'sent at home'); assert.match(sentNotes[1], /words of n3/); assert.equal(working.waitingNotes('n3').length, 0);
    pane.closeChatWorkspace();
  });
  await check('a line note sent or begun before the card has read the other folder: refused, and nothing goes', async () => {
    await notesIn('n4', true); one('.wf-notes-btn').click(); where = 'C:/copy'; did = []; one('.wf-send').click(); await other();
    assert.deepEqual(did.map(d => [d.what, d.folder]), [['comments/check', 'C:/work']]); assert.deepEqual(sentNotes, []); assert.equal(working.waitingNotes('n4').length, 1); pane.closeChatWorkspace();
    where = 'C:/work'; await opened('n5', { path: A }); await until(() => tabOf(A)?.editable && P.root.classList.contains('has-wf-notes'), 'open'); where = 'C:/copy'; did = [];
    select(3, 4); one('.wf-add-note').click(); await other(); assert.deepEqual(did.map(d => [d.what, d.folder]), [['comments/anchor', 'C:/work']]); assert.equal(one('.wf-note-card'), null);
    pane.closeChatWorkspace(); where = 'C:/work'; uncommitted = [];
  });

  await check('a waiting note whose folder left the card waits; the same folder under another id takes it along; Move names its folder', async () => {
    await notesIn('n6', true); where = null; vaultAt = 'C:/vault'; P.refresh(); await until(() => P.state.rootPath === 'C:/vault' && P.state.repo, 'only the vault is left');
    one('.wf-notes-btn').click(); assert.match(one('.wf-pop').textContent, /from another folder/); one('.wf-send').click(); await rest(60); assert.deepEqual([sentNotes.length, did.length > 0 && did.at(-1).what], [0, 'comments/anchor']);
    vaultAt = 'C:/work'; P.refresh(); await until(() => P.state.rootPath === 'C:/work' && P.state.repo, 'its folder is the vault now'); did = [];
    checkSays = { status: 'moved', start: 7, end: 8 }; if (!one('.wf-send')) one('.wf-notes-btn').click(); one('.wf-send').click();
    const move = () => [...document.body.querySelectorAll('.wf-pop .is-gold')].find(b => /^Move to/.test(b.textContent)); await until(move, 'the lines moved'); move().click(); await rest(60);
    assert.deepEqual(did.map(d => [d.what, d.root, d.folder]), [['comments/check', 'vault', 'C:/work'], ['comments/anchor', 'vault', 'C:/work']]); assert.equal(sentNotes.length, 0);
    checkSays = { status: 'same' }; one('.wf-notes-btn').click(); one('.wf-send').click(); await until(() => sentNotes.length === 1, 'sent'); pane.closeChatWorkspace(); where = 'C:/work'; vaultAt = null;
  });

  // -- the chat itself -----------------------------------------------------------------------------------------------------
  const strip = load('chatWorkStrip', { api, el, stepRow: () => el('div'), builtinMark: () => el('span'), connectorMark: () => el('span'), model: work });
  const turn = load('chatTurnCard', { api, el, stepsFromLive: work.stepsFromLive, stepsFromWork: work.stepsFromWork, fileMark: marks.fileMark, ...working, openChatWorkspace() {}, M });
  const packets = NAMES.flatMap((name, i) => [['Read', 'read'], ['Edit', 'edit']].flatMap(([tool, kind], j) => [
    { phase: 'started', id: `c${i * 2 + j}`, name: tool, kind, summary: name, at: i }, { phase: 'finished', id: `c${i * 2 + j}`, name: tool, ok: !(i === 3 && j), seconds: 1, at: i }]));

  await check('no flood in the chat: 568 steps are 21 lines, 283 files are one card', () => {
    const live0 = strip.liveWorkStrip({ onOpenFile() {} });
    document.body.append(live0.node, live0.files);
    const body = live0.node.querySelector('.work-body');
    live0.update({ status: 'processing', startedAt: 1, text: '', toolSteps: packets });
    assert.equal(body.children.length, 21); assert.equal(live0.files.childElementCount, 0, 'no file card while it works');
    const earlier = body.children[0];
    assert.equal(earlier.querySelector('summary').textContent, '548 earlier steps1 failed'); assert.equal(earlier.querySelectorAll('.work-step').length, 0, 'drawn only when it is opened');
    earlier.open = true; assert.equal(earlier.querySelectorAll('.work-step').length, 548);
    live0.update({ status: 'processing', startedAt: 1, text: '', toolSteps: [...packets, { phase: 'started', id: 'last', name: 'Bash', kind: 'terminal', summary: 'npm test', at: 999 }] });
    assert.equal(body.children[0].open, true, 'left open it stays open');
    live0.update({ status: 'done', startedAt: 1, text: 'Done.', toolSteps: packets });
    assert.equal(live0.node.open, false, 'over, the strip is its one line');
    assert.deepEqual(live0.files.querySelectorAll('button').map(n => n.className), ['work-files-summary']); assert.match(live0.files.textContent, /^283 files changed/);
    assert.match(source('css/chat-work.css'), /\.work-files\.is-many > \.work-files-summary \{ display: inline-flex; \}/);
    live0.dispose(); live0.node.remove(); live0.files.remove();
    assert.equal(strip.fileCardsNode(work.stepsFromLive(packets.slice(0, 48)), () => {}).querySelectorAll('.work-file').length, 11, 'a dozen files are cards, as before');
    assert.equal(work.foldEarlier(Array(30).fill(0)).earlier.length, 0, 'and a turn of thirty lines lists them all');
  });

  await check('a failed check folded away in a long turn is opened from the Workspace', () => {
    const live0 = strip.liveWorkStrip({ onOpenFile() {} });
    const chat = el('div', { id: 'chat-messages' }, [live0.node]); document.body.append(chat);
    live0.update({ status: 'processing', startedAt: 1, text: '', toolSteps: packets });
    working.openFailedStep('c7');
    const step = chat.querySelectorAll('.work-step').find(n => n.dataset.key === 'sc7');
    assert.equal(step?.open, true); assert.equal(chat.querySelector('.work-earlier').open, true);
    live0.dispose(); chat.remove();
  });

  await check('one card under each reply, also for the reply before a large turn', async () => {
    const cards = [];
    for (const ts of [100, 0.5]) { const host = el('div'); document.body.append(host); cards.push([host, turn.mountTurnCard({ sessionId: 's', host })]); await cards.at(-1)[1].saved({ ts, work: { steps: [{ name: 'Edit', kind: 'edit', target: A, ok: true, at: 1 }] } }); }
    await until(() => cards.every(([host]) => host.classList.contains('has-turn-card')), 'both replies have their card');
    assert.equal(document.body.querySelectorAll('.wf-turn-card').length, 2); assert.match(cards[0][0].textContent, /284 files.*6 areas/);
    assert.ok(asked.some(u => u.includes('turn=cp0')), 'the small turn before is found among the turns the answer names');
  });

  await check('back in the chat of a minimized call: where it was read, once; without a call, or read at its end, at its end', () => {
    const { leaveReadingPlace, backToReadingPlace } = load('chatReadingPlace');
    // A list of messages with heights: `tall` may differ after the return, as a message above grew or a line was said.
    const listOf = (rows, scrollTop) => { const list = el('div'); list.scrollTop = scrollTop; list.clientHeight = 400; list.scrollHeight = rows.reduce((n, [, h]) => n + h, 0); list.getBoundingClientRect = () => ({ top: 50 });
      let y = 0; for (const [ts, h] of rows) { const at = y, card = el('div', { class: 'msg', 'data-ts': String(ts) }); card.getBoundingClientRect = () => ({ top: 50 + at - list.scrollTop, bottom: 50 + at + h - list.scrollTop }); list.append(card); y += h; }
      return list; };
    const rows = [[1, 300], [2, 500], [3, 900], [4, 700]], at = () => listOf(rows, 640);   // 340 px into message 2
    leaveReadingPlace('c', at(), true);
    const back = listOf([[1, 420], [2, 500], [3, 900], [4, 700], [5, 200]], 0);
    assert.equal(backToReadingPlace('c', back), true); assert.equal(back.scrollTop, 420 + 340);
    assert.equal(backToReadingPlace('c', at()), false, 'for this one return only');
    leaveReadingPlace('c', at(), false); assert.equal(backToReadingPlace('c', at()), false, 'no call: at its end, as before');
    leaveReadingPlace('c', listOf(rows, 1950), true); assert.equal(backToReadingPlace('c', at()), false, 'read at its end: it follows');
    leaveReadingPlace('c', at(), true); const off = at(); off.clientHeight = 0; leaveReadingPlace('c', off, true); assert.equal(backToReadingPlace('c', at()), true, 'a list no longer on screen does not undo it');
    const chat = source('js/views/chat.js').replace(/\r/g, '');
    assert.match(chat, /if \(!backToReadingPlace\(sessionId, messages\)\) messages\.scrollTop = messages\.scrollHeight;/);
    assert.match(chat, /disposed = true;\n    keepPlace\(messages\);/); assert.match(chat, /if \(messages\.dataset\.sessionId !== sessionId\) keepPlace\(messages\);\n  activeTimeline/);
  });

  // -- one jump control, and reduced motion -----------------------------------------------------------------------------------
  await check('one jump control for every chat; under reduced motion it goes at once and nothing of it moves', () => {
    const js = fs.readdirSync(path.join(root, 'static/js'), { recursive: true }).filter(f => f.endsWith('.js') && !f.startsWith('vendor'));
    const draws = js.filter(f => /['"`.]jump-latest(?![\w.-]*\.(?:js|css))/.test(source(`js/${f}`).replace(/^\s*(\/\/|\*).*$/gm, ''))).map(f => f.replaceAll('\\', '/'));
    assert.deepEqual(draws.filter(f => f !== 'jumpLatest.js' && f !== 'chatPeek.js'), [], 'only jumpLatest.js draws it (chatPeek.js hangs its card on it)');
    assert.match(source('js/jumpLatest.js'), /const smooth = !reduced\(\) && !far;\s*scroller\.scrollTo\(\{ top, behavior: smooth \? 'smooth' : 'instant' \}\)/);
    const reduce = css => { const out = []; for (const m of css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{/g)) { let depth = 1, at = m.index + m[0].length; const from = at; while (depth) { if (css[at] === '{') depth++; else if (css[at] === '}') depth--; at++; } out.push(css.slice(from, at - 1)); } return out.join('\n'); };
    const jump = reduce(source('css/jump-latest.css'));
    assert.match(jump, /\.jump-latest, \.jump-latest\.is-shown \{ transform: translate\(-50%, 0\); \}/); assert.match(jump, /\.jump-latest-face \{ transition: none; \}/); assert.match(jump, /\.jump-latest-dots i \{ animation: none; \}/);
    // Everything else on these screens that moves by itself stands still too.
    for (const file of ['chat-work.css', 'chat-working-files.css', 'chat-workspace.css', 'chat-call.css', 'side-panel.css']) {
      const css = source(`css/${file}`).replace(/\/\*[\s\S]*?\*\//g, ''), still = reduce(css);
      if (/\banimation:\s*(?!none)/.test(css)) assert.match(still, /animation: none/, `${file}: its animations stop`);
    }
    // The Workspace filling the window grows by a class its module gives only without reduced motion.
    assert.match(source('js/chatWorkspaceFill.js'), /if \(!reduced\(\)\) \{[^}]*classList\.add\('cw-growing'\)/); assert.equal(source('js/chatWorkspaceFill.js').split("add('cw-growing')").length, 2);
  });
  console.log(`PASS ${passed} checks`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
