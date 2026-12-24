// The work strip and file cards under a reply (chat workspace A2, 2026-12-04; static/js/chatWorkStrip.js, chatWorkModel.js).
// Run with `ui-smoke.cjs --chat-work-only`; the full run includes it in part 1. The rules themselves (folding, grouping,
// the notes/answer split) are scripts/test_chat_work_strip.cjs.
//
// A saved chat ("w1") stands in for the server while demoState.chatWork is set, with a reply that kept `work`; a live turn
// ("w2") is driven step by step. Checked: a saved reply draws one quiet closed line ("Read 2 files, ran a command, edited
// 2 files": no border, no pills, no icons) and only its answer; the keyboard opens it (aria-expanded follows) to its notes
// and a short list of steps, an icon and a plain label each, repeats folded ("Read 2 files"), edited files as links, and a
// step opens to what it did; file cards open the workspace (never Chat files); an old reply with no `work` draws as
// before; a live reply is an open header ("Working · Editing CoursePage.jsx", a spinner, an icon per kind so far) over its
// steps, with no second status chip beside it, folds the model's notes, and closes to its one line with the answer and a
// file card when it ends; the spinner is still under reduced motion; Night and Parchment; a phone gets 44 px targets and
// no sideways scroll. Pictures go to CHAT_WORK_SHOTS (default data/ui-review/chat-work).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NOTES = 'Let me look at the schema first. The enrollments table needs a composite key.';
const ANSWER = ' Done. The schema has enrollments and waitlist.';
const T = 1_790_000_000;

function backend({ state, liveRuns, liveBroadcast }) {
  const chats = () => ({
    w1: { id: 'w1', title: 'Add enrollments', model_endpoint_id: 'm1', created_at: T, updated_at: T + 60, messages: [
      { role: 'user', content: 'Add the enrollment tables.', ts: T },
      { role: 'assistant', content: NOTES + ANSWER, ts: T + 50, run_id: 'rw1', work: { seconds: 48, answer_from: NOTES.length, more: 0, steps: [
        { name: 'Read', kind: 'read', target: 'db/schema.sql', ok: true, seconds: 0.1, at: T + 1 },
        { name: 'Read', kind: 'read', target: 'db/seed.sql', ok: true, seconds: 0.1, at: T + 2 },
        { name: 'Bash', kind: 'terminal', target: 'psql -f schema.sql capstone_dev', ok: true, seconds: 3.4, at: T + 3 },
        { name: 'Edit', kind: 'edit', target: 'db/schema.sql', ok: true, seconds: 0.4, at: T + 4 },
        { name: 'Edit', kind: 'edit', target: 'docs/SQL-02 write-up.md', ok: true, seconds: 0.3, at: T + 5 }] } },
      { role: 'user', content: 'Thanks. And an old one?', ts: T + 60 },
      { role: 'assistant', content: 'An old reply: no work kept, so it draws as before.', ts: T + 61 }] },
    w2: { id: 'w2', title: 'Live work', model_endpoint_id: 'm1', created_at: T, updated_at: T + 60, messages: [{ role: 'user', content: 'Add an Enroll button.', ts: T }] },
  });
  const run = () => ({ id: 'rw1', surface: 'chat', label: 'Add enrollments', model: 'x', outcome: 'finished', started_at: T, ended_at: T + 50, parent: null, children: [], helpers: [], steps: [
    { at: T + 3, kind: 'tool_started', name: 'Bash', ok: null, detail: '{"command":"psql -f schema.sql capstone_dev"}', seconds: null },
    { at: T + 6, kind: 'tool_finished', name: 'Bash', ok: true, detail: 'CREATE TABLE\nCREATE INDEX', seconds: 3.4 }] });
  const live = (id, type, value) => {
    const r = liveRuns[id]; if (!r || r.status !== 'processing') return;
    if (type === 'chunk') { r.text += value; r.revision++; liveBroadcast({ type, sessionId: id, turnId: r.turnId, revision: r.revision, chunk: value }); return; }
    // As services/chat_live.py: the text so far was narration, so it is cleared and the steps' marks start again.
    if (type === 'interim') { r.text = ''; for (const step of r.toolSteps) step.text_at = 0; r.revision++; liveBroadcast({ type, sessionId: id, turnId: r.turnId, revision: r.revision }); return; }
    r.toolSteps.push(value); r.revision++; liveBroadcast({ type: 'tool_step', sessionId: id, turnId: r.turnId, revision: r.revision, value });
  };
  return {
    start() { state.chatWork = true; },
    stop() {
      delete state.chatWork;
      if (liveRuns.w2) { delete liveRuns.w2; liveBroadcast({ type: 'snapshot', runs: structuredClone(liveRuns) }); }   // the window forgets the finished turn
    },
    begin() {
      liveRuns.w2 = { turnId: 'turn-w2', sessionTitle: 'Live work', prompt: 'Add an Enroll button.', text: '', startedAt: Date.now() / 1000 - 14, status: 'processing', stopping: false,
        permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: 'w2', run: structuredClone(liveRuns.w2) });
    },
    chunk: text => live('w2', 'chunk', text),
    step: value => live('w2', 'step', value),
    interim: () => live('w2', 'interim'),
    finish() {
      const r = liveRuns.w2; if (!r) return;
      Object.assign(r, { status: 'done' }); r.revision++;
      liveBroadcast({ type: 'update', sessionId: 'w2', turnId: r.turnId, revision: r.revision, changes: { status: 'done', stopping: false, permission: null, error: null } });
    },
    serve(url, req, res) {
      if (!state.chatWork || req.method !== 'GET') return false;
      const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
      const m = /^\/api\/sessions\/(w1|w2)$/.exec(url.pathname);
      if (m) return json({ ...chats()[m[1]], permission_mode: 'base' });
      if (url.pathname === '/api/runs/rw1') return json(run());
      return false;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, work, root }) => {
  const folder = process.env.CHAT_WORK_SHOTS || path.join(root, 'data', 'ui-review', 'chat-work');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.click(); return true; })()`);
  const text = selector => js(`(document.querySelector(${q(selector)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)}`);
  };
  const card = n => `#chat-messages .msg.assistant:nth-of-type(${n})`;

  work.start();
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");

    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      // -- a saved reply ---------------------------------------------------------------------------------------
      await openChat('w1');
      await waitFor("document.querySelectorAll('#chat-messages .work-strip').length === 1");
      const strip = '#chat-messages .work-strip';
      assert.equal(await js(`document.querySelector(${q(strip)}).open`), false, `${look}: closed by default`);
      assert.equal(await text(`${strip} .work-sum`), 'Read 2 files, ran a command, edited 2 files');
      // One quiet line (2026-12-04, David): no card border, no pills, no icons.
      const calm = await js(`(() => { const n = document.querySelector(${q(strip)}), cs = getComputedStyle(n); return { border: cs.borderTopWidth, bg: cs.backgroundColor, pills: n.querySelectorAll('.work-chip, .work-spin:not([hidden]), .work-kinds > *, .connector-mark').length,
        h: Math.round(n.querySelector('summary').getBoundingClientRect().height) }; })()`);
      assert.deepEqual([calm.border, calm.bg, calm.pills], ['0px', 'rgba(0, 0, 0, 0)', 0], `${look}: plain text: ${JSON.stringify(calm)}`);
      assert.ok(calm.h <= 28, `${look}: one line: ${calm.h}`);
      await shot(`strip-collapsed-${look}`);
      const msgs = await js("[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].map(n => n.textContent.trim())");
      assert.equal(msgs[0], ANSWER.trim(), `${look}: the reply shows only its answer: ${msgs[0]}`);
      assert.ok(!msgs[0].includes('composite key'), 'the notes are not in the reply');
      assert.equal(msgs[1], 'An old reply: no work kept, so it draws as before.');
      assert.equal(await js("document.querySelectorAll('#chat-messages .work-strip').length"), 1, 'an old reply has no strip');
      assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .work-file')].map(n => n.title)"), ['db/schema.sql', 'docs/SQL-02 write-up.md'], 'a card for each file written');
      assert.equal(await js("document.querySelector('#chat-messages .work-body')?.childElementCount || 0"), 0, 'the steps are drawn when it is opened');
      // The keyboard opens it, and its summary says so.
      assert.equal(await js(`document.querySelector(${q(strip + ' > summary')}).getAttribute('aria-expanded')`), 'false', `${look}: aria-expanded while closed`);
      await js(`document.querySelector(${q(strip + ' > summary')}).focus()`);
      for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' });
      await waitFor(`document.querySelector(${q(strip)}).open`);
      await waitFor(`document.querySelector(${q(strip + ' > summary')}).getAttribute('aria-expanded') === 'true'`);   // aria-expanded follows
      await waitFor("!!document.querySelector('#chat-messages .work-notes')");
      assert.ok((await text('#chat-messages .work-notes')).includes('composite key'), `${look}: the notes sit inside the strip`);
      // A short list: an icon and a plain label each, repeats in a row folded into one line.
      assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .work-body > :is(.work-step, .work-group) > summary')].map(n => [n.querySelector('.work-ico')?.dataset.kind, n.querySelectorAll('.work-ico svg').length, n.querySelector('.work-step-verb').textContent, n.getAttribute('aria-expanded')])"),
        [['read', 1, 'Read 2 files', 'false'], ['terminal', 1, 'Ran', 'false'], ['edit', 1, 'Edited 2 files', 'false']], `${look}: icon and label, repeats folded`);
      assert.equal(await js("getComputedStyle(document.querySelector('#chat-messages .work-ico .connector-mark')).backgroundColor"), 'rgba(0, 0, 0, 0)', `${look}: a bare icon, not a tile`);
      await click('#chat-messages .work-body > .work-group > summary');
      assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .work-group[open] .work-step')].map(n => n.textContent)"), ['Readdb/schema.sql0.1s', 'Readdb/seed.sql0.1s'], `${look}: a folded line opens to its steps`);
      assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .work-body .work-step-file')].map(n => n.textContent)"), ['db/schema.sql', 'docs/SQL-02 write-up.md'],
        `${look}: an edited file is a link`);
      await shot(`strip-expanded-${look}`);
      await js("document.querySelector('#chat-messages .work-body > .work-step').open = true");   // the Ran step
      await waitFor("!!document.querySelector('#chat-messages .work-step[open] .run-step-detail')");
      assert.ok((await text('#chat-messages .work-step[open] .work-step-detail')).includes('psql'), `${look}: a step opens to what it did`);
      await shot(`saved-${look}`);
      await js(`document.querySelector(${q(strip)}).open = false`);
      // A file card, and a file link in the strip, open the workspace at that file: never Chat files.
      await click('#chat-messages .work-file');
      await waitFor("!!document.querySelector('.chat-workspace-pane')");
      assert.ok(!(await js("!!document.querySelector('.chat-files-panel, [data-pane-kind=\"files\"]')")), `${look}: not Chat files`);
      await js("document.querySelector('.chat-side-panel .sp-close')?.click()");
      await waitFor("!document.querySelector('.chat-workspace-pane')");
      assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1")), `${look}: no sideways scroll`);
    }

    // -- a live reply ---------------------------------------------------------------------------------------------
    await setTheme('default');
    work.begin();
    await openChat('w2');
    await delay(500);
    work.chunk('Checking the page first. ');
    await waitFor("document.querySelector('#chat-messages .msg.assistant:last-of-type .msg-body')?.textContent.includes('Checking')");
    assert.equal(await js("document.querySelectorAll('#chat-messages .work-strip:not([hidden])').length"), 0, 'no strip until the first step');
    work.step({ phase: 'started', id: 'l1', name: 'Read', kind: 'read', summary: 'src/CoursePage.jsx', at: T + 100, text_at: 25 });
    work.step({ phase: 'finished', id: 'l1', name: 'Read', kind: 'read', ok: true, seconds: 0.1, at: T + 101, output: '86 lines', text_at: 25 });
    work.step({ phase: 'started', id: 'l2', name: 'Edit', kind: 'edit', summary: 'src/CoursePage.jsx', at: T + 102, text_at: 25 });
    const live = '#chat-messages .work-strip';
    await waitFor(`!!document.querySelector(${q(live + ':not([hidden])')})`);
    // The live header: a spinner, "Working ·" and what it is doing, an icon per kind of step so far, a chevron; open over its steps.
    assert.ok(await js(`!document.querySelector(${q(live + ' > summary .work-spin')}).hidden`), 'a spinner while it runs');
    await waitFor(`document.querySelector(${q(live + ' .work-sum')})?.textContent === 'Working · Editing CoursePage.jsx'`);
    assert.deepEqual(await js(`[...document.querySelectorAll(${q(live + ' > summary .work-kinds .work-ico')})].map(n => n.dataset.kind)`), ['read', 'edit'], 'an icon for each kind so far');
    assert.deepEqual(await js(`(n => [n.open, n.dataset.state, n.querySelector('summary').getAttribute('aria-expanded'), !!n.querySelector('summary > .work-chev svg')])(document.querySelector(${q(live)}))`), [true, 'running', 'true', true], 'open while it works');
    assert.deepEqual(await js(`[...document.querySelectorAll(${q(live + ' .work-body > .work-step > summary')})].map(n => [n.querySelector('.work-ico').dataset.kind, n.querySelector('.work-step-verb').textContent, !!n.querySelector('.work-live')])`),
      [['read', 'Read', false], ['edit', 'Editing', true]], 'the steps so far, the running one marked');
    assert.equal(await js("getComputedStyle(document.querySelector('#chat-messages .msg.assistant:last-of-type .chat-activity')).display"), 'none', 'one progress display: the chip gives way to the strip');
    // Reduced motion (emulated through the debugger): the spinner and the running dot are still.
    const spinning = () => js(`[...document.querySelectorAll(${q(live + ' .work-spin svg, ' + live + ' .work-live')})].map(n => getComputedStyle(n).animationName)`);
    const dbg = win.webContents.debugger;
    const mine = !dbg.isAttached();   // ui-smoke already holds the debugger; on its own this attaches and lets go
    if (mine) dbg.attach('1.3');
    try {
      await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      assert.deepEqual(await spinning(), ['none', 'none'], 'still under reduced motion');
      await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    } finally { if (mine) dbg.detach(); }
    assert.deepEqual(await spinning(), ['work-spin', 'work-pulse'], 'and moving otherwise');
    assert.equal(await js("document.querySelector('#chat-messages .msg.assistant:last-of-type .msg-body')?.textContent.includes('Checking') || false"), false, 'the model\'s note left the reply for the strip');
    await shot('live-running');
    work.step({ phase: 'finished', id: 'l2', name: 'Edit', kind: 'edit', ok: true, seconds: 0.4, at: T + 103, output: 'ok', text_at: 25 });
    // Interim narration (reply-length, 2026-12-04): what the model says between tools shows while it is typed, and
    // when the server marks it `interim` it leaves the reply for one quiet line in the strip.
    work.chunk('The page is read;\nnow adding the button.');
    await waitFor("document.querySelector('#chat-messages .msg.assistant:last-of-type .msg-body')?.textContent.includes('now adding the button')");
    work.interim();
    await waitFor("!document.querySelector('#chat-messages .msg.assistant:last-of-type .msg-body')?.textContent.includes('now adding the button')");
    assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .work-strip .work-interim')].map(n => n.textContent)"),
      ['Checking the page first. The page is read; now adding the button.'], 'the narration is one quiet line in the strip');
    assert.equal(await js(`document.querySelector(${q(live)}).open`), true, 'and the strip stays open while the reply works');
    assert.equal(await js("document.querySelectorAll('#chat-messages .work-notes').length"), 0, 'nothing is left as notes');
    work.step({ phase: 'started', id: 'l3', name: 'Bash', kind: 'terminal', summary: 'npm test', at: T + 104, text_at: 0 });
    work.step({ phase: 'finished', id: 'l3', name: 'Bash', kind: 'terminal', ok: true, seconds: 1.2, at: T + 105, output: 'ok', text_at: 0 });
    work.chunk('Done: the Enroll button is on the course page.');
    await waitFor("document.querySelector('#chat-messages .msg.assistant:last-of-type .msg-body')?.textContent.includes('Done: the Enroll')");
    work.finish();
    await waitFor(`document.querySelector(${q(live + ' .work-sum')})?.textContent === 'Read 1 file, edited CoursePage.jsx, ran a command'`);
    // Over: it closes to its one plain line, no spinner and no icons, and opens again on a click.
    assert.deepEqual(await js(`(n => [n.open, n.dataset.state, n.querySelector('.work-spin').hidden, n.querySelectorAll('.work-kinds > *').length, n.querySelector('summary').getAttribute('aria-expanded')])(document.querySelector(${q(live)}))`),
      [false, 'done', true, 0, 'false'], 'closed to one line once it is over');
    await waitFor("!!document.querySelector('#chat-messages .work-file')");
    assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .work-file')].map(n => n.title)"), ['src/CoursePage.jsx']);
    await shot('live-done');
    await click(live + ' > summary');
    await waitFor(`document.querySelector(${q(live)}).open`);
    assert.deepEqual(await js(`[...document.querySelectorAll(${q(live + ' .work-body > .work-step .work-step-verb')})].map(n => n.textContent)`), ['Read', 'Edited', 'Ran'], 'reopened: the same steps');
    assert.ok((await text('#chat-messages .work-interim')).includes('Checking the page first.'), 'the narration is in the strip');
    const answer = await text('#chat-messages .msg.assistant:last-of-type .msg-body');
    assert.ok(!answer.includes('Checking') && !answer.includes('now adding') && answer.includes('Done: the Enroll'), 'the reply holds only the answer: ' + answer);
    const quiet = await js("(() => { const n = document.querySelector('#chat-messages .work-interim'), r = n.getBoundingClientRect(); return { h: Math.round(r.height), lines: getComputedStyle(n).whiteSpace }; })()");
    assert.ok(quiet.h <= 26 && quiet.lines === 'nowrap', 'one line: ' + JSON.stringify(quiet));
    assert.equal(await js("getComputedStyle(document.querySelector('#chat-messages .msg.assistant:last-of-type .chat-activity')).display"), 'none', 'a finished reply has one status: the strip');
    await shot('live-done-open');

    // -- a phone ------------------------------------------------------------------------------------------------
    win.setContentSize(390, 844); await delay(600);
    await openChat('w1');
    await waitFor("document.querySelectorAll('#chat-messages .work-strip').length === 1");
    const targets = await js("[document.querySelector('#chat-messages .work-strip > summary'), document.querySelector('#chat-messages .work-files-summary')].map(n => Math.round(n.getBoundingClientRect().height))");
    assert.ok(targets.every(h => h >= 44), 'strip and the files card are 44 px targets on a phone: ' + targets);
    // One card stands for the files on a phone (chat P1): "2 files changed · View", and it opens the workspace at Changes.
    assert.equal(await js("[...document.querySelectorAll('#chat-messages .work-file')].filter(n => n.getClientRects().length).length"), 0, 'no card per file on a phone');
    assert.equal(await js("document.querySelector('#chat-messages .work-files-summary').textContent"), '2 files changed· View');
    assert.equal(await js("document.querySelectorAll('.chat-workspace-pane').length"), 0, 'the workspace never opens by itself on a phone');
    await click('#chat-messages .work-files-summary');
    await waitFor("document.querySelector('.chat-workspace-pane')?.dataset.mode === 'changes'");
    await js("document.querySelector('.chat-side-panel .sp-close')?.click()");
    await waitFor("!document.querySelector('.chat-workspace-pane')");
    assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1 || document.getElementById('chat-messages').scrollWidth > document.getElementById('chat-messages').clientWidth + 1")), 'no sideways scroll on a phone');
    await shot('phone-saved');
  } finally {
    work.stop();
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");   // as ui-smoke starts it
    await setTheme(startTheme);
  }
  console.log('PASS: the work strip (a saved reply as one quiet line and only its answer, notes and a plain step list inside with file links, a step opens to what it did, file cards open the workspace, an old reply unchanged; a live reply as an open header with a spinner, kind icons and its steps and no second chip, folded notes, closed to one line when it ends; the keyboard and aria-expanded; reduced motion; Night and Parchment; a phone).');
};

module.exports.backend = backend;
