// The next context (static/js/usageRebuild.js; Token screen 03; host feature context_rebuild_queue), without a window: the
// words and figures from the server's answer, then Apply, Queued, Undo and a refused press on a small stand-in page.
// Run: node scripts/test_usage_rebuild.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const file = name => fs.readFileSync(path.join(__dirname, '..', 'static', 'js', name), 'utf8').replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');

const el = (tag, attrs = {}, children = []) => ({ tag, ...attrs, children: [].concat(children).filter(Boolean), append(...more) { this.children.push(...more); } });
const page = { calls: [], fail: null, answer: null };
const api = async (url, options = {}) => { page.calls.push([options.method || 'GET', url, options.body]); if (page.fail && options.method) throw new Error(page.fail); return page.answer; };
const { compactWaits, nextContext, nextView, queuedLine, readRebuild, refusal } = new Function('api', 'el', 'drawnIcon', 'short',
  `${file('usageRebuild.js')}\nreturn { compactWaits, nextContext, nextView, queuedLine, readRebuild, refusal };`)(api, el, name => el('icon', { name }),
  new Function(`${file('usageScreensModel.js')}\nreturn short;`)());
const all = nodes => nodes.flatMap(n => [n, ...all(n.children || [])]);
const text = nodes => all(nodes).map(n => n.text || '').join(' | ');
const button = (nodes, name) => all(nodes).find(n => n['data-rebuild'] === name);

const trim = { available: true, queued: false, revision: 'r1', kind: 'trim', current: 37400, capacity: 200000, projected: 26400, results: 21, messages_kept: 12, request: 'Include the <b>phone</b> layout' };
let m = nextContext(trim);
assert.equal(m.headline, 'About 26.4k'); assert.equal(m.sub, 'After the next rebuild'); assert.equal(m.percentText, '13%');
assert.equal(m.rows[0].detail, trim.request); assert.match(m.notes[0], /^21 older tool results go as one line each\. The full results stay saved/);
assert.match(nextContext({ ...trim, results: 1 }).notes[0], /^1 older tool result goes /);
assert.equal(nextContext({ ...trim, capacity: null }).fraction, null, 'no capacity, no ring');

// A model app that keeps its own thread: no total is claimed, and what is lost is said.
m = nextContext({ available: true, kind: 'fresh', projected: null, conversation_tokens: 8000, messages_kept: 40, messages_left_out: 3, capacity: 200000 });
assert.equal(m.fraction, null); assert.equal(m.headline, 'About 8k from this chat'); assert.match(m.sub, /cannot measure/);
assert.match(m.notes.join(' '), /not sent again.*The oldest 3 messages do not fit/);
assert.equal(nextContext({ available: true, kind: 'trim', projected: null }).headline, 'Less than now', 'an unknown figure is words, not 0');
for (const nothing of [null, undefined, {}, { available: false, queued: false }]) assert.equal(nextContext(nothing), null);

(async () => {
  const seen = [];
  const hooks = { id: 'a b', ring: () => el('ring'), cancel: () => seen.push('cancel'), reread: async (problem, said) => seen.push([problem, said]) };
  let view = nextView(nextContext(trim), hooks);
  assert.match(text(view), /Always included.*Your latest request.*Kept.*This changes future requests\. Your conversation and project files stay intact\.*.*Apply at next rebuild.*Cancel changes/);
  assert.ok(!all(view).some(n => n.html || n.innerHTML), 'the request is text, never markup');
  const apply = { currentTarget: button(view, 'apply') };
  const pressed = apply.currentTarget.onclick(apply); apply.currentTarget.onclick(apply); await pressed;   // a second press while the first is out
  assert.deepEqual(page.calls, [['POST', '/api/sessions/a%20b/context/rebuild', '{"revision":"r1"}']]);
  assert.deepEqual(seen.pop(), ['', 'Queued. It starts with the next message in this chat.']);
  button(view, 'cancel').onclick(); assert.equal(seen.pop(), 'cancel');

  // Compact says it too: its summary is saved, and it takes effect when that work is done (AR20).
  assert.equal(compactWaits({ waits_for: 0 }), ''); assert.equal(compactWaits(undefined), '');
  assert.equal(compactWaits({ waits_for: 2 }), ' It takes effect when the work still running in this chat is done.');
  // Work still running in the chat: the rebuild waits, and the screen says so, before and after it is queued (AR17).
  view = nextView(nextContext({ ...trim, waits_for: 1 }), hooks);
  assert.match(text(view), /Apply at next rebuild.*It waits until the work still running in this chat is done\./); assert.doesNotMatch(text(view), /next message/);
  const waiting = { currentTarget: button(view, 'apply') };
  await waiting.currentTarget.onclick(waiting); page.calls.pop();
  assert.deepEqual(seen.pop(), ['', 'Queued. It waits until the work still running in this chat is done.']);
  for (const node of [nextView(nextContext({ ...trim, queued: true, waits_for: 2 }), hooks), [queuedLine(nextContext({ available: false, queued: true, waits_for: 1 }), hooks)]]) {
    assert.match(text(node), /Queued.*Waits until the work still running in this chat is done/); assert.ok(button(node, 'undo'), 'Undo while it waits');
  }

  view = nextView(nextContext({ ...trim, queued: true }), hooks);
  assert.match(text(view), /Queued.*Starts with the next message in this chat.*Undo/); assert.doesNotMatch(text(view), /your next message/, 'a goal step or a nested chat starts it too (AR18)'); assert.equal(button(view, 'apply'), undefined);
  const undo = { currentTarget: button([queuedLine(nextContext({ available: false, queued: true }), hooks)], 'undo') };
  page.fail = '409: There is nothing to undo. The rebuild has started, or it was undone already.';
  await undo.currentTarget.onclick(undo);
  assert.equal(page.calls.at(-1)[0], 'DELETE'); assert.match(seen.pop()[0], /^There is nothing to undo\. The rebuild has started/);
  assert.equal(queuedLine(nextContext(trim), hooks), null); assert.equal(refusal(new Error('')), 'That did not work. Try again.');
  assert.match(text(nextView(nextContext(trim), { ...hooks, problem: 'The chat changed.' })), /^The chat changed\./);
  page.fail = null; page.answer = trim; assert.equal(await readRebuild('s1'), trim);
  console.log('usage rebuild: ok');
})().catch(error => { console.error(error); process.exit(1); });
