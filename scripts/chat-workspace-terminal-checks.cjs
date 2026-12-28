// The Terminal section of the chat's Workspace card (2.4.0, Designs/Chats "Terminal").
// Files: static/js/chatWorkspaceTerminal.js, static/css/chat-workspace-terminal.css, and its place in chatWorkspacePane.js.
// Run by chat-workspace-checks.cjs (`ui-smoke.cjs --chat-workspace-only`, and the full run).
//
// The demo backend (demo/fixtures.js, workspaceTerminalDemo) stands in for the two routes, each off until asked for, as the
// host features are: demoState.workspaceTerminal (your terminals, a made-up shell) and demoState.workspaceKairosRan (the
// read-only Kairos tab). Checked in Parchment and Night at the desktop width, and once at 1100 px (the card over the chat):
//   off      no Terminal section while the server refuses both routes.
//   yours    Terminal sits between Document and Website; opening it starts "Terminal 1" in the folder the card shows; what
//            is typed reaches the shell and its answer is drawn; + starts "Terminal 2"; Clear empties the screen; a tab's
//            close button ends its shell; the foot line names the shell; the shells are still there when the card reopens.
//   Kairos   the tab after yours, with Kip's mark: newest request first, the time and request faint, each command and its
//            result, a failed result in gold; no prompt, no Clear, no close button; its own foot line.
//   rename   right-click a tab of yours (or Shift+F10, or the context-menu key): a menu with Rename; the name is typed in
//            the tab; only Enter saves, Escape or clicking away cancels (nothing is sent), an empty name restores "Terminal N"; the name is the server's, so it is
//            there when the card reopens. The Kairos tab has no menu.
//   alone    with only the Kairos route, the section has the Kairos tab and no + (no terminal of yours); one quiet line
//            at the end when older requests were left out, and one quiet line alone before Kairos ran anything.
//   yours only  with no Kairos tab, closing your last terminal leaves a blank body and the +; a fifth terminal is
//            refused with the standard toast.
// Pictures go to CHAT_WORKSPACE_SHOTS (default data/ui-review/chat-workspace), named term-*.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.CHAT_WORKSPACE_SHOTS || path.join(root, 'data', 'ui-review', 'chat-workspace');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const key = async (name, code, vk) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const pane = '.chat-workspace-pane', panel = '#chat-side-panel', term = `${pane} .cwt`;
  const button = '.chat-pane-icon[aria-label="Workspace"]', tools = '.chat-phone-tools > button[aria-label="Chat tools"]';
  const menuRow = "[...document.querySelectorAll('.chat-phone-tools .overflow-menu button')].find(b => b.textContent.trim() === 'Workspace')";
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
  };
  const openPane = async narrow => {
    if (!narrow) { await waitFor(`(() => { const b = document.querySelector(${q(button)}); return !!b && !b.hidden; })()`); await click(button); }
    else {
      await delay(400);
      await click(tools);
      await waitFor(`(() => { const b = ${menuRow}; return !!b && b.getClientRects().length > 0; })()`);
      await js(`${menuRow}.click()`);
    }
    await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
  };
  const closePane = async () => {
    await js(`document.querySelector('${panel} .sp-close').click(), true`);
    await waitFor(`!document.querySelector(${q(pane)})`);
    await js("import('/static/js/chatWorkspacePane.js').then(m => (m.forgetWorkspaceTabs(), true))");
  };
  const modes = () => js(`(() => { const group = [...document.querySelectorAll('${panel} .cw-modes')].find(n => n.getClientRects().length); return [...group.children].map(b => b.dataset.id + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')); })()`);
  const pickMode = id => js(`(() => { const b = [...document.querySelectorAll('${panel} .cw-modes [data-id=${q(id)}]')].find(n => n.getClientRects().length); if (!b) throw Error('No view button ' + ${q(id)}); b.focus(); b.click(); return true; })()`);
  const tabs = () => js(`[...document.querySelectorAll('${term} .cwt-tab')].map(t => t.querySelector('.cwt-tab-main').textContent + (t.classList.contains('on') ? '*' : ''))`);
  const shown = selector => js(`(() => { const n = document.querySelector(${q(selector)}); return !!n && n.getClientRects().length > 0; })()`);
  // What the selected terminal's screen reads, line by line.
  const screen = () => js(`[...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].map(n => n.textContent).join('\\n')`);
  const box = selector => js(`(() => { const r = document.querySelector(${q(selector)}).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  const sideways = () => js(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page');
    for (const n of document.querySelectorAll('${term}, ${term} *')) { if (n.closest('.xterm, .cwt-tabs, .cwt-ran') || !n.getClientRects().length) continue;
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'visible') out.push((n.className || n.tagName) + ' ' + n.scrollWidth + ' > ' + n.clientWidth); }
    return out.slice(0, 5); })()`);
  const shells = () => Object.values(demoState.workspaceTerminals || {});
  const type = async text => { await win.webContents.debugger.sendCommand('Input.insertText', { text }); await key('Enter', 'Enter', 13); };
  const insert = text => win.webContents.debugger.sendCommand('Input.insertText', { text });
  const shiftF10 = async () => {
    const base = { key: 'F10', code: 'F10', windowsVirtualKeyCode: 121, nativeVirtualKeyCode: 121, modifiers: 8 };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const menu = '.rd-conversation-menu[role="menu"]';
  const menuRows = () => js(`[...document.querySelectorAll('${menu} [role="menuitem"] > span:last-child')].map(n => n.textContent)`);
  const rightClick = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); const r = n.getBoundingClientRect();
    return !n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: Math.round(r.left + 20), clientY: Math.round(r.top + 17) })); })()`);
  const pickRename = async () => {
    await waitFor(`!!document.querySelector(${q(menu)})`);
    await js(`document.querySelector('${menu} [role="menuitem"]').click(), true`);
    await waitFor(`document.activeElement?.classList.contains('cwt-tab-name')`);
  };
  const field = `${term} .cwt-tab-name`;
  const ranLines = () => js(`[...document.querySelectorAll('${term} .cwt-ran .cwt-line')].map(n => [n.className.replace('cwt-line is-', ''), n.textContent])`);
  const reread = async () => { await pickMode('code'); await pickMode('terminal'); await delay(400); };

  try {
    // -- off: the server refuses both routes, so there is no Terminal section --------------------------------------------------
    demoState.workspaceTerminal = false; demoState.workspaceKairosRan = false; demoState.workspaceTerminals = {};
    win.setContentSize(1440, 900); await delay(400);
    await setTheme('default');
    await openChat('s1');
    await openPane(false);
    await delay(500);
    assert.deepEqual(await modes(), ['code*', 'changes', 'document', 'website'], 'off: no Terminal section: ' + await modes());
    await closePane();

    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      demoState.workspaceTerminal = true; demoState.workspaceKairosRan = true; demoState.workspaceTerminals = {};
      await setTheme(theme);
      await openChat('s1');
      await openPane(false);
      await waitFor(`!![...document.querySelectorAll('${panel} .cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length)`);
      assert.deepEqual(await modes(), ['code*', 'changes', 'document', 'terminal', 'website'], `${look}: Terminal sits between Document and Website: ` + await modes());
      assert.equal(shells().length, 0, `${look}: no shell starts before the section is opened`);

      // -- your terminal: it starts by itself, in the folder the card shows --------------------------------------------------
      const codeWidth = await js(`Math.round(document.querySelector(${q(panel)}).getBoundingClientRect().width)`);
      await pickMode('terminal');
      await waitFor(`document.querySelector(${q(pane)})?.dataset.mode === 'terminal' && document.querySelectorAll('${term} .cwt-tab').length === 2`);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'Kairos'], `${look}: your terminal, then the Kairos tab: ` + await tabs());
      assert.deepEqual(shells().map(t => [t.chat, t.root]), [['s1', 'folder']], `${look}: it starts in the folder the card shows`);
      await waitFor(`[...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].some(n => n.textContent.includes('capstone>'))`, 8000);
      assert.ok(!(await shown(`${pane} .cw-filebar`)), `${look}: the open-files strip steps aside`);
      assert.equal(await js(`document.querySelector('${term} .cwt-foot').textContent`), 'PowerShell · starts in capstone', `${look}: the foot line names the shell and the folder the terminal starts in, as the card names it`);
      assert.deepEqual([(await box(`${term} .cwt-bar`)).h, (await box(`${term} .cwt-foot`)).h, (await box(`${term} .cwt-tab.on`)).h], [34, 28, 34], `${look}: a 34 px tab line and a 28 px foot line`);
      assert.ok(await shown(`${term} .cwt-clear`) && await shown(`${term} .cwt-new`), `${look}: Clear and + are there`);
      assert.equal(await js(`document.querySelector('${term} .cwt-tab.on .cwt-tab-x').getAttribute('aria-label')`), 'Close Terminal 1');
      // Typing reaches the shell, and what it answers is drawn. The screen was fitted to the card.
      await js(`document.querySelector('${term} .cwt-screen:not([hidden]) .xterm-helper-textarea').focus(), true`);
      await type('npm test');
      await waitFor(`[...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].some(n => n.textContent.includes('12 passed, 0 failed'))`, 8000)
        .catch(async () => assert.fail(`${look}: the typed command was answered, not: ` + await screen()));
      assert.ok(/capstone> npm test/.test(await screen()), `${look}: the typed command is on the screen: ` + await screen());
      // The terminal library's black backing never shows at the screen's edges, where they fall between two pixels.
      assert.equal(await js(`getComputedStyle(document.querySelector('${term} .cwt-screen:not([hidden]) .xterm-viewport')).backgroundColor`), 'rgba(0, 0, 0, 0)', `${look}: no black under the screen`);
      assert.ok(shells()[0].cols > 20 && shells()[0].rows > 5, `${look}: the shell was told the screen's size: ${shells()[0].rows} x ${shells()[0].cols}`);
      const colours = await js(`({ ground: getComputedStyle(document.querySelector('${term} .cwt-body')).backgroundColor, tab: getComputedStyle(document.querySelector('${term} .cwt-tab.on')).backgroundColor })`);
      assert.equal(colours.tab, colours.ground, `${look}: the chosen tab wears the screen's ground`);
      // The card's own look (the Workspace boards with David's colours): the side panel's surface under the tab line, the open
      // tab with the gold underline an open file's tab has, the section's icon in the switch, the card as wide as it is in Code.
      const card = await js(`(() => { const of = n => getComputedStyle(n), probe = document.createElement('span'); document.querySelector(${q(term)}).append(probe);
        const token = value => { probe.style.background = value; return of(probe).backgroundColor; };
        probe.className = 'cw-tab on'; const fileTab = of(probe).boxShadow; probe.className = '';
        const p = document.querySelector(${q(panel)}), seg = [...p.querySelectorAll('.cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length);
        const out = { bar: of(document.querySelector('${term} .cwt-bar')).backgroundColor, idle: of(document.querySelector('${term} .cwt-tab:not(.on)')).backgroundColor, foot: of(document.querySelector('${term} .cwt-foot')).backgroundColor,
          underline: of(document.querySelector('${term} .cwt-tab.on')).boxShadow, idleLine: of(document.querySelector('${term} .cwt-tab:not(.on)')).boxShadow, fileTab,
          panel: of(p).backgroundColor, surface: token('var(--rd-surface-solid, var(--rd-surface))'), ground: token('var(--rd-ground)'), gold: token('var(--rd-gold, var(--accent))'),
          icon: seg.querySelector('.cw-mode-icon svg path')?.getAttribute('d') || '', label: seg.querySelector('.cw-mode-label')?.textContent || '', width: Math.round(p.getBoundingClientRect().width) };
        probe.remove(); return out; })()`);
      const CLEAR = 'rgba(0, 0, 0, 0)';
      assert.deepEqual([card.bar, card.idle, card.foot], [CLEAR, CLEAR, CLEAR], `${look}: the tab line, a tab that is not open and the foot line have no fill of their own`);
      assert.equal(card.panel, card.surface, `${look}: so they show the side panel's surface`);
      assert.equal(colours.ground, card.ground, `${look}: the screen and the open tab are on the page ground`);
      assert.ok(card.underline !== 'none' && card.underline.includes(card.gold) && card.underline === card.fileTab, `${look}: the open tab has the gold underline an open file's tab has: ${card.underline} / ${card.fileTab}`);
      assert.equal(card.idleLine, 'none', `${look}: only the open tab is underlined`);
      assert.deepEqual([card.icon, card.label], ['M8 10l3 2-3 2M13 14h3', 'Terminal'], `${look}: the switch shows the board's Terminal icon and its word`);
      assert.equal(card.width, codeWidth, `${look}: the card keeps the width it has in Code`);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways`);
      await shot(`term-yours-${look}`);

      // -- a second terminal, and back -------------------------------------------------------------------------------------
      await click(`${term} .cwt-new`);
      await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 3`);
      assert.deepEqual(await tabs(), ['Terminal 1', 'Terminal 2*', 'Kairos'], `${look}: + adds a terminal before the Kairos tab: ` + await tabs());
      await waitFor(`[...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].some(n => n.textContent.includes('capstone>'))`, 8000);
      assert.ok(!/npm test/.test(await screen()), `${look}: the new terminal has its own screen`);
      await click(`${term} .cwt-tab:first-child .cwt-tab-main`);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'Terminal 2', 'Kairos']);
      assert.ok(/12 passed, 0 failed/.test(await screen()), `${look}: the first terminal kept its screen`);
      // Clear empties the screen (the shell goes on).
      await click(`${term} .cwt-clear`);
      await waitFor(`![...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].some(n => n.textContent.includes('12 passed'))`, 4000)
        .catch(async () => assert.fail(`${look}: Clear empties the screen, not: ` + await screen()));
      assert.equal(shells().filter(t => !t.ended).length, 2, `${look}: Clear ends nothing`);

      // -- rename: right-click a tab, Rename, and the name is typed in the tab ------------------------------------------------
      const second = `${term} .cwt-tab:nth-child(2)`;
      assert.equal(await rightClick(`${second} .cwt-tab-main`), true, `${look}: the tab takes the right-click`);
      await waitFor(`!!document.querySelector(${q(menu)})`);
      assert.deepEqual(await menuRows(), ['Rename'], `${look}: a small menu with Rename: ` + await menuRows());
      assert.equal(await js(`document.querySelector(${q(menu)}).getAttribute('aria-label')`), 'Terminal 2 actions');
      await shot(`term-menu-${look}`);
      await pickRename();
      assert.ok(!(await js(`!!document.querySelector(${q(menu)})`)), `${look}: the menu is gone`);
      assert.deepEqual(await js(`(() => { const f = document.querySelector(${q(field)}); return [f.value, f.selectionStart, f.selectionEnd, f.getAttribute('aria-label'), !!f.closest('.cwt-tab:nth-child(2)')]; })()`),
        ['Terminal 2', 0, 10, 'Rename Terminal 2', true], `${look}: the name is edited in its own tab, all of it selected`);
      assert.equal((await box(field)).h, 24, `${look}: a 24 px field inside the 34 px tab`);
      assert.equal((await box(`${term} .cwt-bar`)).h, 34, `${look}: the tab line keeps its height while a name is typed`);
      await insert('dev  server');
      await shot(`term-rename-${look}`);
      await key('Enter', 'Enter', 13);
      await waitFor(`!document.querySelector(${q(field)}) && document.querySelector('${second} .cwt-tab-main')?.textContent === 'dev server'`);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'dev server', 'Kairos'], `${look}: Enter saves the name; the chosen tab stays: ` + await tabs());
      assert.equal(shells()[1].name, 'dev server', `${look}: the server holds the name`);
      assert.equal(await js(`document.querySelector('${second} .cwt-tab-x').getAttribute('aria-label')`), 'Close dev server');
      assert.ok(await js(`document.activeElement === document.querySelector('${second} .cwt-tab-main')`), `${look}: focus is back on the tab`);
      // Shift+F10 opens the menu under the tab; Escape in the field cancels, and neither closes the card.
      await shiftF10();
      await waitFor(`!!document.querySelector(${q(menu)})`).catch(() => assert.fail(`${look}: Shift+F10 opens the tab's menu`));
      assert.ok(await js(`(() => { const m = document.querySelector(${q(menu)}).getBoundingClientRect(), t = document.querySelector(${q(second)}).getBoundingClientRect();
        return m.top >= t.bottom - 1 && Math.abs(m.left - t.left) < 4 && document.activeElement === document.querySelector('${menu} [role="menuitem"]'); })()`), `${look}: under its tab, with Rename focused`);
      await pickRename();
      await insert('thrown away');
      await key('Escape', 'Escape', 27);
      await waitFor(`!document.querySelector(${q(field)})`);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'dev server', 'Kairos'], `${look}: Escape cancels: ` + await tabs());
      assert.ok(await js(`!!document.querySelector(${q(term)}) && document.activeElement === document.querySelector('${second} .cwt-tab-main')`), `${look}: and the card is still open, focus on the tab`);
      assert.equal(shells()[1].name, 'dev server');
      // Clicking away cancels too (David, 2026-12-17): the old name stays and nothing is sent to the server.
      const sent = shells()[1].renames;
      assert.equal(sent, 1, `${look}: one rename was sent so far (Enter's): ${sent}`);
      await rightClick(`${second} .cwt-tab-main`);
      await pickRename();
      await insert('left behind');
      assert.equal(await js(`document.querySelector(${q(field)}).value`), 'left behind', `${look}: a new name is typed`);
      await click(`${term} .cwt-tab:nth-child(1) .cwt-tab-main`);
      await waitFor(`!document.querySelector(${q(field)})`).catch(() => assert.fail(`${look}: clicking away closes the name field`));
      await delay(250);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'dev server', 'Kairos'], `${look}: clicking away keeps the old name: ` + await tabs());
      assert.deepEqual([shells()[1].name, shells()[1].renames], ['dev server', sent], `${look}: and no rename was sent`);
      // The name is the server's: the card closed and opened again still reads it.
      await closePane();
      await openPane(false);
      await waitFor(`!![...document.querySelectorAll('${panel} .cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length)`);
      await pickMode('terminal');
      await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 3`);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'dev server', 'Kairos'], `${look}: the name is kept when the card reopens: ` + await tabs());
      // The context-menu key opens the menu too; Escape closes it. An empty name restores the default.
      await js(`document.querySelector('${second} .cwt-tab-main').focus(), true`);
      await key('ContextMenu', 'ContextMenu', 93);
      await waitFor(`!!document.querySelector(${q(menu)})`).catch(() => assert.fail(`${look}: the context-menu key opens the tab's menu`));
      assert.equal(await js(`document.querySelector(${q(menu)}).getAttribute('aria-label')`), 'dev server actions');
      await key('Escape', 'Escape', 27);
      await waitFor(`!document.querySelector(${q(menu)})`);
      assert.ok(await js(`!!document.querySelector(${q(term)})`), `${look}: Escape closes the menu, not the card`);
      await rightClick(`${second} .cwt-tab-main`);
      await pickRename();
      await js(`(() => { const f = document.querySelector(${q(field)}); f.select(); return true; })()`);
      await key('Backspace', 'Backspace', 8);
      assert.equal(await js(`document.querySelector(${q(field)}).value`), '', `${look}: the field is emptied`);
      await key('Enter', 'Enter', 13);
      await waitFor(`!document.querySelector(${q(field)}) && document.querySelector('${second} .cwt-tab-main')?.textContent === 'Terminal 2'`)
        .catch(async () => assert.fail(`${look}: an empty name restores the default, not: ` + await tabs()));
      assert.equal(shells()[1].name, '', `${look}: the server dropped the name`);
      // The Kairos tab is not yours to rename.
      await rightClick(`${term} .cwt-tab-kairos .cwt-tab-main`);
      await delay(150);
      assert.ok(!(await js(`!!document.querySelector(${q(menu)})`)), `${look}: the Kairos tab has no menu`);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways after renaming`);

      // -- the Kairos tab: what Kairos ran, read only ------------------------------------------------------------------------
      await click(`${term} .cwt-tab-kairos .cwt-tab-main`);
      await waitFor(`document.querySelectorAll('${term} .cwt-ran .cwt-line').length > 0`);
      assert.deepEqual(await tabs(), ['Terminal 1', 'Terminal 2', 'Kairos*']);
      const ran = await js(`[...document.querySelectorAll('${term} .cwt-ran .cwt-line')].map(n => [n.className.replace('cwt-line is-', ''), n.textContent])`);
      assert.deepEqual(ran.map(line => line[0]), ['request', 'command', 'result', 'command', 'result', 'gap', 'request', 'command', 'result', 'command', 'failed', 'command', 'result'], `${look}: newest request first, each command and its result: ` + JSON.stringify(ran));
      assert.ok(/^\S.*  Make the hero title 18 px higher\.$/.test(ran[0][1]), `${look}: the time, then the request: ` + ran[0][1]);
      assert.ok(/^\d{1,2}:\d{2}\s[AP]M  Make/.test(ran[0][1]), `${look}: a time today is AM/PM alone: ` + ran[0][1]);
      const stamps = await js(`import('/static/js/chatWorkspaceTerminal.js').then(m => { const day = new Date(); day.setDate(day.getDate() - 3); day.setHours(16, 12, 0, 0);
        const midnight = new Date(); midnight.setHours(0, 0, 0, 0); return [m.timeLabel(day.getTime() / 1000), m.timeLabel(day.getTime()), m.timeLabel(midnight.getTime() / 1000 - 60), m.timeLabel(midnight.getTime() / 1000), m.timeLabel(0)]; })`);
      assert.ok(/^[A-Z][a-z]{2} \d{1,2}, 4:12\sPM$/.test(stamps[0]) && stamps[1] === stamps[0], `${look}: an older day reads its date, then the time: ` + stamps);
      assert.ok(/^[A-Z][a-z]{2} \d{1,2}, 11:59\sPM$/.test(stamps[2]) && /^12:00\sAM$/.test(stamps[3]) && stamps[4] === '', `${look}: the date for anything before today: ` + stamps);
      assert.ok(!ran.some(line => line[0] === 'note'), `${look}: no quiet line while nothing was left out`);
      assert.deepEqual([ran[1][1], ran[2][1], ran[10][1]], ['> npm run build', '  built in 2.4 s', '  1 error  src/App.jsx:8'], `${look}: a command and its result line`);
      const ink = await js(`(() => { const of = kind => getComputedStyle(document.querySelector('${term} .cwt-line.is-' + kind)).color, probe = document.createElement('span');
        probe.style.color = 'var(--accent)'; document.querySelector(${q(term)}).append(probe); const gold = getComputedStyle(probe).color; probe.remove();
        return { request: of('request'), command: of('command'), result: of('result'), failed: of('failed'), gold }; })()`);
      assert.equal(ink.failed, ink.gold, `${look}: a failed result is gold`);
      assert.equal(new Set([ink.request, ink.command, ink.result, ink.failed]).size, 4, `${look}: the request is faint, the command ink, the result dim: ` + JSON.stringify(ink));
      assert.ok(!(await shown(`${term} .cwt-clear`)), `${look}: the Kairos tab has no Clear`);
      assert.ok(!(await js(`!!document.querySelector('${term} .cwt-tab-kairos .cwt-tab-x')`)), `${look}: and no close button`);
      assert.ok(!(await shown(`${term} .xterm`)) && !(await js(`!!document.querySelector('${term} .cwt-ran :is(input, textarea, [contenteditable])')`)), `${look}: and no prompt`);
      assert.ok(await shown(`${term} .cwt-new`), `${look}: + stays beside it`);
      assert.ok(await shown(`${term} .cwt-kip`), `${look}: it wears Kip's mark`);
      assert.deepEqual(await box(`${term} .cwt-kip`), { w: 20, h: 20 });
      assert.equal(await js(`document.querySelector('${term} .cwt-foot').textContent`), 'What Kairos ran in this chat · read only', `${look}: its foot line`);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways on the Kairos tab`);
      await shot(`term-kairos-${look}`);

      // -- closing a tab ends its shell; the others stay, and come back with the card ----------------------------------------
      await click(`${term} .cwt-tab:nth-child(2) .cwt-tab-x`);
      await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 2`);
      assert.deepEqual(await tabs(), ['Terminal 1', 'Kairos*'], `${look}: the closed terminal's tab is gone: ` + await tabs());
      assert.deepEqual(shells().map(t => [t.number, t.ended]), [[1, false], [2, true]], `${look}: and its shell has ended`);
      await closePane();
      assert.equal(shells().filter(t => !t.ended).length, 1, `${look}: closing the card ends no shell`);
      await openPane(false);
      await waitFor(`!![...document.querySelectorAll('${panel} .cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length)`);
      await pickMode('terminal');
      await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 2`);
      assert.deepEqual(await tabs(), ['Terminal 1*', 'Kairos'], `${look}: the running terminal is back: ` + await tabs());
      await waitFor(`[...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].some(n => n.textContent.includes('12 passed, 0 failed'))`, 8000)
        .catch(async () => assert.fail(`${look}: with what it showed, not: ` + await screen()));
      assert.equal(shells().length, 2, `${look}: and no new shell was started`);
      // Closing the last one leaves the Kairos tab; no terminal starts by itself again.
      await click(`${term} .cwt-tab:first-child .cwt-tab-x`);
      await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 1`);
      assert.deepEqual(await tabs(), ['Kairos*']);
      await pickMode('code'); await pickMode('terminal'); await delay(400);
      assert.equal(shells().length, 2, `${look}: coming back to the section starts nothing`);
      await closePane();
    }

    // -- only the Kairos route (your terminals refused): the section has the Kairos tab alone ---------------------------------
    demoState.workspaceTerminal = false; demoState.workspaceKairosRan = true; demoState.workspaceTerminals = {};
    await setTheme('default');
    await openChat('s1');
    await openPane(false);
    await waitFor(`!![...document.querySelectorAll('${panel} .cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length)`);
    await pickMode('terminal');
    await waitFor(`document.querySelectorAll('${term} .cwt-ran .cwt-line').length > 0`);
    assert.deepEqual(await tabs(), ['Kairos*'], 'Kairos alone: ' + await tabs());
    assert.ok(!(await shown(`${term} .cwt-new`)) && !(await shown(`${term} .cwt-clear`)), 'Kairos alone: no + and no Clear');
    assert.equal(shells().length, 0, 'Kairos alone: no shell is asked for');
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(theme);
      // Older requests were left out: one quiet line at the end of the list.
      demoState.workspaceKairosRan = 'more';
      await reread();
      await waitFor(`!!document.querySelector('${term} .cwt-ran .cwt-line.is-note')`);
      const more = await ranLines();
      assert.deepEqual(more.slice(-2), [['gap', ' '], ['note', "Older commands aren't shown"]], `${look}: one quiet line at the end: ` + JSON.stringify(more.slice(-3)));
      assert.equal(more.filter(line => line[0] === 'note').length, 1);
      assert.equal(more.length, 15, `${look}: after everything that is shown`);
      const quiet = await js(`({ note: getComputedStyle(document.querySelector('${term} .cwt-line.is-note')).color, request: getComputedStyle(document.querySelector('${term} .cwt-line.is-request')).color,
        command: getComputedStyle(document.querySelector('${term} .cwt-line.is-command')).color })`);
      assert.ok(quiet.note === quiet.request && quiet.note !== quiet.command, `${look}: in the faint ink: ` + JSON.stringify(quiet));
      await js(`(() => { const n = document.querySelector('${term} .cwt-ran'); n.scrollTop = n.scrollHeight; return true; })()`);
      await shot(`term-kairos-more-${look}`);
      // Before Kairos has run anything: one quiet line alone.
      demoState.workspaceKairosRan = 'none';
      await reread();
      await waitFor(`document.querySelectorAll('${term} .cwt-ran .cwt-line').length === 1`);
      assert.deepEqual(await ranLines(), [['note', 'Commands Kairos runs in this chat show up here']], `${look}: nothing run yet`);
      assert.equal(await js(`getComputedStyle(document.querySelector('${term} .cwt-line.is-note')).color`), quiet.note, `${look}: the same quiet ink`);
      assert.deepEqual(await tabs(), ['Kairos*']);
      assert.equal(await js(`document.querySelector('${term} .cwt-foot').textContent`), 'What Kairos ran in this chat · read only');
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways`);
      await shot(`term-kairos-none-${look}`);
      demoState.workspaceKairosRan = true;
    }
    await setTheme('default');
    await closePane();

    // -- only your terminals (no Kairos tab): closing the last one leaves a blank body and the + ------------------------------
    demoState.workspaceTerminal = true; demoState.workspaceKairosRan = false; demoState.workspaceTerminals = {};
    await openChat('s1');
    await openPane(false);
    await waitFor(`!![...document.querySelectorAll('${panel} .cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length)`);
    await pickMode('terminal');
    await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 1`);
    assert.deepEqual(await tabs(), ['Terminal 1*'], 'yours only: no Kairos tab: ' + await tabs());
    await click(`${term} .cwt-tab:first-child .cwt-tab-x`);
    await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === 0`);
    assert.ok(await shown(`${term} .cwt-new`) && !(await shown(`${term} .cwt-clear`)), 'yours only: the + stays, Clear goes');
    assert.ok(!(await shown(`${term} .cwt-screen`)) && !(await shown(`${term} .cwt-ran`)) && !(await shown(`${term} .xterm`)), 'yours only: the body is blank');
    assert.equal(await js(`document.querySelector('${term} .cwt-body').innerText.trim() + document.querySelector('${term} .cwt-foot').textContent`), '', 'yours only: nothing is written in it');
    assert.equal(await js(`document.querySelector(${q(pane)}).dataset.mode`), 'terminal', 'yours only: the section stays');
    await reread();
    assert.equal(shells().length, 1, 'yours only: coming back starts nothing');
    await shot('term-blank-parchment');
    // + starts terminals again, up to four; a fifth cannot start, and the standard toast says why.
    for (let count = 1; count <= 4; count++) {
      await waitFor(`!document.querySelector('${term} .cwt-new').disabled`);
      await click(`${term} .cwt-new`);
      await waitFor(`document.querySelectorAll('${term} .cwt-tab').length === ${count}`);
    }
    assert.deepEqual(await tabs(), ['Terminal 1', 'Terminal 2', 'Terminal 3', 'Terminal 4*']);
    await js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()), true");
    await waitFor(`!document.querySelector('${term} .cwt-new').disabled`);
    await click(`${term} .cwt-new`);
    await waitFor(`!!document.querySelector('#toast-host .toast.error')`).catch(() => assert.fail('a terminal that cannot start says why in a toast'));
    assert.equal(await js("document.querySelector('#toast-host .toast.error').textContent"), 'You can open up to four terminals in a chat. Close one first.');
    assert.deepEqual(await tabs(), ['Terminal 1', 'Terminal 2', 'Terminal 3', 'Terminal 4*'], 'a refused terminal adds no tab');
    await js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()), true");
    await closePane();
    demoState.workspaceKairosRan = true;

    // -- 1100 px: the card lies over the chat; the section is the same ---------------------------------------------------------
    demoState.workspaceTerminal = true; demoState.workspaceTerminals = {};
    win.setContentSize(1100, 900); await delay(400);
    await openChat('s1');
    await openPane(true);
    await waitFor(`!![...document.querySelectorAll('${panel} .cw-modes [data-id="terminal"]')].find(n => n.getClientRects().length)`);
    await pickMode('terminal');
    await waitFor(`[...document.querySelectorAll('${term} .cwt-screen:not([hidden]) .xterm-rows > div')].some(n => n.textContent.includes('capstone>'))`, 8000);
    assert.deepEqual(await tabs(), ['Terminal 1*', 'Kairos'], '1100 px: ' + await tabs());
    assert.deepEqual(await sideways(), [], '1100 px: nothing sticks out sideways');
    await shot('term-yours-parchment-1100');
    await closePane();
  } finally {
    demoState.workspaceTerminal = undefined; demoState.workspaceKairosRan = undefined; demoState.workspaceTerminals = {};
    await js(`document.querySelector('${panel} .sp-close')?.click(), true`).catch(() => {});
    await js("import('/static/js/chatWorkspacePane.js').then(m => (m.forgetWorkspaceTabs(), true))").catch(() => {});
    await setTheme(startTheme);
    win.setContentSize(1440, 900);
  }
};
