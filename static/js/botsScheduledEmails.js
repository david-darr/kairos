// Bots > Automations > Scheduled emails (2.4.0 field reports, host feature email_batches; services/email_batches.py;
// Designs/Field reports/spec.md, section 5). One card per batch Kip or a bot scheduled, one row per message with its
// state; Cancel the rest (after a confirm) and the × on one pending row (no confirm; its toast has Undo until its time).
// The page's switch offers this section only while GET /api/field/email-batches answers (it is 404 while off).
import { api, el, toast, confirmDialog } from './api.js';
import { undoToast } from './fieldUndo.js';
import { calledKip } from './kipCompanion.js';

const SHOWN = 5;
const STATES = { pending: ['Pending', 'muted'], sending: ['Sending', 'muted'], sent: ['Sent', 'ok'], skipped: ['Skipped', 'muted'],
  cancelled: ['Cancelled', 'muted'], failed: ['Failed', 'error'], unsure: ['Not sure', 'warn'] };
const clock = (at) => at ? new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const errorText = (error) => String(error?.message || error || 'That did not work.').replace(/^\d+:\s*/, '');

export async function emailBatchesAvailable() {
  try { return Array.isArray((await api('/api/field/email-batches', { toast: false }))?.batches); } catch { return false; }
}

export function batchTitle(batch, botName) {
  const subjects = [...new Set(batch.messages.map(m => m.subject).filter(Boolean))];
  if (subjects.length === 1) return subjects[0];
  return botName ? `Emails from ${botName}` : 'Scheduled emails';
}

export function batchLine(batch, botName) {
  const sent = batch.messages.filter(m => m.status === 'sent').length;
  const pending = batch.messages.filter(m => m.status === 'pending');
  const parts = [`From ${batch.from}`, botName || calledKip(), `${sent} of ${batch.messages.length} sent`];
  if (pending.length) parts.push(`next ${clock(Math.min(...pending.map(m => m.send_at)))}`);
  else {
    const last = Math.max(0, ...batch.messages.map(m => m.sent_at || m.send_at || 0));
    if (last) parts.push(`${batch.status === 'cancelled' ? 'stopped' : 'finished'} ${clock(last)}`);
  }
  return parts.join(' · ');
}

export async function mountScheduledEmails(host, { bots = () => [] } = {}) {
  let batches = [];
  let open = new Set();
  let disposed = false;
  const botName = (id) => bots().find(b => b.id === id)?.name || '';

  async function load() {
    try { batches = (await api('/api/field/email-batches', { toast: false })).batches || []; }
    catch (error) { if (!disposed) host.replaceChildren(el('p', { class: 'bots-auto-message', role: 'alert', text: errorText(error) })); return; }
    if (!disposed) draw();
  }

  const cancel = (batch, recipient) => api(`/api/field/email-batches/${encodeURIComponent(batch.id)}/cancel`,
    { method: 'POST', toast: false, body: JSON.stringify(recipient ? { recipient } : {}) });

  async function cancelRest(batch) {
    const pending = batch.messages.filter(m => m.status === 'pending').length;
    const sent = batch.messages.filter(m => m.status === 'sent').length;
    const yes = await confirmDialog({ title: 'Cancel the rest of this batch?',
      message: `${plural(pending, 'email that hasn’t', 'emails that haven’t')} gone out will not be sent.${sent ? ` The ${sent} already sent stay sent.` : ''}`,
      confirmLabel: `Cancel ${plural(pending, 'email', 'emails')}`, cancelLabel: 'Keep sending', danger: true });
    if (!yes) return;
    try { await cancel(batch); toast(`Cancelled ${plural(pending, 'email', 'emails')}`, 'success'); }
    catch (error) { toast(errorText(error), 'error'); }
    await load();
  }

  async function cancelOne(batch, message) {
    const recipient = message.to[0];
    try { await cancel(batch, recipient); } catch (error) { toast(errorText(error), 'error'); return; }
    await load();
    const left = Math.max(1000, (message.send_at * 1000) - Date.now());
    undoToast(`Cancelled the email to ${recipient}`, async () => {
      try { await api(`/api/field/email-batches/${encodeURIComponent(batch.id)}/undo-cancel`, { method: 'POST', toast: false, body: JSON.stringify({ recipient }) }); }
      catch (error) { toast(errorText(error), 'error'); }
      await load();
    }, { ms: Math.min(6000, left) });
  }

  function messageRow(batch, message) {
    const [word, tone] = STATES[message.status] || [message.status, 'muted'];
    const when = message.status === 'sent' && message.sent_at ? `Sent ${clock(message.sent_at)}` : clock(message.send_at);
    return el('li', { class: 'email-batch-row', 'data-status': message.status }, [
      el('div', { class: 'email-batch-row-text' }, [
        el('span', { class: 'email-batch-to', text: `${message.to.join(', ')}${message.cc?.length ? ` · Cc ${message.cc.join(', ')}` : ''}` }),
        el('span', { class: 'email-batch-subject', text: message.subject }),
      ]),
      el('span', { class: 'email-batch-when', text: when }),
      el('span', { class: `email-batch-pill is-${tone}`, text: word, title: message.status === 'unsure' ? 'The mail server didn’t confirm it.' : (message.note || '') }),
      message.status === 'pending'
        ? el('button', { type: 'button', class: 'email-batch-x', 'aria-label': `Don’t send to ${message.to[0]}`, title: 'Don’t send this one', text: '×',
          onclick: () => cancelOne(batch, message) })
        : el('span', { class: 'email-batch-x-space', 'aria-hidden': 'true' }),
    ]);
  }

  function card(batch) {
    const name = botName(batch.agent_id);
    const pending = batch.messages.filter(m => m.status === 'pending').length;
    const all = open.has(batch.id) ? batch.messages : batch.messages.slice(0, SHOWN);
    const rest = batch.messages.length - all.length;
    const restPending = batch.messages.slice(all.length).filter(m => m.status === 'pending').length;
    return el('section', { class: 'email-batch', 'data-batch': batch.id, 'aria-label': batchTitle(batch, name) }, [
      el('header', { class: 'email-batch-head' }, [
        el('div', {}, [el('h2', { class: 'email-batch-title', text: batchTitle(batch, name) }),
          el('p', { class: 'email-batch-line', text: batchLine(batch, name) })]),
        pending ? el('button', { type: 'button', class: 'bots-btn email-batch-cancel', text: 'Cancel the rest', onclick: () => cancelRest(batch) }) : null,
      ]),
      el('ul', { class: 'email-batch-rows' }, all.map(m => messageRow(batch, m))),
      rest > 0 ? el('p', { class: 'email-batch-more' }, [
        restPending ? `${restPending} more pending · ` : `${rest} more · `,
        el('button', { type: 'button', class: 'email-batch-show', text: 'Show all', onclick: () => { open.add(batch.id); draw(); } }),
      ]) : null,
    ]);
  }

  function draw() {
    if (!batches.length) {
      host.replaceChildren(el('div', { class: 'bots-auto-empty email-batches-empty' }, [
        el('p', { text: `No emails waiting. When ${calledKip()} or a bot schedules emails, they wait here so you can stop them.` })]));
      return;
    }
    host.replaceChildren(el('div', { class: 'email-batches' }, [...batches.map(card),
      el('p', { class: 'email-batches-note', text: '“Not sure” means the mail server didn’t confirm. Kairos won’t send it again on its own.' })]));
  }

  await load();
  const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
  return { refresh: load, dispose() { disposed = true; clearInterval(timer); } };
}
