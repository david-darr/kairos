// One know-how card as the boards draw it (Designs/Know-how): read, edit and write, plus the forget dialogs.
// Settings > Know-how shows it beside the list, and a chat shows it in its side panel (css/know-how.css).
import { api, confirmDialog, el, openPanelDialog, toast } from './api.js';
import { agentAvatar } from './agentAvatar.js';
import * as model from './knowHowModel.js';

let titles = 0;
const PATHS = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  worked: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  failed: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.2v.2"/>',
  corrected: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  lock: '<rect x="5.5" y="11" width="13" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  refresh: '<path d="M19 12a7 7 0 1 1-2-4.9M19 4v4h-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  grip: '<path d="M9 7v.1M15 7v.1M9 12v.1M15 12v.1M9 17v.1M15 17v.1"/>',
  book: '<path d="M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5zM12 6.5v13"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  panel: '<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M10 5v14"/>',
  people: '<circle cx="9" cy="9" r="3"/><path d="M3 20a6 6 0 0 1 12 0M16 6a3 3 0 0 1 0 6M18 20a6 6 0 0 0-2-4.5"/>',
  folder: '<path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6z"/>',
};

export function icon(name, size = 15, width = 1.7) {
  const holder = document.createElement('span');
  holder.className = `kh-icon kh-icon-${name}`;
  holder.setAttribute('aria-hidden', 'true');
  holder.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`;
  return holder;
}

export const botNameOf = (card, bots) => bots?.get(card.bot_id)?.name || '';

// Who the card came from: the bot's own face, Kairos's mark for a chat, a clock for a routine, a pencil for yours.
export function face(card, bots) {
  const kind = card.source?.kind;
  const bot = bots?.get(card.bot_id);
  if (bot) return el('span', { class: 'kh-face' }, [agentAvatar(bot, 28)]);
  if (kind === 'routine') return el('span', { class: 'kh-face kh-tile' }, [icon('clock')]);
  if (kind === 'person') return el('span', { class: 'kh-face kh-tile' }, [icon('corrected')]);
  return el('span', { class: 'kh-face kh-mark', 'aria-hidden': 'true' }, [el('i'), el('i')]);
}

export const button = (text, look = '', attrs = {}) => el('button', { type: 'button', class: `kh-btn${look ? ` kh-btn-${look}` : ''}`, text, ...attrs });

export function calloutBox({ tone = 'gold', icon: name, title, text }, action = null) {
  return el('div', { class: `kh-callout kh-tone-${tone}` }, [
    el('div', { class: 'kh-callout-words' }, [
      el('span', { class: 'kh-callout-title' }, [icon(name, 15, 1.8), el('span', { text: title })]),
      el('span', { class: 'kh-callout-text', text }),
    ]),
    action,
  ]);
}

// "Forget …?" for one card. Resolves 'forget', 'retire' or null.
export function forgetDialog(card) {
  return choiceDialog({
    title: `Forget “${card.title}”?`,
    message: 'The card is deleted, and Kairos won’t learn it again. You can’t undo this.',
    quiet: card.status === 'retired' ? null : ['retire', 'Retire instead'],
    confirm: ['forget', 'Forget'],
  });
}

// The one question before what was typed on a card is thrown away. Resolves true to throw it away.
export const discardDialog = () => confirmDialog({ title: 'Discard this draft?', message: 'Nothing has been saved yet.', confirmLabel: 'Discard draft', cancelLabel: 'Keep editing' });

export function choiceDialog({ title, message, quiet = null, confirm }) {
  return new Promise(resolve => {
    let answer = null;
    const cancel = button('Cancel', 'line');
    const yes = button(confirm[1], 'danger');
    const other = quiet ? button(quiet[1], 'quiet') : null;
    const dialog = openPanelDialog({
      title, describe: true, className: 'kh-dialog', initialFocus: cancel,
      body: el('p', { text: message }),
      footer: el('div', { class: 'kh-dialog-keys' }, [other, el('span', { class: 'kh-space' }), cancel, yes]),
      onClose: () => resolve(answer),
    });
    const done = value => { answer = value; dialog.close(); };
    cancel.addEventListener('click', () => done(null));
    yes.addEventListener('click', () => done(confirm[0]));
    other?.addEventListener('click', () => done(quiet[0]));
  });
}

const row = (label, value) => el('div', { class: 'kh-fact' }, [el('span', { class: 'kh-fact-label', text: label }), el('span', { class: 'kh-fact-value' }, [value])]);

/*
 * One card in `host`. `card` is null for Write a card. The callers' hooks:
 *   onClose()            the × (and Cancel while writing a new card); the page asks first when `dirty`
 *   onChanged(card, was) a card was saved, approved, retired, restored or merged (`was` is the id it had)
 *   onForgotten(id)      it is gone
 *   onOpenChat(card)     "Open the chat"
 *   onChangeBot(botId)   "Change" on a private card
 */
export function createCardPane(host, { card = null, bots = new Map(), onClose, onChanged, onForgotten, onOpenChat, onChangeBot, face: showFace = true }) {
  let current = card;
  let editing = !card;
  let draft = card ? null : model.draftOf(null);
  let start = card ? null : model.draftOf(null);     // what the form opened with
  const dirty = () => editing && JSON.stringify(model.fieldsOf(draft)) !== JSON.stringify(model.fieldsOf(start));
  let conflict = null;   // the stored card, when another save beat this one
  let busy = false;
  let dragged = null;
  const titleId = `kh-card-title-${++titles}`;
  host.setAttribute('aria-labelledby', titleId);

  const head = title => el('header', { class: 'kh-card-head' }, [
    !editing && showFace ? face(current, bots) : null,
    el('h2', { id: titleId, class: 'kh-card-title', text: title }),
    el('button', { type: 'button', class: 'kh-x', 'aria-label': 'Close', onclick: () => onClose?.() }, [icon('close')]),
  ]);

  async function act(run) {
    if (busy) return;
    busy = true;
    host.setAttribute('aria-busy', 'true');
    try { await run(); }
    catch { /* api() has already said why */ }
    finally { busy = false; host.removeAttribute('aria-busy'); }
  }
  const post = verb => act(async () => {
    const was = current.id;
    current = await api(`/api/know-how/${encodeURIComponent(was)}/${verb}`, { method: 'POST' });
    if (verb === 'approve' && current.id !== was) toast('Approved, and added to a card you already had');
    onChanged?.(current, was);
    draw();
  });

  async function forget() {
    const choice = await forgetDialog(current);
    if (choice === 'retire') return post('retire');
    if (choice !== 'forget') return;
    await act(async () => {
      const id = current.id;
      await api(`/api/know-how/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onForgotten?.(id);
    });
  }

  function view() {
    const name = botNameOf(current, bots);
    const note = model.callout(current, name);
    const last = model.lastResultText(current);
    const works = model.worksWith(current.tools);
    const source = current.source || {};
    const openLink = current.source_open
      ? el('button', { type: 'button', class: 'kh-link', text: 'Open the chat', onclick: () => onOpenChat?.(current) })
      : null;
    const learned = source.kind === 'person' || !['chat', 'bot', 'kip'].includes(source.kind) || current.source_open
      ? row('Learned from', el('span', { class: 'kh-fact-split' }, [el('span', { text: model.learnedText(current, name) }), openLink]))
      : null;
    const result = last ? el('span', { class: `kh-result kh-result-${current.last_result}` }, [icon(current.last_result, 14, 2), el('span', { text: last })]) : null;
    const change = note?.action && onChangeBot ? el('button', { type: 'button', class: 'kh-link', text: note.action, onclick: () => onChangeBot(current.bot_id) }) : null;

    const list = (items, className, mark) => el(className, { class: 'kh-lines' }, items.map((text, index) => el('li', {}, [mark(index), el('span', { text })])));
    const scroll = el('div', { class: 'kh-card-scroll' }, [
      note ? calloutBox(note, change) : null,
      current.when_to_use ? el('p', { class: 'kh-when', text: /[.!?]$/.test(current.when_to_use) ? current.when_to_use : `${current.when_to_use}.` }) : null,
      el('div', { class: 'kh-part' }, [el('h3', { text: 'Steps' }),
        list(current.steps, 'ol', index => el('span', { class: 'kh-number', 'aria-hidden': 'true', text: String(index + 1) }))]),
      current.gotchas.length ? el('div', { class: 'kh-part' }, [el('h3', { text: 'Watch out for' }),
        list(current.gotchas.map(model.shownWarning), 'ul', () => el('span', { class: 'kh-warn-mark' }, [icon('failed', 15, 1.8)]))]) : null,
      el('div', { class: 'kh-facts' }, [
        row('Who can use it', model.audienceText(current, name)),
        learned,
        result ? row('Last result', result) : null,
        row('Used', current.times_used ? (current.times_used === 1 ? 'Once' : `${current.times_used} times`) : 'Not used yet'),
        works ? row('Works with', works) : null,
      ]),
    ]);

    const keys = [button('Forget', 'red', { onclick: forget }), el('span', { class: 'kh-space' })];
    if (current.status === 'retired') keys.push(button('Restore', 'gold', { onclick: () => post('restore') }));
    else if (current.status === 'waiting') keys.push(button('Edit', 'line', { onclick: edit }), button('Approve', 'gold', { onclick: () => post('approve') }));
    else keys.push(button('Retire', 'line', { onclick: () => post('retire') }), button('Edit', 'line', { onclick: edit }));
    return [head(current.title), scroll, el('footer', { class: 'kh-card-foot' }, keys)];
  }

  function edit() {
    draft = model.draftOf(current);
    start = model.draftOf(current);
    conflict = null;
    editing = true;
    draw();
    host.querySelector('input')?.focus();
  }

  async function leaveEdit() {
    if (!current) { onClose?.(); return; }
    if (dirty() && !await discardDialog()) return;
    editing = false;
    conflict = null;
    draw();
  }

  async function save() {
    const problem = model.draftProblem(draft);
    if (problem) { toast(problem, 'error'); return; }
    await act(async () => {
      const fields = model.fieldsOf(draft);
      if (!current) {
        current = await api('/api/know-how', { method: 'POST', body: JSON.stringify(fields) });
      } else {
        const id = current.id;
        try {
          current = await api(`/api/know-how/${encodeURIComponent(id)}`, { method: 'PUT', toast: false,
            body: JSON.stringify({ ...fields, tools: current.tools, expected_revision: current.revision }) });
        } catch (error) {
          if (!String(error.message).startsWith('409')) { toast(error.message.replace(/^\d+: /, ''), 'error'); return; }
          conflict = await api(`/api/know-how/${encodeURIComponent(id)}`);
          current = conflict;
          draw();
          return;
        }
      }
      editing = false;
      conflict = null;
      onChanged?.(current, current.id);
      draw();
    });
  }

  function form() {
    const parts = conflict ? model.changedParts(draft, conflict) : [];
    const theirs = (field, index) => parts.find(part => part.field === field && part.index === index);
    const nowLine = (part, apply) => el('div', { class: 'kh-now' }, [
      el('span', { text: `Now: ${part.now || 'removed'}` }),
      button('Use this', 'line', { onclick: () => { apply(); draw(); } }),
    ]);
    const counter = (length, limit) => el('span', { class: 'kh-count', text: `${length} of ${limit}` });
    const field = (label, key, limit, multiline) => {
      const count = counter(draft[key].length, limit);
      const box = el(multiline ? 'textarea' : 'input', { class: `kh-input${theirs(key) ? ' kh-changed' : ''}`, maxlength: String(limit), 'aria-label': label, ...(multiline ? { rows: '2' } : { type: 'text' }) });
      box.value = draft[key];
      box.addEventListener('input', () => { draft[key] = box.value; count.textContent = `${box.value.length} of ${limit}`; });
      const part = theirs(key);
      return el('div', { class: 'kh-field' }, [
        el('span', { class: 'kh-field-head' }, [el('span', { text: label }), count]), box,
        part ? nowLine(part, () => { draft[key] = part.now; }) : null,
      ]);
    };
    const lines = (key, label, noun, limit, most, addText) => {
      const rows = draft[key].map((value, index) => {
        const box = el('textarea', { class: `kh-input${theirs(key, index) ? ' kh-changed' : ''}`, rows: '1', maxlength: String(limit), 'aria-label': `${noun} ${index + 1}` });
        box.value = value;
        box.addEventListener('input', () => { draft[key][index] = box.value; });
        box.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
        const move = to => {
          if (to < 0 || to >= draft[key].length || to === index) return;
          draft[key].splice(to, 0, ...draft[key].splice(index, 1));
          draw();
          host.querySelectorAll(`[data-grip="${key}"]`)[to]?.focus();
        };
        // The handle drags with the mouse and moves with the arrow keys.
        const grip = el('button', { type: 'button', class: 'kh-grip', draggable: 'true', 'data-grip': key, 'aria-label': `Move ${noun.toLowerCase()} ${index + 1}` }, [icon('grip', 14, 2.2)]);
        grip.addEventListener('keydown', event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          move(index + (event.key === 'ArrowUp' ? -1 : 1));
        });
        grip.addEventListener('dragstart', event => { dragged = { key, index }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', box.value); });
        grip.addEventListener('dragend', () => { dragged = null; });
        const line = el('div', { class: 'kh-line-edit' }, [grip, box,
          el('button', { type: 'button', class: 'kh-x kh-x-small', 'aria-label': `Remove ${noun.toLowerCase()} ${index + 1}`,
            onclick: () => { draft[key].splice(index, 1); draw(); } }, [icon('close', 12)])]);
        line.addEventListener('dragover', event => { if (dragged?.key === key) event.preventDefault(); });
        line.addEventListener('drop', event => {
          if (dragged?.key !== key) return;
          event.preventDefault();
          draft[key].splice(index, 0, ...draft[key].splice(dragged.index, 1));
          dragged = null;
          draw();
        });
        const part = theirs(key, index);
        return el('div', { class: 'kh-line-group' }, [line, part ? nowLine(part, () => { draft[key][index] = part.now; }) : null]);
      });
      const add = draft[key].length < most
        ? el('button', { type: 'button', class: 'kh-add', onclick: () => { draft[key].push(''); draw(); host.querySelector(`[aria-label="${noun} ${draft[key].length}"]`)?.focus(); } },
          [icon('plus', 14), el('span', { text: addText })])
        : null;
      return el('div', { class: 'kh-part' }, [el('h3', { text: `${label}, ${draft[key].length} of ${most}` }), el('div', { class: 'kh-line-list' }, rows), add]);
    };

    const scroll = el('div', { class: 'kh-card-scroll' }, [
      conflict ? calloutBox({ tone: 'gold', icon: 'refresh', title: 'This card changed while you were editing', text: model.changedSentence(parts) }) : null,
      field('Title', 'title', model.LIMITS.title, false),
      field('When to use it', 'when_to_use', model.LIMITS.when, true),
      lines('steps', 'Steps', 'Step', model.LIMITS.step, model.LIMITS.steps, 'Add a step'),
      lines('gotchas', 'Watch out for', 'Watch-out', model.LIMITS.gotcha, model.LIMITS.gotchas, 'Add a watch-out'),
    ]);
    const keys = [el('span', { class: 'kh-space' })];
    if (conflict) {
      keys.push(button('Keep the new one', 'line', { onclick: () => { editing = false; conflict = null; onChanged?.(current, current.id); draw(); } }),
        button('Save mine', 'gold', { onclick: save }));
    } else keys.push(button('Cancel', 'line', { onclick: leaveEdit }), button('Save', 'gold', { onclick: save }));
    return [head(current ? 'Edit card' : 'Write a card'), scroll, el('footer', { class: 'kh-card-foot' }, keys)];
  }

  function draw() {
    const at = host.querySelector('.kh-card-scroll')?.scrollTop || 0;
    host.classList.add('kh-card');
    host.classList.toggle('kh-editing', editing);
    host.replaceChildren(...(editing ? form() : view()));
    const scroll = host.querySelector('.kh-card-scroll');
    scroll.scrollTop = at;
    for (const box of host.querySelectorAll('textarea')) grow(box);
  }

  // A line grows with its words; it never scrolls inside itself.
  function grow(box) {
    const fit = () => { box.style.height = 'auto'; if (box.scrollHeight) box.style.height = `${box.scrollHeight + 2}px`; };
    box.addEventListener('input', fit);
    fit();
    requestAnimationFrame(fit);
  }

  draw();
  return {
    get id() { return current?.id || ''; },
    get editing() { return editing; },
    // Something was typed that is not saved.
    get dirty() { return dirty(); },
    // Fresh data for a card that is only being read; an open form keeps what was typed.
    update(next) { if (!editing && current && next) { current = next; draw(); } },
  };
}
