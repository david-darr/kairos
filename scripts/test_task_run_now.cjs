// Run now from the web pages (Cloudflare plan U4): every page asks the desktop to answer as soon as the run starts
// (Prefer: respond-async) and reads a finished run the same way as before. Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const calls = [];
  globalThis.__api = async (path, options) => { calls.push([path, options]); return { id: 'r1', outcome: 'running' }; };
  const source = fs.readFileSync('static/js/taskRunNow.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const { runNow, runGoing, runResult, RUN_AT_ONCE } = await import('data:text/javascript;base64,' + Buffer.from('const api=globalThis.__api;\n' + source).toString('base64'));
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
  assert.equal(RUN_AT_ONCE.Prefer, 'respond-async');
  // Every Run now on the web goes through it.
  for (const file of ['static/js/views/tasks.js', 'static/js/views/taskBoard.js', 'static/js/routinesPanel.js', 'static/js/commandPalette.js', 'static/js/botsPanelSections.js']) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(/runNow\(|RUN_AT_ONCE|Prefer: 'respond-async'/.test(text), `${file} uses taskRunNow.js`);
    assert.ok(!/api\(`\/api\/tasks\/\$\{[^}]+\}\/run`, \{ method: ["']POST["'] \}\)/.test(text), `${file} has no bare Run now left`);
  }
  console.log('task run now: ok');
})().catch(error => { console.error(error); process.exit(1); });
