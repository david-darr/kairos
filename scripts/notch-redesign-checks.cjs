// The notch redesign (host feature notch_redesign; Designs/Notch, the Dark-* and Light-* boards), drawn in Electron
// against a stub backend with the board's data, one picture per state in data/notch-redesign-review/, dark and light,
// so each can be laid beside its board (data/notch-redesign-review/boards/, when the board pictures are there:
// pairs.html shows them side by side). It also checks what each state must say and that the 2.3 notch is untouched
// when the host does not offer the redesign. No real backend, CLI or account call.
// Run: node scripts/run-electron-test.cjs notch-redesign-checks
const { app, BrowserWindow, ipcMain } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const goldText = require('./gold-text.cjs');
const root = path.resolve(__dirname, '..');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(root, 'data', 'notch-redesign-profile'), { removeAtExit: true }));
const output = path.join(root, 'data', 'notch-redesign-review');
const now = Date.now() / 1000;

// ---- The stub backend: the boards' data ----
const state = { features: { redesign: true, actions: true, calls: true, notices: true }, runs: {}, agents: [], notices: [], slowUpload: false };
const posts = [], streams = new Set();
// A new snapshot on the live feed, as the server sends when a turn changes.
const pushRuns = runs => { state.runs = runs; for (const res of streams) res.write(`data: ${JSON.stringify({ type: 'snapshot', runs })}\n\n`); };
// A chat renamed while its turn shows (services/chat_live.py renamed): one update packet with the new name.
const rename = (id, title) => { const at = state.runs[id]; for (const res of streams) res.write(`data: ${JSON.stringify({ type: 'update', sessionId: id, turnId: at.turnId, revision: Date.now() + 1000, changes: { sessionTitle: title } })}\n\n`); };
const BOARD_AGENTS = [['pia', 'Pia', '#E8A0A0'], ['builder', 'Builder', '#9CC3A5'], ['scout', 'Scout', '#A7B8E8'], ['mara', 'Mara', '#E2C46A']]
  .map(([id, name, color]) => ({ id, name, color, status: 'idle' }));
function quota() {
  const win = (used, resets) => ({ name: '5-hour', used_percent: used, resets_at: now + resets });
  const claude = { provider: 'claude', status: 'ok', stale: false, note: '', updated_at: now, windows: [win(34, 7200), { name: 'Weekly', used_percent: 34, resets_at: now + 86400 * 3 }] };
  const codex = { provider: 'codex', status: 'ok', stale: false, note: '', updated_at: now, windows: [win(62, 1500), { name: 'Weekly', used_percent: 12, resets_at: now + 86400 * 5 }] };
  const none = { today_tokens: 0, week_tokens: 0, total_tokens: 0 };
  const models = [
    { id: 'c1', name: 'Claude', kind: 'claude_cli', model: '', mark: 'claude', provider: 'claude', status: 'connected', quota: claude, recorded: none },
    { id: 'x1', name: 'Codex', kind: 'codex_cli', model: '', mark: 'openai', provider: 'codex', status: 'connected', quota: codex, recorded: none },
    { id: 'g1', name: 'Antigravity', kind: 'antigravity_cli', model: '', mark: 'gemini', provider: 'antigravity', status: 'connected',
      quota: { provider: 'antigravity', status: 'no_quota', stale: false, note: '', windows: [], updated_at: now }, recorded: { today_tokens: 2100, week_tokens: 8400, total_tokens: 8400 } },
  ];
  return { providers: [claude, codex], models };
}
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = req => new Promise(resolve => { let body = ''; req.on('data', c => { body += c; }); req.on('end', () => resolve(body)); });
const files = { '/usage-overlay': ['static/usage-overlay.html', 'text/html'] };
for (const css of ['usage-overlay', 'notch-v2', 'kairos-theme', 'mascot', 'redesign-motion']) files[`/static/css/${css}.css`] = [`static/css/${css}.css`, 'text/css'];
(function addImports(file, seen = new Set()) {
  if (seen.has(file)) return; seen.add(file);
  let text; try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { return; }
  files['/' + file] ||= [file, 'text/javascript'];
  for (const [, spec] of text.matchAll(/(?:import\s[^'"]*?from\s*|import\s*\(\s*|export\s[^'"]*?from\s*)['"]([^'"]+)['"]/g)) {
    if (spec.startsWith('.')) addImports(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)), seen);
    else if (spec.startsWith('/static/')) addImports(spec.slice(1), seen);
  }
})('static/js/usage-overlay.js');
const sessions = [{ id: 'launch', title: 'Launch notes', updated_at: now - 300, message_count: 6 }];
const server = http.createServer(async (req, res) => {
  const url = req.url;
  if (req.method === 'POST') {
    const body = await readBody(req);
    let parsed = null; try { parsed = body ? JSON.parse(body) : null; } catch { parsed = { raw: body.length } }  // an upload is not JSON
    posts.push({ url, body: parsed });
    if (url === '/api/chat/attachments') { if (state.slowUpload) return; return json(res, 200, { id: 'att-' + posts.length, filename: 'file' }); }
    if (url === '/api/sessions') return json(res, 200, { id: 'new-chat' });
    return json(res, 200, { status: 'ok' });
  }
  if (url === '/api/notch/features') return state.features ? json(res, 200, state.features) : json(res, 404, { detail: 'Not Found' });
  if (url.startsWith('/api/models/quotas')) return json(res, 200, quota());
  if (url === '/api/models/choices') return json(res, 200, [{ id: 'm1', name: 'Sonnet 5.5', kind: 'claude_cli', mark: 'claude' }, { id: 'm0', name: 'Opus 5.5', kind: 'claude_cli', mark: 'claude' },
    { id: 'm2', name: 'GPT-5.5', kind: 'codex_cli', mark: 'openai' }, { id: 'm3', name: 'Gemini 3 Pro', kind: 'api', mark: 'gemini' }]);
  if (url === '/api/chat/live/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ type: 'snapshot', runs: state.runs })}\n\n`);
    streams.add(res); req.on('close', () => streams.delete(res)); return;
  }
  if (url === '/api/chat/live/snapshot') return json(res, 200, { runs: state.runs, cliPairs: [] });
  if (url === '/api/sessions') return json(res, 200, sessions);
  if (url === '/api/sessions/launch') return json(res, 200, { ...sessions[0], messages: [{ role: 'assistant', content: 'The draft is ready: 5 finished tasks, 2 still open, one risk.' }] });
  if (url.startsWith('/api/notes')) { const today = new Date(); today.setHours(0, 0, 0, 0); return json(res, 200, [1, 2].map(i => ({ id: 'n' + i, text: 'Note', completed: false, due_date: today.toISOString() }))); }
  if (url.startsWith('/api/calendar/events')) {
    const at = minutes => new Date(Date.now() + minutes * 60000).toISOString();
    return json(res, 200, [{ id: 'e1', title: 'Launch check-in', start: at(12), end: at(42), source: 'google', calendar_name: 'Google', completed: false }]);
  }
  if (url.startsWith('/api/front-desk/notices')) return json(res, 200, { notices: state.notices });
  if (url === '/api/agents') return json(res, 200, state.agents);
  if (url === '/api/auth/status') return json(res, 200, { username: 'David', is_admin: true });
  if (['/api/agents/inbox', '/api/triggers', '/api/notifications'].includes(url)) return json(res, 200, {});
  const mark = /^\/static\/img\/model-marks\/([a-z0-9-]+\.svg)$/.exec(url);
  if (mark) { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(fs.readFileSync(path.join(root, 'static/img/model-marks', mark[1]))); return; }
  const font = /^\/static\/fonts\/(.+)$/.exec(url);
  if (font && fs.existsSync(path.join(root, 'static/fonts', font[1]))) { res.writeHead(200); res.end(fs.readFileSync(path.join(root, 'static/fonts', font[1]))); return; }
  const file = files[url];
  if (!file) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': file[1] }); res.end(fs.readFileSync(path.join(root, file[0])));
});
const opened = [];
ipcMain.on('usage-overlay:interactive', () => {});
ipcMain.on('usage-overlay:open-app', (_e, target, detail) => opened.push([target, detail]));
ipcMain.on('usage-overlay:open-chat', (_e, id) => opened.push(['chat', id]));
ipcMain.on('usage-overlay:open-agent', (_e, id) => opened.push(['agent', id]));
ipcMain.on('usage-overlay:focus', () => {});
// A call in the notch (notch_calls): main's side, as electron/call-float.js gives it.
const calls = { taking: false, state: null, asks: [] };
ipcMain.on('usage-overlay:calls', (_e, on) => { calls.taking = on; });
ipcMain.handle('usage-overlay:call-state', () => calls.state);
ipcMain.handle('usage-overlay:call-ask', (_e, name, value) => { calls.asks.push([name, value]);
  return name === 'mics' ? [{ id: '', label: 'System microphone', chosen: true }, { id: 'usb', label: 'Studio USB', chosen: false }] : true; });
ipcMain.handle('usage-overlay:pick-folder', () => 'C:\\Work\\launch');
let edge = 'top-centre';
ipcMain.handle('usage-overlay:config', () => ({ edge, foldOnHover: false, offset: 0.35 }));

const delay = ms => new Promise(r => setTimeout(r, ms));
const run = (id, entry) => ({ status: 'processing', sessionTitle: 'Launch notes', text: '', turnId: 't-' + id, connected: true, revision: Date.now(), ...entry });
const STEPS = [{ id: 's1', name: 'Read', summary: 'brief.md', phase: 'started' }, { id: 's1', name: 'Read', summary: 'brief.md', phase: 'finished' },
  { id: 's2', name: 'Edit', summary: 'brief.md', phase: 'started' }];
const working = () => BOARD_AGENTS.map((agent, i) => ({ ...agent, status: i < 3 ? 'working' : 'idle', status_detail: 'Working', activity: { waiting: i === 0 } }));
const approval = { id: 'req-approve', kind: 'permission', tool: 'Bash', target: 'npm run build', title: 'Run a command', description: '',
  choices: [{ id: 'once', label: 'Allow once', behavior: 'allow', scope: 'once' }, { id: 'session', label: 'Always in this chat', behavior: 'allow', scope: 'session' },
    { id: 'reject', label: 'Reject', behavior: 'deny', scope: 'once' }], expires_at: now + 272 };
// An email that fills the panel's own lines (a long address among them), and one the panel cannot hold.
const email = (id, body) => ({ ...approval, id, tool: 'send_email', target: 'sam@example.test', title: 'Send email from sam@example.test',
  arguments: JSON.stringify({ from_account: 'sam@example.test', to: `${'ada.of.the.long.name.'.repeat(3)}@example.test, bo@example.test`, subject: 'The hall on Friday', body }) });
const FULL = email('req-email', 'Hi Ada,\n\nThe hall is booked for 3 pm.\nWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW\n\nSam');
// A text to somebody and an invitation, each with as much as the panel holds.
const SAID = new Map([[FULL, (sent => [`To: ${sent.to}`, `Subject: ${sent.subject}`, ...sent.body.split('\n').filter(Boolean)])(JSON.parse(FULL.arguments))]]);
const said = (request, lines) => { SAID.set(request, lines); return request; };
const TEXTED = said({ ...approval, id: 'req-text', tool: 'mac_messages_send', target: 'messages', title: 'Send a message as you to Ada (+1 555 0100) by iMessage',
  arguments: JSON.stringify({ chat: 'c1', text: `${'See you at the hall on Friday. '.repeat(8)}\nSam` }) }, ['Ada (+1 555 0100)', 'See you at the hall on Friday.', 'Sam']);
const INVITED = said({ ...approval, id: 'req-invite', tool: 'google_calendar_invite', target: null, title: 'Google Calendar: create', arguments: JSON.stringify({ action: 'create', account: 'sam@example.test',
  event: { summary: 'Hall visit', start: { dateTime: '2026-12-26T15:00:00', timeZone: 'Europe/London' }, end: { dateTime: '2026-12-26T16:00:00' }, location: 'East Hall', attendees: ['ada@example.test', 'bo@example.test'] } }) },
['Invites: ada@example.test, bo@example.test', 'Event: Hall visit', 'Starts: 2026-12-26 15:00:00 Europe/London', 'Ends: 2026-12-26 16:00:00', 'Where: East Hall', 'Account: sam@example.test']);
// More than the panel holds: a long email, a long text, an invitation with many people, a send whose fields it does not know.
const LONG = email('req-long', 'The hall is booked for Friday. '.repeat(60));
const AWAY = { 'email-long': LONG,
  'text-long': { ...TEXTED, id: 'req-text-long', arguments: JSON.stringify({ chat: 'c1', text: 'See you at the hall on Friday. '.repeat(60) }) },
  'invitation-many': { ...INVITED, id: 'req-invite-many', arguments: JSON.stringify({ action: 'create', account: 'sam@example.test', event: { summary: 'Hall visit', start: '2026-12-26T15:00',
    attendees: Array.from({ length: 40 }, (_, n) => `person.number.${n}@example.test`) } }) },
  'send-unknown': { ...approval, id: 'req-send-unknown', tool: 'mcp__desk__send_message', target: null, title: 'desk: send_message', arguments: JSON.stringify({ payload: { to_email: 'ada@example.test', text: 'Hello' } }) },
  'share-unknown': { ...approval, id: 'req-share-unknown', tool: 'mcp__drive__share_file', target: null, title: 'drive: share_file', arguments: JSON.stringify({ file_id: 'f1', email: 'ada@example.test', role: 'writer' }) } };
const question = { id: 'req-question', kind: 'question', tool: 'ask_user', questions: [{ question: 'Which hall should the brief name?',
  options: [{ label: 'East Hall' }, { label: 'West Hall' }, { label: 'Both' }] }], expires_at: now + 540 };
// Each state: what the backend holds, then what to do on the page before the picture.
const STATES = {
  resting: { agents: () => BOARD_AGENTS.map(a => ({ ...a })) },
  quiet: { agents: () => BOARD_AGENTS.slice(0, 3).map(a => ({ ...a })), expand: true },
  working: { agents: () => BOARD_AGENTS.map(a => ({ ...a })), runs: { launch: run('w', { toolSteps: STEPS }) } },
  agents: { agents: working, runs: { launch: run('a', { toolSteps: STEPS }) }, expand: true,
    page: "document.dispatchEvent(new CustomEvent('kairos:bg-tasks', { detail: { sessionId: 'launch', items: [{ id: 'q1', label: 'tell Mara', status: 'queued' }] } }))" },
  needs: { agents: () => BOARD_AGENTS.map(a => ({ ...a })), runs: { launch: run('n', { permission: approval }) } },
  approve: { agents: working, runs: { launch: run('p', { permission: approval }) }, expand: true },
  email: { agents: working, runs: { launch: run('m', { permission: FULL }) }, expand: true },
  text: { agents: working, runs: { launch: run('t', { permission: TEXTED }) }, expand: true },
  invitation: { agents: working, runs: { launch: run('i', { permission: INVITED }) }, expand: true },
  ...Object.fromEntries(Object.entries(AWAY).map(([id, permission]) => [id, { agents: working, runs: { launch: run('l' + id, { permission }) }, expand: true }])),
  question: { agents: working, runs: { launch: run('q', { permission: question }) }, expand: true },
  // A turn that fails while the notch watches (a failed turn in the first snapshot is history, not news).
  error: { agents: () => [], runs: { orbit: run('e', { sessionTitle: 'Orbit page' }) },
    before: () => pushRuns({ orbit: run('e', { status: 'failed', sessionTitle: 'Orbit page', error: 'boom' }) }) },
  'error-open': { agents: () => [], runs: { orbit: run('e', { sessionTitle: 'Orbit page' }) }, expand: true,
    before: () => pushRuns({ orbit: run('e', { status: 'failed', sessionTitle: 'Orbit page', error: 'boom' }) }) },
  drop: { agents: () => [], expand: true, page: `(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'brief.md'));
    document.dispatchEvent(new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true })); })()` },
  notice: { agents: () => [], expand: true, notices: [{ key: 'fd-1', kind: 'needs', label: 'Needs you', unread: true,
    title: 'Mara is waiting on the launch date', detail: 'Your notes say Friday the 18th. I can draft the reply for you to check.', time_label: '9:40 AM' }] },
  // A step that waits for the person's answer: the same panel, whose button opens it in the Inbox.
  'notice-waiting': { agents: () => [], expand: true, notices: [{ key: 'step:0f1e', kind: 'needs', label: 'Needs you', unread: true, waiting: true,
    title: 'Send the invoice to the client', detail: 'Pia made it and stopped here. The rest of the work went on without it.', time_label: '9:40 AM' }] },
  call: { agents: () => [], call: { active: true, state: 'speaking', micMuted: false, voiceMuted: false, appearance: '', inNotch: true } },
  'call-open': { agents: () => [], expand: true, call: { active: true, state: 'speaking', micMuted: false, voiceMuted: false, appearance: '', inNotch: true },
    before: w => w.webContents.send('call-notch:bubble', { who: 'kairos', text: 'The venue changed to East Hall.' }) },
  'call-muted': { agents: () => [], call: { active: true, state: 'listening', micMuted: true, voiceMuted: false, appearance: '', inNotch: true } },
  composer: { agents: () => [], expand: true, page: "document.getElementById('notch-new').click()" },
  model: { agents: () => [], expand: true, page: "document.getElementById('notch-new').click(); setTimeout(() => document.querySelector('.n2-model').click(), 300)" },
  done: { agents: () => [], runs: { launch: run('d', {}) },
    before: () => pushRuns({ launch: run('d', { status: 'done', text: 'The draft is ready.' }) }) },
  // A turn that finishes while the notch watches: the reply panel (notch_actions).
  reply: { agents: () => [], runs: { launch: run('r', {}) }, expand: true,
    before: () => pushRuns({ launch: run('r', { status: 'done', text: 'The draft is ready: 5 finished tasks, 2 still open, one risk.\n\nMore below.' }) }) },
  upload: { agents: () => [], expand: true, slowUpload: true, page: `(() => { const data = new DataTransfer();
    for (const name of ['brief.md', 'venue.pdf', 'cover-4.png']) data.items.add(new File(['x'.repeat(2000)], name));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })); })()` },
};

async function main() {
  await app.whenReady();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.rmSync(output, { recursive: true, force: true }); fs.mkdirSync(output, { recursive: true });
  const win = new BrowserWindow({ x: -5000, y: -5000, width: 860, height: 420, show: true, opacity: 0, skipTaskbar: true, focusable: false, backgroundColor: '#3E4652',
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(root, 'electron/usage-overlay-preload.js') } });
  const js = code => win.webContents.executeJavaScript(code);
  const waitFor = async (cond, what = cond) => { for (let i = 0; i < 100; i++) { if (await js(cond)) return; await delay(50); } throw new Error('Timed out: ' + what); };
  const move = (x, y) => js(`document.dispatchEvent(new MouseEvent('mousemove',{clientX:${x},clientY:${y},bubbles:true}))`);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const load = async name => {
    const s = STATES[name];
    state.agents = s.agents(); state.runs = s.runs || {}; state.slowUpload = !!s.slowUpload; state.notices = s.notices || []; calls.state = s.call || null;
    await win.loadURL(`http://127.0.0.1:${server.address().port}/usage-overlay`);
    await waitFor("document.getElementById('notch-shell') && document.querySelectorAll('#notch-usage .n-reading').length === 2", name + ': the notch drew');
    if (state.features?.redesign) await waitFor("document.body.classList.contains('n2')", name + ': the redesign is on');
    await delay(600);
    if (s.before) { s.before(win); await delay(500); }
    if (s.expand) { await move(430, 15); await waitFor("document.getElementById('notch-shell').classList.contains('expanded')"); await delay(400); }
    if (s.page) { await js(s.page); await delay(400); }
  };
  const theme = light => js(`document.body.classList.toggle('notch-light', ${light})`);
  const text = () => js("document.getElementById('notch-shell').innerText");

  // Every line of what would be sent is on screen with none of it cut off, and Allow is there; or there is no Allow at all.
  const panelNow = () => js(`(() => { const panel = document.querySelector('#notch-takeover .n-panel'), host = document.getElementById('notch-takeover').getBoundingClientRect();
    return { buttons: [...panel.querySelectorAll('.n-panel-actions .n-act')].map(b => b.textContent), words: panel.querySelector('.n-panel-copy').textContent,
      cut: [...panel.querySelectorAll('.n-panel-copy > *, .n-act')].filter(n => n.textContent).filter(n => { const r = n.getBoundingClientRect();
        return n.scrollWidth > n.clientWidth + 1 && !n.matches('.n-act') || r.left < host.left - 1 || r.right > host.right + 1 || r.top < host.top - 1 || r.bottom > Math.min(host.bottom, innerHeight) + 1 || !r.height; }).map(n => n.textContent) }; })()`);
  const sendShown = async (where, request) => {
    const p = await panelNow();
    for (const line of SAID.get(request)) assert.ok(p.words.includes(line), `${where}: ${line}`);
    assert.deepEqual(p.cut, [], `${where}: nothing is cut off`);
    assert.deepEqual(p.buttons, ['Allow once', 'Always in this chat', 'Reject', 'Open chat'], where);
  };
  const sentAway = async where => {
    const p = await panelNow();
    assert.deepEqual(p.cut, [], where); assert.deepEqual(p.buttons, ['Open chat', 'Reject'], `${where}: no Allow without the text`);
  };

  // The flag off: the 2.3 notch, no .n2, the rail and its words as before.
  const saved = state.features; state.features = null;
  await load('agents');
  assert.equal(await js("document.body.classList.contains('n2')"), false, 'no redesign without the host feature');
  assert.match(await text(), /: (needs you|working)/i, 'the 2.3 chips say "Name: state"');
  await shot('off-agents');
  state.features = saved;

  for (const name of Object.keys(STATES)) {
    await load(name);
    for (const light of [false, true]) {
      if (!STATES[name].expand && light) continue; // collapsed is dark in every theme
      await theme(light); await shot(`${light ? 'Light' : 'Dark'}-${name}`); await goldText(js, `${light ? 'Light' : 'Dark'}-${name}`);
      // A button's or tile's outline is drawn in that theme's own ink (cream lines on the light tiles could not be seen).
      const lines = await js(`(() => { const shell = document.getElementById('notch-shell'), ink = getComputedStyle(shell).color.match(/[\\d.]+/g).slice(0, 3).map(v => Math.round(v));
        const probe = document.createElement('i'); probe.style.cssText = 'position:absolute;border:1px solid var(--n2-line);color:color-mix(in srgb,var(--n2-ink) 18%,transparent)'; shell.append(probe);
        const c = getComputedStyle(probe), out = [c.borderTopColor, c.color]; probe.remove(); return { ink, out }; })()`);
      assert.equal(lines.out[0], lines.out[1], `${name}, ${light ? 'light' : 'dark'}: the lines follow the ink ${JSON.stringify(lines)}`);
      // Kip's drawn layers lie on each other: his mouth and glasses are on his face, not a face's height below it.
      const off = await js("[...document.querySelectorAll('kairos-mascot .kip-layers')].flatMap(k => { const t = k.getBoundingClientRect(); return t.height ? [...k.querySelectorAll('.ajar')].filter(s => Math.abs(s.getBoundingClientRect().top - t.top) > t.height * .2).map(s => s.dataset.layer) : []; })");
      assert.deepEqual(off, [], `${name}: every layer of Kip is on his face`);
    }
    await theme(false);
    const words = await text();
    if (name === 'agents') {
      assert.match(words, /Editing brief\.md/); assert.match(words, /Needs you/); assert.match(words, /Working/); assert.match(words, /Resting/);
      assert.match(words, /Next: tell Mara/);
      assert.deepEqual(await js("[...document.querySelectorAll('.n-chips .n-chip-name')].map(n => n.textContent)"), ['Pia', 'Builder', 'Scout', 'Mara'],
        'the chat on Kip\'s card is not a chip as well');
      assert.equal(await js("getComputedStyle(document.querySelector('.n-rail')).display"), 'none', 'no dot rail');
      // Stop (notch_actions): a script's click does nothing; a real click stops the turn through the app's own route.
      assert.equal(await js("!document.querySelector('.n-stop').hidden"), true, 'Stop shows on a running turn');
      await js("document.querySelector('.n-stop').click()"); await delay(200);
      assert.equal(posts.filter(p => p.url === '/api/chat/live/stop').length, 0, 'a synthetic click never stops');
      const [x, y] = await js("(r => [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)])(document.querySelector('.n-stop').getBoundingClientRect())");
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
      for (let i = 0; i < 40 && !posts.some(p => p.url === '/api/chat/live/stop'); i++) await delay(50);
      assert.deepEqual(posts.find(p => p.url === '/api/chat/live/stop')?.body, { session_id: 'launch', turn_id: 't-a' }, 'a real click stops that turn');
    }
    if (name === 'quiet') {
      for (const line of [/All quiet/, /Good (morning|afternoon|evening), David/, /Launch check-in/, /In 12 min · /, /\bPrep\b/, /Launch notes/, /5 min ago · The draft is ready/, /Continue/, /New chat/, /Drop files/])
        assert.match(words, line, 'quiet: ' + line);
      assert.doesNotMatch(words, /Pick up where you left off/i);
      assert.equal(await js("document.querySelectorAll('.nq-view .nq-usage-row .nq-bar').length"), 2, 'usage bars');
    }
    if (name === 'approve') { assert.match(words, /Launch notes · needs your approval/); assert.match(words, /Allow once/); assert.match(words, /Open chat/);
      rename('launch', 'Launch plan');
      await waitFor("/Launch plan · needs your approval/.test(document.body.innerText)");
      assert.doesNotMatch(await text(), /Launch notes · needs/, 'a rename while it works shows at once');
    }
    for (const [state, request] of [['email', FULL], ['text', TEXTED], ['invitation', INVITED]]) if (name === state) await sendShown(`the top notch, ${state}`, request);
    if (AWAY[name]) await sentAway(`the top notch, ${name}`);
    if (name === 'question') assert.match(words, /Launch notes · waiting for your answer/);
    if (name === 'error-open') { rename('orbit', 'Orbit site'); await waitFor("/Orbit site/.test(document.getElementById('notch-shell').innerText)"); rename('orbit', 'Orbit page'); await waitFor("/Orbit page/.test(document.getElementById('notch-shell').innerText)"); assert.match(words, /Orbit page/); assert.match(words, /The reply stopped before it finished/); }
    if (name === 'error') assert.equal(await js("document.getElementById('notch-status').textContent"), "Orbit page couldn't finish");
    if (name === 'drop') { assert.match(words, /Up to 25 MB a file\. Nothing is sent yet\./); assert.doesNotMatch(words, /Documents/); }
    if (name === 'upload') assert.match(words, /Adding 3 files to a new chat · \d+%/);
    if (name === 'call') {
      assert.equal(calls.taking, true, 'the notch says it shows calls');
      assert.match(await js("document.querySelector('.n-callbar').innerText"), /Kip is speaking · 0:0\d/);
      assert.equal(await js("getComputedStyle(document.getElementById('notch-usage')).display"), 'none', 'the call has the collapsed row');
    }
    if (name === 'call-muted') assert.match(await js("document.querySelector('.n-callbar').innerText"), /You are muted/);
    if (name === 'call-open') {
      assert.match(words, /Kip is speaking · 0:\d\d/); assert.match(words, /“The venue changed to East Hall\.”/);
      const press = async selector => {
        const [x, y] = await js(`(r => [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)])(document.querySelector('${selector}').getBoundingClientRect())`);
        for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
        await delay(250);
      };
      await js("document.querySelector('.n-call [aria-label=\"End call\"]').click()"); await delay(150);
      assert.equal(calls.asks.length, 0, 'a synthetic click never ends the call');
      await press('.n-call [aria-label="Mute yourself"]');
      await press('.n-call [aria-label="Choose a microphone"]');
      assert.deepEqual(await js("[...document.querySelectorAll('.n-call .n2-menu-row')].map(r => r.innerText.trim())"), ['System microphone', 'Studio USB']);
      await press('.n-call .n2-menu-row:nth-child(2)');
      await press('.n-call [aria-label="End call"]');
      assert.deepEqual(calls.asks, [['toggleMic', null], ['mics', null], ['chooseMic', 'usb'], ['hangup', null]], 'each press is one ask of the app');
    }
    if (name === 'notice') {
      assert.match(words, /Kip · needs you/); assert.match(words, /Mara is waiting on the launch date/);
      const [x, y] = await js("(r => [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)])([...document.querySelectorAll('.n-panel button')].find(b => b.textContent === 'Not now').getBoundingClientRect())");
      await delay(500);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
      for (let i = 0; i < 40 && !posts.some(p => p.url.includes('/snooze')); i++) await delay(50);
      assert.deepEqual(posts.find(p => p.url.includes('/snooze'))?.body, { minutes: 60 }, 'Not now puts it off an hour');
      // Open Kip goes to Kip and marks the notice read, so it does not ask again when the notch next starts.
      await load(name); opened.length = 0;
      const [ox, oy] = await js("(r => [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)])([...document.querySelectorAll('.n-panel button')].find(b => b.textContent === 'Open Kip').getBoundingClientRect())");
      await delay(500);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: ox, y: oy, button: 'left', clickCount: 1 });
      for (let i = 0; i < 40 && !posts.some(p => p.url === '/api/front-desk/notices/read'); i++) await delay(50);
      assert.equal(opened[0]?.[0], 'kip', 'Open Kip opens Kip');
      assert.deepEqual(posts.find(p => p.url === '/api/front-desk/notices/read')?.body, { keys: ['fd-1'] }, 'and reads that notice only');
    }
    if (name === 'notice-waiting') {
      opened.length = 0; posts.length = 0;
      const [x, y] = await js("(r => [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)])([...document.querySelectorAll('.n-panel button')].find(b => b.textContent === 'Open Inbox').getBoundingClientRect())");
      await delay(500);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
      for (let i = 0; i < 40 && !posts.length; i++) await delay(50);
      assert.deepEqual([opened[0]?.[0], opened[0]?.[1]?.itemId], ['inbox', 'step:0f1e'], 'Open Inbox opens that item');
      assert.deepEqual(posts.map(p => p.url), ['/api/front-desk/notices/read'], 'it is read and nothing is answered');
    }
    if (name === 'done') {
      assert.equal(await js("document.getElementById('notch-status').textContent"), 'Reply ready · Launch notes');
      rename('launch', 'Launch plan');
      await waitFor("document.getElementById('notch-status').textContent === 'Reply ready · Launch plan'");
    }
    if (name === 'reply') {
      rename('launch', 'Launch plan'); await waitFor("document.querySelector('.n-reply .n2-field')?.placeholder === 'Reply in Launch plan'");
      rename('launch', 'Launch notes'); await waitFor("/Launch notes · reply ready/.test(document.getElementById('notch-shell').innerText)");
      assert.match(words, /Launch notes · reply ready/); assert.match(words, /The draft is ready: 5 finished tasks, 2 still open, one risk\./);
      assert.equal(await js("document.querySelector('.n-reply .n2-field').placeholder"), 'Reply in Launch notes');
      const before = posts.length;
      await js("(f => { f.focus(); f.value = 'Name East Hall'; f.dispatchEvent(new Event('input')); f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })(document.querySelector('.n-reply .n2-field'))");
      for (let i = 0; i < 40 && !posts.slice(before).length; i++) await delay(50);
      assert.deepEqual(posts.slice(before).map(p => [p.url, p.body.session_id, p.body.message]), [['/api/chat/live', 'launch', 'Name East Hall']], 'one reply into that chat');
    }
    if (name === 'composer') {
      for (const line of [/Choose a folder/, /Local/, /Ask first/, /5h 34% · Week 34%/, /Sonnet 5\.5/]) assert.match(words, line, 'composer: ' + line);
      assert.equal(await js("document.querySelector('.n2-field').placeholder"), 'Ask Kairos anything');
    }
    if (name === 'model') {
      assert.deepEqual(await js("[...document.querySelectorAll('.n2-menu .n2-menu-row')].map(r => r.innerText.replace(/\\s+/g, ' ').trim())"),
        ['Sonnet 5.5 34%', 'Opus 5.5 34%', 'GPT-5.5 62%', 'Gemini 3 Pro'], 'the model list with usage');
      // The knobs reach the new chat once, before its first turn: the folder, Full access, the model picked.
      await js("document.querySelectorAll('.n2-menu .n2-menu-row')[1].click()"); await delay(200);
      await js("document.querySelector('.n2-knob[aria-label=\"Choose a folder\"]').click()"); await delay(300);
      await js("document.querySelector('.n2-knob[aria-haspopup=menu]').click()"); await delay(300);
      await js("[...document.querySelectorAll('.n2-menu .n2-menu-row')].find(r => r.innerText.includes('Full access')).click()"); await delay(200);
      assert.match(await text(), /launch/, 'the folder knob names the folder');
      assert.match(await text(), /Full access/);
      const before = posts.length;
      await js("(f => { f.value = 'Plan the launch'; f.dispatchEvent(new Event('input')); f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })(document.querySelector('.n2-field'))");
      for (let i = 0; i < 60 && !posts.slice(before).some(p => p.url === '/api/chat/live'); i++) await delay(50);
      assert.deepEqual(posts.slice(before).map(p => [p.url, p.body]), [['/api/sessions', {}], ['/api/sessions/new-chat/model', { model_endpoint_id: 'm0' }],
        ['/api/sessions/new-chat/workspace', { path: 'C:\\Work\\launch' }], ['/api/sessions/new-chat/permission-mode', { mode: 'auto' }],
        ['/api/chat/live', { session_id: 'new-chat', message: 'Plan the launch', attachment_ids: [], references: [], request_id: posts.at(-1).body.request_id }]]);
    }
    assert.equal(await js("[...document.querySelectorAll('.n-glow-layer')].filter(l => getComputedStyle(l).display !== 'none').length + document.querySelectorAll('[data-glow]:not([data-glow=\"\"])').length"), 0, name + ': no glow fields');
  }

  // The side notch: collapsed and open.
  edge = 'right';
  state.agents = working(); state.runs = { launch: run('s', { toolSteps: STEPS }) };
  await win.loadURL(`http://127.0.0.1:${server.address().port}/usage-overlay`);
  win.setContentSize(860, 640);
  await waitFor("document.body.dataset.edge === 'right' && document.body.classList.contains('n2')");
  await delay(600); await shot('Dark-side');
  const box = await js("(r => [r.left + r.width / 2, r.top + r.height / 2])(document.getElementById('notch-shell').getBoundingClientRect())");
  await move(box[0], box[1]); await waitFor("document.getElementById('notch-shell').classList.contains('expanded')"); await delay(500);
  await shot('Dark-side-open'); await theme(true); await shot('Light-side-open'); await theme(false);
  assert.equal(await js("getComputedStyle(document.getElementById('notch-readings')).display"), 'none', 'the side panel shows usage as bars');
  assert.equal(await js("document.querySelectorAll('.ns-usage .nq-bar').length"), 2);

  // The same approvals on the narrow side edge, in this look and in 2.3's.
  for (const features of [saved, null]) {
    state.features = features;
    for (const [id, permission] of [['email', FULL], ['text', TEXTED], ['invitation', INVITED], ...Object.entries(AWAY)]) {
      state.agents = working(); state.runs = { launch: run('x' + id, { permission }) };
      const where = `the side notch${features ? '' : ' in the 2.3 look'}, ${id}`;
      await win.loadURL(`http://127.0.0.1:${server.address().port}/usage-overlay`);
      await waitFor(`document.body.dataset.edge === 'right' && document.body.classList.contains('n2') === ${!!features} && !!document.querySelector('#notch-takeover .n-panel')`);
      await delay(600);
      const at = await js("(r => [r.left + r.width / 2, r.top + r.height / 2])(document.getElementById('notch-shell').getBoundingClientRect())");
      await move(at[0], at[1]); await waitFor("document.getElementById('notch-shell').classList.contains('expanded')"); await delay(500);
      await shot(`${features ? 'Dark' : 'off'}-side-${id}`);
      await (AWAY[id] ? sentAway : sendShown)(where, permission);
    }
  }
  state.features = saved;

  // Side by side with the boards, when their pictures are there.
  const boards = path.join(output, 'boards');
  const source = process.env.NOTCH_BOARDS;
  if (source && fs.existsSync(source)) { fs.mkdirSync(boards, { recursive: true }); for (const f of fs.readdirSync(source)) fs.copyFileSync(path.join(source, f), path.join(boards, f)); }
  const shots = fs.readdirSync(output).filter(f => f.endsWith('.png')).sort();
  const boardFor = f => ({ 'Dark-error-open': 'Dark-error', 'Light-error-open': 'Light-error', 'Dark-approve': 'Dark-approve' })[f.replace('.png', '')] || f.replace('.png', '');
  fs.writeFileSync(path.join(output, 'pairs.html'), `<!doctype html><meta charset="utf-8"><title>Notch: build and board</title>
<style>body{background:#222;color:#ddd;font:13px sans-serif}div{display:flex;gap:12px;margin:12px 0}img{max-width:49%;border:1px solid #555}</style>
${shots.map(f => `<h3>${f}</h3><div><img src="${f}"><img src="boards/${boardFor(f)}.png" alt="no board"></div>`).join('\n')}`);
  console.log(`notch-redesign-checks: PASS (${shots.length} pictures in ${output})`);
}
main().then(() => exitAfterFlush(0), error => { console.error(error); exitAfterFlush(1); });
