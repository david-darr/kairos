// Which window does what a chat or a call asked for (static/js/appReach.js). Plain Node, made-up windows.
// Run: node --experimental-vm-modules scripts/test_app_reach.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const vm = require('node:vm');

const file = name => path.join(__dirname, '..', 'static', 'js', name);
async function load(name, seen = new Map()) {
  if (seen.has(name)) return seen.get(name);
  const made = new vm.SourceTextModule(fs.readFileSync(file(name), 'utf8'), { identifier: pathToFileURL(file(name)).href, context: load.context });
  seen.set(name, made);
  await made.link(spec => load(spec.replace('./', ''), seen));
  return made;
}

(async () => {
  load.context = vm.createContext({ URL, URLSearchParams, console, setTimeout });
  const mod = await load('appReach.js'); await mod.evaluate();
  const { mine, mountAppReach } = mod.namespace;
  const chat = 'a1b2c3d4e5f6', other = 'ffffffffffff';

  assert.equal(mine(chat, { path: `/chats/${chat}` }), true);
  assert.equal(mine(chat, { path: `/chats/${chat}`, visible: false }), false, 'a window nobody looks at');
  assert.equal(mine(chat, { path: '/calendar', callIn: chat }), true, 'the call goes on beside another page');
  assert.equal(mine(chat, { path: '/calendar', callIn: chat, visible: false }), true, 'a call in a window behind others');
  assert.equal(mine(chat, { path: `/chats/${chat}`, callIn: other }), false, 'a window acts for its own call only');
  assert.equal(mine(chat, { path: `/chats/${chat}`, single: true }), false);
  assert.equal(mine(chat, { path: '/kip', kipThread: chat }), true);
  assert.equal(mine(chat, { path: '/kip' }), false);
  assert.equal(mine('', { path: '/' }), false);

  const run = async (packet, { yours = true, callIn = chat, pathname = '/' } = {}) => {
    const opened = [], asked = [], changed = [], doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
    const host = mountAppReach({ open: route => { opened.push(route); }, win: { location: { pathname, origin: 'http://app' } }, doc,
      request: async (url, init) => { asked.push([url, init.method]); return { ok: true, json: async () => ({ yours }) }; },
      callSession: async () => callIn, changeSetting: async id => { changed.push(id); } });
    return { did: await host.act(packet), opened, asked, changed };
  };
  const page = { type: 'open_page', sessionId: chat, id: 'x1', route: '/calendar' };
  let got = await run(page);
  assert.equal(got.did, true); assert.equal(got.opened[0].tab, 'calendar');
  assert.deepEqual(got.asked, [['/api/app-reach/x1/take', 'POST']]);
  got = await run(page, { yours: false });
  assert.deepEqual([got.did, got.opened.length], [false, 0], 'another window took it');
  got = await run(page, { callIn: other });
  assert.deepEqual([got.did, got.asked.length], [false, 0], 'not this window, so it does not ask');
  got = await run({ ...page, route: '/settings/safety' });
  assert.equal(got.opened[0].settings, 'safety');
  for (const route of ['https://elsewhere.example/x', '//elsewhere.example', '/api/tasks', 'javascript:alert(1)', '']) {
    got = await run({ ...page, route });
    assert.deepEqual([got.did, got.opened.length, got.asked.length], [false, 0, 0], `not a page of the app: ${route}`);
  }
  got = await run({ type: 'device_setting', sessionId: chat, changeId: 'c1' });
  assert.deepEqual(Array.from(got.changed), ['c1']);
  console.log('app reach: all checks passed');
})().catch(error => { console.error(error); process.exit(1); });
