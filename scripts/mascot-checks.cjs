// The mascot in the app (vault: "Kairos Mascot (Build Spec)", phases 2 to 4),
// run by ui-smoke, or alone: node scripts/run-electron-test.cjs ui-smoke --mascot-only
// Home (no hero Kip any more, 2026-11-17), empty states, the Kip style setting, bot faces in every
// Bots surface (migrated from Agents, Phase 1), the call screen, the village and the notification icon.
// The chat marker's stream (thinking, success, idle, error) is in chat-smoke.
const assert = require('node:assert/strict');
module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, writes, fixtures }) => {
  // 2026-12-18, Codex's Kip and bot looks (8d9acf40): Halftone, Grain and Engraved are retired (kipStyle.js KIP_STYLES), so
  // showing Kip again picks Soft light (flat, the default) where it picked halftone; an unknown 'halftone' now reads as hidden.
  const setMascot = on => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ kip: '${on ? 'flat' : 'hidden'}' }))`);
  // ui-smoke --mascot-off: the same checks from a start with the switch off.
  const startedOff = process.argv.includes('--mascot-off');
  if (startedOff) {
    await navigate('home');
    assert.equal(await js("document.documentElement.dataset.mascot"), 'off');
    assert.equal(await js("document.querySelectorAll('.dashboard-mascot').length"), 0, 'off from the start: Home draws no Kip');
    await capture('mascot-home-off-from-start');
    await js("import('/static/js/appearance.js').then(m => { m.updateAppearance({ mascot: true }); return true; })");
  }
  const shown = selector => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); return !!n && n.getClientRects().length > 0 && getComputedStyle(n).display !== 'none'; })()`);

  // -- Home: the hero card (and its Kip) is gone; the Kip style is set in Settings > Appearance, and on a phone beside Customize ----
  await navigate('home');
  await waitFor("!!document.querySelector('.nc-cards')");
  assert.equal(await js("document.querySelectorAll('.dashboard-hero, .dashboard-mascot').length"), 0, 'desktop Home draws no hero and no Kip');
  await capture('mascot-home-desktop');
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ kip: 'pixel' }))");
  await waitFor("document.documentElement.dataset.kip === 'pixel'");
  assert.equal(await js("JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith('jarvis:appearance:v1:')))).kip"), 'pixel', 'saved with the other appearance choices');
  await setMascot(false);
  await waitFor("document.documentElement.dataset.mascot === 'off'");
  assert.equal(await js("document.querySelectorAll('.dashboard-mascot').length"), 0, 'hidden: still no Kip on Home');
  await setMascot(true);
  await waitFor("document.documentElement.dataset.mascot === 'on'");

  // -- Empty states -------------------------------------------------------------
  demoState.empty = true;
  try {
    await navigate('tasks');
    await waitFor("!!document.querySelector('.empty-state-mascot kairos-mascot svg')");
    assert.equal(await js("document.querySelector('.empty-state-mascot kairos-mascot').getAttribute('state')"), 'sleeping', 'nothing scheduled: Kairos sleeps');
    assert.equal(await shown('.empty-state-rich .empty-state-icon'), false, 'the icon gives way to the mascot');
    await capture('mascot-empty-tasks');
    await setMascot(false);
    assert.equal(await shown('.empty-state-mascot'), false);
    assert.equal(await shown('.empty-state-rich .empty-state-icon'), true, 'off brings the icon back');
    await setMascot(true);
  } finally { demoState.empty = false; }

  // -- Settings > Appearance ------------------------------------------------------
  await navigate('home');
  await js("document.querySelector('.sidebar-settings-btn').click()");
  await waitFor("!!document.querySelector('[data-section=appearance]')");
  await js("document.querySelector('[data-section=appearance]').click()");
  await waitFor("!!document.getElementById('appearance-kip')");
  assert.equal(await js("document.querySelector('#appearance-kip [aria-checked=true]').dataset.kipStyle"), 'flat', 'Soft light (flat) by default, or after the earlier checks restored it');
  assert.equal(await js("document.querySelector('#appearance-kip [data-kip-style=halftone]')"), null, 'the retired Halftone is not offered (8d9acf40)');
  await js("document.querySelector('#appearance-kip [data-kip-style=hidden]').click()");
  await waitFor("document.documentElement.dataset.mascot === 'off'");
  await js("document.querySelector('#appearance-kip [data-kip-style=pixel]').click()");
  await waitFor("document.documentElement.dataset.mascot === 'on' && document.documentElement.dataset.kip === 'pixel'");
  assert.equal(await js("document.querySelector('#appearance-kip [aria-checked=true]').dataset.kipStyle"), 'pixel');
  await capture('mascot-settings-switch');
  await js("document.querySelector('#appearance-kip [data-kip-style=flat]').click()");
  await waitFor("document.documentElement.dataset.kip === 'flat'");
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await delay(300);

  // -- Reduced motion: nothing moves anywhere it appears ------------------------------
  await navigate('home');
  await waitFor("!!document.querySelector('#sidebar kairos-mascot svg')");
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await delay(400);
  const runningMascot = await js("JSON.stringify(document.getAnimations().filter(a => a.effect?.target?.closest?.('kairos-mascot') && a.playState === 'running').map(a => [a.constructor.name, a.animationName || a.transitionProperty, a.effect.target.getAttribute('class'), a.effect.target.closest('kairos-mascot').parentElement.className]))");
  assert.equal(runningMascot, '[]');
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });


  // -- Bots: every face is an Ajar ------------------------------------------------------
  // These are the pages before the 2.4.0 ones (the rail, the hero); the new pages' faces are in bots-redesign and bots-chat24.
  const restoreBots = await require('./bots-check-support.cjs').isolateBotsCheck({ js, demoState }, { oldPages: true });
  await navigate('agents', { agentId: 'a1' });
  await waitFor("!!document.querySelector('.bots-rail-row .agent-mascot img') && !!document.querySelector('.bots-hero kairos-mascot svg.ajar')");
  assert.equal(await js("document.querySelectorAll('.agent-dot-avatar img[src^=\"data:image/svg+xml\"]').length > 0 && [...document.querySelectorAll('.agent-mascot')].every(n => JSON.parse(n.dataset.avatarSpec).version === 4)"), true, 'every face reads as a v4 Ajar');
  // Scout needs the person, Archivist works: the sidebar rows carry those states (the rail face itself stays a static idle face).
  assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=\"a1\"]').dataset.state"), 'needs_you');
  assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=\"a2\"]').dataset.state"), 'working');
  assert.equal(await js("[...document.querySelectorAll('.agent-mascot img')].some(i => (decodeURIComponent(i.src).match(/<filter/g) || []).length > 1 || decodeURIComponent(i.src).includes('feTurbulence'))"), false, 'no SVG filter in any face but the flat soft shadow blur');
  // The open conversation's header is the one live bot face.
  await waitFor("!!document.querySelector('.bots-hero kairos-mascot svg.ajar')");
  assert.equal(await js("document.querySelector('.bots-hero kairos-mascot').getAttribute('state')"), 'needs');
  assert.equal(await js("document.querySelector('.bots-hero kairos-mascot').getAttribute('aria-hidden')"), 'true', 'decorative beside its text status');
  // 2026-12-18 (8d9acf40): the Kip style picker now previews twelve styles (it was three), each a still kairos-mascot kept
  // in its closed popover; they are counted on their own, and must all stand still, so the live faces still stay few.
  assert.ok(await js("document.querySelectorAll('kairos-mascot:not([data-preview])').length <= 12"), 'live mascots stay few');
  assert.ok(await js("[...document.querySelectorAll('kairos-mascot[data-preview]')].every(n => n.hasAttribute('still'))"), 'the style previews stand still');
  assert.ok(await js("document.querySelectorAll('kairos-mascot[data-preview]').length <= 12"), 'one preview for each Kip style');
  await capture('mascot-bots-page');
  // Roster polls keep the same face nodes (no flicker).
  await js("window.mascotFace = document.querySelector('.bots-rail-row[data-agent-id=\"a2\"] .agent-mascot img'); window.mascotSrc = window.mascotFace.src; document.dispatchEvent(new CustomEvent('jarvis:agents-changed'))");
  await delay(600);
  assert.equal(await js("document.querySelector('.bots-rail-row[data-agent-id=\"a2\"] .agent-mascot img').src === window.mascotSrc"), true, 'a poll draws the same face');

  // -- Notifications carry the bot's face --------------------------------------------------
  await js(`window.mascotNotes = []; window.mascotNotification = window.Notification;
    window.Notification = class { constructor(title, options) { window.mascotNotes.push({ title, options }); } static get permission() { return 'granted'; } static requestPermission() { return Promise.resolve('granted'); } close() {} }; true`);
  try {
    // The attention host's feed watcher learned the backlog at start; a new unread question then notifies.
    const refresh = () => js("import('/static/js/botsAttentionHost.js').then(m => m.attentionHost()?.refresh())");
    await refresh();
    await delay(600);
    demoState.botsAttention.feed.push({ id: 'mascot-q', kind: 'question', agent_id: 'a2', title: 'Which folder?', body: '', at: Date.now() / 1000, read: false, pinned: false, backlog: false, target: { tab: 'botsShell', agentId: 'a2' } });
    await refresh();
    await waitFor("window.mascotNotes.length > 0");
    assert.equal(await js("window.mascotNotes[0].title"), 'Archivist needs you');
    assert.ok(await js("String(window.mascotNotes[0].options.icon || '').startsWith('data:image/png')"), 'the icon is the face of the bot, rasterized');
  } finally {
    demoState.botsAttention.feed = demoState.botsAttention.feed.filter(item => item.id !== 'mascot-q');
    await js("window.Notification = window.mascotNotification; true");
  }

  // -- Phone: Home is the Chats launch page (393x852); its Kip is the style switch, with the cards below the composer ----------
  win.setContentSize(393, 852); await delay(400);
  await navigate('home');
  await waitFor("!!document.querySelector('.ms-shell .rd-kip-switch') && !!document.querySelector('.nc-cards')");
  assert.ok(await js("!document.querySelector('.dashboard-hero, .dashboard-mascot, kairos-mascot[follow-pointer]')"), 'Phone Home has no hero mascot or pointer listener');
  // The sidebar's Home badge is the needs-you signal on phone (Agents became Bots): untouched, no mascot in the sidebar
  // apart from the Kip row, which shows Kip's own face by design (K2, 2026-12-04).
  assert.equal(await js("document.querySelectorAll('#ms-drawer .ms-drawer-row:not([data-drawer=kip]) :is(kairos-mascot, .agent-mascot)').length"), 0);
  await waitFor("!!document.querySelector('.ms-drawer-row[data-drawer=home] .ms-drawer-badge:not([hidden])')");
  assert.ok(true, 'the Home badge still shows');
  // Kip on the launch page opens the shared style sheet.
  await js("document.querySelector('.rd-kip-switch').click()");
  await waitFor("!!document.querySelector('.ms-sheet .kip-choices')");
  assert.deepEqual(await js("[...document.querySelectorAll('.ms-sheet [role=radio]')].map(n => n.dataset.kipStyle + ':' + (n.getBoundingClientRect().height >= 44))"),
    // 2026-12-18 (8d9acf40): the Kip styles are now these twelve and Hidden; Halftone is retired.
    ['flat', 'pixel', 'soft3d', 'fluffy', 'clay', 'glass', 'sketch', 'plush', 'neon', 'paper', 'retro', 'mono', 'hidden'].map(style => style + ':true'));
  await js("document.querySelector('.ms-sheet [data-kip-style=pixel]').click()");
  await waitFor("document.documentElement.dataset.kip === 'pixel'");
  await js("document.querySelector('.ms-sheet .ms-sheet-header button').click()");
  await waitFor("!document.querySelector('.ms-sheet')");
  await setMascot(true);
  await capture('mascot-phone-home');
  // Kip has the focus again after his sheet: its frame has the app's corner, not a bare box. The notices stand over Home's cards: no words show through.
  assert.deepEqual(await js("(() => { const n = document.querySelector('.rd-kip-switch'); return [n === document.activeElement, getComputedStyle(n).borderRadius]; })()"), [true, '12px'], "the focus frame around Kip");
  assert.deepEqual(await js("[...document.querySelectorAll('.ms-finished-deck > button')].map(n => { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); c.fillStyle = getComputedStyle(n).backgroundColor; c.fillRect(0, 0, 1, 1); return n.textContent + ' ' + c.getImageData(0, 0, 1, 1).data[3]; })"), ['Finished (1) 255', 'Clear all 255'], 'the notices are solid');
  await navigate('agents', { agentId: 'a1' });
  await waitFor("!!document.querySelector('.bots-hero kairos-mascot svg') || !!document.querySelector('.bots-composer-input')");
  await delay(300);
  await capture('mascot-phone-bot-page');
  await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
  await restoreBots();
  win.setContentSize(1440, 900); await delay(300);

  // The website's Kip strip left with the Orbit site (1c83d82e, 2026-12-12): docs/index.html no longer draws Kip.
  if (startedOff) await js("import('/static/js/appearance.js').then(m => { m.updateAppearance({ mascot: false }); return true; })");
};
