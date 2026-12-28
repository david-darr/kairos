// The call in a browser (static/js/callBrowserFloat.js; F87): the tab title, when the small window opens and closes, the card
// that waits in the call's chat and its answer, the button, and that the desktop app has none of it. Plain node, fakes for the browser.
// Run: node scripts/test_call_browser_float.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = name => fs.readFileSync(`static/js/${name}`, 'utf8');
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
(async () => {
  const settings = { onTop: true, captions: true }, settingListeners = [];
  globalThis.__t = { settings, settingListeners };
  const head = `const api = null, CALL_ICONS = { openTop: '' }, drawTopWindow = null, callFeature = async () => true, callChoice = () => 'medium';
    const callSetting = n => __t.settings[n], setCallSetting = (n, v) => { __t.settings[n] = v; for (const f of __t.settingListeners) f(n, v); }, onCallSetting = f => __t.settingListeners.push(f);
    const el = (tag, attrs = {}, children = []) => ({ tag, ...attrs, children, attributes: {}, setAttribute(k, v) { this.attributes[k] = v; }, append(n) { this.children.push(n); }, remove() { this.gone = true; } });\n`;
  const src = head + read('callTopModel.js').replace(/^export /gm, '') + read('callBrowserFloat.js').replace(/^import .*;\r?\n/gm, '');
  const m = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

  // The title follows the call and gives the page its own back.
  let at = 1000000; const titleDoc = { title: 'Kairos' }, timers = [];
  const watch = m.watchTabTitle({ doc: titleDoc, now: () => at, setTimer: fn => (timers.push(fn), timers.length), clearTimer: () => {} });
  watch.set({ active: true, startedAt: at - 134000 }); assert.equal(titleDoc.title, '● Call · 2:14');
  at += 1000; timers.at(-1)(); assert.equal(titleDoc.title, '● Call · 2:15');
  watch.ask(true); assert.equal(titleDoc.title, '● Needs you · 2:15'); watch.ask(false); assert.equal(titleDoc.title, '● Call · 2:15');
  watch.set({ active: false }); assert.equal(titleDoc.title, 'Kairos', 'the page title comes back when the call ends');
  watch.set({ active: true, startedAt: at }); titleDoc.title = 'Chat'; watch.stop(); assert.equal(titleDoc.title, 'Kairos', 'stop() restores what it replaced');

  // A browser, a call in a chat, and what they are asked.
  function setup({ auto = true, app = false, pip = true, feature = async () => true, request = async () => ({}), refuse = false } = {}) {
    const t = { handlers: {}, on: {}, asked: [], windows: [], drawn: [], cleared: [], sent: [], entries: {}, waits: [], title: [] };
    t.doc = { visibilityState: 'visible', addEventListener: (n, f) => { t.on[n] = f; } };
    t.win = { focused: 0, focus() { this.focused++; }, navigator: { mediaSession: { setActionHandler: (n, f) => { if (!auto) throw new TypeError(n); t.handlers[n] = f; } } } };
    if (pip) t.win.documentPictureInPicture = { requestWindow: async size => {
      t.asked.push(size); if (t.refuse) throw new Error('needs a press');
      const small = { document: {}, addEventListener(n, f) { this.hide = f; }, close() { this.closed = true; this.hide?.(); } };
      t.windows.push(small); return small; } };
    t.refuse = refuse; if (app) t.win.jarvis = { callFloat: {} };
    const stream = { subscribeState: f => { t.state = f; return () => { t.unfollowed = true; }; }, getInFlight: id => t.entries[id] || null, clearPermission: (s, id) => t.cleared.push([s, id]) };
    t.top = m.createTopCall({ win: t.win, doc: t.doc, feature, stream: async () => stream, now: () => at, setTimer: fn => { t.waits.push(fn); return t.waits.length; }, clearTimer: () => {}, title: () => ({ ask: on => t.title.push(on) }),
      request: async (url, options) => { t.sent.push([url, JSON.parse(options.body)]); return request(url); }, mirror: () => ({ ready: Promise.resolve(), stop() { t.mirrorOff = true; } }),
      draw: given => { const ui = { ...given, painted: 0, paint() { ui.painted++; }, styled() { ui.ready = true; }, remove() { ui.gone = true; } }; t.drawn.push(ui); return ui; } });
    t.source = { name: () => 'Kairos', face: null, sessionId: () => 'c1', line: () => ({ state: 'listening', text: 'Listening' }), toggleMic() {}, toggleVoice() {}, send: text => { t.typed = text; return true; }, hangup() { t.hung = (t.hung || 0) + 1; }, goTo() { t.went = t.win.focused; }, devices: {} };
    t.call = more => t.top.update(t.source, { active: true, state: 'listening', startedAt: at - 134000, ...more });
    return t;
  }
  let t = setup(); await tick();
  assert.equal(t.handlers.enterpictureinpicture, null, 'no call: a tab switch opens nothing');
  t.call(); await tick(); assert.equal(typeof t.handlers.enterpictureinpicture, 'function');
  // Opened by itself, it goes when the person is back; the call goes on.
  t.doc.visibilityState = 'hidden'; t.handlers.enterpictureinpicture({}); await tick();
  assert.deepEqual(t.asked, [{ width: 340, height: 168 }]); assert.equal(t.top.isOpen(), true); assert.equal(t.drawn[0].ready, true);
  t.waits.splice(0).forEach(f => f()); assert.equal(t.top.isOpen(), true, 'still away: it stays');
  t.doc.visibilityState = 'visible'; t.on.visibilitychange(); assert.equal(t.top.isOpen(), false); assert.equal(t.windows[0].closed, true); assert.equal(t.hung, undefined, 'closing it never ends the call'); assert.ok(t.drawn[0].gone && t.mirrorOff);
  // Back before it was there: it goes too, a moment later.
  t.handlers.enterpictureinpicture({}); await tick(); t.waits.splice(0).forEach(f => f()); assert.equal(t.top.isOpen(), false);
  // Opened by hand it stays through a tab switch; the same press closes it, and so does its own close button.
  await t.top.toggle(); t.on.visibilitychange(); assert.equal(t.top.isOpen(), true); await t.top.toggle(); assert.equal(t.top.isOpen(), false);
  await t.top.toggle(); t.windows.at(-1).close(); assert.equal(t.top.isOpen(), false); assert.equal(t.hung, undefined);
  // Keep the call on top off: only by hand. Captions off: the small row.
  settings.onTop = false; settingListeners.forEach(f => f('onTop')); assert.equal(t.handlers.enterpictureinpicture, null);
  settings.captions = false; await t.top.toggle(); assert.deepEqual(t.asked.at(-1), { width: 340, height: 64 }); settings.onTop = settings.captions = true;
  // What is said: the reply and how far the voice is; your next words end it.
  const view = () => t.drawn.at(-1).view(), act = () => t.drawn.at(-1).act;
  t.top.reply(t.source, 'One. Two.'); t.top.said(t.source, ['One.']); assert.deepEqual([view().reply, view().heard], ['One. Two.', ['One.']]);
  t.top.said({}, ['x']); assert.deepEqual(view().heard, ['One.'], 'another call says nothing here');
  t.call({ hearing: true }); assert.deepEqual([view().reply, view().heard], ['', []]);

  // A card that waits in this chat; not another chat's.
  const permission = { id: 'p1', title: 'Run a command?', target: 'npm run', arguments: '{"command": "npm run build"}', choices: [{ id: 'once', behavior: 'allow', scope: 'once' }, { id: 'no', behavior: 'deny' }] };
  t.state('other', { status: 'processing', permission: { id: 'zz' } }); assert.equal(view().ask, null);
  t.state('c1', { status: 'processing', permission }); assert.equal(view().ask.id, 'p1'); assert.equal(t.title.at(-1), true);
  assert.deepEqual(await act().answer(t.top.asking(), 'allow'), { ok: true });
  assert.deepEqual(t.sent, [['/api/permissions/p1/answer', { choice: 'once' }]], 'through the chat card\'s own route, and so the one gate'); assert.deepEqual(t.cleared, [['c1', 'p1']]); assert.equal(view().ask, null);
  t.waits.splice(0).forEach(f => f()); assert.equal(t.title.at(-1), false);
  // A request with a part out of reach is never allowed from here, whatever is pressed.
  t.state('c1', { status: 'processing', permission: { ...permission, id: 'p2', arguments: `{"text": "${'a'.repeat(3990)}…` } });
  assert.equal((await act().answer(t.top.asking(), 'allow')).gone, false); assert.equal(t.sent.length, 1); await act().answer(t.top.asking(), 'deny'); assert.deepEqual(t.sent.at(-1), ['/api/permissions/p2/answer', { choice: 'no' }]);
  t.state('c1', { status: 'processing', permission: { id: 'q1', kind: 'question', questions: [{ question: 'Keep them?', options: [{ label: 'Yes' }, { label: 'No' }] }] } });
  await act().answer(t.top.asking(), { label: 'Yes' }); assert.deepEqual(t.sent.at(-1), ['/api/permissions/q1/respond', { answers: { 'Keep them?': 'Yes' } }]);
  t.state('c1', { status: 'processing', permission: { ...permission, id: 'p3' } }); t.on['kairos:permission-closed']({ detail: { id: 'p3' } }); assert.equal(view().ask, null, 'answered elsewhere: it leaves');
  // To the chat: the tab comes forward first, then the chat, then the window goes.
  act().back(); assert.equal(t.went, 1); assert.equal(t.top.isOpen(), false);
  // The end: the window says how; with none open there is nothing to say.
  await t.top.toggle(); act().send('hello'); assert.equal(t.typed, 'hello');
  t.top.update(t.source, { active: false }); assert.equal(view().ended.title, '2:14 · Call ended'); assert.equal(view().ended.line, 'The recap is in the chat.'); assert.equal(t.handlers.enterpictureinpicture, null); assert.equal(t.unfollowed, true);
  const kept = t.drawn.at(-1); t.call(); assert.equal(kept.view().ended, null, 'the next call takes the window over');
  t.top.update(t.source, { active: false, dropped: true }); assert.equal(kept.view().ended.stays, true); act().close(); assert.equal(t.top.isOpen(), false);

  // Answers that did not get through.
  for (const [message, want] of [['422: x', { gone: false, line: 'Nothing has run.' }], ['Failed to fetch', { gone: false, line: 'Open the chat to check.' }], ['409: x', { gone: true }]]) {
    t = setup({ request: async () => { throw new Error(message); } }); await tick(); t.call(); await tick(); await t.top.toggle(); t.state('c1', { status: 'processing', permission });
    assert.deepEqual(await t.drawn[0].act.answer(t.top.asking(), 'allow'), want); assert.equal(!t.top.asking(), !!want.gone); assert.deepEqual(t.cleared, []);
  }
  // Refused by the browser: said for a while. A browser that opens it only from a press; one without it.
  t = setup({ refuse: true }); await tick(); t.call(); assert.equal(await t.top.toggle(), false); assert.equal(t.top.failed(), true); t.waits.at(-1)(); assert.equal(t.top.failed(), false);
  t = setup({ auto: false }); assert.equal(await t.top.setting(), 'hand'); t.call(); assert.equal(await t.top.toggle(), true);
  t = setup({ pip: false }); assert.equal(await t.top.setting(), 'none'); t.call(); assert.equal(await t.top.toggle(), false); assert.equal(m.topButton({ top: t.top }).button.hidden, true);
  // The button: only where the window exists, lit while it is open.
  t = setup(); await tick(); t.call(); const key = m.topButton({ top: t.top, tip: true }); assert.equal(key.button.hidden, false); assert.equal(key.button['aria-label'], 'Keep the call on top'); assert.equal(key.button.children[0].text, 'Keep the call on top while you use other tabs and apps');
  key.button.onclick(); await tick(); assert.equal(key.button.attributes['aria-pressed'], 'true'); key.dispose(); assert.equal(key.button.gone, true);
  // Off, or in the desktop app: no button, no setting row, no handler, no listener, nothing read.
  t = setup({ feature: async () => false }); await tick(); t.call(); assert.equal(await t.top.setting(), null); assert.equal(m.topButton({ top: t.top }).button.hidden, true); assert.equal(await t.top.open(), false); assert.equal(t.state, undefined);
  let read_ = 0; t = setup({ app: true, feature: async () => { read_++; return true; } }); await tick(); t.call(); t.doc.visibilityState = 'hidden'; await tick();
  assert.equal(await t.top.setting(), null, 'the desktop app: its groups of Call settings stay as they are'); assert.equal(m.topButton({ top: t.top }).button.hidden, true); assert.equal(await t.top.toggle(), false);
  assert.deepEqual([t.handlers, t.on, t.asked, t.state, t.title.length, read_], [{}, {}, [], undefined, 0, 0], 'the desktop app: not one thing is changed');
  assert.equal(t.top.failed(), false);
  for (const name of ['callFloatWindow.js']) assert.doesNotMatch(read(name), /callTop|callBrowserFloat/, 'the app\'s own floating call knows nothing of it');
  assert.doesNotMatch(read('chatCallFloat.js'), /callTop|callBrowserFloat/); assert.doesNotMatch(fs.readFileSync('static/call-float.html', 'utf8'), /call-top/);
  assert.match(read('app.js'), /startTabTitle\(\)/);
  console.log('call browser float: ok');
})().catch(e => { console.error(e); process.exit(1); });
