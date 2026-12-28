// What looks after the connected apps' pages that are alive (static/js/chatAppAwake.js): places that went, pages that never
// rest or fill the memory; that the clock runs only while there is a page, and that the desktop app is told when the last one went.
// Run: node --experimental-vm-modules scripts/test_chat_app_awake.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

(async () => {
  const clocks = new Set(), heard = new Map(); let reading = null, ended = 0;
  const context = vm.createContext({ console, Number, document: { addEventListener: (type, fn) => heard.set(type, fn) }, setTimeout: fn => fn(), setInterval: fn => { const one = { fn }; clocks.add(one); return one; }, clearInterval: one => clocks.delete(one),
    window: { jarvis: { appPages: { read: async () => reading, ended: () => { ended++; } } } } });
  const module = new vm.SourceTextModule(fs.readFileSync(path.join(__dirname, '../static/js/chatAppAwake.js'), 'utf8'), { context });
  await module.link(() => { throw new Error('no imports'); }); await module.evaluate();
  const A = module.namespace, settle = () => new Promise(done => setImmediate(done));
  const make = () => { const one = { here: true, log: [], standing: () => one.here, left: () => { one.log.push('left'); one.life.end(); }, stopped: why => { one.log.push(why); one.life.end(); } }; one.life = A.awake(one); return one; };

  assert.equal(clocks.size, 0);
  const a = make(), b = make();
  assert.equal(clocks.size, 1, 'one clock for all');
  b.here = false; A.tick();
  assert.deepEqual([b.log, a.log, A.aliveCount()], [['left'], [], 1]);

  for (let i = 0; i < 20; i++) A.tick();
  assert.deepEqual([a.log, ended], [[], 0], 'nothing measured, nothing judged');
  a.life.end(); a.life.end(); assert.deepEqual([clocks.size, ended], [0, 1], 'the clock ends with the last one, and the desktop app looks once');

  await settle();
  // Busy: only a whole minute without a rest, and only where nothing else lives in that process.
  const busy = async (one, share, ticks, shared = false) => { for (let i = 0, cpu = 100; i < ticks; i++, cpu += share * A.TICK / 1000) { reading = { cpu, memory: 200, shared }; A.tick(); await settle(); if (one.log.length) return; } };
  const d = make(); await busy(d, 1, A.BUSY_TICKS); assert.deepEqual(d.log, [], 'not yet');
  reading = { cpu: 100 + A.BUSY_TICKS * A.TICK / 1000, memory: 200 }; A.tick(); await settle(); assert.deepEqual([...d.log], ['busy']);
  const e = make(); await busy(e, .5, 40); assert.deepEqual(e.log, [], 'a page that works half the time goes on');
  await busy(e, 1, 40, true); assert.deepEqual(e.log, [], 'another page of Kairos is in there: not judged');
  reading = { cpu: 1, memory: A.MOST_MEMORY + 1 }; const g = make(); A.tick(); await settle(); assert.deepEqual([e.log, g.log], [['memory'], ['memory']], 'they share a process: all of them');
  reading = null; const f = make(); A.tick(); await settle(); assert.deepEqual(f.log, [], 'a browser, or an older desktop app');
  f.life.end(); assert.equal(clocks.size, 0);

  // One that waits as its picture has no page and no clock: another chat or page tells it all the same.
  let told = 0; A.whenLeft(() => { told++; });
  for (const type of ['kairos:tab-change', 'kairos:tab-fade-end', 'kairos:chat-session', 'kairos:chat-panes']) { const before = told; heard.get(type)(); assert.ok(told > before, type); }
  assert.equal(clocks.size, 0);
  console.log('PASS: the pages that are alive');
})().catch(error => { console.error(error); process.exit(1); });
