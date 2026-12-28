// Call settings (static/js/callSettings.js; Designs\Call setup\spec.md and the design chat's answers, 2026-12-18): the
// rows shared by a call's Call settings card and Settings › Speech and voice › Calls. Both start on; a change reaches
// every listener; other parts' rows (the Notch's) come first and may say null.
//   node scripts/test_call_settings.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callSettings.js'), 'utf8');
  const m = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  assert.deepEqual(m.CALL_SETTINGS.map(s => [s.title, s.sub]), [['Keep the call on top', 'Opens when you leave this tab'], ['Fading bubbles when minimised', ''], ['Private captions', 'On this screen only. Never saved.'], ['Save the transcript', 'Only you can see it']], 'the board\'s words');
  assert.deepEqual(m.CALL_GROUPS.map(g => [g.settings.join(), g.choice || '']), [['bubbles', ''], ['captions', 'captionSize'], ['transcript', 'keepDays']], 'three groups, in the board\'s order');
  assert.equal(m.callGroups(null), m.CALL_GROUPS, 'the desktop app: its groups as they were');
  assert.deepEqual(m.callGroups('auto').map(g => g.settings.join()), ['onTop', 'captions', 'transcript'], 'a browser: Keep the call on top in the place of the bubbles');
  assert.equal(m.callSetting('onTop'), true); assert.equal(m.callSetting('bubbles'), true); assert.equal(m.callSetting('transcript'), true); assert.equal(m.callSetting('captions'), true, 'all start on (today\'s behaviour)');
  // Choices: Text size medium and Keep it until deleted by default; only their own options are kept.
  assert.equal(m.callChoice('captionSize'), 'medium'); assert.equal(m.callChoice('keepDays'), '');
  assert.deepEqual(m.CALL_CHOICES.keepDays.options.map(o => o.label), ['Until I delete it', '30 days', '7 days']);
  const told = []; const stopChoices = m.onCallSetting((name, value) => told.push([name, value]));
  m.setCallChoice('keepDays', '30'); assert.equal(m.callChoice('keepDays'), '30'); assert.equal(store.get('kairos:call-keep-days'), '30');
  m.setCallChoice('keepDays', '14'); assert.equal(m.callChoice('keepDays'), '30', 'an unknown option is refused');
  m.setCallChoice('keepDays', ''); assert.equal(store.has('kairos:call-keep-days'), false, 'the default keeps nothing');
  m.setCallChoice('captionSize', 'large'); assert.equal(m.callChoice('captionSize'), 'large');
  store.set('kairos:call-caption-size', 'huge'); assert.equal(m.callChoice('captionSize'), 'medium', 'a stored value it does not know reads as the default');
  store.delete('kairos:call-caption-size'); stopChoices();
  assert.deepEqual(told, [['keepDays', '30'], ['keepDays', ''], ['captionSize', 'large']]);
  // The switches never move each other.
  m.setCallSetting('captions', false); assert.equal(m.callSetting('transcript'), true); m.setCallSetting('captions', true);
  const heard = [];
  const stop = m.onCallSetting((name, on) => heard.push([name, on]));
  m.setCallSetting('transcript', false);
  assert.equal(m.callSetting('transcript'), false); assert.equal(store.get('kairos:call-save-transcript'), 'off', 'kept on this device');
  m.setCallSetting('transcript', true); assert.equal(store.has('kairos:call-save-transcript'), false, 'on is the default: nothing kept');
  stop(); m.setCallSetting('bubbles', false);
  assert.deepEqual(heard, [['transcript', false], ['transcript', true]], 'every change is told, until stopped');
  assert.equal(m.callSetting('nonsense'), false); m.setCallSetting('nonsense', true); assert.equal(store.size, 1);
  // Other parts' rows: asked each time, in order; null, a throw or a non-node is left out.
  const made = [];
  m.addCallSettingRow(({ where }) => { made.push(where); return { row: 'notch', where }; });
  m.addCallSettingRow(() => null); m.addCallSettingRow(() => { throw new Error('x'); }); m.addCallSettingRow(async () => ({ row: 'late' }));
  assert.deepEqual(await m.extraCallSettingRows('card'), [{ row: 'notch', where: 'card' }, { row: 'late' }]);
  assert.deepEqual((await m.extraCallSettingRows('settings'))[0], { row: 'notch', where: 'settings' });
  assert.deepEqual(made, ['card', 'settings']);
  console.log('test_call_settings.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
