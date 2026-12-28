// Written for the orchestrator. Uses synthetic device audio, never a microphone or voice server.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
module.exports = async ({ js, waitFor, delay, navigate, win, demoState, base, capture }) => {
  const q = JSON.stringify, originalSize = win.getContentSize();
  const restore = await isolateBotsCheck({ js, demoState }, { oldPages: true, botsChat: undefined, botsVoice: {
    callsEnabled: true, catalog: { voices: [{ id: 'fixture', name: 'Fixture voice' }], models: ['fixture'] }, notes: {}, counter: 0, log: [],
  } });
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, {method:${q(method)},headers:{'Content-Type':'application/json'},body:${body ? q(JSON.stringify(body)) : 'undefined'}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const click = selector => js(`document.querySelector(${q(selector)}).click()`);
  let botId, sid, otherBot, otherSid, preferences = {};
  try {
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    botId = (await call('/api/agents', 'POST', { name: `Voice ${Date.now()} ${Math.random()}` })).body.id;
    sid = (await call(`/api/agents/${botId}/threads`, 'POST', { title: 'Voice checks' })).body.id;
    assert.ok(botId && sid);
    otherBot = (await call('/api/agents', 'POST', { name: `Other voice ${Date.now()} ${Math.random()}` })).body.id;
    otherSid = (await call(`/api/agents/${otherBot}/threads`, 'POST', { title: 'Other voice checks' })).body.id;
    preferences = await js(`Object.fromEntries(${q([botId, otherBot].flatMap(id => ['kairos:call-conversation:', 'kairos:call-model:v2:', 'kairos:call-input:', 'kairos:neural-voice:', 'kairos:agent-voice:'].map(prefix => prefix + id)))}.map(key=>[key,localStorage.getItem(key)]))`);
    demoState.botsVoice.botIds = [botId];
    // Device voices and a silent MediaStream are the only replaced browser APIs. They go in before the bot page opens,
    // because the call reads the device voices when it mounts.
    await js(`(async()=>{
      const t=window.__botsVoiceCheck={utterance:window.SpeechSynthesisUtterance,synthesis:Object.getOwnPropertyDescriptor(window,'speechSynthesis'),getUserMedia:navigator.mediaDevices.getUserMedia,spoken:[]};
      t.context=new AudioContext();const source=t.context.createOscillator(),gain=t.context.createGain(),destination=t.context.createMediaStreamDestination();gain.gain.value=0;source.connect(gain);gain.connect(destination);source.start();t.source=source;
      navigator.mediaDevices.getUserMedia=async()=>destination.stream.clone();
      window.SpeechSynthesisUtterance=class extends EventTarget{constructor(text){super();this.text=text;}};
      Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{pending:false,speaking:false,getVoices:()=>[{name:'Fixture device',lang:'en-GB',localService:true}],addEventListener(){},cancel(){this.pending=false;this.speaking=false;},speak(u){t.spoken.push(u.text);this.speaking=true;queueMicrotask(()=>{u.dispatchEvent(new Event('start'));this.speaking=false;u.dispatchEvent(new Event('end'));});}}});
      return true;
    })()`);
    await navigate('botsShell', { agentId: botId, sessionId: sid }); await waitFor("!!document.querySelector('.agent-call-open')");
    // One tap: the only connection is picked by itself and the call goes live (no setup form).
    await click('.agent-call-open');
    await waitFor("document.querySelector('.agent-call')?.dataset.state==='listening'");
    assert.equal(await js("document.querySelector('[aria-label=\"Conversation model connection\"]').value"), 'voice-check-model');
    assert.equal(await js("document.querySelector('.agent-call-setup').hidden"), true);
    // Minimize (2026-11-10, David: "minimize the call so you can still utilize other kairos features"): the chevron at
    // the top shrinks the call to a pill with the bot's mascot, name, timer, mute and hang up.
    const pill = "document.querySelector('.call-pill')";
    await click('.agent-call-minimize');
    await waitFor(`!!${pill} && !${pill}.hidden && !document.querySelector('.agent-call').open`);
    const shape = await js(`(()=>{const p=${pill};return {name:p.querySelector('.call-pill-name').textContent,clock:/^\\d+:\\d\\d$/.test(p.querySelector('[data-call-clock]').textContent),mascot:p.querySelector('kairos-mascot')?.getAttribute('state'),keys:[...p.querySelectorAll('[data-call]')].map(n=>n.dataset.call),dot:p.querySelector('.call-pill-unread').hidden,small:[...p.querySelectorAll('button')].filter(n=>n.getClientRects().length).filter(n=>n.getBoundingClientRect().height<44).length}})()`);
    assert.equal(shape.name, await js(`fetch('/api/agents/${botId}').then(r=>r.json()).then(d=>d.agent.name)`), 'the pill names the bot');
    assert.ok(shape.clock, 'and runs the timer');
    assert.equal(shape.mascot, 'listening', "and shows the bot's mascot in the call's state");
    assert.deepEqual(shape.keys, ['mute', 'hangup'], 'with mute and hang up');
    assert.equal(shape.dot, true, 'and no unread dot yet');
    assert.equal(shape.small, 0, 'every pill control is 44 px');
    const clear = sel => `(()=>{const a=${pill}.getBoundingClientRect(),c=document.querySelector(${q(sel)})?.getBoundingClientRect();return !c||a.bottom<=c.top||a.top>=c.bottom||a.right<=c.left||a.left>=c.right})()`;
    await delay(450);  // the call pill re-places itself when the page's motion ends
    assert.ok(await js(clear('.bots-shell .bots-composer')), 'the pill never covers the composer');
    await capture?.('call-pill-desktop');
    // Mute from the pill (and its shortcut), with the call screen agreeing.
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'m',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}))");
    await waitFor(`${pill}.querySelector('[data-call=mute]').getAttribute('aria-pressed')==='true' && document.querySelector('.agent-call [data-call=mute]').getAttribute('aria-pressed')==='true'`);
    await js(`${pill}.querySelector('[data-call=mute]').click()`);
    await waitFor(`${pill}.querySelector('[data-call=mute]').getAttribute('aria-pressed')==='false'`);
    // The call stays up while the person goes anywhere in Kairos.
    for (const tab of ['home', 'chat', 'library', 'botsHome']) {
      await navigate(tab); await delay(200);
      assert.ok(await js(`!!${pill} && !${pill}.hidden && document.documentElement.dataset.botsCallActive==='true'`), `the call survives a move to ${tab}`);
      assert.ok(await js(`(()=>{const r=${pill}.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()`), `and its pill is on screen in ${tab}`);
      assert.ok(await js(clear('.chat-input-bar')) && await js(clear('.bots-composer')), `and keeps clear of the composer in ${tab}`);
      if (tab === 'chat') await capture?.('call-pill-chat-tab');
    }
    assert.ok(Object.values(demoState.botsVoice.calls).some(c => !c.ended), 'the call record is still open');
    await capture?.('call-pill-other-tab');
    // Over a modal sheet (2026-11-10): the pill stays visible and usable on top of Settings, and off its panel.
    const onTop = `(()=>{const p=${pill},r=p.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !p.hidden&&!!hit&&p.contains(hit)})()`;
    // Every frame of the first second as it is painted, not one moment of it: Settings grows into place, and the pill once settled
    // 3 px over its top edge while a single measure taken on the way still passed (2026-12-23).
    const onPanel = await js(`(async()=>{const over=[],p=${pill};let on=true,since=0;const look=()=>{const s=document.querySelector('.modal-backdrop:not(.hidden) .settings-window')?.getBoundingClientRect(),r=p.getBoundingClientRect();
      if(s){since||=performance.now();if(!(r.right<=s.left||r.left>=s.right||r.bottom<=s.top||r.top>=s.bottom))over.push(Math.round(performance.now()-since)+' ms: pill '+[r.top,r.bottom]+', Settings '+[s.top,s.bottom]);}
      if(on)requestAnimationFrame(()=>setTimeout(look));};look();
      await (await import('/static/js/views/settings.js')).openSettingsWindow('appearance');await new Promise(r=>setTimeout(r,1000));on=false;return over;})()`);
    assert.deepEqual(onPanel, [], 'the pill never sits on the Settings panel, on the way in or settled');
    await waitFor("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
    await waitFor(`${pill}.hasAttribute('data-over-modal') && ${onTop}`);
    assert.ok(await js(`(()=>{const r=${pill}.getBoundingClientRect(),s=document.querySelector('.modal-backdrop:not(.hidden) .settings-window').getBoundingClientRect();return r.right<=s.left||r.left>=s.right||r.bottom<=s.top||r.top>=s.bottom})()`), 'the pill never sits on the Settings panel');
    await capture?.('call-pill-over-settings');
    await js("document.querySelector('.modal-backdrop:not(.hidden) .settings-titlebar-btn[title=Close]').click()");
    await waitFor(`!document.querySelector('.modal-backdrop:not(.hidden) .settings-window') && !${pill}.hasAttribute('data-over-modal')`);
    // A window too low for a strip above Settings: the pill is small and sits on the empty part of the title row, on no
    // control and under nothing, so the call can always be ended (callPillPlace.js; the rules: scripts/test_call_pill_place.cjs).
    const wholeSize = win.getContentSize();
    try {
      win.setContentSize(1100, 560); await waitFor('innerHeight<=560');
      await js("import('/static/js/views/settings.js').then(m=>m.openSettingsWindow('appearance')).then(()=>true)");
      await waitFor(`${pill}.hasAttribute('data-small')`); await delay(700);
      assert.deepEqual(await js(`(()=>{const p=${pill},r=p.getBoundingClientRect(),s=document.querySelector('.modal-backdrop:not(.hidden) .settings-window'),out=[];
        for(const n of s.querySelectorAll('button,a[href],input,select,textarea,[role=button]')){const c=n.getBoundingClientRect();if(c.width&&c.height&&!(r.right<=c.left||r.left>=c.right||r.bottom<=c.top||r.top>=c.bottom))out.push('covers '+(n.title||n.getAttribute('aria-label')||n.textContent).slice(0,40));}
        for(const n of p.querySelectorAll('.call-pill-back,.call-pill-key')){const k=n.getBoundingClientRect(),hit=document.elementFromPoint(k.left+k.width/2,k.top+k.height/2);if(!n.contains(hit))out.push('under something: '+n.getAttribute('aria-label'));if(k.width<44||k.height<44)out.push('small key: '+n.getAttribute('aria-label'));}
        if(r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)out.push('outside the window');return out;})()`), [], 'a low window: the pill covers no control of Settings and every key can be pressed');
      await capture?.('call-pill-low-window');
      await js("document.querySelector('.modal-backdrop:not(.hidden) .settings-titlebar-btn[title=Close]').click()");
      await waitFor(`!${pill}.hasAttribute('data-small') && !${pill}.hasAttribute('data-over-modal')`);
    } finally { win.setContentSize(...wholeSize); await waitFor(`innerHeight>=${wholeSize[1] - 2}`); }
    // A modal dialog sits in the browser's top layer: the pill moves inside it while it is open, and back after.
    await js("(()=>{const d=document.createElement('dialog');d.id='pill-check-dialog';d.style.cssText='width:300px;height:200px';d.textContent='A modal sheet';document.body.append(d);d.showModal();return true})()");
    await waitFor(`${pill}.parentNode?.id==='pill-check-dialog' && ${onTop}`);
    await js("(()=>{const d=document.getElementById('pill-check-dialog');d.close();return true})()");
    await waitFor(`${pill}.parentNode===document.body && !${pill}.hidden`);
    await js("document.getElementById('pill-check-dialog').remove()");
    // The bot posts in its chat while the call is minimized and the chat is not on screen: a dot, which opens the chat.
    require('./fixtures/bots-chat-backend.cjs').latest.seed(sid, [{ role: 'assistant', content: 'Your report is ready.' }]);
    await waitFor(`!${pill}.querySelector('.call-pill-unread').hidden`, 15000);
    await capture?.('call-pill-unread');
    await js(`${pill}.querySelector('.call-pill-unread').click()`);
    await waitFor(`document.querySelector('.bots-shell')?.dataset.agentId===${q(botId)} && ${pill}.querySelector('.call-pill-unread').hidden && !${pill}.hidden`);
    // A desktop pill drags to a corner and stays there.
    const corner = await js("localStorage.getItem('kairos:call-pill-corner')");
    await js(`(()=>{const b=${pill}.querySelector('.call-pill-back'),r=b.getBoundingClientRect(),o={bubbles:true,pointerId:7,button:0,isPrimary:true};b.dispatchEvent(new PointerEvent('pointerdown',{...o,clientX:r.left+20,clientY:r.top+20}));b.dispatchEvent(new PointerEvent('pointermove',{...o,clientX:120,clientY:140}));b.dispatchEvent(new PointerEvent('pointerup',{...o,clientX:120,clientY:140}));return true})()`);
    await delay(50);
    assert.equal(await js(`${pill}.dataset.corner`), 'top-left', 'a drag drops the pill in the nearest corner');
    assert.ok(await js(`(()=>{const r=${pill}.getBoundingClientRect();return r.left<=20&&r.top<innerHeight/2})()`), 'and it moves there');
    assert.equal(await js('document.querySelector(\'.agent-call\').open'), false, 'a drag is not a tap');
    await js(`(${q(corner)}===null?localStorage.removeItem('kairos:call-pill-corner'):localStorage.setItem('kairos:call-pill-corner',${q(corner)}),${pill}.refresh?.(),true)`);
    // Tap returns to the full call.
    await js(`${pill}.querySelector('.call-pill-back').click()`);
    await waitFor(`document.querySelector('.agent-call').open && ${pill}.hidden`);
    // Back to chat (More) is the same minimize; another bot's page offers Return to call.
    await js("document.querySelector('.agent-call [data-call=chat]').click()");
    await waitFor(`!${pill}.hidden && !document.querySelector('.agent-call').open`);
    await navigate('botsShell', { agentId: otherBot, sessionId: otherSid });
    await waitFor(`!${pill}.hidden && document.querySelector('.agent-call-open')?.textContent==='Return to call'`);
    // A phone: the pill docks at the bottom, full width, above the composer.
    // The Bots page settles into its phone layout over about 250 ms (2026-11-20); measure once it has.
    await win.setContentSize(390, 844); await delay(450);
    const phonePill = await js(`(()=>{const r=${pill}.getBoundingClientRect(),c=document.querySelector('.bots-shell .bots-composer')?.getBoundingClientRect();return {left:Math.round(r.left),width:Math.round(r.width),bottom:r.bottom,inner:innerHeight,clear:!c||r.bottom<=c.top+1,corner:${pill}.dataset.corner}})()`);
    assert.equal(phonePill.corner, 'bottom', 'on a phone the pill docks at the bottom');
    assert.ok(phonePill.left === 12 && phonePill.width === 390 - 24, `edge to edge inside a 12 px gutter (${JSON.stringify(phonePill)})`);
    assert.ok(phonePill.clear && phonePill.bottom <= phonePill.inner - 12, `above the composer and the bottom edge (${JSON.stringify(phonePill)} ${await js("JSON.stringify(document.querySelector('.bots-shell .bots-composer')?.getBoundingClientRect())")})`);
    // A composer that grows or is pushed up with no resize and no animation ending (a second line, a reply bar, its
    // container changing) moves the pill within two frames, not on the next 1 s tick (2026-12-01: the closing Bots popup
    // left the page 240 ms after the resize, the composer snapped into view with no event, and the pill sat over it).
    const pillAfterFrames = change => js(`(async()=>{const c=document.querySelector('.bots-shell .bots-composer'),host=c.parentElement;
      for(const n of [c,host])n.style.transition='none';${change};
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      const p=${pill}.getBoundingClientRect(),b=c.getBoundingClientRect();return {pillTop:p.top,pillBottom:p.bottom,top:b.top,bottom:b.bottom,height:b.height}})()`);
    // Once the page's own finite motion is over, so no animation or transition ending can be what moves the pill.
    await waitFor("document.getAnimations().every(a=>a.effect?.getComputedTiming().iterations===Infinity)");
    const resting = await pillAfterFrames('');
    const grown = await pillAfterFrames("c.style.paddingTop='120px'");
    assert.ok(grown.top < resting.top - 100 && Math.abs(grown.pillBottom - (grown.top - 8)) <= 1, `a composer that grows without motion pushes the pill up within two frames (${JSON.stringify({ resting, grown })})`);
    const pushed = await pillAfterFrames("c.style.paddingTop='';host.style.paddingBottom='90px'");
    assert.ok(Math.abs(pushed.height - resting.height) < 1 && pushed.top < resting.top - 80 && Math.abs(pushed.pillBottom - (pushed.top - 8)) <= 1, `a composer its container pushes up moves the pill within two frames (${JSON.stringify({ resting, pushed })})`);
    const back = await pillAfterFrames("host.style.paddingBottom='';c.style.transition='';host.style.transition=''");
    assert.ok(Math.abs(back.top - resting.top) < 1 && Math.abs(back.pillTop - resting.pillTop) <= 1 && Math.abs(back.pillBottom - (back.top - 8)) <= 1, `and the pill comes back down with it (${JSON.stringify({ resting, back })})`);
    await capture?.('phone-call-pill');
    await win.setContentSize(...originalSize); await delay(150);
    await js("document.querySelector('.call-pill .call-pill-back').click()");
    await waitFor("document.querySelector('.agent-call').open");
    await js("document.querySelector('.agent-call [data-call=chat]').click()");
    await waitFor(`!${pill}.hidden`);
    // Hang up from the pill (its shortcut).
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'h',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true}))");
    await waitFor(`!${pill}`);
    await waitFor("document.querySelector('.agent-call-open')?.textContent==='Call'");
    // A pill destroyed while a re-place is queued stays gone (2026-11-11: a hang-up during a page change left a hidden
    // pill in the page, because the frame queued by the page's mutations put it back after destroy()).
    assert.equal(await js(`(async()=>{const {mountCallBar}=await import('/static/js/botsCallBar.js');
      const bar=mountCallBar({agent:{name:'Pill check',roomId:'pill-check'},members:[],snapshot:()=>({active:true,minimized:true,startedAt:Date.now()}),mute(){},hangup(){},restore(){}});
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      document.body.classList.add('pill-check'); await Promise.resolve(); await Promise.resolve();
      bar.destroy(); document.body.classList.remove('pill-check');
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); await new Promise(r=>setTimeout(r,50));
      return bar.root.isConnected})()`), false, 'a destroyed pill is never put back by a frame queued before destroy');
    await navigate('botsShell', { agentId: botId, sessionId: sid });
    await waitFor("!!document.querySelector('.bots-chat-host .bots-composer')");
    // Exercise the real read-aloud endpoint and device queue.
    await js(`(async()=>{const {createReadAloud}=await import('/static/js/botsSpeak.js');window.__botsVoiceCheck.reader=createReadAloud();await window.__botsVoiceCheck.reader.update('Hello there. The reply is ready.',true);return true;})()`);
    await waitFor("window.__botsVoiceCheck.spoken.length===2");
    const result = await call(`/api/bot-voice/${botId}/notes`, 'POST', { text: 'A short note for you.' }); assert.equal(result.status, 200);
    await js(`(async()=>{const m=await import('/static/js/botsVoiceNote.js');const slot=document.createElement('div');slot.id='voice-check-note';document.querySelector('.bots-chat-host').append(slot);slot.append(m.renderVoiceNoteRow({voice_note:${q(result.body)}}));return true;})()`);
    await click('.bots-voice-note button'); await waitFor("document.querySelector('.bots-voice-transcript')?.textContent==='A short note for you.'");
    assert.ok(await js("document.querySelector('.bots-voice-note audio').controls"));
    await waitFor("document.querySelector('.bots-voice-note audio').readyState>=1");
    await js("document.querySelector('.bots-voice-note audio').currentTime=.05");
    assert.ok(await js("document.querySelector('.bots-voice-note audio').currentTime>=.04"), 'voice note can seek');
    await js(`import('/static/js/botsPanelHost.js').then(m=>m.openBotSettings(${q(botId)},{section:'voice'}))`);
    // The built-in Voice and alerts section saves Speak its replies.
    const voiceCard = '[data-panel-card=voice]';
    const speakRow = `[...document.querySelector(${q(voiceCard)})?.querySelectorAll('.bots-switch-row')||[]].find(r=>r.querySelector('.bots-row-title')?.textContent.trim()==='Speak its replies')`;
    await waitFor(`!!${speakRow}`);
    await js(`${speakRow}.click()`);
    await waitFor(`fetch('/api/agents/${botId}').then(r=>r.json()).then(d=>d.agent.speak_replies===true)`);
    await win.setContentSize(390, 844); await delay(450);  // the Bots page settles into its phone layout after the resize
    assert.deepEqual(await js(`[...document.querySelector(${q(voiceCard)}).querySelectorAll('.bots-switch-row,button:not(.bots-switch),select')].filter(n=>n.getBoundingClientRect().width).filter(n=>n.getBoundingClientRect().height<44).map(n=>n.className+' '+n.textContent.slice(0,30)+' '+n.getBoundingClientRect().height)`), [], 'voice tap targets are 44px on a phone (a switch row is tapped as a whole)');
    await capture?.('phone-bots-voice');
  } finally {
    await js(`(()=>{const t=window.__botsVoiceCheck;if(t){t.reader?.destroy();t.source?.stop();t.context?.close();window.SpeechSynthesisUtterance=t.utterance;if(t.synthesis)Object.defineProperty(window,'speechSynthesis',t.synthesis);else delete window.speechSynthesis;navigator.mediaDevices.getUserMedia=t.getUserMedia;delete window.__botsVoiceCheck;}document.querySelector('#voice-check-note')?.remove();return true;})()`).catch(() => {});
    await js("document.querySelector('.agent-call .is-end')?.click();import('/static/js/botsPanelHost.js').then(m=>m.closeBotSettings({restoreFocus:false}))").catch(() => {});
    if (sid) await call(`/api/agents/${botId}/threads/delete`, 'POST', { thread_ids: [sid] }).catch(() => {});
    if (botId) await call(`/api/agents/${botId}`, 'DELETE').catch(() => {});
    if (otherSid) await call(`/api/agents/${otherBot}/threads/delete`, 'POST', { thread_ids: [otherSid] }).catch(() => {});
    if (otherBot) await call(`/api/agents/${otherBot}`, 'DELETE').catch(() => {});
    await js(`(()=>{for(const [key,value] of Object.entries(${q(preferences)})){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}return true;})()`).catch(() => {});
    await win.setContentSize(...originalSize); await restore();
  }
};
