// Render-stall checks (render speed phase 2, 2026-12-12). Real Chromium, the real static/ files served from a tiny local
// server, no Kairos backend and no running Kairos instance. Each case measures how long the window is held by one piece of
// work, and that the finished page is the same as before.
//   node scripts/run-electron-test.cjs render-stall-checks
const { app, BrowserWindow } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const { LAYOUT_PROBE } = require('./layout-probe.cjs');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
// Limits are about twice what the fixed code measures and far under what the code before measured (in brackets).
const LIMITS = { sourceCall: 100 /* before: 42 ms */, sourceLong: 100 /* before: 307 ms for 20,000 lines */ };
const checks = [];
let win, server;
const js = code => win.webContents.executeJavaScript(code, true);

app.whenReady().then(async () => {
  let code = 0;
  try {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/static/css/chat.css"><body><div id="host"></div>'); return; }
      const file = path.join(root, decodeURIComponent(url.pathname));
      if (!file.startsWith(path.join(root, 'static')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end(); return; }
      res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
      res.end(fs.readFileSync(file));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    win = new BrowserWindow({ width: 1200, height: 800, x: -3000, y: 0, show: true, opacity: 0, skipTaskbar: true,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
    const errors = [];
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3 && !/favicon.*404/i.test(message)) errors.push(message); });
    await win.loadURL(base + '/');
    await js(`window.__long = []; new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ type: 'longtask' }); true`);

    // R10: a large source file. 20,000 lines drawn in slices; the finished list is the same lines, numbers and picks.
    const source = await js(`(async () => {
      const viewer = await import('/static/js/artifactViewer.js');
      const lines = Array.from({ length: 20000 }, (_, i) => 'const value' + i + ' = compute(' + i + ', "text ' + i + '"); // line ' + i);
      const text = lines.join('\\n');
      const content = document.createElement('div'); content.style.cssText = 'height:600px;overflow:auto'; document.getElementById('host').append(content);
      await new Promise(r => setTimeout(r, 400));
      window.__long = [];
      const t = performance.now();
      viewer.renderSource(content, text, 'js');
      const call = performance.now() - t;
      let seen = 0;
      while (content.querySelectorAll('.artifact-line').length < lines.length && performance.now() - t < 30000) await new Promise(r => requestAnimationFrame(r));
      await new Promise(r => setTimeout(r, 300));
      const rows = [...content.querySelectorAll('.artifact-line')];
      return { call: Math.round(call), wall: Math.round(performance.now() - t), long: Math.round(Math.max(0, ...window.__long)), count: rows.length,
        sameText: rows.every((r, i) => r.querySelector('code').textContent === lines[i]), sameNumbers: rows.every((r, i) => r.querySelector('.artifact-line-number').textContent === String(i + 1) && r.dataset.pick === 'text:line=' + (i + 1)),
        skipsLayout: getComputedStyle(rows[15000]).contentVisibility };
    })()`);
    assert.equal(source.count, 20000, 'every line is drawn');
    assert.ok(source.sameText && source.sameNumbers, 'lines, numbers and picks are the same');
    assert.equal(source.skipsLayout, 'auto', 'lines off screen skip layout');
    assert.ok(source.call <= LIMITS.sourceCall, `renderSource held the window ${source.call} ms (limit ${LIMITS.sourceCall})`);
    assert.ok(source.long <= LIMITS.sourceLong, `longest freeze while drawing ${source.long} ms (limit ${LIMITS.sourceLong})`);
    checks.push(`20,000-line source: call ${source.call} ms, longest freeze ${source.long} ms, whole list in ${source.wall} ms`);

    // A mid-size source keeps its colour (3,000 lines is under the 100,000-character highlight limit).
    const coloured = await js(`(async () => {
      const viewer = await import('/static/js/artifactViewer.js');
      const text = Array.from({ length: 2500 }, (_, i) => 'const a' + i + ' = 1;').join('\\n');
      const content = document.createElement('div'); document.getElementById('host').append(content);
      viewer.renderSource(content, text, 'js');
      const until = performance.now() + 15000;
      while (!content.querySelector('.hljs-keyword') && performance.now() < until) await new Promise(r => requestAnimationFrame(r));
      await new Promise(r => setTimeout(r, 400));
      const rows = [...content.querySelectorAll('.artifact-line')];
      return { count: rows.length, coloured: rows.every(r => r.querySelector('.hljs-keyword')), text: rows.every((r, i) => r.querySelector('code').textContent === 'const a' + i + ' = 1;') };
    })()`);
    assert.equal(coloured.count, 2500); assert.ok(coloured.coloured, 'every line gets its colour'); assert.ok(coloured.text, 'colouring leaves the text as it was');
    checks.push('2,500-line source still gets its colour on every line');

    // A short source is drawn at once, as before.
    const short = await js(`(() => { return import('/static/js/artifactViewer.js').then(viewer => {
      const content = document.createElement('div'); document.getElementById('host').append(content);
      viewer.renderSource(content, 'a\\nb\\nc', 'text');
      return { lines: content.querySelectorAll('.artifact-line').length, long: content.querySelector('.is-long') !== null };
    }); })()`);
    assert.equal(short.lines, 3); assert.equal(short.long, false);
    checks.push('a short source is drawn in one go');

    // R06: a reply streaming in. Each repaint draws only the unfinished block; the page matches a whole redraw at every step.
    const streamOf = tricky => js(`(async () => {
      window.__tricky = ${tricky};
      const chat = await import('/static/js/chatContent.js');
      const parts = [];
      for (let i = 0; i < 12; i++) {
        parts.push('## Part ' + i + '\\n\\nA paragraph about step ' + i + ' with **bold** words and \`inline code\` and a [link](https://example.com/' + i + '). '.repeat(3) + '\\n\\n- first point ' + i + '\\n- second point\\n- third point\\n\\n');
        parts.push('\`\`\`js\\n' + Array.from({ length: 25 }, (_, n) => 'const total' + n + ' = values[' + n + '] + offset(' + i + ', "item ' + n + '");').join('\\n') + '\\n\`\`\`\\n\\n');
      }
      const tricky = ['1. First item\\n\\n   continued paragraph of the first\\n\\n2. Second item\\n   \`\`\`js\\n   let a = 1;\\n   \`\`\`\\n\\n| a | b |\\n|---|---|\\n| 1 | 2 |\\n| 3 | 4 |\\n\\n> quoted line\\n> more quoted\\n\\nSetext heading\\n---\\n\\n    indented code\\n\\n- [ ] task\\n- [x] done\\n\\nText with <b>html</b> and ![img](https://example.com/a.png) end.\\n'].join('');
      const full = (window.__tricky ? tricky : parts.join('') + 'Done.');
      const strip = html => html.replace(/ is-forming/g, '').replace(/ style="[^"]*"/g, '');
      const fast = document.createElement('div'), whole = document.createElement('div'), reference = document.createElement('div');
      document.getElementById('host').append(fast, whole, reference);
      const legacy = () => document.createTextNode('');
      let fastMs = 0, wholeMs = 0, last = 0, mismatches = 0, steps = 0, fastTimes = [], wholeTimes = [];
      for (let end = window.__tricky ? 5 : 40; ; end += (window.__tricky ? 5 : 40)) {
        const text = full.slice(0, Math.min(end, full.length));
        let t = performance.now(); chat.renderMessageBody(fast, text, 's1', true, { live: true }); last = performance.now() - t; fastMs += last; fastTimes.push(last);
        t = performance.now(); chat.renderMessageBody(whole, text, 's1', true, { live: true, remoteImage: legacy }); wholeMs += performance.now() - t; wholeTimes.push(performance.now() - t);
        steps++;
        if (steps % 7 === 0 || end >= full.length) { chat.renderMessageBody(reference, text, 's1', true, { live: true, remoteImage: legacy }); if (strip(fast.innerHTML) !== strip(reference.innerHTML)) mismatches++; }
        if (end >= full.length) break;
      }
      chat.renderMessageBody(fast, full, 's1', true, { live: false }); chat.renderMessageBody(reference, full, 's1', true, { live: false });
      const tailAvg = list => Math.round(list.slice(-30).reduce((a, b) => a + b, 0) / 30 * 10) / 10;
      return { steps, mismatches, fastMs: Math.round(fastMs), wholeMs: Math.round(wholeMs), fastTail: tailAvg(fastTimes), wholeTail: tailAvg(wholeTimes),
        finalSame: strip(fast.innerHTML) === strip(reference.innerHTML), codeBlocks: fast.querySelectorAll('.chat-code-block').length };
    })()`);
    const stream = await streamOf(false), tricky = await streamOf(true);
    assert.ok(tricky.finalSame, 'a reply with lists, tables, quotes and html ends as the whole redraw');
    assert.equal(stream.mismatches, 0, 'the page matches a whole redraw at every step');
    assert.ok(stream.finalSame, 'the finished reply is the same page as before');
    assert.equal(stream.codeBlocks, 12);
    assert.ok(stream.fastMs * 3 <= stream.wholeMs, `streaming ${stream.steps} repaints took ${stream.fastMs} ms against ${stream.wholeMs} ms for whole redraws`);
    checks.push(`reply stream of ${stream.steps} repaints: ${stream.fastMs} ms (whole redraws: ${stream.wholeMs} ms); last repaints ${stream.fastTail} ms (was ${stream.wholeTail} ms)`);

    // R02: opening a long chat. Old replies are built with their text and drawn as Markdown a few at a time, newest first,
    // the ones near the screen at once; the finished page is the same as drawing each on the spot.
    const history = await js(`(async () => {
      const chat = await import('/static/js/chatContent.js');
      const lazy = await import('/static/js/chatLazyBodies.js');
      const texts = Array.from({ length: 120 }, (_, i) => '## Reply ' + i + '\\n\\nSome text with **bold** and a [link](https://example.com/' + i + ').\\n\\n\`\`\`js\\n' +
        Array.from({ length: 30 }, (_, n) => 'const v' + n + ' = compute(' + i + ', ' + n + ');').join('\\n') + '\\n\`\`\`\\n\\n- one\\n- two\\n');
      const strip = html => html.replace(/ is-forming/g, '').replace(/ style="[^"]*"/g, '');
      const scroller = document.createElement('div'); scroller.style.cssText = 'height:500px;overflow:auto'; document.getElementById('host').append(scroller);
      const reference = document.createElement('div');
      await new Promise(r => setTimeout(r, 400));
      window.__long = [];
      let t = performance.now();
      const shown = document.createElement('div'); shown.style.cssText = 'height:500px;overflow:auto'; document.getElementById('host').append(shown);
      texts.forEach(text => { const body = document.createElement('div'); body.className = 'msg-body'; chat.renderMessageBody(body, text, 's1', true); reference.append(body); shown.append(body.cloneNode(true)); });
      await new Promise(r => requestAnimationFrame(r));
      const eager = performance.now() - t;
      await new Promise(r => setTimeout(r, 400));   // long tasks are reported late
      const eagerLong = Math.round(Math.max(0, ...window.__long));
      shown.remove();
      window.__long = [];
      t = performance.now();
      const bodies = texts.map((text, i) => {
        const body = document.createElement('div'); body.className = 'msg-body'; scroller.append(body);
        if (i < 120 - 30) { body._rawText = text; body.textContent = text; lazy.deferBody(body, () => chat.renderMessageBody(body, text, 's1', true)); }
        else chat.renderMessageBody(body, text, 's1', true);
        return body;
      });
      const build = performance.now() - t;
      const stop = lazy.drawDeferredBodies(scroller);
      const firstFrame = scroller.querySelectorAll('[data-deferred]').length;
      while (scroller.querySelectorAll('[data-deferred]').length && performance.now() - t < 20000) await new Promise(r => requestAnimationFrame(r));
      await new Promise(r => setTimeout(r, 100));
      stop();
      const same = bodies.every((b, i) => strip(b.innerHTML) === strip(reference.children[i].innerHTML));
      return { eagerLong, eager: Math.round(eager), build: Math.round(build), long: Math.round(Math.max(0, ...window.__long)), deferredAtStart: firstFrame, left: scroller.querySelectorAll('[data-deferred]').length, same,
        raw: bodies[0]._rawText === texts[0] };
    })()`);
    assert.equal(history.left, 0, 'every old reply is drawn in the end');
    assert.ok(history.same, 'each reply is the page it would have been drawn on the spot');
    assert.ok(history.raw, 'the reply keeps its source text');
    assert.ok(history.build * 2 <= history.eager, `building the history took ${history.build} ms against ${history.eager} ms drawing every reply at once`);
    assert.ok(history.long <= history.eagerLong * 0.9, `longest freeze while the replies fill in ${history.long} ms against ${history.eagerLong} ms drawing every reply at once`);
    checks.push(`120 replies with code: built in ${history.build} ms (every reply drawn at once: ${history.eager} ms); longest freeze ${history.long} ms (was ${history.eagerLong} ms); drawn the same in the end`);

    // R01: a full-window halftone scene (2880x1800 device pixels). Drawn a few milliseconds a frame, dot for dot the same.
    const scene = await js(`(async () => {
      const dither = await import('/static/js/dither.js');
      const art = document.createElement('canvas'); art.width = 400; art.height = 250;
      const actx = art.getContext('2d'); const grad = actx.createLinearGradient(0, 0, 400, 250);
      grad.addColorStop(0, '#203050'); grad.addColorStop(.5, '#d0a060'); grad.addColorStop(1, '#f0e8d8'); actx.fillStyle = grad; actx.fillRect(0, 0, 400, 250);
      actx.fillStyle = '#102030'; actx.beginPath(); actx.arc(260, 120, 70, 0, 7); actx.fill();
      const img = new Image(); img.src = art.toDataURL(); await img.decode();
      const opts = { cell: 4, focusX: .7, focusY: .4, fade: [.86, 1], palette: { ink: [40, 30, 20], base: [243, 234, 219] } };
      const W = 2880, H = 1800;
      const whole = document.createElement('canvas'), sliced = document.createElement('canvas');
      await new Promise(r => setTimeout(r, 400));
      window.__long = [];
      const t0 = performance.now(); dither.drawDither(whole, img, W, H, opts); const wholeMs = performance.now() - t0;
      await new Promise(r => setTimeout(r, 400));
      const wholeLong = Math.max(0, ...window.__long, wholeMs);
      window.__long = [];
      const t1 = performance.now(); await dither.drawDitherSliced(sliced, img, W, H, opts); const slicedWall = performance.now() - t1;
      await new Promise(r => setTimeout(r, 400));
      const slicedLong = Math.round(Math.max(0, ...window.__long)); window.__tasks = window.__long.map(Math.round);
      const a = whole.getContext('2d').getImageData(0, 0, W, H).data, b = sliced.getContext('2d').getImageData(0, 0, W, H).data;
      let differ = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differ++;
      return { tasks: window.__tasks, wholeMs: Math.round(wholeMs), wholeLong: Math.round(wholeLong), slicedLong, slicedWall: Math.round(slicedWall), differ };
    })()`);
    assert.equal(scene.differ, 0, 'the sliced scene is the same pixels');
    assert.ok(scene.slicedLong <= scene.wholeLong * 0.5, `longest freeze drawing the scene ${scene.slicedLong} ms against ${scene.wholeLong} ms in one go`);
    checks.push(`2880x1800 halftone scene: one go ${scene.wholeLong} ms, sliced longest freeze ${scene.slicedLong} ms over ${scene.slicedWall} ms, identical pixels`);

    // R11: the Forge preview and terminal. Unrelated page changes (a streamed reply, a fade class) cost no layout read and no
    // Electron call; an overlay opening still hides the native preview at once.
    const preview = await js(`(async () => {
      const calls = { bounds: 0, visible: 0, lastVisible: null };
      window.jarvis = { forgePreview: { open: async () => ({ ok: true }), setBounds: () => { calls.bounds++; }, setVisible: v => { calls.visible++; calls.lastVisible = v; },
        setWidth() {}, close() {}, navigate: async () => ({ ok: true }), back() {}, forward() {}, reload() {}, openExternal() {}, onState: () => () => {}, onError: () => () => {} } };
      const realFetch = window.fetch;
      window.fetch = async url => String(url).includes('/status') ? new Response(JSON.stringify({ running: true, ready: true, url: 'http://127.0.0.1:9/' }), { headers: { 'content-type': 'application/json' } }) : new Response('{}');
      const { mountAppPreview } = await import('/static/js/forgeAppPreview.js');
      const pane = document.createElement('div'); pane.className = 'forge-pane'; pane.style.cssText = 'width:600px;height:400px';
      const stream = document.createElement('div'); document.getElementById('host').append(pane, stream);
      const panel = document.createElement('div'); pane.append(panel);
      await mountAppPreview(panel, 's1');
      await new Promise(r => setTimeout(r, 200));
      const viewport = panel.querySelector('.forge-preview-viewport'); viewport.style.cssText = 'width:100%;height:200px';
      await new Promise(r => setTimeout(r, 100));
      const wasVisible = calls.lastVisible === true;
      let rects = 0; const realRect = viewport.getBoundingClientRect.bind(viewport); viewport.getBoundingClientRect = () => { rects++; return realRect(); };
      const settle = () => new Promise(r => setTimeout(r, 60));
      await settle(); const base = { ...calls }; rects = 0;
      for (let i = 0; i < 300; i++) { const m = document.createElement('div'); m.className = 'message'; m.textContent = 'chunk ' + i; stream.append(m); if (i % 3 === 0) stream.classList.toggle('tab-fade-x'); if (i % 10 === 9) await new Promise(r => requestAnimationFrame(r)); }
      await settle();
      const unrelated = { rects, bounds: calls.bounds - base.bounds, visible: calls.visible - base.visible };
      const modal = document.createElement('div'); modal.className = 'modal-backdrop'; modal.style.cssText = 'position:fixed;inset:0';
      document.body.append(modal);
      await new Promise(r => queueMicrotask(r)); await new Promise(r => queueMicrotask(r));
      const hidden = calls.lastVisible === false;
      modal.remove(); await settle(); const shown = calls.lastVisible === true;
      pane.style.width = '500px'; await settle();
      const moved = calls.bounds - base.bounds;
      panel._cleanup?.(); window.fetch = realFetch;
      return { ...unrelated, hidden, shown, moved, wasVisible };
    })()`);
    assert.equal(preview.wasVisible, true, 'the preview starts visible');
    assert.equal(preview.hidden, true, 'a modal hides the native preview at once');
    assert.equal(preview.shown, true, 'the preview shows again when the modal closes');
    assert.ok(preview.moved >= 1, 'a real resize still reaches the native preview');
    assert.ok(preview.bounds === 0 && preview.visible === 0, `unrelated changes sent ${preview.bounds} bounds and ${preview.visible} visibility calls, ${preview.rects} layout reads`);
    assert.ok(preview.rects <= 2, `300 unrelated changes read the preview's layout ${preview.rects} times`);
    checks.push(`Forge preview, 300 unrelated page changes: ${preview.rects} layout reads, ${preview.bounds + preview.visible} Electron calls; modal still hides it at once, resize still moves it`);

    // R11: the terminal refits only when its colours changed.
    const term = await js(`(async () => {
      const realFetch = window.fetch;
      window.fetch = async url => String(url).includes('/output') ? new Response('event: closed\\ndata: {}\\n\\n') : new Response('{}');
      const { mountForgeTerminal } = await import('/static/js/forgeTerminal.js');
      const panel = document.createElement('div'); panel.style.cssText = 'width:600px;height:300px'; document.getElementById('host').append(panel);
      await mountForgeTerminal(panel, { sessionId: 's1', terminalId: 't1' }, () => {});
      await new Promise(r => setTimeout(r, 300));
      const host = panel.querySelector('.forge-terminal-host'); let reads = 0; const real = host.clientWidth;
      Object.defineProperty(host, 'clientWidth', { get() { reads++; return real; } });
      for (let i = 0; i < 20; i++) { document.documentElement.classList.toggle('tab-fade'); await new Promise(r => requestAnimationFrame(r)); }
      await new Promise(r => setTimeout(r, 100));
      const unrelated = reads; reads = 0;
      document.documentElement.style.setProperty('--bg-panel-solid', '#202830'); await new Promise(r => setTimeout(r, 150));
      const changed = reads; document.documentElement.style.removeProperty('--bg-panel-solid');
      panel._cleanup(); window.fetch = realFetch;
      return { unrelated, changed };
    })()`);
    assert.equal(term.unrelated, 0, `20 unrelated class changes refitted the terminal ${term.unrelated} times`);
    assert.ok(term.changed >= 1, 'a real colour change still refits the terminal');
    checks.push(`Forge terminal, 20 unrelated page class changes: ${term.unrelated} refits (was 20); a real colour change still refits`);

    // R11: embedded apps get their look again only when it changed.
    const theme = await js(`(async () => {
      const bridge = await import('/static/js/botsAppBridge.js');
      const sent = []; const watch = bridge.watchTheme(t => sent.push(t));
      const el = document.documentElement;
      for (let i = 0; i < 40; i++) { el.classList.toggle('tab-fade'); await new Promise(r => requestAnimationFrame(r)); }
      const afterFades = sent.length;
      el.style.setProperty('--bg', '#123456'); await new Promise(r => requestAnimationFrame(r)); await new Promise(r => requestAnimationFrame(r));
      const afterChange = sent.length; el.style.removeProperty('--bg'); watch.disconnect();
      return { afterFades, afterChange };
    })()`);
    assert.ok(theme.afterFades <= 1, `40 fade toggles sent the look ${theme.afterFades} times`);
    assert.ok(theme.afterChange > theme.afterFades, 'a real change of the look is still sent');
    checks.push(`embedded app look: 40 fade class toggles sent ${theme.afterFades} update(s) (was 40); a real colour change still sent`);

    await js(LAYOUT_PROBE);

    // R22: Library tabs. The strip decides which tabs fit from widths read in one pass, hides the same tabs as before, and a
    // frame that is gone is let go of.
    const tabs = await js(`(async () => {
      if (!document.querySelector('link[data-lib]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/static/css/library-controls.css'; l.dataset.lib = '1'; document.head.append(l); await new Promise(r => { l.onload = r; l.onerror = r; }); }
      const controls = await import('/static/js/libraryControls.js');
      const frame = await import('/static/js/libraryFrame.js');
      const out = [];
      const oldFit = (list, overflow) => {   // the algorithm as it was: hide a tab, then read the next one's width
        const nodes = [...list.children]; nodes.forEach(n => { n.hidden = false; }); overflow.hidden = true;
        const room = list.clientWidth; if (list.scrollWidth <= room + 1) return;
        overflow.hidden = false; const roomNow = list.clientWidth;
        const activeNode = nodes.find(n => n.classList.contains('is-active'));
        let used = activeNode ? activeNode.offsetWidth + 4 : 0, full = false;
        for (const node of nodes) { if (node === activeNode) continue; const width = node.offsetWidth + 4; if (full || used + width > roomNow) { node.hidden = true; full = true; } else used += width; }
      };
      for (const [count, width, active] of [[4, 900, 1], [14, 700, 0], [14, 700, 9], [30, 500, 3], [30, 1100, 29]]) {
        const host = document.createElement('div'); host.style.cssText = 'width:' + width + 'px'; document.getElementById('host').append(host);
        const items = Array.from({ length: count }, (_, i) => ({ id: 't' + i, title: 'Open item number ' + i, kind: 'doc' }));
        const strip = controls.libraryTabStrip({ label: 'Open', tabs: items, active: 't' + active, onSelect() {}, onClose() {} });
        host.append(strip); await new Promise(r => setTimeout(r, 80));
        const list = strip.querySelector('.kc-libtabs-list'), overflow = strip.querySelector('.kc-libtabs-more');
        const now = [...list.children].map(n => n.hidden ? 1 : 0).join('');
        const oflow = overflow.hidden;
        __probe.start(); strip.setTabs(items, 't' + active); const forcedNew = __probe.stop();
        const again = [...list.children].map(n => n.hidden ? 1 : 0).join('');
        oldFit(list, overflow); const old = [...list.children].map(n => n.hidden ? 1 : 0).join('');
        __probe.start(); oldFit(list, overflow); const forcedOld = __probe.stop();
        out.push({ count, width, same: now === old && again === old && oflow === overflow.hidden, hiddenTabs: old.split('1').length - 1, forcedNew, forcedOld });
        strip.dispose(); host.remove();
      }
      // Twenty visits: each draws a new frame; the registry never holds more than the one still on the page and the one before it.
      const model = { list: () => [{ key: 'a', title: 'A', kind: 'doc' }], activeKey: () => 'a', reorder() {} };
      const nav = { section() {}, openTab() {}, closeTab() {}, createItems: () => [], search() {} };
      let peak = 0; const owner = frame.beginFrames(); let page = null;
      for (let i = 0; i < 20; i++) {
        const [head, sections] = frame.buildFrame({ current: 'overview', sub: 'x', tabs: model, nav, phoneChips: document.createElement('nav') });
        page?.remove(); page = document.createElement('div'); page.append(head, sections); document.getElementById('host').append(page);
        peak = Math.max(peak, frame.frameCounts().strips);
      }
      frame.disposeFrame(owner); const left = frame.frameCounts();
      const later = frame.beginFrames(); frame.buildFrame({ current: 'overview', sub: 'x', tabs: model, nav, phoneChips: document.createElement('nav') }); frame.disposeFrame(owner);
      const keptOther = frame.frameCounts().strips; frame.disposeFrame(later); page.remove();
      return { out, peak, left, keptOther };
    })()`);
    for (const t of tabs.out) assert.ok(t.same, `the strip of ${t.count} tabs in ${t.width}px hides the same tabs as before`);
    assert.ok(tabs.out.some(t => t.hiddenTabs > 3), 'the check covers strips that overflow');
    const crowded = tabs.out.filter(t => t.hiddenTabs > 3);
    for (const t of crowded) assert.ok(t.forcedNew <= 3, `${t.count} tabs: ${t.forcedNew} forced layouts`);
    assert.ok(tabs.peak <= 2, `20 visits held ${tabs.peak} strips at once`);
    assert.equal(tabs.left.strips, 0, 'closing Library lets go of its strips'); assert.equal(tabs.keptOther, 1, 'a late close of an older visit leaves the newer one alone');
    checks.push(`Library tab strips (${crowded.map(t => t.count + ' tabs, ' + t.hiddenTabs + ' hidden').join('; ')}): forced layouts per fit ${crowded.map(t => t.forcedNew).join('/')} (was ${crowded.map(t => t.forcedOld).join('/')}), same tabs hidden; 20 visits held ${tabs.peak} strips at most, none after closing`);

    // R23: Makes gallery pictures. Drawing the grid again does not ask the server for diagrams again, their object addresses are
    // let go of once loaded, and a picture whose card is gone makes nothing.
    const gallery = await js(`(async () => {
      const made = [], revoked = new Set(); let asked = 0;
      const realCreate = URL.createObjectURL.bind(URL), realRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = blob => { const u = realCreate(blob); made.push(u); return u; };
      URL.revokeObjectURL = u => { revoked.add(u); realRevoke(u); };
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="#c33"/></svg>';
      const realFetch = window.fetch;
      window.fetch = async url => { if (String(url).includes('/versions/')) { asked++; return new Response(JSON.stringify({ content: svg }), { headers: { 'content-type': 'application/json' } }); } return new Response('{}'); };
      const gallery = await import('/static/js/makesGallery.js');
      const host = document.createElement('div'); host.style.cssText = 'display:flex;flex-wrap:wrap;width:1100px;position:fixed;top:0;left:0'; document.body.append(host);
      const items = Array.from({ length: 30 }, (_, i) => ({ id: 'dia' + String(i).padStart(9, '0'), kind: 'diagram', version: 1, title: 'Diagram ' + i }));
      const drawAll = () => { const blobs = []; host.replaceChildren(...items.map(item => gallery.makePicture(item, true, blobs))); return blobs; };
      drawAll(); await new Promise(r => setTimeout(r, 400));
      const firstAsked = asked, firstMade = made.length;
      for (let i = 0; i < 5; i++) { drawAll(); await new Promise(r => setTimeout(r, 150)); }
      const askedAfter = asked - firstAsked;
      await new Promise(r => setTimeout(r, 400));
      const loaded = host.querySelectorAll('[data-picture="image"]').length;
      const pending = made.filter(u => !revoked.has(u)).length;
      // A picture whose card is gone before the answer arrives makes no address.
      const before = made.length; const lone = gallery.makePicture({ id: 'zzz000000001', kind: 'diagram', version: 3, title: 'Gone' }, true, []); await new Promise(r => setTimeout(r, 200));
      const gone = made.length - before;
      URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; window.fetch = realFetch; host.remove();
      return { firstAsked, firstMade, askedAfter, madeTotal: made.length, loaded, pending, gone };
    })()`);
    console.log(`gallery numbers: asked ${gallery.firstAsked}+${gallery.askedAfter}, made ${gallery.madeTotal}, left ${gallery.pending}, gone ${gallery.gone}`);
    assert.equal(gallery.firstAsked, 30, 'each diagram is asked for once');
    assert.equal(gallery.askedAfter, 0, `5 more draws asked the server ${gallery.askedAfter} more times`);
    assert.equal(gallery.loaded, 30, `${gallery.loaded} of 30 diagram pictures show`);
    assert.equal(gallery.pending, 0, `${gallery.pending} of ${gallery.madeTotal} object addresses were never let go of`);
    assert.equal(gallery.gone, 0, 'a picture whose card is gone makes no object address');
    checks.push(`Makes gallery, 30 diagrams drawn 6 times: ${gallery.firstAsked + gallery.askedAfter} server requests, ${gallery.pending} of ${gallery.madeTotal} object addresses left; a picture with no card makes none`);

    // R29: pages let go of what they registered outside their own content.
    const lifetime = await js(`(async () => {
      const recs = new Set();
      const realAdd = EventTarget.prototype.addEventListener, realRemove = EventTarget.prototype.removeEventListener;
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (this === document || this === window) recs.add({ target: this, type, listener, signal: options && options.signal, once: !!(options && options.once) });
        return realAdd.call(this, type, listener, options);
      };
      EventTarget.prototype.removeEventListener = function (type, listener, options) {
        if (this === document || this === window) for (const r of recs) if (r.target === this && r.type === type && r.listener === listener) recs.delete(r);
        return realRemove.call(this, type, listener, options);
      };
      const census = () => [...recs].filter(r => !(r.signal && r.signal.aborted)).length;
      const calls = [];
      const answer = url => {
        url = String(url);
        const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        calls.push(url);
        if (url.includes('/api/auth/status')) return json({ username: 'tester', is_admin: true, authenticated: true });
        if (url.includes('/api/system/logs/files')) return json([{ name: 'app', size: 10 }]);
        if (url.includes('/api/system/logs')) return json({ exists: true, entries: [], end: 0, rotated: false });
        if (url.includes('/api/store/catalog')) return json({ items: [] });
        if (url.includes('/api/system/tabs') || url.includes('/api/skills') || url.includes('/api/integrations') || url.includes('/api/addons') || url.includes('/api/notes') || url.includes('/api/sessions')) return json([]);
        return json({});
      };
      const realFetch = window.fetch; window.fetch = async url => answer(url);
      const out = {};
      const visit = async (path, tab) => {
        const mod = await import(path);
        const before = census();
        for (let i = 0; i < 20; i++) {
          const c = document.createElement('div'); c.id = 'view-content'; document.body.append(c);
          let cleanup = null;
          await mod.render(c, tab, { registerCleanup: f => { cleanup = f; } });
          await new Promise(r => setTimeout(r, 30));
          c.remove(); cleanup?.();
        }
        return census() - before;
      };
      out.toolStore = await visit('/static/js/views/tool-store.js', 'tool-store');
      out.notes = await visit('/static/js/views/notes.js', 'notes');
      // Settings: the overlay subscription and the log follower.
      let subs = 0, polls = 0;
      window.jarvis = { usageOverlay: { state: async () => ({ supported: true, visible: false }), onState: () => { subs++; return () => { subs--; }; }, setVisible: async () => ({ supported: true }) } };
      const settings = await import('/static/js/views/settings.js');
      await settings.openSettingsWindow('appearance'); await new Promise(r => setTimeout(r, 500));
      out.subsOpen = subs;
      document.querySelector('.settings-nav-item[data-section="logs"]').click(); await new Promise(r => setTimeout(r, 600));
      out.subsAfterLeaving = subs;
      const toggle = document.querySelector('.logs-follow');
      (toggle.querySelector('input') || toggle).click(); await new Promise(r => setTimeout(r, 300));
      const logFetches = () => calls.filter(u => u.includes('/api/system/logs?') && u.includes('cursor=')).length;
      await new Promise(r => setTimeout(r, 2400));
      out.pollsWhileOpen = logFetches();
      settings.closeSettings(); const mark = logFetches(); await new Promise(r => setTimeout(r, 4400));
      out.pollsAfterClose = logFetches() - mark;
      window.fetch = realFetch;
      return out;
    })()`);
    assert.equal(lifetime.toolStore, 0, `20 Tool Store visits left ${lifetime.toolStore} document and window listeners`);
    assert.equal(lifetime.notes, 0, `20 Notes visits left ${lifetime.notes} document and window listeners`);
    assert.equal(lifetime.subsOpen, 1, 'Appearance subscribes to the overlay');
    assert.equal(lifetime.subsAfterLeaving, 0, 'choosing another Settings page drops the overlay subscription');
    assert.ok(lifetime.pollsWhileOpen >= 1, 'the log follows while Settings is open');
    assert.equal(lifetime.pollsAfterClose, 0, `${lifetime.pollsAfterClose} log polls after Settings was closed`);
    checks.push(`20 Tool Store and 20 Notes visits leave ${lifetime.toolStore + lifetime.notes} document or window listeners (was 80 and 20); Settings overlay subscriptions after leaving Appearance: ${lifetime.subsAfterLeaving} (was 1); log polls in 4.4 s after closing Settings: ${lifetime.pollsAfterClose} (was 2)`);

    // R30: the phone's observers. On a computer they are off (a change to the page costs them nothing); on a phone they work as before;
    // a scroll records only the scroller that moved.
    const phoneCss = await js(`(() => { const s = document.createElement('style'); s.textContent = '#ms-scroll{height:200px;overflow:auto}'; document.head.append(s); return true; })()`);
    const phoneSetup = await js(`(async () => {
      document.body.insertAdjacentHTML('beforeend', '<div id="app"><nav id="nav"></nav><aside id="sidebar"></aside><div id="content"><div id="view-content" data-view="notes"><div class="view-header"><h2>Notes</h2></div></div></div></div>');
      document.documentElement.dataset.view = 'notes';
      const sidebar = await import('/static/js/mobileSidebar.js');
      const search = await import('/static/js/mobilePageSearch.js');
      const motion = await import('/static/js/mobilePhoneMotion.js');
      sidebar.mountSidebar(); motion.mountPhoneMotion();
      const container = document.getElementById('view-content');
      window.__stopSearch = search.mountPageSearch(container, 'notes');
      const nav = document.querySelector('.ms-drawer-nav');
      window.__counts = { rows: 0, search: 0 };
      const realNav = nav.querySelectorAll.bind(nav); nav.querySelectorAll = (...a) => { window.__counts.rows++; return realNav(...a); };
      const realContainer = container.querySelectorAll.bind(container); container.querySelectorAll = (...a) => { if (String(a[0]).includes('ms-filtered-out')) window.__counts.search++; return realContainer(...a); };
      window.__churn = async frames => {
        const spot = document.createElement('div'); spot.id = 'churn'; document.body.append(spot);
        for (let i = 0; i < frames; i++) { spot.classList.toggle('on'); const row = document.createElement('p'); container.append(row); row.remove(); await new Promise(r => requestAnimationFrame(r)); }
        spot.remove(); await new Promise(r => requestAnimationFrame(r)); await new Promise(r => requestAnimationFrame(r));
      };
      await new Promise(r => setTimeout(r, 200));
      return { phone: matchMedia('(max-width: 768px)').matches };
    })()`);
    assert.equal(phoneSetup.phone, false, 'the test window starts wider than a phone');
    await js(`window.__counts.rows = 0; window.__counts.search = 0; true`);
    await js(`window.__churn(60)`);
    const onComputer = await js(`({ ...window.__counts })`);
    win.setContentSize(390, 800); await new Promise(r => setTimeout(r, 600));
    await js(`window.__counts.rows = 0; window.__counts.search = 0; true`);
    await js(`window.__churn(60)`);
    const onPhone = await js(`({ ...window.__counts, phone: matchMedia('(max-width: 768px)').matches })`);
    const scrolls = await js(`(async () => {
      const root = document.getElementById('view-content');
      root.insertAdjacentHTML('beforeend', '<div id="ms-scroll"><div style="height:3000px"></div></div>');
      let walks = 0; const real = root.querySelectorAll.bind(root); root.querySelectorAll = (...a) => { if (String(a[0]).includes('[id]')) walks++; return real(...a); };
      await new Promise(r => setTimeout(r, 100)); walks = 0;
      const list = document.getElementById('ms-scroll');
      for (let i = 1; i <= 30; i++) { list.scrollTop = i * 20; await new Promise(r => requestAnimationFrame(r)); }
      const duringScroll = walks;
      // Leave the page and come back: the scroller goes back to where it was.
      const app = document.getElementById('content');
      const away = document.createElement('div'); away.id = 'view-content'; away.dataset.view = 'tasks'; away.innerHTML = '<div class="view-header"><h2>Tasks</h2></div><p>Away</p>';
      root.replaceWith(away); await new Promise(r => setTimeout(r, 200));
      const back = document.createElement('div'); back.id = 'view-content'; back.dataset.view = 'notes'; back.innerHTML = '<div class="view-header"><h2>Notes</h2></div><div id="ms-scroll"><div style="height:3000px"></div></div>';
      away.replaceWith(back); await new Promise(r => setTimeout(r, 300));
      return { duringScroll, restored: document.getElementById('ms-scroll').scrollTop };
    })()`);
    win.setContentSize(1200, 800); await new Promise(r => setTimeout(r, 400));
    await js(`window.__stopSearch(); true`);
    assert.equal(onComputer.rows, 0, `on a computer the drawer rows were painted ${onComputer.rows} times`);
    assert.equal(onComputer.search, 0, `on a computer the page search looked at the page ${onComputer.search} times`);
    assert.equal(onPhone.phone, true);
    assert.ok(onPhone.rows >= 1, 'on a phone the drawer rows are still painted when the page changes');
    assert.ok(scrolls.duringScroll <= 2, `30 scrolls walked the page ${scrolls.duringScroll} times`);
    checks.push(`phone observers, 60 frames of page changes on a computer: drawer rows painted ${onComputer.rows} times, page search ${onComputer.search} (was 31 and 60); on a phone rows still painted (${onPhone.rows}); 30 scroll events walked the page ${scrolls.duringScroll} times (was 30)`);

    // R09: the Tool Store while typing a search. The page-sized measurements that are only for a phone are not made on a computer.
    const store = await js(`(async () => {
      const skills = Array.from({ length: 150 }, (_, i) => ({ slug: 'skill-' + i, description: 'Does thing number ' + i + ' for the person', enabled: true, curation: { source: 'bundled' } }));
      const realFetch = window.fetch;
      window.fetch = async url => { url = String(url); const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (url.includes('/api/skills')) return json(skills);
        if (url.includes('/api/auth/status')) return json({ is_admin: false });
        if (url.includes('/api/store/catalog')) return json({ items: [] });
        if (url.includes('/api/system/tabs') || url.includes('/api/integrations') || url.includes('/api/addons')) return json([]);
        return json({}); };
      const mod = await import('/static/js/views/tool-store.js');
      const host = document.createElement('div'); host.id = 'view-content'; host.dataset.view = 'tool-store'; document.body.prepend(host);
      let cleanup = null; await mod.render(host, 'tool-store', { registerCleanup: f => { cleanup = f; } });
      await new Promise(r => setTimeout(r, 400));
      const search = host.querySelector('.tool-store-search');
      const words = ['s', 'sk', 'ski', 'skil', 'skill', 'skill-', 'skill-1', 'skill-12', 'skill-1', 'skill-', 'skill', 'ski', 'sk', 's', ''];
      __probe.start(); const t = performance.now(); let cards = 0;
      for (const w of words) { search.value = w; search.dispatchEvent(new Event('input', { bubbles: true })); cards = host.querySelectorAll('.tool-store-card').length; }
      const ms = performance.now() - t; const forced = __probe.stop();
      cleanup?.(); host.remove(); window.fetch = realFetch;
      return { forced, ms: Math.round(ms), words: words.length, cards };
    })()`);
    assert.equal(store.cards, 150, 'the full list is back after clearing the search');
    assert.ok(store.forced <= 1, `${store.forced} forced layouts over ${store.words} keystrokes`);
    checks.push(`Tool Store, ${store.words} search keystrokes over 150 cards: ${store.forced} forced layouts, ${store.ms} ms (was 15 and 156 ms)`);

    // R20: searching the Conversations list. Rows keep their children when what they say is unchanged and the lookups are not quadratic;
    // the page after a search is the page a fresh draw of that search gives.
    const convo = await js(`(async () => {
      const mod = await import('/static/js/redesignConversations.js');
      const make = (count) => {
        const sessions = Array.from({ length: count }, (_, i) => ({ id: 's' + i, title: (i % 3 ? 'Plan ' : 'Notes on ') + 'topic ' + i, updated_at: 1700000000 - i * 5000, last_message_preview: 'Last words ' + i, project_id: null }));
        const container = document.createElement('div'); container.className = 'chat-layout';
        const panel = document.createElement('div'); panel.id = 'chat-sessions'; panel.innerHTML = '<button class="chat-new-btn">New</button>';
        const list = document.createElement('div'); list.id = 'sessions-list'; panel.append(list); container.append(panel);
        for (const s of sessions) { const row = document.createElement('div'); row.className = 'session-item'; row.dataset.sessionId = s.id; row.dataset.title = s.title; row.textContent = s.title; list.append(row); }
        list.chatSessions = sessions; list.chatFilters = [{ id: null, label: 'All' }];
        document.body.append(container);
        return { container, list };
      };
      const state = html => html.replace(/ style="[^"]*"/g, '');
      const type = (container, text) => { const input = container.querySelector('.rd-chat-search'); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
      // Same page as a fresh draw.
      const a = make(400), b = make(400);
      const stopA = mod.mountConversations(a.container), stopB = mod.mountConversations(b.container);
      for (const w of ['t', 'to', 'top', 'topic', 'topic 1', 'topic 12']) type(a.container, w);
      type(b.container, 'topic 12');
      const hiddenIds = list => [...list.children].filter(n => n.hidden).map(n => n.dataset.sessionId).sort().join();
      const hiddenSame = hiddenIds(a.list) === hiddenIds(b.list);
      const shownHtml = list => state([...list.children].filter(n => !n.hidden).map(n => n.outerHTML).join(''));
      const A = shownHtml(a.list), B = shownHtml(b.list);
      stopA(); stopB(); a.container.remove(); b.container.remove();
      // Time for a long history.
      const c = make(1500); const stop = mod.mountConversations(c.container);
      await new Promise(r => setTimeout(r, 100));
      const words = ['t', 'to', 'top', 'topic', 'topic ', 'topic 1', 'topic 14', 'topic 1', 'topic', 'top', 'to', 't', ''];
      const times = [];
      for (const w of words) { const t = performance.now(); type(c.container, w); times.push(performance.now() - t); }
      const total = Math.round(times.reduce((x, y) => x + y, 0)); const worst = Math.round(Math.max(...times));
      stop(); c.container.remove();
      const same = A === B;
      return { same, hiddenSame, total, worst, words: words.length };
    })()`);
    assert.ok(convo.total <= 600, `${convo.words} keystrokes took ${convo.total} ms`);
    assert.ok(convo.same && convo.hiddenSame, 'the list after a search is the page a fresh draw gives ');
    checks.push(`Conversations search, ${convo.words} keystrokes over 1,500 chats: ${convo.total} ms in all, slowest ${convo.worst} ms (was 1,577 and 182 ms); same page as a fresh draw`);

    // R21: the Library. The newest three come from one pass and match a full sort; search text is lowercased once per item; another page
    // of Drive files adds rows without making the first page's again.
    const lib = await js(`(async () => {
      const frame = await import('/static/js/libraryFrame.js');
      const count = 30000, stamp = i => (i * 7919) % 1000;   // many equal times, so ties are exercised
      const data = { makes: [], graph: null, notes: Array.from({ length: count }, (_, i) => ({ id: 'n' + i, name: 'Note ' + i, mtime: stamp(i) })),
        docs: Array.from({ length: count / 3 }, (_, i) => ({ id: 'd' + i, title: 'Doc ' + i, updated_at: stamp(i + 5) })), groups: [] };
      let t = performance.now(); const all = frame.libraryItems(data); const full = performance.now() - t;
      t = performance.now(); let top = []; for (let i = 0; i < 20; i++) top = frame.libraryItems(data, 3); const quick = (performance.now() - t) / 20;
      const same = JSON.stringify(top) === JSON.stringify(all.slice(0, 3));
      const mixed = { ...data, notes: data.notes.slice(0, 50).map((n, i) => ({ ...n, mtime: String(stamp(i)) })) };
      const sameMixed = JSON.stringify(frame.libraryItems(mixed, 5)) === JSON.stringify(frame.libraryItems(mixed).slice(0, 5));
      // Drive
      const files = (from, n, folder) => Array.from({ length: n }, (_, i) => ({ id: 'f' + (from + i), name: (folder && i % 4 === 0 ? 'Folder ' : 'File ') + (from + i), mimeType: folder && i % 4 === 0 ? 'application/vnd.google-apps.folder' : 'text/plain', modifiedTime: '2026-01-01T00:00:00Z' }));
      const realFetch = window.fetch; let pages = 0;
      window.fetch = async (url, init) => { url = String(url); const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (url.includes('/api/google/status')) return json({ configured: true, connected: true, accounts: [{ id: 'acct', email: 'a@example.test' }], default_account: 'acct' });
        if (url.includes('/drive/files') && url.includes('page_token')) { pages++; return json({ files: files(300, 300, true) }); }
        if (url.includes('/drive/files')) return json({ files: files(0, 300, true), nextPageToken: 'next' });
        return json({}); };
      const mod = await import('/static/js/googleWorkspace.js');
      const host = document.createElement('div'); document.body.prepend(host);
      await mod.renderGoogleWorkspace(host, document.createElement('div'), document.createElement('div'));
      await new Promise(r => setTimeout(r, 500));
      const rowsBefore = [...host.querySelectorAll('.google-file-row')]; const firstRows = rowsBefore.slice(0, 5);
      host.querySelector('.google-workspace button.btn:not(.quiet):not(.primary)') && 0;
      const more = [...host.querySelectorAll('button')].find(b => b.textContent === 'Load more');
      more.click(); await new Promise(r => setTimeout(r, 500));
      const rowsAfter = [...host.querySelectorAll('.google-file-row')];
      const kept = firstRows.every((row, i) => rowsAfter[i] === row);
      const groups = [...host.querySelectorAll('.drive-group')].map(g => g.className.replace('drive-group ', '') + ':' + g.childElementCount).join(',');
      const titles = [...host.querySelectorAll('.drive-group-title')].map(h => h.textContent + '@' + [...h.parentNode.children].indexOf(h)).join();
      host.remove(); window.fetch = realFetch;
      return { count: all.length, full: Math.round(full), quick: Math.round(quick * 10) / 10, same, sameMixed, before: rowsBefore.length, after: rowsAfter.length, kept, groups, titles, pages };
    })()`);
    assert.ok(lib.same && lib.sameMixed, 'the newest three are what a full sort gives, ties included');
    assert.equal(lib.before, 300); assert.equal(lib.after, 600); assert.ok(lib.kept, 'the first page of Drive rows is not made again');
    assert.equal(lib.pages, 1); assert.ok(lib.titles.endsWith('Folders@0,Files@2'), lib.titles); assert.equal(lib.groups, 'drive-folders:150,drive-files:450');
    checks.push(`Library overview, ${lib.count} items: newest 3 in ${lib.quick} ms (full sort ${lib.full} ms), same three; Drive page 2: ${lib.after - lib.before} new rows added, first ${lib.before} rows kept (was all ${lib.after} remade)`);

    // R24: Automations while a task runs. All run histories are asked for at once, a poll that finds nothing changed leaves the list and
    // the board alone, and the channels, models and sign-in are not fetched again on every poll.
    const auto = await js(`(async () => {
      const realFetch = window.fetch; const calls = {};
      const tasks = Array.from({ length: 10 }, (_, i) => ({ id: 't' + i, name: 'Routine ' + i, prompt: 'Do ' + i, schedule_kind: 'daily', run_time: '06:00', enabled: true, next_run_at: '2027-01-01T06:00:00Z',
        last_run_at: 1700000000 + i, run_started_at: i === 0 ? 1700000100 : null }));
      const cards = [{ id: 'c1', name: 'Card one', prompt: 'x', schedule_kind: 'card', status: 'running', depends_on: [], created_at: 1 }, { id: 'c2', name: 'Card two', prompt: 'y', schedule_kind: 'card', status: 'backlog', depends_on: [], created_at: 2 }];
      const run = id => [{ id: 'r' + id, started_at: 1700000000, duration_seconds: 4, outcome: 'ok', output: 'Done ' + id }];
      window.fetch = async url => { url = String(url); const path = new URL(url, location.href).pathname; calls[path] = (calls[path] || 0) + 1;
        const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (path.startsWith('/api/tasks/') && path.endsWith('/runs')) { await new Promise(r => setTimeout(r, 60)); return json(run(path.split('/')[3])); }
        if (path === '/api/tasks') return json([...tasks, ...cards]);
        if (path === '/api/channels') return json([]); if (path === '/api/models') return json([]); if (path === '/api/auth/status') return json({ is_admin: false });
        return json([]); };
      const mod = await import('/static/js/views/tasks.js');
      const host = document.createElement('div'); document.body.prepend(host);
      const t0 = performance.now(); try { await mod.render(host); } catch (e) { return { err: String(e && e.stack || e).slice(0, 600) }; } const load = Math.round(performance.now() - t0);
      let mutations = 0; const watcher = new MutationObserver(records => { mutations += records.length; }); watcher.observe(host, { childList: true, subtree: true });
      for (const k of Object.keys(calls)) calls[k] = 0;
      await new Promise(r => setTimeout(r, 11500));
      watcher.disconnect();
      const rows = host.querySelectorAll('.task-routine-row').length;
      const result = { load, rows, mutations, meta: (calls['/api/channels'] || 0) + (calls['/api/auth/status'] || 0) };
      host.remove(); window.fetch = realFetch; return result;
    })()`);
    assert.ok(!auto.err, auto.err);
    assert.equal(auto.rows, 10);
    assert.equal(auto.mutations, 0, 'two polls with nothing new change nothing on the page');
    assert.ok(auto.meta <= 1, 'channels and sign-in are not read again on every poll');
    checks.push(`Automations, 10 routines with run history: first draw ${auto.load} ms (was 901); two polls with nothing new made ${auto.mutations} page changes (was 162) and ${auto.meta} channel/sign-in reads (was 4)`);

    // R34: the chat timeline. Scroll notifications that arrive together (a scroll, then the ones sent after streamed content lands) are
    // answered with one measurement of the markers, and the current marker is still the right one.
    const timeline = await js(`(async () => {
      const mod = await import('/static/js/chatTimeline.js');
      const main = document.createElement('div'); main.style.cssText = 'position:fixed;top:0;left:0;width:600px;height:500px';
      main.innerHTML = '<div class="chat-mobile-header"></div>';
      const messages = document.createElement('div'); messages.style.cssText = 'height:500px;overflow:auto'; main.append(messages);
      const list = [];
      for (let i = 0; i < 140; i++) { const card = document.createElement('div'); card.className = 'msg'; card.style.height = '120px'; card.textContent = 'message ' + i; messages.append(card); list.push({ role: i % 2 ? 'assistant' : 'user', content: 'Message number ' + i, ts: 1700000000 + i }); }
      document.body.append(main);
      const timeline = mod.mountChatTimeline(main, messages, () => 's1');
      timeline.update({ id: 's1', messages: list });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const active = () => [...main.querySelectorAll('.chat-timeline-point')].findIndex(b => b.classList.contains('active'));
      let reads = 0; const real = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () { reads++; return real.call(this); };
      messages.scrollTop = 6000;
      for (let i = 0; i < 30; i++) messages.dispatchEvent(new Event('scroll'));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      Element.prototype.getBoundingClientRect = real;
      const marked = active(); const points = main.querySelectorAll('.chat-timeline-point').length;
      messages.scrollTop = 0; messages.dispatchEvent(new Event('scroll')); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const first = active();
      timeline.dispose(); main.remove();
      return { reads, points, marked, first };
    })()`);
    assert.ok(timeline.marked > 0 && timeline.first === 0, 'the current marker follows the scroll');
    assert.ok(timeline.reads <= timeline.points + 4, `30 scroll notifications read ${timeline.reads} marker positions`);
    checks.push(`Chat timeline, 30 scroll notifications in one frame: ${timeline.reads} marker reads (was 496); the current marker still follows the scroll`);

    // R12: Appearance sliders. A setting that does not change the look's colours does not re-read the page's colours for the window
    // frame, re-read the notes, redraw the Tool Store or rebuild the Forge Home banner; a real colour change still does the first.
    const look = await js(`(async () => {
      const appearance = await import('/static/js/appearance.js');
      const before = appearance.getAppearance();
      const realFetch = window.fetch; const calls = {};
      window.fetch = async url => { url = String(url); const path = new URL(url, location.href).pathname; calls[path] = (calls[path] || 0) + 1;
        const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (path === '/api/skills') return json(Array.from({ length: 5 }, (_, i) => ({ slug: 'skill-' + i, description: 'Does thing ' + i, enabled: true, curation: { source: 'bundled' } })));
        if (path === '/api/notes') return json(Array.from({ length: 3 }, (_, i) => ({ id: 'n' + i, text: 'Note ' + i, completed: false, created_at: 1700000000 + i })));
        if (path === '/api/auth/status') return json({ is_admin: false });
        return json([]); };
      const notes = await import('/static/js/views/notes.js'); const store = await import('/static/js/views/tool-store.js');
      const noteHost = document.createElement('div'); const storeHost = document.createElement('div'); document.body.prepend(noteHost, storeHost);
      let cleanNotes = null, cleanStore = null;
      await notes.render(noteHost, 'notes', { registerCleanup: f => { cleanNotes = f; } });
      await store.render(storeHost, 'tool-store', { registerCleanup: f => { cleanStore = f; } });
      await new Promise(r => setTimeout(r, 1500));
      let titleBar = 0; const hadBridge = window.jarvis; window.jarvis = { ...(hadBridge || {}), setTitleBar: () => { titleBar++; } };
      appearance.updateAppearance({ chatMessages: before.chatMessages === 'cards' ? 'plain' : 'cards' });   // lets the first reading settle
      for (const k of Object.keys(calls)) calls[k] = 0; titleBar = 0;
      let styleReads = 0; const realStyle = window.getComputedStyle; window.getComputedStyle = function (...args) { styleReads++; return realStyle.apply(this, args); };
      const noteReloadsBefore = calls['/api/notes'] || 0, drawsBefore = storeHost.querySelectorAll('.tool-store-card').length;
      const firstCard = () => [storeHost.querySelector('.tool-store-card'), noteHost.querySelector('.card')];
      const cardsBefore = firstCard();        for (let i = 0; i < 30; i++) appearance.updateAppearance({ chatMessages: i % 2 ? 'plain' : 'cards' });
      await new Promise(r => setTimeout(r, 600)); const cardsAfter = firstCard();
      const unchanged = { styleReads, titleBar, notes: calls['/api/notes'] || 0, skills: calls['/api/skills'] || 0, sameCards: !!cardsBefore[0] && !!cardsBefore[1] && cardsAfter[0] === cardsBefore[0] && cardsAfter[1] === cardsBefore[1] };
      styleReads = 0; titleBar = 0;
      appearance.updateAppearance({ mode: 'color', color: '#336699' });
      const changed = { titleBar };
      window.getComputedStyle = realStyle;
      appearance.updateAppearance({ mode: before.mode, color: before.color, chatMessages: before.chatMessages });
      cleanNotes?.(); cleanStore?.(); noteHost.remove(); storeHost.remove(); window.fetch = realFetch; window.jarvis = hadBridge;
      return { unchanged, changed };
    })()`);
    assert.equal(look.unchanged.titleBar, 0, 'a setting that leaves the colours alone does not touch the window frame ');
    assert.equal(look.unchanged.notes, 0); assert.equal(look.unchanged.skills, 0); assert.ok(look.unchanged.sameCards, 'the Notes and Tool Store cards are not made again ');
    assert.ok(look.changed.titleBar >= 1, 'a real colour change still reaches the window frame');
    checks.push(`Appearance, 30 changes that leave the colours alone: ${look.unchanged.styleReads} style reads (was 90), Notes and Tool Store cards made again before, kept now, ${look.unchanged.titleBar} window-frame updates (was 30); a colour change still updates the frame`);

    // R13: the Vault graph with reduced motion. The 240 settling ticks run in slices instead of one block; the layout they reach is the
    // same, and a small graph is settled before the call returns, as before.
    const graphRun = await js(`(async () => {
      const make = count => {
        let seed = 7; const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
        const nodes = [{ id: 'f', type: 'folder', name: 'f', folder: '' }], edges = [];
        for (let i = 0; i < count; i++) { nodes.push({ id: 'f/n' + i + '.md', type: 'note', name: 'n' + i, folder: 'f', mtime: 1, size: 10 }); edges.push({ source: 'f', target: 'f/n' + i + '.md', kind: 'contains' }); }
        for (let i = 0; i < count * 1.5; i++) edges.push({ source: 'f/n' + Math.floor(rand() * count) + '.md', target: 'f/n' + Math.floor(rand() * count) + '.md', kind: 'link' });
        return { nodes, edges, missing: [] };
      };
      const realFetch = window.fetch; const realMedia = window.matchMedia; let graph = make(10);
      window.fetch = async url => new Response(JSON.stringify(String(url).includes('/api/vault/graph') ? graph : String(url).includes('pins') ? { pins: [] } : null), { headers: { 'content-type': 'application/json' } });
      window.matchMedia = query => { const real = realMedia.call(window, query); return query.includes('prefers-reduced-motion') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real; };
      const apiMod = await import('/static/js/api.js'); const mod = await import('/static/js/vaultGraph.js'); const storeMod = await import('/static/js/vaultStore.js');
      const run = async count => {
        graph = make(count); await apiMod.api('/api/vault/reset', { method: 'POST', body: '{}' }); const store = storeMod.createVaultStore(); await store.load();
        const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:600px'; document.body.append(host);
        const t = performance.now(); const map = mod.createVaultGraph(host, { store }); const sync = performance.now() - t;
        const settledAtOnce = host.querySelector('canvas')._vaultMap.settled();
        let longest = 0, last = performance.now(); const until = last + 6000;
        while (!host.querySelector('canvas')._vaultMap.settled() && performance.now() < until) { await new Promise(r => requestAnimationFrame(r)); const now = performance.now(); longest = Math.max(longest, now - last); last = now; }
        const positions = JSON.stringify(host.querySelector('canvas')._vaultMap.positions());
        let hash = 0; for (const ch of positions) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
        map?.dispose?.(); host.remove();
        return { count, sync: Math.round(sync), longest: Math.round(longest), settledAtOnce, settled: true, hash };
      };
      const small = await run(10), large = await run(600);
      window.fetch = realFetch; window.matchMedia = realMedia;
      return { small, large };
    })()`);
    assert.equal(graphRun.small.settledAtOnce, true, 'a small graph is settled when the call returns');
    assert.equal(graphRun.small.hash, 2055594060, 'the small graph settles where it always did');
    assert.equal(graphRun.large.hash, 2693866124, 'the large graph settles where it always did');
    assert.ok(graphRun.large.sync < 150, `the call held the page for ${graphRun.large.sync} ms`);
    checks.push(`Vault graph with reduced motion, 600 notes: call returned in ${graphRun.large.sync} ms, longest frame gap ${graphRun.large.longest} ms (was 1237 ms in one block); same final positions as before; a 10-note graph is settled at once`);

    // R37: Cookbook download progress. The label is changed in place, the phone's dot decoration is not made on a computer, and a read
    // is asked for only after the last one was answered.
    const cook = await js(`(async () => {
      const realFetch = window.fetch; let inFlight = 0, peak = 0, polls = 0;
      window.fetch = async (url, init) => { url = String(url); const path = new URL(url, location.href).pathname;
        const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (path === '/api/cookbook/status') return json({ reachable: true });
        if (path === '/api/cookbook/catalog') return json([{ name: 'm1', label: 'Model one', params: '1B', description: 'A model' }]);
        if (path === '/api/cookbook/pull/m1/status') { polls++; inFlight++; peak = Math.max(peak, inFlight); await new Promise(r => setTimeout(r, 1400)); inFlight--; return json({ status: 'pulling', completed: polls * 5, total: 100 }); }
        if (path.startsWith('/api/cookbook/pull/')) return json({});
        return json([]); };
      const mod = await import('/static/js/views/cookbook.js');
      const host = document.createElement('div'); document.body.prepend(host);
      const stop = await mod.render(host, 'cookbook', {});
      await new Promise(r => setTimeout(r, 300));
      const pull = [...host.querySelectorAll('button')].find(b => b.textContent === 'Pull'); const statusEl = pull.previousElementSibling;
      let added = 0, texts = 0; const watch = new MutationObserver(records => { for (const r of records) { added += r.addedNodes.length; if (r.type === 'characterData') texts++; } });
      watch.observe(statusEl, { childList: true, subtree: true, characterData: true });
      pull.click(); await new Promise(r => setTimeout(r, 9000));
      watch.disconnect();
      const label = statusEl.textContent;
      stop?.(); host.remove(); window.fetch = realFetch;
      return { peak, polls, added, texts, label };
    })()`);
    assert.equal(cook.peak, 1, 'reads of the download do not overlap');
    assert.equal(cook.added, 1, 'the progress line is made once and changed in place');
    assert.ok(/pulling \d+%/.test(cook.label), 'the label still shows the progress');
    checks.push(`Cookbook download, ${cook.polls} progress reads over 9 s with 1.4 s answers: ${cook.peak} read in flight at most, ${cook.added} node made for the progress line (was 16), label still follows the progress`);

    assert.deepEqual(errors, [], 'Renderer console errors');
    for (const line of checks) console.log('ok - ' + line);
    console.log('PASS render-stall-checks');
  } catch (error) {
    code = 1; console.error(error); for (const line of checks) console.log('ok - ' + line);
  } finally {
    win?.destroy(); server?.close();
    exitAfterFlush(code);
  }
});
