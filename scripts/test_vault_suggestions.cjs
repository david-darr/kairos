// The note suggestions after [[ in the Vault editor (F107), in plain Node: static/js/vaultEditor.js noteCompletion.
// Run: node scripts/test_vault_suggestions.cjs. The same typing in the real editor: scripts/vault-checks.cjs (ui-smoke --g5-only).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'vaultEditor.js'), 'utf8');
const start = source.indexOf('const MOST_NOTES'), end = source.indexOf('export function mountVaultEditor');
assert.ok(start > 0 && end > start, 'the completion is where this test reads it');
const noteCompletion = new Function(source.slice(start, end).replace('export function', 'function') + '\nreturn noteCompletion;')();

const vault = count => ({ notes: Array.from({ length: count }, (_, n) => ({ id: `Work/Note ${String(n).padStart(3, '0')}.md`, name: `Note ${String(n).padStart(3, '0')}`, folder: 'Work' })) });
const typed = text => ({ matchBefore: rule => { const found = rule.exec(text); return found ? { from: found.index, text: found[0] } : null; } });
// As the editor does it: an answer is kept while what is typed matches its validFor, and asked for again when it does not.
function offered(store, pieces) {
  const complete = noteCompletion(store);
  let text = '', answer = null;
  for (const piece of pieces) {
    text += piece;
    if (!answer?.validFor?.test(text.slice(answer.from))) answer = complete(typed(text));
  }
  const query = text.slice(2).toLowerCase();
  return answer.options.map(o => o.label).filter(name => name.toLowerCase().includes(query));
}

assert.deepEqual(offered(vault(130), ['[[', 'Note 129']), ['Note 129'], 'a note past the first 60 is offered after a pause');
assert.deepEqual(offered(vault(130), ['[[', 'N', 'o', 't', 'e', ' ', '1', '2', '9']), ['Note 129'], 'and key by key');
assert.deepEqual(offered(vault(61), ['[[', 'Note 060']), ['Note 060'], 'one note over the limit is enough to ask again');
assert.equal(noteCompletion(vault(130))(typed('[[')).options.length, 60, 'the list itself stays at 60');
assert.ok(noteCompletion(vault(60))(typed('[[')).validFor, 'a whole answer is narrowed without asking again');
assert.ok(noteCompletion(vault(130))(typed('[[Note 12')).validFor, 'so is a long vault once few enough are left');
assert.equal(noteCompletion(vault(3))(typed('no brackets')), null);
console.log('PASS: vault suggestions (7 checks)');
