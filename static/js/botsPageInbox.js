// A bot's Inbox section (round 2, 2026-11-17): what this bot needs from you, then what it is working on, then what it finished,
// with "Made by <bot>" beside them. It draws the mock's "Bot · Inbox" board from the data the Bots inbox already has
// (GET /api/bot-attention/inbox, answered by POST .../respond, the same calls botsInbox.js makes) and from the chats in flight.
//
// Needs you is the shared needs card (.rd-needs-card). Its buttons keep the approval card's rule: the refusing one comes first in
// the DOM and in Tab order, the gold one last, nothing is focused on its own and nothing is approved by Enter alone. A question
// or a review that needs typing opens in its chat or the inbox drawer, where its own form is.
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { Group, Caps, Row, ago, reducedMotion } from './botsPageParts.js';
import { BASE, ACTION_LABELS, hasAction, kindLabel, errorText, openTarget, openAttention, get, post } from './botsAttentionHost.js';
import * as chatStream from './chatStream.js';

const POLL_MS = 15000;
const DONE_SHOWN = 6;
const REPORTS_SHOWN = 5;

// Which of a row's actions this card offers, refusing ones first. `respond` and `reply` need typing, so they open the item.
export function cardActions(row) {
  const negative = ['deny', 'skip', 'close', 'dismiss'].filter(action => hasAction(row, action));
  // A team memory proposal (kind memory, bots_briefing backend): Dismiss, gold Save fact.
  const positive = hasAction(row, 'approve') ? ['approve'] : hasAction(row, 'allow') ? ['allow'] : hasAction(row, 'save') ? ['save'] : [];
  const typed = hasAction(row, 'respond') || hasAction(row, 'reply');
  return { negative, positive, typed };
}

// ctx: { agent(), threadIds(), openChat(sessionId), onCount(n) }
export function mountInbox(host, ctx) {
  const root = h('div', { class: 'bots-inbox' });
  host.replaceChildren(root);
  let disposed = false, rows = [], loaded = false, failed = '', signature = '', busyId = '', timer = 0, allReports = false;
  const seen = new Set();   // card keys already drawn once: only a new card arrives with the rise
  const errors = new Map(); // a row's last refusal, shown on its own card until it changes

  // ctx.all (the Inbox page, every bot): rows pass ctx.all.keep(row) (search, bot, kind); nothing "working"; each line has the
  // sender's face and name; a Done group follows Reports.
  const mine = () => (ctx.all ? rows.filter(row => ctx.all.keep(row)) : rows.filter(row => row.sender?.id === ctx.agent().id || row.sender?.bot_id === ctx.agent().id));
  // One filter for the cards and the count, so the badge never says more than the cards show.
  const needsRows = () => mine().filter(row => row.bucket === 'needs-you' && row.status !== 'done');
  // Every report this bot has sent, newest first. A report is news: it is not a need and it is not "finished".
  const reportRows = () => mine().filter(row => row.kind === 'report').sort((a, b) => (b.at - a.at) || (a.id < b.id ? 1 : -1));
  const working = () => {
    if (ctx.all) return [];
    const ids = ctx.threadIds();
    const live = chatStream.listInFlight().filter(entry => entry.status === 'processing' && ids.has(entry.sessionId));
    const items = live.map(entry => ({ key: `chat:${entry.sessionId}`, text: ctx.threadTitle?.(entry.sessionId) || 'a conversation', session: entry.sessionId }));
    const agent = ctx.agent(), detail = agent.status === 'working' && agent.status_detail;
    const progress = agent.progress || null;
    for (const item of items) Object.assign(item, { step: progress?.title || detail || '', done: progress?.done, total: progress?.total });
    if (!items.length && detail) items.push({ key: 'status', text: detail, step: progress?.title || '', done: progress?.done, total: progress?.total });
    return items;
  };

  async function load() {
    try {
      const data = await get(`${BASE}/inbox`);
      if (disposed) return;
      rows = Array.isArray(data?.rows) ? data.rows : [];
      loaded = true; failed = '';
    } catch (error) {
      if (disposed) return;
      failed = errorText(error); loaded = true;
    }
    ctx.onCount?.(needsRows().length);
    draw();
  }

  const rise = key => {
    if (seen.has(key)) return {};
    seen.add(key);
    return { class: 'rd-arrive', style: `--i:${seen.size % 8}` };
  };
  const withRise = (node, key) => { const extra = rise(key); if (extra.class) { node.classList.add(extra.class); node.setAttribute('style', extra.style); } return node; };

  async function act(row, action, extra = {}) {
    if (busyId) return;
    busyId = row.id; errors.delete(row.id); draw();
    try {
      await post(`${BASE}/inbox/${encodeURIComponent(row.id)}/respond`, { action, expected_revision: row.revision, ...extra });
      busyId = '';
      settled.add(row.id); draw();
      await new Promise(resolve => setTimeout(resolve, reducedMotion() ? 0 : 900));
      settled.delete(row.id);
      await load();
    } catch (error) {
      busyId = ''; errors.set(row.id, errorText(error));
      await load();
    }
  }
  const settled = new Set();

  function needCard(row) {
    const { negative, positive, typed } = cardActions(row);
    const done = settled.has(row.id);
    const busy = busyId === row.id;
    const buttons = [
      ...negative.map(action => h('button', { type: 'button', class: 'bots-btn bots-need-soft rd-press', 'data-action': action, disabled: busy || undefined, text: ACTION_LABELS[action] || action,
        onclick: () => act(row, action) })),
      typed || (!negative.length && !positive.length) ? h('button', { type: 'button', class: `bots-btn rd-press${positive.length ? ' bots-need-soft' : ' primary bots-need-gold'}`, 'data-action': 'open', disabled: busy || undefined,
        text: hasAction(row, 'reply') && !hasAction(row, 'respond') ? 'Reply' : hasAction(row, 'respond') ? 'Answer' : 'Open',
        onclick: () => (row.target && openTarget(row.target)) || openAttention('inbox', { agentId: ctx.agent().id }) }) : null,
      ...positive.map(action => h('button', { type: 'button', class: 'bots-btn primary bots-need-gold rd-press', 'data-action': action, disabled: busy || undefined,
        text: action === 'allow' ? 'Allow once' : ACTION_LABELS[action] || 'Approve', onclick: () => act(row, action) })),
    ].filter(Boolean);
    const card = h('div', { class: `rd-needs-card bots-need-card${done ? ' is-settled' : ''}`, 'data-id': row.id, 'data-kind': row.kind, 'data-need': '' }, [
      h('div', { class: 'rd-needs-label' }, [h('span', { class: 'rd-pulse-dot is-needs', 'aria-hidden': 'true' }), `Needs you · ${kindLabel(row.kind)}`,
        h('span', { class: 'bots-need-age', text: ago(row.at) })]),
      h('div', { class: 'bots-need-q', text: row.subject }),
      row.snippet ? h('div', { class: 'bots-need-body', text: row.snippet }) : null,
      done ? h('div', { class: 'rd-needs-done bots-need-sent', role: 'status' }, [icon('check', { size: 16 }), 'Sent. The bot is carrying on.'])
        : h('div', { class: 'rd-needs-actions bots-need-actions' }, buttons),
      errors.get(row.id) ? h('p', { class: 'bots-need-error', role: 'alert', text: errors.get(row.id) }) : null,
    ]);
    return withRise(card, `need:${row.id}`);
  }

  function workingCard(item) {
    const card = h('div', { class: 'bots-icard bots-icard-working', 'data-key': item.key }, [
      h('div', { class: 'bots-icard-lab is-working' }, [h('span', { class: 'rd-pulse-dot is-working', 'aria-hidden': 'true' }), 'Working']),
      h('div', { class: 'bots-icard-x', text: item.session ? `Working in ${item.text}` : item.text }),
      h('div', { class: 'bots-prog', role: 'progressbar', 'aria-label': 'Working, the length is not known' }, [h('i')]),
    ]);
    return withRise(card, `work:${item.key}`);
  }

  function doneCard(row) {
    const bad = ['turn-failed', 'routine-failed', 'incident', 'sign-in', 'spend'].includes(row.kind);
    const click = () => (row.target && openTarget(row.target)) || openAttention('inbox', { agentId: ctx.agent().id });
    const card = h('button', { type: 'button', class: `bots-icard bots-icard-done rd-press rd-press-row${bad ? ' is-bad' : ''}`, 'data-id': row.id, onclick: click }, [
      h('div', { class: `bots-icard-lab ${bad ? 'is-bad' : 'is-done'}` }, [icon(bad ? 'circle-alert' : 'check', { size: 15 }), bad ? kindLabel(row.kind) : 'Done', h('span', { class: 'bots-need-age', text: ago(row.at) })]),
      h('div', { class: 'bots-icard-x', text: row.subject }),
    ]);
    return withRise(card, `done:${row.id}`);
  }

  // One report as a row of the page's own list kit. An unread one says so (a "New" pill and a heavier title), and
  // opening it shows that report in the inbox drawer (never a chat); opening it reads and files it.
  function reportRow(row) {
    const unread = !row.read;
    const runs = row.runs ? ` · ran ${row.runs} times` : '';
    const node = Row({ iconName: 'file-text', title: row.subject, hint: `${ago(row.at)}${runs}${row.snippet ? ` · ${row.snippet}` : ''}`,
      pill: unread ? h('span', { class: 'bots-spill is-warn', text: 'New' }) : null, className: unread ? 'is-unread' : '',
      label: `${unread ? 'Unread report. ' : 'Report. '}${row.subject}`,
      onClick: () => openAttention('inbox', { agentId: ctx.agent().id, sourceId: row.id }) });
    node.dataset.id = row.id; node.dataset.kind = 'report'; node.dataset.unread = String(unread);
    return node;
  }
  function reportsGroup(list) {
    const shown = allReports ? list : list.slice(0, REPORTS_SHOWN);
    const unread = list.filter(row => !row.read).length;
    const more = list.length > REPORTS_SHOWN ? Row({ iconName: 'chevron-down', title: allReports ? 'Show fewer' : `Show all ${list.length} reports`,
      onClick: () => { allReports = !allReports; signature = ''; draw(); } }) : null;
    const group = h('div', { class: 'bots-inbox-reports', 'data-reports': '' }, [
      Caps(unread ? `Reports · ${unread} new` : 'Reports'),
      Group([...shown.map(reportRow), more].filter(Boolean)),
    ]);
    return withRise(group, 'reports');
  }

  function madeBy() {
    const agent = ctx.agent();
    const open = name => () => openAttention(name, { agentId: agent.id });
    return h('div', { class: 'bots-inbox-side' }, [
      Caps(`Made by ${agent.name}`),
      Group([
        Row({ iconName: 'file-text', title: `${agent.name}'s report`, hint: 'Runs, spend and approvals', onClick: () => import('./botsActivityReport.js').then(m => m.openBotReport({ botId: agent.id })) }),
        Row({ iconName: 'bell', title: 'Notifications', hint: 'What it has told you', onClick: open('notifications') }),
        Row({ iconName: 'history', title: 'Activity', hint: 'What it has done', onClick: open('activity') }),
        Row({ iconName: 'messages-square', title: 'The full inbox', hint: 'Every question and review', onClick: open('inbox') }),
      ]),
    ]);
  }

  // 2.4.0 as drawn (bots_redesign, Designs/Bots "Fourth set"): one 720 px column of lines, home-briefing style.
  // Needs you (count) with Notifications, Activity and Open inbox on its right; Working (step, thin bar, Stop);
  // Reports (new count) with New and Read; Read opens the report in the page's right panel (ctx.openReport).
  const drawn = () => document.documentElement?.classList?.contains('bots-v24');
  const timeOf = at => { if (!at) return ''; const d = new Date(at * 1000), now = new Date(); const day = 86400000;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (d.getTime() >= start) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
    if (d.getTime() >= start - day) return 'Yesterday';
    if (d.getTime() >= start - 6 * day) return d.toLocaleDateString([], { weekday: 'long' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const KIND = { question: 'Question', approval: 'Approval', review: 'Decision', report: 'Report', memory: 'Memory', brief: 'Brief' };
  const btn = (label, onClick, { gold = false, iconName = '', action = '' } = {}) => h('button', { type: 'button', class: `bv-btn${gold ? ' is-gold' : ''} rd-press`, 'data-action': action || undefined, disabled: busyId ? true : undefined, onclick: onClick },
    [iconName ? icon(iconName, { size: 14 }) : null, h('span', { text: label })]);
  const quietLink = (label, onClick) => h('button', { type: 'button', class: 'bv-link rd-press', text: label, onclick: onClick });
  const head = (title, count, extra = []) => h('div', { class: 'bv-ib-head' }, [h('h3', { text: title }), count ? h('span', { class: 'bv-ib-count', text: count }) : null, h('span', { class: 'bv-ib-links' }, extra)]);
  const lineRow = (row, kindWord, buttons) => h('div', { class: `bv-ib-line${ctx.all ? ' has-face' : ''}`, 'data-id': row.id, 'data-kind': row.kind }, [
    ctx.all ? ctx.all.face(row) : null,
    h('div', { class: 'bv-ib-text' }, [h('span', { class: 'bv-ib-meta', text: [ctx.all ? ctx.all.who(row) : '', kindWord, timeOf(row.at)].filter(Boolean).join(' · ') }),
      h('span', { class: 'bv-ib-title', text: row.subject || 'Untitled' }),
      ...(Array.isArray(row.pills) ? row.pills.map(word => h('span', { class: 'bv-pill', 'data-pill': word, text: word })) : []),
      row.typed ? h('span', { class: 'bv-ib-typed', text: `You typed: ${row.typed}` }) : null, choiceChips(row) || (row.snippet ? h('span', { class: 'bv-ib-one', text: row.snippet }) : null),
      errors.get(row.id) ? h('span', { class: 'bv-ib-error', role: 'alert', text: errors.get(row.id) }) : null]),
    h('div', { class: 'bv-ib-buttons' }, buttons.filter(Boolean))]);
  // The Inbox page (all bots), as drawn: a one-question row with options shows them as chips under its title, with Open;
  // the picks go together from "Send answers" on the Needs you line (each row answered through /respond).
  const picks = new Map();
  const choiceOf = row => {
    const q = Array.isArray(row.questions) && row.questions.length === 1 ? row.questions[0] : null;
    return ctx.all && q && !q.multiSelect && Array.isArray(q.options) && q.options.length && q.options.length <= 4 && hasAction(row, 'respond') ? q : null;
  };
  const choiceChips = row => {
    const q = choiceOf(row); if (!q) return null;
    return h('span', { class: 'bv-ib-choices', role: 'group', 'aria-label': q.question }, q.options.map(option => h('button', { type: 'button', class: 'bv-chip rd-press',
      'aria-pressed': String(picks.get(row.id) === option.label), text: option.label,
      onclick: () => { if (picks.get(row.id) === option.label) picks.delete(row.id); else picks.set(row.id, option.label); signature = ''; draw(); } })));
  };
  async function sendAnswers() {
    for (const [id, label] of [...picks]) {
      const row = rows.find(r => r.id === id); const q = row && choiceOf(row);
      if (!q) { picks.delete(id); continue; }
      await act(row, 'respond', { answers: { [q.question]: label } });
      picks.delete(id);
    }
    signature = ''; draw();
  }
  async function putOff(row) { const { putOffRow } = await import('./botsBriefing.js'); await putOffRow(row); signature = ''; await load(); }
  function needButtons(row) {
    if (settled.has(row.id)) return [h('span', { class: 'bv-faint', role: 'status', text: 'Sent' })];
    const { negative, positive, typed } = cardActions(row);
    if (choiceOf(row)) return [btn('Open', () => (row.target && openTarget(row.target)) || openAttention('inbox', { agentId: ctx.agent().id, sourceId: row.id }), { action: 'open' })];
    const open = () => (row.target && openTarget(row.target)) || openAttention('inbox', { agentId: ctx.agent().id, sourceId: row.id });
    if (positive.includes('allow') || positive.includes('save') || negative.includes('deny') && !typed) return [...negative.map(a => btn(ACTION_LABELS[a] || a, () => act(row, a), { action: a })),
      ...positive.map(a => btn(a === 'allow' ? 'Allow once' : a === 'save' ? 'Save fact' : ACTION_LABELS[a] || 'Approve', () => act(row, a), { gold: true, iconName: 'check', action: a }))];
    return [btn(row.kind === 'review' || positive.includes('approve') ? 'Review' : hasAction(row, 'reply') ? 'Reply' : 'Open', open, { gold: true, action: 'open' }),
      btn('Later', () => putOff(row), { iconName: 'clock', action: 'later' })];
  }
  function draw24() {
    const agent = ctx.agent();
    const later = (() => { try { return JSON.parse(localStorage.getItem('kairos:bots-later') || '{}') || {}; } catch { return {}; } })();
    const needs = needsRows().filter(row => !(later[row.id] > Date.now()) && !(row.later_until > Date.now() / 1000));
    const work = working(), reports = reportRows();
    const next = JSON.stringify(['v24', needs.map(r => [r.id, r.revision, r.subject, r.snippet, r.actions]), work.map(w => w.key + w.text + (w.step || '') + (w.done || '')),
      reports.map(r => [r.id, r.read, r.subject, r.snippet]), [...picks], busyId, [...settled], [...errors], failed, loaded, agent.name]);
    if (next === signature) return;
    signature = next;
    const out = [];
    const open = name => () => openAttention(name, { agentId: agent.id });
    if (failed) out.push(h('p', { class: 'bv-quiet', role: 'alert', text: `The inbox could not load. ${failed}` }));
    const caught = loaded && !failed && !needs.length && !work.length && !(ctx.all && reports.length);
    if (caught) {
      const week = reports.filter(r => r.at > Date.now() / 1000 - 7 * 86400).length;
      out.push(h('section', { class: 'bv-ib-clear' }, [h('span', { class: 'bv-ib-clear-mark', 'aria-hidden': 'true' }, [icon('check', { size: 20 })]), h('h3', { text: 'All caught up' }),
        h('p', { class: 'bv-faint', text: `${week} ${week === 1 ? 'report' : 'reports'} this week` }),
        h('span', { class: 'bv-ib-links' }, [quietLink('Notifications', open('notifications')), quietLink('Activity', open('activity')), quietLink('Open inbox', open('inbox'))])]));
    } else {
      if (needs.length || !ctx.all) out.push(h('section', { class: 'bv-ib-group', 'data-group': 'needs' }, [head('Needs you', String(needs.length), ctx.all ? (needs.some(choiceOf) ? [h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'send-answers', disabled: picks.size && !busyId ? undefined : true, onclick: sendAnswers }, [icon('upload', { size: 14 }), h('span', { text: 'Send answers' })])] : []) : [quietLink('Notifications', open('notifications')), quietLink('Activity', open('activity')), quietLink('Open inbox', open('inbox'))]),
        ...needs.map(row => lineRow(row, KIND[row.kind] || 'Update', needButtons(row)))]));
      if (work.length) out.push(h('section', { class: 'bv-ib-group', 'data-group': 'working' }, [head('Working', ''), ...work.map(item => h('div', { class: 'bv-ib-work', 'data-key': item.key }, [
        h('div', { class: 'bv-ib-work-text' }, [h('div', { class: 'bv-ib-work-top' }, [h('span', { class: 'bv-ib-title', text: item.text }), item.step ? h('span', { class: 'bv-faint', text: item.step }) : null]),
          h('div', { class: `bv-bar${item.total ? '' : ' is-open'}`, role: 'progressbar', 'aria-label': item.text, ...(item.total ? { 'aria-valuenow': String(item.done || 0), 'aria-valuemax': String(item.total) } : {}) },
            [h('i', { style: item.total ? `width:${Math.max(4, Math.round(100 * (item.done || 0) / item.total))}%` : '' })])]),
        btn('Stop', () => (item.session ? chatStream.stopTurn(item.session, { bot: true }) : null), { iconName: 'square', action: 'stop' })]))]));
    }
    if (reports.length) {
      const fresh = reports.filter(r => !r.read).length;
      const shown = allReports ? reports : reports.slice(0, REPORTS_SHOWN);
      out.push(h('section', { class: 'bv-ib-group', 'data-group': 'reports' }, [head('Reports', fresh ? `${fresh} new` : ''),
        ...shown.map(row => lineRow(row, ctx.all ? '' : 'Report', [row.read ? null : h('span', { class: 'bv-new', text: 'New' }),
          btn('Read', () => { post(`${BASE}/inbox/${encodeURIComponent(row.id)}/read`, {}).catch(() => {}); if (ctx.openReport) ctx.openReport(row); else openAttention('inbox', { agentId: agent.id, sourceId: row.id }); }, { action: 'read' })])),
        reports.length > REPORTS_SHOWN ? quietLink(allReports ? 'Show fewer' : `Show all ${reports.length}`, () => { allReports = !allReports; signature = ''; draw(); }) : null].filter(Boolean)));
    }
    if (ctx.all) {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const done = mine().filter(row => row.bucket !== 'needs-you' && row.kind !== 'report' && row.at * 1000 >= today.getTime()).slice(0, DONE_SHOWN);
      if (done.length) out.push(h('section', { class: 'bv-ib-group', 'data-group': 'done' }, [head('Done', `${done.length} today`),
        ...done.map(row => lineRow(row, row.outcome_label || KIND[row.kind] || 'Update', [
          h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': `Open ${row.subject || 'item'}`, onclick: () => (row.target && openTarget(row.target)) || openAttention('inbox', { sourceId: row.id }) }, [icon('reply', { size: 15 })])]))]));
    }
    root.replaceChildren(h('div', { class: 'bv-ib' }, out));
  }

  function draw() {
    if (disposed) return;
    if (drawn()) { draw24(); return; }
    const mineRows = mine();
    const needs = needsRows();
    const work = working();
    const finished = mineRows.filter(row => row.bucket !== 'needs-you' && row.kind !== 'report').slice(0, DONE_SHOWN);
    const reports = reportRows();
    const next = JSON.stringify([needs.map(r => [r.id, r.revision, r.subject, r.snippet, r.actions]), work.map(w => w.key + w.text), finished.map(r => [r.id, r.subject]),
      reports.map(r => [r.id, r.revision, r.read, r.subject, r.snippet, r.runs]), allReports,
      busyId, [...settled], [...errors], failed, loaded, ctx.agent().name]);
    if (next === signature) return;
    signature = next;
    const focus = document.activeElement?.closest?.('[data-id]') && root.contains(document.activeElement) ? [document.activeElement.closest('[data-id]').dataset.id, document.activeElement.dataset.action] : null;
    const stack = h('div', { class: 'bots-inbox-stack' });
    if (failed) stack.append(h('p', { class: 'bots-inbox-note', role: 'alert', text: `The inbox could not load. ${failed}` }));
    else if (!loaded) stack.append(h('p', { class: 'bots-inbox-note', role: 'status', text: 'Loading…' }));
    stack.append(...needs.map(needCard), ...work.map(workingCard), ...(reports.length ? [reportsGroup(reports)] : []), ...finished.map(doneCard));
    if (loaded && !failed && !needs.length && !work.length && !finished.length && !reports.length) stack.append(h('p', { class: 'bots-inbox-note', text: `Nothing is waiting on you, and ${ctx.agent().name} has nothing in progress.` }));
    root.replaceChildren(stack, madeBy());
    if (focus) root.querySelector(`[data-id="${CSS.escape(focus[0])}"] [data-action="${CSS.escape(focus[1] || '')}"]`)?.focus({ preventScroll: true });
  }

  const offStream = chatStream.subscribeAll(() => draw());
  const onChanged = () => load();
  document.addEventListener('jarvis:agents-changed', onChanged);
  timer = setInterval(() => { if (!document.hidden && !busyId) load(); }, POLL_MS);
  draw(); load();
  return {
    dispose() { disposed = true; clearInterval(timer); offStream(); document.removeEventListener('jarvis:agents-changed', onChanged); root.remove(); },
    refresh: load,
    redraw() { signature = ''; draw(); },
  };
}
