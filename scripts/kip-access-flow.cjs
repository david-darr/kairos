// Kip's access sheet, the access step of setup, the daily-help rows and the proactive note in the mocked-backend UI run (Wave 4, K6, K7, K9, K10).
// Called by bots-kip-checks.cjs after kip-looks-flow.cjs (not named bots-*-checks, so the full run does not start it twice). It covers:
//   setup     the onboarding access card in Kip's thread: "Choose what I can see" opens the sheet; closing with nothing connected leaves the card open
//   sheet     a card per provider, four boxes (Contacts unticked), Connect sends only the ticked boxes, the account shows, the footer turns to Done,
//             Google's one-time setup note, and closing with an account connected answers the card ("Connected", POST action done)
//   panel     one switch per account and per read in Details (PATCH), Contacts disabled where the account never allowed it, the daily model and cost line
//   cards     the proactive note: plain text, why and source lines, Do it / Not now / Don't suggest this, a quiet line after
//   phone     390 px: the sheet is full screen, every control is 44 px, nothing is wider than the sheet
// Pictures: Night and Light at 1440 and 390 (the run's screenshot folder).
const assert = require('node:assert/strict');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, call, visible, look, reread, navigate }) => {
  const lane = () => demoState.botsFdBot;
  const NOW = Math.floor(Date.now() / 1000);
  const writes = filter => (lane().writes || []).filter(filter);
  const small = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length).filter(n => { const r = n.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map(n => (n.className || n.tagName) + ' ' + Math.round(n.getBoundingClientRect().width) + 'x' + Math.round(n.getBoundingClientRect().height))`);
  const sheet = '.kip-access-dialog';
  const sheetOpen = () => waitFor(`!!document.querySelector('${sheet} .ka-card')`, 8000);
  const closeSheet = async () => { await js(`document.querySelector('${sheet} .ka-done').click()`); await waitFor(`!document.querySelector('${sheet}')`, 6000); };
  const open = async () => { await js("[...document.querySelectorAll('.fd-card-onboarding[data-step=access] button')].find(n => n.textContent === 'Choose what I can see').click()"); await sheetOpen(); };
  const switchOf = label => `document.querySelector('#kc-panel [role=switch][aria-label="${label}"]')`;

  // A fresh setup: the access question is open, and Kip has a morning note waiting.
  const item = (id, what, why, source) => ({ id, what, why, source, status: 'open', actions: [{ id: 'do-it', label: 'Do it' }, { id: 'not-now', label: 'Not now' }, { id: 'dont-suggest', label: "Don't suggest this" }] });
  delete lane().panel; delete lane().access; delete lane().daily;
  lane().writes = [];
  lane().ob = { step: 'access', done_at: null, mode: 'new', answered: { name: 'named', look: 'chosen' } };
  lane().proactive = { note_kind: 'morning', title: 'Three ways I could help today', items: [
    item('i1', 'Reply to Dana about the venue <b>now</b>', 'She asked for an answer by noon.', { kind: 'mail', title: 'Venue question' }),
    item('i2', 'Move the sync to 4:30', 'The dentist moved to 3:30 and now overlaps it.', { kind: 'calendar', title: 'Team sync' }),
    item('i3', 'File the signed lease in Home', 'It arrived as an attachment two days ago.', { kind: 'file', title: 'Lease.pdf' })] };
  const main = (await call('/api/front-desk/companion')).body.main_thread_id;
  require('./fixtures/bots-chat-backend.cjs').latest.seed(main, [
    { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'onboarding', fd_status: 'open', fd_key: 'ob-access', ts: NOW - 120,
      fd_data: { step: 'access', title: 'Let Sage look, not touch', text: 'Pick what I may read. I cannot send, change or delete anything.' } },
    { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'proactive', fd_status: 'open', fd_key: 'note1', ts: NOW - 60, fd_data: JSON.parse(JSON.stringify(lane().proactive)) }]);
  await reread();
  await navigate('home'); await delay(200);
  await js("document.querySelector('.rd-kip-row').click()");
  await waitFor("!!document.querySelector('.is-companion .fd-card-onboarding[data-step=access]') && !!document.querySelector('.is-companion .fd-card-proactive')", 10000);
  await delay(400);

  // -- The proactive note ------------------------------------------------------------------------------------------------------------
  assert.equal(await js("document.querySelector('.fd-card-proactive .fd-caption').textContent"), 'Your morning note');
  assert.equal(await js("document.querySelector('.fd-card-proactive h3').textContent"), 'Three ways I could help today');
  assert.equal(await js("document.querySelectorAll('.fd-card-proactive .fd-proactive-item').length"), 3, 'three items at most');
  assert.equal(await js("document.querySelectorAll('.fd-card-proactive b').length"), 0, 'item text is plain text, never markup');
  assert.match(await js("document.querySelector('.fd-card-proactive .fd-item-what').textContent"), /now<\/b>/, 'the tag is shown as text');
  assert.deepEqual(await js("[...document.querySelectorAll('.fd-card-proactive .fd-item-why')].map(n => n.textContent)"), [
    'Why I raised it: She asked for an answer by noon.', 'Why I raised it: The dentist moved to 3:30 and now overlaps it.', 'Why I raised it: It arrived as an attachment two days ago.']);
  assert.deepEqual(await js("[...document.querySelectorAll('.fd-card-proactive .fd-item-source')].map(n => n.textContent)"), ['Mail: Venue question', 'Calendar: Team sync', 'Files: Lease.pdf']);
  assert.deepEqual(await js("[...document.querySelectorAll('.fd-card-proactive .fd-proactive-item:first-child button')].map(n => n.textContent)"), ['Do it', 'Not now', "Don't suggest this"]);
  await capture('desktop-kip-proactive');
  const act = async (id, label, line) => {
    await js(`[...document.querySelectorAll('.fd-card-proactive .fd-proactive-item[data-item=${id}] button')].find(n => n.textContent === ${JSON.stringify(label)}).click()`);
    await waitFor(`document.querySelector('.fd-card-proactive .fd-proactive-item[data-item=${id}]').dataset.status !== 'open'`, 6000);
    assert.equal(await js(`document.querySelectorAll('.fd-card-proactive .fd-proactive-item[data-item=${id}] button').length`), 0, 'no buttons after the answer');
    assert.equal(await js(`document.querySelector('.fd-card-proactive .fd-proactive-item[data-item=${id}] .fd-item-quiet').textContent`), line);
  };
  await act('i1', 'Not now', 'Not now. I will leave it for today.');
  await act('i2', 'Do it', 'Started. I will take it from here.');
  await act('i3', "Don't suggest this", 'Got it. I will not suggest this again.');
  assert.deepEqual(writes(w => /\/daily\/notes\//.test(w.route)).map(w => w.route), [
    '/api/front-desk/daily/notes/note1/items/i1/not-now', '/api/front-desk/daily/notes/note1/items/i2/do-it', '/api/front-desk/daily/notes/note1/items/i3/dont-suggest']);
  assert.equal(await js("document.querySelectorAll('.fd-card-proactive .fd-proactive-item').length"), 3, 'the card was replaced by the returned one');

  // -- The sheet from the setup card -------------------------------------------------------------------------------------------------
  assert.deepEqual(await js("[...document.querySelectorAll('.fd-card-onboarding[data-step=access] button')].map(n => n.textContent)"), ['Choose what I can see', 'Skip']);
  await open();
  assert.equal(await js(`document.querySelector('${sheet} .modal-header span').textContent`), `Let ${await js("document.querySelector('.kc-name').textContent")} look, not touch`);
  assert.deepEqual(await js(`[...document.querySelectorAll('${sheet} .ka-card h3')].map(n => n.textContent)`), ['Google', 'Microsoft 365']);
  assert.deepEqual(await js(`[...document.querySelectorAll('${sheet} .ka-card[data-provider=google] .ka-box')].map(n => n.textContent + ':' + n.querySelector('input').checked)`),
    ['Mail:true', 'Calendar:true', 'Files:true', 'Contacts:false'], 'four boxes, Contacts unticked');
  assert.equal(await js(`document.querySelector('${sheet} .ka-done').textContent`), 'Skip for now', 'Skip is always there');
  assert.equal(await js(`document.querySelectorAll('${sheet} .ka-connect:not([disabled])').length`), 2);
  assert.equal(await js("document.activeElement && document.activeElement.closest('.kip-access-dialog') ? true : document.querySelector('.kip-access-dialog').contains(document.activeElement)"), true, 'focus moved into the sheet');
  await capture('desktop-kip-access-sheet');
  // Closing with nothing connected writes nothing and leaves the setup card open.
  await closeSheet();
  assert.equal(await js("document.querySelector('.fd-card-onboarding[data-step=access]').dataset.answered || ''"), '', 'the card stays open');
  assert.equal(writes(w => w.route === '/api/front-desk/onboarding').length, 0, 'nothing was answered');
  // Google not set up: a plain note, no boxes and no Connect for it; the other provider still works.
  await open();
  lane().access.google.configured = false;
  await js("window.dispatchEvent(new Event('focus'))");
  await waitFor(`!!document.querySelector('${sheet} .ka-card[data-provider=google] .ka-setup')`, 6000);
  assert.match(await js(`document.querySelector('${sheet} .ka-card[data-provider=google] .ka-setup').textContent`), /one-time setup/);
  assert.equal(await js(`document.querySelectorAll('${sheet} .ka-card[data-provider=google] .ka-connect, ${sheet} .ka-card[data-provider=google] .ka-box').length`), 0);
  await capture('desktop-kip-access-setup-note');
  lane().access.google.configured = true;
  await js("window.dispatchEvent(new Event('focus'))");
  await waitFor(`!!document.querySelector('${sheet} .ka-card[data-provider=google] .ka-connect')`, 6000);
  // Connect sends only what is ticked.
  await js(`document.querySelector('${sheet} #ka-microsoft-files').click()`);
  await js(`document.querySelector('${sheet} .ka-card[data-provider=microsoft] .ka-connect').click()`);
  await waitFor(`${JSON.stringify(true)} && document.querySelector('${sheet} .ka-connect[data-provider=microsoft]').textContent.startsWith('Waiting')`, 6000);
  // The sign-in finishes in the browser outside this page; the window coming back reads the accounts again.
  await js("window.dispatchEvent(new Event('focus'))");
  await waitFor(`!!document.querySelector('${sheet} .ka-card[data-provider=microsoft] .ka-account')`, 8000);
  const started = writes(w => /\/access\/microsoft\/start$/.test(w.route));
  assert.equal(started.length, 1);
  assert.deepEqual([...started[0].body.reads].sort(), ['calendar', 'mail'], 'only the ticked boxes are sent');
  assert.equal(await js(`document.querySelector('${sheet} .ka-done').textContent`), 'Done', 'the footer turns to Done once an account is connected');
  assert.match(await js(`document.querySelector('${sheet} .ka-card[data-provider=microsoft] .ka-connect').textContent`), /Add another account/);
  assert.match(await js(`document.querySelector('${sheet} .ka-card[data-provider=microsoft] .ka-account').textContent`), /ada1@school\.example/);
  await capture('desktop-kip-access-connected');
  // Done answers the card once, and the card shows its answer.
  await closeSheet();
  await waitFor("document.querySelector('.fd-card-onboarding[data-step=access]').dataset.answered === 'true'", 6000);
  assert.equal(await js("document.querySelector('.fd-card-onboarding[data-step=access] .fd-answer').textContent"), 'Connected');
  assert.deepEqual(writes(w => w.route === '/api/front-desk/onboarding').map(w => w.body), [{ action: 'done' }]);
  assert.equal(lane().ob.step, 'done', 'setup is finished');

  // -- Details: one switch per account and per read, and the daily rows ------------------------------------------------------------------
  await js("document.querySelector('.kc-details').click()");
  await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-account')", 8000);
  assert.equal(await js("!!document.querySelector('#kp-setup')"), false, 'no Finish setting up once setup is done');
  assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kp-account')].map(a => a.querySelector('.sp-row-title').textContent + ' ' + [...a.querySelectorAll('.kp-scope.is-on')].map(c => c.textContent).join('+'))"), ['Microsoft 365 Mail+Calendar']);
  assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kp-scope')].map(c => c.textContent + ':' + c.getAttribute('aria-pressed') + ':' + c.disabled)"),
    ['Mail:true:false', 'Calendar:true:false', 'Files:false:true', 'Contacts:false:true'], 'Files and Contacts were never allowed on this account, so they cannot be switched on here');
  await js("[...document.querySelectorAll('#kc-panel .kp-scope')].find(c => c.textContent === 'Mail').click()");
  await waitFor("[...document.querySelectorAll('#kc-panel .kp-scope')].find(c => c.textContent === 'Mail').getAttribute('aria-pressed') === 'false'", 6000);
  assert.deepEqual(writes(w => w.method === 'PATCH' && /\/access\/microsoft\//.test(w.route)).map(w => [w.route, w.body]), [['/api/front-desk/access/microsoft/m1', { mail: false }]]);
  await js("[...document.querySelectorAll('#kc-panel .kp-scope')].find(c => c.textContent === 'Mail').click()");
  await waitFor("[...document.querySelectorAll('#kc-panel .kp-scope')].find(c => c.textContent === 'Mail').getAttribute('aria-pressed') === 'true'", 6000);
  assert.equal(await js("[...document.querySelectorAll('#kc-panel .kp-add, #kc-panel .sp-btn')].some(n => n.textContent === 'Add an account')"), true, 'a way to add another account');
  // The daily model and its cost line.
  assert.deepEqual(await js("[...document.querySelectorAll('#kp-daily-model option')].map(o => o.textContent)"), ['Fast model (automatic)', 'Local fast model', 'API small model']);
  assert.match(await js("document.querySelector('#kp-daily-model').closest('.sp-sec').textContent"), /\$0\.0012/, 'the cost line is shown');
  await js("(() => { const s = document.querySelector('#kp-daily-model'); s.value = 'api-small'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
  await waitFor("document.querySelector('#kp-daily-model').value === 'api-small' && !document.querySelector('#kp-daily-model').disabled", 6000);
  assert.deepEqual(writes(w => w.route === '/api/front-desk/daily' && 'model_endpoint_id' in w.body).map(w => w.body), [{ model_endpoint_id: 'api-small' }]);
  await capture('desktop-kip-daily');
  await js("document.querySelector('#kc-panel .sp-close').click()");

  // -- Phone and the two looks ----------------------------------------------------------------------------------------------------------
  // Open the sheet from Details on a fresh answer so it can be opened again at every size.
  for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
    await look(mode);
    for (const [width, height, label] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
      await win.setContentSize(width, height); await delay(600);
      await js("document.querySelector('.kc-details').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-account')", 8000);
      // The account row can draw before its button (gate run 2026-12-08): wait for the button itself.
      // The panel can be drawn again between a wait and a click, so the click is part of the wait.
      await waitFor("(() => { const b = [...document.querySelectorAll('#kc-panel .sp-btn')].find(n => n.textContent === 'Add an account'); b?.click(); return !!b; })()", 8000);
      await sheetOpen(); await delay(400);
      if (width === 390) {
        assert.deepEqual(await js("(() => { const r = document.querySelector('.kip-access-dialog').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), r.width >= innerWidth - 1, r.height >= innerHeight - 1]; })()"), [0, 0, true, true], 'the sheet is full screen');
        assert.match(await js(`getComputedStyle(document.querySelector('${sheet} .modal-close-btn'), '::after').maskImage`), /M6%206l12%2012|M6 6l12 12/, 'the phone close button draws a cross, not a plus');
        assert.deepEqual(await small(`${sheet} .ka-connect, ${sheet} .ka-box, ${sheet} .ka-done, ${sheet} .modal-close-btn`), [], 'every sheet control is at least 44 px');
        assert.equal(await js("(() => { const b = document.querySelector('.kip-access-dialog .modal-body'); return b.scrollWidth > b.clientWidth; })()"), false, 'nothing is wider than the sheet');
      }
      await capture(`kip-${label}-${name}-access-sheet`);
      await closeSheet();
      await js("[...document.querySelectorAll('#kc-panel .sp-sec-title')].find(n => n.textContent === 'Daily help').scrollIntoView()");
      if (width === 390) assert.deepEqual(await small('#kc-panel .kp-scope, #kc-panel #kp-daily-model, #kc-panel [role=switch], #kc-panel .sp-btn'), [], 'the switches and the model picker are 44 px');
      await capture(`kip-${label}-${name}-daily`);
      await js("document.querySelector('#kc-panel .sp-close').click()"); await delay(200);
      if (width === 390) {
        assert.equal(await js("(() => { const c = document.querySelector('.fd-card-proactive'); return c.scrollWidth > c.clientWidth; })()"), false, 'the note fits');
        await js("document.querySelector('.fd-card-proactive').scrollIntoView()"); await delay(300);
      }
      await capture(`kip-${label}-${name}-proactive`);
    }
  }
  await win.setContentSize(1440, 900); await look('night'); await delay(300);
};
