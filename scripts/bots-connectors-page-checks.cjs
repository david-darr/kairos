// Settings > Connectors (feat/connectors-page, 2026-12-02), in the renderer against the Bots fixtures
// (scripts/fixtures/bots-connections-backend.cjs answers /api/bots/* and /api/mcp-connectors/*).
// Run: node scripts/run-electron-test.cjs ui-smoke --bots-connectors-page-only (and --bots-only, and the full run).
// Covers: the page is "Connectors" and the old Channels id opens it with Messaging on it; a connector's tools open with
// reads Allowed and the rest Ask, a mode change sends exactly that tool's mode, and Refresh tools re-reads them; "Add
// custom connector" refuses an empty name and a plain-http address, keeps the token in a password box, sends it once and
// never shows it again, and an OAuth one opens its sign-in in the system browser; the import shows a local command
// whole and will not send it until its own box is ticked, then sends the exact line as confirmation; a sign-in that
// fails after the browser step (a server that never answers, Atlassian 2026-12-02) says so on the page instead of waiting;
// "Through your Claude sign-in" lists Claude's own connectors with Connected or Needs authentication and the /mcp hint
// (only on a click); and the page fits,
// in Night and Parchment, at desktop and phone widths, with screenshots of each.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

const SECRET = 'tok-SECRET-CONNECTOR-CHECK-7731';
const COMMAND = 'npx -y @modelcontextprotocol/server-filesystem "C:\\Users\\Someone\\My Documents"';

module.exports = async ({ js, waitFor, delay, win, capture, writes, demoState, base }) => {
  const has = selector => js(`!!document.querySelector(${JSON.stringify(selector)})`);
  const count = selector => js(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const text = selector => js(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
  const click = selector => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error('missing ' + ${JSON.stringify(selector)}); n.click(); return true; })()`);
  const fill = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error('missing ' + ${JSON.stringify(selector)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const lastWrite = (method, pattern) => [...writes].reverse().find(w => w.method === method && pattern.test(w.path));
  const open = section => js(`import('/static/js/views/settings.js').then(m => m.openSettingsWindow(${JSON.stringify(section)}))`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`);
  const ready = () => waitFor("document.querySelector('.set-page')?.dataset.page === 'connections' && !!document.querySelector('.bots-conn [data-server=docs]') && !!document.querySelector('.conn-messaging .channel-list')", 15000);
  const noSecret = async label => {
    const dom = await js('document.body.innerText + document.body.innerHTML + [...document.querySelectorAll("input,textarea")].map(n => n.value).join(" ")');
    assert.ok(!dom.includes(SECRET), `${label}: the page holds no token`);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsConnections: undefined });
  try {
    demoState.botsLive = true;
    demoState.isAdmin = true;
    demoState.modelAccounts = true;   // a second Claude sign-in, Work (feat/model-accounts' fixture)
    delete demoState.signIns;
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await look('night');
    await js(`window.__connOpened = []; window.open = url => { window.__connOpened.push('window:' + url); return null; };
      window.__connHadJarvis = !!window.jarvis; window.jarvis = window.jarvis || {}; window.__connBrowser = window.jarvis.browser;
      window.jarvis.browser = { ...(window.jarvis.browser || {}), openExternal: async url => { window.__connOpened.push(String(url)); return { ok: true }; } }; true`);
    // Seed: one working connector, and what the import finds (a local command and a remote address).
    await js("fetch('/api/bots/connections').then(r => r.json())");
    const store = demoState.botsConnections;
    store.servers.push({ id: 'c-docs', name: 'docs', transport: 'http', url: 'https://mcp.docs.test/mcp', command: '', args: [], headers: {}, env: {}, oauth: null,
      enabled: true, call_timeout_minutes: 10, result_budget: 8000, status: { state: 'working', tools: 4, checked_at: 1, error: null } });
    store.servers.push({ id: 'abcdef123456', name: 'atlas', transport: 'http', url: 'https://mcp.atlas.test/v2/mcp', command: '', args: [], headers: {}, env: {}, oauth: null,
      auth: 'oauth', enabled: true, call_timeout_minutes: 10, result_budget: 8000, status: null,
      signIn: { signed_in: false, pending: false, error: 'the sign-in finished, but mcp.atlas.test did not answer at https://mcp.atlas.test/v2/mcp within 20 seconds.' } });
    store.claudeList = { available: true, error: '', connectors: [
      { name: 'claude.ai Gmail', host: 'gmail.mcp.claude.com', local: false, kind: 'claude.ai', state: 'connected', status: 'Connected' },
      { name: 'claude.ai Slack', host: 'mcp.slack.com', local: false, kind: 'claude.ai', state: 'needs_auth', status: 'Needs authentication' }] };
    store.scan = { mcp: [
      { tool: 'Claude Desktop', name: 'files', status: 'ready', reason: '', gaps: [], warnings: [], summary: 'npx', transport: 'stdio', command_line: COMMAND },
      { tool: 'Claude Code', name: 'wiki', status: 'ready', reason: '', gaps: [], warnings: [], summary: 'wiki.example.test', transport: 'http', url: 'https://wiki.example.test/mcp' }],
      skills: [], limited: false, skills_available: false, skills_note: '', skills_limited: false };

    // -- The page, and the old Channels id ------------------------------------------------------------------------------------
    await open('channels');
    await ready();
    assert.equal(await text('.set-title'), 'Connectors');
    assert.equal(await js("document.querySelector('.settings-nav-item.active')?.dataset.section"), 'connections', 'the old Channels id lands on Connectors');
    assert.ok(!await has('.settings-nav-item[data-section=channels]'), 'no second page for the channels');
    // The list is drawn before its rows arrive (connectorsMessaging.js loads the channels after it), so wait for them (2026-12-19:
    // a loaded full run read the list empty once).
    await waitFor("document.querySelectorAll('.conn-messaging .channel-row').length >= 1", 5000).catch(() => {});
    assert.ok(await count('.conn-messaging .channel-row') >= 1, 'Messaging lists the channels on the same page');
    assert.match(await text('.conn-messaging-actions'), /Add a channel/, 'with its own Add a channel');

    // -- A connector's tools and their modes ---------------------------------------------------------------------------------
    await click('[data-server=docs] [data-act=tools]');
    await waitFor("document.querySelectorAll('[data-tools=docs] [data-tool]').length === 4");
    assert.deepEqual(await js("Object.fromEntries([...document.querySelectorAll('[data-tools=docs] [data-tool]')].map(n => [n.dataset.tool, n.dataset.mode]))"),
      { search_items: 'allow', get_item: 'allow', create_item: 'ask', delete_item: 'ask' }, 'reads are Allowed, the rest Ask');
    assert.deepEqual(await js("[...document.querySelectorAll('[data-tool=delete_item] [role=radio]')].map(n => n.textContent)"), ['Allowed', 'Ask', 'Off']);
    await click('[data-tool=delete_item] [role=radio][data-value=off]');
    await waitFor("document.querySelector('[data-tool=delete_item]')?.dataset.mode === 'off'");
    assert.deepEqual(JSON.parse(lastWrite('PUT', /\/api\/mcp-connectors\/c-docs\/tools$/).body), { modes: { delete_item: 'off' } }, 'one tool, one mode');
    await click('[data-tools=docs] [data-act=refresh-tools]');
    await waitFor("!!document.querySelector('[data-tools=docs] [data-tool=delete_item][data-mode=off]') && !document.querySelector('[data-tools=docs] [data-act=refresh-tools]').disabled");
    assert.ok(lastWrite('POST', /\/api\/mcp-connectors\/c-docs\/refresh$/), 'Refresh tools asks the server again');
    await capture?.('connectors-tools-desktop-night');

    // -- A sign-in that fails after the browser step says so ------------------------------------------------------------------
    await click('[data-server=atlas] [data-act=sign-in]');
    await waitFor("/Signing in did not finish: the sign-in finished, but mcp.atlas.test did not answer/.test(document.querySelector('.bots-conn-status.error')?.textContent || '')", 15000);
    assert.ok(!/Waiting for you to finish signing in/.test(await text('.bots-conn')), 'the wait line is gone once it failed');

    // -- Connectors through Claude's own sign-in, only on a click --------------------------------------------------------------
    assert.equal(store.claudeChecks || 0, 0, 'opening the page does not start Claude Code');
    await waitFor("!!document.querySelector('[data-field=claude-sign-in]')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-field=claude-sign-in] option')].map(o => o.textContent)"), ['Personal (default)', 'Work'],
      "the profile's Claude sign-ins, the default first");
    await click('[data-act=check-claude]');
    await waitFor("document.querySelectorAll('[data-claude-connector]').length === 2");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/mcp-connectors\/claude\/check$/).body), { sign_in: 'first' });
    await js("(() => { const p = document.querySelector('[data-field=claude-sign-in]'); p.value = p.options[1].value; p.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await click('[data-act=check-claude]');
    await waitFor("document.querySelectorAll('[data-claude-connector]').length === 2");
    assert.notEqual(JSON.parse(lastWrite('POST', /\/api\/mcp-connectors\/claude\/check$/).body).sign_in, 'first', 'the chosen sign-in is the one listed');
    assert.match(await text('[data-claude-connector="claude.ai Gmail"]'), /Connected/);
    assert.match(await text('[data-claude-connector="claude.ai Slack"]'), /Needs authentication/);
    assert.match(await text('[data-claude-connector="claude.ai Slack"]'), /\/mcp/, 'with the hint to sign in from Claude Code');
    assert.match(await text('.conn-claude-card'), /type \/mcp/);
    await capture?.('connectors-claude-desktop-night');

    // -- Add custom connector ------------------------------------------------------------------------------------------------
    await click('[data-act=add-custom]');
    await waitFor("!!document.querySelector('.conn-custom [data-field=custom-url]')");
    await click('[data-act=save-custom]');
    assert.match(await text('.conn-custom .bots-conn-status.error'), /Give the connector a name/);
    await fill('[data-field=custom-name]', 'Team Wiki');
    await fill('[data-field=custom-url]', 'http://wiki.example.test/mcp');
    await click('[data-act=save-custom]');
    assert.match(await text('.conn-custom .bots-conn-status.error'), /must start with https/);
    const before = writes.filter(w => /\/api\/mcp-connectors\/custom$/.test(w.path)).length;
    await fill('[data-field=custom-url]', 'https://wiki.example.test/mcp');
    await click('.conn-custom [role=radio][data-value=token]');
    await waitFor("!!document.querySelector('[data-field=custom-token]')");
    assert.equal(await js("document.querySelector('[data-field=custom-token]').type"), 'password', 'the token box is masked');
    assert.equal(await js("document.querySelector('[data-field=custom-token]').autocomplete"), 'new-password', 'and never filled in by the browser');
    await click('[data-act=save-custom]');
    assert.match(await text('.conn-custom .bots-conn-status.error'), /Paste the token/);
    await fill('[data-field=custom-token]', SECRET);
    await capture?.('connectors-custom-desktop-night');
    await click('[data-act=save-custom]');
    await waitFor("!!document.querySelector('[data-server=\"Team Wiki\"]') && !document.querySelector('.conn-custom')");
    assert.equal(writes.filter(w => /\/api\/mcp-connectors\/custom$/.test(w.path)).length, before + 1, 'one request, only once the form is right');
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/mcp-connectors\/custom$/).body), { name: 'Team Wiki', url: 'https://wiki.example.test/mcp', auth: 'token', token: SECRET });
    await noSecret('after saving a token');
    // An OAuth one opens its sign-in in the system browser, never inside the app.
    await click('[data-act=add-custom]');
    await waitFor("!!document.querySelector('.conn-custom')");
    await fill('[data-field=custom-name]', 'Board');
    await fill('[data-field=custom-url]', 'https://board.example.test/mcp');
    await click('[data-act=save-custom]');
    await waitFor("!!document.querySelector('[data-server=Board]')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/mcp-connectors\/custom$/).body), { name: 'Board', url: 'https://board.example.test/mcp', auth: 'oauth' });
    assert.ok((await js('window.__connOpened')).some(u => /^https:\/\/auth\.[^/]+\.test\/authorize/.test(u)), 'the sign-in page opened in the system browser');
    assert.match(await text('.bots-conn'), /Finish signing in to Board/);

    // -- Import: a local command is shown whole and needs its own OK ----------------------------------------------------------
    await click('[data-act=scan]');
    await waitFor("document.querySelectorAll('[data-import]').length === 2");
    assert.equal(await text('[data-command="Claude Desktop::files"] code'), COMMAND, 'the whole command, as it would run');
    assert.match(await text('[data-import="Claude Code::wiki"]'), /https:\/\/wiki\.example\.test\/mcp/, 'a remote one shows its address');
    await js("document.querySelector('[data-import=\"Claude Desktop::files\"] input').click()");
    const applied = writes.filter(w => /\/setup-import$/.test(w.path) && w.method === 'POST').length;
    await click('[data-act=apply-import]');
    await waitFor("/Read and confirm the command of files/.test(document.querySelector('.bots-conn-status.error')?.textContent || '')");
    assert.equal(writes.filter(w => /\/setup-import$/.test(w.path) && w.method === 'POST').length, applied, 'nothing is sent before the command is confirmed');
    await js("document.querySelector('[data-command=\"Claude Desktop::files\"] input').click()");
    await capture?.('connectors-import-desktop-night');
    await click('[data-act=apply-import]');
    await waitFor("!!document.querySelector('[data-server=files]')");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/setup-import$/).body),
      { mcp: [{ tool: 'Claude Desktop', name: 'files' }], skills: [], confirm: [{ tool: 'Claude Desktop', name: 'files', command_line: COMMAND }] });
    assert.equal(await js("document.querySelector('[data-server=files] [role=switch]').getAttribute('aria-checked')"), 'false', 'an imported command comes in off');

    // -- Both looks, desktop and phone widths ---------------------------------------------------------------------------------
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 800]]) {
      for (const mode of ['night', 'default']) {
        win.setContentSize(width, height);
        await look(mode);
        await delay(300);
        await open('connections');
        await ready();
        if (!await has('[data-tools=docs]')) await click('[data-server=docs] [data-act=tools]');
        await waitFor("document.querySelectorAll('[data-tools=docs] [data-tool]').length === 4");
        await delay(500);
        const where = `${size} ${mode === 'default' ? 'parchment' : 'night'}`;
        const sideways = await js("(() => { const h = document.querySelector('.bots-settings-host'); return h.scrollWidth - h.clientWidth; })()");
        assert.ok(sideways <= 1, `${where}: no sideways scroll (${sideways}px)`);
        const off = await js(`[...document.querySelectorAll('[data-tools=docs] [role=radio], [data-act=add-custom], .conn-messaging .channel-row')].filter(n => {
          const r = n.getBoundingClientRect(), host = document.querySelector('.bots-settings-host').getBoundingClientRect(); return r.width && (r.left < host.left - 1 || r.right > host.right + 1); }).length`);
        assert.equal(off, 0, `${where}: every mode button, Add custom connector and each channel are inside the page`);
        if (size === 'phone') {
          const short = await js("[...document.querySelectorAll('[data-tools=docs] [role=radio]')].filter(n => n.getBoundingClientRect().height < 44).length");
          assert.equal(short, 0, `${where}: the mode buttons are big enough to tap`);
        }
        assert.ok(await js("(() => { const c = getComputedStyle(document.querySelector('[data-tool=search_items] .conn-tool-name')).color; return c && c !== 'rgba(0, 0, 0, 0)'; })()"), `${where}: tool names are drawn`);
        await js("document.querySelector('[data-tools=docs]').scrollIntoView({ block: 'center' })");
        await capture?.(`connectors-page-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
        await js("document.querySelector('.conn-messaging').scrollIntoView({ block: 'start' })");
        await capture?.(`connectors-messaging-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
      }
    }
    await noSecret('at the end');
  } finally {
    win.setContentSize(1440, 900);
    await look('night').catch(() => {});
    await js('(() => { if (window.__connHadJarvis) window.jarvis.browser = window.__connBrowser; else delete window.jarvis; return true; })()').catch(() => {});
    await js("document.querySelector(\".settings-titlebar-btn[title='Close']\")?.click(); true").catch(() => {});
    delete demoState.isAdmin;
    delete demoState.modelAccounts; delete demoState.signIns; delete demoState.signInDefaults; delete demoState.setupConnections; delete demoState.signInNext;
    await restore();
  }
};
