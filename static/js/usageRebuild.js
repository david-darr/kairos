// Screen 03 of "Where did my usage go?" (board "Desktop 03 Preview"): the next context, before it is so (host feature
// context_rebuild_queue; services/chat_context_queue.py). Drawn inside Chat details' Context (usageScreens.js): the ring or a
// button shows it, "Apply at next rebuild" queues one change, "Queued · Undo" stands until the next message starts it. Nothing
// is summarised and nothing in the chat is changed. A figure the server cannot work out is said in words, never as a number.
import { api, el } from './api.js';
import { drawnIcon } from './drawnIcons.js';
import { short } from './usageScreensModel.js';

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const many = (n, one, more = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;

/** What the screen shows from GET /api/sessions/{id}/context/rebuild. Null when there is nothing to show at all. */
export function nextContext(answer) {
  if (!answer || (!answer.available && !answer.queued)) return null;
  const out = { queued: !!answer.queued, can: !!answer.available, revision: answer.revision || '', fraction: null, percentText: '', rows: [], notes: [], waits: !!num(answer.waits_for) };
  if (!out.can) return out;
  const projected = num(answer.projected), capacity = num(answer.capacity), saved = num(answer.conversation_tokens);
  if (projected !== null) {
    out.headline = `About ${short(projected)}`; out.sub = 'After the next rebuild';
    if (capacity > 0) {
      const percent = Math.min(100, projected / capacity * 100);
      out.fraction = percent / 100; out.percentText = `${percent >= 10 ? Math.round(percent) : +percent.toFixed(1)}%`;
    }
  } else if (answer.kind === 'fresh' && saved !== null) {
    out.headline = `About ${short(saved)} from this chat`;
    out.sub = 'After the next rebuild. The model app adds its own instructions, which Kairos cannot measure.';
  } else { out.headline = 'Less than now'; out.sub = 'After the next rebuild. The size cannot be worked out yet.'; }
  if (answer.request) out.rows.push({ title: 'Your latest request', detail: answer.request });
  const kept = num(answer.messages_kept);
  if (kept) out.rows.push({ title: 'Recent messages', detail: answer.kind === 'fresh' ? `The newest ${many(kept, 'message')}` : `The newest ${many(kept, 'message')}, with their results` });
  if (answer.kind === 'fresh') {
    out.notes.push('Results of earlier tool runs are not sent again. The model can run a tool again.');
    if (num(answer.messages_left_out)) out.notes.push(`The oldest ${many(answer.messages_left_out, 'message does', 'messages do')} not fit and will not be sent.`);
  } else if (num(answer.results)) out.notes.push(`${many(answer.results, 'older tool result goes', 'older tool results go')} as one line each. The full results stay saved in this chat.`);
  return out;
}

/** The words of a refused press: the server's own, without its number. */
export const refusal = error => String(error?.message || '').replace(/^\d{3}:\s*/, '') || 'That did not work. Try again.';

const path = id => `/api/sessions/${encodeURIComponent(id)}/context/rebuild`;
export const readRebuild = id => api(path(id), { toast: false, cache: 'no-store' }).catch(() => null);

// A command still running in the chat would end with the rebuild, so the rebuild waits for it (the server does; this says so).
const WAITS = 'It waits until the work still running in this chat is done.';

/** What Compact's notice adds while such work runs: the summary is saved, the session stays open until then. */
export const compactWaits = answer => (num(answer?.waits_for) ? ' It takes effect when the work still running in this chat is done.' : '');

/** "Queued · Undo" and when it starts. */
function queuedRow(model, hooks) {
  return el('div', { class: 'us-queued', role: 'group', 'aria-label': 'Queued rebuild' }, [
    el('span', { class: 'us-queued-text' }, [el('strong', { text: 'Queued' }), el('span', { class: 'us-sub', text: model.waits ? 'Waits until the work still running in this chat is done' : 'Starts with the next message in this chat' })]),
    el('button', { type: 'button', class: 'us-link', 'data-rebuild': 'undo', text: 'Undo', 'aria-label': 'Undo the queued rebuild', onclick: event => press(event.currentTarget, 'DELETE', null, model, hooks) })]);
}

async function press(button, method, revision, model, hooks) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api(path(hooks.id), { method, toast: false, ...(revision === null ? {} : { body: JSON.stringify({ revision }) }) });
    await hooks.reread('', method === 'DELETE' ? 'The rebuild is no longer queued.' : `Queued. ${model.waits ? WAITS : 'It starts with the next message in this chat.'}`);
  } catch (error) { await hooks.reread(refusal(error), refusal(error)); }
}

/** The next context as a list of nodes. hooks: { id, ring(model), cancel(), reread(problem, said), problem }. */
export function nextView(model, hooks) {
  const parts = [];
  if (hooks.problem) parts.push(el('p', { class: 'us-note us-problem', role: 'alert', text: hooks.problem }));
  if (!model.can) return [...parts, queuedRow(model, hooks)];
  parts.push(el('div', { class: 'us-ring-head' }, [model.fraction === null ? null : hooks.ring({ ...model, label: `${model.headline} tokens after the next rebuild` }),
    el('div', {}, [el('p', { class: 'us-big', text: model.headline }), el('p', { class: 'us-sub', text: model.sub })])].filter(Boolean)));
  if (model.rows.length) parts.push(el('h3', { class: 'us-h', text: 'Always included' }), el('div', { class: 'us-card', role: 'list' }, model.rows.map(r =>
    el('div', { class: 'us-row us-kept', role: 'listitem' }, [drawnIcon('lock', 18), el('span', { class: 'us-row-main' }, [
      el('span', { class: 'us-row-title', text: r.title }), el('span', { class: 'us-row-detail', text: r.detail })]), el('span', { class: 'us-row-tail', text: 'Kept' })]))));
  for (const text of model.notes) parts.push(el('p', { class: 'us-note', text }));
  parts.push(el('p', { class: 'us-projection us-intact', text: 'This changes future requests. Your conversation and project files stay intact.' }));
  const foot = el('div', { class: 'us-foot' });
  if (model.queued) foot.append(queuedRow(model, hooks), el('button', { type: 'button', class: 'us-link', 'data-rebuild': 'cancel', text: 'Show the context now', onclick: () => hooks.cancel() }));
  else foot.append(el('button', { type: 'button', class: 'us-btn us-btn-primary us-wide', 'data-rebuild': 'apply', text: 'Apply at next rebuild', onclick: event => press(event.currentTarget, 'POST', model.revision, model, hooks) }),
    el('p', { class: 'us-sub us-when', text: model.waits ? WAITS : 'It starts with the next message in this chat.' }),
    el('button', { type: 'button', class: 'us-link', 'data-rebuild': 'cancel', text: 'Cancel changes', onclick: () => hooks.cancel() }));
  return [...parts, foot];
}

/** The queued line on the current context, or null. */
export const queuedLine = (model, hooks) => (model?.queued ? queuedRow(model, hooks) : null);
