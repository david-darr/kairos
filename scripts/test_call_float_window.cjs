// The floating call window's show and hide (electron/call-float.js install(), 2.4.0), with stand-ins for Electron:
// leaving and coming back to the Kairos window many times shows and puts away the one window, never out of step; it
// is never hidden natively during a call (after a native hide and show Windows stops delivering a mouse press to its
// page: it could not be dragged), only made see-through and click-through; it takes the pointer only while the cursor
// is over a piece, which main reads from the cursor itself; a show that was still loading when the person came back
// does not appear; a drag cut short does not carry over; the app's window is told whether the outside floating call
// is showing, so it draws no second one; and the window is destroyed when the call ends.
// Run: node scripts/test_call_float_window.cjs
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { install } = require('../electron/call-float.js');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-call-float-window-'));
const tick = () => new Promise(resolve => setImmediate(resolve));

function world() {
  const log = [], on = {}, handle = {}, windows = [], cursor = { x: -500, y: -500 };
  let loads = [];
  class FakeWindow {
    constructor(options) {
      this.options = options; this.visible = false; this.destroyed = false; this.opacity = 1; this.ignore = null; this.focusable = false; this.bounds = null; this.sent = [];
      this.webContents = { mainFrame: {}, send: (channel, value) => { this.sent.push([channel, value]); log.push(['float', channel, value]); }, setWindowOpenHandler() {}, on() {} };
      windows.push(this);
    }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} on() {}
    setIgnoreMouseEvents(value, options) { this.ignore = value ? (options?.forward ? 'forward' : 'ignore') : 'take'; log.push(['ignore', this.ignore]); }
    loadURL() { return new Promise((resolve, reject) => loads.push({ resolve, reject })); }
    isDestroyed() { return this.destroyed; } destroy() { this.destroyed = true; this.visible = false; }
    isVisible() { return this.visible; } showInactive() { this.visible = true; log.push(['show']); } hide() { this.visible = false; log.push(['hide']); }
    setOpacity(value) { this.opacity = value; log.push(['opacity', value]); }
    setBounds(bounds) { this.bounds = bounds; } getBounds() { return this.bounds || this.options; } setFocusable(value) { this.focusable = value; } isFocused() { return false; } focus() {} blur() {}
  }
  const main = { focused: true, minimized: false, visible: true, destroyed: false, events: {}, sent: [],
    on(name, fn) { (this.events[name] ||= []).push(fn); }, isDestroyed() { return this.destroyed; },
    isVisible() { return this.visible; }, isMinimized() { return this.minimized; }, isFocused() { return this.focused; },
    webContents: { send: (channel, value) => { main.sent.push([channel, value]); log.push(['app', channel, value]); }, setBackgroundThrottling() {}, on(name, fn) { (main.events['wc:' + name] ||= []).push(fn); } } };
  const api = install({
    app: { getPath: () => profile }, BrowserWindow: FakeWindow,
    ipcMain: { on: (name, fn) => { on[name] = fn; }, handle: (name, fn) => { handle[name] = fn; } },
    screen: { getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], getPrimaryDisplay: () => ({ id: 1 }), getCursorScreenPoint: () => ({ ...cursor }) },
    backendUrl: 'http://127.0.0.1:1', mainWindow: () => main, fromAppTopFrame: () => true, showWindow() {},
  });
  const float = () => windows.at(-1);
  const fromFloat = () => ({ sender: float().webContents, senderFrame: float().webContents.mainFrame });
  // The row's one piece as the page reports it, and the cursor put over it or far away. The pieces message makes
  // main look at once (it also looks every 40 ms).
  const PIECE = { x: 10, y: 10, width: 40, height: 40 };
  const point = over => { const box = float().getBounds(); Object.assign(cursor, over ? { x: box.x + 20, y: box.y + 20 } : { x: -500, y: -500 }); on['call-float:pieces'](fromFloat(), [PIECE]); };
  return { api, log, on, handle, windows, main, float, fromFloat, point,
    loaded: async () => { for (const load of loads.splice(0)) load.resolve(); await tick(); await tick(); },
    publish: active => on['call-float:state']({}, { active, state: 'listening', micMuted: false, voiceMuted: false, appearance: 'night' }),
    leave: () => { Object.assign(main, { focused: false }); return api.sync(); },
    back: () => { Object.assign(main, { focused: true, minimized: false, visible: true }); return api.sync(); },
    seen: () => { const f = float(); return !!f && !f.destroyed && f.visible && f.opacity === 1; },
    outside: () => main.sent.filter(([channel]) => channel === 'call-float:outside').map(([, value]) => value) };
}

(async () => {
  // -- No call: nothing shows, whatever the window does. --------------------------------------------------------------
  let w = world();
  await w.leave(); assert.equal(w.windows.length, 0, 'no call, no window'); assert.deepEqual(w.outside(), []);

  // -- A call on, the person leaves: one window, click-through until the cursor is over a piece. -----------------------
  w.publish(true);
  let leaving = w.leave(); await w.loaded(); await leaving;
  assert.equal(w.windows.length, 1); assert.equal(w.seen(), true);
  assert.equal(w.float().ignore, 'ignore', 'click-through to start');
  assert.deepEqual(w.float().sent.at(-1), ['call-float:config', { shown: true, minimised: false }]);
  assert.deepEqual(w.outside(), [true], 'the app is told the outside floating call is showing');
  w.point(true); assert.equal(w.float().ignore, 'take', 'the cursor over a piece: the window takes the pointer');
  w.point(false); assert.equal(w.float().ignore, 'ignore', 'and off it, clicks reach what is underneath');
  w.on['call-float:pieces']({ sender: {}, senderFrame: {} }, [{ x: -9999, y: -9999, width: 30000, height: 30000 }]); w.on['call-float:pieces'](w.fromFloat(), 'x');
  assert.equal(w.float().ignore, 'ignore', 'someone else\'s pieces, or nonsense, change nothing');

  // -- In and out, many times: always the one window, seen exactly while the person is away. ---------------------------
  await new Promise(resolve => setTimeout(resolve, 200));   // the short wait after the call's first state has run
  for (let round = 0; round < 25; round++) {
    // The cursor was over a piece and a drag was under way when the person came back.
    w.point(true); assert.equal(w.float().ignore, 'take', `round ${round}: over a piece, it takes the pointer (so it can be dragged)`);
    w.on['call-float:drag'](w.fromFloat(), -30, -20);
    const dragged = w.api.place();
    await w.back();
    assert.equal(w.seen(), false, `round ${round}: out of sight when the person is back`);
    assert.equal(w.float().opacity, 0, `round ${round}: see-through`);
    assert.equal(w.float().ignore, 'ignore', `round ${round}: and it takes no clicks`);
    assert.deepEqual(w.float().sent.at(-1), ['call-float:config', { shown: false, minimised: false }], `round ${round}: the page is told, so it puts everything away`);
    assert.equal(w.outside().at(-1), false, `round ${round}: the app may draw its own again`);
    w.float().ignore = 'stale';
    w.point(true); assert.equal(w.float().ignore, 'stale', `round ${round}: out of sight, the cursor over where a piece was changes nothing`);   // the cursor went with the drag
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(w.float().ignore, 'stale', `round ${round}: nor does main look at the cursor while it is out of sight`);
    if (round % 3 === 2) w.main.minimized = true;
    await w.leave();
    assert.equal(w.windows.length, 1, `round ${round}: never a second window`);
    assert.equal(w.seen(), true, `round ${round}: seen when the person is away`);
    assert.equal(w.float().ignore, 'ignore', `round ${round}: click-through is set again for every showing`);
    assert.deepEqual(w.float().sent.at(-1), ['call-float:config', { shown: true, minimised: round % 3 === 2 }]);
    assert.equal(w.outside().at(-1), true);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(w.float().ignore, 'take', `round ${round}: the cursor is still over a piece: main sees that by itself, with no word from the page`);
    w.point(false);
    // The next drag starts from where the row is now, not from where the cut-short drag began.
    w.on['call-float:drag'](w.fromFloat(), 10, 10);
    assert.deepEqual(w.api.place(), { x: dragged.x + 10, y: dragged.y + 10 }, `round ${round}: a new drag starts where the row is`);
    assert.equal(w.float().ignore, 'ignore', `round ${round}: (the pieces message is what made main look)`);
    w.on['call-float:drop'](w.fromFloat());
    w.main.minimized = false;
  }
  assert.equal(w.outside().length, 51, 'the app is told once for every change, never twice the same');
  assert.ok(w.outside().every((value, index) => value === (index % 2 === 0)), 'shown and put away in turn');
  // Never hidden natively during the call, and shown natively once.
  assert.equal(w.log.filter(([what]) => what === 'hide').length, 0, 'the window is never hidden natively during a call');
  assert.equal(w.log.filter(([what]) => what === 'show').length, 1, 'and shown natively once');

  // -- A drag under way keeps the pointer, wherever the cursor is read to be. -------------------------------------------
  w.point(true); w.on['call-float:drag'](w.fromFloat(), -5, -5); w.point(false);
  assert.equal(w.float().ignore, 'take', 'a drag under way keeps the pointer');
  w.on['call-float:drop'](w.fromFloat()); w.point(false);
  assert.equal(w.float().ignore, 'ignore', 'dropped, with the cursor away: click-through again');

  // -- Staying away while things change (a state update, another blur) does not blink the window. ---------------------
  const before = w.log.length;
  await w.api.sync(); await w.api.sync();
  assert.deepEqual(w.log.slice(before).filter(([what, value]) => what === 'show' || what === 'hide' || (what === 'opacity' && value !== 1)), [], 'already showing: nothing is shown or put away again');
  assert.deepEqual(w.log.slice(before).filter(([what, channel]) => what === 'app' && channel === 'call-float:outside'), []);

  // -- The call ends while away: the window is gone for good, and the app is told. --------------------------------------
  const ended = w.float();
  w.publish(false);
  assert.equal(ended.destroyed, true, 'the call is over: the window is destroyed'); assert.equal(w.outside().at(-1), false);
  await w.leave(); assert.equal(w.windows.length, 1, 'no call: leaving again makes nothing');
  // The next call gets a new window, which works like the first.
  w.publish(true); leaving = w.leave(); await w.loaded(); await leaving;
  assert.equal(w.windows.length, 2, 'a new call, a new window'); assert.equal(w.seen(), true);
  w.point(true); assert.equal(w.float().ignore, 'take');

  // -- Back before the window had loaded: it must not appear over the app. ---------------------------------------------
  w.api.close();
  w = world(); w.publish(true);
  leaving = w.leave(); await tick();
  assert.equal(w.windows.length, 1, 'the window is being made'); assert.equal(w.float().visible, false);
  await w.back();                       // the person is back while it loads
  await w.loaded(); await leaving;
  assert.equal(w.seen(), false, 'a show that was still loading does not appear once the person is back');
  assert.deepEqual(w.outside(), [], 'and the app was never told it showed');
  // Away again: now it shows, once.
  await w.leave();
  assert.equal(w.seen(), true); assert.equal(w.windows.length, 1); assert.deepEqual(w.outside(), [true]);

  // -- The call ended before the window had loaded. ----------------------------------------------------------------------
  w.api.close();
  w = world(); w.publish(true);
  leaving = w.leave(); await tick();
  w.publish(false);
  await w.loaded(); await leaving;
  assert.equal(w.seen(), false, 'no window for a call that is over');

  // -- A reloaded app page is told again. ---------------------------------------------------------------------------------
  w = world(); w.publish(true);
  leaving = w.leave(); await w.loaded(); await leaving;
  for (const fn of w.main.events['wc:did-finish-load'] || []) fn();
  assert.deepEqual(w.outside(), [true, true], 'the page that forgot is told again');

  w.api.close();
  fs.rmSync(profile, { recursive: true, force: true });
  console.log('test_call_float_window.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
