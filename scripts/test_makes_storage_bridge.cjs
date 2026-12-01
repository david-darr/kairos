// An app's storage through the Makes bridge (Makes unit D, decision D4, 2026-11-30): the real static/js/makesBridge.js.
// Run: node scripts/test_makes_storage_bridge.cjs   (scripts/test_makes_gallery.py runs it too)
//
//   host  createMakesBridge answers storage/get|set|remove|keys|clear through onStorage, which the pane binds to the make
//         it shows (the app names no make); keys are checked; calls are rate limited; a refusal reaches the app as an
//         error; a message from another window or channel is not heard; a destroyed bridge answers nothing.
//   page  the shim's window.kairos.storage sends those calls on its channel and resolves each with the host's answer
//         (rejecting a refusal), and keeps only plain data.
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

(async () => {
  const bridge = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'makesBridge.js')).href);
  const { createMakesBridge, pageShim, MAKES_LIMITS, STORAGE_OPS } = bridge;
  assert.deepEqual(STORAGE_OPS, ['get', 'set', 'remove', 'keys', 'clear']);

  // -- host -----------------------------------------------------------------------------------------------------------
  let now = 0;
  const sent = [];
  const frame = { postMessage: message => sent.push(message) };
  const calls = [];
  const store = new Map();
  const host = createMakesBridge({ getWindow: () => frame, channel: 'chan1234', clock: () => now,
    onStorage: async (op, params) => {
      calls.push([op, params]);
      if (op === 'set') { if (params.value === 'too big') throw new Error("This app's storage is full (5 MB per app)."); store.set(params.key, params.value); return { ok: true }; }
      if (op === 'get') return { value: store.has(params.key) ? store.get(params.key) : null };
      if (op === 'remove') { store.delete(params.key); return { ok: true }; }
      if (op === 'keys') return { keys: [...store.keys()].sort() };
      store.clear(); return { ok: true };
    } });
  const msg = (method, params, id, extra = {}) => ({ source: frame, data: { jsonrpc: '2.0', method, params, id, channel: 'chan1234', ...extra } });
  const last = () => sent.at(-1);

  await host.handle(msg('storage/set', { key: 'todo', value: [{ text: 'Milk' }], makeId: 'ffffffffffff' }, 1));
  assert.deepEqual(calls.at(-1), ['set', { key: 'todo', value: [{ text: 'Milk' }] }], 'only key and value reach the host: the app names no make');
  assert.deepEqual(last(), { jsonrpc: '2.0', id: 1, result: { ok: true } });
  await host.handle(msg('storage/get', { key: 'todo' }, 2));
  assert.deepEqual(last().result, { value: [{ text: 'Milk' }] });
  await host.handle(msg('storage/keys', {}, 3));
  assert.deepEqual(last().result, { keys: ['todo'] });
  await host.handle(msg('storage/set', { key: 'x', value: 'too big' }, 4));
  assert.deepEqual(last(), { jsonrpc: '2.0', id: 4, error: { code: -32000, message: "This app's storage is full (5 MB per app)." } });
  for (const [params, id] of [[{}, 5], [{ key: '' }, 6], [{ key: 'k'.repeat(MAKES_LIMITS.keyChars + 1) }, 7], [{ key: 7 }, 8]]) {
    const before = calls.length;
    await host.handle(msg('storage/get', params, id));
    assert.equal(last().error.code, -32602, JSON.stringify(params));
    assert.equal(calls.length, before, 'a bad key never reaches the host');
  }
  // Another window, another channel: not heard.
  const before = calls.length;
  assert.equal(await host.handle({ source: {}, data: msg('storage/get', { key: 'todo' }, 9).data }), false);
  assert.equal(await host.handle(msg('storage/get', { key: 'todo' }, 10, { channel: 'other123' })), false);
  assert.equal(calls.length, before);
  // Rate limited: 40 in ten seconds, then refused until the window passes.
  host.limits.storage.reset();
  for (let i = 0; i < MAKES_LIMITS.storage[0].count; i++) await host.handle(msg('storage/get', { key: 'todo' }, 100 + i));
  await host.handle(msg('storage/get', { key: 'todo' }, 200));
  assert.deepEqual(last().error, { code: -32000, message: 'That app is using its storage too fast.' });
  now += MAKES_LIMITS.storage[0].ms;
  await host.handle(msg('storage/get', { key: 'todo' }, 201));
  assert.deepEqual(last().result, { value: [{ text: 'Milk' }] });
  // No storage hook (an older host): refused, never silently dropped.
  const bare = createMakesBridge({ getWindow: () => frame, channel: 'chan1234' });
  await bare.handle(msg('storage/get', { key: 'a' }, 300));
  assert.equal(last().error.code, -32601);
  host.destroy();
  const count = sent.length;
  await host.handle(msg('storage/get', { key: 'todo' }, 301));
  assert.equal(sent.length, count, 'a destroyed bridge answers nothing');

  // -- page (the shim, run in a small fake window) ---------------------------------------------------------------------
  const listeners = {};
  const posted = [];
  const page = {
    __kairosHost: undefined, document: { readyState: 'loading', addEventListener() {}, documentElement: { style: { setProperty() {} } } },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    setTimeout, clearTimeout, Promise, JSON, Object, String, Error,
  };
  page.window = page;
  page.parent = { postMessage: message => posted.push(message) };
  vm.createContext(page);
  vm.runInContext(pageShim('chan1234'), page);
  const deliver = data => listeners.message.forEach(fn => fn({ source: page.parent, data }));
  const storage = page.kairos.storage;
  assert.ok(Object.isFrozen(storage), 'the app cannot swap kairos.storage');
  const got = storage.get('todo');
  const ask = posted.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify([ask.method, ask.params, ask.channel])), ['storage/get', { key: 'todo' }, 'chan1234']);
  deliver({ jsonrpc: '2.0', id: ask.id, result: { value: { n: 1 } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await got)), { n: 1 });
  const missing = storage.get('none');
  deliver({ jsonrpc: '2.0', id: posted.at(-1).id, result: { value: null } });
  assert.equal(await missing, null);
  const refused = storage.set('big', 'x');
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1).params)), { key: 'big', value: 'x' });
  deliver({ jsonrpc: '2.0', id: posted.at(-1).id, error: { code: -32000, message: 'full' } });
  await assert.rejects(refused, /full/);
  // Plain data only: functions are dropped, a cycle is refused before anything is sent.
  const count2 = posted.length;
  const cyclic = {}; cyclic.self = cyclic;
  await assert.rejects(storage.set('c', cyclic), /plain data/);
  assert.equal(posted.length, count2);
  storage.set('f', { keep: 1, drop() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1).params.value)), { keep: 1 });
  deliver({ jsonrpc: '2.0', id: posted.at(-1).id, result: { ok: true } });
  // An answer from another window is ignored.
  const keys = storage.keys();
  const id = posted.at(-1).id;
  listeners.message.forEach(fn => fn({ source: {}, data: { jsonrpc: '2.0', id, result: { keys: ['evil'] } } }));
  deliver({ jsonrpc: '2.0', id, result: { keys: ['a', 'b'] } });
  assert.deepEqual(JSON.parse(JSON.stringify(await keys)), ['a', 'b']);
  console.log('PASS: the Makes bridge answers an app\'s storage for the host\'s own make, checks keys and rate limits; the shim resolves and refuses as told.');
})().catch(error => { console.error(error); process.exit(1); });
