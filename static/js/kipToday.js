// Today in the right side card on Kip's page as designed (2.4.0, Designs/Kip "Kairos Kip", host feature kip_page).
// The date, what waits for a yes (kipDecisions.js), what Kip prepared (kipPrepared.js), then Needs you, Reminders (with "+" for the New reminder card and Done on each; host feature kip_reminders), Your day and
// Important emails (the spec's names, decided 2026-12-18). A row is its title, a quiet line under it and at most one button on the right.
// The New reminder card opens over the list: what to remind you about, the day, the time and whether it repeats, then Cancel and Save.
// Read from /api/front-desk/today (front_desk_brief.py: needs, day, mail) and /api/front-desk/reminders. Styles: ../css/kip-page.css.
import { h } from './botsUi.js';
import { decisionCard, openDecisions } from './kipDecisions.js';
import { openPrepared, preparedRow } from './kipPrepared.js';
import { dayChoices, reminderWhen, nextHour, rowAction, REPEAT_LABELS } from './kipPageModel.js';

const enc = encodeURIComponent;
const sharedApi = async (...args) => (await import('./api.js')).api(...args);
const PLUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const SECTIONS = [['needs', 'Needs you'], ['reminders', 'Reminders'], ['day', 'Your day'], ['mail', 'Important emails']];

// body: the side card's body. options: { api, reminders (bool), openThread(id), kipName(), now() }. Returns { dispose, refresh, newReminder }.
export function drawKipToday(body, { api = sharedApi, reminders = false, openThread, kipName = () => 'Kip', now = () => Date.now() / 1000 } = {}) {
  let disposed = false, today = null, list = null, unread = false, problem = '', asks = [], ready = [];
  const request = (path, options = {}) => api(path, { cache: 'no-store', toast: false, ...options });
  const root = h('div', { class: 'kt-today' });
  body.replaceChildren(root);

  const button = (text, onclick, extra = '') => h('button', { type: 'button', class: `kt-btn${extra}`, text, onclick });
  const row = (title, note, control, attrs = {}) => h('div', { class: 'kt-row', ...attrs }, [
    h('div', { class: 'kt-row-text' }, [h('span', { class: 'kt-row-title', text: title }), note ? h('span', { class: 'kt-row-note', text: note }) : null]), control || null]);
  const failed = (node, error) => { node.disabled = false; problem = String(error?.message || '').replace(/^\d+:\s*/, '') || 'That did not work. Try again.'; paint(); };

  const briefButton = item => {
    const action = rowAction(item);
    if (!action) return null;
    if (action.kind === 'open_url') return h('a', { class: 'kt-btn', href: action.arg, target: '_blank', rel: 'noopener noreferrer', text: action.label });
    if (action.kind === 'open_thread') return button(action.label, () => openThread?.(action.arg));
    const control = button(action.label, async () => {
      control.disabled = true;
      try {
        const result = await request(`/api/front-desk/brief/rows/${enc(item.id)}/draft`, { method: 'POST', body: '{}' });
        if (disposed) return;
        const thread = result?.thread_id || result?.open_thread_id;
        control.replaceWith(h('span', { class: 'kt-done', text: 'Started' }));
        if (thread) openThread?.(thread);
      } catch (error) { failed(control, error); }
    });
    return control;
  };
  const reminderRow = item => {
    const done = button('Done', async () => {
      done.disabled = true;
      try { await request(`/api/front-desk/reminders/${enc(item.id)}/done`, { method: 'POST', body: '{}' }); if (!disposed) { list = list.filter(r => r.id !== item.id); paint(); } }
      catch (error) { failed(done, error); }
    });
    const note = [item.when_label, item.repeat && item.repeat !== 'none' ? REPEAT_LABELS[item.repeat] : ''].filter(Boolean).join(' · ');
    return row(item.title, note, done, { 'data-reminder-id': item.id });
  };

  // -- The New reminder card -------------------------------------------------------------------------------------------------------
  let card = null, plusButton = null;
  const closeCard = ({ focus = true } = {}) => { if (!card) return; card.remove(); card = null; if (focus) plusButton?.focus(); };
  function menuChip(label, choices, pick) {
    const chip = h('button', { type: 'button', class: 'kt-chip', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', text: label });
    const menu = h('div', { class: 'kt-chip-menu', role: 'listbox', hidden: true }, choices.map(choice => h('button', { type: 'button', role: 'option', class: 'kt-chip-option', text: choice.label,
      onclick: () => { pick(choice); chip.textContent = choice.label; menu.hidden = true; chip.setAttribute('aria-expanded', 'false'); chip.focus(); } })));
    chip.addEventListener('click', () => { menu.hidden = !menu.hidden; chip.setAttribute('aria-expanded', String(!menu.hidden)); if (!menu.hidden) menu.querySelector('.kt-chip-option')?.focus(); });
    menu.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); menu.hidden = true; chip.setAttribute('aria-expanded', 'false'); chip.focus(); } });
    return h('span', { class: 'kt-chip-wrap' }, [chip, menu]);
  }
  function newReminder() {
    if (card) { card.querySelector('.kt-new-title')?.focus(); return; }
    let offset = 0, repeat = 'none';
    const title = h('input', { type: 'text', class: 'kt-new-title', placeholder: 'Remind me to…', 'aria-label': 'What to remind you about', maxlength: '200' });
    const time = h('input', { type: 'time', class: 'kt-chip kt-time', value: nextHour(now()), 'aria-label': 'Time', step: '300' });
    const note = h('p', { class: 'kt-note', role: 'alert', hidden: true });
    const save = h('button', { type: 'submit', class: 'kt-btn is-primary', text: 'Save' });
    const form = h('form', { class: 'kt-new', 'aria-label': 'New reminder' }, [title,
      h('div', { class: 'kt-chips' }, [menuChip('Today', dayChoices(now()), c => { offset = c.offset; }), time,
        menuChip(REPEAT_LABELS.none, Object.entries(REPEAT_LABELS).map(([value, label]) => ({ value, label })), c => { repeat = c.value; })]),
      note, h('div', { class: 'kt-new-actions' }, [button('Cancel', () => closeCard()), save])]);
    form.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); closeCard(); } });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const words = title.value.trim(), when = reminderWhen(offset, time.value, now());
      if (!words) { note.textContent = 'Say what to remind you about.'; note.hidden = false; title.focus(); return; }
      if (!when) { note.textContent = 'Choose a time.'; note.hidden = false; time.focus(); return; }
      save.disabled = true;
      try {
        await request('/api/front-desk/reminders', { method: 'POST', body: JSON.stringify({ title: words, when, repeat }) });
        if (disposed) return;
        closeCard(); await load();
      } catch (error) { save.disabled = false; note.textContent = String(error?.message || '').replace(/^\d+:\s*/, '') || 'Could not save. Try again.'; note.hidden = false; }
    });
    card = form;
    root.append(card);
    // It opens under the Reminders heading, over the list (the board's New reminder card).
    const head = plusButton?.closest('.kt-head');
    if (head) card.style.setProperty('--kt-new-top', `${head.offsetTop + head.offsetHeight}px`);
    title.focus();
  }

  function paint() {
    if (disposed) return;
    const sections = new Map((today?.sections || []).map(section => [section.id, section]));
    const parts = [h('p', { class: 'kt-date', text: new Date(now() * 1000).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) })];
    if (problem) parts.push(h('p', { class: 'kt-note', role: 'alert', text: problem }));
    // Cards waiting on a yes or no (Kip's private text or urgent call), first. A card keeps its answer on screen until the next read.
    if (asks.length) parts.push(h('section', { class: 'kt-section', 'data-section': 'decisions' }, [h('div', { class: 'kt-head' }, [h('h3', { text: 'Waiting for your yes' })]),
      ...asks]));
    // What Kip got ready on its own (kip_private_prep), next: it is waiting for them, and asks for nothing.
    if (ready.length) parts.push(h('section', { class: 'kt-section', 'data-section': 'prepared' }, [h('div', { class: 'kt-head' }, [h('h3', { text: 'Prepared for you' })]), ...ready]));
    for (const [id, label] of SECTIONS) {
      if (id === 'reminders') {
        if (!reminders) continue;
        plusButton = h('button', { type: 'button', class: 'kt-plus rd-press', 'aria-label': 'New reminder', onclick: () => newReminder() });
        plusButton.innerHTML = PLUS;
        parts.push(h('section', { class: 'kt-section', 'data-section': id }, [h('div', { class: 'kt-head' }, [h('h3', { text: label }), plusButton]),
          ...(list?.length ? list.map(reminderRow) : [list ? h('p', { class: 'kt-empty', text: 'No reminders. Press + to add one.' })
            : unread ? h('p', { class: 'kt-empty', role: 'alert', text: 'Reminders could not load. Try again in a moment.' }) : h('p', { class: 'kt-empty', role: 'status', text: 'Loading…' })])]));
        continue;
      }
      const section = sections.get(id);
      if (!section) continue;
      const rows = (section.rows || []).map(item => row(item.text, item.note, briefButton(item), { 'data-row-id': item.id }));
      parts.push(h('section', { class: 'kt-section', 'data-section': id }, [h('div', { class: 'kt-head' }, [h('h3', { text: label })]),
        ...(rows.length ? rows : [h('p', { class: 'kt-empty', text: section.empty || 'Nothing here.' })]),
        Number(section.more) > 0 ? h('p', { class: 'kt-empty', text: `${Math.floor(section.more)} more` }) : null]));
    }
    const open = card;
    root.replaceChildren(...parts);
    if (open) root.append(open);
  }
  async function load() {
    const [brief, held, decisions, prepared] = await Promise.allSettled([request('/api/front-desk/today'), reminders ? request('/api/front-desk/reminders') : Promise.resolve({ reminders: [] }),
      request('/api/front-desk/decisions'), request('/api/front-desk/prepared')]);   // 404 while the feature is off: no section
    if (disposed) return;
    asks = decisions.status === 'fulfilled' ? openDecisions(decisions.value?.items, now()).map(item => decisionCard(item, {
      names: decisions.value?.names || {}, now: now(),
      send: (id, body) => request(`/api/front-desk/decisions/${enc(id)}`, { method: 'POST', body: JSON.stringify(body) }) })) : [];
    // One that is open stays as the person left it.
    const opened = new Map(ready.filter(node => node.querySelector('.kt-prep')).map(node => [node.dataset.preparedId, node]));
    ready = prepared.status === 'fulfilled' ? openPrepared(prepared.value?.items, now()).map(item => opened.get(item.id) || preparedRow(item, { now: now(), name: kipName(),
      read: id => request(`/api/front-desk/prepared/${enc(id)}`), done: id => request(`/api/front-desk/prepared/${enc(id)}/done`, { method: 'POST', body: '{}' }),
      onDone: id => { ready = ready.filter(node => node.dataset.preparedId !== id); paint(); } })) : [];
    if (brief.status === 'fulfilled') today = brief.value;
    if (Array.isArray(held.value?.reminders)) list = held.value.reminders;   // a failed read keeps what was read; before that it is told, not "No reminders" (AR94)
    unread = !list;
    problem = brief.status === 'rejected' && !today ? 'Today could not load. Try again in a moment.' : '';
    paint();
  }
  paint(); load();
  return { refresh: load, newReminder, dispose() { disposed = true; } };
}
