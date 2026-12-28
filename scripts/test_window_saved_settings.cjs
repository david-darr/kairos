// A settings page that could not read what is saved never offers to save over it, and no press stays stuck or silent. The real pages of static/js over small-page.cjs; the server faked; every write kept as it went over the wire.
// Run: node scripts/test_window_saved_settings.cjs      ONLY="part of a name" runs those cases
const assert = require('node:assert/strict');
const page = require('./small-page.cjs');
const { load, host, serve, sent, settle, gone, type, choose, press, button, labelled, field, alerts, test } = page;

const refused = () => new Error('500: Internal Server Error');
const FAILS = [['no connection', gone], ['a server fault', refused]];
const writes = path => sent.filter(w => w.path === path);
const waitFor = async (what, ready) => { for (let i = 0; i < 400; i += 1) { const found = ready(); if (found) return found; await settle(2); } throw new Error(`never came: ${what}`); };

// -- Bots settings (botsSettingsPage.js) ------------------------------------------------------------------------------------
const DEFAULTS = { role: 'Keep the books', soul: 'Short answers.', thread_limit: 5, routines: [{ name: 'Morning', prompt: 'Look' }] };
const BUDGET = { spent_usd: 3, monthly_usd: 20, warn_percent: 80 };
async function botsSettings(view, answers) {
  serve((path, method, body) => {
    const own = answers(path, method, body);
    if (own !== undefined) return own;
    if (path === '/api/auth/status') return { username: 'sam' };
    if (path.startsWith('/api/bot-usage/budget')) return BUDGET;
    if (path.startsWith('/api/bot-usage/summary')) return { groups: [{ key: 'mara', label: 'Mara', cost_usd: 3 }] };
    if (path === '/api/bot-usage/prices') return { as_of: '2026-12-01', prices_override: {} };
    if (path === '/api/bot-usage/housekeeping') return { event_retention_days: 90, event_size_cap_mb: 2000 };
    if (path === '/api/agents') return [{ id: 'mara', name: 'Mara' }];
    return new Error('404: Not Found');
  });
  const root = host();
  (await load('botsSettingsPage.js')).mountBotsSettings(root, { view });
  await waitFor('the page', () => !root.textContent.includes('Loading…'));
  await settle();
  return root;
}
for (const [why, fail] of FAILS) test(`Bots settings: with ${why}, thread concurrency cannot replace the saved defaults`, async () => {
  const root = await botsSettings('bots', path => (path === '/api/agents/defaults' ? fail() : undefined));
  const box = field('Thread concurrency');
  assert.ok(box.disabled, 'the field waits for what is saved');
  assert.ok(root.textContent.includes('Thread concurrency could not load. Try again in a moment.'), root.textContent);
  choose(box, '7'); await settle();
  assert.deepEqual(writes('/api/agents/defaults'), []);
});
test('Bots settings: thread concurrency keeps the other defaults', async () => {
  await botsSettings('bots', (path, method, body) => (path === '/api/agents/defaults' ? (method === 'PUT' ? body : { defaults: DEFAULTS }) : undefined));
  choose(field('Thread concurrency'), '7'); await settle();
  assert.deepEqual(writes('/api/agents/defaults')[0].body, { defaults: { ...DEFAULTS, thread_limit: 7 } });
});
for (const [why, fail] of FAILS) test(`Bots settings, Usage: with ${why}, housekeeping is not saved from numbers nobody chose`, async () => {
  const root = await botsSettings('usage', path => (path === '/api/bot-usage/housekeeping' ? fail() : undefined));
  assert.ok(root.textContent.includes('Housekeeping could not load. Try again in a moment.'), root.textContent);
  const save = button(root, 'Save housekeeping');
  if (save) { await press(save); await settle(); }
  assert.deepEqual(writes('/api/bot-usage/housekeeping'), []);
});
test('Bots settings, Usage: a list of bots or prices that could not load is said, never shown as nothing', async () => {
  const root = await botsSettings('usage', path => (path.startsWith('/api/bot-usage/summary') || path === '/api/bot-usage/prices' ? refused() : undefined));
  assert.ok(root.textContent.includes('Each bot’s share could not load. Try again in a moment.'), root.textContent);
  await press(button(root, 'Open')); await settle();
  assert.ok(root.textContent.includes('Prices could not load. Try again in a moment.'), root.textContent);
});

// -- New-bot defaults (botsMakePage.js, and the older dialog in botsCreate.js) -------------------------------------------------
async function makePage(mode, answers) {
  serve((path, method, body) => { const own = answers(path, method, body); return own !== undefined ? own : path === '/api/agents/defaults' ? { defaults: DEFAULTS } : method === 'GET' ? [] : {}; });
  const root = host();
  const made = await (await load('botsMakePage.js')).mountMakePage(root, { mode });
  await settle();
  return { root, made, press: async words => { const b = button(document.body, words); if (b) { await press(b); await settle(); } return b; } };
}
for (const [why, fail] of FAILS) test(`New-bot defaults: with ${why}, there is nothing to save over them, and Try again reads them`, async () => {
  let broken = true;
  const { root, made, press: push } = await makePage('defaults', path => (path === '/api/agents/defaults' && broken ? fail() : undefined));
  await push('Save'); await push('Clear defaults');
  assert.deepEqual(writes('/api/agents/defaults'), []);
  assert.ok(alerts(root).some(t => t.startsWith('This page could not load.')), root.textContent);
  broken = false; await page.freshly();
  assert.ok(await push('Try again'), 'a way to try again');
  assert.ok(root.querySelector('.bv-make-col'), root.textContent);
  assert.ok(button(document.body, 'Save'), 'Save is back');
  made.dispose();
});
for (const [why, fail] of FAILS) test(`New-bot defaults, the older dialog: with ${why}, it does not open on empty fields`, async () => {
  serve((path, method) => (path === '/api/agents/defaults' ? fail() : method === 'GET' ? [] : {}));
  let said = '';
  try { await (await load('botsCreate.js')).openBotDefaults(); } catch (error) { said = error.message; }
  await settle();
  const save = button(document.body, 'Save defaults');
  if (save) { await press(save); await settle(); }
  assert.deepEqual(writes('/api/agents/defaults'), []);
  assert.ok(!save, 'no dialog to save from');
  assert.match(said, /could not load/);
});
test('New bot: a sentence sent with no connection leaves the send button working', async () => {
  let broken = true;
  const { root, made } = await makePage('create', path => { if (path !== '/api/agents/draft') return undefined; if (broken) gone(); return { kind: 'bot', draft: { name: 'Wren', role: 'Sort the mail' } }; });
  const box = field('Describe the bot or team you want');
  type(box, 'A bot that sorts my mail');
  const sendButton = labelled(root, 'Send') || root.querySelector('.cb-send') || root.querySelectorAll('button').find(b => /send/i.test(`${b.className} ${b.attrs['aria-label'] || ''}`));
  await press(sendButton).catch(() => {}); await settle();
  assert.equal(box.value, 'A bot that sorts my mail', 'the sentence stays');
  assert.equal(writes('/api/agents/draft').length, 1);
  broken = false;
  await press(sendButton); await settle();
  assert.equal(writes('/api/agents/draft').length, 2, 'it can be sent again');
  made.dispose();
});
test('New bot: Create with no connection says so in words and can be pressed again', async () => {
  const { made, press: push } = await makePage('defaults', (path, method) => { if (path === '/api/agents/defaults' && method === 'PUT') gone(); });
  await push('Save');
  assert.ok(button(document.body, 'Save') && !button(document.body, 'Save').disabled);
  assert.ok(!document.body.textContent.includes('Failed to fetch'), 'not the browser’s own words');
  await push('Clear defaults');
  assert.ok(document.body.textContent.includes('The defaults could not be cleared.'), document.body.textContent);
  made.dispose();
});

// -- Settings, Reach me (views/settingsReachMe.js) --------------------------------------------------------------------------------
const REACH = { message: ['app'], call: ['app'], message_channels: [{ id: 'app', label: 'In the app', detail: '', ready: true }], call_channels: [{ id: 'app', label: 'In the app', detail: '', ready: true }],
  quiet: { enabled: true, start: '23:00', end: '06:00' }, bots: {}, paused: null, log: [] };
async function reachMe(answers) {
  serve((path, method, body) => {
    const own = answers(path, method, body);
    if (own !== undefined) return own;
    if (path === '/api/field/features') return { on: ['watchdog_status', 'watch_status_tool', 'watch_backup_contact'] };
    if (path === '/api/reach-me') return REACH;
    if (path === '/api/agents') return [{ id: 'mara', name: 'Mara' }];
    if (path === '/api/system/watch-roles') return { roles: { mara: 'security' } };
    if (path === '/api/system/watch-backup') return method === 'PUT' ? body : { email: 'ops@example.com', after_minutes: 45, alerts: [{ id: 'a1', text: 'A task stopped', at: 1 }] };
    if (path === '/api/system/watchdog-tokens') return { tokens: [{ id: 't1', label: 'Outside check', revoked_at: null }] };
    return {};
  });
  const root = host();
  await (await load('views/settingsReachMe.js')).renderReachMePanel(root); await settle();
  return root;
}
for (const [why, fail] of FAILS) test(`Reach me: with ${why}, the backup contact cannot be saved empty`, async () => {
  const root = await reachMe(path => (path === '/api/system/watch-backup' ? fail() : undefined));
  const minutes = field('Minutes before the backup contact is told');
  if (minutes) { choose(minutes, '30'); await settle(); }
  assert.deepEqual(writes('/api/system/watch-backup'), []);
  assert.ok(alerts(root).includes('The backup contact could not load. Try again in a moment.'), root.textContent);
});
test('Reach me: tokens and watchers that could not load are not told as none', async () => {
  const root = await reachMe(path => (path === '/api/system/watchdog-tokens' || path === '/api/system/watch-roles' ? refused() : undefined));
  assert.ok(alerts(root).includes('Tokens could not load. Try again in a moment.'), root.textContent);
  assert.ok(alerts(root).includes('Watchers could not load. Try again in a moment.'), root.textContent);
  assert.ok(!field('Mara: watcher role'), 'no choice that reads "Not a watcher"');
});
test('Reach me: a refused Revoke or Acknowledge says why and keeps its row', async () => {
  const root = await reachMe((path, method) => (method === 'DELETE' ? new Error('403: Only the owner can do that.') : path.endsWith('/ack') ? new Error('500: Could not write.') : undefined));
  await press(button(root, 'Revoke')).catch(() => {}); await settle();
  assert.ok(root.querySelector('[role="status"]').textContent.includes('Only the owner can do that.'), root.querySelector('[role="status"]').textContent);
  assert.ok(root.textContent.includes('Outside check'));
  await press(button(root, 'Acknowledge')).catch(() => {}); await settle();
  assert.ok(root.querySelector('[role="status"]').textContent.includes('Could not write.'));
  assert.ok(root.textContent.includes('A task stopped'));
});

// -- Kip's Settings (kipSettingsGroups.js) --------------------------------------------------------------------------------------------
async function kipGroup(id, answers) {
  const { Node_ } = page;
  const make = (tag, attrs = {}, kids = []) => { const n = new Node_(tag); for (const [k, v] of Object.entries(attrs)) { if (v === undefined || v === null || v === false) continue; if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v); } n.append(...[].concat(kids).filter(Boolean)); return n; };
  const wrote = [], root = host(), bodyNode = new Node_('div'); root.append(bodyNode);
  const shell = { body: bodyNode, root, setBack() {} };
  const k = { shell, make, request: async path => { const said = answers(path); if (said instanceof Error) throw said; return said; }, write: async (path, method, body) => { wrote.push({ path, method, body }); return body; },
    record: () => ({ bot_id: 'kip', page: { designed: true, quiet_hours: true, contact_rules: true } }), rec: () => ({ id: 'kip', approval_mode: 'custom', enabled: true }), save() {}, saveLevel: async () => true, saving: () => false, voices: () => [], realtime: () => null,
    panelData: () => ({}), watch: () => null, daily: () => null, dailyPatch() {}, reload() {}, navigate() {}, lookWords: () => '', shownName: () => 'Kip', show(view, options) { options?.card?.draw?.(); } };
  const groups = (await load('kipSettingsGroups.js')).createSettingsGroups(k);
  groups.group(id); await settle();
  return { root: bodyNode, wrote, groups, switches: () => bodyNode.all().filter(n => n.attrs.role === 'switch' && !n.disabled) };
}
const KIP = [['quiet', '/api/reach-me', 'Quiet hours could not load. Try again in a moment.', { quiet: { enabled: true, start: '23:30', end: '06:15', days: [0, 1] } }],
  ['reach', '/api/front-desk/contact-rules', 'Reach me could not load. Try again in a moment.', { rules: { text: true }, lines: [] }],
  ['custom', '/api/front-desk/rules', 'These choices could not load. Try again in a moment.', { kinds: { send_mail: 'never' } }],
  ['safety', '/api/front-desk/safety', 'The switches could not load. Try again in a moment.', { ask_before_send: false, never_spend: true, never_delete: true }]];
for (const [id, path, words, good] of KIP) for (const [why, fail] of FAILS) test(`Kip’s Settings, ${id}: with ${why}, nothing is shown as chosen and nothing can be saved`, async () => {
  let broken = true;
  const { root, wrote, groups, switches } = await kipGroup(id, asked => (asked !== path ? { switches: { post: false } } : broken ? fail() : good));
  assert.ok(alerts(root).includes(words), root.textContent);
  for (const control of [...switches().filter(s => s.attrs['aria-label'] !== 'Post publicly'), ...root.querySelectorAll('.ks-seg-btn').filter(b => !b.disabled), ...root.querySelectorAll('.ks-day')]) await press(control);
  for (const time of root.querySelectorAll('.ks-time')) choose(time, '01:00');
  await settle();
  assert.deepEqual(wrote, []);
  assert.ok(!root.textContent.includes('Not available yet'), 'it is there; it could not be read');
  broken = false;
  groups.group(id); await settle();
  assert.ok(!alerts(root).includes(words), 'opening it again reads again');
});
test('Kip’s Settings: a part this Kairos does not have still says "Not available yet"', async () => {
  for (const id of ['reach', 'custom', 'safety']) {
    const { root } = await kipGroup(id, () => new Error('404: Not Found'));
    assert.ok(root.textContent.includes('Not available yet'), `${id}: ${root.textContent}`);
    assert.deepEqual(alerts(root), []);
  }
});
test('Kip’s Settings: connections that could not load are not told as "This account picks its own model."', async () => {
  const { root } = await kipGroup('model', () => refused());
  assert.ok(alerts(root).includes('The accounts could not load. Try again in a moment.'), root.textContent);
});

page.run('window saved settings');
