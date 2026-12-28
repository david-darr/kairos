// What Settings says after a save that reaches work (static/js/botsEditImpact.js). Plain Node, the server faked.
// Run: node scripts/test_bots_edit_impact_notice.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'botsEditImpact.js'), 'utf8')
    .replace("import { api, toast } from './api.js';", 'const api = (...args) => globalThis.fakeApi(...args), toast = text => globalThis.said.push(text);');
  globalThis.said = [];
  const M = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const changes = [{ field: 'model_override' }];
  assert.equal(M.reachNotice({ changes, jobs: [1, 2], routines: [1], rooms: [], needs_care: false }), 'Saved. This change reaches 2 jobs and 1 routine.');
  assert.equal(M.reachNotice({ changes, jobs: [1], routines: [1], rooms: [1], needs_care: true }), 'Saved. This change reaches 1 job, 1 routine and 1 room. Check the work already running.');
  assert.equal(M.reachNotice({ changes: [], jobs: [1] }), '', 'nothing changed');
  assert.equal(M.reachNotice({ changes, jobs: [], routines: [], rooms: [] }), '', 'nothing reached');
  assert.equal(M.reachNotice(null), '');
  const calls = [];
  let on = false;
  globalThis.fakeApi = async (route, options) => { calls.push(route); if (route === '/api/bot-pulse/features') return { bot_edit_impact: on }; return { sent: JSON.parse(options.body) }; };
  assert.equal(await M.editImpact('b 1', { name: 'x' }), null);
  assert.deepEqual(calls, ['/api/bot-pulse/features'], 'off: the check is not run');
  on = true;
  assert.deepEqual(await M.editImpact('b 1', { name: 'x' }), { sent: { changes: { name: 'x' } } });
  assert.equal(calls.at(-1), '/api/agents/b%201/edit-impact');
  globalThis.fakeApi = async () => { throw new Error('500: boom'); };
  assert.equal(await M.editImpact('b', {}), null, 'a failed check never stops the save');

  // withReach: the check, then the save, then the words; a failed save says nothing, and off changes nothing.
  const order = [], found = { changes, jobs: [{ assignment_id: 'a1' }], routines: [{ id: 'r1' }], rooms: [], needs_care: false };
  globalThis.fakeApi = async route => { order.push(route); return route.endsWith('features') ? { bot_edit_impact: on } : found; };
  assert.equal(await M.withReach('b', { section: 'Ops' }, async () => { order.push('save'); return 'kept'; }), 'kept');
  assert.deepEqual(order, ['/api/bot-pulse/features', '/api/agents/b/edit-impact', 'save']);
  assert.deepEqual(globalThis.said.splice(0), ['Saved. This change reaches 1 job and 1 routine.']);
  await assert.rejects(M.withReach('b', {}, async () => { throw new Error('no'); }));
  on = false;
  await M.withReach('b', {}, async () => true);
  assert.deepEqual(globalThis.said, [], 'nothing said for a save that failed, or with the feature off');
  // Several bots at once: one line, a shared room counted once.
  const room = { id: 'm1' };
  assert.equal(M.reachNotice(M.joinReach([{ ...found, rooms: [room] }, { ...found, jobs: [{ assignment_id: 'a2' }], rooms: [room], needs_care: true }, null, { changes: [], jobs: [{}] }])),
    'Saved. This change reaches 2 jobs, 1 routine and 1 room. Check the work already running.');

  // Every place that saves a bot asks first. Left out on purpose: archiving and restoring (its own question says that
  // routines go on), and where Kip's row sits in the list. A new PATCH of /api/agents/{id} without the check fails here.
  const own = { 'botsArchived.js': 'hidden: (true|false)', 'botsRestPages.js': 'hidden: false', 'kipMore.js': 'place: value' };
  const js = path.join(__dirname, '..', 'static', 'js'), saves = [];
  for (const name of [...fs.readdirSync(js), ...fs.readdirSync(path.join(js, 'views')).map(n => `views/${n}`)].filter(n => n.endsWith('.js'))) {
    const lines = fs.readFileSync(path.join(js, name), 'utf8').split('\n');
    lines.forEach((line, at) => {
      if (!/`\/api\/agents\/\$\{[^`]*\}`, \{ method: 'PATCH'/.test(line) || /\/threads\//.test(line)) return;
      const near = lines.slice(Math.max(0, at - 1), at + 1).join('\n');
      if (own[name]) assert.match(lines.join('\n'), new RegExp(own[name]), name);
      else assert.match(near, /withReach\(|await editImpact\(/, `${name}:${at + 1} saves a bot without saying what it reaches`);
      saves.push(name);
    });
  }
  assert.deepEqual([...new Set(saves)].sort(), ['botsArchived.js', 'botsPageAccess.js', 'botsPanel.js', 'botsRestPages.js', 'botsSectionTeam.js',
    'botsTeamCanvas.js', 'botsTeamDialogs.js', 'chatBot.js', 'kipMore.js', 'views/botsShell.js']);
  for (const name of ['botsArchived.js', 'botsRestPages.js']) {
    const text = fs.readFileSync(path.join(js, name), 'utf8');
    assert.ok([...text.matchAll(/\bpatch\([^)]*\)/g)].every(([call]) => /hidden: (true|false)/.test(call)), `${name} saves only hidden`);
  }
  console.log('Bot edit impact notice checks passed.');
})().catch(error => { console.error(error); process.exit(1); });
