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
  const negative = ['deny', 'skip', 'close'].filter(action => hasAction(row, action));
  const positive = hasAction(row, 'approve') ? ['approve'] : hasAction(row, 'allow') ? ['allow'] : [];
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

  const mine = () => rows.filter(row => row.sender?.id === ctx.agent().id);
  // One filter for the cards and the count, so the badge never says more than the cards show.
  const needsRows = () => mine().filter(row => row.bucket === 'needs-you' && row.status !== 'done');
  // Every report this bot has sent, newest first. A report is news: it is not a need and it is not "finished".
  const reportRows = () => mine().filter(row => row.kind === 'report').sort((a, b) => (b.at - a.at) || (a.id < b.id ? 1 : -1));
  const working = () => {
    const ids = ctx.threadIds();
    const live = chatStream.listInFlight().filter(entry => entry.status === 'processing' && ids.has(entry.sessionId));
    const items = live.map(entry => ({ key: `chat:${entry.sessionId}`, text: ctx.threadTitle?.(entry.sessionId) || 'a conversation', session: entry.sessionId }));
    const detail = ctx.agent().status === 'working' && ctx.agent().status_detail;
    if (!items.length && detail) items.push({ key: 'status', text: detail });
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

  async function act(row, action) {
    if (busyId) return;
    busyId = row.id; errors.delete(row.id); draw();
    try {
      await post(`${BASE}/inbox/${encodeURIComponent(row.id)}/respond`, { action, expected_revision: row.revision });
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

  function draw() {
    if (disposed) return;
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
