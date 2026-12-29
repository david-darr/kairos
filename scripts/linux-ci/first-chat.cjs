// A built Kairos on Linux, from its start to the answer in a first chat, with a made-up model server. Then it is closed and
// opened again, and the chat must still be there. The last line names its data folder, for a check after uninstalling.
//   node scripts/linux-ci/first-chat.cjs <the AppImage or /opt/Kairos/kairos-desktop> <folder for the pictures>
// Needs a screen (Xvfb will do) and a person who is not root. HOME is a new folder, so nobody's Kairos is touched.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const [program, out] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const ANSWER = 'Hello from the made-up model on Linux.';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function until(probe, ms, what) {
  for (const end = Date.now() + ms; ;) {
    try { const value = await probe(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(250);
  }
}

// Speaks the common chat format. Remembers what it was asked.
const asked = [];
const model = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    if (req.url.endsWith('/models')) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ object: 'list', data: [{ id: 'made-up', object: 'model' }] })); return; }
    if (!req.url.endsWith('/chat/completions')) { res.statusCode = 404; res.end('{}'); return; }
    const wanted = JSON.parse(body); asked.push(wanted);
    const base = { id: 'x', created: 0, model: 'made-up' };
    if (!wanted.stream) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: ANSWER }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 8, total_tokens: 13 } })); return; }
    res.setHeader('Content-Type', 'text/event-stream');
    const say = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    say({ role: 'assistant', content: '' });
    for (const word of ANSWER.match(/\S+\s*/g)) say({ content: word });
    say({}, 'stop'); res.end('data: [DONE]\n\n');
  });
});

// What is really on the screen, the window's own buttons with it (xwd from x11-apps, when it is there).
function screenPicture(name) {
  const { stdout, status } = spawnSync('xwd', ['-root', '-silent'], { maxBuffer: 1 << 28 });
  if (status !== 0) return;
  const at = i => stdout.readUInt32BE(i * 4), width = at(4), height = at(5), row = at(12), start = at(0) + at(19) * 12;
  if (at(11) !== 32) return;
  const raw = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = start + y * row + x * 4, to = y * (width * 3 + 1) + 1 + x * 3;
    raw[to] = stdout[from + 2]; raw[to + 1] = stdout[from + 1]; raw[to + 2] = stdout[from];
  }
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([n, b, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  fs.writeFileSync(path.join(out, name), Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

class Page {
  static async open(url) {
    const page = new Page(); page.ws = new WebSocket(url); page.id = 0; page.waiting = new Map();
    page.ws.onmessage = ({ data }) => { const m = JSON.parse(data); page.waiting.get(m.id)?.(m); page.waiting.delete(m.id); };
    await new Promise((resolve, reject) => { page.ws.onopen = resolve; page.ws.onerror = reject; });
    return page;
  }
  send(method, params = {}) { const id = ++this.id; return new Promise(r => { this.waiting.set(id, r); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async js(expression) {
    const { result } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result?.result?.value;
  }
  async picture(name) { fs.writeFileSync(path.join(out, name), Buffer.from((await this.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); }
}

(async () => {
  assert.ok(program && out, 'usage: first-chat.cjs <program> <folder for the pictures>');
  assert.notEqual(process.getuid(), 0, 'not as root: the sandbox is part of what is tested');
  fs.mkdirSync(out, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-home-'));
  const env = { ...process.env, HOME: home, KAIROS_DEFAULT_PUSH_RELAY: 'off' };
  for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'JARVIS_DATA_DIR', 'JARVIS_INSTANCE', 'PYTHONPATH']) delete env[key];
  const debug = await freePort();
  let started, app, code, log = '', page;
  const start = () => {
    started = Date.now(); code = undefined;
    const mine = app = spawn(program, [`--remote-debugging-port=${debug}`], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    for (const s of [app.stdout, app.stderr]) s.on('data', d => { log += d; });
    app.on('exit', (c, signal) => { if (app === mine) code = c ?? signal; });
  };
  const mainWindow = () => until(async () => {
    if (code !== undefined) throw new Error('it ended');
    return (await fetch(`http://127.0.0.1:${debug}/json`).then(r => r.json())).find(t => t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url) && !/notch|overlay/.test(t.url));
  }, 180000, 'the main window');
  const end = async () => {
    const quit = spawnSync(program, ['--quit'], { env, encoding: 'utf8', timeout: 60000 });
    await until(() => code !== undefined, 30000, 'Kairos to end after --quit');
    assert.equal(code, 0, `ends cleanly (${code}; second start: ${quit.status})`);
    await sleep(1500);
    // Z: ended, only not yet collected (a container without an init has many).
    const left = spawnSync('ps', ['-u', String(process.getuid()), '-o', 'stat=,args='], { encoding: 'utf8' }).stdout.split('\n')
      .filter(l => /uvicorn|kairos-desktop|\.AppImage/i.test(l) && !/^Z|first-chat/.test(l));
    assert.deepEqual(left, [], 'nothing of it keeps running');
  };
  start();
  try {
    // A computer without any Kairos is asked first: set one up here, or sign in to another one.
    const choice = await until(async () => {
      if (code !== undefined) throw new Error('it ended');
      return (await fetch(`http://127.0.0.1:${debug}/json`).then(r => r.json())).find(t => t.type === 'page' && t.url.endsWith('/shell-accounts.html'));
    }, 60000, 'the first question');
    const question = await Page.open(choice.webSocketDebuggerUrl);
    await until(() => question.js("[...document.querySelectorAll('button')].some(b => /set up kairos/i.test(b.textContent))"), 20000, 'its buttons');
    console.log(`first window after ${Date.now() - started} ms`);
    await sleep(800); await question.picture('0-first-question.png');
    await question.js("[...document.querySelectorAll('button')].find(b => /set up kairos/i.test(b.textContent)).click()");
    question.ws.close();
    const target = await mainWindow();
    page = await Page.open(target.webSocketDebuggerUrl);
    await until(() => page.js("!!document.querySelector('.onboarding-card')?.getClientRects().length || !!document.querySelector('#sidebar .nav-item[data-tab=home]')"), 90000, 'the first page');
    console.log(`first page after ${Date.now() - started} ms`);
    await sleep(1500); await page.picture('1-first-page.png');

    const { port } = await new Promise(resolve => model.listen(0, '127.0.0.1', () => resolve(model.address())));
    const call = (url, body) => page.js(`fetch(${JSON.stringify(url)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body ?? {}))} }).then(async r => { if (!r.ok) throw new Error(r.status + ' ' + await r.text()); return r.json(); })`);
    await call('/api/models', { name: 'Made-up model', base_url: `http://127.0.0.1:${port}/v1`, model: 'made-up', kind: 'local' });
    await call('/api/settings/onboarding-complete');
    await page.send('Page.reload');
    await sleep(1500);
    await until(() => page.js("!!document.querySelector('#chat-input')?.getClientRects().length && !document.querySelector('.onboarding-card')?.getClientRects().length"), 90000, 'the message box');
    await sleep(1500); await page.picture('2-home.png');

    // As a person does it: choose the model, click into the box, type, Enter.
    const press = (what, words) => until(() => page.js(`(() => { const b = [...document.querySelectorAll('button, [role=menuitem], [role=menuitemradio], [role=option]')]
      .find(x => x.getClientRects().length && ${words}.test(x.textContent)); b?.click(); return !!b; })()`), 20000, what);
    await press('the model button', '/^\\s*choose model/i');
    await sleep(700); await page.picture('2-models.png');
    await press('the made-up model in the menu', '/made-up/i');
    await sleep(700);
    await page.js("document.querySelector('#chat-input').focus()");
    await page.send('Input.insertText', { text: 'Hello Kairos, are you there?' });
    for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await until(() => page.js(`[...document.querySelectorAll('#chat-messages .msg')].some(m => m.textContent.includes(${JSON.stringify(ANSWER)}))`), 90000, 'the answer in the chat');
    assert.ok(asked.some(a => JSON.stringify(a.messages).includes('are you there?')), 'the model was asked the question');
    await sleep(1000); await page.picture('3-first-chat.png'); screenPicture('4-screen.png');
    console.log('the first chat was answered');

    const data = path.join(home, '.config');
    console.log('data in', fs.readdirSync(data).map(n => '~/.config/' + n).join(', '));
    const chat = await page.js("document.querySelector('#chat-messages').dataset.sessionId");
    await end();
    page.ws.close(); page = null; start();
    page = await Page.open((await mainWindow()).webSocketDebuggerUrl);
    const row = `document.querySelector('#sidebar [data-session-id="${chat}"], #sidebar a[href*="${chat}"]')`;
    const shown = `[...document.querySelectorAll('#chat-messages .msg')].some(m => m.textContent.includes(${JSON.stringify(ANSWER)}))`;
    await until(() => page.js(`!!${row}`), 90000, 'the chat in the sidebar after opening again');
    console.log(`opened again after ${Date.now() - started} ms`);
    if (!await page.js(shown)) await page.js(`(n => (n.matches('a, button') ? n : n.querySelector('a, button') || n).click())(${row})`);
    await until(() => page.js(shown), 30000, 'the answer after opening again');
    await sleep(1000); await page.picture('5-opened-again.png');
    await end();
    console.log('PASS: started, answered a first chat, opened again with the chat, and ended without leaving anything running');
    console.log(`kept in ${home}`);
  } catch (error) {
    if (page) await Promise.race([page.picture('failed.png').catch(() => {}), sleep(5000)]);
    console.error(`FAILED: ${error.message}\n--- the program said ---\n${log.slice(-6000)}`);
    for (const f of ['desktop.log', 'backend.log']) for (const dir of ['Kairos', 'JARVIS', 'kairos-desktop']) try { console.error(`--- ${dir}/${f}\n` + fs.readFileSync(path.join(home, '.config', dir, 'data/logs', f), 'utf8').slice(-3000)); } catch { /* not there */ }
    process.exitCode = 1;
  } finally {
    model.close(); model.closeAllConnections();
    if (code === undefined) try { process.kill(-app.pid, 'SIGKILL'); } catch { /* gone */ }
    process.exit();
  }
})();
