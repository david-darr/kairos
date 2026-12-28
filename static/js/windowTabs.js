// A window's open tabs (routes plan step 2, 2026-12-09): the model under the tab strip. Pure, no DOM: Node tests it
// (scripts/test_window_tabs.cjs). tabSwitcher.js keeps one per window, saves it per account and window, and drives it.
//
// A tab is an address plus how it looks: { id, route, title, icon, state }. `state` is the strip's dot: 'working',
// 'attention' or ''. The model keeps the order (the strip's left to right), the open tab, and the most recently used
// order for Ctrl+Tab. Saved as { v: 1, tabs: [{ route, title, icon }], active } under `kairos:tabs:<account>:<window>`.
import { routeKey } from './routes.js';

export const STORAGE_VERSION = 1;
export const MAX_TABS = 40;
const STATES = new Set(['working', 'attention', '']);
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
// An address the model accepts: this app's own path and query, nothing else (no origin, no "//", no backslash).
export function safeRoute(route) {
  if (typeof route !== 'string' || route.length > 600 || !route.startsWith('/') || route.startsWith('//') || /[\\\s\0]/.test(route)) return null;
  const key = routeKey(route);
  return key && key.startsWith('/') && !key.startsWith('//') ? key : null;
}
export const storageKey = (account, windowName = 'main') =>
  `kairos:tabs:${String(account || 'local').slice(0, 120)}:${String(windowName || 'main').slice(0, 40)}`;

export function createTabs({ look = () => ({ label: '', icon: '' }), newId } = {}) {
  let tabs = [];
  let active = null;
  let mru = [];      // ids, most recent first
  let counter = 0;
  const listeners = new Set();
  const makeId = newId || (() => `t${Date.now().toString(36)}${(++counter).toString(36)}`);
  const changed = () => { for (const fn of [...listeners]) { try { fn(snapshot()); } catch { /* a listener's fault is its own */ } } };
  const find = id => tabs.find(tab => tab.id === id) || null;
  const touch = id => { mru = [id, ...mru.filter(other => other !== id)]; };
  function make(route, { title, icon } = {}) {
    const shown = look(route) || {};
    return { id: makeId(), route, title: text(title, 200) || shown.label || '', icon: text(icon, 40) || shown.icon || '', state: '' };
  }
  function snapshot() {
    return { tabs: tabs.map(tab => ({ ...tab })), active, mru: mru.slice() };
  }

  const api = {
    list: () => tabs.map(tab => ({ ...tab })),
    active: () => (active && find(active) ? { ...find(active) } : null),
    snapshot,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    findRoute(route) { const key = safeRoute(route); return key ? (tabs.find(tab => tab.route === key) || null) : null; },
    // Opens a tab on an address, after the open one (or switches to the tab already showing it: one item, one tab).
    open(route, { activate = true, title, icon, after = active } = {}) {
      const key = safeRoute(route);
      if (!key) return null;
      const existing = tabs.find(tab => tab.route === key);
      if (existing) { if (activate) api.activate(existing.id); return { ...existing }; }
      if (tabs.length >= MAX_TABS) return null;
      const tab = make(key, { title, icon });
      const at = tabs.findIndex(other => other.id === after);
      tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab);
      if (activate || !active) { active = tab.id; touch(tab.id); } else mru.push(tab.id);
      changed();
      return { ...tab };
    },
    // The open tab moved to another address (navigation inside a tab replaces its route). With no tab yet, one opens.
    // If another tab already shows that address, that tab becomes the open one and this one keeps its own.
    navigate(route, { title, icon } = {}) {
      const key = safeRoute(route);
      if (!key) return null;
      const current = find(active);
      if (!current) return api.open(key, { title, icon });
      if (current.route === key) { if (title) api.setTitle(current.id, title); return { ...current }; }
      const other = tabs.find(tab => tab.route === key);
      if (other) { api.activate(other.id); if (title) api.setTitle(other.id, title); return { ...other }; }
      const shown = look(key) || {};
      Object.assign(current, { route: key, title: text(title, 200) || shown.label || '', icon: text(icon, 40) || shown.icon || '', state: '' });
      changed();
      return { ...current };
    },
    // A tab that is not the open one goes on to an address of its own: the chat a message sent from it has made (views/chat.js). Only
    // while it still is where it was (`from`), and no other tab shows that address.
    readdress(id, from, route, { title } = {}) {
      const tab = find(id), key = safeRoute(route);
      if (!tab || !key || id === active || tab.route !== from || tabs.some(other => other.route === key)) return null;
      const shown = look(key) || {};
      Object.assign(tab, { route: key, title: text(title, 200) || shown.label || '', icon: shown.icon || '', state: '' });
      changed();
      return { ...tab };
    },
    activate(id) {
      if (!find(id)) return null;
      const moved = active !== id;
      active = id; touch(id);
      if (moved) changed();
      return { ...find(id) };
    },
    // Closes a tab. The next open one is the most recently used of the rest (as browsers do). Never closes the last tab.
    close(id) {
      const at = tabs.findIndex(tab => tab.id === id);
      if (at < 0 || tabs.length < 2) return null;
      tabs.splice(at, 1);
      mru = mru.filter(other => other !== id);
      if (active === id) { active = mru.find(other => find(other)) || tabs[Math.min(at, tabs.length - 1)].id; touch(active); }
      changed();
      return api.active();
    },
    move(id, index) {
      const at = tabs.findIndex(tab => tab.id === id);
      if (at < 0) return;
      const [tab] = tabs.splice(at, 1);
      tabs.splice(Math.max(0, Math.min(tabs.length, Number(index) || 0)), 0, tab);
      changed();
    },
    setTitle(id, title) { const tab = find(id); const next = text(title, 200); if (tab && next && tab.title !== next) { tab.title = next; changed(); } },
    setState(id, state) { const tab = find(id); if (tab && STATES.has(state) && tab.state !== state) { tab.state = state; changed(); } },
    // Ctrl+Tab: the tab used before the open one (step 1 back), or further back while the switcher is held (step 2, 3, ...).
    // Negative steps go the other way round the same order. Returns the tab id, or null with fewer than two tabs.
    mruTarget(step = 1) {
      const order = mru.filter(id => find(id)).concat(tabs.map(tab => tab.id).filter(id => !mru.includes(id)));
      if (order.length < 2) return null;
      const n = order.length;
      return order[((step % n) + n) % n];
    },
    // What is saved: addresses, titles and icons, the open tab by index. No state dots, no ids.
    serialize() {
      const index = tabs.findIndex(tab => tab.id === active);
      return { v: STORAGE_VERSION, tabs: tabs.map(({ route, title, icon }) => ({ route, title, icon })), active: index < 0 ? 0 : index,
        mru: mru.map(id => tabs.findIndex(tab => tab.id === id)).filter(i => i >= 0) };
    },
    // Puts back what serialize() saved; anything malformed is dropped, never trusted. Returns whether anything came back.
    restore(saved) {
      tabs = []; active = null; mru = [];
      if (!saved || typeof saved !== 'object' || saved.v !== STORAGE_VERSION || !Array.isArray(saved.tabs)) { changed(); return false; }
      const seen = new Set();
      const kept = [];
      saved.tabs.slice(0, MAX_TABS).forEach((entry, index) => {
        const key = safeRoute(entry?.route);
        if (!key || seen.has(key)) return;
        seen.add(key);
        kept.push([index, make(key, { title: entry.title, icon: entry.icon })]);
      });
      tabs = kept.map(([, tab]) => tab);
      const byIndex = new Map(kept.map(([index, tab]) => [index, tab.id]));
      const wanted = Number.isInteger(saved.active) ? byIndex.get(saved.active) : undefined;
      active = wanted || tabs[0]?.id || null;
      mru = (Array.isArray(saved.mru) ? saved.mru : []).map(index => byIndex.get(index)).filter(Boolean);
      if (active) touch(active);
      changed();
      return tabs.length > 0;
    },
  };
  return api;
}
