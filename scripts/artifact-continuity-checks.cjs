const assert = require('node:assert/strict');

module.exports = async function checkArtifactContinuity({ js, win, waitFor, capture, base, delay, navigate, writes, demoState, reads, liveControls }) {
  const active = '.chat-layout .artifact-tab-panel:not([hidden])';
  const title = 'A clearer direction for the workspace';
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const reset = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  // The Makes pane lists what is open in its picker (the tab strip is gone): pick, count and close go through it.
  const openPicker = async () => { await js("document.querySelector('.chat-layout .makes-picker-btn').click()"); await waitFor("!!document.querySelector('.makes-picker-menu .makes-row')"); };
  const select = async index => { await openPicker(); await js(`document.querySelector('.makes-picker-menu [data-tab-index="${index}"] .makes-pick').click()`); await waitFor("!document.querySelector('.makes-picker-menu')"); };
  const closeTab = async index => {
    await openPicker(); await js(`document.querySelector('.makes-picker-menu [data-tab-index="${index}"] .makes-pick-close').click()`);
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))"); await waitFor("!document.querySelector('.makes-picker-menu')");
  };
  const add = async text => {
    await js(`(() => { const button = document.querySelector('${active} .artifact-select'); if (button.getAttribute('aria-pressed') !== 'true') button.click(); })()`);
    await js(`document.querySelector('${active} [data-pick="md:lines=1-1"]').dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true }))`);
    await js(`(() => { const box = document.querySelector('${active} .artifact-comment-box'); box.querySelector('textarea').value = ${JSON.stringify(text)}; box.querySelector('button').click(); })()`);
    await delay(50);
  };
  const send = () => js(`document.querySelector('${active} .artifact-foreign-actions .primary').click()`);
  const count = () => js("Number(document.querySelector('.chat-layout .makes-pane')?.dataset.count || 0)");
  const heading = () => js(`document.querySelector('${active} .artifact-foreign-bar strong').textContent`);
  const assertS2 = async () => assert.equal(await js("document.querySelector('.chat-title').textContent"), 'Planning the week ahead');
  // Settled layout, never a fixed delay (2026-12-03: both failed under load). The chat column is the saved split
  // clamped to a share of the chat area, so it moves while the area is still laid out (a rail or sidebar restored
  // after a restart, the pane's entrance, the width transition): read it once nothing has moved for 10 frames.
  const settledWidth = () => js(`(async () => {
    const main = document.querySelector('#chat-main'), layout = main.closest('.chat-layout');
    const frame = () => new Promise(r => requestAnimationFrame(r));
    let last = '', same = 0;
    for (let i = 0; i < 1200 && same < 10; i++) {
      await frame();
      const busy = layout.classList.contains('pane-opening') || main.getAnimations().some(a => a.playState === 'running');
      const now = layout.getBoundingClientRect().width + ',' + main.getBoundingClientRect().width;
      same = !busy && now === last ? same + 1 : 0; last = now;
    }
    if (same < 10) throw new Error('the chat layout never settled: ' + last);
    return main.getBoundingClientRect().width; })()`);
  // App menus close on any outside scroll: open one only after 10 frames with no scroll anywhere (a restored reading
  // position, the transcript settling), not after a fixed delay.
  const scrollQuiet = () => js(`new Promise((resolve, reject) => {
    let quiet = 0, frames = 0; const onScroll = () => { quiet = 0; };
    document.addEventListener('scroll', onScroll, true);
    const tick = () => {
      if (++frames > 1200 || ++quiet >= 10) { document.removeEventListener('scroll', onScroll, true); return frames > 1200 ? reject(new Error('scrolling never stopped')) : resolve(true); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick); })`);
  const startWrites = writes.length;
  // The picker's list of makes comes from the real routes, in a helper that starts on the first request (makes-app-checks.cjs).
  assert.equal(await js("fetch('/api/makes?chat=s2').then(r => r.status)"), 200, 'the makes helper answers');
  win.setContentSize(1920, 1080);
  await navigate('chat', { sessionId: 's1' }); await reset();
  await js("(async () => { const card = document.querySelector(':is(.artifact-card, .mr-doc-preview)'); card.click(); for (let i = 0; i < 600 && !document.querySelector('.media-viewer-pane:not([hidden])'); i++) await new Promise(r => setTimeout(r, 25)); const pane = document.querySelector('.media-viewer-pane:not([hidden])'); if (!pane) throw new Error('the viewer did not offer Open beside chat'); pane.click(); return true; })()"); await waitFor(`!!document.querySelector('${active} .artifact-document')`);
  await js(`window.retainedArtifact = document.querySelector('${active} .artifact-document'); document.querySelector('${active} .artifact-preview').scrollTop = 180`);
  await js("import('/static/js/views/chat.js').then(m => m.openSessionById('s2'))");
  assert.equal(await count(), 1);
  assert.equal(await js(`document.querySelector('${active} .artifact-origin').textContent`), `from ${title}`);
  assert.equal(await js(`document.querySelector('${active} .artifact-origin').hidden`), false);
  assert.ok(await js(`document.querySelector('${active} .artifact-document') === window.retainedArtifact`));
  // Let the restored scroll offset's scroll event land first; app menus
  // close on any outside scroll, as a person can't click within that frame.
  // The reopen entrance resizes the chat column, so wait for the settled split too.
  await waitFor("!document.querySelector('.chat-layout.pane-opening')");
  await scrollQuiet();
  await click('.chat-layout .makes-picker-btn');
  await waitFor("[...document.querySelectorAll('.artifact-open-menu .makes-pick strong')].some(n => n.textContent === 'weekly-plan.md')");
  assert.equal(await js("document.querySelector('.artifact-open-menu .custom-select-heading').textContent"), 'This chat');
  await js("document.querySelector('.artifact-open-menu input').value='weekly'; document.querySelector('.artifact-open-menu input').dispatchEvent(new Event('input')); document.querySelector('.artifact-open-menu .custom-select-item').click()");
  await waitFor(`document.querySelector('${active} h2')?.textContent === 'weekly-plan.md' && !!document.querySelector('${active} .artifact-document')`);
  assert.equal(await count(), 2);
  await select(0);
  await capture('artifact-two-chats-origin');
  await js("document.querySelector('.chat-pane-resizer').dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight', bubbles:true }))");
  const width = await settledWidth();
  await click('.artifact-maximize');
  await navigate('home');
  assert.equal(await js("!!document.querySelector('.chat-layout .artifact-viewer')"), false);
  await navigate('chat', { sessionId: 's2' });
  assert.equal(await count(), 2);
  assert.equal(await js("document.querySelector('.chat-layout').classList.contains('pane-maximized')"), true);
  const restored = await js(`({ retained: document.querySelector('${active} .artifact-document') === window.retainedArtifact,
    scroll: document.querySelector('${active} .artifact-preview').scrollTop,
    max: document.querySelector('${active} .artifact-preview').scrollHeight - document.querySelector('${active} .artifact-preview').clientHeight })`);
  assert.ok(restored.retained && restored.scroll > 0 && restored.scroll < 250,
    'Maximized document keeps its DOM and reading position: ' + JSON.stringify(restored));
  await click('.artifact-maximize');
  assert.ok(Math.abs(await settledWidth() - width) < 2, 'Restoring from maximize keeps the chat width');
  await add('Make this plan clearer.');
  assert.equal(await js("document.querySelectorAll('.artifact-comment-chip').length"), 0);
  assert.equal(await heading(), `1 comment for ${title}`);
  assert.equal(await js(`document.querySelector('${active} .artifact-comment-actions .primary').textContent`), 'Add comment');
  assert.equal(await js(`document.querySelectorAll('${active} .artifact-commented').length`), 1);
  await js(`document.querySelector('${active} [aria-label="Note for the chat"]').value = 'Please revise the plan.'; document.querySelector('${active} [aria-label="Note for the chat"]').dispatchEvent(new Event('input'))`);
  await capture('artifact-foreign-comment-bar');
  // Drafts restore; only the selected tab has a renderer after restart.
  const readStart = reads.length;
  await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
  await navigate('chat', { sessionId: 's2' });
  await waitFor(`!!document.querySelector('${active} .artifact-document')`);
  assert.equal(await count(), 2); assert.equal(await heading(), `1 comment for ${title}`);
  const restarted = await settledWidth();
  assert.ok(Math.abs(restarted - width) < 2, `Restart restores the chat width: ${restarted} vs ${width}`);
  assert.equal(await js(`document.querySelector('${active} [aria-label="Note for the chat"]').value`), 'Please revise the plan.');
  // The tab not on show has loaded nothing. A document in the chat itself draws its first page (mediaReply.js), one read each.
  const hidden = await js(`[...document.querySelectorAll('.chat-layout .artifact-tab-panel[hidden]')].map(n => n.querySelectorAll('.artifact-document').length)`);
  assert.deepEqual(hidden, [0], 'only the selected tab has a renderer after a restart');
  const drawn = await js("document.querySelectorAll('#chat-messages .mr-doc[data-viewer-name=\"weekly-plan.md\"]').length");
  const read = reads.slice(readStart).filter(read => read.path === '/api/chat/artifacts/content' && read.query.url.endsWith('weekly-plan.md')).length;
  assert.ok(read <= drawn, `the hidden tab read its document: ${read} reads, ${drawn} on show in the chat`);
  await send();
  await waitFor(`document.querySelector('${active} .artifact-foreign-actions [role="status"]')?.textContent === 'Done'`);
  const sent = JSON.parse(writes.slice(startWrites).find(write => write.path === '/api/chat/live').body);
  assert.equal(sent.session_id, 's1'); assert.equal(sent.message, 'Please revise the plan.');
  assert.deepEqual(sent.attachment_ids, []); assert.equal(sent.references.length, 1);
  assert.equal(sent.references[0].kind, 'artifact_comment');
  assert.equal(sent.references[0].url, '/generated-files/012345abcdef_project-brief.md');
  assert.deepEqual(Object.keys(sent.references[0]).sort(), ['comment', 'kind', 'label', 'picks', 'url']);
  await assertS2();
  // Hold server-owned turns open while the foreign review queues and retries.
  demoState.artifactHold = true;
  const requests = () => writes.filter(write => write.path === '/api/chat/live' && JSON.parse(write.body).session_id === 's1');
  const heldBefore = requests().length;
  try {
    await js("import('/static/js/chatStream.js').then(m => { m.startTurn('s1', 'Origin', 'Already working', []); })");
    for (let n = 0; n < 80 && requests().length < heldBefore + 1; n++) await delay(50);
    await add('Queued change.'); await send();
    assert.match(await js(`document.querySelector('${active} .artifact-foreign-actions [role="status"]').textContent`), /is busy; your comments will send when it finishes/);
    assert.equal(requests().length, heldBefore + 1);
    await js(`document.querySelector('${active} .artifact-foreign-actions button:nth-child(3)').click()`);
    assert.equal(await heading(), `1 comment for ${title}`, 'Cancelling preserves the draft');
    await send();
    liveControls.emit('s1', { done: true });
    for (let n = 0; n < 80 && requests().length < heldBefore + 2; n++) await delay(50);
    assert.equal(requests().length, heldBefore + 2);
    assert.equal(JSON.parse(requests().at(-1).body).references[0].comment, 'Queued change.');
    liveControls.emit('s1', { permission: { id: 'artifact-approval', description: 'Edit the plan' } });
    await waitFor(`document.querySelector('${active} .artifact-foreign-actions [role="status"]').textContent === 'Needs approval'`);
    assert.equal(await js(`document.querySelector('${active} .artifact-foreign-actions button:last-child').hidden`), false);
    liveControls.emit('s1', { error: 'Review fixture failure' });
    await waitFor(`document.querySelector('${active} .artifact-foreign-actions .primary').textContent === 'Retry'`);
    assert.equal(await heading(), `1 comment for ${title}`);
    assert.match(await js(`document.querySelector('${active} .artifact-foreign-actions [role="status"]').textContent`), /Review fixture failure/);
    await send();
    for (let n = 0; n < 80 && requests().length < heldBefore + 3; n++) await delay(50);
    assert.equal(requests().length, heldBefore + 3);
    demoState.artifactReviewNewer = true;
    await navigate('home'); liveControls.emit('s1', { done: true });
    await navigate('chat', { sessionId: 's2' });
    await waitFor(`document.querySelector('${active} .makes-stepper')?.hidden === false && !document.querySelector('${active} .makes-step-next').disabled`);
    assert.equal(await js(`document.querySelector('${active} .makes-step-label').textContent`), 'v1 of 2', 'the stepper offers the newer version');
    assert.equal(await js(`document.querySelector('${active} .artifact-foreign-actions [role="status"]').textContent`), 'Done');
    await assertS2();
  } finally {
    demoState.artifactHold = false;
    demoState.artifactReviewNewer = false;
  }
  // Background opens preserve the selected document.
  await closeTab(1);
  await js("document.querySelector(':is(.artifact-card, .mr-doc-preview)').dispatchEvent(new MouseEvent('click', {ctrlKey:true, bubbles:true, cancelable:true}))");
  assert.equal(await count(), 2);
  assert.equal(await js(`document.querySelector('${active} h2').textContent`), 'project-brief.md', 'Control-click keeps the selected tab');
  await closeTab(1);
  await js("document.querySelector(':is(.artifact-card, .mr-doc-preview)').dispatchEvent(new MouseEvent('auxclick', {button:1, bubbles:true, cancelable:true}))");
  assert.equal(await count(), 2, 'a middle click opens it beside the chat too');
  assert.equal(await js(`document.querySelector('${active} h2').textContent`), 'project-brief.md', 'and keeps the selected tab');
  // Replacing the visible pane only parks documents; the header restores it.
  await closeTab(1);
  await click('.chat-files-toggle'); await waitFor("!!document.querySelector('.chat-file-row')");
  await js("document.querySelector('.chat-file-row').dispatchEvent(new MouseEvent('auxclick', {button:1, bubbles:true, cancelable:true}))");
  assert.equal(await count(), 2);
  assert.equal(await js(`document.querySelector('${active} h2').textContent`), 'project-brief.md');
  await closeTab(1);
  await click('.chat-files-toggle'); await waitFor("!!document.querySelector('.chat-file-row')");
  await click('.chat-files-group-heading button');
  assert.equal(await count(), 2, 'Open all adds the group without changing the active document');
  await click('.chat-files-toggle'); await waitFor("!!document.querySelector('.chat-file-row')");
  await click('.chat-documents-toggle'); assert.equal(await count(), 2);
  await click(`${active} .artifact-origin`);
  await waitFor("document.querySelector('.chat-title').textContent === 'A clearer direction for the workspace'");
  assert.equal(await count(), 2);
  await js("import('/static/js/views/chat.js').then(m => m.openSessionById('s2'))");
  // New-chat reset leaves the same documents; phones return with no overlay.
  await js("(() => { document.querySelector('.chat-phone-tools > button').click(); [...document.querySelectorAll('.chat-phone-tools .overflow-menu-item')].find(b => b.textContent.trim() === 'New chat').click(); })()"); assert.equal(await count(), 2);  // the header "..." menu: New chat (2026-10-14)
  win.setContentSize(390, 844); await delay(200); await navigate('home'); await navigate('chat', {sessionId:'s2'});
  assert.equal(await js("!!document.querySelector('.chat-layout .artifact-viewer')"), false);
  await click('.chat-documents-toggle'); assert.equal(await count(), 2);
  win.setContentSize(1920, 1080); await delay(200);
  const stale = '/generated-files/012345abcdef_deleted.md'; demoState.staleArtifacts = [stale];
  await js(`(() => { const saved = JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex')); saved.tabs.push({sessionId:'s1', url:${JSON.stringify(stale)}, name:'deleted.md'}); const foreign = saved.tabs.find(t => t.sessionId === 's1' && t.url !== ${JSON.stringify(stale)}); foreign.comments = [{kind:'artifact_comment', url: foreign.url, comment:'Queued before restart', label: foreign.name, picks:['text:line=1']}]; foreign.queued = true; localStorage.setItem('jarvis:artifact-pane:Alex', JSON.stringify(saved)); })()`);
  await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')").catch(async error => { throw new Error(error.message + ' ' + await js("JSON.stringify({ path: location.pathname, view: document.documentElement.dataset.view, cards: [...document.querySelectorAll('.nc-cards .nc-card')].map(n => n.dataset.card + (n.querySelector('.skeleton') ? ' (loading)' : '')), dialogs: [...document.querySelectorAll('[role=dialog]')].filter(n => n.getClientRects().length).map(n => n.className) })")); }); await navigate('chat', {sessionId:'s2'});
  assert.equal(await count(), 2);
  // A send queued before a restart comes back as a draft and never fires on its own.
  const queuedWrites = writes.length;
  await waitFor("[...document.querySelectorAll('.artifact-foreign-bar .meta')].some(n => n.textContent.includes('Not sent: the app closed'))");
  await delay(300);
  assert.equal(writes.slice(queuedWrites).filter(w => w.path === '/api/chat/live').length, 0, 'restored queued comments are not auto-sent');
  await openPicker();
  assert.ok(await js("[...document.querySelectorAll('.makes-picker-menu .makes-pick strong')].some(name => name.textContent === 'shared-notes.txt')"), 'Chat-file uploads survive restart too');
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))"); await waitFor("!document.querySelector('.makes-picker-menu')");
  assert.equal(await js("[...document.querySelectorAll('.toast')].filter(n => n.textContent.includes('1 saved document removed')).length"), 1);
  demoState.staleArtifacts = [];
  // Moving the parked DOM must keep an HTML iframe's browsing context too.
  await reset();
  await js("import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_preview.html', 'preview.html'))");
  await waitFor(`document.querySelector('${active} .artifact-frame')?.contentDocument?.body?.dataset.pick === 'html:path=body'`);
  await js(`window.retainedFrameDocument = document.querySelector('${active} .artifact-frame').contentDocument; null`);
  await navigate('home'); await navigate('chat', {sessionId:'s2'});
  assert.ok(await js(`document.querySelector('${active} .artifact-frame').contentDocument === window.retainedFrameDocument`), 'HTML browsing context survives parking');
  await reset(); await navigate('home'); win.setContentSize(1440, 900);
  writes.splice(startWrites);
  console.log('PASS: documents across chats/navigation/restart, origins, lazy restore, foreign sends/queue/approval/retry/versions, background opens and stale removal.');
};
