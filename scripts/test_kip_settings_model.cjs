// Kip's settings and its custom face, as data (2026-12-04): plain-Node checks of static/js/kipSettingsModel.js (no DOM, storage or
// network) and of the framing maths the picture editor reuses from botsAvatarEditor.js.
// Run: node scripts/test_kip_settings_model.cjs
//   - the settings groups, the approval levels, call mode (realtime only when a realtime voice is connected), the voice list
//   - standing instructions: the byte counter (UTF-8, not characters) and the drift rule that keeps the editor closed
//   - the picture check: only PNG, JPEG and WebP up to 10 MB, never SVG, GIF, HTML or an empty file; the sentence for each
//   - the crop: zoom and focus stay inside their range, a drag moves the picture the way the pointer goes
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', name)).href);
const passed = [];
const check = (name, fn) => Promise.resolve().then(fn).then(() => passed.push(name));

(async () => {
  const M = await load('kipSettingsModel.js');
  const E = await load('botsAvatarEditor.js');
  await check('five groups, in order', () => assert.deepEqual(M.SETTING_GROUPS.map(g => g.title), ['Look', 'Voice and calls', 'Behaviour', 'Notifications and proactive', 'Data and memory']));
  await check('the approval levels are the bot\'s own five, and an unknown one reads as full access', () => {
    assert.deepEqual(M.APPROVALS.map(a => a.value), ['full', 'auto', 'ask', 'edits', 'custom']);
    assert.equal(M.approvalOf('ask').label, 'Ask first');
    assert.equal(M.approvalOf('nonsense').value, 'full');
  });
  await check('the level shown is the one in force: Kip is stored at Edits and works at Full until the person picks', () => {
    assert.equal(M.levelOf({ approval_mode: 'edits', approval_in_force: 'full' }), 'full');
    assert.equal(M.levelOf({ approval_mode: 'edits', approval_in_force: 'edits' }), 'edits');
    assert.equal(M.levelOf({ approval_mode: 'ask' }), 'ask', 'a server that does not say');
    assert.equal(M.levelOf(null), 'full');
  });
  await check('call mode: realtime only when a realtime voice is connected; the old "live" reads as realtime', () => {
    assert.deepEqual(M.callModeOf({ call_mode: 'realtime' }, []), { value: 'turns', realtimeAvailable: false });
    assert.deepEqual(M.callModeOf({ call_mode: 'live' }, [{ provider: 'openai_live' }]), { value: 'realtime', realtimeAvailable: true });
    assert.equal(M.callModeOf({}, null).value, 'turns');
    assert.equal(M.callModeOf({ call_mode: 'local' }, []).value, 'local');
  });
  await check('voices: none connected is an empty list, names fall back to ids', () => {
    assert.deepEqual(M.voiceChoices(null), []);
    assert.deepEqual(M.voiceChoices({ voices: [{ id: 'af_bella', name: 'Bella' }, { id: 'x' }, 'plain'] }), [{ id: 'af_bella', name: 'Bella' }, { id: 'x', name: 'x' }, { id: 'plain', name: 'plain' }]);
  });
  await check('standing instructions count bytes, not characters, and a drifted file keeps the editor closed', () => {
    assert.equal(M.soulFacts('héllo', null).used, 6);
    assert.equal(M.soulFacts('a'.repeat(24001), null).over, true);
    assert.equal(M.soulFacts('x', { in_sync: true }).drift, 'same');
    assert.equal(M.soulFacts('x', { in_sync: false, file_text: 'y' }).drift, 'file-differs');
    assert.equal(M.soulFacts('x', { in_sync: false, file_text: null }).drift, 'file-missing');
    assert.match(M.soulFacts('abc').text, /^3 \/ 24,000 bytes$/);
  });
  await check('the daily limit line', () => {
    assert.equal(M.runsLine({ daily_run_cap: 24, runs_today: 3 }).text, '24 a day, 3 used today');
    assert.equal(M.runsLine({}).cap, 12);
  });
  await check('the picture check: PNG, JPEG and WebP only, 10 MB at most', () => {
    const ok = (type, size = 1000) => M.checkPicture({ type, size });
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) assert.equal(ok(type), '', type);
    for (const type of ['image/svg+xml', 'image/gif', 'text/html', 'application/pdf', '', 'image/png; charset=x']) assert.match(ok(type), /PNG, JPEG or WebP/, type || '(none)');
    assert.match(ok('image/png', 0), /empty/);
    assert.match(ok('image/png', 10 * 1024 * 1024 + 1), /larger than 10 MB/);
    assert.equal(ok('image/png', 10 * 1024 * 1024), '');
    assert.match(M.checkPicture(null), /Choose a picture/);
    assert.deepEqual([...M.PICTURE_TYPES], ['image/png', 'image/jpeg', 'image/webp']);
  });
  await check('the picture in words, and the sizes it is previewed at', () => {
    assert.equal(M.pictureWords({ shape: 'rounded' }), 'A picture, rounded');
    assert.equal(M.pictureWords({ shape: 'kip' }), 'A picture, kip shape');
    assert.equal(M.pictureWords(null), '');
    assert.deepEqual([...M.FACE_SIZES], [64, 44, 22]);
  });
  await check('the crop stays in range and a drag moves the picture with the pointer', () => {
    const base = E.cleanFraming({ asset_id: 'a'.repeat(32), shape: 'circle', zoom: 2, focus_x: 0.5, focus_y: 0.5 });
    assert.equal(E.cleanFraming({ ...base, zoom: 9 }).zoom, 3);
    assert.equal(E.cleanFraming({ ...base, zoom: 0 }).zoom, 1);
    assert.equal(E.cleanFraming({ ...base, focus_x: -3 }).focus_x, 0);
    assert.equal(E.cleanFraming({ ...base, shape: 'triangle' }).shape, 'circle');
    assert.equal(E.cleanFraming({ asset_id: '../../x' }), null, 'an asset id that is not a stored picture is no picture');
    const dragged = E.framingForDrag(base, 20, 0, 100);
    assert.ok(dragged.focus_x < base.focus_x, 'dragging right moves the picture right, so the focus goes left');
    assert.equal(E.framingForDrag(base, 10000, 10000, 100).focus_x, 0);
    assert.deepEqual(Object.keys(E.applyBody(base)).sort(), ['asset_id', 'focus_x', 'focus_y', 'shape', 'zoom']);
  });
  console.log(`kip settings model: ${passed.length} checks passed\n  ` + passed.join('\n  '));
})().catch(error => { console.error(error); process.exit(1); });
