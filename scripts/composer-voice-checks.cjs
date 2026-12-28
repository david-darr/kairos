// Composer voice buttons (2026-11-30): on a desktop, Dictate and Open Mic are round glass buttons right beside Send, in that order.
// Runs alone with `ui-smoke.cjs --composer-voice-only` (registered in scripts/test_changed.py), real chat.js, forgeHome.js,
// forgeTranscript.js, mobileDictation.js and botsComposer.js against the mocked backend (demo/fixtures.js and the Bots chat fixture).
//
// For each look (Night, Parchment) at desktop width and at 1100 px, in each composer that has Send and a voice mode:
//   main chat, the new-chat screen, Forge Home, a Forge session, and a Bots conversation,
//   1. the buttons are there, visible, named (aria-label and tooltip), and immediately before Send: in the DOM and on screen, one row,
//      round, the height of Send, nothing gold on them, and not offered a second time in the + menu;
//   2. a click starts the mode and a second click stops it, through the existing speech stand-ins (the microphone, the recorder,
//      /api/speech/*): Dictate puts the words in the box, Open Mic tells the session and releases the microphone; the Bots Call opens
//      the call screen and closing it leaves the composer as it was;
//   3. Tab goes Dictate, Open Mic, Send, and each shows a 2px ring from the keyboard;
//   4. with reduced motion on, the buttons change with a fade (the 200 ms token), never the spring, and no loop runs.
//   5. fix pass (2026-11-30, the review's seven low findings): the reduced-motion rules really win (a real press does not shrink the button,
//      and the spring is gone from the transition list itself, not only shortened by the global rule); Forge Dictate keeps keyboard focus
//      when the appearance changes; a Bots bot opened at 1100 px never draws the threads list over the chat; every Dictate sets
//      aria-pressed and every Open Mic names what a press does next; Bots Dictate shows a transcribing state and ignores a press during
//      it; a hidden Bots Dictate draws nothing and takes no room; resizing across 768 px mid-recording and mid-Open Mic keeps state
//      and the same buttons; the terminal chat style; Forge on a phone.
// A phone (390 px) is left as it was: Open Mic is a row in More, Dictate is where it always was, and Forge keeps its phone button.
//
// Pictures: COMPOSER_VOICE_SHOTS=<dir> saves the main chat, Forge Home and a Bots conversation in both looks, plus the phone, to that
// folder with COMPOSER_VOICE_PREFIX (before or after). COMPOSER_VOICE_SHOTS_ONLY=1 takes only the pictures (used on `dev` to record the
// "before" set; no assertion about the new buttons runs).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shell = require('./shell-support.cjs');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const chatBackend = require('./fixtures/bots-chat-backend.cjs');

const LOOKS = { night: { mode: 'night' }, parchment: { mode: 'default' } };
const WIDTHS = [['desktop', 1440, 900], ['1100', 1100, 800]];

module.exports = async ({ js, win, waitFor, delay, navigate, writes, demoState, base, capture, errors }) => {
  const q = JSON.stringify;
  const shots = process.env.COMPOSER_VOICE_SHOTS || '';
  const prefix = process.env.COMPOSER_VOICE_PREFIX || 'after';
  const shotsOnly = process.env.COMPOSER_VOICE_SHOTS_ONLY === '1';
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const dbg = (method, params) => win.webContents.debugger.sendCommand(method, params);
  const setLook = async look => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${q(LOOKS[look])}))`); await delay(350); };
  const size = async (w, h) => { win.setContentSize(w, h); await delay(350); };
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);

  // -- The stand-ins: the speech routes, the microphone and the recorder (the same ones g2-chat-checks installs) ----------
  const installStubs = () => js(`(() => {
    if (window.__cv) { window.__cv.transcribes.length = 0; window.__cv.stopped = 0; window.__cv.gum.length = 0; window.__cv.transcribeDelay = 0; return true; }
    const g = window.__cv = { transcribes: [], gum: [], stopped: 0, transcript: 'hello world', transcribeDelay: 0, live: false, partials: [], heard: [], prepared: [] };
    const real = window.fetch.bind(window);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href), method = (init.method || 'GET').toUpperCase();
      // g.live: a warm GPU recognizer is ready, so Dictate shows the words while you talk (David, 2026-12-17).
      if (url.pathname === '/api/speech/status') return json(g.live ? { engine_available: true, active_model: 'base.en', call_model: 'small.en', acceleration: { configured: true }, models: [{ name: 'small.en', downloaded: true }] } : { engine_available: true, active_model: 'base.en', models: [] });
      if (url.pathname === '/api/speech/prepare' && method === 'POST') { g.prepared.push(JSON.parse(init.body)); return json({ engine: 'cuda', model: 'small.en' }); }
      if (url.pathname === '/api/speech/partial' && method === 'POST') { const text = g.heard[Math.min(g.partials.length, g.heard.length - 1)] || ''; g.partials.push({ model: init.body.get('model'), backend: init.body.get('backend'), text });
        return json({ text, segments: text ? [{ text, end_ms: 300 }] : [], engine: 'cuda', timings: { recognition_ms: 40 } }); }
      if (url.pathname === '/api/speech/transcribe' && method === 'POST') { g.transcribes.push(init.body.get('audio').size); if (g.transcribeDelay) await new Promise(r => setTimeout(r, g.transcribeDelay)); return json({ text: g.transcript }); }
      return real(input, init);
    };
    const wav = seconds => { const rate = 16000, n = Math.floor(rate * seconds), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 8) * 8000, true); return new Blob([buf], { type: 'audio/wav' }); };
    window.MediaRecorder = class { constructor(stream) { this.stream = stream; this.state = 'inactive'; this.l = {}; }
      addEventListener(n, f) { (this.l[n] ||= []).push(f); }
      start() { this.state = 'recording'; }
      stop() { if (this.state !== 'recording') return; this.state = 'inactive';
        queueMicrotask(() => { (this.l.dataavailable || []).forEach(f => f({ data: wav(0.5) })); (this.l.stop || []).forEach(f => f({})); }); } };
    const ac = new AudioContext();
    navigator.mediaDevices.getUserMedia = async constraints => {
      g.gum.push(constraints.audio);
      const stream = ac.createMediaStreamDestination().stream;
      stream.getTracks().forEach(t => { const stop = t.stop.bind(t); t.stop = () => { g.stopped++; stop(); }; });
      return stream;
    };
    return true;
  })()`);

  // -- Measuring ------------------------------------------------------------------------------------------------------
  // What a composer looks like: where each voice button and Send are, how they are drawn, and what sits beside them.
  const measure = (voice, send) => js(`(() => {
    const voice = ${q(voice)}.map(s => document.querySelector(s)), send = document.querySelector(${q(send)});
    const rect = n => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height, cy: (r.top + r.bottom) / 2 }; };
    const drawn = n => { const c = getComputedStyle(n); return { radius: c.borderTopLeftRadius, bgImage: c.backgroundImage, label: n.getAttribute('aria-label') || '', title: n.title || '', shown: n.getClientRects().length > 0 && c.visibility !== 'hidden' }; };
    if (voice.some(n => !n) || !send) return { missing: ${q(voice)}.filter((s, i) => !voice[i]).concat(send ? [] : [${q(send)}]) };
    const row = send.parentElement;
    const seq = [...row.children].filter(n => n.getClientRects().length > 0);
    const tail = seq.slice(-(voice.length + 1));
    return { voice: voice.map(n => ({ ...rect(n), ...drawn(n) })), send: { ...rect(send), ...drawn(send) },
      domOrder: tail.length === voice.length + 1 && voice.every((n, i) => tail[i].contains(n)) && tail.at(-1).contains(send),
      inPlus: !!document.querySelector('#overflow-menu') && voice.some(n => document.querySelector('#overflow-menu').contains(n)) };
  })()`);

  const checkLayout = (label, m, voiceCount) => {
    assert.ok(!m.missing, `${label}: these are missing: ${JSON.stringify(m.missing)}`);
    assert.equal(m.voice.length, voiceCount, `${label}: ${voiceCount} voice button(s)`);
    for (const v of m.voice) {
      assert.ok(v.shown, `${label}: a voice button is on screen`);
      assert.ok(v.label && v.title, `${label}: the voice button has an aria-label and a tooltip (${v.label} / ${v.title})`);
      assert.ok(Math.abs(v.w - v.h) <= 1, `${label}: round (${v.w} x ${v.h})`);
      // 2.4.0 prompt bar (Chats, Home and a desktop bot conversation, 2026-12-16): icon buttons take the one 12 px corner; elsewhere they stay fully round.
      if (/^(main|new) chat,|^Bots \(/.test(label)) assert.equal(v.radius, '12px', `${label}: the 12 px corner (${v.radius})`);
      else assert.ok(parseFloat(v.radius) >= v.h / 2 - 1 || v.radius.includes('%'), `${label}: fully rounded (${v.radius})`);
      assert.equal(v.bgImage, 'none', `${label}: gold is Send's alone, so no gradient on the voice button`);
      assert.ok(Math.abs(v.cy - m.send.cy) <= 2, `${label}: on Send's row (${v.cy} vs ${m.send.cy})`);
      assert.ok(Math.abs(v.h - m.send.h) <= 1.5 || Math.abs(v.h - 32) <= 1, `${label}: the height of Send (${v.h} vs ${m.send.h})`);
    }
    assert.ok(m.domOrder, `${label}: the voice buttons are immediately before Send in the DOM, in order`);
    for (let i = 0; i < m.voice.length; i++) {
      const next = i + 1 < m.voice.length ? m.voice[i + 1] : m.send;
      assert.ok(m.voice[i].right <= next.left + 0.5, `${label}: button ${i + 1} is left of the next one on screen`);
      assert.ok(next.left - m.voice[i].right <= 16, `${label}: nothing sits between them (gap ${next.left - m.voice[i].right}px)`);
    }
    assert.equal(m.inPlus, false, `${label}: not offered a second time in the + menu`);
  };

  // At rest the two voice buttons are the same button: same fill, hairline and colour (neither may read as stuck on). The pointer is moved
  // away and focus dropped first, so a hover wash or a focus ring cannot be mistaken for a state.
  const checkIdleAlike = async (label, first, second) => {
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await js("document.activeElement?.blur?.(); true"); await delay(700);
    const look = selector => js(`(() => { const n = document.querySelector(${q(selector)}), c = getComputedStyle(n);
      return { background: c.backgroundColor, border: c.borderTopColor, colour: c.color, width: c.borderTopWidth, opacity: c.opacity, disabled: n.disabled === true, hover: n.matches(':hover'), focus: n.matches(':focus'), cls: n.className }; })()`);
    const a = await look(first), b = await look(second);
    for (const k of ['background', 'border', 'colour', 'width', 'opacity', 'disabled']) assert.equal(a[k], b[k], `${label}: idle ${k} matches between the two voice buttons (${first} ${JSON.stringify(a)} vs ${second} ${JSON.stringify(b)})`);
  };

  // Real keys through the debugger, so :focus-visible is what a keyboard user gets.
  const press = async key => {
    const code = { Tab: 9 }[key];
    await dbg('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await dbg('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await delay(60);
  };
  // Tab goes through `chain` (selectors, in order) starting from whatever comes right before the first one in the composer's own tab order.
  const checkTabOrder = async (label, root, chain) => {
    const before = await js(`(() => {
      const root = document.querySelector(${q(root)});
      const order = [...root.querySelectorAll('button, textarea, input, select, a[href], [tabindex]')].filter(n => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden');
      const first = document.querySelector(${q(chain[0])}); const at = order.indexOf(first);
      if (at < 0) return { error: 'the first voice button is not tabbable' };
      const names = ${q(chain)}.map(s => document.querySelector(s));
      const sequence = order.slice(at, at + names.length);
      if (!names.every((n, i) => sequence[i] === n)) return { error: 'tab order is ' + sequence.map(n => n.id || n.className).join(' > ') };
      if (at === 0) return { error: 'nothing before the first voice button to tab from' };
      order[at - 1].focus(); return { ok: true };
    })()`);
    assert.ok(before.ok, `${label}: ${before.error}`);
    for (const selector of chain) {
      await press('Tab');
      const state = await js(`(() => { const n = document.querySelector(${q(selector)}); const c = getComputedStyle(n);
        return { focused: document.activeElement === n, style: c.outlineStyle, width: parseFloat(c.outlineWidth) }; })()`);
      assert.ok(state.focused, `${label}: Tab reaches ${selector}`);
      assert.ok(state.style === 'solid' && state.width >= 2, `${label}: ${selector} shows a 2px ring from the keyboard (${state.style} ${state.width}px)`);
    }
  };

  const reducedMotion = async on => {
    await dbg('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : 'no-preference' }] });
    await delay(150);
  };
  // A real press (the mouse goes down on the button and is released elsewhere, so nothing is clicked), read back after the transition
  // would have finished: under reduced motion the button must not shrink.
  const pressedTransform = async selector => {
    const at = await js(`(() => { const r = document.querySelector(${q(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await dbg('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await delay(180);
    const out = await js(`(() => { const n = document.querySelector(${q(selector)}); return { active: n.matches(':active'), transform: getComputedStyle(n).transform }; })()`);
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await dbg('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 2, y: 2, button: 'left', clickCount: 1 });
    await delay(60);
    return out;
  };
  const checkReducedMotion = async (label, voice, loopState) => {
    await reducedMotion(true);
    try {
      for (const selector of voice) {
        const t = await js(`(() => { const c = getComputedStyle(document.querySelector(${q(selector)})); return { durations: c.transitionDuration, props: c.transitionProperty, fn: c.transitionTimingFunction }; })()`);
        // The app's reduced-motion rule makes every duration about 0 (1e-05s) or the 200 ms fade; the 410 ms spring must not survive.
        assert.ok(!t.durations.split(',').some(d => parseFloat(d) >= 0.3), `${label}: ${selector} does not spring under reduced motion (${t.durations})`);
        // The global rule (style.css) shortens every duration, so a duration alone cannot tell this button's own rule from it. The
        // button's own reduced-motion rule is what takes transform (the press) and opacity out of the transition list.
        const list = t.props.split(',').map(p => p.trim());
        assert.ok(!list.includes('transform') && !list.includes('all'), `${label}: ${selector}'s own reduced-motion rule wins: no transform in its transitions (${t.props})`);
        const press = await pressedTransform(selector);
        assert.ok(press.active, `${label}: ${selector} is really pressed for the check`);
        assert.ok(press.transform === 'none' || /^matrix\(1, 0, 0, 1, 0, 0\)$/.test(press.transform), `${label}: ${selector} does not shrink when pressed under reduced motion (${press.transform})`);
      }
      if (loopState) {
        const loops = await js(`(() => { const n = document.querySelector(${q(loopState.selector)}); ${loopState.set};
          const c = getComputedStyle(n, '::after'); const out = { animation: c.animationName, content: c.content }; ${loopState.unset}; return out; })()`);
        assert.ok(loops.animation === 'none' || loops.content === 'none', `${label}: no pulsing ring under reduced motion (${JSON.stringify(loops)})`);
      }
    } finally { await reducedMotion(false); }
  };

  const toastText = () => js("[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')");
  const noErrors = label => assert.deepEqual(errors, [], `${label}: no renderer errors`);
  const setChatStyle = async style => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ chatStyle: ${q(style)} }))`); await delay(350); };
  // A keyboard user who is on a voice button stays on it when the page re-places the button (an appearance change, a phone/desktop
  // check): re-inserting a focused node drops focus to the page, so the button must be left where it is when it is already in place.
  const checkKeepsFocus = async (label, selector) => {
    await js(`document.querySelector(${q(selector)}).focus(); true`);
    assert.ok(await js(`document.activeElement === document.querySelector(${q(selector)})`), `${label}: ${selector} can take focus`);
    await js(`window.__moved = 0; window.__moveWatch = new MutationObserver(list => { for (const r of list) for (const n of r.removedNodes) if (n === document.querySelector(${q(selector)})) window.__moved++; });
      window.__moveWatch.observe(document.querySelector(${q(selector)}).parentElement, { childList: true }); true`);
    await js("document.dispatchEvent(new Event('kairos:appearance')); true"); await delay(150);
    const after = await js(`(() => { window.__moveWatch.takeRecords().forEach(r => { for (const n of r.removedNodes) if (n === document.querySelector(${q(selector)})) window.__moved++; }); window.__moveWatch.disconnect(); return { focused: document.activeElement === document.querySelector(${q(selector)}), moved: window.__moved }; })()`);
    assert.equal(after.moved, 0, `${label}: ${selector} is not taken out of the page and put back when nothing changed`);
    assert.ok(after.focused, `${label}: ${selector} keeps keyboard focus across an appearance change`);
    await js('document.activeElement?.blur?.(); true');
  };

  // -- Dictate: start, stop, the words land in the box ---------------------------------------------------------------
  const dictate = async (label, { button, input, recordingClass = 'recording' }) => {
    await js(`(() => { const i = document.querySelector(${q(input)}); i.value = 'Draft'; i.dispatchEvent(new Event('input', { bubbles: true })); window.__cv.transcribes.length = 0; window.__cv.stopped = 0; })()`);
    const idle = await js(`document.querySelector(${q(button)}).getAttribute('aria-label')`);
    assert.match(idle, /^Dictate/, `${label}: Dictate says what it does (${idle})`);
    await js(`document.querySelector(${q(button)}).click()`);
    await waitFor(`document.querySelector(${q(button)}).classList.contains(${q(recordingClass)})`);
    const on = await js(`(() => { const n = document.querySelector(${q(button)}); const c = getComputedStyle(n);
      return { label: n.getAttribute('aria-label'), pressed: n.getAttribute('aria-pressed'), color: c.color, tip: n.title, bg: c.backgroundColor }; })()`);
    assert.match(on.label, /^Stop/, `${label}: while recording the button says Stop (${on.label})`);
    assert.match(on.tip, /^Stop/, `${label}: and so does its tooltip (${on.tip})`);
    assert.equal(on.pressed, 'true', `${label}: recording is pressed (every Dictate sets aria-pressed)`);
    await delay(300);
    await js(`document.querySelector(${q(button)}).click()`);
    await waitFor(`document.querySelector(${q(input)}).value.includes('hello world')`);
    await waitFor(`!document.querySelector(${q(button)}).classList.contains(${q(recordingClass)}) && !document.querySelector(${q(button)}).classList.contains('busy') && !document.querySelector(${q(button)}).disabled`);
    assert.equal(await js(`document.querySelector(${q(input)}).value`), 'Draft hello world', `${label}: the words are added after what was typed`);
    assert.equal(await js('window.__cv.transcribes.length'), 1, `${label}: one clip was transcribed`);
    assert.ok((await js('window.__cv.stopped')) >= 1, `${label}: the microphone was released`);
    assert.match(await js(`document.querySelector(${q(button)}).getAttribute('aria-label')`), /^Dictate/, `${label}: back to Dictate`);
    assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'false', `${label}: no longer pressed (aria-pressed is false, not missing)`);
    await js(`(() => { const i = document.querySelector(${q(input)}); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  };

  // -- Set up the pages the checks visit ----------------------------------------------------------------------------
  const openChat = async (sessionId) => {
    // The New chat screen is the Home tab (its prompt is the chat's own); a saved chat opens by id.
    await (sessionId ? navigate('chat', { sessionId }) : navigate('home'));
    await waitFor("!!document.querySelector('#chat-input') && !!document.querySelector('#chat-openmic')");
    if (sessionId) await waitFor("document.querySelectorAll('#chat-messages .msg').length > 0");
    await installStubs(); await delay(200);
  };
  const openForgeHome = async () => {
    await navigate('home');
    await waitFor("!!document.querySelector('#app-switcher')");
    await js(shell.pickApp('forge'));
    await waitFor("!!document.querySelector('.forge-composer') && !!document.querySelector('.forge-composer .ms-forge-mic')");
    await installStubs(); await delay(200);
  };
  const openForgeSession = async () => {
    await js("document.querySelector('[data-forge-project=fp1]').click()");
    await waitFor("!!document.querySelector('[data-session-id=fs1]')");
    await js("document.querySelector('[data-session-id=fs1]').click()");
    await waitFor("document.getElementById('view-content').dataset.view === 'forgeShell' && !!document.querySelector('.forge-pane .forge-transcript-input') && !!document.querySelector('.forge-transcript-footer .ms-forge-mic')");
    await installStubs(); await delay(200);
  };
  const call = (route, method, body) => js(`fetch(${q(route)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  // A Bots conversation of its own, as bots-chat-checks makes one; `body` runs inside it, then everything is put back.
  // On the pages before 2.4.0 on purpose (Simple and Advanced, the threads list, Call beside Send), or with `drawn` on the ones that ship.
  const withBotsChat = async (body, { drawn = false } = {}) => {
    const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, liveHoldIds: undefined, sessionFields: { ...(demoState.sessionFields || {}) }, oldPages: !drawn,
      ...(drawn ? { hostFeatures: { ...(demoState.hostFeatures || {}), bots_redesign: true } } : {}) });
    let botId = '';
    try {
      demoState.botsLive = true;
      await win.loadURL(base);
      await waitFor("!!document.querySelector('.nc-cards')");
      botId = (await call('/api/agents', 'POST', { name: `Voice ${Math.random().toString(36).slice(2, 7)}` })).body.id;
      assert.ok(botId, 'a bot was made for the check');
      const sid = (await call(`/api/agents/${botId}/threads`, 'POST', { title: 'Main' })).body.id;
      chatBackend.latest.root();
      chatBackend.latest.seed(sid, [{ role: 'user', content: 'Hello there' }, { role: 'assistant', content: 'Hi! Ready when you are.' }]);
      await navigate('botsShell', { agentId: botId, sessionId: sid });
      await waitFor("document.querySelectorAll('.bots-log .bots-msg').length >= 2 && !!document.querySelector('.bots-composer #chat-mic')");
      await installStubs(); await delay(200);
      await body({ botId, sid });
    } finally {
      try { await js("document.querySelector('.agent-call-minimize')?.click(); true"); } catch { /* the page may be gone */ }
      if (botId) await call(`/api/agents/${botId}`, 'DELETE').catch(() => {});
      delete demoState.botsLive; delete demoState.botsCore;
      await restore();
    }
  };

  // -- Pictures --------------------------------------------------------------------------------------------------------
  const picture = async (name, selector, pad = 28) => {
    if (!shots) return;
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });  // no hover wash in the picture
    await js("document.activeElement?.blur?.(); true");
    await delay(700);
    const full = await win.webContents.capturePage();
    fs.writeFileSync(path.join(shots, `${prefix}-${name}.png`), full.toPNG());
    const box = await js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, iw: innerWidth, ih: innerHeight }; })()`);
    if (box) {
      const x = Math.max(0, Math.floor(box.x - pad)), y = Math.max(0, Math.floor(box.y - pad));
      const crop = await win.webContents.capturePage({ x, y, width: Math.min(box.iw - x, Math.ceil(box.w + pad * 2)), height: Math.min(box.ih - y, Math.ceil(box.h + pad * 2)) });
      fs.writeFileSync(path.join(shots, `${prefix}-${name}-crop.png`), crop.toPNG());
    }
  };
  const pictureSet = async () => {
    for (const look of Object.keys(LOOKS)) {
      await setLook(look); await size(1440, 900);
      await openChat('s1'); await picture(`chat-${look}`, '.chat-composer-dock', 40);
      await openForgeHome(); await picture(`forge-home-${look}`, '.forge-composer', 40);
      await navigate('home'); await waitFor("!!document.querySelector('#app-switcher')");
      await size(390, 844); await openChat('s1'); await picture(`chat-phone-${look}`, '.chat-input-bar', 20);
      await size(1440, 900); await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    }
  };
  const botsPictures = async () => {
    for (const look of Object.keys(LOOKS)) {
      await withBotsChat(async () => {
        await setLook(look); await size(1440, 900); await picture(`bots-${look}`, '.bots-composer', 40);
        // Bots Advanced at 1100 px: the squeezed case (the whole window, and the composer).
        await js("import('/static/js/botsUi.js').then(m => m.setAdvanced(true)); true"); await size(1100, 800); await delay(500);
        await waitFor("document.querySelector('.bots-composer-call .agent-call-open') && !document.querySelector('.bots-composer-call .agent-call-open').disabled");
        await picture(`bots-advanced-1100-${look}`, '.bots-composer', 40);
        await js("import('/static/js/botsUi.js').then(m => m.setAdvanced(false)); true");
      });
    }
  };

  if (shotsOnly) {
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    await pictureSet(); await botsPictures();
    console.log('Composer voice pictures only (' + prefix + '): ' + shots);
    return;
  }

  // Open Mic is what the button is where chats take no calls (host feature chat_calls off): these checks are about it.
  demoState.chatCalls = false;
  await js("import('/static/js/chatCall.js').then(m => m._forgetFeatures()), true");
  // ==== 1. The main chat and the new-chat screen =======================================================================
  for (const look of Object.keys(LOOKS)) {
    for (const [widthName, width, height] of WIDTHS) {
      await setLook(look); await size(width, height);
      for (const [screen, session] of [['main chat', 's1'], ['new chat', null]]) {
        const label = `${screen}, ${look}, ${widthName}`;
        await openChat(session);
        const m = await measure(['#chat-mic', '#chat-openmic'], '#chat-send');
        checkLayout(label, m, 2);
        await checkIdleAlike(label, '#chat-mic', '#chat-openmic');
        assert.match(m.voice[0].label, /Dictate/, `${label}: the first button is Dictate`);
        assert.match(m.voice[1].label, /Open Mic/, `${label}: the second is Open Mic`);
        assert.equal(await js("document.querySelector('#chat-openmic > svg line') ? document.querySelectorAll('#chat-openmic > svg line').length : 0"), 5, `${label}: Open Mic is a waveform, not a second microphone`);
        assert.equal(await js("[...document.querySelectorAll('#overflow-menu .overflow-menu-item')].some(b => /^Dictate/.test(b.textContent.trim()))"), false, `${label}: no Dictate row left in the + menu`);
        await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'Tab order'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
        await checkTabOrder(label, '.chat-input-bar', ['#chat-mic', '#chat-openmic', '#chat-send']);
        await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); document.activeElement?.blur(); })()");
        await checkReducedMotion(label, ['#chat-mic', '#chat-openmic'],
          { selector: '#chat-openmic', set: "n.classList.add('active'); n.dataset.micState = 'listening'", unset: "n.classList.remove('active'); n.removeAttribute('data-mic-state')" });
        if (screen === 'main chat') {
          await dictate(label, { button: '#chat-mic', input: '#chat-input' });
          await picture(`chat-${look}-${widthName}-idle`, '.chat-composer-dock', 40);
          // Open Mic: starts listening, the session is told, a second press ends it and releases the microphone.
          await js('window.__cv.stopped = 0');
          await js("document.querySelector('#chat-openmic').click()");
          await waitFor("document.querySelector('#chat-openmic').dataset.micState === 'listening'");
          assert.equal(await js("document.querySelector('#chat-openmic').getAttribute('aria-pressed')"), 'true', `${label}: Open Mic is pressed while live`);
          assert.match(await js("document.querySelector('#chat-openmic').getAttribute('aria-label')"), /^Stop/, `${label}: while live Open Mic's name says what a press does (Stop), as Forge's and Bots' Dictate do`);
          assert.ok(await js("document.querySelector('#chat-openmic').classList.contains('active')"), `${label}: Open Mic shows live`);
          await picture(`chat-${look}-${widthName}-live`, '.chat-composer-dock', 40);
          await delay(700);  // let the colour settle on the spring before reading it
          const liveLook = JSON.parse(await js("JSON.stringify((n => { const c = getComputedStyle(n); return { colour: c.color, background: c.backgroundColor, border: c.borderTopColor, state: n.dataset.micState || null, active: n.classList.contains('active') }; })(document.querySelector('#chat-openmic')))"));
          await js("document.querySelector('#chat-openmic').click()");
          await waitFor("!document.querySelector('#chat-openmic').classList.contains('active')");
          assert.equal(await js("document.querySelector('#chat-openmic').getAttribute('aria-pressed')"), 'false', `${label}: not pressed once ended`);
          assert.match(await js("document.querySelector('#chat-openmic').getAttribute('aria-label')"), /^Start/, `${label}: and its name goes back to Start`);
          assert.ok((await js('window.__cv.stopped')) >= 1, `${label}: ending Open Mic releases the microphone`);
          await delay(700);  // the colour eases back over the 410 ms spring
          const idleLook = JSON.parse(await js("JSON.stringify((n => { const c = getComputedStyle(n); return { colour: c.color, background: c.backgroundColor, border: c.borderTopColor, state: n.dataset.micState || null, active: n.classList.contains('active') }; })(document.querySelector('#chat-openmic')))"));
          assert.equal(liveLook.active, true, `${label}: Open Mic is .active while live`);
          assert.ok(['colour', 'background', 'border'].some(k => liveLook[k] !== idleLook[k]), `${label}: the live state looks different from idle (live ${JSON.stringify(liveLook)}; idle ${JSON.stringify(idleLook)})`);
          assert.notEqual(liveLook.background, idleLook.background, `${label}: the live fill differs from idle`);
          for (let i = 0; i < 50; i++) { const last = writes.findLast(w => /\/api\/sessions\/s1\/open-mic$/.test(w.path)); if (last && JSON.parse(last.body).active === false) break; await delay(100); }
          assert.equal(JSON.parse(writes.findLast(w => /\/api\/sessions\/s1\/open-mic$/.test(w.path)).body).active, false, `${label}: the session was told Open Mic ended`);
        } else {
          // A new chat: Open Mic is the same button and starts the chat; Dictate works with no session yet.
          await dictate(label, { button: '#chat-mic', input: '#chat-input' });
        }
        noErrors(label);
      }
    }
  }

  // ==== 1b. Dictate, live (David, 2026-12-17): the words show in the box while you talk ===============================
  // With a warm GPU recognizer, the microphone's audio goes to /api/speech/partial about once a second and the words
  // land where the caret was, replaced as they firm up; Stop's full pass has the last word. Escape puts the box back.
  // Sending sends the box as it is and writes nothing into it afterwards.
  {
    // Live words are behind host feature chat_calls: on for this block, and a first round with it off shows none.
    await setLook('night'); await size(1440, 900); await openChat('s1');
    const live = (extra = '') => js(`(async () => { const g = window.__cv; g.live = true; g.partials.length = 0; g.prepared.length = 0; g.transcribes.length = 0; g.stopped = 0; g.transcribeDelay = 0;
      g.heard = ['Fix the', 'Fix the product page']; ${extra}
      (await import('/static/js/voiceInput.js')).refreshSpeechStatus(); return true; })()`);
    const typeIn = (value, caret) => js(`(() => { const i = document.querySelector('#chat-input'); i.value = ${q(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.focus(); i.setSelectionRange(${caret}, ${caret}); return true; })()`);
    const box = () => js("document.querySelector('#chat-input').value");
    const recording = () => js("document.querySelector('#chat-mic').classList.contains('recording')");
    const idle = "!document.querySelector('#chat-mic').classList.contains('recording') && !document.querySelector('#chat-mic').classList.contains('busy')";

    demoState.chatCalls = false;
    await js("import('/static/js/chatCall.js').then(m => m._forgetFeatures()), true");
    await live("g.transcript = 'hello world';");
    await typeIn('Draft', 5);
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor("document.querySelector('#chat-mic').classList.contains('recording')");
    await delay(2200);
    assert.equal(await box(), 'Draft', 'chat_calls off: no live words while recording');
    assert.equal(await js('window.__cv.partials.length'), 0, 'chat_calls off: nothing is sent for live words');
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor(idle);
    assert.equal(await box(), 'Draft hello world', 'chat_calls off: the words land on Stop, as before');
    demoState.chatCalls = true;
    await js("import('/static/js/chatCall.js').then(m => m._forgetFeatures()), true");

    // The words appear as they are heard, between what was typed before and after the caret, and grow in place.
    await live("g.transcript = 'fix the product page, please';");
    await typeIn('Please now', 7);
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor("document.querySelector('#chat-mic').classList.contains('recording')");
    await waitFor("document.querySelector('#chat-input').value === 'Please Fix the now'", 8000);
    assert.equal(await recording(), true, 'live dictation: the words show while still recording');
    await waitFor("document.querySelector('#chat-input').value === 'Please Fix the product page now'", 8000);
    const asked = await js('window.__cv.partials[0]');
    assert.deepEqual([asked.model, asked.backend], ['small.en', 'auto'], 'live dictation: the call\'s recognizer, on the GPU');
    assert.deepEqual(await js('window.__cv.prepared'), [{ model: 'small.en', backend: 'auto' }], 'live dictation: the recognizer is warmed once');
    assert.equal(await js("document.querySelector('#chat-input').selectionStart"), 'Please Fix the product page'.length, 'live dictation: the caret follows the words');
    await picture('chat-dictate-live-night', '.chat-composer-dock', 40);
    // Stop: the full pass replaces the words heard so far, in the same place.
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor(idle);
    assert.equal(await box(), 'Please fix the product page, please now', 'live dictation: the full pass replaces the live words');
    assert.equal(await js('window.__cv.transcribes.length'), 1, 'live dictation: one full pass');
    assert.ok((await js('window.__cv.stopped')) >= 1, 'live dictation: the microphone was released');

    // Escape while recording: the box as it was, the caret where it was, nothing transcribed.
    await live();
    await typeIn('Keep this', 4);
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor("document.querySelector('#chat-input').value.includes('Fix the')", 8000);
    await js("document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true");
    await waitFor(idle);
    assert.equal(await box(), 'Keep this', 'Escape: the box as it was before dictating');
    assert.equal(await js("document.querySelector('#chat-input').selectionStart"), 4, 'Escape: the caret back where it was');
    assert.equal(await js('window.__cv.transcribes.length'), 0, 'Escape: nothing is transcribed');
    assert.ok((await js('window.__cv.stopped')) >= 1, 'Escape: the microphone was released');
    assert.match(await js("document.querySelector('#chat-mic').getAttribute('aria-label')"), /^Dictate/, 'Escape: back to Dictate');

    // Typing over the live words: the person's text wins and the full pass does not overwrite it.
    await live("g.transcript = 'should not land';");
    await typeIn('', 0);
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor("document.querySelector('#chat-input').value === 'Fix the'", 8000);
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'Fix the header instead'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await delay(1600);
    assert.equal(await box(), 'Fix the header instead', 'typed over: no live words are written over the person\'s text');
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor(idle);
    assert.equal(await box(), 'Fix the header instead', 'typed over: the full pass leaves the person\'s text alone');

    // Sending while dictating: what the box holds is sent, the microphone stops, and nothing lands in the box later.
    await live("g.transcript = 'late words';");
    await typeIn('', 0);
    const sentBefore = writes.filter(w => /\/api\/(chat|sessions\/s1\/messages)/.test(w.path)).length;
    await js("document.querySelector('#chat-mic').click(), true");
    await waitFor("document.querySelector('#chat-input').value === 'Fix the'", 8000);
    await js("document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true");
    await waitFor(idle);
    await waitFor("document.querySelector('#chat-input').value === ''", 8000);
    await delay(1600);
    assert.equal(await box(), '', 'sent while dictating: nothing is written into the box afterwards');
    assert.equal(await js('window.__cv.transcribes.length'), 0, 'sent while dictating: no full pass runs');
    assert.ok((await js('window.__cv.stopped')) >= 1, 'sent while dictating: the microphone was released');
    assert.ok(writes.filter(w => /\/api\/(chat|sessions\/s1\/messages)/.test(w.path)).length > sentBefore || await js("[...document.querySelectorAll('#chat-messages .msg.user')].some(n => n.textContent.includes('Fix the'))"),
      'sent while dictating: the words in the box were sent');
    // Leave the stand-ins as the later checks expect them.
    demoState.chatCalls = false;
    await js("import('/static/js/chatCall.js').then(m => m._forgetFeatures()), true");
    await js("(async () => { window.__cv.live = false; window.__cv.transcript = 'hello world'; window.__cv.transcribes.length = 0; (await import('/static/js/voiceInput.js')).refreshSpeechStatus(); return true; })()");
    noErrors('live dictation');
    console.log('PASS: Dictate shows the words in the box while you talk; Stop, Escape, typing over and sending behave.');
  }

  // ==== 2. A refused microphone still says so, and the state does not stick ===========================================
  await setLook('night'); await size(1440, 900); await openChat('s1');
  await js(`(() => { window.__cv.realGum = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('blocked', 'NotAllowedError'); }; })()`);
  await js("document.querySelector('#chat-mic').click()");
  await waitFor("[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('Microphone access was blocked'))");
  assert.equal(await js("document.querySelector('#chat-mic').classList.contains('recording')"), false, 'a refused microphone leaves Dictate idle');
  await js("document.querySelector('#chat-openmic').click()");
  await waitFor("[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('Open Mic'))");
  await delay(400);
  assert.equal(await js("document.querySelector('#chat-openmic').classList.contains('active')"), false, 'a refused microphone does not leave Open Mic shown as live');
  await js("navigator.mediaDevices.getUserMedia = window.__cv.realGum; document.querySelectorAll('.toast').forEach(t => t.remove()); true");

  // ==== 3. Forge Home and a Forge session =============================================================================
  for (const look of Object.keys(LOOKS)) {
    for (const [widthName, width, height] of WIDTHS) {
      await setLook(look); await size(width, height);
      await openForgeHome();
      let label = `Forge Home, ${look}, ${widthName}`;
      await js("(() => { const i = document.querySelector('#forge-message'); i.value = 'Fix it'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      let m = await measure(['.forge-composer .ms-forge-mic'], '.forge-composer-send');
      checkLayout(label, m, 1);
      assert.match(m.voice[0].label, /Dictate/, `${label}: the button is Dictate`);
      assert.equal(await exists('.forge-composer #chat-openmic, .forge-composer .chat-openmic-btn'), false, `${label}: Forge has no Open Mic button (it has no voice conversation to open)`);
      await js("(() => { const i = document.querySelector('#forge-message'); i.value = 'Fix it'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await checkTabOrder(label, '.forge-composer', ['.forge-composer .ms-forge-mic']);
      await checkKeepsFocus(label, '.forge-composer .ms-forge-mic');
      await checkReducedMotion(label, ['.forge-composer .ms-forge-mic'], null);
      await js("document.querySelector('#forge-message').value = ''; true");
      await dictate(label, { button: '.forge-composer .ms-forge-mic', input: '#forge-message' });
      noErrors(label);

      await openForgeSession();
      label = `Forge session, ${look}, ${widthName}`;
      await js("(() => { const i = document.querySelector('.forge-pane .forge-transcript-input'); i.value = 'Next step'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      m = await measure(['.forge-transcript-footer .ms-forge-mic'], '.forge-transcript-footer .forge-send');
      checkLayout(label, m, 1);
      await checkTabOrder(label, '.forge-transcript-composer', ['.forge-transcript-footer .ms-forge-mic', '.forge-transcript-footer .forge-send']);
      await checkKeepsFocus(label, '.forge-transcript-footer .ms-forge-mic');
      await checkReducedMotion(label, ['.forge-transcript-footer .ms-forge-mic'], null);
      await js("(() => { const i = document.querySelector('.forge-pane .forge-transcript-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await dictate(label, { button: '.forge-transcript-footer .ms-forge-mic', input: '.forge-pane .forge-transcript-input' });
      noErrors(label);
    }
  }

  // -- A bot's Dictate, on either page: transcribing, and Escape.
  const transcribing = async label => {
    // While a clip is transcribed the button says so and a press does nothing: no second recording, no second insert.
    await js("window.__cv.transcribeDelay = 900; window.__cv.transcribes.length = 0; window.__cv.gum.length = 0; (() => { const i = document.querySelector('#chat-input'); i.value = 'Draft'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await js("document.querySelector('#chat-mic').click()");
    await waitFor("document.querySelector('#chat-mic').classList.contains('recording')");
    await js("document.querySelector('#chat-mic').click()");
    await waitFor("document.querySelector('#chat-mic').classList.contains('busy')");
    const busy = await js(`(() => { const n = document.querySelector('#chat-mic'); return { label: n.getAttribute('aria-label'), pressed: n.getAttribute('aria-pressed'), busy: n.getAttribute('aria-busy'), recording: n.classList.contains('recording') }; })()`);
    assert.equal(busy.label, 'Transcribing', `${label}: while transcribing the button says so (${busy.label})`);
    assert.equal(busy.busy, 'true', `${label}: and is aria-busy`);
    assert.equal(busy.pressed, 'false', `${label}: and is no longer pressed`);
    assert.equal(busy.recording, false, `${label}: and no longer shows recording`);
    await js("document.querySelector('#chat-mic').click()");
    await delay(250);
    assert.equal(await js('window.__cv.gum.length'), 1, `${label}: a press during transcription does not start a second recording`);
    assert.equal(await js("document.querySelector('#chat-mic').classList.contains('recording')"), false, `${label}: nor show one`);
    await waitFor("document.querySelector('#chat-input').value.includes('hello world') && !document.querySelector('#chat-mic').classList.contains('busy')");
    await delay(400);
    assert.equal(await js("document.querySelector('#chat-input').value"), 'Draft hello world', `${label}: the words are inserted once`);
    assert.equal(await js('window.__cv.transcribes.length'), 1, `${label}: one clip was transcribed`);
    assert.equal(await js("document.querySelector('#chat-mic').getAttribute('aria-label')"), 'Dictate a message', `${label}: back to Dictate afterwards`);
    await js("window.__cv.transcribeDelay = 0; (() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    // Escape stops a recording and the button stops showing it.
    await js("document.querySelector('#chat-mic').click()");
    await waitFor("document.querySelector('#chat-mic').classList.contains('recording')");
    await js("document.querySelector('#chat-input').focus(); document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor("!document.querySelector('#chat-mic').classList.contains('recording')");
    assert.equal(await js("document.querySelector('#chat-mic').getAttribute('aria-pressed')"), 'false', `${label}: Escape ends dictation and the button shows it`);
  };

  // ==== 4. A Bots conversation =========================================================================================
  await withBotsChat(async ({ botId, sid }) => {
    for (const look of Object.keys(LOOKS)) {
      for (const [widthName, width, height] of WIDTHS) {
        await setLook(look); await size(width, height);
        for (const form of ['simple', 'advanced']) {
          const label = `Bots (${form}), ${look}, ${widthName}`;
          await js(`import('/static/js/botsUi.js').then(m => m.setAdvanced(${form === 'advanced'}))`);
          await waitFor(`document.querySelector('.bots-composer').dataset.form === ${q(form)}`);
          await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'Typing'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
          const m = await measure(['#chat-mic', '.bots-composer-call .agent-call-open'], '#chat-send');
          try { checkLayout(label, m, 2); } catch (e) {
            const dump = await js("JSON.stringify([...document.querySelector('.chat-input-bottom').children].map(c => { const r = c.getBoundingClientRect(); return [c.className.slice(0, 40), Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), getComputedStyle(c).display]; }).concat([['row', Math.round(document.querySelector('.chat-input-bottom').getBoundingClientRect().width)]]).concat([...(function*() { let n = document.querySelector('.bots-composer'); while (n && n !== document.body) { const r = n.getBoundingClientRect(); yield ['anc ' + (n.className || n.tagName).toString().slice(0, 30), Math.round(r.left), Math.round(r.width), innerWidth]; n = n.parentElement; } })()]))");
            throw new Error(`${e.message} | row children [class,left,top,w,h,display]: ${dump}`);
          }
          await checkIdleAlike(label, '#chat-mic', '.bots-composer-call .agent-call-open');
          assert.match(m.voice[0].label, /Dictate/, `${label}: the first button is Dictate`);
          assert.match(m.voice[1].label, /^Call /, `${label}: the second is the voice conversation (Call)`);
          // The conversation keeps a sensible width: at least 360 px (a composer row needs about 340 px for its input plus Dictate, Call and Send),
          // and the threads list is still one press away: beside the chat on a wide window, over it (as on a phone) on a narrow one.
          const geo = await js("(() => { const c = document.querySelector('.bots-convo-card').getBoundingClientRect(), r = document.querySelector('.chat-input-bar').getBoundingClientRect(); return { card: Math.round(c.width), row: Math.round(r.width), sheet: document.querySelector('.bots-chatgrid').classList.contains('is-sheet') }; })()");
          assert.ok(geo.card >= 360, `${label}: the conversation card is at least 360 px wide (${geo.card}px)`);
          assert.ok(geo.row >= 250, `${label}: the prompt bar is at least 250 px wide (${geo.row}px)`);
          if (widthName === '1100') assert.equal(geo.sheet, true, `${label}: at 1100 px the threads open over the chat`);
          const listOpen = () => js("(() => { const n = document.querySelector('#bots-convos'); return !!n && !n.hidden && !n.inert && n.getClientRects().length > 0; })()");
          if (await listOpen()) await js("document.querySelector('.bots-head-convos').click()");
          await waitFor("document.querySelector('#bots-convos').hidden || document.querySelector('#bots-convos').inert");
          await js("document.querySelector('.bots-head-convos').click()");
          await waitFor("(() => { const n = document.querySelector('#bots-convos'); return !n.hidden && !n.inert && n.getClientRects().length > 0; })()");
          assert.ok(await js("document.querySelector('#bots-convos').contains(document.activeElement)"), `${label}: opening the threads moves focus into them`);
          assert.equal(await js("document.querySelector('.bots-head-convos').getAttribute('aria-expanded')"), 'true', `${label}: the Chats button says the list is open`);
          if (geo.sheet) {
            await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
            await waitFor("document.querySelector('#bots-convos').hidden || document.querySelector('#bots-convos').inert");
            assert.ok(await js("document.activeElement === document.querySelector('.bots-head-convos')"), `${label}: Escape closes the threads and focus goes back to the Chats button`);
          }  // on a wide window the list is left open, as it started
          assert.equal(await js("document.querySelector('#chat-send').dataset.kind"), 'send', `${label}: Send is Send`);
          await checkTabOrder(label, '.bots-composer', ['#chat-mic', '.bots-composer-call .agent-call-open', '#chat-send']);
          await checkReducedMotion(label, ['#chat-mic', '.bots-composer-call .agent-call-open'], null);
          // A Dictate the host cannot use is hidden (no recording support): it draws nothing and takes no room. 2026-12-16: the bar has no auto
          // margin to hand on (the old Advanced row did); Call must simply stay beside Send, close to it.
          const hid = await js(`(() => { const mic = document.querySelector('#chat-mic'), call = document.querySelector('.bots-composer-call .agent-call-open'), send = document.querySelector('#chat-send'); mic.hidden = true;
            const out = { display: getComputedStyle(mic).display, rects: mic.getClientRects().length, callShown: call.getClientRects().length > 0, gap: send.getBoundingClientRect().left - call.getBoundingClientRect().right }; mic.hidden = false; return out; })()`);
          assert.equal(hid.display, 'none', `${label}: a hidden Dictate is display: none (${hid.display})`);
          assert.equal(hid.rects, 0, `${label}: a hidden Dictate draws nothing`);
          assert.ok(hid.callShown && hid.gap >= -0.5 && hid.gap <= 16, `${label}: with Dictate hidden, Call stays beside Send (gap ${hid.gap}px)`);
          await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
          assert.equal(await js("document.querySelector('#chat-send').dataset.kind"), 'send', `${label}: with nothing typed the round button rests as Send, not a second Call`);
          assert.equal(await js("document.querySelector('#chat-send').disabled"), false, `${label}: and, as in Chats, is a resting Send (the bar only disables it for content that cannot go yet)`);
          if (form === 'simple') {
            await dictate(label, { button: '#chat-mic', input: '#chat-input' });
            await transcribing(label);
            // Call: opens the call screen; closing it before it starts leaves the composer as it was.
            await js("document.querySelector('.bots-composer-call .agent-call-open').click()");
            await waitFor("document.querySelector('dialog.agent-call')?.open");
            await js("document.querySelector('.agent-call-minimize').click()");
            await waitFor("!document.querySelector('dialog.agent-call')?.open");
            assert.ok(await exists('.bots-composer-call .agent-call-open'), `${label}: the Call button is back after the call screen closes`);
            await picture(`bots-${look}-${widthName}-idle`, '.bots-composer', 40);
          }
          noErrors(label);
        }
      }
    }
    // Opening a bot at a narrow window must not flash the threads list: sheet mode is decided before the first paint. The page is sampled on
    // every frame from the moment the bot is opened; no frame may draw the threads list, and every frame with the chat grid is already a sheet.
    await js("import('/static/js/botsUi.js').then(m => m.setAdvanced(false)); true");
    await setLook('night'); await size(1100, 800);
    await js("localStorage.removeItem('kairos:bots-convos-open'); true");  // 'Chats' remembered open (the default)
    await navigate('botsHome');
    await js(`(() => { const g = window.__flash = { frames: [], on: true };
      const tick = () => { if (!g.on) return; const grid = document.querySelector('.bots-chatgrid'), list = document.querySelector('#bots-convos');
        if (grid && list) g.frames.push({ sheet: grid.classList.contains('is-sheet'), opacity: parseFloat(getComputedStyle(list).opacity), drawn: list.getClientRects().length > 0 });
        requestAnimationFrame(tick); };
      requestAnimationFrame(tick); return true; })()`);
    await navigate('botsShell', { agentId: botId, sessionId: sid });
    await waitFor("document.querySelectorAll('.bots-log .bots-msg').length >= 2");
    await delay(500);
    const flash = await js("(() => { window.__flash.on = false; return window.__flash.frames; })()");
    assert.ok(flash.length >= 3, `Bots at 1100 px: the page was sampled while the bot opened (${flash.length} frames)`);
    assert.ok(flash.every(f => f.sheet), 'Bots at 1100 px: the threads sheet mode is on in every frame from the first, not after it');
    assert.ok(flash.every(f => !(f.drawn && f.opacity > 0.01)), `Bots at 1100 px: the threads list is never drawn over the chat while the bot opens (${JSON.stringify(flash.filter(f => f.drawn && f.opacity > 0.01).slice(0, 3))})`);
    assert.equal(await js("document.querySelector('.bots-head-convos').getAttribute('aria-expanded')"), 'false', 'Bots at 1100 px: the Chats button says the list is closed');
  });

  // ==== 4a. The same on the 2.4.0 page, the one that ships ============================================================
  // Dictate is right before Send as everywhere; Call is in the page's head, not in the prompt bar (David, 2026-12-18; the call itself:
  // bots-ring24-checks.cjs, and the page's conversations menu, which took the threads list's place: bots-kept24-checks.cjs).
  await withBotsChat(async () => {
    assert.ok(await exists('.bv-chat .bots-composer.is-bar'), 'the drawn page is on screen');
    for (const look of Object.keys(LOOKS)) {
      for (const [widthName, width, height] of WIDTHS) {
        await setLook(look); await size(width, height);
        const label = `Bots (2.4.0), ${look}, ${widthName}`;
        await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'Typing'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
        const m = await measure(['#chat-mic'], '#chat-send');
        checkLayout(label, m, 1);
        assert.match(m.voice[0].label, /Dictate/, `${label}: the button is Dictate`);
        const calls = await js(`[...document.querySelectorAll('.bv-chat button, .rd-topbar button, #wt-bar button')].filter(n => n.getClientRects().length && /^Call /.test(n.getAttribute('aria-label') || '')).map(n => { const r = n.getBoundingClientRect(); return { inBar: !!n.closest('.bots-composer'), top: Math.round(r.top) }; })`);
        assert.ok(calls.length === 1 && !calls[0].inBar && calls[0].top < 60, `${label}: one Call, in the page's head (${JSON.stringify(calls)})`);
        const row = await js("Math.round(document.querySelector('.chat-input-bar').getBoundingClientRect().width)");
        assert.ok(row >= 250, `${label}: the prompt bar is at least 250 px wide (${row}px)`);
        await checkTabOrder(label, '.bots-composer', ['#chat-mic', '#chat-send']);
        await checkReducedMotion(label, ['#chat-mic'], null);
        const hid = await js("(() => { const mic = document.querySelector('#chat-mic'); mic.hidden = true; const out = [getComputedStyle(mic).display, mic.getClientRects().length]; mic.hidden = false; return out; })()");
        assert.deepEqual(hid, ['none', 0], `${label}: a hidden Dictate draws nothing and takes no room`);
        await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
        assert.deepEqual(await js("(() => { const n = document.querySelector('#chat-send'); return [n.dataset.kind, n.disabled]; })()"), ['send', false], `${label}: with nothing typed the button rests as Send`);
        await dictate(label, { button: '#chat-mic', input: '#chat-input' });
        await transcribing(label);
        await picture(`bots24-${look}-${widthName}-idle`, '.bots-composer', 40);
        noErrors(label);
      }
    }
  }, { drawn: true });

  // ==== 4b. The voice buttons survive a resize across 768 px, and the terminal chat style ===============================
  // 'Mid-use' means the button is live when the window changes: the same buttons stay (the page does not rebuild them), their state and
  // names stay, and they end up where each layout wants them.
  await navigate('home'); await waitFor("!!document.querySelector('#app-switcher')");  // out of Bots mode first, as section 5 does
  await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
  await setLook('night'); await size(1440, 900); await openChat('s1');
  await js("window.__tag = { mic: document.querySelector('#chat-mic'), om: document.querySelector('#chat-openmic') }; (() => { const i = document.querySelector('#chat-input'); i.value = 'Draft'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
  const stateOf = () => js(`(() => { const t = window.__tag, mic = document.querySelector('#chat-mic'), om = document.querySelector('#chat-openmic');
    return { micSame: mic === t.mic, omSame: om === t.om, recording: mic.classList.contains('recording'), micPressed: mic.getAttribute('aria-pressed'), micLabel: mic.getAttribute('aria-label'),
      omActive: om.classList.contains('active'), omPressed: om.getAttribute('aria-pressed'), omLabel: om.getAttribute('aria-label'), omState: om.dataset.micState || null,
      omInBar: !!document.querySelector('.chat-input-right > #chat-openmic'), omInMore: document.getElementById('overflow-menu').contains(om), micInBar: !!document.querySelector('.chat-input-right > #chat-mic'),
      barOrder: [...document.querySelector('.chat-input-right').children].map(n => n.id).filter(Boolean).join(',') }; })()`);
  // Dictate, mid-recording: desktop to phone and back.
  await js("document.querySelector('#chat-mic').click()");
  await waitFor("document.querySelector('#chat-mic').classList.contains('recording')");
  await size(390, 844); await delay(300);
  let st = await stateOf();
  assert.ok(st.micSame && st.omSame, 'resize to a phone mid-recording: the same buttons, not rebuilt ones');
  assert.ok(st.recording && st.micPressed === 'true' && /^Stop/.test(st.micLabel), `resize to a phone mid-recording: Dictate is still recording, pressed and named Stop (${JSON.stringify(st)})`);
  assert.ok(st.micInBar && st.omInMore && !st.omInBar, `resize to a phone: Dictate stays by Send and Open Mic goes into More (${JSON.stringify(st)})`);
  await size(1440, 900); await delay(300);
  st = await stateOf();
  assert.ok(st.micSame && st.omSame && st.recording && st.micPressed === 'true', `back on a desktop mid-recording: same buttons, still recording and pressed (${JSON.stringify(st)})`);
  assert.equal(st.barOrder, 'chat-mic,chat-openmic,chat-send', 'back on a desktop: Dictate, Open Mic, Send in that order');
  await js("document.querySelector('#chat-mic').click()");
  await waitFor("document.querySelector('#chat-input').value.includes('hello world') && !document.querySelector('#chat-mic').classList.contains('busy')");
  assert.equal(await js("document.querySelector('#chat-mic').getAttribute('aria-pressed')"), 'false', 'after the resize the recording still stops cleanly and transcribes');
  // Open Mic, mid-conversation: desktop to phone and back.
  await js("window.__cv.stopped = 0; document.querySelector('#chat-openmic').click()");
  await waitFor("document.querySelector('#chat-openmic').dataset.micState === 'listening'");
  await size(390, 844); await delay(300);
  st = await stateOf();
  assert.ok(st.omSame && st.omActive && st.omPressed === 'true' && /^Stop/.test(st.omLabel) && st.omState === 'listening', `resize to a phone mid-Open Mic: same button, still live, pressed, named Stop (${JSON.stringify(st)})`);
  assert.ok(st.omInMore && !st.omInBar, 'resize to a phone mid-Open Mic: it sits in More');
  await size(1440, 900); await delay(300);
  st = await stateOf();
  assert.ok(st.omSame && st.omActive && st.omPressed === 'true' && st.omState === 'listening' && st.omInBar && !st.omInMore, `back on a desktop mid-Open Mic: same button, live, back beside Send (${JSON.stringify(st)})`);
  assert.equal(st.barOrder, 'chat-mic,chat-openmic,chat-send', 'back on a desktop with Open Mic live: Dictate, Open Mic, Send in that order');
  await js("document.querySelector('#chat-openmic').click()");
  await waitFor("!document.querySelector('#chat-openmic').classList.contains('active')");
  assert.ok((await js('window.__cv.stopped')) >= 1, 'after the resize, ending Open Mic still releases the microphone');
  noErrors('resize mid-use');

  // The terminal chat style: sharp 34 px squares like its Send, the same order, the same states (red Dictate, live Open Mic).
  try {
    await setChatStyle('terminal'); await size(1440, 900); await openChat('s1');
    const label = 'terminal chat style, main chat';
    const m = await measure(['#chat-mic', '#chat-openmic'], '#chat-send');
    assert.ok(!m.missing && m.domOrder, `${label}: Dictate, Open Mic, Send in that order`);
    for (const v of m.voice) {
      assert.ok(v.shown && v.label && v.title, `${label}: shown and named`);
      assert.ok(Math.abs(v.w - 34) <= 1 && Math.abs(v.h - 34) <= 1 && Math.abs(v.h - m.send.h) <= 1.5, `${label}: 34 px, the size of the terminal Send (${v.w} x ${v.h} vs ${m.send.h})`);
      assert.equal(v.radius, '10px', `${label}: sharp like the terminal Send, not round (${v.radius})`);
      assert.equal(v.bgImage, 'none', `${label}: nothing gold on them`);
      assert.ok(Math.abs(v.cy - m.send.cy) <= 2, `${label}: on Send's row`);
    }
    assert.ok(m.voice[0].right <= m.voice[1].left + 0.5 && m.voice[1].right <= m.send.left + 0.5, `${label}: left to right on screen`);
    assert.equal(m.inPlus, false, `${label}: not in the + menu`);
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'Tab order'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await checkTabOrder(label, '.chat-input-bar', ['#chat-mic', '#chat-openmic', '#chat-send']);
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); document.activeElement?.blur(); })()");
    const paint = selector => js(`(() => { const c = getComputedStyle(document.querySelector(${q(selector)})); return { colour: c.color, border: c.borderTopColor, background: c.backgroundColor }; })()`);
    const token = name => js(`(() => { const p = document.createElement('span'); p.style.color = 'var(${name})'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()`);
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }); await delay(700);
    const idle = await paint('#chat-mic');
    await js("document.querySelector('#chat-mic').click()");
    await waitFor("document.querySelector('#chat-mic').classList.contains('recording')");
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }); await delay(700);
    const rec = await paint('#chat-mic');
    assert.equal(rec.colour, await token('--danger'), `${label}: Dictate turns danger-red while it records (${rec.colour})`);
    assert.notEqual(rec.colour, idle.colour, `${label}: and differs from idle`);
    await js("document.querySelector('#chat-mic').click()");
    await waitFor("!document.querySelector('#chat-mic').classList.contains('recording') && !document.querySelector('#chat-mic').classList.contains('busy')");
    await js("document.querySelector('#chat-openmic').click()");
    await waitFor("document.querySelector('#chat-openmic').dataset.micState === 'listening'");
    await dbg('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }); await delay(700);
    const live = await paint('#chat-openmic');
    assert.equal(live.colour, await token('--success'), `${label}: Open Mic listens in green (${live.colour})`);
    await js("document.querySelector('#chat-openmic').click()");
    await waitFor("!document.querySelector('#chat-openmic').classList.contains('active')");
    await checkReducedMotion(label, ['#chat-mic', '#chat-openmic'], null);
    noErrors(label);
  } finally { await setChatStyle('standard'); }

  // Forge on a phone: Dictate is where it always was (the end of the footer, after Send); on a desktop it is before Send; the window
  // can change between the two and the button follows without being rebuilt.
  await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
  await setLook('night'); await size(1440, 900);
  for (const [screen, open, mic, send, input] of [
    ['Forge Home', openForgeHome, '.forge-composer .ms-forge-mic', '.forge-composer-send', '#forge-message'],
    ['Forge session', openForgeSession, '.forge-transcript-footer .ms-forge-mic', '.forge-transcript-footer .forge-send', '.forge-pane .forge-transcript-input'],
  ]) {
    await open();
    const label = `${screen} on a phone`;
    await js(`window.__forgeMic = document.querySelector(${q(mic)}); true`);
    const where = () => js(`(() => { const m = document.querySelector(${q(mic)}), s = document.querySelector(${q(send)}), kids = [...m.parentElement.children];
      return { same: m === window.__forgeMic, shown: m.getClientRects().length > 0, after: kids.indexOf(m) > kids.indexOf(s), before: m.nextElementSibling === s, label: m.getAttribute('aria-label') || '', pressed: m.getAttribute('aria-pressed') }; })()`);
    await size(390, 844); await delay(400);
    let w = await where();
    // (Whether it is drawn on a phone depends on the phone composer's own rest/expanded state, which is not this change's; where it sits is.)
    assert.ok(w.same && w.after && !w.before, `${label}: the same button, at the end of the footer after Send (${JSON.stringify(w)})`);
    assert.match(w.label, /^Dictate/, `${label}: named`);
    assert.equal(w.pressed, 'false', `${label}: not pressed`);
    await size(1440, 900); await delay(400);
    w = await where();
    assert.ok(w.same && w.shown && w.before, `${label}: back on a desktop the same button is directly before Send (${JSON.stringify(w)})`);
    noErrors(label);
  }

  // ==== 5. A phone is left as it was =====================================================================================
  // Back to the main app first: the Bots conversation leaves the window in Bots mode, whose home has no new-chat cards.
  await navigate('home'); await waitFor("!!document.querySelector('#app-switcher')");
  await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
  await setLook('night'); await size(390, 844);
  await openChat('s1');
  const phone = await js(`(() => ({
    openMicInMore: document.getElementById('overflow-menu').contains(document.getElementById('chat-openmic')),
    openMicInBar: !!document.querySelector('.chat-input-right #chat-openmic'),
    micInRight: !!document.querySelector('.chat-input-right #chat-mic'),
    sendLast: document.querySelector('.chat-input-right').lastElementChild.id,
    dictateRowInMore: [...document.querySelectorAll('#overflow-menu .overflow-menu-item')].some(b => /^Dictate/.test(b.textContent.trim())),
  }))()`);
  assert.deepEqual(phone, { openMicInMore: true, openMicInBar: false, micInRight: true, sendLast: 'chat-send', dictateRowInMore: true }, 'the phone keeps Open Mic in More and Dictate beside Send as before');
  await size(1440, 900); await delay(300);
  assert.ok(await js("!!document.querySelector('.chat-input-right #chat-openmic')"), 'back on a desktop, Open Mic returns to the bar');
  assert.equal(await js("document.querySelector('.chat-input-right').lastElementChild.id"), 'chat-send', 'with Send still last');
  noErrors('the phone');
  await setLook('night');
  if (shots) { await pictureSet(); await botsPictures(); }
  console.log('PASS: Dictate and Open Mic sit beside Send in the main chat, the new chat, Forge Home, a Forge session and a Bots conversation (Night and Parchment, 1440 and 1100 px); each starts and stops; Tab and the rings are right; reduced motion fades; a phone is unchanged.');
  void capture; void toastText;
};
