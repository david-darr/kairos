// A bot's Access section (round 2, 2026-11-17): the mock's "Bot · Access" board. One page, grouped rows:
//   How it acts            Approvals (a gold switch), Model, Spend limit, Channels
//   Outward actions        press and hold (0.9 s) to let it send outside messages without asking
//   Connections it can use rows with a status pill, one per connected app
//   Everything else        a row for every other settings page, each opening the existing bot panel on that page
//
// Nothing here is a new setting. Each control writes through the call it always did:
//   Approvals     GET/POST /api/bots-approvals/:id, changeLevel() in botsApprovalModel.js. A lower level saves at once; a higher
//                 one is a request that the Kairos desktop app confirms itself (window.jarvis.botApprovals.elevate). This page
//                 only starts that request, exactly as the Permissions section does.
//   Model choice  botsModelChoice.js (GET/POST /api/bots/:id/models), in place of the Model row where the server offers it.
//   Outward       PATCH /api/agents/:id { outbound: { policy, daily_cap } }, the "Messages outside the app" setting (Ask or Allow).
//   Post publicly, Spend money, Delete for good: where the server enforces them (services/bot_outward.py), GET and PUT
//                 /api/agents/:id/outward-switches, held to allow. This is their one place; a bot cannot reach them.
//   Connections   GET /api/bots/:id/access, the same read the Access grants page draws.
// Every row that is not one of those opens the panel (openBotSettings) on the section it stands for.
import { api, toast } from './api.js';
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { Group, Caps, Row, Pill, GlassSwitch, HoldButton } from './botsPageParts.js';
import { changeLevel, fullAllowanceText, levelOptions, labelOf, messageOf } from './botsApprovalModel.js';
import { appSummary, formFrom } from './botsGrantsModel.js';
import { openBotSettings } from './botsPanelHost.js';
import { fieldFeatureOn } from './fieldFeatures.js';
import { mountModelSection } from './botsModelChoice.js';
import { botsOutwardOn } from './botsRedesign.js';
import { withReach } from './botsEditImpact.js';

// What this bot learns and may use of shared know-how (the `know_how` host feature; Designs/Know-how).
const LEARNING = [['shared', 'Shared', name => `What ${name} learns helps every chat and bot.`],
  ['private', 'Private', name => `${name} uses shared know-how, but keeps what it learns to itself.`],
  ['off', 'Off', name => `${name} learns nothing and uses no know-how.`]];
const learningLine = (mode, name) => LEARNING.find(([id]) => id === mode)?.[2](name) || '';

// The settings pages that are not one of the four rows above, in the order a person looks for them.
export const MORE_ROWS = [
  ['overview', 'info', 'Overview and setup', 'What is set up and what is left'],
  ['identity', 'pencil', 'Name, job and look', 'Its face, name and what it is for'],
  ['soul', 'brain', 'Instructions', 'How it works and how it replies'],
  ['skills', 'sparkles', 'Skills', 'What it can use'],
  ['memory', 'book-open', 'Memory', 'What it remembers'],
  ['library', 'folder', 'Library', 'Its notes, skills and conversations'],
  ['computer', 'monitor', 'Computer', 'Where it works and its saved logins'],
  ['permissions', 'shield', 'Permissions and limits', 'Always-allowed commands, runs per day, on or off'],
  ['voice', 'bell', 'Voice and alerts', 'Notifications, its voice and call mode'],
  ['who', 'users', 'Who can see it', 'Sharing and visibility'],
  ['history', 'history', 'History', 'Changes you can undo'],
  ['usage', 'gauge', 'Usage', 'Runs, cost and where it went'],
];

// The outward switches: the server's key, the row, its name. (The Spend limit is the row named "spend".)
const OUTWARD = [['post', 'post', 'Post publicly'], ['spend', 'spend-money', 'Spend money'], ['delete', 'delete-for-good', 'Delete for good']];

const appIcon = id => (/google|email|mail|gmail/i.test(id) ? 'mail' : /browser|web/i.test(id) ? 'globe' : 'plug');
const scopeWord = { read: 'Read only', write: 'Read and change' };

// ctx: { agent(), threadId(), onChanged() }
export function mountAccess(host, ctx) {
  const root = h('div', { class: 'bots-access' });
  host.replaceChildren(root);
  let disposed = false, view = null, outbound = null, access = null, models = [], channels = [], budget = null, looked = false, busy = false, failure = '', timer = 0, signature = '';
  let learning = null;   // null while know-how is off for this person
  const held = botsOutwardOn();   // the three outward switches have their rows
  let allowed = null;    // what is in force for them: null until it is read, 'failed' when it could not be
  // The model, and the models it may pick from. Until the server offers it, the plain Model row shows.
  const choice = mountModelSection({ agent: () => ctx.agent(), openModel: () => open('model'), onChanged: () => ctx.onChanged?.() });
  const base = () => `/api/bots-approvals/${encodeURIComponent(ctx.agent().id)}`;
  const post = (tail, body) => api(`${base()}${tail}`, { method: 'POST', body: JSON.stringify(body), toast: false });
  const desktop = () => (typeof window !== 'undefined' ? window.jarvis?.botApprovals : null);
  // The 2.4.0 chat page opens a setting in its side card (ctx.openSettings); elsewhere it is the panel, as before.
  const open = (section, options = {}) => (ctx.openSettings && !options.page && !options.card ? ctx.openSettings(section) : openBotSettings(ctx.agent().id, { section, ...options }));
  const openComputer = (tab, opener) => (ctx.openComputer ? ctx.openComputer(tab) : import('./botsWorkbenchHost.js').then(m => m.openWorkbench(ctx.agent().id, { threadId: ctx.threadId?.(), tab, opener })));
  let generation = 0;

  async function load() {
    const mine = ++generation;
    const id = encodeURIComponent(ctx.agent().id);
    const [level, money, apps, modelList, channelList, spend] = await Promise.all([
      api(base(), { toast: false }).catch(error => { failure = messageOf(error); return null; }),
      api(`${base()}/outbound`, { toast: false }).catch(() => null),
      api(`/api/bots/${id}/access`, { toast: false }).catch(() => null),
      models.length ? models : api('/api/models', { toast: false }).catch(() => []),
      channels.length ? channels : api('/api/channels', { toast: false }).catch(() => []),
      api('/api/bot-usage/budget', { toast: false }).catch(() => null),
    ]);
    if (disposed || mine !== generation) return;
    const [mode, may] = await Promise.all([readLearning(id), readAllowed(id), choice.load()]);
    if (disposed || mine !== generation) return;
    learning = mode; allowed = may;
    if (level) { view = level; failure = ''; }
    looked = true;
    outbound = money; access = apps; budget = spend;
    models = Array.isArray(modelList) ? modelList : []; channels = Array.isArray(channelList) ? channelList : [];
    draw();
  }

  const readAllowed = id => (held ? api(`/api/agents/${id}/outward-switches`, { toast: false }).then(found => found.switches, () => 'failed') : null);
  async function setAllowed(key, row, on) {
    try { await api(`/api/agents/${encodeURIComponent(ctx.agent().id)}/outward-switches`, { method: 'PUT', body: JSON.stringify({ [key]: on }) }); allowed = { ...allowed, [key]: on }; }
    catch { load(); }   // api() has said why; what is saved is read again
    if (disposed) return;
    signature = ''; draw();
    // The key that was held may still be down, so focus goes to the state, never to the button that undoes it.
    root.querySelector(`[data-row="${row}"] ${allowed?.[key] ? '.bv-ac-state' : 'button'}`)?.focus({ preventScroll: true });
  }
  function outwardRow([key, row, label]) {
    const on = allowed?.[key];
    return tileRow(label, '',
      typeof on !== 'boolean' ? h('span', { class: 'bv-faint', role: 'status', text: allowed ? 'Could not load' : 'Loading…' }) : [
        h('span', { class: 'bv-ac-state', role: 'status', tabindex: '-1', text: on ? 'Allowed' : 'Off' }),
        on ? h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'stop', 'aria-label': `Turn off: ${label}`, text: 'Turn off', onclick: () => setAllowed(key, row, false) })
          : HoldButton({ label: 'Hold to allow', holdLabel: 'Keep holding', className: 'bv-ac-hold', describedBy: `bv-${row}-copy`, onDone: () => setAllowed(key, row, true) })], { 'data-row': row, id: `bv-${row}-copy` });
  }

  async function readLearning(id) {
    if (!await fieldFeatureOn('know_how')) return null;
    const status = await api('/api/know-how/status', { toast: false }).catch(() => null);
    if (!status?.on) return null;
    return (await api(`/api/know-how/bots/${id}/mode`, { toast: false }).catch(() => null))?.mode || null;
  }
  // Saves at once, as every other row here does.
  async function setLearning(mode) {
    if (mode === learning) return;
    const was = learning;
    learning = mode; signature = ''; draw();
    root.querySelector(`[data-row="learning"] [data-mode="${mode}"]`)?.focus({ preventScroll: true });
    try { await api(`/api/know-how/bots/${encodeURIComponent(ctx.agent().id)}/mode`, { method: 'PUT', body: JSON.stringify({ mode }) }); }
    catch { learning = was; signature = ''; draw(); }
  }
  const learningSwitch = () => h('div', { class: 'bv-seg', role: 'radiogroup', 'aria-label': 'Learning' }, LEARNING.map(([mode, label]) => h('button', { type: 'button', role: 'radio', class: 'rd-press', 'data-mode': mode,
    'aria-checked': String(mode === learning), 'aria-selected': String(mode === learning), text: label, onclick: () => setLearning(mode) })));

  async function choose(target) {
    if (busy || !view) return;
    busy = true; signature = ''; draw();
    const result = await changeLevel({ post, desktop: desktop() }, { view, target, scope: 'bot', threadId: null });
    busy = false;
    if (disposed) return;
    if (!result.ok) toast(result.message, 'error');
    else {
      ctx.onChanged?.();
    }
    await load();
  }

  async function setOutbound(policy) {
    const agent = ctx.agent();
    const cap = agent.outbound?.daily_cap ?? outbound?.cap ?? 25;
    try {
      const change = { outbound: { policy, daily_cap: cap, ...(policy === 'ask' ? { always_ask: true } : {}) } };     // kept at Full too
      await withReach(agent.id, change, () => api(`/api/agents/${encodeURIComponent(agent.id)}`, { method: 'PATCH', body: JSON.stringify(change), toast: false }));
      toast(policy === 'allow' ? `${agent.name} can now send outside messages without asking.` : `${agent.name} will ask before each outside message.`, 'success');
      ctx.onChanged?.();
    } catch (error) { toast(messageOf(error), 'error'); }
    await load();
  }

  // -- How it acts -------------------------------------------------------------------------------
  function approvals() {
    const agent = ctx.agent();
    const row = h('div', { class: 'bots-grow bots-grow-wrap', 'data-row': 'approvals' });
    row.append(
      h('span', { class: 'bots-grow-ico', 'aria-hidden': 'true' }, [icon('shield', { size: 17 })]),
      h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-title', text: 'Approvals' }), h('span', { class: 'bots-grow-hint', text: `When ${agent.name} must ask you first` })]));
    if (failure && !view) { row.append(h('span', { class: 'bots-grow-hint', role: 'alert', text: `Approvals could not load. ${failure}` })); return row; }
    if (!view) { row.append(h('span', { class: 'bots-grow-hint', role: 'status', text: 'Loading…' })); return row; }
    const levels = levelOptions(view).filter(level => level.value !== 'custom' || view.bot_mode === 'custom');
    const current = view.bot_mode;
    const sw = GlassSwitch({ kind: 'radio', gold: true, label: 'Approvals', value: current, className: 'bots-approvals-switch',
      options: levels.map(level => ({ value: level.value, label: level.label, disabled: level.disabled && level.value !== current,
        title: `${level.hint}${level.raise ? ' Confirming this opens a prompt in the desktop app.' : ''}` })),
      onChange: value => choose(value) });
    const blurb = levels.find(level => level.value === current)?.hint || '';
    const note = view.reason || (current !== view.mode ? `Saved as ${labelOf(current)}, in force as ${labelOf(view.mode)}.` : blurb);
    row.append(sw, h('p', { class: 'bots-grow-note', 'data-note': 'approvals', text: note }));
    return row;
  }

  function modelHint() {
    const agent = ctx.agent();
    const found = models.find(model => model.id === agent.endpoint_id);
    const name = found?.name || (agent.endpoint_id ? agent.endpoint_id : 'Default model');
    return [name, agent.model_override, agent.model_effort ? `thinking ${agent.model_effort}` : ''].filter(Boolean).join(' · ');
  }
  function spendRow() {
    if (!budget) return Row({ iconName: 'circle-dollar', title: 'Spend limit', hint: 'Usage and the monthly cap', onClick: () => go('settings', { section: 'bot-usage' }) });
    const cap = budget.monthly_usd;
    const spent = Number(budget.spent_usd) || 0;
    const money = value => `$${value >= 100 ? Math.round(value) : value.toFixed(2).replace(/\.00$/, '')}`;
    const hint = cap == null ? `No monthly cap set. ${money(spent)} so far this month, all bots.` : `${money(spent)} of ${money(cap)} this month, all bots`;
    return Row({ iconName: 'circle-dollar', title: 'Spend limit', hint, value: cap ? `${Math.min(999, Math.round(spent / cap * 100))}%` : '', onClick: () => go('settings', { section: 'bot-usage' }) });
  }
  const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
  function channelHint() {
    const agent = ctx.agent();
    const chosen = agent.deliver_to_channel || '';
    const found = channels.find(channel => channel.id === chosen);
    const text = chosen ? (found?.label || chosen) : 'In the app only';
    const connected = channels.filter(channel => channel.configured !== false).length;
    return `${text}${connected ? ` · ${connected} connected` : ''}`;
  }

  // -- Outward actions -------------------------------------------------------------------------------
  function outward() {
    const agent = ctx.agent();
    const policy = agent.outbound?.policy || outbound?.policy || 'ask';
    const atFull = view?.mode === 'full', asks = agent.outbound?.always_ask === true;
    const body = h('div', { class: 'bots-ggroup bots-outward', 'data-row': 'outward' });
    if (atFull && !asks) {     // the level lets it send; asking first is still theirs to choose
      body.append(h('p', { class: 'bots-outward-state', role: 'status', tabindex: '-1', 'data-state': 'full', text: fullAllowanceText(outbound) }),
        h('button', { type: 'button', class: 'bots-btn rd-press', 'data-action': 'ask-again', text: 'Ask before sending', onclick: () => setOutbound('ask') }));
      return body;
    }
    const copy = h('p', { class: 'bots-outward-copy', id: 'bots-outward-copy',
      text: `Let ${agent.name} send messages outside the app without asking. Anything it sends leaves your computer and cannot be pulled back.` });
    body.append(copy);
    if (policy === 'allow') {
      const used = outbound?.policy === 'allow' ? `${outbound.used} of ${outbound.cap} outside messages used today.` : '';
      body.append(h('p', { class: 'bots-outward-state', role: 'status', tabindex: '-1', 'data-state': 'allowed', 'aria-label': `Outside messages: ${`Allowed. ${used}`.trim()}`, text: `Allowed. ${used}`.trim() }),
        h('button', { type: 'button', class: 'bots-btn rd-press', 'data-action': 'ask-again', text: 'Ask before sending again', onclick: () => setOutbound('ask') }));
    } else {
      body.append(HoldButton({ label: 'Press and hold to allow', holdLabel: 'Keep holding to allow', describedBy: 'bots-outward-copy', onDone: () => setOutbound('allow') }));
      body.append(h('p', { class: 'bots-outward-hint', text: 'Hold for a second. A click or a tap does nothing.' }));
    }
    return body;
  }

  // -- Connections --------------------------------------------------------------------------------------
  function connections() {
    const apps = access?.apps || [];
    // What each app is set to is the grants form's own reading (botsGrantsModel.js formFrom), so this page and the Access grants page agree.
    const form = access ? formFrom(access) : { apps: {} };
    const rows = apps.map(app => {
      const state = form.apps[app.id];
      const pill = app.available === false ? Pill('Unavailable', 'warn') : state?.on ? Pill(scopeWord[state.scope] || 'On', 'ok') : Pill('Off', 'off');
      return Row({ iconName: appIcon(app.id || ''), title: app.name || app.id, hint: appSummary(app), pill, onClick: () => open('access'), className: 'bots-conn-row' });
    });
    if (!access) rows.push(Row({ iconName: 'plug', title: 'Apps and tools', hint: 'Open the apps this bot can use', onClick: () => open('access') }));
    else if (!apps.length) rows.push(Row({ iconName: 'plug', title: 'No apps connected yet', hint: 'Connect one and choose what this bot may do with it', onClick: () => open('access') }));
    else rows.push(Row({ iconName: 'wrench', title: 'All apps and tools', hint: 'Sign-ins, tool servers and what each tool may do', onClick: () => open('access') }));
    return Group(rows);
  }

  // 2.4.0 as drawn (bots_redesign, Designs/Bots "Fourth set"): one 720 px column of tiles. How it acts (Approvals as one
  // segmented choice, Model, Spend limit with a thin bar, Channels as chips and Add), Outward actions (Send messages:
  // Ask, or held to allow), Connections (count on; each with what it may reach and its state), Everything else in two
  // columns of links. Every control writes through the same calls as the page below.
  const drawn = () => document.documentElement?.classList?.contains('bots-v24');
  const tileRow = (title, detail, right, attrs = {}) => h('div', { class: 'bv-ac-row', ...attrs }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: title }), detail ? h('span', { class: 'bv-row-detail', text: detail }) : null]), h('span', { class: 'bv-ac-right' }, [].concat(right).filter(Boolean))]);
  const head24 = (title, count = '') => h('div', { class: 'bv-ib-head' }, [h('h3', { text: title }), count ? h('span', { class: 'bv-ib-count', text: count }) : null]);
  function draw24() {
    const agent = ctx.agent();
    const next = JSON.stringify(['v24', view, outbound, access?.apps?.map(a => [a.id, a.scope, a.available]), models.length, channels.length, budget?.spent_usd, budget?.monthly_usd, looked, busy, failure,
      agent.name, agent.endpoint_id, agent.model_override, agent.deliver_to_channel, agent.outbound, learning, allowed, choice.offered()]);
    if (next === signature) return;
    signature = next;
    let approvalsRight;
    if (!view) approvalsRight = h('span', { class: 'bv-faint', role: failure ? 'alert' : 'status', text: failure ? `Could not load. ${failure}` : 'Loading…' });
    else {
      const levels = levelOptions(view);
      approvalsRight = h('div', { class: 'bv-seg', role: 'radiogroup', 'aria-label': 'Approvals' }, levels.map(level => h('button', { type: 'button', role: 'radio', class: 'rd-press', 'data-level': level.value,
        'aria-checked': String(level.value === view.bot_mode), 'aria-selected': String(level.value === view.bot_mode), disabled: busy || (level.disabled && level.value !== view.bot_mode) ? true : undefined, title: level.hint, text: level.label,
        onclick: () => (level.value === 'custom' ? open('permissions') : choose(level.value)) })));
    }
    // Spend limit: this Kairos keeps one monthly cap for all bots (GET /api/bot-usage/budget).
    const money = value => `$${value >= 100 ? Math.round(value) : Number(value).toFixed(2).replace(/\.00$/, '')}`;
    const cap = budget?.monthly_usd, spent = Number(budget?.spent_usd) || 0;
    const spend = h('button', { type: 'button', class: 'bv-ac-spend rd-press', onclick: () => go('settings', { section: 'bot-usage' }) }, [
      !budget ? h('span', { class: 'bv-ac-spend-top' }, [h('span', { class: 'bv-faint', role: 'status', text: looked ? 'Could not load' : 'Loading…' })]) : h('span', { class: 'bv-ac-spend-top' }, [h('span', { text: cap == null ? 'No limit' : `${money(cap)} a month` }), h('span', { class: 'bv-faint', text: `${money(spent)} so far` })]),
      budget && h('span', { class: 'bv-bar' }, [h('i', { style: `width:${cap ? Math.min(100, Math.max(2, Math.round(spent / cap * 100))) : 0}%` })])]);
    const connected = channels.filter(channel => channel.configured !== false);
    const chips = [...connected.slice(0, 3).map(channel => h('button', { type: 'button', class: `bv-chip rd-press${channel.id === agent.deliver_to_channel ? ' is-on' : ''}`, text: channel.label || channel.id, onclick: () => open('delivery') })),
      h('button', { type: 'button', class: 'bv-chip rd-press', text: 'Add', onclick: () => open('delivery') })];
    const acts = h('div', { class: 'bv-ac-tile' }, [
      tileRow('Approvals', '', approvalsRight, { 'data-row': 'approvals' }),
      choice.offered() ? null : tileRow('Model', '', h('button', { type: 'button', class: 'bv-ac-model rd-press', onclick: () => open('model') }, [icon('sparkles', { size: 14 }), h('span', { text: modelHint() })]), { 'data-row': 'model' }),
      tileRow('Spend limit', '', spend, { 'data-row': 'spend' }),
      tileRow('Channels', '', chips, { 'data-row': 'channels' }),
      learning ? tileRow('Learning', learningLine(learning, agent.name), learningSwitch(), { 'data-row': 'learning' }) : null]);
    // Outward actions: sending stays a press and hold to allow (today's rule); asking again is one click.
    const policy = agent.outbound?.policy || outbound?.policy || 'ask';
    const atFull = view?.mode === 'full', asksFirst = agent.outbound?.always_ask === true;     // at Full it sends by itself unless they chose Ask
    const sends = atFull ? !asksFirst : policy === 'allow';
    const sendRight = h('div', { class: 'bv-seg', role: 'group', 'aria-label': 'Send messages' }, [
      h('button', { type: 'button', class: 'rd-press', 'aria-pressed': String(!sends), 'aria-selected': String(!sends), text: 'Ask', onclick: () => sends && setOutbound('ask') }),
      sends ? h('button', { type: 'button', class: 'rd-press', 'aria-pressed': 'true', 'aria-selected': 'true', text: 'Allowed' })
        : HoldButton({ label: 'Allowed', holdLabel: 'Keep holding', describedBy: 'bv-send-copy', onDone: () => setOutbound('allow') })]);
    const outwardTile = h('div', { class: 'bv-ac-tile' }, [tileRow('Send messages', atFull ? fullAllowanceText({ ...outbound, always_ask: asksFirst }) : policy === 'allow' && outbound?.cap ? `Email, chat, replies · ${outbound.used || 0} of ${outbound.cap} today` : 'Email, chat, replies', sendRight, { 'data-row': 'outward', id: 'bv-send-copy', 'data-state': atFull ? 'full' : policy }), ...(held ? OUTWARD.map(outwardRow) : [])]);
    const apps = access?.apps || [];
    const form = access ? formFrom(access) : { apps: {} };
    const on = apps.filter(app => form.apps[app.id]?.on).length;
    const connTile = h('div', { class: 'bv-ac-tile' }, [
      ...apps.map(app => { const state = form.apps[app.id];
        return h('button', { type: 'button', class: 'bv-ac-conn rd-press', 'data-app': app.id, onclick: () => open('access') }, [h('span', { class: 'bv-row-icon', 'aria-hidden': 'true' }, [icon(appIcon(app.id || ''), { size: 15 })]),
          h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: app.name || app.id }), h('span', { class: 'bv-row-detail', text: state?.on ? appSummary(app) : app.available === false ? 'Unavailable' : 'Off' })]),
          h('span', { class: 'bv-switch is-static', 'aria-hidden': 'true', 'aria-checked': String(!!state?.on) }, [h('i')])]); }),
      h('button', { type: 'button', class: 'bv-ac-conn rd-press', onclick: () => open('access') }, [h('span', { class: 'bv-row-icon', 'aria-hidden': 'true' }, [icon('plus', { size: 15 })]), h('span', { class: 'bv-row-title', text: 'Add a connection' })])]);
    const links = [['its-computer', 'monitor', 'Its computer'], ...MORE_ROWS.map(([section, iconName, title]) => [section, iconName, title])];
    const more = h('div', { class: 'bv-ac-links' }, links.map(([section, iconName, title]) => h('button', { type: 'button', class: 'bv-ac-link rd-press', 'data-section': section,
      onclick: e => (section === 'its-computer' ? openComputer('computer', e.currentTarget) : open(section)) },
      [icon(iconName, { size: 15 }), h('span', { text: title }), icon('chevron-right', { size: 14 })])));
    root.replaceChildren(h('div', { class: 'bv-ib bv-ac' }, [head24(`How ${agent.name} acts`), acts, ...(choice.offered() ? [choice.node] : []), head24('Outward actions', held ? 'On at Full, off below, until you choose' : ''), outwardTile, head24('Connections', on ? `${on} on` : ''), connTile, head24('Everything else'), more]));
  }

  function draw() {
    if (disposed) return;
    if (drawn()) { draw24(); return; }
    const agent = ctx.agent();
    const next = JSON.stringify([view, outbound, access?.apps?.map(a => [a.id, a.scope, a.available]), models.length, channels.length, budget?.spent_usd, budget?.monthly_usd, looked, busy, failure,
      agent.name, agent.endpoint_id, agent.model_override, agent.model_effort, agent.deliver_to_channel, agent.outbound, learning, choice.offered()]);
    if (next === signature) return;
    signature = next;
    // Focus stays on the control being used: the Approvals switch keeps its place through a change or a refusal, and the hold button hands it to
    // "Ask before sending again" when it succeeds.
    const here = root.contains(document.activeElement) ? document.activeElement : null;
    const focus = here?.closest('[data-row]')?.dataset.row || '';
    const onHold = !!here?.closest('.bots-hold');
    const onAsk = !!here?.closest('[data-action=ask-again]');
    const onState = !!here?.closest('.bots-outward-state');
    const act = Group([
      approvals(),
      choice.offered() ? null : Row({ iconName: 'sliders-horizontal', title: 'Model', hint: modelHint(), onClick: () => open('model'), className: 'bots-model-row' }),
      spendRow(),
      Row({ iconName: 'hash', title: 'Channels', hint: channelHint(), onClick: () => open('delivery') }),
      learning ? h('div', { class: 'bots-grow bots-grow-wrap', 'data-row': 'learning' }, [
        h('span', { class: 'bots-grow-ico', 'aria-hidden': 'true' }, [icon('book-open', { size: 17 })]),
        h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-title', text: 'Learning' }), h('span', { class: 'bots-grow-hint', text: learningLine(learning, agent.name) })]),
        GlassSwitch({ kind: 'radio', gold: true, label: 'Learning', value: learning, options: LEARNING.map(([value, label]) => ({ value, label })), onChange: value => setLearning(value) })]) : null,
    ].filter(Boolean));
    const left = h('div', { class: 'bots-access-col' }, [Caps(`How ${agent.name} acts`), act, ...(choice.offered() ? [choice.node] : []), Caps('Outward actions'), outward()]);
    const right = h('div', { class: 'bots-access-col' }, [Caps(`Connections ${agent.name} can use`), connections()]);
    const more = h('div', { class: 'bots-access-more' }, [Caps(`Everything else about ${agent.name}`),
      Group([
        Row({ iconName: 'monitor', title: 'Its computer', hint: 'Watch it work: browser, files and data', onClick: e => { const opener = e.currentTarget; import('./botsWorkbenchHost.js').then(m => m.openWorkbench(agent.id, { threadId: ctx.threadId?.() || undefined, tab: 'computer', opener })).catch(problem => toast(problem.message || 'The workbench could not open.', 'error')); } }),
        ...MORE_ROWS.map(([section, iconName, title, hint]) => Row({ iconName, title, hint, onClick: () => open(section), className: `bots-more-${section}` }))], { className: 'bots-ggroup-cols' })]);
    root.replaceChildren(left, right, more);
    // After a successful hold the key or pointer may still be down: focus goes to the status line (not activatable), never to the button
    // that undoes it. Asking again hands focus back to the new hold button.
    if (onHold) (root.querySelector('.bots-outward-state') || root.querySelector('.bots-hold'))?.focus({ preventScroll: true });
    else if (onState) (root.querySelector('.bots-outward-state') || root.querySelector('.bots-hold'))?.focus({ preventScroll: true });
    else if (onAsk) (root.querySelector('.bots-hold') || root.querySelector('[data-action=ask-again]') || root.querySelector('.bots-outward-state'))?.focus({ preventScroll: true });
    else if (focus === 'approvals') root.querySelector('[data-row="approvals"] [role=radio][tabindex="0"]')?.focus({ preventScroll: true });
  }

  const onChanged = event => { if (event?.detail?.source !== 'access') load(); };
  document.addEventListener('jarvis:agents-changed', onChanged);
  timer = setInterval(() => { if (!document.hidden && !busy) load(); }, 20000);
  draw(); load();
  return {
    dispose() { disposed = true; choice.dispose(); ++generation; clearInterval(timer); document.removeEventListener('jarvis:agents-changed', onChanged); root.remove(); },
    refresh: load,
    redraw() { signature = ''; draw(); },
  };
}
