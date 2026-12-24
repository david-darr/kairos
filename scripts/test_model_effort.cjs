// The prompt bar's model button, without Electron: node scripts/test_model_effort.cjs
//   - a model's family and version from its name, and the newest of each family (the model in use always stays)
//   - where the effort slider stands (the chosen level, else the default, else the first) and which level a pointer hits
//   - the closed button's words (the effort only when the model publishes levels)
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const m = await load('modelEffortModel.js');

  check('family and version', () => {
    assert.deepEqual(m.familyOf('Opus 5.5'), { key: 'opus', version: [5, 5] });
    assert.deepEqual(m.familyOf('GPT-6.3 Codex'), { key: 'gpt codex', version: [6, 3] });
    assert.deepEqual(m.familyOf('claude-opus-4-1-20250805'), { key: 'claude opus', version: [4, 1, 20250805] });
    assert.deepEqual(m.familyOf('Local model'), { key: 'local model', version: [] });
  });

  const catalog = [
    { id: 'claude-fable-5-2', display_name: 'Fable 5.2' }, { id: 'claude-fable-5-1', display_name: 'Fable 5.1' },
    { id: 'claude-opus-5-5', display_name: 'Opus 5.5', alias: 'opus' }, { id: 'claude-opus-4-1', display_name: 'Opus 4.1' },
    { id: 'gpt-6.3-codex', display_name: 'GPT-6.3 Codex' }, { id: 'gpt-6.2-codex', display_name: 'GPT-6.2 Codex' },
    { id: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra' },
  ];
  check('newest of each family, in catalog order', () => {
    assert.deepEqual(m.newestPerFamily(catalog).map(x => x.display_name), ['Fable 5.2', 'Opus 5.5', 'GPT-6.3 Codex', 'GPT-6.3 Astra']);
  });
  check('the model in use stays, by id or alias', () => {
    assert.deepEqual(m.newestPerFamily(catalog, 'claude-opus-4-1').map(x => x.id),
      ['claude-fable-5-2', 'claude-opus-5-5', 'claude-opus-4-1', 'gpt-6.3-codex', 'gpt-6.3-astra']);
    assert.deepEqual(m.newestPerFamily(catalog, 'opus').map(x => x.id), ['claude-fable-5-2', 'claude-opus-5-5', 'gpt-6.3-codex', 'gpt-6.3-astra']);
    assert.deepEqual(m.newestPerFamily([]), []);
  });

  const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map(effort => ({ effort }));
  check('where the slider stands', () => {
    assert.equal(m.effortIndex(levels, 'high', 'medium'), 2);
    assert.equal(m.effortIndex(levels, null, 'medium'), 1);
    assert.equal(m.effortIndex(levels, null, ''), 0);
    assert.equal(m.effortIndex(levels, 'ultra', 'medium'), 1, 'a level the model does not publish falls back to its default');
  });
  check('which level a pointer hits', () => {
    // 204 px track, 14 px each end, five levels: dots at 14, 58, 102, 146, 190.
    assert.equal(m.indexAt(0, 204, 5), 0);
    assert.equal(m.indexAt(57, 204, 5), 1);
    assert.equal(m.indexAt(125, 204, 5), 3);
    assert.equal(m.indexAt(500, 204, 5), 4);
    assert.equal(m.indexAt(100, 204, 1), 0);
  });
  check('the closed button', () => {
    assert.deepEqual(m.buttonWords({ name: 'Opus 5.5', levels, current: null, defaultEffort: 'medium' }), { name: 'Opus 5.5', effort: 'Medium' });
    assert.deepEqual(m.buttonWords({ name: 'Opus 5.5', levels, current: 'xhigh' }), { name: 'Opus 5.5', effort: 'Extra high' });
    assert.deepEqual(m.buttonWords({ name: 'Qwen3 8B', levels: [] }), { name: 'Qwen3 8B', effort: '' });
    assert.equal(m.effortWord('ultra'), 'Ultra');
  });

  console.log(`test_model_effort: ${passed.length} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
