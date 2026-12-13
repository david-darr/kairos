// The Access form and the opt-in email read tools (Email Reader build spec, 2026-11-16): reading the inbox is on only by
// name, a stored tool list is never widened to "*" by a save, and "*" plus a read tool never drops a tool silently.
// Run: node scripts/test_email_reader_grants.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const tool = (name, effect, extra = {}) => ({ name, effect, state: 'on', reason: '', available: true, ...extra });
const emailApp = (tools) => ({ id: 'email', name: 'Email', kind: 'native', available: true, scope: 'write', accounts: [], tools });
const access = (apps, connectorTools, scopes = { email: 'write' }) => ({
  revision: 1, mode: 'explicit', apps, native: [],
  grants: { tool_scope: { allow: [], deny: [] }, connector_scopes: scopes, integration_ids: null, connector_tools: connectorTools },
});

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'botsGrantsModel.js')).href);
  const tools = [tool('list_email_accounts', 'read'), tool('send_email', 'write'),
    tool('list_email', 'read', { opt_in: true }), tool('read_email', 'read', { opt_in: true })];

  // "*" never includes the read tools; a saved "*" stays "*".
  let a = access([emailApp(tools)], { email: { tools: '*' } });
  let form = M.formFrom(a);
  assert.deepEqual(form.apps.email.extra, []);
  assert.equal(M.buildPayload(a, form).connector_tools.email.tools, '*');

  // Ticking one read tool under "*" names every ordinary tool (an unavailable one too) plus the read tool.
  const offSend = tools.map(t => (t.name === 'send_email' ? { ...t, available: false } : t));
  a = access([emailApp(offSend)], { email: { tools: '*' } });
  form = M.withOptIn(M.formFrom(a), 'email', 'read_email', true);
  assert.deepEqual(M.buildPayload(a, form).connector_tools.email.tools, ['list_email_accounts', 'read_email', 'send_email']);

  // A stored list is kept exactly, even when it happens to cover every available tool (review finding 3).
  a = access([emailApp(offSend)], { email: { tools: ['list_email_accounts'] } });
  form = M.formFrom(a);
  assert.equal(form.apps.email.all, false);
  assert.deepEqual(M.buildPayload(a, form).connector_tools.email.tools, ['list_email_accounts']);

  // Adding and removing a read tool touches only that name.
  form = M.withOptIn(form, 'email', 'list_email', true);
  assert.deepEqual(M.buildPayload(a, form).connector_tools.email.tools, ['list_email', 'list_email_accounts']);
  form = M.withOptIn(M.formFrom(access([emailApp(offSend)], { email: { tools: ['list_email', 'list_email_accounts'] } })), 'email', 'list_email', false);
  assert.deepEqual(M.buildPayload(a, form).connector_tools.email.tools, ['list_email_accounts']);

  // The ordinary "Choose tools" list never counts the read tools.
  assert.deepEqual(M.regularNames(emailApp(tools)), ['list_email_accounts', 'send_email']);
  console.log('test_email_reader_grants.cjs: ok');
})().catch(error => { console.error(error); process.exit(1); });
