// Settings > Connections: the tool-server and catalog rows the old Integrations page was checked for (2026-11-17). This was an inline block
// inside the full ui-smoke; it now also runs alone: node scripts/run-electron-test.cjs ui-smoke --settings-integrations-only.
//   shared = true: the bots half is live (demoState.botsLive) and serves the SAME tool-server records as /api/integrations, as the real
//   backend does (one store, two endpoints), so each server is ONE row, a bots row. shared = false: the bots half is not answering, so the
//   integrations half shows the servers itself (its fallback), which is the state the full ui-smoke is in at this point.
const assert = require('node:assert/strict');

// The demo's /api/integrations lists Notion, Sentry and Local files. Give the bots store the same records (same ids), so /api/bots/mcp
// and /api/integrations agree. Any GET of /api/bots/connections makes the store first.
async function seedSharedServers({ js, demoState }) {
  await js("fetch('/api/bots/connections').then(r => r.json())");
  const now = Date.now() / 1000;
  const common = { headers: {}, env: {}, oauth: null, call_timeout_minutes: 10, result_budget: 8000, enabled: true };
  demoState.botsConnections.servers = [
    { ...common, id: 'i-notion', name: 'Notion', transport: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth', signedIn: true, status: { state: 'working', tools: 12, checked_at: now - 300, error: null } },
    { ...common, id: 'i-sentry', name: 'Sentry', transport: 'http', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', signedIn: false, status: { state: 'signed_out', tools: null, checked_at: now - 300, error: null } },
    { ...common, id: 'i-local', name: 'Local files', transport: 'stdio', command: 'npx', args: [], auth: 'none', signedIn: false, status: { state: 'down', tools: null, checked_at: now - 60, error: 'FileNotFoundError: npx' } },
  ];
}

async function run({ js, waitFor, capture, overflow, label = 'desktop', shared = false }) {
  // Run alone, it opens Settings itself. Inside the full ui-smoke, Connections is already open (on the phone, as the full-screen page):
  // opening the desktop window over it would leave the phone page's top bar orphaned for every check after this one.
  if (!await js("!!document.querySelector('.set-page[data-page=connections]')")) {
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('connections'))");
  }
  await waitFor("!!document.querySelector('.mcp-catalog')");
  await waitFor(shared ? "!!document.querySelector('[data-server=Notion]')" : "!!document.querySelector('[data-integration=Notion]')");
  await js("document.querySelector('.mcp-catalog').open = true");
  const text = selector => js(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
  const inCatalog = id => `.mcp-catalog [data-server=${id}]`;
  assert.ok(await js(`[...document.querySelectorAll('${inCatalog('deepwiki')} button')].some(b => b.textContent === 'Add')`), label + ' a no-sign-in server offers Add');
  assert.ok(await js(`[...document.querySelectorAll('${inCatalog('linear')} button')].some(b => b.textContent === 'Add and sign in')`), label + ' an OAuth server offers Add and sign in');
  if (shared) {
    // One row per server, with the bots half's own status and actions; nothing is listed twice.
    for (const name of ['Notion', 'Sentry', 'Local files']) assert.equal(await js(`document.querySelectorAll('.bots-conn-item[data-server="${name}"]').length`), 1, label + ` ${name} is one row`);
    assert.equal(await js("document.querySelectorAll('.integration-row[data-kind=mcp_server]').length"), 0, label + ' no second copy under Your integrations');
    assert.ok((await text('.bots-conn-item[data-server=Notion]')).includes('Signed in') && !!(await js("document.querySelector('.bots-conn-item[data-server=Notion] [data-act=sign-out]')")), label + ' a signed-in server shows it and offers Sign out');
    assert.ok((await text('.bots-conn-item[data-server=Sentry]')).includes('Signed out') && !(await js("document.querySelector('.bots-conn-item[data-server=Sentry] [data-act=sign-out]')")), label + ' a signed-out server offers Sign in only');
  } else {
    const rowText = (name) => js(`document.querySelector('.integration-row[data-integration="${name}"]')?.textContent || ''`);
    assert.ok((await rowText('Notion')).includes('Signed in') && (await rowText('Notion')).includes('Sign out'), label + ' a signed-in server shows it and offers Sign out');
    assert.ok((await rowText('Sentry')).includes('Needs sign-in') && !(await rowText('Sentry')).includes('Sign out'), label + ' a signed-out server offers Sign in only');
  }
  assert.ok((await text(inCatalog('context7'))).includes('Added'), label + ' an added server is marked');
  await js("{ const s = document.querySelector('.mcp-catalog-search'); s.value = 'linear'; s.dispatchEvent(new Event('input')); }");
  assert.equal(await js("document.querySelectorAll('.mcp-catalog-row').length"), 1, label + ' catalog search filters');
  assert.deepEqual(await overflow(), [], label + ' integrations overflow');
  await capture(label + '-mcp-catalog');
}

module.exports = { run, seedSharedServers };
