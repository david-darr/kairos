// The desktop composer's draft rule (static/js/views/chat.js, "draft binding"), run in plain node with a stand-in
// card and clock. A typed answer belongs to the approval card that was on screen, for at least a second, when its
// draft began (re-review R-H1). The re-review of 3b959bf4 (text-controls-review.md, "Re-review 2") adds:
// - R2-M1: text put in the box by code (a queue Edit, the mic, history recall) never binds to a card;
// - R2-L2: selecting all of a draft and typing over it begins a fresh draft, which may bind;
// - re-review 3: only if none of the old text is left in the box (a stale full selection must not count).
// On 3b959bf4 the block has no draftBeforeInput/draftInput; the test then drives its listeners as they were
// (`beforeinput` recorded the text, `input` called noteDraft), and the R2-M1 and R2-L2 checks fail there.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'static/js/views/chat.js'), 'utf8').replace(/\r\n/g, '\n');
const from = source.indexOf('const DRAFT_SETTLE_MS');
const marker = source.indexOf('// -- end draft binding --');
const to = marker !== -1 ? marker : source.indexOf('\n', source.indexOf('function resetDraft(')) + 1;
assert.ok(from !== -1 && to > from, 'chat.js has the draft binding block');
const block = source.slice(from, to).replace(/^const /gm, 'var ').replace(/^let /gm, 'var ');

const context = { now: 0, card: null, activeSessionId: 's1' };
context.Date = { now: () => context.now };
context.visiblePermission = () => context.card;
vm.createContext(context);
vm.runInContext(`${block}
var hasListeners = typeof draftInput === 'function';
function onBeforeInput(input, event) { if (hasListeners) draftBeforeInput(input, event); else draftBefore = input.value; }
function onInput(input, event) { if (hasListeners) draftInput(input, event); else noteDraft(input.value); }
function bound() { return draftCard; }`, context);

const input = { value: '', selectionStart: 0, selectionEnd: 0 };
const show = (id, shownAt = 0) => { context.card = { id, sessionId: 's1', shownAt }; };
// A person's keystroke or paste: a trusted beforeinput, then a trusted input, as Chromium sends them.
const type = (text, { replaceAll = false } = {}) => {
  input.selectionStart = replaceAll ? 0 : input.value.length;
  input.selectionEnd = input.value.length;
  context.onBeforeInput(input, { inputType: 'insertText', isTrusted: true });
  input.value = replaceAll ? text : input.value + text;
  input.selectionStart = input.selectionEnd = input.value.length;
  context.onInput(input, { isTrusted: true });
};
const backspaceAll = () => {
  context.onBeforeInput(input, { inputType: 'deleteContentBackward', isTrusted: true });
  input.value = '';
  context.onInput(input, { isTrusted: true });
};
// Code filling the box: a value set in code and a synthetic `input` event, with no beforeinput (chat.js queue Edit).
const fill = text => { input.value = text; context.onInput(input, { isTrusted: false }); };
const fresh = () => { input.value = ''; context.resetDraft(); context.card = null; context.now = 0; };

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('a draft typed under a card on screen for a second binds to it', () => {
  fresh(); show('B'); context.now = 5000;
  type('y'); type('es');
  assert.equal(context.bound(), 'B');
});

check('a draft typed as the card appears does not bind to it', () => {
  fresh(); show('B', 4800); context.now = 5000;
  type('ok');
  assert.equal(context.bound(), null);
});

check('R2-M1: a queued "continue" brought back with Edit under a card never binds to it', () => {
  fresh(); show('B'); context.now = 5000;
  fill('continue');
  assert.notEqual(context.bound(), 'B', 'on 3b959bf4 this bound to card B, and Enter approved it');
  assert.equal(context.bound(), null);
});

check('R2-M1: the mic filling an empty box under a card never binds to it', () => {
  fresh(); show('B'); context.now = 5000;
  fill('continue');
  type(' please');   // the person goes on typing after it: still the code's draft
  assert.equal(context.bound(), null);
});

check('R2-M1: code adding to a bound draft unbinds it', () => {
  fresh(); show('B'); context.now = 5000;
  type('yes');
  assert.equal(context.bound(), 'B');
  fill('continue\nyes');   // queue Edit into a box that already holds a draft
  assert.equal(context.bound(), null);
});

check('R2-L2: select all and type over a held draft begins a fresh one that binds to the card', () => {
  fresh(); context.now = 0;
  type('go ahead');                 // begun before any card
  show('B', 100); context.now = 5000;
  assert.equal(context.bound(), null, 'held');
  type('yes', { replaceAll: true });
  assert.equal(context.bound(), 'B', 'on 3b959bf4 this stayed held until the box was emptied');
});

check('R2-L2: typing over a held draft still follows the one-second rule', () => {
  fresh(); type('go ahead');
  show('B', 4500); context.now = 5000;
  type('yes', { replaceAll: true });
  assert.equal(context.bound(), null);
});

check('R2-L2: an ordinary edit of a held draft keeps it held', () => {
  fresh(); type('go ahead');
  show('B', 100); context.now = 5000;
  type(' now');
  assert.equal(context.bound(), null);
});

check('R2-L2: replacing a draft bound to card A with card B on screen binds to B', () => {
  fresh(); show('A'); context.now = 5000;
  type('yes');
  show('B', 6000); context.now = 8000;
  assert.equal(context.bound(), 'A');
  type('no', { replaceAll: true });
  assert.equal(context.bound(), 'B');
});

check('R3: a drop or IME composition reporting a stale full selection does not carry the old draft into a bound one', () => {
  fresh(); type('continue');        // begun before any card
  show('B', 100); context.now = 5000;
  input.selectionStart = 0; input.selectionEnd = input.value.length;   // Chromium reports all of it selected...
  context.onBeforeInput(input, { inputType: 'insertFromDrop', isTrusted: true });
  input.value = 'yes ' + input.value;                                // ...but the old text stays: "yes continue"
  context.onInput(input, { isTrusted: true });
  assert.equal(context.bound(), null, 'on 2f654822 this bound to card B with "continue" still in the box');
});

check('emptying the box and typing again begins a fresh draft', () => {
  fresh(); type('go ahead');
  show('B', 100); context.now = 5000;
  backspaceAll();
  assert.equal(context.bound(), undefined);
  type('yes');
  assert.equal(context.bound(), 'B');
});

check('a clock set back never binds', () => {
  fresh(); show('D', 10000); context.now = 4000;
  type('y');
  assert.equal(context.bound(), null);
});

let failed = 0;
for (const [name, fn] of checks) {
  try { fn(); console.log(`PASS ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`); }
}
if (failed) { console.log(`${failed} of ${checks.length} failed`); process.exit(1); }
console.log(`test_composer_draft: ${checks.length} PASS`);
