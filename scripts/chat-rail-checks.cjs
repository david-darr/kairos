// The always-on Session Rail (chat workspace R1, 2026-12-04; static/js/chatSessionRail.js, chatRailSections.js).
// Run with `ui-smoke.cjs --chat-rail-only`; the full run includes it in part 1. (The family part of the rail, Stop and
// jumping are chat-family-checks.cjs.)
//
// Checked: the button is in every chat; open by default on a 1400 px window and wider, closed under it, and what the
// person chose is remembered; Environment (where it runs, folder, branch, project, model and permission), Connectors
// (On, and Sign in for one that needs it, which opens Settings) and Background tasks (running first, Show more,
// "N finished", a row opens the task) draw from the server's answers; an open rail costs one request (/rail, not
// /rail and /family) and a closed one reads only /family; a side pane on a window under 1500 px takes the rail's place
// and gives it back; both looks; a phone gets a sheet with 44 px targets. Pictures go to CHAT_RAIL_SHOTS (default
// data/ui-review/chat-rail).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NOW = () => Date.now() / 1000;

function backend({ state }) {
  const task = (id, label, status, started, ended = null) => ({ id, kind: 'command', source: 'x', label, status, activity: '', startedAt: started, endedAt: ended, detail: 'result' });
  return {
    start() {
      const t = NOW();
      state.chatRail = [task('t1', 'npm run dev', 'running', t - 380), task('t2', 'Wait for schema tests', 'running', t - 48), task('t3', 'Index the vault', 'waiting', t - 20),
        task('t4', 'Watch the build', 'running', t - 5), task('t5', 'Copy the exports', 'running', t - 3),
        task('t6', 'Old job', 'done', t - 5000, t - 4900), task('t7', 'Older job', 'failed', t - 9000, t - 8900)];
    },
    stop() { delete state.chatRail; },
    serve(url, req, res) {
      const detail = /^\/api\/chat\/background\/s1\/([^/]+)$/.exec(url.pathname);
      if (!state.chatRail || !(detail || /^\/api\/chat\/background\/s1$/.test(url.pathname))) return false;
      res.setHeader('Content-Type', 'application/json');
      const item = detail && state.chatRail.find(t => t.id === detail[1]);
      res.end(JSON.stringify(detail ? { item, output: 'listening on :5173', lines: [] } : { items: state.chatRail, notes: [] })); return true;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, reads, rail, root }) => {
  const folder = process.env.CHAT_RAIL_SHOTS || path.join(root, 'data', 'ui-review', 'chat-rail');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const key = async (name, code, vk) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 0 };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const box = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n || !n.getClientRects().length) return null; const r = n.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, W: innerWidth, H: innerHeight }; })()`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
  };
  const railOpen = () => js("!!document.querySelector('#chat-session-rail') && !document.querySelector('#chat-session-rail').hidden");
  const titles = () => js("[...document.querySelectorAll('#chat-session-rail .csr-label > :first-child')].map(n => n.textContent)");
  const text = selector => js(`[...document.querySelectorAll(${q(selector)})].map(n => n.textContent.trim())`);
  const calls = (from, pattern) => reads.slice(from).filter(r => pattern.test(r.path)).map(r => r.path);

  rail.start();
  try {
    // -- a wide window: open by default -------------------------------------------------------------------------
    win.setContentSize(1440, 900); await delay(400);
    await setTheme('default');
    await js("localStorage.removeItem('kairos:chat-rail')");
    let from = reads.length;
    await openChat('s1');
    await waitFor("!!document.querySelector('#chat-session-rail:not([hidden]) [data-rail-section=\"connectors\"] .csr-link')");
    assert.ok(await js("!!document.querySelector('.chat-family-toggle') && !document.querySelector('.chat-family-toggle').hidden"), 'the button is in a chat with no family');
    assert.equal(await js("document.querySelector('.chat-family-toggle').getAttribute('aria-expanded')"), 'true', 'it says the rail is open');
    assert.ok(!(await js("document.activeElement?.closest?.('#chat-session-rail')")), 'opening by itself takes no focus');
    assert.deepEqual(await titles(), ['Environment', 'Context', 'Connectors', 'Changes', 'Background tasks'], 'sections in the order Claude Code has them (no chats started here, so that section is left out): ' + await titles());
    const env = await text('[data-rail-section="environment"] .csr-env-text');
    assert.deepEqual(env, ['This computer', 'capstone · C:\\Users\\demo\\Projects', 'feature/enrollments', 'Project: Capstone', 'Synthetic model · Base'], 'environment rows: ' + env);
    // One row is one line: every row of the rail is 32 px tall, its words 14 px, its section title 13 px.
    const rhythm = await js("(() => { const rows = [...document.querySelectorAll('#chat-session-rail .csr-env-row, #chat-session-rail .csr-task')].map(n => Math.round(n.getBoundingClientRect().height)); const size = sel => getComputedStyle(document.querySelector('#chat-session-rail ' + sel)).fontSize; return { rows: [...new Set(rows)], text: size('.csr-env-row'), title: size('.csr-label') }; })()");
    assert.deepEqual(rhythm, { rows: [32], text: '14px', title: '13px' }, 'the rail keeps one rhythm: ' + JSON.stringify(rhythm));
    assert.deepEqual(await text('[data-rail-section="context"] .csr-ctx-used, [data-rail-section="context"] .csr-ctx-of, [data-rail-section="context"] .csr-ctx-free'), ['19% used', '48.2k / 258.4k', '210.2k free'], 'Context says how full the chat is');
    assert.equal(await js("document.querySelectorAll('[data-rail-section=\"environment\"] .csr-env-row')[1].title"), 'C:\\Users\\demo\\Projects\\capstone', 'the folder row names the full path on hover');
    assert.equal(await js("document.querySelector('[data-rail-section=\"connectors\"] .csr-label small').textContent"), '1 to reconnect');
    // Connectors is one row until it is opened.
    assert.equal(await js("document.querySelectorAll('[data-rail-section=\"connectors\"] .csr-connector').length"), 0, 'closed, Connectors is one row');
    assert.equal(await js("document.querySelector('[data-rail-section=\"connectors\"] .csr-link').getAttribute('aria-expanded')"), 'false');
    await shot('desktop-collapsed-parchment');
    await js("document.querySelector('#chat-session-rail [data-rail-section=\"connectors\"] .csr-link[aria-expanded=\"false\"]')?.click(), true");
    await waitFor("document.querySelectorAll('[data-rail-section=\"connectors\"] .csr-connector').length === 2");
    assert.equal(await js("document.querySelector('[data-rail-section=\"connectors\"] .csr-link').getAttribute('aria-expanded')"), 'true');
    assert.deepEqual(await text('[data-rail-section="connectors"] .csr-env-text'), ['Atlassian', 'Google Drive']);
    assert.deepEqual(await text('[data-rail-section="connectors"] .csr-ok, [data-rail-section="connectors"] .csr-pill'), ['On', 'Sign in']);
    assert.equal(await js("!!document.querySelector('[data-rail-section=\"chats\"]')"), false, 'a chat that started no chats has no Chats section');
    assert.equal(calls(from, /^\/api\/sessions\/s1\/(rail|family)$/).join(','), '/api/sessions/s1/rail', 'an open rail reads /rail alone (it carries the family): ' + calls(from, /sessions\/s1\//));
    await delay(500);   // the panel has slid in
    const open = await box('#chat-side-panel'), chat = await box('#chat-main');
    assert.ok(open.l >= chat.r - 1 && open.r <= open.W + 1 && Math.round(open.w) === 360, 'the shared panel beside the chat, at its one width: ' + JSON.stringify([open, chat]));
    assert.equal(await js("document.querySelector('#chat-side-panel .sp-title').textContent"), 'Session', 'in the shared shell, titled Session');
    assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1")), 'no sideways scroll');
    await shot('desktop-open-parchment');
    await setTheme('night'); await shot('desktop-open-night'); await setTheme('default');

    // Sign in opens Settings > Connectors (and takes the rail's place only on a phone).
    await click('[data-rail-section="connectors"] .csr-pill');
    await waitFor("!!document.querySelector('.settings-window')?.getClientRects().length && document.querySelector('.settings-nav-item.active')?.textContent.includes('Connect')");
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('.settings-window')?.getClientRects().length");

    // Closing it is remembered on this device, and the next chat starts the same way.
    await click('.chat-family-toggle');
    await waitFor("document.getElementById('chat-session-rail')?.hidden === true");
    assert.equal(await js("localStorage.getItem('kairos:chat-rail')"), 'closed');
    from = reads.length;
    await openChat('s2');
    await delay(500);
    assert.equal(await railOpen(), false, 'the choice is remembered');
    assert.equal(calls(from, /^\/api\/sessions\/s2\/(rail|family)$/).join(','), '/api/sessions/s2/family', 'a closed rail reads the family only: ' + calls(from, /sessions\/s2\//));
    await click('.chat-family-toggle');
    await waitFor("!!document.querySelector('#chat-session-rail:not([hidden]) [data-rail-section=\"environment\"]')");
    assert.equal(await js("localStorage.getItem('kairos:chat-rail')"), 'open');
    await key('Escape', 'Escape', 27);
    await waitFor("document.getElementById('chat-session-rail')?.hidden === true");
    assert.ok(await js("document.activeElement?.classList.contains('chat-family-toggle')"), 'Escape closes it and focus goes back to the button');

    // -- a narrower window: closed unless asked; a side pane takes its place ----------------------------------------
    await js("localStorage.removeItem('kairos:chat-rail')");
    win.setContentSize(1300, 900); await delay(500);
    await openChat('s1'); await delay(400);
    assert.equal(await railOpen(), false, 'closed by default under 1400 px');
    await click('.chat-family-toggle');
    await waitFor("document.getElementById('chat-session-rail')?.hidden === false");
    await key('Escape', 'Escape', 27);
    await js("localStorage.removeItem('kairos:chat-rail')");
    win.setContentSize(1440, 900); await delay(500);
    await openChat('s1');
    await waitFor("document.getElementById('chat-session-rail')?.hidden === false");
    // One right-side surface at a time, at any width: a side pane takes the Session view's place, and the Session comes
    // back by itself when the pane closes.
    const surfaces = () => js("[...document.querySelectorAll('.chat-layout > .side-panel, .chat-layout .chat-stacked-pane')].filter(n => !n.hidden && n.getClientRects().length).length");
    for (const width of [1440, 1600]) {
      win.setContentSize(width, 900); await delay(500);
      await click('.chat-pane-toolbar button[aria-label^="Makes"]');
      await waitFor("document.querySelector('.chat-layout')?.classList.contains('has-pane')");
      await waitFor("document.getElementById('chat-side-panel')?.hidden === true");
      assert.equal(await js("localStorage.getItem('kairos:chat-rail')"), null, 'stepping aside is not a choice: nothing is remembered');
      assert.equal(await surfaces(), 1, `${width}px: the pane alone, never two side by side`);
      await click('.chat-pane-toolbar button[aria-label^="Makes"]');
      await waitFor("!document.querySelector('.chat-layout')?.classList.contains('has-pane')");
      await waitFor("document.getElementById('chat-session-rail')?.hidden === false && document.getElementById('chat-side-panel')?.hidden === false");
    }
    win.setContentSize(1440, 900); await delay(400);
    // Asked for while a pane is open: the Session view takes the place and the pane closes.
    await click('.chat-pane-toolbar button[aria-label^="Makes"]');
    await waitFor("document.querySelector('.chat-layout')?.classList.contains('has-pane')");
    await click('.chat-family-toggle');
    await waitFor("document.getElementById('chat-session-rail')?.hidden === false && !document.querySelector('.chat-layout')?.classList.contains('has-pane')");
    assert.equal(await surfaces(), 1, 'the Session view replaces the pane');
    await js("localStorage.removeItem('kairos:chat-rail')");

    // -- background tasks ----------------------------------------------------------------------------------------
    await openChat('s1');
    await waitFor("!!document.querySelector('[data-rail-section=\"background\"] .csr-task')");
    const shown = await js("[...document.querySelectorAll('[data-rail-section=\"background\"] .csr-task:not(.is-finished)')].map(n => n.dataset.taskId)");
    assert.deepEqual(shown, ['t1', 't2', 't3', 't4'], 'running first, four at most: ' + shown);
    assert.equal(await js("document.querySelector('[data-rail-section=\"background\"] .csr-label small').textContent"), '5 running');
    assert.equal(await js("document.querySelector('[data-rail-section=\"background\"] .csr-more').textContent"), 'Show more');
    assert.equal(await js("document.querySelector('[data-rail-section=\"background\"] .csr-task.is-finished').textContent.trim()"), '2 finished');
    assert.ok(await js("document.querySelector('.chat-family-toggle').classList.contains('has-running')"), 'the button shows work in the background');
    await shot('desktop-background');
    // The pictures the rail is judged by against Claude Code's (a maximized 1920x1080 window, both looks): the whole
    // window, and the panel alone.
    win.setContentSize(1920, 1080); await delay(600);
    const connectors = open => js(`document.querySelector('#chat-session-rail [data-rail-section="connectors"] .csr-link[aria-expanded="${!open}"]')?.click(), true`);
    await connectors(false);   // as Claude Code's rail rests: Connectors is one row
    for (const [mode, look] of [['night', 'night'], ['default', 'light']]) {
      await setTheme(mode); await delay(300);
      await shot(`rail-window-${look}-1920`);
      const at = await js("(() => { const r = document.getElementById('chat-side-panel').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; })()");
      fs.writeFileSync(path.join(folder, `rail-panel-${look}.png`), (await win.webContents.capturePage(at)).toPNG());
    }
    await setTheme('default');
    await connectors(true);
    win.setContentSize(1440, 900); await delay(400);
    await click('[data-rail-section="background"] .csr-more');
    await waitFor("document.querySelectorAll('[data-rail-section=\"background\"] .csr-task:not(.is-finished)').length === 5");
    assert.ok(!(await js("!!document.querySelector('[data-rail-section=\"background\"] .csr-more')")), 'Show more is gone once everything shows');
    await click('[data-rail-section="background"] .csr-task[data-task-id="t2"]');
    await waitFor("!!document.querySelector('.chat-background-pane, .ms-background-sheet, .bg-tasks-panel:not([hidden])')");

    // -- a phone ------------------------------------------------------------------------------------------------
    rail.stop(); rail.start();
    win.setContentSize(390, 844); await delay(600);
    await js("localStorage.removeItem('kairos:chat-rail')");
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await openChat('s1');
      await waitFor("!!document.querySelector('.chat-family-toggle:not([hidden])')");
      assert.equal(await railOpen(), false, `${look}: a phone starts on the chat`);
      await click('.chat-family-toggle');
      await waitFor("!!document.querySelector('#chat-side-panel.is-sheet:not([hidden]) [data-rail-section=\"connectors\"] .csr-link')");
      await js("document.querySelector('#chat-session-rail [data-rail-section=\"connectors\"] .csr-link[aria-expanded=\"false\"]')?.click(), true");
      await waitFor("!!document.querySelector('#chat-side-panel.is-sheet:not([hidden]) [data-rail-section=\"connectors\"] .csr-pill')");
      const sheet = await box('#chat-side-panel');
      assert.ok(sheet.l >= -1 && sheet.r <= sheet.W + 1 && Math.abs(sheet.b - sheet.H) <= 2, `${look}: a sheet from the bottom: ${JSON.stringify(sheet)}`);
      const targets = await js("[...document.querySelectorAll('#chat-side-panel button')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(); return [b.className, Math.round(r.width), Math.round(r.height)]; })");
      assert.ok(targets.length && targets.every(([, w, h]) => w >= 44 && h >= 44), `${look}: every target is 44 px: ${JSON.stringify(targets)}`);
      assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1 || document.getElementById('chat-session-rail').scrollWidth > document.getElementById('chat-session-rail').clientWidth + 1")), `${look}: no sideways scroll`);
      assert.equal(await js("localStorage.getItem('kairos:chat-rail')"), null, 'a phone sheet is not a remembered choice');
      await shot(`phone-${look}`);
      await key('Escape', 'Escape', 27);
      await waitFor("document.getElementById('chat-session-rail')?.hidden === true");
    }
  } finally {
    rail.stop();
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");   // as ui-smoke starts it
    await setTheme(startTheme);
  }
  console.log('PASS: the Session Rail (always there, in the chat\'s one side panel, open by default from 1400 px and remembered, Environment, Connectors with Sign in, Changes, Background tasks, one request when open, one right-side surface at a time, a phone sheet; Night and Parchment).');
};

module.exports.backend = backend;
