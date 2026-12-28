// The room's Work card (host feature bots_room_work, on top of bots_redesign; Designs/Bots/spec.md, the room boards' side card).
// One more tab of the room's side card, beside Team, Shared and Memory: each job as rows with its state, who a blocked
// card waits on, due time and cost, its files with the newest two versions side by side, pinned notes, approve, send
// notes back, decline, reassign and finish with what is done; the brief's changes with links to the versions that stayed;
// the catch-up fold; and the person's takeover of the room. Every action calls a route that already exists.
import { api, toast } from './api.js';
import { h, row, caps } from './botsChatPage.js';
import { icon } from './botsIcons.js';
import { keepTyped } from './typedKeep.js';
import { openMenu } from './botsUi.js';
import { STATE_WORD, blockedLine, costLine, dueLine, actions, comparePair, receiptLine, catchUpRows, takers } from './botsRoomWorkModel.js';

const enc = encodeURIComponent;
const quiet = path => api(path, { toast: false });
let read = null;

// Which of the Work card's host features this Kairos has (one read of GET /api/bot-pulse/features).
export function workFeatures() {
  read ||= quiet('/api/bot-pulse/features').then(found => found || {}, error => { if (!/^404\b/.test(error?.message || '')) read = null; return {}; });   // failed: asked again
  return read;
}
export const forgetWorkFeatures = () => { read = null; };

const send = (path, method, body) => api(path, { method, body: JSON.stringify(body || {}) });
const post = (path, body) => send(path, 'POST', body);

function chip(state) {
  return h('span', { class: `bv-work-state is-${state}`, text: STATE_WORD[state] || state });
}

function compare(file) {
  const pair = comparePair(file);
  if (!pair) return null;
  const side = revision => h('a', { class: 'bv-work-rev', href: revision.url, target: '_blank', rel: 'noopener' },
    [h('strong', { text: `Version ${revision.n}` }), revision.changed ? h('span', { class: 'bv-faint', text: revision.changed }) : null]);
  return h('div', { class: 'bv-work-compare', 'aria-label': `Compare ${file.name}` }, pair.map(side));
}

// `typed` keeps notes and a ceiling being written while the card draws itself again; the room holds one for as long as it is open.
export async function drawWork(body, { roomId, nameOf = id => id, refresh = () => {}, typed = keepTyped() }) {
  const mine = body.workDraw = (body.workDraw || 0) + 1;
  let none = false;
  const [features, view] = await Promise.all([workFeatures(), quiet(`/api/bot-rooms/${enc(roomId)}/work`).catch(error => { none = /^404\b/.test(String(error?.message || '')); return null; })]);
  if (mine !== body.workDraw) return;   // a newer drawing has begun
  const out = [];
  if (!view && none) { body.replaceChildren(h('p', { class: 'bv-quiet', text: 'Work is not available here.' })); return; }
  if (!view) {   // the jobs already shown stay, with what is being written on them
    const told = h('p', { class: 'bv-quiet', role: 'alert', text: 'Work could not load. Try again in a moment.' });
    if (!body.querySelector('[data-assignment]')) body.replaceChildren(told);
    else if (!body.querySelector('[role="alert"]')) body.prepend(told);
    return;
  }
  const again = async fn => { try { await fn(); } finally { refresh(); } };

  out.push(takeoverRow(view.takeover, roomId, features, again));
  if (view.quiet?.state === 'stalled') out.push(h('p', { class: 'bv-faint', text: `${view.quiet.stalled_work.length} job${view.quiet.stalled_work.length === 1 ? '' : 's'} stalled while the room is quiet` }));

  if (!view.jobs.length) out.push(h('p', { class: 'bv-quiet', text: 'No jobs in this room yet' }));
  for (const job of view.jobs) {
    const top = job.assignments[0];
    const cost = costLine(job.cost);
    out.push(caps(top?.title || 'A job', cost));
    for (const a of job.assignments) out.push(assignmentCard(a, nameOf, again, features, typed));
    if (job.cost) out.push(costEditor(job, again, typed));
    if (job.brief_receipts?.length) {
      out.push(caps('Brief changes', String(job.brief_receipts.length)));
      for (const receipt of job.brief_receipts) {
        out.push(h('section', { class: 'bv-fact-row', 'data-receipt': String(receipt.revision) }, [h('p', { class: 'bv-fact', text: receiptLine(receipt) }),
          ...receipt.kept.filter(k => k.links.length).map(k => h('p', { class: 'bv-faint' }, [`Kept: `, ...k.links.map(l => h('a', { href: l.url, target: '_blank', rel: 'noopener', text: `${l.name} v${l.revision} ` }))]))]));
      }
    }
  }
  out.push(await catchUpCard(roomId, nameOf));
  if (mine !== body.workDraw) return;
  typed.around(body, () => body.replaceChildren(...out.filter(Boolean)));
}

function assignmentCard(a, nameOf, again, features, typed) {
  const lines = [blockedLine(a, nameOf), dueLine(a.due_at), a.declined ? `Declined ${a.declined}×` : '', a.partial ? 'Finished with part of it' : ''].filter(Boolean);
  const node = h('section', { class: 'bv-work-card', 'data-assignment': a.id, 'data-state': a.state }, [
    h('div', { class: 'bv-work-head' }, [h('strong', { text: nameOf(a.assignee_bot_id) }), chip(a.state)]),
    a.title ? h('p', { class: 'bv-fact', text: a.title }) : null,
    lines.length ? h('p', { class: 'bv-faint', text: lines.join(' · ') }) : null,
    ...a.files.map(f => h('div', { class: 'bv-work-file' }, [h('span', { text: `${f.name} · version ${f.revision}` }), compare(f)])),
    a.notes ? h('p', { class: 'bv-faint', text: `${a.notes} pinned note${a.notes === 1 ? '' : 's'}` }) : null]);
  const buttons = actions(a);
  if (buttons.length) {
    const bar = h('div', { class: 'bv-actions' });
    const add = (label, fn, gold = false) => bar.append(h('button', { type: 'button', class: `bv-btn rd-press${gold ? ' is-gold' : ''}`, text: label, onclick: () => again(fn) }));
    if (buttons.includes('decline') && features.card_state_flow) add('Send back', async () => {
      const note = node.querySelector('.bv-work-note'), written = note?.value, feedback = written?.trim(); if (!feedback) { note?.focus(); return; }
      await post(`/api/bot-assignments/${enc(a.id)}/decline`, { feedback }); typed.sent(note, written); });
    if (buttons.includes('notes')) add('Send notes', async () => {
      const note = node.querySelector('.bv-work-note'), written = note?.value, text = written?.trim(); if (!text) { note?.focus(); return; }
      await post(`/api/bot-assignments/${enc(a.id)}/review`, { verdict: 'feedback', text }); typed.sent(note, written); });
    // Who takes it over is the person's choice: a menu of the bots, each with what stands in its way.
    if (buttons.includes('reassign')) bar.append(h('button', { type: 'button', class: 'bv-btn rd-press', text: 'Reassign', 'aria-haspopup': 'menu', onclick: async event => {
      const opener = event.currentTarget, out = await api(`/api/bot-assignments/${enc(a.id)}/candidates`, { cache: 'no-store' }).catch(() => { toast('The list of bots could not be read. Try again in a moment.', 'error'); return null; });   // api() is silent about a failed read; no-store: a second press asks again
      if (!out || !opener.isConnected) return;
      openMenu(opener, [{ heading: 'Hand it to' }, ...takers(out.candidates).map(t => ({ label: t.name, meta: t.word, disabled: !t.id,
        onSelect: () => again(() => post(`/api/bot-assignments/${enc(a.id)}/reassign`, { to_bot_id: t.id })) }))], { align: 'end', className: 'bl-menu bv-menu bv-takers' });
    } }));
    if (buttons.includes('finish_partial') && features.handoff_partial_finish) add('Finish with what is done', () => post(`/api/bot-assignments/${enc(a.id)}/finish-partial`));
    if (buttons.includes('approve')) add('Approve', () => post(`/api/bot-assignments/${enc(a.id)}/review`, { verdict: 'approve' }), true);
    if (buttons.includes('notes') || buttons.includes('decline')) node.append(h('textarea', { class: 'bv-work-note', 'data-keep': `note:${a.id}`, rows: 2, placeholder: 'What should change', 'aria-label': 'Notes for the bot' }));
    node.append(bar);
  }
  return node;
}

function costEditor(job, again, typed) {
  const input = h('input', { type: 'number', min: '0.01', step: '0.5', class: 'bv-work-cost', 'data-keep': `ceiling:${job.assignments[0]?.id}`, 'aria-label': 'Money ceiling in dollars', value: job.cost.ceiling_usd ?? '' });
  const first = job.assignments[0]?.id;
  return h('div', { class: 'bv-work-costrow' }, [h('span', { class: 'bv-faint', text: 'Money ceiling $' }), input,
    h('button', { type: 'button', class: 'bv-btn rd-press', text: 'Set', onclick: () => again(async () => { const written = input.value; await api(`/api/bot-assignments/${enc(first)}/cost-ceiling`, { method: 'PUT', body: JSON.stringify({ usd: written ? Number(written) : null }) }); typed.sent(input, written); }) })]);
}

function takeoverRow(status, roomId, features, again) {
  if (!features.room_private_takeover) return null;
  const on = !!status?.active;
  return row(on ? 'play' : 'pause', on ? 'You have the room' : 'Take over the room', on ? 'Its bots are paused' : 'Pause its bots while you talk', () =>
    again(() => on ? api(`/api/bot-rooms/${enc(roomId)}/takeover`, { method: 'DELETE' }) : post(`/api/bot-rooms/${enc(roomId)}/takeover`)),
    h('span', { class: 'bv-gold-word', text: on ? 'Hand back' : 'Take over' }));
}

async function catchUpCard(roomId, nameOf) {
  const out = await quiet(`/api/bot-rooms/${enc(roomId)}/catch-up`).catch(() => null);
  const rows = catchUpRows(out, nameOf).filter(r => r.count);
  if (!rows.length) return null;
  return h('details', { class: 'bv-work-catchup' }, [h('summary', { text: `Catch up · ${rows.reduce((n, r) => n + r.count, 0)} new` }),
    ...rows.map(r => h('div', { class: 'bv-fact-row' }, [h('p', { class: 'bv-fact', text: r.title }), ...r.lines.map(l => h('p', { class: 'bv-faint', text: l })), r.latest ? h('p', { class: 'bv-faint', text: r.latest }) : null]))]);
}
