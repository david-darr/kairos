// Part 2, group g1: A02 (Kip, appearance and rendering) and A03 (Home).
// Run alone: node scripts/run-electron-test.cjs ui-smoke --g1-only
// (one section: --g1-section=theme|kip|chat|home|stress|bench). Not part of the default ui-smoke run.
// Every section runs even if an earlier one fails; failures are reported together at the end.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, navigate, capture, writes, reads, demoState, base, fixtures }) => {
  const only = (process.argv.find(a => a.startsWith('--g1-section=')) || '').split('=')[1] || '';
  const failures = [], bench = {};
  const section = async (name, fn) => {
    if (only && only !== name) return;
    const t0 = Date.now();
    try { await fn(); console.log(`g1 section ${name}: ok (${Date.now() - t0} ms)`); }
    catch (error) { failures.push(`[${name}] ${error.message.split('\nRenderer expression')[0]}`); console.log(`g1 section ${name}: FAILED ${error.message.split('\n')[0]}`); }
  };
  const soft = (ok, message) => { if (!ok) { failures.push('[soft] ' + message); console.log('g1 soft failure: ' + message); } };
  const stopAll = () => js(`Promise.all(['s1', 's2', 's3', 'g1-run', 'g1-run2', 'g1-working'].map(id => fetch('/api/chat/live/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: id }) }))).then(() => true)`);
  const view = () => js("document.getElementById('view-content').dataset.view");
  const appearance = patch => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(patch)}))`);
  const getAppearance = () => js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode, color: a.color, kip: a.kip, mascot: a.mascot, halftone: a.halftone }; })");
  const key = async (name, code) => {
    const send = type => win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
    await send('keyDown'); await send('keyUp');
  };
  const snapshot = {
    appearance: await getAppearance(),
    layout: await js("import('/static/js/layout.js').then(m => m.getLayout())"),
    empty: demoState.empty, quotas: demoState.quotas, isAdmin: demoState.isAdmin, tabs: demoState.tabs,
  };
  const restore = async () => {
    demoState.empty = snapshot.empty; demoState.quotas = snapshot.quotas; demoState.isAdmin = snapshot.isAdmin; demoState.tabs = snapshot.tabs;
    if (snapshot.quotas === undefined) delete demoState.quotas;
    if (snapshot.tabs === undefined) delete demoState.tabs;
    await stopAll().catch(() => {});
    delete demoState.liveHoldIds;
    await delay(300);
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
    await win.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {});
    win.setContentSize(1440, 900);
    await js(`window.__g1Stub = null; import('/static/js/layout.js').then(m => m.saveLayout(${JSON.stringify(snapshot.layout)}))`);
    await appearance(snapshot.appearance);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
  };

  // One page-level stub: GET responses can be replaced per path, so Home can be fed
  // any data without touching the shared fixtures. Cleared by window.__g1Stub = null.
  const installStub = () => js(`(() => {
    if (window.__g1Fetch) return true;
    window.__g1Fetch = window.fetch.bind(window);
    window.__g1Stub = null;
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      const method = (init?.method || input.method || 'GET').toUpperCase();
      const stub = window.__g1Stub;
      if (stub && method === 'GET' && stub[url.pathname] !== undefined) {
        const value = typeof stub[url.pathname] === 'function' ? await stub[url.pathname](url) : stub[url.pathname];
        return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return window.__g1Fetch(input, init);
    };
    return true;
  })()`);
  const refreshHome = async () => {
    await delay(1100);  // api.js shares identical GETs for 1 s; let the previous answers expire so the stub is read
    const before = reads.filter(r => r.path === '/api/home/week').length;
    await js("document.dispatchEvent(new CustomEvent('kairos:models-changed'))");
    for (let i = 0; i < 100 && reads.filter(r => r.path === '/api/home/week').length === before; i++) await delay(50);
    await delay(500);
  };
  const showEveryCard = () => js(`import('/static/js/layout.js').then(m => { const l = m.getLayout(); const ids = [...new Set([...m.HOME_SECTIONS.map(s => s.id), ...m.knownHomeCards().map(c => c.id)])]; l.home = ['activity', ...ids.filter(id => id !== 'activity')]; l.hiddenHome = [];  /* a moved card counts as your own arrangement, so the default is not re-applied */ m.saveLayout(l); })`);
  const homeReady = async () => {
    await delay(1100);  // as in refreshHome: demoState changes between sections must not meet a shared read
    await installStub();
    await navigate('home');
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
    await delay(900);
  };
  const contrast = (a, b) => {
    const lum = c => c.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  };
  const rgbOf = text => String(text).match(/[\d.]+/g).slice(0, 3).map(Number);

  await installStub();

  // =====================================================================
  // A02-4: light and dark themes (Color presets), auto does not exist
  // =====================================================================
  await section('theme', async () => {
    const presets = { Parchment: '#f3eadb', Linen: '#e9e4da', Stone: '#a7aca5', Clay: '#533c32', Plum: '#3c2943', Ocean: '#233447', Forest: '#23302e', Graphite: '#202127', Espresso: '#18130f' };
    await homeReady();
    const tokensBefore = await js("import('/static/js/mascot.js').then(m => ({ version: m.mascotThemeVersion(), stage: m.mascotTokens()['--m-stage'], body: m.mascotTokens()['--m-ink-body'] }))");
    const seen = {};
    for (const [name, color] of Object.entries(presets)) {
      await appearance({ mode: 'color', color });
      const result = await js(`(() => {
        const root = document.documentElement, s = n => root.style.getPropertyValue(n).trim();
        return { scheme: root.style.colorScheme, appearance: root.dataset.appearance, bg: s('--bg'), text: s('--text'), dim: s('--text-dim'), faint: s('--text-faint'),
          sidebar: s('--sidebar-bg'), sidebarText: s('--sidebar-text'), accent: s('--accent'),
          danger: s('--danger'), success: s('--success'), warn: s('--warn'),
          saved: JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith('jarvis:appearance:v1:')))) };
      })()`);
      const bg = rgbOf(result.bg);
      assert.equal(result.appearance, 'color', name);
      assert.equal(result.saved.color, color, name + ' is saved');
      const light = contrast(bg, [0, 0, 0]) > contrast(bg, [255, 255, 255]);
      assert.equal(result.scheme, light ? 'light' : 'dark', name + ' color-scheme follows the base');
      for (const token of ['text', 'dim', 'faint', 'accent', 'danger', 'success', 'warn']) {
        assert.ok(contrast(rgbOf(result[token]), bg) >= 4.5, `${name}: --${token} reads on its base (${contrast(rgbOf(result[token]), bg).toFixed(2)})`);
      }
      assert.ok(contrast(rgbOf(result.sidebarText), rgbOf(result.sidebar)) >= 4.5, name + ' sidebar text reads');
      seen[name] = { light, mascot: await js("import('/static/js/mascot.js').then(m => ({ version: m.mascotThemeVersion(), stage: m.mascotTokens()['--m-stage'], body: m.mascotTokens()['--m-ink-body'] }))") };
    }
    assert.ok(Object.values(seen).some(v => v.light) && Object.values(seen).some(v => !v.light), 'the presets include light and dark bases');
    assert.ok(seen.Graphite.mascot.version > tokensBefore.version, 'the mascot token cache is invalidated on a theme change');
    assert.notEqual(seen.Graphite.mascot.body, seen.Parchment.mascot.body, "Kip's ink body changes between a light and a dark theme");
    assert.ok(contrast(rgbOf(seen.Graphite.mascot.body), rgbOf(await js("getComputedStyle(document.documentElement).getPropertyValue('--bg')"))) >= 3, "Kip's ink body is visible on a dark base (graphics 3:1)");
    await appearance({ mode: 'color', color: presets.Parchment });
    assert.ok(contrast(rgbOf(await js("import('/static/js/mascot.js').then(m => m.mascotTokens()['--m-ink-body'])")), rgbOf(presets.Parchment.replace(/^#/, '').match(/../g).map(h => parseInt(h, 16)).join(','))) >= 3, "Kip's ink body is visible on a light base (graphics 3:1)");
    // Reload keeps the choice.
    await appearance({ mode: 'color', color: presets.Plum });
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    assert.deepEqual(await js("import('/static/js/appearance.js').then(m => [m.getAppearance().mode, m.getAppearance().color, document.documentElement.style.colorScheme])"), ['color', presets.Plum, 'dark'], 'a dark theme survives a reload');
    // Back to the default look removes every override.
    await appearance({ mode: 'default' });
    assert.equal(await js("document.documentElement.style.colorScheme + '|' + document.documentElement.style.getPropertyValue('--bg')"), '|', 'Default removes the inline theme');
    // There is no Auto: the OS dark preference does not change the default look.
    const before = await js("getComputedStyle(document.body).backgroundColor + '|' + getComputedStyle(document.documentElement).getPropertyValue('--bg')");
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await delay(400);
    const after = await js("getComputedStyle(document.body).backgroundColor + '|' + getComputedStyle(document.documentElement).getPropertyValue('--bg')");
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    bench.autoThemeExists = before !== after;
    assert.equal(before, after, 'no Auto theme exists: an OS dark preference leaves the Default look unchanged (2.2.0)');
    await restore();
  });

  // The existing Appearance suites (modes, pictures, tint, shader, effects, migration) only run in the full ui-smoke; run them here too.
  await section('appearance', async () => {
    await require('./appearance-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate });
    await require('./appearance-migration-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate });
    await restore();
  });

  // =====================================================================
  // A02-1/3: Kip style follows every placement
  // =====================================================================
  await section('kip', async () => {
    // 2026-12-18, Codex's Kip and bot looks (8d9acf40): Halftone is retired (kipStyle.js), so its small-size fallback to flat
    // is gone and every style draws as itself; the 2D styles checked here are Soft light (flat) and Pixel.
    const expected = (style) => style;
    const finishes = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(n => ({ finish: n.querySelector('svg.ajar')?.dataset.finish, px: Math.round(n.getBoundingClientRect().width), shown: getComputedStyle(n).display !== 'none' }))`);
    await appearance({ mascot: true, kip: 'flat' });
    await homeReady();
    for (const style of ['flat', 'pixel']) {
      await appearance({ kip: style });
      await delay(450);
      // Home draws no Kip (its hero card is gone, 2026-11-17); the sidebar's logo mark is Kip, drawn flat whatever the style.
      assert.equal(await js("document.querySelectorAll('.dashboard-mascot').length"), 0, 'Home has no hero Kip');
      // The notch builds Kairos's Kip from KAIROS_SPEC; any size follows the root style.
      const notch = await js(`import('/static/js/mascot.js').then(async m => {
        const face = m.createMascot({ state: 'idle', size: 56, spec: m.KAIROS_SPEC }); face.id = 'g1-notch'; document.body.append(face);
        await new Promise(r => setTimeout(r, 120));
        const out = { finish: face.querySelector('svg.ajar')?.dataset.finish }; face.remove(); return out; })`);
      assert.equal(notch.finish, expected(style, 56), `a notch-style Kip is ${style}`);
      // Appearance panel preview and Home agree.
      assert.equal(await js('document.documentElement.dataset.kip'), style);
    }
    // Hidden: the same spots drop Kip and Show Kip appears.
    await appearance({ kip: 'hidden' });
    await delay(200);
    assert.equal(await js("document.documentElement.dataset.mascot"), 'off');
    // Empty states and the agents' own faces.
    await appearance({ kip: 'pixel' });
    demoState.empty = true;
    await navigate('tasks');
    await waitFor("!!document.querySelector('.empty-state-mascot kairos-mascot svg')");
    const empty = (await finishes('.empty-state-mascot kairos-mascot'))[0];
    assert.equal(empty.finish, expected('pixel', empty.px), 'the empty state Kip follows the style');
    demoState.empty = false;
    // A bot's page now lives in Bots mode: its header carries the live Kip, the sidebar row a static face.
    demoState.botsLive = true; demoState.botsAttention = { items: [], feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] };
    await navigate('agents', { agentId: 'a1' });
    // 2026-12-23: the 2.4.0 Bots pages are on by default; the live Kip is in the page's head, the still face in the Bots list.
    await waitFor("!!document.querySelector('.bv-face kairos-mascot svg.ajar') && !!document.querySelector('.bl-bot[data-agent-id=\"a1\"] .bl-face img')");
    const bot = async () => js("document.querySelector('.bv-face kairos-mascot svg.ajar').dataset.finish + '|' + document.querySelector('.bl-bot[data-agent-id=\"a1\"] .bl-face img').src.length");
    const botPixel = await bot();
    await appearance({ kip: 'flat' }); await delay(300);
    const botFlat = await bot();
    await appearance({ kip: 'hidden' }); await delay(300);
    assert.equal(await bot(), botFlat, 'a bot keeps its own face when Kip is hidden');
    assert.equal(botFlat, botPixel, 'a bot keeps its own face across Kip styles');
    assert.equal(await js("[...document.querySelectorAll('.bv-face kairos-mascot, .bl-bot[data-agent-id=\"a1\"] .bl-face img')].filter(n => getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0).length === 2"), true, 'bot faces stay visible with Kip hidden');
    await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
    delete demoState.botsLive; delete demoState.botsAttention;
    // The call screen shows the bot (not Kip) and does not depend on the style.
    assert.ok(await js("import('/static/js/agentCall.js').then(m => typeof m === 'object')"), 'the call module loads');
    await restore();
  });

  // =====================================================================
  // A02-2/3: Kip tracks real chat runs; Stop clears; two chats never overwrite
  // =====================================================================
  await section('chat', async () => {
    const marker = (sessionId) => js(`(() => { const n = [...document.querySelectorAll('.chat-activity')].at(-1); return n ? { state: n.dataset.state, kip: n.querySelector('.chat-activity-marker kairos-mascot')?.getAttribute('state'), label: n.querySelector('.chat-activity-label')?.textContent } : null; })()`);
    const rowKip = id => js(`(() => { const row = document.querySelector('.session-item[data-session-id="${id}"]'); const k = row?.querySelector('.rd-conversation-state kairos-mascot'); return k ? k.getAttribute('state') : null; })()`);
    const send = async (id, text) => {
      await navigate('chat', { sessionId: id });
      await waitFor("!!document.querySelector('#chat-input') && document.querySelector('#chat-main')");
      await delay(500);
      await js(`document.querySelector('#chat-input').value = ${JSON.stringify(text)}; document.querySelector('#chat-input').dispatchEvent(new Event('input')); document.querySelector('#chat-send').click()`);
      await waitFor("!!document.querySelector('.chat-activity')");
    };
    await appearance({ mascot: true, kip: 'pixel' });
    demoState.liveHoldIds = ['s1', 's2'];
    await send('s1', 'First chat');
    await waitFor("document.querySelector('.chat-activity')?.dataset.state === 'waiting'");
    assert.equal((await marker()).kip, 'thinking', 's1 shows thinking while it runs');
    await send('s2', 'Second chat');
    await waitFor("[...document.querySelectorAll('.chat-activity')].at(-1)?.dataset.state === 'waiting'");
    assert.equal((await marker()).kip, 'thinking', 's2 shows thinking');
    // The conversation list gives each running chat its own Kip.
    await waitFor("!!document.querySelector('.session-item[data-session-id=\"s1\"] .rd-conversation-state kairos-mascot')");
    assert.equal(await rowKip('s1'), 'thinking'); assert.equal(await rowKip('s2'), 'thinking');
    assert.equal(await rowKip('s3'), null, 'an idle chat has no Kip');
    // Desktop redesign: the sidebar's Active list shows both running chats.
    await waitFor("!!document.querySelector('#nav .rd-chats-active .rd-chat-row[data-session-id=\"s1\"] .rd-chat-dot.is-running') && !!document.querySelector('#nav .rd-chats-active .rd-chat-row[data-session-id=\"s2\"] .rd-chat-dot.is-running')");
    // Stop s1 from its own composer: only s1 clears.
    await navigate('chat', { sessionId: 's1' }); await delay(600);
    await waitFor("document.querySelector('#chat-send')?.dataset.mode === 'stop'");
    const stops = writes.length;
    await js("document.querySelector('#chat-send').click()");
    await waitFor("!!document.querySelector('.msg-stopped')");
    assert.ok(writes.slice(stops).some(w => w.path === '/api/chat/live/stop' && JSON.parse(w.body).session_id === 's1'), 'Stop calls the stop endpoint for this chat');
    const stopped = await marker();
    assert.equal(stopped.state, 'stopped'); assert.equal(stopped.kip, 'idle', 'a stopped turn drops the thinking Kip');
    soft(stopped.label && stopped.label !== 'undefined', `BUG chatActivity.js:38: the stopped status label is empty (got ${JSON.stringify(stopped.label)})`);
    assert.notEqual(await js("document.querySelector('#chat-send').dataset.mode"), 'stop', 'the composer leaves stop mode');
    await waitFor("!document.querySelector('.session-item[data-session-id=\"s1\"] .rd-conversation-state kairos-mascot')");
    await waitFor("!document.querySelector('#nav .rd-chats-active .rd-chat-row[data-session-id=\"s1\"]')");
    assert.equal(await rowKip('s2'), 'thinking', 'stopping s1 does not touch s2');
    // s2 is still thinking when reopened.
    await navigate('chat', { sessionId: 's2' }); await delay(600);
    assert.equal((await marker()).kip, 'thinking', 's2 still thinks after s1 stopped');
    await js("fetch('/api/chat/live/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 's2' }) })");
    await waitFor("!document.querySelector('.session-item[data-session-id=\"s2\"] .rd-conversation-state kairos-mascot')");
    assert.equal(await js("document.querySelectorAll('.rd-conversation-state kairos-mascot').length"), 0, 'no stale Kip in the list after both stop');
    // A reload shows no stale activity for stopped turns.
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    await navigate('chat', { sessionId: 's1' }); await delay(700);
    assert.equal(await js("document.querySelectorAll('.chat-activity-marker kairos-mascot[state=thinking]').length"), 0, 'a reload does not resurrect a stopped turn');
    // A finished turn shows success once, then settles to idle.
    delete demoState.liveHoldIds;
    await send('s3', 'Finish quickly');
    await waitFor("[...document.querySelectorAll('.chat-activity')].at(-1)?.dataset.state === 'done'");
    await waitFor("[...document.querySelectorAll('.chat-activity-marker kairos-mascot')].at(-1)?.getAttribute('state') === 'success' || [...document.querySelectorAll('.chat-activity-marker kairos-mascot')].at(-1)?.getAttribute('state') === 'idle'");
    await waitFor("[...document.querySelectorAll('.chat-activity-marker kairos-mascot')].at(-1)?.getAttribute('state') === 'idle'", 6000);
    // A held run at the same time as a quick one: the quick one finishes while the held one keeps thinking.
    demoState.liveHoldIds = ['s1'];
    await send('s1', 'Hold me');
    await waitFor("[...document.querySelectorAll('.chat-activity')].at(-1)?.dataset.state === 'waiting'");
    await send('s2', 'Finish me');
    await waitFor("[...document.querySelectorAll('.chat-activity')].at(-1)?.dataset.state === 'done'");
    assert.equal(await rowKip('s1'), 'thinking', 'a chat finishing leaves the other chat thinking');
    await js("fetch('/api/chat/live/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 's1' }) })");
    await restore();
  });


  // =====================================================================
  // A02-3/5/6: animation makes no model calls, reduced motion informs, many instances stay stable
  // =====================================================================
  await section('stress', async () => {
    await appearance({ mascot: true, kip: 'pixel' });
    await homeReady();
    // Home no longer carries a Kip, so the check brings its own (a labelled one, so its state is also written down).
    await js(`import('/static/js/mascot.js').then(m => { const k = m.createMascot({ state: 'idle', size: 64, decorative: false }); k.id = 'g1-kip'; k.style.cssText = 'position:fixed;left:20px;top:80px;z-index:9999'; document.body.append(k); return true; })`);
    await delay(300);
    // Animation alone: cycle every state and style for 3 seconds; nothing is sent.
    const w0 = writes.length, r0 = reads.length;
    await js(`(async () => {
      const k = document.querySelector('#g1-kip');
      for (const s of ['thinking', 'listening', 'speaking', 'success', 'needs', 'error', 'sleeping', 'idle']) { k.setAttribute('state', s); await new Promise(r => setTimeout(r, 300)); }
    })()`);
    const modelCalls = reads.slice(r0).filter(r => /chat|complet|stream|agents\/.*run/.test(r.path));
    assert.equal(writes.length - w0, 0, 'animating Kip sends nothing');
    assert.deepEqual(modelCalls, [], 'animating Kip reads no chat or model route');
    // Reduced motion: still informative (each state has a distinct still drawing) and nothing runs.
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const distinct = await js(`(async () => {
      await new Promise(r => setTimeout(r, 300));
      const k = document.querySelector('#g1-kip'), out = {};
      for (const s of ['idle', 'thinking', 'listening', 'speaking', 'success', 'needs', 'error', 'sleeping']) {
        k.setAttribute('state', s); await new Promise(r => setTimeout(r, 80));
        out[s] = { svg: k.querySelector('svg.ajar')?.outerHTML.length, name: k.getAttribute('aria-label') || k.closest('[aria-label]')?.getAttribute('aria-label'),
          running: document.getAnimations().filter(a => a.effect?.target?.closest?.('kairos-mascot') && a.playState === 'running').length };
      }
      return out;
    })()`);
    for (const [state, info] of Object.entries(distinct)) assert.equal(info.running, 0, `${state}: nothing runs under reduced motion`);
    assert.ok(new Set(Object.values(distinct).map(i => i.svg)).size >= 4, 'reduced motion still draws distinct poses, not one frozen face');
    assert.match(await js("document.querySelector('#g1-kip').getAttribute('aria-label')"), /^Kip, /, 'the state is also written down for assistive tech');
    await js("document.querySelector('#g1-kip').remove(); true");
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    // Many instances: stable layout, every svg drawn, no overflow.
    const layout = await js(`(async () => {
      const host = document.createElement('div');
      host.id = 'g1-many'; host.style.cssText = 'position:fixed;inset:60px 20px auto 20px;display:flex;flex-wrap:wrap;gap:6px;z-index:9999;background:var(--bg)';
      document.body.append(host);
      const m = await import('/static/js/mascot.js');
      const states = ['idle', 'thinking', 'listening', 'speaking', 'success', 'needs', 'error', 'sleeping'];
      for (let i = 0; i < 96; i++) host.append(m.createMascot({ state: states[i % 8], size: [22, 28, 40, 56][i % 4], decorative: true }));
      await new Promise(r => setTimeout(r, 700));
      const first = host.getBoundingClientRect(), kids = [...host.children].map(n => { const r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; });
      await new Promise(r => setTimeout(r, 900));
      const second = host.getBoundingClientRect(), kids2 = [...host.children].map(n => { const r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; });
      const out = { drawn: [...host.children].filter(n => n.querySelector('svg.ajar')).length, count: host.children.length,
        stable: JSON.stringify(kids) === JSON.stringify(kids2) && first.height === second.height, overflow: host.scrollWidth > host.clientWidth + 1,
        offsets: kids.filter(([x, y, w, h], i) => w !== [22, 28, 40, 56][i % 4] || h !== w).length };
      host.remove(); return out;
    })()`);
    assert.equal(layout.drawn, layout.count, 'every one of 96 Kips is drawn');
    assert.ok(layout.stable, 'many animated Kips never move each other');
    assert.equal(layout.overflow, false); assert.equal(layout.offsets, 0, 'each Kip keeps its requested square size');
    await restore();
  });

  // =====================================================================
  // Benchmarks (numbers only; targets are proposed in the report)
  // =====================================================================
  await section('bench', async () => {
    await appearance({ mascot: true, kip: 'flat', halftone: true });  // Kip's Halftone retired (8d9acf40, 2026-12-18)
    // First render and request waterfall.
    const r0 = reads.length;
    await win.loadURL(base);
    const t0 = Date.now();
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton') && document.querySelectorAll('.nc-grid > .nc-card').length > 0", 20000);
    bench.homeFirstRenderMs = Date.now() - t0;
    await delay(1200);
    const homeReads = reads.slice(r0);
    bench.homeApiReadsFirstRender = homeReads.length;
    bench.homeApiPaths = [...new Set(homeReads.map(r => r.path))].length;
    bench.homeDuplicateReads = homeReads.length - bench.homeApiPaths;
    // E3 regression bounds (before: 42 reads, 16 duplicates; after: 26 reads, 0 duplicates).
    const repeated = Object.entries(homeReads.reduce((m, r) => (m[r.path] = (m[r.path] || 0) + 1, m), {})).filter(([, n]) => n > 1);
    assert.ok(bench.homeDuplicateReads < 5, 'Home first load repeats fewer than 5 reads: ' + JSON.stringify(repeated));
    assert.ok(bench.homeApiReadsFirstRender <= 32, `Home first load is at most 32 reads, got ${bench.homeApiReadsFirstRender}: ` + homeReads.map(r => r.path).join(' '));
    // Frame times per Kip style and instance count (offscreen window; compare runs, not absolute numbers).
    const frames = (ms) => js(`new Promise(resolve => { const t = []; let last = performance.now(); const end = last + ${ms};
      const tick = now => { t.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else { t.shift(); t.sort((a, b) => a - b);
        resolve({ frames: t.length, p50: +t[Math.floor(t.length * .5)].toFixed(1), p95: +t[Math.floor(t.length * .95)].toFixed(1), over50: t.filter(x => x > 50).length }); } };
      requestAnimationFrame(tick); })`);
    for (const style of ['hidden', 'flat', 'pixel']) {
      await appearance({ kip: style }); await delay(500);
      bench['frames_home_kip_' + style] = await frames(2000);
    }
    await appearance({ kip: 'pixel' });
    for (const count of [12, 48]) {
      await js(`(async () => { const host = document.createElement('div'); host.id = 'g1-bench'; host.style.cssText = 'position:fixed;inset:60px 20px auto 20px;display:flex;flex-wrap:wrap;gap:4px;z-index:9999';
        document.body.append(host); const m = await import('/static/js/mascot.js'); const s = ['idle', 'thinking', 'listening', 'speaking', 'needs', 'sleeping'];
        for (let i = 0; i < ${count}; i++) host.append(m.createMascot({ state: s[i % 6], size: 32, decorative: true })); await new Promise(r => setTimeout(r, 500)); })()`);
      bench['frames_mascots_' + count] = await frames(2000);
      await js("document.getElementById('g1-bench').remove()");
    }
    for (const effect of ['dithered', 'ascii', 'numbers', 'binary']) {
      await appearance({ backgroundEffect: effect, mode: 'default', halftone: true }); await delay(600);
      bench['frames_effect_' + effect] = await frames(2000);
    }
    console.log('G1 BENCH ' + JSON.stringify(bench));
    await restore();
  });

  await restore();
  assert.deepEqual(failures, [], 'g1 failures:\n' + failures.join('\n'));
  return bench;
};
