// Pages that showed the wrong thing after a slow or failed read: a bot's Activity and Inspector (botsAttentionDrawn.js),
// Studio's shot plan (studioShotPlan.js), the Workspace file tree (chatWorkspaceTree.js), and Kip's dock, whose menu lost
// the keyboard when it was drawn again (kipDock.js), a call's two device menus (chatCallDevices.js). The real modules in a
// small page with stand-ins. Run: node scripts/test_failed_reads_said.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { relaunch, makePage, settle } = require('./fixtures/tiny-dom.cjs');
relaunch(__filename);

const failures = []; let ran = 0;
async function check(name, fn) { ran++; try { await fn(); } catch (error) { failures.push(name); console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 4).join('\n     ')}`); } }
const later = () => { let give, refuse; const wait = new Promise((a, b) => { give = a; refuse = b; }); return { wait, give, refuse }; };
const words = node => String(node.textContent);

function attention() {
  let menu = null;
  const page = makePage({ stubs: { 'botsIcons.js': { icon: () => page.document.createElement('i') }, 'botsKip.js': { botKip: () => page.document.createElement('i') }, 'agentAvatar.js': { agentAvatar: () => page.document.createElement('i') },
    'botsUi.js': { h: (...a) => page.context.elFor(...a), openMenu: (anchor, items) => { menu = items; } },
    'botsAttentionHost.js': { BASE: '/b', entryLine: e => ({ title: e.title, detail: '', source: '', tone: '' }), errorText: e => String(e.message).replace(/^\d+: /, ''), unreadCount: () => 0 },
    'fieldFeatures.js': { fieldFeatureOn: async () => false }, 'botsSkillShareModel.js': { activityState: () => ({}) },
    'botsSkillCard.js': { loadSkillShareCss: async () => {}, sharesOf: () => '', skillFace: () => '', spinner: () => '' } } });
  page.context.elFor = makeEl(page.document);
  return { page, menu: () => menu };
}
// el()/h() as api.js and botsUi.js make them, for the parts used here.
function makeEl(document) {
  return (tag, props = {}, kids = []) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === undefined) continue;
      if (key === 'text') node.textContent = value; else if (key === 'class') node.className = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key === 'hidden' || key === 'disabled') node[key] = !!value; else node.setAttribute(key, String(value));
    }
    node.append(...[].concat(kids).filter(kid => kid != null)); return node;
  };
}
const now = Date.now() / 1000;
const BOTS = [{ id: 'ada', name: 'Ada' }, { id: 'ben', name: 'Ben' }];

(async () => {
  await check('one bot chosen while every bot is still being read shows only its own events', async () => {
    const { page, menu } = attention(), slow = later(); let first = true;
    const ctx = { args: {}, get: async url => { if (url === '/api/agents') return BOTS; if (url.includes('/ben/') ) return { entries: [{ id: 'b1', at: now, title: 'Ben wrote' }] };
      if (first) { first = false; await slow.wait; } return { entries: [{ id: 'a1', at: now, title: 'Ada wrote' }] }; } };
    const { mountActivity } = await page.run('botsAttentionDrawn.js'); const root = page.document.createElement('div'); page.document.body.append(root);
    mountActivity(root, ctx); await settle();
    root.querySelector('[data-action="bot"]').click(); await settle(); menu().find(item => item.label === 'Ben').onSelect(); await settle();
    assert.match(words(root), /Ben wrote/); slow.give(); await settle();
    assert.doesNotMatch(words(root), /Ada wrote/, 'the late answer for every bot is not drawn under Ben'); assert.match(words(root), /Ben wrote/);
  });
  await check('Activity that could not be read says so, and never that nothing was recorded', async () => {
    const { page } = attention(); const root = page.document.createElement('div');
    const { mountActivity } = await page.run('botsAttentionDrawn.js');
    await mountActivity(root, { args: {}, get: async url => { if (url === '/api/agents') return BOTS; throw new Error('500: The history could not be read.'); } });
    assert.match(words(root), /The history could not be read/); assert.doesNotMatch(words(root), /Nothing recorded/);
    const other = page.document.createElement('div');
    await mountActivity(other, { args: {}, get: async () => { throw new Error('500: The bots could not be read.'); } });
    assert.match(words(other), /The bots could not be read/); assert.doesNotMatch(words(other), /Nothing recorded/);
    // One of two fails: what was read shows, with the error over it.
    const half = page.document.createElement('div');
    await mountActivity(half, { args: {}, get: async url => { if (url === '/api/agents') return BOTS; if (url.includes('/ben/')) throw new Error('500: Not readable.'); return { entries: [{ id: 'a1', at: now, title: 'Ada wrote' }] }; } });
    assert.match(words(half), /Ada wrote/); assert.match(words(half), /Not readable/);
  });
  await check('The Inspector says a failed read, and a late answer is not drawn under another conversation', async () => {
    const { page, menu } = attention(); const { mountInspector } = await page.run('botsAttentionDrawn.js');
    const root = page.document.createElement('div');
    await mountInspector(root, { args: {}, get: async url => { if (url === '/api/agents') return BOTS; throw new Error('500: The conversations could not be read.'); } });
    assert.match(words(root), /The conversations could not be read/); assert.doesNotMatch(words(root), /No bot conversations yet/);
    const bad = page.document.createElement('div');
    await mountInspector(bad, { args: { sessionId: 's1', agentId: 'ada' }, get: async url => { if (url === '/api/agents') return BOTS; if (url.includes('/events')) throw new Error('500: Not readable.'); return []; } });
    assert.match(words(bad), /Not readable/); assert.doesNotMatch(words(bad), /No runs recorded|Loading/);
    const two = page.document.createElement('div'), slow = later();
    mountInspector(two, { args: { sessionId: 's1', agentId: 'ada' }, get: async url => { if (url === '/api/agents') return BOTS; if (url.startsWith('/api/sessions')) return [{ id: url.includes('ben') ? 's2' : 's1', title: 'Talk' }];
      if (url.includes('/s1/')) { await slow.wait; return { runs: [{ id: 'r1', title: 'Run of Ada' }], entries: [] }; } return { runs: [{ id: 'r2', title: 'Run of Ben' }], entries: [] }; } });
    await settle(); two.querySelector('[data-action="conversation"]').click(); await settle(); menu().find(item => /Ben/.test(item.label)).onSelect(); await settle();
    assert.match(words(two), /Run of Ben/); slow.give(); await settle(); assert.doesNotMatch(words(two), /Run of Ada/);
  });

  // -- Studio's shot plan
  async function plan(answer) {
    const asked = [], stored = {}, back = []; let create = null, store = 'plan-old';
    const page = makePage({ stubs: { 'api.js': { api: async () => ({ title: 'Film', version: 1, beats: [] }), el: (...a) => page.context.elFor(...a), toast: () => {} }, 'mascot.js': { createMascot: () => page.document.createElement('i') },
      'studioPages.js': { button: (text, onclick) => page.context.elFor('button', { text, onclick }), icon: () => page.document.createElement('i'), clock: String, pad2: String, secondsText: String, row: (...a) => page.context.elFor('p', { text: a[1] }),
        page: ({ main = [], actions = [] }) => { create = actions[0]; const node = page.context.elFor('div', {}, main); return { node, main: node, setMeta() {}, drawSide() {} }; },
        call: async (url, method) => { asked.push(`${method || 'GET'} ${url.split('/').slice(4).join('/')}`); if (/\/plans\//.test(url)) return answer(); if (url.endsWith('/plan')) return { request_id: 'plan-new', status: 'proposed', shots: [], beats: [] };
          return url.endsWith('/capabilities') ? { connections: [] } : { video_id: 'v1', idea: 'A lamp' }; } } } });
    page.context.elFor = makeEl(page.document);
    page.context.localStorage.setItem('kairos:studio-plan:v1:u:d1', store); void stored;
    const { mountShotPlan } = await page.run('studioShotPlan.js'); const host = page.document.createElement('div');
    await mountShotPlan(host, { user: 'u', draftId: 'd1', openCreate: from => back.push(from), openProject() {}, thumbBeat() {} }); await settle();
    return { host, asked, back: () => { create.click(); return back.at(-1); }, kept: () => page.context.localStorage.getItem('kairos:studio-plan:v1:u:d1') };
  }
  const status = (code, text) => { throw Object.assign(new Error(text), code ? { status: code } : {}); };
  await check('a shot plan that could not be read is kept, and Try again reads it', async () => {
    let fails = true;
    const p = await plan(() => (fails ? status(500, 'The server is busy.') : { request_id: 'plan-old', status: 'proposed', shots: [], beats: [], warnings: ['The old plan'] }));
    assert.equal(p.asked.some(line => line.startsWith('POST')), false, 'no new plan is made'); assert.equal(p.kept(), 'plan-old'); assert.match(words(p.host), /The server is busy/);
    fails = false; [...p.host.querySelectorAll('button')].find(b => b.textContent === 'Try again').click(); await settle(); assert.match(words(p.host), /The old plan/);
  });
  await check('Create takes the idea along from a plan that failed, and only from one', async () => {
    const failed = await plan(() => ({ request_id: 'plan-old', status: 'failed', error: 'No plan.', errors: [] })); assert.equal(failed.back()?.idea, 'A lamp');
    const works = await plan(() => ({ request_id: 'plan-old', status: 'proposed', shots: [], beats: [] })); assert.equal(works.back(), undefined);
  });
  await check('a plan that is really gone is made again', async () => { const p = await plan(() => status(404, 'Not found')); assert.ok(p.asked.some(line => line.startsWith('POST'))); });

  // -- The Workspace tree
  await check('a folder that could not be read once is shown when it is read again', async () => {
    const page = makePage({ stubs: { 'api.js': { el: (...a) => page.context.elFor(...a) } } }); page.context.elFor = makeEl(page.document);
    const { createTree } = await page.run('chatWorkspaceTree.js'); let broken = true;
    const load = async folder => { if (broken) throw new Error('500: Could not read this folder'); return { entries: folder ? [{ path: 'src/a.js', name: 'a.js' }] : [{ path: 'src', name: 'src', directory: true }] }; };
    const tree = createTree({ load, onOpen() {} }); await tree.setRoot({ start: '' }); assert.match(words(tree.element), /Could not read this folder/);
    broken = false; await tree.refresh(); assert.doesNotMatch(words(tree.element), /Could not read/); assert.match(words(tree.element), /src/);
    broken = true; await tree.reveal('src/a.js'); assert.match(words(tree.element), /Could not read/); broken = false; await tree.reveal('src/a.js'); assert.doesNotMatch(words(tree.element), /Could not read/); assert.match(words(tree.element), /a\.js/);
  });

  // -- A call's device menus
  await check('the two arrows of a call open one menu', async () => {
    const page = makePage({ stubs: { 'api.js': { el: (...a) => page.context.elFor(...a) }, 'chatCallIcons.js': { CALL_ICONS: {} }, 'voiceInput.js': { getInputDevice: () => '', setInputDevice() {} }, 'callOutput.js': { outputSupported: () => false, chooseOutput() {}, chosenOutput: () => '', callVolume: () => 1, setCallVolume() {} } } });
    page.context.elFor = makeEl(page.document);
    const { deviceMenus } = await page.run('chatCallDevices.js'); const mic = page.document.createElement('span'), voice = page.document.createElement('span'); page.document.body.append(mic, voice);
    const slow = later(), source = { mics: async () => { await slow.wait; return [{ id: 'm', label: 'Mic', chosen: true }]; }, speakers: async () => [{ id: 's', label: 'Speaker', chosen: true }], volume: async () => 1 };
    const menus = deviceMenus({ groups: { mic, voice }, source });
    menus.arrows.mic.click(); await settle(); menus.arrows.voice.click(); await settle(); slow.give(); await settle();
    assert.equal(page.document.querySelectorAll('.chat-call-menu').length, 1); assert.equal(menus.isOpen(), 'voice');
    menus.close(); assert.equal(page.document.querySelectorAll('.chat-call-menu').length, 0);
  });

  // -- Kip's dock
  await check("Kip's menu keeps the keyboard when it is drawn again", async () => {
    let items = [{ id: 't1', title: 'One', tail: '1 min', who: 'Kip', status: 'working' }, { id: 't2', title: 'Two', tail: '1 min', who: 'Kip', status: 'working' }];
    const page = makePage({ stubs: { 'botsUi.js': { h: (...a) => page.context.elFor(...a) }, 'agentAvatar.js': { agentAvatar: () => page.document.createElement('i') }, 'kipPageModel.js': { dockItems: () => ({ items, running: items.length }) } },
      globals: { ResizeObserver: class { observe() {} disconnect() {} } } });
    page.context.elFor = makeEl(page.document);
    const { mountKipDock } = await page.run('kipDock.js'); const host = page.document.createElement('div'); page.document.body.append(host);
    host.getBoundingClientRect = () => ({ width: 1200, right: 1200, left: 0, top: 0 });
    const dock = mountKipDock(host, { api: async () => ({}), openWork() {} }); await settle();
    host.querySelector('.kd-face').click(); const second = host.querySelectorAll('.kd-row')[1]; second.focus();
    items = items.map(item => ({ ...item, tail: '2 min' })); await dock.refresh();
    assert.equal(page.document.activeElement?.dataset?.taskId, 't2'); assert.match(String(page.document.activeElement.className), /kd-row/); assert.match(words(page.document.activeElement), /2 min/);
    // That work is over: the keyboard stays in the menu, on what took its place.
    items = items.slice(0, 1); await dock.refresh(); assert.equal(page.document.activeElement?.dataset?.taskId, 't1');
    host.querySelector('.kd-mark').focus(); await dock.refresh(); assert.match(String(page.document.activeElement?.className), /kd-mark/);
    dock.dispose();
  });

  await check("Kip's dock has one next read at a time, and none once it is gone", async () => {
    const timers = new Map(); let next = 1, reads = 0, hold = [];
    const page = makePage({ stubs: { 'botsUi.js': { h: (...a) => page.context.elFor(...a) }, 'agentAvatar.js': { agentAvatar: () => page.document.createElement('i') }, 'kipPageModel.js': { dockItems: () => ({ items: [], running: 0 }) } },
      globals: { ResizeObserver: class { observe() {} disconnect() {} }, setTimeout: fn => { timers.set(next, fn); return next++; }, clearTimeout: id => timers.delete(id) } });
    page.context.elFor = makeEl(page.document);
    const { mountKipDock } = await page.run('kipDock.js'); const host = page.document.createElement('div'); page.document.body.append(host);
    host.getBoundingClientRect = () => ({ width: 1200, right: 1200, left: 0, top: 0 });
    const dock = mountKipDock(host, { api: () => { reads += 1; return new Promise(done => hold.push(done)); }, openWork() {} });
    dock.refresh(); dock.refresh(); hold.splice(0).forEach(done => done({})); await settle();   // three reads that overlap
    assert.equal(timers.size, 1, 'one next read');
    dock.refresh(); dock.dispose(); hold.splice(0).forEach(done => done({})); await settle();
    const before = reads; [...timers.values()].forEach(fn => fn()); dock.refresh(); await settle();
    assert.equal(timers.size, 0); assert.equal(reads, before, 'nothing is read for a dock that is gone');
  });

  // -- A failed team move: the drop itself, cut out of the canvas (the drag before it needs a real pointer).
  await check('a bot that could not be moved to another team is said on screen', async () => {
    const text = fs.readFileSync(path.join(__dirname, '../static/js/botsTeamCanvas.js'), 'utf8'), from = text.indexOf('  const finish = async'), to = text.indexOf("  surface.addEventListener('pointerup'", from);
    const said = [], live = {}, ctx = { confirm: async () => true, toast: line => said.push(line) };
    const drop = request => new Function('ctx', 'live', 'request', `let active = { moving: true, kind: 'bot', botId: 'ada', teamId: 't1' }, ghost = null, suppressClick = false, disposed = false, view = {}; const world = { children: [] }, tiles = [];
      const save = () => {}, refresh = save, teamChanged = save, worldPoint = save, dropTarget = () => ({ name: 'Sales' }), withReach = (id, change, go) => go(), teamError = e => e.message.replace(/^\\d+: /, ''); ${text.slice(from, to)}; return finish({});`)(ctx, live, request);
    await drop(async () => { throw new Error('403: Only an admin can do that.'); }); assert.deepEqual(said, ['The bot was not moved. Only an admin can do that.']);
    await drop(async () => ({})); assert.equal(said.length, 1);
  });
  await check("a bot's model button never asks to set up a model because the list failed to load", async () => {
    let shown = null, options = null, list = null, setUp = 0;
    const page = makePage({ stubs: { 'api.js': { el: (...a) => page.context.elFor(...a), api: async url => { if (!url.endsWith('/choices')) return []; if (!list) throw new Error('503: busy'); return list; } },
      'chatBotModel.js': { choiceGroups: () => [] }, 'modelEffortModel.js': { newestPerFamily: rows => rows },
      'modelEffortPopup.js': { createModelButton: given => { options = given; const wrap = page.document.createElement('span'); return { wrap, update: state => { shown = { ...shown, ...state }; }, refreshModels() {}, close() {} }; } },
      'chatUsageRing.js': { mountUsageRing: () => ({ button: page.document.createElement('i'), setEndpoint() {}, refresh() {}, setContext() {}, dispose() {} }) } } });
    page.context.elFor = makeEl(page.document);
    const { mountBotsModelRow } = await page.run('botsChatModel.js'); const row = mountBotsModelRow({ sessionId: () => 's1', onSetup: () => { setUp++; } });
    await row.update(null); assert.equal(shown.setup, false, 'the button does not open the guide'); assert.equal(shown.name, 'Models could not be read');
    const rows = await options.loadModels(); assert.equal(rows[0].note, 'The models could not be read.'); assert.equal(rows[1].label, 'Try again');
    list = [{ id: 'm1', name: 'Work', model: 'a-model', kind: 'local' }]; await rows[1].onClick(); assert.equal(shown.name, 'Choose model', 'the list is read again'); assert.equal(shown.setup, false);
    list = []; const empty = mountBotsModelRow({ sessionId: () => 's1' }); await empty.update(null); assert.equal(shown.setup, true, 'with none connected it still offers the guide'); assert.equal(setUp, 0);
  });
  await check("Studio's model button never asks to set up a model because the list failed to load", async () => {
    let shown = null, options = null, list = [], unread = true, retried = 0;
    const page = makePage({ stubs: { 'api.js': { api: async () => [] }, 'modelEffortModel.js': { newestPerFamily: rows => rows },
      'modelEffortPopup.js': { createModelButton: given => { options = given; return { wrap: null, button: null, update: state => { shown = state; }, close() {} }; } } } });
    const { createStudioModel } = await page.run('studioModelCard.js');
    const model = createStudioModel({ connections: () => list, unread: () => unread, onRetry: () => { retried++; unread = false; list = [{ id: 'm1', name: 'Work' }]; model.paint(); }, get: () => null, set() {} });
    model.paint(); assert.equal(shown.setup, false, 'the button does not open the guide'); assert.equal(shown.name, 'Models could not be read');
    for (const load of [options.loadModels, options.loadAllModels]) { const rows = await load(); assert.equal(rows[0].note, 'The models could not be read.'); assert.equal(rows[1].label, 'Try again'); assert.equal(rows.only, true); }
    await (await options.loadModels())[1].onClick(); assert.equal(retried, 1); assert.equal(shown.name, 'Choose model'); assert.equal(shown.setup, false);
    list = []; model.paint(); assert.equal(shown.setup, true, 'with none connected it still offers the guide');
    const other = createStudioModel({ connections: () => [], get: () => null, set() {} }); other.paint(); assert.equal(shown.setup, true, 'a prompt bar that does not say stays as it was');
  });
  console.log(`${ran - failures.length} of ${ran} passed`); process.exit(failures.length ? 1 : 0);
})();
