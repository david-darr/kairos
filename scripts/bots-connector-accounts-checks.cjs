// Several accounts per connector, the chat's connector chips and the restyled + > Connectors popup
// (feat/connector-accounts, 2026-12-03), in the renderer against demo/fixtures.js (state.connectorAccounts: two
// Atlassian accounts, a Google account and a reply that used three connectors) and the Bots fixtures for Settings >
// Connectors (scripts/fixtures/bots-connections-backend.cjs answers /api/mcp-connectors/*).
// Run: node scripts/run-electron-test.cjs ui-smoke --bots-connector-accounts-only (and --bots-only, and the full run).
// Covers, in Night and Parchment at desktop (1440) and phone (390) widths, with screenshots of each:
// - the popup: titled, one row per connector with its mark, bold name and grey description, the two Atlassian accounts
//   under their product, Google always on; it sits over the composer inside the window, scrolls inside, phone rows are
//   at least 44 px; arrow keys move, Space switches one account (the session's selection is sent without the other),
//   the product row shows "mixed", Escape closes it and focus is back on +;
// - the chips: a reply that used Atlassian (Work), Google Calendar and a failed Slack call shows three chips with
//   product, account and action, marks drawn, the failed one marked; a chip opens to the call's own steps from its run;
//   the live strip draws a chip from a live tool step and marks it when it finishes; nothing runs off the side on a phone;
// - Settings > Connectors: "Add account" on a token connector needs a name and its own token (a password box, sent once,
//   never shown again) and the new account is listed as "docs - Work"; renaming sends only the name; an OAuth
//   connector's new account opens its sign-in in the system browser.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

const SECRET = 'tok-SECOND-ACCOUNT-CHECK-5521';

module.exports = async ({ js, waitFor, delay, win, capture, writes, demoState, navigate, base }) => {
  const q = JSON.stringify;
  const has = selector => js(`!!document.querySelector(${q(selector)})`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const fill = (selector, value) => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.value = ${q(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const key = k => js(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: ${q(k)}, bubbles: true, cancelable: true })), true`);
  const lastWrite = (method, pattern) => [...writes].reverse().find(w => w.method === method && pattern.test(w.path));
  const look = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const inside = selector => js(`(() => { const n = document.querySelector(${q(selector)}); const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`);
  const shot = name => capture?.(`connector-accounts-${name}`);
  const noSecret = async label => {
    const dom = await js('document.body.innerText + document.body.innerHTML + [...document.querySelectorAll("input,textarea")].map(n => n.value).join(" ")');
    assert.ok(!dom.includes(SECRET), `${label}: the page holds no token`);
  };
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-input') && !!document.querySelector('#chat-messages .msg-connectors')", 15000);
  };
  const openPopup = async () => {
    await js("document.body.click(); true");
    await click('#overflow-plus-btn');
    await js("[...document.querySelectorAll('#overflow-menu .overflow-menu-item')].find(b => ['Manage connectors', 'Connectors'].includes(b.querySelector(':scope > span')?.textContent.trim()) && b.getClientRects().length).click(); true");
    await waitFor("!!document.querySelector('.connectors-popover .connectors-row')");
    await delay(350);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsConnections: undefined });
  demoState.connectorAccounts = true;
  try {
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      for (const mode of ['night', 'default']) {
        const where = `${size} ${mode === 'default' ? 'parchment' : 'night'}`;
        win.setContentSize(width, height); await delay(400);
        await look(mode);
        await openChat();

        // -- the chips on the saved reply ---------------------------------------------------------------------------------
        const chips = await js("[...document.querySelectorAll('#chat-messages .msg-connectors .connector-chip .connector-chip-text')].map(c => c.textContent)");
        assert.deepEqual(chips, ['AtlassianWorkSearched jira issues using jql', 'Google Calendaralex@example.comListed events', 'Slackvia ClaudeUsed slack send message'], `${where}: one chip per connector call, with product, account and action`);
        assert.equal(await js("document.querySelectorAll('#chat-messages .msg-connectors .connector-chip .connector-mark').length"), 3, `${where}: each chip has its mark`);
        assert.equal(await js("document.querySelector('#chat-messages .connector-chip.is-error')?.dataset.product"), 'slack', `${where}: the failed call is marked`);
        assert.match(await js("document.querySelector('#chat-messages .connector-chip').getAttribute('aria-label')"), /Atlassian · Work · Searched/);
        const off = await js(`[...document.querySelectorAll('#chat-messages .connector-chip')].filter(n => { const r = n.getBoundingClientRect(), m = document.querySelector('#chat-messages').getBoundingClientRect(); return r.left < m.left - 1 || r.right > m.right + 1; }).length`);
        assert.equal(off, 0, `${where}: every chip is inside the transcript`);
        assert.equal(await js("[...document.querySelectorAll('#chat-messages .connector-chip-account')].filter(n => n.scrollWidth > n.clientWidth + 1).length"), 0, `${where}: the account name is never cut short`);
        await js("document.querySelector('#chat-messages .msg-connectors').scrollIntoView({ block: 'center' }); true");
        await click('#chat-messages .connector-chip');
        await waitFor("/LAUNCH-12/.test(document.querySelector('#chat-messages .connector-chip-detail')?.textContent || '')");
        assert.equal(await js("document.querySelector('#chat-messages .connector-chip').getAttribute('aria-expanded')"), 'true');
        assert.match(await text('#chat-messages .connector-chip-detail'), /project = LAUNCH/, `${where}: the chip opens to the call's input and result`);
        await delay(200);
        await shot(`chips-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
        await click('#chat-messages .connector-chip');
        assert.ok(!await has('#chat-messages .connector-chip-detail'), `${where}: and closes again`);

        // -- the popup -----------------------------------------------------------------------------------------------------
        await openPopup();
        assert.equal(await text('.connectors-popover .connectors-head strong'), 'Connectors');
        const rows = await js("[...document.querySelectorAll('.connectors-popover .connectors-row')].map(r => [r.dataset.key, r.querySelector('strong').textContent, r.getAttribute('aria-checked')])");
        assert.deepEqual(rows.map(r => r[1]), ['Atlassian', 'Northwind', 'Work', 'Local files', 'Notion', 'Sentry', 'Google'], `${where}: products, the two accounts under Atlassian, then the always-on ones`);
        assert.ok(await js("[...document.querySelectorAll('.connectors-popover .connectors-row:not(.is-account)')].every(r => r.querySelector('.connector-mark') && r.querySelector('small')?.textContent)"), `${where}: every product row has a mark and a grey line`);
        assert.equal(await js("document.querySelector('.connectors-popover .connectors-row[data-key=\"i-atl\"] small').textContent"), 'Default account');
        assert.match(await js("document.querySelector('.connectors-popover .connectors-row.is-builtin small').textContent"), /alex@example.com/);
        assert.ok(await inside('.connectors-popover'), `${where}: the popup is inside the window`);
        assert.ok(await js("(() => { const p = document.querySelector('.connectors-popover').getBoundingClientRect(), c = document.querySelector('.chat-input-bar').getBoundingClientRect(); return p.bottom <= c.top + 1; })()"), `${where}: it sits above the composer`);
        assert.ok(await js("(() => { const p = document.querySelector('.connectors-popover').getBoundingClientRect(), c = document.querySelector('.chat-input-bar').getBoundingClientRect(); return Math.abs(p.left - Math.max(12, c.left)) <= 2 && p.width >= Math.min(c.width, innerWidth - 24) - 2; })()"), `${where}: it is as wide as the composer and lined up with it`);
        assert.equal(await js("(() => { const r = document.querySelector('.connectors-popover-rows'); return r.scrollWidth - r.clientWidth; })()"), 0, `${where}: no sideways scroll`);
        if (size === 'phone') {
          assert.equal(await js("[...document.querySelectorAll('.connectors-popover .connectors-row')].filter(r => r.getBoundingClientRect().height < 44).length"), 0, `${where}: rows are big enough to tap`);
        }
        await js("document.querySelector('.connectors-popover .connectors-row[data-key=\"i-atl2\"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); true");
        await shot(`popup-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
        // Keyboard: the first row has focus, arrows move, Space switches the Work account off for this chat only.
        assert.equal(await js("document.activeElement?.dataset.key"), 'catalog:atlassian', `${where}: focus starts on the first row`);
        await key('ArrowDown'); await key('ArrowDown');
        assert.equal(await js("document.activeElement?.dataset.key"), 'i-atl2');
        await js("document.activeElement.click(); true");   // what Space or Enter does on a button
        await waitFor("document.querySelector('.connectors-row[data-key=\"i-atl2\"]')?.getAttribute('aria-checked') === 'false'");
        for (let i = 0; i < 40 && !lastWrite('POST', /\/api\/sessions\/s1\/integrations$/); i++) await delay(100);
        const posted = lastWrite('POST', /\/api\/sessions\/s1\/integrations$/);
        assert.ok(posted, `${where}: the chat's selection is sent (last writes: ${JSON.stringify(writes.slice(-3).map(w => [w.method, w.path]))})`);
        const sent = JSON.parse(posted.body).enabled_integration_ids;
        writes.splice(writes.indexOf(posted), 1);   // the next look's toggle is judged on its own request
        assert.ok(Array.isArray(sent) && sent.includes('i-atl') && !sent.includes('i-atl2'), `${where}: one account off, the other kept: ${sent}`);
        assert.equal(await js("document.querySelector('.connectors-row[data-key=\"catalog:atlassian\"]').getAttribute('aria-checked')"), 'mixed', `${where}: the product shows some accounts on`);
        assert.equal(await js("document.activeElement?.dataset.key"), 'i-atl2', `${where}: focus stays on the row`);
        await key('Escape');
        await waitFor("!document.querySelector('.connectors-popover') || document.querySelector('.connectors-popover').classList.contains('hidden')");
        assert.equal(await js("document.activeElement?.id"), 'overflow-plus-btn', `${where}: Escape puts focus back on +`);
      }
    }

    // -- a connector's own row in the + menu opens the list at that connector, and its frame shows which one ---------------------
    const mouse = require('./mouse-press.cjs')({ js, win, delay });
    win.setContentSize(1440, 900); await delay(400);   // the desktop's + menu has these rows; the phone's has one "Connectors"
    await openChat();
    await js("document.body.click(); true");
    await mouse.press("document.querySelector('#overflow-plus-btn')", 'the + button');
    const own = "[...document.querySelectorAll('#overflow-menu .chat-plus-connector')].filter(n => n.getClientRects().length).at(-1)";
    await waitFor(`!!${own}`); await delay(350);
    const wantedKey = await js(`${own}.dataset.key`);
    await mouse.press(own, "a connector's row in the + menu");
    await waitFor(`document.activeElement?.matches('.connectors-popover .connectors-row') && document.activeElement.dataset.key === ${JSON.stringify(wantedKey)}`);
    await mouse.framed('the connector the list was opened for');
    await key('Escape');
    win.setContentSize(390, 844); await delay(400);

    // -- a new account is off in chats that use every connector until it is turned on (review S2) -------------------------------
    demoState.connectorOptIn = true;
    await js("import('/static/js/api.js').then(m => m.clearSharedReads?.()); true");
    await openChat();
    await openPopup();
    assert.equal(await js("document.querySelector('.connectors-row[data-key=\"i-atl2\"]').getAttribute('aria-checked')"), 'false', 'the new account is off here');
    assert.equal(await text('.connectors-row[data-key="i-atl2"] small'), 'Off until you turn it on');
    assert.equal(await js("document.querySelector('.connectors-row[data-key=\"catalog:atlassian\"]').getAttribute('aria-checked')"), 'mixed');
    await js("document.querySelector('.connectors-row[data-key=\"i-atl2\"]').click(); true");
    for (let i = 0; i < 40 && !lastWrite('POST', /\/api\/sessions\/s1\/integrations$/); i++) await delay(100);
    const chosen = JSON.parse(lastWrite('POST', /\/api\/sessions\/s1\/integrations$/).body).enabled_integration_ids;
    assert.ok(Array.isArray(chosen) && chosen.includes('i-atl2') && chosen.includes('i-atl'), `turning it on here chooses it explicitly: ${chosen}`);
    await key('Escape');
    delete demoState.connectorOptIn;

    // -- the live strip -------------------------------------------------------------------------------------------------------
    win.setContentSize(1440, 900); await delay(300);
    const live = await js(`import('/static/js/chatConnectorChips.js').then(m => {
      const strip = m.liveConnectorChips(); document.body.append(strip.node);
      const chip = { product: 'atlassian', name: 'Atlassian', mark: 'atlassian', color: '#0052CC', account: 'Northwind', action: 'Created jira issue' };
      const steps = [{ phase: 'started', id: 'c1', name: 'mcp__Atlassian__createJiraIssue', summary: 'LAUNCH', at: 1, connector: chip },
                     { phase: 'started', id: 'c2', name: 'Read', summary: 'a.txt', at: 2 }];
      strip.update(steps);
      const before = [strip.node.hidden, strip.node.querySelectorAll('.connector-chip').length, strip.node.querySelector('.connector-chip').classList.contains('is-running')];
      strip.update([...steps, { phase: 'finished', id: 'c1', name: 'mcp__Atlassian__createJiraIssue', ok: false, output: 'Not run', at: 3 }]);
      const after = [strip.node.querySelector('.connector-chip').classList.contains('is-error'), strip.node.querySelector('.connector-chip-text').textContent];
      strip.node.remove(); return [...before, ...after]; })`);
    assert.deepEqual(live, [false, 1, true, true, 'AtlassianNorthwindCreated jira issue'], 'a live connector step is a chip; a plain tool is not; it is marked when it fails');

    // -- Settings > Connectors: add and rename an account ----------------------------------------------------------------------
    demoState.botsLive = true;
    demoState.isAdmin = true;
    await js(`window.__acctOpened = []; window.open = url => { window.__acctOpened.push('window:' + url); return null; };
      window.__acctHadJarvis = !!window.jarvis; window.jarvis = window.jarvis || {}; window.__acctBrowser = window.jarvis.browser;
      window.jarvis.browser = { ...(window.jarvis.browser || {}), openExternal: async url => { window.__acctOpened.push(String(url)); return { ok: true }; } }; true`);
    await js("fetch('/api/bots/connections').then(r => r.json())");
    const store = demoState.botsConnections;
    store.servers.push({ id: 'c-docs', name: 'docs', transport: 'http', url: 'https://mcp.docs.test/mcp', command: '', args: [], headers: { 'X-Api-Key': 'first-key' }, env: {}, oauth: null,
      enabled: true, call_timeout_minutes: 10, result_budget: 8000, status: { state: 'working', tools: 4, checked_at: 1, error: null } });
    store.servers.push({ id: 'c-board', name: 'Board', transport: 'http', url: 'https://mcp.board.test/mcp', command: '', args: [], headers: {}, env: {}, oauth: null,
      auth: 'oauth', signedIn: true, enabled: true, call_timeout_minutes: 10, result_budget: 8000, status: { state: 'working', tools: 3, checked_at: 1, error: null } });
    store.servers.push({ id: 'c-local', name: 'localcmd', transport: 'stdio', url: '', command: 'npx', args: ['-y', 'some-server'], headers: {}, env: {}, oauth: null,
      enabled: false, call_timeout_minutes: 10, result_budget: 8000, status: null });
    const openPage = async () => {
      await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('connections'))");
      await waitFor("document.querySelector('.set-page')?.dataset.page === 'connections' && !!document.querySelector('.bots-conn [data-server=docs] [data-act=add-account]')", 15000);
    };
    await look('night');
    await openPage();
    await click('[data-server=docs] [data-act=add-account]');
    await waitFor("!!document.querySelector('.bots-conn-accountform[data-server=docs] [data-field=account-label]')");
    await click('.bots-conn-accountform [data-act=account-save]');
    assert.match(await text('.bots-conn-accountform .bots-conn-status.error'), /Name the account/);
    await fill('[data-field=account-label]', 'Work');
    await click('.bots-conn-accountform [data-act=account-save]');
    assert.match(await text('.bots-conn-accountform .bots-conn-status.error'), /token/);
    assert.equal(await js("document.querySelector('[data-field=account-token]').type"), 'password', 'the token box is masked');
    assert.equal(await js("document.querySelector('[data-field=account-token]').autocomplete"), 'new-password');
    assert.match(await text('.bots-conn-accountform'), /same tool settings as Account 1: anything Off there is Off here too/, 'the form says the tool settings carry over');
    assert.match(await text('.bots-conn-accountform'), /off in your chats until you turn it on/, 'and that it starts off in chats');
    await fill('[data-field=account-token]', SECRET);
    await shot('page-add-desktop-night');
    const before = writes.filter(w => /\/api\/mcp-connectors\/c-docs\/accounts$/.test(w.path)).length;
    await click('.bots-conn-accountform [data-act=account-save]');
    await waitFor("[...document.querySelectorAll('.bots-conn .bots-row-title')].some(n => n.textContent === 'docs - Work')");
    assert.equal(writes.filter(w => /\/api\/mcp-connectors\/c-docs\/accounts$/.test(w.path)).length, before + 1, 'sent once, when the form is right');
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/mcp-connectors\/c-docs\/accounts$/).body), { label: 'Work', token: SECRET });
    assert.ok(await js("[...document.querySelectorAll('.bots-conn .bots-row-title')].some(n => n.textContent === 'docs - Account 1')"), 'the first account is named Account 1 once there are two');
    assert.ok(!await has('[data-server=docs] [data-act=everywhere]') && await has('[data-server=docs-Work] [data-act=everywhere]'), 'only the new account offers Use in every chat');
    await click('[data-server=docs-Work] [data-act=everywhere]');
    await waitFor("!document.querySelector('[data-server=docs-Work] [data-act=everywhere]')");
    assert.ok(lastWrite('POST', /\/api\/mcp-connectors\/[^/]+\/everywhere$/), 'Use in every chat is sent');
    assert.ok(!await has('[data-server=localcmd] [data-act=add-account]'), 'a local command has no Add account');
    await noSecret('after adding an account');
    // Rename: only the name is sent.
    await click('[data-server=docs-Work] [data-act=rename-account]');
    await waitFor("document.querySelector('[data-field=account-label]')?.value === 'Work'");
    assert.ok(!await has('[data-field=account-token]'), 'renaming never asks for the token');
    await fill('[data-field=account-label]', 'Work');
    await click('.bots-conn-accountform [data-act=account-rename-save]');
    await waitFor("[...document.querySelectorAll('.bots-conn .bots-row-title')].some(n => n.textContent === 'docs - Work')");
    assert.deepEqual(JSON.parse(lastWrite('PUT', /\/api\/mcp-connectors\/[^/]+\/account$/).body), { label: 'Work' });
    // An OAuth connector's new account signs in in the system browser.
    await click('[data-server=Board] [data-act=add-account]');
    await waitFor("!!document.querySelector('.bots-conn-accountform[data-server=Board]')");
    assert.ok(!await has('[data-field=account-token]'), 'an OAuth account has no token box');
    await fill('[data-field=account-label]', 'Northwind');
    await click('.bots-conn-accountform [data-act=account-save]');
    await waitFor("window.__acctOpened.some(u => /^https:\\/\\/auth\\.[0-9a-f]+\\.test\\/authorize/.test(u))");
    assert.ok(!await js("window.__acctOpened.some(u => u.startsWith('window:'))"), 'never inside the app');
    // Both looks, both widths.
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 800]]) {
      for (const mode of ['night', 'default']) {
        win.setContentSize(width, height); await look(mode); await delay(300);
        await openPage();
        await click('[data-server=docs] [data-act=add-account]');
        await waitFor("!!document.querySelector('.bots-conn-accountform[data-server=docs]')");
        await js("document.querySelector('.bots-conn-accountform').scrollIntoView({ block: 'center' }); true");
        await delay(300);
        const where = `${size} ${mode === 'default' ? 'parchment' : 'night'}`;
        const sideways = await js("(() => { const h = document.querySelector('.bots-settings-host'); return h ? h.scrollWidth - h.clientWidth : 0; })()");
        assert.ok(sideways <= 1, `${where}: no sideways scroll (${sideways}px)`);
        const out = await js(`[...document.querySelectorAll('.bots-conn-accountform input, .bots-conn-accountform .bots-btn, [data-act=add-account], [data-act=rename-account]')].filter(n => {
          const r = n.getBoundingClientRect(), host = (document.querySelector('.bots-settings-host') || document.body).getBoundingClientRect(); return r.width && (r.left < host.left - 1 || r.right > host.right + 1); }).length`);
        assert.equal(out, 0, `${where}: the account form and buttons are inside the page`);
        await shot(`page-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
        await click('.bots-conn-accountform .bots-btn:not([data-act])');   // Cancel
      }
    }
    await noSecret('at the end');
  } finally {
    win.setContentSize(1440, 900);
    await look('night').catch(() => {});
    await js('(() => { if (window.__acctHadJarvis) window.jarvis.browser = window.__acctBrowser; else delete window.jarvis; return true; })()').catch(() => {});
    await js("document.querySelector(\".settings-titlebar-btn[title='Close']\")?.click(); true").catch(() => {});
    delete demoState.connectorAccounts; delete demoState.isAdmin;
    await restore();
  }
};
