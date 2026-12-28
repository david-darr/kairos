// The window's open tabs, live (routes plan step 2, 2026-12-09): the model (windowTabs.js) for this window, saved per
// account and per window, put back on restart, kept in step with the address (router.js), and Ctrl+Tab /
// Ctrl+Shift+Tab switching in most-recently-used order. The tab strip (T1) and the tab-count shelf (T3) draw from this
// API (windowTabStrip.js); while Ctrl is held the switcher shows (below). Each window keeps its own tabs
// (windowId); a new or restarted window starts from the account's last saved ones. Browse owns Ctrl+Tab (its own tabs),
// so these keys stand down there.
import { createTabs, safeRoute, storageKey } from './windowTabs.js';
import { onRoute, routingOn } from './router.js';
import { routeLook } from './routes.js';
import * as chatStream from './chatStream.js';
import { hasLeaveGuard, canLeaveView } from './leaveGuard.js';
import { suppressBrowser, releaseBrowser } from './browserPane.js';
import { tabIcon, STATE_WORDS, tabName } from './windowTabIcons.js';

const model = createTabs({ look: route => routeLook(route) });
let key = '', lastKey = '';
let openRoute = async () => {};  // app.js: opens an address in this window (guard asked first)
let saveTimer = null;

function save() {
  if (!key) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const saved = JSON.stringify(model.serialize());
      localStorage.setItem(key, saved);
      localStorage.setItem(lastKey, saved);   // what the next new window of this account starts from (a restart)
    } catch { /* Device storage is optional. */ }
  }, 150);
}

// The saved tabs of this account in this window, or null.
function readSaved(storeKey) {
  try { return JSON.parse(localStorage.getItem(storeKey) || 'null'); } catch { return null; }
}

// This window's own name, kept for its life (sessionStorage survives a reload, not a restart). Two windows of one
// account each keep their own tabs; a window that is new (or restarted) starts from the account's last saved tabs.
function windowId() {
  try {
    let id = sessionStorage.getItem('kairos:window-id');
    if (!/^w[a-z0-9]{6,16}$/.test(id || '')) {
      id = 'w' + Math.random().toString(36).slice(2, 12).padEnd(6, '0');
      sessionStorage.setItem('kairos:window-id', id);
    }
    return id;
  } catch { return 'main'; }
}

// Chat tabs show the working dot while their reply runs (the same signal as the sidebar's running dot).
function paintWorking() {
  for (const tab of model.list()) {
    const id = /^\/chats\/([a-f0-9]{12})(?:\?|$)/.exec(tab.route)?.[1];
    if (!id) continue;
    const working = chatStream.getInFlight(id)?.status === 'processing';
    if (working && tab.state !== 'working') model.setState(tab.id, 'working');
    else if (!working && tab.state === 'working') model.setState(tab.id, '');
  }
}

// Start for this account and window. Returns the open tab's saved address (Settings opened on its own address shows
// over it), or null.
export function initTabs({ account, windowName = windowId(), open }) {
  openRoute = open;
  key = storageKey(account, windowName);
  lastKey = storageKey(account, 'last');
  model.restore(readSaved(key) || readSaved(lastKey));
  model.onChange(save);
  // The page the window opens on is a tab of its own unless one already shows it (a reload, a restart): the saved
  // tabs stay as they were. After that, moving around moves the open tab's address.
  let first = true;
  onRoute((route, { title, titleOnly } = {}) => {
    if (titleOnly) { const tab = model.findRoute(route); if (tab) model.setTitle(tab.id, title); return; }
    if (first && model.list().length) {
      first = false;
      const shown = model.findRoute(route);
      if (shown) { model.activate(shown.id); if (title) model.setTitle(shown.id, title); }
      else model.open(route, { title });
      return;
    }
    first = false;
    model.navigate(route, { title });
  });
  chatStream.subscribeAll(paintWorking);
  return model.active()?.route || null;
}

// --- The API the tab strip and the shelf use --------------------------------------------------------------------
export const tabs = () => model.list();
export const activeTab = () => model.active();
export const onTabsChange = fn => model.onChange(fn);
export function setTabState(route, state) { const tab = model.findRoute(route); if (tab) model.setState(tab.id, state); }
export function setTabTitle(route, title) { const tab = model.findRoute(route); if (tab) model.setTitle(tab.id, title); }
export const readdressTab = (id, from, route, options) => { const tab = model.readdress(id, from, route, options); if (tab) paintWorking(); return tab; };
export function moveTab(id, index) { model.move(id, index); }
// The page on screen may ask to stay (unsaved work): asked once, before any tab changes, so a "stay" leaves the
// tabs exactly as they were. The tab being opened is made active first, so if the page redirects while opening (an
// add-on that is not installed opens the Tool Store) that tab, not the one left, takes the address it lands on.
const leaveOk = async () => !hasLeaveGuard() || await canLeaveView();
// Opens an address in a new tab (Ctrl+click, middle-click, "+" opens "/"), or switches to the tab already showing it.
export async function openTab(route = '/', { background = false } = {}) {
  const target = safeRoute(route);
  if (!target) return null;
  const existing = model.findRoute(target);
  if (existing) return background ? existing : switchToTab(existing.id);
  if (background) return model.open(target, { activate: false });
  if (!await leaveOk()) return null;
  const opened = model.open(target, { activate: true });
  await openRoute(target);
  return opened;
}
export async function switchToTab(id) {
  const tab = model.list().find(item => item.id === id);
  if (!tab) return null;
  if (model.active()?.id === id) return tab;
  if (!await leaveOk()) return null;
  model.activate(id);
  await openRoute(tab.route);
  return tab;
}
export async function closeTab(id) {
  const closing = model.active()?.id === id;
  if (closing && model.list().length > 1 && !await leaveOk()) return null;
  const next = model.close(id);
  if (next && closing) await openRoute(next.route);
  return next;
}
// Ctrl+Tab's choice without switching: step 1 is the tab used before this one; -1 the least recently used.
export const mruTarget = (step = 1) => model.mruTarget(step);

// The strip's style, T1 (browser-style tabs) or T3 (a tab count and a shelf), is layout.js tabStyle() / setTabStyle().

// --- Ctrl+Tab / Ctrl+Shift+Tab -----------------------------------------------------------------------------------
// Held Ctrl steps through the tabs most recently used first; letting go of Ctrl opens the one chosen; Escape cancels;
// W closes the chosen tab and stays open. The switcher (the tabs mock's T3 picture, 2026-12-10): a card per tab in the
// middle of the window, most recent first, the chosen one in gold. Drawn with the app's own parts, never a native list.
let cycle = null;  // { step }
function inBrowse() { return document.documentElement.dataset.appMode === 'browse'; }
const mruList = () => {
  const order = [];
  for (let step = 0; step < model.list().length; step += 1) {
    const id = model.mruTarget(step);
    if (id && !order.includes(id)) order.push(id);
  }
  return order.map(id => model.list().find(tab => tab.id === id)).filter(Boolean);
};
let switcherShown = false;
function paintSwitcher() {
  let scrim = document.getElementById('tab-switcher-scrim');
  let box = document.getElementById('tab-switcher');
  if (!cycle || model.list().length < 2) {
    scrim?.remove(); box?.remove();
    if (switcherShown) { switcherShown = false; releaseBrowser(); }
    return;
  }
  if (!box) {
    scrim = document.createElement('div');
    scrim.id = 'tab-switcher-scrim';
    scrim.className = 'wt-scrim';
    box = document.createElement('div');
    box.id = 'tab-switcher';
    box.className = 'wt-switcher';
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', 'Open tabs, most recent first');
    document.body.append(scrim, box);
  }
  if (!switcherShown) { switcherShown = true; suppressBrowser(); }
  const target = model.mruTarget(cycle.step);
  const cards = document.createElement('div');
  cards.className = 'wt-cards';
  for (const tab of mruList()) {
    const on = tab.id === target;
    const card = document.createElement('div');
    card.className = 'wt-scard' + (on ? ' is-selected' : '');
    card.setAttribute('role', 'option');
    card.setAttribute('aria-selected', String(on));
    card.dataset.tabId = tab.id;
    const thumb = document.createElement('div');
    thumb.className = 'wt-scard-thumb';
    thumb.innerHTML = tabIcon(tab.icon);
    const name = document.createElement('div');
    name.className = 'wt-scard-name';
    const icon = document.createElement('span');
    icon.className = 'wt-ico';
    icon.innerHTML = tabIcon(tab.icon);
    const label = document.createElement('span');
    label.textContent = tabName(tab);
    name.append(icon, label);
    const address = document.createElement('small');
    address.className = 'wt-addr';
    address.textContent = tab.route;
    card.append(thumb, name, address);
    if (tab.state) { const dot = document.createElement('i'); dot.className = 'wt-scard-dot'; dot.dataset.state = tab.state; card.append(dot); }
    card.setAttribute('aria-label', tabName(tab) + (STATE_WORDS[tab.state] ? `, ${STATE_WORDS[tab.state].toLowerCase()}` : ''));
    // A click opens that tab (the pointer works too while Ctrl is held).
    card.addEventListener('pointerdown', event => { event.preventDefault(); const chosen = tab.id; cycle = null; paintSwitcher(); switchToTab(chosen).catch(() => {}); });
    cards.append(card);
  }
  const foot = document.createElement('div');
  foot.className = 'wt-sfoot';
  const kbd = text => { const k = document.createElement('kbd'); k.textContent = text; return k; };
  const left = document.createElement('span');
  left.append('Most recent first. Hold ', kbd('Ctrl'), ' and press ', kbd('Tab'), ' to move, let go to open.');
  const right = document.createElement('span');
  right.append(kbd('W'), ' closes the selected tab');
  foot.append(left, right);
  box.replaceChildren(cards, foot);
  box.querySelector('.wt-scard.is-selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function endCycle(commit) {
  const chosen = cycle && commit ? model.mruTarget(cycle.step) : null;
  cycle = null;
  paintSwitcher();
  if (chosen) switchToTab(chosen).catch(error => console.error('Tab switch failed', error));
}
// W while the switcher shows: the chosen tab closes (never the last one); the switcher stays on the next one.
async function closeChosen() {
  const id = model.mruTarget(cycle.step);
  if (!id) return;
  // closeTab asks the leave question itself when the open tab closes.
  const next = await closeTab(id);
  if (!cycle) return;
  if (model.list().length < 2) { endCycle(false); return; }
  cycle.step = Math.min(cycle.step, model.list().length - 1) || 1;
  if (next && model.active()?.id !== next.id) cycle.step = 1;
  paintSwitcher();
}
// What the keys mean, for tests and the strip's own handlers.
export function cycleKey({ key, ctrlKey, metaKey, shiftKey }) {
  if (!(ctrlKey || metaKey) || key !== 'Tab') return null;
  return shiftKey ? -1 : 1;
}
let keysInstalled = false;
export function installTabKeys() {
  if (keysInstalled) return;
  keysInstalled = true;
  window.addEventListener('keydown', event => {
    if (cycle && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); endCycle(false); return; }
    if (cycle && (event.key === 'w' || event.key === 'W') && !event.altKey) { event.preventDefault(); event.stopPropagation(); closeChosen(); return; }
    const direction = cycleKey(event);
    if (!direction || inBrowse() || model.list().length < 2) return;
    event.preventDefault();
    event.stopPropagation();
    if (!cycle) cycle = { step: 0 };
    // MRU order: the open tab is step 0, so the first Ctrl+Tab lands on step 1 and Ctrl+Shift+Tab on the last.
    const order = model.list().length;
    cycle.step = ((cycle.step + direction) % order + order) % order;
    paintSwitcher();
  }, true);
  window.addEventListener('keyup', event => { if (cycle && (event.key === 'Control' || event.key === 'Meta')) endCycle(true); }, true);
  window.addEventListener('blur', () => { if (cycle) endCycle(false); });
}
// Is the switcher showing (checks, and the Go to box stands down while it does).
export const switcherOpen = () => !!cycle;

// --- Go to (goToBox.js) ---------------------------------------------------------------------------------------------
// Opens an address in the open tab (a plain Enter in the Go to box), or switches to the tab already showing it.
export async function goToRoute(route) {
  const target = safeRoute(route);
  if (!target) return null;
  const existing = model.findRoute(target);
  if (existing) return switchToTab(existing.id);
  if (!await leaveOk()) return null;
  await openRoute(target);
  return model.active();
}

export const tabsEnabled = () => routingOn;
