// Switching, opening and closing window tabs, frame by frame (David, 2026-12-24: "the tab switching and adding a new tab
// animations are still super buggy and unsmooth"). Run alone with `ui-smoke.cjs --tab-motion-only`; --window-tabs-only
// runs it too. Long made-up chats and a slow server (demoState.slow), as a real one is.
// Letters typed right after a change of chat (typing-after-switch-checks.cjs, over seven minutes) are a run of their own, `ui-smoke.cjs
// --tab-typing-only`: together with it --window-tabs-only took longer than the 30 minutes the runner gives (2026-12-27).
//   TAB_MOTION_OUT=<file>      writes the numbers of every move
//   TAB_MOTION_FRAMES=<folder> saves pictures of the moves, to put side by side
//   TAB_MOTION_ONLY=<regex>    only the moves whose name fits, for a quick look while working; a real run has them all
//   TAB_MOTION_FILM=<folder>    every frame painted in those moves, one after the other, with a slow tab and a failed one
//   TAB_MOTION_START=<folder>   every frame painted while the window opens on a chat and on Home, to look at (no check reads it)
//   TAB_MOTION_PROFILE=<folder> what the page's script did in each move (.cpuprofile)
//   TAB_MOTION_REPORT=1        prints what is wrong and does not fail (for the numbers of an older build)
// Every frame of a move as it is drawn: read in a ResizeObserver, after the frame's own layout and the page's own observers and
// before it is painted. (Read in a task after the frame, a change that came between showed up as a frame nobody saw.)
//   empty      nothing of either page can be read: no content, a "Loading" line, or content under a quarter of its strength
//   over       something over the tabs: a chat's text under the bar before its top blur, the header's own name, or no tabs
//   blink      a button that both pages have (the chat list, the buttons at the right, the prompt) gone, faded or moved
//   dim        the tabs' names, x or the "+" faded or gone
//   cross      "+" inside a tab
//   wobble     a tab that stands still and is over half a pixel off its place, or that moves and is over a pixel off its curve or turns back
//   torn       the open tab's label and the notch set off on different frames
//   jump       a chat's lines, or Home's greeting, prompt and cards, somewhere else than where they stay, once they can be read
//   late       the new page can be read, and its buttons at the top are not all there or not in their places yet
//   apart      the notch and the "+" both move and do not land together (more than two frames between them)
//   undone     the move did not happen, or not as a movement: the tab, its outline, the page and the address at the end are not the ones asked for,
//              too few frames were read, an edge that goes over 4 px was in fewer than three places on its way, or no slide of the
//              tabs, no fade of the page or under three pictures of it were seen (test_tab_motion_faults.cjs: records that must fail)
// and, in a run of its own without any of that reading, the time between frames.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const A = 'a1a1a1a1a1a1', B = 'b2b2b2b2b2b2', C = 'c3c3c3c3c3c3', D = 'd4d4d4d4d4d4';
const T0 = 1_790_000_000;
const WORDS = [
  'The kiln log shows three firings this week. The second one ran forty degrees hot for an hour, which is why the glaze crawled on the wide bowls.',
  'I would keep the same schedule and only shorten the hold at the top. The clay body does not need it, and the blue breaks better with less heat.',
  'Two shelves are still free. If the small cups go in on Thursday, the whole order is done before the market opens on Saturday.',
];
const chat = (id, title, word, count) => ({ id, title, model_endpoint_id: 'm1', created_at: T0, updated_at: T0 + 900, permission_mode: 'base',
  messages: Array.from({ length: count }, (_, i) => i % 2
    ? { role: 'assistant', ts: T0 + i * 10, content: `## ${word} ${i}\n\n${WORDS[i % 3]}\n\n- ${WORDS[(i + 1) % 3]}\n- ${WORDS[(i + 2) % 3]}\n\n\`\`\`python\nfiring = {"cone": ${i}, "hold": 12}\nprint(firing)\n\`\`\`\n\n${WORDS[(i + 1) % 3]}` }
    : { role: 'user', ts: T0 + i * 10, content: `${word}: ${WORDS[i % 3]}` }) });
const NEW = 'd5d5d5d5d5d5';   // the chat a message sent from Home makes (tabMotion.makes: how long that takes)
const CHATS = { [A]: chat(A, 'Kiln schedule', 'Kiln', 80), [B]: chat(B, 'Market stall', 'Stall', 64), [C]: chat(C, 'Glaze tests', 'Glaze', 48), [D]: chat(D, 'Workshop plan', 'Plan', 56) };
// Whether a chat has a workspace: /family and /rail (asked while the Session Rail is open) say the same, as on the server.
const workspaceOf = state => id => !CHATS[id] ? undefined : id === D || id === state.tabMotion?.bare ? { show: false, why: [], made: 0 } : { show: true, why: ['folder'], made: 0 };
const hanging = [];   // the answers held back; not in demoState: a change there makes the harness drop what the page has read (ui-smoke.cjs js)
let live = null;   // the live feed's helpers, from ui-smoke.cjs
function backend({ state, ...feed }) {
  live = feed;
  // Answers that do not come until they are let go (tab-carry-checks.cjs own): which address, as a pattern.
  return { held: (url, req) => state.tabMotion?.hangs && req.method === 'GET' && new RegExp(state.tabMotion.hangs).test(url.pathname) ? new Promise(go => { hanging.push(go); }) : null,
  serve(url, req, res) {
    const [, id, family] = /^\/api\/sessions\/([a-d0-9]{12})(\/family)?$/.exec(url.pathname) || [];
    if (state.tabMotion?.upload && url.pathname === '/api/chat/attachments') {
      req.resume(); setTimeout(() => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: 'tm-file-' + Date.now(), filename: 'kiln.txt', size: 1200 })); }, state.tabMotion.upload); return true;
    }
    if (state.tabMotion?.lists?.[url.pathname] && req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(state.tabMotion.lists[url.pathname])); return true; }
    const picked = state.tabMotion?.lists && req.method === 'POST' && /^\/api\/sessions\/([a-d0-9]{12})\/model$/.exec(url.pathname)?.[1];   // what a pick saves with the chat, as the server does
    if (picked) { let body = ''; req.on('data', part => { body += part; }); req.on('end', () => { const said = JSON.parse(body); (state.tabMotion.picks ||= []).push(said); Object.assign(CHATS[picked], { model_endpoint_id: said.model_endpoint_id, model_override: said.model_override, model_effort: said.effort }); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ model_override: said.model_override, effort: said.effort })); }); return true; }
    if (state.tabMotion?.pictures && /^\/api\/chat\/images\/[a-d0-9]{12}\/late-/.test(url.pathname)) { setTimeout(() => { res.setHeader('Content-Type', 'image/svg+xml'); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="640"><rect width="900" height="640" fill="#b9a27a"/></svg>'); }, state.tabMotion.pictures); return true; }
    if (state.tabMotion && url.pathname === '/api/chat/live/taken') { if (state.tabMotion.fail) res.statusCode = state.tabMotion.fail; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ taken: (state.tabMotion.took || []).includes(url.searchParams.get('request_id')) })); return true; }
    const botChat = state.tabMotion?.as && req.method === 'GET' && /^\/api\/chat-bot\/chats\/([a-d0-9]{12})$/.exec(url.pathname)?.[1];   // who answers, asked beside the conversation
    if (botChat) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(state.tabMotion.as[botChat]?.body?.answerer || { session_id: botChat, can_change: true, bot: null, status: 'kairos' })); return true; }
    if (state.tabMotion?.speech && url.pathname === '/api/speech/status') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ engine_available: true, active_model: 'base', models: [] })); return true; }
    if (state.tabMotion?.background && url.pathname === `/api/chat/background/${A}`) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ items: state.tabMotion.background, notes: [] })); return true; }
    if (state.tabMotion?.makes !== undefined && req.method === 'POST' && ['/api/sessions', '/api/chat/live', '/api/chat/validate-attachments'].includes(url.pathname)) {
      const say = (value, after = 0) => setTimeout(() => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); }, after);
      let body = ''; req.on('data', part => { body += part; }); req.on('end', () => {
        const said = JSON.parse(body || '{}');
        if (url.pathname === '/api/sessions') { CHATS[NEW] = { ...chat(NEW, 'New chat', '', 0) }; say(CHATS[NEW], state.tabMotion.makes); return; }
        if (url.pathname !== '/api/chat/live') { say({ ok: true }, state.tabMotion.makes); return; }
        // Refused (AR300): `no`, the server says no; `drop`, the line breaks and nothing arrived; `lost`, it arrived and only the answer is lost;
        // `gate`, a tunnel says 502 and the message is taken a second later. The saved time is the server's, whose clock is five seconds behind.
        const refuse = state.tabMotion.refuse;
        if (refuse) {
          const tries = state.tabMotion.tries ||= [], first = !tries.includes(said.request_id); if (first) { tries.push(said.request_id); if (refuse === 'lost' || refuse === 'gate') setTimeout(() => { (state.tabMotion.took ||= []).push(said.request_id); CHATS[said.session_id].messages.push({ role: 'user', ts: Date.now() / 1000 - 5, content: said.message }); }, refuse === 'gate' ? 1000 + (state.tabMotion.refuseAfter || 0) : 0); }
          setTimeout(() => {
            if (refuse === 'gate') { res.statusCode = 502; res.setHeader('Content-Type', 'text/html'); res.end('<h1>Bad gateway</h1>'); return; }
            if (refuse !== 'no') { res.destroy(); return; }
            res.statusCode = 503; res.setHeader('Content-Type', 'application/json'); res.end('{"detail":"Kairos is restarting"}');
          }, first ? state.tabMotion.refuseAfter || 0 : 0); return;
        }
        const id = said.session_id; (state.tabMotion.bodies ||= []).push(said); (state.tabMotion.sent ||= []).push({ chat: id, words: said.message, files: said.attachment_ids?.length || 0 });
        CHATS[id]?.messages.push({ role: 'user', ts: Date.now() / 1000, content: said.message });   // now, as the real server: the page knows by it that the running turn's words are saved already
        const run = live.liveRuns[id] = { turnId: `tm-${id}`, sessionTitle: 'Chat', prompt: said.message, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
        const by = state.tabMotion.as?.[id]?.body?.answerer?.bot; if (by && said.answer_by !== 'kairos') run.answeredBy = { id: by.id, name: by.name, job: by.job };   // the server's word: the chat's bot, unless this one message is for Kairos
        live.liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(run) }); say({ turn_id: run.turnId });
      });
      return true;
    }
    if (state.tabMotion && req.method !== 'GET') (state.tabMotion.wrote ||= []).push(`${req.method} ${url.pathname}`);
    if (!state.tabMotion || req.method !== 'GET' || !CHATS[id]) return false;
    if (state.tabMotion.fail) { res.statusCode = state.tabMotion.fail; res.setHeader('Content-Type', 'application/json'); res.end('{"detail":"Not now"}'); return true; }
    const as = !family && state.tabMotion.as?.[id];   // the chat as something else: gone, a Forge session's, a bot's
    const answer = () => { if (as) res.statusCode = as.status || 200; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(family ? { parent: null, self: null, workspace: workspaceOf(state)(id), outputs: { designs: 0, makes: 0 } } : as ? { ...CHATS[id], ...as.body } : CHATS[id])); };
    if (!family && id === A && state.tabMotion.with) { res.setHeader('Content-Type', 'application/json'); setTimeout(() => res.end(JSON.stringify({ ...CHATS[A], ...state.tabMotion.with })), state.tabMotion.waits?.[id] ?? state.tabMotion.wait ?? 0); return true; }
    const wait = state.tabMotion.waits?.[id] ?? state.tabMotion.wait; if (wait) setTimeout(answer, wait); else answer();
    return true;
  } };
}

// The page's side: one record a frame, read after the frame is laid out.
const RECORDER = `(() => {
  if (window.__motion) return true;
  const html = document.documentElement;
  const strength = node => { let k = 1; for (let n = node; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden') return 0; k *= +cs.opacity; if (k < .01) return 0; } return k; };
  const faint = node => { for (let n = node; n && n.nodeType === 1; n = n.parentElement) if (+getComputedStyle(n).opacity < .98) return (n.id ? '#' + n.id : '') + '.' + n.className; return ''; };
  const onScreen = r => r.width > 1 && r.height > 1 && r.bottom > 44 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  // The page's own words: the first few pieces of text on the screen, beside the header with the tabs and the prompt.
  const reading = () => {
    const view = document.getElementById('view-content'); if (!view) return { k: 0, what: 'no page' };
    if ([...view.querySelectorAll(':scope > .empty-state[role=status]')].some(n => /^Loading/.test(n.textContent))) return { k: 0, what: 'Loading' };
    const list = view.querySelector('#chat-messages');
    let roots = [view];
    if (list && list.childElementCount) roots = [...list.children].filter(n => onScreen(n.getBoundingClientRect())).slice(0, 2);
    let best = 0, what = '';
    for (const root of roots) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let seen = 0;
      for (let t = walk.nextNode(); t && seen < 6; t = walk.nextNode()) {
        const text = t.data.trim(); if (text.length < 3) continue;
        const box = t.parentElement;
        if (box.closest('.rd-chat-header, .kc-head, .chat-composer-dock, #chat-sessions, script, style, [hidden]')) continue;
        const range = document.createRange(); range.selectNodeContents(t); if (!onScreen(range.getBoundingClientRect())) continue;
        seen++; const k = strength(box); if (k > best) { best = k; what = text.slice(0, 24); }
      }
    }
    return { k: Math.round(best * 100) / 100, what: what || 'nothing' };
  };
  const one = n => { if (!n) return null; const r = n.getBoundingClientRect(); return r.width ? { l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10, k: Math.round(strength(n) * 100) / 100 } : null; };
  const kept = () => ({ history: one(document.querySelector('#chat-history-toggle')), send: one(document.querySelector('#chat-send')),
    ...Object.fromEntries([...document.querySelectorAll('.rd-chat-header > button:not(#chat-history-toggle), .rd-chat-header .chat-pane-toolbar button, .rd-chat-header .chat-phone-tools > button')].filter(n => n.getClientRects().length).map(n => ['right: ' + (n.getAttribute('aria-label') || n.id), one(n)])) });
  const over = () => {
    const out = [];
    const title = document.querySelector('.rd-chat-header .rd-chat-title, .rd-chat-header .conversation-copy');
    if (title && title.getClientRects().length && strength(title) > .05) out.push('the header name');
    const list = document.querySelector('#chat-messages');
    if (list && list.scrollTop > 8 && list.childElementCount && strength(list) > .05) {
      const main = list.closest('.has-top-blur'), layer = document.querySelector('.rd-chat-header .top-blur-layer');
      const blurred = main && layer && getComputedStyle(layer).visibility === 'visible' && +getComputedStyle(layer).opacity > .1;
      if (!blurred && [...list.children].some(n => { const r = n.getBoundingClientRect(); return r.top < 36 && r.bottom > 6; })) out.push('chat text without the top blur');
    }
    return out;
  };
  window.__motion = {
    start(ms, watch = true) {
      performance.setResourceTimingBufferSize(2000); performance.clearResourceTimings();
      const rec = this.rec = { frames: [], deltas: [], t0: performance.now(), epoch: Date.now() - performance.now(), at: [], runs: [], done: false };
      // What moves or fades, and from when to when: the strip's own animations, and the page's way out and in.
      const seen = new Map();
      // (Each one is looked at closely once: this runs in the frames it times.)
      const running = () => { for (const a of document.getAnimations()) {
        const known = seen.get(a); if (known) { if (known.what) { const from = a.startTime ?? document.timeline.currentTime; known.from = from; known.to = from + known.ms; } continue; }
        const node = a.effect?.target, time = a.effect?.getComputedTiming(), run = {}; seen.set(a, run); if (!node?.closest || !(time.endTime > 0 && time.endTime <= 400)) continue;
        const what = node.closest('.wt-strip') ? 'strip' : node.matches('#view-content, .view, .wt-fade-part, #chat-messages, .chat-composer-dock, .chat-timeline, .rd-chat-idle, .nc-host') && a.effect.getKeyframes().some(k => 'opacity' in k) ? 'fade' : '';
        if (!what) continue;
        const from = a.startTime ?? document.timeline.currentTime; rec.runs.push(Object.assign(run, { what, seen: rec.at.length - 1, ms: time.endTime, from, to: from + time.endTime }));
      } };
      const tick = document.body.appendChild(document.createElement('i')); let last = 0, now = 0, turn = 0;
      tick.style.cssText = 'position:fixed;left:-99px;top:0;width:1px;height:1px';
      // As painted: what the page does itself once it is laid out (its own observers, one after the other) comes before the innermost of these is told.
      let inner = tick; const after = []; for (let i = 0; i < 8; i++) { const next = inner.appendChild(document.createElement('i')), one = new ResizeObserver(() => { next.style.width = (turn % 50 + 2) + 'px'; }); next.style.cssText = 'display:block;width:1px;height:1px'; one.observe(inner); after.push(one); inner = next; }
      const eye = new ResizeObserver(() => {
        if (!turn) return;
        const strip = document.querySelector('.wt-strip'), wash = document.querySelector('.wt-wash');
        const tabs = [...document.querySelectorAll('.wt-tab:not(.is-ghost)')].map(n => ({ id: n.dataset.tabId, open: n.classList.contains('is-active'), ...one(n) }));
        const list = document.querySelector('#chat-messages');
        rec.frames.push({ t: Math.round(now - rec.t0), page: reading(), over: over(), kept: kept(), strip: strip ? strength(strip) : 0, faint: strip ? faint(strip) : 'no strip', tabs, add: one(document.querySelector('.wt-add')),
          notch: (wash?.dataset.notch || '').split(',').map(Number), scroll: list?.childElementCount ? Math.round(list.scrollTop) : null, chat: list?.dataset.sessionId || '', view: html.dataset.view, shown: document.getElementById('view-content')?.dataset.view || '', address: location.pathname,
          home: !list?.childElementCount && html.hasAttribute('data-home') ? Object.fromEntries([['greeting', '.rd-chat-idle h2'], ['prompt', '.chat-composer-dock'], ['cards', '.nc-board']].map(([name, at]) => [name, document.querySelector('#chat-main ' + at)?.getBoundingClientRect()]).filter(([, r]) => r?.height).map(([name, r]) => [name, Math.round(r.top * 2) / 2])) : {},
          lines: list ? Object.fromEntries([...list.children].map((n, i) => [i, n.getBoundingClientRect()]).filter(([, r]) => r.bottom > 60 && r.top < innerHeight - 160).map(([i, r]) => [i, Math.round(r.bottom)])) : {} });
      });
      eye.observe(inner);
      const step = at => { now = performance.now(); if (last) rec.deltas.push(Math.round((at - last) * 10) / 10); last = at; if (!watch) { rec.at.push(at); running(); }
        if (watch) { turn += 1; tick.style.width = (turn % 50 + 2) + 'px'; }
        if (now - rec.t0 < ms) requestAnimationFrame(step); else setTimeout(() => { eye.disconnect(); after.forEach(one => one.disconnect()); tick.remove(); rec.asked = performance.getEntriesByType('resource').filter(e => e.startTime > rec.t0).map(e => Math.round(e.startTime - rec.t0) + '-' + Math.round(e.responseEnd - rec.t0) + ' ' + e.name.replace(location.origin, '')); rec.done = true; }, 30); };
      requestAnimationFrame(step); return true;
    },
  };
  return true;
})()`;

// The new page is put in within one frame, and that frame is longer than the rest: a chat in the page that is there takes up to
// 50 ms, a page built from nothing (Calendar, Bots or Email to a chat) up to 83 ms on the machine this was measured on.
const LONGEST = { chat: 67, page: 100 };
const IN_MOTION = 34;   // two frames, while anything moves or fades
const tooLong = (row, most) => row.longest > most || row.over20 > 2 || row.moving > IN_MOTION;
// The longest time between two pictures while something is on its way. The strip's tabs and its notch are moved by the page's own
// script and layout: from frame to frame there. The page's fade is run by the browser beside the script, which a busy script does
// not show: between the pictures the window really painted, from the start of the way out to the end of the way in.
// A picture is told of a little late when the test's own process is busy, and then several at once. So the picture after a gap counts
// as late as it can have been (not after it was told of, and a frame before the next one), and the one before the gap as early as the
// four before it in the fade allow, a frame each: a late word neither makes a gap nor covers one. The first gap is from the fade's start.
const FRAME = 1000 / 60;
// (The strip counts from its second picture: until its first step it stands as it stood.)
function moving(rec, paints) {
  paints = [...paints];
  for (let i = paints.length - 2; i >= 0; i--) paints[i] = Math.min(paints[i], paints[i + 1] - FRAME);
  let strip = 0, fade = 0;
  for (let i = 1; i < rec.at.length; i++) if (rec.runs.some(r => r.what === 'strip' && r.seen < i && rec.at[i - 1] < r.to - 1)) strip = Math.max(strip, rec.at[i] - rec.at[i - 1]);
  const spans = [];
  for (const r of rec.runs.filter(r => r.what === 'fade').sort((a, b) => a.from - b.from)) { const last = spans.at(-1); if (last && r.from - last.to < 120) last.to = Math.max(last.to, r.to); else spans.push({ from: r.from, to: r.to }); }
  const at = paints.map(t => t - rec.epoch);
  for (const s of spans) {
    const start = at.findIndex(t => t > s.from + 1);
    if (start >= 0) fade = Math.max(fade, at[start] - s.from);
    for (let i = Math.max(1, start); start >= 0 && i < at.length && at[i - 1] < s.to - 8; i++) {
      if (at[i - 1] < s.from - 17) continue;
      let before = at[i - 1];
      for (let n = Math.max(start, i - 5); n < i - 1; n++) before = Math.min(before, at[n] + (i - 1 - n) * FRAME);
      fade = Math.max(fade, at[i] - before);
    }
  }
  return { strip: Math.round(strip * 10) / 10, fade: Math.round(fade), moving: Math.round(Math.max(strip, fade) * 10) / 10, painted: at.filter(t => spans.some(s => t >= s.from && t <= s.to)).length, slides: rec.runs.filter(r => r.what === 'strip').length, fades: rec.runs.filter(r => r.what === 'fade').length };
}
const KINDS = ['empty', 'over', 'blink', 'dim', 'cross', 'wobble', 'torn', 'jump', 'late', 'apart', 'undone'];
const LEAST = 20, ON_THE_WAY = 3;   // frames read in a move; places an edge is seen in between its two ends
// Did anything move and fade at all, in the round that is only timed? `page`: the page changes too, not only the tabs.
function unmoved(row, { page = true } = {}) {
  return [!row.slides && 'no slide of the tabs', page && !row.fades && 'no fade of the page', page && row.fades && row.painted < 3 && `the fade in ${row.painted} pictures`].filter(Boolean);
}
// What is wrong with a recorded move. `same`: both pages are chats, so everything but the messages is the same.
// `to`: where the move goes: { tab, route, chat }; `calm`: reduced motion, where nothing slides; `turned`: another tab was pressed on
// the way, so an edge may first go past the place it ends at.
function faults(rec, { same = false, scrolls = false, to = null, calm = false, turned = false, twice = false } = {}) {
  const f = rec.frames, out = Object.fromEntries(KINDS.map(kind => [kind, 0])), notes = [];
  const first = f[0], end = f.at(-1);
  const note = (kind, frame, text) => { out[kind]++; if (notes.filter(n => n.startsWith(kind)).length < 4) notes.push(`${kind} at ${frame.t} ms: ${text}`); };
  for (const x of f) {
    if (x.page.k < .25) note('empty', x, `${x.page.what} (${x.page.k})`);
    for (const what of x.over) note('over', x, what);
    if (!x.tabs.length || x.tabs.every(t => !t.r)) note('over', x, 'no tabs');
    // Tabs that are there before and after are never paler, nor is the "+"; one that opens or closes may grow or shrink.
    const names = x.tabs.filter(t => first.tabs.some(n => n.id === t.id) && end.tabs.some(n => n.id === t.id));
    if (x.strip < .98) note('dim', x, `${x.strip} ${x.faint}`);
    else if (names.some(t => !t.r || t.k < .98) || !x.add || x.add.k < .98) note('dim', x, 'a tab or the "+"');
    if (same) for (const [key, was] of Object.entries(first.kept)) {
      if (!was || !end.kept[key]) continue;
      const is = x.kept[key];
      if (!is || is.k < .95 * Math.min(1, was.k) || Math.abs(is.l - was.l) > 1.5 && Math.abs(is.l - end.kept[key].l) > 1.5) note('blink', x, `${key} ${JSON.stringify(is)}`);
    }
    if (x.add) for (const t of x.tabs) if (t.r && x.add.l < t.r - 1 && x.add.r > t.l + 1) { note('cross', x, `"+" ${x.add.l} in a tab ${t.l}-${t.r}`); break; }
  }
  const openOf = x => x.tabs.find(t => t.open)?.id;
  const label = f.findIndex(x => openOf(x) && openOf(x) !== openOf(first));
  if (label > 0) {
    const moved = f.findIndex(x => x.notch.length === 2 && (Math.abs(x.notch[0] - first.notch[0]) > .4 || Math.abs(x.notch[1] - first.notch[1]) > .4));
    if (Math.abs(first.notch[0] - end.notch[0]) > 4 && Math.abs(moved - label) > 1) { out.torn = Math.abs(moved - label); notes.push(`torn: the label on frame ${label}, the notch on frame ${moved}`); }
  }
  // The first frame of the new page that can be read, and every one after it.
  const at = f.findIndex(x => x.view === end.view && x.chat === end.chat && (x.view !== first.view || x.chat !== first.chat) && x.page.k >= .25);
  if (at > 0) for (const x of f.slice(at)) {
    // Where the lines stand, not scrollTop: older replies finish drawing above them, and the page keeps its place then.
    const same = Object.keys(x.lines).filter(i => i in end.lines);
    if (scrolls && end.chat && (!same.length || same.some(i => Math.abs(x.lines[i] - end.lines[i]) > 1.5))) note('jump', x, `${JSON.stringify(x.lines)}, then ${JSON.stringify(end.lines)}`);
    // Home's greeting, prompt and cards stand where they stay (the cards came without their data, and the page moved up 20 px).
    const moved = Object.keys(end.home || {}).filter(name => !((name in (x.home || {})) && Math.abs(x.home[name] - end.home[name]) <= .5));
    if (moved.length) note('jump', x, moved.map(name => `Home's ${name} at ${x.home?.[name]}, then ${end.home[name]}`).join(', '));
    const off = [...new Set([...Object.keys(x.kept), ...Object.keys(end.kept)])].filter(k => k !== 'send' && !!x.kept[k] !== !!end.kept[k] || x.kept[k] && end.kept[k] && k !== 'send' && Math.abs(x.kept[k].l - end.kept[k].l) > 1.5);
    if (off.length) note('late', x, off.join(', '));
  }
  const landing = value => { const last = value(end); let n = -1; f.forEach((x, i) => { const v = value(x); if (v === null || last === null || Math.abs(v - last) > .75) n = i; }); return n; };
  const plus = landing(x => x.add?.l ?? null), notch = landing(x => x.notch.length === 2 ? x.notch[0] : null);
  // One clock. Every edge in the strip (the tabs there before and after, the "+", the notch) goes from its place before to its
  // place after on one curve, read from the edge that goes furthest. One that stands still is never more than half a pixel
  // off; one that moves is never more than a pixel off that curve, and never turns back.
  const edges = [];
  const edge = (kind, name, at) => { const a = at(first), b = at(end); if (Number.isFinite(a) && Number.isFinite(b)) edges.push({ kind, name, at, a, b }); };
  first.tabs.forEach((t, i) => { for (const side of ['l', 'r']) edge('wobble', `tab ${i + 1}'s ${side === 'l' ? 'left' : 'right'} edge`, x => x.tabs.find(n => n.id === t.id)?.[side]); });
  edge('apart', 'the "+"', x => x.add?.l);
  if (first.notch.length === 2 && end.notch.length === 2) { edge('apart', "the notch's left edge", x => x.notch[0]); edge('apart', "the notch's right edge", x => x.notch[1]); }
  const lead = edges.reduce((best, e) => !best || Math.abs(e.b - e.a) > Math.abs(best.b - best.a) ? e : best, null), furthest = new Map();
  if (!twice) for (const x of f) {
    const far = lead && Math.abs(lead.b - lead.a) > .5 ? (lead.at(x) - lead.a) / (lead.b - lead.a) : 0, said = new Set();
    for (const e of edges) {
      const is = e.at(x), way = e.b - e.a, still = Math.abs(way) <= .5;
      if (!Number.isFinite(is) || said.has(e.kind)) continue;
      const due = still ? e.a : e.a + way * (Number.isFinite(far) ? far : 0), gone = still ? 0 : (is - e.a) * Math.sign(way), most = Math.max(furthest.get(e) ?? -Infinity, gone);
      furthest.set(e, most);
      if (still ? Math.abs(is - e.a) > .5 : Math.abs(is - due) > 1) { said.add(e.kind); note(e.kind, x, `${e.name} at ${is}, ${still ? 'it stands at' : 'due at'} ${Math.round(due * 10) / 10}`); }
      else if (most - gone > .5) { said.add(e.kind); note(e.kind, x, `${e.name} turned back to ${is}`); }
    }
  }
  const undone = text => { out.undone++; notes.push('undone: ' + text); };
  if (f.length < LEAST) undone(`only ${f.length} frames`);
  if (to) {
    const open = openOf(end), isTab = to.tab === 'new' ? !!open && !first.tabs.some(t => t.id === open) : open === to.tab;
    if (!isTab) undone(`the open tab is ${open}, not ${to.tab}`);
    if (end.chat !== (to.chat || '')) undone(`the chat on the page is "${end.chat}", not "${to.chat || ''}"`);
    if (!(end.address === to.route || to.route !== '/' && end.address?.startsWith(to.route + '/'))) undone(`the address is ${end.address}, not ${to.route}`);
    if (end.shown !== end.view) undone(`the page is ${end.shown}, the window says ${end.view}`);
    if (!to.stays && end.view === first.view && end.chat === first.chat) undone('the page is the one before');
  }
  // The outline stands round the open tab at the end, not round one that was pressed on the way.
  const under = end.tabs.find(t => t.open);
  if (under?.r && end.notch.length === 2 && Math.max(Math.abs(end.notch[0] - under.l), Math.abs(end.notch[1] - under.r)) > 12) undone(`the notch stands at ${end.notch}, the open tab at ${under.l}-${under.r}`);
  if (!calm) for (const e of edges) {
    if (Math.abs(e.b - e.a) <= 4) continue;
    const way = new Set(f.map(e.at).filter(x => Number.isFinite(x) && (turned || (x - e.a) * (x - e.b) < 0) && Math.abs(x - e.a) > .5 && Math.abs(x - e.b) > .5)).size;
    if (way < ON_THE_WAY) undone(`${e.name} from ${e.a} to ${e.b} in ${way} places on its way`);
  }
  if (out.apart) notes.push(`apart: "+" lands on frame ${plus}, the notch on frame ${notch}`);
  if (out.empty && rec.asked) notes.push('asked for: ' + rec.asked.join(', '));
  return { ...out, frames: f.length, notes };
}

async function run({ js, win, waitFor, delay, base, demoState, typing = false }) {
  const T = "import('/static/js/tabSwitcher.js')";
  const report = process.env.TAB_MOTION_REPORT === '1', shots = process.env.TAB_MOTION_FRAMES || '';
  const settled = () => waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");
  const box = expr => js(`(() => { const r = (${expr})?.getBoundingClientRect(); return r?.width ? [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] : null; })()`);
  const press = async (expr, button = 'left') => {
    const at = await box(expr); assert.ok(at, `${expr} is on the screen`);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: at[0], y: at[1] }); await delay(180);
    return () => { win.webContents.sendInputEvent({ type: 'mouseDown', x: at[0], y: at[1], button, clickCount: 1 }); win.webContents.sendInputEvent({ type: 'mouseUp', x: at[0], y: at[1], button, clickCount: 1 }); };
  };
  const tabAt = route => `document.querySelector('.wt-tab[data-tab-id="' + (window.__tabIds?.[${JSON.stringify(route)}]) + '"]')`;
  // Tabs are known by the address they were opened with: some pages move on to one of their own (/library to its section).
  const openBehind = route => js(`${T}.then(async m => { const t = await m.openTab(${JSON.stringify(route)}, { background: true }); (window.__tabIds ||= {})[${JSON.stringify(route)}] = t.id; return true; })`);
  const go = async route => { await js(`${T}.then(m => m.switchToTab(window.__tabIds[${JSON.stringify(route)}])).then(() => true)`); await settled(); await delay(700); };
  const only = async list => {
    await js('window.__tabIds = {}, true');
    for (const r of list) await openBehind(r);
    await go(list[0]);
    for (const id of await js(`${T}.then(m => { const keep = Object.values(window.__tabIds); return m.tabs().filter(t => !keep.includes(t.id)).map(t => t.id); })`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(id)})).then(() => true)`);
    await settled(); await delay(500);
  };
  const chatRoute = id => `/chats/${id}`;
  await win.loadURL(base + chatRoute(A));
  demoState.tabMotion = { wait: 0 }; demoState.workspaceOf = workspaceOf(demoState);
  demoState.extraSessions = Object.values(CHATS).map(({ messages, ...head }) => ({ ...head, updated_at: Math.floor(Date.now() / 1000) - 60 }));
  win.webContents.setZoomFactor(1); win.setContentSize(1600, 900);
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('kairos:app-mode', 'kairos'); true");
  await win.loadURL(base + chatRoute(A));
  await waitFor(`!!document.querySelector('#chat-messages[data-session-id="${A}"]')`, 15000);
  await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); localStorage.setItem('kairos:chat-rail', 'closed'); true");
  await js("import('/static/js/layout.js').then(m => { m.setTabStyle('t1'); return true; })");
  await js(RECORDER);
  const ROUTES = [chatRoute(A), chatRoute(B), '/calendar', '/notes', '/library'];
  await only(ROUTES);
  const closeOpen = `document.querySelector('.wt-tab.is-active .wt-x')`;
  // When the window painted, by its own word: read outside the page, so a busy script hides nothing.
  let paints = []; const painted = () => paints.push(Date.now());
  win.webContents.on('paint', painted);
  const times = rec => { const deltas = rec.deltas.slice(1), of = moving(rec, paints);
    return { longest: Math.max(...deltas), over20: deltas.filter(d => d > 20).length, moving: of.moving, strip: of.strip, fade: of.fade, painted: of.painted, slides: of.slides, fades: of.fades, ...(process.env.TAB_MOTION_RECORD ? { timed: { at: rec.at, runs: rec.runs, paints: paints.map(t => t - rec.epoch) } } : {}) }; };
  const inMotion = row => `longest ${row.longest} ms, over 20 ms: ${row.over20}, in motion ${row.moving} ms (tabs ${row.strip}, page ${row.fade} in ${row.painted} pictures)`;
  const results = {}, wrong = [], only1 = process.env.TAB_MOTION_ONLY ? new RegExp(process.env.TAB_MOTION_ONLY) : null;
  const wanted = name => typing ? name === 'typing' : only1 ? only1.test(name) : name !== 'typing';
  // Every frame the window paints (it is an offscreen one), small, for the pictures.
  const filmed = async (name, fire, ms) => {
    const folder = path.join(shots, name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')); fs.mkdirSync(folder, { recursive: true });
    const t0 = Date.now(), frames = [];
    const paint = (_event, _dirty, image) => frames.push([Date.now() - t0, image.resize({ width: 1200 })]);
    win.webContents.on('paint', paint); fire(); await delay(ms); win.webContents.off('paint', paint);
    frames.forEach(([t, image], i) => fs.writeFileSync(path.join(folder, `${String(i).padStart(3, '0')}-${String(t).padStart(4, '0')}ms.jpg`), image.toJPEG(82)));
  };
  // Where a move goes, by its address: the tab that was opened with it, or a new one.
  const target = async route => { if (!route) return null; const { stays = false, tab = '', at = route } = typeof route === 'object' ? route : {}; return { route: at, stays, chat: /^\/chats\/(\w+)$/.exec(at)?.[1] || '', tab: tab || await js(`window.__tabIds[${JSON.stringify(at)}]`) }; };
  // One move: `act` starts it, `back` puts things as they were. Read frame by frame, then once more only timed.
  // `before`: a tab looked at before `from`; closing goes to the tab used last.
  // `prime`: what happened in the chat before, told to the server's side.
  const move = async (name, { prime, before, from, act, back, ms = 900, slow = 0, page = true, ...kind }) => {
    assert.ok(kind.to, `${name}: says where it goes (without it a still picture would pass)`);
    if (!wanted(name)) return;
    const round = async watch => {
      if (prime) await prime();
      if (before) await go(before);
      await go(from); demoState.tabMotion.wait = slow;
      const fire = await act();
      if (watch === 'shots') { await filmed(name, fire, 700 + slow); await settled(); demoState.tabMotion.wait = 0; if (back) await back(); return null; }
      const cdp = process.env.TAB_MOTION_PROFILE && watch === 'profile' && win.webContents.debugger;
      if (cdp) { if (!cdp.isAttached()) cdp.attach('1.3'); await cdp.sendCommand('Profiler.enable'); await cdp.sendCommand('Profiler.setSamplingInterval', { interval: 250 }); await cdp.sendCommand('Profiler.start'); }
      await js(`window.__motion.start(${ms + slow}, ${watch === true})`); paints = []; await delay(40); fire();
      await waitFor('window.__motion.rec.done', 6000);
      if (cdp) { fs.mkdirSync(process.env.TAB_MOTION_PROFILE, { recursive: true }); fs.writeFileSync(path.join(process.env.TAB_MOTION_PROFILE, name.replace(/[^a-z0-9]+/gi, '-') + '.cpuprofile'), JSON.stringify((await cdp.sendCommand('Profiler.stop')).profile)); }
      await delay(0); await settled(); demoState.tabMotion.wait = 0;
      const rec = await js('window.__motion.rec'); if (back) await back(); return rec;
    };
    const watched = await round(true), timed = await round(false);
    const found = faults(watched, { ...kind, to: await target(kind.to) }), clock = times(timed);
    for (const what of unmoved(clock, { page })) { found.undone++; found.notes.push('undone: ' + what); }
    results[name] = { ...found, ...clock };
    if (process.env.TAB_MOTION_RECORD) results[name].record = watched.frames;
    const bad = KINDS.filter(k => found[k]);
    const held = tooLong(results[name], LONGEST.page);
    if (bad.length || held) wrong.push(`${name}: ${bad.map(k => `${k} ${found[k]}`).concat(held ? [inMotion(results[name])] : []).join(', ')}\n    ${found.notes.join('\n    ')}`);
    console.log(`MOTION ${name}: ${KINDS.map(k => `${k} ${found[k]}`).join(', ')}, ${inMotion(results[name])}${report && found.notes.length ? '\n    ' + found.notes.join('\n    ') : ''}`);
    if (shots) await round('shots');
    if (process.env.TAB_MOTION_PROFILE) await round('profile');
  };
  // A film to look at: David's nineteen actions one after the other, then a tab whose server is slow and one whose server fails.
  if (process.env.TAB_MOTION_FILM) {
    const folder = process.env.TAB_MOTION_FILM, four = [A, B, C, D].map(chatRoute), marks = [], frames = []; fs.mkdirSync(folder, { recursive: true });
    await only(four);
    const t0 = Date.now(), paint = (_event, _dirty, image) => frames.push([Date.now() - t0, image.resize({ width: 1280 }).toJPEG(88)]);
    win.webContents.on('paint', paint); await js('document.body.style.outline = "0 solid", true'); await delay(400);
    const act = async (what, expr, wait, fail, rest) => { Object.assign(demoState.tabMotion, { wait, fail }); const fire = await press(expr); marks.push([Date.now() - t0, what]); fire(); await delay(wait + rest); Object.assign(demoState.tabMotion, { wait: 0, fail: 0 }); };
    for (const [what, slow] of [[2, 90], [3, 290], [4, 390], [3, 290], [2, 360], [1, 40], [2, 40], [3, 290], [4, 560], [3, 390], [2, 900], [1, 40], [4, 40], [1, 40], [3, 230], [4, 760]]) await act(`to chat ${what}`, tabAt(four[what - 1]), slow, 0, 750);
    await act('new tab', "document.querySelector('.wt-add')", 0, 0, 900);
    for (const slow of [40, 230]) await act('close', closeOpen, slow, 0, 900);
    await only(four.slice(0, 3));
    await act('a slow tab', tabAt(four[1]), 2600, 0, 1200);
    await act('a tab that fails', tabAt(four[2]), 0, 500, 2200);
    if (await box("[...document.querySelectorAll('.chat-opening button')].at(0)")) await act('Try again', "[...document.querySelectorAll('.chat-opening button')].at(0)", 0, 0, 1300);
    win.webContents.off('paint', paint);
    for (const [i, [, jpeg]] of frames.entries()) fs.writeFileSync(path.join(folder, `${String(i).padStart(5, '0')}.jpg`), jpeg);
    fs.writeFileSync(path.join(folder, 'film.json'), JSON.stringify({ marks, times: frames.map(([t]) => t) }));
    console.log(`FILM: ${frames.length} frames`);
  }
  if (process.env.TAB_MOTION_START) {
    for (const [name, route] of [['chat', chatRoute(A)], ['home', '/']]) {
      await only([chatRoute(B), chatRoute(C), chatRoute(A), '/']); await go(route);
      const folder = path.join(process.env.TAB_MOTION_START, name), frames = []; fs.mkdirSync(folder, { recursive: true });
      const t0 = Date.now(), paint = (_event, _dirty, image) => frames.push([Date.now() - t0, image.resize({ width: 1280 }).toJPEG(88)]);
      win.webContents.on('paint', paint); await win.loadURL(base + route); await delay(2500); win.webContents.off('paint', paint);
      for (const [i, [t, jpeg]] of frames.entries()) fs.writeFileSync(path.join(folder, `${String(i).padStart(3, '0')}-${String(t).padStart(5, '0')}ms.jpg`), jpeg);
      console.log(`START ${name}: ${frames.length} frames`);
      await waitFor("!!document.querySelector('#chat-input')", 15000); await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true"); await js(RECORDER);
    }
    await only(ROUTES);
  }
  // David's recording (2026-12-24), action by action: sixteen switches between four chats, a new tab, two closes, each with a
  // server as slow as his page was empty then. Read frame by frame, then all of it once more only timed.
  if (wanted('actions')) {
    const four = [A, B, C, D].map(chatRoute), rows = [];
    const STEPS = [[2, 90], [3, 290], [4, 390], [3, 290], [2, 360], [1, 40], [2, 40], [3, 290], [4, 560], [3, 390], [2, 900], [1, 40], [4, 40], [1, 40], [3, 230], [4, 760], ['new', 0], ['close', 40], ['close', 230]];
    for (const watch of [true, false]) {
      await only(four);
      for (const [i, [what, slow]] of STEPS.entries()) {
        demoState.tabMotion.wait = slow;
        const fire = await press(what === 'new' ? "document.querySelector('.wt-add')" : what === 'close' ? closeOpen : tabAt(four[what - 1]));
        await js(`window.__motion.start(${800 + slow}, ${watch})`); paints = []; await delay(40); fire();
        await waitFor('window.__motion.rec.done', 6000); await settled(); demoState.tabMotion.wait = 0;
        const rec = await js('window.__motion.rec');
        const to = await target(what === 'new' ? { at: '/', tab: 'new' } : what === 'close' ? four[i === 17 ? 3 : 2] : four[what - 1]);
        if (watch) rows[i] = { n: i + 1, what: what === 'new' ? 'new tab' : what === 'close' ? 'close' : `to chat ${what}`, slow, ...faults(rec, { same: what !== 'new' && what !== 'close', scrolls: what !== 'new', to }), ...(process.env.TAB_MOTION_RECORD ? { record: rec.frames } : {}) };
        else { Object.assign(rows[i], times(rec)); for (const missing of unmoved(rows[i])) { rows[i].undone++; rows[i].notes.push('undone: ' + missing); } }
        await delay(250);
      }
    }
    for (const row of rows) {
      const bad = KINDS.filter(k => row[k]);
      console.log(`ACTION ${row.n} ${row.what} (server ${row.slow} ms): ${KINDS.map(k => `${k} ${row[k]}`).join(', ')}, ${inMotion(row)}${report && row.notes.length ? '\n    ' + row.notes.join('\n    ') : ''}`);
      if (bad.length || tooLong(row, LONGEST.chat)) wrong.push(`action ${row.n}, ${row.what}: ${bad.map(k => `${k} ${row[k]}`).join(', ')}, ${inMotion(row)}\n    ${row.notes.join('\n    ')}`);
    }
    results.actions = rows;
    await only(ROUTES);
  }
  const onTab = route => ({ act: () => press(tabAt(route)), to: route });
  const closeRoute = route => async () => { await js(`${T}.then(async m => { const t = m.activeTab(); if (t.route === ${JSON.stringify(route)}) await m.closeTab(t.id); return true; })`); await settled(); await delay(400); };
  await move('chat to chat', { from: chatRoute(A), ...onTab(chatRoute(B)), same: true, scrolls: true });
  await move('chat to chat, slow server', { from: chatRoute(A), ...onTab(chatRoute(B)), same: true, scrolls: true, slow: 450 });
  await move('chat to Calendar', { from: chatRoute(A), ...onTab('/calendar') });
  await move('Calendar to chat', { from: '/calendar', ...onTab(chatRoute(B)), scrolls: true });
  // A chat that got its Workspace button (a first file written), or lost it, while another tab was open: the tabs set off for
  // the room it leaves them now, not for the room there was. Found in the window-tabs run: its last step leaves the Session Rail
  // open, whose answer names no workspace, so the strip had chat B's room without the button (2026-12-24).
  const seen = (then, now) => async () => { demoState.tabMotion.bare = then; await go('/notes'); await delay(1600); await go(chatRoute(B)); demoState.tabMotion.bare = now; await go('/notes'); await delay(1600); };   // an answer is held for 1.5 s
  const same = async () => { demoState.tabMotion.bare = ''; await go('/notes'); await delay(1600); await go(chatRoute(B)); };
  await move('Calendar to chat, Workspace button new', { prime: seen(B, ''), from: '/calendar', ...onTab(chatRoute(B)), scrolls: true, back: same });
  await move('Calendar to chat, Workspace button gone', { prime: seen('', B), from: '/calendar', ...onTab(chatRoute(B)), scrolls: true, back: same });
  await move('chat to chat, Workspace button new', { prime: seen(B, ''), from: chatRoute(A), ...onTab(chatRoute(B)), same: true, scrolls: true, back: same });
  await move('chat to chat, Workspace button gone', { prime: seen('', B), from: chatRoute(A), ...onTab(chatRoute(B)), same: true, scrolls: true, back: same });
  // The answer comes after the tabs have set off: they move once all the same, and the chat's own buttons stand right from the
  // page's first frame.
  await move('Calendar to chat, slow server, Workspace button new', { prime: seen(B, ''), from: '/calendar', ...onTab(chatRoute(B)), scrolls: true, slow: 450, back: same });
  await move('Calendar to chat, slow server', { from: '/calendar', ...onTab(chatRoute(B)), scrolls: true, slow: 450 });
  await move('Notes to Library', { from: '/notes', ...onTab('/library') });
  await move('new tab from a chat', { from: chatRoute(A), act: () => press("document.querySelector('.wt-add')"), back: closeRoute('/'), to: { at: '/', tab: 'new' } });
  await move('new tab from Notes', { from: '/notes', act: () => press("document.querySelector('.wt-add')"), back: closeRoute('/'), to: { at: '/', tab: 'new' } });
  const reopen = (route, index) => async () => { await openBehind(route); await js(`${T}.then(m => { m.moveTab(window.__tabIds[${JSON.stringify(route)}], ${index}); return true; })`); await delay(500); };
  await move('close the open chat', { before: chatRoute(A), from: chatRoute(B), act: () => press(closeOpen), back: reopen(chatRoute(B), 1), same: true, to: chatRoute(A) });
  await move('close a tab behind', { from: '/library', act: () => press(tabAt(chatRoute(B)), 'middle'), back: reopen(chatRoute(B), 1), page: false, to: { at: '/library', stays: true } });
  // Fourteen tabs, more than have room (the rest are behind "N more"), then few and many in a window only just wide enough for the
  // desktop's page: the same movements, with a tab that comes out from behind "N more" as well.
  // 1500 wide: Calendar has not been open at this width yet, so where its tabs go is worked out, not remembered.
  for (const [size, width, list] of [['14 tabs', 1500, 14], ['narrow window', 800, 4], ['narrow window, 14 tabs', 800, 14]]) {
    if (!['chat to chat', 'chat to Calendar', 'Calendar to chat', 'new tab', 'close the open chat', 'from N more', 'new tab, slow page', 'from N more, slow server', 'from N more, slow server, not known'].some(name => wanted(`${size}: ${name}`))) continue;
    win.setContentSize(width, 900); await delay(600);
    const chats = [A, B, C, D].map(chatRoute), first = [chats[0], chats[1], '/calendar', chats[2]];
    const more = ['/notes', '/library', '/automations', '/bots', '/email', '/cookbook', '/browse', '/teams', '/bots/automations', chats[3]];
    const open = list === 4 ? first : first.concat(more); assert.equal(open.length, list);
    await only(open);   // a tab opened behind stands beside the open one: put in this order, so the ones pressed are not behind "N more"
    await js(`${T}.then(m => { ${JSON.stringify(open)}.forEach((route, i) => m.moveTab(window.__tabIds[route], i)); return true; })`); await delay(500);
    const fit = await js("({ tabs: document.querySelectorAll('.wt-tab').length, more: document.querySelector('.wt-more')?.textContent || '', widths: [...document.querySelectorAll('.wt-tab')].map(n => Math.round(n.getBoundingClientRect().width)) })");
    console.log(`MANY ${size}: ${JSON.stringify(fit)}`);
    // Pressed on the bar, or, where it has no room there, chosen as "N more", Ctrl+Tab and Go to choose it.
    const choose = route => ({ to: route, act: async () => { if (await box(tabAt(route))) return press(tabAt(route)); const id = await js(`window.__tabIds[${JSON.stringify(route)}]`); return () => js(`${T}.then(m => { m.switchToTab(${JSON.stringify(id)}); return true; })`); } });
    await move(`${size}: chat to chat`, { from: chats[0], ...choose(chats[1]), same: true, scrolls: true });
    await move(`${size}: chat to Calendar`, { from: chats[0], ...choose('/calendar') });
    await move(`${size}: Calendar to chat`, { from: '/calendar', ...choose(chats[1]), scrolls: true });
    await move(`${size}: new tab`, { from: chats[0], act: () => press("document.querySelector('.wt-add')"), back: closeRoute('/'), to: { at: '/', tab: 'new' } });
    await move(`${size}: close the open chat`, { before: chats[0], from: chats[1], act: () => width < 1000 ? press(tabAt(chats[1]), 'middle') : press(closeOpen), back: reopen(chats[1], 1), same: true, to: chats[0] });   // narrow: "N more" stands over the x, as in 2.3.5
    // The page is not there when the tabs set off, and has not been open at this width: they go for the room it will have all the same,
    // with or without the Workspace button. Home never has one; a chat that was open before has said so; one that has not (`unknown`)
    // may turn out either way, and the tabs move once all the same.
    if (list === 14 && width > 1000) {
      let now = width;
      const narrower = async () => { now -= 2; win.setContentSize(now, 900); await delay(600); };
      const slowHome = on => { demoState.slow = on ? Object.fromEntries(['/api/home/overview', '/api/home/tab-cards', '/api/models/quotas'].map(p => [p, 450])) : null; };
      const unknown = id => js(`document.dispatchEvent(new CustomEvent('kairos:workspace-reason', { detail: { sessionId: ${JSON.stringify(id)} } })), true`);
      await move(`${size}: new tab, slow page`, { prime: async () => { await narrower(); await delay(1000); }, from: chats[0], act: async () => { const fire = await press("document.querySelector('.wt-add')"); await delay(1300); slowHome(true); return fire; }, ms: 1500, back: async () => { slowHome(false); await closeRoute('/')(); }, to: { at: '/', tab: 'new' } });
      await move(`${size}: from N more, slow server`, { prime: async () => { await go(chats[3]); await go(chats[0]); await narrower(); await delay(1000); }, from: chats[0], ...choose(chats[3]), same: true, scrolls: true, slow: 450 });
      await move(`${size}: from N more, slow server, not known`, { prime: async () => { await go(chats[0]); await narrower(); await delay(1000); await unknown(D); }, from: chats[0], ...choose(chats[3]), same: true, scrolls: true, slow: 450 });
      win.setContentSize(width, 900); await delay(600);
    }
    if (list === 14) await move(`${size}: from N more`, { from: chats[0], ...choose(chats[3]), same: true, scrolls: true });
  }
  if (win.getContentSize()[0] !== 1600) { win.setContentSize(1600, 900); await delay(600); }
  await only(ROUTES);
  // Pages of every other kind, and back to a chat: each opened once before, as a tab of a working window is.
  const kinds = ['/', '/kip', '/bots', '/automations', '/email'].filter(route => wanted(`chat to ${route}`) || wanted(`${route} to chat`));
  // Kip's page needs a Kip: the made-up one of the Bots checks (as window-tabs-checks.cjs has it).
  const restoreKip = kinds.length && await require('./bots-check-support.cjs').isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: { state: 'idle', last_check_at: null, last_result: '' }, log: [] } });
  if (kinds.length) {
    demoState.botsLive = true;
    await js("fetch('/api/front-desk/ensure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()).then(() => import('/static/js/kipCompanion.js')).then(m => m.refreshCompanion()).then(() => true)");
    await only([chatRoute(A), ...kinds]);
  }
  for (const route of kinds) {
    await go(route);
    await move(`chat to ${route}`, { from: chatRoute(A), ...onTab(route) });
    await move(`${route} to chat`, { from: route, ...onTab(chatRoute(A)), scrolls: true });
  }
  if (restoreKip) { await go(chatRoute(A)); await restoreKip(); delete demoState.botsLive; }
  // Fast clicks: always the last one, and nothing left behind.
  if (wanted('fast clicks')) {
  await only(ROUTES); await go(chatRoute(A)); demoState.tabMotion.wait = 120;
  await js('window.__motion.start(1500)');
  for (const route of [chatRoute(B), '/calendar', chatRoute(A), '/notes', chatRoute(B)]) { (await press(tabAt(route)))(); await delay(10); }
  await waitFor('window.__motion.rec.done', 6000); await settled(); await delay(300); demoState.tabMotion.wait = 0;
  const run5 = faults(await js('window.__motion.rec'));
  const left = await js(`${T}.then(m => ({ open: m.activeTab().route, page: document.querySelector('#chat-messages')?.dataset.sessionId || '', address: location.pathname,
    classes: [...document.documentElement.classList].filter(c => /fade/.test(c)), fading: [...document.querySelectorAll('#view-content, #chat-messages')].filter(n => +getComputedStyle(n).opacity < 1).length, pages: document.querySelectorAll('#view-content').length }))`);
  console.log('MOTION fast clicks: ' + JSON.stringify({ empty: run5.empty, over: run5.over, dim: run5.dim, cross: run5.cross, ...left }));
  const okLeft = left.open === chatRoute(B) && left.page === B && left.address === chatRoute(B) && !left.classes.length && !left.fading && left.pages === 1;
  if (!okLeft || run5.empty || run5.over || run5.dim || run5.cross) wrong.push('fast clicks: ' + JSON.stringify(left) + '\n    ' + run5.notes.join('\n    '));
  }
  // Presses closer together than the page's own way out (60 ms), two and three of them, the last chat slow to come: always the
  // last one, and nothing left pale or behind.
  if (wanted('quick presses')) {
    const slow = C, routes = [chatRoute(A), chatRoute(B), chatRoute(slow), '/notes', '/calendar'];
    await only(routes);
    for (const gap of [20, 40, 60]) for (const way of [[chatRoute(B), chatRoute(slow)], [chatRoute(B), '/notes', chatRoute(slow)], [chatRoute(B), '/notes', '/calendar'], ['/notes', chatRoute(B), chatRoute(slow)]]) {
      await go(chatRoute(A)); demoState.tabMotion.waits = { [slow]: 1500 };
      const at = []; for (const route of way) at.push(await box(tabAt(route)));
      win.webContents.sendInputEvent({ type: 'mouseMove', x: at[0][0], y: at[0][1] }); await delay(180);
      await js('window.__motion.start(2400)'); await delay(40);
      for (const [i, [x, y]] of at.entries()) { if (i) await delay(gap); for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 }); }
      await waitFor('window.__motion.rec.done', 8000); await settled(); await delay(300); delete demoState.tabMotion.waits;
      const last = way.at(-1), name = `${way.length} presses, ${gap} ms apart, to ${way.map(r => r.replace(/^\/chats\/(.).*/, 'chat $1').replace('/', '')).join(', ')}`;
      const found = faults(await js('window.__motion.rec'), { to: await target(last), turned: true });
      const end = await js(`({ classes: [...document.documentElement.classList].filter(c => /fade/.test(c)), pages: document.querySelectorAll('#view-content').length, waiting: document.querySelectorAll('.wt-tab.is-waiting').length,
        pale: [...document.querySelectorAll('#view-content, #chat-messages, .chat-composer-dock, .rd-chat-header')].filter(n => n.getClientRects().length && +getComputedStyle(n).opacity < 1).map(n => (n.id || n.className) + ' ' + getComputedStyle(n).opacity) })`);
      const bad = ['empty', 'over', 'dim', 'cross', 'undone'].filter(k => found[k]), clean = !end.classes.length && end.pages === 1 && !end.waiting && !end.pale.length;
      console.log(`MOTION ${name}: ${bad.map(k => `${k} ${found[k]}`).join(', ') || 'nothing wrong'}, ${clean ? 'nothing left behind' : JSON.stringify(end)}`);
      if (bad.length || !clean) wrong.push(`${name}: ${bad.map(k => `${k} ${found[k]}`).join(', ')} ${clean ? '' : JSON.stringify(end)}\n    ${found.notes.join('\n    ')}`);
      results[name] = { ...found, end, ...(process.env.TAB_MOTION_RECORD ? { record: found.frames && (await js('window.__motion.rec')).frames } : {}) };
    }
    await only(ROUTES);
  }
  // Reduced motion: a plain change, still without an empty page, and nothing slides.
  if (wanted('reduced motion')) {
  await only(ROUTES);
  if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  for (const [name, from, to] of [['chat to chat', chatRoute(A), chatRoute(B)], ['chat to Calendar', chatRoute(A), '/calendar'], ['Calendar to chat', '/calendar', chatRoute(B)]]) {
    await go(from); demoState.tabMotion.wait = 200; const fire = await press(tabAt(to)); await js('window.__motion.start(900)'); fire();
    await waitFor('window.__motion.rec.done', 6000); await settled(); demoState.tabMotion.wait = 0;
    const rec = await js('window.__motion.rec'), calm = faults(rec, { same: from !== '/calendar' && to !== '/calendar', scrolls: to !== '/calendar', to: await target(to), calm: true });
    console.log(`MOTION reduced, ${name}: empty ${calm.empty}, over ${calm.over}, blink ${calm.blink}, dim ${calm.dim}, undone ${calm.undone}`);
    if (calm.empty || calm.over || calm.blink || calm.dim || calm.jump || calm.undone) wrong.push(`reduced motion, ${name}:\n    ${calm.notes.join('\n    ')}`);
    results[`reduced motion, ${name}`] = process.env.TAB_MOTION_RECORD ? { ...calm, record: rec.frames, deltas: rec.deltas } : calm;
  }
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
  }
  const carry = require('./tab-carry-checks.cjs'), hands = { js, win, waitFor, delay, base, demoState, live, press, tabAt, go, only, chatRoute, chats: [A, B, C], made: NEW, chatsOf: CHATS, hanging, settled, wrong, T, report };
  // With TAB_MOTION_REPORT an older build may stop halfway through these: said, and the numbers are still written.
  const part = async (name, run) => { try { results[name] = await run(hands); } catch (error) { if (!report) throw error; wrong.push(`${name} stopped: ${error.message}`); } };
  if (wanted('gone') && carry.gone) await part('gone', carry.gone);
  if (wanted('sent') && carry.sent) await part('sent', carry.sent);
  if (wanted('left') && carry.left) await part('left', carry.left);
  if (wanted('pick') && carry.pick) await part('pick', carry.pick);
  if (wanted('stand') && carry.stand) await part('stand', carry.stand);
  if (wanted('own') && carry.own) await part('own', carry.own);
  if (wanted('kept')) await part('kept', carry.kept);
  if (wanted('carry')) await part('carry', carry);
  if (wanted('typing')) await part('typing', require('./typing-after-switch-checks.cjs'));
  if (process.env.TAB_MOTION_OUT) fs.writeFileSync(process.env.TAB_MOTION_OUT, JSON.stringify(results));
  delete demoState.tabMotion; delete demoState.workspaceOf; demoState.extraSessions = [];
  if (report) { console.log(wrong.length ? 'TAB MOTION REPORT\n' + wrong.join('\n') : 'TAB MOTION REPORT: nothing wrong'); return; }
  assert.equal(wrong.length, 0, 'tab motion:\n' + wrong.join('\n'));
  win.webContents.off('paint', painted);
  if (typing) { console.log('PASS: letters typed right after a change of chat stand in that chat, whole and in their order, or nowhere'); return; }
  console.log(`PASS: tab motion: no picture held over ${IN_MOTION} ms while anything moves or fades, no empty page, nothing over the tabs, nothing that stays blinks, "+" ahead of a new tab, no frame over ${LONGEST.chat} ms between chats and ${LONGEST.page} ms where a page is built, never more than two over 20 ms`);
}
module.exports = Object.assign(run, { backend, faults, unmoved, moving });
