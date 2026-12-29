// A call in a chat (static/js/chatCall.js): the call bar's one line per state, the clock, the card's summary and the
// transcript as copied text. Pure functions, no page. Run: node scripts/test_chat_call.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'static', 'js', name), 'utf8');
  // The words for the work (callWork.js), with the chat's own steps (chatWorkModel.js) put in front of it.
  const inline = text => text.replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const words = `const { workStep, workingWords } = (() => { ${inline(read('chatWorkModel.js'))}\n${inline(read('callWork.js'))}\nreturn { workStep, workingWords }; })();\n`;
  const { workStep, workingWords } = await import('data:text/javascript;base64,' + Buffer.from(words + 'export { workStep, workingWords };').toString('base64'));
  const source = words + read('chatCall.js')
    .replace(/^import .*$/gm, '').replace(/^/, 'const spokenLines = () => ({}), paintMute = () => {}, api = globalThis.__api, el = () => ({}), toast = () => {}, agentCall = () => ({}), callSettingsCard = () => ({}), callSetting = name => globalThis.__setting?.[name] ?? true, callChoice = name => globalThis.__choice?.[name] ?? "", onCallSetting = fn => { (globalThis.__settingFns ||= []).push(fn); };\n');
  let asked = 0, answer = { chat_calls: true };
  globalThis.__api = async () => { asked++; if (answer instanceof Error) throw answer; return answer; };
  const mod = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const on = { active: true, state: 'listening', micMuted: false, voiceMuted: false, hearing: '', working: false };
  const line = (patch, options) => mod.callLine({ ...on, ...patch }, options);

  assert.deepEqual(line({ active: false }), { state: 'connecting', text: 'Connecting…', own: false });
  assert.equal(line({ active: false, error: 'No microphone was found.' }).text, 'No microphone was found.');
  assert.deepEqual(line({}), { state: 'listening', text: 'Listening…', own: false });
  assert.equal(line({}, { speakingNow: true }).state, 'you', 'the light widens as soon as you are heard');
  assert.deepEqual(line({ hearing: 'The product page' }), { state: 'you', text: 'The product page', own: true });
  assert.equal(line({ state: 'speaking', hearing: 'left over' }).text, 'Kairos is speaking…');
  assert.equal(line({ state: 'thinking' }).text, 'Thinking…', 'an answer on its way is not work');
  assert.equal(line({ working: true }).text, 'Working…');
  // What is being done, in plain words: the step running now, else the work by its name.
  assert.equal(line({ working: true, workTitle: 'Make the  garden list.' }).text, 'Working · Make the garden list');
  assert.equal(line({ state: 'thinking', working: true, workTitle: 'Make the garden list', workStep: 'Reading beds.md' }).text, 'Working · Reading beds.md');
  assert.equal(workingWords({ working: true, workTitle: 'Plan the beds and '.repeat(9) }).length <= 72, true, 'a long name is cut at a word'); assert.match(workingWords({ working: true, workTitle: 'Plan the beds and '.repeat(9) }), /[a-z]…$/);
  assert.equal(line({ state: 'speaking', working: true, workTitle: 'Make the garden list' }).text, 'Kairos is speaking…', 'the voice does not wait for the work, nor does its line');
  assert.equal(workStep(null), ''); assert.equal(workStep({ status: 'done', toolSteps: [] }), ''); assert.equal(workStep({ status: 'processing', toolSteps: [] }), '');
  assert.equal(line({ working: true }).state, 'working');
  // The speaker went away (Voice §4): the voice is off until turned on, and the line says so first, even over Muted.
  assert.deepEqual(line({ routeLost: 'headphones', voiceMuted: true, micMuted: true }), { state: 'muted', text: 'Your headphones were disconnected. Turn the voice on to hear Kairos here.', own: false });
  assert.equal(line({ routeLost: 'speaker', voiceMuted: true }).text, 'Your speaker was disconnected. Turn the voice on to hear Kairos here.');
  assert.equal(line({ routeLost: 'speaker', voiceMuted: false }).text, 'Listening…', 'once the voice is on again, the call goes on');
  // Muted wins over everything: nothing is heard, so the line says how to be heard.
  for (const patch of [{}, { state: 'speaking' }, { working: true }, { hearing: 'x' }]) {
    assert.deepEqual(line({ ...patch, micMuted: true }), { state: 'muted', text: 'You are muted. Type, or unmute.', own: false });
  }
  // Muting only the voice changes nothing in the line.
  assert.equal(line({ voiceMuted: true }).text, 'Listening…');

  assert.equal(mod.callClock(252), '4:12'); assert.equal(mod.callClock(0), '0:00'); assert.equal(mod.callClock(59.6), '1:00');
  assert.equal(mod.callClock(-3), '0:00'); assert.equal(mod.callClock('x'), '0:00'); assert.equal(mod.callClock(3725), '62:05');
  assert.equal(mod.cardSummary('**Call summary.** You asked. It answered.'), 'You asked. It answered.');
  assert.equal(mod.cardSummary('Plain.'), 'Plain.'); assert.equal(mod.cardSummary(null), '');

  const lines = [{ at: 2, who: 'you', text: 'Hello' }, { at: 6, who: 'kairos', text: 'Hi.' },
    { at: 6, who: 'work', title: 'Look', commands: 3, steps: 3 }, { at: 9, who: 'work', title: 'Read', commands: 0, steps: 1 },
    { at: 10, who: 'work', title: 'Think it over', commands: 0, steps: 0 }, { at: 150, who: 'you', text: 'Typed this', typed: true }];
  assert.equal(mod.transcriptText({ lines }), ['0:02  You: Hello', '0:06  Kairos: Hi.', '      Ran 3 commands', '      Took 1 step',
    '      Think it over', '2:30  You (typed): Typed this'].join('\n'));
  assert.equal(mod.transcriptText({ lines: [], transcript: '**You:** Hello' }), 'You: Hello', 'an older call keeps its saved text');
  assert.equal(mod.transcriptText(null), '');

  // The server decides whether a chat can take a call; it is asked once, and an older server (no route) means no.
  assert.equal(await mod.chatCallsOn(globalThis.__api), true); assert.equal(await mod.chatCallsOn(globalThis.__api), true); assert.equal(asked, 1);
  mod._forgetFeatures(); answer = { chat_calls: false }; assert.equal(await mod.chatCallsOn(globalThis.__api), false);
  mod._forgetFeatures(); answer = new Error('404'); assert.equal(await mod.chatCallsOn(globalThis.__api), false);
  mod._forgetFeatures(); answer = null; assert.equal(await mod.chatCallsOn(globalThis.__api), false);
  // "Save the transcript" off: told to the server once when a call starts, and again on any change during it.
  const sent = [], listeners = {};
  const doc = { addEventListener: (name, fn) => { listeners[name] = fn; } };
  const request = async (url, options) => { sent.push([url, JSON.parse(options.body)]); return {}; };
  globalThis.__setting = { transcript: false };
  mod.keepTranscriptChoice(doc, request);
  listeners['kairos:chat-call-state']({ detail: { active: true, callId: 'k1' } });
  listeners['kairos:chat-call-state']({ detail: { active: true, callId: 'k1', state: 'speaking' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sent, [['/api/agent-calls/k1/transcript', { keep: false }]], 'once per call, when it starts with the switch off');
  globalThis.__settingFns.at(-1)('transcript', true); globalThis.__settingFns.at(-1)('bubbles', false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sent.at(-1), ['/api/agent-calls/k1/transcript', { keep: true }], 'switched on mid-call: told; other switches: not');
  assert.equal(sent.length, 2);
  listeners['kairos:chat-call-state']({ detail: { active: false, callId: 'k1' } }); globalThis.__settingFns.at(-1)('transcript', false);
  assert.equal(sent.length, 2, 'no call on: nothing to tell');
  globalThis.__setting = { transcript: true };
  listeners['kairos:chat-call-state']({ detail: { active: true, callId: 'k2' } });
  assert.equal(sent.length, 2, 'a call started with the switch on: nothing sent (the server keeps it by default)');
  // Keep it: its own request (a server without keep_days refuses unknown fields and must still take `keep`).
  globalThis.__choice = { keepDays: '7' };
  listeners['kairos:chat-call-state']({ detail: { active: true, callId: 'k3' } });
  assert.deepEqual(sent.at(-1), ['/api/agent-calls/k3/transcript', { keep_days: 7 }], 'a call started with Keep it 7 days says so');
  globalThis.__settingFns.at(-1)('keepDays', '');
  assert.deepEqual(sent.at(-1), ['/api/agent-calls/k3/transcript', { keep_days: null }], 'back to Until I delete it');
  globalThis.__choice = undefined;
  console.log('test_chat_call.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
