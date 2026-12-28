// Kip's page as designed (2.4.0, Designs/Kip "Kairos Kip", host feature kip_page; the pure half is kipPageModel.js). What the
// conversation shows that a plain bot chat does not:
//   notices   a card the full width of the column, gold 1 px border, a faint gold tint; a head (the kind's gold tile, the kind, the
//             time) split from the body by a thin gold line; the body is the card's own content (botsFrontDeskCards.js draws it, so every
//             button keeps doing what it does) with up to three buttons, the main one gold. Reminders add "In 10 minutes" and Done
//             (kip_reminders), and every notice can be put off with "Not now" (kip_notices).
//   work      a piece of work is one line: its icon, its title, who has it and its state ("Kip · done"), and "New replies" in gold.
//             Pressing it opens the work in the right side card (who, how long, the steps, the result with Open and Copy, and a small
//             "Reply about this" box that answers inside that piece of work).
//   call      a call that ended is one card on your side: "1:11 · Call ended", two sentences of what was said, and Transcript.
// Styles: ../css/kip-page.css (Kairos tokens only).
import { h } from './botsUi.js';
import { renderFrontDeskCard } from './botsFrontDeskCards.js';
import { NOTICE_LABELS, noticeKind, noticeTime, workWho, hasNewReplies, workDuration, callEndedLine, twoSentences, WORK_CARDS } from './kipPageModel.js';
import { callSummaryParts } from './callSummaryDetails.js';

const enc = encodeURIComponent;
const SVG = 'viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
// The notice kinds' icons, as drawn on the boards.
export const KIND_ICONS = {
  needs: `<svg ${SVG}><path d="M4 13l2.5-8h11L20 13v6H4z"/><path d="M4 13h5l1 2.5h4l1-2.5h5"/></svg>`,
  update: `<svg ${SVG}><path d="M3 12h4l2.5-6 4 12 2.5-6h5"/></svg>`,
  reminder: `<svg ${SVG}><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/></svg>`,
  idea: `<svg ${SVG}><path d="M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8z"/></svg>`,
  morning: `<svg ${SVG}><circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/></svg>`,
  work: `<svg ${SVG}><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>`,
  phone: `<svg ${SVG}><path d="M6 4h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15 15 0 0 1 4 6a2 2 0 0 1 2-2z"/></svg>`,
  check: `<svg ${SVG}><path d="m5 12 4 4 10-10"/></svg>`,
  send: `<svg ${SVG}><path d="M12 19V5M6 11l6-6 6 6"/></svg>`,
};
const glyph = (name, className = '') => { const span = h('span', { class: className, 'aria-hidden': 'true' }); span.innerHTML = KIND_ICONS[name] || ''; return span; };
const sharedApi = async (...args) => (await import('./api.js')).api(...args);

// -- Notices -------------------------------------------------------------------------------------------------------------------
// ctx: the front desk's card context plus { page: companion page features, onSeeToday() }.
export function renderNotice(message, ctx = {}) {
  const kind = noticeKind(message);
  if (!kind) return null;
  const inner = renderFrontDeskCard(message, { ...ctx, companion: true });
  if (!inner) return null;
  const api = ctx.api || sharedApi;
  const call = (path, body) => api(path, { cache: 'no-store', toast: false, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
  const data = message.fd_data || {};
  const label = NOTICE_LABELS[kind];
  const head = h('div', { class: 'kn-head' }, [glyph(kind, 'kn-tile'), h('span', { class: 'kn-kind', text: label }), h('span', { class: 'kn-time', text: noticeTime(message.ts) })]);
  inner.classList.add('kn-inner');
  const card = h('article', { class: `kn-card kn-${kind}`, role: 'note', 'aria-label': label, 'data-message-id': message.id || '', 'data-fd-key': message.fd_key || '', 'data-notice': kind }, [head, inner]);
  if (message.fd_status === 'hidden' || message.fd_status === 'dismissed') card.classList.add('is-settled');
  // The buttons the card did not bring itself: Done and "In 10 minutes" on a reminder (kip_reminders), "See today" on the morning note,
  // and "Not now" on anything that needs you (kip_notices). Each one asks the server; nothing changes here until it answers.
  let row = inner.querySelector(':scope > .fd-card-actions');
  const ensureRow = () => { if (!row) { row = h('div', { class: 'fd-card-actions' }); inner.insertBefore(row, inner.querySelector(':scope > .fd-card-error')); } return row; };
  const answered = text => { ensureRow().replaceChildren(h('span', { class: 'fd-answer', text })); };
  const extra = (text, action, primary = false) => h('button', { type: 'button', class: `bots-btn${primary ? ' primary' : ''}`, text, onclick: async event => {
    const button = event.currentTarget; button.disabled = true;
    try { await action(); } catch (problem) { button.disabled = false; const note = inner.querySelector('.fd-card-error'); if (note) { note.textContent = String(problem?.message || '').replace(/^\d+:\s*/, '') || 'Could not finish. Try again.'; note.hidden = false; } }
  } });
  const page = ctx.page || {};
  if (kind === 'reminder' && data.reminder_id && page.reminders && message.fd_status !== 'done') {
    const id = enc(data.reminder_id);
    ensureRow().append(
      extra('In 10 minutes', async () => { await call(`/api/front-desk/reminders/${id}/snooze`, { minutes: 10 }); answered('I will remind you again in 10 minutes.'); }),
      extra('Done', async () => { await call(`/api/front-desk/reminders/${id}/done`, {}); answered('Done.'); }));
  }
  if (kind === 'morning' && ctx.onSeeToday) ensureRow().append(extra('See today', async () => ctx.onSeeToday()));
  if ((kind === 'needs' || kind === 'update') && page.notices && message.fd_key && message.fd_status !== 'hidden') {
    ensureRow().append(extra('Not now', async () => { await call(`/api/front-desk/notices/${enc(message.fd_key)}/snooze`, { minutes: 180 }); answered('I will bring this back later.'); }));
  }
  // At most three buttons, the main one gold: the first primary the card offers, else the first button.
  if (row) {
    const buttons = [...row.querySelectorAll(':scope > .bots-btn')];
    buttons.slice(3).forEach(button => button.remove());
    const shown = buttons.slice(0, 3);
    if (shown.length && !shown.some(button => button.classList.contains('primary'))) shown[0].classList.add('primary');
    shown.forEach((button, index) => { if (index && button.classList.contains('primary') && shown[0].classList.contains('primary')) button.classList.remove('primary'); });
    // The main one goes first, as drawn.
    const main = shown.find(button => button.classList.contains('primary'));
    if (main && main !== row.firstElementChild) row.prepend(main);
  }
  card.release = () => inner.release?.();
  card.dispose = () => inner.dispose?.();
  return card;
}

// -- A piece of work ----------------------------------------------------------------------------------------------------------
// ctx.openWork(taskId, line) opens it in the right side card; ctx.seen(taskId) is when the person last opened it.
export function renderWorkLine(message, ctx = {}) {
  if (message?.type !== 'fd_card' || !WORK_CARDS.has(message.fd_kind)) return null;
  const data = message.fd_data || {}, api = ctx.api || sharedApi;
  const title = h('span', { class: 'kw-title', text: message.fd_kind === 'make' ? `Making ${data.kind || 'something for you'}` : 'A piece of work' });
  const who = h('span', { class: 'kw-who', text: `${ctx.kipName?.() || 'Kip'} · working` });
  const fresh = h('span', { class: 'kw-new', text: 'New replies', hidden: true });
  const line = h('button', { type: 'button', class: 'kw-line rd-press', 'data-message-id': message.id || '', 'data-task-id': data.task_id || '', 'aria-haspopup': 'dialog',
    onclick: () => { fresh.hidden = true; ctx.openWork?.(data.task_id, line); } }, [glyph('work', 'kw-icon'), title, who, fresh]);
  let disposed = false, timer = 0, revision = 0;
  const paint = task => {
    if (!task || disposed) return;
    title.textContent = task.title || title.textContent;
    who.textContent = workWho(task, ctx.kipName?.() || 'Kip');
    line.dataset.state = task.state || 'working';
    fresh.hidden = !hasNewReplies(task, ctx.seen?.(task.id));
    line.setAttribute('aria-label', [task.title, who.textContent, fresh.hidden ? '' : 'New replies'].filter(Boolean).join(', '));
  };
  const refresh = async work => {
    const mine = ++revision; clearTimeout(timer);
    try {
      work ||= await api('/api/front-desk/work', { cache: 'no-store', toast: false });
      if (disposed || mine !== revision) return;
      const task = Object.values(work.groups || {}).flat().find(t => t.id === data.task_id);
      if (task) paint(task);
      if (!task || task.state === 'working') timer = setTimeout(() => refresh(), 5000);
    } catch { /* The line keeps what it last said; the next read tries again. */ }
  };
  refresh(ctx.work);
  line.refresh = refresh;
  line.release = () => {};
  line.dispose = () => { disposed = true; clearTimeout(timer); };
  return line;
}

// The work in the right side card. body: the card's body node. Returns { dispose }.
export function drawWorkCard(body, { taskId, api = sharedApi, kipName = () => 'Kip', navigate, onTitle } = {}) {
  let disposed = false;
  const request = (path, options = {}) => api(path, { cache: 'no-store', toast: false, ...options });
  const meta = h('p', { class: 'kw-meta' });
  const steps = h('ul', { class: 'kw-steps' });
  const result = h('div', { class: 'kw-result', hidden: true });
  const field = h('input', { type: 'text', class: 'kw-reply-field', placeholder: 'Reply about this', 'aria-label': 'Reply about this', maxlength: '4000' });
  const send = h('button', { type: 'button', class: 'kw-reply-send', 'aria-label': 'Send' });
  send.innerHTML = KIND_ICONS.send;
  const note = h('p', { class: 'kw-note', role: 'status', hidden: true });
  const reply = h('form', { class: 'kw-reply' }, [field, send]);
  body.replaceChildren(h('div', { class: 'kw-card' }, [meta, steps, result, reply, note]));
  let task = null;
  const load = async () => {
    try {
      const report = await request(`/api/front-desk/tasks/${enc(taskId)}/report`);
      if (disposed) return;
      task = report.task || {};
      onTitle?.(task.title || 'A piece of work');
      meta.textContent = [workWho(task, kipName()).split(' · ')[0], workDuration(task), task.next_step && task.state !== 'ready_for_review' ? task.next_step : ''].filter(Boolean).join(' · ');
      const updates = (report.updates || []).filter(u => u.kind === 'update' || u.kind === 'decision');
      const shown = updates.slice(0, -1).slice(-6);
      steps.replaceChildren(...shown.map(u => h('li', {}, [glyph('check', 'kw-step-mark'), h('span', { text: String(u.text || '').slice(0, 140) })])));
      steps.hidden = !shown.length;
      const last = updates.at(-1);
      if (last && task.state !== 'working') {
        const words = String(last.text || '');
        const copy = h('button', { type: 'button', class: 'bots-btn', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(words); copy.textContent = 'Copied'; } catch { copy.textContent = 'Could not copy'; } } });
        const open = h('button', { type: 'button', class: 'bots-btn', text: 'Open', onclick: () => navigate?.({ tab: 'botsShell', agentId: task.bot_id || task.agent_id, sessionId: task.thread_id }) });
        result.replaceChildren(h('p', { class: 'kw-result-title', text: task.title || 'Result' }), h('p', { class: 'kw-result-text', text: words }), h('div', { class: 'kw-result-actions' }, [task.thread_id ? open : null, copy]));
        result.hidden = false;
      } else result.hidden = true;
    } catch (problem) {
      if (!disposed) { note.textContent = String(problem?.message || '').replace(/^\d+:\s*/, '') || 'This piece of work could not load.'; note.hidden = false; }
    }
  };
  reply.addEventListener('submit', async event => {
    event.preventDefault();
    const text = field.value.trim();
    if (!text || !task?.thread_id) return;
    send.disabled = true; field.disabled = true;
    try {
      const state = await request(`/api/bot-chat/${enc(task.thread_id)}/state`);
      await request(`/api/bot-chat/${enc(task.thread_id)}/send`, { method: 'POST', body: JSON.stringify({ text, pressed: false, send_id: crypto.randomUUID(), expected_leaf_id: state?.active_leaf_id ?? null }) });
      if (disposed) return;
      field.value = ''; note.textContent = `Sent to this piece of work.`; note.hidden = false;
      load();
    } catch (problem) { if (!disposed) { note.textContent = String(problem?.message || '').replace(/^\d+:\s*/, '') || 'Could not send. Try again.'; note.hidden = false; } }
    finally { if (!disposed) { send.disabled = false; field.disabled = false; } }
  });
  send.addEventListener('click', () => reply.requestSubmit());
  load();
  const timer = setInterval(() => { if (!document.hidden && task?.state === 'working') load(); }, 5000);
  return { dispose() { disposed = true; clearInterval(timer); } };
}

// -- A call that ended ----------------------------------------------------------------------------------------------------------
// The card on your side: "1:11 · Call ended", two sentences, Transcript (opens the transcript in the right side card).
export function renderCallEnded(message, { onTranscript } = {}) {
  const { summary, details } = callSummaryParts(message);
  const seconds = details?.seconds;
  const words = twoSentences(summary);
  const open = h('button', { type: 'button', class: 'kc-call-link', text: 'Transcript', onclick: () => onTranscript?.(message, details) });
  return h('div', { class: 'kc-call-card', 'data-message-id': message.id || '', role: 'note', 'aria-label': callEndedLine(seconds) }, [
    h('div', { class: 'kc-call-head' }, [glyph('phone', 'kc-call-icon'), h('span', { text: callEndedLine(seconds) })]),
    words ? h('p', { class: 'kc-call-words', text: words }) : null,
    details ? open : null]);
}
