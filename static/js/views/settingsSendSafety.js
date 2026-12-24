import { api, el, toast } from '../api.js';
import { group, row, note, pill, toggle, empty } from '../settingsKit.js';

// Settings > Safety, the send checks (2.4.0 field reports 7 to 25; core/send_rules.py). Each group shows only while its
// host feature is on. Everything here is the owner's own: no model reaches these routes.

const errorText = (error) => String((error && error.message) || 'That could not be saved.').replace(/^\d+: /, '');
const when = (at) => new Date(at * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const input = (attrs) => el('input', { type: 'text', class: 'safety-blocked-input', autocomplete: 'off', spellcheck: 'false', ...attrs });
const button = (text, onclick, cls = 'btn quiet', attrs = {}) => el('button', { type: 'button', class: cls, text, onclick, ...attrs });

export async function renderSendSafety(host) {
  const status = el('p', { class: 'set-note', role: 'status', 'aria-live': 'polite' });
  let state;
  try { state = await api('/api/safety/send-rules', { toast: false }); } catch { return; }
  if (!state.any || !host.isConnected) return;
  const on = (name) => !!state.features[name];
  let queue = [], actions = [], people = [];

  async function save(changes, done) {
    status.textContent = '';
    try {
      state = await api('/api/safety/send-rules', { method: 'PUT', toast: false, body: JSON.stringify(changes) });
      toast(done || 'Saved', 'success');
    } catch (error) { status.textContent = errorText(error); return; }
    draw();
  }

  function limits() {
    const per = input({ type: 'number', min: '0', max: '20', value: String(state.rules.per_person), 'aria-label': 'Most emails and texts a day to one person', 'data-send': 'per_person' });
    const bot = input({ type: 'number', min: '0', max: '500', value: String(state.rules.per_bot), 'aria-label': 'Most emails and texts a day from one bot', 'data-send': 'per_bot' });
    const start = input({ type: 'time', value: state.rules.quiet_start, 'aria-label': 'Quiet hours start', 'data-send': 'quiet_start' });
    const end = input({ type: 'time', value: state.rules.quiet_end, 'aria-label': 'Quiet hours end', 'data-send': 'quiet_end' });
    const rows = [];
    if (on('send_daily_limits')) {
      rows.push(row({ title: 'Each person', description: 'Most emails and texts a day to one person. Past it Kairos refuses; it does not ask.', control: per }));
      rows.push(row({ title: 'Each bot', description: 'Most a day from one bot, at every level including Full. Your own chats and tasks count together.', control: bot }));
    }
    if (on('text_quiet_hours')) {
      rows.push(row({ title: 'No texts from', description: 'To anyone but you, at every level.', control: [start, el('span', { class: 'set-note', text: 'to' }), end] }));
    }
    rows.push(row({ title: 'Save', control: button('Save', () => save({
      ...(on('send_daily_limits') ? { per_person: Number(per.value), per_bot: Number(bot.value) } : {}),
      ...(on('text_quiet_hours') ? { quiet_start: start.value, quiet_end: end.value } : {}),
    }), 'btn safety-save', { 'data-send-save': 'limits' }) }));
    return group({ title: 'Daily limits and quiet hours', description: 'Hard limits. Only you change them, here.' }, rows);
  }

  function names() {
    const preferred = input({ value: state.rules.preferred_name, placeholder: 'How you want to be addressed', 'aria-label': 'Your preferred name', 'data-send': 'preferred_name' });
    const nicknames = input({ value: (state.rules.other_names || []).join(', '), placeholder: 'Names Kairos must not use for you', 'aria-label': 'Names not to use', 'data-send': 'other_names' });
    const words = input({ value: (state.rules.ai_words || []).join(', '), placeholder: 'More words to keep out of mail to others', 'aria-label': 'Extra wording to refuse', 'data-send': 'ai_words' });
    const list = (field) => field.value.split(',').map((item) => item.trim()).filter(Boolean);
    return group({ title: 'Wording checks', description: 'Kairos refuses a send that has a wrong weekday, an unfilled [Name] or {{x}}, an incomplete address, or someone it wrote to in the last 72 hours.' }, [
      row({ title: 'Preferred name', control: preferred }),
      row({ title: 'Names not to use', description: 'Nicknames and short forms. Kairos refuses a send that uses one for you.', control: nicknames }),
      row({ title: 'Kairos or AI in mail to others', description: 'Refuse mail to anyone outside that names Kairos or AI.',
        control: toggle({ checked: state.rules.ai_check !== false, label: 'Refuse AI wording', onChange: (next) => save({ ai_check: next }) }) }),
      row({ title: 'Extra wording', control: words }),
      row({ title: 'Save', control: button('Save', () => save({ preferred_name: preferred.value, other_names: list(nicknames), ai_words: list(words) }), 'btn safety-save', { 'data-send-save': 'wording' }) }),
    ]);
  }

  function onlyThese() {
    const rows = [];
    for (const bot of state.bots || []) {
      const entry = (state.rules.only_these || {})[bot.id] || { on: false, people: [] };
      const people = input({ value: (entry.people || []).join(', '), placeholder: 'ann@example.com, @example.com, +15550100199', 'aria-label': `People ${bot.name} may reach`, 'data-send-people': bot.id });
      rows.push(row({ title: bot.name, description: entry.on ? 'Only these people. Everyone else is refused.' : 'Not limited.',
        control: [toggle({ checked: !!entry.on, label: `Only these people for ${bot.name}`, onChange: (next) => save({ only_these: { ...state.rules.only_these, [bot.id]: { on: next, people: entry.people || [] } } }) }), people,
          button('Save list', () => save({ only_these: { ...state.rules.only_these, [bot.id]: { on: !!entry.on, people: people.value.split(',').map((x) => x.trim()).filter(Boolean) } } }))] }));
    }
    return group({ title: 'Only these people', description: 'Limit a bot to a list of people, by email, domain or phone number. Email, texts and connector sends to anyone else are refused.' },
      rows.length ? rows : [empty('You have no bots yet.')]);
  }

  function deferred() {
    const rows = (state.rules.deferred || []).map((item) => row({ title: item.who, description: `${item.status}${item.note ? `: ${item.note}` : ''}${item.until ? `, until ${when(item.until)}` : ''}`,
      attrs: { 'data-deferred': item.who },
      control: button('Clear', () => save({ deferred: state.rules.deferred.filter((r) => r.id !== item.id) }, 'Cleared'), 'btn quiet danger') }));
    return group({ title: 'Deferred by request', description: 'People who asked not to be contacted yet. Nothing is sent to them, by any chat, bot or routine, until you clear it.' },
      rows.length ? rows : [empty('Nobody is deferred.')]);
  }

  async function loadQueue() { queue = (await api('/api/safety/send-queue', { toast: false })).items; }
  async function queueCall(path, body, method = 'POST') {
    try { const out = await api(`/api/safety/send-queue${path}`, { method, toast: false, body: JSON.stringify(body) }); queue = out.items; if (out.refused?.length) status.textContent = out.refused.map((r) => r.why).join(' '); }
    catch (error) { status.textContent = errorText(error); }
    draw();
  }

  function queueGroup() {
    const waiting = queue.filter((item) => item.status === 'queued');
    const rows = queue.map((item) => row({
      title: `${item.message.to.join(', ')}: ${item.message.subject}`,
      description: item.status === 'queued' ? item.message.body.slice(0, 280) : `${item.status}${item.result ? `: ${item.result}` : ''}`,
      attrs: { 'data-queue': item.id, 'data-status': item.status }, stack: true,
      control: item.status === 'queued' ? [
        button('Approve', () => queueCall('/approve', { items: [{ id: item.id, hash: item.hash }] }), 'btn', { 'data-queue-approve': item.id }),
        button('Edit', () => { const body = window.prompt('Edit the message', item.message.body); if (body !== null) queueCall(`/${item.id}`, { body }, 'PUT'); }),
        button('Reject', () => queueCall('/reject', { ids: [item.id] }), 'btn quiet danger')] : pill(item.status, item.status === 'sent' ? 'ok' : 'muted'),
    }));
    return group({ title: 'Morning send queue', description: 'Drafts wait here. Approve each with one tap; Kairos then sends exactly what you approved, after checking the lists, limits and the kill switch again.',
      actions: waiting.length > 1 ? [button('Approve all', () => queueCall('/approve', { items: waiting.map((i) => ({ id: i.id, hash: i.hash })) }), 'btn')] : [] },
    rows.length ? rows : [empty('Nothing is waiting.')]);
  }

  async function loadActions() { const out = await api('/api/safety/actions', { toast: false }); actions = out.rows; }
  async function actionCall(request) {
    try { const out = await request(); actions = out.rows; } catch (error) { status.textContent = errorText(error); }
    draw();
  }

  function actionsGroup() {
    const rows = actions.slice(0, 40).map((item) => row({
      title: `${item.who.name} ${item.kind}`, description: `${when(item.at)}: ${item.what}`, attrs: { 'data-action': item.id },
      control: [el('select', { 'aria-label': 'What it did', onchange: (event) => actionCall(() => api(`/api/safety/actions/${item.id}`, { method: 'PUT', toast: false, body: JSON.stringify({ kind: event.target.value }) })) },
        ['drafted', 'sent', 'closed', 'scheduled'].map((kind) => el('option', { value: kind, text: kind, ...(kind === item.kind ? { selected: 'selected' } : {}) }))),
      button('Remove', () => actionCall(() => api(`/api/safety/actions/${item.id}`, { method: 'DELETE', toast: false })), 'btn quiet danger')],
    }));
    return group({ title: 'What Kairos did', description: 'Every chat, bot and routine writes what it drafted, sent, closed or scheduled here. New chats read it before offering a draft. You can correct or remove a line.' },
      rows.length ? rows : [empty('Nothing yet.')]);
  }

  async function loadPeople() { people = (await api('/api/safety/people', { toast: false })).people; }

  function peopleGroup() {
    const rows = people.slice(0, 60).map((person) => {
      const pronouns = input({ value: person.pronouns, placeholder: 'she/her, he/him, they/them', 'aria-label': `${person.name}'s pronouns`, 'data-person-pronouns': person.name });
      const role = input({ value: person.role, placeholder: 'Role', 'aria-label': `${person.name}'s role` });
      return row({ title: person.name, description: person.pronouns ? '' : 'Pronouns not given: Kairos will not guess.',
        control: [pronouns, role, button('Save', async () => {
          try { people = (await api('/api/safety/people', { method: 'PUT', toast: false, body: JSON.stringify({ name: person.name, pronouns: pronouns.value, role: role.value }) })).people; } catch (error) { status.textContent = errorText(error); }
          draw();
        })] });
    });
    return group({ title: 'People', description: 'Pronouns and role for the people Kairos writes about. When blank, it does not guess.' }, rows.length ? rows : [empty('No contacts yet.')]);
  }

  function draw() {
    const parts = [];
    if (on('send_daily_limits') || on('text_quiet_hours')) parts.push(limits());
    if (on('send_guard_block')) parts.push(names());
    if (on('send_recipient_lists')) parts.push(onlyThese());
    if (on('deferred_by_request')) parts.push(deferred());
    if (on('morning_send_queue')) parts.push(queueGroup());
    if (on('action_record')) parts.push(actionsGroup());
    if (on('contact_pronouns')) parts.push(peopleGroup());
    host.replaceChildren(note('Checks that make sends and deletes harder, never easier. Each one refuses; none asks.'), ...parts, status);
  }
  const loads = [];
  if (on('morning_send_queue')) loads.push(loadQueue());
  if (on('action_record')) loads.push(loadActions());
  if (on('contact_pronouns')) loads.push(loadPeople());
  try { await Promise.all(loads); } catch (error) { status.textContent = errorText(error); }
  if (host.isConnected) draw();
}
