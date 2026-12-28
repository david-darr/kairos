// Interrupt key and the hold-to-talk fallback (2.4.0 audit row 11). Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const load = async file => import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(file, 'utf8').replace(/^import .*;\r?\n/gm, '')).toString('base64'));

(async () => {
  const { duplexAssessment, interruptKey, supportsEchoCancellation, FALSE_BARGES_BEFORE_FALLBACK } = await load('static/js/callDuplex.js');
  assert.equal(duplexAssessment({}).fallback, false, 'a healthy call keeps listening over the voice');
  assert.equal(duplexAssessment({ falseBarges: 2 }).fallback, false);
  assert.equal(duplexAssessment({ falseBarges: FALSE_BARGES_BEFORE_FALLBACK }).why, 'leak');
  assert.equal(duplexAssessment({ falseBarges: 5, bargeIns: 1 }).fallback, false, 'it heard the person too: not a leak');
  assert.equal(duplexAssessment({ echoCancellation: false }).why, 'echo');
  assert.equal(duplexAssessment({ captureFailed: true }).why, 'capture');
  for (const why of [{ captureFailed: true }, { echoCancellation: false }, { falseBarges: 3 }]) assert.match(duplexAssessment(why).line, /hold to talk/);
  const key = (extra = {}) => ({ code: 'Escape', target: { tagName: 'DIV' }, ...extra });
  assert.equal(interruptKey(key(), { speaking: true }), true);
  assert.equal(interruptKey(key(), { busy: true }), true);
  assert.equal(interruptKey(key(), {}), false, 'nothing to interrupt');
  assert.equal(interruptKey(key({ target: { tagName: 'TEXTAREA' } }), { speaking: true }), false, 'typing is left alone');
  assert.equal(interruptKey(key({ repeat: true }), { speaking: true }), false);
  assert.equal(interruptKey(key({ ctrlKey: true }), { speaking: true }), false);
  assert.equal(interruptKey({ code: 'KeyA', target: {} }, { speaking: true }), false);
  assert.equal(supportsEchoCancellation({ getSupportedConstraints: () => ({ echoCancellation: false }) }), false);
  assert.equal(supportsEchoCancellation({ getSupportedConstraints: () => ({ echoCancellation: true }) }), true);
  assert.equal(supportsEchoCancellation(undefined), true);
  const screen = fs.readFileSync('static/js/agentCall.js', 'utf8');
  assert.match(screen, /interruptKey\(event/); assert.match(screen, /checkDuplex\(\)/); assert.match(screen, /callFeature\('voice_duplex_fallback'\)/);
  const { callFeatures, callFeature, _forgetCallFeatures } = await load('static/js/callFeatures.js');
  _forgetCallFeatures();
  assert.equal(await callFeature('voice_duplex_fallback', async () => ({ voice_duplex_fallback: true })), true);
  _forgetCallFeatures();
  assert.deepEqual(await callFeatures(async () => { throw new Error('older Kairos'); }), {});
  console.log('call duplex fallback: ok');
})().catch(error => { console.error(error); process.exit(1); });
