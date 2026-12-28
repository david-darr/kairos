// The chat history popout (desktop redesign, 2026-10-28; canvas board Rail).
// Opened from the sidebar's Chat history and from the chat header's history
// button, it replaces the in-chat Conversations panel on desktop (phones keep
// their drawer). Chats: search, filters All, Working, Needs you and Pinned,
// rows grouped Working now / Today / Yesterday / earlier, each with its
// model's logo. Projects: each project with its letter and chat count; one
// opens to its chats, with Files and instructions and New chat in it.
// Row actions reuse the chat list's own routes, confirmations and menu. Recently deleted (chatTrash.js) is a button in the
// footer, there only when something was deleted, that swaps the list for the deleted chats with Restore and Delete forever.
import { api, apiRecent, confirmDialog, el, modelMark } from './api.js';
import * as chatStream from './chatStream.js';
import { showConversationMenu, conversationGroups } from './redesignConversations.js';
import { SESSION_MIME } from './sideChat.js';
import { isForgeChat, forgeTag } from './sidebarNav.js';
import { motionMs } from './motionTokens.js';
import { familyBlocks, foldButton, placeRow, onFoldChange } from './chatFamilyTree.js';
import { chatTrashToggle, chatTrashChanged } from './chatTrash.js';
import { ARCHIVE_EVENT, archiveChats, archiveCounts, archivedList, archivedRow, archiveOn, icon, keepChat, placeArchiveNotice, searchArchive, shortDate } from './chatArchive.js';
import { agentAvatar } from './agentAvatar.js';
import { BOT_EVENT, chatBotIsOn } from './chatBot.js';
import { chatRowActions } from './chatRowActions.js';

const KEEP_KEY = 'kairos:history-keep-open';
let current = null;

export function isChatHistoryOpen() { return !!current; }
export function closeChatHistory(restore = false) { current?.close(restore); }

// The list's line icons as drawn on the Chats boards (2026-12-16): 1.7 line, round ends.
const LINE = (size, body) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const STAR = LINE(12, '<path d="M12 4l2.4 5 5.6.8-4 3.9.9 5.5L12 16.6 7.1 19.2l.9-5.5-4-3.9 5.6-.8z"/>');
const SEARCH = LINE(15, '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>');
const DOTS = LINE(16, '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>');
const PLUS = size => LINE(size, '<path d="M12 5v14M5 12h14"/>');
const CLOSE = LINE(16, '<path d="M6 6l12 12M18 6L6 18"/>');
const BACK = LINE(16, '<path d="M14.5 6l-6 6 6 6"/>');
const FOLDER = LINE(15, '<path d="M4 7h6l2 2h8v10H4z"/>');

// The row's second line names the model as people say it: claude-opus-5-5 is "Opus 5.5", gpt-5.5-codex stays as it is.
export function modelWords(model, fallback = '') {
  const id = String(model || '').trim();
  if (!id) return fallback;
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(id);
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? '.' + claude[3] : ''}`;
  return id;
}

function age(seconds) {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - Number(seconds || 0)) / 60));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

/** @param {{switchTab: Function, opener?: HTMLElement, archived?: boolean}} options  `archived`: open on the Archived list */
export async function openChatHistory({ switchTab, opener = document.activeElement, archived = false } = {}) {
  if (current) { if (archived) current.showArchived(); else current.close(true); return; }
  let keepOpen = false;
  try { keepOpen = localStorage.getItem(KEEP_KEY) === 'true'; } catch { /* optional */ }
  let mode = 'chats', filter = 'all', project = null, query = '', sessions = [], projects = [], endpoints = [], bots = [], disposed = false;
  const unread = { chats: false, projects: false };   // the last read of a list failed
  // Archived chats (chatArchive.js, host feature chat_archive): the counts at the foot, the Archived list in this card, the
  // matches a search adds at its end, and choosing several chats at once (`picked` is null while not choosing).
  let canArchive = false, counts = { total: 0, projects: {}, waiting: {} }, archive = null, found = { query: '', items: [] }, picked = null, lastPick = null;

  // No title over the list (David, 2026-12-16): the Chats / Projects switch says what it shows. Only Recently deleted,
  // which takes the switch's place, names itself.
  const title = el('h2', { class: 'rd-history-title', text: 'Recently deleted', hidden: true });
  const keep = el('button', { type: 'button', class: 'rd-history-keep rd-press', 'aria-pressed': String(keepOpen), text: 'Keep open',
    title: 'Keep this open while you open chats' });
  keep.addEventListener('click', () => {
    keepOpen = !keepOpen; keep.setAttribute('aria-pressed', String(keepOpen));
    try { localStorage.setItem(KEEP_KEY, String(keepOpen)); } catch { /* optional */ }
  });
  const newChat = el('button', { type: 'button', class: 'rd-history-icon rd-press rd-press-round rd-history-new', 'aria-label': 'New chat', title: 'New chat' });
  newChat.innerHTML = PLUS(16);
  newChat.addEventListener('click', () => { const id = project?.id || null; done(); switchTab('chat', id ? { projectId: id } : {}); });
  const pickCount = el('span', { class: 'ca-pick-count', role: 'status', hidden: true });
  const pickAll = el('button', { type: 'button', class: 'rd-history-keep rd-press ca-pick-all', text: 'Select all', hidden: true });
  pickAll.addEventListener('click', () => { const ids = shownIds(); if (ids.every(id => picked.has(id))) picked.clear(); else ids.forEach(id => pick(id, true)); paint(); });
  const closeBtn = el('button', { type: 'button', class: 'rd-history-icon rd-press rd-press-round', 'aria-label': 'Close chat history', title: 'Close' });
  closeBtn.innerHTML = CLOSE;
  closeBtn.addEventListener('click', () => close(true));

  const tabs = el('div', { class: 'rd-history-switch', role: 'tablist', 'aria-label': 'Show' });
  // Rows arrive 30 ms apart when the first load, a tab or a filter draws them; a live repaint never replays it.
  let arrive = true;
  const tab = (id, label) => {
    const button = el('button', { type: 'button', role: 'tab', class: 'rd-history-tab', 'data-mode': id, text: label, 'aria-selected': String(mode === id) });
    button.addEventListener('click', () => { mode = id; project = null; arrive = true; paint(); });
    return button;
  };
  tabs.append(tab('chats', 'Chats'), tab('projects', 'Projects'));
  const search = el('input', { type: 'search', class: 'rd-history-search', placeholder: 'Search chats', 'aria-label': 'Search chats' });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); paint(); findArchived(); });
  const searchBox = el('label', { class: 'rd-history-searchbox' }, [search]);
  searchBox.insertAdjacentHTML('afterbegin', SEARCH);
  const filters = el('div', { class: 'rd-history-filters', role: 'group', 'aria-label': 'Filter chats' });
  for (const [id, label] of [['all', 'All'], ['working', 'Working'], ['needs', 'Needs you'], ['pinned', 'Pinned']]) {
    const button = el('button', { type: 'button', 'data-filter': id, 'aria-pressed': String(filter === id) }, [el('span', { text: label }), el('small', { class: 'rd-history-count' })]);
    button.addEventListener('click', () => { filter = id; arrive = true; paint(); });
    filters.append(button);
  }
  const body = el('div', { class: 'rd-history-body' });
  const trashHost = el('div', { class: 'rd-history-body rd-history-trash' });
  // Recently deleted as drawn: Back, its name and Close in the head (the switch, Keep open and New chat step aside meanwhile).
  const back = el('button', { type: 'button', class: 'rd-history-icon rd-press rd-history-trash-back', 'aria-label': 'Back to chats', title: 'Back', hidden: true });
  back.innerHTML = BACK;
  const archiveHost = el('div', { class: 'ca-list', hidden: true });
  const archivedBtn = el('button', { type: 'button', class: 'ca-foot-button', hidden: true, onclick: () => showArchived() });
  const noticeHost = el('div', { class: 'rd-history-notice' });
  const trash = chatTrashToggle({ host: trashHost, covers: [tabs, searchBox, filters, body], short: () => canArchive, className: 'rd-history-trash-toggle', onChanged: () => reload(),
    onToggle: open => {
      panel.classList.toggle('is-trash', open); back.hidden = !open; title.hidden = !open; keep.hidden = open; newChat.hidden = open; archivedBtn.hidden = open || !canArchive;
      if (open) panel.setAttribute('aria-label', 'Recently deleted'); else paint();
    } });
  back.addEventListener('click', () => { if (archive) hideArchived(); else trash.button.click(); });
  const pickBar = el('div', { class: 'ca-pick-bar', role: 'group', 'aria-label': 'With the chosen chats', hidden: true });
  const pickButton = (text, run, kind = '', name = null) => el('button', { type: 'button', class: `ca-button ${kind}`.trim(), onclick: event => run(event) }, [name ? icon(name) : null, el('span', { text })]);
  pickBar.append(pickButton('Archive', () => { const list = pickedChats(); stopPicking(); archiveChats(list); }, 'is-primary', 'archive'), pickButton('Move', event => movePicked(event.currentTarget), '', 'folder'),
    pickButton('Delete', () => deletePicked(), 'is-danger'), pickButton('Cancel', () => stopPicking(), 'is-plain'));
  const foot = el('footer', { class: 'rd-history-foot' }, [archivedBtn, trash.button, pickBar]);
  // One row at the top: the switch at the left, then Keep open, New chat and Close; the search, the filters and the list under it.
  const panel = el('aside', { id: 'rd-history', class: 'rd-history', role: 'dialog', 'aria-label': 'Chats' }, [
    el('header', { class: 'rd-history-head' }, [back, title, pickCount, pickAll, tabs, keep, newChat, closeBtn]), searchBox, filters, body, trashHost,
    archiveHost, noticeHost, foot]);
  document.body.append(panel);
  placeArchiveNotice();   // one that was showing over the page moves to the foot of the list
  // The panel slides 18 px and fades in on the sheet spring (redesign-sidebar.css .is-on). Its left edge follows
  // the sidebar's width in CSS, so it moves with the rail on the snappy spring; nothing is measured here.
  void panel.offsetWidth;
  panel.classList.add('is-on');

  const running = () => new Map(chatStream.listInFlight().filter(e => e.status === 'processing').map(e => [e.sessionId, e]));
  const botFor = session => session.attached_agent_id ? bots.find(b => b.id === session.attached_agent_id) || null : null;   // who answers there (chatBot.js)
  const endpointFor = session => endpoints.find(e => e.id === session.model_endpoint_id);
  const state = (session, live) => live?.permission ? 'needs' : live ? 'working' : 'idle';

  function row(session, live) {
    const endpoint = endpointFor(session), bot = botFor(session);
    const status = state(session, live);
    const forge = isForgeChat(session);
    const waits = canArchive && !picked && (counts.waiting[session.id] || (session.archive_waiting && 'working'));
    const detail = waits ? (waits === 'needs_you' ? 'Needs you first, then it archives' : 'Archives when its reply ends') : [bot && projects.find(p => p.id === session.project_id)?.name, bot ? bot.name : modelWords(session.model_override || endpoint?.model, endpoint?.name), status === 'needs' ? 'Needs you' : status === 'working' ? 'Working' : null].filter(Boolean).join(' · ');
    const star = session.starred ? el('span', { class: 'rd-history-star', title: 'Starred', 'aria-label': 'Starred' }) : null;
    if (star) star.innerHTML = STAR;
    // The chat on screen is the row that stands out (a fill and a heavier title), as on the boards.
    const shown = document.querySelector('#chat-messages')?.dataset.sessionId === session.id && ['chat', 'home'].includes(document.documentElement.dataset.view);
    const item = el('div', { class: `rd-history-row${forge ? ' is-forge' : ''}${shown ? ' is-current' : ''}`, role: 'listitem' });
    // Drag a row onto the right half of a chat to open it side by side, as from the old chat list.
    const open = el('button', { type: 'button', class: 'rd-history-open rd-press rd-press-row', 'data-session-id': session.id, title: session.title, draggable: String(!forge && !picked),
      ondragstart: event => { event.dataTransfer.setData(SESSION_MIME, session.id); event.dataTransfer.effectAllowed = 'copy'; },
      'aria-current': shown ? 'page' : null,
      onclick: event => { if (picked || (canArchive && event.shiftKey)) { pickFrom(session.id, event.shiftKey); return; } done(); switchTab(forge ? 'forgeSession' : 'chat', { sessionId: session.id }); } }, [
      el('span', { class: `rd-history-dot is-${status}`, 'aria-hidden': 'true' }),
      bot ? agentAvatar(bot, 18) : modelMark(endpoint?.mark, endpoint?.name) || el('span', { class: 'model-mark rd-history-nomark', 'aria-hidden': 'true' }),
      el('span', { class: 'rd-history-copy' }, [
        el('span', { class: 'rd-history-name-line' }, [star, el('span', { class: 'rd-history-name', text: session.title || 'New chat' }), forge ? forgeTag() : null]),
        el('span', { class: 'rd-history-detail', text: detail })]),
      waits ? null : el('span', { class: 'rd-history-age', text: age(session.updated_at) })]);
    if (picked) {
      const chosen = picked.has(session.id), tick = el('span', { class: `ca-tick${chosen ? ' is-on' : ''}`, 'aria-hidden': 'true' }, chosen ? [icon('tick')] : []);
      open.querySelector('.rd-history-dot').replaceWith(tick);
      open.setAttribute('role', 'checkbox'); open.setAttribute('aria-checked', String(chosen)); open.removeAttribute('aria-current');
      open.dataset.pickId = session.id; delete open.dataset.sessionId;   // Ctrl+click chooses here; elsewhere it opens a tab (chatTabOpen.js)
      item.append(open);
      return item;
    }
    if (waits) {
      item.append(open, el('button', { type: 'button', class: 'ca-link', text: 'Undo', 'aria-label': `Do not archive ${session.title}`, onclick: () => keepChat(session.id) }));
      open.addEventListener('contextmenu', event => event.preventDefault());
      return item;
    }
    const more = el('button', { type: 'button', class: 'rd-history-more', 'aria-label': `Actions for ${session.title}`, title: 'Chat menu' });
    more.innerHTML = DOTS;
    const menu = (x, y) => showConversationMenu({ row: open, session, x, y, open: () => open.click(), actions: actionsFor(session, open) });
    more.addEventListener('click', event => { event.stopPropagation(); const r = more.getBoundingClientRect(); menu(r.left, r.bottom); });
    open.addEventListener('contextmenu', event => { event.preventDefault(); menu(event.clientX, event.clientY); });
    item.append(open, more);
    return item;
  }

  // The row menu's actions are the shared ones (chatRowActions.js), also the sidebar's Recent and Active rows'.
  function actionsFor(session, open) {
    return chatRowActions({ session, row: open, reload, projects: () => projects, beforeSide: done, select: () => pickFrom(session.id) });
  }

  // A chat a chat started sits under it, foldable (chatFamilyTree.js); its family goes in its top chat's group.
  function familyRow(entry, live) {
    const item = placeRow(row(entry.session, live.get(entry.session.id)), entry);
    if (entry.childCount) item.prepend(foldButton(entry));
    return item;
  }
  // While searching, the matches are one list with no group names (the boards' search state).
  function chatList(list, flat = false) {
    const live = running();
    const host = el('div', { class: 'rd-history-list', role: 'list' });
    const blocks = familyBlocks(list);
    const tops = [...blocks.values()].map(block => block.top.session);
    for (const group of conversationGroups(tops, chatStream.listInFlight())) {
      if (!flat) host.append(el('div', { class: 'rd-history-group', text: group.label === 'Working now' ? 'Working' : group.label }));
      for (const session of group.rows) {
        const block = blocks.get(session.id);
        host.append(familyRow(block.top, live), ...block.below.map(entry => familyRow(entry, live)));
      }
    }
    if (!host.childElementCount) host.append(el('p', { class: 'rd-history-empty', text: unread.chats && !sessions.length ? 'Chats could not load.' : query || filter !== 'all' ? 'No chats match.' : 'No chats yet.' }));
    return host;
  }

  function paint() {
    if (disposed || trash.isOpen() || archive) return;
    // Never swap rows out from under an open row menu or a rename; the next change repaints.
    if (document.querySelector('.rd-conversation-menu') || panel.querySelector('.session-rename-input')) return;
    for (const button of tabs.children) button.setAttribute('aria-selected', String(button.dataset.mode === mode));
    body.classList.remove('is-arriving');
    const settle = () => {
      const rows = body.querySelectorAll('.rd-history-open, .rd-history-project');
      if (!arrive || !rows.length) return;
      rows.forEach((node, i) => node.style.setProperty('--i', String(i)));
      body.classList.add('is-arriving'); arrive = false;
    };
    const live = running();
    const matches = s => !query || (s.title || '').toLowerCase().includes(query);
    const filterOf = {
      all: () => true, working: s => live.has(s.id) && !live.get(s.id).permission,
      needs: s => !!live.get(s.id)?.permission, pinned: s => !!s.starred,
    };
    for (const button of filters.children) {
      button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
      button.querySelector('small').textContent = String(sessions.filter(filterOf[button.dataset.filter]).length);
    }
    filters.hidden = mode !== 'chats' || !!query;
    tabs.hidden = !!picked; pickCount.hidden = pickAll.hidden = pickBar.hidden = !picked;
    panel.classList.toggle('is-picking', !!picked);
    paintFoot();
    panel.classList.toggle('is-searching', mode === 'chats' && !!query);
    search.placeholder = mode === 'chats' ? 'Search chats' : project ? `Search ${project.name}` : 'Search projects';
    panel.setAttribute('aria-label', project ? project.name : mode === 'chats' ? 'Chats' : 'Projects');
    if (mode === 'chats') { body.replaceChildren(chatList(sessions.filter(s => matches(s) && (query || filterOf[filter](s))), !!query), ...archivedMatches()); afterPaint(); settle(); return; }
    if (project) {
      const back = el('button', { type: 'button', class: 'rd-history-back', text: '← All projects', onclick: () => { project = null; arrive = true; paint(); } });
      const files = el('button', { type: 'button', class: 'btn quiet rd-history-files', text: 'Files and instructions', onclick: async () => {
        const id = project.id; done();
        await switchTab('chat', { projectId: id });
        (await import('./views/chat.js')).openProjectSettings(id);
      } });
      body.replaceChildren(el('div', { class: 'rd-history-project-head' }, [back, files]), el('h3', { class: 'rd-history-project-name', text: project.name }),
        chatList(sessions.filter(s => s.project_id === project.id && matches(s))), ...archivedMatches());
      afterPaint(); settle();
      return;
    }
    const list = el('div', { class: 'rd-history-list', role: 'list' });
    const perProject = new Map();   // one pass over the chats, not one per project
    for (const s of sessions) perProject.set(s.project_id, (perProject.get(s.project_id) || 0) + 1);
    for (const p of projects.filter(p => !query || p.name.toLowerCase().includes(query))) {
      const count = perProject.get(p.id) || 0;
      list.append(el('button', { type: 'button', class: 'rd-history-project rd-press rd-press-row', role: 'listitem', 'data-project-id': p.id, onclick: () => { project = p; search.value = ''; query = ''; arrive = true; paint(); } }, [
        Object.assign(el('span', { class: 'rd-history-letter', 'aria-hidden': 'true' }), { innerHTML: FOLDER }),
        el('span', { class: 'rd-history-copy' }, [el('span', { class: 'rd-history-name', text: p.name }),
          el('span', { class: 'rd-history-detail', text: `${count} chat${count === 1 ? '' : 's'}` })])]));
    }
    if (!list.childElementCount) list.append(el('p', { class: 'rd-history-empty', text: unread.projects && !projects.length ? 'Projects could not load.' : query ? 'No projects match.' : 'No projects yet.' }));
    const add = el('button', { type: 'button', class: 'rd-history-new-project rd-press', onclick: async () => {
      done(); await switchTab('chat'); (await import('./views/chat.js')).openProjectSettings(null);
    } }, [el('span', { text: 'New project' })]);
    add.insertAdjacentHTML('afterbegin', PLUS(14));
    body.replaceChildren(list, el('div', { class: 'rd-history-new-project-row' }, [add]));
    settle();
  }

  // -- archived chats ----------------------------------------------------------------------------------------------------
  function paintFoot() {
    const n = project ? counts.projects[project.id] || 0 : counts.total;
    archivedBtn.hidden = !canArchive || !!picked || trash.isOpen() || !!archive;
    archivedBtn.replaceChildren(icon('archive'), el('span', { text: 'Archived' }), n ? el('small', { text: String(n) }) : '');
    foot.classList.toggle('has-archive', canArchive); foot.classList.toggle('is-project', canArchive && !!project); foot.classList.toggle('is-picking', !!picked);
    foot.hidden = !!archive;
  }
  const endpointMark = item => { if (item.bot || botFor(item)) return agentAvatar(item.bot || botFor(item), 18); const endpoint = endpointFor(item); return modelMark(endpoint?.mark, endpoint?.name) || el('span', { class: 'model-mark rd-history-nomark', 'aria-hidden': 'true' }); };
  const openArchivedChat = item => { done(); switchTab('chat', { sessionId: item.id }); };
  function showArchived() {
    if (!canArchive || archive) return;
    if (trash.isOpen()) trash.close();
    if (picked) stopPicking();
    const only = project?.id || null;
    title.textContent = 'Archived'; title.hidden = false; back.hidden = false;
    const number = el('small'); title.append(' ', number);
    for (const node of [tabs, keep, newChat, searchBox, filters, body]) node.hidden = true;
    archiveHost.hidden = false; panel.classList.add('is-archive'); panel.setAttribute('aria-label', 'Archived');
    archive = archivedList({ host: archiveHost, project: only, mark: endpointMark, open: openArchivedChat, onCount: n => { number.textContent = n ? String(n) : ''; },
      searchAll: words => { hideArchived(); mode = 'chats'; project = null; search.value = words; query = words.toLowerCase(); paint(); findArchived(); search.focus({ preventScroll: true }); } });
    paintFoot(); archive.focus();
  }
  function hideArchived() {
    if (!archive) return;
    archive.dispose(); archive = null;
    archiveHost.hidden = true; panel.classList.remove('is-archive'); title.textContent = 'Recently deleted'; title.hidden = true; back.hidden = true;
    for (const node of [tabs, keep, newChat, searchBox, body]) node.hidden = false;
    paint(); archivedBtn.focus({ preventScroll: true });
  }
  // A search of the chats finds archived ones too, as the last group.
  let findTimer = null;
  function findArchived() {
    clearTimeout(findTimer);
    if (!canArchive || !query || (mode === 'projects' && !project)) return;
    const words = query, where = project?.id || null;
    findTimer = setTimeout(async () => {
      const answer = await searchArchive(words, where).catch(() => null);
      if (disposed || words !== query || where !== (project?.id || null)) return;
      found = { query: words, items: answer?.items || [] }; paint();
    }, 200);
  }
  function archivedMatches() {
    if (!canArchive || picked || !query || found.query !== query || !found.items.length) return [];
    return [el('div', { class: 'rd-history-list ca-found', role: 'list', 'aria-label': 'Archived' }, [el('div', { class: 'rd-history-group', text: 'Archived' }),
      ...found.items.map(item => archivedRow(item, { mark: endpointMark, open: openArchivedChat, detail: [item.project, `archived ${shortDate(item.archived_at)}`].filter(Boolean).join(' · ') }))])];
  }
  function afterPaint() {
    if (body.querySelector('.ca-found')) body.querySelector('.rd-history-empty')?.parentElement.remove();
    if (!picked) return;
    pickCount.textContent = `${picked.size} selected`;
    const ids = shownIds(); pickAll.textContent = ids.length && ids.every(id => picked.has(id)) ? 'Select none' : 'Select all';
    for (const button of [...pickBar.children].slice(0, 3)) button.disabled = !picked.size;
  }
  // -- choosing several --------------------------------------------------------------------------------------------------
  // A chat brings the chats it started with it, as archiving and deleting do; leaving one of those out leaves its parent out.
  const shownIds = () => [...body.querySelectorAll('[data-pick-id]')].map(node => node.dataset.pickId);
  const below = id => sessions.filter(s => s.parent_id === id && s.id !== id).flatMap(s => [s.id, ...below(s.id)]);
  function pick(id, yes) {
    if (yes) { for (const one of [id, ...below(id)]) picked.add(one); return; }
    for (const one of [id, ...below(id)]) picked.delete(one);
    for (let parent = sessions.find(s => s.id === id)?.parent_id; parent; parent = sessions.find(s => s.id === parent)?.parent_id) if (!picked.delete(parent)) break;
  }
  function pickFrom(id, range = false) {
    if (!picked) { picked = new Set(); lastPick = null; }
    const ids = shownIds(), from = ids.indexOf(lastPick), to = ids.indexOf(id);
    if (range && from >= 0 && to >= 0) for (const one of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) pick(one, true);
    else pick(id, !picked.has(id));
    lastPick = id; paint();
    body.querySelector(`[data-pick-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }
  function stopPicking() { picked = null; lastPick = null; paint(); }
  const pickedChats = () => sessions.filter(s => picked?.has(s.id));
  // The chosen chats whose parent is not chosen: the rest go along with these.
  const pickedTops = () => pickedChats().filter(s => !picked.has(s.parent_id));
  function movePicked(button) {
    const list = pickedChats(), r = button.getBoundingClientRect();
    showConversationMenu({ row: button, session: {}, x: r.left, y: r.top - 8, label: 'Move to Project', actions: [{ id: null, name: 'No Project' }, ...projects].map(p => ({ label: p.name, icon: '□', run: async () => {
      for (const chat of list) await api(`/api/sessions/${encodeURIComponent(chat.id)}/project`, { method: 'POST', body: JSON.stringify({ project_id: p.id }) }).catch(() => {});
      stopPicking(); reload();
    } })) });
  }
  async function deletePicked() {
    const tops = pickedTops(), count = pickedChats().length;
    if (tops.length === 1 && count === 1) { if (await (await import('./views/chat.js')).deleteSession(tops[0])) { stopPicking(); reload(); } return; }
    if (!(await confirmDialog({ title: `Delete ${count} chats?`, message: 'They move to Recently deleted. You can restore them there for 30 days, then they are gone for good.', confirmLabel: 'Delete chats' }))) return;
    for (const chat of tops) await api(`/api/sessions/${encodeURIComponent(chat.id)}${below(chat.id).length ? '?children=delete' : ''}`, { method: 'DELETE' }).catch(() => {});
    stopPicking(); chatTrashChanged(); reload();
  }

  async function reload() {
    if (canArchive) archiveCounts().then(value => { if (!disposed && value) { counts = value; paint(); } }).catch(() => {});
    const kept = (name, read, before) => read.then(answer => { unread[name] = false; return answer; }, () => { unread[name] = true; return before(); });
    const [list, projectList, models] = await Promise.all([
      kept('chats', api('/api/sessions'), () => sessions), kept('projects', apiRecent('/api/projects'), () => projects), apiRecent('/api/models/choices').catch(() => endpoints)]);
    if (disposed) return;
    if (chatBotIsOn() && (list || []).some(s => s.attached_agent_id)) bots = await apiRecent('/api/agents').catch(() => bots);
    if (disposed) return;
    sessions = list || []; projects = projectList || []; endpoints = models || [];
    if (project) project = projects.find(p => p.id === project.id) || null;
    if (picked) for (const id of [...picked]) if (!sessions.some(s => s.id === id)) picked.delete(id);
    paint();
  }

  // Opening a chat closes the popout unless Keep open is on.
  function done() { if (!keepOpen) close(false); }
  const onArchive = () => { if (archive) archive.reload(); reload(); if (query) findArchived(); };
  // Repaint for a stream only when which chats are working or waiting changes, and never while a
  // row is being renamed (a repaint would drop the rename field and its text).
  let liveKey = '';
  const unsubscribe = chatStream.subscribeAll(() => {
    const key = [...running()].map(([id, entry]) => `${id}:${entry.permission ? 1 : 0}`).sort().join();
    if (key === liveKey || panel.querySelector('.session-rename-input')) return;
    liveKey = key; paint();
  });
  const outside = event => {
    // The buttons that open the popout toggle it with their own click.
    if (panel.contains(event.target) || event.target.closest?.('#chat-history-toggle, .rd-history-trigger, .rd-chats-more, .rd-conversation-menu, .session-rename-input, dialog')) return;
    if (!keepOpen && !picked && !event.target.closest?.('.ca-notice')) close(false);
  };
  const onKey = event => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.rd-conversation-menu')) { event.preventDefault(); if (picked) stopPicking(); else close(true); } };
  const onSession = () => reload();
  const offFold = onFoldChange(() => paint());
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  document.addEventListener('keydown', onKey);
  document.addEventListener('kairos:chat-session', onSession);
  document.addEventListener(ARCHIVE_EVENT, onArchive);
  // Phones keep their own history drawer: the popout closes at phone width.
  const desktop = matchMedia('(min-width: 769px)');
  const onWidth = () => { if (!desktop.matches) close(false); };
  // A change of app (Browse hides the sidebar, Bots resizes it) closes the popout, which is placed beside the sidebar.
  const modeWatch = new MutationObserver(() => close(false));
  modeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-app-mode'] });
  desktop.addEventListener('change', onWidth);
  // The popout docks beside the sidebar and the page moves over for it (redesign-sidebar.css).
  document.documentElement.classList.add('rd-history-docked', 'rd-history-chats');   // rd-history-chats: the Chats list's own widths, a class and never :has(#rd-history) on the root (layout-jank-checks.cjs)
  document.dispatchEvent(new CustomEvent('kairos:chat-history', { detail: { open: true } }));

  function close(restore) {
    if (disposed) return;
    disposed = true; current = null; unsubscribe(); offFold(); trash.dispose(); archive?.dispose(); clearTimeout(findTimer);
    // The panel leaves on the same slide and fade, then is removed; the id goes now so a reopen never meets it.
    panel.removeAttribute('id'); placeArchiveNotice(); panel.inert = true; panel.classList.remove('is-on');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) panel.remove(); else setTimeout(() => panel.remove(), motionMs('--rd-dur-fade', 200) + 40);
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('kairos:chat-session', onSession);
    document.removeEventListener(ARCHIVE_EVENT, onArchive);
    desktop.removeEventListener('change', onWidth); modeWatch.disconnect();
    document.documentElement.classList.remove('rd-history-docked', 'rd-history-chats');
    document.dispatchEvent(new CustomEvent('kairos:chat-history', { detail: { open: false } }));
    if (restore && opener?.isConnected) opener.focus({ preventScroll: true });
  }
  current = { close, showArchived };
  paint();
  search.focus({ preventScroll: true });
  canArchive = await archiveOn();
  if (disposed) return;
  if (canArchive) { trash.sync(); paint(); if (archived) showArchived(); }
  await reload();
}
