// Recently deleted chats (2026-12-06; static/js/chatTrash.js in the history popout, the phone's chat drawer and History page;
// static/js/views/chat.js deleteSession and the copy in chatFamilyDelete.js, slashCommands.js, agentChat.js, botsShell.js, botsRail.js).
// Run with `ui-smoke.cjs --chat-trash-only`; the full run includes it in part 1. Pictures go to CHAT_TRASH_SHOTS (default
// data/ui-review/chat-trash).
//
// A stand-in backend answers the contract in .kairos-notes/backend-report.md (the real routes are tested in test_chat_trash.py)
// while demoState.chatTrash is set: seven chats in Recently deleted, two live chats ("Launch notes" with the chat "Venue ideas"
// it started, and "Budget review") to delete, and a stand-in desktop shell that does what electron/content-trash.js does after
// its prompt (it answers cancelled, or removes the chat).
// Checked, desktop and phone, Night and Parchment:
//   entry     the footer button is there only when something is in Recently deleted, and says "Back to chats" while it is open
//   list      the head of each group only (a chat that went with its parent is "with N other chats"), when deleted, days left
//             (singular at one), a bot's conversation labelled with the bot
//   states    loading, could not load (Try again), nothing deleted
//   restore   one POST of the id, no prompt; the toast says where it came back (under its parent, in Chats, on its own, with its bot);
//             the row goes and the chat list has the chat; focus moves to the next row
//   forever   in a plain browser nothing is asked and the page says where to do it; with the shell: Cancel keeps it with focus back
//             on the button, Delete forever removes it and focus moves on; only the one-time code goes to the shell
//   delete    the confirm says it goes to Recently deleted for 30 days (no "can't be undone"), the children question the same, the
//             toast says what moved, and the entry appears
//   phone     44 px targets, no sideways scroll, the History page and the chat drawer both
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400;

function backend({ state, fixture, now }) {
  const log = [];
  const item = (id, title, age, extra = {}) => {
    const days = 30 - Math.floor(age / DAY);
    return { id, title, message_count: 6, created_at: now - age - 600, updated_at: now - age, deleted_at: now - age, deleted_by: 'local', days_left: Math.max(0, days),
      purge_at: now - age + 30 * DAY, agent_id: null, is_forge: false, group: `g-${id}`, group_head: true, restores_with: [], parent_id: null, parent_live: false,
      restores_as_top_level: false, can_restore: true, can_purge: true, ...extra };
  };
  const seed = () => ({
    live: {
      t1: { id: 't1', title: 'Launch notes', parent_id: null, root_id: null, created_at: now - 9000, updated_at: now - 300, model_endpoint_id: 'm1' },
      t2: { id: 't2', title: 'Venue ideas', parent_id: 't1', root_id: 't1', created_at: now - 8000, updated_at: now - 400, model_endpoint_id: 'm1' },
      t3: { id: 't3', title: 'Budget review', parent_id: null, root_id: null, created_at: now - 7000, updated_at: now - 500, model_endpoint_id: 'm1' },
      t4: { id: 't4', title: 'Empty draft', parent_id: null, root_id: null, created_at: now - 6000, updated_at: now - 600, model_endpoint_id: 'm1', message_count: 0 },
      t5: { id: 't5', title: 'Second plan', parent_id: null, root_id: null, created_at: now - 5000, updated_at: now - 700, model_endpoint_id: 'm1' },
      t6: { id: 't6', title: 'Side thread', parent_id: 't5', root_id: 't5', created_at: now - 4000, updated_at: now - 800, model_endpoint_id: 'm1' },
    },
    trash: [
      item('d1', 'Old pricing notes', 2 * 3600),
      item('d5', 'Venue quotes', 5 * 3600, { group: 'g5', parent_id: 't1', parent_live: true }),
      item('d4', 'Weekly sweep results', DAY + 600, { agent_id: 'a1' }),
      item('d2', 'Trip plan', 3 * DAY, { group: 'g2', restores_with: [{ id: 'd3', title: 'Packing list' }] }),
      item('d3', 'Packing list', 3 * DAY, { group: 'g2', group_head: false, parent_id: 'd2' }),
      item('d6', 'Reply drafts', 10 * DAY, { parent_id: 'gone', restores_as_top_level: true }),
      item('d7', 'Expiring soon', 29 * DAY + 3600),
    ],
  });
  const data = () => (state.chatTrashData ||= seed());
  const together = id => { const found = data().trash.find(i => i.id === id); return found ? data().trash.filter(i => i.group === found.group) : []; };
  return {
    log,
    state: () => state,
    add: extra => data().trash.unshift(extra),
    item,
    start() { state.chatTrash = true; state.chatTrashData = seed(); log.length = 0; delete state.chatTrashFail; delete state.chatTrashDelay; },
    stop() { delete state.chatTrash; delete state.chatTrashData; delete state.chatTrashFail; delete state.chatTrashDelay; },
    serve(url, req, res) {
      if (!state.chatTrash) return false;
      const json = (value, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
      const readBody = () => new Promise(resolve => { let body = ''; req.on('data', chunk => { body += chunk; }); req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); } }); });
      const parts = url.pathname.split('/');
      if (url.pathname === '/api/sessions' && req.method === 'GET' && !url.searchParams.get('agent_id')) {
        const own = new Set(['t1', 't2', 't3', 't4', 't5', 't6', ...data().trash.map(i => i.id)]);
        return json([...Object.values(data().live), ...fixture(url).filter(s => !own.has(s.id))]);
      }
      if (url.pathname === '/api/chat-trash' && req.method === 'GET') {
        const answer = () => state.chatTrashFail ? json({ detail: 'Unavailable' }, 503) : json({ items: data().trash, retention_days: 30 });
        if (state.chatTrashDelay) { setTimeout(answer, state.chatTrashDelay); return true; }
        return answer();
      }
      if (url.pathname === '/api/chat-trash/restore' && req.method === 'POST') {
        readBody().then(body => {
          const found = data().trash.find(i => i.id === body.id);
          log.push({ path: url.pathname, body });
          if (!found) return json({ detail: 'No such chat in Recently deleted.' }, 404);
          const back = together(found.id);
          data().trash = data().trash.filter(i => !back.includes(i));
          for (const chat of back) data().live[chat.id] = { id: chat.id, title: chat.title, parent_id: chat.parent_id && !chat.parent_full && (data().live[chat.parent_id] || back.some(b => b.id === chat.parent_id)) ? chat.parent_id : null,
            root_id: null, created_at: chat.created_at, updated_at: now, model_endpoint_id: 'm1' };
          return json({ id: found.id, title: found.title, restored: back.map(b => ({ id: b.id, title: b.title })), top_level: found.restores_as_top_level || !!found.parent_full,
            reason: found.parent_full ? 'parent_full' : found.restores_as_top_level ? 'parent_gone' : null, message: `Restored "${found.title}".` });
        });
        return true;
      }
      if (url.pathname === '/api/chat-trash/forever/ask' && req.method === 'POST') {
        readBody().then(body => {
          const found = data().trash.find(i => i.id === body.id);
          log.push({ path: url.pathname, body });
          if (!found) return json({ detail: 'No such chat in Recently deleted.' }, 404);
          return json({ action: 'forever', kind: 'chat', id: found.id, name: found.title, count: together(found.id).length, nonce: `code-${found.id}` });
        });
        return true;
      }
      // What the desktop shell does once the person says Delete forever (electron/content-trash.js, with its own secret).
      if (url.pathname === '/api/chat-trash/standin-act' && req.method === 'POST') {
        readBody().then(body => {
          const id = String(body.nonce || '').replace(/^code-/, '');
          const found = data().trash.find(i => i.id === id);
          log.push({ path: url.pathname, body });
          if (!found) return json({ detail: 'No such chat in Recently deleted.' }, 404);
          const gone = together(id);
          data().trash = data().trash.filter(i => !gone.includes(i));
          return json({ id, title: found.title, removed: gone.map(g => g.id), message: gone.length === 1 ? `Deleted the chat "${found.title}" forever.` : `Deleted the chat "${found.title}" and ${gone.length - 1} more that went with it forever.` });
        });
        return true;
      }
      const id = parts[3];
      if (!data().live[id]) return false;
      if (parts.length === 4 && req.method === 'GET') {
        const chat = data().live[id];
        return json({ ...chat, permission_mode: 'base', messages: [{ role: 'user', content: 'Plan it.', ts: chat.created_at }, { role: 'assistant', content: 'Here is a plan.', ts: chat.created_at + 5 }] });
      }
      if (parts[4] === 'family' && req.method === 'GET') {
        const kids = Object.values(data().live).filter(s => s.parent_id === id).map(s => ({ id: s.id, title: s.title, children: [] }));
        return json({ id, root_id: data().live[id].root_id || id, level: 1, max_depth: 3, parent: null, self: { id, title: data().live[id].title, level: 1, children: kids } });
      }
      if (parts.length === 4 && req.method === 'DELETE') {
        const choice = url.searchParams.get('children');
        const below = Object.values(data().live).filter(s => s.parent_id === id);
        log.push({ path: url.pathname, method: 'DELETE', children: choice });
        if (below.length && !choice) return json({ detail: { message: 'This chat started other chats.', children: below.length, below: below.length } }, 409);
        const group = `g-${id}`;
        const gone = [id, ...(choice === 'delete' ? below.map(b => b.id) : [])];
        if (gone.every(chat => data().live[chat].message_count === 0)) {   // no messages anywhere: removed for good (core/chat_trash.trash)
          for (const chat of gone) delete data().live[chat];
          return json({ ok: true, trashed: [], removed: gone, retention_days: 30 });
        }
        for (const [at, chat] of gone.entries()) {
          const row = data().live[chat];
          delete data().live[chat];
          data().trash.unshift(item(chat, row.title, 5 + at, { group, group_head: at === 0, parent_id: at === 0 ? null : id,
            restores_with: at === 0 ? gone.slice(1).map(g => ({ id: g, title: data().live[g]?.title || 'Chat' })) : [] }));
        }
        for (const child of below) if (choice === 'keep') Object.assign(data().live[child.id], { parent_id: null, root_id: null });
        return json({ ok: true, trashed: gone, removed: [], retention_days: 30 });
      }
      return false;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, trash, root }) => {
  const folder = process.env.CHAT_TRASH_SHOTS || path.join(root, 'data', 'ui-review', 'chat-trash');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const key = async (name, code, vk) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 0 };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const box = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n || !n.getClientRects().length) return null; const r = n.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, W: innerWidth, H: innerHeight }; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const toasts = () => js("[...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent)");
  const clearToasts = () => js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()), true");
  const waitToast = async text => { await waitFor(`[...document.querySelectorAll('#toast-host .toast')].some(t => t.textContent.includes(${q(text)}))`); return (await toasts()).find(t => t.includes(text)); };
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)}`);
  };
  const ids = () => js("[...document.querySelectorAll('.chat-trash-row')].map(r => r.dataset.sessionId)");
  const rowText = id => js(`document.querySelector('.chat-trash-row[data-session-id="${id}"]')?.innerText.replace(/\\s+/g, ' ') || ''`);
  const entry = scope => `${scope} .chat-trash-toggle:not([hidden])`;
  const focused = () => js("(() => { const a = document.activeElement; return a ? (a.closest('.chat-trash-row')?.dataset.sessionId || '') + '|' + (a.className || a.tagName) : ''; })()");
  // The desktop shell, as electron/content-trash.js is once its prompt is answered: cancel, or carry the code out.
  const installShell = () => js(`(() => { window.__asked = []; window.__answer = 'confirm'; window.jarvis = { contentTrash: { act: async request => {
    window.__asked.push(request);
    if (window.__answer === 'cancel') return { ok: false, cancelled: true };
    const response = await fetch('/api/chat-trash/standin-act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
    return response.ok ? { ok: true, result: await response.json() } : { ok: false, message: 'That did not work.' };
  } } }; return true; })()`);
  const removeShell = () => js('delete window.jarvis, true');
  const post = (pathname, from = 0) => trash.log.slice(from).filter(w => w.path === pathname);

  trash.start();
  try {
    // -- desktop ------------------------------------------------------------------------------------------------
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await openChat('s1');
    await click('#chat-history-toggle');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open[data-session-id=\"t1\"]')");

    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await waitFor(`!!document.querySelector(${q(entry('#rd-history'))})`);
      assert.equal(await js("document.querySelector('#rd-history .chat-trash-toggle').textContent"), 'Deleted6', `${look}: the entry is there with something in Recently deleted: its short name and how many, beside Archived`);
      const foot = await box('#rd-history .rd-history-foot'), panel = await box('#rd-history');
      assert.ok(foot && foot.b <= panel.b + 1 && foot.l >= panel.l, `${look}: the entry sits in the popout's footer: ${JSON.stringify([foot, panel])}`);
      await shot(`desktop-entry-${look}`);

      // The list.
      await click('#rd-history .chat-trash-toggle');
      await waitFor("document.querySelectorAll('#rd-history .chat-trash-row').length > 0");
      assert.deepEqual(await ids(), ['d1', 'd5', 'd4', 'd2', 'd6', 'd7'], `${look}: only the head of each group, newest first: ${await ids()}`);
      assert.equal(await js("document.querySelector('#rd-history .rd-history-title').textContent"), 'Recently deleted');
      assert.equal(await js("document.querySelector('#rd-history .chat-trash-toggle').textContent"), 'Back to chats');
      assert.equal(await js("document.querySelector('#rd-history .chat-trash-toggle').getAttribute('aria-pressed')"), 'true');
      assert.ok(await js("!document.querySelector('#rd-history .rd-history-search')?.getClientRects().length && !document.querySelector('#rd-history .rd-history-open')?.getClientRects().length"), `${look}: the chat list steps aside`);
      assert.match(await rowText('d1'), /Old pricing notes.*Deleted 2 h ago · 30 days left/, 'title, when and days left: ' + await rowText('d1'));
      assert.match(await rowText('d2'), /Trip plan.*27 days left.*with 1 other chat/, 'a group says what comes back with it: ' + await rowText('d2'));
      assert.match(await rowText('d7'), /1 day left/, 'one day left is singular: ' + await rowText('d7'));
      assert.match(await rowText('d4'), /SCOUT|Scout/i, 'a bot conversation says which bot: ' + await rowText('d4'));
      assert.ok(await js("!!document.querySelector('.chat-trash-row[data-session-id=\"d4\"] .chat-trash-badge')"), 'the bot is a badge');
      assert.ok(!(await js("document.querySelector('.chat-trash-row[data-session-id=\"d3\"]')")), 'a chat that went with its parent is not listed on its own');
      assert.ok(!(await js("document.querySelector('.chat-trash-row[data-session-id=\"d1\"]').innerText.includes('with ')")), 'a chat alone has no "with"');
      assert.equal(await focused().then(f => f.split('|')[0]), 'd1', 'focus goes to the first Restore: ' + await focused());
      assert.ok(await js("[...document.querySelectorAll('#rd-history .chat-trash-purge')].every(b => /danger/.test(b.className) && b.textContent === 'Delete forever')"), 'Delete forever keeps its danger role (drawn as a bin button in the desktop list)');
      assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1")), `${look}: no sideways scroll`);
      await shot(`desktop-list-${look}`);

      // Loading, and could not load (with Try again).
      await click('#rd-history .chat-trash-toggle');
      await waitFor("!!document.querySelector('#rd-history .rd-history-open')");
      assert.ok(await js("document.querySelector('#rd-history .chat-trash')?.hidden && !document.querySelector('#rd-history .chat-trash-row')"), 'Back to chats shows the chats again');
      trash.state().chatTrashDelay = 1500;
      await click('#rd-history .chat-trash-toggle');
      await waitFor("document.querySelector('#rd-history .chat-trash-status')?.textContent.includes('Loading')");
      await shot(`desktop-loading-${look}`);
      await waitFor("document.querySelectorAll('#rd-history .chat-trash-row').length > 0", 6000);
      delete trash.state().chatTrashDelay;
      await click('#rd-history .chat-trash-toggle');
      trash.state().chatTrashFail = true;
      await click('#rd-history .chat-trash-toggle');
      await waitFor("document.querySelector('#rd-history .chat-trash-status')?.textContent === 'Recently deleted could not load.'");
      assert.ok(await js("[...document.querySelectorAll('#rd-history .chat-trash button')].some(b => b.textContent === 'Try again')"), 'it offers Try again');
      await shot(`desktop-error-${look}`);
      delete trash.state().chatTrashFail;
      await click('#rd-history .chat-trash button:not(.chat-trash-toggle)');
      await waitFor("document.querySelectorAll('#rd-history .chat-trash-row').length > 0");
      await click('#rd-history .chat-trash-toggle');
      await waitFor("!!document.querySelector('#rd-history .rd-history-open')");
    }
    await setTheme('default');

    // -- restore: no prompt, one POST, the toast says where it came back ------------------------------------------
    await click('#rd-history .chat-trash-toggle');
    await waitFor("document.querySelectorAll('#rd-history .chat-trash-row').length === 6");
    await clearToasts();
    let mark = trash.log.length;
    await click('.chat-trash-row[data-session-id="d5"] .chat-trash-restore');
    assert.match(await waitToast('is back'), /"Venue quotes" is back under "Launch notes"\./, 'a chat under a live parent comes back under it');
    assert.deepEqual(post('/api/chat-trash/restore', mark).map(w => w.body), [{ id: 'd5' }], 'one restore, of that chat');
    await waitFor("!document.querySelector('.chat-trash-row[data-session-id=\"d5\"]')");
    assert.equal((await focused()).split('|')[0], 'd4', 'focus moves to the row now in its place: ' + await focused());
    await clearToasts();
    await click('.chat-trash-row[data-session-id="d6"] .chat-trash-restore');
    assert.match(await waitToast('is back'), /"Reply drafts" is back in Chats, on its own: the chat that started it is gone\./, 'a chat whose parent is gone comes back top level');
    await clearToasts();
    await click('.chat-trash-row[data-session-id="d2"] .chat-trash-restore');
    assert.match(await waitToast('is back'), /"Trip plan" is back in Chats, with 1 other chat\./, 'the chats that went with it come back with it');
    await clearToasts();
    await click('.chat-trash-row[data-session-id="d4"] .chat-trash-restore');
    assert.match(await waitToast('is back'), /"Weekly sweep results" is back with Scout\./, 'a bot conversation comes back with its bot');
    await waitFor("document.querySelectorAll('#rd-history .chat-trash-row').length === 2");
    await click('#rd-history .chat-trash-toggle');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open[data-session-id=\"d5\"]')");
    assert.ok(await js("document.querySelector('#rd-history .rd-history-open[data-session-id=\"d5\"]').closest('.rd-history-row').classList.contains('is-nested-chat')"), 'the restored child is back under its parent in the chat list');
    assert.ok(await js("!!document.querySelector('#rd-history .rd-history-open[data-session-id=\"d3\"]') && !!document.querySelector('#rd-history .rd-history-open[data-session-id=\"d6\"]')"), 'and the chats that came back with it are in the list');
    await shot('desktop-restored');

    // -- delete forever: a plain browser first, then the shell -------------------------------------------------
    await click('#rd-history .chat-trash-toggle');
    await waitFor("document.querySelectorAll('#rd-history .chat-trash-row').length === 2");
    await clearToasts();
    mark = trash.log.length;
    await click('.chat-trash-row[data-session-id="d1"] .chat-trash-purge');
    assert.equal(await waitToast('Delete forever works in'), 'Delete forever works in the Kairos desktop app or the iPhone app.', 'a browser says where it can be done');
    assert.equal(post('/api/chat-trash/forever/ask', mark).length, 0, 'a browser asks for no code');
    assert.deepEqual(await ids(), ['d1', 'd7'], 'nothing was deleted');
    await installShell();
    await js("window.__answer = 'cancel'");
    mark = trash.log.length;
    await click('.chat-trash-row[data-session-id="d1"] .chat-trash-purge');
    await waitFor("window.__asked.length === 1");
    assert.deepEqual(await js('window.__asked'), [{ nonce: 'code-d1' }], 'the shell is handed only the one-time code');
    assert.deepEqual(post('/api/chat-trash/forever/ask', mark).map(w => w.body), [{ id: 'd1' }], 'the code was asked for that chat');
    await delay(200);
    assert.deepEqual(await ids(), ['d1', 'd7'], 'Cancel keeps it');
    assert.match(await focused(), /^d1\|.*chat-trash-purge/, 'Cancel puts focus back on the button: ' + await focused());
    await js("window.__answer = 'confirm'");
    await clearToasts();
    await js("document.querySelector('.chat-trash-row[data-session-id=\"d1\"] .chat-trash-purge').click()");
    assert.equal(await waitToast('forever'), 'Deleted the chat "Old pricing notes" forever.', 'the shell said what it did');
    await waitFor("!document.querySelector('.chat-trash-row[data-session-id=\"d1\"]')");
    assert.deepEqual(await ids(), ['d7']);
    assert.equal((await focused()).split('|')[0], 'd7', 'focus moves to the next row: ' + await focused());
    await shot('desktop-last-row');
    await js("document.querySelector('.chat-trash-row[data-session-id=\"d7\"] .chat-trash-purge').click()");
    await waitFor("!!document.querySelector('#rd-history .rd-empty-state')");
    assert.equal(await js("document.querySelector('#rd-history .rd-empty-state .empty-state-title').textContent"), 'Nothing deleted');
    assert.match(await js("document.querySelector('#rd-history .rd-empty-state .empty-state-hint').textContent"), /30 days/);
    assert.match(await focused(), /chat-trash-toggle/, 'with no row left, focus is on the toggle: ' + await focused());
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`desktop-empty-${look}`); }
    await setTheme('default');
    await click('#rd-history .chat-trash-toggle');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open')");
    assert.ok(await js("!document.querySelector('#rd-history .chat-trash-toggle:not([hidden])')"), 'with nothing in Recently deleted the entry is gone');

    // A parent that has since started all the chats it can: the chat comes back on its own, and the toast says so.
    trash.add(trash.item('d8', 'Overflow reply', 3600, { group: 'g8', parent_id: 't1', parent_live: true, parent_full: true }));
    await js("document.dispatchEvent(new CustomEvent('kairos:chat-trash')), true");
    await waitFor(`!!document.querySelector(${q(entry('#rd-history'))})`);
    await click('#rd-history .chat-trash-toggle');
    await waitFor("!!document.querySelector('.chat-trash-row[data-session-id=\"d8\"]')");
    await clearToasts();
    await click('.chat-trash-row[data-session-id="d8"] .chat-trash-restore');
    assert.equal(await waitToast('is back'), '"Overflow reply" is back in Chats, on its own: the chat that started it already started all the chats it can.');
    await waitFor("!document.querySelector('.chat-trash-row[data-session-id=\"d8\"]')");
    await waitFor("!!document.querySelector('#rd-history .rd-empty-state')");
    await click('#rd-history .chat-trash-toggle');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open')");

    // -- deleting a chat: the confirm and the toast say where it goes -----------------------------------------------
    const rowMenu = async id => {
      await js(`document.querySelector('#rd-history .rd-history-open[data-session-id="${id}"]').closest('.rd-history-row').querySelector('.rd-history-more').click()`);
      await waitFor("[...document.querySelectorAll('.rd-conversation-menu-item')].some(b => b.textContent.includes('Delete'))");
      await js("[...document.querySelectorAll('.rd-conversation-menu-item')].find(b => b.textContent.includes('Delete')).click()");
    };
    await rowMenu('t3');
    await waitFor("!!document.querySelector('.confirm-panel')");
    const confirmText = await js("document.querySelector('.confirm-panel').innerText");
    assert.match(confirmText, /"Budget review" moves to Recently deleted\. You can restore it there for 30 days/, 'the confirm says it goes to Recently deleted: ' + confirmText);
    assert.doesNotMatch(confirmText, /undone|permanently/i, 'and no longer says it is permanent');
    // The question stands over the list it was asked from (the list's card once covered its left half).
    assert.ok(await js("(() => { const p = document.querySelector('.confirm-panel'), r = p.getBoundingClientRect(), list = document.querySelector('#rd-history').getBoundingClientRect(); return r.left < list.right && [.02, .2, .5, .98].every(x => p.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2))); })()"), 'nothing covers the question');
    assert.equal(await js("getComputedStyle(document.querySelector('.rd-chat-header #chat-history-toggle')).borderRadius"), '12px', 'the header\'s buttons have the one corner');
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`desktop-delete-confirm-${look}`); }
    await setTheme('default');
    await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Delete chat').click()");
    assert.equal(await waitToast('Recently deleted'), '"Budget review" moved to Recently deleted. You can restore it there for 30 days.');
    await waitFor("!document.querySelector('#rd-history .rd-history-open[data-session-id=\"t3\"]')");
    await waitFor(`!!document.querySelector(${q(entry('#rd-history'))})`);
    // A chat with no messages is not kept: it is removed for good, and the toast says so.
    await clearToasts();
    await rowMenu('t4');
    await waitFor("!!document.querySelector('.confirm-panel')");
    await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Delete chat').click()");
    assert.equal(await waitToast('no messages'), '"Empty draft" deleted. It had no messages, so nothing was kept.');
    await waitFor("!document.querySelector('#rd-history .rd-history-open[data-session-id=\"t4\"]')");
    assert.ok(!trash.state().chatTrashData.trash.some(i => i.id === 't4'), 'an empty chat never reaches Recently deleted');
    // A chat that started others: the question, in the same words.
    await rowMenu('t1');
    await waitFor("!!document.querySelector('.chat-family-delete-panel')");
    const family = await js("document.querySelector('.chat-family-delete-panel').innerText");
    assert.match(family, /stay in Recently deleted for 30 days, and you can restore them there/, 'the children question says where they go: ' + family);
    assert.doesNotMatch(family, /can't be brought back|permanent/i);
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`desktop-delete-choice-${look}`); }
    await setTheme('default');
    await clearToasts();
    mark = trash.log.length;
    await js("[...document.querySelectorAll('.chat-family-delete-panel button')].find(b => b.textContent.startsWith('Delete all')).click()");
    await waitToast('Recently deleted');
    assert.equal((await toasts()).find(t => t.includes('Recently deleted')), '"Launch notes" and 2 other chats moved to Recently deleted. You can restore them there for 30 days.');
    assert.deepEqual(trash.log.slice(mark).filter(w => w.method === 'DELETE').map(w => [w.path, w.children]), [['/api/sessions/t1', 'delete']], 'the choice went to the server');
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('#rd-history.is-on')");

    // /delete on a chat that started others asks the same question instead of failing on the 409.
    await clearToasts();
    await openChat('t5');
    mark = trash.log.length;
    await js("(() => { const i = document.getElementById('chat-input'); i.value = '/delete'; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('chat-send').click(); return true; })()");
    await waitFor("!!document.querySelector('.chat-family-delete-panel')");
    assert.match(await js("document.querySelector('.chat-family-delete-panel').innerText"), /"Second plan" started 1 other chat/, '/delete shows the children dialog');
    assert.equal(trash.log.slice(mark).filter(w => w.method === 'DELETE').length, 0, 'and has not deleted anything yet');
    await js("[...document.querySelectorAll('.chat-family-delete-panel button')].find(b => b.textContent.startsWith('Delete, keep')).click()");
    await waitFor("[...document.querySelectorAll('#chat-messages .msg')].some(m => /moved to Recently deleted/.test(m.textContent))");
    assert.deepEqual(trash.log.slice(mark).filter(w => w.method === 'DELETE').map(w => [w.path, w.children]), [['/api/sessions/t5', 'keep']], '/delete sent the choice');

    // -- phone ------------------------------------------------------------------------------------------------
    trash.start();
    win.setContentSize(390, 844); await delay(600);
    await clearToasts();
    await removeShell();
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await navigate('mobileLaunch', { mobilePage: 1 }); await delay(500);
      await waitFor("!!document.querySelector('.ms-history-row')");
      await waitFor(`!!document.querySelector(${q(entry('.ms-history-foot'))})`);
      const phoneEntry = await box('.ms-history-foot .chat-trash-toggle');
      assert.ok(phoneEntry && phoneEntry.t >= 0 && phoneEntry.b <= phoneEntry.H, `${look}: the entry is in view without scrolling: ${JSON.stringify(phoneEntry)}`);
      // The search field has room for its words, and a chat with children stands like every other: same start, same height.
      assert.ok(await js("document.querySelector('.ms-history-search input').clientWidth") > 200, `${look}: the search field is as wide as its row`);
      const rows = await js("[...document.querySelectorAll('.ms-history-row:not([hidden]):not(.is-nested-chat)')].map(n => ({ h: Math.round(n.getBoundingClientRect().height), x: Math.round(n.querySelector('strong').getBoundingClientRect().left), fold: !!n.querySelector('.chat-family-fold') }))");
      assert.ok(rows.some(r => r.fold) && rows.some(r => !r.fold), JSON.stringify(rows));
      assert.equal(new Set(rows.map(r => r.x)).size, 1, `${look}: titles start at one line: ${JSON.stringify(rows)}`);
      assert.ok(Math.max(...rows.map(r => r.h)) - Math.min(...rows.map(r => r.h)) <= 1, `${look}: rows are one height: ${JSON.stringify(rows)}`);
      await shot(`phone-entry-${look}`);
      await click('.ms-history-foot .chat-trash-toggle');
      await waitFor("document.querySelectorAll('.ms-history-trash .chat-trash-row').length === 6");
      const targets = await js("[...document.querySelectorAll('.ms-history-trash button, .ms-history-foot button')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.width), Math.round(r.height)]; })");
      assert.ok(targets.length > 6 && targets.every(([, w, h]) => w >= 44 && h >= 44), `${look}: every target is 44 px: ${JSON.stringify(targets)}`);
      const surfaces = await js("(() => { const cs = n => getComputedStyle(n); const card = cs(document.querySelector('.ms-history-trash .chat-trash-row')); const back = cs(document.querySelector('.ms-history-foot .chat-trash-toggle')); const alpha = c => { const m = c.match(/rgba?\(([^)]+)\)/); const p = m ? m[1].split(/[ ,\/]+/).filter(Boolean) : []; return p.length > 3 ? Number(p[3]) : 1; }; return { card: alpha(card.backgroundColor), back: alpha(back.backgroundColor), border: back.borderTopWidth }; })()");
      assert.equal(surfaces.card, 1, `${look}: the cards are opaque, as the phone chat list: ${JSON.stringify(surfaces)}`);
      assert.ok(surfaces.back === 1 && surfaces.border !== '0px', `${look}: Back to chats is a real button: ${JSON.stringify(surfaces)}`);
      assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1")), `${look}: no sideways scroll`);
      assert.ok(await js("!document.querySelector('.ms-history-list')?.getClientRects().length && !document.querySelector('.ms-history-search')?.getClientRects().length"), `${look}: the history steps aside`);
      await shot(`phone-list-${look}`);
      // The states.
      await click('.ms-history-foot .chat-trash-toggle');
      await waitFor("!!document.querySelector('.ms-history-list')?.getClientRects().length");
      trash.state().chatTrashDelay = 1500;
      await click('.ms-history-foot .chat-trash-toggle');
      await waitFor("document.querySelector('.ms-history-trash .chat-trash-status')?.textContent.includes('Loading')");
      await shot(`phone-loading-${look}`);
      await waitFor("document.querySelectorAll('.ms-history-trash .chat-trash-row').length === 6", 6000);
      delete trash.state().chatTrashDelay;
      await click('.ms-history-foot .chat-trash-toggle');
      await waitFor("!!document.querySelector('.ms-history-list')?.getClientRects().length");
      trash.state().chatTrashFail = true;
      await click('.ms-history-foot .chat-trash-toggle');
      await waitFor("document.querySelector('.ms-history-trash .chat-trash-status')?.textContent === 'Recently deleted could not load.'");
      await shot(`phone-error-${look}`);
      delete trash.state().chatTrashFail;
      await click('.ms-history-trash button');
      await waitFor("document.querySelectorAll('.ms-history-trash .chat-trash-row').length === 6");
      await click('.ms-history-foot .chat-trash-toggle');
      await waitFor("!!document.querySelector('.ms-history-list')?.getClientRects().length");
    }
    await setTheme('default');
    await click('.ms-history-foot .chat-trash-toggle');
    await waitFor("document.querySelectorAll('.ms-history-trash .chat-trash-row').length === 6");
    await clearToasts();
    let mark2 = trash.log.length;
    await click('.chat-trash-row[data-session-id="d5"] .chat-trash-restore');
    assert.match(await waitToast('is back'), /"Venue quotes" is back under "Launch notes"\./);
    assert.deepEqual(post('/api/chat-trash/restore', mark2).map(w => w.body), [{ id: 'd5' }]);
    await waitFor("!document.querySelector('.chat-trash-row[data-session-id=\"d5\"]')");
    await clearToasts();
    mark2 = trash.log.length;
    await click('.chat-trash-row[data-session-id="d1"] .chat-trash-purge');
    assert.equal(await waitToast('Delete forever works in'), 'Delete forever works in the Kairos desktop app or the iPhone app.', 'a phone browser says where it can be done');
    assert.equal(post('/api/chat-trash/forever/ask', mark2).length, 0);
    await installShell();
    await js("document.querySelector('.chat-trash-row[data-session-id=\"d1\"] .chat-trash-purge').click()");
    await waitFor("!document.querySelector('.chat-trash-row[data-session-id=\"d1\"]')");
    assert.deepEqual(await js('window.__asked'), [{ nonce: 'code-d1' }], 'the shell is handed only the one-time code');
    await removeShell();
    // Nothing left: the same empty state as the desktop, in both looks.
    trash.state().chatTrashData.trash = [];
    await js("document.dispatchEvent(new CustomEvent('kairos:chat-trash')), true");
    await waitFor("!!document.querySelector('.ms-history-trash .rd-empty-state')");
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`phone-empty-${look}`); }
    await setTheme('default');
    await click('.ms-history-foot .chat-trash-toggle');
    await waitFor("!!document.querySelector('.ms-history-row[data-session-id=\"d5\"]')");
    assert.ok(await js("!document.querySelector('.ms-history-foot .chat-trash-toggle:not([hidden])')"), 'with nothing left the entry is gone on the phone too');

    // The chat drawer on a phone.
    trash.start();
    await setTheme('default');
    await openChat('s1');
    await click('#chat-history-toggle');
    await waitFor("document.querySelector('#chat-sessions.open')");
    await waitFor(`!!document.querySelector(${q(entry('#chat-sessions'))})`);
    const drawerEntry = await box('#chat-sessions .chat-trash-toggle');
    assert.ok(drawerEntry && drawerEntry.t >= 0 && drawerEntry.b <= drawerEntry.H, `the drawer's entry is in view without scrolling: ${JSON.stringify(drawerEntry)}`);
    await shot('phone-drawer-entry-parchment');
    await click('#chat-sessions .chat-trash-toggle');
    await waitFor("document.querySelectorAll('#sessions-trash .chat-trash-row').length === 6");
    assert.equal(await js("document.querySelector('#chat-sessions .mobile-drawer-heading h2').textContent"), 'Recently deleted');
    assert.ok(await js("!document.querySelector('#sessions-list')?.getClientRects().length && !document.querySelector('#chat-sessions .chat-new-btn')?.getClientRects().length"), 'the drawer\'s list steps aside');
    const drawerTargets = await js("[...document.querySelectorAll('#sessions-trash button, #chat-sessions .chat-trash-toggle')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.width), Math.round(r.height)]; })");
    assert.ok(drawerTargets.every(([, w, h]) => w >= 44 && h >= 44), `the drawer's targets are 44 px: ${JSON.stringify(drawerTargets)}`);
    assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1 || document.getElementById('chat-sessions').scrollWidth > document.getElementById('chat-sessions').clientWidth + 1")), 'no sideways scroll in the drawer');
    await shot('phone-drawer-list-parchment');
    await setTheme('night');
    await shot('phone-drawer-list-night');
    await click('#sessions-trash .chat-trash-row[data-session-id="d4"] .chat-trash-restore');
    await clearToasts();
    await waitFor("!document.querySelector('#sessions-trash .chat-trash-row[data-session-id=\"d4\"]')");
    await click('#chat-sessions .chat-trash-toggle');
    await waitFor("!!document.querySelector('#sessions-list .session-item[data-session-id=\"d4\"]')");
    assert.equal(await js("document.querySelector('#chat-sessions .mobile-drawer-heading h2').textContent"), 'Conversations');
    await shot('phone-drawer-back-night');
    await setTheme('default');

    // Forge on a phone: its Sessions page has the entry too, for Forge sessions only.
    trash.state().chatTrashData.trash.unshift(trash.item('d9', 'Fix the build', 7200, { is_forge: true }));
    await navigate('mobileLaunch', { mobilePage: 1 }); await delay(500);
    await js("document.dispatchEvent(new CustomEvent('kairos:layout'))"); await delay(300);
    await waitFor("!document.querySelector('.ms-menu-btn').hidden");
    await js("document.querySelector('.ms-drawer-row[data-drawer=forge]').click()");
    await navigate('forgeHome'); await delay(500);
    await waitFor("!!document.querySelector('.mf-dashboard-new, #mf-tab-1')");
    if (await js("!document.querySelector('#mf-tab-1')")) await click('.mf-dashboard-new');
    await waitFor("!!document.querySelector('#mf-tab-1')");
    await click('#mf-tab-1');
    await waitFor(`!!document.querySelector(${q(entry('#mf-sessions'))})`);
    await delay(900);
    await click('#mf-sessions .chat-trash-toggle');
    await waitFor("document.querySelectorAll('#mf-sessions .chat-trash-row').length > 0");
    assert.deepEqual(await ids(), ['d9'], 'the Forge page lists only Forge sessions: ' + await ids());
    const forgeRow = await box('#mf-sessions .chat-trash-row');
    assert.ok(forgeRow && forgeRow.l >= 0 && forgeRow.r <= forgeRow.W, 'the Forge row is on screen: ' + JSON.stringify(forgeRow));
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`phone-forge-list-${look}`); }
    await setTheme('default');
    await click('#mf-sessions .chat-trash-toggle');
    await waitFor("!!document.querySelector('#mf-sessions .ms-history-search')?.getClientRects().length");
  } finally {
    trash.stop();
    await removeShell().catch(() => {});
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");   // as ui-smoke starts it
    await setTheme(startTheme);
  }
  console.log('PASS: Recently deleted chats (the entry only when there is something, the list with days left and bots, loading, error and empty, restore with where it came back, Delete forever with and without the shell, the delete copy, popout, phone History page and drawer, Night and Parchment).');
};

module.exports.backend = backend;
