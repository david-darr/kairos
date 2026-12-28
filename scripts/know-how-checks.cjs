// The shared know-how screens (Designs/Know-how), against demo/fixtures.js, in Night and Parchment.
// Run with `ui-smoke.cjs --know-how-only`. The fixtures answer /api/know-how with 404 until demoState.knowHow is set.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, liveBroadcast, base, root }) => {
  let restore = null;
  const folder = process.env.KNOW_HOW_SHOTS || path.join(root, 'data', 'ui-review', 'know-how');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => {
    await js("(document.querySelectorAll('#toast-host > .toast').forEach(t => t.remove()), true)");
    await delay(350);
    fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const themes = [['night', 'night'], ['default', 'parchment']];
  const escape = () => js("((document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)");
  const open = async () => {
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('know-how').then(() => true))");
    await waitFor("!!document.querySelector('.kh-page .kh-header')");
    await delay(300);
  };
  const close = () => js("(document.querySelector('.settings-window .settings-titlebar-btn[title=\"Close\"]')?.click(), true)");
  const click = selector => js(`(document.querySelector(${q(selector)}).click(), true)`);
  const button = text => js(`([...document.querySelectorAll('.kh-page button, .kh-dialog button')].find(b => b.textContent.trim() === ${q(text)}).click(), true)`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");

  try {
    win.setContentSize(1440, 900); await delay(400);

    // -- feature off: no page ---------------------------------------------------------------------------------------
    delete demoState.knowHow;
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('appearance').then(() => true))");
    await delay(500);
    assert.equal(await js("!!document.querySelector('#settings-nav [data-section=\"know-how\"]')"), false, 'off: no Know-how page');
    await close();

    for (const [mode, look] of themes) {
      await setTheme(mode);
      // -- off for the person ---------------------------------------------------------------------------------------
      demoState.knowHow = { on: false };
      await open();
      const ids = await js("[...document.querySelectorAll('#settings-nav .settings-nav-item')].map(n => n.dataset.section)");
      assert.equal(ids[ids.indexOf('standing-rules') + 1] === 'know-how' || ids.includes('know-how'), true, 'the page is listed');
      assert.equal(await text('#settings-nav [data-section="know-how"] .settings-nav-value'), 'Off', 'the row says Off');
      assert.equal(await js("!!document.querySelector('.kh-keys')"), false, 'off: no top buttons');
      await shot(`01-off-${look}`);
      await button('Turn on');
      await waitFor("document.querySelectorAll('.kh-row').length > 0");

      // -- the list and the open card -------------------------------------------------------------------------------
      assert.equal(await text('#settings-nav [data-section="know-how"] .settings-nav-value'), '2', 'the row counts the waiting cards');
      assert.deepEqual(await js("[...document.querySelectorAll('.kh-filters b')].map(n => n.textContent)"), ['9', '2', '6', '1', '3']);
      await click('.kh-row[data-card="k3"]');
      await waitFor("!!document.querySelector('.kh-page > .kh-card .kh-card-foot')");
      assert.match(await text('.kh-page > .kh-card'), /Every chat and bot.*Open the chat.*Worked.*12 times.*Files, Email/s);
      await shot(`main-${look}`);
      await escape();
      await waitFor("!document.querySelector('.kh-page > .kh-card')");
      assert.ok(await js("document.activeElement?.dataset.card === 'k3'"), 'Escape closes the card and returns to its row');
      assert.ok(await js("!!document.querySelector('.kh-page')"), 'Settings stays open');
      await shot(`page-list-${look}`);

      // -- search ---------------------------------------------------------------------------------------------------
      const search = value => js(`(() => { const i = document.querySelector('.kh-search input'); i.value = ${q(value)}; i.dispatchEvent(new Event('input')); return true; })()`);
      await search('publish');
      assert.equal(await js("document.querySelectorAll('.kh-row').length"), 1);
      await shot(`03-search-${look}`);
      await search('passport photo');
      assert.match(await text('.kh-nomatch'), /Nothing found/);
      await shot(`03-nomatch-${look}`);
      await button('Clear');

      // -- waiting, private, failed, corrected, retired -------------------------------------------------------------
      for (const [id, name, pattern] of [['k1', '04-waiting', /Waiting for your OK.*Approve/s], ['k9', '05-private', /Only Archivist uses this.*Change/s],
        ['k5', '07-failed', /It didn’t work last time/], ['k6', '07-corrected', /You corrected this last time.*You corrected an earlier run: keep/s]]) {
        await click(id === 'k1' ? '.kh-row[data-card="k1"] .kh-row-hit' : `.kh-row[data-card="${id}"]`);
        await waitFor(`document.querySelector('.kh-page .kh-card-title')?.textContent === document.querySelector('[data-card="${id}"] .kh-row-title').textContent`);
        assert.match(await text('.kh-page > .kh-card'), pattern, name);
        await shot(`${name}-${look}`);
      }
      await escape();
      await js("(document.querySelector('.kh-filters [data-filter=\"retired\"]').click(), true)");
      await click('.kh-row[data-card="k10"]');
      await waitFor("!!document.querySelector('.kh-page > .kh-card')");
      assert.match(await text('.kh-page > .kh-card'), /Kept here, but nothing uses it.*Restore/s);
      await shot(`06-retired-${look}`);
      await escape();
      await js("(document.querySelector('.kh-filters [data-filter=\"all\"]').click(), true)");

      // -- approving a card that joins one already there -------------------------------------------------------------
      demoState.knowHow.mergeInto = 'k3';
      await click('.kh-row[data-card="k2"] .kh-row-hit');
      await button('Approve');
      await waitFor("document.querySelector('.kh-page .kh-card-title')?.textContent === 'Publish the newsletter'");
      assert.match(await text('#toast-host'), /Approved, and added to a card you already had/);
      await shot(`04-merged-${look}`);

      // -- edit, and a save that lost the race -----------------------------------------------------------------------
      await button('Edit');
      await shot(`08-edit-${look}`);
      demoState.knowHow.conflict = { steps: ['Open the draft in the newsletter folder', 'Run the spelling check', 'Open every link once', 'Schedule it for Thursday at 9:00'] };
      await js(`(() => { const i = document.querySelector('[aria-label="Step 4"]'); i.value = 'Schedule it for Tuesday at 10:00'; i.dispatchEvent(new Event('input')); return true; })()`);
      await button('Save');
      await waitFor("!!document.querySelector('.kh-now')");
      assert.match(await text('.kh-page > .kh-card'), /Step 4 is different now.*Now: Schedule it for Thursday at 9:00.*Keep the new one.*Save mine/s);
      await shot(`08-changed-${look}`);
      await button('Save mine');
      await waitFor("!document.querySelector('.kh-editing')");
      assert.equal(demoState.knowHow.cards.find(c => c.id === 'k3').steps[3], 'Schedule it for Tuesday at 10:00');
      await escape();

      // -- write a card ----------------------------------------------------------------------------------------------
      await button('Write a card');
      await js(`(() => { const set = (label, value) => { const i = document.querySelector('[aria-label="' + label + '"]'); i.value = value; i.dispatchEvent(new Event('input')); };
        set('Title', 'Water the plants'); set('Step 1', 'Fill the can'); return true; })()`);
      await shot(`write-${look}`);
      await button('Save');
      await waitFor("!document.querySelector('.kh-editing') && !!document.querySelector('.kh-page .kh-card-title')");
      assert.equal(await text('.kh-page .kh-card-title'), 'Water the plants');
      await escape();

      // -- the More menu and both forget dialogs ----------------------------------------------------------------------
      await click('.kh-more');
      assert.match(await text('.kh-menu'), /Learn from finished work.*Export all cards.*Forget everything/s);
      await shot(`09-more-${look}`);
      await js("([...document.querySelectorAll('.kh-menu button')].find(b => b.textContent === 'Forget everything').click(), true)");
      await waitFor("!!document.querySelector('.kh-dialog')");
      await shot(`09-forget-all-${look}`);
      await button('Cancel');
      await click('.kh-row[data-card="k5"]');
      await button('Forget');
      await waitFor("!!document.querySelector('.kh-dialog')");
      assert.equal(await js("document.activeElement?.textContent"), 'Cancel', 'Cancel is focused');
      await shot(`09-forget-${look}`);
      await js("([...document.querySelectorAll('.kh-dialog button')].find(b => b.textContent === 'Forget').click(), true)");
      await waitFor("!document.querySelector('.kh-row[data-card=\"k5\"]')");

      // -- no helper model, and nothing yet ---------------------------------------------------------------------------
      await close();
      demoState.knowHow = { helper: false };
      await open();
      assert.match(await text('.kh-page'), /Nothing new is being learned.*Choose a model/s);
      await shot(`10-no-helper-${look}`);
      await close();
      // -- no model connected: the builders keep what was typed, open the guide and take the new model -------------------
      demoState.empty = true; demoState.setupConnections = [];
      await js("(window.__host = document.createElement('div'), document.body.append(window.__host), import('/static/js/builderBrief.js').then(m => m.renderBuilderBrief(window.__host, 'skill', null)))");
      await waitFor("[...window.__host.querySelectorAll('button')].some(b => b.textContent === 'Connect a model')");
      assert.equal(await js("window.__host.querySelector('.tab-build-build-btn').disabled"), true, 'nothing to build with yet');
      await js("(window.__host.querySelector('textarea').value = 'Kept', [...window.__host.querySelectorAll('button')].find(b => b.textContent === 'Connect a model').click(), true)");
      await waitFor("!!document.querySelector('.model-setup-panel [data-model-setup]')");
      await js("(document.querySelector('.model-setup-panel').closest('.panel-dialog, .modal-backdrop, dialog') || document).querySelector('[aria-label^=\"Close\"]').click()");
      await waitFor("!document.querySelector('.model-setup-panel')");
      assert.equal(await js("window.__host.querySelector('textarea').value"), 'Kept');
      await js("(window.__host.remove(), true)");
      demoState.empty = false;

      // -- no model connected at all: the page asks for one and opens the guide ------------------------------------------
      demoState.knowHow = { helper: false, learner: 'connect' };
      await open();
      assert.match(await text('.kh-page'), /Connect a model.*Any one will do/s);
      await shot(`10-no-model-${look}`);
      await js("([...document.querySelectorAll('.kh-page button')].find(b => b.textContent === 'Connect a model').click(), true)");
      await waitFor("!!document.querySelector('.model-setup-panel [data-model-setup]')");
      await js("(document.querySelector('.model-setup-panel').closest('.panel-dialog, .modal-backdrop, dialog') || document).querySelector('[aria-label^=\"Close\"]').click()");
      await waitFor("!document.querySelector('.model-setup-panel')");
      await close();
      // -- only an API key can write the cards: the page says that it costs money, on and off ----------------------------
      demoState.knowHow = { paidKey: true };
      await open();
      assert.match(await text('.kh-page'), /Learning uses your API key.*It costs money: at most 20 short requests a day/s);
      await shot(`11-paid-key-${look}`);
      await close();
      // -- turned on with a sign-in that is gone since: it waits, and asks before the key is used --------------------------
      demoState.knowHow = { paidKey: true, askKey: true };
      await open();
      assert.match(await text('.kh-page'), /Learning is waiting for you.*Only your API key can do it now, and that costs money/s);
      await shot(`11-asks-for-key-${look}`);
      await js("([...document.querySelectorAll('.kh-callout button')].find(b => b.textContent === 'Use the key').click(), true)");
      await waitFor("/Learning uses your API key/.test(document.querySelector('.kh-page').textContent)");
      assert.equal(demoState.knowHow.askKey, false);
      await close();
      demoState.knowHow = { paidKey: true, on: false };
      await open();
      assert.match(await text('.kh-page'), /Learning uses your API key, which costs money\./);
      await close();
      demoState.knowHow = { cards: [] };
      await open();
      assert.doesNotMatch(await text('.kh-page'), /costs? money/i);
      assert.match(await text('.kh-page'), /Nothing learned yet/);
      await shot(`02-empty-${look}`);
      await close();

      // -- narrow ----------------------------------------------------------------------------------------------------
      demoState.knowHow = {};
      win.setContentSize(940, 860); await delay(400);
      await open();
      assert.ok(await js("!!document.querySelector('.kh-fold') && getComputedStyle(document.querySelector('.kh-fold')).display !== 'none'"), 'narrow: the list folds behind a button');
      await shot(`page-narrow-${look}`);
      await click('.kh-row[data-card="k3"]');
      await waitFor("!!document.querySelector('.kh-over .kh-card')");
      await shot(`page-narrow-open-${look}`);
      await click('.kh-dim');
      await waitFor("!document.querySelector('.kh-page > .kh-card')");
      await close();
      win.setContentSize(1440, 900); await delay(400);

      // -- a chat says nothing about learning ----------------------------------------------------------------------------
      // Cards learned in this very chat, waiting, updated and new: nothing of them shows here, at any width.
      demoState.knowHow = {};
      await js("fetch('/api/know-how').then(() => true)");
      const taught = demoState.knowHow.cards.filter(card => ['k1', 'k3', 'k4'].includes(card.id));
      for (const card of taught) card.source = { ...card.source, kind: 'chat', ref: 's1' };
      taught.find(card => card.id === 'k3').revision = 2;
      await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: 's1' } })), true)");
      await waitFor("!!document.querySelector('#chat-messages > .msg.assistant')");
      liveBroadcast({ type: 'know_how', sessionId: 's1', replyKey: '1', cardId: 'k3', kind: 'updated' });
      await delay(800);
      for (const width of [1440, 560]) {
        win.setContentSize(width, 900); await delay(400);
        // Anything of know-how that is on screen (a closed Settings window keeps its hidden parts).
        assert.equal(await js("[...document.querySelectorAll('[class*=\"kh-\"]')].filter(n => n.checkVisibility()).map(n => n.getAttribute('class')).slice(0, 5).join()"), '', `nothing of know-how is in the chat at ${width}`);
        const said = await js("document.querySelector('#chat-messages').textContent + (document.querySelector('.toast, #toast-root')?.textContent || '')");
        for (const word of ['Learned', 'Needs your OK', 'Updated:', ...taught.map(card => card.title)]) assert.ok(!said.includes(word), `the chat does not say "${word}"`);
      }
      await shot(`chat-quiet-${look}`);
      win.setContentSize(1440, 900); await delay(400);
    }

    // -- the bot's Learning row ------------------------------------------------------------------------------------------
    restore = await require('./bots-check-support.cjs').isolateBotsCheck({ js, demoState }, { botsChat: undefined });
    demoState.knowHow = {};
    demoState.botsLive = true;
    demoState.botsSectionModules = ['Skills', 'SkillLibrary'];
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    for (const [id, name] of [['b-pia', 'Pia'], ['b-nora', 'Nora']]) {
      const found = demoState.botsCore.agents.find(a => a.id === id);
      const bot = { ...demoState.botsCore.agents[0], id, name, enabled: true, hidden: false, needs_you: 0, status: 'idle' };
      if (found) Object.assign(found, bot); else demoState.botsCore.agents.push(bot);
    }
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    await navigate('botsShell', { agentId: 'b-pia', section: 'access' });
    const row = '.bv-ac [data-row="learning"]';
    await waitFor(`!!document.querySelector('${row}')`);
    const line = () => text(`${row} .bv-row-detail`);
    assert.equal(await line(), 'What Pia learns helps every chat and bot.');
    for (const [theme, look] of themes) {
      await setTheme(theme);
      for (const [mode, said] of [['private', 'Pia uses shared know-how, but keeps what it learns to itself.'], ['off', 'Pia learns nothing and uses no know-how.'], ['shared', 'What Pia learns helps every chat and bot.']]) {
        await click(`${row} [data-mode="${mode}"]`);
        await waitFor(`document.querySelector('${row} [data-mode="${mode}"]').getAttribute('aria-checked') === 'true'`);
        assert.equal(await line(), said);
        for (let tries = 0; tries < 40 && demoState.knowHow.modes?.['b-pia'] !== mode; tries++) await delay(100);
        assert.equal(demoState.knowHow.modes?.['b-pia'], mode, 'saved at once');
        await js(`(document.querySelector('${row}').scrollIntoView({ block: 'center' }), true)`);
        await shot(`bot-${mode}-${look}`);
      }
    }
    // -- sharing a skill, in its side card ---------------------------------------------------------------------------------
    const skill = name => ({ name, description: 'Writes short picture captions in one voice.', skill_md: `---\nname: ${name}\ndescription: Writes short picture captions in one voice.\n---\nKeep it short.`,
      references: {}, tags: [], sha256: 'a'.repeat(64), reviewed_sha256: 'a'.repeat(64), warnings: [], storage_revision: 'rev-1', enabled: true, retired: false,
      changed_after_review: false, source: 'learned:task', origin: 'private', skipped_files: [], imported_at: Date.now() / 1000 });
    demoState.botsSkills = { counter: 2, library: {}, assignments: { revision: 0, every: [], bots: {} }, shares: [],
      bots: { 'b-pia': { skills: { 'caption-writer': skill('caption-writer') }, requests: [], receipts: {}, settings: { enabled: true, steps: 10, sharing: 'ask' } } } };
    const card = '.bv-card.side-panel';
    const openSkills = async () => {
      await navigate('botsShell', { agentId: 'b-nora', section: 'chat' });
      await delay(300);
      await navigate('botsShell', { agentId: 'b-pia', section: 'access' });
      await waitFor("!!document.querySelector('.bv-ac .bv-ac-links [data-section=\"skills\"]')");
      await click('.bv-ac .bv-ac-links [data-section="skills"]');
      await waitFor(`!!document.querySelector('${card} [data-skill="caption-writer"] .bots-skill-main, ${card} .kh-share-waiting')`);
    };
    const toShare = async () => {
      await click(`${card} [data-skill="caption-writer"] .bots-skill-main`);
      await waitFor(`[...document.querySelectorAll('${card} .bots-skill-card-actions button')].some(b => b.textContent.trim() === 'Share')`);
      await js(`([...document.querySelectorAll('${card} .bots-skill-card-actions button')].find(b => b.textContent.trim() === 'Share').click(), true)`);
      await waitFor(`!!document.querySelector('${card} .kh-share')`);
    };
    const pick = label => js(`([...document.querySelectorAll('${card} .kh-share button')].find(b => b.textContent.trim() === ${q(label)}).click(), true)`);
    for (const [theme, look] of themes) {
      await setTheme(theme);
      demoState.knowHow = {};
      await openSkills();
      await toShare();
      assert.equal(await text(`${card} .sp-title`), '/caption-writer');
      assert.match(await text(`${card} .kh-share`), /Learned by Pia.*On.*Share with.*Every bot.*Skill library only/s);
      assert.equal(await js(`document.querySelector('${card} [data-audience="every"]').getAttribute('aria-checked')`), 'true', 'every bot is the default');
      await shot(`share-choose-${look}`);
      await click(`${card} [data-audience="library"]`);
      await pick('Share');
      await waitFor(`!!document.querySelector('${card} .kh-share-said')`);
      assert.match(await text(`${card} .kh-share-said`), /In the library\. No bot has it yet.*Every bot.*Pick a bot/s);
      assert.equal(await js(`!!document.querySelector('${card} .kh-share-tick')`), false, 'nobody has it yet: no tick');
      await shot(`share-library-${look}`);
      await click(`${card} .kh-share-again .is-gold`);
      await waitFor(`!!document.querySelector('${card} .kh-share-tick')`);
      assert.equal(await text(`${card} .kh-share-said`), 'Shared with every bot.');
      assert.equal(demoState.knowHow.shared.map(row => row.audience).join(), 'library,every');
      await shot(`share-every-${look}`);
      await click(`${card} .sp-back`);
      await waitFor(`!!document.querySelector('${card} [data-skill="caption-writer"]')`);
      assert.equal(await text(`${card} .sp-title`), 'Skills');

      demoState.knowHow = { shares: [{ id: 'sh1', bot_id: 'b-pia', name: 'caption-writer', audience: 'every' }] };
      await openSkills();
      await click(`${card} .kh-share-waiting`);
      await waitFor(`!!document.querySelector('${card} .kh-share-ask')`);
      assert.match(await text(`${card} .kh-share`), /Pia wants to share this.*With every bot\. Read it first if you like\..*Read the skill.*Don’t share.*Share with every bot/s);
      await shot(`share-ask-${look}`);
      await pick('Read the skill');
      await waitFor(`(document.querySelector('${card} .kh-share')?.textContent || '').includes('Keep it short.')`);
      await pick(look === 'night' ? 'Share with every bot' : 'Don’t share');
      await waitFor(look === 'night' ? `!!document.querySelector('${card} .kh-share-tick')` : `!document.querySelector('${card} .kh-share') && !document.querySelector('${card} .kh-share-waiting')`);
      assert.deepEqual(demoState.knowHow.answered, [{ id: 'sh1', action: look === 'night' ? 'approve' : 'deny' }]);
    }
    // Know-how off: the skill offers no sharing card.
    demoState.knowHow = { on: false };
    await openSkills();
    await click(`${card} [data-skill="caption-writer"] .bots-skill-main`);
    await waitFor(`!!document.querySelector('${card} .bots-skill-card-actions')`);
    assert.equal(await js(`[...document.querySelectorAll('${card} .bots-skill-card-actions button')].some(b => b.textContent.trim() === 'Share')`), false);

    // Know-how off for this person: no row.
    demoState.knowHow = { on: false };
    await navigate('botsShell', { agentId: 'b-nora', section: 'access' });
    await waitFor("!!document.querySelector('.bv-ac [data-row=\"approvals\"]')");
    await delay(500);
    assert.equal(await js(`document.querySelectorAll('${row}').length`), 0);
  } finally {
    await restore?.();
    delete demoState.botsLive;
    delete demoState.knowHow;
    delete demoState.hostFeatures?.bots_redesign;
    delete demoState.botsSkills;
    delete demoState.botsSectionModules;
    await setTheme(startTheme);
    win.setContentSize(1440, 900);
    // Leave the app as it was found: a fresh page with no host features of this check's own.
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
  }
};
