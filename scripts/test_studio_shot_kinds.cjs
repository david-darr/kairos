// The shot plan's kinds and notices (static/js/studioShotKinds.js), and that "look the same" means there what it means in
// the plan check (core/video_smooth.py). Run: node --no-warnings scripts/test_studio_shot_kinds.cjs
const assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs'), { pathToFileURL } = require('node:url'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
(async () => {
  const load = file => import(pathToFileURL(path.join(root, file)));
  const K = await load('static/js/studioShotKinds.js'), L = await load('static/motion/layout.js');
  assert.deepEqual(K.KINDS.map(k => k[0]).sort(), L.KINDS.filter(k => k !== 'drawn').sort(), 'the grid offers every kind a person can pick, once; a drawn shot is a model\'s own');
  assert.equal(K.kindName('drawn'), 'Drawn by Kairos');
  assert.deepEqual([{ page: 'p' }, { filmed: { by: { service: 's', model: 'm' } } }, { filmed: { prompt: 'x' } }].map(drawn => K.kindOf({ kind: 'drawn', drawn })), ['Drawn by Kairos', 'Filmed by AI', 'Waits to be filmed by AI']);
  assert.deepEqual(K.KINDS.map(k => k[1]), ['Screen', 'Title', 'Statement', 'List', 'Number', 'Quote', 'Image', 'Split', 'Logo', 'Film', 'Stage', 'World', 'Scene', 'Blocks', 'Story', 'End'], 'the board\'s order');

  const beat = (id, kind, extra = {}) => ({ id, kind, text: id, bars: 2, ...extra });
  const five = [beat('a', 'title'), ...['b', 'c', 'd', 'e', 'f'].map(id => beat(id, 'split')), beat('g', 'end')];
  const same = K.sameShots(five);
  assert.deepEqual([same.from, same.to, same.count, same.ids.join('')], [1, 5, 5, 'bcdef']);
  assert.deepEqual(K.sameWords(same, five), { title: 'Shots 02 to 06 look the same', line: 'Words left, picture right, five times.' });
  assert.equal(K.sameWords(same, five, true).line, 'Picture above, words below, five times.');
  assert.equal(K.sameShots(five.slice(0, 3)), null, 'two alike are no notice');
  assert.equal(K.sameShots(five, [same.key]), null, 'kept');
  assert.ok(K.sameShots([...five.slice(0, 6), beat('h', 'split'), five[6]], [same.key]), 'one more of them is a new question');
  const words = [beat('a', 'title'), beat('b', 'statement'), beat('c', 'quote'), beat('d', 'image')];
  assert.equal(K.sameWords(K.sameShots(words), words).line, 'Words alone, three times.');
  const two = [...words, ...['x', 'y', 'z'].map(id => beat(id, 'list'))];
  assert.equal(K.sameShots(two, [K.sameShots(two).key]).from, 4, 'the next stretch after a kept one');
  const ask = K.varyRequest(same, five);
  assert.match(ask, /Shots 02 to 06/); assert.match(ask, /narration/);
  for (const [kind, name] of K.KINDS) if (kind !== 'split') assert.ok(!new RegExp(`\\b${name}\\b`).test(ask), `the request does not steer to a kind (${name})`);

  // One rule on both sides.
  const cases = [five, words, two, [beat('a', 'screen', { screen: { recording: 'r1' } }), beat('b', 'screen', { screen: { recording: 'r1' } }), beat('c', 'screen', { screen: { recording: 'r1' } })],
    [beat('a', 'screen'), beat('b', 'screen'), beat('c', 'screen')], ['1', '2', '3'].map(n => beat('d' + n, 'drawn', { drawn: { page: 'page-' + n } })), ['1', '2', '3'].map(n => beat('d' + n, 'drawn', { drawn: { page: 'page-1' } })),
    ['a', 'b', 'c'].map(id => beat(id, 'stage', { stage: { set: 'room', shot: 'wide', camera: { b: 1, a: 2 } } })),
    ['a', 'b', 'c'].map((id, i) => beat(id, 'stage', { stage: { set: 'room', shot: ['wide', 'close', 'wide'][i] } })),
    ['a', 'b', 'c'].map(id => beat(id, 'big-number')), ['a', 'b', 'c'].map((id, i) => beat(id, 'world', { world: { place: 'p' + i } }))];
  const venv = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), python = fs.existsSync(venv) ? venv : 'python';
  const said = JSON.parse(execFileSync(python, ['-B', '-X', 'utf8', '-c',
    'import json,sys\nfrom core import video_smooth as s\nprint(json.dumps([bool(s.layout_notes({"beats": b})) for b in json.load(sys.stdin)]))'],
  { cwd: root, input: JSON.stringify(cases), encoding: 'utf8' }).trim().split('\n').at(-1));
  assert.deepEqual(cases.map(c => !!K.sameShots(c)), said, 'the editor and the plan check agree');

  // After a turn.
  const before = K.planBefore(five), after = structuredClone(five);
  Object.assign(after[1], { kind: 'statement' }); Object.assign(after[2], { kind: 'screen', screen: {} }); after[3].text = 'other'; after[4].spoken = { s: 1 };
  const changed = K.changedShots(before, after);
  assert.deepEqual([...changed.keys()], ['b', 'c', 'd'], 'a new voice take is no changed shot');
  assert.equal(K.changeWords(changed.get('b')), 'Split → Statement'); assert.equal(K.changeWords(changed.get('d')), '');
  assert.equal(K.changedWords(4), 'Four shots changed'); assert.equal(K.changedWords(1), 'One shot changed'); assert.equal(K.changedWords(14), '14 shots changed');
  console.log('studio shot kinds: ok');
})().catch(error => { console.error(error); process.exit(1); });
