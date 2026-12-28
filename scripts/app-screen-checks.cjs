// A connected app's own screen in the reply that asked for it, and beside the chat (Designs/Chats/Connected apps, section 4; host
// feature chat_app_pages). Files: static/js/chatAppScreen.js, chatAppScreenModel.js, chatAppPane.js, static/css/chat-app-screen.css.
// Run with `ui-smoke.cjs --app-screen-only`; the rules alone are scripts/test_chat_app_screen.cjs, the frame against the real
// server scripts/app-page-checks.cjs. Fernway is made up (fixtures/app-screen-page.html); no app is asked anything.
//
//   off      the feature off: Kairos's own card, no frame.
//   open     one screen in place of our cards, never both; Kairos's header; the height the app asks for, 420 px at most.
//   press    a press that changes something asks on the Permission card and says where it came from; no and yes; typed words.
//            What the page asks for without a press brings up nothing.
//   leave    another chat while it asks: the question ends with the page, and back in the chat a press asks again.
//   reply    the running reply's own card gives way to the page's and comes back when that is over, also after two pages asked;
//            answered elsewhere meanwhile, nothing comes back; its question (Ask) as well.
//   note     what the app tells the chat is its own line; no message is sent.
//   keys     Tab goes in, Escape comes back to the header.
//   beside   the very same page moves beside the chat and back; it can fill the window.
//   view     view only: a press that goes nowhere is said.
//   fail     it does not open: words and files on our card, Open in the app, Try again.
//   old      an old chat: the still picture with its date; the page runs only on a press.
//   browser  Chrome and Edge, where no page may run: the picture without a button, else our own card; nothing is asked for.
//   near     a page opens a little before it comes into view, rests when well away, and a call that ends then does not keep it.
//   two      only two run at a time: one in view is not taken away by itself, a press takes it, and it comes back when there is room.
//   small    320 px, and pictures in Night and Parchment, to APP_SCREEN_SHOTS (default data/ui-review/app-screen).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NOW = Date.now() / 1000, OLD = Date.UTC(2026, 11, 3, 12) / 1000;
const APP = { product: 'fernway', name: 'Fernway', mark: 'F', color: '#0E7A63', account: 'Personal', kind: 'connector' };
const VIEW = { state: 'ready', border: null, domains: [], can_call: true };
const record = (n, extra = {}) => ({ v: 1, id: `ar_${String(n).padStart(32, '0')}`, tool: 'mcp__fernway__plan_walk', at: NOW - 60, app: APP, action: 'Planned a walk', state: 'done', progress: null,
  text: 'Lake loop: 14.2 km, 620 m climb, 4 h 50. Lunch at Pine Hut.', media: [], links: [{ title: 'Lake loop', url: 'https://fernway.example/walks/lake-loop', host: 'fernway.example' }], data: null, data_size: 0, view: VIEW, job: null, ...extra });
const ask = (content, ts) => ({ role: 'user', content, ts });
const answer = (content, ts, ...rows) => ({ role: 'assistant', content, ts, app_results: rows });
const PICTURE = { key: 'p1', id: 'file-p1', kind: 'image', name: 'Lake loop.png', mime: 'image/png', size: 90_000, state: 'ready', url: `/chat-files/${'f1'.padStart(24, '0')}` };
const Q = 'A walk for Saturday, about 14 km, with somewhere to eat?', A = 'The Lake loop fits, with lunch at Pine Hut.';
// Two calls of that reply: the one that gave the page has no chip beside it (never both), a look-up keeps its own.
const CHIPS = [{ product: 'fernway', name: 'Fernway', mark: 'F', color: '#0E7A63', account: 'Personal', action: 'Planned a walk', tool: 'mcp__fernway__plan_walk', at: NOW - 60, ok: true },
  { product: 'notes', name: 'Notes', mark: 'N', color: '#555555', account: '', action: 'Read a note', tool: 'mcp__notes__read', at: NOW - 64, ok: true }];
const CHATS = {
  as1: { title: 'Saturday walk', messages: [ask(Q, NOW - 70), answer(A, NOW - 60, record(1, { media: [PICTURE] }))] },
  as2: { title: 'View only', messages: [ask(Q, NOW - 70), answer(A, NOW - 60, record(2, { view: { ...VIEW, can_call: false } })), { ...answer('And the lake is quiet then.', NOW - 50), connectors: [] }].map((m, i) => i === 1 ? { ...m, connectors: CHIPS } : m) },
  as3: { title: 'Will not open', messages: [ask(Q, NOW - 70), answer(A, NOW - 60, record(3, { media: [PICTURE] }))] },
  as4: { title: 'An old walk', messages: [ask('A walk by the lake.', OLD), answer(A, OLD, record(4, { at: OLD, view: { ...VIEW, still: true } }))] },
  as5: { title: 'Two walks and a long talk', messages: [ask(Q, NOW - 900), answer(A, NOW - 890, record(5)), ask('And on Sunday?', NOW - 880), answer(A, NOW - 870, record(6)),
    ...Array.from({ length: 24 }, (_, n) => (n % 2 ? answer(`${n}. ${'The path stays by the water, and the light comes from the left. '.repeat(12)}`, NOW - 800 + n) : ask(`Tell me more, ${n}.`, NOW - 800 + n)))] },
  as6: { title: 'Three walks', messages: [ask('Three walks?', NOW - 100), answer('These.', NOW - 90, ...[7, 8, 9].map(n => record(n, { app: { ...APP, color: '' } })))] },
};
const STILL = `<svg xmlns="http://www.w3.org/2000/svg" width="662" height="388"><rect width="662" height="388" fill="#173029"/><path d="M60 330C150 300 200 230 330 214S480 100 600 118" fill="none" stroke="#ff9f6b" stroke-width="6"/><rect y="330" width="662" height="58" fill="#0f1b1a"/></svg>`;

function backend({ state, liveRuns = {}, liveBroadcast, liveChange, liveFinish }) {
  const page = fs.readFileSync(path.join(__dirname, 'fixtures', 'app-screen-page.html'), 'utf8');
  // Kairos's own first script in the page, as core/app_views.py writes it.
  const python = fs.readFileSync(path.join(__dirname, '..', 'core', 'app_views.py'), 'utf8');
  const watch = [.../\n_WATCH = \(([\s\S]*?")\)\n/.exec(python)[1].matchAll(/"([^\n]*)"/g)].map(part => part[1]).join('');
  const used = new Set(), live = { calls: [], refused: 0, dropped: 0, slow: 0, notes: [], frames: 0, stills: 0, views: 0, opens: [], two: false, get open() { return this.opens.at(-1) || null; } };
  const over = id => { const at = live.opens.findIndex(one => one.id === id); if (at >= 0) live.opens.splice(at, 1); return at >= 0; };
  // A reply that is running in a chat of ours, and what it asks the person.
  live.reply = { start(id) { const run = liveRuns[id] = { turnId: `as-${Date.now()}`, sessionTitle: CHATS[id].title, prompt: 'And a table?', text: 'I look for a table.', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 }; liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(run) }); },
    ask(id, permission) { liveChange(id, { permission }); }, end(id) { liveFinish(id); delete liveRuns[id]; } };
  live.page = res => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; sandbox allow-scripts allow-forms"); res.end(`<!doctype html><html><head><meta charset="utf-8"><script>${watch}</script></head>${page}`); return true; };
  // A record of another chat (state.asAlso: chat -> record), for a bot's chat (bots-appresults-checks.cjs).
  live.serve = (url, req, res) => {
    if (!state.appScreens) return false;
    const p = url.pathname;
    const json = (value, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
    const body = done => { const parts = []; req.on('data', part => parts.push(part)); req.on('end', () => done(Buffer.concat(parts))); return true; };
    if (p === '/api/app-results/features') return json({ chat_app_results: true, chat_app_pages: !!state.asOn });
    const chat = /^\/api\/sessions\/(as\d)(\/family)?$/.exec(p);
    if (chat && req.method === 'GET') return chat[2] ? json({ parent: null, self: null, workspace: { show: false, why: [], made: 0 } })
      : json({ id: chat[1], title: CHATS[chat[1]].title, model_endpoint_id: 'm1', created_at: OLD, updated_at: NOW, permission_mode: 'base', messages: CHATS[chat[1]].messages });
    if (p === '/api/chat/artifacts/content' && url.searchParams.get('url') === PICTURE.url) { res.setHeader('Content-Type', 'image/svg+xml'); res.end(STILL); return true; }
    const answered = /^\/api\/permissions\/(press-\d+)\/answer$/.exec(p);
    const asking = answered && live.opens.find(one => one.id === answered[1]);
    if (asking) return body(got => { json({ ok: true }); asking.answer(JSON.parse(got).choice || JSON.parse(got).choice_id || JSON.parse(got).id); });
    const at = /^\/api\/app-results\/([\w-]+)\/(ar_\d+)\/(view|frame|call|note|still)$/.exec(p);
    const saved = at && (CHATS[at[1]]?.messages.flatMap(message => message.app_results || []).find(one => one.id === at[2]) || state.asAlso?.[at[1]]);
    if (!saved) return false;
    if (at[3] === 'view') {
      live.views++;
      if (at[1] === 'as3' && !state.asWorks) return json({ detail: 'The app’s page is not there.' }, 502);
      return json({ protocol: '2026-01-26', sandbox: 'allow-scripts allow-forms', frame: `/api/app-results/${at[1]}/${at[2]}/frame`, app: 'fernway', tool: { name: 'plan_walk' }, arguments: { km: 14 }, state: 'done', can_call: saved.view.can_call, unanswered: [],
        result: { content: [], structuredContent: { route: 'Lake loop' } } });
    }
    if (at[3] === 'frame') { live.frames++; return live.page(res); }
    if (at[3] === 'note') return body(got => { live.notes.push(JSON.parse(got)); json({ record: { ...saved, notes: [{ ...JSON.parse(got), at: NOW }] } }); });
    if (at[3] === 'still') { if (req.method === 'PUT') return body(got => { live.stills += got.length ? 1 : 0; json({ record: saved }); }); res.setHeader('Content-Type', 'image/svg+xml'); res.end(STILL); return true; }
    return body(got => {
      const asked = JSON.parse(got);
      res.setHeader('Content-Type', 'text/event-stream');
      const say = packet => res.write(`data: ${JSON.stringify(packet)}\n\n`);
      // As the server does (core/app_views.py _claim): a question follows a press, and each press is good for one.
      if (!asked.press || used.has(asked.press)) { live.refused++; say({ error: 'Not run: this needs a press in the app\'s page.', status: 403 }); res.end(); return; }
      if (live.open && !live.two) { say({ error: 'Not run: another request of this app waits for an answer.', status: 409 }); res.end(); return; }
      used.add(asked.press); live.calls.push(asked);
      const id = `press-${live.calls.length}`;
      setTimeout(() => say({ permission: { id, tool: 'mcp__fernway__book_pine_hut', title: 'Book pine hut', target: 'Fernway', arguments: asked.arguments, ...(live.expires ? { expires_at: Date.now() / 1000 + live.expires } : {}), from_page: true, app: APP, makes: { what: 'Book Pine Hut, 2 people, Saturday 27 December', words: '' },
        choices: [{ id: 'once', label: 'Allow once', behavior: 'allow' }, { id: 'reject', label: 'Deny', behavior: 'deny' }] } }), live.slow);
      live.opens.push({ id, expire() { over(id); say({ permission_closed: id }); say({ error: 'Not run: nobody answered.', status: 403 }); res.end(); }, answer(choice) { over(id); say(choice === 'once' ? { result: { content: [{ type: 'text', text: 'Booked.' }] } } : { error: 'Not run: you said no.', status: 403 }); res.end(); } });
      res.on('close', () => { if (over(id)) live.dropped++; });      // the page went: the server drops the question
    });
  };
  return live;
}

module.exports = async ({ js, win, writes, waitFor, delay, navigate, demoState, root, live }) => {
  const folder = process.env.APP_SCREEN_SHOTS || path.join(root, 'data', 'ui-review', 'app-screen');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const capture = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(300); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const shotBoth = async name => { await capture(`Night-${name}`); await setTheme('default'); await capture(`Parchment-${name}`); await setTheme('night'); };
  const reset = () => js("import('/static/js/chatAppResult.js').then(m => { m.forgetAppResultFeatures(); return true; })");
  const open = async id => {
    await navigate('chat', { sessionId: 's1' }); await delay(200);
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length >= 2`);
    await delay(400);
  };
  const click = expr => js(`(() => { const n = ${expr}; if (!n) throw Error(${q('Nothing at ' + expr)}); n.click(); return true; })()`);
  const $ = s => `document.querySelector(${q(s)})`;
  const page = (id = '') => win.webContents.mainFrame.framesInSubtree.find(frame => /\/api\/app-results\/.*\/frame$/.test(frame.url) && frame.url.includes(id));      // `id`: whose, where several run
  const inside = (code, id) => page(id).executeJavaScript(code, true);
  // A script's own click is no press of the person's; the browser's own input is. A hidden window does not pass a mouse press on
  // into a frame of another process, so a real one is Enter on the button (as in app-page-checks.cjs).
  const debug = win.webContents.debugger, attached = debug.isAttached(); if (!attached) debug.attach('1.3');
  await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  const key = async (name, code, text) => { for (const type of ['keyDown', 'keyUp']) await debug.sendCommand('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...(text && type === 'keyDown' ? { text, unmodifiedText: text } : {}) }); };
  const into = () => js("(() => { const f = document.querySelector('.as-app iframe'); f.focus(); f.contentDocument.querySelector('iframe').focus(); return true; })()");      // the app's page stands in a small one of Kairos's
  const press = async (id, whose) => { await into(); await inside(`document.getElementById(${q(id)}).focus(), true`, whose); await key('Enter', 13, '\r'); };
  const opened = () => waitFor("!!document.querySelector('.as-app iframe') && !document.querySelector('.as-app.is-loading')", 15000);
  const saidInside = async (words, what) => { for (let i = 0; i < 80; i++) { if (await inside("document.querySelector('#said').textContent") === words) return; await delay(100); } throw Error(`${what}: the page says ${await inside("document.querySelector('#said').textContent")}`); };
  const box = s => js(`(() => { const b = document.querySelector(${q(s)})?.getBoundingClientRect(); return b && b.width ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) } : null; })()`);

  demoState.appScreens = true;
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await setTheme('night');

    // -- off -------------------------------------------------------------------------------------------------------------
    demoState.asOn = false; await reset(); await open('as1');
    await waitFor("!!document.querySelector('#chat-messages .ar .ar-large img')");
    assert.equal(await js("document.querySelectorAll('#chat-messages :is(iframe, .as)').length"), 0, 'off: our own card, no frame');

    // -- one screen, in place of our cards -----------------------------------------------------------------------------------
    demoState.asOn = true; await reset(); await open('as1'); await opened();
    assert.equal(await js("document.querySelectorAll('#chat-messages .ar').length"), 0, 'never both for the same result');
    assert.deepEqual(await js("(() => { const f = document.querySelector('.as-app iframe'); return [document.querySelectorAll('.as-app iframe').length, f.title, f.contentDocument.querySelector('iframe').getAttribute('sandbox')]; })()"), [1, 'Fernway, app screen', 'allow-scripts allow-forms']);
    await delay(200);
    let card = await box('.as'), app = await box('.as-app'), head = await box('.as-head');
    assert.deepEqual([card.w, head.h, app.w], [680, 40, 662], `as on the board: ${JSON.stringify([card, head, app])}`);
    assert.ok(app.h > 380 && app.h <= 420, `the height the app asked for: ${app.h}`);
    assert.equal(await js("(() => { const f = document.querySelector('.as-app iframe').getBoundingClientRect(), a = document.querySelector('.as-app').getBoundingClientRect(); return Math.round(f.height - a.height); })()"), 0, 'whole');
    assert.equal(await inside("document.documentElement.scrollHeight <= innerHeight"), true, 'no second scrollbar');
    assert.deepEqual(await js("[...document.querySelectorAll('.as-head button')].map(b => b.getAttribute('aria-label'))"), ['About Fernway, Personal', 'Open beside the chat', 'More']);
    await saidInside('{"route":"Lake loop"}', 'the result reached it');
    await shotBoth('screen');
    // Taller than the chat gives it: cut, and said.
    await inside('window.tall = 900; size()'); await waitFor("!document.querySelector('.as-cut').hidden");
    app = await box('.as-app'); assert.equal(app.h, 420); await capture('Night-tall');
    await inside('window.tall = 388; size()'); await waitFor("document.querySelector('.as-cut').hidden");

    // -- about the app -----------------------------------------------------------------------------------------------------------
    await click($('.as-name')); await waitFor("!!document.querySelector('.as-about')");
    assert.deepEqual(await js("[...document.querySelectorAll('.as-about-row')].map(r => r.textContent)"), ['Sees only what Kairos sends it', 'Changes ask you first', 'Loads nothing from the internet', 'Off in this chat', 'Manage']);
    assert.equal((await box('.as-about')).w, 330);
    await shotBoth('about');
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true");
    assert.deepEqual(await js("[!!document.querySelector('.as-about'), document.activeElement.className]"), [false, 'as-name'], 'Escape closes it and gives the focus back');
    await click($('.as-head [aria-label="More"]')); await waitFor("!!document.querySelector('.custom-select-item')");
    assert.deepEqual(await js("[...document.querySelectorAll('.custom-select-item')].map(n => n.textContent)"), ['Open in Fernway', 'Load it again', 'About Fernway']);
    await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true"); await waitFor("!document.querySelector('.custom-select-item')");

    // -- a press that changes something -------------------------------------------------------------------------------------------
    // Nobody pressed: neither the page by itself nor a script's click brings up a card.
    await inside("document.querySelector('#book').click()");
    await saidInside("Not run: this needs a press in the app's page.", 'without a press'); await delay(200);
    assert.deepEqual([live.refused, live.calls.length, await js("document.querySelectorAll('.permission-dialog').length")], [1, 0, 0]);
    await press('book');
    await waitFor("!!document.querySelector('.permission-dialog[open]')");
    const asked = await js(`(() => { const c = document.querySelector('.permission-dialog[open]'), seen = s => [...c.querySelectorAll(s)].filter(n => n.getClientRects().length); return { title: c.querySelector('h2').textContent, app: c.querySelector('.permission-app').textContent,
      well: [...c.querySelector('.permission-target').children].map(n => n.textContent), price: seen('.permission-price').length, buttons: seen('.permission-choices .btn').map(b => b.textContent), inChat: !!c.closest('#chat-messages'), words: seen('.permission-note').map(n => n.textContent) }; })()`);
    assert.deepEqual(asked, { title: 'Permission needed', app: asked.app, well: ['Book Pine Hut, 2 people, Saturday 27 December', 'You pressed “Book pine hut” in Fernway.'], price: 0, buttons: ['Deny', 'Allow'], inChat: true, words: ['Or type yes or no'] });
    assert.match(asked.app, /Fernway/);
    await js("document.querySelector('.permission-dialog[open]').scrollIntoView({ block: 'end' }), true"); await shotBoth('press');
    assert.deepEqual(await js("import('/static/js/permissionPrompt.js').then(m => { const { id, sessionId } = m.visiblePermission(); return [id, sessionId]; })"), ['press-1', 'as1'], 'a typed yes or no names this card');
    await click("[...document.querySelectorAll('.permission-dialog[open] .btn')].find(b => b.textContent === 'Deny')");
    await saidInside('Not run: you said no.', 'a no'); await waitFor("!document.querySelector('.permission-dialog')");
    // The app takes its time to ask, and the person types on meanwhile.
    live.slow = 700; await press('book'); await js("document.querySelector('#chat-input').focus(), true");
    await waitFor("!!document.querySelector('.permission-dialog[open]')"); live.slow = 0;
    assert.equal(await js("document.activeElement.id"), 'chat-input', 'the card takes no keys from someone typing');
    await click("[...document.querySelectorAll('.permission-dialog[open] .btn')].find(b => b.textContent === 'Allow')");
    await saidInside('booked', 'a yes'); assert.equal(live.calls.length, 2); await waitFor("!document.querySelector('.permission-dialog')");

    // The question is as wide as the screen it came from, and ends with it: nobody answers for a page that is gone.
    await press('book'); await waitFor("!!document.querySelector('.permission-dialog[open]')");
    assert.deepEqual([(await box('.permission-dialog[open]')).w, (await box('.permission-dialog[open]')).x], [(await box('.as')).w, (await box('.as')).x], 'one width');
    await open('as2'); await delay(700);
    assert.deepEqual([live.dropped, live.open, await js("document.querySelectorAll('.permission-dialog').length")], [1, null, 0], 'another chat: the question is over');
    const told = () => js("[...document.querySelectorAll('.toast')].map(t => t.textContent)"), closed = 'Fernway’s question was closed because it was out of view. That counts as a no.';
    assert.ok((await told()).includes(closed), 'and the person is told: ' + JSON.stringify(await told()));
    await open('as1'); await opened(); await press('book'); await waitFor("!!document.querySelector('.permission-dialog[open]')");
    await click("[...document.querySelectorAll('.permission-dialog[open] .btn')].find(b => b.textContent === 'Deny')"); await saidInside('Not run: you said no.', 'back in the chat it asks again');

    // Nobody else shows this question, so it never waits unseen: out of view, or behind another card, it ends as refused.
    const standing = "!!document.querySelector('.permission-dialog[open]')", clearToasts = () => js("document.querySelectorAll('.toast').forEach(t => t.remove()), true");
    await js("import('/static/js/chatAppNear.js').then(m => { m.UNSEEN.after = 1500; })");
    await js("(() => { const room = document.createElement('div'); room.id = 'room'; room.style.cssText = 'height:4000px;flex:none'; document.querySelector('#chat-messages').append(room); return true; })()");
    const seenCard = on => js(`(() => { document.querySelector(${on ? "'.as'" : "'#room'"}).scrollIntoView({ block: ${on ? "'center'" : "'end'"} }); return true; })()`);
    const out = "(() => { const r = document.querySelector('.permission-dialog[open]').getBoundingClientRect(); return r.bottom < 0 || r.top > innerHeight; })()";
    await seenCard(true); await delay(300); await press('book'); await waitFor(standing);
    const dropped = live.dropped, sentCalls = live.calls.length;
    await seenCard(false); await waitFor(out); await delay(500); await seenCard(true); await delay(2200);
    assert.deepEqual([live.dropped, !!live.open, await js(standing)], [dropped, true, true], 'back in time: it still stands');
    await clearToasts(); await seenCard(false); await waitFor(out); await waitFor("!document.querySelector('.permission-dialog')"); await delay(300);
    assert.deepEqual([live.dropped, live.open, await told()], [dropped + 1, null, [closed]], 'scrolled away: refused, and the person is told');
    await seenCard(true); await delay(300); await saidInside('Not run: the question was not in view any more.', 'the page is told too');
    await clearToasts(); await press('book'); await waitFor(standing);
    await js("import('/static/js/permissionPrompt.js').then(m => { m.showPermissionPrompt({ id: 'another', title: 'Another question', tool: 'x', choices: [{ id: 'reject', label: 'Deny', behavior: 'deny' }] }); })");
    await delay(2600);
    assert.deepEqual([live.dropped, live.open, await told(), await js("document.querySelector('.permission-dialog')?.dataset.requestId")], [dropped + 2, null, [closed], 'another'], 'behind another card: refused, and the other one stands');
    await js("import('/static/js/permissionPrompt.js').then(m => m.dismissPermissionPrompt('another'))");
    // One that runs out while the window is hidden says so once the person is back.
    await clearToasts(); live.expires = 1; await press('book'); await waitFor(standing); live.expires = 0;
    await js("Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }), true"); await delay(1300);
    live.open.expire(); await waitFor("!document.querySelector('.permission-dialog')"); await delay(300);
    assert.deepEqual(await told(), [], 'nothing is said to an empty chair');
    await js("(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); return true; })()");
    assert.deepEqual([await told(), live.open], [['Fernway’s question ran out because nobody answered. That counts as a no.'], null], 'it ran out');
    // An answer in time is an answer: nothing is closed after it.
    await clearToasts(); await press('book'); await waitFor(standing);
    await click("[...document.querySelectorAll('.permission-dialog[open] .btn')].find(b => b.textContent === 'Allow')"); await saidInside('booked', 'a yes after all that'); await delay(2000);
    assert.deepEqual([live.dropped, live.calls.length, await told()], [dropped + 2, sentCalls + 3, []], 'answered: nothing is closed');
    await js("import('/static/js/chatAppNear.js').then(m => { m.UNSEEN.after = 30000; document.querySelector('#room').remove(); })");

    // -- the running reply asks as well: its card comes back when the page's is over ---------------------------------------
    const cardNow = () => js("document.querySelector('.permission-dialog[open]')?.dataset.requestId || null"), yes = "[...document.querySelectorAll('.permission-dialog[open] .btn')].find(b => b.textContent.startsWith('Allow') && !b.disabled)";
    const answers = id => writes.filter(w => w.path === `/api/permissions/${id}/answer`).map(w => w.body?.choice ?? JSON.parse(w.body || '{}').choice);
    const own = (id, more) => ({ kind: 'permission', id, tool: 'Bash', target: 'ls -la', title: 'Run ls -la', description: '', arguments: { command: 'ls -la' }, choices: [{ id: 'once', label: 'Allow once', behavior: 'allow' }, { id: 'reject', label: 'Deny', behavior: 'deny' }], ...more });
    const isUp = async (id, what) => { for (let i = 0; i < 50; i++) { if (await cardNow() === id) return; await delay(100); } throw Error(`${what}: up is ${await cardNow()}, not ${id}`); };
    const pageAsks = async () => { await press('book'); for (let i = 0; i < 50 && !live.open; i++) await delay(100); return live.open?.id; };
    live.reply.start('as1'); live.reply.ask('as1', own('reply-1')); await isUp('reply-1', 'the reply asks');
    await isUp(await pageAsks(), 'the page asks: one card at a time');
    assert.equal(await js("document.querySelectorAll('.permission-dialog[open]').length"), 1);
    await click(yes); await saidInside('booked', 'the page has its yes'); await isUp('reply-1', 'and the reply asks again');
    assert.equal(await js(`!!${yes}`), false, 'no button takes a press that was meant for the card before');
    assert.deepEqual([answers('reply-1'), await js("import('/static/js/permissionPrompt.js').then(m => m.visiblePermission()?.id)")], [[], 'reply-1'], 'nobody answered it meanwhile');
    await waitFor(`!!${yes}`); await click(yes); await delay(300);
    assert.deepEqual([answers('reply-1'), await cardNow()], [['once'], null], 'answered once, and gone');
    // Answered elsewhere while the page asks: nothing comes back.
    live.reply.ask('as1', null); await delay(200); live.reply.ask('as1', own('reply-2')); await isUp('reply-2', 'it asks for something else');
    await isUp(await pageAsks(), 'the page asks'); live.reply.ask('as1', null); await delay(300);
    await click(yes); await saidInside('booked', 'yes'); await delay(600);
    assert.deepEqual([await js("document.querySelectorAll('.permission-dialog').length"), answers('reply-2')], [0, []], 'nothing comes back');
    // It asks for the next thing while the page asks: that one shows, and the one before stays away.
    live.reply.ask('as1', own('reply-3')); await isUp('reply-3', 'the third'); const page3 = await pageAsks(); await isUp(page3, 'the page asks');
    live.reply.ask('as1', own('reply-4')); await isUp('reply-4', 'the newer one is in front');
    await waitFor(`!!${yes}`); await click(yes); await isUp(page3, 'then the page’s, still in time'); await waitFor(`!!${yes}`); await click(yes); await delay(600);
    assert.deepEqual([await cardNow(), live.open, answers('reply-3'), answers('reply-4')], [null, null, [], ['once']], 'all are over');
    // A question with answers to choose from stands over the prompt: it gives way and comes back too.
    live.reply.ask('as1', null); await delay(200);
    live.reply.ask('as1', { kind: 'question', id: 'reply-5', questions: [{ question: 'Inside or outside?', header: 'Table', multiSelect: false, options: [{ label: 'Inside', description: '' }, { label: 'Outside', description: '' }] }] });
    const question = "!!document.querySelector('.question-card')"; await waitFor(question);
    await isUp(await pageAsks(), 'the page asks'); assert.equal(await js(question), false);
    await click(yes); await saidInside('booked', 'yes'); await waitFor(question); live.reply.end('as1'); await waitFor(`!${question}`);
    // Two pages ask, one after the other, and the reply before both.
    await open('as6'); await waitFor("document.querySelectorAll('.as-app iframe').length === 2", 15000); await delay(600); live.two = true;
    live.reply.start('as6'); live.reply.ask('as6', own('reply-6')); await isUp('reply-6', 'the reply asks');
    const pressIn = async (nth, whose) => {
      await js(`(() => { const f = document.querySelectorAll('.as-app iframe')[${nth}]; f.scrollIntoView({ block: 'center' }); f.focus(); f.contentDocument.querySelector('iframe').focus(); return true; })()`);
      await inside("document.getElementById('book').focus(), true", whose); const before = live.opens.length; await key('Enter', 13, '\r');
      for (let i = 0; i < 50 && live.opens.length === before; i++) await delay(100);
      return live.open.id;
    };
    const one = await pressIn(0, String(7).padStart(32, '0')); await isUp(one, 'the first page'); const two = await pressIn(1, String(8).padStart(32, '0')); await isUp(two, 'the second page');
    await waitFor(`!!${yes}`); await click(yes); await isUp(one, 'the first page again'); await waitFor(`!!${yes}`); await click(yes); await isUp('reply-6', 'and then the reply');
    assert.deepEqual([live.opens.length, answers('reply-6')], [0, []]); live.reply.ask('as6', null); await waitFor("!document.querySelector('.permission-dialog')");
    live.reply.end('as6'); live.two = false; await open('as1'); await opened();
    // The second chat beside this one asks, and the page over it: the card belongs to that chat and goes with it, closed or changed.
    const beside = id => js(`import('/static/js/sideChat.js').then(m => ${id ? `m.openSideChat('${id}')` : 'm.closeSideChat()'}).then(() => true)`);
    live.reply.start('as3'); await beside('as3'); await waitFor("!!document.querySelector('.side-chat .msg')"); await delay(400);
    live.reply.ask('as3', own('side-1')); await isUp('side-1', 'the second chat asks'); live.reply.ask('as3', null); await waitFor("!document.querySelector('.permission-dialog')");
    for (const [nth, away, what] of [['side-2', () => beside('as2'), 'another chat in its place'], ['side-3', () => beside(null), 'closed']]) {
      if (nth === 'side-3') { await beside('as3'); await waitFor("!!document.querySelector('.side-chat .msg')"); await delay(400); }
      live.reply.ask('as3', own(nth)); await isUp(nth, `the second chat asks (${what})`);
      await isUp(await pageAsks(), 'the page asks'); await away(); await delay(300);
      await waitFor(`!!${yes}`); await click(yes); await saidInside('booked', 'yes'); await delay(600);
      assert.deepEqual([await cardNow(), answers(nth)], [null, []], `${what}: its card does not come back`); live.reply.ask('as3', null);
    }
    // It is still unanswered: with its chat it comes back, and so do the words the reply has written so far.
    const inPane = "!!document.querySelector('.side-chat .msg')", around = async () => { await open('as1'); if (!await js(inPane)) await beside('as3'); };
    for (const [nth, away, back, what] of [['side-4', () => beside(null), () => beside('as3'), 'closed'], ['side-5', () => beside('as2'), () => beside('as3'), 'another chat in its place'], ['side-6', () => navigate('tasks'), around, 'the chats left for Tasks']]) {
      if (nth === 'side-4') await beside('as3'); await waitFor(inPane); await delay(400);
      live.reply.ask('as3', own(nth)); await isUp(nth, `the second chat asks (${what})`);
      await away(); await waitFor("!document.querySelector('.permission-dialog')"); await delay(300);
      assert.equal(await cardNow(), null, `${what}: nothing stands without its chat`);
      await back(); await waitFor(inPane); await isUp(nth, `${what}, and back: it asks again`);
      assert.ok((await js("document.querySelector('.side-chat').innerText")).includes('I look for a table.'), `${what}, and back: its words so far`);
      assert.deepEqual(answers(nth), [], `${what}: nobody answered it`);
      if (nth === 'side-6') { await waitFor(`!!${yes}`); await click(yes); await delay(300); assert.deepEqual([answers(nth), await cardNow()], [['once'], null], 'answered once, and gone'); }
      live.reply.ask('as3', null); await waitFor("!document.querySelector('.permission-dialog')");
    }
    live.reply.end('as3'); await delay(300);

    // -- what the app tells the chat ------------------------------------------------------------------------------------------------
    const sent = writes.filter(w => w.path === '/api/chat/live').length;
    await inside("document.querySelector('#tell').click()"); await waitFor("!!document.querySelector('.as-note')");
    assert.equal(await js("document.querySelector('.as-note').textContent"), 'FFernwayChose the Ridge route, 16 km'.replace(/^F(?=F)/, await js("document.querySelector('.as-note .as-title').previousElementSibling.textContent")));
    assert.deepEqual([writes.filter(w => w.path === '/api/chat/live').length - sent, live.notes], [0, [{ text: 'Chose the Ridge route, 16 km', by: 'app' }]], 'its words start nothing');
    await js("document.querySelector('.as-note').scrollIntoView({ block: 'end' }), true"); await shotBoth('note');

    // -- keys ------------------------------------------------------------------------------------------------------------------------------
    await into(); await inside("document.querySelector('#book').focus(), true");
    await key('Escape', 27);
    await waitFor("document.activeElement?.className === 'as-name'");

    // A page that says so by itself takes nothing from someone who is typing.
    await js("document.querySelector('#chat-input').focus(), true"); await inside("parent.postMessage({ kairos: 'escape', key: 'x'.repeat(40) }, '*'), true"); await delay(200);
    assert.equal(await js('document.activeElement.id'), 'chat-input');

    // -- beside the chat: the same page, never loaded again ------------------------------------------------------------------------------
    const same = await inside('window.mark'), frames = live.frames;
    await click($('.as-larger')); await waitFor("!!document.querySelector('.as-pane iframe')"); await delay(600);
    assert.deepEqual([await inside('window.mark'), live.frames], [same, frames], 'the very same page moved over');
    assert.deepEqual(await js("[document.querySelector('.as').hidden, document.querySelector('.as-beside').getClientRects().length, document.querySelector('.as-beside').textContent.slice(1)]"), [true, 1, 'FernwayOpen beside the chat']);
    const pane = await box('.as-pane'), big = await box('.as-pane iframe');
    assert.ok(pane.right <= 1440 && pane.right >= 1424 && big.h > 600 && Math.abs(big.w - (pane.w - 16)) <= 2, `beside the chat: ${JSON.stringify([pane, big])}`);
    assert.deepEqual(await js("[...document.querySelectorAll('.as-pane .as-head button')].map(b => b.getAttribute('aria-label'))"), ['About Fernway, Personal', 'Fill the window', 'More', 'Back into the chat']);
    await shotBoth('beside');
    await click($('.as-pane [aria-label="Fill the window"]')); await delay(500);
    assert.ok((await box('.as-pane')).w > 1000, 'it can fill the window'); await capture('Night-filled');
    await click($('.as-pane [aria-label="Back beside the chat"]')); await delay(400);
    await click($('.as-pane [aria-label="Back into the chat"]')); await waitFor("!document.querySelector('.as-pane') && !document.querySelector('.as').hidden");
    assert.deepEqual([await inside('window.mark'), live.frames, await js("document.querySelectorAll('.as-app iframe').length")], [same, frames, 1], 'and back, still the same');
    assert.equal(await js("document.activeElement.classList.contains('as-larger')"), true, 'the focus is where it was');

    // -- view only ------------------------------------------------------------------------------------------------------------------------------
    // Nothing but the page came of this call: it is shown all the same, and takes the place of the call's chip.
    const chipNames = () => js("[...document.querySelectorAll('#chat-messages .connector-chip strong')].map(n => n.textContent)");
    demoState.asOn = false; await reset(); await open('as2');
    assert.deepEqual([await chipNames(), await js("document.querySelectorAll('.as, .ar').length")], [['Fernway', 'Notes'], 0], 'off: the chips as before');
    demoState.asOn = true; await reset();
    await open('as2'); await opened(); await delay(200);
    assert.deepEqual(await chipNames(), ['Notes']);
    assert.deepEqual(await js("[document.querySelector('.as-pill').textContent, document.querySelector('.as-dead').textContent]"), ['View only', 'Its buttons don’t work here.Open in Fernway']);
    const calls = live.calls.length;
    await inside("document.querySelector('#book').click()"); await waitFor("document.querySelector('.as-dead').classList.contains('is-lit')");
    await waitFor("/view only/.test(document.querySelector('.as-place > .ar-said').textContent)");
    assert.equal(live.calls.length, calls, 'nothing went out'); await delay(1700); await shotBoth('view-only');
    await click($('.as-larger')); await waitFor("!!document.querySelector('.as-pane iframe')"); await delay(400);
    assert.deepEqual(await js("[!!document.querySelector('.as-pane .as-pill'), document.querySelector('.as-pane .as-dead').textContent]"), [true, 'Its buttons don’t work here.Open in Fernway'], 'also there');
    await capture('Night-view-only-beside'); await click($('.as-pane [aria-label="Back into the chat"]'));

    // -- it does not open --------------------------------------------------------------------------------------------------------------------------
    demoState.asWorks = false; await open('as3'); await waitFor("!!document.querySelector('.ar-head.is-card')");
    assert.deepEqual(await js("[document.querySelector('.ar-state').textContent, document.querySelector('.ar-text').textContent, [...document.querySelectorAll('.ar-head .ar-btn')].map(b => b.textContent), document.querySelectorAll('.as').length, !!document.querySelector('.ar-large img')]"),
      ['Screen didn’t open', 'Lake loop: 14.2 km, 620 m climb, 4 h 50. Lunch at Pine Hut.', ['Open in Fernway', 'Try again'], 0, true], 'the words and the files stay');
    await shotBoth('fail');
    demoState.asWorks = true; await click("[...document.querySelectorAll('.ar-head .ar-btn')].find(b => b.textContent === 'Try again')"); await opened();
    assert.equal(await js("document.querySelectorAll('#chat-messages .ar').length"), 0);

    // -- an old chat ----------------------------------------------------------------------------------------------------------------------------------
    const views = live.views; await open('as4'); await waitFor("document.querySelector('.as-app.is-still img')?.naturalWidth > 0");
    assert.deepEqual([live.views, await js("document.querySelectorAll('iframe[title]').length"), await js("document.querySelector('.as-date').textContent")], [views, 0, await js(`import('/static/js/chatAppScreenModel.js').then(m => m.dayWords(${OLD}))`)], 'a picture; the page does not run');
    await shotBoth('old');
    await click("[...document.querySelectorAll('.as-head .as-btn')].find(b => b.textContent === 'Show again')"); await opened();
    assert.equal(live.views, views + 1);

    // -- a browser where no page may run --------------------------------------------------------------------------------------------------------------
    await js("Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => 'Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36' }), true");
    const quiet = [live.views, live.frames];
    await open('as4'); await waitFor("document.querySelector('.as-app.is-still img')?.naturalWidth > 0");
    assert.deepEqual(await js("[...document.querySelectorAll('.as-head button')].map(b => b.getAttribute('aria-label') || b.textContent)"), ['About Fernway, Personal'], 'the picture, and nothing to open');
    await open('as1'); await waitFor("!!document.querySelector('#chat-messages .ar .ar-large img')");
    assert.deepEqual(await js("[document.querySelectorAll('.as, #chat-messages iframe').length, document.querySelector('.ar-state')?.textContent || '']"), [0, ''], 'no picture: our own card, and no word of a fault');
    assert.deepEqual([live.views, live.frames], quiet);
    await js('delete navigator.userAgent, true');

    // -- near ----------------------------------------------------------------------------------------------------------------------------------------------
    const scroller = "(() => { let n = document.querySelector('#chat-messages'); while (n && !(n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement; return n; })()";
    const runs = () => js("[...document.querySelectorAll('.as-place')].map(p => p.querySelector('iframe') ? 1 : 0)");
    const above = px => js(`(() => { const s = ${scroller}, p = [...document.querySelectorAll('.as-place')].at(-1); for (let i = 0; i < 4; i++) s.scrollTop += p.getBoundingClientRect().bottom - s.getBoundingClientRect().top + ${px}; return Math.round(s.getBoundingClientRect().top - p.getBoundingClientRect().bottom); })()`);
    await open('as5'); await delay(800); assert.deepEqual(await runs(), [0, 0], 'far away nothing runs');
    assert.ok(Math.abs(await above(200) - 200) < 8); await delay(1500);
    assert.equal((await runs())[1], 1, '200 px before it comes into view it opens');
    await js(`${scroller}.scrollTop = 0, true`); await waitFor("document.querySelectorAll('.as-app iframe').length === 2 && !document.querySelector('.as-app.is-loading')");
    assert.ok(Math.abs(await above(900) - 900) < 8); await delay(5500);
    assert.equal((await runs())[1], 1, '900 px away it still runs');
    await js(`${scroller}.scrollTop = 0, true`); await waitFor("document.querySelectorAll('.as-app iframe').length === 2 && !document.querySelector('.as-app.is-loading')");
    // The first asks; the person goes on to the second, and then far down the chat.
    await press('book', `/${CHATS.as5.messages[1].app_results[0].id}/`); await waitFor("!!document.querySelector('.permission-dialog[open]')");
    await js("(() => { const f = document.querySelectorAll('.as-app iframe')[1]; f.focus(); f.contentDocument.querySelector('iframe').focus(); return true; })()"); await delay(200);
    await js(`${scroller}.scrollTop = 1e9, true`); await delay(5500);
    assert.equal((await runs())[0], 1, 'a page that asks stays');
    await click("[...document.querySelectorAll('.permission-dialog[open] .btn')].find(b => b.textContent === 'Deny')"); await delay(5500);
    assert.equal((await runs())[0], 0, 'and rests once it is answered');

    // -- two at a time ----------------------------------------------------------------------------------------------------------------------------------
    await js("(window.jarvis ||= {}).appPicture = async () => new Uint8Array([1, 2, 3]), true"); await js("localStorage.removeItem('kairos:app-heights')");
    const stills = live.stills, all = code => Promise.all(win.webContents.mainFrame.framesInSubtree.filter(frame => /\/api\/app-results\/.*\/frame$/.test(frame.url)).map(frame => frame.executeJavaScript(code, true)));
    await open('as6'); await waitFor("document.querySelectorAll('.as-app:not(.is-loading) iframe').length === 2");      // the third is far above, its place still empty
    await all('window.tall = 110; size(); 1'); await delay(700);
    const first = await runs(), rests = first.indexOf(0); assert.equal(first.reduce((a, b) => a + b), 2, `two run: ${first}`);
    await waitFor(`document.querySelectorAll('.as-place')[${rests}].querySelector('.as-head .as-btn')?.textContent === 'Show again'`);
    assert.deepEqual(await js("[...document.querySelectorAll('.as-name .connector-mark')].map(m => [m.textContent, m.classList.contains('is-neutral')])"), [['F', true], ['F', true], ['F', true]], 'an app without a colour: its initial on the theme\'s own ground');
    for (let i = 0; i < 60 && live.stills < stills + 2; i++) await delay(100);
    assert.equal(live.stills, stills + 2, 'a picture of each that runs'); await delay(1500); assert.deepEqual(await runs(), first, 'nothing in view is taken away by itself');
    await click(`document.querySelectorAll('.as-place')[${rests}].querySelector('.as-head .as-btn')`);
    await waitFor(`!!document.querySelectorAll('.as-place')[${rests}].querySelector('iframe') && !document.querySelector('.as-app.is-loading')`); await delay(900); await all('window.tall = 110; size(); 1'); await delay(400);
    const second = await runs(), parked = second.indexOf(0); assert.deepEqual([second.reduce((a, b) => a + b), parked !== rests], [2, true], `a press takes the place of another: ${second}`);
    await waitFor(`document.querySelectorAll('.as-place')[${parked}].querySelector('.is-still img')?.naturalWidth > 0`); await shotBoth('two');
    // Room again: one of the others is out of view.
    win.setContentSize(1440, 420); await all('window.tall = 400; size(); 1'); await delay(500);
    await js(`document.querySelectorAll('.as-place')[${parked}].scrollIntoView({ block: ${parked} ? 'end' : 'start' }), true`);
    await waitFor(`!!document.querySelectorAll('.as-place')[${parked}].querySelector('iframe')`); await delay(900);
    assert.equal((await runs()).reduce((a, b) => a + b), 2);
    win.setContentSize(1440, 900); await delay(300);
    // The third waits as its picture, and the chat is left: nothing holds it any more, visit after visit, without another press.
    await debug.sendCommand('Performance.enable');
    const held = async () => { const found = Object.fromEntries((await debug.sendCommand('Performance.getMetrics')).metrics.map(row => [row.name, row.value])); return { nodes: found.Nodes, listeners: found.JSEventListeners }; };
    const kept = () => js('window.__left.filter(one => one.deref()).length'), counts = [];
    for (let visit = 0; visit < 5; visit++) {
      await open('as6'); await waitFor("document.querySelectorAll('.as-app:not(.is-loading) iframe').length === 2"); await all('window.tall = 110; size(); 1');
      await waitFor("[...document.querySelectorAll('.as-place')].some(n => n.querySelector('.is-still') && n.querySelector('.as-head .as-btn')?.textContent === 'Show again')");
      await js("window.__left = [...document.querySelectorAll('.as-place')].map(n => new WeakRef(n)), true"); assert.equal(await kept(), 3);
      await open('as2'); await opened(); await delay(600);
      for (let i = 0; i < 12 && (i < 2 || await kept()); i++) { await debug.sendCommand('HeapProfiler.collectGarbage'); await delay(500); }
      counts.push({ ...await held(), places: await kept() });
    }
    console.log(`  a chat with three pages, left: ${counts.map(one => `${one.nodes} nodes, ${one.listeners} listeners, ${one.places} places`).join('; ')}`);
    assert.deepEqual(counts.map(one => one.places), [0, 0, 0, 0, 0], 'a page that waited keeps the chat it was in');
    for (const what of ['nodes', 'listeners']) assert.ok(counts[4][what] <= counts[1][what] * 1.05, `${what}: ${counts.map(one => one[what])}`);
    await js('delete window.jarvis.appPicture, delete window.__left, true');

    // -- narrow, less motion ------------------------------------------------------------------------------------------------------------------------------
    for (const width of [620, 480]) {
      win.setContentSize(width, 860); await delay(400); await open('as2'); await opened(); await delay(300);
      const fit = await js("(() => { const r = document.querySelector('.as'), w = r.getBoundingClientRect(); return { over: r.scrollWidth - r.clientWidth, right: w.right <= innerWidth, out: [...r.querySelectorAll('button')].filter(b => b.getClientRects().length && b.getBoundingClientRect().right > w.right).map(b => b.textContent) }; })()");
      assert.deepEqual(fit, { over: 0, right: true, out: [] }, `${width} px: ${JSON.stringify(fit)}`);
      await capture(`Night-narrow-${width}`);
    }
  } finally {
    demoState.appScreens = demoState.asOn = demoState.asWorks = false;
    try { if (!attached) debug.detach(); } catch { /* it was let go already */ }
    await reset();
    win.setContentSize(1440, 900);
    await setTheme(startTheme);
    await navigate('home');
  }
};
module.exports.backend = backend;
