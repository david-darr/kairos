// The shell chrome round (2026-11-24): the top bar is gone and the page starts at the top of the window, the Windows
// buttons sit on the page's own background, Bots shows the shared halftone backdrop, and Browse lives in the normal
// Kairos sidebar. Run by ui-smoke behind --chrome-shell-only:
//   node scripts/run-electron-test.cjs ui-smoke --chrome-shell-only
// ui-smoke's window is the web client, so the page is told it is the desktop app the way the desktop's preload would:
// the electron-shell class (what app.js sets when window.jarvis.browser exists) and a stand-in setTitleBar that records
// what the page asks the window buttons to look like. --chrome-stage=before only takes the pictures (it is how the
// "before" set was made from the old code); the default stage asserts and takes the "after" set.
const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');
const shell = require('./shell-support.cjs');

// Browse in its own window, whose preload is the stand-in desktop bridge (fixtures/browse-bridge-stub.cjs), as
// browse-ui-checks.cjs does: pictures of the sidebar and the page in Night and Parchment, with the page asked for
// the window's top-right corner. Returns the page box the native view would be given.
async function browsePictures({ base, output, fs, stage, checking }) {
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, partition: 'chrome-shell-browse',
      preload: path.join(__dirname, 'fixtures', 'browse-bridge-stub.cjs') } });
  const run = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const until = async (condition, timeout = 10000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (await run(`return !!(${condition});`)) return;
    throw new Error('Timed out waiting for ' + condition);
  };
  const shot = async name => { await new Promise(r => setTimeout(r, 400)); fs.writeFileSync(path.join(output, `chrome-${stage}-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const boxes = {};
  try {
    await win.loadURL(base);
    await until("document.querySelector('#app-switcher')");
    await run(`return ${shell.pickApp('browse')};`);
    await until("document.querySelector('.browse-side') && document.querySelector('.browse-tab')");
    for (const [mode, name] of [['night', 'night'], ['default', 'parchment']]) {
      await run(`return import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)}, solidChrome: false }));`);
      await new Promise(r => setTimeout(r, 700));
      await run("if (!document.querySelector('.browse-home-search-input')) document.querySelector('.browse-top [aria-label=\"Home\"]').click();");
      await until("document.querySelector('.browse-home .browse-dial-open')");
      await new Promise(r => setTimeout(r, 700));
      await shot(`${name}-browse-home`);
      // A page open in a tab: the stand-in's native view is only a box, so the page area is the white panel.
      await run("const a = document.querySelector('.browse-address'); a.focus(); a.value = 'example.com'; a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));");
      await until("document.querySelector('.browse-tab.active .browse-tab-title')?.textContent === 'example.com page'");
      await shot(`${name}-browse-page`);
      boxes[name] = await run("const r = document.querySelector('.browse-viewport').getBoundingClientRect(), p = document.querySelector('.browse-page').getBoundingClientRect(); return { viewport: [r.left, r.top, r.right, r.bottom].map(Math.round), page: [p.left, p.top, p.right, p.bottom].map(Math.round) };");
      // Collapsed: the rail (the old build had its own 52px rail; the new one is the app's 64px rail).
      const toggle = await run("return !!document.getElementById('sidebar-toggle') && getComputedStyle(document.getElementById('sidebar') || document.body).display !== 'none';");
      await run(toggle ? "document.getElementById('sidebar-toggle').click();" : "document.querySelector('.browse-top [aria-label=\"Collapse sidebar\"]').click();");
      await new Promise(r => setTimeout(r, 900));
      await shot(`${name}-browse-rail`);
      await run(toggle ? "document.getElementById('sidebar-toggle').click();" : "document.querySelector('.browse-rail [aria-label=\"Show sidebar\"]').click();");
      await new Promise(r => setTimeout(r, 900));
    }
  } finally { win.destroy(); }
  return boxes;
}

module.exports = async ({ js, win, waitFor, delay, navigate, capture, demoState, output, base, fs }) => {
  const stage = (process.argv.find(arg => arg.startsWith('--chrome-stage=')) || '--chrome-stage=after').slice('--chrome-stage='.length);
  const checking = stage !== 'before';
  const label = name => `chrome-${stage}-${name}`;
  win.setContentSize(1440, 900); await delay(400);
  await js("localStorage.removeItem('jarvis:sidebar-collapsed'); document.documentElement.classList.remove('sidebar-collapsed'); true");
  // The desktop app's bridge, as far as the page's chrome is concerned.
  await js(`(() => {
    document.documentElement.classList.add('electron-shell');
    window.__titleBar = [];
    window.jarvis = Object.assign(window.jarvis || {}, { setTitleBar: (...args) => { window.__titleBar.push(args); } });
    return true; })()`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)}, solidChrome: false }))`);
  const titleBar = () => js('window.__titleBar.at(-1)');
  const call = (path, method, body) => js(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const notes = [], symbols = {}, problems = [];

  // What reaches the window buttons' corner (the right 148 px of the top bar's band, --window-buttons-h: 40 px since 2026-12-09):
  // any visible control that overlaps it.
  const underButtons = () => js(`(() => {
    const band = (d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--window-buttons-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i'));
    const zone = { left: innerWidth - 148, right: innerWidth, top: 0, bottom: band };
    const hits = [...document.querySelectorAll('#view-content :is(button, a, input, select, textarea, [role=button], h1, h2, h3)')].filter(n => {
      if (!n.getClientRects().length || getComputedStyle(n).visibility === 'hidden') return false;
      const r = n.getBoundingClientRect();
      // A control that something else covers (a drawer over the chat header) cannot be clicked under the buttons either.
      const top = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, zone.left + 1), innerWidth - 1), Math.max(Math.min(r.top + r.height / 2, zone.bottom - 1), 1));
      if (top && !n.contains(top) && !top.contains(n)) return false;
      return r.width > 0 && r.height > 0 && r.right > zone.left && r.left < zone.right && r.bottom > zone.top && r.top < zone.bottom;
    });
    const name = n => (n.id ? '#' + n.id : n.tagName.toLowerCase()) + '.' + String(n.className).split(' ')[0];
    const pad = getComputedStyle(document.getElementById('view-content')).paddingTop;
    return hits.map(n => [name(n) + '@' + Math.round(n.getBoundingClientRect().top) + ' (view padding ' + pad + ')', ...[n.parentElement, n.parentElement?.parentElement, n.parentElement?.parentElement?.parentElement].filter(Boolean).map(name)].join(' < '));
  })()`);

  for (const mode of ['night', 'default']) {
    const name = mode === 'night' ? 'night' : 'parchment';
    await look(mode); await delay(500);
    // -- Kairos pages -----------------------------------------------------------------------------------------------
    for (const [tab, wait] of [['home', "!!document.querySelector('.nc-cards')"], ['library', "!!document.querySelector('#view-content .library-view, #view-content .view-header, #view-content .lib-page, #view-content *')"], ['tasks', "!!document.querySelector('#view-content .view-header, #view-content h2, #view-content *')"], ['calendar', "!!document.querySelector('#view-content *')"], ['notes', "!!document.querySelector('#view-content .view-header, #view-content h2')"], ['email', "!!document.querySelector('#view-content *')"], ['tool-store', "!!document.querySelector('#view-content *')"], ['cookbook', "!!document.querySelector('#view-content *')"]]) {
      await navigate(tab); await waitFor(wait); await delay(500);
      await capture(label(`${name}-${tab}`));
      if (tab === 'home') {
        // A development copy says so in the sidebar's header (app.js buildSidebar adds this badge from /api/auth/status).
        await js("document.querySelector('#brand .rd-brand-name').append(Object.assign(document.createElement('span'), { className: 'instance-badge', textContent: 'DEV' })); true");
        await capture(label(`${name}-dev-badge`));
        if (checking) {
          const badge = await js("(() => { const b = document.querySelector('#brand .instance-badge').getBoundingClientRect(), s = document.getElementById('sidebar').getBoundingClientRect(); return b.width > 0 && b.left >= s.left && b.right <= s.right && b.top >= s.top; })()");
          assert.equal(badge, true, `${name}: the dev badge sits inside the sidebar's header`);
        }
        await js("document.querySelector('#brand .instance-badge').remove(); true");
      }
      if (checking) {
        assert.equal(await js("!!document.getElementById('titlebar')"), false, `${tab}: there is no top bar element`);
        assert.equal(await js("document.getElementById('app').getBoundingClientRect().top"), 0, `${tab}: the page starts at the top of the window`);
        assert.equal(await js("document.getElementById('titlebar-tab')"), null, `${tab}: no page name is drawn`);
        const hits = await underButtons();
        if (hits.length) problems.push(`${name} ${tab}: ${JSON.stringify(hits)}`);
      }
    }
    if (checking) {
      // The window buttons follow the page (electron/main.js draws a clear overlay whatever the page asks, so the buttons sit on
      // the page's own background): the page reports its ground and its symbol colour, and only the symbols change by look.
      const asked = await titleBar();
      assert.equal(asked[0], mode === 'night' ? '#1b1612' : '#f3eadb', `${name}: the window's ground is the page's own background`);
      assert.match(asked[1], /^#[0-9a-f]{6}$/i, `${name}: and a symbol colour`);
      symbols[mode] = asked[1];
      // The strip along the top edge drags the window; what reaches into it stays clickable.
      const edge = await js(`(() => { const s = document.getElementById('window-drag'), r = s.getBoundingClientRect(), region = id => getComputedStyle(document.querySelector(id)).webkitAppRegion;
        return { strip: [Math.round(r.top), Math.round(r.height), getComputedStyle(s).webkitAppRegion, getComputedStyle(s).backgroundColor], controls: ['#app-switcher', '#sidebar-toggle', '#sidebar .sidebar-user-card', '#rd-search'].map(region) }; })()`);
      assert.deepEqual(edge.strip, [0, 40, 'drag', 'rgba(0, 0, 0, 0)'], `${name}: a clear 40px drag strip (the top bar's band) along the top edge`);
      assert.deepEqual(edge.controls, ['no-drag', 'no-drag', 'no-drag', 'no-drag'], `${name}: the logo, the collapse button, the profile and Search are no-drag`);
    }

    // -- Chat side panes (Files, Browser, Computer ...): the column at 1101px and up, the drawer from 769 to 1100px -----------------
    await navigate('home'); await waitFor("!!document.querySelector('.chat-pane-toolbar .chat-pane-icon')");
    for (const [width, kind] of [[1440, 'column'], [1000, 'drawer']]) {
      win.setContentSize(width, 800); await delay(500);
      for (const label_ of ['Files', 'Browser', 'Computer']) {
        const opened = await js(`(() => { const b = document.querySelector('.chat-pane-toolbar .chat-pane-icon[aria-label=${JSON.stringify(label_)}]'); if (!b || b.hidden) return false; if (b.getAttribute('aria-pressed') !== 'true') b.click(); return true; })()`);
        if (!opened) continue;
        await delay(700);
      }
      await capture(label(`${name}-chat-panes-${kind}`));
      if (checking) {
        const shown = await js("document.querySelectorAll('.chat-stacked-pane:not([hidden]), .artifact-panel:not([hidden])').length");
        assert.ok(shown > 0, `${name}: a chat side pane is open at ${width}px`);
        const hits = await underButtons();
        if (hits.length) problems.push(`${name} chat panes at ${width}px: ${JSON.stringify(hits)}`);
      }
      await js("document.querySelectorAll('.chat-pane-toolbar .chat-pane-icon[aria-pressed=true]').forEach(b => b.click()); true"); await delay(400);
    }
    win.setContentSize(1440, 900); await delay(400);

    // -- Bots --------------------------------------------------------------------------------------------------------
    demoState.botsLive = true;
    await win.loadURL(await js('location.origin')); await waitFor("!!document.querySelector('.nc-cards')");
    await js(`document.documentElement.classList.add('electron-shell'); window.__titleBar = []; window.jarvis = Object.assign(window.jarvis || {}, { setTitleBar: (...args) => { window.__titleBar.push(args); } }); true`);
    await look(mode); await delay(400);
    await js("localStorage.removeItem('kairos:app-mode'); localStorage.removeItem('kairos:bots-interface'); localStorage.removeItem('kairos:bots-last-bot'); true");
    // The pages as drawn (host feature bots_redesign, on since 2026-12-23), as a person gets there: the Bots row opens the list over
    // Home, the list's Home row opens Bots home.
    await js(shell.enterBots);
    await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-home')");
    await delay(600); await capture(label(`${name}-bots24-list`));
    if (checking) assert.equal(await js("document.getElementById('view-content').dataset.view"), 'home', `${name}: the Bots row opens its list and stays on the page`);
    await js("document.querySelector('#rd-bots-popout .bl-home').click()");
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bb-page .bb-tile')");
    const drawn = async page => {
      await delay(700); await capture(label(`${name}-bots24-${page}`));
      if (!checking) return;
      const hits = await underButtons();
      if (hits.length) problems.push(`${name} drawn bots ${page}: ${JSON.stringify(hits)}`);
      assert.equal(await js("getComputedStyle(document.querySelector('#view-content')).backgroundColor"), 'rgba(0, 0, 0, 0)', `${page} as drawn (${name}) paints no page colour over the shared backdrop`);
      assert.equal(await js("!!document.querySelector('.kairos-redesign-backdrop') && getComputedStyle(document.querySelector('.kairos-redesign-backdrop')).display !== 'none'"), true, `${page} as drawn (${name}) shows the shared backdrop`);
    };
    await drawn('home');
    for (const [page, options, ready] of [['botsShell', { agentId: 'a1' }, '.bots-shell.bv-chat .bots-composer, .bots-shell.bv-chat #chat-input'], ['botsInbox', {}, '#view-content .bv-rest'],
      ['botsMake', {}, '#view-content .bv-make'], ['botsSettings', {}, '#view-content [data-pref]'], ['botsAutomations', {}, '#view-content *'], ['botsTeamMap', {}, '#view-content *']]) {
      await navigate(page, options);
      await waitFor(`document.getElementById('view-content').dataset.view === ${JSON.stringify(page)} && !!document.querySelector(${JSON.stringify(ready)})`);
      await drawn(page);
    }
    // The pages from before, which the steps below read (the drawn ones have the checks above and the bots-*24 checks).
    const askBotsPages = () => js("import('/static/js/botsRedesign.js').then(m => { m.forgetBotsRedesign(); return m.botsRedesignReady(); })");
    const priorFeatures = demoState.hostFeatures;
    await js("import('/static/js/botsPopout.js').then(m => { m.closeBotsPopout(false); localStorage.removeItem('kairos:bots-popout-keep-open'); return true; })");
    await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos' && !!document.querySelector('.nc-cards')");
    demoState.hostFeatures = { ...(priorFeatures || {}), bots_redesign: false };
    assert.equal(await askBotsPages(), false, `${name}: the pages from before are on for these steps`);
    await js(shell.enterBots);
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-home .bots-grid')");
    await delay(600); await capture(label(`${name}-bots-home`));
    if (checking) {
      const homeHits = await underButtons();
      if (homeHits.length) problems.push(`${name} bots home: ${JSON.stringify(homeHits)}`);
      const painted = await js(`(() => { const out = {}; for (const sel of ['#view-content', '.bots-home-view', '.bots-shell']) { const n = document.querySelector(sel); if (n) out[sel] = getComputedStyle(n).backgroundColor; } return out; })()`);
      assert.equal(painted['#view-content'], 'rgba(0, 0, 0, 0)', `Bots home (${name}) paints no page colour over the shared backdrop`);
      assert.equal(await js("!!document.querySelector('.kairos-redesign-backdrop') && getComputedStyle(document.querySelector('.kairos-redesign-backdrop')).display !== 'none'"), true, `Bots (${name}) shows the shared backdrop`);
    }
    await navigate('botsShell', { agentId: 'a1' });
    await waitFor("!!document.querySelector('.bots-shell')"); await delay(900); await capture(label(`${name}-bots-page`));
    if (checking) {
      assert.equal(await js("getComputedStyle(document.querySelector('#view-content')).backgroundColor"), 'rgba(0, 0, 0, 0)', `a bot's page (${name}) paints no page colour`);
      assert.equal(await js("getComputedStyle(document.querySelector('.bots-shell')).backgroundColor"), 'rgba(0, 0, 0, 0)', `the bot shell (${name}) is clear`);
      const hits = await underButtons();
      if (hits.length) problems.push(`${name} bot page: ${JSON.stringify(hits)}`);
    }
    // The bot's workbench (its computer) is a column at the right edge: its header, tabs and Close start below the buttons.
    demoState.botsWorkbench = { bots: {}, profiles: [], settings: { max_running: 2, idle_minutes: 10 }, counter: 0, log: [] };
    await js("import('/static/js/botsWorkbenchHost.js').then(m => m.openWorkbench('a1', { tab: 'computer' })).then(() => true)");
    await waitFor("!!document.querySelector('.bots-workbench-header button')", 8000);
    await delay(600); await capture(label(`${name}-bots-workbench`));
    if (checking) {
      const hits = await underButtons();
      if (hits.length) problems.push(`${name} bots workbench: ${JSON.stringify(hits)}`);
      const topbar = await js("(() => { const t = document.querySelector('.bots-topbar'); return t ? getComputedStyle(t).paddingRight : null; })()");
      if (topbar !== '0px') problems.push(`${name}: the top bar keeps ${topbar} reserved while the workbench owns the corner`);
    }
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true"); await delay(500);
    // Inbox (the attention drawer), Create (the new-bot sheet) and the settings panel.
    try {
      await js("import('/static/js/botsAttentionHost.js').then(async host => { host.mountAttentionHost({ notify: false }); host.openAttention('inbox', {}); return true; })");
      await delay(900); await capture(label(`${name}-bots-inbox`));
      if (checking) {
        const close = await js("(() => { const b = document.querySelector('.bots-attn [aria-label=Close]')?.getBoundingClientRect(); return b ? [Math.round(b.top), Math.round(b.right)] : null; })()");
        assert.ok(close && close[0] >= 40, `the Inbox drawer's Close is below the window buttons: ${JSON.stringify(close)}`);
      }
      await js("document.querySelector('.bots-attn [aria-label=Close]')?.click(); true"); await delay(700);
    } catch (error) { throw error; }
    try {
      await js("document.querySelector('.bots-hero-more')?.click(); true"); await delay(500);
      await js("[...document.querySelectorAll('.bots-menu .bots-menu-row')].find(n => n.textContent.includes('All settings'))?.click(); true");
      await delay(1200); await capture(label(`${name}-bots-settings`));
      if (checking) {
        const high = await js("[...document.querySelectorAll('.bots-panel-aside button')].filter(n => n.getClientRects().length && n.getBoundingClientRect().top < 40).length");
        assert.equal(high, 0, `${name}: no button of the settings panel sits in the window buttons' band`);
        assert.ok(await js("!!document.querySelector('.bots-panel-aside')"), `${name}: the settings panel is open`);
      }
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true"); await delay(400);
    } catch (error) { throw error; }
    try {
      await navigate('botsHome'); await waitFor("!!document.querySelector('.bots-home .bots-grid')");
      await js("[...document.querySelectorAll('.bots-home-actions .bots-btn, .bots-new-card')].find(n => /new bot|make a bot|create/i.test(n.textContent))?.click(); true");
      await delay(1200); await capture(label(`${name}-bots-create`));
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true"); await delay(400);
    } catch (error) { throw error; }
    // Bots Automations: a page with its own header.
    try {
      await navigate('botsAutomations'); await waitFor("!!document.querySelector('.bots-auto')", 8000);
      await delay(900); await capture(label(`${name}-bots-automations`));
      if (checking) { const hits = await underButtons(); if (hits.length) problems.push(`${name} bots automations: ${JSON.stringify(hits)}`); }
    } catch (error) { throw error; }
    if (priorFeatures === undefined) delete demoState.hostFeatures; else demoState.hostFeatures = priorFeatures;
    assert.equal(await askBotsPages(), true, `${name}: the drawn Bots pages are back`);
    delete demoState.botsLive; delete demoState.botsCore;
    // Forge keeps its own page (its home, then a session): the same window-button clearance applies.
    try {
      await js(shell.switchMode('forge'));
      await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('#view-content *')");
      await delay(1200); await capture(label(`${name}-forge-home`));
      if (checking) { const hits = await underButtons(); if (hits.length) problems.push(`${name} forge home: ${JSON.stringify(hits)}`); }
      // A project's page (the Forge shell, with its tab strip and panes).
      await js("document.querySelector('#sidebar .forge-project-row')?.click(); true");
      await waitFor("!!document.querySelector('.forge-shell')", 8000);
      await delay(1500); await capture(label(`${name}-forge-shell`));
      if (checking) { const hits = await underButtons(); if (hits.length) problems.push(`${name} forge shell: ${JSON.stringify(hits)}`); }
    } catch (error) { throw error; }
    await js("localStorage.removeItem('kairos:app-mode'); true");
    await win.loadURL(await js('location.origin')); await waitFor("!!document.querySelector('.nc-cards')");
    await js(`document.documentElement.classList.add('electron-shell'); window.__titleBar = []; window.jarvis = Object.assign(window.jarvis || {}, { setTitleBar: (...args) => { window.__titleBar.push(args); } }); true`);
  }
  const boxes = await browsePictures({ base, output, fs, stage, checking });
  console.log('Browse page box: ' + JSON.stringify(boxes));
  // The page panel keeps the window buttons' corner (the right 148 px of the top 40) to itself: nothing of the page reaches it.
  if (checking) for (const [name, box] of Object.entries(boxes)) if (!(box.page[1] >= 40 || box.page[2] <= 1440 - 148)) problems.push(`Browse (${name}): the page panel reaches the window buttons: ${JSON.stringify(box)}`);
  assert.deepEqual(problems, [], 'nothing in a page reaches the window buttons (the right 148 px of the top bar band): ' + problems.join(' | '));
  if (checking) assert.notEqual(symbols.night, symbols.default, 'the symbols follow the look: light on Night, dark on Parchment');
  console.log(notes.join('\n'));
  await look('night');
};
