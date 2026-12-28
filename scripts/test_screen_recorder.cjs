// The screen recorder's pure parts (electron/screenRecorder.js): which job is taken, which file of the demo is given out, and that
// the real pointer goes the same way the film draws it. Run: node scripts/test_screen_recorder.cjs
// The real window: node scripts/run-electron-test.cjs screen-recorder-checks
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { appStorage, firstPart, checked, heldFrames, demoFile, demoFolder, pathOf, MAKE_PATH, DEMO_PARTITION, DRAWN_PARTITION, DRAWN_POLICY, windowOptions, drawnFile, staticFolder, memoryOf } = require('../electron/screenRecorder.js');

const view = { width: 1280, height: 720, scale: 2 }, steps = [{ do: 'open' }], fps = 30;
const id = 'a1b2c3d4e5f6', app = `/api/makes/${id}/frame?v=4&channel=kscreena1b2c3`;
(async () => {
  assert.ok(checked({ source: { kind: 'demo' }, view, fps, steps }));
  assert.ok(checked({ source: { kind: 'make', path: app }, view, fps: 60, steps }));
  for (const bad of [
    { source: { kind: 'web', path: 'https://example.com/' } }, { source: { kind: 'make' } }, { source: {} }, { source: { kind: 'make', path: app + '&edit=true' } },
    { source: { kind: 'make', path: 'http://127.0.0.1:9/' + app } }, { source: { kind: 'make', path: `/api/makes/${id}/frame?v=4&channel=kscreenffffff` } },
    { source: { kind: 'make', path: '/' } }, { view: { width: 1280.5, height: 720, scale: 2 } }, { view: { width: 9000, height: 720, scale: 2 } }, { view: { ...view, scale: 0 } },
    { fps: 24 }, { steps: [] }, { steps: Array(41).fill({ do: 'open' }) }, { steps: 'open' }]) {
    assert.throws(() => checked({ source: { kind: 'demo' }, view, fps, steps, ...bad }), /refused/, JSON.stringify(bad).slice(0, 90));
  }
  assert.ok(MAKE_PATH.test(app));
  // An app's storage is answered as an empty one while it is recorded, so it never stands there loading; nothing is kept, nothing else is answered.
  const answers = appStorage(), ask = (method, params = {}, more = {}) => answers({ jsonrpc: '2.0', id: 3, method, params, ...more });
  assert.deepEqual(ask('storage/get', { key: 'plants' }), { jsonrpc: '2.0', id: 3, result: { value: null } });
  assert.equal(ask('storage/set', { key: 'plants', value: [{ name: 'Mint' }] }).result.ok, true); assert.deepEqual(ask('storage/get', { key: 'plants' }).result.value, [{ name: 'Mint' }]);
  assert.deepEqual(ask('storage/keys').result, { keys: ['plants'] }); assert.equal(ask('storage/remove', { key: 'plants' }).result.ok, true); assert.deepEqual(ask('storage/keys').result, { keys: [] });
  assert.match(ask('storage/set', { key: 'big', value: 'x'.repeat(6e6) }).error.message, /full/); assert.ok(ask('storage/get', { key: '' }).error); assert.ok(ask('storage/get', { key: 7 }).error);
  for (const none of [null, 'x', { method: 'storage/get' }]) assert.equal(answers(none), null);
  assert.equal(ask('ui/message', { text: 'hello' }), null); assert.equal(ask('storage/drop'), null); assert.equal(ask('storage/get', { key: 'a' }, { id: undefined }), null);
  // What is waited for before the first picture: the first part used, when nothing before it could bring it about.
  const save = { role: 'button', name: 'Save' };
  assert.equal(firstPart([{ do: 'open' }, { do: 'wait', seconds: 2 }, { do: 'mark', name: 'a' }, { do: 'click', target: save }]), save);
  assert.equal(firstPart([{ do: 'open' }, { do: 'key', key: 'Enter' }, { do: 'click', target: save }]), null); assert.equal(firstPart([{ do: 'open' }]), null);
  // A shot a model drew: its page comes with the job, it has no steps, and its length is known beforehand.
  // What a drawn shot holds: its page, and what the graphics process took since it opened.
  const metrics = [{ pid: 1, type: 'Browser', memory: { workingSetSize: 9e6 } }, { pid: 2, type: 'Tab', memory: { workingSetSize: 4e5 } }, { pid: 3, type: 'GPU', memory: { workingSetSize: 7e5 } }];
  assert.equal(memoryOf(metrics, 2, 2e5), 9e5); assert.equal(memoryOf(metrics, 2, 8e5), 4e5, 'less than before counts as nothing'); assert.equal(memoryOf([], 2, 0), 0);
  const drawing = { source: { kind: 'drawn', page: '<body>x</body>' }, view: { width: 960, height: 540, scale: 2 }, fps, frames: 60 };
  assert.ok(checked(drawing));
  for (const bad of [{ frames: 0 }, { frames: 60 * 30 + 1 }, { frames: 1.5 }, { frames: undefined }, { fps: 25 }, { source: { kind: 'drawn' } }, { source: { kind: 'drawn', page: '' } }, { source: { kind: 'drawn', path: '/x' } },
    { source: { kind: 'drawn', page: 'x'.repeat(24e6 + 1) } }, { view: { width: 5000, height: 540, scale: 2 } }]) assert.throws(() => checked({ ...drawing, ...bad }), /refused/);
  assert.ok(!DRAWN_PARTITION.startsWith('persist:') && DRAWN_PARTITION !== DEMO_PARTITION);
  assert.match(DRAWN_POLICY, /^default-src 'none';/); assert.match(DRAWN_POLICY, /; sandbox allow-scripts$/);
  for (const part of ['connect', 'media', 'frame', 'child', 'worker', 'object', 'manifest']) assert.ok(DRAWN_POLICY.includes(`${part}-src 'none'`), part);
  const own = staticFolder();
  for (const good of ['/fonts/Inter-Variable.woff2', '/fonts/looks/syne/Syne%5Bwght%5D.ttf', '/vendor/three/three.module.js', '/vendor/three/three.core.js']) assert.ok(fs.existsSync(drawnFile(own, 'http://localhost' + good)), good);
  for (const away of ['/index.html', '/js/app.js', '/fonts/Inter-OFL.txt', '/fonts/looks/syne/..%2f..%2f..%2fjs%2fapp.js', '/fonts/looks/syne/..%5cx.ttf', '/vendor/three/LICENSE', '/vendor/makes/react.production.min.js', '/shot', '/%']) assert.equal(drawnFile(own, 'http://localhost' + away), null, away);
  assert.equal(drawnFile(own, 'http://example.com/fonts/Inter-Variable.woff2'), null);
  assert.ok(!DEMO_PARTITION.startsWith('persist:'), 'the demo keeps nothing');

  const frames = [{ processId: 6 }, { processId: 6 }];
  assert.equal(heldFrames(frames), frames);
  assert.throws(() => heldFrames([...frames, { processId: 7 }]), /cannot be recorded/, 'a frame the held clock does not reach');

  const demo = demoFolder();
  assert.equal(demo, path.join(__dirname, '..', 'docs', 'demo'));
  assert.equal(demoFile(demo, 'http://localhost/'), path.join(demo, 'index.html'));
  assert.equal(demoFile(demo, 'http://localhost/static/js/app.js?v=1#x'), path.join(demo, 'static', 'js', 'app.js'));
  for (const away of ['http://localhost/..%2f..%2fAGENTS.md', 'http://localhost/..%5c..%5cAGENTS.md', 'http://localhost/%2e%2e%2f%2e%2e%2fapp.py', 'http://localhost/a%00.js', 'http://localhost:8420/index.html',
    'https://localhost/index.html', 'http://example.com/index.html', 'file:///C:/Windows/win.ini', 'http://localhost/%', 'http://localhost/C:%5cWindows%5cwin.ini', '']) {
    const file = demoFile(demo, away);
    assert.ok(file === null || file.startsWith(demo + path.sep), `outside the demo: ${away} -> ${file}`);
  }
  assert.equal(demoFolder(path.join(__dirname, 'nowhere'), null), null, 'an install without the demo says so');
  // The installer copies the backend, docs/ included; leaving docs/demo out would leave the installed app without a demo to record.
  const packed = require('../electron/package.json').build.extraResources.find(part => part.to === 'backend');
  assert.ok(packed.filter[0] === '**/*' && !packed.filter.some(rule => /^!(docs|\*\*\/demo)/.test(rule)), 'the demo goes with the installer');

  const drawn = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'motion', 'screen.js')));
  for (const [from, to] of [[[640, 590], [100, 40]], [[0, 0], [1279, 719]], [[5, 5], [5.2, 5]], [[10, 300], [10, 20]]]) for (const rate of [30, 60]) {
    assert.deepEqual(pathOf(from, to, rate), drawn.pathOf(from, to, rate));
  }
  // Its own word for the preload comes on top of the guard's arguments (no name is looked up for a page's hints), never in their place.
  const { GUEST_ARGUMENTS, guestPreferences } = require('../electron/makesFrameGuard');
  for (const kind of ['make', 'demo', 'drawn']) {
    const { webPreferences } = windowOptions({ kind }, { width: 1280, height: 720, scale: 2 }, null), { partition, additionalArguments, ...guarded } = guestPreferences({});
    for (const one of GUEST_ARGUMENTS) assert.ok(webPreferences.additionalArguments.includes(one), `${kind}: ${one}`);
    assert.equal(webPreferences.additionalArguments.includes('--kairos-recorded'), kind === 'make');
    for (const [key, value] of Object.entries(guarded)) assert.deepEqual(webPreferences[key], value, `${kind}: ${key}`);
  }
  // Nothing in it can picture a screen, another window or a browser.
  const source = fs.readFileSync(path.join(__dirname, '..', 'electron', 'screenRecorder.js'), 'utf8');
  assert.doesNotMatch(source, /desktopCapturer|getDisplayMedia|getUserMedia|getAllWindows|fromId|persist:/);
  console.log('PASS: the recorder takes only closed sources, gives out only the demo\'s own files, and moves the pointer as the film draws it.');
})().catch(error => { console.error(error); process.exit(1); });
