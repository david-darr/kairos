// The desktop sidebar (desktop redesign, 2026-10-28; round 2, 2026-11-17: the mock's Personal sidebar, as a
// glass panel). Expanded: Home, Chats and Bots in one group with ONE selection capsule that slides
// between rows on the snappy spring, the pinned grid with Edit (edit mode: tiles wiggle, a - unpins, a tile can
// be dragged to reorder), then the running chats (Active) and the chats of the past three days (Recent; David,
// 2026-12-09: sidebarRecent.js), each with the chat menu on right-click or the menu key. The footer holds Search with the collapse button
// beside it, then All tabs, which lists every shown tab by its Settings > Layout group and, last, the apps
// (Forge and Browse, with their marks). Collapsed, the same items are a 64 px icon rail (redesign-sidebar.css).
// Kip has its own row between Chats and Bots (2026-12-04): its face, its name, a dot for a note and a count for what needs the person.
// Bots has its own row in that group (2026-11-17). New chat left the group and Chat history became Chats, above Bots (David,
// 2026-11-17): Home is the New chat screen now, so it starts a fresh chat itself. Any other tab can join that group
// under Bots (layout.js `top`): right-click a tab, or drag a pin up in Edit. Phones keep their own drawer; Forge, Bots and Browse keep their own nav and get only the Search row. Every tab
// button stays a `.nav-item[data-tab]`, so app.js marks the open tab the same way as before.
import { api, el, toast } from './api.js';
import { ICONS } from './icons.js';
import * as chatStream from './chatStream.js';
import { familyOrder, foldButton, placeRow, onFoldChange } from './chatFamilyTree.js';
import { getLayout, setPinned, setTop, FIXED_TOP, MAX_TOP } from './layout.js';
import { appMark, APPS } from './appMarks.js';
import { showConversationMenu } from './redesignConversations.js';
import { kipRow } from './kipRow.js';
import { recentChats, nextMidnight, RECENT_DAYS } from './sidebarRecent.js';

let cleanup = () => {};
let focusEditNext = false;   // after a minus unpins a tile, the rebuild puts focus on Done
let editingPins = false;   // Edit mode survives the sidebar's rebuilds (a layout change rebuilds it)
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function tabButton(item, onClick, extra = '') {
  const button = el('button', { type: 'button', class: `nav-item rd-press ${extra}`.trim(), 'data-tab': item.id, 'aria-label': item.label });
  button.innerHTML = `${item.svg}<span></span>`;
  button.querySelector('span').textContent = item.label;
  // An app's own mark (Bots) replaces the tab's plain icon; the row keeps its 18px icon slot.
  if (item.mark) button.querySelector('svg')?.replaceWith(appMark(item.mark, 18, { live: false }));
  button.addEventListener('click', onClick);
  return button;
}

// An All tabs tile: its icon in a box above its name. `<i>` holds the icon so every `.nav-item > span` is a label.
function tileButton(item, onClick) {
  const button = el('button', { type: 'button', class: 'nav-item rd-press rd-atile', 'data-tab': item.id, 'aria-label': item.label });
  const box = el('i', { class: 'rd-atile-ico', 'aria-hidden': 'true' });
  if (item.mark) box.append(appMark(item.mark, 34, { live: true })); else box.innerHTML = item.svg;
  button.append(box, el('span', { text: item.label }));
  button.addEventListener('click', onClick);
  return button;
}

// Search sits at the bottom of the sidebar, just above the line over the footer, with the collapse
// button beside it (David, 2026-10-28), in Kairos and in Forge alike. Returns the undo, which puts
// the collapse button back in the header (phones).
export function mountSearchRow(openSearch) {
  const search = actionButton(ICONS.search, 'Search', 'rd-search', openSearch);
  search.id = 'rd-search';
  const toggle = document.getElementById('sidebar-toggle');
  const searchRow = el('div', { id: 'rd-search-row', class: 'rd-search-row' }, [search, toggle]);
  document.getElementById('rd-search-row')?.remove();
  document.getElementById('sidebar-footer').before(searchRow);
  return () => { document.querySelector('#sidebar .sidebar-header')?.append(toggle); searchRow.remove(); };
}

function actionButton(icon, label, cls, onClick) {
  const button = el('button', { type: 'button', class: `nav-item rd-nav-action rd-press ${cls}`, 'aria-label': label });
  button.innerHTML = `${icon}<span></span>`;
  button.querySelector('span').textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

// A chat that belongs to Forge (the list's is_forge, or a session's forge record) carries a Forge
// mark wherever chats are listed, and opens in Forge (David, 2026-10-28).
export const isForgeChat = session => !!(session?.is_forge || session?.forge);
export function forgeTag() {
  return el('span', { class: 'rd-forge-tag', title: 'A Forge chat' }, [el('span', { text: 'Forge' })]);
}

// The tab menu's line icons, at the menu glyph's 16 px.
const MI = body => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const MENU_ICONS = {
  up: MI('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  down: MI('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  pin: MI('<path d="M9 4h6l-1 6 3 3H7l3-3-1-6z"/><path d="M12 16v4"/>'),
  unpin: MI('<path d="M9 4h6l-1 6 3 3H7l3-3-1-6z"/><path d="M12 16v4M4 4l16 16"/>'),
};

const MINUS = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 12h12"/></svg>';

/**
 * Build the desktop sidebar into #nav and the footer.
 * @param {object} o
 * @param {HTMLElement} o.nav            #nav
 * @param {Map} o.items                  every known tab: id -> {id, label, svg}
 * @param {Array} o.groups               layout.js sidebarLayout() groups (hidden tabs left out)
 * @param {string[]} o.pinned            pinned tab ids, in order
 * @param {string[]} [o.apps]            the apps beyond Kairos this person may open ('forge', 'browse'), for All tabs
 * @param {(mode: string) => void} [o.openApp]
 * @param {(id: string, options?: object) => void} o.switchTab
 * @param {() => void} o.openSearch
 * @param {() => void} o.openHistory
 * @param {() => void} [o.openBots]    the Bots row: Bots home and its popup (botsPopout.js)
 * @param {() => void} o.editPins        opens Settings > Layout
 */
export function renderDesktopNav({ nav, items, groups, pinned, top = [], apps = [], openApp = () => {}, switchTab, openSearch, openHistory, openBots, editPins }) {
  // A rebuild (layout change, resize across the desktop width) keeps keyboard focus on the same tab.
  const focusedTab = document.activeElement?.closest?.('#sidebar .nav-item[data-tab]')?.dataset.tab;
  const focusedEdit = document.activeElement?.classList?.contains('rd-pins-edit') || focusEditNext;
  focusEditNext = false;
  cleanup();
  const sidebar = document.getElementById('sidebar');
  const go = id => () => switchTab(id);
  const home = items.get('home');
  const history = actionButton(ICONS.chats, 'Chats', 'rd-history-trigger', openHistory);
  history.setAttribute('aria-haspopup', 'dialog'); history.setAttribute('aria-expanded', 'false');
  const cap = el('span', { class: 'rd-nav-cap', 'aria-hidden': 'true' });
  // With a popup to open, the Bots row says so, as the Chats row does (2026-11-20).
  const botsButton = (row, popup) => { if (popup) { row.setAttribute('aria-haspopup', 'dialog'); row.setAttribute('aria-expanded', 'false'); } return row; };
  const bots = items.get('botsHome');
  // Bots is a mode of Kairos, so its row opens Bots home like any tab and carries the needs-you count (app.js).
  // Any other tab can join them under Bots (layout.js `top`). Each sits in a cell, so Edit mode can give it a minus.
  top = top.filter(id => items.has(id));
  const topCells = top.map(id => {
    const row = tabButton(items.get(id), event => { if (editingPins) { event.preventDefault(); return; } switchTab(id); }, 'rd-top-row');
    return el('div', { class: 'rd-top-cell', 'data-top': id }, [row]);
  });
  // Kip's row is fixed: not removable, and not part of the layout. It joins the sidebar once the server says this account has a Kip (kipRow.js).
  const kipSlot = document.createComment('kip');
  const primary = el('div', { id: 'rd-primary', class: 'rd-primary', role: 'group', 'aria-label': 'Main actions' }, [cap, tabButton(home, go('home')), history, kipSlot, ...(bots ? [botsButton(tabButton(bots, openBots || go('botsHome'), 'rd-bots-row'), !!openBots)] : []), ...topCells]);
  const kip = kipRow(() => { if (!editingPins) switchTab('kip'); }, kipSlot);
  // Right-click any tab (a top row, a pin, an All tabs tile) to move it to the top or back, or pin or unpin it. It is the
  // app's own context menu (the conversation menu, redesignConversations.js): a small popup at the pointer, kept on screen,
  // closed by Escape, a pick or a click outside, with focus back on the tab. (It was Bots' menu, which is styled only in
  // Bots mode, so in Kairos it fell to the foot of the page as an unstyled strip; David, 2026-12-01.)
  const tabMenu = (id, anchor, event) => {
    if (FIXED_TOP.includes(id) || !items.has(id)) return;
    const saved = getLayout(), up = saved.top.includes(id), pin = saved.pinned.includes(id), full = saved.top.length >= MAX_TOP;
    // The keyboard's menu key has no pointer: the menu opens under the tab instead.
    const box = anchor.getBoundingClientRect(), pointer = event && (event.clientX || event.clientY);
    showConversationMenu({ row: anchor, label: `${items.get(id).label} options`,
      x: pointer ? event.clientX : box.left, y: pointer ? event.clientY : box.bottom + 4, actions: [
        up ? { label: 'Remove from top', svg: MENU_ICONS.down, run: () => setTop(saved.top.filter(t => t !== id)) }
          : { label: full ? `Move to top (up to ${MAX_TOP})` : 'Move to top', svg: MENU_ICONS.up, disabled: full, run: () => setTop([...saved.top, id]) },
        pin ? { label: 'Unpin', svg: MENU_ICONS.unpin, run: () => setPinned(saved.pinned.filter(p => p !== id)) }
          : { label: 'Pin', svg: MENU_ICONS.pin, run: () => setPinned([...saved.pinned, id]) },
      ] });
  };
  const withMenu = (node, id) => { node.addEventListener('contextmenu', event => { if (!FIXED_TOP.includes(id)) { event.preventDefault(); tabMenu(id, node, event); } }); return node; };
  topCells.forEach(cell => withMenu(cell.firstChild, cell.dataset.top));
  document.getElementById('rd-primary')?.remove();
  const removeSearchRow = mountSearchRow(openSearch);
  // Before the Updates row (redesignShell.js), which sits just above #nav.
  (document.getElementById('rd-jump') || nav).before(primary);

  // The one selection capsule: it sits under Home while Home is open, which includes a fresh chat (Home is the New chat
  // screen since 2026-11-17), or under a tab added to the top while that tab is open, and slides between them on the
  // snappy spring. No capsule on any other screen; Chats opens a popout.
  let capReady = false;
  // The capsule moves once a frame at most, in the frame's own layout (2026-12-11): placed straight from the observers,
  // it measured the rows in the middle of a tab switch, which made the browser lay out the half-built page again (13-16 ms).
  let capFrame = 0;
  // Measured after the frame is drawn (the task after its animation frame), when the rows' places are already worked out.
  const placeCap = () => { if (!capFrame) capFrame = requestAnimationFrame(() => setTimeout(() => { capFrame = 0; drawCap(); }, 0)); };
  const drawCap = () => {
    const target = primary.querySelector('.nav-item[data-tab].active') || primary.querySelector('.nav-item[data-tab="home"].is-selected');
    if (!target) { cap.style.opacity = '0'; return; }
    const box = target.closest('.rd-top-cell') || target;
    cap.style.height = `${target.offsetHeight}px`;
    cap.style.transform = `translateY(${box.offsetTop}px)`;
    cap.style.opacity = '1';
    if (!capReady) requestAnimationFrame(() => { capReady = true; cap.classList.add('is-ready'); });
  };
  const syncFresh = () => {
    // A fresh chat is Home's screen: its row is selected there too.
    const homeRow = primary.querySelector('.nav-item[data-tab="home"]');
    const fresh = document.documentElement.dataset.view === 'chat' && !document.querySelector('#chat-messages')?.dataset.sessionId;
    homeRow?.classList.toggle('is-selected', fresh);
    placeCap();
  };
  const watchPrimary = new MutationObserver(placeCap);
  watchPrimary.observe(primary, { attributes: true, attributeFilter: ['class', 'data-key'], childList: true, subtree: true });  // Kip's row appearing or gaining a second line moves the rows under it
  const watchPage = new MutationObserver(syncFresh);
  watchPage.observe(document.documentElement, { attributes: true, attributeFilter: ['data-view'] });
  const content = document.getElementById('content');
  if (content) watchPage.observe(content, { attributes: true, attributeFilter: ['data-session-id'], subtree: true });
  document.addEventListener('kairos:chat-session', syncFresh);
  const onHistory = event => {
    const on = !!event.detail?.open;
    history.setAttribute('aria-expanded', String(on)); history.classList.toggle('is-open', on);
  };
  document.addEventListener('kairos:chat-history', onHistory);
  onHistory({ detail: { open: document.documentElement.classList.contains('rd-history-docked') } });
  requestAnimationFrame(syncFresh);

  // -- Pinned: the grid, and Edit mode ---------------------------------------------------------------
  const edit = el('button', { type: 'button', class: 'rd-pins-edit rd-press', text: 'Edit', 'aria-label': 'Edit pinned tabs', 'aria-pressed': 'false' });
  const grid = el('div', { class: 'rd-pin-grid', role: 'group', 'aria-label': 'Pinned tabs' });
  const more = el('button', { type: 'button', class: 'rd-pins-more', text: 'Add or arrange in Settings', onclick: editPins });
  const pins = el('section', { class: 'rd-pins' }, [
    el('div', { class: 'rd-nav-section-head' }, [el('span', { class: 'nav-group-label', text: 'Pinned' }), edit]), grid, more]);
  // Pins hidden in Settings > Layout stay saved; the strip only reorders and removes what it shows.
  const savePins = visible => setPinned([...visible, ...getLayout().pinned.filter(id => !visible.includes(id))]);
  const move = (id, by) => {
    const list = pinned.slice(), at = list.indexOf(id), to = at + by;
    if (at < 0 || to < 0 || to >= list.length) return;
    list.splice(to, 0, ...list.splice(at, 1));
    savePins(list);
  };
  const drawPins = () => {
    pins.classList.toggle('is-editing', editingPins);
    edit.textContent = editingPins ? 'Done' : 'Edit';
    edit.setAttribute('aria-pressed', String(editingPins)); edit.setAttribute('aria-label', editingPins ? 'Done editing pinned tabs' : 'Edit pinned tabs');
    more.hidden = !editingPins;
    // Edit mode on the top's added rows: a minus sends one back down (its pin, if any, shows again), drag reorders,
    // and a pin dragged up onto the group joins it.
    primary.classList.toggle('is-editing', editingPins);
    for (const cell of topCells) {
      cell.querySelector('.rd-pin-x')?.remove();
      cell.draggable = editingPins;
      if (!editingPins) continue;
      const id = cell.dataset.top, label = items.get(id).label;
      const minus = el('button', { type: 'button', class: 'rd-pin-x rd-top-x', 'aria-label': `Remove ${label} from the top`,
        onclick: () => { focusEditNext = true; setTop(getLayout().top.filter(t => t !== id)); } });
      minus.innerHTML = MINUS;
      cell.append(minus);
    }
    // Bots has its own row above, so a layout that still pins it keeps the pin saved but draws it once; a tab
    // moved to the top is drawn there only.
    grid.replaceChildren(...pinned.filter(id => id !== 'botsHome' && !top.includes(id)).map(id => {
      const open = go(id);
      const tile = tabButton(items.get(id), event => { if (editingPins) { event.preventDefault(); toast('Drag to reorder or up to the top, or tap the minus to unpin'); return; } open(); }, 'rd-pin');
      withMenu(tile, id);
      const cell = el('div', { class: 'rd-pin-cell', 'data-pin': id });
      cell.append(tile);
      if (editingPins) {
        // Edit mode: a - unpins, the tile can be dragged to a new place, Alt+Arrow moves it from the keyboard.
        const label = items.get(id).label;
        const minus = el('button', { type: 'button', class: 'rd-pin-x', 'aria-label': `Unpin ${label}`, onclick: () => { focusEditNext = true; setPinned(getLayout().pinned.filter(p => p !== id)); } });
        minus.innerHTML = MINUS;
        cell.append(minus);
        cell.draggable = true;
        tile.setAttribute('aria-description', 'Drag to reorder or up to the top, or Alt and the arrow keys (Alt+Up moves it to the top)');
        cell.addEventListener('dragstart', event => { event.dataTransfer.setData('text/x-kairos-pin', id); event.dataTransfer.effectAllowed = 'move'; cell.classList.add('is-dragging'); });
        cell.addEventListener('dragend', () => cell.classList.remove('is-dragging'));
        cell.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('text/x-kairos-pin')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } });
        cell.addEventListener('drop', event => {
          const from = event.dataTransfer.getData('text/x-kairos-pin');
          if (!from || from === id) return;
          event.preventDefault();
          const list = pinned.filter(p => p !== from); list.splice(list.indexOf(id) + (pinned.indexOf(from) < pinned.indexOf(id) ? 1 : 0), 0, from);
          savePins(list);
        });
        tile.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp');
        tile.addEventListener('keydown', event => {
          if (!event.altKey) return;
          if (event.key === 'ArrowUp') { event.preventDefault(); addTop(id); return; }
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault(); move(id, event.key === 'ArrowLeft' ? -1 : 1);
        });
      }
      return cell;
    }));
  };
  const addTop = id => {
    const saved = getLayout().top;
    if (saved.includes(id)) return;
    if (saved.length >= MAX_TOP) { toast(`The top holds up to ${MAX_TOP} added tabs`); return; }
    setTop([...saved, id]);
  };
  // Drops on the top group: a pin joins it; one of its own rows moves to where it was dropped.
  primary.addEventListener('dragover', event => {
    if (!editingPins || !['text/x-kairos-pin', 'text/x-kairos-top'].some(t => event.dataTransfer.types.includes(t))) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move'; primary.classList.add('is-drop-target');
  });
  primary.addEventListener('dragleave', event => { if (!primary.contains(event.relatedTarget)) primary.classList.remove('is-drop-target'); });
  primary.addEventListener('drop', event => {
    primary.classList.remove('is-drop-target');
    const pin = event.dataTransfer.getData('text/x-kairos-pin'), own = event.dataTransfer.getData('text/x-kairos-top');
    if (pin) { event.preventDefault(); addTop(pin); return; }
    if (!own) return;
    event.preventDefault();
    const over = event.target.closest?.('.rd-top-cell')?.dataset.top;
    const list = getLayout().top.filter(t => t !== own);
    list.splice(over && over !== own ? list.indexOf(over) + (top.indexOf(own) < top.indexOf(over) ? 1 : 0) : list.length, 0, own);
    setTop(list);
  });
  for (const cell of topCells) {
    cell.addEventListener('dragstart', event => { event.dataTransfer.setData('text/x-kairos-top', cell.dataset.top); event.dataTransfer.effectAllowed = 'move'; cell.classList.add('is-dragging'); });
    cell.addEventListener('dragend', () => cell.classList.remove('is-dragging'));
  }
  edit.addEventListener('click', () => { editingPins = !editingPins; drawPins(); });
  // The rail hides Edit and Done, so collapsing leaves edit mode instead of leaving the pins stuck wiggling.
  const watchRail = new MutationObserver(() => { if (editingPins && document.documentElement.classList.contains('sidebar-collapsed')) { editingPins = false; drawPins(); } });
  watchRail.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  drawPins();

  // Active: chats working now. Recent: the chats of the past three days, newest first (sidebarRecent.js), up to its cap,
  // then a link to the Chats popout for the rest. Before the first read nothing shows; after it, an empty sidebar says so.
  const activeList = el('div', { class: 'rd-chat-list', role: 'list' });
  const recentList = el('div', { class: 'rd-chat-list', role: 'list' });
  // The link opens Chats; with Chats already open it leaves it as it is (openHistory toggles).
  const recentMore = el('button', { type: 'button', class: 'rd-chats-more rd-press', hidden: true,
    onclick: () => { if (!document.documentElement.classList.contains('rd-history-docked')) openHistory(); } });
  const recentEmpty = el('p', { class: 'rd-chats-empty', hidden: true, tabindex: '-1', text: `No chats in the past ${RECENT_DAYS} days.` });
  const activeSection = el('section', { class: 'rd-chats rd-chats-active', hidden: true, 'aria-label': 'Active chats' }, [el('span', { class: 'nav-group-label', text: 'Active', 'aria-hidden': 'true' }), activeList]);
  const recentSection = el('section', { class: 'rd-chats rd-chats-recent', hidden: true, tabindex: '-1', 'aria-label': 'Recent chats' }, [el('span', { class: 'nav-group-label', text: 'Recent', 'aria-hidden': 'true' }), recentList, recentEmpty, recentMore]);
  nav.replaceChildren(pins, activeSection, recentSection);
  if (focusedTab && (!document.activeElement || document.activeElement === document.body)) {
    document.querySelector(`#sidebar .nav-item[data-tab="${CSS.escape(focusedTab)}"]`)?.focus({ preventScroll: true });
  } else if (focusedEdit && (!document.activeElement || document.activeElement === document.body)) edit.focus({ preventScroll: true });

  let sessions = [], loaded = false, disposed = false, timer = null, retry = null, midnight = null, projects = null;
  let ownMenu = null, pending = 0;   // this list's open menu, and its actions still running (busy() below)
  const openChat = (session, forge) => switchTab(forge ? 'forgeSession' : 'chat', { sessionId: session.id });
  // The chat menu (chatRowActions.js, the Chats popout's own): Open, Open in new window, Rename, Star, Move to Project,
  // Open side by side, Delete. Right-click opens it at the pointer; the menu key or Shift+F10 under the row.
  // Loaded on first use, so the sidebar's start-up does not pull in the side-by-side chat and everything it needs.
  // While an action runs (Move to Project reading the projects, Rename loading the chat view, Delete asking) the list holds
  // still, so the row it works on stays on the page; a menu the action opens (the projects) counts as this list's own.
  const chatMenu = async (button, session, forge, event) => {
    const box = button.getBoundingClientRect(), pointer = event && (event.clientX || event.clientY);
    pending++;
    let actions;
    try {
      const [{ chatRowActions }] = await Promise.all([import('./chatRowActions.js'), import('./chatArchive.js').then(m => m.archiveOn())]);
      actions = chatRowActions({ session, row: button, reload: load,
        projects: async () => (projects ||= await api('/api/projects').catch(() => null)) || [] });
    } finally { pending--; }
    if (disposed || !button.isConnected) return;
    // Delete: the rows after this one, then the rows before it (nearest first), so focus can go to the nearest that is left.
    const listOf = button.closest('.rd-chat-list');
    const rows = listOf ? [...listOf.querySelectorAll('.rd-chat-row')].filter(r => r.getClientRects().length).map(r => r.dataset.sessionId) : [];
    const at = rows.indexOf(session.id);
    const nearest = at < 0 ? [] : [...rows.slice(at + 1), ...rows.slice(0, at).reverse()];
    const held = actions.map(action => ({ ...action, run: async () => {
      pending++;
      let result;
      try { result = await action.run(); } finally { pending--; ownMenu = document.querySelector('.rd-conversation-menu'); paint(); }
      if (action.label === 'Delete' && result === true && !disposed) focusAfterDelete(session.id, nearest, listOf);
    } }));
    showConversationMenu({ row: button, session, label: `${session.title || 'Chat'} actions`,
      x: pointer ? event.clientX : box.left + 8, y: pointer ? event.clientY : box.bottom + 4,
      open: () => openChat(session, forge), actions: held });
    ownMenu = document.querySelector('.rd-conversation-menu');
  };
  const row = (session, running) => {
    const forge = isForgeChat(session);
    const button = el('button', { type: 'button', class: `rd-chat-row rd-press rd-press-row${forge ? ' is-forge' : ''}`, 'data-session-id': session.id, title: session.title,
      'aria-label': `${session.title || 'New chat'}${session.starred ? ', starred' : ''}${forge ? ', Forge' : ''}${running ? ', working' : ''}`,
      'aria-haspopup': 'menu', 'aria-keyshortcuts': 'Shift+F10',
      onclick: () => openChat(session, forge) }, [
      el('span', { class: `rd-chat-dot${running ? ' is-running' : ''}`, 'aria-hidden': 'true' }),
      el('span', { class: 'rd-chat-row-name', text: `${session.starred ? '\u2605 ' : ''}${session.title || 'New chat'}` })]);
    if (forge) button.append(forgeTag());
    // The menu key and Shift+F10 open it from the keydown, under the row. Chromium also sends the menu key on as a
    // contextmenu event to the row (seen in the ui check): the first one within half a second of the key is that echo
    // and is let go, so the menu opens once, under the row. When the menu has taken focus first the echo lands there
    // instead, so a pointer press clears the wait: a right-click always presses first, an echo never does.
    let keyed = 0;
    button.addEventListener('pointerdown', () => { keyed = 0; });
    button.addEventListener('contextmenu', event => {
      event.preventDefault();
      const echo = Date.now() - keyed < 500;
      keyed = 0;
      if (!echo) chatMenu(button, session, forge, event);
    });
    button.addEventListener('keydown', event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault(); event.stopPropagation();
      keyed = Date.now();
      chatMenu(button, session, forge, null);
    });
    return button;
  };
  // A chat a chat started sits under it (chatFamilyTree.js); a chat with children carries its fold button beside it.
  // Each row is a button inside a list item, so it is announced as a button that opens a menu.
  const familyRows = (entries, running) => entries.map(entry => {
    const button = placeRow(row(entry.session, running), entry);
    button.hidden = false;
    return el('div', { class: entry.childCount ? 'rd-chat-family' : 'rd-chat-item', role: 'listitem', hidden: entry.hidden },
      entry.childCount ? [foldButton(entry), button] : [button]);
  });
  // After a Delete the row is gone: focus goes to the next row, or the one before if it was last, or, with none left, to
  // the empty line or the section itself (never to the page).
  function focusAfterDelete(id, nearest, listOf) {
    if (nav.querySelector(`.rd-chat-row[data-session-id="${CSS.escape(id)}"]`)) return;   // still listed: nothing to do
    const row = nearest.map(other => nav.querySelector(`.rd-chat-row[data-session-id="${CSS.escape(other)}"]`)).find(r => r?.getClientRects().length);
    const section = listOf?.closest('.rd-chats');
    const target = row || (!recentEmpty.hidden ? recentEmpty : section && !section.hidden ? section : recentSection.hidden ? null : recentSection);
    (target || edit).focus({ preventScroll: true });
  }
  // Never redraw under this list's open chat menu, an action still running, or a rename (the menu's row would go, and the
  // typed name with it): look again shortly. A menu open in the Chats popout does not hold the sidebar.
  const busy = () => pending > 0 || !!ownMenu?.isConnected || !!nav.querySelector('.session-rename-input');
  const paint = () => {
    if (disposed) return;
    clearTimeout(retry);
    if (busy()) { retry = setTimeout(paint, 400); return; }
    const inNav = nav.contains(document.activeElement);
    const focusedRow = inNav ? document.activeElement.closest?.('.rd-chat-row')?.dataset.sessionId : null;
    const focusedFold = inNav ? document.activeElement.closest?.('.chat-family-fold')?.dataset.for : null;
    const running = new Map(chatStream.listInFlight().filter(entry => entry.status === 'processing').map(entry => [entry.sessionId, entry]));
    const active = [...running.values()].map(entry => sessions.find(s => s.id === entry.sessionId) || { id: entry.sessionId, title: entry.sessionTitle || 'Chat' });
    const now = new Date();
    const recent = recentChats(sessions, { now, running: new Set(running.keys()) });
    activeList.replaceChildren(...familyRows(familyOrder(active.slice(0, 6)), true));
    recentList.replaceChildren(...familyRows(recent.entries, false));
    recentMore.hidden = !recent.more;
    recentMore.textContent = `${recent.more} more in Chats`;
    recentMore.setAttribute('aria-label', `Show ${recent.more} more recent chat${recent.more === 1 ? '' : 's'} in Chats`);
    recentEmpty.hidden = !loaded || !!recent.total || !!active.length;
    activeSection.hidden = !active.length;
    recentSection.hidden = !recent.total && recentEmpty.hidden;
    // A redraw keeps keyboard focus on the same chat.
    if (!document.activeElement || document.activeElement === document.body) {
      if (focusedRow) nav.querySelector(`.rd-chat-row[data-session-id="${CSS.escape(focusedRow)}"]`)?.focus({ preventScroll: true });
      else if (focusedFold) nav.querySelector(`.chat-family-fold[data-for="${CSS.escape(focusedFold)}"]`)?.focus({ preventScroll: true });
    }
    // The window moves on at local midnight: draw again then, so yesterday's third day drops off without a reload.
    clearTimeout(midnight);
    midnight = setTimeout(paint, Math.max(1000, nextMidnight(now) - now + 1000));
    paintedDay = now.toDateString();
  };
  // A timer can sleep through midnight with the computer: coming back to the window draws again if the day has changed.
  let paintedDay = '';
  const onWake = () => { if (document.visibilityState !== 'hidden' && new Date().toDateString() !== paintedDay) paint(); };
  addEventListener('focus', onWake); document.addEventListener('visibilitychange', onWake);
  async function load() {
    const list = await api('/api/sessions').catch(() => null);
    if (disposed || !Array.isArray(list)) return;
    sessions = list.slice().sort((a, b) => b.updated_at - a.updated_at);
    loaded = true; projects = null;
    paint();
  }
  // A turn starting or ending (not each chunk of its reply) repaints at once; the list itself reloads when one ends.
  let wasRunning = new Set();
  const unsubscribe = chatStream.subscribeState(() => {
    const now = new Set(chatStream.listInFlight().filter(e => e.status === 'processing').map(e => e.sessionId));
    const ended = [...wasRunning].some(id => !now.has(id));
    wasRunning = now; paint();
    if (ended) { clearTimeout(timer); timer = setTimeout(load, 400); }
  });
  const onChats = () => { clearTimeout(timer); timer = setTimeout(load, 200); };
  document.addEventListener('kairos:chat-session', onChats);
  document.addEventListener('kairos:chat-archive', onChats);   // chats archived or brought back (chatArchive.js)
  document.addEventListener('kairos:chat-trash', onChats);   // chats deleted or restored (chatTrash.js)
  const offFold = onFoldChange(() => paint());
  load();

  // -- All tabs: every shown tab, by group, then the apps, in a glass panel that grows from the button's corner
  // (scale .9 to 1 on the bouncy spring, tiles arriving 25 ms apart). Beside the sidebar, or beside the rail.
  const allPanel = el('div', { id: 'rd-all-tabs', class: 'rd-all-tabs', role: 'dialog', 'aria-label': 'All tabs', hidden: true });
  let tileNumber = 0;
  const tile = (item, onClick) => { const node = tileButton(item, onClick); node.style.setProperty('--i', String(tileNumber++)); return node; };
  for (const group of groups) {
    if (!group.ids.length) continue;
    allPanel.append(el('span', { class: 'nav-group-label', text: group.label || 'Kairos' }),
      el('div', { class: 'rd-all-tabs-grid' }, group.ids.map(id => withMenu(tile(items.get(id), () => { closeAll(); switchTab(id); }), id))));
  }
  if (apps.length) {
    allPanel.append(el('span', { class: 'nav-group-label', text: 'Apps' }),
      el('div', { class: 'rd-all-tabs-grid' }, apps.map(mode => tile({ id: `app-${mode}`, label: APPS[mode].label, mark: mode }, () => { closeAll(); openApp(mode); }))));
  }
  const allButton = el('button', { type: 'button', id: 'rd-all-tabs-btn', class: 'nav-item rd-nav-action rd-press rd-all-tabs-btn',
    'aria-label': 'All tabs', 'aria-expanded': 'false', 'aria-controls': 'rd-all-tabs' });
  allButton.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/></svg><span>All tabs</span>`;
  // The panel's left edge follows the sidebar's own width in CSS (so it moves with the rail on the snappy
  // spring); only its height, which depends on where the button is, is measured here.
  const place = () => {
    const box = allButton.getBoundingClientRect();
    allPanel.style.bottom = `${Math.max(8, innerHeight - box.bottom)}px`;
  };
  let hideTimer = null;
  const openAll = () => {
    clearTimeout(hideTimer);
    allPanel.hidden = false; allButton.setAttribute('aria-expanded', 'true'); place();
    void allPanel.offsetWidth;                  // commit the closed state, so opening transitions
    allPanel.classList.add('is-on');
    allPanel.querySelector('.nav-item')?.focus();
  };
  function closeAll(restore = false) {
    if (allPanel.hidden) return;
    allPanel.classList.remove('is-on'); allButton.setAttribute('aria-expanded', 'false');
    clearTimeout(hideTimer);
    if (reduced()) allPanel.hidden = true; else hideTimer = setTimeout(() => { allPanel.hidden = true; }, 200);
    if (restore) allButton.focus();
  }
  allButton.addEventListener('click', event => { event.stopPropagation(); allPanel.classList.contains('is-on') ? closeAll() : openAll(); });
  const outside = event => { if (!allPanel.contains(event.target) && !allButton.contains(event.target)) closeAll(); };
  const onKey = event => { if (event.key === 'Escape' && !allPanel.hidden && allPanel.classList.contains('is-on')) { event.preventDefault(); closeAll(true); } };
  document.addEventListener('click', outside);
  document.addEventListener('keydown', onKey);
  addEventListener('resize', place);
  document.getElementById('rd-all-tabs')?.remove();
  document.body.append(allPanel);

  cleanup = () => {
    disposed = true; clearTimeout(timer); clearTimeout(retry); clearTimeout(midnight); clearTimeout(hideTimer); unsubscribe(); kip.dispose();
    watchPrimary.disconnect(); watchPage.disconnect(); watchRail.disconnect();
    document.removeEventListener('kairos:chat-session', onChats); document.removeEventListener('kairos:chat-archive', onChats); document.removeEventListener('kairos:chat-trash', onChats); document.removeEventListener('kairos:chat-session', syncFresh); offFold();
    document.removeEventListener('kairos:chat-history', onHistory);
    document.removeEventListener('click', outside); document.removeEventListener('keydown', onKey);
    removeEventListener('resize', place); removeEventListener('focus', onWake); document.removeEventListener('visibilitychange', onWake);
    removeSearchRow();
    primary.remove(); allPanel.remove(); allButton.remove();
    cleanup = () => {};
  };
  return { allButton };
}

// Back to app.js's own nav (phones, Forge mode).
export function clearDesktopNav() { cleanup(); }
