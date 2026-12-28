// Run through ui-smoke.cjs --mobile-chrome-only. Uses the isolated fixture API,
// real layout and native-like insets; no live chat/account is contacted.
const assert = require('node:assert/strict');
module.exports = async ({ js, win, waitFor, capture, delay, navigate, overflow, demoState }) => {
  // Agents became the Bots mode (2026-10-29): the Bots roster and a bot's page take the Agents tab's place below.
  const priorBots = { live: demoState.botsLive, attention: demoState.botsAttention };
  demoState.botsLive = true; demoState.botsAttention = { items: [], feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] };
  const visibleBelow = async (selector, top, label) => {
    assert.equal(await js(`(() => {const n=document.querySelector(${JSON.stringify(selector)});
      if (!n) return false; const r=n.getBoundingClientRect();
      return r.width>0 && r.height>0 && r.top>=${top}-.5 && r.bottom<=innerHeight;})()`), true, label);
  };
  const forgeControl = async (selector, top, side, label) => {
    await visibleBelow(selector, top, label);
    assert.equal(await js(`(() => {const n=document.querySelector(${JSON.stringify(selector)}), r=n.getBoundingClientRect();
      return !n.closest('[hidden],[inert]') && getComputedStyle(n).visibility==='visible' &&
        r.left>=${side}-.5 && r.right<=innerWidth-${side}+.5;})()`), true, label + ' also clears side insets');
  };
  for (const [name, width, height, top, bottom, side] of [
    ['island-phone', 390, 844, 59, 34, 0], ['small-phone', 320, 568, 20, 16, 0],
    ['landscape', 667, 375, 0, 21, 44],
  ]) {
    win.setContentSize(width, height);
    await js(`['top','bottom','left','right'].forEach((s,i)=>document.documentElement.style.setProperty('--native-safe-'+s, [${top},${bottom},${side},${side}][i]+'px'))`);
    await delay(350);
    assert.equal(await js("document.querySelector('.ms-global-frost').getBoundingClientRect().top === 0 && getComputedStyle(document.querySelector('.ms-global-frost i')).backgroundColor === 'rgba(0, 0, 0, 0)'"), true, name + ' untinted frost begins at y=0');
    for (const tab of ['home', 'notes', 'library', 'calendar', 'tasks', 'botsHome']) {
      await navigate(tab); await delay(300);
      await waitFor("!document.querySelector('.ms-menu-btn').hidden");
      await visibleBelow('.ms-menu-btn', top + 5, tab + ' menu button sits on screen, clear of the status area');
      assert.equal(await js("getComputedStyle(document.getElementById('view-content')).scrollbarWidth"), 'none', tab + ' hides scrollbar');
      assert.deepEqual(await overflow(), [], name + ' ' + tab + ' fits');
    }
    await navigate('agents', { agentId: 'a1' });
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-composer-input')");
    await delay(300);
    await visibleBelow('.bv-chat .bv-page-back', top + 5, name + ' bot back clears status area');
    await visibleBelow('.bv-chat .bv-name', top + 5, name + ' bot name clears status area');
    await visibleBelow('.bots-composer', 0, name + ' bot composer is on screen');
    assert.equal(await js(`document.querySelector('.bots-composer').getBoundingClientRect().bottom <= innerHeight - ${bottom} + 1`), true, name + ' bot composer clears the home indicator inset');
    assert.deepEqual(await overflow(), [], name + ' bot page fits');
    await capture(name + '-bot-safe-area');
    // Every other Bots page (2.4.0): its Back clears the status area and the side insets.
    for (const view of ['botsAutomations', 'botsTeamMap', 'botsMake', 'botsArchived', 'botsTemplates', 'botsInbox', 'botsNewRoom', 'botsSettings']) {
      await navigate(view); await waitFor("!!document.querySelector('#view-content .bv-page-back, #view-content.bv-rest .bv-page-back')"); await delay(300);
      await forgeControl('.bv-page-back', top + 5, side, name + ' ' + view + ' Back');
      assert.deepEqual(await overflow(), [], name + ' ' + view + ' fits');
    }
    await navigate('library', { section: 'documents' });
    await waitFor("!!document.querySelector('.library-document-card')");
    await js("document.querySelector('.library-document-card').click()");
    await waitFor("!!document.querySelector('.library-editor')");
    await visibleBelow('.library-editor .view-header', top, name + ' document controls clear status area');
    await waitFor("document.querySelector('.ms-menu-btn').hidden");
    assert.equal(await js("!document.getElementById('mobile-menu-btn') && [...document.querySelectorAll('.library-editor button')].some(b => b.getAttribute('aria-label') === 'Back to Library' && b.getClientRects().length)"), true, 'The document editor has Back to Library in place of the menu button');
    await capture(name + '-document-safe-area');
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.getElementById('chat-messages')");
    // A conversation's header is back, title and the actions capsule; the model pill moved into the composer.
    await visibleBelow('.ms-chat-back', top + 5, name + ' chat back clears status area');
    await visibleBelow('.ms-chat-heading', top + 5, name + ' chat title clears status area');
    await visibleBelow('.ms-chat-capsule', top + 5, name + ' chat actions clear status area');
    await js("document.getElementById('chat-input').focus()"); await delay(450);
    await visibleBelow('#model-picker-btn', 0, name + ' composer model pill is on screen');
    assert.equal(await js(`document.querySelector('.chat-input-bar').getBoundingClientRect().bottom <= innerHeight - ${bottom} + 1`), true, name + ' composer clears the home indicator inset');
    await js('document.activeElement.blur()');
    // 2026-11-17: 'auto' (was 'thin'): any other value turns the ::-webkit-scrollbar rules off in Chromium 121+,
    // so the chat's own 4px scrollbar shows through those rules (interface.css). Hidden would be 'none'.
    assert.equal(await js("getComputedStyle(document.getElementById('chat-messages')).scrollbarWidth"), 'auto', 'Chat retains its scrollbar');
    assert.equal(await js("getComputedStyle(document.getElementById('chat-messages'), '::-webkit-scrollbar').display"), 'block', 'Chat scrollbar is drawn');
    await capture(name + '-chat-safe-area');
    await js("import('/static/js/chatFilesPane.js').then(m=>m.openChatFiles('s1'))");
    await waitFor("!!document.querySelector('.chat-files-panel .artifact-header')");
    await delay(350);
    await visibleBelow('.chat-files-panel .artifact-header', top, name + ' files panel clears status area');
    await capture(name + '-files-safe-area');
    await js("import('/static/js/chatFilesPane.js').then(m=>m.closeChatFiles())");
    await js("import('/static/js/api.js').then(m=>{window.__closeInsetDialog=m.openPanelDialog({title:'Document details',body:m.el('div',{text:'Content'})});})");
    await delay(250);
    await visibleBelow('.panel-dialog .modal-header', top + 12, name + ' dialog title clears status area');
    await visibleBelow('.panel-dialog .modal-close-btn', top + 12, name + ' dialog close is reachable');
    await js('window.__closeInsetDialog.close()');
    await js("import('/static/js/app.js').then(m=>m.switchMode('forge'))");
    await waitFor("(() => {const b=document.querySelector('.mf-dashboard [aria-label=\"New session\"]'); return b && !b.disabled && !b.closest('[hidden],[inert]') && b.getBoundingClientRect().width>0;})()");
    for (const selector of ['.mf-dashboard .ms-header-row', '.mf-dashboard .mf-dashboard-title', '.mf-dashboard .mf-project-trigger', '.mf-dashboard [aria-label="New session"]']) {
      await forgeControl(selector, top, side, name + ' Forge overview controls clear status area');
    }
    assert.deepEqual(await overflow(), [], name + ' Forge overview fits');
    await capture(name + '-forge-overview-safe-area');
    await js("document.querySelector('.mf-dashboard [aria-label=\"New session\"]').click()");
    await waitFor("(() => {const c=document.querySelector('.mf-project[data-forge-page=\"0\"] #mf-new .forge-composer'); return c && !c.closest('[hidden],[inert]') && c.getBoundingClientRect().width>0;})()");
    // New/Sessions stay in the page's own switch at every size (the tab bar that carried them in landscape is gone).
    const newNavigation = '.mf-project .ms-switch';
    assert.equal(await js("getComputedStyle(document.querySelector('.mf-project .ms-switch')).display !== 'none'"), true, name + ' the New/Sessions switch is shown');
    await waitFor(`(() => {const n=document.querySelector(${JSON.stringify(newNavigation)}); return n && !n.closest('[hidden],[inert]') && n.getBoundingClientRect().width>0;})()`);
    for (const selector of ['.mf-project .ms-header-row', newNavigation, '.mf-project [aria-label="Back to Forge Home"]', '#mf-new .forge-composer']) {
      await forgeControl(selector, top, side, name + ' Forge New controls clear status area: ' + selector);
    }
    assert.equal(await js("document.querySelector('#mf-tab-0').getAttribute('aria-selected')"), 'true', name + ' New page is selected');
    // Measure after the view's 0.18 s entrance (style.css view-in), which starts it a few pixels low.
    await waitFor("document.getElementById('view-content').getAnimations().length === 0");
    const forgeComposer = await js(`(() => { const c = document.querySelector('#mf-new .forge-composer'), r = c.getBoundingClientRect(), page = c.closest('.mf-project'); return { bottom: Math.round(r.bottom), height: Math.round(r.height), limit: innerHeight - ${bottom}, innerHeight, pageBottom: Math.round(page.getBoundingClientRect().bottom), scrolls: page.scrollHeight > page.clientHeight }; })()`);
    assert.ok(forgeComposer.bottom <= forgeComposer.limit + 1, name + ' Forge New composer clears home indicator inset: ' + JSON.stringify(forgeComposer));
    assert.deepEqual(await overflow(), [], name + ' Forge New fits');
    await capture(name + '-forge-new-safe-area');
    await navigate('forgeShell', { projectId: 'fp1', sessionId: 'fs1' });
    await waitFor("(() => {const h=document.querySelector('.mf-session-header'); return h && !h.closest('[hidden],[inert]') && h.getBoundingClientRect().height>0 && h.querySelector('.mf-session-heading strong')?.textContent;})()");
    await delay(350);
    for (const selector of ['.mf-session-header .mf-session-heading', '.mf-session-header [aria-label="Back"]', '.mf-session-header .mf-changes', '.mf-session-header [aria-label="Session actions"]']) {
      await forgeControl(selector, top, side, name + ' Forge session controls clear status area');
    }
    assert.deepEqual(await overflow(), [], name + ' Forge fits');
    await capture(name + '-forge-safe-area');
    await js("import('/static/js/app.js').then(m=>m.switchMode('kairos'))");
  }
  await js("['top','bottom','left','right'].forEach(s=>document.documentElement.style.removeProperty('--native-safe-'+s))");
  // Hiding the scrollbar must not disable scrolling or hold a page below the scrim.
  await navigate('home'); await delay(300);
  assert.equal(await js("!document.querySelector('.ms-your-day')"), true, 'Dashboard has no Your day toggle');
  for (const [key, value] of [['botsLive', priorBots.live], ['botsAttention', priorBots.attention]]) { if (value === undefined) delete demoState[key]; else demoState[key] = value; }
  assert.equal(await js(`(() => {const v=document.getElementById('view-content');
    const spacer=document.createElement('div');spacer.style.cssText='height:1600px;flex:none';v.append(spacer);
    v.scrollTop=0;const heading=v.querySelector('.nc-eyebrow'), before=heading.getBoundingClientRect().top;
    v.scrollTop=180;const after=heading.getBoundingClientRect().top;
    const ok=v.scrollTop>0 && after<before;spacer.remove();v.scrollTop=0;return ok;})()`), true, 'Page still scrolls beneath the fixed scrim');
};
