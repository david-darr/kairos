// Combined check 12, the page's half: an account switched while a call, a bot's draft and a Studio plan are open. The real
// accountSwitcher.js with stand-ins for the network, the call and the page; no window, sound or backend. The server's
// half is test_gate_12_switch.py.
// Run: node scripts/test_gate_12_switch.cjs (re-launches itself with --experimental-vm-modules)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
if (!vm.SourceTextModule) {
  const r = require('node:child_process').spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', __filename], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const js = path.resolve(__dirname, '..', 'static', 'js');

function storage(start = {}) {
  const box = { ...start };
  const hidden = (name, value) => Object.defineProperty(box, name, { value, enumerable: false });
  hidden('getItem', key => (Object.hasOwn(box, key) ? box[key] : null));
  hidden('setItem', (key, value) => { box[key] = String(value); });
  hidden('removeItem', key => { delete box[key]; });
  hidden('key', index => Object.keys(box)[index] ?? null);
  hidden('clear', () => { for (const key of Object.keys(box)) delete box[key]; });
  Object.defineProperty(box, 'length', { get: () => Object.keys(box).length, enumerable: false });
  return box;
}

// One window of the app. `real` modules are the app's own; every other import is a stand-in.
async function page({ real = [], stubs = {}, globals = {} } = {}) {
  const log = [];
  const context = vm.createContext({ console, URL, structuredClone, setTimeout: fn => { fn(); return 0; }, clearTimeout() {},
    localStorage: storage(), sessionStorage: storage({ 'open-chat': 'ana chat' }), log,
    location: { replace: to => log.push(`page ${to}`) }, navigator: {}, addEventListener() {},
    window: { close: () => log.push('window closed') }, indexedDB: { deleteDatabase: name => log.push(`forgot ${name}`) },
    document: { documentElement: { classList: { contains: () => false }, dataset: {}, style: {} } }, ...globals });
  context.globalThis = context;
  const made = new Map();
  const load = async (file, importer = '') => {
    if (made.has(file)) return made.get(file);
    let module;
    if (real.includes(file)) {
      module = new vm.SourceTextModule(fs.readFileSync(path.join(js, file), 'utf8'), { context, identifier: file });
      made.set(file, module);
      const source = fs.readFileSync(path.join(js, file), 'utf8');
      await module.link(name => load(path.posix.join(path.posix.dirname(file), name), source));
      return module;
    }
    const names = new Set(Object.keys(stubs[file] || {}));
    for (const text of real.map(name => fs.readFileSync(path.join(js, name), 'utf8'))) {
      for (const found of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
        if (path.posix.basename(found[2]) === path.posix.basename(file)) for (const part of found[1].split(',')) if (part.trim()) names.add(part.trim().split(/\s+as\s+/)[0]);
      }
    }
    module = new vm.SyntheticModule([...names], function () { for (const name of names) this.setExport(name, stubs[file]?.[name] ?? (() => {})); }, { context, identifier: file });
    made.set(file, module);
    await module.link(() => {});
    return module;
  };
  const opened = {};
  for (const file of real) { const module = await load(file); if (module.status !== 'evaluated') await module.evaluate(); opened[file] = module.namespace; }
  return { log, context, ...opened };
}

class Channel {
  constructor() { Channel.all.push(this); }
  postMessage(data) { Channel.sent.push(data); for (const other of Channel.all) if (other !== this) other.onmessage?.({ data }); }
  close() { Channel.all = Channel.all.filter(other => other !== this); }
}
Channel.all = []; Channel.sent = [];

async function switcher({ onCall = false, agree = true, status = 200, code = '' } = {}) {
  const calls = { on: onCall };
  const out = await page({ real: ['accountSwitcher.js', 'pageLeave.js', 'chatDrafts.js'], globals: { BroadcastChannel: Channel,
    fetch: async (url, options) => { out.log.push(`${url} ${JSON.parse(options.body).username}`); return { ok: status === 200, status, json: async () => ({ code, detail: 'no' }) }; } },
  stubs: {
    'api.js': { api: async () => ({ enabled: true, accounts: [{ username: 'ana', active: true }, { username: 'ben', active: false }], max: 9, colors: [] }),
      confirmDialog: async ({ title }) => { out.log.push(`asked ${title}`); return agree; }, toast: () => out.log.push('told') },
    'agentCall.js': { callInProgress: () => calls.on, endOngoingCall: () => { calls.on = false; out.log.push('call ended'); } },
  } });
  await out['accountSwitcher.js'].loadDeviceAccounts();
  return out;
}

const tests = {
  async 'a call is ended before the other account opens'() {
    const { log, 'accountSwitcher.js': accounts } = await switcher({ onCall: true });
    assert.equal(await accounts.switchAccount('ben'), true);
    assert.deepEqual(log.filter(line => !line.startsWith('forgot')), ['asked End the call?', 'call ended', '/api/auth/switch ben', 'page /']);
  },
  async 'keeping the call keeps the account'() {
    const { log, 'accountSwitcher.js': accounts } = await switcher({ onCall: true, agree: false });
    assert.equal(await accounts.switchAccount('ben'), false);
    assert.deepEqual(log, ['asked End the call?']);
  },
  async 'a refused switch leaves the page as it is'() {
    const { log, context, 'accountSwitcher.js': accounts } = await switcher({ status: 404 });
    assert.equal(await accounts.switchAccount('ben'), false);
    assert.deepEqual(log, ['/api/auth/switch ben', 'told']);
    assert.equal(context.sessionStorage.getItem('open-chat'), 'ana chat');
  },
  async 'the page forgets what it held and starts over at the app\'s own start page'() {
    const { log, context, 'accountSwitcher.js': accounts } = await switcher();
    context.localStorage.setItem('kairos.questionDrafts.v1', 'an answer half written');
    context.localStorage.setItem('kairos.notNow.v1:ana', '{}');
    assert.equal(await accounts.switchAccount('ben'), true);
    assert.equal(context.sessionStorage.length, 0);
    assert.equal(context.localStorage.getItem('kairos.questionDrafts.v1'), null);
    assert.equal(context.localStorage.getItem('kairos.notNow.v1:ana'), null);
    assert.ok(log.includes('forgot kairos-faces'), 'the faces kept for notifications go');
    assert.equal(log.at(-1), 'page /', 'not the address that was open');
  },
  async 'every other window of the app starts over too, and a chat in its own window closes'() {
    Channel.all = [];
    const other = await switcher(), own = await switcher();
    own.context.document.documentElement.classList.contains = name => name === 'single-chat-window';
    other['accountSwitcher.js'].followOtherWindows(); own['accountSwitcher.js'].followOtherWindows();
    const first = await switcher();
    await first['accountSwitcher.js'].switchAccount('ben');
    assert.deepEqual(other.log, ['page /']);
    assert.deepEqual(own.log, ['window closed', 'page /']);
  },
  async 'words not sent yet stay with the person who typed them'() {
    const { context, 'chatDrafts.js': chats, 'botsDrafts.js': bots } = await page({ real: ['chatDrafts.js', 'botsDrafts.js'] });
    chats.setDraftPerson('ana'); chats.writeChatDraft(null, 'ana chat words', context.localStorage);
    const scope = { bot: 'kip', thread: 't1' }, options = { storage: context.localStorage, uuid: () => 'id' };
    context.localStorage.setItem(bots.draftKey({ person: 'ana', ...scope }), JSON.stringify({ text: 'ana bot words' }));
    chats.setDraftPerson('ben');
    assert.equal(chats.readChatDraft(null, context.localStorage), '');
    assert.equal(bots.createBotDraft({ person: 'ben', ...scope }, options).read().text, '');
    chats.setDraftPerson('ana');
    assert.equal(chats.readChatDraft(null, context.localStorage), 'ana chat words', 'and is there when ana is back');
    assert.equal(bots.createBotDraft({ person: 'ana', ...scope }, options).read().text, 'ana bot words');
  },
  async 'a Studio draft and its plan are remembered per account'() {
    const { 'studioCreate.js': create, 'studioShotPlan.js': plan } = await page({ real: ['studioCreate.js', 'studioShotPlan.js'],
      stubs: { 'kipParts.js': { AJAR_COLOR_KEYS: ['d9b260'] } } });
    assert.notEqual(create.draftKey('ana'), create.draftKey('ben'));
    assert.notEqual(plan.planKey('ana', 'd1'), plan.planKey('ben', 'd1'));
  },
  async 'an address the other account left is not opened again'() {
    const { 'routes.js': routes } = await page({ real: ['routes.js'] });
    const left = { address: '/chat/ana-chat', account: 'ana' };
    assert.equal(routes.foreignRestore(left, '/chat/ana-chat', 'ben'), true);
    assert.equal(routes.foreignRestore(left, '/chat/ana-chat', 'ana'), false);
  },
};

(async () => {
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    try { Channel.all = []; Channel.sent = []; await run(); console.log(`ok - ${name}`); }
    catch (error) { failed++; console.error(`not ok - ${name}\n${error.stack}`); }
  }
  console.log(`${Object.keys(tests).length - failed} of ${Object.keys(tests).length} passed`);
  process.exit(failed ? 1 : 0);
})();
