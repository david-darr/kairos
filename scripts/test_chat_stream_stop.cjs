// Two browser instances join one server-owned turn; closing one viewer does
// not stop it, and Stop is a separate explicit request.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const code = fs.readFileSync(path.join(__dirname, '../static/js/chatStream.js'), 'utf8');
  const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  const viewers = [];
  const runs = {};
  let stopRequests = 0, lastStop = null;
  global.EventSource = class {
    constructor(url) { assert.equal(url, '/api/chat/live/events'); this.active = true; viewers.push(this); }
    send(packet) { if (this.active) this.onmessage?.({ data: JSON.stringify(packet) }); }
  };
  const broadcast = packet => viewers.forEach(viewer => viewer.send(packet));
  global.fetch = async (url, options = {}) => {
    if (url === '/api/chat/live/snapshot') {
      return { ok: true, json: async () => ({ type: 'snapshot', runs: structuredClone(runs) }) };
    }
    if (url === '/api/chat/live') {
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      const run = runs[body.session_id] = { turnId: 'turn-1', sessionTitle: 'Forge', prompt: body.message,
        text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false,
        permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      broadcast({ type: 'started', sessionId: body.session_id, run: structuredClone(run) });
      return { ok: true, json: async () => ({ turn_id: run.turnId }) };
    }
    if (url === '/api/chat/live/stop') {
      stopRequests++;
      lastStop = JSON.parse(options.body);
      const id = lastStop.session_id;
      runs[id].status = 'stopped';
      broadcast({ type: 'update', sessionId: id, turnId: runs[id].turnId,
        changes: { status: 'stopped', stopping: false, permission: null, error: null } });
      return { ok: true, json: async () => ({ stopping: true }) };
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const first = await import(moduleUrl + '#first');
  const second = await import(moduleUrl + '#second');
  await first.connect();
  await second.connect();
  const sent = first.startTurn('forge-test', 'Forge', 'Build', []);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.getInFlight('forge-test').prompt, 'Build');
  viewers[0].active = false; // Browser closed or lost its network connection.
  viewers[0].onerror();
  const staleSnapshot = structuredClone(runs);
  runs['forge-test'].text = 'Working live';
  runs['forge-test'].revision++;
  broadcast({ type: 'chunk', sessionId: 'forge-test', turnId: 'turn-1',
    revision: runs['forge-test'].revision, chunk: 'Working live' });
  assert.equal(second.getInFlight('forge-test').text, 'Working live');
  viewers[1].send({ type: 'snapshot', runs: staleSnapshot });
  // Interim narration (2026-12-04): an `interim` packet takes the text so far out of the reply and keeps it as one
  // quiet line for the work strip; the steps' marks start again; the text after it is the reply.
  {
    const run = runs['forge-test'], send = (type, more) => { run.revision++; broadcast({ type, sessionId: 'forge-test', turnId: 'turn-1', revision: run.revision, ...more }); };
    send('tool_step', { value: { phase: 'started', id: 'a', name: 'Read', at: 1, text_at: 12 } });
    send('interim');
    const seen = second.getInFlight('forge-test');
    assert.equal(seen.text, '', 'the narration left the reply');
    assert.deepEqual(seen.interim, ['Working live'], 'and is kept as one line');
    assert.equal(seen.toolSteps[0].text_at, 0, 'the step marks start again');
    send('interim');
    assert.deepEqual(second.getInFlight('forge-test').interim, ['Working live'], 'an empty stretch adds no line');
    send('chunk', { chunk: 'Working live' });
    assert.equal(second.getInFlight('forge-test').text, 'Working live');
    assert.equal(second.interimLine('  Home page\n is built;\tnow fixing  '), 'Home page is built; now fixing');
    assert.equal(second.interimLine('x'.repeat(400)).length, 240);
  }
  assert.equal(second.getInFlight('forge-test').text, 'Working live');
  assert.equal(sent.status, 'processing');
  assert.equal(stopRequests, 0);

  assert.equal(second.stopTurn('forge-test'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopRequests, 1);
  assert.equal(lastStop.turn_id, 'turn-1', 'Stop names the turn it means');
  assert.equal(second.getInFlight('forge-test').status, 'stopped');
  viewers[0].active = true;
  viewers[0].send({ type: 'snapshot', runs: structuredClone(runs) });
  assert.equal(first.getInFlight('forge-test').text, 'Working live');
  assert.equal(first.getInFlight('forge-test').status, 'stopped');
  assert.equal(first.stopTurn('forge-test'), false);

  // C1 (2.4.0): a late packet for a finished turn, even with a newer revision, adds nothing to it.
  {
    const kept = second.getInFlight('forge-test');
    const revision = kept.revision || 0;
    broadcast({ type: 'chunk', sessionId: 'forge-test', turnId: 'turn-1', revision: revision + 50, chunk: ' and more' });
    broadcast({ type: 'tool_step', sessionId: 'forge-test', turnId: 'turn-1', revision: revision + 51,
      value: { phase: 'started', id: 'late', name: 'Write', at: 2 } });
    assert.equal(second.getInFlight('forge-test').text, 'Working live', 'a stopped turn takes no late text');
    assert.equal(second.getInFlight('forge-test').toolSteps.length, 1, 'nor a late step');
    assert.equal(second.getInFlight('forge-test').status, 'stopped');
  }

  // Item ids (2.4.0, Chat §1): a step or event a viewer already holds is not added twice; one without an id is
  // added as before.
  {
    first.startTurn('items-test', 'Forge', 'Go', []);
    await new Promise(resolve => setImmediate(resolve));
    const run = runs['items-test'];
    const step = (more, itemId) => { run.revision++; broadcast({ type: 'tool_step', sessionId: 'items-test', turnId: 'turn-1',
      revision: run.revision, ...(itemId ? { itemId, kind: 'tool_step', parentId: 'turn-1' } : {}), value: { phase: 'started', name: 'Read', at: 1, ...more } }); };
    step({ id: 'a' }, 'turn-1:step:0');
    step({ id: 'a' }, 'turn-1:step:0');
    step({ id: 'b' }, 'turn-1:step:1');
    step({ id: 'c' });
    step({ id: 'c' });
    const seen = first.getInFlight('items-test');
    assert.deepEqual(seen.toolSteps.map(s => s.id), ['a', 'b', 'c', 'c']);
    assert.equal(seen.revision, run.revision, 'a repeated item still moves the revision on');
  }

  // A snapshot that was fetched for the previous turn can arrive after the next message was sent (a fast reply, a busy page):
  // it shows the old turn finished, and must not finish the new one with the old turn's text (chat-scroll-checks, 2026-12-06).
  {
    const entry = first.startTurn('stale-test', 'Forge', 'Next message', []);
    const old = { turnId: 'old-turn', sessionTitle: 'Forge', prompt: 'Earlier message', text: 'Earlier reply', startedAt: 1, status: 'done', stopping: false,
      permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 9 };
    viewers[0].send({ type: 'snapshot', runs: { 'stale-test': old } });
    assert.equal(first.getInFlight('stale-test'), entry, 'the old turn does not replace the new one');
    assert.equal(entry.status, 'processing');
    assert.equal(entry.prompt, 'Next message');
    assert.equal(entry.text, '');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(first.getInFlight('stale-test'), entry, 'nor does it once the server has accepted the new turn');
    assert.equal(entry.turnId, 'turn-1');
    assert.equal(entry.text, '');
  }

  // The slow-reply notice, the Ollama detail and the lost-contact state
  // (static/js/waitNotice.js, fed by chatStream's last-packet time).
  const notice = await import('data:text/javascript;base64,' + Buffer.from(
    fs.readFileSync(path.join(__dirname, '../static/js/waitNotice.js'), 'utf8')).toString('base64'));
  const T = 1_000_000;  // seconds, the server's clock
  const waiting = extra => ({ status: 'processing', connected: true, turnId: 't', text: '', waitingSince: T,
    provider: 'Ollama', toolSteps: [], toolEvents: [], ...extra });
  const at = (seconds, entry, contact = 0) => notice.waitNotice(entry, (T + seconds) * 1000, contact);
  assert.equal(at(59, waiting()), null, 'plain Waiting for response before a minute');
  assert.equal(at(60, waiting()).label, 'Still waiting on Ollama · 1m 00s');
  assert.equal(at(65, waiting()).label, 'Still waiting on Ollama · 1m 05s');
  assert.equal(at(125, waiting()).label, 'Still waiting on Ollama · 2m 05s');
  assert.equal(at(70, waiting({ provider: '' })).label, 'Still waiting on the model · 1m 10s');
  assert.equal(at(70, waiting({ providerDetail: 'Loading the model into memory' })).detail, 'Loading the model into memory');
  assert.equal(at(70, waiting()).detail, '');
  assert.equal(at(70, waiting({ text: 'Hi' })), null, 'no notice once text arrives');
  assert.equal(at(130, waiting({ toolSteps: [{}], waitingSince: T + 100 })), null, 'the clock restarts after a tool finishes');
  assert.equal(at(170, waiting({ toolSteps: [{}], waitingSince: T + 100 })).label, 'Still waiting on Ollama · 1m 10s', 'and a slow model after a tool gets the notice too');
  assert.equal(at(70, waiting({ permission: { id: 'p' } })), null, 'waiting on the person, not the model');
  assert.equal(at(70, waiting({ connected: false })), null, 'only once the request is sent');
  assert.equal(at(70, waiting({ waitingSince: null })), null);
  assert.equal(at(4, waiting({ readingFolder: true })).label, 'Reading the folder for undo…', 'said at once, not after a minute');
  assert.equal(at(4, waiting({ readingFolder: false })), null);
  assert.equal(at(4, waiting({ readingFolder: true, stopping: true })), null);
  const codexWaiting = waiting({ text: 'Working on it', waitingOnOpenAI: true });
  assert.equal(at(70, codexWaiting).label, 'Waiting on OpenAI');
  assert.equal(at(80, codexWaiting).label, 'Waiting on OpenAI', 'no ticking announcement');
  assert.equal(at(80, { ...codexWaiting, stopping: true }), null);
  assert.equal(at(80, { ...codexWaiting, waitingOnOpenAI: false }), null);
  for (const status of ['done', 'failed', 'stopped']) assert.equal(at(500, waiting({ status })), null, `no notice after ${status}`);
  assert.equal(at(500, waiting({ status: 'done' }), (T + 400) * 1000), null, 'a finished run is never lost contact');

  const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
  try {
    let paints = 0, fetches = 0;
    const baseFetch = global.fetch; global.fetch = (...args) => { fetches++; return baseFetch(...args); };
    first.startTurn('slow-test', 'Forge', 'Think hard', []);
    await new Promise(resolve => setImmediate(resolve));
    const slow = first.getInFlight('slow-test');
    assert.equal(slow.status, 'processing');
    const unsubscribe = first.subscribe('slow-test', () => paints++);
    const paintsBefore = paints, fetchesBefore = fetches, contactBefore = first.lastContact();
    assert.ok(contactBefore > 0);
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()), null, 'fresh turn: no notice');

    skew = 29_000;
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()), null, 'not yet 30 s of silence');
    skew = 31_000;
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()).state, 'disconnected');
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()).label, 'Lost contact with Kairos');

    viewers[0].active = true;
    viewers[0].send({ type: 'heartbeat' });
    assert.ok(first.lastContact() > contactBefore, 'a heartbeat stamps the contact time');
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()), null, 'recovers on the next packet');
    assert.equal(paints, paintsBefore, 'a heartbeat re-renders nothing');
    assert.equal(fetches, fetchesBefore, 'a heartbeat refetches nothing');
    assert.equal(slow.revision, runs['slow-test'].revision, 'a heartbeat changes no run state');

    skew = 31_000 + 29_000;
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()), null);
    skew = 31_000 + 31_000;
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()).state, 'disconnected');
    viewers[0].send({ type: 'update', sessionId: 'slow-test', turnId: 'turn-1', revision: 99, changes: { providerDetail: 'Model is working' } });
    assert.equal(notice.waitNotice(slow, Date.now(), first.lastContact()), null, 'any update packet also counts as contact');
    assert.equal(slow.providerDetail, 'Model is working');
    assert.equal(first.stopTurn('slow-test'), true, 'Stop stays available while waiting or out of contact');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(first.getInFlight('slow-test').status, 'stopped');
    assert.equal(notice.waitNotice(first.getInFlight('slow-test'), Date.now() + 999_000, 1), null, 'no notice after the run ends');
    unsubscribe();
    global.fetch = baseFetch;
  } finally { Date.now = realNow; }
  console.log('Live Chat and Forge survive viewer departure, sync to another device, and stop explicitly.');
})().catch(error => { console.error(error); process.exitCode = 1; });
