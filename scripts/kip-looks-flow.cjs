// Kip's look picker, the custom step and the setup row in the mocked-backend UI run (Kip K5, K6, K10; 2026-12-05).
// Called by bots-kip-checks.cjs (not named bots-*-checks, so the full run does not start it twice). It covers:
//   picker   eight ready-made looks as one radio group (arrows move and choose), the pencil, the "+" tile, the name field; Save is the only write
//   custom   the matcher when there is no image connection (and it says why), the picture path when there is one, the 409 and the daily limit
//   setup    "Finish setting up" in Details for skipped questions
//   phone    390 px: every control is at least 44 px, nothing is wider than the sheet
// Pictures: Night and Light at 1440 and 390 (the run's screenshot folder).
const assert = require('node:assert/strict');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, call, visible, look, reread }) => {
  const panel = view => `document.querySelector('#kc-panel[data-view=${view}]') && !document.querySelector('#kc-panel').hidden`;
  const writes = () => (demoState.botsFdBot.writes || []).filter(w => w.route === '/api/front-desk/companion' && w.method === 'POST');
  const key = (selector, name) => js(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name)}, bubbles: true }))`);
  const openDetails = async () => {
    if (!(await js("!!document.querySelector('#kc-panel[data-view=details]') && !document.querySelector('#kc-panel').hidden"))) {
      if (await js("!document.querySelector('#kc-panel').hidden")) await js("document.querySelector('#kc-panel .sp-close').click()");
      await js("document.querySelector('.kc-details').click()");
    }
    await waitFor(`${panel('details')} && !!document.querySelector('#kc-panel .kp-account')`, 8000);
  };
  const openPicker = async () => {
    await openDetails();
    await js("document.querySelector('#kc-panel .kp-face').click()");
    await waitFor(`${panel('picker')} && document.querySelectorAll('#kc-panel .kl-radios .kl-tile').length === 8`, 8000);
  };
  const typeInto = (selector, text) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.focus(); n.value = ${JSON.stringify(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const small = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length).filter(n => { const r = n.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map(n => n.className)`);

  // -- The picker -------------------------------------------------------------------------------------------------------------------
  await openPicker();
  assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Look');
  assert.equal(await js("document.querySelector('.kl-radios').getAttribute('role')"), 'radiogroup');
  assert.equal(await js("document.querySelectorAll('.kl-radios [role=radio]').length"), 8);
  assert.equal(await js("document.querySelectorAll('.kl-radios [aria-checked=true]').length <= 1"), true, 'at most one radio is on');
  assert.equal(await js("document.querySelectorAll('.kl-radios [tabindex=\"0\"]').length"), 1, 'one stop in the group (roving tabindex)');
  assert.equal(await js("document.querySelector('#kl-name').maxLength"), 40);
  assert.ok(await js("document.querySelector('#kc-panel .sp-btn-primary').disabled"), 'Save waits for a change');
  const writesBefore = writes().length;
  await js("document.querySelectorAll('.kl-radios .kl-tile')[2].click()");
  assert.equal(await js("document.querySelectorAll('.kl-radios .kl-tile')[2].getAttribute('aria-checked')"), 'true');
  assert.equal(writes().length, writesBefore, 'choosing a look writes nothing');
  assert.equal(await js("document.querySelector('#kc-panel .sp-btn-primary').disabled"), false, 'Save wakes');
  await js("document.querySelectorAll('.kl-radios .kl-tile')[2].focus()");
  await key('.kl-radios', 'ArrowRight');
  assert.equal(await js("document.querySelectorAll('.kl-radios .kl-tile')[3].getAttribute('aria-checked')"), 'true', 'arrows move and choose');
  await key('.kl-radios', 'ArrowLeft'); await key('.kl-radios', 'ArrowLeft');
  assert.equal(await js("document.querySelectorAll('.kl-radios .kl-tile')[1].getAttribute('aria-checked')"), 'true');
  assert.equal(writes().length, writesBefore, 'arrows write nothing either');
  // A name that breaks the rule is refused on the page and nothing is sent.
  await typeInto('#kl-name', 'x'.repeat(41));
  await js("document.querySelector('#kc-panel .sp-btn-primary').click()");
  await waitFor("!document.querySelector('#kc-panel .kl-hint ~ .is-error').hidden", 4000);
  assert.match(await js("document.querySelector('#kc-panel .kl-hint ~ .is-error').textContent"), /limited to 40/);
  assert.equal(writes().length, writesBefore, 'a refused name is never sent');
  // The pencil opens the editor on this look; Save is the only write, and it writes the name and the look together.
  await js("document.querySelector('#kc-panel .kl-edit').click()");
  await waitFor(`${panel('look')} && document.querySelectorAll('#kp-look-tiles .kp-tile').length > 3`, 8000);
  await js("document.querySelector('#kc-panel .sp-back').click()");
  await waitFor(panel('picker'), 6000);
  assert.equal(await js("document.querySelectorAll('.kl-radios .kl-tile')[1].getAttribute('aria-checked')"), 'true', 'the draft survives a trip to the editor');
  await typeInto('#kl-name', '  Pip  ');
  await capture('desktop-kip-picker-draft');
  await js("document.querySelector('#kc-panel .sp-btn-primary').click()");
  await waitFor(panel('details') + " && !!document.querySelector('#kc-panel .kp-ident')", 8000);
  const saved = writes().at(-1).body;
  assert.equal(saved.name, 'Pip', 'the name is cleaned');
  assert.equal(saved.look.shape, 'round', 'the Scholar look (round, sage, quill) was saved');
  assert.equal(writes().length, writesBefore + 1, 'one Save, one write');
  // A rename shows everywhere at once, with no reload: the header, the sidebar row and the prompt bar's placeholder.
  await waitFor("document.querySelector('.kc-name').textContent === 'Pip' && document.querySelector('.rd-kip-row .rd-kip-name').textContent === 'Pip'", 6000);
  await waitFor("document.querySelector('#chat-input').placeholder === 'Message Pip'", 6000).catch(async () => { throw new Error(`the prompt bar still says "${await js("document.querySelector('#chat-input').placeholder")}" after a rename`); });
  assert.equal(await js("document.querySelector('#chat-input').getAttribute('aria-label')"), 'Message Pip');

  // -- Custom without an image connection: the matcher, and it says why ----------------------------------------------------------------
  demoState.botsIdentity = { ...(demoState.botsIdentity || {}), provider: null };
  await openPicker();
  await js("document.querySelector('#kc-panel .kl-plus').click()");
  await waitFor(`${panel('custom')} && !!document.querySelector('#kl-describe')`, 8000);
  assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Your own look');
  await waitFor("/image connection/.test(document.querySelector('#kc-panel .kl-result').textContent)", 6000);
  await typeInto('#kl-describe', '');
  await js("document.querySelector('[data-action=create-look]').click()");
  await waitFor("/Describe the look/.test(document.querySelector('#kc-panel .kl-result').textContent)", 4000);
  await typeInto('#kl-describe', 'a sleepy green Kip with spectacles and a quill');
  await js("document.querySelector('[data-action=create-look]').click()");
  await waitFor("!!document.querySelector('#kc-panel .kl-why')", 6000);
  assert.match(await js("document.querySelector('#kc-panel .kl-why').textContent"), /"green" gave the colour: Sage/);
  assert.equal(await js("document.querySelectorAll('#kc-panel .kl-picture').length"), 0, 'no picture without a connection');
  await capture('desktop-kip-custom-matched');
  await js("[...document.querySelectorAll('#kc-panel .sp-btn')].find(n => n.textContent === 'Use this look').click()");
  await waitFor(panel('picker'), 6000);
  assert.equal(await js("document.querySelectorAll('.kl-radios .kl-tile')[1].getAttribute('aria-checked')"), 'false');  // Scholar differs: sleepy eyes
  assert.equal(await js("document.querySelector('#kc-panel .sp-btn-primary').disabled"), false, 'the matched look is a draft until Save');

  // -- Custom with one: a picture, the 409 and the daily limit --------------------------------------------------------------------------
  demoState.botsIdentity = { ...(demoState.botsIdentity || {}), provider: { kind: 'openai', base_url: 'https://api.openai.com/v1', model: 'image-model', daily_limit: 50 } };
  await js("document.querySelector('#kc-panel .kl-plus').click()");
  await waitFor(`${panel('custom')} && !!document.querySelector('#kl-describe')`, 8000);
  await delay(700);  // the page asks /api/front-desk/look-options when the step opens; Create reads the answer
  assert.equal(await js("/image connection|limit is used up/.test(document.querySelector('#kc-panel .kl-result').textContent)"), false, 'a saved connection has no excuse line');
  await typeInto('#kl-describe', 'a calm lighthouse keeper');
  await js("document.querySelector('[data-action=create-look]').click()");
  await waitFor("!!document.querySelector('#kc-panel .kl-picture .kl-point')", 8000).catch(async error => { throw new Error(`${error.message} :: ${await js("document.querySelector('#kc-panel .kl-result').textContent")}`); });
  assert.equal(await js("document.querySelectorAll('#kc-panel .kl-why').length"), 0);
  await capture('desktop-kip-custom-picture');
  // Saving a picture after the face changed elsewhere is a 409: the page shows the server's sentence and stays put.
  await js(`(() => { const real = window.fetch.bind(window); window.__realFetch = real; window.fetch = (input, init) => (init?.method === 'PUT' && /avatar-image$/.test(String(input?.url || input)))
    ? Promise.resolve(new Response(JSON.stringify({ detail: 'The look changed while this picture was being made. Choose it again to use it.' }), { status: 409, headers: { 'Content-Type': 'application/json' } })) : real(input, init); })()`);
  await js("[...document.querySelectorAll('#kc-panel .sp-btn')].find(n => n.textContent === 'Save').click()");
  await waitFor("/changed while this picture was being made/.test(document.querySelector('#kc-panel').textContent)", 6000);
  await js("(window.fetch = window.__realFetch, true)");
  assert.equal(await js("!!document.querySelector('#kl-describe')"), true, 'still on the custom step');
  demoState.botsIdentity.provider.used_today = 50;
  await js("document.querySelector('#kc-panel .sp-back').click()"); await waitFor(panel('picker'), 6000);
  await js("document.querySelector('#kc-panel .kl-plus').click()");
  await waitFor("!!document.querySelector('#kl-describe')", 6000);
  await waitFor("/limit is used up/.test(document.querySelector('#kc-panel .kl-result').textContent)", 6000);
  demoState.botsIdentity.provider = null; 

  // -- Finish setting up ----------------------------------------------------------------------------------------------------------------
  demoState.botsFdBot.ob = { step: 'done', done_at: 1, mode: 'new', answered: { name: 'skipped', look: 'skipped', access: 'skipped' } };
  await reread();
  await js("document.querySelector('#kc-panel .sp-close').click()").catch(() => {});
  await openDetails();
  await waitFor("!!document.querySelector('#kp-setup')", 6000);
  assert.deepEqual(await js("[...document.querySelectorAll('#kp-setup .sp-row-title')].map(n => n.textContent)"), ['Name your Kip', 'Choose a look', `Let ${await js("document.querySelector('.kc-name').textContent")} look`]);
  await js("[...document.querySelectorAll('#kp-setup .sp-btn')].find(n => n.textContent === 'Choose').click()");
  await waitFor(panel('picker'), 6000);
  demoState.botsFdBot.ob = { step: 'done', done_at: 1, mode: 'new', answered: { name: 'named', look: 'chosen', access: 'chosen' } };
  await reread();

  // -- Phone and the two looks ----------------------------------------------------------------------------------------------------------
  for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
    await look(mode);
    for (const [width, height, label] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
      await win.setContentSize(width, height); await delay(600);
      await js("document.querySelector('#kc-panel .sp-close')?.click()"); await delay(200);
      await openPicker(); await delay(400);
      if (width === 390) {
        assert.deepEqual(await small('#kc-panel .kl-tile, #kc-panel .kl-edit, #kc-panel .sp-back, #kc-panel .sp-close, #kc-panel .sp-btn, #kc-panel .kl-name'), [], 'every picker control is at least 44 px');
        assert.equal(await js("document.querySelector('#kc-panel .sp-body').scrollWidth > document.querySelector('#kc-panel .sp-body').clientWidth"), false);
      }
      await capture(`kip-${label}-${name}-looks-picker`);
      await js("document.querySelector('#kc-panel .kl-plus').click()");
      await waitFor("!!document.querySelector('#kl-describe')", 6000); await delay(300);
      if (width === 390) assert.deepEqual(await small('#kc-panel .sp-btn, #kc-panel .kl-describe, #kc-panel .sp-back'), [], 'and the custom step');
      await capture(`kip-${label}-${name}-looks-custom`);
      await js("document.querySelector('#kc-panel .sp-close').click()");
    }
  }
  // The settings panel on a phone (from the kip-settings report): a full sheet, nothing wider, buttons and fields reachable at 44 px.
  await win.setContentSize(390, 844); await delay(600);
  for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
    await look(mode);
    await js("document.querySelector('#kc-panel .sp-close')?.click()"); await delay(200);
    await js("document.querySelector('.kc-settings').click()");
    await waitFor(`${panel('settings')} && document.querySelectorAll('#kc-panel .sp-sec').length === 5`, 8000); await delay(400);
    assert.equal(await js("document.querySelector('#kc-panel .sp-body').scrollWidth > document.querySelector('#kc-panel .sp-body').clientWidth"), false, 'settings is not wider than the sheet');
    assert.deepEqual(await small('#kc-panel .sp-row button, #kc-panel .sp-back, #kc-panel .sp-close, #kc-panel [role=switch]'), [], 'settings buttons and switches are at least 44 px');
    await capture(`kip-phone-${name}-settings`);
    await js("document.querySelector('#kc-panel .sp-close').click()");
  }
  await win.setContentSize(1440, 900); await look('night'); await delay(300);
};
