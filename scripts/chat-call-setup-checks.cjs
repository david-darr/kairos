// The call setup card (2.4.0; Designs/Call setup/spec.md; static/js/chatCallSetup.js): what a call in a chat shows,
// right above the prompt bar, when pressing Voice chat cannot start the call without the person. Run alone with
// --chat-call-setup-only. It uses the saved chat of chat-call-checks.cjs (its backend answers while
// demoState.chatCalls is set).
//   - drawn, Parchment and Night, at 1440, 900 and 600 px: the download, download failed, the microphone blocked
//     (Windows, a Mac, a browser), speech recognition missing and the voice not connected; the card is as wide as the
//     prompt bar (680 at most), 6 px above it, not modal; one gold button, always last; the Voice chat button is gold
//   - live, with the call engine itself behind it (the page's fetch and microphone are stand-ins): the download with
//     its progress, Cancel (the download carries on), the same card on the next press, Stop download, a failed
//     download and Try again, the call starting by itself when the download is done; a blocked microphone, Open
//     settings and the call starting when the window has focus back; Update Kairos; the built-in voice for one call;
//     Esc, the gold Voice chat button, leaving the chat; the old call screen never comes forward
// Pictures go to CHAT_CALL_SHOTS (default data/ui-review/chat-call), named setup-*.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MB = 1048576;
const NEEDS = {
  download: { kind: 'download', model: 'small.en', sizeMb: 466, completed: 212 * MB, total: 466 * MB, gpuLink: true },
  failed: { kind: 'download-failed', text: 'The voice download stopped. Check your internet connection.' },
  mic: { kind: 'mic-blocked', text: 'Kairos needs your microphone for calls. Allow it, then try again.' },
  speech: { kind: 'speech-missing', text: '' },
  voice: { kind: 'voice', where: 'http://127.0.0.1:17493', what: 'no answer', gpuLink: true },
};
const SNAP = { active: false, starting: false, state: 'setup', micMuted: false, voiceMuted: false, hearing: '', working: false, busy: false, callId: null, startedAt: 0, error: '', revealed: false };

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.CHAT_CALL_SHOTS || path.join(root, 'data', 'ui-review', 'chat-call');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const mod = "import('/static/js/chatCall.js')";
  const openChat = async () => {
    await navigate('home'); await navigate('chat', { sessionId: 'kc1' });
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 'kc1' && document.querySelectorAll('#chat-messages .msg').length > 0");
    await waitFor("!!document.querySelector('.chat-call-setup')");
  };
  // The desktop shell's part of the card, stood in for: the platform, the microphone page and the updater.
  const shell = platform => js(`(() => { const w = window.__setupShell ||= { had: 'jarvis' in window, was: window.jarvis, mic: 0, update: 0, updates: true };
    if (${q(platform)} === 'browser') { if (w.was === undefined) delete window.jarvis; else window.jarvis = w.was; return true; }
    window.jarvis = { ...(w.was || {}), callSetup: { platform: ${q(platform)}, openMicSettings: async () => { w.mic++; return { ok: true }; }, update: async () => { w.update++; return { ok: w.updates }; } } };
    return window.jarvis.callSetup.platform === ${q(platform)}; })()`);
  const draw = async need => { await js(`${mod}.then(m => { m.mountedChatCall().surface.update(${JSON.stringify({ ...SNAP, setup: need })}); return true; })`); await delay(250); };
  const C = '.chat-call-setup';
  const read = () => js(`(() => {
    const c = document.querySelector(${q(C)}), bar = c.parentElement, voice = document.querySelector('#chat-openmic');
    const box = n => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom), r: Math.round(r.right) }; };
    const shown = n => !!n && !n.hidden && n.getClientRects().length > 0, cs = getComputedStyle(c);
    const buttons = [...c.querySelectorAll('.chat-call-setup-button')];
    const probe = document.createElement('i'); probe.style.color = 'var(--accent)'; c.append(probe); const accent = getComputedStyle(probe).color; probe.remove();
    return { open: shown(c), kind: c.dataset.kind, card: shown(c) ? box(c) : null, bar: box(bar), radius: cs.borderTopLeftRadius, padding: cs.paddingTop, border: cs.borderTopColor, accent,
      role: c.getAttribute('role'), label: c.getAttribute('aria-label'), said: c.querySelector('.chat-call-setup-said').textContent,
      title: c.querySelector('.chat-call-setup-title').textContent, text: shown(c.querySelector('.chat-call-setup-text')) ? c.querySelector('.chat-call-setup-text').textContent : '',
      tile: c.querySelector('.chat-call-setup-tile').dataset.tone, inset: shown(c.querySelector('.chat-call-setup-inset')) ? c.querySelector('.chat-call-setup-inset').textContent : '',
      progress: shown(c.querySelector('.chat-call-setup-progress')) ? { now: c.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), words: [...c.querySelectorAll('.chat-call-setup-amount span')].map(n => n.textContent),
        fill: Math.round(c.querySelector('.chat-call-setup-fill').getBoundingClientRect().width / c.querySelector('.chat-call-setup-track').getBoundingClientRect().width * 100) } : null,
      link: shown(c.querySelector('.chat-call-setup-link')) ? { text: c.querySelector('.chat-call-setup-link').textContent, inFoot: !!c.querySelector('.chat-call-setup-foot .chat-call-setup-link'), y: box(c.querySelector('.chat-call-setup-link')).y } : null,
      buttons: buttons.map(n => n.textContent + (n.classList.contains('is-gold') ? ' *' : '')), heights: [...new Set(buttons.map(n => box(n).h))], rows: [...new Set(buttons.map(n => box(n).y))].length, inside: buttons.every(n => box(n).x >= box(c).x + 16 && box(n).r <= box(c).r - 16), buttonsY: buttons.length ? box(buttons[0]).y : 0,
      focus: document.activeElement?.closest(${q(C)}) ? document.activeElement.textContent : document.activeElement?.id || '',
      voiceGold: voice.classList.contains('is-call-setup'), voiceColor: getComputedStyle(voice).color, voiceFill: getComputedStyle(voice).backgroundColor, callBar: !document.querySelector('.chat-call-bar').hidden,
      modal: !!document.querySelector('dialog:modal'), oldScreen: (() => { const d = document.querySelector('dialog.agent-call[open]'); return !!d && getComputedStyle(d).opacity !== '0' && !d.classList.contains('is-headless'); })(),
      fits: (() => { const m = document.querySelector('#chat-main'); return m.scrollWidth <= m.clientWidth + 2; })() };
  })()`);
  const press = label => js(`[...document.querySelectorAll('${C} .chat-call-setup-button')].find(n => n.textContent === ${q(label)}).click(), true`);
  const closed = () => waitFor(`document.querySelector(${q(C)}).hidden === true`, 10000);

  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    demoState.chatCalls = true;
    await js(`${mod}.then(m => (m._forgetFeatures(), true))`);

    // -- drawn: every state, both looks, three widths -------------------------------------------------------------
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      await shell('win32'); await openChat();
      let at = await read();
      assert.equal(at.open, false, `${look}: no card until a call cannot start`); assert.equal(at.voiceGold, false);

      await draw(NEEDS.download); at = await read();
      assert.equal(at.open, true); assert.equal(at.kind, 'download');
      assert.deepEqual([at.role, at.label, at.said], ['group', 'Call setup', 'Getting voice ready'], `${look}: a labelled group, the state announced`);
      assert.equal(at.card.w, at.bar.w, `${look}: exactly as wide as the prompt bar`); assert.ok(at.card.w <= 680, `${look}: 680 px at most: ${at.card.w}`);
      assert.equal(at.card.x, at.bar.x); assert.equal(at.bar.y - at.card.b, 6, `${look}: 6 px above the prompt bar`);
      assert.deepEqual([at.radius, at.padding], ['12px', '16px']);
      assert.notEqual(at.border, at.accent, `${look}: the download has the plain line, not gold`);
      assert.equal(at.title, 'Getting voice ready'); assert.equal(at.text, 'A one-time download so Kairos can hear you. Your speech stays on this computer. The call starts when it finishes.');
      assert.deepEqual(at.progress, { now: '45', words: ['212 of 466 MB', '45%'], fill: 45 }, `${look}: the bar, the megabytes and the percentage`);
      assert.deepEqual(at.buttons, ['Stop download', 'Cancel'], `${look}: no gold button while it downloads`); assert.deepEqual(at.heights, [32]);
      assert.deepEqual({ text: at.link.text, inFoot: at.link.inFoot }, { text: 'Faster speech on your graphics card', inFoot: true }, `${look}: the graphics card link, left of the buttons`);
      assert.equal(at.focus, 'Cancel', `${look}: focus on Cancel in the download card`);
      assert.deepEqual([at.voiceGold, at.callBar, at.modal, at.oldScreen], [true, false, false, false], `${look}: Voice chat is gold, the prompt bar is as it was, nothing is modal`);
      { const rgb = text => (text.match(/[\d.]+/g) || []).slice(0, 3).map(Number), [got, gold] = [rgb(at.voiceColor), rgb(at.accent)];   // a colour still easing in may be one step off
        assert.ok(got.length === 3 && got.every((v, i) => Math.abs(v - gold[i]) <= 3), `${look}: the Voice chat icon is gold (${at.voiceColor}, gold is ${at.accent})`); } assert.notEqual(at.voiceFill, 'rgba(0, 0, 0, 0)', `${look}: on a tinted fill`);
      await shot(`setup-download-${look}`);
      // Before the total is known: an empty track and "Starting…". Where no graphics card is found: no link.
      await draw({ ...NEEDS.download, completed: 0, total: 0, gpuLink: false }); await delay(650); at = await read();   // the bar moves over half a second
      assert.deepEqual(at.progress, { now: null, words: ['Starting…', ''], fill: 0 }); assert.equal(at.link, null, `${look}: no link without a suitable graphics card`);

      await draw(NEEDS.failed); at = await read();
      assert.deepEqual([at.title, at.text, at.tile], ['The voice download stopped', 'Check your internet connection.', 'red']);
      assert.deepEqual(at.buttons, ['Cancel', 'Try again *']); assert.equal(at.border, at.accent, `${look}: gold line when the person has to do something`);
      assert.equal(at.focus, 'Try again', `${look}: focus on the gold button`); assert.equal(at.said, 'The voice download stopped');
      await shot(`setup-failed-${look}`);

      await draw(NEEDS.mic); at = await read();
      assert.deepEqual([at.title, at.text], ['The microphone is blocked', 'Kairos is not allowed to use it. Turn it on in your system settings, then try again.']);
      assert.equal(at.inset, 'Settings › Privacy & security › Microphone › Let desktop apps access your microphone');
      assert.deepEqual(at.buttons, ['Cancel', 'Try again', 'Open settings *'], `${look}: one gold button, last`); assert.equal(at.rows, 1);
      await shot(`setup-mic-windows-${look}`);

      await draw(NEEDS.speech); at = await read();
      assert.deepEqual([at.title, at.text, at.tile], ['Calls are not available in this copy of Kairos', 'Voice recognition is missing. Update Kairos to call.', 'gold']);
      assert.deepEqual(at.buttons, ['Close', 'Update Kairos *']);
      await shot(`setup-speech-${look}`);

      await draw(NEEDS.voice); at = await read();
      assert.deepEqual([at.title, at.text], ['The voice is not connected', 'Kairos cannot reach the voice server it speaks with. Start it, or call with the built-in voice.']);
      assert.equal(at.inset, 'http://127.0.0.1:17493 · no answer');
      assert.deepEqual(at.buttons, ['Cancel', 'Voice settings', 'Use the built-in voice *']);
      assert.equal(at.link.inFoot, false); assert.ok(at.link.y < at.buttonsY, `${look}: the link on its own line above the buttons`);
      await shot(`setup-voice-${look}`);
      await draw({ ...NEEDS.voice, where: 'Kokoro', what: 'not downloaded', gpuLink: false });
      assert.equal((await read()).inset, 'Kokoro · not downloaded', `${look}: an engine is named, not an address`);

      // No microphone at all, and an account that may not download the voice (David, 2026-12-17).
      await draw({ kind: 'no-mic', text: 'No microphone was found. Plug one in, then try again.' }); at = await read();
      assert.deepEqual([at.title, at.text, at.buttons], ["Kairos can't find a microphone", 'Plug one in or choose one in Settings, then try again.', ['Cancel', 'Try again *']], `${look}: no microphone`);
      await shot(`setup-no-mic-${look}`);
      await draw({ kind: 'need-admin' }); at = await read();
      assert.deepEqual([at.title, at.text, at.buttons], ['The voice is not downloaded yet', 'Ask an administrator for this computer to download the voice.', ['Close']], `${look}: not an administrator`);
      assert.equal(at.progress, null, `${look}: no progress for someone who cannot download`);
      await shot(`setup-need-admin-${look}`);
      // The other blocks: the same card, words only.
      for (const [kind, title, buttons] of [['no-model', 'Calls need a model', ['Cancel', 'Add a model *']], ['no-mic-window', 'This window cannot use a microphone', ['Close']],
        ['no-voice', 'This device has no voice', ['Cancel', 'Voice settings *']], ['not-answering', 'The call could not get ready', ['Cancel', 'Try again *']], ['tap', 'Tap to start the call', ['Cancel', 'Start *']]]) {
        await draw({ kind, text: 'x' }); at = await read();
        assert.deepEqual([at.title, at.buttons], [title, buttons], `${look}: ${kind}`);
      }

      // Narrow (900) and a slim pane (600): as wide as the prompt bar; the three buttons still on one line.
      for (const [width, name] of [[900, 'narrow'], [600, 'slim']]) {
        win.setContentSize(width, 800); await delay(500);
        await draw(NEEDS.mic); at = await read();
        assert.equal(at.card.w, at.bar.w, `${look} ${name}: as wide as the prompt bar`); assert.equal(at.bar.y - at.card.b, 6);
        assert.equal(at.rows, 1, `${look} ${name}: three buttons on one line at ${at.card.w} px`); assert.equal(at.fits, true, `${look} ${name}: the chat is no wider`);
        await shot(`setup-mic-${name}-${look}`);
        await draw(NEEDS.download); at = await read();
        assert.equal(at.card.w, at.bar.w); assert.equal(at.fits, true);
        await shot(`setup-download-${name}-${look}`);
        if (name === 'slim') for (const key of ['failed', 'speech', 'voice']) { await draw(NEEDS[key]); assert.equal((await read()).fits, true); await shot(`setup-${key}-slim-${look}`); }
      }
      win.setContentSize(380, 800); await delay(500);
      await draw(NEEDS.mic); at = await read();
      // At the narrowest the buttons wrap when they must (under about 420 px of card), never past the card's edge; gold stays last.
      assert.ok(at.inside && at.rows <= 2 && (at.rows === 2 || at.card.w >= 300), `${look}: the buttons stay inside a ${at.card.w} px card (${at.rows} line(s))`);
      assert.equal(at.buttons.at(-1), 'Open settings *', `${look}: gold last`); assert.equal(at.fits, true);
      await shot(`setup-mic-narrowest-${look}`);
      win.setContentSize(1440, 900); await delay(400);
      await draw(null); assert.equal((await read()).open, false);

      // A Mac, and Remote Access in a browser: only the microphone's words differ.
      await shell('darwin'); await openChat(); await draw(NEEDS.mic); at = await read();
      assert.equal(at.inset, 'System Settings › Privacy & Security › Microphone › Kairos'); assert.deepEqual(at.buttons, ['Cancel', 'Try again', 'Open settings *']);
      await shot(`setup-mic-mac-${look}`);
      await shell('linux'); await openChat(); await draw(NEEDS.mic); at = await read();
      assert.equal(at.inset, "Allow the microphone for Kairos in your system's sound or privacy settings."); assert.deepEqual(at.buttons, ['Cancel', 'Try again *']);
      await shell('browser'); await openChat(); await draw(NEEDS.mic); at = await read();
      assert.deepEqual([at.text, at.inset], ['This browser is not allowed to use it on this page. Allow it, then try again.', 'The icon left of the address › Microphone › Allow']);
      assert.deepEqual(at.buttons, ['Cancel', 'Try again *'], `${look}: a browser has no Open settings`);
      await shot(`setup-mic-browser-${look}`);
      await draw(NEEDS.speech);
      assert.equal((await read()).text, 'Voice recognition is missing on the computer that runs Kairos. Update Kairos there to call.');
      await draw(null);
    }

    // -- live: the call engine itself behind the card ---------------------------------------------------------------
    await setTheme('night'); await shell('win32');
    await js(String.raw`(async () => {
      const t = window.__setupTest = { s: { engine: true, downloaded: false, progress: { status: 'downloading', completed: 0, total: 0, done: false, error: null }, mic: 'ok', voices: 'kokoro', admin: true },
        downloads: 0, stops: 0, opened: 0, closed: 0, ends: [], starts: [], calls: {}, n: 0, opens: [], fetch: window.fetch, utterance: window.SpeechSynthesisUtterance, open: window.open,
        synthesis: Object.getOwnPropertyDescriptor(window, 'speechSynthesis'), getUserMedia: navigator.mediaDevices.getUserMedia, voiceKey: localStorage.getItem('kairos:neural-voice:') };
      window.open = url => { t.opens.push(String(url)); return null; };
      const ctx = t.ctx = new AudioContext({ sampleRate: 16000 }), source = ctx.createOscillator(), gain = ctx.createGain(); gain.gain.value = 0;
      const destination = t.destination = ctx.createMediaStreamDestination(); source.connect(gain); gain.connect(destination); source.start(); await ctx.resume();
      navigator.mediaDevices.getUserMedia = async () => {
        if (t.s.mic === 'blocked') throw new DOMException('Permission denied', 'NotAllowedError');
        if (t.s.mic === 'none') throw new DOMException('Requested device not found', 'NotFoundError');
        t.opened++; const stream = destination.stream.clone();
        for (const track of stream.getTracks()) { const stop = track.stop.bind(track); let stopped = false; track.stop = () => { if (!stopped) { stopped = true; t.closed++; stop(); } }; }
        return stream; };
      window.SpeechSynthesisUtterance = class extends EventTarget { constructor(text) { super(); this.text = text; } };
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { pending: false, speaking: false, getVoices: () => [{ name: 'Kairos Device Voice', lang: 'en-GB', localService: true }], addEventListener() {},
        speak(utterance) { this.pending = this.speaking = true; queueMicrotask(() => utterance.dispatchEvent(new Event('start'))); }, cancel() { this.pending = this.speaking = false; } } });
      const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (url, options) => {
        const path = String(url);
        if (path === '/api/agent-calls/choices') return json([{ id: 'fast', name: 'Fast conversation', kind: 'local', model: 'llama3.2' }]);
        if (path === '/api/agent-calls/voices') return json(t.s.voices === 'server' ? { url: 'http://127.0.0.1:17493', protocol: 'voicebox', voices: [], models: [], error: 'Local voice server unavailable. Start it and refresh voices.' }
          : { url: '', protocol: 'kokoro', voices: [], models: [], ...(t.s.voices === 'offer' ? { offer: { name: 'pocket', size_mb: 147 } } : {}), error: 'Local voice server unavailable. Start it and refresh voices.' });
        if (path.startsWith('/api/speech/optional/')) { t.optional = (t.optional || 0) + 1; return json({ ok: true }); }
        if (path === '/api/speech/status') return json({ engine_available: t.s.engine, active_model: null, call_model: 'small.en', acceleration: { supported: true, configured: false },
          models: [{ name: 'base.en', label: 'Base', size_mb: 142, downloaded: false }, { name: 'small.en', label: 'Small', size_mb: 466, downloaded: t.s.downloaded }] });
        if (path === '/api/speech/models/small.en/download' && !t.s.admin) { t.refused = (t.refused || 0) + 1; return new Response(JSON.stringify({ detail: 'Admin access required' }), { status: 403, headers: { 'Content-Type': 'application/json' } }); }
        if (path === '/api/speech/models/small.en/download') { t.downloads++; if (t.s.progress.error || t.s.progress.stopped) t.s.progress = { status: 'downloading', completed: 0, total: 0, done: false, error: null }; return json({ ok: true }); }
        if (path === '/api/speech/models/small.en/progress') return json(t.s.progress);
        if (path === '/api/speech/models/small.en/stop') { t.stops++; t.s.progress = { ...t.s.progress, status: 'stopped', stopped: true }; return json({ ok: true, stopped: true }); }
        if (path === '/api/speech/prepare') return json({ model: JSON.parse(options.body).model, engine: 'cpu', prepare_ms: 12 });
        if (path === '/api/speech/partial') return json({ busy: true, text: '' });
        if (path === '/api/agent-calls') { const body = JSON.parse(options.body); t.starts.push(body); const id = String(++t.n).padStart(32, '0');
          return json(t.calls[id] = { id, parent_id: body.parent_id, chat_call: true, ended: false, summary_state: 'open', jobs: [] }); }
        const match = path.match(/^\/api\/agent-calls\/([0-9]{32})(?:\/(.*))?$/);
        if (match) { const call = t.calls[match[1]], action = match[2];
          if (!action) return json(call);
          if (action === 'end') { t.ends.push(call.id); Object.assign(call, { ended: true, summary_state: 'none' }); return json(call); }
          if (action === 'watch') return new Response(new ReadableStream({ start(c) { options.signal?.addEventListener('abort', () => { try { c.close(); } catch {} }); } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
          return json({ ok: true, prepare_ms: 12 });
        }
        return t.fetch.call(window, url, options);
      };
      return true;
    })()`);
    const T = 'window.__setupTest';
    const voiceChat = () => js("document.querySelector('#chat-openmic').click(), true");
    const kind = k => waitFor(`!document.querySelector(${q(C)}).hidden && document.querySelector(${q(C)}).dataset.kind === ${q(k)}`, 15000)
      .catch(async error => { const at = await read(); throw new Error(`${error.message}\nthe card: ${JSON.stringify({ open: at.open, kind: at.kind, title: at.title, callBar: at.callBar, line: await js("document.querySelector('.chat-call-line').placeholder"), toast: await js("[...document.querySelectorAll('.toast')].map(n => n.textContent).join(' | ')") })}`); });
    const listening = () => waitFor("!document.querySelector('.chat-call-bar').hidden && document.querySelector('.chat-call-line').placeholder === 'Listening…'", 20000);
    const endCall = async () => { await js("document.querySelector('.chat-call-bar .chat-call-end').click(), true"); await waitFor("document.querySelector('.chat-call-bar').hidden === true", 10000); await delay(300); };
    try {
      await js("localStorage.setItem('kairos:call-show-kept', 'off'), true");   // "What this call keeps" is chat-call-checks' own; here it was turned off
      await openChat();
      const messages = await js("document.querySelectorAll('#chat-messages .msg').length");

      // An account that may not download the voice: the words, no download card first, nothing started or stopped.
      await js(`${T}.s.admin = false, true`);
      await voiceChat(); await kind('need-admin');
      let at = await read();
      assert.deepEqual([at.title, at.text, at.buttons, at.progress, at.oldScreen, at.callBar], ['The voice is not downloaded yet', 'Ask an administrator for this computer to download the voice.', ['Close'], null, false, false]);
      assert.deepEqual(await js(`[${T}.downloads, ${T}.stops, ${T}.refused]`), [0, 0, 1], 'live: nothing was downloaded');
      await shot('setup-live-need-admin-night');
      await press('Close'); await closed();
      await js(`${T}.s.admin = true, true`);

      // The first call: the download, with its progress.
      await voiceChat(); await kind('download');
      at = await read();
      assert.deepEqual(at.progress.words, ['Starting…', '']); assert.equal(at.focus, 'Cancel'); assert.equal(at.link.text, 'Faster speech on your graphics card');
      assert.deepEqual([at.voiceGold, at.callBar, at.modal, at.oldScreen], [true, false, false, false], 'live: the card, not the old call screen');
      assert.equal(await js(`${T}.downloads`), 1);
      await js(`${T}.s.progress = { status: 'downloading', completed: ${212 * MB}, total: ${466 * MB}, done: false, error: null }, true`);
      await waitFor(`document.querySelector('${C} [role=progressbar]').getAttribute('aria-valuenow') === '45'`, 5000);
      assert.deepEqual((await read()).progress.words, ['212 of 466 MB', '45%']);
      await shot('setup-live-download-night');
      // Typing in the prompt bar is still possible and does not close the card.
      await js("(() => { const i = document.querySelector('#chat-input'); i.focus(); i.value = 'still typing'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
      await delay(200); assert.equal((await read()).open, true, 'live: typing does not close the card');
      await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.chat-call-setup [data-action=cancel]').focus(); return true; })()");
      // Cancel ends the attempt; the download carries on.
      await press('Cancel'); await closed();
      at = await read();
      assert.deepEqual([at.voiceGold, at.callBar, at.focus], [false, false, 'chat-openmic'], 'live: the prompt bar is as it was, focus back on Voice chat');
      assert.equal(await js(`${T}.stops`), 0, 'live: Cancel does not stop the download'); assert.equal(await js(`${T}.starts.length`), 0, 'live: no call was started');
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg').length"), messages, 'live: nothing is written into the chat');
      // Voice chat again while it still downloads: the same card, its progress where it is now.
      await js(`${T}.s.progress = { status: 'downloading', completed: ${300 * MB}, total: ${466 * MB}, done: false, error: null }, true`);
      await voiceChat(); await kind('download');
      await waitFor(`document.querySelector('${C} .chat-call-setup-amount span').textContent === '300 of 466 MB'`, 5000);
      // Stop download: the server is told to stop, and the attempt ends.
      await press('Stop download'); await closed();
      await waitFor(`${T}.stops === 1`);
      // Esc and the gold Voice chat button close it too.
      await voiceChat(); await kind('download');
      assert.equal(await js(`${T}.downloads`), 3, 'live: a stopped download is started again');
      await js(`document.querySelector('${C} [data-action=cancel]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`); await closed();
      await voiceChat(); await kind('download'); await voiceChat(); await closed();
      assert.equal(await js(`${T}.stops`), 1);
      // The download fails: the card says so; Try again goes back to the download.
      await voiceChat(); await kind('download');
      await js(`${T}.s.progress = { status: 'error', completed: 0, total: 0, done: true, error: 'network' }, true`);
      await kind('download-failed');
      at = await read(); assert.deepEqual([at.title, at.buttons, at.focus], ['The voice download stopped', ['Cancel', 'Try again *'], 'Try again']);
      const before = await js(`${T}.downloads`);
      await press('Try again'); await kind('download');
      assert.equal(await js(`${T}.downloads`), before + 1, 'live: Try again starts the download again');
      // Done: the card closes by itself and the call starts. No extra press.
      await js(`(${T}.s.downloaded = true, ${T}.s.progress = { status: 'done', completed: ${466 * MB}, total: ${466 * MB}, done: true, error: null }, true)`);
      await closed(); await listening();
      assert.equal(await js(`${T}.starts.length`), 1, 'live: the call started when the download finished');
      assert.equal((await read()).voiceGold, false);
      await endCall();

      // No microphone at all: its own words; Try again once one is plugged in starts the call.
      await js(`${T}.s.mic = 'none', true`);
      await voiceChat(); await kind('no-mic');
      at = await read();
      assert.deepEqual([at.title, at.text, at.buttons, at.oldScreen, at.callBar], ["Kairos can't find a microphone", 'Plug one in or choose one in Settings, then try again.', ['Cancel', 'Try again *'], false, false]);
      await press('Try again'); await delay(1200); await kind('no-mic');
      await js(`${T}.s.mic = 'ok', true`);
      await press('Try again'); await closed(); await listening();
      await endCall();

      // The microphone: straight to the system's own question; the card only once it was refused.
      await js(`${T}.s.mic = 'blocked', true`);
      await voiceChat(); await kind('mic-blocked');
      at = await read();
      assert.deepEqual(at.buttons, ['Cancel', 'Try again', 'Open settings *']); assert.equal(at.oldScreen, false); assert.equal(at.callBar, false);
      await shot('setup-live-mic-night');
      await press('Open settings'); await delay(200);
      assert.equal(await js('window.__setupShell.mic'), 1, 'live: Open settings opens the system page'); assert.equal((await read()).open, true, 'live: the card stays open');
      await press('Try again'); await delay(1500); await kind('mic-blocked');
      // Back from the settings with the microphone allowed: the card checks by itself when the window has focus again.
      await js(`${T}.s.mic = 'ok', true`);
      await js("window.dispatchEvent(new Event('focus')), true");
      await closed(); await listening();
      await endCall();
      // Leaving the chat closes the card and ends the attempt.
      await js(`${T}.s.mic = 'blocked', true`);
      await voiceChat(); await kind('mic-blocked');
      await navigate('home'); await delay(400);
      assert.equal(await js(`!!document.querySelector('${C}:not([hidden])') || !!document.querySelector('#chat-openmic.is-call-setup')`), false, 'live: the card is gone with the chat');
      assert.equal(await js("!!document.querySelector('dialog.agent-call[open]')"), false, 'live: nothing of the attempt is left');
      await js(`${T}.s.mic = 'ok', true`);

      // Speech recognition missing: Update Kairos is the built-in updater; without one, the download page.
      await openChat(); await js(`${T}.s.engine = false, true`); await delay(1300);
      await voiceChat(); await kind('speech-missing');
      await press('Update Kairos'); await closed();
      assert.equal(await js('window.__setupShell.update'), 1); assert.deepEqual(await js(`${T}.opens`), [], 'live: the updater, no page');
      await js('window.__setupShell.updates = false, true');
      await voiceChat(); await kind('speech-missing'); await press('Update Kairos'); await closed();
      assert.deepEqual(await js(`${T}.opens`), ['https://www.kairos-agents.com/#download'], 'live: no updater here, so the download page');
      await js(`${T}.s.engine = true, true`);
      await delay(1300);   // api.js shares one answer to the same GET for a second

      // The chosen voice does not answer: the built-in voice, for this call only.
      const saved = JSON.stringify({ provider: 'neural', model: 'kokoro', voice: 'af_heart' });
      await js(`(localStorage.setItem('kairos:neural-voice:', ${q(saved)}), ${T}.s.voices = 'server', true)`);
      await voiceChat(); await kind('voice');
      at = await read();
      assert.equal(at.inset, 'http://127.0.0.1:17493 · no answer'); assert.deepEqual(at.buttons, ['Cancel', 'Voice settings', 'Use the built-in voice *']);
      await shot('setup-live-voice-night');
      await press('Use the built-in voice'); await closed(); await listening();
      assert.equal(await js("localStorage.getItem('kairos:neural-voice:')"), saved, 'live: for this call only, the saved voice is untouched');
      await endCall();
      await voiceChat(); await kind('voice');   // the next call asks again
      await press('Cancel'); await closed();
      // Someone who never chose a voice gets the built-in one with no card.
      await js(`(localStorage.removeItem('kairos:neural-voice:'), ${T}.s.voices = 'kokoro', true)`);
      await delay(1300);
      await voiceChat(); await listening(); assert.equal((await read()).open, false);
      await endCall();
      // Kairos's own voices are not here yet: offered once, and nothing is downloaded without the press, not even after Cancel.
      await js(`(localStorage.removeItem('kairos:voice-offer:v1'), ${T}.s.voices = 'offer', true)`); await delay(1300);
      await voiceChat(); await kind('voice-offer');
      at = await read(); assert.deepEqual([at.title, at.buttons], ['Kairos has better voices', ['Cancel', 'Call without them', 'Download *']]);
      await shot('setup-live-voice-offer-night');
      await press('Cancel'); await closed();
      await voiceChat(); await listening(); assert.equal((await read()).open, false, 'live: the voices are offered only once');
      assert.equal(await js(`${T}.optional || 0`), 0, 'live: no voice was downloaded without the press');
      await endCall(); await js("localStorage.removeItem('kairos:voice-offer:v1'), true");
      await waitFor(`${T}.closed === ${T}.opened`, 10000);
    } finally {
      await js(String.raw`(() => { const t = window.__setupTest; if (!t) return true;
        navigator.mediaDevices.getUserMedia = t.getUserMedia; window.fetch = t.fetch; window.SpeechSynthesisUtterance = t.utterance; window.open = t.open;
        if (t.synthesis) Object.defineProperty(window, 'speechSynthesis', t.synthesis); else delete window.speechSynthesis;
        if (t.voiceKey === null) localStorage.removeItem('kairos:neural-voice:'); else localStorage.setItem('kairos:neural-voice:', t.voiceKey);
        t.destination.stream.getTracks().forEach(track => track.stop()); t.ctx.close(); delete window.__setupTest; return true; })()`);
    }
    console.log('PASS: the call setup card (download, failed, microphone blocked, speech missing, voice not connected; live with the call engine; Night and Parchment, 1440 to 380 px).');
  } finally {
    await js("localStorage.removeItem('kairos:call-show-kept'), true");
    delete demoState.chatCalls;
    await js(`(() => { const w = window.__setupShell; if (!w) return true; if (w.had) window.jarvis = w.was; else delete window.jarvis; delete window.__setupShell; return true; })()`);
    await js(`${mod}.then(m => (m._forgetFeatures(), true))`);
    await setTheme(startTheme);
    win.setContentSize(1440, 900); await delay(300);
    await navigate('home');
  }
};
