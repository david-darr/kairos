// Dictate, live (static/js/dictationLive.js, David 2026-12-17): the words go in the prompt box at the caret while you
// talk and are replaced as they firm up; the full pass has the last word; Escape puts the box back; once the person
// changes the box, nothing more is written into it. Live words roll only on the warm GPU recognizer, as Open Mic.
//   node scripts/test_dictation_live.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'static', 'js', name), 'utf8').replace(/^import [\s\S]*?;$/gm, '');
const head = 'const encodeWav = samples => samples; const api = async () => ({}); const getSpeechStatus = async () => null; const transcribePartial = async () => ({ text: "" });\n';
const load = () => import('data:text/javascript;base64,' + Buffer.from(head + read('partialTranscript.js') + read('dictationLive.js')).toString('base64'));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// A text box as much as the module touches it.
function box(value, caret = value.length, end = caret) {
  const events = [];
  return { value, selectionStart: caret, selectionEnd: end, events,
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    dispatchEvent(event) { events.push(event.type); return true; } };
}

(async () => {
  const m = await load();

  // Where the words go: at the caret, a space where one is needed, the text either side kept.
  assert.deepEqual(m.placeWords('', '', 'hello world'), { value: 'hello world', caret: 11 });
  assert.deepEqual(m.placeWords('Draft', '', 'hello'), { value: 'Draft hello', caret: 11 });
  assert.deepEqual(m.placeWords('Draft ', '', 'hello'), { value: 'Draft hello', caret: 11 });
  assert.deepEqual(m.placeWords('Fix the ', 'page', 'product'), { value: 'Fix the product page', caret: 15 });
  assert.deepEqual(m.placeWords('Fix the', ' page', 'product'), { value: 'Fix the product page', caret: 15 });
  assert.deepEqual(m.placeWords('a', 'b', '  '), { value: 'ab', caret: 1 }, 'no words: the box as it was');

  // Interim words are rewritten in place as they firm up; the caret follows the words; the full pass replaces them.
  let input = box('Fix the  page', 8);
  let draft = m.dictationDraft(input);
  assert.equal(draft.interim('prod'), true); assert.equal(input.value, 'Fix the prod page');
  assert.equal(draft.interim('product'), true); assert.equal(input.value, 'Fix the product page'); assert.equal(input.selectionStart, 15);
  assert.equal(draft.final('products'), true); assert.equal(input.value, 'Fix the products page');
  assert.ok(input.events.every(type => type === 'input') && input.events.length === 3, 'every write tells the box (input)');

  // No live words (no GPU recognizer): the full pass lands where the caret was, as dictation always added it.
  input = box('Draft'); draft = m.dictationDraft(input);
  assert.equal(draft.final('hello world'), true); assert.equal(input.value, 'Draft hello world');
  // ... and if the person typed while recording, the words are added after what is there now (the old rule).
  input = box('Draft'); draft = m.dictationDraft(input); input.value = 'Draft more';
  assert.equal(draft.final('hello'), true); assert.equal(input.value, 'Draft more hello');

  // A selection is never replaced: the words go after it.
  input = box('keep this', 0, 4); draft = m.dictationDraft(input);
  draft.interim('words'); assert.equal(input.value, 'keep words this');

  // Typed over the live words, or sent (the box emptied): nothing more is written, not even the full pass.
  input = box('Hi'); draft = m.dictationDraft(input);
  draft.interim('there'); input.value = 'Hi there, friend';
  assert.equal(draft.interim('there you'), false); assert.equal(draft.final('there you go'), false); assert.equal(input.value, 'Hi there, friend');
  input = box('Hi'); draft = m.dictationDraft(input); draft.interim('there'); input.value = '';
  assert.equal(draft.final('there'), false); assert.equal(input.value, '', 'a sent box stays empty');

  // Escape: the box as it was, caret and selection where they were.
  input = box('Fix the page', 4, 7); draft = m.dictationDraft(input);
  draft.interim('product'); assert.notEqual(input.value, 'Fix the page');
  assert.equal(draft.restore(), true); assert.equal(input.value, 'Fix the page'); assert.deepEqual([input.selectionStart, input.selectionEnd], [4, 7]);
  input = box('x'); draft = m.dictationDraft(input); draft.interim('y'); input.value = 'mine';
  assert.equal(draft.restore(), false, 'the person\'s own text is never undone'); assert.equal(input.value, 'mine');

  // Which recognizer: only the call's model on a ready GPU server, as Open Mic.
  const status = extra => async () => ({ acceleration: { configured: true }, call_model: 'small.en', models: [{ name: 'small.en', downloaded: true }], ...extra });
  const prepared = [];
  const cuda = async (url, init) => { prepared.push([url, JSON.parse(init.body)]); return { engine: 'cuda' }; };
  assert.deepEqual(await m.liveRecognition({ status: status(), request: cuda }), { model: 'small.en', backend: 'auto' });
  assert.deepEqual(prepared, [['/api/speech/prepare', { model: 'small.en', backend: 'auto' }]]);
  assert.equal(await m.liveRecognition({ status: status({ acceleration: { configured: false } }), request: cuda }), null, 'no GPU runtime: nothing rolls');
  assert.equal(await m.liveRecognition({ status: status({ models: [] }), request: cuda }), null, 'the model is not downloaded');
  assert.equal(await m.liveRecognition({ status: status(), request: async () => ({ engine: 'cpu' }) }), null, 'the CPU engine: nothing rolls');
  assert.equal(await m.liveRecognition({ status: async () => { throw new Error('down'); }, request: cuda }), null);

  // The samples in, words out: a second at a time; samples from before the recognizer was ready are not lost.
  const sent = [], words = [];
  let answer = 'hello';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const live = m.liveDictation({ onWords: text => words.push(text), recognize: () => gate.then(() => ({ model: 'small.en', backend: 'auto' })),
    send: async (wav, options) => { sent.push([wav.length, options.model, options.backend]); return { text: answer, segments: [{ text: answer, end_ms: 400 }], engine: 'cuda', timings: { recognition_ms: 50 } }; } });
  for (let i = 0; i < 25; i++) live.push(new Float32Array(640));   // 1 s in 40 ms blocks, before the recognizer is ready
  await tick();
  assert.equal(sent.length, 0, 'nothing is sent before the recognizer is ready');
  release(); await live.ready; await tick(); await tick();
  assert.deepEqual(sent[0], [16000, 'small.en', 'auto'], 'the held second goes first, to the call\'s recognizer');
  assert.deepEqual(words, ['hello']);
  answer = 'hello there';
  for (let i = 0; i < 25; i++) live.push(new Float32Array(640));
  await tick(); await tick();
  assert.equal(sent.at(-1)[0], 32000, 'the window grows with the next second'); assert.equal(words.at(-1), 'hello there');
  live.close(); answer = 'too late';
  for (let i = 0; i < 25; i++) live.push(new Float32Array(640));
  await tick(); await tick();
  assert.equal(words.at(-1), 'hello there', 'closed: nothing more is said');

  // No recognizer: samples are dropped and nothing is ever sent.
  let none = 0;
  const idle = m.liveDictation({ onWords: () => none++, recognize: async () => null, send: async () => { none++; return { text: 'x' }; } });
  for (let i = 0; i < 50; i++) idle.push(new Float32Array(640));
  await idle.ready; await tick();
  assert.equal(none, 0); assert.equal(idle.rolling, false);
  console.log('test_dictation_live.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
