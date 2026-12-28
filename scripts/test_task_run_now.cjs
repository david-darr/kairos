// Run now from the web pages (Cloudflare plan U4): every page asks the desktop to answer as soon as the run starts
// (Prefer: respond-async) and reads a finished run the same way as before. Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const calls = [];
  globalThis.__api = async (path, options) => { calls.push([path, options]); return { id: 'r1', outcome: 'running' }; };
  const source = fs.readFileSync('static/js/taskRunNow.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const { runNow, runGoing, runResult, runWaits, resetWords, RUN_AT_ONCE } = await import('data:text/javascript;base64,' + Buffer.from('const api=globalThis.__api;\n' + source).toString('base64'));
  const run = await runNow('t1', { headers: { Prefer: 'wait' } });
  assert.deepEqual(calls[0][0], '/api/tasks/t1/run');
  assert.equal(calls[0][1].method, 'POST');
  assert.deepEqual(calls[0][1].headers, { 'Content-Type': 'application/json', Prefer: 'respond-async' }, 'the JSON type stays (api() replaces headers whole)');
  assert.equal(runGoing(run), true);
  assert.equal(runGoing({ outcome: 'queued' }), true);
  assert.equal(runGoing({ outcome: 'succeeded' }), false);
  assert.equal(runGoing(null), false);
  assert.equal(runGoing({ ok: true }), false, "an older desktop's bare answer is a finished run");
  assert.deepEqual(runResult('Brief', { outcome: 'succeeded', delivered: true }), ['Brief ran and delivered', 'success']);
  assert.deepEqual(runResult('Brief', { outcome: 'failed', error: 'boom' }), ['Brief failed: boom', 'error']);
  assert.deepEqual(runResult('Brief', { outcome: 'stopped' }), ['Brief was stopped', 'success']);
  assert.deepEqual(runResult('Brief', { outcome: 'succeeded', delivered: null, delivery: { status: 'pending' } })[1], 'error');
  assert.deepEqual(runResult('Brief', { outcome: 'succeeded' }), ['Brief ran', 'success']);
  assert.ok(/may or may not have arrived/.test(runResult('Brief', { outcome: 'succeeded', delivered: false, delivery: { status: 'unknown' } })[0]), 'no answer is not a failure');
  assert.equal(RUN_AT_ONCE.Prefer, 'respond-async');
  // A one-time task that used its time but still has a run to come: its row says when, and Turn off calls it off.
  const once = { schedule_kind: 'once', enabled: false, once_used: true };
  assert.equal(runWaits({ ...once, after_reset_at: 1000 }), true);
  assert.equal(runWaits({ ...once, retry_at: 900 }), true);
  assert.equal(runWaits(once), false);
  const older = { schedule_kind: 'once', enabled: false, retry_at: 900 };   // used by an older Kairos, which did not write once_used
  assert.equal(runWaits(older), true);
  assert.equal(runWaits({ ...older, next_run_at: '2026-01-01T09:00:00+00:00' }), false, 'turned off before its time');
  assert.equal(runWaits({ ...older, once_used: false }), false, 'turned off by the person');
  assert.equal(runWaits({ schedule_kind: 'once', enabled: false, once_used: false, after_reset_at: 900 }), false, 'one the person turned off waits for nothing');
  assert.equal(resetWords({ ...once, access_runs: [{}] }), 'runs once when it can reach what it needs');
  assert.equal(runWaits({ ...once, access_runs: [{}] }), true, 'so its row has Turn off');
  const byHand = { schedule_kind: 'daily', enabled: false, begun_off: true };   // kept off; Run now or a webhook started it
  assert.equal(runWaits({ ...byHand, after_reset_at: 1000 }), true, 'so its row has Turn off');
  assert.match(resetWords({ ...byHand, after_reset_at: 1000 }), /^runs once after the reset/);
  assert.equal(resetWords({ ...byHand, begun_off: undefined, after_reset_at: 1000 }), '');
  assert.match(resetWords({ ...once, after_reset_at: 1000 }), /^runs once after the reset, .*\d/);
  assert.equal(resetWords({ ...once, retry_at: 900 }), '', 'a retry is said with the failed run');
  const page = fs.readFileSync('static/js/views/tasks.js', 'utf8');
  assert.ok(page.includes('const isOn = (task) => Boolean(task.enabled || runWaits(task));'), 'and so has one kept off whose run waits');
  // A row is on when isOn says so, and also while Kairos itself holds the task until its person's OK (2026-12-25).
  assert.ok(page.includes('const stays = (task) => Boolean(isOn(task) || pausedBy(task));') && page.includes('const paused = pausedBy(task), on = stays(task);'), 'a row that is on stays on');
  assert.ok(page.includes('text: on ? "Turn off" : "Turn on"') && page.includes('enabled: !on }') && page.includes('disabled: !on && !canEnable'), 'its row has Turn off');
  // Every Run now on the web goes through it.
  for (const file of ['static/js/views/tasks.js', 'static/js/views/taskBoard.js', 'static/js/routinesPanel.js', 'static/js/commandPalette.js', 'static/js/botsPanelSections.js']) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(/runNow\(|RUN_AT_ONCE|Prefer: 'respond-async'/.test(text), `${file} uses taskRunNow.js`);
    assert.ok(!/api\(`\/api\/tasks\/\$\{[^}]+\}\/run`, \{ method: ["']POST["'] \}\)/.test(text), `${file} has no bare Run now left`);
  }
  console.log('task run now: ok');
})().catch(error => { console.error(error); process.exit(1); });
