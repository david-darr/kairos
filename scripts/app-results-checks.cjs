// What a connected app made, in the reply that asked for it (Designs/Chats/Connected apps; host feature chat_app_results).
// Files: static/js/chatAppResult.js, chatAppResultModel.js, permissionPrice.js, static/css/chat-app-results.css and the
// hooks in views/chat.js and chatStream.js. Run with `ui-smoke.cjs --app-results-only`; the rules alone are
// scripts/test_chat_app_result.cjs. Everything is made up; no app is asked anything.
//
// Three chats stand in for the server while demoState.appResults is set:
//   off       the feature off again: what was saved stays readable, without the buttons that need it.
//   saved     three posters: one line with account and price, 336 x 420 with 68 x 85 beside it, a press chooses, the actions act on
//             the chosen one, and the call's chip is not shown a second time.
//   kinds     one picture, a video that does not start by itself, a sound, files with one that was too large.
//   states    not made, stopped, no answer (Check alone, which asks and sends nothing again), signed out, not connected.
//   asked     after a Check that found nothing: what was asked, where to look and the two answers, side by side also in a narrow
//             window; an answer sends nothing and can be undone.
//   live      the line comes and changes in place; a picture that is there is never loaded again; the news is said once; the text
//             being read does not move.
//   price     the Permission card with a price, an unknown one, and not enough: never an always choice.
//   small     320 px of width, less motion.
//   pictures  Night and Parchment, to APP_RESULTS_SHOTS (default data/ui-review/app-results).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = 1_790_000_000;
const APP = { product: 'higgsfield', name: 'Higgsfield', mark: 'H', color: '#26262B', account: 'Studio North', kind: 'connector' };
const record = (n, extra = {}) => ({ v: 1, id: `ar_${String(n).padStart(32, '0')}`, tool: 'mcp__higgsfield__generate_image', at: T + 2 + n, app: APP, action: 'Generated image', state: 'done', progress: null,
  text: '', media: [], links: [{ title: 'In the library', url: 'https://library.example/r/1' }], data: null, data_size: 0, view: null, job: { id: `j${n}`, state: 'completed' }, makes: true, ...extra });
// A chat file's address, as the server gives one: 24 characters that say nothing. Here the end of it says which.
const FILES = { 'poster-1': 'a1', 'poster-2': 'a2', 'poster-3': 'a3', 'wide-2': 'b2', clip: 'c1', sound: 'd1', print: 'e1' };
const file = name => `/chat-files/${FILES[name].padStart(24, '0')}`;
const poster = (n, extra = {}) => ({ key: `p${n}`, id: `file-p${n}`, kind: 'image', name: `Ridge poster ${n}.png`, mime: 'image/png', size: 2_400_000, state: 'ready', url: file(`poster-${n}`), ...extra });
const EXPECTS = { count: 3, kind: 'image', ratio: '4:5' };
const COLOURS = [['#d9a662', '#5b3a2c', '#1d1512'], ['#8fb3c4', '#3b5563', '#141b20'], ['#c98a86', '#5a3440', '#1b1216']];
const drawing = (name, w, h) => {
  const [light, mid, dark] = COLOURS[(Number(name.match(/(\d)$/)?.[1]) || 1) - 1];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${light}"/><stop offset=".6" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/><path d="M0 ${h * .7} L${w * .3} ${h * .42} L${w * .5} ${h * .6} L${w * .74} ${h * .34} L${w} ${h * .62} V${h} H0Z" fill="${dark}"/><circle cx="${w * .72}" cy="${h * .2}" r="${w * .07}" fill="#fff3cf"/></svg>`;
};
// Two seconds of sound that swells, so the wave has a shape.
const SOUND = (() => {
  const rate = 8000, n = rate * 2, out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(Math.sin(i / rate * 440 * 6.283) * 20000 * Math.abs(Math.sin(i / n * 9.4))), 44 + i * 2);
  return out;
})();

const POSTERS = record(1, { media: [poster(1), poster(2), poster(3)], cost: { amount: 6, unit: 'credits' }, expects: EXPECTS });
const CHIP = at => ({ name: 'Higgsfield', product: 'higgsfield', mark: 'H', color: '#26262B', tool: 'generate_image', action: 'Generated image', at, ok: true });
const LOOK_UP = { name: 'Google Drive', product: 'google_drive', mark: 'G', color: '#1A73E8', tool: 'search', action: 'Searched files', at: T + 1, ok: true };
const ask = (content, i) => ({ role: 'user', content, ts: T + i });
const answer = (content, i, extra = {}) => ({ role: 'assistant', content, ts: T + i, ...extra });
const CHATS = {
  ar1: { title: 'Winter posters', messages: [ask('Three posters for the ridge walk, 4:5. Look at the brief first.', 0),
    answer('I read the brief and kept the light low, as it asks. Here are three for the ridge walk.', 40, { connectors: [LOOK_UP, CHIP(POSTERS.at)], app_results: [POSTERS] })] },
  ar2: { title: 'One of each', messages: [ask('One wide picture.', 0),
    answer('Here it is.', 5, { app_results: [record(2, { cost: { amount: 2, unit: 'credits' }, media: [poster(2, { name: 'Ridge wide 2.png', url: file('wide-2') })] })] }),
    ask('A short clip of it.', 10), answer('A slow push towards the hut.', 15, { app_results: [record(3, { action: 'Generated video', cost: { amount: 18, unit: 'credits' }, media: [{ key: 'v1', id: 'file-v1', kind: 'video', name: 'Ridge push.webm', mime: 'video/webm', size: 9_000_000, state: 'ready', url: file('clip') }] })] }),
    ask('And wind for it.', 20), answer('Two seconds of wind.', 25, { app_results: [record(4, { action: 'Generated sound', cost: { amount: 1, unit: 'credits' }, media: [{ key: 's1', id: 'file-s1', kind: 'audio', name: 'Wind.wav', mime: 'audio/wav', size: 32044, state: 'ready', url: file('sound') }] })] }),
    ask('The files for the printer.', 30), answer('Both are below. The raw film is too large to keep here.', 35, { app_results: [record(5, { action: 'Exported', media: [
      { key: 'f1', id: 'file-f1', kind: 'file', name: 'Ridge print.pdf', mime: 'application/pdf', size: 4 * 1048576, state: 'ready', url: file('print') },
      { key: 'f2', id: '', kind: 'video', name: 'Ridge raw.mov', mime: 'video/quicktime', size: 3 * 1024 ** 3, state: 'refused', reason: 'too_large' }] })] })] },
  ar3: { title: 'What can go wrong', messages: [ask('A poster with a famous face.', 0),
    answer('That one was refused.', 5, { app_results: [record(6, { state: 'failed', text: 'Higgsfield refused the prompt. No credits were used.', job: null, expects: EXPECTS, links: [] })] }),
    ask('Three quiet ones, then.', 10), answer('You stopped it after the first.', 15, { app_results: [record(7, { state: 'stopped', expects: EXPECTS, media: [poster(1)], job: { id: 'j7', state: 'pending' } })] }),
    ask('Once more.', 20), answer('No answer came back.', 25, { app_results: [record(8, { state: 'uncertain', job: { id: 'j8', state: 'uncertain' } })] }),
    ask('And now?', 30), answer('The app wants a sign-in.', 35, { app_results: [record(9, { need: 'sign_in', state: 'failed', job: null })] }),
    ask('With another app?', 40), answer('That one is not connected.', 45, { app_results: [record(10, { need: 'connect', state: 'failed', job: null, app: { ...APP, account: '' } })] })] },
  ar5: { title: 'A film of the ridge', messages: [ask('Eight seconds of the ridge at dawn.', 0), answer('No answer came back. I did not send it again.', 5, { app_results: [] })] },
  ar4: { title: 'While it works', messages: Array.from({ length: 8 }, (_, i) => [ask(`Question ${i + 1} about the walk.`, i * 10), answer(`Answer ${i + 1}. ${'The path climbs along the ridge and comes down by the lake. '.repeat(9)}`, i * 10 + 5)]).flat() },
};

const OPEN = () => record(31, { action: 'Generated video', at: Date.now() / 1000 - 1800, state: 'uncertain', job: null, links: [],
  asked: { what: '1 video, 8 seconds, 16:9', words: 'The ridge at dawn', price: { amount: 18, unit: 'credits' }, url: 'https://higgsfield.ai/' } });

function backend({ state, liveRuns, liveBroadcast }) {
  const asked = [], studio = [];
  return {
    asked, studio,
    /** The whole record again, in the place of the one with its id, as services/chat_live.py sends it. */
    result(id, value) {
      const run = liveRuns[id];
      run.appResults = [...(run.appResults || []).filter(one => one.id !== value.id), value]; run.revision++;
      liveBroadcast({ type: 'app_result', sessionId: id, turnId: run.turnId, revision: run.revision, value });
    },
    start(id, prompt) {
      liveRuns[id] = { turnId: `${id}-turn`, revision: 1, status: 'processing', text: '', startedAt: Date.now() / 1000, prompt, sessionTitle: CHATS[id].title, permission: null, toolEvents: [], toolSteps: [], appResults: [], stopping: false, error: null };
      CHATS[id].messages.push(ask(prompt, 500));
      liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(liveRuns[id]) });
    },
    keep(id, message) { CHATS[id].messages.push(message); },
    saved(id, value) { liveBroadcast({ type: 'app_result_saved', sessionId: id, runId: 'r1', value }); },
    serve(url, req, res) {
      if (!state.appResults) return false;
      const json = (value, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
      const p = url.pathname;
      if (p === '/api/app-results/features') return json({ chat_app_results: !!state.arOn, chat_app_pages: false });
      const one = CHATS.ar5.messages[1].app_results[0], own = p.match(/^\/api\/app-results\/ar5\/(ar_\d+)\/(check|answer)$/);
      if (own && req.method === 'POST') {
        let body = ''; req.on('data', part => { body += part; }); req.on('end', () => {
          const { went } = body ? JSON.parse(body) : {}; asked.push([own[2], went]);
          if (own[2] === 'check' && one.answer) { if (state.arThere) { for (const key of ['answer', 'undo', 'looked']) delete one[key]; Object.assign(one, { state: 'done', media: [poster(3)] }); } }
          else if (own[2] === 'check') one.looked = state.arCannot ? 'cannot' : 'none'; else if (went === null) { delete one.answer; delete one.undo; } else Object.assign(one, { answer: went ? 'went' : 'not', undo: true });
          json({ record: one });
        });
        return true;
      }
      const check = p.match(/^\/api\/app-results\/(ar\d)\/(ar_\d+)\/check$/);
      if (check && req.method === 'POST') { asked.push(check[2]); return json({ record: record(8, { media: [poster(3)], cost: { amount: 2, unit: 'credits' } }) }); }
      // Studio, as far as "Use in Studio" asks it: a new video, the file put in it, and the video saved with it as a shot.
      if (state.arStudio && p === '/api/tab-studio/looks') return json({ default: 'kairos', looks: [] });
      if (state.arStudio && p === '/api/system/custom-tabs') return json([{ id: 'studio', slug: 'studio', name: 'Studio', enabled: true, icon: 'video' }]);
      const video = p === '/api/videos' ? '' : /^\/api\/videos\/([a-z0-9]+)(\/assets)?$/.exec(p);
      if (state.arStudio && video !== null) {
        if (video === '' && req.method === 'GET') return json([{ id: 'winterwalk', title: 'Winter walk', beats: [{ id: 'b1', kind: 'title', bars: 4 }], bpm: 120 }, { id: 'hutfilm', title: 'The hut at night', beats: [{ id: 'b1', kind: 'title', bars: 8 }], bpm: 120 }]);
        if (video[2]) return json({ asset: 'assets/ridge.png' });
        if (req.method === 'DELETE') { studio.push('deleted'); return json({ ok: true }); }
        let body = ''; req.on('data', part => { body += part; }); req.on('end', () => { const got = body ? JSON.parse(body) : {}; if (body) studio.push([req.method, got]); json({ id: 'newvideo', bpm: 120, ...got }); });
        return true;
      }
      const chat = p.match(/^\/api\/sessions\/(ar\d)(\/family)?$/);
      if (chat && CHATS[chat[1]] && req.method === 'GET') {
        if (chat[2]) return json({ parent: null, self: null, workspace: { show: false, why: [], made: 0 } });
        const { title, messages } = CHATS[chat[1]];
        // As the server does, also while the feature is off (core/app_results.py shown): what was saved is sent as it is.
        return json({ id: chat[1], title, model_endpoint_id: 'm1', created_at: T, updated_at: T + 60, permission_mode: 'base', messages });
      }
      // What the viewer asks about a file before it shows it.
      const about = p === '/api/chat/artifacts' && Object.keys(FILES).find(one => file(one) === url.searchParams.get('url'));
      if (about) return json({ kind: 'image', name: 'Ridge poster.png', size: 2_400_000, width: 1080, height: 1350, mime_type: 'image/png' });
      const name = p === '/api/chat/artifacts/content' && Object.keys(FILES).find(one => file(one) === url.searchParams.get('url'));
      if (!name) return false;
      if (name === 'sound') { res.setHeader('Content-Type', 'audio/wav'); res.setHeader('Content-Length', SOUND.length); res.end(SOUND); return true; }
      if (name === 'clip') return state.arClip ? (res.setHeader('Content-Type', 'video/webm'), res.end(state.arClip), true) : false;
      if (name === 'print') { res.setHeader('Content-Type', 'application/pdf'); res.end('%PDF-1.4\n%%EOF'); return true; }
      res.setHeader('Content-Type', 'image/svg+xml'); res.end(name.startsWith('wide') ? drawing(name, 1600, 900) : drawing(name, 1080, 1350)); return true;
    },
  };
}

module.exports = async ({ js, win, writes, waitFor, delay, navigate, demoState, root, live, liveChange, liveChunk, liveFinish }) => {
  const folder = process.env.APP_RESULTS_SHOTS || path.join(root, 'data', 'ui-review', 'app-results');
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
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length >= ${CHATS[id].messages.length}`);
    await delay(500);
  };
  const at = n => `document.querySelector('#chat-messages .ar[data-record="${record(n).id}"]')`;
  const click = expr => js(`(() => { const n = ${expr}; if (!n) throw Error(${q('Nothing at ' + expr)}); n.click(); return true; })()`);
  const scrollTo = n => js(`(() => { const m = document.querySelector('#chat-messages'); m.scrollTop += ${at(n)}.closest('.msg').getBoundingClientRect().top - m.getBoundingClientRect().top - 80; return true; })()`);
  const read = n => js(`(() => { const r = ${at(n)}; if (!r) return null; const box = s => { const b = r.querySelector(s)?.getBoundingClientRect(); return b && { x: b.x, y: b.y, w: Math.round(b.width), h: Math.round(b.height), right: b.right, bottom: b.bottom }; };
    const seen = s => [...r.querySelectorAll(s)].filter(x => x.getClientRects().length);
    return { state: r.dataset.state, label: r.getAttribute('aria-label'), app: r.querySelector('.ar-app').textContent, account: r.querySelector('.ar-account')?.textContent || '', right: seen('.ar-state')[0]?.textContent || '', text: seen('.ar-text')[0]?.textContent || '',
      buttons: seen('.ar-btn').map(b => b.textContent), icons: seen('.ar-actions .ar-icon-btn').map(b => b.getAttribute('aria-label')), card: r.querySelector('.ar-head').classList.contains('is-card'),
      width: Math.round(r.getBoundingClientRect().width), line: box('.ar-line'), large: box('.ar-large'), thumbs: seen('.ar-thumb').map(t => { const b = t.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), on: t.getAttribute('aria-pressed') }; }),
      empty: seen('.ar-empty').length, rows: seen('.ar-row').map(x => [x.querySelector('.ar-row-name').textContent, x.querySelector('.ar-row-facts').textContent, x.querySelector(':scope > .ar-btn, :scope > .ar-icon-btn')?.textContent || x.querySelector(':scope > .ar-icon-btn')?.getAttribute('aria-label')]),
      bar: seen('.ar-bar')[0]?.getAttribute('aria-valuenow') || null, sources: [...r.querySelectorAll('img, video, audio')].map(x => new URL(x.currentSrc || x.src).pathname) }; })()`);

  assert.equal(await js("fetch('/api/makes?chat=s1').then(r => r.status)"), 200, 'the makes helper answers');
  demoState.arClip = Buffer.from(await js("fetch('/api/chat/artifacts/content?session_id=s1&url=' + encodeURIComponent('/chat-files/dddddddddddddddddddddddd')).then(r => r.arrayBuffer()).then(b => Array.from(new Uint8Array(b)))"));
  demoState.appResults = demoState.arStudio = true;
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await setTheme('night');

    // -- off -------------------------------------------------------------------------------------------------------------
    demoState.arOn = false; await reset();
    await open('ar1');
    // Switched on once, off now: what was saved stays readable, and nothing is offered that needs the feature.
    await waitFor(`${at(1)}?.querySelector('.ar-large img')?.naturalWidth > 0`);
    let off = await read(1);
    assert.deepEqual([off.app, off.right, off.thumbs.length, off.buttons, off.icons], ['Higgsfield', '6 credits', 3, ['Use in Studio'], ['Save', 'Open in Higgsfield']], 'off: the pictures, what they cost and Save stay');
    assert.match(await js("document.querySelector('#chat-messages .msg-connectors').textContent"), /Google Drive|Searched/, 'off: the look-up keeps its chip');
    await open('ar3');
    for (const [n, right, text] of [[6, 'Not made', 'Higgsfield refused the prompt. No credits were used.'], [8, 'No answer', 'It may still be made, and paid for.'], [9, 'Signed out', 'Sign in and it carries on from here.']]) {
      off = await read(n); assert.deepEqual([off.right, off.text, off.buttons], [right, text, []], 'off: the words, no button');
    }
    await open('ar2');
    assert.deepEqual((await read(5)).rows.map(row => row[0]), ['Ridge print.pdf', 'Ridge raw.mov'], 'off: the files');

    // -- three posters, saved ----------------------------------------------------------------------------------------------
    demoState.arOn = true; await reset();
    await open('ar1');
    await waitFor(`${at(1)}?.querySelector('.ar-large img')?.naturalWidth > 0`);
    let got = await read(1);
    assert.deepEqual([got.app, got.account, got.right, got.state, got.card], ['Higgsfield', 'Studio North', '6 credits', 'done', false]);
    assert.deepEqual([got.large.w, got.large.h, got.width], [336, 420, 412], `the board's sizes: ${JSON.stringify(got)}`);
    assert.deepEqual(got.thumbs, [{ w: 68, h: 85, on: 'true' }, { w: 68, h: 85, on: 'false' }, { w: 68, h: 85, on: 'false' }]);
    assert.ok(got.line.h >= 30 && got.large.y - got.line.bottom === 10, 'the line, then 10 px, then the pictures');
    assert.deepEqual(got.buttons, ['Use in Studio', 'Make another']); assert.deepEqual(got.icons, ['Save', 'Open in Higgsfield']);
    assert.equal(got.label, 'Higgsfield, Studio North, 3 pictures, 6 credits');
    assert.ok(got.sources.every(source => source === '/api/chat/artifacts/content'), 'files come from the chat, never from the app');
    const chips = await js("document.querySelector('#chat-messages .msg-connectors').textContent");
    assert.ok(/Google Drive|Searched/.test(chips) && !/Higgsfield/.test(chips), `the look-up keeps its chip, the pictures have only their line: ${chips}`);
    assert.equal(await js(`(() => { const m = ${at(1)}.closest('.msg'); return m.querySelector('.msg-body').getBoundingClientRect().bottom <= ${at(1)}.getBoundingClientRect().top; })()`), true, 'under the words');
    await shotBoth('pictures');
    await click(`${at(1)}.querySelectorAll('.ar-thumb')[1]`);
    got = await read(1);
    assert.deepEqual(got.thumbs.map(t => t.on), ['false', 'true', 'false']);
    assert.match(await js(`${at(1)}.querySelector('.ar-large img').src`), /0a2(&|$)/, 'a press shows that one large');
    assert.match(await js(`${at(1)}.querySelector('.ar-actions a').href`), /0a2.*download/, 'and Save saves it');
    await click(`${at(1)}.querySelector('.ar-expand')`);
    await waitFor("!!document.querySelector('.media-viewer')");
    assert.match(await js("document.querySelector('.media-viewer').textContent"), /Ridge poster 2/, 'larger opens the chosen one');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true"); await waitFor("!document.querySelector('.media-viewer')");
    // Use in Studio: New video and the recent ones.
    await click(`[...${at(1)}.querySelectorAll('.ar-btn')].find(b => b.textContent === 'Use in Studio')`);
    await waitFor("!!document.querySelector('.ar-studio')");
    assert.equal(await js("document.querySelector('.ar-studio .custom-select-item').textContent"), 'New video');
    await capture('Night-studio-menu');
    assert.deepEqual(await js("[...document.querySelectorAll('.ar-studio .custom-select-item')].map(n => n.textContent)"), ['New video', 'Winter walk0:08', 'The hut at night0:16']);
    await js("window.addEventListener('jarvis:navigate', e => { window.__went = e.detail; e.stopImmediatePropagation(); }, { capture: true, once: true }), true");
    await click("document.querySelector('.ar-studio .custom-select-item')");
    await waitFor('!!window.__went');
    assert.deepEqual(await js('window.__went'), { tab: 'studio', videoId: 'newvideo' });
    assert.deepEqual([live.studio.map(one => one[0]), live.studio[0][1].title, live.studio[1][1].beats.map(b => [b.kind, b.image])], [['POST', 'PUT'], 'Ridge poster 2', [['image', 'assets/ridge.png']]], 'a new video with the chosen picture as its one shot');
    // Make another is the person's own message, with the chosen picture; what they were typing stays.
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = 'And the date is wrong'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    const sent = writes.filter(w => w.path === '/api/chat/live').length;
    await js(`(() => { const b = [...${at(1)}.querySelectorAll('.ar-btn')].find(b => b.textContent === 'Make another'); b.click(); b.click(); return true; })()`);
    for (let i = 0; i < 60 && writes.filter(w => w.path === '/api/chat/live').length === sent; i++) await delay(100);
    const said = JSON.parse(writes.filter(w => w.path === '/api/chat/live').at(-1).body);
    assert.equal((said.message || said.text).split('\n')[0], 'Make another one like the attached one with the same app.');
    assert.ok(!/Ridge|Higgsfield/.test(said.message || said.text), `no word of the app in the person's message: ${said.message || said.text}`);
    assert.deepEqual(said.references.map(r => [r.kind, r.id]), [['file', 'file-p2']]);
    await delay(300);
    assert.equal(await js("document.querySelector('#chat-input').value"), 'And the date is wrong', 'an unfinished message stays');
    await delay(900);
    assert.equal(writes.filter(w => w.path === '/api/chat/live').length, sent + 1, 'two fast presses send one message');
    assert.equal(await js("document.querySelectorAll('.chat-queue-remove').length"), 0, 'and none waits');
    // Two different buttons at once: one after the other, and the box is left alone.
    await js("(() => { const say = text => document.dispatchEvent(new CustomEvent('kairos:app-result-act', { detail: { sessionId: 'ar1', act: 'say', text } })); say('Try that again with the same app.'); say('Make another one with the same app.'); return true; })()");
    const both = () => writes.filter(w => w.path === '/api/chat/live').slice(sent + 1).map(w => JSON.parse(w.body)).map(w => w.message || w.text);
    const waits = () => js("[...document.querySelectorAll('.chat-queue-text')].map(n => n.textContent)");
    for (let i = 0; i < 60 && both().length + (await waits()).length < 2; i++) await delay(100);
    await delay(500);
    assert.deepEqual([...both(), ...await waits()], ['Try that again with the same app.', 'Make another one with the same app.'], 'both are kept, each once');
    assert.equal(await js("document.querySelector('#chat-input').value"), 'And the date is wrong', 'two at once leave it too');
    await js("(() => { document.querySelector('.chat-queue-remove')?.click(); return true; })()");
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    liveFinish('ar1'); await delay(300);

    // -- one of each kind ----------------------------------------------------------------------------------------------------
    await open('ar2');
    await scrollTo(2); await waitFor(`${at(2)}.querySelector('.ar-large img')?.naturalWidth > 0`); await delay(300);
    got = await read(2);
    assert.deepEqual([got.large.w, got.large.h, got.width, got.thumbs.length], [640, 360, 640, 0], `one picture takes its own shape: ${JSON.stringify(got)}`);
    await shotBoth('one-picture');
    await scrollTo(3); await waitFor(`!!${at(3)}.querySelector('.mr-video')`);
    assert.equal(await js(`${at(3)}.querySelector('video').paused && !${at(3)}.querySelector('video').autoplay`), true, 'a video never starts by itself');
    await shotBoth('video');
    await scrollTo(4); await waitFor(`${at(4)}.querySelectorAll('.ar-wave > span[style]').length === 60`, 6000);
    assert.match(await js(`${at(4)}.querySelector('.ar-time').textContent`), /0:02/);
    assert.equal(await js(`Math.round(${at(4)}.querySelector('.ar-sound').getBoundingClientRect().height)`), 64);
    await shotBoth('sound');
    got = await read(5);
    assert.deepEqual(got.rows, [['Ridge print.pdf', 'PDF, 4 MB', 'Save Ridge print.pdf'], ['Ridge raw.mov', 'Too large to keep here, 3 GB', 'Open in Higgsfield']]);
    assert.deepEqual(got.icons, [], 'files alone have no row of actions');
    await scrollTo(5); await shotBoth('files');

    // -- what can go wrong -----------------------------------------------------------------------------------------------------
    await open('ar3');
    const facts = async n => { const { right, text, buttons, card } = await read(n); return { right, text, buttons, card }; };
    assert.deepEqual(await facts(6), { right: 'Not made', text: 'Higgsfield refused the prompt. No credits were used.', buttons: ['Change it', 'Try again'], card: true });
    assert.deepEqual(await facts(7), { right: 'Stopped', text: '1 of 3 was ready and is kept. Higgsfield may still charge for all 3.', buttons: ['Make the rest', 'Use in Studio'], card: true });
    assert.deepEqual(await facts(8), { right: 'No answer', text: 'It may still be made, and paid for.', buttons: ['Check'], card: true }, 'no answer: Check and nothing that sends it again');
    assert.deepEqual(await facts(9), { right: 'Signed out', text: 'Sign in and it carries on from here.', buttons: ['Sign in'], card: true });
    assert.deepEqual(await facts(10), { right: 'Not connected', text: 'Connect Higgsfield to make this here.', buttons: ['Not now', 'Connect'], card: true });
    await scrollTo(6); await shotBoth('states'); await scrollTo(8); await shotBoth('states-2');
    const before = writes.filter(w => w.path === '/api/chat/live').length;
    await click(`${at(8)}.querySelector('[data-act="check"]')`);
    await waitFor(`${at(8)}.dataset.state === 'done'`);
    assert.deepEqual([live.asked.length, writes.filter(w => w.path === '/api/chat/live').length - before], [1, 0], 'Check asks once and sends nothing');
    await click(`${at(6)}.querySelector('[data-act="change"]')`);
    assert.equal(await js("document.querySelector('#chat-input').value"), 'A poster with a famous face.', 'Change it brings the words back');
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");

    // -- no answer, and the app does not show it: the person is asked ---------------------------------------------------------------
    CHATS.ar5.messages[1].app_results = [OPEN()]; live.asked.length = 0;
    await open('ar5');
    assert.deepEqual(await facts(31), { right: 'No answer', text: 'It may still be made, and paid for.', buttons: ['Check'], card: true }, 'first the look');
    const act31 = id => click(`${at(31)}.querySelector('[data-act="${id}"]')`), turnsBefore = writes.filter(w => w.path === '/api/chat/live').length;
    const line31 = () => js(`(() => { const b = s => { const r = ${at(31)}.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.right)]; }; return { asked: ${at(31)}.querySelector('.ar-asked').textContent, look: b('[data-act=look]'), not: b('[data-act=not]'), went: b('[data-act=went]') }; })()`);
    await js(`${at(31)}.querySelector('[data-act="check"]').focus(), true`);
    await act31('check'); await waitFor(`!!${at(31)}.querySelector('[data-act="went"]')`);
    assert.deepEqual(await facts(31), { right: 'No answer', text: 'Higgsfield doesn’t show it either. Did it go through?', buttons: ['Look in Higgsfield', 'It didn’t go through', 'It went through'], card: true });
    assert.equal(await js("document.activeElement.className"), 'ar-text', 'the focus goes to the question, never on to an answer');
    assert.match(await js(`${at(31)}.querySelector('.ar-said').textContent`), /Did it go through\?/, 'and it is said aloud');
    let placed = await line31();
    assert.match(placed.asked, /^1 video, 8 seconds, 16:9 · 18 credits · asked .+ at /); assert.ok(placed.look[0] === placed.not[0] && placed.not[0] === placed.went[0], 'one line');
    await shotBoth('asked');
    await act31('went'); await waitFor(`${at(31)}.dataset.state === 'went'`);
    assert.deepEqual(await facts(31), { right: 'Went through', text: 'You said that it went through. The file is in Higgsfield, not in this chat.', buttons: ['Undo', 'Look in Higgsfield'], card: true });
    await shotBoth('asked-went');
    await act31('undo'); await waitFor(`!!${at(31)}.querySelector('[data-act="not"]')`);
    await act31('not'); await waitFor(`${at(31)}.dataset.state === 'not-made'`);
    assert.deepEqual(await facts(31), { right: 'Not made', text: 'You said that it didn’t go through. Trying again asks you first, with the price.', buttons: ['Undo', 'Change it', 'Try again'], card: true });
    await shotBoth('asked-not');
    await act31('undo'); await waitFor(`!!${at(31)}.querySelector('[data-act="not"]')`);
    // The app gave no number to ask about, which is what happens most when no answer came.
    CHATS.ar5.messages[1].app_results = [OPEN()]; demoState.arCannot = true;
    await open('ar5'); await act31('check'); await waitFor(`!!${at(31)}.querySelector('[data-act="went"]')`);
    assert.deepEqual(await facts(31), { right: 'No answer', text: 'Kairos can’t look it up in Higgsfield. Did it go through?', buttons: ['Look in Higgsfield', 'It didn’t go through', 'It went through'], card: true });
    await shotBoth('asked-cannot'); demoState.arCannot = false;
    assert.deepEqual([live.asked, writes.filter(w => w.path === '/api/chat/live').length - turnsBefore], [[['check', undefined], ['answer', true], ['answer', null], ['answer', false], ['answer', null], ['check', undefined]], 0], 'nothing is sent');
    // "Try again" looks once more first: there after all, it comes in and nothing is sent; still not there, the person's message goes out.
    for (const there of [true, false]) {
      CHATS.ar5.messages[1].app_results = [OPEN()]; demoState.arThere = there; live.asked.length = 0;
      await open('ar5'); await act31('check'); await waitFor(`!!${at(31)}.querySelector('[data-act="not"]')`);
      await act31('not'); await waitFor(`!!${at(31)}.querySelector('[data-act="again"]')`);
      await act31('again');
      const sentNow = () => writes.filter(w => w.path === '/api/chat/live').length - turnsBefore;
      if (there) await waitFor(`${at(31)}.dataset.state === 'done'`); else for (let i = 0; i < 60 && !sentNow(); i++) await delay(100);
      await delay(300);
      assert.deepEqual([live.asked, sentNow()], [[['check', undefined], ['answer', false], ['check', undefined]], there ? 0 : 1], there ? 'it is there: nobody is asked to pay again' : 'it is not there: it is asked for');
    }
    demoState.arThere = false; await reset();
    CHATS.ar5.messages[1].app_results = [{ ...OPEN(), looked: 'none' }];      // the question stands: the narrow window shows it further down

    // -- while it works ----------------------------------------------------------------------------------------------------------
    await open('ar4');
    live.start('ar4', 'Three posters for the ridge walk, 4:5.');
    await waitFor("!!document.querySelector('#chat-messages .msg[aria-busy=\"true\"]')");
    liveChunk('ar4', 'I am making three.');
    const begun = Date.now() / 1000 - 20;
    const step = extra => live.result('ar4', record(20, { state: 'running', at: begun, expects: EXPECTS, job: { id: 'j20', state: 'pending' }, ...extra }));
    step({});
    await waitFor(`!!${at(20)}`);
    await js(`window.__said = []; new MutationObserver(() => { const t = ${at(20)}?.querySelector('.ar-said').textContent; if (t && t !== window.__said.at(-1)) window.__said.push(t); }).observe(${at(20)}, { subtree: true, childList: true, characterData: true }); true`);
    got = await read(20);
    assert.match(got.right, /^Working · 2\d sStop$/); assert.deepEqual([got.empty, got.large.w, got.large.h, got.bar], [4, 336, 420, null], `places for three, and no bar of our own: ${JSON.stringify(got)}`);
    assert.equal(await js(`(() => { const p = ${at(20)}.closest('.msg').querySelector('.msg-body p'); return Math.round(${at(20)}.getBoundingClientRect().top - p.getBoundingClientRect().bottom); })()`), 12, 'the line stands right under the words, with no typing mark between');
    const chip = () => js(`(() => { const c = ${at(20)}.closest('.msg').querySelector(':scope > .chat-activity'); return [getComputedStyle(c).visibility, c.offsetHeight > 0]; })()`);
    assert.deepEqual(await chip(), ['hidden', true], 'one line says that it works, and the words above it keep their place');
    await shotBoth('working');
    step({ progress: { value: 1, total: 3, message: '' }, media: [poster(1)] });
    await waitFor(`${at(20)}.querySelector('.ar-large img')?.naturalWidth > 0`);
    await js(`window.__first = ${at(20)}.querySelector('.ar-large img'); true`);
    const height = await js(`${at(20)}.getBoundingClientRect().height`);
    step({ progress: { value: 2, total: 3, message: '' }, media: [poster(1), poster(2)] });
    await waitFor(`${at(20)}.querySelectorAll('button.ar-thumb').length === 2`);
    got = await read(20);
    assert.match(got.right, /^2 of 3 · \d+ sStop$/); assert.equal(got.bar, '67'); assert.equal(got.empty, 1);
    assert.equal(await js(`window.__first === ${at(20)}.querySelector('.ar-large img')`), true, 'the first picture was not loaded again');
    assert.equal(await js(`${at(20)}.getBoundingClientRect().height`), height, 'the second one moved nothing');
    await shotBoth('counting');
    // Reading further up: the next change must not move the text.
    await js("(() => { const m = document.querySelector('#chat-messages'); m.scrollTop = Math.round(m.scrollHeight / 3); m.dispatchEvent(new Event('scroll')); return true; })()"); await delay(300);
    const reading = () => js("(() => { const m = document.querySelector('#chat-messages'), top = m.getBoundingClientRect().top; const one = [...m.querySelectorAll('.msg')].find(x => x.getBoundingClientRect().bottom > top + 40); return [m.scrollTop, Math.round(one.getBoundingClientRect().top)]; })()");
    const place = await reading();
    live.result('ar4', record(20, { at: begun, expects: EXPECTS, media: [poster(1), poster(2), poster(3)], cost: { amount: 6, unit: 'credits' } }));
    await waitFor(`${at(20)}.dataset.state === 'done'`); await delay(300);
    assert.deepEqual(await reading(), place, 'a result that arrives does not move what is being read');
    assert.deepEqual(await js('window.__said'), ['Higgsfield, Studio North, making 3 pictures.', 'Higgsfield is done: 3 pictures.'], 'said once when it begins and once when it is done, not at each picture or second');
    live.keep('ar4', answer('I am making three.', 600, { run_id: 'r1', app_results: [record(20, { at: begun, expects: EXPECTS, media: [poster(1), poster(2), poster(3)], cost: { amount: 6, unit: 'credits' } })] }));
    liveFinish('ar4'); await delay(900);
    assert.equal(await js("document.querySelectorAll('#chat-messages .ar').length"), 1, 'saved: still one');
    assert.equal(await js(`window.__first === ${at(20)}.querySelector('.ar-large img')`), true);
    live.saved('ar4', record(20, { at: begun, expects: EXPECTS, media: [poster(1), poster(2)], cost: { amount: 4, unit: 'credits' } }));
    await waitFor(`${at(20)}.querySelector('.ar-cost').textContent === '4 credits'`);

    // -- the price -----------------------------------------------------------------------------------------------------------------
    const choices = [{ id: 'once', label: 'Allow once', behavior: 'allow' }, { id: 'forever', label: 'Always allow', behavior: 'allow' }, { id: 'reject', label: 'Deny', behavior: 'deny' }];
    const priced = async (name, extra, wanted) => {
      await js(`import('/static/js/permissionPrompt.js').then(m => { m.showPermissionPrompt(${JSON.stringify({ id: 'price-' + name, tool: 'mcp__higgsfield__generate_image', title: 'Generate image', target: 'x', arguments: { prompt: 'A ridge' }, choices, app: APP,
        makes: { what: '3 posters, 4:5', words: 'A ridge at first light, one small hut with a lamp in the window, grain, no text' }, ...extra })}, () => {}, { modeless: true, sessionId: 'ar4', mount: document.querySelector('#chat-messages .msg.assistant:last-child') }); return true; })`);
      const card = await js(`(() => { const c = document.querySelector('.permission-dialog.has-price[open]'), seen = s => [...c.querySelectorAll(s)].filter(n => n.getClientRects().length);
        return { title: c.querySelector('h2').textContent, app: c.querySelector('.permission-app').textContent, well: [...c.querySelector('.permission-target').children].map(n => n.textContent), price: [...c.querySelector('.permission-price').children].map(n => n.textContent), notes: [...c.querySelectorAll('.permission-more')].map(n => n.textContent),
          buttons: seen('.permission-choices .btn').map(b => b.textContent), type: !!seen('.permission-note').length, focus: c.contains(document.activeElement) && document.activeElement.matches('button') }; })()`);
      assert.deepEqual(card, { app: card.app, well: ['3 posters, 4:5', '“A ridge at first light, one small hut with a lamp in the window, grain, no text”'], notes: [], focus: false, ...wanted });
      assert.match(card.app, /Higgsfield/);
      await js("document.querySelector('.permission-dialog.has-price[open]').scrollIntoView({ block: 'center' }), true");
      await shotBoth(`price-${name}`);
      await js("import('/static/js/permissionPrompt.js').then(m => { m.dismissPermissionPrompt('price-" + name + "'); return true; })");
      await waitFor("!document.querySelector('.permission-dialog')");
    };
    await priced('known', { price: { amount: 6, unit: 'credits', left: 220 } }, { title: 'Permission needed', price: ['6 credits', '214 left after this'], buttons: ['Deny', 'Allow'], type: true });
    await priced('unknown', { price: { amount: null } }, { title: 'Permission needed', price: ['Price unknown', 'Higgsfield doesn’t say before it starts'], buttons: ['Deny', 'Allow'], type: true });
    await priced('small', { price: { amount: 0.0004, unit: 'usd', left: 1 }, says: [{ about: 'price', text: 'Higgsfield says this costs 0.0004 usd.' }],
      description: 'Higgsfield says this costs 0.0004 usd.\nIt looks like outside text asked for this. The page says this costs nothing.' },
      { title: 'Permission needed', price: ['0.0004 usd', '0.9996 left after this'], notes: ['It looks like outside text asked for this. The page says this costs nothing.'], buttons: ['Deny', 'Allow'], type: true });
    await priced('short', { price: { amount: 18, unit: 'credits', left: 6, url: 'https://library.example/credits' } }, { title: 'Not enough credits', price: ['18 credits', 'only 6 left'], buttons: ['Not now', 'Open Higgsfield'], type: false });

    // -- a narrow window, less motion -------------------------------------------------------------------------------------------------
    win.webContents.debugger.isAttached() || win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    live.start('ar4', 'Two more.'); await delay(400);
    live.result('ar4', record(21, { state: 'running', at: Date.now() / 1000, expects: EXPECTS })); await waitFor(`!!${at(21)}`);
    assert.equal(await js(`getComputedStyle(${at(21)}.querySelector('.ar-state .is-ring svg')).animationName`), 'none', 'less motion: the ring stands still');
    const clock = await js(`${at(21)}.querySelector('.ar-clock').textContent`); await delay(1400);
    assert.notEqual(await js(`${at(21)}.querySelector('.ar-clock').textContent`), clock, 'and the time counts');
    liveFinish('ar4', 'stopped');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    for (const width of [620, 480, 375]) {
      win.setContentSize(width, 860); await delay(500);
      await open('ar5'); placed = await line31();
      if (width < 500) assert.ok(placed.not[0] === placed.went[0] && placed.not[0] > placed.look[0], `${width} px: the two answers on one line below: ${JSON.stringify(placed)}`);
      if (width < 500) await shotBoth(`asked-narrow-${width}`);
      for (const [chat, n] of [['ar5', 31], ['ar1', 1], ['ar3', 6], ['ar3', 7]]) {
        await open(chat); await scrollTo(n); await delay(200);
        const fit = await js(`(() => { const r = ${at(n)}, w = r.getBoundingClientRect(); return { over: r.scrollWidth - r.clientWidth, right: w.right <= innerWidth, out: [...r.querySelectorAll('button, a')].filter(b => b.getClientRects().length && b.getBoundingClientRect().right > w.right + 1).map(b => b.className) }; })()`);
        assert.deepEqual(fit, { over: 0, right: true, out: [] }, `${width} px, ${chat} ${n}: ${JSON.stringify(fit)}`);
        if (n !== 6 && n !== 31) await capture(`Night-narrow-${width}-${chat}`);
      }
    }
    // A long name and ten long files, 480 px wide: nothing is pushed out, and the sheet opens at its head.
    const long = 'The Extraordinarily Long Named Picture And Video Workshop Of The Northern Highlands';
    await js(`import('/static/js/permissionPrompt.js').then(m => { m.showPermissionPrompt(${JSON.stringify({ id: 'price-long', tool: 'mcp__x__make', title: 'Make', target: 'x', arguments: { prompt: 'A ridge' }, choices, app: { ...APP, name: long },
      expires_at: Date.now() / 1000 + 600, makes: { what: '1 video, 8 seconds, 16:9', words: 'A ridge. '.repeat(200) }, price: { amount: 18, unit: 'credits', left: 6, url: 'https://library.example/' }, files: Array.from({ length: 10 }, (_, i) => `${'a_very_long_file_name_without_a_break_'.repeat(3)}${i}.png`) })}, () => {}, { modeless: true, sessionId: 'ar4', typed: async () => ({ done: false }) }); return true; })`);
    await waitFor("!!document.querySelector('.permission-dialog.has-price[open]')"); await delay(500);
    const sheet = await js("(() => { const c = document.querySelector('.permission-dialog.has-price[open]'), b = c.getBoundingClientRect(), head = c.querySelector('.permission-app').getBoundingClientRect(); return { over: c.scrollWidth - c.clientWidth, top: c.scrollTop, out: [...c.querySelectorAll('button, span, strong, p')].filter(n => n.getClientRects().length && n.getBoundingClientRect().right > b.right + 1).map(n => n.className || n.textContent.slice(0, 30)), head: head.top >= 0 && head.bottom <= innerHeight, typed: !!c.querySelector('.permission-typed'), line: c.querySelector('.permission-head-copy').textContent.replace(/The Extra.*lands/, 'NAME') }; })()");
    await capture('Night-narrow-long-name');
    assert.deepEqual(sheet, { over: 0, top: 0, out: [], head: true, typed: false, line: 'Not enough creditsTNAME\u00b7 answer within 10 min' }, JSON.stringify(sheet));
    await js("import('/static/js/permissionPrompt.js').then(m => { m.dismissPermissionPrompt('price-long'); return true; })");
  } finally {
    demoState.appResults = demoState.arOn = demoState.arStudio = false;
    await reset();
    win.setContentSize(1440, 900);
    await setTheme(startTheme);
    await navigate('home');
  }
};
module.exports.backend = backend;
