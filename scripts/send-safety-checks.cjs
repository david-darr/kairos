// The send-safety screens in Settings > Safety (2.4.0 field reports 7 to 25; routes/safety_routes.py), against
// demo/fixtures.js. Run with `ui-smoke.cjs --send-safety-only`. Each group shows only while its host feature is on:
// the fixtures answer from demoState.sendSafety, as the server does with its features off.
//
//   off     no feature: Settings > Safety shows the kill switch and the blocked list and nothing else.
//   groups  limits and quiet hours, wording checks, only these people, deferred, the morning queue, what Kairos did,
//           people: each present with its controls.
//   queue   Approve is one tap and the row leaves "waiting"; Reject too.
//   rules   Save sends the numbers; Clear removes a deferral; Remove drops a record line.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, demoState, root }) => {
  const folder = process.env.SEND_SAFETY_SHOTS || path.join(root, 'data', 'ui-review', 'send-safety');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const openSafety = async () => {
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('safety').then(() => true))");
    await waitFor("!!document.querySelector('.safety-panel')");
    await delay(500);
  };
  const close = () => js("(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)");
  const titles = () => js("[...document.querySelectorAll('.safety-send .set-group-title, .safety-send h3, .safety-send .set-group-head')].map(n => n.textContent.trim())");
  try {
    win.setContentSize(1440, 900); await delay(400);
    demoState.sendSafety = [];
    delete demoState.sendSafetyData;
    await openSafety();
    assert.equal(await js("document.querySelector('.safety-send')?.children.length || 0"), 0, 'off: nothing extra in Safety');
    await close();

    demoState.sendSafety = ['send_daily_limits', 'text_quiet_hours', 'send_guard_block', 'send_recipient_lists', 'deferred_by_request', 'morning_send_queue', 'action_record', 'contact_pronouns', 'send_guard', 'email_reply_checks', 'sent_proof'];
    await openSafety();
    await waitFor("document.querySelectorAll('.safety-send [data-queue]').length === 2");
    const text = await js("document.querySelector('.safety-send').textContent");
    for (const phrase of ['Daily limits and quiet hours', 'Wording checks', 'Only these people', 'Deferred by request', 'Morning send queue', 'What Kairos did', 'People', 'pat@example.com', 'Scout']) {
      assert.ok(text.includes(phrase), `groups: ${phrase}`);
    }
    assert.ok(await js("!!document.querySelector('[data-send=\"per_person\"]') && !!document.querySelector('[data-send=\"quiet_start\"]')"), 'groups: limits and quiet hours inputs');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await js("(document.querySelector('.safety-send').scrollIntoView({ block: 'start' }), true)"); await shot(`safety-send-${look}`); await js("(document.querySelector('[data-queue]').scrollIntoView({ block: 'start' }), true)"); await shot(`safety-send-queue-${look}`); }

    // The stricter checks start off (core/send_rules.py DEFAULTS) and each switch is the owner's
    for (const label of ['Refuse AI wording', 'Wait 72 hours between messages', 'Ask before mail about money or contracts', 'Ask before the first email to someone new', 'Approve every send']) {
      const find = `document.querySelector('.safety-send [aria-label="${label}"]')`;
      const isOn = `(n => n && (n.checked ?? n.getAttribute('aria-checked') === 'true'))(${find})`;
      assert.equal(await js(isOn), false, `${label}: starts off`);
      await js(`${find}.click()`);
      await waitFor(isOn);
    }
    await js("(document.querySelector('.safety-send [aria-label=\"Approve every send\"]').scrollIntoView({ block: 'center' }), true)"); await shot('safety-send-strict');

    // queue: one tap each
    await js("document.querySelector('[data-queue-approve=\"q1\"]').click()");
    await waitFor("document.querySelector('[data-queue=\"q1\"]')?.dataset.status === 'approved'");
    assert.ok(await js("!document.querySelector('[data-queue-approve=\"q1\"]')"), 'queue: no Approve once approved');
    assert.equal(await js("document.querySelector('[data-queue=\"q2\"]').dataset.status"), 'queued', 'queue: the other still waits');

    // Edit opens the message in a dialog and saves it (window.prompt does nothing in the desktop app)
    await js("document.querySelector('[data-queue-edit=\"q2\"]').click()");
    await waitFor("!!document.querySelector('.panel-dialog .safety-queue-edit')");
    assert.equal(await js("document.querySelector('.safety-queue-edit').value"), 'Hi Lee, the kit order is ready.');
    await js("(() => { document.querySelector('.safety-queue-edit').value = 'Hi Lee, it is ready now.'; document.querySelector('[data-queue-save=\"q2\"]').click(); })()");
    await waitFor("document.querySelector('[data-queue=\"q2\"]')?.textContent.includes('it is ready now')");
    assert.equal(await js("!!document.querySelector('.panel-dialog')"), false);

    // everyone it goes to is named, and a draft written after reading outside content says so; Edit opens all of it, Cc too
    const whole = 'The plan for the week is below. '.repeat(20).trim() + ' END';
    demoState.sendSafetyData.queue.unshift({ id: 'q3', status: 'queued', hash: 'h3', outside: true, message: { from: 'me@example.com', to: ['pat@example.com'], cc: ['lee@example.com', 'sam@example.com'], subject: 'Plan', body: whole } });
    await close(); await delay(300); await openSafety();
    await waitFor("!!document.querySelector('[data-queue=\"q3\"]')");
    const lines = await js("[...document.querySelectorAll('[data-queue=\"q3\"] .set-row-description > div')].map(n => n.textContent)");
    assert.equal(lines[0], 'Cc: lee@example.com, sam@example.com');
    assert.match(lines[1], /outside content/);
    assert.match(lines[2], /Open Edit to read all of it\.$/);
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await js("(document.querySelector('[data-queue=\"q3\"]').scrollIntoView({ block: 'center' }), true)"); await shot(`send-queue-cc-${look}`); }
    await js("document.querySelector('[data-queue-edit=\"q3\"]').click()"); await waitFor("!!document.querySelector('[data-queue-cc=\"q3\"]')");
    assert.equal(await js("document.querySelector('.safety-queue-edit').value"), whole);
    await shot('send-queue-cc-edit');
    await js("(() => { document.querySelector('[data-queue-cc=\"q3\"]').value = 'lee@example.com'; document.querySelector('[data-queue-save=\"q3\"]').click(); })()");
    await waitFor("document.querySelector('[data-queue=\"q3\"] .set-row-description > div')?.textContent === 'Cc: lee@example.com'");

    // a queued text (services/send_queue_texts.py): who it goes to and the whole text; once approved it can be taken back
    const long = 'Running ten minutes late.\nSee you there. ' + 'The side door is open. '.repeat(20).trim() + ' END';
    demoState.sendSafetyData.queue.unshift({ id: 't1', kind: 'text', status: 'queued', hash: 'h9', result: '', message: { chat: 'c1', to: ['Sam Lee (+1 555 010 0100)'], body: long } });
    await close(); await delay(300); await openSafety();
    await waitFor("!!document.querySelector('[data-queue=\"t1\"]')");
    assert.equal(await js("document.querySelector('[data-queue=\"t1\"] .set-row-title').textContent"), 'Text to Sam Lee (+1 555 010 0100)');
    assert.equal(await js("document.querySelector('[data-queue=\"t1\"] .set-row-description').textContent"), long, 'nothing of a text is cut');
    assert.equal(await js("getComputedStyle(document.querySelector('[data-queue=\"t1\"] .set-row-description')).whiteSpace"), 'pre-wrap');
    assert.ok(await js("(n => n.scrollHeight <= n.clientHeight + 1)(document.querySelector('[data-queue=\"t1\"] .set-row-description'))"), 'no hidden lines');
    const seen = async name => {
      await js("(document.querySelector('[data-queue=\"t1\"]').scrollIntoView({ block: 'center' }), true)"); await shot(name);
      assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"), 'no sideways scroll');
      await js("document.querySelector('[data-queue-edit=\"t1\"]').click()"); await waitFor("!!document.querySelector('.safety-queue-edit')");
      await shot(`${name}-edit`);
      await js("[...document.querySelectorAll('.panel-dialog button')].find(b => b.textContent === 'Cancel').click()");
      await waitFor("!document.querySelector('.panel-dialog')");
    };
    await setTheme('default'); await seen('send-queue-text-1440');
    // On a phone Settings is its own page, not this window.
    await close(); await setTheme('night'); win.setContentSize(390, 844); await delay(500);
    await waitFor("!document.querySelector('.toast')");
    await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings' } })), true)");
    await waitFor("!!document.querySelector('.settings-mobile-page .settings-nav-item[data-section=\"safety\"]')");
    await js("document.querySelector('.settings-mobile-page .settings-nav-item[data-section=\"safety\"]').click()");
    await waitFor("!!document.querySelector('.settings-mobile-page [data-queue=\"t1\"]')"); await delay(500);
    await seen('send-queue-text-390');
    await js("document.querySelector('.settings-mobile-back').click()"); await delay(300);
    await js("document.querySelector('.settings-mobile-back')?.click()"); await waitFor("!document.querySelector('.settings-mobile-page')");
    win.setContentSize(1440, 900); await delay(500); await openSafety();
    await waitFor("!!document.querySelector('[data-queue=\"t1\"]')");
    await js("document.querySelector('[data-queue-approve=\"t1\"]').click()");
    await waitFor("!!document.querySelector('[data-queue-back=\"t1\"]')?.offsetParent");
    await js("document.querySelector('[data-queue-back=\"t1\"]').click()");
    await waitFor("document.querySelector('[data-queue=\"t1\"]').dataset.status === 'rejected'");

    // rules: save limits, clear a deferral, remove a record line
    await js("(() => { const i = document.querySelector('[data-send=\"per_person\"]'); i.value = '3'; document.querySelector('[data-send-save=\"limits\"]').click(); })()");
    await waitFor("document.querySelector('[data-send=\"per_person\"]')?.value === '3'");
    await js("[...document.querySelectorAll('[data-deferred] button')][0].click()");
    await waitFor("!document.querySelector('[data-deferred]')");
    await js("document.querySelector('[data-action] button').click()");
    await waitFor("!document.querySelector('[data-action]')");
    await close();
  } finally {
    demoState.sendSafety = [];
  }
};
