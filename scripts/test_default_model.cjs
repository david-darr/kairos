// What a picker calls the model that runs when none was picked (static/js/defaultModel.js; the rule: core/default_model.py).
// Run: node scripts/test_default_model.cjs
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs');
const js = name => path.join(__dirname, '..', 'static', 'js', name);

(async () => {
  const { defaultModelName } = await import(pathToFileURL(js('defaultModel.js')).href);
  assert.equal(defaultModelName([{ id: 'a', name: 'Work key', kind: 'api' }, { id: 'b', name: 'ChatGPT', kind: 'codex_cli', default: true }]), 'ChatGPT (default)');
  assert.equal(defaultModelName([{ id: 'a', name: 'Work key', kind: 'api', default: true }]), 'Work key (default, API key: costs money each time)');
  assert.equal(defaultModelName([{ id: 'a', name: 'Local', kind: 'local' }]), 'Default model');
  for (const none of [[], null]) assert.equal(defaultModelName(none), 'Default model (none connected yet)');
  // A task without a pick can run on Claude Code itself, which no connection stands for (GET /api/models/tasks-default).
  const { taskDefaultName, taskDefaultKind, routinesLine } = await import(pathToFileURL(js('defaultModel.js')).href);
  const codex = [{ id: 'b', name: 'ChatGPT', kind: 'codex_cli', default: true }];
  const here = { id: null, name: 'Claude Code on this computer', kind: 'claude_cli' };
  assert.equal(taskDefaultName(codex, here), 'Claude Code on this computer (default)');
  assert.equal(taskDefaultName([], here), 'Claude Code on this computer (default)');
  assert.equal(taskDefaultName(codex, { id: 'b', name: 'ChatGPT', kind: 'codex_cli' }), 'ChatGPT (default)');
  assert.equal(taskDefaultName(codex, null), 'ChatGPT (default)', 'not known: as before');
  assert.equal(taskDefaultKind(codex, here), 'claude_cli'); assert.equal(taskDefaultKind(codex, null), 'codex_cli');
  assert.equal(routinesLine(here), 'Its routines run on Claude Code on this computer.');
  for (const same of [null, { id: 'b', name: 'ChatGPT', kind: 'codex_cli' }, { id: null, name: null, kind: null }]) assert.equal(routinesLine(same), '');
  const { dailyAuto } = await import(pathToFileURL(js('kipPanelModel.js')).href);
  assert.equal(dailyAuto({ model: { name: 'Claude', kind: 'claude_cli' } }), 'Fast model (automatic)');
  assert.match(dailyAuto({ model: { name: 'Work key', kind: 'api' } }), /^Work key .*costs money/);
  for (const file of ['agentModelPicker.js', 'kipSettingsGroups.js', 'kipPanel.js', 'views/taskBoard.js', 'views/tasks.js']) {
    const text = fs.readFileSync(js(file), 'utf8');
    assert.doesNotMatch(text, /Claude \(default\)/, `${file} names one provider as everybody's default`);
    assert.match(text, file.startsWith('views/') ? /taskDefaultName\(models, / : /defaultModelName\(models\)/, file);
  }
  // What follows the default asks which connection that is, never "a Claude one".
  for (const file of ['botsPanel.js', 'views/tasks.js']) {
    const text = fs.readFileSync(js(file), 'utf8');
    assert.match(text, file.startsWith('views/') ? /taskDefaultKind\(models, / : /defaultModel\(models\)/, file);
    assert.doesNotMatch(text, /find\(\(?m\)? => m\.kind === ['"]claude_cli['"]\)|\|\| 'claude_cli'|!id \|\| models/, file);
  }
  // Work that would run by itself on an API key nobody chose waits for the person's OK (services/key_consent.py).
  const node = tag => ({ tag, attrs: {}, kids: [], listeners: {}, set innerHTML(v) {}, set className(v) { this.attrs.class = v; }, set textContent(v) { this.text = v; },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, fn) { this.listeners[k] = fn; }, append(...k) { this.kids.push(...k.filter(Boolean)); }, appendChild(k) { this.kids.push(k); } });
  Object.assign(globalThis, { document: { createElement: node, createTextNode: text => ({ text, kids: [] }), addEventListener() {}, documentElement: node('html') },
    window: { addEventListener() {}, location: { search: '', pathname: '/' } }, matchMedia: () => ({ matches: false, addEventListener() {} }), localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} } });
  const { accessPausedCard, pausedWord } = await import(pathToFileURL(js('fieldRunCards.js')).href);
  const check = { problems: [{ what: 'Work key', why: 'x', fix: 'y', fix_kind: 'key', target: 'k1' }], passed: [] };
  assert.equal(pausedWord(check), 'Paused · needs your OK');
  const fixed = [], all = [], walk = one => { all.push(one); (one.kids || []).forEach(walk); };
  walk(accessPausedCard(check, { onFix: problem => fixed.push(problem.target) }));
  const words = all.map(one => one.text).filter(Boolean).join(' | ');
  assert.match(words, /waits for your OK/); assert.match(words, /Work key is an API key: each run costs money/); assert.doesNotMatch(words, /can’t reach/);
  const press = all.find(one => one.tag === 'button' && one.text === 'Allow');
  press.listeners.click(); assert.deepEqual(fixed, ['k1']);
  // The work board shows the same card on a card that waits, and names the model that runs a card without a pick.
  const board = fs.readFileSync(js('views/taskBoard.js'), 'utf8');
  assert.match(board, /card\.status === "ready" && card\.access_check\?\.problems\?\.length/); assert.match(board, /\/api\/tasks\/\$\{card\.id\}\/allow-key/);
  assert.doesNotMatch(board, /: "Claude"/);
  console.log('default model names: ok');
})().catch(error => { console.error(error); process.exit(1); });
