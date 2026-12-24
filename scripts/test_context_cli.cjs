// The Context readout for Claude Code and Codex chats (static/js/chatRailContext.js contextModel), without Electron:
// Claude Code's own parts when it reports them, Kairos's own parts beside them, and the honest line when it does not.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const shortTokens = count => `${Math.round(count / 100) / 10}k`;   // chatRailSections.js's; only its wording of a figure
const context = { el: () => ({ append() {} }), railSection: () => null, registerRailSection: () => {}, shortTokens, Number, Math, Array, console };
vm.createContext(context);
const load = file => fs.readFileSync(file, 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
// Both files keep a private SELF_BUILT list; the rail's is renamed so the two load into one scope.
const rename = text => text.replace(/SELF_BUILT/g, 'SELF_BUILT_RAIL');
vm.runInContext(load('static/js/modelStats.js') + '\n' + load('static/js/usageMeter.js') + '\n' + rename(load('static/js/chatRailContext.js'))
  + '\nthis.api = { contextModel, HONEST_LINE, SENT_LINE, ENGINE_LINE };', context);
const { contextModel, HONEST_LINE, SENT_LINE, ENGINE_LINE } = context.api;

const base = { used_tokens: 49006, capacity_tokens: 400000, percent: 12.3, until_compact_tokens: 317994, reserved_tokens: 33000 };
const engine = [{ key: 'system_prompt', label: 'System prompt', tokens: 8200, estimated: false },
  { key: 'messages', label: 'Messages', tokens: 21300, estimated: false }];
const sent = [{ key: 'kairos_instructions', label: 'Kairos instructions', tokens: 1000, chars: 4000, estimated: true }];

// Claude Code that reported its parts: they are the rows, as the engine gave them (no tilde), and the line says whose they are.
let model = contextModel({ ...base, kind: 'claude_cli', engine_parts: engine, kairos_parts: sent });
assert.equal(JSON.stringify(model.parts.map(p => [p.key, p.tokens, p.estimated])), JSON.stringify([['system_prompt', 8200, false], ['messages', 21300, false]]));
assert.equal(model.note, ENGINE_LINE);
assert.equal(model.sent.length, 1);
assert.equal(model.untilText.includes('until it compacts itself'), true);

// Codex reports no parts: the measured total as one row, what Kairos sends, and a line that says the rest is not split.
model = contextModel({ ...base, kind: 'codex_cli', kairos_parts: sent });
assert.equal(model.parts.length, 1);
assert.equal(model.parts[0].tokens, 49006);
assert.equal(model.note, SENT_LINE);
assert.match(model.note, /only the total and what Kairos sends are known/);

// Nothing but a total: the plain honest line, as before.
model = contextModel({ ...base, kind: 'codex_cli' });
assert.equal(model.note, HONEST_LINE);
assert.equal(model.sent.length, 0);

// A Claude Code chat whose reading could not be taken is the same honest case, never a made-up split.
model = contextModel({ ...base, kind: 'claude_cli', engine_parts: [], kairos_parts: sent });
assert.equal(model.parts.length, 1);
assert.equal(model.note, SENT_LINE);

// Garbage in the new fields is left out, never shown as 0.
model = contextModel({ ...base, kind: 'claude_cli', engine_parts: [{ label: 'x', tokens: null }], kairos_parts: [{ label: '', tokens: 5 }, { label: 'ok', tokens: 'a' }] });
assert.equal(model.parts.length, 1);
assert.equal(model.sent.length, 0);

// A local or API chat is unchanged: its estimated parts, and a new field means nothing to it.
model = contextModel({ ...base, kind: 'api', parts: [{ key: 'system', label: 'System prompt', tokens: 10, estimated: true }, { key: 'conversation', label: 'Conversation', tokens: 40, estimated: true }], engine_parts: engine });
assert.equal(model.parts.length, 2);
assert.match(model.note, /estimated/);
console.log('context cli: ok');
