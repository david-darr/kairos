// The work strip's rules, without Electron: node scripts/test_chat_work_strip.cjs (static/js/chatWorkModel.js)
//   - live packets become one step per call; a saved reply's work becomes the same shape
//   - one plain line: each kind of work once, in order ("Read 3 files, edited App.jsx"); a clipped name keeps its head
//   - running: the same line with the step running now and the time; a failed step marks it
//   - a step names the files it wrote (links in the open strip)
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

  check('one plain line: each kind of work once, in the order it was done, files counted once', () => {
    const line = M.summaryLine(mixed());
    assert.equal(line.text, 'Ran 3 commands, edited 2 files, used Atlassian');
    assert.deepEqual([line.state, line.tail, line.failed], ['done', '', 0]);
    const reads = M.stepsFromWork({ steps: [{ name: 'Grep', kind: 'read', target: 'JAVA-02' }, { name: 'Grep', kind: 'read', target: '12 - Fedstack' },
      { name: 'Read', kind: 'read', target: 'C:\\vault\\note' }, { name: 'Edit', kind: 'edit', target: 'C:\\vault\\Deliverables\\W1 JAVA-02 Deliverable - Fix the Checkout That Ov … rin' }] });
    assert.equal(M.summaryLine(reads).text, 'Read 3 files, edited W1 JAVA-02 Deliverable - Fix the Checkout That Ov…', 'a clipped name keeps its head');
    assert.equal(M.summaryLine(M.stepsFromLive([started('c1', 'Write', 'edit', 'a/new.md'), finished('c1', 'Write')])).text, 'Wrote new.md');
    assert.equal(M.summaryLine(M.stepsFromLive([started('c1', 'WebSearch', 'search', 'q'), finished('c1', 'WebSearch')])).text, 'Searched the web');
  });

  check('running: the same line with the step running now, and the time', () => {
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'src/CoursePage.jsx'), finished('c1', 'Read'), started('c2', 'Edit', 'edit', 'C:\\app\\src\\CoursePage.jsx')]);
    assert.deepEqual(M.summaryLine(steps, { running: true, elapsed: 14 }), { state: 'running', text: 'Read 1 file, editing CoursePage.jsx', tail: '14s', failed: 0 });
    assert.equal(M.summaryLine([], { running: true }).text, 'Working');
  });

  check('a failed step marks the line', () => {
    const failed = M.stepsFromLive([started('c1', 'Bash', 'terminal', 'a'), finished('c1', 'Bash', false)]);
    assert.deepEqual(M.summaryLine(failed), { state: 'failed', text: 'Ran a command', tail: '', failed: 1 });
  });

  check('a step names the files it wrote, for links in the open strip', () => {
    const [edit, bash, bad] = M.stepsFromLive([started('c1', 'apply_patch', 'edit', 'a/b.js, a/c.js'), finished('c1', 'apply_patch'), started('c2', 'Bash', 'terminal', 'x.txt'), finished('c2', 'Bash'),
      started('c3', 'Edit', 'edit', 'd.md'), finished('c3', 'Edit', false)]);
    assert.deepEqual(M.stepFiles(edit), ['a/b.js', 'a/c.js']);
    assert.deepEqual(M.stepFiles(bash), []); assert.deepEqual(M.stepFiles(bad), []);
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
