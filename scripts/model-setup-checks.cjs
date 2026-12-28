// Called by ui-smoke with the same isolated fixtures and per-pass write index.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, capture, delay, navigate, demoState, writes }) => {
  const saved = Object.fromEntries(['empty', 'modelSetup', 'setupConnections', 'setupHoldSignIn', 'setupWaiting', 'setupWaitReads', 'setupLocal', 'setupInstall']
    .map(key => [key, demoState[key]]));
  const click = async (text, scope = '.model-setup') => {
    await js(`(() => { const b=[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(b => b.textContent === ${JSON.stringify(text)}); if (!b) throw new Error('Missing model setup button'); b.click(); })()`);
  };
  const choose = async kind => {
    await waitFor(`!!document.querySelector('.model-setup [data-setup-kind=${kind}] button')`);
    await js(`document.querySelector('.model-setup [data-setup-kind=${kind}] button').click()`);
  };
  const text = wanted => `document.querySelector('.model-setup-screen')?.textContent.includes(${JSON.stringify(wanted)})`;
  const startWizard = async () => {
    await js(`(async () => { const overlay=document.getElementById('onboarding-overlay'); overlay.classList.remove('hidden'); await import('/static/js/onboarding.js').then(m => m.run(overlay, () => overlay.classList.add('hidden'))); })()`);
    await click('Get Started', '.onboarding-card');
    await waitFor("document.querySelector('.onboarding-card h2')?.textContent === 'Choose how Kairos thinks' && !!document.querySelector('[data-setup-kind=claude]')");
  };
  const setupWrites = writes.length;
  try {
    for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
      const writeIndex = writes.length;
      win.setContentSize(width, height); await delay(100);
      demoState.empty = false; demoState.setupConnections = [];
      demoState.modelSetup = { claude: { available: true, source: 'bundled', signed_in: true },
        codex: { installed: false, version: null, path: null, signed_in: false }, node: { npm: true } };
      demoState.setupHoldSignIn = true;
      await startWizard();
      assert.ok(await js("document.querySelector('[data-setup-kind=claude]').textContent.includes('Already set up')"), label + ' live existing connection');
      await capture(label + '-onboarding-model-setup');
      await js("document.querySelector('.model-setup-words').open = true");
      assert.ok(await js("document.querySelector('.model-setup-words').textContent.includes('pay-per-use')"));
      await capture(label + '-model-setup-words');
      await js("document.querySelector('.model-setup-words').open = false");
      demoState.empty = true; demoState.modelSetup.claude.signed_in = false;
      await startWizard();
      await choose('claude');
      await click('Sign in with Claude');
      await waitFor(text('Waiting for you to finish signing in'));
      await capture(label + '-model-setup-claude');
      await click('Cancel waiting');
      await waitFor("!!document.querySelector('[data-setup-kind=claude]')");
      assert.equal(writes.slice(writeIndex).filter(w => w.path === '/api/model-setup/connections').length, 0, label + ' cancel does not connect');
      await choose('claude'); await click('Sign in with Claude');
      await waitFor(text('Waiting for you to finish signing in'));
      demoState.modelSetup.claude.signed_in = true;
      await waitFor(text('Claude Code is connected'));
      await click('Done');
      await choose('codex'); await click('Install Codex');
      await waitFor("!!document.querySelector('.permission-dialog[open]')");
      assert.ok(await js("document.querySelector('.permission-dialog').textContent.includes('npm install -g @openai/codex')"));
      await capture(label + '-model-setup-codex');
      await js("document.querySelector('.permission-dialog [data-choice=reject]').click()");
      await waitFor(text('Installation cancelled'));
      assert.equal(demoState.modelSetup.codex.installed, false, label + ' denied install');
      const retryStart = writes.length;
      await click('Try again');
      await waitFor("!!document.querySelector('.permission-dialog[open]')");
      // The failed job has ended: Try again must not cancel it (that late cancel used to race the new job).
      assert.ok(!writes.slice(retryStart).some(w => w.path.endsWith('/cancel')), label + ' Try again does not cancel the ended job');
      await js("document.querySelector('.permission-dialog [data-choice=once]').click()");
      await waitFor("document.querySelector('.model-setup-progress')?.textContent.includes('Installing Codex')");
      await waitFor(text('Sign in with ChatGPT'));
      await click('Sign in with ChatGPT');
      await waitFor(text('Waiting for you to finish signing in'));
      demoState.modelSetup.codex.signed_in = true;
      await waitFor(text('ChatGPT with Codex is connected'));
      await click('Done'); await choose('api');
      await js("document.querySelector('.model-setup select').value = 'anthropic'");
      await click('Continue');
      await js("document.querySelector('.model-setup input[type=password]').value = 'fixture-key'");
      await click('Test and save');
      await waitFor(text('API key saved'));
      assert.ok(writes.slice(writeIndex).some(w => w.path === '/api/model-setup/connections' && JSON.parse(w.body).provider === 'anthropic'), label + ' API test/save');
      await click('Done'); await choose('local');
      await waitFor(text('0.4 GB'));
      await click('Download in the background');
      await waitFor("!!document.querySelector('.confirm-panel')");
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b=>b.textContent==='Download model').click()");
      await waitFor(text('Downloading in the background'));
      await click('Return to setup');
      await waitFor("!!document.querySelector('[data-setup-kind=local]')");
      assert.equal(demoState.setupLocal.status, 'downloading', label + ' local keeps downloading after return');
      assert.ok(writes.slice(writeIndex).some(w => w.path.includes('/api/cookbook/engine/setup/')), label + ' Cookbook owns the local handoff');
      // Finish a skipped wizard, then re-enter from Home, empty Chat and the picker.
      demoState.setupConnections = [];
      await click('Skip for now', '.onboarding-card');
      await waitFor("document.querySelector('.onboarding-card h2')?.textContent === 'Your vault'");
      await click('Continue', '.onboarding-card'); await click('Skip / Continue', '.onboarding-card');
      await click('Skip / Continue', '.onboarding-card'); await click('Enter Kairos', '.onboarding-card');
      await waitFor("document.getElementById('onboarding-overlay').classList.contains('hidden')");
      // No model yet: Home asks in a popup, never as a card on the page, and its button opens the guide. It asks once per
      // session; an earlier check in this run may have had its turn, so start each pass unasked.
      await js("sessionStorage.removeItem('kairos:model-setup-asked'); true");
      // First the list only fails to load: that says nothing about what is connected, so nothing asks to set one up.
      await js(`(() => { const real = window.__setupfetch = window.fetch; window.fetch = (input, init) => new URL(typeof input === 'string' ? input : input.url, location.href).pathname === '/api/models/choices'
        ? Promise.resolve(new Response(JSON.stringify({ detail: 'busy' }), { status: 503, headers: { 'Content-Type': 'application/json' } })) : real(input, init); document.dispatchEvent(new CustomEvent('kairos:models-changed')); return true; })()`);
      await navigate('chat');
      await waitFor("document.getElementById('model-picker-label')?.textContent === 'Models could not be read'"); await delay(400);
      assert.ok(await js("!document.querySelector('.model-setup-prompt') && sessionStorage.getItem('kairos:model-setup-asked') === null"), label + ' a list that failed to load does not ask to set up a model');
      assert.match(await js("document.getElementById('model-picker-menu').textContent"), /The models could not be read\. Try again\./);
      const under = width > 768 && await js("!!document.getElementById('chat-model-btn')?.getClientRects().length");
      if (under) {
        assert.equal(await js("document.querySelector('#chat-model-btn .mep-btn-name').textContent"), 'Models could not be read');
        await js("document.getElementById('chat-model-btn').click()"); await waitFor("document.querySelector('.mep-pop:not([hidden]) .mep-note')?.textContent === 'The models could not be read.'");
      }
      for (const [look, mode] of [['parchment', 'default'], ['night', 'night']]) {
        await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: '${mode}' }); return true; })`); await delay(300); await capture(`model-list-unread-${width}-${look}`);
      }
      await js("window.fetch = window.__setupfetch; delete window.__setupfetch; true");
      if (under) { await js("[...document.querySelectorAll('.mep-pop:not([hidden]) .mep-action')].find(b => b.textContent === 'Try again').click()"); await waitFor("document.getElementById('model-picker-label').textContent === 'Set up a model'"); }
      await js("sessionStorage.removeItem('kairos:model-setup-asked'); document.querySelector('.model-setup-prompt [aria-label=Close]')?.click(); true");
      await navigate('home');
      await waitFor("!!document.querySelector('.panel-dialog.model-setup-prompt')");
      await click('Set up a model', '.panel-dialog.model-setup-prompt');
      await waitFor("!!document.querySelector('.model-setup-panel') && !document.querySelector('.model-setup-prompt')");
      await js("document.querySelector('.model-setup-panel [aria-label=Close]').click()");
      assert.ok(await js("!document.querySelector('.model-setup-empty')"), label + ' no model setup card on the page');
      await waitFor("!!document.querySelector('[data-card=usage] .nc-link')");
      await js("document.querySelector('[data-card=usage] .nc-link').click()");
      const homeSetupNav = (width <= 768 ? '#view-content.settings-mobile-page' : '.modal-backdrop:not(.hidden) .settings-window') + ' .settings-nav-item[data-section=add-models]';
      await waitFor(`!!document.querySelector(${JSON.stringify(homeSetupNav)})`);
      await js(`document.querySelector(${JSON.stringify(homeSetupNav)}).click()`);
      await waitFor("[...document.querySelectorAll('button')].some(b => b.textContent === 'Help me set up a model')");
      await click('Help me set up a model', 'body');
      await waitFor("!!document.querySelector('.model-setup-panel [data-setup-kind=claude]')");
      await js("document.querySelector('.model-setup-panel [aria-label=Close]').click()");
      if (width > 768) await js("document.querySelector('.settings-window button[title=Close]').click()");
      await navigate('chat');
      await waitFor("!!document.getElementById('model-picker-btn')");
      assert.ok(await js("!document.querySelector('.model-setup-prompt')"), label + ' the popup asks once per session');
      await js("document.getElementById('model-picker-btn').click()");
      await waitFor("!document.getElementById('model-picker-menu').classList.contains('hidden')");
      await click('Set up a model', '#model-picker-menu');
      await waitFor("!!document.querySelector('.model-setup-panel')");
      assert.ok(await js("document.documentElement.scrollWidth <= window.innerWidth"), label + ' guide fits viewport');
      await js("document.querySelector('.model-setup-panel [aria-label=Close]').click()");
      if (width <= 768) {
        await js("document.querySelector('.sidebar-settings-btn').click()");
        await waitFor("!!document.querySelector('#view-content.settings-mobile-page .settings-nav-item[data-section=add-models]')");
      } else await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('add-models'))");
      await js("document.querySelector('.settings-nav-item[data-section=add-models]').click()");
      await waitFor("[...document.querySelectorAll('button')].some(b => b.textContent === 'Help me set up a model')");
      await click('Help me set up a model', 'body');
      await waitFor("!!document.querySelector('.model-setup-panel')");
      await js("document.querySelector('.model-setup-panel [aria-label=Close]').click()");
      if (width <= 768) await navigate('chat');
      else await js("document.querySelector('.settings-window button[title=Close]').click()");
      assert.ok(writes.slice(writeIndex).some(w => w.path === '/api/model-setup/sign-in/claude'), label + ' this pass launches Claude');
      assert.ok(writes.slice(writeIndex).some(w => w.path === '/api/model-setup/sign-in/codex'), label + ' this pass launches Codex');
    }
    // A member's first run: personal steps only (welcome, model, vault, finish), no Discord and no Remote Access,
    // no folder questionnaire, and their own Kip in the welcome.
    demoState.isAdmin = false; demoState.empty = false; demoState.setupConnections = [];
    const memberStart = writes.length;
    await js(`(async () => { const overlay=document.getElementById('onboarding-overlay'); overlay.classList.remove('hidden'); const who = await fetch('/api/auth/status').then(r => r.json()); await import('/static/js/onboarding.js').then(m => m.run(overlay, who, () => overlay.classList.add('hidden'))); })()`);
    await waitFor("document.querySelector('.onboarding-card h2')?.textContent.startsWith('Welcome')");
    assert.ok(await js("document.querySelector('.onboarding-card .sub').textContent.includes('your own Kip')"), 'member welcome mentions their own Kip');
    assert.equal(await js("document.querySelectorAll('.onboarding-steps .dot').length"), 4, 'a member has four steps');
    await click('Get Started', '.onboarding-card');
    await waitFor("!!document.querySelector('.onboarding-card [data-setup-kind=claude]')");
    // Signing in to Claude opens Claude Code on this computer and Codex/Antigravity run on it, so without
    // machine access those cards point to an API key or a shared connection; the API key card stays open.
    for (const kind of ['codex', 'antigravity']) {
      assert.ok(await js(`document.querySelector('.onboarding-card [data-setup-kind=${kind}] button').disabled`), `a member without machine access can't start ${kind} here`);
    }
    // Claude: a member already signed in to their own Claude keeps it; otherwise the card is closed and says why.
    assert.ok(await js("(() => { const card = document.querySelector('.onboarding-card [data-setup-kind=claude]'); const text = card.querySelector('.model-setup-card-status').textContent; return /Signed in|Already set up/.test(text) ? !card.querySelector('button').disabled : card.querySelector('button').disabled && /machine access/.test(text); })()"), 'the Claude card: kept when signed in, else closed with the reason');
    assert.ok(await js("!document.querySelector('.onboarding-card [data-setup-kind=api] button').disabled"), 'a member can still add an API key');
    await click('Skip for now', '.onboarding-card');
    await waitFor("document.querySelector('.onboarding-card h2')?.textContent === 'Your vault'");
    assert.ok(await js("![...document.querySelectorAll('.onboarding-card button')].some(b => /Choose Existing|questionnaire/.test(b.textContent))"), 'a member without machine access gets no folder picker or questionnaire');
    await click('Continue', '.onboarding-card');
    await waitFor("document.querySelector('.onboarding-card h2')?.textContent === \"You're set.\"");
    await click('Enter Kairos', '.onboarding-card');
    await waitFor("document.getElementById('onboarding-overlay').classList.contains('hidden')");
    const memberWrites = writes.slice(memberStart).map(w => w.path);
    assert.ok(memberWrites.includes('/api/auth/onboarding-complete'), 'a member finishes through their own route');
    assert.ok(!memberWrites.includes('/api/settings/onboarding-complete'), 'and not the admin one');
  } finally {
    demoState.isAdmin = true;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete demoState[key]; else demoState[key] = value;
    }
    win.setContentSize(1440, 900);
    await js("document.getElementById('onboarding-overlay').classList.add('hidden')");
    await delay(300); writes.splice(setupWrites);
  }
};
