const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// A deliberately small DOM: data may become text, never interpreted markup.
class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.hidden = false; this.disabled = false; this.parent = null; this._text = ''; this.props = {}; }
  get dataset() { return new Proxy({}, { get: (_, k) => this.attrs['data-' + k.replace(/[A-Z]/g, x => '-' + x.toLowerCase())], set: (_, k, v) => { this.attrs['data-' + k.replace(/[A-Z]/g, x => '-' + x.toLowerCase())] = String(v); return true; }, deleteProperty: (_, k) => { delete this.attrs['data-' + k]; return true; } }); }
  get style() { return { setProperty: (k, v) => { this.props[k] = v; }, removeProperty: k => delete this.props[k] }; }
  get classList() { return { add: c => this.attrs.class = `${this.attrs.class || ''} ${c}` }; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set innerHTML(_) { throw new Error('Untrusted HTML reached the DOM'); }
  append(...nodes) { for (const n of nodes.filter(Boolean)) { this.children.push(n); n.parent = this; } }
  replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
  all() { return this.children.flatMap(n => [n, ...n.all()]); }
  querySelectorAll(selector) { return this.all().filter(n => selector === 'button' ? n.tagName === 'button' : selector.startsWith('.') ? (n.attrs.class || '').split(' ').includes(selector.slice(1)) : n.tagName === selector); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
  removeEventListener(k, fn) { this.listeners[k] = (this.listeners[k] || []).filter(f => f !== fn); }
  click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({ target: this }); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
  closest() { return null; }
  getBoundingClientRect() { return { width: 300 }; }
}
global.document = { createElement: tag => new Element(tag), querySelectorAll: () => [], head: new Element('head'), dispatchEvent() {} };
global.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
const tick = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  const { renderFrontDeskCard: render } = await import(pathToFileURL(path.join(__dirname, '../static/js/botsFrontDeskCards.js')));
  const calls = [], nav = [], cards = [];
  let fail = false, pending, watchState = { routine_id: 'w1', enabled: true, revision: '3' };
  const api = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null, method: options.method || 'GET' });
    if (fail) throw new Error('Try again later');
    if (pending) await pending;
    if (url === '/api/front-desk/watch') return { ...watchState };
    if (url === '/api/front-desk/work') return { groups: { ready_for_review: [{ id: 't1', title: 'Report ready' }] } };
    if (url === '/api/forge/sessions') return { id: 'forge1' };
    if (url.endsWith('/state')) return { active_leaf_id: 'leaf', branch_revision: 3 };
    return { thread_id: 'task-thread' };
  };
  const make = (kind, data = {}, extra = {}, context = {}) => { const node = render({ id: kind, type: 'fd_card', fd_kind: kind, fd_data: data, ...extra }, { api, navigate: x => nav.push(x), agent: { id: 'kip', name: 'Kip' }, sessionId: 'main', ...context }); if (node) cards.push(node); return node; };
  const find = (node, label) => node.querySelectorAll('button').find(b => b.textContent === label);
  assert.equal(render({ type: 'fd_card', fd_kind: 'unknown' }), null);
  assert.equal(render({ type: 'message', fd_kind: 'brief' }), null);
  const poison = '<img src=x onerror=alert(1)>';
  const brief = make('brief', { greeting: poison, sections: [{ id: 'day', label: 'Your day', rows: [{ id: 'e', text: poison, actions: [{ kind: 'open_url', label: 'Unsafe', arg: 'javascript:alert(1)' }, { kind: 'open_url', label: 'Join', arg: 'https://example.com' }] }] }, { id: 'needs', label: 'Needs you', rows: [{ id: 'mail/one', text: poison, actions: [{ kind: 'dismiss', label: 'Dismiss' }, { kind: 'draft', label: 'Draft' }] }] }] });
  assert.ok(brief.textContent.includes(poison)); assert.equal(brief.querySelectorAll('img').length, 0);
  assert.deepEqual(brief.querySelectorAll('section').map(s => s.dataset.section), ['needs', 'day']);
  assert.equal(brief.querySelectorAll('a').length, 1); assert.equal(brief.querySelector('a').getAttribute('rel'), 'noopener noreferrer');
  find(brief, 'Draft').click(); await tick(); assert.equal(calls.at(-1).url, '/api/front-desk/brief/rows/mail%2Fone/draft');
  const dismiss = make('brief', { sections: [{ id: 'needs', rows: [{ id: 'm', text: 'Mail', actions: [{ kind: 'dismiss', label: 'Dismiss' }] }] }] });
  find(dismiss, 'Dismiss').click(); await tick(); assert.equal(dismiss.querySelectorAll('.fd-brief-row').length, 0);
  for (const kind of ['prep', 'reminder']) {
    const node = make(kind, { title: poison, lines: [poison], join_url: 'https://user:pw@example.com' });
    assert.equal(node.querySelectorAll('a').length, 0); assert.ok(node.textContent.includes(poison));
  }
  const suggestion = make('suggestion', { suggestion_id: 's1', title: poison, detail: 'A detail', source_label: 'Mail' });
  let release; pending = new Promise(resolve => { release = resolve; });
  const before = calls.length; find(suggestion, 'Start').click(); find(suggestion, 'Start').click(); find(suggestion, 'Hide').click();
  assert.equal(calls.length, before + 1); release(); pending = null; await tick(); assert.equal(suggestion.dataset.status, 'started');
  const hidden = make('suggestion', { suggestion_id: 's2' }); find(hidden, 'Hide').click(); await tick(); assert.equal(hidden.dataset.status, 'hidden');
  const failure = make('suggestion', { suggestion_id: 's3' }); fail = true; find(failure, 'Start').click(); await tick();
  assert.equal(failure.dataset.status, 'open'); assert.equal(find(failure, 'Start').disabled, false); assert.equal(failure.querySelector('.fd-card-error').hidden, false);
  fail = false; find(failure, 'Start').click(); await tick(); assert.equal(failure.dataset.status, 'started');
  const task = make('task_link', { task_id: 't1' }); await tick(); assert.ok(task.textContent.includes('Ready for review')); assert.ok(task.textContent.includes('Report ready'));
  find(task, 'Report ready').click(); await tick(); assert.equal(nav.at(-1).sessionId, 'task-thread');
  make('make', { task_id: 't1', kind: 'slides' });
  const route = make('route', { bot_id: 'other', bot_name: 'Sam', card_id: 'c' }); find(route, 'Passed to Sam').click(); await tick(); assert.equal(nav.at(-1).agentId, 'other');
  const forge = make('forge', { project_id: 'p1', task: 'Fix it', project_name: poison }); find(forge, 'Start').click(); await tick();
  assert.deepEqual(calls.find(c => c.url === '/api/forge/sessions').body, { project_id: 'p1', task: 'Fix it' }); assert.equal(nav.at(-1).tab, 'forge');
  const oldChips = make('chips', { options: ['No'] }); assert.equal(find(oldChips, 'No').disabled, true);
  const chips = make('chips', { options: ['Do this'] }, {}, { isLatestTurn: true }); find(chips, 'Do this').click(); await tick();
  const sent = calls.find(c => c.url === '/api/bot-chat/main/send'); assert.equal(sent.body.text, 'Do this'); assert.equal(sent.body.pressed, true, 'the server is told that it is a press'); assert.ok(!('expected_revision' in sent.body), 'the send route forbids it (routes/bot_chat_routes.py SendBody)');
  const count = calls.length; find(chips, 'Do this').click(); await tick(); assert.equal(calls.length, count);
  assert.equal(make('checkin', { at: 0, summary: 'Checked for you' }).querySelectorAll('button').length, 0);
  for (const kind of ['welcome', 'reach']) assert.ok(make(kind).textContent.length > 0);
  assert.ok(!make('welcome').attrs.class.includes('fd-build'), 'history never animates');
  const held = make('forge', { task: 'Work' }, {}, { streaming: true, history: false }); assert.equal(held.hidden, true); held.release(); assert.equal(held.hidden, false);
  // The watch's one-time card (2026-11-05): plain text, Pause flips the routine, settings open Kip's Routines.
  const watching = make('watching', { routine_id: 'w1', title: poison, lines: ['Every 15 minutes I check your mail and calendar.', poison] });
  assert.ok(watching.textContent.includes(poison)); assert.equal(watching.querySelectorAll('img').length, 0);
  find(watching, 'Pause').click(); await tick(); await tick();
  const paused = calls.find(c => c.url === '/api/bot-routines/w1');
  assert.deepEqual([paused.method, paused.body], ['PATCH', { enabled: false, expected_revision: '3' }]);
  assert.ok(find(watching, 'Resume'), 'the button flips to Resume'); assert.ok(watching.textContent.includes('Paused.'));
  assert.ok(find(watching, 'Watch settings'));
  watchState = { ...watchState, enabled: false };
  const later = make('watching', { routine_id: 'w1' }); await tick(); await tick();
  assert.ok(find(later, 'Resume'), 'a paused watch shows Resume when the card is drawn again');
  // Kip's scripted setup cards (K6): buttons ask the server to move on, the name rule is checked before anything is sent, no markup is read.
  const setup = (step, data = {}, extra = {}) => make('onboarding', { step, ...data }, { fd_status: 'open', ...extra });
  const obSent = () => calls.filter(c => c.url === '/api/front-desk/onboarding').map(c => [c.method, c.body]);
  const obBefore = obSent().length;
  const hi = setup('greeting', { title: poison, text: poison });
  assert.ok(hi.textContent.includes(poison)); assert.equal(hi.querySelectorAll('img').length, 0);
  find(hi, "Let's go").click(); await tick(); await tick();
  assert.deepEqual(obSent().slice(obBefore), [['POST', { action: 'begin' }]]);
  assert.ok(hi.textContent.includes("Let's go") && !find(hi, 'Skip setup'), 'the card shows its answer');
  const skipAll = setup('greeting', { text: 'Hi' }); find(skipAll, 'Skip setup').click(); await tick(); await tick();
  assert.deepEqual(obSent().at(-1), ['POST', { action: 'skip_all' }]);
  const ask = setup('name', { text: 'Name me?', current_name: 'Kip' });
  const nameField = ask.querySelector('.fd-input'), n0 = obSent().length;
  assert.ok(nameField && find(ask, 'Keep Kip') && find(ask, 'Skip') && find(ask, 'Save name'));
  for (const bad of ['', '   ', 'x'.repeat(41)]) { nameField.value = bad; find(ask, 'Save name').click(); await tick(); await tick(); }
  assert.equal(obSent().length, n0, 'a bad name is never sent');
  assert.ok(/Enter a name|limited to 40/.test(ask.textContent), 'and says why');
  nameField.value = '  Pip\n'; find(ask, 'Save name').click(); await tick(); await tick();
  assert.deepEqual(obSent().at(-1), ['POST', { action: 'name', name: 'Pip' }]);
  assert.ok(ask.textContent.includes('Named: Pip'));
  const keep = setup('name', { text: 'x', current_name: 'Kip' }); find(keep, 'Keep Kip').click(); await tick(); await tick();
  assert.deepEqual(obSent().at(-1), ['POST', { action: 'keep' }]);
  const pick = setup('look', { text: 'Pick a look' }); const n1 = obSent().length;
  let opened = 0; const realDispatch = document.dispatchEvent; document.dispatchEvent = event => { if (event.type === 'kairos:kip-open-look') opened += 1; };
  find(pick, 'Choose a look').click(); await tick(); document.dispatchEvent = realDispatch;
  assert.equal(opened, 1, 'Choose a look opens the picker'); assert.equal(obSent().length, n1, 'and sends nothing: a save answers the card');
  find(pick, 'Skip').click(); await tick(); await tick();
  assert.deepEqual(obSent().at(-1), ['POST', { action: 'skip' }]);
  const doneCard = setup('name', { text: 'x', answer: 'Named: Pip' }, { fd_status: 'done' });
  assert.equal(doneCard.querySelectorAll('button').length, 0); assert.ok(doneCard.textContent.includes('Named: Pip'));
  assert.equal(setup('closing', { text: 'All set.' }).querySelectorAll('button').length, 0);
  fail = true; const broken = setup('look', { text: 'x' }); find(broken, 'Skip').click(); await tick(); await tick(); fail = false;
  assert.ok(find(broken, 'Skip'), 'a failed answer leaves the buttons');
  // The access step (K7): the card only offers the sheet and a skip; nothing is asked or granted by drawing it.
  const access = setup('access', { title: 'Let Kip look, not touch', text: poison });
  assert.ok(access.textContent.includes(poison)); assert.equal(access.querySelectorAll('img').length, 0);
  assert.deepEqual(access.querySelectorAll('button').map(b => b.textContent), ['Choose what I can see', 'Skip']);
  const n2 = obSent().length; find(access, 'Skip').click(); await tick(); await tick();
  assert.deepEqual(obSent().slice(n2), [['POST', { action: 'skip' }]]); assert.ok(access.textContent.includes('Skipped'));
  assert.equal(setup('access', { text: 'x', answer: 'Connected' }, { fd_status: 'done' }).querySelectorAll('button').length, 0);
  // Kip's morning note and nudges (K9): up to three suggestions as plain text, three buttons, and the answer replaces the card.
  const item = (id, extra = {}) => ({ id, kind: 'reply_mail', what: `Prepare a reply ${id}`, why: 'The sender asked you a direct question.', source: { kind: 'mail', title: poison }, due_at: null, status: 'open', task_id: null,
    actions: [{ id: 'do-it', label: 'Do it' }, { id: 'not-now', label: 'Not now' }, { id: 'dont-suggest', label: "Don't suggest this" }], ...extra });
  const noteData = { title: poison, note_kind: 'morning', date: '2026-12-04', items: [item('a'), item('b'), item('c'), item('d')] };
  const note = make('proactive', noteData, { fd_key: 'note one/2' });
  assert.ok(note.textContent.includes(poison) && note.querySelectorAll('img').length === 0, 'every word is plain text');
  assert.equal(note.querySelectorAll('.fd-proactive-item').length, 3, 'at most three suggestions');
  assert.ok(note.textContent.includes('Why I raised it: The sender asked you a direct question.') && note.textContent.includes('Mail: '), 'what, why and where from');
  assert.deepEqual(note.querySelectorAll('.fd-proactive-item')[0].querySelectorAll('button').map(b => b.textContent), ['Do it', 'Not now', "Don't suggest this"]);
  const answerWith = (status, rest = {}) => { noteData.items = noteData.items.map(entry => entry.id === 'a' ? item('a', { status, actions: [], ...rest }) : entry); return { card: noteData, task_id: status === 'started' ? 't9' : null }; };
  const proactiveApi = () => calls.filter(c => c.url.startsWith('/api/front-desk/daily/notes/'));
  const n3 = proactiveApi().length;
  const realApi = api; let reply = null;
  const forNote = make('proactive', noteData, { fd_key: 'note one/2' }, { api: async (url, options = {}) => { calls.push({ url, body: options.body ? JSON.parse(options.body) : null, method: options.method || 'GET' }); return url.startsWith('/api/front-desk/daily/notes/') ? reply : realApi(url, options); } });
  reply = answerWith('started', { task_id: 't9' });
  find(forNote, 'Do it').click(); await tick(); await tick();
  assert.deepEqual(proactiveApi().slice(n3).map(c => [c.url, c.method]), [['/api/front-desk/daily/notes/note%20one%2F2/items/a/do-it', 'POST']], 'the opaque key and ids are encoded, nothing else is sent');
  assert.ok(forNote.querySelectorAll('.fd-proactive-item')[0].textContent.includes('Started.') && forNote.querySelectorAll('.fd-proactive-item')[0].querySelectorAll('button').length === 0, 'a started item shows a quiet line, not buttons');
  assert.equal(forNote.querySelectorAll('.fd-proactive-item')[1].querySelectorAll('button').length, 3, 'the others keep their buttons');
  reply = answerWith('snoozed'); find(forNote, 'Not now').click(); await tick(); await tick();
  assert.ok(forNote.textContent.includes('Not now. I will leave it for today.'));
  const gone = make('proactive', { ...noteData, items: [item('z', { status: 'dismissed', actions: [] })] }, { fd_key: 'k' });
  assert.ok(gone.textContent.includes('I will not suggest this again.') && gone.querySelectorAll('button').length === 0);
  const nudge = make('proactive', { ...noteData, note_kind: 'nudge', items: [item('n')] }, { fd_key: 'k2' }); assert.ok(nudge.textContent.includes('A heads-up'));
  fail = true; const bad = make('proactive', { ...noteData, items: [item('q')] }, { fd_key: 'k3' }); find(bad, 'Do it').click(); await tick(); await tick(); fail = false;
  assert.equal(bad.querySelector('.fd-card-error').hidden, false, 'a failed answer says so'); assert.equal(find(bad, 'Do it').disabled, false, 'and leaves the buttons');
  for (const node of cards) node.dispose();
  console.log('PASS: every card kind, safe text and links, live task status, actions, failures, duplicate taps, chips and held cards');
})().catch(e => { console.error(e); process.exitCode = 1; });
