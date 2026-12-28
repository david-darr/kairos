// The Bots list (2.4.0, Designs/Bots/spec.md "The Bots list", first set; host feature bots_redesign): a 248 px card beside every
// Bots page, never a popup. Top: "Bots", + (New bot, New room, New team, Ready-made bots) and More (Activity, Notifications,
// Inspector, Templates, Archived with its count, Manage bots). One Find field: typing replaces the list with two groups, Bots and
// Conversations (each conversation says whose it is). Then Inbox with its count, Rooms (a gold dot when one needs you) with New
// room, Your bots (face, name, job; on the right a gold count when it needs you, a green dot working, a grey dot idle, nothing when
// off, and an off bot dimmed) with Make a bot, and Team map at the bottom. The open bot or room is highlighted.
//
// Every action is one the app already has (botsPanelHost.js, botsTeamHost.js, botsAttentionHost.js, botsTemplates.js); the reads
// are the Bots pulse (routes/bot_pulse_routes.py) the old rail polls. What a person can do to one conversation (rename, pin, snooze,
// folders) is in the bot page's Conversations menu (botsConvoActions.js). A right-click on a bot's row (or the keyboard's menu key)
// opens what can be done to the bot; pinned bots stand in a group of their own, as Settings > Bots > Pins says: "Pinned circles"
// draws them as faces, "Universal pins" keeps them in place while the list scrolls; dragging one, or Alt and an
// arrow key, puts it in the person's own order. More has "Bring back Kip" while he is missing.
import { h, openMenu } from './botsUi.js';
import { getPref, pinnedOrder, setPinnedOrder } from './botsPrefs.js';
import { botMenuItems } from './botsThreadMenu.js';
import { askFolderName, threadApi } from './botsConvoActions.js';
import { icon } from './botsIcons.js';
import { agentAvatar } from './agentAvatar.js';
import { visibleBots, archivedBots, railRow, openBot, openThread, pulsePath, heldAfter } from './botsRail.js';
import { roomRow, searchReady, orderedPins, reorder } from './botsSidebarModel.js';
import { openNewBot, openArchived } from './botsPanelHost.js';
import { openNewRoom, openTeamDialog, teamNavigate } from './botsTeamHost.js';

const POLL_MS = 10000;
const SEARCH_DELAY = 200;
const go = detail => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail }));
// The list also opens as a dock over any tab (botsPopout.js). The panels, dialogs and menus it opens belong to the Bots pages,
// so from another tab it goes to Bots home first.
export async function inBots(run) {
  if (document.documentElement.dataset.appMode !== 'bots') {
    teamNavigate('botsHome');
    for (let i = 0; i < 60 && document.documentElement.dataset.view !== 'botsHome'; i++) await new Promise(r => setTimeout(r, 50));
  }
  return run();
}
const panel = name => () => inBots(() => import('./botsAttentionHost.js').then(host => host.toggleAttention(name, {
  agentId: document.documentElement.dataset.botsAgent || '', sessionId: document.documentElement.dataset.botsSession || '' }))).catch(() => {});
// Manage bots: today's manage-bots dialog (botsTeamDialogs.js), on the open bot's team, else the first team; with no team yet, New team.
export async function manageBots() {
  const { api } = await import('./api.js');
  const agentId = document.documentElement.dataset.botsAgent || '';
  const [teams, bots] = await Promise.all([api('/api/bot-departments', { toast: false }).then(r => (Array.isArray(r) ? r : r?.departments || [])).catch(() => []),
    api('/api/agents', { toast: false }).catch(() => [])]);
  const section = (Array.isArray(bots) ? bots : []).find(b => b.id === agentId)?.section;
  const team = teams.find(t => t.name === section) || teams[0];
  openTeamDialog(team ? { departmentId: team.id, ...(agentId ? { agentId } : {}) } : { mode: 'create' });
}
const openTemplates = () => import('./botsTemplates.js').then(m => m.openTemplates()).catch(() => {});

// What a bot's row shows on its right: a gold count, a green or grey dot, or nothing for an off bot.
export function listMark(bot) {
  const fact = railRow(bot);
  if (fact.state === 'off') return { kind: 'off' };
  if (fact.needs > 0 || fact.state === 'needs_you') return { kind: 'count', n: Math.max(1, fact.needs) };
  if (fact.state === 'working') return { kind: 'working' };
  return { kind: 'idle' };
}
const count = n => h('span', { class: 'bl-count', text: n > 99 ? '99+' : String(n) });
const dot = tone => h('span', { class: `bl-dot is-${tone}`, 'aria-hidden': 'true' });

// A room needs the person when one of its members does, or it has unread posts.
const roomNeeds = (room, agents) => roomRow(room).unread > 0
  || (Array.isArray(room.members) ? room.members : []).some(member => { const bot = agents.find(a => a.id === (member.agent_id || member.id || member)); return bot && listMark(bot).kind === 'count'; });

export function mountBotsList(host, { onNavigate, tools = [] } = {}) {
  const html = document.documentElement;
  let disposed = false, version = 0, held = {}, agents = [], rooms = [], conversations = [], kipMissing = false, waiting = 0, query = '', searchTimer = 0, found = null, person = 'local', dragged = '';
  const title = h('h2', { class: 'bl-title', text: 'Bots' });
  const plus = h('button', { type: 'button', class: 'bl-icon rd-press', 'aria-label': 'New', 'aria-haspopup': 'menu' }, [icon('plus', { size: 16 })]);
  const more = h('button', { type: 'button', class: 'bl-icon rd-press', 'aria-label': 'More', 'aria-haspopup': 'menu' }, [icon('ellipsis', { size: 16 })]);
  plus.addEventListener('click', () => openMenu(plus, [
    { label: 'New bot', iconName: 'users', onSelect: () => inBots(() => openNewBot()) },
    { label: 'New room', iconName: 'users', onSelect: () => inBots(() => openNewRoom()) },
    { label: 'New team', iconName: 'git-fork', onSelect: () => inBots(() => openTeamDialog({ mode: 'create' })) },
    { label: 'Ready-made bots', iconName: 'sparkle', onSelect: () => inBots(() => openNewBot({ gallery: true })) },
  ], { align: 'end', className: 'bl-menu' }));
  more.addEventListener('click', () => {
    const hidden = archivedBots(agents).length;
    openMenu(more, [
      { label: 'Activity', iconName: 'history', onSelect: panel('activity') },
      { label: 'Notifications', iconName: 'bell', onSelect: panel('notifications') },
      { label: 'Inspector', iconName: 'eye', onSelect: panel('inspector') },
      { label: 'Automations', iconName: 'calendar-clock', onSelect: () => { go({ tab: 'botsAutomations' }); onNavigate?.(); } },
      { label: 'Templates', iconName: 'copy', onSelect: () => inBots(openTemplates) },
      { label: 'Archived', iconName: 'archive', meta: hidden ? String(hidden) : '', onSelect: () => inBots(() => openArchived()) },
      { label: 'Manage bots', iconName: 'sliders-horizontal', onSelect: () => inBots(manageBots) },
      ...(kipMissing ? [{ label: 'Bring back Kip', iconName: 'rotate-ccw', onSelect: bringBackKip }] : []),
    ], { align: 'end', className: 'bl-menu' });
  });
  const head = h('div', { class: 'bl-head' }, [title, h('span', { class: 'bl-head-tools' }, [plus, more, ...tools])]);
  const field = h('input', { type: 'search', class: 'bl-find-input', placeholder: 'Find', 'aria-label': 'Find a bot or conversation', autocomplete: 'off', spellcheck: 'false' });
  const find = h('label', { class: 'bl-find' }, [icon('search', { size: 15 }), field]);
  const pinsHost = h('div', { class: 'bl-pins-fixed', hidden: true });   // Universal pins: above the list, outside its scroll
  const body = h('div', { class: 'bl-body' });
  const teamMap = h('button', { type: 'button', class: 'bl-row bl-team-map rd-press', 'data-page': 'botsTeamMap', onclick: () => { teamNavigate('botsTeamMap'); onNavigate?.(); } },
    [icon('git-fork', { size: 16 }), h('span', { class: 'bl-row-text', text: 'Team map' })]);
  const foot = h('div', { class: 'bl-foot' }, [teamMap]);
  const root = h('nav', { class: 'bl', 'aria-label': 'Bots' }, [head, find, pinsHost, body, foot]);
  host.replaceChildren(root);

  const navRow = (iconName, label, onClick, extra = null, attrs = {}) => h('button', { type: 'button', class: 'bl-row rd-press', ...attrs, onclick: () => { onClick(); onNavigate?.(); } },
    [icon(iconName, { size: 16 }), h('span', { class: 'bl-row-text', text: label }), extra]);
  const caps = text => h('div', { class: 'bl-caps', text });

  function botRow(bot) {
    const fact = railRow(bot), mark = listMark(bot);
    const right = mark.kind === 'count' ? count(mark.n) : mark.kind === 'working' ? dot('working') : mark.kind === 'idle' ? dot('idle') : null;
    const row = h('button', { type: 'button', class: `bl-bot rd-press${mark.kind === 'off' ? ' is-off' : ''}`, 'data-agent-id': bot.id, 'aria-label': fact.label,
      onclick: () => { openBot(bot.id); onNavigate?.(); } }, [
      h('span', { class: 'bl-face' }, [agentAvatar(bot, 28)]),
      h('span', { class: 'bl-bot-text' }, [h('span', { class: 'bl-bot-name', text: fact.name }), h('span', { class: 'bl-bot-job', text: bot.role || bot.blurb || '' })]),
      right]);
    return withMenu(row, bot);
  }
  // A pinned bot as a face with its name (Settings > Bots > Pinned circles; as drawn 2026-12-23, board Pins-six): what waits
  // for you is its number, on the face's corner, as everywhere else; a working bot has the green dot there.
  function pinCircle(bot) {
    const fact = railRow(bot), mark = listMark(bot);
    return withMenu(h('button', { type: 'button', class: `bl-bot bl-pin rd-press${mark.kind === 'off' ? ' is-off' : ''}`, 'data-agent-id': bot.id, 'aria-label': fact.label,
      onclick: () => { openBot(bot.id); onNavigate?.(); } }, [
      h('span', { class: 'bl-face' }, [agentAvatar(bot, 34), mark.kind === 'count' ? count(mark.n) : mark.kind === 'working' ? dot('working') : null]),
      h('span', { class: 'bl-bot-name', text: fact.name })]), bot);
  }
  const pinnedNow = () => orderedPins(visibleBots(agents), conversations, pinnedOrder(person));
  // The person's own order: drag a pinned bot onto another, or Alt and the arrow keys (the 2.3 way).
  function movePin(id, offset, refocus = false) {
    setPinnedOrder(person, reorder(pinnedNow().map(bot => bot.id), id, offset));   // the change event redraws
    if (refocus) root.querySelector(`[aria-label="Pinned bots"] [data-agent-id="${CSS.escape(id)}"]`)?.focus();
  }
  function movable(node, bot) {
    node.draggable = true;
    node.addEventListener('dragstart', event => { dragged = bot.id; if (event.dataTransfer) { event.dataTransfer.setData('text/plain', bot.name); event.dataTransfer.effectAllowed = 'move'; } });
    node.addEventListener('dragend', () => { dragged = ''; });
    node.addEventListener('dragover', event => { if (dragged && dragged !== bot.id) event.preventDefault(); });
    node.addEventListener('drop', event => {
      if (!dragged || dragged === bot.id) return;
      event.preventDefault();
      const ids = pinnedNow().map(item => item.id), from = ids.indexOf(dragged), to = ids.indexOf(bot.id), id = dragged; dragged = '';
      if (from >= 0) movePin(id, to - from);
    });
    node.addEventListener('keydown', event => {
      const offset = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
      if (event.altKey && offset) { event.preventDefault(); movePin(bot.id, offset, true); }
    });
    return node;
  }
  function pinnedGroup() {
    const pinned = pinnedNow();
    if (!pinned.length) return [];
    return [caps('Pinned'), h('div', { class: getPref('pins') === 'true' ? 'bl-pins' : 'bl-group', role: 'group', 'aria-label': 'Pinned bots' }, pinned.map(bot => movable(getPref('pins') === 'true' ? pinCircle(bot) : botRow(bot), bot)))];
  }
  const failed = async (problem, words) => (await import('./api.js')).toast(problem?.message || words, 'error');
  function withMenu(row, bot) {
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      openMenu(row, [{ heading: bot.name }, ...botMenuItems({ bot, pinned: pinnedNow().some(item => item.id === bot.id), handlers: {
        open: () => { openBot(bot.id); onNavigate?.(); },
        pin: async () => {
          const on = !pinnedNow().some(item => item.id === bot.id);
          try { await threadApi.pinBot(bot.id, on); conversations = [...conversations.filter(item => item.id !== bot.id), { id: bot.id, pinned: on }]; draw(); }
          catch (problem) { await failed(problem, 'That did not work.'); }
        },
        newThread: async () => {
          try { const made = await threadApi.create(bot.id); if (made?.id) openThread(bot.id, made.id); onNavigate?.(); }
          catch (problem) { await failed(problem, 'A new conversation could not be started.'); }
        },
        newFolder: () => setTimeout(() => askFolderName({ agentId: bot.id, opener: row, done: () => refresh(true) }), 0),
        settings: () => { go({ tab: 'botsShell', agentId: bot.id, section: 'access' }); onNavigate?.(); },
      } })], { className: 'bl-menu', at: event.button === 2 ? { x: event.clientX, y: event.clientY } : null });
    });
    return row;
  }
  // Kip is set up at startup and cannot be deleted; when his record is missing, More offers him back (Bots home did in 2.3).
  async function readKip() {
    const { api } = await import('./api.js');
    const state = await api('/api/front-desk/state', { toast: false }).catch(() => null);
    if (!disposed) kipMissing = !!state && !state.bot_id;
  }
  async function bringBackKip() {
    const { api, toast } = await import('./api.js');
    try { await api('/api/front-desk/ensure', { method: 'POST', body: '{}', toast: false }); document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); toast('Kip is back', 'success'); }
    catch (problem) { toast(problem?.message || 'Kip could not come back. Try again.', 'error'); }
  }
  function roomButton(room) {
    const r = roomRow(room), needs = roomNeeds(room, agents);
    return h('button', { type: 'button', class: 'bl-row rd-press', 'data-room-id': r.id, 'aria-label': `${r.name}${needs ? ', needs you' : ''}`,
      onclick: () => { teamNavigate('botsRoom', { roomId: r.id }); onNavigate?.(); } },
      [icon('users', { size: 16 }), h('span', { class: 'bl-row-text', text: r.name }), needs ? dot('needs') : null]);
  }

  function draw() {
    if (disposed) return;
    const bots = visibleBots(agents);
    const live = rooms.filter(room => !room.archived_at);
    const finding = searchReady(query), fixed = getPref('universalPins') === 'true' && !finding, pins = finding ? [] : pinnedGroup(), pinned = new Set(pins.length ? pinnedNow().map(bot => bot.id) : []);
    pinsHost.hidden = !fixed || !pins.length;
    pinsHost.replaceChildren(...(fixed ? pins : []));
    if (finding) { body.replaceChildren(results(bots, live)); markOpen(); return; }
    const inbox = navRow('inbox', 'Inbox', panel('inbox'), bots.length && waiting ? count(waiting) : null, { class: 'bl-row bl-inbox rd-press', 'aria-label': waiting ? `Inbox, ${waiting} need you` : 'Inbox' });
    // Home: Bots home, first in the list now that the Bots row opens the list instead (David, 2026-12-18).
    const home = navRow('home', 'Home', () => teamNavigate('botsHome'), null, { class: 'bl-row bl-home rd-press', 'data-page': 'botsHome' });
    const nodes = [home, inbox, ...(fixed ? [] : pins), caps('Rooms'), ...(bots.length ? live.map(roomButton) : []),
      navRow('plus', 'New room', () => inBots(() => openNewRoom()), null, { class: 'bl-row bl-quiet rd-press' }), caps('Your bots'),
      ...bots.filter(bot => !pinned.has(bot.id)).map(botRow),
      navRow('plus', 'Make a bot', () => inBots(() => openNewBot()), null, { class: 'bl-row bl-quiet rd-press' })];
    body.replaceChildren(h('div', { class: 'bl-group' }, nodes));
    markOpen();
  }

  // Find: Bots, then Conversations (a bot's chats and the rooms), each conversation with whose it is.
  function results(bots, live) {
    const q = query.trim().toLowerCase();
    const has = text => String(text || '').toLowerCase().includes(q);
    const bmatch = bots.filter(bot => has(bot.name) || has(bot.role) || has(bot.blurb));
    const convos = [...(found || []).filter(row => has(row.title) || has(row.preview)).map(row => ({ title: row.title || 'Untitled', owner: bots.find(b => b.id === row.agent_id)?.name || '', open: () => openThread(row.agent_id, row.id), kind: 'chat' })),
      ...live.filter(room => has(room.name)).map(room => ({ title: room.name, owner: 'Room', open: () => teamNavigate('botsRoom', { roomId: room.id }), kind: 'room' }))];
    const out = [];
    if (bmatch.length) out.push(caps('Bots'), ...bmatch.map(botRow));
    if (convos.length) out.push(caps('Conversations'), ...convos.slice(0, 30).map(c => h('button', { type: 'button', class: 'bl-row rd-press', 'aria-label': `${c.title}, ${c.owner}`,
      onclick: () => { c.open(); onNavigate?.(); } }, [icon(c.kind === 'room' ? 'users' : 'message-square', { size: 16 }), h('span', { class: 'bl-row-text', text: c.title }), h('span', { class: 'bl-owner', text: c.owner })])));
    if (!out.length) out.push(h('p', { class: 'bl-none', role: 'status' }, [h('span', { text: 'Nothing found' }), h('button', { type: 'button', class: 'bl-clear rd-press', text: 'Clear', onclick: () => clearFind(true) })]));
    return h('div', { class: 'bl-group' }, out);
  }

  // The open bot or room, highlighted.
  function markOpen() {
    const view = html.dataset.view || '';
    const agent = view === 'botsShell' ? html.dataset.botsAgent || '' : '';
    const room = view === 'botsRoom' ? html.dataset.botsRoom || '' : '';
    for (const row of root.querySelectorAll('.bl-bot')) row.classList.toggle('is-open', !!agent && row.dataset.agentId === agent);
    for (const row of root.querySelectorAll('[data-room-id]')) row.classList.toggle('is-open', !!room && row.dataset.roomId === room);
    teamMap.classList.toggle('is-open', view === 'botsTeamMap');
    root.querySelector('.bl-home')?.classList.toggle('is-open', view === 'botsHome');
    for (const row of root.querySelectorAll('.is-open')) row.setAttribute('aria-current', 'page');
    for (const row of root.querySelectorAll('[aria-current]:not(.is-open)')) row.removeAttribute('aria-current');
  }

  async function refresh(force = false) {
    const at = ++version;
    try {
      const { api } = await import('./api.js');
      if (force === true || force?.type) { held = {}; readKip(); }
      let reply = await api(pulsePath(held), { toast: false }).catch(() => null);
      if (disposed || at !== version) return;
      if (reply?.versions) held = heldAfter(held, reply);
      else {
        held = {};
        const [list, map, needs, talks] = await Promise.all([api('/api/agents'), api('/api/bot-team/map', { toast: false }).catch(() => null),
          api('/api/bot-attention/needs-you', { toast: false }).then(r => (r?.rows || []).length).catch(() => null),
          api('/api/agents/conversations', { toast: false }).catch(() => null)]);
        reply = { agents: list, team: map, needs_you: needs, conversations: talks };
      }
      if (disposed || at !== version) return;
      if (Array.isArray(reply.agents)) agents = reply.agents;
      if (Array.isArray(reply.conversations?.agents)) conversations = reply.conversations.agents;
      if (reply.team) rooms = Array.isArray(reply.team.rooms) ? reply.team.rooms : [];
      if (typeof reply.needs_you === 'number') waiting = reply.needs_you;
      else waiting = await api('/api/bot-attention/needs-you', { toast: false }).then(r => (r?.rows || []).length).catch(() => waiting);
      if (disposed || at !== version) return;
      draw();
    } catch { if (!disposed && at === version && !agents.length) body.replaceChildren(h('p', { class: 'bl-none', text: 'Bots could not load.' })); }
  }
  async function readConversations() {
    const { api } = await import('./api.js');
    const bots = visibleBots(agents);
    const lists = await Promise.all(bots.map(bot => api(`/api/sessions?agent_id=${encodeURIComponent(bot.id)}`, { toast: false }).then(list => (Array.isArray(list) ? list.map(row => ({ ...row, agent_id: bot.id })) : []), () => [])));
    found = lists.flat().filter(row => !row.thread?.archived_at && !row.thread?.routine_run_id);
  }
  field.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      query = field.value;
      root.classList.toggle('is-finding', !!query);
      if (searchReady(query) && !found) await readConversations().catch(() => { found = []; });
      draw();
    }, SEARCH_DELAY);
  });
  function clearFind(focus = false) { field.value = ''; query = ''; found = null; root.classList.remove('is-finding'); draw(); if (focus) field.focus({ preventScroll: true }); }
  field.addEventListener('keydown', event => { if (event.key === 'Escape' && field.value) { event.preventDefault(); event.stopPropagation(); clearFind(); } });
  const watch = new MutationObserver(markOpen);
  watch.observe(html, { attributes: true, attributeFilter: ['data-view', 'data-bots-agent', 'data-bots-room'] });
  document.addEventListener('jarvis:agents-changed', refresh);
  const onPrefs = event => { if (/pin/i.test(event.detail?.name || '')) draw(); };
  document.addEventListener('kairos:bots-prefs', onPrefs);
  const timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  import('./api.js').then(({ api }) => api('/api/auth/status', { toast: false })).then(found => { if (!disposed && found?.username) { person = found.username; draw(); } }).catch(() => {});
  refresh(true);
  return {
    root,
    refresh,
    focusFind: () => field.focus({ preventScroll: true }),
    dispose() {
      disposed = true; ++version; clearInterval(timer); clearTimeout(searchTimer); watch.disconnect();
      document.removeEventListener('jarvis:agents-changed', refresh); document.removeEventListener('kairos:bots-prefs', onPrefs);
      root.remove();
    },
  };
}
