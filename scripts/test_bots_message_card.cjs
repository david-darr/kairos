// Message bots on the Team map (F105; host feature bots_message_card), in plain Node: who is chosen, the words of a result, and
// the sending (static/js/botsMessageModel.js) against a stand-in of the bot-chat routes that keeps receipts as
// core/bot_chat_store.py does. Run: node scripts/test_bots_message_card.cjs. The card itself: ui-smoke --bots-message24-only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '..');
const load = file => import(pathToFileURL(path.join(root, 'static', 'js', file)).href);
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const pause = ms => new Promise(done => setTimeout(done, ms));

(async () => {
  const M = await load('botsMessageModel.js');
  const map = await load('botsTeamMapModel.js');
  const bot = (id, name, title) => ({ id, name, title });
  const data = map.mapData({ departments: [
    { id: 'orbit', name: 'Orbit team', members: [bot('nora', 'Nora', 'Team lead'), bot('pia', 'Pia', 'Designer'), bot('milo', 'Milo', 'Research'), bot('indigo', 'Indigo', 'Editor')] },
    { id: 'desk', name: 'Desk', members: [bot('scout', 'Scout', 'Job postings'), bot('arch', 'Archivist', 'Files notes')] },
    { id: 'money', name: 'Money', members: [] }] });
  const orbit = ['nora', 'pia', 'milo', 'indigo'];
  let checks = 0;
  const check = async (name, run) => { try { await run(); checks++; } catch (error) { error.message = `${name}: ${error.message}`; throw error; } };

  // -- Choosing ----------------------------------------------------------------------------------------------------------
  await check('a whole team is one chip, all bots are Everyone', () => {
    const names = ids => M.chips(ids, data).map(chip => chip.name);
    assert.deepEqual(names([]), []);
    assert.deepEqual(names([...orbit, 'scout']), ['Orbit team', 'Scout']);
    assert.deepEqual(names(['pia', 'scout']), ['Pia', 'Scout']);
    assert.deepEqual(names([...orbit, 'scout', 'arch']), ['Everyone']);
    const lone = map.mapData({ departments: [{ id: 'a', name: 'Solo', members: [bot('x', 'Xan')] }] });
    assert.deepEqual(M.chips(['x'], lone).map(chip => chip.name), ['Xan'], 'one bot reads as itself, not as its team or Everyone');
  });
  await check('a box says all, none or some', () => {
    const members = data.departments[0].members;
    assert.deepEqual([M.boxState(members, []), M.boxState(members, ['pia']), M.boxState(members, orbit)], ['false', 'mixed', 'true']);
  });
  await check('the list: everyone, teams and bots; typing filters it', () => {
    assert.deepEqual(M.listRows(data).map(row => `${row.name} ${row.note}`), ['Everyone 6', 'Orbit team 4', 'Nora Team lead', 'Pia Designer', 'Milo Research', 'Indigo Editor', 'Desk 2', 'Scout Job postings', 'Archivist Files notes']);
    assert.deepEqual(M.listRows(data, '@sc').map(row => row.name), ['Scout']);
    assert.deepEqual(M.listRows(data, 'orbit').map(row => row.name), ['Orbit team']);
    assert.deepEqual(M.listRows(data, '@orly'), []);
  });
  await check('@name in the message chooses that bot; its chip can still be taken away', () => {
    const c = M.createChoice();
    c.setText('Hi @pia', data); assert.deepEqual(c.chosen(data), ['pia']);
    c.set(['pia'], false); assert.deepEqual(c.chosen(data), [], 'the name is still in the text');
    c.setText('Hi @pia and', data); assert.deepEqual(c.chosen(data), []);
    c.setText('Hi', data); c.setText('Hi @pia', data); assert.deepEqual(c.chosen(data), ['pia'], 'written again, chosen again');
    c.set(['scout'], true); c.set(['scout'], false); c.setText('@scout', data); assert.deepEqual(c.chosen(data), ['scout'], 'an earlier pick taken back does not block the name');
    c.settle(data); assert.deepEqual(c.chosen(data), ['scout'], 'To stays filled in when the text has gone');
    c.only(orbit); assert.deepEqual(c.chosen(data), orbit);
    for (const text of ['Write to info@money.com', 'x@everyone.org', 'ada@pia.co', '@money.com', 'npm i @pia/core']) { const one = M.createChoice(); one.setText(text, data); assert.deepEqual(one.chosen(data), [], text); }
    c.setText('@everyone', data); assert.equal(c.chosen(data).length, 6);
  });

  // -- A stand-in server -------------------------------------------------------------------------------------------------
  // One main conversation per bot (none until it is made), a leaf that must match, and one stored answer per send id.
  function server({ busy = [], empty = [], broken = {} } = {}) {
    const s = { chats: new Map(), posts: [], messages: [], made: 0, running: 0, most: 0, broken, moves: {} };
    const chat = id => { if (!s.chats.has(id) && !empty.includes(id)) s.chats.set(id, { sid: `chat-${id}`, leaf: `leaf-${id}`, receipts: new Map() }); return s.chats.get(id); };
    s.request = async (url, { method = 'GET', body } = {}) => {
      s.running++; s.most = Math.max(s.most, s.running);
      try {
        await pause(2);
        let hit = /^\/api\/agents\/([^/]+)\/threads$/.exec(url);
        if (hit) {
          const wrong = s.broken[hit[1]]?.(method === 'GET' ? 'threads' : 'make'); if (wrong) throw wrong;
          if (method === 'GET') return { main_id: chat(hit[1])?.sid || null };
          s.made++; s.chats.set(hit[1], { sid: `chat-${hit[1]}`, leaf: null, receipts: new Map() }); return { id: `chat-${hit[1]}` };
        }
        hit = /^\/api\/bot-chat\/chat-([^/]+)\/(state|send)$/.exec(url);
        const id = hit[1], c = s.chats.get(id);
        const wrong = s.broken[id]?.(hit[2]); if (wrong) throw wrong;
        if (!c) throw new Error('404: conversation not found');
        if (hit[2] === 'state') { const leaf = c.leaf; if (s.moves[id]-- > 0) c.leaf += '+'; return { active_leaf_id: leaf }; }
        s.posts.push({ id, ...body });
        if (c.receipts.has(body.send_id)) return { ...c.receipts.get(body.send_id), replayed: true };
        if (c.leaf !== body.expected_leaf_id) throw new Error('409: Conversation changed. Reload and try again.');
        const queued = busy.includes(id), answer = { accepted: true, queued, queue_id: queued ? 'q1' : null, reason: queued ? 'busy' : null };
        c.receipts.set(body.send_id, answer); s.messages.push(id); c.leaf = `said-${body.send_id}`;
        const lost = s.broken[id]?.('answer'); if (lost) throw lost;
        return answer;
      } finally { s.running--; }
    };
    return s;
  }
  let n = 0;
  const sends = (s, more = {}) => M.createSends({ request: s.request, newId: () => `send-${++n}-0000`, ...more });
  const five = data.bots.filter(b => b.id !== 'arch');
  const words = batch => M.rowsInOrder(batch).map(row => `${row.name}: ${M.rowWords(row, batch)}`);

  await check('one message to five bots, a few at once, a result for each', async () => {
    const s = server({ busy: ['nora'], empty: ['milo'] }), seen = [];
    const { batch, done } = sends(s, { onChange: b => seen.push(M.titleOf(b)) }).start(five, 'What is open?');
    assert.equal(M.titleOf(batch), 'Sending to 5 bots'); assert.ok(M.going(batch)); assert.ok(words(batch).every(line => line.endsWith('Sending…')));
    await done;
    assert.deepEqual([...new Set(seen)], ['Sending to 5 bots', 'Sent to all 5']);
    assert.deepEqual(words(batch), ['Nora: Sent. Answers after this job.', 'Pia: Got it', 'Milo: Got it', 'Indigo: Got it', 'Scout: Got it']);
    assert.deepEqual(batch.rows.map(M.markOf), ['clock', 'check', 'check', 'check', 'check']);
    assert.equal(s.made, 1, 'a conversation is started only for the bot that had none');
    assert.ok(s.most > 1 && s.most <= M.AT_ONCE, `at once: ${s.most}`);
    assert.equal(new Set(s.posts.map(post => post.send_id)).size, 5, 'each bot has its own send id');
    assert.deepEqual(Object.keys(s.posts[0]).sort(), ['expected_leaf_id', 'id', 'pressed', 'send_id', 'text'], 'the same fields a bot page sends');
    assert.equal(s.posts[0].pressed, false, 'typed, never a suggested reply');
  });
  await check('a bot chosen twice gets it once', async () => {
    const s = server(); await sends(s).start([five[1], five[1], five[1]], 'Hi').done; assert.deepEqual(s.messages, ['pia']);
  });
  await check('one that failed comes first, and Try again goes only to it', async () => {
    let down = true;
    const s = server({ busy: ['nora'], empty: ['scout'], broken: { scout: at => (at === 'make' && down ? new Error('500: Internal Server Error') : null) } });
    const all = sends(s), { batch, done } = all.start(five, 'What is open?'); await done;
    assert.equal(M.titleOf(batch), 'Sent to 4 of 5');
    assert.equal(words(batch)[0], 'Scout: Not sent. Its chat could not start.'); assert.equal(M.sameFailure(batch), false);
    down = false; const before = s.posts.length;
    const again = all.again(batch, 'scout'); assert.equal(M.titleOf(batch), 'Sent to 4 of 5', 'one more try does not start the title over'); await again;
    assert.deepEqual(s.posts.slice(before).map(post => post.id), ['scout']);
    assert.equal(M.titleOf(batch), 'Sent to all 5');
    assert.equal(words(batch)[0], 'Scout: Got it on the second try', 'and it keeps its place');
    await all.again(batch); assert.equal(s.messages.length, 5, 'those that got it are never sent to again');
  });
  await check('an answer that was lost: trying again does not send twice', async () => {
    let lost = 2;
    const s = server({ broken: { pia: at => (at === 'answer' && lost-- > 0 ? new TypeError('Failed to fetch') : null) } });
    const all = sends(s), { batch, done } = all.start([five[1]], 'Hi'); await done;
    assert.equal(words(batch)[0], 'Pia: Not confirmed. Kairos could not be reached.', 'it may have it, so the card does not say it was not sent');
    assert.equal(M.titleOf(batch), 'Not confirmed'); assert.deepEqual(s.messages, ['pia']);
    await all.again(batch); await all.again(batch);
    assert.deepEqual(s.messages, ['pia']); assert.equal(new Set(s.posts.map(post => post.send_id)).size, 1); assert.equal(batch.rows[0].state, 'got');
  });
  await check('two presses at once are one try', async () => {
    let down = true;
    const s = server({ broken: { pia: at => (at === 'send' && down ? new Error('500: down') : null) } });
    const all = sends(s), { batch, done } = all.start([five[1]], 'Hi'); await done; down = false;
    await Promise.all([all.again(batch), all.again(batch, 'pia')]); assert.equal(s.posts.length, 1); assert.equal(batch.rows[0].tries, 2);
  });
  await check('when it may have arrived, a lost chat is not replaced by another', async () => {
    let step = 0;
    const s = server({ broken: { pia: at => (at === 'answer' ? new TypeError('Failed to fetch') : at === 'state' && step ? new Error('404: conversation not found') : null) } });
    const all = sends(s), { batch, done } = all.start([five[1]], 'Hi'); await done;
    step = 1; const sid = batch.rows[0].sid; await all.again(batch); await all.again(batch);
    assert.equal(batch.rows[0].sid, sid); assert.deepEqual(s.messages, ['pia']); assert.match(words(batch)[0], /Its chat is gone/);
  });
  await check('a chat that moves on while the bot writes is read again', async () => {
    const s = server({ busy: ['nora'] }); s.moves.nora = 2;
    const { batch, done } = sends(s).start([five[0]], 'Hi'); await done;
    assert.equal(batch.rows[0].state, 'queued'); assert.equal(s.messages.length, 1); assert.equal(s.posts.length, 3);
  });
  await check('one slow bot does not hold up the rest, and a late try sends nothing more', async () => {
    const s = server(), real = s.request; let slow = true;
    const request = async (url, init) => { if (slow && url.includes('/nora/')) await pause(1500); return real(url, init); };
    const all = M.createSends({ request, newId: () => `send-${++n}-0000`, lateMs: 1000 });
    const { batch, done } = all.start(five, 'Hi'), got = () => batch.rows.filter(row => row.state === 'got').length;
    for (let i = 0; i < 90 && got() < 4; i++) await pause(10);
    assert.equal(got(), 4); assert.equal(batch.rows[0].state, 'sending');
    await done; assert.equal(words(batch)[0], 'Nora: Not sent. Kairos did not answer.');
    await pause(700); assert.ok(!s.messages.includes('nora'), 'the late try stopped where it was');
    slow = false; await all.again(batch, 'nora'); assert.equal(s.messages.filter(id => id === 'nora').length, 1);
  });
  await check('all of them for one reason: one button at the top', async () => {
    const off = () => new TypeError('Failed to fetch');
    const s = server({ broken: { pia: off, scout: off, milo: off } }), all = sends(s);
    let { batch, done } = all.start([five[1], five[4]], 'Hi'); await done;
    assert.equal(M.titleOf(batch), 'Not sent'); assert.ok(M.sameFailure(batch)); assert.equal(M.againLabel(batch), 'Try both again');
    assert.deepEqual(words(batch), ['Pia: Kairos could not be reached.', 'Scout: Kairos could not be reached.']);
    ({ batch, done } = all.start([five[1], five[2], five[4]], 'Hi')); await done; assert.equal(M.againLabel(batch), 'Try all again');
    ({ batch, done } = all.start([five[1]], 'Hi')); await done; assert.equal(M.sameFailure(batch), false, 'a single one keeps its own Try again');
  });
  await check('settings that could not be saved stop that bot only', async () => {
    const s = server(), { batch, done } = sends(s, { flush: async id => ({ ok: id !== 'pia' }) }).start(five, 'Hi'); await done;
    assert.equal(words(batch)[0], 'Pia: Not sent. Its settings are not saved.'); assert.ok(!s.messages.includes('pia')); assert.equal(s.messages.length, 4);
  });
  await check('every refusal has a reason that fits its row', () => {
    const cap = /CAP_TEXT = "([^"]+)"/.exec(read('services/bot_spend.py'))[1];
    assert.equal(M.reason(new Error(`409: ${cap}`)), 'Spending limit reached.', "the server's own words for the monthly cap");
    for (const code of [0, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503, 504]) for (const step of ['settings', 'chat', 'read', 'send']) {
      const line = M.reason(code ? new Error(`${code}: Something long that the server said about it`) : new TypeError('Failed to fetch'), step);
      assert.ok(line.length <= 28 && line.endsWith('.'), `${code} ${step}: ${line}`);
    }
    assert.equal(M.reason({ late: true }), 'Kairos did not answer.');
  });
  await check('beside the card the map fits the room left, as drawn', () => {
    const tiles = [{ x: 52, y: 44, width: 300, height: 278 }, { x: 456, y: 44, width: 300, height: 170 }];
    const at = map.fitBeside(tiles, { width: 624, height: 790 });
    assert.equal(Math.round(at.scale * 100), 83); assert.ok(Math.abs(52 * at.scale + at.x - 20) < .01); assert.ok(Math.abs(44 * at.scale + at.y - 44 * at.scale) < .01);
  });

  // -- Only a person's press -----------------------------------------------------------------------------------------------
  await check('on by default, off until it has been read, and no tool or server path of its own', () => {
    assert.match(read('core/host_features.py'), /"bots_message_card": True,/);
    assert.match(read('routes/bot_pulse_routes.py'), /"bots_message_card"/);
    const python = ['core', 'services', 'routes'].flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(name => name.endsWith('.py')).map(name => `${dir}/${name}`)).filter(file => /bots_message_card|botsMessage(Card|Model)/.test(read(file)));
    assert.deepEqual(python.sort(), ['core/host_features.py', 'routes/bot_pulse_routes.py']);
    const users = fs.readdirSync(path.join(root, 'static', 'js')).filter(name => name.endsWith('.js') && /botsMessageCard\.js'/.test(read(`static/js/${name}`)));
    assert.deepEqual(users, [], 'only the Team map opens the card'); assert.match(read('static/js/views/botsTeamMap.js'), /import\('\.\.\/botsMessageCard\.js'\)/);
  });
  console.log(`PASS: message bots (${checks} checks)`);
})().catch(error => { console.error(error); process.exitCode = 1; });
