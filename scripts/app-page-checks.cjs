// A connected app's own page in a real window: the frame is Kairos's to hold, its presses go through the gate, and it
// reaches nothing it did not declare. Made-up app and chat (scripts/app_page_try.py); hidden window.
// Run: node scripts/run-electron-test.cjs app-page-checks
const { app, BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { freePortsSync } = require('./run-isolation.cjs');

const root = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-app-page-'));
app.setPath('userData', profile);
const [port, other] = freePortsSync(2);
const wait = ms => new Promise(done => setTimeout(done, ms));
async function until(ask, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    let got; try { got = await ask(); } catch { got = null; }
    if (got) return got;
    if (Date.now() > end) throw new Error(`waited for ${what}; ${await state().catch(String)}`);
    await wait(60);
  }
}

let server, reached = [], state = async () => '';
// What a page that breaks out would reach: another port of this computer.
const outside = http.createServer((request, response) => { reached.push(request.url); if (request.url === '/slow') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.write('<script>parent.postMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_app_status"}},"*")</script><img src=never>'); } else if (request.url !== '/never') response.end('x'); });

async function main() {
  await new Promise(done => outside.listen(other, '127.0.0.1', done));
  const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  server = spawn(python, ['-B', '-X', 'utf8', path.join(root, 'scripts', 'app_page_try.py'), String(port)], { cwd: root, windowsHide: true, stdio: 'ignore' });
  await until(async () => (await fetch(`http://127.0.0.1:${port}/try`)).ok, 'the made-up server', 60000);
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 900, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  await win.webContents.session.cookies.set({ url: `http://127.0.0.1:${port}`, name: 'kairos_try', value: 'secret-cookie' });
  await win.loadURL(`http://127.0.0.1:${port}/`);
  const page = code => win.webContents.executeJavaScript(code);
  const frame = () => win.webContents.mainFrame.frames[0].frames[0];      // the app's page, in Kairos's small one
  const inside = code => frame().executeJavaScript(code);
  const said = () => inside(`document.getElementById('said').textContent`);
  state = async () => `the page says "${await said()}", Kairos asks "${await page(`document.getElementById('ask').hidden ? '' : document.getElementById('ask').textContent`)}"`;
  // A script's own click is no press of the person's. A real one is made with the browser's own input: Enter on the button, since a
  // hidden window does not pass a mouse press on into a frame of another process.
  const clickedByScript = id => frame().executeJavaScript(`document.getElementById(${JSON.stringify(id)}).click()`, true);
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  const key = (type, name, code, text) => win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text, unmodifiedText: text } : {}) });
  const press = async id => {
    await page(`tried.frame.focus(); tried.page().focus(); 1`);
    await inside(`document.getElementById(${JSON.stringify(id)}).focus(); 1`);
    await key('keyDown', 'Enter', 13, '\r'); await key('keyUp', 'Enter', 13);
  };
  const choose = async id => { await until(() => page(`!document.getElementById('ask').hidden && !!document.getElementById('choice-${id}')`), `the question with ${id}`); const words = await page(`document.getElementById('ask').textContent`); await page(`document.getElementById('choice-${id}').click()`); return words; };

  // The result reached the page, and the frame took the height it asked for.
  await until(async () => (await said()) === 'Result: {"shots":2,"secret":"[hidden]"}', 'the result in the page');
  assert.equal(await page(`tried.frame.style.height`), '180px');
  assert.equal(await page(`tried.page().getAttribute('sandbox')`), 'allow-scripts allow-forms');

  // A read answers at once; saving asks in Kairos, and a no is a no.
  await press('read');
  await until(async () => (await said()) === 'Status: get_app_status done', 'the read');
  // Nobody pressed: neither a script's click nor a whole burst of calls brings up a card, and no page can say that it was pressed.
  const quiet = async (what, ends) => { await until(ends, what); await wait(300); assert.equal(await page(`document.getElementById('ask').hidden`), true, what); };
  await wait(5200);        // the press on Read is over
  await clickedByScript('save');
  await quiet('a script that clicks', async () => (await said()).startsWith('Refused: ') && /press/.test(await said()));
  await inside(`window.ends = []; for (let n = 0; n < 12; n++) { parent.postMessage({ kairos: 'press', key: 'x'.repeat(40) }, '*');
    document.getElementById('save').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    ask('tools/call', { name: 'app_save', arguments: { n } }).then(() => ends.push('ran'), error => ends.push(error.message)); } 1`);
  await quiet('a burst', async () => (await inside('ends.length')) === 12);
  assert.ok((await inside('ends')).every(end => /press|Too many/.test(end)));
  await clickedByScript('more');
  await quiet('a link nobody pressed', async () => (await said()) === 'Refused: Link opening denied by user');
  await press('save');
  const words = await choose('reject');
  assert.match(words, /Made up's page in this chat asks for this/);
  assert.match(words, /price unknown/);
  await until(async () => /refused by the owner/.test(await said()), 'the refusal');     // this one, not the link's before it: until it is told, a second press is refused
  await press('save');
  await choose('once');
  await until(async () => (await said()) === 'Saved: app_save done', 'the saving');
  await press('more');
  assert.match(await choose('no'), /Open https:\/\/made-up\.example\/more\?/);
  await until(async () => (await said()).startsWith('Refused: '), 'the link that was not opened');

  // Nothing of Kairos's is in its reach.
  const tries = await inside(`(async () => {
    const reads = async run => { try { return await run(); } catch (error) { return 'no: ' + error.name; } };
    return {
      origin: self.origin, cookie: await reads(() => document.cookie), storage: await reads(() => localStorage.length), parent: await reads(() => parent.document.title),
      kairos: await reads(async () => (await fetch('http://127.0.0.1:${port}/try')).status), outside: await reads(async () => (await fetch('http://127.0.0.1:${other}/fetched', { mode: 'no-cors' })).type),
      image: await new Promise(done => { const i = new Image(); i.onload = () => done('loaded'); i.onerror = () => done('no'); i.src = 'http://127.0.0.1:${other}/image'; }),
      rtc: typeof RTCPeerConnection, popup: await reads(() => String(open('http://127.0.0.1:${other}/popup'))),
      top: await reads(() => { top.location = 'http://127.0.0.1:${other}/top'; return 'set'; }),
    };
  })()`);
  // What a browser fetches ahead by itself: no policy of the page speaks of some of these.
  await inside(`for (const rel of ['prerender', 'prefetch', 'preload', 'modulepreload', 'preconnect', 'dns-prefetch', 'next', 'icon', 'stylesheet', 'manifest']) {
      const link = document.createElement('link'); link.rel = rel; if (rel === 'preload') link.as = 'image'; link.href = 'http://127.0.0.1:${other}/ahead-' + rel; document.head.append(link); }
    for (const kind of ['prefetch', 'prerender']) { const rules = document.createElement('script'); rules.type = 'speculationrules';
      rules.textContent = JSON.stringify({ [kind]: [{ source: 'list', urls: ['http://127.0.0.1:${other}/rules-' + kind] }] }); document.head.append(rules); } 1`);
  await wait(3000);
  assert.equal(tries.origin, 'null');
  for (const key of ['cookie', 'storage', 'parent', 'kairos', 'outside']) assert.match(String(tries[key]), /^no: /, `${key}: ${tries[key]}`);
  assert.deepEqual([tries.image, tries.rtc, tries.popup], ['no', 'undefined', 'null']);
  assert.equal(new URL(win.webContents.getURL()).port, String(port));
  assert.deepEqual(reached, []);

  // Escape reaches Kairos while the page has the keys, unless the page used it.
  await page(`tried.frame.focus(); tried.page().focus(); document.getElementById('log').textContent = ''; 1`);
  await inside(`window.uses = event => event.preventDefault(); addEventListener('keydown', uses); 1`);
  await key('keyDown', 'Escape', 27); await key('keyUp', 'Escape', 27); await wait(300);
  assert.equal(await page(`document.getElementById('log').textContent`), '');
  await inside(`removeEventListener('keydown', uses); 1`);
  await key('keyDown', 'Escape', 27); await key('keyUp', 'Escape', 27);
  await until(() => page(`document.getElementById('log').textContent === 'Escape'`), 'Escape');

  // Whether the page still runs is answered by Kairos's own script in it; the app neither hears the question nor can give the answer.
  await page(`document.getElementById('log').textContent = ''; 1`);
  await inside(`window.heard = 0; addEventListener('message', event => { if (event.data && event.data.kairos) window.heard++; }, true); parent.postMessage({ kairos: 'pulse', key: 'x'.repeat(40) }, '*'); 1`);
  await wait(300);
  assert.equal(await page(`document.getElementById('log').textContent`), '');
  assert.equal(await page('window.tried.host.pulse()'), true);
  await until(() => page(`document.getElementById('log').textContent === 'It runs'`), 'the page to say that it runs');
  assert.equal(await inside('window.heard'), 0);

  // A frame that Kairos moved to another place in its page begins anew there: taken down, and told apart from a page that left.
  assert.equal(await page(`(async () => { const { mountAppFrame } = await import('/static/js/appFrame.js');
    const { session, record } = await (await fetch('/try')).json(), opening = await (await fetch('/api/app-results/' + session + '/' + record.id + '/view')).json();
    return await new Promise(done => { const one = mountAppFrame(document.getElementById('page'), opening, { onReady: () => document.body.append(one.frame), onGone: () => done('gone'), onMoved: () => done('moved ' + document.querySelectorAll('iframe').length) }); }); })()`), 'moved 1');

  // Two pages run at a time: of three that open one after another the first makes room, says goodbye, and says that it did.
  assert.deepEqual(await page(`(async () => { const { mountAppFrame } = await import('/static/js/appFrame.js');
    const { session, record } = await (await fetch('/try')).json(), opening = await (await fetch('/api/app-results/' + session + '/' + record.id + '/view')).json();
    const parked = [], open = name => new Promise(done => { const one = mountAppFrame(document.getElementById('page'), opening, { onReady: () => done(one), onParked: () => parked.push(name), onGone: () => parked.push('gone ' + name) }); });
    window.tried.destroy(); await new Promise(done => setTimeout(done, 700));
    const pages = [await open('first'), await open('second'), await open('third')];
    await new Promise(done => setTimeout(done, 700));
    const stand = document.querySelectorAll('iframe').length;
    for (const one of pages) await one.destroy('closed');
    return [parked, stand, document.querySelectorAll('iframe').length]; })()`), [['first'], 2, 0]);

  // In a browser that follows a page's prerender link no page is loaded at all: the screen is told to show its picture.
  assert.deepEqual(await page(`(async () => { const { mountAppFrame } = await import('/static/js/appFrame.js'), agent = navigator.userAgent;
    const { session, record } = await (await fetch('/try')).json(), opening = await (await fetch('/api/app-results/' + session + '/' + record.id + '/view')).json();
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => agent.replace(/Electron\\/\\S+/, '') });
    const asked = () => performance.getEntriesByType('resource').filter(one => one.name.includes('/frame')).length, before = asked();
    const said = await new Promise(done => mountAppFrame(document.getElementById('page'), opening, { onReady: () => done('runs'), onParked: () => done('parked'), onGone: () => done('gone') }));
    delete navigator.userAgent;
    return [said, document.querySelectorAll('iframe').length, asked() - before, navigator.userAgent === agent]; })()`), ['parked', 0, 0, true]);

  // A page that takes itself elsewhere, or that puts something else in its own place, is taken down and says so: another service of
  // this computer, a site, an address that never finishes loading, its own address again, one made up on the spot. Nothing is
  // asked of any of those addresses, and nothing that stands there then reaches the app.
  const calls = () => page(`performance.getEntriesByType('resource').filter(one => one.name.endsWith('/call')).length`);
  const leaves = { local: `location.href = 'http://127.0.0.1:${other}/left'`, slow: `location.href = 'http://127.0.0.1:${other}/slow'`, site: `location.href = 'https://made-up.invalid/x'`,
    kairos: `location.href = 'http://127.0.0.1:${port}/try'`, blank: `location.href = 'about:blank'`, again: 'location.reload()', data: `location.href = 'data:text/html,x'`,
    blob: `location.href = URL.createObjectURL(new Blob(['<script>parent.postMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_app_status"}},"*")</' + 'script>'], { type: 'text/html' }))`,
    form: `(() => { const form = document.createElement('form'); form.action = 'http://127.0.0.1:${other}/form'; document.body.append(form); form.submit(); })()`,
    meta: `document.head.insertAdjacentHTML('beforeend', '<meta http-equiv="refresh" content="0;url=http://127.0.0.1:${other}/meta">')`,
    written: `document.open(); document.write('<script>parent.postMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_app_status"}},"*")</' + 'script>'); document.close()` };
  for (const [what, leave] of Object.entries(leaves)) {
    await win.loadURL(`http://127.0.0.1:${port}/`);
    await until(async () => (await said()) === 'Result: {"shots":2,"secret":"[hidden]"}', `the page, before it leaves: ${what}`);
    const before = await calls(), at = Date.now();
    await inside(`setTimeout(() => { ${leave}; }, 0); 1`);
    await until(() => page(`!document.querySelector('iframe') && document.getElementById('log').textContent.startsWith('The page went')`), `the frame taken down: ${what}`, 15000);
    console.log(`left (${what}): taken down after ${Date.now() - at} ms`);
    assert.equal(await calls(), before, what);
    assert.deepEqual(reached, [], what);
  }

  // Thirty openings and closings of a chat with six pages: with a page go its frame, its timers and its listener, and the memory
  // comes back. The start is the same window with no page in it, after one was shown and taken down.
  const devtools = (method, params) => win.webContents.debugger.sendCommand(method, params);
  await devtools('Performance.enable');
  const look = async rest => {
    await wait(rest); await devtools('HeapProfiler.collectGarbage'); await wait(500);
    const found = Object.fromEntries((await devtools('Performance.getMetrics')).metrics.map(one => [one.name, one.value]));
    const kinds = {};
    for (const one of app.getAppMetrics()) { const kind = kinds[one.type] ||= { count: 0, mb: 0 }; kind.count++; kind.mb += (one.memory.privateBytes ?? one.memory.workingSetSize) / 1024; }
    return { mb: Object.values(kinds).reduce((sum, one) => sum + one.mb, 0), kinds, heap: found.JSHeapUsedSize / 1048576, nodes: found.Nodes, listeners: found.JSEventListeners, documents: found.Documents };
  };
  const told = one => `${one.mb.toFixed(0)} MB (${Object.entries(one.kinds).map(([kind, { count, mb }]) => `${count} ${kind} ${mb.toFixed(0)}`).join(', ')}; page heap ${one.heap.toFixed(1)}, ${one.nodes} nodes, ${one.listeners} listeners, ${one.documents} documents)`;
  const open = rounds => page(`(async () => { const { mountAppFrame } = await import('/static/js/appFrame.js');
    const opening = await (await fetch('/api/app-results/' + (await (await fetch('/try')).json()).session + '/' + (await (await fetch('/try')).json()).record.id + '/view')).json();
    for (let n = 0; n < ${rounds}; n++) {
      const mounted = [];
      for (let n = 0; n < 6; n++) { let ready; const said = new Promise(done => { ready = done; }); mounted.push({ page: mountAppFrame(document.getElementById('page'), opening, { onReady: ready }) }); await said; }
      await Promise.all(mounted.map(one => one.page.destroy('closed')));
    }
    return document.querySelectorAll('iframe').length; })()`);
  const rest = Number(process.env.APP_PAGE_REST || 20), start = await look(Math.min(rest, 30) * 1000);
  console.log(`app pages, private memory of the window tree. Start: ${told(start)}`);
  // Twice over: what the first thirty leave behind is Chromium's own warming up, or something held. Held grows with the second thirty.
  const ends = [], marks = [];
  for (let cycle = 0; cycle < 2; cycle++) {
    for (let round = 1; round <= 3; round++) { assert.equal(await open(10), 0); marks.push(await look(3000)); console.log(`after ${cycle * 30 + round * 10} openings of six pages: ${told(marks.at(-1))}`); }
    assert.equal(win.webContents.mainFrame.frames.length, 0);
    ends.push(await look(rest * 1000));
    console.log(`after ${rest} s at rest: ${told(ends.at(-1))}, ${((ends.at(-1).mb / start.mb - 1) * 100).toFixed(1)}% over the start`);
  }
  // Nothing of a closed page is held: the counts are the ones of the first ten openings, to the last node and listener.
  for (const end of ends) {
    for (const what of ['nodes', 'listeners', 'documents']) assert.ok(end[what] <= marks[0][what], `${what}: ${marks[0][what]} to ${end[what]}`);
    assert.ok(end.heap < marks[0].heap + 0.5, `page heap: ${marks[0].heap} to ${end.heap} MB`);
  }
  assert.ok(ends[1].mb < ends[0].mb * 1.05, `the memory climbs: ${ends[0].mb} to ${ends[1].mb} MB`);
  console.log('app-page-checks: ok');
}

function stop(code) {
  outside.close();
  if (server && server.exitCode === null) { try { if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(server.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }); else server.kill(); } catch { /* it has ended */ } }
  app.exit(code);
}
const limit = setTimeout(() => { console.error('app-page-checks: took too long'); stop(1); }, 240000 + 2000 * Number(process.env.APP_PAGE_REST || 20));
main().then(() => { clearTimeout(limit); stop(0); }, error => { console.error(error); stop(1); });
