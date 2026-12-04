// The work strip's rules, without Electron: node scripts/test_chat_work_strip.cjs (static/js/chatWorkModel.js)
//   - live packets become one step per call; a saved reply's work becomes the same shape
//   - chips fold by kind ("Terminal ×3", "Edited 3 files"), a connector keeps its own chip, more than five fold into "+N"
//   - runs of reads fold into one row ("Read 4 files"); a single read stays a row
//   - the header: the running step, or "Worked 48s · 9 steps", a failed step marks it
//   - the split: working notes before the answer; a reply that ended on a tool call answers with its last text;
//     a saved reply splits by answer_from and shows whole when the cut leaves nothing
//   - file cards: edited files once each, none for a failed edit or a command
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatWorkModel.js')).href);
  const started = (id, name, kind, summary, extra = {}) => ({ phase: 'started', id, name, kind, summary, at: 100 + Number(id.slice(1)), text_at: 0, ...extra });
  const finished = (id, name, ok = true, seconds = 1, extra = {}) => ({ phase: 'finished', id, name, ok, seconds, at: 101, output: 'x', ...extra });

  check('live packets become one step per call, in order, with where the notes end', () => {
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'a.md', { text_at: 12 }), started('c2', 'Bash', 'terminal', 'npm test', { text_at: 30 }), finished('c1', 'Read'), finished('c2', 'Bash', false, 4.2, { text_at: 30 })]);
    assert.deepEqual(steps.map(s => [s.id, s.kind, s.target, s.ok, s.running, s.textAt]), [['c1', 'read', 'a.md', true, false, 12], ['c2', 'terminal', 'npm test', false, false, 30]]);
    assert.equal(M.stepsFromLive([started('c3', 'Edit', 'edit', 'x.js')])[0].running, true);
    assert.deepEqual(M.stepsFromLive([null, { phase: 'started' }]), [], 'a packet with no id is ignored');
  });

  check('a saved reply becomes the same shape', () => {
    const steps = M.stepsFromWork({ steps: [{ name: 'Edit', kind: 'edit', target: 'db/schema.sql', ok: true, seconds: 0.4, at: 5 }, { name: 'mcp__claude_ai_Atlassian__x', kind: 'connector', target: '', ok: true, chip: { name: 'Atlassian', product: 'atlassian', account: 'FedStack', action: 'Read page' } }] });
    assert.deepEqual(steps.map(s => [s.kind, s.running, s.chip?.name]), [['edit', false, undefined], ['connector', false, 'Atlassian']]);
    assert.deepEqual(M.stepsFromWork(null), []);
  });

  const mixed = () => M.stepsFromLive([
    started('c1', 'Bash', 'terminal', 'a'), finished('c1', 'Bash'), started('c2', 'Bash', 'terminal', 'b'), finished('c2', 'Bash'), started('c3', 'Bash', 'terminal', 'c'), finished('c3', 'Bash'),
    started('c4', 'Edit', 'edit', 'db/schema.sql'), finished('c4', 'Edit'), started('c5', 'Edit', 'edit', 'docs/a.md'), finished('c5', 'Edit'), started('c6', 'Write', 'edit', 'db/schema.sql'), finished('c6', 'Write'),
    started('c7', 'x', 'connector', '', { connector: { name: 'Atlassian', product: 'atlassian', account: 'FedStack', action: 'Read page' } }), finished('c7', 'x')]);

  check('chips fold by kind with a count, files counted once, a connector keeps its own chip', () => {
    const { shown, more } = M.chipsOf(mixed());
    assert.deepEqual(shown.map(c => c.label), ['Terminal ×3', 'Edited 2 files', 'Atlassian · FedStack · Read page']);
    assert.equal(more, 0);
    assert.equal(M.chipsOf(M.stepsFromLive([started('c1', 'Read', 'read', 'a'), finished('c1', 'Read')])).shown[0].label, 'Read 1 file');
  });

  check('more than five chips fold into +N', () => {
    const kinds = ['terminal', 'edit', 'read', 'search', 'web', 'browser', 'computer'];
    const steps = M.stepsFromLive(kinds.flatMap((k, i) => [started(`c${i}`, k, k, `t${i}`), finished(`c${i}`, k)]));
    const { shown, more } = M.chipsOf(steps);
    assert.equal(shown.length, 5); assert.equal(more, 2);
  });

  check('a failed or running step marks its chip', () => {
    const steps = M.stepsFromLive([started('c1', 'Bash', 'terminal', 'a'), finished('c1', 'Bash', false), started('c2', 'Read', 'read', 'b')]);
    const chips = M.chipsOf(steps).shown;
    assert.deepEqual(chips.map(c => [c.kind, c.failed, c.running]), [['terminal', true, false], ['read', false, true]]);
  });

  check('a run of reads is one row, a lone read is a row, the rest stay rows', () => {
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'a'), started('c2', 'Read', 'read', 'b'), started('c3', 'Grep', 'read', 'c'), started('c4', 'Bash', 'terminal', 'x'), started('c5', 'Read', 'read', 'd')]);
    const rows = M.groupSteps(steps);
    assert.deepEqual(rows.map(r => [r.group, r.steps.length]), [[true, 3], [false, 1], [false, 1]]);
    assert.equal(M.groupLabel(rows[0]), 'Read 3 files');
  });

  check('the header names the running step, then the result', () => {
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'src/CoursePage.jsx'), finished('c1', 'Read'), started('c2', 'Edit', 'edit', 'C:\\app\\src\\CoursePage.jsx')]);
    assert.deepEqual(M.headerText(steps, { running: true, elapsed: 14 }), { lead: 'running', text: 'Editing ', target: 'CoursePage.jsx', tail: '· 14s' });
    assert.equal(M.headerText(mixed(), { running: false, elapsed: 48 }).text, 'Worked 48s · 7 steps');
    assert.equal(M.headerText(mixed(), { running: false, seconds: 125 }).text, 'Worked 2m 5s · 7 steps');
    const failed = M.stepsFromLive([started('c1', 'Bash', 'terminal', 'a'), finished('c1', 'Bash', false)]);
    const h = M.headerText(failed, { running: false, elapsed: 3 });
    assert.deepEqual([h.lead, h.text], ['failed', 'Worked 3s · 1 step · 1 failed']);
  });

  check('the split: notes before the answer, the answer after the last tool call', () => {
    const text = 'Let me check. Now editing. Done: 3 tables.';
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'a', { text_at: 13 }), finished('c1', 'Read', true, 1, { text_at: 13 }), started('c2', 'Edit', 'edit', 'b', { text_at: 26 }), finished('c2', 'Edit', true, 1, { text_at: 26 })]);
    assert.deepEqual(M.splitLive(text, steps, { finished: true }), { notes: 'Let me check. Now editing.', answer: ' Done: 3 tables.', from: 26 });
    // While a step runs, what was said so far is notes and the answer waits.
    const running = M.stepsFromLive([started('c1', 'Read', 'read', 'a', { text_at: 13 })]);
    assert.deepEqual(M.splitLive('Let me check. Almost', running, { finished: false }), { notes: 'Let me check.', answer: ' Almost', from: 13 });
    assert.deepEqual(M.splitLive('No tools here.', [], { finished: true }), { notes: '', answer: 'No tools here.', from: 0 });
  });

  check('a reply that ended on a tool call answers with its last text', () => {
    const text = 'First note. Last words.';
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'a', { text_at: 11 }), started('c2', 'Bash', 'terminal', 'b', { text_at: text.length }), finished('c2', 'Bash', true, 1, { text_at: text.length })]);
    const split = M.splitLive(text, steps, { finished: true });
    assert.equal(split.answer, ' Last words.'); assert.equal(split.notes, 'First note.');
    assert.equal(M.answerStart('   ', [1, 2]), 3);
  });

  check('a saved reply splits by answer_from and shows whole when the cut leaves nothing', () => {
    assert.deepEqual(M.splitSaved('Checking.  Done: all good.', { steps: [{}], answer_from: 10 }), { notes: 'Checking.', answer: ' Done: all good.', from: 10 });
    assert.equal(M.splitSaved('All of it.', { steps: [{}], answer_from: 10 }).answer, 'All of it.', 'nothing after the cut: shown whole');
    assert.equal(M.splitSaved('Old reply.', null).answer, 'Old reply.', 'an old reply with no work draws as before');
    assert.equal(M.splitSaved('Old reply.', { steps: [], answer_from: 3 }).notes, '');
  });

  check('file cards: edited files once each; none for a failed edit or a command', () => {
    const steps = M.stepsFromLive([started('c1', 'Edit', 'edit', 'db/schema.sql'), finished('c1', 'Edit'), started('c2', 'Write', 'edit', 'db/schema.sql'), finished('c2', 'Write'),
      started('c3', 'Edit', 'edit', 'docs/SQL-02 write-up.md'), finished('c3', 'Edit'), started('c4', 'Edit', 'edit', 'bad.txt'), finished('c4', 'Edit', false),
      started('c5', 'Bash', 'terminal', 'touch x.txt'), finished('c5', 'Bash'), started('c6', 'apply_patch', 'edit', 'a/b.js, a/c.js'), finished('c6', 'apply_patch')]);
    assert.deepEqual(M.fileCards(steps).map(c => c.name), ['schema.sql', 'SQL-02 write-up.md', 'b.js', 'c.js']);
    assert.deepEqual(M.fileCards(M.stepsFromLive([started('c1', 'Edit', 'edit', 'a command, not a file'), finished('c1', 'Edit')])), []);
  });

  console.log(`PASS: ${passed.length} work strip checks (${passed.join('; ')}).`);
})().catch(error => { console.error(error); process.exit(1); });
