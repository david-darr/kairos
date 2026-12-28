const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const source = fs.readFileSync('static/js/botsPackageModel.js', 'utf8');
  const M = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const p = { bots: [{ key: 'a', routines: [{}, {}] }, { key: 'b', routines: [] }], skills: [{ name: 'write' }], connections: [], presets: [], sections: ['rooms'] };
  assert.deepEqual(M.counts(p), { bots: 2, routines: 2, skills: 1, connections: 0, presets: 0 });
  const selected = M.selection(p); selected.bots = ['b']; assert.equal(M.counts(p, selected).routines, 0);
  // Counts read in the right number: "1 bot", never "1 bots".
  assert.equal(M.summaryText({ bots: 1, routines: 0, skills: 0, connections: 0 }), '1 bot, 0 paused routines, 0 skills, 0 connections');
  assert.equal(M.summaryText({ bots: 7, routines: 1, skills: 1, connections: 1 }), '7 bots, 1 paused routine, 1 skill, 1 connection');
  assert.equal(M.plural(1, 'chat'), '1 chat'); assert.equal(M.plural(2, 'chat'), '2 chats');
  for (const file of ['static/js/botsPackagePreview.js', 'static/js/botsTemplates.js', 'static/js/botsBackup.js']) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\$\{[^}]+\} (bots|routines|skills|connections|chats|triggers)\b/, file + ' uses plural()');
  assert.equal(M.fileProblem({ name: 'team.md', size: 10 }), '');
  assert.match(M.fileProblem({ name: 'team.exe', size: 10 }), /JSON/);
  assert.match(M.fileProblem({ name: 'team.json', size: M.MAX_PACKAGE_BYTES + 1 }), /4 MB/);
  assert.match(M.failure({ detail: { message: 'Import failed', cleanup_errors: ['Check the workspace'] } }), /Check the workspace/);
  // Download package: what travels is seen first, and a package with a secret in it is never saved.
  assert.deepEqual([null, { redacted: [] }, {}, { redacted: [{ kind: 'key', location: 'bots[0]' }] }].map(M.downloadStep), ['preview', 'save', 'save', 'blocked']);
  // The words after it are true also when the save is cancelled, or the file gets another name.
  assert.deepEqual([M.readyWords(true), M.readyWords(false), M.readyWords()], ['The file is ready: choose where to save it.', "The file is ready. Look for it in your browser's downloads.", "The file is ready. Look for it in your browser's downloads."]);
  for (const file of ['static/js/botsRestPages.js', 'static/js/botsBackup.js', 'static/js/botsSettingsPage.js']) { const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /readyWords\(\)/, file); assert.doesNotMatch(text, /Saved as |Backup downloaded/, file); }
  assert.equal(M.canRestore('a-long-password', 'REPLACE'), true);
  assert.equal(M.canRestore('short', 'REPLACE'), false);
  assert.equal(M.canRestore('a-long-password', 'replace'), false);
  for (const path of ['static/css/bots-lifecycle.css', 'static/js/botsTemplates.js', 'static/js/botsPackagePreview.js']) {
    const text = fs.readFileSync(path, 'utf8'); assert.doesNotMatch(text, /#[a-fA-F0-9]{3,8}\b|rgba?\(/); assert.doesNotMatch(text, /\u2014/);
  }
  // Download package saves the bytes the server sent. It answers with JSON (routes/bot_lifecycle_routes.py), which api() would read.
  const sent = '{\n  "kairos_package": 1.0\n}', blobs = [], clicks = [], node = tag => ({ tag, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { this[k] = v; }, append() {}, appendChild() {}, addEventListener() {}, remove() {}, click() { clicks.push([this.href, this.download]); } });
  global.document = { ...node('document'), documentElement: node('html'), head: node('head'), body: node('body'), createElement: node, createTextNode: node, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  global.window ||= global; global.matchMedia = () => ({ matches: false, addEventListener() {} }); global.addEventListener ||= () => {}; global.location ||= { pathname: '/bots/templates' }; global.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
  global.fetch = async (url, options) => { assert.deepEqual([url, options.method, JSON.parse(options.body)], ['/api/bot-lifecycle/packages/export', 'POST', { bot_ids: ['a'] }]);
    return new Response(sent, { headers: { 'Content-Type': 'application/json' } }); };
  URL.createObjectURL = blob => { blobs.push(blob); return 'blob:1'; }; URL.revokeObjectURL = () => {};
  const T = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../static/js/botsTemplates.js')));
  await T.download('/packages/export', { bot_ids: ['a'] }, new AbortController().signal, 'bots.kairos.json');
  assert.deepEqual([clicks, await blobs[0].text()], [[['blob:1', 'bots.kairos.json']], sent]);
  console.log('Bots templates: passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
