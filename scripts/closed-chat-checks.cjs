// A chat that was closed is let go (2026-12-26): a long chat opened and left 30 times, to another chat and to Home. The page's nodes
// and listeners come back to what they were; one function left behind in a list that outlives the chat view holds the whole chat,
// about 8,000 nodes each time. `ui-smoke.cjs --closed-chat-only`; CLOSED_CHAT_HEAP=<file> also writes the page's heap at the end
// (.heapsnapshot, for the browser's Memory panel: look for a detached #chat-messages and what holds it). The same for the sidebar,
// which is built anew on the way to Bots and back.
// Calls: whole calls in a chat (the call engine itself, with the stand-in microphone, voice and server of chat-call-checks.cjs), fewer of
// them, since each takes two seconds. And each part that hears or speaks by itself, made with functions that hold a mark, used and
// ended: the mark has to go. An audio node lives on after its context is closed, with every function left on it.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { standIns } = require('./chat-call-checks.cjs');

const NOW = Date.now() / 1000, OPENINGS = 30, CALLS = 8;
const LONG = [];
for (let n = 0; n < 26; n++) LONG.push({ role: 'user', content: `Number ${n + 1}, please, a little warmer than the one before.`, ts: NOW - 9000 + n * 100 },
  { role: 'assistant', content: `Here is number ${n + 1}. ${'The light comes from the left and the path stays in view. '.repeat(3)}\n\n- one\n- two\n\n\`\`\`js\nconst n = ${n};\n\`\`\``, ts: NOW - 8990 + n * 100 });
const CHATS = { closed1: ['A long one', LONG], closed2: ['A short one', [{ role: 'user', content: 'A short one.', ts: NOW - 50 }, { role: 'assistant', content: 'That is all of it.', ts: NOW - 40 }]] };

function backend({ state }) {
  return { serve(url, req, res) {
    const chat = state.closedChats && req.method === 'GET' && /^\/api\/sessions\/(closed\d)(\/family)?$/.exec(url.pathname);
    if (!chat) return false;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(chat[2] ? { parent: null, self: null, workspace: { show: false, why: [], made: 0 } }
      : { id: chat[1], title: CHATS[chat[1]][0], model_endpoint_id: 'm1', created_at: NOW - 9000, updated_at: NOW, permission_mode: 'base', messages: CHATS[chat[1]][1] }));
    return true;
  } };
}

// Each part of a call by itself, with the stand-in microphone; answers which of them really heard or spoke. The voice's sound and the
// realtime connection are made up here: a short tone, and a socket that says ready and sends the same tone.
const PARTS = String.raw`(async () => {
  const wait = ms => new Promise(done => setTimeout(done, ms)), until = async ask => { for (let i = 0; i < 100 && !ask(); i++) await wait(50); return !!ask(); };
  const pcm = btoa(String.fromCharCode(...new Uint8Array(Int16Array.from({ length: 2400 }, (_, i) => 3000 * Math.sin(i / 8)).buffer)));
  const marks = window.__callParts = {}, ran = {};
  const part = async (name, run) => { const mark = { rows: new Array(1000).fill(name), count: 0 }; marks[name] = new WeakRef(mark); ran[name] = await run(mark); };
  const [{ createCallRecorder }, { neuralSpeaker }, { realtimeVoice }, { createRecorder }] = await Promise.all(['callRecorder', 'callVoice', 'realtimeVoice', 'voiceInput'].map(name => import('/static/js/' + name + '.js')));
  const { routeContext, volumeNode } = await import('/static/js/callOutput.js');
  await part('recorder', async mark => { const tell = () => { mark.count++; }, one = createCallRecorder({ onLevel: tell, onError: tell }); await one.start(); const heard = await until(() => mark.count); one.close(); return heard; });
  await part('neural', async mark => {
    const tell = () => { mark.count++; }, before = window.fetch;
    window.fetch = async (url, options) => String(url) === '/api/agent-calls/speak' ? new Response(JSON.stringify({ sample_rate: 24000 }) + '\n' + JSON.stringify({ audio: pcm }) + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } }) : before(url, options);
    try { const one = neuralSpeaker({ onStart: tell, onLevel: () => {}, onEnd: () => {}, onError: () => {}, onContext: routeContext, outputNode: volumeNode }, () => ({ provider: 'neural', model: 'm', voice: 'v' }));
      await one.prepare(); one.reset(); one.say('The rating stays visible.'); const spoke = await until(() => mark.count); one.dispose(); return spoke; } finally { window.fetch = before; } });
  await part('realtime', async mark => {
    const tell = state => { if (state === 'speaking') mark.count++; };
    const makeSocket = () => { const socket = { readyState: 1, close() {}, send(text) { if (typeof text === 'string' && JSON.parse(text).type === 'start') setTimeout(() => { socket.onmessage({ data: JSON.stringify({ type: 'ready' }) }); setTimeout(() => socket.onmessage({ data: JSON.stringify({ type: 'audio', data: pcm, rate: 24000, item_id: 'i1' }) }), 100); }, 0); } }; setTimeout(() => socket.onopen(), 0); return socket; };
    const one = realtimeVoice(tell, () => { mark.count += 0; }, () => {}, () => {}, () => {}, { makeSocket }); await one.start('1', 'e1', 'v', false); const spoke = await until(() => mark.count); one.stop(); return spoke; });
  await part('dictation', async mark => { const one = createRecorder({ onPcm: () => { mark.count++; } }); await one.start(); const heard = await until(() => mark.count); await one.stop(); return heard; });
  return ran;
})()`;

module.exports = async ({ js, win, waitFor, delay, navigate, demoState }) => {
  const debug = win.webContents.debugger, mine = !debug.isAttached(); if (mine) debug.attach('1.3');
  const open = async id => { await navigate('chat', { sessionId: id }); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === '${id}' && document.querySelectorAll('#chat-messages .msg').length === ${CHATS[id][1].length}`); };
  const held = async () => {
    await navigate('home'); await delay(2500);
    for (let i = 0; i < 2; i++) { await debug.sendCommand('HeapProfiler.collectGarbage'); await delay(500); }
    const all = Object.fromEntries((await debug.sendCommand('Performance.getMetrics')).metrics.map(one => [one.name, one.value]));
    return { nodes: all.Nodes, listeners: all.JSEventListeners, heap: Math.round(all.JSHeapUsedSize / 104857.6) / 10 };
  };
  const chatThen = next => async () => { await open('closed1'); await delay(300); await next(); await delay(150); };
  const round = async (times, trip) => { for (let i = 0; i < times; i++) await trip(); };
  const ways = { 'a long chat, left for another chat': chatThen(() => open('closed2')), 'a long chat, left for Home': chatThen(() => navigate('home')),
    'a chat with its model popup open, left for Bots and Home': async () => { await open('closed2'); await js("document.querySelector('#chat-model-btn').click(), true"); await waitFor("!!document.querySelector('.chat-model-mep .mep-pop:not([hidden])')"); await navigate('botsHome'); await delay(400); await navigate('home'); await delay(200); },
    'Bots, left for Home': async () => { await navigate('botsHome'); await delay(500); await navigate('home'); await delay(200); } };
  const call = async () => {
    await open('closed1'); await js("document.querySelector('#chat-openmic').click(), true");
    await waitFor("document.querySelector('.chat-call-line')?.placeholder === 'Listening…' && !document.querySelector('.chat-call-bar').hidden", 15000); await delay(200);
    await js("document.querySelector('.chat-call-bar .chat-call-end').click(), true"); await waitFor("document.querySelector('.chat-call-bar').hidden"); await delay(300);
    await navigate('home'); await delay(200);
  };
  demoState.closedChats = true;
  try {
    await debug.sendCommand('Performance.enable');
    const faults = [];
    const count = async (name, trip, times) => {
      await round(3, trip); const start = await held();      // what is loaded once and stays is there now
      await round(times, trip); const end = await held();
      console.log(`  ${times} openings of ${name}: ${start.nodes} to ${end.nodes} nodes, ${start.listeners} to ${end.listeners} listeners, heap ${start.heap} to ${end.heap} MB`);
      for (const what of ['nodes', 'listeners']) if (end[what] > start[what] * 1.05) faults.push(`${name}, ${what}: ${start[what]} to ${end[what]}`);
    };
    for (const [name, trip] of Object.entries(ways)) await count(name, trip, OPENINGS);
    demoState.chatCalls = true; const asked = await js("localStorage.getItem('kairos:call-show-kept')");
    await js("localStorage.setItem('kairos:call-show-kept', 'off'); import('/static/js/chatCall.js').then(m => { m._forgetFeatures(); return true; })");
    await js(standIns.start);
    try {
      await count('a chat with a whole call in it, left for Home', call, CALLS);
      assert.deepEqual(await js(PARTS), { recorder: true, neural: true, realtime: true, dictation: true }, 'each part heard or spoke');
      await delay(600); for (let i = 0; i < 2; i++) { await debug.sendCommand('HeapProfiler.collectGarbage'); await delay(500); }
      const left = await js("Object.entries(window.__callParts).filter(([, mark]) => mark.deref()).map(([name]) => name)");
      console.log(`  parts of a call that are held after their end: ${left.join(', ') || 'none'}`); if (left.length) faults.push(`held after its end: ${left.join(', ')}`);
    } finally {
      await js("import('/static/js/chatCall.js').then(m => { m.liveChatCall()?.controls.hangup(); m._forgetFeatures(); return true; })").catch(() => {}); await delay(300);
      await js(standIns.stop); await js(`delete window.__callParts, ${asked === null ? "localStorage.removeItem('kairos:call-show-kept')" : `localStorage.setItem('kairos:call-show-kept', ${JSON.stringify(asked)})`}, true`); delete demoState.chatCalls;
    }
    if (process.env.CLOSED_CHAT_HEAP) {
      const out = fs.createWriteStream(process.env.CLOSED_CHAT_HEAP), part = (_event, method, params) => { if (method === 'HeapProfiler.addHeapSnapshotChunk') out.write(params.chunk); };
      debug.on('message', part); await debug.sendCommand('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); await delay(1000); debug.off('message', part); await new Promise(done => out.end(done));
    }
    assert.deepEqual(faults, [], 'a closed chat or an old sidebar is held');
  } finally {
    demoState.closedChats = false; if (mine) debug.detach(); await navigate('home');
  }
};
module.exports.backend = backend;
