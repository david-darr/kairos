// Find in chat brings its hit into view (static/js/chatFind.js), in a long chat: older messages have a guessed height until
// they come near the screen (chat.css content-visibility), so a place worked out once is the wrong one. Run with
// `ui-smoke.cjs --chat-find-only`.
//   chats     64 and 200 messages, open for 3 s: a hit near the start, in the middle, at the edge of the newest 24 and at the end is
//             in the window, can be seen, and stands still there.
//   tall      words near the start and the end of a code block taller than the window; a chat searched the moment it opens.
//   steps     Next from the newest to the oldest and on, Previous back to the newest and on: each hit in the window.
//   movement  a hit in what is laid out already is moved to, one further away is gone to at once; reduced motion: always at once.
//   person    someone who scrolls while the hit is being brought in stays where they scrolled to.
//   bots      the same bar in a bot's chat and on Kip's page, also when the page draws its older messages while it goes up.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

const T0 = 1_790_000_000;
const WORDS = [
  'The kiln log shows three firings this week. The second one ran forty degrees hot for an hour, which is why the glaze crawled on the wide bowls.',
  'I would keep the same schedule and only shorten the hold at the top. The clay body does not need it, and the blue breaks better with less heat.',
  'Two shelves are still free. If the small cups go in on Thursday, the whole order is done before the market opens on Saturday.',
];
const mark = i => `mark-${String(i).padStart(3, '0')}`;
const messages = count => Array.from({ length: count }, (_, i) => i % 2
  ? { role: 'assistant', ts: T0 + i * 10, content: `## Firing ${i}\n\n${WORDS[i % 3]}\n\n- ${WORDS[(i + 1) % 3]}\n- ${WORDS[(i + 2) % 3]}\n\n\`\`\`python\nfiring = {"cone": ${i}, "hold": 12}\nprint(firing)\n\`\`\`\n\n${Array.from({ length: i % 5 }, (_, n) => WORDS[n % 3]).join('\n\n')}\n\nThis reply is ${mark(i)}.` }
  : { role: 'user', ts: T0 + i * 10, content: `This question is ${mark(i)}. ${WORDS[i % 3]}` });
const CHATS = { cf64: 64, cf200: 200 };
const TALL = `Here is the whole log.\n\n\`\`\`text\n${Array.from({ length: 160 }, (_, i) => `line ${i}${[8, 150].includes(i) ? ' kilntop' : ''}`).join('\n')}\n\`\`\``;   // in cf64's messages 6 and 62

function backend({ state }) {
  return { serve(url, req, res) {
    const id = state.chatFind && req.method === 'GET' && url.pathname.match(/^\/api\/sessions\/(cf\d+)$/)?.[1];
    if (!id || !CHATS[id]) return false;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id, title: 'Kiln schedule', model_endpoint_id: 'm1', created_at: T0, updated_at: T0 + 9000, permission_mode: 'base', messages: messages(CHATS[id]).map((m, i) => id === 'cf64' && [5, 61].includes(i) ? { ...m, content: `${TALL}\n\nThis reply is ${mark(i)}.` } : m) }));
    return true;
  } };
}

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, base }) => {
  const q = JSON.stringify, wrong = [];
  const check = (name, fn) => { try { fn(); } catch (error) { wrong.push(`${name}: ${String(error.message).slice(0, 500)}`); console.log('NOT RIGHT ' + wrong.at(-1)); } };
  const emulate = features => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features });
  // The current hit against the window of its chat: `seen` is whether that very place is what the page shows there.
  const HIT = `(() => { const r = [...(CSS.highlights.get('chat-find-current') || [])][0], count = document.querySelector('.chat-find:not([hidden]) .chat-find-count')?.textContent;
    const box = document.querySelector(window.__scroller).getBoundingClientRect(), top = Math.round(document.querySelector(window.__scroller).scrollTop);
    const b = r?.startContainer.isConnected && r.getClientRects()[0]; if (!b) return { count, top, lost: true };
    const on = document.caretRangeFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.startContainer;
    return { count, top, at: Math.round(b.top - box.top), tall: Math.round(box.height), inside: b.top >= box.top && b.bottom <= box.bottom, seen: on === r.startContainer }; })()`;
  // Nothing moves any more: 20 frames in a row in the same place.
  const still = () => js(`(async () => { const n = document.querySelector(window.__scroller), until = performance.now() + 6000; let last = null, same = 0;
    while (same < 20 && performance.now() < until) { await new Promise(requestAnimationFrame); if (n.scrollTop === last) same++; else { same = 0; last = n.scrollTop; } } return same >= 20; })()`);
  const hit = async (name, count) => {
    await delay(200); const quiet = await still(), first = await js(HIT); await delay(500); const later = await js(HIT);
    check(name, () => { assert.ok(quiet, 'the page never stands still');
      assert.ok(first.inside && first.seen, `the hit is not in the window: ${JSON.stringify(first)}`);
      assert.ok(Math.abs(later.at - first.at) <= 1, `the hit moved on by itself: ${first.at} to ${later.at}`);
      if (count) assert.equal(first.count, count); });
    return first;
  };
  const find = async words => {
    await js(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await waitFor("!!document.querySelector('.chat-find:not([hidden])')", 4000);
    await js(`(() => { const n = document.querySelector('.chat-find:not([hidden]) .chat-find-input'); n.value = ${q(words)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  };
  const step = label => js(`document.querySelector('.chat-find:not([hidden]) button[aria-label="${label} match"]').click(), true`);
  // Emptied first: opened again, the bar looks for the words it still has.
  const close = () => js(`(() => { const n = document.querySelector('.chat-find:not([hidden])'); if (!n) return; n.querySelector('.chat-find-input').value = ''; n.querySelector('button[aria-label="Close find"]').click(); })(), true`);
  const toEnd = async () => { await js("(() => { const n = document.querySelector(window.__scroller); n.scrollTop = n.scrollHeight; return true; })()"); await still(); };
  const open = async (id, wait = true) => {
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    await js("window.__scroller = '#chat-messages'; true");
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length === ${CHATS[id]}`);
    if (wait) await delay(3000); if (wait) await waitFor("!document.querySelector('#chat-messages [data-deferred]')");
  };
  const steps = async (name, total) => {
    await toEnd(); await find('mark-'); await hit(`${name}: many hits, the newest first`, `${total} of ${total}`);
    await step('Next'); await hit(`${name}: Next, from the newest to the oldest`, `1 of ${total}`);
    await step('Next'); await hit(`${name}: Next again`, `2 of ${total}`);
    await step('Previous'); await step('Previous'); await hit(`${name}: Previous, from the oldest to the newest`, `${total} of ${total}`);
    for (let i = 0; i < 30; i++) await step('Previous');
    await hit(`${name}: thirty times Previous, quickly`, `${total - 30} of ${total}`); await close();
  };
  const attached = win.webContents.debugger.isAttached(); if (!attached) win.webContents.debugger.attach('1.3');
  demoState.chatFind = true;
  try {
    win.setContentSize(1440, 900);
    for (const [id, count] of Object.entries(CHATS)) {
      for (const at of [2, 9, Math.floor(count / 2), count - 27, count - 23, count - 2]) {
        await open(id); await find(mark(at)); await hit(`${count} messages, a hit in message ${at + 1}`, '1 of 1');
      }
      await open(id); await steps(`${count} messages`, count);
    }
    for (const at of [9, 101]) { await open('cf200', false); await find(mark(at)); await hit(`200 messages just opened, a hit in message ${at + 1}`, '1 of 1'); }
    await open('cf64'); await find('kilntop');   // words near the start and the end of a block taller than the window
    for (const [i, count] of ['4 of 4', '3 of 4', '2 of 4', '1 of 4'].entries()) { if (i) await step('Previous'); await hit(`a tall block, hit ${count}`, count); }
    // How it gets there: the places the page passes through, frame by frame.
    const moves = async at => { await toEnd(); await js("(() => { const n = document.querySelector(window.__scroller), seen = window.__seen = []; const look = () => { if (window.__seen !== seen) return; seen.push(Math.round(n.scrollTop)); requestAnimationFrame(look); }; look(); return true; })()");
      await find(mark(at)); await delay(1500); const way = await js("(() => { const s = window.__seen; window.__seen = null; return s.filter((v, i) => i && v !== s[i - 1]); })()"); await hit(`on the way to message ${at + 1}`); await close(); return way; };
    await open('cf64');
    const near = await moves(58), far = await moves(9);
    check('a hit in what is laid out is moved to', () => assert.ok(near.length >= 8, near.join(', ')));
    check('a hit far away is gone to at once', () => assert.ok(far.length >= 1 && far.length <= 5, far.join(', ')));
    await emulate([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    const calm = await moves(58), calmFar = await moves(9);
    await emulate([]);
    check('reduced motion: at once', () => assert.ok(calm.length === 1 && calmFar.length <= 5, `${calm.join(', ')} | ${calmFar.join(', ')}`));
    // The person scrolls in the frame after the press: they stay where they are.
    for (const frames of [0, 1, 2]) {
      await open('cf200'); await find('mark-'); await hit('before the person scrolls');
      const own = await js(`(async () => { const n = document.querySelector(window.__scroller); document.querySelector('.chat-find:not([hidden]) button[aria-label="Next match"]').click();
        for (let i = 0; i < ${frames}; i++) await new Promise(requestAnimationFrame);
        n.dispatchEvent(new WheelEvent('wheel', { deltaY: 1600, bubbles: true, cancelable: true })); n.scrollTo({ top: 1600, behavior: 'instant' }); return n.scrollTop; })()`);
      await delay(700); const after = await js(HIT);
      check(`someone who scrolls after ${frames} frames is not pulled back`, () => assert.ok(own > 1500 && !after.inside && after.top > 900, JSON.stringify({ own, after })));
    }
  } finally {
    demoState.chatFind = false; await emulate([]).catch(() => {}); if (!attached) win.webContents.debugger.detach();
  }

  // The same bar in a bot's chat and on Kip's page.
  const store = () => require('./fixtures/bots-chat-backend.cjs').latest;
  const call = (route, method, body) => js(`fetch(${q(route)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsFdBot: undefined, botsFdWork: { tasks: [], up_next: [], coming_up: [], log: [], watch: { state: 'idle', enabled: true }, reports: {} } });
  try {
    demoState.botsLive = true; demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    await call('/api/front-desk/ensure', 'POST', {});
    demoState.botsFdBot.page = { designed: true, notices: true, reminders: true, contact_rules: true, prep_status: true };
    await call('/api/front-desk/onboarding', 'POST', { action: 'skip_all' });
    const kip = (await call('/api/front-desk/companion', 'GET')).body.main_thread_id, bot = demoState.botsCore.agents.find(a => a.id !== demoState.botsFdBot?.agent?.id && !a.companion).id;
    const long = messages(200).map(({ ts: _ts, ...m }) => m);
    const thread = (await call(`/api/agents/${bot}/threads`, 'POST', { title: 'Kiln schedule' })).body.id;
    store().seed(thread, long); store().seed(kip, long);
    await js("import('/static/js/kipCompanion.js').then(m => m.refreshCompanion()).then(() => true)");
    const shown = () => js("document.querySelectorAll('.bots-log .bots-msg').length");
    const pages = { "a bot's chat": () => navigate('botsShell', { agentId: bot, sessionId: thread }), "Kip's page": () => js("document.querySelector('.rd-kip-row').click(), true") };
    for (const [name, go] of Object.entries(pages)) {
      const fresh = async () => {
        await js("localStorage.setItem('kairos:app-mode', 'kairos'); true");   // a reload opens the mode it was left in
        await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
        await js("window.__scroller = '.bots-transcript'; true");
        if (name === "Kip's page") await waitFor("!!document.querySelector('.rd-kip-row:not([hidden])')");
        else await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
        await go(); await waitFor("document.querySelectorAll('.bots-log .bots-msg').length > 30", 10000); await delay(3000);
      };
      await fresh(); const first = 200 - await shown();
      for (const at of [first + 1, first + 6, Math.floor((first + 200) / 2), 177, 198]) {
        await fresh(); await find(mark(at)); await hit(`${name}, a hit in message ${at + 1} (from ${first + 1})`, '1 of 1');
      }
      await fresh(); await toEnd(); await find('mark-'); await hit(`${name}: many hits, the newest first`);
      await step('Next'); await hit(`${name}: Next, from the newest to the oldest`);
      const now = await js(`({ count: document.querySelector('.chat-find:not([hidden]) .chat-find-count').textContent, marks: CSS.highlights.get('chat-find').size, shown: document.querySelectorAll('.bots-log .bots-msg').length })`);
      check(`${name}: older messages came in, and all that is shown is searched`, () => { assert.ok(now.shown > 50, q(now)); assert.equal(now.marks, now.shown); assert.equal(now.count, `${now.shown - 49} of ${now.shown}`); });
      await step('Next'); await hit(`${name}: Next again`);
      await toEnd(); await step('Previous'); await hit(`${name}: Previous`); await close();
      // A slow server: the older messages come long after the hit stood still, and the page is drawn anew around it. Someone who has
      // scrolled away by then stays away.
      const answers = page => `/api/bot-chat/${page === "Kip's page" ? kip : thread}/messages`;
      for (const leaves of [false, true]) {
        await fresh(); demoState.slow = { [answers(name)]: 1500 };
        await toEnd(); await find('mark-'); await hit(`${name}, slow server: the newest first`); await step('Next'); await delay(900);
        const before = await js("(window.__old = document.querySelector('.bots-log .bots-msg'), document.querySelectorAll('.bots-log .bots-msg').length)");
        if (leaves) await js("(() => { const n = document.querySelector(window.__scroller); n.dispatchEvent(new WheelEvent('wheel', { deltaY: 1600, bubbles: true })); n.scrollTo({ top: 2400, behavior: 'instant' }); return true; })()");
        await waitFor('!window.__old.isConnected', 5000); demoState.slow = null;
        if (!leaves) { const late = await hit(`${name}: older messages that come late`); check(`${name}: counted anew`, () => assert.ok(before === 50 && Number(late.count.split(' ')[0]) > 1, q({ before, late }))); }
        else { await delay(700); const away = await js(HIT); check(`${name}: older messages that come late to someone who scrolled away`, () => assert.ok(!away.lost && !away.inside, q(away))); }
        await close();
      }
    }
  } finally { await restore(); }
  assert.deepEqual(wrong, [], `Find in chat:\n${wrong.join('\n')}`);
};
module.exports.backend = backend;
