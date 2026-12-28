// What connected apps' results and pages cost in a long chat (host features chat_app_results and chat_app_pages): 20 results and 6
// pages of a made-up app. `ui-smoke.cjs --app-load-only` checks what must hold on any computer:
//   near     only pages near the view are alive; sounds and videos are asked for when the reader comes to them, not before.
//   still    nothing moves the line being read, up or down the chat; a page's place has its height before it opens again.
//   ends     another chat: no page, no process of theirs, no clock.
//   stopped  a page in an endless loop: Kairos goes on, the page is stopped with a plain line, and its process is gone.
// APP_LOAD_ROUNDS=5 also measures, the switches off and on in turn on the same chats: opening, scrolling, typing, the processor at
// rest, memory before, after 30 openings and at rest. The table and the raw numbers go to APP_LOAD_OUT (default data/ui-perf).
// One round takes a quarter of an hour and a window run may take half an hour: APP_LOAD_ADD=1 goes on with the table that is there.
// APP_LOAD_PART says what is switched: results (nothing against results), pages (results against results with pages), or both, as before.
// APP_LOAD_TURN=1 begins with ON: for rounds that are run one by one, each with an APP_LOAD_OUT of its own.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROUNDS = Number(process.env.APP_LOAD_ROUNDS || 0), REST = Number(process.env.APP_LOAD_REST || 60), IDLE = Number(process.env.APP_LOAD_IDLE || 300), OPENINGS = 30;
const PART = process.env.APP_LOAD_PART || 'both', TURN = Number(process.env.APP_LOAD_TURN || 0);
assert.ok(['results', 'pages', 'both'].includes(PART), `APP_LOAD_PART: ${PART}`);
const OFF = { results: PART === 'pages', pages: false }, ON = { results: true, pages: PART !== 'results' };      // the two sides of the measurement
const NOW = Date.now() / 1000;
const APP = { product: 'fernway', name: 'Fernway', mark: 'F', color: '#0E7A63', account: 'Personal', kind: 'connector' };
const url = key => `/chat-files/load${key.padStart(20, '0')}`;
const file = (key, kind, name, mime, size) => ({ key, id: `file-${key}`, kind, name, mime, size, state: 'ready', url: url(key) });
const record = (n, extra) => ({ v: 1, id: `ar_${String(9000 + n).padStart(32, '0')}`, tool: 'mcp__fernway__make', at: NOW - 60, app: APP, action: 'Made it', state: 'done', progress: null, text: '', media: [], links: [], data: null, data_size: 0, view: null, job: null, cost: { amount: 6, unit: 'credits' }, ...extra });
const PAGES = [3, 7, 11, 16, 21, 25];
const LONG = [];
for (let n = 0; n < 26; n++) {
  const what = PAGES.includes(n) ? { text: 'Lake loop', cost: undefined, view: { state: 'ready', border: null, domains: [], can_call: true } }
    : n % 5 === 0 ? { media: [file(`v${n}`, 'video', `Clip ${n}.webm`, 'video/webm', 60_000)], expects: { ratio: '16:9' } }
    : n % 5 === 1 ? { media: [file(`s${n}`, 'audio', `Wind ${n}.wav`, 'audio/wav', 88_000)] }
    : n % 5 === 2 ? { media: [file(`d${n}`, 'file', `Plan ${n}.pdf`, 'application/pdf', 400_000)] }
    : { media: [1, 2, 3].map(i => file(`p${n}x${i}`, 'image', `Ridge ${n}.${i}.png`, 'image/png', 300_000)), expects: { ratio: '4:5' } };
  LONG.push({ role: 'user', content: `Number ${n + 1}, please, a little warmer than the one before.`, ts: NOW - 9000 + n * 100 },
    { role: 'assistant', content: `Here is number ${n + 1}. ${'The light comes from the left and the path stays in view. '.repeat(3)}`, ts: NOW - 8990 + n * 100, app_results: [record(n, what)] });
}
const SHORT = [{ role: 'user', content: 'A short one.', ts: NOW - 50 }, { role: 'assistant', content: 'That is all of it.', ts: NOW - 40 }];
const SPIN = [{ role: 'user', content: 'A walk?', ts: NOW - 50 }, { role: 'assistant', content: 'Here.', ts: NOW - 40, app_results: [record(90, { cost: undefined, text: 'Lake loop: 14.2 km.', view: { state: 'ready', border: null, domains: [], can_call: true } })] }];
const CHATS = { al1: ['A long one', LONG], al2: ['A short one', SHORT], al3: ['A page that runs on', SPIN] };

function backend({ state, pageOf }) {
  // The files stand here and not in demoState: ui-smoke writes that one out as text at every call into the page, 50 ms with a picture in it.
  const live = { asked: [], files: {} };
  live.serve = (at, req, res) => {
    if (!state.appLoad) return false;
    const p = at.pathname, json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
    if (p === '/api/app-results/features') return json({ chat_app_results: !!state.alOn?.results, chat_app_pages: !!state.alOn?.pages });
    const chat = /^\/api\/sessions\/(al\d)(\/family)?$/.exec(p);
    if (chat && req.method === 'GET') return chat[2] ? json({ parent: null, self: null, workspace: { show: false, why: [], made: 0 } })
      : json({ id: chat[1], title: CHATS[chat[1]][0], model_endpoint_id: 'm1', created_at: NOW - 9000, updated_at: NOW, permission_mode: 'base', messages: CHATS[chat[1]][1] });
    const asked = p === '/api/chat/artifacts/content' && /^\/chat-files\/load0*([a-z]\w+)$/.exec(at.searchParams.get('url') || '');
    if (asked) {
      live.asked.push(asked[1]);
      const [mime, bytes] = { v: ['video/webm', live.files.clip], s: ['audio/wav', live.files.sound], p: ['image/png', live.files.picture] }[asked[1][0]] || ['application/pdf', Buffer.from('%PDF-1.4')];
      res.setHeader('Content-Type', mime); res.setHeader('Content-Length', bytes.length); res.end(bytes); return true;
    }
    const page = /^\/api\/app-results\/(al\d)\/(ar_\d+)\/(view|frame|still)$/.exec(p);
    if (!page) return false;
    if (page[3] === 'view') return json({ protocol: '2026-01-26', sandbox: 'allow-scripts allow-forms', frame: `/api/app-results/${page[1]}/${page[2]}/frame`, app: 'fernway', tool: { name: 'walk' }, arguments: {}, state: 'done', can_call: true, unanswered: [], result: { content: [], structuredContent: { route: 'Lake loop' } } });
    if (page[3] === 'frame') { pageOf(res); return true; }
    return json({});
  };
  return live;
}
const wav = seconds => { const n = 22050 * seconds, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i / 20) * Math.sin(i / 4000)), 44 + i * 2); return b; };

const PROBE = `(() => { if (window.__load) return true; const p = window.__load = { gaps: [], long: [], on: false, last: 0 };
  new PerformanceObserver(l => { if (p.on) for (const e of l.getEntries()) p.long.push(Math.round(e.duration)); }).observe({ type: 'longtask' });
  const tick = t => { if (p.on) { if (p.last) p.gaps.push(t - p.last); p.last = t; } requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  p.start = () => { p.gaps = []; p.long = []; p.last = 0; p.on = true; };
  p.stop = () => { p.on = false; const g = p.gaps.slice().sort((a, b) => a - b); return { slowest: Math.round(g.at(-1) || 0), p95: Math.round((g[Math.floor(g.length * .95)] || 0) * 10) / 10, late: g.filter(x => x > 25).length, long: p.long.length, longest: Math.max(0, ...p.long) }; };
  return true; })()`;

module.exports = async ({ js, win, app, waitFor, delay, navigate, demoState, root, live }) => {
  const q = JSON.stringify, reset = () => js("import('/static/js/chatAppResult.js').then(m => { m.forgetAppResultFeatures(); return true; })");
  const pages = require(path.join(root, 'electron', 'app-pages.js'));
  const kairos = { all: () => require('electron').webContents.getAllWebContents(), metrics: () => app.getAppMetrics() };
  const shell = {}, own = { sender: win.webContents, senderFrame: win.webContents.mainFrame };      // the desktop app's two answers, asked as its window would
  pages.install({ ipcMain: { handle: (name, fn) => { shell[name] = fn; } }, windowOf: () => win, ...kairos });
  const frames = () => js("document.querySelectorAll('.as-app iframe').length");
  const alive = () => js("import('/static/js/chatAppAwake.js').then(m => m.aliveCount())");
  const show = async on => { demoState.alOn = on; await reset(); };
  const opened = id => waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length >= 2`);
  const open = async id => { await navigate('chat', { sessionId: id }); await opened(id); };
  const scroller = "(() => { let n = document.querySelector('#chat-messages'); while (n && !(n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement; return n || document.scrollingElement; })()";
  const table = { part: PART, computer: { processors: os.cpus().length, model: os.cpus()[0].model, memory: Math.round(os.totalmem() / 1073741824) }, rounds: [] };

  demoState.appLoad = true;
  live.files.sound = wav(2);
  live.files.clip = Buffer.from(await js("fetch('/api/chat/artifacts/content?session_id=s1&url=' + encodeURIComponent('/chat-files/dddddddddddddddddddddddd')).then(r => r.arrayBuffer()).then(b => Array.from(new Uint8Array(b)))"));
  { // A picture as large as an app gives, with enough in it to weigh something.
    const { nativeImage } = require('electron'), w = 1024, h = 1280, bits = Buffer.alloc(w * h * 4);
    for (let i = 0, k = 0; i < bits.length; i += 4, k++) { const y = Math.floor(k / w), x = k % w; bits[i] = (y / 6 + (x * y) % 13) & 255; bits[i + 1] = (x / 5) & 255; bits[i + 2] = (90 + (x + y) / 14) & 255; bits[i + 3] = 255; }
    live.files.picture = nativeImage.createFromBitmap(bits, { width: w, height: h }).toPNG();
  }
  try {
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:app-heights')");
    await js(PROBE);

    // -- near the view only ---------------------------------------------------------------------------------------------------
    await show({ results: true, pages: true }); await open('al2'); live.asked.length = 0; await open('al1'); await delay(1500);
    await waitFor("document.querySelectorAll('#chat-messages .app-results:not([hidden])').length === 26");
    // Nothing of a page stands outside the conversation. The line that is only read out did: while a tab brings the chat in, the page
    // got a scroll bar for a moment, was 12 px narrower, and its background was drawn again, 50 to 85 ms at a time.
    assert.deepEqual(await js("(() => { const v = document.getElementById('view-content'), was = v.style.transform; v.style.transform = 'translateX(0)'; const r = [v.scrollHeight - v.clientHeight, v.offsetWidth - v.clientWidth]; v.style.transform = was; return r; })()"), [0, 0], 'the page is as tall as the window');
    // The heads of pages far away are drawn after the chat has opened; no frame is painted with an empty one in view.
    await open('al2'); await js(`(() => { window.__heads = []; const post = new MessageChannel(), left = performance.now() + 1500;
      post.port1.onmessage = () => { const all = [...document.querySelectorAll('#chat-messages .as-head')], bare = all.filter(n => !n.childElementCount);
        if (all.length) window.__heads.push([bare.length, bare.filter(n => { const r = n.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).length]);
        if (performance.now() < left) requestAnimationFrame(() => post.port2.postMessage(0)); };
      requestAnimationFrame(() => post.port2.postMessage(0)); return true; })()`);
    await open('al1'); await delay(1700);
    const heads = await js('window.__heads');
    assert.ok(heads[0][0] >= 4, `the far ones wait: ${JSON.stringify(heads.slice(0, 4))}`);
    assert.deepEqual([heads.filter(row => row[1]).length, heads.at(-1)[0]], [0, 0], `never bare in view, and none in the end: ${JSON.stringify(heads.slice(0, 12))}`);
    const media = key => live.asked.filter(one => one[0] === key);
    assert.ok(media('v').length <= 2 && media('s').length <= 4, `at the end of the chat only what is near is asked for: ${[...new Set(live.asked)]}`);
    let most = 0, moved = 0, reads = [];
    // Turned with the wheel, as a person does. An older message without results has no height until it comes near the view
    // (../static/css/chat.css); now and then the browser does not keep the place across some of those, with these switches off as well.
    // Such a step is told apart by its size, to the pixel, and printed (`known`); anything else that moves the line fails.
    const known = [], HEIGHTS = "[...document.querySelectorAll('#chat-messages .msg')].map(m => m.getBoundingClientRect().height)";
    const debug = win.webContents.debugger, attached = debug.isAttached(); if (!attached) debug.attach('1.3');
    const LINE = `(() => { const s = ${scroller}, n = [...document.querySelectorAll('#chat-messages .msg-body')].reduce((a, b) => Math.abs(b.getBoundingClientRect().top - 450) < Math.abs(a.getBoundingClientRect().top - 450) ? b : a); window.__line = n; window.__top = s.scrollTop; return n.getBoundingClientRect().top; })()`;
    const step = async by => {
      // How far the line in the middle of the view goes for one turn of the wheel, once all has settled: no more and no less than the turn.
      const line = await js(LINE), room = await js(`(() => { const s = ${scroller}; return ${by} < 0 ? -s.scrollTop : s.scrollHeight - s.clientHeight - s.scrollTop; })()`);
      const before = await js(HEIGHTS);
      await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 450, deltaX: 0, deltaY: by });
      await delay(250); most = Math.max(most, await frames());
      const now = await js('window.__line.getBoundingClientRect().top'), off = Math.round(line - by - now);
      if (Math.abs(room) <= Math.abs(by)) return;
      const after = await js(HEIGHTS), at = await js("[...document.querySelectorAll('#chat-messages .msg')].indexOf(window.__line.closest('.msg'))");
      assert.ok(LONG.every((message, n) => !message.app_results || after[n] > 0), `a message with results keeps its height: ${after.map(Math.round)}`);
      const came = before.slice(0, at).reduce((sum, h, n) => sum + (h && after[n] ? 0 : after[n] - h), 0);
      if (Math.abs(off) > 2 && Math.abs(off + came) <= 2) { known.push(off); return; }
      moved = Math.max(moved, Math.abs(off)); reads.push(off);
    };
    const top = () => js(`${scroller}.scrollTop < 4`), end = () => js(`(() => { const s = ${scroller}; return s.scrollTop + s.clientHeight > s.scrollHeight - 4; })()`);
    for (let i = 0; i < 300 && !await top(); i++) await step(-120);
    const up = { most, moved, reads }; reads = []; moved = 0;
    await delay(4500); assert.ok(await frames() <= 2, `at the top only the pages near it: ${await frames()}`);
    for (let i = 0; i < 120 && !await end(); i++) await step(450);
    if (!attached) debug.detach();
    console.log(`  pages alive at most: ${most}; the line being read moved at most ${Math.round(up.moved)} px going up, ${Math.round(moved)} px going down; the browser lost the place at an old message ${known.length} times (${known.join(', ') || 'none'})`);
    assert.ok(known.length <= 3, `the browser lost the place too often: ${known}`);
    assert.ok(most >= 1 && most <= 2, `alive at once: ${most}`);
    assert.ok(up.moved <= 2 && moved <= 2, `the line being read moved: up ${up.reads}, down ${reads}`);
    assert.equal(await js("[...document.querySelectorAll('.as-app')].every(n => n.getBoundingClientRect().height > 300)"), true, 'each page\'s place keeps its height');

    // -- another chat: all of it ends ------------------------------------------------------------------------------------------------
    await js("document.querySelector('.as-app iframe') || [...document.querySelectorAll('.as-place')].at(-1).scrollIntoView({ block: 'center' }), true"); await waitFor("!!document.querySelector('.as-app iframe')");
    await open('al2'); await delay(1200);
    assert.deepEqual([await frames(), await alive(), pages.read(win.webContents, kairos)], [0, 0, null], 'no page, no clock, no process');

    // -- a page that runs without end ---------------------------------------------------------------------------------------------------
    await open('al3'); await waitFor("!!document.querySelector('.as-app iframe') && !document.querySelector('.as-app.is-loading')");
    const cost = pages.read(win.webContents, kairos), pid = cost.pids[0]; shell['app:pages'](own);
    assert.ok(cost.memory > 0 && !cost.shared, JSON.stringify(cost));
    win.webContents.mainFrame.framesInSubtree.find(frame => pages.PAGE.test(frame.url)).executeJavaScript('setTimeout(() => { for (;;); }, 0); 1', true).catch(() => {});
    const from = Date.now(); await delay(300);
    for (let i = 0; i < 10; i++) { const at = Date.now(); await js('new Promise(done => requestAnimationFrame(() => done(1)))'); assert.ok(Date.now() - at < 1000, 'Kairos goes on'); }
    await waitFor("!!document.querySelector('.ar-head.is-card')", 40000);
    console.log(`  an endless page was stopped after ${Math.round((Date.now() - from) / 1000)} s`);
    assert.deepEqual(await js("[document.querySelector('.ar-state').textContent, document.querySelector('.ar-text').textContent, [...document.querySelectorAll('.ar-head .ar-btn')].map(b => b.textContent), document.querySelectorAll('iframe').length]"),
      ['Screen stopped', 'It stopped answering, so Kairos closed it.', ['Try again'], 0]);
    // Chromium lets such a process run on although no page is left in it: the desktop app ends it.
    assert.ok(app.getAppMetrics().some(row => row.pid === pid), 'the process runs on by itself: is electron/app-pages.js still needed?');
    shell['app:pages-ended'](own); await delay(3000);
    assert.equal(app.getAppMetrics().some(row => row.pid === pid), false, 'the process of the endless page is gone');
    await js("[...document.querySelectorAll('.ar-head .ar-btn')].at(-1).click(), true"); await waitFor("!!document.querySelector('.as-app iframe') && !document.querySelector('.as-app.is-loading')");

    // -- off against on ------------------------------------------------------------------------------------------------------------------------
    const cpu = () => app.getAppMetrics().reduce((sum, row) => sum + (row.cpu.cumulativeCPUUsage || 0), 0);
    // Private memory of the whole tree, by process, and what the page itself holds, once the browser has cleaned up. The main process
    // cleans up too: this window is drawn off screen, so every frame of a page that moves passes through its script as a picture of
    // 5 MB, and those can lie there until it does. `main`: that process as it was before, so that nothing is hidden (`swept`: whether it could).
    const sweep = async () => { try { require('node:v8').setFlagsFromString('--expose-gc'); const gc = require('node:vm').runInNewContext('gc'); gc(); await delay(500); gc(); return true; } catch { return false; } };
    const main = () => { const has = process.memoryUsage(), mb = n => Math.round(n / 1048576); return { private: Math.round(app.getAppMetrics().filter(row => row.type === 'Browser').reduce((sum, row) => sum + (row.memory.privateBytes || row.memory.workingSetSize), 0) / 1024), heap: mb(has.heapUsed), external: mb(has.external), buffers: mb(has.arrayBuffers) }; };
    const memory = async () => {
      const before = main(), swept = await sweep();
      const mine = !debug.isAttached(); if (mine) debug.attach('1.3');
      await debug.sendCommand('Performance.enable'); await debug.sendCommand('HeapProfiler.collectGarbage'); await delay(800);
      const held = Object.fromEntries((await debug.sendCommand('Performance.getMetrics')).metrics.map(m => [m.name, m.value])); if (mine) debug.detach();
      const kinds = {}; for (const row of app.getAppMetrics()) kinds[row.type] = Math.round((kinds[row.type] || 0) + (row.memory.privateBytes || row.memory.workingSetSize) / 1024);
      return { main: before, swept, all: Object.values(kinds).reduce((a, b) => a + b, 0), ...kinds, heap: Math.round(held.JSHeapUsedSize / 1048576), nodes: held.Nodes, listeners: held.JSEventListeners, documents: held.Documents };
    };
    const one = async on => {
      const got = { on };
      await show(on ? ON : OFF); await navigate('home'); await delay(1500); got.memoryStart = await memory();
      const times = [];
      for (let i = 0; i < 5; i++) {
        await open('al2'); await delay(500); await js('window.__load.start(), true');
        const at = await js('performance.now()'); await open('al1'); await waitFor(on || OFF.results ? "!!document.querySelector('#chat-messages .app-results:not([hidden]) .ar-app')" : 'true');
        times.push(await js(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(Math.round(performance.now() - ${at})))))`));
        await delay(700); got.opening = [...(got.opening || []), await js('window.__load.stop()')];
      }
      got.open = times;
      await js('window.__load.start(), true');
      await js(`new Promise(done => { const s = ${scroller}; let last = -1; const go = () => { s.scrollTop -= 40; if (s.scrollTop === last) return done(1); last = s.scrollTop; requestAnimationFrame(go); }; go(); })`); got.scroll = await js('window.__load.stop()');
      await js(`${scroller}.scrollTop = 1e9, true`); await delay(1000);
      got.typing = await js("(async () => { const box = document.querySelector('#chat-input'), out = []; box.focus(); for (let i = 0; i < 40; i++) { const at = performance.now(); document.execCommand('insertText', false, 'a'); await new Promise(d => requestAnimationFrame(() => setTimeout(d, 0))); out.push(performance.now() - at); } box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); return out.map(x => Math.round(x * 10) / 10); })()");
      await delay(6000); let before = cpu(); await delay(REST * 1000); got.restSeconds = Math.round((cpu() - before) * 100) / 100;
      for (let i = 0; i < OPENINGS; i++) { await open('al1'); await delay(350); await open('al2'); await delay(150); }
      await navigate('home'); await delay(3000); got.memoryAfter = await memory();
      got.mainAtRest = [main()]; for (let left = IDLE; left > 0; left -= 30) { await delay(Math.min(30, left) * 1000); got.mainAtRest.push(main()); }
      got.memoryRest = await memory();
      return got;
    };
    const out = process.env.APP_LOAD_OUT || path.join(root, 'data', 'ui-perf'), raw = path.join(out, 'app-load.json');
    if (ROUNDS && process.env.APP_LOAD_ADD && fs.existsSync(raw)) table.rounds = JSON.parse(fs.readFileSync(raw, 'utf8')).rounds;
    const done = Math.floor(table.rounds.length / 2);
    for (let round = done; round < done + ROUNDS; round++) for (const on of (round + TURN) % 2 ? [true, false] : [false, true]) { const got = await one(on); table.rounds.push(got); console.log(`  round ${round + 1} ${on ? 'on ' : 'off'} ${JSON.stringify(got)}`); }
    if (ROUNDS) {
      fs.mkdirSync(out, { recursive: true });
      const middle = list => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }, of = (on, pick) => table.rounds.filter(row => row.on === on).flatMap(pick);
      const rows = [['Opening the chat, ms', row => row.open], ['Longest task while opening, ms', row => row.opening.map(x => x.longest)], ['Slowest frame, scrolling all of it, ms', row => row.scroll.slowest], ['Frames over 25 ms, scrolling', row => row.scroll.late], ['Longest task, scrolling, ms', row => row.scroll.longest],
        ['A letter to the frame, ms', row => row.typing], [`Processor at rest, s in ${REST} s`, row => row.restSeconds], ['Memory at the start, MB', row => row.memoryStart.all], [`Memory after ${OPENINGS} openings, MB`, row => row.memoryAfter.all], [`Memory ${IDLE} s later, MB`, row => row.memoryRest.all],
        ['That against the round\'s start, %', row => Math.round((row.memoryRest.all / row.memoryStart.all - 1) * 1000) / 10], ['The page\'s own heap, start, MB', row => row.memoryStart.heap], ['The page\'s own heap, end, MB', row => row.memoryRest.heap], ['Nodes, end', row => row.memoryRest.nodes]];
      const text = ['| What | OFF middle | OFF slowest | ON middle | ON slowest |', '| --- | --- | --- | --- | --- |', ...rows.map(([name, pick]) => `| ${name} | ${[false, true].map(on => { const all = of(on, pick); return `${middle(all)} | ${Math.max(...all)}`; }).join(' | ')} |`)].join('\n');
      fs.writeFileSync(raw, JSON.stringify(table, null, 1)); fs.writeFileSync(path.join(out, 'app-load.md'), text + '\n'); console.log(text);
    }
  } finally {
    demoState.appLoad = false; demoState.alOn = null;
    await reset(); await navigate('home');
  }
};
module.exports.backend = backend;
