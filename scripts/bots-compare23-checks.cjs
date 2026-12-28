// What the comparison of 2.3 with 2.4.0 by reading left to be seen in a window (F77): every step opens the place a person would
// open, presses it, reads what the server holds, and keeps a picture. The Studio track heads are in studio-checks.cjs, and a
// voice chat with a local and with an API model in chat-call-checks.cjs. Run by ui-smoke behind --bots-compare23-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-compare23-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const button = (host, label) => js(`(() => { const n = [...document.querySelectorAll(${q(host + ' button')})].find(b => b.textContent.trim().startsWith(${q(label)}) && b.offsetParent); if (!n) throw new Error('missing ' + ${q(label)}); n.click(); return true; })()`).then(() => delay(350));
  const MENU = "[...document.querySelectorAll('.bots-menu:not([data-closing])')].at(-1)";
  const pick = async label => {
    const find = `[...(${MENU}?.querySelectorAll('.bots-menu-row') || [])].find(n => n.querySelector('.bots-menu-row-label').textContent === ${q(label)})`;
    await waitFor(`!!${find}`); await js(`${find}.click(); true`); await delay(350);
  };
  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsRooms: {}, botsRoutines: undefined, botsAutomations: undefined, botsDelegation: undefined, botsRoomWork: undefined });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    win.setContentSize(1440, 940); await delay(400);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const core = demoState.botsCore;
    for (const [id, name, role] of [['b-pia', 'Pia', 'Designer'], ['b-milo', 'Milo', 'Research'], ['b-nora', 'Nora', 'Team lead']])
      core.agents.push({ ...core.agents[0], id, name, role, folders: [], status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");

    // -- Bots rows of the Settings window ---------------------------------------------------------------------------------
    for (const [section, tab] of [['bots', 'bots'], ['bot-voice', 'voice'], ['bot-usage', 'usage'], ['bot-housekeeping', 'usage'], ['bot-computers', 'computers']]) {
      await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('appearance')), true");
      // The window is built once and only hidden: its rows are there before it has opened again, and a press on one then would not be a person's.
      await waitFor("document.querySelectorAll('.modal-backdrop:not(.hidden) .settings-window .settings-nav-item').length > 20 && !!document.querySelector('.settings-nav-item.active[data-section=appearance]')");
      await click(`.settings-nav-item[data-section="${section}"]`);
      await waitFor(`document.documentElement.dataset.view === 'botsSettings' && document.querySelector('[role=tablist][aria-label="Bots settings"] [aria-selected="true"]')?.dataset.view === ${q(tab)} && !!document.querySelector('.bv-rest-col.bv-set > *')`, 15000);
      await delay(400);
      assert.equal(await js("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')"), false, section + ': the Settings window is closed');
      assert.equal(await js("(() => { const r = document.querySelector('.bv-rest-col.bv-set').getBoundingClientRect(), n = document.elementFromPoint(r.left + r.width / 2, r.top + 20); return !!n?.closest('.bv-rest, .bv-rest-col, #content'); })()"), true, section + ': the page is in front');
      if (section === 'bots') await capture('bots-compare23-settings');
      if (section !== 'bot-computers') await navigate('home');
    }
    // List density: a phone's list only, so its row is on a phone's page only.
    await navigate('botsSettings', { settingsView: 'bots' }); await waitFor("!!document.querySelector('[data-pref=density]')");
    assert.equal(await js("document.querySelector('[data-pref=density]').offsetParent"), null, 'no density row on the desktop, where it would do nothing');
    win.setContentSize(390, 844); await delay(500);
    assert.notEqual(await js("document.querySelector('[data-pref=density]').getClientRects().length"), 0, 'a phone has it');
    await js("document.querySelector('[data-pref=density]').scrollIntoView({ block: 'center' })"); await capture('bots-compare23-density-phone');
    win.setContentSize(1440, 940); await delay(500);

    // -- Automations with nothing due ---------------------------------------------------------------------------------------
    demoState.botsAutomations = { owning: true, seed: {} };
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title')");
    await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-icon[aria-label=\"More\"]')");
    await click('#rd-bots-popout .bl-icon[aria-label="More"]'); await waitFor(`${MENU}?.textContent.includes('Automations')`); await capture('bots-compare23-automations-row');
    await pick('Automations'); await waitFor("document.documentElement.dataset.view === 'botsAutomations'"); await delay(700); await capture('bots-compare23-automations');

    // -- A bot's conversations in Overview and setup: open, model, pin, archive, delete, select several ----------------------
    const make = async title => (await call('/api/agents/b-pia/threads', 'POST', { title })).body.id;
    const main = await make('Launch cover'), deck = await make('Pitch deck'), tiles = await make('Story tiles'), notes = await make('Old notes'), odds = await make('Odds and ends');
    const row = id => core.threads.find(t => t.id === id);
    if (!core.threads.some(t => t.agent_id === 'b-pia' && t.thread.main)) row(main).thread.main = true;
    const card = '[data-panel-card="conversations"]';
    const overview = async () => {
      await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title')");
      await navigate('botsShell', { agentId: 'b-pia', sessionId: main }); await waitFor("document.querySelector('.bv-convo-name')?.textContent === 'Launch cover'"); await delay(600);
      await js("(() => { const n = [...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(b => b.textContent.includes('Access')); if (!n) throw new Error('missing Access'); n.click(); return true; })()");
      const line = "[...document.querySelectorAll('.bots-access button')].find(b => b.textContent.includes('Overview and setup'))";
      await delay(700);
      if (!(await js(`!!${line}`))) await js("(() => { const n = [...document.querySelectorAll('.bots-access button, .bots-access summary')].find(b => /Everything else/.test(b.textContent)); if (!n) throw new Error('missing Everything else'); n.click(); return true; })()");
      await waitFor(`!!${line}`); await js(`${line}.click(); true`); await waitFor(`!!document.querySelector('${card} .bots-conv-row')`); await delay(400);
    };
    const all = async () => { if (await js(`[...document.querySelectorAll('${card} .bots-conv-foot button')].some(b => /^Show \\d/.test(b.textContent.trim()))`)) await button(`${card} .bots-conv-foot`, 'Show '); };
    const options = async id => { await all(); await click(`${card} [data-thread="${id}"] .bots-icon-btn`); await waitFor(`!!${MENU}`); };
    const until = async (test, what) => { for (let n = 0; n < 60 && !test(); n++) await delay(50); assert.ok(test(), what); await delay(350); };
    await overview(); await all();
    await js(`document.querySelector('${card}').scrollIntoView({ block: 'center' })`); await capture('bots-compare23-conversations');
    assert.equal(await js(`document.querySelectorAll('${card} .bots-conv-row').length`), 5, 'every conversation is there');
    await options(deck); await capture('bots-compare23-conversation-options'); await pick('Pin'); await until(() => row(deck).thread.pinned === true, 'pinned');
    await options(tiles); await pick('Archive'); await until(() => !!row(tiles).thread.archived_at, 'archived');
    await button(card, 'Archived (1)'); await click(`${card} [data-thread="${tiles}"] .bots-icon-btn`); await pick('Unarchive'); await until(() => !row(tiles).thread.archived_at, 'back from the archive');
    await options(deck); await pick('Model: follows bot'); await waitFor("!!document.querySelector('.bots-dialog-footer')"); await delay(300); await capture('bots-compare23-conversation-model');
    await js("[...document.querySelectorAll('.bots-dialog-footer button')].some(b => b.textContent.trim() === 'Save model') || (() => { throw new Error('missing Save model'); })()");
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.bots-dialog-footer')?.closest('dialog')?.close?.(); true"); await delay(500);
    if (await js("!!document.querySelector('.bots-dialog-footer')")) { await overview(); }
    const confirm = async label => { const n = `[...document.querySelectorAll('.confirm-panel button, dialog[open] button, [role=alertdialog] button')].filter(b => b.textContent.trim() === ${q(label)} && b.offsetParent).at(-1)`; await waitFor(`!!${n}`); await js(`${n}.click(); true`); await delay(500); };
    await options(odds); await pick('Delete'); await confirm('Delete'); await until(() => !row(odds), 'deleted');
    await all(); await button(card, 'Select'); await all();
    for (const id of [tiles, notes]) { await click(`${card} [data-thread="${id}"] input[type=checkbox]`); await delay(150); }
    assert.match(await text(`${card} .bots-conv-bulk`), /Delete \(2\)/); await js(`document.querySelector('${card} .bots-conv-bulk').scrollIntoView({ block: 'center' })`); await capture('bots-compare23-conversations-selected');
    await button(`${card} .bots-conv-bulk`, 'Delete (2)'); await confirm('Delete'); await until(() => !row(tiles) && !row(notes), 'both deleted'); assert.ok(row(main) && row(deck), 'and no other');

    // -- A room's Work card: hand a job to another bot, send notes, compare versions -------------------------------------------
    const room = (await call('/api/bot-rooms', 'POST', { name: 'Orbit team', bot_ids: ['b-nora', 'b-pia', 'b-milo'], default_responder: { kind: 'member', bot_id: 'b-nora' }, setup_done: true })).body;
    demoState.botsRooms.listRooms = true; demoState.botsDelegation = { assignments: [] };
    const rev = n => ({ n, url: `/api/bot-assignments/as-cover/files/${n}?path=cover.png`, changed: n > 1 ? 'Bigger title' : null });
    demoState.botsRoomWork = { calls: [], candidates: [{ bot_id: 'b-milo', name: 'Milo', state: 'available' }, { bot_id: 'b-kai', name: 'Kai', state: 'working' }, { bot_id: 'b-nora', name: 'Nora', state: 'restricted', reason: 'Not on the asking bot\'s Peers list' }],
      view: { room_id: room.id, unread: 0, quiet: null, takeover: { active: false, held_by_takeover: [], since: null }, jobs: [{ root_id: 'as-job', cost: null, brief_receipts: [], assignments: [
        { id: 'as-cover', title: 'Draw the cover', assignee_bot_id: 'b-pia', state: 'review', generation: 0, blocked: null, due_at: null, status: 'reviewing', review_state: 'awaiting_person',
          files: [{ name: 'cover.png', path: 'cover.png', revision: 2, url: '/x', revisions: [rev(1), rev(2)] }], notes: 1, declined: 0, partial: false, options: { reassign: true, finish_partial: false } }] }] } };
    const sent = tail => demoState.botsRoomWork.calls.filter(c => c.route === '/api/bot-assignments/as-cover/' + tail);
    await navigate('botsRoom', { roomId: room.id }); await waitFor("!!document.querySelector('#wt-bar .bv-panel-btn')");
    await click('#wt-bar .bv-panel-btn'); await delay(800); await waitFor("!document.querySelector('.bv-side .bv-seg [data-view=\"work\"]')?.hidden");
    await click('.bv-side .bv-seg [data-view="work"]'); await waitFor("!!document.querySelector('.bv-work-card')"); await capture('bots-compare23-room-work');
    assert.deepEqual(await js("[...document.querySelectorAll('.bv-work-rev')].map(n => [n.textContent, n.getAttribute('href')])"),
      [['Version 1', rev(1).url], ['Version 2Bigger title', rev(2).url]], 'both versions open, and the newer says what changed');
    await js("(() => { const n = document.querySelector('.bv-work-note'); n.value = 'Make the title bigger'; return true; })()");
    await button('.bv-work-card', 'Send notes'); assert.deepEqual(sent('review').map(c => c.body), [{ verdict: 'feedback', text: 'Make the title bigger' }], 'the notes went to the bot');
    await waitFor("!!document.querySelector('.bv-work-card .bv-actions')");
    // A list that cannot be read is told, and opens nothing.
    await js("(() => { const real = window.fetch; window.fetch = (path, init) => { if (!String(path).includes('/candidates')) return real(path, init); window.fetch = real; return Promise.resolve(new Response('{\"detail\":\"no\"}', { status: 503 })); }; return true; })()");
    await button('.bv-work-card', 'Reassign'); await waitFor("[...document.querySelectorAll('#toast-host .toast.error')].some(n => /list of bots could not be read/.test(n.textContent))"); assert.equal(await js(`!!${MENU}`), false);
    await js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()); true");
    await button('.bv-work-card', 'Reassign'); await waitFor(`!!${MENU}`); assert.deepEqual(sent('reassign'), [], 'nothing moves before a bot is chosen'); await capture('bots-compare23-room-reassign');
    assert.deepEqual(await js(`[...${MENU}.querySelectorAll('.bots-menu-row')].map(n => [n.querySelector('.bots-menu-row-label').textContent, !!n.disabled])`), [['Milo', false], ['Kai', false], ['Nora', true]]);
    assert.match(await js(`${MENU}.textContent`), /Not on the asking bot's Peers list/, 'one that cannot take it says why');
    assert.deepEqual(await js(`[...${MENU}.querySelectorAll('.bots-menu-row-label, .bots-menu-meta')].filter(n => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > ${MENU}.getBoundingClientRect().right).map(n => n.textContent)`), [], 'a long reason cuts neither itself nor the name');
    assert.equal(await js(`new Set([...${MENU}.querySelectorAll('.bots-menu-meta')].map(n => Math.round(n.getBoundingClientRect().right))).size`), 1, 'the states stand in one line at the right');
    await pick('Kai'); assert.deepEqual(sent('reassign').map(c => c.body), [{ to_bot_id: 'b-kai' }], 'it goes to the one chosen');
    assert.deepEqual(await overflow(), [], 'nothing overflows');
  } finally {
    await js("document.documentElement.classList.remove('electron-shell'); true").catch(() => {});
    await restore();
  }
};
