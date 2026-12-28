// Why a company paused, in plain words (static/js/swarmReasons.js). The codes are read out of the server's own files, so a
// new one that has no words fails here. Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = file => fs.readFileSync(file, 'utf8');
(async () => {
  const { reasonWords, pauseReasons } = await import('data:text/javascript;base64,' + Buffer.from(read('static/js/swarmReasons.js')).toString('base64'));
  const store = read('core/swarm/store.py'), runtime = read('core/swarm/runtime.py'), service = read('services/swarm_service.py');
  const codes = new Set(['manual_pause', 'manual_stop', 'quota:account', 'worker_error:RuntimeError: the connection closed']);
  for (const [, code] of (store + runtime + service).matchAll(/\breason\s*(?:==|=)\s*f?"([a-z_]+)"/g)) codes.add(code);
  for (const [, code] of (store + runtime).matchAll(/pause\((?:db, )?[^()]*(?:\[[^\]]*\])?[^()]*, "([a-z_]+)"\)/g)) if (!code.endsWith('_')) codes.add(code);
  for (const [, code] of service.matchAll(/"([a-z_]+)": "[a-z ]+"/g)) if (/_|stalled/.test(code) && service.slice(service.indexOf('_ENDINGS = ')).includes(`"${code}"`)) codes.add(code);
  for (const scope of ['system', 'run', 'agent', 'pool']) { codes.add(`budget:${scope}:0f3a9c`); codes.add(`missing_budget:${scope}`); }
  for (const known of ['manual', 'restart_recovery', 'stop_unconfirmed', 'company_pause', 'launch_cancelled', 'worker_exceeded_reservation', 'cycle_limit', 'stalled', 'shift_ended']) {
    assert.ok(codes.has(known), `${known} was read from the server's files (the search above still finds them)`);
  }
  for (const code of codes) {
    const words = reasonWords(code);
    assert.ok(words && words !== 'Unknown reason', `${code} has words`);
    assert.doesNotMatch(words, /_|:0f3a9c|RuntimeError|^[a-z]/, `${code} reads as a sentence: ${words}`);
  }
  assert.equal(reasonWords('budget:agent:a1', new Map([['a1', 'Ada']])), 'Ada reached the token limit set for it');
  assert.equal(reasonWords('worker_error:RuntimeError: the connection closed: twice'), "A teammate's work failed: the connection closed: twice");
  assert.equal(reasonWords('worker_error:RuntimeError: RuntimeError'), "A teammate's work failed");
  assert.equal(reasonWords('Runtime interrupted'), 'Runtime interrupted', 'a sentence stays');
  assert.equal(reasonWords('something_new'), 'Unknown reason', 'and a code never reaches the page');
  assert.equal(reasonWords('constructor'), 'Unknown reason');
  assert.equal(reasonWords(null), '');
  // The company's own list: every reason, and not the work the pause itself cut short.
  assert.equal(pauseReasons('["manual_pause","company_pause"]'), 'You paused it');
  assert.equal(pauseReasons('["manual_pause","manual"]'), 'You paused it', 'the same words once');
  assert.equal(pauseReasons('["restart_recovery","missing_budget:run"]'), 'Kairos closed while a teammate was working. No token limit is set for this run');
  assert.equal(pauseReasons('["company_pause"]'), 'It was cut short because the company paused');
  assert.equal(pauseReasons(null), ''); assert.equal(pauseReasons('[]'), '');
  assert.equal(pauseReasons('manual'), 'You paused it', 'one plain code');
  // Each page that shows one goes through these words.
  for (const file of ['static/js/views/swarm.js', 'static/js/swarmBoard.js', 'static/js/swarmGraph.js']) {
    assert.doesNotMatch(read(file), /text: attempt\.error|\?\.error \|\||clip\(data\.reason\)|\|\| data\.reason/, `${file} shows no bare code`);
  }
  console.log(`ok: ${codes.size} reasons in words`);
})().catch(error => { console.error(error); process.exit(1); });
