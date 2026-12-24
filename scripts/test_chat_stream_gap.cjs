// 2.4.0, Chat §1: reconnect fills gaps by item id (static/js/chatStream.js, host feature chat_gap_fill).
// A window's live feed drops in the middle of a turn whose packets carry item ids. When it hears the turn again (a
// packet whose revision skips ahead, or the snapshot a reopened feed starts with), it reads the turn's items and adds
// only what it lacks: no gap, nothing twice, and a stopped turn is never reopened.
// Run: node scripts/test_chat_stream_gap.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const code = fs.readFileSync(path.join(__dirname, '../static/js/chatStream.js'), 'utf8');
  const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  const viewers = [];
  const runs = {};
  const turns = {};     // the server's own record of each turn: ended segments, the current one
  let itemsAnswer = 'on', itemReads = 0, snapshotReads = 0, releaseItems = null;
  global.EventSource = class {
    constructor() { this.active = true; viewers.push(this); }
    send(packet) { if (this.active) this.onmessage?.({ data: JSON.stringify(packet) }); }
  };
  const tell = packet => viewers.forEach(viewer => viewer.send(packet));
  const itemsOf = (sessionId) => {
    const run = runs[sessionId], turn = run.turnId, own = turns[sessionId];
    return { turnId: turn, revision: run.revision, segment: own.ended.length,
      run: (({ toolSteps, toolEvents, ...rest }) => structuredClone(rest))(run),
      items: [...own.ended.map((text, i) => ({ itemId: `${turn}:text:${i}`, kind: 'text_end', parentId: turn, text })),
        ...run.toolSteps.map((value, i) => ({ itemId: `${turn}:step:${i}`, kind: 'tool_step', parentId: turn, value: structuredClone(value) })),
        ...run.toolEvents.map((value, i) => ({ itemId: `${turn}:event:${i}`, kind: 'tool_event', parentId: turn, value: structuredClone(value) }))] };
  };
  global.fetch = async (url, options = {}) => {
    if (url === '/api/chat/live/snapshot') { snapshotReads++; return { ok: true, json: async () => ({ type: 'snapshot', runs: structuredClone(runs) }) }; }
    if (url.startsWith('/api/chat/live/items?')) {
      itemReads++;
      const query = new URLSearchParams(url.split('?')[1]);
      if (releaseItems) await new Promise(resolve => { releaseItems = resolve; });
      if (itemsAnswer === 'off') return { ok: false, status: 404, json: async () => ({ detail: 'not available' }) };
      const sessionId = query.get('session_id');
      assert.equal(query.get('turn_id'), runs[sessionId].turnId, 'the fill names the turn it fills');
      const answer = itemsOf(sessionId);
      return { ok: true, json: async () => answer };
    }
    if (url === '/api/chat/live') {
      const body = JSON.parse(options.body);
      const run = runs[body.session_id] = { turnId: `turn-${body.session_id}`, sessionTitle: 'Chat', prompt: body.message, text: '',
        startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [],
        handoffs: null, runId: null, error: null, revision: 1 };
      turns[body.session_id] = { ended: [] };
      tell({ type: 'started', sessionId: body.session_id, run: structuredClone(run) });
      return { ok: true, json: async () => ({ turn_id: run.turnId }) };
    }
    if (url === '/api/chat/live/stop') {
      const id = JSON.parse(options.body).session_id, run = runs[id];
      run.status = 'stopped'; run.revision++;
      tell({ type: 'update', sessionId: id, turnId: run.turnId, revision: run.revision, kind: 'turn', itemId: run.turnId,
        changes: { status: 'stopped', stopping: false, permission: null, error: null } });
      return { ok: true, json: async () => ({ stopping: true }) };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));

  // The server side of a turn, packet by packet, as services/chat_live.py sends them with chat_item_ids on.
  const server = sessionId => {
    const run = runs[sessionId], own = turns[sessionId], turn = run.turnId, item = (kind, id) => ({ kind, itemId: id, parentId: turn });
    const send = packet => { run.revision++; tell({ sessionId, turnId: turn, revision: run.revision, ...packet }); };
    return {
      chunk: text => { run.text += text; send({ type: 'chunk', chunk: text, ...item('text', `${turn}:text:${own.ended.length}`) }); },
      interim: () => { own.ended.push(run.text); run.text = ''; run.toolSteps.forEach(s => { s.text_at = 0; });
        send({ type: 'interim', ...item('text_end', `${turn}:text:${own.ended.length - 1}`) }); },
      step: value => { value = { at: 1, text_at: run.text.length, ...value }; run.toolSteps.push(value);
        send({ type: 'tool_step', value, ...item('tool_step', `${turn}:step:${run.toolSteps.length - 1}`) }); },
      event: value => { run.toolEvents.push(value); send({ type: 'tool_event', value, ...item('tool_event', `${turn}:event:${run.toolEvents.length - 1}`) }); },
      done: () => { run.status = 'done'; send({ type: 'update', changes: { status: 'done' }, ...item('turn', turn) }); },
    };
  };
  // What a window shows of a turn.
  const shown = entry => ({ text: entry.text, interim: entry.interim || [], steps: entry.toolSteps.map(s => `${s.id}:${s.phase}`),
    events: entry.toolEvents.map(e => e.path), status: entry.status });

  const watching = await import(moduleUrl + '#watching');
  const dropping = await import(moduleUrl + '#dropping');
  await watching.connect();
  await dropping.connect();
  const [watchFeed, dropFeed] = viewers;

  // 1. The feed drops mid-turn; the next packet it hears skips revisions. The window reads the turn's items and fills
  //    the hole by id: the narration lines it missed, the steps and events, the text; then it goes on as before.
  {
    watching.startTurn('a', 'Chat', 'Fix the header', []);
    await tick();
    const turn = server('a');
    turn.chunk('Reading the page.');
    turn.step({ id: 's1', phase: 'started' });
    assert.deepEqual(shown(dropping.getInFlight('a')).steps, ['s1:started']);
    dropFeed.active = false; dropFeed.onerror();               // the connection drops
    assert.equal(dropping.getInFlight('a').connected, false);
    turn.step({ id: 's1', phase: 'finished' });
    turn.interim();
    turn.chunk('Now the header.');
    turn.event({ path: 'index.html' });
    turn.interim();
    turn.step({ id: 's2', phase: 'started' });
    dropFeed.active = true;                                     // back, and the next packet skips ahead
    const reads = itemReads;
    turn.chunk('Updated the header.');
    await tick(); await tick();
    assert.equal(itemReads, reads + 1, 'the gap was filled from the turn\'s items');
    turn.step({ id: 's2', phase: 'finished' });
    turn.chunk(' Two files changed.');
    turn.done();
    await tick();
    const want = shown(watching.getInFlight('a'));
    assert.deepEqual(want, { text: 'Updated the header. Two files changed.', interim: ['Reading the page.', 'Now the header.'],
      steps: ['s1:started', 's1:finished', 's2:started', 's2:finished'], events: ['index.html'], status: 'done' });
    assert.deepEqual(shown(dropping.getInFlight('a')), want, 'the window that dropped shows what the one that watched shows');
    assert.equal(dropping.getInFlight('a').connected, true);
  }

  // 2. Packets that arrive while the fill is being read wait for it; those it already covered are not added again.
  {
    watching.startTurn('b', 'Chat', 'Go', []);
    await tick();
    const turn = server('b');
    turn.step({ id: 'x', phase: 'started' });
    dropFeed.active = false;
    turn.chunk('Narration.');
    turn.interim();
    dropFeed.active = true;
    releaseItems = true;                                         // the items read is slow
    turn.step({ id: 'x', phase: 'finished' });                  // skips ahead: the fill starts and waits
    await tick();
    turn.step({ id: 'y', phase: 'started' });                   // arrives while it waits: held
    turn.chunk('Answer.');
    assert.deepEqual(shown(dropping.getInFlight('b')).steps, ['x:started'], 'nothing painted across the hole');
    const release = releaseItems; releaseItems = null; release();
    await tick(); await tick(); await tick();
    assert.deepEqual(shown(dropping.getInFlight('b')), shown(watching.getInFlight('b')));
    assert.deepEqual(shown(dropping.getInFlight('b')).steps, ['x:started', 'x:finished', 'y:started'], 'each step once');
    assert.equal(dropping.getInFlight('b').text, 'Answer.');
    turn.done();
    await tick();
  }

  // 3. The reopened feed starts with a snapshot (routes/chat_routes.py): it brings the text and the steps; the fill
  //    brings the narration lines of the segments that ended while the window was away.
  {
    watching.startTurn('c', 'Chat', 'Go', []);
    await tick();
    const turn = server('c');
    turn.step({ id: 'p', phase: 'started' });
    dropFeed.active = false; dropFeed.onerror();
    turn.chunk('Looking around.');
    turn.interim();
    turn.chunk('Half an answer');
    dropFeed.active = true;
    const reads = itemReads;
    dropFeed.send({ type: 'snapshot', runs: structuredClone(runs) });
    await tick(); await tick();
    assert.equal(itemReads, reads + 1);
    assert.deepEqual(shown(dropping.getInFlight('c')), shown(watching.getInFlight('c')));
    assert.deepEqual(dropping.getInFlight('c').interim, ['Looking around.']);
    turn.done();
    await tick();
  }

  // 4. A turn stopped here while the fill was being read is not reopened by it, nor by the packets that waited.
  {
    watching.startTurn('d', 'Chat', 'Go', []);
    await tick();
    const turn = server('d');
    turn.chunk('Start.');
    dropFeed.active = false;
    turn.step({ id: 'q', phase: 'started' });
    dropFeed.active = true;
    releaseItems = true;
    turn.chunk(' More.');                                        // the gap: a fill starts and waits
    await tick();
    assert.equal(dropping.stopTurn('d'), true);
    await tick(); await tick();
    const release = releaseItems; releaseItems = null; release();
    await tick(); await tick(); await tick();
    const entry = dropping.getInFlight('d');
    assert.equal(entry.status, 'stopped', 'the fill did not reopen it');
    turn.chunk(' Late.');
    assert.equal(dropping.getInFlight('d').status, 'stopped');
    assert.ok(!dropping.getInFlight('d').text.includes('Late'), 'a stopped turn takes no late text');
  }

  // 5. A host without chat_gap_fill answers 404: the window reads the snapshot instead, and still shows no hole.
  {
    itemsAnswer = 'off';
    watching.startTurn('e', 'Chat', 'Go', []);
    await tick();
    const turn = server('e');
    turn.chunk('One.');
    dropFeed.active = false;
    turn.chunk(' Two.');
    dropFeed.active = true;
    const snaps = snapshotReads;
    turn.chunk(' Three.');
    await tick(); await tick(); await tick();
    assert.ok(snapshotReads > snaps, 'the snapshot was read');
    assert.equal(dropping.getInFlight('e').text, 'One. Two. Three.');
    itemsAnswer = 'on';
    turn.done();
    await tick();
  }

  // 6. Packets with no item ids (chat_item_ids off) are handled exactly as before: no gap fill is tried.
  {
    watching.startTurn('f', 'Chat', 'Go', []);
    await tick();
    const run = runs.f, reads = itemReads;
    run.revision += 5;
    tell({ type: 'chunk', sessionId: 'f', turnId: run.turnId, revision: run.revision, chunk: 'Plain' });
    await tick();
    assert.equal(itemReads, reads);
    assert.equal(dropping.getInFlight('f').text, 'Plain');
  }
  console.log('chatStream gap fill: ok');
})().catch(error => { console.error(error); process.exit(1); });
