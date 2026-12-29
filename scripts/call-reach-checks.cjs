// What a call with Kip does in the window the person is using: the page really opens, the look really changes, and nothing says so
// before. And in a chat's call: a quick step, a slow one and handed-on work, each heard once, written once and shown as work once.
// The real app and server with a made-up talking model (scripts/call_reach_try.py); hidden window, no sound.
// Run: node scripts/run-electron-test.cjs call-reach-checks
const { app, BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { freePortsSync } = require('./run-isolation.cjs');

const root = path.resolve(__dirname, '..');
app.commandLine.appendSwitch('use-fake-device-for-media-stream'); app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-call-reach-window-'));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-call-reach-'));
app.setPath('userData', profile);
const [port] = freePortsSync(1);
const base = `http://127.0.0.1:${port}`;
const wait = ms => new Promise(done => setTimeout(done, ms));
async function until(ask, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    let got; try { got = await ask(); } catch { got = null; }
    if (got) return got;
    if (Date.now() > end) throw new Error(`waited for ${what}; the window has ${await look().catch(String)}`);
    await wait(60);
  }
}

let server, look = async () => '';
async function main() {
  const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const log = fs.openSync(path.join(os.tmpdir(), 'kairos-call-reach-server.log'), 'w');
  server = spawn(python, ['-B', '-X', 'utf8', path.join(root, 'scripts', 'call_reach_try.py'), String(port), data], { cwd: root, windowsHide: true, stdio: ['pipe', log, log] });
  const ids = await until(async () => { const res = await fetch(`${base}/api/made-up/call`); return res.ok && res.json(); }, 'the server', 90000);
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1280, height: 860, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const page = code => win.webContents.executeJavaScript(code);
  look = () => page(`(() => {
    const seen = [...document.querySelectorAll('[class*=agent-call], [class*=kcl]')].filter(n => n.offsetWidth && !n.children.length && n.textContent.trim()).map(n => n.textContent.trim());
    const dialog = document.querySelector('dialog.agent-call-dialog, dialog[class*=agent-call]');
    const asked = performance.getEntriesByType('resource').filter(r => /agent-calls|speech|voice|endpoints|models/.test(r.name) && r.name.includes('/api/')).slice(-16).map(r => new URL(r.name).pathname + ' ' + r.responseStatus);
    const chat = [...document.querySelectorAll('.chat-composer button, [class*=chat-call], [class*=setup]')].filter(n => n.offsetWidth && !n.children.length).map(n => n.placeholder || n.textContent.trim() || n.getAttribute('aria-label')).filter(Boolean);
    return JSON.stringify({ at: location.pathname, call: seen, chat, state: { ...dialog?.dataset, open: dialog?.open }, said: [...document.querySelectorAll('[class*=agent-call] [role=status], [class*=agent-call] [role=alert], .agent-call-error, .agent-call-blocker, [class*=call-need], [class*=call-card]')].map(n => n.textContent).filter(Boolean), asked });
  })()`);
  const where = () => new URL(win.webContents.getURL()).pathname;
  await win.loadURL(`${base}/kip`);
  await until(() => page(`document.body.innerText.length > 40 && !!document.querySelector('nav, aside')`), 'the page');
  const up = async () => { await until(() => page(`performance.getEntriesByType('resource').some(r => r.name.includes('/appReach.js') && r.responseEnd > 0)`), 'the app to be up'); await wait(1500); };
  await up();
  // How bright the page is, from its own colours: what a person sees, not what is saved.
  const bright = () => page(`(() => { const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/[\\d.]+/g).map(Number); return (r + g + b) / 3; })()`);
  const say = async (call, text, id) => {
    const res = await fetch(`${base}/api/${call.route}/${call.id}/turn`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, request_id: id, typed: true }) });
    const events = (await res.text()).trim().split('\n').map(line => JSON.parse(line));
    return events.filter(e => e.type === 'text').map(e => e.delta).join('') || JSON.stringify(events);
  };
  const route = fs.readFileSync(path.join(root, 'routes', 'call_routes.py'), 'utf8').match(/APIRouter\(prefix=["']\/api\/([^"']+)/)[1];
  const started = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ids) });
  assert.equal(started.status, 200, await started.clone().text());
  const call = { ...(await started.json()), route };

  assert.match(await say(call, 'Switch the app to dark mode', 'a1'), /^Changed Background/);
  const dark = await bright();
  assert.match(await say(call, 'Now light mode', 'a2'), /^Changed Background/);
  const light = await bright();
  assert.ok(dark < 90 && light > 190, `the page itself: dark ${dark}, light ${light}`);

  assert.match(await say(call, 'Show me my calendar', 'a3'), /[Oo]pened/);
  await until(() => where() === '/calendar', `the calendar, at ${where()}`, 3000);
  await until(() => page(`/calendar/i.test(document.title + document.body.innerText)`), 'the calendar to show');

  // The window shows another page now and holds no call: it does nothing for this one, and nobody says that it did.
  const said = await say(call, 'Open the settings', 'a4');
  assert.match(said, /Not opened: /);
  assert.equal(where(), '/calendar');
  await fetch(`${base}/api/${route}/${call.id}/end`, { method: 'POST' });

  // A call that this window holds acts here whatever page is shown.
  await win.loadURL(`${base}/kip`);
  await page('performance.setResourceTimingBufferSize(3000); 1');      // the call's own requests come after the first 250
  await up();
  await win.webContents.executeJavaScript(`document.querySelector('.bots-hero-call').click(); 1`, true);      // as a press: sound starts only after one
  // The first call offers better voices to download. Nothing is downloaded here: the call starts with the voice that is there.
  const now = `[...document.querySelectorAll('button')].find(b => b.offsetWidth && b.textContent.trim() === 'Call without them')`;
  await until(() => page(`!!${now}`), 'the offer of voices');
  await page(`${now}.click(); 1`);
  await until(() => page(`import('/static/js/agentCall.js').then(m => m.ongoingCallSession())`), 'the window to hold the call');
  const own = { route, id: await page(`performance.getEntriesByType('resource').map(r => r.name.match(/agent-calls\\/([^/]+)\\/prepare/)?.[1]).filter(Boolean).pop()`) };
  const go = text => page(`[...document.querySelectorAll('nav a, aside a, nav button, aside button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click(); 1`);
  await go('Notes');
  await until(() => where() === '/notes', 'the notes');
  assert.match(await say(own, 'Dark mode please', 'b1'), /Changed Background/);
  const again = await bright();
  assert.ok(again < 90, `dark again: ${again}`);
  assert.equal(where(), '/notes', 'the page stays');
  assert.match(await say(own, 'Show me my calendar', 'b2'), /[Oo]pened/);
  await until(() => where() === '/calendar', 'the calendar');
  assert.equal(await page(`import('/static/js/agentCall.js').then(m => m.callInProgress())`), true, 'the call goes on');
  await inChat({ win, page, up });
  process.stdout.write(`PASS call-reach-checks (page brightness dark ${Math.round(dark)}, light ${Math.round(light)})\n`);
}

// A call in a chat, on the page's own engine: what is typed into it goes the way of spoken words. What the device voice says, the
// chat's cards and the call's line are written down as they change.
async function inChat({ win, page, up }) {
  await page(`import('/static/js/agentCall.js').then(m => { m.endOngoingCall(); return true; })`);
  const sid = (await (await fetch(`${base}/api/made-up/chat`, { method: 'POST' })).json()).id;
  await win.loadURL(`${base}/`); await up();
  await page(`(() => {
    // A silent microphone: the browser's made-up one beeps, and a call takes that for somebody talking on.
    const quiet = new AudioContext().createMediaStreamDestination(); navigator.mediaDevices.getUserMedia = async () => quiet.stream.clone();
    window.__heard = []; window.__shown = []; window.__line = [];
    window.SpeechSynthesisUtterance = class extends EventTarget { constructor(text) { super(); this.text = text; } };
    const queue = []; let now = null;
    const next = () => { now = queue.shift() || null; voice.speaking = !!now; voice.pending = queue.length > 0; if (!now) return;
      const mine = now; if (mine.text) window.__heard.push(mine.text); mine.dispatchEvent(new Event('start'));
      setTimeout(() => { if (now !== mine) return; now = null; voice.speaking = false; if (queue.length) next(); mine.dispatchEvent(new Event('end')); }, 250); };
    const voice = { pending: false, speaking: false, getVoices: () => [{ name: 'Made-up voice', lang: 'en-US', localService: true, default: true }], addEventListener() {}, removeEventListener() {}, pause() {}, resume() {},
      speak(utterance) { queue.push(utterance); voice.pending = true; if (!now) next(); }, cancel() { queue.length = 0; now = null; voice.speaking = voice.pending = false; } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: voice });
    const keep = (list, value) => { if (JSON.stringify(list.at(-1)) !== JSON.stringify(value)) list.push(value); };
    setInterval(() => {
      keep(window.__shown, [...document.querySelectorAll('#chat-messages > .msg')].map(n => (n.classList.contains('user') ? 'you: ' : 'kairos: ') + (n.querySelector('.msg-body') || n).innerText.replace(/\\s+/g, ' ').trim()));
      const line = document.querySelector('.chat-call-line'); if (line?.offsetWidth) keep(window.__line, line.placeholder);
    }, 30);
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: '${sid}' } })); return 1; })()`);
  await until(() => page(`document.querySelector('#chat-messages')?.dataset.sessionId === '${sid}' && document.querySelector('#chat-openmic')?.title === 'Voice chat'`), 'the chat');
  await wait(800);
  await win.webContents.executeJavaScript(`document.querySelector('#chat-openmic').click(); 1`, true);
  // The first call in a chat says what it keeps, and may offer better voices: both are answered, nothing is downloaded.
  await until(() => page(`(() => { [...document.querySelectorAll('button')].find(b => b.offsetWidth && ['Start call', 'Call without them'].includes(b.textContent.trim()))?.click();
    return document.querySelector('.chat-call-line')?.placeholder === 'Listening…'; })()`), 'the call in the chat to listen', 30000);
  const times = (all, words) => all.filter(text => text.includes(words)).length;
  // A new app reads its folders before the first turn with tools, here the whole source tree: up to half a minute on a busy computer.
  // One request typed into the call: { heard, most, last, line } once `done` shows and the call listens again.
  const ask = async (text, done) => {
    await page(`window.__heard.length = window.__shown.length = window.__line.length = 0; import('/static/js/chatCall.js').then(m => { m.liveChatCall().controls.send(${JSON.stringify(text)}); return 1; })`);
    await until(() => page(`(${JSON.stringify(done)}).every(w => window.__shown.at(-1)?.some(t => t.includes(w))) && document.querySelector('.chat-call-line').placeholder === 'Listening…'`), `"${text}" to be over`, 60000)
      .catch(async error => { throw new Error(`${error.message}\n${JSON.stringify(await page('({ heard: window.__heard, shown: window.__shown.at(-1), line: window.__line })'))}`); });
    await wait(1500);
    const got = await page(`({ heard: window.__heard, shown: window.__shown, line: window.__line })`);
    process.stdout.write(`${text}\n  heard ${JSON.stringify(got.heard)}\n  line  ${JSON.stringify(got.line)}\n  chat  ${JSON.stringify(got.shown.at(-1))}\n`);
    return got;
  };
  const once = (got, words, where = 'chat') => {
    if (where !== 'chat') return assert.equal(got.heard.join(' ').split(words).length - 1, 1, `"${words}" is heard once: ${JSON.stringify(got.heard)}`);
    assert.equal(times(got.shown.at(-1), words), 1, `"${words}" stands once: ${JSON.stringify(got.shown.at(-1))}`);
    const twice = got.shown.find(all => times(all, words) > 1);
    assert.ok(!twice, `"${words}" never stands twice, not for a moment: ${JSON.stringify(twice)}`);
  };
  const order = (got, ...words) => { const at = words.map(w => got.shown.at(-1).findIndex(t => t.includes(w))); assert.deepEqual(at, [...at].sort((a, b) => a - b), `in order: ${JSON.stringify(got.shown.at(-1))}`); };

  const quick = await ask('Dark mode in this chat', ['Changed Background']);
  once(quick, 'Dark mode in this chat'); once(quick, 'Changed Background'); once(quick, 'Changed Background', 'voice'); order(quick, 'Dark mode in this chat', 'Changed Background');
  // What was changed stands there with its Undo at once, and nowhere else: the voice says "the card in this chat".
  once(quick, 'SETTING Background');
  assert.ok(!quick.line.some(text => text.startsWith('Working')), `a quick step is no work: ${JSON.stringify(quick.line)}`);

  const slow = await ask('Are the captions on?', ['switched on']);
  for (const words of ["I'm looking at your settings.", 'The captions are switched on.']) { once(slow, words); once(slow, words, 'voice'); }
  assert.equal(times(slow.shown.at(-1), "I'm looking at your settings. The captions are switched on."), 1, 'one reply, one card');
  order(slow, 'Are the captions on?', 'switched on');

  const work = await ask('Please make the garden list', ['On it.', 'beans in the second']);
  once(work, 'On it.'); once(work, 'On it.', 'voice'); once(work, 'beans in the second'); once(work, 'beans in the second', 'voice');
  order(work, 'Please make the garden list', 'On it.', 'beans in the second');
  assert.deepEqual(work.shown.at(-1).filter(text => text.startsWith('you: ')).slice(-1), ['you: Please make the garden list'], 'what was handed on is not shown as the words of the person');
  const lines = work.line.filter(text => text.startsWith('Working'));
  assert.ok(lines.length && lines.every(text => text === 'Working · Make the garden list'), `the work is named once and stays: ${JSON.stringify(work.line)}`);

  // The saved chat holds the same lines, each once, and shows them so when it is opened again.
  const saved = (await (await fetch(`${base}/api/made-up/saved/${sid}`)).json()).filter(m => m.role === 'assistant' && !m.work_result).map(m => m.content);
  for (const words of ['Changed Background', 'switched on', 'On it.', 'beans in the second']) assert.equal(times(saved, words), 1, `saved once: ${words}: ${JSON.stringify(saved)}`);
  await page(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'notes' } })); 1`);
  await until(() => page(`!!document.querySelector('.chat-call-float') || !document.querySelector('#chat-messages')?.offsetWidth`), 'the notes');
  await wait(600);
  await page(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: '${sid}' } })); 1`);
  await until(() => page(`document.querySelectorAll('#chat-messages > .msg').length > 5`), 'the chat again');
  await wait(600);
  const again = await page(`window.__shown.at(-1)`);
  for (const words of ['Changed Background', 'switched on', 'On it.', 'beans in the second']) assert.equal(times(again, words), 1, `once after coming back: ${words}: ${JSON.stringify(again)}`);
  await page(`import('/static/js/agentCall.js').then(m => { m.endOngoingCall(); return true; })`);
}

// The server ends by itself when its input closes, and takes its folder with it.
async function end(code) {
  if (server && server.exitCode === null) {
    const gone = new Promise(done => server.once('exit', done));
    server.stdin.end();
    await Promise.race([gone, wait(12000)]);
    if (server.exitCode === null) { server.kill(); await Promise.race([gone, wait(3000)]); }
  }
  const drop = folder => { try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows still holds it */ } };
  drop(data);
  process.on('exit', () => drop(profile));
  app.exit(code);
}
main().then(() => end(0), error => { process.stdout.write(`FAIL ${error.stack}\n`); end(1); });
