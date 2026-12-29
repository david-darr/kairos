// The call setup card's logic (2.4.0; static/js/chatCallSetup.js, callDefaults.js voiceLost, electron/call-setup.js):
// what the card says for each need on each kind of machine, when the chosen voice counts as lost, whether the
// microphone can be tried without asking, and what the desktop shell opens. No browser, no Electron.
// Run: node scripts/test_chat_call_setup.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shell = require('../electron/call-setup.js');
const load = (name, head = '') => import('data:text/javascript;base64,' + Buffer.from(head + fs.readFileSync(path.join(__dirname, '..', 'static', 'js', name), 'utf8').replace(/^import .*$/gm, '')).toString('base64'));

(async () => {
  const { setupCard, setupPlace, microphoneOpens, DOWNLOAD_PAGE } = await load('chatCallSetup.js', 'const el = () => ({}), CALL_ICONS = {};\n');
  const { voiceLost, pickVoice } = await load('callDefaults.js');
  const MB = 1048576, labels = card => card.buttons.map(b => b.label + (b.gold ? ' *' : b.quiet ? ' (quiet)' : ''));

  // Where the page runs.
  assert.equal(setupPlace(null), 'browser'); assert.equal(setupPlace({}), 'browser', 'a shell without the bridge (a remote window) is a browser');
  assert.equal(setupPlace({ callSetup: { platform: 'win32' } }), 'win32'); assert.equal(setupPlace({ callSetup: { platform: 'darwin' } }), 'darwin');
  assert.equal(setupPlace({ callSetup: { platform: 'linux' } }), 'other');

  // The download: plain line, no gold button, focus on Cancel, the megabytes and the percentage.
  let card = setupCard({ kind: 'download', completed: 212 * MB, total: 466 * MB, gpuLink: true }, 'win32');
  assert.deepEqual([card.tone, card.tile, card.icon, card.title, card.focus, card.link], ['plain', 'gold', 'download', 'Getting voice ready', 'cancel', true]);
  assert.deepEqual(card.progress, { percent: 45, known: true, left: '212 of 466 MB', right: '45%' });
  assert.deepEqual(labels(card), ['Stop download (quiet)', 'Cancel']);
  assert.deepEqual(setupCard({ kind: 'download', completed: 0, total: 0 }).progress, { percent: 0, known: false, left: 'Starting…', right: '' });
  assert.equal(setupCard({ kind: 'download' }).link, false, 'no link unless a suitable graphics card was found');
  assert.equal(setupCard({ kind: 'download', completed: 999 * MB, total: 466 * MB }).progress.percent, 100, 'never past the end');
  assert.equal(setupCard({ kind: 'download', completed: 465.9 * MB, total: 466 * MB }).progress.percent, 99, 'not 100% until it is all there');

  card = setupCard({ kind: 'download-failed' });
  assert.deepEqual([card.tone, card.tile, card.title, card.text, card.focus], ['gold', 'red', 'The voice download stopped', 'Check your internet connection.', 'retry']);
  assert.deepEqual(labels(card), ['Cancel', 'Try again *']);

  // The microphone: the line for the machine it runs on; Open settings only where there is a page to open.
  const mic = place => setupCard({ kind: 'mic-blocked' }, place);
  assert.equal(mic('win32').inset, 'Settings › Privacy & security › Microphone › Let desktop apps access your microphone');
  assert.equal(mic('darwin').inset, 'System Settings › Privacy & Security › Microphone › Kairos');
  assert.equal(mic('browser').inset, 'The icon left of the address › Microphone › Allow');
  assert.equal(mic('other').inset, "Allow the microphone for Kairos in your system's sound or privacy settings.");
  for (const place of ['win32', 'darwin']) { assert.deepEqual(labels(mic(place)), ['Cancel', 'Try again', 'Open settings *']); assert.equal(mic(place).focus, 'micSettings'); }
  for (const place of ['browser', 'other']) assert.deepEqual(labels(mic(place)), ['Cancel', 'Try again *']);
  assert.equal(mic('win32').text, 'Kairos is not allowed to use it. Turn it on in your system settings, then try again.');
  assert.equal(mic('browser').text, 'This browser is not allowed to use it on this page. Allow it, then try again.');
  assert.equal(mic('win32').title, 'The microphone is blocked');

  card = setupCard({ kind: 'speech-missing' }, 'win32');
  assert.deepEqual([card.title, card.text, card.tile], ['Calls are not available in this copy of Kairos', 'Voice recognition is missing. Update Kairos to call.', 'gold']);
  assert.deepEqual(labels(card), ['Close', 'Update Kairos *']);
  assert.equal(setupCard({ kind: 'speech-missing' }, 'browser').text, 'Voice recognition is missing on the computer that runs Kairos. Update Kairos there to call.');
  assert.match(DOWNLOAD_PAGE, /^https:\/\/www\.kairos-agents\.com\//);

  card = setupCard({ kind: 'voice', where: 'http://127.0.0.1:17493', what: 'no answer', gpuLink: true });
  assert.deepEqual([card.title, card.inset, card.link], ['The voice is not connected', 'http://127.0.0.1:17493 · no answer', true]);
  assert.deepEqual(labels(card), ['Cancel', 'Voice settings', 'Use the built-in voice *']);

  // The other blocks in the engine: the same card, the spec's words.
  for (const [kind, title, text, buttons] of [
    ['no-model', 'Calls need a model', 'Add one, then call again.', ['Cancel', 'Add a model *']],
    ['no-mic-window', 'This window cannot use a microphone', 'Open Kairos in the desktop app to call.', ['Close']],
    ['no-voice', 'This device has no voice', 'Add one in your system speech settings, then call again.', ['Cancel', 'Voice settings *']],
    ['not-answering', 'The call could not get ready', 'Check that Kairos is running, then try again.', ['Cancel', 'Try again *']],
    ['tap', 'Tap to start the call', 'One tap lets Kairos use your microphone and speaker.', ['Cancel', 'Start *']]]) {
    card = setupCard({ kind, text: 'the engine\'s own sentence' });
    assert.deepEqual([card.title, card.text, labels(card)], [title, text, buttons], kind);
  }
  card = setupCard({ kind: 'realtime', text: 'GPT-Live sends your audio to OpenAI on your key, about $0.05 a minute.' });
  assert.deepEqual([card.title, labels(card)], ['GPT-Live sends your audio to OpenAI on your key, about $0.05 a minute', ['Cancel', 'Continue *']]);
  // No microphone at all has its own words; any other failure keeps the engine's sentence (David, 2026-12-17).
  card = setupCard({ kind: 'no-mic', text: 'No microphone was found. Plug one in, then try again.' });
  assert.deepEqual([card.title, card.text, card.icon, labels(card)], ["Kairos can't find a microphone", 'Plug one in or choose one in Settings, then try again.', 'micOff', ['Cancel', 'Try again *']]);
  card = setupCard({ kind: 'other', text: 'The call could not reach the model.' });
  assert.deepEqual([card.title, card.text, labels(card)], ['The call could not start', 'The call could not reach the model.', ['Cancel', 'Try again *']]);
  // An account that may not download the voice: the words, and nothing to download or stop with.
  card = setupCard({ kind: 'need-admin' });
  assert.deepEqual([card.title, card.text, card.tile, card.progress, card.link, labels(card)], ['The voice is not downloaded yet', 'Ask an administrator for this computer to download the voice.', 'gold', null, false, ['Close']]);
  // Every card: at most one gold button, always last; something to focus.
  card = setupCard({ kind: 'voice-offer', name: 'pocket', sizeMb: 147 });
  assert.equal(card.text, 'Eight natural voices that speak on this computer. One download, 147 MB.'); assert.deepEqual(card.buttons.map(b => [b.id, b.label]), [['cancel', 'Cancel'], ['skip', 'Call without them'], ['retry', 'Download']]);
  card = setupCard({ kind: 'voice-download', name: 'pocket', completed: 73.5 * 1048576, total: 147 * 1048576 });
  assert.equal(card.progress.percent, 50); assert.deepEqual(card.buttons.map(b => b.id), ['cancel', 'skip'], 'the call need not wait for it');
  for (const kind of ['voice-offer', 'voice-download', 'voice-download-failed', 'download', 'download-failed', 'mic-blocked', 'speech-missing', 'voice', 'no-model', 'no-mic-window', 'no-voice', 'not-answering', 'realtime', 'tap', 'need-admin', 'no-mic', 'other'])
    for (const place of ['win32', 'darwin', 'browser', 'other']) {
      const made = setupCard({ kind, text: 'x' }, place), golds = made.buttons.filter(b => b.gold);
      assert.ok(golds.length <= 1, `${kind}: one gold button at most`); if (golds.length) assert.equal(made.buttons.at(-1), golds[0], `${kind}: gold is last`);
      assert.ok(made.buttons.some(b => b.id === made.focus), `${kind}: focus is on one of its buttons`);
      assert.ok(made.buttons.some(b => b.id === 'cancel'), `${kind}: there is always a way out`);
    }

  // The chosen voice is lost only when it was chosen.
  const down = protocol => ({ url: protocol === 'kokoro' || protocol === 'elevenlabs' ? '' : 'http://127.0.0.1:17493', protocol, voices: [], models: [], error: 'Local voice server unavailable.' });
  const up = { url: '', protocol: 'kokoro', voices: [{ id: 'default' }], models: ['kokoro'] };
  assert.equal(voiceLost({}, up), null, 'the voice answers'); assert.equal(voiceLost({ provider: 'neural', model: 'kokoro', voice: 'default' }, up), null);
  assert.equal(voiceLost({}, down('kokoro')), null, 'never chose a voice: the built-in voice, no card');
  assert.equal(voiceLost({}, null), null); assert.equal(voiceLost(undefined, undefined), null);
  assert.equal(voiceLost({ provider: 'device' }, down('voicebox')), null, 'chose the device voice: no card');
  assert.deepEqual(voiceLost({ provider: 'neural' }, down('kokoro')), { where: 'Kokoro', what: 'not downloaded' }, 'an engine is named');
  assert.deepEqual(voiceLost({}, down('voicebox')), { where: 'http://127.0.0.1:17493', what: 'no answer' }, 'a connected server shows its address');
  assert.deepEqual(voiceLost({ provider: 'neural' }, down('elevenlabs')), { where: 'ElevenLabs', what: 'no answer' });
  assert.deepEqual(voiceLost({}, { protocol: 'compatible', voices: [], models: [] }), { where: 'The voice server', what: 'no answer' });
  assert.deepEqual(pickVoice({}, { provider: 'neural' }, down('voicebox')), { provider: 'device', model: '', voice: '' }, 'and the built-in voice is what the call would use');

  // Trying the microphone when the window has focus back: never where it would ask the person again.
  const media = (ok = true) => { const seen = { opened: 0, stopped: 0 }; return { seen, getUserMedia: async () => { if (!ok) throw new Error('NotAllowedError'); seen.opened++; return { getTracks: () => [{ stop: () => seen.stopped++ }] }; } }; };
  const says = state => ({ query: async () => ({ state }) });
  let m = media(); assert.equal(await microphoneOpens('win32', m, says('granted')), true); assert.deepEqual(m.seen, { opened: 1, stopped: 1 }, 'opened and closed again at once');
  m = media(); assert.equal(await microphoneOpens('browser', m, says('prompt')), false); assert.equal(m.seen.opened, 0, 'a browser that would ask is not tried');
  m = media(); assert.equal(await microphoneOpens('browser', m, says('denied')), false); assert.equal(m.seen.opened, 0);
  m = media(); assert.equal(await microphoneOpens('win32', m, says('denied')), false); assert.equal(m.seen.opened, 0);
  m = media(); assert.equal(await microphoneOpens('browser', m, says('granted')), true);
  m = media(); assert.equal(await microphoneOpens('darwin', m, undefined), true, 'the desktop app never asks, so it just tries');
  m = media(); assert.equal(await microphoneOpens('browser', m, { query: async () => { throw new Error('unsupported'); } }), false);
  assert.equal(await microphoneOpens('win32', media(false), says('granted')), false, 'still blocked');
  assert.equal(await microphoneOpens('win32', undefined, says('granted')), false, 'no microphone API at all');

  // The desktop shell: fixed pages, from the app's own window only, and the updater's honest answer.
  assert.equal(shell.micPage('win32'), 'ms-settings:privacy-microphone'); assert.match(shell.micPage('darwin'), /^x-apple\.systempreferences:.*Privacy_Microphone$/);
  assert.equal(shell.micPage('linux'), null);
  const run = async ({ platform = 'win32', mine = true, update = async () => true, open = async () => {} } = {}) => {
    const handlers = {}, opened = [];
    shell.install({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, shell: { openExternal: async url => { opened.push(url); await open(); } }, fromAppTopFrame: () => mine, checkForUpdate: update, platform });
    return { mic: await handlers['call-setup:mic-settings']({}, 'file:///C:/Windows/System32/calc.exe'), update: await handlers['call-setup:update']({}), opened };
  };
  assert.deepEqual(await run(), { mic: { ok: true }, update: { ok: true }, opened: ['ms-settings:privacy-microphone'] }, 'a value from the page is never opened');
  assert.deepEqual(await run({ mine: false }), { mic: { ok: false }, update: { ok: false }, opened: [] }, 'another frame or window gets nothing');
  assert.deepEqual(await run({ platform: 'linux' }), { mic: { ok: false }, update: { ok: true }, opened: [] });
  assert.deepEqual((await run({ update: async () => false })).update, { ok: false }, 'a development copy has no updater');
  assert.deepEqual((await run({ update: async () => { throw new Error('offline'); } })).update, { ok: false });
  assert.deepEqual((await run({ open: async () => { throw new Error('no handler'); } })).mic, { ok: false });
  console.log('test_chat_call_setup.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
