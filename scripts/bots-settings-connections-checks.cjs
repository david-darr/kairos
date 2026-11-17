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
  const ready = () => waitFor("!!document.querySelector('.set-page[data-page=connections] .bots-conn[data-section=connections] [data-integration=Notion]') && !!document.querySelector('.bots-conn [data-app=google]')");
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
    await waitFor("!!document.querySelector('.dashboard-core')");
    await js(`window.__connOpened = []; window.__connErrors = []; window.open = url => { window.__connOpened.push(String(url)); return null; };
      window.addEventListener('error', e => window.__connErrors.push(String(e.message)));
      window.addEventListener('unhandledrejection', e => window.__connErrors.push(String(e.reason?.stack || e.reason))); true`);

    // -- One page, two old ids --------------------------------------------------------------------------------------------
    await open('integrations');
    await ready();
    assert.equal(await js("document.querySelector('.settings-nav-item.active')?.dataset.section"), 'connections', 'the old Integrations id lands on Connections');
    const nav = await js("[...document.querySelectorAll('.settings-nav-item')].map(n => n.dataset.section)");
    assert.ok(nav.includes('connections') && !nav.includes('integrations') && !nav.includes('bot-apps'), 'one Connections entry, no second page for the same job');
    assert.equal(await text('.set-title'), 'Connections');
    await open('bot-apps');
    await ready();
    assert.equal(await js("document.querySelector('.settings-nav-item.active')?.dataset.section"), 'connections', 'the old Connected apps id lands on Connections');
    await capture?.('desktop-settings-connections');

    // -- The toolbar and the one filter set ---------------------------------------------------------------------------------
    assert.ok(await has('.bots-conn-searchbox .bots-conn-search') && await has('.bots-conn-add'), 'a search pill and Add');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-conn-filterrow [role=radio]')].map(n => n.textContent)"), ['All', 'Connected', 'Not connected', 'Tool servers']);
    assert.equal(await js("document.querySelectorAll('.set-page .bots-segmented, .set-page .segmented-tabs, .set-page .connectors-search').length"), await js("document.querySelectorAll('.set-page .bots-conn-editor .bots-segmented').length"), 'no second filter or search from the old pages');

    // -- Both halves in one list, in the row style ------------------------------------------------------------------------
    for (const sel of ['[data-app=google]', '[data-integration=Notion]', '[data-integration=Sentry]', '[data-integration="Local files"]', '[data-github]']) {
      assert.ok(await has(`${sel} ${sel === '[data-github]' ? '.bots-conn-mark' : '.bots-conn-mark'}`) || await has(sel), `${sel} is on the page`);
    }
    assert.ok(await has('[data-integration=Notion] .bots-conn-mark svg'), 'an integration row has its icon tile');
    assert.equal(await js("getComputedStyle(document.querySelector('[data-integration=Notion] .bots-conn-mark')).borderRadius"), '12px', 'tile corners');
    assert.match(await text('[data-integration=Notion]'), /Signed in/);
    assert.match(await text('[data-integration=Notion]'), /Sign out/);
    assert.match(await text('[data-integration=Sentry]'), /Needs sign-in/);
    assert.ok(!/Sign out/.test(await text('[data-integration=Sentry]')), 'a signed-out server offers Sign in only');
    assert.match(await text('[data-integration="Local files"]'), /Connected/);
    assert.equal(await js("document.querySelector('[data-integration=Notion] .bots-conn-chip').textContent"), 'Signed in', 'a status pill');
    assert.equal(await js("getComputedStyle(document.querySelector('[data-integration=Notion] .bots-conn-chip')).height"), '24px', 'the pill is the mock\'s 24px');

    // -- The Add menu: every kind the old page offered --------------------------------------------------------------------
    await click('.bots-conn-add');
    await waitFor("!document.querySelector('.bots-conn-menu').classList.contains('hidden')");
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-conn-menu .overflow-menu-item')].map(n => n.textContent.trim())"),
      ['MCP server for bots (paste a link)', 'API service', 'CalDAV calendar', 'iCal feed', 'Contacts (CardDAV)', 'Email (IMAP/SMTP)', 'MCP tool server']);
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

    // MCP tool server (for chats): a local command, then a remote URL with a token
    await openKind('MCP tool server');
    await submit('Add');
    assert.match(await formError(), /Name is required/);
    await fill('.integration-form input[placeholder=Name]', 'files');
    await submit('Add');
    assert.match(await formError(), /A command is required for a local server/);
    await fill('.integration-form input[placeholder="npx @scope/server"]', 'npx -y @scope/server');
    await submit('Add');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'files', mcp_type: 'stdio', command: 'npx', args: ['-y', '@scope/server'], url: null, api_key: null });
    await openKind('MCP tool server');
    await fill('.integration-form input[placeholder=Name]', 'remote');
    await js("(() => { const s = document.querySelector('.integration-form .custom-select'); s.value = 'http'; s.dispatchEvent(new Event('change')); return true; })()");
    await fill('.integration-form input[placeholder="https://example.com/mcp"]', 'https://mcp.remote.test/mcp');
    await fill('.integration-form input[type=password]', SECRETS.mcp);
    await submit('Add');
    await waitFor("!document.querySelector('.integration-form')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/integrations\/mcp-server$/).body), { name: 'remote', mcp_type: 'http', command: null, args: null, url: 'https://mcp.remote.test/mcp', api_key: SECRETS.mcp });
    await noSecrets('after adding tool servers');

    // The bots' own editor is in the same menu, and one form is open at a time.
    await openKind('API service');
    await click('.bots-conn-add');
    await clickText('.bots-conn-menu .overflow-menu-item', 'MCP server for bots (paste a link)');
    await waitFor("!!document.querySelector('.bots-conn-editor-card:not(.integration-form)') && !document.querySelector('.integration-form')");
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
    await waitFor("!document.querySelector('[data-integration=Sentry]')");
    assert.ok(await has('[data-integration=Notion]') && await has('[data-integration="Local files"]'), 'Connected keeps the connected integrations');
    assert.ok(!await has('[data-app][data-state=available]'), 'and no app that is not added');
    await filter('Not connected');
    await waitFor("!!document.querySelector('[data-integration=Sentry]')");
    assert.ok(!await has('[data-integration=Notion]'), 'Not connected hides the signed-in server');
    assert.ok(await has('[data-app][data-state=available]'), 'and lists the apps still to add');
    await filter('Tool servers');
    await waitFor("!document.querySelector('[data-app=google]')");
    assert.ok(await has('[data-integration=Notion]') && await has('.mcp-catalog'), 'Tool servers shows the MCP servers and the catalog');
    assert.ok(!await has('[data-integration][data-kind=api_service]') || (await count('[data-integration][data-kind]:not([data-kind=mcp_server])')) === 0, 'and not the calendars or API services');
    await filter('All');
    await fill('.bots-conn-search', 'notion');
    await waitFor("!document.querySelector('[data-integration=Sentry]')");
    assert.ok(await has('[data-integration=Notion]'), 'one search finds an integration');
    await fill('.bots-conn-search', 'google');
    await waitFor("!document.querySelector('[data-integration=Notion]')");
    assert.ok(await has('[data-app=google]'), 'and an app');
    await fill('.bots-conn-search', 'zzzz-nothing');
    await waitFor("/No connections match/.test(document.querySelector('.bots-conn-empty')?.textContent || '')");
    await fill('.bots-conn-search', '');
    await waitFor("!!document.querySelector('[data-integration=Notion]')");

    // -- Sign in and out, sync, remove -----------------------------------------------------------------------------------------
    await clickText('[data-integration=Notion] .bots-btn', 'Sign out');
    await delay(250);
    assert.ok(lastWrite('DELETE', /\/api\/integrations\/i-notion\/oauth$/), 'Sign out sends the same request');
    await stub([{ method: 'POST', path: '/api/integrations/i-sentry/oauth/start', body: { signed_in: true } }]);
    await clickText('[data-integration=Sentry] .bots-btn', 'Sign in');
    await delay(300);
    await unstub();
    assert.ok(await js("[...document.querySelectorAll('#toast-host .toast')].some(n => /Already signed in to Sentry/.test(n.textContent))"), 'Sign in starts the same sign-in');
    await stub([{ method: 'POST', path: '/api/integrations/i-sentry/oauth/start', body: { url: 'https://auth.sentry.test/authorize', signed_in: false } },
      { method: 'GET', path: '/api/integrations/i-sentry/oauth', body: { pending: true, signed_in: false } }]);
    await clickText('[data-integration=Sentry] .bots-btn', 'Sign in');
    await waitFor("/Waiting for sign-in/.test(document.querySelector('[data-integration=Sentry]')?.textContent || '')");
    assert.deepEqual(await js('window.__connOpened'), ['https://auth.sentry.test/authorize'], 'the sign-in page opens outside the app');
    assert.ok(await has('[data-integration=Sentry] .mcp-signin-link'), 'the link stays in the row');
    // A redraw while waiting keeps the waiting line (the poll does not depend on a node that was replaced).
    await filter('Tool servers'); await filter('All');
    assert.match(await text('[data-integration=Sentry]'), /Waiting for sign-in/);
    // Leaving the page ends the wait (its poll stops); only then is the stand-in taken away.
    await open('appearance');
    await delay(2600);
    await unstub();
    await open('connections');
    await ready();
    // Remove: cancelled, then confirmed.
    const removes = () => writes.filter(w => w.method === 'DELETE' && /\/api\/integrations\/i-local$/.test(w.path)).length;
    await clickText('[data-integration="Local files"] .bots-btn', 'Remove');
    await waitFor("!!document.querySelector('.confirm-panel')");
    assert.match(await text('.confirm-panel'), /"Local files" will be disconnected and its stored credentials deleted/);
    await clickText('.confirm-panel .btn', 'Cancel');
    await waitFor("!document.querySelector('.confirm-panel')");
    assert.equal(removes(), 0, 'cancelling removes nothing');
    await clickText('[data-integration="Local files"] .bots-btn', 'Remove');
    await waitFor("!!document.querySelector('.confirm-panel')");
    await js("document.querySelector('.confirm-panel .btn.danger').click()");
    await delay(300);
    assert.equal(removes(), 1, 'confirming sends the DELETE');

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
    await waitFor("!document.querySelector('[data-integration=Sentry]')");
    assert.ok(await has('[data-app=google] .bots-conn-detail') && !await has('.is-entering') && !await has('.bots-conn-chev.is-turning'), 'a redraw does not replay the opening');
    assert.equal(await count('.bots-conn .rd-arrive'), 0, 'nothing already on screen re-enters');
    await fill('.bots-conn-search', '');
    await filter('Tool servers'); await filter('All');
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
    await capture?.('mobile-settings-connections');
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
    await delay(400);
    await capture?.('mobile-settings-connections-parchment');
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))");
    win.setContentSize(1440, 900);
    await delay(400);


    // -- The apps failing to load does not hide the integrations ----------------------------------------------------------------
    await stub([{ method: 'GET', path: '/api/bots/connections', status: 500, body: { detail: 'boom' } }]);
    await open('connections');
    await waitFor("!!document.querySelector('[data-integration=Notion]') && /could not be read/.test(document.querySelector('.bots-conn')?.textContent || '')");
    assert.match(await text('.bots-conn'), /Apps and bot tool servers could not be read: boom/);
    await unstub();
    await delay(1300);   // api() shares an identical GET for a second, so a Retry right away would read the stubbed failure again
    await clickText('.bots-conn-status .bots-btn', 'Retry');
    await waitFor("!!document.querySelector('[data-app=google]')");

    // -- A member: no chat and calendar half; Add opens the bots editor at once -------------------------------------------------
    demoState.isAdmin = false;
    await open('connections');
    await waitFor("!!document.querySelector('.bots-conn [data-app=google]')");
    assert.ok(!await has('[data-integration]') && !await has('[data-github]') && !await has('.mcp-catalog') && !await has('.bots-conn-menu'), 'a member does not get the admin half');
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
    delete demoState.isAdmin;
    await restore();
  }
};
