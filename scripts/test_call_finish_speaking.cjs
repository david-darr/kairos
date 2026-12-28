// "Finish speaking" on Kip's call page (2.4.0 audit row 27): sends what has been said now. Plain node over the real modules' text.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8');
(async () => {
  // The worklet: a finish message ends the open segment; in hold mode it releases the held speech.
  const processor = read('static/js/callAudioProcessor.js');
  const log = [];
  const body = processor.match(/if \(data\.type === 'finish'\) \{([^\n]*)\}/)[1];
  const run = (manual, active) => { log.length = 0; new Function('self', `const ctx = this; ${body.replace(/this\./g, 'ctx.')}`).call({ manual, held: { release: () => log.push('release') }, segmenter: { active, finish: () => log.push('finish') } }); return [...log]; };
  assert.deepEqual(run(false, true), ['finish'], 'automatic: the open segment ends now');
  assert.deepEqual(run(false, false), [], 'nothing being said: nothing is sent');
  assert.deepEqual(run(true, false), ['release'], 'hold to talk: the held speech is released');
  assert.match(read('static/js/callRecorder.js'), /finishNow\(\) \{ if \(!closed\) node\?\.port\.postMessage\(\{ type: 'finish' \}\); \}/);
  const screen = read('static/js/agentCall.js');
  assert.match(screen, /finishSpeaking: \(\) => \{ if \(!active \|\| microphoneMuted \|\| !speechActive \|\| !recorder\) return false; recorder\.finishNow\(\)/);
  assert.match(screen, /youSpeaking: !!speechActive && !microphoneMuted/);
  const kip = read('static/js/kipCall.js');
  assert.match(kip, /Finish speaking/); assert.match(kip, /callFeature\('call_finish_speaking'\)/); assert.match(kip, /finishSpeaking\?\.\(\)/);
  assert.match(kip, /stopButton\.hidden = !finishButton\.hidden \|\|/, 'Stop and Finish speaking are never both shown');
  console.log('call finish speaking: ok');
})().catch(e => { console.error(e); process.exit(1); });
