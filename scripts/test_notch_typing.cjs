// What a person types or presses in the notch (static/js/notchShell.js, notchPanels.js, notchCall.js, notchComposer.js):
// a reply being written survives another chat finishing or an approval coming in between; "Type a message" in a call takes
// the keyboard and keeps its words when a device menu opens; the mute buttons say what they do now; Stop comes back when
// the turn did not stop or another chat takes the card; choosing a folder keeps the composer open; a model list that
// could not be read is read again. The real modules in a small page. Run: node scripts/test_notch_typing.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { relaunch, makePage, settle, Event } = require('./fixtures/tiny-dom.cjs');
relaunch(__filename);
const passed = [];
const failed = [];
const check = async (name, fn) => { try { await fn(); passed.push(name); } catch (error) { failed.push(name); console.error(`FAIL: ${name}\n${error.stack}`); } };
const press = (page, node) => node.dispatchEvent(new Event('click', { bubbles: true, detail: 1 }));
const type = (field, words) => { field.value = words; field.dispatchEvent(new Event('input')); };

async function notch({ models = async () => [], features = { redesign: true, actions: true, calls: true }, bridge: more = {}, stop = () => true } = {}) {
  let feed; const sent = [], keyboard = [];
  const chatStream = { subscribeAll: fn => { feed = fn; }, connect: async () => {}, sync: async () => {}, live: () => true, stopTurn: id => stop(id) };
  const mascot = document => ({ createMascot: ({ state } = {}) => { const node = document.createElement('kairos-mascot'); node.setAttribute('state', state || ''); return node; }, KAIROS_SPEC: {} });
  const stubs = { 'chatStream.js': chatStream, 'notchGlow.js': { createGlow: () => ({ set() {} }) } };
  const calls = {};
  const bridge = { setFocus: on => keyboard.push(on), onCallState: fn => { calls.state = fn; }, onCallBubble: fn => { calls.bubble = fn; }, callState: async () => null, setCalls() {}, setInteractive() {},
    callAsk: async (name, value) => { sent.push([name, value]); return name === 'mics' ? [{ id: '', label: 'System', chosen: true }] : true; }, ...more };
  const answers = { '/api/notch/features': () => features, '/api/auth/status': () => ({ username: 'sam', is_admin: true }), '/api/models/choices': models };
  const page = makePage({ stubs, globals: { fetch: async (url, options) => {
    if (options?.method === 'POST') { sent.push([url, JSON.parse(options.body)]); return { ok: true, status: 200, json: async () => ({ id: 'new1' }) }; }
    const found = answers[url]; if (!found) return { ok: true, status: 200, json: async () => (url.includes('agents') && !url.includes('inbox') ? [] : {}) };
    return { ok: true, status: 200, json: async () => found() };
  } } });
  Object.assign(stubs, { 'mascot.js': mascot(page.document) });
  for (const id of ['root', 'card', 'rest']) { const node = page.document.createElement('div'); node.id = id; page.document.body.append(node); }
  const { createNotchShell } = await page.run('notchShell.js');
  const shell = createNotchShell({ card: page.document.getElementById('card'), bridge, hideCard() {}, renderReadings() {}, refreshQuota() {} });
  await settle(20);
  const turn = (id, status, extra = {}) => feed(id, { sessionTitle: `Chat ${id}`, status, turnId: `t-${id}`, connected: true, text: 'Done. All good.', toolSteps: [], ...extra });
  const gone = id => feed(id, null);
  const $ = selector => page.document.querySelector(selector);
  return { page, shell, turn, gone, sent, keyboard, calls, $, label: name => $(`[aria-label="${name}"]`), press: node => press(page, node) };
}

(async () => {
  await check('a reply being written survives another chat finishing', async () => {
    const n = await notch();
    n.turn('a', 'processing'); n.turn('a', 'done');
    let field = n.$('.n-reply .n2-field'); assert.equal(field.getAttribute('aria-label'), 'Reply in Chat a');
    type(field, 'Please also check the totals');
    n.turn('b', 'processing'); n.turn('b', 'done');
    field = n.$('.n-reply .n2-field');
    assert.equal(field.getAttribute('aria-label'), 'Reply in Chat a', 'the panel being written in stays'); assert.equal(field.value, 'Please also check the totals');
    // An approval must be answered first; the words are there again afterwards.
    n.turn('c', 'processing', { permission: { id: 'p1', tool: 'shell', title: 'Run a command', choices: [] } });
    assert.equal(n.$('.n-reply'), null);
    n.turn('c', 'processing', { permission: null });
    field = n.$('.n-reply .n2-field'); assert.equal(field.value, 'Please also check the totals');
    n.press(n.label('Send message')); await settle();
    const reply = n.sent.find(([url]) => url === '/api/chat/live');
    assert.equal(reply[1].message, 'Please also check the totals'); assert.equal(reply[1].session_id, 'a');
    // Sent: now the chat that finished meanwhile gets its turn, with an empty field.
    assert.equal(n.$('.n-reply .n2-field').getAttribute('aria-label'), 'Reply in Chat b'); assert.equal(n.$('.n-reply .n2-field').value, '');
  });
  await check('with nothing typed the newest finished chat shows, as before', async () => {
    const n = await notch();
    n.turn('a', 'processing'); n.turn('a', 'done'); n.turn('b', 'processing'); n.turn('b', 'done');
    assert.equal(n.$('.n-reply .n2-field').getAttribute('aria-label'), 'Reply in Chat b');
  });
  await check('typing into a call', async () => {
    const n = await notch();
    n.calls.state({ active: true, inNotch: true, state: 'listening', micMuted: false, voiceMuted: false });
    n.keyboard.length = 0; n.press(n.label('Type a message')); await settle();
    let field = n.label('Type to Kip');
    assert.ok(n.page.document.activeElement === field, 'the field has the keyboard'); assert.equal(n.keyboard.at(-1), true, 'and so has the window');
    type(field, 'half a line'); n.press(n.label('Choose a microphone')); await settle();
    field = n.label('Type to Kip'); assert.equal(field.value, 'half a line', 'a device menu does not cost the words'); assert.equal(n.keyboard.at(-1), true);
    field.dispatchEvent(new Event('keydown', { key: 'Enter' })); assert.deepEqual(n.sent.at(-1), ['send', 'half a line']); assert.equal(field.value, '');
    n.press(n.label('Type a message')); await settle(); assert.equal(n.label('Type to Kip'), null); assert.equal(n.keyboard.at(-1), false, 'put away, the keyboard goes back');
  });
  await check('the mute buttons in the open call follow the call', async () => {
    const n = await notch();
    const state = { active: true, inNotch: true, state: 'listening', micMuted: false, voiceMuted: false };
    n.calls.state(state);
    const [mic, , voice] = n.$('.n-call-tools').children, before = mic.innerHTML;
    assert.equal(mic.getAttribute('aria-label'), 'Mute yourself');
    n.calls.state({ ...state, micMuted: true, voiceMuted: true });
    const [mic2, , voice2] = n.$('.n-call-tools').children;
    assert.equal(mic2.getAttribute('aria-label'), 'Unmute yourself'); assert.equal(mic2.title, 'Unmute yourself'); assert.notEqual(mic2.innerHTML, before);
    assert.equal(voice2.getAttribute('aria-label'), 'Unmute Kip'); assert.ok(voice);
    n.calls.state(state); assert.equal(n.$('.n-call-tools').children[0].getAttribute('aria-label'), 'Mute yourself');
  });
  await check('Stop says Stopping only while that turn is stopping', async () => {
    const n = await notch({ stop: () => true });
    n.turn('a', 'processing');
    const stop = n.$('.n-stop'); n.press(stop); n.turn('a', 'processing', { stopping: true });
    assert.equal(stop.disabled, true); assert.equal(stop.title, 'Stopping');
    n.turn('a', 'processing', { stopping: false }); assert.equal(stop.disabled, false, 'it did not stop: Stop can be pressed again'); assert.equal(stop.title, 'Stop this reply');
    n.turn('a', 'processing', { stopping: true }); n.turn('b', 'processing'); n.gone('a');
    assert.equal(stop.hidden, false); assert.equal(stop.disabled, false, 'the next chat on the card can be stopped');
  });
  await check('choosing a folder keeps the composer open', async () => {
    let choose; const n = await notch({ models: async () => [{ id: 'm1', name: 'Model one' }], bridge: { pickFolder: () => new Promise(resolve => { choose = resolve; }) } });
    n.press(n.$('#notch-kip')); await settle();
    type(n.$('.n-compose2 .n2-field'), 'Tidy this folder');
    n.press(n.label('Choose a folder')); n.page.window.dispatchEvent(new Event('blur'));   // the system's dialog takes the keyboard
    assert.ok(n.$('.n-compose2'), 'the composer stays behind the dialog');
    choose('C:\\work\\plans'); await settle();
    assert.equal(n.$('.n-compose2 .n2-field').value, 'Tidy this folder'); assert.ok(n.label('Folder: C:\\work\\plans. Click to change.')); assert.equal(n.keyboard.at(-1), true);
    n.press(n.label('Add')); n.page.window.dispatchEvent(new Event('blur')); assert.ok(n.$('.n-compose2'), 'the file dialog too');
    n.$('.n-compose2').querySelector('input').dispatchEvent(new Event('cancel'));
    n.page.window.dispatchEvent(new Event('blur')); assert.equal(n.$('.n-compose2'), null, 'clicking another window still closes it');
  });
  await check('after a send the next chat starts with no folder and Ask first', async () => {
    const n = await notch({ models: async () => [{ id: 'm1', name: 'Model one' }], bridge: { pickFolder: async () => 'C:\\work\\plans' } });
    n.press(n.$('#notch-kip')); await settle();
    n.press(n.label('Choose a folder')); await settle(); type(n.$('.n-compose2 .n2-field'), 'Go'); n.press(n.label('Send message')); await settle(20);
    assert.ok(n.sent.some(([url]) => url.endsWith('/workspace')));
    n.press(n.$('#notch-kip')); await settle(); assert.ok(n.label('Choose a folder')); assert.ok(n.label('Permission mode: Ask first'));
  });
  await check('a model list that could not be read is read again', async () => {
    let ok = false, reads = 0; const n = await notch({ models: async () => { reads++; if (!ok) throw new Error('down'); return [{ id: 'm1', name: 'Model one' }]; } });
    n.press(n.$('#notch-kip')); await settle(); assert.equal(reads, 1);
    type(n.$('.n-compose2 .n2-field'), 'Hello'); n.press(n.label('Send message')); await settle(12);
    assert.doesNotMatch(n.$('.n-compose2 .n2-note').textContent, /Add a model/, 'a failed read is not "no model"');
    ok = true; n.page.window.dispatchEvent(new Event('blur')); n.press(n.$('#notch-kip')); await settle();
    assert.ok(n.label('Model: Model one. Choose another.')); assert.equal(n.$('.n-compose2 .n2-field').value, 'Hello');
  });
  await check('a long menu scrolls', async () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'static', 'css', 'notch-v2.css'), 'utf8');
    assert.ok(/body\.n2 \.n2-menu\{[^}]*overflow-y:auto/.test(css) && /body\.n2 \.n2-menu-row\{flex:none;/.test(css));
    assert.ok(/menuNode\.style\.maxHeight = /.test(fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'notchComposer.js'), 'utf8')));
  });
  console.log(`${passed.length} of ${passed.length + failed.length} passed: ${passed.join('; ')}`);
  process.exit(failed.length ? 1 : 0);
})();
