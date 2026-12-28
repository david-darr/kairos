// Combined check 05 in the window: scrolled up in a chat while 284 files change in six areas; a diff opened, the Workspace
// filling the window, the Session view (Context), and back during a minimized call. Run with `ui-smoke.cjs --gate-05-only`;
// what the server and the modules do is scripts/test_gate_05_files.py and scripts/test_gate_05_page.cjs.
//   flood      568 steps and 284 files: the list stays short, one turn card, one jump control, the reader is not moved
//   diff       six areas; one file opens with its diff and is typed in; in another, lines are selected and a note is begun
//   writes     every other file is written again: selection, unsaved text, note, tabs and place are as they were
//   fill       the Workspace fills the window (1440 and 1000 px: whole, clear of the sidebar, nothing cut) and comes back with Escape
//   context    the Session view and back: the view (a document in Preview), tabs, text, note; the prompt's draft
//   call       a call runs, Home shows it small, the turn ends meanwhile, its light leads back: place, draft, call, tabs
//   jump       one control: moves normally; with reduced motion nothing moves and it lands at once; by keyboard
//   moved      the chat gets another folder while the card shows the first: every step, a new terminal too, is refused once and says so; unsaved text, a note and a commit message stay
//   narrow     390 px, and the page at 150 %: nothing wider than the window, one jump control, the words under a reply on one line
// Pictures to GATE_05_SHOTS (default data/ui-review/gate-05). No microphone, no voice, no model: the call's parts are stand-ins.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SID = 'g05', T = 1_790_000_000;
const SIZES = { src: 120, styles: 60, tests: 44, docs: 30, assets: 20, tools: 10 };
const FILES = Object.entries(SIZES).flatMap(([area, n]) => Array.from({ length: n }, (_, i) => `${area}/part-${String(i + 1).padStart(3, '0')}.${area === 'docs' ? 'md' : 'js'}`));
const [ONE, TWO] = FILES, DOC = 'docs/part-001.md';
const body = (state, p) => {
  const written = state.g05Written?.has(p) ? 'kairos one\nkairos two\n' : '';
  return p.endsWith('.md') ? `# Guide ${p.slice(-6, -3)}\n\n${'A paragraph to read in Preview.\n\n'.repeat(30)}` : written + Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
};
const base = (state, p) => (state.g05Written?.has(p) ? 'b2b2b2b2b2' : 'a1a1a1a1a1');

let api = null;
function backend({ state, liveRuns, liveBroadcast }) {
  api = { liveRuns, liveBroadcast };
  const rows = () => FILES.map(p => ({ path: p, status: 'modified', added: 2, removed: 1, area: p.split('/')[0], binary: false, too_large: false }));
  const totals = { files: 284, added: 568, removed: 284 };
  const turn = running => ({ found: true, turn: { id: 'g05cp', running, files: rows() }, areas: Object.entries(SIZES).map(([area, files]) => ({ area, files })), totals });
  const chat = () => ({ id: SID, title: 'Rename the parts', model_endpoint_id: 'm1', created_at: T, updated_at: T + 60, permission_mode: 'base', messages: [
    ...Array.from({ length: 12 }, (_, i) => [{ role: 'user', content: `Earlier ask ${i + 1}`, ts: T - 4000 + i * 100 },
      { role: 'assistant', content: `Answer ${i + 1}.\n\n${'The spacing follows the grid and the type scale stays as it was. '.repeat(8)}`, ts: T - 3950 + i * 100 }]).flat(),
    ...(state.g05Done ? [{ role: 'user', content: 'Rename every part.', ts: T }, { role: 'assistant', content: 'Every part is renamed.', ts: T + 300, work: { seconds: 200, answer_from: 0, more: 0,
      steps: FILES.map((target, i) => ({ name: 'Edit', kind: 'edit', target, ok: true, seconds: 0.1, at: T + i })) } }] : [])] });
  const tree = folder => {
    const prefix = folder ? folder + '/' : '', seen = new Map();
    for (const name of FILES) if (name.startsWith(prefix)) { const rest = name.slice(prefix.length), head = rest.split('/')[0], dir = rest.includes('/');
      seen.set(head, { name: head, path: prefix + head, directory: dir, size: dir ? null : 40, changed: 'modified' }); }
    return { root: 'parts', path: folder, entries: [...seen.values()], truncated: false };
  };
  const read = async req => { let text = ''; for await (const chunk of req) text += chunk; try { return JSON.parse(text || '{}'); } catch { return {}; } };
  return {
    serve(url, req, res) {
      if (!state.gate05) return false;
      const json = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
      if (url.pathname === `/api/sessions/${SID}` && req.method === 'GET') return json(chat());
      if (url.pathname === `/api/sessions/${SID}/family`) return json({ parent: null, self: null, workspace: { show: true, why: ['folder', 'files'], made: 0 } });
      const what = url.pathname.match(new RegExp(`^/api/sessions/${SID}/workspace/(.+)$`))?.[1], p = url.searchParams.get('path') || '';
      if (!what) return false;
      if (what === 'working-files') return json({ turn_card: true, following: false, file_marks: true, line_notes: true });
      if (what === 'desktop-states') return json({ peek: true, fill_window: true, large_repos: true });
      // The chat's folder: the same root id, another real path once `g05Moved`. A step asked for in the folder before is refused, as services/chat_workspace.py same_folder does.
      const here = state.g05Moved ? 'C:/Users/you/parts-two' : 'C:/Users/you/parts', label = here.split('/').pop();
      if (state.g05Refuse && req.method !== 'GET' && ['file', 'repo/commit', 'repo/discard', 'repo/discard-all', 'terminals', 'comments/anchor', 'comments/check'].includes(what)) {
        read(req).then(sent => { state.g05Refuse.push([`${req.method} ${what}`, sent.folder]); json(sent.folder === here ? { detail: 'The stand-in does nothing.' } : { detail: 'This chat shows another folder now. Nothing was done.' }, sent.folder === here ? 400 : 409); }); return true; }
      if (what === 'terminals' && req.method === 'GET') return json({ terminals: [], shell: 'PowerShell' });
      if (what === 'roots') return json({ roots: [{ id: 'parts', kind: 'folder', label, path: here, start: '', branch: 'main', changed: 284 }], changed: 284, can_pin: false });
      if (what === 'tree') return json(tree(p));
      if (what === 'locate') return json({ root: 'parts', path: p });
      if (what === 'file' && req.method === 'PUT') { read(req).then(sent => { (state.g05Saves ||= []).push(sent); json({ detail: 'The file changed since it was read.' }, 409); }); return true; }
      if (what === 'file') { const text = body(state, p); return json({ root: 'parts', path: p, name: p.split('/').pop(), size: text.length, mtime: '1', language: p.endsWith('.md') ? 'markdown' : 'javascript', content: text, binary: false, too_large: false,
        base: base(state, p), lines: text.split('\n').length - 1, changed: 'modified', added_lines: [1, 2], removed_lines: [] }); }
      if (what === 'changes' && url.searchParams.get('turn')) return json(url.searchParams.get('turn') === 'running' && !state.g05Running ? { found: false } : turn(!!state.g05Running));
      if (what === 'changes') return json({ root: { id: 'parts', kind: 'folder', label: 'parts', path: 'C:/Users/you/parts' }, outside: [], running: !!state.g05Running, truncated: false, turns: [],
        index: [{ id: 'g05cp', created: T, finished: state.g05Running ? null : T + 300, running: !!state.g05Running }], files: rows().map(f => ({ ...f, turns: 1, last_changed: T, live: false })), totals });
      if (what === 'file-status') return json({ turnId: state.g05Running ? 'g05t' : null, running: !!state.g05Running, seq: 0, files: [] });
      if (what === 'repo') return json({ repo: { name: label, branch: 'main' }, files: FILES.map(p => ({ path: p, status: 'M', added: 2, removed: 1 })), totals, truncated: false });
      if (what === 'repo/diff') return json({ path: p, status: 'M', truncated: false, binary: false, lines: [{ kind: '-', old: 1, new: null, text: 'the old first line' }, { kind: '+', old: null, new: 1, text: 'line 1' }, { kind: '+', old: null, new: 2, text: 'line 2' }, { kind: ' ', old: 2, new: 3, text: 'line 3' }] });
      if (what === 'comments/anchor' && req.method === 'POST') { read(req).then(sent => json({ ...sent, base: base(state, sent.path), selected: body(state, sent.path).split('\n').slice(sent.start - 1, sent.end), before: [], after: [], digest: 'x' })); return true; }
      if (what === 'comments/check' && req.method === 'POST') { read(req).then(sent => json({ results: (sent.anchors || []).map(() => ({ status: 'same' })) })); return true; }
      return false;
    },
  };
}

// A call without a microphone, a voice or a model (as chat-call-checks.cjs does it): put on the page, and taken off again.
const CALL_ON = String.raw`(async () => {
  const t = window.__gate05Call = { ends: 0, starts: 0, calls: {}, fetch: window.fetch, utterance: window.SpeechSynthesisUtterance, synthesis: Object.getOwnPropertyDescriptor(window, 'speechSynthesis'), getUserMedia: navigator.mediaDevices.getUserMedia };
  const ctx = t.ctx = new AudioContext({ sampleRate: 16000 }), source = ctx.createOscillator(), gain = ctx.createGain(); gain.gain.value = 0;
  const destination = t.destination = ctx.createMediaStreamDestination(); source.connect(gain); gain.connect(destination); source.start(); await ctx.resume();
  navigator.mediaDevices.getUserMedia = async () => destination.stream.clone();
  window.SpeechSynthesisUtterance = class extends EventTarget { constructor(text) { super(); this.text = text; } };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { pending: false, speaking: false, getVoices: () => [{ name: 'Kairos Device Voice', lang: 'en-GB', localService: true }], addEventListener() {}, 
    speak(utterance) { this.pending = this.speaking = true; t.current = utterance; queueMicrotask(() => utterance.dispatchEvent(new Event('start'))); },
    cancel() { this.pending = this.speaking = false; t.current?.dispatchEvent(new Event('error')); } } });
  const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, options) => {
    const path = String(url);
    if (path === '/api/agent-calls/choices') return json([{ id: 'fast', name: 'Fast conversation', kind: 'local', model: 'llama3.2' }]);
    if (path === '/api/speech/status') return json({ engine_available: true, active_model: 'base.en', call_model: 'small.en', acceleration: { supported: true, configured: false },
      models: [{ name: 'base.en', label: 'Base', size_mb: 142, downloaded: true }, { name: 'small.en', label: 'Small', size_mb: 466, downloaded: true }] });
    if (path === '/api/speech/prepare') return json({ model: JSON.parse(options.body).model, engine: 'cpu', prepare_ms: 12 });
    if (path === '/api/speech/partial') return json({ busy: true, text: '' });
    if (path === '/api/agent-calls') { t.starts++; const id = String(t.starts).padStart(32, '0'); return json(t.calls[id] = { id, parent_id: JSON.parse(options.body).parent_id, chat_call: true, ended: false, summary_state: 'open', jobs: [] }); }
    const match = path.match(/^\/api\/agent-calls\/([0-9]{32})(?:\/(.*))?$/);
    if (match) {
      if (!match[2]) return json(t.calls[match[1]]);
      if (match[2] === 'end') { t.ends++; return json(Object.assign(t.calls[match[1]], { ended: true, summary_state: 'saved', summary: '**Call summary.** Done.' })); }
      if (match[2] === 'watch') return new Response(new ReadableStream({ start(c) { options.signal?.addEventListener('abort', () => { try { c.close(); } catch {} }); } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
      return json({ ok: true, prepare_ms: 12 });
    }
    return t.fetch.call(window, url, options);
  };
  return true;
})()`;
const CALL_OFF = String.raw`(() => { const t = window.__gate05Call; if (!t) return true;
  navigator.mediaDevices.getUserMedia = t.getUserMedia; window.fetch = t.fetch; window.SpeechSynthesisUtterance = t.utterance;
  if (t.synthesis) Object.defineProperty(window, 'speechSynthesis', t.synthesis); else delete window.speechSynthesis;
  t.destination.stream.getTracks().forEach(track => track.stop()); t.ctx.close(); delete window.__gate05Call; return true; })()`;

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.GATE_05_SHOTS || path.join(root, 'data', 'ui-review', 'gate-05');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(300); };
  const both = async name => { await shot(`Night-${name}`); await setTheme('default'); await shot(`Parchment-${name}`); await setTheme('night'); };
  const P = '.chat-workspace-pane', LIST = '#chat-messages', JUMP = '#chat-main .jump-latest', BAR = '.chat-call-bar', FLOAT = '.chat-call-float', WS = '.chat-pane-toolbar [data-pane-button="workspace"]';
  const click = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) throw Error('Nothing at ' + ${q(sel)}); n.click(); return true; })()`);
  const shown = sel => js(`(() => { const n = document.querySelector(${q(sel)}); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0; })()`);
  const texts = sel => js(`[...document.querySelectorAll(${q(sel)})].filter(n => n.getClientRects().length).map(n => n.textContent.trim())`);
  const key = async (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1 || keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Return' ? '\r' : keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await delay(150);
  };
  const mode = id => js(`(() => { const n = [...document.querySelectorAll('#chat-side-panel .cw-modes [data-id="${id}"]')].find(b => b.getClientRects().length); if (!n) throw Error('No view ${id}'); n.click(); return true; })()`);
  const editor = expr => js(`import('/static/js/vendor/forge-vendor.js').then(cm => { const view = cm.EditorView.findFromDOM(document.querySelector('${P} .cw-editor .cm-editor')), d = view.state.doc; return (${expr}); })`);
  const picked = () => editor("(({ from, to }) => d.sliceString(from, to))(view.state.selection.main)");
  const tabs = () => js(`[...document.querySelectorAll('${P} .cw-code .cw-filebar .cw-tab, ${P} .cw-filebar .cw-tab')].filter((n, i, all) => all.findIndex(o => o.dataset.key === n.dataset.key) === i).map(n => n.dataset.key)`);
  const toTab = async name => { await js(`(() => { const n = [...document.querySelectorAll('${P} .cw-tab')].find(t => t.dataset.key.endsWith(${q(name)}) && t.getClientRects().length); if (!n) throw Error('No tab ' + ${q(name)}); n.querySelector('.cw-tab-main').click(); return true; })()`);
    await waitFor(`!!document.querySelector('${P} .cw-tab.on[data-key$=${q(name)}]')`); await delay(300); };
  // What is read: the message at the top edge and how far it is from it, and the one in the middle of the screen. When the
  // column changes width the chat holds its middle (chatScrollAnchor.js), so `reflowed` compares that one.
  const place = () => js(`(() => { const l = document.querySelector('${LIST}'), box = l.getBoundingClientRect(), all = [...l.querySelectorAll(':scope > .msg')], at = y => all.find(m => m.getBoundingClientRect().bottom > y);
    const n = at(box.top + 1), mid = at(box.top + l.clientHeight / 2); return { text: n.textContent.slice(0, 40), at: Math.round(n.getBoundingClientRect().top - box.top), mid: mid.textContent.slice(0, 40) }; })()`);
  const same = (was, now, what) => { assert.equal(now.text, was.text, `${what}: the same message at the top`); assert.ok(Math.abs(now.at - was.at) <= 2, `${what}: at the same place, ${was.at} then ${now.at}`); };
  const reflowed = (was, now, what) => assert.equal(now.mid, was.mid, `${what}: the same message in the middle, ${JSON.stringify([was, now])}`);
  const wide = () => js(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page ' + document.documentElement.scrollWidth);
    for (const n of document.querySelectorAll('${LIST} .work-strip, ${LIST} .wf-turn-card, ${LIST} .work-files, ${JUMP}')) { const r = n.getBoundingClientRect(); if (r.width && (r.left < -1 || r.right > innerWidth + 1)) out.push(n.className + ' ' + Math.round(r.right)); } return out; })()`);
  const jumps = () => js("[...document.querySelectorAll('#chat-main .jump-latest')].length");
  const reduced = on => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: on ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] });
  const moving = () => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });   // whatever this PC is set to
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");

  // The live turn (services/chat_live.py's packets).
  let seq = 0;
  const run = () => api.liveRuns[SID];
  const step = value => { const r = run(); r.toolSteps.push(value); r.revision++; api.liveBroadcast({ type: 'tool_step', sessionId: SID, turnId: r.turnId, revision: r.revision, value }); };
  const wrote = names => api.liveBroadcast({ type: 'workspace_changed', sessionId: SID, turnId: 'g05t', paths: names.map(p => ({ root: 'parts', path: p, revision: base(demoState, p) })), outside: [], checkpoint: 'g05cp' });
  const flood = async () => {
    for (let i = 0; i < FILES.length; i++) {
      for (const [name, kind] of [['Read', 'read'], ['Edit', 'edit']]) {
        step({ phase: 'started', id: `${kind}${i}`, name, kind, summary: FILES[i], at: T + i, text_at: 0 }); step({ phase: 'finished', id: `${kind}${i}`, name, ok: true, seconds: 0.1, at: T + i });
      }
      wrote([FILES[i]]);
      if (i % 20 === 19) {
        api.liveBroadcast({ type: 'file_status', sessionId: SID, turnId: 'g05t', seq: ++seq, closed: [], reveal: null, files: FILES.slice(0, i + 1).map(p => ({ key: `parts:${p}`, root: 'parts', path: p, name: p.split('/').pop(), status: 'saved', call: 's', check: null })) });
        await delay(60);
      }
    }
  };
  const forget = () => js(`Promise.all([import('/static/js/chatWorkingFiles.js').then(m => { m.forgetWorkingFeatures(); m.waitingNotes('${SID}').splice(0); }), import('/static/js/chatWorkspaceFill.js').then(m => m.forgetDesktopStates()),
    import('/static/js/chatTurnCard.js').then(m => m.forgetTurnHistory()), import('/static/js/chatWorkspacePane.js').then(m => m.forgetWorkspaceTabs()), import('/static/js/chatCall.js').then(m => m._forgetFeatures())]).then(() => true)`);
  const kept = { calls: demoState.chatCalls };

  try { win.webContents.debugger.attach('1.3'); } catch { /* attached by an earlier check */ }
  Object.assign(demoState, { gate05: true, chatCalls: true, g05Written: new Set(), g05Saves: [], g05Done: false, g05Running: true });
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.setItem('kairos:call-show-kept', 'off'); true");
    await setTheme('night'); await forget();
    await navigate('chat', { sessionId: SID });
    await waitFor(`document.querySelector('${LIST}')?.dataset.sessionId === '${SID}' && document.querySelectorAll('${LIST} .msg').length >= 24`); await delay(400);
    await js("(() => { const n = document.querySelector('#chat-input'); n.value = 'and then the tests'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");

    // -- flood ---------------------------------------------------------------------------------------------------------------
    api.liveRuns[SID] = { turnId: 'g05t', sessionTitle: 'Rename the parts', prompt: 'Rename every part.', text: '', startedAt: Date.now() / 1000 - 5, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
    api.liveBroadcast({ type: 'started', sessionId: SID, run: structuredClone(run()) });
    await waitFor(`!!document.querySelector('${LIST} [data-live-turn], ${LIST} .work-strip')`);
    await js(`(() => { const l = document.querySelector('${LIST}'); l.scrollTop = 700; return true; })()`);
    await waitFor(`document.querySelector('${JUMP}')?.dataset.shown === 'true'`); await delay(300);
    const read = await place();
    await flood();
    // The card reads its files once none was written for 0.6 s, so on a quiet PC it stands about 0.8 s after the last one.
    await waitFor(`!!document.querySelector('${LIST} .wf-turn-card')`, 5000); await delay(300);
    same(read, await place(), 'flood');
    const live = await js(`(() => { const s = [...document.querySelectorAll('${LIST} .work-strip')].at(-1); return { lines: s.querySelector('.work-body').children.length, earlier: s.querySelector('.work-earlier summary')?.textContent, files: document.querySelectorAll('${LIST} .work-file').length, cards: document.querySelectorAll('${LIST} .wf-turn-card').length }; })()`);
    assert.ok(live.lines <= 21, `the list of steps stays short: ${JSON.stringify(live)}`); assert.match(live.earlier, /^\d+ earlier steps/);
    assert.deepEqual([live.files, live.cards], [0, 1], 'no file cards, one card for the turn');
    assert.equal(await jumps(), 1); await both('flood');

    // -- diff ----------------------------------------------------------------------------------------------------------------
    await click(`${LIST} .wf-turn-card`);
    await waitFor(`document.querySelectorAll('${P} .wf-area').length === 6`, 8000); await delay(300);
    assert.deepEqual(await texts(`${P} .wf-area-count`), Object.values(SIZES).map(n => `${n} files`)); assert.equal(await js(`document.querySelectorAll('${P} .wf-file').length`), 3);
    const beside = await place(); reflowed(read, beside, 'the Workspace beside the chat');
    await both('six-areas');
    await click(`${P} .wf-seg-btn[data-id="committed"]`); await waitFor(`!!document.querySelector('${P} .cw-repo-file[data-path=${q(ONE)}]')`, 6000);
    await click(`${P} .cw-repo-file[data-path=${q(ONE)}]`);
    await waitFor(`document.querySelector('${P}').dataset.mode === 'code' && !!document.querySelector('${P} .cw-tab.on[data-key$=${q(ONE)}]') && !!document.querySelector('${P} .cw-editor .cw-line-add')`, 8000);
    assert.ok(await js(`document.querySelector('${P} .cw-editor .cm-content').textContent.includes('the old first line')`), 'the diff: the line that went is shown too'); await both('diff');
    await waitFor(`!!document.querySelector('${P} .cw-editor .cm-content[aria-label*="editable"]')`, 8000);
    await editor('(view.dispatch({ selection: { anchor: 0 } }), view.focus(), true)'); win.focus(); win.webContents.focus(); await delay(150);
    await win.webContents.insertText('my own words '); await delay(200);
    await js(`import('/static/js/chatWorkspacePane.js').then(m => (m.openChatWorkspace('${SID}', { path: ${q(TWO)} }), true))`);
    await waitFor(`!!document.querySelector('${P} .cw-tab.on[data-key$=${q(TWO)}]') && !!document.querySelector('${P} .cw-editor .cm-content[aria-label^=${q(TWO)}]')`); await delay(300);
    await editor('(view.dispatch({ selection: { anchor: d.line(5).from, head: d.line(7).to } }), view.focus(), true)'); await delay(150);
    await click(`${P} .wf-add-note`);
    await waitFor(`!!document.activeElement?.closest('${P} .wf-note-card')`, 6000);
    await win.webContents.insertText('Make these shorter'); await delay(150);

    // -- writes ----------------------------------------------------------------------------------------------------------------
    FILES.forEach(p => demoState.g05Written.add(p)); wrote(FILES.slice(0, 150)); wrote(FILES.slice(150)); await delay(1500);
    const asLeft = async what => {
      await toTab(TWO); assert.equal(await picked(), 'line 5\nline 6\nline 7', `${what}: the selected lines`); assert.ok(await editor("d.toString().startsWith('kairos one')"), `${what}: in the file as it is now`);
      assert.equal(await js(`document.querySelector('${P} .wf-note-card textarea')?.value`), 'Make these shorter', `${what}: the note being written`);
      await toTab(ONE); assert.ok(await editor("d.toString().startsWith('my own words line 1')"), `${what}: the unsaved text`); assert.equal(await shown(`${P} .cw-tab.on .cw-tab-dot`), true, `${what}: still unsaved`);
      assert.equal(await js("document.querySelector('#chat-input').value"), 'and then the tests', `${what}: the prompt's draft`);
    };
    assert.equal(await js(`!!document.activeElement?.closest('${P} .wf-note-card')`), true, 'writes: the note keeps the focus');
    await asLeft('writes'); const open = await tabs(); same(beside, await place(), 'writes');

    // -- fill ----------------------------------------------------------------------------------------------------------------
    await click(`${P} .cw-fill, #chat-side-panel .cw-fill`); await delay(600);
    assert.equal(await shown('.cw-full-back'), true, 'the Workspace fills the window'); await both('fill');
    // A card of its own, clear of the sidebar and of the window's edge (Chats spec: at least 8 px); in the 250 px scope column nothing is cut, Discard all least of all.
    const filled = () => js(`(() => { const r = s => { const n = [...document.querySelectorAll(s)].find(x => x.getClientRects().length); return n ? n.getBoundingClientRect() : null; }, card = r('.chat-layout > .chat-side-panel'), nav = r('#sidebar'), col = r('.cw-root.cw-full > .cw-changes'), all = r('.cw-changes .cw-repo-discard-all'), list = document.querySelector('.cw-changes .cw-repo');
      return { left: Math.round(card.left - (nav ? nav.right : 0)), right: Math.round(innerWidth - card.right), empty: Math.round(innerWidth - (nav ? nav.right : 0) - card.width), backdrop: !!r('.chat-side-backdrop'), editor: Math.round(r('.cw-root.cw-full .cw-editor').width), head: (c => c('.cw-full-crumb').right <= c('.cw-modes').left && c('.cw-modes').right <= c('.cw-full-back').left)(s => r('.sp-actions ' + s)), inside: !!all && all.left >= col.left && all.right <= col.right, sideways: list.scrollWidth - list.clientWidth }; })()`);
    for (const width of [1440, 1000]) {
      win.setContentSize(width, 900); await delay(500); const at = await filled();
      assert.ok(at.head && at.editor >= 380, `${width} px: the header's three parts do not overlap and the editor has room, ${JSON.stringify(at)}`);
      if (width !== 1440) await shot(`Night-fill-${width}`);
      assert.ok(at.empty <= 28 && !at.backdrop, `${width} px: the card takes the chat's whole place, ${JSON.stringify(at)}`);
      assert.ok(at.left >= 8 && at.right >= 8, `${width} px: the filled card is clear of the sidebar and the edge, ${JSON.stringify(at)}`);
      assert.ok(at.inside && at.sideways <= 0, `${width} px: Discard all is whole in the scope column, ${JSON.stringify(at)}`);
    }
    win.setContentSize(1440, 900); await delay(500);
    await js('document.activeElement?.blur(), true'); await key('Escape'); await waitFor("!document.querySelector('.cw-full')"); await delay(400);
    await asLeft('fill'); assert.deepEqual(await tabs(), open); reflowed(beside, await place(), 'fill');

    // -- context ---------------------------------------------------------------------------------------------------------------
    await js(`import('/static/js/chatWorkspacePane.js').then(m => (m.openChatWorkspace('${SID}', { path: ${q(DOC)} }), true))`);
    await waitFor(`document.querySelector('${P}').dataset.mode === 'document' && /Guide/.test(document.querySelector('${P} .cw-doc-page h1')?.textContent || '')`, 8000);
    await click('.chat-family-toggle'); await waitFor("document.querySelector('#chat-side-panel')?.dataset.view === 'session' && !document.querySelector('.chat-workspace-pane')", 6000);
    await waitFor("!!document.querySelector('#chat-session-rail [data-rail-section=\"context\"]')", 6000); await delay(300); await shot('Night-context');
    await click(WS); await waitFor(`document.querySelector('${P}')?.dataset.mode === 'document' && /Guide/.test(document.querySelector('${P} .cw-doc-page h1')?.textContent || '')`, 8000);
    await mode('code'); await delay(400); await asLeft('context'); reflowed(beside, await place(), 'context');
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); true");   // back from the call the Session view does not open by itself

    // -- call ----------------------------------------------------------------------------------------------------------------
    await js(CALL_ON);
    try {
      await click('#chat-openmic'); await waitFor(`document.querySelector('${BAR}')?.hidden === false && document.querySelector('${BAR} .chat-call-line').placeholder === 'Listening…'`, 15000); await delay(300);
      await js(`(() => { document.querySelector('${LIST}').scrollTop = 700; return true; })()`); await delay(400);
      const before = await place();
      await navigate('home'); await waitFor(`!!document.querySelector('${FLOAT}')`); await both('minimized-call');
      // The turn ends while the call is small.
      Object.assign(demoState, { g05Running: false, g05Done: true }); const r = run(); r.status = 'done'; r.text = 'Every part is renamed.'; r.revision++;
      api.liveBroadcast({ type: 'update', sessionId: SID, turnId: r.turnId, revision: r.revision, changes: { status: 'done', stopping: false, permission: null, error: null } });
      api.liveBroadcast({ type: 'workspace_changed', sessionId: SID, turnId: r.turnId, paths: [], outside: [], finished: true }); await delay(500);
      await click(`${FLOAT} .chat-call-float-light`);
      await waitFor(`document.querySelector('${LIST}')?.dataset.sessionId === '${SID}' && document.querySelector('${BAR}')?.hidden === false && !document.querySelector('${FLOAT}')`, 10000); await delay(900);
      assert.deepEqual(await js('[window.__gate05Call.starts, window.__gate05Call.ends]'), [1, 0], 'the same call, still on');
      const after = await place(); assert.equal(after.text, before.text, 'back in the chat where it was read'); assert.ok(Math.abs(after.at - before.at) <= 60, `about the same line (the side card is closed now): ${before.at} then ${after.at}`);
      assert.equal(await js(`document.querySelectorAll('${LIST} .msg:last-of-type .work-file').length <= 1 && document.querySelectorAll('${LIST} .wf-turn-card').length <= 1`), true, 'the finished turn: one card');
      await click(WS); await waitFor(`!!document.querySelector('${P} .cw-tab')`, 8000); await delay(600); await asLeft('call'); await both('back');
      await click(`${BAR} [aria-label="End call"]`); await waitFor('window.__gate05Call.ends === 1', 10000);
    } finally { await js(CALL_OFF); }
    assert.deepEqual(demoState.g05Saves, [], 'nothing was saved by itself');

    // -- jump ----------------------------------------------------------------------------------------------------------------
    const up = async () => { await js(`(() => { const l = document.querySelector('${LIST}'); l.scrollTop = Math.max(0, l.scrollHeight - l.clientHeight - 900); return true; })()`); await waitFor(`document.querySelector('${JUMP}').dataset.shown === 'true'`); await delay(300); };
    const atEnd = `(l => l.scrollHeight - l.scrollTop - l.clientHeight < 4)(document.querySelector('${LIST}'))`;
    const press = () => js(`(() => { document.querySelector('${JUMP}').click(); return ${atEnd}; })()`);
    await moving(); await up(); assert.equal(await press(), false, 'it moves there'); await waitFor(atEnd, 4000);
    await reduced(true); await up();
    assert.equal(await press(), true, 'reduced motion: there at once');
    await up(); const still = await js(`(() => { const b = document.querySelector('${JUMP}'), f = b.querySelector('.jump-latest-face'); return { rise: new DOMMatrix(getComputedStyle(b).transform).m42, face: getComputedStyle(f).transitionDuration, dots: [...b.querySelectorAll('.jump-latest-dots i')].map(n => getComputedStyle(n).animationName) }; })()`);
    assert.equal(still.rise, 0); assert.ok(still.face.split(',').every(s => parseFloat(s) <= 0.001), `no width easing (the app's own rule makes it 0.01 ms): ${still.face}`); assert.ok(still.dots.every(n => n === 'none'));
    await js(`document.querySelector('${JUMP}').focus(), true`); win.focus(); win.webContents.focus(); await key('Return'); await waitFor(atEnd, 2000); await reduced(false);
    assert.equal(await jumps(), 1);

    // -- moved: the chat gets another folder while the card still shows the first ----------------------------------------------
    // Every step that changes something is refused once, in the server's words; the card then shows the other folder, nothing is
    // asked again. Unsaved text, a waiting note and the commit message stay; an open question and a new file's name go with their folder.
    const SAID = 'This chat shows another folder now. Nothing was done.', name = () => js(`document.querySelector('#chat-side-panel .cw-root-name')?.textContent || ''`);
    const settle = async moved => { demoState.g05Moved = moved; api.liveBroadcast({ type: 'workspace_changed', sessionId: SID, turnId: 'g05t', paths: [], outside: [], finished: true }); await waitFor(`document.querySelector('#chat-side-panel .cw-root-name')?.textContent === '${moved ? 'parts-two' : 'parts'}'`, 8000); await delay(700); };
    const quiet = () => js("(document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()), true)");
    const refused = async (route, picture, act) => {
      await quiet(); demoState.g05Refuse = []; demoState.g05Moved = true;
      await act();
      await waitFor(`[...document.querySelectorAll('#toast-host .toast.error')].some(n => n.textContent === ${q(SAID)})`, 6000); await delay(350);
      // Every notice has slid in: a second one may have come after the first (what became of unsaved text).
      await waitFor("[...document.querySelectorAll('#toast-host, #toast-host *')].every(n => n.getAnimations().every(a => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity))", 6000);
      const toasts = await js(`[...document.querySelectorAll('#toast-host .toast')].map(n => { const r = n.getBoundingClientRect(); return { text: n.textContent, whole: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && n.scrollWidth <= n.clientWidth }; })`);
      await waitFor(`document.querySelector('#chat-side-panel .cw-root-name')?.textContent === 'parts-two'`, 8000); await delay(300);
      await both(picture);
      assert.deepEqual(demoState.g05Refuse, [[route, 'C:/Users/you/parts']], `${picture}: asked once, in the folder shown, and not again in the other one`);
      assert.equal(toasts.filter(t => t.text === SAID).length, 1, `${picture}: said once: ${JSON.stringify(toasts)}`); assert.ok(toasts.every(t => t.whole), `${picture}: said whole, on the screen: ${JSON.stringify(toasts)}`);
      delete demoState.g05Refuse;
    };
    await quiet(); assert.equal(await name(), 'parts');
    // A save: the unsaved text stays, read only, in a tab that says where it was typed; its note waits, and nothing of either is on the other folder.
    await toTab(TWO); await click(`${P} .wf-note-card .wf-btn.is-gold`); await delay(250); await toTab(ONE);
    await refused('PUT file', 'moved-save', async () => { await editor('(view.focus(), true)'); win.focus(); win.webContents.focus(); await key('S', ['control']); });
    await toTab(ONE); await delay(300);
    assert.match(await js(`document.querySelector('${P} .cw-editor .cw-status-bar').textContent`), /C:\/Users\/you\/parts · src\/part-001\.js.*Not saved · from another folder/, 'the foot line says it');
    assert.ok(await editor("view.state.readOnly && d.toString().startsWith('my own words line 1')"), 'the text is there to copy, and cannot be saved here');
    assert.equal(await shown(`${P} .wf-notebar`), false, 'no line note is offered on text that is only there to copy: "Save the file first" could not be done');
    await both('moved-away-tab');
    assert.equal(await js(`document.querySelector('${P} .wf-notes-count')?.textContent`), '1 note'); await click(`${P} .wf-notes-btn`); await delay(300);
    assert.match(await js(`document.querySelector('${P} .wf-pop').textContent`), /from another folder.*1 note from another folder stays here/, 'the note waits and says why'); await both('moved-note');
    await click(`${P} .wf-pop-close`);
    // The folder is back: the text can be edited and the note can go again.
    await settle(false); await toTab(ONE); await waitFor(`!!document.querySelector('${P} .cw-editor .cm-content[aria-label*="editable"]')`, 8000);
    assert.ok(await editor("!view.state.readOnly && d.toString().startsWith('my own words line 1')"), 'back in its folder the text can be edited again');
    const changesNow = async () => { await mode('changes'); await delay(300); if (await shown(`${P} .wf-seg-btn[data-id="committed"]`)) await click(`${P} .wf-seg-btn[data-id="committed"]`); await waitFor(`!!document.querySelector('${P} .cw-repo-discard-all')`, 6000); await delay(300); };
    // Discard all: asked about the folder before, so its question goes too.
    await changesNow(); await click(`${P} .cw-repo-discard-all`); await waitFor("!!document.querySelector('#chat-side-panel .cw-repo-ask')"); await delay(200);
    await refused('POST repo/discard-all', 'moved-discard-all', () => js("([...document.querySelectorAll('#chat-side-panel .cw-repo-ask button')].at(-1).click(), true)"));
    assert.equal(await js("document.querySelectorAll('#chat-side-panel .cw-repo-ask').length"), 0, 'the question is not asked again about the other folder');
    await settle(false); await changesNow();
    await js(`(() => { const n = document.querySelector('${P} .cw-repo-message'); n.value = 'Rename the parts'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await refused('POST repo/commit', 'moved-commit', () => click(`${P} .cw-repo-commit`));
    assert.equal(await js(`document.querySelector('${P} .cw-repo-message')?.value`), 'Rename the parts', 'the message that was typed stays');
    await settle(false); await mode('code'); await delay(300);
    await click(`${P} .cw-new-file`); await js(`(document.querySelector('${P} .cw-new-name').value = 'src/notes.md', true)`);
    await refused('POST file', 'moved-new-file', async () => { await js(`document.querySelector('${P} .cw-new-name').focus(), true`); win.focus(); win.webContents.focus(); await key('Return'); });
    await settle(false);
    assert.ok(!(await tabs()).some(key => key.endsWith(TWO)) && (await tabs()).some(key => key.endsWith(ONE)), 'a tab with nothing unsaved closed with its folder, the other is here');
    await js(`import('/static/js/chatWorkspacePane.js').then(m => (m.openChatWorkspace('${SID}', { path: ${q(TWO)} }), true))`); await waitFor(`!!document.querySelector('${P} .cw-tab.on[data-key$=${q(TWO)}]') && !!document.querySelector('${P} .cw-editor .cm-content[aria-label^=${q(TWO)}]')`, 8000); await delay(300);
    await editor('(view.dispatch({ selection: { anchor: d.line(9).from, head: d.line(10).to } }), view.focus(), true)'); await delay(150);
    await refused('POST comments/anchor', 'moved-line-note', () => click(`${P} .wf-add-note`));
    assert.equal(await shown(`${P} .wf-note-card`), false, 'no note is begun on the other folder');
    // A new terminal, both ways one begins: the section opens its first by itself, and by its plus. No terminal and no tab of one
    // comes, the plus can be pressed again, and the text typed in Code is still there.
    const screens = () => js(`({ tabs: document.querySelectorAll('#chat-side-panel .cwt-tab:not(.cwt-tab-kairos)').length, screens: document.querySelectorAll('#chat-side-panel .xterm').length, plus: (n => !!n && !n.hidden && !n.disabled && n.getClientRects().length > 0)(document.querySelector('#chat-side-panel .cwt-new')) })`);
    await settle(false);
    await refused('POST terminals', 'moved-terminal', () => mode('terminal'));
    assert.deepEqual(await screens(), { tabs: 0, screens: 0, plus: true }, 'no terminal is begun on the other folder');
    await settle(false);
    await refused('POST terminals', 'moved-terminal-plus', () => click('#chat-side-panel .cwt-new'));
    assert.deepEqual(await screens(), { tabs: 0, screens: 0, plus: true }, 'nor by the plus, which can be pressed again');
    await settle(false); await mode('code'); await toTab(ONE);
    assert.ok(await editor("!view.state.readOnly && d.toString().startsWith('my own words line 1')"), 'the text typed before is still there');
    await quiet();

    // -- narrow, and larger -----------------------------------------------------------------------------------------------------
    await js("import('/static/js/chatWorkspacePane.js').then(m => (m.closeChatWorkspace(), true))");
    win.setContentSize(390, 844); await delay(700); await up(); assert.deepEqual(await wide(), [], '390 px'); assert.equal(await jumps(), 1); await both('phone');
    // The words under a reply (Fork, Regenerate) stand on the same line as Copy and the time: a phone's 44 px buttons once drew them at the top.
    const off = await js(`[...document.querySelectorAll('${LIST} .msg.assistant .msg-actions .msg-action-btn')].filter(n => n.getClientRects().length && n.textContent.trim()).map(n => { const r = document.createRange(); r.selectNodeContents(n); const t = r.getBoundingClientRect(), b = n.getBoundingClientRect(); return Math.abs(t.top + t.height / 2 - b.top - b.height / 2); })`);
    assert.ok(off.length && off.every(n => n <= 2), `each word is in the middle of its button: ${JSON.stringify(off)}`);
    win.setContentSize(1440, 900); win.webContents.setZoomFactor(1.5); await delay(700); await up(); assert.deepEqual(await wide(), [], 'at 150 %'); assert.equal(await jumps(), 1); await shot('Night-150');
    console.log('PASS: combined check 05 (flood, diff, writes, fill, context, minimized call, jump control, another folder, narrow).');
  } finally {
    win.webContents.setZoomFactor(1); await reduced(false).catch(() => {});
    delete api.liveRuns[SID];
    await js("(() => { const n = document.querySelector('#chat-input'); if (n) { n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); } localStorage.removeItem('kairos:call-show-kept'); return true; })()").catch(() => {});
    await forget().catch(() => {});
    demoState.gate05 = false; delete demoState.g05Moved; delete demoState.g05Refuse; if (kept.calls === undefined) delete demoState.chatCalls; else demoState.chatCalls = kept.calls;
    win.setContentSize(1440, 900); await setTheme(startTheme); await navigate('home');
  }
};
module.exports.backend = backend;
