// Leaving Kairos with a call on, or with unsaved files in Forge (electron/leave-question.js, the quit part of
// electron/main.js, static/js/pageLeave.js, static/js/accountSwitcher.js). What this proves:
// - Quit, the tray's Quit and an update's restart ask once, before anything is stopped; Cancel leaves everything running;
//   yes ends the call and quits; a page can never hold the window open over a stopped backend, on Windows and on a Mac;
// - closing a chat window or reloading asks in the same words, and a page that must go (signed out there) goes;
// - a plain browser keeps its own question, and logging out or switching account asks first and then always leaves.
// Plain Node: main.js's own quit section runs against a small stand-in for Electron. Run: node scripts/test_leave_question.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };

// A window of the app with a page that may hold it (a call, unsaved files), as Electron treats one: closing it runs the
// page's beforeunload, and only a prevented will-prevent-unload lets it go against the page's wish.
function makeWindow(log, holds = {}, { hides = false, hung = false } = {}) {
  const win = new EventEmitter(), page = new EventEmitter();
  const state = { holds: { call: false, unsaved: false, ...holds }, open: true };
  page.isDestroyed = () => !state.open;
  page.executeJavaScript = code => {
    if (hung) return new Promise(() => {});
    if (/holds\(\)/.test(code)) return Promise.resolve({ ...state.holds });
    if (/\.go\(\)/.test(code)) { log.push('page let go'); state.holds = { call: false, unsaved: false }; return Promise.resolve(true); }
    return Promise.resolve(null);
  };
  page.reload = () => { if (leaves()) log.push('reloaded'); };
  const leaves = () => {
    if (!state.holds.call && !state.holds.unsaved) return true;
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    page.emit('will-prevent-unload', event);
    return event.defaultPrevented;
  };
  win.webContents = page; win.isDestroyed = () => !state.open; win.isVisible = () => true;
  win.close = () => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    win.emit('close', event);
    if (event.defaultPrevented) return false;
    if (!leaves()) return false;
    state.open = false; log.push('window closed'); win.emit('closed'); return true;
  };
  win.state = state; win.hides = hides;
  return win;
}

// main.js from its quit section to its end, on a stand-in Electron.
function shell({ platform = 'win32', holds = {}, answer = () => 0, check = { paired_devices: 0, running: 0 }, hung = false, chat = null } = {}) {
  const log = [], asked = [];
  const app = new EventEmitter();
  const main = makeWindow(log, holds, { hung }), chats = chat ? [makeWindow(log, chat)] : [];
  const windows = [main, ...chats];
  const context = vm.createContext({ console, setTimeout, clearTimeout, AbortSignal, setImmediate, URL,
    setInterval: () => ({ unref() {} }),
    process: { platform }, require: name => require(path.join(root, 'electron', name)),
    app, session: { defaultSession: { fetch: async url => { log.push(String(url).includes('quit-check') ? 'check' : 'apps stopped'); return { ok: true, json: async () => check }; } } },
    BACKEND_URL: 'http://127.0.0.1:1', DESKTOP_SECRET: 's', macHost: require(path.join(root, 'electron', 'mac-host.js')),
    dialog: { showMessageBox: async (...args) => { const q = args.at(-1); asked.push(q); log.push('asked'); return { response: answer(q) }; } },
    mainWindow: main, chatWindows: { all: () => chats }, remote: { broadcastTargets: () => [main] }, backendReady: true, isQuitting: false,
    browseProfiles: { close() {} }, sideBrowser: { close() {} }, forgePreview: { close() {} }, designRender: { stop() {} }, studioPages: { stop() {} },
    usageOverlay: null, callFloat: { close() {} }, stopBackend: () => log.push('backend stopped') });
  const source = read('electron/main.js');
  vm.runInContext(source.slice(source.indexOf('let quitConfirmed = false;')), context);
  // Closing the main window hides it unless Kairos is quitting (createWindow).
  main.on('close', event => { if (!vm.runInContext('isQuitting', context)) event.preventDefault(); });
  for (const win of windows) app.emit('browser-window-created', {}, win);
  app.focus = () => {};
  app.quit = () => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    app.emit('before-quit', event);
    if (event.defaultPrevented) return;
    for (const win of windows) if (win.state.open && !win.close()) { log.push('QUIT CANCELLED'); return; }
    app.emit('will-quit', {});
    log.push('quit');
  };
  const run = code => vm.runInContext(code, context);
  if (platform === 'darwin') run('watchQuitCheck()');
  return { app, main, chats, log, asked, run };
}

(async () => {
  const QUIT = ['Quit', 'Cancel'];
  for (const platform of ['win32', 'darwin']) {
    // Nothing to lose: no question.
    let s = shell({ platform }); await settle(); s.app.quit(); await settle();
    assert.deepEqual(s.asked, [], `${platform}: nothing on, nothing asked`);
    assert.equal(s.log.at(-1), 'quit'); assert.ok(s.log.includes('backend stopped'));
    // A call, and the person says no: nothing was stopped, the window works, and Quit asks again next time.
    s = shell({ platform, holds: { call: true }, answer: () => 1 }); await settle(); s.app.quit(); await settle();
    assert.equal(s.asked.length, 1, `${platform}: asked once`);
    assert.match(s.asked[0].detail, /A call is on\. Leaving ends it\./); assert.deepEqual([...s.asked[0].buttons], QUIT);
    assert.ok(!s.log.includes('backend stopped') && !s.log.includes('apps stopped') && !s.log.includes('page let go'), `${platform}: nothing stopped: ${s.log}`);
    assert.equal(s.main.state.open, true); assert.equal(s.run('isQuitting'), false, 'closing the window still only hides it');
    s.app.quit(); await settle(); assert.equal(s.asked.length, 2);
    // Yes: the call ends first, then everything stops, and the question came before all of it.
    for (const go of [app => app.quit(), (_app, run) => run('quitNow()')]) {
      s = shell({ platform, holds: { call: true } }); await settle(); s.log.length = 0; go(s.app, s.run); await settle();
      assert.equal(s.asked.length, 1); assert.equal(s.main.state.open, false); assert.equal(s.log.at(-1), 'quit');
      const at = name => s.log.indexOf(name);
      assert.ok(at('asked') < at('page let go') && at('page let go') < at('apps stopped') && at('window closed') < at('backend stopped'), `${platform}: ${s.log}`);
    }
    // Unsaved files in Forge are treated the same way, in a chat window as well.
    s = shell({ platform, chat: { unsaved: true } }); await settle(); s.app.quit(); await settle();
    assert.equal(s.asked.length, 1); assert.match(s.asked[0].detail, /Forge.*not saved.*Leaving loses/); assert.equal(s.log.at(-1), 'quit');
    // A page that does not answer never holds the app, and a call that starts after the question does not either.
    s = shell({ platform, holds: { call: true }, hung: true }); await settle(); s.app.quit();
    await new Promise(resolve => setTimeout(resolve, 1400)); await settle();
    assert.equal(s.log.at(-1), 'quit', `${platform}: a hung page does not hold the window open: ${s.log}`);
    // An update's restart asks before the installer starts; refused, nothing is started.
    s = shell({ platform, holds: { call: true }, answer: () => 1 }); await settle();
    s.run('installed = 0; restartForUpdate(() => { installed++; app.quit(); })'); await settle();
    assert.equal(s.run('installed'), 0); assert.equal(s.run('isQuitting'), false); assert.match(s.asked[0].detail, /A call is on/);
    s = shell({ platform, holds: { call: true } }); await settle();
    s.run('installed = 0; restartForUpdate(() => { installed++; app.quit(); })'); await settle();
    assert.equal(s.run('installed'), 1); assert.equal(s.asked.length, 1); assert.equal(s.log.at(-1), 'quit');
    // Asked for from another device: confirmed there, so nobody here is asked and the call ends.
    s = shell({ platform, holds: { call: true } }); await settle();
    s.run('restartForUpdate(() => app.quit(), { confirmed: true })'); await settle();
    assert.equal(s.asked.length, 0); assert.equal(s.log.at(-1), 'quit'); assert.ok(s.log.includes('page let go'));
  }
  let s;
  // "Update ready" is that one question: it names what the restart ends, and Restart now is the answer to it.
  for (const platform of ['win32', 'darwin']) {
    s = shell({ platform, holds: { call: true, unsaved: true } }); await settle();
    s.run('installed = 0; offerUpdate("9.9.9", () => { installed++; app.quit(); })'); await settle();
    assert.equal(s.asked.length, 1, `${platform}: one question at an update`); assert.equal(s.asked[0].title, 'Update ready');
    assert.match(s.asked[0].detail, /A call is on\. Leaving ends it\./); assert.match(s.asked[0].detail, /Forge.*not saved/);
    assert.equal(s.run('installed'), 1); assert.equal(s.log.at(-1), 'quit'); assert.ok(s.log.includes('page let go'));
    s = shell({ platform, holds: { call: true }, answer: () => 1 }); await settle();
    s.run('installed = 0; offerUpdate("9.9.9", () => { installed++; })'); await settle();
    assert.equal(s.asked.length, 1); assert.equal(s.run('installed'), 0); assert.ok(!s.log.includes('page let go'), 'Later: the call goes on');
    s = shell({ platform }); await settle(); s.run('offerUpdate("9.9.9", () => app.quit())'); await settle();
    assert.equal(s.asked.length, 1); assert.doesNotMatch(s.asked[0].detail, /A call|Forge/); assert.equal(s.log.at(-1), 'quit');
    // The question may stand there for hours: a call that started meanwhile was not named, so that alone is asked.
    s = shell({ platform, holds: { unsaved: true }, answer: () => { s.main.state.holds.call = true; return 0; } }); await settle();
    s.run('offerUpdate("9.9.9", () => app.quit())'); await settle();
    assert.equal(s.asked.length, 2); assert.equal(s.asked[1].detail, 'A call is on. Leaving ends it.');
  }
  assert.match(read('electron/main.js'), /offerUpdate\(info\.version, \(\) => autoUpdater\.quitAndInstall\(\)\)/);

  // A Mac with phones paired and a call on: still one question, with both reasons.
  s = shell({ platform: 'darwin', holds: { call: true }, check: { paired_devices: 1, running: 0 } }); await settle(); s.app.quit(); await settle();
  assert.equal(s.asked.length, 1); assert.match(s.asked[0].detail, /Remote access and running work stop\./); assert.match(s.asked[0].detail, /A call is on/);
  // The Mac shutting down is not a question.
  s = shell({ platform: 'darwin', holds: { call: true }, check: { paired_devices: 1, running: 0 } }); await settle();
  s.run('quitConfirmed = leaveSettled = true'); s.app.quit(); await settle(); assert.equal(s.asked.length, 0); assert.equal(s.log.at(-1), 'quit');
  assert.match(read('electron/main.js'), /powerMonitor\.on\("shutdown", \(\) => \{\s*quitConfirmed = true; leaveSettled = true;/);

  // Closing a chat window: asked in plain words; no keeps it, yes closes it.
  s = shell({ chat: { call: true }, answer: () => 1 }); s.chats[0].close(); await settle();
  assert.equal(s.asked.length, 1); assert.match(s.asked[0].detail, /A call is on\. Leaving ends it\./); assert.equal(s.chats[0].state.open, true);
  s = shell({ chat: { call: true } }); s.chats[0].close(); await settle();
  assert.equal(s.asked.length, 1); assert.equal(s.chats[0].state.open, false);
  // A reload (a development copy's menu) too.
  s = shell({ holds: { call: true } }); s.main.webContents.reload(); await settle();
  assert.equal(s.asked.length, 1); assert.equal(s.log.at(-1), 'reloaded');
  // A page that must go whatever it holds: another computer's Kairos signed this account out.
  const leaving = require(path.join(root, 'electron', 'leave-question.js')).create({ dialog: {}, appPages: () => [], settled: () => false });
  const gone = makeWindow([], { call: true }); leaving.watch(gone); leaving.free(gone.webContents);
  gone.webContents.reload(); assert.equal(gone.close(), true);
  assert.match(read('electron/remote-windows.js'), /function showShell\(win, screen\) \{[^}]*letGo\(win\.webContents\)/);

  // -- the page -------------------------------------------------------------------------------------------------------
  const strip = file => read(file).replace(/^import .*;\r?\n/gm, '');
  const url = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  const listeners = []; globalThis.window = { addEventListener: (_n, f) => listeners.push(f), removeEventListener() {} };
  const pageUrl = url(strip('static/js/pageLeave.js') + `\n// ${Date.now()}`);
  const page = await import(pageUrl);
  assert.deepEqual(page.pageHolds(), { call: false, unsaved: false });
  let on = true, ended = 0;
  page.holdPage('call', () => on, () => { ended++; on = false; });
  page.holdPage('unsaved', () => true);
  assert.deepEqual(window.kairosLeaving.holds(), { call: true, unsaved: true }, 'what the desktop app asks the page');
  window.kairosLeaving.go();
  assert.equal(ended, 1, 'the call ends'); assert.deepEqual(page.pageHolds(), { call: false, unsaved: false }); assert.equal(page.mayGo(), true);
  // The page's own questions (a plain browser's) stay quiet once it may go.
  assert.match(read('static/js/views/forgeShell.js'), /if \(mayGo\(\)\) return;|!mayGo\(\)/);

  // -- logging out, signing out of all, switching ------------------------------------------------------------------
  const calls = []; let call = true, unsaved = false, yes = true, allowed = false;
  Object.assign(globalThis, { __s: {
    callInProgress: () => call, endOngoingCall: () => { calls.push('call ended'); call = false; },
    confirmDialog: async q => { calls.push(q); return yes; }, pageHolds: () => ({ call, unsaved }), letPageGo: () => { calls.push('page may go'); allowed = true; },
  }, location: { replace: to => calls.push(['replace', to, allowed]) }, sessionStorage: { clear() {} }, BroadcastChannel: undefined,
  localStorage: { removeItem() {} }, fetch: async p => { calls.push(p); return { ok: true, status: 200, json: async () => ({ was_open: true }) }; } });
  const head = `const { callInProgress, endOngoingCall, confirmDialog, pageHolds, letPageGo } = globalThis.__s;
    const unsavedWords = (here, elsewhere) => elsewhere ? globalThis.__words(here, elsewhere) : 'unsaved words', CALL_WORDS = 'A call is on. Leaving ends it.';
    const forgetChatDrafts = () => {}, forgetPanes = () => {}, toast = () => {}, el = () => ({}), api = async p => { await fetch(p); return {}; };\n`;
  globalThis.__words = page.unsavedWords;
  const accounts = await import(url(head + strip('static/js/accountSwitcher.js')));
  for (const [leave, route] of [[() => accounts.signOutAccount('sam'), '/api/auth/sign-out-account'], [() => accounts.signOutAll(), '/api/auth/logout-all'], [() => accounts.logOut(null), '/api/auth/logout']]) {
    // No: nothing is signed out.
    calls.length = 0; call = true; yes = false; allowed = false; await leave();
    assert.equal(calls.length, 1, `${route}: only the question`); assert.equal(calls[0].message, 'A call is on. Leaving ends it.');
    // Yes: the call ends while still signed in, and the page goes without a second question.
    calls.length = 0; yes = true; await leave();
    assert.equal(calls.filter(c => c.message).length, 1);
    assert.ok(calls.indexOf('call ended') > 0 && calls.indexOf('call ended') < calls.indexOf(route), JSON.stringify(calls));
    assert.deepEqual(calls.at(-1), ['replace', '/', true], 'nothing can hold the old account on screen');
    // Unsaved files alone.
    calls.length = 0; call = false; unsaved = true; await leave(); assert.equal(calls[0].message, 'unsaved words'); unsaved = false;
    calls.length = 0; await leave(); assert.equal(calls[0], route, 'nothing on: no question');
  }
  // Another window switched: this one goes at once, its call ended.
  let heard; globalThis.BroadcastChannel = class { constructor() { heard = this; } postMessage() {} close() {} };
  globalThis.document = { documentElement: { classList: { contains: () => false } } };
  const second = await import(url(head + strip('static/js/accountSwitcher.js') + '\n// other window'));
  second.followOtherWindows(); calls.length = 0; call = true; heard.onmessage({ data: { type: 'switched' } });
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(calls, ['page may go', ['replace', '/', true]]);

  // Another window or tab has unsaved files, or the call: the one question names it, before anything is signed out.
  const bus = new Set();
  globalThis.BroadcastChannel = class { constructor() { bus.add(this); } postMessage(data) { for (const other of [...bus]) if (other !== this) setTimeout(() => other.onmessage?.({ data })); } close() { bus.delete(this); } };
  const main = globalThis.__s, elsewhere = { call: false, unsaved: false };
  globalThis.__s = { ...main, pageHolds: () => ({ ...elsewhere }), letPageGo: () => {} };
  const otherWindow = await import(url(head + strip('static/js/accountSwitcher.js') + '\n// with files'));
  otherWindow.followOtherWindows(); accounts.followOtherWindows(); globalThis.__s = main; call = false; unsaved = false;
  elsewhere.unsaved = true; calls.length = 0; yes = false; await accounts.logOut(null);
  assert.equal(calls.length, 1, 'only the question: nothing is signed out'); assert.match(calls[0].message, /not saved in another window/);
  unsaved = true; calls.length = 0; await accounts.signOutAll(); assert.equal(calls.length, 1); assert.match(calls[0].message, /not saved, here and in another window/); unsaved = false;
  elsewhere.unsaved = false; unsaved = true; calls.length = 0; await accounts.logOut(null); assert.equal(calls.length, 1); assert.doesNotMatch(calls[0].message, /another window/, 'this page hears its own question and does not answer it'); unsaved = false;
  elsewhere.unsaved = false; elsewhere.call = true; calls.length = 0; await accounts.signOutAccount('sam'); assert.equal(calls.length, 1); assert.equal(calls[0].message, 'A call is on. Leaving ends it.');
  elsewhere.call = false; elsewhere.unsaved = true; yes = true; calls.length = 0; await Promise.all([accounts.logOut(null), accounts.logOut(null)]);
  assert.equal(calls.filter(c => c.message).length, 1, 'pressed twice: asked once'); assert.equal(calls.filter(c => c === '/api/auth/logout').length, 1);
  bus.clear(); globalThis.BroadcastChannel = undefined;

  // Switching to an account that needs its password again: the sign-in opens without a second question.
  globalThis.__auth = { renderAddAccount: () => calls.push('sign-in opens') };
  globalThis.document.getElementById = () => ({ classList: { add() {}, remove() {} } });
  globalThis.window.jarvis = undefined;
  const third = await import(url(head.replace('return {}; };', "return { enabled: true, max: 9, accounts: [{ username: 'ben' }] }; };") + strip('static/js/accountSwitcher.js').replace("await import('./auth.js')", 'globalThis.__auth')));
  await third.loadDeviceAccounts(); globalThis.fetch = async p => { calls.push(p); return { ok: false, status: 401, json: async () => ({ code: 'password_required' }) }; };
  unsaved = true; calls.length = 0; assert.equal(await third.switchAccount('ben'), false);
  assert.equal(calls.filter(c => c.message).length, 1, 'asked once'); assert.equal(calls.at(-1), 'sign-in opens');
  calls.length = 0; await third.addAccount({}); assert.equal(calls.filter(c => c.message).length, 1, 'on its own it still asks'); unsaved = false;
  assert.match(read('static/js/app.js'), /item\("Log Out", \(\) => logOut\(tabsAccount \|\| null\)\)/);
  console.log('PASS: leaving with a call on or unsaved files');
})().catch(error => { console.error(error); process.exit(1); });
