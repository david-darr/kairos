// The small call window on top, in a browser (F87; Designs/Call setup/Call on top in a browser/spec.md; static/js/callTopWindow.js,
// callTopModel.js, callBrowserFloat.js, ../css/call-top.css). Run alone with ui-smoke.cjs --call-top-only.
// Electron never shows a browser's Picture-in-Picture window, so a frame of its size stands in for it, with the page's look
// copied into it as the real one gets it. Parchment and Night:
//   boards     every drawn state at its size: the row's measures, the words, the card, typing, the menu, the end, a bot's face,
//              under 124 px and under 300 px.
//   answers    Allow, Deny and a choice go out once; a press meant for what was there before is not an answer; nothing cut off
//              is ever beside Allow; a long request must be read to its end; what did not arrive says so.
//   keys       Tab order, Escape, focus stays where it was when a card comes.
// The real call in it, and its button, are in chat-call-checks.cjs. Pictures: CHAT_CALL_SHOTS (default data/ui-review/chat-call), top-*.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SAID = 'The page waits for every review before it shows anything. Want me to load those after?';
const once = [{ id: 'once', label: 'Allow', behavior: 'allow', scope: 'once' }, { id: 'no', label: 'Deny', behavior: 'deny', scope: 'once' }];
const RUN = { id: 'run', title: 'Run a command?', target: 'npm run', arguments: '{"command": "npm run build"}', choices: once };
const LONG = { id: 'long', title: 'Change 3 files and publish the page?', arguments: JSON.stringify({ command: 'index.html\ncss/hero.css\njs/reviews.js\ngit push origin main' }), choices: once };
const PHOTOS = { id: 'photos', kind: 'question', questions: [{ question: 'Keep the old photos on the page?', options: [{ label: 'Keep them' }, { label: 'Take them off' }] }] };
const speaking = { line: { state: 'speaking', text: 'Kairos is speaking…' }, reply: SAID, heard: ['The page waits for every review before it shows anything. Want me'] };
const LISTEN = { line: { state: 'listening', text: 'Listening…' } };
const STATES = {
  'win-speak': speaking, 'win-listen': LISTEN, 'win-you': { line: { state: 'you', text: 'Yes, and keep the first three on the page', own: true } },
  'win-think': { line: { state: 'working', text: 'Working…' } }, 'win-muted': { line: { state: 'muted', text: 'You are muted. Type, or unmute.' }, snap: { micMuted: true } },
  'win-quiet': { ...speaking, snap: { voiceMuted: true } }, 'win-bot': { ...speaking, name: 'Pia', reply: 'Two are ready. The first keeps the ring gold.', heard: ['Two are ready.'], bot: true },
  'win-ask': { ...LISTEN, ask: RUN }, 'win-question': { ...LISTEN, ask: PHOTOS }, 'win-long': { ...LISTEN, ask: LONG },
  'win-ended': { ended: { title: '4:12 · Call ended', line: 'The recap is in the chat.', dropped: false, stays: false } },
  'win-dropped': { ended: { title: '4:12 · The call dropped', line: 'What was said is in the chat.', dropped: true, stays: true } },
  'small-speak': { ...speaking, height: 64, captions: false }, 'small-ask': { ...LISTEN, ask: RUN, height: 64, captions: false }, 'small-narrow': { ...speaking, width: 260 },
  'small-ended': { height: 64, ended: { title: '4:12 · Call ended', line: 'The recap is in the chat.', dropped: false, stays: false } },
};

module.exports = async ({ js, win, waitFor, delay, navigate, root }) => {
  const folder = process.env.CHAT_CALL_SHOTS || path.join(root, 'data', 'ui-review', 'chat-call');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const shot = async name => { await delay(250); const r = await js("(() => { const r = __top.frame.getBoundingClientRect(); return { x: r.x - 8, y: r.y - 8, width: r.width + 16, height: r.height + 16 }; })()"); fs.writeFileSync(path.join(folder, `top-${name}.png`), (await win.webContents.capturePage(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v)])))).toPNG()); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  await navigate('home');
  await js(String.raw`Promise.all(['callTopWindow', 'callBrowserFloat', 'mascot'].map(n => import('/static/js/' + n + '.js'))).then(([w, b]) => {
    const t = window.__top = { log: [], result: { ok: true } };
    t.close = () => { t.ui?.remove(); t.look?.stop(); t.frame?.remove(); t.ui = null; };
    t.open = async state => {
      t.close(); t.log = []; t.result = { ok: true }; t.state = state;
      const frame = t.frame = document.createElement('iframe'); frame.style.cssText = 'position:fixed;left:40px;top:40px;border:0;z-index:950;width:' + (state.width || 340) + 'px;height:' + (state.height || 168) + 'px'; document.body.append(frame);
      const small = t.win = frame.contentWindow; t.resizes = [];
      small.resizeBy = (x, y) => { t.resizes.push(y); frame.style.height = frame.offsetHeight + y + 'px'; };
      t.look = b.mirrorLook(document, small.document);
      const view = () => { const s = t.state; return { snap: {}, line: {}, reply: '', heard: [], ask: null, ended: null, name: 'Kairos', captions: true, captionsOffered: true, size: 'medium', faceKey: '', ...s,
        face: s.bot ? () => { const n = document.createElement('span'); n.className = 'test-face'; n.style.cssText = 'width:36px;height:36px;background:#7a5'; return n; } : null }; };
      const say = name => (...a) => { t.log.push([name, ...a]); };
      const act = { toggleMic: say('mic'), toggleVoice: say('voice'), send: text => { t.log.push(['send', text]); return true; }, hangup: say('hangup'), back: say('back'), openChat: say('chat'), close: say('close'),
        setCaptions: on => { t.log.push(['captions', on]); t.state = { ...t.state, captions: on }; },
        answer: async (ask, choice) => { t.log.push(['answer', ask.id, choice]); const r = t.result; if (r.ok || r.gone) t.state = { ...t.state, ask: null }; return r; },
        devices: { mics: async () => [{ id: 'a', label: 'Headset', chosen: true }], chooseMic: async id => { t.log.push(['mic-is', id]); }, speakers: async () => [{ id: '1', label: 'Headphones', chosen: true }, { id: '2', label: 'Laptop speakers' }, { id: '3', label: 'Monitor' }],
          chooseSpeaker: async id => { t.log.push(['speaker-is', id]); }, volume: async () => 0.7, setVolume() {} } };
      t.ui = w.drawTopWindow({ win: small, view, act }); await t.look.ready; await small.document.fonts?.ready; t.ui.styled(); return true;
    };
    t.set = more => { t.state = { ...t.state, ...more }; t.ui.paint(); return true; };
    t.$ = s => t.win.document.querySelector(s); t.$$ = s => [...t.win.document.querySelectorAll(s)].filter(n => n.getClientRects().length);
    t.press = text => { const n = t.$$('button').find(n => n.textContent === text || n.getAttribute('aria-label') === text); if (!n || n.disabled) return false; n.click(); return true; };
    t.box = s => { const n = typeof s === 'string' ? t.$(s) : s; if (!n || !n.getClientRects().length) return null; const r = n.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1) }; };
    t.text = () => [...t.$('.ct').children].filter(n => !n.matches('.ct-said')).map(n => n.innerText).join(' ').replace(/\s+/g, ' ').trim();
    t.buttons = () => t.$$('.ct-buttons button').map(n => n.textContent + (n.disabled ? '-' : ''));
    t.labels = () => t.$$('.ct-row button').map(n => n.getAttribute('aria-label') || n.textContent);
    t.inside = () => { const W = t.win.innerWidth, H = t.win.innerHeight; return t.$$('.ct *').filter(n => !n.closest('.ct-said, .ct-well, svg, .ct-face')).filter(n => { const r = n.getBoundingClientRect(); return r.x < -.5 || r.y < -.5 || r.right > W + .5 || r.bottom > H + .5; }).map(n => n.className); };
    return true; })`);
  const T = expression => js(`(t => ${expression})(window.__top)`);
  const open = async state => { await js(`window.__top.open(${JSON.stringify(state)})`); await delay(60); };
  const settled = () => delay(460);   // a card that has just come takes no yes yet
  try {
    for (const look of ['default', 'night']) {
      await setTheme(look);
      const name = look === 'night' ? 'night' : 'parchment';
      for (const [state, given] of Object.entries(STATES)) {
        await open(given);
        assert.deepEqual(await T('t.inside()'), [], `${state} ${name}: nothing leaves the window`);
        await shot(`${state}-${name}`);
      }
      // The row: 40 px, 8 apart, in the middle, 12 px from the bottom.
      await open(STATES['win-speak']);
      const row = await T("({ light: t.box('.ct-light'), keys: t.box('.ct-controls'), end: t.box('.ct-end'), key: t.box('.ct-type-key'), radius: ['.ct-light', '.ct-controls', '.ct-end'].map(s => t.win.getComputedStyle(t.$(s)).borderTopLeftRadius) })");
      assert.deepEqual([row.light.w, row.light.h, row.keys.h, row.end.w, row.end.h, row.key.w, row.key.h], [40, 40, 40, 40, 40, 32, 32], `${name}: the row's pieces`);
      assert.deepEqual([row.keys.x - row.light.r, row.end.x - row.keys.r, 168 - row.end.b].map(Math.round), [8, 8, 12], `${name}: 8 px apart, 12 px up`); assert.ok(Math.abs(row.light.x + row.end.r - 340) <= 1.5, `${name}: in the middle`);
      assert.deepEqual(row.radius, ['50%', '12px', '12px']);
      assert.deepEqual(await T('t.labels()'), ['Back to the chat', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Type a message', 'Captions', 'End call']);
      const words = await T("({ who: t.$('.ct-who').textContent, now: t.$('.ct-text span').textContent, later: t.$('.ct-later').textContent, size: t.win.getComputedStyle(t.$('.ct-text')).fontSize, tones: [t.win.getComputedStyle(t.$('.ct-text')).color, t.win.getComputedStyle(t.$('.ct-later')).color] })");
      assert.deepEqual([words.who, words.now, words.later.trim(), words.size], ['Kairos', 'The page waits for every review before it shows anything. Want me', 'to load those after?', '15px']); assert.notEqual(words.tones[0], words.tones[1], 'not said yet is faint');
      assert.equal(await T("t.win.document.documentElement.dataset.appearance"), await js('document.documentElement.dataset.appearance'), 'it has the page\'s look');
      // A bot's face in the place of the light.
      await open(STATES['win-bot']); assert.deepEqual(await T("[t.box('.ct-light').w, t.box('.ct-face').w, t.$('.ct-light').title, t.$('.ct-who').textContent]"), [44, 36, 'Back to the call with Pia', 'Pia']);
      // Small, and narrow.
      await open(STATES['small-speak']); assert.equal(await T("t.box('.ct-words')"), null, 'under 124 px: only the row'); assert.equal(await T("Math.round(t.box('.ct-row').y)"), 12);
      await open(STATES['small-narrow']); assert.deepEqual(await T('t.labels()'), ['Back to the chat', 'Mute yourself', 'Mute the voice', 'Type a message', 'End call'], 'under 300 px: no arrows, no Captions');
      // A short request: whole, with Allow; the board's measures.
      await open(STATES['win-ask']); await settled();
      const card = await T("({ card: t.box('.ct-card'), row: t.box('.ct-row'), border: t.win.getComputedStyle(t.$('.ct-card')).borderTopWidth, title: t.win.getComputedStyle(t.$('.ct-title')).fontSize, buttons: t.buttons(), h: t.box('.ct-buttons button').h, line: t.$('.ct-line').textContent })");
      assert.deepEqual([card.card.x, card.card.y, card.card.w, Math.round(card.row.y - card.card.b)], [12, 12, 316, 8]); assert.deepEqual([card.border, card.title, card.h, card.line], ['1px', '14px', 28, 'npm run build']); assert.deepEqual(card.buttons, ['Deny', 'Allow']);
      await T("t.press('Allow')"); await delay(80); assert.deepEqual(await T('t.log'), [['answer', 'run', 'allow']]); assert.equal(await T("t.$('.ct-done').textContent"), 'Allowed'); await shot(`win-allowed-${name}`);
      await waitFor("!__top.$('.ct-done')", 4000); assert.equal(await T("t.$('.ct-status').textContent"), 'Listening…', 'two seconds later the words are back');
      await open(STATES['win-question']); await settled(); assert.deepEqual(await T('t.buttons()'), ['Skip', 'Keep them', 'Take them off']); await T("t.press('Take them off')"); await delay(80); assert.deepEqual(await T('t.log[0]'), ['answer', 'photos', { label: 'Take them off' }]);
      // A long one: no Allow until all of it is in sight.
      await open(STATES['win-long']); await settled(); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Read it all']);
      await T("t.press('Read it all')"); await delay(150); assert.equal(await T('t.win.innerHeight'), 246, 'the window grows'); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Allow'], 'all four lines are in sight'); assert.deepEqual(await T("[...t.$$('.ct-well .ct-line')].map(n => n.textContent)"), ['index.html', '  css/hero.css', '  js/reviews.js', '  git push origin main']);
      assert.equal(await T("t.box('.ct-buttons button').h"), 30); await shot(`win-long-open-${name}`);
      // What did not arrive.
      await T("(t.result = { gone: false, line: 'Nothing has run.' }, true)"); await settled(); await T("t.press('Allow')"); await delay(100);
      assert.ok((await T('t.text()')).startsWith('Your answer did not reach Kairos Nothing has run.')); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Allow again']); await shot(`win-unsent-${name}`);
      // Typing and the speaker's menu.
      await open(STATES['win-listen']); await T("t.press('Type a message')"); await delay(60); assert.equal(await T("t.win.document.activeElement.className"), 'ct-input'); assert.deepEqual(await T("[t.box('.ct-field').h, t.box('.ct-send').w]"), [40, 28]);
      await T("(t.$('.ct-input').value = 'Use the photos from May', true)"); await shot(`win-type-${name}`);
      await T("(t.$('.ct-input').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), true)"); assert.deepEqual(await T('t.log.at(-1)'), ['send', 'Use the photos from May']);
      await T("(t.$('.ct-input').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)"); assert.equal(await T("t.win.document.activeElement.getAttribute('aria-label')"), 'Type a message');
      await T("t.press('Choose a speaker and volume')"); await waitFor("!!__top.$('.ct-words .chat-call-menu')"); await delay(120);
      const menu = await T("({ h: t.win.innerHeight, menu: t.box('.chat-call-menu'), row: t.box('.ct-row'), out: t.inside(), list: t.$('.chat-call-menu-list').scrollHeight - t.$('.chat-call-menu-list').clientHeight })");
      assert.equal(menu.h, 290); assert.equal(menu.menu.w, 250); assert.ok(menu.menu.b <= menu.row.y && menu.list <= 1 && !menu.out.length, `${name}: the menu is whole: ${JSON.stringify(menu)}`); await shot(`win-menu-${name}`);
      await T("(t.$('.ct-row').dispatchEvent(new t.win.PointerEvent('pointerdown', { bubbles: true })), t.$('.ct-row').click(), true)"); await delay(80); assert.equal(await T('t.win.innerHeight'), 168, 'and back to its size');
    }

    // One look is enough for the rest. A press meant for what was there before the card is not an answer.
    await open(LISTEN); await js(`__top.set({ ask: ${JSON.stringify(RUN)} })`); await T("t.press('Allow')"); assert.deepEqual(await T('t.log'), [], 'too soon: not an answer'); assert.equal(await T("t.$('.ct-said').textContent"), 'Kairos is asking: Run a command?'); assert.notEqual(await T('t.win.document.activeElement.dataset.act'), 'allow', 'a card never takes the focus');
    // A command too wide for the card is not beside Allow, at any text it may hold; nor in a narrower window.
    await open({ ...LISTEN, ask: { ...RUN, id: 'wide', arguments: JSON.stringify({ command: 'npm run build -- --mode production --out C:/work/site && npm run publish' }) } }); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Read it all']);
    await open({ ...LISTEN, width: 250, ask: { ...RUN, arguments: JSON.stringify({ command: 'npm run build --workspace shop' }) } }); assert.ok(!(await T('t.buttons()')).includes('Allow'));
    // Longer than the window: Allow waits for the end.
    await open({ ...LISTEN, ask: { ...LONG, id: 'very', arguments: JSON.stringify({ command: Array.from({ length: 40 }, (_, i) => `step ${i + 1}`).join('\n') }) } }); await T("t.press('Read it all')"); await delay(150); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Allow-']);
    await settled(); await T("(t.$('.ct-well').scrollTop = 99999, true)"); await waitFor("__top.buttons().join() === 'Deny,Allow'"); await shot('read-to-the-end');
    // Made very low while it is open for reading: only a sliver is in sight, so scrolling frees nothing; made taller, it can be read again.
    await T("(t.frame.style.height = '170px', true)"); await delay(150); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Open the chat']);
    await T("(t.$('.ct-well').scrollTop = 99999, t.$('.ct-well').dispatchEvent(new t.win.Event('scroll')), true)"); await delay(80); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Open the chat'], 'too low to read: no Allow'); await shot('too-low-to-read');
    await T("(t.frame.style.height = '260px', true)"); await delay(150); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Allow-'], 'taller again: to be read to its end again');
    // What the server cut, and a question with more than three answers, are answered in the chat.
    await open({ ...LISTEN, ask: { ...RUN, id: 'cut', arguments: `{"text": "${'a'.repeat(3990)}…` } }); await T("t.press('Read it all')"); await delay(120); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Open the chat']); await T("t.press('Open the chat')"); assert.deepEqual(await T('t.log'), [['chat']]);
    // A card that comes while the person types leaves the text and the focus; the row says so.
    await open(LISTEN); await T("t.press('Type a message')"); await T("(t.$('.ct-input').value = 'half a', true)"); await js(`__top.set({ ask: ${JSON.stringify(RUN)} })`);
    assert.deepEqual(await T("[t.$('.ct-input').value, t.win.document.activeElement.className, t.$('.ct-asking').hidden]"), ['half a', 'ct-input', false]); await T("t.press('Show')"); await delay(80); assert.deepEqual(await T('t.buttons()'), ['Deny', 'Allow']);
    // Captions off, a card: Show makes room for it, and the window goes back after the answer.
    await open(STATES['small-ask']); assert.equal(await T("t.$('.ct-asking-words').textContent"), 'Kairos is asking'); await T("t.press('Show')"); await delay(100); assert.equal(await T('t.win.innerHeight'), 168); await settled(); await T("t.press('Deny')"); await delay(100); assert.equal(await T("t.$('.ct-done').textContent"), 'Denied');
    await waitFor('__top.win.innerHeight === 64', 4000);
    // Answered somewhere else: the card leaves.
    await open(STATES['win-ask']); await T('t.set({ ask: null })'); assert.equal(await T("t.$('.ct-card')"), null);
    // The Captions key: the setting, and the window's height.
    await open(STATES['win-speak']); await T("t.press('Captions')"); await delay(80); assert.deepEqual(await T('[t.log[0], t.win.innerHeight]'), [['captions', false], 64]);
    // The end closes by itself, not under the pointer; a dropped call stays.
    await open(STATES['win-ended']); await delay(3000); await T("(t.win.document.documentElement.dispatchEvent(new t.win.PointerEvent('pointermove', { bubbles: true })), true)"); await delay(3000); assert.deepEqual(await T('t.log'), [], 'held under the pointer');
    await T("(t.win.document.documentElement.dispatchEvent(new t.win.PointerEvent('pointerleave')), true)"); await waitFor("__top.log.at(-1)?.[0] === 'close'", 7000);
    // The page's look changes while it is open.
    await open(STATES['win-speak']); const before = await T("t.win.getComputedStyle(t.$('.ct')).backgroundColor"); await setTheme('default'); assert.notEqual(await T("t.win.getComputedStyle(t.$('.ct')).backgroundColor"), before, 'it follows the theme while open');
    await setTheme('night'); for (const size of ['small', 'large']) { await open({ ...speaking, size }); assert.deepEqual(await T('t.inside()'), []); await shot(`win-speak-${size}`); }
  } finally {
    await js("window.__top?.close(), delete window.__top, true"); await setTheme(startTheme); await delay(200);
  }
};
