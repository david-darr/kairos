// When does the Makes pane run an app? (Makes unit B, re-review 2 R3, 2026-11-30: behaviour, not text searches.)
// Run: node scripts/test_makes_viewer_gate.cjs   (scripts/test_chat_makes.py runs it too)
//
// The real static/js/makesViewer.js runs here against a small fake page (its imports are swapped for stubs; its own code
// is not touched), with the make's versions served by a fake api():
//   N3  in a window that cannot host a guest (a browser), an app waits for a click on Run, and that click is for its
//       version only: a new version the model makes later shows the gate again and mounts nothing.
//   N6  whether an app runs at once is a fact about the window (a working <webview>), never a flag: a window that has the
//       real electron/preload.js bridge as window.jarvis, and even the old makesFrameGuard flag and test hook set, but no
//       working <webview>, still waits for Run. The real preload, loaded with a fake electron, claims no guard either.
//   A window with a working <webview> (the desktop shell) runs each version at once in a guest of the make partition.
// Optional arguments (for checking an older copy): node scripts/test_makes_viewer_gate.cjs <makesViewer.js> <preload.js>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const viewerPath = path.resolve(process.argv[2] || path.join(root, 'static/js/makesViewer.js'));
const preloadPath = path.resolve(process.argv[3] || path.join(root, 'electron/preload.js'));

// -- a small fake page -------------------------------------------------------------------------------------------------
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.children = []; this.parent = null; this.dataset = {};
    this.hidden = false; this.textContent = ''; this.listeners = {}; this.className = '';
    const classes = new Set();
    this.classList = { add: (...c) => c.forEach(x => classes.add(x)), remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, on) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); }, contains: c => classes.has(c) || this.className.split(/\s+/).includes(c) };
  }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'class') this.className = String(value); }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  append(...nodes) { for (const n of nodes) if (n) { n.remove?.(); n.parent = this; this.children.push(n); } }
  replaceChildren(...nodes) { for (const c of this.children) c.parent = null; this.children = []; this.append(...nodes); }
  insertBefore(node, ref) { node.remove?.(); node.parent = this; const at = this.children.indexOf(ref); this.children.splice(at < 0 ? this.children.length : at, 0, node); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; } }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  removeEventListener(name, fn) { this.listeners[name] = (this.listeners[name] || []).filter(f => f !== fn); }
  dispatchEvent() { return true; }
  all() { return this.children.flatMap(c => [c, ...c.all()]); }
  find(cls) { return this.all().filter(n => n.classList.contains(cls)); }
}

function makePage({ webview }) {
  const documentElement = new FakeElement('html');
  const document = {
    documentElement,
    createElement(tag) {
      const node = new FakeElement(tag);
      // A window made with webviewTag has a working <webview> (it can name its guest); anywhere else it is a plain element.
      if (webview && String(tag).toLowerCase() === 'webview') node.getWebContentsId = () => 7;
      return node;
    },
  };
  const window = { addEventListener() {}, removeEventListener() {}, open() {} };
  return { document, window };
}

// The make's versions, served by the fake api().
const store = { meta: null, texts: {} };
const setMake = (latest) => {
  store.meta = { id: 'a1b2c3d4e5f6', type: 'app', title: 'Counter', latest, versions: Array.from({ length: latest }, (_, i) => ({ n: i + 1, by: 'Model' })) };
  for (let n = 1; n <= latest; n++) store.texts[n] = `<p>v${n}</p>`;
};
globalThis.__gateStubs = {
  api: async (url) => {
    const version = /\/versions\/(\d+)$/.exec(url);
    return version ? { content: store.texts[Number(version[1])] } : JSON.parse(JSON.stringify(store.meta));
  },
  el: (tag, attrs = {}, children = []) => {
    const node = globalThis.document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null) continue;
      if (key === 'class') node.setAttribute('class', value);
      else if (key === 'text') node.textContent = value;
      else if (key === 'hidden') node.hidden = !!value;
      else if (key.startsWith('on')) node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  },
};

// The viewer's own code, with each import line pointed at a stub module (the code under test is unchanged).
const stubs = {
  './api.js': 'export const api = (...a) => globalThis.__gateStubs.api(...a); export const el = (...a) => globalThis.__gateStubs.el(...a);',
  './artifactViewer.js': 'export const renderMarkdown = () => {}; export const renderSource = () => {}; export const loadingSkeleton = () => {};',
  './botsAppBridge.js': 'export const resolveTheme = () => ({}); export const watchTheme = () => ({ disconnect() {} });',
  './makesBridge.js': "export const SANDBOX = 'allow-scripts allow-forms'; export const frameUrl = (id, n, c) => `/api/makes/${id}/frame?v=${n}&channel=${c}`; export const newChannel = () => 'chan1234'; export const newNonce = () => 'n'.repeat(32); export const createMakesBridge = () => ({ destroy() {}, post() {}, handle() {} });",
  './makesPane.js': 'export const fadeIn = () => {};',
  './chatDeliverableModel.js': fs.readFileSync(path.join(root, 'static/js/chatDeliverableModel.js'), 'utf8'),
  './makesSideCardModel.js': 'export const stepWords = (n, latest) => `v${n} of ${latest}`;',
};
const source = fs.readFileSync(viewerPath, 'utf8').replace(/from '(\.\/[A-Za-z]+\.js)';/g, (whole, name) => {
  assert.ok(stubs[name], `a stub for ${name}`);
  return `from 'data:text/javascript,${encodeURIComponent(stubs[name]).replace(/'/g, '%27')}';`;
});

// The real preload, run with a fake electron: what it puts on window.jarvis in the app's window.
function preloadBridge() {
  let exposed = null;
  const electron = { contextBridge: { exposeInMainWorld: (name, api) => { if (name === 'jarvis') exposed = api; } },
    ipcRenderer: { invoke: async () => null, send() {}, on() {}, removeListener() {} } };
  vm.runInNewContext(fs.readFileSync(preloadPath, 'utf8'), { require: name => { assert.equal(name, 'electron'); return electron; }, process: { argv: [], platform: 'win32' } });
  assert.ok(exposed, 'the preload exposes window.jarvis');
  return exposed;
}

(async () => {
  const viewer = await import('data:text/javascript,' + encodeURIComponent(source));
  const timers = [];
  const realSetTimeout = setTimeout;
  globalThis.setTimeout = (fn, ms) => { const t = realSetTimeout(fn, ms); t.unref?.(); timers.push(t); return t; };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.location = { origin: 'http://127.0.0.1:8420' };

  async function mount(page, flags = {}) {
    globalThis.document = page.document; globalThis.window = page.window;
    if (flags.preload) page.window.jarvis = preloadBridge();
    if (flags.oldFlags) { page.window.jarvis = { ...(page.window.jarvis || {}), makesFrameGuard: true }; page.window.__kairosMakesFrameGuard = true; }
    const el = globalThis.__gateStubs.el;
    const tab = { url: '/makes/a1b2c3d4e5f6', content: el('div'), container: el('div'), controller: new AbortController(),
      title: el('span'), badge: el('span'), detail: el('span') };
    tab.container.append(tab.content);
    const make = viewer.mountMake(tab, {});
    await make.ready;
    const frames = () => tab.container.find('makes-app-frame');
    const gate = () => tab.container.find('makes-run-app')[0] || null;
    return { tab, make, frames, gate };
  }
  const settle = () => new Promise(r => realSetTimeout(r, 0));

  // -- a browser: Run per version (N3), and no flag makes it run at once (N6) -------------------------------------------
  for (const flags of [{}, { preload: true }, { preload: true, oldFlags: true }]) {
    const label = JSON.stringify(flags);
    setMake(1);
    const page = makePage({ webview: false });
    const { make, frames, gate } = await mount(page, flags);
    if (typeof viewer.hostedRun === 'function') assert.equal(viewer.hostedRun(), false, `no working <webview>: not a host (${label})`);
    assert.ok(gate(), `v1 waits for Run (${label})`);
    assert.equal(frames().length, 0, `nothing runs before Run (${label})`);
    gate().onclick();
    assert.equal(frames().length, 1, `Run mounts v1 (${label})`);
    assert.equal(frames()[0].tagName, 'IFRAME', `in an iframe (${label})`);
    assert.equal(frames()[0].getAttribute('sandbox'), 'allow-scripts allow-forms', `sandboxed, never same-origin (${label})`);
    // The model makes v2; the pane follows the latest, and v2 waits for its own click.
    setMake(2);
    await make.refresh({ version: 2 });
    await settle();
    assert.equal(make.shown, 2, `the pane follows v2 (${label})`);
    assert.equal(frames().length, 0, `v2 does not run on v1's click (${label})`);
    assert.ok(gate(), `v2 shows the gate again (${label})`);
    gate().onclick();
    assert.equal(frames().length, 1, `Run mounts v2 (${label})`);
    assert.ok(frames()[0].src.includes('v=2'), `the frame shows v2 (${label})`);
    setMake(3);
    await make.refresh({ version: 3 });
    await settle();
    assert.equal(frames().length, 0, `and v3 waits again (${label})`);
    // The side card's gold Run (makesSideCard.js) is the same click: the version on show, and only that one.
    make.run();
    assert.equal(frames().length, 1, `Run in the header mounts v3 (${label})`);
    assert.ok(frames()[0].src.includes('v=3'), `the frame shows v3 (${label})`);
    setMake(4);
    await make.refresh({ version: 4 });
    await settle();
    assert.equal(frames().length, 0, `v4 waits for its own click (${label})`);
    make.dispose();
  }

  // The real preload claims no guard: nothing on window.jarvis says apps may run (N6).
  const bridge = preloadBridge();
  const keys = [];
  (function walk(object, prefix) { for (const [k, v] of Object.entries(object)) { keys.push(prefix + k); if (v && typeof v === 'object') walk(v, prefix + k + '.'); } })(bridge, '');
  assert.deepEqual(keys.filter(k => /guard|makes/i.test(k)), [], 'the preload exposes no makes guard flag');

  // -- the desktop shell: a working <webview> runs each version at once, in the make partition -----------------------
  setMake(1);
  const shell = makePage({ webview: true });
  const { make, frames, gate } = await mount(shell, { preload: true });
  assert.equal(viewer.hostedRun(), true, 'a working <webview>: a host');
  assert.equal(gate(), null, 'no gate in the desktop shell');
  assert.equal(frames().length, 1);
  assert.equal(frames()[0].tagName, 'WEBVIEW');
  assert.equal(frames()[0].getAttribute('partition'), 'kairos-makes');
  setMake(2);
  await make.refresh({ version: 2 });
  await settle();
  assert.equal(frames().length, 1, 'v2 runs at once in its guest');
  assert.ok(frames()[0].getAttribute('src').includes('v=2'));
  make.dispose();

  for (const t of timers) clearTimeout(t);
  console.log('PASS: makes viewer gate (Run per version in a browser; a working <webview>, not a flag, decides)');
})().catch(error => { console.error(error); process.exit(1); });
