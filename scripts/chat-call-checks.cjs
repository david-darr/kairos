// A call inside a chat (2.4.0 step D, Designs/Chats/spec.md "Calls").
// Files: static/js/chatCall.js, static/css/chat-call.css, its place in views/chat.js, and the engine's headless mode in
// agentCall.js. Run with `ui-smoke.cjs --chat-call-only`; the full run includes it in part 1.
//
// No microphone and no model here: the check hands the call bar the same snapshots the call engine does (its surface),
// and a saved chat ("kc1") stands in for the server while demoState.chatCalls is set. Checked in Parchment and Night:
//   off        with the host feature off the server says so, and Voice chat stays Open Mic (no call bar).
//   bar        the call bar sits exactly on the prompt bar (same box, 48 px, 12 px corner); +, the state line, Mute
//              yourself, Mute the voice, End; Stop only while speaking or working; the row under the bar stays.
//   states     Listening…; your own words in italics; Kairos is speaking… (gold border, gold glow); Working… (gold,
//              lower); muted (red tint, the line reads "You are muted. Type, or unmute.", no glow); the glow's size
//              and colour per state, as drawn.
//   typing     typing replaces the state line and shows the gold send arrow; Enter sends it into the call.
//   chat       what is said arrives as your gold bubble and as a normal reply while it is spoken.
//   ended      one card "4:12 · Call ended" with the summary and "Transcript"; a click opens the transcript in the
//              chat's one side panel: 380 px, as tall as its content, centred; time, who (Kairos in gold), words,
//              "You · typed", a quiet "Ran 3 commands"; Copy and Close.
//   narrow     at 600 px every control is still there and the word "End" is gone; nothing overlaps.
//   menus      the arrow beside each mute button opens its menu upward, 230 px: the microphones, the one in use ticked;
//              the speakers and Volume with its percentage. Choosing keeps the choice; Escape closes and gives
//              the arrow the focus back.
//   live       a real call from the Voice chat button (the call engine itself, with a stand-in microphone, voice and
//              server): the engine's call screen never shows; Listening…; a typed line goes into the call marked
//              typed; the reply is spoken and written into the chat; Mute yourself; End stops the microphone and
//              leaves the Call ended card.
//   float      on another page of Kairos the call is three pieces bottom right, 16 px in, 40 px tall, 8 px apart:
//              the light, the controls (the two mutes with their arrows, Type), End. Mute works from it; Type opens
//              the typing piece above; it is dragged by the light, stays where dropped (remembered), is kept on
//              screen, and at the top its menus open downward. A click on the light goes back to the chat, and
//              the call bar has the call again.
// Pictures go to CHAT_CALL_SHOTS (default data/ui-review/chat-call).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = 1_790_000_000;
const SUMMARY = 'You asked why the product page was slow, and Kairos found it waited for every review before showing anything. It now loads reviews after the page, with the star rating kept visible.';
const LINES = [
  { at: 2, who: 'you', text: 'The product page feels slow. Can you take a look?' },
  { at: 6, who: 'kairos', text: 'Sure, let me take a look.' },
  { at: 6, who: 'work', title: 'Look at the product page', status: 'done', commands: 3, steps: 3 },
  { at: 41, who: 'kairos', text: 'Found it. The page waits for every review before it shows anything. Want me to load those after?' },
  { at: 52, who: 'you', text: 'Yes, that would be great.' },
  { at: 54, who: 'kairos', text: 'Okay, on it.' },
  { at: 54, who: 'work', title: 'Load reviews after the page', status: 'done', commands: 4, steps: 5 },
  { at: 150, who: 'you', text: 'Also keep the star rating visible while it loads.', typed: true },
  { at: 238, who: 'kairos', text: 'Done. The page shows up right away now, and the rating stays visible.' },
];

function backend({ state }) {
  // Two typed messages from before the call, the call's own lines (saved in the chat: the model reads them on later
  // turns), a reply that did work during the call (a normal reply), and the summary once the call is over.
  const chat = () => { const call = state.chatCallId || 'k1'; return { id: 'kc1', title: 'Product page speed', model_endpoint_id: 'm1', created_at: T, updated_at: T + 300, permission_mode: 'base', messages: [
    { role: 'user', content: 'Is the shop page live?', ts: T - 60 },
    { role: 'assistant', content: 'Yes, it went live this morning.', ts: T - 50 },
    { role: 'user', content: 'The product page feels slow. Can you take a look?', ts: T + 2, call_id: call, call_line: true },
    { role: 'assistant', content: 'Sure, let me take a look.', ts: T + 6, call_id: call, call_line: true },
    { role: 'user', content: 'Also keep the star rating visible while it loads.', ts: T + 150, call_id: call, call_line: true, typed: true },
    ...(state.chatCallEnded ? [{ role: 'assistant', content: `**Call summary.** ${SUMMARY}`, ts: T + 252, call_summary_id: call,
      call_details: { transcript: '**You:** The product page feels slow.', latency: '', work: [], note: '', seconds: state.chatCallLong ? 1500 : 252,
        lines: state.chatCallLong ? Array.from({ length: 12 }, (_, round) => LINES.map(line => ({ ...line, at: line.at + round * 120 }))).flat() : LINES } }] : [])] }; };
  return {
    serve(url, req, res) {
      if (!state.chatCalls || req.method !== 'GET') return false;
      if (url.pathname !== '/api/sessions/kc1') return false;
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(chat())); return true;
    },
  };
}

const SNAP = { active: true, starting: false, state: 'listening', micMuted: false, voiceMuted: false, hearing: '', working: false, busy: false, callId: 'k1', startedAt: 0, error: '', revealed: false };

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.CHAT_CALL_SHOTS || path.join(root, 'data', 'ui-review', 'chat-call');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const mod = "import('/static/js/chatCall.js')";
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
  };
  // The light fades and grows over a third of a second: read it once it has settled.
  const surface = async snap => { await js(`${mod}.then(m => { m.mountedChatCall().surface.update(${JSON.stringify({ ...SNAP, ...snap })}); return true; })`); await delay(500); };
  const bar = '.chat-call-bar', glow = '.chat-call-glow', line = '.chat-call-line';
  const read = () => js(`(() => {
    const b = document.querySelector(${q(bar)}), g = document.querySelector(${q(glow)}), l = document.querySelector(${q(line)});
    const box = n => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    const shown = n => !!n && !n.hidden && n.getClientRects().length > 0;
    const gs = getComputedStyle(g), ls = getComputedStyle(l, '::placeholder');
    return { hidden: b.hidden, state: b.dataset.state, bar: box(b), host: box(b.parentElement), radius: getComputedStyle(b).borderTopLeftRadius,
      border: getComputedStyle(b).borderTopColor, text: l.placeholder, value: l.value, italic: ls.fontStyle,
      glow: { state: g.dataset.state, opacity: gs.opacity, w: Math.round(g.getBoundingClientRect().width / (new DOMMatrix(gs.transform).a || 1)) },
      stop: shown(b.querySelector('.chat-call-stop')), send: shown(b.querySelector('.chat-call-send')),
      labels: [...b.querySelectorAll('button')].filter(shown).map(n => n.getAttribute('aria-label')),
      endWord: shown(b.querySelector('.chat-call-end-word')), under: shown(document.querySelector('.chat-under')),
      micBg: getComputedStyle(b.querySelector('.chat-call-device[data-device="mic"] .chat-call-mute')).backgroundColor };
  })()`);

  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");

    // -- off: the server says no, Voice chat stays Open Mic ------------------------------------------------------
    await js(`${mod}.then(m => (m._forgetFeatures(), true))`);
    assert.equal(await js(`${mod}.then(m => m.chatCallsOn())`), false, 'off: the server does not offer a call in a chat');
    demoState.chatCalls = true;
    await js(`${mod}.then(m => (m._forgetFeatures(), true))`);
    assert.equal(await js(`${mod}.then(m => m.chatCallsOn())`), true, 'on: the server offers it');

    await js(`(() => { window.__chatCallDevices = { list: navigator.mediaDevices.enumerateDevices, kept: ['jarvis:speech-input-device', 'kairos:call-output', 'kairos:call-volume', 'kairos:call-float:inside'].map(k => [k, localStorage.getItem(k)]) };
      window.__chatCallDevices.kept.forEach(([k]) => localStorage.removeItem(k));
      const d = (kind, deviceId, label, groupId) => ({ kind, deviceId, label, groupId });
      navigator.mediaDevices.enumerateDevices = async () => [d('audioinput', 'default', 'Default - Headset microphone (0b0e:24c9)', 'g1'), d('audioinput', 'communications', 'Communications - Headset microphone', 'g1'),
        d('audioinput', 'mic-1', 'Headset microphone (0b0e:24c9)', 'g1'), d('audioinput', 'mic-2', 'Laptop microphone', 'g2'), d('audioinput', 'mic-3', 'Webcam microphone', 'g3'),
        d('audiooutput', 'default', 'Default - Headphones', 'g1'), d('audiooutput', 'spk-1', 'Headphones', 'g1'), d('audiooutput', 'spk-2', 'Laptop speakers', 'g2'), d('audiooutput', 'spk-3', 'Monitor', 'g4'),
        d('videoinput', 'cam-1', 'Webcam', 'g3')];
      return true; })()`);
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(mode);
      demoState.chatCallEnded = false;
      await openChat('kc1');
      await waitFor(`!!document.querySelector(${q(bar)})`);
      assert.equal((await read()).hidden, true, `${look}: no call bar until a call starts`);
      assert.equal(await js("getComputedStyle(document.querySelector('.chat-call-glow')).display"), 'none', `${look}: with no call on the glow takes no room`);

      // -- listening ------------------------------------------------------------------------------------------
      await surface({});
      let at = await read();
      assert.equal(at.hidden, false, `${look}: the call bar shows`);
      assert.deepEqual([at.bar.w, at.bar.h, at.bar.x, at.bar.y], [at.host.w, at.host.h, at.host.x, at.host.y], `${look}: exactly on the prompt bar: ${JSON.stringify(at)}`);
      assert.equal(at.bar.h, 48, `${look}: 48 px`); assert.equal(at.radius, '12px', `${look}: the one corner`);
      assert.equal(at.text, 'Listening…');
      assert.deepEqual(at.labels, ['Add', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Call settings', 'End call'], `${look}: the controls, in order`);
      assert.equal(at.stop, false, `${look}: no Stop while listening`); assert.equal(at.under, true, `${look}: the row under the bar stays`);
      assert.equal(at.glow.state, 'listening'); assert.equal(at.glow.opacity, '1'); assert.ok(Math.abs(at.glow.w - 520) <= 2, `${look}: faint and small: ${at.glow.w}`);
      await shot(`listen-${look}`);

      // -- your own words ---------------------------------------------------------------------------------------
      await surface({ hearing: 'The product page feels slow. Can you take a' });
      at = await read();
      assert.equal(at.text, 'The product page feels slow. Can you take a'); assert.equal(at.italic, 'italic', `${look}: your words in italics`);
      assert.equal(at.glow.state, 'you'); await delay(450); assert.ok(Math.abs((await read()).glow.w - 600) <= 2, `${look}: a little wider`);
      await shot(`you-${look}`);

      // -- the model speaking -----------------------------------------------------------------------------------
      await surface({ state: 'speaking', busy: true });
      await delay(450); at = await read();
      assert.equal(at.text, 'Kairos is speaking…'); assert.equal(at.stop, true, `${look}: Stop while speaking`);
      assert.deepEqual(at.labels, ['Add', 'Stop', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Call settings', 'End call']);
      assert.equal(at.glow.state, 'speaking'); assert.ok(Math.abs(at.glow.w - 820) <= 2, `${look}: wide: ${at.glow.w}`);
      const goldRgb = await js(`(() => { const n = document.createElement('i'); n.style.color = 'var(--accent)'; document.querySelector(${q(bar)}).append(n); const c = getComputedStyle(n).color; n.remove(); return c; })()`);
      assert.equal(at.border, goldRgb, `${look}: the bar's border turns gold`);
      await js(`document.dispatchEvent(new CustomEvent('kairos:chat-call-reply', { detail: { sessionId: 'kc1', text: 'Found it. The page waits for every review' } })), true`);
      await waitFor("document.querySelector('#chat-messages [data-call-reply] .msg-body')?.textContent.startsWith('Found it.')");
      await shot(`speak-${look}`);
      // The saved line replaces the reply that was being written.
      await js(`document.dispatchEvent(new CustomEvent('kairos:call-line', { detail: { sessionId: 'kc1', callId: 'k1', message: { role: 'assistant', content: 'Found it. The page waits for every review before it shows anything.', ts: ${T + 41}, call_id: 'k1', call_line: true } } })), true`);
      await waitFor("!document.querySelector('#chat-messages [data-call-reply]')");
      assert.ok(await js("[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].some(n => n.textContent.includes('before it shows anything'))"), `${look}: the reply is a normal reply`);
      await js(`document.dispatchEvent(new CustomEvent('kairos:call-line', { detail: { sessionId: 'kc1', callId: 'k1', message: { role: 'user', content: 'Yes, that would be great.', ts: ${T + 52}, call_id: 'k1', call_line: true } } })), true`);
      assert.ok(await js("[...document.querySelectorAll('#chat-messages .msg.user')].at(-1).textContent.includes('Yes, that would be great.')"), `${look}: your words are your own bubble`);

      // -- the device menus ---------------------------------------------------------------------------------------
      const menu = () => js(`(() => { const m = document.querySelector('${bar} .chat-call-menu'); if (!m) return null; const r = m.getBoundingClientRect(), b = document.querySelector(${q(bar)}).getBoundingClientRect();
        return { kind: m.dataset.kind, w: Math.round(r.width), above: r.bottom <= b.top + 8, labels: [...m.querySelectorAll('.chat-call-menu-label')].map(n => n.textContent),
          rows: [...m.querySelectorAll('[role=menuitemradio]')].map(n => n.textContent.trim() + (n.getAttribute('aria-checked') === 'true' ? ' *' : '')),
          ticks: m.querySelectorAll('.chat-call-menu-tick').length, percent: m.querySelector('.chat-call-volume-percent')?.textContent ?? null, volume: m.querySelector('.chat-call-volume')?.value ?? null,
          expanded: [...document.querySelectorAll('${bar} .chat-call-arrow')].map(n => n.getAttribute('aria-expanded')) }; })()`);
      await js(`document.querySelector('${bar} [aria-label="Choose a microphone"]').click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-menu')`);
      let m = await menu();
      assert.equal(m.w, 230, `${look}: the menu is 230 px`); assert.equal(m.above, true, `${look}: it opens upward`);
      assert.deepEqual(m.labels, ['Microphone']); assert.deepEqual(m.rows, ['Headset microphone *', 'Laptop microphone', 'Webcam microphone'], `${look}: the one in use is ticked`);
      assert.equal(m.ticks, 1); assert.deepEqual(m.expanded, ['true', 'false']);
      await shot(`menu-mic-${look}`);
      await js(`[...document.querySelectorAll('${bar} .chat-call-menu [role=menuitemradio]')][1].click(), true`);
      await waitFor(`!document.querySelector('${bar} .chat-call-menu')`);
      assert.equal(await js("localStorage.getItem('jarvis:speech-input-device')"), 'mic-2', `${look}: the microphone chosen is kept`);
      await js(`document.querySelector('${bar} [aria-label="Choose a microphone"]').click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-menu')`);
      assert.deepEqual((await menu()).rows, ['Headset microphone', 'Laptop microphone *', 'Webcam microphone'], `${look}: and ticked the next time`);
      // The other arrow closes this menu and opens its own.
      await js(`document.querySelector('${bar} [aria-label="Choose a speaker and volume"]').click(), true`);
      await waitFor(`document.querySelector('${bar} .chat-call-menu')?.dataset.kind === 'voice'`);
      assert.equal(await js(`document.querySelectorAll('${bar} .chat-call-menu').length`), 1, `${look}: one menu at a time`);
      m = await menu();
      assert.equal(m.w, 230); assert.equal(m.above, true); assert.deepEqual(m.labels, ['Speaker', 'Volume']);
      assert.deepEqual(m.rows, ['Headphones *', 'Laptop speakers', 'Monitor']); assert.equal(m.percent, '50%', `${look}: half volume until changed (David, 2026-12-17)`);
      await js(`(() => { const v = document.querySelector('${bar} .chat-call-volume'); v.value = '70'; v.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      m = await menu();
      assert.equal(m.percent, '70%'); assert.equal(await js("localStorage.getItem('kairos:call-volume')"), '0.7', `${look}: the volume is kept`);
      assert.equal(await js("import('/static/js/callOutput.js').then(o => o.callVolume())"), 0.7);
      await shot(`menu-spk-${look}`);
      await js(`[...document.querySelectorAll('${bar} .chat-call-menu [role=menuitemradio]')][2].click(), true`);
      await waitFor(`!document.querySelector('${bar} .chat-call-menu')`);
      assert.equal(await js("localStorage.getItem('kairos:call-output')"), 'spk-3', `${look}: the speaker chosen is kept`);
      await js(`document.querySelector('${bar} [aria-label="Choose a speaker and volume"]').click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-menu')`);
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true");
      await waitFor(`!document.querySelector('${bar} .chat-call-menu')`);
      assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Choose a speaker and volume', `${look}: Escape gives the arrow the focus back`);
      await js("['jarvis:speech-input-device', 'kairos:call-output', 'kairos:call-volume'].forEach(k => localStorage.removeItem(k)), true");

      // -- Call settings: the sliders between Mute the voice and End open the card (Designs\Call setup\Call settings) --
      const setCard = () => js(`(() => { const c = document.querySelector('${bar} .chat-call-settings-card'); if (!c) return null; const r = c.getBoundingClientRect(), b = document.querySelector(${q(bar)}).getBoundingClientRect(),
        k = document.querySelector('${bar} .chat-call-settings').getBoundingClientRect(), cs = getComputedStyle(c), sw = c.querySelector('[role=switch]'), ss = getComputedStyle(sw);
        return { w: Math.round(r.width), gap: Math.round(b.top - r.bottom), right: Math.round(k.right - r.right), radius: cs.borderTopLeftRadius, title: c.querySelector('.chat-call-settings-title').textContent,
          rows: [...c.querySelectorAll('.chat-call-set-row')].map(n => [n.querySelector('.chat-call-set-title').textContent, n.querySelector('.chat-call-set-sub')?.textContent || '', n.querySelector('[role=switch]').getAttribute('aria-checked')]),
          sw: [Math.round(sw.getBoundingClientRect().width), Math.round(sw.getBoundingClientRect().height)], swOn: ss.backgroundColor, expanded: document.querySelector('${bar} .chat-call-settings').getAttribute('aria-expanded') }; })()`);
      const settingsKey = `${bar} [aria-label="Call settings"]`;
      assert.ok(await js(`(() => { const s = document.querySelector(${q(settingsKey)}), v = document.querySelector('${bar} [data-device="voice"]'), e = document.querySelector('${bar} .chat-call-end');
        return !!s && (v.compareDocumentPosition(s) & 4) && (s.compareDocumentPosition(e) & 4) && Math.round(s.getBoundingClientRect().width) === 32; })()`), `${look}: a 32 px Call settings button between Mute the voice and End`);
      await js(`document.querySelector(${q(settingsKey)}).click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-settings-card')`);
      let set = await setCard();
      assert.equal(set.w, 340, `${look}: the card is 340 px`); assert.ok(set.gap >= 4 && set.gap <= 10, `${look}: it opens upward just above the bar (${set.gap} px)`);
      assert.ok(Math.abs(set.right) <= 1, `${look}: right-aligned to its button (${set.right})`); assert.equal(set.radius, '12px'); assert.equal(set.expanded, 'true');
      assert.equal(set.title, 'Call settings');
      assert.deepEqual(set.rows, [['Fading bubbles when minimised', '', 'true'], ['Private captions', 'On this screen only. Never saved.', 'true'], ['Save the transcript', 'Only you can see it', 'true']], `${look}: the rows, all on by default`);
      const groupsAt = await js(`(() => { const c = document.querySelector('${bar} .chat-call-settings-card');
        return { groups: [...c.querySelectorAll('.chat-call-set-group')].map(g => [...g.querySelectorAll('[data-setting], [data-choice]')].map(n => n.dataset.setting || n.dataset.choice).join()),
          size: [...c.querySelectorAll('[data-choice="captionSize"] [role=radio]')].map(b => b.getAttribute('aria-checked')),
          keep: [...c.querySelectorAll('[data-choice="keepDays"] [role=radio]')].map(b => b.textContent + (b.getAttribute('aria-checked') === 'true' ? '*' : '')) }; })()`);
      assert.deepEqual(groupsAt.groups, ['bubbles', 'captions,captionSize', 'transcript,keepDays'], `${look}: three groups, each choice under its switch`);
      assert.deepEqual(groupsAt.size, ['false', 'true', 'false'], `${look}: Text size medium`);
      assert.deepEqual(groupsAt.keep, ['Until I delete it*', '30 days', '7 days'], `${look}: Keep it until deleted`);
      assert.deepEqual(set.sw, [34, 20], `${look}: the switch is 34 x 20`);
      assert.equal(set.swOn, look === 'night' ? 'rgb(226, 177, 84)' : await js("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() ? getComputedStyle(document.querySelector('.chat-call-set-switch')).backgroundColor : ''"), `${look}: on is gold`);
      await shot(`settings-${look}`);
      // Switches act at once and are kept; a second click of the button closes the card.
      await js(`document.querySelector('${bar} [data-choice="keepDays"] [data-value="30"]').click(), true`);
      assert.equal(await js("localStorage.getItem('kairos:call-keep-days')"), '30', `${look}: Keep it 30 days is kept at once`);
      await js(`document.querySelector('${bar} [data-setting="transcript"] [role=switch]').click(), true`);
      assert.equal(await js("localStorage.getItem('kairos:call-save-transcript')"), 'off', `${look}: Save the transcript off is kept at once`);
      assert.equal(await js(`document.querySelector('${bar} [data-of="transcript"]').classList.contains('is-dim')`), true, `${look}: Keep it is dimmed while saving is off`);
      assert.equal(await js(`document.querySelector('${bar} [data-setting="captions"] [role=switch]').getAttribute('aria-checked')`), 'true', `${look}: the switches never move each other`);
      await js(`document.querySelector(${q(settingsKey)}).click(), true`);
      await waitFor(`!document.querySelector('${bar} .chat-call-settings-card')`);
      // Opened again it shows the choice; Escape closes and gives the button the focus back; a click outside closes it.
      await js(`document.querySelector(${q(settingsKey)}).click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-settings-card')`);
      assert.equal((await setCard()).rows[2][2], 'false', `${look}: the card shows what is kept`);
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true");
      await waitFor(`!document.querySelector('${bar} .chat-call-settings-card')`);
      assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Call settings', `${look}: Escape gives the button the focus back`);
      await js(`document.querySelector(${q(settingsKey)}).click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-settings-card')`);
      await js("document.querySelector('#chat-messages').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true");
      await waitFor(`!document.querySelector('${bar} .chat-call-settings-card')`);
      // A device menu and the card are never open together.
      await js(`document.querySelector(${q(settingsKey)}).click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-settings-card')`);
      await js(`document.querySelector('${bar} [aria-label="Choose a microphone"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), document.querySelector('${bar} [aria-label="Choose a microphone"]').click(), true`);
      await waitFor(`!!document.querySelector('${bar} .chat-call-menu') && !document.querySelector('${bar} .chat-call-settings-card')`);
      await js(`document.querySelector('${bar} [aria-label="Choose a microphone"]').click(), true`);
      await js("['kairos:call-save-transcript', 'kairos:call-keep-days'].forEach(k => localStorage.removeItem(k)), true");

      // -- working ------------------------------------------------------------------------------------------------
      await surface({ state: 'thinking', working: true });
      await delay(450); at = await read();
      assert.equal(at.text, 'Working…'); assert.equal(at.stop, true, `${look}: Stop while working`);
      assert.equal(at.glow.state, 'working'); assert.ok(Math.abs(at.glow.w - 640) <= 2, `${look}: lower: ${at.glow.w}`);
      await shot(`work-${look}`);

      // -- typing a message instead -------------------------------------------------------------------------------
      await js(`(() => { const l = document.querySelector(${q(line)}); l.focus(); l.value = 'Also keep the star rating visible while it loads'; l.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      at = await read();
      assert.equal(at.send, true, `${look}: the gold send arrow appears`); assert.equal(at.value, 'Also keep the star rating visible while it loads');
      await shot(`type-${look}`);
      await js(`(() => { const l = document.querySelector(${q(line)}); l.value = ''; l.dispatchEvent(new Event('input', { bubbles: true })); l.blur(); return true; })()`);
      assert.equal((await read()).send, false, `${look}: no send arrow with nothing typed`);

      // -- muted ----------------------------------------------------------------------------------------------------
      await surface({ micMuted: true, voiceMuted: true });
      await delay(450); at = await read();
      assert.equal(at.text, 'You are muted. Type, or unmute.');
      assert.deepEqual(at.labels, ['Add', 'Unmute yourself', 'Choose a microphone', 'Unmute the voice', 'Choose a speaker and volume', 'Call settings', 'End call']);
      assert.equal(at.glow.opacity, '0', `${look}: no glow while you are muted`);
      assert.notEqual(at.micBg, 'rgba(0, 0, 0, 0)', `${look}: the red tint`);
      await shot(`muted-${look}`);

      // -- narrow: every control stays, the word End drops out ----------------------------------------------------
      await surface({});
      win.setContentSize(600, 800); await delay(500);
      at = await read();
      assert.deepEqual(at.labels, ['Add', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Call settings', 'End call'], `${look}: every control at 600 px`);
      assert.equal(at.endWord, true, `${look}: the word End is still there at 600 px`);
      const overlap = await js(`(() => { const r = [...document.querySelectorAll('${bar} > :is(button, input, span)')].filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect());
        return r.some((a, i) => r.slice(i + 1).some(b => a.right > b.left + 1 && b.right > a.left + 1)); })()`);
      assert.equal(overlap, false, `${look}: nothing overlaps at 600 px`);
      const fits = () => js("(() => { const m = document.querySelector('#chat-main'); return m.scrollWidth <= m.clientWidth + 2; })()");
      assert.equal(await fits(), true, `${look}: the glow never makes the chat wider than it is`);
      await shot(`narrow-${look}`);
      // Under 520 px of bar the word "End" drops out; every control is still there.
      win.setContentSize(500, 800); await delay(500);
      at = await read();
      assert.equal(at.endWord, false, `${look}: the word End drops out`);
      assert.deepEqual(at.labels, ['Add', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Call settings', 'End call']);
      assert.equal(await fits(), true);
      await shot(`slim-${look}`);
      win.setContentSize(1440, 900); await delay(400);

      // -- the call ends: one card, and the transcript ------------------------------------------------------------
      await surface({ active: false, state: 'setup' });
      assert.equal((await read()).hidden, true, `${look}: the prompt bar is back`);
      demoState.chatCallEnded = true;
      await js(`document.dispatchEvent(new CustomEvent('kairos:chat-call-summary', { detail: { sessionId: 'kc1', record: { id: 'k1' } } })), true`);
      await waitFor("!!document.querySelector('#chat-messages .chat-call-ended')");
      assert.equal(await js("document.querySelectorAll('#chat-messages .chat-call-ended').length"), 1, `${look}: one card`);
      // The call is over (David, 2026-12-17): what was said leaves the chat, only the card stays; what was typed before
      // the call is untouched, and the lines are still in the saved chat (what the model reads on later turns).
      const listed = () => js(`[...document.querySelectorAll('#chat-messages .msg')].map(n => n.classList.contains('chat-call-ended-row') ? 'CARD' : (n.dataset.callLine ? 'LINE ' : '') + (n.querySelector('.msg-body')?.textContent || '').trim().slice(0, 24))`);
      assert.deepEqual(await listed(), ['Is the shop page live?', 'Yes, it went live this m', 'CARD'], `${look}: the spoken turns left the chat when the call ended`);
      assert.equal(await js("fetch('/api/sessions/kc1').then(r => r.json()).then(s => s.messages.filter(m => m.call_line).length)"), 3, `${look}: the lines stay in the saved chat`);
      assert.equal(await js("document.querySelector('.chat-call-ended-title').textContent"), '4:12 · Call ended');
      assert.equal(await js("document.querySelector('.chat-call-ended-link').textContent"), 'Transcript');
      assert.equal(await js("document.querySelector('.chat-call-ended-text').textContent"), SUMMARY, `${look}: the summary, without its lead`);
      await shot(`ended-${look}`);
      await js("document.querySelector('.chat-call-ended').click(), true");
      await waitFor("document.querySelector('#chat-side-panel')?.dataset.view === 'call-transcript' && !document.querySelector('#chat-side-panel').hidden");
      await delay(300);
      const card = await js(`(() => { const p = document.querySelector('#chat-side-panel'), r = p.getBoundingClientRect(), h = p.parentElement.getBoundingClientRect();
        return { w: Math.round(r.width), mid: Math.round(r.top + r.height / 2 - (h.top + h.height / 2)), fits: p.scrollHeight <= p.clientHeight + 1, tall: r.height < h.height - 40,
          title: p.querySelector('.sp-title').textContent, when: p.querySelector('.chat-call-transcript-when').textContent,
          who: [...p.querySelectorAll('.chat-call-transcript-who')].map(n => n.textContent), times: [...p.querySelectorAll('.chat-call-transcript-line .chat-call-transcript-at')].map(n => n.textContent),
          work: [...p.querySelectorAll('.chat-call-transcript-work')].map(n => n.textContent.trim()),
          kairos: getComputedStyle(p.querySelector('.chat-call-transcript-who.is-kairos')).color, copy: !!p.querySelector('[aria-label="Copy the transcript"]') }; })()`);
      assert.equal(card.w, 380, `${look}: 380 px`); assert.ok(Math.abs(card.mid) <= 2, `${look}: centred: ${card.mid}`);
      // The reference's measures (Designs/Chats, "Call transcript"): a 12 px card, a 48 px header, 32 px buttons, the lines' grid.
      const made = await js(`(() => { const p = document.querySelector('#chat-side-panel'), cs = n => getComputedStyle(n), head = p.querySelector('.sp-head'), body = p.querySelector('.chat-call-transcript-body'), line = p.querySelector('.chat-call-transcript-line');
        return { radius: cs(p).borderRadius, head: Math.round(head.getBoundingClientRect().height), headPad: cs(head).paddingLeft + ' ' + cs(head).paddingRight, buttons: [...head.querySelectorAll('button')].filter(n => n.getClientRects().length).map(n => Math.round(n.getBoundingClientRect().width) + 'x' + Math.round(n.getBoundingClientRect().height)),
          holder: cs(p.querySelector('.sp-body')).padding, body: cs(body).padding, line: cs(line).padding + ' ' + cs(line).gap, at: cs(line.querySelector('.chat-call-transcript-at')).width, title: cs(p.querySelector('.sp-title')).fontSize + ' ' + cs(p.querySelector('.sp-title')).fontWeight,
          words: cs(p.querySelector('.chat-call-transcript-words')).fontSize, who: cs(p.querySelector('.chat-call-transcript-who')).fontSize, backdrop: !!document.querySelector('.chat-side-backdrop') && cs(document.querySelector('.chat-side-backdrop')).display !== 'none' }; })()`);
      assert.deepEqual(made, { radius: '12px', head: 48, headPad: '14px 8px', buttons: ['32x32', '32x32'], holder: '0px', body: '8px 8px 12px', line: '7px 6px 10px', at: '34px', title: '15px 600', words: '13.5px', who: '12px', backdrop: false }, `${look}: the reference's measures`);
      assert.ok(card.tall && card.fits, `${look}: only as tall as its content`);
      assert.equal(card.title, 'Call transcript'); assert.ok(card.when.endsWith('4:12'), `${look}: the date and length: ${card.when}`);
      assert.deepEqual(card.who, ['You', 'Kairos', 'Kairos', 'You', 'Kairos', 'You · typed', 'Kairos']);
      assert.deepEqual(card.times, ['0:02', '0:06', '0:41', '0:52', '0:54', '2:30', '3:58']);
      assert.deepEqual(card.work, ['Ran 3 commands', 'Ran 4 commands']);
      assert.equal(card.kairos, goldRgb, `${look}: Kairos in gold`); assert.ok(card.copy, `${look}: Copy`);
      await shot(`transcript-${look}`);
      // Under 1100 px it slides over the page, which is dimmed; still only as tall as its content, and centred.
      const placed = () => js(`(() => { const p = document.querySelector('#chat-side-panel'), r = p.getBoundingClientRect(), b = document.querySelector('.chat-side-backdrop'), body = p.querySelector('.sp-body');
        const probe = document.body.appendChild(document.createElement('div')); probe.style.cssText = 'position:fixed;height:var(--top-bar-h);width:1px;visibility:hidden';
        const bar = probe.getBoundingClientRect().height; probe.remove();
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(innerWidth - r.right), b: Math.round(innerHeight - r.bottom), vw: innerWidth, vh: innerHeight, bar,
          dim: !!b && !b.hidden && getComputedStyle(b).display !== 'none', scrolls: body.scrollHeight > body.clientHeight + 1, over: getComputedStyle(p).position !== 'relative',
          top: (() => { const n = document.elementFromPoint(r.left + r.width / 2, r.top + 20); return !!n && p.contains(n); })() }; })()`);
      win.setContentSize(1000, 900); await delay(500);
      let spot = await placed();
      assert.ok(spot.over && spot.dim, `${look}: under 1100 px it slides over the dimmed page: ${JSON.stringify(spot)}`);
      assert.deepEqual([spot.w, spot.r], [380, 8], `${look}: 380 px, 8 px from the right edge`); assert.ok(Math.abs(spot.y - spot.b) <= 2 && spot.h < spot.vh - 40 && !spot.scrolls, `${look}: centred, as tall as its content: ${JSON.stringify(spot)}`);
      await shot(`transcript-narrow-${look}`);
      win.setContentSize(600, 900); await delay(600);
      spot = await placed();
      assert.ok(spot.dim && spot.w === 380 && spot.r === 8 && spot.h < spot.vh - 40 && Math.abs(spot.y - spot.b) <= 2, `${look}: slim: the same card over the dimmed page, not a full sheet: ${JSON.stringify(spot)}`);
      await shot(`transcript-slim-${look}`);
      win.setContentSize(380, 800); await delay(600);
      spot = await placed();
      assert.ok(spot.w === 364 && spot.x === 8 && spot.r === 8 && spot.y >= 8 && spot.b >= 8, `${look}: at 380 px it keeps 8 px on each side: ${JSON.stringify(spot)}`);
      win.setContentSize(1440, 900); await delay(500);
      if (look === 'night') {
        // The desktop app's top bar runs over the panel's column: the card starts below it, however long the talk was.
        await js("document.querySelector('#chat-side-panel .sp-close').click(), true");
        await waitFor("document.querySelector('#chat-side-panel').hidden");
        demoState.chatCallLong = true;
        const shell = await js("(() => { const had = document.documentElement.classList.contains('electron-shell'); document.documentElement.classList.add('electron-shell'); return had; })()");
        try {
          await navigate('home'); await openChat('kc1');
          await js("document.querySelector('.chat-call-ended').click(), true");
          await waitFor("document.querySelector('#chat-side-panel')?.dataset.view === 'call-transcript' && !document.querySelector('#chat-side-panel').hidden");
          await delay(400);
          spot = await placed();
          assert.ok(spot.bar >= 40, `the desktop top bar is ${spot.bar} px`);
          assert.ok(spot.y >= spot.bar + 12 - 1, `a long transcript starts below the top bar, never under it: ${JSON.stringify(spot)}`);
          assert.ok(spot.b >= 12 - 1 && spot.scrolls && spot.top, `and ends above the bottom edge; the lines scroll inside the card: ${JSON.stringify(spot)}`);
          assert.equal(await js("document.querySelectorAll('#chat-side-panel .chat-call-transcript-line').length"), 84);
          await shot('transcript-long-night');
          for (const [w, h] of [[1000, 700], [600, 700]]) {
            win.setContentSize(w, h); await delay(600);
            spot = await placed();
            assert.ok(spot.y >= (w > 768 ? spot.bar + 12 : 8) - 1 && spot.b >= 8 - 1 && spot.scrolls && spot.top, `a long transcript at ${w} px stays below the top bar and on screen: ${JSON.stringify(spot)}`);
          }
          win.setContentSize(1440, 900); await delay(500);
          // A short one in the desktop app: centred in what is left under the bar.
          demoState.chatCallLong = false;
          await js("document.querySelector('#chat-side-panel .sp-close').click(), true");
          await navigate('home'); await openChat('kc1');
          await js("document.querySelector('.chat-call-ended').click(), true");
          await waitFor("document.querySelector('#chat-side-panel')?.dataset.view === 'call-transcript' && !document.querySelector('#chat-side-panel').hidden");
          await delay(400);
          spot = await placed();
          assert.ok(Math.abs((spot.y - spot.bar - 12) - (spot.b - 12)) <= 2 && !spot.scrolls, `a short transcript is centred under the top bar: ${JSON.stringify(spot)}`);
          await shot('transcript-desktop-night');
        } finally {
          demoState.chatCallLong = false;
          if (!shell) await js("document.documentElement.classList.remove('electron-shell'), true");
        }
      }
      await js("document.querySelector('#chat-side-panel .sp-close').click(), true");
      await waitFor("document.querySelector('#chat-side-panel').hidden");
      // The card is there when the chat opens again, and still only the card.
      await navigate('home'); await openChat('kc1');
      assert.equal(await js("document.querySelectorAll('#chat-messages .chat-call-ended').length"), 1, `${look}: the card is in the saved chat`);
      assert.deepEqual(await listed(), ['Is the shop page live?', 'Yes, it went live this m', 'CARD'], `${look}: opened again: still only the card`);
    }

    // -- live: the call engine itself behind the call bar ---------------------------------------------------------
    await setTheme('night');
    demoState.chatCallEnded = false;
    await navigate('home'); await openChat('kc1');
    await waitFor(`!!document.querySelector(${q(bar)})`);
    await js(String.raw`(async () => {
      const t = window.__chatCallTest = { opened: 0, closed: 0, turns: [], ends: [], starts: [], calls: {}, n: 0, fetch: window.fetch, utterance: window.SpeechSynthesisUtterance,
        synthesis: Object.getOwnPropertyDescriptor(window, 'speechSynthesis'), getUserMedia: navigator.mediaDevices.getUserMedia };
      const ctx = t.ctx = new AudioContext({ sampleRate: 16000 }), source = ctx.createOscillator(), gain = ctx.createGain(); gain.gain.value = 0;
      const destination = t.destination = ctx.createMediaStreamDestination(); source.connect(gain); gain.connect(destination); source.start(); await ctx.resume();
      navigator.mediaDevices.getUserMedia = async () => { t.opened++; const stream = destination.stream.clone();
        for (const track of stream.getTracks()) { const stop = track.stop.bind(track); let stopped = false; track.stop = () => { if (!stopped) { stopped = true; t.closed++; stop(); } }; }
        return stream; };
      window.SpeechSynthesisUtterance = class extends EventTarget { constructor(text) { super(); this.text = text; } };
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { pending: false, speaking: false, getVoices: () => [{ name: 'Kairos Device Voice', lang: 'en-GB', localService: true }], addEventListener() {},
        speak(utterance) { this.pending = this.speaking = true; t.current = utterance; queueMicrotask(() => utterance.dispatchEvent(new Event('start'))); },
        cancel() { this.pending = this.speaking = false; t.current?.dispatchEvent(new Event('error')); } } });
      const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
      const lines = events => new Response(new TextEncoder().encode(events.map(e => JSON.stringify(e) + '\n').join('')), { headers: { 'Content-Type': 'application/x-ndjson' } });
      window.fetch = async (url, options) => {
        const path = String(url);
        if (path === '/api/agent-calls/choices') return json([{ id: 'fast', name: 'Fast conversation', kind: 'local', model: 'llama3.2' }]);
        if (path === '/api/speech/status') return json({ engine_available: true, active_model: 'base.en', call_model: 'small.en', acceleration: { supported: true, configured: false },
          models: [{ name: 'base.en', label: 'Base', size_mb: 142, downloaded: true }, { name: 'small.en', label: 'Small', size_mb: 466, downloaded: true }] });
        if (path === '/api/speech/prepare') return json({ model: JSON.parse(options.body).model, engine: 'cpu', prepare_ms: 12 });
        if (path === '/api/speech/partial') return json({ busy: true, text: '' });
        if (path === '/api/agent-calls') { const body = JSON.parse(options.body); t.starts.push(body); const id = String(++t.n).padStart(32, '0');
          return json(t.calls[id] = { id, parent_id: body.parent_id, chat_call: true, ended: false, summary_state: 'open', jobs: [] }); }
        const match = path.match(/^\/api\/agent-calls\/([0-9]{32})(?:\/(.*))?$/);
        if (match) { const call = t.calls[match[1]], action = match[2];
          if (!action) return json(call);
          if (action === 'prepare' || action === 'timing') return json({ ok: true, prepare_ms: 12 });
          if (action === 'interrupt') return json({ ok: true });
          if (action === 'end') { t.ends.push(call.id); Object.assign(call, { ended: true, summary_state: 'saved', summary: '**Call summary.** Done.' }); return json(call); }
          if (action === 'watch') return new Response(new ReadableStream({ start(c) { options.signal?.addEventListener('abort', () => { try { c.close(); } catch {} }); } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
          if (action === 'turn') { t.turns.push(JSON.parse(options.body)); return lines([{ type: 'text', delta: 'Done. The rating stays visible now.', first_output_ms: 22 }, { type: 'done', reply_ms: 150, first_output_ms: 22 }]); }
          return json({ ok: true });
        }
        return t.fetch.call(window, url, options);
      };
      return true;
    })()`);
    try {
      await js("document.querySelector('#chat-openmic').click(), true");
      await waitFor(`document.querySelector(${q(bar)}).hidden === false`);
      await waitFor(`document.querySelector(${q(line)}).placeholder === 'Listening…'`, 15000);
      const screen = await js(`(() => { const d = document.querySelector('dialog.agent-call[open]'); return d ? { headless: d.classList.contains('is-headless'), modal: d.matches(':modal'), seen: getComputedStyle(d).opacity !== '0' } : null; })()`);
      assert.deepEqual(screen, { headless: true, modal: false, seen: false }, 'live: the engine\'s call screen stays out of sight');
      const started = await js('window.__chatCallTest.starts');
      assert.equal(started.length, 1); assert.equal(started[0].parent_id, 'kc1'); assert.equal(started[0].agent_id || '', '', 'live: the call is the chat\'s own, no bot');
      assert.equal(await js("document.querySelector('#chat-openmic').classList.contains('active')"), false, 'live: Open Mic did not start');
      assert.equal(await js('window.__chatCallTest.opened') >= 1, true, 'live: the microphone is open');
      // A typed line goes into the call, marked typed; the reply is spoken and written into the chat.
      await js(`(() => { const l = document.querySelector(${q(line)}); l.focus(); l.value = 'Keep the star rating visible'; l.dispatchEvent(new Event('input', { bubbles: true }));
        l.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await waitFor('window.__chatCallTest.turns.length === 1', 10000);
      const turn = await js('window.__chatCallTest.turns[0]');
      assert.equal(turn.text, 'Keep the star rating visible'); assert.equal(turn.typed, true, 'live: marked typed');
      assert.equal(await js(`document.querySelector(${q(line)}).value`), '', 'live: the line is empty again');
      await waitFor(`document.querySelector(${q(line)}).placeholder === 'Kairos is speaking…'`, 10000);
      await waitFor("document.querySelector('#chat-messages [data-call-reply] .msg-body')?.textContent.includes('The rating stays visible now.')", 10000);
      assert.equal((await read()).stop, true, 'live: Stop while it speaks');
      await shot('live-night');
      await js(`document.querySelector('${bar} [aria-label="Mute yourself"]').click(), true`);
      await waitFor(`document.querySelector(${q(line)}).placeholder === 'You are muted. Type, or unmute.'`);
      await js(`document.querySelector('${bar} [aria-label="Unmute yourself"]').click(), true`);
      await waitFor(`!!document.querySelector('${bar} [aria-label="Mute yourself"]')`);
      // -- the floating call: on another page of Kairos ------------------------------------------------------------
      const F = '.chat-call-float';
      const float = () => js(`(() => { const f = document.querySelector(${q(F)}); if (!f) return null; const box = n => { const r = n.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right), b: Math.round(r.bottom) }; };
        const row = f.querySelector('.chat-call-float-row'), parts = [...row.children].map(box), type = f.querySelector('.chat-call-float-type'), menu = f.querySelector('.chat-call-menu');
        return { state: f.dataset.state, row: box(row), parts, gaps: [parts[1].x - parts[0].r, parts[2].x - parts[1].r], vw: innerWidth, vh: innerHeight, down: f.classList.contains('is-down'),
          labels: [...f.querySelectorAll('button')].filter(n => n.getClientRects().length).map(n => n.getAttribute('aria-label')),
          radius: [...row.children].map(n => getComputedStyle(n).borderTopLeftRadius), type: type.hidden ? null : box(type), menu: menu ? box(menu) : null }; })()`);
      const dragLight = (dx, dy) => js(`(() => { const n = document.querySelector('${F} .chat-call-float-light'), r = n.getBoundingClientRect(), x = r.left + 20, y = r.top + 20;
        const fire = (type, sx, sy) => n.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0, buttons: type === 'pointerup' ? 0 : 1, screenX: sx, screenY: sy, clientX: sx, clientY: sy }));
        fire('pointerdown', x, y); fire('pointermove', x + ${dx} / 2, y + ${dy} / 2); fire('pointermove', x + ${dx}, y + ${dy}); fire('pointerup', x + ${dx}, y + ${dy});
        n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true; })()`);
      await navigate('home');
      await waitFor(`!!document.querySelector(${q(F)})`);
      assert.equal(await js('window.__chatCallTest.ends.length'), 0, 'float: leaving the chat does not end the call');
      assert.equal(await js("!!document.querySelector('.agents-call-bar, .bots-call-bar')"), false, 'float: the old pill is not used for a call in a chat');
      let f = await float();
      assert.deepEqual([f.vw - f.row.r, f.vh - f.row.b], [16, 16], `float: first bottom right, 16 px from the edges: ${JSON.stringify(f.row)}`);
      assert.deepEqual(f.parts.map(p => p.h), [40, 40, 40], 'float: three pieces 40 px tall'); assert.deepEqual(f.gaps, [8, 8], 'float: 8 px apart');
      assert.deepEqual([f.parts[0].w, f.parts[2].w], [40, 40]); assert.deepEqual(f.radius, ['50%', '12px', '12px'], 'float: a round light, 12 px corners');
      assert.deepEqual(f.labels, ['Back to the chat', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Type a message', 'End call']);
      assert.equal(f.state, 'speaking', 'float: gold while it speaks');
      await shot('float-speak-night');
      await js(`document.querySelector('${F} [aria-label="Mute yourself"]').click(), true`);
      await waitFor(`document.querySelector(${q(F)}).dataset.state === 'muted' && !!document.querySelector('${F} [aria-label="Unmute yourself"][aria-pressed="true"]')`);
      await shot('float-muted-night');
      await js(`document.querySelector('${F} [aria-label="Unmute yourself"]').click(), true`);
      await waitFor(`document.querySelector(${q(F)}).dataset.state !== 'muted'`);
      // Its menus are the same two; here there is room above.
      await js(`document.querySelector('${F} [aria-label="Choose a speaker and volume"]').click(), true`);
      await waitFor(`!!document.querySelector('${F} .chat-call-menu')`);
      f = await float();
      assert.equal(f.menu.w, 230); assert.ok(f.menu.b <= f.row.y, 'float: the menu opens upward'); assert.ok(f.menu.r <= f.vw && f.menu.x >= 0, 'float: the menu is on screen');
      await shot('float-menu-spk-night');
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true");
      // Type: a separate piece above the row; Enter sends it into the call.
      await js(`document.querySelector('${F} [aria-label="Type a message"]').click(), true`);
      await waitFor(`!document.querySelector('${F} .chat-call-float-type').hidden`);
      f = await float();
      assert.deepEqual([f.type.w, f.type.h, f.row.y - f.type.b, f.type.r], [300, 40, 8, f.row.r], `float: the typing piece, above the row: ${JSON.stringify(f.type)}`);
      await js(`(() => { const l = document.querySelector('${F} .chat-call-float-input'); l.value = 'And cache the reviews'; l.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await shot('float-type-night');
      await js(`document.querySelector('${F} .chat-call-float-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true`);
      await waitFor('window.__chatCallTest.turns.length === 2', 10000);
      assert.deepEqual(await js('(({ text, typed }) => ({ text, typed }))(window.__chatCallTest.turns[1])'), { text: 'And cache the reviews', typed: true });
      await js(`document.querySelector('${F} .chat-call-float-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
      assert.equal((await float()).type, null, 'float: Escape puts the typing piece away');
      // Moving it: it stays exactly where it is dropped, and the place is remembered; the drag's own click does nothing.
      const before = (await float()).row;
      await dragLight(-300, -200);
      f = await float();
      assert.deepEqual([f.row.x, f.row.y], [before.x - 300, before.y - 200], 'float: it stays where it is dropped');
      assert.deepEqual(await js("JSON.parse(localStorage.getItem('kairos:call-float:inside'))"), { x: f.row.x, y: f.row.y }, 'float: the place is remembered');
      assert.equal(await js("!!document.querySelector('.nc-cards') || location.pathname"), true, 'float: a drag is not a click on the light');
      await shot('float-moved-night');
      // Dragged past the top left corner it is kept fully on screen, and there its menus open downward.
      await dragLight(-3000, -3000);
      f = await float();
      assert.deepEqual([f.row.x, f.row.y], [0, 0], 'float: kept fully on screen'); assert.equal(f.down, true);
      await js(`document.querySelector('${F} [aria-label="Choose a microphone"]').click(), true`);
      await waitFor(`!!document.querySelector('${F} .chat-call-menu')`);
      f = await float();
      assert.ok(f.menu.y >= f.row.b, 'float: no room above, so the menu opens downward'); assert.ok(f.menu.x >= 0 && f.menu.r <= f.vw, `float: and stays on screen: ${JSON.stringify(f.menu)}`);
      assert.ok(await js(`document.querySelector('${F} .chat-call-arrow svg path').getAttribute('d').startsWith('M6 10')`), 'float: the arrows point down');
      await shot('float-top-night');
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true");
      await setTheme('default');
      await dragLight(700, 500); await shot('float-parchment');
      await setTheme('night');
      // A plain click on the light goes back to the chat; the call bar has the call again and the floating call is gone.
      await js(`document.querySelector('${F} .chat-call-float-light').click(), true`);
      await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === 'kc1' && document.querySelector(${q(bar)})?.hidden === false`, 10000);
      await waitFor(`!document.querySelector(${q(F)})`);
      assert.equal(await js('window.__chatCallTest.ends.length'), 0, 'float: the call is still on');

      // -- in and out, many times (David, 2026-12-17): on another page or another chat there is exactly one floating
      // call; back on the call's chat there is none and the call bar has the call; and it can be dragged every time.
      const other = await js("fetch('/api/sessions').then(r => r.json()).then(list => (list.sessions || list).map(s => s.id).find(id => id && id !== 'kc1') || '')");
      const seen = () => js(`({ floats: [...document.querySelectorAll(${q(F)})].filter(n => n.getClientRects().length).length, all: document.querySelectorAll(${q(F)}).length,
        bars: [...document.querySelectorAll(${q(bar)})].filter(n => !n.hidden && n.getClientRects().length).length, chat: document.querySelector('#chat-messages')?.dataset.sessionId || '', path: location.pathname })`);
      const away = async where => {
        if (where === 'other' && other) { await navigate('chat', { sessionId: other }); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(other)}`, 10000); }
        else await navigate(where === 'other' ? 'home' : where);
        await waitFor(`document.querySelectorAll(${q(F)}).length >= 1`, 10000).catch(() => {});
      };
      const back = async how => {
        if (how === 'light') await js(`document.querySelector('${F} .chat-call-float-light').click(), true`);
        else if (how === 'link') await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId: 'kc1' } })), true");   // what a link in the app does
        else await navigate('chat', { sessionId: 'kc1' });
        await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === 'kc1'`, 10000).catch(async error => { throw new Error(`back by ${how}: ${error.message}: ${JSON.stringify(await seen())}`); });
        await delay(350);
      };
      const routes = ['home', 'other', 'settings', 'home', 'other', 'home', 'settings', 'other', 'home', 'other', 'home', 'home'];
      // From Settings (a window over the page on a desktop) the way back is the light, which closes Settings.
      const ways = ['navigate', 'light', 'light', 'navigate', 'light', 'navigate', 'light', 'link', 'navigate', 'light', 'link', 'navigate'];
      const settingsOpen = () => js("[...document.querySelectorAll('.settings-window')].filter(n => n.getClientRects().length).length");
      for (let round = 0; round < routes.length; round++) {
        await away(routes[round]); await delay(250);
        let now = await seen();
        assert.deepEqual([now.floats, now.all, now.bars], [1, 1, 0], `in and out ${round + 1} (${routes[round]}): one floating call, no call bar: ${JSON.stringify(now)}`);
        // It still moves, every time: 40 px left and up from wherever it is, then back.
        const from = (await float()).row;
        await dragLight(-40, -30);
        const to = (await float()).row;
        assert.deepEqual([to.x, to.y], [from.x - 40, from.y - 30], `in and out ${round + 1}: it can still be dragged`);
        assert.equal(await js(`document.querySelector(${q(F)}).classList.contains('is-moving')`), false, `in and out ${round + 1}: the drag ended`);
        await dragLight(40, 30);
        await back(ways[round]);
        now = await seen();
        assert.deepEqual([now.floats, now.all, now.bars, now.chat], [0, 0, 1, 'kc1'], `in and out ${round + 1} (back by ${ways[round]}): no floating call on the call's chat, the call bar has it: ${JSON.stringify(now)}`);
        if (routes[round] === 'settings') { assert.equal(await settingsOpen(), 0, `in and out ${round + 1}: the light closed Settings; the chat is not behind it`); }
        else if (round === 0) assert.equal(await settingsOpen(), 0);
      }
      // Quick turns: away and straight back before anything settles.
      for (let round = 0; round < 6; round++) { await navigate(round % 2 && other ? 'chat' : 'home', round % 2 && other ? { sessionId: other } : {}); await navigate('chat', { sessionId: 'kc1' }); }
      await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === 'kc1'`, 10000); await delay(600);
      { const now = await seen(); assert.deepEqual([now.floats, now.all, now.bars], [0, 0, 1], `quick turns: ${JSON.stringify(now)}`); }
      assert.equal(await settingsOpen(), 0, 'nothing is left drawn over the chat for the checks that follow');
      assert.equal(await js('window.__chatCallTest.ends.length'), 0, 'in and out: the call is still on');
      // End: the prompt bar is back, the microphone is closed, and the saved summary is the one card.
      demoState.chatCallEnded = true; demoState.chatCallId = '1'.padStart(32, '0');
      await js(`document.querySelector('${bar} .chat-call-end').click(), true`);
      await waitFor(`document.querySelector(${q(bar)}).hidden === true`, 10000);
      await waitFor('window.__chatCallTest.ends.length === 1');
      await waitFor('window.__chatCallTest.closed === window.__chatCallTest.opened', 10000);
      await waitFor("document.querySelectorAll('#chat-messages .chat-call-ended').length === 1", 15000);
      // The real call ended: nothing of what was said in it is left in the list, live or after opening the chat again.
      assert.equal(await js(`[...document.querySelectorAll('#chat-messages .msg[data-call-line]')].filter(n => n.dataset.callLine === ${q('1'.padStart(32, '0'))}).length`), 0, 'live: the call\'s lines left the chat with the call');
      await navigate('home'); await openChat('kc1');
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg[data-call-line]').length"), 0, 'live: opened again, only the card');
      assert.equal(await js("document.querySelectorAll('#chat-messages .chat-call-ended').length"), 1);
      assert.equal(await js("!!document.querySelector('#chat-messages [data-call-reply]')"), false, 'live: the reply being written is gone with the call');
      assert.equal(await js("!!document.querySelector('dialog.agent-call[open]')"), false, 'live: nothing of the call screen is left open');
    } finally {
      await js(String.raw`(() => { const t = window.__chatCallTest; if (!t) return true;
        navigator.mediaDevices.getUserMedia = t.getUserMedia; window.fetch = t.fetch; window.SpeechSynthesisUtterance = t.utterance;
        if (t.synthesis) Object.defineProperty(window, 'speechSynthesis', t.synthesis); else delete window.speechSynthesis;
        t.destination.stream.getTracks().forEach(track => track.stop()); t.ctx.close(); delete window.__chatCallTest; return true; })()`);
    }
    // -- Settings › Speech and voice › Calls: the card's rows, set before any call; a change here shows in the card ----
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('speech')), true");
    await waitFor("!!document.querySelector('.speech-calls [data-setting=\"transcript\"]')", 15000);
    const calls = await js(`(() => { const g = document.querySelector('.speech-calls'), rows = [...g.querySelectorAll('.set-row[data-setting]')];
      return { title: g.querySelector('.set-group-title, h3, h2')?.textContent.trim(), rows: rows.map(r => [r.querySelector('.set-row-title')?.textContent.trim(), r.querySelector('.set-row-desc, .set-row-description')?.textContent.trim() || '', r.querySelector('[role=switch]').getAttribute('aria-checked')]),
        afterMic: !!document.querySelector('.speech-devices') && !!(document.querySelector('.speech-devices').compareDocumentPosition(g) & 4) }; })()`);
    assert.equal(calls.title, 'Calls', 'Settings: the group is "Calls"');
    assert.deepEqual(calls.rows, [['Fading bubbles when minimised', '', 'true'], ['Private captions', 'On this screen only. Never saved.', 'true'], ['Save the transcript', 'Only you can see it', 'true']], 'Settings: the same rows, on by default');
    assert.deepEqual(await js("[...document.querySelectorAll('.speech-calls [data-choice-row]')].map(n => n.dataset.choiceRow)"), ['captionSize', 'keepDays'], 'Settings: Text size and Keep it under their switches');
    assert.equal(calls.afterMic, true, 'Settings: after the speech rows');
    await js("document.querySelector('.speech-calls [data-setting=\"bubbles\"] [role=switch]').click(), true");
    assert.equal(await js("localStorage.getItem('kairos:call-bubbles')"), 'off', 'Settings: a switch acts at once');
    await js("localStorage.removeItem('kairos:call-bubbles'), document.querySelector('.settings-titlebar-btn[title=\"Close\"]')?.click(), true");
  } finally {
    delete demoState.chatCalls; delete demoState.chatCallEnded; delete demoState.chatCallId; delete demoState.chatCallLong;
    await js(`(() => { const w = window.__chatCallDevices; if (!w) return true; navigator.mediaDevices.enumerateDevices = w.list;
      w.kept.forEach(([k, v]) => { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }); delete window.__chatCallDevices; return true; })()`);
    await js(`${mod}.then(m => (m._forgetFeatures(), true))`);
    await setTheme(startTheme);
    win.setContentSize(1440, 900); await delay(300);
    await navigate('home');
  }
};
module.exports.backend = backend;
