// The Website section of the chat's Workspace card as drawn (2.4.0, Designs/Chats "Website"), and the card's width rules.
// Files: static/js/chatWorkspaceSite.js, static/css/chat-workspace-site.css, chatWorkspacePreview.js (which decides what is
// drawn), forgeAppPreview.js (the viewer, bare), and the card's own rules in chat-workspace.css and chatSidePanel.js.
// Run by chat-workspace-checks.cjs (`ui-smoke.cjs --chat-workspace-only`, and the full run).
//
// The demo backend (demo/fixtures.js) stands in for the chat's app routes; demoState.workspaceWebsite plays host feature
// workspace_website (a check sets it where the feature matters). Checked in Parchment and Night at 1440 px:
//   off      with the feature off the section is the view as before (no line, no card parts).
//   not running   the 44 px line (Reload off, "Not running" with a quiet dot, Desktop / Phone, Open in the browser off, no
//            Stop), "Nothing is running yet", the command as found ("npm run dev"), gold Start, "Open a file instead"; the
//            foot says where the command was found.
//   start    Start from the keyboard asks first (Forge's approval); while it waits the foot says so and Start is off.
//   running  the address ("localhost:5173") with the running dot, Stop, the page in a framed view 12 px clear of the card;
//            the foot: the command and how long it has run, and the view's size; Phone is 390 px of page; Reload and a
//            write in the folder load the page again; Stop from the keyboard goes back, the focus stays in the section.
//   stopped  a site that ended by itself: the foot says so and the last lines it printed show under "Output".
//   a file   "Open a file instead" shows the plain page under the same line (no Tablet); "Run the site" comes back.
//   refused  the server's reason, and nothing to press.
//   a desktop app   (demoState.workspaceDesktopApp plays host feature workspace_desktop_app) its own script is found
//            ("npm run electron"); started, the line reads "Orbit · desktop app" with Restart and Stop (no sizes, no Open);
//            "Running in its own window", the command and how long it has run, gold Show window and Restart, its last
//            lines under "Output"; the foot names where the command was found and "Desktop app". Show window asks the
//            server; Restart starts it again; Stop goes back to "Nothing is running yet".
// Then the card's width rules (Chats spec, The card): under 1100 px of window the card slides over the chat with a dimmed
// backdrop (a click on it closes the card); under 700 px of card width the section words drop and are tooltips; under
// 520 px Fill hides and the Files tree is behind the Files button at the left of the tabs.
// Pictures go to CHAT_WORKSPACE_SHOTS (default data/ui-review/chat-workspace), named site-*.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.CHAT_WORKSPACE_SHOTS || path.join(root, 'data', 'ui-review', 'chat-workspace');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const key = async (name, code, vk, modifiers = 0) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const enter = async () => {
    const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '\r' });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const mouse = (type, x, y) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'mouse' });
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const pane = '.chat-workspace-pane', panel = '#chat-side-panel', site = `${pane} .cws`, app = `${pane} .cw-app`;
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
  const pickMode = id => js(`(() => { const b = [...document.querySelectorAll('${panel} .cw-modes [data-id=${q(id)}]')].find(n => n.getClientRects().length); if (!b) throw Error('No view button ' + ${q(id)}); b.focus(); b.click(); return true; })()`);
  const state = () => js(`(() => { const n = document.querySelector(${q(site)}); return !n || n.hidden || !n.getClientRects().length ? 'hidden' : n.dataset.state || ''; })()`);
  const shown = selector => js(`(() => { const n = document.querySelector(${q(selector)}); return !!n && n.getClientRects().length > 0; })()`);
  const box = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; })()`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent ?? null`);
  const active = () => js("(() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.textContent.trim() || a.className) : ''; })()");
  // The line, as a person reads it: each control with its state.
  const lineOf = () => js(`(() => { const l = document.querySelector('${site} .cws-line'), on = n => !n.hidden && n.getClientRects().length > 0;
    return { reload: l.querySelector('.cws-reload').disabled ? 'off' : 'on', address: l.querySelector('.cws-addr-text').textContent, dot: l.querySelector('.cws-addr').dataset.state,
      sizes: [...l.querySelectorAll('.cws-sizes button')].map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')), open: l.querySelector('.cws-open').disabled ? 'off' : 'on',
      stop: on(l.querySelector('.cws-stop')), order: [...l.children].filter(on).map(n => n.getAttribute('aria-label') || n.textContent.trim()) }; })()`);
  const tones = () => js(`(() => { const p = document.querySelector(${q(panel)}), probe = document.createElement('i'); p.append(probe);
    const token = value => { probe.style.background = value; return getComputedStyle(probe).backgroundColor; }, fill = s => { const n = p.querySelector(s); return n ? getComputedStyle(n).backgroundColor : null; };
    const out = { accent: token('var(--accent)'), success: token('var(--success)'), ground: token('var(--rd-ground)'), start: fill('.cws-start'), dot: fill('.cws-dot'), address: fill('.cws-addr') };
    probe.remove(); return out; })()`);
  const sideways = () => js(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page');
    for (const n of document.querySelectorAll('${site}, ${site} *')) { if (!n.getClientRects().length) continue;
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'visible') out.push((n.className || n.tagName) + ' ' + n.scrollWidth + ' > ' + n.clientWidth); }
    return out.slice(0, 5); })()`);
  const approve = async () => {
    await waitFor("!!document.querySelector('.forge-app-approval .forge-app-command')", 6000);
    assert.match(await js("document.querySelector('.forge-app-approval .forge-app-command').textContent"), /npm run dev -- --host 127\.0\.0\.1 --port 5173/, 'the approval names the whole command');
  };
  const allow = async () => {
    await js("[...document.querySelectorAll('.forge-app-approval button')].find(b => b.textContent === 'Approve command').click(), true");
    await waitFor("!document.querySelector('.forge-app-approval')", 6000);
  };
  const reset = () => { demoState.chatApp = {}; demoState.chatAppApproved = {}; demoState.chatAppRefusal = null; demoState.chatAppStatic = false; demoState.chatAppLogs = null; demoState.chatAppLaunchFailure = null; demoState.workspaceDesktopApp = false; demoState.chatAppShown = 0; };
  const FULL = 'npm run dev -- --host 127.0.0.1 --port {port}';

  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:chat-pane-width'); localStorage.removeItem('kairos:workspace-reload-after-changes')");

    // -- off: the feature is off, so the section is the view as before -----------------------------------------------------------
    reset(); demoState.workspaceWebsite = false;
    await setTheme('default');
    await openChat('s1');
    await openPane(false);
    await pickMode('website');
    await waitFor(`document.querySelector('${app}')?.dataset.state === 'idle' && !!document.querySelector('${app} .cw-app-command')?.value`, 8000);
    assert.equal(await state(), 'hidden', 'off: no drawn section');
    assert.equal(await js(`document.querySelector(${q(pane)}).classList.contains('cw-site-drawn')`), false, 'off: the still page keeps its own bar');
    await closePane();

    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      reset(); demoState.workspaceWebsite = true;
      await setTheme(theme);
      await openChat('s1');
      await openPane(false);
      await pickMode('website');

      // -- not running --------------------------------------------------------------------------------------------------------
      await waitFor(`(() => { const n = document.querySelector(${q(site)}); return !!n && !n.hidden && n.dataset.state === 'idle' && !!n.querySelector('.cws-start'); })()`, 8000);
      assert.equal(await shown(`${app} .cw-app-setup`), false, `${look}: the older setup is not shown`);
      assert.deepEqual(await lineOf(), { reload: 'off', address: 'Not running', dot: 'off', sizes: ['Desktop*', 'Phone'], open: 'off', stop: false, order: ['Reload', 'Address', 'Page size', 'Open in the browser'] }, `${look}: the line of a site that is not running`);
      assert.equal(await text(`${site} .cws-title`), 'Nothing is running yet');
      assert.equal(await text(`${site} .cws-command`), 'npm run dev', `${look}: the command as it was found`);
      assert.equal(await js(`document.querySelector('${site} .cws-command').title`), FULL, `${look}: the whole command is its tooltip`);
      assert.deepEqual(await js(`[...document.querySelectorAll('${site} .cws-actions button')].map(b => b.textContent)`), ['Start', 'Open a file instead']);
      assert.equal(await text(`${site} .cws-foot-text`), 'Found in package.json');
      assert.equal(await text(`${site} .cws-foot-size`), '', `${look}: no size while nothing is shown`);
      assert.equal((await box(`${site} .cws-line`)).h, 44, `${look}: the line is 44 px`);
      assert.equal((await box(`${site} .cws-foot`)).h, 28, `${look}: the foot is 28 px`);
      assert.equal((await box(`${site} .cws-addr`)).h, 30);
      assert.deepEqual([(await box(`${site} .cws-start`)).h, (await box(`${site} .cws-open-file`)).h, (await box(`${site} .cws-reload`)).w], [30, 30, 32]);
      let tone = await tones();
      assert.equal(tone.start, tone.accent, `${look}: Start is gold`);
      assert.equal(tone.address, tone.ground, `${look}: the address sits on the page ground`);
      assert.notEqual(tone.dot, tone.success, `${look}: no running dot`);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways`);
      await shot(`site-off-${look}`);

      // -- a launch that failed names how and what to do (host feature workspace_launch_recovery) ----------------------------------
      for (const [kind, message, recovery, title, buttons] of [
        ['port_clash', 'App did not become ready in time. Check its logs and port settings.', "Something else is using the app's port. Start it again and Kairos picks another one.", 'The port was already taken', ['Start again', 'Open a file instead']],
        ['network', 'App exited before it was ready. Check its logs.', 'Check the connection, then start it again.', 'The app could not reach the network', ['Start again', 'Open a file instead']],
        ['timeout', 'App did not become ready in time.', 'It may only be slow to start. Start it again to give it another try.', 'The app did not answer in time', ['Start again', 'Show the log', 'Open a file instead']],
        ['exited', 'App exited before it was ready. Check its logs.', 'The last lines it printed say why.', 'The app stopped by itself', ['Start again', 'Open a file instead']]]) {
        const lines = { port_clash: ['> vite --port 5173', 'Error: Port 5173 is already in use'], network: [], timeout: ['> vite', 'optimizing dependencies...'], exited: [] }[kind];
        demoState.chatAppLaunchFailure = { kind, message, recovery, lines };
        await click(`${site} .cws-start`);
        await approve(); await allow();
        await waitFor(`!!document.querySelector('${site} .cws-launch-failure[data-kind="${kind}"]') && !document.querySelector('${site} .cws-start').disabled`, 6000);
        assert.equal(await text(`${site} .cws-title`), title, `${look}: ${kind} says what went wrong`);
        await delay(500);
        // With nothing printed, a stopped app has no lines to point at.
        const printed = await js(`!!document.querySelector('${site} .cws-output-line')`);
        assert.equal(await text(`${site} .cws-launch-failure`), kind === 'exited' && !printed ? 'Start it again.' : recovery, `${look}: ${kind} says what to do`);
        assert.equal(await js(`document.querySelector('${site} .cws-launch-failure').dataset.kind`), kind);
        assert.deepEqual(await js(`[...document.querySelectorAll('${site} .cws-actions button')].map(b => b.textContent)`), buttons, `${look}: the next step is a button`);
        assert.deepEqual(await sideways(), [], `${look}: ${kind} message fits`);
        await shot(`site-${kind.replace('_', '-')}-${look}`);
        if (kind === 'timeout') {
          await click(`${site} .cws-show-log`);
          await waitFor(`!!document.querySelector('${site} .cws-output-line')`, 6000);
          assert.equal(await js(`!!document.querySelector('${site} .cws-show-log')`), false, `${look}: the log is shown in place of its button`);
          await shot(`site-timeout-log-${look}`);
        }
        if (kind === 'port_clash') {
          win.setContentSize(700, 800); await delay(600);
          assert.deepEqual(await sideways(), [], `${look}: the message fits a narrow window`);
          await shot(`site-port-clash-narrow-${look}`);
          win.setContentSize(1440, 900); await delay(600);
        }
        demoState.chatAppApproved = {};
      }
      demoState.chatAppLaunchFailure = null;

      await closePane(); await openPane(false); await pickMode('website');
      await waitFor(`(() => { const n = document.querySelector(${q(site)}); return !!n && !n.hidden && n.dataset.state === 'idle' && !!n.querySelector('.cws-start'); })()`, 8000);
      assert.equal(await text(`${site} .cws-launch-failure`), null, `${look}: a fresh card carries no old failure`);

      // -- Start, from the keyboard: it asks first -------------------------------------------------------------------------------
      await js(`document.querySelector('${site} .cws-sizes [data-id="phone"]').focus(), true`);
      await key('Tab', 'Tab', 9);
      assert.equal(await active(), 'Start', `${look}: Tab goes from the line to Start (Open in the browser is off)`);
      assert.match(await js("getComputedStyle(document.activeElement).outlineStyle"), /solid/, `${look}: the focus shows`);
      await enter();
      await approve();
      assert.equal(await text(`${site} .cws-foot-text`), 'Waiting for your approval…', `${look}: the foot says it is waiting`);
      assert.equal(await js(`document.querySelector('${site} .cws-start').disabled`), true, `${look}: Start is off while it waits`);
      assert.equal(await state(), 'idle', `${look}: nothing runs before the answer`);
      assert.ok(!demoState.chatApp.s1?.running, `${look}: nothing was started`);
      await allow();

      // -- running --------------------------------------------------------------------------------------------------------------
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'running' && !!document.querySelector('${site} .cws-frame iframe')`, 8000);
      assert.deepEqual(await lineOf(), { reload: 'on', address: 'localhost:5173', dot: 'running', sizes: ['Desktop*', 'Phone'], open: 'off', stop: true, order: ['Reload', 'Address', 'Page size', 'Open in the browser', 'Stop'] }, `${look}: the line of a running site`);
      assert.match(await js(`document.querySelector('${site} .cws-open').title`), /not available/, `${look}: Open in the browser says why it is off`);
      tone = await tones();
      assert.equal(tone.dot, tone.success, `${look}: the running dot`);
      // The previous look left this chat's site 'started 4 min ago' and reset() swapped the backend's state behind the app's
      // back, so the card can show that status until its next read: wait for the fresh one.
      await waitFor(`document.querySelector('${site} .cws-foot-text')?.textContent === 'npm run dev · started just now'`, 6000)
        .catch(async () => assert.fail(`${look}: the foot line of a site just started: ${JSON.stringify(await text(`${site} .cws-foot-text`))}`));
      demoState.chatApp.s1.started_at = Date.now() / 1000 - 245;
      await waitFor(`document.querySelector('${site} .cws-foot-text').textContent === 'npm run dev · started 4 min ago'`, 6000);
      const stage = await box(`${site} .cws-stage`), frame = await box(`${site} .cws-frame`), line = await box(`${site} .cws-line`), foot = await box(`${site} .cws-foot`);
      assert.deepEqual([frame.x - stage.x, frame.y - stage.y, stage.right - frame.right, stage.bottom - frame.bottom], [12, 12, 12, 12], `${look}: the view is framed 12 px clear`);
      assert.deepEqual([stage.y, foot.y], [line.bottom, stage.bottom], `${look}: the line, the view and the foot stack with nothing between`);
      assert.equal(await js(`getComputedStyle(document.querySelector('${site} .cws-frame')).borderTopLeftRadius`), '12px');
      assert.equal(await text(`${site} .cws-foot-size`), `${frame.w - 2} × ${frame.h - 2}`, `${look}: the foot reads the view's size`);
      const page = await box(`${site} .cws-frame iframe`);
      assert.deepEqual([page.w, page.h], [frame.w - 2, frame.h - 2], `${look}: the page fills the frame`);
      assert.equal(await js(`document.querySelectorAll('${site} .forge-preview-toolbar, ${site} .forge-preview-widths, ${site} .forge-preview-logs').length`), 0, `${look}: the viewer brings no bar of its own`);
      assert.match(await js(`document.querySelector('${site} .cws-frame iframe').srcdoc`), /Capstone/, `${look}: the site is shown`);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways while running`);
      await shot(`site-running-${look}`);
      // Phone: 390 px of page in the same frame.
      await click(`${site} .cws-sizes [data-id="phone"]`);
      await delay(300);
      assert.deepEqual((await lineOf()).sizes, ['Desktop', 'Phone*']);
      assert.equal((await box(`${site} .cws-frame`)).w, 392, `${look}: Phone is 390 px of page inside the line`);
      assert.equal((await box(`${site} .cws-frame iframe`)).w, 390);
      assert.match(await text(`${site} .cws-foot-size`), /^390 × \d+$/);
      await shot(`site-running-phone-${look}`);
      await click(`${site} .cws-sizes [data-id="desktop"]`);
      await delay(200);
      assert.equal((await box(`${site} .cws-frame`)).w, frame.w, `${look}: Desktop is the whole view again`);
      // Reload, and a write in the folder, load the page again.
      await js(`(() => { window.__siteLoads = 0; document.querySelector('${site} .cws-frame iframe').addEventListener('load', () => { window.__siteLoads++; }); return true; })()`);
      await click(`${site} .cws-reload`);
      await waitFor('window.__siteLoads === 1', 4000);
      await js(`document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 's1', paths: [{ root: 'folder', path: 'site/index.html' }] } })), true`);
      await waitFor('window.__siteLoads === 2', 4000);
      await js(`document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 's1', finished: true } })), true`);
      await delay(900);
      assert.equal(await js('window.__siteLoads'), 2, `${look}: the end of a turn reloads nothing`);
      // Leaving the section and coming back keeps the site.
      await pickMode('code'); await pickMode('website');
      assert.equal(await state(), 'running', `${look}: the site is still there after another section`);
      // Stop, from the keyboard: back to "Nothing is running yet", the focus still in the section.
      await js(`document.querySelector('${site} .cws-stop').focus(), true`);
      await enter();
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'idle'`, 8000);
      assert.equal(await js(`!!document.querySelector('${site} iframe')`), false, `${look}: Stop takes the page away`);
      assert.equal(await active(), 'Start', `${look}: the focus goes to Start, not out of the card`);
      assert.equal((await lineOf()).stop, false);

      // -- a site that ended by itself: the foot says so, and its last lines show -----------------------------------------------------
      await click(`${site} .cws-start`);
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'running'`, 8000);   // approved once for this command
      demoState.chatAppLogs = ['> capstone dev', '', 'vite v5.4 ready in 240 ms', 'Local: http://127.0.0.1:5173/', 'error: listen EADDRINUSE 127.0.0.1:5173', 'npm ERR! code 1', 'npm ERR! capstone dev: vite', '', ''];
      demoState.chatApp.s1 = { ...demoState.chatApp.s1, running: false, ready: false, exit_code: 1 };
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'idle' && !document.querySelector('${site} .cws-output')?.hidden`, 8000);
      assert.equal(await text(`${site} .cws-foot-text`), 'The site stopped (exit code 1).');
      assert.deepEqual(await js(`[...document.querySelectorAll('${site} .cws-output-head, ${site} .cws-output-line')].map(n => n.textContent)`),
        ['Output', '', 'vite v5.4 ready in 240 ms', 'Local: http://127.0.0.1:5173/', 'error: listen EADDRINUSE 127.0.0.1:5173', 'npm ERR! code 1', 'npm ERR! capstone dev: vite'], `${look}: the last six lines, under "Output"`);
      assert.ok((await box(`${site} .cws-output`)).w <= 460);
      await shot(`site-stopped-${look}`);
      reset();

      // -- a plain file instead: the same line over the still page ---------------------------------------------------------------
      await click(`${site} .cws-open-file`);
      await waitFor(`!!document.querySelector('${pane} iframe.cw-site')`);
      assert.equal(await state(), 'hidden');
      assert.equal(await js(`document.querySelector(${q(pane)}).classList.contains('cw-site-drawn')`), true);
      assert.equal(await text(`${pane} .cw-addr`), 'site/index.html');
      assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-devices button')].filter(b => b.getClientRects().length).map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''))`), ['Desktop*', 'Phone'], `${look}: Desktop and Phone, as on the line`);
      assert.equal((await box(`${pane} .cw-web-bar`)).h, 44);
      const still = [await box(`${pane} .cw-viewport`), await box(`${pane} .cw-site-frame`)];
      assert.deepEqual([still[1].x - still[0].x, still[0].right - still[1].right, still[1].y - still[0].y], [12, 12, 12], `${look}: the still page is framed 12 px clear too: ${JSON.stringify(still)}`);
      await shot(`site-file-${look}`);
      await click(`${pane} .cw-run-site`);
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'idle' && !document.querySelector(${q(site)}).hidden && !!document.querySelector('${site} .cws-start')`, 8000);
      await delay(700);   // "Run the site" reads the server again; let that read land before the next answer changes

      // -- refused: the server's reason, nothing to press ------------------------------------------------------------------------------
      demoState.chatAppRefusal = { status: 400, text: 'Pin a folder to preview a site.' };
      await click(`${site} .cws-open-file`);
      await waitFor(`!!document.querySelector('${pane} iframe.cw-site')`);
      await click(`${pane} .cw-run-site`);
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'unpinned'`, 8000);
      assert.equal(await text(`${site} .cws-hint`), 'Pin a folder to preview a site.');
      assert.equal(await js(`document.querySelectorAll('${site} .cws-empty button').length`), 0, `${look}: nothing to press`);
      assert.equal((await lineOf()).address, 'Not running');
      demoState.chatAppRefusal = null;
      await closePane();
    }

    // -- a desktop app: it runs in its own window, and the section shows its status -------------------------------------------------
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      reset(); demoState.workspaceWebsite = true; demoState.workspaceDesktopApp = true;
      await setTheme(theme);
      await openChat('s1');
      await openPane(false);
      await pickMode('website');
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'idle' && document.querySelector('${site} .cws-command')?.textContent === 'npm run electron'`, 8000);
      assert.equal(await text(`${site} .cws-foot-text`), 'Found in package.json', `${look}: the desktop app's script was found in package.json`);
      await click(`${site} .cws-start`);
      await waitFor("!!document.querySelector('.forge-app-approval .forge-app-command')", 6000);
      assert.match(await js("document.querySelector('.forge-app-approval .forge-app-command').textContent"), /npm run electron/, `${look}: it asks first, naming the command`);
      await allow();
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'desktop' && !document.querySelector('${site} .cws-output')?.hidden`, 8000);
      const head = await lineOf();
      assert.deepEqual([head.reload, head.address, head.dot, head.stop, head.order], ['on', 'Orbit · desktop app', 'running', true, ['Restart', 'Address', 'Stop']], `${look}: the line of a desktop app: ${JSON.stringify(head)}`);
      assert.equal(await text(`${site} .cws-title`), 'Running in its own window');
      assert.equal(await text(`${site} .cws-desktop-line`), 'npm run electron · started just now');
      assert.deepEqual(await js(`[...document.querySelectorAll('${site} .cws-actions button')].filter(b => !b.hidden).map(b => b.textContent)`), ['Show window', 'Restart']);
      assert.deepEqual(await js(`[...document.querySelectorAll('${site} .cws-output-head, ${site} .cws-output-line')].map(n => n.textContent)`),
        ['Output', '> orbit electron', 'electron 31.2 started', 'window ready 1280 × 800', 'reloaded src/App.jsx'], `${look}: its last lines, under "Output"`);
      assert.deepEqual([await text(`${site} .cws-foot-text`), await text(`${site} .cws-foot-size`)], ['Found in package.json', 'Desktop app']);
      assert.equal(await js(`!!document.querySelector('${site} iframe') || !document.querySelector('${site} .cws-stage').hidden`), false, `${look}: nothing is shown inside the card`);
      const tone = await tones();
      assert.deepEqual([tone.start, tone.dot], [tone.accent, tone.success], `${look}: Show window is gold, the dot is the running dot`);
      assert.deepEqual([(await box(`${site} .cws-show`)).h, (await box(`${site} .cws-line`)).h, (await box(`${site} .cws-foot`)).h], [30, 44, 28]);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways`);
      await shot(`site-desktop-app-${look}`);
      await click(`${site} .cws-show`);
      for (let i = 0; i < 40 && demoState.chatAppShown !== 1; i++) await delay(50);
      assert.equal(demoState.chatAppShown, 1, `${look}: Show window asks the server once`);
      assert.equal(await text(`${site} .cws-foot-text`), 'Found in package.json', `${look}: a window that came forward needs no words`);
      // Restart: approved once for this command, so it starts again at once.
      // The card first shows the older time (it reads again every 3 s): else "started just now" is still the first start's, and
      // Stop would be pressed while the restart is being drawn.
      demoState.chatApp.s1.started_at = Date.now() / 1000 - 245;
      await waitFor(`document.querySelector('${site} .cws-desktop-line')?.textContent === 'npm run electron · started 4 min ago'`, 8000);
      await click(`${site} .cws-restart`);
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'desktop' && document.querySelector('${site} .cws-desktop-line')?.textContent === 'npm run electron · started just now'`, 8000);
      // Stop: back to "Nothing is running yet".
      await js(`document.querySelector('${site} .cws-stop').focus(), true`);
      await enter();
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'idle' && !!document.querySelector('${site} .cws-start')`, 8000).catch(async error => {
        throw new Error(`${error.message}; ${JSON.stringify({ app: demoState.chatApp.s1, focus: await js("document.activeElement?.className || document.activeElement?.tagName"), focused: await js('document.hasFocus()'), site: await js(`document.querySelector(${q(site)})?.outerHTML.slice(0, 600)`) })}`);
      });
      assert.deepEqual((await lineOf()).order, ['Reload', 'Address', 'Page size', 'Open in the browser'], `${look}: stopped, the line is a site's line again`);
      assert.equal(await text(`${site} .cws-foot-size`), '', `${look}: no "Desktop app" once it stopped`);
      await closePane();
    }

    // -- the card's width rules (Chats spec, The card) -----------------------------------------------------------------------------
    // Under 1100 px of window the card slides over the chat with a dimmed backdrop.
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      reset(); demoState.workspaceWebsite = true;
      demoState.chatApp = { s1: { running: true, ready: true, command: FULL, started_at: Date.now() / 1000 - 245 } };
      win.setContentSize(1440, 900); await delay(300);
      await setTheme(theme);
      await openChat('s1');
      await openPane(false);
      assert.equal(await shown('.chat-layout > .chat-side-backdrop'), false, `${look}: beside the chat nothing is dimmed`);
      await closePane();
      win.setContentSize(900, 900); await delay(500);
      await openChat('s1');
      await openPane(true);
      await pickMode('website');
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'running' && !!document.querySelector('${site} .cws-frame iframe')`, 8000);
      const card = await box(panel), layout = await box('.chat-layout'), dim = await box('.chat-layout > .chat-side-backdrop'), chat = await box('#chat-main');
      assert.ok(dim && dim.w === layout.w && dim.h === layout.h, `${look} 900: the backdrop covers the chat's box: ${JSON.stringify([dim, layout])}`);
      assert.ok(card.x < chat.right - 100 && card.w <= 720, `${look} 900: the card lies over the chat: ${JSON.stringify([card, chat])}`);
      const layers = await js(`(() => { const z = s => Number(getComputedStyle(document.querySelector(s)).zIndex); const probe = document.createElement('i'); document.body.append(probe); probe.style.background = 'var(--scrim)';
        const out = { panel: z(${q(panel)}), dim: z('.chat-layout > .chat-side-backdrop'), fill: getComputedStyle(document.querySelector('.chat-layout > .chat-side-backdrop')).backgroundColor, scrim: getComputedStyle(probe).backgroundColor,
          shadow: getComputedStyle(document.querySelector(${q(panel)})).boxShadow !== 'none' }; probe.remove(); return out; })()`);
      assert.ok(layers.dim < layers.panel && layers.fill === layers.scrim && layers.shadow, `${look} 900: the card is above the dimmed backdrop, with the elevated shadow: ${JSON.stringify(layers)}`);
      // Under 700 px of card width the section words drop; the icons stay and the words are tooltips.
      const words = await js(`(() => { const group = [...document.querySelectorAll('${panel} .cw-modes')].find(n => n.getClientRects().length);
        return { width: Math.round(document.querySelector(${q(panel)}).getBoundingClientRect().width), labels: [...group.querySelectorAll('.cw-mode-label')].filter(n => n.getClientRects().length).length,
          icons: [...group.querySelectorAll('.cw-mode-icon svg')].filter(n => n.getClientRects().length).length, tips: [...group.children].map(b => b.title), fill: document.querySelector('${panel} .cw-fill').getClientRects().length > 0 }; })()`);
      assert.ok(words.width < 700, `${look} 900: the card is under 700 px wide here: ${words.width}`);
      assert.deepEqual([words.labels, words.icons, words.tips, words.fill], [0, words.tips.length, ['Code', 'Changes', 'Document', 'Terminal', 'Website'], true], `${look} 900: icons with the words as tooltips, Fill still there: ${JSON.stringify(words)}`);
      assert.deepEqual(await sideways(), [], `${look} 900: nothing sticks out sideways`);
      assert.equal((await box(`${site} .cws-line`)).h, 44, `${look} 900: the line stays one 44 px line`);
      await shot(`site-narrow-${look}`);
      // A click on the dimmed chat closes the card (at 1060 px some of the chat shows beside the 720 px card).
      win.setContentSize(1060, 900); await delay(500);
      const wide = await box(panel), strip = await box('.chat-layout');
      assert.equal(wide.w, 720, `${look} 1060: the card is 720 px wide over the chat`);
      assert.ok(wide.x - strip.x > 40 && await shown('.chat-layout > .chat-side-backdrop'), `${look} 1060: the dimmed chat shows beside the card: ${JSON.stringify([wide, strip])}`);
      assert.equal(await js(`[...[...document.querySelectorAll('${panel} .cw-modes')].find(n => n.getClientRects().length).querySelectorAll('.cw-mode-label')].filter(n => n.getClientRects().length).length`), 5, `${look} 1060: at 720 px the section words show`);
      await shot(`site-over-chat-${look}-1060`);
      const at = [Math.round((strip.x + wide.x) / 2), strip.y + 300];
      await mouse('mouseMoved', ...at); await mouse('mousePressed', ...at); await mouse('mouseReleased', ...at);
      await waitFor(`!document.querySelector(${q(pane)})`);
      assert.equal(await shown('.chat-layout > .chat-side-backdrop'), false, `${look} 900: the backdrop leaves with the card`);
      await js("import('/static/js/chatWorkspacePane.js').then(m => (m.forgetWorkspaceTabs(), true))");

      // Under 520 px of card width: Fill hides, and the Files tree is behind the Files button at the left of the tabs.
      win.setContentSize(1440, 900); await delay(400);
      await openChat('s1');
      await openPane(false);
      await js(`(() => { const p = document.querySelector(${q(panel)}); p.style.flex = '0 0 480px'; p.style.width = '480px'; return true; })()`);
      await delay(300);
      const slim = await js(`(() => { const p = document.querySelector(${q(panel)}), on = s => { const n = p.querySelector(s); return !!n && n.getClientRects().length > 0; }, t = p.querySelector('.cw-editor > .cw-filebar .cw-files-toggle'), r = t.getBoundingClientRect(), bar = p.querySelector('.cw-filebar').getBoundingClientRect();
        return { fill: on('.cw-fill'), tree: on('.cw-tree-wrap'), handle: on('.cw-split[data-split="tree"]'), toggle: [Math.round(r.width), Math.round(bar.height - r.height), Math.round(r.left - bar.left)], label: t.getAttribute('aria-label'), open: t.getAttribute('aria-expanded'), modes: on('.sp-actions .cw-modes'), bar: on('.cw-modebar') }; })()`);
      assert.deepEqual(slim, { fill: false, tree: false, handle: false, toggle: [34, 1, 0], label: 'Files', open: 'false', modes: true, bar: false }, `${look} 480: Fill and the tree are hidden, Files (34 px, the strip's height above its line) is the first thing in the tab line: ${JSON.stringify(slim)}`);
      await js(`document.querySelector('${pane} .cw-editor > .cw-filebar .cw-files-toggle').focus(), true`);
      await enter();
      await waitFor(`document.querySelector('${pane} .cw-tree-wrap').getClientRects().length > 0`);
      const over = await js(`(() => { const p = document.querySelector(${q(pane)}), t = p.querySelector('.cw-tree-wrap').getBoundingClientRect(), bar = p.querySelector('.cw-filebar').getBoundingClientRect(), e = p.querySelector('.cw-editor').getBoundingClientRect();
        return { under: Math.round(t.top - bar.bottom), left: Math.round(t.left - e.left), editor: Math.round(e.width), panel: Math.round(p.getBoundingClientRect().width), open: p.querySelector('.cw-files-toggle').getAttribute('aria-expanded'), focus: p.querySelector('.cw-tree-wrap').contains(document.activeElement) }; })()`);
      assert.deepEqual(over, { under: 0, left: 0, editor: over.panel, panel: over.panel, open: 'true', focus: true }, `${look} 480: the tree opens over the text, under the tabs, and takes the focus: ${JSON.stringify(over)}`);
      await shot(`code-files-${look}-480`);
      await enter();   // the focused row: a file opens and the tree shuts
      await delay(300);
      const row = await js(`(() => { const p = document.querySelector(${q(pane)}); return { tree: p.querySelector('.cw-tree-wrap').getClientRects().length > 0, open: p.querySelector('.cw-files-toggle').getAttribute('aria-expanded'), folder: !!document.activeElement?.closest?.('.cw-tree-wrap') }; })()`);
      if (row.tree) { await click(`${pane} .cw-row[data-path="src/App.jsx"]`); await delay(300); }   // the first row was a folder: pick a file
      assert.equal(await shown(`${pane} .cw-tree-wrap`), false, `${look} 480: picking a file shuts the tree`);
      assert.equal(await js(`document.querySelector('${pane} .cw-files-toggle').getAttribute('aria-expanded')`), 'false');
      await shot(`code-narrow-${look}-480`);
      await js(`(() => { const p = document.querySelector(${q(panel)}); p.style.flex = ''; p.style.width = ''; return true; })()`);
      await delay(200);
      assert.equal(await shown(`${pane} .cw-tree-wrap`), true, `${look}: at its full width the tree is beside the text again`);
      await closePane();
    }

    // -- Start app from Code and Changes (Integrated Plan §3; host feature workspace_launch_app) -----------------------------------
    // Code (beside Show changes) and Changes (beside Discard all) offer Start app in those controls' own look. It presses the
    // Website section's own Start: the same approval naming the exact command, nothing running before the answer, then the
    // running site; running, it reads Show app and asks nothing. Only for the chat's pinned folder, the one the app runs in.
    const launchAt = where => js(`(() => { const n = document.querySelector(${q(where)}); return n && !n.hidden && n.getClientRects().length ? n.textContent : null; })()`);
    const looks = (a, b) => js(`(() => { const s = x => { const c = getComputedStyle(document.querySelector(x)); return [c.height, c.fontSize, c.fontFamily, c.color, c.backgroundColor, c.borderRadius, c.paddingLeft]; };
      return [s(${q(a)}), s(${q(b)})]; })()`);
    reset(); demoState.workspaceWebsite = true; demoState.workspaceRepo = true; demoState.workspaceLaunchApp = false;
    await setTheme('default');
    await openChat('s1');
    await openPane(false);
    await delay(600);
    assert.equal(await launchAt(`${pane} .cw-launch-app`), null, 'workspace_launch_app off: no Start app in Code');
    await pickMode('changes');
    await waitFor(`!!document.querySelector('${pane} .cw-repo-discard-all')`, 6000);
    await delay(300);
    assert.equal(await launchAt(`${pane} .cw-repo-launch`), null, 'off: none in Changes');
    await closePane();
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      reset(); demoState.workspaceWebsite = true; demoState.workspaceRepo = true; demoState.workspaceRepoFiles = null; demoState.workspaceLaunchApp = true;
      await setTheme(theme);
      await openChat('s1');
      await openPane(false);
      await waitFor(`(() => { const n = document.querySelector('${pane} .cw-launch-app'); return !!n && !n.hidden && n.getClientRects().length > 0; })()`, 6000);
      assert.equal(await launchAt(`${pane} .cw-launch-app`), 'Start app', `${look}: Code offers Start app`);
      assert.deepEqual(await js(`[...document.querySelector('${pane} .cw-file-actions').children].map(n => n.className)`), ['cw-text-btn cw-launch-app', 'cw-text-btn cw-show-changes', 'cw-text-btn cw-discard-file'],
        `${look}: Start app is one of the strip's text buttons, before Show changes`);
      await shot(`launch-code-${look}`);
      await pickMode('changes');
      await waitFor(`!!document.querySelector('${pane} .cw-repo-launch')`, 6000);
      assert.deepEqual(await js(`[...document.querySelector('${pane} .cw-repo-sum').children].map(n => n.textContent)`), ['3 files · +57 −6', 'Start app', 'Discard all'], `${look}: Changes offers Start app beside the totals, before Discard all`);
      const [mine, theirs] = await looks(`${pane} .cw-repo-launch`, `${pane} .cw-repo-discard-all`);
      assert.deepEqual(mine, theirs, `${look}: Start app has Discard all's look`);
      assert.deepEqual(await sideways(), [], `${look}: nothing sticks out sideways`);
      await shot(`launch-changes-${look}`);
      // Under 520 px of card: still the word, on the next line with Discard all; nothing sticks out.
      await js(`(() => { const p = document.querySelector(${q(panel)}); p.style.flex = '0 0 400px'; p.style.width = '400px'; return true; })()`);
      await delay(300);
      const narrow = await js(`(() => { const b = document.querySelector('${pane} .cw-repo-launch'), h = document.querySelector('${pane} .cw-repo-head'), first = h.firstElementChild;
        return { text: b.textContent, below: b.getBoundingClientRect().top >= first.getBoundingClientRect().bottom - 1, inside: b.getBoundingClientRect().right <= h.getBoundingClientRect().right + 1 }; })()`);
      assert.deepEqual(narrow, { text: 'Start app', below: true, inside: true }, `${look} 400: Start app wraps to the next line as a word: ${JSON.stringify(narrow)}`);
      assert.deepEqual(await sideways(), [], `${look} 400: nothing sticks out sideways`);
      await shot(`launch-changes-${look}-400`);
      await js(`(() => { const p = document.querySelector(${q(panel)}); p.style.flex = ''; p.style.width = ''; return true; })()`);
      await delay(300);
      await click(`${pane} .cw-repo-launch`);
      await approve();
      assert.equal(await js(`document.querySelector(${q(pane)}).dataset.mode`), 'website', `${look}: Start app shows the Website section`);
      await waitFor(`document.querySelector('${site} .cws-foot-text')?.textContent === 'Waiting for your approval…'`, 6000);
      assert.ok(!demoState.chatApp.s1?.running, `${look}: nothing runs before the answer`);
      assert.match(await js("document.querySelector('.forge-app-approval .forge-app-command').textContent"), /^Command: npm run dev -- --host 127\.0\.0\.1 --port 5173\nFolder: C:\\Users\\demo\\Projects\\capstone$/, `${look}: the approval names the exact command and folder`);
      await shot(`launch-approval-${look}`);
      await allow();
      await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'running' && !!document.querySelector('${site} .cws-frame iframe')`, 8000);
      assert.equal(demoState.chatApp.s1.command, FULL, `${look}: it runs the command that was found, as approved`);
      await pickMode('code');
      await waitFor(`document.querySelector('${pane} .cw-launch-app')?.textContent === 'Show app'`, 6000);
      await click(`${pane} .cw-launch-app`);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'website' && document.querySelector(${q(site)})?.dataset.state === 'running'`, 6000);
      await delay(400);
      assert.equal(await js("!!document.querySelector('.forge-app-approval')"), false, `${look}: Show app asks nothing`);
      await closePane();
    }
    // A desktop app runs in its own window, as from the Website section.
    reset(); demoState.workspaceWebsite = true; demoState.workspaceRepo = true; demoState.workspaceLaunchApp = true; demoState.workspaceDesktopApp = true;
    await setTheme('default');
    await openChat('s1');
    await openPane(false);
    await waitFor(`document.querySelector('${pane} .cw-launch-app')?.textContent === 'Start app' && !document.querySelector('${pane} .cw-launch-app').hidden`, 6000);
    await click(`${pane} .cw-launch-app`);
    await waitFor("!!document.querySelector('.forge-app-approval .forge-app-command')", 6000);
    assert.match(await js("document.querySelector('.forge-app-approval .forge-app-command').textContent"), /^Command: npm run electron\nFolder: C:\\Users\\demo\\Projects\\capstone$/, 'a desktop app: the approval names its exact command and folder');
    await allow();
    await waitFor(`document.querySelector(${q(site)})?.dataset.state === 'desktop'`, 8000);
    assert.equal(await text(`${site} .cws-title`), 'Running in its own window');
    await closePane();
    // Another root than the chat's pinned folder: its app is not the one the Website section runs, so no Start app.
    reset(); demoState.workspaceWebsite = true; demoState.workspaceLaunchApp = true; demoState.workspaceTwoRoots = true;
    await openChat('s1');
    await openPane(false);
    await waitFor(`document.querySelector('${panel} .cw-root-name')?.textContent === 'Vault'`, 6000);
    await delay(600);
    assert.equal(await launchAt(`${pane} .cw-launch-app`), null, 'the vault: no Start app');
    await click(`${panel} .cw-root-btn`);
    await waitFor(`document.querySelectorAll('${panel} .cw-root-item').length === 2`);
    await click(`${panel} .cw-root-item[aria-checked="false"]`);
    await waitFor(`document.querySelector('${panel} .cw-root-name')?.textContent === 'capstone'`);
    await waitFor(`document.querySelector('${pane} .cw-launch-app')?.textContent === 'Start app' && !document.querySelector('${pane} .cw-launch-app').hidden`, 6000);
    await closePane();
  } finally {
    demoState.workspaceWebsite = undefined; reset(); demoState.chatAppStatic = undefined;
    demoState.workspaceLaunchApp = undefined; demoState.workspaceRepo = undefined; demoState.workspaceTwoRoots = undefined;
    await js(`(() => { const p = document.querySelector(${q(panel)}); if (p) { p.style.flex = ''; p.style.width = ''; } document.querySelector('${panel} .sp-close')?.click(); return true; })()`).catch(() => {});
    await js("import('/static/js/chatWorkspacePane.js').then(m => (m.forgetWorkspaceTabs(), true))").catch(() => {});
    await setTheme(startTheme);
    win.setContentSize(1440, 900);
  }
};
