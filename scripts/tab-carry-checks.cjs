// A window tab from one chat to another keeps the page (app.js tabFade, views/chat.js showHere). Nothing of the chat before
// may come along, and a slow or silent server may not leave the old chat standing under the new tab. Part of
// tab-motion-checks.cjs (`ui-smoke.cjs --tab-motion-only`; TAB_MOTION_ONLY=carry runs this part alone).
//   carry    chat A is answering, waits for an approval and has unsent words, a file, an open search, an open menu, a selection
//            and an open side pane; then its page is compared, part by part, with chat B opened fresh. A's reply goes on
//            meanwhile. Back on A its own words, card and reply are there, once.
//   held     presses made while B is awaited reach neither chat, nothing is sent or approved, and letters typed then wait for B.
//   kept     what was going on in A when the tab changed, on this build (run on an older one too, to compare: KEPT lines):
//            a picked file, a file still uploading, a screenshot still being taken, a running dictation, Open Mic.
//   slow     the tab answers at once, turns its ring after a moment, and the page says it is on its way; never A's messages.
//   failed   the new page says so, takes a press and letters, and Try again opens it.
//   overtaken  a chat that takes more than a second answers when another tab has been pressed already: whatever it answers (its
//            messages, that it is Forge's or a bot's, that it is gone), page, open tab and address are the last pressed one's.
//            And a tab pressed while a page is held, let go of over that page, opens.
//   sent     a message sent from Home, or from a chat with a file in it, and another tab pressed while the new chat is still being made or
//            the file looked at: the message goes, to its own chat, once; the page, the open tab and the address are the pressed one's;
//            the tab it was sent from holds the new chat.
//   gone     from a chat to Home or a new tab, by "+" and by the page's own New chat: the whole page is a fresh Home's, with a bot that is
//            off, a background task and a context reading in the chat left behind. A call that is on goes on in the floating call, can be
//            muted and ended while the next chat is slow or has failed, and also in the moment a page is held.
//   let go   the page that waits is held (app.js holdPage); it lets go when the new one fails, another tab is pressed meanwhile,
//            the awaited tab is closed, or the window draws no frames, and the window's own keys work all the while.
const assert = require('node:assert/strict');
// What a chat page shows, part by part, without what differs from one moment to the next.
const PAGE = `(() => {
  const seen = n => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden';
  const out = {};
  const messages = document.querySelector('#chat-messages');
  out.chat = messages.dataset.sessionId || '';
  out.messages = [...messages.children].map(n => n.className.replace(/\\s+/g, ' ').trim() + ': ' + (n.querySelector('.msg-body')?.textContent || n.textContent).replace(/\\s+/g, ' ').trim().slice(0, 60));
  out.title = document.querySelector('.chat-title')?.textContent;
  const input = document.querySelector('#chat-input');
  out.prompt = { words: input.value, placeholder: messages.childElementCount ? input.placeholder : '', inert: !!input.closest('[inert]'), files: document.querySelector('#attach-strip')?.childElementCount || 0 };
  const buttons = root => [...document.querySelectorAll(root + ' button')].filter(n => seen(n) && !n.closest('.wt-strip, .rd-bar-lead'))
    .map(n => [n.id, n.getAttribute('aria-label') || n.textContent.trim(), n.getAttribute('aria-pressed') || '', n.getAttribute('aria-expanded') || '', n.dataset.mode || '', n.disabled ? 'off' : '', [...n.classList].filter(c => /^(is-|has-|active)/.test(c)).join('.')].join('|'));
  out.header = buttons('.rd-chat-header');
  out.dock = buttons('.chat-composer-dock');
  out.main = [...document.querySelector('#chat-main').classList].filter(c => c !== 'rd-page-fade').sort().join(' ');
  out.over = [...document.querySelectorAll('.chat-find, .overflow-menu, .model-menu, .permission-dialog, .question-prompt, .chat-attach, .chat-side-panel, #chat-side-panel, .chat-peek, .cb-card')].filter(seen).map(n => n.id || n.className);
  out.marks = typeof CSS !== 'undefined' && CSS.highlights ? [...CSS.highlights.keys()] : [];
  out.selected = String(getSelection());
  return out;
})()`;

module.exports = async ({ js, win, waitFor, delay, base, demoState, live, press, tabAt, go, only, chatRoute, chats, settled, wrong, T }) => {
  const [A, B] = chats, q = JSON.stringify;
  const check = (name, fn) => { try { fn(); } catch (error) { wrong.push(`carry, ${name}: ${String(error.message).slice(0, 1200)}`); } };
  const page = () => js(PAGE);
  const type = text => js(`(() => { const n = document.querySelector('#chat-input'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); return document.execCommand('insertText', false, ${q(text)}); })()`);
  const onChat = id => waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && !document.querySelector('.chat-opening')`, 8000);
  const own = page => ({ ...page, messages: page.messages.slice(-12) });
  await only([chatRoute(A), chatRoute(B)]);
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:')).forEach(k => localStorage.removeItem(k)); true");
  // Chat B as a fresh page shows it.
  await go(chatRoute(B)); await win.loadURL(base + chatRoute(B)); await onChat(B); await delay(1500);
  await js(`${T}.then(m => { window.__tabIds = Object.fromEntries(m.tabs().map(t => [t.route, t.id])); document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); return true; })`); await delay(500);
  const fresh = own(await page());
  // Chat A, with everything going on.
  await go(chatRoute(A));
  const approve = { id: 'tm-approve', tool: 'bash', title: 'Run a command', description: 'Read the kiln log.', target: 'type kiln.log', arguments: { command: 'type kiln.log' }, choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] };
  live.liveRuns[A] = { turnId: 'tm-1', sessionTitle: 'Kiln schedule', prompt: 'Is the kiln ready?', text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
  live.liveBroadcast({ type: 'started', sessionId: A, run: structuredClone(live.liveRuns[A]) });
  await delay(300); live.liveChunk(A, 'The kiln is cooling. '); live.liveChange(A, { permission: approve });
  await waitFor("!!document.querySelector('.permission-dialog')", 5000);
  await js(`(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'kiln.txt', { type: 'text/plain' })); const n = [...document.querySelectorAll('#view-content input[type=file]')].find(x => !x.capture); n.files = data.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await waitFor("document.querySelector('#attach-strip')?.childElementCount > 0", 4000);
  await type('unsent kiln words');
  await js(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })); const n = document.querySelector('.chat-find-input'); n.value = 'kiln'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await delay(300);
  await js(`document.querySelector('.chat-family-toggle').click(); true`); await delay(500);
  await js(`(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#chat-messages .msg-body')); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`);
  const busy = await page();
  check('chat A has everything going on', () => { assert.ok(busy.prompt.words && busy.prompt.files && busy.selected && busy.marks.length, JSON.stringify({ ...busy, messages: 0 })); });
  // The Session rail is the window's, not the chat's: it stays open and follows. Closed again before the pages are compared.
  await js(`document.querySelector('.chat-family-toggle').click(); true`); await delay(300);
  demoState.tabMotion.wrote = [];
  // The one button is Stop in A and the arrow in B: the pop belongs to a reply that begins or ends, not to another chat's button.
  await js("window.__sendPops = []; document.addEventListener('animationstart', window.__onPop = event => { if (event.animationName === 'chat-send-swap') window.__sendPops.push(document.querySelector('#chat-messages')?.dataset.sessionId || 'new chat'); }, true); true");
  (await press(tabAt(chatRoute(B))))(); await onChat(B); await settled();
  live.liveChunk(A, 'It opens at noon.');   // A goes on answering behind
  await delay(1500);
  const after = own(await page());
  for (const part of Object.keys(fresh)) check(`B's ${part} is as on a fresh page`, () => assert.deepEqual(after[part], fresh[part]));
  await js("document.querySelector('#chat-input').focus(), true"); win.webContents.undo(); await delay(150);
  const undone = await js("document.querySelector('#chat-input').value");
  check('undo brings no words of A back', () => assert.equal(undone, ''));
  await type('words for the stall');
  // Back on A: its words, its card, its reply, once each; not B's.
  (await press(tabAt(chatRoute(A))))(); await onChat(A); await settled(); await delay(700);
  // A new tab from the chat that answers: nothing runs there, so its Send is the arrow at once, not once the models are read.
  (await press("document.querySelector('.wt-add')"))(); await waitFor("document.documentElement.hasAttribute('data-home') && !document.querySelector('#chat-messages')?.childElementCount", 8000);
  const sends = await js("(n => [n.dataset.mode, n.getAttribute('aria-label'), n.classList.contains('is-swapped')])(document.querySelector('#chat-send'))"); await settled(); await delay(900);
  check('a new tab from a chat that answers has Send, not Stop', () => assert.deepEqual(sends, ['send', 'Send message', false]));
  await js(`${T}.then(m => m.closeTab(m.activeTab().id)).then(() => true)`); await settled(); await go(chatRoute(A)); await onChat(A); await delay(700);
  const pops = await js("document.removeEventListener('animationstart', window.__onPop, true); window.__sendPops");
  check('Send does not pop in where another chat is shown', () => assert.deepEqual(pops, []));
  const back = await page(), card = await js("document.querySelectorAll('.permission-dialog').length"), said = await js("document.querySelector('#chat-messages').textContent");
  check('A has its own words back', () => assert.equal(back.prompt.words, 'unsent kiln words'));
  check('A shows its approval again, once', () => assert.equal(card, 1));
  check('A shows its reply once, whole', () => assert.equal(said.split('The kiln is cooling. It opens at noon.').length, 2));
  check('nothing was sent or answered', () => assert.deepEqual(demoState.tabMotion.wrote.filter(line => !/window-tabs|\/tabs|ui-state|preferences|layout/.test(line)), []));

  // Keys and presses while B is awaited: for neither chat.
  demoState.tabMotion.wrote = []; demoState.tabMotion.wait = 900;
  const allow = await js("(() => { const b = [...document.querySelectorAll('.permission-dialog button')].find(n => /allow/i.test(n.textContent)); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()");
  const send = await js("(() => { const r = document.querySelector('#chat-send').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()");
  await js("document.querySelector('#chat-input').focus(), true");
  (await press(tabAt(chatRoute(B))))(); await delay(120);
  for (const key of ['Escape', 'Enter', 'x', 'z', 'Backspace', 'y', 'Enter']) { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key }); if (key.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode: key }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key }); }
  for (const [x, y] of [allow, send]) { win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); }
  await delay(330);
  const mid = await js(`(() => { const n = document.querySelector('.wt-tab.is-active'); return { tab: n?.dataset.tabId, want: window.__tabIds[${q(chatRoute(B))}], ring: n?.classList.contains('is-waiting'), busy: n?.getAttribute('aria-busy'), chat: document.querySelector('#chat-messages').dataset.sessionId }; })()`);
  check('the tab answers at once and turns its ring', () => assert.deepEqual(mid, { tab: mid.want, want: mid.want, ring: true, busy: 'true', chat: A }));
  await onChat(B); await settled(); await delay(300); demoState.tabMotion.wait = 0;
  const held = await page(), ring = await js("document.querySelectorAll('.wt-tab.is-waiting').length");
  const drafts = await js(`import('/static/js/chatDrafts.js').then(m => [m.readChatDraft(${q(A)})])`);
  check('what was typed is in B, not sent, and not in A', () => assert.deepEqual([held.prompt.words, ...drafts], ['words for the stallxy', 'unsent kiln words']));
  check('nothing pressed was sent or approved', () => assert.deepEqual(demoState.tabMotion.wrote.filter(line => /permission|chat\/|live/.test(line)), []));
  check('the ring is gone with the page there', () => assert.equal(ring, 0));

  // A server that takes its time, then one that fails.
  await go(chatRoute(A)); demoState.tabMotion.wait = 3000;
  (await press(tabAt(chatRoute(B))))(); await delay(1500);
  const waiting = await js(`({ text: document.querySelector('#chat-messages').textContent, chat: document.querySelector('#chat-messages').dataset.sessionId, inert: !!document.querySelector('#chat-input').closest('[inert]'), ring: !!document.querySelector('.wt-tab.is-active.is-waiting'), card: document.querySelectorAll('.permission-dialog').length })`);
  check('a slow chat says it is on its way, without the one before', () => assert.deepEqual(waiting, { text: 'Opening this chat…', chat: B, inert: true, ring: true, card: 0 }));
  await onChat(B); await settled(); await delay(200); demoState.tabMotion.wait = 0;
  const came = await js("({ inert: !!document.querySelector('#chat-input').closest('[inert]'), ring: document.querySelectorAll('.wt-tab.is-waiting').length, rows: document.querySelectorAll('#chat-messages .msg').length })");
  check('and then it is there', () => assert.ok(!came.inert && !came.ring && came.rows > 20, JSON.stringify(came)));
  await go(chatRoute(A)); await delay(1600); demoState.tabMotion.fail = 503;
  (await press(tabAt(chatRoute(B))))(); await waitFor("!!document.querySelector('.chat-opening.is-failed')", 6000); await settled();
  const failed = await js(`({ text: document.querySelector('#chat-messages').textContent, open: document.querySelector('.wt-tab.is-active').dataset.tabId === window.__tabIds[${q(chatRoute(B))}], ring: document.querySelectorAll('.wt-tab.is-waiting').length })`);
  check('a chat that fails says so on its own page', () => assert.deepEqual(failed, { text: 'This chat could not be opened.Try again', open: true, ring: 0 }));
  demoState.tabMotion.fail = 0;
  (await press("document.querySelector('.chat-opening button')"))(); await onChat(B).catch(() => {}); await delay(300);
  const again = await js("document.querySelectorAll('#chat-messages .msg').length");
  check('Try again opens it, with a press of the mouse', () => assert.ok(again > 20, String(again)));
  // B is on the screen without its answer ("Opening this chat…") when the next tab is pressed, and answers while that one is awaited.
  const awhile = [chatRoute(A), chatRoute(B), '/notes', '/calendar'];
  await only(awhile); await go('/notes');   // opened once: a page never seen in this window does not wait for its reads, so nothing could overtake it
  const where = () => js(`${T}.then(m => ({ view: document.documentElement.dataset.view, shown: document.querySelector('#chat-messages')?.dataset.sessionId || '', open: m.activeTab()?.id, route: m.activeTab()?.route, address: location.pathname, gone: [...document.querySelectorAll('.toast')].some(n => /gone/.test(n.textContent)) }))`);
  const LATE = { 'its messages': null, 'that it is a Forge chat': { body: { forge: true } }, 'that it is a bot\'s chat': { body: { bots_target: { tab: 'botsShell', agentId: 'a1' } } }, 'that it is gone': { status: 404 } };
  for (const [what, as] of Object.entries(LATE)) for (const next of ['Notes', '"+"']) {
    if (as && next !== 'Notes') continue;
    await only(awhile); await go(chatRoute(A)); await delay(1600); await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
    Object.assign(demoState.tabMotion, { waits: { [B]: 1500 }, as: as ? { [B]: as } : null }); demoState.slow = Object.fromEntries(['/api/notes', '/api/home/overview', '/api/home/tab-cards', '/api/models/quotas'].map(p => [p, 1200]));
    (await press(tabAt(chatRoute(B))))(); await delay(920);
    (await press(next === 'Notes' ? tabAt('/notes') : "document.querySelector('.wt-add')"))(); await delay(60);
    const pressed = await js(`${T}.then(m => m.activeTab()?.id)`); await delay(3200); await settled();
    const end = await where(); demoState.tabMotion.waits = null; demoState.tabMotion.as = null; demoState.slow = null;
    check(`a chat that answers late (${what}) leaves ${next}, pressed after it, alone`, () => assert.deepEqual(end, next === 'Notes' ? { view: 'notes', shown: '', open: pressed, route: '/notes', address: '/notes', gone: false } : { view: 'home', shown: '', open: pressed, route: '/', address: '/', gone: false }));
    await settled(); await delay(300); await go(chatRoute(B)); await onChat(B).catch(() => {}); const there = await where();
    check(`and opens when it is pressed again (${what}, ${next})`, () => assert.deepEqual([there.shown, there.address], [B, chatRoute(B)]));
  }
  // The mouse is let go of over the held page: the tab opens all the same, and nothing follows the pointer.
  await only(awhile); await go(chatRoute(A)); await delay(1600); demoState.tabMotion.wait = 900;
  const spot = await js(`(() => { const r = ${tabAt('/calendar')}.getBoundingClientRect(); return [Math.round(r.left + 40), Math.round(r.top + r.height / 2)]; })()`);
  (await press(tabAt(chatRoute(B))))(); await delay(250);
  const move = (type, x, y) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) });
  move('mouseMove', ...spot); move('mouseDown', ...spot); await delay(60); move('mouseMove', spot[0] + 2, spot[1] + 60); await delay(40); move('mouseUp', spot[0] + 2, spot[1] + 60);
  await delay(1800); await settled(); demoState.tabMotion.wait = 0;
  const dropped = await where();
  check('a tab pressed and let go of over the held page opens', () => assert.deepEqual([dropped.view, dropped.address], ['calendar', '/calendar']));
  await js("dispatchEvent(new Event('blur')), true");   // a tab still in the hand would spoil the next case
  await only(awhile); await go(chatRoute(A)); await delay(1600); demoState.tabMotion.wait = 900;
  (await press(tabAt(chatRoute(B))))(); await delay(250);
  move('mouseMove', ...spot); move('mouseDown', ...spot); await delay(60); move('mouseMove', spot[0] + 30, spot[1] + 60); await delay(40);
  const lifted = await js("document.querySelectorAll('.wt-lift').length"); move('mouseUp', spot[0] + 30, spot[1] + 60); await delay(60);
  const inHand = await js("document.querySelectorAll('.wt-lift, .wt-tab.is-ghost').length");
  check('a tab dragged and let go of over the held page is out of the hand', () => assert.deepEqual([lifted, inHand], [1, 0]));
  await onChat(B); await settled(); demoState.tabMotion.wait = 0; await js("dispatchEvent(new Event('blur')), true");
  await only([chatRoute(A), chatRoute(B)]); await go(chatRoute(B)); await onChat(B);
  const key = (keyCode, modifiers = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); if (keyCode.length === 1 && !modifiers.length) win.webContents.sendInputEvent({ type: 'char', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); };
  // A page let go takes a press of the mouse in its prompt, and a letter there.
  const free = async (what, id) => {
    await onChat(id).catch(() => {}); await settled(); await delay(250);
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); n.blur(); return true; })()");
    (await press("document.querySelector('#chat-input')"))(); await delay(80); key('k'); await delay(120);
    const now = await js("({ chat: document.querySelector('#chat-messages').dataset.sessionId, words: document.querySelector('#chat-input').value, tab: document.querySelector('.wt-tab.is-active').dataset.tabId, root: [...document.documentElement.classList].filter(c => /^(tab-fade|wt-fade)/.test(c)) })");
    const want = { chat: id, words: 'k', tab: await js(`window.__tabIds[${q(chatRoute(id))}]`), root: [] };
    check(`${what}: the page is free`, () => assert.deepEqual(now, want));
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  };
  await free('after a failed chat', B);

  // Another tab pressed while the first one is awaited: it counts at once.
  await go(chatRoute(A)); demoState.tabMotion.wait = 900;
  const toA = await press(tabAt(chatRoute(A)));
  (await press(tabAt(chatRoute(B))))(); await delay(120); toA(); await delay(60);
  const second = await js("document.querySelector('.wt-tab[data-tab-id=\"' + window.__tabIds[" + q(chatRoute(A)) + "] + '\"]').matches('.is-active, .is-next')");
  check('a second press counts at once', () => assert.ok(second));
  await free('after a second press', A);
  // Someone who was writing goes on writing in the next chat (Ctrl+Tab), but not one who presses into its words as it comes: the prompt
  // took the focus back and with it what was marked. The press is made in the moment the chat is put in, before the focus is given.
  for (const pressed of [false, true]) {
    await go(chatRoute(A)); await settled(); await delay(300);
    await js(`(() => { document.querySelector('#chat-input').focus(); const list = document.querySelector('#chat-messages'); window.__marked = '';
      const seen = new MutationObserver(() => { if (list.dataset.sessionId !== ${q(B)}) return; const words = [...list.querySelectorAll('.msg p, .msg-body, .msg')].find(n => n.textContent.trim()); if (!words) return; seen.disconnect();
        if (${pressed}) { words.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); getSelection().selectAllChildren(words); window.__marked = String(getSelection()); } });
      seen.observe(list, { attributes: true, childList: true, subtree: true }); return true; })()`);
    await js(`${T}.then(m => m.switchToTab(window.__tabIds[${q(chatRoute(B))}])).then(() => true)`); await onChat(B); await settled(); await delay(300);
    const [inPrompt, kept] = await js("[document.activeElement?.id === 'chat-input', !!window.__marked && String(getSelection()) === window.__marked]");
    check(pressed ? 'words pressed as the chat comes stay marked, and the prompt leaves the focus alone' : 'who was writing goes on writing in the next chat', () => assert.deepEqual([inPrompt, kept], pressed ? [false, true] : [true, false]));
  }
  // The window's own keys while B is awaited: Escape is heard, Ctrl+Tab goes back to A.
  await js("window.__esc = 0; window.__onEsc = e => { if (e.key === 'Escape' && !e.defaultPrevented) window.__esc++; }; document.addEventListener('keydown', window.__onEsc); true");
  (await press(tabAt(chatRoute(B))))(); await delay(120);
  const focus = await js("!!document.activeElement?.closest('.wt-tab')"); key('Escape'); await delay(40); const fromTab = await js('window.__esc');
  await js('document.activeElement?.blur(), true'); key('Escape'); await delay(40);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Control', modifiers: ['control'] }); win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['control'] }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Control' });
  const heard = await js("(document.removeEventListener('keydown', window.__onEsc), window.__esc)");
  check('Escape is heard while a tab is awaited, from the pressed tab and from the page', () => assert.deepEqual([focus, fromTab, heard], [true, 1, 2]));
  await free('Ctrl+Tab while a tab is awaited', A);
  // Ctrl+T while B is awaited: a new tab.
  const count = await js("document.querySelectorAll('.wt-tab').length");
  (await press(tabAt(chatRoute(B))))(); await delay(120); key('t', ['control']); await delay(1500); await settled();
  const fresh2 = await js("({ tabs: document.querySelectorAll('.wt-tab').length, chat: document.querySelector('#chat-messages')?.dataset.sessionId || '' })");
  check('Ctrl+T while a tab is awaited', () => assert.deepEqual(fresh2, { tabs: count + 1, chat: '' }));
  await js(`${T}.then(m => m.closeTab(document.querySelector('.wt-tab.is-active').dataset.tabId)).then(() => true)`); await settled(); await delay(300);
  // The awaited tab is closed.
  await only([chatRoute(A), chatRoute(B)]);
  (await press(tabAt(chatRoute(B))))(); await delay(120);
  await js(`${T}.then(m => { m.closeTab(window.__tabIds[${q(chatRoute(B))}]); return true; })`);
  await free('after the awaited tab was closed', A);
  // A window out of sight draws no frames: the page opens and is let go all the same.
  await only([chatRoute(A), chatRoute(B)]); demoState.tabMotion.wait = 200;
  const toB = await press(tabAt(chatRoute(B)));
  await js("window.__raf = window.requestAnimationFrame; window.__late = []; window.requestAnimationFrame = f => window.__late.push(f); true");
  toB(); await delay(1600);
  const unseen = await js("({ chat: document.querySelector('#chat-messages').dataset.sessionId, root: [...document.documentElement.classList].filter(c => /^(tab-fade|wt-fade)/.test(c)) })");
  await js("window.requestAnimationFrame = window.__raf; window.__late.forEach(f => window.__raf(f)); true");
  check('a window out of sight opens the page too', () => assert.deepEqual(unseen, { chat: B, root: [] }));
  await free('back in sight', B);
  // Letters typed on the way to a page that has no prompt are dropped, not put in the chat left behind.
  await only([chatRoute(A), chatRoute(B), '/calendar']);
  (await press(tabAt('/calendar')))(); key('q'); await delay(20); key('q'); await delay(900); await settled(); await go(chatRoute(A));
  const left = await js("document.querySelector('#chat-input').value");
  check('letters on the way to Calendar are not in the chat', () => assert.equal(left, ''));
  await only([chatRoute(A), chatRoute(B)]); demoState.tabMotion.wait = 0;

  // From a chat with unsent words to a new tab: the New chat screen has none of them.
  await go(chatRoute(A)); (await press("document.querySelector('.wt-add')"))(); await delay(1500);
  const home = await page();
  check('a new tab starts empty', () => assert.deepEqual([home.chat, home.prompt.words, home.prompt.files, home.messages.length, home.selected], ['', '', 0, 0, '']));
  live.liveFinish(A); await delay(200); delete live.liveRuns[A];
  console.log('CARRY: checked');
};

// A page waits for its own answer and for nothing else: whatever goes beside it hangs here until the check lets it go, so the order is
// forced. A shared read that hung (the model list, a chat's side information) held every chat pressed after it for a whole second.
module.exports.own = async ({ hanging, js, win, delay, waitFor, demoState, live, press, tabAt, go, only, chatRoute, chats, chatsOf, settled, wrong, T }) => {
  const [A, B, C] = chats, q = JSON.stringify, NORMAL = 600, rows = {}, motion = demoState.tabMotion;
  const check = (name, ok, seen) => { if (!ok) wrong.push(`own, ${name}: ${JSON.stringify(seen)}`); };
  const fresh = () => js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");   // nothing kept from before: every read is asked again
  const release = () => { delete motion.hangs; for (const goOn of hanging.splice(0)) goOn(); };
  const thereOf = to => to === '/' ? "document.documentElement.dataset.view === 'home' && !document.querySelector('#chat-messages')?.dataset.sessionId && !!document.querySelector('.nc-board')" : `document.querySelector('#chat-messages')?.dataset.sessionId === ${q(to.split('/').at(-1))} && document.querySelector('#chat-messages').childElementCount > 0`;
  // From the last press on: when the page that was pressed stands there, and from then on, every 15 ms, what it says of the chat.
  const READ = `({ model: document.querySelector('#chat-model-btn .mep-btn-name')?.textContent || '', mode: (n => n && getComputedStyle(n).visibility !== 'hidden' ? n.dataset.mode : '')(document.querySelector('.chat-permission-control')), stop: /stop/i.test(document.querySelector('#chat-send')?.getAttribute('aria-label') || ''),
    running: !!document.querySelector('.chat-family-toggle.has-running'), bot: document.querySelector('.cb-who:not([hidden])')?.textContent.trim() || '', rail: document.querySelector('#chat-session-rail')?.textContent || '', live: !!document.querySelector('[data-live-turn]'), setup: !!document.querySelector('.model-setup-prompt') })`;
  const watch = to => js(`(() => { const from = performance.now(); window.__there = null; window.__said = []; clearInterval(window.__look); window.__look = setInterval(() => { const now = Math.round(performance.now() - from);
    if (window.__there === null) { if (${thereOf(to)}) window.__there = now; else if (now > 4000) window.__there = 'never'; }
    if (window.__there !== null) { const is = JSON.stringify(${READ}); if (window.__said.at(-1) !== is) window.__said.push(is); } }, 15); return true; })()`);
  const said = async () => (await js('clearInterval(window.__look), window.__said')).map(text => JSON.parse(text));
  const MODELS = '^/api/models/choices$', SIDE = '^/api/sessions/[a-f0-9]{12}/(family|rail)$', CARDS = '^/api/(home/|models/quotas|vault/graph|calendar/events)';
  const set = async (hangs, from, list) => { release(); await only(list || [chatRoute(A), chatRoute(B), chatRoute(C), '/calendar', '/']); for (const route of [chatRoute(B), chatRoute(C), '/calendar', '/']) await go(route); await go(from); await delay(400); await fresh(); motion.wait = 40; motion.hangs = hangs; };
  const over = async () => { await js('clearInterval(window.__look), true'); release(); motion.wait = 0; await settled().catch(() => {}); await delay(500); };
  // -- the page comes with its own answer
  for (const [name, hangs, way] of [['the model list hangs, chat to chat', MODELS, [chatRoute(A), chatRoute(B)]], ["the chat's side information hangs, chat to chat", SIDE, [chatRoute(A), chatRoute(B)]],
    ['both hang, Calendar to chat', `${MODELS}|${SIDE}`, ['/calendar', chatRoute(B)]], ['both hang, pressed again on the way', `${MODELS}|${SIDE}`, [chatRoute(A), chatRoute(B), chatRoute(C)]],
    ["Home's cards hang, chat to Home", CARDS, [chatRoute(A), '/']]]) {
    try {
      await set(hangs, way[0]);
      const presses = way.slice(1);
      for (const [i, route] of presses.entries()) { const fire = await press(tabAt(route)); if (i === presses.length - 1) await watch(route); fire(); }
      await waitFor('window.__there !== null', 6000); const took = rows[name] = await js('window.__there');
      check(name, hanging.length > 0, 'nothing was asked that could hang');
      check(`${name}: the page comes with its own answer (40 ms)`, took <= NORMAL, took);
      const at = await js(`${T}.then(m => m.activeTab()?.route)`); check(`${name}: the open tab`, at === way.at(-1), at);
    } finally { await over(); }
  }
  // -- and says nothing wrong of the chat meanwhile. A: a reply runs, its own model and access; B and C: others.
  const was = Object.fromEntries([A, B, C].map(id => [id, { ...chatsOf[id] }]));
  const give = (id, more) => Object.assign(chatsOf[id], more);
  const PLACE = `(() => { const list = document.querySelector('#chat-messages'), box = document.querySelector('.chat-composer-dock').getBoundingClientRect(), n = document.querySelector('#chat-input'), at = [...list.children].findIndex(x => x.getBoundingClientRect().bottom > 80);
    return { scroll: Math.round(list.scrollTop), message: at, top: Math.round(list.children[at]?.getBoundingClientRect().top), box: [Math.round(box.top), Math.round(box.left), Math.round(box.width), Math.round(box.height)], words: n.value, caret: n.selectionStart, focus: document.activeElement === n }; })()`;
  try {
    give(A, { model_endpoint_id: 'm1', model_override: 'workspace-large', permission_mode: 'auto' }); give(B, { model_endpoint_id: 'm2', model_override: null, permission_mode: 'base' }); give(C, { model_endpoint_id: 'm3', model_override: null, permission_mode: 'auto' });
    const names = {};
    await only([chatRoute(A), chatRoute(B), chatRoute(C), '/']);
    for (const id of [A, B, C]) { await go('/'); await go(chatRoute(id)); await fresh(); await go('/'); await go(chatRoute(id)); await delay(500); names[id] = (await js(READ)).model; }
    check('the three chats have models of their own', new Set(Object.values(names)).size === 3 && Object.values(names).every(Boolean), names);
    for (const [name, known] of [['known from before', true], ['never read', false]]) {
      const run = live.liveRuns[A] = { turnId: `own-a-${known}`, sessionTitle: 'Kiln schedule', prompt: 'And the glaze?', text: 'The glaze', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      live.liveBroadcast({ type: 'started', sessionId: A, run: structuredClone(run) }); await delay(300);
      await set(`${MODELS}|${SIDE}`, chatRoute(A), [chatRoute(A), chatRoute(B), chatRoute(C), '/calendar', '/']);
      if (!known) { release(); await js("document.dispatchEvent(new CustomEvent('kairos:models-changed')), true"); await delay(900); await fresh(); motion.hangs = `${MODELS}|${SIDE}|^/api/models/[^/]+/catalog$`; }
      const before = await js(READ); check(`${name}: A runs and says so`, before.stop && before.live && before.model === names[A], before);
      let fire = await press(tabAt(chatRoute(B))); await watch(chatRoute(B)); fire(); await waitFor('window.__there !== null', 6000); await delay(700);
      let seen = await said(); const wrongOf = (x, id, mode) => ![names[id], ''].includes(x.model) || ![mode, ''].includes(x.mode) || x.stop || x.live || x.running || x.bot || x.setup || /Kiln schedule/.test(x.rail);
      check(`${name}: B says nothing that is not its own`, seen.length && !seen.some(x => wrongOf(x, B, 'base')), seen.filter(x => wrongOf(x, B, 'base')).slice(0, 2).map(x => ({ ...x, rail: x.rail.slice(0, 60) })));
      if (known) check(`${name}: B's model is said at once`, seen.at(-1)?.model === names[B], seen.at(-1)?.model);
      // The person reads further up and has begun to write.
      await js(`(() => { const list = document.querySelector('#chat-messages'); list.scrollTop = Math.round(list.scrollHeight / 2); const n = document.querySelector('#chat-input'); n.focus(); document.execCommand('insertText', false, 'Half a thought'); n.setSelectionRange(4, 4); return true; })()`); await delay(500);
      const reading = await js(PLACE); if (known) release(); else { delete motion.hangs; const first = hanging.splice(0); first.reverse().forEach(goOn => goOn()); } await delay(1200);
      const after = await js(PLACE), end = await js(READ);
      check(`${name}: the late answers move nothing`, q(after) === q(reading), [reading, after]); check(`${name}: and then B says all of it`, end.model === names[B] && end.mode === 'base' && !end.stop, { ...end, rail: '' });
      await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
      // Pressed again on the way: the answers for B come after C is there.
      await over(); await set(`${MODELS}|${SIDE}`, chatRoute(A)); fire = await press(tabAt(chatRoute(B))); fire(); await waitFor(thereOf(chatRoute(B)), 3000); await delay(150);
      fire = await press(tabAt(chatRoute(C))); await watch(chatRoute(C)); fire(); await waitFor('window.__there !== null', 6000); await delay(200); release(); await delay(1000);
      seen = await said(); check(`${name}: nothing of B lands in C`, seen.length && !seen.some(x => wrongOf(x, C, 'auto') || /Market stall/.test(x.rail)) && seen.at(-1).model === names[C], seen.map(x => ({ ...x, rail: x.rail.slice(0, 60) })).slice(-3));
      // B's own answer takes longer than a page waits: "Opening this chat" says nothing of A either.
      await over(); await set(`${MODELS}|${SIDE}`, chatRoute(A)); motion.waits = { [B]: 2200 }; fire = await press(tabAt(chatRoute(B))); await watch(chatRoute(B)); fire(); await waitFor("!!document.querySelector('.chat-opening')", 4000); await delay(1800);
      seen = await said(); check(`${name}: while B opens nothing of A is said`, seen.length > 1 && !seen.some(x => wrongOf(x, B, 'base')) && seen.at(-1).mode === 'base', seen.filter(x => wrongOf(x, B, 'base')).slice(0, 2).map(x => ({ ...x, rail: x.rail.slice(0, 60) }))); delete motion.waits;
      // Out and straight back: B's answers never came, and A says its own again.
      await over(); await set(`${MODELS}|${SIDE}`, chatRoute(A)); fire = await press(tabAt(chatRoute(B))); fire(); await waitFor(thereOf(chatRoute(B)), 3000); await delay(150);
      fire = await press(tabAt(chatRoute(A))); await watch(chatRoute(A)); fire(); await waitFor('window.__there !== null', 6000); await delay(200); release(); await delay(1000);
      seen = await said(); check(`${name}: A says its own again after B`, seen.length && seen.every(x => [names[A], ''].includes(x.model) && ['auto', ''].includes(x.mode) && x.stop) && seen.at(-1).model === names[A] && seen.at(-1).mode === 'auto', seen.map(x => ({ ...x, rail: '' })).slice(-3));
      live.liveFinish(A); delete live.liveRuns[A]; await over();
    }
    // -- a message sent before the list is there: on this chat's own model, to this chat
    await set(`${MODELS}|${SIDE}`, chatRoute(A)); motion.makes = 20; motion.bodies = []; motion.wrote = [];
    const fire = await press(tabAt(chatRoute(B))); fire(); await waitFor(thereOf(chatRoute(B)), 3000); await delay(150);
    await js("(() => { const n = document.querySelector('#chat-input'); n.focus(); return document.execCommand('insertText', false, 'Is the stall free?'); })()"); for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' });
    await delay(900); const sent = motion.bodies.map(b => ({ chat: b.session_id, words: b.message, model: b.model_key ?? null })), list = hanging.length;
    check('a message goes out while the list hangs, on the chat\'s own model', list > 0 && q(sent) === q([{ chat: B, words: 'Is the stall free?', model: null }]) && !motion.wrote.some(w => /\/model$/.test(w)), { list, sent, wrote: motion.wrote });
    live.liveFinish(B); delete live.liveRuns[B]; delete motion.makes; delete motion.wrote; await over();
    // -- Home: the cards come late, the greeting and the prompt stand
    await set(CARDS, chatRoute(A)); const HOME = "Object.fromEntries([['greeting', '.rd-chat-idle h2'], ['prompt', '.chat-composer-dock']].map(([k, at]) => { const r = document.querySelector('#chat-main ' + at)?.getBoundingClientRect(); return [k, r && [Math.round(r.top), Math.round(r.height)]]; }))";
    const home = await press(tabAt('/')); await watch('/'); home(); await waitFor('window.__there !== null', 6000); await delay(500); const early = await js(HOME); release(); await delay(1200); const late = await js(HOME);
    check("Home's late cards do not push the prompt", early.prompt && q(early) === q(late), [early, late]); await over();
    // -- a bot answers in B and another in C, none in A. What the page says of who answers is the chat's own from the first moment; only a
    // mark or a model that is not known yet may be missing. The model list, the side information and the bot's own read are held back.
    const face = (id, name, job, color) => ({ id, name, job, color, avatar: { v: 4, shape: 'round', color, eyes: 'round', glasses: 'none', extra: 'none', texture: 'none' }, avatar_image: null, mascot: true, mascot_expression: null, revision: 1 });
    const answers = (id, bot, endpoint, model, approvals, mode, status = 'ready') => ({ body: { model_endpoint_id: endpoint, model_override: null, attached_agent_id: bot.id, answerer: { session_id: id, can_change: true, bot, status, pending: null, waiting: null, deleted: null, moved: null, model: { endpoint_id: endpoint, model, connected: true, name: model }, approvals, approval_mode: mode }, answer_faces: { [bot.id]: bot } } });
    const PIA = face('cb-pia', 'Pia', 'Designer', '#e7a3a0'), MAX = face('cb-max', 'Max', 'Research', '#9fb4d8'), BOTS = `${MODELS}|${SIDE}|^/api/chat-bot/|^/api/models/[^/]+/catalog$`;
    const WHO = `(() => { const at = s => { const n = document.querySelector('.chat-composer-dock ' + s); return n && !n.hidden && n.getClientRects().length ? n : null; }, who = at('.cb-who');
      return { name: who?.querySelector('b')?.textContent || '', face: who?.querySelector('[data-avatar-spec]')?.dataset.avatarSpec || '', model: who?.querySelector('.cb-model')?.textContent || '', level: at('.cb-level')?.textContent || '', says: document.querySelector('.chat-composer-dock')?.dataset.answers || '',
        prompt: document.querySelector('#chat-input')?.placeholder || '', mark: who?.querySelector('.model-mark')?.style.getPropertyValue('--mark') || '', button: at('.chat-model-mep > .mep-btn')?.querySelector('.mep-btn-name')?.textContent || '', access: at('.chat-permission-control')?.dataset.mode || '', live: document.querySelector('[data-live-turn]')?.textContent || '' }; })()`;
    const LATER = ['mark', 'button'], rest = {};
    const look = to => js(`(() => { window.__who = []; clearInterval(window.__look); const there = () => ${thereOf(to)}; window.__look = setInterval(() => { if (!there()) return; const is = JSON.stringify(${WHO}); if (window.__who.at(-1) !== is) window.__who.push(is); }, 15); return true; })()`);
    const seenWho = async () => (await js('clearInterval(window.__look), window.__who')).map(text => JSON.parse(text));
    const others = (x, id) => Object.keys(rest[id]).filter(key => key !== 'live' && x[key] !== rest[id][key] && !(LATER.includes(key) && x[key] === ''));
    const say = async words => { await js(`(() => { const n = document.querySelector('#chat-input'); n.focus(); return document.execCommand('insertText', false, ${q(words)}); })()`); for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' }); };
    const had = demoState.fieldReports; demoState.fieldReports = [...(had || []), 'chat_bot'];
    const turnOn = () => js("import('/static/js/fieldFeatures.js').then(m => m.fieldFeatures({ fresh: true })).then(() => import('/static/js/chatBot.js')).then(m => m.chatBotOn())");
    try {
      check('the feature is on in the page', await turnOn(), 'off');
      motion.as = { [B]: answers(B, PIA, 'm2', 'Sonnet 5.6', 'Asks first', 'ask'), [C]: answers(C, MAX, 'm3', 'Opus 5.6', 'Full access', 'full') };
      for (const id of [A, B, C]) { await go('/'); await fresh(); await go(chatRoute(id)); await delay(700); rest[id] = await js(WHO); }
      check('at rest each chat has its own', rest[A].name === '' && rest[A].button && rest[B].name === 'Pia' && rest[C].name === 'Max' && !rest[B].button && ['face', 'model', 'level', 'mark', 'prompt'].every(key => rest[B][key] && rest[B][key] !== rest[C][key]), rest);
      const NAMES = { [A]: 'the chat', [B]: "Pia's chat", [C]: "Max's chat" };
      for (const [from, to] of [[A, B], [B, A], [B, C]]) {
        const name = `${NAMES[from]} to ${NAMES[to]}`;
        await set(BOTS, chatRoute(from)); motion.makes = 20; motion.bodies = []; motion.wrote = [];
        let fire = await press(tabAt(chatRoute(to))); await look(chatRoute(to)); fire(); await waitFor(thereOf(chatRoute(to)), 6000); await delay(500);
        const held = hanging.length, early = await seenWho();
        check(`${name}: nothing of who answers is another chat's`, held > 0 && early.length && !early.some(x => others(x, to).length), { held, wrong: early.map(x => others(x, to).map(key => [key, x[key], rest[to][key]])).filter(list => list.length).slice(0, 2) });
        // A message sent before any of it is there: to this chat, with nothing said of a model, a bot or Kairos, so the server takes the chat's own.
        await say('Is it ready?'); await delay(900); const live1 = (await js(WHO)).live, still = hanging.length;
        check(`${name}: a message sent early goes to it as it is`, still > 0 && q(motion.bodies.map(b => [b.session_id, b.message, b.answer_by ?? null, b.model_key ?? null])) === q([[to, 'Is it ready?', null, null]]) && !motion.wrote.some(w => /\/(model|permission-mode|permissions?)$|chat-bot/.test(w)), { still, bodies: motion.bodies, wrote: motion.wrote });
        check(`${name}: its reply is headed by who answers there`, to === A ? !/Pia|Max/.test(live1) : live1.includes(rest[to].name) && !live1.includes(to === B ? 'Max' : 'Pia'), live1.slice(0, 80));
        live.liveFinish(to); delete live.liveRuns[to]; chatsOf[to].messages = chatsOf[to].messages.filter(m => m.content !== 'Is it ready?');
        await look(chatRoute(to)); release(); await delay(1200); const late = await seenWho();
        check(`${name}: and with the late answers all of it`, late.length && !late.some(x => others(x, to).length) && others(late.at(-1), to).length === 0 && LATER.every(key => late.at(-1)[key] === rest[to][key]), late.slice(-2)); await over();
      }
      // Pressed again on the way: what was asked for Pia's chat comes when Max's, or the chat without a bot, is there.
      for (const [from, to] of [[A, C], [C, A], [C, C]]) {
        await set(BOTS, chatRoute(from)); let fire = await press(tabAt(chatRoute(B))); fire(); await waitFor(thereOf(chatRoute(B)), 3000); await delay(150);
        fire = await press(tabAt(chatRoute(to))); await look(chatRoute(to)); fire(); await waitFor(thereOf(chatRoute(to)), 6000); await delay(200); release(); await delay(1200); const seen = await seenWho();
        check(`Pia's late answers do not land in ${NAMES[to]}, from ${NAMES[from]}`, seen.length && !seen.some(x => others(x, to).length) && LATER.every(key => seen.at(-1)[key] === rest[to][key]), seen.map(x => others(x, to)).filter(list => list.length).slice(0, 3)); await over();
      }
      // "Ask Kairos" chosen for one message in Pia's chat stays there: the next message in Max's chat is Max's.
      motion.as[B].body.answerer = { ...motion.as[B].body.answerer, status: 'off' }; await set(BOTS, chatRoute(B)); motion.makes = 20; motion.bodies = [];
      check('Ask Kairos is offered', await js("(() => { const n = document.querySelector('.cb-bar:not([hidden]) [data-act=kairos]'); n?.click(); return document.querySelector('.cb-bar')?.dataset.state; })()") === 'once', 'no such button');
      const fire2 = await press(tabAt(chatRoute(C))); fire2(); await waitFor(thereOf(chatRoute(C)), 6000); await delay(200); await say('And this one?'); await delay(900);
      check('Kairos, asked for once in another chat, does not take this message', q(motion.bodies.map(b => [b.session_id, b.answer_by ?? null])) === q([[C, null]]), motion.bodies);
      live.liveFinish(C); delete live.liveRuns[C]; chatsOf[C].messages = chatsOf[C].messages.filter(m => m.content !== 'And this one?'); rows['bot chats'] = 'read';
    } finally { delete motion.as; demoState.fieldReports = had; await turnOn(); await over(); }
  } finally { for (const id of [A, B, C]) { for (const key of Object.keys(chatsOf[id])) if (!(key in was[id])) delete chatsOf[id][key]; Object.assign(chatsOf[id], was[id]); if (live.liveRuns[id]) { live.liveFinish(id); delete live.liveRuns[id]; } } delete motion.makes; await over(); }
  console.log('OWN: checked ' + JSON.stringify(rows)); return rows;
};
module.exports.sent = async ({ js, win, waitFor, delay, demoState, live, press, tabAt, go, only, chatRoute, chats, made, chatsOf, settled, wrong, T }) => {
  const [A, B] = chats, q = JSON.stringify, words = 'Is the kiln free on Friday?';
  const check = (name, fn) => { try { fn(); } catch (error) { wrong.push(`sent, ${name}: ${String(error.message).slice(0, 1200)}`); } };
  const write = () => js(`(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.focus(); return document.execCommand('insertText', false, ${q(words)}); })()`);
  const enter = () => { for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' }); };
  const pick = async () => { await js(`(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'kiln.txt', { type: 'text/plain' })); const n = [...document.querySelectorAll('#view-content input[type=file]')].find(x => !x.capture); n.files = data.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await waitFor("document.querySelector('#attach-strip')?.childElementCount > 0", 4000); await delay(150); };
  const where = () => js(`${T}.then(m => ({ view: document.documentElement.dataset.view, shown: document.querySelector('#chat-messages')?.dataset.sessionId || '', address: location.pathname, open: m.activeTab()?.route, tabs: m.tabs().map(t => t.route).sort(), box: document.querySelector('#chat-input')?.value || '', files: document.querySelector('#attach-strip')?.childElementCount || 0,
    said: [...document.querySelectorAll('.toast')].map(n => n.textContent).join(' | '), kept: Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:') && localStorage.getItem(k).includes('kiln free')).length }))`);
  const clear = async () => { for (const id of [A, made]) if (live.liveRuns[id]) { live.liveFinish(id); delete live.liveRuns[id]; } await delay(300); delete chatsOf[made]; chatsOf[A].messages = chatsOf[A].messages.filter(m => m.content !== words); demoState.tabMotion.sent = [];
    await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:')).forEach(k => localStorage.removeItem(k)); import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })"); };
  demoState.tabMotion.upload = 20;
  try {
    // `to`: a tab's address, or how else the person leaves; `at`: how long after Enter.
    const CASES = [['chat 2', { to: chatRoute(B), at: 500 }], ['chat 2, with a file', { to: chatRoute(B), at: 500, file: true }], ['chat 2, late', { to: chatRoute(B), at: 1050 }], ['Notes', { to: '/notes', at: 500 }], ['Notes, with a file', { to: '/notes', at: 500, file: true }]];
    for (const [name, { to, at, file }] of CASES) {
      delete demoState.tabMotion.makes; await clear(); await only(['/', chatRoute(B), '/notes']); await go('/notes'); await go('/'); await delay(300);
      if (file) await pick();
      demoState.tabMotion.makes = 1200; await write(); await delay(120); const fire = await press(tabAt(to)); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(at); fire();
      await delay(2600); await settled(); const end = await where(), sent = demoState.tabMotion.sent;
      const note = to === '/notes';
      check(`Home, then ${name}: the message went to its new chat, once`, () => assert.deepEqual(sent, [{ chat: made, words, files: file ? 1 : 0 }]));
      check(`Home, then ${name}: that tab's page stays`, () => assert.deepEqual([end.view, end.shown, end.address, end.open, end.box, end.files], note ? ['notes', '', '/notes', '/notes', '', 0] : ['chat', B, chatRoute(B), chatRoute(B), '', 0]));
      check(`Home, then ${name}: no tab is lost, and the one it was sent from has the new chat`, () => assert.deepEqual(end.tabs, [chatRoute(B), chatRoute(made), '/notes']));
      check(`Home, then ${name}: the words are not kept as well`, () => assert.equal(end.kept, 0));
      if (end.tabs.includes(chatRoute(made))) {
        const its = await js(`${T}.then(m => m.tabs().find(t => t.route === ${q(chatRoute(made))}).id)`); (await press(`document.querySelector('.wt-tab[data-tab-id="${its}"]')`))(); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(made)}`, 5000).catch(() => {}); await delay(700);
        const there = await js(`({ chat: document.querySelector('#chat-messages')?.dataset.sessionId, mine: [...document.querySelectorAll('#chat-messages .msg.user')].map(n => n.querySelector('.msg-body')?.textContent.trim()) })`);
        check(`Home, then ${name}: and it opens with the message in it`, () => assert.deepEqual(there, { chat: made, mine: [words] }));
      }
    }
    // AR300. The server does not take the message: its words and its file wait in that chat, it is said, and nothing goes out again by itself.
    for (const [name, refuse, dark] of [['the server says no', 'no'], ['the line breaks', 'drop'], ['the line breaks and the chat cannot be read', 'drop', true], ['it arrived and only the answer was lost', 'lost'], ['a tunnel says 502, and it arrives a moment later', 'gate']]) {
      Object.assign(demoState.tabMotion, { fail: 0 }); delete demoState.tabMotion.makes; await clear(); await only(['/', chatRoute(B), '/notes']); await go('/notes'); await go('/'); await delay(300); await pick();
      Object.assign(demoState.tabMotion, { makes: 1200, refuse, tries: [] }); await write(); await delay(120); const fire = await press(tabAt(chatRoute(B))); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(500); fire();
      if (dark) { await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(B)}`, 5000); demoState.tabMotion.fail = 503; }
      await js("(() => { window.__watch?.disconnect(); window.__toasts = []; window.__watch = new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes) if (n.classList?.contains('toast')) window.__toasts.push(n.textContent); }); window.__watch.observe(document.body, { childList: true, subtree: true }); return true; })()");
      await delay(refuse === 'drop' ? 7400 : 4400); demoState.tabMotion.fail = 0; await settled(); const end = await where(), told = (await js('window.__toasts')).join(' | '), back = refuse === 'no' || refuse === 'drop';
      check(`refused, ${name}: asked for once, as one message`, () => assert.deepEqual([demoState.tabMotion.tries.length, demoState.tabMotion.sent], [1, []]));
      check(`refused, ${name}: chat 2 stays as it is`, () => assert.deepEqual([end.shown, end.address, end.box, end.files], [B, chatRoute(B), '', 0]));
      check(`refused, ${name}: what is said`, () => assert.match(told, !back ? /^$/ : refuse === 'drop' ? /^(?!.*not sent).*not known whether your message arrived.*draft/ : /was not sent.*draft/));
      const its = await js(`${T}.then(m => m.tabs().find(t => t.route === ${q(chatRoute(made))})?.id)`); check(`refused, ${name}: its tab is there`, () => assert.ok(its)); if (!its) continue;
      (await press(`document.querySelector('.wt-tab[data-tab-id="${its}"]')`))(); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(made)}`, 5000).catch(() => {}); await delay(700); const there = await where();
      check(`refused, ${name}: ${back ? 'its words and its file wait there' : 'it is in its chat and nowhere else'}`, () => assert.deepEqual([there.shown, there.box, there.files, chatsOf[made].messages.length], back ? [made, words, 1, 0] : [made, '', 0, 1]));
      delete demoState.tabMotion.refuse; await delay(1500); check(`refused, ${name}: nothing goes out by itself`, () => assert.deepEqual([demoState.tabMotion.tries.length, demoState.tabMotion.sent], [1, []]));
      if (refuse === 'no') { await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(2000); check('refused, then sent by the person: once, with its file', () => assert.deepEqual(demoState.tabMotion.sent, [{ chat: made, words, files: 1 }])); }
      await js("document.querySelectorAll('#attach-strip .attach-chip > button[title=Remove]').forEach(n => n.click()); document.querySelector('#chat-input').value = ''; document.querySelector('#chat-input').dispatchEvent(new Event('input')); true");
    }
    // Back on the tab it was sent from before the chat is there: it opens in it, as if nothing had been pressed.
    delete demoState.tabMotion.makes; await clear(); await only(['/', chatRoute(B), '/notes']); await go('/notes'); await go('/'); await delay(300);
    demoState.tabMotion.makes = 2600; await write(); await delay(120); const away = await press(tabAt(chatRoute(B))); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(400); away();
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(B)}`, 5000); await settled(); (await press(tabAt('/')))(); await delay(3600); await settled();
    const back = await where();
    check('Home, chat 2 and back: sent once, and the new chat is on the screen', () => assert.deepEqual([demoState.tabMotion.sent, back.shown, back.address, back.tabs, back.box, back.kept, back.said], [[{ chat: made, words, files: 0 }], made, chatRoute(made), [chatRoute(B), chatRoute(made), '/notes'], '', 0, '']));
    // From a chat, with a file: it is looked at first, and chat 2 is pressed meanwhile. Its message is not chat 2's.
    delete demoState.tabMotion.makes; await clear(); await only([chatRoute(A), chatRoute(B), '/notes']); await go('/notes');
    for (const to of [chatRoute(B), '/notes']) {
      delete demoState.tabMotion.makes; await clear(); await go(chatRoute(A)); await delay(300); await pick();
      demoState.tabMotion.makes = 1200; await write(); await delay(120); const fire = await press(tabAt(to)); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(400); fire();
      await delay(2400); await settled(); const end = await where();
      check(`a chat with a file, then ${to === '/notes' ? 'Notes' : 'chat 2'}: sent to its own chat`, () => assert.deepEqual([demoState.tabMotion.sent, end.open, end.shown, end.box, end.files, end.kept], [[{ chat: A, words, files: 1 }], to, to === '/notes' ? '' : B, '', 0, 0]));
      await go(chatRoute(A)); await delay(500); const own = await where();
      check('and nothing of it is left to send again', () => assert.deepEqual([own.box, own.files], ['', 0]));
    }
  } finally { delete demoState.tabMotion.makes; delete demoState.tabMotion.refuse; demoState.tabMotion.fail = 0; demoState.tabMotion.upload = 0; await clear(); }
  console.log('SENT: checked');
};

// AR300 in a chat that is open: Enter there, another tab, and only then the server's no (or no answer at all).
module.exports.left = async ({ js, win, waitFor, delay, demoState, live, press, tabAt, go, only, chatRoute, chats, made, chatsOf, settled, wrong }) => {
  const [A, B] = chats, words = 'Is the kiln free on Friday?', motion = demoState.tabMotion;
  const check = (name, fn) => { try { fn(); } catch (error) { wrong.push(`left, ${name}: ${String(error.message).slice(0, 700)}`); } };
  const enter = () => { for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' }); };
  const write = text => js(`(() => { const n = document.querySelector('#chat-input'); n.focus(); return document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
  const pick = async () => { await js(`(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'kiln.txt', { type: 'text/plain' })); const n = [...document.querySelectorAll('#view-content input[type=file]')].find(x => !x.capture); n.files = data.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await waitFor("document.querySelector('#attach-strip')?.childElementCount > 0", 4000); };
  const where = () => js("({ shown: document.querySelector('#chat-messages')?.dataset.sessionId || '', box: document.querySelector('#chat-input')?.value || '', files: document.querySelector('#attach-strip')?.childElementCount || 0, mine: [[...document.querySelectorAll('#chat-messages .msg.user')].filter(n => n.textContent.includes('Is the kiln free on Friday?')).length, document.querySelectorAll('#chat-messages .msg-failed').length] })");
  const empty = () => js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:')).forEach(k => localStorage.removeItem(k)); document.querySelectorAll('#attach-strip .attach-chip > button[title=Remove]').forEach(n => n.click()); (n => { n.value = ''; n.dispatchEvent(new Event('input')); })(document.querySelector('#chat-input')); true");
  motion.upload = 20; await only([chatRoute(A), chatRoute(B), '/notes']);
  try {
    for (const [name, refuse, to, more] of [['the server says no, chat 2 pressed', 'no', chatRoute(B)], ['the server says no, Notes pressed', 'no', '/notes'], ['no answer, chat 2 pressed', 'drop', chatRoute(B)], ['no answer, and the same words stood there before', 'drop', chatRoute(B)], ['it arrived, only the answer was lost', 'lost', chatRoute(B)],
      ['a tunnel says 502 and it arrives a moment later', 'gate', chatRoute(B)], ['a tunnel says 502 and it arrives while the chat stays open', 'gate', null],
      ['the server says no, and more is written there meanwhile', 'no', chatRoute(B), 'And on Saturday?'], ['the server says no while the chat stays open', 'no', null]]) {
      delete motion.makes; await go(chatRoute(A)); await empty(); await pick(); await write(words); await delay(150); if (/same words/.test(name)) chatsOf[A].messages.push({ role: 'user', ts: Date.now() / 1000 + 5, content: words }); const had = chatsOf[A].messages.length;
      Object.assign(motion, { makes: 20, refuse, refuseAfter: more ? 2600 : 1100, tries: [], took: [], sent: [] });
      await js("(() => { window.__watch?.disconnect(); window.__toasts = []; window.__watch = new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes) if (n.classList?.contains('toast')) window.__toasts.push(n.textContent); }); window.__watch.observe(document.body, { childList: true, subtree: true }); return true; })()");
      const fire = to && await press(tabAt(to)); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(450);
      if (to) { fire(); await delay(700); if (more) { (await press(tabAt(chatRoute(A))))(); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${JSON.stringify(A)}`, 5000); await settled(); await write(more); await delay(100); (await press(tabAt(chatRoute(B))))(); } }
      await delay(refuse === 'drop' ? 6800 : 4200); await settled(); const away = await where(), told = (await js('window.__toasts')).join(' | '), back = refuse === 'no' || refuse === 'drop';
      if (to) check(`${name}: the page the person is on stays`, () => assert.deepEqual([away.shown, away.box, away.files], [to === '/notes' ? '' : B, '', 0]));
      if (to) check(`${name}: it is said`, () => assert.match(told, !back ? /^$/ : refuse === 'drop' ? /^(?!.*not sent).*not known whether.*draft/ : /was not sent.*draft/)); else { check(`${name}: and it is said once`, () => assert.match(told, back ? /^Your message was not sent[^|]*draft\.$/ : /^$/)); if (!back) check(`${name}: its question stands there once, and no failed card`, () => assert.deepEqual(away.mine, [1, 0])); await go(chatRoute(B)); await delay(300); }
      delete motion.refuse; await go(chatRoute(A)); await delay(400); const there = await where();
      check(`${name}: ${back ? 'the words and the file are there again' : 'it is in its chat and nowhere else'}`, () => assert.deepEqual([there.shown, there.box, there.files, chatsOf[A].messages.length - had], back ? [A, more ? `${words}\n\n${more}` : words, 1, 0] : [A, '', 0, 1]));
      check(`${name}: one message, and nothing goes out by itself`, () => assert.deepEqual([motion.tries.length, motion.sent], [1, []]));
      chatsOf[A].messages = chatsOf[A].messages.filter(m => m.content !== words);
    }
    // AR307. The chat stays open, the answer is lost and the message turns out to be there: the chat is read again. A file picked meanwhile
    // and the place the person reads at stay.
    for (const [name, refuse] of [['a tunnel says 502', 'gate'], ['only the answer was lost', 'lost']]) {
      delete motion.makes; await go(chatRoute(A)); await empty(); const had = chatsOf[A].messages.length; Object.assign(motion, { makes: 20, refuse, refuseAfter: 1100, tries: [], took: [], sent: [] });
      const place = () => js("(() => { const list = document.querySelector('#chat-messages'), top = list.getBoundingClientRect().top, first = [...list.children].findIndex(n => n.getBoundingClientRect().bottom > top + 1); return [first, Math.round(list.children[first].getBoundingClientRect().top - top)]; })()");
      await write(words); await delay(120); enter(); await delay(400); await pick(); await write('And on Sat'); await js("document.querySelector('#chat-messages').scrollTop = 2600, true"); await delay(500); const read = await place(), before = await js("window.__firstCard = document.querySelector('#chat-messages').firstElementChild, true");
      await delay(4600); await settled(); const now = await where(), then = await place(), again = await js("window.__firstCard !== document.querySelector('#chat-messages').firstElementChild");
      check(`${name} while the chat stays open: it was read again`, () => assert.deepEqual([before, again, chatsOf[A].messages.length - had], [true, true, 1]));
      check(`${name} while the chat stays open: the file picked and the words typed meanwhile are still there`, () => assert.deepEqual([now.shown, now.files, now.box], [A, 1, 'And on Sat']));
      check(`${name} while the chat stays open: the person reads on where they were`, () => assert.ok(then[0] === read[0] && Math.abs(then[1] - read[1]) <= 2, JSON.stringify([read, then])));
      delete motion.refuse; if (live.liveRuns[A]) { live.liveFinish(A); delete live.liveRuns[A]; } await empty(); chatsOf[A].messages = chatsOf[A].messages.filter(m => m.content !== words);
    }
    // AR304. The New chat draft begins with the same words as a message on its way from an open chat: it is another text, and stays whole.
    const mine = `${words} Then plan the trip to the coast.`;
    delete motion.makes; await only(['/', chatRoute(A), chatRoute(B)]); await go('/'); await empty(); await write(mine); await delay(500); await go(chatRoute(A)); await js("document.querySelectorAll('#attach-strip .attach-chip > button[title=Remove]').forEach(n => n.click()); (n => { n.value = ''; n.dispatchEvent(new Event('input')); })(document.querySelector('#chat-input')); true"); await pick();
    Object.assign(motion, { makes: 1200, sent: [] }); await write(words); await delay(120); { const fire = await press(tabAt(chatRoute(B))); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(400); fire(); }
    await delay(3000); await settled(); const other = await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:')).map(k => JSON.parse(localStorage.getItem(k))?.text).filter(Boolean)");
    check('a New chat draft with the same beginning', () => assert.deepEqual([motion.sent, other], [[{ chat: A, words, files: 1 }], [mine]])); if (live.liveRuns[A]) { live.liveFinish(A); delete live.liveRuns[A]; }
    // AR305. A sent picture's preview is let go; one that comes back has a preview of its own, until it is taken off.
    await js("(() => { const u = window.__urls = new Set(), make = URL.createObjectURL, drop = URL.revokeObjectURL; window.__urlsBack = () => { URL.createObjectURL = make; URL.revokeObjectURL = drop; }; URL.createObjectURL = f => { const x = make.call(URL, f); u.add(x); return x; }; URL.revokeObjectURL = x => { u.delete(x); drop.call(URL, x); }; return true; })()");
    const picture = async () => { await js("(() => { const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0)), data = new DataTransfer(); data.items.add(new File([bytes], 'kiln.png', { type: 'image/png' })); const n = [...document.querySelectorAll('#view-content input[type=file]')].find(x => !x.capture); n.files = data.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await waitFor("!!document.querySelector('#attach-strip .attach-chip-preview')", 4000); };
    const held = () => js("[window.__urls.size, document.querySelector('#attach-strip .attach-chip-preview')?.naturalWidth || 0]");
    for (const [name, refuse, to] of [['sent', null, null], ['sent, then chat 2 pressed', null, chatRoute(B)], ['refused, then chat 2 pressed', 'no', chatRoute(B)]]) {
      delete motion.makes; await go(chatRoute(A)); await empty(); await picture(); Object.assign(motion, { makes: 600, tries: [], sent: [], refuse, refuseAfter: 900 }); await write(words); await delay(120);
      const fire = to && await press(tabAt(to)); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(300); if (to) fire(); await delay(3000); await settled(); if (live.liveRuns[A]) { live.liveFinish(A); delete live.liveRuns[A]; }
      if (to) { delete motion.makes; await go(chatRoute(A)); await delay(400); } const now = await held(); check(`a picture, ${name}`, () => assert.deepEqual([now, motion.sent.length], refuse ? [[1, 1], 0] : [[0, 0], 1]));
      delete motion.refuse; await empty(); const after = await held(); check(`a picture, ${name}: nothing of it is kept`, () => assert.equal(after[0], 0)); chatsOf[A].messages = chatsOf[A].messages.filter(m => m.content !== words);
    }
    await js('window.__urlsBack(), true');
    // AR301. Typed on after Enter, while Home's chat is still being made: it waits, and does not go out with nobody asking.
    for (const [name, to] of [['typed on after Enter on Home', null], ['typed on after Enter on Home, then chat 2 pressed', chatRoute(B)]]) {
      delete motion.makes; delete chatsOf[made]; await only(['/', chatRoute(B), '/notes']); await go('/notes'); await go('/'); await empty(); Object.assign(motion, { makes: 1500, sent: [] });
      await write(words); await delay(150); const fire = to && await press(tabAt(to)); await js("document.querySelector('#chat-input').focus(), true"); enter(); await delay(500); await write(' And on Saturday?'); await delay(200); if (to) fire();
      await delay(4200); await settled(); const end = await where(); let home = null;
      check(`${name}: what was sent`, () => assert.deepEqual(motion.sent, [{ chat: made, words, files: 0 }]));
      if (to) { check(`${name}: chat 2 stays as it is`, () => assert.deepEqual([end.shown, end.box], [B, ''])); home = await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:') && localStorage.getItem(k)).map(k => localStorage.getItem(k))"); check(`${name}: the rest waits as a draft`, () => assert.ok(home.length === 1 && /And on Saturday\?/.test(home[0]) && !home[0].includes(words), JSON.stringify(home))); }
      else check(`${name}: the rest waits in the new chat's box`, () => assert.deepEqual([end.shown, end.box.trim()], [made, 'And on Saturday?']));
      if (live.liveRuns[made]) { live.liveFinish(made); delete live.liveRuns[made]; } await delay(900);
      check(`${name}: and does not go out by itself`, () => assert.equal(motion.sent.length, 1));
      await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:')).forEach(k => localStorage.removeItem(k)); true");
    }
    delete chatsOf[made]; await only([chatRoute(A), chatRoute(B), '/notes']);
  } finally { for (const key of ['makes', 'refuse', 'refuseAfter', 'tries', 'took']) delete motion[key]; motion.upload = 0; await go(chatRoute(A)); await empty(); if (live.liveRuns[A]) { live.liveFinish(A); delete live.liveRuns[A]; } }
  console.log('LEFT: checked');
};

// A connection is added while a chat on a model of its own is open: it stays on that model, by name and when its effort is changed.
module.exports.pick = async ({ js, win, delay, demoState, live, go, only, chatRoute, chats, chatsOf, wrong }) => {
  const [A, B] = chats, motion = demoState.tabMotion, was = { ...chatsOf[A] };
  const check = (name, fn) => { try { fn(); } catch (error) { wrong.push(`pick, ${name}: ${String(error.message).slice(0, 500)}`); } };
  const levels = ['low', 'medium', 'high'].map(effort => ({ effort, description: effort })), model = (id, display_name) => ({ id, display_name, description: display_name, alias: null, default_effort: 'medium', supported_efforts: levels });
  const label = () => js("[document.querySelector('#chat-model-btn .mep-btn-name')?.textContent, document.querySelector('#chat-model-btn .mep-btn-eff')?.textContent]");
  try {
    motion.lists = { '/api/models/choices': [{ id: 'mz', name: 'Kiln models', model: 'kiln-usual', kind: 'claude_cli', mark: 'claude', default: true }], '/api/models/mz/catalog': [model('kiln-usual', 'Kiln Usual'), model('kiln-own', 'Kiln Own')] };
    Object.assign(chatsOf[A], { model_endpoint_id: 'mz', model_override: 'kiln-own', model_effort: 'low' });
    await only([chatRoute(A), chatRoute(B)]); await go(chatRoute(B)); await go(chatRoute(A)); await delay(500);
    const first = await label(); check('the chat is on its own model', () => assert.deepEqual(first, ['Kiln Own', 'Low']));
    await js("document.dispatchEvent(new CustomEvent('kairos:models-changed', { detail: {} })), true"); await delay(900);
    const named = await label(); check('a connection was added: the button names the same model and effort', () => assert.deepEqual(named, ['Kiln Own', 'Low']));
    await js("document.querySelector('#chat-model-btn').click(), true"); await delay(300); await js("document.querySelector('.mep-slider').focus(), true"); for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'End' }); await delay(700);
    check('its effort is changed: the chat keeps its model', () => assert.deepEqual((motion.picks || []).map(p => [p.model_endpoint_id, p.model_override, p.effort]), [['mz', 'kiln-own', 'high']]));
  } finally { delete motion.lists; delete motion.picks; for (const key of ['model_override', 'model_effort']) delete chatsOf[A][key]; Object.assign(chatsOf[A], was); await js("document.dispatchEvent(new CustomEvent('kairos:models-changed', { detail: {} })), true"); await go(chatRoute(B)); }
  console.log('PICK: checked');
};

// A chat brought in by a tab stands where it belongs in the first picture that shows it, and stays there: at its end (a long chat, also
// with pictures that come late), or where it was read when it has a kept place, with Jump to latest beside it. Looked at after each
// frame's layout, as it is painted.
module.exports.stand = async ({ js, win, waitFor, delay, demoState, press, tabAt, go, only, chatRoute, chats, chatsOf, settled, wrong }) => {
  const [A, B] = chats, motion = demoState.tabMotion, q = JSON.stringify, was = chatsOf[B].messages, rows = [];
  const check = (name, right, seen) => { if (!right) wrong.push(`stand, ${name}: ${q(seen)}`.slice(0, 700)); };
  const EYE = `(() => { const lit = window.__lit = new Set(), shows = window.__shows = () => [...document.querySelectorAll('#chat-main > *, #chat-main > * > *')].filter(n => { const s = getComputedStyle(n); if (+s.opacity <= .02 || s.visibility !== 'visible' || !n.offsetWidth || !(n.childElementCount || n.textContent || s.backgroundImage !== 'none' || s.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(s.borderTopWidth))) return false; let own = 1; for (let p = n.parentElement; p; p = p.parentElement) own *= +getComputedStyle(p).opacity; return own > .02; }), before = new Set(shows()); const seen = window.__stood = [], tick = document.body.appendChild(document.createElement('i')); tick.style.cssText = 'position:fixed;left:-99px;top:0;width:1px;height:1px'; let turn = 0; let inner = tick; const after = []; for (let i = 0; i < 8; i++) { const next = inner.appendChild(document.createElement('i')), one = new ResizeObserver(() => { next.style.width = (turn % 50 + 2) + 'px'; }); next.style.cssText = 'display:block;width:1px;height:1px'; one.observe(inner); after.push(one); inner = next; } const t0 = performance.now();
    const eye = new ResizeObserver(() => { const list = document.querySelector('#chat-messages'); if (!turn || list?.dataset.sessionId !== ${q(B)} || !list.childElementCount) return; let k = 1; for (let n = list; n; n = n.parentElement) k *= +getComputedStyle(n).opacity;
      if (k < .02) return; const top = list.getBoundingClientRect().top, first = [...list.children].findIndex(n => n.getBoundingClientRect().bottom > top + 1), jump = document.querySelector('#chat-main .jump-latest');
      for (const n of shows()) if (!before.has(n)) lit.add(n);
      seen.push({ t: Math.round(performance.now() - t0), gap: Math.round((list.scrollHeight - list.scrollTop - list.clientHeight) * 10) / 10, first, at: Math.round((list.children[first].getBoundingClientRect().top - top) * 10) / 10, jump: !!jump?.classList.contains('is-shown'), blur: [+getComputedStyle(list).getPropertyValue('--top-blur'), +!!list.closest('.has-top-blur')], due: Math.round(Math.min(1, list.scrollTop / 64) * 20) / 20, arrow: +getComputedStyle(document.querySelector('#chat-send > svg')).opacity, strip: Math.round((list.querySelector('.work-strip > summary')?.getBoundingClientRect().top ?? 0) - top), low: list.clientHeight, pictures: [...list.querySelectorAll('img')].filter(n => n.src.includes('/api/chat/images/') && n.naturalWidth).length }); });
    eye.observe(inner); const step = () => { tick.style.width = (++turn % 50 + 2) + 'px'; if (performance.now() - t0 < 1900) requestAnimationFrame(step); else setTimeout(() => { eye.disconnect(); after.forEach(one => one.disconnect()); tick.remove(); window.__stoodAll = true; }, 40); }; window.__stoodAll = false; requestAnimationFrame(step); return true; })()`;
  const look = async (name, from, before) => {
    await go(from); await delay(500); if (before) await before();
    const fire = await press(tabAt(chatRoute(B))); await js(EYE); fire(); await waitFor('window.__stoodAll', 6000); await settled();
    // What stands there unseen when all is over was not seen on the way in either, unless it went out with the page before.
    const ghosts = await js("[...window.__lit].filter(n => n.isConnected && (+getComputedStyle(n).opacity < .02 || getComputedStyle(n).visibility !== 'visible')).map(n => String(n.className))"); check(`${name || 'the way in'} from ${from}: nothing showed that is not there`, !ghosts.length, ghosts);
    return js('window.__stood');
  };
  const ends = (name, seen) => { check(`${name}: at its end in the first picture`, seen.length > 20 && seen[0].gap <= 1.5, seen.slice(0, 4)); const off = seen.filter(x => x.gap > 1.5); check(`${name}: and in every one after`, !off.length, off.slice(0, 4)); rows.push([name, seen[0], off.length]); };
  await only([chatRoute(A), chatRoute(B), '/calendar']);
  try {
    for (const [from, at] of [['Calendar', '/calendar'], ['a chat', chatRoute(A)]]) {
      for (const again of ['', ', again']) { const seen = await look('', at); ends(`from ${from}${again}`, seen);
        // AR312: Send's arrow is there with the bar; it pops in only where Send turns into Stop, or back.
        const grows = seen.filter(x => x.arrow < 1); check(`from ${from}${again}: Send has its arrow from the first picture`, seen.length > 20 && !grows.length, grows.slice(0, 3)); }
      const pops = await js("import('/static/js/chatComposerBar.js').then(async m => { const send = document.querySelector('#chat-send'), out = []; for (const busy of [true, false]) { m.paintSend(send, busy); out.push(send.querySelector('svg').getAnimations().map(a => a.animationName).join()); await new Promise(r => setTimeout(r, 60)); } return out; })");
      check(`from ${from}: Send into Stop and back still pops in`, q(pops) === q(['chat-send-swap', 'chat-send-swap']), pops);
      chatsOf[B].messages = was.map((m, i) => i % 2 === 0 && i > was.length - 9 ? { ...m, image_attachment_ids: [`late-${rows.length}-${i}`, `late-${rows.length}-${i}-b`] } : m); motion.pictures = 500; await delay(1700);
      const seen = await look('', at); ends(`from ${from}, late pictures`, seen); check(`from ${from}: the pictures came late, and came`, seen[0]?.pictures === 0 && seen.at(-1)?.pictures > 0, [seen[0], seen.at(-1)]);
      // The person scrolls up before the pictures are there: nobody pulls them back.
      chatsOf[B].messages = was.map((m, i) => i % 2 === 0 && i > was.length - 9 ? { ...m, image_attachment_ids: [`late-${rows.length}-${i}`] } : m); motion.pictures = 1100; await delay(1700);
      await go(at); await delay(500); const open = await press(tabAt(chatRoute(B))); await js(EYE); open(); await delay(420);
      const box = await js("(r => ({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }))(document.querySelector('#chat-messages').getBoundingClientRect())");
      win.webContents.sendInputEvent({ type: 'mouseWheel', ...box, deltaX: 0, deltaY: 300, canScroll: true }); await waitFor('window.__stoodAll', 6000);
      const moved = await js('window.__stood'), last = moved.at(-1), then = moved.filter(x => !x.pictures && x.gap > 100).at(-1);
      check(`from ${from}, scrolled up before the pictures came: left where the person went`, !!then && last.pictures > 0 && last.first === then.first && Math.abs(last.at - then.at) <= 2, { then, last }); rows.push([`from ${from}, scrolled up first`, last, 0]);
      chatsOf[B].messages = was; delete motion.pictures; await delay(1700);
      // AR308. At the end the person opens the last reply's steps before the pictures are there: they are reading those, and a picture further up
      // does not throw them past it. By mouse and by keyboard.
      const steps = Array.from({ length: 24 }, (_, i) => ({ name: ['Read', 'Bash'][i % 2], kind: ['read', 'terminal'][i % 2], target: `part-${i}.txt`, ok: true, seconds: .1, at: was.at(-1).ts - 30 + i }));
      for (const by of ['mouse', 'keyboard']) {
        chatsOf[B].messages = was.map((m, i) => i === was.length - 1 ? { ...m, run_id: 'steps', work: { seconds: 30, answer_from: 0, more: 0, steps } } : i % 2 === 0 && i > was.length - 9 ? { ...m, image_attachment_ids: [`late-${rows.length}-${i}`] } : m); motion.pictures = 1300; await delay(1700);
        await go(at); await delay(500); const way = await press(tabAt(chatRoute(B))); await js(EYE); way(); await delay(600);
        const line = await js("(() => { const list = document.querySelector('#chat-messages'), s = list.querySelector('.work-strip > summary'), r = s?.getBoundingClientRect(); return s && { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2), hit: s.contains(document.elementFromPoint(r.left + 40, r.top + r.height / 2)) }; })()");
        if (by === 'mouse') for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: line?.x || 1, y: line?.y || 1, button: 'left', clickCount: 1 });
        else { await js("document.querySelector('#chat-messages .work-strip > summary')?.focus({ preventScroll: true }), true"); for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' }); }
        await waitFor('window.__stoodAll', 6000); const seen = await js('window.__stood'), open = await js("document.querySelector('#chat-messages .work-strip')?.open === true");
        const before = seen.filter(x => !x.pictures).at(-1), after = seen.at(-1);
        check(`from ${from}, steps opened by ${by}, then a late picture: opened, below the end, and the picture came`, !!line?.hit && open && before?.gap > 20 && after?.pictures > 0, { line, open, before, after });
        check(`from ${from}, steps opened by ${by}, then a late picture: what was opened is still in view`, !!after && after.strip >= before?.strip - 2 && after.strip < after.low, { before, after }); rows.push([`from ${from}, steps opened by ${by}`, { before: before?.strip, after: after?.strip, gap: before?.gap }, 0]);
      }
      chatsOf[B].messages = was; delete motion.pictures; await delay(1700);
      // A kept place: read further up, with a call going on (chatReadingPlace.js keeps it only then). Kept here by hand, as it was measured.
      await go(chatRoute(B)); await js("document.querySelector('#chat-messages').scrollTop = 2600, true"); await delay(700);
      const place = await js(`(() => { const list = document.querySelector('#chat-messages'), box = n => { const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }; window.__left = { clientHeight: list.clientHeight, scrollHeight: list.scrollHeight, scrollTop: list.scrollTop, own: box(list), cards: [...list.children].map(n => ({ ts: n.dataset.ts, msg: n.classList.contains('msg'), ...box(n) })) };
        const top = list.getBoundingClientRect().top, first = [...list.children].findIndex(n => n.getBoundingClientRect().bottom > top + 1); return { first, at: Math.round((list.children[first].getBoundingClientRect().top - top) * 10) / 10 }; })()`);
      const back = await look('', at, () => js(`import('/static/js/chatReadingPlace.js').then(m => { const l = window.__left, box = x => () => x; m.leaveReadingPlace(${q(B)}, { ...l, getBoundingClientRect: box(l.own), children: l.cards.map(c => ({ classList: { contains: () => c.msg }, dataset: { ts: c.ts }, getBoundingClientRect: box(c) })) }, true); return true; })`));
      const off = back.filter(x => x.first !== place.first || Math.abs(x.at - place.at) > 1.5);
      check(`from ${from}, a kept place: there in the first picture and in every one after`, back.length > 20 && !off.length, { place, first: back[0], off: off.slice(0, 3), n: off.length });
      check(`from ${from}, a kept place: Jump to latest shows`, back.at(-1)?.jump === true, back.at(-1)); rows.push([`from ${from}, kept place`, back[0], off.length]);
    }
    // The blur over the top is remembered from the last time. The chat became shorter or longer meanwhile, or the window another size:
    // the first picture has what is right now all the same. (It follows a scroll one frame later, so only the way in is looked at.)
    const short = [{ ...was[0] }, { ...was[1], content: 'Yes.' }], some = [{ ...was[0] }, { ...was[1] }, { ...was[2] }], size = win.getContentSize();
    const blurs = (name, seen, on) => { const x = seen[0]; check(`${name}: the blur over the top is right in the first picture`, !!x && x.blur[0] === x.due && x.blur[1] === +(x.due > 0) && (on === null || x.due > 0 === on), x); check(`${name}: and stays`, seen.every(y => y.blur[0] === x?.due), seen.filter(y => y.blur[0] !== x?.due).slice(0, 3)); rows.push([name, x, seen.filter(y => y.jump && y.gap <= 2).length]); };
    for (const [from, at] of [['Calendar', '/calendar'], ['a chat', chatRoute(A)]]) {
      await look('', at); chatsOf[B].messages = short; await delay(1700); blurs(`from ${from}, shorter now`, await look('', at), false);
      chatsOf[B].messages = was; await delay(1700); blurs(`from ${from}, longer now`, await look('', at), true);
      chatsOf[B].messages = some; await delay(1700); await look('', at); const seen = [];
      for (const [name, height] of [['a lower window', 520], ['a higher window', 1400]]) { const x = await look('', at, async () => { win.setContentSize(size[0], height); await delay(600); }); blurs(`from ${from}, ${name}`, x, null); seen.push(x[0]?.due > 0); }
      check(`from ${from}: only the lower window has a blur`, q(seen) === '[true,false]', seen); win.setContentSize(...size); chatsOf[B].messages = was; await delay(1700);
    }
  } finally { chatsOf[B].messages = was; delete motion.pictures; }
  for (const [name, first, off] of rows) console.log(`STAND ${name}: ${q(first)}, off ${off}`);
};

module.exports.kept = async ({ js, waitFor, delay, demoState, press, tabAt, go, only, chatRoute, chats, settled, wrong, report }) => {
  const [A, B] = chats, out = {};
  await only([chatRoute(A), chatRoute(B)]);
  const on = id => waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${JSON.stringify(id)}`, 8000);
  const to = async id => { (await press(tabAt(chatRoute(id))))(); await on(id); await settled(); };
  const files = () => js("document.querySelector('#attach-strip').childElementCount");
  const pick = () => js(`(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'kiln.txt', { type: 'text/plain' })); const n = [...document.querySelectorAll('#view-content input[type=file]')].find(x => !x.capture); n.files = data.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  // A strip drawn again after the change shows a file that went along unseen (it is drawn on the next pick).
  const redraw = async () => { const before = await files(); await pick(); await waitFor("document.querySelector('#attach-strip').childElementCount > 0", 4000); await delay(300); const now = await files(); await js("document.querySelectorAll('#attach-strip .attach-chip > button[title=Remove]').forEach(n => n.click()); true"); return Math.max(before, now - 1); };
  const clear = async () => { for (const id of [A, B]) { await go(chatRoute(id)); await js("document.querySelectorAll('#attach-strip .attach-chip > button[title=Remove]').forEach(n => n.click()); true"); } await go(chatRoute(A)); };
  const where = async () => { const inB = await redraw(); await to(A); await delay(300); const inA = await files(); await clear(); return { 'in chat 2': inB, 'back in chat 1': inA }; };
  demoState.tabMotion.upload = 20;
  await pick(); await waitFor("document.querySelector('#attach-strip').childElementCount > 0", 4000); await to(B); await delay(300);
  out['a picked file'] = await where();
  demoState.tabMotion.upload = 1500; await pick(); await delay(100); demoState.tabMotion.upload = 20; await to(B); await delay(1900);
  out['a file still uploading'] = await where();
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const could = await js(`(() => { try { window.jarvis = { ...(window.jarvis || {}), screenGrab: { capture: () => new Promise(done => setTimeout(() => done('${PNG}'), 1200)) } }; } catch {} return typeof window.jarvis?.screenGrab?.capture === 'function'; })()`);
  if (could) {
    await js(`document.querySelector('[aria-label="Capture from this device"]').click(); true`); await delay(100); await to(B); await delay(1800);
    out['a screenshot being taken'] = await where();
  }
  // The microphone: a made-up one that counts what still listens.
  await js(`(() => { const ac = new AudioContext(); window.__mic = { real: navigator.mediaDevices.getUserMedia, live: 0, asked: 0 }; navigator.mediaDevices.getUserMedia = async () => { window.__mic.asked++; window.__mic.live++; const stream = ac.createMediaStreamDestination().stream; stream.getTracks().forEach(t => { const stop = t.stop.bind(t); let over = false; t.stop = () => { if (!over) window.__mic.live--; over = true; stop(); }; }); return stream; }; return true; })()`);
  demoState.tabMotion.speech = true;
  const input = value => js(`(() => { const n = document.querySelector('#chat-input'); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await input('said so far'); await js("document.querySelector('#chat-mic').click(); true");
  await waitFor("document.querySelector('#chat-mic').classList.contains('recording')", 4000); await to(B); await delay(500);
  const talk = await js("({ 'still listening': window.__mic.live, 'words in chat 2': document.querySelector('#chat-input').value, 'button in chat 2': document.querySelector('#chat-mic').classList.contains('recording') })");
  await to(A); await delay(300);
  out['a running dictation'] = { ...talk, 'words back in chat 1': await js("document.querySelector('#chat-input').value") };
  await input('');
  // Open Mic is what the button does on a Kairos without calls in chats.
  demoState.chatCalls = false; await js("import('/static/js/chatCall.js').then(m => { m._forgetFeatures(); return true; })");
  await js("document.querySelector('#chat-openmic').click(); true");
  const started = await waitFor("window.__mic.live > 0", 4000).then(() => true, () => false);
  if (started) { await delay(300); await to(B); await delay(500);
    out['Open Mic'] = await js("({ 'still listening': window.__mic.live, 'shown as on in chat 2': document.querySelector('#chat-openmic').classList.contains('active') })"); await to(A); }
  else out['Open Mic'] = 'did not start in this check';
  delete demoState.chatCalls; demoState.tabMotion.speech = false; demoState.tabMotion.upload = 0;
  await js("navigator.mediaDevices.getUserMedia = window.__mic.real; import('/static/js/chatCall.js').then(m => { m._forgetFeatures(); return true; })");
  for (const [what, found] of Object.entries(out)) {
    console.log(`KEPT ${what}: ${JSON.stringify(found)}`);
    if (typeof found === 'object' && 'back in chat 1' in found && (found['in chat 2'] !== 0 || found['back in chat 1'] !== 1)) wrong.push(`kept, ${what}: ${JSON.stringify(found)}`);
    if (found['still listening']) wrong.push(`kept, ${what}: the microphone is still on`);
  }
  if (!could) wrong.push('kept: the screenshot could not be tried here');
  return out;
};

module.exports.gone = async ({ js, win, waitFor, delay, base, demoState, press, tabAt, go, only, chatRoute, chats, settled, wrong, T }) => {
  const [A, B] = chats, q = JSON.stringify, { standIns } = require('./chat-call-checks.cjs');
  const check = (name, fn) => { try { fn(); } catch (error) { wrong.push(`gone, ${name}: ${String(error.message).slice(0, 1200)}`); } };
  const seen = "n => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden'";
  // Home's prompt says one of its own lines, another one each time (homeWords.js): that it is one of them is what is compared.
  const page = async () => ({ ...await js(PAGE), ...await js(`import('/static/js/homeWords.js').then(words => { const seen = ${seen}, input = document.querySelector('#chat-input'); return {
    says: words.HOME_PLACEHOLDERS.includes(input.placeholder) ? 'a line of Home' : input.placeholder, readOnly: input.readOnly, blocked: !!document.querySelector('.cb-blocked'),
    call: seen(document.querySelector('.chat-call-bar')), inCall: document.querySelectorAll('.is-in-call').length,
    tasks: [...document.querySelectorAll('.bg-tasks-pill')].filter(seen).map(n => n.textContent.trim()),
    context: [...document.querySelectorAll('.usage-ring-root')].filter(seen).map(n => n.querySelector('.usage-ring').getAttribute('aria-label') + ' | ' + n.querySelector('.usage-ring-ctx-chip')?.textContent + ' | ' + n.querySelector('.usage-ring-context')?.textContent) }; })`) });
  const onChat = id => waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && !document.querySelector('.chat-opening')`, 8000);
  const home = () => waitFor("!document.querySelector('#chat-messages')?.childElementCount && document.documentElement.hasAttribute('data-home')", 8000);
  const same = (what, is, was) => { for (const part of Object.keys(was)) check(`${what}: ${part} is as on a fresh Home`, () => assert.deepEqual(is[part], was[part])); };
  const pia = { id: 'tm-pia', name: 'Pia', job: 'Designer', color: '#e7a3a0', avatar: { v: 4, shape: 'round', color: '#e7a3a0', eyes: 'round', glasses: 'none', extra: 'none', texture: 'none' }, avatar_image: null, mascot: true, mascot_expression: null, revision: 1 };
  const pill = "[...document.querySelectorAll('.bg-tasks-pill')].some(n => n.getClientRects().length)";
  try {
    // A fresh Home, read from a window that opened with it.
    await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:chat-draft:')).forEach(k => localStorage.removeItem(k)); true");
    await only([chatRoute(A), chatRoute(B), '/']);
    await go('/'); await win.loadURL(base + '/'); await waitFor("!!document.querySelector('#chat-input')", 15000); await home(); await delay(1800);
    await js(`${T}.then(m => { window.__tabIds = Object.fromEntries(m.tabs().map(t => [t.route, t.id])); document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); return true; })`); await delay(500);
    const fresh = await page();
    // Chat A: a bot that is off answers in it, a task runs in the background, its context is read.
    Object.assign(demoState.tabMotion, { background: [{ id: 't1', title: 'Watch the kiln', status: 'running', kind: 'shell', startedAt: Date.now() / 1000 - 60 }],
      with: { answerer: { session_id: A, can_change: true, bot: pia, status: 'off', pending: null, waiting: null, deleted: null, moved: null, model: { endpoint_id: 'm1', model: 'claude-sonnet-5-6', connected: true, name: 'Sonnet 5.6' }, approvals: 'Asks first', approval_mode: 'ask' }, answer_faces: { 'tm-pia': pia } } });
    const busy = async what => { await go(chatRoute(A)); await onChat(A); await waitFor(pill, 6000).catch(() => {}); await delay(900); const is = await page();
      check(`${what}: chat A has its bot, its task and its context`, () => assert.ok(is.tasks.length && (is.readOnly || is.blocked) && is.context.join() !== fresh.context.join(), q({ tasks: is.tasks, readOnly: is.readOnly, blocked: is.blocked, context: is.context, was: fresh.context }))); };
    await busy('the Home tab'); (await press(tabAt('/')))(); await home(); await settled(); await delay(1500);
    same('the Home tab', await page(), fresh);
    await only([chatRoute(A), chatRoute(B)]);
    await busy('a new tab'); (await press("document.querySelector('.wt-add')"))(); await home(); await settled(); await delay(1500);
    same('a new tab', await page(), fresh);
    await js(`${T}.then(m => m.closeTab(m.activeTab().id)).then(() => true)`); await settled();
    await busy('New chat in the page'); await js("document.querySelector('.chat-new-btn').click(), true"); await waitFor("!document.querySelector('#chat-messages').childElementCount", 6000); await delay(1800);
    same('New chat in the page', await page(), fresh);
    delete demoState.tabMotion.with; delete demoState.tabMotion.background;

    // A real call in A.
    await only([chatRoute(A), chatRoute(B)]); demoState.chatCalls = true;
    await js("localStorage.setItem('kairos:call-show-kept', 'off'); import('/static/js/chatCall.js').then(m => { m._forgetFeatures(); return true; })");
    await js(standIns.start);
    const call = async () => { await go(chatRoute(A)); await js("document.querySelector('#chat-openmic').click(), true"); await waitFor("document.querySelector('.chat-call-line')?.placeholder === 'Listening…' && !document.querySelector('.chat-call-bar').hidden", 15000); await delay(300); };
    const state = () => js(`(() => { const seen = ${seen}, f = document.querySelector('.chat-call-float'); return { bar: seen(document.querySelector('.chat-call-bar')), float: seen(f), held: !!f?.closest('[inert]'), ends: window.__chatCallTest.ends.length }; })()`);
    const mute = '.chat-call-float [data-device="mic"] .chat-call-mute';
    const muted = () => js(`document.querySelector(${q(mute)})?.getAttribute('aria-label')`);
    await call();
    check('the call is on in its own bar', () => {});
    (await press("document.querySelector('.wt-add')"))(); await home(); await settled(); await delay(400);
    const onHome = await state(); check('on a new tab the call is the floating one', () => assert.deepEqual(onHome, { bar: false, float: true, held: false, ends: 0 }));
    await js("document.querySelector('#chat-input').focus(), true"); win.webContents.sendInputEvent({ type: 'char', keyCode: 'k' }); await delay(200);
    const typed = await js("[document.querySelector('#chat-input').value, document.querySelector('.chat-call-line').value]");
    check('what is typed on the new tab is for the new chat', () => assert.deepEqual(typed, ['k', '']));
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await js(`${T}.then(m => m.closeTab(m.activeTab().id)).then(() => true)`); await settled(); await go(chatRoute(A)); await delay(300);
    const again = await state(); check('back in its chat the call has its bar again', () => assert.deepEqual(again, { bar: true, float: false, held: false, ends: 0 }));
    // B takes its time: the call can be muted meanwhile, and so it can on the way back to A.
    for (const [from, id] of [['to a slow chat', B], ['back to its own chat, slow', A]]) {
      demoState.tabMotion.wait = 3000; (await press(tabAt(chatRoute(id))))(); await delay(1700);
      const slow = await state(); check(`${from}: the floating call is there`, () => assert.deepEqual(slow, { bar: false, float: true, held: false, ends: 0 }));
      const before = await muted(); if (slow.float) (await press(`document.querySelector(${q(mute)})`))(); await delay(250); const now = await muted();
      check(`${from}: Mute works`, () => assert.ok(before && now && before !== now, `${before} then ${now}`));
      if (slow.float) (await press(`document.querySelector(${q(mute)})`))(); await onChat(id); await settled(); demoState.tabMotion.wait = 0; await delay(300);
    }
    const home2 = await state(); check('and in its chat it has its bar', () => assert.deepEqual(home2, { bar: true, float: false, held: false, ends: 0 }));
    // Its own chat read again while it is on the screen, and the read fails: the chat stays, with its call, and it is said.
    const reread = () => js(`import('/static/js/views/chat.js').then(m => { m.openSessionById(${q(A)}); return true; })`);
    const rows = () => js("document.querySelectorAll('#chat-messages .msg').length"), before = await rows();
    await delay(1600); demoState.tabMotion.fail = 503; await reread(); await delay(900);
    const kept = { ...await state(), rows: await rows(), failed: await js("!!document.querySelector('.chat-opening')"), locked: await js("!!document.querySelector('#chat-input').closest('[inert]')"), said: await js("[...document.querySelectorAll('.toast')].map(n => n.textContent).join()") };
    demoState.tabMotion.fail = 0;
    check('a chat on the screen stays when reading it again fails', () => { assert.deepEqual({ ...kept, said: /could not be refreshed/.test(kept.said) }, { bar: true, float: false, held: false, ends: 0, rows: before, failed: false, locked: false, said: true }); });
    await reread(); await delay(900); const back = { ...await state(), rows: await rows() };
    check('and is read again the next time', () => assert.deepEqual(back, { bar: true, float: false, held: false, ends: 0, rows: before }));
    // With no message yet there is nothing to keep on the screen: "Opening this chat…", and the call floats meanwhile.
    demoState.tabMotion.with = { messages: [] }; await delay(1600); await reread(); await delay(900); demoState.tabMotion.wait = 2600; await delay(1600); await reread(); await delay(1500);
    const bare = await state(); check('a chat without a message, read again and slow: the call floats', () => assert.deepEqual(bare, { bar: false, float: true, held: false, ends: 0 }));
    await delay(1600); const taken = await state(); check('and has its bar again once it is there', () => assert.deepEqual(taken, { bar: true, float: false, held: false, ends: 0 }));
    delete demoState.tabMotion.with; demoState.tabMotion.wait = 0; await delay(1600); await reread(); await delay(900);
    // B fails: the call can be ended there.
    demoState.tabMotion.fail = 503; await delay(1600);
    (await press(tabAt(chatRoute(B))))(); await waitFor("!!document.querySelector('.chat-opening.is-failed')", 6000); await settled(); await delay(300);
    const failed = await state(); check('with a failed chat the floating call is there', () => assert.deepEqual(failed, { bar: false, float: true, held: false, ends: 0 }));
    if (failed.float) (await press("document.querySelector('.chat-call-float-end')"))(); await waitFor('window.__chatCallTest.ends.length === 1', 5000).catch(() => {});
    const ended = await state(); check('and End ends it', () => assert.deepEqual(ended, { bar: false, float: false, held: false, ends: 1 }));
    demoState.tabMotion.fail = 0; if (ended.ends !== 1) await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall()?.controls.hangup(); return true; })");
    // In the moment the page is held: End in the call's own bar still ends it.
    await delay(600); await only([chatRoute(A), chatRoute(B)]); await call(); const count = (await state()).ends;
    const end = await js("(() => { const r = document.querySelector('.chat-call-bar .chat-call-end').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()");
    demoState.tabMotion.wait = 900; (await press(tabAt(chatRoute(B))))(); await delay(200);
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: end[0], y: end[1], button: 'left', clickCount: 1 });
    await delay(300); const held = await state(); check('End works while the page is held', () => assert.equal(held.ends, count + 1));
    await onChat(B); await settled(); demoState.tabMotion.wait = 0;
  } finally {
    Object.assign(demoState.tabMotion, { wait: 0, fail: 0 }); delete demoState.tabMotion.with; delete demoState.tabMotion.background; delete demoState.chatCalls;
    await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall()?.controls.hangup(); m._forgetFeatures(); return true; })").catch(() => {}); await delay(400);
    await js(standIns.stop); await js("localStorage.removeItem('kairos:call-show-kept'), true");
  }
  console.log('GONE: checked');
};
