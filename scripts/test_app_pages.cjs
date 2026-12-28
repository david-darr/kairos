// What connected apps' pages cost, and the end of a process that runs on without one (electron/app-pages.js).
// Run: node scripts/test_app_pages.cjs
const assert = require('node:assert/strict');
const { install } = require('../electron/app-pages.js');

(async () => {
  const at = path => `http://127.0.0.1:8420${path}`, frame = (pid, url) => ({ osProcessId: pid, url }), page = n => frame(20, at(`/api/app-results/s1/ar_${n}/frame`));
  const contents = (...frames) => { const mainFrame = frame(10, at('/chat')); mainFrame.framesInSubtree = [mainFrame, ...frames]; return { mainFrame, isDestroyed: () => false }; };
  const rows = [{ pid: 10, type: 'Tab', cpu: { cumulativeCPUUsage: 99 }, memory: { workingSetSize: 999 * 1024 } }, { pid: 20, type: 'Tab', cpu: { cumulativeCPUUsage: 4.5 }, memory: { workingSetSize: 80 * 1024 } }];
  const handlers = {}, killed = [], waits = [];
  let windows = [contents(page(1), page(2))], follow = null; const win = windows[0], told = {}; win.on = (name, fn) => { told[name] = fn; };
  install({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, windowOf: event => (event.sender === win ? { isDestroyed: () => false } : null), all: () => windows, metrics: () => rows, created: fn => { follow = fn; }, kill: pid => killed.push(pid), later: fn => waits.push(fn) });
  const own = { sender: win, senderFrame: win.mainFrame }, ask = name => handlers[name](own);
  assert.deepEqual(ask('app:pages'), { cpu: 4.5, memory: 80, shared: false }, 'never Kairos\'s own process');
  assert.equal(handlers['app:pages']({ sender: win, senderFrame: page(1) }), null, 'a frame inside the page gets nothing');
  assert.equal(handlers['app:pages']({ sender: contents(page(1)), senderFrame: null }), null, 'another window gets nothing');
  windows = [win, contents(frame(20, at('/make/7')))];
  assert.equal(ask('app:pages').shared, true, 'a page of something else lives there too');

  // The last page has gone: its process is ended only when it is still busy, and nobody's page is left in it.
  const show = (...pages) => { win.mainFrame.framesInSubtree = [win.mainFrame, ...pages]; }, spend = seconds => { rows[1].cpu.cumulativeCPUUsage += seconds; };
  show(); ask('app:pages-ended'); spend(2); waits.pop()(); assert.deepEqual(killed, [], 'another window has a page in it');
  windows = [win]; ask('app:pages-ended'); spend(0.05); waits.pop()(); assert.deepEqual(killed, [], 'at rest: Chromium ends it or uses it again');
  ask('app:pages-ended'); assert.equal(waits.length, 0, 'and it is not looked at any more');
  // Known from the page's first moment, without a reading of it.
  show(page(1)); told['did-frame-navigate']({}, at('/api/app-results/s1/ar_1/frame')); show();
  ask('app:pages-ended'); show(page(2)); spend(2); waits.pop()(); assert.deepEqual(killed, [], 'a page came back');
  show(); ask('app:pages-ended'); spend(2); waits.pop()(); assert.deepEqual(killed, [20]);
  ask('app:pages-ended'); assert.equal(waits.length, 0, 'once');
  // A window opened later is followed as well.
  const late = contents(page(3)), heard = {}; late.on = (name, fn) => { heard[name] = fn; }; follow(late); assert.ok(heard['did-frame-navigate']);
  assert.equal(ask('app:pages'), null, 'no page');
  // Should a page ever live in Kairos's own process: neither measured nor ended.
  win.mainFrame.framesInSubtree = [win.mainFrame, frame(10, at('/api/app-results/s1/ar_1/frame'))];
  assert.equal(ask('app:pages'), null); ask('app:pages-ended'); assert.deepEqual([killed.length, waits.length], [1, 0]);
  console.log('PASS: what the apps\' pages cost');
})().catch(error => { console.error(error); process.exit(1); });
