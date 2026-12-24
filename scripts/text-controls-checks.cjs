// The header's controls in plain words (David's ask 2026-11-30; services/chat_text_controls.py): typing
// "change chat permission to auto" offers a confirm button that goes through the permission pill, "use workspace
// fast" sets the model picker, and "yes" answers the approval card on screen, naming it, in Night and Parchment,
// at desktop and phone width. Runs behind --text-controls-only.
//
// The security review's fixes it proves in the real page (2026-11-30):
// - H2: a typed answer names the card on screen (approval_id), and an answer to a card that is no longer the one
//   waiting answers nothing;
// - H3: the card that pops up never takes the keyboard: focus stays in the composer, and Enter there never
//   presses a card button;
// - H4: words alone never raise the permission; the line's button does, through the header's own route;
// - M3: the card names its chat, hides when the person leaves the chat without refusing anything, and comes back;
// - the phone layout: its sheet takes the typed "yes" itself, naming the card.
// And the re-review of d59b90c8:
// - R-H1: a typed answer goes to the card that showed when its draft began. A draft begun before the card, a "yes"
//   written for card A after card B replaced it, and a kept "yes" after a failed send all stay in the box, and none
//   is sent; typed again, the answer names the card on screen (step 4b);
// - R-L1: a Full access offer ends after its window and is never offered again from history (step 5b).
// And the re-review of 3b959bf4 ("Re-review 2"):
// - R2-M1: a queued "continue" brought back with Edit while a card shows is held, never sent as its answer (step 4c);
// - R2-L1: the one second counts again from when the window comes back into focus (step 4c);
// - R2-L2: selecting all of a held draft and typing over it begins a fresh draft that answers the card (steps 4b, 4c);
// - R2-L3: a header command that arrives after its turn ended on the server shows as applied, not as an error
//   (step 5c).
// Every step types as a person does (webContents.insertText: real beforeinput and input events); only emptying the
// box is done in code.
//
// backend() is this check's stand-in for the server's side, answering only while demoState.textControls is set:
// the same packets services/chat_live.text_control_turn sends (started, the line as a chunk, an update with the
// change, then done), and an approval answered in words (permission cleared, the line as textControlNote).
const assert = require('node:assert/strict');

const SESSION = 'tc1';
const OTHER = 'tc2';
const LOOKS = { night: { mode: 'night' }, parchment: { mode: 'default' } };
const CONFIRM_LINE = 'Full access lets tools in this chat run without asking. To switch, confirm with Switch to Full access, or pick it in the permission control.';
const HOLD_LINE = 'A request is waiting. Answer it with the buttons, or type your answer again.';
let hooks = null;   // the stand-in server's own levers, for the checks: replace the waiting card (another window answered it)
// The stand-in's yes words: the server's (core/text_controls.py _ALLOW) include "continue" and "ok".
const ALLOW_WORDS = ['yes', 'approve', 'go ahead', 'continue', 'ok'];

const askFor = (counter, title, command) => ({ kind: 'permission', id: `tc-req-${counter}`, tool: 'Bash', target: command, title, description: '',
  arguments: { command }, expires_at: Date.now() / 1000 + 120,
  choices: [{ id: 'once', label: 'Allow once', behavior: 'allow', scope: 'once' }, { id: 'reject', label: 'Reject', behavior: 'deny', scope: 'once' }] });

function backend({ state, liveRuns, liveBroadcast, liveChange, liveChunk, liveFinish }) {
  let counter = 0, turnEndedFirst = false;
  hooks = {
    // The next send that names a card arrives after the turn ended on the server, before the page heard (R2-L3).
    endTurnFirst: () => { turnEndedFirst = true; },
    // Card A is answered elsewhere and card B opens in its place, as a model's next tool call asks.
    nextCard: id => { const card = askFor(`${++counter}b`, 'Run rm -rf build', 'rm -rf build'); liveChange(id, { permission: card }); return card.id; },
    // The model's turn ends after a card was answered with its button.
    finish: id => { liveChange(id, { permission: null }); liveChunk(id, 'Stopped there.'); liveFinish(id); },
  };
  const fields = id => { state.sessionFields ||= {}; return (state.sessionFields[id] ||= { messages: [], permission_mode: 'base' }); };
  const controlTurn = (id, prompt, control) => {
    const run = liveRuns[id] = { turnId: `tc-${++counter}`, sessionTitle: 'Text controls', prompt, text: '', startedAt: Date.now() / 1000,
      status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null,
      revision: 1, textControl: null };
    const saved = fields(id);
    saved.messages = [...saved.messages, { role: 'user', content: prompt, ts: Date.now() / 1000, display_only: true, text_control: true },
      { role: 'assistant', content: control.line, ts: Date.now() / 1000, display_only: true, kind: 'text_control', text_control: control }];
    liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(run) });
    liveChunk(id, control.line);
    liveChange(id, { textControl: control });
    liveChange(id, { status: 'done', stopping: false, permission: null, error: null });
    return { turn_id: run.turnId, text_control: control };
  };
  return {
    mutate(path, method, body) {
      if (!state.textControls || method !== 'POST') return undefined;
      const id = body.session_id || path.split('/')[3];
      if (/^\/api\/sessions\/[^/]+\/permission-mode$/.test(path)) {
        fields(id).permission_mode = body.mode; state.textControls.headerModes.push(body.mode);
        return { mode: body.mode };
      }
      if (/^\/api\/permissions\/[^/]+\/answer$/.test(path)) { state.textControls.buttonAnswers.push(body.choice); return { ok: true }; }
      if (path !== '/api/chat/live') return undefined;
      const words = String(body.message || '').trim().toLowerCase().replace(/[.!]+$/, '');
      const endedFirst = turnEndedFirst && !!body.approval_id;
      if (endedFirst) turnEndedFirst = false;
      const run = endedFirst ? null : liveRuns[id];
      if (run?.status === 'processing') {
        if (!run.permission) return undefined;
        const answer = ALLOW_WORDS.includes(words) ? 'allow' : ['no', 'deny', 'stop'].includes(words) ? 'deny' : null;
        if (!answer) return { text_control: { kind: 'approval', outcome: 'not_an_answer', line: 'An approval is waiting, so nothing was run. Say yes or no, or use the buttons.' } };
        if (body.approval_id !== run.permission.id) {
          return { text_control: { kind: 'approval', outcome: 'stale', line: `The approval you answered is no longer waiting. Another one is: ${run.permission.title}. Nothing was run. Read it, then answer it.` } };
        }
        const line = `${answer === 'allow' ? 'Approved' : 'Denied'}: ${run.permission.title}`;
        state.textControls.answers.push(answer); state.textControls.approvalIds.push(body.approval_id);
        liveChange(id, { permission: null, textControlNote: line });
        setTimeout(() => { liveChunk(id, answer === 'allow' ? 'Listed three files.' : 'I did not run it.'); liveFinish(id); }, 150);
        return { text_control: { kind: 'approval', outcome: answer, line } };
      }
      const previous = fields(id).permission_mode || 'base';
      if (words === 'change chat permission to auto' || words === 'set permission mode to auto') {
        // Words never raise (H4): the line offers the confirm button and the mode stays as it was. The offer lasts the
        // server's ten minutes (R-L1); the second phrasing gets a one-second window, so a check can watch it end.
        return controlTurn(id, body.message, { kind: 'permission', changed: false, mode: previous, previous, confirm: 'auto',
          confirm_seconds: words === 'set permission mode to auto' ? 1 : 600, line: CONFIRM_LINE });
      }
      if (words === 'switch to supervised') {
        fields(id).permission_mode = 'base';
        return controlTurn(id, body.message, previous === 'base'
          ? { kind: 'permission', changed: false, mode: 'base', previous, line: 'Permission is already Supervised.' }
          : { kind: 'permission', changed: true, raised: false, mode: 'base', previous, line: 'Permission set to Supervised.' });
      }
      if (words === 'use workspace fast') {
        Object.assign(fields(id), { model_endpoint_id: 'm2', model_override: 'workspace-fast', model_effort: null });
        return controlTurn(id, body.message, { kind: 'model', changed: true, status: 'changed', model_endpoint_id: 'm2', model_override: 'workspace-fast',
          effort: null, label: 'Workspace Fast on Codex', line: 'Model changed to Workspace Fast on Codex.' });
      }
      if (words === 'list the folder' || words === 'list the folder slowly') {
        const turn = liveRuns[id] = { turnId: `tc-${++counter}`, sessionTitle: 'Text controls', prompt: body.message, text: '', startedAt: Date.now() / 1000,
          status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
        liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(turn) });
        const asked = counter;
        // "slowly": the tool asks a moment later, while the person is already writing a follow-up (R-H1).
        setTimeout(() => {
          liveChunk(id, 'Running ls. ');
          liveChange(id, { permission: askFor(asked, 'Run ls -la', 'ls -la') });
        }, words === 'list the folder slowly' ? 900 : 50);
        return { turn_id: turn.turnId };
      }
      return undefined;
    },
  };
}

async function run({ js, win, waitFor, delay, navigate, capture, demoState, writes, liveRuns }) {
  const lookBefore = await js("import('/static/js/appearance.js').then(m => JSON.stringify(m.getAppearance()))");
  // Enter sends on a wide window; a phone's Return is a new line, so there the Send button sends, as a person does.
  // `draft` empties the box in code, then types the words as a person does (real beforeinput and input events),
  // without sending; `overwrite` selects all of the box and types over it.
  const draft = async text => {
    await js("(() => { const i = document.getElementById('chat-input'); i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    if (text) await win.webContents.insertText(text);
  };
  const overwrite = async text => { await js("(() => { const i = document.getElementById('chat-input'); i.focus(); i.select(); return true; })()"); await win.webContents.insertText(text); };
  const type = async (text) => { await draft(text); await js(`(() => { const i = document.getElementById('chat-input');
    if (innerWidth <= 768) document.getElementById('chat-send').click();
    else i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`); };
  const sent = (start, words) => writes.slice(start).filter(w => w.path === '/api/chat/live' && JSON.parse(w.body).message === words);
  const answersWritten = start => writes.slice(start).filter(w => /^\/api\/permissions\/[^/]+\/answer$/.test(w.path));
  const openCard = "document.querySelector('.permission-dialog[open]')";
  // R-H1's helpers. `draft` writes in the box without sending; `enter` presses Enter there; `retype` empties the box
  // and writes again, which begins a new draft. A card is read for a moment (READ_MS) before anyone types an answer:
  // a draft begun the instant a card appears is not an answer to it.
  const READ_MS = 1100;
  const enter = () => js("(() => { document.getElementById('chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()");
  const retype = async text => { await draft(''); await draft(text); await enter(); };
  const toasted = words => `[...document.querySelectorAll('#toast-host .toast')].some(t => t.textContent.includes(${JSON.stringify(words)}))`;
  const clearToasts = () => js("document.querySelectorAll('#toast-host .toast').forEach(t => t.remove())");
  const idle = "document.getElementById('chat-send')?.dataset.mode === 'send'";
  try {
    for (const look of ['night', 'parchment']) {
      demoState.textControls = { answers: [], approvalIds: [], headerModes: [], buttonAnswers: [] };
      demoState.sessionFields = { ...(demoState.sessionFields || {}),
        [SESSION]: { messages: [], permission_mode: 'base', model_endpoint_id: 'm1', model_override: null },
        [OTHER]: { messages: [], permission_mode: 'base', model_endpoint_id: 'm1', model_override: null } };
      for (const id of Object.keys(liveRuns)) if (id === SESSION || id === OTHER) delete liveRuns[id];
      win.setContentSize(1440, 900); await delay(100);
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(LOOKS[look])}))`); await delay(300);
      await navigate('chat', { sessionId: SESSION });
      await waitFor(`document.getElementById('chat-messages')?.dataset.sessionId === '${SESSION}' && !!document.getElementById('chat-permission-pill')`);
      await waitFor("document.querySelector('#chat-permission-pill .chat-permission-pill-name')?.textContent === 'Supervised'");
      await capture(`${look}-text-controls-before`);

      // 1. Raising in words (H4): the line asks for the confirm button; nothing changes until it is pressed.
      let start = writes.length;
      await type('change chat permission to auto');
      await waitFor("!!document.querySelector('#chat-messages .msg-text-control .msg-text-control-confirm')");
      assert.equal(sent(start, 'change chat permission to auto').length, 1, `${look}: the typed words went to the server once`);
      assert.equal(await js("document.querySelector('#chat-permission-pill .chat-permission-pill-name').textContent"), 'Supervised', `${look}: words alone did not raise the permission`);
      assert.equal(await js("document.getElementById('chat-permission-mode').value"), 'base', `${look}: the header's saved mode is still Supervised`);
      assert.ok(!writes.slice(start).some(w => /\/permission-mode$/.test(w.path)), `${look}: nothing was raised before the confirm`);
      assert.equal(await js("document.getElementById('chat-input').value"), '', `${look}: the composer is cleared`);
      await capture(`${look}-text-controls-permission-confirm`);
      // The confirm goes through the header's own route, then the line offers Undo the same way.
      start = writes.length;
      await js("document.querySelector('#chat-messages .msg-text-control-confirm').click()");
      await waitFor("document.querySelector('#chat-permission-pill .chat-permission-pill-name')?.textContent === 'Full access'");
      assert.ok(writes.slice(start).some(w => /\/api\/sessions\/tc1\/permission-mode$/.test(w.path) && JSON.parse(w.body).mode === 'auto'), `${look}: the confirm raised it through the header route`);
      await waitFor("!!document.querySelector('#chat-messages .msg-text-control-undo')");
      assert.ok(await js("document.querySelector('#chat-messages .msg-text-control-text').textContent.startsWith('Permission set to Full access (Auto)')"), `${look}: the line says what changed`);
      await capture(`${look}-text-controls-permission`);
      start = writes.length;
      await js("document.querySelector('#chat-messages .msg-text-control-undo').click()");
      await waitFor("document.querySelector('#chat-permission-pill .chat-permission-pill-name')?.textContent === 'Supervised'");
      assert.ok(writes.slice(start).some(w => /\/api\/sessions\/tc1\/permission-mode$/.test(w.path) && JSON.parse(w.body).mode === 'base'), `${look}: Undo sets Supervised through the header route`);
      await waitFor("document.querySelector('#chat-messages .msg-text-control-undo')?.textContent === 'Undone'");
      assert.equal(await js("document.querySelector('#chat-messages .msg-text-control-undo').disabled"), true, `${look}: Undo is spent`);

      // 2. The model, in words: the model picker shows the new one.
      await type('use workspace fast');
      await waitFor("[...document.querySelectorAll('#chat-messages .msg-text-control-text')].some(n => n.textContent === 'Model changed to Workspace Fast on Codex.')");
      await waitFor("document.getElementById('model-picker-label')?.textContent.includes('Codex') && document.getElementById('model-picker-label').textContent.includes('Workspace Fast')");
      await capture(`${look}-text-controls-model`);

      // 3. An approval answered by typing "yes": the card is beside the chat, not over it, and names its chat.
      await type('List the folder');
      await waitFor(`!!${openCard}`);
      assert.ok(await js(`(() => { const d = ${openCard}; return d.classList.contains('is-modeless') && !d.matches(':modal'); })()`), `${look}: the chat's approval leaves the chat usable`);
      assert.ok(await js("(() => { const i = document.getElementById('chat-input'), r = i.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === i; })()"), `${look}: the composer is not covered by the approval`);
      assert.ok(await js(`${openCard}.querySelector('.permission-note')?.textContent.includes('type yes or no')`), `${look}: the approval says it can be answered in words`);
      assert.equal(await js(`${openCard}.querySelector('.permission-context')?.textContent`), 'Chat: Text controls', `${look}: the card names its chat (M3)`);
      // H3: the card did not take the keyboard; Enter in the composer presses nothing on the card.
      assert.equal(await js("document.activeElement?.id"), 'chat-input', `${look}: focus stayed in the composer`);
      assert.equal(await js(`${openCard}.contains(document.activeElement)`), false, `${look}: no card button has focus`);
      start = writes.length;
      await js("(() => { const i = document.getElementById('chat-input'); i.value = ''; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); })()");
      await delay(300);
      assert.ok(await js(`!!${openCard}`), `${look}: Enter in the composer left the card waiting`);
      assert.equal(answersWritten(start).length, 0, `${look}: and pressed none of its buttons`);
      assert.deepEqual(demoState.textControls.answers, [], `${look}: nothing was approved`);
      await capture(`${look}-text-controls-approval-waiting`);
      await delay(READ_MS);
      await type('maybe later');
      await waitFor("[...document.querySelectorAll('#toast-host .toast')].some(t => t.textContent.includes('nothing was run'))");
      assert.ok(await js(`!!${openCard}`), `${look}: an unclear reply answers nothing`);
      assert.equal(await js("document.getElementById('chat-input').value"), 'maybe later', `${look}: and stays in the composer`);
      assert.deepEqual(demoState.textControls.answers, [], `${look}: nothing was approved`);
      const shownId = await js(`${openCard}.dataset.requestId`);
      start = writes.length;
      await type('yes');
      await waitFor(`!${openCard}`);
      assert.deepEqual(demoState.textControls.answers, ['allow'], `${look}: "yes" approved it once`);
      assert.equal(sent(start, 'yes').length, 1, `${look}: one typed answer`);
      assert.equal(JSON.parse(sent(start, 'yes')[0].body).approval_id, shownId, `${look}: the answer named the card on screen (H2)`);
      assert.equal(answersWritten(start).length, 0, `${look}: the server answered it, not the card's buttons`);
      await waitFor("document.querySelector('#chat-messages .msg-text-control-note')?.textContent === 'Approved: Run ls -la'");
      await waitFor("[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].some(n => n.textContent.includes('Listed three files.'))");
      assert.equal(await js("document.querySelector('.chat-queue')?.hidden !== false"), true, `${look}: the answer was not queued as a message`);
      await capture(`${look}-text-controls-approved`);

      // 4. M3: the card belongs to its chat. Leaving hides it without refusing it; coming back shows it again.
      await type('List the folder');
      await waitFor(`!!${openCard}`);
      const waitingId = await js(`${openCard}.dataset.requestId`);
      start = writes.length;
      await navigate('chat', { sessionId: OTHER });
      await waitFor(`document.getElementById('chat-messages')?.dataset.sessionId === '${OTHER}'`);
      await delay(300);
      assert.equal(await js(`!!${openCard}`), false, `${look}: chat ${SESSION}'s card is not shown over chat ${OTHER}`);
      assert.equal(answersWritten(start).length, 0, `${look}: leaving the chat refused nothing`);
      await capture(`${look}-text-controls-other-chat`);
      await navigate('chat', { sessionId: SESSION });
      await waitFor(`${openCard}?.dataset.requestId === '${waitingId}'`);
      assert.equal(answersWritten(start).length, 0, `${look}: the card came back unanswered`);
      await delay(READ_MS);
      await type('no');
      await waitFor(`!${openCard}`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny'], `${look}: "no" refused the card on screen`);
      await waitFor("[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].some(n => n.textContent.includes('I did not run it.'))");

      // 4b. Re-review R-H1: a typed answer goes to the card that showed when its draft began, never the card
      // showing at Enter. Each of the three scenarios approves a card on d59b90c8.
      const heldInBox = async (words, why) => {
        await waitFor(toasted(HOLD_LINE));
        assert.equal(await js("document.getElementById('chat-input').value"), words, `${look}: ${why}: the words stay in the box`);
        assert.equal(await js("document.querySelector('.chat-queue')?.hidden !== false"), true, `${look}: ${why}: and are not queued`);
      };
      // Scenario 1: a follow-up begun before the card appeared ("go ahead", meant for the model, not the card).
      await type('list the folder slowly');
      await draft('go ahead');
      assert.equal(await js(`!!${openCard}`), false, `${look}: the draft began before any card`);
      await waitFor(`!!${openCard}`);
      await delay(READ_MS);
      await clearToasts(); start = writes.length;
      await enter();
      await heldInBox('go ahead', 'a draft begun before the card');
      assert.equal(sent(start, 'go ahead').length, 0, `${look}: the draft begun before the card was not sent, as an answer or a message`);
      assert.ok(await js(`!!${openCard}`), `${look}: the card still waits`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny'], `${look}: nothing was approved`);
      await capture(`${look}-text-controls-held`);
      const slowCard = await js(`${openCard}.dataset.requestId`);
      // The person reads the card, selects all of the held words and types the answer over them (R2-L2): a fresh
      // draft, so the hold line's "type your answer again" works without emptying the box first.
      await overwrite('yes'); await enter();
      await waitFor(`!${openCard}`);
      assert.equal(JSON.parse(sent(start, 'yes')[0].body).approval_id, slowCard, `${look}: typed over, the answer names the card (R2-L2)`);
      await waitFor(idle);
      // Scenario 2: "yes" written for card A; another window answers A and card B opens in its place before Enter.
      await type('List the folder');
      await waitFor(`!!${openCard}`);
      await delay(READ_MS);
      await draft('yes');
      const cardB = hooks.nextCard(SESSION);
      await waitFor(`${openCard}?.dataset.requestId === '${cardB}'`);
      await delay(READ_MS);
      await clearToasts(); start = writes.length;
      await enter();
      await heldInBox('yes', 'a yes written for card A');
      assert.equal(sent(start, 'yes').length, 0, `${look}: the yes for card A was not sent to card B`);
      assert.equal(await js(`${openCard}?.dataset.requestId`), cardB, `${look}: card B still waits`);
      await retype('no');    // read B, then answer it
      await waitFor(`!${openCard}`);
      assert.equal(JSON.parse(sent(start, 'no')[0].body).approval_id, cardB, `${look}: the new answer names card B`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny', 'allow', 'deny'], `${look}: B was refused, as typed for it`);
      await waitFor(idle);
      // Scenario 3: the "yes" for card A fails on the network; then card B opens. Enter again must not approve B.
      await type('List the folder');
      await waitFor(`!!${openCard}`);
      await delay(READ_MS);
      await draft('yes');
      await js(`(() => { const real = window.fetch; window.fetch = (url, options) => {
        if (String(url) === '/api/chat/live' && JSON.parse(options?.body || '{}').message === 'yes') { window.fetch = real; return Promise.reject(new TypeError('Failed to fetch')); }
        return real(url, options); }; return true; })()`);
      await clearToasts(); start = writes.length;
      await enter();
      await waitFor(toasted('Failed to fetch'));
      assert.equal(await js("document.getElementById('chat-input').value"), 'yes', `${look}: a failed send keeps the words`);
      const cardB3 = hooks.nextCard(SESSION);
      await waitFor(`${openCard}?.dataset.requestId === '${cardB3}'`);
      await delay(READ_MS);
      await clearToasts();
      await enter();
      await heldInBox('yes', 'the kept yes for card A');
      assert.equal(sent(start, 'yes').length, 0, `${look}: the kept yes never reached card B`);
      assert.equal(await js(`${openCard}?.dataset.requestId`), cardB3, `${look}: card B still waits`);
      start = writes.length;
      await js(`${openCard}.querySelector('[data-choice="reject"]').click()`);  // the buttons still answer it
      await waitFor(`!${openCard}`);
      assert.equal(answersWritten(start).length, 1, `${look}: card B was answered by its own button`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny', 'allow', 'deny'], `${look}: no typed answer approved anything`);
      hooks.finish(SESSION);
      await waitFor(idle);
      await draft('');

      // 4c. Re-review 2. R2-M1: a "continue" queued for after the reply, brought back with Edit while a card shows,
      // is held: text put in the box by code never answers a card. On 3b959bf4 Enter approved the card with it.
      await type('list the folder slowly');
      await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'");
      await type('continue');   // no card yet: it queues, meaning "carry on after this reply"
      await waitFor("document.querySelector('.chat-queue')?.hidden === false");
      assert.equal(await js(`!!${openCard}`), false, `${look}: "continue" was queued before any card`);
      await waitFor(`!!${openCard}`);
      await delay(READ_MS);
      await js("document.querySelector('.chat-queue .chat-queue-edit').click()");
      assert.equal(await js("document.getElementById('chat-input').value"), 'continue', `${look}: Edit put the queued words back in the box`);
      await clearToasts(); start = writes.length;
      await enter();
      await heldInBox('continue', 'a queued "continue" brought back with Edit');
      assert.equal(sent(start, 'continue').length, 0, `${look}: the edited "continue" was not sent as the card's answer (R2-M1)`);
      assert.ok(await js(`!!${openCard}`), `${look}: the card still waits`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny', 'allow', 'deny'], `${look}: nothing was approved by the edited words`);
      const editCard = await js(`${openCard}.dataset.requestId`);
      await overwrite('no'); await enter();   // typed over, under the card: a real answer (R2-L2)
      await waitFor(`!${openCard}`);
      assert.equal(JSON.parse(sent(start, 'no')[0].body).approval_id, editCard, `${look}: the typed answer named the card`);
      await waitFor(idle);
      // R2-L1: a card that waited while the window was behind another app is seen only when the window comes back,
      // so a key pressed at once is not its answer. On 3b959bf4 the card had "shown" all along and "ok" approved it.
      await type('List the folder');
      await waitFor(`!!${openCard}`);
      await delay(READ_MS);
      await js("window.dispatchEvent(new Event('focus'))");   // the window comes back to the front
      await clearToasts(); start = writes.length;
      await draft('ok'); await enter();
      await heldInBox('ok', 'a key pressed as the window came back');
      assert.equal(sent(start, 'ok').length, 0, `${look}: "ok" typed on coming back answered nothing (R2-L1)`);
      assert.ok(await js(`!!${openCard}`), `${look}: the card still waits`);
      await delay(READ_MS);
      const focusCard = await js(`${openCard}.dataset.requestId`);
      await overwrite('no'); await enter();
      await waitFor(`!${openCard}`);
      assert.equal(JSON.parse(sent(start, 'no')[0].body).approval_id, focusCard, `${look}: a second later, the typed answer named the card`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny', 'allow', 'deny', 'deny', 'deny'], `${look}: only the typed answers answered`);
      await waitFor(idle);
      await draft('');

      // 5. A reopened chat shows the lines from its history; only the newest can still act.
      await navigate('home'); await navigate('chat', { sessionId: SESSION });
      await waitFor(`document.querySelectorAll('#chat-messages .msg-text-control').length === 2`);
      assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .msg-text-control-text')].map(n => n.textContent.split('.')[0])"),
        ['Full access lets tools in this chat run without asking', 'Model changed to Workspace Fast on Codex'], `${look}: history keeps each line`);
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg-text-control-undo, #chat-messages .msg-text-control-confirm').length"), 0,
        `${look}: only the newest line could act, and it is a model change`);
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg-text-control-ended').length"), 1,
        `${look}: the old Full access line says its offer has ended (R-L1)`);
      await capture(`${look}-text-controls-history`);

      // 5b. Re-review R-L1: a Full access offer ends after its window, and a reopened chat never offers it again.
      start = writes.length;
      await type('set permission mode to auto');   // the stand-in gives this phrasing a one-second window
      await waitFor("!!document.querySelector('#chat-messages .msg-text-control-confirm')");
      await waitFor("!document.querySelector('#chat-messages .msg-text-control-confirm') && document.querySelectorAll('#chat-messages .msg-text-control-ended').length === 2");
      assert.ok(!writes.slice(start).some(w => /\/permission-mode$/.test(w.path)), `${look}: an ended offer raised nothing`);
      assert.equal(await js("document.querySelector('#chat-permission-pill .chat-permission-pill-name').textContent"), 'Supervised', `${look}: and the mode stayed`);
      await capture(`${look}-text-controls-offer-ended`);
      // Chats spec 2026-12-16: the question card on a wide window, docked over the composer as drawn: a mark and the
      // question as its title, the answers as chips, then "Waiting for your response", Skip and Submit in gold.
      await js(`import('/static/js/permissionPrompt.js').then(m => { m.showPermissionPrompt({ kind: 'question', id: 'tc-question', tool: 'AskUserQuestion', title: 'Waiting for your response', choices: [], arguments: {},
        questions: [{ question: 'Which pages should the launch site have?', header: 'Pages', multiSelect: true, options: [{ label: 'Home', description: 'The front page' }, { label: 'Pricing', description: '' }, { label: 'Changelog', description: '' }, { label: 'Press kit', description: '' }] }] },
        () => {}, { dock: document.querySelector('.chat-question-host') }); return true; })`);
      await waitFor("!!document.querySelector('.chat-question-host .question-card-look')");
      await js("[...document.querySelectorAll('.question-card-look .question-option')].slice(0, 2).forEach(o => o.querySelector('input').click())");
      const question = await js(`(() => { const c = document.querySelector('.question-card-look'), b = c.getBoundingClientRect();
        return { title: c.querySelector('h2').textContent, chips: [...c.querySelectorAll('.question-option')].map(o => [o.textContent.replace('The front page', '').trim(), Math.round(o.getBoundingClientRect().height)]),
          tip: c.querySelector('.question-option').title, waiting: c.querySelector('.question-waiting')?.textContent.startsWith('Waiting for your response'),
          buttons: [...c.querySelectorAll('.question-actions .btn')].map(x => x.textContent), submit: !c.querySelector('.btn.primary').disabled,
          border: getComputedStyle(c).borderTopColor === getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || getComputedStyle(c).borderTopColor, fits: b.left >= 0 && b.right <= innerWidth }; })()`);
      assert.equal(question.title, 'Which pages should the launch site have?', `${look}: one question is the card's title`);
      assert.deepEqual(question.chips.map(c => c[0]), ['Home', 'Pricing', 'Changelog', 'Press kit', 'Other'], `${look}: the answers are chips`);
      assert.ok(question.chips.every(c => c[1] === 28), `${look}: 28 px chips`);
      assert.equal(question.tip, 'The front page', `${look}: a description is the chip's tooltip`);
      assert.ok(question.waiting && question.submit && question.fits, `${look}: Waiting for your response, Submit ready once picked, and the card fits`);
      assert.deepEqual(question.buttons, ['Skip', 'Submit'], `${look}: Skip, then Submit`);
      await capture(`${look}-text-controls-question`);
      await js("import('/static/js/questionPrompt.js').then(m => m.dismissQuestionPrompt('tc-question'))");
      await waitFor("!document.querySelector('.question-card-look')");
      await navigate('home'); await navigate('chat', { sessionId: SESSION });
      await waitFor(`document.querySelectorAll('#chat-messages .msg-text-control').length === 3`);
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg-text-control-confirm').length"), 0, `${look}: a reopened chat offers no Full access button`);
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg-text-control-ended').length"), 2, `${look}: both offers read as ended`);

      // 5c. Re-review 2 R2-L3: a header command typed under a card, which reaches the server after the turn ended there,
      // is applied as an ordinary command. The page shows it as applied (its own line), not as an error.
      await type('List the folder');
      await waitFor(`!!${openCard}`);
      await delay(READ_MS);
      const modelLines = "[...document.querySelectorAll('#chat-messages .msg-text-control-text')].filter(n => n.textContent === 'Model changed to Workspace Fast on Codex.').length";
      const linesBefore = await js(modelLines);
      hooks.endTurnFirst();
      await clearToasts(); start = writes.length;
      await draft('use workspace fast'); await enter();
      await waitFor(`${modelLines} === ${linesBefore + 1}`);
      assert.ok(JSON.parse(sent(start, 'use workspace fast')[0].body).approval_id, `${look}: the command went with the card's id`);
      await waitFor("document.getElementById('chat-input').value === ''");
      await delay(300);
      assert.equal(await js("document.querySelectorAll('#toast-host .toast.error').length"), 0, `${look}: the applied command shows no error (R2-L3)`);
      await waitFor(idle);

      // 6. The phone layout: the same words set the same control, and the sheet takes a typed "yes", naming its card.
      win.setContentSize(390, 844); await delay(300);
      await navigate('chat', { sessionId: SESSION });
      await waitFor("!!document.querySelector('.ms-conversation #chat-input') || !!document.getElementById('chat-input')");
      await type('switch to supervised');
      await waitFor("[...document.querySelectorAll('#chat-messages .msg-text-control-text')].some(n => n.textContent === 'Permission is already Supervised.')");
      assert.equal(await js("document.getElementById('chat-permission-mode').value"), 'base', `${look} phone: the saved mode follows`);
      await capture(`${look}-text-controls-phone`);
      await type('List the folder');
      await waitFor(`!!${openCard}?.querySelector('.permission-typed-input')`);
      const phoneCard = await js(`${openCard}.dataset.requestId`);
      assert.equal(await js(`${openCard}.querySelector('.permission-choices').contains(document.activeElement)`), false, `${look} phone: Allow does not hold the keyboard`);
      await capture(`${look}-text-controls-phone-approval`);
      start = writes.length;
      await js(`(() => { const d = ${openCard}; const f = d.querySelector('.permission-typed-input'); f.value = 'yes'; d.querySelector('.permission-typed').requestSubmit(); })()`);
      await waitFor(`!${openCard}`);
      assert.equal(JSON.parse(sent(start, 'yes')[0].body).approval_id, phoneCard, `${look} phone: the sheet's answer named its card`);
      assert.deepEqual(demoState.textControls.answers, ['allow', 'deny', 'allow', 'deny', 'deny', 'deny', 'allow'], `${look} phone: "yes" in the sheet approved it`);
      assert.equal(answersWritten(start).length, 0, `${look} phone: no card button was pressed`);
      await waitFor("[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].some(n => n.textContent.includes('Listed three files.'))");
      win.setContentSize(1440, 900); await delay(200);
    }
  } finally {
    delete demoState.textControls;
    if (demoState.sessionFields) { delete demoState.sessionFields[SESSION]; delete demoState.sessionFields[OTHER]; }
    for (const id of Object.keys(liveRuns)) if (id === SESSION || id === OTHER) delete liveRuns[id];
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${lookBefore}))`);
  }
}

module.exports = { backend, run };
