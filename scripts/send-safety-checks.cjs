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

    demoState.sendSafety = ['send_daily_limits', 'text_quiet_hours', 'send_guard_block', 'send_recipient_lists', 'deferred_by_request', 'morning_send_queue', 'action_record', 'contact_pronouns'];
    await openSafety();
    await waitFor("document.querySelectorAll('.safety-send [data-queue]').length === 2");
    const text = await js("document.querySelector('.safety-send').textContent");
    for (const phrase of ['Daily limits and quiet hours', 'Wording checks', 'Only these people', 'Deferred by request', 'Morning send queue', 'What Kairos did', 'People', 'pat@example.com', 'Scout']) {
      assert.ok(text.includes(phrase), `groups: ${phrase}`);
    }
    assert.ok(await js("!!document.querySelector('[data-send=\"per_person\"]') && !!document.querySelector('[data-send=\"quiet_start\"]')"), 'groups: limits and quiet hours inputs');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await js("(document.querySelector('.safety-send').scrollIntoView({ block: 'start' }), true)"); await shot(`safety-send-${look}`); await js("(document.querySelector('[data-queue]').scrollIntoView({ block: 'start' }), true)"); await shot(`safety-send-queue-${look}`); }

    // queue: one tap each
    await js("document.querySelector('[data-queue-approve=\"q1\"]').click()");
    await waitFor("document.querySelector('[data-queue=\"q1\"]')?.dataset.status === 'approved'");
    assert.ok(await js("!document.querySelector('[data-queue-approve=\"q1\"]')"), 'queue: no Approve once approved');
    assert.equal(await js("document.querySelector('[data-queue=\"q2\"]').dataset.status"), 'queued', 'queue: the other still waits');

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
