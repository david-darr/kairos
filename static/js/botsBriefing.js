// Bots home as drawn for 2.4.0 (host feature bots_redesign; Designs/Bots/spec.md, first set "Bots home: one briefing"): the
// date and a headline that counts what needs the person; the roster card (filter tabs, a tile per bot and per team, "New");
// then two columns: the briefing switch (Briefing, Needs you, Reports, Done) over a lead card and story rows, and on the right
// "Working now" and "Later today". With no bots: Kip, "No bots yet", Ready-made and Make a bot.
//
// The reads are the ones the app already has: the bot list (/api/agents through the pulse reader), the team map, the attention
// inbox (/api/bot-attention/inbox) and automations (/api/bot-automations). Every button is an existing action: a row's own
// inbox actions (respond, done, reopen, read) through the one permission gate on the server, opening a bot's chat, the
// automations page, the create flow.
import { api } from './api.js';
import { h, loadBotsCss, applyBotsInterface } from './botsUi.js';
import { icon } from './botsIcons.js';
import { agentAvatar } from './agentAvatar.js';
import { botKip } from './botsKip.js';
import { visibleBots, openBot, changedAgentsReader } from './botsRail.js';
import { teamGroups } from './botsSidebarModel.js';
import { openNewBot } from './botsPanelHost.js';
import { teamNavigate } from './botsTeamHost.js';
import { listMark } from './botsList.js';
import { listButton, hostTools } from './botsFrame.js';
import { createLearningOffer } from './learningOffer.js';
import { inboxLine } from './botsSkillShareModel.js';
import { buildItems } from './botsAutomationModel.js';

const CSS = '/static/css/bots-v24.css';
const POLL_MS = 15000;
const INBOX = '/api/bot-attention/inbox';
// The briefing's rows leave while put off: the server's bucket "later" (row.later_until), or this window's own list.
const LATER_KEY = 'kairos:bots-later';
const LATER_MS = 3 * 3600 * 1000;
const go = detail => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail }));
const inboxPanel = (args = {}) => import('./botsAttentionHost.js').then(host => host.openAttention('inbox', args)).catch(() => {});

// -- Pure helpers (exported for tests) -------------------------------------------------------------------------------------
export const ROSTER_FILTERS = [['all', 'All bots'], ['needs', 'Needs you'], ['working', 'Working'], ['off', 'Off']];
export const BRIEF_TABS = [['brief', 'Briefing'], ['needs', 'Needs you'], ['reports', 'Reports'], ['done', 'Done']];
export const KIND_WORDS = { question: 'Question', approval: 'Approval', review: 'Decision', report: 'Report', memory: 'Memory', brief: 'Brief', skill: 'Skill' };
export function headline(n) { return n <= 0 ? 'Nothing needs you' : n === 1 ? '1 thing needs you' : `${n} things need you`; }
export function keepsMark(filter, mark) {
  return filter === 'all' || (filter === 'needs' && mark.kind === 'count') || (filter === 'working' && mark.kind === 'working') || (filter === 'off' && mark.kind === 'off');
}
// The inbox rows a briefing shows: needs-you rows still open (minus ones put off with Later), unread reports, and done rows.
export function briefingRows(rows = [], later = {}, now = Date.now()) {
  const open = row => row.status === 'open' && !row.done;
  const needs = rows.filter(row => row.bucket === 'needs-you' && open(row));
  const waiting = needs.filter(row => !(later[row.id] > now));
  const reports = rows.filter(row => row.kind === 'report' && row.bucket !== 'done' && open(row));
  const done = rows.filter(row => row.bucket === 'done' || row.done);
  return { needs, waiting, reports, newReports: reports.filter(row => !row.read), done };
}
export function timeWord(at, now = Date.now() / 1000) {
  if (!Number.isFinite(at)) return '';
  const when = new Date(at * 1000), today = new Date(now * 1000);
  const days = Math.floor((new Date(today.toDateString()) - new Date(when.toDateString())) / 86400000);
  if (days <= 0) return when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?(AM|PM)$/i, '');
  if (days === 1) return 'Yesterday';
  if (days < 7) return when.toLocaleDateString([], { weekday: 'short' });
  return when.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const dateLine = () => new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
function readLater() { try { return JSON.parse(localStorage.getItem(LATER_KEY) || '{}') || {}; } catch { return {}; } }
function putLater(id) {
  const now = Date.now(), kept = Object.fromEntries(Object.entries(readLater()).filter(([, until]) => until > now));
  kept[id] = now + LATER_MS;
  try { localStorage.setItem(LATER_KEY, JSON.stringify(kept)); } catch { /* optional */ }
}

// Later for one row, shared with a bot's Inbox (botsPageInbox.js): the server's snooze when it has one, else this window's list.
export async function putOffRow(row) {
  try { await api(`/api/bot-attention/inbox/${encodeURIComponent(row.id)}/later`, { method: 'POST', body: JSON.stringify({ until: Math.floor((Date.now() + LATER_MS) / 1000) }), toast: false }); }
  catch { putLater(row.id); }
}
export const putOffList = () => readLater();

// -- Parts ----------------------------------------------------------------------------------------------------------------
const badge = n => h('span', { class: 'bb-count', text: n > 99 ? '99+' : String(n) });
const gold = (label, iconName, onClick) => h('button', { type: 'button', class: 'bb-btn is-gold rd-press', onclick: onClick }, [iconName ? icon(iconName, { size: 14 }) : null, h('span', { text: label })]);
const line = (label, iconName, onClick, attrs = {}) => h('button', { type: 'button', class: 'bb-btn rd-press', ...attrs, onclick: onClick }, [iconName ? icon(iconName, { size: 14 }) : null, label ? h('span', { text: label }) : null]);
const quiet = (label, onClick) => h('button', { type: 'button', class: 'bb-link rd-press', text: label, onclick: onClick });
function faces(bots, size, overlap) {
  return h('span', { class: 'bb-faces', style: `--bb-overlap:${-overlap}px` }, bots.slice(0, 3).map(bot => h('span', { class: 'bb-faces-one' }, [agentAvatar(bot, size)])));
}
function tabs(list, value, counts, onPick, cls) {
  const bar = h('div', { class: cls, role: 'tablist' });
  for (const [key, label] of list) {
    const n = counts[key] || 0;
    const tab = h('button', { type: 'button', role: 'tab', class: 'rd-press', 'aria-selected': String(key === value), 'data-value': key, onclick: () => onPick(key) },
      [h('span', { text: label }), n ? h('span', { class: 'bb-tab-n', text: String(n) }) : null]);
    bar.append(tab);
  }
  return bar;
}

export async function renderBriefing(container) {
  await loadBotsCss(CSS);
  applyBotsInterface();
  container.classList.add('bots-v24-page', 'bb-view');
  let disposed = false, version = 0, agents = null, departments = [], rows = [], unread = false, automations = [], roster = 'all', brief = 'brief', signature = '';

  const offer = createLearningOffer(() => draw());   // the one offer to turn learning on (host feature learning_offer)
  const toolsSlot = h('span', { class: 'bb-tools-slot' });
  const tools = h('span', {}, [gold('Make a bot', 'plus', () => openNewBot())]);
  const disposeTools = hostTools(tools, toolsSlot);
  const head = h('header', { class: 'bb-head' });
  const body = h('div', { class: 'bb-body' });
  const page = h('div', { class: 'bb-page' }, [head, body]);
  container.replaceChildren(page);

  const botsBy = () => new Map((agents || []).map(bot => [bot.id, bot]));
  const face = (sender, size) => { const bot = botsBy().get(sender?.id); return bot ? agentAvatar(bot, size) : h('span', { class: 'bb-face-letter', style: `width:${size}px;height:${size}px`, text: String(sender?.name || 'B').slice(0, 1) }); };

  async function act(row, path, body = {}) {
    try { await api(`/api/bot-attention/inbox/${encodeURIComponent(row.id)}/${path}`, { method: 'POST', body: JSON.stringify(body), toast: true }); }
    finally { await refresh(true); }
  }
  // Later: the inbox's own snooze when the server has it (POST .../later, host feature bots_briefing); else this window keeps it.
  async function later(row) {
    try { await api(`/api/bot-attention/inbox/${encodeURIComponent(row.id)}/later`, { method: 'POST', body: JSON.stringify({ until: Math.floor((Date.now() + LATER_MS) / 1000) }), toast: false }); }
    catch { putLater(row.id); }
    signature = ''; await refresh(true);
  }
  const respond = (row, action) => act(row, 'respond', { action, expected_revision: row.revision });
  // A skill a bot asks to share is read in the Inbox page's side card.
  const readSkill = row => go({ tab: 'botsInbox', attentionPanel: 'inbox', attentionArgs: { skillId: row.id } });
  // A result to decide on opens to be read, where Approve and what should change are; its chat has neither.
  const openRow = row => { if (row.kind === 'skill') readSkill(row); else if (row.kind === 'review' && has(row, 'approve')) inboxPanel({ sourceId: row.id }); else if (row.target?.agentId || row.target?.sessionId) go({ tab: 'botsShell', ...row.target }); else inboxPanel({ sourceId: row.id }); };
  const reply = row => (row.sender?.id ? go({ tab: 'botsShell', agentId: row.sender.id, ...(row.target?.sessionId ? { sessionId: row.target.sessionId } : {}) }) : openRow(row));
  const has = (row, action) => Array.isArray(row.actions) && row.actions.includes(action);

  // A row's buttons: what the server says it allows, in the drawn words.
  function rowButtons(row, kind) {
    if (kind === 'done') return [h('button', { type: 'button', class: 'bb-icon rd-press', 'aria-label': 'Move back to inbox', title: 'Move back to inbox', onclick: () => act(row, 'reopen') }, [icon('rotate-ccw', { size: 16 })])];
    if (kind === 'report') return [row.read ? null : h('span', { class: 'bb-new', text: 'New' }), line('Read', null, () => { act(row, 'read'); openRow(row); })];
    if (row.kind === 'skill') return inboxLine(row).buttons.map(item => line(item.label, null, () => (item.action === 'read' ? readSkill(row) : respond(row, item.action))));
    if (row.kind === 'memory') return [has(row, 'dismiss') || has(row, 'deny') ? line('Dismiss', null, () => respond(row, has(row, 'dismiss') ? 'dismiss' : 'deny')) : null,
      line('Save fact', 'check', () => respond(row, has(row, 'save') ? 'save' : 'approve'))];
    if (has(row, 'allow') || has(row, 'deny')) return [has(row, 'deny') ? line('Deny', null, () => respond(row, 'deny')) : null, has(row, 'allow') ? line('Allow once', null, () => respond(row, 'allow')) : null];
    if (has(row, 'approve')) return [line('Open', null, () => openRow(row)), line('Approve', 'check', () => respond(row, 'approve'))];
    return [line('Reply', 'reply', () => reply(row)), line('Open', null, () => openRow(row))];
  }
  function story(row, kind) {
    const team = Array.isArray(row.sender?.members) ? row.sender.members.map(id => botsBy().get(id)).filter(Boolean) : [];
    const who = team.length > 1 ? faces(team, 20, 5) : face(row.sender, 28);
    const words = kind === 'done' ? (row.outcome || (row.kind === 'question' ? 'Answered' : 'Done')) : (KIND_WORDS[row.kind] || 'Update');
    return h('div', { class: 'bb-story', 'data-id': row.id, 'data-kind': row.kind }, [
      h('span', { class: 'bb-story-face', 'aria-hidden': 'true' }, [who]),
      h('div', { class: 'bb-story-text' }, [
        h('span', { class: 'bb-meta' }, [h('span', { class: 'bb-meta-who', text: row.sender?.name || 'A bot' }), h('span', { text: words }), h('span', { text: timeWord(row.at) })]),
        h('span', { class: 'bb-story-title', text: row.subject || 'Untitled' }),
        row.snippet ? h('span', { class: 'bb-story-line', text: row.snippet }) : null]),
      h('span', { class: 'bb-story-tools' }, rowButtons(row, kind))]);
  }
  function section(title, note, items, kind) {
    if (!items.length) return null;
    return h('section', { class: 'bb-section', 'aria-label': title }, [
      h('div', { class: 'bb-section-head' }, [h('h2', { text: title }), note ? h('span', { class: 'bb-section-note', text: note }) : null]),
      ...items.map(row => story(row, kind))]);
  }
  function lead(row) {
    const picture = row.picture?.url || (typeof row.picture === 'string' ? row.picture : '') || row.image_url || row.preview_url || '';
    return h('section', { class: 'bb-card bb-lead-card', 'data-id': row.id }, [h('div', { class: `bb-lead${picture ? '' : ' no-picture'}` }, [
      h('div', { class: 'bb-lead-text' }, [
        h('span', { class: 'bb-meta bb-lead-who' }, [face(row.sender, 20), h('span', { class: 'bb-meta-who', text: row.sender?.name || 'A bot' }), h('span', { text: KIND_WORDS[row.kind] || 'Update' }), h('span', { text: timeWord(row.at) })]),
        h('h2', { class: 'bb-lead-title', text: row.subject || 'Untitled' }),
        row.snippet ? h('span', { class: 'bb-lead-line', text: row.snippet }) : null,
        h('span', { class: 'bb-lead-tools' }, [gold(row.kind === 'skill' ? 'Read' : 'Review', null, () => openRow(row)), line('Later', 'clock', () => later(row))])]),
      picture ? h('img', { class: 'bb-lead-picture', src: picture, alt: row.picture?.alt || '' }) : null])]);
  }
  function clear(doneToday) {
    if (unread) return h('p', { class: 'bb-message', role: 'alert', text: 'Your inbox could not load. Try again in a moment.' });
    return h('div', { class: 'bb-clear', role: 'status' }, [botKip({ id: 'bots-briefing-clear' }, { size: 64, state: 'idle' }),
      h('span', { class: 'bb-clear-title', text: 'All caught up' }), doneToday ? h('span', { class: 'bb-clear-note', text: `${doneToday} done today` }) : null]);
  }

  function rosterCard(bots, counts) {
    const filters = tabs(ROSTER_FILTERS, roster, { needs: counts.needs }, key => { roster = key; signature = ''; draw(); }, 'bb-filter');
    const links = h('span', { class: 'bb-links' }, [quiet('Ready-made', () => openNewBot({ gallery: true })), quiet('Team map', () => teamNavigate('botsTeamMap'))]);
    const tiles = h('div', { class: 'bb-tiles' });
    for (const bot of bots) {
      const mark = listMark(bot);
      if (!keepsMark(roster, mark)) continue;
      const tag = mark.kind === 'count' ? h('span', { class: 'bb-tile-badge' }, [badge(mark.n)]) : mark.kind === 'working' || mark.kind === 'idle' ? h('span', { class: `bb-tile-dot is-${mark.kind}`, 'aria-hidden': 'true' }) : null;
      tiles.append(h('button', { type: 'button', class: `bb-tile rd-press${mark.kind === 'off' ? ' is-off' : ''}`, 'data-agent-id': bot.id, onclick: () => openBot(bot.id) },
        [h('span', { class: 'bb-tile-face' }, [agentAvatar(bot, 40), tag]), h('span', { class: 'bb-tile-name', text: bot.name || 'Bot' })]));
    }
    if (roster === 'all') {
      tiles.append(h('button', { type: 'button', class: 'bb-tile bb-tile-new rd-press', 'aria-label': 'Make a bot', onclick: () => openNewBot() }, [h('span', { class: 'bb-tile-dash' }, [icon('plus', { size: 16 })]), h('span', { class: 'bb-tile-name', text: 'New' })]));
      const teams = teamGroups(bots, departments).filter(team => !team.ungrouped && team.members.length);
      if (teams.length) tiles.append(h('span', { class: 'bb-tiles-rule', 'aria-hidden': 'true' }));
      for (const team of teams) {
        const needs = team.members.reduce((sum, bot) => { const mark = listMark(bot); return sum + (mark.kind === 'count' ? mark.n : 0); }, 0);
        tiles.append(h('button', { type: 'button', class: 'bb-tile bb-team-tile rd-press', 'data-team-id': team.id, onclick: () => teamNavigate('botsTeamMap', String(team.id).startsWith('section_') || team.ungrouped ? {} : { departmentId: team.id }) },
          [h('span', { class: 'bb-team-faces' }, [faces(team.members, 30, 7), needs ? h('span', { class: 'bb-team-badge' }, [badge(needs)]) : null]), h('span', { class: 'bb-tile-name', text: team.name })]));
      }
    }
    return h('section', { class: 'bb-card bb-roster', 'aria-label': 'Your bots' }, [h('div', { class: 'bb-roster-head' }, [filters, links]), tiles]);
  }

  function rightColumn(bots) {
    const working = bots.filter(bot => listMark(bot).kind === 'working');
    const out = [];
    if (working.length) {
      // Stop all: every running bot turn, card run and routine run of this owner (POST /api/bot-attention/stop-all); a server without
      // it: the turns this window knows.
      const stop = line('Stop all', 'square', async () => {
        try { await api('/api/bot-attention/stop-all', { method: 'POST', body: '{}', toast: false }); }
        catch {
          const stream = await import('./chatStream.js');
          for (const turn of stream.listInFlight()) if (turn.status === 'processing' && (turn.bot || turn.agentId)) stream.stopTurn(turn.sessionId, { bot: true });
        }
        await refresh(true);
      });
      out.push(h('section', { class: 'bb-card bb-side', 'aria-label': 'Working now' }, [h('div', { class: 'bb-side-head' }, [h('h2', { text: 'Working now' }), stop]),
        h('div', { class: 'bb-side-list' }, working.map(bot => {
          const progress = bot.progress && Number(bot.progress.total) > 0 ? bot.progress : null;
          return h('button', { type: 'button', class: 'bb-work rd-press', onclick: () => openBot(bot.id) }, [agentAvatar(bot, 22), h('span', { class: 'bb-work-text' }, [
            h('span', { class: 'bb-work-top' }, [h('span', { class: 'bb-work-title', text: progress?.title || bot.status_detail || bot.name }), progress ? h('span', { class: 'bb-work-n', text: `${progress.done} of ${progress.total}` }) : null]),
            h('span', { class: `bb-bar${progress ? '' : ' is-running'}`, 'aria-hidden': 'true' }, [h('span', { style: progress ? `width:${Math.round(100 * Math.min(1, progress.done / progress.total))}%` : '' })])])]);
        }))]));
    }
    const now = Date.now(), end = new Date(); end.setDate(end.getDate() + 1); end.setHours(23, 59, 59, 999);
    const soon = automations.filter(item => item.enabled && item.nextAt && item.nextAt > now && item.nextAt <= end.getTime()).sort((a, b) => a.nextAt - b.nextAt).slice(0, 4);
    if (soon.length) {
      out.push(h('section', { class: 'bb-card bb-side', 'aria-label': 'Later today' }, [h('div', { class: 'bb-side-head' }, [h('h2', { text: 'Later today' }), quiet('Automations', () => go({ tab: 'botsAutomations' }))]),
        h('div', { class: 'bb-side-list' }, soon.map(item => {
          const when = new Date(item.nextAt), tomorrow = when.toDateString() !== new Date().toDateString();
          const bot = botsBy().get(item.botId);
          return h('div', { class: 'bb-later' }, [h('span', { class: 'bb-later-time', text: tomorrow ? 'Tomorrow' : when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase() }),
            bot ? agentAvatar(bot, 16) : null, h('span', { class: 'bb-later-title', text: item.name })]);
        }))]));
    }
    return out.length ? h('div', { class: 'bb-right' }, out) : null;
  }

  function draw() {
    if (disposed || !agents) return;
    const bots = visibleBots(agents);
    const later = readLater();
    const sets = briefingRows(rows, later);
    const next = JSON.stringify([roster, brief, unread, bots.map(b => [b.id, b.name, b.status, b.status_detail, b.needs_you, b.enabled, b.section, b.color, b.avatar, b.progress]),
      departments.map(d => [d.id, d.name]), rows.map(r => [r.id, r.status, r.read, r.done, r.bucket, r.revision]), automations.map(a => [a.key, a.nextAt]), Object.keys(later).length, offer.key(sets.needs.length)]);
    if (next === signature) return;
    signature = next;
    const list = listButton();
    if (!bots.length) {
      head.replaceChildren(h('h1', { class: 'bb-title bb-title-phone', text: 'Bots' }), list);   // a phone's menu button sits beside a title
      head.classList.add('is-empty');
      body.replaceChildren(h('div', { class: 'bb-empty' }, [botKip({ id: 'bots-home-empty' }, { size: 72, state: 'idle', beat: 'arrive' }),
        h('span', { class: 'bb-empty-title', text: 'No bots yet' }), h('span', { class: 'bb-empty-line', text: 'A name, a job and a memory of its own.' }),
        h('span', { class: 'bb-empty-tools' }, [line('Ready-made', 'layout-grid', () => openNewBot({ gallery: true })), gold('Make a bot', 'plus', () => openNewBot())])]));
      return;
    }
    head.classList.remove('is-empty');
    head.replaceChildren(h('div', { class: 'bb-head-lead' }, [list, h('div', { class: 'bb-head-text' }, [h('span', { class: 'bb-date', text: dateLine() }), h('h1', { class: 'bb-title', text: unread && !sets.needs.length ? 'Bots' : headline(sets.needs.length) })])]), toolsSlot);
    const counts = { needs: bots.filter(bot => listMark(bot).kind === 'count').length };
    const switcher = tabs(BRIEF_TABS, brief, { needs: sets.needs.length, reports: sets.newReports.length }, key => { brief = key; signature = ''; draw(); }, 'bb-switch');
    const left = h('div', { class: 'bb-left' }, [h('div', { class: 'bb-left-head' }, [switcher, quiet('Open inbox', () => inboxPanel())])]);
    const [first, ...others] = sets.waiting;
    const moreNote = n => (n > 0 ? `${n} more` : '');
    const newNote = sets.newReports.length ? `${sets.newReports.length} new` : '';
    const parts = brief === 'brief' ? [first ? lead(first) : null, section('Needs you', moreNote(others.length), others, 'needs'), section('Reports', newNote, sets.reports, 'report')]
      : brief === 'needs' ? [first ? lead(first) : null, section('Needs you', moreNote(others.length), others, 'needs')]
        : brief === 'reports' ? [section('Reports', newNote, sets.reports, 'report')]
          : [section('Done', '', sets.done.slice(0, 20), 'done')];
    const learn = brief === 'brief' ? offer.node(sets.needs.length) : null;
    if (learn) left.append(learn);
    const shown = parts.filter(Boolean);
    const today = new Date().toDateString();
    left.append(...(shown.length ? shown : [clear(sets.done.filter(row => new Date((row.at || 0) * 1000).toDateString() === today).length)]));
    body.replaceChildren(rosterCard(bots, counts), h('div', { class: 'bb-cols' }, [left, rightColumn(bots)]));
  }

  const readAgents = changedAgentsReader(api);
  async function refresh(force = false) {
    const at = ++version;
    try {
      const next = await readAgents(!agents || force === true || !!force?.type);
      if (disposed || at !== version) return;
      if (Array.isArray(next)) agents = next;
      if (!agents) return;
      const [map, inbox, autos] = await Promise.all([
        api('/api/bot-team/map', { toast: false }).catch(() => null),
        api(INBOX, { toast: false }).catch(() => null),
        api('/api/bot-automations', { toast: false }).catch(() => null)]);
      if (disposed || at !== version) return;
      if (map) departments = Array.isArray(map.departments) ? map.departments : Array.isArray(map.teams) ? map.teams : [];
      unread = !Array.isArray(inbox?.rows);   // what was read before stays; nothing read is never told as nothing there
      if (!unread) rows = inbox.rows;
      if (autos) {
        const names = new Map(agents.map(bot => [bot.id, bot.name]));
        automations = buildItems(Array.isArray(autos) ? autos : autos.items || autos.automations || [], { botName: id => names.get(id) || '' });
      }
      draw();
    } catch {
      if (!disposed && at === version && !agents) body.replaceChildren(h('p', { class: 'bb-message', role: 'alert', text: 'Bots could not load. Try opening this page again.' }));
    }
  }
  const onAgents = () => refresh(true);
  document.addEventListener('jarvis:agents-changed', onAgents);
  const timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  await refresh(true);
  return () => {
    disposed = true; ++version; clearInterval(timer); disposeTools(); offer.dispose();
    document.removeEventListener('jarvis:agents-changed', onAgents);
    container.classList.remove('bots-v24-page', 'bb-view');
  };
}

