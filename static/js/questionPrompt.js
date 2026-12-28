// Model output must stay text: questions, headers, labels and descriptions can contain markup.
import { api, el } from './api.js';
import { ICONS } from './icons.js';
import { getDraft, setDraftField, clearDraft } from './questionDraft.js';

let current = null;
export function dismissQuestionPrompt(requestId = null) {
  if (!current || (requestId && current.id !== requestId)) return;
  current.dismiss();
  current = null;
}
/** Another card takes this one's place: how it comes back when that is over (permissionPrompt.js), or null. What was typed is kept
 *  (questionDraft.js). */
export function coverQuestionPrompt() {
  const { id, again } = current || {};
  dismissQuestionPrompt();
  return again ? { id, back: again, drop() {} } : null;
}
document.addEventListener('kairos:permission-closed', event => { clearDraft(event.detail.id); dismissQuestionPrompt(event.detail.id); });

export function showQuestionPrompt(request, onAnswered, { dock = null, mount = document.body, returns = false } = {}) {
  dismissQuestionPrompt();
  const phoneSheet = matchMedia('(max-width: 768px)').matches;
  const previous = document.activeElement;
  let sending = false, expired = false, removed = false, timer;
  const error = el('p', { role: 'alert', class: 'question-error' });
  const submit = el('button', { type: 'button', class: 'btn primary', text: 'Submit', disabled: true });
  const skip = el('button', { type: 'button', class: 'btn', text: 'Skip' });
  const body = el('div', { class: 'question-body' });
  const readers = [];
  const headingId = `question-title-${request.id}`;
  const head = el('div', { class: 'question-head' }, [el('span', { class: 'question-pulse', 'aria-hidden': 'true' }), el('h2', { id: headingId, text: 'Waiting for your response' })]);
  const chip = text => el('span', { class: 'question-chip', text });
  if (request.questions.length === 1 && request.questions[0].header) head.append(chip(request.questions[0].header));
  if (phoneSheet) {
    // Phone sheet: the label over one quiet line (the question's header and when it stops waiting).
    const topic = head.querySelector('.question-chip'); topic?.remove();
    const when = request.expires_at ? `waits until ${new Date(request.expires_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
    const title = head.querySelector('h2'), line = [topic?.textContent, when].filter(Boolean).join(' \u00b7 ');
    const copy = el('div', { class: 'question-head-copy' }, line ? [el('p', { class: 'question-head-sub', text: line })] : []);
    title.replaceWith(copy); copy.prepend(title);
  }
  function answers() {
    const values = readers.map(read => read());
    return values.some(value => value === null) ? null : Object.fromEntries(request.questions.map((q, i) => [q.question, values[i]]));
  }
  const draft = getDraft(request.id);
  function update() { submit.disabled = sending || expired || !answers(); }
  request.questions.forEach((q, i) => {
    const legend = el('legend', { text: q.question });
    if (request.questions.length > 1 && q.header) legend.append(chip(q.header));
    const item = el('fieldset', { class: 'question-item' }, [legend]);
    const options = [];
    function choice(label, description = '') {
      const input = el('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: `question-${request.id}-${i}`, 'aria-label': label });
      input.addEventListener('change', update);
      const row = el('label', { class: 'question-option' }, [input, el('span', {}, [el('span', { text: label }), description ? el('span', { class: 'question-description', text: description }) : null])]);
      item.append(row);
      return input;
    }
    for (const option of q.options) options.push({ input: choice(option.label, option.description), label: option.label });
    const other = q.options.length ? choice('Other') : null;
    if (other && phoneSheet) other.parentElement.classList.add('question-other-choice');
    const text = el('input', { type: 'text', 'aria-label': other ? 'Other answer' : 'Your answer', placeholder: other ? 'Type your own answer' : 'Your answer', maxlength: '4000' });
    if (other && phoneSheet) text.placeholder = 'Other: type your own answer';
    item.append(other ? text : el('label', { class: 'question-free' }, [el('span', { text: 'Your answer' }), text]));
    if (draft[`t${i}`]) { text.value = draft[`t${i}`]; if (other) other.checked = true; }
    text.addEventListener('input', () => { if (other) other.checked = true; setDraftField(request.id, `t${i}`, text.value); update(); });
    text.addEventListener('keydown', event => { if (event.key === 'Enter' && !submit.disabled) { event.preventDefault(); send(false); } });
    readers.push(() => {
      const value = text.value.trim();
      if (!other) return value || null;
      if (other.checked && !value) return null;
      const selected = options.filter(o => o.input.checked).map(o => o.label);
      if (other.checked) selected.push(value);
      const unique = [...new Set(selected)];
      return unique.length ? (q.multiSelect ? unique : unique[0]) : null;
    });
    body.append(item);
  });
  update();
  const actions = el('div', { class: 'question-actions' }, [skip, submit]);
  const footer = el('footer', { class: 'question-footer' }, [error,
    el('p', { class: 'muted', text: request.expires_at ? `Waiting until ${new Date(request.expires_at * 1000).toLocaleTimeString()}` : '' }),
    dock && !phoneSheet ? null : el('p', { class: 'muted', text: 'Closing skips the question.' }),
    actions]);
  const card = el('section', { class: 'question-card', role: 'region', 'aria-labelledby': headingId }, [head, body, footer]);
  // Chats spec 2026-12-16, desktop: the card as drawn. A mark and the question as its title (one question), the answers
  // as chips (a description in the chip's tooltip), then one line: "Waiting for your response", Skip, and Submit in gold.
  if (!phoneSheet) {
    card.classList.add('question-card-look');
    const mark = el('span', { class: 'question-mark', 'aria-hidden': 'true' });
    mark.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17h.01"/></svg>';
    head.querySelector('.question-pulse')?.replaceWith(mark);
    if (request.questions.length === 1) {
      head.querySelector('h2').textContent = request.questions[0].question;
      body.querySelector('legend')?.classList.add('question-legend-quiet');
    }
    for (const row of body.querySelectorAll('.question-option')) {
      const description = row.querySelector('.question-description');
      if (description) row.title = description.textContent;
    }
    const waiting = request.expires_at ? `Waiting for your response · until ${new Date(request.expires_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Waiting for your response';
    footer.querySelectorAll(':scope > p.muted').forEach(p => p.remove());
    actions.prepend(el('span', { class: 'question-waiting', text: waiting }));
  }
  const dialog = dock && !phoneSheet ? null : el('dialog', { class: 'question-dialog' }, [card]);
  let disposeSurface = () => {};
  if (dialog && phoneSheet) {
    // The docked/desktop question has no phone gesture dependency.
    import('./mobileSheet.js').then(({ mountSheetSurface }) => {
      if (!removed) disposeSurface = mountSheetSurface(dialog, closePhoneSheet);
    });
    import('./mascot.js').then(({ createMascot }) => {
      if (!removed && document.documentElement.dataset.mascot !== 'off') head.prepend(createMascot({ state: 'needs', size: 48, decorative: true }));
    });
    const close = el('button', { type: 'button', class: 'ms-sheet-close', 'aria-label': 'Close', onclick: closePhoneSheet }); close.innerHTML = ICONS.close; head.append(close);
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (event.clientY < r.top || event.clientX < r.left || event.clientX > r.right || event.clientY > r.bottom) closePhoneSheet();
    });
  }
  function closePhoneSheet() {
    if (expired) dismissQuestionPrompt(request.id); else send(true);
  }
  function dismiss() {
    const hadFocus = (dialog || card).contains(document.activeElement);
    removed = true;
    clearTimeout(timer);
    disposeSurface();
    if (dialog) { dialog.close(); dialog.remove(); } else { card.remove(); dock.hidden = true; dock.replaceChildren(); }
    if (dialog && dock) dock.hidden = true;
    if (hadFocus && previous?.isConnected) previous.focus();
  }
  async function send(isSkip) {
    if (sending || expired || removed) return;
    const value = answers();
    if (!isSkip && !value) return;
    sending = true; skip.disabled = true; update(); error.textContent = '';
    try {
      await api(`/api/permissions/${encodeURIComponent(request.id)}/respond`, { method: 'POST', body: JSON.stringify(isSkip ? { skip: true } : { answers: value }) });
      clearDraft(request.id); onAnswered?.(); dismissQuestionPrompt(request.id);
    } catch (problem) {
      sending = false; skip.disabled = expired; update(); error.textContent = problem.message;
      if (dialog && !dialog.open && !removed) dialog.showModal();
    }
  }
  submit.addEventListener('click', () => send(false));
  skip.addEventListener('click', () => send(true));
  if (dialog) {
    dialog.addEventListener('cancel', event => { event.preventDefault(); send(true); });
    dialog.addEventListener('close', () => { if (!removed) send(true); });
    // Keep the chat's live region and composer ownership on phones too. The
    // native dialog supplies the top layer without moving the card out of its host.
    if (dock) { dock.replaceChildren(dialog); dock.hidden = false; } else mount.append(dialog);
    dialog.showModal();
  } else { dock.replaceChildren(card); dock.hidden = false; }
  current = { id: request.id, dismiss, again: returns ? () => {
    if ((dock || mount).isConnected && !(request.expires_at * 1000 <= Date.now())) showQuestionPrompt(request, onAnswered, { dock, mount, returns });
  } : null };
  if (request.expires_at) timer = setTimeout(() => {
    expired = true;
    for (const input of card.querySelectorAll('input, button')) if (input.className !== 'ms-sheet-close') input.disabled = true;
    error.textContent = 'This question has expired.';
  }, Math.max(0, request.expires_at * 1000 - Date.now()));
  if (!previous?.isContentEditable && !previous?.matches('input, textarea')) card.querySelector('input')?.focus();
  return card;
}
