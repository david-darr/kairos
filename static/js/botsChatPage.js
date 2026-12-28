// A bot's private chat as drawn for 2.4.0 (host feature bots_redesign; Designs/Bots/spec.md "Second set", the canvas's
// "chat" boards). views/botsShell.js builds the page and its conversation; this module adds what the drawing has around it:
//   - the top line: the list button (when the list is folded), back to Bots home, the conversation's name as a button
//     that opens this bot's conversations (New chat, the list with dates, a check on the open one, This conversation, Folders, Archived);
//   - the centre: the bot's face (72 px, 44 px while reading earlier messages) with its name on an outlined button, which
//     opens the bot's card (face, name, "job · model", Call and Files, rows Access, Report, Memory);
//   - the right: the page's buttons (switch, Call, panel, More), in the window's top bar on the desktop (botsFrame.js);
//   - the right panel (320 px): Work and Shared.
// Nothing here changes what the conversation does; every action calls what botsShell.js already has.
import { api, toast } from './api.js';
import { icon } from './botsIcons.js';
import { openMenu } from './botsUi.js';
import { botKip } from './botsKip.js';
import { agentAvatar } from './agentAvatar.js';
import { threadApi, convoActions } from './botsConvoActions.js';
import { splitConversations, groupConversations, folderName } from './botsConvoModel.js';
import { listButton, hostTools } from './botsFrame.js';
import { reportLines } from './botsAttentionHost.js';
import { createSidePanel } from './sidePanel.js';
import { profileRows } from './botsProfileCard.js';

const enc = encodeURIComponent;
const DAY = 86400;
const WEEK = 7 * DAY;

export function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}
export const iconBtn = (name, label, attrs = {}) => h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': label, title: label, ...attrs }, [icon(name, { size: 17 })]);

// A conversation's date as the menu shows it: Today, Yesterday, a weekday this week, else "Dec 9".
export function convoDate(seconds, now = Date.now() / 1000) {
  if (!seconds) return '';
  const at = new Date(seconds * 1000), today = new Date(now * 1000);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() / 1000;
  if (seconds >= start) return 'Today';
  if (seconds >= start - DAY) return 'Yesterday';
  if (seconds >= start - 6 * DAY) return at.toLocaleDateString(undefined, { weekday: 'short' });
  return at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}

// Work history: the bot's runs this week, one row per conversation, newest first, with its outcome.
export function workHistory(runs = [], titleOf = () => '', now = Date.now() / 1000) {
  const groups = new Map();
  for (const run of runs) {
    if (!run || Number(run.at) < now - WEEK) continue;
    const key = run.thread_id || run.routine_id || run.run_id;
    const group = groups.get(key) || { key, threadId: run.thread_id || '', title: titleOf(run.thread_id) || run.routine_name || run.trigger_label || 'Work', count: 0, at: 0, outcome: '' };
    group.count++;
    if (Number(run.at) > group.at) { group.at = Number(run.at); group.outcome = String(run.outcome || ''); }
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.at - a.at).map(group => ({
    ...group, stopped: /stop|cancel|interrupt/i.test(group.outcome),
    detail: [`${group.count} ${group.count === 1 ? 'run' : 'runs'}`, convoDate(group.at, now).toLowerCase().replace(/^([a-z]{3})$/, m => m[0].toUpperCase() + m.slice(1))].join(' · '),
  }));
}

const isPicture = name => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(name || '');
const sizeWord = bytes => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : bytes >= 1e3 ? `${Math.round(bytes / 1e3)} KB` : `${bytes || 0} B`);
const kindWord = name => (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || 'File').toUpperCase();

export function row(iconName, title, detail, onClick, extra = null) {
  return h('button', { type: 'button', class: 'bv-row rd-press', onclick: onClick }, [
    h('span', { class: 'bv-row-icon', 'aria-hidden': 'true' }, [icon(iconName, { size: 16 })]),
    h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: title }), detail ? h('span', { class: 'bv-row-detail', text: detail }) : null]),
    extra]);
}
export const caps = (left, right = '') => h('div', { class: 'bv-caps' }, [h('span', { text: left }), h('span', { text: right })]);

// ctx: { agent(), threads(), currentId(), approvalWord(), modelLabel(), faceBox, switchEl, callButton, moreButton,
//        openThread(id), newThread(), leaveThread(id), openSection(id), openSettings(section), openFiles(), call(), back(), scroller() }
export function mountChatPage(shell, page, ctx) {
  const offs = [];
  shell.classList.add('bv-chat');

  // -- Top line ------------------------------------------------------------------------------------------------
  // On the Access page the arrow goes back to the chat it was opened from.
  let pageSection = 'chat';
  const back = iconBtn('chevron-left', 'All bots', { class: 'bv-icon bv-page-back rd-press', onclick: () => (pageSection === 'chat' ? ctx.back() : ctx.openSection('chat')) });
  const convoName = h('span', { class: 'bv-convo-name' });
  const convoBtn = h('button', { type: 'button', class: 'bv-convo rd-press', 'aria-haspopup': 'menu', 'aria-label': 'Conversations' }, [icon('message-square', { size: 15 }), convoName]);
  const nameBtn = h('span', { class: 'bv-name', text: '' });
  const who = h('button', { type: 'button', class: 'bv-who', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [h('span', { class: 'bv-face' }, [ctx.faceBox]), nameBtn]);
  const whoWrap = h('div', { class: 'bv-who-wrap' }, [who]);
  const panelBtn = iconBtn('panel-right', 'Work and shared files', { class: 'bv-icon bv-panel-btn rd-press', 'aria-pressed': 'false', 'aria-controls': 'bv-side' });
  for (const node of [ctx.callButton, ctx.moreButton]) node.className = 'bv-icon rd-press';
  for (const node of ctx.callKeys || []) node.className = 'bv-icon rd-press kcl-head-key';
  ctx.callButton.replaceChildren(icon('phone', { size: 17 }));
  ctx.moreButton.replaceChildren(icon('ellipsis', { size: 17 }));
  const switchSlot = h('span', { class: 'bv-switch-slot' }, [ctx.switchEl]);
  // While a call has the page (kipCall.js), the head keeps only the call's two keys (Open the chat, Live captions): bots-v24.css .bv-tools.is-calling.
  const tools = h('div', { class: 'bv-tools' }, [switchSlot, ...(ctx.callKeys || []), ctx.callButton, panelBtn, ctx.moreButton]);
  const toolsSlot = h('div', { class: 'bv-tools-slot' });
  const left = h('div', { class: 'bv-left' }, [listButton(), back, convoBtn]);
  const top = h('div', { class: 'bv-top' }, [left, whoWrap, toolsSlot]);
  const switchRow = h('div', { class: 'bv-switch-row', hidden: true });
  page.prepend(top, switchRow);
  offs.push(hostTools(tools, toolsSlot));
  // The head floats over the conversation (Kip's top blur): its height, with the switch's own line when that shows, sets where the
  // messages start and how far the blur reaches (bots-v24.css).
  const headWatch = new ResizeObserver(() => {
    const topH = Math.round(top.offsetHeight), rowH = switchRow.hidden ? 0 : Math.round(switchRow.offsetHeight);
    page.style.setProperty('--bv-top-h', `${topH}px`); page.style.setProperty('--bv-head-h', `${topH + rowH}px`);
  });
  headWatch.observe(top); headWatch.observe(switchRow);
  offs.push(() => { headWatch.disconnect(); page.style.removeProperty('--bv-top-h'); page.style.removeProperty('--bv-head-h'); page.style.removeProperty('--bv-page-w'); });

  // The switch sits with the page's buttons while there is room, else on its own centred line under the face: under 800 px
  // of chat width, and in the window's top bar under a 1040 px window (the canvas's chat boards).
  const placeSwitch = () => {
    page.style.setProperty('--bv-page-w', `${page.clientWidth}px`);
    const inBar = tools.classList.contains('is-in-bar');
    const narrow = page.clientWidth < 800 || (inBar && window.innerWidth < 1040);
    const target = narrow ? switchRow : switchSlot;
    if (ctx.switchEl.parentElement !== target) target.append(ctx.switchEl);
    switchRow.hidden = !narrow;
  };
  const sizeWatch = new ResizeObserver(placeSwitch);
  sizeWatch.observe(page);
  window.addEventListener('resize', placeSwitch);
  offs.push(() => { sizeWatch.disconnect(); window.removeEventListener('resize', placeSwitch); });
  placeSwitch();

  // -- The face shrinks to 44 px while the person reads earlier messages ----------------------------------------------
  let watched = null;
  const onScroll = () => {
    const box = watched; if (!box) return;
    const away = box.scrollHeight - box.scrollTop - box.clientHeight > 120;
    shell.classList.toggle('bv-reading', away);
  };
  const watchScroll = () => {
    const next = ctx.scroller();
    if (next === watched) return;
    watched?.removeEventListener('scroll', onScroll);
    watched = next; watched?.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  };
  const scrollWatch = new MutationObserver(watchScroll);
  scrollWatch.observe(page, { childList: true, subtree: true });
  offs.push(() => { scrollWatch.disconnect(); watched?.removeEventListener('scroll', onScroll); });

  // -- The latest bot message keeps its actions in view (Reply, Copy, Pin, More) ------------------------------------
  let latest = null;
  const markLatest = () => {
    const all = page.querySelectorAll('.bots-log .bots-msg.bot:not(.bots-live)');
    const next = all[all.length - 1] || null;
    if (next === latest) return;
    latest?.classList.remove('bv-latest'); latest = next; latest?.classList.add('bv-latest');
  };
  const logWatch = new MutationObserver(markLatest);
  logWatch.observe(page, { childList: true, subtree: true });
  offs.push(() => logWatch.disconnect());

  // -- Conversations menu --------------------------------------------------------------------------------------------
  const paintTop = () => {
    const agent = ctx.agent();
    const open = ctx.threads().find(item => item.id === ctx.currentId());
    convoName.textContent = open?.title || 'New chat';
    convoBtn.title = convoName.textContent;
    nameBtn.textContent = agent.name;
    who.setAttribute('aria-label', `${agent.name}, details`);
  };
  // This bot's conversations and folders as the server has them; the page's own list when that read fails.
  let conversations = splitConversations(null), folders = [], listRead = false;
  async function readConversations() {
    const agent = ctx.agent();
    const [body, fresh] = await Promise.all([threadApi.list(agent.id, { archived: true }).catch(() => null), api(`/api/agents/${enc(agent.id)}`, { toast: false }).catch(() => null)]);
    listRead = Array.isArray(body?.threads);
    conversations = splitConversations(listRead ? body : { threads: ctx.threads() }, { currentId: ctx.currentId() });
    folders = (fresh?.agent || fresh || agent).folders || agent.folders || [];
  }
  // What a person can do to one of them, and to a folder (F102: the 2.3 sidebar's menus, botsConvoActions.js).
  const actions = convoActions({ agent: () => ctx.agent(), anchor: convoBtn, folders: () => folders, mainId: () => conversations.mainId,
    changed: () => ctx.refreshThreads(), gone: id => ctx.leaveThread(id) });
  const mark = item => (item.thread?.unread ? 'Unread' : item.thread?.pinned ? 'Pinned' : convoDate(item.updated_at));
  function openArchived() {
    const agent = ctx.agent(), rows = conversations.archived;
    if (!convoBtn.isConnected) return;
    openMenu(convoBtn, rows.length ? [{ heading: 'Archived' }, ...rows.map(item => ({ label: item.title || 'Untitled', iconName: 'archive-restore', meta: convoDate(item.updated_at),
      onSelect: async () => {
        try { await threadApi.archive(agent.id, item.id, false); } catch (problem) { toast(problem?.message || 'It could not be brought back.', 'error'); return; }
        await ctx.refreshThreads(); ctx.openThread(item.id);
      } }))]
      : [{ note: listRead ? 'No archived conversations' : 'Archived conversations could not load. Try again in a moment.' }], { className: 'bl-menu bv-menu' });
  }
  function openSnoozed() {
    if (!convoBtn.isConnected) return;
    openMenu(convoBtn, [{ heading: 'Snoozed' }, ...conversations.snoozed.map(item => ({ label: item.title || 'Untitled', iconName: 'clock', meta: convoDate(item.updated_at),
      onSelect: () => ctx.openThread(item.id), onContext: at => actions.openRow(item, at) }))], { className: 'bl-menu bv-menu' });
  }
  async function convoMenu() {
    const agent = ctx.agent();
    await readConversations();
    if (!convoBtn.isConnected) return;
    const current = ctx.currentId();
    // Ordinary chats this bot answers in (host feature chat_bot): a second group; pressing one opens it in Chats.
    const { chatBotOn } = await import('./chatBot.js');
    const elsewhere = await chatBotOn() ? (await api(`/api/chat-bot/bots/${agent.id}/chats`, { toast: false }).catch(() => null))?.chats || [] : [];
    if (!convoBtn.isConnected) return;
    const { live, snoozed, archived } = conversations, groups = groupConversations(live, folders), here = live.find(item => item.id === current);
    const line = item => ({ label: item.title || 'Untitled', iconName: 'message-square', checked: item.id === current ? true : undefined,
      meta: item.id === current ? '' : mark(item), onSelect: () => { if (item.id !== current) ctx.openThread(item.id); }, onContext: at => actions.openRow(item, at) });
    openMenu(convoBtn, [
      { label: 'New chat', iconName: 'plus', onSelect: () => ctx.newThread() },
      elsewhere.length ? { heading: `With ${agent.name}` } : { separator: true },
      ...groups.loose.map(line),
      ...groups.folders.flatMap(group => [{ heading: folderName(group.folder) }, ...group.rows.map(line)]),
      ...(elsewhere.length ? [{ heading: 'In your chats' }, ...elsewhere.slice(0, 12).map(item => ({ label: item.title, iconName: 'message-square', meta: item.project || '', endIcon: 'external-link',
        onSelect: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: item.id } })) }))] : []),
      { separator: true },
      ...(here ? [{ label: 'This conversation', iconName: 'ellipsis', endIcon: 'chevron-right', onSelect: () => setTimeout(() => actions.openRow(here), 0) }] : []),
      { label: 'Folders', iconName: 'folder', meta: folders.length ? String(folders.length) : '', endIcon: 'chevron-right', onSelect: () => setTimeout(() => actions.openFolders(), 0) },
      ...(snoozed.length ? [{ label: 'Snoozed', iconName: 'clock', meta: String(snoozed.length), onSelect: () => setTimeout(openSnoozed, 0) }] : []),
      { label: 'Archived', iconName: 'archive', meta: archived.length ? String(archived.length) : '', onSelect: () => setTimeout(openArchived, 0) },
    ], { className: 'bl-menu bv-menu' });
  }
  convoBtn.addEventListener('click', convoMenu);

  // -- The bot's card -----------------------------------------------------------------------------------------------
  let card = null;
  const closeCard = (restore = true) => {
    if (!card) return;
    card.remove(); card = null; who.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true);
    if (restore) who.focus();
  };
  const outside = event => { if (card && !card.contains(event.target) && !who.contains(event.target)) closeCard(false); };
  const onKey = event => { if (event.key === 'Escape' && card) { event.preventDefault(); event.stopPropagation(); closeCard(); } };
  async function openCard() {
    if (card) { closeCard(); return; }
    const agent = ctx.agent();
    const look = agent.avatar_image ? agentAvatar(agent, 56) : botKip(agent, { size: 56, state: 'idle' });
    // The face opens the look sheet, where its look, style and picture change (David, 2026-12-18).
    const face = ctx.editLook ? h('button', { type: 'button', class: 'bv-card-face rd-press', 'aria-label': `Edit ${agent.name}'s look`, title: 'Edit look',
      onclick: () => { closeCard(false); ctx.editLook(); } }, [look, h('span', { class: 'bv-card-face-edit', 'aria-hidden': 'true' }, [icon('pencil', { size: 12 })])]) : look;
    const memoryRow = row('brain', 'Memory', '', () => { closeCard(false); ctx.openSettings('memory'); });
    const go = fn => () => { closeCard(false); fn(); };
    card = h('div', { class: 'bv-card', role: 'dialog', 'aria-label': agent.name }, [
      h('div', { class: 'bv-card-id' }, [face, h('span', { class: 'bv-card-name', text: agent.name }), h('span', { class: 'bv-card-meta', text: [agent.role, ctx.modelLabel()].filter(Boolean).join(' · ') })]),
      h('div', { class: 'bv-card-buttons' }, [
        h('button', { type: 'button', class: 'bv-btn rd-press', disabled: ctx.callButton.disabled || undefined, onclick: go(() => ctx.call()) }, [icon('phone', { size: 15 }), 'Call']),
        h('button', { type: 'button', class: 'bv-btn rd-press', onclick: go(() => ctx.openFiles()) }, [icon('folder', { size: 15 }), 'Files'])]),
      row('shield', 'Access', ctx.approvalWord() || '', go(() => ctx.openSection('access'))),
      row('file-text', 'Report', 'Last 7 days', go(() => ctx.openSection('inbox'))),
      memoryRow]);
    whoWrap.append(card);
    who.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true);
    card.querySelector('button')?.focus();
    try {
      const memory = await api(`/api/bots/${enc(agent.id)}/memory`, { toast: false });
      const notes = memory?.index?.notes?.length;
      if (card && Number.isFinite(notes)) memoryRow.querySelector('.bv-row-text').append(h('span', { class: 'bv-row-detail', text: `${notes} ${notes === 1 ? 'note' : 'notes'}` }));
    } catch { /* The row goes without its count. */ }
  }
  who.addEventListener('click', openCard);
  offs.push(() => closeCard(false));

  // -- The right side card (David, 2026-12-18: "like Kip's"): Kip's one side card shell (sidePanel.js; its look is Kip's, 360 px, as tall
  // as its content, centred, 20 px from the page's right edge: bots-v24.css .bv-card). Its views: Work and Shared (the panel button, the two
  // as the card's title switch), a report read from the Inbox, and the bot's Inbox, Routines and Access, which open here as Kip's More
  // items do instead of replacing the page.
  let side = null, sideView = 'work', sideTimer = 0, sideOpener = null, viewOff = null;
  const sideSwitch = h('div', { class: 'bv-seg', role: 'tablist', 'aria-label': 'Panel' }, ['work', 'shared'].map(view =>
    h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': view, text: view === 'work' ? 'Work' : 'Shared', onclick: () => { sideView = view; paintSide(); } })));
  const sideCard = createSidePanel({ id: 'bv-side', label: 'Work and shared files', onClose: () => toggleSide(false) });
  sideCard.root.classList.add('bv-side', 'bv-card');
  sideCard.head.insertBefore(sideSwitch, sideCard.head.querySelector('.sp-title'));
  const sideBody = sideCard.body;
  const sideClose = sideCard.closeButton;
  const VIEW_TITLES = { inbox: 'Inbox', routines: 'Routines', access: 'Access' };
  // Other cards the page opens here (openCard): the call's Live captions. view -> draw(body), which returns a dispose or { dispose }.
  const CARDS = {};
  const setHead = title => { sideSwitch.hidden = !!title; sideCard.setTitle(title || ''); sideCard.root.querySelector('.sp-title').hidden = !title; sideCard.setLabel(title || 'Work and shared files'); };
  // A report read from the Inbox (Fourth set): where it came from, its pictures, what was done and skipped, Open chat, Reply.
  let report = null;
  function paintReport() {
    const row = report, when = row.at ? `${convoDate(row.at) === 'Today' ? 'today' : convoDate(row.at)} ${new Date(row.at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '')}` : '';
    const pictures = [row.picture, ...(row.pictures || [])].filter(p => p?.url).slice(0, 3);
    const lines = reportLines(row.body || row.snippet).slice(0, 8);
    const target = row.target || {};
    setHead(row.subject || 'Report');
    sideBody.replaceChildren(...[
      h('p', { class: 'bv-faint bv-report-from', text: ['Report', when, row.source_name ? `from ${row.source_name}` : ''].filter(Boolean).join(' · ') }),
      pictures.length ? h('div', { class: 'bv-report-pics' }, pictures.map(p => h('img', { src: p.url, alt: p.alt || '' }))) : null,
      h('div', { class: 'bv-report-lines' }, lines.map(t => h('div', { class: `bv-report-line${/skipp|missing|could not|stopped/i.test(t) ? ' is-skipped' : ''}` }, [
        /skipp|missing|could not|stopped/i.test(t) ? h('span', { class: 'bv-dot is-review', 'aria-hidden': 'true' }) : icon('check', { size: 14 }), h('span', { text: t })]))),
      h('div', { class: 'bv-actions' }, [
        h('button', { type: 'button', class: 'bv-btn rd-press', onclick: () => { if (target.sessionId) ctx.openThread(target.sessionId); } }, [icon('message-square', { size: 14 }), 'Open chat']),
        h('button', { type: 'button', class: 'bv-btn is-gold rd-press', onclick: () => { if (target.sessionId) ctx.openThread(target.sessionId); else ctx.openSection('chat'); } }, [icon('reply', { size: 14 }), 'Reply'])])].filter(Boolean));     // a null here would be written out as the word
  }
  // The bot's Inbox, Routines or Access in the card: botsShell.js hands over what draws it (ctx.drawView returns a dispose).
  function paintView() {
    setHead(VIEW_TITLES[sideView]);
    sideCard.root.dataset.view = sideView;
    viewOff?.(); viewOff = null;
    sideBody.replaceChildren();
    const made = CARDS[sideView] ? CARDS[sideView](sideBody, sideCard) : ctx.drawView?.(sideView, sideBody);
    viewOff = typeof made === 'function' ? made : made?.dispose ? () => made.dispose() : null;
  }
  // What the card lists, each as last read: a failed read (or an answer without its list) keeps that, and says so when there is none yet,
  // so it is never told as "nothing" or 0 (AR94).
  const kept = new Map();
  async function readList(key, path, listOf) {
    const found = listOf(await api(path, { toast: false }).catch(() => null));
    if (Array.isArray(found)) kept.set(key, found);
    return kept.get(key) || null;
  }
  const unread = what => h('p', { class: 'bv-quiet', role: 'alert', text: `${what} could not load. Try again in a moment.` });
  async function paintSide() {
    if (!side) return;
    if (report) { viewOff?.(); viewOff = null; sideCard.root.dataset.view = 'report'; paintReport(); return; }
    if (VIEW_TITLES[sideView]) { paintView(); return; }
    viewOff?.(); viewOff = null;
    setHead('');
    sideCard.root.dataset.view = sideView;
    for (const tab of sideSwitch.children) tab.setAttribute('aria-selected', String(tab.dataset.view === sideView));
    const agent = ctx.agent(), threadId = ctx.currentId(), view = sideView;
    const titleOf = id => ctx.threads().find(item => item.id === id)?.title || '';
    const [files, runs] = await Promise.all([
      readList(`files:${agent.id}`, `/api/bot-workbench/${enc(agent.id)}/files`, body => body?.recent || body?.files),
      view === 'work' ? readList(`runs:${agent.id}`, `/api/bot-usage/runs?bot_id=${enc(agent.id)}&from=${new Date(Date.now() - WEEK * 1000).toISOString().slice(0, 10)}&limit=100`, body => body?.rows) : null]);
    if (!side || view !== sideView || VIEW_TITLES[sideView] || report) return;
    const recent = (files || []).filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0));
    const open = url => window.open(url, '_blank', 'noopener');
    const out = [];
    if (view === 'work') {
      out.push(...await profileRows(agent.id, () => paintSide()));
      if (!side || view !== sideView || VIEW_TITLES[sideView] || report) return;
      const live = (agent.status === 'working' || agent.state === 'working') && (agent.status_detail || agent.progress?.title);
      if (live) out.push(h('div', { class: 'bv-live' }, [h('span', { class: 'bv-live-dot', 'aria-hidden': 'true' }), h('span', { class: 'bv-live-text', text: agent.progress?.title || agent.status_detail }), h('span', { class: 'bv-live-word', text: 'Live' })]));
      const using = recent.filter(file => !threadId || file.thread_id === threadId).slice(0, 3);
      out.push(...using.map(file => row(isPicture(file.name) ? 'image' : 'file-text', file.name, [kindWord(file.name), sizeWord(file.bytes)].join(' · '), () => open(file.url))));
      const history = workHistory(runs || [], titleOf);
      out.push(caps('Work history', 'This week'));
      if (!runs) out.push(unread('Work history'));
      else if (!history.length) out.push(h('p', { class: 'bv-quiet', text: 'Nothing this week' }));
      out.push(...history.slice(0, 8).map(group => row('history', group.title, group.stopped ? `Stopped · ${group.outcome.replace(/_/g, ' ')}` : group.detail,
        () => (group.threadId ? ctx.openThread(group.threadId) : ctx.openSection('routines')), group.stopped ? h('span', { class: 'bv-pill is-stopped', text: 'Stopped' }) : null)));
    } else {
      const picture = recent.find(file => isPicture(file.name));
      if (picture) out.push(h('button', { type: 'button', class: 'bv-shared-latest rd-press', onclick: () => open(picture.url) }, [
        h('img', { src: picture.url, alt: '' }), h('span', { class: 'bv-shared-name' }, [h('span', { text: picture.name }), h('span', { class: 'bv-faint', text: convoDate(picture.at) })])]));
      out.push(caps('Files', files ? String(recent.length) : ''));
      if (!files) out.push(unread('Files'));
      out.push(...recent.slice(0, 6).map(file => row(isPicture(file.name) ? 'image' : 'file-text', file.name, [kindWord(file.name), sizeWord(file.bytes)].join(' · '), () => open(file.url))));
      // Links: the addresses the open conversation's messages carry.
      const links = [...new Map([...page.querySelectorAll('.bots-log .bots-msg-body a[href^="http"]')].map(a => [a.href, a])).values()];
      out.push(caps('Links', String(links.length)));
      out.push(...links.slice(0, 6).map(a => row('globe', a.textContent.trim() || a.hostname, new URL(a.href).hostname, () => open(a.href))));
      // Notes: what the bot keeps in its memory.
      const notes = await readList(`notes:${agent.id}`, `/api/bots/${enc(agent.id)}/memory`, body => body?.index?.notes);
      if (!side || view !== sideView || VIEW_TITLES[sideView] || report) return;
      out.push(caps('Notes', notes ? String(notes.length) : ''));
      if (!notes) out.push(unread('Notes'));
      out.push(...(notes || []).slice(-3).reverse().map(note => row('brain', note.text, note.section || '', () => ctx.openSettings('memory'))));
    }
    sideBody.replaceChildren(...out);
  }
  function toggleSide(open = !side, view = null) {
    if (!open) {
      if (!side) return;
      const was = sideView;
      side = null; report = null; viewOff?.(); viewOff = null; clearInterval(sideTimer);
      sideCard.close(); shell.classList.remove('bv-has-side');
      panelBtn.setAttribute('aria-pressed', 'false');
      if (VIEW_TITLES[was]) { sideView = 'work'; ctx.onViewClosed?.(was); }
      (sideOpener?.isConnected ? sideOpener : panelBtn).focus({ preventScroll: true });
      return;
    }
    if (view) sideView = view;
    else if (VIEW_TITLES[sideView]) sideView = 'work';
    panelBtn.setAttribute('aria-pressed', String(!VIEW_TITLES[sideView]));
    if (side) { paintSide(); return; }
    sideOpener = document.activeElement;
    side = sideCard.root;
    if (sideCard.root.parentElement !== shell) shell.append(sideCard.root);
    sideCard.open(); shell.classList.add('bv-has-side', 'bv-card-host');
    paintSide(); sideTimer = setInterval(() => { if (!document.hidden && !VIEW_TITLES[sideView]) paintSide(); }, 15000);
    (sideSwitch.hidden ? sideClose : sideSwitch.querySelector('[aria-selected="true"], button'))?.focus({ preventScroll: true });
  }
  panelBtn.addEventListener('click', () => (side && !VIEW_TITLES[sideView] && !report ? toggleSide(false) : toggleSide(true, 'work')));
  offs.push(() => { clearInterval(sideTimer); viewOff?.(); sideCard.dispose(); });

  return {
    paint() { paintTop(); markLatest(); watchScroll(); placeSwitch(); },
    // Where the conversation's top blur goes (botsTranscript.js opts.topBlur).
    topBlur: () => ({ host: page, layerHost: top }),
    setCalling(on) { tools.classList.toggle('is-calling', !!on); if (on && sideView !== 'captions') toggleSide(false); },
    refreshSide: () => paintSide(),
    openReport(row) { report = row; if (side) paintSide(); else toggleSide(true); },
    // Inbox, Routines or Access as the side card's view; null closes it.
    openView(view) { if (view) { report = null; toggleSide(true, view); } else if (side && VIEW_TITLES[sideView]) toggleSide(false); },
    // A card of the page's own in the side card (the call's Live captions); closeCard(view) closes it if it shows.
    openCard({ view, title, draw }) { VIEW_TITLES[view] = title; CARDS[view] = draw; report = null; toggleSide(true, view); },
    closeCard(view) { if (side && sideView === view) toggleSide(false); },
    // Closes whatever the side card shows.
    closeSide() { toggleSide(false); },
    // The page shows this section itself ('chat', or 'access' as a page).
    setSection(id) {
      pageSection = id;
      const label = id === 'chat' ? 'All bots' : 'Back to chat';
      back.setAttribute('aria-label', label); back.title = label;
    },
    viewOpen: () => (side && VIEW_TITLES[sideView] ? sideView : ''),
    dispose() { for (const off of offs.splice(0)) off(); shell.classList.remove('bv-chat', 'bv-reading', 'bv-has-side'); top.remove(); switchRow.remove(); },
  };
}
