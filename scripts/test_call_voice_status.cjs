// The client halves of audit rows 3, 10 and 35: Reconnecting as the primary state, audio-stopped and job-cancelled as
// separate results, and the four engines apart. Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const load = async (file, prefix = '') => import('data:text/javascript;base64,' + Buffer.from(prefix + fs.readFileSync(file, 'utf8').replace(/^import .*;\r?\n/gm, '')).toString('base64'));
(async () => {
  const { reconnecting, engineRows, stopWords } = await load('static/js/callVoiceStatus.js');
  assert.equal(reconnecting({ state: 'reconnecting' }), true); assert.equal(reconnecting({ state: 'speaking' }), false); assert.equal(reconnecting(null), false);
  const rows = engineRows({ model: { name: 'gpt-x', kind: 'api' }, transcription: 'small.en', speaker: 'Kairos Voice', transport: 'turns' });
  assert.deepEqual(rows.map(r => r.id), ['model', 'transcription', 'speaker', 'transport']);
  assert.equal(rows[0].text, 'gpt-x (api)'); assert.equal(rows[3].text, 'This computer, turn by turn');
  assert.equal(engineRows({ model: { name: '' }, transcription: '', speaker: '', transport: 'phone' })[1].text, 'Not reported yet', 'never a guess');
  assert.equal(engineRows({ model: { name: 'm', kind: 'unknown' } })[0].text, 'm');
  assert.deepEqual(engineRows(null), []);
  assert.equal(stopWords({ audio: { stopped: true }, job: null }), 'Audio stopped.');
  assert.equal(stopWords({ audio: { stopped: true }, job: { result: 'cancelled' } }), 'Audio stopped. The task was cancelled.');
  assert.match(stopWords({ audio: { stopped: true }, job: { result: 'stopping' } }), /still winding down/, 'not cancelled until it says so');
  assert.doesNotMatch(stopWords({ audio: { stopped: true }, job: { result: 'stopping' } }), /was cancelled/);
  assert.match(stopWords({ audio: { stopped: false }, job: { result: 'finished' } }), /already quiet.*already finished/);
  assert.equal(stopWords(null), '');
  // callLine: reconnecting outranks everything but the call not being up.
  const chat = fs.readFileSync('static/js/chatCall.js', 'utf8');
  const body = chat.match(/export function callLine[\s\S]*?\n\}\n/)[0];
  const { callLine } = await import('data:text/javascript;base64,' + Buffer.from(body.replace('export function', 'export function')).toString('base64'));
  const live = { active: true, state: 'speaking', voiceState: 'reconnecting', micMuted: true };
  assert.equal(callLine(live).text, 'Reconnecting…'); assert.equal(callLine({ ...live, voiceState: '' }).text, 'You are muted. Type, or unmute.');
  assert.equal(callLine({ active: false, voiceState: 'reconnecting' }).text, 'Connecting…');
  // The wiring.
  const screen = fs.readFileSync('static/js/agentCall.js', 'utf8');
  for (const piece of [/voiceState: record\?\.voice\?\.state/, /\/engines`/, /state: event/, /\/stop`/, /stopWords\(result\)/, /callFeature\('voice_events'\)/, /callFeature\('voice_stop_results'\)/]) assert.match(screen, piece);
  assert.match(fs.readFileSync('static/js/chatCallSettings.js', 'utf8'), /chat-call-set-engines/);
  console.log('call voice status: ok');
})().catch(e => { console.error(e); process.exit(1); });
