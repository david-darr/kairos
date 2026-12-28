// The desktop shell's half of Restart to update (electron/remote-update.js), with fakes: it asks only once an update is
// downloaded, restarts only for that exact version, once, and keeps going after a failed request.
const assert = require('node:assert/strict');
const { install } = require('../electron/remote-update.js');

(async () => {
  let answer = { restart: null }, restarts = 0, cleared = 0, timers = 0;
  const sent = [], logs = [];
  const shell = install({
    post: async body => { sent.push(body.ready); if (answer instanceof Error) throw answer; return answer; },
    restart: () => { restarts++; }, log: line => logs.push(line),
    setTimer: () => ++timers, clearTimer: () => { cleared++; },
  });
  await shell.tick();
  assert.deepEqual(sent, [], 'nothing is asked before a download');
  await shell.downloaded('2.5.0');
  assert.deepEqual(sent, ['2.5.0']);
  assert.equal(restarts, 0);
  answer = new Error('offline'); await shell.tick();
  assert.equal(logs.length, 1);
  answer = { restart: '9.9.9' }; await shell.tick();
  assert.equal(restarts, 0, 'never a version other than the downloaded one');
  await shell.downloaded('2.6.0');
  assert.equal(timers, 1, 'one timer');
  answer = { restart: '2.6.0' }; await shell.tick();
  assert.equal(restarts, 1); assert.equal(cleared, 1);
  await shell.tick();
  assert.equal(restarts, 1, 'once');
  console.log('remote update shell: ok');
})().catch(error => { console.error(error); process.exit(1); });
