// What one sees and moves in a call (2.4.0 field reports): `ui-smoke.cjs --call-screen-only`. Made-up words only.
//   room      the caption stands over the prompt bar and never over the chat's last lines
//   once      a finished line stands in the chat once, whichever arrives first: the saved line or the words being said
//   order     a reply the person cuts off stands once, and every reply under its question, also when a saved line is late
//   answer    work finished in a call: the chat's answer is on screen, the spoken line that repeats it is not
//   space     spoken lines stand as close as any two messages of the chat
//   caption   the floating call's bubble and the caption show whole lines, the newest ones when there are many
//   float     Chats', Kip's and a bot's floating call are one piece: look, dragging anywhere, one remembered place, arrow keys
//   working   the call says in plain words what is being done, at once
// CALL_SCREEN_SOFT=1 lists every fault instead of stopping at the first; CALL_SCREEN_PARTS=room,once picks parts;
// CALL_SCREEN_MEASURE=file also measures frames, long tasks and work per second, off and on a call, into that file.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { standIns } = require('./chat-call-checks.cjs');

const T = 1_790_000_000, CHAT = 'cs1', OTHER = 'cs2', q = s => JSON.stringify(s);
const ANSWER = 'The garden list is ready. Tomatoes go in the first bed, beans in the second, and the herbs stay by the door.';
const SPOKEN = `That's done: Make the garden list. ${ANSWER}`;
const LONG = 'First we water the beds by the wall, then the pots near the door get their turn. After that the seeds go in, two in every hole, with a hand of earth on top. '
  + 'The beans want a stick to climb, so we set one beside each plant before it grows. Last of all the herbs move into the light, and the tools go back into the shed until next week.';

function backend({ state }) {
  const long = () => Array.from({ length: state.callScreenLength || 120 }, (_, i) => (i % 2 ? { role: 'assistant', ts: T + i * 60,
    content: `Bed ${i}: **water** in the morning.\n\n- two seeds in every hole\n- a stick beside each plant\n\n\`\`\`js\nconst bed = ${i};\nplant(bed, 'beans');\n\`\`\`\n\nThe rest can wait until the weekend, when the ground is dry again.` }
    : { role: 'user', ts: T + i * 60, content: `What does bed ${i} need this week?` }));
  const chats = { [CHAT]: () => ({ title: 'Garden plan', messages: long() }), [OTHER]: () => ({ title: 'Shed', messages: long().slice(0, 4) }) };
  return { serve(url, req, res) {
    if (!state.callScreen || req.method !== 'GET') return false;
    const id = /^\/api\/sessions\/(cs[12])$/.exec(url.pathname)?.[1];
    if (!id) return false;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id, model_endpoint_id: 'm1', created_at: T, updated_at: T + 300, permission_mode: 'base', ...chats[id]() })); return true;
  } };
}

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, liveBroadcast, root }) => {
  const soft = process.env.CALL_SCREEN_SOFT === '1', faults = [], only = (process.env.CALL_SCREEN_PARTS || '').split(',').filter(Boolean);
  const folder = process.env.CALL_SCREEN_SHOTS || path.join(root, 'data', 'ui-review', 'call-screen'); fs.mkdirSync(folder, { recursive: true });
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(folder, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const check = (ok, words) => { if (ok) return; if (!soft) assert.fail(words); faults.push(words); console.log(`FAULT  ${words}`); };
  const wants = part => !only.length || only.includes(part);
  const open = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
    await delay(500);
  };
  const LIVE = "document.querySelector('.chat-call-bar') && !document.querySelector('.chat-call-bar').hidden";
  const start = async () => { await js(standIns.start); await js("document.querySelector('#chat-openmic').click(), true"); await waitFor(`${LIVE} && document.querySelector('.chat-call-line').placeholder === 'Listening…'`, 20000); await delay(300); };
  const stop = async () => { await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall()?.controls.hangup(); return true; })"); await delay(700); await js(standIns.stop); };
  const callId = () => js("Object.keys(window.__chatCallTest.calls).at(-1)");
  // As the server sends them: the saved line over the live feed, the words over the call's own answer.
  const saved = async (role, content, extra = {}) => { const id = await callId(); liveBroadcast({ type: 'call_line', sessionId: CHAT, callId: id, message: { role, content, ts: T + 9000, call_id: id, call_line: true, ...extra } }); await delay(250); };
  // One turn of the engine, its words let out a piece at a time: say(piece), then over().
  const turn = async (extra = {}) => {
    await js(`(() => { const real = window.fetch, enc = new TextEncoder(); window.fetch = (url, options) => { if (!/\\/turn$/.test(String(url))) return real.call(window, url, options); window.fetch = real;
      return Promise.resolve(new Response(new ReadableStream({ start(c) { const put = v => c.enqueue(enc.encode(JSON.stringify(v) + '\\n'));
        window.__csTurn = { say: delta => put({ type: 'text', delta, ...${JSON.stringify(extra)} }), over() { put({ type: 'done' }); c.close(); } }; } }), { headers: { 'Content-Type': 'application/x-ndjson' } })); }; return true; })()`);
    await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall().controls.send('And now?'); return true; })"); await waitFor('!!window.__csTurn');
    return { say: async text => { await js(`window.__csTurn.say(${q(text)}), true`); await delay(150); }, over: async () => { await js('window.__csTurn.over(), delete window.__csTurn, true'); await delay(400); } };
  };
  const fromEnd = () => js("(() => { const l = document.querySelector('#chat-messages'); return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight); })()");
  const drawn = words => js(`[...document.querySelectorAll('#chat-messages .msg')].filter(n => n.textContent.includes(${q(words)})).length`);
  const surface = snap => js(`import('/static/js/chatCall.js').then(m => { const c = m.mountedChatCall(), now = c.controls()?.snapshot() || { active: true }; c.surface.update({ ...now, ...${JSON.stringify(snap)} }); return true; })`);

  demoState.callScreen = true; demoState.chatCalls = true;
  win.setContentSize(1440, 900); await delay(300);
  await js("['kairos:call-float:inside', 'kairos:call-captions'].forEach(k => localStorage.removeItem(k)), localStorage.setItem('kairos:call-show-kept', 'off'), import('/static/js/chatCall.js').then(m => (m._forgetFeatures(), true))");
  try {
    await js("import('/static/js/botsUi.js').then(m => m.loadBotsCss('/static/css/kip-call.css')).then(() => true)");
    if (['room', 'once', 'order', 'answer', 'space', 'caption', 'working'].some(wants)) {
      await open(CHAT); await start();
      const cap = () => js(`(() => { const c = document.querySelector('.chat-call-captions'), w = c.querySelector('.chat-call-captions-words'), r = c.getBoundingClientRect(), t = w.getBoundingClientRect();
        const last = [...document.querySelectorAll('#chat-messages > .msg')].at(-1), body = last.querySelector('.msg-body').getBoundingClientRect(), list = document.querySelector('#chat-messages');
        const range = document.createRange(); range.selectNodeContents(w); const line = parseFloat(getComputedStyle(w).lineHeight);
        const rows = [...new Set([...range.getClientRects()].map(b => Math.round(b.top)))].map(top => ({ top, bottom: top + line }));
        const box = c.querySelector('.chat-call-captions-view')?.getBoundingClientRect() || r;
        return { shown: !c.hidden && r.height > 0, top: r.top, bottom: r.bottom, lastBottom: body.bottom, atEnd: list.scrollHeight - list.scrollTop - list.clientHeight, bar: document.querySelector('.chat-call-bar').getBoundingClientRect().top,
          cut: rows.filter(l => l.bottom > box.top + 2 && l.top < box.bottom - 2 && (l.top < box.top - 2 || l.bottom > box.bottom + 3)).length, text: w.textContent, end: rows.at(-1)?.bottom <= box.bottom + 3 }; })()`);
      if (wants('room') || wants('caption')) {
        await surface({ state: 'speaking', busy: true });
        await js(`import('/static/js/chatCall.js').then(m => { m.mountedChatCall().surface.reply(${q(LONG)}); return true; })`); await delay(400);
        // Everything said is in the chat, at its end: what the chat shows, the caption does not cover.
        const at = await cap(); await shot('caption-over-chat');
        check(!at.shown || at.lastBottom <= at.top + 1, `room: the caption covers the chat's last lines (last line ends ${Math.round(at.lastBottom)}, caption begins ${Math.round(at.top)})`);
        check(!at.shown || (at.cut === 0 && at.end), `caption: the caption over the prompt bar cuts a line (${JSON.stringify({ cut: at.cut, end: at.end })})`);
        // Reading further up, where the chat does not show what is said, the caption says it, over no line of the chat.
        await js("document.querySelector('#chat-messages').scrollTop -= 1500, true"); await delay(500);
        const up = await cap(); await shot('caption-reading-above');
        check(up.shown, 'room: away from the end the caption still says what is said');
        check(up.cut === 0 && up.end, `caption: the caption cuts a line while reading above (${JSON.stringify({ cut: up.cut, end: up.end })})`);
        const under = await js(`(() => { const c = document.querySelector('.chat-call-captions').getBoundingClientRect(), list = document.querySelector('#chat-messages').getBoundingClientRect(); return list.bottom - c.top; })()`);
        check(under <= 1, `room: while reading above, the caption covers ${Math.round(under)} px of the chat`);
        await js("document.querySelector('#chat-messages').scrollTop = 1e9, true"); await delay(300);
      }
      if (wants('once')) {
        const word = 'The compost is turned and covered again.', ends = [await fromEnd()];
        await saved('assistant', word); const ready = await turn(); await ready.say(word.slice(0, 20)); await ready.say(word.slice(20)); await ready.over(); ends.push(await fromEnd());          // finished work: the line first, then its words
        check(await drawn(word) === 1, `once: a finished line stands in the chat ${await drawn(word)} times (saved line first)`);
        const other = 'The hose is rolled up behind the shed.';
        const told = await turn(); await told.say(other.slice(0, 12)); await told.say(other.slice(12, -1)); await saved('assistant', other); await told.say(other.slice(-1)); await told.over(); ends.push(await fromEnd());
        check(await drawn(other) === 1, `once: a spoken line stands in the chat ${await drawn(other)} times (words, line, words)`);
        await shot('line-once');
        check(ends.every(px => px <= 2), `once: a reader at the end does not stay there while lines come (${ends} px from the end)`);
      }
      if (wants('order')) {
        // The person cuts in while the reply is still written: it stands once, cut off, and every reply stands under its question,
        // whether the saved line comes at once, comes late (while the next reply is said) or never comes.
        const CUT = '[interrupted before any of this reply was heard]';
        const list = n => js(`[...document.querySelectorAll('#chat-messages > .msg')].slice(-${n}).map(m => (m.classList.contains('user') ? 'You: ' : 'Kairos: ') + (m.querySelector('.msg-body')?.textContent || '').trim())`);
        const same = async (want, words) => { const got = await list(want.length); check(JSON.stringify(got) === JSON.stringify(want), `order: ${words}: ${JSON.stringify(got)}`); };
        await saved('user', 'Tell me about the garden.');
        let told = await turn(); await told.say('First the beans. '); await told.say('Then the peas.');
        await saved('assistant', 'First the beans. [interrupted]', { interrupted: true }); await told.over(); await saved('user', 'What about the shed?');
        const next = await turn(); await next.say('The shed '); await next.say('is locked.');
        const first = ['You: Tell me about the garden.', 'Kairos: First the beans. [interrupted]', 'You: What about the shed?', 'Kairos: The shed is locked.'];
        await same(first, 'cut off, then the next reply being said'); await saved('assistant', 'The shed is locked.'); await next.over(); await same(first, 'and when it is saved'); await shot('order-cut-off');
        await saved('user', 'And the gate?'); told = await turn(); await told.say('The gate squeaks.'); await saved('assistant', CUT, { interrupted: true }); await told.over(); await saved('user', 'Never mind. The pond?');
        told = await turn(); await told.say('The pond is full.'); await saved('assistant', 'The pond is full.'); await told.over();
        await same(['You: And the gate?', `Kairos: ${CUT}`, 'You: Never mind. The pond?', 'Kairos: The pond is full.'], 'cut off with nothing heard');
        await saved('user', 'The path?'); told = await turn(); await told.say('The path is wet. Mind it.'); await told.over(); await saved('user', 'And the wall?');
        told = await turn(); await told.say('The wall stands.');
        await same(['You: The path?', 'Kairos: The path is wet. Mind it.', 'You: And the wall?', 'Kairos: The wall stands.'], 'the saved line has not come');
        await saved('assistant', 'The path is wet. [interrupted]', { interrupted: true });
        await same(['You: The path?', 'Kairos: The path is wet. [interrupted]', 'You: And the wall?', 'Kairos: The wall stands.'], 'the saved line comes late');
        await saved('assistant', 'The wall stands.'); await told.over();
        await same(['You: The path?', 'Kairos: The path is wet. [interrupted]', 'You: And the wall?', 'Kairos: The wall stands.'], 'and the next one after it');
        // The call ends with a saved line still missing: no words that were only being said stay behind.
        for (const words of ['The gate is open.', 'The lamp is on.']) { told = await turn(); await told.say(words); await told.over(); await saved('user', 'Go on.'); }
        await js(`document.dispatchEvent(new CustomEvent('kairos:chat-call-summary', { detail: { sessionId: ${q(CHAT)}, record: { id: 'none' } } })), true`); await delay(200);
        const left = await js("document.querySelectorAll('#chat-messages [data-call-reply]').length"); check(left === 0, `order: ${left} replies without a saved line stay when the call ends`);
      }
      if (wants('answer')) {
        await js(`document.dispatchEvent(new CustomEvent('kairos:bg-followup', { detail: { sessionId: ${q(CHAT)}, message: { content: ${q(ANSWER)}, ts: ${T + 9100} } } })), document.querySelector('#chat-messages').scrollTop = 1e9, true`);
        await saved('assistant', SPOKEN, { work_result: true }); const work = await turn({ templated: true, work_result: true }); await work.say(SPOKEN); await delay(250);
        const n = await drawn('Tomatoes go in the first bed'), told = await cap(); await shot('answer-once');
        check(n === 1, `answer: finished work stands in the chat ${n} times`);
        check(!told.shown, 'answer: the caption repeats the answer that is in view'); await work.over();
      }
      if (wants('space')) {
        await saved('user', 'Then water the pots too.'); await saved('assistant', 'I will add the pots.'); await saved('assistant', 'The pots are on the list.'); await saved('user', 'Good, thank you.'); await delay(400);
        const gaps = await js(`(() => { const all = [...document.querySelectorAll('#chat-messages > .msg[data-call-line]')].slice(-4), ink = n => n.querySelector('.msg-body').getBoundingClientRect();
          return all.slice(1).map((n, i) => ({ from: all[i].className, to: n.className, gap: Math.round(ink(n).top - ink(all[i]).bottom), line: Math.round(parseFloat(getComputedStyle(n.querySelector('.msg-body')).lineHeight)) })); })()`);
        await shot('space-between-lines'); console.log('space between lines: ' + JSON.stringify(gaps));
        check(gaps.every(g => g.gap <= 40), `space: up to ${Math.max(...gaps.map(g => g.gap))} px stand empty between two spoken lines`);
      }
      if (wants('working')) {
        await js(`window.__chatCallTest.calls[Object.keys(window.__chatCallTest.calls).at(-1)].jobs = [{ task_id: 'turn-x', title: 'Make the garden list', status: 'running' }], true`);
        await surface({ state: 'thinking', working: true, workTitle: 'Make the garden list' }); await delay(200);
        const said = await js("document.querySelector('.chat-call-line').placeholder");
        check(/garden list/i.test(said), `working: the call bar says only "${said}" while the garden list is being made`);
        liveBroadcast({ type: 'turn_snapshot', sessionId: CHAT, turn: null }); await delay(50);
      }
      await stop();
    }
    if (wants('caption') || wants('float')) {
      // The floating call as the desktop window and every other page draw it (chatCallFloat.js), with long words in it.
      const bubble = await js(`(async () => { const { mountCallFloat } = await import('/static/js/chatCallFloat.js'); const say = new Set();
        const adapter = { snapshot: () => ({ active: true, line: { state: 'speaking' } }), subscribe: () => () => {}, bubbles: fn => { say.add(fn); return () => say.delete(fn); }, toggleMic() {}, toggleVoice() {}, send: () => true, hangup() {}, back() {},
          devices: { mics: async () => [], speakers: async () => [], volume: async () => 1, setVolume() {}, chooseMic() {}, chooseSpeaker() {} } };
        const f = window.__csFloat = mountCallFloat({ adapter, placeKey: 'cs:none' }); const words = ${q(LONG)}.split(' ');
        const read = () => { const b = f.root.querySelector('.chat-call-float-bubble'), view = b.querySelector('.chat-call-float-words') || b, box = view === b ? b.getBoundingClientRect() : view.getBoundingClientRect();
          const range = document.createRange(); range.selectNodeContents(b); const line = parseFloat(getComputedStyle(b).lineHeight), tops = [...new Set([...range.getClientRects()].filter(r => r.height && r.height < 30).map(r => Math.round(r.top)))];
          const rows = tops.map(top => ({ top, bottom: top + line })), seen = rows.filter(r => r.bottom > box.top + 4 && r.top < box.bottom - 4);
          return { h: Math.round(b.getBoundingClientRect().height), rows: rows.length, seen: seen.length, cut: seen.filter(r => r.top < box.top - 4 || r.bottom > box.bottom + 4).length, end: rows.at(-1).bottom <= box.bottom + 4 }; };
        const out = []; for (const n of [4, 20, words.length]) { for (const fn of say) fn({ who: 'kairos', text: words.slice(0, n).join(' '), turn: 'k1' }); await new Promise(r => setTimeout(r, 120)); out.push(read()); } return out; })()`);
      await shot('float-caption'); console.log('floating caption: ' + JSON.stringify(bubble));
      check(bubble.every(b => b.cut === 0), `caption: the floating call's caption cuts ${Math.max(...bubble.map(b => b.cut))} line at its edge`);
      check(bubble.every(b => b.end), 'caption: the newest words are not in the floating call\'s caption');
      check(bubble[0].h < bubble[1].h, 'caption: the caption grows with the text');
      await js('window.__csFloat.remove(), true');
    }
    if (wants('float')) {
      // Each call in turn: its floating piece away from its page, dragged by its face to the middle, gone, and shown again.
      const drag = `const send = (n, type, x, y) => n.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true, clientX: x, clientY: y, screenX: x, screenY: y }));
        const drop = async (n, dx, dy) => { const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; send(n, 'pointerdown', x, y); for (let i = 1; i <= 4; i++) { send(n, 'pointermove', x + dx * i / 4, y + dy * i / 4); await new Promise(f => setTimeout(f, 16)); } send(n, 'pointerup', x + dx, y + dy); await new Promise(f => setTimeout(f, 60)); };`;
      const PIECE = ".chat-call-float[data-where='inside']", LIGHT = '.chat-call-float-light';
      const at = `(() => { const n = document.querySelector(${q(PIECE)}); if (!n) return null; const r = (n.querySelector('.chat-call-float-row') || n).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), keys: [...n.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.getAttribute('aria-label')) }; })()`;
      const move = async (dx, dy) => { await js(`(async () => { ${drag} await drop(document.querySelector(${q(PIECE)}).querySelector(${q(LIGHT)}), ${dx}, ${dy}); return true; })()`); return js(at); };
      const key = async (name, shift = false) => { await js(`(() => { const n = document.querySelector(${q(PIECE)}).querySelector(${q(LIGHT)}); n.focus(); n.dispatchEvent(new KeyboardEvent('keydown', { key: ${q(name)}, shiftKey: ${shift}, bubbles: true, cancelable: true })); return true; })()`); return js(at); };
      const near = (a, b) => !!a && !!b && Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2;
      await open(CHAT); await start(); await navigate('calendar'); await waitFor(`!!${at}`); await delay(400);
      const first = await js(at), chat = await move(-500, -300), chatKey = await key('ArrowLeft'); await shot('float-chat');
      check(near(chat, { x: first.x - 500, y: first.y - 300 }), 'float: a chat\'s floating call goes where it is dropped');
      check(near(chatKey, { x: chat.x - 16, y: chat.y }), 'float: a chat\'s floating call moves with the arrow keys');
      const kept = await js(at); await open(CHAT); await stop();
      // Kip's and a bot's call, as kipCall.js shows them on another page.
      for (const [id, label] of [['', 'Kip'], ['cs-bot', 'a bot']]) {
        await js(`(async () => { const m = await import('/static/js/kipCall.js'), { el } = await import('/static/js/api.js'); const T = m._slot(${q(id)}); const host = el('div', { class: 'is-designed kcl-host' }); document.body.append(host);
          const controls = { isActive: () => true, snapshot: () => T.live.last, toggleMic() {}, toggleVoice() {}, hangup() {}, send: () => true, devices: {} };
          T.live.call = { controls, dispose() {} }; T.live.agentId = ${q(id)}; const page = m.mountKipCall({ page: host, agentId: ${q(id)}, name: () => ${q(id ? 'Fern' : 'Kip')}, face: size => el('span', { style: 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;background:#b8893b;display:block' }), controls: () => controls, start() {} });
          T.proxy.update({ active: true, state: 'listening', startedAt: Date.now(), hearing: '' }); page.dispose(); host.remove(); window.__csKip = { T }; return true; })()`);
        await waitFor(`!!${at}`); await delay(500);
        const shown = await js(at), was = await js(at); await shot(`float-${id || 'kip'}`);
        check(near(shown, kept), `float: ${label}'s floating call does not stand where the person put the call (${JSON.stringify(shown && [shown.x, shown.y])} against ${JSON.stringify([kept.x, kept.y])})`);
        check(shown.h === first.h && Math.abs(shown.w - first.w) <= 2, `float: ${label}'s floating call is ${shown.w} x ${shown.h}, a chat's ${first.w} x ${first.h}`);
        const moved = await move(120, 90);
        check(near(moved, { x: was.x + 120, y: was.y + 90 }), `float: ${label}'s floating call dropped 120 right and 90 down stands ${moved.x - was.x} right and ${moved.y - was.y} down`);
        const byKey = await key('ArrowUp');
        check(near(byKey, { x: moved.x, y: moved.y - 16 }), `float: ${label}'s floating call does not move with the arrow keys`);
        await move(-120, -74);
        await js("(() => { const { T } = window.__csKip; T.proxy.update({ active: false, state: 'ended' }); T.live.away?.dispose(); T.live.away = null; T.live.call = null; T.live.last = null; T.live.target = null; delete window.__csKip; return true; })()");
      }
    }
    if (process.env.CALL_SCREEN_MEASURE) await measure({ js, win, waitFor, delay, navigate, open, start, stop, file: process.env.CALL_SCREEN_MEASURE });
  } finally {
    await js(standIns.stop).catch(() => {});
    await js("['kairos:call-float:inside', 'kairos:call-show-kept'].forEach(k => localStorage.removeItem(k)), true").catch(() => {});
    demoState.callScreen = demoState.chatCalls = false;
  }
  if (faults.length) console.log(`${faults.length} faults`);
  return faults;
};

// Frames, long tasks and the page's work per second over `seconds`, five rounds each, medians and the slowest.
async function measure({ js, win, waitFor, delay, navigate, open, start, stop, file }) {
  const rounds = Number(process.env.CALL_SCREEN_ROUNDS || 5), seconds = Number(process.env.CALL_SCREEN_SECONDS || 6), cdp = win.webContents.debugger, results = {};
  const mine = !cdp.isAttached(); if (mine) cdp.attach('1.3'); await cdp.sendCommand('Performance.enable');
  const numbers = async () => Object.fromEntries((await cdp.sendCommand('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  // The words arrive as a model writes them (one every 45 ms); the voice's level as callVoice.js tells it: by its clock, or at every frame.
  const clock = /requestAnimationFrame\(measure\)/.test(fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callVoice.js'), 'utf8')) ? 'requestAnimationFrame' : '(next => setTimeout(next, 100))';
  const talk = `(async () => { const t = window.__chatCallTest; const words = (${q(LONG)} + ' ').repeat(3).split(' '); let n = 0, text = '', alive = true;
    const real = window.fetch; window.fetch = async (url, options) => { if (!/\\/turn$/.test(String(url)) || !t) return real.call(window, url, options); const enc = new TextEncoder();
      return new Response(new ReadableStream({ async start(c) { for (const w of words) { if (!alive) break; c.enqueue(enc.encode(JSON.stringify({ type: 'text', delta: w + ' ' }) + '\\n')); await new Promise(r => setTimeout(r, 45)); } c.enqueue(enc.encode(JSON.stringify({ type: 'done' }) + '\\n')); c.close(); } }), { headers: { 'Content-Type': 'application/x-ndjson' } }); };
    const mod = await import('/static/js/chatCall.js'), level = () => { if (!alive) return; const v = (.5 + .5 * Math.sin(performance.now() / 90)).toFixed(3); mod.mountedChatCall()?.surface.level('--word', v); document.dispatchEvent(new CustomEvent('kairos:chat-call-level', { detail: { name: '--word', value: v } })); ${clock}(level); }; ${clock}(level);
    return { stop() { alive = false; window.fetch = real; } }; })().then(t => { window.__csTalk = t; return true; })`;
  // The graphics process's share of one processor core over the time since the last reading: what blur and masks cost outside the page.
  const gpu = () => require('electron').app.getAppMetrics().find(m => m.type === 'GPU')?.cpu.percentCPUUsage || 0;
  const one = async () => {
    // The work first, with nothing here asking for a frame (that alone has the page work out all that moves); then the frames.
    gpu(); const before = await numbers();
    const slow = await js(`(async () => { const long = []; const o = new PerformanceObserver(l => long.push(...l.getEntries().map(e => e.duration))); o.observe({ type: 'longtask' }); await new Promise(r => setTimeout(r, ${seconds * 1000})); o.disconnect(); return { long: long.length, longest: Math.max(0, ...long) }; })()`);
    const share = gpu(), after = await numbers(), per = name => (after[name] - before[name]) * 1000 / seconds;
    const seen = await js(`(async () => { const gaps = []; let last = performance.now(), on = true;
      const tick = now => { gaps.push(now - last); last = now; if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick); await new Promise(r => setTimeout(r, 2000)); on = false; gaps.shift(); gaps.sort((a, b) => a - b);
      return { frames: gaps.length / 2, p95: gaps[Math.floor(gaps.length * .95)], worst: gaps.at(-1), late: gaps.filter(g => g > 34).length }; })()`);
    return { ...seen, ...slow, gpu: share, task: per('TaskDuration'), script: per('ScriptDuration'), layout: per('LayoutDuration'), style: per('RecalcStyleDuration'), layouts: (after.LayoutCount - before.LayoutCount) / seconds };
  };
  const only = (process.env.CALL_SCREEN_RUNS || '').split('|').filter(Boolean);
  const run = async (name, begin, end = async () => {}) => {
    if (only.length && !only.some(part => name.includes(part))) return;
    const moving = `[...document.getAnimations().filter(a => a.playState === 'running').reduce((m, a) => { const n = a.effect?.target, k = (a.animationName || 'transition ' + a.transitionProperty) + ' ' + (n?.className?.baseVal ?? n?.className ?? n?.tagName) + (a.effect?.pseudoElement || ''); return m.set(k, (m.get(k) || 0) + 1); }, new Map())].map(([k, n]) => k + ' x' + n)`;
    const all = []; for (let i = 0; i < rounds; i++) { await begin(); await delay(500); if (!i && process.env.CALL_SCREEN_MOVING) console.log(`MOVING ${name}: ${(await js(moving)).join(' | ')}`); all.push(await one()); await end(); await delay(300); }
    const out = {}; for (const k of Object.keys(all[0])) { const v = all.map(r => r[k]).sort((a, b) => a - b), high = k !== 'frames'; out[k] = { median: +v[v.length >> 1].toFixed(1), slowest: +(high ? v.at(-1) : v[0]).toFixed(1) }; }
    results[name] = out; console.log(`MEASURE ${name}: ${Object.entries(out).map(([k, v]) => `${k} ${v.median} (${v.slowest})`).join(', ')}`);
  };
  const say = async () => { await js(talk); await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall().controls.send('Tell me about the beds.'); return true; })"); await delay(300); };
  const quiet = async () => { await js('window.__csTalk?.stop(), true'); await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall()?.controls.stop(); return true; })"); };
  try {
    await open(CHAT); await run('no call, long chat', async () => {});
    await start(); await run('call, listening', async () => {});
    await run('call, speaking', say, quiet);
    // CALL_SCREEN_WITHOUT: { name: css or js } parts switched off one at a time, to find what costs.
    for (const [name, off] of Object.entries(JSON.parse(process.env.CALL_SCREEN_WITHOUT || '{}'))) {
      await js(off.startsWith('js:') ? off.slice(3) : `(() => { const s = document.createElement('style'); s.id = 'cs-off'; s.textContent = ${q(off)}; document.head.append(s); return true; })()`);
      await run(`speaking without ${name}`, say, quiet); await js("document.getElementById('cs-off')?.remove(), true");
    }
    await navigate('calendar'); await run('call, speaking, on another page', say, quiet);
    await open(CHAT); await stop();
    // Kip's own call screen, the stage over the page: at rest, and with his voice's level at every frame and his words as they come.
    await js(`(async () => { const m = await import('/static/js/kipCall.js'), { el } = await import('/static/js/api.js'); const T = m._slot(''), host = el('div', { class: 'is-designed kcl-host', style: 'position:absolute;inset:0' });
      // As on Kip's page: the body has the Bots scope, the sky shows, and the page under it is away.
      const wrap = el('div', { style: 'position:fixed;inset:0;z-index:60' }, host), html = document.documentElement, view = html.dataset.view, mode = document.body.getAttribute('data-app-mode'), away = el('style', { text: '#content{visibility:hidden}' });
      document.body.setAttribute('data-app-mode', 'bots'); html.dataset.view = 'kip'; document.head.append(away); document.body.append(wrap);
      const controls = { isActive: () => true, snapshot: () => T.live.last, toggleMic() {}, toggleVoice() {}, hangup() {}, send: () => true, devices: {} }; T.live.call = { controls, dispose() {} }; T.live.agentId = '';
      const page = m.mountKipCall({ page: host, agentId: '', name: () => 'Kip', face: size => el('span', { style: 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;background:#b8893b;display:block' }), controls: () => controls, start() {} });
      const at = Date.now(); let alive = false;
      window.__csStage = { rest() { alive = false; T.proxy.reply(''); T.proxy.update({ active: true, state: 'listening', startedAt: at, hearing: '' }); },
        talk() { alive = true; T.proxy.update({ active: true, state: 'speaking', busy: true, startedAt: at, hearing: '' }); const words = (${q(LONG)} + ' ').repeat(3).split(' '); let n = 0;
          const level = () => { if (!alive) return; T.proxy.level('--word', (.5 + .5 * Math.sin(performance.now() / 90)).toFixed(3)); ${clock}(level); }, word = () => { if (!alive) return; T.proxy.reply(words.slice(0, n += 1).join(' ')); setTimeout(word, 45); }; level(); word(); },
        end() { alive = false; T.proxy.update({ active: false, state: 'ended' }); page.dispose(); T.live.away?.dispose(); T.live.away = T.live.call = T.live.last = T.live.target = null; wrap.remove(); away.remove(); html.dataset.view = view; if (mode === null) document.body.removeAttribute('data-app-mode'); else document.body.setAttribute('data-app-mode', mode); delete window.__csStage; } };
      window.__csStage.rest(); return true; })()`); await delay(800);
    if (process.env.CALL_SCREEN_SHOTS) { await js('window.__csStage.talk(), true'); await delay(900); fs.writeFileSync(path.join(process.env.CALL_SCREEN_SHOTS, 'stage-speaking.png'), (await win.webContents.capturePage()).toPNG()); await js('window.__csStage.rest(), true'); }
    await run("Kip's stage, listening", async () => {}); await run("Kip's stage, speaking", () => js('window.__csStage.talk(), true'), () => js('window.__csStage.rest(), true'));
    for (const [name, off] of Object.entries(JSON.parse(process.env.CALL_SCREEN_STAGE_WITHOUT || '{}'))) {
      await js(`(() => { const s = document.createElement('style'); s.id = 'cs-off'; s.textContent = ${q(off)}; document.head.append(s); return true; })()`);
      await run(`Kip's stage, listening, without ${name}`, async () => {});
      await run(`Kip's stage, speaking, without ${name}`, () => js('window.__csStage.talk(), true'), () => js('window.__csStage.rest(), true')); await js("document.getElementById('cs-off')?.remove(), true");
    }
    await js('window.__csStage.end(), true');
  } finally { if (mine) cdp.detach(); }
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
}
module.exports.backend = backend;
