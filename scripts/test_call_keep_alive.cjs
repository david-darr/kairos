// Keep a call alive across tab switches, every call kind (2.4.0 audit row 49). Plain node: the pure rule, the page-close
// guard, and an audit of the file that carries each kind of call.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8');
(async () => {
  const holds = []; globalThis.__leave = { holdPage: (kind, on) => holds.push([kind, on]), go: false };
  const src = 'const callInProgress=()=>false, endOngoingCall=()=>{}, callFeature=async()=>true, holdPage=globalThis.__leave.holdPage, mayGo=()=>globalThis.__leave.go;\n' + read('static/js/callKeepAlive.js').replace(/^import .*;\r?\n/gm, '');
  const { shouldAsk, mountCallKeepAlive, CALL_KINDS } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  assert.equal(shouldAsk({ featureOn: true, callOn: true }), true);
  assert.equal(shouldAsk({ featureOn: true, callOn: false }), false, 'no call: closing is never held up');
  assert.equal(shouldAsk({ featureOn: false, callOn: true }), false, 'feature off: today\'s behaviour');
  // The listener asks only while a call is on and the feature is on, and goes away when removed.
  const listeners = [], win = { addEventListener: (n, f) => listeners.push([n, f]), removeEventListener: (n, f) => listeners.splice(listeners.findIndex(l => l[1] === f), 1) };
  let on = false;
  const off = mountCallKeepAlive({ win, active: () => on, feature: async () => true });
  await new Promise(resolve => setImmediate(resolve));
  const event = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  let e = event(); listeners[0][1](e); assert.equal(e.prevented, false, 'no call, no question');
  on = true; e = event(); listeners[0][1](e); assert.equal(e.prevented, true); assert.match(e.returnValue, /call is on/i);
  assert.equal(holds[0][0], 'call'); assert.equal(holds[0][1](), true, 'the desktop app hears of the call before it quits (pageLeave.js)');
  globalThis.__leave.go = true; e = event(); listeners[0][1](e); assert.equal(e.prevented, false, 'once the person confirmed leaving, nothing holds the page'); globalThis.__leave.go = false;
  off(); assert.equal(listeners.length, 0);
  const closed = []; mountCallKeepAlive({ win, active: () => true, feature: async () => false }); await new Promise(r => setImmediate(r));
  e = event(); listeners[0][1](e); assert.equal(e.prevented, false, 'feature off: never asks');
  // The audit: every kind names a file that exists and really holds the guard its row says.
  assert.deepEqual(CALL_KINDS.map(k => k.kind), ['bot', 'chat', 'kip', 'group', 'outbound', 'realtime']);
  for (const { kind, carrier } of CALL_KINDS) assert.ok(fs.existsSync(carrier), `${kind}: ${carrier} exists`);
  const agent = read('static/js/agentCall.js');
  assert.match(agent, /dispose\(\) \{\s*if \(active\) \{ detached = true; button\.remove\(\); if \(!minimized\) minimize\(\); \}\s*else \{ hangup\(\); cleanup\(\); \}/, 'a bot call with a live call is detached, never hung up, when its view goes');
  const chat = read('static/js/chatCall.js');
  assert.match(chat, /Leaving the chat keeps a live call going/); assert.match(chat, /if \(live\?\.target === surface\) \{ live\.target = null; if \(!live\.call\.controls\.isActive\(\) && !live\.call\.controls\.snapshot\(\)\.starting\) endLive\(\); \}/);
  const kip = read('static/js/kipCall.js');
  assert.match(kip, /dispose\(\) \{ if \(live\.call !== call \|\| ongoing\(live\)\) return;/, 'Kip\'s page lets go of the call only when it is not ongoing');
  assert.match(kip, /function showAway\(slot\)/);
  const outbound = read('static/js/outboundCallHost.js');
  assert.match(outbound, /every open window shows a small live panel/); assert.doesNotMatch(outbound, /agentCall/);
  // Switching Kairos tabs never calls a view's dispose on a live call: the views above are the only owners of a call.
  for (const file of fs.readdirSync('static/js').filter(f => f.endsWith('.js'))) {
    const text = read('static/js/' + file);
    if (/agentCall\(/.test(text) && !['agentCall.js', 'chatCall.js', 'kipCall.js', 'sessionChat.js'].includes(file)) assert.fail(`${file} starts a call outside the audited owners`);
  }
  console.log('call keep alive: ok');
})().catch(e => { console.error(e); process.exit(1); });
