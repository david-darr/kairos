// The window's open tabs, drawn (2026-12-10; David chose T1 on 2026-12-09, the tabs mock in Documents\Kairos Media\
// desktop-tabs-mock): the tabs in the desktop app's top bar, from the model tabSwitcher.js keeps.
//
//  - T1 (layout.js tabStyle() 't1', the default): browser-style tabs. Each is an icon and a name; the open tab is cut out of
//    the bar and joins the page below without a seam; close on hover and on the open tab, middle-click closes, drag to
//    reorder (the tab lifts, a gold caret shows where it lands). Tabs shrink from 200 px; when they would go under 96 px
//    the rest fold into "N more", a list with each tab's address. At least 48 px of the bar stays empty to drag the window.
//  - T3 ('t3'): the bar stays as it was (the page's name) with a count of open tabs; the count opens the shelf: every open
//    tab with its address, drag to reorder, close, New tab and Go to.
//
// Where it sits: on a chat or the New chat screen the chat's header is the top bar (redesignChat.js .rd-bar-lead), so the
// strip goes in there after the chat list button (T1 hides the chat's name: the open tab shows it). On every other page
// the strip has a bar of its own (#wt-bar) in the same band. Desktop app at desktop width only, never in Browse (it has its
// own tabs) or a popped-out chat window. The bar's wash (T1) runs the whole window width, behind the sidebar card too,
// and leaves the open tab's shape clear so the page shows through it (.wt-wash, its mask follows the open tab).
// Every control is the app's own: no native menus or tooltips (the hover card and the lists are drawn here).
import { el } from './api.js';
import { tabs, activeTab, onTabsChange, openTab, switchToTab, closeTab, moveTab, tabsEnabled } from './tabSwitcher.js';
import { tabStyle } from './layout.js';
import { parseRoute } from './routes.js';
import { suppressBrowser, releaseBrowser } from './browserPane.js';
import { installChatRowTabClicks } from './chatTabOpen.js';
import { tabIcon, ICON_CLOSE, ICON_PLUS, ICON_CHEVRON, ICON_TABS, ICON_GRIP, ICON_GO, STATE_WORDS, tabName } from './windowTabIcons.js';
// The bar's height, measured: --top-bar-h is a max() of the window buttons' band, which reading the variable does not resolve.
const barHeight = () => barProbe?.getBoundingClientRect().height || 46;

const TAB_MAX = 200, TAB_MIN = 96, ACTIVE_MIN = 176, DRAG_ROOM = 48;
const desktop = matchMedia('(min-width: 769px)');
const html = document.documentElement;
let installed = false;
let bar = null, wash = null, blur = null, strip = null, frameFill = null, frameLine = null, probe = null, barProbe = null;
const SVG_NS = 'http://www.w3.org/2000/svg';
let openGoTo = () => {};   // goToBox.js, given at install (the shelf's Go to row)

// --- Where and whether ----------------------------------------------------------------------------------------------
export function stripWanted() {
  return tabsEnabled() && desktop.matches && html.classList.contains('electron-shell') && html.classList.contains('kairos-redesign')
    && !html.classList.contains('single-chat-window') && html.dataset.appMode !== 'browse' && !!activeTab();
}
// A chat, the New chat screen (Home) and Kip's page hold the strip in their header (chatLead); every other page in the bar.
const LEAD_PAGES = ['chat', 'home', 'kip'];
const leadPage = route => !!route && LEAD_PAGES.includes(parseRoute(route, location.origin).tab);
// A chat's lead sits in #chat-main's header (redesignChat.js); Kip's in its page's header (botsShell.js, kip-companion.css).
const CHAT_LEAD = '#view-content > #chat-main > .chat-mobile-header.rd-chat-header > .rd-bar-lead';
const KIP_LEAD = '#view-content > .bots-shell.is-companion > .bots-shell-main > .bots-page > .kc-head > .rd-bar-lead';
function findLead() {
  const view = html.dataset.view;
  if (!LEAD_PAGES.includes(view)) return null;
  return document.querySelector(view === 'kip' ? KIP_LEAD : CHAT_LEAD.replace('#view-content > ', ''));
}
function chatLead() {
  const lead = findLead();
  return lead && getComputedStyle(lead.parentElement).position === 'fixed' ? lead : null;
}
// The parts of the page beside the way down to the tabs (a chat: #view-content > #chat-main > .rd-chat-header > .rd-bar-lead
// > .wt-strip; Kip: ... > .bots-shell > .bots-shell-main > .bots-page > .kc-head > .rd-bar-lead) fade on a window tab switch while the
// tabs hold still (redesign-shell.css .wt-fade-part). Marked here, not matched with :not(), so changing a fade class on the
// root works out only these parts, not the whole page (2026-12-11). Cheap: a few dozen children looked at, a class written
// only where it changes.
export function markFadeParts() {
  const lead = document.querySelector(CHAT_LEAD) || document.querySelector(KIP_LEAD);
  if (!lead) return;
  const mark = (box, keep) => {
    for (const child of box.children) {
      const part = child !== keep && !child.classList.contains('wt-strip');
      if (child.classList.contains('wt-fade-part') !== part) child.classList.toggle('wt-fade-part', part);
    }
  };
  mark(lead, null);
  for (let node = lead; node.parentElement && node.id !== 'view-content'; node = node.parentElement) mark(node.parentElement, node);
}
const iconNode = (tab, className = 'wt-ico') => {
  const node = el('span', { class: className, 'aria-hidden': 'true' });
  node.innerHTML = tabIcon(tab.icon);
  if (tab.state === 'working') node.append(el('i', { class: 'wt-wk' }));
  return node;
};
const glyph = (markup, className) => { const node = el('span', { class: className, 'aria-hidden': 'true' }); node.innerHTML = markup; return node; };
const nameOf = tab => tabName(tab);
const spoken = tab => nameOf(tab) + (STATE_WORDS[tab.state] ? `, ${STATE_WORDS[tab.state].toLowerCase()}` : '');

// --- Popovers: the "N more" list and the shelf (the app's own, never a native menu) --------------------------------
let popover = null;   // { node, anchor, close }
function closePopover() { popover?.close(); }
function openPopover(anchor, node, { width }) {
  closePopover();
  node.classList.add('wt-pop');
  node.style.width = `${width}px`;
  document.body.append(node);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
    node.style.left = `${left}px`;
    node.style.top = `${Math.round(r.bottom + 4)}px`;
    node.style.maxHeight = `${Math.max(160, innerHeight - r.bottom - 24)}px`;
  };
  place();
  anchor.setAttribute('aria-expanded', 'true');
  suppressBrowser();
  const outside = event => { if (!node.contains(event.target) && !anchor.contains(event.target)) close(); };
  const keys = event => {
    // Go to (Ctrl+L) and the switcher (Ctrl+Tab) take over: the list closes and lets their keys through.
    if ((event.ctrlKey || event.metaKey) && ['tab', 'l'].includes(event.key.toLowerCase())) { close(); return; }
    // Only keys meant for the list: focus is in it or on the button that opened it.
    if (!node.contains(document.activeElement) && document.activeElement !== anchor) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...node.querySelectorAll('[role="menuitem"]')];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  };
  function close() {
    if (popover?.node !== node) return;
    popover = null;
    node.remove();
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', keys, true);
    removeEventListener('resize', close);
    removeEventListener('blur', close);
    releaseBrowser();
    anchor.classList.remove('is-open');
  }
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', keys, true);
  addEventListener('resize', close);
  addEventListener('blur', close);
  anchor.classList.add('is-open');
  popover = { node, anchor, close, place };
  requestAnimationFrame(() => node.querySelector('[role="menuitem"]')?.focus());
  return popover;
}
// One open tab as a row of a list: icon, name, state dot, address, close.
function tabRow(tab, { grip = false, onClose } = {}) {
  const close = el('button', { type: 'button', class: 'wt-row-x', 'aria-label': `Close ${nameOf(tab)}`, tabindex: '-1' });
  close.innerHTML = ICON_CLOSE;
  close.addEventListener('click', event => { event.stopPropagation(); onClose(tab); });
  const row = el('div', { class: 'wt-row' + (tab.id === activeTab()?.id ? ' is-current' : ''), role: 'menuitem', tabindex: '-1', 'data-tab-id': tab.id,
    'aria-label': spoken(tab), 'aria-keyshortcuts': 'Delete' }, [
    grip ? glyph(ICON_GRIP, 'wt-grip') : null,
    iconNode(tab),
    el('span', { class: 'wt-row-name', text: nameOf(tab) }),
    tab.state === 'attention' ? el('i', { class: 'wt-ud' }) : null,
    el('small', { class: 'wt-addr', text: tab.route }),
    close,
  ]);
  row.addEventListener('click', () => { closePopover(); switchToTab(tab.id); });
  row.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); onClose(tab); }
  });
  return row;
}
function actionRow(icon, label, keys, run) {
  const row = el('div', { class: 'wt-row wt-row-action', role: 'menuitem', tabindex: '-1' }, [glyph(icon, 'wt-ico'), el('span', { class: 'wt-row-name', text: label }), el('small', { class: 'wt-keys', text: keys })]);
  row.addEventListener('click', () => { closePopover(); run(); });
  row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); } });
  return row;
}
async function closeFromList(tab, redraw) {
  await closeTab(tab.id);
  if (popover) redraw();
}

// The "N more" list (T1, when the tabs no longer fit).
function openMore(anchor, hidden) {
  const node = el('div', { class: 'wt-menu', role: 'menu', 'aria-label': 'More tabs' });
  const draw = () => {
    const shownIds = new Set([...strip.querySelectorAll('.wt-tab')].map(n => n.dataset.tabId));
    const rest = tabs().filter(tab => !shownIds.has(tab.id));
    if (!rest.length) { closePopover(); return; }
    node.replaceChildren(el('div', { class: 'wt-cap', text: `${rest.length} more ${rest.length === 1 ? 'tab' : 'tabs'}` }),
      ...rest.map(tab => tabRow(tab, { onClose: t => closeFromList(t, draw) })));
  };
  node.replaceChildren(el('div', { class: 'wt-cap', text: `${hidden.length} more ${hidden.length === 1 ? 'tab' : 'tabs'}` }),
    ...hidden.map(tab => tabRow(tab, { onClose: t => closeFromList(t, draw) })));
  openPopover(anchor, node, { width: 400 });
}

// The shelf (T3): every open tab, drag a row by its grip to reorder.
function openShelf(anchor) {
  const node = el('div', { class: 'wt-menu wt-shelf', role: 'menu', 'aria-label': 'Open tabs' });
  const draw = () => {
    const rows = tabs().map(tab => tabRow(tab, { grip: true, onClose: t => closeFromList(t, draw) }));
    rows.forEach(row => row.querySelector('.wt-grip').addEventListener('pointerdown', event => dragRow(event, row, node, draw)));
    node.replaceChildren(el('div', { class: 'wt-cap', text: 'Open tabs' }), ...rows, el('div', { class: 'wt-sep', role: 'separator' }),
      actionRow(ICON_PLUS, 'New tab', 'Ctrl+T', () => openTab('/')),
      actionRow(ICON_GO, 'Go to a page or chat', 'Ctrl+L', () => openGoTo()));
  };
  draw();
  openPopover(anchor, node, { width: 470 });
}
function dragRow(event, row, list, redraw) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const id = row.dataset.tabId;
  const line = el('i', { class: 'wt-row-caret' });
  list.append(line);
  row.classList.add('is-dragging');
  let to = null;
  const move = e => {
    const rows = [...list.querySelectorAll('.wt-row[data-tab-id]')].filter(r => r !== row);
    const box = list.getBoundingClientRect();
    let index = rows.findIndex(r => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (index < 0) index = rows.length;
    to = index;
    const ref = rows[index] || rows[rows.length - 1];
    const b = ref?.getBoundingClientRect();
    if (b) line.style.top = `${(rows[index] ? b.top : b.bottom) - box.top + list.scrollTop - 1}px`;
  };
  const up = () => {
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', up, true);
    line.remove();
    row.classList.remove('is-dragging');
    if (to !== null) moveTab(id, to);
    redraw();
    list.querySelector(`.wt-row[data-tab-id="${CSS.escape(id)}"]`)?.focus();
  };
  addEventListener('pointermove', move, true);
  addEventListener('pointerup', up, true);
}

// --- The hover card: a tab's name, its state and its address (never a native tooltip) ------------------------------
let card = null, cardTimer = 0;
let cardQuiet = false;   // after a press on a tab, no card until the pointer leaves the strip (as a browser's tab tips do)
function hideCard() { clearTimeout(cardTimer); card?.remove(); card = null; }
function showCardSoon(node, tab) {
  hideCard();
  if (cardQuiet) return;
  cardTimer = setTimeout(() => {
    if (!node.isConnected || drag) return;
    card = el('div', { class: 'wt-card', role: 'tooltip' }, [
      el('div', { class: 'wt-card-name' }, [nameOf(tab), STATE_WORDS[tab.state] ? el('em', { text: ` · ${STATE_WORDS[tab.state]}` }) : null]),
      el('small', { class: 'wt-addr', text: tab.route }),
    ]);
    document.body.append(card);
    const r = node.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(r.left, innerWidth - card.offsetWidth - 8))}px`;
    card.style.top = `${Math.round(r.bottom + 6)}px`;
  }, 450);
}

// --- T1 -------------------------------------------------------------------------------------------------------------
// Which tabs show: all of them while each can keep TAB_MIN; otherwise as many as fit, the open one always among them.
export function foldTabs(list, activeId, room) {
  const fits = n => ACTIVE_MIN + Math.max(0, n - 1) * TAB_MIN <= room;
  if (fits(list.length)) return { shown: list, hidden: [] };
  const keep = Math.max(1, Math.floor((room - ACTIVE_MIN) / TAB_MIN) + 1);
  let shown = list.slice(0, keep);
  if (!shown.some(tab => tab.id === activeId)) {
    const active = list.find(tab => tab.id === activeId);
    shown = active ? [...list.slice(0, keep - 1), active] : shown;
  }
  const ids = new Set(shown.map(tab => tab.id));
  return { shown, hidden: list.filter(tab => !ids.has(tab.id)) };
}
// How much room the tabs have: from the strip's left edge to whatever comes after it in the bar, less the "+" and the
// window's drag room. The "N more" button (when it shows) takes MORE_ROOM of it: taken off by the caller, so the bar is
// measured once however many tabs fold.
const MORE_ROOM = 96;
function tabRoom() {
  const host = strip.parentElement;
  const start = strip.getBoundingClientRect().left;
  let limit;
  if (host === bar) {
    const r = bar.getBoundingClientRect();
    limit = r.right - parseFloat(getComputedStyle(bar).paddingRight || '0');
  } else {
    const header = host.parentElement;
    const others = [...header.children].filter(n => n !== host && !n.classList.contains('top-blur-layer') && n.getClientRects().length && getComputedStyle(n).position !== 'absolute');
    const hr = header.getBoundingClientRect();
    limit = others.length ? Math.min(...others.map(n => n.getBoundingClientRect().left)) : hr.right - parseFloat(getComputedStyle(header).paddingRight || '0');
    const tools = host.querySelector(':scope > .chat-phone-tools');
    if (tools?.getClientRects().length) limit -= tools.getBoundingClientRect().width + 4;
  }
  return limit - start - 36 - DRAG_ROOM;
}
let tablist = null, more = null, add = null;
function buildT1() {
  tablist = el('div', { class: 'wt-tabs', role: 'tablist', 'aria-label': 'Open tabs' });
  more = el('button', { type: 'button', class: 'wt-more', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  add = el('button', { type: 'button', class: 'wt-add', 'aria-label': 'New tab', 'aria-keyshortcuts': 'Control+T' });
  add.innerHTML = ICON_PLUS;
  add.addEventListener('click', () => openTab('/'));
  more.addEventListener('click', () => { if (popover?.anchor === more) closePopover(); else openMore(more, JSON.parse(more.dataset.hidden || '[]').map(id => tabs().find(t => t.id === id)).filter(Boolean)); });
  tablist.addEventListener('keydown', tabKeys);
  tablist.addEventListener('pointerleave', () => { cardQuiet = false; });
  strip.replaceChildren(tablist, more, add);
  tabNodes.clear();
}
const tabNodes = new Map();   // tab id -> { node, sig }
function tabNodeFor(tab, active) {
  const sig = [nameOf(tab), tab.state || '', tab.route || '', tab.icon || '', active].join('\u0001');
  const had = tabNodes.get(tab.id);
  if (had && had.sig === sig) {
    had.node.tabIndex = active ? 0 : -1;
    return had.node;
  }
  const node = tabNode(tab, active);
  tabNodes.set(tab.id, { node, sig });
  return node;
}
function tabNode(tab, active) {
  const close = el('button', { type: 'button', class: 'wt-x', 'aria-hidden': 'true', tabindex: '-1' });
  close.innerHTML = ICON_CLOSE;
  close.addEventListener('pointerdown', event => event.stopPropagation());
  close.addEventListener('click', event => { event.stopPropagation(); hideCard(); closeTab(tab.id); });
  const node = el('div', { class: 'wt-tab' + (active ? ' is-active' : ''), role: 'tab', 'aria-selected': String(active), tabindex: active ? '0' : '-1',
    'data-tab-id': tab.id, 'data-state': tab.state || '', 'aria-label': spoken(tab), 'aria-keyshortcuts': 'Delete Backspace' }, [
    iconNode(tab),
    el('span', { class: 'wt-name', text: nameOf(tab) }),
    tab.state === 'attention' ? el('i', { class: 'wt-ud', 'aria-hidden': 'true' }) : null,
    close,
  ]);
  node.addEventListener('pointerenter', () => showCardSoon(node, tab));
  node.addEventListener('pointerleave', hideCard);
  node.addEventListener('pointerdown', event => startDrag(event, node, tab));
  // Middle-click closes (and never starts the page's autoscroll).
  node.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
  node.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); hideCard(); closeTab(tab.id); } });
  return node;
}
function tabKeys(event) {
  const node = event.target.closest?.('.wt-tab');
  if (!node) return;
  const all = [...tablist.querySelectorAll('.wt-tab')];
  const at = all.indexOf(node);
  let next = null;
  if (event.key === 'ArrowRight') next = all[(at + 1) % all.length];
  else if (event.key === 'ArrowLeft') next = all[(at - 1 + all.length) % all.length];
  else if (event.key === 'Home') next = all[0];
  else if (event.key === 'End') next = all[all.length - 1];
  else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); switchToTab(node.dataset.tabId); return; }
  else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); closeTab(node.dataset.tabId); return; }
  if (!next) return;
  event.preventDefault();
  all.forEach(n => { n.tabIndex = n === next ? 0 : -1; });
  next.focus();
}
function paintT1() {
  hideCard();
  if (!tablist || !strip.contains(tablist)) buildT1();
  const list = tabs();
  const activeId = activeTab()?.id;
  const focused = document.activeElement?.closest?.('.wt-tab')?.dataset.tabId;
  const room = tabRoom();
  let fold = foldTabs(list, activeId, room);
  if (fold.hidden.length) fold = foldTabs(list, activeId, room - MORE_ROOM);
  // A tab whose name, state, address, icon and open-ness are unchanged keeps its node (and its focus and any slide in
  // progress); only a changed one is built again. Put in order without lifting the ones already in place.
  const keep = new Set(fold.shown.map(tab => tab.id));
  const nodes = fold.shown.map(tab => tabNodeFor(tab, tab.id === activeId));
  for (const id of [...tabNodes.keys()]) if (!keep.has(id)) tabNodes.delete(id);
  nodes.forEach((node, i) => { const at = tablist.children[i]; if (at !== node) tablist.insertBefore(node, at || null); });
  for (const child of [...tablist.children]) if (!nodes.includes(child)) child.remove();
  slidePending = true;
  more.hidden = !fold.hidden.length;
  more.replaceChildren(document.createTextNode(`${fold.hidden.length} more`), glyph(ICON_CHEVRON, 'wt-chev'));
  more.setAttribute('aria-label', `${fold.hidden.length} more tabs`);
  more.dataset.hidden = JSON.stringify(fold.hidden.map(tab => tab.id));
  if (fold.hidden.some(tab => tab.state)) more.dataset.state = fold.hidden.some(tab => tab.state === 'attention') ? 'attention' : 'working';
  else delete more.dataset.state;
  // Focus goes back to the tab once the frame is laid out (cutSoon's callback): focusing here made the browser work out
  // the half-built page's styles again in the middle of the switch.
  if (focused) refocus = focused;
}

// Drag to reorder: the tab lifts and follows the pointer, a gold caret shows where it will land.
let drag = null, paintHeld = false;
function startDrag(event, node, tab) {
  hideCard();
  cardQuiet = true;
  if (event.button !== 0 || drag) return;
  const box = node.getBoundingClientRect();
  drag = { id: tab.id, node, x0: event.clientX, grab: event.clientX - box.left, started: false, to: null, lift: null, caret: null };
  const move = e => {
    if (!drag) return;
    if (!drag.started) {
      if (Math.abs(e.clientX - drag.x0) < 5) return;
      drag.started = true;
      hideCard();
      node.classList.add('is-ghost');
      syncCut();
      drag.lift = el('div', { class: 'wt-lift', 'aria-hidden': 'true' }, [iconNode(tab), el('span', { class: 'wt-name', text: nameOf(tab) })]);
      drag.caret = el('i', { class: 'wt-caret', 'aria-hidden': 'true' });
      document.body.append(drag.lift, drag.caret);
    }
    const strip = tablist.getBoundingClientRect();
    drag.lift.style.left = `${Math.max(strip.left - 20, Math.min(strip.right - 60, e.clientX - drag.grab))}px`;
    const others = [...tablist.querySelectorAll('.wt-tab')].filter(n => n.dataset.tabId !== drag.id);
    let before = others.findIndex(n => { const b = n.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; });
    const ref = before < 0 ? others[others.length - 1] : others[before];
    if (ref) {
      const b = ref.getBoundingClientRect();
      drag.caret.style.left = `${Math.round((before < 0 ? b.right : b.left) - 1)}px`;
      const order = tabs().filter(t => t.id !== drag.id).map(t => t.id);
      drag.to = before < 0 ? order.indexOf(ref.dataset.tabId) + 1 : order.indexOf(ref.dataset.tabId);
    }
  };
  const end = cancelled => {
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', up, true);
    removeEventListener('pointercancel', cancel, true);
    removeEventListener('blur', cancel);
    const was = drag;
    drag = null;
    if (!was) return;
    was.lift?.remove(); was.caret?.remove();
    node.classList.remove('is-ghost');
    syncCut();
    // Tab changes that came in while the tab was held (a chat's state, a title) were held back; paint them now.
    if (paintHeld) { paintHeld = false; paintSoon(); }
    if (cancelled) return;
    if (was.started) { if (was.to !== null) moveTab(was.id, was.to); }
    else switchToTab(was.id);
  };
  const up = () => end(false);
  const cancel = () => end(true);
  addEventListener('pointermove', move, true);
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', cancel, true);
  // A release over the native side browser never reaches the page: losing the window ends the drag.
  addEventListener('blur', cancel);
}

// --- T3 -------------------------------------------------------------------------------------------------------------
let count = null, title = null;
function paintT3(inBar) {
  if (!count || !strip.contains(count)) {
    title = el('span', { class: 'wt-title' });
    count = el('button', { type: 'button', class: 'wt-count', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    count.addEventListener('click', () => { if (popover?.anchor === count) closePopover(); else openShelf(count); });
    strip.replaceChildren(title, count);
    tablist = null;
  }
  const list = tabs();
  title.hidden = !inBar;
  title.textContent = inBar ? nameOf(activeTab()) : '';
  const state = list.some(tab => tab.state === 'working') ? 'working' : list.some(tab => tab.state === 'attention') ? 'attention' : '';
  count.replaceChildren(...[glyph(ICON_TABS, 'wt-count-ico'), document.createTextNode(String(list.length)), state ? el('i', { class: 'wt-count-dot', 'data-state': state }) : null].filter(Boolean));
  count.setAttribute('aria-label', `${list.length} open ${list.length === 1 ? 'tab' : 'tabs'}${state ? `, one ${STATE_WORDS[state].toLowerCase()}` : ''}`);
}

// --- Painting -------------------------------------------------------------------------------------------------------
function ensureNodes() {
  if (bar) return;
  bar = el('div', { id: 'wt-bar', class: 'wt-bar', hidden: true });
  wash = el('div', { class: 'wt-wash', 'aria-hidden': 'true', hidden: true });
  // The frame is one outline (frameGeometry): the tint fills what lies outside the page's container, the line runs along
  // its edge. The probe reads the CSS lengths it needs (where the bar starts, the gap, the two radii) in pixels.
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'wt-frame');
  frameFill = document.createElementNS(SVG_NS, 'path'); frameFill.setAttribute('class', 'wt-frame-fill'); frameFill.setAttribute('fill-rule', 'evenodd');
  frameLine = document.createElementNS(SVG_NS, 'path'); frameLine.setAttribute('class', 'wt-frame-line');
  svg.append(frameFill, frameLine);
  probe = el('i', { class: 'wt-probe' });
  barProbe = el('i', { class: 'wt-bar-probe' });
  // The cut is measured after the browser's own layout, never in the middle of a frame (cutSoon below).
  cutProbe = el('i', { class: 'wt-cut-probe' });
  cutWatch = new ResizeObserver(() => {
    slideTabs();
    syncCut();
    if (refocus) { const id = refocus; refocus = ''; tablist?.querySelector(`.wt-tab[data-tab-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }); }
  });
  wash.append(svg, probe, barProbe, cutProbe);
  cutWatch.observe(cutProbe);
  // Pages other than a chat (whose header has its own) blur what scrolls under the bar, as the chat does.
  blur = el('div', { class: 'wt-blur', 'aria-hidden': 'true' });
  strip = el('div', { class: 'wt-strip' });
  // The wash runs the whole window width behind the sidebar card: inside #app (its own layer), under the card's z-index 10.
  const app = document.getElementById('app');
  if (app) app.prepend(blur, wash); else document.body.append(blur, wash);
  document.body.append(bar);
}
let painting = false;
// The root's classes change only when they really change: the strip repaints on any change to them (and so do others,
// such as Forge's terminal), so a no-op write (classList.remove of a class that is not there still rewrites the
// attribute) would repaint every frame.
function setClass(name, on) { if (html.classList.contains(name) !== on) html.classList.toggle(name, on); }
export function paintStrip() {
  if (painting || !installed) return;
  // Repainting rebuilds the tabs, which would drop the one being dragged: wait for the drop.
  if (drag?.started) { paintHeld = true; return; }
  // A switch that moves the strip (into a chat's header, or out of one) no longer waits for the new page (David
  // 2026-12-17, "isnt switching smooth"): while the old page fades out only the open tab's mark moves (no reads, so the
  // half-built page is never worked out early) and the notch sets off at once; once the new page is drawn the strip moves
  // house, the tabs slide to their new places and the notch lands with them. Under reduced
  // motion nothing slides, so the strip still waits for the new page and the notch moves once, straight to the new tab.
  if (html.classList.contains('wt-fade-out') && !!chatLead() !== leadPage(activeTab()?.route)) {
    if (!reducedMotion.matches) markOpenTab();
    return;
  }
  painting = true;
  try {
    ensureNodes();
    const on = stripWanted();
    const style = tabStyle() === 't3' ? 't3' : 't1';
    setClass('wt-on', on);
    setClass('wt-t1', on && style === 't1');
    setClass('wt-t3', on && style === 't3');
    if (!on) {
      bar.hidden = true; wash.hidden = true; strip.remove(); closePopover(); hideCard();
      setClass('wt-in-chat', false);
      return;
    }
    const lead = chatLead();
    place(style, lead);
    strip.dataset.style = style;
    if (style === 't1') paintT1(); else paintT3(!lead);
    wash.hidden = style !== 't1';
    cutSoon();
  } finally { painting = false; }
}
// The open tab's mark only, on the tabs already drawn: the class, its selected state and its place in the Tab order.
function markOpenTab() {
  const id = activeTab()?.id;
  const open = id && strip?.dataset.style === 't1' && tablist?.querySelector(`.wt-tab[data-tab-id="${CSS.escape(id)}"]`);
  if (!open || open.classList.contains('is-active')) return;
  for (const node of tablist.querySelectorAll('.wt-tab')) {
    const on = node === open;
    node.classList.toggle('is-active', on); node.setAttribute('aria-selected', String(on)); node.tabIndex = on ? 0 : -1;
  }
  slidePending = true;
  cutSoon();
  follow();
}
// Puts the strip in the bar the page on screen has: a chat's (or Kip's) header, or the window's own.
function place(style, lead) {
  const before = strip.parentElement;
  if (lead) markFadeParts();
  setClass('wt-in-chat', !!lead);
  if (lead) {
    const toggle = lead.querySelector(':scope > #chat-history-toggle');
    if (style === 't1') { if (strip.previousElementSibling !== toggle || strip.parentElement !== lead) (toggle ? toggle.after(strip) : lead.prepend(strip)); }
    else if (strip.parentElement !== lead || strip.nextElementSibling) lead.append(strip);
    bar.hidden = true;
  } else {
    if (strip.parentElement !== bar) bar.append(strip);
    bar.hidden = false;
  }
  // Moved house: the tabs slide from where they were drawn in the old bar (slideTabs), and the notch is carried along.
  if (before && strip.parentElement !== before) { movedHouse = true; slidePending = true; }
  watchHost(strip.parentElement);
}
// The room the tabs have changes whenever their bar does (the window, the sidebar collapsing, a panel docking beside it):
// the strip is laid out again then.
let sizes = null, watched = null, lastWidth = null;
// The bar's own transitions in flight ('left', 'margin-left', the sidebar's 'width'), each with when it started: one whose
// end was never heard (its element left the page mid-slide) stops counting after a second, longer than the longest spring.
const slides = new Map();
const sliding = () => { const now = performance.now(); for (const [key, at] of slides) if (now - at > 1000) slides.delete(key); return slides.size > 0; };
function watchHost(host) {
  if (!host || host === watched) return;
  // The observer's own sizes, never a read in the middle of a frame; its first report of a new bar only notes the width.
  sizes ||= new ResizeObserver(entries => {
    const entry = entries.find(e => e.target === watched);
    if (!entry) return;
    const width = Math.round(entry.contentRect.width);
    if (lastWidth === null) { lastWidth = width; return; }
    // While the bar slides (the sidebar collapsing, a list docking) its width changes every frame: the tabs squeeze by
    // themselves (CSS), and the strip is painted once when the slide ends (installTabStrip), never once a frame, which
    // built the tabs again and started a new glide for each of them on every frame (2026-12-16).
    if (width !== lastWidth) { lastWidth = width; if (!sliding()) paintSoon(); }
  });
  if (watched) sizes.unobserve(watched);
  watched = host;
  lastWidth = null;
  sizes.observe(host);
}
// The wash leaves the open tab's shape clear (below the tab's top), so the page shows through it.
let notchId = '', glideTimer = 0, missingSince = 0;
// The notch glides by script, not by a transition on the paths (2026-12-17): it starts where it was drawn and closes in
// on the open tab as drawn, by an offset that shrinks on the motion tokens. A tab that slides (moving house, a new tab)
// carries the notch with it, and a new switch mid-glide starts from where the notch is: never a jump or a swing back.
let movedHouse = false, drawn = null, glideFrom = null, glideRun = null;
const tabMs = () => parseFloat(getComputedStyle(html).getPropertyValue('--rd-dur-tab')) || 240;
const easeName = () => getComputedStyle(html).getPropertyValue('--rd-ease').trim() || 'cubic-bezier(.2,.8,.2,1)';
// cubic-bezier(x1,y1,x2,y2) as a function of progress, the same curve the tabs' own slides use.
function easing(name) {
  const m = /cubic-bezier\(([^)]+)\)/.exec(name);
  const [x1, y1, x2, y2] = m ? m[1].split(',').map(Number) : [.2, .8, .2, 1];
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  return x => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let lo = 0, hi = 1, s = x;
    for (let i = 0; i < 24; i++) { s = (lo + hi) / 2; if (at(x1, x2, s) < x) lo = s; else hi = s; }
    return at(y1, y2, s);
  };
}
function glide() {
  if (reducedMotion.matches) return;
  const ms = tabMs();
  glideFrom = drawn ? { ...drawn } : null;   // the offset is taken against the tab on the next draw
  glideRun = null;
  wash.classList.add('is-gliding');
  clearTimeout(glideTimer);
  glideTimer = setTimeout(() => { wash.classList.remove('is-gliding'); glideRun = null; glideFrom = null; }, ms + 80);
  follow();
}
// Draws the cut once this frame's layout is done (2026-12-11): a ResizeObserver hears its probe change size right after
// the browser lays the page out, when reading positions costs nothing. Reading them straight after a repaint, and every
// frame while following, made the browser lay out the whole half-built page again in the middle of each tab switch,
// up to 25 ms a frame, and the switch stuttered.
let cutProbe = null, cutWatch = null, cutTick = 1, refocus = '';
// Tabs move smoothly (2026-12-11, David: adding a tab "isnt smooth at all"): after a repaint, each tab that was there
// before slides from where it was to where it is, the "+" with them, and a new tab grows in from its left edge while it
// fades in. Transform and opacity only, measured after layout (this frame's cutSoon callback), none under reduced motion.
let spots = null, slidePending = false;
const grownAt = new Map();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Where each tab and the "+" are: as drawn (a slide under way included), or as laid out (`laidOut`, without it).
function tabSpots(laidOut = false) {
  const map = new Map();
  map.host = strip?.parentElement || null;
  // Measured from the row's own left edge: when the whole bar moves (the sidebar, a docked list) no tab has moved in its
  // row, and none glides. Measured from the window, each of them started a glide of its own behind the moving bar.
  const origin = tablist?.getBoundingClientRect().left || 0;
  map.origin = origin;
  const at = n => n.getBoundingClientRect().left - origin - (laidOut && n.getAnimations().length ? new DOMMatrixReadOnly(getComputedStyle(n).transform).m41 : 0);
  tablist?.querySelectorAll('.wt-tab').forEach(n => map.set(n.dataset.tabId, at(n)));
  if (add?.isConnected && add.getClientRects().length) map.set('+', at(add));
  return map;
}
function slideTabs() {
  if (!tablist?.isConnected) return;          // moving house: keep where they were last drawn
  if (!slidePending) { spots = tabSpots(); return; }
  slidePending = false;
  const before = spots, now = tabSpots(true);
  spots = now;
  if (!before?.size || reducedMotion.matches || drag) return;
  // Within one bar, places are measured from the row (the whole bar moving is no slide); after moving house, from the
  // window, so the tabs slide from where they were drawn in the old bar to the new one (2026-12-17: they snapped 14 px).
  const shift = before.host && now.host && before.host !== now.host ? before.origin - now.origin : 0;
  const ms = parseFloat(getComputedStyle(html).getPropertyValue('--rd-dur-tab')) || 240;
  const ease = getComputedStyle(html).getPropertyValue('--rd-ease').trim() || 'ease-out';
  const grow = [{ transform: 'scaleX(.5)', opacity: 0 }, { transform: 'none', opacity: 1 }];
  const t = performance.now();
  for (const [id, left] of now) {
    const node = id === '+' ? add : tablist.querySelector(`.wt-tab[data-tab-id="${CSS.escape(id)}"]`);
    if (!node) continue;
    // A tab still growing in that was just drawn again (a repaint makes new tab nodes) carries on where it was.
    const grew = grownAt.get(id);
    if (grew !== undefined && t - grew < ms) {
      if (!node.getAnimations().length) node.animate(grow, { duration: ms, easing: ease }).currentTime = t - grew;
      continue;
    }
    if (before.has(id)) {
      const dx = before.get(id) + shift - left;
      if (Math.abs(dx) > .5) { node.getAnimations().forEach(a => a.cancel()); node.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: ms, easing: ease }); }
    } else if (id !== '+') {
      grownAt.set(id, t);
      node.animate(grow, { duration: ms, easing: ease });
    }
  }
  for (const [id, at] of grownAt) if (t - at > ms) grownAt.delete(id);
}
function cutSoon() {
  if (!cutProbe) { syncCut(); return; }
  // A new width on every call: two calls in one frame toggling it back would leave its size as it was, and unheard.
  cutTick = cutTick % 60 + 1;
  cutProbe.style.width = `${cutTick}px`;
}
function syncCut() {
  if (!wash || wash.hidden) return;
  // While the open tab is being dragged its place is empty: the frame closes over it.
  const node = tablist?.querySelector('.wt-tab.is-active:not(.is-ghost)');
  // Its left edge as drawn (a tab sliding over carries the cut with it), its width as laid out (a new tab growing in from
  // its left edge already has its full cut).
  const r = node?.getBoundingClientRect();
  // Moving between a chat and another page the strip changes bars, and for a frame or two no tab is drawn. The notch stays
  // where it was meanwhile (the frame closing over it for those frames cut the glide short), but never for long.
  if (!r?.width && !drag && notchId && html.classList.contains('wt-t1')) {
    missingSince ||= performance.now();
    if (performance.now() - missingSince < 250) return;
  } else missingSince = 0;
  const p = probe.getBoundingClientRect(), ps = getComputedStyle(probe);
  // Switching tabs, the notch glides from where it was drawn to the new tab (glide); a quick run of switches starts each
  // glide from where the notch is. Moving house restarts the glide with the tabs' slide, so both land together.
  const activeId = node?.dataset.tabId || '';
  if (activeId && notchId && activeId !== notchId) glide();
  if (activeId) notchId = activeId;
  let tab = r && r.width ? { left: r.left, right: r.left + node.offsetWidth, top: r.top } : null;
  if (tab && movedHouse) { movedHouse = false; if (!reducedMotion.matches && drawn) glide(); }
  // A glide aims at where the tab is laid out, not where a slide has it this frame: the tabs' slides start in the same
  // frame with the same length and curve, so tab and notch land together, and the notch only ever closes in.
  if (tab && (glideFrom || glideRun)) {
    const shift = node.getAnimations().length ? new DOMMatrixReadOnly(getComputedStyle(node).transform).m41 : 0;
    const laid = { left: tab.left - shift, right: tab.right - shift, top: tab.top };
    if (glideFrom) {
      glideRun = { t0: performance.now(), ms: tabMs(), ease: easing(easeName()), dl: glideFrom.left - laid.left, dr: glideFrom.right - laid.right };
      glideFrom = null;
    }
    const k = 1 - glideRun.ease((performance.now() - glideRun.t0) / glideRun.ms);
    if (k <= 0) glideRun = null;
    else tab = { left: laid.left + glideRun.dl * k, right: laid.right + glideRun.dr * k, top: tab.top };
  }
  if (tab) drawn = { left: tab.left, right: tab.right };
  const geometry = frameGeometry({ width: innerWidth, height: innerHeight, bar: barHeight(), left: p.left + p.width,
    radius: p.height, tabRadius: parseFloat(ps.borderTopLeftRadius) || 0, tab });
  // The paths are written only when the outline changed (the cut is followed every frame for a while: most frames change nothing).
  for (const [path, d] of [[frameFill, geometry.fill], [frameLine, geometry.line]]) {
    if (path.getAttribute('d') === d) continue;
    path.setAttribute('d', d);
    path.style.d = `path("${d}")`;
  }
  wash.dataset.notch = geometry.notch ? `${geometry.notch.left},${geometry.notch.right}` : '';
  wash.dataset.radius = String(geometry.radius);
}
// The frame's outline, in window pixels. The page's container starts at `left` below the bar, its top and bottom left corners
// rounded by `radius`; the open tab is a notch in its top edge, its top corners and its feet all rounded by `tabRadius`, so the
// tab's sides run into the bar's line on one curve. Edges sit on half pixels so the 1 px line is crisp and the tab's sides,
// feet and the bar's line are one stroke.
export function frameGeometry({ width, height, bar, left, radius, tabRadius, tab }) {
  const n = v => Math.round(v * 2) / 2;
  const X = n(Math.round(left) + .5), Y = n(Math.round(bar) - .5), W = width + 2, H = height + 2;
  // The bottom left corner is rounded as the top one is (David 2026-12-17), always by the full radius: no tab narrows it.
  // The line starts on the window's last row and rises round the corner; nothing is drawn along the bottom edge. In a
  // window too short for both, each takes half the side.
  const B = n(Math.round(height) - .5), RB = Math.max(0, Math.min(radius, (B - Y) / 2));
  let R = RB, notch = null;
  const parts = [`M${X + RB},${B}`, `A${RB},${RB} 0 0 1 ${X},${B - RB}`];
  let tl = null;
  if (tab) {
    const r = tabRadius, xl = Math.round(tab.left) + .5, xr = Math.round(tab.right) - .5, yt = Math.round(tab.top) + .5;
    if (xl - r >= X && xr - xl > 2 * r && Y - yt > r) {
      R = Math.max(0, Math.min(R, xl - r - X));
      tl = [`L${xl - r},${Y}`, `A${r},${r} 0 0 0 ${xl},${Y - r}`, `L${xl},${yt + r}`, `A${r},${r} 0 0 1 ${xl + r},${yt}`,
        `L${xr - r},${yt}`, `A${r},${r} 0 0 1 ${xr},${yt + r}`, `L${xr},${Y - r}`, `A${r},${r} 0 0 0 ${xr + r},${Y}`];
      notch = { left: xl - .5, right: xr + .5 };
    }
  }
  parts.push(`L${X},${Y + R}`);
  // Always the corner's arc, even at no radius: every outline with a notch has the same commands, so the notch can glide
  // from one tab to the next (a transition on d only runs between paths of one shape).
  parts.push(`A${R},${R} 0 0 1 ${X + R},${Y}`);
  if (tl) parts.push(...tl);
  parts.push(`L${W},${Y}`);
  const line = parts.join(' ');
  // The fill's own copy of the outline closes below the window, so the corner's tint reaches the very last row.
  return { line, fill: `M-2,-2 L${W},-2 L${W},${H} L-2,${H} Z M${X + RB},${H} L${line.slice(1)} L${W},${H} Z`, notch, radius: R };
}
// While something in the bar slides (the sidebar collapsing, the history docking), the cut follows it frame by frame.
let following = 0;
function follow() {
  const until = performance.now() + 700;
  if (following) { following = until; return; }
  following = until;
  const step = () => { cutSoon(); if (performance.now() < following || glideRun) requestAnimationFrame(step); else following = 0; };
  requestAnimationFrame(step);
}
// Root classes whose changes never move the strip: a tab's fade along its way, and the strip's own (paintStrip sets them).
const QUIET_CLASSES = new Set(['tab-fade', 'tab-fade-go', 'wt-fade-wait', 'wt-fade-in', 'wt-on', 'wt-t1', 'wt-t3', 'wt-in-chat']);
function classesMoved(before, after) {
  const a = new Set((before || '').split(/\s+/).filter(Boolean)), b = new Set(after.split(/\s+/).filter(Boolean));
  for (const c of a) if (!b.has(c) && !QUIET_CLASSES.has(c)) return true;
  for (const c of b) if (!a.has(c) && !QUIET_CLASSES.has(c)) return true;
  return false;
}
let paintQueued = false;
function paintSoon() {
  if (paintQueued) return;
  paintQueued = true;
  // Painted in the task after the frame is drawn (round 5): the strip reads where things are before it draws, and read
  // in the frame itself, just after a new page went in, each read made the browser work the whole page out again.
  requestAnimationFrame(() => setTimeout(() => { paintQueued = false; paintStrip(); follow(); }, 0));
}

// Ctrl+T opens a new tab (Browse keeps its own; Ctrl+L and Ctrl+Tab are goToBox.js and tabSwitcher.js).
function stripKeys(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 't') return;
  if (!stripWanted() || document.querySelector('#tab-switcher, .wt-go')) return;
  event.preventDefault();
  openTab('/');
}

export function installTabStrip({ goTo } = {}) {
  installChatRowTabClicks();   // middle-click and Ctrl+click on a chat row open it in a tab (chatTabOpen.js)
  if (installed) return;
  installed = true;
  if (goTo) openGoTo = goTo;
  onTabsChange(paintSoon);
  document.addEventListener('kairos:layout', paintSoon);
  document.addEventListener('kairos:top-bar-lead', paintSoon);
  desktop.addEventListener('change', paintSoon);
  addEventListener('resize', paintSoon);
  addEventListener('keydown', stripKeys);
  // A class change on the root repaints the strip, except one that only moves a tab's fade along or is the strip's own
  // (2026-12-11): each repaint reads where things are, which made the browser work out the half-built page in a task of
  // its own, up to 18 ms, two to three times in a switch into a chat. Leaving wt-fade-out still repaints (the wait above).
  new MutationObserver(records => {
    if (!records.some(r => r.attributeName !== 'class' || classesMoved(r.oldValue, html.className))) return;
    // The outline is drawn again with this very frame's layout (cutSoon: after layout, before the frame is drawn), so it
    // is never a frame or two behind a page that moved at once (no slide: reduced motion). The strip itself is painted after.
    if (wash && !wash.hidden) cutSoon();
    paintSoon();
  }).observe(html, { attributes: true, attributeOldValue: true, attributeFilter: ['data-view', 'data-app-mode', 'class'] });
  // The blur under the bar grows over the first 64 px a page scrolls (the chat's own rule), from whatever reaches into the band.
  // The amount is written on the blur itself, and only when it changes: a write on <html> is an attribute change that
  // others watch (Forge's terminal re-fits on one, which scrolls it, which wrote here again, and its size never settled).
  let scrolled = '0';
  const setScrolled = value => { if (value !== scrolled) { scrolled = value; blur?.style.setProperty('--wt-scrolled', value); } };
  document.addEventListener('scroll', event => {
    const scroller = event.target;
    if (!(scroller instanceof Element) || !scroller.closest('#content') || scroller.closest('#chat-main, .xterm')) return;
    if (scroller.getBoundingClientRect().top > barHeight()) return;
    setScrolled(String(Math.min(1, scroller.scrollTop / 64)));
  }, true);
  new MutationObserver(() => setScrolled('0')).observe(html, { attributes: true, attributeFilter: ['data-view'] });
  const movesBar = event => event.target === document.getElementById('sidebar') || event.target.matches?.('.rd-chat-header, .kc-head, #wt-bar');
  const slideKey = event => `${event.target.id || event.target.className}|${event.propertyName}`;
  document.addEventListener('transitionrun', event => { if (movesBar(event)) { slides.set(slideKey(event), performance.now()); follow(); } });
  const slideOver = event => { if (!movesBar(event)) return; slides.delete(slideKey(event)); if (!sliding()) paintSoon(); };
  document.addEventListener('transitionend', slideOver);
  document.addEventListener('transitioncancel', slideOver);
  paintSoon();
}
// For checks: the tab strip's own copy of what the window says (no-op outside them).
export const stripState = () => ({ wanted: stripWanted(), style: strip?.dataset.style || '', host: strip?.parentElement?.id || strip?.parentElement?.className || '',
  shown: [...(tablist?.querySelectorAll('.wt-tab') || [])].map(n => n.dataset.tabId), hidden: JSON.parse(more?.dataset.hidden || '[]') });
