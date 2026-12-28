// U1 owns only these three routes. Agent/thread behavior stays in the core lane.
const coreFactory = require('./bots-core-backend.cjs');
const clone = value => JSON.parse(JSON.stringify(value));

// Shared wire schema for U4's card fixture and render tests. Text is plain data.
const str = { type: 'string' };
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const arr = (items, maxItems) => ({ type: 'array', items, ...(maxItems ? { maxItems } : {}) });
const action = obj({ kind: { enum: ['open_url', 'open_thread', 'dismiss', 'draft', 'start'] }, label: str, arg: str });
const CARD_DATA_SCHEMA = {
  brief: obj({ date_label: str, greeting: str, sections: arr(obj({ id: { enum: ['needs', 'day', 'mail', 'routines', 'ideas'] },
    label: str, rows: arr(obj({ id: str, text: str, note: str, actions: arr(action) }, ['id', 'text']), 6), more: { type: 'number' } }, ['id', 'label', 'rows']), 5), morning_line: str }, ['date_label', 'greeting', 'sections']),
  prep: obj({ title: str, when_label: str, location: str, lines: arr(str, 60), join_url: str }, ['title', 'when_label', 'lines']),
  reminder: obj({ title: str, when_label: str, location: str, lines: arr(str, 60), join_url: str }, ['title', 'when_label', 'lines']),
  task_link: obj({ task_id: str }),
  suggestion: obj({ suggestion_id: str, title: str, detail: str, source_label: str }),
  route: obj({ bot_id: str, bot_name: str, card_id: str }),
  forge: obj({ project_id: str, project_name: str, task: str }),
  make: obj({ task_id: str, kind: str }),
  chips: obj({ options: { ...arr(str, 4), minItems: 1 } }),
  checkin: obj({ at: { type: 'number' }, summary: str }),
  welcome: obj({ title: str, text: str, lines: arr(str, 3) }, ['title']),
  reach: obj({ title: str, connected: obj({ mail: { type: 'boolean' }, calendar: { type: 'boolean' }, forge_projects: { type: 'number' } }) }),
  watching: obj({ routine_id: str, title: str, lines: arr(str, 4) }, ['routine_id']),
  proactive: obj({ title: str, note_kind: { enum: ['morning', 'nudge', 'held'] }, date: str, items: { ...arr(obj({ id: str, kind: str, what: str, why: str, source: obj({ kind: str, title: str }), due_at: { type: ['number', 'null'] }, status: { enum: ['open', 'started', 'snoozed', 'dismissed'] }, task_id: { type: ['string', 'null'] }, actions: arr(obj({ id: str, label: str })) }), 3), minItems: 1 } }),
  onboarding: obj({ step: { enum: ['greeting', 'name', 'look', 'access', 'closing'] }, title: str, text: str, current_name: str, answer: str, outcome: str, skipped: { type: 'boolean' } }, ['step']),
};

// Python's store tests consume this exact JSON too. Keep it valid JSON.
const CARD_SAMPLES = JSON.parse(String.raw`{
  "brief": {"date_label":"Today","greeting":"Hi","sections":[{"id":"needs","label":"Needs you","rows":[{"id":"r","text":"Read mail","note":"One reply","actions":[{"kind":"draft","label":"Draft","arg":"r"}]}],"more":0}]},
  "prep": {"title":"Meet","when_label":"Today","lines":["Read notes"],"join_url":"https://meet.example"},
  "reminder": {"title":"Meet","when_label":"Soon","lines":[]},
  "task_link": {"task_id":"t"},
  "suggestion": {"suggestion_id":"s","title":"Read","detail":"Notes","source_label":"Mail"},
  "route": {"bot_id":"b","bot_name":"Writer","card_id":"c"},
  "forge": {"project_id":"p","project_name":"Project","task":"Fix"},
  "make": {"task_id":"t","kind":"slides"},
  "chips": {"options":["Yes","Later"]},
  "checkin": {"at":1,"summary":"One idea"},
  "welcome": {"title":"Hi","lines":["Ask","Plan","Make"]},
  "reach": {"title":"What I can reach","connected":{"mail":false,"calendar":true,"forge_projects":2}},
  "watching": {"routine_id":"w1","title":"I'm keeping an eye on your day","lines":["Every 15 minutes I check your mail and calendar."]},
  "onboarding": {"step":"name","title":"Want to give me a name?","text":"Type a name, or keep Kip.","current_name":"Kip"},
  "proactive": {"title":"Your morning note","note_kind":"morning","date":"2026-12-04","items":[{"id":"i1","kind":"reply_mail","what":"Prepare a reply","why":"The sender asked you a direct question.","source":{"kind":"mail","title":"Can you review this?"},"due_at":null,"status":"open","task_id":null,"actions":[{"id":"do-it","label":"Do it"},{"id":"not-now","label":"Not now"},{"id":"dont-suggest","label":"Don't suggest this"}]}]}
}`);

module.exports = context => {
  const { state } = context;
  const core = coreFactory(context);
  const clock = () => typeof context.now === 'number' ? context.now : Date.now() / 1000;
  const lane = () => state.botsFdBot ||= {};
  // Kip's page, reminders and Inbox follow what a new Kairos has on (demo/fixtures.js hostOn); a check's own lane().page still wins.
  const on = name => state.hostOn?.(name) === true;
  const settingsV2 = () => lane().settingsV2 || (on('kip_settings_v2') ? lane().settingsV2 = { rules: { kinds: { read_files: 'auto', edit_files: 'ask', run_commands: 'ask',
    browse_web: 'auto', use_computer: 'ask', send_messages: 'ask', spend_money: 'never', delete_forever: 'never' } },
    safety: { ask_before_send: false, never_spend: false, never_delete: false, outside_text_is_data: true } } : null);
  const listOf = (name, key) => lane()[key] || (on(name) ? lane()[key] = [] : null);
  const connected = () => ({ mail: false, calendar: false, forge_projects: 0, ...(lane().connected || {}) });
  const bot = () => core.store().agents.find(a => a.id === lane().bot_id && a.builtin === 'front_desk');
  const called = () => (lane().named === true && bot()?.name) || 'Kip';   // front_desk.called()
  const main = () => core.store().threads.find(t => t.agent_id === bot()?.id && t.thread.main)?.id || '';
  const view = () => ({ bot_id: bot()?.id || null, main_thread_id: main(), connected: connected(), needs_input_count: 0 });
  // Kip's identity (Kip companion update K1): the ink round look every Kip starts with, unnamed until the person names it.
  const INK = { version: 4, character: 'ajar', shape: 'round', color: 'ink', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' };
  const companion = () => {
    const a = bot(); if (!a) return null;
    const named = lane().named === true;
    return { bot_id: a.id, main_thread_id: main(), name: a.name, named, display_name: named ? a.name : 'Your Kip', subtitle: named ? 'Your Kip' : '',
      look: clone(a.avatar), avatar: clone(a.avatar), picture: a.avatar_image ? { ...clone(a.avatar_image), url: `/api/agents/${a.id}/avatar-image/${a.avatar_image.asset_id}` } : null, status: lane().status || 'idle', needs_count: lane().needs || 0, unread: lane().unread || 0,
      last_check_at: lane().last_check_at ?? null, onboarding: obView(),
      page: { designed: on('kip_page'), notices: on('kip_notices'), reminders: on('kip_reminders'), quiet_hours: on('kip_quiet_hours'), prep_status: on('kip_prep_status'), contact_rules: on('kip_contact_intents'), ...(lane().page || {}) }, full_access: lane().full_access !== false };
  };
  // Kip's scripted first run (K6, services/front_desk_onboarding.py), the same machine in small: start, name, look, access, done.
  const ob = () => (lane().ob ||= { step: lane().named === true ? 'name' : 'start', done_at: null, mode: lane().named === true ? 'existing' : 'new', answered: {} });
  const OB_QUESTIONS = ['name', 'look', 'access'];
  const obMissing = () => OB_QUESTIONS.filter(k => !['named', 'chosen', 'kept'].includes(ob().answered[k]));
  const obView = () => ({ ...clone(ob()), missing: obMissing() });
  const obNext = step => ({ start: 'name', name: 'look', look: 'access', access: 'done' })[step];
  const obAdvance = to => { const o = ob(); while (OB_QUESTIONS.includes(to) && ['named', 'chosen', 'kept'].includes(o.answered[to])) to = obNext(to); o.step = to; o.done_at = to === 'done' ? clock() : null; };
  const obAnswer = (step, outcome) => { const o = ob(); o.answered[step] = outcome; if (o.step === step) obAdvance(obNext(step)); };
  const obCleanName = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  // What Kip's Details panel reads (Kip K4, routes/front_desk_watch_routes.py /panel): the account's own accounts, quiet hours, devices, activity.
  // K7: the accounts Kip may look at (GET /api/front-desk/access, POST .../{provider}/start, PATCH .../{provider}/{id}); none connected until the sheet adds one.
  const ACCESS_KEYS = ['mail', 'calendar', 'files', 'contacts'];
  const access = () => (lane().access ||= { google: { configured: true, accounts: [] }, microsoft: { configured: true, accounts: [] } });
  const accessRow = (provider, row) => ({ provider, ...clone(row), error: null, unavailable: {} });
  const accessStatus = () => { const a = access(); return { providers: {
    google: { configured: a.google.configured, accounts: a.google.accounts.map(r => accessRow('google', r)), ...(a.google.configured ? {} : { message: 'Google needs a one-time setup first.', setup: 'Settings > Connectors' }) },
    microsoft: { configured: a.microsoft.configured, accounts: a.microsoft.accounts.map(r => accessRow('microsoft', r)), blocked: [] } },
    default_reads: ['mail', 'calendar', 'files'], local_accounts: [] }; };
  const panel = () => ({ active_at: lane().last_check_at ?? null, accounts: [...access().google.accounts.map(r => accessRow('google', r)), ...access().microsoft.accounts.map(r => accessRow('microsoft', r))],
    setup: { google: access().google.configured, microsoft: access().microsoft.configured },
    quiet: { enabled: false, start: '22:00', end: '07:00' }, devices: [{ id: 'this-computer', kind: 'computer', name: 'This computer', current: true, access: false }],
    activity: [], ...(lane().panel || {}) });
  const daily = () => { const watch = state.botsFdWork?.watch || {}, d = lane().daily ||= { model_endpoint_id: null };
    return { enabled: watch.enabled !== false, morning_on: watch.morning?.on !== false, morning_time: watch.morning?.time || '08:00', zone: 'UTC', model_endpoint_id: d.model_endpoint_id,
      model: null, models: [{ id: 'local-fast', name: 'Local fast model', kind: 'local', model: 'fast' }, { id: 'api-small', name: 'API small model', kind: 'api', model: 'small' }],
      cost_line: 'Recent note turns averaged $0.0012 per priced turn.', ...(lane().prepStatus ? { status: clone(lane().prepStatus) } : {}) }; };
  const contactRules = () => { const r = (lane().contactRules ||= { sms: false, urgent_call: false }); return { rules: clone(r), live: false, held: null, first_way: r.sms ? 'sms' : 'app', sms_ready: true, phone_ready: true,
    lines: [`A note goes ${r.sms ? 'by a private text' : 'in the app'} first.`, r.sms ? 'A text says only that something is ready; the details open in Kairos after you sign in.' : `Texts are off: ${called()} reaches you in the app.`, r.urgent_call ? `If an urgent text is not read in 5 minutes and more than 5 minutes remain, ${called()} calls once. A missed call is never followed by another way.` : `The urgent call is off: ${called()} never calls.`, `${called()}'s outreach is off: this is what would happen. Nothing is sent.`] }; };
  return {
    read(route, query = {}) {
      if (!state.botsLive) return undefined;
      if (route === '/api/front-desk/state') return clone(view());
      if (route === '/api/front-desk/companion') return bot() ? clone(companion()) : { _status: 404, detail: 'Front desk not found' };
      if (route === '/api/front-desk/onboarding') return bot() ? obView() : { _status: 404, detail: 'Front desk not found' };
      if (route === '/api/front-desk/look-options') {
        const p = state.botsIdentity?.provider, limit = p?.daily_limit ?? 50;
        return { picture: { available: !!p, limit_reached: !!p && !!limit && (p.used_today || 0) >= limit, daily_limit: p ? limit : 0 } };
      }
      if (route === '/api/front-desk/panel') return bot() ? clone(panel()) : { _status: 404, detail: 'Front desk not found' };
      // K9: the daily loop's settings (GET/PATCH /api/front-desk/daily), read from the watch lane the panel already uses, plus the model choices.
      if (route === '/api/front-desk/access') return bot() ? accessStatus() : { _status: 404, detail: 'Front desk not found' };
      if (route === '/api/front-desk/daily') return bot() ? daily() : { _status: 404, detail: 'Front desk not found' };
      // Today's sections and Kip's reminders (kip_reminders), only when a check seeds them (lane().today, lane().reminders): front_desk_brief.py, kip_reminders.py.
      if (route === '/api/front-desk/today' && lane().today) return clone(lane().today);
      if (route === '/api/front-desk/reminders' && listOf('kip_reminders', 'reminders')) return { reminders: clone(lane().reminders.filter(r => r.status !== 'done')) };
      // Decision cards (kip_contact_intents), only when a check seeds them (lane().decisions).
      if (route === '/api/front-desk/decisions') return lane().decisions ? { items: clone(lane().decisions), names: clone(lane().decisionNames || {}) } : { _status: 404, detail: 'Not available on this Kairos.' };
      // What Kip prepared (kip_private_prep), only when a check seeds it (lane().prepared): the list without its words, one whole.
      if (route.startsWith('/api/front-desk/prepared')) {
        const rows = lane().prepared, id = decodeURIComponent(route.split('/')[4] || ''), row = rows?.find(r => r.id === id);
        if (!rows || (id && !row)) return { _status: 404, detail: id ? `${called()} no longer has this. It was put away, or its source was turned off.` : 'Not available on this Kairos.' };
        return id ? { item: clone(row), dry_run: clone(lane().dryRun || null) } : { items: rows.map(({ draft, lines, summary, ...rest }) => clone(rest)) };
      }
      // Under More (kipMore.js): Make and the Inbox, only when a check seeds them (lane().make, lane().notices): front_desk_make.py, kip_notices.py.
      // Kip's Settings parts the backend adds behind kip_settings_v2 (rules, safety switches): services/kip_settings.py's defaults for Kip at Full.
      if (['/api/front-desk/rules', '/api/front-desk/safety'].includes(route)) return settingsV2() ? clone(settingsV2()[route.split('/').pop()] || {}) : { _status: 404, detail: 'Not Found' };
      if (route === '/api/front-desk/watch' && settingsV2() && state.botsFdWork?.watch) {
        const watch = state.botsFdWork.watch;
        return clone({ sources: { mail: true, calendar: true, files: true, ...(watch.morning?.sources || {}) }, cadence: watch.morning?.cadence || 'live', ...watch });
      }
      if (route === '/api/front-desk/contact-rules') return lane().contactRules || on('kip_contact_intents') ? contactRules() : { _status: 404, detail: 'Not Found' };
      if (route === '/api/front-desk/make' && lane().make) return clone(lane().make);
      if (route === '/api/front-desk/notices' && listOf('kip_notices', 'notices')) {
        const filter = query?.filter || 'all', kinds = { all: null, needs: ['needs'], reminders: ['reminder'], ideas: ['idea'] }[filter];
        return { filter, notices: clone(lane().notices.filter(n => !kinds || kinds.includes(n.kind))), counts: {}, unread: lane().notices.filter(n => n.unread).length, new_from: null };
      }
      if (route === '/api/front-desk/roster') return core.store().agents.filter(a => !a.hidden).map(a => ({
        id: a.id, name: a.name, role: a.role || '', blurb: a.blurb || '', status: a.status || 'idle' }));
      return undefined;
    },
    mutate(route, method, body = {}) {
      const acted = state.botsLive && lane().decisions && route.match(/^\/api\/front-desk\/decisions\/([^/]+)$/);
      if (acted && method === 'POST') {
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        const row = lane().decisions.find(d => d.id === decodeURIComponent(acted[1]));
        if (!row) return { ok: false, reason: 'unknown' };
        if (row.reply) return row.reply === 'error' ? { _status: 500, detail: 'The text could not be sent.' } : clone(row.reply);
        row.state = body.approve ? 'approved' : 'declined';
        return { ok: true, state: row.state };
      }
      if (state.botsLive && lane().notices && method === 'POST' && route === '/api/front-desk/notices/read') {
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        for (const row of lane().notices) if (!body.keys || body.keys.includes(row.key)) row.unread = false;
        return { ok: true };
      }
      const put = state.botsLive && lane().prepared && method === 'POST' && route.match(/^\/api\/front-desk\/prepared\/([^/]+)\/done$/);
      if (put) { (lane().writes ||= []).push({ route, method, body: clone(body) }); lane().prepared = lane().prepared.filter(r => r.id !== decodeURIComponent(put[1])); return { ok: true }; }
      if (state.botsLive && listOf('kip_reminders', 'reminders') && route.startsWith('/api/front-desk/reminders')) {
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        if (route === '/api/front-desk/reminders' && method === 'POST') {
          if (!body?.title || !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(body.when || '') || Object.keys(body).some(k => !['title', 'when', 'repeat'].includes(k))) return { _status: 422, detail: 'Use the declared fields' };
          const row = { id: 'rem_' + (lane().reminders.length + 1), title: body.title, due_at: clock() + 3600, repeat: body.repeat || 'none', when_label: body.when.slice(11) + ' · today', status: 'open' };
          lane().reminders.push(row); return clone(row);
        }
        const done = route.match(/^\/api\/front-desk\/reminders\/([^/]+)\/done$/);
        if (done && method === 'POST') { const row = lane().reminders.find(r => r.id === decodeURIComponent(done[1])); if (!row) return { _status: 404, detail: 'Reminder not found' }; row.status = 'done'; return clone(row); }
      }
      if (state.botsLive && route === '/api/front-desk/companion' && method === 'POST') {
        if (!bot()) return { _status: 404, detail: 'Front desk not found' };
        const allowed = ['name', 'look', 'full_access'];
        if (!body || Object.keys(body).some(k => !allowed.includes(k))) return { _status: 422, detail: 'Use the declared fields' };
        // Kip's full access (services/front_desk.save_full_access): the owner's own switch, on or off.
        if (body.full_access !== undefined) { if (typeof body.full_access !== 'boolean') return { _status: 422, detail: 'full_access is on or off' }; lane().full_access = body.full_access; }
        if (body.name !== undefined) {
          const name = String(body.name).replace(/[\u0000-\u001f\u007f]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
          if (!name || name.length > 40) return { _status: 400, detail: name ? 'Names are limited to 40 characters' : 'Enter a name' };
          bot().name = name; lane().named = true;
          if (ob().answered.name !== 'named') obAnswer('name', 'named');
        }
        if (body.look !== undefined) { bot().avatar = { ...INK, ...clone(body.look), version: 4, character: 'ajar' }; if (ob().answered.look !== 'chosen') obAnswer('look', 'chosen'); }
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        return clone(companion());
      }
      if (state.botsLive && route === '/api/front-desk/onboarding' && method === 'POST') {
        if (!bot()) return { _status: 404, detail: 'Front desk not found' };
        const o = ob(), action = body.action;
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        if (!['begin', 'name', 'keep', 'skip', 'skip_all', 'resume', 'done'].includes(action) || Object.keys(body).some(k => !['action', 'name'].includes(k))) return { _status: 422, detail: 'Use the declared fields' };
        if (action === 'begin') { if (o.step === 'start') obAdvance('name'); }
        else if (action === 'name') {
          if (o.step !== 'name') return { _status: 400, detail: 'The name question is not open' };
          const name = obCleanName(body.name);
          if (!name || name.length > 40) return { _status: 400, detail: name ? 'Names are limited to 40 characters' : 'Enter a name' };
          bot().name = name; lane().named = true; obAnswer('name', 'named');
        } else if (action === 'keep') {
          if (!['name', 'look'].includes(o.step)) return { _status: 400, detail: 'There is nothing to keep here' };
          if (o.step === 'name') lane().named = true;
          obAnswer(o.step, 'kept');
        } else if (action === 'done') {
          if (o.step !== 'access') return { _status: 400, detail: 'The access question is not open' };
          obAnswer('access', 'chosen');
        } else if (action === 'skip') {
          if (!OB_QUESTIONS.includes(o.step)) return { _status: 400, detail: 'There is nothing to skip here' };
          obAnswer(o.step, 'skipped');
        } else if (action === 'skip_all') { for (const k of OB_QUESTIONS) o.answered[k] ||= 'skipped'; obAdvance('done'); }
        else if (action === 'resume') { const first = obMissing()[0]; if (first) { delete o.answered[first]; o.step = first; o.done_at = null; } }
        return obView();
      }
      const start = route.match(/^\/api\/front-desk\/access\/(google|microsoft)\/start$/), set = route.match(/^\/api\/front-desk\/access\/(google|microsoft)\/([^/]+)$/);
      if (state.botsLive && start && method === 'POST') {
        const side = access()[start[1]], reads = Array.isArray(body.reads) ? body.reads.filter(k => ACCESS_KEYS.includes(k)) : [];
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        if (!side.configured) return { _status: 409, detail: 'Google needs a one-time setup first.' };
        if (!reads.length) return { _status: 422, detail: 'Choose at least one' };
        const address = start[1] === 'google' ? `person${side.accounts.length + 1}@example.com` : `ada${side.accounts.length + 1}@school.example`;
        side.accounts.push({ id: start[1][0] + (side.accounts.length + 1), address, read: Object.fromEntries(ACCESS_KEYS.map(k => [k, reads.includes(k)])), switches: Object.fromEntries(ACCESS_KEYS.map(k => [k, reads.includes(k)])) });
        return { url: 'about:blank' };
      }
      if (state.botsLive && set && method === 'PATCH') {
        const row = access()[set[1]].accounts.find(a => a.id === set[2]);
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        if (!row) return { _status: 404, detail: 'Item not found' };
        Object.assign(row.switches, Object.fromEntries(Object.entries(body).filter(([k, v]) => k in row.switches && typeof v === 'boolean')));
        return accessRow(set[1], row);
      }
      // K9: Do it / Not now / Don't suggest this on a proactive note's item (POST /api/front-desk/daily/notes/{key}/items/{id}/{action}); the answer is the whole card.
      const noteAct = route.match(/^\/api\/front-desk\/daily\/notes\/([^/]+)\/items\/([^/]+)\/(do-it|not-now|dont-suggest)$/);
      if (state.botsLive && noteAct && method === 'POST') {
        const card = lane().proactive, item = card?.items?.find(i => i.id === decodeURIComponent(noteAct[2]));
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        if (!item) return { _status: 404, detail: 'Item not found' };
        item.status = { 'do-it': 'started', 'not-now': 'snoozed', 'dont-suggest': 'dismissed' }[noteAct[3]]; item.actions = [];
        return { card: clone(card) };
      }
      if (state.botsLive && route === '/api/front-desk/contact-rules' && method === 'PATCH' && lane().contactRules) {
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        Object.assign(lane().contactRules, Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === 'boolean')));
        return contactRules();
      }
      // The daily loop's switch, the morning note and the model (PATCH /api/front-desk/daily); every write is logged for the checks.
      if (state.botsLive && route === '/api/front-desk/daily' && method === 'PATCH') {
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        const watch = state.botsFdWork?.watch;
        if (watch) {
          if (body.enabled !== undefined) Object.assign(watch, { enabled: !!body.enabled, state: body.enabled ? 'working' : 'paused', revision: watch.revision + 1 });
          watch.morning = { ...(watch.morning || { on: true, time: '08:00' }), ...(body.morning_on !== undefined ? { on: !!body.morning_on } : {}), ...(body.morning_time ? { time: body.morning_time } : {}) };
        }
        if ('model_endpoint_id' in body) (lane().daily ||= {}).model_endpoint_id = body.model_endpoint_id;
        return daily();
      }
      if (state.botsLive && ['/api/front-desk/rules', '/api/front-desk/safety'].includes(route) && method === 'PATCH' && settingsV2()) {
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        const saved = settingsV2()[route.split('/').pop()];
        Object.assign(body.kinds ? saved.kinds : saved, body.kinds || body);
        return clone(saved);
      }
      // The panel's morning-note switch and time (PATCH /api/front-desk/watch/settings); every write is logged for the checks.
      if (state.botsLive && route === '/api/front-desk/watch/settings' && method === 'PATCH') {
        const log = lane().writes ||= [];
        log.push({ route, method, body: clone(body) });
        const watch = state.botsFdWork?.watch;
        if (watch) watch.morning = { ...(watch.morning || { on: true, time: '08:00' }), ...(body.morning_on !== undefined ? { on: !!body.morning_on } : {}), ...(body.morning_time ? { time: body.morning_time } : {}),
          ...(body.cadence ? { cadence: body.cadence } : {}), ...(body.sources ? { sources: { ...(watch.morning?.sources || {}), ...body.sources } } : {}) };
        return clone(watch?.morning || {});
      }
      // The panel's "Look for ways to help" switch pauses or resumes the watch routine (PATCH /api/bot-routines/{id}).
      const watch = state.botsFdWork?.watch;
      if (state.botsLive && watch?.routine_id && route === `/api/bot-routines/${watch.routine_id}` && method === 'PATCH') {
        if (body.expected_revision !== watch.revision) return { _status: 409, detail: 'This routine changed. Try again.' };
        (lane().writes ||= []).push({ route, method, body: clone(body) });
        Object.assign(watch, { enabled: !!body.enabled, state: body.enabled ? 'working' : 'paused', revision: watch.revision + 1 });
        return { id: watch.routine_id, enabled: watch.enabled, revision: watch.revision };
      }
      if (!state.botsLive || route !== '/api/front-desk/ensure' || method !== 'POST') return undefined;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)
        return { _status: 422, detail: 'Use the declared fields' };
      if (!bot()) {
        const names = core.store().agents.map(a => a.name.toLowerCase());
        let name = names.includes('kip') ? 'Kip, front desk' : 'Kip';
        for (let i = 2; names.includes(name.toLowerCase()); i++) name = `Kip, front desk ${i}`;
        const made = core.mutate('/api/agents', 'POST', { name, role: 'Front desk', soul: 'Help with quick answers, tasks and routing.', daily_run_cap: 100 });
        if (made?._status) return made;
        const record = core.store().agents.find(a => a.id === made.id);
        Object.assign(record, { builtin: 'front_desk', order: -1, reply_style: 'conversational', avatar: clone(INK) });
        Object.assign(lane(), { seeded_at: lane().seeded_at || clock(), bot_id: record.id });
      }
      if (!main()) {
        const thread = core.mutate(`/api/agents/${bot().id}/threads`, 'POST', { title: bot().name });
        lane().main_thread_id = thread.id;
      }
      return clone({ agent: bot(), bot_id: bot().id, main_thread_id: main() });
    },
  };
};
module.exports.CARD_DATA_SCHEMA = CARD_DATA_SCHEMA;
module.exports.CARD_SAMPLES = CARD_SAMPLES;
