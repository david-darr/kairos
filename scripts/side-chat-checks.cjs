// Two chats side by side in one tab (static/js/sideChat.js), drawn as twins (David, 2026-12-22: "a basic congruent
// visual"). Run: node scripts/run-electron-test.cjs ui-smoke --side-chat-only
// Checked in both looks: the second chat's title, icons, messages, prompt bar and the row under it have the main chat's
// sizes and sit on its lines; half the width each; the permissions menu and the model menu open inside the window and give
// focus back, and save on the second chat; Send turns gold with text and is Stop while a reply runs; nothing overlaps at 1040 px or in the
// desktop app, where the second chat starts right under the window's bar. Pictures: SIDE_CHAT_SHOTS (default data/ui-review/side-chat).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, writes, root }) => {
  const out = process.env.SIDE_CHAT_SHOTS || path.join(root, 'data', 'ui-review', 'side-chat');
  fs.mkdirSync(out, { recursive: true });
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${mode}' })).then(() => true)`);
  const S = '.side-chat ';
  const box = q => js(`(() => { const n = document.querySelector(${JSON.stringify(q)}), r = n.getBoundingClientRect(), c = getComputedStyle(n); return { x: r.x, y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: r.right, font: c.fontSize + ' ' + c.fontWeight + ' ' + c.lineHeight, color: c.color, bg: c.backgroundColor, border: c.borderTopColor, radius: c.borderTopLeftRadius }; })()`);
  const same = async (a, b, keys, what) => { const [m, s] = [await box(a), await box(b)]; for (const k of keys) assert.equal(s[k], m[k], `${what}: ${k} (main ${JSON.stringify(m)}, side ${JSON.stringify(s)})`); };
  const inside = q => js(`(() => { const r = document.querySelector(${JSON.stringify(q)}).getBoundingClientRect(); return r.width > 100 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`);
  const overlap = () => js(`(() => { const s = document.querySelector('.side-chat'), t = document.querySelector('.side-chat-title').getBoundingClientRect(), a = document.querySelector('.side-chat-actions').getBoundingClientRect(), u = document.querySelector('.side-chat .chat-under-start').getBoundingClientRect(), e = document.querySelector('.side-chat .chat-under-end').getBoundingClientRect(), m = document.querySelector('#chat-main').getBoundingClientRect(), b = s.getBoundingClientRect(); return t.right > a.left + 1 || document.querySelector('.side-chat .chat-permission-pill').getBoundingClientRect().right > e.left + 1 || m.right > b.left + 1 || s.scrollWidth > s.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1; })()`);
  const rail = await js("localStorage.getItem('kairos:chat-rail')");
  // The chat's side panel and a second chat (chatSidePanel.js): the two chats keep 380 px each. Session, which opens by itself, steps aside and
  // comes back; what the person asks for meanwhile floats over the chats with its Close button in reach; with room all three stand in a row.
  const besideAPanel = async () => {
    const at = () => js(`(() => { const w = q => { const n = document.querySelector(q); return n && n.getClientRects().length ? Math.round(n.getBoundingClientRect().width) : 0; };
      const panel = document.querySelector('.chat-layout > .chat-side-panel:not([hidden])'), right = document.querySelector('.side-chat')?.getBoundingClientRect(), m = document.querySelector('#chat-main').getBoundingClientRect();
      const close = panel && [...panel.querySelectorAll('.sp-close, .rd-panel-close, .makes-close')].find(n => n.getClientRects().length), c = close?.getBoundingClientRect();
      return { view: panel?.dataset.view || '', main: w('#chat-main'), second: w('.side-chat'), apart: !right || m.right <= right.left + 1, floats: !!panel && getComputedStyle(panel).position === 'absolute', panel: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
        whole: !panel || (r => r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight)(panel.getBoundingClientRect()), close: !!c && close.contains(document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2)),
        room: Math.round(document.querySelector('.chat-layout').getBoundingClientRect().width), inert: ['#chat-main', '.side-chat'].map(q => !!document.querySelector(q)?.inert),
        remembered: localStorage.getItem('kairos:chat-rail'), pressed: document.querySelector('.chat-family-toggle').getAttribute('aria-pressed') }; })()`);
    const press = q => js(`document.querySelector(${JSON.stringify(q)}).click(); true`);
    const second = () => js("import('/static/js/sideChat.js').then(m => m.openSideChat('s2')).then(() => true)");
    const closePanel = async () => { await js("[...document.querySelectorAll('.chat-layout > .chat-side-panel :is(.sp-close, .rd-panel-close, .makes-close)')].find(n => n.getClientRects().length).click(); true"); await delay(900); };
    const CLOSE = '.chat-layout > .chat-side-panel .sp-head .sp-close';
    // Home left while the chat view was still loading (Chats pressed at the start): it draws nothing late, so the open page keeps its second chat below.
    assert.equal(await js("import('/static/js/views/home.js').then(async m => { const left = document.createElement('div'); await m.render(left, 'home', {}); return left.childElementCount; })"), 0, 'Home draws nothing into a page that was left');
    const alone = (m, what) => assert.ok(m.view === '' && m.main >= 380 && m.second >= 380 && m.apart, `${what}: the two chats alone, 380 px each or more ` + JSON.stringify(m));
    const over = (m, view, what) => assert.ok(m.view === view && m.floats && m.whole && m.close && m.main >= 380 && m.second >= 380 && m.apart, `${what}: a card over the two chats, whole in the window, Close in reach ` + JSON.stringify(m));
    const inRow = (m, what) => assert.ok(m.view === 'session' && !m.floats && m.panel === 360 && m.main >= 380 && m.second >= 380 && m.apart, `${what}: Session stands beside the two chats ` + JSON.stringify(m));
    await js("localStorage.setItem('kairos:chat-rail', 'open'); localStorage.removeItem('jarvis:side-chat-width')");
    for (const desktop of [false, true]) {
      const what = desktop ? 'desktop app' : 'browser';
      await look('night'); win.setContentSize(1440, 900);
      await navigate('home'); await navigate('chat', { sessionId: 's1' });
      await js(`document.documentElement.classList.toggle('electron-shell', ${desktop}); true`);
      await waitFor("document.querySelector('.chat-layout > .chat-side-panel:not([hidden])')?.dataset.view === 'session'"); await delay(700);
      const first = await at();
      await second(); await waitFor("!!document.querySelector('.side-chat .msg')"); await delay(900);
      const aside = await at();
      alone(aside, `${what}, 1440, Session was open`); assert.deepEqual([aside.remembered, aside.pressed], ['open', 'false'], 'its remembered choice is kept, and its button says it is away');
      await shot(`session-aside-${what.slice(0, 7)}`);
      await press('.chat-family-toggle'); await delay(900);
      over(await at(), 'session', `${what}, Session asked for`); await shot(`session-asked-${what.slice(0, 7)}`);
      await press(CLOSE); await delay(700);
      const back = await at(); alone(back, `${what}, Session closed again`); assert.equal(back.remembered, 'open', 'closing the card keeps the remembered choice');
      for (const [button, view] of [['makes', 'pane'], ['workspace', 'workspace']]) {   // a side pane, and a wide view of the panel
        await press(`[data-pane-button="${button}"]`); await waitFor(`document.querySelector('.chat-layout > .chat-side-panel:not([hidden])')?.dataset.view === '${view}'`); await delay(1000);
        over(await at(), view, `${what}, ${button} asked for`); await shot(`${button}-asked-${what.slice(0, 7)}`);
        // Maximize (a side pane) and Fill the window (Workspace): the whole room but the sidebar, neither chat behind it; then the card over two whole chats again.
        const [grow, shrink] = view === 'pane' ? ['.makes-maximize', '.makes-maximize'] : ['.cw-fill', '.cw-full-back'];
        await press(`.chat-side-panel ${grow}`); await delay(1000);
        const big = await at();
        assert.ok(big.view === view && !big.main && !big.second && big.panel >= big.room - 26 && big.whole, `${what}, ${button} fills the room, both chats away ` + JSON.stringify(big)); await shot(`${button}-filled-${what.slice(0, 7)}`);
        await press(`.chat-side-panel ${shrink}`); await delay(1000);
        const small = await at(); over(small, view, `${what}, ${button} beside the chats again`); assert.deepEqual(small.inert, [false, false], 'both chats take the keyboard again');
        await closePanel(); alone(await at(), `${what}, ${button} closed again`);
      }
      // A call in the chat with an earlier call's transcript open: a card as tall as its lines, clear of both prompt bars and End call.
      await js(`import('/static/js/chatCall.js').then(async m => { const side = (await import('/static/js/chatSidePanel.js')).chatSidePanel();
        m.mountedChatCall().surface.update({ active: true, starting: false, state: 'listening', micMuted: false, voiceMuted: false, hearing: '', working: false, busy: false, callId: 'k1', startedAt: 0, error: '', revealed: false });
        window.__transcript = m.mountCallTranscript(side); window.__transcript.open({ content: 'A call.', ts: 1790000000, call_details: { seconds: 60, lines: [{ at: 2, who: 'you', text: 'The page feels slow.' }, { at: 6, who: 'kairos', text: 'It waits for every review. I can load those after.' }, { at: 20, who: 'you', text: 'Yes, please.' }] } }); return true; })`);
      await delay(1000);
      over(await at(), 'call-transcript', `${what}, the call's transcript`);
      const call = await js(`(() => { const card = document.querySelector('.chat-side-panel').getBoundingClientRect(), last = document.querySelector('.chat-call-transcript-body:not([hidden])').lastElementChild.getBoundingClientRect();
        const clear = q => { const n = document.querySelector(q), r = n?.getBoundingClientRect(); return !!r && r.width > 0 && [r.left + 4, r.left + r.width / 2, r.right - 4].every(x => n.contains(document.elementFromPoint(x, r.top + r.height / 2))); };
        return { bar: clear('.chat-call-bar'), end: clear('.chat-call-end'), second: clear('.side-chat-composer'), spare: Math.round(card.bottom - last.bottom), high: Math.round(card.height) }; })()`);
      assert.ok(call.bar && call.end && call.second && call.spare <= 24, `${what}: the transcript is as tall as its lines and leaves the call bar, End call and the second prompt bar free ` + JSON.stringify(call));
      await shot(`transcript-${what.slice(0, 7)}`);
      await closePanel(); alone(await at(), `${what}, the transcript closed`);
      await js("import('/static/js/chatCall.js').then(m => { window.__transcript.remove(); m.mountedChatCall().surface.update({ active: false, starting: false, state: 'setup', micMuted: false, voiceMuted: false, hearing: '', working: false, busy: false, callId: '', startedAt: 0, error: '', revealed: false }); return true; })"); await delay(500);
      await js("import('/static/js/sideChat.js').then(m => m.closeSideChat()).then(() => true)"); await delay(900);
      const after = await at();
      assert.deepEqual([after.view, after.floats, after.main, after.panel], ['session', false, first.main, first.panel], `${what}: with the second chat closed Session is back where it was ` + JSON.stringify([first, after]));
      // With room nothing steps aside; a narrower window, or the line between the chats moved, takes the room away and gives it back.
      win.setContentSize(1920, 1000); await delay(700);
      await second(); await waitFor("!!document.querySelector('.side-chat .msg')"); await delay(900);
      inRow(await at(), `${what}, 1920`); await shot(`session-1920-${what.slice(0, 7)}`);
      await press('[data-pane-button="makes"]'); await waitFor("document.querySelector('.chat-layout > .chat-side-panel:not([hidden])')?.dataset.view === 'pane'"); await delay(1000);
      over(await at(), 'pane', `${what}, 1920, Makes asked for`); await shot(`makes-1920-${what.slice(0, 7)}`);
      await closePanel(); inRow(await at(), `${what}, 1920, Makes closed again`);
      for (const width of [1440, 1040]) { win.setContentSize(width, 900); await delay(900); alone(await at(), `${what}, made narrower to ${width}`); }
      win.setContentSize(1920, 1000); await delay(900); inRow(await at(), `${what}, wide again`);
      const line = key => js(`(() => { const d = document.querySelector('.side-chat-divider'); for (let i = 0; i < 4; i++) d.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true })); return true; })()`);
      await line('ArrowLeft'); await delay(700); alone(await at(), `${what}, 1920, the second chat made wider`);
      await line('ArrowRight'); await delay(700); inRow(await at(), `${what}, 1920, the line moved back`);
      // Closed by the person where it stands in the row, it is closed for good, as ever.
      await press(CLOSE); await delay(700);
      const closed = await at(); alone(closed, `${what}, 1920, Session closed`); assert.equal(closed.remembered, 'closed');
      await js("import('/static/js/sideChat.js').then(m => m.closeSideChat()).then(() => true)"); await delay(700);
      assert.equal((await at()).view, '', 'and stays closed');
      await js("localStorage.setItem('kairos:chat-rail', 'open'); localStorage.removeItem('jarvis:side-chat-width')");
    }
    await js("document.documentElement.classList.remove('electron-shell'); true");
    win.setContentSize(1440, 900); await delay(300);
    console.log('PASS: a second chat and the side panel: Session steps aside and returns, asked for it floats, Makes, Workspace and the transcript of a call float, both chats are away while one fills the room, 1920 keeps all three.');
  };
  await js("localStorage.removeItem('jarvis:side-chat-width'); localStorage.setItem('kairos:chat-rail', 'closed')");
  win.setContentSize(1440, 900);
  for (const mode of ['night', 'default']) {
    const name = mode === 'night' ? 'night' : 'parchment';
    await look(mode);
    await navigate('chat', { sessionId: 's1' });
    await waitFor("document.querySelectorAll('#chat-messages .msg').length > 0");
    await js("import('/static/js/sideChat.js').then(m => m.openSideChat('s2')).then(() => true)");
    await waitFor(`!!document.querySelector('${S}.design-model-btn .model-mark')`);
    await delay(500);
    const [m, s] = [await box('#chat-main'), await box('.side-chat')];
    assert.ok(Math.abs(m.w - s.w) <= 2, `${name}: two equal chats (${m.w} and ${s.w})`);
    await same('.rd-chat-title', S + '.side-chat-title', ['font', 'color'], name + ' title');
    const [mt, st] = [await box('.rd-chat-title'), await box(S + '.side-chat-title')];
    assert.ok(Math.abs((mt.y + mt.h / 2) - (st.y + st.h / 2)) <= 1, `${name}: the titles are level (${JSON.stringify([mt, st])})`);
    await same('#chat-main .chat-pane-toolbar .chat-pane-icon:not([hidden])', S + '.side-chat-close', ['y', 'w', 'h', 'color'], name + ' icons');
    await same('#chat-main .chat-input-bar', S + '.side-chat-composer', ['y', 'h', 'bg', 'border', 'radius'], name + ' prompt bar');
    await same('#chat-input', S + '.side-chat-input', ['font', 'color'], name + ' prompt');
    await same('#chat-send', S + '.side-chat-send', ['y', 'w', 'h', 'radius'], name + ' Send');
    await same('#chat-permission-pill', S + '.chat-permission-pill', ['y', 'h', 'font', 'color'], name + ' permissions');
    await same('#chat-messages .msg.assistant', S + '.msg.assistant', ['font', 'color'], name + ' messages');
    await same('#chat-messages .msg.user .msg-body', S + '.msg.user .msg-body', ['font', 'color', 'radius'], name + ' your message');
    assert.equal(await js(`getComputedStyle(document.querySelector('${S}.msg.user .msg-body')).backgroundImage === getComputedStyle(document.querySelector('#chat-messages .msg.user .msg-body')).backgroundImage`), true, name + ': the same gold bubble');
    assert.equal(await js(`document.querySelector('${S}.msg.assistant .chat-author > span:last-child').textContent`), 'Kairos', 'a reply says who wrote it');
    assert.equal(await overlap(), false, name + ': nothing overlaps');
    await shot('split-' + name);

    await js(`document.querySelector('${S}.chat-permission-pill').click()`);
    assert.ok(await inside(S + '.chat-permission-menu'), name + ': the permissions menu is inside the window');
    assert.equal(await js("document.activeElement.dataset.mode || document.activeElement.outerHTML.slice(0, 200)"), 'base', 'focus is on the level in use');
    await shot('permissions-' + name);
    const before = writes.length;
    await waitFor(`!document.querySelector('${S}.chat-permission-choice[data-mode=auto]').disabled`);
    await js(`document.querySelector('${S}.chat-permission-choice[data-mode=auto]').click()`);
    await waitFor(`document.querySelector('${S}.chat-permission-pill').textContent === 'Full access'`).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify(writes.slice(before)) + await js("[...document.querySelectorAll('.toast')].map(n => n.textContent).join()")); });
    assert.ok(writes.slice(before).some(w => w.path === '/api/sessions/s2/permission-mode'), 'saved on the second chat');
    assert.equal(await js("document.querySelector('#chat-permission-pill').textContent"), 'Supervised', 'the main chat keeps its own');
    await js(`document.querySelector('${S}.chat-permission-pill').click(); document.querySelector('${S}.chat-permission-choice[data-mode=base]').click()`);
    await waitFor(`document.querySelector('${S}.chat-permission-pill').textContent === 'Supervised'`);

    await js(`document.querySelector('${S}.design-model-btn').click()`);
    await delay(400);
    assert.ok(await inside(S + '.design-model-menu'), name + ': the model menu is inside the window');
    await shot('model-' + name);
    await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    assert.ok(await js(`document.querySelector('${S}.design-model-menu').hidden && document.activeElement === document.querySelector('${S}.design-model-btn')`), 'Escape gives focus back to the model button');

    const quiet = (await box(S + '.side-chat-send')).bg;
    await js(`(() => { const i = document.querySelector('${S}.side-chat-input'); i.value = 'Move the review to Thursday'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await delay(300);
    assert.ok(await js(`document.querySelector('${S}.side-chat-send').classList.contains('has-text')`) && (await box(S + '.side-chat-send')).bg !== quiet, 'Send turns gold with text');
    await js(`(() => { const i = document.querySelector('${S}.side-chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);

    win.setContentSize(1040, 760); await delay(400);
    assert.equal(await overlap(), false, name + ': nothing overlaps at 1040 px');
    await shot('narrow-' + name);
    win.setContentSize(1440, 900); await delay(300);

    // The desktop app: the page's top row is the window's bar.
    await js("document.documentElement.classList.add('electron-shell'); true"); await delay(400);
    assert.equal(await overlap(), false, name + ': nothing overlaps in the desktop app');
    assert.ok(await js("(() => { const top = document.querySelector('.side-chat').getBoundingClientRect().top, t = document.querySelector('.side-chat-title').getBoundingClientRect(); return t.top - top >= 8 && t.bottom - top <= 44; })()"), name + ': the second title sits right under the bar');
    await shot('desktop-' + name);
    await js("document.documentElement.classList.remove('electron-shell'); true");
    await js("import('/static/js/sideChat.js').then(m => m.closeSideChat()).then(() => true)");
    assert.equal(await js("!!document.querySelector('.side-chat')"), false);
  }
  await besideAPanel();
  await look('default');
  await js(rail === null ? "localStorage.removeItem('kairos:chat-rail')" : `localStorage.setItem('kairos:chat-rail', ${JSON.stringify(rail)})`);
  console.log('PASS: two chats side by side are twins (Night and Parchment, 1440 and 1040 px).');
};
