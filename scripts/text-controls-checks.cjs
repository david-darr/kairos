// The header's controls in plain words (David's ask 2026-11-30; services/chat_text_controls.py): typing
// "change chat permission to auto" sets the permission pill, "use workspace fast" the model picker, and "yes"
// answers a waiting approval, in Night and Parchment. Runs behind --text-controls-only.
//
// backend() is this check's stand-in for the server's side, answering only while demoState.textControls is set:
// the same packets services/chat_live.text_control_turn sends (started, the line as a chunk, an update with the
// change, then done), and an approval answered in words (permission cleared, the line as textControlNote).
const assert = require('node:assert/strict');

const SESSION = 'tc1';
const LOOKS = { night: { mode: 'night' }, parchment: { mode: 'default' } };

function backend({ state, liveRuns, liveBroadcast, liveChange, liveChunk, liveFinish }) {
  let counter = 0;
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
      if (path !== '/api/chat/live') return undefined;
      const words = String(body.message || '').trim().toLowerCase().replace(/[.!]+$/, '');
      const run = liveRuns[id];
      if (run?.status === 'processing') {
        if (!run.permission) return undefined;
        const answer = ['yes', 'approve', 'go ahead'].includes(words) ? 'allow' : ['no', 'deny', 'stop'].includes(words) ? 'deny' : null;
        if (!answer) return { text_control: { kind: 'approval', outcome: 'ambiguous', line: 'An approval is waiting, so nothing was run. Say yes or no, or use the buttons.' } };
        const line = `${answer === 'allow' ? 'Approved' : 'Denied'}: ${run.permission.title}`;
        state.textControls.answers.push(answer);
        liveChange(id, { permission: null, textControlNote: line });
        setTimeout(() => { liveChunk(id, answer === 'allow' ? 'Listed three files.' : 'I did not run it.'); liveFinish(id); }, 150);
        return { text_control: { kind: 'approval', outcome: answer, line } };
      }
      const previous = fields(id).permission_mode || 'base';
      if (words === 'change chat permission to auto') {
        fields(id).permission_mode = 'auto';
        return controlTurn(id, body.message, { kind: 'permission', changed: true, raised: true, mode: 'auto', previous,
          line: 'Permission set to Full access (Auto): tools in this chat now run without asking. To undo it, say switch to supervised or use the permission control.' });
      }
      if (words === 'switch to supervised') {
        fields(id).permission_mode = 'base';
        return controlTurn(id, body.message, { kind: 'permission', changed: previous !== 'base', raised: false, mode: 'base', previous, line: 'Permission set to Supervised.' });
      }
      if (words === 'use workspace fast') {
        Object.assign(fields(id), { model_endpoint_id: 'm2', model_override: 'workspace-fast', model_effort: null });
        return controlTurn(id, body.message, { kind: 'model', changed: true, status: 'changed', model_endpoint_id: 'm2', model_override: 'workspace-fast',
          effort: null, label: 'Workspace Fast on Codex', line: 'Model changed to Workspace Fast on Codex.' });
      }
      if (words === 'list the folder') {
        const turn = liveRuns[id] = { turnId: `tc-${++counter}`, sessionTitle: 'Text controls', prompt: body.message, text: '', startedAt: Date.now() / 1000,
          status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
        liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(turn) });
        setTimeout(() => {
          liveChunk(id, 'Running ls. ');
          liveChange(id, { permission: { kind: 'permission', id: 'tc-req-' + counter, tool: 'Bash', target: 'ls -la', title: 'Run ls -la', description: '',
            arguments: { command: 'ls -la' }, expires_at: Date.now() / 1000 + 120,
            choices: [{ id: 'once', label: 'Allow once', behavior: 'allow', scope: 'once' }, { id: 'reject', label: 'Reject', behavior: 'deny', scope: 'once' }] } });
        }, 50);
        return { turn_id: turn.turnId };
      }
      return undefined;
    },
  };
}

async function run({ js, win, waitFor, delay, navigate, capture, demoState, writes, liveRuns }) {
  const lookBefore = await js("import('/static/js/appearance.js').then(m => JSON.stringify(m.getAppearance()))");
  // Enter sends on a wide window; a phone's Return is a new line, so there the Send button sends, as a person does.
  const type = async (text) => js(`(() => { const i = document.getElementById('chat-input'); i.focus(); i.value = ${JSON.stringify(text)};
    i.dispatchEvent(new Event('input', { bubbles: true }));
    if (innerWidth <= 768) document.getElementById('chat-send').click();
    else i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
  const sent = (start, words) => writes.slice(start).filter(w => w.path === '/api/chat/live' && JSON.parse(w.body).message === words);
  try {
    for (const look of ['night', 'parchment']) {
      demoState.textControls = { answers: [], headerModes: [] };
      demoState.sessionFields = { ...(demoState.sessionFields || {}), [SESSION]: { messages: [], permission_mode: 'base', model_endpoint_id: 'm1', model_override: null } };
      for (const id of Object.keys(liveRuns)) if (id === SESSION) delete liveRuns[id];
      win.setContentSize(1440, 900); await delay(100);
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(LOOKS[look])}))`); await delay(300);
      await navigate('chat', { sessionId: SESSION });
      await waitFor(`document.getElementById('chat-messages')?.dataset.sessionId === '${SESSION}' && !!document.getElementById('chat-permission-pill')`);
      await waitFor("document.querySelector('#chat-permission-pill .chat-permission-pill-name')?.textContent === 'Supervised'");
      await capture(`${look}-text-controls-before`);

      // 1. The permission, in words: the pill follows, and the line says what changed, with Undo.
      let start = writes.length;
      await type('change chat permission to auto');
      await waitFor("!!document.querySelector('#chat-messages .msg-text-control .msg-text-control-line')");
      assert.equal(sent(start, 'change chat permission to auto').length, 1, `${look}: the typed words went to the server once`);
      await waitFor("document.querySelector('#chat-permission-pill .chat-permission-pill-name')?.textContent === 'Full access'");
      assert.equal(await js("document.getElementById('chat-permission-mode').value"), 'auto', `${look}: the header's saved mode is Auto`);
      assert.ok(await js("document.querySelector('#chat-messages .msg-text-control-text').textContent.startsWith('Permission set to Full access (Auto)')"), `${look}: the line says what changed`);
      assert.ok(await js("!!document.querySelector('#chat-messages .msg-text-control-undo')"), `${look}: a raised permission offers Undo`);
      assert.ok(!writes.slice(start).some(w => /\/permission-mode$/.test(w.path)), `${look}: the server made the change (the page sent no header write)`);
      assert.equal(await js("document.getElementById('chat-input').value"), '', `${look}: the composer is cleared`);
      await capture(`${look}-text-controls-permission`);
      // Undo goes through the header's own control.
      start = writes.length;
      await js("document.querySelector('#chat-messages .msg-text-control-undo').click()");
      await waitFor("document.querySelector('#chat-permission-pill .chat-permission-pill-name')?.textContent === 'Supervised'");
      assert.ok(writes.slice(start).some(w => /\/api\/sessions\/tc1\/permission-mode$/.test(w.path) && JSON.parse(w.body).mode === 'base'), `${look}: Undo sets Supervised through the header route`);
      assert.equal(await js("document.querySelector('#chat-messages .msg-text-control-undo').disabled"), true, `${look}: Undo is spent`);

      // 2. The model, in words: the model picker shows the new one.
      await type('use workspace fast');
      await waitFor("[...document.querySelectorAll('#chat-messages .msg-text-control-text')].some(n => n.textContent === 'Model changed to Workspace Fast on Codex.')");
      await waitFor("document.getElementById('model-picker-label')?.textContent.includes('Codex') && document.getElementById('model-picker-label').textContent.includes('Workspace Fast')");
      await capture(`${look}-text-controls-model`);

      // 3. An approval answered by typing "yes": the card is beside the chat, not over it, so the composer takes the words.
      await type('List the folder');
      await waitFor("!!document.querySelector('.permission-dialog[open]')");
      assert.ok(await js("(() => { const d = document.querySelector('.permission-dialog[open]'); return d.classList.contains('is-modeless') && !d.matches(':modal'); })()"), `${look}: the chat's approval leaves the chat usable`);
      assert.ok(await js("(() => { const i = document.getElementById('chat-input'), r = i.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === i; })()"), `${look}: the composer is not covered by the approval`);
      assert.ok(await js("document.querySelector('.permission-dialog[open] .permission-note')?.textContent.includes('type yes or no')"), `${look}: the approval says it can be answered in words`);
      await capture(`${look}-text-controls-approval-waiting`);
      start = writes.length;
      await type('maybe later');
      await waitFor("[...document.querySelectorAll('#toast-host .toast')].some(t => t.textContent.includes('nothing was run'))");
      assert.ok(await js("!!document.querySelector('.permission-dialog[open]')"), `${look}: an unclear reply answers nothing`);
      assert.equal(await js("document.getElementById('chat-input').value"), 'maybe later', `${look}: and stays in the composer`);
      assert.deepEqual(demoState.textControls.answers, [], `${look}: nothing was approved`);
      await type('yes');
      await waitFor("!document.querySelector('.permission-dialog[open]')");
      assert.deepEqual(demoState.textControls.answers, ['allow'], `${look}: "yes" approved it once`);
      assert.equal(writes.slice(start).filter(w => /^\/api\/permissions\/[^/]+\/answer$/.test(w.path)).length, 0, `${look}: the server answered it, not the card's buttons`);
      await waitFor("document.querySelector('#chat-messages .msg-text-control-note')?.textContent === 'Approved: Run ls -la'");
      await waitFor("[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].some(n => n.textContent.includes('Listed three files.'))");
      assert.equal(await js("document.querySelector('.chat-queue')?.hidden !== false"), true, `${look}: the answer was not queued as a message`);
      await capture(`${look}-text-controls-approved`);

      // 4. A reopened chat shows the lines from its history; only the newest can still undo.
      await navigate('home'); await navigate('chat', { sessionId: SESSION });
      await waitFor(`document.querySelectorAll('#chat-messages .msg-text-control').length === 2`);
      assert.deepEqual(await js("[...document.querySelectorAll('#chat-messages .msg-text-control-text')].map(n => n.textContent.split(':')[0].split('.')[0])"),
        ['Permission set to Full access (Auto)', 'Model changed to Workspace Fast on Codex'], `${look}: history keeps each line`);
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg-text-control-undo').length"), 0, `${look}: only the newest line could undo, and it is a model change`);
      await capture(`${look}-text-controls-history`);

      // 5. The phone layout: the same words set the same control.
      win.setContentSize(390, 844); await delay(300);
      await navigate('chat', { sessionId: SESSION });
      await waitFor("!!document.querySelector('.ms-conversation #chat-input') || !!document.getElementById('chat-input')");
      await type('switch to supervised');
      await waitFor("[...document.querySelectorAll('#chat-messages .msg-text-control-text')].some(n => n.textContent === 'Permission set to Supervised.')");
      assert.equal(await js("document.getElementById('chat-permission-mode').value"), 'base', `${look} phone: the saved mode follows`);
      await capture(`${look}-text-controls-phone`);
      win.setContentSize(1440, 900); await delay(200);
    }
  } finally {
    delete demoState.textControls;
    if (demoState.sessionFields) delete demoState.sessionFields[SESSION];
    for (const id of Object.keys(liveRuns)) if (id === SESSION) delete liveRuns[id];
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${lookBefore}))`);
  }
}

module.exports = { backend, run };
