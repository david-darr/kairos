// Letters typed at once after a change of chat, with real key presses: every one of them stands in the prompt of the chat that came, in the
// order they were pressed. ("hello" had become "llheo": the prompt had its focus back before the letters caught on the way were put in it,
// so they landed behind the ones typed meanwhile; and "hel": the tab strip took the focus back in the middle of a word.) Run with `ui-smoke --tab-typing-only`, in the setting of tab-motion-checks.cjs.
//   ways     a press on a tab, Ctrl+Tab, "+" and Ctrl+T, the open tab closed, a chat in the sidebar; to a bot's chat, from one, to Kip and from Kip;
//   person   who was writing in the chat before, and who was not; into an empty prompt and behind a draft kept there;
//   keys     all at once, and a key each 15, 30 and 45 ms (the suite takes 15 and 45; TYPING_ALL=1 takes everything, TYPING_ONLY some ways).
// A press on a chat in the sidebar, and a tab to a bot or Kip, give the prompt no focus: there the letters go nowhere (`none`), all of them.
//   elsewhere   going somewhere else before the chat is there: the letters are gone, and in no other prompt and no other draft (AR463).
//   fields      another field takes the focus before the chat is there: it keeps it, and every letter typed in it (AR480, AR483).
//   unseen      an Enter typed blind does not send what waited in the chat (AR481).
//   correct     keys that change a text, more of them than letters: no tab is closed (AR482).
// That may change to all of them in the prompt; never a part, never another order, never the chat that was left.
const WORD = 'hello there', DRAFT = 'Kept words. ';

module.exports = async ({ js, win, waitFor, delay, demoState, press, tabAt, go, only, chatRoute, chats, settled, wrong, T }) => {
  const [A, B] = chats, q = JSON.stringify, rows = [];
  const key = (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (!modifiers.length) win.webContents.sendInputEvent({ type: 'char', keyCode });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const word = async gap => { for (const letter of WORD) { key(letter === ' ' ? 'Space' : letter); if (gap) await delay(gap); } };
  // The page's own prompt: a chat's, a bot's and Kip's.
  const PROMPT = "[...document.querySelectorAll('#view-content textarea')].find(n => n.getClientRects().length && !n.closest('[role=dialog], .side-panel'))";
  const clear = () => js("(() => { Object.keys(localStorage).filter(k => /^(kairos:chat-draft:|kairos:bots?-draft)/.test(k)).forEach(k => localStorage.removeItem(k)); return true; })()");
  const say = text => js(`(() => { const n = ${PROMPT}; if (!n) return false; n.value = ${q(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const there = to => to === 'new' ? "document.documentElement.dataset.view === 'home' && !document.querySelector('#chat-messages')?.dataset.sessionId"
    : /^\/chats\//.test(to) ? `document.querySelector('#chat-messages')?.dataset.sessionId === ${q(to.split('/').at(-1))} && !document.querySelector('.chat-opening')`
      : `document.documentElement.dataset.view === ${q(to === '/kip' ? 'kip' : 'botsShell')} && !!${PROMPT}`;
  const onTab = to => async () => { const fire = await press(tabAt(to)); return () => fire(); };
  // Control is let go of before the first letter: that is when Ctrl+Tab changes the tab.
  const byKey = letter => async () => () => {
    const send = (type, keyCode, modifiers = []) => win.webContents.sendInputEvent({ type, keyCode, modifiers });
    send('keyDown', 'Control', ['control']); send('keyDown', letter, ['control']); send('keyUp', letter, ['control']); send('keyUp', 'Control');
  };
  const inSidebar = id => () => press(`[...document.querySelectorAll('.rd-chat-row[data-session-id="${id}"]')].find(n => n.getClientRects().length)`);
  const goes = [
    { name: 'a tab pressed', from: chatRoute(A), to: chatRoute(B), act: onTab(chatRoute(B)) },
    { name: 'Ctrl+Tab', before: chatRoute(B), from: chatRoute(A), to: chatRoute(B), act: byKey('Tab') },
    { name: '"+"', from: chatRoute(A), to: 'new', act: () => press("document.querySelector('.wt-add')"), made: true },
    { name: 'Ctrl+T', from: chatRoute(A), to: 'new', act: byKey('t'), made: true },
    { name: 'the open tab closed', before: chatRoute(B), from: chatRoute(A), to: chatRoute(B), act: () => press("document.querySelector('.wt-tab.is-active .wt-x')"), closes: true },
    { name: 'a chat in the sidebar', from: chatRoute(A), to: chatRoute(B), act: inSidebar(B), alone: true, none: true },
    { name: 'to a bot', from: chatRoute(A), to: '/bots/a1', act: onTab('/bots/a1'), none: true },
    { name: 'from a bot', from: '/bots/a1', to: chatRoute(B), act: onTab(chatRoute(B)) },
    { name: 'from a bot to a bot', from: '/bots/a1', to: '/bots/a2', act: onTab('/bots/a2'), none: true },
    { name: 'to Kip', from: chatRoute(A), to: '/kip', act: onTab('/kip'), none: true },
    { name: 'from Kip', from: '/kip', to: chatRoute(B), act: onTab(chatRoute(B)) },
  ];
  const restore = await require('./bots-check-support.cjs').isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: { state: 'idle', last_check_at: null, last_result: '' }, log: [] } });
  demoState.botsLive = true;
  await js("fetch('/api/front-desk/ensure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()).then(() => import('/static/js/kipCompanion.js')).then(m => m.refreshCompanion()).then(() => true)");
  const pick = process.env.TYPING_ONLY ? new RegExp(process.env.TYPING_ONLY) : null;
  const all = [chatRoute(A), chatRoute(B), '/bots/a1', '/bots/a2', '/kip'];
  for (const way of goes) {
    if (pick && !pick.test(way.name)) continue;
    let fresh = true;
    const all4 = [[true, ''], [true, DRAFT], [false, ''], [false, DRAFT]], every = process.env.TYPING_ALL === '1';
    for (const [writing, draft] of every ? all4 : way.none ? [all4[0], all4[3]] : all4.slice(0, 3)) for (const gap of every ? [0, 15, 30, 45] : way.none ? [30] : [15, 45]) {
      if (fresh || way.closes || way.alone) { await only(way.alone ? [chatRoute(A)] : all); fresh = false; }
      await clear();
      if (way.to !== 'new') { if (way.alone) await js(`import('/static/js/chatDrafts.js').then(m => { m.writeChatDraft(${q(B)}, ${q(draft)}); return true; })`); else { await go(way.to); await say(draft); await delay(350); } }
      else await js(`import('/static/js/chatDrafts.js').then(m => { m.writeChatDraft(null, ${q(draft)}); return true; })`);
      if (way.before) await go(way.before);
      await go(way.from); await say('');
      await js(writing ? `(${PROMPT})?.focus(), true` : 'document.activeElement?.blur(), true');
      const fire = await way.act();
      if (writing) await js(`(${PROMPT})?.focus(), true`);
      fire(); await word(gap);
      await waitFor(there(way.to), 8000).catch(() => {}); await settled(); await delay(350);
      const now = await js(`(() => { const n = ${PROMPT}; return { page: !!(${there(way.to)}), words: n?.value ?? null, caret: n?.selectionStart, focus: document.activeElement === n, on: document.activeElement?.className?.slice?.(0, 40) || document.activeElement?.tagName }; })()`);
      const left = /^\/chats\//.test(way.from) ? await js(`import('/static/js/chatDrafts.js').then(m => m.readChatDraft(${q(A)}))`) : '';
      const row = { way: way.name, writing, draft: !!draft, gap, ...now, left };
      rows.push(row); if (process.env.TAB_MOTION_REPORT === '1') console.log('TYPING ' + JSON.stringify(row));
      const whole = now.words === draft + WORD && now.focus && now.caret === now.words.length, nothing = way.none && now.words === draft;
      if (!now.page || !(whole || nothing) || left) wrong.push(`typing, ${way.name}, ${writing ? 'writing before' : 'not writing before'}, ${draft ? 'a draft there' : 'an empty prompt'}, ${gap} ms a key: "${draft + WORD}" became ${JSON.stringify({ ...now, left })}`);
      await say('');
      if (way.made) await js(`${T}.then(m => m.closeTab(m.activeTab().id)).then(() => true)`), await settled(), await delay(200);
    }
  }
  // AR463. The person types on the way to a chat that is slow to come and goes somewhere else before it is there. The letters were for that
  // chat: they stand in no other prompt and in no other draft, however the person got to it, and whenever.
  const C = 'c3c3c3c3c3c3', strays = [], open = (tab, options = {}) => js(`import('/static/js/app.js').then(m => { m.switchTab(${q(tab)}, ${q(options)}); return true; })`);
  // Where the prompt stands in every frame from here on: [ms, its middle, whether a press would hit it].
  const watchPrompt = () => js(`(() => { const me = window.__prompt = { frames: [], t0: performance.now(), stop: false }; const step = () => { if (me.stop) return; const n = ${PROMPT}, r = n?.getBoundingClientRect();
    if (r) { const y = Math.round(r.top + r.height / 2); me.frames.push([Math.round(performance.now() - me.t0), y, document.elementFromPoint(Math.round(r.left + 60), y) === n, document.querySelector('#chat-messages')?.dataset.sessionId || '']); } requestAnimationFrame(step); }; requestAnimationFrame(step); return true; })()`);
  // The prompt bar slides to its place where a chat opens without its tab (views/chat.js dockSlide, 380 ms, the same in 2.3.5), and who
  // presses in that time can miss it: 4 of 36 presses did (2026-12-27). So the press below waits until it stands, and the slide is told, with
  // a limit on the whole of it: 376 px in about 330 ms then (2.3.5: 288 px, the same time). What is left of it once the prompt can be pressed is
  // told only: 32 to 143 px, 148 to 215 ms, by the frame in which the page has come up far enough (2.3.5: 26 to 85 px, 147 to 203 ms).
  const SLIDES = { px: 380, ms: 450 }, slides = [];
  // Pressed once the prompt can be hit and stands still: a page that is still fading in takes no press.
  const pressPrompt = async () => {
    const spot = `(() => { const n = ${PROMPT}, r = n?.getBoundingClientRect(); if (!r) return null; const x = Math.round(r.left + 60), y = Math.round(r.top + r.height / 2); return document.elementFromPoint(x, y) === n && { x, y }; })()`;
    await waitFor(spot, 5000).catch(() => {}); await settled(); let at = await js(spot);
    for (let same = 0, i = 0; same < 3 && i < 30; i++) { await delay(60); const next = await js(spot); same = next && at && next.x === at.x && next.y === at.y ? same + 1 : 0; at = next; }
    if (at) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
    await delay(250);
  };
  const at = id => `document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && !document.querySelector('.chat-opening')`;
  const inBot = there('/bots/a1');
  const elsewhere = [
    ...[60, 200, 500].map(ms => ({ name: `a bot ${ms} ms later`, ms, then: async () => { await open('botsShell', { agentId: 'a1' }); await waitFor(inBot, 8000); }, prompt: '' })),
    ...[60, 200, 500].map(ms => ({ name: `Library ${ms} ms later, then another chat`, ms, then: async () => { await open('library'); await delay(900); await open('chat', { sessionId: C }); await waitFor(at(C), 8000); }, prompt: '' })),
    { name: 'Library, more letters there, then another chat', ms: 200, then: async () => { await open('library'); await delay(900); key('z'); key('z'); await delay(100); await open('chat', { sessionId: C }); await waitFor(at(C), 8000); }, prompt: '' },
    { name: 'Library, then a new chat', ms: 200, then: async () => { await open('library'); await delay(900); await open('home'); await waitFor(there('new'), 8000); }, prompt: '' },
    { name: 'a tab to a bot', ms: 200, then: async () => { (await press(tabAt('/bots/a1')))(); await waitFor(inBot, 8000); }, prompt: '' },
    { name: 'a tab to another chat, a second later', tab: true, ms: 200, then: async () => { (await press(tabAt(chatRoute(A))))(); await waitFor(at(A), 8000); await delay(1100); }, prompt: '' },
    // Nothing else is chosen, and the chat takes longer than letters are kept.
    { name: 'nothing, and the chat comes after six seconds', ms: 0, waits: 6000, then: async () => { await waitFor(at(B), 12000); }, prompt: '' },
    // A way out nobody thought of: the same tab change goes on, and another chat's prompt takes the focus. Only its id tells.
    { name: 'a prompt of another chat in the same change', ms: 200, then: async () => { await js(`(() => { const main = document.createElement('div'), list = document.createElement('div'), n = document.createElement('textarea'); main.id = 'chat-main'; list.id = 'chat-messages'; list.dataset.sessionId = ${q(C)}; n.id = 'chat-input'; main.className = 'typing-stray'; main.append(list, n); document.body.prepend(main); n.focus(); return true; })()`); await delay(100); }, stray: true, prompt: '' },
  ];
  if (!pick || pick.test('elsewhere')) for (const one of elsewhere) {
    await only(all); await clear(); await go(chatRoute(A)); await say(''); await js('document.activeElement?.blur(), true'); await delay(200);
    demoState.tabMotion.waits = { [B]: one.waits || 900 };
    const fire = await press(tabAt(chatRoute(B))); fire(); for (const letter of 'abc') key(letter);
    await delay(one.ms); if (!one.stray) await watchPrompt(); await one.then(); if (!one.stray) await pressPrompt();
    if (!one.stray) {
      const frames = await js('window.__prompt.stop = true, window.__prompt.frames'), last = frames.at(-1), here = frames.slice(frames.findLastIndex(f => f[3] !== last?.[3]) + 1);
      const slide = seen => { const end = seen.findLastIndex(f => f[1] !== last[1]); return { px: Math.max(0, ...seen.map(f => Math.abs(f[1] - last[1]))), ms: end < 0 ? 0 : seen[end + 1][0] - seen[0][0] }; };
      const first = here.findIndex(f => f[2]), whole = slide(here), left = slide(first < 0 ? [] : here.slice(first)), most = one.tab ? { px: 1, ms: 0 } : SLIDES;
      slides.push(`${one.name} ${whole.px} px in ${whole.ms} ms, of it pressable ${left.px} px in ${left.ms} ms`);
      if (whole.px > most.px || whole.px > 1 && whole.ms > most.ms) wrong.push(`typing, ${one.name}: the prompt slid ${whole.px} px in ${whole.ms} ms after the page had come (at most ${most.px} px, ${most.ms} ms)`);
    }
    const now = await js(one.stray ? "(() => { const n = document.querySelector('.typing-stray textarea'), words = n.value; n.parentElement.remove(); return { words }; })()" : `(() => { const n = ${PROMPT}; return { words: n?.value ?? null, focus: document.activeElement === n, shown: document.querySelector('#chat-messages')?.dataset.sessionId || '' }; })()`);
    await delay(500); const kept = await js(`import('/static/js/chatDrafts.js').then(m => [${q(A)}, ${q(C)}, null].map(id => m.readChatDraft(id) || ''))`);
    strays.push(one.name); if (process.env.TAB_MOTION_REPORT === '1') console.log('TYPING elsewhere ' + JSON.stringify({ way: one.name, ...now, kept }));
    if (now.words !== one.prompt || !one.stray && !now.focus || kept.some(Boolean)) wrong.push(`typing, "abc" on the way to a chat, then ${one.name}: it stands where it was not meant to: ${JSON.stringify({ ...now, kept })}`);
    demoState.tabMotion.waits = null; await delay(one.waits || 900); await settled();
  }
  if (slides.length) console.log('PROMPT slid: ' + slides.join('; '));
  // What stands round the letters. Nothing is really sent: what would go to the server is written down and refused.
  await js(`(() => { window.__sent = []; const real = window.__realFetch = window.fetch; window.fetch = (url, o = {}) => { if (new URL(url, location.href).pathname !== '/api/chat/live' || o.method !== 'POST') return real(url, o);
    window.__sent.push(JSON.parse(o.body).message); return Promise.resolve(new Response('{"detail":"Not now"}', { status: 400, headers: { 'Content-Type': 'application/json' } })); }; return true; })()`);
  const draftOf = (id, text) => js(`import('/static/js/chatDrafts.js').then(m => { m.writeChatDraft(${q(id)}, ${q(text)}); return true; })`);
  const bare = new Set(['Backspace', 'Left', 'Delete']);   // keys that write nothing have no "char"
  const sendsNothing = keyCode => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); };
  const typed = async (text, gap = 20) => { for (const c of text) { const k = { ' ': 'Space', '\n': 'Enter', '\b': 'Backspace', '<': 'Left', '>': 'Delete' }[c] || c; (bare.has(k) ? sendsNothing : key)(k); if (gap) await delay(gap); } };
  const now = () => js(`(() => { const n = ${PROMPT}; return { shown: document.querySelector('#chat-messages')?.dataset.sessionId || '', words: n?.value ?? null, focus: document.activeElement === n, tabs: document.querySelectorAll('.wt-tab').length, sent: window.__sent.splice(0) }; })()`);
  const around = [], step = async (group, name, { waits = 0, draft = DRAFT, to = B }, body) => {
    if (pick && !pick.test(group)) return;
    await only([chatRoute(A), chatRoute(B), '/bots/a1']); await clear(); await go(chatRoute(A)); await say(''); await delay(350);
    await draftOf(to, draft); await js('window.__sent.length = 0, document.activeElement?.blur(), true');
    demoState.tabMotion.waits = { [B]: waits };
    const fire = await press(to ? tabAt(chatRoute(B)) : "document.querySelector('.wt-add')");
    await js("import('/static/js/api.js').then(m => m.clearSharedReads()).then(() => true)");
    const fault = await body(fire); around.push(name);
    if (process.env.TAB_MOTION_REPORT === '1') console.log('TYPING around ' + JSON.stringify({ group, name, fault: fault || '' }));
    if (fault) wrong.push(`typing, ${group}, ${name}: ${fault}`);
    demoState.tabMotion.waits = null; await js("document.querySelectorAll('.typing-other').forEach(n => n.remove()), window.__sent.length = 0, true"); await delay(Math.max(300, waits)); await settled();
  };
  const all3 = (want, is) => Object.entries(want).every(([k, v]) => JSON.stringify(is[k]) === JSON.stringify(v)) ? '' : `should be ${q(want)}, is ${q(is)}`;
  // AR480, AR483. "he" on the way to the chat, then another field over its arrival: the field keeps the focus and every letter, the chat gets "he" and no more.
  const FIELDS = {
    'a password field': "<input type=password>", 'a text field': '<input>', 'a field in a dialog': '<div role=dialog aria-modal=true><textarea></textarea></div>',
    'words to edit': '<div contenteditable=true style="min-width:200px;min-height:20px"></div>', 'a frame': `<iframe srcdoc="<input autofocus>"></iframe>`,
  }, REST = 'secretsecretsecretsecretsecret';
  const put = html => js(`(async () => { const n = document.createElement('div'); n.className = 'typing-other'; n.style.cssText = 'position:fixed;top:300px;left:600px;z-index:9999'; n.innerHTML = ${q(html)}; document.body.append(n);
    const f = n.querySelector('iframe'); if (f) { await new Promise(done => { f.onload = done; setTimeout(done, 1000); }); f.focus(); f.contentWindow.focus(); f.contentDocument.querySelector('input').focus(); } else n.querySelector('input, textarea, [contenteditable]').focus(); return true; })()`);
  const inField = () => js(`(() => { const n = document.querySelector('.typing-other'), f = n.querySelector('iframe'), x = f ? f.contentDocument.querySelector('input') : n.querySelector('input, textarea, [contenteditable]'); return { field: (x.value ?? x.textContent).trimEnd(), there: document.activeElement === (f || x) }; })()`);
  for (const [field, html] of Object.entries(FIELDS)) for (const first of ['he', '']) await step('fields', `${field}, ${first ? `"${first}"` : 'nothing'} before`, { waits: 900 }, async fire => {
    fire(); await typed(first); await delay(80); await put(html); await typed(REST + '\n', 60); await delay(500);
    return all3({ shown: B, words: DRAFT + first, focus: false, sent: [], field: REST, there: true }, { ...await now(), ...await inField() });
  });
  for (const to of [B, null]) await step('fields', `the Go to box, ${to ? 'a chat' : 'a new chat'}`, { waits: 900, to }, async fire => {
    fire(); await typed('he', 5); key('l', ['control']); await delay(60); await typed('market stall', 90); await delay(300);
    const is = { ...await now(), box: await js("document.querySelector('.wt-go-input')?.value ?? null") }; win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); await delay(200);
    // A new chat is there at once: its two letters may have been put in, or the box was quicker.
    return all3({ focus: false, sent: [], box: 'market stall' }, is) || (is.words === DRAFT + 'he' ? '' : `the prompt has ${q(is.words)}`);
  });
  await step('fields', 'a field that is gone again before the chat is there', { waits: 900 }, async fire => {
    fire(); await typed('he'); await put(FIELDS['a text field']); await typed('x'); await js("document.querySelector('.typing-other').remove(), true"); await typed('yz\n', 40); await delay(1400);
    return all3({ shown: B, words: DRAFT + 'he', focus: false, sent: [] }, await now());
  });
  await step('fields', 'the focus gone to the side browser\'s own page', { waits: 900 }, async fire => {
    fire(); await typed('he'); await js("window.dispatchEvent(new Event('blur')), true"); await delay(1600);
    return all3({ shown: B, words: DRAFT + 'he', focus: false, sent: [] }, await now());
  });
  // AR481. An Enter typed blind sends nothing that waited there and was not seen; a moment later Enter sends it, and nothing of it is lost.
  for (const to of [B, null]) for (const [gap, waits] of [[30, 0], [70, 0], [110, 0], [110, 300]]) if (to || !waits) await step('unseen', `${to ? 'a chat' : 'a new chat'} with a draft, "hello" and Enter, ${gap} ms a key, server ${waits}`, { waits, to }, async fire => {
    fire(); await typed('hello\n', gap); await delay(700);
    const first = all3({ shown: to || '', words: DRAFT + 'hello', focus: true, sent: [] }, await now()); if (first) return first;
    await delay(600); await typed('\n'); await delay(400);
    return all3({ sent: [DRAFT + 'hello'] }, await now());
  });
  await step('unseen', 'a chat with a draft, "x" and Enter held down', { waits: 0 }, async fire => {
    fire(); await typed('x', 10); const enter = (type, modifiers = []) => win.webContents.sendInputEvent({ type, keyCode: 'Enter', modifiers });
    enter('keyDown'); for (let i = 0; i < 60; i++) { await delay(30); enter('keyDown', ['isautorepeat']); } enter('keyUp'); await delay(300);
    return all3({ words: DRAFT + 'x', sent: [] }, await now());
  });
  await step('unseen', 'an empty chat: the person\'s own word goes at once', { waits: 0, draft: '' }, async fire => {
    fire(); await typed('hello\n', 110); await delay(500);
    return all3({ sent: ['hello'] }, await now());
  });
  if (!pick || pick.test('unseen')) {
    // A file that waits in the chat is not seen either.
    await only([chatRoute(A), chatRoute(B)]); await clear(); await go(chatRoute(B)); await say('');
    await js(`(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'kiln.txt', { type: 'text/plain' })); const n = [...document.querySelectorAll('#view-content input[type=file]')].find(x => !x.capture); n.files = data.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor("document.querySelector('#attach-strip')?.childElementCount > 0", 4000); await go(chatRoute(A)); await js('window.__sent.length = 0, document.activeElement?.blur(), true');
    const fire = await press(tabAt(chatRoute(B))); fire(); await typed('hello\n', 70); await delay(500);
    const is = { ...await now(), files: await js("document.querySelector('#attach-strip').childElementCount") }, fault = all3({ shown: B, words: 'hello', sent: [], files: 1 }, is); around.push('a file');
    if (fault) wrong.push(`typing, unseen, a chat with a file that waits, "hello" and Enter: ${fault}`);
    await js("document.querySelector('#attach-strip button')?.click(), true"); await say('');
  }
  // AR482. Who has begun to write corrects words and closes no tab, however many keys too many, and also when the chat is too late for its letters.
  for (const waits of [0, 400]) {
    await step('correct', `"ab", Backspace four times, "cd", server ${waits}`, { waits }, async fire => { fire(); await typed('ab\b\b\b\bcd'); await delay(waits + 700); const is = await now(), left = await js(`import('/static/js/chatDrafts.js').then(m => m.readChatDraft(${q(A)}))`); return all3({ shown: B, tabs: 3, words: DRAFT + 'cd', left: '' }, { ...is, left }); });
    await step('correct', `"ab", an arrow, Delete, "cd", server ${waits}`, { waits, draft: '' }, async fire => { fire(); await typed('ab'); await typed('<>', 0); await delay(waits + 700); return all3({ shown: B, tabs: 3 }, await now()); });
  }
  await step('correct', '"ab", and Backspace while the chat needs longer than letters are kept', { waits: 6500 }, async fire => { fire(); await typed('ab'); await delay(5300); await typed('\b\b\b'); await delay(1800); return all3({ shown: B, tabs: 3, words: DRAFT }, await now()); });
  await js('window.fetch = window.__realFetch, delete window.__sent, true');
  await only([chatRoute(A), chatRoute(B)]); await restore(); delete demoState.botsLive;
  console.log(`TYPING: ${rows.length} words typed at once after a change of chat, ${strays.length} ways to go elsewhere meanwhile, ${around.length} with other fields, a draft or keys too many`);
  return rows;
};
