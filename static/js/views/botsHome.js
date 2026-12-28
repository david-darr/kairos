// Bots home (Agents 3.0 Phase 0, unit U3; laid out again in round 2, 2026-11-17 to match the desktop mock's "Bots list" board): the roster.
// A grid of cards, each with the bot's face (64px, a status dot on it), its name in the display serif, its job and one status line that
// pulses while it works or needs you; a glass switch filters All, Needs you, Working or Off (the grid arrives again with the stagger);
// the last card, dashed, is "Make a bot" and opens the create flow. Teams are a list below. Beside the heading: Ready-made bots (F3) and
// Archived (F4). All of them go through botsPanelHost.js to U4's modules, so a module that is not there shows a message, not a broken
// page. With no bots there is a real empty state that opens the same dialog (no "coming soon" placeholders).
//
// Cards use the static face (agentAvatar); the live Kip appears only in the empty state, per the 2026-10-14 lesson in agentAvatar.js.
// A card remembers where its face is (botsFaceZoom.js), so the bot's page can bring the face in from it.
import { api } from '../api.js';
import { agentAvatar } from '../agentAvatar.js';
import { botKip } from '../botsKip.js';
import { botStatusLine } from '../botStatus.js';
import { loadBotsCss, withBotColor, applyBotsInterface } from '../botsUi.js';
import { icon } from '../botsIcons.js';
import { visibleBots, archivedBots, railRow, openBot, changedAgentsReader } from '../botsRail.js';
import { teamGroups } from '../botsSidebarModel.js';
import { normalizeBotsTarget } from '../botsNavigation.js';
import { GlassSwitch } from '../botsPageParts.js';
import { rememberFace } from '../botsFaceZoom.js';
import { openNewBot, openArchived } from '../botsPanelHost.js';
import { botsRedesignReady } from '../botsRedesign.js';

const SHELL_CSS = '/static/css/bots-shell.css';
const PAGE_CSS = '/static/css/bots-page.css';
const POLL_MS = 10000;
// The filter's words, and which status each one keeps (botStatusLine states: needs_you, working, off, anything else is online).
export const FILTERS = [['all', 'All'], ['needs', 'Needs you'], ['working', 'Working'], ['off', 'Off']];
export const keepsState = (filter, state) => filter === 'all' || (filter === 'needs' && state === 'needs_you') || (filter === 'working' && state === 'working') || (filter === 'off' && state === 'off');
const dotTone = state => (state === 'needs_you' ? ' is-needs' : state === 'working' ? ' is-working' : state === 'off' ? '' : ' is-online');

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

function actionButton(label, iconName, onClick, primary = false) {
  return h('button', { type: 'button', class: `bots-btn rd-press${primary ? ' primary' : ''}`, onclick: onClick }, [icon(iconName, { size: 16 }), label]);
}

// One card. `at` is its place in the grid, so it arrives after the card before it.
function card(bot, { arrive = false, at = 0 } = {}) {
  const fact = railRow(bot);
  const line = botStatusLine(bot);
  const dot = h('span', { class: 'bots-face-dot', 'data-state': line.state, 'aria-hidden': 'true' });
  const node = h('button', { type: 'button', class: 'bots-bot-card rd-press', role: 'listitem', 'data-agent-id': bot.id, 'data-state': line.state,
    'aria-label': `${fact.name}, ${bot.role ? bot.role + ', ' : ''}${line.text}` }, [
    h('span', { class: 'bots-bot-card-top' }, [
      h('span', { class: 'bots-face-wrap' }, [agentAvatar(bot, 64), dot]),
      fact.needs ? h('span', { class: 'bots-rail-count', text: fact.needs > 99 ? '99+' : String(fact.needs) }) : null,
    ]),
    h('span', { class: 'bots-bot-card-id' }, [
      h('span', { class: 'bots-bot-card-name', text: fact.name }),
      h('span', { class: 'bots-bot-card-job', text: bot.role || bot.blurb || 'No job yet' })]),
    h('span', { class: 'bots-bot-card-status' }, [h('span', { class: `rd-pulse-dot${dotTone(line.state)}`, 'aria-hidden': 'true' }), h('span', { text: line.text })]),
  ]);
  node.addEventListener('click', () => { rememberFace(bot.id, node); openBot(bot.id); });
  if (arrive) { node.classList.add('rd-arrive'); node.style.setProperty('--i', String(Math.min(at + 1, 12))); }
  return withBotColor(node, bot.color);
}

// What a team says under its name: who needs you, else who is working and on what, else that it is quiet.
export function teamLine(members) {
  const lines = members.map(bot => ({ bot, line: botStatusLine(bot) }));
  const needs = lines.filter(item => item.line.state === 'needs_you');
  if (needs.length) return { state: 'needs_you', text: `${needs.length === 1 ? needs[0].bot.name : `${needs.length} bots`} ${needs.length === 1 ? 'needs' : 'need'} you` };
  const busy = lines.find(item => item.line.state === 'working');
  if (busy) return { state: 'working', text: `${busy.bot.name}: ${busy.line.text.replace(/^Working on /, '').replace(/^Working$/, 'working')}` };
  return { state: 'idle', text: members.length ? 'Quiet today' : 'No bots yet' };
}

function teamRow(team, at, arrive) {
  const members = team.members.slice(0, 3);
  const line = teamLine(team.members);
  const node = h('button', { type: 'button', class: `bots-team-row rd-press rd-press-row${arrive ? ' rd-arrive' : ''}`, style: arrive ? `--i:${Math.min(at, 12)}` : undefined, 'data-team-id': team.id, 'aria-label': `${team.name}, ${line.text}` }, [
    h('span', { class: 'bots-team-faces', 'aria-hidden': 'true' }, members.map(bot => agentAvatar(bot, 36))),
    h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-title', text: team.name }),
      h('span', { class: 'bots-grow-hint' }, [h('span', { class: `rd-pulse-dot${dotTone(line.state)}`, 'aria-hidden': 'true' }), h('span', { text: line.text })])]),
    h('span', { class: 'bots-grow-chev', 'aria-hidden': 'true' }, [icon('chevron-right', { size: 14 })]),
  ]);
  node.addEventListener('click', () => {
    const real = team.id && !String(team.id).startsWith('section_') && !team.ungrouped;
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: normalizeBotsTarget('botsTeamMap', real ? { departmentId: team.id } : {}) }));
  });
  return node;
}

// Loaded once and kept: an import of a file that is already here still lets a frame pass, and that frame was an empty page.
let briefing = null;
const loadBriefing = async () => (briefing = await import('../botsBriefing.js'));
export async function render(container) {
  // 2.4.0 (host feature bots_redesign): Bots home is the briefing drawn in Designs/Bots (botsBriefing.js); a phone gets it in one column.
  if (await botsRedesignReady()) return (briefing || await loadBriefing()).renderBriefing(container);
  await Promise.all([loadBotsCss(SHELL_CSS), loadBotsCss(PAGE_CSS)]);
  applyBotsInterface();
  container.classList.add('bots-home-view');
  let disposed = false, version = 0, signature = '', agents = null, departments = [], filter = 'all', seen = new Set(), seenTeams = new Set();

  const heading = h('h1', { class: 'bots-home-title', text: 'Bots' });
  const archived = actionButton('Archived', 'archive', () => openArchived());
  archived.hidden = true;
  const filterSwitch = GlassSwitch({ kind: 'radio', label: 'Show bots', value: 'all', className: 'bots-home-filter',
    options: FILTERS.map(([value, label]) => ({ value, label })),
    onChange: value => { filter = value; seen = new Set(); seenTeams = new Set(); signature = ''; draw(); } });
  const actions = h('div', { class: 'bots-home-actions' }, [
    filterSwitch,
    actionButton('Ready-made bots', 'sparkles', () => openNewBot({ gallery: true })),
    archived,
  ]);
  const body = h('div', { class: 'bots-home-body' });
  // The front desk (Phase 5) is set up at startup and cannot be deleted; if its record is missing, offer it back here.
  const frontDesk = h('div', { class: 'bots-home-frontdesk', role: 'status', hidden: true });
  const root = h('div', { class: 'bots-home' }, [h('header', { class: 'bots-home-header' }, [heading, actions]), frontDesk, body]);
  container.replaceChildren(root);

  async function checkFrontDesk() {
    let state;
    try { state = await api('/api/front-desk/state', { toast: false }); } catch { return; }  // no front desk service: say nothing
    if (disposed) return;
    frontDesk.hidden = !!state?.bot_id;
    if (state?.bot_id) { frontDesk.replaceChildren(); return; }
    const status = h('span', { class: 'bots-home-frontdesk-note' });
    const restore = actionButton('Bring back the front desk', 'rotate-ccw', async () => {
      restore.disabled = true; status.textContent = '';
      try {
        await api('/api/front-desk/ensure', { method: 'POST', body: '{}', toast: false });
        document.dispatchEvent(new CustomEvent('jarvis:agents-changed'));
        await checkFrontDesk();
      } catch (error) { if (!disposed) { status.textContent = error.message || 'The front desk could not come back. Try again.'; restore.disabled = false; } }
    }, true);
    frontDesk.replaceChildren(h('p', { text: 'Kip, the front desk, is not here. It answers first and hands work to your bots.' }), restore, status);
  }

  function empty() {
    const kip = botKip({ id: 'bots-home-empty' }, { size: 96, state: 'idle', beat: 'arrive' });
    return h('div', { class: 'bots-home-empty' }, [
      kip,
      h('h2', { text: 'No bots yet' }),
      h('p', { text: 'A bot has a name, a job and a memory of its own. Make one and start talking to it.' }),
      actionButton('Create your first bot', 'plus', () => openNewBot(), true),
    ]);
  }

  function draw() {
    if (disposed || !agents) return;
    const bots = visibleBots(agents), hidden = archivedBots(agents);
    const next = JSON.stringify([bots.map(b => [b.id, b.name, b.role, b.blurb, b.color, b.avatar, b.status, b.status_detail, b.needs_you, b.enabled, b.section]), hidden.length, filter,
      departments.map(d => [d.id, d.name, d.chief_bot_id])]);
    if (next === signature) return;
    signature = next;
    archived.lastChild.textContent = `Archived (${hidden.length})`;
    archived.hidden = !hidden.length;
    filterSwitch.hidden = !bots.length;
    if (!bots.length) { body.replaceChildren(empty()); return; }
    // The newest cards arrive; a card already drawn (and not under a new filter) never replays its entrance.
    const shown = bots.filter(bot => keepsState(filter, botStatusLine(bot).state));
    const cards = shown.map((bot, at) => { const fresh = !seen.has(bot.id); seen.add(bot.id); return card(bot, { arrive: fresh, at }); });
    const newCard = h('button', { type: 'button', class: 'bots-bot-card bots-new-card rd-press', role: 'listitem', 'aria-label': 'Make a bot', onclick: () => openNewBot() },
      [h('span', { class: 'bots-new-mark' }, [icon('plus', { size: 22 })]), h('span', { class: 'bots-new-title', text: 'Make a bot' }), h('span', { class: 'bots-new-sub', text: 'From a template or a sentence' })]);
    if (!seen.has('new')) { seen.add('new'); newCard.classList.add('rd-arrive'); newCard.style.setProperty('--i', String(Math.min(shown.length + 1, 12))); }
    const grid = h('div', { class: 'bots-grid', role: 'list', 'aria-label': 'Your bots' }, [...cards, newCard]);
    if (!shown.length) grid.insertBefore(h('p', { class: 'bots-grid-empty', role: 'status', text: `No bots are ${filter === 'needs' ? 'waiting on you' : filter === 'working' ? 'working' : 'off'} right now.` }), newCard);
    const teams = teamGroups(bots, departments).filter(team => !team.ungrouped && team.members.length);
    const teamBlock = teams.length ? h('section', { class: 'bots-teams', 'aria-label': 'Teams' }, [h('div', { class: 'bots-gcaps', text: 'Teams' }), h('div', { class: 'bots-ggroup bots-teams-list' }, teams.map((team, at) => { const fresh = !seenTeams.has(team.id); seenTeams.add(team.id); return teamRow(team, at, fresh); }))]) : null;
    // A re-draw while a card has focus keeps the focus on the same bot.
    const focused = document.activeElement?.closest?.('.bots-bot-card')?.dataset.agentId;
    body.replaceChildren(grid, ...(teamBlock ? [teamBlock] : []));
    if (focused) body.querySelector(`.bots-bot-card[data-agent-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  // The grid's 10-second poll reads the bot list only when it changed (routes/bot_pulse_routes.py, 2026-11-10):
  // a window parked here re-read 132 KB every 10 s at 100 bots.
  const readAgents = changedAgentsReader(api);
  const readTeams = async () => {
    try { const data = await api('/api/bot-team/map', { toast: false }); if (!disposed) departments = Array.isArray(data?.departments) ? data.departments : Array.isArray(data?.teams) ? data.teams : []; }
    catch { /* No team service: the page goes without Teams. */ }
  };
  async function refresh(event) {
    const at = ++version;
    try {
      const next = await readAgents(!agents || !!event?.type);
      if (disposed || at !== version) return;
      if (next === null) return;  // unchanged
      if (!Array.isArray(next)) return;
      agents = next;
      await readTeams();
      if (disposed || at !== version) return;
      draw();
    } catch {
      if (!disposed && at === version && !agents) body.replaceChildren(h('p', { class: 'bots-home-message', role: 'alert', text: 'Bots could not load. Try opening this page again.' }));
    }
  }
  document.addEventListener('jarvis:agents-changed', refresh);
  const timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  await refresh();
  checkFrontDesk();
  return () => {
    disposed = true; ++version; clearInterval(timer);
    document.removeEventListener('jarvis:agents-changed', refresh);
  };
}
