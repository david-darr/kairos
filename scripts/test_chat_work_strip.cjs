// The work strip's rules, without Electron: node scripts/test_chat_work_strip.cjs (static/js/chatWorkModel.js)
//   - live packets become one step per call; a saved reply's work becomes the same shape
//   - one plain line: each kind of work once, in order ("Read 3 files, edited App.jsx"); a clipped name keeps its head
//   - running: "Working ·" and what it is doing now, and the time; a failed step marks it
//   - a step in plain words; the kinds so far for the header icons; repeats in a row fold into one line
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
    const steps = M.stepsFromWork({ steps: [{ name: 'Edit', kind: 'edit', target: 'db/schema.sql', ok: true, seconds: 0.4, at: 5 }, { name: 'mcp__claude_ai_Atlassian__x', kind: 'connector', target: '', ok: true, chip: { name: 'Atlassian', product: 'atlassian', account: 'Work', action: 'Read page' } }] });
    assert.deepEqual(steps.map(s => [s.kind, s.running, s.chip?.name]), [['edit', false, undefined], ['connector', false, 'Atlassian']]);
    assert.deepEqual(M.stepsFromWork(null), []);
  });

  const mixed = () => M.stepsFromLive([
    started('c1', 'Bash', 'terminal', 'a'), finished('c1', 'Bash'), started('c2', 'Bash', 'terminal', 'b'), finished('c2', 'Bash'), started('c3', 'Bash', 'terminal', 'c'), finished('c3', 'Bash'),
    started('c4', 'Edit', 'edit', 'db/schema.sql'), finished('c4', 'Edit'), started('c5', 'Edit', 'edit', 'docs/a.md'), finished('c5', 'Edit'), started('c6', 'Write', 'edit', 'db/schema.sql'), finished('c6', 'Write'),
    started('c7', 'x', 'connector', '', { connector: { name: 'Atlassian', product: 'atlassian', account: 'Work', action: 'Read page' } }), finished('c7', 'x')]);

  check('one plain line: each kind of work once, in the order it was done, files counted once', () => {
    const line = M.summaryLine(mixed());
    assert.equal(line.text, 'Ran 3 commands, edited 2 files, used Atlassian');
    assert.deepEqual([line.state, line.tail, line.failed], ['done', '', 0]);
    const reads = M.stepsFromWork({ steps: [{ name: 'Grep', kind: 'read', target: 'JAVA-02' }, { name: 'Grep', kind: 'read', target: '12 - Northwind' },
      { name: 'Read', kind: 'read', target: 'C:\\vault\\note' }, { name: 'Edit', kind: 'edit', target: 'C:\\vault\\Deliverables\\W1 JAVA-02 Deliverable - Fix the Checkout That Ov … rin' }] });
    assert.equal(M.summaryLine(reads).text, 'Read 3 files, edited W1 JAVA-02 Deliverable - Fix the Checkout That Ov…', 'a clipped name keeps its head');
    assert.equal(M.summaryLine(M.stepsFromLive([started('c1', 'Write', 'edit', 'a/new.md'), finished('c1', 'Write')])).text, 'Wrote new.md');
    assert.equal(M.summaryLine(M.stepsFromLive([started('c1', 'WebSearch', 'search', 'q'), finished('c1', 'WebSearch')])).text, 'Searched the web');
  });

  check('running: "Working ·" and what it is doing now in plain words, and the time', () => {
    const steps = M.stepsFromLive([started('c1', 'Read', 'read', 'src/CoursePage.jsx'), finished('c1', 'Read'), started('c2', 'Edit', 'edit', 'C:\\app\\src\\CoursePage.jsx')]);
    assert.deepEqual(M.summaryLine(steps, { running: true, elapsed: 14 }), { state: 'running', text: 'Working · Editing CoursePage.jsx', tail: '14s', failed: 0 });
    assert.equal(M.summaryLine([], { running: true }).text, 'Working · Thinking');
    const idle = M.stepsFromLive([started('c1', 'Read', 'read', 'a.md'), finished('c1', 'Read')]);
    assert.equal(M.activity(idle), 'Thinking', 'between steps');
    assert.equal(M.activity(idle, { answering: true }), 'Writing the reply', 'the answer has started');
    // A command, a query or a tool is never spelled out in the header: one calm line.
    const now = (name, kind, summary, extra) => M.activity(M.stepsFromLive([started('c1', name, kind, summary, extra)]));
    assert.deepEqual([now('Bash', 'terminal', 'npm run build -- --long'), now('WebSearch', 'search', 'q'), now('Skill', 'skills', 'docx'), now('Grep', 'read', 'TODO'), now('mcp__x__make_chart', 'other', '')],
      ['Running a command', 'Searching the web', 'Using a skill', 'Reading a file', 'Using make chart']);
    assert.equal(now('x', 'connector', '', { connector: { name: 'Atlassian' } }), 'Using Atlassian');
  });

  check('a step in plain words: a short verb before its target, a whole phrase without one', () => {
    const verb = (name, kind, target, running = false) => M.stepVerb({ name, kind, target }, { running });
    assert.deepEqual([verb('Bash', 'terminal', 'npm test'), verb('Bash', 'terminal', ''), verb('Edit', 'edit', 'x.py'), verb('Write', 'edit', 'x.py'), verb('Read', 'read', 'a.md'), verb('Read', 'read', '')],
      ['Ran', 'Ran a command', 'Edited', 'Wrote', 'Read', 'Read a file']);
    assert.deepEqual([verb('Grep', 'read', 'TODO'), verb('Glob', 'read', '*.md'), verb('LS', 'read', 'src'), verb('WebSearch', 'search', 'q'), verb('WebSearch', 'search', ''), verb('WebFetch', 'web', '')],
      ['Searched files for', 'Looked for', 'Listed', 'Searched for', 'Searched the web', 'Fetched a page']);
    assert.deepEqual([verb('grep_search', 'read', 'TODO'), verb('find_by_name', 'read', '*.md'), verb('write_to_file', 'edit', 'x.py'), verb('view_file', 'read', 'a.md')],
      ['Searched files for', 'Looked for', 'Wrote', 'Read'], "Antigravity's own tools");
    assert.deepEqual([verb('Skill', 'skills', 'docx'), verb('browser_open', 'browser', ''), verb('Task', 'agent', ''), verb('mcp__x__make_chart', 'other', ''), verb('', 'other', '')],
      ['Used a skill', 'Used the browser', 'Worked with an agent', 'Used make chart', 'Used a tool']);
    assert.deepEqual([verb('Bash', 'terminal', 'npm test', true), verb('Edit', 'edit', '', true), verb('Skill', 'skills', '', true)], ['Running', 'Editing a file', 'Using a skill']);
    assert.equal(M.toolName('mcp__claude_ai_Atlassian__get-page'), 'get page');
  });

  check('the kinds of step so far, once each in order, for the header icons', () => {
    assert.deepEqual(M.stepKinds(mixed()).map(k => k.kind + (k.chip ? ':' + k.chip.name : '')), ['terminal', 'edit', 'connector:Atlassian']);
    assert.deepEqual(M.stepKinds([]), []);
  });

  check('the list folds repeats in a row into one line and keeps the order', () => {
    const groups = M.stepGroups(M.stepsFromLive([started('c1', 'Read', 'read', 'a.md'), finished('c1', 'Read'), started('c2', 'Read', 'read', 'b.md'), finished('c2', 'Read'), started('c3', 'Grep', 'read', 'x'), finished('c3', 'Grep'),
      started('c4', 'Bash', 'terminal', 'npm test'), finished('c4', 'Bash', false), started('c5', 'Read', 'read', 'c.md'), finished('c5', 'Read'),
      started('c6', 'mcp__x__draw', 'other', ''), finished('c6', 'mcp__x__draw'), started('c7', 'mcp__x__draw', 'other', ''), started('c8', 'mcp__x__save', 'other', '')]));
    assert.deepEqual(groups.map(g => [g.key, g.kind, g.steps.length, g.label, g.running, g.failed]), [['gc1', 'read', 3, 'Read 3 files', false, 0], ['gc4', 'terminal', 1, '', false, 1],
      ['gc5', 'read', 1, '', false, 0], ['gc6', 'other', 2, 'Used draw 2 times', true, 0], ['gc8', 'other', 1, '', true, 0]]);
    assert.deepEqual(M.stepGroups(mixed()).map(g => g.label), ['Ran 3 commands', 'Edited 2 files', '']);
    assert.deepEqual(M.stepGroups([]), []);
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
