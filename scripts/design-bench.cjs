// Design benchmark: the same prompts through the real backend, the real render worker and a real model turn.
//
//   node scripts/run-design-bench.cjs --label before --out <folder> [--model claude-sonnet-5-5] [--effort high]
//                                     [--prompts <file.json>] [--only website,poster] [--design-mode] [--reexport]
//
// It starts this checkout's backend on its own port with an empty data folder (data/design-bench/<label>), connects
// electron/designRender.js to it as the desktop app does, adds a Claude Code connection (the machine's own sign-in),
// sends each prompt as a new chat in Auto mode and, when the reply is in, saves the reply, the run's tool calls and
// every board as a PNG. Real model turns: this spends the signed-in account's usage, so it is never part of a test run.
// One Electron at a time machine-wide: run it through scripts/run-design-bench.cjs, which holds data/electron.lock.
const { app } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const designRender = require('../electron/designRender');

const root = path.resolve(__dirname, '..');
const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : fallback; };
const flag = name => process.argv.includes('--' + name);
const label = arg('label', 'run');
if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(label)) throw new Error('--label is lowercase letters, digits and dashes');
const out = path.resolve(arg('out', path.join(root, 'data', 'design-bench', label, 'out')));
const dataDir = path.join(root, 'data', 'design-bench', label, 'data');
const port = Number(arg('port', '8447'));
const backendUrl = `http://127.0.0.1:${port}`;
const secret = crypto.randomBytes(32).toString('hex'), renderToken = crypto.randomBytes(32).toString('hex');
const PROMPTS = {
  website: 'based on the ui/ux of the updated kairos desktop and ios app, make a design for an updated version of the kairos website',
  poster: 'make a poster for a Saturday jazz brunch at the Blue Door Cafe: June 14, 10am to 2pm, a live trio, $25 at the door',
  deck: 'make a 5-slide pitch deck for Ledgerly, an invoicing app for freelancers: the problem, the solution, how it works, traction (2,100 signups in March, up from 700 in January) and the ask ($2M seed)',
  app: 'design the home screen of a habit tracker app called Streak: today\'s habits, a weekly streak chart and a quick-add button',
  document: 'make a 2-page one-month report for Harbor Light Coffee, a neighbourhood roastery: a summary, sales by week (week 1 $4,200, week 2 $4,800, week 3 $5,100, week 4 $6,000), top three products and next month\'s plan',
  logo: 'design a logo for Crumb, a small neighbourhood bakery: show a few concepts, then the chosen one on light, on dark, small, and as an app icon',
  diagram: 'make a diagram of how a customer order flows through an online shop: cart, payment, stock check, packing, shipping, delivery, and what happens if payment fails or an item is out of stock',
};
const prompts = arg('prompts') ? JSON.parse(fs.readFileSync(arg('prompts'), 'utf8')) : PROMPTS;
const only = (arg('only') || '').split(',').filter(Boolean);
const names = Object.keys(prompts).filter(name => !only.length || only.includes(name));
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function api(method, route, body, timeoutMs = 60000) {
  const response = await fetch(backendUrl + route, {
    method, signal: AbortSignal.timeout(timeoutMs),
    headers: { Cookie: `jarvis_ui=${secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${(await response.text()).slice(0, 300)}`);
  const type = response.headers.get('content-type') || '';
  return type.includes('json') ? response.json() : Buffer.from(await response.arrayBuffer());
}

// A design turn can run past five minutes, and fetch gives up on a reply that has not started by then ("fetch failed",
// which is how the first full run lost its two longest turns). node:http waits as long as it is told to.
function chat(body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const request = http.request(backendUrl + '/api/chat', { method: 'POST', timeout: timeoutMs,
      headers: { Cookie: `jarvis_ui=${secret}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, response => {
      const parts = [];
      response.on('data', part => parts.push(part));
      response.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        if (response.statusCode !== 200) return reject(new Error(`POST /api/chat: ${response.statusCode} ${text.slice(0, 300)}`));
        try { resolve(JSON.parse(text)); } catch (failure) { reject(failure); }
      });
    });
    request.on('timeout', () => request.destroy(new Error('the turn took longer than the benchmark waits')));
    request.on('error', reject);
    request.end(data);
  });
}

async function waitForBackend() {
  for (let i = 0; i < 240; i++) {
    try { await api('GET', '/api/models'); return; } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  throw new Error('the backend did not start');
}

// --reexport: no model turn; save again every board a finished run made (after a fix to the render worker, say).
async function reexport(name) {
  const folder = path.join(out, name);
  const result = JSON.parse(fs.readFileSync(path.join(folder, 'result.json'), 'utf8'));
  for (const file of fs.readdirSync(folder)) if (file.endsWith('.png')) fs.rmSync(path.join(folder, file));
  result.boards = await exportBoards(result.session, folder);
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify(result, null, 2));
  log(name, `exported again, ${result.boards.filter(board => board.file).length} of ${result.boards.length} board(s)`);
  return result;
}

async function exportBoards(sessionId, folder) {
  const boards = [];
  for (const design of await api('GET', `/api/designs?chat=${sessionId}`)) {
    const full = await api('GET', `/api/designs/${design.id}`);
    const ordered = Object.entries(full.boards || {}).sort((a, b) => (a[1].order || 0) - (b[1].order || 0));
    for (const [slug, info] of ordered) {
      try {
        const made = await api('POST', `/api/designs/${design.id}/export`, { format: 'png', boards: [slug] }, 120000);
        const file = `${String(boards.length + 1).padStart(2, '0')}-${slug}.png`;
        fs.writeFileSync(path.join(folder, file), await api('GET', made.url, null, 120000));
        boards.push({ design: design.id, slug, title: info.title, format: info.format, w: info.w, h: info.h, file });
      } catch (failure) { boards.push({ design: design.id, slug, error: String(failure.message || failure) }); }
    }
  }
  return boards;
}

async function runPrompt(name, endpointId) {
  const folder = path.join(out, name);
  fs.mkdirSync(folder, { recursive: true });
  const started = Date.now();
  const session = await api('POST', '/api/sessions', { title: `bench ${name}` });
  await api('POST', `/api/sessions/${session.id}/model`, { model_endpoint_id: endpointId, model_override: arg('model'), effort: arg('effort') });
  await api('POST', `/api/sessions/${session.id}/permission-mode`, { mode: 'auto' });
  if (flag('design-mode')) await api('POST', `/api/designs/mode/${session.id}`, { on: true });
  log(name, 'sent');
  let reply = '', error = null;
  try { reply = (await chat({ session_id: session.id, message: prompts[name] }, 45 * 60000)).reply; }
  catch (failure) { error = String(failure.message || failure); }
  const seconds = Math.round((Date.now() - started) / 1000);
  fs.writeFileSync(path.join(folder, 'reply.md'), reply || `[no reply: ${error}]`);
  // /api/chat returns every line the model wrote in the turn; the person sees the saved final message as the reply and the
  // earlier lines as steps. Measure that one (final.md), and keep the whole turn's text as `reply_chars`.
  let final = '';
  try { const saved = await api('GET', `/api/sessions/${session.id}`); final = [...(saved.messages || [])].reverse().find(m => m.role === 'assistant')?.content || ''; } catch { /* no session */ }
  fs.writeFileSync(path.join(folder, 'final.md'), final);
  const boards = await exportBoards(session.id, folder);
  const result = { name, prompt: prompts[name], session: session.id, seconds, error, boards, reply_chars: reply.length, final_chars: final.length };
  fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify(result, null, 2));
  log(name, error ? 'FAILED ' + error : `done in ${seconds}s, ${boards.length} board(s)`);
  return result;
}

let backend = null;
async function main() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(out, { recursive: true });
  const python = path.join(root, '.venv', 'Scripts', 'python.exe');
  backend = spawn(fs.existsSync(python) ? python : 'python', ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, JARVIS_DATA_DIR: dataDir, JARVIS_UI_SECRET: secret, APP_PORT: String(port), JARVIS_INSTANCE: 'bench',
      KAIROS_RENDER_TOKEN: renderToken } });
  const backendLog = fs.createWriteStream(path.join(out, 'backend.log'));
  backend.stdout.pipe(backendLog); backend.stderr.pipe(backendLog);
  await waitForBackend();
  designRender.start({ backendUrl, token: renderToken });
  let endpoint = (await api('GET', '/api/models')).find(item => item.kind === 'claude_cli');
  if (!endpoint) endpoint = await api('POST', '/api/models', { name: 'Claude', kind: 'claude_cli', supports_images: true });
  for (let i = 0; i < 40 && !(await api('GET', '/api/designs/render-status')).available; i++) await new Promise(r => setTimeout(r, 500));
  log('backend up; render worker', (await api('GET', '/api/designs/render-status')).available ? 'connected' : 'NOT connected');
  if (flag('reexport')) { for (const name of names) await reexport(name).catch(error => log(name, 'FAILED ' + (error.message || error))); return; }
  const results = await Promise.all(names.map(name => runPrompt(name, endpoint.id).catch(error => ({ name, error: String(error.message || error) }))));
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ label, model: arg('model'), effort: arg('effort'), results }, null, 2));
}

// The graphics card stays on, as in the desktop app. With it off (as the smoke tests run) a long website board lost
// its large serif headings in the capture and capturePage failed mid-turn, which is not what a person's app does.
// The render worker opens a window for each job and closes it; with no other window Electron would quit there,
// in the middle of the turns (it did, 25 seconds into the first real run).
app.on('window-all-closed', () => {});
app.whenReady().then(main).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  designRender.stop();
  if (backend) { try { spawn('taskkill', ['/pid', String(backend.pid), '/T', '/F'], { windowsHide: true }); } catch { /* gone */ } }
  setTimeout(() => app.exit(process.exitCode || 0), 1500);
});
