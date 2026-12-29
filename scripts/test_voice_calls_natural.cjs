// The page's side of the natural voice in calls: a server-cut piece is spoken as it is, with its pace, and the offer of
// the rest is never part of what was heard. Plain node with fakes for the browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const strip = file => fs.readFileSync(file, 'utf8').replace(/^import .*$/gm, '');
  const asked = [];
  globalThis.requestAnimationFrame = () => 0; globalThis.cancelAnimationFrame = () => {};
  globalThis.readEvents = async (path, body, signal, onEvent) => { asked.push(body); onEvent({ sample_rate: 24000 }); onEvent({ audio: Buffer.alloc(480).toString('base64') }); };
  globalThis.createChunker = flush => ({ feed: flush, finish() {}, flushSentence() {}, reset() {} });
  globalThis._forSpeech = text => String(text);
  globalThis.api = async () => ({}); globalThis.el = () => ({}); globalThis.createSpeaker = () => ({});
  const context = { currentTime: 0, state: 'running', destination: {}, resume: async () => {}, suspend: async () => {}, close: async () => {},
    createAnalyser: () => ({ fftSize: 0, connect() {}, getFloatTimeDomainData() {} }),
    createBuffer: (c, size) => ({ duration: size / 24000, getChannelData: () => new Float32Array(size) }),
    createBufferSource: () => ({ connect() {}, start() {}, stop() {} }) };
  globalThis.AudioContext = function () { return context; };
  const { neuralSpeaker } = await import('data:text/javascript;base64,' + Buffer.from(strip('static/js/callVoice.js')).toString('base64'));
  const speaker = neuralSpeaker({}, () => ({ model: 'm', voice: 'v' }));
  await speaker.prepare(); speaker.reset();
  speaker.say('The point, said first.', { pace: 0.95 }); speaker.say("There's more in the chat. Want the rest?", { offer: true }); speaker.finish();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(asked[0], { text: 'The point, said first.', model: 'm', voice: 'v', pace: 0.95 });
  assert.equal('pace' in asked[1], false);
  context.currentTime = 10;
  assert.deepEqual(speaker.heard(), ['The point, said first.'], 'the offer is not part of the reply');
  const call = fs.readFileSync('static/js/agentCall.js', 'utf8');
  for (const part of [/event\.type==='speech'/, /!event\.planned\)speaker\.feed/, /\{typed,planned:plans\(\)\}/, /selectedSpeaker\(\)===localSpeaker/]) assert.match(call, part);
  assert.match(fs.readFileSync('static/js/callTransport.js', 'utf8'), /speech_plan:true/);
  speaker.cancel();   // or its level clock runs on
  console.log('voice calls natural: ok');
})().catch(error => { console.error(error); process.exit(1); });
