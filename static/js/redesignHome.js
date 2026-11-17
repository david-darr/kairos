import { el } from "./api.js";
import { agentAvatar } from "./agentAvatar.js";
import { createMascot } from "./mascot.js";
import { openKipMenu, showKip } from "./kipPicker.js";
import { getAppearance } from "./appearance.js";
import { KIP_STYLE_NAMES } from "./kipStyle.js";
import { ICONS } from "./icons.js";
import { subscribeActivity } from "./redesignShell.js";
import { isSnoozed, snooze, snoozedIds, forget, needId } from "./needsSnooze.js";
import { dotMatrix, pill, usageCard } from "./kairosParts.js";
import * as chatStream from "./chatStream.js";
import { modelGroups, toneOf, pctText, usedCopy } from "./quotaReadings.js";
import { openNotifications } from './mobileActions.js';
import { getLayout, saveLayout, homeLayout, knownHomeCards, HOME_SECTIONS } from "./layout.js";

const navigate = (tab, options = {}) => document.dispatchEvent(new CustomEvent("jarvis:navigate", { detail: { tab, ...options } }));
const isTab = (id) => id.startsWith("tab:");

// Customize-sheet wording per built-in card.
const META = {
  needs: { label: "Needs you", sub: "Replies, approvals and failures" },
  botfeed: { label: "Bots activity", sub: "The latest bot results" },
  working: { label: "Working now", sub: "Live chats and agent runs" },
  chats: { label: "Conversations", sub: "Your latest chats" },
  schedule: { label: "Coming up", sub: "Events from the next seven days" },
  models: { label: "Model usage", sub: "Providers, usage limits and tokens" },
  system: { label: "Systems", sub: "Vault, scheduler, Discord, computer use" },
  stats: { label: "At a glance", sub: "Counts for chats, notes, automations" },
  projects: { label: "Projects", sub: "Project shelf with document counts" },
  agents: { label: "Bots", sub: "Who is working and who needs you" },
  activity: { label: "Activity", sub: "Recent events" },
  store: { label: "Tool Store", sub: "Installed items and updates" },
};

// 2026-11-17: Home is a main column and a side column (320-380px); This week sits in the side column after Coming up.
// From 1500px of Home's own width both columns flow as one board of three equal columns (redesign-home.css), so no
// column ends short beside a tall one. Each built-in card has a fixed list (main or side); Customize shows, hides and
// reorders them within their list. Tab cards join the main list; Systems is the slim strip at the very bottom. When
// nobody has arranged the side list it follows the mock (Coming up, Working now, then the rest).
const SIDE_CARDS = ['schedule', 'working', 'models', 'agents', 'store'];

// Phone order (the phone is one column); desktop uses the two columns above.
const DEFAULT_ORDER = ["needs", "botfeed", "working", "models", "chats", "schedule", "system", "stats", "projects", "agents", "activity", "store"];
const DEFAULT_SHOWN = 7;
const NEEDS_SHOWN = 3;
const AUTO_KEY = "kairos:redesign-home-auto";
const readAuto = () => { try { return localStorage.getItem(AUTO_KEY); } catch { return null; } };
const writeAuto = (value) => { try { value ? localStorage.setItem(AUTO_KEY, value) : localStorage.removeItem(AUTO_KEY); } catch { /* optional */ } };

// The built-in part of an arrangement, comparable as a string.
const snapshot = layout => JSON.stringify({ order: layout.home, hidden: [...layout.hiddenHome].sort() });
// The same, without Bots activity (added 2026-11-17): an arrangement remembered before it existed is still automatic.
const withoutFeed = layout => ({ home: layout.home.filter(id => id !== "botfeed"), hiddenHome: layout.hiddenHome.filter(id => id !== "botfeed") });
const legacySnapshot = layout => JSON.stringify({
  order: layout.home.filter(id => !isTab(id) && !["needs", "working"].includes(id)),
  hidden: layout.hiddenHome.filter(id => !isTab(id) && !["needs", "working"].includes(id)).sort(),
});

// True when nobody has arranged Home: built-ins in today's default order,
// none hidden (the redesign-only "needs" aside), and no tab card turned on.
function untouched(layout) {
  const order = layout.home.filter((id) => !isTab(id));
  if (order.join() !== HOME_SECTIONS.map(s => s.id).join()) return false;
  if (layout.hiddenHome.some((id) => !isTab(id) && !["needs", "working"].includes(id))) return false;
  return layout.home.filter(isTab).every((id) => layout.hiddenHome.includes(id));
}

// Write the redesign's default arrangement through layout.js's own API.
function applyDefault({ remember = false } = {}) {
  const layout = getLayout();
  const tabs = layout.home.filter(isTab);
  saveLayout({ ...layout, home: [...DEFAULT_ORDER, ...tabs], hiddenHome: [...DEFAULT_ORDER.slice(DEFAULT_SHOWN), ...tabs] });
  writeAuto(remember ? snapshot(getLayout()) : null);
}

// A person who never arranged Home gets the redesign's default. Someone with
// their own saved arrangement keeps it.
function ensureArrangement() {
  const layout = getLayout(), remembered = readAuto();
  // Old auto markers omitted tab cards, so they cannot prove that a mixed
  // arrangement is still automatic. Preserve those saved placements.
  const automatic = remembered && (snapshot(layout) === remembered || snapshot(withoutFeed(layout)) === remembered ||
    (!layout.home.some(isTab) && legacySnapshot(layout) === remembered));
  if (untouched(layout) || automatic) applyDefault({ remember: true });
}

// Which column a card lives in, and the order that column shows. The saved order is one list (layout.js);
// each column shows its own cards in that list's order. The one exception is an arrangement nobody has
// changed (the automatic default): its side column shows the mock's order (Coming up first). The sheet
// materialises that order into the saved list before any change, so what it lists is what Home shows.
const columnOf = id => id === 'system' ? 'system' : SIDE_CARDS.includes(id) ? 'side' : 'main';
const clock = date => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// "5m", "3h", "2d": how long ago a bot result came in.
const agoShort = at => { const m = Math.max(0, Math.floor((Date.now() / 1000 - Number(at || 0)) / 60)); return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd'; };
const isAuto = layout => !!readAuto() && snapshot(layout) === readAuto();
function columnOrder(layout, column) {
  const ids = layout.home.filter(id => columnOf(id) === column);
  return column === 'side' && isAuto(layout) ? SIDE_CARDS.filter(id => ids.includes(id)) : ids;
}
// Put `next` (a reordering of `peers`) back into the saved list, in the slots the peers already hold.
function reorder(layout, peers, next) {
  const slots = peers.map(id => layout.home.indexOf(id)).sort((a, b) => a - b);
  next.forEach((id, i) => { layout.home[slots[i]] = id; });
}

// "Needs you" cards the person set aside with Not now stay off Home (and off the sidebar's updates pill) until
// the item changes or leaves Needs you; the Bots Inbox still shows them. They survive a reload (needsSnooze.js,
// per account). Not now changes no server state. It is forgotten as soon as the item leaves Needs you, so a
// new request from the same chat always shows.
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const eventDate = value => new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00' : value);
// A quota ring: a 16px circle drawn once per chip (its colours come from CSS, by tone).
const ringSvg = fraction => `<svg class="hm-ring" viewBox="0 0 20 20" aria-hidden="true"><circle class="hm-ring-track" cx="10" cy="10" r="7.5"/><circle class="hm-ring-fill" cx="10" cy="10" r="7.5" stroke-dasharray="${(Math.min(1, Math.max(0, fraction)) * 47.1).toFixed(1)} 47.1" transform="rotate(-90 10 10)"/></svg>`;

// This week and the stat tiles are fixed; the hero card is gone from Home (2026-11-17). Live sections use the saved Customize arrangement.
export function mountRedesignHome({ container, content, hero, grid, parts, data, rearrange, launchSurface = false }) {
  let disposed = false, active = false, sheet = null, customizeButton = null, stopPhoneKip = null, stopChats = null;
  let activity = { need: [], work: [] };
  const phone = matchMedia('(max-width: 768px)');
  const heroAnchor = document.createComment('Home hero');
  hero.before(heroAnchor);
  const heroMascot = hero.querySelector('kairos-mascot');
  const banner = hero.querySelector('.dashboard-core');
  const bannerAnchor = document.createComment('Home banner');
  banner?.before(bannerAnchor);
  const hiddenChrome = ['.dashboard-header', '.dashboard-next'].map(selector => hero.querySelector(selector)).filter(Boolean);
  // The page header: the greeting is the title; Customize and a gold New chat on the right (the mock's Home).
  const heading = el('header', { class: 'hm-heading' });
  // Keep the painter connected while the first week request is pending;
  // backgroundEffects disposes owners removed from the document.
  const bannerParking = el('div', { hidden: true });
  const hour = new Date().getHours();
  heading.append(el('h1', { class: 'hm-title', text: `Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}` }));
  const newChat = el('button', { type: 'button', class: 'rd-pill rd-pill-primary hm-new-chat', onclick: () => navigate('chat') });
  newChat.innerHTML = `<span class="hm-new-chat-icon" aria-hidden="true">${ICONS.plus}</span><span>New chat</span>`;
  const controls = el('div', { class: 'hm-heading-actions' }, [newChat]);
  const notificationsButton = el('button', { type: 'button', class: 'hm-phone-notifications', 'aria-label': 'Notifications', onclick: () => openNotifications(notificationsButton) });
  notificationsButton.innerHTML = ICONS.bell;
  const settingsButton = el('button', { type: 'button', class: 'hm-phone-settings', 'aria-label': 'Settings', onclick: () => navigate('settings') });
  settingsButton.innerHTML = ICONS.settings;
  controls.append(settingsButton, notificationsButton);
  heading.append(controls, bannerParking);
  // The usage chips and the bot faces share one row under the title (chips first, then the faces); both draw only
  // from real data and hide without it.
  const chips = el('div', { class: 'hm-chips', hidden: true });
  const botrow = el('nav', { class: 'hm-botrow', 'aria-label': 'Bots', hidden: true });
  const chiprow = el('div', { class: 'hm-chiprow', hidden: true }, [chips, botrow]);
  const syncChiprow = () => { chiprow.hidden = chips.hidden && botrow.hidden; };
  // The stat tiles: one row under the chips, drawn only from data the app has (drawTiles).
  const tiles = el('div', { class: 'hm-tiles', role: 'group', 'aria-label': 'At a glance', hidden: true });
  const colMain = el('div', { class: 'hm-col hm-col-main' });
  const colSide = el('div', { class: 'hm-col hm-col-side' });
  const week = el('section', { class: 'dashboard-section hm-week', 'aria-label': 'This week' });
  const makeSection = (title, id, link, go) => {
    const body = el('div', { class: 'dashboard-section-body' });
    const panel = el('section', { class: 'dashboard-section', 'data-home-section': id }, [
      el('div', { class: 'dashboard-section-header' }, [el('h2', { text: title }),
        el('button', { type: 'button', class: 'btn quiet', text: link, onclick: go })]), body,
    ]);
    return { panel, body };
  };
  // Needs you is one card with a compact row per thing that waits (hm-needrow); its header links to everything in Bots.
  const needs = makeSection('Needs you', 'needs', 'See all', () => navigate('botsHome'));
  const working = makeSection('Working now', 'working', 'All tasks', () => navigate('tasks'));
  const models = makeSection('Model usage', 'models', 'Models', () => navigate('settings', { section: 'added-models' }));
  const botfeed = makeSection('Bots activity', 'botfeed', 'Bots', () => navigate('botsHome'));
  let glance = null;
  const cardFor = id => {
    if (id === 'needs') return needs.panel;
    if (id === 'working') return working.panel;
    if (id === 'models') return models.panel;
    if (id === 'botfeed') return botfeed.panel;
    if (id === 'stats') {
      if (!glance) glance = makeSection('At a glance', 'stats', '', () => {});
      glance.body.append(parts.stats); return glance.panel;
    }
    return parts[id];
  };
  const visibleNeeds = () => activity.need.filter(item => !isSnoozed(item));

  // The entrance, on arrival only (the mock's .arrive: 45ms steps, 14px rise, the sheet spring, capped at 12):
  // a card gets it the first time its id is shown, then drops the class so moving it later cannot replay it.
  // Remembered by id (data-home-section, or a fixed name), not by node: a refresh builds new tab-card nodes.
  const arrived = new Set();
  function arrive(node, index, name = node?.dataset?.homeSection) {
    if (!node || !name || arrived.has(name)) return;
    arrived.add(name);
    node.classList.add('rd-arrive'); node.style.setProperty('--i', String(index));
    const settle = () => node.classList.remove('rd-arrive');
    // animationend bubbles: only the node's own rise (or its reduced-motion fade) ends the entrance.
    node.addEventListener('animationend', e => { if (e.target === node && (e.animationName === 'rd-rise' || e.animationName === 'rd-opacity')) settle(); });
    setTimeout(settle, 1400);
  }
  // A card folds away on the snappy spring (its height, fade and margins), then `after` runs.
  const foldTimers = new Set(), seenNeeds = new Set();
  function fold(node, after) {
    if (reducedMotion()) { after(); return; }
    node.style.height = node.offsetHeight + 'px';
    void node.offsetHeight;
    node.classList.add('is-folding'); node.style.height = '0px';
    const timer = setTimeout(() => { foldTimers.delete(timer); after(); }, 420);
    foldTimers.add(timer);
  }
  function needCard(item) {
    const agent = item.agent || data().agents?.find(a => a.id === item.agentId);
    const who = agent?.name || ({ chat: 'Chat', alert: 'Kairos', review: 'Trigger' })[item.kind] || 'Kairos';
    // 2026-11-17: one compact row in the Needs you card: who (the card's header already says Needs you), title and one-line detail on the left; a quiet
    // Not now and the gold action on the right. Answer and Review open the same place they always did; nothing
    // is answered or approved from Home.
    const open = item.action === 'Reply' ? 'Answer' : item.action;
    const card = el('div', { class: 'hm-live-row hm-needrow' });
    // Once: a second Enter or click during the fold does nothing (Mark done would file the item twice).
    // Focus then moves to the next row's action, else the previous one's, else the page title.
    let settling = false;
    const buttons = [], notNow = pill({ text: 'Not now', kind: 'soft', onClick: () => settle(() => snooze(item)) });
    const action = pill({ text: open, kind: 'primary', onClick: item.go });
    buttons.push(notNow);
    const settle = after => {
      if (settling) return;
      settling = true;
      for (const b of buttons) b.setAttribute('aria-disabled', 'true');
      fold(card, () => {
        const cards = [...needs.body.children], i = cards.indexOf(card);
        const target = cards[i + 1] || cards[i - 1];
        after(); drawActivity(); rearrange();
        // Still listed (the item did not leave, e.g. a filing that failed): unfold it and allow another try.
        if (card.parentElement === needs.body) { card.classList.remove('is-folding'); card.style.height = ''; for (const b of buttons) b.removeAttribute('aria-disabled'); settling = false; }
        (target?.querySelector('.hm-need-actions button') || (heading.querySelector('h1').tabIndex = -1, heading.querySelector('h1'))).focus();
      });
    };
    const label = el('div', { class: 'rd-needs-label' }, [el('span', { class: 'rd-pulse-dot is-needs', 'aria-hidden': 'true' }), el('span', { text: who })]);
    // The title opens the item for the mouse; the keyboard reaches it through the action button, so it is no extra stop.
    const copy = el('button', { type: 'button', class: 'hm-live-copy', tabindex: '-1', onclick: item.go }, [
      el('span', { class: 'hm-live-title', text: item.title }), el('span', { class: 'hm-live-detail', text: item.detail }),
    ]);
    // Tab order: the action, then Not now, then Mark done; the row is drawn reversed so Not now sits left of the action.
    const actions = [action, notNow];
    if (item.done) {
      const doneButton = el('button', { type: 'button', class: 'hm-need-done', text: 'Mark done', 'aria-label': `Mark done: ${item.title}`, onclick: () => settle(() => item.done()) });
      buttons.push(doneButton); actions.push(doneButton);
    }
    card.append(el('div', { class: 'hm-need-copy' }, [label, copy]), el('div', { class: 'hm-need-actions' }, actions));
    return card;
  }
  // Working now: one block per running chat or bot: a pulsing dot, who it is, what it is doing.
  function workRow(item) {
    const agent = item.agent || data().agents?.find(a => a.id === item.agentId);
    const who = agent?.name || (item.kind === 'chat' ? 'Chat' : 'Kairos');
    const bot = item.kind === 'agent';
    return el('button', { type: 'button', class: 'hm-live-row hm-workrow rd-press rd-press-row', onclick: item.go }, [
      el('span', { class: 'hm-work-lab' }, [el('span', { class: 'rd-pulse-dot is-working', 'aria-hidden': 'true' }), el('span', { text: who })]),
      el('span', { class: 'hm-live-title', text: bot ? item.detail : item.title }),
      ...(bot ? [] : [el('span', { class: 'hm-live-detail', text: item.detail })]),
    ]);
  }
  // Rows are kept between updates: a row whose content is unchanged stays the same node, so nothing
  // replays; a row that is new since the card was first drawn arrives (.rd-arrive, staggered), then
  // drops the class so moving it later cannot replay the entrance. The first draw never animates,
  // the card's own entrance covers it.
  const liveRows = { need: new Map(), work: new Map() };
  const liveDrawn = { need: false, work: false };
  function syncLive(kind, body, items, needsYou) {
    const previous = liveRows[kind], next = new Map();
    let arrivals = 0;
    const nodes = items.map(item => {
      const agent = item.agent || data().agents?.find(a => a.id === item.agentId) || null;
      // Everything the row draws: its text and action, and who it is about.
      const signature = JSON.stringify([item.title, item.detail, item.action, !!item.done, item.kind, item.agentId || item.agent?.id || '', needsYou, agent?.name || '']);
      const base = item.key ?? item.id ?? `${item.agentId || ''}|${item.title}`;
      let key = String(base), n = 1;
      while (next.has(key)) key = `${base}#${n++}`;
      const kept = previous.get(key);
      if (kept && kept.signature === signature) { next.set(key, kept); return kept.node; }
      const node = needsYou ? needCard(item) : workRow(item);
      if (liveDrawn[kind] && !kept) {
        node.classList.add('rd-arrive'); node.style.setProperty('--i', String(arrivals++));
        const settle = () => node.classList.remove('rd-arrive');
        node.addEventListener('animationend', e => { if (e.target === node && (e.animationName === 'rd-rise' || e.animationName === 'rd-opacity')) settle(); });
        setTimeout(settle, 1200);
      }
      next.set(key, { signature, node });
      return node;
    });
    liveRows[kind] = next; liveDrawn[kind] = true;
    if (body.children.length !== nodes.length || nodes.some((node, i) => body.children[i] !== node)) body.replaceChildren(...nodes);
  }
  function drawGreeting() {
    const name = data().auth?.username;
    const greeting = `Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}`;
    heading.querySelector('h1').textContent = greeting + (name && name !== 'local' ? ', ' + name : '');
  }
  function drawActivity() {
    // A set-aside is forgotten once its item, seen here, has left Needs you (answered, filed, resolved), so a
    // new request under the same key shows. (Items not yet seen in this visit are kept: data may still be loading.)
    const ids = new Set(activity.need.map(needId));
    for (const id of ids) seenNeeds.add(id);
    for (const id of snoozedIds()) if (seenNeeds.has(id) && !ids.has(id)) { forget(id); seenNeeds.delete(id); }
    syncLive('need', needs.body, visibleNeeds().slice(0, NEEDS_SHOWN), true);
    syncLive('work', working.body, activity.work, false);
    drawTiles();
  }

  // -- Usage chips: real quota readings and items due today from installed tabs (the next event is a stat tile) -----
  function chip(children, { title, label, go }) {
    return el('button', { type: 'button', class: 'hm-chip rd-press', ...(title ? { title } : {}), ...(label ? { 'aria-label': label } : {}), onclick: go }, children);
  }
  function drawChips() {
    const nodes = [];
    // One chip per subscription with a reading: its window closest to the limit, as a ring and a percent.
    for (const group of modelGroups(data().quotas?.models || [])) {
      const windows = group.snap?.windows || [];
      if (group.status === 'needs_sign_in' || !windows.length) continue;
      const head = windows.reduce((a, b) => (b.used > a.used ? b : a));
      const percent = pctText(head.used);
      const ring = el('span', { class: 'hm-chip-ring tone-' + toneOf(head.used) });
      ring.innerHTML = ringSvg(head.used);
      nodes.push(chip([ring, el('span', { text: group.name }), el('span', { class: 'hm-chip-faint', text: `${percent}%` })], {
        title: windows.map(usedCopy).join('\n'), label: `${group.name} usage, ${percent}% used`,
        go: () => navigate('settings', { section: 'added-models' }),
      }));
    }
    // Items due today from any installed tab whose Home stat card carries a due_today count (core/home_cards.py;
    // the CRM is one). Base code names no tab (scripts/test_tab_boundaries.py): the chip uses the card's own
    // tab name, icon and slug. One chip per tab.
    const dueCards = (Array.isArray(data().tabCards?.cards) ? data().tabCards.cards : [])
      .filter(card => card.kind === 'stat' && Number.isFinite(card.due_today) && card.due_today > 0 && card.slug);
    for (const card of new Map(dueCards.map(card => [card.slug, card])).values()) {
      const icon = el('span', { class: 'hm-chip-icon', 'aria-hidden': 'true' }); icon.innerHTML = card.tab_icon || ICONS.tasks;
      nodes.push(chip([icon, el('span', { class: 'hm-chip-text', text: `${card.due_today} due today · ${card.tab_name || card.title || card.slug}` })], { go: () => navigate(card.slug) }));
    }
    chips.replaceChildren(...nodes);
    chips.hidden = !nodes.length; syncChiprow();
  }

  // -- Stat tiles: a big number and a short label each, only where the data exists. Each tile opens its tab. ----------
  // Sources: Needs you (the same list the card shows), bots (the roster: working now, runs today), the Home glance read
  // (services/home_glance.py: notes due, mail the daily triage flagged, notes and documents added this week) and the next
  // calendar event. A source that did not answer draws no tile.
  let tileSignature = '';
  const nextEvent = () => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    return (Array.isArray(data().events) ? data().events : []).filter(e => !e.completed && eventDate(e.end || e.start) >= (e.all_day ? start : new Date()))
      .sort((a, b) => eventDate(a.start) - eventDate(b.start))[0] || null;
  };
  // How far away the next event is: "Now", "35m", "2h 10m", "Today" (all day) or the weekday.
  function countdown(event) {
    const date = eventDate(event.start), now = new Date();
    if (event.all_day) return date.toDateString() === now.toDateString() ? 'Today' : date.toLocaleDateString([], { weekday: 'short' });
    const minutes = Math.ceil((date - now) / 60000);
    if (minutes <= 0) return 'Now';
    if (minutes < 60) return minutes + 'm';
    if (minutes < 360) return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '');
    return date.toDateString() === now.toDateString() ? clock(date) : date.toLocaleDateString([], { weekday: 'short' });
  }
  function drawTiles() {
    if (!active || disposed) return;
    const glance = data().glance, agents = Array.isArray(data().agents) ? data().agents.filter(a => a && !a.hidden) : null;
    const list = [];
    const waiting = visibleNeeds().length;
    list.push({ id: 'needs', value: waiting, label: 'Needs you', tone: waiting ? 'gold' : '', go: () => navigate('botsHome') });
    if (agents) {
      const working = agents.filter(a => a.status === 'working').length, runs = agents.reduce((n, a) => n + (Number.isFinite(a.runs_today) ? a.runs_today : 0), 0);
      list.push({ id: 'working', value: working, label: 'Bots working', sub: `${runs} run${runs === 1 ? '' : 's'} today`, tone: working ? 'work' : '', go: () => navigate('botsHome') });
    }
    if (Number.isFinite(glance?.due_today)) {
      const late = Number.isFinite(glance.overdue) ? glance.overdue : 0;
      list.push({ id: 'due', value: glance.due_today, label: 'Due today', sub: late ? `${late} overdue` : '', tone: late ? 'warn' : '', go: () => navigate('notes') });
    }
    const event = nextEvent();
    if (event) list.push({ id: 'event', value: countdown(event), label: 'Next event', sub: event.title, go: () => navigate('calendar') });
    if (Number.isFinite(glance?.mail_flagged)) list.push({ id: 'mail', value: glance.mail_flagged, label: 'Mail flagged', go: () => navigate('email') });
    if (Number.isFinite(glance?.notes_week) && Number.isFinite(glance?.docs_week)) {
      list.push({ id: 'added', value: glance.notes_week + glance.docs_week, label: 'New this week', sub: `${glance.notes_week} notes, ${glance.docs_week} docs`, go: () => navigate('notes') });
    }
    const signature = JSON.stringify(list.map(t => [t.id, t.value, t.label, t.sub, t.tone]));
    if (signature === tileSignature) return;
    tileSignature = signature;
    tiles.hidden = !list.length;
    tiles.replaceChildren(...list.map(t => el('button', { type: 'button', class: 'hm-tile rd-press' + (t.tone ? ' tone-' + t.tone : ''), 'data-tile': t.id,
      'aria-label': `${t.value} ${t.label.toLowerCase()}${t.sub ? ', ' + t.sub : ''}`, title: t.sub || t.label, onclick: t.go }, [
      el('span', { class: 'hm-tile-num', text: String(t.value) }), el('span', { class: 'hm-tile-label', text: t.label }),
      ...(t.sub ? [el('span', { class: 'hm-tile-sub', text: t.sub })] : []),
    ])));
  }

  // -- Bots activity: the last few bot results (reports and finished work), newest first, each linking to its report ---
  // Rows come from the Bots inbox read (/api/bot-attention/inbox), so a filed report still shows here.
  let feedSignature = '';
  function drawBotFeed() {
    const rows = (Array.isArray(data().botFeed?.rows) ? data().botFeed.rows : []).filter(r => ['report', 'review'].includes(r.kind) && r.sender?.id)
      .sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 4);
    const agents = Array.isArray(data().agents) ? data().agents : [];
    const signature = JSON.stringify(rows.map(r => [r.id, r.subject, r.at, r.read, r.status, r.sender.name, agents.find(a => a.id === r.sender.id)?.avatar_spec || '']));
    if (signature === feedSignature) return;
    feedSignature = signature;
    botfeed.body.replaceChildren(...rows.map(row => {
      const agent = agents.find(a => a.id === row.sender.id) || { id: row.sender.id, name: row.sender.name };
      const unread = row.status === 'open' && !row.read && !row.done;
      return el('button', { type: 'button', class: 'hm-feedrow rd-press rd-press-row', 'data-agent-id': row.sender.id, 'data-source-id': row.id,
        'aria-label': `${row.sender.name}: ${row.subject}${unread ? ', new' : ''}`, title: `${row.sender.name} · ${row.subject}`,
        onclick: () => navigate('botsShell', { agentId: row.sender.id, attention: 'inbox', sourceId: row.id }) }, [
        el('span', { class: 'hm-feed-face' }, [agentAvatar(agent, 30, 'idle')]),
        el('span', { class: 'hm-feed-text' }, [el('span', { class: 'hm-feed-title', text: row.subject }), el('span', { class: 'hm-feed-who', text: row.sender.name })]),
        el('span', { class: 'hm-feed-time', text: agoShort(row.at) }),
        ...(unread ? [el('span', { class: 'rd-pulse-dot is-needs hm-feed-dot', 'aria-hidden': 'true' })] : []),
      ]);
    }));
  }

  // -- Bot faces: live Kip first, then the bots that need you or are working, then the rest -------------
  let botSignature = '';
  function drawBots() {
    const STATUS_RANK = ['needs_you', 'working', 'idle', 'capped', 'off'];
    const agents = (Array.isArray(data().agents) ? data().agents : []).filter(agent => agent && !agent.hidden);
    const rank = agent => (agent.builtin === 'front_desk' ? -1 : STATUS_RANK.indexOf(agent.status) < 0 ? 9 : STATUS_RANK.indexOf(agent.status));
    const shown = [...agents].sort((a, b) => rank(a) - rank(b)).slice(0, 5);
    const signature = JSON.stringify(shown.map(a => [a.id, a.name, a.status, a.color, a.avatar, a.avatar_spec, a.avatar_image, a.builtin]));
    if (signature === botSignature) return;
    botSignature = signature;
    botrow.hidden = !shown.length; syncChiprow();
    const dotFor = agent => agent.status === 'needs_you' ? 'is-needs' : agent.status === 'working' ? 'is-working' : agent.status === 'off' ? '' : 'is-online';
    const faces = shown.map(agent => {
      const state = agent.status === 'needs_you' ? 'needs' : agent.status === 'working' ? 'thinking' : 'idle';
      // The front desk is Kip himself, live. The other bots are their static cached faces: a roster of live
      // faces was the 2026-10-14 flake (agentAvatar.js).
      const face = agent.builtin === 'front_desk' ? createMascot({ state, size: 34, decorative: true }) : agentAvatar(agent, 34, state === 'needs' ? 'needs' : 'idle');
      const wrap = el('span', { class: 'hm-facewrap' }, [face, el('span', { class: 'rd-pulse-dot hm-bot-dot ' + dotFor(agent), 'aria-hidden': 'true' })]);
      // Opens the bot's page. (Its face zoom, botsFaceZoom.js, is not on this branch yet, so nothing is recorded.)
      return el('button', { type: 'button', class: 'hm-bot rd-press', 'data-agent-id': agent.id, 'aria-label': agent.name, title: agent.name, onclick: () => navigate('botsShell', { agentId: agent.id }) },
        [wrap, el('span', { class: 'hm-bot-name', text: agent.name })]);
    });
    const more = el('span', { class: 'hm-bot-all-face', 'aria-hidden': 'true' }); more.innerHTML = ICONS.more;
    botrow.replaceChildren(...faces, el('button', { type: 'button', class: 'hm-bot hm-bot-all rd-press', title: 'All bots', onclick: () => navigate('botsHome') }, [more, el('span', { class: 'hm-bot-name', text: 'All bots' })]));
  }

  // -- Conversations: the rows views/home.js draws get the mock's round icon and a working dot ----------
  function decorateChats() {
    const rows = parts.chats.querySelectorAll?.('.dashboard-section-body > .dashboard-row');
    if (!rows) return;
    const sessions = [...(data().sessions || [])].sort((a, b) => b.updated_at - a.updated_at).slice(0, 6);
    const running = new Set((chatStream.listInFlight?.() || []).filter(e => e.status === 'processing').map(e => e.sessionId));
    rows.forEach((row, i) => {
      if (!row.querySelector('.hm-row-ico')) {
        const icon = el('span', { class: 'hm-row-ico', 'aria-hidden': 'true' });
        icon.innerHTML = ICONS.chats; row.prepend(icon);
      }
      // The rows are drawn in this same order; the title guards against the two drifting apart.
      const session = sessions[i], title = row.querySelector('.dashboard-row-title')?.textContent;
      const live = session && running.has(session.id) && (session.title || 'Untitled conversation') === title;
      const dot = row.querySelector('.hm-row-dot');
      if (live && !dot) row.append(el('span', { class: 'rd-pulse-dot is-working hm-row-dot', role: 'img', 'aria-label': 'Working' }));
      else if (!live && dot) dot.remove();
    });
  }

  function statsNodes(value) {
    return [['chats', 'chats'], ['agent_runs', 'runs'], ['notes_done', 'notes done']]
      .filter(([key]) => !value.unavailable?.includes(key) && Number.isFinite(value.totals?.[key]))
      .map(([key, label]) => el('div', {}, [el('strong', { text: String(value.totals[key]) }), el('span', { text: label })]));
  }
  function drawWeek() {
    const value = data().week;
    week.replaceChildren();
    if (!value?.slots || value.slots.length !== 14) { week.hidden = true; return; }
    week.hidden = false;
    const date = iso => new Date(iso + 'T12:00:00');
    const start = date(value.start), end = date(value.end);
    const range = start.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' \u2013 ' +
      end.toLocaleDateString([], start.getMonth() === end.getMonth() ? { day: 'numeric' } : { month: 'short', day: 'numeric' });
    const shortDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const fullDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const busiest = fullDays[shortDays.indexOf(value.busiest)] || value.busiest;
    const cells = [];
    for (let r = 0; r < 6; r++) for (const [c, slot] of value.slots.entries()) {
      const level = 6 - r;
      const chats = value.unavailable?.includes('chats') ? 0 : slot.chats;
      const runs = value.unavailable?.includes('agent_runs') ? 0 : slot.agent_runs;
      cells.push(level <= chats ? 'a' : level <= chats + runs ? 'b' : (r + c) % 2 ? 'dim' : 'empty');
    }
    // Compact: chats and runs as one line, the heatmap as small squares, then the weekdays and a one-line key.
    week.append(el('div', { class: 'dashboard-section-header' }, [el('h2', { text: 'This week' }), el('span', { class: 'hm-week-range', text: range })]),
      el('div', { class: 'hm-week-stats' }, statsNodes(value)),
      dotMatrix({ rows: 6, cols: 14, cells, label: 'Activity per half day, Monday AM to Sunday PM. Chats below agent runs; up to six per column.' }),
      el('div', { class: 'hm-week-days' }, shortDays.map(text => el('span', { text }))),
      el('div', { class: 'hm-week-legend' }, [el('span', { class: 'hm-legend-chats', text: 'Chats' }), el('span', { class: 'hm-legend-runs', text: 'Agent work' }),
        ...(busiest ? [el('span', { class: 'hm-busiest', text: 'Busiest: ' + busiest })] : [])]));
  }
  function drawUsage() {
    // Every connected model, with its quota or the tokens Kairos counted.
    const list = data().quotas?.models || [];
    models.panel.hidden = !list.length;
    models.body.replaceChildren(...(list.length ? [usageCard({ models: list, compact: true })] : []));
  }
  function hasItems(id) {
    if (id === 'needs') return visibleNeeds().length > 0;
    if (id === 'working') return activity.work.length > 0;
    if (id === 'models') return !models.panel.hidden;
    if (id === 'chats') return !!data().sessions?.length;
    if (id === 'botfeed') return botfeed.body.childElementCount > 0;
    // Home already applies its upcoming-event and date-only filter.
    if (id === 'schedule') return !!parts.schedule.querySelector('.dashboard-row');
    if (id === 'store') return !parts.store.hidden && parts.store.dataset.hasItems === 'true';
    const node = cardFor(id);
    return node && !node.hidden && !node.querySelector('.dashboard-empty, .skeleton');
  }
  function place(host, nodes) {
    if (host.children.length !== nodes.length || nodes.some((node, i) => host.children[i] !== node)) host.replaceChildren(...nodes);
  }
  // Within a column, cards keep the saved order. Unless someone has moved them, the side column follows the
  // mock's order.
  function arrange(order, hidden) {
    if (launchSurface || disposed) return false;
    if (!active) {
      active = true; ensureArrangement(); ({ order, hidden } = homeLayout());
      content.classList.add('hm-home'); content.prepend(heading); heading.after(chiprow); chiprow.after(tiles);
      hiddenChrome.forEach(node => node.remove());
      customizeButton = el('button', { type: 'button', class: 'hm-customize', 'aria-label': 'Customize Home', 'aria-haspopup': 'dialog', onclick: openSheet }, [el('span', { text: 'Customize' })]);
      const customizeIcon = el('span', { class: 'hm-customize-icon', 'aria-hidden': 'true' });
      customizeIcon.innerHTML = ICONS.settings; customizeButton.append(customizeIcon);
      for (const [id, label] of [['chats', 'All chats'], ['schedule', 'Calendar'], ['system', 'Details']]) {
        const link = parts[id].querySelector('.dashboard-section-header button');
        link.textContent = label;
      }
      parts.schedule.querySelector('h2').textContent = 'Coming up';
      parts.chats.querySelector('h2').textContent = 'Conversations';
      controls.prepend(customizeButton); drawGreeting(); drawActivity(); drawWeek(); drawUsage(); drawChips(); drawBots(); drawBotFeed(); drawTiles(); decorateChats();
      // A running chat shows its dot in Conversations.
      stopChats = chatStream.subscribeAll?.(() => decorateChats()) || null;
      // Customize remains available without taking a third root-header slot.
      const phoneCustomize = el('button', { type: 'button', class: 'hm-phone-customize', text: 'Customize Home', onclick: openSheet });
      // Phone Home draws no Kip, so its style switch sits beside Customize.
      const phoneKip = el('button', { type: 'button', class: 'hm-phone-kip', 'aria-haspopup': 'dialog' });
      const kipLabel = () => { const style = getAppearance().kip; phoneKip.textContent = style === 'hidden' ? 'Show Kip' : `Kip: ${KIP_STYLE_NAMES[style]}`; };
      phoneKip.addEventListener('click', () => { if (getAppearance().kip === 'hidden') showKip(); else openKipMenu(phoneKip); });
      document.addEventListener('kairos:appearance', kipLabel);
      stopPhoneKip = () => document.removeEventListener('kairos:appearance', kipLabel);
      kipLabel();
      content.append(phoneCustomize, phoneKip);
    }
    const cards = order.filter(id => id === 'system' || (!hidden.includes(id) && hasItems(id)));
    if (!cards.includes('system')) cards.push('system');
    const defaultOrder = cards.every((id, i) => DEFAULT_ORDER.indexOf(id) >= 0 && (!i || DEFAULT_ORDER.indexOf(cards[i - 1]) < DEFAULT_ORDER.indexOf(id)));
    grid.classList.toggle('hm-custom-order', !defaultOrder);
    // Reuse the one mounted Home painter across breakpoints and refreshes. Home draws no hero card any more: the hero
    // stays out of the page, and the halftone painter's banner rides in the week card on a phone, parked hidden otherwise.
    if (phone.matches) {
      if (banner && !week.hidden && banner.parentElement !== week) week.prepend(banner);
      else if (week.hidden) bannerParking.append(banner);
    } else if (banner && banner.parentElement !== bannerParking) bannerParking.append(banner);
    hero.remove(); heroMascot?.removeAttribute('follow-pointer');
    let sequence;
    if (phone.matches) {
      // One column, as before: the week, then the cards in the saved order.
      const nodes = [...(!week.hidden ? [week] : []), ...cards.map(cardFor)].filter(Boolean);
      place(grid, nodes);
      grid.classList.remove('hm-no-side', 'hm-no-main');
      sequence = nodes;
    } else {
      const column = side => cards.filter(id => id !== 'system' && SIDE_CARDS.includes(id) === side);
      const sideIds = columnOrder(getLayout(), 'side').filter(id => cards.includes(id));
      const mainNodes = column(false).map(cardFor).filter(Boolean), sideNodes = sideIds.map(cardFor).filter(Boolean);
      // This week sits in the side column, right after Coming up (first when Coming up is off).
      if (!week.hidden) sideNodes.splice(sideIds.includes('schedule') ? sideIds.indexOf('schedule') + 1 : 0, 0, week);
      place(colMain, mainNodes);
      place(colSide, sideNodes);
      place(grid, [colMain, colSide, parts.system]);
      grid.classList.toggle('hm-no-side', !sideNodes.length);
      grid.classList.toggle('hm-no-main', !mainNodes.length);
      sequence = [...mainNodes, ...sideNodes, parts.system];
      // Both columns arrive side by side, then the Systems strip (the mock staggers the columns together).
      const depth = Math.max(mainNodes.length, sideNodes.length);
      mainNodes.forEach((node, i) => arrive(node, 4 + i));
      sideNodes.forEach((node, i) => arrive(node, 4 + i, node === week ? 'week' : undefined));
      arrive(parts.system, 4 + depth);
    }
    arrive(heading, 0, 'heading'); if (!chiprow.hidden) arrive(chiprow, 1, 'chips'); if (!tiles.hidden) arrive(tiles, 2, 'tiles');
    if (phone.matches) sequence.forEach((node, i) => arrive(node, 4 + i, node === week ? 'week' : undefined));
    return true;
  }
  function deactivate() {
    if (!active) return;
    active = false; for (const timer of foldTimers) clearTimeout(timer); foldTimers.clear(); closeSheet(false, true); heading.remove(); chiprow.remove(); tiles.remove(); stopChats?.(); stopChats = null;
    content.querySelector('.hm-phone-customize')?.remove(); content.querySelector('.hm-phone-kip')?.remove(); stopPhoneKip?.(); stopPhoneKip = null; customizeButton?.remove(); customizeButton = null;
    bannerAnchor.after(banner); heroAnchor.after(hero); heroMascot?.removeAttribute('follow-pointer'); tileSignature = ''; content.classList.remove('hm-home');
    grid.classList.remove('hm-custom-order', 'hm-no-side', 'hm-no-main');
    for (const node of [week, needs.panel, botfeed.panel, working.panel, models.panel, colMain, colSide]) node.remove();
  }
  // -- Customize sheet -----------------------------------------------------------
  const tabCard = (id) => knownHomeCards().find((c) => c.id === id);
  function sheetRows(layout = getLayout()) {
    const known = id => META[id] || (isTab(id) && tabCard(id) && !layout.hiddenHome.includes(id));
    const tabs = layout.home.filter((id) => isTab(id) && tabCard(id) && layout.hiddenHome.includes(id));
    return { layout, main: columnOrder(layout, 'main').filter(known), side: columnOrder(layout, 'side').filter(known), tabs };
  }
  function change(mutate) {
    const layout = getLayout();
    // Show what Home shows: an unchanged default arrangement is written out in its displayed order first.
    if (isAuto(layout)) reorder(layout, layout.home.filter(id => columnOf(id) === 'side'), SIDE_CARDS.filter(id => layout.home.includes(id)));
    mutate(layout);
    saveLayout(layout);
  }
  // Up and down move a card within its own list (main column, side column, or the hidden tab cards).
  function swap(id, step) {
    change((layout) => {
      const lists = sheetRows(layout);
      const peers = [lists.main, lists.side, lists.tabs].find(list => list.includes(id));
      if (!peers) return;
      const i = peers.indexOf(id), j = i + step;
      if (j < 0 || j >= peers.length) return;
      const next = [...peers];
      [next[i], next[j]] = [next[j], next[i]];
      reorder(layout, peers, next);
    });
  }
  function toggleCard(id) {
    change((layout) => {
      layout.hiddenHome = layout.hiddenHome.includes(id) ? layout.hiddenHome.filter((x) => x !== id) : [...layout.hiddenHome, id];
    });
  }

  function sheetRow(id, label, sub, shown, first, last) {
    const toggle = el("button", { type: "button", class: "hm-switch", role: "switch", "aria-checked": String(shown), "aria-label": (shown ? "Hide " : "Show ") + label, "data-focus": id + ":toggle", onclick: () => toggleCard(id) }, [el("span", { class: "hm-switch-knob" })]);
    if (id === 'system') { toggle.disabled = true; toggle.setAttribute('aria-checked', 'true'); toggle.setAttribute('aria-label', 'Systems is always shown'); }
    const up = el("button", { type: "button", class: "hm-ib", "aria-label": "Move " + label + " up", "data-focus": id + ":up", text: "↑", onclick: () => swap(id, -1) });
    const down = el("button", { type: "button", class: "hm-ib", "aria-label": "Move " + label + " down", "data-focus": id + ":down", text: "↓", onclick: () => swap(id, 1) });
    up.disabled = first; down.disabled = last;
    return el("div", { class: "hm-sheet-row" }, [el("div", { class: "hm-sheet-text" }, [el("div", { class: "hm-sheet-label", text: label }), el("div", { class: "hm-sheet-sub", text: sub })]), toggle, up, down]);
  }

  function drawSheet() {
    if (!sheet) return;
    const focused = document.activeElement?.dataset?.focus;
    const { layout, main, side, tabs } = sheetRows();
    const list = (ids, labelOf, subOf) => ids.map((id, i) => sheetRow(id, labelOf(id), subOf(id), !layout.hiddenHome.includes(id), i === 0, i === ids.length - 1));
    const group = (title, ids) => el("div", { class: "hm-sheet-group" }, [el("h3", { text: title }), el("span", { text: `${ids.filter((id) => !layout.hiddenHome.includes(id)).length} of ${ids.length} shown` })]);
    const labelOf = (id) => META[id]?.label || tabCard(id).title, subOf = (id) => META[id]?.sub || "From " + tabCard(id).tab_name;
    sheet.list.replaceChildren(
      group("Main cards", main), ...list(main, labelOf, subOf),
      group("Side cards", side), ...list(side, labelOf, subOf),
      el("div", { class: "hm-sheet-group" }, [el("h3", { text: "Bottom" })]), sheetRow("system", META.system.label, META.system.sub, true, true, true),
      ...(tabs.length ? [el("div", { class: "hm-sheet-group" }, [el("h3", { text: "From your tabs" })]), ...list(tabs, labelOf, subOf)] : []),
    );
    if (focused) sheet.list.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
  }

  function openSheet(event) {
    if (sheet) return;
    const returnTo = event?.currentTarget || document.activeElement;
    const done = el("button", { type: "button", class: "hm-btn hm-btn-primary", text: "Done", onclick: () => closeSheet(true) });
    const list = el("div", { class: "hm-sheet-list" });
    const panel = el("aside", { class: "hm-sheet", role: "dialog", "aria-modal": "true", "aria-label": "Customize Home" }, [
      el("div", { class: "hm-sheet-top" }, [el("h2", { text: "Customize Home" }), done]),
      el("p", { class: "hm-sheet-intro", text: "Turn cards on or off and move them up or down within their list. Saved on this device." }),
      list,
      el("div", { class: "hm-sheet-foot" }, [
        el("button", { type: "button", class: "hm-btn hm-btn-secondary", text: "Reset to default", onclick: () => applyDefault({ remember: true }) }),
        el("button", { type: "button", class: "hm-link", text: "Layout settings ↗", onclick: () => { closeSheet(false); navigate("settings", { section: "layout" }); } }),
      ]),
    ]);
    const scrim = el("div", { class: "hm-scrim", "aria-hidden": "true", onclick: () => closeSheet(true) });
    const root = el("div", { class: "hm-sheet-root" }, [scrim, panel]);
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); closeSheet(true); return; }
      if (e.key !== "Tab") return;
      const focusable = [...panel.querySelectorAll("button:not([disabled])")];
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    document.body.append(root);
    // One frame later, so the transition runs from the closed position (redesign-home.css).
    requestAnimationFrame(() => requestAnimationFrame(() => { if (root.isConnected && !root.classList.contains('is-leaving')) root.classList.add('is-open'); }));
    sheet = { root, list, returnTo };
    drawSheet();
    done.focus();
  }
  // 2026-11-17: closing plays the sheet's exit (scrim fades, sheet slides out, 200ms, see
  // redesign-home.css .is-leaving) and removes the root after it. `immediate` skips the exit for
  // leaving Home. The root is inert while it leaves, so a late click cannot reach it.
  function closeSheet(restore, immediate = false) {
    if (!sheet) return;
    const { root, returnTo } = sheet;
    sheet = null;
    if (immediate) root.remove();
    else {
      root.classList.add('is-leaving'); root.setAttribute('inert', '');
      setTimeout(() => root.remove(), 220);
    }
    if (restore && returnTo?.isConnected) returnTo.focus();
  }

  const stopActivity = subscribeActivity(value => {
    activity = value;
    if (!active || disposed) return;
    drawActivity(); rearrange();
  });
  // The next-event countdown moves on the minute.
  const tileTimer = setInterval(drawTiles, 30000);
  const onLayout = () => { if (active) drawSheet(); };
  const onPhone = () => { if (active) rearrange(); };
  phone.addEventListener('change', onPhone);
  document.addEventListener('kairos:layout', onLayout);
  return { arrange, update(key) {
    if (!active || disposed) return;
    if (key === 'auth') drawGreeting();
    if (key === 'week') drawWeek();
    if (key === 'quotas') { drawUsage(); drawChips(); }
    if (key === 'events' || key === 'tabCards') drawChips();
    if (key === 'events' || key === 'glance') drawTiles();
    if (key === 'botFeed') drawBotFeed();
    if (key === 'agents') { drawActivity(); drawBots(); drawBotFeed(); }
    if (key === 'sessions') decorateChats();
    rearrange();
  }, dispose() {
    disposed = true; clearInterval(tileTimer); stopActivity(); deactivate(); heroAnchor.remove(); bannerAnchor.remove();
    phone.removeEventListener('change', onPhone);
    document.removeEventListener('kairos:layout', onLayout);
  } };
}
