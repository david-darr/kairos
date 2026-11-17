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
//   Outward       PATCH /api/agents/:id { outbound: { policy, daily_cap } }, the "Messages outside the app" setting (Ask or Allow).
//   Connections   GET /api/bots/:id/access, the same read the Access grants page draws.
// Every row that is not one of those opens the panel (openBotSettings) on the section it stands for.
import { api, toast } from './api.js';
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { Group, Caps, Row, Pill, GlassSwitch, HoldButton } from './botsPageParts.js';
import { changeLevel, levelOptions, labelOf, messageOf } from './botsApprovalModel.js';
import { appSummary, formFrom } from './botsGrantsModel.js';
import { openBotSettings } from './botsPanelHost.js';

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

const appIcon = id => (/google|email|mail|gmail/i.test(id) ? 'mail' : /browser|web/i.test(id) ? 'globe' : 'plug');
const scopeWord = { read: 'Read only', write: 'Read and change' };

// ctx: { agent(), threadId(), onChanged() }
export function mountAccess(host, ctx) {
  const root = h('div', { class: 'bots-access' });
  host.replaceChildren(root);
  let disposed = false, view = null, outbound = null, access = null, models = [], channels = [], budget = null, busy = false, failure = '', timer = 0, signature = '';
  const base = () => `/api/bots-approvals/${encodeURIComponent(ctx.agent().id)}`;
  const post = (tail, body) => api(`${base()}${tail}`, { method: 'POST', body: JSON.stringify(body), toast: false });
  const desktop = () => (typeof window !== 'undefined' ? window.jarvis?.botApprovals : null);
  const open = (section, options = {}) => openBotSettings(ctx.agent().id, { section, ...options });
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
    if (level) { view = level; failure = ''; }
    outbound = money; access = apps; budget = spend;
    models = Array.isArray(modelList) ? modelList : []; channels = Array.isArray(channelList) ? channelList : [];
    draw();
  }

  async function choose(target) {
    if (busy || !view) return;
    busy = true; signature = ''; draw();
    const result = await changeLevel({ post, desktop: desktop() }, { view, target, scope: 'bot', threadId: null });
    busy = false;
    if (disposed) return;
    if (!result.ok) toast(result.message, 'error');
    else ctx.onChanged?.();
    await load();
  }

  async function setOutbound(policy) {
    const agent = ctx.agent();
    const cap = agent.outbound?.daily_cap ?? outbound?.cap ?? 25;
    try {
      await api(`/api/agents/${encodeURIComponent(agent.id)}`, { method: 'PATCH', body: JSON.stringify({ outbound: { policy, daily_cap: cap } }), toast: false });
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
    const full = view?.mode === 'full';
    const body = h('div', { class: 'bots-ggroup bots-outward', 'data-row': 'outward' });
    const copy = h('p', { class: 'bots-outward-copy', id: 'bots-outward-copy',
      text: `Let ${agent.name} send messages outside the app without asking. Anything it sends leaves your computer and cannot be pulled back.` });
    body.append(copy);
    if (policy === 'allow') {
      const used = outbound?.policy === 'allow' ? `${outbound.used} of ${outbound.cap} outside messages used today.` : '';
      body.append(h('p', { class: 'bots-outward-state', role: 'status', tabindex: '-1', 'data-state': 'allowed', 'aria-label': `Outside messages: ${`Allowed. ${used}`.trim()}`, text: `Allowed. ${used}`.trim() }),
        h('button', { type: 'button', class: 'bots-btn rd-press', 'data-action': 'ask-again', text: 'Ask before sending again', onclick: () => setOutbound('ask') }));
    } else {
      body.append(HoldButton({ label: 'Press and hold to allow', holdLabel: 'Keep holding to allow', describedBy: 'bots-outward-copy', onDone: () => setOutbound('allow') }));
      body.append(h('p', { class: 'bots-outward-hint', text: full ? 'At Full approval it already sends on its own.' : 'Hold for a second. A click or a tap does nothing.' }));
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

  function draw() {
    if (disposed) return;
    const agent = ctx.agent();
    const next = JSON.stringify([view, outbound, access?.apps?.map(a => [a.id, a.scope, a.available]), models.length, channels.length, budget?.spent_usd, budget?.monthly_usd, busy, failure,
      agent.name, agent.endpoint_id, agent.model_override, agent.model_effort, agent.deliver_to_channel, agent.outbound]);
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
      Row({ iconName: 'sliders-horizontal', title: 'Model', hint: modelHint(), onClick: () => open('model'), className: 'bots-model-row' }),
      spendRow(),
      Row({ iconName: 'hash', title: 'Channels', hint: channelHint(), onClick: () => open('delivery') }),
    ]);
    const left = h('div', { class: 'bots-access-col' }, [Caps(`How ${agent.name} acts`), act, Caps('Outward actions'), outward()]);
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
    dispose() { disposed = true; ++generation; clearInterval(timer); document.removeEventListener('jarvis:agents-changed', onChanged); root.remove(); },
    refresh: load,
    redraw() { signature = ''; draw(); },
  };
}
