// Makes unit C in the app (2026-11-30): a make fills the Makes pane while the model writes it. Run by scripts/ui-smoke.cjs
// behind --makes-only (after the unit A and B checks) and in part 2 of the full run, in Night and Parchment, at the desktop
// width and at 1100px, holding the renderer to no console error.
//
//   makes-stream         a turn starts; its make_create draft's first packet opens the pane within a second, with focus
//                        left in the composer; 20 text packets grow the Code view (line numbered, as text) while Preview
//                        waits; the draft is never in the pane's saved state; then the tool runs (make_changed) and done
//                        shows the stored make: Preview, v1, the app running in its sandbox, and the draft gone.
//   makes-stream-api     (2026-12-02) the same for an API model: packets from the real streamed tool loop reading the
//                        OpenAI-compatible, Anthropic and Responses fixture streams open the pane within a second and
//                        fill Code to exactly the call's content, then done shows the stored make.
//   makes-stream-cancel  with a document showing, a turn starts a new app's draft and is stopped half way (the Stop button):
//                        the draft goes, the pane shows the document again, and no make or version was saved. And with
//                        the pane closed, a whole-content make_update of that document stopped half way (with no dropped
//                        packet: the turn's end alone) leaves the pane closed and the document at v1. After Stop the
//                        check goes on as a server that did not stop would (the rest of the call, then the tool saves),
//                        so "nothing saved" fails if Stop does not reach the turn (fix pass, review L6d). The draft's call
//                        id has odd characters and the draft never gets line-review (L6b); a pane open only for a draft
//                        is never saved as open (L5).
//   makes-stream-beside  (fix pass, review L5) with the Computer pane open, a draft stacks beside it on a desktop and,
//                        dropped, leaves it open; at 1100px, where panes do not stack, the draft does not open at all.
//
// The packets are the REAL encoder's (core/make_drafts.py): scripts/makes_frame_server.py's /__test/drafts turns the
// arguments into make_draft packets, and this check broadcasts them on the live feed as services/chat_live.py does.
const assert = require('node:assert/strict');
const makesApps = require('./makes-app-checks.cjs');

const TIP = `<!doctype html><html><head><title>Tip calculator</title><style>body{padding:16px;font:15px system-ui}label{display:block;margin:8px 0}</style></head><body>
<h1>Tip calculator</h1>
<label>Bill <input id="bill" type="number" value="50"></label>
<label>Tip % <input id="pct" type="number" value="15"></label>
<p>Tip: <output id="tip">7.50</output></p>
<p class="note">Rounded to the cent. "Quotes", a back\\slash and café stay as written.</p>
<script>
function calc() {
  var t = +bill.value * +pct.value / 100;
  tip.textContent = t.toFixed(2);
}
bill.oninput = pct.oninput = calc;
calc();
</script></body></html>`;
const DOC = '# Release notes\n\n- Faster start\n- **Makes** stream while they are written\n';

async function run({ js, win, waitFor, capture, delay, navigate, errors, liveBroadcast, liveRuns, liveFinish }) {
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(250); };
  const pane = '.chat-layout .makes-pane', active = `${pane} .artifact-tab-panel:not([hidden])`;
  const draftTab = `${pane} .artifact-tab-panel[data-draft-state]`;
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  const open = id => js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/makes/${id}', 'Make', null))`);
  const composerFocused = () => js("document.activeElement === document.getElementById('chat-input')");
  const focusComposer = () => js("(() => { const i = document.getElementById('chat-input'); i.value = ''; i.dispatchEvent(new Event('input')); i.focus(); return true; })()");
  const sourceText = () => js(`(() => { const pre = document.querySelector('${draftTab} .makes-draft-source'); return pre ? [...pre.querySelectorAll('.artifact-line code')].map(c => c.textContent).join('\\n') : null; })()`);
  // The pane writes what has arrived once a frame, a tenth of a second later at most (makesDraft.js append): on a busy machine
  // that frame comes after the check's own wait. The words are then compared exactly, as before.
  const lastPiece = async text => { for (let i = 0; i < 40 && await sourceText() !== text; i++) await delay(25); };
  const makesOf = sid => js(`fetch('/api/makes?chat=${sid}').then(r => r.json())`);
  let turns = 0;
  const startRun = sid => {
    const run = liveRuns[sid] = { turnId: `stream-${++turns}`, sessionTitle: 'Chat', prompt: 'make me a tip calculator', text: '', startedAt: Date.now() / 1000,
      status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
    liveBroadcast({ type: 'started', sessionId: sid, run: structuredClone(run) });
    return run;
  };
  const send = (sid, run, packet) => liveBroadcast({ ...packet, sessionId: sid, turnId: run.turnId });
  const draftPackets = body => makesApps.call('POST', '/__test/drafts', body);
  const shots = [];
  try {
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [width, height] of [[1440, 900], [1100, 800]]) {
        const where = `${look} ${width}`;
        const failures = errors.length;
        win.setContentSize(width, height); await delay(350);
        await navigate('chat', { sessionId: 's1' });
        await waitFor("!!document.querySelector('.chat-layout') && !!document.getElementById('chat-input')");
        await close(); await delay(120);

        // makes-stream ---------------------------------------------------------------------------------------------
        await focusComposer();
        let live = startRun('s1');
        await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'");
        // A call id with characters a tool-use id may carry from another adapter (review L6b): still a draft, never a file.
        const packets = await draftPackets({ name: 'mcp__hive_mind__make_create', call_id: `tu/odd id#1 é+${where}`, pieces: 20,
          arguments: { type: 'app', title: 'Tip calculator', content: TIP }, output: '[Make: Tip calculator](/makes/000000000000)' });
        const texts = packets.filter(p => p.phase === 'text');
        assert.equal(packets[0].phase, 'start');
        assert.deepEqual(packets.slice(-2).map(p => p.phase), ['written', 'done']);
        assert.ok(texts.length >= 18, `the real encoder gave about 20 text packets (${texts.length})`);
        assert.deepEqual(packets.map(p => p.seq), packets.map((_, i) => i + 1), 'the packets are in order');
        const began = Date.now();
        send('s1', live, packets[0]);
        await waitFor(`!!document.querySelector('${active}[data-draft-state] .makes-draft-source')`, 3000);
        const opened = Date.now() - began;
        assert.ok(opened < 1000, `the pane opened within a second of the call starting (${opened} ms, ${where})`);
        assert.ok(await composerFocused(), `the draft opens without moving focus from the composer (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-view-btn[data-view=code]')?.getAttribute('aria-checked')`), 'true', `the draft shows Code (${where})`);
        assert.equal(await js(`document.querySelectorAll('${active} .artifact-select, ${active} .artifact-comment-box').length`), 0, `a draft never gets line-review, whatever its call id (${where})`);
        // Code grows as the pieces arrive.
        const lengths = [];
        for (const [index, packet] of packets.slice(1, -2).entries()) {
          send('s1', live, packet);
          await delay(40);
          lengths.push((await sourceText() || '').length);
          if (index === 9 && width === 1440) { await capture(`makes-c-stream-${look}`); shots.push(`makes-c-stream-${look}`); }
        }
        assert.ok(lengths.every((n, i) => !i || n >= lengths[i - 1]), `the Code view only grows (${where}): ${lengths}`);
        assert.ok(new Set(lengths).size >= 15 && lengths[0] < lengths.at(-1) / 4, `the Code view grew visibly, piece by piece (${where}): ${lengths}`);
        await lastPiece(TIP);
        assert.equal(await sourceText(), TIP, `the draft shows exactly what the model wrote (${where})`);
        assert.ok(/^Writing… · [\d.]+ (KB|bytes) · Preview when done$/.test(await js(`document.querySelector('${active} .artifact-detail').textContent`)), `the draft says Preview waits (${where})`);
        assert.equal(await js("(localStorage.getItem('jarvis:artifact-pane:Alex') || '').includes('draft:')"), false, `a draft is never in the pane's saved state (${where})`);
        assert.equal(await js(`document.querySelectorAll('${pane} iframe, ${pane} webview').length`), 0, `nothing of the draft runs (${where})`);
        // The model finished writing; the tool runs (it saves v1 and the server says make_changed), then done.
        send('s1', live, packets.at(-2));
        const tipId = await makesApps.addMake('s1', 'app', 'Tip calculator', TIP);
        liveBroadcast({ type: 'make_changed', makeId: tipId, sessionId: 's1', version: 1, makeType: 'app', title: 'Tip calculator', by: 'Scripted model' });
        send('s1', live, { ...packets.at(-1), makeId: tipId });
        await waitFor(`!document.querySelector('${draftTab}') && document.querySelector('${active} h2')?.textContent === 'Tip calculator'`, 10000);
        await waitFor(`document.querySelector('${active} .makes-view')?.dataset.ready === 'true'`, 15000);
        assert.ok((await js(`document.querySelector('${active} .artifact-detail').textContent`)).includes('v1'), `the stored v1 shows (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-view-btn[data-view=preview]')?.getAttribute('aria-checked')`), 'true', `Preview shows once it is done (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-app-frame')?.tagName`), 'WEBVIEW', `the app runs in its sandboxed guest, as any stored make (${where})`);
        assert.ok(await composerFocused(), `focus stayed in the composer throughout (${where})`);
        liveFinish('s1');
        if (width === 1440) { await capture(`makes-c-done-${look}`); shots.push(`makes-c-done-${look}`); }
        await close(); await delay(120);

        // makes-stream-api (2026-12-02): an API model's make opens and fills the pane exactly as Claude Code's does. Its
        // packets come from the REAL streamed tool loop (core/providers/openai_compatible.py) reading each provider's
        // fixture stream: OpenAI-compatible chat completions, Anthropic Messages and OpenAI Responses.
        for (const provider of ['openai_compatible', 'anthropic', 'responses']) {
          await focusComposer();
          live = startRun('s1');
          await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'");
          const api = await makesApps.call('POST', '/__test/api-drafts', { provider, output: '[Make: x](/makes/000000000000)' });
          const ap = api.packets;
          assert.equal(ap[0].phase, 'start', `${provider}: the call starts the draft`);
          assert.deepEqual(ap.slice(-2).map(p => p.phase), ['written', 'done'], `${provider}: then written and done`);
          assert.ok(ap.filter(p => p.phase === 'text').length >= 5, `${provider}: the content arrives in pieces`);
          const asked = Date.now();
          send('s1', live, ap[0]);
          await waitFor(`!!document.querySelector('${active}[data-draft-state] .makes-draft-source')`, 3000);
          const took = Date.now() - asked;
          assert.ok(took < 1000, `${provider}: the pane opened within a second of the call starting (${took} ms, ${where})`);
          assert.ok(await composerFocused(), `${provider}: focus stays in the composer (${where})`);
          assert.equal(await js(`document.querySelector('${active} .makes-view-btn[data-view=code]')?.getAttribute('aria-checked')`), 'true', `${provider}: the draft shows Code (${where})`);
          const grown = [];
          for (const packet of ap.slice(1, -2)) { send('s1', live, packet); await delay(25); grown.push((await sourceText() || '').length); }
          assert.ok(grown.every((n, i) => !i || n >= grown[i - 1]) && new Set(grown).size >= 5, `${provider}: the Code view grew piece by piece (${where}): ${grown}`);
          await lastPiece(api.content);
          assert.equal(await sourceText(), api.content, `${provider}: the draft shows exactly what the model wrote (${where})`);
          assert.equal(await js(`document.querySelector('${active} h2')?.textContent`), api.title, `${provider}: named by the call's title (${where})`);
          if (width === 1440 && provider === 'anthropic') { await capture(`makes-api-stream-${look}`); shots.push(`makes-api-stream-${look}`); }
          assert.equal(await js(`document.querySelectorAll('${pane} iframe, ${pane} webview').length`), 0, `${provider}: nothing of the draft runs (${where})`);
          send('s1', live, ap.at(-2));
          const madeId = await makesApps.addMake('s1', 'app', api.title, TIP);   // what the tool saved
          liveBroadcast({ type: 'make_changed', makeId: madeId, sessionId: 's1', version: 1, makeType: 'app', title: api.title, by: api.model });
          send('s1', live, { ...ap.at(-1), makeId: madeId });
          await waitFor(`!document.querySelector('${draftTab}') && document.querySelector('${active} h2')?.textContent === ${JSON.stringify(api.title)}`, 10000);
          assert.ok(await composerFocused(), `${provider}: focus stayed in the composer throughout (${where})`);
          liveFinish('s1');
          await close(); await delay(120);
        }

        // makes-stream-cancel: a new app's draft, stopped half way, with a document showing --------------------------
        // After Stop, this check goes on as a server would if the turn had NOT stopped: the rest of the call, then the tool
        // runs (the make is saved) and done. So "no make was saved" fails whenever Stop does not reach the turn (review L6d).
        const goOn = async (sid, run, rest, tool) => {
          for (const packet of rest) { if (liveRuns[sid]?.status !== 'processing') return false; send(sid, run, packet); await delay(20); }
          if (liveRuns[sid]?.status !== 'processing') return false;
          await tool();
          return true;
        };
        const doc = await makesApps.addMake('s1', 'document', 'Release notes', DOC);
        await open(doc);
        await waitFor(`!!document.querySelector('${active} .artifact-document h1')`);
        await focusComposer();
        const before = (await makesOf('s1')).length;
        live = startRun('s1');
        await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'");
        const half = await draftPackets({ name: 'make_create', call_id: `half-${where.replace(' ', '-')}`, pieces: 20,
          arguments: { type: 'app', title: 'Half app', content: TIP }, output: '[Make: Half app](/makes/000000000000)' });
        const cut = 10;
        for (const packet of half.slice(0, cut)) { send('s1', live, packet); await delay(30); }
        await waitFor(`!!document.querySelector('${active}[data-draft-state] .makes-draft-source') && document.querySelector('${active} h2')?.textContent === 'Half app'`);
        assert.ok((await sourceText()).length > 0, `the half-written app shows (${where})`);
        if (width === 1440) { await capture(`makes-c-cancel-mid-${look}`); shots.push(`makes-c-cancel-mid-${look}`); }
        await js("document.getElementById('chat-send').click(); true");   // Stop
        await waitFor("document.getElementById('chat-send')?.dataset.mode !== 'stop'", 5000).catch(() => {});
        const ranOn = await goOn('s1', live, half.slice(cut), async () => {
          const id = await makesApps.addMake('s1', 'app', 'Half app', TIP);
          liveBroadcast({ type: 'make_changed', makeId: id, sessionId: 's1', version: 1, makeType: 'app', title: 'Half app', by: 'Scripted model' });
          liveFinish('s1');
        });
        if (!ranOn) send('s1', live, { type: 'make_draft', callId: half[0].callId, tool: 'make_create', seq: cut + 1, phase: 'dropped' });   // as chat_live's finally
        await waitFor(`!document.querySelector('${draftTab}')`);
        const after = await makesOf('s1');
        assert.equal(after.length, before, `no make was saved: Stop reached the turn before its tool ran (${where})`);
        assert.ok(!after.some(m => m.title === 'Half app'), `no half version anywhere (${where})`);
        await waitFor(`document.querySelector('${active} h2')?.textContent === 'Release notes'`);
        assert.equal(await js(`document.querySelector('${pane}').dataset.count`), '1', `only the document is open (${where})`);
        assert.ok(await js(`!!document.querySelector('${active} .artifact-document h1')`), `the document shows again, as before (${where})`);
        if (width === 1440) { await capture(`makes-c-cancel-after-${look}`); shots.push(`makes-c-cancel-after-${look}`); }
        await close(); await delay(120);

        // ... and a whole-content update stopped half way with the pane closed: no dropped packet reaches the client
        // (the turn's end alone closes it), the pane closes again and the document stays at v1 (it would be v2 had Stop
        // not reached the turn: the check then goes on and saves it).
        await focusComposer();
        live = startRun('s1');
        await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'");
        const update = await draftPackets({ name: 'mcp__hive_mind__make_update', call_id: `upd-${where.replace(' ', '-')}`, pieces: 20,
          arguments: { make_id: doc, content: DOC.repeat(20) }, output: `Make ${doc} "Release notes" is now version 2; the pane shows it.` });
        for (const packet of update.slice(0, 12)) { send('s1', live, packet); await delay(20); }
        await waitFor(`!!document.querySelector('${active}[data-draft-state]') && document.querySelector('${active} h2')?.textContent === 'Release notes'`);
        assert.ok(await composerFocused(), `the update's draft leaves focus in the composer (${where})`);
        assert.notEqual(await js("(JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex') || '{}')).open"), true, `a pane open only for a draft is not saved as open (review L5, ${where})`);
        await js("document.getElementById('chat-send').click(); true");
        await waitFor("document.getElementById('chat-send')?.dataset.mode !== 'stop'", 5000).catch(() => {});
        await goOn('s1', live, update.slice(12, -2), async () => {
          await makesApps.addVersion(doc, 's1', DOC.repeat(20));
          liveFinish('s1');
        });
        await waitFor(`!document.querySelector('${draftTab}') && !document.querySelector('${pane}')`);
        assert.equal((await js(`fetch('/api/makes/${doc}').then(r => r.json())`)).latest, 1, `the document is still v1 (${where})`);
        assert.ok(await composerFocused(), `closing the draft gave focus to nothing else (${where})`);
        assert.notEqual(await js("(JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex') || '{}')).open"), true, `and the pane is saved closed, as it was (${where})`);

        // A draft never takes another pane's place (review L5). On a desktop it stacks beside the Computer pane and,
        // dropped, leaves it as it was; in a narrow window, where panes do not stack, it does not open at all.
        await js("import('/static/js/chatComputerPane.js').then(m => m.openChatComputer('s1', { closed_at: 1, title: 'Saved computer' }))");
        await waitFor("!!document.querySelector('.chat-computer-pane')");
        await focusComposer();
        live = startRun('s1');
        await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'");
        const beside = await draftPackets({ name: 'make_create', call_id: `beside-${where.replace(' ', '-')}`, pieces: 10, stop: 5,
          arguments: { type: 'document', title: 'Beside', content: DOC.repeat(4) } });
        for (const packet of beside.slice(0, -1)) { send('s1', live, packet); await delay(30); }
        if (width > 1100) {
          await waitFor(`!!document.querySelector('${active}[data-draft-state]')`);
          assert.equal(await js("[...document.querySelectorAll('.chat-pane-stack > .chat-stacked-pane')].map(p => p.dataset.paneKind).sort().join()"), 'computer,design', `the draft stacks beside the Computer pane (${where})`);
          if (width === 1440) { await capture(`makes-c-beside-computer-${look}`); shots.push(`makes-c-beside-computer-${look}`); }
        } else {
          await delay(300);
          assert.equal(await js(`!!document.querySelector('${pane}')`), false, `a narrow window showing another pane opens no draft (${where})`);
        }
        send('s1', live, beside.at(-1));
        liveFinish('s1', 'stopped');
        await waitFor(`!document.querySelector('${draftTab}') && !document.querySelector('${pane}')`);
        assert.ok(await js("!!document.querySelector('.chat-computer-pane')"), `the Computer pane is still open (${where})`);
        assert.ok(await composerFocused(), `focus stayed in the composer (${where})`);
        await js("import('/static/js/chatComputerPane.js').then(m => m.closeChatComputer(false))");
        await delay(150);

        assert.deepEqual(errors.slice(failures), [], `no console errors (${where})`);
        console.log(`PASS makes stream ${where}`);
      }
    }
  } finally {
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
  return shots;
}

module.exports = { run };
