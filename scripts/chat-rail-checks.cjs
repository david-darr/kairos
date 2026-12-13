// The always-on Session Rail (chat workspace R1, 2026-12-04; static/js/chatSessionRail.js, chatRailSections.js).
// Run with `ui-smoke.cjs --chat-rail-only`; the full run includes it in part 1. (The family part of the rail, Stop and
// jumping are chat-family-checks.cjs.)
//
// Checked: the button is in every chat; open by default on a 1400 px window and wider, closed under it, and what the
// person chose is remembered; Environment (where it runs, folder, branch, project, model and permission), Connectors
// (On, and Sign in for one that needs it, which opens Settings) and Background tasks (running first, Show more,
// "N finished", a row opens the task, and a stop square on a task with its own stop: Stopping, then Stopped, or "Could not
// stop") draw from the server's answers; Context (R2): percent and used of the window, a bar and a row per part, the room
// kept for compaction, free space, "N until it compacts itself" and Compact; a Claude Code chat says only the total is
// known; an unknown figure is left out, never 0; the context chip beside the usage ring shows from 70% and opens Context; an open rail costs one request (/rail, not
// /rail and /family) and a closed one reads only /family; a side pane on a window under 1500 px takes the rail's place
// and gives it back; both looks; a phone gets a sheet with 44 px targets. Pictures go to CHAT_RAIL_SHOTS (default
// data/ui-review/chat-rail).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NOW = () => Date.now() / 1000;

function backend({ state }) {
  const task = (id, label, status, started, ended = null, kind = 'command') => ({ id, kind, source: 'x', label, status, activity: '', startedAt: started, endedAt: ended, detail: 'result' });
  const json = (res, value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
  return {
    start() {
      const t = NOW();
      state.chatRail = [task('t1', 'npm run dev', 'running', t - 380), task('t2', 'Wait for schema tests', 'running', t - 48), task('t3', 'Index the vault', 'waiting', t - 20),
        task('t4', 'Watch the build', 'running', t - 5), task('t5', 'Copy the exports', 'running', t - 3),
        task('t6', 'Old job', 'done', t - 5000, t - 4900), task('t7', 'Older job', 'failed', t - 9000, t - 8900)];
    },
    stop() { delete state.chatRail; delete state.chatRailContext; delete state.chatRailPosts; },
    // Stoppable tasks for the stop square: a computer (its owner's stop works) and an agent's card (its stop is refused).
    stoppable() {
      const t = NOW();
      state.chatRail = [task('computer:s1:1', 'Computer', 'running', t - 90, null, 'computer'), task('card:c9', 'Scout: Check the launch list', 'running', t - 30, null, 'agent'),
        task('t1', 'npm run dev', 'running', t - 380)];
    },
    posts: () => state.chatRailPosts || [],
    context(value) { if (value) state.chatRailContext = value; else delete state.chatRailContext; },
    serve(url, req, res) {
      if (state.chatRail && req.method === 'POST' && (url.pathname === '/api/chat/compact' || /\/stop$/.test(url.pathname))) {
        (state.chatRailPosts ||= []).push(url.pathname);
        if (url.pathname === '/api/computer/chat%3As1/stop') {
          const item = state.chatRail.find(t => t.id === 'computer:s1:1');
          if (item) Object.assign(item, { status: 'stopped', endedAt: NOW() });
          return json(res, { ok: true });
        }
        if (url.pathname === '/api/tasks/c9/stop') return json(res, { detail: 'this is not running' }, 409);
        if (url.pathname === '/api/chat/compact') return json(res, { ok: true });
        return false;
      }
      // The rail's Context, as a test asks for it (an API chat's parts, an unknown point).
      if (state.chatRailContext && req.method === 'GET' && url.pathname === '/api/sessions/s1/rail') {
        return json(res, { id: 's1', family: null, workspace: { show: false, why: [], made: 0 }, where: 'This computer', context: state.chatRailContext,
          folder: { kind: 'vault', name: 'Vault', path: '' }, branch: null, project: null, model: { name: 'Synthetic model', model: '' }, permission: 'Base',
          connectors: { on: 0, reconnect: 0, items: [] } });
      }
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
    assert.deepEqual(await text('[data-rail-section="context"] .csr-ctx-used, [data-rail-section="context"] .csr-ctx-of'), ['19% used', '48.2k / 258.4k'], 'Context says how full the chat is');
    // A Claude Code chat: the measured total, the room Claude Code keeps for compacting, what is free, and the honest line.
    const parts = await js("[...document.querySelectorAll('[data-rail-section=\"context\"] .csr-ctx-part')].map(n => [n.dataset.part, n.querySelector('.csr-ctx-label').textContent, n.querySelector('.csr-ctx-value').textContent])");
    assert.deepEqual(parts, [['whole', 'Whole prompt', '48.2k'], ['reserved', 'Kept for compaction', '33k'], ['free', 'Free space', '177.2k']], 'a row per part: ' + JSON.stringify(parts));
    assert.equal(await js("document.querySelectorAll('[data-rail-section=\"context\"] .csr-ctx-seg').length"), 2, 'the bar: the total, then the kept room');
    assert.equal(await js("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-note')?.textContent"), 'This model builds its own requests, so only the total is known.');
    assert.equal(await js("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-until')?.textContent"), '177.2k until it compacts itself');
    assert.ok(await js("!!document.querySelector('[data-rail-section=\"context\"] .csr-compact')"), 'Compact is in the section');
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
    // Since 2026-12-05 the pane is shown INSIDE the one side panel (its 'pane' view): still one box.
    const surfaces = () => js("[...document.querySelectorAll('.chat-layout > .side-panel, .chat-layout .chat-stacked-pane:not(#chat-side-panel *)')].filter(n => !n.hidden && n.getClientRects().length).length");
    for (const width of [1440, 1600]) {
      win.setContentSize(width, 900); await delay(500);
      await click('.chat-pane-toolbar button[aria-label^="Makes"]');
      await waitFor("document.querySelector('.chat-layout')?.classList.contains('has-pane')");
      await waitFor("document.getElementById('chat-side-panel')?.dataset.view === 'pane' && !document.getElementById('chat-side-panel').hidden && !!document.querySelector('#chat-side-panel .chat-stacked-pane')");
      assert.equal(await js("getComputedStyle(document.querySelector('#chat-side-panel > .sp-head')).display"), 'none', 'the pane brings its own header: the shell\'s is hidden');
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

    // -- the stop square on a background task (2026-12-05) -------------------------------------------------------
    rail.stop(); rail.stoppable();
    await openChat('s2'); await openChat('s1');
    await waitFor("!!document.querySelector('[data-rail-section=\"background\"] .csr-task-stop')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-rail-section=\"background\"] .csr-task-stop')].map(n => n.dataset.taskId)"), ['computer:s1:1', 'card:c9'],
      'a square only on a task with its own stop (a command inside the turn has none)');
    assert.ok(await js("[...document.querySelectorAll('.csr-task-stop')].every(b => b.getAttribute('aria-label').startsWith('Stop '))"), 'each square says what it stops');
    await click('.csr-task-stop[data-task-id="computer:s1:1"]');
    await waitFor("document.querySelector('.csr-task[data-task-id=\"computer:s1:1\"] .csr-task-age')?.textContent === 'Stopped'");
    assert.ok(rail.posts().includes('/api/computer/chat%3As1/stop'), 'the computer\'s own stop route: ' + rail.posts());
    assert.ok(await js("document.querySelector('.csr-task[data-task-id=\"computer:s1:1\"]').classList.contains('is-stopped') && !document.querySelector('.csr-task-stop[data-task-id=\"computer:s1:1\"]')"), 'stopped: marked, kept in the list, no square');
    await click('.csr-task-stop[data-task-id="card:c9"]');
    await waitFor("document.querySelector('.csr-task[data-task-id=\"card:c9\"] .csr-task-age')?.textContent === 'Could not stop'");
    assert.ok(rail.posts().includes('/api/tasks/c9/stop'), 'a card stops through Tasks');
    assert.ok(await js("!!document.querySelector('.csr-task-stop[data-task-id=\"card:c9\"]:not([disabled])')"), 'a refused stop can be tried again');
    await shot('desktop-stop-parchment'); await setTheme('night'); await shot('desktop-stop-night'); await setTheme('default');

    // -- Context: an API chat's parts, Compact, an unknown point, the chip (R2) ---------------------------------
    rail.stop(); rail.start();
    const context = value => rail.context(value);
    context({ kind: 'api', used_tokens: 90000, capacity_tokens: 128000, percent: 70.3, measurement: 'request', compact_at_tokens: 108800, reserved_tokens: 19200, until_compact_tokens: 18800,
      parts: [{ key: 'system', label: 'System prompt', tokens: 6000, estimated: true }, { key: 'tools', label: 'Tool definitions', tokens: 14000, estimated: true },
        { key: 'memory', label: 'Memory and skills', tokens: 10000, estimated: true }, { key: 'conversation', label: 'Conversation', tokens: 60000, estimated: true }] });
    await openChat('s2'); await openChat('s1');
    await waitFor("document.querySelectorAll('[data-rail-section=\"context\"] .csr-ctx-part').length === 6");
    assert.deepEqual(await text('[data-rail-section="context"] .csr-ctx-label'), ['System prompt', 'Tool definitions', 'Memory and skills', 'Conversation', 'Kept for compaction', 'Free space']);
    assert.deepEqual(await text('[data-rail-section="context"] .csr-ctx-value'), ['~6k', '~14k', '~10k', '~60k', '19.2k', '18.8k']);
    assert.equal(await js("document.querySelectorAll('[data-rail-section=\"context\"] .csr-ctx-seg').length"), 5, 'the bar by part, then the kept room');
    assert.ok(await js("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-bar').classList.contains('is-high')"), 'amber from 70%');
    assert.equal(await js("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-until').textContent"), '18.8k until it compacts itself');
    assert.equal(await js("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-note').textContent"), 'Parts are estimated from what Kairos sends; the total is measured.');
    await shot('context-parts-parchment'); await setTheme('night'); await shot('context-parts-night'); await setTheme('default');
    // Compact: the same compaction as the + menu's.
    await click('[data-rail-section="context"] .csr-compact');
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1'");
    for (let i = 0; i < 40 && !rail.posts().includes('/api/chat/compact'); i++) await delay(100);
    assert.ok(rail.posts().includes('/api/chat/compact'), 'Compact runs the chat\'s compaction');
    // Unknown is left out, never 0: no point known (automatic compaction off) and no window.
    context({ kind: 'api', used_tokens: 90000, capacity_tokens: 128000, percent: 70.3, parts: null, compact_at_tokens: null, reserved_tokens: null, until_compact_tokens: null });
    await openChat('s2'); await openChat('s1');
    await waitFor("!!document.querySelector('[data-rail-section=\"context\"]') && !document.querySelector('[data-rail-section=\"context\"] .csr-ctx-part[data-part=\"reserved\"]')");
    assert.deepEqual(await text('[data-rail-section="context"] .csr-ctx-value'), ['90k', '38k'], 'the total and what is free, nothing made up');
    assert.equal(await js("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-until')?.textContent || ''"), '', 'no "until" line when it is not known');
    context({ kind: 'codex_cli', used_tokens: 12000, capacity_tokens: null, percent: null, parts: null, compact_at_tokens: null, reserved_tokens: null, until_compact_tokens: null });
    await openChat('s2'); await openChat('s1');
    await waitFor("document.querySelector('[data-rail-section=\"context\"] .csr-ctx-used')?.textContent === '12k used'");
    assert.ok(!(await js("!!document.querySelector('[data-rail-section=\"context\"] .csr-ctx-bar, [data-rail-section=\"context\"] .csr-ctx-free')")), 'no window: no bar and no free space');
    assert.ok(!(await js("[...document.querySelectorAll('[data-rail-section=\"context\"] .csr-ctx-value')].some(n => /^~?0$/.test(n.textContent))")), 'nothing shown as 0');
    rail.context(null);
    // The chip beside the usage ring: only from 70%, and it opens the rail at Context.
    const reading = percent => js(`import('/static/js/chatUsageRing.js').then(m => { document.dispatchEvent(new CustomEvent(m.CONTEXT_EVENT, { detail: { reading: m.contextReading({ available: true, used_tokens: ${percent} * 1000, capacity_tokens: 100000, percent: ${percent} }) } })); return true; })`);
    await reading(40);
    assert.ok(await js("document.querySelector('.usage-ring-ctx-chip')?.hidden !== false"), 'no chip under 70%');
    await reading(72);
    await waitFor("document.querySelector('.usage-ring-ctx-chip')?.hidden === false");
    assert.equal(await js("[...document.querySelector('.usage-ring-ctx-chip').children].map(n => n.textContent).join(' ')"), 'Context 72%');
    assert.match(await js("document.querySelector('.usage-ring-ctx-chip').getAttribute('aria-label')"), /^Context 72% used/);
    assert.equal(await js("document.querySelector('.usage-ring-ctx-chip').dataset.level"), 'warn');
    await shot('context-chip-parchment'); await setTheme('night'); await shot('context-chip-night'); await setTheme('default');
    await click('.chat-family-toggle');   // close the rail, then the chip opens it again
    await waitFor("document.getElementById('chat-session-rail')?.hidden === true");
    await click('.usage-ring-ctx-chip');
    await waitFor("!!document.querySelector('#chat-session-rail:not([hidden]) [data-rail-section=\"context\"]')");
    await reading(93);
    await waitFor("document.querySelector('.usage-ring-ctx-chip')?.dataset.level === 'high'");
    await reading(40);
    await js("localStorage.removeItem('kairos:chat-rail')");

    // -- a phone ------------------------------------------------------------------------------------------------
    rail.stop(); rail.start();
    // 390 and 320 px (chat P1): a sheet, 44 px targets, no sideways scroll, Tab stays in it.
    for (const width of [390, 320]) {
    win.setContentSize(width, 844); await delay(600);
    await js("localStorage.removeItem('kairos:chat-rail')");
    for (const [mode, baseLook] of [['default', 'parchment'], ['night', 'night']]) {
      const look = `${baseLook} ${width}px`;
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
      for (let i = 0; i < 30; i++) await key('Tab', 'Tab', 9);
      assert.ok(await js("document.getElementById('chat-side-panel').contains(document.activeElement)"), `${look}: Tab stays in the sheet`);
      await shot(`phone-${baseLook}-${width}`);
      await key('Escape', 'Escape', 27);
      await waitFor("document.getElementById('chat-session-rail')?.hidden === true");
    }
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
