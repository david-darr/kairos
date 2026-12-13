// The Library's own tabs (Library Redesign build spec 2.2, phase 2, 2026-12-10): the open items under the section tabs.
// Separate from the window's tabs (windowTabs.js, tabSwitcher.js): a Library tab is an item inside the Library page,
// never a window tab, and adds no keyboard shortcut. Pure, no DOM: Node tests it (scripts/test_library_tabs.cjs).
//
// A tab is { key, kind, title, ref }:
//   kind  'note' (a Vault note), 'make', 'design', 'drive' (a Google Drive file), 'file' (a file a chat made or was sent),
//         'doc' (a Library document);
//   ref   the item's own ids, which are also its address's options (routes.js formatRoute('library', ...));
//   key   kind plus ids, so one item has one tab.
// The order is the strip's left to right; `active` is the open item, or null while a section page shows. Saved per
// account (David, 2026-12-10: "Remember across restarts") as { v: 1, tabs: [{ kind, title, ref }], active } under
// `kairos:library-tabs:<account>`. A tab whose item is gone is dropped on load (prune).

export const STORAGE_VERSION = 1;
export const MAX_TABS = 24;
const ID12 = /^[a-f0-9]{12}$/;
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
// Each kind: its ids, checked, and the section it belongs to.
const KINDS = {
  note: { section: 'vault', ref: r => typeof r.vaultPath === 'string' && r.vaultPath && r.vaultPath.length <= 400 && !/[\0\\]/.test(r.vaultPath) ? { vaultPath: r.vaultPath } : null },
  make: { section: 'makes', ref: r => ID12.test(r.makeId || '') ? { makeId: r.makeId } : null },
  design: { section: 'makes', ref: r => ID12.test(r.designId || '') ? { designId: r.designId } : null },
  drive: { section: 'sources', ref: r => /^[A-Za-z0-9_-]{1,160}$/.test(r.driveId || '') ? { driveId: r.driveId } : null },
  file: { section: 'sources', ref: r => ID12.test(r.chatId || '') && typeof r.fileName === 'string' && /^[^\0/\\]{1,200}$/.test(r.fileName) ? { chatId: r.chatId, fileName: r.fileName } : null },
  doc: { section: 'sources', ref: r => ID12.test(r.docId || '') ? { docId: r.docId } : null },
};
export const KIND_ICON = { note: 'notes', make: 'make', design: 'design', drive: 'drive', file: 'file', doc: 'file' };
// A tab may name a finer icon than its kind's (a make's type: an app, a diagram, code), as the mock's tabs do.
const ICON_NAMES = new Set(['notes', 'make', 'design', 'drive', 'file', 'image', 'app', 'diagram', 'code']);
const iconOf = value => ICON_NAMES.has(value) ? value : undefined;

export const storageKey = account => `kairos:library-tabs:${String(account || 'local').slice(0, 120)}`;
export const sectionOf = kind => KINDS[kind]?.section || 'overview';

// A tab from what a caller or the saved list gives, or null when its kind or ids are not ones we know.
export function makeTab({ kind, title, ref, icon } = {}) {
  const spec = KINDS[kind];
  const clean = spec && ref && typeof ref === 'object' ? spec.ref(ref) : null;
  if (!clean) return null;
  const key = `${kind}:${Object.values(clean).join('/')}`;
  const tab = { key, kind, title: text(title, 200) || 'Untitled', ref: clean };
  if (iconOf(icon)) tab.icon = icon;
  return tab;
}

// The options routes.js formats into the tab's address.
export function routeOptions(tab) {
  if (!tab) return null;
  if (tab.kind === 'make') return { section: 'makes', makeId: tab.ref.makeId };
  if (tab.kind === 'design') return { section: 'designs', designId: tab.ref.designId };
  if (tab.kind === 'doc') return { section: 'documents', docId: tab.ref.docId };
  return { section: sectionOf(tab.kind), ...tab.ref };
}

export function createLibraryTabs() {
  let tabs = [];
  let active = null;
  const listeners = new Set();
  const changed = () => { for (const fn of [...listeners]) { try { fn(api.snapshot()); } catch { /* a listener's fault is its own */ } } };
  const find = key => tabs.find(tab => tab.key === key) || null;
  const copy = tab => tab ? { ...tab, ref: { ...tab.ref } } : null;

  const api = {
    list: () => tabs.map(copy),
    active: () => copy(find(active)),
    activeKey: () => (find(active) ? active : null),
    snapshot: () => ({ tabs: tabs.map(copy), active: find(active) ? active : null }),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // Opens an item's tab after the open one, or makes its existing tab the open one. One item, one tab.
    open(item, { activate = true } = {}) {
      const tab = makeTab(item);
      if (!tab) return null;
      const existing = find(tab.key);
      if (existing) {
        const retitled = (tab.title !== 'Untitled' && existing.title !== tab.title) || (tab.icon && existing.icon !== tab.icon);
        if (retitled) Object.assign(existing, tab.title !== 'Untitled' ? { title: tab.title } : {}, tab.icon ? { icon: tab.icon } : {});
        if (activate && active !== existing.key) { active = existing.key; changed(); } else if (retitled) changed();
        return copy(existing);
      }
      if (tabs.length >= MAX_TABS) {
        // The oldest tab that is not the open one makes room, as a browser's tab limit would not: the strip stays usable.
        const drop = tabs.findIndex(other => other.key !== active);
        if (drop < 0) return null;
        tabs.splice(drop, 1);
      }
      const at = tabs.findIndex(other => other.key === active);
      tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab);
      if (activate) active = tab.key;
      changed();
      return copy(tab);
    },
    activate(key) {
      if (key !== null && !find(key)) return null;
      if (active === key) return api.active();
      active = key;
      changed();
      return api.active();
    },
    // No open item: a section page shows. The tabs stay.
    deactivate() { if (active !== null) { active = null; changed(); } },
    // Closes a tab. When it was the open one, its right-hand neighbour (or left) opens; returns that tab or null.
    close(key) {
      const at = tabs.findIndex(tab => tab.key === key);
      if (at < 0) return null;
      tabs.splice(at, 1);
      if (active === key) active = (tabs[at] || tabs[at - 1])?.key ?? null;
      changed();
      return api.active();
    },
    // The strip's new order, as keys. Unknown keys are ignored; tabs left out keep their place at the end.
    reorder(keys) {
      const wanted = keys.map(find).filter(Boolean);
      const rest = tabs.filter(tab => !wanted.includes(tab));
      const next = [...new Set([...wanted, ...rest])];
      if (next.every((tab, i) => tab === tabs[i])) return;
      tabs = next;
      changed();
    },
    setTitle(key, title) {
      const tab = find(key);
      const next = text(title, 200);
      if (!tab || !next || tab.title === next) return;
      Object.assign(tab, { title: next });
      changed();
    },
    setIcon(key, icon) {
      const tab = find(key);
      if (!tab || !iconOf(icon) || tab.icon === icon) return;
      tab.icon = icon;
      changed();
    },
    // Drops the tabs `keep(tab)` says are gone (a deleted note or make, a disconnected Drive). Quietly, on load.
    prune(keep) {
      const before = tabs.length;
      tabs = tabs.filter(tab => { try { return keep(copy(tab)) !== false; } catch { return true; } });
      if (tabs.length === before) return 0;
      if (!find(active)) active = null;
      changed();
      return before - tabs.length;
    },
    serialize: () => ({ v: STORAGE_VERSION, tabs: tabs.map(tab => ({ kind: tab.kind, title: tab.title, ref: { ...tab.ref }, ...(tab.icon ? { icon: tab.icon } : {}) })), active: find(active) ? active : null }),
    // Puts back a saved list. Anything malformed is skipped; an unknown version starts empty.
    restore(saved) {
      tabs = []; active = null;
      if (saved && saved.v === STORAGE_VERSION && Array.isArray(saved.tabs)) {
        for (const item of saved.tabs.slice(0, MAX_TABS)) {
          const tab = makeTab(item);
          if (tab && !find(tab.key)) tabs.push(tab);
        }
        if (typeof saved.active === 'string' && find(saved.active)) active = saved.active;
      }
      changed();
    },
  };
  return api;
}

// The model for one account, saved to `storage` (localStorage) a moment after each change. Returns the model.
export function persistedLibraryTabs(account, storage = globalThis.localStorage, { delay = 120 } = {}) {
  const model = createLibraryTabs();
  const key = storageKey(account);
  try { model.restore(JSON.parse(storage?.getItem(key) || 'null')); } catch { model.restore(null); }
  let timer = null;
  const write = () => { try { storage?.setItem(key, JSON.stringify(model.serialize())); } catch { /* Device storage is optional. */ } };
  model.onChange(() => {
    if (!delay) { write(); return; }
    clearTimeout(timer);
    timer = setTimeout(write, delay);
  });
  model.flush = () => { clearTimeout(timer); write(); };
  model.account = account;
  return model;
}
