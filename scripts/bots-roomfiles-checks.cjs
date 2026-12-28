// Files on a room's messages (host feature bot_room_files; static/js/views/botsRoom.js). Run by ui-smoke behind
// --bots-roomfiles-only: off, the room's prompt bar offers no files; on, a picture and a file go with a message, show under it,
// open, and are listed in the side card's Shared; a message may be files alone.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const call = (path, method, body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' }, body: ${q(JSON.stringify(body || {}))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const restore = await isolateBotsCheck({ js, demoState }, { botsRooms: {}, botsDelegation: { assignments: [] }, botsRoom24: undefined });
  const before = demoState.hostFeatures;
  try {
    demoState.botsLive = true;
    win.setContentSize(1440, 940);
    const open = async on => {
      demoState.hostFeatures = { ...(before || {}), bots_redesign: true, bot_room_files: on };
      await win.loadURL(base);
      await waitFor("!!document.querySelector('.nc-cards') || document.documentElement.dataset.appMode === 'bots'");   // the second load comes back to Bots
      await js("document.documentElement.classList.add('electron-shell'); import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
      await waitFor("document.documentElement.dataset.appMode === 'bots'");
    };
    await open(false);
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const ids = demoState.botsCore.agents.slice(0, 2).map(a => a.id);
    const room = (await call('/api/bot-rooms', 'POST', { name: 'Orbit team', bot_ids: ids, default_responder: { kind: 'member', bot_id: ids[0] }, setup_done: true })).body;
    const goRoom = async () => { await navigate('botsRoom', { roomId: room.id }); await waitFor("!!document.querySelector('.bots-composer-host textarea')"); await delay(300); };
    const plus = async () => { await js("document.querySelector('.bots-composer-host .chat-plus-btn, .bots-composer-host [aria-label=\"Add\"], .bots-composer-host [aria-haspopup]').click(); true"); await delay(250); return js("[...document.querySelectorAll('[role=menuitem], .chat-plus-item')].filter(n => n.offsetParent).map(n => n.textContent).join('|')"); };
    await goRoom();
    assert.ok(!/Files/.test(await plus()), 'off: the room offers no files');
    assert.equal(await js("document.querySelector('.bots-composer-host input[type=file]')?.disabled"), true);

    await open(true); await goRoom();
    assert.match(await plus(), /Files/, 'on: the + menu offers files');
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true"); await delay(250);
    assert.equal(await js("[...document.querySelectorAll('.bots-composer-host [role=menuitem]')].filter(n => n.offsetParent).length"), 0, 'Escape closes the + menu');
    const store = (demoState.botsChat ||= { sessions: {}, counter: 0, turns: 0, failNext: null, uploads: false, nextUpload: null, log: [] });
    store.uploads = true;
    const attach = async (name, mime) => {
      store.nextUpload = { name, mime };
      const count = await js("document.querySelectorAll('.bots-composer-host .bots-staged').length");
      await js(`(() => { const i = document.querySelector('.bots-composer-host input[type=file]'), d = new DataTransfer(); d.items.add(new File(['x'], ${q(name)}, { type: ${q(mime)} })); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await waitFor(`document.querySelectorAll('.bots-composer-host .bots-staged.ready').length === ${count + 1}`);
    };
    const send = async () => { await js("document.querySelector('.bots-composer-host textarea').focus(); true"); win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' }); win.webContents.sendInputEvent({ type: 'char', keyCode: 'Return' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' }); };
    await attach('cover.png', 'image/png'); await attach('launch-facts.txt', 'text/plain');
    await js("(() => { const t = document.querySelector('.bots-composer-host textarea'); t.value = 'Here is the cover and the facts.'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await capture('bots-roomfiles-staged-night');
    await send();
    await waitFor("(() => { const i = document.querySelector('.bots-log .bots-gallery img'); return !!i && i.complete && i.naturalWidth > 0; })()");
    assert.match(await js("document.querySelector('.bots-log .bots-gallery img').getAttribute('src')"), new RegExp(`^/api/bot-rooms/${room.id}/files/`), "the picture comes from the room's own address");
    assert.match(await js("document.querySelector('.bots-log .bots-gallery').textContent"), /launch-facts\.txt/);
    await waitFor("document.querySelectorAll('.bots-composer-host .bots-staged').length === 0");
    await delay(700);
    for (const mode of ['night', 'parchment']) { await look(mode); await delay(350); await capture(`bots-roomfiles-sent-${mode}`); }
    await look('night');
    await js("document.querySelector('.bots-log .bots-gallery-image').click(); true"); await delay(600);
    assert.ok(await js("!!document.querySelector('.media-viewer, .mv-root, [role=dialog] img')"), 'the picture opens');
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true"); await delay(400);
    await attach('second.txt', 'text/plain'); await send();
    await waitFor("[...document.querySelectorAll('.bots-log .bots-gallery')].some(n => /second\\.txt/.test(n.textContent))");
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-log .bots-msg.user')].filter(n => /second\\.txt/.test(n.textContent)).map(n => n.querySelectorAll('.bots-msg-bubble').length)"), [0], 'a file sent without words has no empty bubble');
    assert.ok(await js("[...document.querySelectorAll('.bots-log .bots-msg-bubble')].every(n => n.textContent.trim())"), 'every bubble says something');
    await js("document.querySelector('#wt-bar .bv-panel-btn').click(); true"); await delay(700);
    await js("document.querySelector('.bv-side .bv-seg [data-view=\"shared\"]').click(); true"); await delay(500);
    const shared = await js("document.querySelector('.bv-side').textContent");
    for (const name of ['cover.png', 'launch-facts.txt', 'second.txt']) assert.ok(shared.includes(name), `Shared lists ${name}`);
    await capture('bots-roomfiles-shared-night');
    assert.deepEqual(await overflow(), []);
    store.uploads = false;
  } finally {
    demoState.hostFeatures = before;
    await restore();
  }
};
