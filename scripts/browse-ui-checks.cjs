// Browse mode's screen (vault: "Kairos Browser - Phase 1", U3), run by
// scripts/ui-smoke.cjs (--browse-only alone, and in the full run).
//
// ui-smoke's own window is the web client: no desktop bridge, so Browse must
// not appear there, and that is checked first. The rest runs in a window of
// its own whose preload is a stand-in bridge (fixtures/browse-bridge-stub.cjs)
// recording every call, so the screen's wiring is checked without native tabs.
// The native half is scripts/browser-smoke.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');
const shell = require('./shell-support.cjs');

module.exports = async function browseChecks({ js, base, output, fs }) {
  // The web client: no Browse.
  assert.equal((await js(shell.menuApps)).some(row => row.mode === 'browse'), false,
    'The web client offers no Browse mode');

  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true,
    // Its own in-memory session: as the desktop app, this window saves device preferences
    // (localStorage), which must not leak into the checks that run after it in ui-smoke.
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, partition: 'browse-ui-check',
      preload: path.join(__dirname, 'fixtures', 'browse-bridge-stub.cjs') } });
  const errors = [];
  win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
  const run = async (code) => {
    try {
      return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    } catch (error) {
      throw new Error(`Browse UI command failed: ${code}`, { cause: error });
    }
  };
  const until = async (condition, timeout = 10000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await run(`return !!(${condition});`)) return; await new Promise(r => setTimeout(r, 50)); }
    const seen = await run("return JSON.stringify({ view: document.getElementById('view-content')?.dataset.view, mode: document.documentElement.dataset.appMode });").catch(() => '');
    throw new Error('Timed out waiting for ' + condition + ` (page: ${seen}; renderer errors: ${JSON.stringify(errors.slice(-3))})`);
  };
  const shot = async (name) => fs.writeFileSync(path.join(output, `browse-${name}.png`), (await win.webContents.capturePage()).toPNG());
  const calls = (name) => run(`return window.__browseStub.calls().filter(c => c.name === ${JSON.stringify(name)});`);
  try {
    await win.loadURL(base);
    // The desktop app (2026-11-17): the logo is the app switcher; its menu lists Kairos, Forge and Browse (Bots is a tile).
    await until("document.querySelector('#app-switcher')");
    assert.deepEqual((await run(`return ${shell.menuApps};`)).map(row => row.mode), ['kairos', 'forge', 'browse']);
    assert.equal(await run("return !!document.querySelector('#forge-mode-switch, #titlebar-modes');"), false, 'no mode switch in the sidebar');
    // 2026-11-24: the desktop app has no title bar; the page's name is not drawn at the top any more.
    assert.equal(await run("return !document.getElementById('titlebar') && !document.getElementById('titlebar-tab') && !!document.getElementById('window-drag');"), true, 'no title bar, only the drag strip');
    assert.equal(await run("return document.querySelectorAll('.rd-mrow small + small, #app-switcher small + small').length;"), 0, 'no Preview badges');
    await shot('home-kairos');

    await run(`return ${shell.pickApp('browse')};`);
    await until("document.querySelector('.browse-side') && document.querySelector('.browse-tab')");

    // Layout (2026-11-24): Browse uses the normal Kairos sidebar, filling its body; one blank tab shows the new tab page.
    assert.equal(await run("return document.documentElement.dataset.appMode;"), 'browse');
    assert.equal(await run("return getComputedStyle(document.querySelector('#sidebar')).display !== 'none' && Math.round(document.querySelector('#sidebar').getBoundingClientRect().width);"), 232, 'the normal sidebar, 232px wide, as in Kairos and Forge');  // rounded (2026-11-29): the page no longer waits for the sidebar rebuild, so its width spring can still be in its last fraction of a pixel
    assert.equal(await run("return document.querySelector('#nav > .browse-side.is-docked') !== null && !document.querySelector('.browse > .browse-side') && !document.getElementById('titlebar-switcher');"), true, 'Browse is in the sidebar body, and the separate strip and the compact switcher are gone');
    assert.equal(await run("return document.querySelector('#app-switcher .rd-brand-name').textContent;"), 'BROWSE', 'the sidebar header carries the logo and the app switcher, showing Browse');
    assert.equal(await run("return getComputedStyle(document.querySelector('#app-switcher')).webkitAppRegion;"), 'no-drag', 'the switcher is clickable, not a drag area');
    assert.deepEqual(await run("return ['#sidebar .sidebar-header #brand', '#sidebar #rd-search-row #rd-search', '#sidebar #sidebar-toggle', '#sidebar-footer .sidebar-user-card', '#sidebar-footer .sidebar-settings-btn'].filter(s => !document.querySelector(s));"), [], 'the header, Search with the collapse button, the profile row and Settings are the app\'s');
    assert.equal(await run("return getComputedStyle(document.querySelector('#sidebar')).borderTopLeftRadius;"),
      await run("return getComputedStyle(document.querySelector('#sidebar')).getPropertyValue('--rd-r-panel').trim();"), 'the same glass panel as Kairos and Forge (the panel role, --rd-r-panel, which the sidebar keeps at its 2.3 value)');
    assert.equal(await run("return getComputedStyle(document.querySelector('#sidebar')).borderTopLeftRadius;"), '22px', 'the 2.3 panel corner, 22 px');
    await shot('sidebar');
    // The menu drops over the page, so the native view steps aside while it is open (OVERLAYS in views/browse.js).
    await run("document.querySelector('#app-switcher').click();");
    await until("document.querySelector('.rd-modepop.is-on')");
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === false");
    await new Promise(r => setTimeout(r, 900));   // the menu grows on the bouncy spring
    await shot('menu-open');
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));");
    await until("!document.querySelector('.rd-modepop.is-on')");
    assert.equal((await calls('open'))[0].args[0], null, 'an empty Browse opens one blank tab');
    assert.equal(await run("return document.querySelectorAll('.browse-pin').length;"), 2, 'pinned sites grid');
    assert.equal(await run("return getComputedStyle(document.querySelector('.browse-pins')).gridTemplateColumns.split(' ').length;"), 3);
    assert.equal(await run("return document.querySelector('#browse-pin-tip-1 > span').textContent;"), 'github.com');
    await run("document.querySelector('[aria-label=\"New window\"]').click();");
    await until("window.__browseStub.calls().some(c => c.name === 'newWindow')");
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));");
    await until("window.__browseStub.calls().filter(c => c.name === 'newWindow').length === 2");
    await run("document.querySelector('.browse-side').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));");
    await until("window.__browseStub.calls().some(c => c.name === 'contextMenu')");
    assert.deepEqual((await calls('contextMenu')).at(-1).args, ['sidebar', null]);

    await run("document.querySelector('.browse-new-folder').click();");
    await until("document.querySelector('.browse-pin-editor-dialog').open");
    await run("const form = document.querySelector('.browse-pin-editor'); form.querySelector('input').value = 'Work'; form.requestSubmit();");
    await until("document.querySelector('.browse-folder-toggle')?.textContent.includes('Work')");
    await run("window.__browseStub.selectMenu('organize'); document.querySelector('.browse-pin[aria-label=GitHub]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));");
    await until("document.querySelector('.browse-pin-editor-dialog').open");
    assert.equal(await run("return document.querySelector('.browse-side .browse-pin-editor');"), null);
    assert.deepEqual((await calls('contextMenu')).at(-1).args, ['pin', 1]);
    await run("const form = document.querySelector('.browse-pin-editor'); form.querySelector('select').value = '1'; form.requestSubmit();");
    await until("document.querySelector('.browse-folder .browse-pin[aria-label=GitHub]')");
    await run("document.querySelector('.browse-folder-toggle').click();");
    assert.equal(await run("return document.querySelector('.browse-folder-contents').hidden;"), true);
    await new Promise(r => setTimeout(r, 700)); // finish the view transition before capturing the folder
    await shot('pinned-folder');
    await run("window.__browseStub.selectMenu('edit'); document.querySelector('.browse-folder-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));");
    await until("document.querySelector('.browse-pin-editor-dialog').open");
    assert.deepEqual((await calls('contextMenu')).at(-1).args, ['folder', 1]);
    await run("[...document.querySelectorAll('.browse-pin-editor button')].find(b => b.textContent === 'Delete folder').click();");
    await until("!document.querySelector('.browse-folder') && document.querySelectorAll('.browse-pin').length === 2");

    // The home screen (Speed Dial, 2026-11-03): search, tiles, "+", Suggestions, customize.
    await until("document.querySelector('.browse-home .browse-dial-open')");
    assert.equal(await run("return document.querySelectorAll('.browse-dials:not(.browse-suggestions) .browse-dial').length;"), 3, 'two tiles and the + tile');
    assert.equal(await run("return document.querySelector('.browse-suggestions .browse-dial-name span')?.textContent;"), 'News', 'suggestions from history');
    assert.equal(await run("return document.querySelector('.browse-home-search-input').placeholder;"), 'Search Google or type an address');
    await new Promise(r => setTimeout(r, 700)); // let the view's entrance fade finish
    await shot('home');
    // Right-click a tile: rename it.
    await run("document.querySelector('.browse-dial[data-pin=\"2\"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 700, clientY: 300 }));");
    await until("document.querySelector('.browse-home-menu')");
    await run("[...document.querySelectorAll('.browse-home-menu button')].find(b => b.textContent === 'Rename').click();");
    await until("document.querySelector('.browse-home-form')");
    await run("const f = document.querySelector('.browse-home-form'); f.querySelector('input').value = 'Inbox'; f.requestSubmit();");
    await until("[...document.querySelectorAll('.browse-dial-name')].some(n => n.textContent === 'Inbox')");
    assert.deepEqual((await calls('editPin')).at(-1).args, [2, 'https://mail.example.com/', 'Inbox']);
    // The + tile adds a site.
    await run("document.querySelector('.browse-dial-add').click();");
    await until("document.querySelector('.browse-home-form')");
    await run("const f = document.querySelector('.browse-home-form'); const [name, address] = f.querySelectorAll('input'); name.value = 'Docs'; address.value = 'docs.example.com'; f.requestSubmit();");
    await until("[...document.querySelectorAll('.browse-dial-name')].some(n => n.textContent === 'Docs')");
    assert.deepEqual((await calls('pinSite')).at(-1).args, ['https://docs.example.com', 'Docs']);
    // Customize: a colour background and large tiles are saved.
    await run("document.querySelector('.browse-home-gear').click();");
    await until("!document.querySelector('.browse-home-customize').hidden");
    await run("document.querySelector('input[name=browse-home-bg][value=color]').click();");
    await until("document.querySelector('.browse-home').dataset.background === 'color'");
    await run("[...document.querySelectorAll('.browse-home-customize .segmented-tab')].find(b => b.textContent === 'Large').click();");
    await until("document.querySelector('.browse-home').dataset.tiles === 'large'");
    assert.equal((await calls('setHome')).at(-1).args[0].tileSize, 'large');
    await shot('home-customize');
    await run("[...document.querySelectorAll('.browse-home-customize .btn')].find(b => b.textContent === 'Done').click();");
    // Searching from the home screen uses the blank tab.
    await run("const s = document.querySelector('.browse-home-search-input'); s.value = 'kairos browser'; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));");
    await until("window.__browseStub.calls().some(c => c.name === 'navigate')");
    assert.deepEqual((await calls('navigate')).at(-1).args.slice(1), ['kairos browser']);
    // Google is the default search: the tab now holds a Google search address.
    await until("(document.querySelector('.browse-tab.active .browse-tab-main')?.title || '').startsWith('https://www.google.com/search?q=')");

    // Sidebar context actions are picked in the native popup. This stand-in returns the picked action.
    await run("window.__browseStub.selectMenu('move'); document.querySelector('.browse-tab').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));");
    await until("window.__browseStub.calls().some(c => c.name === 'moveToNewWindow')");
    assert.deepEqual((await calls('contextMenu')).at(-1).args, ['tab', 1]);
    assert.deepEqual((await calls('moveToNewWindow')).at(-1).args, [1]);
    assert.equal(await run("return !!document.querySelector('.browse-tab-menu');"), false, 'a context menu never expands a tab row');
    await run("window.__browseStub.selectMenu('duplicate'); document.querySelector('.browse-tab').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));");
    await until("document.querySelectorAll('.browse-tab').length === 2");
    await run("document.querySelectorAll('.browse-tab-close')[1].click();");
    await until("document.querySelectorAll('.browse-tab').length === 1");
    await run("window.__browseStub.selectMenu('site'); document.querySelector('.browse-tab').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));");
    await until("document.querySelector('.browse-site')");
    await run("document.querySelector('.browse-site-btn').click()");

    // Typing an address navigates the active tab; the native view is shown and placed.
    await run("const a = document.querySelector('.browse-address'); a.focus(); a.value = 'example.com'; a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));");
    await until("document.querySelector('.browse-tab.active .browse-tab-title')?.textContent === 'example.com page'");
    assert.deepEqual((await calls('navigate')).at(-1).args.slice(1), ['example.com']);
    assert.ok(await run("return document.querySelector('.browse-viewport').hidden === false;"));
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === true");
    const rect = (await calls('setBounds')).at(-1).args[0];
    assert.ok(rect.width > 800 && rect.height > 700 && rect.x > 240, `the page box sits beside the sidebar: ${JSON.stringify(rect)}`);
    assert.equal(await run("return document.querySelector('.browse-address').value;"), 'example.com', 'the address shows the bare host');
    assert.equal(await run("return document.querySelector('.browse-blocked')?.textContent;"), '3', 'blocked count');
    // The sheets reached from the sidebar's foot (the PIN sheet of an account switch) are modal dialogs: the native page steps
    // aside for them too, and comes back (2026-11-24).
    await run("const d = document.createElement('dialog'); d.className = 'acct-pin-dialog'; d.id = 'pin-probe'; document.body.append(d); d.showModal();");
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === false");
    await run("const d = document.getElementById('pin-probe'); d.close(); d.remove();");
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === true");
    // The Updates flyout of the sidebar's "needs you" card opens beside the sidebar, over the page area: the native page steps aside.
    await run("const f = document.querySelector('#rd-flyout'); if (!f) throw new Error('no Updates flyout'); f.hidden = false;");
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === false");
    await run("document.querySelector('#rd-flyout').hidden = true;");
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === true");
    // Leaving Browse for another app never leaves Browse's content in that app's sidebar, not even for a frame.
    await run("document.documentElement.dataset.appMode = 'kairos'; document.dispatchEvent(new Event('kairos:sidebar-rebuilt'));");
    assert.equal(await run("return !document.querySelector('#nav .browse-side');"), true, 'a rebuild outside Browse takes Browse out of the sidebar');
    await run("document.documentElement.dataset.appMode = 'browse'; document.dispatchEvent(new Event('kairos:sidebar-rebuilt'));");
    await until("document.querySelector('#nav > .browse-side.is-docked')");

    // Suggestions open inside the sidebar, never over the page.
    await run("const a = document.querySelector('.browse-address'); a.focus(); a.value = 'git'; a.dispatchEvent(new Event('input'));");
    await until("document.querySelector('.browse-suggest li')");
    assert.ok(await run("return document.querySelector('.browse-side').contains(document.querySelector('.browse-suggest'));"));
    // Render speed: moving through the suggestions with the arrow keys changes the suggestion list and nothing else in the sidebar.
    const outside = await run(`const drop = document.querySelector('.browse-suggest').parentElement; let n = 0;
      const watch = new MutationObserver(records => { for (const r of records) if (r.target !== drop && !drop.contains(r.target)) n++; });
      watch.observe(document.querySelector('.browse-side'), { childList: true, subtree: true, attributes: true });
      const a = document.querySelector('.browse-address');
      for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp']) a.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await new Promise(r => setTimeout(r, 100)); watch.disconnect();
      return { outside: n, selected: document.querySelectorAll('.browse-suggest li.selected').length };`);
    assert.equal(outside.outside, 0, `arrow keys in the suggestions changed ${outside.outside} other parts of the sidebar`);
    assert.equal(outside.selected, 1, 'one suggestion is selected');
    await run("document.querySelector('.browse-address').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.browse-address').blur();");

    // Site info: permissions and the ad-blocking switch write through the bridge.
    await run("document.querySelector('.browse-site-btn').click();");
    await until("document.querySelector('.browse-site')");
    await run("[...document.querySelectorAll('.browse-site .btn')].find(b => b.textContent === 'Turn off here').click();");
    await until("window.__browseStub.calls().some(c => c.name === 'setSite')");
    assert.deepEqual((await calls('setSite')).at(-1).args.slice(1), ['adblock', 'off']);
    // Pages fire tab updates all the time; the panel stays open through them.
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://example.com/', title: 'example.com page', blocked: 4, loading: true, active: true }] });");
    await new Promise(r => setTimeout(r, 150));
    assert.ok(await run("return !!document.querySelector('.browse-site');"), 'site info survives a tab update');
    await shot('site-info');
    await run("document.querySelector('.browse-site-btn').click();");

    // A site's permission request is a strip above the page that names the site.
    // Block, Allow once (this page only) or Always allow for this site (2.3.0, video calls).
    const promptButtons = "return [...document.querySelectorAll('.browse-prompt .btn')].map(b => b.textContent);";
    const clickPrompt = (label) => run(`[...document.querySelectorAll('.browse-prompt .btn')].find(b => b.textContent === ${JSON.stringify(label)}).click();`);
    await run("window.__browseStub.emit('permission', { requestId: 5, tabId: 1, origin: 'https://example.com', setting: 'camera', embedded: null, canRemember: true });");
    await until("document.querySelector('.browse-prompt')");
    assert.match(await run("return document.querySelector('.browse-prompt').textContent;"), /example\.com wants to use your camera\. This is the site asking, not Kairos\./);
    assert.deepEqual(await run(promptButtons), ['Block', 'Allow once', 'Always allow for this site']);
    assert.ok(await run("return document.querySelector('.browse-page').contains(document.querySelector('.browse-prompt'));"));
    await new Promise((r) => setTimeout(r, 200));
    await shot('permission-prompt');
    await clickPrompt('Always allow for this site');
    assert.deepEqual((await calls('answerPermission')).at(-1).args, [5, 'allow', true]);
    assert.equal(await run("return !!document.querySelector('.browse-prompt');"), false);
    await run("window.__browseStub.emit('permission', { requestId: 6, tabId: 1, origin: 'https://meet.google.com', setting: 'microphone', embedded: null, canRemember: true });");
    await until("document.querySelector('.browse-prompt')");
    assert.match(await run("return document.querySelector('.browse-prompt').textContent;"), /^meet\.google\.com wants to use your microphone\./);
    await clickPrompt('Allow once');
    assert.deepEqual((await calls('answerPermission')).at(-1).args, [6, 'allow', false]);
    await run("window.__browseStub.emit('permission', { requestId: 7, tabId: 1, origin: 'https://zoom.us', setting: 'camera+microphone', embedded: null, canRemember: true });");
    await until("document.querySelector('.browse-prompt')");
    await clickPrompt('Block');
    assert.deepEqual((await calls('answerPermission')).at(-1).args, [7, 'block', true], 'Block is remembered');
    // Another site inside the page: both named, no Always, and the answer is not remembered.
    await run("window.__browseStub.emit('permission', { requestId: 8, tabId: 1, origin: 'https://example.com', setting: 'camera', embedded: 'https://calls.vendor.test', canRemember: false });");
    await until("document.querySelector('.browse-prompt')");
    assert.match(await run("return document.querySelector('.browse-prompt').textContent;"), /^calls\.vendor\.test, inside example\.com, wants to use your camera\./);
    assert.deepEqual(await run(promptButtons), ['Block', 'Allow once']);
    await clickPrompt('Block');
    assert.deepEqual((await calls('answerPermission')).at(-1).args, [8, 'block', false]);
    // A prompt main withdrew (unanswered for a minute) goes away.
    await run("window.__browseStub.emit('permission', { requestId: 9, tabId: 1, origin: 'https://example.com', setting: 'location', canRemember: true });");
    await until("document.querySelector('.browse-prompt')");
    await run("window.__browseStub.emit('event', { event: 'permission-closed', requestId: 9 });");
    await until("!document.querySelector('.browse-prompt')");

    // In use: a strip names what the page has, with Stop; the tab shows a live dot.
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://meet.google.com/abc', title: 'Meet', blocked: 0, active: true, capturing: ['microphone', 'camera'] }] });");
    await until("document.querySelector('.browse-capture')");
    assert.match(await run("return document.querySelector('.browse-capture').textContent;"), /meet\.google\.com has your microphone and camera on this page\. Stop reloads the page to end it\./);
    assert.ok(await run("return !!document.querySelector('.browse-tab .browse-tab-live');"), 'the tab shows it too');
    await shot('in-use');
    await run("[...document.querySelectorAll('.browse-capture .btn')].find(b => b.textContent === 'Stop').click();");
    await until("window.__browseStub.calls().some(c => c.name === 'stopCapture')");
    assert.deepEqual((await calls('stopCapture')).at(-1).args, [1]);
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://meet.google.com/abc', title: 'Meet', blocked: 0, active: true, capturing: ['screen'] }] });");
    await until("document.querySelector('.browse-capture')?.textContent.includes('has your screen on this page')");
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://meet.google.com/abc', title: 'Meet', blocked: 0, active: true, capturing: [] }] });");
    await until("!document.querySelector('.browse-capture')");

    // The OS keeps Kairos from the microphone: said plainly, with where to turn it on.
    await run("window.__browseStub.emit('event', { event: 'media-os-blocked', tabId: 1, kinds: ['microphone'], platform: 'win32' });");
    await until("document.querySelector('.browse-notice.error')?.textContent.includes('Privacy & security')");
    assert.match(await run("return document.querySelector('.browse-notice.error').textContent;"), /Windows is keeping apps from your microphone\. Open Settings, then Privacy & security, then Microphone/);
    await run("window.__browseStub.emit('event', { event: 'media-os-blocked', tabId: 1, kinds: ['screen'], platform: 'darwin' });");
    await until("document.querySelector('.browse-notice.error')?.textContent.includes('Screen & System Audio Recording')");
    await run("document.querySelector('.browse-notice [aria-label=Dismiss]').click();");

    // Screen sharing: the picker takes the page's place; Share sends only the picked source.
    const thumb = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
    const screenReq = (id) => `window.__browseStub.emit('screenRequest', { requestId: ${id}, tabId: 1, origin: 'https://meet.google.com', embedded: null, audio: true, sources: [
      { id: 'screen:0:0', name: 'Entire screen', kind: 'screen', thumb: '${thumb}' }, { id: 'window:42:0', name: 'Quarterly notes', kind: 'window', thumb: null }] });`;
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://meet.google.com/abc', title: 'Meet', blocked: 0, active: true, capturing: [] }] });");
    await run(screenReq(11));
    await until("document.querySelector('.browse-screen')");
    assert.equal(await run("return document.querySelector('.browse-viewport').hidden;"), true, 'the native page hides behind the picker');
    assert.match(await run("return document.querySelector('.browse-screen-ask').textContent;"), /^meet\.google\.com wants to see your screen\./);
    assert.deepEqual(await run("return [...document.querySelectorAll('.browse-screen-name')].map(n => n.textContent);"), ['Entire screen', 'Quarterly notes']);
    assert.equal(await run("return [...document.querySelectorAll('.browse-screen .btn')].find(b => b.textContent === 'Share').disabled;"), true, 'nothing picked yet');
    await run("[...document.querySelectorAll('.browse-screen-source')][1].click();");
    await until("document.querySelector('.browse-screen-source.selected')");
    await shot('screen-picker');
    await run("[...document.querySelectorAll('.browse-screen .btn')].find(b => b.textContent === 'Share').click();");
    assert.deepEqual((await calls('answerScreen')).at(-1).args, [11, 'window:42:0', true]);
    await until("!document.querySelector('.browse-screen')");
    // Cancel, and leaving the picker another way, share nothing.
    await run(screenReq(12));
    await until("document.querySelector('.browse-screen')");
    await run("[...document.querySelectorAll('.browse-screen .btn')].find(b => b.textContent === 'Cancel').click();");
    assert.deepEqual((await calls('answerScreen')).at(-1).args, [12, null, false]);
    await run(screenReq(13));
    await until("document.querySelector('.browse-screen')");
    await run("document.querySelector('[aria-label=History]').click();");
    await until("window.__browseStub.calls().filter(c => c.name === 'answerScreen').length === 3");
    assert.deepEqual((await calls('answerScreen')).at(-1).args, [13, null, false]);
    await run("document.querySelector('[aria-label=\"Close history\"]').click();");
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://example.com/', title: 'example.com page', blocked: 4, active: true }] });");

    // A blocked pop-up is reported with a way to open it.
    await run("window.__browseStub.emit('event', { event: 'popup-blocked', tabId: 1, url: 'https://popup.example/' });");
    await until("document.querySelector('.browse-notice.popup')");

    // Find in page.
    await run("document.querySelector('.browse-address').blur(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));");
    await until("!document.querySelector('.browse-find').hidden");
    await run("const f = document.querySelector('.browse-find-input'); f.value = 'domain'; f.dispatchEvent(new Event('input'));");
    assert.equal((await calls('find')).at(-1).args[1], 'domain');

    // History, Downloads and settings replace the page, and the native view hides.
    await run("document.querySelector('[aria-label=History]').click();");
    await until("document.querySelector('.browse-internal h2')?.textContent === 'History'");
    assert.equal(await run("return document.querySelector('.browse-viewport').hidden;"), true);
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === false");
    assert.match(await run("return document.querySelector('.browse-list').textContent;"), /A visited page/);
    await shot('history');
    await run("document.querySelector('[aria-label=Downloads]').click();");
    await until("document.querySelector('.browse-internal h2')?.textContent === 'Downloads'");
    assert.match(await run("return document.querySelector('.browse-list').textContent;"), /report\.pdf/);
    await run("document.querySelector('[aria-label=\"Close downloads\"]').click();");

    // Browser settings (2026-11-06): Sound and the password manager. The
    // manager's backend routes are stood in for in this window only.
    await run(`
      const real = window.fetch;
      const rows = [{ id: 'a1', origin: 'https://example.com', username: 'dave', created: 1, updated: 1, last_used: null, times_used: 0 }];
      window.__pwState = { unlocked: null, reveals: 0, unlocks: [], bots: true, botSets: [] };
      const uses = [{ bot_id: '0123456789', bot: 'Scout', origin: 'https://example.com', username: 'dave', at: Date.now() / 1000 - 60 }];
      const reply = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
      window.fetch = (url, options = {}) => {
        const path = String(url);
        if (!path.startsWith('/api/browse/passwords')) return real(url, options);
        if (path.startsWith('/api/browse/passwords?')) return reply({ logins: rows, never: [], unlocked_until: window.__pwState.unlocked, needs_password: true, max: 5000, bots_may_use: window.__pwState.bots, bot_uses: uses });
        if (path === '/api/browse/passwords/bots') { const body = JSON.parse(options.body); window.__pwState.botSets.push(body.allowed); window.__pwState.bots = body.allowed; return reply({ bots_may_use: body.allowed }); }
        if (path === '/api/browse/passwords/unlock') { const body = JSON.parse(options.body); window.__pwState.unlocks.push(body.password); if (body.password !== 'kairos-pass') return reply({ detail: "That password isn't right." }, 403); window.__pwState.unlocked = Date.now() / 1000 + 300; return reply({ unlocked_until: window.__pwState.unlocked }); }
        if (path === '/api/browse/passwords/a1/reveal') { window.__pwState.reveals++; return window.__pwState.unlocked ? reply({ password: 'fixture-secret-9' }) : reply({ detail: 'Confirm it is you first.' }, 403); }
        return reply({ detail: 'unexpected' }, 404);
      };`);
    await run("document.querySelector('.browse-settings-btn').click();");
    await until("document.querySelector('.browse-internal h2')?.textContent === 'Browser settings'");
    await until("document.querySelector('[aria-label=\"Audio output\"]') && document.querySelector('[aria-label=\"Saved passwords\"] li')");
    assert.equal(await run("return document.querySelector('[aria-label=\"Audio output\"] option').textContent;"), 'System default');
    assert.match(await run("return document.querySelector('[aria-label=Sound] [role=status]').textContent;"), /isn't connected/, 'an unplugged output is said so');
    await run("const s = document.querySelector('[aria-label=\"Audio output\"]'); s.value = ''; s.dispatchEvent(new Event('change'));");
    await until("window.__browseStub.calls().some(c => c.name === 'setAudioOutput' && c.args[0] === '')");
    // Site permissions (2.3.0): every remembered answer, each removable.
    await until("document.querySelector('[aria-label=\"Site permissions\"] li')");
    assert.match(await run("return document.querySelector('[aria-label=\"Site permissions\"]').textContent;"), /meet\.google\.com.*Microphone: Always allowed.*zoom\.us.*Camera: Blocked/);
    assert.equal(await run("return /\\u2014/.test(document.querySelector('[aria-label=\"Site permissions\"]').textContent);"), false, 'no em-dashes in the copy');
    await run("document.querySelector('[aria-label=\"Remove Microphone for meet.google.com\"]').click();");
    await until("window.__browseStub.calls().some(c => c.name === 'setSite' && c.args[1] === 'permission:microphone')");
    assert.deepEqual((await calls('setSite')).at(-1).args, ['https://meet.google.com/', 'permission:microphone', null]);
    assert.match(await run("return document.querySelector('[aria-label=\"Saved passwords\"]').textContent;"), /example\.com.*dave/);
    // Let bots use saved passwords (David, 2026-11-07): on by default, one plain line, and the bots' uses listed.
    const botBox = "document.querySelector('.browse-pw-bots input[type=checkbox]')";
    assert.equal(await run(`return ${botBox}.checked;`), true, 'on by default');
    assert.match(await run("return document.querySelector('.browse-pw-bots').textContent;"), /^Let bots use saved passwords$/);
    assert.match(await run("return document.querySelector('[aria-label=\"Bots and saved passwords\"]').textContent;"), /exact site.*never see a password/);
    assert.match(await run("return document.querySelector('[aria-label=\"Used by bots\"]').textContent;"), /Scout signed in on example\.com as dave/);
    assert.equal(await run("return /\\u2014/.test(document.querySelector('[aria-label=Passwords]').textContent);"), false, 'no em-dashes in the copy');
    await run(`${botBox}.click();`);
    await until("window.__pwState.botSets.length === 1");
    assert.deepEqual(await run("return window.__pwState.botSets;"), [false]);
    assert.equal(await run(`return ${botBox}.checked;`), false, 'off after the click');
    await shot('passwords-bots-off');
    await run(`${botBox}.click();`);
    await until("window.__pwState.botSets.length === 2");
    assert.equal(await run(`return ${botBox}.checked;`), true);
    assert.equal(await run("return document.body.textContent.includes('fixture-secret-9');"), false, 'no password on screen before the re-entry');
    await run("document.querySelector('[aria-label=\"Show the password for example.com\"]').click();");
    await until("document.querySelector('.browse-pw-unlock input[type=password]')");
    assert.equal(await run("return window.__pwState.reveals;"), 0, 'Show asks for the Kairos password first');
    await run("const f = document.querySelector('.browse-pw-unlock input'); f.value = 'wrong'; f.form.requestSubmit();");
    await until("window.__pwState.unlocks.length === 1");
    assert.equal(await run("return document.body.textContent.includes('fixture-secret-9');"), false, 'a wrong password shows nothing');
    await run("const f = document.querySelector('.browse-pw-unlock input'); f.value = 'kairos-pass'; f.form.requestSubmit();");
    await until("document.body.textContent.includes('fixture-secret-9')");
    await shot('passwords');
    await run("document.querySelector('[aria-label=\"Hide the password for example.com\"]').click();");
    await until("!document.body.textContent.includes('fixture-secret-9')");
    await run("document.querySelector('[aria-label=\"Close settings\"]').click();");

    // Save-a-sign-in offer and a saved sign-in's Fill, as strips above the page.
    await run("const s = await window.jarvis.browse.list(); await window.jarvis.browse.navigate(s.activeId, 'example.com');");
    const activeTab = await run("const s = await window.jarvis.browse.list(); return s.tabs.find(t => t.id === s.activeId);");
    const pageOrigin = new URL(activeTab.url).origin;
    await run(`window.__browseStub.emit('passwordOffer', { offerId: 5, tabId: ${activeTab.id}, origin: ${JSON.stringify(pageOrigin)}, username: 'dave', update: false });`);
    await until("document.querySelector('.browse-pw-offer')");
    assert.match(await run("return document.querySelector('.browse-pw-offer').textContent;"), /Save the password for dave on /);
    await shot('password-offer');
    await run("[...document.querySelectorAll('.browse-pw-offer button')].find(b => b.textContent === 'Save').click();");
    await until("window.__browseStub.calls().some(c => c.name === 'answerPassword')");
    assert.deepEqual((await calls('answerPassword')).at(-1).args, [5, 'save']);
    await run(`window.__browseStub.emit('passwordSuggest', { tabId: ${activeTab.id}, origin: ${JSON.stringify(pageOrigin)}, kind: 'password', logins: [{ id: 'a1', username: 'dave' }], generate: true });`);
    await until("document.querySelector('.browse-pw-suggest')");
    assert.ok(await run("return [...document.querySelectorAll('.browse-pw-suggest button')].some(b => b.textContent === 'Use a strong password');"));
    await run("[...document.querySelectorAll('.browse-pw-suggest button')].find(b => b.textContent === 'Fill dave').click();");
    await until("window.__browseStub.calls().some(c => c.name === 'fillPassword')");
    assert.deepEqual((await calls('fillPassword')).at(-1).args, [activeTab.id, 'a1']);
    await until("!document.querySelector('.browse-pw-suggest')");
    // A suggestion for another site than the page on screen is never shown.
    await run(`window.__browseStub.emit('passwordSuggest', { tabId: ${activeTab.id}, origin: 'https://elsewhere.example', kind: 'password', logins: [{ id: 'b1', username: 'x' }], generate: false });`);
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await run("return !!document.querySelector('.browse-pw-suggest');"), false);

    // Ask Kairos opens a strip; sharing the page is off until ticked.
    await run("document.querySelector('.browse-ask-btn').click();");
    await until("!document.querySelector('.browse-ask').hidden");
    assert.equal(await run("return document.querySelector('.browse-ask input[type=checkbox]').checked;"), false, 'the page is not shared unless the person ticks it');
    await shot('ask');
    await run("document.querySelector('[aria-label=\"Close Ask Kairos\"]').click();");

    // Tabs: a new tab and closing one.
    await run("document.querySelector('.browse-new-tab').click();");
    await until("document.querySelectorAll('.browse-tab').length === 2");
    await run("document.querySelectorAll('.browse-tab-close')[1].click();");
    await until("document.querySelectorAll('.browse-tab').length === 1");

    // A page's title reaches the screen as text, never markup.
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://example.com/', title: '<img src=x onerror=window.__xss=1>Hi', blocked: 0, active: true }] });");
    await until("document.querySelector('.browse-tab-title')?.textContent.includes('<img')");
    assert.equal(await run("return !!document.querySelector('.browse-tab-title img') || !!window.__xss;"), false);

    // Phone width: Browse still lays out without spilling sideways.
    win.setContentSize(390, 844);
    // The resize lands asynchronously: wait for the page to have it, or the check measures the desktop layout.
    await until("innerWidth === 390");
    assert.equal(await run("return document.documentElement.scrollWidth <= innerWidth + 1;"), true, 'no sideways scroll at phone width');
    win.setContentSize(1440, 900);
    await until("innerWidth === 1440");

    // Back at a desktop's width the content goes back into the sidebar (at phone width it was a panel beside the page).
    await until("document.querySelector('#nav > .browse-side.is-docked') && !document.querySelector('.browse-top [aria-label=\"Collapse sidebar\"]')");
    // Icons, not text characters, on the sidebar's buttons (2026-11-04).
    assert.ok(await run("return ['Back', 'Forward', 'Home', 'New window'].every(l => document.querySelector(`.browse-top [aria-label=\"${l}\"] svg`));"), 'line icons on the top buttons');
    assert.equal(await run("return !document.querySelector('.browse-top [aria-label=\"Collapse sidebar\"]');"), true, 'the collapse button is the app\'s, beside Search, not a second one in Browse');
    // The bottom icon row's actions, where they went (2026-11-24): one small row of tools under the tabs.
    assert.deepEqual(await run("return [...document.querySelectorAll('.browse-bottom .browse-icon-btn')].map(b => b.getAttribute('aria-label'));"),
      ['History', 'Downloads', 'Ask Kairos', 'Customize the browser', 'Browser settings'], 'the tools row');
    assert.equal(await run("return !document.querySelector('[aria-label=\"Back to Kairos\"], .browse-profile-dot');"), true, 'Back to Kairos is the logo\'s menu and the profile dot is the profile row now');
    // Collapsed (the shared button): a 64px rail with every open tab's icon, which switches tabs; the page moves to fill the room.
    const wideBounds = (await calls('setBounds')).at(-1).args[0];
    await run("document.getElementById('sidebar-toggle').click();");
    await until("!document.querySelector('.browse-rail').hidden && document.querySelector('.browse-top').parentElement.hidden");
    const railTabs = await run("return (await window.jarvis.browse.list()).tabs.length;");
    assert.equal(await run("return document.querySelectorAll('.browse-rail-tab').length;"), railTabs, 'one icon per open tab');
    await until("document.querySelector('#sidebar').getBoundingClientRect().width <= 66");
    assert.ok(await run("return document.documentElement.classList.contains('sidebar-collapsed');"), 'the same collapse as Kairos and Forge');
    await until("window.__browseStub.calls().filter(c => c.name === 'setBounds').at(-1)?.args[0].x < " + (wideBounds.x - 100));
    const railBounds = (await calls('setBounds')).at(-1).args[0];
    assert.ok(railBounds.width > wideBounds.width + 100 && railBounds.x >= 64, `the native page fills the room the collapse gives it: ${JSON.stringify([wideBounds, railBounds])}`);
    await shot('rail');
    await run("document.getElementById('sidebar-toggle').click();");
    await until("document.querySelector('.browse-rail').hidden && !document.querySelector('.browse-top').parentElement.hidden");
    await until("document.querySelector('#sidebar').getBoundingClientRect().width >= 230");

    // Browse's own look: a colour laid over Kairos's appearance only while Browse shows.
    const kairosSidebar = await run("return getComputedStyle(document.documentElement).getPropertyValue('--sidebar-bg').trim();");
    await run("document.querySelector('.browse-look-btn').click();");
    await until("document.querySelector('.browse-look')");
    await run("document.querySelector('input[name=browse-look][value=color]').click();");
    await until("document.querySelector('.browse-look-swatch')");
    await run("document.querySelector('.browse-look-swatch[aria-label=Plum]').click();");
    await until("document.documentElement.dataset.appearance === 'color'");
    const plumSidebar = await run("return getComputedStyle(document.documentElement).getPropertyValue('--sidebar-bg').trim();");
    assert.notEqual(plumSidebar, kairosSidebar, 'the look changes the sidebar');
    await shot('look-plum');
    // Chameleon: the open site's colour wins over the look.
    await run("document.querySelector('.browse-look input[type=checkbox]').click();");
    await run("window.__browseStub.emit('state', { activeId: 1, tabs: [{ id: 1, url: 'https://red.example/', title: 'Red site', color: '#8a1c1c', blocked: 0, active: true }] });");
    await until("getComputedStyle(document.documentElement).getPropertyValue('--sidebar-bg').trim() !== " + JSON.stringify(plumSidebar));
    assert.ok(await run("return document.documentElement.hasAttribute('data-browse-chameleon');"));
    await shot('chameleon');
    // Leaving Browse gives Kairos its own appearance back; the look is kept for next time.
    await until("document.querySelector('#app-switcher')");
    await run(`return ${shell.pickApp('kairos')};`);
    await until("document.documentElement.dataset.appMode === 'kairos'");
    await until("getComputedStyle(document.documentElement).getPropertyValue('--sidebar-bg').trim() === " + JSON.stringify(kairosSidebar));
    assert.equal(await run("return document.documentElement.hasAttribute('data-browse-chameleon');"), false);
    assert.equal(await run("return JSON.parse(localStorage.getItem('kairos:browse-look:v1')).color;"), '#3c2943', 'the look is saved');
    await until("document.querySelector('#app-switcher')");
    await run(`return ${shell.pickApp('browse')};`);
    await until("document.querySelector('.browse-look-btn')");
    await run("document.querySelector('.browse-look-btn').click();");
    await until("document.querySelector('.browse-look')");
    await run("document.querySelector('.browse-look input[type=checkbox]').click(); document.querySelector('input[name=browse-look][value=kairos]').click();");
    await until("getComputedStyle(document.documentElement).getPropertyValue('--sidebar-bg').trim() === " + JSON.stringify(kairosSidebar));

    // Links (David, 2026-11-03): outside a Kairos chat a link opens a Browse tab and switches to Browse.
    await until("document.querySelector('#app-switcher')");
    await run(`return ${shell.pickApp('kairos')};`);
    await until("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");   // Kairos Home has landed, so the link's own switch is the last word
    await run("window.__browseStub.emit('openRequest', 'https://docs.example.com/guide');");
    await until("document.documentElement.dataset.appMode === 'browse'");
    assert.deepEqual((await calls('open')).at(-1).args[0], 'https://docs.example.com/guide');
    await until("document.querySelector('#app-switcher')");
    await run(`return ${shell.pickApp('kairos')};`);
    await until("document.documentElement.dataset.appMode === 'kairos'");
    // In a Kairos chat it still opens the chat's side pane, not Browse.
    const opensBefore = (await calls('open')).length;
    const switched = await run("return import('/static/js/app.js').then(m => m.switchTab('chat')).then(() => 'ok', e => 'error: ' + (e && e.stack || e));");
    assert.equal(switched, 'ok', 'switching to a chat');
    await until("document.getElementById('view-content')?.dataset.view === 'chat' && document.querySelector('.chat-layout')");
    await run("window.__browseStub.emit('openRequest', 'https://news.example/story');");
    await until("window.__browseStub.calls().some(c => c.name === 'pane.open' && c.args[0] === 'https://news.example/story')");
    assert.equal((await calls('open')).length, opensBefore, 'no Browse tab from a chat link');
    assert.equal(await run("return document.documentElement.dataset.appMode;"), 'kairos');
    // Sign-in pages leave Kairos through the system browser.
    await run("import('/static/js/browserPane.js').then(m => m.openOutside('https://auth.example.com/authorize'));");
    await until("window.__browseStub.calls().some(c => c.name === 'pane.openExternal' && c.args[0] === 'https://auth.example.com/authorize')");
    // Back into Browse for the last step.
    await until("document.querySelector('#app-switcher')");
    await run(`return ${shell.pickApp('browse')};`);
    await until("document.querySelector('.browse-side.is-docked') && document.querySelector('.browse-tab')");
    // Back to Kairos: the logo's menu (there is no separate button any more).
    await run(`return ${shell.pickApp('kairos')};`);
    await until("document.documentElement.dataset.appMode === 'kairos'");
    await until("window.__browseStub.calls().filter(c => c.name === 'setVisible').at(-1)?.args[0] === false");

    assert.deepEqual(errors, [], 'Browse renderer errors');
    return 92;
  } finally {
    win.destroy();
  }
};
