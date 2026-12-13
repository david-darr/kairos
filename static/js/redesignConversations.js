import { el } from './api.js';
import { chatTabsOn, sessionRoute, openSessionInTab } from './chatTabOpen.js';
import { createMascot } from './mascot.js';
import * as chatStream from './chatStream.js';
import { familyBlocks, foldButton, placeRow, foldedIds } from './chatFamilyTree.js';

let activeMenu = null;
export function closeConversationMenu() { activeMenu?.(); }

// Body-mounted so the scrollable history cannot clip the menu. Also the sidebar's tab menu (sidebarNav.js): `label` names
// the menu, an action may carry `svg` (a line icon in place of the glyph) and `disabled`.
export function showConversationMenu({ row, session, x, y, actions, open, label = 'Conversation actions' }) {
  closeConversationMenu();
  const menu = el('div', { class: 'rd-conversation-menu rd-menu', 'data-opens': 'below', role: 'menu', 'aria-label': label });
  const items = open ? [
    { label: 'Open', icon: '\u2192', run: open },
    // With window tabs on, the chat in a tab of its own (or the tab it is already in): chatTabOpen.js.
    ...(chatTabsOn() && sessionRoute(session) ? [{ label: 'Open in new tab', icon: '+', run: () => openSessionInTab(session) }] : []),
    ...(typeof window.jarvis?.openChatWindow === 'function' ? [{ label: 'Open in new window', icon: '\u2197', run: () => window.jarvis.openChatWindow(session.id) }] : []),
    ...actions,
  ] : actions;
  const close = () => {
    if (activeMenu !== close) return;
    activeMenu = null; menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('click', outside, true);
    document.removeEventListener('scroll', dismiss, true);
    document.removeEventListener('keydown', keydown, true);
    window.removeEventListener('resize', dismiss);
    row.focus({ preventScroll: true });
  };
  const outside = event => { if (!menu.contains(event.target)) close(); };
  const dismiss = () => close();
  const all = items.map(action => {
    const glyph = el('span', { class: 'rd-menu-glyph rd-conversation-menu-icon', text: action.svg ? '' : action.icon, 'aria-hidden': 'true' });
    if (action.svg) glyph.innerHTML = action.svg;
    return el('button', {
      type: 'button', role: 'menuitem', tabindex: '-1', class: `rd-menu-row rd-conversation-menu-item${action.danger ? ' danger' : ''}`,
      disabled: !!action.disabled,
      onclick: event => { event.stopPropagation(); if (action.disabled) return; close(); action.run(); },
    }, [glyph, el('span', { text: action.label })]);
  });
  const buttons = all.filter(button => !button.disabled);
  const keydown = event => {
    const index = buttons.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      if (!buttons.length) return;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault(); event.stopPropagation(); close();
    }
  };
  menu.append(...all); document.body.append(menu); activeMenu = close;
  const anchor = row.getBoundingClientRect();
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x ?? anchor.left, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y ?? anchor.bottom, window.innerHeight - rect.height - 8))}px`;
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('click', outside, true);
  document.addEventListener('scroll', dismiss, true);
  document.addEventListener('keydown', keydown, true);
  window.addEventListener('resize', dismiss);
  buttons[0]?.focus({ preventScroll: true });
  return close;
}

// Use local calendar boundaries, including DST. Weeks start on Monday.
export function conversationGroups(sessions, inflight = [], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  const week = new Date(today); week.setDate(today.getDate() - (today.getDay() + 6) % 7);
  const working = new Set(inflight.filter(run => run.status === 'processing').map(run => run.sessionId));
  const groups = new Map(['Working now', 'Today', 'Yesterday', 'Earlier this week', 'Older'].map(label => [label, []]));
  for (const session of [...sessions].sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0))) {
    const stamp = Number(session.updated_at) * 1000;
    const label = working.has(session.id) ? 'Working now' : stamp >= today ? 'Today' : stamp >= yesterday ? 'Yesterday' : stamp >= week ? 'Earlier this week' : 'Older';
    groups.get(label).push(session);
  }
  return [...groups].filter(([, rows]) => rows.length).map(([label, rows]) => ({ label, rows }));
}
export function conversationCounts(sessions, filters) {
  const perProject = new Map();   // one pass over the chats, not one per project
  for (const session of sessions) perProject.set(session.project_id, (perProject.get(session.project_id) || 0) + 1);
  return filters.map(filter => ({ ...filter, count: filter.id === null ? sessions.length : perProject.get(filter.id) || 0 }));
}

export function mountConversations(container) {
  const panel = container.querySelector('#chat-sessions');
  const list = container.querySelector('#sessions-list');
  const newChat = panel?.querySelector('.chat-new-btn');
  if (!panel || !list || !newChat) return () => {};
  const desktop = matchMedia('(min-width: 769px)');
  const enabled = () => desktop.matches;
  const heading = el('header', { class: 'rd-conversations-header' }, [el('h2', { text: 'Conversations' })]);
  const close = el('button', { type: 'button', class: 'rd-conversations-close', text: '\u2039', 'aria-label': 'Close conversations', onclick: () => {
    container.querySelector('#chat-history-toggle')?.click(); container.querySelector('#chat-history-toggle')?.focus();
  } });
  const search = el('input', { class: 'rd-chat-search', type: 'search', placeholder: 'Search chats', 'aria-label': 'Search chats' });
  const searchPill = el('label', { class: 'rd-conversations-search' }, [el('span', { text: '\u2315', 'aria-hidden': 'true' }), search, el('kbd', { text: 'Ctrl F' })]);
  const segments = el('div', { class: 'rd-conversations-filters', role: 'group', 'aria-label': 'Filter conversations by project' });
  const footer = el('footer', { class: 'rd-conversations-footer' });
  const added = [heading, searchPill, segments, footer];
  const originals = new Map();
  let applied = false, firstOpen = false;
  // What the rows were last drawn from (2026-12-11): a redraw that would draw the same rows again is skipped. A chat
  // opening asked for three or four, and each one replaced every row's contents.
  let drawnKey = '';
  const drawnRows = new WeakSet();
  const rowSigs = new WeakMap();   // what each row's children were last built from
  const newNext = newChat.nextSibling;
  function restore() {
    for (const [row, nodes] of originals) if (row.isConnected) { row.replaceChildren(...nodes); row.hidden = false; list.append(row); }
    originals.clear();
    list.querySelectorAll('.rd-conversations-group').forEach(node => node.remove());
    list.classList.remove('rd-stagger');
  }
  function draw() {
    if (!enabled()) {
      drawnKey = '';
      closeConversationMenu();
      if (applied) { restore(); panel.insertBefore(newChat, newNext?.parentNode === panel ? newNext : list); added.forEach(node => node.remove()); applied = false; }
      return;
    }
    if (!applied) { panel.prepend(heading, searchPill, segments); panel.append(footer); heading.append(newChat, close); applied = true; }
    const rows = [...list.querySelectorAll('.session-item')];
    for (const row of originals.keys()) if (!row.isConnected) originals.delete(row);
    for (const row of rows) if (!originals.has(row)) originals.set(row, [...row.childNodes]);
    const sessions = list.chatSessions || [];
    const now = new Date();
    const key = JSON.stringify([sessions, search.value, chatStream.listInFlight().map(run => [run.sessionId, run.status]),
      (list.chatFilters || []).map(filter => [filter.id, filter.label]), list.chatProject ?? null, document.documentElement.dataset.mascot || '',
      container.classList.contains('chat-history-collapsed'), now.toDateString(), now.getDay(),
      rows.map(row => row.dataset.sessionId + (row.querySelector('.session-rename-input') ? '*' : ''))]);
    // As a full redraw would: only the first open plays the rows' motion.
    if (key === drawnKey && rows.every(row => drawnRows.has(row))) { list.classList.remove('rd-stagger'); return; }
    drawnKey = key;
    for (const row of rows) drawnRows.add(row);
    const byId = new Map(sessions.map(session => [session.id, session]));
    const query = search.value.trim().toLowerCase();
    const mascotOff = document.documentElement.dataset.mascot === 'off';
    const shown = rows.filter(row => !row.querySelector('.session-rename-input') && (row.dataset.title || '').toLowerCase().includes(query));
    // A chat a chat started sits under it, foldable (chatFamilyTree.js), in its top chat's group; a search lists matches flat.
    const listed = shown.map(row => byId.get(row.dataset.sessionId) || { id: row.dataset.sessionId, title: row.dataset.title });
    const blocks = query ? null : familyBlocks(listed);
    const groups = conversationGroups(blocks ? [...blocks.values()].map(block => block.top.session) : listed, chatStream.listInFlight());
    list.querySelectorAll('.rd-conversations-group').forEach(node => node.remove());
    const shownRows = new Set(shown);
    for (const row of rows) row.hidden = !shownRows.has(row) && !row.querySelector('.session-rename-input');
    const rowById = new Map();
    for (const row of rows) if (!rowById.has(row.dataset.sessionId)) rowById.set(row.dataset.sessionId, row);
    const folded = foldedIds();
    for (const group of groups) {
      list.append(el('h3', { class: 'rd-conversations-group', text: group.label }));
      const entries = group.rows.flatMap(session => blocks ? [blocks.get(session.id).top, ...blocks.get(session.id).below] : [{ session, level: 1, childCount: 0 }]);
      for (const entry of entries) {
        const session = entry.session;
        const row = rowById.get(session.id);
        const run = chatStream.getInFlight(session.id);
        // A row that would be drawn with the same content again keeps the children it has: typing in the search box moves rows between
        // shown and hidden and regroups them, it does not change what a row says.
        const sig = JSON.stringify([session, run?.status || '', mascotOff, entry.childCount, entry.descendants, entry.level, folded.has(session.id)]);
        if (rowSigs.get(row) === sig && row.querySelector(':scope > .rd-conversation-copy')) { list.append(placeRow(row, entry)); continue; }
        rowSigs.set(row, sig);
        const state = el('span', { class: `rd-conversation-state${run?.status === 'done' ? ' is-finished' : ''}`, 'aria-hidden': 'true' });
        if (run?.status === 'processing' && document.documentElement.dataset.mascot !== 'off') state.append(createMascot({ state: 'thinking', size: 28, decorative: true }));
        const title = el('span', { class: 'rd-chat-row-title', text: `${session.starred ? '\u2605 ' : ''}${session.title || 'Untitled conversation'}` });
        const copy = el('span', { class: 'rd-conversation-copy' }, [title]);
        const detail = el('span', { class: 'rd-conversation-detail' });
        if (session.forge) detail.append(el('span', { class: 'rd-conversation-tag', text: 'Forge' }));
        if (session.last_message_preview) detail.append(el('span', { text: session.last_message_preview }));
        if (detail.childNodes.length) copy.append(detail);
        const stamp = Number.isFinite(Number(session.updated_at)) ? Number(session.updated_at) : 0;
        const age = el('time', { class: 'rd-chat-row-age', text: run?.status === 'processing' ? 'now' : stamp ? new Date(stamp * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '' });
        const actions = el('span', { class: 'rd-conversation-actions', role: 'button', tabindex: '0', text: '\u22ef', 'aria-label': `Actions for ${session.title || 'conversation'}` });
        const openActions = event => { event.preventDefault(); event.stopPropagation(); const rect = actions.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left, clientY: rect.bottom })); };
        actions.addEventListener('click', openActions);
        actions.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') openActions(event); });
        row.replaceChildren(...(entry.childCount ? [foldButton(entry, { inline: true })] : []), state, copy, age, actions);
        list.append(placeRow(row, entry));
      }
    }
    segments.replaceChildren(...conversationCounts(sessions, list.chatFilters || [{ id: null, label: 'All' }]).map(filter => el('button', {
      type: 'button', text: `${filter.label} \u00b7 ${filter.count}`, 'aria-pressed': String(filter.id === (list.chatProject ?? null)), onclick: () => filter.select?.(),
    })));
    footer.textContent = `${sessions.length} conversation${sessions.length === 1 ? '' : 's'}`;
    if (!firstOpen && !container.classList.contains('chat-history-collapsed') && rows.length) { list.classList.add('rd-stagger'); firstOpen = true; }
    else list.classList.remove('rd-stagger');
  }
  const find = event => {
    if (enabled() && !panel.inert && !event.shiftKey && !event.altKey && !document.querySelector('.modal-backdrop:not(.hidden)') && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); search.focus(); }
  };
  search.addEventListener('input', draw);
  list.addEventListener('kairos:conversations', draw);
  document.addEventListener('keydown', find, true);
  const redraw = () => { drawnKey = ''; draw(); };
  document.addEventListener('kairos:appearance', redraw);
  desktop.addEventListener('change', redraw);
  const state = new MutationObserver(draw); state.observe(container, { attributes: true, attributeFilter: ['class'] });
  let liveKey = '';
  const detach = chatStream.subscribeAll(() => {
    const key = chatStream.listInFlight().map(run => `${run.sessionId}:${run.status}`).sort().join('|');
    if (key !== liveKey) { liveKey = key; draw(); }
  });
  draw();
  return () => {
    closeConversationMenu();
    state.disconnect(); detach(); restore();
    if (applied) panel.insertBefore(newChat, newNext?.parentNode === panel ? newNext : list);
    added.forEach(node => node.remove());
    list.removeEventListener('kairos:conversations', draw);
    document.removeEventListener('keydown', find, true);
    document.removeEventListener('kairos:appearance', redraw);
    desktop.removeEventListener('change', redraw);
  };
}
