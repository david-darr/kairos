// The Inbox page's other three views as drawn (2.4.0, bots_redesign; Designs/Bots "Sixth set", boards Dark-rest-notifications,
// -activity, -inspector). Same data and calls as botsNotifications.js, botsActivity.js and botsInspector.js; only the drawing is new.
//
//   Notifications  All / Unread, Mark all read; a line per notice: unread dot, the bot's face, the title, Call back for a missed
//                  call, the time. A click opens what it is about (and marks it read).
//   Activity       Every bot and a day chip; a line per event: time, face, title, "where · detail", Open chat and Inspect.
//   Inspector      A conversation chip, All / Problems; "Runs N"; a tile per run (title, "time · length · cost") with one line
//                  per step (icon, title, detail, time taken); a failed step in the danger colour.
// mount*(root, ctx): ctx as botsRestPages gives the attention views ({args, get, post, open, openTarget}). Each returns {dispose}.
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { botKip } from './botsKip.js';
import { agentAvatar } from './agentAvatar.js';
import { BASE, entryLine, errorText, unreadCount } from './botsAttentionHost.js';

const faceOf = (bot, size = 22) => (bot?.avatar_image ? agentAvatar(bot, size) : botKip(bot || {}, { size, state: 'idle' }));
const DAY = 86400000;
const startOfDay = (ms = Date.now()) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const clock = at => new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
// "9:40" today, "Yesterday", a weekday this week, then "Dec 9".
export function whenOf(at) {
  if (!at) return '';
  const ms = at * 1000, today = startOfDay();
  if (ms >= today) return clock(at);
  if (ms >= today - DAY) return 'Yesterday';
  if (ms >= today - 6 * DAY) return new Date(ms).toLocaleDateString([], { weekday: 'long' });
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const dayKey = at => startOfDay(at * 1000);
const dayName = key => (key === startOfDay() ? 'Today' : key === startOfDay() - DAY ? 'Yesterday' : new Date(key).toLocaleDateString([], { month: 'short', day: 'numeric' }));
const seg = (label, options, value, onChange) => h('div', { class: 'bv-seg', role: 'radiogroup', 'aria-label': label }, options.map(([v, text]) =>
  h('button', { type: 'button', role: 'radio', class: 'rd-press', 'data-value': v, 'aria-checked': String(v === value), text, onclick: () => onChange(v) })));
const iconBtn = (name, label, onclick, action) => h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': label, title: label, 'data-action': action, onclick }, [icon(name, { size: 15 })]);
const note = text => h('p', { class: 'bv-quiet', role: 'status', text });
async function botsOf(ctx) { try { return (await ctx.get('/api/agents')).filter(b => !b.hidden); } catch { return []; } }

// -- Notifications ----------------------------------------------------------------------------------------------------
export async function mountNotifications(root, ctx) {
  const view = { rows: [], bots: [], filter: 'all', error: '', loaded: false };
  let disposed = false;
  async function load() {
    try {
      const [data, bots] = await Promise.all([ctx.get(`${BASE}/notifications`), view.bots.length ? view.bots : botsOf(ctx)]);
      if (disposed) return;
      view.rows = data.rows || []; view.bots = bots; view.loaded = true; view.error = '';
    } catch (error) { if (!disposed) view.error = errorText(error); }
    draw();
  }
  async function act(path, body, change) {
    const before = view.rows.map(row => ({ ...row }));
    change(); draw();
    try { await ctx.post(`${BASE}${path}`, body); } catch (error) { view.rows = before; view.error = errorText(error); draw(); }
  }
  function line(row) {
    const bot = view.bots.find(b => b.id === row.agent_id);
    const open = h('button', { type: 'button', class: 'bv-nt-open rd-press', 'aria-label': `${row.read ? '' : 'Unread. '}${row.title}` }, [
      h('span', { class: `bv-nt-dot${row.read ? '' : ' is-on'}`, 'aria-hidden': 'true' }), bot ? faceOf(bot, 22) : h('span', { class: 'bv-nt-face' }),
      h('span', { class: 'bv-nt-title', text: row.title || 'Notice' })]);
    open.addEventListener('click', async () => {
      if (!row.read) { row.read = true; ctx.post(`${BASE}/notifications/${encodeURIComponent(row.id)}/read`).catch(() => {}); }
      if (row.kind === 'done' && String(row.inbox_id || '').startsWith('item:') && row.agent_id) ctx.open('inbox', { agentId: row.agent_id, sourceId: row.inbox_id });
      else if (row.target) ctx.openTarget(row.target); else draw();
    });
    const callBack = row.call_back?.ring_id ? h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'call-back' }, [icon('phone', { size: 13 }), 'Call back']) : null;
    callBack?.addEventListener('click', async () => {
      callBack.disabled = true;
      try { const { answerRing } = await import('./ringHost.js'); await answerRing(row.call_back.ring_id); }
      catch { view.error = 'That call can no longer be returned.'; callBack.disabled = false; draw(); }
    });
    return h('div', { class: 'bv-nt', role: 'listitem', 'data-id': row.id, 'data-kind': row.kind }, [open, callBack, h('span', { class: 'bv-nt-time', text: whenOf(row.at) })]);
  }
  function draw() {
    if (disposed) return;
    const unread = unreadCount(view.rows);
    const rows = view.filter === 'unread' ? view.rows.filter(r => !r.read) : view.rows;
    const markAll = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'read-all', disabled: unread ? undefined : true,
      onclick: () => act('/notifications/read-all', {}, () => view.rows.forEach(row => { row.read = true; })) }, [icon('check', { size: 13 }), 'Mark all read']);
    root.replaceChildren(...[h('div', { class: 'bv-attn-bar' }, [seg('Show', [['all', 'All'], ['unread', 'Unread']], view.filter, v => { view.filter = v; draw(); }), h('span', { class: 'bv-push-left' }), markAll]),
      view.error ? h('p', { class: 'bv-ib-error', role: 'alert', text: view.error }) : null,
      h('div', { class: 'bv-nt-list', role: 'list' }, rows.length ? rows.map(line) : [note(view.loaded ? (view.filter === 'unread' ? 'Nothing unread.' : 'No notifications yet.') : 'Loading…')])].filter(Boolean));
  }
  draw(); await load();
  const timer = setInterval(() => { if (!document.hidden) load(); }, 20000);
  return { dispose() { disposed = true; clearInterval(timer); }, refresh: load };
}

// -- Activity ---------------------------------------------------------------------------------------------------------
export async function mountActivity(root, ctx) {
  const view = { bots: [], botId: ctx.args?.agentId || '', day: startOfDay(), entries: [], error: '', loaded: false };
  let disposed = false;
  async function load() {
    try {
      if (!view.bots.length) view.bots = await botsOf(ctx);
      const ids = view.botId ? [view.botId] : view.bots.map(b => b.id);
      const lists = await Promise.all(ids.map(id => ctx.get(`${BASE}/bots/${encodeURIComponent(id)}/activity`).then(data => (data.entries || []).map(entry => ({ ...entry, botId: id }))).catch(() => [])));
      if (disposed) return;
      view.entries = lists.flat().sort((a, b) => b.at - a.at); view.loaded = true; view.error = '';
    } catch (error) { if (!disposed) view.error = errorText(error); }
    draw();
  }
  async function menu(anchor, items) { const { openMenu } = await import('./botsUi.js'); openMenu(anchor, items, { className: 'bl-menu bv-menu' }); }
  function draw() {
    if (disposed) return;
    const bot = view.bots.find(b => b.id === view.botId);
    const who = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu', 'data-action': 'bot' }, [h('span', { class: 'bv-auto-faces', 'aria-hidden': 'true' }, (bot ? [bot] : view.bots.slice(0, 3)).map(b => faceOf(b, 16))), bot ? bot.name : 'Every bot']);
    who.addEventListener('click', () => menu(who, [{ id: '', name: 'Every bot' }, ...view.bots].map(b => ({ label: b.name, checked: view.botId === b.id ? true : undefined, onSelect: () => { view.botId = b.id; view.loaded = false; draw(); load(); } }))));
    const days = [...new Set([startOfDay(), ...view.entries.map(e => dayKey(e.at))])].sort((a, b) => b - a);
    const day = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu', 'data-action': 'day', text: dayName(view.day) });
    day.addEventListener('click', () => menu(day, days.map(key => ({ label: dayName(key), checked: key === view.day ? true : undefined, onSelect: () => { view.day = key; draw(); } }))));
    const shown = view.entries.filter(e => dayKey(e.at) === view.day);
    root.replaceChildren(...[h('div', { class: 'bv-attn-bar' }, [who, day]),
      view.error ? h('p', { class: 'bv-ib-error', role: 'alert', text: view.error }) : null,
      h('div', { class: 'bv-act-list', role: 'list' }, shown.length ? shown.map(entry => {
        const line = entryLine(entry), owner = view.bots.find(b => b.id === entry.botId), session = entry.target?.sessionId || '';
        return h('div', { class: `bv-act${line.tone === 'bad' ? ' is-bad' : ''}`, role: 'listitem', 'data-id': entry.id }, [
          h('span', { class: 'bv-act-time', text: clock(entry.at) }), owner ? faceOf(owner, 22) : h('span'),
          h('span', { class: 'bv-act-text' }, [h('span', { class: 'bv-act-title', text: line.title }), h('span', { class: 'bv-act-sub', text: line.detail || line.source })]),
          session ? iconBtn('message-square', 'Open in chat', () => ctx.openTarget(entry.target), 'open-chat') : h('span'),
          session ? iconBtn('eye', 'Inspect this conversation', () => ctx.open('inspector', { sessionId: session, agentId: entry.botId }), 'inspect') : h('span')]);
      }) : [note(view.loaded ? 'Nothing recorded on this day.' : 'Loading…')]),
      h('p', { class: 'bv-faint bv-set-small', text: 'Older events are removed after 30 days.' })].filter(Boolean));
  }
  draw(); await load();
  const timer = setInterval(() => { if (!document.hidden) load(); }, 20000);
  return { dispose() { disposed = true; clearInterval(timer); }, refresh: load };
}

// -- Inspector --------------------------------------------------------------------------------------------------------
const STEP_ICONS = [[/approv|permission|ask/i, 'shield'], [/image|picture|draw/i, 'image'], [/folder|open|list/i, 'folder'], [/read|file|doc/i, 'file-text'], [/web|browse|site/i, 'globe']];
const stepIcon = text => (STEP_ICONS.find(([re]) => re.test(text)) || [null, 'wrench'])[1];
const seconds = s => (s == null ? '' : s < 10 ? `${Math.round(s * 10) / 10} s` : s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

export async function mountInspector(root, ctx) {
  const view = { sessionId: ctx.args?.sessionId || '', agentId: ctx.args?.agentId || '', bots: [], title: '', runs: [], entries: [], filter: 'all', error: '', loaded: false };
  let disposed = false;
  async function pickFirst() {
    // Opened from the switch with no conversation: the most recent bot conversation.
    try {
      const data = await ctx.get('/api/agents/conversations');
      const first = (data.agents || []).filter(a => a.session_id).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
      if (first) { view.sessionId = first.session_id; view.agentId = first.id; }
    } catch { /* stays empty */ }
  }
  async function threadsOf(agentId) { try { return await ctx.get(`/api/sessions?agent_id=${encodeURIComponent(agentId)}`); } catch { return []; } }
  async function load() {
    try {
      if (!view.bots.length) view.bots = await botsOf(ctx);
      if (!view.sessionId) await pickFirst();
      if (!view.sessionId) { view.loaded = true; draw(); return; }
      const [data, threads] = await Promise.all([ctx.get(`${BASE}/threads/${encodeURIComponent(view.sessionId)}/events`), view.agentId ? threadsOf(view.agentId) : []]);
      if (disposed) return;
      view.runs = data.runs || []; view.entries = data.entries || [];
      view.title = (Array.isArray(threads) ? threads : []).find(t => (t.id || t.session_id) === view.sessionId)?.title || view.title || 'Conversation';
      view.loaded = true; view.error = '';
    } catch (error) { if (!disposed) view.error = errorText(error); }
    draw();
  }
  async function chooseConversation(anchor) {
    const { openMenu } = await import('./botsUi.js');
    const lists = await Promise.all(view.bots.map(async bot => (await threadsOf(bot.id)).slice(0, 5).map(t => ({ bot, id: t.id || t.session_id, title: t.title || 'Conversation' }))));
    openMenu(anchor, lists.flat().map(item => ({ label: `${item.bot.name} · ${item.title}`, checked: item.id === view.sessionId ? true : undefined,
      onSelect: () => { Object.assign(view, { sessionId: item.id, agentId: item.bot.id, title: item.title, loaded: false }); draw(); load(); } })), { className: 'bl-menu bv-menu' });
  }
  function runTile(run, steps) {
    const bad = /fail|error|stopp/i.test(run.outcome || '') || steps.some(s => s.line.tone === 'bad');
    const length = run.ended_at && run.started_at ? seconds(run.ended_at - run.started_at) : '';
    const meta = [run.started_at ? clock(run.started_at) : '', length, run.cost_usd != null ? `$${Number(run.cost_usd).toFixed(2)}` : ''].filter(Boolean).join(' · ');
    const title = run.title || run.prompt_preview || steps[0]?.line.title || (run.outcome ? `Run ${run.outcome}` : 'Run');
    return h('section', { class: `bv-tile bv-insp-run${bad ? ' is-bad' : ''}`, 'data-run-id': run.id || '' }, [
      h('div', { class: 'bv-insp-head' }, [h('span', { class: 'bv-row-title bv-push', text: title }), h('span', { class: 'bv-faint', text: meta })]),
      ...steps.map(({ entry, line }) => h('div', { class: `bv-insp-step${line.tone === 'bad' ? ' is-bad' : ''}`, 'data-id': entry.id }, [
        icon(stepIcon(`${entry.data?.type || ''} ${line.title}`), { size: 14 }),
        h('span', { class: 'bv-act-text' }, [h('span', { class: 'bv-act-title', text: line.title }), h('span', { class: 'bv-act-sub', text: line.detail || line.source })]),
        h('span', { class: 'bv-faint', text: seconds(entry.data?.duration_s) })]))]);
  }
  function draw() {
    if (disposed) return;
    const bot = view.bots.find(b => b.id === view.agentId);
    const picker = h('button', { type: 'button', class: 'bv-chip rd-press', 'aria-haspopup': 'menu', 'data-action': 'conversation' },
      view.sessionId ? [bot ? faceOf(bot, 16) : null, `${bot ? `${bot.name} · ` : ''}${view.title || 'Conversation'}`] : ['Choose a conversation']);
    picker.addEventListener('click', () => chooseConversation(picker));
    const lines = view.entries.map(entry => ({ entry, line: entryLine(entry) }));
    const byRun = new Map(view.runs.map(run => [run.id, []]));
    const loose = [];
    for (const item of lines) (byRun.get(item.entry.data?.run_id) || loose).push(item);
    for (const steps of [...byRun.values(), loose]) steps.sort((a, b) => (a.entry.at || 0) - (b.entry.at || 0));
    let tiles = view.runs.map(run => ({ run, steps: byRun.get(run.id) }));
    if (loose.length) tiles.push({ run: { id: '', title: 'Other events' }, steps: loose });
    if (view.filter === 'problems') tiles = tiles.map(t => ({ run: t.run, steps: t.steps.filter(s => s.line.tone === 'bad'), bad: /fail|error|stopp/i.test(t.run.outcome || '') })).filter(t => t.steps.length || t.bad);
    root.replaceChildren(...[h('div', { class: 'bv-attn-bar' }, [picker, h('span', { class: 'bv-push-left' }), seg('Show', [['all', 'All'], ['problems', 'Problems']], view.filter, v => { view.filter = v; draw(); })]),
      view.error ? h('p', { class: 'bv-ib-error', role: 'alert', text: view.error }) : null,
      !view.sessionId ? note(view.loaded ? 'No bot conversations yet.' : 'Loading…') : h('div', { class: 'bv-insp' }, [
        h('div', { class: 'bv-ib-head' }, [h('h3', { text: 'Runs' }), h('span', { class: 'bv-ib-count', text: String(view.runs.length) })]),
        ...(tiles.length ? tiles.map(t => runTile(t.run, t.steps)) : [note(view.loaded ? (view.filter === 'problems' ? 'No problems recorded.' : 'No runs recorded.') : 'Loading…')])])].filter(Boolean));
  }
  draw(); await load();
  const timer = setInterval(() => { if (!document.hidden && view.sessionId) load(); }, 15000);
  return { dispose() { disposed = true; clearInterval(timer); }, refresh: load };
}
