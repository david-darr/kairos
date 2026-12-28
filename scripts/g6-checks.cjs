// Part 2 g6 (A12 Tasks, A13 Tool Store/Cookbook) renderer checks. Runs alone with
// --g6-only (not in the default ui-smoke run). Uses the mocked backend.
//
// Proves: the Schedule form's validation and the exact request it sends, that
// an unsent draft survives a poll refresh and a desktop/phone resize, the phone
// routine sheet's controls (moved, not copied) really save, and first-load
// request counts for Tasks, Tool Store and Cookbook (duplicates are waste).
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, navigate, capture, reads, writes, demoState }) => {
  const problems = [];
  const expect = (ok, message) => { if (!ok) problems.push(message); };
  const counts = (from) => reads.slice(from).reduce((all, r) => { all[r.path] = (all[r.path] || 0) + 1; return all; }, {});
  const loadReport = async (tab, settle) => {
    win.setContentSize(1440, 900); await delay(300);
    await navigate('home'); await delay(600);
    const start = reads.length;
    await navigate(tab);
    await waitFor(settle); await delay(1500);
    const seen = counts(start);
    console.log(`REQUESTS first load of ${tab}: ${reads.length - start} GETs ${JSON.stringify(seen)}`);
    for (const [path, n] of Object.entries(seen)) expect(n <= 1 || path === '/api/system/status', `EFFICIENCY ${tab} first load read ${path} ${n} times`);
    return seen;
  };
  const setValue = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const pick = (index, value) => js(`(() => { const w = document.querySelectorAll('.tasks-workspace > details.disclosure-panel .form-grid .custom-select')[${index}]; w.value = ${JSON.stringify(value)}; w.dispatchEvent(new Event('change')); return true; })()`);
  const form = '.tasks-workspace > details.disclosure-panel';
  const taskPosts = (from) => writes.slice(from).filter(w => w.method === 'POST' && w.path === '/api/tasks');

  // ---- Tasks: first load ------------------------------------------------------------
  await loadReport('tasks', "!!document.querySelector('#tasks-list .card') && document.querySelectorAll('.board-card').length > 0");

  // ---- Tasks: form validation and the request it sends --------------------------------
  win.setContentSize(1440, 900); await delay(300);
  await js(`document.querySelector('${form}').open = true`);
  let mark = writes.length;
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`); await delay(300);
  assert.equal(taskPosts(mark).length, 0, 'Schedule with an empty form sends nothing');
  await setValue(`${form} input[placeholder="e.g. Morning summary"]`, 'Nightly digest');
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`); await delay(300);
  assert.equal(taskPosts(mark).length, 0, 'a name without a prompt sends nothing');
  await setValue(`${form} input[placeholder="e.g. Summarize my open notes"]`, 'Summarize today');
  await pick(0, 'interval');
  await setValue(`${form} input[type=number]`, '0');
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`); await delay(300);
  assert.equal(taskPosts(mark).length, 0, 'an interval of 0 minutes sends nothing');
  expect(await js("document.querySelectorAll('#toast-host .toast').length > 0 || !!document.querySelector('.field-error, [aria-invalid=true]')"),
    'A refused Schedule (empty, 0 minutes) says nothing: no toast and no field message; the button just does nothing');
  await js(`document.querySelector('${form}').scrollIntoView({ block: 'start' })`); await capture('g6-tasks-refused');
  await setValue(`${form} input[type=number]`, '15');
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`);
  await delay(700);
  let [post] = taskPosts(mark);
  assert.ok(post, 'a valid interval task is sent');
  assert.deepEqual(JSON.parse(post.body), { name: 'Nightly digest', prompt: 'Summarize today', schedule_kind: 'interval',
    deliver_to_channel: null, endpoint_id: null, interval_seconds: 900 });
  assert.equal(post.status, 200);
  assert.equal(await js(`document.querySelector('${form} input[placeholder="e.g. Morning summary"]').value`), '', 'the form clears after a save');

  mark = writes.length;
  await setValue(`${form} input[placeholder="e.g. Morning summary"]`, 'Morning brief');
  await setValue(`${form} input[placeholder="e.g. Summarize my open notes"]`, 'Brief me');
  await pick(0, 'daily');
  await setValue(`${form} input[type=time]`, '06:30');
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`); await delay(600);
  [post] = taskPosts(mark);
  assert.deepEqual(JSON.parse(post.body), { name: 'Morning brief', prompt: 'Brief me', schedule_kind: 'daily', deliver_to_channel: null,
    endpoint_id: null, run_time: '06:30' }, 'a daily task sends its wall-clock time, not an interval');
  mark = writes.length;
  await setValue(`${form} input[placeholder="e.g. Morning summary"]`, 'One shot');
  await setValue(`${form} input[placeholder="e.g. Summarize my open notes"]`, 'Once');
  await pick(0, 'once');
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`); await delay(300);
  assert.equal(taskPosts(mark).length, 0, 'a one-time task with no time sends nothing');
  await setValue(`${form} input[type=datetime-local]`, '2031-01-02T03:04');
  await js(`document.querySelector('${form} .form-grid > button.btn').click()`); await delay(600);
  [post] = taskPosts(mark);
  assert.equal(JSON.parse(post.body).run_at, new Date('2031-01-02T03:04').toISOString(), 'a one-time task sends its time as an ISO instant');

  // ---- Tasks: an unsent draft survives a poll refresh and breakpoint changes ------------
  await setValue(`${form} input[placeholder="e.g. Morning summary"]`, 'Draft name');
  await setValue(`${form} input[placeholder="e.g. Summarize my open notes"]`, 'Draft prompt text');
  await pick(0, 'daily'); await setValue(`${form} input[type=time]`, '07:45');
  const draft = () => js(`JSON.stringify([document.querySelector('${form}').open, document.querySelector('${form} input[placeholder="e.g. Morning summary"]').value,
    document.querySelector('${form} input[placeholder="e.g. Summarize my open notes"]').value, document.querySelectorAll('.tasks-workspace > details.disclosure-panel .form-grid .custom-select')[0].value,
    document.querySelector('${form} input[type=time]').value])`);
  const before = await draft();
  const pollStart = reads.length;
  await delay(5800);  // the running routine makes the list poll every 5 s
  const poll = counts(pollStart);
  console.log(`REQUESTS one 5 s poll while a routine runs: ${JSON.stringify(poll)}`);
  expect((poll['/api/tasks'] || 0) >= 1, 'the list did not poll while a routine was running');
  const perPoll = Object.values(poll).reduce((a, b) => a + b, 0);
  expect(perPoll <= 6, `EFFICIENCY a 5 s poll while one routine runs sends ${perPoll} GETs (${JSON.stringify(poll)}): the whole list is re-read, plus one runs request per task with history`);
  assert.equal(await draft(), before, 'an unsent draft survives the list polling');
  for (const [w, h] of [[390, 844], [1440, 900], [900, 700], [1440, 900]]) {
    win.setContentSize(w, h); await delay(450);
    assert.equal(await draft(), before, `the unsent draft survives a resize to ${w}px`);
  }
  await navigate('home'); await delay(400); await navigate('tasks'); await waitFor("!!document.querySelector('#tasks-list .card')");
  const afterLeaving = JSON.parse(await draft());
  expect(afterLeaving[1] === 'Draft name', `an unsent Schedule draft is lost when you leave Tasks and come back (name field now ${JSON.stringify(afterLeaving[1])})`);

  // ---- Tasks, phone: the routine sheet moves the real controls and they save --------------
  win.setContentSize(390, 844); await delay(500);
  await waitFor("!!document.querySelector('.task-routine-row')");
  const rowText = await js("document.querySelector('.task-routine-row .task-routine-name').textContent");
  mark = writes.length;
  await js("document.querySelector('.task-routine-row').click()");
  await waitFor("!!document.querySelector('dialog.ms-sheet[open] .task-row-details')");
  let last = '', n = 0;
  for (let i = 0; i < 40 && n < 3; i++) { const r = await js("JSON.stringify(document.querySelector('dialog.ms-sheet[open]').getBoundingClientRect())"); n = r === last ? n + 1 : 0; last = r; await delay(100); }
  const sheetControls = await js("[...document.querySelectorAll('dialog.ms-sheet[open] .task-row-details button, dialog.ms-sheet[open] .task-row-details .custom-select')].map(n => (n.textContent || '').trim()).filter(Boolean)");
  assert.ok(sheetControls.some(t => /Turn off|Turn on/.test(t)) && sheetControls.some(t => /Run now|Stop/.test(t)), `the sheet holds the routine's controls: ${JSON.stringify(sheetControls)}`);
  const small = await js(`[...document.querySelectorAll('dialog.ms-sheet[open] .task-row-details button, dialog.ms-sheet[open] .task-row-details .custom-select-btn')].filter(b => b.getClientRects().length).filter(b => b.getBoundingClientRect().height < 40).map(b => (b.textContent || b.getAttribute('aria-label') || '').trim())`);
  expect(small.length === 0, `phone sheet controls under 40px high: ${JSON.stringify(small)}`);
  await js("[...document.querySelectorAll('dialog.ms-sheet[open] .task-row-details button')].find(b => /Turn off|Turn on/.test(b.textContent)).click()");
  for (let i = 0; i < 40 && !writes.slice(mark).some(w => w.method === 'PATCH' && w.status); i++) await delay(50);
  const patch = writes.slice(mark).find(w => w.method === 'PATCH');
  assert.ok(patch && /\/api\/tasks\/[^/]+$/.test(patch.path) && typeof JSON.parse(patch.body).enabled === 'boolean' && patch.status === 200, "the sheet's Turn off/on sends enabled to the task");
  await delay(500);
  const open = await js("!!document.querySelector('dialog.ms-sheet[open]')");
  if (open) await js("document.querySelector('dialog.ms-sheet[open] .ms-sheet-header button').click()");
  await delay(500);
  assert.equal(await js("!!document.querySelector('dialog.ms-sheet[open]')"), false, 'the sheet closes');
  assert.ok(await js("[...document.querySelectorAll('#tasks-list .task-row-details')].every(n => n.closest('.card'))"), 'every control block is back in its routine card after the sheet closes');
  assert.ok(rowText.length > 0);
  // Phone overflow and 44px targets on the Tasks page itself.
  const wide = await js("document.documentElement.scrollWidth - document.documentElement.clientWidth");
  expect(wide <= 1, `Tasks on a phone scrolls sideways by ${wide}px`);
  await capture('g6-tasks-phone');
  win.setContentSize(1440, 900); await delay(400);

  // ---- Tasks: what runs without a pick is named, and a task waits for your OK before it runs on an API key ----------
  const claudeFirst = await js(`document.querySelector('${form} .form-grid').textContent`);
  assert.match(claudeFirst, /Claude \(default\)/, 'the form names the connection that runs without a pick');
  await js(`(() => { const real = window.__g6fetch = window.fetch; window.fetch = async (input, init) => {
    const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
    if (path === '/api/models' || path === '/api/models/choices') return new Response(JSON.stringify([{ id: 'k1', name: 'Work key', model: 'A model', kind: 'api', default: true }]), { headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/tasks/g1/allow-key') await real('/api/tasks/g1', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, access_paused: false, access_check: { ok: true, problems: [], passed: [] } }) });
    return real(input, init);
  }; })()`);
  const wait = { enabled: false, access_paused: true, access_check: { ok: false, passed: [], problems: [{ what: 'Work key', why: 'An API key costs money each time', fix: 'Allow it, or pick another model.', fix_kind: 'key', target: 'k1' }] } };
  await js(`fetch('/api/tasks/g1', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(wait))} }).then(() => true)`);
  await navigate('home'); await delay(400); await navigate('tasks');
  const asks = '[data-task="g1"] .field-access-card';
  await waitFor(`!!document.querySelector('${asks}')`); await delay(400);
  const words = await js(`document.querySelector('${asks}').textContent`);
  // Nobody turned it off: it stands among the tasks that are on, says what it waits for and names no next time.
  const place = await js(`(() => { const list = document.querySelector('#tasks-list'), card = list.querySelector('[data-task="g1"]'), off = list.querySelector('[data-disabled-tasks]');
    return { off: !!off && !!(off.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING), line: card.querySelector('.card-row .meta').textContent,
      row: card.querySelector('.task-routine-next').textContent, said: card.querySelector('.task-routine-row').getAttribute('aria-label'), toggle: [...card.querySelectorAll('.btn')].map(b => b.textContent).find(t => /^Turn /.test(t)) }; })()`);
  assert.equal(place.off, false, 'a task that waits for your OK is not under "Turned off"');
  assert.match(place.line, /Paused · needs your OK$/); assert.doesNotMatch(place.line, /next/);
  assert.equal(place.row, 'Paused · needs your OK', 'the phone list says so too'); assert.match(place.said, /Paused · needs your OK/);
  assert.equal(place.toggle, 'Turn off', 'it can be called off');
  const cut = () => js(`[...document.querySelectorAll('.task-model')].filter(n => n.getClientRects().length).flatMap(n => { const l = n.querySelector('.custom-select-label'), b = n.querySelector('button').getBoundingClientRect(), r = l.getBoundingClientRect();
    return l.scrollWidth > l.clientWidth + 1 || l.scrollHeight > l.clientHeight + 1 || r.bottom > b.bottom + 1 || r.right > b.right + 1 ? [l.textContent] : []; })`);
  const looks = async name => { for (const [look, mode] of [['parchment', 'default'], ['night', 'night']]) {
    await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: '${mode}' }); return true; })`); await delay(350); await capture(`${name}-${look}`); } };
  assert.match(words, /waits for your OK/); assert.match(words, /Work key is an API key: each run costs money/);
  assert.match(await js(`document.querySelector('${form} .form-grid').textContent`), /Work key \(default, API key: costs money each time\)/);
  const sideways = () => js("document.documentElement.scrollWidth - document.documentElement.clientWidth");
  for (const [name, w, h] of [['desktop', 1440, 900], ['narrow', 900, 700]]) {
    win.setContentSize(w, h); await delay(500);
    const over = await sideways(); expect(over <= 1, `Tasks with a waiting task scrolls sideways by ${over}px at ${w}`);
    await js(`document.querySelector('${asks}').scrollIntoView({ block: 'center' })`); await delay(200); assert.deepEqual(await cut(), [], `the model is named whole at ${w}`); await looks(`g6-tasks-key-${name}`);
    await js(`document.querySelector('${form}').open = true; document.querySelector('${form}').scrollIntoView({ block: 'start' })`); await delay(200); assert.deepEqual(await cut(), [], `and in the form at ${w}`); await looks(`g6-tasks-key-form-${name}`);
  }
  win.setContentSize(390, 844); await delay(600);
  const over = await sideways(); expect(over <= 1, `Tasks with a waiting task scrolls sideways by ${over}px on a phone`);
  await js("document.querySelector('[data-task=\"g1\"]').scrollIntoView({ block: 'center' })"); await delay(200); await looks('g6-tasks-key-phone');
  await js(`[...document.querySelectorAll('.task-routine-row')].find(n => n.textContent.includes('New postings')).click()`);
  await waitFor("!!document.querySelector('dialog.ms-sheet[open] .field-access-card')"); await delay(700);
  assert.deepEqual(await cut(), [], 'the model is named whole in the phone sheet'); await looks('g6-tasks-key-phone-sheet');
  await js("document.querySelector('dialog.ms-sheet[open] .ms-sheet-header button').click()"); await delay(500);
  win.setContentSize(1440, 900); await delay(500);
  mark = writes.length;
  await js(`document.querySelector('${asks} .field-access-fix').click()`);
  await waitFor(`!document.querySelector('${asks}')`);
  assert.ok(writes.slice(mark).some(w => w.method === 'POST' && w.path === '/api/tasks/g1/allow-key'), 'Allow asks the server to allow the key');
  // ---- Tasks: a built-in task that waits says so in the library too, with the same way out ----------------------------
  const send = (path, body) => js(`window.__g6fetch(${JSON.stringify(path)}, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(() => true)`);
  const again = async () => { await navigate('home'); await delay(400); await navigate('tasks'); await waitFor("!!document.querySelector('#tasks-list [data-task=\"t1\"]') && document.querySelectorAll('.automation-library .automation-card').length > 1"); await delay(300); };
  const library = name => js(`(() => { const card = [...document.querySelectorAll('.automation-library .automation-card')].find(c => c.querySelector('.title').textContent === ${JSON.stringify(name)});
    return { line: card.querySelectorAll('.meta')[1].textContent, buttons: [...card.querySelectorAll('button.btn')].map(b => b.textContent) }; })()`);
  const press = (name, text) => js(`[...[...document.querySelectorAll('.automation-library .automation-card')].find(c => c.querySelector('.title').textContent === ${JSON.stringify(name)}).querySelectorAll('button.btn')].find(b => b.textContent === ${JSON.stringify(text)}).click()`);
  const toasted = text => waitFor(`[...document.querySelectorAll('#toast-region .toast, .toast')].some(n => n.textContent.includes(${JSON.stringify(text)}))`);
  const listed = id => js(`(() => { const card = document.querySelector('#tasks-list [data-task="${id}"]'); return card && { line: card.querySelector('.card-row .meta').textContent, on: card.dataset.enabled, buttons: [...card.querySelectorAll('.card-row button.btn')].map(b => b.textContent) }; })()`);
  await js(`(() => { const before = window.fetch, json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    const patch = (id, body) => window.__g6fetch('/api/tasks/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
    const fixed = { enabled: true, access_paused: false, access_check: { ok: true, problems: [], passed: [] } }, wait = ${JSON.stringify(wait)};
    window.fetch = async (input, init) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname, method = init?.method || 'GET';
      if (path === '/api/models' && window.__g6models) return window.__g6models === 'none' ? json([]) : new Response('{"detail":"no"}', { status: 503 });
      if (path === '/api/tasks/t1/allow-key') { await patch('t1', fixed); return before(input, init); }
      if (path === '/api/tasks/builtin/routine1/enable') { await before(input, init); return json(await patch('builtin-routine1', wait)); }
      if (path === '/api/tasks/g1/access-check') { const task = await (await before('/api/tasks')).json().then(all => all.find(t => t.id === 'g1')); before(input, init).catch(() => {}); return json({ ...task.access_check, turned_on: false, events_off: false, task }); }
      if (path === '/api/tasks/g1' && method === 'PATCH' && 'endpoint_id' in JSON.parse(init.body)) { await before(input, init); return json(await patch('g1', fixed)); }
      return before(input, init);
    }; return true; })()`);
  await send('/api/tasks/t1', wait); await again();
  let row = await library('Daily briefing');
  const chooser = () => js(`(() => { const row = [...document.querySelectorAll('.automation-library .automation-card')].find(c => c.querySelector('.title').textContent === 'Daily briefing').lastElementChild, label = row.querySelector('.custom-select-label');
    return { cut: label.scrollWidth - label.clientWidth, out: Math.max(...[...row.querySelectorAll('button')].map(b => b.getBoundingClientRect().right)) - row.getBoundingClientRect().right }; })()`);
  assert.match(row.line, /· Paused · needs your OK$/, 'the library says what the list says'); assert.deepEqual(row.buttons, ['Allow', 'Disable'], 'and offers the same way out, not Enable');
  assert.match((await listed('t1')).line, /Paused · needs your OK$/);
  for (const [name, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
    win.setContentSize(w, h); await delay(500);
    const past = await sideways(); expect(past <= 1, `Tasks with a waiting built-in task scrolls sideways by ${past}px at ${w}`);
    await js("document.querySelector('.automation-library').scrollIntoView({ block: 'start' })"); await delay(200); await looks(`g6-library-key-${name}`);
    const fits = await chooser(); expect(fits.cut <= 0 && fits.out <= 1, `where it is sent is not whole beside its two buttons at ${w}: ${JSON.stringify(fits)}`);
  }
  win.setContentSize(1440, 900); await delay(400);
  mark = writes.length; await press('Daily briefing', 'Allow');
  await waitFor("!document.querySelector('#tasks-list [data-task=\"t1\"] .field-access-card')"); await delay(300);
  assert.ok(writes.slice(mark).some(w => w.method === 'POST' && w.path === '/api/tasks/t1/allow-key'), 'Allow in the library is the same yes');
  row = await library('Daily briefing'); assert.deepEqual(row.buttons, ['Disable']); assert.doesNotMatch(row.line, /Paused/); assert.match((await listed('t1')).line, /next/);
  await press('Review priorities', 'Enable'); await toasted('Paused · needs your OK');
  await waitFor("!!document.querySelector('#tasks-list [data-task=\"builtin-routine1\"] .field-access-card')"); await delay(300);
  assert.deepEqual((await library('Review priorities')).buttons, ['Allow', 'Disable'], 'Enable asks at once, and both places show the question');

  // ---- Tasks: one paused for something else is looked at again at once, by hand or with another model ------------------
  await send('/api/tasks/g1', { enabled: false, access_paused: true, endpoint_id: 'gone', access_check: { ok: false, passed: [], problems: [{ what: 'its model', why: 'The model connection it runs on was removed.', fix: 'Pick another model for it.', fix_kind: 'settings' }] } });
  await again();
  const held = await listed('g1');
  assert.equal(await js("document.querySelector('#tasks-list [data-task=\"g1\"] .task-model .custom-select-label').textContent"), 'Model not set up', 'the button to pick another model is not empty');
  const modelWord = () => js("document.querySelector('#tasks-list [data-task=\"g1\"] .task-model .custom-select-label').textContent");
  for (const [models, word, why] of [['none', 'Model not set up', 'also when it was the only model'], ['failed', 'Model could not be read', 'a list that could not be read does not say that it is gone']]) {
    await js(`window.__g6models = '${models}'; true`); await again(); expect(await modelWord() === word, `${why}: ${await modelWord()}`);
  }
  await js("delete window.__g6models; true"); await again();
  assert.match(held.line, /Paused · needs a fix$/); assert.equal(held.on, 'true');
  assert.ok(held.buttons.includes('Check again') && held.buttons.includes('Turn off') && !held.buttons.includes('Turn on'), JSON.stringify(held.buttons));
  for (const [name, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
    win.setContentSize(w, h); await delay(500);
    if (name === 'phone') { await js(`[...document.querySelectorAll('.task-routine-row')].find(n => n.textContent.includes('New postings')).click()`); await waitFor("!!document.querySelector('dialog.ms-sheet[open] .field-access-card')"); await delay(700);
      const low = await js("[...document.querySelectorAll('dialog.ms-sheet[open] .task-row-details .btn')].filter(b => b.getClientRects().length && b.getBoundingClientRect().height < 40).map(b => b.textContent)"); assert.deepEqual(low, [], 'every button of the sheet is tall enough'); }
    else { await js("document.querySelector('#tasks-list [data-task=\"g1\"]').scrollIntoView({ block: 'center' })"); await delay(200); }
    await looks(`g6-tasks-check-${name}`);
  }
  await js("document.querySelector('dialog.ms-sheet[open] .ms-sheet-header button').click()"); await delay(500);
  win.setContentSize(1440, 900); await delay(400);
  mark = writes.length;
  await js("[...document.querySelectorAll('#tasks-list [data-task=\"g1\"] .btn')].find(b => b.textContent === 'Check again').click()"); await toasted('Still one thing to fix');
  await waitFor("[...document.querySelectorAll('#tasks-list [data-task=\"g1\"] .btn')].some(b => b.textContent === 'Check again' && !b.disabled)");
  assert.ok(writes.slice(mark).some(w => w.method === 'POST' && w.path === '/api/tasks/g1/access-check'), 'Check again asks the server to look');
  await js("(() => { const s = document.querySelector('#tasks-list [data-task=\"g1\"] .task-model'); s.value = 'k1'; s.dispatchEvent(new Event('change')); return true; })()"); await toasted('New postings is on again, next run ');
  await waitFor("!!document.querySelector('#tasks-list [data-task=\"g1\"]') && !document.querySelector('#tasks-list [data-task=\"g1\"] .field-access-card')");
  assert.match((await listed('g1')).line, /next/);
  await js("window.fetch = window.__g6fetch; delete window.__g6fetch; true");

  // ---- Tool Store and Cookbook: first-load requests and basic provenance ---------------------
  await loadReport('tool-store', "document.querySelectorAll('.tool-store-card').length > 0");
  const headings = await js("[...document.querySelectorAll('.tool-store-heading')].map(n => n.textContent.trim())");
  console.log('TOOL STORE headings: ' + JSON.stringify(headings));
  const cards = await js(`[...document.querySelectorAll('.tool-store-card')].map(c => ({ title: (c.querySelector('.title, h3, h4, strong') || {}).textContent || '', badges: [...c.querySelectorAll('.tool-store-badge')].map(b => b.textContent.trim()), actions: [...c.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean) }))`);
  assert.ok(cards.length > 0 && cards.every(c => c.title.trim()), 'every Tool Store card has a title');
  const total = cards.length;
  await setValue('.tool-store-search', 'zzzz-no-such-tool');
  await delay(300);
  assert.equal(await js("document.querySelectorAll('.tool-store-card').length"), 0, 'searching for nothing hides every card');
  assert.ok(await js("!!document.querySelector('.tool-store-results .empty-state-title')"), 'and says so');
  await setValue('.tool-store-search', '');
  await delay(300);
  assert.equal(await js("document.querySelectorAll('.tool-store-card').length"), total, 'clearing the search restores every card');
  const mark2 = reads.length;
  await js("document.querySelector('.tool-store-installed input').click()"); await delay(500);
  const filtered = await js("document.querySelectorAll('.tool-store-card').length");
  expect(filtered <= total, 'the Yours filter only narrows');
  expect(reads.length === mark2, `toggling the Yours filter re-read the backend (${reads.length - mark2} GETs); it is a local filter`);
  await js("document.querySelector('.tool-store-installed input').click()"); await delay(300);
  await capture('g6-tool-store');

  await loadReport('cookbook', "!!document.querySelector('#view-content')?.dataset.view && document.querySelectorAll('#view-content .card').length > 0");

  win.setContentSize(1440, 900); await delay(300);
  await navigate('home');
  if (problems.length) throw new Error('g6 findings (' + problems.length + '):\n - ' + problems.join('\n - '));
};
