const assert = require('node:assert/strict');

module.exports = async function checkArtifactPanes({ js, win, waitFor, capture, base, delay, navigate }) {
  // Same width contract, now stored separately for each signed-in user.
  const widthKey = await js("import('/static/js/chatPaneStack.js').then(m => m.paneStorageKey('kairos:chat-pane-width'))");
  const execute = js;
  js = code => execute(code.replaceAll("'kairos:chat-pane-width'", JSON.stringify(widthKey)));
  const open = name => js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_${name}', '${name}', document.querySelector(':is(.artifact-card, .mr-doc-preview)')))`);
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  const width = () => js("document.querySelector('#chat-main').getBoundingClientRect().width");
  const active = ".artifact-tab-panel:not([hidden])";
  // The Makes pane lists what is open in its picker (the tab strip is gone): pick, count and close go through it.
  const openPicker = async () => { await js("document.querySelector('.makes-picker-btn').click()"); await waitFor("!!document.querySelector('.makes-picker-menu .makes-row')"); };
  const select = async index => { await openPicker(); await js(`document.querySelector('.makes-picker-menu [data-tab-index="${index}"] .makes-pick').click()`); await waitFor("!document.querySelector('.makes-picker-menu')"); };
  const tabCount = () => js("Number(document.querySelector('.makes-pane')?.dataset.count || 0)");
  // The default chat column is 60% of the chat area; the document gets the rest (about 40%).
  const defaultWidth = () => js("Math.round(document.querySelector('.has-pane').clientWidth * 0.6)");
  const split = async expected => {
    await delay(250);
    // The column's opening slide is 280ms (--rd-dur-push, chatPaneLayout.js), longer than the delay above, and it starts a frame or
    // more after the open on a busy page: the width is the settled one, so wait for that slide to end (2026-12-01, the intermittent
    // "Chat column is about 1006px" in part 1 read the column a few pixels short of the end of its ease).
    await waitFor("document.querySelector('#chat-main').getAnimations().every(a => a.playState !== 'running' && a.playState !== 'pending' && !a.pending)", 3000);
    if (expected === 'default') expected = await defaultWidth();
    assert.ok(Math.abs(await width() - expected) < 2, `Chat column is about ${expected}px`);
    assert.ok(await js("(() => { const a = document.querySelector('#chat-main').getBoundingClientRect(), b = document.querySelector('.artifact-panel').getBoundingClientRect(); return b.width > 0 && b.left >= a.right; })()"), 'The pane sits beside the chat');
    assert.ok(await js("document.querySelector('#chat-main').scrollWidth <= document.querySelector('#chat-main').clientWidth + 2 && document.querySelector('.chat-input-bar').scrollWidth <= document.querySelector('.chat-input-bar').clientWidth + 2"), 'The narrow chat and composer fit');
  };
  win.setContentSize(1920, 1080);
  await navigate('chat', { sessionId: 's1' });
  await waitFor("!!document.querySelector(':is(.artifact-card, .mr-doc-preview)')");
  await js("localStorage.removeItem('kairos:chat-pane-width'); if (document.querySelector('#chat-history-toggle').getAttribute('aria-expanded') === 'true') document.querySelector('#chat-history-toggle').click()");
  await js("(async () => { const card = document.querySelector(':is(.artifact-card, .mr-doc-preview)'); card.click(); for (let i = 0; i < 600 && !document.querySelector('.media-viewer-pane:not([hidden])'); i++) await new Promise(r => setTimeout(r, 25)); const pane = document.querySelector('.media-viewer-pane:not([hidden])'); if (!pane) throw new Error('the viewer did not offer Open beside chat'); pane.click(); return true; })()");
  await waitFor("!!document.querySelector('.artifact-document')");
  await split('default');
  assert.equal(await js("document.querySelector('.chat-pane-resizer').getAttribute('role')"), 'separator');
  assert.equal(await js("document.querySelector('.chat-pane-resizer').getAttribute('aria-orientation')"), 'vertical');
  await capture('artifact-split-1920');

  // Real Chromium pointer input exercises pointer capture across the pane.
  const handle = await js("(() => { const r = document.querySelector('.chat-pane-resizer').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 150 }; })()");
  const mouse = params => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', params);
  await mouse({ type: 'mousePressed', ...handle, button: 'left', clickCount: 1 });
  await mouse({ type: 'mouseMoved', x: handle.x + 96, y: handle.y, button: 'left', buttons: 1 });
  assert.equal(await js("getComputedStyle(document.querySelector('#chat-main')).transitionDuration"), '0s', 'Dragging has no width transition');
  await mouse({ type: 'mouseReleased', x: handle.x + 96, y: handle.y, button: 'left', clickCount: 1 });
  const dragged = (await defaultWidth()) + 96;
  await split(dragged);
  assert.equal(await js("localStorage.getItem('kairos:chat-pane-width')"), String(dragged));
  await close();
  assert.equal(await js("document.activeElement.matches('#chat-messages :is(.artifact-card, .mr-doc-preview)')"), true, 'Opened beside the chat from the viewer, closing gives the card its focus back');
  await open('project-brief.md'); await split(dragged);
  // Persistence also survives a fresh document/module instance.
  await win.loadURL(base);
  await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
  await navigate('chat', { sessionId: 's1' });
  await open('project-brief.md'); await split(dragged);
  const arrow = key => js(`document.querySelector('.chat-pane-resizer').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }))`);
  await arrow('ArrowLeft'); await split(dragged - 24);
  assert.equal(await js("document.querySelector('.chat-pane-resizer').getAttribute('aria-valuenow')"), String(dragged - 24));
  await js("document.querySelector('.chat-pane-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await split('default');
  // Keyboard resizing clamps at both limits and exposes the same ARIA range.
  await js("{ const h = document.querySelector('.chat-pane-resizer'); for (let i = 0; i < 100; i++) h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); }");
  await delay(250); assert.ok(Math.abs(await width() - 380) < 2);
  assert.ok(await js("document.querySelector('#chat-main').scrollWidth <= document.querySelector('#chat-main').clientWidth + 2 && document.querySelector('.chat-input-bar').scrollWidth <= document.querySelector('.chat-input-bar').clientWidth + 2"), 'The minimum-width chat fits');
  await js("{ const h = document.querySelector('.chat-pane-resizer'); for (let i = 0; i < 100; i++) h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); }");
  await delay(250);
  assert.ok(await js("Math.abs(document.querySelector('#chat-main').getBoundingClientRect().width - Number(document.querySelector('.chat-pane-resizer').getAttribute('aria-valuemax'))) < 2"));
  await js("document.querySelector('.chat-pane-resizer').dispatchEvent(new MouseEvent('dblclick'))");
  await split('default');

  await js("import('/static/js/sideChat.js').then(m => m.openSideChat('s3'))");
  await waitFor("!!document.querySelector('.side-chat')");
  await js("document.querySelector('.artifact-maximize').click()");
  assert.equal(await js("getComputedStyle(document.querySelector('#chat-main')).display"), 'none');
  assert.equal(await js("document.querySelector('#chat-main').inert"), true);
  assert.equal(await js("getComputedStyle(document.querySelector('.chat-pane-resizer')).display"), 'none');
  assert.equal(await js("getComputedStyle(document.querySelector('.side-chat')).display"), 'none', 'Maximize also hides the existing side chat');
  // The pane lives in the chat's one side panel (2026-12-05), which keeps its own margins when maximized (the edges never move):
  // the pane fills that panel and the panel fills the row (a 12px gap on its left), with the chat column hidden.
  const fill = await js("(() => { const l = document.querySelector('.chat-layout').getBoundingClientRect(), side = document.querySelector('.chat-side-panel.is-pane').getBoundingClientRect(), pane = document.querySelector('.artifact-panel').getBoundingClientRect(); return { layout: [l.left, l.right], side: [side.left, side.right], pane: [pane.left, pane.right] }; })()");
  assert.ok(Math.abs(fill.pane[1] - fill.pane[0] - (fill.side[1] - fill.side[0])) <= 4 && fill.side[0] - fill.layout[0] <= 24 && fill.layout[1] - fill.side[1] <= 24 && fill.side[1] - fill.side[0] > fill.layout[1] - fill.layout[0] - 48, 'The maximized pane fills the side panel, which fills the row: ' + JSON.stringify(fill));
  await capture('artifact-maximized');
  await js("document.querySelector('.artifact-maximize').click()");
  assert.ok(await js("!document.querySelector('.side-chat').inert && getComputedStyle(document.querySelector('.side-chat')).display === 'flex'"), 'Restore preserves the side chat');
  await js("import('/static/js/sideChat.js').then(m => m.closeSideChat())");
  await split('default');
  await js("document.querySelector('.artifact-maximize').click()");
  await escape(); assert.ok(await js("!!document.querySelector('.artifact-panel') && !document.querySelector('#chat-main').inert"), 'First Escape restores');
  await escape(); assert.equal(await js("!!document.querySelector('.artifact-panel')"), false, 'Second Escape closes');

  await open('project-brief.md');
  await js(`(() => { const p = document.querySelector('${active}'); p.querySelector('[aria-label="Code"]').click(); p.querySelector('.artifact-preview').scrollTop = 180; window.artifactSource = p.querySelector('.artifact-source'); })()`);
  await open('review-notes.txt');
  assert.equal(await tabCount(), 2);
  assert.ok(await js(`document.querySelector('${active}').textContent.includes('Review notes')`));
  await capture('artifact-two-tabs');
  await select(0);
  assert.ok(await js(`document.querySelector('${active} .artifact-source') === window.artifactSource && document.querySelector('${active} .artifact-preview').scrollTop === 180`), 'Source selection, DOM and scroll position survive switching');
  await open('review-notes.txt');
  assert.equal(await tabCount(), 2, 'Reopening a URL activates without duplicating');
  await openPicker();
  await js("document.querySelector('.makes-picker-menu [data-tab-index=\"0\"] .makes-pick-close').click()");
  assert.equal(await tabCount(), 1, 'The close button in the picker closes that make');
  await js("document.querySelector('.makes-picker-menu [data-tab-index]').dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))");
  assert.equal(await js("!!document.querySelector('.artifact-panel') || document.querySelector('.chat-layout').classList.contains('has-pane')"), false, 'Closing the last tab removes pane and split');
  assert.equal(await js("document.activeElement.matches(':is(.artifact-card, .mr-doc-preview)')"), true, 'Close restores the opener');

  // Every existing renderer still builds into its own tab.
  await open('workspace.pptx');
  await js("document.querySelector('[aria-label=\"Next slide\"]').click()");
  await open('budget.xlsx');
  await js(`document.querySelector('${active} .office-tab:last-child').click()`);
  await select(0);
  assert.ok(await js(`document.querySelector('${active} .office-body .office-slide').textContent.includes('Next steps')`), 'Slide state survives switching');
  await select(1);
  assert.equal(await js(`document.querySelector('${active} .office-tab.active').textContent`), 'Actual', 'Sheet state survives switching');
  for (const [name, selector] of [['brief.docx', '.office-doc'], ['budget.csv', '.office-grid'], ['preview.html', '.artifact-frame'], ['reference.pdf', '.artifact-pdf-page'], ['download.zip', '.artifact-fallback'], ['workspace.png', '.artifact-image-viewport img']]) {
    await open(name); await waitFor(`!!document.querySelector('${active} ${selector}')`);
  }
  await waitFor(`document.querySelector('${active} .artifact-image-viewport img')?.naturalWidth === 1`);
  await select(5);
  await js(`document.querySelector('${active} [aria-label="Next PDF page"]').click()`);
  await waitFor(`document.querySelector('${active} .artifact-pdf-page')?.getAttribute('aria-label').includes('page 2 of 2')`);
  await select(1); await select(5);
  assert.ok(await js(`document.querySelector('${active} .artifact-pdf-page').getAttribute('aria-label').includes('page 2 of 2')`), 'PDF page state survives switching');
  await capture('artifact-pdf-tabs');
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'color', color: '#23302e' }))");
  await capture('artifact-dark-theme');
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
  await close();

  // Pane exclusivity includes the native browser bridge. This synthetic
  // bridge records closing without navigating to an external site.
  await js(`(() => { window.originalJarvis = window.jarvis; window.nativeBrowserClosed = 0; window.nativeBrowserVisibility = [];
    window.jarvis = { ...window.jarvis, browser: {
      setBounds() {}, setVisible(value) { window.nativeBrowserVisibility.push(value); }, close() { window.nativeBrowserClosed++; },
      onHostResized() { return () => {}; }, onState() { return () => {}; }, onError() { return () => {}; },
      open() { return Promise.resolve({ ok: true, url: 'https://example.com/' }); }
    } }; })()`);
  await js("import('/static/js/browserPane.js').then(m => m.openBrowser('https://example.com/'))");
  await split('default');
  const browserHandle = await js("(() => { const r = document.querySelector('.chat-pane-resizer').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 150 }; })()");
  await mouse({ type: 'mousePressed', ...browserHandle, button: 'left', clickCount: 1 });
  await mouse({ type: 'mouseMoved', x: browserHandle.x + 24, y: browserHandle.y, button: 'left', buttons: 1 });
  assert.deepEqual(await js("window.nativeBrowserVisibility"), [false], 'Native browser hides during a captured drag');
  await mouse({ type: 'mouseReleased', x: browserHandle.x + 24, y: browserHandle.y, button: 'left', clickCount: 1 });
  assert.deepEqual(await js("window.nativeBrowserVisibility"), [false, true], 'Native browser returns after the drag');
  await js("document.querySelector('.chat-pane-resizer').dispatchEvent(new MouseEvent('dblclick'))");
  await split('default');
  await open('project-brief.md');
  assert.equal(await js("window.nativeBrowserClosed"), 1);
  assert.equal(await js("document.querySelectorAll('.artifact-panel').length"), 1);
  await js("window.jarvis = window.originalJarvis; delete window.originalJarvis");
  await js("import('/static/js/chatFilesPane.js').then(m => m.openChatFiles('s1'))");
  await waitFor("!!document.querySelector('.chat-file-row')"); await split('default');
  await js("import('/static/js/chatComputerPane.js').then(m => m.openChatComputer('s1', { closed_at: 1, title: 'Saved computer' }))");
  await split('default');
  assert.equal(await js("document.querySelectorAll('.artifact-panel').length"), 1);
  await open('project-brief.md');

  win.setContentSize(1280, 900); await split('default'); await capture('artifact-split-1280');
  await js("document.querySelector('.artifact-maximize').click()");
  win.setContentSize(900, 900); await delay(300);
  // Narrow: the chat's one side panel (which holds the pane) floats over the chat; the pane fills it (2026-12-05).
  assert.equal(await js("getComputedStyle(document.querySelector('.chat-side-panel.is-pane')).position"), 'absolute');
  assert.ok(await js("document.querySelector('.chat-side-panel.is-pane').contains(document.querySelector('.artifact-panel'))"), 'The pane is inside the floating side panel');
  assert.equal(await js("getComputedStyle(document.querySelector('.chat-pane-resizer')).display"), 'none');
  assert.equal(await js("getComputedStyle(document.querySelector('.artifact-maximize')).display"), 'none');
  assert.ok(await js("!document.querySelector('#chat-main').inert && document.querySelector('.artifact-panel').getBoundingClientRect().left < document.querySelector('#chat-main').getBoundingClientRect().right"), '900px restores the chat and overlays the pane');
  await capture('artifact-overlay-900');
  win.setContentSize(390, 844); await delay(250);
  assert.equal(await js("Math.round(document.querySelector('.artifact-panel').getBoundingClientRect().width)"), 390);
  assert.deepEqual(await js("[...document.querySelectorAll('.artifact-viewer button')].filter(b => b.getBoundingClientRect().width > 0 && (b.getBoundingClientRect().width < 43.99 || b.getBoundingClientRect().height < 43.99)).map(b => b.className + '|' + (b.getAttribute('aria-label') || b.textContent.trim()).slice(0, 24) + '|' + b.getBoundingClientRect().width + 'x' + b.getBoundingClientRect().height)"), [], 'Phone controls have 44px targets');
  await js("document.documentElement.classList.add('electron-shell')");
  // The conversation reveals with a clip, not a transform, so the fixed pane is correct even mid-animation.
  assert.equal(await js("document.querySelector('.artifact-panel').getBoundingClientRect().top"), 40, 'Phone preview clears the desktop window buttons (--window-controls-h, the 40 px band since 2026-12-09)');
  assert.deepEqual(await js(`(() => { const heads = [...document.querySelectorAll('.artifact-panel .makes-head')].filter(n => n.getClientRects().length); if (!heads.length) return [];
    const found = [], walk = rules => { for (const r of rules) { if (r.media && !matchMedia(r.media.mediaText).matches) continue; if (r.cssRules?.length && !r.selectorText) walk(r.cssRules); else if (r.style?.display && r.selectorText && heads[0].matches(r.selectorText)) found.push(r.selectorText + ' => ' + r.style.display + r.style.getPropertyPriority('display')); } };
    for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* another origin */ } } return found; })()`), [], 'on a phone the floating controls are the one header');
  // No carets: the name of the make and the Makes button open their lists without an arrow.
  assert.deepEqual(await js("[document.querySelector('.artifact-viewer .makes-phone-title')?.querySelectorAll('svg').length, document.querySelector('.artifact-viewer .makes-picker-btn')?.querySelectorAll('svg').length]"), [0, 1], 'the make\'s name has no arrow and Makes has its own icon only');
  await capture('artifact-phone-titlebar');
  await js("document.documentElement.classList.remove('electron-shell')");
  win.setContentSize(1920, 1080);
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await js("getComputedStyle(document.querySelector('#chat-main')).transitionDuration"), '0s');
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
  // A chat switch keeps the documents and replaces their origin labels.
  await navigate('chat', { sessionId: 's2' });
  assert.equal(await js("Number(document.querySelector('.chat-layout .makes-pane').dataset.count)"), 1);
  assert.match(await js("document.querySelector('.artifact-origin').textContent"), /^from /);
  await close();
  // Storage failures cannot prevent opening, resizing, resetting or closing.
  await js("window.originalStorageGet = Storage.prototype.getItem; window.originalStorageSet = Storage.prototype.setItem; Storage.prototype.getItem = Storage.prototype.setItem = () => { throw new Error('Storage unavailable'); }; true");
  try {
    await open('review-notes.txt'); await arrow('ArrowRight'); await delay(250);
    // Under load the width can settle after the fixed delay (the diagnostic below then shows equal values); give it a second.
    const expectedWidth = (await defaultWidth()) + 24;
    for (let tries = 0; tries < 20 && Math.abs((await width()) - expectedWidth) >= 2; tries++) await delay(50);
    const actualWidth = await width();
    assert.ok(Math.abs(actualWidth - expectedWidth) < 2, 'Storage-unavailable keyboard resize: ' + JSON.stringify(await js("({actual:document.querySelector('#chat-main').getBoundingClientRect().width, expected:Math.round(document.querySelector('.has-pane').clientWidth*.6)+24, preferred:document.querySelector('.has-pane').style.getPropertyValue('--chat-pane-width'), aria:document.querySelector('.chat-pane-resizer').getAttribute('aria-valuenow'), animations:document.querySelector('#chat-main').getAnimations().map(a=>({state:a.playState,time:a.currentTime,keyframes:a.effect.getKeyframes()}))})")));
    await close();
  } finally {
    await js("Storage.prototype.getItem = window.originalStorageGet; Storage.prototype.setItem = window.originalStorageSet; delete window.originalStorageGet; delete window.originalStorageSet; localStorage.removeItem('kairos:chat-pane-width')");
  }
  win.setContentSize(1440, 900); await navigate('home');
  console.log('PASS: artifact split, pointer/keyboard resize and persistence, maximize/Escape, retained tabs/renderers, pane exclusivity and overlays.');

};

// -- The Makes pane for files (2026-11-25, Makes unit A). Run by scripts/ui-smoke.cjs --makes-only and in the full run, in Night and
// Parchment, at the desktop width and at 1100px, holding the renderer to no console error and no ResizeObserver loop. The cases that
// need a design (one pane, the picker, the board's Code, the design's versions) are in design-canvas-checks.cjs (makes).
module.exports.makes = async function makesFiles({ js, win, waitFor, capture, base, delay, navigate, errors }) {
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(250); };
  const pane = '.makes-pane', active = `${pane} .artifact-tab-panel:not([hidden])`;
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  const open = name => js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_${name}', '${name}', null))`);
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  const label = () => js(`document.querySelector('${active} .makes-step-label')?.textContent || ''`);
  const disabled = sel => js(`document.querySelector('${active} ${sel}').disabled`);
  const view = mode => click(`${active} [aria-label="${mode}"]`);
  const reload = async () => {
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
  };
  try {
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [width, height] of [[1440, 900], [1100, 800]]) {
        const where = `${look} ${width}`;
        const failures = errors.length;
        win.setContentSize(width, height); await delay(350);
        await navigate('chat', { sessionId: 's1' });
        await waitFor("!!document.querySelector('.chat-layout')");
        await close(); await delay(150);

        // makes-code-toggle (files): HTML, Markdown and SVG each show their source under Code and come back under Preview.
        await open('preview.html');
        await waitFor(`!!document.querySelector('${active} .artifact-frame')`);
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), false, `the switch shows for HTML (${where})`);
        assert.equal(await js(`document.querySelector('${active} [aria-label="Preview"]').getAttribute('aria-checked')`), 'true');
        await view('Code');
        await waitFor(`!!document.querySelector('${active} .artifact-source')`);
        assert.ok(await js(`document.querySelector('${active} .artifact-source').textContent.includes('Workspace preview') && document.querySelector('${active} .artifact-source').getBoundingClientRect().height > 10`), `the HTML source is visible (${where})`);
        await capture(`makes-code-file-${look}-${width}`);
        await view('Preview');
        await waitFor(`!!document.querySelector('${active} .artifact-frame')`);
        // Security: the file preview keeps its no-script renderer, and no frame in the pane runs scripts beside same-origin.
        assert.equal(await js(`document.querySelector('${active} .artifact-frame').getAttribute('sandbox')`), 'allow-same-origin', `the HTML preview keeps its no-script sandbox (${where})`);
        assert.equal(await js(`[...document.querySelectorAll('${pane} iframe')].filter(f => /allow-scripts/.test(f.getAttribute('sandbox') || '') && /allow-same-origin/.test(f.getAttribute('sandbox') || '')).length`), 0, `no frame has scripts and same-origin together (${where})`);
        await close();
        await open('project-brief.md');
        await waitFor(`!!document.querySelector('${active} .artifact-document h1')`);
        await view('Code');
        await waitFor(`!!document.querySelector('${active} .artifact-source')`);
        assert.ok(await js(`[...document.querySelectorAll('${active} .artifact-source .artifact-line')].map(l => l.lastChild.textContent).join('\\n').startsWith('# Project brief')`), `the Markdown source is visible (${where})`);
        await view('Preview');
        await waitFor(`!!document.querySelector('${active} .artifact-document h1')`);
        await close();
        await open('icon.svg');
        await waitFor(`!!document.querySelector('${active} .artifact-svg-image')`);
        await view('Code');
        await waitFor(`!!document.querySelector('${active} .artifact-source')`);
        assert.ok(await js(`document.querySelector('${active} .artifact-source').textContent.includes('<svg')`), `the SVG source is visible (${where})`);
        await view('Preview');
        await close();
        // Plain text has only the source, so there is no switch for it; a picture has no switch and no Copy.
        await open('review-notes.txt');
        await waitFor(`!!document.querySelector('${active} .artifact-source')`);
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), true, `no switch for plain text (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-copy').hidden`), false, `Copy is offered for text (${where})`);
        await close();

        // makes-stepper (files): v1..v3 from the same file linked in three replies; the label and both ends.
        await open('review-notes.txt');
        await waitFor(`!!document.querySelector('${active} .artifact-source')`);
        assert.equal(await js(`document.querySelector('${active} .makes-stepper').hidden`), true, `one version has no stepper (${where})`);
        await js("import('/static/js/chatContent.js').then(m => { const card = document.createElement('div'); card.className = 'msg assistant'; const body = document.createElement('div'); body.className = 'msg-body'; m.renderMessageBody(body, '[v1](/generated-files/012345abcdef_review-notes.txt)\\n\\n[v2](/generated-files/abcdef012345_review-notes.txt)\\n\\n[v3](/generated-files/fedcba000001_review-notes.txt)', 's1'); card.append(body); document.querySelector('#chat-messages').append(card); window.versionFixture = card; })");
        await waitFor(`document.querySelector('${active} .makes-stepper')?.hidden === false`);
        assert.equal(await label(), 'v1 of 3', `the first of three (${where})`);
        assert.equal(await disabled('.makes-step-prev'), true, `no older than v1 (${where})`);
        assert.equal(await disabled('.makes-step-next'), false);
        await click(`${active} .makes-step-next`);
        await waitFor(`document.querySelector('${active} .makes-download')?.getAttribute('href')?.includes('abcdef012345')`);
        assert.equal(await label(), 'v2 of 3');
        await click(`${active} .makes-step-next`);
        await waitFor(`document.querySelector('${active} .makes-download')?.getAttribute('href')?.includes('fedcba000001')`);
        assert.equal(await label(), 'v3 of 3', `the last of three (${where})`);
        assert.equal(await disabled('.makes-step-next'), true, `no newer than v3 (${where})`);
        assert.equal(await disabled('.makes-step-prev'), false);
        assert.equal(await js(`document.querySelectorAll('${pane} .artifact-tab-panel').length`), 1, `stepping stays inside the one make (${where})`);
        await capture(`makes-stepper-file-${look}-${width}`);
        await click(`${active} .makes-step-prev`);
        await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v2 of 3'`);
        await js('window.versionFixture.remove(); delete window.versionFixture');
        await close();

        // makes-fullscreen (file): the pane covers the window; Escape leaves it and focus returns; a second Escape closes the pane as before.
        await open('project-brief.md');
        await waitFor(`!!document.querySelector('${active} .artifact-document')`);
        await js(`(() => { const b = document.querySelector('${active} .makes-fullscreen-btn'); b.focus(); b.click(); })()`);  // a real press focuses the button first
        await waitFor(`document.querySelector('${pane}').classList.contains('makes-fullscreen') && document.querySelector('${pane}').getAnimations().every(a => a.playState !== 'running')`);
        const box = await js(`(() => { const r = document.querySelector('${pane}').getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: innerWidth, h: innerHeight }; })()`);
        assert.ok(box.l === 0 && box.r === box.w && box.b === box.h, `full screen covers the window: ${JSON.stringify(box)} (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-fullscreen-btn').getAttribute('aria-pressed')`), 'true');
        await capture(`makes-fullscreen-file-${look}-${width}`);
        await escape();
        await waitFor(`!document.querySelector('${pane}').classList.contains('makes-fullscreen')`);
        assert.ok(await js(`document.activeElement === document.querySelector('${pane} .makes-fullscreen-btn')`), `focus returns to the Full screen button (${where})`);
        assert.ok(await js(`document.querySelector('${pane}').parentElement.tagName !== 'BODY' && !!document.querySelector('${active} .artifact-document')`), `the pane and its document are back (${where})`);
        await escape();
        assert.equal(await js(`!!document.querySelector('${pane}') && document.querySelector('${pane}').isConnected && document.querySelector('.chat-layout').classList.contains('has-pane')`), false, `the next Escape closes the pane (${where})`);

        // makes-restore (files): after a restart the same make is active and Maximize is kept (Maximize is the split's, so not at 1100px).
        await open('project-brief.md'); await open('review-notes.txt');
        await waitFor(`!!document.querySelector('${active} .artifact-source')`);
        if (width > 1100) { await click(`${active} .artifact-maximize`); await waitFor("document.querySelector('.chat-layout').classList.contains('pane-maximized')"); }
        await delay(150);
        await reload();
        await navigate('chat', { sessionId: 's1' });
        if (width <= 1100) await click(".chat-pane-icon[aria-label^='Makes']");
        await waitFor(`document.querySelector('${active} h2')?.textContent === 'review-notes.txt' && !!document.querySelector('${active} .artifact-source')`);
        assert.equal(await js("document.querySelector('.makes-pane').dataset.count"), '2', `both makes come back (${where})`);
        assert.equal(await js("document.querySelector('.chat-layout').classList.contains('pane-maximized')"), width > 1100, `Maximize is kept (${where})`);
        // Old saves (before the Makes pane) are read as they were.
        await js("(() => { const saved = JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex')); delete saved.v; delete saved.open; localStorage.setItem('jarvis:artifact-pane:Alex', JSON.stringify(saved)); })()");
        if (width > 1100) await click(`${active} .artifact-maximize`);
        await close();
        assert.deepEqual(errors.slice(failures), [], `no console errors or ResizeObserver loop (${where})`);
        console.log(`PASS makes (files) ${where}`);
      }
    }
    // The saved state keeps its key and gains a version; a save from before the Makes pane has neither `v` nor `open` and still opens the pane.
    await win.setContentSize(1440, 900); await delay(250);
    await navigate('chat', { sessionId: 's1' });
    await open('project-brief.md');
    const saved = await js("JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex'))");
    assert.equal(saved.v, 2, 'the saved state is version 2'); assert.equal(saved.open, true); assert.equal(saved.tabs.length, 1);
    await close();
    await js("localStorage.setItem('jarvis:artifact-pane:Alex', JSON.stringify({ tabs: [{ sessionId: 's1', url: '/generated-files/012345abcdef_project-brief.md', name: 'project-brief.md' }], active: 0, maximized: false }))");
    await reload();
    await navigate('chat', { sessionId: 's1' });
    await waitFor(`!!document.querySelector('${active} .artifact-document')`);
    assert.equal(await js("document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) h2').textContent"), 'project-brief.md', 'an old save opens as it did');
    await close();
    // Closing the pane is remembered: it stays closed after a restart, and the Makes button brings it back.
    await open('project-brief.md');
    await click(`${active} .makes-close`);
    await waitFor("!document.querySelector('.chat-layout').classList.contains('has-pane')");
    assert.equal(await js("JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex')).open"), false);
    await reload();
    await navigate('chat', { sessionId: 's1' });
    // It is never drawn at all: the pane is built parked, so it does not slide in and out while the saved makes are checked.
    for (let i = 0; i < 15; i++) {
      assert.equal(await js("document.querySelector('.chat-layout').classList.contains('has-pane')"), false, 'a closed pane stays closed after a restart, and never flashes open');
      await delay(40);
    }
    await click(".chat-pane-icon[aria-label^='Makes']");
    await waitFor(`!!document.querySelector('${active} .artifact-document')`);
    await close();
  } finally {
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
};
