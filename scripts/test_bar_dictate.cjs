// Dictate where it did nothing or kept the microphone: New bot and Automations (static/js/barDictate.js), Studio's editor
// (tabs/studio/view.js). The real modules with a stand-in recorder; no microphone. Run: node scripts/test_bar_dictate.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { relaunch, makePage, settle } = require('./fixtures/tiny-dom.cjs');
relaunch(__filename);
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function voice() {
  const mics = [], state = { status: { engine_available: true, active_model: 'm' }, starting: null };
  return { mics, state, api: { isRecordingSupported: () => true, getSpeechStatus: async () => state.status, transcribeBlob: async () => 'every weekday at nine',
    createRecorder: () => { const m = { on: false, start: async () => { await state.starting; m.on = true; }, stop: async () => { m.on = false; return {}; }, cancel: () => { m.on = false; } }; mics.push(m); return m; } } };
}
(async () => {
  const v = voice(), said = [];
  const page = makePage({ stubs: { 'voiceInput.js': v.api, 'api.js': { toast: text => said.push(text) } } });
  const { attachBarDictate } = await page.run('barDictate.js');
  const mic = page.document.createElement('button'), input = page.document.createElement('textarea'); page.document.body.append(mic, input);
  let grew = 0; input.addEventListener('input', () => grew++); input.value = 'Remind me';
  let stop = attachBarDictate(mic, input);
  assert.equal(mic.hidden, false, 'offered in the desktop app, which has no speech recognition of its own');
  mic.click(); mic.click(); await settle();
  assert.equal(v.mics.length, 1, 'two quick presses open one microphone'); assert.equal(v.mics[0].on, true); assert.equal(mic.getAttribute('aria-pressed'), 'true');
  mic.click(); await settle();
  assert.equal(v.mics[0].on, false); assert.equal(input.value, 'Remind me every weekday at nine'); assert.equal(grew, 1, 'the page hears of the new words'); assert.equal(mic.getAttribute('aria-pressed'), 'false');
  mic.click(); await settle(); stop(); assert.equal(v.mics[1].on, false, 'leaving the page turns the microphone off');
  // Left while the microphone was still starting.
  const late = page.document.createElement('button'); let go; v.state.starting = new Promise(resolve => { go = resolve; });
  stop = attachBarDictate(late, input); late.click(); await settle(); stop(); go(); await settle(); assert.equal(v.mics.at(-1).on, false);
  // No speech model yet: said, not silent.
  v.state.starting = null; v.state.status = { engine_available: true }; const none = page.document.createElement('button');
  attachBarDictate(none, input); none.click(); await settle(); assert.match(said.at(-1), /Set up speech recognition in Settings/);

  // Its box folded away and opened again (Automations): the microphone goes off, also while starting, and can start again.
  v.state.status = { engine_available: true, active_model: 'm' }; const folds = page.document.createElement('button'); const fold = attachBarDictate(folds, input);
  folds.click(); await settle(); fold(); assert.equal(v.mics.at(-1).on, false); assert.equal(folds.getAttribute('aria-pressed'), 'false');
  let count = v.mics.length; folds.click(); await settle(); assert.equal(v.mics.length, count + 1); assert.equal(v.mics.at(-1).on, true); fold();
  let first; v.state.starting = new Promise(resolve => { first = resolve; }); folds.click(); await settle(); fold(); v.state.starting = null;
  folds.click(); await settle(); first(); await settle(); assert.deepEqual(v.mics.slice(-2).map(m => m.on), [false, true], 'the one it was starting stays off, the new one is on'); fold();
  const auto = read('static/js/views/botsAutomations.js'), at = auto.indexOf('  function toggleComposer(open)'), mics = [];
  const toggle = new Function('state', 'composer', 'newButton', 'buildComposer', `${auto.slice(at, auto.indexOf("  newButton.addEventListener", at))}; return toggleComposer;`)(
    { composerOpen: true, stopDictate: () => mics.push('off') }, { childElementCount: 1, querySelector: () => null }, { setAttribute() {} }, () => {});
  toggle(false); assert.deepEqual(mics, ['off'], 'folding the box turns the microphone off'); toggle(true); assert.equal(mics.length, 1);

  for (const file of ['static/js/botsMakePage.js', 'static/js/views/botsAutomations.js']) {
    const text = read(file);
    assert.doesNotMatch(text, /SpeechRecognition/, `${file}: the browser's recognition does nothing in the desktop app`);
    assert.match(text, /attachBarDictate\(bar\.mic, bar\.input\)/); assert.match(text, /[sS]topDictate\?*\.*\(\)/, `${file}: the microphone goes with the page`);
  }

  // Studio's editor: its own microphone button, cut out of the view and run with the same stand-ins.
  const view = read('tabs/studio/view.js');
  const from = view.indexOf('let recorder = null'), to = view.indexOf('// Row 29 (studio_scoped_edits)', from);
  const block = view.slice(from, to).replace("await import('/static/js/voiceInput.js')", 'VOICE');
  const cleanup = view.slice(view.lastIndexOf('  return () => {\n    disposed = true; mountGeneration++;'.replace(/\n/g, view.includes('\r\n') ? '\r\n' : '\n')));
  assert.match(cleanup.slice(0, 900), /stopMic\(\)/, 'leaving the editor turns the microphone off');
  assert.ok(cleanup.indexOf('stopMic()') < cleanup.indexOf('dispose?.('), 'before anything else is put away, which could fail');
  const s = voice(), button = page.document.createElement('button'), box = page.document.createElement('textarea');
  const run = new Function('mic', 'box', 'VOICE', 'guarded', 'toast', 'sizeBox', `let disposed = false, stopMic = () => {}; ${block}; return () => { disposed = true; stopMic(); };`);
  const leave = run(button, box, s.api, fn => fn(), () => {}, () => {});
  button.click(); button.click(); await settle(); assert.equal(s.mics.length, 1, 'one microphone, however often it is pressed'); assert.equal(s.mics[0].on, true);
  leave(); assert.equal(s.mics[0].on, false);
  let ready; s.state.starting = new Promise(resolve => { ready = resolve; });
  const slow = page.document.createElement('button'), leaveSlow = run(slow, box, s.api, fn => fn(), () => {}, () => {});
  slow.click(); await settle(); leaveSlow(); ready(); await settle(); assert.equal(s.mics.at(-1).on, false, 'left while it was starting');
  console.log('PASS: Dictate in New bot, Automations and Studio');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
