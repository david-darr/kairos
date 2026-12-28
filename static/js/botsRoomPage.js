// A room as drawn for 2.4.0 (host feature bots_redesign; Designs/Bots/spec.md "Third set", the canvas's "room" boards).
// views/botsRoom.js keeps the room's conversation, stream, prompt bar and "To Nora"; this module adds what the drawing has
// around it:
//   - the top line: the list button (when folded), back to Bots home, the room's project as a button (its conversations);
//   - the centre: the members' faces in a row, with the room's name and member count on a button: the members card;
//   - the right: Call, the panel button and More, in the window's top bar on the desktop (botsFrame.js);
//   - in the stream: the lead's plan as one tile, chatter between bots folded into "N updates" (a Recap tile when opened),
//     each bot's message with its face and "name job" above it, one status line at the bottom;
//   - the right panel (320 px): Team, Shared, Memory.
// Every action calls what the room already has (botsRoom.js, botsRoomPanel.js, the assignments and team memory routes).
import { api } from './api.js';
import { icon } from './botsIcons.js';
import { openMenu } from './botsUi.js';
import { botKip } from './botsKip.js';
import { agentAvatar } from './agentAvatar.js';
import { listButton, hostTools } from './botsFrame.js';
import { createSidePanel } from './sidePanel.js';
import { h, iconBtn, row, caps, convoDate } from './botsChatPage.js';
import { noteTitle } from './router.js';
import { drawWork, workFeatures } from './botsRoomWork.js';
import { usageFeatures, mountTeamUsage } from './usageScreens.js';
import { keepTyped } from './typedKeep.js';

const enc = encodeURIComponent;
const quiet = path => api(path, { toast: false });
const DONE = new Set(['completed']);
const STOPPED = new Set(['failed', 'cancelled', 'escalated']);

// The kinds of room row that are bots talking among themselves: they fold into one "N updates" chip.
export const CHATTER = new Set(['chip', 'handoff', 'activity', 'posted_in', 'repeat', 'held', 'stopped_here']);

// Folds each run of two or more chatter rows into one row of kind "bv-fold" that carries them. A first work handoff
// from the lead stays as itself: it is drawn as the plan tile.
export function foldChatter(messages) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) out.push({ ...run[0], id: `fold-${run[0].id}`, kind: 'bv-fold', role: 'system', content: '', meta: { rows: run } });
    else out.push(...run);
    run = [];
  };
  let planShown = false;
  for (const message of messages) {
    const isPlan = !planShown && message.kind === 'handoff' && (message.meta?.mode || message.mode) === 'work';
    if (isPlan) { flush(); planShown = true; out.push({ ...message, kind: 'bv-plan' }); continue; }
    // Host feature room_lead_ask: the one question a room with no lead asks, with its suggested bots (stays out of the fold).
    if (message.kind === 'chip' && message.meta?.kind_hint === 'lead_ask' && message.meta?.suggestions?.length) { flush(); out.push({ ...message, kind: 'bv-ask' }); continue; }
    if (CHATTER.has(message.kind)) run.push(message);
    else { flush(); out.push(message); }
  }
  flush();
  return out;
}

// One line per bot for the Recap tile: what each one said last.
export function recapLines(rows) {
  const by = new Map();
  for (const message of rows) {
    const who = message.bot_id || message.meta?.partner?.bot_id || message.meta?.bot_id || '';
    const text = String(message.content || message.text || '').replace(/\s+/g, ' ').trim();
    if (text) by.set(who, text);
  }
  return [...by.entries()].map(([botId, text]) => ({ botId, text }));
}

// A member's state word on the members card and Team: Lead, Working, Review, Done, Waiting.
export function stateWord(member, { lead, task } = {}) {
  if (member.waiting) return 'Review';
  if (member.working) return 'Working';
  if (task && ['needs_input', 'reviewing'].includes(task.status)) return 'Review';
  if (task && DONE.has(task.status)) return 'Done';
  if (task && !STOPPED.has(task.status)) return 'Waiting';
  if (member.held) return 'Waiting';
  if (lead) return 'Lead';
  return '';
}
const stateMark = word => word === 'Done' ? icon('check', { size: 13 }) : word === 'Lead' ? icon('pin', { size: 13 })
  : word ? h('span', { class: `bv-dot is-${word.toLowerCase()}`, 'aria-hidden': 'true' }) : null;
const stateNode = word => word ? h('span', { class: `bv-state is-${word.toLowerCase()}` }, [stateMark(word), h('span', { text: word })]) : null;

// ctx: { roomId, room(), threadId(), agentFor(id), agents(), messages(), callSlot, selectThread(id), newThread(),
//        showFind(), exportRoom(), openMembers(), openSettings(), back(), scroller(), deleteRoom(), stop(botId),
//        renameThread(thread, name, opener), deleteThread(thread, name) }
export function mountRoomPage(root, header, ctx) {
  const offs = [];
  root.classList.add('bv-room');
  header.hidden = true;

  const faceOf = (bot, size) => bot?.avatar_image ? agentAvatar(bot, size) : botKip(bot || {}, { size, state: 'idle' });
  const bots = () => ctx.agents();
  const botOf = id => bots().find(b => b.id === id) || ctx.agentFor(id);
  const jobOf = id => botOf(id)?.role || '';
  const leadId = () => {
    const room = ctx.room(); if (!room) return '';
    const r = room.default_responder || {};
    if (r.kind === 'member') return r.bot_id;
    if (r.fallback_bot_id) return r.fallback_bot_id;
    const ids = room.members.map(m => m.bot_id);
    return ids.find(id => botOf(id)?.chief) || ids.find(id => /lead/i.test(jobOf(id))) || ids[0] || '';
  };

  // -- Assignments: the lead's plan in this room's conversation ------------------------------------------------------
  let tasks = [];
  const tasksHere = () => tasks.filter(t => t.requester?.room_id === ctx.roomId && (!t.requester?.thread_id || t.requester.thread_id === ctx.threadId()));
  const taskOf = botId => {
    const mine = tasksHere().filter(t => t.assignee_bot_id === botId);
    return mine.find(t => !DONE.has(t.status) && !STOPPED.has(t.status)) || mine.at(-1) || null;
  };
  async function loadTasks() {
    const lead = leadId(); if (!lead) return;
    const out = await quiet(`/api/bot-assignments?bot_id=${enc(lead)}`).catch(() => null);
    if (!out) return;
    const next = Array.isArray(out) ? out : out.assignments || [];
    if (JSON.stringify(next) === JSON.stringify(tasks)) return;
    tasks = next; ctx.redraw(); paintStatus(); paintSide();
  }

  // -- Top line --------------------------------------------------------------------------------------------------------
  const back = iconBtn('chevron-left', 'All bots', { class: 'bv-icon bv-page-back rd-press', onclick: () => ctx.back() });
  const projectName = h('span', { class: 'bv-convo-name' });
  const project = h('button', { type: 'button', class: 'bv-convo rd-press', 'aria-haspopup': 'menu', 'aria-label': 'Conversations' }, [icon('folder', { size: 15 }), projectName]);
  const faces = h('span', { class: 'bv-faces', 'aria-hidden': 'true' });
  const roomName = h('span', { class: 'bv-room-name' });
  const count = h('span', { class: 'bv-room-count' });
  const nameBtn = h('button', { type: 'button', class: 'bv-name bv-room-btn rd-press', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [roomName, count]);
  const whoWrap = h('div', { class: 'bv-who-wrap bv-room-who' }, [h('button', { type: 'button', class: 'bv-faces-btn', tabindex: '-1', 'aria-hidden': 'true', onclick: () => nameBtn.click() }, [faces]), nameBtn]);
  const panelBtn = iconBtn('panel-right', 'Team, shared and memory', { class: 'bv-icon bv-panel-btn rd-press', 'aria-pressed': 'false', 'aria-controls': 'bv-side' });
  const moreBtn = iconBtn('ellipsis', 'More');
  // While the group call has the page (kipCall.js), the head keeps only the call's two keys (bots-v24.css .bv-tools.is-calling).
  for (const node of ctx.callKeys || []) node.className = 'bv-icon rd-press kcl-head-key';
  const tools = h('div', { class: 'bv-tools' }, [...(ctx.callKeys || []), ctx.callSlot, panelBtn, moreBtn]);
  const toolsSlot = h('div', { class: 'bv-tools-slot' });
  const top = h('div', { class: 'bv-top' }, [h('div', { class: 'bv-left' }, [listButton(), back, project]), whoWrap, toolsSlot]);
  root.prepend(top);
  offs.push(hostTools(tools, toolsSlot));

  let titled = '';
  function paintTop() {
    const room = ctx.room(); if (!room) return;
    const thread = room.threads.find(t => t.id === ctx.threadId());
    projectName.textContent = room.context || thread?.title || room.name;
    project.title = projectName.textContent;
    roomName.textContent = room.name;
    count.textContent = String(room.members.length);
    nameBtn.setAttribute('aria-label', `${room.name}, ${room.members.length} ${room.members.length === 1 ? 'member' : 'members'}`);
    const key = room.members.map(m => `${m.bot_id}:${m.working ? 1 : 0}`).join(',');
    if (faces.dataset.key !== key) {
      faces.dataset.key = key;
      faces.replaceChildren(...room.members.slice(0, 5).map(m => h('span', { class: 'bv-faces-one' }, [botKip(botOf(m.bot_id) || { name: m.name }, { size: 40, state: m.working ? 'working' : 'idle' })])));
    }
    document.title = room.name;
    if (titled !== room.name) { titled = room.name; noteTitle(room.name); }   // its window tab reads the room's name, not "Room" (David, 2026-12-18)
  }

  project.addEventListener('click', () => {
    const room = ctx.room(); if (!room) return;
    openMenu(project, [{ label: 'New conversation', iconName: 'plus', onSelect: () => ctx.newThread() }, { separator: true },
      ...room.threads.map((t, i) => ({ label: nameOf(t, i), iconName: 'message-square', checked: t.id === ctx.threadId() ? true : undefined, onSelect: () => ctx.selectThread(t.id), onContext: at => threadMenu(t.id, at) })),
      { separator: true }, { label: 'This conversation', iconName: 'ellipsis', endIcon: 'chevron-right', onSelect: () => setTimeout(() => threadMenu(ctx.threadId()), 0) }],
    { className: 'bl-menu bv-menu' });
  });
  // One conversation of the room: rename or delete it (a right-click on its row, or "This conversation"; the only one stays).
  const nameOf = (t, i) => t.title || `Conversation ${i + 1}`;
  function threadMenu(id, at = null) {
    const threads = ctx.room()?.threads || [], i = threads.findIndex(t => t.id === id), t = threads[i];
    if (!t || !project.isConnected) return;
    openMenu(project, [{ heading: nameOf(t, i) },
      { label: 'Rename', iconName: 'pencil', onSelect: () => setTimeout(() => ctx.renameThread(t, nameOf(t, i), project), 0) },
      { separator: true },
      { label: 'Delete', iconName: 'trash-2', danger: true, disabled: threads.length < 2, onSelect: () => ctx.deleteThread(t, nameOf(t, i)) },
      ...(threads.length < 2 ? [{ note: 'A room keeps one conversation.' }] : [])], { className: 'bl-menu bv-menu', at });
  }
  const stops = () => (ctx.room()?.members || []).filter(m => m.working).map(m => ({ label: `Stop ${m.name}`, iconName: 'square', onSelect: () => ctx.stop(m.bot_id) }));
  moreBtn.addEventListener('click', () => openMenu(moreBtn, [
    ...(stops().length ? [...stops(), { separator: true }] : []),
    { label: 'Find in conversation', iconName: 'search', onSelect: () => ctx.showFind() },
    { label: 'Recap', iconName: 'list', onSelect: () => openRecap() },
    { label: 'Export', iconName: 'download', onSelect: () => ctx.exportRoom() },
    { separator: true },
    { label: 'Room settings', iconName: 'sliders-horizontal', onSelect: () => ctx.openSettings() },
    { label: 'Team map', iconName: 'network', onSelect: () => ctx.go({ tab: 'botsTeamMap' }) },
    { label: 'Delete', iconName: 'trash-2', danger: true, onSelect: () => ctx.deleteRoom() }], { align: 'end', className: 'bl-menu bv-menu' }));

  // -- Members card ----------------------------------------------------------------------------------------------------
  let card = null;
  const closeCard = (restore = true) => {
    if (!card) return;
    card.remove(); card = null; nameBtn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true);
    if (restore) nameBtn.focus();
  };
  const outside = event => { if (card && !card.contains(event.target) && !whoWrap.contains(event.target)) closeCard(false); };
  const onKey = event => { if (event.key === 'Escape' && card) { event.preventDefault(); event.stopPropagation(); closeCard(); } };
  function memberRow(m, { task = false } = {}) {
    const lead = m.bot_id === leadId(), t = taskOf(m.bot_id);
    const detail = task ? (t?.title || (lead ? 'Lead' : '')) : jobOf(m.bot_id);
    const word = stateWord(m, { lead, task: t });
    return h('div', { class: 'bv-member', 'data-bot-id': m.bot_id }, [h('span', { class: 'bv-member-face' }, [faceOf(botOf(m.bot_id) || { name: m.name }, 28)]),
      h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: m.name }), detail ? h('span', { class: 'bv-row-detail', text: detail }) : null]),
      stateNode(task && lead && !t ? '' : word)]);
  }
  nameBtn.addEventListener('click', () => {
    if (card) { closeCard(); return; }
    const room = ctx.room(); if (!room) return;
    const go = fn => () => { closeCard(false); fn(); };
    card = h('div', { class: 'bv-card bv-members', role: 'dialog', 'aria-label': `${room.name} members` }, [
      ...room.members.map(m => memberRow(m)),
      h('div', { class: 'bv-sep', role: 'separator' }),
      h('button', { type: 'button', class: 'bv-menu-row rd-press', onclick: go(() => ctx.openMembers()) }, [icon('plus', { size: 15 }), 'Add a bot']),
      h('button', { type: 'button', class: 'bv-menu-row rd-press', onclick: go(() => ctx.openSettings()) }, [icon('sliders-horizontal', { size: 15 }), 'Room settings'])]);
    whoWrap.append(card);
    nameBtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true);
    card.querySelector('button')?.focus();
  });
  offs.push(() => closeCard(false));

  // -- In the stream ------------------------------------------------------------------------------------------------------
  // The plan: the lead's assignments in this conversation, one line each (whose, what, its state).
  function planTile(row) {
    const message = row.message, here = tasksHere();
    const title = ctx.room()?.threads.find(t => t.id === ctx.threadId())?.goal || message.meta?.title || ctx.room()?.threads.find(t => t.id === ctx.threadId())?.title || 'Plan';
    const done = here.filter(t => DONE.has(t.status)).length;
    const lines = here.length ? here : [{ id: message.id, title: message.meta?.title || message.content || '', assignee_bot_id: message.meta?.partner?.bot_id, status: 'queued' }];
    const word = t => DONE.has(t.status) ? 'Done' : STOPPED.has(t.status) ? 'Stopped' : ['needs_input', 'reviewing'].includes(t.status) ? 'Review' : t.status === 'running' || t.status === 'revising' ? 'Working' : 'Waiting';
    const after = t => { const dep = (t.depends_on || t.after || [])[0]; const other = dep && here.find(x => x.id === dep); return other ? `After ${other.title.replace(/^\S+\s+/, '')}` : ''; };
    return h('section', { class: 'bv-plan', 'data-message-id': message.id, 'aria-label': 'Plan' }, [
      h('div', { class: 'bv-plan-head' }, [h('strong', { text: title }), h('span', { class: 'bv-faint', text: `${done} of ${lines.length}` })]),
      ...lines.map(t => h('div', { class: 'bv-plan-line', 'data-assignment-id': t.id }, [
        h('span', { class: 'bv-plan-face' }, [faceOf(botOf(t.assignee_bot_id) || {}, 18)]),
        h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: t.title }), after(t) ? h('span', { class: 'bv-row-detail', text: after(t) }) : null]),
        stateNode(word(t))]))]);
  }
  // Chatter between bots: one chip with the faces of who spoke; open, a Recap tile with "Show all N".
  const openFolds = new Set(), allFolds = new Set();
  // "Who should take this?": each suggestion puts "@Name " in the prompt bar, so the person chooses; nothing is sent for them.
  function askTile(row) {
    const message = row.message;
    const pick = botId => {
      const input = document.querySelector('.bv-room .bots-composer textarea, .bv-room-host .bots-composer textarea, .bots-composer textarea');
      if (!input) return;
      input.value = `@${botOf(botId)?.name || ''} ${input.value}`.trimEnd() + ' ';
      input.dispatchEvent(new Event('input', { bubbles: true })); input.focus();
    };
    return h('section', { class: 'bv-ask', 'data-message-id': message.id, 'aria-label': 'Who should take this' }, [
      h('p', { class: 'bv-fact', text: message.content || message.text || 'Who should take this?' }),
      ...(message.meta.suggestions || []).map(s => h('button', { type: 'button', class: 'bv-ask-pick rd-press', 'data-bot-id': s.bot_id, onclick: () => pick(s.bot_id) }, [
        h('span', { class: 'bv-plan-face' }, [faceOf(botOf(s.bot_id) || {}, 18)]),
        h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: botOf(s.bot_id)?.name || s.name || 'A bot' }), s.why ? h('span', { class: 'bv-row-detail', text: s.why }) : null])]))]);
  }
  function foldTile(row) {
    const message = row.message, rows = message.meta?.rows || [];
    const ids = [...new Set(rows.map(m => m.bot_id || m.meta?.partner?.bot_id).filter(Boolean))];
    if (!openFolds.has(message.id)) {
      return h('div', { class: 'bv-fold-row', 'data-message-id': message.id }, [h('button', { type: 'button', class: 'bv-fold rd-press', 'aria-expanded': 'false',
        onclick: () => { openFolds.add(message.id); ctx.redraw(); } }, [
        h('span', { class: 'bv-fold-faces', 'aria-hidden': 'true' }, ids.slice(0, 3).map(id => faceOf(botOf(id) || {}, 16))),
        h('span', { text: `${rows.length} updates` })])]);
    }
    const all = allFolds.has(message.id);
    const lines = all ? rows.map(m => ({ botId: m.bot_id || m.meta?.partner?.bot_id, text: String(m.content || m.text || '').replace(/\s+/g, ' ').trim() }))
      : recapLines(rows);
    return h('section', { class: 'bv-recap', 'data-message-id': message.id, 'aria-label': 'Recap' }, [
      h('div', { class: 'bv-recap-head' }, [h('span', { class: 'bv-recap-word', text: 'Recap' }),
        h('button', { type: 'button', class: 'bv-link rd-press', text: all ? 'Show less' : `Show all ${rows.length}`, onclick: () => { if (all) allFolds.delete(message.id); else allFolds.add(message.id); ctx.redraw(); } })]),
      ...lines.map(line => h('div', { class: 'bv-recap-line' }, [h('span', { class: 'bv-plan-face' }, [faceOf(botOf(line.botId) || {}, 16)]), h('span', { text: line.text })]))]);
  }
  function openRecap() {
    const folds = ctx.messages().filter(m => m.kind === 'bv-fold');
    for (const fold of folds) openFolds.add(fold.id);
    ctx.redraw();
    const last = folds.at(-1); if (last) requestAnimationFrame(() => root.querySelector(`[data-message-id="${CSS.escape(last.id)}"]`)?.scrollIntoView({ block: 'center' }));
  }

  // The one status line at the bottom: what the room is waiting on.
  const status = h('div', { class: 'bv-room-status', role: 'status', hidden: true }, [h('span', { class: 'bv-dot', 'aria-hidden': 'true' }), h('span', { class: 'bv-room-status-text' })]);
  function paintStatus() {
    const room = ctx.room(); if (!room) return;
    const working = room.members.filter(m => m.working);
    const needs = room.members.some(m => m.waiting) || tasksHere().some(t => ['needs_input', 'reviewing'].includes(t.status));
    const text = needs ? 'Waiting on your review' : working.length ? `${working.map(m => m.name).join(', ')} ${working.length === 1 ? 'is' : 'are'} working` : '';
    status.hidden = !text;
    status.dataset.state = needs ? 'needs' : 'working';
    status.lastElementChild.textContent = text;
  }

  // -- The right side card: Team, Shared, Memory (Kip's side card, as a bot's chat page has it: botsChatPage.js, David 2026-12-18) ----
  let side = null, sideView = 'team', sideTimer = 0, sideOpener = null;
  const sideCard = createSidePanel({ id: 'bv-side', label: 'Team, shared and memory', onClose: () => toggleSide(false) });
  sideCard.root.classList.add('bv-side', 'bv-card');
  sideCard.root.querySelector('.sp-title').hidden = true;
  const sideBody = sideCard.body;
  let workTab = false;   // host feature bots_room_work: a fourth tab, Work
  const sideSwitch = h('div', { class: 'bv-seg', role: 'tablist', 'aria-label': 'Panel' }, ['team', 'shared', 'memory', 'work', 'usage'].map(view => [view, { team: 'Team', shared: 'Shared', memory: 'Memory', work: 'Work', usage: 'Usage' }[view]]).map(([view, label]) =>
    h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': view, text: label, hidden: view === 'work', onclick: () => { sideView = view; paintSide(); } })));
  workFeatures().then(found => { if (!found.bots_room_work) return; workTab = true; sideSwitch.querySelector('[data-view="work"]').hidden = false; });
  sideCard.head.insertBefore(sideSwitch, sideCard.head.querySelector('.sp-title'));
  // Usage (Fable 2.4.0 screens 05, 07, 08; host feature usage_screens with team_work_view): the tab shows only when both are on.
  const usageTab = sideSwitch.querySelector('[data-view="usage"]'); usageTab.hidden = true;
  usageFeatures().then(on => { usageTab.hidden = !(on.has('usage_screens') && on.has('team_work_view')); });
  let usageOff = null, usage = null;   // usage: { job, made } while that tab is drawn
  // Notes, a ceiling or an allowance being written outlive the card's own redraws, another tab and closing the card.
  const typed = keepTyped();
  const teamOf = async () => {
    const lead = botOf(leadId()); const section = String(lead?.section || '').trim().toLowerCase();
    if (!section) return null;
    const out = await quiet('/api/bot-departments');   // a failed read is the caller's to say: it is not "in no team"
    return (out?.departments || []).find(d => String(d.name || '').trim().toLowerCase() === section) || null;
  };
  // A card of the page's own in the side card (the call's Live captions): { view, title, draw(body) -> { dispose } }.
  let custom = null, customOff = null;
  async function paintSide() {
    if (!side) return;
    typed.look(sideBody);
    customOff?.(); customOff = null;
    if (custom) {
      sideSwitch.hidden = true; sideCard.root.querySelector('.sp-title').hidden = false; sideCard.setTitle(custom.title); sideCard.root.dataset.view = custom.view;
      const made = custom.draw(sideBody); customOff = made?.dispose ? () => made.dispose() : null; return;
    }
    sideSwitch.hidden = false; sideCard.root.querySelector('.sp-title').hidden = true; sideCard.root.dataset.view = sideView;
    for (const tab of sideSwitch.children) tab.setAttribute('aria-selected', String(tab.dataset.view === sideView));
    const room = ctx.room(), view = sideView; if (!room) return;
    if (view === 'usage') {
      const job = (taskOf(leadId()) || tasksHere().at(-1) || null)?.id || '';
      if (usage?.job === job && usage.host.parentElement === sideBody) { await usage.made?.refresh(); return; }   // the same job: its figures are read again where they stand
      usageOff?.(); usageOff = null;
      const host = h('div'), mine = usage = { job, host, made: null };
      sideBody.replaceChildren(host);
      const made = await mountTeamUsage(host, { assignmentId: job, typed });
      if (!side || sideView !== 'usage' || usage !== mine) { made.dispose(); if (usage === mine) usage = null; } else { mine.made = made; usageOff = () => { made.dispose(); if (usage === mine) usage = null; }; }
      return;
    }
    usageOff?.(); usageOff = null; usage = null;
    const out = [];
    if (view === 'team') {
      out.push(...room.members.map(m => memberRow(m, { task: true })));
      out.push(h('button', { type: 'button', class: 'bv-menu-row rd-press', onclick: () => ctx.openMembers() }, [icon('plus', { size: 15 }), 'Add a bot']));
      const waiting = room.members.filter(m => m.waiting);
      out.push(caps('Needs you', String(waiting.length)));
      out.push(...waiting.map(m => row('shield', m.name, 'Waiting on your answer', () => document.querySelector(`.bots-room-seat-card[data-seat="${CSS.escape(m.seat_session_id || '')}"]`)?.scrollIntoView({ block: 'center' }),
        h('span', { class: 'bv-gold-word', text: 'Answer' }))));
      if (!waiting.length) out.push(h('p', { class: 'bv-quiet', text: 'Nothing waiting' }));
    } else if (view === 'shared') {
      const files = ctx.messages().flatMap(m => (m.attachments || m.meta?.files || []).map(f => ({ ...f, at: m.created_at || m.ts })));
      const links = [...new Map([...root.querySelectorAll('.bots-log .bots-msg-body a[href^="http"]')].map(a => [a.href, a])).values()];
      out.push(caps('Files', String(files.length)));
      out.push(...files.slice(-6).reverse().map(f => row(/\.(png|jpe?g|gif|webp|svg)$/i.test(f.name || '') ? 'image' : 'file-text', f.name || 'File', convoDate(f.at), () => f.url && window.open(f.url, '_blank', 'noopener'))));
      out.push(caps('Links', String(links.length)));
      out.push(...links.slice(0, 6).map(a => row('globe', a.textContent.trim() || a.hostname, new URL(a.href).hostname, () => window.open(a.href, '_blank', 'noopener'))));
    } else if (view === 'work') {
      // The jobs shown stay until the new ones are read, so nothing blinks and a field being typed in keeps the focus.
      const shown = sideBody.firstElementChild, holder = shown?.classList.contains('bv-work') ? shown : h('div', { class: 'bv-work' });
      if (holder !== shown) sideBody.replaceChildren(holder);
      await drawWork(holder, { typed, roomId: ctx.roomId, nameOf: id => botOf(id)?.name || 'A bot', refresh: () => paintSide() });
      return;
    } else {
      const unread = () => out.push(h('p', { class: 'bv-quiet', role: 'alert', text: 'Team memory could not load. Try again in a moment.' }));
      let team = null, failed = false;
      try { team = await teamOf(); } catch { failed = true; }
      if (!side || view !== sideView) return;
      if (failed) unread();
      else if (!team) out.push(h('p', { class: 'bv-quiet', text: 'This room’s lead is in no team, so there is no team memory.' }));
      else {
        const memory = await quiet(`/api/bot-departments/${enc(team.id)}/memory`).catch(() => null);
        if (!side || view !== sideView) return;
        if (!Array.isArray(memory?.entries)) { unread(); sideBody.replaceChildren(...out); return; }
        const entries = memory.entries.filter(e => !e.superseded_by);
        const act = async (entry, suffix) => { await api(`/api/bot-departments/${enc(team.id)}/memory/${enc(entry.id)}${suffix}`, { method: 'POST', body: JSON.stringify({ expected_revision: entry.revision }) }).catch(() => {}); paintSide(); };   // api() says why it could not
        const until = e => e.expires_at ? `Until ${new Date(e.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : '';
        for (const e of entries.filter(e => e.status === 'proposed')) {
          out.push(h('section', { class: 'bv-fact-new', 'data-entry-id': e.id }, [h('span', { class: 'bv-gold-word', text: 'New' }), h('p', { class: 'bv-fact', text: e.detail || e.name }),
            h('p', { class: 'bv-faint', text: [`From ${e.source_bot_name || 'a bot'}`, e.audience ? `For ${e.audience}` : `For ${team.name}`, until(e)].filter(Boolean).join(' · ') }),
            h('div', { class: 'bv-actions' }, [h('button', { type: 'button', class: 'bv-btn rd-press', text: 'Dismiss', onclick: () => act(e, '/skip') }),
              h('button', { type: 'button', class: 'bv-btn is-gold rd-press', text: 'Save fact', onclick: () => act(e, '/accept') })])]));
        }
        const saved = entries.filter(e => e.status === 'accepted');
        out.push(caps('Saved', String(saved.length)));
        out.push(...saved.map(e => h('div', { class: 'bv-fact-row' }, [h('p', { class: 'bv-fact', text: e.detail || e.name }),
          h('p', { class: 'bv-faint', text: [e.source_bot_name || e.source || 'You', e.audience || team.name, until(e)].filter(Boolean).join(' · ') })])));
      }
    }
    sideBody.replaceChildren(...out);
  }
  function toggleSide(open = !side) {
    panelBtn.setAttribute('aria-pressed', String(open));
    if (!open) {
      if (!side) return;
      side = null; clearInterval(sideTimer); sideCard.close(); root.parentElement?.classList.remove('bv-has-side'); customOff?.(); customOff = null; custom = null;
      (sideOpener?.isConnected ? sideOpener : panelBtn).focus({ preventScroll: true }); return;
    }
    if (side) return;
    sideOpener = document.activeElement;
    side = sideCard.root;
    if (side.parentElement !== root.parentElement) root.parentElement.append(side);
    sideCard.open(); root.parentElement.classList.add('bv-has-side', 'bv-card-host');
    paintSide(); sideTimer = setInterval(() => { if (!document.hidden && !custom) paintSide(); }, 15000);
    (custom ? sideCard.closeButton : sideSwitch.querySelector('button'))?.focus({ preventScroll: true });
  }
  panelBtn.addEventListener('click', () => { if (custom && side) { custom = null; paintSide(); return; } toggleSide(); });
  offs.push(() => { clearInterval(sideTimer); sideCard.dispose(); root.parentElement?.classList.remove('bv-has-side', 'bv-card-host'); });

  const taskTimer = setInterval(() => { if (!document.hidden) loadTasks(); }, 10000);
  offs.push(() => clearInterval(taskTimer));

  return {
    status,
    rowRenderers: { 'bv-plan': planTile, 'bv-fold': foldTile, 'bv-ask': askTile },
    speaker: (message, speaker) => h('div', { class: 'bots-room-speaker bv-speaker' }, [h('strong', { text: speaker?.name || 'Bot' }), h('span', { text: jobOf(message.bot_id) })]),
    paint() { paintTop(); paintStatus(); if (!tasks.length) loadTasks(); if (side && sideView === 'team' && !custom) paintSide(); },
    openCard(card) { custom = card; if (side) paintSide(); else toggleSide(true); },
    closeCard(view) { if (side && custom?.view === view) toggleSide(false); },
    setCalling(on) { tools.classList.toggle('is-calling', !!on); if (on && custom?.view !== 'captions') toggleSide(false); },
    dispose() { for (const off of offs.splice(0)) off(); root.classList.remove('bv-room'); header.hidden = false; top.remove(); status.remove(); },
  };
}
