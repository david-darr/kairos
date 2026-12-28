// What the notch does with the host's answers over time (host features notch_redesign, notch_calls, kip_notices), with
// the real shell on a simulated clock: the features are asked again until the host answers, a sign-in after start-up is
// noticed, and a notice put off with Not now comes back when the server says it is unread again.
// Run: node scripts/test_notch_features.cjs
const assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const strip = file => fs.readFileSync(require.resolve('../static/js/' + file), 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
const settle = () => new Promise(resolve => setImmediate(resolve));

function element(tag = 'div') {
  const attrs = new Map(), classes = new Set();
  return { tagName: tag, dataset: {}, children: [], style: { setProperty() {} }, id: '',
    classList: { contains: n => classes.has(n), add: n => classes.add(n), remove: n => classes.delete(n), toggle(n, on = !classes.has(n)) { on ? classes.add(n) : classes.delete(n); } },
    append() {}, prepend() {}, remove() {}, replaceChildren() {}, set innerHTML(v) {},
    setAttribute(k, v) { attrs.set(k, v); }, getAttribute: k => attrs.get(k), toggleAttribute() {},
    addEventListener() {}, querySelector: () => null, getAnimations: () => [], animate: () => ({ finished: Promise.resolve() }),
    getContext: () => ({ clearRect() {}, fillRect() {} }), getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 30 }) };
}

// One notch over one made-up host. host: { features, notices, user, down } is changed as a test goes.
function notch(host) {
  let now = 0, next = 0; const jobs = new Map(), asked = {}, calls = [];
  const body = element(), byId = new Map();
  const doc = { body, documentElement: element(), createElement: element, createElementNS: (n, t) => element(t),
    getElementById: id => byId.get(id) || (byId.set(id, element()), byId.get(id)), dispatchEvent() {}, addEventListener() {} };
  const fetch = async url => {
    const key = String(url).split('?')[0]; asked[key] = (asked[key] || 0) + 1;
    if (host.down) throw new Error('the host is starting');
    const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
    if (key === '/api/auth/status') return reply(200, { username: host.user, is_admin: !!host.user });
    if (!host.user) return reply(401, { detail: 'authentication required' });
    if (key === '/api/notch/features') return host.features ? reply(200, host.features) : reply(404, {});
    if (key === '/api/front-desk/notices') return reply(200, { notices: host.notices || [] });
    return reply(200, key === '/api/triggers' ? { pending: [] } : key === '/api/notifications' ? { devices: [] } : key === '/api/agents/inbox' ? { items: [], reviews: [] } : []);
  };
  const clock = Date;
  class FakeDate extends clock { static now() { return 1.7e12 + now; } constructor(...a) { super(...(a.length ? a : [1.7e12 + now])); } }
  const shown = { panel: null };
  const context = { document: doc, CustomEvent: class {}, Date: FakeDate, Math, Set, Map, encodeURIComponent, innerHeight: 800, innerWidth: 1280, fetch,
    createGlow: () => ({ set() {} }),
    createTakeover: () => ({ get panel() { return shown.panel; }, revealed() {},
      show(want) { if ((want?.key ?? null) !== (shown.panel?.key ?? null)) shown.panel = want ? { key: want.key, node: element(), ...want.make() } : null; return shown.panel; } }),
    noticePanel: ({ key, notice }, deps) => ({ key, title: notice.title, kip: 'needs', kind: 'notice', notNow: () => deps.dismiss(key) }),
    watchDrags: () => ({ dragging: false }), dropPanel: () => null, createComposer: () => ({ open: false, want: () => null, folderWant: () => null, openComposer() {} }),
    createNotchCall: () => ({ bar: element(), shown: false, want: () => null, enable: on => calls.push(on), setExpanded() {} }),
    kipStyleOf: () => 'halftone', window: { addEventListener() {} }, localStorage: { getItem: () => '{}' }, matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ getPropertyValue: () => '#ffffff' }), createMascot: () => element('kairos-mascot'), KAIROS_SPEC: {}, BAYER4: Array(16).fill(.5),
    mascotUrl: () => 'data:,', avatarSpec: a => a, collectActivity: () => ({ need: [], work: [] }),
    chatStream: { live: () => true, subscribeAll() {}, connect: () => Promise.resolve(), sync: async () => {} },
    setInterval: (fn, ms) => { jobs.set(++next, { fn, at: now + ms, every: ms }); return next; }, clearInterval: id => jobs.delete(id),
    setTimeout: (fn, ms) => { jobs.set(++next, { fn, at: now + ms }); return next; }, clearTimeout: id => jobs.delete(id) };
  const load = (file, globals, names) => {
    const scope = vm.createContext({ document: doc, Date: FakeDate, Math, Set, Map, fetch, encodeURIComponent, innerHeight: 800, innerWidth: 1280, ...globals });
    vm.runInContext(strip(file) + `\nthis.api = { ${names} };`, scope); return scope.api;
  };
  const icons = load('notchIcons.js', {}, 'ICONS'), marks = load('notchModelMarks.js', {}, 'logoKeyOf, initialOf, modelLogo, logoRing');
  const quiet = load('notchQuiet.js', { ...icons, ...marks }, 'layoutFor, workingAgents, createQuietView, createQuietData, quickActions, upNextTile, nextEvent');
  Object.assign(context, icons, marks, quiet, load('notchSide.js', { ...icons, ...quiet }, 'createSideNotch, isSideEdge, sideCardAt, sideTop'),
    load('quotaReadings.js', {}, 'shortReading, modelGroups, toSnap, PROVIDERS, SIGN_IN'), load('notchSteps.js', {}, 'chatRows, taskRows'));
  vm.createContext(context); vm.runInContext(strip('notchShell.js') + '\nthis.make = createNotchShell;', context);
  context.make({ card: element(), bridge: {}, renderReadings() {}, hideCard() {} });
  return { asked, calls, shown, redesigned: () => body.classList.contains('n2'),
    async run(ms) {
      for (let end = now + ms; now < end;) {
        now += 1000;
        for (const [id, job] of [...jobs]) if (job.at <= now) { if (job.every) job.at += job.every; else jobs.delete(id); job.fn(); }
        for (let i = 0; i < 4; i++) await settle();
      }
    } };
}
const ON = { redesign: true, actions: true, calls: true, notices: true };
const MINUTE = 60000;

(async () => {
  const passed = [], failed = [];
  const check = async (name, fn) => { try { await fn(); passed.push(name); } catch (error) { failed.push(`${name}: ${error.message}`); } };

  await check('a first ask that fails is asked again, and the notch takes the new look', async () => {
    const host = { features: ON, user: 'david', down: true }, view = notch(host);
    await view.run(2000); assert.equal(view.redesigned(), false);
    host.down = false; await view.run(2 * MINUTE);
    assert.equal(view.redesigned(), true, 'the redesign came with the first answer');
    assert.deepEqual(view.calls, [true], 'and calls were switched on once');
  });
  await check('a sign-in after the notch opened is noticed', async () => {
    const host = { features: ON, user: null, notices: [{ key: 'fd-1', unread: true, title: 'Dana needs an answer' }] }, view = notch(host);
    await view.run(MINUTE); assert.equal(view.redesigned(), false); assert.equal(view.shown.panel, null);
    host.user = 'david'; await view.run(3 * MINUTE);
    assert.equal(view.redesigned(), true, 'the redesign');
    assert.equal(view.shown.panel?.title, 'Dana needs an answer', 'and the notice');
  });
  await check('once answered, the features are not asked again; a host without them is asked once', async () => {
    const view = notch({ features: ON, user: 'david' }); await view.run(10 * MINUTE);
    assert.equal(view.asked['/api/notch/features'], 1); assert.equal(view.asked['/api/auth/status'], 1);
    const old = notch({ features: null, user: 'david' }); await old.run(10 * MINUTE);
    assert.equal(old.asked['/api/notch/features'], 1); assert.equal(old.redesigned(), false);
  });
  await check('Not now puts a notice away until the server says it is unread again', async () => {
    const row = { key: 'fd-1', unread: true, title: 'Mara is waiting on the launch date' };
    const host = { features: ON, user: 'david', notices: [row] }, view = notch(host);
    await view.run(2000); assert.equal(view.shown.panel?.title, row.title);
    view.shown.panel.notNow(); assert.equal(view.shown.panel, null, 'away at once');
    await view.run(2 * MINUTE); assert.equal(view.shown.panel, null, 'a read that still lists it does not bring it back');
    host.notices = []; await view.run(60 * MINUTE); assert.equal(view.shown.panel, null, 'put off: the server leaves it out');
    host.notices = [row]; await view.run(2 * MINUTE);
    assert.equal(view.shown.panel?.title, row.title, 'an hour later it is back');
  });
  if (failed.length) { console.error('FAIL: ' + failed.join('\nFAIL: ')); process.exitCode = 1; }
  if (passed.length) console.log('PASS: ' + passed.join('; '));
})().catch(error => { console.error(error); process.exitCode = 1; });
