// Kip's "Full access" switch at the top of his access sheet (David, 2026-12-18), in the mocked-backend UI run.
// Called by bots-kip-checks.cjs after kip-access-flow.cjs (not named bots-*-checks, so the full run does not start it twice). It covers:
//   default   the row is first in the sheet, with its title and words, and its switch is on (the companion says nothing, or true)
//   off       turning it off writes POST /api/front-desk/companion {full_access: false} and nothing else, and the switch shows off
//   kept      closed and opened again, the sheet reads it back off from the companion; turning it on again writes true
//   phone     390 px: the switch is a 44 px target and nothing is wider than the sheet
// Pictures: Night and Parchment (the Light look) at 1440 and 390, on and off (the run's screenshot folder).
const assert = require('node:assert/strict');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, call, look }) => {
  const lane = () => demoState.botsFdBot;
  const sheet = '.kip-access-dialog';
  const toggle = `document.querySelector('${sheet} .ka-full [role=switch]')`;
  const fullWrites = () => (lane().writes || []).filter(w => w.route === '/api/front-desk/companion' && w.body && 'full_access' in w.body).map(w => w.body);
  const openSheet = async () => {
    await js("document.querySelector('.kc-details').click()");
    await waitFor("[...document.querySelectorAll('#kc-panel .sp-btn')].some(n => n.textContent === 'Add an account' || n.textContent === 'Let me look')", 8000);
    await js("[...document.querySelectorAll('#kc-panel .sp-btn')].find(n => n.textContent === 'Add an account' || n.textContent === 'Let me look').click()");
    await waitFor(`!!document.querySelector('${sheet} .ka-card') && !!${toggle} && !${toggle}.disabled`, 8000);
    await delay(300);
  };
  const closeSheet = async () => {
    await js(`document.querySelector('${sheet} .ka-done').click()`);
    await waitFor(`!document.querySelector('${sheet}')`, 6000);
    await js("document.querySelector('#kc-panel .sp-close')?.click()"); await delay(200);
  };
  const state = () => js(`${toggle}.getAttribute('aria-checked')`);

  delete lane().full_access;
  lane().writes = [];
  await look('night'); await win.setContentSize(1440, 900); await delay(400);

  // -- On by default --------------------------------------------------------------------------------------------------------------
  assert.equal((await call('/api/front-desk/companion')).body.full_access, true, 'the companion says on by default');
  await openSheet();
  assert.equal(await js(`document.querySelector('${sheet} .ka-body').firstElementChild.classList.contains('ka-full')`), true, 'the row is first in the sheet');
  assert.equal(await js(`document.querySelector('${sheet} .ka-full .sp-row-title').textContent`), 'Full access');
  const name = await js("document.querySelector('.kc-name').textContent");
  assert.equal(await js(`document.querySelector('${sheet} .ka-full .sp-row-detail').textContent`),
    `${name} can read and prompt your chats, change your settings and your bots' settings, and use every inbox you allow. It still asks about money, deleting for good, sign-ins, public links, calls to other people and a few other things.`, 'by its own name, like the rest of the sheet');
  assert.doesNotMatch(await js(`document.querySelector('${sheet}').textContent`), /\b(He|he|his|him)\b/, 'one word for Kip in the whole sheet: it');
  assert.equal(await js(`${toggle}.getAttribute('aria-label')`), 'Full access');
  assert.equal(await state(), 'true', 'on by default');
  assert.equal(await js(`(() => { const d = document.querySelector('${sheet} .ka-full .sp-row-detail'); return d.scrollWidth <= d.clientWidth + 1 && getComputedStyle(d).whiteSpace !== 'nowrap'; })()`), true, 'the words wrap, nothing is cut');
  await capture('kip-desktop-night-full-access-on');

  // -- Turning it off --------------------------------------------------------------------------------------------------------------
  await js(`${toggle}.click()`);
  await waitFor(`${toggle}.getAttribute('aria-checked') === 'false' && !${toggle}.disabled`, 6000);
  assert.deepEqual(fullWrites(), [{ full_access: false }], 'one write, the owner\'s own switch');
  assert.equal(lane().full_access, false);
  await capture('kip-desktop-night-full-access-off');

  // -- Remembered: the sheet opened again reads it back off ------------------------------------------------------------------------
  await closeSheet();
  assert.equal((await call('/api/front-desk/companion')).body.full_access, false, 'the companion says off');
  await openSheet();
  assert.equal(await state(), 'false', 'still off when the sheet is opened again');

  // -- Parchment, desktop and phone ----------------------------------------------------------------------------------------------
  await closeSheet();
  await look('default');
  for (const [width, height, label] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
    await win.setContentSize(width, height); await delay(600);
    await openSheet();
    assert.equal(await state(), 'false', `still off in Parchment (${label})`);
    if (width === 390) {
      assert.deepEqual(await js(`(() => { const r = ${toggle}.getBoundingClientRect(); return [r.width >= 43.5, r.height >= 43.5]; })()`), [true, true], 'the switch is a 44 px target');
      assert.equal(await js("(() => { const b = document.querySelector('.kip-access-dialog .modal-body'); return b.scrollWidth > b.clientWidth; })()"), false, 'nothing is wider than the sheet');
    }
    await capture(`kip-${label}-parchment-full-access-off`);
    await closeSheet();
  }

  // -- On again --------------------------------------------------------------------------------------------------------------------
  await win.setContentSize(1440, 900); await delay(400);
  await openSheet();
  await js(`${toggle}.click()`);
  await waitFor(`${toggle}.getAttribute('aria-checked') === 'true' && !${toggle}.disabled`, 6000);
  assert.deepEqual(fullWrites(), [{ full_access: false }, { full_access: true }]);
  await capture('kip-desktop-parchment-full-access-on');
  await closeSheet();
  await win.setContentSize(390, 844); await delay(600);
  await look('night');
  await openSheet();
  assert.equal(await state(), 'true');
  await capture('kip-phone-night-full-access-on');
  await closeSheet();
  await win.setContentSize(1440, 900); await look('night'); await delay(300);
};
