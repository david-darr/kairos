// Desktop states (2.4.0 Chats item 6, approved by David 2026-12-18; Designs/Chats spec "6. Desktop states" and the
// "Deliverables and desktop states" boards). Files: static/js/chatPeek.js, chatPeekModel.js, chatWorkspaceFill.js,
// static/css/chat-peek.css, chat-workspace-fill.css, and their hooks in views/chat.js, chatWorkspacePane.js and
// chatWorkingFiles.js. Run with `ui-smoke.cjs --desktop-states-only`; the rules alone are scripts/test_chat_desktop_states.cjs.
//
// It reuses the chat and workspace of working-files-checks.cjs ("wf1", orbit-launch) with a longer history, so there is
// something to scroll up through while Kairos works.
//   off        both host features off: hovering the jump control shows nothing; Fill the window is today's.
//   peek A     scrolled up while the turn runs, hovering the jump control opens "While you read" 12 px above it: the three
//              newest steps (round mark, words, detail, the time in gold), "See the failure" (a step failed) and "Jump to
//              latest". The reading place does not move. Escape closes it and leaves the place; Shift+Enter on the focused
//              control opens it; a press still jumps.
//   full       Fill the window: "Workspace / orbit-launch · main", the switch, "Back to the chat" with Esc; the 250 px
//              SCOPE column (This turn), the editor in the middle, the 330 px column with NOTES FOR KAIROS and CHECKS.
//   back       Escape: the split comes back; two notes not sent leave "2 notes kept, not sent" with Review above the
//              prompt bar; Review opens the notes; nothing was sent.
//   pictures   Night and Parchment at 1440 × 900: peek, full, back. To DESKTOP_STATES_SHOTS (default data/ui-review/desktop-states).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workingFiles = require('./working-files-checks.cjs');

const SID = 'wf1';
const T = 1_790_000_000;

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root, writes = [] }) => {
  const folder = process.env.DESKTOP_STATES_SHOTS || path.join(root, 'data', 'ui-review', 'desktop-states');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const capture = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(300); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const shotBoth = async name => { await capture(`Night-${name}`); await setTheme('default'); await capture(`Parchment-${name}`); await setTheme('night'); };
  const click = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) throw Error('Nothing at ' + ${q(sel)}); n.click(); return true; })()`);
  const shown = sel => js(`(() => { const n = document.querySelector(${q(sel)}); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0; })()`);
  const text = sel => js(`document.querySelector(${q(sel)})?.textContent.trim() ?? null`);
  const box = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, cx: r.x + r.width / 2 }; })()`);
  const colour = expr => js(`(() => { const n = document.createElement('i'); n.style.color = ${q(expr)}; document.body.append(n); const c = getComputedStyle(n).color; n.remove(); return c; })()`);
  const hover = (sel, type) => js(`(() => { const n = document.querySelector(${q(sel)}); n.dispatchEvent(new PointerEvent(${q(type)}, { bubbles: false, pointerType: 'mouse' })); return true; })()`);
  const key = async (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await delay(150);
  };
  const scrollTop = () => js("document.querySelector('#chat-messages').scrollTop");

  // The live turn, through working-files-checks.cjs's backend (services/chat_live.py's packets).
  const live = workingFiles.live();
  const run = () => live.liveRuns[SID];
  const step = value => { const r = run(); r.toolSteps.push(value); r.revision++; live.liveBroadcast({ type: 'tool_step', sessionId: SID, turnId: r.turnId, revision: r.revision, value }); };
  const status = files => live.liveBroadcast({ type: 'file_status', sessionId: SID, turnId: run().turnId, seq: 50 + files.length, files, closed: [], reveal: null });
  const row = (p, s, extra = {}) => ({ key: `orbit:${p}`, root: 'orbit', path: p, name: p.split('/').pop(), status: s, call: 's1', check: null, ...extra });
  // Each part starts its own turn: a second 'started' for a turn the page already saw finish is (rightly) ignored.
  let turns = 0;
  const begin = () => {
    const turnId = `ds-${14 + turns++}`;
    demoState.wfRunning = true; demoState.wfTurnId = turnId;
    live.liveRuns[SID] = { turnId, sessionTitle: 'Orbit launch page', prompt: 'Also keep the star rating visible.', text: '', startedAt: Date.now() / 1000 - 100,
      status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
    live.liveBroadcast({ type: 'started', sessionId: SID, run: structuredClone(run()) });
  };
  const finish = () => {
    const r = run(); demoState.wfRunning = false; r.status = 'done'; r.revision++;
    live.liveBroadcast({ type: 'update', sessionId: SID, turnId: r.turnId, revision: r.revision, changes: { status: 'done', stopping: false, permission: null, error: null } });
  };
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' }); await delay(200);
    await navigate('chat', { sessionId: SID });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(SID)} && document.querySelectorAll('#chat-messages .msg').length >= 8`);
    await delay(400);
  };
  const reset = () => js(`Promise.all([import('/static/js/chatWorkingFiles.js').then(m => { m.forgetWorkingFeatures(); m.waitingNotes(${q(SID)}).splice(0); }),
    import('/static/js/chatWorkspaceFill.js').then(m => m.forgetDesktopStates()), import('/static/js/chatTurnCard.js').then(m => m.forgetTurnHistory())]).then(() => true)`);
  const toTop = async () => { await js("document.querySelector('#chat-messages').scrollTop = 0"); await waitFor("document.querySelector('.jump-latest')?.dataset.shown === 'true'", 4000); await delay(300); };
  const openWorkspace = async () => {
    if (!(await shown('.chat-workspace-pane'))) await click('.chat-pane-toolbar [data-pane-button="workspace"]');
    await waitFor("!!document.querySelector('.chat-workspace-pane .cw-row')", 6000);
  };

  // A longer history above the turn, so the reader can be away from the end.
  const filler = Array.from({ length: 6 }, (_, i) => [
    { role: 'user', content: `Earlier ask ${i + 1}: tighten section ${i + 1}.`, ts: T - 4000 + i * 100 },
    { role: 'assistant', content: `Section ${i + 1} is tighter now.\n\n${'The spacing follows the eight-point grid and the type scale stays as it was. '.repeat(6)}`, ts: T - 3950 + i * 100 }]).flat();
  demoState.workingFiles = true; demoState.wfOn = true; demoState.wfBefore = filler;
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await setTheme('night');

    // -- off ---------------------------------------------------------------------------------------------------------------
    demoState.dsPeek = false; demoState.dsFill = false; await reset();
    await openChat();
    begin();
    step({ phase: 'started', id: 's1', name: 'Edit', kind: 'edit', summary: 'src/Hero.jsx', at: T + 70, text_at: 0 });
    await toTop();
    await hover('.jump-latest', 'pointerenter'); await delay(500);
    assert.equal(await shown('.cp-card'), false, 'off: hovering shows nothing');
    await hover('.jump-latest', 'pointerleave');
    await openWorkspace();
    await click('.cw-fill'); await delay(500);
    assert.equal(await js("!!document.querySelector('.cw-root.cw-full')"), false, 'off: Fill the window is today\'s');
    assert.equal(await shown('.cw-full-back'), false);
    await click('.cw-fill'); await delay(300);
    finish(); await delay(300);

    // -- peek A ------------------------------------------------------------------------------------------------------------
    demoState.dsPeek = true; demoState.dsFill = true; await reset();
    await openChat();
    begin();
    step({ phase: 'started', id: 's2', name: 'Edit', kind: 'edit', summary: 'src/Hero.jsx', at: T + 60, text_at: 0 });
    step({ phase: 'finished', id: 's2', name: 'Edit', ok: true, seconds: 1, at: T + 61 });
    step({ phase: 'started', id: 's3', name: 'Bash', kind: 'terminal', summary: 'npm run build:styles', at: T + 120, text_at: 0 });
    step({ phase: 'finished', id: 's3', name: 'Bash', ok: true, seconds: 2, at: T + 122 });
    step({ phase: 'started', id: 's4', name: 'Bash', kind: 'terminal', summary: 'npm test -- hero', at: T + 180, text_at: 0 });
    step({ phase: 'finished', id: 's4', name: 'Bash', ok: false, seconds: 3, at: T + 183, output: 'Heading wraps at 375 px' });
    status([row('src/Hero.jsx', 'failed', { check: 's4' }), row('src/App.jsx', 'passed', { check: 's5' }), row('src/components/Ring.jsx', 'writing')]);
    await delay(300);
    await openWorkspace();
    await toTop();
    await js("document.querySelector('#chat-messages').scrollTop = 220"); await delay(300);
    const place = await scrollTop();
    await hover('.jump-latest', 'pointerenter');
    await waitFor("!!document.querySelector('.cp-card:not([hidden])')", 3000);
    await delay(250);
    const peek = await js(`(() => { const c = document.querySelector('.cp-card');
      return { title: c.querySelector('.cp-title').textContent, rows: [...c.querySelectorAll('.cp-row')].map(r => ({ step: r.querySelector('.cp-step').textContent, detail: r.querySelector('.cp-detail')?.textContent || '',
        time: r.querySelector('.cp-time').textContent, mark: r.querySelector('.cp-mark').className, timeColour: getComputedStyle(r.querySelector('.cp-time')).color })),
        failure: !c.querySelector('.cp-failure').hidden, latest: c.querySelector('.cp-latest').textContent, w: c.getBoundingClientRect().width, radius: getComputedStyle(c).borderTopLeftRadius }; })()`);
    assert.equal(peek.title, 'While you read');
    assert.equal(peek.rows.length, 3, 'the three newest steps');
    assert.deepEqual(peek.rows.map(r => r.detail), ['Hero.jsx', 'npm run build:styles', 'Heading wraps at 375 px'], 'newest last; the failed step says why');
    assert.match(peek.rows[2].mark, /is-failed/); assert.match(peek.rows[0].mark, /is-passed/);
    const pen = await colour('var(--wf-pen)');
    assert.ok(peek.rows.every(r => r.timeColour === pen && /^\d\d:\d\d$/.test(r.time)), 'the time in gold');
    assert.equal(peek.failure, true, 'a step failed: See the failure');
    assert.equal(peek.latest, 'Jump to latest');
    assert.equal(peek.w, 380); assert.equal(peek.radius, '12px');
    const face = await box('.jump-latest'), over = await box('.cp-card');
    assert.ok(Math.abs(face.y - over.bottom - 12) <= 1, `12 px above the control (${face.y - over.bottom})`);
    assert.ok(Math.abs(face.cx - over.cx) <= 2, 'centred with the control');
    assert.equal(await scrollTop(), place, 'the reading place does not move');
    await shotBoth('peek');
    await js("document.querySelector('.jump-latest').focus()");
    await key('Escape');
    assert.equal(await shown('.cp-card'), false, 'Escape closes it');
    assert.equal(await scrollTop(), place, 'and leaves the place');
    await hover('.jump-latest', 'pointerleave');
    await js("document.querySelector('.jump-latest').focus()");
    await key('Enter', ['shift']);
    await waitFor("!!document.querySelector('.cp-card:not([hidden])')", 2000);
    assert.equal(await scrollTop(), place, 'Shift+Enter opens it in place');
    await click('.cp-latest');
    await waitFor("document.querySelector('.cp-card')?.hidden === true", 2000);
    await waitFor("(() => { const m = document.querySelector('#chat-messages'); return m.scrollHeight - m.scrollTop - m.clientHeight < 40; })()", 4000);

    // -- full ----------------------------------------------------------------------------------------------------------------
    const note = (id, p, start, end, words) => ({ id, root: 'orbit', path: p, name: p.split('/').pop(), text: words,
      anchor: { path: p, base: 'a18c3f9e2b', start, end, selected: ['x'], before: [], after: [], digest: 'x' } });
    await js(`import('/static/js/chatWorkingFiles.js').then(m => { m.waitingNotes(${q(SID)}).push(${JSON.stringify(note('n1', 'src/Hero.jsx', 5, 6, 'Keep the two lines together on small screens.'))},
      ${JSON.stringify(note('n2', 'src/components/Button.jsx', 18, 18, 'Match the mobile header contrast.'))}); return true; })`);
    await js("document.querySelector('.cw-tree-wrap .cw-row[data-path=\"src\"], .cw-tree-wrap .cw-row')?.click()"); await delay(200);
    await js("[...document.querySelectorAll('.cw-tree-wrap .cw-row')].find(r => /Hero\\.jsx/.test(r.textContent))?.click()");
    await waitFor("!!document.querySelector('.chat-workspace-pane .cm-content')", 6000);
    const sent = writes.length;
    await click('.cw-fill');
    await waitFor("!!document.querySelector('.cw-root.cw-full') && !!document.querySelector('.cw-full-side .cw-full-notes')", 4000);
    await delay(600);
    const full = await js(`(() => { const r = s => document.querySelector(s)?.getBoundingClientRect(); const t = s => document.querySelector(s)?.textContent.trim();
      return { crumb: t('.cw-full-crumb'), back: t('.cw-full-back'), scope: t('.cw-full-scope-head'), scopeW: Math.round(r('.cw-root.cw-full > .cw-changes').width),
        sideW: Math.round(r('.cw-full-side').width), notes: t('.cw-full-notes .cw-full-title'), checks: t('.cw-full-checks .cw-full-title'),
        boxes: document.querySelectorAll('.cw-full-notes .wf-note-box').length, send: t('.cw-full-send .wf-send'), chatHidden: !document.querySelector('#chat-main')?.getClientRects().length,
        modes: (() => { const m = r('.sp-actions .cw-modes'), h = r('.chat-side-panel .sp-head'); return Math.round(m.x + m.width / 2 - (h.x + h.width / 2)); })(),
        thisTurn: !!document.querySelector('.cw-root.cw-full > .cw-changes .wf-turn, .cw-root.cw-full > .cw-changes .cw-chg') }; })()`);
    assert.equal(full.crumb, 'Workspace/orbit-launch · main');
    assert.equal(full.back, 'Back to the chatEsc');
    assert.equal(full.scope, 'Scope');
    assert.equal(full.scopeW, 250, 'the scope column is 250 px');
    assert.equal(full.sideW, 330, 'the notes column is 330 px');
    assert.equal(full.notes, 'Notes for Kairos2'); assert.equal(full.boxes, 2); assert.equal(full.send, 'Send 2 notes');
    assert.match(full.checks, /^Checks/);
    assert.ok(full.chatHidden, 'the card fills the chat area');
    assert.ok(Math.abs(full.modes) <= 40, `the switch sits in the middle (${full.modes})`);
    assert.ok(full.thisTurn, 'the scope column lists the changes');
    await waitFor("!!document.querySelector('.cw-root.cw-full > .cw-changes .wf-turn-head [data-id=\"turn\"][aria-selected=\"true\"]')", 4000)
      .catch(() => assert.fail('the scope column opens on This turn'));
    assert.equal(await text('.cw-full-check .cw-full-check-detail'), 'Heading wraps at 375 px', 'the failed check says why');
    await shotBoth('full');

    // -- back in the chat ------------------------------------------------------------------------------------------------------
    await js("document.querySelector('.chat-workspace-pane .cm-content')?.focus()");
    await key('Escape');
    await waitFor("!document.querySelector('.cw-root.cw-full')", 3000);
    assert.equal(await js("!!document.querySelector('.chat-layout.cw-filled')"), false, 'the split is back');
    await waitFor("(() => { const n = document.querySelector('.chat-workspace-pane .cm-content'); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0; })()", 3000)
      .catch(async () => assert.fail(`with the same file: ${await js(`(() => { const n = document.querySelector('.chat-workspace-pane .cm-content'), h = n?.closest('[hidden]');
        return JSON.stringify({ editor: !!n, hiddenBy: h ? h.className : null, rects: n?.getClientRects().length, pane: !!document.querySelector('.chat-workspace-pane')?.getClientRects().length,
          mode: document.querySelector('.chat-workspace-pane .cw-modes [aria-pressed="true"]')?.dataset.id, tab: document.querySelector('.chat-workspace-pane .cw-tab.is-active, .chat-workspace-pane [role=tab][aria-selected=true]')?.textContent }); })()`)}`));
    await waitFor("!!document.querySelector('.cw-kept')", 2000);
    assert.equal(await text('.cw-kept .cw-kept-text'), '2 notes kept, not sent');
    const kept = await box('.cw-kept'), bar = await box('.chat-input-bar') || await box('#chat-composer');
    if (bar) assert.ok(Math.abs(bar.y - kept.bottom - 12) <= 2, `12 px above the prompt bar (${bar.y - kept.bottom})`);
    assert.equal(writes.length, sent, 'nothing was sent');
    await shotBoth('back');
    await click('.cw-kept-review');
    await waitFor("!!document.querySelector('.chat-workspace-pane .wf-pop')", 3000);
    assert.equal(await js("document.querySelectorAll('.chat-workspace-pane .wf-pop .wf-note-box').length"), 2, 'Review opens the notes');
    assert.equal(await js("!!document.querySelector('.cw-kept')"), false);
    finish(); await delay(300);
  } finally {
    // Leave the sample chat while its project still answers: its open file pane reads the folders again when they change.
    try { await navigate('home'); await delay(300); } catch { /* the page may be gone */ }
    demoState.workingFiles = false; demoState.wfOn = false; demoState.dsPeek = false; demoState.dsFill = false; delete demoState.wfBefore;
    await reset().catch(() => {});
    if (startTheme) await setTheme(startTheme).catch(() => {});
  }
};
