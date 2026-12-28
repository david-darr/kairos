// Records one closed page for a Studio film: Kairos's own demo, an app made in the chat, or a shot a model has drawn as a page of
// its own (core/video_drawn.py). The plan was checked and approved
// before it came here (core/video_screen_steps.py, core/video_screen_gate.py). There is no screen capture in this file: it only
// ever pictures the hidden window it opens itself.
//   - An app runs in the make partition under every guard of electron/makesFrameGuard.js, as in the Makes pane.
//   - The demo runs in a partition of its own that keeps nothing: its files are handed to the page by this process (no server,
//     no port), and every other connection goes into the same dead end.
//   - A drawn shot runs like the demo, in a partition of its own: its one page came with the job, and beside it only Kairos's own
//     fonts and three.js are handed out. It has no steps; its pictures are taken one after another from the page's first moment,
//     and the same page gives the same pictures (screenClock.js exact).
// The page's clock stands still between pictures (screenClock.js). Parts are found by the role and name the browser's own
// accessibility tree gives them, and looked at from an isolated world the page's code cannot reach. Before a text is typed, the
// field's own facts go to the backend, which says whether it may (core/video_screen_gate.py field_problem).
const { app, BrowserWindow, session } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const makesGuard = require('./makesFrameGuard');
const screenClock = require('./screenClock');

const MAKE_PATH = /^\/api\/makes\/([a-f0-9]{12})\/frame\?v=[1-9][0-9]{0,5}&channel=kscreen([a-f0-9]{6})$/;
const DEMO_PARTITION = 'kairos-demo-recording';      // a name without the keeping prefix: only in memory
const DEMO_ORIGIN = 'http://localhost';
const DRAWN_PARTITION = 'kairos-drawn-shot', DRAWN_ADDRESS = DEMO_ORIGIN + '/shot';
const DRAWN_FILE = /^\/(fonts\/(looks\/[a-z0-9]+\/)?[^/\\]+\.(ttf|woff2)|vendor\/three\/three\.(core|module)\.js)$/;
// What a drawn shot may do: its own code and styles, pictures inside the page, and nothing from anywhere else.
const DRAWN_POLICY = `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${DEMO_ORIGIN}/vendor/three/three.module.js ${DEMO_ORIGIN}/vendor/three/three.core.js; style-src 'unsafe-inline'; `
  + `img-src data: blob:; font-src data: ${DEMO_ORIGIN}/fonts/; connect-src 'none'; media-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; `
  + "base-uri 'none'; form-action 'none'; sandbox allow-scripts";
const DRAWN_PAGE = 24e6, DRAWN_MEMORY = 1.5e6, DRAWN_MINUTES = 10;      // letters of the page with its pictures; KB its process may hold; how long the drawing may take
const MOST_SECONDS = 60, IN_PART = 8, QUALITY = 90, LOOK_FOR = 2, READY_FOR = 8, SETTLE = { demo: 3, make: .4 };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.webmanifest': 'application/json', '.txt': 'text/plain' };
// The names Chromium's accessibility tree has for a role, where they differ.
const AX = { img: ['image', 'img'], text: ['StaticText'], textbox: ['textbox'], searchbox: ['searchbox'], combobox: ['combobox', 'ComboBoxSelect', 'ComboBoxMenuButton', 'TextFieldWithComboBox'] };
const KEYS = { Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], Tab: [9, 'Tab'], Backspace: [8, 'Backspace'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'],
  ArrowRight: [39, 'ArrowRight'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'], Home: [36, 'Home'], End: [35, 'End'], Space: [32, 'Space', ' '] };
// Private fields are never readable in a picture, whatever stands in them; the demo's way back to the website is not part of it, and neither is its own badge: the film says "Sample data" itself.
const COVER = `input[type=password], [autocomplete*="password"], [autocomplete*="one-time-code"], [autocomplete*="cc-"] { -webkit-text-security: disc !important; color: transparent !important; text-shadow: none !important; }
  .demo-back, .demo-note, .demo-badge { display: none !important; }`;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = p => { const k = clamp(p, 0, 1); return k * k * k * (k * (k * 6 - 15) + 10); };
// The pointer's way, one place a frame: the same as pathOf in static/motion/screen.js (scripts/test_screen_recorder.cjs holds them together).
function pathOf(from, to, fps) {
  const dx = to[0] - from[0], dy = to[1] - from[1], far = Math.hypot(dx, dy);
  if (far < .5) return [[...to]];
  const n = Math.max(1, Math.round(clamp(.45 + far / 2000, .45, .9) * fps)), bend = Math.min(24, far * .06);
  return Array.from({ length: n }, (_, i) => { const k = smooth((i + 1) / n), b = Math.sin(Math.PI * k) * bend; return [from[0] + dx * k - dy / far * b, from[1] + dy * k + dx / far * b]; });
}
const plain = value => String(value ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 120).trim();

// Every frame of the page, all in the page's own process: only there does the held clock reach them, and with it the held-back copy,
// print and speech (screenClock.js). Today's Chromium keeps an app's inner frames there; one that is not ends the recording.
function heldFrames(frames) {
  if (frames.some(f => f.processId !== frames[0].processId)) throw new Error('a part of the page runs on its own, so it cannot be recorded');
  return frames;
}

// KB a drawn shot holds: its page's own process, and what the graphics process took since the shot's window opened.
const graphics = metrics => metrics.find(m => m.type === 'GPU')?.memory.workingSetSize || 0;
const memoryOf = (metrics, pid, before) => (metrics.find(m => m.pid === pid)?.memory.workingSetSize || 0) + Math.max(0, graphics(metrics) - before);

// The demo's files as this install has them (the installed app carries them with its backend); null when it has none.
function demoFolder(root = path.join(__dirname, '..', 'docs', 'demo'), packed = process.resourcesPath && path.join(process.resourcesPath, 'backend', 'docs', 'demo')) {
  return [packed, root].find(folder => folder && fs.existsSync(path.join(folder, 'index.html'))) || null;
}

// The demo's file for an address, or null: only a file inside the folder.
function demoFile(folder, address) {
  try {
    const url = new URL(address);
    if (url.origin !== DEMO_ORIGIN) return null;
    const inside = decodeURIComponent(url.pathname), file = path.resolve(folder, '.' + (inside.endsWith('/') ? inside + 'index.html' : inside));
    return !inside.includes('\0') && (file === folder || file.startsWith(folder + path.sep)) ? file : null;
  } catch { return null; }
}

// The folder with Kairos's own fonts and three.js, for a drawn shot.
function staticFolder(root = path.join(__dirname, '..', 'static'), packed = process.resourcesPath && path.join(process.resourcesPath, 'backend', 'static')) {
  return [packed, root].find(folder => folder && fs.existsSync(path.join(folder, 'vendor', 'three', 'three.module.js'))) || null;
}

// A font or three.js for a drawn shot, or null for everything else.
function drawnFile(folder, address) {
  const file = demoFile(folder, address);
  try { return file && DRAWN_FILE.test(decodeURIComponent(new URL(address).pathname)) ? file : null; } catch { return null; }
}

// A session that keeps nothing and reaches nothing: `answer(address)` says what a request gets, {file} or {text}, or null for none.
async function closedSession(partition, sinkPort, answerOf) {
  const own = session.fromPartition(partition);
  await own.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${sinkPort}`, proxyBypassRules: '<-loopback>' });
  own.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.removeAllListeners('will-download');
  own.on('will-download', event => event.preventDefault());
  own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !/^(data|blob|devtools):/.test(details.url) && !answerOf(details.url) }));
  if (own.protocol.isProtocolHandled('http')) own.protocol.unhandle('http');
  own.protocol.handle('http', async request => {
    const given = request.method === 'GET' ? answerOf(request.url) : null;
    try {
      if (given.text !== undefined) return new Response(given.text, { headers: { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': DRAWN_POLICY, 'X-DNS-Prefetch-Control': 'off', 'Referrer-Policy': 'no-referrer' } });
      return new Response(await fs.promises.readFile(given.file), { headers: { 'Content-Type': TYPES[path.extname(given.file).toLowerCase()] || 'application/octet-stream', ...given.headers } });
    } catch { return new Response('', { status: 404 }); }
  });
  await own.clearStorageData();
  return own;
}

// What the backend must have sent; anything else is refused before a window opens.
function checked(job) {
  const view = job.view || {}, source = job.source || {};
  const sized = [view.width, view.height].every(v => Number.isInteger(v) && v >= 64 && v <= 1920) && [1, 2, 3].includes(view.scale);
  if (source.kind === 'drawn') {
    if (!sized || ![30, 60].includes(job.fps) || typeof source.page !== 'string' || !source.page || source.page.length > DRAWN_PAGE
      || !Number.isInteger(job.frames) || job.frames < 1 || job.frames > MOST_SECONDS * job.fps) throw new Error('refused an invalid recording job');
    return { view, source };
  }
  const make = source.kind === 'make' ? MAKE_PATH.exec(String(source.path || '')) : null;
  if (!sized || ![30, 60].includes(job.fps) || !Array.isArray(job.steps) || !job.steps.length || job.steps.length > 40
    || (source.kind !== 'demo' && (!make || !make[1].startsWith(make[2])))) throw new Error('refused an invalid recording job');
  return { view, source };
}

// An app keeps its data through the host bridge (static/js/makesBridge.js). While it is recorded this answers it, so that it does not
// stand there loading: the app opens as new, and what it saves is gone with the recording. What the person keeps in it is not shown.
const STORED = 5 * 1024 * 1024;
function appStorage() {
  const kept = new Map(), used = () => [...kept].reduce((n, [key, text]) => n + key.length + text.length, 0);
  const DO = {
    get: ({ key }) => ({ value: kept.has(key) ? JSON.parse(kept.get(key)) : null }),
    set: ({ key, value }) => { const text = JSON.stringify(value ?? null); if (used() + key.length + text.length > STORED) throw new Error("This app's storage is full."); kept.set(key, text); return { ok: true, used: used() }; },
    remove: ({ key }) => { kept.delete(key); return { ok: true, used: used() }; },
    keys: () => ({ keys: [...kept.keys()] }),
    clear: () => { kept.clear(); return { ok: true, used: 0 }; },
  };
  // The answer to a message of the app, or null for one that is not about its storage.
  return message => {
    const op = /^storage\/(get|set|remove|keys|clear)$/.exec(String(message?.method))?.[1], params = message?.params || {};
    if (!op || message.jsonrpc !== '2.0' || !Number.isInteger(message.id)) return null;
    const say = more => ({ jsonrpc: '2.0', id: message.id, ...more });
    if (/^(get|set|remove)$/.test(op) && (typeof params.key !== 'string' || !params.key || params.key.length > 200)) return say({ error: { code: -32602, message: 'A storage key is text, 1 to 200 characters.' } });
    try { return say({ result: DO[op](params) }); } catch (error) { return say({ error: { code: -32000, message: error.message } }); }
  };
}
// The first part a recording needs, when nothing before it can bring that part about: with it on the page, the app is ready.
function firstPart(steps) {
  for (const step of steps) { if (step.target) return step.target; if (!['open', 'wait', 'mark'].includes(step.do)) return null; }
  return null;
}

// `send(packet)` hands the next part to the backend and gives its answer; `opened(win)` lets the worker cancel.
// The closed window: every guard of a make's guest and its arguments (no name looked up for a page's hints), and for an app the word
// that its storage is answered here (makes-guest-preload.js).
function windowOptions(source, view, own) {
  const { partition, ...safe } = makesGuard.guestPreferences({});
  return { show: false, width: view.width, height: view.height, useContentSize: true, frame: false, paintWhenInitiallyHidden: true,
    webPreferences: { ...safe, additionalArguments: [...safe.additionalArguments, ...(source.kind === 'make' ? ['--kairos-recorded'] : [])], session: own,
      offscreen: { deviceScaleFactor: view.scale }, backgroundThrottling: false } };
}

async function record(origin, job, { send, opened = () => {}, demo = demoFolder(), files = staticFolder() }) {
  const { view, source } = checked(job);
  const host = makesGuard.installedHost();
  if (!host) throw new Error('a recording needs the make host (electron/makesFrameGuard.js)');
  const isDemo = source.kind === 'demo', isDrawn = source.kind === 'drawn';
  if (isDemo && !demo) throw new Error('this Kairos does not have the demo');
  if (isDrawn && !files) throw new Error('this Kairos does not have its fonts and three.js');
  const demoGives = url => { const file = demoFile(demo, url); return file && { file }; };
  // The page has no address of its own (sandbox), so its fonts and scripts need leave to be used by it.
  const drawnGives = url => { if (url === DRAWN_ADDRESS) return { text: source.page }; const file = drawnFile(files, url); return file && { file, headers: { 'Access-Control-Allow-Origin': '*' } }; };
  const gives = isDemo ? demoGives : isDrawn ? drawnGives : null;
  const own = gives ? await closedSession(isDemo ? DEMO_PARTITION : DRAWN_PARTITION, host.sinkPort, gives) : host.session;
  const win = new BrowserWindow(windowOptions(source, view, own));
  opened(win);
  const wide = view.width * view.scale, high = view.height * view.scale;
  const page = win.webContents, name = '__k' + crypto.randomBytes(9).toString('hex'), address = isDemo ? DEMO_ORIGIN + '/index.html' : isDrawn ? DRAWN_ADDRESS : origin + source.path;
  let giveUp, watch;
  const ended = new Promise((_, reject) => {
    giveUp = reject;
    win.once('closed', () => reject(new Error('the recording was stopped')));
    page.once('render-process-gone', () => reject(new Error('the page being recorded crashed')));
  });
  ended.catch(() => {});
  const live = promise => Promise.race([promise, ended]);
  const within = (promise, seconds, what) => { let t; return Promise.race([live(promise), new Promise((_, no) => { t = setTimeout(() => no(new Error(what)), seconds * 1000); })]).finally(() => clearTimeout(t)); };
  const stuck = 'the page being recorded stopped answering';
  const cdp = (method, params) => within(page.debugger.sendCommand(method, params), 20, stuck);
  const events = [], marks = [], said = [];
  let frames = [], doing = 0, count = 0, sending = null, last = null, at = [view.width / 2, view.height * .82], world = 0, hidden = 0;

  const now = () => count / job.fps;
  const flush = async () => { if (!frames.length) return; const part = frames; frames = []; await sending; sending = live(send({ frames: part, step: doing })); sending.catch(() => {}); };
  // One picture on: the page's clock moves in every frame of the page, the window paints, the picture is kept.
  const tick = async (ms = 1000 / job.fps) => {
    const step = `window[${JSON.stringify(name)}]?.step(${ms})`;
    await within(Promise.all(heldFrames(page.mainFrame.framesInSubtree).map(f => f.executeJavaScript(step, false).catch(() => 0))), 20, stuck);
    await within(page.executeJavaScript(`window[${JSON.stringify(name)}]?.painted()`, false), 20, stuck);
  };
  const point = (type, more = {}) => cdp('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], pointerType: 'mouse', ...more });
  const frame = async (to, ms) => {
    if (count >= MOST_SECONDS * job.fps) throw new Error(`the recording is longer than ${MOST_SECONDS} seconds; use fewer steps`);
    if (to) { at = to; await point('mouseMoved'); }
    await tick(ms);
    if (isDrawn && !count) {        // what already moved while the page opened is back at its start: let that reach the window before it is pictured
      await within(page.executeJavaScript(`window[${JSON.stringify(name)}]?.first()`, false), 20, stuck);
      await within(page.capturePage(), 20, stuck).catch(() => null);
      await live(new Promise(r => setTimeout(r, 120)));
    }
    let picture = null, why = '';
    for (let i = 0; i < 4; i++) {
      const image = await within(page.capturePage(), 20, stuck).catch(error => { if (/stopped answering|was stopped|crashed/.test(error.message)) throw error; why = error.message; return null; }), size = image?.getSize();
      // On a display that is itself enlarged the window can come out a pixel larger than asked: that edge is cut off.
      const over = size ? [size.width - wide, size.height - high] : [-1, -1];
      if (over.every(v => v >= 0 && v <= 2 * view.scale)) { picture = (over[0] || over[1] ? image.crop({ x: 0, y: 0, width: wide, height: high }) : image).toJPEG(QUALITY); break; }
      why = why || (size ? `${size.width} x ${size.height}` : '');
      await live(new Promise(r => setTimeout(r, 40)));
    }
    if (!picture) throw new Error(`the page being recorded did not draw (${why})`);
    frames.push([last && last.equals(picture) ? null : picture.toString('base64'), at[0], at[1]]);
    last = picture; count++;
    if (frames.length >= IN_PART) await flush();
  };
  const hold = async seconds => { for (let n = Math.max(1, Math.round(seconds * job.fps)); n > 0; n--) await frame(); };

  const load = async (steps = []) => {
    let code = 200;
    page.once('did-navigate', (_event, _url, status) => { code = status; });
    // An app that tries to leave as it opens is held back, and that counts as an aborted load (-3) although the page stays and finishes.
    const there = new Promise(done => page.once('did-finish-load', done));
    await within(win.loadURL(address).catch(error => { if (error.errno !== -3) throw error; return there; }), 30, 'the page to record did not load');
    if (code >= 400) throw new Error(`the page to record is not there (${code})`);
    if (!isDrawn) await live(page.insertCSS(COVER, { cssOrigin: 'user' }));
    await within(page.executeJavaScript('Promise.race([document.fonts.ready, new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; })]).then(() => 1)', false), 10, 'x').catch(error => { if (error.message !== 'x') throw error; });
    if (isDrawn) return;
    for (let n = Math.round(SETTLE[source.kind] * job.fps); n > 0; n--) await tick();      // what a page does as it opens, before the first picture
    const tree = await cdp('Page.getFrameTree');
    world = (await cdp('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'recorder' })).executionContextId;
    await cdp('DOM.getDocument', { depth: 0 });
    // An app that is still loading is waited for, off the film: nothing in it has to be made faster to be recorded.
    const first = source.kind === 'make' && firstPart(steps);
    if (first) for (let n = Math.round(READY_FOR * job.fps / 6); n > 0 && !(await look(first)).found.length; n--) for (let i = 0; i < 6; i++) await tick();
  };
  const on = async (objectId, fn, ...args) => {
    const said = await cdp('Runtime.callFunctionOn', { objectId, functionDeclaration: String(fn), arguments: args.map(a => a && a.objectId ? { objectId: a.objectId } : { value: a }), returnByValue: true });
    if (said.exceptionDetails) throw new Error('a part of the page could not be read');
    return said.result.value;
  };
  const object = async backendNodeId => (await cdp('DOM.resolveNode', { backendNodeId, executionContextId: world })).object.objectId;
  const evaluated = async expression => (await cdp('Runtime.evaluate', { expression, contextId: world })).result.objectId || null;
  const boxOf = async backendNodeId => {
    const { quads } = await cdp('DOM.getContentQuads', { backendNodeId }).catch(() => ({ quads: [] }));
    const xs = quads.flatMap(q => [q[0], q[2], q[4], q[6]]), ys = quads.flatMap(q => [q[1], q[3], q[5], q[7]]);
    if (!xs.length) return null;
    const box = [Math.min(...xs), Math.min(...ys)]; box.push(Math.max(...xs) - box[0], Math.max(...ys) - box[1]);
    return box[2] >= 1 && box[3] >= 1 ? box : null;
  };
  // The one part with this role and name. It may still be on its way in, so the page gets a little time, on the film.
  const look = async target => {
    const { root } = await cdp('DOM.getDocument', { depth: 0 }), found = [], others = [];
    for (const role of AX[target.role] || [target.role]) for (const node of (await cdp('Accessibility.queryAXTree', { nodeId: root.nodeId, role })).nodes) {
      if (node.ignored || !node.backendDOMNodeId) continue;
      const called = plain(node.name?.value);
      if (called !== target.name) { if (called) others.push(called); continue; }
      const box = await boxOf(node.backendDOMNodeId);
      if (box && !found.some(f => f.id === node.backendDOMNodeId)) found.push({ id: node.backendDOMNodeId, box, ...target });
    }
    return { found, others };
  };
  const find = async target => {
    let got = await look(target);
    for (let n = Math.round(LOOK_FOR * job.fps / 6); !got.found.length && n > 0; n--) { await hold(6 / job.fps); got = await look(target); }
    if (got.found.length === 1) return got.found[0];
    if (got.found.length) throw new Error(`${got.found.length} parts are a ${target.role} called "${target.name}"; choose one with a name of its own`);
    throw new Error(`the page has no ${target.role} called "${target.name}"${got.others.length ? '. It has: ' + [...new Set(got.others)].slice(0, 8).join(', ') : ''}`);
  };
  const middle = box => [box[0] + box[2] / 2, box[1] + box[3] / 2];
  const inView = ([x, y]) => x >= 1 && y >= 1 && x <= view.width - 1 && y <= view.height - 1;
  // Scrolls the nearest part that can, by screens of its own height or until `part` stands in its middle.
  const scroll = async (part, by) => {
    const start = part ? await object(part.id) : await evaluated(`document.elementFromPoint(${at[0]}, ${at[1]}) || document.body`);
    const areaFn = `function (own) { let n = this; if (!own) n = n.parentElement; for (; n; n = n.parentElement) { const s = getComputedStyle(n); if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(s.overflowY)) return n; } return document.scrollingElement; }`;
    const area = (await cdp('Runtime.callFunctionOn', { objectId: start, functionDeclaration: areaFn, arguments: [{ value: by !== null }] })).result.objectId;
    const [from, to] = await on(area, function (part, by) {
      const most = this.scrollHeight - this.clientHeight, top = this === document.scrollingElement ? 0 : this.getBoundingClientRect().top;
      const want = by === null ? this.scrollTop + part.getBoundingClientRect().top + part.getBoundingClientRect().height / 2 - top - this.clientHeight / 2 : this.scrollTop + by * this.clientHeight * .85;
      return [this.scrollTop, Math.max(0, Math.min(most, want))];
    }, part ? { objectId: start } : null, by);
    if (Math.abs(to - from) < 1) return;
    events.push({ t: now(), kind: 'scroll', x: at[0], y: at[1] });
    const n = Math.round(clamp(.5 + Math.abs(to - from) / view.height * .35, .6, 2) * job.fps);
    for (let i = 1; i <= n; i++) { await on(area, function (y) { this.scrollTo({ top: y, behavior: 'instant' }); }, from + (to - from) * smooth(i / n)); await point('mouseMoved'); await frame(); }
  };
  const reach = async target => {
    let part = await find(target);
    if (!inView(middle(part.box))) { await scroll(part, null); part = await find(target); }
    if (!inView(middle(part.box))) throw new Error(`the ${target.role} "${target.name}" is outside the picture`);
    for (let again = 0; again < 3; again++) {
      const to = middle(part.box);
      if (Math.hypot(to[0] - at[0], to[1] - at[1]) < (again ? 3 : .5)) break;
      for (const p of pathOf(at, to, job.fps)) await frame(p);
      part = await find(target);      // it may have moved meanwhile
    }
    return part;
  };
  const about = part => ({ name: part.name, role: part.role, box: part.box });
  const click = async part => {
    // Asked of the page itself, in the window's own points: DOM.getNodeForLocation counts from the top of a page that has scrolled.
    const free = await on(await object(part.id), function (x, y) { const n = this.getRootNode().elementFromPoint?.(x, y); return !!n && (this.contains(n) || n.contains(this) && n.textContent === this.textContent || [...(this.labels || [])].some(l => l.contains(n))); }, at[0], at[1]);
    if (!free) throw new Error(`something covers the ${part.role} "${part.name}"`);
    events.push({ t: now(), kind: 'down', x: at[0], y: at[1], target: about(part) });
    await point('mousePressed', { button: 'left', buttons: 1, clickCount: 1 }); await hold(.09);
    events.push({ t: now(), kind: 'up', x: at[0], y: at[1] });
    await point('mouseReleased', { button: 'left', clickCount: 1 }); await hold(.12);
  };
  const press = async key => {
    const [windowsVirtualKeyCode, code, text] = KEYS[key], event = { key: key === 'Space' ? ' ' : key, code, windowsVirtualKeyCode };
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text ? { text } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  };
  const FOCUS = '(() => { let n = document.activeElement; while (n?.shadowRoot?.activeElement) n = n.shadowRoot.activeElement; return n; })()';
  // The field the cursor really stands in, as the page has it now.
  const field = async () => {
    const objectId = await evaluated(FOCUS);
    if (!objectId) return null;
    const { node } = await cdp('DOM.describeNode', { objectId });
    const called = (await cdp('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false })).nodes[0]?.name?.value;
    const facts = await on(objectId, function () {
      const tag = this.isContentEditable ? 'editable' : this.tagName.toLowerCase(), get = a => this.getAttribute(a) || '';
      return { tag, type: tag === 'input' ? get('type') : tag === 'textarea' ? 'textarea' : '', autocomplete: get('autocomplete'),
        names: [get('aria-label'), get('placeholder'), get('name'), this.id, get('title'), ...[...(this.labels || [])].map(l => l.textContent)].filter(Boolean).map(n => n.trim().slice(0, 300)).slice(0, 12) };
    });
    return { objectId, facts: { ...facts, names: [...facts.names, String(called || '').slice(0, 300)].filter(Boolean) }, box: await boxOf(node.backendNodeId), name: plain(called) };
  };
  const type = async (step, n) => {
    if (step.target) await click(await reach(step.target));
    const into = await field();
    await flush(); await sending;
    const said = await live(send({ field: into ? into.facts : null, step: n }));
    if (said.problem) throw new Error(said.problem);
    const target = { name: into.name, role: 'textbox', ...(into.box ? { box: into.box } : {}) };
    const pace = [.04, .06, .05, .05];
    for (const [i, letter] of [...step.text].entries()) {
      if (!(await on(into.objectId, `function () { let n = document.activeElement; while (n?.shadowRoot?.activeElement) n = n.shadowRoot.activeElement; return n === this; }`))) throw new Error('the page moved the cursor to another field, so the typing stopped');
      events.push({ t: now(), kind: 'key', target });
      if (letter === '\n') await press('Enter'); else await cdp('Input.insertText', { text: letter });
      await hold(pace[i % 4]);
    }
    await hold(.3);
  };
  // A drawn shot: every picture from the page's first moment on, within its limits.
  const draw = async () => {
    const began = Date.now();
    for (let n = 0; n < job.frames; n++) {
      if (Date.now() - began > DRAWN_MINUTES * 60000) throw new Error(`drawing the shot took longer than ${DRAWN_MINUTES} minutes; make it shorter or simpler`);
      await frame(null, n ? 1000 / job.fps : 0);
    }
  };
  const DO = {
    open: async (_step, n) => { if (n) { await load(job.steps.slice(n + 1)); events.push({ t: now(), kind: 'page' }); } await hold(.5); },
    move: async step => { await reach(step.target); await hold(.15); },
    click: async step => { await click(await reach(step.target)); },
    type,
    scroll: async step => { const part = step.target ? await reach(step.target) : null; await scroll(part, step.by ?? 1); await hold(.15); },
    key: async step => { events.push({ t: now(), kind: 'key' }); await press(step.key); await hold(.3); },
    wait: async step => { await hold(step.seconds); },
    mark: async step => { const part = step.target ? await find(step.target) : null; marks.push({ name: step.name, t: now(), ...(part ? { box: part.box } : {}) }); },
  };
  try {
    if (page.session !== own) throw new Error('the recording window is not in its own partition');
    win.setContentSize(view.width, view.height); page.setAudioMuted(true); page.setFrameRate(60);
    if (gives) {
      page.setWindowOpenHandler(() => ({ action: 'deny' })); page.setWebRTCIPHandlingPolicy(makesGuard.WEBRTC_POLICY);
      for (const go of ['will-navigate', 'will-frame-navigate', 'will-redirect']) page.on(go, (event, url) => { if (isDrawn || !gives(event.url || url)) event.preventDefault(); });
      // What a drawn page complains of, for the model that wrote it.
      if (isDrawn) page.on('console-message', event => { if (event.level === 'error' && said.length < 5) said.push(`${plain(event.message)}${event.lineNumber > 0 ? ` (line ${event.lineNumber})` : ''}`); });
    }
    await within(win.loadURL('about:blank'), 15, 'the recording window did not open');      // without a page the debugger never answers
    for (let i = 0; i < 3; i++) {
      const [w, h] = await within(page.executeJavaScript('[innerWidth, innerHeight]', false), 10, stuck), now = win.getContentSize();
      if (w === view.width && h === view.height) break;
      win.setContentSize(now[0] + view.width - w, now[1] + view.height - h);
      await live(new Promise(r => setTimeout(r, 60)));
    }
    if (source.kind === 'make') {
      const answers = appStorage();
      page.ipc.on('makes', (event, message) => { const answer = event.senderFrame === page.mainFrame && answers(message); if (answer) page.send('makes', answer); });
    }
    page.debugger.attach('1.3');
    page.debugger.on('message', (_event, method) => { if (method === 'Page.javascriptDialogOpening') page.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); });
    for (const part of ['Page', 'DOM', 'Accessibility', 'Runtime']) await cdp(part + '.enable');
    await cdp('Page.setInterceptFileChooserDialog', { enabled: true });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: screenClock.source(name, isDrawn) });
    if (isDrawn) {      // from before it opens to its last picture, whatever the page is busy with
      const before = graphics(app.getAppMetrics());
      watch = setInterval(() => {
        if (memoryOf(app.getAppMetrics(), page.getOSProcessId(), before) <= DRAWN_MEMORY) return;
        clearInterval(watch); giveUp(new Error('the shot takes too much memory; draw fewer or smaller things'));
        page.forcefullyCrashRenderer();
      }, 200);
    }
    await load(job.steps);
    if (isDrawn) {
      await draw(); await flush(); await sending;
      return { type: 'application/json', body: JSON.stringify({ frames: count, events: [], marks: [], hidden: 0, said }) };
    }
    await point('mouseMoved');
    for (const [n, step] of job.steps.entries()) {
      doing = n;
      try { await DO[step.do](step, n); } catch (error) { throw new Error(`step ${n + 1}: ${error.message}`); }
    }
    await hold(.4);
    hidden = await page.executeJavaScript(`document.querySelectorAll('input[type=password], [autocomplete*="one-time-code"], [autocomplete*="cc-"]').length`, false).catch(() => 0);
    await flush(); await sending;
    return { type: 'application/json', body: JSON.stringify({ frames: count, events, marks, hidden: Number(hidden) || 0 }) };
  } finally {
    clearInterval(watch);
    if (!win.isDestroyed()) { try { page.forcefullyCrashRenderer(); } catch { /* already gone */ } win.destroy(); }
    if (gives) await own.clearStorageData().catch(() => {});
  }
}

module.exports = { record, checked, windowOptions, appStorage, firstPart, heldFrames, demoFolder, demoFile, pathOf, MAKE_PATH, DEMO_ORIGIN, DEMO_PARTITION, DRAWN_PARTITION, DRAWN_ADDRESS, DRAWN_POLICY, drawnFile, staticFolder, memoryOf };
