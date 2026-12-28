// Kip's Settings on the designed page (2.4.0, Designs/Kip "Settings (reorganised)", host feature kip_page). The first card is six lines,
// each an icon, its name and its current value; a line opens its group as its own card with a back arrow:
//   Look                  the look picker (kipLooks.js)
//   Model                 the account (connection), its models, Thinking, Daily limit (PATCH /api/agents/{id})
//   Voice and calls       Speak its replies, Voice, Call mode
//   Behaviour             Asks before acting (the five-choice list; Custom opens Ask, Auto or Never per kind), Reply style, Standing
//                         instructions, Kip's computer
//   Notices and reminders Tell me when it needs me, Look for ways to help (what it watches, how often), Morning note, Reach me, Quiet hours
//   Memory and data       Remember things, Memory, Accounts it can read, Devices, Recent activity, Safety (Stop everything, the switches,
//                         Post publicly, Export, Forget everything)
// Under the six, split by a line: "Kip is on" with its switch. Everything here is the owner's: Kip never changes these himself; every
// save goes to a route behind the owner's session, and the server's one permission gate decides what Kip may do with them.
// A part whose route is not there yet (the server answers 404) shows "Not available yet" instead of a control.
import { icon } from './botsIcons.js';
import { panelSwitch, panelNote } from './sidePanel.js';
import { morningNoteOn } from './kipPanelModel.js';
import { calledKip } from './kipCompanion.js';
import { defaultModelName } from './defaultModel.js';
import { APPROVALS, approvalOf, levelOf, FULL_ASKS, FULL_ASKS_SHORT, REPLY_STYLES, CALL_MODES, callModeOf, runsLine } from './kipSettingsModel.js';
import { RULE_KINDS, RULE_CHOICES, WATCH_SOURCES, WATCH_CADENCES, watchWords, DAYS, THROUGH, contactRules, settingValues, thinkingLevels, prepStatus } from './kipSettingsGroupsModel.js';

const messageOf = error => String(error?.message || error).replace(/^\d+:\s*/, '') || 'Could not save. Try again.';
const missing = error => /^404\b/.test(String(error?.message || ''));
// What a part holds: undefined before it is read, null while it is, false when this Kairos has no such route, UNREAD when it could
// not be read. An unread part shows no control: what it would show, and save, is nobody's choice. Opening the card again reads again.
const UNREAD = Symbol('unread');
const failedRead = error => (missing(error) ? false : UNREAD);

// k: { shell, make, request, write, record(), rec(), save(patch), saving(), voices(), realtime(), panelData(), watch(), daily(), dailyPatch(body),
//      show(view, options), navigate(target, options), lookWords(), shownName() }
export function createSettingsGroups(k) {
  const { make } = k;
  let open = '', models = null, catalog = {}, rules = undefined, safety = undefined, reach = undefined, contact = undefined, posts = undefined, note = '', disposed = false;

  const line = ({ title, detail = '', tail = null, onClick = null, label = '', lead = null, danger = false }) => {
    const text = make('span', { class: 'ks-text' }, [make('span', { class: 'ks-title', text: title }), detail ? make('span', { class: 'ks-detail', text: detail }) : null]);
    const cls = `ks-row${onClick ? ' is-action' : ''}${danger ? ' is-danger' : ''}`;
    const parts = [lead, text, ...[].concat(tail)];
    return onClick ? make('button', { type: 'button', class: cls, 'aria-label': label || [title, detail].filter(Boolean).join(', '), onclick: onClick }, parts)
      : make('div', { class: cls }, parts);
  };
  const value = text => make('span', { class: 'ks-value', text });
  const pill = text => make('span', { class: 'ks-pill', 'aria-hidden': 'true', text });
  const head = text => make('p', { class: 'ks-head', text });
  const lead = name => make('span', { class: 'ks-lead', 'aria-hidden': 'true' }, [icon(name, { size: 15 })]);
  const sw = (label, on, onToggle, disabled = false) => panelSwitch({ label, on, disabled: disabled || k.saving() || !k.rec(), onToggle });
  const select = (label, options, current, onPick, disabled = false) => {
    const node = make('select', { class: 'ks-select', 'aria-label': label, disabled: disabled || k.saving() || !k.rec() }, options.map(item => make('option', { value: item.value, text: item.label, disabled: item.disabled })));
    node.value = options.some(item => item.value === current) ? current : options[0]?.value ?? '';
    node.addEventListener('change', () => onPick(node.value));
    return node;
  };
  const pick = (label, on, onClick, detail = '') => make('button', { type: 'button', role: 'radio', class: `ks-pick${on ? ' is-on' : ''}`, 'aria-checked': String(on), onclick: onClick }, [
    make('span', { class: 'ks-text' }, [make('span', { class: 'ks-title', text: label }), detail ? make('span', { class: 'ks-detail', text: detail }) : null]),
    on ? make('span', { class: 'ks-tick', 'aria-hidden': 'true' }, [icon('check', { size: 15 })]) : null]);
  const chip = (label, on, onClick, disabled = false) => make('button', { type: 'button', class: `ks-chip${on ? ' is-on' : ''}`, 'aria-pressed': String(on), disabled, text: label, onclick: onClick });
  const unavailable = () => make('span', { class: 'ks-detail ks-soon', text: 'Not available yet' });
  const unread = what => panelNote(`${what} could not load. Try again in a moment.`, { error: true });
  const problemNote = () => (note ? panelNote(note, { error: true }) : null);
  async function act(fn) {
    note = '';
    try { await fn(); } catch (error) { note = messageOf(error); }
    if (!disposed) redraw(true);
  }

  // -- The first card: six lines and "Kip is on" ------------------------------------------------------------------------------------------
  function home() {
    open = '';
    const values = settingValues({ rec: k.rec(), record: k.record(), lookWords: k.lookWords(), models: models === UNREAD ? null : models, daily: k.daily() });
    const lines = [['look', 'image', 'Look'], ['model', 'sparkles', 'Model'], ['voice', 'phone', 'Voice and calls'], ['behaviour', 'shield', 'Behaviour'],
      ['notify', 'bell', 'Notices and reminders'], ['data', 'book-open', 'Memory and data']].map(([id, glyph, title]) => line({ title, lead: lead(glyph), tail: value(values[id]),
      onClick: () => (id === 'look' ? k.show('picker') : group(id)), label: `${title}, ${values[id]}` }));
    const name = k.shownName(), on = k.rec()?.enabled !== false;
    const power = make('div', { class: 'ks-power' }, [make('span', { class: 'ks-text' }, [make('span', { class: 'ks-title', text: `${name} is ${on ? 'on' : 'off'}` }),
      make('span', { class: 'ks-detail', text: 'Off: it answers, but picks up no scheduled work' })]), sw(`${name} is on`, on, next => k.save({ enabled: next }))]);
    k.shell.body.replaceChildren(...[make('div', { class: 'ks-list', role: 'list' }, lines), power, problemNote()].filter(Boolean));
    k.shell.setBack?.(null);
    if (!models) loadModels();
  }

  // -- One group as its own card ----------------------------------------------------------------------------------------------------------
  const TITLES = { model: 'Model', voice: 'Voice and calls', behaviour: 'Behaviour', notify: 'Notices and reminders', data: 'Memory and data',
    asks: 'Asks before acting', custom: 'Custom', quiet: 'Quiet hours', safety: 'Safety', reach: 'Reach me' };
  const PARENTS = { asks: 'behaviour', custom: 'asks', quiet: 'notify', safety: 'data', reach: 'notify' };
  // "Watch settings" (on a card in the conversation) opens Notices and reminders at its Watch part, outlined in gold for a moment (Designs/Kip, 2026-12-18).
  function group(id, { focus = true, point = '' } = {}) {
    if (id === 'watch') { id = 'notify'; point = 'watch'; }
    open = id;
    if (rules === UNREAD) rules = undefined;
    if (safety === UNREAD) safety = undefined;
    if (reach === UNREAD) reach = undefined;
    if (contact === UNREAD) contact = undefined;
    if (posts === UNREAD) posts = undefined;
    if (models === UNREAD) models = null;
    for (const account of Object.keys(catalog)) if (catalog[account] === UNREAD) delete catalog[account];
    k.show('card', { focus, card: { view: `set-${id}`, title: TITLES[id], back: () => (PARENTS[id] ? group(PARENTS[id]) : k.show('settings')), draw: () => { paintGroup(); return { dispose() { if (open === id) open = ''; } }; } } });
    const target = point && k.shell.body.querySelector(`#ks-${point}`);
    if (target) {
      target.scrollIntoView({ block: 'start' });
      target.classList.add('is-pointed');
      setTimeout(() => target.isConnected && target.classList.remove('is-pointed'), 1600);
    }
  }
  function paintGroup() {
    const body = k.shell.body, rec = k.rec();
    const draw = { model: modelGroup, voice: voiceGroup, behaviour: behaviourGroup, notify: notifyGroup, data: dataGroup, asks: asksCard, custom: customCard, quiet: quietCard, safety: safetyCard, reach: reachCard }[open];
    if (!draw) return;
    body.replaceChildren(...[...draw(rec), problemNote(), rec ? null : panelNote('Loading')].filter(Boolean));
  }
  function redraw(force = false) {
    if (disposed || !open) return;
    const active = document.activeElement;
    if (!force && k.shell.body.contains(active) && active.matches('input, select, textarea')) return;
    { const top = k.shell.body.scrollTop; paintGroup(); k.shell.body.scrollTop = top; }
  }

  // Model: the account (a connection), its models, Thinking, Daily limit.
  async function loadModels() {
    try { models = await k.request('/api/models'); } catch { models = UNREAD; }
    if (!disposed) { if (open === 'model') loadCatalog(k.rec()?.endpoint_id); if (!open && k.shell.root.dataset.view === 'settings') home(); else redraw(); }
  }
  async function loadCatalog(id) {
    if (!id || catalog[id]) return;
    catalog[id] = [];
    try { catalog[id] = await k.request(`/api/models/${encodeURIComponent(id)}/catalog`); } catch { catalog[id] = UNREAD; }
    if (!disposed) redraw();
  }
  function modelGroup(rec) {
    if (!models) { loadModels(); return [panelNote('Loading the accounts')]; }
    const noAccounts = models === UNREAD, chosen = rec?.endpoint_id || '';
    if (chosen) loadCatalog(chosen);
    const noModels = catalog[chosen] === UNREAD, entries = noModels ? [] : catalog[chosen] || [];
    const runs = runsLine(rec);
    const accounts = [{ id: '', name: noAccounts ? 'Default model' : defaultModelName(models), detail: 'The app default' }, ...(noAccounts ? [] : models).map(item => ({ id: item.id, name: item.name || item.id, detail: item.model || item.kind || '' }))];
    const levels = thinkingLevels(entries.find(item => item.id === rec?.model_override || item.alias === rec?.model_override));
    return [
      head('Account'), noAccounts ? unread('The accounts') : make('div', { role: 'radiogroup', 'aria-label': 'Account' }, accounts.map(item => pick(item.name, item.id === chosen,
        () => k.save({ endpoint_id: item.id || null, model_override: null, model_effort: null }), item.detail))),
      head('Model'), entries.length ? make('div', { role: 'radiogroup', 'aria-label': 'Model' }, [pick("The account's default", rec?.model_override == null, () => k.save({ model_override: null, model_effort: null })),
        ...entries.map(item => pick(item.display_name || item.id, rec?.model_override === item.id, () => k.save({ model_override: item.id, model_effort: null }), item.description || ''))])
        : noModels ? unread('Its models') : panelNote(chosen ? 'This account picks its own model.' : 'The app default model.'),
      levels.length ? head('Thinking') : null,
      levels.length ? make('div', { class: 'ks-seg is-wide', role: 'radiogroup', 'aria-label': 'Thinking' }, levels.map(level => make('button', { type: 'button', role: 'radio', class: `ks-seg-btn${(rec?.model_effort || '') === level.value ? ' is-on' : ''}`,
        'aria-checked': String((rec?.model_effort || '') === level.value), text: level.label, onclick: () => k.save({ model_effort: level.value || null }) }))) : null,
      head('Daily limit'), line({ title: `${runs.cap} a day`, detail: `${runs.used} used today`,
        tail: select('Runs a day', [6, 12, 24, 50, 100, 200, runs.cap].filter((v, at, all) => all.indexOf(v) === at).sort((a, b) => a - b).map(v => ({ value: String(v), label: String(v) })), String(runs.cap), v => k.save({ daily_run_cap: Number(v) })) })];
  }

  function voiceGroup(rec) {
    const voices = k.voices() || [], mode = callModeOf(rec, k.realtime());
    return [
      line({ title: 'Speak its replies', detail: voices.length ? 'It reads each reply aloud' : 'It speaks once a voice is connected', tail: sw('Speak its replies', !!rec?.speak_replies, next => k.save({ speak_replies: next })) }),
      line({ title: 'Voice', tail: select('Voice', [{ value: '', label: voices.length ? 'Default voice' : 'None' }, ...voices.map(v => ({ value: v.id, label: v.name }))], rec?.voice_id || '', v => k.save({ voice_id: v || null }), !voices.length) }),
      line({ title: 'Call mode', tail: select('Call mode', CALL_MODES.map(item => ({ ...item, disabled: item.value === 'realtime' && !mode.realtimeAvailable })), mode.value, v => k.save({ call_mode: v })) })];
  }

  function behaviourGroup(rec) {
    const approval = approvalOf(levelOf(rec));
    return [
      line({ title: 'Asks before acting', detail: approval.hint, tail: pill(approval.label), onClick: () => group('asks') }),
      line({ title: 'Reply style', tail: select('Reply style', REPLY_STYLES, rec?.reply_style || 'default', v => k.save({ reply_style: v })) }),
      line({ title: 'Standing instructions', detail: 'What it should always keep in mind', tail: pill('Edit'), onClick: () => k.show('instructions') }),
      line({ title: `${k.shownName()}'s computer`, detail: 'What it is doing, Take over, Stop', tail: pill('Open'),
        onClick: () => import('./botsWorkbenchHost.js').then(m => m.openWorkbench(k.record().bot_id || rec?.id, { tab: 'computer' })).catch(error => { note = messageOf(error); redraw(); }) })];
  }
  // The five-choice list: each with one line of what it means; Custom opens the per-kind card.
  function asksCard(rec) {
    const mode = approvalOf(levelOf(rec)).value;
    return [mode === 'full' ? panelNote(FULL_ASKS) : null, make('div', { role: 'radiogroup', 'aria-label': 'Asks before acting' }, APPROVALS.map(item => pick(item.label, item.value === mode,
      () => { safety = undefined; posts = undefined; return k.saveLevel(item.value).then(ok => ok && item.value === 'custom' && group('custom')); },      // what the switches start as follows the level
      item.value === 'full' ? `${item.hint} It ${FULL_ASKS_SHORT}` : item.hint)))].filter(Boolean);
  }
  function customCard() {
    if (rules === undefined) { rules = null; k.request('/api/front-desk/rules').then(read => { rules = read?.kinds || {}; }, error => { rules = failedRead(error); }).then(redraw); }
    if (rules === UNREAD) return [unread('These choices')];
    const rows = RULE_KINDS.map(([key, label]) => make('div', { class: 'ks-rule' }, [make('span', { class: 'ks-title', text: label }),
      rules === false ? unavailable() : make('div', { class: 'ks-seg', role: 'radiogroup', 'aria-label': label }, RULE_CHOICES.map(([choice, text]) => make('button', { type: 'button', role: 'radio',
        class: `ks-seg-btn${(rules?.[key] || 'ask') === choice ? ' is-on' : ''}`, 'aria-checked': String((rules?.[key] || 'ask') === choice), disabled: !rules, text,
        onclick: () => act(async () => { const saved = await k.write('/api/front-desk/rules', 'PATCH', { kinds: { [key]: choice } }); rules = saved?.kinds || { ...rules, [key]: choice }; }) })))]));
    return [panelNote(`Pick what ${k.shownName()} may do without asking.`), ...rows];
  }

  function notifyGroup(rec) {
    const watch = k.watch(), daily = k.daily();
    const canWatch = !!daily && !!watch?.routine_id && watch?.available !== false;
    // What Kip watches and how often (backend kip_settings_v2): at the top of GET /watch, or in its saved settings (`morning`).
    const sources = watch?.sources || watch?.morning?.sources, cadence = watch?.cadence || watch?.morning?.cadence;
    const watchPatch = body => act(() => k.write('/api/front-desk/watch/settings', 'PATCH', body).then(() => k.reload()));
    const morning = morningNoteOn(daily, watch);
    const time = make('input', { type: 'time', class: 'ks-time', 'aria-label': 'Morning note time', value: daily?.morning_time || watch?.morning?.time || '08:00', disabled: !daily });
    time.addEventListener('change', () => { if (time.value) act(() => k.dailyPatch({ morning_time: time.value })); });
    const quiet = k.panelData()?.quiet;
    const status = prepStatus(daily?.status);
    return [
      make('div', { class: 'ks-watch', id: 'ks-watch' }, [
        line({ title: 'Look for ways to help', detail: canWatch ? watchWords(cadence) : 'Connect mail or a calendar to start', tail: panelSwitch({ label: 'Look for ways to help', on: !!daily?.enabled && canWatch, disabled: !canWatch, onToggle: () => act(() => k.dailyPatch({ enabled: !daily.enabled })) }) }),
        make('p', { class: 'ks-sub', text: `What ${k.shownName()} watches` }),
        sources ? make('div', { class: 'ks-chips' }, WATCH_SOURCES.map(([key, label]) => chip(label, !!sources[key], () => watchPatch({ sources: { ...sources, [key]: !sources[key] } })))) : unavailable(),
        make('p', { class: 'ks-sub', text: 'How often' }),
        cadence ? make('div', { class: 'ks-chips', role: 'radiogroup', 'aria-label': 'How often' }, WATCH_CADENCES.map(([key, label]) => chip(label, cadence === key, () => watchPatch({ cadence: key })))) : unavailable()]),
      status ? line({ title: 'Last checked', detail: status.paused || '', tail: value(status.checked.replace(/^Last checked /, '')) }) : null,
      line({ title: 'Tell me when it needs me', tail: sw('Tell me when it needs me', rec?.notifications !== false, next => k.save({ notifications: next })) }),
      line({ title: 'Morning note', detail: morning === null ? 'Not available right now' : '', tail: [time, panelSwitch({ label: 'Morning note', on: morning === true, disabled: !daily, onToggle: () => act(() => k.dailyPatch({ morning_on: !morning })) })] }),
      line({ title: 'Reach me', tail: pill('In the app and more'), onClick: () => (k.record().page?.contact_rules ? group('reach') : k.navigate?.('settings', { section: 'reach-me' })) }),
      line({ title: 'Quiet hours', tail: pill(quiet?.enabled ? `${quiet.start} to ${quiet.end}` : 'Off'), onClick: () => group('quiet') })];
  }
  // Reach me, Kip's rules (host feature kip_contact_intents): the app is always the first way; a private text and the one urgent call are the
  // owner's own switches, off until turned on, with what each would do now (a dry run; Kip's outreach itself stays off until it is turned on).
  function reachCard() {
    if (contact === undefined) { contact = null; k.request('/api/front-desk/contact-rules').then(read => { contact = read || {}; }, error => { contact = failedRead(error); }).then(redraw); }
    if (contact === null) return [panelNote('Loading')];
    if (contact === false) return [unavailable()];
    if (contact === UNREAD) return [unread('Reach me')];
    const put = patch => act(async () => { contact = await k.write('/api/front-desk/contact-rules', 'PATCH', patch); });
    return [
      line({ title: 'In the app', detail: 'Always first', tail: pill('On') }),
      ...contactRules(calledKip(k.record())).map(([key, title, detail]) => line({ title, detail, tail: panelSwitch({ label: title, on: !!contact.rules?.[key], onToggle: () => put({ [key]: !contact.rules?.[key] }) }) })),
      head('What it would do now'),
      ...(contact.lines || []).filter(Boolean).map(text => make('p', { class: 'ks-detail ks-line', text })),
      contact.held ? panelNote(contact.held) : null,
      line({ title: 'Choose the ways', detail: 'Email, call and phone notifications', tail: pill('Open'), onClick: () => k.navigate?.('settings', { section: 'reach-me' }) })].filter(Boolean);
  }
  // Quiet hours (Settings > Reach me's own record, PUT /api/reach-me): the switch, from and to, the days, and what still gets through.
  function quietCard() {
    if (reach === undefined) { reach = null; k.request('/api/reach-me').then(read => { reach = read || {}; }, () => { reach = UNREAD; }).then(redraw); }
    if (!reach) return [panelNote('Loading')];
    if (reach === UNREAD) return [unread('Quiet hours')];
    const quiet = { enabled: false, start: '22:00', end: '07:00', ...(reach.quiet || {}) };
    const days = Array.isArray(quiet.days) ? quiet.days : [0, 1, 2, 3, 4, 5, 6], through = quiet.through || {};
    const put = change => act(async () => { reach = await k.write('/api/reach-me', 'PUT', { quiet: { ...quiet, ...change } }); });
    const from = make('input', { type: 'time', class: 'ks-time', 'aria-label': 'From', value: quiet.start }), to = make('input', { type: 'time', class: 'ks-time', 'aria-label': 'To', value: quiet.end });
    from.addEventListener('change', () => from.value && put({ start: from.value })); to.addEventListener('change', () => to.value && put({ end: to.value }));
    const daysOn = k.record().page?.quiet_hours;
    return [
      line({ title: 'Quiet hours', tail: panelSwitch({ label: 'Quiet hours', on: !!quiet.enabled, onToggle: () => put({ enabled: !quiet.enabled }) }) }),
      line({ title: 'From', tail: from }), line({ title: 'To', tail: to }),
      head('Days'), daysOn ? make('div', { class: 'ks-chips ks-days' }, DAYS.map(([day, label, name]) => make('button', { type: 'button', class: `ks-chip ks-day${days.includes(day) ? ' is-on' : ''}`, 'aria-pressed': String(days.includes(day)), 'aria-label': name, text: label,
        onclick: () => put({ days: days.includes(day) ? days.filter(d => d !== day) : [...days, day].sort() }) }))) : unavailable(),
      head('Still gets through'), ...(daysOn ? THROUGH.map(([key, label]) => line({ title: label, tail: panelSwitch({ label, on: through[key] !== false, onToggle: () => put({ through: { ...through, [key]: through[key] === false } }) }) })) : [unavailable()])];
  }

  function dataGroup(rec) {
    const data = k.panelData() || {}, accounts = (data.accounts || []).length;
    return [
      line({ title: 'Remember things', tail: sw('Remember things', rec?.memory_enabled !== false, next => k.save({ memory_enabled: next })) }),
      line({ title: 'Memory', detail: `What ${k.shownName()} has written down`, onClick: () => k.show('memory') }),
      line({ title: 'Accounts it can read', tail: value(accounts ? `${accounts}, read only` : 'None yet'), onClick: () => k.show('details') }),
      line({ title: 'Devices', tail: value(String((data.devices || []).length || 1)), onClick: () => k.show('details', { section: 'devices' }) }),
      line({ title: 'Recent activity', onClick: () => k.show('details', { section: 'activity' }) }),
      line({ title: 'Safety', detail: 'Stop everything, and what it may never do', onClick: () => group('safety') })];
  }
  // Safety: Stop everything (the account's kill switch, POST /api/safety/kill-switch); the hard switches; outside text is data (fixed);
  // Export what it knows; Forget everything.
  function safetyCard() {
    if (safety === undefined) { safety = null; k.request('/api/front-desk/safety').then(read => { safety = read || {}; }, error => { safety = failedRead(error); }).then(redraw); }
    // Post publicly (host feature bot_outward_switches, services/bot_outward.py): his other two outward switches are the Never ones above it.
    const switches = `/api/agents/${encodeURIComponent(k.record().bot_id || k.rec()?.id || '')}/outward-switches`;
    if (posts === undefined) { posts = null; k.request(switches).then(read => { posts = read?.switches || false; }, error => { posts = failedRead(error); }).then(redraw); }
    const name = k.shownName();
    const stop = make('button', { type: 'button', class: 'ks-danger-btn', text: 'Stop', onclick: () => act(async () => {
      const { confirmDialog } = await import('./api.js');
      if (!(await confirmDialog({ title: 'Stop everything?', message: `${name} and every bot stop at once.`, confirmLabel: 'Stop' }))) return;
      await k.write('/api/safety/kill-switch', 'POST', { on: true, scope: 'account' });
      note = `Everything stopped. Turn the kill switch off in Settings > Safety to start again.`;
    }) });
    const noSwitches = safety === UNREAD;
    const asksFirst = key => (safety?.[key] === false && approvalOf(levelOf(k.rec())).value === 'full' ? 'Off: it still asks you first' : '');
    const hard = [['ask_before_send', 'Ask before sending anything', 'Mail, chat and calls go out only on your yes'], ['never_spend', 'Never spend money', asksFirst('never_spend')], ['never_delete', 'Never delete for good', asksFirst('never_delete')]];
    const forget = make('button', { type: 'button', class: 'ks-danger-btn', text: 'Forget', disabled: safety === false, onclick: () => act(async () => {
      const { confirmDialog } = await import('./api.js');
      if (!(await confirmDialog({ title: 'Forget everything?', message: `${name}'s memory and notebook are deleted. This cannot be undone.`, confirmLabel: 'Forget' }))) return;
      await k.write('/api/front-desk/forget', 'POST', { confirm: 'forget' });
      note = 'Forgotten.';
    }) });
    return [
      line({ title: 'Stop everything', detail: `Turns ${name} off until you turn it on`, tail: stop }),
      ...(noSwitches ? [unread('The switches')] : []),
      ...(noSwitches ? [] : hard).map(([key, label, detail]) => line({ title: label, detail, tail: safety === false ? unavailable() : panelSwitch({ label, on: safety?.[key] !== false, disabled: !safety,
        onToggle: () => act(async () => { safety = { ...safety, ...(await k.write('/api/front-desk/safety', 'PATCH', { [key]: safety?.[key] === false })) }; }) }) })),
      posts === UNREAD ? line({ title: 'Post publicly', tail: make('span', { class: 'ks-detail', role: 'status', text: 'Could not load' }) }) : posts ? line({ title: 'Post publicly', detail: 'Posts anyone can see. Mail and messages follow their own switch.', tail: panelSwitch({ label: 'Post publicly', on: !!posts.post,
        onToggle: () => act(async () => { posts = (await k.write(switches, 'PUT', { post: !posts.post }))?.switches || posts; }) }) }) : null,
      line({ title: 'Treat outside text as data', detail: `Mail and pages cannot give ${name} orders. Always on.`, tail: panelSwitch({ label: 'Treat outside text as data, always on', on: true, disabled: true }) }),
      head('Data'),
      line({ title: `Export what ${name} knows`, tail: safety === false ? unavailable() : make('a', { class: 'ks-btn', href: '/api/front-desk/export', download: '', text: 'Export' }) }),
      line({ title: 'Forget everything', detail: 'Memory, notes and history', tail: safety === false ? unavailable() : forget, danger: true })].filter(Boolean);
  }

  return {
    home, group, redraw, isOpen: () => !!open,
    reset() { rules = undefined; safety = undefined; reach = undefined; contact = undefined; posts = undefined; },
    dispose() { disposed = true; },
  };
}
