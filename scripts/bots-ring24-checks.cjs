// Calls on the 2.4.0 Bots pages (host feature bots_redesign, on by default), with the real call engine (agentCall.js): a ring
// answered with no tap, the page's Call button, a refused microphone. Its elder, bots-ring-answer-checks.cjs, holds the same on
// the call screen of the pages before. Synthetic device audio only: no microphone, no server.
//   node scripts/run-electron-test.cjs ui-smoke --bots-ring24-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, demoState, capture, liveRuns, liveBroadcast, liveFinish }) => {
  const q = JSON.stringify;
  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsVoice: {
    callsEnabled: true, catalog: { voices: [], models: [] }, notes: {}, counter: 0, log: [],
    engine: { url: '', protocol: 'kokoro', voices: [], models: [], error: 'Kokoro is not downloaded.' },   // an ordinary install: the computer's own voice speaks
  } });
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, {method:${q(method)},headers:{'Content-Type':'application/json'},body:${body ? q(JSON.stringify(body)) : 'undefined'}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const name = 'Juno';   // the check has its own store of bots (isolateBotsCheck)
  const calls = () => Object.values(demoState.botsVoice.calls || {});
  // The page's own call: the stage (kipCall.js .kcl) while it is on, and the setup card over the prompt bar while something stops it.
  const stage = "document.querySelector('.bv-chat .kcl')", live = `(!!${stage} && !${stage}.hidden && /listening/i.test(${stage}.querySelector('.kcl-status').textContent))`;
  const card = "[...document.querySelectorAll('.bv-chat .chat-call-setup')].find(n => n.getClientRects().length)";
  const oldScreen = "[...document.querySelectorAll('dialog.agent-call')].some(d => d.open && !d.classList.contains('is-headless'))";
  const press = (root, label) => js(`(() => { const n = [...${root}.querySelectorAll('button')].find(b => b.getClientRects().length && (b.textContent.trim() === ${q('LABEL')} || b.getAttribute('aria-label') === ${q('LABEL')})); if (!n) throw new Error('no button LABEL'); n.click(); return true; })()`.replaceAll('LABEL', label));
  // The model the call talks on: one small line under the status while bot_model_choice is on, nothing while it is off.
  const modelLine = `(() => { const n = ${stage}.querySelector('.kcl-model'), r = n.getBoundingClientRect(), s = ${stage}.querySelector('.kcl-status').getBoundingClientRect(); return n.hidden ? '' : { text: n.textContent, seen: r.width > 0 && r.height > 0 && r.top >= s.bottom - 1 }; })()`;
  const hangUp = async () => { await press(stage, 'End call'); await waitFor(`${stage}.hidden`); };
  const answerRing = id => js(`import('/static/js/ringHost.js').then(m=>{m.setPendingRing({id:${q(id)},agentId:window.__ringCheck.botId,reason:'Just calling to say hi.',name:${q(name)}});document.dispatchEvent(new CustomEvent('kairos:ring-answered',{detail:{agentId:window.__ringCheck.botId}}));return true;})`);
  let botId, sid, other, preferences = {};
  try {
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bot_model_choice: false };   // first the page without a model line; on, as shipped, further down
    botId = (await call('/api/agents', 'POST', { name })).body.id;
    sid = (await call(`/api/agents/${botId}/threads`, 'POST', { title: 'Ring checks' })).body.id;
    assert.ok(botId && sid);
    preferences = await js(`Object.fromEntries(${q(['kairos:call-conversation:', 'kairos:call-model:v2:', 'kairos:call-input:', 'kairos:neural-voice:', 'kairos:agent-voice:'].map(prefix => prefix + botId))}.map(key=>[key,localStorage.getItem(key)]))`);
    demoState.botsVoice.botIds = [botId];
    await js(`(async()=>{
      const t=window.__ringCheck={botId:${q(botId)},utterance:window.SpeechSynthesisUtterance,synthesis:Object.getOwnPropertyDescriptor(window,'speechSynthesis'),getUserMedia:navigator.mediaDevices.getUserMedia,Real:window.AudioContext,spoken:[],locked:false,inTap:false,resumes:[],denyMic:0,mics:[]};
      t.context=new t.Real();const source=t.context.createOscillator(),gain=t.context.createGain(),destination=t.context.createMediaStreamDestination();gain.gain.value=0;source.connect(gain);gain.connect(destination);source.start();t.source=source;
      navigator.mediaDevices.getUserMedia=async()=>{if(t.denyMic>0){t.denyMic--;throw new DOMException('Permission denied','NotAllowedError');}const stream=destination.stream.clone();t.mics.push(...stream.getAudioTracks());return stream;};
      // A phone's audio rule: while locked, a context stays suspended and resume() waits for a tap that never comes.
      window.AudioContext=class extends t.Real{
        get state(){return t.locked&&!this.__started?'suspended':super.state;}
        resume(){t.resumes.push({locked:t.locked,inTap:t.inTap});if(t.locked)return new Promise(()=>{});this.__started=true;return super.resume();}
      };
      window.SpeechSynthesisUtterance=class extends EventTarget{constructor(text){super();this.text=text;}};
      Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{pending:false,speaking:false,getVoices:()=>[{name:'Fixture device',lang:'en-GB',localService:true}],addEventListener(){},cancel(){this.pending=false;this.speaking=false;},speak(u){t.spoken.push(u.text);this.speaking=true;queueMicrotask(()=>{u.dispatchEvent(new Event('start'));this.speaking=false;u.dispatchEvent(new Event('end'));});}}});
      return true;
    })()`);
    await navigate('botsShell', { agentId: botId, sessionId: sid }); await waitFor("!!document.querySelector('.agent-call-open')");

    // -- A ring answered with no tap (a push notification on a phone): the card asks for one, over the prompt bar --------
    await js('window.__ringCheck.locked=true;true');
    const before = calls().length;
    await answerRing('c'.repeat(32));
    await waitFor(`/Tap to start the call/.test((${card})?.textContent || '')`, 15000);
    assert.equal(await js(oldScreen), false, 'the old call screen stays away');
    assert.equal(calls().length, before, 'no call is opened on the server while the audio is locked');
    await capture?.('bots-ring24-tap');
    // The tap: the audio starts inside it, and the ring is the call that starts.
    await js("(() => { const t = window.__ringCheck; t.locked = false; t.resumes = []; t.inTap = true; return true; })()");
    await press(card, 'Start'); await js('window.__ringCheck.inTap=false;true');
    assert.ok(await js('window.__ringCheck.resumes.some(r=>r.inTap)'), 'the tap starts the audio');
    await waitFor(live, 15000);
    assert.equal(calls().at(-1).ring_id, 'c'.repeat(32), 'the call answers that ring');
    for (let i = 0; i < 40 && !demoState.botsVoice.log.some(e => e.route === `/api/agent-calls/${calls().at(-1).id}/opening`); i++) await delay(50);
    assert.ok(demoState.botsVoice.log.some(e => e.route === `/api/agent-calls/${calls().at(-1).id}/opening`), 'and the bot opens with why it rang');
    assert.equal(await js(modelLine), '', 'bot_model_choice off: the call page stays as drawn');
    await capture?.('bots-ring24-live');
    await hangUp();
    for (let i = 0; i < 60 && !calls().at(-1).ended; i++) await delay(50);
    assert.ok(calls().at(-1).ended, 'End call ends it on the server');

    // -- The page's Call button, in the same page load: a refused microphone says so, and Try again works ----------------
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bot_model_choice: true };
    demoState.botsVoice.runsOn = { name: 'Haiku 5.5', reason: 'quick check' };      // a bot with its own list
    await js('window.__ringCheck.denyMic=1;true');
    const count = calls().length;
    await js("document.querySelector('.agent-call-open').click()");
    await waitFor(`/microphone is blocked/.test((${card})?.textContent || '')`, 15000);
    for (let i = 0; i < 60 && calls().slice(count).some(c => !c.ended); i++) await delay(50);
    assert.ok(calls().slice(count).every(c => c.ended), 'a call opened before the refusal does not stay open on the server');
    await capture?.('bots-ring24-microphone');
    await press(card, 'Try again'); await waitFor(live, 15000);
    assert.equal(calls().filter(c => !c.ended).length, 1, 'one live call');
    assert.deepEqual(await js(modelLine), { text: 'Haiku 5.5 · quick check', seen: true }, 'the switch on: the model and why, under the status');
    const startMode = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
    for (const mode of ['parchment', 'night']) {
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${mode === 'parchment' ? 'default' : mode}' }))`); await delay(500);
      await capture?.(`bots-ring24-model-line-${mode}`);
    }
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(startMode)} }))`);

    // -- Leaving the bot's page keeps the call, in its small window on every page: Back to the call returns to it, End call there ends
    // it with every microphone closed (agents-call-checks.cjs holds the same for the page and the pill before 2.4.0) ----------------
    const away = "document.querySelector('.chat-call-float')";
    const reached = selector => js(`(() => { const n = ${away}.querySelector(${q('SELECTOR')}), r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.width > 0 && r.height > 0 && n.contains(hit); })()`.replace('SELECTOR', selector));
    const micOpen = () => js("window.__ringCheck.mics.some(track => track.readyState === 'live')");
    const liveCall = () => calls().filter(c => !c.ended).map(c => c.id);
    const [ongoing] = liveCall();
    await navigate('home'); await waitFor(`!!${away}`); await delay(500);
    assert.deepEqual([liveCall(), await micOpen()], [[ongoing], true], 'leaving the bot keeps the same call going');
    for (const key of ['.chat-call-float-light', '[data-device=mic] .chat-call-mute', '.chat-call-float-end']) assert.ok(await reached(key), `away from the bot, ${key} can be pressed`);
    await capture?.('bots-ring24-away');
    await js(`${away}.querySelector('.chat-call-float-light').click();true`);
    await waitFor(`document.documentElement.dataset.view === 'botsShell' && document.documentElement.dataset.botsAgent === ${q(botId)} && !document.querySelector('.kcl-away') && ${live}`, 15000);
    assert.deepEqual(liveCall(), [ongoing], 'Back to the call opens the bot with the same call');
    // -- The bot posts in its chat while the call goes on elsewhere: the unread dot on the key that opens the chat, in words too; the
    // chat opens with the call still floating over it, and the dot is gone (2.3's call pill: bots-voice-checks.cjs) ----------------
    await navigate('home'); await waitFor(`!!${away}`); await delay(300);
    const chatKey = root => `[...${root}.querySelectorAll('button')].find(n => /^(Type a message|New message)/.test(n.getAttribute('aria-label')))`;
    const mark = root => js(`(() => { const n = ${chatKey('ROOT')}, r = n.getBoundingClientRect(), dot = getComputedStyle(n, '::after'), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { label: n.getAttribute('aria-label'), dot: dot.content !== 'none' && parseFloat(dot.width) > 0, hit: n.contains(hit) }; })()`.replace('ROOT', root));
    assert.deepEqual(await mark(away), { label: 'Type a message', dot: false, hit: true }, 'no dot while nothing is new');
    require('./fixtures/bots-chat-backend.cjs').latest.seed(sid, [{ role: 'assistant', content: 'Your report is ready.' }]);
    await waitFor(`!!${chatKey(away)}?.classList.contains('has-unread')`, 15000);
    assert.deepEqual(await mark(away), { label: `New message from ${name}. Open the chat`, dot: true, hit: true }, 'a new message: a dot and words on the key that opens the chat');
    for (const mode of ['parchment', 'night']) {
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${mode === 'parchment' ? 'default' : mode}' }))`); await delay(500);
      await capture?.(`bots-ring24-unread-${mode}`);
    }
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(startMode)} }))`);
    await js(`${away}.querySelector('.chat-call-float-light').click();true`);   // the call's own screen covers the chat: not seen yet
    await waitFor(`!document.querySelector('.kcl-away') && ${live}`, 15000); await delay(500);
    await navigate('home'); await waitFor(`!!${away}`); await delay(300);
    assert.equal((await mark(away)).dot, true, 'Back to the call does not show the chat, so the dot stays');
    await js(`${chatKey(away)}.click();true`);
    const over = "document.querySelector('.chat-call-float')";
    await waitFor(`document.documentElement.dataset.view === 'botsShell' && !document.querySelector('.kcl-away') && !!${over} && ${stage}.hidden && !${chatKey(over)}.classList.contains('has-unread')`, 15000);
    // The dot goes out with the press; the chat's messages are read after it.
    await waitFor("document.querySelector('.bv-chat')?.textContent.includes('Your report is ready.')", 5000).catch(async error => {
      throw new Error('the key opens the chat with the new message: ' + error.message + ' | ' + await js("[...document.querySelectorAll('.bv-chat .bots-msg')].map(n => n.textContent.slice(0, 60)).join(' | ')")); });
    assert.deepEqual([(await mark(over)).dot, liveCall()], [false, [ongoing]], 'the chat is seen: no dot, and the same call goes on');
    await navigate('home'); await waitFor(`!!${away}`); await delay(7000);   // one more read of the chat (every 6 s)
    assert.equal((await mark(away)).dot, false, 'what was seen does not come back as new');

    // -- The call small over another conversation of the same bot: Open the chat leaves the chat it opens in view, and a typed reply
    // finished in that other conversation is not a new message in the call's --------------------------------------------------------
    other = (await call(`/api/agents/${botId}/threads`, 'POST', { title: 'Another conversation' })).body.id;
    const overOther = async () => {
      await navigate('botsShell', { agentId: botId, sessionId: other }); await waitFor(live, 15000);
      await press(stage, 'Minimise the call'); await waitFor(`!!${over}`);
    };
    await overOther();
    require('./fixtures/bots-chat-backend.cjs').latest.seed(sid, [{ role: 'assistant', content: 'The second report is ready.' }]);
    await waitFor(`${chatKey(over)}.classList.contains('has-unread')`, 15000);
    await js(`${chatKey(over)}.click();true`);
    await waitFor("(document.querySelector('.bv-chat')?.textContent || '').includes('The second report is ready.')", 15000); await delay(800);
    const opened = await js(`({ covered: !${stage}.hidden, floating: !!${over} })`);
    if (opened.covered) await press(stage, 'Minimise the call');
    await overOther(); await delay(300);
    assert.equal((await mark(over)).dot, false, 'the second report was seen: no dot, also over the other conversation');
    await js("window.__ringCheck.replies = 0; window.__ringCheck.count = () => window.__ringCheck.replies++; document.addEventListener('kairos:bots-typed-reply', window.__ringCheck.count); true");
    liveRuns[other] = { turnId: 'ring24-typed', sessionTitle: 'Another conversation', prompt: 'And you?', text: 'All well here.', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
    liveBroadcast({ type: 'started', sessionId: other, run: structuredClone(liveRuns[other]) }); await delay(300);
    liveFinish(other); await waitFor('window.__ringCheck.replies === 1'); await delay(500);
    const typed = (await mark(over)).dot;
    await js("document.removeEventListener('kairos:bots-typed-reply', window.__ringCheck.count); true");
    assert.deepEqual({ opened, typed }, { opened: { covered: false, floating: true }, typed: false }, 'over another conversation: Open the chat shows it, the call floating; a typed reply there lights no dot');
    await navigate('home'); await waitFor(`!!${away}`); await delay(300);
    await js(`${away}.querySelector('.chat-call-float-end').click();true`);
    await waitFor("!document.querySelector('.kcl-away')");
    for (let i = 0; i < 60 && liveCall().length; i++) await delay(50);
    assert.deepEqual([liveCall(), await micOpen(), await js("!!document.querySelector('dialog.agent-call[data-live]')")], [[], false, false], 'End call there ends the call and closes the microphone');
    await navigate('botsShell', { agentId: botId, sessionId: sid }); await waitFor("!!document.querySelector('.agent-call-open')");

    // -- An answer that already had its tap goes straight in -------------------------------------------------------------
    await answerRing('d'.repeat(32)); await waitFor(live, 15000);
    assert.equal(calls().at(-1).ring_id, 'd'.repeat(32)); await hangUp();
  } finally {
    await js(`(()=>{const t=window.__ringCheck;if(t){t.watch?.disconnect();t.source?.stop();t.context?.close();window.AudioContext=t.Real;window.SpeechSynthesisUtterance=t.utterance;if(t.synthesis)Object.defineProperty(window,'speechSynthesis',t.synthesis);else delete window.speechSynthesis;navigator.mediaDevices.getUserMedia=t.getUserMedia;delete window.__ringCheck;}return true;})()`).catch(() => {});
    await js(`(()=>{const n=[...(${stage}?.querySelectorAll('button')||[])].find(b=>b.getAttribute('aria-label')==='End call');if(n&&!${stage}.hidden)n.click();return true})()`).catch(() => {});
    if (other) delete liveRuns[other];
    if (sid) await call(`/api/agents/${botId}/threads/delete`, 'POST', { thread_ids: [sid, other].filter(Boolean) }).catch(() => {});
    if (botId) await call(`/api/agents/${botId}`, 'DELETE').catch(() => {});
    await js(`(()=>{for(const [key,value] of Object.entries(${q(preferences)})){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}return true;})()`).catch(() => {});
    await restore();
  }
};
