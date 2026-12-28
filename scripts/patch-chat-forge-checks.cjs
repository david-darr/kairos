const assert = require('node:assert/strict');
const shell = require('./shell-support.cjs');

module.exports = async function checkChatForgePatch({ js, win, waitFor, capture, delay, navigate }) {
  const widthKey = await js("import('/static/js/chatPaneStack.js').then(m => m.paneStorageKey('kairos:chat-pane-width'))");
  const execute = js;
  js = code => execute(code.replaceAll("'kairos:chat-pane-width'", JSON.stringify(widthKey)));
  const closeMenus = () => js("import('/static/js/api.js').then(m => m.closeOptionMenu())");
  const closeDocuments = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  win.setContentSize(1440, 900);
  await navigate('home');
  await js(shell.pickApp('forge'));
  const pickBranch = async () => {
    await waitFor("!!document.querySelector('.forge-composer [aria-label=Agent]')");
    await js("{ const p = document.querySelector('.forge-composer [aria-label=Agent]').parentElement; p.value = 'm2'; p.dispatchEvent(new Event('change')); const w = document.querySelector('.forge-composer [aria-label=\"Where it runs\"]').parentElement; w.value = 'existing_branch'; w.dispatchEvent(new Event('change')); }");
    await waitFor("!!document.querySelector('.forge-composer [aria-label=Branch]') && !!document.querySelector('.forge-composer [aria-label=\"Model for new session\"]')");
  };
  await pickBranch();
  for (const [width, height] of [[1440, 900], [1280, 420], [390, 844], [390, 420]]) {
    win.setContentSize(width, height); await delay(100);
    // A phone's Forge Home is the overview; the composer lives on the New page.
    if (width === 390 && height === 844) { await navigate('forgeHome', { mobilePage: 0 }); await pickBranch(); await delay(300); }
    // On a desktop window the agent and its model are one card (David, 2026-10-28), checked below.
    for (const label of ['Project', 'Where it runs', 'Branch', 'Mode', ...(width <= 768 ? ['Agent', 'Model for new session'] : [])]) {
      await js(`document.querySelector('.forge-composer [aria-label=${JSON.stringify(label)}]').click()`);
      await delay(140);
      assert.ok(await js("(() => { const m = document.querySelector('.custom-select-menu')?.getBoundingClientRect(), c = document.querySelector('.forge-composer').getBoundingClientRect(); const phone = innerWidth <= 768; return m && (phone ? m.bottom <= c.top + 2 && m.top >= 0 : m.top >= c.bottom && m.bottom <= innerHeight - 11) && m.left >= 0 && m.right <= innerWidth + 1; })()"), `${label} opens ${width <= 768 ? 'above the bottom phone' : 'below the'} Forge composer within ${width}x${height}`);
      assert.ok(await js("parseFloat(document.querySelector('.custom-select-menu').style.maxHeight) >= 100"), `${label} retains useful list space in ${width}x${height}`);
      if (label === 'Agent') await capture(`patch-forge-picker-${width}`);
      await closeMenus();
    }
    if (width > 768) {
      await js("document.querySelector('.forge-composer .ms-embedded-model-trigger').click()");
      await delay(160);
      assert.ok(await js("(() => { const m = document.querySelector('.rd-card-floating')?.getBoundingClientRect(), c = document.querySelector('.forge-composer').getBoundingClientRect(); return m && m.width <= 541 && m.height <= 441 && m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1 && (m.top >= c.bottom - 1 || m.bottom <= c.top + 1); })()"), `Model card fits beside the Forge composer within ${width}x${height}`);
      await capture(`patch-forge-picker-${width}`);
      await js("document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      assert.ok(await js("!document.querySelector('.rd-card-floating')"), 'Clicking away closes the model card');
    }
  }
  win.setContentSize(1440, 900);
  // Exercise real empty and failed rail refreshes without changing fixtures.
  await js("window.patchFetch = window.fetch; window.patchRailState = 'empty'; window.fetch = (url, options) => url === '/api/forge/projects' && window.patchRailState ? Promise.resolve(new Response(JSON.stringify(window.patchRailState === 'empty' ? [] : {detail:'Unavailable'}), {status:window.patchRailState === 'empty' ? 200 : 503, headers:{'Content-Type':'application/json'}})) : window.patchFetch(url, options); document.dispatchEvent(new Event('kairos:forge-projects'))");
  try {
    await waitFor("!!document.querySelector('.forge-rail-message')");
    for (const state of ['empty', 'error']) {
      await js(`window.patchRailState = '${state}'; document.documentElement.classList.remove('sidebar-collapsed'); document.dispatchEvent(new Event('kairos:forge-projects'))`);
      await waitFor(`document.querySelector('.forge-rail-message')?.textContent === '${state === 'empty' ? 'Open a folder to begin.' : 'Projects could not load.'}'`);
      assert.ok(await js("document.querySelector('.forge-rail-message').getBoundingClientRect().height > 0"), 'Expanded rail shows status');
      await js("document.documentElement.classList.add('sidebar-collapsed')");
      assert.equal(await js("getComputedStyle(document.querySelector('.forge-rail-message')).display"), 'none', 'Collapsed rail hides status copy');
      assert.ok(await js("document.querySelector('[aria-label=\"Add project\"]').getBoundingClientRect().width > 0"), 'Collapsed Add project stays available');
      await capture(`patch-forge-rail-${state}`);
    }
  } finally {
    await js("window.fetch = window.patchFetch; delete window.patchFetch; delete window.patchRailState; document.documentElement.classList.remove('sidebar-collapsed'); document.dispatchEvent(new Event('kairos:forge-projects'))");
  }
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.hasAttribute('data-home') && !document.documentElement.classList.contains('tab-transition')");
  await navigate('chat', { sessionId: 's1' }); await closeDocuments();
  await waitFor("!!document.querySelector('.chat-documents-toggle') && !!document.querySelector(':is(.artifact-card, .mr-doc-preview)')");
  const entries = [
    ['documents', "document.querySelector('.chat-documents-toggle').click()"],
    ['session-files', "document.querySelector('.chat-files-toggle').click()"],
    ['session-document', "document.querySelector(':is(.artifact-card, .mr-doc-preview)').dispatchEvent(new MouseEvent('click', {ctrlKey:true, bubbles:true, cancelable:true}))"],
  ];
  const hidePanes = () => js("Promise.all([import('/static/js/chatContent.js'), import('/static/js/chatFilesPane.js')]).then(([docs, files]) => { docs.hideArtifact(); files.closeChatFiles(); })");
  // The Session panel stands open beside this chat (the Session Rail is on by default) and comes back when a pane closes. A pane opening
  // in a panel that is already there has no entrance to measure, so it is closed first: these are the entrances from a closed side.
  const closeSession = async () => {
    await js("(() => { const s = document.querySelector('.chat-side-panel'); if (s && !s.hidden && s.dataset.view === 'session') s.querySelector('.sp-close').click(); return true; })()");
    await waitFor("!document.querySelector('.chat-side-panel') || document.querySelector('.chat-side-panel').hidden");
  };
  // Since 2026-12-05 every side pane is hosted inside the chat's ONE side panel (chatSidePanel.js hostPane): the pane's own root
  // (.artifact-panel.chat-pane-stack) sits in .chat-side-panel.is-pane > .csp-pane-holder, no longer directly in .chat-layout.
  // The split is still the pane layout's (chat.css .has-pane #chat-main). Hosting settles in a microtask (hostPane release), so wait for it.
  const PANE = '.chat-layout > .chat-side-panel.is-pane .csp-pane-holder > .artifact-panel';
  const assertSettled = async label => {
    const result = await js(`Promise.resolve().then(() => Promise.resolve()).then(() => {
      const host = document.querySelector('.chat-layout'), main = host.querySelector('#chat-main'), panel = host.querySelector('${PANE}');
      const saved = Number(localStorage.getItem('kairos:chat-pane-width'));
      const maximum = Math.max(380, Math.min(Math.floor(host.clientWidth * .7), host.clientWidth - 332));
      const expected = Math.max(380, Math.min(maximum, saved >= 380 ? saved : Math.round(host.clientWidth * .6)));
      // Count only motion that moves the split or the pane: script/CSS animations
      // and geometry transitions. Focus outlines and the scrollbar fade are not openings.
      const moving = ['width', 'flex-basis', 'transform', 'translate', 'opacity', 'all'];
      const motion = [...main.getAnimations(), ...panel.getAnimations()].filter(a => !(a instanceof CSSTransition) || moving.includes(a.transitionProperty));
      return {width:main.getBoundingClientRect().width, expected, panel:panel.getBoundingClientRect().width,
        opening:host.classList.contains('pane-opening'), animations:motion.length,
        names:motion.map(a => (a.animationName || a.transitionProperty || a.constructor.name) + '@' + a.effect?.target?.className),
        shells:document.querySelectorAll('.chat-side-panel').length, shellShown:!document.querySelector('.chat-side-panel').hidden, view:document.querySelector('.chat-side-panel').dataset.view};
    })`);
    assert.ok(Math.abs(result.width - result.expected) < 2 && result.panel > 0 && !result.opening && result.animations === 0
      && result.shells === 1 && result.shellShown && result.view === 'pane',
      `${label} settles at the clamped split in the one side panel, with no leftover motion: ${JSON.stringify(result)}`);
  };
  // Sample real geometry at the start, middle and end of all three entrances,
  // using default, saved and over-limit widths. Inspect in the click's task so
  // loading a preview cannot race the animation assertions.
  for (const saved of [null, 580, 99999]) {
    for (const [label, trigger] of entries) {
      await hidePanes(); await closeMenus(); await closeSession();
      await js(saved === null ? "localStorage.removeItem('kairos:chat-pane-width')" : `localStorage.setItem('kairos:chat-pane-width', '${saved}')`);
      const result = await js(`(() => {
        const main = document.querySelector('#chat-main'), before = main.getBoundingClientRect().width;
        ${trigger};
        // The pane is already inside the one side panel in the click's own task (hostPane). It enters ONCE: the shell's CSS entrance
        // (chat-side-enter), with the chat column's width animation following it at the same duration and easing. The pane and the
        // stacked pane inside it add no entrance of their own.
        const panel = document.querySelector('${PANE}'), shell = document.querySelector('.chat-side-panel');
        if (!panel) return {hosted:false};
        const widths = main.getAnimations(), shells = shell.getAnimations().filter(x => x.animationName === 'chat-side-enter');
        // Every finite animation that moves or fades anything inside the side panel: exactly the shell's one.
        const visible = shell.getAnimations({ subtree: true }).filter(x => x.effect.getComputedTiming().endTime !== Infinity && !(x instanceof CSSTransition) && !x.effect.target?.closest?.('svg'));
        if (widths.length !== 1 || shells.length !== 1 || visible.length !== 1 || document.querySelectorAll('.chat-side-panel').length !== 1) return {widths:widths.length, shells:shells.length, visible:visible.map(x => (x.animationName || 'Animation') + '@' + x.effect.target?.className)};
        const a = widths[0], enter = shells[0], frames = a.effect.getKeyframes(), timing = a.effect.getTiming();
        a.pause(); enter.pause(); a.currentTime = enter.currentTime = 0;
        const start = main.getBoundingClientRect().width, opacity = getComputedStyle(panel).opacity, shellOpacity = getComputedStyle(shell).opacity;
        a.currentTime = enter.currentTime = timing.duration / 2;
        return {before, start, opacity, shellOpacity, shellView:shell.dataset.view, shellHidden:shell.hidden, from:parseFloat(frames[0].width), to:parseFloat(frames.at(-1).width),
          mid:main.getBoundingClientRect().width, duration:timing.duration, easing:timing.easing, panelTiming:enter.effect.getTiming(), panelEasing:enter.effect.getKeyframes()[0].easing};
      })()`);
      assert.ok(result.from > result.mid && result.mid > result.to && Math.abs(result.start - result.before) < 2 && result.shellOpacity === '0' && result.shellView === 'pane' && !result.shellHidden,
        `${label} opens without a jump or flash: ${JSON.stringify(result)}`);
      assert.ok(result.duration >= 250 && result.duration <= 700);
      assert.equal(result.duration, result.panelTiming.duration, 'The side panel and the chat split use the same duration');
      assert.equal(result.easing.replace(/\s/g, ''), result.panelEasing.replace(/\s/g, ''), 'The side panel and the chat split use the same easing');
      if (saved === null) await capture(`patch-${label}-opening-mid`);
      await js("for (const node of document.querySelectorAll('#chat-main, .chat-side-panel, .chat-side-panel .artifact-panel')) for (const a of node.getAnimations()) if (!a.animationName || a.animationName === 'chat-side-enter') a.finish()");
      await delay(40); await assertSettled(label);
      await delay(350); await assertSettled(label);
      if (saved === null) await capture(`patch-${label}-open`);
    }
  }
  // The everyday start: the Session panel stands open, and Files opens over it in the same panel. The chat goes from the one width to
  // the other in one direction, the panel never leaves the screen, and closing Files gives the Session back at its own width.
  await hidePanes(); await closeMenus(); await closeSession();
  await js("localStorage.removeItem('kairos:chat-pane-width'); document.querySelector('.chat-family-toggle').click()");
  await waitFor("document.querySelector('.chat-side-panel')?.dataset.view === 'session' && !document.querySelector('.chat-side-panel').hidden");
  await delay(750);
  const beside = () => js("({ main: document.querySelector('#chat-main').getBoundingClientRect().width, view: document.querySelector('.chat-side-panel').dataset.view, hidden: document.querySelector('.chat-side-panel').hidden })");
  const sampled = trigger => js(`new Promise(resolve => {
    const widths = [document.querySelector('#chat-main').getBoundingClientRect().width], began = performance.now(); let gone = false;
    ${trigger};
    const look = () => { widths.push(document.querySelector('#chat-main').getBoundingClientRect().width); gone ||= document.querySelector('.chat-side-panel').hidden;
      if (performance.now() - began < 1000) requestAnimationFrame(look); else resolve({ widths, gone }); };
    requestAnimationFrame(look);
  })`);
  const oneWay = (label, { widths, gone }) => {
    const way = Math.sign(widths.at(-1) - widths[0]);
    assert.ok(!gone, `${label}: the side panel stays on screen`);
    assert.ok(widths.every((w, i) => !i || (w - widths[i - 1]) * way >= -1), `${label}: the chat never moves back: ${JSON.stringify(widths.map(Math.round))}`);
  };
  const session = await beside();
  oneWay('Files over the Session panel', await sampled("document.querySelector('.chat-files-toggle').click()"));
  await assertSettled('Files over the Session panel');
  await capture('patch-files-over-session');
  oneWay('Back to the Session panel', await sampled("import('/static/js/chatFilesPane.js').then(m => m.closeChatFiles())"));
  const back = await beside();
  assert.ok(back.view === 'session' && !back.hidden && Math.abs(back.main - session.main) < 2, `the Session panel is back at its own width: ${JSON.stringify({ session, back })}`);
  await js(entries[2][1]); await delay(750);     // the document the rest of this check starts with
  await waitFor("!!document.querySelector('.chat-layout .artifact-document')");
  await js("window.patchRetainedDocument = document.querySelector('.chat-layout .artifact-document'); import('/static/js/chatContent.js').then(m => m.hideArtifact())");
  await js("document.querySelector('.chat-documents-toggle').click()"); await delay(750);
  await assertSettled('Natural retained-document reopen');
  assert.ok(await js("document.querySelector('.chat-layout .artifact-document') === window.patchRetainedDocument"), 'Reopening keeps document DOM');
  await js("document.querySelector('.chat-files-toggle').click()");
  await assertSettled('Replace viewer with session files');
  await waitFor("!!document.querySelector('.chat-file-row')");
  await js("window.patchFilesPanel = document.querySelector('.chat-files-panel'); document.querySelector('.chat-files-toggle').click()");
  assert.ok(await js("document.querySelector('.chat-files-panel') === window.patchFilesPanel"), 'Repeated session-files button keeps the open pane');
  await assertSettled('Repeated session-files button');
  const switchResult = await js(`(() => {
    const before = document.querySelector('#chat-main').getBoundingClientRect().width;
    document.querySelector('.chat-file-row').click();
    return {before, after:document.querySelector('#chat-main').getBoundingClientRect().width};
  })()`);
  assert.ok(Math.abs(switchResult.before - switchResult.after) < 2, 'Selecting a session file keeps the open split steady');
  await assertSettled('Session file selection');
  await js("document.querySelector(':is(.artifact-card, .mr-doc-preview)').dispatchEvent(new MouseEvent('click', {ctrlKey:true, bubbles:true, cancelable:true})); document.querySelector('.chat-documents-toggle').click()");
  // The picker replaced the tab strip: switch to an already-open make through it.
  await js("document.querySelector('.makes-picker-btn').click()");
  await waitFor("!!document.querySelector('.makes-picker-menu [data-tab-index=\"0\"] .makes-pick')");
  await js("document.querySelector('.makes-picker-menu [data-tab-index=\"0\"] .makes-pick').click()");
  await assertSettled('Switch already-open documents');
  await capture('patch-documents-open');
  // Rapid reopen cancels the old registration without replacing saved DOM.
  await js("import('/static/js/chatContent.js').then(m => { m.hideArtifact(); m.showArtifactPane(); m.hideArtifact(); m.showArtifactPane(); })");
  assert.equal(await js("document.querySelectorAll('.chat-layout .artifact-panel').length"), 1);
  assert.equal(await js("document.querySelectorAll('.chat-side-panel').length"), 1);
  assert.equal(await js("document.querySelectorAll('.chat-pane-resizer').length"), 1);
  // A pane replacing itself in one task never lets the side panel hide in between (hostPane release waits a microtask).
  const flicker = await js(`import('/static/js/chatContent.js').then(m => new Promise(resolve => {
    const views = [], on = e => views.push(e.detail.view); document.addEventListener('kairos:chat-side-panel', on);
    m.hideArtifact(); m.showArtifactPane();
    Promise.resolve().then(() => Promise.resolve()).then(() => { document.removeEventListener('kairos:chat-side-panel', on); resolve({ views, hidden:document.querySelector('.chat-side-panel').hidden }); });
  }))`);
  assert.ok(!flicker.views.includes(null) && !flicker.hidden, 'Replacing a pane never hides the side panel in between: ' + JSON.stringify(flicker));
  await delay(750); await assertSettled('Rapid reopen');
  // Keyboard input immediately after a rapid reopen must cancel the entrance,
  // then land on the same default + 24px without a second opening transition.
  for (let attempt = 0; attempt < 5; attempt++) {
    await js("localStorage.removeItem('kairos:chat-pane-width'); import('/static/js/chatContent.js').then(m => { m.hideArtifact(); m.showArtifactPane(); document.querySelector('.chat-pane-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true})); })");
    await delay(350);
    assert.ok(await js("Math.abs(document.querySelector('#chat-main').getBoundingClientRect().width - (Math.round(document.querySelector('.has-pane').clientWidth * .6) + 24)) < 2 && !document.querySelector('.has-pane').classList.contains('pane-opening')"), 'Rapid reopen and keyboard resize lands on exact width');
  }
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    for (const [label, trigger] of entries) {
      await hidePanes(); await closeMenus(); await js(trigger);
      await assertSettled(`Reduced motion ${label}`);
      assert.equal(await js("getComputedStyle(document.querySelector('#chat-main')).transitionDuration"), '0s');
      assert.deepEqual(await js("['.chat-side-panel', '.chat-side-panel > .sp-body', '.csp-pane-holder'].map(s => getComputedStyle(document.querySelector(s)).transitionProperty)"), ['none', 'none', 'none'], 'the side panel has its size at once');
    }
  } finally {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    await hidePanes(); await closeMenus();
    await js("localStorage.removeItem('kairos:chat-pane-width'); delete window.patchRetainedDocument; delete window.patchFilesPanel");
  }
  await closeDocuments();
  // Real progress subscription, held locally: no model or account is used.
  await js("import('/static/js/chatStream.js').then(m => { m.startTurn('patch-progress', 'Patch progress', 'Test', []); })");
  try {
    await waitFor("!!document.querySelector('.chat-progress-card')");
    await js("document.documentElement.classList.add('electron-shell')");
    for (const [width, height] of [[1440, 900], [390, 420]]) {
      win.setContentSize(width, height); await delay(250);
      // The redesign retires the floating pill: its information lives in the sidebar row
      // (redesignShell.js), so the host is gone from the window. The pill's titlebar and
      // window fit is still checked on the classic look (classic-look-checks.cjs).
      assert.equal(await js("getComputedStyle(document.querySelector('#chat-progress-host')).display"), 'none', 'The redesign hides the floating progress pill');
      await capture(`patch-chat-progress-${width}`);
    }
  } finally {
    await js("import('/static/js/chatStream.js').then(m => m.stopTurn('patch-progress')); document.documentElement.classList.remove('electron-shell')");
  }
  win.setContentSize(1440, 900); await navigate('home');
  console.log('PASS: Forge composer picker bounds, collapsed empty/error rail, chat document opening/reopening/retained DOM/reduced motion, progress titlebar clearance.');
};
