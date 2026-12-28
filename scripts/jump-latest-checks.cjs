// Jump to latest (approved by David 2026-12-17; "Designs\Scroll down\spec.md"): the one scroll-down control of every
// chat. Files: static/js/jumpLatest.js, static/css/jump-latest.css, and its place in views/chat.js, sideChat.js,
// botsTranscript.js (bot chats, rooms, Kip) and forgeTranscript.js (the Studio chat). Run with
// `ui-smoke.cjs --jump-latest-only`. Bot chats are checked in bots-chat-checks.cjs (--bots-chat-only).
//
// A saved chat ("jl1", 40 messages) stands in for the server while demoState.jumpLatest is set; replies are turns the
// server starts (the live feed's "started", chunks, "done"), so nothing here scrolls the reader by sending.
//   states      hidden at the bottom (out of the Tab order, not read); scrolled up more than 160 px: the arrow alone,
//               a 36 px square, 12 px corner, the sheet, the line border; working: faint dots (66 px); a reply
//               arriving: gold dots; finished while up: "1 new", "2 new" with a gold border and arrow; new and
//               another arriving: arrow, gold dots, "2 new". The screen-reader name of each, the count said once.
//   press       with new replies it lands on the start of the first new reply (nothing skipped) and the count clears;
//               the next press, with none, goes to the bottom and the control leaves.
//   count       clears on reaching the bottom by scrolling; a reply that finishes at the bottom does not count; the
//               Call ended card never counts, a reply said in a call does.
//   keys        End on the page jumps and hands focus to the prompt; End in the prompt only moves its caret;
//               Ctrl+End in the prompt jumps and still moves the caret; Enter on the focused control jumps and
//               focuses the prompt. The control is the stop right before the prompt bar (Shift+Tab from it), with the
//               2 px gold ring 2 px out.
//   motion      rises 6 px and fades in over 160 ms, fades out over 120 ms; smooth when near, straight there when
//               more than three screens away; reduced motion: no rise, no width easing, still dots, instant scroll.
//   place       centred on the prompt bar, 12 px above it; the same above the call bar in a call; the 72 px fade over
//               the bottom of the messages; the + menu and the call setup card draw over it.
//   surfaces    the side chat (its own control above its own prompt bar) and the Studio chat (above its prompt bar).
//   dropped     a reply whose packets went missing halfway (the connection dropped): the page reads what it missed
//               by id (/api/chat/live/items) and shows the whole reply once, in order; stopped meanwhile, it stays stopped.
//   pictures    Night and Parchment at 1440, 900, 600 and 380 px with "2 new", a reply arriving at 1440, a call at
//               1440 and 380, every state close up. To JUMP_LATEST_SHOTS (default data/ui-review/jump-latest).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = 1_790_000_000;
const PARA = [
  'Found it. The page waits for every review before it shows anything, so a product with many reviews stays blank for a second or more.',
  'I moved the reviews into their own request after the page draws, and kept a fixed height for the list so nothing jumps when they arrive.',
  'The star rating comes with the product itself now, so it is there from the first paint.',
];
const saved = (count = 40) => Array.from({ length: count }, (_, i) => i % 2
  ? { role: 'assistant', content: PARA.slice(0, 1 + (i % 3)).join('\n\n'), ts: T + i * 10 }
  : { role: 'user', content: ['The product page feels slow. Can you take a look?', 'Yes, that would be great.', 'Also keep the star rating visible while it loads.'][(i / 2) % 3], ts: T + i * 10 });

let api = null;   // the live feed's helpers, from ui-smoke.cjs
function backend({ state, liveRuns, liveBroadcast, liveChunk, liveFinish }) {
  api = { liveRuns, liveBroadcast, liveChunk, liveFinish };
  const chats = {
    jl1: () => ({ id: 'jl1', title: 'Orbit launch page', model_endpoint_id: 'm1', created_at: T, updated_at: T + 900, permission_mode: 'base',
      messages: [...saved(), ...(state.jumpLatestCallEnded ? [{ role: 'assistant', content: '**Call summary.** You asked why the product page was slow.', ts: T + 990, call_summary_id: 'jlcall',
        call_details: { transcript: '', latency: '', work: [], note: '', seconds: 252, lines: [] } }] : [])] }),
    jl2: () => ({ id: 'jl2', title: 'Launch notes', model_endpoint_id: 'm1', created_at: T, updated_at: T + 900, permission_mode: 'base', messages: saved(24) }),
  };
  return {
    serve(url, req, res) {
      if (!state.jumpLatest || req.method !== 'GET') return false;
      if (url.pathname === '/api/chat/live/items') {   // as services/chat_live.py items() answers, for a reply of one segment
        const run = liveRuns[url.searchParams.get('session_id')];
        if (!run?.items || run.turnId !== url.searchParams.get('turn_id')) return false;
        state.jumpLatestFills = (state.jumpLatestFills || 0) + 1;
        const { items: _named, toolSteps, toolEvents, ...own } = run;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ turnId: run.turnId, revision: run.revision, segment: 0, run: own,
          items: toolSteps.map((value, i) => ({ itemId: `${run.turnId}:step:${i}`, kind: 'tool_step', parentId: run.turnId, value })) })); return true;
      }
      const id = url.pathname.match(/^\/api\/sessions\/(jl[12])$/)?.[1];
      if (!id) return false;
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(chats[id]())); return true;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.JUMP_LATEST_SHOTS || path.join(root, 'data', 'ui-review', 'jump-latest');
  fs.mkdirSync(folder, { recursive: true });
  const shots = [];
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); shots.push(name); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const callMod = "import('/static/js/chatCall.js')";
  const B = '#chat-main > .jump-latest', S = '#chat-messages';
  let turn = 0;
  const startTurn = (id, prompt) => {
    api.liveRuns[id] = { turnId: `jl-${++turn}`, sessionTitle: 'Chat', prompt, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false,
      permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
    api.liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(api.liveRuns[id]) });
  };
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 20`);
    await delay(300);
  };
  // A reply the server writes while the reader is wherever they are: working, then arriving, then done.
  const reply = async (label, { hold = false } = {}) => {
    const before = await js(`document.querySelectorAll('${S} .msg.assistant').length`);
    startTurn('jl1', `Question ${label}`);
    await waitFor(`document.querySelectorAll('${S} .msg.assistant').length === ${before + 1}`);
    await js(`(() => { const n = [...document.querySelectorAll('${S} .msg.assistant')].at(-1); n.dataset.jlReply = ${q(label)}; return true; })()`);
    await waitFor(`document.querySelector(${q(B)}).dataset.dots === 'working' || document.querySelector(${q(B)}).dataset.shown === 'false'`);
    api.liveChunk('jl1', `Reply ${label}. ` + PARA.join('\n\n') + '\n\n' + PARA.join('\n\n'));
    await waitFor(`document.querySelector('[data-jl-reply=${q(label)}] .msg-body')?.textContent.includes('Reply ${label}.')`);
    if (hold) return;
    api.liveFinish('jl1');
    await waitFor(`document.querySelector('#chat-send').dataset.mode !== 'stop'`);
    await delay(100);
  };
  const distance = () => js(`(() => { const n = document.querySelector(${q(S)}); return n.scrollHeight - n.scrollTop - n.clientHeight; })()`);
  const scrollUp = async (by = 1400) => {
    await js(`(() => { const n = document.querySelector(${q(S)}); n.scrollTop = n.scrollHeight - n.clientHeight - ${by}; return true; })()`);
    try { await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'true'`); }
    catch (error) {
      const where = await js(`(() => { const n = document.querySelector(${q(S)}), b = document.querySelector(${q(B)}); return { top: n.scrollTop, h: n.scrollHeight, ch: n.clientHeight, away: n.scrollHeight - n.scrollTop - n.clientHeight, b: !!b, connected: b?.isConnected, host: b?.parentElement?.id, all: document.querySelectorAll('.jump-latest').length }; })()`);
      throw new Error(error.message + ' ' + JSON.stringify(where));
    }
    await delay(220);
  };
  const toBottom = async () => { await js(`(() => { const n = document.querySelector(${q(S)}); n.scrollTop = n.scrollHeight; return true; })()`); await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`); };
  const read = (sel = B) => js(`(() => {
    const b = document.querySelector(${q(sel)}), f = b.querySelector('.jump-latest-face'), cs = getComputedStyle(b), fs = getComputedStyle(f);
    const box = n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, top: r.top, bottom: r.bottom, cx: r.x + r.width / 2 }; };
    const dot = b.querySelector('.jump-latest-dots i');
    return { shown: b.dataset.shown, dots: b.dataset.dots, count: b.dataset.count, label: b.getAttribute('aria-label'), text: b.querySelector('.jump-latest-count').textContent,
      tab: b.tabIndex, visibility: cs.visibility, ariaHidden: b.getAttribute('aria-hidden'), face: box(f), button: box(b), radius: fs.borderTopLeftRadius,
      border: fs.borderTopColor, bg: fs.backgroundColor, arrow: getComputedStyle(b.querySelector('.jump-latest-arrow')).color,
      dotsShown: getComputedStyle(b.querySelector('.jump-latest-dots')).display !== 'none', dot: dot ? { bg: getComputedStyle(dot).backgroundColor, w: dot.getBoundingClientRect().width, anim: getComputedStyle(dot).animationName } : null,
      font: fs.fontSize + ' ' + getComputedStyle(b.querySelector('.jump-latest-count')).fontWeight, live: b.parentElement.querySelector('.jump-latest-live')?.textContent || '' };
  })()`);
  const colour = expr => js(`(() => { const n = document.createElement('i'); n.style.color = ${q(expr)}; document.querySelector(${q(B)}).append(n); const c = getComputedStyle(n).color; n.remove(); return c; })()`);
  const key = async (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    // A button is pressed on Enter's char event, as a real key sends it.
    if (keyCode.length === 1 || keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Return' ? '\r' : keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await delay(80);
  };
  const reduced = on => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: on ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] });
  const barBox = () => js("(() => { const r = document.querySelector('#chat-main .chat-input-bar').getBoundingClientRect(); return { top: r.top, cx: r.x + r.width / 2, w: r.width }; })()");

  try { win.webContents.debugger.attach('1.3'); } catch { /* attached by an earlier check */ }
  demoState.jumpLatest = true;
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await setTheme('night');
    await openChat('jl1');

    // -- states --------------------------------------------------------------------------------------------------
    let at = await read();
    assert.equal(at.shown, 'false', 'at the bottom the control is not shown');
    assert.deepEqual([at.visibility, at.tab, at.ariaHidden], ['hidden', -1, 'true'], 'hidden: out of the Tab order and not read');
    // The threshold is today's Chats one, 160 px.
    await js(`(() => { const n = document.querySelector(${q(S)}); n.scrollTop = n.scrollHeight - n.clientHeight - 150; return true; })()`); await delay(250);
    assert.equal((await read()).shown, 'false', '150 px up: still hidden');
    // The fade does not wait for the arrow: text behind the prompt bar never ends at a hard edge (David, 2026-12-24).
    for (const [up, fades] of [[0, false], [30, false], [60, true], [110, true], [150, true]]) {
      await js(`(() => { const n = document.querySelector(${q(S)}); n.scrollTop = n.scrollHeight - n.clientHeight - ${up}; return true; })()`); await delay(400);
      const soft = await js(`(() => { const n = document.querySelector(${q(S)}), r = n.getBoundingClientRect(), bar = document.querySelector('#chat-main .chat-input-bar').getBoundingClientRect(); return { fades: n.classList.contains('jl-fading'), full: getComputedStyle(n).getPropertyValue('--jl-fade').trim(), gap: Math.round(bar.top - (r.bottom - (parseFloat(n.style.getPropertyValue('--jl-fade-end')) || 0))) }; })()`);
      assert.deepEqual([soft.fades, soft.full, (await read()).shown], [fades, fades ? '1' : '0', 'false'], `${up} px up: ${JSON.stringify(soft)}`);
      if (fades) assert.ok(Math.abs(soft.gap) <= 1, `${up} px up: the fade ends at the prompt bar (${soft.gap})`);
    }
    await js(`(() => { const n = document.querySelector(${q(S)}); n.scrollTop = n.scrollHeight - n.clientHeight - 175; return true; })()`);
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'true'`);
    await scrollUp();
    at = await read();
    assert.deepEqual([at.visibility, at.tab, at.ariaHidden], ['visible', 0, null], 'shown: a real button in the Tab order');
    assert.deepEqual([at.face.w, at.face.h, at.radius], [36, 36, '12px'], `scrolled up, nothing new: a 36 px square with the 12 px corner: ${JSON.stringify(at.face)}`);
    assert.equal(at.button.h, 44, 'the touch target is 44 px'); assert.ok(at.button.w >= 44, 'and at least 44 wide');
    assert.equal(at.label, 'Jump to latest'); assert.equal(at.dotsShown, false); assert.equal(at.text, '');
    assert.equal(at.bg, await colour('var(--bg-panel-solid)'), 'the sheet background');
    assert.equal(at.border, await colour('rgba(var(--ink-rgb), .18)'), 'the line border');
    assert.equal(at.arrow, await colour('var(--text-dim)'), 'a dim arrow');
    assert.ok(await js(`document.querySelector('${B} svg path').getAttribute('d') === 'M12 5v14M6 13l6 6 6-6'`), 'a down arrow with a stem, not a caret');
    assert.equal(await js(`document.querySelector('${B} svg').getBoundingClientRect().width`), 16, 'a 16 px arrow');
    assert.equal(await js("document.querySelectorAll('.chat-jump, .bots-jump, .forge-jump').length"), 0, 'none of the old controls is left');

    // -- opened from Home, or from another chat -------------------------------------------------------------------------------------------
    // The prompt bar slides down from the middle of Home. Once it rests, the messages fade out at its top edge and not
    // where it was on the way, and both columns share one centre (the bar is 680 px, the messages 860). A short chat and a
    // long one, and again after the usage popover opened and closed. Found in F104's pictures, 2026-12-23.
    const settled = () => js(`(() => { const n = document.querySelector(${q(S)}), r = n.getBoundingClientRect(), bar = document.querySelector('#chat-main .chat-input-bar').getBoundingClientRect(), card = document.querySelector('#chat-main .chat-composer-dock > .bg-tasks'), top = card.hidden ? bar.top : card.getBoundingClientRect().top, m = n.querySelector(':scope > .msg').getBoundingClientRect();
      return { fading: n.classList.contains('jl-fading'), gap: Math.round(top - (r.bottom - (parseFloat(n.style.getPropertyValue('--jl-fade-end')) || 0))), centres: Math.round(bar.x + bar.width / 2 - m.x - m.width / 2), slides: document.querySelector('.chat-composer-dock').getAnimations().length }; })()`);
    // The slide is slowed here, so that the fade is always placed on the way and never by luck at its end.
    await js(`(() => { const animate = Element.prototype.animate; window.__jlAnimate = animate; window.__jlSlid = 0;
      Element.prototype.animate = function (frames, options) { const dock = this.matches('.chat-composer-dock'); if (dock) window.__jlSlid += 1; return animate.call(this, frames, dock ? { ...options, duration: 1200, easing: 'linear' } : options); }; return true; })()`);
    for (const [id, from] of [['s1', 'Home'], ['jl1', 'Home'], ['s1', 'another chat'], ['jl1', 'another chat']]) {
      if (from === 'Home') { await navigate('home'); await waitFor("!!document.querySelector('#chat-main.is-empty')"); }
      await delay(500);   // else the chat of the turn before is open
      await js('window.__jlSlid = 0; true');
      await navigate('chat', { sessionId: id }); await waitFor(`document.querySelector(${q(S)})?.dataset.sessionId === ${q(id)} && document.querySelectorAll('${S} > .msg').length > 1`);
      await js(`(() => { document.querySelector(${q(S)}).scrollTop = 0; return true; })()`);   // read from its top, while the bar still slides
      if (from === 'Home') { await waitFor(`document.querySelector(${q(S)}).classList.contains('jl-fading')`); assert.ok(await js("window.__jlSlid > 0 && document.querySelector('.chat-composer-dock').getAnimations().length > 0"), `${id}: the fade was placed on the way`); }
      await waitFor("!document.querySelector('.chat-composer-dock').getAnimations().length");
      // And when the bar grows or shrinks: several lines, a chip in it, a card above it (stand-ins of their size, in their own places).
      const typed = value => js(`(() => { const n = document.querySelector('#chat-input'); n.value = ${q(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      const chip = on => js(on ? "(() => { const c = document.createElement('div'); c.id = 'jl-chip'; c.style.cssText = 'height:44px;width:120px'; document.querySelector('#attach-strip').append(c); return true; })()" : "document.querySelector('#jl-chip').remove(); true");
      const above = on => js(`(() => { const h = document.querySelector('#chat-main .chat-composer-dock > .bg-tasks'); h.hidden = ${!on}; h.innerHTML = ${on} ? '<div style="height:120px"></div>' : ''; return true; })()`);
      const steps = { 'five lines': () => typed('one\ntwo\nthree\nfour\nfive'), 'one line again': () => typed(''), 'a chip': () => chip(true), 'the chip gone': () => chip(false), 'a card above': () => above(true), 'the card gone': () => above(false) };
      for (const step of ['opened', 'after the usage popover', ...Object.keys(steps)]) {
        if (steps[step]) await steps[step]();
        else if (step !== 'opened') {
          await js("document.querySelector('.chat-under .usage-ring').click()"); await waitFor("!document.querySelector('.usage-ring-pop').hidden");
          await js("document.querySelector('.chat-under .usage-ring').click()"); await waitFor("document.querySelector('.usage-ring-pop').hidden");
        }
        await delay(900);
        const rest = await settled(), where = `${id} from ${from}, ${step}: ${JSON.stringify(rest)}`;
        assert.equal(rest.slides, 0, where); assert.ok(rest.fading, `${where}: there is more below`);
        assert.ok(Math.abs(rest.gap) <= 1, `${where}: the chat reaches down to the prompt bar`); assert.ok(Math.abs(rest.centres) <= 1, `${where}: one centre`);
      }
    }
    await js('Element.prototype.animate = window.__jlAnimate; true');
    await openChat('jl1'); await scrollUp(); at = await read();

    // -- place -----------------------------------------------------------------------------------------------------
    let bar = await barBox();
    assert.ok(Math.abs(at.face.bottom - (bar.top - 12)) <= 1, `12 px above the prompt bar: face ${at.face.bottom}, bar ${bar.top}`);
    assert.ok(Math.abs(at.face.cx - bar.cx) <= 1, `centred on the prompt bar (the message column): ${at.face.cx} vs ${bar.cx}`);
    const fade = await js(`(() => { const f = document.querySelector('#chat-main > .jump-latest-fade'), r = f.getBoundingClientRect(); return { h: r.height, bottom: r.bottom, opacity: getComputedStyle(f).opacity, events: getComputedStyle(f).pointerEvents }; })()`);
    assert.equal(fade.h, 72, 'a 72 px fade'); assert.ok(Math.abs(fade.bottom - bar.top) <= 1, 'down to the prompt bar'); assert.equal(fade.opacity, '1'); assert.equal(fade.events, 'none');
    // The fade is a mask on the messages, never paint, so they fade into the page's own background (David, 2026-12-18).
    const masked = await js(`(() => { const f = document.querySelector('#chat-main > .jump-latest-fade'), m = document.querySelector('#chat-main .jl-fading'); return { paint: getComputedStyle(f).backgroundImage, masked: !!m && /gradient/.test(getComputedStyle(m).maskImage) }; })()`);
    assert.equal(masked.paint, 'none', 'the fade paints nothing'); assert.ok(masked.masked, 'the messages carry the fade as a mask');
    assert.equal(await js(`(() => { const b = document.querySelector(${q(B)}); const all = [...document.querySelectorAll('button, textarea, input, [tabindex]')].filter(n => n.tabIndex >= 0 && !n.disabled && n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden'); const next = all[all.indexOf(b) + 1]; return !!next && !!next.closest('.chat-composer-dock'); })()`), true, 'the next Tab stop after it is in the prompt bar');
    // Something stacked above the prompt bar (the background-tasks pill, here a stand-in of its size in its own slot):
    // the control rises to 12 px above it and never covers it (the overlap check found the two in one spot, 2026-12-17).
    await js(`(() => { const host = document.querySelector('#chat-main .chat-composer-dock > .bg-tasks'); host.hidden = false; host.dataset.jlKept = host.innerHTML;
      host.innerHTML = '<button type="button" class="bg-tasks-pill" style="min-height:44px">2 running in background</button>'; return true; })()`);
    await delay(300);
    {
      const pill = await js("(() => { const r = document.querySelector('#chat-main .bg-tasks-pill').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })()");
      const now = await read();
      assert.ok(Math.abs(now.face.bottom - (pill.top - 12)) <= 1, `with the pill showing: 12 px above it (${now.face.bottom} vs ${pill.top})`);
      assert.ok(now.button.bottom <= pill.top, `and its touch target clears the pill (${now.button.bottom} vs ${pill.top})`);
      assert.ok(Math.abs(now.face.cx - bar.cx) <= 1, 'still centred on the prompt bar');
      await shot('above-pill-night');
    }
    await js("(() => { const host = document.querySelector('#chat-main .chat-composer-dock > .bg-tasks'); host.innerHTML = host.dataset.jlKept || ''; delete host.dataset.jlKept; host.hidden = true; return true; })()");
    await delay(300);
    at = await read();
    assert.ok(Math.abs(at.face.bottom - (bar.top - 12)) <= 1, 'the pill gone: back to 12 px above the prompt bar');

    // -- working, arriving, new ----------------------------------------------------------------------------------
    const gold = await colour('var(--point)'), faint = await colour('var(--text-faint)');
    startTurn('jl1', 'Question A');
    await waitFor(`document.querySelector(${q(B)}).dataset.dots === 'working'`); await delay(250);
    at = await read();
    assert.deepEqual([at.label, at.dotsShown, at.dot.bg, at.dot.w], ['Jump to latest, working', true, faint, 4], `working: faint dots: ${JSON.stringify(at.dot)}`);
    assert.equal(at.face.w, 66, 'arrow and dots: 10 px left, 12 px right, 8 px between');
    assert.equal(at.dot.anim, 'jump-latest-wave', 'the dots wave');
    assert.equal(await js(`[...document.querySelectorAll('${B} .jump-latest-dots i')].map(n => getComputedStyle(n).animationDuration).join()`), '1.2s,1.2s,1.2s', 'about 1.2 s a round');
    await js(`(() => { const n = [...document.querySelectorAll('${S} .msg.assistant')].at(-1); n.dataset.jlReply = 'A'; return true; })()`);
    await shot('state-working-night');
    api.liveChunk('jl1', 'Reply A. ' + PARA.join('\n\n') + '\n\n' + PARA.join('\n\n'));
    await waitFor(`document.querySelector(${q(B)}).dataset.dots === 'streaming'`);
    at = await read();
    assert.deepEqual([at.label, at.dot.bg, at.count], ['Jump to latest, a reply is arriving', gold, '0'], 'a reply arriving: gold dots, nothing counted yet');
    assert.equal(at.live, '', 'streaming text is never announced');
    await shot('state-arriving-night');
    const topBefore = await js(`document.querySelector(${q(S)}).scrollTop`);
    api.liveFinish('jl1');
    await waitFor(`document.querySelector(${q(B)}).dataset.count === '1'`);
    await delay(200);
    at = await read();
    assert.equal(await js(`document.querySelector(${q(S)}).scrollTop`), topBefore, 'the reader stays where they were');
    assert.deepEqual([at.label, at.text, at.dots, at.border, at.arrow], ['Jump to latest, 1 new reply', '1 new', '', gold, await colour('var(--k-night-gold-hi)')], `finished while up: "1 new", gold border and arrow: ${JSON.stringify(at)}`);
    assert.equal(at.font, '13px 500', '13 px, medium');
    await waitFor(`document.querySelector('#chat-main > .jump-latest-live').textContent === '1 new reply'`);
    await reply('B', { hold: true });
    at = await read();
    assert.deepEqual([at.label, at.text, at.dot.bg], ['Jump to latest, 1 new reply, another is arriving', '1 new', gold], 'new and another arriving: arrow, gold dots, the count');
    await shot('state-new-arriving-night');
    api.liveFinish('jl1');
    await waitFor(`document.querySelector(${q(B)}).dataset.count === '2'`); await delay(200);
    at = await read();
    assert.deepEqual([at.label, at.text, at.dotsShown], ['Jump to latest, 2 new replies', '2 new', false], '"2 new"');
    await waitFor(`document.querySelector('#chat-main > .jump-latest-live').textContent === '2 new replies'`);
    await shot('state-new-night');

    // -- hover and focus ---------------------------------------------------------------------------------------------
    win.focus(); win.webContents.focus();
    const rest = (await read()).bg;
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(at.face.cx), y: Math.round(at.face.y + 18) }); await delay(250);
    at = await read();
    assert.notEqual(at.bg, rest, 'hover: one step lighter');
    assert.equal(at.bg, await colour('color-mix(in srgb, var(--text) 9%, var(--bg-panel-solid))'));
    assert.equal(at.arrow, await colour('var(--text)'), 'hover: the arrow in full ink');
    await shot('state-hover-night');
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 700, y: 200 }); await delay(200);
    // Shift+Tab from the first stop of the prompt bar lands on the control: it is the stop right before it.
    await js(`(() => { const b = document.querySelector(${q(B)}); const all = [...document.querySelectorAll('button, textarea, input, [tabindex]')].filter(n => n.tabIndex >= 0 && !n.disabled && n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden'); all[all.indexOf(b) + 1].focus(); return true; })()`);
    await key('Tab', ['shift']);
    assert.equal(await js(`document.activeElement === document.querySelector(${q(B)})`), true, 'Shift+Tab from the prompt bar reaches the control');
    const ring = await js(`(() => { const f = document.querySelector('${B} .jump-latest-face'), s = getComputedStyle(f); return [s.outlineStyle, s.outlineWidth, s.outlineOffset, s.outlineColor]; })()`);
    assert.deepEqual(ring, ['solid', '2px', '2px', gold], 'keyboard focus: a 2 px gold ring, 2 px out');
    await shot('state-focus-night');

    // -- press: the first new reply, then the bottom ------------------------------------------------------------------
    // Enter on the focused control is a keyboard press: it lands on the start of reply A and the prompt has focus.
    const firstTop = () => js(`(() => { const n = document.querySelector('[data-jl-reply="A"]'), s = document.querySelector(${q(S)}); return n.getBoundingClientRect().top - s.getBoundingClientRect().top; })()`);
    const head = await js("parseFloat(document.querySelector('#chat-main').style.getPropertyValue('--chat-head-h')) || 0");
    // What moved the list, for a failure message: every scroll position from the press on.
    const before = await js(`(() => { const s = document.querySelector(${q(S)}); window.__jlTrace = []; s.addEventListener('scroll', window.__jlOn = () => window.__jlTrace.push(Math.round(s.scrollTop))); return { top: Math.round(s.scrollTop), a: Math.round(s.scrollTop + document.querySelector('[data-jl-reply="A"]').getBoundingClientRect().top - s.getBoundingClientRect().top), h: s.scrollHeight, ch: s.clientHeight }; })()`);
    await key('Return');
    await waitFor(`document.querySelector(${q(B)}).dataset.count === '0'`);
    await delay(900);
    const landed = await firstTop();
    const after = await js(`(() => { const s = document.querySelector(${q(S)}); s.removeEventListener('scroll', window.__jlOn); return { top: Math.round(s.scrollTop), h: s.scrollHeight, trace: window.__jlTrace.slice(0, 12).concat(window.__jlTrace.slice(-4)), input: document.querySelector('#chat-input').value.length }; })()`);
    assert.ok(Math.abs(landed - (head + 16)) <= 3, `with new replies a press lands on the start of the first new reply (${landed} px from the top, header ${head}; before ${JSON.stringify(before)}, after ${JSON.stringify(after)})`);
    assert.ok(await js(`(() => { const a = document.querySelector('[data-jl-reply="A"]').getBoundingClientRect(), b = document.querySelector('[data-jl-reply="B"]').getBoundingClientRect(); return b.top > a.top; })()`), 'nothing was skipped: the reader is at A, the first new reply, with B after it');
    assert.equal(await js("document.activeElement === document.querySelector('#chat-input')"), true, 'a keyboard press hands focus to the prompt');
    at = await read();
    assert.deepEqual([at.shown, at.text, at.label], ['true', '', 'Jump to latest'], 'the count is cleared; the arrow stays while up');
    // A mouse press now, with none new, goes to the bottom, and the control leaves.
    await js(`document.querySelector(${q(B)}).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), true`);
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000);
    await delay(400);
    assert.ok(await distance() <= 2, 'with none new a press goes to the bottom');

    // -- the count clears at the bottom, by any means; at the bottom nothing counts -----------------------------------
    await scrollUp(); await reply('C');
    assert.equal((await read()).count, '1');
    await toBottom();
    assert.equal((await read()).count, '0', 'scrolled to the bottom: the count is gone');
    await reply('D');
    await delay(200);
    { const d = await distance(); assert.ok(d <= 100, `a reader at the bottom follows the reply (Chats' follow reach, 100 px): ${d}`); }
    assert.deepEqual([(await read()).shown, (await read()).count], ['false', '0'], 'at the bottom the control stays away and counts nothing');
    await scrollUp();
    assert.equal((await read()).count, '0', 'a reply that finished at the bottom never counts');

    // -- keys -----------------------------------------------------------------------------------------------------------
    win.focus(); win.webContents.focus();
    await js('document.activeElement?.blur?.(), true');
    await key('End');
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000); await delay(500);
    assert.ok(await distance() <= 2, 'End on the page jumps to the latest');
    assert.equal(await js("document.activeElement === document.querySelector('#chat-input')"), true, 'and hands focus to the prompt');
    await scrollUp();
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'Draft line one'; i.focus(); i.setSelectionRange(0, 0); return true; })()");
    await key('End');
    await delay(300);
    assert.equal((await read()).shown, 'true', 'End in the prompt does not jump');
    assert.equal(await js("document.querySelector('#chat-input').selectionStart"), 'Draft line one'.length, 'it moves the caret, as ever');
    await js("(() => { const i = document.querySelector('#chat-input'); i.setSelectionRange(0, 0); return true; })()");
    await key('End', ['control']);
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000); await delay(500);
    assert.ok(await distance() <= 2, 'Ctrl+End in the prompt jumps');
    assert.equal(await js("document.activeElement === document.querySelector('#chat-input') && document.querySelector('#chat-input').selectionStart === 'Draft line one'.length"), true, 'and the caret still goes to the end');
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");

    // -- motion -----------------------------------------------------------------------------------------------------------
    await scrollUp();
    assert.equal(await js(`getComputedStyle(document.querySelector(${q(B)})).transitionDuration`), '0.16s, 0.16s, 0s', 'appear: fade and rise over 160 ms');
    assert.equal(await js(`getComputedStyle(document.querySelector('${B} .jump-latest-face')).transitionDuration.split(', ')[0]`), '0.16s', 'width eases over 160 ms');
    await toBottom();
    const leaving = await js(`(() => { const s = getComputedStyle(document.querySelector(${q(B)})); return [s.transitionDuration, s.transform]; })()`);
    assert.equal(leaving[0], '0.12s, 0s, 0s', 'leave: a 120 ms fade');
    await delay(300);
    assert.ok(/, 6\)$/.test(await js(`getComputedStyle(document.querySelector(${q(B)})).transform`)), 'hidden, it waits 6 px low to rise from');
    // Near: a smooth glide. More than three screens away: straight there.
    await scrollUp(900);
    await js(`document.querySelector(${q(B)}).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), true`);
    assert.ok(await distance() > 100, 'near: the scroll glides');
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000);
    const screens = await js(`(() => { const n = document.querySelector(${q(S)}); return n.scrollHeight / n.clientHeight; })()`);
    assert.ok(screens > 5, `the chat is long enough to be far: ${screens} screens`);
    await js(`(() => { const n = document.querySelector(${q(S)}); n.scrollTop = 0; return true; })()`);
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'true'`);
    await js(`document.querySelector(${q(B)}).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), true`);
    assert.ok(await distance() <= 2, 'far: straight there');
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000);
    // Reduced motion.
    await reduced(true);
    try {
      await scrollUp(); startTurn('jl1', 'Question R');
      await waitFor(`document.querySelector(${q(B)}).dataset.dots === 'working'`); await delay(250);
      const still = await js(`(() => { const b = document.querySelector(${q(B)}); return { anim: [...b.querySelectorAll('.jump-latest-dots i')].map(n => getComputedStyle(n).animationName + ' ' + getComputedStyle(n).opacity), width: getComputedStyle(b.querySelector('.jump-latest-face')).transitionDuration, transform: getComputedStyle(b).transform }; })()`);
      assert.deepEqual(still.anim, ['none 0.45', 'none 0.75', 'none 1'], 'reduced motion: the dots stand still');
      assert.ok(still.width.split(', ').every(t => parseFloat(t) <= 0.001), `reduced motion: no width easing (the app's own rule makes it 0.01 ms): ${still.width}`);
      assert.ok(/, 0\)$/.test(still.transform), 'reduced motion: no rise');
      await shot('state-reduced-night');
      api.liveChunk('jl1', 'Reply R.'); api.liveFinish('jl1');
      await waitFor(`document.querySelector('#chat-send').dataset.mode !== 'stop'`);
      await scrollUp(900);
      await js(`document.querySelector(${q(B)}).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), true`);
      assert.ok(await distance() <= 2, 'reduced motion: the scroll is instant');
      await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000);
      await delay(150);
      assert.ok(/, 0\)$/.test(await js(`getComputedStyle(document.querySelector(${q(B)})).transform`)), 'reduced motion: hidden, it does not wait low either');
    } finally { await reduced(false); }

    // -- 99+ -------------------------------------------------------------------------------------------------------------
    // (the words are tested in test_jump_latest.cjs; here the drawn width holds the longest label)
    await scrollUp();
    await js(`(() => { const b = document.querySelector(${q(B)}); b.querySelector('.jump-latest-count').textContent = '99+ new'; b.classList.add('has-new', 'has-extra'); return true; })()`);
    await delay(250); await shot('state-99-night');
    await js(`(() => { const b = document.querySelector(${q(B)}); b.querySelector('.jump-latest-count').textContent = ''; b.classList.remove('has-new', 'has-extra'); return true; })()`);
    await toBottom();

    // -- a call: above the call bar, the same rules; the Call ended card never counts --------------------------------------
    demoState.chatCalls = true;
    await js(`${callMod}.then(m => (m._forgetFeatures(), true))`);
    await navigate('home'); await openChat('jl1');
    const SNAP = { active: true, starting: false, state: 'speaking', micMuted: false, voiceMuted: false, hearing: '', working: false, busy: true, callId: 'jlcall', startedAt: 0, error: '', revealed: false };
    await js(`${callMod}.then(m => { m.mountedChatCall().surface.update(${q(SNAP)}); return true; })`);
    await waitFor("!document.querySelector('#chat-main .chat-call-bar').hidden");
    await scrollUp();
    const callBar = await js("(() => { const r = document.querySelector('#chat-main .chat-call-bar').getBoundingClientRect(); return { top: r.top, cx: r.x + r.width / 2 }; })()");
    at = await read();
    assert.ok(Math.abs(at.face.bottom - (callBar.top - 12)) <= 1, `in a call: 12 px above the call bar (${at.face.bottom} vs ${callBar.top})`);
    assert.ok(Math.abs(at.face.cx - callBar.cx) <= 1, 'in a call: centred on it');
    await js(`document.dispatchEvent(new CustomEvent('kairos:chat-call-reply', { detail: { sessionId: 'jl1', text: 'Found it. The page waits for every review' } })), true`);
    await waitFor(`document.querySelector(${q(B)}).dataset.dots === 'streaming'`);
    await js(`document.dispatchEvent(new CustomEvent('kairos:call-line', { detail: { sessionId: 'jl1', callId: 'jlcall', message: { role: 'assistant', content: 'Found it. The page waits for every review before it shows anything.', ts: ${T + 980}, call_id: 'jlcall', call_line: true } } })), true`);
    await waitFor(`document.querySelector(${q(B)}).dataset.count === '1'`);
    assert.equal((await read()).label, 'Jump to latest, 1 new reply', 'a reply said in a call counts, by the same rules');
    // Keys in a call: Ctrl+End jumps, and focus stays where it was.
    await js("(() => { document.querySelector('#chat-main .chat-call-line').focus(); return true; })()");
    await key('End', ['control']);
    await waitFor(`document.querySelector(${q(B)}).dataset.shown === 'false'`, 4000);
    assert.equal(await js("document.activeElement === document.querySelector('#chat-main .chat-call-line')"), true, 'in a call focus stays put');
    // The reader scrolls away right after the press: the press's landing lets go of them.
    await scrollUp();
    demoState.jumpLatestCallEnded = true;
    await js(`document.dispatchEvent(new CustomEvent('kairos:chat-call-summary', { detail: { sessionId: 'jl1', record: { id: 'jlcall' } } })), true`);
    await waitFor("!!document.querySelector('#chat-messages .chat-call-ended')");
    await delay(200);
    assert.equal((await read()).count, '0', 'the Call ended card is not a reply: it never counts');
    await js(`${callMod}.then(m => { m.mountedChatCall().surface.update({}); return true; })`);
    demoState.jumpLatestCallEnded = false;

    // -- upward menus and the call setup card draw over it ---------------------------------------------------------------
    // Where they cross the control, what shows there is the menu, not the control. Checked at 380 px, where both do.
    win.setContentSize(380, 780); await delay(500);
    await navigate('home'); await openChat('jl1');
    await scrollUp(900);
    const over = sel => js(`(() => { const m = document.querySelector(${q(sel)}), f = document.querySelector('${B} .jump-latest-face'); if (!m || !m.getClientRects().length) return 'missing';
      const a = m.getBoundingClientRect(), b = f.getBoundingClientRect(); const x0 = Math.max(a.left, b.left), x1 = Math.min(a.right, b.right), y0 = Math.max(a.top, b.top), y1 = Math.min(a.bottom, b.bottom);
      if (x1 - x0 < 2 || y1 - y0 < 2) return 'apart'; const hit = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2); return m.contains(hit) ? 'over' : 'under: ' + (hit?.className || hit?.tagName); })()`);
    await js("document.querySelector('#overflow-plus-btn').click(), true");
    await waitFor("!document.querySelector('#overflow-menu').classList.contains('hidden')");
    await delay(300);
    const plus = await over('#overflow-menu');
    assert.ok(plus === 'over' || plus === 'apart', `the + menu draws over the control: ${plus}`);
    if (plus === 'over') await shot('menu-over-night-380');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true"); await delay(200);
    await js(`${callMod}.then(m => { m.mountedChatCall().surface.update(${q({ ...SNAP, active: false, busy: false, state: 'setup', callId: null, setup: { kind: 'mic-blocked', text: 'Kairos needs your microphone for calls. Allow it, then try again.' } })}); return true; })`);
    await waitFor("!!document.querySelector('.chat-call-setup') && document.querySelector('.chat-call-setup').getClientRects().length > 0");
    await delay(300);
    const setupOver = await over('.chat-call-setup');
    assert.equal(setupOver, 'over', `the call setup card draws over the control: ${setupOver}`);
    assert.equal((await read()).shown, 'true', 'the control does not move or hide for it');
    await shot('setup-over-night-380');
    await js(`${callMod}.then(m => { m.mountedChatCall().surface.update({}); return true; })`);
    delete demoState.chatCalls;
    await js(`${callMod}.then(m => (m._forgetFeatures(), true))`);

    // -- pictures: Night and Parchment at 1440, 900, 600 and 380 ---------------------------------------------------------
    for (const [mode, look] of [['night', 'Night'], ['default', 'Parchment']]) {
      await setTheme(mode);
      win.setContentSize(1440, 900); await delay(400);
      await navigate('home'); await openChat('jl1');
      await scrollUp(700); await reply(`${look} 1`); await reply(`${look} 2`);
      assert.equal((await read()).text, '2 new');
      for (const [w, h] of [[1440, 900], [900, 900], [600, 900], [380, 780]]) {
        win.setContentSize(w, h); await delay(600);
        await js(`(() => { const n = document.querySelector(${q(S)}); if (n.scrollHeight - n.scrollTop - n.clientHeight < 400) n.scrollTop = n.scrollHeight - n.clientHeight - 700; return true; })()`);
        await delay(300);
        at = await read(); bar = await barBox();
        assert.equal(at.text, '2 new', `${look} ${w}: the count holds across widths`);
        assert.ok(Math.abs(at.face.bottom - (bar.top - 12)) <= 1, `${look} ${w}: 12 px above the prompt bar`);
        assert.ok(Math.abs(at.face.cx - bar.cx) <= 1, `${look} ${w}: centred on it`);
        assert.equal(at.face.h, 36, `${look} ${w}: same size at every width`);
        await shot(`${look}-new-${w}`);
      }
      win.setContentSize(1440, 900); await delay(500);
      await reply(`${look} 3`, { hold: true });
      await shot(`${look}-stream-1440`);
      api.liveFinish('jl1'); await waitFor(`document.querySelector('#chat-send').dataset.mode !== 'stop'`);
      demoState.chatCalls = true; await js(`${callMod}.then(m => (m._forgetFeatures(), true))`);
      for (const [w, h] of [[1440, 900], [380, 780]]) {
        win.setContentSize(w, h); await delay(500);
        await js(`${callMod}.then(m => { m.mountedChatCall().surface.update(${q(SNAP)}); return true; })`);
        await waitFor("!document.querySelector('#chat-main .chat-call-bar').hidden");
        await js(`document.dispatchEvent(new CustomEvent('kairos:chat-call-reply', { detail: { sessionId: 'jl1', text: 'Done. The page shows up right away now.' } })), true`);
        await js(`(() => { const n = document.querySelector(${q(S)}); if (n.scrollHeight - n.scrollTop - n.clientHeight < 400) n.scrollTop = n.scrollHeight - n.clientHeight - 700; return true; })()`);
        await delay(400);
        const cb = await js("document.querySelector('#chat-main .chat-call-bar').getBoundingClientRect().top");
        at = await read();
        assert.ok(Math.abs(at.face.bottom - (cb - 12)) <= 1, `${look} ${w}: in a call, 12 px above the call bar`);
        await shot(`${look}-call-${w}`);
        await js(`${callMod}.then(m => { m.mountedChatCall().surface.update({}); return true; })`);
        await delay(200);
      }
      delete demoState.chatCalls; await js(`${callMod}.then(m => (m._forgetFeatures(), true))`);
      // Every state, close up, in this look.
      win.setContentSize(1440, 900); await delay(400);
      await toBottom().catch(() => {}); await scrollUp();
      await shot(`${look}-state-plain`);
    }
    await setTheme('night');

    // -- the side chat: its own control, above its own prompt bar ---------------------------------------------------------
    win.setContentSize(1440, 900); await delay(400);
    await navigate('home'); await openChat('jl1');
    await js("import('/static/js/sideChat.js').then(m => m.openSideChat('jl2')).then(() => true)");
    await waitFor("document.querySelectorAll('.side-chat .side-messages .msg').length > 10");
    await delay(300);
    const SB = '.side-chat .jump-latest', SS = '.side-chat .side-messages';
    await js(`(() => { const n = document.querySelector(${q(SS)}); n.scrollTop = n.scrollHeight - n.clientHeight - 800; return true; })()`);
    await waitFor(`document.querySelector(${q(SB)}).dataset.shown === 'true'`); await delay(250);
    const side = await js(`(() => { const f = document.querySelector('${SB} .jump-latest-face').getBoundingClientRect(), c = document.querySelector('.side-chat-composer').getBoundingClientRect(), m = document.querySelector(${q(SS)}).getBoundingClientRect();
      return { bottom: f.bottom, cx: f.x + f.width / 2, composer: c.top, mid: m.x + m.width / 2, w: f.width }; })()`);
    assert.ok(side.bottom <= side.composer - 12 + 1 && side.bottom >= side.composer - 12 - 16, `side chat: above its own prompt bar (${side.bottom} vs ${side.composer})`);
    assert.ok(Math.abs(side.cx - side.mid) <= 1, 'side chat: centred on its column');
    assert.equal(await js(`document.querySelector(${q(B)}).dataset.shown`), 'false', 'the main chat keeps its own');
    await shot('side-chat-night');
    await js(`document.querySelector(${q(SB)}).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), true`);
    await waitFor(`document.querySelector(${q(SB)}).dataset.shown === 'false'`, 4000);
    await js("import('/static/js/sideChat.js').then(m => m.closeSideChat()).then(() => true)");

    // -- the Studio chat: above its prompt bar, End from its page ---------------------------------------------------------
    const forge = demoState.forgeSessions?.fs1;
    const kept = forge ? forge.messages : null;
    if (forge) forge.messages = [...kept, ...saved(30).map(m => ({ ...m, ts: m.ts - T + Date.now() / 1000 - 400 }))];
    try {
      await navigate('forgeSession', { sessionId: 'fs1' });
      await waitFor("!!document.querySelector('.forge-transcript-scroll .jump-latest') && document.querySelectorAll('.forge-transcript .forge-turn').length > 10", 10000);
      await delay(500);
      const FB = '.forge-transcript-scroll .jump-latest', FS = '.forge-transcript';
      await js(`(() => { const n = document.querySelector(${q(FS)}); n.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); n.scrollTop = n.scrollHeight - n.clientHeight - 900; return true; })()`);
      await waitFor(`document.querySelector(${q(FB)}).dataset.shown === 'true'`); await delay(250);
      const studio = await js(`(() => { const f = document.querySelector('${FB} .jump-latest-face').getBoundingClientRect(), s = document.querySelector('.forge-transcript-scroll').getBoundingClientRect(), c = document.querySelector('.forge-transcript-composer').getBoundingClientRect();
        return { bottom: f.bottom, scroll: s.bottom, composer: c.top, h: f.height, cx: f.x + f.width / 2, mid: s.x + s.width / 2 }; })()`);
      assert.ok(Math.abs(studio.bottom - (studio.scroll - 12)) <= 1 && studio.bottom < studio.composer, `Studio chat: 12 px above the bottom of its transcript, over its prompt bar: ${JSON.stringify(studio)}`);
      assert.equal(studio.h, 36);
      await shot('studio-chat-night');
      win.focus(); win.webContents.focus();
      await js('document.activeElement?.blur?.(), true');
      await key('End');
      await waitFor(`document.querySelector(${q(FB)}).dataset.shown === 'false'`, 4000); await delay(400);
      assert.ok(await js(`(() => { const n = document.querySelector(${q(FS)}); return n.scrollHeight - n.scrollTop - n.clientHeight <= 2; })()`), 'Studio chat: End jumps to the latest');
      assert.equal(await js("document.activeElement?.classList.contains('forge-transcript-input')"), true, 'Studio chat: focus goes to its prompt');
    } finally { if (forge) forge.messages = kept; }

    // -- dropped: what a reply said while the connection was down comes back whole, once ----------------------------------
    await navigate('home'); await openChat('jl1');
    const last = `[...document.querySelectorAll('${S} .msg.assistant')].at(-1)`;
    const tell = (type, itemId, more) => { const run = api.liveRuns.jl1; run.revision++;
      if (more.chunk) run.text += more.chunk; if (type === 'tool_step') run.toolSteps.push(more.value); if (more.changes) Object.assign(run, more.changes);
      return { type, itemId: `${run.turnId}:${itemId}`, sessionId: 'jl1', turnId: run.turnId, revision: run.revision, ...more }; };
    const step = (id, phase) => ({ value: { id, name: 'Read', phase, args: { file_path: 'src/reviews.js' }, at: Date.now() / 1000, text_at: 0 } });
    const times = text => js(`(${last}?.textContent || '').split(${q(text)}).length - 1`);
    const drop = async label => {
      const before = await js(`document.querySelectorAll('${S} .msg.assistant').length`);
      startTurn('jl1', `Question ${label}`); api.liveRuns.jl1.items = true;
      await waitFor(`document.querySelectorAll('${S} .msg.assistant').length === ${before + 1}`);
      api.liveBroadcast(tell('chunk', 'text:0', { chunk: `Start ${label}. ` }));
      await waitFor(`${last}.textContent.includes('Start ${label}.')`);
      demoState.jumpLatestFills = 0;
      tell('chunk', 'text:0', { chunk: `Middle ${label}. ` });   // written on the server, never delivered
    };
    await drop('D1');
    tell('tool_step', 'step:0', step('d1', 'started')); tell('tool_step', 'step:1', step('d1', 'finished'));
    api.liveBroadcast(tell('chunk', 'text:0', { chunk: 'End D1.' }));
    await waitFor(`${last}.textContent.includes('End D1.')`);
    assert.equal(demoState.jumpLatestFills, 1, 'what was missed is read once');
    assert.deepEqual([await times('Start D1.'), await times('Middle D1.'), await times('End D1.')], [1, 1, 1], 'nothing is missing and nothing is there twice');
    assert.ok(await js(`/Start D1\\.\\s*Middle D1\\.\\s*End D1\\./.test(${last}.textContent)`), 'and it is in order');
    assert.equal(await js(`import('/static/js/chatStream.js').then(m => m.getInFlight('jl1').toolSteps.length)`), 2, 'the step it missed is there too');
    await shot('dropped-night');
    api.liveFinish('jl1');
    await waitFor(`document.querySelector('#chat-send').dataset.mode !== 'stop'`);
    assert.equal(await times('Middle D1.'), 1, 'still whole when it is done');
    await drop('D2');
    api.liveBroadcast(tell('update', 'turn', { changes: { status: 'stopped', stopping: false, permission: null, error: null } }));   // stopped while the connection was down
    await waitFor(`document.querySelector('#chat-send').dataset.mode !== 'stop'`);
    await delay(300);
    assert.notEqual(await js(`import('/static/js/chatStream.js').then(m => m.getInFlight('jl1')?.status || 'over')`), 'processing', 'a stopped reply is not started again');
    assert.equal(await times('Middle D2.'), 1, 'and shows what it had written');
    console.log('Jump to latest pictures: ' + folder);
    console.log('  ' + shots.join(', '));
  } finally {
    delete demoState.jumpLatest; delete demoState.jumpLatestFills; delete demoState.jumpLatestCallEnded; delete demoState.chatCalls;
    try { await reduced(false); } catch { /* the page may be gone */ }
    try { await js(`${callMod}.then(m => { m.mountedChatCall()?.surface.update({}); m._forgetFeatures(); return true; })`); } catch { /* the page may be gone */ }
    try { await setTheme(startTheme); } catch { /* the page may be gone */ }
    win.setContentSize(1440, 900);
  }
};
module.exports.backend = backend;
