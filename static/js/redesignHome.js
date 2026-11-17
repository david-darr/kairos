import { el } from "./api.js";
import { agentAvatar } from "./agentAvatar.js";
import { createMascot } from "./mascot.js";
import { openKipMenu, showKip } from "./kipPicker.js";
import { getAppearance } from "./appearance.js";
import { KIP_STYLE_NAMES } from "./kipStyle.js";
import { ICONS } from "./icons.js";
import { subscribeActivity } from "./redesignShell.js";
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

// 2026-11-17: Home is the mock's two columns, a main column and a 340px side column. Each built-in card
// has a fixed column; Customize shows, hides and reorders them within their column as before. Tab cards
// join the main column; Systems is the slim strip at the very bottom. When nobody has arranged the side
// column it follows the mock (Coming up, Working now, then the rest).
const SIDE_CARDS = ['schedule', 'working', 'models', 'agents', 'store'];

// Phone order (the phone is one column); desktop uses the two columns above.
const DEFAULT_ORDER = ["needs", "working", "models", "chats", "schedule", "system", "stats", "projects", "agents", "activity", "store"];
const DEFAULT_SHOWN = 6;
const AUTO_KEY = "kairos:redesign-home-auto";
const readAuto = () => { try { return localStorage.getItem(AUTO_KEY); } catch { return null; } };
const writeAuto = (value) => { try { value ? localStorage.setItem(AUTO_KEY, value) : localStorage.removeItem(AUTO_KEY); } catch { /* optional */ } };

// The built-in part of an arrangement, comparable as a string.
const snapshot = layout => JSON.stringify({ order: layout.home, hidden: [...layout.hiddenHome].sort() });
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
  const automatic = remembered && (snapshot(layout) === remembered ||
    (!layout.home.some(isTab) && legacySnapshot(layout) === remembered));
  if (untouched(layout) || automatic) applyDefault({ remember: true });
}

// Which column a card lives in, and the order that column shows. The saved order is one list (layout.js);
// each column shows its own cards in that list's order. The one exception is an arrangement nobody has
// changed (the automatic default): its side column shows the mock's order (Coming up first). The sheet
// materialises that order into the saved list before any change, so what it lists is what Home shows.
const columnOf = id => id === 'system' ? 'system' : SIDE_CARDS.includes(id) ? 'side' : 'main';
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

// "Needs you" cards the person set aside with Not now. They stay off Home until the page reloads; the
// sidebar's updates list and the Bots Inbox still show them. 2026-11-17: a set-aside is that one thing, by
// the item's key, its kind, what it asks (action) and what it says (detail): a chat's "finished" card does not
// hide the same chat's later approval request. It is also forgotten as soon as the item leaves Needs you, so a
// new request from the same chat always shows. Not now changes no server state.
const snoozed = new Map();
const needId = item => String(item.key ?? item.id ?? item.title);
const needSignature = item => JSON.stringify([item.kind || '', item.action || '', item.detail || '']);
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const eventDate = value => new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00' : value);
// A quota ring: a 16px circle drawn once per chip (its colours come from CSS, by tone).
const ringSvg = fraction => `<svg class="hm-ring" viewBox="0 0 20 20" aria-hidden="true"><circle class="hm-ring-track" cx="10" cy="10" r="7.5"/><circle class="hm-ring-fill" cx="10" cy="10" r="7.5" stroke-dasharray="${(Math.min(1, Math.max(0, fraction)) * 47.1).toFixed(1)} 47.1" transform="rotate(-90 10 10)"/></svg>`;

// The week/hero are fixed; live sections use the saved Customize arrangement.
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
  // The usage chips and the bot faces sit under the title; both draw only from real data and hide without it.
  const chips = el('div', { class: 'hm-chips', hidden: true });
  const botrow = el('nav', { class: 'hm-botrow', 'aria-label': 'Bots', hidden: true });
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
  // Needs you has no card of its own: everything that waits is its own raised card (rd-needs-card). The
  // section is that stack, a heading for screen readers, and a link to everything in Bots.
  const needsBody = el('div', { class: 'dashboard-section-body' });
  const needs = { body: needsBody, panel: el('section', { class: 'dashboard-section', 'data-home-section': 'needs' }, [
    el('h2', { class: 'hm-sr', text: 'Needs you' }), needsBody,
    el('button', { type: 'button', class: 'btn quiet hm-needs-all', text: 'See all', onclick: () => navigate('botsHome') })]) };
  const working = makeSection('Working now', 'working', 'All tasks', () => navigate('tasks'));
  const models = makeSection('Model usage', 'models', 'Models', () => navigate('settings', { section: 'added-models' }));
  let glance = null;
  const cardFor = id => {
    if (id === 'needs') return needs.panel;
    if (id === 'working') return working.panel;
    if (id === 'models') return models.panel;
    if (id === 'stats') {
      if (!glance) glance = makeSection('At a glance', 'stats', '', () => {});
      glance.body.append(parts.stats); return glance.panel;
    }
    return parts[id];
  };
  const visibleNeeds = () => activity.need.filter(item => snoozed.get(needId(item)) !== needSignature(item));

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
    // 2026-11-17: the mock's Needs you card, Not now | gold. Answer and Review open the same place they always
    // did; nothing is answered or approved from Home.
    const open = item.action === 'Reply' ? 'Answer' : item.action;
    const card = el('div', { class: 'rd-needs-card hm-live-row hm-needcard' });
    // Once: a second Enter or click during the fold does nothing (Mark done would file the item twice).
    // Focus then moves to the next card's first button, else the previous one's, else the page title.
    let settling = false;
    const buttons = [], notNow = pill({ text: 'Not now', kind: 'soft', onClick: () => settle(() => snoozed.set(needId(item), needSignature(item))) });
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
        (target?.querySelector('button') || (heading.querySelector('h1').tabIndex = -1, heading.querySelector('h1'))).focus();
      });
    };
    const label = el('div', { class: 'rd-needs-label' }, [el('span', { class: 'rd-pulse-dot is-needs', 'aria-hidden': 'true' }), el('span', { text: `Needs you · ${who}` })]);
    if (item.done) {
      const doneButton = el('button', { type: 'button', class: 'hm-need-done', text: 'Mark done', 'aria-label': `Mark done: ${item.title}`, onclick: () => settle(() => item.done()) });
      buttons.push(doneButton); label.append(doneButton);
    }
    card.append(label,
      el('button', { type: 'button', class: 'hm-live-copy', onclick: item.go }, [
        el('span', { class: 'hm-live-title', text: item.title }), el('span', { class: 'hm-live-detail', text: item.detail }),
      ]),
      el('div', { class: 'rd-needs-actions' }, [
        notNow, pill({ text: open, kind: 'primary', onClick: item.go }),
      ]));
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
    for (const id of [...snoozed.keys()]) if (seenNeeds.has(id) && !ids.has(id)) { snoozed.delete(id); seenNeeds.delete(id); }
    syncLive('need', needs.body, visibleNeeds(), true);
    syncLive('work', working.body, activity.work, false);
  }

  // -- Usage chips: real quota readings, the next calendar item, CRM tasks due today ------------------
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
    // The next calendar item (the filter Coming up uses).
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const upcoming = (Array.isArray(data().events) ? data().events : []).filter(e => !e.completed && eventDate(e.end || e.start) >= (e.all_day ? start : new Date()))
      .sort((a, b) => eventDate(a.start) - eventDate(b.start))[0];
    if (upcoming) {
      const date = eventDate(upcoming.start), sameDay = date.toDateString() === new Date().toDateString();
      const when = sameDay ? (upcoming.all_day ? 'Today' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : date.toLocaleDateString([], { weekday: 'short' });
      const icon = el('span', { class: 'hm-chip-icon', 'aria-hidden': 'true' }); icon.innerHTML = ICONS.calendar;
      nodes.push(chip([icon, el('span', { class: 'hm-chip-text', text: `${when} · ${upcoming.title}` })], { title: `${date.toLocaleString()} · ${upcoming.title}`, go: () => navigate('calendar') }));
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
    chips.hidden = !nodes.length;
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
    botrow.hidden = !shown.length;
    const dotFor = agent => agent.status === 'needs_you' ? 'is-needs' : agent.status === 'working' ? 'is-working' : agent.status === 'off' ? '' : 'is-online';
    const faces = shown.map(agent => {
      const state = agent.status === 'needs_you' ? 'needs' : agent.status === 'working' ? 'thinking' : 'idle';
      // The front desk is Kip himself, live. The other bots are their static cached faces: a roster of live
      // faces was the 2026-10-14 flake (agentAvatar.js).
      const face = agent.builtin === 'front_desk' ? createMascot({ state, size: 70, decorative: true }) : agentAvatar(agent, 70, state === 'needs' ? 'needs' : 'idle');
      const wrap = el('span', { class: 'hm-facewrap' }, [face, el('span', { class: 'rd-pulse-dot hm-bot-dot ' + dotFor(agent), 'aria-hidden': 'true' })]);
      // Opens the bot's page. (Its face zoom, botsFaceZoom.js, is not on this branch yet, so nothing is recorded.)
      return el('button', { type: 'button', class: 'hm-bot rd-press', 'data-agent-id': agent.id, 'aria-label': agent.name, onclick: () => navigate('botsShell', { agentId: agent.id }) },
        [wrap, el('span', { class: 'hm-bot-name', text: agent.name })]);
    });
    const more = el('span', { class: 'hm-bot-all-face', 'aria-hidden': 'true' }); more.innerHTML = ICONS.more;
    botrow.replaceChildren(...faces, el('button', { type: 'button', class: 'hm-bot hm-bot-all rd-press', onclick: () => navigate('botsHome') }, [more, el('span', { class: 'hm-bot-name', text: 'All bots' })]));
  }

  // -- Conversations: the rows views/home.js draws get the mock's round icon and a working dot ----------
  function decorateChats() {
    const rows = parts.chats.querySelectorAll?.('.dashboard-section-body > .dashboard-row');
    if (!rows) return;
    const sessions = [...(data().sessions || [])].sort((a, b) => b.updated_at - a.updated_at).slice(0, 4);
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
    return [['chats', 'chats'], ['agent_runs', 'agent runs'], ['notes_done', 'notes done']]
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
    models.body.replaceChildren(...(list.length ? [usageCard({ models: list })] : []));
  }
  function hasItems(id) {
    if (id === 'needs') return visibleNeeds().length > 0;
    if (id === 'working') return activity.work.length > 0;
    if (id === 'models') return !models.panel.hidden;
    if (id === 'chats') return !!data().sessions?.length;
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
      content.classList.add('hm-home'); content.prepend(heading); heading.after(chips);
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
      controls.prepend(customizeButton); drawGreeting(); drawActivity(); drawWeek(); drawUsage(); drawChips(); drawBots(); decorateChats();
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
    // Reuse the one mounted Home painter across breakpoints and refreshes.
    // The detached desktop hero has no phone slogan or pointer listener.
    if (phone.matches) {
      if (banner && !week.hidden && banner.parentElement !== week) week.prepend(banner);
      else if (week.hidden) bannerParking.append(banner);
      hero.remove(); heroMascot?.removeAttribute('follow-pointer');
    } else {
      bannerAnchor.after(banner); heroMascot?.setAttribute('follow-pointer', '');
    }
    let sequence;
    if (phone.matches) {
      // One column, as before: the week, then the cards in the saved order. The bot faces scroll sideways
      // between the title and the first card.
      if (botrow.parentElement !== content) grid.before(botrow);
      const nodes = [...(!week.hidden ? [week] : []), ...cards.map(cardFor)].filter(Boolean);
      place(grid, nodes);
      grid.classList.remove('hm-no-side', 'hm-no-main');
      sequence = nodes;
    } else {
      const column = side => cards.filter(id => id !== 'system' && SIDE_CARDS.includes(id) === side);
      const sideIds = columnOrder(getLayout(), 'side').filter(id => cards.includes(id));
      const mainNodes = column(false).map(cardFor).filter(Boolean), sideNodes = sideIds.map(cardFor).filter(Boolean);
      const lower = [hero, ...(!week.hidden ? [week] : []), parts.system];
      place(colMain, [...(!botrow.hidden ? [botrow] : []), ...mainNodes]);
      place(colSide, sideNodes);
      place(grid, [colMain, colSide, ...lower]);
      grid.classList.toggle('hm-no-side', !sideNodes.length);
      grid.classList.toggle('hm-no-main', !mainNodes.length && botrow.hidden);
      const depth = Math.max(mainNodes.length + (botrow.hidden ? 0 : 1), sideNodes.length);
      sequence = [...mainNodes, ...sideNodes, ...lower];
      // Columns arrive side by side, then the lower band (the mock staggers the two columns together).
      mainNodes.forEach((node, i) => arrive(node, 3 + i + (botrow.hidden ? 0 : 1)));
      sideNodes.forEach((node, i) => arrive(node, 3 + i));
      lower.forEach((node, i) => arrive(node, 3 + depth + i, node === hero ? 'hero' : node === week ? 'week' : undefined));
    }
    arrive(heading, 0, 'heading'); if (!chips.hidden) arrive(chips, 1, 'chips'); if (!botrow.hidden) arrive(botrow, 2, 'botrow');
    if (phone.matches) sequence.forEach((node, i) => arrive(node, 3 + i, node === week ? 'week' : undefined));
    return true;
  }
  function deactivate() {
    if (!active) return;
    active = false; for (const timer of foldTimers) clearTimeout(timer); foldTimers.clear(); closeSheet(false, true); heading.remove(); chips.remove(); botrow.remove(); stopChats?.(); stopChats = null;
    content.querySelector('.hm-phone-customize')?.remove(); content.querySelector('.hm-phone-kip')?.remove(); stopPhoneKip?.(); stopPhoneKip = null; customizeButton?.remove(); customizeButton = null;
    bannerAnchor.after(banner); heroAnchor.after(hero); heroMascot?.removeAttribute('follow-pointer'); content.classList.remove('hm-home');
    grid.classList.remove('hm-custom-order', 'hm-no-side', 'hm-no-main');
    for (const node of [week, needs.panel, working.panel, models.panel, colMain, colSide]) node.remove();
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
      group("Main column", main), ...list(main, labelOf, subOf),
      group("Side column", side), ...list(side, labelOf, subOf),
      el("div", { class: "hm-sheet-group" }, [el("h3", { text: "Bottom strip" })]), sheetRow("system", META.system.label, META.system.sub, true, true, true),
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
      el("p", { class: "hm-sheet-intro", text: "Switch cards on or off and move them up or down. Cards move within their own list: the main column or the side column. Your choices are saved on this device." }),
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
    if (key === 'agents') { drawActivity(); drawBots(); }
    if (key === 'sessions') decorateChats();
    rearrange();
  }, dispose() {
    disposed = true; stopActivity(); deactivate(); heroAnchor.remove(); bannerAnchor.remove();
    phone.removeEventListener('change', onPhone);
    document.removeEventListener('kairos:layout', onLayout);
  } };
}
