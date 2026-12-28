// The small call window's rules (static/js/callTopModel.js; Designs\Call setup\Call on top in a browser\spec.md, F87). Pure, no page.
// Run: node scripts/test_call_top_model.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const m = await import('data:text/javascript;base64,' + fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callTopModel.js')).toString('base64'));
  assert.equal(m.clock(134), '2:14'); assert.equal(m.clock(62), '1:02'); assert.equal(m.clock(3729), '1:02:09'); assert.equal(m.clock(-5), '0:00'); assert.equal(m.clock('x'), '0:00');
  assert.equal(m.tabTitle({ active: true, seconds: 134 }), '● Call · 2:14'); assert.equal(m.tabTitle({ active: true, seconds: 134, asking: true }), '● Needs you · 2:14'); assert.equal(m.tabTitle({}), null);
  // Its size, and when it shows less.
  assert.deepEqual(m.openSize(true), { width: 340, height: 168 }); assert.deepEqual(m.openSize(false), { width: 340, height: 64 });
  assert.deepEqual([[340, 168], [340, 123], [299, 168], [340, 124]].map(([width, height]) => m.topLayout({ width, height })), [{ small: false, narrow: false }, { small: true, narrow: false }, { small: false, narrow: true }, { small: false, narrow: false }]);
  // What a browser can do is asked of it, never read from its name.
  const pip = { documentPictureInPicture: { requestWindow() {} } }, session = fail => ({ navigator: { mediaSession: { setActionHandler(name) { if (fail) throw new TypeError(name); } } } });
  assert.equal(m.topAbility({ ...pip, ...session(false) }), 'auto'); assert.equal(m.topAbility({ ...pip, ...session(true) }), 'hand'); assert.equal(m.topAbility({ ...pip, navigator: {} }), 'hand');
  assert.equal(m.topAbility(session(false)), 'none'); assert.equal(m.topAbility({ ...pip, ...session(false), jarvis: { callFloat: {} } }), 'app', 'the desktop app has its own');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callTopModel.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callBrowserFloat.js'), 'utf8'), /userAgent/);
  assert.deepEqual(m.topRow('auto'), { sub: 'Opens when you leave this tab', can: true }); assert.deepEqual(m.topRow('hand'), { sub: 'This browser opens it only from the call bar', can: false });
  assert.equal(m.topRow('none').sub, 'Needs Chrome, Edge or Firefox on a computer. The call keeps going, and its time shows on this tab.');
  assert.equal(m.topRow('none', { phone: true }).sub, 'Needs Chrome, Edge or Firefox on a computer. The call keeps going.');

  // The words: what is said is plain, what is not said yet comes apart.
  const reply = 'The build passed. I am **updating** the page now, then I will check it.';
  assert.equal(m.saidUpTo(reply, []), 0);
  let at = m.saidUpTo(reply, ['The build passed.']); assert.equal(reply.slice(0, at), 'The build passed.');
  assert.deepEqual(m.spokenLine(reply, at), { now: 'The build passed.', later: ' I am updating the page now, then I will check it.' });
  at = m.saidUpTo(reply, ['The build passed.', 'I am updating the page now,']); assert.deepEqual(m.spokenLine(reply, at), { now: 'The build passed. I am updating the page now,', later: ' then I will check it.' }, 'marks are neither counted nor shown');
  const two = `${'First words. '.repeat(10)}And the last one.`; assert.ok(m.spokenLine(two, two.length).now.startsWith('First words.') && m.spokenLine(two, two.length).now.length <= 130, 'as many whole sentences as fit, with the one being said');
  assert.equal(m.saidUpTo('Hi.', ['Hi. And much more than the text']), 3);
  const long = m.spokenLine('word '.repeat(100).trim(), 400); assert.ok(long.now.length + long.later.length <= 151 && long.now.startsWith('word'));
  const said = { state: 'speaking', text: 'Kairos is speaking' };
  assert.deepEqual(m.topWords({ line: { state: 'you', own: true, text: 'Make it blue' } }), { kind: 'said', who: 'you', name: 'You', now: 'Make it blue', later: '' });
  assert.deepEqual(m.topWords({ line: said, reply: 'Done. Next.', heard: ['Done.'], name: 'Kip' }), { kind: 'said', who: 'bot', name: 'Kip', now: 'Done.', later: ' Next.' });
  assert.deepEqual(m.topWords({ line: { state: 'working', text: 'Kairos is working' }, name: 'Kip' }), { kind: 'status', text: 'Kip is working' });
  assert.equal(m.topWords({ line: said }).kind, 'status', 'nothing to show yet');
  assert.equal(m.topWords({ snap: { voiceMuted: true }, line: { state: 'working', text: '' }, reply: 'Hello there' }).now, 'Hello there', 'with the voice muted the words still show');
  assert.ok(m.lastWords('one two three '.repeat(40)).startsWith('…'));

  // A card. Allow is there only when nothing of the request is out of sight.
  const choices = [{ id: 'once', behavior: 'allow', scope: 'once' }, { id: 'always', behavior: 'allow', scope: 'always' }, { id: 'no', behavior: 'deny' }];
  const ask = more => m.askView({ id: 'a', title: 'Run a command?', choices, ...more });
  // The arguments come as one text, as the server sends them; scripts/test_call_top_requests.py does the same with real requests.
  const sent = args => ({ arguments: JSON.stringify(args) });
  let v = ask({ target: 'npm run', ...sent({ command: 'npm run build' }) });
  assert.deepEqual([v.short, v.here, v.line, v.mono, v.allow, v.deny], [true, true, 'npm run build', true, 'once', 'no'], 'only once: Always allow is the chat card\'s');
  v = ask({ target: 'npm run', ...sent({ command: 'npm run build', cwd: 'C:/work' }) }); assert.equal(v.short, false, 'more than one part is long'); assert.deepEqual(v.full, ['npm run build', 'cwd: C:/work']); assert.deepEqual([v.line, v.mono], ['npm run build and 1 more', false], 'a sum of parts is words, not code');
  v = ask({ ...sent({ command: 'line one\ncwd: safe' }) }); assert.equal(v.short, false); assert.deepEqual(v.full, ['line one', '  cwd: safe'], 'a later line never passes for a part of its own');
  v = ask({ ...sent({ nested: { deep: ['hidden'] } }) }); assert.deepEqual(v.full, ['nested.deep.0: hidden']);
  // Nothing is left out because it also occurs in something else; empty ones are said.
  assert.deepEqual(ask(sent({ notify: true, public: true })).full, ['notify: true', 'public: true']);
  assert.deepEqual(ask({ title: 'Pay 100', ...sent({ to: 'bob@x.com', bcc: 'b@x.com', times: 10, note: '', tags: [], from: null }) }).full, ['to: bob@x.com', 'bcc: b@x.com', 'times: 10', 'note: (empty)', 'tags: (empty)', 'from: (empty)']);
  assert.deepEqual(ask({ target: 'x', ...sent({ to: 'x', cc: 'x' }) }).full, ['to: x', 'cc: x']); assert.deepEqual(ask({ target: 'sha256:ab', ...sent({ command: 'run' }) }).full, ['run', 'sha256:ab'], 'a target that is not read off an argument is shown');
  assert.deepEqual(ask({ description: 'Builds the shop', ...sent({ command: 'npm run build', description: 'Builds the shop', timeout: 5 }) }).full, ['npm run build', 'Builds the shop', 'timeout: 5']);
  assert.deepEqual(ask({ arguments: '{"id": 12345678901234567890}' }).full, ['{"id": 12345678901234567890}'], 'a number too long to keep every digit stays as it was sent');
  assert.deepEqual(ask(sent({ command: 'run \u202etxt.exe' })).full, ['run \\u202etxt.exe'], 'signs that turn text around are written out'); assert.deepEqual(ask({ arguments: '{}' }).full, []);
  v = ask({ arguments: `${JSON.stringify({ text: 'a'.repeat(5000) }).slice(0, 4000)}…` }); assert.deepEqual([v.cut, v.here, v.short], [true, false, false], 'what the server cut is answered in the chat');
  assert.equal(ask({ choices: [choices[1], choices[2]] }).here, false, 'no allow-once choice: not here');
  const q = more => m.askView({ id: 'q', kind: 'question', questions: [{ question: 'Keep the old photos on the page?', options: [{ label: 'Keep them' }, { label: 'Take them off' }], ...more }] });
  assert.deepEqual([q().short, q().here, q().choices, q().key], [true, true, ['Keep them', 'Take them off'], 'Keep the old photos on the page?']);
  assert.equal(q({ multiSelect: true }).here, false); assert.equal(q({ options: ['a', 'b', 'c', 'd'].map(label => ({ label })) }).here, false); assert.equal(q({ options: [] }).here, false);
  v = q({ options: [{ label: 'Keep', description: 'Nothing changes' }] }); assert.deepEqual([v.short, v.here, v.full], [false, true, ['Keep: Nothing changes']]);
  assert.equal(m.askView({ id: 'q', kind: 'question', questions: [{ question: 'A', options: [{ label: '1' }] }, { question: 'B', options: [{ label: '2' }] }] }).here, false);

  // Oldest first; one answered, run out or over leaves, and does not come back.
  let now = 1000; const queue = m.askQueue({ now: () => now });
  const live = permission => queue.see({ status: 'processing', permission });
  live({ id: '1' }); live({ id: '2', expires_at: 5 }); assert.equal(queue.first().id, '1');
  queue.drop('1'); assert.equal(queue.first().id, '2'); live({ id: '1' }); assert.equal(queue.first().id, '2', 'an answered one stays away');
  now = 6000; assert.equal(queue.first(), null); live({ id: '3' }); live(null); assert.equal(queue.first(), null); live({ id: '4' }); queue.see(null); assert.equal(queue.first(), null, 'the turn is over');

  assert.deepEqual(m.answerFailed(new Error('409: gone')), { gone: true }); assert.deepEqual(m.answerFailed(new Error('404: gone')), { gone: true });
  assert.equal(m.answerFailed(new Error('422: no')).line, 'Nothing has run.'); for (const e of [new Error('500: x'), new TypeError('Failed to fetch'), null]) assert.equal(m.answerFailed(e).line, 'Open the chat to check.', 'not known: it says so');
  assert.deepEqual(m.endView({ seconds: 252 }), { title: '4:12 · Call ended', line: 'The recap is in the chat.', dropped: false, stays: false });
  assert.deepEqual(m.endView({ seconds: 252, dropped: true }), { title: '4:12 · The call dropped', line: 'What was said is in the chat.', dropped: true, stays: true }); assert.equal(m.endView({ kept: false }).line, '');
  console.log('test_call_top_model.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
