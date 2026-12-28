// "Kairos working on files" (2.4.0 Chats, approved by David 2026-12-17; Designs/Chats spec and "Working on files"
// boards, items 1-4). Files: static/js/chatTurnCard.js, chatWorkingFiles.js, chatFileMarks.js, chatWorkingFilesModel.js,
// static/css/chat-working-files.css, and their hooks in chatWorkspacePane.js, views/chat.js and chatStream.js. Run with
// `ui-smoke.cjs --working-files-only`; the rules alone are scripts/test_chat_working_files.cjs.
//
// A chat ("wf1", the boards' "Orbit launch page") and its workspace (orbit-launch: twelve files in three areas) stand in
// for the server while demoState.workingFiles is set; the turn is the server's (the live feed's started, tool steps,
// file_status and workspace_changed packets), so nothing here pretends to be the page.
//   off         all four host features off: no card, the file cards as before, no Following, no marks, no note bar.
//   1A card     under the live reply: the code icon and what Kairos is doing, the time, "12 files · 3 areas", "+57 −6",
//               one bar per area in gold, sage and blue by file count, "Now editing / Ring.jsx" with the pen; under it
//               "Review 2 files" and "1 failed check · 2 passed"; a saved reply finds its own turn ("Changed 3 files").
//               The file cards are hidden while the card shows.
//   This turn   pressing the card opens Changes on This turn: the This turn / Not committed switch, All 12 / Review 2 /
//               Failed 1, the turn's line and mini bar, Components open with three files and "4 more", Styles and Tests
//               folded, the running check's card; the filters narrow the list; Not committed is today's view under the switch.
//   2 Following on while the turn runs: Code opens the file Kairos writes (Ring.jsx), the switch reads Following in gold;
//               picking another file pauses it by itself (Paused, "Following paused" said once, the chip "Kairos is on
//               Ring.jsx" with Follow again); Follow again goes back; the switch pauses with no chip; the turn's end hides it.
//   3A marks    at the end of each tree row (fail, pen, ring, tick, dot), after the tab's name, and in the foot line in words.
//   4A notes    select lines 5-6, N opens the card under them (lines tinted gold, "Hero.jsx · lines 5–6", "Pinned to …",
//               Esc to close); Escape closes it first; Add to notes makes "1 note", a second makes "2 notes"; the notes card
//               lists them ("1 of 2"), "Nothing goes until you send"; Kairos writes to Hero.jsx and the "Hero.jsx changed"
//               card offers Compare, Keep on <rev> and Move to 7–8 (never a guess: no Move when the lines are gone); Move
//               re-pins the note; Send sends the notes as one message and the button leaves.
//   narrow      at 900 px (the Workspace as an overlay card) the switch keeps only its dot and the notes card fills the card.
//   pictures    Night and Parchment at 1440 × 900, as the boards: turn-open, follow-on, follow-off, note, queue, conflict.
//               To WORKING_FILES_SHOTS (default data/ui-review/working-files).
const assert = require('node:assert/strict');
const goldText = require('./gold-text.cjs');
const fs = require('node:fs');
const path = require('node:path');

const T = 1_790_000_000;
const SID = 'wf1';
const REV = { hero: 'a18c3f9e2b', hero2: 'b19d4e0f3c', ring: 'c20e5f1a4d' };
const HERO = ['export function Hero() {', '  return (', '    <section className="hero">', '      <Kip />',
  '      <h1 className="hero-title up">Orbit, on one page</h1>', '      <Ring size={320} />', '      <p className="lede">Launch day, on one page.</p>',
  '      <a className="cta" href="#start">Get started</a>', '    </section>', '  );', '}', ''].join('\n');
// The same file after Kairos wrote two lines above the noted ones: lines 5-6 are now 7-8.
const HERO2 = ['export function Hero() {', '  return (', '    <section className="hero">', '      <Kip />', '      <Badge>New</Badge>', '      <Spacer />',
  '      <h1 className="hero-title up">Orbit, on one page</h1>', '      <Ring size={320} />', '      <p className="lede">Launch day, on one page.</p>',
  '      <a className="cta" href="#start">Get started</a>', '    </section>', '  );', '}', ''].join('\n');
const RING = ['import { useEffect, useRef } from "react";', '', 'export function Ring({ size }) {', '  const ref = useRef(null);',
  ...Array.from({ length: 40 }, (_, i) => `  // step ${i + 1}: keep the ring centred under the title`), '  return <svg ref={ref} width={size} height={size} />;', '}', ''].join('\n');
const FILES = {
  'src/Hero.jsx': { area: 'components', added: 6, removed: 4 }, 'src/components/Ring.jsx': { area: 'components', added: 48, removed: 0 },
  'src/components/Button.jsx': { area: 'components', added: 2, removed: 1 }, 'src/App.jsx': { area: 'components', added: 1, removed: 1 },
  'src/components/Nav.jsx': { area: 'components', added: 0, removed: 0 }, 'src/components/Footer.jsx': { area: 'components', added: 0, removed: 0 },
  'src/components/Kip.jsx': { area: 'components', added: 0, removed: 0 }, 'src/tokens.css': { area: 'styles', added: 0, removed: 0, via_shell: true },
  'styles/hero.css': { area: 'styles', added: 0, removed: 0 }, 'styles/ring.css': { area: 'styles', added: 0, removed: 0 },
  'tests/hero.test.jsx': { area: 'tests', added: 0, removed: 0 }, 'tests/ring.test.jsx': { area: 'tests', added: 0, removed: 0 },
};
const content = (state, p) => p === 'src/Hero.jsx' ? (state.wfHeroMoved ? HERO2 : HERO) : p === 'src/components/Ring.jsx' ? RING : `// ${p}\nexport {};\n`;
const blob = (state, p) => p === 'src/Hero.jsx' ? (state.wfHeroMoved ? REV.hero2 : REV.hero) : p === 'src/components/Ring.jsx' ? REV.ring : 'd0d0d0d0d0';
const AREAS = [{ area: 'components', files: 7 }, { area: 'styles', files: 3 }, { area: 'tests', files: 2 }];
const turnFiles = () => Object.entries(FILES).map(([p, f]) => ({ path: p, status: 'modified', added: f.added, removed: f.removed, area: f.area, binary: false, too_large: false, ...(f.via_shell ? { via_shell: true } : {}) }));

let api = null;
function backend({ state, liveRuns, liveBroadcast }) {
  api = { liveRuns, liveBroadcast };
  const chat = () => ({ id: SID, title: 'Orbit launch page', model_endpoint_id: 'm1', created_at: T, updated_at: T + 60, permission_mode: 'base', messages: [
    ...(state.wfBefore || []),   // desktop-states-checks.cjs: a longer history to scroll up through
    { role: 'user', content: 'Tighten the footer and the nav.', ts: T },
    { role: 'assistant', content: 'Done: the nav and the footer are 8 px tighter, and the kip moved with them.', ts: T + 50, run_id: 'rwf0', work: { seconds: 46, answer_from: 0, more: 0, steps: [
      { name: 'Edit', kind: 'edit', target: 'src/components/Nav.jsx', ok: true, seconds: 0.3, at: T + 4 },
      { name: 'Edit', kind: 'edit', target: 'src/components/Footer.jsx', ok: true, seconds: 0.3, at: T + 5 },
      { name: 'Edit', kind: 'edit', target: 'src/components/Kip.jsx', ok: true, seconds: 0.3, at: T + 6 }] } },
    ...(state.wfSent || [])] });
  const tree = folder => {
    const prefix = folder ? folder + '/' : '', seen = new Map();
    for (const name of [...Object.keys(FILES), 'package.json']) {
      if (!name.startsWith(prefix)) continue;
      const rest = name.slice(prefix.length), head = rest.split('/')[0], dir = rest.includes('/');
      if (!seen.has(prefix + head)) seen.set(prefix + head, { name: head, path: prefix + head, directory: dir, size: dir ? null : 40, changed: name === 'package.json' ? null : 'modified' });
    }
    return { root: 'orbit', path: folder, entries: [...seen.values()].sort((a, b) => (b.directory - a.directory) || a.name.localeCompare(b.name)), truncated: false };
  };
  const all = () => ({ root: { id: 'orbit', kind: 'folder', label: 'orbit-launch', path: 'C:/Users/you/orbit-launch' }, outside: [], running: !!state.wfRunning, truncated: false,
    turns: [{ id: 'cp13', created: T + 4, finished: T + 50, running: false, files: ['src/components/Nav.jsx', 'src/components/Footer.jsx', 'src/components/Kip.jsx'].map(p => ({ path: p, status: 'modified', added: 2, removed: 1, binary: false, too_large: false, patch: '', hunks: [] })) }],
    files: turnFiles().map(f => ({ ...f, turns: 1, last_changed: T, live: false })), totals: { files: 12, added: 57, removed: 6 } });
  const turn = id => id === 'cp13'
    ? { found: true, turn: { id: 'cp13', running: false, files: ['Nav', 'Footer', 'Kip'].map(n => ({ path: `src/components/${n}.jsx`, status: 'modified', added: 2, removed: 1, area: 'components' })) },
      areas: [{ area: 'components', files: 3 }], totals: { files: 3, added: 6, removed: 3 } }
    : { found: true, turn: { id: 'cp14', running: id === 'running' && !!state.wfRunning, files: turnFiles() }, areas: AREAS, totals: { files: 12, added: 57, removed: 6 } };
  const read = async req => { let body = ''; for await (const chunk of req) body += chunk; try { return JSON.parse(body || '{}'); } catch { return {}; } };
  const anchor = ({ path: p, start, end }) => {
    const lines = content(state, p).split('\n');
    return { path: p, base: blob(state, p), start, end, selected: lines.slice(start - 1, end), before: lines.slice(Math.max(0, start - 4), start - 1), after: lines.slice(end, end + 3), digest: 'x' };
  };
  return {
    serve(url, req, res) {
      if (!state.workingFiles) return false;
      const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
      if (url.pathname === `/api/sessions/${SID}` && req.method === 'GET') return json(chat());
      if (url.pathname === `/api/sessions/${SID}/family`) return json({ parent: null, self: null, workspace: { show: true, why: ['folder', 'files'], made: 0 } });
      const m = url.pathname.match(new RegExp(`^/api/sessions/${SID}/workspace/(.+)$`));
      if (!m) return false;
      const what = m[1], p = url.searchParams.get('path') || '';
      if (what === 'working-files') { state.wfReads = (state.wfReads || 0) + 1; return json(state.wfOn ? { turn_card: true, following: true, file_marks: true, line_notes: true } : { turn_card: false, following: false, file_marks: false, line_notes: false }); }
      if (what === 'desktop-states') return json({ peek: !!state.dsPeek, fill_window: !!state.dsFill });   // desktop-states-checks.cjs
      if (what === 'roots') return json({ roots: [{ id: 'orbit', kind: 'folder', label: 'orbit-launch', path: 'C:/Users/you/orbit-launch', start: '', branch: 'main', changed: 12 }], changed: 12, can_pin: false });
      if (what === 'tree') return json(tree(p));
      if (what === 'locate') return json(FILES[p] ? { root: 'orbit', path: p } : { root: 'orbit', path: Object.keys(FILES).find(n => n.endsWith('/' + p)) || p });
      if (what === 'file') {
        const text = content(state, p), f = FILES[p];
        return json({ root: 'orbit', path: p, name: p.split('/').pop(), size: text.length, mtime: '1', language: 'jsx', content: text, binary: false, too_large: false, base: blob(state, p),
          lines: text.split('\n').length - 1, ...(f ? { changed: 'modified', added_lines: p === 'src/Hero.jsx' ? (state.wfHeroMoved ? [5, 6, 7] : [5]) : [], removed_lines: p === 'src/Hero.jsx' && !state.wfHeroMoved ? [{ at: 5, text: '      <h1 className="hero-title">Orbit</h1>' }] : [] } : {}) });
      }
      if (what === 'changes') return json(url.searchParams.get('turn') ? turn(url.searchParams.get('turn')) : all());
      if (what === 'file-status') return json({ turnId: state.wfTurnId || null, running: !!state.wfRunning, seq: 0, files: [] });
      if (what === 'repo' || what.startsWith('repo/')) { res.statusCode = 404; return json({ detail: 'Not Found' }); }
      if (what === 'comments/anchor' && req.method === 'POST') { read(req).then(body => { (state.wfAnchors ||= []).push(body); json(anchor(body)); }); return true; }
      if (what === 'comments/check' && req.method === 'POST') {
        read(req).then(body => json({ results: (body.anchors || []).map(a => {
          if (a.path !== 'src/Hero.jsx' || a.base === blob(state, a.path)) return { status: 'same' };
          if (state.wfHeroGone) return { status: 'changed', reason: 'The lines are not in the file any more.' };
          const lines = content(state, a.path).split('\n'), at = lines.indexOf(a.selected[0]);
          return at >= 0 ? { status: 'moved', start: at + 1, end: at + a.selected.length } : { status: 'changed', reason: 'gone' };
        }) }));
        return true;
      }
      return false;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root, writes }) => {
  const folder = process.env.WORKING_FILES_SHOTS || path.join(root, 'data', 'ui-review', 'working-files');
  fs.mkdirSync(folder, { recursive: true });
  const shots = [];
  const q = s => JSON.stringify(s);
  const capture = async name => { await delay(450); await goldText(js, name); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); shots.push(name); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(300); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  // Each board in both looks; the state on screen does not change between the two.
  const shotBoth = async name => { await capture(`Night-${name}`); await setTheme('default'); await capture(`Parchment-${name}`); await setTheme('night'); };
  const P = '.chat-workspace-pane';
  const click = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) throw Error('Nothing at ' + ${q(sel)}); n.click(); return true; })()`);
  const press = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) throw Error('Nothing at ' + ${q(sel)}); const r = n.getBoundingClientRect(), o = { bubbles: true, cancelable: true, composed: true, clientX: r.x + 4, clientY: r.y + 4, pointerId: 1, isPrimary: true };
    n.dispatchEvent(new PointerEvent('pointerdown', o)); n.dispatchEvent(new MouseEvent('mousedown', o)); n.dispatchEvent(new PointerEvent('pointerup', o)); n.dispatchEvent(new MouseEvent('mouseup', o)); n.click(); return true; })()`);
  const key = async (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await delay(120);
  };
  const colour = expr => js(`(() => { const n = document.createElement('i'); n.style.color = ${q(expr)}; document.body.append(n); const c = getComputedStyle(n).color; n.remove(); return c; })()`);
  const box = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) return null; const r = n.getBoundingClientRect(), s = getComputedStyle(n); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, radius: s.borderTopLeftRadius, border: s.borderTopColor, bg: s.backgroundColor, color: s.color, font: s.fontSize + ' ' + s.fontWeight, shown: !!n.getClientRects().length && s.visibility !== 'hidden' }; })()`);
  const text = sel => js(`document.querySelector(${q(sel)})?.textContent.trim() ?? null`);
  const texts = sel => js(`[...document.querySelectorAll(${q(sel)})].filter(n => n.getClientRects().length).map(n => n.textContent.trim())`);
  const shown = sel => js(`(() => { const n = document.querySelector(${q(sel)}); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0; })()`);
  const say = () => js(`document.querySelector('${P} .wf-sr')?.textContent || ''`);

  // The live turn, as services/chat_live.py sends it.
  let seq = 0;
  const run = () => api.liveRuns[SID];
  const step = value => { const r = run(); r.toolSteps.push(value); r.revision++; api.liveBroadcast({ type: 'tool_step', sessionId: SID, turnId: r.turnId, revision: r.revision, value }); };
  const status = (files, extra = {}) => api.liveBroadcast({ type: 'file_status', sessionId: SID, turnId: run().turnId, seq: ++seq, files, closed: [], reveal: null, ...extra });
  const wrote = (paths, extra = {}) => api.liveBroadcast({ type: 'workspace_changed', sessionId: SID, turnId: run().turnId, paths: paths.map(p => ({ root: 'orbit', path: p, revision: blob(demoState, p) })), outside: [], checkpoint: 'cp14', ...extra });
  const row = (p, s, extra = {}) => ({ key: `orbit:${p}`, root: 'orbit', path: p, name: p.split('/').pop(), status: s, call: 's1', check: null, ...extra });
  const begin = () => {
    demoState.wfRunning = true; demoState.wfTurnId = 'wf-14';
    api.liveRuns[SID] = { turnId: 'wf-14', sessionTitle: 'Orbit launch page', prompt: 'Raise the hero title and keep the ring centred.', text: '', startedAt: Date.now() / 1000 - 108,
      status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
    api.liveBroadcast({ type: 'started', sessionId: SID, run: structuredClone(run()) });
  };
  const finish = () => {
    const r = run(); demoState.wfRunning = false;
    Object.assign(r, { status: 'done' }); r.revision++;
    api.liveBroadcast({ type: 'update', sessionId: SID, turnId: r.turnId, revision: r.revision, changes: { status: 'done', stopping: false, permission: null, error: null } });
    api.liveBroadcast({ type: 'workspace_changed', sessionId: SID, turnId: r.turnId, paths: [], outside: [], finished: true });
  };
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' }); await delay(200);
    await navigate('chat', { sessionId: SID });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(SID)} && document.querySelectorAll('#chat-messages .msg').length >= 2`);
    await delay(400);
  };
  const reset = () => js("Promise.all([import('/static/js/chatWorkingFiles.js').then(m => m.forgetWorkingFeatures()), import('/static/js/chatTurnCard.js').then(m => m.forgetTurnHistory())]).then(() => true)");

  demoState.workingFiles = true;
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await setTheme('night');

    // -- off ------------------------------------------------------------------------------------------------------------
    demoState.wfOn = false; await reset();
    await openChat();
    await delay(800);
    assert.equal(await shown('.wf-turn-card'), false, 'off: no turn card');
    assert.equal(await shown('#chat-messages .msg.assistant .work-files'), true, 'off: the file cards as before');
    assert.equal(await js("document.querySelector('#chat-messages .msg.assistant')?.classList.contains('has-turn-card') || false"), false);

    // -- on: a saved reply finds its turn -------------------------------------------------------------------------------
    demoState.wfOn = true; await reset();
    await openChat();
    await waitFor("!!document.querySelector('#chat-messages .msg.assistant .wf-turn-card')", 6000);
    assert.equal(await text('#chat-messages .msg.assistant .wf-tc-title'), 'Changed 3 files', 'a saved reply: its own turn, by its time');
    assert.equal(await shown('#chat-messages .msg.assistant .work-files'), false, 'the file cards are hidden while the card shows');
    assert.equal(await text('#chat-messages .msg.assistant .wf-tc-time'), '46s');

    // -- 1A: the live card ----------------------------------------------------------------------------------------------
    begin();
    await waitFor("document.querySelectorAll('#chat-messages .msg.assistant').length >= 2");
    step({ phase: 'started', id: 's4', name: 'Bash', kind: 'terminal', summary: 'npm test -- hero', at: T + 71, text_at: 0 });
    step({ phase: 'finished', id: 's4', name: 'Bash', ok: false, seconds: 3, at: T + 72, output: 'wraps at 375 px' });
    step({ phase: 'started', id: 's6', name: 'Bash', kind: 'terminal', summary: 'the phone layout', at: T + 73, text_at: 0 });
    step({ phase: 'started', id: 's1', name: 'Edit', kind: 'edit', summary: 'src/components/Ring.jsx', at: T + 74, text_at: 0 });
    status([row('src/Hero.jsx', 'failed', { check: 's4' }), row('src/App.jsx', 'passed', { check: 's5' }), row('tests/hero.test.jsx', 'passed', { check: 's7' }),
      row('src/components/Button.jsx', 'checking', { check: 's6' }), row('src/tokens.css', 'saved'), row('src/components/Ring.jsx', 'writing')]);
    wrote(['src/components/Ring.jsx']);
    const live = '#chat-messages .msg.assistant:last-of-type';
    await waitFor(`!!document.querySelector('${live} .wf-turn-card') && document.querySelector('${live} .wf-tc-strong')?.textContent === '12 files'`, 8000);
    await delay(300);
    const card = await js(`(() => { const c = document.querySelector('${live} .wf-turn-card'), q = s => c.querySelector(s);
      return { title: q('.wf-tc-title').textContent, strong: [...c.querySelectorAll('.wf-tc-strong')].map(n => n.textContent), lines: [...c.querySelectorAll('.wf-tc-faint')].map(n => n.textContent),
        bars: [...c.querySelectorAll('.wf-tc-bar .wf-bar-part')].map(n => ({ tone: n.className.match(/tone-(\\w+)/)[1], w: n.getBoundingClientRect().width, h: n.getBoundingClientRect().height })),
        now: q('.wf-tc-now')?.textContent, pen: !!q('.wf-tc-now .wf-mark.is-pen'), time: q('.wf-tc-time')?.textContent,
        review: c.parentElement.querySelector('.wf-tc-review')?.textContent, checks: c.parentElement.querySelector('.wf-tc-checks')?.textContent,
        files: getComputedStyle(c.closest('.msg').querySelector('.work-files-host')).display, radius: getComputedStyle(c).borderTopLeftRadius, w: c.getBoundingClientRect().width }; })()`);
    assert.match(card.title, /Ring\.jsx/, `the card says what Kairos is doing: ${card.title}`);
    assert.deepEqual(card.strong, ['12 files', '3 areas']);
    assert.ok(card.lines.includes('+57 −6'), JSON.stringify(card.lines));
    assert.deepEqual(card.bars.map(b => b.tone), ['gold', 'sage', 'blue'], 'one bar per area, in its colour');
    assert.ok(card.bars[0].w > card.bars[1].w * 1.8 && card.bars[1].w > card.bars[2].w, `by file count: ${JSON.stringify(card.bars)}`);
    assert.equal(card.bars[0].h, 6);
    assert.match(card.now, /^Now editing\/Ring\.jsx/); assert.ok(card.pen, 'the pen after the file being written');
    assert.match(card.time, /^1m \d\ds$/);
    assert.equal(card.review, 'Review 2 files');
    assert.equal(card.checks, '!1 failed check·2 passed', 'the red "!" then the checks');
    assert.equal(card.radius, '12px'); assert.ok(card.w <= 560);

    // -- 1A: This turn --------------------------------------------------------------------------------------------------
    await click(`${live} .wf-turn-card`);
    await waitFor(`!!document.querySelector('${P} .wf-turn .wf-area')`, 8000); await delay(300);
    const turnView = await js(`(() => { const v = document.querySelector('${P} .wf-turn');
      return { segs: [...v.querySelectorAll('.wf-seg')].map(s => [...s.querySelectorAll('.wf-seg-btn')].map(b => b.textContent + (b.getAttribute('aria-selected') === 'true' ? '*' : ''))),
        areas: [...v.querySelectorAll('.wf-area')].map(a => a.textContent + (a.classList.contains('is-open') ? '*' : '')),
        files: [...v.querySelectorAll('.wf-file')].map(f => f.querySelector('.wf-file-name').textContent + ':' + (f.querySelector('.wf-mark')?.dataset.status || '-')),
        more: v.querySelector('.wf-more')?.textContent, check: v.querySelector('.wf-check-name')?.textContent, line: v.querySelector('.wf-turn-line')?.textContent }; })()`);
    assert.deepEqual(turnView.segs, [['This turn*', 'Not committed'], ['All 12*', 'Review 2', 'Failed 1']]);
    assert.deepEqual(turnView.areas, ['Components7 files*', 'Styles3 files', 'Tests2 files']);
    assert.deepEqual(turnView.files, ['Hero.jsx:failed', 'Ring.jsx:writing', 'Button.jsx:checking']);
    assert.equal(turnView.more, '4 more');
    assert.equal(turnView.check, 'Checking: the phone layout');
    assert.match(turnView.line, /^Editing Ring\.jsx · 12 files · \+57 −6$/, `the turn's line: ${turnView.line}`);
    const areaRow = await box(`${P} .wf-area`), fileRow = await box(`${P} .wf-file`);
    assert.deepEqual([areaRow.h, fileRow.h, areaRow.radius], [40, 36, '12px'], 'rows as the board draws them');
    await shotBoth('turn-open');
    await click(`${P} .wf-seg-btn[data-id="failed"]`); await delay(200);
    assert.deepEqual(await texts(`${P} .wf-file-name`), ['Hero.jsx'], 'Failed: only the failed file');
    await click(`${P} .wf-seg-btn[data-id="review"]`); await delay(200);
    assert.deepEqual(await texts(`${P} .wf-file-name`), ['Hero.jsx', 'tokens.css'], 'Review: the failed file and the one a command wrote');
    await click(`${P} .wf-seg-btn[data-id="all"]`); await delay(200);
    await click(`${P} .wf-more`); await delay(200);
    assert.equal((await texts(`${P} .wf-file-name`)).length, 7, '"4 more" opens the rest');
    await click(`${P} .wf-seg-btn[data-id="committed"]`); await delay(400);
    assert.equal(await shown(`${P} .wf-turn-head.is-committed`), true, 'Not committed: today\'s view under the same switch');
    assert.equal(await shown(`${P} .wf-areas`), false);
    await click(`${P} .wf-seg-btn[data-id="turn"]`); await delay(300);

    // -- 2: Following, 3A: marks ----------------------------------------------------------------------------------------
    await js(`[...document.querySelectorAll('#chat-side-panel .cw-modes [data-id="code"]')].find(n => n.getClientRects().length).click()`);
    await delay(300);
    status([row('src/components/Ring.jsx', 'writing')], { reveal: { root: 'orbit', path: 'src/components/Ring.jsx' } });
    await waitFor(`document.querySelector('${P} .cw-filebar .cw-tab.on')?.textContent.includes('Ring.jsx')`, 6000);
    await waitFor(`!!document.querySelector('${P} .cw-editor .cm-content')`); await delay(300);
    const followOn = await js(`(() => { const b = document.querySelector('${P} .wf-follow'), s = getComputedStyle(b), d = getComputedStyle(b.querySelector('.wf-follow-dot'));
      return { shown: !b.hidden, pressed: b.getAttribute('aria-pressed'), text: b.textContent, h: b.getBoundingClientRect().height, border: s.borderTopColor, color: s.color, dot: d.backgroundColor,
        right: b.getBoundingClientRect().right, bar: document.querySelector('${P} .cw-filebar').getBoundingClientRect().right, chip: !document.querySelector('${P} .wf-chip').hidden }; })()`);
    assert.deepEqual([followOn.shown, followOn.pressed, followOn.text, followOn.h, followOn.chip], [true, 'true', 'Following', 30, false]);
    assert.equal(followOn.border, await colour('var(--rd-gold)'), 'Following: the gold border');
    assert.equal(followOn.dot, await colour('var(--rd-gold)'));
    assert.ok(followOn.bar - followOn.right <= 8, 'at the right end of the tab row');
    // Marks: the tree, the tab, the foot.
    await js(`(() => { for (const r of document.querySelectorAll('${P} .cw-row.is-folder[aria-expanded="false"]')) r.click(); return true; })()`); await delay(400);
    await js(`(() => { for (const r of document.querySelectorAll('${P} .cw-row.is-folder[aria-expanded="false"]')) r.click(); return true; })()`); await delay(400);
    const marks = await js(`Object.fromEntries([...document.querySelectorAll('${P} .cw-row.has-wf-mark')].map(r => [r.dataset.path, r.querySelector('.wf-mark').className.match(/is-(\\w+)/)[1]]))`);
    assert.deepEqual([marks['src/Hero.jsx'], marks['src/components/Ring.jsx'], marks['src/components/Button.jsx'], marks['src/App.jsx'], marks['src/tokens.css']], ['fail', 'pen', 'ring', 'tick', 'dot'], JSON.stringify(marks));
    assert.equal(await js(`document.querySelector('${P} .cw-row[data-path="src/Hero.jsx"]').getAttribute('aria-label')`), 'Hero.jsx, failed');
    assert.equal(await js(`!!document.querySelector('${P} .cw-filebar .cw-tab.on .wf-mark.is-pen')`), true, 'the tab: the mark after its name');
    await shotBoth('follow-on');
    // Picking another file pauses following by itself.
    await press(`${P} .cw-row[data-path="src/Hero.jsx"]`);
    await waitFor(`document.querySelector('${P} .cw-filebar .cw-tab.on')?.textContent.includes('Hero.jsx')`, 6000); await delay(400);
    const paused = await js(`(() => { const b = document.querySelector('${P} .wf-follow'), c = document.querySelector('${P} .wf-chip');
      return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), paused: b.classList.contains('is-paused'), chip: !c.hidden, chipText: c.textContent, h: c.getBoundingClientRect().height,
        cx: c.getBoundingClientRect().x + c.getBoundingClientRect().width / 2, view: (r => r.x + r.width / 2)(c.parentElement.getBoundingClientRect()) }; })()`);
    assert.deepEqual([paused.text, paused.pressed, paused.paused, paused.chip], ['Paused', 'false', true, true]);
    assert.equal(paused.chipText, 'Kairos is on Ring.jsxFollow again');
    assert.equal(paused.h, 38); assert.ok(Math.abs(paused.cx - paused.view) <= 1, 'the chip is centred on the editor');
    assert.equal(await say(), 'Following paused', 'said once');
    const footFits = await js(`(() => { const f = document.querySelector('${P} .wf-foot').getBoundingClientRect(), b = document.querySelector('${P} .cw-status-bar').getBoundingClientRect(); return f.right <= b.right + 0.5 && f.width > 0; })()`);
    assert.equal(footFits, true, 'the foot line keeps the state in view (the legend gives way)');
    assert.equal(await js(`document.querySelector('${P} .wf-foot')?.textContent`), '!Failed: npm test -- hero' + REV.hero.slice(0, 7), 'the foot line: the state in words and the revision');
    status([row('src/components/Ring.jsx', 'writing')]);
    await delay(300);
    assert.equal(await js(`document.querySelector('${P} .cw-filebar .cw-tab.on')?.textContent.includes('Hero.jsx')`), true, 'paused: a write does not take the editor');
    await shotBoth('follow-off');
    await click(`${P} .wf-chip-btn`);
    await waitFor(`document.querySelector('${P} .cw-filebar .cw-tab.on')?.textContent.includes('Ring.jsx')`, 6000);
    assert.equal(await js(`document.querySelector('${P} .wf-chip').hidden && !document.querySelector('${P} .wf-follow').classList.contains('is-paused')`), true, 'Follow again goes back');
    await click(`${P} .wf-follow`); await delay(200);
    assert.equal(await js(`document.querySelector('${P} .wf-follow').classList.contains('is-paused') && document.querySelector('${P} .wf-chip').hidden`), true, 'the switch pauses with no chip');

    // -- 4A: line notes -------------------------------------------------------------------------------------------------
    await press(`${P} .cw-row[data-path="src/Hero.jsx"]`);
    await waitFor(`document.querySelector('${P} .cw-filebar .cw-tab.on')?.textContent.includes('Hero.jsx') && document.querySelector('${P} .cw-editor .cm-content')?.textContent.includes('hero-title')`, 6000);
    assert.equal(await shown(`${P} .wf-notebar`), true, 'the note bar under the editor');
    assert.equal(await text(`${P} .wf-note-hint`), 'Select lines, then N');
    const select = (a, b) => js(`import('/static/js/vendor/forge-vendor.js').then(cm => { const view = cm.EditorView.findFromDOM(document.querySelector('${P} .cw-editor .cm-editor')), d = view.state.doc;
      view.dispatch({ selection: { anchor: d.line(${a}).from, head: d.line(${b}).to } }); view.focus(); return true; })`);
    await select(5, 6); win.focus(); win.webContents.focus(); await delay(150);
    await key('N');
    await waitFor(`!!document.querySelector('${P} .wf-note-card textarea')`, 6000); await delay(200);
    const noteCard = await js(`(() => { const c = document.querySelector('${P} .wf-note-card');
      return { where: c.querySelector('.wf-note-where').textContent, pin: c.querySelector('.wf-note-pin').textContent, esc: c.querySelector('.wf-note-esc').textContent,
        buttons: [...c.querySelectorAll('button')].map(b => b.textContent), focus: document.activeElement === c.querySelector('textarea'),
        tinted: [...document.querySelectorAll('${P} .cm-line.wf-note-line')].map(n => n.textContent.trim()), radius: getComputedStyle(c).borderTopLeftRadius,
        nothingTyped: !document.querySelector('${P} .cm-content').textContent.includes('Nexport') }; })()`);
    assert.deepEqual(noteCard, { where: 'Hero.jsx · lines 5–6', pin: `Pinned to ${REV.hero.slice(0, 7)}`, esc: 'Esc to close', buttons: ['Cancel', 'Add to notes'], focus: true,
      tinted: ['<h1 className="hero-title up">Orbit, on one page</h1>', '<Ring size={320} />'], radius: '12px', nothingTyped: true });
    await key('Escape'); await delay(200);
    assert.equal(await shown(`${P} .wf-note-card`), false, 'Escape closes the card first');
    assert.equal(await shown(P), true, 'and nothing else');
    await select(5, 6); await key('N');
    await waitFor(`!!document.querySelector('${P} .wf-note-card textarea')`, 6000);
    await js(`(() => { const t = document.querySelector('${P} .wf-note-card textarea'); t.value = 'Keep the two lines together on small screens.'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await delay(150);
    // Each number stands beside its own line, also below the card and when the note's box is drawn taller.
    const beside = () => js(`(() => { const lines = [...document.querySelectorAll('${P} .cm-content > .cm-line')].map(n => Math.round(n.getBoundingClientRect().top));
      const numbers = [...document.querySelectorAll('${P} .cm-lineNumbers .cm-gutterElement')].filter(n => n.textContent.trim() && getComputedStyle(n).visibility !== 'hidden').map(n => Math.round(n.getBoundingClientRect().top));
      return { lines, numbers }; })()`);
    for (const height of ['', '120px']) {
      await js(`document.querySelector('${P} .wf-note-card textarea').style.height = ${q(height)}, true`); await delay(300);
      const { lines, numbers } = await beside();
      assert.ok(lines.length > 8 && lines.length === numbers.length && lines.every((top, i) => Math.abs(top - numbers[i]) <= 1), `a line's number is beside it (note box ${height || 'as opened'}): ${JSON.stringify({ lines, numbers })}`);
    }
    await js(`document.querySelector('${P} .wf-note-card textarea').style.height = '', true`); await delay(200);
    assert.deepEqual(await js(`(t => [t === document.activeElement, t.value])(document.querySelector('${P} .wf-note-card textarea'))`), [true, 'Keep the two lines together on small screens.'], 'the note keeps its words and the focus while its box changes size');
    await shotBoth('note');
    await click(`${P} .wf-note-card .wf-btn.is-gold`); await delay(250);
    assert.equal(await text(`${P} .wf-notes-btn`), '1 note');
    await select(7, 7); await key('N');
    await waitFor(`!!document.querySelector('${P} .wf-note-card textarea')`, 6000);
    await js(`(() => { const t = document.querySelector('${P} .wf-note-card textarea'); t.value = 'Shorter: "Launch day."'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await key('Return', ['control']); await delay(250);
    assert.equal(await text(`${P} .wf-notes-btn`), '2 notes', 'Ctrl+Enter adds it');
    await click(`${P} .wf-notes-btn`); await waitFor(`!!document.querySelector('${P} .wf-pop .wf-send')`); await delay(200);
    const queue = await js(`(() => { const c = document.querySelector('${P} .wf-pop');
      return { title: c.querySelector('.wf-pop-title').textContent, boxes: [...c.querySelectorAll('.wf-note-box')].map(b => [b.querySelector('.wf-note-box-file').textContent, b.querySelector('.wf-note-box-lines').textContent, b.querySelector('.wf-note-box-of').textContent]),
        quiet: c.querySelector('.wf-pop-quiet').textContent, send: c.querySelector('.wf-send').textContent, w: c.getBoundingClientRect().width }; })()`);
    assert.deepEqual(queue, { title: 'Notes for Kairos', boxes: [['Hero.jsx', '· 5–6', '1 of 2'], ['Hero.jsx', '· 7', '2 of 2']], quiet: 'Nothing goes until you send', send: 'Send 2 notes', w: 330 });
    await shotBoth('queue');
    // Kairos writes to Hero.jsx: the noted lines are now 7-8. Nothing moves by itself; the card asks.
    demoState.wfHeroMoved = true;
    status([row('src/Hero.jsx', 'saved', { revision: REV.hero2 })]);
    wrote(['src/Hero.jsx']);
    await waitFor(`document.querySelector('${P} .wf-pop.is-changed .wf-pop-title')?.textContent === 'Hero.jsx changed'`, 8000); await delay(300);
    const conflict = await js(`(() => { const c = document.querySelector('${P} .wf-pop.is-changed');
      return { buttons: [...c.querySelectorAll('.wf-pop-actions button')].map(b => b.textContent), revs: [...c.querySelectorAll('.wf-rev')].map(r => r.textContent), safe: c.querySelector('p.wf-pop-quiet').textContent }; })()`);
    assert.deepEqual(conflict.buttons, ['Compare', `Keep on ${REV.hero.slice(0, 7)}`, 'Move to 7–8']);
    assert.deepEqual(conflict.revs, [`Your linesRevision ${REV.hero.slice(0, 7)} · lines 5–6`, `The same text nowRevision ${REV.hero2.slice(0, 7)} · lines 7–8`]);
    assert.equal(conflict.safe, 'Your note is safe. Nothing has been sent.');
    await shotBoth('conflict');
    await click(`${P} .wf-pop.is-changed .wf-pop-actions .wf-btn:first-child`); await delay(150);
    assert.deepEqual(await texts(`${P} .wf-compare pre`), ['<h1 className="hero-title up">Orbit, on one page</h1>\n      <Ring size={320} />', '<h1 className="hero-title up">Orbit, on one page</h1>\n      <Ring size={320} />'].map(s => s.trim()), 'Compare: the lines then and now');
    const anchorsBefore = (demoState.wfAnchors || []).length;
    await click(`${P} .wf-pop.is-changed .wf-btn.is-gold`);
    await waitFor(`!document.querySelector('${P} .wf-pop')`, 6000);
    assert.deepEqual(demoState.wfAnchors.slice(anchorsBefore).map(a => [a.path, a.start, a.end]), [['src/Hero.jsx', 7, 8]], 'Move re-pins the note there');
    // The second note was on line 7 of the old file; its text is now on line 9: that one is asked about on Send.
    await click(`${P} .wf-notes-btn`); await waitFor(`!!document.querySelector('${P} .wf-pop .wf-send')`);
    await click(`${P} .wf-pop .wf-send`);
    await waitFor(`document.querySelector('${P} .wf-pop.is-changed .wf-pop-title')?.textContent === 'Hero.jsx changed'`, 8000);
    assert.deepEqual(await texts(`${P} .wf-pop.is-changed .wf-pop-actions button`), ['Compare', `Keep on ${REV.hero.slice(0, 7)}`, 'Move to 9'], 'Send checks every note first');
    // Never a guess: when the lines are gone, no Move.
    demoState.wfHeroGone = true;
    await click(`${P} .wf-pop-close`); await click(`${P} .wf-notes-btn`); await waitFor(`!!document.querySelector('${P} .wf-pop .wf-send')`);
    await click(`${P} .wf-pop .wf-send`);
    await waitFor(`!!document.querySelector('${P} .wf-pop.is-changed')`, 8000); await delay(200);
    assert.deepEqual(await texts(`${P} .wf-pop.is-changed .wf-pop-actions button`), ['Compare', `Keep on ${REV.hero.slice(0, 7)}`], 'the lines are gone: Compare and Keep only');
    await click(`${P} .wf-pop.is-changed .wf-pop-actions button:last-child`); await delay(200);
    assert.equal(await text(`${P} .wf-notes-btn`), '2 notes', 'Keep keeps the note, unsent');
    // The turn's end hides the switch and the chip.
    finish();
    await waitFor(`document.querySelector('${P} .wf-follow').hidden`, 6000);
    await waitFor("document.querySelector('#chat-send')?.dataset.mode !== 'stop'", 6000);
    assert.equal(await text(`${P} .wf-notes-btn`), '2 notes', 'the notes wait past the turn\'s end');
    // Send: one message, the notes leave.
    const sendFrom = writes.length;
    await click(`${P} .wf-notes-btn`); await waitFor(`!!document.querySelector('${P} .wf-pop .wf-send')`);
    await click(`${P} .wf-pop .wf-send`);
    await waitFor(`document.querySelector('${P} .wf-notes-btn').hidden`, 8000);
    const sent = writes.slice(sendFrom).filter(w => w.path === '/api/chat/live').map(w => JSON.parse(w.body));
    assert.equal(sent.length, 1, 'one message');
    assert.equal(sent[0].session_id, SID);
    assert.match(sent[0].message, /^2 notes on the code:\n\n1\. src\/Hero\.jsx, lines 7–8 \(revision b19d4e0\)\n {10}<h1 className="hero-title up">/);
    assert.match(sent[0].message, /2\. src\/Hero\.jsx, line 7 \(revision a18c3f9\)/);
    assert.equal(await js("document.querySelector('#chat-input')?.value || ''"), '', 'the prompt as it was');

    // -- narrow -----------------------------------------------------------------------------------------------------------
    begin();
    status([row('src/components/Ring.jsx', 'writing')], { reveal: { root: 'orbit', path: 'src/components/Ring.jsx' } });
    win.setContentSize(900, 900); await delay(700);
    await waitFor(`!document.querySelector('${P} .wf-follow').hidden`, 6000);
    const narrow = await js(`(() => { const b = document.querySelector('${P} .wf-follow'); return { word: getComputedStyle(b.querySelector('.wf-follow-word')).display, w: b.getBoundingClientRect().width, card: document.querySelector('${P}').getBoundingClientRect().width }; })()`);
    if (narrow.card <= 520) assert.equal(narrow.word, 'none', `a narrow Workspace: the switch keeps only its dot ${JSON.stringify(narrow)}`);
    assert.equal(narrow.word === 'none' || narrow.card > 520, true);
    finish(); if (api.liveRuns[SID]) delete api.liveRuns[SID];
    await capture('Night-narrow-900');
    console.log('Working on files pictures: ' + folder);
    console.log('  ' + shots.join(', '));
  } finally {
    // Leave the sample chat while its project still answers: its open file pane reads the folders again when they change.
    try { await navigate('home'); await delay(300); } catch { /* the page may be gone */ }
    for (const k of ['workingFiles', 'wfOn', 'wfRunning', 'wfTurnId', 'wfHeroMoved', 'wfHeroGone', 'wfAnchors', 'wfSent', 'wfReads']) delete demoState[k];
    if (api?.liveRuns[SID]) { delete api.liveRuns[SID]; api.liveBroadcast({ type: 'snapshot', runs: structuredClone(api.liveRuns) }); }
    try { await reset(); } catch { /* the page may be gone */ }
    try { await setTheme(startTheme); } catch { /* the page may be gone */ }
    win.setContentSize(1440, 900);
  }
};
module.exports.backend = backend;
/** The live feed this backend was given, for desktop-states-checks.cjs. */
module.exports.live = () => api;
