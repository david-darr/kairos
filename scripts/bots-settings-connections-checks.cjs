// Settings > Connections, round 2 (2026-11-17): ONE page for what used to be "Integrations" and "Connected apps", in the renderer.
// Run: node scripts/run-electron-test.cjs ui-smoke --bots-settings-connections-only (and --bots-only). Spec: the mock's Access board rows.
// Covers: one nav entry and the two old ids still opening it; the toolbar (search pill, Add, one filter set All / Connected / Not connected /
// Tool servers); apps, bot tool servers and the chat and calendar integrations in one list with tiles and pills; the Add menu with every
// kind the old page offered, each form's required fields and the exact request it sends; the GitHub token row (masked, never shown back);
// sign in and out, sync, remove with its confirm; the catalog; the filters and the search across both halves; an app opening inline
// without an entrance replaying on redraw; a member sees no chat and calendar half and Add opens the editor at once; the apps failing to
// load does not hide the integrations; and no token or password is ever in the page.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const { seedSharedServers } = require('./settings-integrations-checks.cjs');

const SECRETS = { api: 'SECRET-API-KEY-5512', dav: 'SECRET-DAV-PASSWORD-77', ical: 'SECRET-ICAL-PASS-31', mcp: 'SECRET-MCP-TOKEN-908', gh: 'ghp_SECRETGITHUBTOKEN4455' };

module.exports = async ({ js, waitFor, delay, win, capture, writes, demoState, base }) => {
  const has = selector => js(`!!document.querySelector(${JSON.stringify(selector)})`);
  const count = selector => js(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const text = selector => js(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
  const click = selector => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error('missing ' + ${JSON.stringify(selector)}); n.click(); return true; })()`);
  const fill = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error('missing ' + ${JSON.stringify(selector)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const clickText = (scope, label) => js(`(() => { const n = [...document.querySelectorAll(${JSON.stringify(scope)})].find(b => b.textContent.trim() === ${JSON.stringify(label)}); if (!n) throw new Error('missing ' + ${JSON.stringify(label)} + ' in ' + ${JSON.stringify(scope)}); n.click(); return true; })()`);
  const lastWrite = (method, pattern) => [...writes].reverse().find(w => w.method === method && pattern.test(w.path));
  const noSecrets = async label => {
    const dom = await js('document.body.innerText + document.body.innerHTML + [...document.querySelectorAll("input,textarea")].map(n => n.type === "password" ? "" : n.value).join(" ")');
    for (const secret of Object.values(SECRETS)) assert.ok(!dom.includes(secret), `${label}: the page holds no secret value (${secret.slice(0, 10)}...)`);
  };
  const errorToasts = "[...document.querySelectorAll('#toast-host .toast.error')].map(n => n.textContent)";
  const open = section => js(`import('/static/js/views/settings.js').then(m => m.openSettingsWindow(${JSON.stringify(section)}))`);
  // Both halves are up when the GitHub row (integrations only) and an app (bots only) are on the page.
  const ready = () => waitFor("!!document.querySelector('.set-page[data-page=connections] .bots-conn[data-section=connections] [data-github]') && !!document.querySelector('.bots-conn [data-app=google]') && !!document.querySelector('[data-server=Notion]')");
  const filter = label => clickText('.bots-conn-filterrow [role=radio]', label);
  // Stand-ins for answers the fixtures do not give: {method path-substring -> JSON}; undone by unstub().
  const stub = routes => js(`(() => { const real = window.__realFetchConn || window.fetch; window.__realFetchConn = real;
    const routes = ${JSON.stringify(routes)};
    window.__stubbed = window.__stubbed || [];
    window.fetch = (u, o) => { const m = (o?.method || 'GET').toUpperCase(); const hit = routes.find(r => r.method === m && String(u).includes(r.path));
      if (hit) window.__stubbed.push({ method: m, path: String(u), body: o?.body ? JSON.parse(o.body) : null });
      return hit ? Promise.resolve(new Response(JSON.stringify(hit.body), { status: hit.status || 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o); }; return true; })()`);
  const unstub = () => js('(() => { if (window.__realFetchConn) { window.fetch = window.__realFetchConn; delete window.__realFetchConn; } return true; })()');

  const restore = await isolateBotsCheck({ js, demoState }, { botsConnections: undefined });
  try {
    demoState.botsLive = true;
    demoState.isAdmin = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js(`window.__connOpened = []; window.__connWindowOpen = []; window.__connErrors = [];
      window.open = url => { window.__connWindowOpen.push(String(url)); return null; };
      // The desktop app's system-browser opener: sign-in links must go through it (window.open stays inside the app, which refuses the redirect back).
      window.__connHadJarvis = !!window.jarvis; window.jarvis = window.jarvis || {}; window.__connBrowser = window.jarvis.browser;
      window.jarvis.browser = { ...(window.jarvis.browser || {}), openExternal: async url => { window.__connOpened.push(String(url)); return { ok: true }; } };
      window.addEventListener('error', e => window.__connErrors.push(String(e.message)));
      window.addEventListener('unhandledrejection', e => window.__connErrors.push(String(e.reason?.stack || e.reason))); true`);

    // The same tool-server records from BOTH endpoints (the real backend has one store): Notion, Sentry and Local files in /api/bots/mcp
    // and in /api/integrations, plus two integration-only kinds so those rows are covered too.
    await seedSharedServers({ js, demoState });
    const mcpItems = await js("fetch('/api/integrations').then(r => r.json())");
    demoState.a13Integrations = [...mcpItems,
      { id: 'i-cal', kind: 'caldav_calendar', name: 'Home calendar', auth: 'none', last_synced_count: 3, has_api_key: false },
      { id: 'i-api', kind: 'api_service', name: 'Weather', auth: 'none', base_url: 'https://api.weather.test', has_api_key: true }];
    await js('window.__realFetch404 = 0; true');

    // -- One page, two old ids --------------------------------------------------------------------------------------------
    await open('integrations');
    await ready();
    assert.equal(await js("document.querySelector('.settings-nav-item.active')?.dataset.section"), 'connections', 'the old Integrations id lands on Connections');
    const nav = await js("[...document.querySelectorAll('.settings-nav-item')].map(n => n.dataset.section)");
    assert.ok(nav.includes('connections') && !nav.includes('integrations') && !nav.includes('bot-apps'), 'one Connections entry, no second page for the same job');
    assert.equal(await text('.set-title'), 'Connectors');  // the Connectors page (feat/connectors-page, 2026-12-02)
    await open('bot-apps');
    await ready();
    assert.equal(await js("document.querySelector('.settings-nav-item.active')?.dataset.section"), 'connections', 'the old Connected apps id lands on Connections');
    await capture?.('desktop-settings-connections');

    // -- The toolbar and the one filter set ---------------------------------------------------------------------------------
    assert.ok(await has('.bots-conn-searchbox .bots-conn-search') && await has('.bots-conn-add'), 'a search pill and Add');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-conn-filterrow [role=radio]')].map(n => n.textContent)"), ['All', 'Connected', 'Not connected', 'Connectors']);
    assert.equal(await js("document.querySelectorAll('.set-page .bots-segmented, .set-page .segmented-tabs, .set-page .connectors-search').length"), await js("document.querySelectorAll('.set-page .bots-conn-editor .bots-segmented').length"), 'no second filter or search from the old pages');

    // -- Both halves in one list, in the row style; each tool server is ONE row ---------------------------------------------
    for (const sel of ['[data-app=google]', '[data-server=Notion]', '[data-server=Sentry]', '[data-server="Local files"]', '[data-integration="Home calendar"]', '[data-integration=Weather]', '[data-github]']) {
      assert.ok(await has(sel), `${sel} is on the page`);
    }
    for (const name of ['Notion', 'Sentry', 'Local files']) {
      assert.equal(await count(`.bots-conn-item[data-server="${name}"]`), 1, `${name} is one row`);
      assert.equal(await count(`[data-integration="${name}"]`), 0, `${name} has no second copy under Your integrations`);
    }
    assert.equal(await count('.integration-row[data-kind=mcp_server]'), 0, 'no tool server under Your integrations');
    assert.equal(await js("[...document.querySelectorAll('.bots-card-label')].filter(n => /^Connectors \\(/.test(n.textContent)).length"), 1, 'one connectors card, with the shared limit shown once');
    assert.match(await js("[...document.querySelectorAll('.bots-card-label')].find(n => /^Connectors \\(/.test(n.textContent)).textContent"), /Connectors \(3 of 20\)/);
    assert.ok(await has('[data-integration="Home calendar"] .bots-conn-mark svg'), 'an integration row has its icon tile');
    assert.equal(await js("getComputedStyle(document.querySelector('[data-integration=\"Home calendar\"] .bots-conn-mark')).borderRadius"), '12px', 'tile corners');
    assert.equal(await js("document.querySelector('[data-integration=\"Home calendar\"] .bots-conn-chip').textContent"), 'Connected', 'a status pill');
    assert.equal(await js("getComputedStyle(document.querySelector('[data-integration=\"Home calendar\"] .bots-conn-chip')).height"), '24px', 'the pill is the mock\'s 24px');
    assert.match(await text('[data-server=Notion]'), /Signed in/);
    assert.ok(await has('[data-server=Notion] [data-act=sign-out]'), 'a signed-in server offers Sign out');
    assert.match(await text('[data-server=Sentry]'), /Signed out/);
    assert.ok(await has('[data-server=Sentry] [data-act=sign-in]') && !await has('[data-server=Sentry] [data-act=sign-out]'), 'a signed-out server offers Sign in only');

    // -- The Add menu: every kind the old page offered --------------------------------------------------------------------
    await click('.bots-conn-add');
    await waitFor("!document.querySelector('.bots-conn-menu').classList.contains('hidden')");
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-conn-menu .overflow-menu-item')].map(n => n.textContent.trim())"),
      ['Custom connector (address and sign-in)', 'Tool server (paste a link or command)', 'Advanced tool server (token, http address)', 'API service', 'CalDAV calendar', 'iCal feed', 'Contacts (CardDAV)', 'Email (IMAP/SMTP)']);
    // The headings are presentation, not menu items, and are styled at this width (and at a phone's, checked below).
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-conn-menu .overflow-menu-heading')].map(n => n.getAttribute('role'))"), ['presentation', 'presentation']);
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-conn-menu .overflow-menu-heading')).textTransform"), 'uppercase');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("document.querySelector('.bots-conn-menu').classList.contains('hidden')");
    assert.ok(await has('.settings-window'), 'Escape closes the menu only, not Settings');

    const openKind = async label => {
      await click('.bots-conn-add');
      await clickText('.bots-conn-menu .overflow-menu-item', label);
      await waitFor("!!document.querySelector('.integration-form')");
    };
    const submit = label => clickText('.integration-form .bots-btn', label);
    const formError = () => text('.integration-form .bots-conn-status.error');

    // API service
    await openKind('API service');
    assert.equal(await js("document.activeElement?.closest('.integration-form') ? true : false"), true, 'the first box has focus');
    assert.equal(await js("[...document.querySelectorAll('.integration-form input')].find(n => /optional/i.test(n.placeholder)).type"), 'password', 'the API key box is masked');
    await submit('Add');
    assert.match(await formError(), /Name and URL are required/);
    const before = writes.length;
    await fill('.integration-form input[placeholder=Name]', 'Weather');
    await fill('.integration-form input[placeholder="Base URL"]', 'https://api.weather.test');
    await fill('.integration-form input[type=password]', SECRETS.api);
    await noSecrets('typed into the API key box');
    await submit('Add');
    await waitFor("!document.querySelector('.integration-form')");
    assert.equal(writes.length > before, true);
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/api-service$/).body), { name: 'Weather', base_url: 'https://api.weather.test', api_key: SECRETS.api });
    await noSecrets('after adding an API service');

    // CalDAV and CardDAV
    for (const [label, route, title] of [['CalDAV calendar', 'caldav', 'Add a CalDAV calendar'], ['Contacts (CardDAV)', 'carddav', 'Add contacts (CardDAV)']]) {
      await openKind(label);
      assert.equal(await js("document.querySelector('.integration-form .bots-card-label').textContent"), title);
      await submit('Add and sync');
      assert.match(await formError(), /All fields are required/);
      await fill('.integration-form input[placeholder=Name]', 'Home');
      await fill('.integration-form input[placeholder$="collection URL"]', 'https://dav.test/home/');
      await fill('.integration-form input[placeholder=Username]', 'me');
      await fill('.integration-form input[type=password]', SECRETS.dav);
      await submit('Add and sync');
      await waitFor("!document.querySelector('.integration-form')");
      assert.deepEqual(JSON.parse(lastWrite('POST', new RegExp(`/api/integrations/${route}$`)).body), { name: 'Home', url: 'https://dav.test/home/', username: 'me', password: SECRETS.dav });
    }
    await noSecrets('after adding calendars');

    // iCal feed: optional sign-in goes as null
    await openKind('iCal feed');
    await submit('Add and sync');
    assert.match(await formError(), /Name and URL are required/);
    await fill('.integration-form input[placeholder=Name]', 'Team');
    await fill('.integration-form input[placeholder*=".ics"]', 'webcal://cal.test/team.ics');
    await submit('Add and sync');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/ical$/).body), { name: 'Team', url: 'webcal://cal.test/team.ics', username: null, password: null });
    await openKind('iCal feed');
    await fill('.integration-form input[type=password]', SECRETS.ical);
    await clickText('.integration-form .bots-btn', 'Cancel');
    await waitFor("!document.querySelector('.integration-form')");
    await noSecrets('after cancelling a form');

    // The bots' own editor is in the same menu, and one form is open at a time.
    await openKind('API service');
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'Tool server (paste a link or command)');
    await waitFor("!!document.querySelector('.bots-conn-editor-card:not(.integration-form)') && !document.querySelector('.integration-form')");
    await clickText('.bots-conn-editor-card .bots-btn', 'Cancel');
    await waitFor("!document.querySelector('.bots-conn-editor-card')");

    // The tool server editor keeps a pasted header value in its masked box across a redraw (it used to come back empty).
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'Tool server (paste a link or command)');
    await waitFor("!!document.querySelector('[data-field=paste]')");
    await fill('[data-field=paste]', `claude mcp add --transport http acme https://mcp.acme.test/mcp -H "X-Api-Key: ${SECRETS.mcp}"`);
    await click('[data-act=read]');
    await waitFor("!!document.querySelector('.bots-conn-pair[data-kind=header] input[type=password]')");
    await js("[...document.querySelectorAll('.bots-conn-chips .bots-conn-chip')][0].click()");   // a full redraw
    await waitFor("!!document.querySelector('.bots-conn-pair[data-kind=header] input[type=password]')");
    assert.equal(await js("document.querySelector('.bots-conn-pair[data-kind=header] input[type=password]').value"), SECRETS.mcp, 'the masked box still holds what was pasted');
    await js("[...document.querySelectorAll('.bots-conn-chips .bots-conn-chip')][0].click()");
    await noSecrets('with a pasted header in the editor');
    await clickText('.bots-conn-editor-card .bots-btn', 'Cancel');
    await waitFor("!document.querySelector('.bots-conn-editor-card')");

    // Email jumps to the Email tab and closes Settings, as before.
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'Email (IMAP/SMTP)');
    await waitFor("!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
    await open('connections');
    await ready();

    // -- GitHub: a token, masked, never shown back ---------------------------------------------------------------------------
    const github = '[data-github]';
    assert.equal(await js(`document.querySelector('${github} input').hidden`), true, 'the token box starts hidden');
    await clickText(`${github} .bots-btn`, 'Connect');
    assert.equal(await js(`document.querySelector('${github} input').type`), 'password');
    assert.equal(await js(`document.querySelector('${github} input').hidden`), false);
    await clickText(`${github} .bots-btn`, 'Save');
    assert.match(await text(`${github} .bots-conn-status.error`), /A token is required/);
    const githubWrites = writes.filter(w => /\/api\/integrations\/mcp-server$/.test(w.path)).length;
    await fill(`${github} input`, SECRETS.gh);
    // A redraw (switching the filter) keeps the half-typed token and its box.
    await filter('Not connected');
    assert.equal(await js(`document.querySelector('${github} input').value`), SECRETS.gh, 'a redraw keeps what was typed');
    await clickText(`${github} .bots-btn`, 'Save');
    await delay(300);
    assert.equal(writes.filter(w => /\/api\/integrations\/mcp-server$/.test(w.path)).length, githubWrites + 1, 'one request, only after a token was typed');
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'GitHub', mcp_type: 'http', url: 'https://api.githubcopilot.com/mcp/', api_key: SECRETS.gh });
    await noSecrets('after saving the GitHub token');
    await filter('All');

    // -- Filters and search across both halves -----------------------------------------------------------------------------
    await filter('Connected');
    await waitFor("!document.querySelector('[data-server=Sentry]')");
    assert.equal(await count('[data-server=Notion].bots-conn-item'), 1, 'a connected server is counted once');
    assert.ok(await has('[data-integration="Home calendar"]') && !await has('[data-server="Local files"]'), 'Connected keeps what works and drops the server that is down');
    assert.ok(!await has('[data-app][data-state=available]'), 'and no app that is not added');
    await filter('Not connected');
    await waitFor("!!document.querySelector('[data-server=Sentry]')");
    assert.ok(!await has('[data-server=Notion]') && !await has('[data-integration="Home calendar"]'), 'Not connected hides what is connected');
    assert.ok(await has('[data-app][data-state=available]') && await has('[data-server="Local files"]'), 'and lists the apps still to add and the servers that are down');
    await filter('Connectors');
    await waitFor("!document.querySelector('[data-app=google]')");
    assert.equal(await count('.bots-conn-item[data-server=Notion]'), 1, 'Connectors lists each server once');
    assert.ok(await has('.mcp-catalog') && !await has('[data-integration]'), 'with the catalog, and not the calendars or API services');
    await filter('All');
    await fill('.bots-conn-search', 'notion');
    await waitFor("!document.querySelector('[data-server=Sentry]')");
    assert.ok(await has('[data-server=Notion]'), 'one search finds a server');
    await fill('.bots-conn-search', 'weather');
    await waitFor("!document.querySelector('[data-server=Notion]')");
    assert.ok(await has('[data-integration=Weather]'), 'and an integration');
    await fill('.bots-conn-search', 'google');
    await waitFor("!document.querySelector('[data-integration=Weather]')");
    assert.ok(await has('[data-app=google]'), 'and an app');
    await fill('.bots-conn-search', 'zzzz-nothing');
    await waitFor("/No connections match/.test(document.querySelector('.bots-conn-empty')?.textContent || '')");
    await fill('.bots-conn-search', '');
    await waitFor("!!document.querySelector('[data-server=Notion]')");

    // -- Sign in and out (the bots rows), sync, remove ----------------------------------------------------------------------------
    await click('[data-server=Notion] [data-act=sign-out]');
    await waitFor("!!document.querySelector('[data-server=Notion] [data-act=sign-in]')");
    assert.ok(lastWrite('POST', /\/api\/bots\/mcp\/i-notion\/sign-out$/), 'Sign out is the tool server request');
    await click('[data-server=Sentry] [data-act=sign-in]');
    await waitFor("window.__connOpened.length === 1");
    assert.match((await js('window.__connOpened'))[0], /^https:\/\/auth\.Sentry\.test\/authorize/, 'the sign-in page opens in the system browser');
    assert.deepEqual(await js('window.__connWindowOpen'), [], 'and never through window.open');
    assert.ok(await has('.bots-conn .mcp-signin-link'), 'the link to the sign-in page stays on the page in case no window appeared');
    await waitFor("/Waiting for you to finish signing in/.test(document.querySelector('.bots-conn')?.textContent || '')");

    // While that watch redraws the page in the background, a form being typed in is not replaced and keeps focus.
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'API service');
    await waitFor("!!document.querySelector('.integration-form')");
    await js("(() => { const i = document.querySelector('.integration-form input[placeholder=Name]'); i.focus(); i.value = 'half typed'; i.dispatchEvent(new Event('input', { bubbles: true })); window.__typed = i; return true; })()");
    await delay(7500);   // two or more background redraws (every 3 seconds)
    assert.equal(await js("document.activeElement === window.__typed && window.__typed.isConnected && window.__typed.value === 'half typed'"), true, 'a background redraw leaves the box someone is typing in alone');
    await js("window.__typed.blur()");
    await clickText('.integration-form .bots-btn', 'Cancel');
    await waitFor("!document.querySelector('.integration-form')");

    // An integration (calendar) syncs, and an API service removes after its confirm.
    await clickText('[data-integration="Home calendar"] .bots-btn', 'Sync now');
    await delay(300);
    assert.ok(lastWrite('POST', /\/api\/integrations\/i-cal\/sync$/), 'Sync now sends the same request');
    const removes = (id) => writes.filter(w => w.method === 'DELETE' && w.path === id).length;
    await clickText('[data-integration=Weather] .bots-btn', 'Remove');
    await waitFor("!!document.querySelector('.confirm-panel')");
    assert.match(await text('.confirm-panel'), /"Weather" will be disconnected and its stored credentials deleted/);
    await clickText('.confirm-panel .btn', 'Cancel');
    await waitFor("!document.querySelector('.confirm-panel')");
    assert.equal(removes('/api/integrations/i-api'), 0, 'cancelling removes nothing');
    await clickText('[data-integration=Weather] .bots-btn', 'Remove');
    await waitFor("!!document.querySelector('.confirm-panel')");
    await js("document.querySelector('.confirm-panel .btn.danger').click()");
    await delay(300);
    assert.equal(removes('/api/integrations/i-api'), 1, 'confirming sends the DELETE');
    // A connector's Disconnect says plainly that bots and chats both lose it.
    await clickText('[data-server="Local files"] .bots-btn', 'Disconnect');
    await waitFor("!!document.querySelector('.confirm-panel')");
    assert.match(await text('.confirm-panel'), /Bots and chats both lose this connector/);
    await js("document.querySelector('.confirm-panel .btn.danger').click()");
    await waitFor("!document.querySelector('[data-server=\"Local files\"]')");
    assert.equal(removes('/api/bots/mcp/i-local'), 1, 'one DELETE removes it for bots and chats');
    // leave the page so the sign-in watch stops
    await open('appearance');
    await delay(300);
    await open('connections');
    await ready();

    // -- The catalog ---------------------------------------------------------------------------------------------------------
    await js("document.querySelector('.mcp-catalog').open = true");
    assert.ok(await js("[...document.querySelectorAll('[data-server=deepwiki] .bots-btn')].some(b => b.textContent === 'Add')"), 'a no-sign-in server offers Add');
    assert.ok(await js("[...document.querySelectorAll('[data-server=linear] .bots-btn')].some(b => b.textContent === 'Add and sign in')"), 'a sign-in server offers Add and sign in');
    assert.match(await text('[data-server=context7]'), /Added/);
    await fill('.mcp-catalog-search', 'linear');
    assert.equal(await count('.mcp-catalog-row'), 1, 'catalog search filters');
    await fill('.mcp-catalog-search', '');
    await clickText('[data-server=deepwiki] .bots-btn', 'Add');
    await delay(300);
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'DeepWiki', mcp_type: 'http', url: 'https://mcp.deepwiki.com/mcp' });
    assert.ok(await js("document.querySelector('.mcp-catalog').open"), 'the catalog stays open across the redraw');
    await stub([{ method: 'POST', path: '/api/integrations/mcp-server', body: { id: 'i-linear', name: 'Linear' } },
      { method: 'POST', path: '/api/integrations/i-linear/oauth/start', body: { signed_in: true } }]);
    await clickText('[data-server=linear] .bots-btn', 'Add and sign in');
    await delay(300);
    await unstub();
    // (the stub answers these, so the page's own requests are read back from it)
    const sent = await js('window.__stubbed');
    assert.deepEqual(sent.find(r => r.method === 'POST' && /\/api\/integrations\/mcp-server$/.test(r.path)).body, { name: 'Linear', mcp_type: 'http', url: 'https://mcp.linear.app/mcp', auth: 'oauth' });
    assert.ok(sent.some(r => r.method === 'POST' && /\/api\/integrations\/i-linear\/oauth\/start$/.test(r.path)), 'then it goes straight to signing in');

    // -- An app opens inline; no entrance replays on a redraw -----------------------------------------------------------------
    await click('[data-app=google] .bots-conn-main');
    await waitFor("!!document.querySelector('[data-app=google] .bots-conn-detail.is-entering')");
    assert.equal(await js("document.querySelector('[data-app=google] .bots-conn-main').getAttribute('aria-expanded')"), 'true');
    await fill('.bots-conn-search', 'goo');
    await waitFor("!document.querySelector('[data-server=Sentry]')");
    assert.ok(await has('[data-app=google] .bots-conn-detail') && !await has('.is-entering') && !await has('.bots-conn-chev.is-turning'), 'a redraw does not replay the opening');
    assert.equal(await count('.bots-conn .rd-arrive'), 0, 'nothing already on screen re-enters');
    await fill('.bots-conn-search', '');
    await filter('Connectors'); await filter('All');
    assert.equal(await count('.bots-conn .rd-arrive'), 0, 'switching the filter back does not replay the rows either');
    await delay(500);
    await capture?.('desktop-settings-connections-open');
    await click('[data-app=google] .bots-conn-main');

    // -- Parchment: the same page in the light look (pictures only; every colour is a token) ----------------------------------------
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
    await open('connections');
    await ready();
    await click('[data-app=google] .bots-conn-main');
    await delay(700);
    await capture?.('desktop-settings-connections-parchment');
    await click('.bots-conn-add');
    await delay(300);
    await capture?.('desktop-settings-connections-parchment-menu');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))");
    await open('connections');
    await ready();

    // -- Phone width ------------------------------------------------------------------------------------------------------------
    win.setContentSize(390, 800);
    await delay(500);
    await open('connections');
    await ready();
    await delay(900);
    const overflow = await js("(() => { const h = document.querySelector('.bots-settings-host'); return h.scrollWidth - h.clientWidth; })()");
    assert.ok(overflow <= 1, `no sideways scroll on a phone (${overflow}px)`);
    assert.ok(await js("(() => { const b = document.querySelector('.bots-conn-add').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; })()"), 'Add is on screen');
    await click('.bots-conn-add');
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-conn-menu .overflow-menu-heading')).textTransform"), 'uppercase', 'the menu headings are styled at phone width too');
    assert.ok(await js("(() => { const m = document.querySelector('.bots-conn-menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth; })()"), 'and the menu fits the screen');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await capture?.('mobile-settings-connections');
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
    await delay(400);
    await capture?.('mobile-settings-connections-parchment');
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))");
    win.setContentSize(1440, 900);
    await delay(400);


    // -- A server is edited through the route and form that can store it ------------------------------------------------------------
    // GitHub (capitals, a token), a catalog-style sign-in server with no client block, and an ordinary lowercase https server.
    const store2 = demoState.botsConnections;
    const mk = (id, name, extra) => ({ headers: {}, env: {}, oauth: null, call_timeout_minutes: 10, result_budget: 8000, enabled: true, transport: 'http', auth: 'none', id, name, ...extra });
    store2.servers.push(mk('i-gh', 'GitHub', { url: 'https://api.githubcopilot.com/mcp/', apiKey: 'stored-not-shown' }),
      mk('i-lin', 'linearx', { url: 'https://mcp.linearx.test/mcp', auth: 'oauth', signedIn: true }),
      mk('i-plain', 'plainsrv', { url: 'https://mcp.plain.test/mcp' }),
      mk('i-lan', 'lanbox', { url: 'http://192.168.1.5:8080/mcp' }));
    await open('connections');
    await waitFor("!!document.querySelector('[data-server=GitHub]') && !!document.querySelector('[data-server=plainsrv]')");
    // An ordinary server still opens the bots editor.
    await click('[data-server=plainsrv] [data-act=edit]');
    await waitFor("!!document.querySelector('.bots-conn-editor-card:not(.integration-form)')");
    assert.ok(!await has('.integration-form'), 'a server the bots editor can store opens the bots editor');
    await clickText('.bots-conn-editor-card .bots-btn', 'Cancel');
    // GitHub: the old form, name as typed, the token kept, saved through /api/integrations/mcp-server with replace_id.
    await click('[data-server=GitHub] [data-act=edit]');
    await waitFor("!!document.querySelector('.integration-form')");
    assert.equal(await js("document.querySelector('.integration-form input[placeholder=Name]').value"), 'GitHub');
    assert.equal(await js("document.querySelector('.integration-form input[type=password]').placeholder"), 'Saved; leave blank to keep');
    assert.equal(await js("document.querySelector('.integration-form input[type=password]').value"), '', 'the saved token is never shown');
    // A new address must not carry the saved token: the form asks for it again and sends nothing until it has it.
    const writesBefore = writes.length;
    await fill('.integration-form input[placeholder=\"https://example.com/mcp\"]', 'https://api.githubcopilot.com/mcp/x');
    await clickText('.integration-form .bots-btn', 'Save changes');
    assert.match(await text('.integration-form .bots-conn-status.error'), /Enter the token again: the server's address changed/);
    assert.equal(writes.length, writesBefore, 'nothing is sent until the token is entered');
    await fill('.integration-form input[type=password]', SECRETS.mcp);
    await clickText('.integration-form .bots-btn', 'Save changes');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'GitHub', mcp_type: 'http', command: null, args: null, url: 'https://api.githubcopilot.com/mcp/x', api_key: SECRETS.mcp, replace_id: 'i-gh' });
    // The same address keeps the saved token (keep_api_key), without ever showing it.
    await click('[data-server=GitHub] [data-act=edit]');
    await waitFor("!!document.querySelector('.integration-form')");
    await clickText('.integration-form .bots-btn', 'Save changes');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'GitHub', mcp_type: 'http', command: null, args: null, url: 'https://api.githubcopilot.com/mcp/', api_key: null, replace_id: 'i-gh', keep_api_key: true });
    // A sign-in server with no client block keeps auth oauth (the bots editor would have dropped it).
    await click('[data-server=linearx] [data-act=edit]');
    await waitFor("!!document.querySelector('.integration-form')");
    assert.equal(await js("document.querySelector('.integration-form .bots-conn-check input').checked"), true, 'it is shown as signing in with the provider');
    await clickText('.integration-form .bots-btn', 'Save changes');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'linearx', mcp_type: 'http', command: null, args: null, url: 'https://mcp.linearx.test/mcp', api_key: null, auth: 'oauth', replace_id: 'i-lin' });
    // A plain http address on another machine: the old form as well.
    await click('[data-server=lanbox] [data-act=edit]');
    await waitFor("!!document.querySelector('.integration-form')");
    await clickText('.integration-form .bots-btn', 'Cancel');
    // The Add menu's advanced entry posts the old body: any name, an http address, a token.
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'Advanced tool server (token, http address)');
    await waitFor("!!document.querySelector('.integration-form')");
    await fill('.integration-form input[placeholder=Name]', 'My Server');
    await js("(() => { const s = document.querySelector('.integration-form .custom-select'); s.value = 'http'; s.dispatchEvent(new Event('change')); return true; })()");
    await fill('.integration-form input[placeholder=\"https://example.com/mcp\"]', 'http://192.168.1.9:8080/mcp');
    await fill('.integration-form input[type=password]', SECRETS.mcp);
    await clickText('.integration-form .bots-btn', 'Add');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'My Server', mcp_type: 'http', command: null, args: null, url: 'http://192.168.1.9:8080/mcp', api_key: SECRETS.mcp });
    await noSecrets('after the advanced tool server form');
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'Advanced tool server (token, http address)');
    await waitFor("!!document.querySelector('.integration-form')");
    await fill('.integration-form input[placeholder=Name]', 'files');
    await fill('.integration-form input[placeholder=\"npx @scope/server\"]', 'npx -y @scope/server');
    await clickText('.integration-form .bots-btn', 'Add');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'files', mcp_type: 'stdio', command: 'npx', args: ['-y', '@scope/server'], url: null, api_key: null });
    store2.servers.splice(0, store2.servers.length, ...store2.servers.filter(v => !['i-gh', 'i-lin', 'i-plain', 'i-lan'].includes(v.id)));

    // -- The apps failing to load: an error with Retry, no false "none yet", no tool server Add; the integrations stay ------------
    await stub([{ method: 'GET', path: '/api/bots/connections', status: 500, body: { detail: 'boom' } }]);
    await open('connections');
    await waitFor("!!document.querySelector('[data-integration=\"Home calendar\"]') && /could not be read/.test(document.querySelector('.bots-conn')?.textContent || '')");
    assert.match(await text('.bots-conn'), /Apps and bot tool servers could not be read: boom/);
    assert.ok(!/No tool servers yet|of 20/.test(await text('.bots-conn')), 'it does not claim there are no tool servers');
    assert.ok(!await has('[data-act=add-server]') && !await has('[data-act=scan]'), 'no tool server Add row and no import while they could not be read');
    await click('.bots-conn-add');
    assert.equal(await js("document.querySelector('.bots-conn-menu .overflow-menu-item').disabled"), true, 'the tool server entry is off');
    assert.match(await js("document.querySelector('.bots-conn-menu .overflow-menu-item').title"), /could not be read/);
    assert.equal(await js("document.querySelectorAll('.bots-conn-menu .overflow-menu-item:not([disabled])').length"), 6, 'the integration kinds still work');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.ok(await has('[data-integration=Notion]'), 'the integrations half shows the servers itself meanwhile');
    await unstub();
    await delay(1300);   // api() shares an identical GET for a second, so a Retry right away would read the stubbed failure again
    await clickText('.bots-conn-status .bots-btn', 'Retry');
    await waitFor("!!document.querySelector('[data-app=google]') && !document.querySelector('[data-integration=Notion]') && !!document.querySelector('[data-act=add-server]')");

    // -- At the shared limit: the tool server entry is off with the reason, for admins and for a member -------------------------
    const store = demoState.botsConnections;
    const real = store.servers.slice();
    const common = { headers: {}, env: {}, oauth: null, call_timeout_minutes: 10, result_budget: 8000, enabled: true, transport: 'http', auth: 'none' };
    while (store.servers.length < 20) store.servers.push({ ...common, id: `fill${store.servers.length}`, name: `fill${store.servers.length}`, url: 'https://mcp.fill.test/mcp' });
    await open('connections');
    await waitFor("!!document.querySelector('[data-act=add-server]')");
    assert.equal(await js("document.querySelector('[data-act=add-server]').disabled"), true);
    await click('.bots-conn-add');
    assert.equal(await js("document.querySelector('.bots-conn-menu .overflow-menu-item').disabled"), true, 'at the limit the entry is off');
    assert.match(await text('.bots-conn-menu .bots-conn-menu-reason'), /up to 20 tool servers \(20 now\)\. Remove one first/);
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    demoState.isAdmin = false;
    await open('connections');
    await waitFor("!!document.querySelector('.bots-conn [data-app=google]')");
    assert.equal(await js("document.querySelector('.bots-conn-add').disabled"), true, 'a member\'s Add is off at the limit');
    assert.match(await js("document.querySelector('.bots-conn-add').title"), /Remove one first/, 'and says why');
    store.servers.splice(0, store.servers.length, ...real);

    // -- A member: no chat and calendar half; Add opens the tool server editor at once -----------------------------------------------
    await open('connections');
    await waitFor("!!document.querySelector('.bots-conn [data-app=google]')");
    assert.ok(!await has('[data-integration]') && !await has('[data-github]') && !await has('.mcp-catalog') && !await has('.bots-conn-menu'), 'a member does not get the admin half');
    assert.equal(await js("document.querySelector('.bots-conn-add').disabled"), false);
    await click('.bots-conn-add');
    await waitFor("!!document.querySelector('.bots-conn-editor-card')");
    await clickText('.bots-conn-editor-card .bots-btn', 'Cancel');
    demoState.isAdmin = true;

    assert.deepEqual(await js(errorToasts), [], 'no error toast');
    await noSecrets('at the end');
  } catch (error) {
    // Say what the page showed when a step failed, without any secret value that might be in a field.
    const shown = await js(`(() => ({ errors: window.__connErrors, roots: document.querySelectorAll('.bots-conn').length, integrations: document.querySelectorAll('[data-integration]').length, modalHidden: document.querySelector('.modal-backdrop')?.classList.contains('hidden'), forms: document.querySelectorAll('.integration-form').length, menuHidden: document.querySelector('.bots-conn-menu')?.className, text: (document.querySelector('.set-body')?.innerText || document.body.innerText).slice(0, 300) }))()`).catch(() => ({}));
    console.log('Page at the failure: ' + Object.values(SECRETS).reduce((t, secret) => t.split(secret).join('[hidden]'), JSON.stringify(shown)));
    throw error;
  } finally {
    await unstub().catch(() => {});
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) || true").catch(() => {});
    win.setContentSize(1440, 900);
    await js('(() => { if (window.__connHadJarvis) window.jarvis.browser = window.__connBrowser; else delete window.jarvis; return true; })()').catch(() => {});
    delete demoState.isAdmin;
    delete demoState.a13Integrations;
    await restore();
  }
};
