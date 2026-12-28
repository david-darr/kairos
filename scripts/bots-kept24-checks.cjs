// What 2.3 could do on the Bots pages, still in reach on the 2.4.0 ones (F102): every step opens the menu a person would open and
// presses the row, then reads what the server holds, so none of it can lose its place again. Run by ui-smoke behind
// --bots-kept24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-kept24-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const chatBackend = require('./fixtures/bots-chat-backend.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow, liveRuns, liveBroadcast, liveChange, liveFinish }) => {
  const q = JSON.stringify;
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const MENU = "[...document.querySelectorAll('.bots-menu:not([data-closing])')].at(-1)";
  const labels = () => js(`[...(${MENU}?.querySelectorAll('.bots-menu-row-label') || [])].map(n => n.textContent)`);
  const headed = text => waitFor(`${MENU}?.querySelector('.bots-menu-label')?.textContent === ${q(text)}`);
  const whole = async () => assert.deepEqual(await js(`[...${MENU}.querySelectorAll('.bots-menu-row-label')].filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.textContent)`), [], 'every row of the menu is read whole');
  const has = label => waitFor(`[...(${MENU}?.querySelectorAll('.bots-menu-row') || [])].some(n => n.querySelector('.bots-menu-row-label').textContent === ${q(label)})`);
  const pick = async label => {
    await has(label);
    await js(`[...${MENU}.querySelectorAll('.bots-menu-row')].find(n => n.querySelector('.bots-menu-row-label').textContent === ${q(label)}).click(); true`);
    await delay(300);
  };
  const right = (find, what) => js(`(() => { const n = ${find}; if (!n) throw new Error('missing ' + ${q(what)}); const r = n.getBoundingClientRect();
    n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 30, clientY: r.top + 10 })); return true; })()`).then(() => delay(250));
  const rightRow = label => right(`[...${MENU}.querySelectorAll('.bots-menu-row')].find(n => n.querySelector('.bots-menu-row-label').textContent === ${q(label)})`, label);
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true").then(() => delay(300));
  const name = async text => {   // the one name field
    await waitFor("!!document.querySelector('.bots-room-dialog .bots-name-form input')");
    await js(`(() => { const f = document.querySelector('.bots-name-form'), i = f.querySelector('input'); i.value = ${q(text)}; f.requestSubmit(); return true; })()`);
    await waitFor("!document.querySelector('.bots-name-form')"); await delay(400);
  };
  const yes = async label => {   // Kairos's own question
    await waitFor(`[...document.querySelectorAll('button')].some(n => n.textContent.trim() === ${q(label)} && !n.closest('.bots-menu') && n.offsetParent)`);
    await js(`[...document.querySelectorAll('button')].filter(n => n.textContent.trim() === ${q(label)} && !n.closest('.bots-menu') && n.offsetParent).at(-1).click(); true`);
    await delay(500);
  };
  const store = () => chatBackend.latest;
  chatBackend.hooks.live = {
    start(sid, turnId, prompt) {
      liveRuns[sid] = { turnId, sessionTitle: 'Chat', prompt, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: sid, run: structuredClone(liveRuns[sid]) });
    },
    finish(sid, status) { liveFinish(sid, status); },
    text: sid => liveRuns[sid]?.text || '',
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsRooms: {}, botsRoutines: undefined, botsAutomations: undefined });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    win.setContentSize(1440, 940); await delay(400);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const core = demoState.botsCore;
    for (const [id, title, role, needs] of [['b-pia', 'Pia', 'Designer', 2], ['b-milo', 'Milo', 'Research', 0]])
      core.agents.push({ ...core.agents[0], id, name: title, role, folders: [], status: 'idle', needs_you: needs, enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    const make = async title => (await call('/api/agents/b-pia/threads', 'POST', { title })).body.id;
    const main = await make('Launch cover'), deck = await make('Pitch deck'), tiles = await make('Story tiles');
    const row = id => core.threads.find(t => t.id === id);
    if (!core.threads.some(t => t.agent_id === 'b-pia' && t.thread.main)) row(main).thread.main = true;
    store().root();
    for (const id of [main, deck, tiles]) store().seed(id, [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi. What shall we make?' }]);

    // -- A bot's conversations ----------------------------------------------------------------------------------------
    await navigate('botsShell', { agentId: 'b-pia', sessionId: main });
    await waitFor("document.querySelector('.bv-convo-name')?.textContent === 'Launch cover' && document.querySelectorAll('.bots-log .bots-msg').length >= 2");
    const convos = async () => { await click('.bv-convo'); await has('New chat'); };
    // Words not sent yet stay with their conversation.
    const box = "document.querySelector('.bv-chat #chat-input')", inConvo = title => waitFor(`document.querySelector('.bv-convo-name')?.textContent === ${q(title)} && !!${box}`).then(() => delay(400));
    await js(`(() => { const n = ${box}; n.value = 'Keep my unsent words'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await convos(); await pick('Pitch deck'); await inConvo('Pitch deck');
    assert.equal(await js(`${box}.value`), '', 'another conversation has its own empty prompt');
    await convos(); await pick('Launch cover'); await inConvo('Launch cover');
    assert.equal(await js(`${box}.value`), 'Keep my unsent words', 'and the words are back with the first one');
    await js(`(() => { const n = ${box}; n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await convos(); await capture('bots-kept24-conversations');
    await rightRow('Pitch deck'); await headed('Pitch deck'); await whole(); await capture('bots-kept24-conversation-menu');
    assert.deepEqual(await labels(), ['Rename', 'Pin', 'Mark as unread', 'Snooze', 'Move to folder', 'Copy link', 'Make main conversation', 'Archive', 'Delete']);
    await pick('Rename'); await name('Investor deck');
    assert.equal(row(deck).title, 'Investor deck', 'renamed on the server');
    await convos(); await rightRow('Investor deck'); await pick('Pin'); assert.equal(row(deck).thread.pinned, true);
    await convos(); await rightRow('Investor deck'); await pick('Mark as unread'); assert.equal(row(deck).thread.unread, true);
    await convos(); await rightRow('Investor deck'); await pick('Unpin'); assert.equal(row(deck).thread.pinned, false);
    // Snooze: it leaves the list, and comes back from Snoozed.
    await convos(); await rightRow('Story tiles'); await pick('Snooze'); await headed('Snooze'); await pick('Tomorrow morning');
    assert.ok(row(tiles).thread.snoozed_until > Date.now() / 1000);
    await convos(); assert.ok(!(await labels()).includes('Story tiles'), 'a snoozed one is not in the list');
    await pick('Snoozed'); await headed('Snoozed'); await rightRow('Story tiles'); await pick('Stop snoozing'); assert.equal(row(tiles).thread.snoozed_until, null);
    // Folders: make one while moving, rename it, and see the row under its heading.
    await convos(); await rightRow('Story tiles'); await pick('Move to folder'); await headed('Move to folder'); await pick('New folder'); await name('Launch');
    const folder = core.agents.find(a => a.id === 'b-pia').folders[0];
    assert.equal(folder?.name, 'Launch'); assert.equal(row(tiles).thread.folder_id, folder.id, 'the conversation went into its new folder');
    await convos(); assert.ok(await js(`[...${MENU}.querySelectorAll('.bots-menu-label')].some(n => n.textContent === 'Launch')`), 'the folder is a heading in the list');
    await capture('bots-kept24-folders');
    await pick('Folders'); await headed('Folders'); await pick('Launch'); await headed('Launch'); await pick('Rename'); await name('Launch week');
    assert.equal(core.agents.find(a => a.id === 'b-pia').folders[0].name, 'Launch week');
    // The open one, from "This conversation"; the main one says why it stays; then another is made the main one.
    await convos(); await pick('This conversation'); await headed('Launch cover');
    assert.ok(!(await labels()).includes('Archive')); assert.match(await js(`${MENU}.textContent`), /cannot be archived or deleted/); await escape();
    await convos(); await rightRow('Investor deck'); await pick('Make main conversation');
    assert.equal(row(deck).thread.main, true); assert.equal(row(main).thread.main, false);
    // The link names the bot and the conversation.
    await js("window.__copied = ''; navigator.clipboard.writeText = async text => { window.__copied = text; }; true");
    await convos(); await rightRow('Story tiles'); await pick('Copy link');
    assert.ok((await js('window.__copied')).includes(tiles), 'the link holds the conversation');
    // Archive: the bug of 2.4.0-beta. It is in Archived with its name, and comes back.
    await convos(); await rightRow('Story tiles'); await pick('Archive'); assert.ok(row(tiles).thread.archived_at);
    await convos(); assert.ok(!(await labels()).includes('Story tiles'), 'an archived one is not in the open list');
    await pick('Archived'); await headed('Archived'); assert.deepEqual(await labels(), ['Story tiles']); await capture('bots-kept24-archived');
    await pick('Story tiles'); await waitFor("document.querySelector('.bv-convo-name')?.textContent === 'Story tiles'");
    assert.equal(row(tiles).thread.archived_at, null, 'opening it brings it back');
    // Archiving the open one opens another in its place; so does Delete.
    await convos(); await pick('This conversation'); await headed('Story tiles'); await pick('Delete'); await yes('Delete');
    await waitFor("document.querySelector('.bv-convo-name')?.textContent !== 'Story tiles'");
    assert.equal(row(tiles), undefined, 'deleted');

    // -- The chat: More, the context chip and the limit notice ------------------------------------------------------------
    await navigate('botsShell', { agentId: 'b-pia', sessionId: main });
    await waitFor("document.querySelector('.bv-convo-name')?.textContent === 'Launch cover' && !!document.querySelector('.bots-log .bots-msg')");
    const more = async () => { await click('#wt-bar .bv-tools [aria-label="More"]'); await has('Export'); };
    await more(); await whole(); await capture('bots-kept24-more');
    for (const label of ['Export', 'Export as JSON', 'Share with this Kairos']) assert.ok((await labels()).includes(label), 'More has ' + label);
    await js("window.__saved = ''; const u = URL.createObjectURL.bind(URL); URL.createObjectURL = blob => { blob.text().then(t => { window.__saved = t; }); return u(blob); }; true");
    await pick('Export as JSON'); await waitFor("window.__saved.includes('\"messages\"')"); JSON.parse(await js('window.__saved'));
    await more(); await pick('Share with this Kairos'); await waitFor("/Shared with everyone on this Kairos/.test(document.body.textContent)");
    assert.equal(await js("document.querySelector('.usage-ring-ctx-chip')?.hidden"), true, 'no chip while there is room');
    store().root().sessions[main].context = 84;
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title')");
    await navigate('botsShell', { agentId: 'b-pia', sessionId: main });
    await waitFor("document.querySelector('.usage-ring-ctx-chip')?.hidden === false");
    assert.match(await js("document.querySelector('.usage-ring-ctx-chip').textContent"), /Context\s*84%/);
    assert.equal(await js("document.querySelector('.bots-context-pill').offsetParent"), null, 'no second line about it');
    await capture('bots-kept24-context');
    await click('.usage-ring-ctx-chip'); await headed('Context 84% full'); await pick('Compact now');
    await waitFor("document.querySelector('.usage-ring-ctx-chip')?.hidden === true");
    assert.equal(store().root().sessions[main].context, 12, 'the conversation was compacted');
    assert.equal(await js("document.querySelector('.bots-limit-continue')"), null, 'no limit notice before a limit stopped it');
    // A limit stops the reply: the way on stands in the conversation, above the prompt bar, and covers nothing.
    // The account's own reading says so too (Claude at 92%): without one the page only says that the model is busy.
    demoState.botsAutomations = { owning: true, seed: { a: 'b-pia', b: 'b-milo' } };
    store().seed(main, [{ role: 'user', content: 'Make cover 5' }, { role: 'assistant', content: '', status: 'failed', failure_kind: 'rate_limited' }]);
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title')");
    await navigate('botsShell', { agentId: 'b-pia', sessionId: main });
    await waitFor("!!document.querySelector('.bots-inline-cards .bots-limit-continue')"); await delay(500);
    await capture('bots-kept24-limit');
    assert.ok(await js("document.querySelector('.bots-limit-continue').getBoundingClientRect().bottom <= document.querySelector('.bots-composer-host').getBoundingClientRect().top + 1"), 'it is above the prompt bar');
    assert.deepEqual(await overflow(), [], 'the notice overflows nothing');
    const before = demoState.botsAutomations.routines.length;
    await click('.bots-limit-continue'); await waitFor("/It will pick this up after the reset/.test(document.body.textContent)");
    assert.equal(demoState.botsAutomations.routines.length, before + 1, 'one routine waits for the reset');
    assert.deepEqual([demoState.botsAutomations.routines.at(-1).agent_id, demoState.botsAutomations.routines.at(-1).schedule.kind], ['b-pia', 'limit_reset']);

    // -- The Bots list ----------------------------------------------------------------------------------------------------
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title')");
    // navigate() opened the list and kept it open. Keep open off, the Bots row closes it and opens it again, then on again.
    const kept = () => js("document.querySelector('#rd-bots-popout .bl-keep').getAttribute('aria-pressed')");
    await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-keep')");
    if (await kept() === 'true') await click('#rd-bots-popout .bl-keep');
    await click('#rd-primary .rd-bots-row'); await waitFor("!document.querySelector('#rd-bots-popout')");
    await click('#rd-primary .rd-bots-row'); await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-bot[data-agent-id=\"b-pia\"]')");
    assert.equal(await kept(), 'false'); await click('#rd-bots-popout .bl-keep'); assert.equal(await kept(), 'true', 'it stays while bots open');
    // Find lists conversations by their title too, and opens the one pressed.
    const find = async text => { await js(`(() => { const f = document.querySelector('#rd-bots-popout .bl-find-input'); f.value = ${q(text)}; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); };
    const hit = "[...document.querySelectorAll('#rd-bots-popout .bl-body .bl-row')].find(n => n.getAttribute('aria-label')?.startsWith('Launch cover, '))";
    await find('launch cov'); await waitFor(`!!${hit}`); await js(`${hit}.click(); true`);
    await waitFor("document.documentElement.dataset.view === 'botsShell' && document.querySelector('.bv-convo-name')?.textContent === 'Launch cover'");
    if (await js("!!document.querySelector('#rd-bots-popout .bl-find-input')?.value")) await find('');
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title') && !!document.querySelector('#rd-bots-popout.is-on .bl-bot[data-agent-id=\"b-pia\"]')"); await delay(400);
    const bot = id => right(`document.querySelector('#rd-bots-popout .bl-bot[data-agent-id=${q(id)}]')`, id);
    await bot('b-pia'); await headed('Pia'); await whole(); await capture('bots-kept24-bot-menu');
    assert.deepEqual(await labels(), ['Open', 'Pin', 'New conversation', 'New folder', 'Settings']);
    await pick('Pin'); await waitFor("!!document.querySelector('#rd-bots-popout .bl-pins .bl-pin[data-agent-id=\"b-pia\"]')");
    assert.ok(core.pins.includes('b-pia'), 'pinned on the server');
    // As drawn (F105, board Pins-six): a 34 px face in a 64 px tile, and what waits for you is its number, never a gold dot.
    const face = await js("(() => { const n = document.querySelector('#rd-bots-popout .bl-pin[data-agent-id=\"b-pia\"]'), f = n.querySelector('.bl-face'); return { tile: n.offsetHeight, face: f.offsetWidth, number: f.querySelector('.bl-count')?.textContent || '', dot: !!n.querySelector('.bl-dot.is-needs') }; })()");
    assert.deepEqual([face.tile, face.face, face.dot], [64, 34, false]); assert.equal(face.number, '2', 'the number that waits for you');
    assert.equal(await js("document.querySelectorAll('#rd-bots-popout .bl-bot[data-agent-id=\"b-pia\"]').length"), 1, 'a pinned bot shows once');
    await capture('bots-kept24-pinned');
    // Both switches of Settings > Bots > Pins change what is drawn.
    const pref = (key, value) => js(`import('/static/js/botsPrefs.js').then(m => { m.setPref(${q(key)}, ${q(value)}); return true; })`).then(() => delay(250));
    await pref('pins', 'false'); assert.ok(!(await exists('#rd-bots-popout .bl-pins')) && await exists('#rd-bots-popout .bl-body [aria-label="Pinned bots"] .bl-bot'), 'Pinned circles off: an ordinary row');
    await pref('universalPins', 'true'); assert.ok(await exists('#rd-bots-popout .bl-pins-fixed:not([hidden]) .bl-bot[data-agent-id="b-pia"]') && !(await exists('#rd-bots-popout .bl-body .bl-bot[data-agent-id="b-pia"]')), 'Universal pins on: outside the part that scrolls');
    await capture('bots-kept24-universal');
    await pref('universalPins', 'false'); await pref('pins', 'true');
    // The person's own order of pins: Alt and an arrow key as in 2.3, or one dragged onto another; kept on this device.
    await bot('b-milo'); await pick('Pin'); await waitFor("document.querySelectorAll('#rd-bots-popout .bl-pin').length === 2");
    const order = () => js("[...document.querySelectorAll('#rd-bots-popout .bl-pin')].map(n => n.dataset.agentId)");
    const first = await order();
    await js(`document.querySelector('#rd-bots-popout .bl-pin[data-agent-id=${q(first[0])}]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true })); true`);
    assert.deepEqual(await order(), [...first].reverse(), 'Alt and an arrow moved it');
    assert.equal(await js('document.activeElement.dataset.agentId'), first[0], 'it keeps the focus');
    await js(`(() => { const [a, b] = document.querySelectorAll('#rd-bots-popout .bl-pin'), data = new DataTransfer();
      a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
      b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
      b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })); return true; })()`);
    assert.deepEqual(await order(), first, 'dragged back');
    assert.deepEqual(await js("Object.entries(localStorage).filter(([k]) => /bots/i.test(k)).map(([, v]) => { try { return JSON.parse(v).pinnedOrder; } catch { return null; } }).find(v => v?.length)"), first, 'kept on this device');
    for (const mode of ['parchment', 'night']) { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${mode === 'night' ? "'night'" : "'default'"} }))`); await delay(400); await capture('bots-kept24-pinned-two-' + mode); }
    await bot('b-milo'); await pick('Unpin');
    await bot('b-pia'); await pick('Unpin'); await waitFor("!document.querySelector('#rd-bots-popout [aria-label=\"Pinned bots\"]')");
    await bot('b-milo'); await pick('New folder'); await name('Sources'); assert.equal(core.agents.find(a => a.id === 'b-milo').folders[0]?.name, 'Sources');
    await bot('b-milo'); await pick('New conversation'); await waitFor("document.documentElement.dataset.botsAgent === 'b-milo'");
    await bot('b-pia'); await pick('Settings'); await waitFor("document.documentElement.dataset.botsAgent === 'b-pia' && !!document.querySelector('.bots-access')");
    // Its conversations as a card, with choosing several and a model for each: Access > Overview and setup.
    await js("[...document.querySelectorAll('.bots-access button')].find(n => /^Overview and setup/.test(n.textContent.trim())).click(); true");
    await waitFor("!!document.querySelector('[data-panel-card=\"conversations\"]')"); await delay(500);
    await capture('bots-kept24-overview-conversations');
    // Automations has its own way in, with or without a routine due.
    await click('#rd-bots-popout .bl-icon[aria-label="More"]'); await pick('Automations'); await waitFor("document.documentElement.dataset.view === 'botsAutomations'");
    // Kip: no offer while he is here; when his record is gone, one press brings him back.
    const kip = async () => { await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); true"); await delay(700); await click('#rd-bots-popout .bl-icon[aria-label="More"]'); await has('Manage bots'); return (await labels()).includes('Bring back Kip'); };
    const here = !!(await call('/api/front-desk/state')).body.bot_id;
    if (!here) { assert.equal(await kip(), true, 'Kip is missing: More offers him back'); await capture('bots-kept24-bring-back-kip'); await pick('Bring back Kip'); await waitFor("fetch('/api/front-desk/state').then(r => r.json()).then(s => !!s.bot_id)"); }
    assert.equal(await kip(), false, 'Kip is here: no offer'); await escape();
    assert.equal(here, false, 'this check starts without Kip, so the offer was seen');

    // -- Bots settings: list density is offered only where it does something, a phone's list -----------------------------
    await navigate('botsSettings'); await waitFor("!!document.querySelector('[data-pref=\"density\"]')");
    const density = () => js("getComputedStyle(document.querySelector('[data-pref=\"density\"]')).display !== 'none'");
    assert.equal(await density(), false, 'no density row on the desktop');
    win.setContentSize(420, 900); await delay(700); await waitFor("!!document.querySelector('[data-pref=\"density\"]')");
    assert.equal(await density(), true, 'a phone keeps it');
    win.setContentSize(1440, 940); await delay(600);

    // -- A room -------------------------------------------------------------------------------------------------------------
    const room = (await call('/api/bot-rooms', 'POST', { name: 'Orbit team', bot_ids: ['b-pia', 'b-milo'], default_responder: { kind: 'member', bot_id: 'b-pia' }, setup_done: true })).body;
    const second = (await call(`/api/bot-rooms/${room.id}/threads`, 'POST', { title: 'Second idea' })).body;
    await navigate('botsRoom', { roomId: room.id });
    await waitFor("!!document.querySelector('.bv-room .bv-convo')"); await delay(700);
    const project = async () => { await click('.bv-room .bv-convo'); await has('New conversation'); };
    await project(); await rightRow('Second idea'); await headed('Second idea'); await capture('bots-kept24-room-conversation'); await pick('Rename'); await name('Second try');
    const threads = () => demoState.botsRooms.rooms.find(r => r.id === room.id).threads;
    assert.equal(threads().find(t => t.id === second.id).title, 'Second try');
    await project(); await rightRow('Second try'); await pick('Delete'); await yes('Delete conversation');
    assert.deepEqual(threads().map(t => t.id), [room.threads[0].id]);
    await project(); await pick('This conversation');
    assert.ok(await js(`[...${MENU}.querySelectorAll('.bots-menu-row')].find(n => n.textContent.includes('Delete')).disabled`), 'the only one stays'); await escape();
    // Two bots at work in two conversations would be stopped apart: one row for each that works, none for who does not.
    await call(`/api/bot-rooms/${room.id}/messages`, 'POST', { text: 'Look into this [slow]', send_id: 'kept24-0001', thread_id: room.threads[0].id });
    await waitFor("fetch('/api/bot-rooms/" + room.id + "').then(r => r.json()).then(r => (r.room || r).members.some(m => m.working))");
    // The message did not come from this page, and this stand-in has no live room events, so the page hears of it when it reads the
    // room again, every five seconds. (Outdated check, corrected: it gave the page 1.2 seconds.)
    await waitFor("/Pia is working/.test(document.querySelector('#content').textContent)", 9000);
    const roomMore = async () => { await click('#wt-bar .bv-tools [aria-label="More"]'); await has('Room settings'); };
    await roomMore(); await capture('bots-kept24-room-stop');
    assert.deepEqual((await labels()).filter(l => l.startsWith('Stop')), ['Stop Pia'], 'only the one at work');
    await pick('Stop Pia'); assert.deepEqual(Object.keys(demoState.botsRooms.working), [], 'it stopped');
    await delay(1200); await roomMore(); assert.ok(!(await labels()).some(l => l.startsWith('Stop')), 'nothing left to stop'); await escape();
    // A page left as soon as it opens takes its buttons with it: the title bar never has two pages' buttons.
    await js(`Promise.all([import('/static/js/botsFrame.js')]).then(([frame]) => { const tools = document.createElement('span'), slot = document.createElement('span'); tools.className = 'zz-left'; document.body.append(slot);
      frame.hostTools(tools, slot)(); return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => { slot.remove(); done(true); }))); })`);
    assert.equal(await js("document.querySelectorAll('.zz-left').length"), 0, 'the buttons of a page that is gone do not come back');
    await navigate('home'); await navigate('botsRoom', { roomId: room.id }); await waitFor("!!document.querySelector('.bv-room .bv-convo')"); await delay(600);
    assert.equal(await js("document.querySelectorAll('#wt-bar .bl-tools').length"), 1, 'one set of buttons in the title bar');
  } finally {
    await js("document.documentElement.classList.remove('electron-shell'); true").catch(() => {});
    await restore();
  }
};
