// Bots mode shell, Bots home and the bot panel's host, in the renderer (Agents 3.0
// Phase 0, unit U3). Run by ui-smoke behind --bots-shell-only (U1's generic loader):
//   node scripts/run-electron-test.cjs ui-smoke --bots-shell-only
//
// The Bots fixture backend answers /api/agents* while demoState.botsLive is set.
// U4's modules (botsCreate, botsGallery, botsArchived, botsPanel) are stubbed here
// through botsPanelHost.js, so this check does not depend on them and never asks
// the server for a file that may not exist.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const shell = require('./shell-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, liveChunk, liveFinish, liveRuns, base, overflow }) => {
  const call = (path, method, body) => js(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const fill = (selector, value) => js(`(() => { const n=document.querySelector(${JSON.stringify(selector)}); n.value=${JSON.stringify(value)}; n.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  const mode = () => js('document.documentElement.dataset.appMode');
  const view = () => js('document.getElementById("view-content").dataset.view');
  const tell = () => js('window.__botsCalls.splice(0)');
  const changed = () => js("document.dispatchEvent(new Event('jarvis:agents-changed'))");
  const pressKey = (key, extra = {}) => js(`document.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, bubbles: true, cancelable: true, ...extra })}))`);
  const reset = size => { win.setContentSize(size[0], size[1]); return delay(450); };
  const stubs = () => js(`import('/static/js/botsPanelHost.js').then(host => {
    window.__botsCalls = []; window.__botsHost = host;
    const log = (...a) => window.__botsCalls.push(a);
    host.stubBotsModule('create', { openNewBot: (o) => log('new', JSON.stringify(o || {})) });
    host.stubBotsModule('archived', { openArchivedBots: () => log('archived') });
    host.stubBotsModule('gallery', { default: () => log('gallery') });
    host.stubBotsModule('panel', { mountBotPanel: (el, o) => {
      el.innerHTML = '<div class="stub-panel"></div>';
      const node = el.firstChild; node.dataset.agent = o.agentId; node.dataset.section = o.section || ''; node.dataset.mode = o.mode; node.dataset.page = o.page || '';
      node.textContent = 'Stub panel for ' + o.agentId;
      log('panel', o.agentId, o.section || '', o.mode);
      return () => log('panel-dispose', o.agentId);
    } });
    return true; })`);
  const open = (id, options = {}) => navigate('botsShell', { agentId: id, ...options });
  // 2026-11-17: the header pill is gone; the panel opens from the page's More menu (All settings) or an Access row.
  const moreMenu = async label => {
    await js("document.querySelector('.bots-hero-more').click()");
    await waitFor("!!document.querySelector('.bots-menu .bots-menu-row')");
    await js(`[...document.querySelectorAll('.bots-menu .bots-menu-row')].find(n => n.textContent.includes(${JSON.stringify(label)})).click()`);
  };
  const errorToasts = "[...document.querySelectorAll('#toast-host .toast.error')].map(n => n.textContent)";
  const restore = await isolateBotsCheck({ js, demoState }, { oldPages: true,
    sessionFields: { ...(demoState.sessionFields || {}), as1: { agent_id: 'a1' } },
    sidebarBotSessions: undefined, sidebarBotMessages: undefined, liveHoldIds: undefined,
  });
  // botsRail.js orders finite numeric `order` values first, then names
  // (case-insensitive) and IDs. The API's creation-time order is different.
  const visibleRoster = () => js(`fetch('/api/agents').then(r => r.json()).then(agents => agents.filter(a => a && !a.hidden).sort((a, b) => {
    const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : null;
    const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : null;
    if (ao !== bo) { if (ao === null) return 1; if (bo === null) return -1; return ao - bo; }
    return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })
      || String(a.id || '').localeCompare(String(b.id || ''));
  }).map(a => ({ id: a.id, name: a.name || 'Bot' })))`);
  const railRows = "[...document.querySelectorAll('.bots-rail-row')].map(n => ({ id: n.dataset.agentId, name: n.querySelector('.bots-rail-name').textContent }))";
  const cardIds = "[...document.querySelectorAll('.bots-grid .bots-bot-card')].map(n => n.dataset.agentId || 'new')";
  const expectRoster = async expected => {
    await waitFor(`JSON.stringify(${railRows}) === ${JSON.stringify(JSON.stringify(expected))}`);
    assert.deepEqual(await js(railRows), expected, 'the rail lists every visible bot in rail order, by name');
  };

  try {
    demoState.botsLive = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    // Own the status examples without resetting extra bots from earlier checks.
    assert.equal((await call('/api/agents/a1', 'PATCH', { name: 'Scout', role: 'Watches job postings and applications', hidden: false, enabled: true })).status, 200);
    assert.equal((await call('/api/agents/a2', 'PATCH', { name: 'Archivist', hidden: false, enabled: true })).status, 200);
    Object.assign(demoState.botsCore.agents.find(a => a.id === 'a1'), { status: 'needs_you', needs_you: 2, status_detail: '' });
    Object.assign(demoState.botsCore.agents.find(a => a.id === 'a2'), { status: 'working', needs_you: 0, status_detail: 'Sort inbox notes' });
    const roster = await visibleRoster();
    const archivedCount = (await call('/api/agents', 'GET')).body.filter(a => a.hidden).length;
    await js("localStorage.removeItem('kairos:app-mode'); localStorage.removeItem('kairos:bots-interface'); localStorage.removeItem('kairos:bots-last-bot'); true");
    await stubs();

    // -- The switch (2026-11-17: the logo is the app switcher; Bots is a mode entered from its pinned tile) -----
    assert.deepEqual((await js(shell.menuApps)).map(r => r.mode), ['kairos', 'forge'], 'the logo menu lists Kairos and Forge; Bots is a tile, not in the menu');
    assert.equal(await js("!!document.querySelector('#rd-primary .rd-bots-row')"), true, 'Bots has its own row under Home');
    assert.equal(await js("!document.querySelector('#app-switcher small, .rd-mrow small + small, #rd-primary .rd-bots-row small')"), true, 'Bots carries no Preview badge (David, 2026-11-03)');
    assert.equal(await mode(), 'kairos');
    await js(shell.enterBots);
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-home .bots-grid')");
    assert.equal(await view(), 'botsHome', 'Bots opens on its roster');
    assert.equal(await js("document.getElementById('titlebar-tab')"), null, 'no title bar names the page any more (2026-11-24)');
    assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'KAIROS', 'in Bots the logo still shows KAIROS');
    assert.deepEqual((await js(shell.menuApps)).filter(r => r.checked).map(r => r.mode), ['kairos'], 'and KAIROS is the checked row');
    assert.equal(await js("localStorage.getItem('kairos:app-mode')"), 'bots', 'the mode is remembered');
    // 2026-11-20: a desktop's Bots keeps the Kairos sidebar, its Bots row lit, and shows its rail in the Bots popup.
    assert.equal(await js("!!document.querySelector('#rd-primary .nav-item.rd-bots-row[data-tab=botsHome].active') && !document.querySelector('#sidebar .bots-rail')"), true, 'Bots keeps the Kairos sidebar with its Bots row lit');
    assert.equal(await js("getComputedStyle(document.documentElement).getPropertyValue('--bots-ink').trim() !== '' && getComputedStyle(document.documentElement).fontFamily.includes('Geist')"), true, 'the Bots tokens and font are on');
    // The Bots look does not leak into Kairos or Forge.
    assert.equal(await js("(() => { const t = document.documentElement.dataset.appMode; document.documentElement.dataset.appMode = 'kairos'; const v = getComputedStyle(document.documentElement).getPropertyValue('--bots-ink').trim(); document.documentElement.dataset.appMode = t; return v; })()"), '');

    // -- The rail ------------------------------------------------------------------------
    await expectRoster(roster);
    assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=a1] .bots-rail-count').textContent"), '2', 'the Needs-you count shows on the row');
    assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=a1]').dataset.state"), 'needs_you');
    assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=a2]').dataset.state"), 'working');
    assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=a1]').getAttribute('aria-label')"), 'Scout, Needs you: 2 items');
    assert.equal(await js("document.querySelectorAll('.bots-rail-row img').length"), roster.length, 'every row uses the static face');
    assert.equal(await js("document.querySelectorAll('.bots-rail-row kairos-mascot').length"), 0, 'no live mascot per row');
    assert.equal(await js("document.querySelector('.bots-rail-archived').hidden"), !archivedCount, 'Archived is shown exactly when bots are archived');
    assert.equal(await js("[...document.querySelectorAll('.bots-rail .bots-segmented button')].map(n => n.textContent).join()"), 'Simple,Advanced');
    assert.equal(await js("document.querySelector('.bots-rail .bots-segmented button[aria-checked=true]').textContent"), 'Simple', 'Simple is the default');
    assert.equal(await js("!!document.getElementById('rd-search-row') && !!document.getElementById('rd-search')"), true, 'the Search row sits above the footer, as in Forge');
    assert.equal(await js("!!document.querySelector('#sidebar-footer .sidebar-user-card') && !!document.querySelector('#sidebar-footer .sidebar-settings-btn')"), true, 'the footer is unchanged');
    // An archived bot leaves the rail and the home grid, and the Archived row counts it.
    assert.equal((await call('/api/agents/a2', 'PATCH', { hidden: true })).status, 200);
    await changed();
    const archivedRoster = await visibleRoster();
    assert.deepEqual(archivedRoster, roster.filter(a => a.id !== 'a2'));
    await expectRoster(archivedRoster);
    assert.equal(await js("document.querySelector('.bots-rail-archived-label').textContent"), `Archived (${archivedCount + 1})`);
    await waitFor(`JSON.stringify(${cardIds}) === ${JSON.stringify(JSON.stringify([...archivedRoster.map(a => a.id), 'new']))}`);
    assert.equal(await js("document.querySelector('.bots-home-actions .bots-btn[hidden]')"), null, 'Home shows its Archived button');
    await js("document.querySelector('.bots-rail-archived').click()");
    await waitFor("window.__botsCalls.length > 0");
    assert.deepEqual(await tell(), [['archived']], 'the Archived row goes to botsArchived.js');
    assert.equal((await call('/api/agents/a2', 'PATCH', { hidden: false })).status, 200);
    await changed();
    await expectRoster(roster);
    assert.equal(await js("document.querySelector('.bots-rail-archived').hidden"), !archivedCount);

    // -- Bots home -----------------------------------------------------------------------
    assert.equal(await js("document.querySelector('.bots-home-title').textContent"), 'Bots');
    const expectedCards = [...roster.map(a => a.id), 'new'];
    await waitFor(`JSON.stringify(${cardIds}) === ${JSON.stringify(JSON.stringify(expectedCards))}`);
    assert.deepEqual(await js(cardIds), expectedCards, 'every visible bot in rail order, then New bot last');
    assert.equal(await js("document.querySelector('.bots-bot-card[data-agent-id=a1] .bots-bot-card-name').textContent"), 'Scout');
    assert.equal(await js("document.querySelector('.bots-bot-card[data-agent-id=a1] .bots-bot-card-job').textContent"), 'Watches job postings and applications');
    assert.equal(await js("document.querySelector('.bots-bot-card[data-agent-id=a1] .bots-bot-card-status').textContent"), 'Needs you: 2 items');
    assert.equal(await js("document.querySelector('.bots-bot-card[data-agent-id=a2] .bots-bot-card-status').textContent"), 'Working on Sort inbox notes');
    assert.equal(await js("document.querySelectorAll('.bots-bot-card img').length"), roster.length, 'every bot card uses the static face');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-home-actions .bots-btn')].filter(n => !n.hidden).map(n => n.textContent)"), ['Ready-made bots', ...(archivedCount ? [`Archived (${archivedCount})`] : [])], 'Home actions include Archived exactly when bots are archived; making a bot is the dashed card');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-home-filter button')].map(n => n.textContent)"), ['All', 'Needs you', 'Working', 'Off'], 'a glass filter switch: All, Needs you, Working, Off');
    assert.equal(await js("document.querySelector('.bots-home-filter').getAttribute('role')"), 'radiogroup');
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-bot-card-name')).fontStyle"), 'italic', 'the name is in the display serif');
    assert.equal(await js("Math.round(document.querySelector('.bots-bot-card[data-agent-id=a1] .agent-avatar').getBoundingClientRect().width)"), 64, 'the face is 64 px');
    assert.equal(await js("document.querySelector('.bots-bot-card[data-agent-id=a1] .bots-face-dot').dataset.state"), 'needs_you', 'the face carries its status dot');
    assert.equal(await js("document.querySelector('.bots-bot-card[data-agent-id=a1] .bots-bot-card-status .rd-pulse-dot').classList.contains('is-needs')"), true, 'Needs you pulses');
    assert.equal(await js("document.querySelector('.bots-new-card .bots-new-title').textContent"), 'Make a bot');
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-new-card')).borderStyle"), 'dashed');
    // The filter keeps the bots whose status matches and the dashed card, and brings the grid back in with the stagger.
    await js("[...document.querySelectorAll('.bots-home-filter button')].find(n => n.textContent === 'Needs you').click()");
    await waitFor("[...document.querySelectorAll('.bots-grid .bots-bot-card')].every(n => n.dataset.state === 'needs_you' || n.classList.contains('bots-new-card'))");
    assert.equal(await js("[...document.querySelectorAll('.bots-grid .bots-bot-card[data-agent-id]')].some(n => n.dataset.agentId === 'a1')"), true, 'Scout needs you, so it stays');
    assert.equal(await js("[...document.querySelectorAll('.bots-grid .bots-bot-card[data-agent-id]')].some(n => n.dataset.agentId === 'a2')"), false, 'Archivist is working, so it goes');
    assert.equal(await js("document.querySelector('.bots-grid .bots-bot-card').classList.contains('rd-arrive')"), true, 'the filtered grid arrives again');
    await js("[...document.querySelectorAll('.bots-home-filter button')].find(n => n.textContent === 'All').click()");
    await waitFor(`JSON.stringify(${cardIds}) === ${JSON.stringify(JSON.stringify(expectedCards))}`);
    await capture('desktop-bots-home');
    await js("[...document.querySelectorAll('.bots-home-actions .bots-btn')].find(n => n.textContent === 'Ready-made bots').click()");
    await js("document.querySelector('.bots-new-card').click()");
    await js("document.querySelector('.bots-rail-new').click()");
    await waitFor("window.__botsCalls.length === 3");
    assert.deepEqual(await tell(), [['new', '{"gallery":true}'], ['new', '{}'], ['new', '{}']], 'Make a bot and Ready-made bots go to botsCreate.js');
    // Mod+N is Bots mode only.
    await pressKey('n', { ctrlKey: true });
    await waitFor("window.__botsCalls.length === 1");
    assert.deepEqual(await tell(), [['new', '{}']], 'Ctrl+N starts a new bot in Bots mode');

    // -- The rail opens a bot -------------------------------------------------------------
    // Opening a bot closes the Bots popup after its fade unless Keep open is on (botsPopout.js onNavigate), and the rail goes
    // with it; keep it open for this step so the active-row check does not race the fade (it lost on a slow run).
    const keepOpen = on => js(`(() => { const b = document.querySelector('#rd-bots-popout .rd-history-keep'); if (b && b.getAttribute('aria-pressed') !== ${JSON.stringify(String(on))}) b.click(); })()`);
    await keepOpen(true);
    await js("document.querySelector('.bots-rail-row[data-agent-id=a1]').click()");
    // 2026-12-16: a desktop bot chat has the Chats prompt bar (#chat-input); the phone page below keeps the bot composer.
    await waitFor("document.documentElement.dataset.view === 'botsShell' && !!document.querySelector('.bots-shell[data-agent-id=a1] #chat-input')");
    assert.equal(await mode(), 'bots');
    assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=a1]').classList.contains('active') && document.querySelector('.bots-rail-row[data-agent-id=a1]').getAttribute('aria-current') === 'page'"), true, 'the open bot is marked in the rail');
    assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=a2]').classList.contains('active')"), false, 'and only that one');
    // Back as a person leaves it: Keep open off and the popup closed, as opening a bot would have done.
    await keepOpen(false);
    await js("import('/static/js/botsPopout.js').then(m => m.closeBotsPopout(false))");
    await waitFor("!document.querySelector('#rd-bots-popout')");
    assert.equal(await js("document.documentElement.dataset.botsAgent"), 'a1');
    assert.equal(await js("document.querySelector('.bots-head-name').textContent"), 'Scout');
    assert.equal(await js("document.querySelectorAll('.bots-hero kairos-mascot').length"), 1, 'the hero has one live Kip');
    assert.equal(await js("document.querySelector('.bots-hero .bots-kip').offsetWidth"), 104, 'the hero face is 104 px');
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-hero-name')).fontStyle + ' ' + Math.round(parseFloat(getComputedStyle(document.querySelector('.bots-hero-name')).fontSize))"), 'italic 44', 'the name is the display serif at 44 px');
    assert.equal(await js("document.querySelector('.bots-hero-meta').textContent.startsWith('Watches job postings and applications')"), true, 'the meta line starts with the job');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-topbar button')].map(n => n.getAttribute('aria-label'))"), ['All bots', 'Call Scout', 'More'], 'a back button, and round glass Call and More');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-sections-switch [role=tab]')].map(n => n.querySelector('.bots-glass-label').textContent)"), ['Chat', 'Inbox', 'Routines', 'Access'], 'one glass switch with four sections');
    assert.equal(await js("document.querySelector('.bots-sections-switch [data-value=inbox] .bots-glass-count').textContent"), '2', 'the Inbox segment counts what needs you');
    assert.equal(await js("document.querySelector('.bots-sections-switch [aria-selected=true]').dataset.value"), 'chat');
    assert.equal(await js("!!document.querySelector('.bots-shell .bots-log') && !!document.querySelector('.bots-shell #chat-input')"), true, 'the chat is the real conversation');
    assert.equal(await js("document.querySelectorAll('.bots-convos .bots-convo-list').length"), 1, 'its conversation list is a column beside the chat');
    assert.equal(await js("document.querySelector('.bots-convos').hidden"), false, 'the thread column is open by default on a wide window');
    assert.equal(await js("document.querySelector('.bots-convo-new').textContent.trim()"), 'New chat', 'the gold New chat button sits on top of the thread column');
    await capture('desktop-bots-shell');

    // The thread column collapses (the snappy spring) and opens again; Escape from inside it collapses it and returns focus to its button.
    assert.equal(await js("document.querySelectorAll('.bots-convos .bots-convo-item').length > 0 || !!document.querySelector('.bots-convos .bots-convo-new')"), true, 'it holds the conversation list');
    await capture('desktop-bots-conversations');
    await js("document.querySelector('.bots-head-convos').click()");
    assert.equal(await js("document.querySelector('.bots-head-convos').getAttribute('aria-expanded')"), 'false');
    await waitFor("document.querySelector('.bots-convos').hidden", 3000);
    await js("document.querySelector('.bots-head-convos').click()");
    assert.equal(await js("!document.querySelector('.bots-convos').hidden && document.querySelector('.bots-head-convos').getAttribute('aria-expanded')"), 'true');
    assert.equal(await js("document.querySelector('.bots-convos').contains(document.activeElement)"), true, 'opening it moves focus into the column');
    await pressKey('Escape');
    await waitFor("document.querySelector('.bots-convos').hidden", 3000);
    assert.equal(await js("document.activeElement === document.querySelector('.bots-head-convos')"), true, 'focus returns to the opener');
    await js("document.querySelector('.bots-head-convos').click()");
    await waitFor("!document.querySelector('.bots-convos').hidden");

    // Away from the main conversation the header says which one is open; on the main one it says nothing.
    // Render-speed checks: a bot read that brings nothing new repaints nothing, and choosing a conversation draws the list once.
    await changed(); await delay(600);   // the first read after opening paints; the ones after it bring nothing new
    await js("window.__bm = 0; window.__bmWatch = new MutationObserver(r => { window.__bm += r.length; }); window.__bmWatch.observe(document.querySelector('.bots-shell'), { childList: true, subtree: true, attributes: true, characterData: true });");
    await changed(); await delay(600); await changed(); await delay(600);
    const idleRepaints = await js("window.__bmWatch.disconnect(), window.__bm");
    assert.equal(idleRepaints, 0, `two bot reads with nothing new repaint nothing, got ${idleRepaints} page changes`);
    await js("window.__cm = 0; window.__cmWatch = new MutationObserver(r => { for (const x of r) if (x.target.classList?.contains('bots-convo-list')) window.__cm++; }); window.__cmWatch.observe(document.body, { childList: true, subtree: true });");
    await open('a1', { sessionId: 'bots-t2' });
    await waitFor("document.querySelector('.bots-convos .bots-convo-item.active')?.dataset.session === 'bots-t2' && !document.querySelector('.bots-head-thread').hidden");
    await delay(500);
    const listDraws = await js("window.__cmWatch.disconnect(), window.__cm");
    assert.equal(listDraws, 1, `choosing a conversation draws the list once, got ${listDraws}`);
    assert.equal(await js("document.querySelector('.bots-head-thread').textContent"), '> Weekly postings');
    assert.match(await js("document.querySelector('.bots-hero-name').getAttribute('aria-label')"), /^Scout, Weekly postings$/);
    await capture('desktop-bots-away-from-main');
    await open('a1', { sessionId: 'bots-t1' });
    await waitFor("document.querySelector('.bots-convos .bots-convo-item.active')?.dataset.session === 'bots-t1'");
    assert.equal(await js("document.querySelector('.bots-head-thread').hidden"), true, 'the main conversation shows no thread title');

    // Streaming, Stop and returning to a running reply belong to bots-stream-checks.cjs (the conversation is unit U3's).
    await open('a1');
    await waitFor("!!document.querySelector('.bots-shell[data-agent-id=a1] #chat-input')");

    // -- The panel host (botsPanel.js stubbed) -----------------------------------------------
    await moreMenu('All settings');
    await waitFor("!!document.querySelector('#bots-panel .stub-panel')");
    assert.deepEqual(await tell(), [['panel', 'a1', '', 'simple']], 'the More menu opens the panel in Simple');
    assert.equal(await js("document.querySelector('#bots-panel').getAttribute('role')"), 'dialog');
    assert.equal(await js("document.querySelector('#bots-panel').tagName"), 'ASIDE');
    assert.equal(await js("Math.round(document.querySelector('#bots-panel').getBoundingClientRect().width)"), 320, 'Simple is 320 px');
    assert.equal(await js("document.querySelector('.bots-shell').classList.contains('has-panel')"), true);
    assert.equal(await js("document.querySelector('#bots-panel').contains(document.activeElement)"), true, 'focus moves into the panel');
    await capture('desktop-bots-panel-simple');
    await pressKey('Escape');
    await waitFor("!document.querySelector('#bots-panel')");
    assert.equal(await js("document.activeElement === document.querySelector('.bots-hero-more')"), true, 'Escape closes the panel and focus returns to the button that opened it');
    assert.deepEqual(await tell(), [['panel-dispose', 'a1']], 'closing disposes what the panel mounted');
    assert.equal(await js("document.querySelector('.bots-shell').classList.contains('has-panel')"), false);
    // Advanced is wider and redraws the sections.
    await js("document.querySelector('.bots-rail .bots-segmented button[data-value=advanced]').click()");
    assert.equal(await js("document.documentElement.dataset.botsInterface"), 'advanced');
    await moreMenu('All settings');
    await waitFor("!!document.querySelector('#bots-panel .stub-panel')");
    assert.equal(await js("Math.round(document.querySelector('#bots-panel').getBoundingClientRect().width)"), 420, 'Advanced is min(420px, 42vw)');
    assert.deepEqual(await tell(), [['panel', 'a1', '', 'advanced']]);
    await js("document.querySelector('.bots-rail .bots-segmented button[data-value=simple]').click()");
    await waitFor("document.querySelector('#bots-panel .stub-panel')?.dataset.mode === 'simple'");
    assert.deepEqual(await tell(), [['panel-dispose', 'a1'], ['panel', 'a1', '', 'simple']], 'switching Simple and Advanced redraws the panel');
    await js("document.querySelector('#bots-panel .bots-panel-close').click()");
    await waitFor("!document.querySelector('#bots-panel')");
    await tell();
    // The deep link: a section, from here or from another page.
    await js("window.__botsHost.openBotSettings('a1', { section: 'memory', page: 'notes' })");
    await waitFor("document.querySelector('#bots-panel .stub-panel')?.dataset.section === 'memory'");
    assert.equal(await js("document.querySelector('#bots-panel .stub-panel').dataset.page"), 'notes');
    await js("window.__botsHost.openBotSettings('a1', { section: 'model' })");
    await waitFor("document.querySelector('#bots-panel .stub-panel')?.dataset.section === 'model'");
    assert.equal(await js("document.querySelectorAll('#bots-panel').length"), 1, 'a second deep link moves the one panel');
    await tell();
    await navigate('botsHome');
    await waitFor("!document.querySelector('#bots-panel') && !!document.querySelector('.bots-grid')");
    assert.equal(await js("document.querySelector('.bots-shell')"), null);
    await tell();
    await js("window.__botsHost.openBotSettings('a2', { section: 'identity' })");
    await waitFor("document.documentElement.dataset.view === 'botsShell' && document.querySelector('#bots-panel .stub-panel')?.dataset.agent === 'a2'");
    assert.equal(await js("document.querySelector('#bots-panel .stub-panel').dataset.section"), 'identity', 'a deep link from another page opens that bot, panel open');
    assert.equal(await js("document.querySelector('.bots-head-name').textContent"), 'Archivist');
    // The panel closes when the page is left.
    await tell();
    await navigate('botsHome');
    await waitFor("!document.querySelector('#bots-panel')");
    assert.equal((await tell()).some(c => c[0] === 'panel-dispose'), true, 'leaving the page disposes the panel');

    // -- A module that cannot load shows a message, not a broken page ----------------------------
    await js(`window.__botsHost.stubBotsModule('panel', () => Promise.reject(new Error('stubbed failure')))`);
    await open('a1', { panel: true });
    await waitFor("!!document.querySelector('#bots-panel .bots-panel-fallback')");
    assert.match(await js("document.querySelector('#bots-panel .bots-panel-fallback').textContent"), /could not load/);
    assert.equal(await js("document.querySelector('#bots-panel .bots-panel-fallback').getAttribute('role')"), 'alert');
    assert.equal(await js("!!document.querySelector('.bots-shell #chat-input')"), true, 'the chat still works');
    await js(`window.__botsHost.stubBotsModule('panel', { mountBotPanel: (el) => { el.textContent = 'Back again'; } })`);
    await js("document.querySelector('#bots-panel .bots-panel-fallback button').click()");
    await waitFor("document.querySelector('#bots-panel .bots-panel-body')?.textContent === 'Back again'");
    await js("window.__botsHost.closeBotSettings()");
    await js(`window.__botsHost.stubBotsModule('create', () => Promise.reject(new Error('stubbed failure')))`);
    await navigate('botsHome');
    await waitFor("!!document.querySelector('.bots-home-actions')");
    await js("document.querySelector('.bots-new-card').click()");
    await waitFor(`${errorToasts}.some(t => /new-bot dialog could not load/.test(t))`);
    await js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove())");
    await stubs();

    // -- The retired Agents tab: its links land in Bots --------------------------------------------------
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'agents', agentId: 'a1' } }))");
    await waitFor("document.documentElement.dataset.view === 'botsShell' && !!document.querySelector('.bots-shell[data-agent-id=a1]')");
    assert.equal(await mode(), 'bots', 'a notification-style link opens the bot in Bots');
    assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'KAIROS', 'the logo shows KAIROS in Bots');
    assert.equal(await js("document.querySelector('#nav .nav-item[data-tab=agents], #rd-all-tabs .nav-item[data-tab=agents]') === null"), true, 'there is no Agents tab in any nav');

    // -- Mode survives a reload -----------------------------------------------------------------------
    await js(shell.switchMode('bots'));
    await waitFor("document.documentElement.dataset.view === 'botsHome'");
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.bots-home .bots-grid')");
    assert.equal(await mode(), 'bots', 'Bots survives a reload');
    assert.equal(await js("localStorage.getItem('kairos:app-mode')"), 'bots');
    assert.equal(await view(), 'botsHome');
    await stubs();

    // The collapsed rail: the logo is its mark alone, and its menu still switches apps (it replaced the rail's mode button).
    await js("document.querySelector('#sidebar-toggle').click()");
    await delay(600);
    assert.equal(await js("getComputedStyle(document.querySelector('#app-switcher .rd-brand-txt')).display"), 'none', 'the collapsed logo shows its mark only');
    // 2026-11-20: the collapsed sidebar in Bots is Kairos's own rail, with the Bots row; the Bots rail lives in the popup.
    assert.equal(await js("!document.querySelector('#sidebar .bots-rail') && !!document.querySelector('#rd-primary .rd-bots-row')"), true, 'the collapsed sidebar keeps the Bots row');
    await capture('desktop-bots-collapsed');
    await js(shell.pickApp('forge'));
    await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')");
    await js(shell.pickApp('kairos'));
    await waitFor("document.documentElement.dataset.appMode === 'kairos' && !!document.querySelector('.nc-cards')");
    await js(shell.enterBots);
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-home')");
    await js(shell.pickApp('kairos'));
    await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
    await js(shell.enterBots);
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-home')");
    await js("document.querySelector('#sidebar-toggle').click()");
    await delay(600);

    // -- A member gets Bots but not Forge (Forge needs machine access) ------------------------------------------------
    demoState.isAdmin = false;
    await js("localStorage.setItem('kairos:app-mode', 'kairos'); true");
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    assert.equal(await js("document.documentElement.dataset.appModes"), 'kairos bots', 'a member may use Kairos and Bots, no Forge');
    assert.equal(await js("document.querySelector('#app-switcher').classList.contains('is-static') && !document.querySelector('#rd-all-tabs .nav-item[data-tab=app-forge]') && !!document.querySelector('#rd-primary .rd-bots-row')"), true, 'a member sees a plain logo (one app), no Forge tile, and the Bots row');
    await navigate('forgeHome');
    assert.equal(await view(), 'home', 'a member cannot route to Forge');
    await navigate('forgeShell', { projectId: 'p1' });
    assert.equal(await view(), 'home');
    await js(shell.enterBots);
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    // 2026-11-20: a desktop's Bots keeps the Kairos sidebar, so Home is a row away and a one-app logo stays plain.
    assert.equal(await js("document.querySelector('#app-switcher').classList.contains('is-static') && !!document.querySelector('#rd-primary .nav-item[data-tab=home]')"), true, 'in Bots the member logo stays plain; Home is in the sidebar');
    await js("document.querySelector('#rd-primary .nav-item[data-tab=home]').click(); true");
    await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
    await js("localStorage.setItem('kairos:app-mode', 'forge'); true");
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    assert.equal(await mode(), 'kairos', 'a stored Forge mode does not apply without machine access');
    demoState.isAdmin = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('#app-switcher')");
    await stubs();

    // -- Phone -------------------------------------------------------------------------------------------------------
    await js("localStorage.setItem('kairos:app-mode', 'kairos'); true");
    await win.loadURL(base);
    await reset([390, 844]);
    await waitFor("!!document.querySelector('.nc-cards')");
    await stubs();
    // The sliding sidebar (2026-11-02) reaches Bots from any page: its Bots row opens the roster.
    await waitFor("!document.querySelector('.ms-menu-btn').hidden");
    await js("document.querySelector('.ms-menu-btn').click()");
    await waitFor("document.documentElement.classList.contains('ms-drawer-open')");
    assert.deepEqual(await js("[...document.querySelectorAll('.ms-drawer-row:not([hidden]):not([data-drawer=kip]) .ms-drawer-label')].map(n => n.textContent)"), ['Home', 'Chats', 'Forge', 'Bots', 'More'], 'the sidebar lists Home, Chats, Forge, Bots and More');
    await delay(400); await capture('mobile-bots-sidebar');
    await js("document.querySelector('.ms-drawer-row[data-drawer=bots]').click()");
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !document.documentElement.classList.contains('ms-drawer-open') && !!document.querySelector('.bots-home .bots-grid')");
    await waitFor("!document.querySelector('.ms-menu-btn').hidden && document.querySelector('.ms-drawer-row[aria-current=page]')?.dataset.drawer === 'bots'");
    assert.equal(await js("document.querySelector('.ms-drawer-row[data-drawer=bots] .ms-drawer-label').textContent"), 'Bots');
    assert.deepEqual(await overflow(), [], 'Bots home has no sideways scroll on a phone');
    await waitFor(`document.querySelectorAll('.bots-bot-card').length === ${roster.length + 1}`);
    assert.deepEqual(await js(cardIds), expectedCards, 'cards on a phone: every visible bot, then New bot');
    await capture('mobile-bots-home');
    // A bot's page: the header is a pill with a back button, the chat is in place, and the page is full screen (2026-11-02): no menu button.
    await js("document.querySelector('.bots-bot-card[data-agent-id=a1]').click()");
    await waitFor("!!document.querySelector('.bots-shell[data-agent-id=a1] .bots-composer-input')");
    await waitFor("document.querySelector('.ms-menu-btn').hidden");
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-head-back')).display !== 'none'"), true, 'a phone gets a back button');
    assert.deepEqual(await overflow(), [], 'a bot page has no sideways scroll on a phone: ' + await js("[...document.querySelectorAll('#view-content *')].filter(n => n.getBoundingClientRect().right > innerWidth + 1 && n.getClientRects().length).slice(0, 8).map(n => n.tagName + '.' + n.className + ' ' + Math.round(n.getBoundingClientRect().right)).join(' | ') + ' CHAIN ' + (() => { const out = []; for (let n = document.querySelector('.side-chat-composer'); n && n.id !== 'app'; n = n.parentElement) { const r = n.getBoundingClientRect(); out.push(n.className.toString().slice(0, 30) + ':' + Math.round(r.left) + '-' + Math.round(r.right) + ' m' + getComputedStyle(n).marginLeft + '/' + getComputedStyle(n).marginRight); } return out.join(' > '); })()"));
    assert.equal(await js("['.bots-head-back', '.bots-hero-call', '.bots-hero-more', '.bots-head-convos', '.bots-sections-switch [role=tab]'].every(s => document.querySelector(s).getBoundingClientRect().height >= 43.5)"), true, '44 px targets ' + await js("['.bots-head-back', '.bots-hero-call', '.bots-hero-more', '.bots-head-convos', '.bots-sections-switch [role=tab]'].map(s => s + ':' + document.querySelector(s).getBoundingClientRect().height).join(' ')"));
    await capture('mobile-bots-shell');
    // The panel covers the page.
    await moreMenu('All settings');
    await waitFor("!!document.querySelector('#bots-panel .stub-panel')");
    await waitFor("(() => { const r = document.querySelector('#bots-panel').getBoundingClientRect(); return Math.abs(r.left) < 1 && Math.abs(r.top) < 1 && Math.abs(r.width - innerWidth) < 1 && Math.abs(r.height - innerHeight) < 1; })()", 4000);
    await capture('mobile-bots-panel');
    await pressKey('Escape');
    await waitFor("!document.querySelector('#bots-panel') && document.querySelector('.ms-menu-btn').hidden");
    // The back button goes to the roster, where the menu button comes back.
    await js("document.querySelector('.bots-head-back').click()");
    await waitFor("document.documentElement.dataset.view === 'botsHome' && !document.querySelector('.ms-menu-btn').hidden");
    // More in Bots mode leads with the bots' Chats and Inbox; Home in the sidebar goes back to Kairos.
    await js("document.querySelector('.ms-drawer-row[data-drawer=more]').click()");
    await waitFor("!!document.querySelector('.ms-tab-sheet[open] .ms-tab-group[data-group=bots]')");
    await delay(350);
    assert.deepEqual(await js("[...document.querySelectorAll('.ms-more-sheet .ms-tab-group[data-group=bots] .ms-tab-tile')].map(n => n.dataset.tab)"), ['botsChats', 'botsInbox'], 'Bots More leads with Chats and Inbox');
    assert.equal(await js("!document.querySelector('.ms-more-sheet .ms-mode-switch')"), true, 'the sidebar replaces the mode switch');
    await capture('mobile-bots-more-sheet');
    await js("document.querySelector('.ms-more-sheet').close()");
    await js("document.querySelector('.ms-drawer-row[data-drawer=home]').click()");
    await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
    await waitFor("!document.querySelector('.ms-menu-btn').hidden && document.querySelector('.ms-drawer-row[aria-current=page]')?.dataset.drawer === 'home'");
    // The old Agents link opens the Bots roster on a phone.
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'agents' } }))");
    await waitFor("document.documentElement.dataset.view === 'botsHome' && document.documentElement.dataset.appMode === 'bots'");

    assert.deepEqual(await js(errorToasts), [], 'no error toast');
  } finally {
    await reset([1440, 900]);
    await js(`(() => { try { localStorage.setItem('kairos:app-mode', 'kairos'); localStorage.removeItem('kairos:bots-interface'); localStorage.removeItem('kairos:bots-last-bot'); } catch {}
      window.__botsHost?.clearBotsStubs?.(); window.__botsHost?.closeBotSettings?.(); delete window.__botsHost; delete window.__botsCalls;
      delete document.documentElement.dataset.botsInterface; return true; })()`).catch(() => {});
    await restore();
  }
};
