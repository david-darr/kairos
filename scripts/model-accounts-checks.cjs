// Several Claude and ChatGPT sign-ins per profile (feat/model-accounts, 2026-12-02). Runs behind
// `--model-accounts-only` and in the full ui-smoke run, on the mocked backend (demo/fixtures.js, state.modelAccounts).
// At desktop and phone widths: Settings > Models and connections lists each sign-in with its email, plan and usage, and
// Add sign-in, Sign in, Make default, Rename and Remove (which asks) work; the chat model menu names the sign-in.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, capture, delay, navigate, demoState, writes, overflow }) => {
  const saved = { modelAccounts: demoState.modelAccounts, signIns: demoState.signIns, signInDefaults: demoState.signInDefaults,
    signInNext: demoState.signInNext, setupConnections: demoState.setupConnections, empty: demoState.empty };
  const page = (width) => width <= 768 ? '#view-content.settings-mobile-page' : '.modal-backdrop:not(.hidden) .settings-window';
  const button = (scope, text) => `[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
  const click = async (scope, text) => {
    await waitFor(`!!${button(scope, text)} && !${button(scope, text)}.disabled`);
    await js(`${button(scope, text)}.click()`);
  };
  const row = (kind, name) => `[...document.querySelectorAll('.sign-in-group[data-sign-in-kind=${kind}] .sign-in-row')].find(r => r.querySelector('.set-row-title')?.textContent.trim() === ${JSON.stringify(name)})`;
  const names = (kind) => js(`[...document.querySelectorAll('.sign-in-group[data-sign-in-kind=${kind}] .sign-in-row .set-row-title')].map(n => n.textContent.trim())`);
  const openSettings = async (width) => {
    if (width <= 768) {
      await navigate('chat');
      await js("document.querySelector('.sidebar-settings-btn').click()");
      await waitFor("!!document.querySelector('#view-content.settings-mobile-page .settings-nav-item[data-section=added-models]')");
      await js("document.querySelector('.settings-nav-item[data-section=added-models]').click()");
    } else await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('added-models'))");
    await waitFor(`!!document.querySelector(${JSON.stringify(page(width) + ' .sign-in-group[data-sign-in-kind=claude] .sign-in-row')})`);
    await waitFor("[...document.querySelectorAll('.sign-in-usage')].some(n => n.textContent.includes('5-hour'))");
  };
  const closeSettings = async (width) => {
    if (width <= 768) await navigate('chat');
    else await js("document.querySelector('.settings-window button[title=Close]')?.click()");
    await delay(150);
  };
  try {
    for (const [label, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      win.setContentSize(width, height); await delay(150);
      Object.assign(demoState, { modelAccounts: true, empty: false, setupConnections: [] });
      delete demoState.signIns; delete demoState.signInDefaults; delete demoState.signInNext;
      const start = writes.length;
      await openSettings(width);
      const scope = page(width);

      // 1. each sign-in, its email and plan, its usage, the default first
      assert.deepEqual(await names('claude'), ['Personal', 'Work'], label + ' Claude sign-ins listed, default first');
      assert.deepEqual(await names('codex'), ['First sign-in'], label + ' ChatGPT sign-in listed');
      assert.ok(await js(`${row('claude', 'Work')}.textContent.includes('alex@work.example · Team plan · Example Co')`), label + ' email, plan and org');
      await waitFor(`${row('claude', 'Work')}.querySelector('.sign-in-usage').textContent === 'Usage: 5-hour 12% · Weekly 18%'`);
      assert.ok(await js(`${row('claude', 'Personal')}.textContent.includes('Default')`), label + ' the default is marked');
      assert.ok(await js(`!${row('claude', 'Personal')}.textContent.includes('Remove')`), label + ' the first sign-in has no Remove');
      assert.ok(await js("[...document.querySelectorAll('.model-row')].some(r => r.textContent.includes('Sign-in: Work'))"), label + ' its connection names the sign-in');
      assert.deepEqual(await overflow(), [], label + ' nothing runs off the side');
      await capture(`model-accounts-${label}-settings`);

      // 2. add one, sign in to it (the fixture's window finishes at once)
      await js(`${button(scope + ' .sign-in-group[data-sign-in-kind=claude]', 'Add sign-in')}.click()`);
      await waitFor(`!document.querySelector('.sign-in-group[data-sign-in-kind=claude] .sign-in-add').hidden`);
      await js(`(() => { const i = document.querySelector('.sign-in-group[data-sign-in-kind=claude] .sign-in-add input'); i.value = 'Side'; i.dispatchEvent(new Event('input')); })()`);
      assert.deepEqual(await overflow(), [], label + ' the add form fits');
      await capture(`model-accounts-${label}-add`);
      await click('.sign-in-group[data-sign-in-kind=claude] .sign-in-add', 'Add');
      await waitFor(`!!${row('claude', 'Side')} && ${row('claude', 'Side')}.textContent.includes('Not signed in')`);
      await js(`[...${row('claude', 'Side')}.querySelectorAll('button')].find(b => b.textContent === 'Sign in').click()`);
      await waitFor(`!!${row('claude', 'Side')} && ${row('claude', 'Side')}.textContent.includes('alex+side@example.com')`);
      assert.ok(writes.slice(start).some(w => /\/api\/model-sign-ins\/claude\/[^/]+\/sign-in$/.test(w.path)), label + ' signs in to that sign-in only');

      // 3. make Work the default; rename it
      await js(`[...${row('claude', 'Work')}.querySelectorAll('button')].find(b => b.textContent === 'Make default').click()`);
      await waitFor(`JSON.stringify([...document.querySelectorAll('.sign-in-group[data-sign-in-kind=claude] .sign-in-row .set-row-title')].map(n => n.textContent.trim())[0]) === '"Work"'`);
      await js(`[...${row('claude', 'Work')}.querySelectorAll('button')].find(b => b.textContent === 'Rename').click()`);
      await js(`(() => { const i = ${row('claude', 'Work')}.querySelector('.sign-in-rename input'); i.value = 'Office'; })()`);
      await js(`[...${row('claude', 'Work')}.querySelectorAll('.sign-in-rename button')].find(b => b.textContent === 'Save').click()`);
      await waitFor(`!!${row('claude', 'Office')}`);

      // 4. Remove asks, Cancel keeps it, Remove sign-in removes it and its connection
      await js(`[...${row('claude', 'Side')}.querySelectorAll('button')].find(b => b.textContent === 'Remove').click()`);
      await waitFor("!!document.querySelector('.confirm-panel')");
      assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Your other sign-ins are not touched')"), label + ' remove explains itself');
      await capture(`model-accounts-${label}-remove`);
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel').click()");
      await waitFor("!document.querySelector('.confirm-panel')");
      assert.ok(!writes.slice(start).some(w => w.path.endsWith('/remove')), label + ' Cancel removes nothing');
      await js(`[...${row('claude', 'Side')}.querySelectorAll('button')].find(b => b.textContent === 'Remove').click()`);
      await waitFor("!!document.querySelector('.confirm-panel')");
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Remove sign-in').click()");
      await waitFor(`!${row('claude', 'Side')}`);
      assert.equal(writes.slice(start).filter(w => w.path.endsWith('/remove')).length, 1, label + ' one remove');
      await closeSettings(width);

      // 5. the chat model menu names the sign-in
      await navigate('chat');
      // The chat view draws its model button once it has loaded (2026-12-02: clicked at once, it was not there yet in a full run).
      await waitFor("!!document.getElementById('model-picker-btn')");
      await js("document.getElementById('model-picker-btn').click()");
      await waitFor("!document.getElementById('model-picker-menu').classList.contains('hidden') && document.querySelectorAll('#model-picker-menu .model-connection-item').length >= 3");
      const items = await js("[...document.querySelectorAll('#model-picker-menu .model-connection-item')].map(i => i.dataset.desktopLabel || i.querySelector('.model-connection-name')?.textContent)");
      assert.ok(items.includes('Claude · Personal'), label + ' the first sign-in is named: ' + JSON.stringify(items));
      assert.ok(items.includes('Claude Code (Office)'), label + ' the added sign-in is named: ' + JSON.stringify(items));
      if (width <= 768) {
        await waitFor("!!document.querySelector('.ms-extra-connections')");
        await js("document.querySelector('.ms-extra-connections').open = true");
        assert.ok(await js("document.querySelector('.ms-extra-connections').textContent.includes('Claude Code (Office)')"), label + ' the sheet lists both sign-ins');
      }
      assert.deepEqual(await overflow(), [], label + ' the menu fits');
      await capture(`model-accounts-${label}-model-menu`);
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
      await delay(200);
      if (width <= 768) await js("document.querySelector('.ms-model-sheet [aria-label=Close], .mobile-sheet [aria-label=Close]')?.click()");
      await delay(150);
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete demoState[key]; else demoState[key] = value; }
    win.setContentSize(1440, 900); await delay(200);
  }
};
