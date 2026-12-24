// Page addresses in the real renderer (routes plan, 2026-12-09), against ui-smoke's backend in a plain window (no
// Electron preload, so this is the browser path; electron/lastAddress.js has its own checks in test_routes.cjs).
//   - a reload on a page's address opens that page: /calendar, /notes, /chats/<id>, /library/makes, Settings
//   - moving around pushes addresses; Back and Forward walk them, and a page that asks to stay keeps its address
//   - Settings has an address; Back closes it
//   - an unknown address opens Home with a short note; old links are rewritten (app-shell-checks has the full list)
//   - the window's open tabs come back after a reload, the open one included; Ctrl+Tab switches most recent first
module.exports = async ({ js, win, waitFor, delay, navigate, base }) => {
  const assert = require('node:assert/strict');
  const at = () => js('location.pathname + location.search');
  const view = () => js("document.getElementById('view-content')?.dataset.view || ''");
  const load = async address => {
    await win.loadURL(base + address);
    await waitFor("!!document.querySelector('#sidebar') && !document.documentElement.classList.contains('tab-transition')", 15000);
  };
  const settled = () => waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");
  const clearToasts = () => js("document.querySelector('#toast-host')?.replaceChildren(); true");

  // A clean slate: Kairos mode, no saved tabs.
  await load('/');
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('kairos:app-mode', 'kairos'); true");

  // -- A reload on an address opens its page --------------------------------------------------------------------------
  for (const [address, ready] of [
    ['/calendar', "document.getElementById('view-content').dataset.view === 'calendar'"],
    ['/notes', "document.getElementById('view-content').dataset.view === 'notes'"],
    ['/chats/abcdef123456', "!!document.querySelector('#chat-messages[data-session-id=\"abcdef123456\"]')"],
    ['/library/makes', "document.getElementById('view-content').dataset.view === 'library'"],
    ['/automations', "document.getElementById('view-content').dataset.view === 'tasks'"],
  ]) {
    await load(address);
    await waitFor(ready, 15000);
    assert.equal(await at(), address, `${address} keeps its address after loading`);
    await delay(800);   // the page's own reads finish first: a reload mid-read is a renderer error, not what this checks
    await js('location.reload(); true');
    await delay(300);
    await waitFor(`!!document.querySelector('#sidebar') && (${ready})`, 15000);
    assert.equal(await at(), address, `${address} survives a reload`);
  }
  console.log('PASS: routes: a reload lands on the page it left');

  // -- Moving around pushes; Back and Forward walk it ------------------------------------------------------------------
  // Start from an empty history: the checks before this one in the full run fill it to Chromium's 50-entry cap with scripted
  // moves, and there a second Back does nothing (measured 2026-12-13), which is not what this step is about.
  win.webContents.navigationHistory.clear();
  await load('/calendar');
  await waitFor("document.getElementById('view-content').dataset.view === 'calendar'");
  await navigate('notes');
  assert.equal(await at(), '/notes');
  await navigate('tasks');
  assert.equal(await at(), '/automations');
  await js('history.back(); true');
  await waitFor("document.getElementById('view-content').dataset.view === 'notes' && location.pathname === '/notes'");
  await js('history.back(); true');
  await waitFor("document.getElementById('view-content').dataset.view === 'calendar' && location.pathname === '/calendar'");
  await js('history.forward(); true');
  await waitFor("document.getElementById('view-content').dataset.view === 'notes' && location.pathname === '/notes'");
  await settled();
  console.log('PASS: routes: Back and Forward walk the pages');

  // A page that asks to stay keeps its address when Back is refused.
  await navigate('calendar');
  assert.equal(await at(), '/calendar');
  await js("import('/static/js/leaveGuard.js').then(m => { window.__routesGuard = m.registerLeaveGuard(() => false); return true; })");
  await js('history.back(); true');
  await delay(600);
  assert.equal(await view(), 'calendar', 'the page stays when it asks to');
  assert.equal(await at(), '/calendar', 'and so does its address');
  await js('window.__routesGuard(); delete window.__routesGuard; true');
  await js('history.back(); true');
  await waitFor("document.getElementById('view-content').dataset.view === 'notes' && location.pathname === '/notes'");
  await settled();
  console.log('PASS: routes: a page that asks to stay keeps its address');

  // -- Settings: its own address, and Back closes it -------------------------------------------------------------------
  const settingsOpen = "!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')";
  await js("document.querySelector('.sidebar-settings-btn').click(); true");
  await waitFor(settingsOpen, 10000);
  await waitFor("location.pathname.startsWith('/settings')", 5000);
  await js('history.back(); true');
  await waitFor(`!(${settingsOpen}) && location.pathname === '/notes'`, 5000);
  // Its Close button steps the address back too.
  await js("document.querySelector('.sidebar-settings-btn').click(); true");
  await waitFor(`${settingsOpen} && location.pathname.startsWith('/settings')`, 10000);
  await js("document.querySelector(\".settings-titlebar-btn[title='Close']\")?.click(); true");
  await waitFor(`!(${settingsOpen}) && location.pathname === '/notes'`, 5000);
  await js('history.forward(); true');   // Forward opens it again
  await waitFor(settingsOpen, 10000);
  await js("document.querySelector(\".settings-titlebar-btn[title='Close']\")?.click(); true");
  await waitFor(`!(${settingsOpen}) && location.pathname === '/notes'`, 5000);
  await load('/settings/appearance');
  await waitFor(settingsOpen, 10000);
  assert.equal(await at(), '/settings/appearance', 'Settings opens on its section address');
  console.log('PASS: routes: Settings has an address and Back closes it');

  // -- Unknown addresses and old links --------------------------------------------------------------------------------
  await load('/no-such-page');
  await waitFor("document.getElementById('view-content').dataset.view === 'home' && location.pathname === '/'", 15000);
  await waitFor("document.body.textContent.includes('That page does not exist.')", 5000);
  await clearToasts();
  await load('/?view=calendar');
  await waitFor("location.pathname === '/calendar' && document.getElementById('view-content').dataset.view === 'calendar'", 15000);
  console.log('PASS: routes: unknown addresses open Home with a note; old links get their new address');

  // -- Another account's last page is not reopened (a restart after that account's session ended) ---------------------
  const me = await js("JSON.parse(localStorage.getItem('kairos:last-address') || '{}').account || ''");
  assert.ok(me, 'the last address is kept with its account');
  await js("localStorage.setItem('kairos:last-address', JSON.stringify({ address: '/notes', account: 'someone-else' })); true");
  await load('/notes');
  await waitFor("document.getElementById('view-content').dataset.view === 'home' && location.pathname === '/'", 15000);
  await js(`localStorage.setItem('kairos:last-address', JSON.stringify({ address: '/notes', account: ${JSON.stringify(me)} })); true`);
  await load('/notes');
  await waitFor("document.getElementById('view-content').dataset.view === 'notes' && location.pathname === '/notes'", 15000);
  console.log("PASS: routes: another account's last page opens Home; its own comes back");

  // -- Open tabs come back; Ctrl+Tab switches most recent first -------------------------------------------------------
  const tabsApi = "import('/static/js/tabSwitcher.js')";
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); true");
  await load('/calendar');
  await waitFor("document.getElementById('view-content').dataset.view === 'calendar'", 15000);
  const opened = await js(`${tabsApi}.then(m => m.openTab('/notes')).then(t => JSON.stringify(t))`);
  await waitFor("location.pathname === '/notes' && document.getElementById('view-content').dataset.view === 'notes'").catch(async error => {
    throw new Error(error.message + ' ' + JSON.stringify({ opened, at: await at(), view: await view(), tabs: await js(`${tabsApi}.then(m => JSON.stringify(m.tabs()))`) }));
  });
  await js(`${tabsApi}.then(m => m.openTab('/chats/abcdef123456'))`);
  await waitFor("!!document.querySelector('#chat-messages[data-session-id=\"abcdef123456\"]') && location.pathname === '/chats/abcdef123456'", 15000);
  const routes = () => js(`${tabsApi}.then(m => m.tabs().map(t => t.route))`);
  assert.deepEqual(await routes(), ['/calendar', '/notes', '/chats/abcdef123456']);
  await delay(400);   // saved after a short pause
  await js('location.reload(); true');
  await delay(300);
  await waitFor("!!document.querySelector('#chat-messages[data-session-id=\"abcdef123456\"]')", 15000);
  assert.deepEqual(await routes(), ['/calendar', '/notes', '/chats/abcdef123456'], 'the open tabs come back after a reload');
  assert.equal(await js(`${tabsApi}.then(m => m.activeTab().route)`), '/chats/abcdef123456', 'the open one too');
  // Ctrl+Tab: the tab used before this one (Notes); letting go of Ctrl opens it.
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['control'] });
  await waitFor("!!document.getElementById('tab-switcher')", 3000);
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Control', modifiers: [] });
  await waitFor("!document.getElementById('tab-switcher') && location.pathname === '/notes' && document.getElementById('view-content').dataset.view === 'notes'", 10000);
  assert.equal(await js(`${tabsApi}.then(m => m.activeTab().route)`), '/notes');
  // A page that asks to stay keeps every tab as it was: switching and closing both ask first.
  await js("import('/static/js/leaveGuard.js').then(m => { window.__tabsGuard = m.registerLeaveGuard(() => false); return true; })");
  const before = await routes();
  assert.equal(await js(`${tabsApi}.then(m => m.switchToTab(m.tabs().find(t => t.route === '/calendar').id)).then(t => t === null)`), true, 'a refused switch');
  assert.equal(await js(`${tabsApi}.then(m => m.closeTab(m.activeTab().id)).then(t => t === null)`), true, 'a refused close');
  assert.deepEqual(await routes(), before, 'the tabs are unchanged');
  assert.equal(await js(`${tabsApi}.then(m => m.activeTab().route)`), '/notes');
  assert.equal(await at(), '/notes');
  await js('window.__tabsGuard(); delete window.__tabsGuard; true');
  // Moving inside a tab moves its address; it does not open another.
  await navigate('calendar');
  assert.deepEqual(await routes(), ['/calendar', '/notes', '/chats/abcdef123456'], 'Calendar was open: it switched to that tab');
  // Restart in a browser: "/" is Home, as a tab of its own beside the saved ones.
  await delay(400);
  await load('/');
  await waitFor("document.getElementById('view-content').dataset.view === 'home'", 15000);
  assert.deepEqual((await routes()).sort(), ['/', '/calendar', '/chats/abcdef123456', '/notes'], 'the saved tabs stay beside Home');
  assert.equal(await js(`${tabsApi}.then(m => m.activeTab().route)`), '/');
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); true");
  console.log('PASS: routes: open tabs come back after a reload; Ctrl+Tab switches most recent first');
};
