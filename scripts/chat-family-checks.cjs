// Nested chats and the Session Rail (2026-12-02; static/js/chatFamilyTree.js, chatSessionRail.js, chatFamilyDelete.js).
// Run with `ui-smoke.cjs --chat-family-only`; the full run includes it in part 1.
//
// A family of four chats stands in for the backend while demoState.chatFamily is set (backend() below): "Launch plan"
// started "Venue research" and "Press release", and "Venue research" started "Mill pricing", which is working.
// Checked: children sit under their parent in the sidebar and the history popout, and fold; the header button is
// always there (R1: a chat with no family shows one quiet line); the rail opens beside the chat at desktop width and as a sheet on a phone, in
// Night and Parchment, keyboard reachable with focus handled; Stop stops a running child; a row jumps to that chat;
// deleting a parent asks what happens to its children. Pictures go to CHAT_FAMILY_SHOTS (default
// data/ui-review/chat-family).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const IDS = ['f1', 'f2', 'f3', 'f4'];

function backend({ state, fixture, liveRuns, liveBroadcast, now }) {
  const base = () => ({
    f1: { id: 'f1', title: 'Launch plan', parent_id: null, root_id: null, created_at: now - 900, updated_at: now - 60, model_endpoint_id: 'm1' },
    f2: { id: 'f2', title: 'Venue research', parent_id: 'f1', root_id: 'f1', created_at: now - 800, updated_at: now - 120, model_endpoint_id: 'm1' },
    f3: { id: 'f3', title: 'Press release', parent_id: 'f1', root_id: 'f1', created_at: now - 700, updated_at: now - 300, model_endpoint_id: 'm1' },
    f4: { id: 'f4', title: 'Mill pricing', parent_id: 'f2', root_id: 'f1', created_at: now - 600, updated_at: now - 30, model_endpoint_id: 'm1' },
  });
  const lines = { f1: 'The venue is booked; the press release is drafted.', f2: 'Two venues fit: the old mill and the boathouse.', f3: 'Draft ready for review.', f4: '' };
  const family = () => (state.chatFamilyChats ||= base());
  const live = id => liveRuns[id]?.status === 'processing' ? (liveRuns[id].permission ? 'waiting' : 'working') : liveRuns[id]?.status === 'stopped' ? 'stopped' : null;
  const status = id => live(id) || (lines[id] ? 'done' : 'idle');
  const node = (id, level) => ({ id, title: family()[id].title, parent_id: family()[id].parent_id, level, status: status(id), line: lines[id],
    updated_at: family()[id].updated_at, children: Object.values(family()).filter(s => s.parent_id === id).map(s => node(s.id, level + 1)) });
  const levelOf = id => { let n = 1, at = family()[id]; while (at?.parent_id && family()[at.parent_id]) { n++; at = family()[at.parent_id]; } return n; };
  const messages = id => {
    const chat = family()[id];
    const out = [];
    if (chat.parent_id) out.push({ role: 'user', content: `Find out what ${chat.title.toLowerCase()} needs.`, ts: chat.created_at,
      from_parent: { id: chat.parent_id, title: family()[chat.parent_id].title } });
    else out.push({ role: 'user', content: 'Plan the spring launch.', ts: chat.created_at });
    out.push({ role: 'assistant', content: lines[id] || 'Working on it.', ts: chat.created_at + 5 });
    for (const child of Object.values(family()).filter(s => s.parent_id === id)) {
      out.push({ role: 'user', content: `Report from "${child.title}": done`, ts: child.created_at + 60,
        child_report: { id: child.id, title: child.title, status: 'done', line: lines[child.id] || 'Started.', at: child.created_at + 60 } });
    }
    return out;
  };
  return {
    start() {
      state.chatFamily = true; state.chatFamilyChats = base(); state.chatFamilyDeleted = [];
      liveRuns.f4 = { turnId: 'turn-f4', sessionTitle: 'Mill pricing', prompt: 'Price the mill', text: 'Asking the mill for its rates', startedAt: now, status: 'processing',
        stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: 'f4', run: structuredClone(liveRuns.f4) });
    },
    stop() {
      delete state.chatFamily; delete state.chatFamilyChats; delete state.chatFamilyDeleted;
      if (liveRuns.f4) { delete liveRuns.f4; liveBroadcast({ type: 'snapshot', runs: structuredClone(liveRuns) }); }
    },
    serve(url, req, res) {
      if (!state.chatFamily) return false;
      const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
      if (url.pathname === '/api/chat/live/watch') return json({ ok: true, every: 15 });   // a family chat open here
      const parts = url.pathname.split('/');
      if (url.pathname === '/api/sessions' && req.method === 'GET' && !url.searchParams.get('agent_id')) {
        return json([...Object.values(family()), ...fixture(url).filter(s => !IDS.includes(s.id))]);
      }
      const id = parts[3];
      if (!IDS.includes(id) || !family()[id]) return false;
      if (parts.length === 4 && req.method === 'GET') return json({ ...family()[id], permission_mode: 'base', messages: messages(id) });
      const tree = () => {
        const parent = family()[id].parent_id;
        return { id, root_id: family()[id].root_id || id, level: levelOf(id), max_depth: 3,
          parent: parent ? { ...node(parent, levelOf(id) - 1), children: [] } : null, self: node(id, levelOf(id)) };
      };
      if (parts[4] === 'family' && req.method === 'GET') return json(tree());
      if (parts[4] === 'rail' && req.method === 'GET') {   // R1: the open rail's one request, the family inside it
        return json({ id, family: tree(), where: 'This computer', folder: { kind: 'vault', name: 'Vault', path: 'C:\vault' }, branch: null, project: null,
          model: { name: 'Test model', model: '' }, permission: 'Base', connectors: { on: 0, reconnect: 0, items: [] } });
      }
      if (parts.length === 4 && req.method === 'DELETE') {
        const choice = url.searchParams.get('children');
        const below = Object.values(family()).filter(s => s.parent_id === id);
        if (below.length && !choice) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ detail: { below: below.length } })); return true; }
        state.chatFamilyDeleted.push({ id, choice });
        for (const child of below) Object.assign(child, choice === 'keep' ? { parent_id: null, root_id: null } : {});
        delete family()[id];
        return json({ ok: true });
      }
      return false;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, writes, family, root }) => {
  const folder = process.env.CHAT_FAMILY_SHOTS || path.join(root, 'data', 'ui-review', 'chat-family');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const key = async (name, code, vk, modifiers = 0) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const box = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n || !n.getClientRects().length) return null; const r = n.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, W: innerWidth, H: innerHeight }; })()`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const active = () => js("(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) + '|' + (a.closest('.csr-row')?.dataset.sessionId || '') : ''; })()");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
  };
  const railRows = () => js("[...document.querySelectorAll('#chat-session-rail .csr-row')].map(r => r.dataset.sessionId + ':' + r.dataset.status + ':' + getComputedStyle(r).paddingLeft)");
  const toggleShown = '.chat-family-toggle:not([hidden])';

  family.start();
  try {
    // -- desktop ----------------------------------------------------------------------------------------------
    win.setContentSize(1440, 900); await delay(400);
    await setTheme('default');
    await js("localStorage.removeItem('kairos:chat-rail')");
    await openChat('s1');
    await delay(500);
    assert.ok(await js("!!document.querySelector('.chat-family-toggle') && !document.querySelector('.chat-family-toggle').hidden"),
      'a chat with no family still has the Session rail button (R1)');
    await waitFor("!!document.querySelector('#chat-session-rail:not([hidden]) [data-rail-section=\"environment\"]')");
    assert.equal(await js("!!document.querySelector('#chat-session-rail [data-rail-section=\"chats\"]')"), false, 'no Chats section when there is no family');

    // The sidebar's Recent list: each child under its parent, a step in per level, and a fold on the top chat.
    await waitFor("!!document.querySelector('#sidebar .rd-chat-family [data-for=\"f1\"]')");
    const sidebar = await js(`(() => { const rows = [...document.querySelectorAll('#sidebar .rd-chats-recent .rd-chat-row')];
      return rows.filter(r => ['f1','f2','f3','f4'].includes(r.dataset.sessionId)).map(r => r.dataset.sessionId + ':' + getComputedStyle(r).getPropertyValue('--family-level').trim() + ':' + Math.round(r.getBoundingClientRect().left)); })()`);
    const order = sidebar.map(s => s.split(':')[0]);
    // "Mill pricing" is working, so it is under Active; Recent holds the rest of the family.
    assert.deepEqual(order, ['f1', 'f2', 'f3'], 'children follow their parent: ' + sidebar);
    assert.ok(await js("!!document.querySelector('#sidebar .rd-chats-active [data-session-id=\"f4\"]')"), 'a working child is under Active');
    const lefts = Object.fromEntries(sidebar.map(s => [s.split(':')[0], Number(s.split(':')[2])]));
    const fold = await box('#sidebar [data-for="f1"]');
    assert.ok(lefts.f2 > fold.l + 14 && lefts.f3 === lefts.f2, 'a child sits a step in, past the fold of its parent: ' + sidebar);
    assert.equal(lefts.f2 - lefts.f1, 18, 'the sidebar child is one 18 px step in from its parent: ' + sidebar);
    // David 2026-12-17: a parent row lines up with every other row; its fold sits in the row's own left gutter.
    const lineUp = await js(`(() => { const name = id => document.querySelector('#sidebar .rd-chats-recent .rd-chat-row[data-session-id="' + id + '"] .rd-chat-row-name');
      const plain = [...document.querySelectorAll('#sidebar .rd-chats-recent .rd-chat-item > .rd-chat-row:not(.is-nested-chat) .rd-chat-row-name')][0];
      const f = document.querySelector('#sidebar [data-for="f1"]').getBoundingClientRect(), row = name('f1').closest('.rd-chat-row').getBoundingClientRect();
      return { parent: Math.round(name('f1').getBoundingClientRect().left), plain: plain ? Math.round(plain.getBoundingClientRect().left) : null,
        foldInside: f.left >= row.left - .5 && f.right <= name('f1').getBoundingClientRect().left + .5 }; })()`);
    if (lineUp.plain !== null) assert.equal(lineUp.parent, lineUp.plain, 'a parent chat\'s title lines up with a plain chat\'s: ' + JSON.stringify(lineUp));
    assert.ok(lineUp.foldInside, 'the fold sits in the row\'s gutter, before the title: ' + JSON.stringify(lineUp));
    await click('#sidebar [data-for="f1"]');
    await waitFor("['f2','f3'].every(id => { const r = document.querySelector('#sidebar .rd-chats-recent [data-session-id=\"' + id + '\"]'); return !r || !r.getClientRects().length; })");
    assert.equal(await js("document.querySelector('#sidebar [data-for=\"f1\"]').getAttribute('aria-expanded')"), 'false', 'the fold says it is folded');
    await shot('desktop-sidebar-folded');
    await click('#sidebar [data-for="f1"]');
    await waitFor("!!document.querySelector('#sidebar .rd-chats-recent [data-session-id=\"f2\"]')?.getClientRects().length");

    // The history popout (Conversations on desktop): the same nesting, foldable there too.
    await click('#chat-history-toggle');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open[data-session-id=\"f4\"]')");
    const popout = await js(`[...document.querySelectorAll('#rd-history .rd-history-row')].map(r => r.querySelector('.rd-history-open')?.dataset.sessionId).filter(id => ['f1','f2','f3','f4'].includes(id))`);
    assert.deepEqual(popout, ['f1', 'f2', 'f4', 'f3'], 'the history popout nests them too');
    assert.ok(await js("document.querySelector('#rd-history .rd-history-open[data-session-id=\"f4\"]').closest('.rd-history-row').classList.contains('is-nested-chat')"), 'a nested row is marked');
    // David 2026-12-17: in the history list too, a parent's mark and title line up with every top-level row's. The rows
    // slide in one after another when the list opens (rd-tile-in), so measure once they have arrived.
    await js("Promise.all(document.getElementById('rd-history').getAnimations({ subtree: true }).filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))).then(() => true)");
    const histLine = await js(`(() => { const rows = [...document.querySelectorAll('#rd-history .rd-history-row:not(.is-nested-chat)')];
      const mark = r => r.querySelector('.model-mark').getBoundingClientRect().left, name = r => r.querySelector('.rd-history-name').getBoundingClientRect().left;
      const parent = rows.find(r => r.querySelector('.chat-family-fold')), plain = rows.find(r => !r.querySelector('.chat-family-fold'));
      return { parent: [mark(parent), name(parent)], plain: plain ? [mark(plain), name(plain)] : null }; })()`);
    assert.ok(histLine.plain, 'the fixture has a plain top-level chat: ' + JSON.stringify(histLine));
    // Measured unrounded, once the rows have arrived (mid-slide they differed by under a pixel and failed now and then).
    assert.ok(histLine.parent.every((v, i) => Math.abs(v - histLine.plain[i]) < 0.05), 'a parent chat lines up with a plain one in the history list: ' + JSON.stringify(histLine));
    await shot('desktop-history-nested');
    // S1: the Conversations list's rows (#sessions-list, behind the history button) nest the same way.
    const drawer = await js(`(() => Object.fromEntries([...document.querySelectorAll('#sessions-list .session-item')].filter(r => ['f1','f2','f3','f4'].includes(r.dataset.sessionId)).map(r => [r.dataset.sessionId, { margin: parseFloat(getComputedStyle(r).marginLeft), next: r.classList.contains('has-next-sibling'), overflow: getComputedStyle(r).overflow, elbow: getComputedStyle(r, '::before').content }])))()`);
    assert.equal(drawer.f2.margin, 18, 'a Conversations child is 18 px in: ' + JSON.stringify(drawer));
    assert.equal(drawer.f4.margin, 36);
    assert.ok(drawer.f2.next && drawer.f2.overflow === 'visible' && drawer.f2.elbow !== 'none', 'its elbow is drawn and not clipped: ' + JSON.stringify(drawer));
    // S1: a child sits 18 px deeper per level with an elbow, and a smaller, dimmer title.
    const nest = await js(`(() => Object.fromEntries(['f1','f2','f3','f4'].map(id => { const row = document.querySelector('#rd-history .rd-history-open[data-session-id="' + id + '"]').closest('.rd-history-row'); const cs = getComputedStyle(row); const name = row.querySelector('.rd-history-name');
      return [id, { margin: parseFloat(cs.marginLeft), next: row.classList.contains('has-next-sibling'), elbow: getComputedStyle(row, '::before').content, size: parseFloat(getComputedStyle(name).fontSize), color: getComputedStyle(name).color }]; })))()`);
    assert.equal(nest.f1.margin, 0, 'a top chat is not indented');
    assert.equal(nest.f2.margin, 18, 'a first-level child is 18 px in: ' + JSON.stringify(nest));
    assert.equal(nest.f4.margin, 36, 'a second-level child is 36 px in');
    assert.ok(nest.f2.next && !nest.f3.next && !nest.f4.next, 'only a child with a later sibling carries its line on: ' + JSON.stringify(nest));
    assert.ok(nest.f2.elbow !== 'none' && nest.f4.elbow !== 'none' && nest.f1.elbow === 'none', 'the elbow is drawn on children only');
    assert.ok(nest.f2.size === 13 && nest.f2.color !== nest.f1.color, 'a child title is 13 px and dimmer: ' + JSON.stringify(nest));
    await click('#rd-history [data-for="f2"]');
    await waitFor("!document.querySelector('#rd-history .rd-history-open[data-session-id=\"f4\"]')?.getClientRects().length");
    await click('#rd-history [data-for="f2"]');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open[data-session-id=\"f4\"]')?.getClientRects().length");
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('#rd-history.is-on')");

    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await js("localStorage.setItem('kairos:chat-rail', 'closed')");   // the click below opens it, with focus on the first row
      await openChat('f2');
      await waitFor(`!!document.querySelector(${q(toggleShown)})`);
      const caption = await js("[...document.querySelectorAll('#chat-messages .chat-family-caption')].map(n => n.textContent)");
      assert.ok(caption.some(t => t.startsWith('Brief from "Launch plan"')) && caption.some(t => t.includes('Report from "Mill pricing"')),
        'the brief and the report say which chat sent them: ' + JSON.stringify(caption));
      await click(toggleShown);
      await waitFor("!!document.querySelector('#chat-session-rail:not([hidden]) .csr-row[data-session-id=\"f4\"]')");
      await delay(500);   // the panel has slid in
      const rail = await box('#chat-side-panel'), mainBox = await box('#chat-main');
      assert.ok(rail.l >= mainBox.r - 1 && rail.r <= rail.W + 1 && Math.round(rail.w) === 360 && rail.t >= 0 && rail.b <= rail.H + 1,
        `${look}: the Session view is the shared panel beside the chat: ${JSON.stringify([rail, mainBox])}`);
      assert.equal(await js("document.getElementById('chat-side-panel').getAttribute('role')"), 'complementary');
      assert.equal(await js("document.querySelector('.chat-family-toggle').getAttribute('aria-expanded')"), 'true');
      const rows = await railRows();
      assert.deepEqual(rows.map(r => r.split(':').slice(0, 2).join(':')), ['f1:done', 'f2:done', 'f4:working'], `${look}: parent, this chat and its child with status: ${rows}`);
      assert.ok(await js("document.activeElement?.closest('.csr-row')?.dataset.sessionId === 'f1'"), `${look}: focus starts on the first row: ${await active()}`);
      await key('ArrowDown', 'ArrowDown', 40);
      assert.ok(await js("document.activeElement?.closest('.csr-row')?.dataset.sessionId === 'f4'"), `${look}: ArrowDown moves to the next chat: ${await active()}`);
      assert.ok(await js("!!document.querySelector('.csr-row[data-session-id=\"f4\"] .csr-stop') && !document.querySelector('.csr-row[data-session-id=\"f1\"] .csr-stop')"), 'Stop only on a running child');
      assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1")), 'no sideways scroll');
      await shot(`desktop-rail-${look}`);
      await key('Escape', 'Escape', 27);
      await waitFor("document.getElementById('chat-session-rail')?.hidden !== false");
      assert.ok(await js("document.activeElement?.classList.contains('chat-family-toggle')"), `${look}: Escape closes the rail and focus goes back to its button: ${await active()}`);
    }

    // Stop a running child from the rail, then jump to the parent: the rail follows the chat you are in.
    await click(toggleShown);
    await waitFor("!!document.querySelector('.csr-row[data-session-id=\"f4\"] .csr-stop')");
    const before = writes.length;
    await click('.csr-row[data-session-id="f4"] .csr-stop');
    await waitFor("document.querySelector('.csr-row[data-session-id=\"f4\"]')?.dataset.status === 'stopped'");
    assert.ok(writes.slice(before).some(w => w.path === '/api/chat/live/stop' && JSON.parse(w.body).session_id === 'f4'), 'Stop asks the server to stop that chat');
    assert.ok(await js("!document.querySelector('.csr-row[data-session-id=\"f4\"] .csr-stop')"), 'a stopped chat has no Stop');
    await click('.csr-row[data-session-id="f1"] .csr-open');
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 'f1'");
    await waitFor("document.querySelector('.csr-row.is-current')?.dataset.sessionId === 'f1'");
    const top = await railRows();
    assert.deepEqual(top.map(r => r.split(':')[0]), ['f1', 'f2', 'f4', 'f3'], 'on the top chat the rail lists its whole family: ' + top);
    const pad = Object.fromEntries(top.map(r => [r.split(':')[0], parseFloat(r.split(':')[2])]));
    assert.ok(pad.f4 > pad.f2 && pad.f2 === pad.f3, 'a grandchild sits a step further in: ' + top);
    assert.deepEqual(await js("[...document.querySelectorAll('#chat-session-rail .csr-label > :first-child')].map(n => n.textContent)"), ['Environment', 'Connectors', 'Chats in this session'],
      'the rail has its sections in one order in every chat');
    assert.equal(await js("document.querySelector('#chat-session-rail [data-rail-section=\"chats\"] .csr-label small').textContent"), 'Level 1 of 3');
    await click('#chat-side-panel .sp-close');
    await waitFor("document.getElementById('chat-session-rail')?.hidden !== false");

    // Deleting a parent asks what happens to the chats it started.
    await click('#chat-history-toggle');
    await waitFor("!!document.querySelector('#rd-history .rd-history-open[data-session-id=\"f1\"]')");
    await js("document.querySelector('#rd-history .rd-history-open[data-session-id=\"f1\"]').closest('.rd-history-row').querySelector('.rd-history-more').click()");
    await waitFor("[...document.querySelectorAll('.rd-conversation-menu-item')].some(b => b.textContent.includes('Delete'))");
    await js("[...document.querySelectorAll('.rd-conversation-menu-item')].find(b => b.textContent.includes('Delete')).click()");
    await waitFor("!!document.querySelector('.chat-family-delete-panel')");
    const choice = await js("[...document.querySelectorAll('.chat-family-delete-panel .modal-footer button')].map(b => b.textContent)");
    assert.deepEqual(choice, ['Cancel', 'Delete, keep its chats', 'Delete all 4'], 'three choices: ' + choice);
    assert.ok(await js("document.activeElement?.textContent === 'Delete, keep its chats'"), 'focus starts on the choice that keeps the chats');
    await shot('desktop-delete-choice');
    await js("document.querySelector('.chat-family-delete-panel .modal-footer button:nth-child(2)').click()");
    await waitFor("!document.querySelector('.chat-family-delete-panel')");
    await waitFor("!document.querySelector('#rd-history .rd-history-open[data-session-id=\"f1\"]')");
    assert.ok(await js("!document.querySelector('#rd-history .rd-history-open[data-session-id=\"f2\"]').closest('.rd-history-row').classList.contains('is-nested-chat')"),
      'its children became chats of their own');
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('#rd-history.is-on')");
    family.stop(); family.start();

    // -- phone ------------------------------------------------------------------------------------------------
    win.setContentSize(390, 844); await delay(600);
    await js("document.querySelectorAll('.toast').forEach(n => n.remove()), true");   // the delete's toast, from the desktop part
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await openChat('f2');
      await waitFor(`!!document.querySelector(${q(toggleShown)})`);
      const toggle = await box(toggleShown);
      assert.ok(toggle.w >= 44 && toggle.h >= 44, `${look}: the phone's button is a 44 px target: ${JSON.stringify(toggle)}`);
      await click(toggleShown);
      await waitFor("!!document.querySelector('#chat-side-panel.is-sheet:not([hidden]) .csr-row[data-session-id=\"f4\"]')");
      const sheet = await box('#chat-side-panel');
      assert.ok(sheet.l >= -1 && sheet.r <= sheet.W + 1 && Math.abs(sheet.b - sheet.H) <= 2 && sheet.t > 0, `${look}: a sheet from the bottom: ${JSON.stringify(sheet)}`);
      assert.equal(await js("document.getElementById('chat-side-panel').getAttribute('aria-modal')"), 'true');
      const targets = await js("[...document.querySelectorAll('#chat-side-panel button')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(); return [b.className, Math.round(r.width), Math.round(r.height)]; })");
      assert.ok(targets.every(([, w, h]) => w >= 44 && h >= 44), `${look}: every target in the sheet is 44 px: ${JSON.stringify(targets)}`);
      assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1 || document.getElementById('chat-session-rail').scrollWidth > document.getElementById('chat-session-rail').clientWidth + 1")), `${look}: no sideways scroll`);
      // Tab stays inside the sheet.
      const stops = await js("[...document.querySelectorAll('#chat-side-panel button')].filter(b => b.getClientRects().length).length");
      for (let i = 0; i < stops + 1; i++) await key('Tab', 'Tab', 9);
      assert.ok(await js("document.getElementById('chat-side-panel').contains(document.activeElement)"), `${look}: Tab stays in the sheet: ${await active()}`);
      await shot(`phone-rail-${look}`);
      await key('Escape', 'Escape', 27);
      await waitFor("document.getElementById('chat-session-rail')?.hidden !== false");
      assert.ok(await js("document.activeElement?.classList.contains('chat-family-toggle')"), `${look}: focus goes back to the button: ${await active()}`);
    }
    // A row jumps to its chat and closes the sheet.
    await click(toggleShown);
    await waitFor("!!document.querySelector('#chat-side-panel.is-sheet:not([hidden]) .csr-row[data-session-id=\"f1\"] .csr-open')");
    await click('.csr-row[data-session-id="f1"] .csr-open');
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 'f1'");
    assert.ok(await js("document.getElementById('chat-session-rail')?.hidden !== false && document.querySelector('.chat-side-backdrop')?.hidden !== false"), 'the sheet closes on a jump');
    // S1 on a phone: the Chats list nests a child 18 px in, with an elbow and a smaller title.
    await navigate('mobileLaunch', { mobilePage: 1 }); await delay(500);
    await waitFor("!!document.querySelector('.ms-history-row.is-nested-chat')");
    const phoneRows = await js(`(() => Object.fromEntries([...document.querySelectorAll('.ms-history-row')].filter(r => ['f1','f2','f3','f4'].includes(r.dataset.sessionId)).map(r => [r.dataset.sessionId, { margin: parseFloat(getComputedStyle(r).marginLeft), next: r.classList.contains('has-next-sibling'), elbow: getComputedStyle(r, '::before').content, overflow: getComputedStyle(r).overflow }])))()`);
    assert.equal(phoneRows.f1.margin, 0);
    assert.equal(phoneRows.f2.margin, 18, 'a phone child is 18 px in: ' + JSON.stringify(phoneRows));
    assert.ok(phoneRows.f2.next && !phoneRows.f3.next, 'the phone list carries the elbow on past a child with a later sibling');
    await shot('phone-chats-nested');
  } finally {
    family.stop();
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");   // as ui-smoke starts it
    await setTheme(startTheme);
  }
  console.log('PASS: nested chats (sidebar and history nesting and folding, the Session Rail beside the chat and as a phone sheet in Night and Parchment, keyboard and focus, Stop, jumping, the delete choice).');
};

module.exports.backend = backend;
