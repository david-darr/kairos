// One bot's page (Agents 3.0 Phase 0 unit U3, Phase 1 unit U3; laid out again in round 2, 2026-11-17 to match the desktop mock's
// "Bot" boards). Options: agentId, sessionId, messageId (a message to land on), panel (a section id, or true), panelPage, panelCard.
//
// The page is a hero (the bot's face large, its name in the display serif, one meta line "role · model · approval", and round glass Call
// and More buttons) over ONE glass switch with four sections:
//   Chat      the bot's conversation (botsChat.js: streaming, drafts, queue, branches, search) beside a column of its threads
//   Inbox     what it needs from you, what it is working on, what it finished (botsPageInbox.js)
//   Routines  its routines, a side sheet with their run history, a month (botsPageRoutines.js)
//   Access    approvals, model, spend, channels, outward actions, connections, and a row for every other settings page (botsPageAccess.js)
// Sections slide 40px from the side you moved toward and fade on the snappy spring. The face arrives from the card or row you pressed
// (botsFaceZoom.js).
//
// The bot panel (botsPanelHost.js, botsPanel.js) is still the home of every setting; the Access rows and the More menu open it on a section.
//
// Kip (2026-12-04, redesigned the same day): the front desk is laid out as a companion (options.companion, set by views/kip.js, which is
// the only door; Kip's old Bots-mode page is gone). ONE header floats over the conversation: Kip's live face, its name and one true
// status line as a single button (it opens Details), then More, Call and Details. The conversation runs up under it and dissolves in the
// shared top blur (topBlur.js). The prompt bar is the Chats prompt bar itself (chatComposerBar.js, through botsComposer.js bar mode).
// ONE panel opens on the right (the shared shell, sidePanel.js, filled by kipPanel.js): Details, the look editor and Today are its
// views. The page's other sections (Tasks, Make, Inbox, Routines, Access) open from the More menu.
import { api, confirmDialog, toast } from '../api.js';
import { noteRoute } from '../router.js';
import { mountBotsChat } from '../botsChat.js';
import { botKip, stateForBot } from '../botsKip.js';
import { botStatus, botStatusLine } from '../botStatus.js';
import { agentAvatar } from '../agentAvatar.js';
import { loadBotsCss, withBotColor, applyBotsInterface, openMenu } from '../botsUi.js';
import { icon } from '../botsIcons.js';
import { visibleBots } from '../botsRail.js';
import { openNewBot, openBotSettings, closeBotSettings, onBotPanelChange, botPanelState } from '../botsPanelHost.js';
import { GlassSwitch, reducedMotion } from '../botsPageParts.js';
import { playFaceZoom } from '../botsFaceZoom.js';
import { ongoingCallName } from '../agentCall.js';
import * as chatStream from '../chatStream.js';
import { companion as kipRecord, onCompanion, refreshCompanion } from '../kipCompanion.js';
import { statusLine as kipStatusLine } from '../kipRowModel.js';
import { createSidePanel } from '../sidePanel.js';

const SHELL_CSS = '/static/css/bots-shell.css';
const PAGE_CSS = '/static/css/bots-page.css';
const LAST_BOT = 'kairos:bots-last-bot';
const LAST_THREAD = 'jarvis:agent-chat:';
const CONVOS_KEY = 'kairos:bots-convos-open';
const POLL_MS = 10000;
const SECTIONS = ['chat', 'inbox', 'routines', 'access'];
// The front desk (Kip) has one page too: its own Chat, Tasks and Make are sections of the same switch (round 2 fix pass, 2026-11-17).
const FD_TABS = ['chat', 'tasks', 'make'];
const SECTIONS_FD = [...FD_TABS, 'inbox', 'routines', 'access'];
const SECTION_LABELS = { chat: 'Chat', tasks: 'Tasks', make: 'Make', inbox: 'Inbox', routines: 'Routines', access: 'Access' };
// The approval level in the words the meta line and the switch use.
export const APPROVAL_WORDS = { ask: 'Ask first', edits: 'Edits allowed', auto: 'Auto', full: 'Just do it', custom: 'Custom' };
const COLLAPSE_MS = 420;
// 2026-11-30: below this width the Chat section is too narrow for the threads column (260 px) beside a conversation, so the threads open over
// the chat the way they do on a phone. 700 leaves the conversation 422 px beside the column; a composer needs about 340 px for its input and the
// Dictate, Call and Send buttons (David asked for them side by side).
const SHEET_BELOW = 700;

function h(tag, attrs = {}, children = []) {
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

const remembered = () => { try { return localStorage.getItem(LAST_BOT) || ''; } catch { return ''; } };
const remember = id => { try { localStorage.setItem(LAST_BOT, id); } catch { /* Device storage is optional. */ } };
const lastThread = botId => { try { return localStorage.getItem(LAST_THREAD + botId) || ''; } catch { return ''; } };
const rememberThread = (botId, id) => { try { id ? localStorage.setItem(LAST_THREAD + botId, id) : localStorage.removeItem(LAST_THREAD + botId); } catch { /* Device storage is optional. */ } };
const storedConvos = () => { try { return localStorage.getItem(CONVOS_KEY); } catch { return null; } };
const storeConvos = open => { try { localStorage.setItem(CONVOS_KEY, open ? '1' : '0'); } catch { /* Device storage is optional. */ } };
const phone = () => typeof matchMedia === 'function' && matchMedia('(max-width: 768px)').matches;

// The conversation that is open, for the navigation layer: land on a message, or insert text into the composer.
let active = null;
export const currentBotsChat = () => active;
const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));

// The Kip beat that goes with a change of state (OMB's beats, 1.4 s).
const BEATS = { thinking: 'thinking', needs: 'alert', error: 'failure' };

function message(container, text, actions = []) {
  container.classList.add('bots-shell-view');
  container.replaceChildren(h('div', { class: 'bots-home-message-page', role: 'alert' }, [h('p', { text }), ...actions]));
}
const button = (label, onClick, primary = false) => h('button', { type: 'button', class: `bots-btn${primary ? ' primary' : ''}`, text: label, onclick: onClick });

export async function render(container, tabId, options = {}) {
  await Promise.all([loadBotsCss(SHELL_CSS), loadBotsCss(PAGE_CSS)]);
  applyBotsInterface();
  let agentId = options.agentId || '';
  if (!agentId) {
    // No bot named: the one the person had open last, else the first.
    const bots = visibleBots(await api('/api/agents').catch(() => []));
    agentId = (bots.find(bot => bot.id === remembered()) || bots[0])?.id || '';
    if (!agentId) {
      message(container, 'You have no bots yet.', [button('Create your first bot', () => openNewBot(), true), button('All bots', () => go('botsHome'))]);
      return undefined;
    }
  }
  let detail;
  try { detail = await api(`/api/agents/${encodeURIComponent(agentId)}`); }
  catch {
    message(container, 'That bot could not be found. It may have been deleted.', [button('All bots', () => go('botsHome'), true)]);
    return undefined;
  }
  let agent = detail.agent;
  // Kip has one page (views/kip.js): a link that still reaches the bot page of the front desk goes there, with what it carried.
  if (agent.builtin === 'front_desk' && !options.companion) {
    const carried = Object.fromEntries(['sessionId', 'messageId', 'panel', 'panelPage', 'panelCard'].filter(key => options[key]).map(key => [key, options[key]]));
    go('kip', carried);
    return undefined;
  }
  if (!options.companion) remember(agent.id);

  container.classList.add('bots-shell-view');
  let disposed = false, mainId = '', kipState = '', models = [], approval = '';
  let threads = [], currentId = '', needsCount = 0, tasksCount = 0, sectionNow = 'chat', chat = null, opening = 0, fdTab = 'chat';
  const fdMode = agent.builtin === 'front_desk';
  const companionPage = fdMode && !!options.companion;
  const SECTIONS_NOW = fdMode ? SECTIONS_FD : SECTIONS;
  const threadIds = () => new Set(threads.map(item => item.id));
  const offs = [];
  const mounted = {};
  let panelMode = '', panelHandle = null, panelOpener = null, panelFrom = 'details';  // Kip's right-side panel (below)

  // -- Top row: back, Call, More ----------------------------------------------------------------
  const back = h('button', { type: 'button', class: 'bots-glass-btn bots-head-back rd-press rd-press-round', 'aria-label': 'All bots', title: 'All bots', onclick: () => go('botsHome') }, [icon('arrow-left', { size: 18 })]);
  const callButton = h('button', { type: 'button', class: 'bots-glass-btn bots-hero-call rd-press rd-press-round', 'aria-label': `Call ${agent.name}`, title: 'Call', disabled: true }, [icon('phone', { size: 18 })]);
  const moreButton = h('button', { type: 'button', class: 'bots-glass-btn bots-hero-more rd-press rd-press-round', 'aria-label': 'More', title: 'More', 'aria-haspopup': 'menu' }, [icon('ellipsis', { size: 18 })]);
  // Kip's page: no way back to All bots (Kip is a place of its own). On a phone the menu opens the drawer; at the right, More, Call and Details.
  const menuButton = h('button', { type: 'button', class: 'bots-glass-btn kc-menu rd-press rd-press-round', 'aria-label': 'Open menu', 'aria-haspopup': 'dialog', 'aria-controls': 'ms-drawer', 'aria-expanded': 'false' }, [icon('ellipsis', { size: 18 })]);
  menuButton.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 8h16M4 16h11"/></svg>';
  menuButton.addEventListener('click', () => import('../mobileSidebar.js').then(module => module.openDrawer(menuButton)));
  const detailsButton = h('button', { type: 'button', class: 'bots-glass-btn kc-details rd-press rd-press-round', 'aria-label': 'Details', title: 'Details', 'aria-pressed': 'false', 'aria-controls': 'kc-panel' }, [icon('panel-right', { size: 18 })]);
  // The gear: Kip's settings, in the same right-side panel as Details.
  const settingsButton = h('button', { type: 'button', class: 'bots-glass-btn kc-settings rd-press rd-press-round', 'aria-label': 'Kip settings', title: 'Settings', 'aria-pressed': 'false', 'aria-controls': 'kc-panel' }, [icon('settings', { size: 18 })]);
  const topbar = companionPage ? null : h('div', { class: 'bots-topbar' }, [back, h('span', { class: 'bots-head-fill' }), callButton, moreButton]);

  // -- Hero ---------------------------------------------------------------------------------------------
  const faceBox = h('div', { class: 'bots-hero-face' });
  const FACE = companionPage ? 64 : 104;
  let kip = null, faceKey = '';
  const paintFace = () => {
    const key = JSON.stringify([agent.avatar, agent.avatar_image, agent.color, agent.id]);
    if (key === faceKey) return;
    faceKey = key;
    if (agent.avatar_image && (!fdMode || companionPage)) { kip = null; faceBox.replaceChildren(agentAvatar(agent, FACE)); return; }
    kip = botKip(agent, { size: FACE, state: kipState || 'idle', beat: 'arrive' });
    faceBox.replaceChildren(kip);
    if (fdMode) queueMicrotask(() => chat?.repaint?.());  // the front desk sets its own pose again on the new face
  };
  // The name Kip is called by: "Your Kip" until the person names it (the companion record), else its name.
  const shownName = () => (companionPage ? kipRecord()?.display_name || agent.name : agent.name);
  const nameEl = companionPage
    ? h('span', { class: 'kc-name', text: shownName() })
    : h('h1', { class: 'bots-hero-name bots-head-name', text: agent.name });
  const metaEl = h('div', { class: 'bots-hero-meta' });
  const statusEl = h('div', { class: 'bots-head-status', 'aria-live': 'polite' });
  const fdStatus = h('div', { class: 'bots-fd-status' });
  const modelLabel = () => {
    const found = models.find(model => model.id === agent.endpoint_id);
    return [found?.name || (agent.endpoint_id ? '' : 'Default model'), agent.model_override].filter(Boolean).join(' ');
  };
  const paintMeta = () => {
    const parts = [agent.role, modelLabel(), approval ? APPROVAL_WORDS[approval] || approval : ''].filter(Boolean);
    metaEl.textContent = parts.join(' · ');
    nameEl.textContent = shownName();
  };
  const sectionSwitch = GlassSwitch({ kind: 'tabs', label: `${agent.name} sections`, value: 'chat', className: 'bots-sections-switch',
    options: SECTIONS_NOW.map(id => ({ value: id, label: SECTION_LABELS[id], id: `bots-sec-tab-${id}`, controls: `bots-sec-${id}` })),
    onChange: (value, move) => showSection(value, move) });
  // Kip's identity: the face with the name under it, centred below the top bar, is one button (it opens Details, where the name and the
  // look are changed). The one status line ("Checked your day ...") is not drawn here any more: it is in Details (.kp-status) and is
  // read out by this button's label.
  const whoButton = h('button', { type: 'button', class: 'kc-who rd-press', 'aria-controls': 'kc-panel', onclick: () => togglePanel('details', whoButton) }, companionPage
    ? [faceBox, nameEl] : []);
  // Kip's header is the window's top bar, as a chat's is (kip-companion.css, windowTabStrip.js): the window's tabs sit in .rd-bar-lead,
  // More, Call, Settings and Details at the right.
  const barLead = h('div', { class: 'rd-bar-lead' });
  const kcHead = companionPage ? h('header', { class: 'kc-head' }, [menuButton, barLead, h('span', { class: 'bots-head-fill' }), moreButton, callButton, settingsButton, detailsButton]) : null;
  const hero = companionPage ? null
    : h('div', { class: 'bots-hero' }, [faceBox, h('div', { class: 'bots-hero-id' }, [nameEl, metaEl, statusEl, fdMode ? fdStatus : null]), h('div', { class: 'bots-hero-switch rd-arrive', style: '--i:1' }, [sectionSwitch])]);
  const paintKipStatus = () => {
    if (!companionPage) return;
    // One true line, never a stale one (kipRowModel.js statusLine); nothing at all when there is nothing to say.
    const line = kipStatusLine(kipRecord());
    const word = shownName();
    whoButton.setAttribute('aria-label', [word, line, 'Details'].filter(Boolean).join(', '));
    nameEl.textContent = word;
  };

  // -- Chat section: a column of threads and the conversation ----------------------------------------------
  const threadEl = h('span', { class: 'bots-head-thread', hidden: true });
  const convoButton = h('button', { type: 'button', class: 'bots-chip-btn bots-head-convos rd-press', 'aria-label': 'Conversations', title: 'Show or hide conversations',
    'aria-expanded': 'true', 'aria-controls': 'bots-convos' }, [icon('messages-square', { size: 14 }), h('span', { class: 'bots-convos-label', text: 'Chats' }), h('span', { class: 'bots-convos-count', text: '' }), h('span', { class: 'bots-convos-chev' }, [icon('chevron-right', { size: 13 })])]);
  const convos = h('aside', { id: 'bots-convos', class: 'bots-convos', 'aria-label': `Conversations with ${agent.name}` });
  const convoList = h('div', { class: 'bots-convo-list', role: 'list', 'aria-label': `Chats with ${agent.name}` });
  const newConvo = h('button', { type: 'button', class: 'bots-btn primary bots-convo-new rd-press' }, [icon('plus', { size: 15 }), 'New chat']);
  convos.append(newConvo, convoList);
  const chatHost = h('div', { class: 'bots-chat-host' });
  const convoCard = h('div', { class: 'bots-convo-card' }, [h('div', { class: 'bots-convo-top' }, [convoButton, threadEl]), chatHost]);
  const chatGrid = h('div', { class: 'bots-chatgrid' }, [convos, convoCard]);
  // 2026-11-17: the conversations are a column that collapses on the snappy spring (they were a popover from a header button). Open by
  // default on a wide window, remembered per device; on a phone they open over the chat and start closed.
  // 2026-11-30: the same sheet behaviour applies to a desktop window whose Chat section is narrow (squeezed), not only to a phone.
  let squeezed = false, convosOpen = fdMode || phone() ? false : storedConvos() !== '0', convosTimer = 0;
  const sheet = () => phone() || squeezed;
  const setConvos = (open, { focus = false, remember: keep = true } = {}) => {
    clearTimeout(convosTimer);
    convosOpen = open; convoButton.setAttribute('aria-expanded', String(open));
    if (keep && !sheet()) storeConvos(open);
    if (open) {
      convos.hidden = false; convos.inert = false;
      void convos.offsetWidth;
      chatGrid.classList.remove('is-collapsed');
      if (focus) (convos.querySelector('.bots-convo-item.active .bots-convo-open, .bots-convo-open, .bots-convo-new') || convos).focus?.();
    } else {
      chatGrid.classList.add('is-collapsed'); convos.inert = true;
      if (convos.hidden || reducedMotion()) convos.hidden = true;
      else convosTimer = setTimeout(() => { convos.hidden = true; }, COLLAPSE_MS);
    }
  };
  convos.hidden = !convosOpen; convos.inert = !convosOpen; chatGrid.classList.toggle('is-collapsed', !convosOpen);
  convoButton.addEventListener('click', () => { const open = !convosOpen; setConvos(open, { focus: open }); if (!open) convoButton.focus(); });
  // Escape belongs to whatever is on top: an open panel, dialog, menu, sheet or drawer takes it first. The page takes it only when the column is
  // open and focus is inside the page itself (not the panel beside it).
  const onKey = event => {
    if (event.key !== 'Escape' || !convosOpen || event.defaultPrevented) return;
    if (document.querySelector('#bots-panel, .bots-menu, dialog[open], .modal-panel, .bots-side-sheet, .bots-attn:not([hidden])')) return;
    if (!main.contains(document.activeElement) || !(convos.contains(document.activeElement) || (sheet() && sectionNow === 'chat'))) return;
    event.preventDefault(); setConvos(false); convoButton.focus();
  };
  // The column's state follows the window: a phone closes it (it would be a sheet over the chat), a wide window brings back what was chosen.
  const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 768px)') : null;
  const onNarrow = () => {
    if (fdMode) return;
    const held = convos.contains(document.activeElement);
    chatGrid.classList.toggle('is-sheet', sheet());
    setConvos(sheet() ? false : storedConvos() !== '0', { remember: false });
    if (held && sheet()) convoButton.focus();  // the column goes inert: keep focus on the control that brings it back
  };
  narrow?.addEventListener?.('change', onNarrow);
  offs.push(() => narrow?.removeEventListener?.('change', onNarrow));
  const onPointer = event => { if (sheet() && convosOpen && !convos.contains(event.target) && !convoButton.contains(event.target)) setConvos(false, { remember: false }); };
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onPointer, true);
  // Call follows the chat's real state: it is re-read when a call starts or ends anywhere.
  const onCallState = () => setCall();
  document.addEventListener('kairos:bots-call-state', onCallState);
  offs.push(() => document.removeEventListener('kairos:bots-call-state', onCallState));
  offs.push(() => { clearTimeout(convosTimer); document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onPointer, true); });

  // -- The four sections ----------------------------------------------------------------------------------
  const secNodes = Object.fromEntries(SECTIONS_NOW.map(id => [id, h('section', { id: `bots-sec-${id}`, class: `bots-sec bots-sec-${id}`, role: 'tabpanel', 'aria-labelledby': `bots-sec-tab-${id}`, 'data-sec': id })]));
  // 2026-11-30: the Chat section's own width decides whether the threads sit beside the conversation or open over it. Its width does not
  // depend on which of those it is doing, so this cannot flip back and forth.
  let watchedWidth = 0;
  const followWidth = () => {
    const width = secNodes.chat.clientWidth;
    if (!width || width === watchedWidth) return;
    watchedWidth = width;
    const now = width < SHEET_BELOW;
    if (now !== squeezed) { squeezed = now; onNarrow(); }
  };
  if (!fdMode && typeof ResizeObserver === 'function') {
    const watch = new ResizeObserver(followWidth);
    watch.observe(secNodes.chat);
    offs.push(() => watch.disconnect());
  }
  if (fdMode) {
    // Chat, Tasks and Make are pages of the front desk's one surface: one node holds it, the front desk shows the page asked for, and its own
    // panels carry the ids and labels the switch points at (botsFrontDesk.js, embedded).
    const fdNode = h('section', { id: 'bots-sec-fd', class: 'bots-sec bots-sec-chat bots-sec-fd', 'data-sec': 'chat' }, [chatHost]);
    for (const id of FD_TABS) secNodes[id] = fdNode;
  } else secNodes.chat.append(chatGrid);
  // No entrance on the wrapper: the chat inside it is measured by the call pill and the composer, and the cards in the other sections rise on their own.
  const secWrap = h('div', { class: 'bots-secwrap' }, [...new Set(SECTIONS_NOW.map(id => secNodes[id]))]);
  // Kip's page, away from the chat (Tasks, Make, Inbox, Routines, Access): a bar with the way back and the section's name.
  const sectionBar = h('div', { class: 'kc-sectionbar', hidden: true }, [
    h('button', { type: 'button', class: 'bots-btn kc-back rd-press', onclick: () => showSection('chat') }, [icon('arrow-left', { size: 16 }), h('span', { text: 'Back to chat' })]),
    h('h2', { class: 'kc-section-title' })]);
  // The right side: ONE panel (the shared shell, sidePanel.js) whose views are Details, Look and Today (kipPanel.js). Closed until opened.
  const todayHost = h('div', { class: 'kc-today' });
  const sidePanel = companionPage ? createSidePanel({ id: 'kc-panel', label: 'Details', title: 'Details', onClose: () => closePanel() }) : null;
  const panelHost = sidePanel?.root || h('aside', { hidden: true });
  const page = h('div', { class: 'bots-page' }, companionPage ? [kcHead, whoButton, sectionBar, secWrap] : [topbar, hero, secWrap]);
  const main = h('div', { class: 'bots-shell-main' }, [page]);
  const shell = h('div', { class: agent.builtin === 'front_desk' ? `bots-shell is-frontdesk${companionPage ? ' is-companion' : ''}` : 'bots-shell', 'data-agent-id': agent.id, 'data-bot-name': agent.name, 'data-section': 'chat' }, companionPage ? [main, panelHost] : [main]);
  withBotColor(shell, agent.color);
  container.replaceChildren(shell);
  if (companionPage) {
    // The window's tabs move into this header once it is on the page (windowTabStrip.js), and back to their own bar when the page goes.
    document.dispatchEvent(new Event('kairos:top-bar-lead'));
    offs.push(() => { barLead.querySelector(':scope > .wt-strip')?.remove(); document.dispatchEvent(new Event('kairos:top-bar-lead')); });
  }
  document.documentElement.dataset.botsAgent = agent.id;
  document.dispatchEvent(new CustomEvent('kairos:bots-selected', { detail: { agentId: agent.id } }));
  for (const id of SECTIONS_NOW) if (secNodes[id] !== secNodes.chat) secNodes[id].inert = true;
  secNodes.chat.classList.add('is-on');
  // Decide sheet mode now, before the first paint: the observer above only reports after layout, and by then a remembered-open threads list
  // would already be drawn over the chat and then fade away. The settling class keeps this first change from animating.
  if (!fdMode && typeof ResizeObserver === 'function') {
    chatGrid.classList.add('is-settling');
    followWidth();
    void chatGrid.offsetWidth;
    chatGrid.classList.remove('is-settling');
  }

  const mountSection = async id => {
    if (mounted[id] || disposed || FD_TABS.includes(id) && fdMode) return;
    if (id === 'inbox') {
      const { mountInbox } = await import('../botsPageInbox.js');
      if (disposed || mounted.inbox) return;
      mounted.inbox = mountInbox(secNodes.inbox, { agent: () => agent, threadIds, threadTitle: sid => threads.find(t => t.id === sid)?.title,
        onCount: n => { needsCount = n; paintBadge(); } });
    } else if (id === 'routines') {
      const { mountRoutines } = await import('../botsPageRoutines.js');
      if (disposed || mounted.routines) return;
      mounted.routines = mountRoutines(secNodes.routines, { agent: () => agent });
    } else if (id === 'access') {
      const { mountAccess } = await import('../botsPageAccess.js');
      if (disposed || mounted.access) return;
      mounted.access = mountAccess(secNodes.access, { agent: () => agent, threadId: () => currentId, onChanged: () => { document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: agent.id, source: 'access' } })); readApproval(); reread(); } });
    }
  };
  // Move to a section. The incoming one slides 40px in from the side you moved toward and fades; the outgoing one goes the other way.
  function showSection(next, move = null) {
    if (next === sectionNow || !secNodes[next]) { if (next !== sectionNow) sectionSwitch.select(sectionNow); return; }
    const dir = (move ? move.to >= move.from : SECTIONS_NOW.indexOf(next) >= SECTIONS_NOW.indexOf(sectionNow)) ? 1 : -1;
    const from = secNodes[sectionNow], to = secNodes[next];
    if (from !== to) {
      from.style.setProperty('--from', `${-dir * 40}px`); from.classList.remove('is-on'); from.inert = true;
      to.style.setProperty('--from', `${dir * 40}px`); to.classList.remove('is-on'); void to.offsetWidth; to.classList.add('is-on'); to.inert = false;
    }
    if (fdMode && FD_TABS.includes(next)) { fdTab = next; chat?.selectTab?.(next); }
    sectionNow = next; shell.dataset.section = next;
    if (companionPage) { sectionBar.hidden = next === 'chat'; sectionBar.querySelector('.kc-section-title').textContent = SECTION_LABELS[next] || ''; shell.classList.toggle('kc-away', next !== 'chat'); }
    sectionSwitch.select(next);
    mountSection(next);
    if (next === 'inbox') mounted.inbox?.redraw?.();
  }
  // The inbox is mounted from the start (its count is on the switch); Routines and Access open on first use.
  // The bot's own count includes questions and approvals waiting in its chats, so it can be higher than the inbox rows alone.
  function paintBadge() { sectionSwitch.setBadge('inbox', Math.max(needsCount, Number(agent.needs_you) || 0)); }
  mountSection('inbox').then(paintBadge);

  // -- State: the Kip pose, the status line, the thread title -----------------------------------------------------
  const paintState = () => {
    if (disposed) return;
    const ids = threadIds();
    const live = chatStream.listInFlight().some(entry => entry.status === 'processing' && ids.has(entry.sessionId));
    const status = botStatus(agent, [], live);
    const line = botStatusLine(agent, [], live);
    const next = stateForBot(agent, { status: line.state === 'off' ? 'off' : status, live });
    statusEl.replaceChildren(h('span', { class: `rd-pulse-dot${line.state === 'needs_you' ? ' is-needs' : line.state === 'working' ? ' is-working' : line.state === 'off' ? '' : ' is-online'}`, 'aria-hidden': 'true' }), h('span', { text: line.text }));
    statusEl.dataset.state = line.state;
    if (next !== kipState) {
      const before = kipState; kipState = next;
      if (fdMode) return;  // the front desk sets its own face (botsFrontDesk.js kipState)
      kip?.setState?.(next);
      if (before && BEATS[next]) kip?.beat?.(BEATS[next]);
      else if (before === 'thinking' && next === 'idle') kip?.beat?.('success');
    }
  };
  const paintTitle = () => {
    const activeThread = threads.find(item => item.id === currentId);
    const away = !!activeThread && !!mainId && activeThread.id !== mainId;
    threadEl.textContent = away ? `> ${activeThread.title || 'Untitled'}` : '';
    threadEl.hidden = !away;
    if (companionPage) { paintKipStatus(); return; }
    nameEl.setAttribute('aria-label', `${agent.name}${away ? `, ${threadEl.textContent.slice(2)}` : ''}`);
  };
  offs.push(chatStream.subscribeState(paintState));
  paintFace(); paintMeta(); paintState(); paintTitle();

  // The session list carries each conversation's thread record (core/session_manager_store.py), and an older
  // record has none: the main thread is the one marked so, which needs no label in the header.
  let convosKey = '';
  const paintConvos = () => {
    // The same conversations with the same one open look the same: asking again (a read that found nothing new, a choice that
    // the read after it confirms) leaves the list as it is.
    const key = JSON.stringify([threads.map(chat => [chat.id, chat.title, chat.updated_at]), currentId]);
    if (key === convosKey) return;
    convosKey = key;
    convoList.replaceChildren(...threads.map(chat => h('div', { class: `bots-convo-item${chat.id === currentId ? ' active' : ''}`, role: 'listitem', 'data-session': chat.id }, [
      h('button', { type: 'button', class: 'bots-convo-open rd-press rd-press-row', 'aria-current': String(chat.id === currentId), onclick: () => openThread(chat.id) }, [
        h('span', { class: 'bots-convo-title', text: chat.title || 'Untitled' }),
        h('span', { class: 'bots-convo-meta', text: chat.updated_at ? new Date(chat.updated_at * 1000).toLocaleDateString() : '' })]),
      h('button', { type: 'button', class: 'bots-icon-btn bots-convo-delete', 'aria-label': `Delete ${chat.title || 'conversation'}`, title: 'Delete conversation', onclick: () => deleteThread(chat) }, [icon('trash-2', { size: 15 })]),
    ])));
    if (!threads.length) convoList.append(h('div', { class: 'bots-convo-none', text: 'No conversations yet.' }));
    convoButton.querySelector('.bots-convos-count').textContent = threads.length ? String(threads.length) : '';
  };
  // `preselect`: the first read of a page opened on a bot picks the conversation to open before the list is drawn, so the list is
  // drawn once with it marked open (it was drawn, then drawn again when the choice was made).
  const readThreads = async ({ preselect = false } = {}) => {
    const list = await api(`/api/sessions?agent_id=${encodeURIComponent(agent.id)}`).catch(() => null);
    if (disposed || !Array.isArray(list)) return threads;
    threads = list;
    mainId = String(list.find(item => item.thread?.main)?.id || '');
    if (preselect) currentId = pickThread(options.sessionId || '') || currentId;
    paintConvos(); paintTitle();
    return threads;
  };

  // The model name and the approval level for the meta line.
  api('/api/models', { toast: false }).then(list => { if (!disposed && Array.isArray(list)) { models = list; paintMeta(); } }).catch(() => {});
  async function readApproval() {
    try {
      const view = await api(`/api/bots-approvals/${encodeURIComponent(agent.id)}`, { toast: false });
      if (disposed) return;
      approval = view?.bot_mode || ''; paintMeta();
    } catch { /* The meta line goes without it. */ }
  }
  readApproval();

  // A fresh read of the bot keeps its name, job and status current while the page is open.
  let agentKey = '';
  async function reread() {
    try {
      const next = (await api(`/api/agents/${encodeURIComponent(agent.id)}`))?.agent;
      if (disposed || !next) return;
      // A read that brings back what is already shown repaints nothing.
      const key = JSON.stringify(next);
      if (key === agentKey) return;
      agentKey = key;
      agent = { ...agent, ...next };
      chat?.update?.({ agent: next });
      shell.dataset.botName = agent.name;
      withBotColor(shell, agent.color);
      paintFace(); paintMeta(); paintState(); paintBadge();
    } catch { /* The next poll tries again. */ }
  }
  const timer = setInterval(() => { if (!document.hidden) { reread(); readApproval(); } }, POLL_MS);
  document.addEventListener('jarvis:agents-changed', reread);
  offs.push(() => { clearInterval(timer); document.removeEventListener('jarvis:agents-changed', reread); });

  // -- The panel's state ------------------------------------------------------------------------------------
  const paintPanel = state => {
    const open = !!state?.open && state.agentId === agent.id;
    shell.classList.toggle('has-panel', open);
    if (open && companionPage) closePanel({ restore: false });  // never two panels at once: the deep settings (from Access) take the right side
  };
  offs.push(onBotPanelChange(paintPanel)); paintPanel(botPanelState());
  // The bot's settings panel has its own address while it is open (/bots/<id>/settings/<section>), a refinement of the page's.
  if (!companionPage) offs.push(onBotPanelChange(state => {
    if (disposed) return;
    if (state?.open && state.agentId === agent.id) noteRoute('botsShell', { agentId: agent.id, panel: state.section || true }, { replace: true });
    else if (!state?.open && currentId) noteRoute('botsShell', { agentId: agent.id, sessionId: currentId }, { replace: true });
  }));

  // -- The conversation ----------------------------------------------------------------
  function closeChat() { chat?.dispose(); chat = null; setCall(); if (active?.owner === shell) active = null; }
  // Call is live only when the chat can start one; otherwise it says why on hover (a read-only chat, a call already running, the front desk's own page).
  function setCall() {
    const can = !!chat && typeof chat.openCall === 'function' && (typeof chat.canCall !== 'function' || chat.canCall());
    callButton.disabled = !can;
    const back = can && chat.returningToCall?.() ? ongoingCallName() : '';
    callButton.setAttribute('aria-label', back ? `Return to call with ${back}` : `Call ${agent.name}`);
    callButton.title = back ? `Return to call with ${back}` : can ? 'Call' : !chat ? 'Call is unavailable while the conversation loads' : 'A call cannot start here right now. Another call may be live, or this conversation is read only.';
  }
  async function openThread(id, { landOn = '' } = {}) {
    const mine = ++opening;
    if (sheet()) setConvos(false, { remember: false });
    closeChat();
    currentId = id; rememberThread(agent.id, id);
    // Its address (router.js): the first conversation a bot page opens on replaces the bot's own; a later one is a navigation.
    noteRoute(companionPage ? 'kip' : 'botsShell', companionPage ? { sessionId: id } : { agentId: agent.id, sessionId: id },
      { replace: mine === 1, title: shownName() });
    paintConvos(); paintTitle(); paintState();
    // The front desk (Phase 5) has its own page around the conversation: Chat, Tasks and Make tabs.
    const next = fdMode
      ? (await import('../botsFrontDesk.js')).mountFrontDesk(chatHost, { agent, sessionId: id, embedded: true, tab: fdTab, slots: { status: fdStatus },
        todayHost: companionPage ? todayHost : undefined,
        // The companion page: the Chats prompt bar, the brief as conversation, the top blur under the page's floating header, and the
        // quiet "see recent activity" line opening Details.
        ...(companionPage ? { companion: true, displayName: shownName, topBlur: { host: page, layerHost: kcHead }, onOpenActivity: () => openPanel('details', { section: 'activity' }) } : {}),
        kip: { setState: value => kip?.setState?.(value), beat: name => kip?.beat?.(name) }, onTasksBadge: n => { tasksCount = n; sectionSwitch.setBadge('tasks', n); }, onChatReady: () => setCall(),
        onThreadChanged: () => { readThreads(); } })
      : await mountBotsChat(chatHost, { agent, sessionId: id, initialMessage: landOn, onRetry: () => openThread(id),
        onThreadChanged: () => { readThreads(); }, mentions: () => visibleBots(knownBots).filter(bot => bot.id !== agent.id) });
    if (disposed || mine !== opening || !shell.isConnected) { next.dispose(); return; }
    chat = next;
    setCall();
    const none = () => {};
    active = { owner: shell, jumpToMessage: next.jumpToMessage || none, insert: next.insert || none, focus: next.focus || none, sessionId: () => id };
    paintState();
  }
  async function newThread({ first = false } = {}) {
    try {
      const created = await api(`/api/agents/${encodeURIComponent(agent.id)}/chat`, { method: 'POST', toast: false });
      await readThreads();
      await openThread(created.id);
      chat?.focus?.();
    } catch (problem) {
      // A bot with no conversation yet and no model to start one: say so in the page, not only in a toast.
      if (first && !threads.length) noChat(problem); else toast(problem.message, 'error');
    }
  }
  function noChat(problem) {
    closeChat();
    const choose = h('button', { type: 'button', class: 'bots-btn primary', text: 'Choose its model' });
    // Kip's model is chosen in its one panel (Details); every other bot's in its settings sheet.
    choose.addEventListener('click', () => (companionPage ? openPanel('details', { opener: choose, section: 'model' }) : openBotSettings(agent.id, { section: 'model', opener: choose })));
    const retry = h('button', { type: 'button', class: 'bots-btn', text: 'Try again' });
    retry.addEventListener('click', () => newThread({ first: true }));
    chatHost.replaceChildren(h('div', { class: 'bots-chat-blocked', role: 'status' }, [
      h('p', { class: 'bots-chat-blocked-title', text: `${agent.name} needs a model before it can chat.` }),
      h('p', { class: 'bots-chat-blocked-detail', text: /claude connection|model/i.test(problem?.message || '')
        ? 'Add a model connection in Settings, or choose a model for this bot.' : problem?.message || 'Its first conversation could not start.' }),
      h('div', { class: 'bots-chat-blocked-actions' }, [choose, retry])]));
  }
  async function deleteThread(item) {
    if (!await confirmDialog({ title: 'Delete this conversation?', message: `"${item.title || 'Untitled'}" moves to Recently deleted. You can restore it there for 30 days.`, confirmLabel: 'Delete conversation' })) return;
    try { await api(`/api/sessions/${encodeURIComponent(item.id)}`, { method: 'DELETE' }); }
    catch (problem) { toast(problem.message, 'error'); return; }
    await readThreads();
    if (item.id === currentId) { rememberThread(agent.id, null); await openThread(pickThread('')); }
  }
  // -- Kip's right side: one panel, three views (kipPanel.js): Details, Look, Today -----------------------------------------------------
  // Closed until the person opens it; whether Details was open is kept on this device. Close and Escape put focus back on the control
  // that opened it. A phone shows it as a full sheet (side-panel.css).
  const PANEL_KEY = 'kairos:kip-panel';
  const SETTINGS_VIEWS = new Set(['settings', 'instructions', 'memory']);
  const keepPanel = mode => { try { localStorage.setItem(PANEL_KEY, mode); } catch { /* Device storage is optional. */ } };
  const paintPanelMode = mode => {
    panelMode = mode; shell.dataset.kipPanel = mode;
    chat?.setTodayOpen?.(mode === 'today');
    const inSettings = SETTINGS_VIEWS.has(mode), inDetails = mode === 'details' || mode === 'picker' || mode === 'custom' || (mode === 'look' && panelFrom !== 'settings');
    detailsButton.setAttribute('aria-pressed', String(inDetails));
    detailsButton.setAttribute('aria-label', inDetails ? 'Hide details' : 'Details');
    settingsButton.setAttribute('aria-pressed', String(inSettings || (mode === 'look' && panelFrom === 'settings')));
    settingsButton.setAttribute('aria-label', inSettings || (mode === 'look' && panelFrom === 'settings') ? 'Hide Kip settings' : 'Kip settings');
  };
  function closePanel({ restore = true } = {}) {
    if (!panelMode) return;
    sidePanel.close(); paintPanelMode('');
    panelHandle?.dispose?.(); panelHandle = null;
    shell.classList.remove('has-kip-panel');
    if (restore) { (panelOpener?.isConnected ? panelOpener : detailsButton).focus?.(); keepPanel(''); }
  }
  async function openPanel(mode, { focus = true, opener = null, section = '' } = {}) {
    if (!companionPage || disposed) return;
    if (botPanelState()?.open) closeBotSettings({ restoreFocus: false });
    if (!panelMode) panelOpener = opener || (mode === 'today' ? moreButton : mode === 'settings' ? settingsButton : detailsButton);
    shell.classList.add('has-kip-panel');
    sidePanel.open();
    if (!panelHandle) {
      const module = await import('../kipPanel.js');
      if (disposed || !sidePanel.isOpen()) return;
      panelHandle ||= module.mountKipPanel(sidePanel, { agent: () => agent, record: kipRecord, refresh: refreshCompanion, todayHost,
        onCall: () => chat?.openCall?.(), canCall: () => !callButton.disabled, navigate: go,
        onView: view => { if (view !== 'look') panelFrom = SETTINGS_VIEWS.has(view) ? 'settings' : 'details'; paintPanelMode(view); if (view !== 'look') keepPanel(view === 'details' ? 'details' : ''); } });
    }
    panelHandle.show(mode, { focus, section });
  }
  // The gear and Details are two doors into one panel: each closes it when its own side is showing, and switches the panel when the other is.
  const sideOf = mode => (SETTINGS_VIEWS.has(mode) || (mode === 'look' && panelFrom === 'settings') ? 'settings' : mode === 'details' || mode === 'look' || mode === 'picker' || mode === 'custom' ? 'details' : mode);
  const togglePanel = (mode, opener) => (sideOf(panelMode) === sideOf(mode) ? closePanel() : openPanel(mode, { opener }));
  if (companionPage) {
    detailsButton.addEventListener('click', () => togglePanel('details', detailsButton));
    settingsButton.addEventListener('click', () => togglePanel('settings', settingsButton));
    offs.push(() => { closePanel({ restore: false }); sidePanel.dispose(); });
    // A setup card in the conversation asks for the look picker (kipLooks.js); the same panel, the same Save.
    const openLook = () => openPanel('picker', { opener: detailsButton });
    document.addEventListener('kairos:kip-open-look', openLook);
    offs.push(() => document.removeEventListener('kairos:kip-open-look', openLook));
    offs.push(onCompanion(() => { paintMeta(); paintKipStatus(); chat?.chat?.()?.repaint?.(); }));
    const tick = setInterval(paintKipStatus, 60000);
    offs.push(() => clearInterval(tick));
    let remembered = ''; try { remembered = localStorage.getItem(PANEL_KEY) || ''; } catch { /* Device storage is optional. */ }
    if (remembered === 'details' && !phone()) queueMicrotask(() => openPanel('details', { focus: false }));
  }
  newConvo.addEventListener('click', () => newThread());
  callButton.addEventListener('click', () => chat?.openCall?.());
  // Kip's More menu is its own (2026-12-04): its other pages, Today, and what the conversation's tool row used to hold. Nothing here
  // opens the old bot settings sheet, and there is no Team, Make chief or Job: Kip is not a member of a team.
  const kipMenu = () => {
    const talk = chat?.chat?.();
    const workbench = () => import('../botsWorkbenchHost.js').then(m => m.openWorkbench(agent.id, { threadId: currentId, tab: 'computer', opener: moreButton }))
      .catch(problem => toast(problem.message || 'The workbench could not open.', 'error'));
    openMenu(moreButton, [
      { label: tasksCount ? `Tasks (${tasksCount})` : 'Tasks', iconName: 'check', onSelect: () => showSection('tasks') },
      { label: 'Make', iconName: 'pencil', onSelect: () => showSection('make') },
      { label: 'Today', iconName: 'calendar-clock', onSelect: () => setTimeout(() => togglePanel('today', moreButton), 0) },
      { label: 'Inbox', iconName: 'messages-square', onSelect: () => showSection('inbox') },
      { label: 'Routines', iconName: 'clock', onSelect: () => showSection('routines') },
      { label: 'Access', iconName: 'shield', onSelect: () => showSection('access') },
      { separator: true },
      { label: 'Find in conversation', iconName: 'search', disabled: !talk?.find || sectionNow !== 'chat', onSelect: () => talk.find() },
      { label: 'Compact now', iconName: 'archive', disabled: !talk?.compact, onSelect: () => talk.compact() },
      { label: 'Export as Markdown', iconName: 'download', disabled: !talk?.exportConversation, onSelect: () => talk.exportConversation('markdown').catch(problem => toast(problem.message, 'error')) },
      { separator: true },
      { label: 'Its computer', iconName: 'monitor', onSelect: workbench },
    ], { align: 'end' });
  };
  moreButton.addEventListener('click', async () => {
    if (companionPage) { kipMenu(); return; }
    try {
      const { openBotMenu } = await import('../botsPanel.js');
      await openBotMenu(moreButton, agent, { onChanged: () => document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'panel' } })), onClose: () => go('botsHome'),
        lead: [
          // Later than the menu's own close, which puts focus back on the button: the panel keeps the focus it takes.
          { label: 'All settings', iconName: 'settings', onSelect: () => setTimeout(() => openBotSettings(agent.id, { opener: moreButton }), 0) },
          { label: 'Its computer', iconName: 'monitor', onSelect: () => import('../botsWorkbenchHost.js').then(m => m.openWorkbench(agent.id, { threadId: currentId, tab: 'computer', opener: moreButton }))
            .catch(problem => toast(problem.message || 'The workbench could not open.', 'error')) },
          { separator: true }] });
    } catch (problem) { toast(problem?.message || 'The menu could not open.', 'error'); }
  });
  // Which conversation opens: the one asked for; else one with something in it: the one left open last time, the main
  // one, then the bot's most recent work; an empty one only when none has messages. A bot's main "Chat with ..." is
  // often empty while its routines and hand-offs fill other threads, and opening it showed a blank page (David,
  // 2026-11-17: Editor, Script Writer, Evaluator, Publisher, Executor and Ada).
  const pickThread = wanted => {
    const known = id => id && threads.some(item => item.id === id);
    const filled = id => known(id) && Number(threads.find(item => item.id === id).message_count) > 0;
    const newestFilled = [...threads].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0)).find(item => Number(item.message_count) > 0)?.id;
    if (known(wanted)) return wanted;
    return [lastThread(agent.id), mainId, newestFilled].find(filled) || [mainId, threads[0]?.id].find(known) || '';
  };
  let knownBots = [];
  api('/api/agents').then(list => { knownBots = Array.isArray(list) ? list : []; }).catch(() => {});
  // Registered now, not at the end: leaving during the first read (a quick second click on the rail) must still dispose the Inbox poll, the
  // listeners and the timers.
  function cleanup() {
    if (disposed) return;
    disposed = true;
    for (const off of offs) off();
    for (const piece of Object.values(mounted)) piece?.dispose?.();
    closeBotSettings({ restoreFocus: false });
    opening++; closeChat();
    if (document.documentElement.dataset.botsAgent === agent.id) delete document.documentElement.dataset.botsAgent;
    document.dispatchEvent(new CustomEvent('kairos:bots-selected', { detail: { agentId: '' } }));
  }
  options.registerCleanup?.(cleanup);
  await readThreads({ preselect: true });
  if (disposed || !shell.isConnected) { cleanup(); return undefined; }
  // The face arrives from the card or row that was pressed (botsFaceZoom.js); with reduced motion it fades in.
  requestAnimationFrame(() => { if (!disposed && shell.isConnected) playFaceZoom(agent.id, faceBox); });
  const first = pickThread(options.sessionId || '');
  if (first) await openThread(first, { landOn: options.messageId || '' });
  else await newThread({ first: true });
  if (disposed) return undefined;

  // A link that asks for Kip's panel opens Kip's own (Details, or Today); any other section name still opens the deep settings.
  if (options.panel && companionPage && (options.panel === true || ['details', 'look', 'today', 'identity'].includes(options.panel))) {
    openPanel(options.panel === 'today' ? 'today' : options.panel === 'look' || options.panel === 'identity' ? 'picker' : 'details');
  } else if (options.panel) {
    openBotSettings(agent.id, { section: typeof options.panel === 'string' ? options.panel : '', page: options.panelPage || '', card: options.panelCard || '', opener: moreButton });
  }

  return cleanup;
}
