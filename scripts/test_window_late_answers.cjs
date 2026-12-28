// An answer that comes late changes nothing that has moved on (beta review, 2026-12-24): a poll sent before a save, a screen picked
// after the call ended, words typed for another made thing. node scripts/test_window_late_answers.cjs
const assert = require('node:assert/strict');
const { Node, document, el, load, between, run, later, wait, suite } = require('./fixtures/window-fakes.cjs');
const { check, run: go } = suite('window late answers');

check('editor: a poll sent before a save does not put the older cut back; a newer cut is taken', async () => {
  for (const [version, now, taken] of [[4, 5, false], [5, 5, false], [6, 5, true]]) {
    const state = { p: { version: now, beats: [{}] }, undo: [1], redo: [], dirty: false, saving: null }; let drawn = 0;
    const poll = run(between('tabs/studio/view.js', 'async function poll() {', '\n  // -- 2.4.0: the approved video shell'), { state, jobs: [], book: { now: () => 0, take: () => false }, disposed: false, endpoint: '/v', BASE: '', id: 'v1', selected: 0, selectedClip: null, M: { askJobs: async () => [] }, resources: {}, v2: null, previewError: {}, pollTimer: 0, setTimeout: () => 0,
      api: async path => (path === '/v' ? { version, beats: [{}] } : {}), drawBeats: () => drawn++, drawInspector() {}, drawProject() {}, timing() {}, remount() {}, afterSave() {}, drawJobs() {} }, 'poll');
    await poll(); assert.equal(state.p.version, taken ? version : now); assert.equal(drawn, taken ? 1 : 0); assert.equal(state.undo.length, taken ? 0 : 1);
  }
});

const track = () => ({ stopped: false, stop() { this.stopped = true; }, addEventListener() {} }), streamOf = one => ({ getTracks: () => [one], getVideoTracks: () => [one] });
check('a call that ended while the picker was open shares nothing', async () => {
  const { createScreenShare } = load('static/js/callScreenShare.js'), sent = [], picker = later(), one = track(); let call = 'c1';
  const share = createScreenShare({ request: async (...args) => { sent.push(args); }, callId: () => call, display: () => picker.promise, draw: async () => 'data:image/png;base64,B' });
  const seen = []; share.onChange(on => seen.push(on)); const starting = share.start();
  await share.stop({ tell: false }); call = ''; picker.done(streamOf(one));
  assert.equal(await starting, false); assert.equal(one.stopped, true); assert.equal(share.isOn(), false); assert.deepEqual([seen, sent], [[], []]);
});
check('nor into the next call, begun meanwhile; a pick in the call it was asked in is shared', async () => {
  const { createScreenShare } = load('static/js/callScreenShare.js'), picks = [later(), later()], one = track(), two = track(); let call = 'c1', n = 0;
  const share = createScreenShare({ request: async () => ({}), callId: () => call, display: () => picks[n++].promise, draw: async () => 'data:image/png;base64,B' });
  const first = share.start(); await share.stop({ tell: false }); call = 'c2'; picks[0].done(streamOf(one)); assert.equal(await first, false); assert.equal(one.stopped, true);
  const second = share.start(); picks[1].done(streamOf(two)); assert.equal(await second, true); assert.equal(two.stopped, false); assert.equal(share.isOn(), true);
});

function side(sendChange) {
  const S = load('static/js/makesSideCard.js', { 'api.js': { el }, 'makesFeatures.js': { makesFeatures: async () => ({}) }, 'makesSideCardModel.js': load('static/js/makesSideCardModel.js') });
  const foot = new Node('div'); document.body.append(foot);
  const card = S.mountSideCard({ foot, sendChange }), input = foot.querySelector('.msc-input');
  return { card, input, send: () => foot.querySelector('.msc-send').click() };
}
const plan = { id: 'm1', type: 'document', kind: 'document', name: 'Plan', n: 1, latest: 1, text: '' }, list = { ...plan, id: 'm2', name: 'List' };
const layer = (design, id) => [{ item: { kind: 'design_comment', design_id: design, element_ids: [id] }, boxOnly: true, kind: 'design', type: 'design', name: 'Poster' }, { layer: id }];
check('words typed for one made thing are never sent about the next, and wait for it', async () => {
  const sent = [], { card, input, send } = side(async change => { sent.push([change.make.id, change.words]); return true; });
  card.update(plan); input.value = 'Shorter, please'; card.update(plan, { start: 1, end: 2 }); assert.equal(input.value, 'Shorter, please', 'pointing at a part of it keeps them');
  card.update(list); assert.equal(input.value, ''); await send(); assert.deepEqual(sent, []);
  input.value = 'Add milk'; await send(); assert.deepEqual(sent, [['m2', 'Add milk']]); assert.equal(input.value, '');
  card.update(null); card.update(plan); assert.equal(input.value, 'Shorter, please'); await send(); assert.deepEqual(sent.at(-1), ['m1', 'Shorter, please']);
  card.update(list); card.update(plan); assert.equal(input.value, '', 'sent words do not come back');
});
check('a change still being sent does not clear what is typed for the next', async () => {
  const slow = later(), { card, input, send } = side(() => slow.promise);
  card.update(plan); input.value = 'Shorter'; const sending = send(); card.update(list); input.value = 'Add milk'; slow.done(true); await sending;
  assert.equal(input.value, 'Add milk'); card.update(plan); assert.equal(input.value, '');
});
check('two designs keep their own words too', async () => {
  const { card, input } = side(async () => true); card.update(...layer('d1', 'title')); input.value = 'Bigger'; card.update(...layer('d1', 'headline')); assert.equal(input.value, 'Bigger');
  card.update(...layer('d2', 'title')); assert.equal(input.value, ''); card.update(...layer('d1', 'title')); assert.equal(input.value, 'Bigger');
});
go();
