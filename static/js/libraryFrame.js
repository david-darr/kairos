// The Library's frame (Library Redesign build spec 2.1 and 2.2, phase 2, 2026-12-10): the flat header (a serif
// "Library", search and Create), the quiet section tabs with the sliding gold underline (Overview, Vault, Makes,
// Files & sources), and the Library tab strip of open items under them, shaped like the top bar's tabs. views/library.js
// builds one per page it draws; the strip reads the account's Library tabs (libraryTabs.js).
//
// Every control is a Kairos part from libraryControls.js (scripts/library-controls-checks.cjs scans this file).
import { api, el } from './api.js';
import { ICONS } from './icons.js';
import { openMenu } from './botsUi.js';
import { iconButton, textButton, underlineTabs, libraryTabStrip, contextMenu, openPopover, textField, spinner } from './libraryControls.js';
import { persistedLibraryTabs, KIND_ICON } from './libraryTabs.js';
import { loadMakes } from './makesGallery.js';

export const SECTIONS = [
  { id: 'overview', text: 'Overview' },
  { id: 'vault', text: 'Vault' },
  { id: 'makes', text: 'Makes' },
  { id: 'sources', text: 'Files & sources' },
];
// Which section tab an address's section sits under.
export function sectionTab(section) {
  if (section === 'vault') return 'vault';
  if (section === 'makes' || section === 'designs') return 'makes';
  if (['sources', 'documents', 'google', 'microsoft'].includes(section)) return 'sources';
  return 'overview';
}

const icon = (name, cls = 'lib-icon') => {
  const span = el('span', { class: cls, 'aria-hidden': 'true' });
  span.insertAdjacentHTML('beforeend', ICONS[name] || '');
  return span;
};
export { icon as libraryIcon };

// -- The account's Library tabs -------------------------------------------------------------------------------------
let model = null;
let modelFor = '';
let whoPromise = null;
let flushHooked = false;
// A failed read is not cached: the next render asks again instead of keeping this session's tabs under 'local'.
const who = () => (whoPromise ||= api('/api/auth/status', { toast: false }).then(s => s?.username || 'local')
  .catch(() => { whoPromise = null; return 'local'; }));

// The Library tabs of the signed-in account, put back from the last session (spec 2.2: remembered across restarts).
export async function libraryTabs() {
  const account = await who();
  if (!model || modelFor !== account) {
    model = persistedLibraryTabs(account);
    modelFor = account;
    model.onChange(() => paintStrips());
    if (!flushHooked) { flushHooked = true; addEventListener('pagehide', () => model?.flush?.()); }
    pruneGone(model);
  }
  return model;
}
// Forget the cached account (a sign-out or account switch reloads the page; tests call this).
// The signed-in account's name (or 'local'): what the Library keeps per account (tabs, the Vault's pane widths).
export const libraryAccount = () => who();
export function resetLibraryTabs() { model?.flush?.(); model = null; modelFor = ''; whoPromise = null; }

// A tab whose item no longer exists is dropped quietly on load (spec 2.2, question 2). Only the sources the open tabs
// need are read; a source that fails to answer drops nothing.
async function pruneGone(tabs) {
  const kinds = new Set(tabs.list().map(tab => tab.kind));
  if (!kinds.size) return;
  const read = (need, load) => need ? load().then(value => ({ ok: true, value }), () => ({ ok: false })) : Promise.resolve({ ok: false });
  const [graph, makes, docs, files, google] = await Promise.all([
    read(kinds.has('note'), () => api('/api/vault/graph', { toast: false })),
    read(kinds.has('make') || kinds.has('design'), () => loadMakes()),
    read(kinds.has('doc'), () => api('/api/documents', { toast: false })),
    read(kinds.has('file'), () => api('/api/chat/files/library', { toast: false })),
    read(kinds.has('drive'), () => api('/api/google/status', { toast: false })),
  ]);
  const notes = graph.ok ? new Set((graph.value?.nodes || []).filter(n => n.type !== 'folder').map(n => n.id)) : null;
  const madeIds = makes.ok ? new Set(makes.value.items.map(item => `${item.kind === 'design' ? 'design' : 'make'}:${item.id}`)) : null;
  // Each kind is checked only against its own source: one that failed this time drops nothing.
  const makesKnown = !!(madeIds && makes.value.makesOk), designsKnown = !!(madeIds && makes.value.designsOk);
  const docIds = docs.ok && Array.isArray(docs.value) ? new Set(docs.value.map(d => d.id)) : null;
  const fileKeys = files.ok && Array.isArray(files.value)
    ? new Set(files.value.flatMap(group => (group.files || []).filter(f => f.exists !== false).map(f => `${group.session_id}/${f.name}`))) : null;
  const driveOn = google.ok ? !!(google.value?.configured && google.value?.connected) : null;
  tabs.prune(tab => {
    if (tab.kind === 'note' && notes) return notes.has(tab.ref.vaultPath);
    if (tab.kind === 'make' && makesKnown) return madeIds.has(`make:${tab.ref.makeId}`);
    if (tab.kind === 'design' && designsKnown) return madeIds.has(`design:${tab.ref.designId}`);
    if (tab.kind === 'doc' && docIds) return docIds.has(tab.ref.docId);
    if (tab.kind === 'file' && fileKeys) return fileKeys.has(`${tab.ref.chatId}/${tab.ref.fileName}`);
    if (tab.kind === 'drive' && driveOn !== null) return driveOn;
    return true;
  });
}

// Every strip on the page follows the model (a tab retitled, pruned or closed elsewhere).
const strips = new Set();
const sectionRows = new Set();
// A frame that is no longer on the page leaves the registry (its strip stops watching its size); the page draws a new frame on every
// move, so without this each old one would stay referenced with its closures until a refused leave looked it over.
function pruneFrames() {
  for (const strip of [...strips]) if (!strip.isConnected) { strips.delete(strip); strip.dispose?.(); }
  for (const row of [...sectionRows]) if (!row.isConnected) sectionRows.delete(row);
}
// Each time Library opens it takes an epoch; the frames it draws carry it, so closing it (even late, after the next opening
// started) lets go of its own frames only.
let epoch = 0, epochNow = 0;
export const beginFrames = () => (epochNow = ++epoch);
export function disposeFrame(owner) {
  for (const strip of [...strips]) if (strip._epoch === owner) { strips.delete(strip); strip.dispose?.(); }
  for (const row of [...sectionRows]) if (row._epoch === owner) sectionRows.delete(row);
}
export const frameCounts = () => ({ strips: strips.size, sections: sectionRows.size });
const stripTabs = tabs => tabs.map(tab => ({ id: tab.key, title: tab.title, iconName: tab.icon || KIND_ICON[tab.kind], kind: tab.kind }));
// A leave that was cancelled (an unsaved change kept): the section tabs and strips show what is still on screen.
export function resyncFrame() {
  paintStrips();
  for (const row of [...sectionRows]) {
    if (!row.isConnected) { sectionRows.delete(row); continue; }
    row.setValue(`library-${row.dataset.current}`);
  }
}
function paintStrips() {
  for (const strip of [...strips]) {
    if (!strip.isConnected) { strips.delete(strip); continue; }
    if (!model) continue;
    strip.setTabs(stripTabs(model.list()), model.activeKey());
    strip.hidden = !model.list().length;
  }
}

// -- Header --------------------------------------------------------------------------------------------------------
// The flat header: a serif title and, on the right, search and Create. `sub` is the line the phone keeps under it.
function header({ sub, onSearch, createItems }) {
  const search = iconButton({ iconName: 'search', label: 'Search the Library', className: 'lib-head-search', onClick: () => onSearch?.(search) });
  search.setAttribute('aria-haspopup', 'dialog');
  search.setAttribute('aria-expanded', 'false');
  const create = textButton({ label: 'Create', kind: 'primary', iconName: 'plus' });
  create.classList.add('lib-head-create');
  create.setAttribute('aria-haspopup', 'menu');
  create.setAttribute('aria-expanded', 'false');
  create.addEventListener('click', () => openMenu(create, createItems(), { align: 'end', className: 'kc-menu' }));
  create.addEventListener('keydown', event => { if (event.key === 'ArrowDown') { event.preventDefault(); create.click(); } });
  return el('div', { class: 'view-header library-head' }, [
    el('div', { class: 'library-head-title' }, [el('h2', { text: 'Library' }), el('div', { class: 'sub', text: sub })]),
    el('div', { class: 'library-head-actions' }, [search, create]),
  ]);
}

// -- The frame -------------------------------------------------------------------------------------------------------
// current: the address's section; tabs: the Library tabs model; activeKey: the open item's tab, or null on a section page.
// nav: { section(id), openTab(key), closeTab(key, wasActive), search(anchor) , create() -> menu items }.
// Returns [header, nav] for the views to place, as libraryChrome did.
export function buildFrame({ current, sub, tabs, nav, phoneChips }) {
  pruneFrames();
  const head = header({ sub, onSearch: anchor => openLibrarySearch(anchor, nav), createItems: nav.createItems });
  const sectionTabs = underlineTabs({ label: 'Library sections', value: sectionTab(current), tabs: SECTIONS.map(s => ({ id: `library-${s.id}`, text: s.text }))
    .map(t => t), onChange: id => nav.section(id.replace(/^library-/, '')) });
  sectionTabs.classList.add('library-sections');
  sectionTabs.setValue(`library-${sectionTab(current)}`);
  sectionTabs.dataset.current = sectionTab(current);
  sectionTabs._epoch = epochNow; sectionRows.add(sectionTabs);
  [...sectionTabs.querySelectorAll('.kc-tab')].forEach((button, index) => { button.dataset.librarySection = SECTIONS[index].id; });
  // Clicking the section you are in (while an item is open) goes back to that section's page: underlineTabs reports
  // every click, the selected tab's too.
  const list = tabs.list();
  const strip = libraryTabStrip({ label: 'Open in Library', tabs: stripTabs(list), active: tabs.activeKey(),
    onSelect: key => nav.openTab(key),
    onClose: key => nav.closeTab(key),
    onReorder: keys => tabs.reorder(keys) });
  strip.classList.add('library-tabstrip');
  strip.hidden = !list.length;
  strip._epoch = epochNow; strips.add(strip);
  // Right-click (or Shift+F10) on a tab: close it, the others, or the ones to its right.
  contextMenu(strip, event => {
    const node = event.target.closest?.('.kc-libtab');
    if (!node) return null;
    const key = node.dataset.tabId;
    const keys = tabs.list().map(t => t.key);
    const at = keys.indexOf(key);
    return [
      { label: 'Close', iconName: 'close', onSelect: () => nav.closeTab(key) },
      { label: 'Close other tabs', disabled: keys.length < 2, onSelect: () => nav.closeTabs(keys.filter(k => k !== key)) },
      { label: 'Close tabs to the right', disabled: at === keys.length - 1, onSelect: () => nav.closeTabs(keys.slice(at + 1)) },
    ];
  });
  const row = el('div', { class: 'library-frame-nav' }, [sectionTabs, strip, phoneChips].filter(Boolean));
  return [head, row];
}

// -- Search ------------------------------------------------------------------------------------------------------------
// One field over the whole Library: notes, makes and designs, documents and files from chats. A result opens as a tab.
let index = null, indexAt = 0;
export async function libraryIndex({ fresh = false } = {}) {
  if (!fresh && index && Date.now() - indexAt < 15000) return index;
  const settled = await Promise.allSettled([api('/api/documents', { toast: false }), loadMakes(), api('/api/vault/graph', { toast: false }),
    api('/api/chat/files/library', { toast: false }), api('/api/google/status', { toast: false })]);
  const value = i => settled[i].status === 'fulfilled' ? settled[i].value : null;
  const docs = Array.isArray(value(0)) ? value(0) : [];
  const makes = value(1)?.items || [];
  const graph = value(2);
  const groups = Array.isArray(value(3)) ? value(3) : [];
  index = {
    docs, makes, graph, groups, google: value(4), render: !!value(1)?.render,
    notes: (graph?.nodes || []).filter(n => n.type !== 'folder'),
    failed: { docs: !Array.isArray(value(0)), makes: !value(1), graph: !graph, groups: !Array.isArray(value(3)), google: !value(4) },
  };
  indexAt = Date.now();
  return index;
}
export function forgetLibraryIndex() { index = null; }

// What the search and "Jump back in" list: one row per item with how to open it as a tab.
export function libraryItems(data, limit = 0) {
  const made = data.makes.map(m => ({ kind: m.kind === 'design' ? 'design' : 'make', title: m.title, time: m.updated || 0,
    meta: m.kind === 'design' ? 'Design' : `${({ app: 'App', document: 'Document', diagram: 'Diagram', code: 'Code' })[m.kind] || 'Make'}`,
    ref: m.kind === 'design' ? { designId: m.id } : { makeId: m.id }, icon: m.kind === 'design' ? 'design' : m.kind === 'document' ? 'file' : m.kind === 'app' ? 'app' : m.kind === 'diagram' ? 'diagram' : 'code' }));
  const notes = data.notes.map(n => ({ kind: 'note', title: n.name || n.id, time: n.mtime || 0, meta: 'Vault note', ref: { vaultPath: n.id }, icon: 'notes' }));
  const docs = data.docs.map(d => ({ kind: 'doc', title: d.title || 'Untitled', time: d.updated_at || 0, meta: 'Document', ref: { docId: d.id }, icon: 'file' }));
  // A file is a tab only in a chat with a Kairos id (libraryTabs.js); others are not listed here.
  const files = data.groups.filter(g => /^[a-f0-9]{12}$/.test(g.session_id || '')).flatMap(g => (g.files || []).filter(f => f.exists !== false).map(f => ({ kind: 'file', title: f.name, time: f.mtime || 0,
    meta: `From ${g.title || 'a chat'}`, ref: { chatId: g.session_id, fileName: f.name }, icon: /\.(png|jpe?g|gif|webp|svg)$/i.test(f.name) ? 'image' : 'file' })));
  const all = [...made, ...notes, ...docs, ...files];
  if (!limit) return all.sort((a, b) => b.time - a.time);
  // The newest few in one pass, without sorting the whole Library (same order a full sort gives, ties keep their listed order).
  const top = [];
  for (const item of all) {
    if (top.length === limit && !(item.time - top[limit - 1].time > 0)) continue;
    let at = top.length;
    while (at > 0 && item.time - top[at - 1].time > 0) at--;
    top.splice(at, 0, item);
    if (top.length > limit) top.pop();
  }
  return top;
}

export function openLibrarySearch(anchor, nav) {
  const field = textField({ label: 'Search the Library', placeholder: 'Search notes, makes and files', search: true });
  const results = el('div', { class: 'lib-search-results', role: 'listbox', 'aria-label': 'Results' });
  const status = el('p', { class: 'lib-search-status', role: 'status' }, [spinner('Loading the Library')]);
  const body = el('div', { class: 'lib-search' }, [field, status, results]);
  const pop = openPopover(anchor, body, { label: 'Search the Library', align: 'end', className: 'lib-search-pop' });
  let items = [];
  let picked = 0;
  const draw = () => {
    const query = field.value.trim().toLocaleLowerCase();
    const shown = items.filter(item => !query || (item.hay ??= `${item.title} ${item.meta}`.toLocaleLowerCase()).includes(query)).slice(0, query ? 30 : 8);
    picked = Math.min(picked, Math.max(0, shown.length - 1));
    status.textContent = shown.length ? (query ? '' : 'Recent') : query ? 'Nothing matches.' : 'The Library is empty.';
    results.replaceChildren(...shown.map((item, i) => {
      const row = el('button', { type: 'button', role: 'option', id: `lib-search-option-${i}`, class: 'lib-search-row', 'aria-selected': String(i === picked), tabindex: '-1' }, [
        icon(item.icon, 'lib-row-icon'), el('span', { class: 'lib-row-copy' }, [el('strong', { text: item.title }), el('small', { text: item.meta })])]);
      row.addEventListener('click', () => { pop.close(); nav.open(item); });
      return row;
    }));
    activeRow();
  };
  // Focus stays in the field; the highlighted result is announced through aria-activedescendant.
  const activeRow = () => {
    const row = results.children[picked];
    if (row) field.input.setAttribute('aria-activedescendant', row.id); else field.input.removeAttribute('aria-activedescendant');
  };
  field.input.addEventListener('input', () => { picked = 0; draw(); });
  field.input.addEventListener('keydown', event => {
    const rows = [...results.children];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!rows.length) return;
      picked = (picked + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === picked)));
      rows[picked].scrollIntoView({ block: 'nearest' });
      activeRow();
    } else if (event.key === 'Enter' && rows[picked]) { event.preventDefault(); rows[picked].click(); }
  });
  field.input.setAttribute('aria-controls', 'lib-search-results');
  results.id = 'lib-search-results';
  field.input.focus();
  libraryIndex().then(data => { items = libraryItems(data); draw(); }, () => { status.textContent = 'The Library could not load.'; });
  return pop;
}
