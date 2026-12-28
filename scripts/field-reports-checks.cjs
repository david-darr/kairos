// The 2.4.0 field-report screens (Designs/Field reports/spec.md), against demo/fixtures.js, in Night and Parchment.
// Run with `ui-smoke.cjs --field-reports-only`. Every screen is behind an off-by-default host feature: the fixtures
// answer /api/field/* with 404 until demoState.fieldReports names the features that are on.
//
//   off      with every feature off, Settings lists no Standing rules page.
//   rules    Settings > General > Standing rules, first in General: one row per rule or correction with its kind and
//            where it came from; click the text to edit in place (Enter saves, Esc cancels); × removes at once with
//            "Rule removed · Undo", and Undo brings it back where it was; Add puts a typed rule last; the empty state
//            and the note under the group.
//   chips    Settings > Models and connections: a chip per connection before its buttons: "Signed out" (red) with a
//            gold Sign in that runs that connection's own sign-in, "92% used · resets 16:40" (gold), "Working"
//            (green); the note "Kip (or his given name) also tells you…"; with the feature off, no chip and no note.
//   emails   Bots > Automations: the switch's third section "Scheduled emails" only while email_batches is on; one card
//            per batch (title, "From … · bot · 3 of 8 sent · next …", Cancel the rest only while something is pending),
//            five rows then "n more pending · Show all", a pill per state, × on pending rows only; Cancel the rest asks
//            ("Keep sending" / "Cancel 5 emails") and cancels; × cancels one at once with Undo, which brings it back;
//            the empty state; a narrow window.
//   paused   Bots > Automations: a routine that could not reach what it needs reads "Paused · 2 things to fix" with
//            its switch off; its details open on the card (a line and a fix button per problem, what passed with a
//            tick) and a Check again button; turning it on springs back; Check again once fixed turns it on.
//   key      what would start by itself on an API key nobody chose for it waits: the same card, in plain words, on a task, on the
//            work board and on a bot's routine ("Paused · needs your OK"); one Allow, on the board, lets all three go; narrow too.
//   failed   Tasks: a plain task whose run failed: the red "Failed 07:00 · trying again 07:30" under its name; the card
//            (eyebrow, cause, "Got this far", the retry line with Don't retry, Try now) in place of the bare error;
//            Don't retry clears the retry; a narrow window. (The server writes these fields only while the feature is on.)
//   handoff  Chats: a chat that continued in a new one ends on "This chat got long, so it continues in a new one" with
//            Open; the new chat starts with the summary card ("Continued from <old> · 214 messages", Where we are, the
//            files, Hide/Show); when the open chat hands off, it moves to the new one with "Moved to a new chat, with a
//            summary · Back to the old one".
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.FIELD_REPORTS_SHOTS || path.join(root, 'data', 'ui-review', 'field-reports');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async (name, { keepToasts = false } = {}) => { if (!keepToasts) await js("(document.querySelectorAll('#toast-host > .toast:not(.field-undo-toast)').forEach(t => t.remove()), true)"); await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const closeSettings = () => js("(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)");
  const openSettings = async section => {
    await js(`import('/static/js/views/settings.js').then(m => m.openSettingsWindow(${q(section)}).then(() => true))`);
    await waitFor("!!document.querySelector('#settings-content .set-page')");
  };
  const navIds = () => js("[...document.querySelectorAll('#settings-nav .settings-nav-item')].map(n => n.dataset.section)");

  const featuresBefore = demoState.hostFeatures;
  try {
    win.setContentSize(1440, 900); await delay(400);

    // -- off -------------------------------------------------------------------------------------------------------
    demoState.fieldReports = [];
    await openSettings('appearance');
    assert.ok(!(await navIds()).includes('standing-rules'), 'off: no Standing rules page');
    await closeSettings();

    // -- rules -----------------------------------------------------------------------------------------------------
    demoState.fieldReports = ['standing_rules'];
    delete demoState.fieldRules;
    await openSettings('standing-rules');
    const ids = await navIds();
    assert.equal(ids[ids.indexOf('standing-rules') + 1], 'appearance', 'rules: first in General, before Appearance');
    await waitFor("document.querySelectorAll('.standing-rule-row').length === 4");
    const rows = () => js("[...document.querySelectorAll('.standing-rule-row')].map(r => ({ text: r.querySelector('.standing-rule-text')?.textContent, meta: r.querySelector('.set-row-description')?.textContent }))");
    const first = await rows();
    assert.match(first[0].meta, /^Rule · added in a chat, \d+ \w+/, 'rules: kind and where it came from');
    assert.match(first[1].meta, /^Correction · from a correction, /, 'rules: a correction says so');
    assert.match(first[3].meta, /^Rule · added here, /, 'rules: one added here');
    assert.ok(await js("document.querySelector('.standing-rules-panel').textContent.includes('Every chat and call starts with these.')"), 'rules: the note under the group');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`rules-${look}`); }

    // Edit in place: Enter saves, Escape cancels.
    await js("document.querySelector('.standing-rule-row[data-rule-id=\"r3\"] .standing-rule-text').click()");
    await waitFor("document.activeElement?.classList.contains('standing-rule-edit')");
    await js(`(() => { const i = document.activeElement; i.value = 'Keep replies short.'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await waitFor("document.querySelector('.standing-rule-row[data-rule-id=\"r3\"] .standing-rule-text')?.textContent === 'Keep replies short.'");
    await js("document.querySelector('.standing-rule-row[data-rule-id=\"r3\"] .standing-rule-text').click()");
    await waitFor("document.activeElement?.classList.contains('standing-rule-edit')");
    await js(`(() => { const i = document.activeElement; i.value = 'Something else'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
    await waitFor("document.querySelector('.standing-rule-row[data-rule-id=\"r3\"] .standing-rule-text')?.textContent === 'Keep replies short.'");
    assert.ok(await js("!!document.querySelector('#settings-content')"), 'rules: Escape in the field leaves Settings open');

    // Remove at once, with Undo.
    await js("document.querySelector('.standing-rule-row[data-rule-id=\"r3\"] .standing-rule-remove').click()");
    await waitFor("document.querySelectorAll('.standing-rule-row').length === 3 && !!document.querySelector('.field-undo-toast')");
    assert.match(await js("document.querySelector('.field-undo-toast').textContent"), /^Rule removed\s*Undo$/, 'rules: the toast reads "Rule removed · Undo"');
    await shot('rules-removed-night');
    await js("document.querySelector('.field-undo-action').click()");
    await waitFor("document.querySelectorAll('.standing-rule-row').length === 4");
    assert.deepEqual((await rows()).map(r => r.text)[2], 'Keep replies short.', 'rules: Undo puts it back where it was');

    // Add.
    await js(`(() => { const i = document.querySelector('.standing-rule-input'); i.value = 'Use metric units'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await waitFor("document.querySelectorAll('.standing-rule-row').length === 5");
    const added = (await rows())[4];
    assert.equal(added.text, 'Use metric units', 'rules: a typed rule goes last');
    assert.match(added.meta, /^Rule · added here, /, 'rules: and says it was added here');

    // Empty.
    demoState.fieldRules = [];
    await openSettings('standing-rules');
    await waitFor("!!document.querySelector('.standing-rules-panel .set-empty')");
    assert.match(await js("document.querySelector('.standing-rules-panel .set-empty').textContent"), /^No standing rules yet\./, 'rules: the empty state');
    await closeSettings();

    // -- chips -----------------------------------------------------------------------------------------------------
    const chips = () => js("[...document.querySelectorAll('.model-row')].map(r => ({ id: r.dataset.endpoint, chip: r.querySelector('.connection-chip')?.textContent || '', state: r.querySelector('.connection-chip')?.dataset.state || '', signIn: !!r.querySelector('.connection-sign-in'), firstControl: r.querySelector('.set-row-control')?.firstElementChild?.className || '' }))");
    demoState.fieldReports = [];
    await openSettings('added-models');
    await waitFor("document.querySelectorAll('.model-row').length === 3");
    assert.ok((await chips()).every(c => !c.chip), 'chips off: no chip');
    assert.ok(!(await js("!!document.querySelector('.connection-chips-note')")), 'chips off: no note');
    await closeSettings();
    demoState.fieldReports = ['limit_watch'];
    demoState.signIns = [
      { id: 'first', kind: 'claude', name: 'Personal', first: true, endpoint_ids: ['m1'], signed_in: false, email: 'alex@example.com', plan: 'Max', organization: null },
      { id: 'first', kind: 'codex', name: 'First sign-in', first: true, endpoint_ids: ['m2'], signed_in: true, email: 'alex@example.com', plan: 'Plus', organization: null }];
    await openSettings('added-models');
    await waitFor("document.querySelectorAll('.model-row .connection-chip').length === 3");
    const got = Object.fromEntries((await chips()).map(c => [c.id, c]));
    assert.equal(got.m1.chip, 'Signed out'); assert.ok(got.m1.signIn, 'chips: signed out has Sign in');
    assert.match(got.m2.chip, /^92% used · resets \d{1,2}:\d\d( ?[AP]M)?$/, 'chips: near the limit with its reset');
    assert.equal(got.m3.chip, 'Working');
    assert.ok(!got.m2.signIn && !got.m3.signIn, 'chips: Sign in only when signed out');
    assert.match(got.m1.firstControl, /connection-chip/, 'chips: the chip comes first, before the buttons');
    // The note calls Kip by the name the person gave him, "Kip" while he has none (kipCompanion.js calledKip, since F130). What he is called comes
    // from the server's own answer, not from the page's function, so a note with the wrong name fails.
    const called = await js("fetch('/api/front-desk/companion').then(r => r.ok ? r.json() : null).then(k => k && k.named ? k.display_name : 'Kip')");
    await waitFor(`(document.querySelector('.connection-chips-note')?.textContent || '').startsWith(${JSON.stringify(called + ' ')})`);
    assert.equal(await js("document.querySelector('.connection-chips-note').textContent"), `${called} also tells you in a message when one is signed out or close to its limit.`, 'chips: the note');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await js("document.querySelector('.model-row')?.scrollIntoView({ block: 'center' })");
      await shot(`models-${look}`);
    }
    // Sign in runs that connection's own sign-in (the Claude row's Sign in, not Codex's).
    const posts = await js(`(() => { window.__fieldPosts = []; const real = window.fetch; window.__fieldRealFetch = real;
      window.fetch = (input, options = {}) => { const url = String(input && input.url || input); if ((options.method || 'GET') === 'POST') window.__fieldPosts.push(url); return real(input, options); };
      document.querySelector('.model-row[data-endpoint="m1"] .connection-sign-in').click(); return true; })()`);
    assert.ok(posts);
    await waitFor("window.__fieldPosts.some(u => u.includes('/api/model-sign-ins/claude/first/sign-in'))", 8000);
    await js("(window.fetch = window.__fieldRealFetch, true)");
    await closeSettings();

    // -- emails ----------------------------------------------------------------------------------------------------
    const openAutomations = async () => {
      await navigate('botsAutomations', {});
      await waitFor("!!document.querySelector('.bots-auto-mode')");
    };
    const modes = () => js("[...document.querySelectorAll('.bots-auto-mode button')].map(b => b.textContent)");
    demoState.fieldReports = [];
    await openAutomations();
    assert.deepEqual(await modes(), ['List', 'Calendar'], 'emails off: two sections');
    demoState.fieldReports = ['email_batches'];
    delete demoState.fieldBatches;
    await js("import('/static/js/fieldFeatures.js').then(m => (m.fieldFeatures({ fresh: true }), true))");
    await navigate('home', {}); await delay(300);
    await openAutomations();
    assert.deepEqual(await modes(), ['List', 'Calendar', 'Scheduled emails'], 'emails on: a third section');
    await js("[...document.querySelectorAll('.bots-auto-mode button')].find(b => b.textContent === 'Scheduled emails').click()");
    await waitFor("document.querySelectorAll('.email-batch').length === 2");
    const card = id => js(`(() => { const c = document.querySelector('.email-batch[data-batch="${id}"]');
      return { title: c.querySelector('.email-batch-title').textContent, line: c.querySelector('.email-batch-line').textContent,
        cancel: !!c.querySelector('.email-batch-cancel'), rows: [...c.querySelectorAll('.email-batch-row')].map(r => ({ to: r.querySelector('.email-batch-to').textContent,
        when: r.querySelector('.email-batch-when').textContent, pill: r.querySelector('.email-batch-pill').textContent, x: !!r.querySelector('.email-batch-x') })),
        more: c.querySelector('.email-batch-more')?.textContent || '' }; })()`);
    let b1 = await card('b1');
    assert.equal(b1.title, 'You’re invited: open day, 10 January', 'emails: one subject is the title');
    assert.equal(b1.line.split(' · ')[1], called, 'emails: a batch of Kip\'s names him as the person does');
    assert.match(b1.line.replace(` · ${called} · `, ' · Kip · '), /^From hello@workshop\.example · Kip · 2 of 8 sent · next \d{1,2}:\d\d( ?[AP]M)?$/, 'emails: the batch line');
    assert.ok(b1.cancel, 'emails: Cancel the rest while pending');
    assert.equal(b1.rows.length, 5, 'emails: five rows first');
    assert.deepEqual(b1.rows.map(r => r.pill), ['Sent', 'Sent', 'Not sure', 'Pending', 'Pending']);
    assert.deepEqual(b1.rows.slice(0, 2).map(r => r.to), ['ana@example.org', 'ben@example.org · Cc desk@example.org'], 'emails: everyone on it is named');
    assert.match(b1.rows[0].when, /^Sent \d{1,2}:\d\d( ?[AP]M)?$/, 'emails: a sent row says when');
    assert.deepEqual(b1.rows.map(r => r.x), [false, false, false, true, true], 'emails: × on pending rows only');
    assert.equal(b1.more, '3 more pending · Show all');
    const b2 = await card('b2');
    assert.equal(b2.title, 'Emails from Scout', 'emails: different subjects: the bot names it');
    assert.match(b2.line, /^From billing@workshop\.example · Scout · 1 of 3 sent · finished \d{1,2}:\d\d( ?[AP]M)?$/);
    assert.ok(!b2.cancel, 'emails: nothing pending, no Cancel the rest');
    assert.deepEqual(b2.rows.map(r => r.pill), ['Sent', 'Failed', 'Skipped']);
    assert.match(await js("document.querySelector('.email-batches-note').textContent"), /^“Not sure” means the mail server didn’t confirm\./);
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`emails-${look}`); }

    // Show all.
    await js("document.querySelector('.email-batch[data-batch=\"b1\"] .email-batch-show').click()");
    await waitFor("document.querySelectorAll('.email-batch[data-batch=\"b1\"] .email-batch-row').length === 8");
    // One recipient: at once, with Undo.
    await js("document.querySelector('.email-batch[data-batch=\"b1\"] .email-batch-row[data-status=\"pending\"] .email-batch-x').click()");
    await waitFor("!!document.querySelector('.field-undo-toast') && document.querySelectorAll('.email-batch[data-batch=\"b1\"] .email-batch-row[data-status=\"cancelled\"]').length === 1");
    assert.match(await js("document.querySelector('.field-undo-toast').textContent"), /^Cancelled the email to dev@example\.org\s*Undo$/);
    await js("document.querySelector('.field-undo-action').click()");
    await waitFor("document.querySelectorAll('.email-batch[data-batch=\"b1\"] .email-batch-row[data-status=\"cancelled\"]').length === 0");
    // Cancel the rest: asks first.
    await js("document.querySelector('.email-batch[data-batch=\"b1\"] .email-batch-cancel').click()");
    await waitFor("!!document.querySelector('.confirm-panel')");
    const ask = await js("(() => { const p = document.querySelector('.confirm-panel'); return { text: p.textContent, buttons: [...p.querySelectorAll('button')].map(b => b.textContent) }; })()");
    assert.match(ask.text, /Cancel the rest of this batch\?/);
    assert.match(ask.text, /5 emails that haven’t gone out will not be sent\. The 2 already sent stay sent\./);
    assert.ok(ask.buttons.includes('Keep sending') && ask.buttons.includes('Cancel 5 emails'), 'emails: Keep sending and Cancel 5 emails');
    await shot('emails-cancel-night');
    await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel 5 emails').click()");
    await waitFor("document.querySelectorAll('.email-batch[data-batch=\"b1\"] .email-batch-row[data-status=\"cancelled\"]').length === 5");
    assert.ok(!(await card('b1')).cancel, 'emails: nothing left to cancel');
    // Narrow.
    win.setContentSize(390, 844); await delay(600);
    await shot('emails-narrow-night');
    const overflow = await js("[...document.querySelectorAll('.email-batch-row')].some(r => r.scrollWidth > r.clientWidth + 1)");
    assert.ok(!overflow, 'emails narrow: no row overflows');
    win.setContentSize(1440, 900); await delay(400);
    // Empty.
    demoState.fieldBatches = [];
    await js("[...document.querySelectorAll('.bots-auto-mode button')].find(b => b.textContent === 'List').click()");
    await js("[...document.querySelectorAll('.bots-auto-mode button')].find(b => b.textContent === 'Scheduled emails').click()");
    await waitFor("!!document.querySelector('.email-batches-empty')");
    assert.match(await js("document.querySelector('.email-batches-empty').textContent"), /^No emails waiting\./);
    await js("[...document.querySelectorAll('.bots-auto-mode button')].find(b => b.textContent === 'List').click()");

    // -- paused ----------------------------------------------------------------------------------------------------
    demoState.fieldReports = ['routine_access_check'];
    // On the page that ships, then on the one before it (bots_redesign off): the same words, the same switch, the same card.
    for (const page of ['drawn', 'before']) {
    const old = page === 'before', SWITCH = old ? '.bots-switch' : '.bv-switch', WORD = old ? '.bots-auto-status' : '.bv-rt-next';
    demoState.hostFeatures = { ...(featuresBefore || {}), bots_redesign: !old };
    delete demoState.fieldRoutinesFixed; demoState.fieldRoutines = true;
    await navigate('home', {}); await delay(300);
    await js("import('/static/js/botsRedesign.js').then(m => { m.forgetBotsRedesign(); return m.botsRedesignReady(); })");
    await openAutomations();
    await js("[...document.querySelectorAll('.bots-auto-mode button')].find(b => b.textContent === 'List').click()");
    const pausedRow = '.bots-auto-row[data-key="routine:rt-invoice"]';
    await waitFor(`!!document.querySelector(${q(pausedRow + '[data-access-paused]')})`);
    assert.equal(await js(`document.querySelector(${q(`${pausedRow} ${WORD}`)}).textContent`), 'Paused · 2 things to fix');
    assert.equal(await js(`document.querySelector(${q(`${pausedRow} ${SWITCH}`)}).getAttribute('aria-checked')`), 'false');
    assert.ok(!(await js(`!!document.querySelector('.bots-auto-row[data-key="routine:rt-inbox"][data-access-paused]')`)), 'paused: only the paused one');
    const dim = await js(`(() => { const row = document.querySelector(${q(pausedRow)}), o = n => { let v = 1; for (; n && n !== row.parentElement; n = n.parentElement) v *= +getComputedStyle(n).opacity; return v; };
      const probe = document.createElement('i'); probe.style.color = 'var(--bv-gold-ink)'; row.append(probe); const gold = getComputedStyle(probe).color; probe.remove();
      const word = row.querySelector(${q(WORD)}); return { word: o(word), name: o(row.querySelector('button')), gold: getComputedStyle(word).color === gold }; })()`);
    assert.ok(dim.word === 1 && dim.name < .7 && (old || dim.gold), `paused, ${page}: the line is dim, its reason is not and reads in gold (${JSON.stringify(dim)})`);
    // Turning it on springs back and opens its details on why.
    await js(`(() => { const n = document.querySelector(${q(`${pausedRow} ${SWITCH}`)}); n.focus(); n.click(); return true; })()`);
    await waitFor("!!document.querySelector('.bots-auto-details:not([hidden]) .field-access-card')");
    assert.equal(await js(`document.querySelector(${q(`${pausedRow} ${SWITCH}`)}).getAttribute('aria-checked')`), 'false', 'paused: the switch springs back');
    assert.ok(await js(`document.activeElement === document.querySelector(${q(`${pausedRow} ${SWITCH}`)})`), `paused, ${page}: the keyboard stays on the switch when the list is drawn again`);
    const access = await js(`(() => { const c = document.querySelector('.field-access-card');
      return { head: c.querySelector('.field-access-head').textContent, lines: [...c.querySelectorAll('.field-access-row')].map(r => r.textContent.trim()),
        fixes: [...c.querySelectorAll('.field-access-fix')].map(b => b.textContent),
        again: !!document.querySelector('.bots-auto-details [data-action="check-again"]') }; })()`);
    assert.equal(access.head, 'Paused: it can’t reach what it needs');
    assert.deepEqual(access.lines, ['Gmail is signed outSign in', 'Google Drive is turned offAllow', 'Google Sheets']);
    assert.deepEqual(access.fixes, ['Sign in', 'Allow']);
    assert.ok(access.again, 'paused: Check again');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`routine-paused-${old ? 'before-' : ''}${look}`); }
    // Check again while it is still broken: still paused. Once fixed: on.
    await js("document.querySelector('.bots-auto-details [data-action=\"check-again\"]').click()");
    await waitFor("[...document.querySelectorAll('#toast-host .toast')].some(t => /Still 2 things to fix/.test(t.textContent))");
    demoState.fieldRoutinesFixed = true;
    await js("document.querySelector('.bots-auto-details [data-action=\"check-again\"]').click()");
    await waitFor("[...document.querySelectorAll('#toast-host .toast')].some(t => /Weekly invoice check is on again/.test(t.textContent))");
    await waitFor(`!document.querySelector(${q(pausedRow + '[data-access-paused]')}) && document.querySelector(${q(`${pausedRow} ${SWITCH}`)}).getAttribute('aria-checked') === 'true'`);
    assert.ok(!(await js("!!document.querySelector('.field-access-card')")), 'paused: the card goes once it is on');
    await waitFor("!document.querySelector('.bots-auto-row[data-access-paused]')");
    }
    demoState.hostFeatures = featuresBefore;
    await js("import('/static/js/botsRedesign.js').then(m => { m.forgetBotsRedesign(); return m.botsRedesignReady(); })");

    // -- key -------------------------------------------------------------------------------------------------------
    demoState.fieldKey = true; demoState.fieldRoutines = true;
    await navigate('home', {}); await delay(300);
    await openAutomations();
    await js("[...document.querySelectorAll('.bots-auto-mode button')].find(b => b.textContent === 'List').click()");
    const keyRow = '.bots-auto-row[data-key="routine:rt-key"]';
    await waitFor(`!!document.querySelector(${q(keyRow + '[data-access-paused]')})`);
    assert.equal(await js(`document.querySelector(${q(keyRow + ' .bv-rt-next')}).textContent`), 'Paused · needs your OK');
    await js(`document.querySelector(${q(keyRow + ' .bv-switch')}).click()`);
    await waitFor("!!document.querySelector('.bots-auto-details:not([hidden]) .field-access-card')");
    const KEY_CARD = { head: 'Paused: it waits for your OK', note: 'One OK is enough for everything that runs by itself on this key. Or pick another model for it.',
      lines: ['Work key is an API key: each run costs moneyAllow'] };
    const keyCard = (host) => js(`(() => { const c = document.querySelector(${q(host + ' .field-access-card')}); return { head: c.querySelector('.field-access-head').textContent,
      note: c.querySelector('.field-access-note').textContent, lines: [...c.querySelectorAll('.field-access-row')].map(r => r.textContent.trim()) }; })()`);
    assert.deepEqual(await keyCard('.bots-auto-details:not([hidden])'), KEY_CARD, 'key: a bot\'s routine');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`key-routine-${look}`); }
    await navigate('tasks');
    const onTask = '#tasks-list .card[data-task="t-key"]', onBoard = '.board-card[data-card="c-key"]';
    await waitFor(`!!document.querySelector(${q(onTask + ' .field-access-card')}) && !!document.querySelector(${q(onBoard + ' .field-access-card')})`);
    for (const host of [onTask, onBoard]) assert.deepEqual(await keyCard(host), KEY_CARD, `key: ${host}`);
    assert.equal(await js("document.querySelectorAll('.field-access-card').length"), 2, 'key: only on what waits');
    const fits = (host) => js(`(() => { const c = document.querySelector(${q(host + ' .field-access-card')}), b = c.querySelector('.field-access-fix').getBoundingClientRect(), r = c.getBoundingClientRect();
      return c.scrollWidth <= c.clientWidth + 1 && b.width > 0 && b.right <= r.right + 1 && b.left >= r.left - 1 && [...c.querySelectorAll('.field-access-what')].every(n => n.scrollWidth <= n.clientWidth + 1); })()`);
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      for (const [host, name] of [[onBoard, 'board'], [onTask, 'task']]) {
        await js(`(document.querySelector(${q(host)}).scrollIntoView({ block: 'center' }), true)`);
        await shot(`key-${name}-${look}`);
        assert.ok(await fits(host), `key, ${name}, ${look}: the whole line and Allow are inside the card`);
      }
    }
    win.setContentSize(390, 844); await delay(600);
    await waitFor(`!!document.querySelector(${q(onBoard + ' .field-access-card')})`);
    await js(`(document.querySelector(${q(onBoard)}).scrollIntoView({ block: 'center' }), true)`);
    await shot('key-board-narrow-night');
    win.setContentSize(1440, 900); await delay(400);
    await js(`document.querySelector(${q(onBoard + ' .field-access-fix')}).click()`);
    await waitFor(`!!document.querySelector(${q(onBoard)}) && !document.querySelector(${q(onBoard + ' .field-access-card')})`);
    await navigate('home', {}); await delay(300);
    await navigate('tasks');
    await waitFor(`!!document.querySelector(${q(onTask)}) && !!document.querySelector(${q(onBoard)})`); await delay(300);
    assert.equal(await js("document.querySelectorAll('.field-access-card').length"), 0, 'key: one OK, given on the board, is for the task too');
    delete demoState.fieldKey;

    // -- failed ----------------------------------------------------------------------------------------------------
    delete demoState.fieldRoutines;
    demoState.fieldReports = ['task_run_recovery'];
    demoState.fieldTasks = true;
    await navigate('home', {}); await delay(300);
    await navigate('tasks');
    const taskCard = '#tasks-list .card[data-task="t-digest"]';
    await waitFor(`!!document.querySelector(${q(taskCard + ' .field-run-failure')})`);
    const failure = () => js(`(() => { const c = document.querySelector(${q(taskCard)});
      const f = c.querySelector('.field-run-failure');
      return { word: c.querySelector('.field-failed-word')?.textContent || '', eyebrow: f.querySelector('.field-run-eyebrow').textContent,
        cause: f.querySelector('.field-run-cause-head').textContent, advice: f.querySelector('.field-run-cause p').textContent,
        steps: [...f.querySelectorAll('.field-run-steps li')].map(li => li.textContent), retry: f.querySelector('.field-retry-line').textContent,
        stop: !!f.querySelector('.field-retry-stop'), actions: [...f.querySelectorAll('.field-run-actions button')].map(b => b.textContent),
        bareError: [...c.querySelectorAll('.meta')].some(m => m.textContent.startsWith('Error:')) }; })()`);
    let ran = await failure();
    assert.match(ran.word, /^Failed \d{1,2}:\d\d( ?[AP]M)? · trying again \d{1,2}:\d\d( ?[AP]M)?$/, 'failed: the red line under the name');
    assert.match(ran.eyebrow, /^TODAY \d{1,2}:\d\d( ?[AP]M)? · FAILED AFTER 2 MIN$/);
    assert.equal(ran.cause, 'The connection failed');
    assert.equal(ran.advice, 'The connection failed. Kairos tries again shortly.');
    assert.deepEqual(ran.steps, ['Used the saved sources', 'Used a web search', 'The connection failed'], 'failed: got this far, then where it failed');
    assert.match(ran.retry, /^Trying again at \d{1,2}:\d\d( ?[AP]M)? · try 2 of 3Don’t retry$/);
    assert.deepEqual(ran.actions, ['Open the steps', 'Try now']);
    assert.ok(!ran.bareError, 'failed: the card replaces the bare error');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await js(`document.querySelector(${q(taskCard)}).scrollIntoView({ block: 'center' })`);
      await shot(`run-failed-${look}`);
    }
    win.setContentSize(390, 844); await delay(600);
    await shot('run-failed-narrow-night');
    win.setContentSize(1440, 900); await delay(400);
    // Don't retry.
    await js(`document.querySelector(${q(taskCard + ' .field-retry-stop')}).click()`);
    await waitFor(`/Won’t try again on its own/.test(document.querySelector(${q(taskCard + ' .field-retry-line')})?.textContent || '')`);
    ran = await failure();
    assert.match(ran.word, /^Failed \d{1,2}:\d\d( ?[AP]M)?$/, 'failed: no retry, no "trying again"');
    assert.ok(!ran.stop, "failed: no Don't retry once it won't");

    // -- handoff ---------------------------------------------------------------------------------------------------
    demoState.fieldReports = ['chat_auto_handoff'];
    demoState.fieldHandoff = true;
    await navigate('home', {}); await delay(300);
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-messages .chat-handoff-note')");
    const note = await js(`(() => { const n = document.querySelector('#chat-messages .chat-handoff-note');
      return { title: n.querySelector('.chat-handoff-note-title').textContent, sub: n.querySelector('.chat-handoff-note-sub').textContent,
        open: n.querySelector('.chat-handoff-open').textContent, last: n.closest('.msg') === [...document.querySelectorAll('#chat-messages > .msg')].pop() }; })()`);
    assert.equal(note.title, 'This chat got long, so it continues in a new one');
    assert.equal(note.sub, 'Speed up the product page (continued) · with a summary of this one');
    assert.equal(note.open, 'Open');
    assert.ok(note.last, 'handoff: the closing card is last');
    assert.ok(!(await js("[...document.querySelectorAll('#chat-messages .msg')].some(m => /grew long \\(214 messages\\)/.test(m.textContent))")), 'handoff: the note itself is not shown as a reply');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`handoff-old-${look}`); }
    await js("document.querySelector('#chat-messages .chat-handoff-open').click()");
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's-cont' && !!document.querySelector('#chat-messages .chat-handoff-summary')");
    const summary = await js(`(() => { const c = document.querySelector('#chat-messages .chat-handoff-summary');
      return { line: c.querySelector('.chat-handoff-summary-line').textContent, heading: c.querySelector('.chat-handoff-summary-heading').textContent,
        points: [...c.querySelectorAll('.chat-handoff-points li')].map(li => li.textContent), files: c.querySelector('.chat-handoff-files').textContent,
        raw: /A summary of it so far/.test(document.querySelector('#chat-messages').textContent) }; })()`);
    assert.equal(summary.line, 'Continued from Speed up the product page · 214 messages');
    assert.equal(summary.heading, 'Where we are');
    assert.equal(summary.points.length, 3);
    assert.equal(summary.files, 'Files in play: page.jsx, ReviewsSkeleton.jsx, cart.css');
    assert.ok(!summary.raw, 'handoff: the summary card stands in for the raw summary message');
    // The open chat hands off: it moves to the new one, with a way back.
    await navigate('chat', { sessionId: 's1' });
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1'");
    await js("(document.dispatchEvent(new CustomEvent('kairos:chat-handoff', { detail: { type: 'chat_handoff', sessionId: 's1', newSessionId: 's-cont' } })), true)");
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's-cont' && !!document.querySelector('.chat-handoff-toast')");
    assert.match(await js("document.querySelector('.chat-handoff-toast').textContent"), /^Moved to a new chat, with a summary\s*Back to the old one$/);
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`handoff-new-${look}`, { keepToasts: true }); }
    // Hide folds the card.
    await js("document.querySelector('#chat-messages .chat-handoff-hide').click()");
    assert.equal(await js("document.querySelector('#chat-messages .chat-handoff-hide').textContent"), 'Show');
    assert.ok(await js("document.querySelector('#chat-messages .chat-handoff-summary-body').hidden"), 'handoff: Hide folds it');
    await js("document.querySelector('.chat-handoff-back').click()");
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1'");
  } finally {
    delete demoState.fieldHandoff; delete demoState.fieldKey;
    delete demoState.fieldTasks;
    delete demoState.fieldRoutines; delete demoState.fieldRoutinesFixed;
    demoState.hostFeatures = featuresBefore;
    delete demoState.fieldBatches;
    delete demoState.signIns;
    demoState.fieldReports = []; delete demoState.fieldRules;
    await closeSettings().catch(() => {});
    await setTheme(startTheme || 'default').catch(() => {});
  }
};
