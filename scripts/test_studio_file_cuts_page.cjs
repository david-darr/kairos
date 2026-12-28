// The Render card and the Delivery check with "which cut a file shows" (studio_file_cuts), run in Node on a small stand-in for
// the page: what is said, what the buttons ask for, and that nothing changes while the switch is off. How it looks is
// checked in the desktop checks. Run: node scripts/test_studio_file_cuts_page.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');

const { Element, body } = require('./stand-in-page.cjs');

const asked = [];
let answers = {};
globalThis.fetch = async (url, options = {}) => {
  asked.push([options.method || 'GET', String(url), options.body ? JSON.parse(options.body) : null]);
  const key = Object.keys(answers).find(k => k === String(url)), found = key ? answers[key] : null;
  const value = typeof found === 'function' ? found(options) : found;
  const res = { ok: !!key, status: key ? 200 : 404, headers: { get: () => 'application/json' }, json: async () => structuredClone(value ?? { detail: 'No' }), text: async () => JSON.stringify(value ?? { detail: 'No' }) };
  res.clone = () => res; return res;
};
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 0)); };
const by = (node, key, value) => node.all(n => n.dataset[key] === value)[0];
const chips = node => node.all(n => n.matches('.stv-chip')).map(n => n.textContent);

(async () => {
  const load = f => import(pathToFileURL(path.join(__dirname, '../static/js', f)));
  const G = await load('studioGaps.js'), D = await load('studioDelivery.js'), { clearSharedReads } = await load('api.js');
  const M16 = '16-9-v1.mp4', M9 = '9-16-v1.mp4', W16 = '16-9-w1.mp4';
  const changed = { shots: [4], added: [], narration: [], removed: 0, order: false, parts: ['music'] };
  const file = (state, cut, name) => ({ cut, state, changed: state === 'older' ? changed : null, name });
  const report = { ok: true, expected: { seconds: 28 }, bytes: 19293798, checked_at: Date.now() / 1000, checks: [...Array(5)].map((_, i) => ({ id: 'c' + i, label: 'Check', ok: true, message: 'Fine.' }))
    .concat({ id: 'duration', label: 'Length', ok: true, message: 'The file runs 28.00 s, the same as the timeline (28.00 s).' }), stills: [], sheets: [] };

  // -- the Render card
  let version = 3, jobs = [], cuts = { now: 3, files: { [M16]: file('current', 3), [M9]: file('current', 3), [W16]: file('current', 3) } }, reads = [], made = [];
  const panel = features => G.renderPanel({ read: async url => { reads.push(url); if (url.endsWith('/cuts')) return structuredClone(cuts); if (url.endsWith('/delivery')) return { ...report, status_label: 'Master checked' }; throw Error('no'); },
    post: async () => ({}), endpoint: '/api/videos/v', features, legacy: new Element('div'), id: 'v', version: () => version, report: error => { throw error; }, aspects: () => ['16:9', '9:16'], jobs: () => jobs,
    files: () => [M16, M9, W16], deliveryOf: () => report, total: () => 28, make: async (...args) => { made.push(args); }, exportAs() {}, cancel() {}, openDelivery() {}, reload() {} });
  const off = panel({ studio_delivery_status: true }); off.draw(); await settle();
  assert.ok(!reads.some(u => u.endsWith('/cuts')), 'off: nothing is asked');
  assert.ok(off.node.querySelector('.stv-cut-line').hidden);
  assert.equal(by(off.node, 'file', M16).all(n => n.tagName === 'A')[0].getAttribute('aria-label'), 'Download master 16:9');
  assert.equal(by(off.node, 'act', 'open-delivery').textContent, 'Open check');

  const on = panel({ studio_delivery_status: true, studio_file_cuts: true }), line = on.node.querySelector('.stv-cut-line');
  on.draw(); await settle();
  assert.equal(reads.filter(u => u.endsWith('/cuts')).length, 1, 'asked once for one state of the video');
  assert.ok(line.hidden, 'everything matches: no line');
  assert.deepEqual(chips(by(on.node, 'file', M16)), ['Master checked']);
  assert.match(by(on.node, 'file', M16).textContent, /0:28Cut 3/);
  assert.match(by(on.node, 'make', 'master').className, /stv-gold/);
  assert.ok(!on.node.all(n => 'filmed' in n.dataset).length);
  cuts.files[M16].filmed = [2, 3]; version = 3.5; on.draw(); await settle();
  assert.match(by(on.node, 'file', M16).textContent, /Shots 02, 03 were filmed by AI\. The file itself carries no mark\.$/, 'said beside the file');
  assert.equal(on.node.all(n => 'filmed' in n.dataset).length, 1, 'and only beside that one');
  version = 4; cuts = { now: 4, files: { [M16]: file('older', 3), [M9]: file('older', 3), [W16]: file('older', 3) } };
  on.draw(); await settle();
  assert.ok(!line.hidden);
  assert.equal(line.textContent, 'These files show cut 3Changed since: shot 04, musicRender cut 4');
  assert.doesNotMatch(by(on.node, 'make', 'master').className, /stv-gold/, 'one gold button at a time');
  assert.deepEqual(chips(by(on.node, 'file', M16)), ['Older']);
  assert.equal(by(on.node, 'file', M16).all(n => n.tagName === 'A')[0].getAttribute('aria-label'), 'Download Master · 16:9, cut 3, older');
  assert.deepEqual(on.node.all(n => n.dataset.file).map(n => n.dataset.file), [M16, M9, W16], 'the masters first, then the workprints');
  assert.deepEqual(off.node.all(n => n.dataset.file).map(n => n.dataset.file), [M16, W16, M9], 'off: as before');
  const button = by(line, 'act', 'render-cut');
  on.draw(); assert.equal(by(line, 'act', 'render-cut'), button, 'drawing again keeps the button, so it keeps the focus');
  button.click(); await settle();
  assert.deepEqual(made, [['master', ['16:9', '9:16']]]);
  jobs = [{ id: 'a', aspect: '16:9', mode: 'master', version: 4, status: 'rendering 62/100' }, { id: 'b', aspect: '9:16', mode: 'master', version: 4, status: 'queued' }];
  on.draw();
  assert.ok(line.hidden, 'the newer masters are being made');
  assert.match(by(on.node, 'job', 'a').textContent, /^Master · 16:9 · Cut 462%/);
  assert.match(by(on.node, 'job', 'b').textContent, /Waiting/);
  const running = jobs;       // a long render that was stopped stays in the list: it is not being made
  jobs = [{ ...running[0], kind: 'long', status: 'paused' }, { ...running[1], kind: 'long', status: 'failed', error: 'The disk is full.' }];
  on.draw();
  assert.ok(!line.hidden, 'the line and its button are back');
  assert.equal(by(on.node, 'job', 'a').textContent, 'Master · 16:9Stopped');
  assert.equal(by(on.node, 'job', 'b').textContent, 'Master · 9:16FailedThe disk is full.');
  assert.ok(!by(on.node, 'job', 'a').all(n => n.tagName === 'BUTTON').length, 'nothing to cancel');
  jobs = running;
  jobs = [{ ...jobs[0], status: 'ready' }, jobs[1]]; cuts.files[M16] = file('current', 4);
  on.draw(); await settle();
  assert.deepEqual(chips(by(on.node, 'file', M16)), ['Master checked'], 'a finished render is read again even under the same name');
  assert.equal(by(on.node, 'act', 'open-delivery').textContent, 'Open');
  assert.match(on.node.textContent, /Delivery6 passedOpen/);

  // -- the Delivery check
  const resources = { renders: [M9, M16, W16], delivery: { [M16]: report, [M9]: { ...report, bytes: 11744051 }, [W16]: report }, publish: { [M16]: null, [M9]: null, [W16]: null }, jobs: [], thumbnail: null };
  const cutsUrl = '/api/tab-studio/videos/v/cuts', files = { [M16]: file('older', 3, 'Kairos launch 16x9 cut 3.mp4'), [M9]: file('older', 3, 'Kairos launch 9x16 cut 3.mp4'), [W16]: file('older', 3, 'w.mp4') };
  let poll = { id: 'j', kind: 'render', aspect: '16:9', mode: 'master', version: 4, status: 'rendering 62/100' };
  answers = { '/api/videos/v': { title: 'Kairos launch' }, '/api/tab-studio/videos/v/resources': () => resources, [cutsUrl]: () => ({ now: 4, files }), '/api/videos/v/render': () => poll, '/api/video-jobs/j': () => poll };
  const open = async features => { asked.length = 0; clearSharedReads(); const host = new Element('div'); body.replaceChildren(host); const close = await D.mountDelivery(host, { videoId: 'v', v2: true, file: M16, features, openProject() {} }); return { host, close }; };
  let { host, close } = await open({});
  assert.ok(!asked.some(a => a[1] === cutsUrl), 'off: nothing is asked');
  assert.equal(by(host, 'act', 'file').textContent, 'Cut 1 · Master · 16:9');
  assert.equal(by(host, 'act', 'save-copy').textContent, 'Save a copy');
  assert.equal(host.querySelector('.stv-cut-line'), null);
  close();

  ({ host, close } = await open({ studio_file_cuts: true }));
  assert.equal(by(host, 'act', 'file').textContent, 'Cut 3 · Master · 16:9Older');
  assert.equal(host.querySelector('.stv-cut-line').textContent, 'This file shows cut 3Changed since: shot 04, musicRender cut 4');
  assert.equal(host.querySelector('.stv-page-main').childNodes[0], host.querySelector('.stv-cut-host'), 'the line is over the checks');
  assert.match(host.textContent, /the same as cut 3 \(28\.00 s\)/);
  assert.match(host.textContent, /Kairos launch 16x9 cut 3\.mp4/);
  assert.match(host.textContent, /9:16Cut 3 · 11\.2 MB/);
  assert.match(host.textContent, /PublishingOlder cut/);
  assert.doesNotMatch(host.textContent, /filmed by AI/);
  close(); files[M16].filmed = [2]; ({ host, close } = await open({ studio_file_cuts: true }));
  assert.match(host.querySelector('.stv-page-main').textContent, /Shot 02 was filmed by AI\. The file itself carries no mark\./); delete files[M16].filmed;
  assert.equal(by(host, 'act', 'save-copy').textContent, 'Save cut 3');
  assert.doesNotMatch(by(host, 'act', 'save-copy').className, /stv-gold/);
  assert.equal(host.querySelector('.stv-top-right').all(n => n.dataset.act === 'file').length, 0, 'the file stands beside the title');
  assert.equal(by(host.querySelector('.stv-top'), 'act', 'file').tagName, 'BUTTON');
  by(host, 'act', 'file').click();
  assert.deepEqual(host.querySelectorAll('.stu-menu-item').map(n => n.textContent), ['Cut 3 · Master · 16:9Older', 'Cut 3 · Master · 9:16Older', 'Cut 3 · Workprint · 16:9Older']);
  host.querySelector('.stu-menu').remove();
  by(host, 'act', 'render-cut').click(); await settle();
  assert.deepEqual(asked.find(a => a[0] === 'POST'), ['POST', '/api/videos/v/render', { aspect: '16:9', mode: 'master' }]);
  assert.equal(host.querySelector('.stv-cut-line').textContent, 'This file shows cut 3Cut 4 is rendering · 62%');
  // A file nobody checked: rendering the new cut is the one gold button, checking the old file is the quiet one.
  const kept = resources.delivery[M16]; delete resources.delivery[M16];
  const plain = (close(), await open({ studio_file_cuts: true })); host = plain.host; close = plain.close;
  assert.doesNotMatch(by(host, 'act', 'check').className, /stv-gold/);
  assert.match(by(host, 'act', 'render-cut').className, /stv-gold/);
  resources.delivery[M16] = kept; close(); ({ host, close } = await open({ studio_file_cuts: true }));
  by(host, 'act', 'render-cut').click(); await settle();
  // The server was restarted and no longer knows the render: the button is back instead of a render that never ends.
  const gone = answers['/api/video-jobs/j']; delete answers['/api/video-jobs/j'];
  await new Promise(r => setTimeout(r, 2200)); await settle();
  assert.equal(by(host, 'act', 'render-cut').textContent, 'Render cut 4');
  answers['/api/video-jobs/j'] = gone; by(host, 'act', 'render-cut').click(); await settle();
  poll = { ...poll, status: 'ready', file: '16-9-v2.mp4' };
  resources.renders.push('16-9-v2.mp4'); resources.delivery['16-9-v2.mp4'] = report; resources.publish['16-9-v2.mp4'] = null; files['16-9-v2.mp4'] = file('current', 4, 'Kairos launch 16x9 cut 4.mp4');
  await new Promise(r => setTimeout(r, 2200)); await settle();
  assert.equal(by(host, 'act', 'open-cut').textContent, 'Open cut 4', 'the page reads again when the render is done');
  by(host, 'act', 'open-cut').click(); await settle();
  assert.equal(by(host, 'act', 'file').textContent, 'Cut 4 · Master · 16:9');
  assert.equal(host.querySelector('.stv-cut-line'), null);
  assert.match(by(host, 'act', 'save-copy').className, /stv-gold/);
  assert.match(host.textContent, /PublishingCan be posted/);
  close();
  console.log('studio file cuts page: ok');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
