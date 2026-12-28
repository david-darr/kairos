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
let onAim = () => {};      // app.js, given at install: a tab is being pressed, its page is asked for already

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
    // A Bots page's own buttons stand in the bar too (botsFrame.js hostTools), then 10 px and the hairline; the 48 px before them is the drag room below.
    const tools = bar.querySelector(':scope > .bl-tools');
    if (tools) limit -= tools.getBoundingClientRect().width + 11;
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
// The room, steady while a page changes. A page just put in has its buttons a moment later, and the tabs grew into that
// room and back. So each kind of bar's room is remembered (how many tabs fit, how wide the strip is), and from the press
// until the page has landed (kairos:tab-fade-end) the tabs are laid out for the bar they are going to; then measured again.
const rooms = new Map();   // roomKey -> { room, wide, work }
const roomKey = tab => `${LEAD_PAGES.includes(tab) ? tab : 'bar ' + tab}|${innerWidth}|${Math.round(edgeTo)}`;
// How far a bar (or the page's edge, the probe) still has to go in the slide it is in, to the right: read from its own transitions.
function toGo(node, ends) {
  let by = 0;
  for (const slide of node.getAnimations()) {
    if (slide.transitionProperty !== 'left' && slide.transitionProperty !== 'margin-left') continue;
    const name = slide.transitionProperty === 'left' ? 'left' : 'marginLeft';
    by += (parseFloat(slide.effect.getKeyframes().at(-1)[name]) || 0) - (parseFloat(getComputedStyle(node)[name]) || 0);
    ends?.(clock() + slide.effect.getComputedTiming().endTime - (slide.currentTime || 0));
  }
  return by;
}
// How many tabs show is settled for the wider end of a slide: a list going lets the hidden ones in as it sets off, and they come with the
// bar; one that docks keeps them until it stands. Settled for the bar in the middle of it, the "+" ran after too few tabs and jumped back.
const slideRoom = () => tabRoom() + Math.max(0, -toGo(strip.parentElement === bar ? bar : strip.parentElement.parentElement));
const swapped = () => html.classList.contains('wt-fade-wait') || html.classList.contains('wt-fade-in');
// Where the page's edge is once it stands, and until when it is on its way there. Read at the press on a tab and after a frame, never
// in the frame that puts the next page in: there the browser would work the half-built page out once more.
let edgeTo = 0, edgeEnds = 0;
function readEdge() {
  if (!probe?.isConnected) return;
  let ends = 0;
  const by = toGo(probe, at => { ends = Math.max(ends, at); });
  edgeTo = probe.getBoundingClientRect().left + by; edgeEnds = Math.abs(by) > .5 ? ends : 0;
}
function steadyRoom() {
  if (landed) { readEdge(); strip.style.flex = strip.style.marginRight = ''; const room = slideRoom(); leaveFree(room); return room - free; }
  const known = goingRoom();
  steadyWidth(known);
  return known ? known.room - freeOn(known) : slideRoom();
}
// The tabs move once in a change (AR248): when they set off for a page with the Workspace button and it has none, or the other way round,
// they stay as they came, that much further from the page's buttons or nearer to them (there are DRAG_ROOM px between), until the next
// change of tab or of the window's width. So too when that button comes or goes once the page stands (its answer was late).
let workThen = null, stood = null, free = 0;   // stood: the room the tabs of the standing page were given   // free: how much further (less than 0: nearer) than the bar would have it
const freeOn = known => typeof known.work !== 'boolean' || workThen === null || workNext === null || workThen === workNext ? 0 : workNext ? -workWide : workWide;
function leaveFree(room) {
  const by = stood === null ? 0 : room - stood;
  free = Math.abs(Math.abs(by) - workWide) < 1.5 ? by : 0; stood = room - free;
  if (free) strip.style.marginRight = `${free}px`;
}
// The room where the open tab's page puts the strip: as it was the last time this address was open (a chat's buttons are
// its own), or this kind of page.
const roomOf = (tab, route) => rooms.get(`${route}|${roomKey(tab)}`) || rooms.get(roomKey(tab)) || (LEAD_PAGES.includes(tab) ? LEAD_PAGES.map(other => rooms.get(roomKey(other))).find(Boolean) : undefined);
let firstRoom = { route: '', room: null };
function goingRoom() {
  const route = activeTab()?.route, tab = routeTab(route);
  const known = withWork(roomOf(tab, route));
  if (known) return known;
  // Never open before: measured while its bar is still behind the old page, and kept until that page has landed.
  if (!swapped()) firstRoom = { route, room: barRoom() };
  return firstRoom.route === route ? firstRoom.room : null;
}
// The Workspace button can have come or gone since (a chat that wrote its first file meanwhile): so much less room, or more.
function withWork(known) {
  if (!known || workNext === null || known.work === null || workNext === known.work) return known;
  const by = workNext ? -workWide : workWide;
  return { room: known.room + by, wide: known.wide + by, work: workNext };
}
let workNext = null, workWide = 34;   // whether the page that comes has a Workspace button (null: not known), and what it takes
// Read after layout. Null where the bar has no such buttons at all.
function workHere() {
  const buttons = strip.parentElement === bar ? null : document.querySelector('.rd-chat-header .chat-pane-toolbar');
  if (!buttons?.getClientRects().length) return null;
  const width = buttons.querySelector('[data-pane-button=workspace]')?.getBoundingClientRect().width || 0;
  if (width) workWide = width + (parseFloat(getComputedStyle(buttons).columnGap) || 0);
  return width > 0;
}
let hereRoute = '';   // the address whose page the strip stands in
// From a chat to a page not seen yet: the plain bar is there, only hidden, and is measured as it is.
function barRoom() {
  if (!bar.hidden || barKind(routeTab(activeTab()?.route)) !== 'bar') return null;
  bar.hidden = false;
  const r = bar.getBoundingClientRect(), s = getComputedStyle(bar), wide = r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
  const line = getComputedStyle(bar, '::after'), hairline = line.content === 'none' ? 0 : parseFloat(line.width) || 0;   // before the window's own buttons
  bar.hidden = true;
  return { room: wide - 36 - DRAG_ROOM, wide: wide - hairline };
}
// Still in the old bar the strip only reaches further, or less far, than its place there: nothing beside it moves.
function steadyWidth(known = goingRoom()) {
  if (landed || !known) return;
  // The next page can be the one that stands here already (another chat put into the page, keepTabs).
  const stands = swapped() ? null : roomOf(html.dataset.view, hereRoute), here = hereRoute === activeTab()?.route ? withWork(stands) : stands;
  const by = freeOn(known);
  strip.style.flex = here || !swapped() ? '' : `0 0 ${known.wide - by}px`;
  strip.style.marginRight = here ? `${here.wide - known.wide + by}px` : by && swapped() ? `${by}px` : '';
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
  const sig = [nameOf(tab), tab.state || '', tab.route || '', tab.icon || ''].join('\u0001');
  const had = tabNodes.get(tab.id);
  if (had && had.sig === sig) { markOpen(had.node, active); markWaiting(had.node, waiting && active); return had.node; }
  const node = tabNode(tab, active);
  markWaiting(node, waiting && active);
  tabNodes.set(tab.id, { node, sig });
  return node;
}
// The open tab's page is on its way (app.js, after a moment): the ring turns where its icon is, and nothing else of the tab changes.
let waiting = false;
export function tabWaiting(on) {
  waiting = on;
  for (const { node } of tabNodes.values()) markWaiting(node, on && node.classList.contains('is-active'));
}
function markWaiting(node, on) {
  if (node.classList.contains('is-waiting') === on) return;
  node.classList.toggle('is-waiting', on);
  if (on) node.setAttribute('aria-busy', 'true'); else node.removeAttribute('aria-busy');
}
// The open tab's marks on a tab already drawn. How it looked is kept for slideTabs, which carries it over with the notch.
const relabelled = new Map();   // node -> its look before
function markOpen(node, active) {
  const tabIndex = active ? 0 : -1;
  if (node.tabIndex !== tabIndex) node.tabIndex = tabIndex;
  if (node.classList.contains('is-active') === active) return;
  if (!relabelled.has(node) && !reducedMotion.matches) relabelled.set(node, lookOf(node));
  node.classList.toggle('is-active', active);
  node.setAttribute('aria-selected', String(active));
}
const lookOf = node => { const x = node.querySelector('.wt-x'), name = node.querySelector('.wt-name');
  return { open: node.classList.contains('is-active'), color: getComputedStyle(node).color, weight: getComputedStyle(name).fontWeight, x: getComputedStyle(x).opacity }; };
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
// A tab that closed (or folded into "N more"): no longer a tab for anyone, only its picture, until it has shrunk to nothing.
function leave(node) {
  node.goneId = node.dataset.tabId;
  node.className = 'wt-gone';
  for (const name of ['role', 'tabindex', 'aria-selected', 'aria-label', 'aria-keyshortcuts', 'data-tab-id']) node.removeAttribute(name);
  node.setAttribute('aria-hidden', 'true');
  relabelled.delete(node);
}
let roomNow = 0;
let paintedAs = '';   // the tabs and the open one, as last painted
function paintT1() {
  hideCard();
  if (!tablist || !strip.contains(tablist)) buildT1();
  const list = tabs();
  const activeId = activeTab()?.id;
  const focused = document.activeElement?.closest?.('.wt-tab')?.dataset.tabId;
  const room = roomNow = steadyRoom();
  let fold = foldTabs(list, activeId, room);
  if (fold.hidden.length) fold = foldTabs(list, activeId, room - MORE_ROOM);
  // A tab whose name, state, address, icon and open-ness are unchanged keeps its node (and its focus and any slide in
  // progress); only a changed one is built again. Put in order without lifting the ones already in place.
  const keep = new Set(fold.shown.map(tab => tab.id));
  const nodes = fold.shown.map(tab => tabNodeFor(tab, tab.id === activeId));
  for (const id of [...tabNodes.keys()]) if (!keep.has(id)) tabNodes.delete(id);
  const drawnTabs = () => [...tablist.children].filter(n => !n.classList.contains('wt-gone'));
  // A tab that is drawn again (its name changed) takes its old node's place; one that is gone shrinks away where it was.
  for (const child of drawnTabs()) {
    if (nodes.includes(child)) continue;
    const next = nodes.find(n => n.dataset.tabId === child.dataset.tabId);
    if (next && !next.isConnected) child.replaceWith(next);
    else if (next || reducedMotion.matches || drag) child.remove();
    else leave(child);
  }
  nodes.forEach((node, i) => { const at = drawnTabs()[i]; if (at !== node) tablist.insertBefore(node, at || null); });
  slidePending = true;
  paintedAs = [list.map(tab => tab.id).join(), activeId].join('|');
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
  if (tab.id !== activeTab()?.id) onAim(tab.route);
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
    // Only to a tab that lost it: a person who writes in the page by now keeps it (the rest of a word went to the tab and was gone).
    if (refocus) { const id = refocus, now = document.activeElement; refocus = ''; if (!now || now === document.body || strip.contains(now)) tablist?.querySelector(`.wt-tab[data-tab-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }); }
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
  watchTools();
}
let painting = false;
// The next page is put together before anything moves (David, 2026-12-24: what stands still in the middle of a movement is
// the stutter): the tab pressed is marked at once, the strip waits for the page and sets off in the frame it comes in
// (app.js tabFade, startStrip). A page not there by then does not hold it: it sets off, and the page waits for its end.
const GATE_MS = 120;
let gate = 0, movesUntil = 0, expected = null;
export const stripMoves = () => Math.max(0, movesUntil - performance.now());
// What is known of the next page at the press (app.js), for tabs that set off before it is there: whether it has the Workspace button.
export function expectWork(work) { expected = work; }
export function startStrip(work = null) {
  if (!gate) { workNext = work ?? workNext; return; }   // set off already, before the answer: right with the page, not after it
  clearTimeout(gate); gate = 0; workNext = workThen = work;
  markNext();
  movesUntil = performance.now() + (reducedMotion.matches ? 0 : pace + 34);
  paintStrip(); follow();
}
function markNext(id = '') { for (const n of tablist?.querySelectorAll('.wt-tab') || []) if (n.classList.contains('is-next') !== (n.dataset.tabId === id)) n.classList.toggle('is-next'); }
// The root's classes change only when they really change: the strip repaints on any change to them (and so do others,
// such as Forge's terminal), so a no-op write (classList.remove of a class that is not there still rewrites the
// attribute) would repaint every frame.
function setClass(name, on) { if (html.classList.contains(name) !== on) html.classList.toggle(name, on); }
export function paintStrip() {
  if (painting || !installed || gate) return;
  // Repainting rebuilds the tabs, which would drop the one being dragged: wait for the drop.
  if (drag?.started) { paintHeld = true; return; }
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
    if (style !== 't1') strip.style.flex = strip.style.marginRight = '';
    if (style === 't1') paintT1(); else paintT3(!lead);
    wash.hidden = style !== 't1';
    cutSoon();
  } finally { painting = false; }
}
// A page was put in by a window tab change (app.js tabFade), or a chat's header has just been drawn: the strip goes to the
// bar this page has in the same task, so there is never a frame without the tabs or with the header's own name in their
// place. Nothing is measured here; where the tabs were drawn and where they are now is worked out after layout.
export function keepTabs() {
  if (!installed || !strip || !bar || !html.classList.contains('wt-on') || !stripWanted()) return;
  const lead = findLead();
  // Another conversation in the page that is there: its buttons are the ones beside the strip from now on.
  if (lead?.contains(strip) && !landed && !swapped() && strip.dataset.style === 't1') { hereRoute = activeTab()?.route || ''; steadyWidth(); cutSoon(); }
  if (lead && lead.contains(strip) || !lead && strip.parentElement === bar) return;
  place(strip.dataset.style || 't1', lead);
  if (strip.dataset.style === 't1') steadyWidth();
  cutSoon();
}
// The page whose header holds the strip is going: back to the window's own bar.
function leaveLead(lead) {
  if (!installed || !strip || !bar || strip.parentElement !== lead) return;
  place(strip.dataset.style || 't1', null);
  if (strip.dataset.style === 't1') steadyWidth();
}
// Moved as it stands: taken out and put in again, the browser worked out the page's styles twice (6 to 13 ms), in the very
// frame that builds the next page.
const put = (host, before = null) => (strip.isConnected && host.isConnected && host.moveBefore ? host.moveBefore(strip, before) : host.insertBefore(strip, before));
// Puts the strip in the bar the page on screen has: a chat's (or Kip's) header, or the window's own.
function place(style, lead) {
  const before = strip.parentElement;
  if (lead) markFadeParts();
  setClass('wt-in-chat', !!lead);
  if (lead) {
    const toggle = lead.querySelector(':scope > #chat-history-toggle');
    if (style === 't1') { if (strip.previousElementSibling !== toggle || strip.parentElement !== lead) put(lead, toggle ? toggle.nextSibling : lead.firstChild); }
    else if (strip.parentElement !== lead || strip.nextElementSibling) put(lead);
    bar.hidden = true;
  } else {
    if (strip.parentElement !== bar) put(bar);
    bar.hidden = false;
  }
  // Moved house: the tabs slide from where they were drawn in the old bar (slideTabs), and the notch is carried along.
  if (strip.parentElement !== before) slidePending = true;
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
// ...and when a Bots page's buttons come into the bar, change size there or leave it.
function watchTools() {
  const toolsSize = new ResizeObserver(() => { if (!sliding()) paintSoon(); });   // reports once when it starts to watch, too
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node.classList?.contains('bl-tools')) toolsSize.observe(node);
      for (const node of record.removedNodes) if (node.classList?.contains('bl-tools')) { toolsSize.unobserve(node); paintSoon(); }
    }
  }).observe(bar, { childList: true });
}
// The wash leaves the open tab's shape clear (below the tab's top), so the page shows through it.
let notchId = '', glideTimer = 0, missingSince = 0;
// One movement, one clock (2026-12-24): when a tab opens, closes or is switched to, its name, its x, the notch, the "+" and
// the other tabs all run from the same moment (`t0`, on the document's own clock), for --rd-dur-tab on --rd-ease.
//  - The tabs' widths are what moves the row: a new tab takes its room from nothing (it is scaled up from its left edge
//    while its margin gives the room), a closed one gives it back, and what comes after them, the "+" too, is pushed
//    along by the layout itself. So nothing can cross.
//  - The notch goes from where it was drawn to the open tab as it is drawn, so it lands with it.
//  - The strip has another starting point beside the history button than in the plain bar. It goes there with the same
//    movement, before the page itself changes when that place is known (`origins`).
let drawn = null, glideRun = null;
let pace = 240;   // --rd-dur-tab, read when a movement starts
const tabMs = () => pace;
const readEase = () => getComputedStyle(html).getPropertyValue('--rd-ease').trim() || 'cubic-bezier(.2,.8,.2,1)';
let ease = '';                // --rd-ease, read with the pace: asked for by each of a movement's animations, every answer had the browser work out the one before
const easeName = () => ease ||= readEase();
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
const clock = () => document.timeline.currentTime ?? performance.now();
const STEP = 1000 / 60;      // a movement's first step is in the frame it sets off in, with the open tab's look and the page: not one later
let curve = null;
const eased = t0 => { const ms = tabMs(); curve ||= easing(easeName()); return clock() - t0 >= ms ? 1 : curve((clock() - t0) / ms); };
function glide(t0) {
  if (reducedMotion.matches || !drawn) return;
  glideRun = { t0, from: { ...drawn } };
  wash.classList.add('is-gliding');
  clearTimeout(glideTimer);
  glideTimer = setTimeout(() => { wash.classList.remove('is-gliding'); glideRun = null; }, tabMs() + 80);
  follow();
}
// Draws the cut once this frame's layout is done (2026-12-11): a ResizeObserver hears its probe change size right after
// the browser lays the page out, when reading positions costs nothing. Reading them straight after a repaint, and every
// frame while following, made the browser lay out the whole half-built page again in the middle of each tab switch,
// up to 25 ms a frame, and the switch stuttered.
let cutProbe = null, cutWatch = null, cutTick = 1, refocus = '';
// Where each tab is drawn, and how wide: read after layout, never in the middle of a frame.
let spots = null, slidePending = false, pageEdge = 0, landed = true, landTimer = 0;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const flights = new Map();   // tab id -> { t0, from, to, grow }: a width on its way
const hops = new Map();      // tab id -> { t0, from }: a tab going to another place in the row
let tuck = null;             // { t0, from, to }: how far the last tab reaches under "N more" where even the open one has no room
let house = null;            // { t0, from, to }: how far the strip is drawn from where its bar has it
const origins = new Map();   // a kind of bar -> where the strip starts in it, from the page's left edge
const running = new Set();   // the strip's own animations
let held = [];               // those that stand until the whole movement is over: every tab's width, and the row's
let goals = null;            // where each tab is going, from the window's left edge, as laid out in the newest movement
let standing = [];           // the strip's way to the bar it is going to: it stands there until that bar has it
const letGo = () => { const all = held; held = []; all.forEach(a => a.cancel()); };
const barKind = tab => tab === 'kip' ? 'kip' : LEAD_PAGES.includes(tab) ? 'chat' : 'bar';
const kindNow = () => strip.parentElement === bar ? 'bar' : barKind(html.dataset.view);
const routeTab = route => { try { return parseRoute(route, location.origin).tab || ''; } catch { return ''; } };
const offsetOf = trip => trip ? trip.from + ((trip.to || 0) - trip.from) * eased(trip.t0) : 0;
function tabSpots() {
  const map = new Map(), left = tablist.getBoundingClientRect().left + offsetOf(house);
  map.host = strip.parentElement;
  map.origin = strip.getBoundingClientRect().left;
  map.past = pastRow(last => offsetOf(house) + offsetOf(hops.get(last.dataset.tabId))); map.more = more.hidden ? 0 : more.offsetWidth + 6;   // 6: its margin
  for (const n of tablist.querySelectorAll('.wt-tab')) { const r = n.getBoundingClientRect(); map.set(n.dataset.tabId, { left: r.left - left, width: r.width }); }
  return map;
}
function play(node, frames, t0, { done, own = true, ...options } = {}) {
  const animation = node.animate(frames, { duration: tabMs(), easing: easeName(), fill: 'backwards', ...options });
  animation.startTime = t0;
  setOff.push(animation);
  if (own) running.add(animation);
  animation.finished.then(() => { running.delete(animation); done?.(); }, () => running.delete(animation));
  return animation;
}
// The frame a movement sets off in can be a long one: it is the one that puts the next page in, and what follows is reckoned
// from the frame before it. The clock is set right at the next frame, so the first step is one frame's step, not a jump.
let setOff = [];
function setOffRight(now, frame) {
  const all = setOff;
  requestAnimationFrame(() => {
    const late = clock() - frame - 17;
    if (late < 4 || all !== setOff) return;
    for (const a of all) if (Math.abs(a.startTime - now) < .1) a.startTime = now + late;   // the browser rounds what it is given
    const trips = [...flights.values(), ...hops.values(), house, tuck, glideRun, ...[...tablist.querySelectorAll('.wt-gone')].map(n => n.leaving)];
    for (const trip of new Set(trips)) if (trip?.t0 === now) trip.t0 = now + late;
    if (goals?.at === now) goals.at += late;
    if (movesUntil) movesUntil += late;
  });
}
const tuckedBy = by => ({ marginRight: `${-by}px`, clipPath: `inset(-60px ${by - 12}px -60px -60px)` });   // 12: .wt-tabs overflow-clip-margin
// How far the last tab is drawn past the row's end; `moved`: how much of that is the tabs' own way over, not a want of room.
function pastRow(moved = () => 0) {
  const last = [...tablist.querySelectorAll('.wt-tab')].at(-1);
  return last ? Math.max(0, last.getBoundingClientRect().right - tablist.getBoundingClientRect().right - moved(last)) : 0;
}
function tuckTo(now, before) {
  const by = pastRow();
  // A row that got narrower than its tabs (a list docked) was drawn cut off at its end: folded now, it sets off from there, with
  // "N more" over it, not from the whole length of its tabs, which threw the "+" out to the right and back.
  const cut = now && before?.past > .5 ? before.past + (before.more || more.hidden ? 0 : more.offsetWidth + 6) : 0, is = now && tuck ? offsetOf(tuck) : by;
  if (now && tuck && Math.abs(tuck.to - by) < .5 && cut - is < .5) return;   // there already, or on its way there by its own clock
  tuck = { t0: now, from: Math.max(is, cut), to: by };
}
// While the bar itself slides (the sidebar, a list docking or going) nobody knows yet how wide a tab will be: held at the width it
// had in the middle of it, every tab jumped when it was let go, and the "+" went back and forth. So the widths stay the layout's own,
// frame by frame, and only what a tab does itself moves: a new one takes its room from nothing, the open one its larger share.
const share = node => node.classList.contains('is-active') ? { min: ACTIVE_MIN, shrink: .3 } : { min: TAB_MIN, shrink: 1 };   // window-tabs.css .wt-tab
const shareOf = ({ t0, from, to }) => ({ min: from.min + (to.min - from.min) * eased(t0), shrink: from.shrink + (to.shrink - from.shrink) * eased(t0) });
function looseTrip(node, trip, isNew, changed, now) {
  const to = share(node);
  if (!trip && isNew) trip = { t0: now, loose: true, grow: true };
  else if (changed && !trip?.grow) trip = { t0: now, loose: true, from: trip ? shareOf(trip) : to.shrink < 1 ? { min: TAB_MIN, shrink: 1 } : { min: ACTIVE_MIN, shrink: .3 }, to };
  if (!trip) return null;
  play(node, trip.grow ? [{ marginRight: `${-TAB_MAX}px`, flexShrink: 0, transform: 'scaleX(0)', opacity: 0 }, { marginRight: '0px', flexShrink: to.shrink, transform: 'scaleX(1)', opacity: 1 }]
    : [trip.from, trip.to].map(({ min, shrink }) => ({ minWidth: `${min}px`, flexShrink: shrink })), trip.t0);
  return trip;
}
const fixed = width => ({ width: `${width}px`, minWidth: '0px', flex: '0 0 auto' });
function slideTabs() {
  if (!tablist?.isConnected) return;          // between two pages: where they were last drawn is kept
  if (!slidePending) { spots = tabSpots(); if (landed && html.classList.contains('wt-t1') && Math.abs(pageEdge - edgeTo) < .5) {
    const is = { room: roomNow + free, wide: strip.offsetWidth + free, work: workHere() }, key = roomKey(html.dataset.view);
    hereRoute = activeTab()?.route || '';
    rooms.set(key, is); rooms.set(`${hereRoute}|${key}`, is);
  } return; }
  slidePending = false;
  const before = spots, gone = [...tablist.querySelectorAll('.wt-gone')], looks = [...relabelled];
  relabelled.clear();
  pace = parseFloat(getComputedStyle(html).getPropertyValue('--rd-dur-tab')) || 240; ease = readEase();
  const frame = clock(), now = frame - STEP, ms = pace, over = trip => now - trip.t0 >= ms;
  for (const animation of [...running]) animation.cancel();
  letGo(); setOff = [];
  standing.forEach(a => a.cancel()); standing = [];
  if (!before?.size || reducedMotion.matches || drag) {
    flights.clear(); hops.clear(); house = null; tuck = null;
    gone.forEach(n => n.remove());
    tuckTo(0);
    spots = tabSpots();
    origins.set(kindNow(), spots.origin - pageEdge);
    return;
  }
  // As laid out: nothing on its way, the closed tabs out of the row.
  gone.forEach(n => { n.style.display = 'none'; });
  const at = new Map(), row = tablist.getBoundingClientRect().left, origin = strip.getBoundingClientRect().left;
  const nodes = new Map([...tablist.querySelectorAll('.wt-tab')].map(n => [n.dataset.tabId, n]));
  for (const [id, n] of nodes) { const r = n.getBoundingClientRect(); at.set(id, { left: r.left - row, width: r.width }); }
  const live = [...flights.values()].filter(trip => !over(trip));
  const loose = before.host === strip.parentElement && (live.length ? live.every(trip => trip.loose) : clock() < edgeEnds || sliding());   // the slide's own event comes a frame after its start
  tuckTo(loose ? 0 : now, before);
  gone.forEach(n => { n.style.display = ''; });
  origins.set(kindNow(), origin - pageEdge);
  // The widths. One already on its way to where it still goes carries on by its own clock; anything else sets off now.
  for (const [id, { width }] of at) {
    const was = before.get(id);
    let trip = flights.get(id);
    if (trip && over(trip)) trip = null;
    if (loose) {
      trip = looseTrip(nodes.get(id), trip, !was, looks.some(([node, was]) => node === nodes.get(id) && was.open !== node.classList.contains('is-active')), now);
      if (trip) flights.set(id, trip); else flights.delete(id);
      continue;
    }
    if (trip?.grow) trip = { ...trip, to: width };
    else if (trip && Math.abs(trip.to - width) > .5) trip = null;
    if (!trip && !was) trip = { t0: now, from: 0, to: width, grow: true };
    else if (!trip && Math.abs(was.width - width) > .5) trip = { t0: now, from: was.width, to: width };
    if (trip) flights.set(id, trip); else flights.delete(id);
    const steps = !trip ? [fixed(width), fixed(width)] : trip.grow ? shrunk(width).reverse() : [fixed(trip.from), fixed(trip.to)];
    held.push(play(nodes.get(id), steps, trip?.t0 ?? now, { fill: 'both' }));
  }
  for (const id of [...flights.keys()]) if (!at.has(id)) flights.delete(id);
  for (const node of gone) {
    node.leaving ||= { t0: now, width: before.get(node.goneId)?.width || 0 };
    if (over(node.leaving) || !node.leaving.width) node.remove();
    else play(node, shrunk(node.leaving.width), node.leaving.t0, { fill: 'both', done: () => node.remove() });
  }
  // The row is as wide as its tabs are drawn, on every frame: squeezed to the room it is going to, the "+" stood on the last
  // tab until the widths had caught up. This one starts last, so it ends last, and the layout is on its own again.
  if (!loose && (flights.size || gone.length)) {
    // Where the row is squeezed at rest ("N more" stands on the last tab's end), it is so all the way: "+" lands where it stays.
    if (tuck.from || tuck.to) held.push(play(tablist, [tuckedBy(tuck.from), tuckedBy(tuck.to)], tuck.t0, { fill: 'both' }));
    const row = { flex: '0 0 auto' }; held.push(play(tablist, [row, row], now, { fill: 'both', done: letGo }));
  } else letGo();
  // Another place in the row (a tab dragged there): it slides over.
  const both = (a, b) => [...a.keys()].filter(id => b.has(id)).join();
  if (both(before, at) !== both(at, before)) for (const [id, { left }] of at) {
    const from = before.has(id) ? before.get(id).left - left : 0;
    if (Math.abs(from) > .5) hops.set(id, { t0: now, from }); else hops.delete(id);
  }
  for (const [id, trip] of [...hops]) {
    if (over(trip) || !at.has(id)) hops.delete(id);
    else play(nodes.get(id), [{ translate: `${trip.from}px` }, { translate: '0px' }], trip.t0, { composite: 'add' });
  }
  // The strip's place. In its next bar it goes on from where it was drawn. Still in the old one, with a tab of the other
  // kind just opened, it sets off for its place in the next bar at once, when that place is known.
  if (before.host && before.host !== strip.parentElement) {
    const by = before.origin - origin;
    if (house && Math.abs(house.to + by) < 1.5) house = { t0: house.t0, from: house.from + by, to: 0 };
    else { house = { t0: now, from: offsetOf(house) + by, to: 0 }; if (glideRun) glide(now); }
  } else {
    if (!landed && !origins.has('bar') && bar.hidden) {   // never shown yet: where it would start
      bar.hidden = false; origins.set('bar', bar.getBoundingClientRect().left + parseFloat(getComputedStyle(bar).paddingLeft) - pageEdge); bar.hidden = true;
    }
    const kind = kindNow(), next = landed ? kind : barKind(routeTab(activeTab()?.route));
    const to = next !== kind && origins.has(next) ? origins.get(next) - origins.get(kind) : 0;
    if ((house?.to || 0) !== to) house = { t0: now, from: offsetOf(house), to };
  }
  if (house && !house.to && (over(house) || Math.abs(house.from) < .5)) house = null;
  if (house) standing = [...tablist.children, more, add].map(node => play(node, [{ translate: `${house.from}px` }, { translate: `${house.to}px` }], house.t0, { composite: 'add', fill: 'both' }));
  // The name and the x of the two tabs that changed places as the open one.
  for (const [node, was] of looks) {
    if (!node.isConnected) continue;
    node.looks?.forEach(a => a.cancel());
    const is = lookOf(node), [name, x] = [node.querySelector('.wt-name'), node.querySelector('.wt-x')], own = { own: false };
    node.looks = [play(node, [{ color: was.color }, { color: is.color }], now, own), play(name, [{ fontWeight: was.weight }, { fontWeight: is.weight }], now, own), play(x, [{ opacity: was.x }, { opacity: is.x }], now, own)];
  }
  goals = new Map([...at].map(([id, { left, width }]) => [id, { left: row + left + (house?.to || 0), right: row + left + width + (house?.to || 0) }]));
  goals.at = now;
  if (loose) goals = null;   // the notch follows the tab as it is drawn
  spots = tabSpots();
  setOffRight(now, frame);
}
// A tab from its full width to nothing, toward its left edge: what comes after it follows its margin.
const shrunk = width => [{ ...fixed(width), marginRight: '0px', transform: 'scaleX(1)', opacity: 1 }, { ...fixed(width), marginRight: `${-width}px`, transform: 'scaleX(0)', opacity: 0 }];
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
  // As drawn: a tab that slides, grows or changes its width carries the cut with it.
  const r = node?.getClientRects().length ? node.getBoundingClientRect() : null;
  // Between two pages the strip can be without a bar for a frame. The notch stays where it was meanwhile, but never for long.
  if (!r && !drag && notchId && html.classList.contains('wt-t1')) {
    missingSince ||= performance.now();
    if (performance.now() - missingSince < 250) return;
  } else missingSince = 0;
  const p = probe.getBoundingClientRect(), ps = getComputedStyle(probe);
  pageEdge = p.left;
  // Another tab is the open one: the notch sets off for it from where it is drawn, in the frame its name does.
  const activeId = node?.dataset.tabId || '';
  if (activeId && notchId && activeId !== notchId) glide(clock() - STEP);
  if (activeId) notchId = activeId;
  let tab = r ? { left: r.left, right: r.right, top: r.top } : null;
  if (tab && glideRun) {
    // To where the tab will be, not to where it is by now: that one is on its way too, and the notch would run ahead of it.
    const { t0, from } = glideRun, k = eased(t0), rest = house ? house.to - offsetOf(house) : 0;
    const to = goals && goals.at >= t0 - 1 ? goals.get(activeId) : null, left = to ? to.left : tab.left + rest, right = to ? to.right : tab.right + rest;
    if (k < 1) tab = { left: from.left + (left - from.left) * k, right: from.right + (right - from.right) * k, top: tab.top, moving: true };
    else glideRun = null;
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
    // On its way the notch is drawn where it is, not on the nearest whole pixel: beside the tabs it went in small steps.
    const px = v => (tab.moving ? Math.round(v * 10) / 10 : Math.round(v));
    const r = tabRadius, xl = px(tab.left) + .5, xr = px(tab.right) - .5, yt = Math.round(tab.top) + .5;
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
const QUIET_CLASSES = new Set(['tab-fade', 'tab-fade-go', 'wt-fade-out', 'wt-fade-wait', 'wt-fade-in', 'wt-on', 'wt-t1', 'wt-t3', 'wt-in-chat']);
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
  requestAnimationFrame(() => setTimeout(() => { paintQueued = false; readEdge(); paintStrip(); follow(); }, 0));
}

// A tab opened, closed, moved or switched to: painted in the press's own task, while the page on screen is still the whole
// old one and measuring it costs nothing. Everything else (a name, a state) is painted after the frame.
function paintTabs() {
  const key = [tabs().map(tab => tab.id).join(), activeTab()?.id].join('|');
  if (key === paintedAs || !strip?.isConnected || strip.dataset.style !== 't1' || html.classList.contains('wt-fade-wait')) { paintSoon(); return; }
  if (key.split('|')[1] !== paintedAs.split('|')[1]) {
    landed = false; readEdge();
    // A page that opens inside the one on screen (Forge's chats) has no fade to end.
    clearTimeout(landTimer); landTimer = setTimeout(() => { landed = true; paintSoon(); }, 2500);
    free = 0; stood = workThen = null;
    if (!drag) { if (!gate) { expected = null; gate = setTimeout(() => startStrip(expected), GATE_MS); } markNext(activeTab()?.id); return; }
  }
  if (gate) return;
  paintStrip(); follow();
}

// Ctrl+T opens a new tab (Browse keeps its own; Ctrl+L and Ctrl+Tab are goToBox.js and tabSwitcher.js).
function stripKeys(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 't') return;
  if (!stripWanted() || document.querySelector('#tab-switcher, .wt-go')) return;
  event.preventDefault();
  openTab('/');
}

export function installTabStrip({ goTo, aim } = {}) {
  installChatRowTabClicks();   // middle-click and Ctrl+click on a chat row open it in a tab (chatTabOpen.js)
  if (installed) return;
  installed = true;
  if (goTo) openGoTo = goTo;
  onAim = aim || onAim;
  onTabsChange(paintTabs);
  document.addEventListener('kairos:layout', paintSoon);
  document.addEventListener('kairos:top-bar-lead', event => { if (event.detail?.leaving) leaveLead(event.detail.leaving); else keepTabs(); paintSoon(); });
  document.addEventListener('kairos:tab-fade-end', () => { clearTimeout(landTimer); stood = roomNow; landed = true; paintSoon(); });
  desktop.addEventListener('change', paintSoon);
  addEventListener('resize', () => { free = 0; stood = null; paintSoon(); });
  addEventListener('keydown', stripKeys);
  // A class change on the root repaints the strip, except one that only moves a tab's fade along or is the strip's own
  // (2026-12-11): each repaint reads where things are, which made the browser work out the half-built page in a task of
  // its own, up to 18 ms, two to three times in a switch into a chat.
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
