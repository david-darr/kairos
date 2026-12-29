// A whole bot team from chat (Kairos 2.3.1, 2026-12-14). The person asks the chat for a team; the model calls
// draft_bot_team (core/bot_team_maker.py) and the chat shows the draft's card: the bots with their lead, the room,
// the setup notes and Install team. Nothing exists until Install; then the bots are in the Bots tab at Ask with a
// paused routine, on one team with a room, and the card offers Open team and Undo. Real backend fixture with a
// scripted model ("maketeam NAME | ..." calls the real tool, scripts/cli_backend_fixture.py) and real Chromium,
// on a fresh port and data folder, isolated from every running Kairos.
//   node scripts/run-electron-test.cjs chat-team-maker-checks
const { app, BrowserWindow } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const { botPageShows } = require('./bot-page-name.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'data', 'chat-team-maker-review', 'run-' + Date.now());
fs.mkdirSync(path.join(output, 'userData'), { recursive: true });
app.setPath('userData', path.join(output, 'userData'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const checks = [], errors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let win, backend, data, log, base;
const js = code => win.webContents.executeJavaScript(code, true);
async function waitFor(code, timeout = 20000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { if (await js(code)) return; await delay(50); }
  throw new Error('Timed out: ' + code);
}
async function api(route, body, method) {
  const response = await fetch(base + route, body === undefined && !method ? {} : {
    method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, route + ': ' + response.status);
  return response.json();
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  assert.ok(port !== 8420 && port !== 8430);
  return port;
}
const shot = async name => fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG());

app.whenReady().then(async () => {
  let code = 0;
  try {
    const port = await freePort(); base = 'http://127.0.0.1:' + port;
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-team-from-chat-'));
    fs.mkdirSync(path.join(data, 'vault'));
    log = fs.openSync(path.join(output, 'backend.log'), 'w');
    const env = { ...process.env, JARVIS_DATA_DIR: data, JARVIS_VAULT_DIR: path.join(data, 'vault'), APP_PORT: String(port), JARVIS_INSTANCE: 'teamfromchat' };
    delete env.JARVIS_UI_SECRET;
    backend = spawn(path.join(root, '.venv', 'Scripts', 'python.exe'), ['-m', 'uvicorn', 'cli_backend_fixture:app', '--app-dir', 'scripts', '--host', '127.0.0.1', '--port', String(port)],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', log, log] });
    let healthy = false;
    for (const until = Date.now() + 60000; Date.now() < until;) {
      assert.equal(backend.exitCode, null, 'Backend exited; see backend.log');
      try { healthy = (await fetch(base + '/api/health')).status === 200; } catch { /* Starting. */ }
      if (healthy) break;
      await delay(200);
    }
    assert.ok(healthy, 'Backend health timeout');
    await api('/api/settings/onboarding-complete', {});
    const endpoint = (await api('/api/models/choices')).find(e => e.name === 'Scripted model');
    assert.ok(endpoint);
    const chat = await api('/api/sessions', {});
    await api('/api/sessions/' + chat.id + '/model', { model_endpoint_id: endpoint.id, model_override: null });

    win = new BrowserWindow({ width: 1440, height: 900, x: -3000, y: 0, show: true, opacity: 0, skipTaskbar: true,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3 && !/favicon.*404|Failed to load resource/i.test(message)) errors.push(message); });
    await win.loadURL(base + '/');
    await waitFor("document.querySelector('#view-content')?.children.length > 0 && document.querySelector('#onboarding-overlay').classList.contains('hidden')");
    const nav = detail => js(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${JSON.stringify(detail)} })); true`);

    // 1. Classic chat: ask for a team. The draft card shows; nothing is made yet.
    await nav({ tab: 'chat', sessionId: chat.id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${JSON.stringify(chat.id)} && !!document.getElementById('chat-input')`);
    await js(`(() => { const i = document.getElementById('chat-input'); i.focus(); i.value = 'maketeam Field Desk | a research team please'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await js("document.getElementById('chat-send').click(); true");
    await waitFor("!!document.querySelector('#chat-messages .bot-team-card .bot-team-install')", 30000);
    const card = await js(`(() => { const c = document.querySelector('#chat-messages .bot-team-card');
      return { label: c.querySelector('.bot-made-label').textContent, team: c.querySelector('.bot-team-name').textContent,
        bots: [...c.querySelectorAll('.bot-team-bot strong')].map(s => s.textContent),
        lead: [...c.querySelectorAll('.bot-team-lead')].length, rooms: [...c.querySelectorAll('.bot-team-room')].map(r => r.textContent),
        facts: c.querySelector('.bot-made-detail').textContent, safety: c.querySelector('.bot-team-safety').textContent,
        notes: [...c.querySelectorAll('.bot-team-notes li')].map(l => l.textContent),
        buttons: [...c.querySelectorAll('.bot-made-actions button')].map(b => b.textContent),
        faces: c.querySelectorAll('.bot-team-face > *').length }; })()`);
    assert.equal(card.label, 'Bot team draft');
    assert.equal(card.team, 'Field Desk');
    assert.deepEqual(card.bots, ['IrisLead', 'Quill', 'Vera']);
    assert.equal(card.lead, 1);
    assert.deepEqual(card.rooms, ['# Drafts']);
    assert.match(card.facts, /3 bots · 1 room · 1 routine paused/);
    assert.match(card.safety, /Every bot starts at Ask/);
    assert.deepEqual(card.notes, ['Add your research folder in Settings.']);
    assert.deepEqual(card.buttons, ['Install team']);
    assert.equal(card.faces, 3, 'each bot shows its Kip');
    assert.ok(!(await api('/api/agents')).some(a => ['Iris', 'Quill', 'Vera'].includes(a.name)), 'nothing is made before Install');
    await waitFor("/I drafted it/.test(document.querySelector('#chat-messages').textContent)", 15000);
    checks.push('classic chat: the request drafts Field Desk; the card shows three bots with the lead, the room, the notes and Install team, and nothing is made');
    await shot('draft-card');

    // 2. Install makes the whole team at Ask, with the routine paused and the room.
    await js("document.querySelector('#chat-messages .bot-team-install').click(); true");
    await waitFor("document.querySelector('#chat-messages .bot-team-card')?.dataset.state === 'installed'", 20000);
    const agents = (await api('/api/agents')).filter(a => ['Iris', 'Quill', 'Vera'].includes(a.name));
    assert.equal(agents.length, 3, 'three bots made');
    assert.ok(agents.every(a => a.approval_mode === 'ask'), 'every bot at Ask: ' + JSON.stringify(agents.map(a => a.approval_mode)));
    const after = await js(`(() => { const c = document.querySelector('#chat-messages .bot-team-card');
      return { label: c.querySelector('.bot-made-label').textContent, buttons: [...c.querySelectorAll('.bot-made-actions button')].map(b => b.textContent) }; })()`);
    assert.deepEqual(after, { label: 'Bot team installed', buttons: ['Open team', 'Undo'] });
    assert.ok(!(await js("document.querySelector('#chat-messages .bot-team-card').textContent")).includes('Full approval'), 'the card never says Full');
    checks.push('Install makes Iris, Quill and Vera at Ask; the card reads installed with Open team and Undo');
    await shot('installed');

    // The card keeps its state after reopening the chat.
    await nav({ tab: 'home' }); await delay(300);
    await nav({ tab: 'chat', sessionId: chat.id });
    await waitFor("document.querySelector('#chat-messages .bot-team-card')?.dataset.state === 'installed'", 15000);
    checks.push('the card is saved with the conversation and reopens as installed');

    // 3. Open team shows the lead in the Bots tab.
    await js("document.querySelector('#chat-messages .bot-team-open').click(); true");
    await botPageShows({ js, waitFor, bot: agents.find(a => a.name === 'Iris'), welcome: true });
    checks.push('Open team shows Iris, the lead, in the Bots tab, with the name in view');
    await shot('bots-tab');

    // 4. Undo asks, removes the team, and the card says so.
    await nav({ tab: 'chat', sessionId: chat.id });
    await waitFor("!!document.querySelector('#chat-messages .bot-team-undo')", 15000);
    await js("document.querySelector('#chat-messages .bot-team-undo').click(); true");
    await waitFor("!!document.querySelector('.confirm-panel')");
    await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Remove team').click(); true");
    await waitFor("document.querySelector('#chat-messages .bot-team-card')?.dataset.state === 'removed'", 20000);
    assert.ok(!(await api('/api/agents')).some(a => ['Iris', 'Quill', 'Vera'].includes(a.name)), 'the bots are gone');
    await nav({ tab: 'home' }); await delay(300);
    await nav({ tab: 'chat', sessionId: chat.id });
    await waitFor("document.querySelector('#chat-messages .bot-team-card')?.dataset.state === 'removed' && document.querySelector('#chat-messages .bot-team-card .bot-made-actions').hidden", 15000);
    checks.push('Undo asks, removes the team, and the card reads removed, also after reopening');
    await shot('undone');

    assert.deepEqual(errors, [], 'Renderer console errors');
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks }, null, 2));
    for (const line of checks) console.log('ok - ' + line);
    console.log('PASS ' + output);
  } catch (error) {
    code = 1;
    try { if (win) await shot('failure'); } catch { /* no window */ }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: false, error: error.stack, checks, errors }, null, 2));
    console.error(error);
  } finally {
    win?.destroy();
    if (backend?.pid) require('node:child_process').spawnSync('taskkill', ['/PID', String(backend.pid), '/T', '/F'], { stdio: 'ignore' });
    if (log) fs.closeSync(log);
    if (data) fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    exitAfterFlush(code);
  }
});
