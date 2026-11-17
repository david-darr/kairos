// Round-2 shell checks (2026-11-17; the mock's Home, App switcher, Chat history and Collapsed sidebar boards,
// kairos-desktop-redesign/index.html): the app switcher on the logo, the app marks, the glass sidebar with its one
// selection capsule, pins and edit mode, All tabs, the 64 px rail, the chat history popout and the tab beside it,
// the tab cross-fade, rounded corners and the Solid chrome switch. Runs alone with --shell-only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shell = require('./shell-support.cjs');

module.exports = async ({ js, win, waitFor, delay, navigate, capture, demoState, output }) => {
  const press = key => js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
  const reduced = on => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: on ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] });
  const closed = "!document.querySelector('.rd-modepop.is-on')";
  win.setContentSize(1440, 900); await delay(400);
  await js("localStorage.removeItem('jarvis:sidebar-collapsed'); document.documentElement.classList.remove('sidebar-collapsed'); true");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night', solidChrome: false }))");
  await navigate('home'); await delay(700);

  // -- The glass panel -------------------------------------------------------------------------------------------
  const panel = await js(`(() => { const s = getComputedStyle(document.getElementById('sidebar')), r = document.getElementById('sidebar').getBoundingClientRect();
    return { radius: s.borderTopLeftRadius, blur: s.backdropFilter, left: Math.round(r.left), width: Math.round(r.width), border: s.borderTopWidth }; })()`);
  assert.equal(panel.radius, '28px', 'the sidebar is a rounded panel (--rd-r-panel)');
  assert.match(panel.blur, /blur/, 'with a backdrop blur (glass)');
  assert.equal(panel.left, 12, 'floating 12 px in from the window edge');
  assert.equal(panel.width, 232, 'and 232 px wide');
  assert.equal(await js("getComputedStyle(document.getElementById('sidebar')).transitionProperty.includes('width') && getComputedStyle(document.getElementById('sidebar')).transitionDuration.split(',')[0].trim()"), '0.41s', 'its width moves on the snappy spring (410 ms)');
  await capture('shell-home-night');

  // -- The app switcher ------------------------------------------------------------------------------------------
  const logo = await js(`(() => { const b = document.getElementById('app-switcher'), m = b.querySelector('.rd-brand-mk').getBoundingClientRect();
    return { tag: b.tagName, popup: b.getAttribute('aria-haspopup'), open: b.getAttribute('aria-expanded'), mk: [Math.round(m.width), Math.round(m.height)],
      mark: Math.round(b.querySelector('.rd-brand-mk .k-mark-kip').getBoundingClientRect().width), name: b.querySelector('.rd-brand-name').textContent, sub: b.querySelector('.rd-brand-sub').textContent,
      chevron: !!b.querySelector('.rd-brand-chev'), strip: !!document.querySelector('#forge-mode-switch, #titlebar-modes, .forge-mode-rail, .rd-forge-tag svg') }; })()`);
  assert.deepEqual(logo, { tag: 'BUTTON', popup: 'menu', open: 'false', mk: [54, 54], mark: 46, name: 'KAIROS', sub: 'Your chats and bots', chevron: true, strip: false },
    'the logo is a button: a 54 px box with a 46 px mark, the name, its purpose and a chevron; the segmented switch is gone');
  assert.equal(await js("document.querySelector('#app-switcher .k-mark-kip kairos-mascot')?.getAttribute('finish')"), 'flat', 'Kip comes from mascot.js (flat in the logo)');
  await js("document.getElementById('app-switcher').click()");
  await waitFor("!!document.querySelector('.rd-modepop.is-on')");
  const menu = await js(`(() => { const m = document.querySelector('.rd-modepop'), rows = [...m.querySelectorAll('.rd-mrow')], s = getComputedStyle(m);
    return { role: m.getAttribute('role'), expanded: document.getElementById('app-switcher').getAttribute('aria-expanded'), rows: rows.map(r => [r.getAttribute('role'), r.dataset.mode, r.getAttribute('aria-checked'), r.querySelector('b').textContent, r.querySelector('small').textContent,
      !!r.querySelector('.rd-mrow-mk svg, .rd-mrow-mk kairos-mascot'), !!r.querySelector('.rd-mrow-wmark svg, .rd-mrow-wmark kairos-mascot'), !!r.querySelector('.rd-mrow-check')]),
      delays: rows.map(r => getComputedStyle(r).animationDelay), duration: s.transitionDuration, props: s.transitionProperty, filter: s.backdropFilter, radius: s.borderTopLeftRadius,
      focus: document.activeElement?.dataset.mode }; })()`);
  assert.equal(menu.role, 'menu'); assert.equal(menu.expanded, 'true');
  assert.deepEqual(menu.rows, [
    ['menuitemradio', 'kairos', 'true', 'KAIROS', 'Your chats and bots', true, true, true],
    ['menuitemradio', 'forge', 'false', 'FORGE', 'Build, debug and ship', true, true, true]], 'KAIROS and FORGE (an admin; Browse is the desktop app\'s; Bots is not here), each with its mark, purpose, watermark and a check');
  assert.deepEqual(menu.delays, ['0s', '0.035s'], 'rows arrive 35 ms apart');
  assert.ok(menu.props.includes('transform') && menu.duration.includes('0.55s'), 'the menu grows on the bouncy spring (550 ms)');
  assert.match(menu.filter, /blur/, 'a glass menu'); assert.equal(menu.radius, '24px');
  assert.equal(menu.focus, 'kairos', 'focus lands on the current row');
  await delay(700); await capture('shell-switcher-night');
  // The marks: Forge's Hex with its flame and sparks, Browse's globe with its meridians, eyes and orbiting moon.
  const marks = await js(`(async () => {
    const m = await import('/static/js/appMarks.js'), host = document.createElement('div'); document.body.append(host);
    const forge = m.appMark('forge', 50), browse = m.appMark('browse', 50), still = m.appMark('browse', 50, { live: false }); host.append(forge, browse, still);
    await new Promise(r => setTimeout(r, 150));
    const name = (n, sel) => getComputedStyle(n.querySelector(sel)).animationName;
    const out = { frame: [forge, browse].map(n => n.getAttribute('viewBox')), flame: name(forge, '.k-mark-flame'), spark: name(forge, '.k-mark-spark'), blink: name(forge, '.k-mark-eye'), breathe: name(forge, '.k-mark-body'),
      spin: name(browse, '.k-mark-mer'), scan: name(browse, '.k-mark-gaze'), moon: !!browse.querySelector('animateMotion'), restMoon: !still.querySelector('animateMotion'), stillFlat: name(still, '.k-mark-mer'),
      gold: getComputedStyle(forge.querySelector('stop')).stopColor, powder: getComputedStyle(browse.querySelector('stop')).stopColor };
    host.remove(); return out; })()`);
  assert.deepEqual(marks.frame, ['16 26 108 108', '16 26 108 108'], 'the iPhone framing, so marks sit centred');
  assert.deepEqual([marks.flame, marks.spark, marks.blink, marks.breathe, marks.spin, marks.scan], ['k-mark-flicker', 'k-mark-spark', 'k-mark-blink', 'k-mark-breathe', 'k-mark-spin', 'k-mark-scan'], 'every loop runs on a live mark');
  assert.ok(marks.moon && marks.restMoon && marks.stillFlat === 'none', 'the moon orbits on a live mark and rests on a still one; a still mark runs nothing');
  assert.notEqual(marks.gold, marks.powder); assert.ok(/^rgb\(/.test(marks.gold), 'colours come from the --k-forge-* and --k-browse-* tokens');
  await reduced(true); await delay(150);
  const calm = await js(`(async () => {
    const m = await import('/static/js/appMarks.js'), host = document.createElement('div'); document.body.append(host);
    const forge = m.appMark('forge', 50), browse = m.appMark('browse', 50); host.append(forge, browse); await new Promise(r => setTimeout(r, 100));
    const n = (el, sel) => getComputedStyle(el.querySelector(sel)).animationName;
    const out = [n(forge, '.k-mark-flame'), n(forge, '.k-mark-eye'), n(forge, '.k-mark-body'), n(browse, '.k-mark-mer'), n(browse, '.k-mark-gaze'), !!browse.querySelector('animateMotion'), getComputedStyle(forge.querySelector('.k-mark-spark')).display];
    host.remove(); return out; })()`);
  assert.deepEqual(calm, ['none', 'none', 'none', 'none', 'none', false, 'none'], 'reduced motion stops every loop, the moon\'s SMIL path included (it is drawn at rest)');
  await reduced(false);
  // Keyboard: arrows move, Esc closes and returns focus to the logo.
  await press('ArrowDown');
  assert.equal(await js("document.activeElement?.dataset.mode"), 'forge', 'ArrowDown moves to the next row');
  await press('ArrowDown'); assert.equal(await js("document.activeElement?.dataset.mode"), 'kairos', 'and wraps');
  await press('End'); assert.equal(await js("document.activeElement?.dataset.mode"), 'forge'); await press('Home'); assert.equal(await js("document.activeElement?.dataset.mode"), 'kairos');
  await press('Escape');
  await waitFor(closed);
  assert.equal(await js("document.activeElement?.id"), 'app-switcher', 'Esc closes the menu and returns focus to the logo');
  await js("document.getElementById('app-switcher').click()"); await waitFor("!!document.querySelector('.rd-modepop.is-on')");
  await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  await waitFor(closed);
  assert.equal(await js("document.getElementById('app-switcher').getAttribute('aria-expanded')"), 'false', 'an outside click closes it');
  // Forge from the menu, then back; Bots from its pinned tile shows KAIROS as current.
  await js(shell.pickApp('forge'));
  await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')");
  assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'FORGE'); assert.equal(await js("!!document.querySelector('#app-switcher .k-mark-forge')"), true, 'Forge shows its own mark');
  await capture('shell-forge-night');
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.dataset.view === 'home'");
  await js(shell.enterBots);
  await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-home')");
  assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'KAIROS', 'in Bots the logo shows KAIROS');
  assert.deepEqual((await js(shell.menuApps)).filter(r => r.checked).map(r => r.mode), ['kairos']);
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.dataset.view === 'home'");
  await delay(500);

  // -- Home, New chat, Chat history: one capsule that slides on the snappy spring ---------------------------------------
  const rows = await js(`(() => { const p = document.getElementById('rd-primary'), cap = p.querySelector('.rd-nav-cap'), s = getComputedStyle(cap);
    return { labels: [...p.querySelectorAll('.nav-item')].map(n => n.getAttribute('aria-label')), caps: p.querySelectorAll('.rd-nav-cap').length, y: cap.style.transform, home: p.querySelector('.nav-item').offsetTop,
      props: s.transitionProperty, duration: s.transitionDuration, radius: s.borderTopLeftRadius }; })()`);
  assert.deepEqual(rows.labels, ['Home', 'New chat', 'Chat history']);
  assert.equal(rows.caps, 1, 'one capsule'); assert.equal(rows.y, `translateY(${rows.home}px)`, 'under Home while Home is open');
  assert.ok(rows.props.includes('transform') && rows.duration.includes('0.41s'), 'the capsule slides on snappy (410 ms)'); assert.equal(rows.radius, '999px');
  await js("document.querySelector('.rd-new-chat').click()");
  await waitFor("document.documentElement.dataset.view === 'chat' && document.querySelector('.rd-new-chat').classList.contains('is-selected')");
  const slid = await js("(() => { const f = document.querySelector('.rd-new-chat'); return [document.querySelector('.rd-nav-cap').style.transform, f.offsetTop]; })()");
  assert.equal(slid[0], `translateY(${slid[1]}px)`, 'the same capsule slid to New chat');
  await capture('shell-newchat-night');
  await navigate('notes'); await delay(300);
  assert.equal(await js("document.querySelector('.rd-nav-cap').style.opacity"), '0', 'no capsule on a tab that has no row');
  await navigate('home'); await delay(500);

  // -- Pinned: the grid, Edit mode, drag order, keyboard focus kept across a rebuild ---------------------------------------
  assert.equal(await js("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join()"), 'botsHome,notes,library,calendar,email,tasks', 'Bots leads the pinned grid');
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-pin-grid')).gridTemplateColumns.split(' ').length"), 6, 'six across');
  assert.equal(await js("!!document.querySelector('#nav .rd-pin[data-tab=botsHome] .nav-badge')"), true, 'the Bots tile carries the needs-you count');
  await js("document.querySelector('#nav .rd-pin[data-tab=library]').focus()");
  await js("document.dispatchEvent(new CustomEvent('kairos:layout'))");
  await waitFor("document.activeElement?.dataset?.tab === 'library' && document.activeElement.isConnected");
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("document.querySelector('.rd-pins').classList.contains('is-editing')");
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-pin-cell')).animationName"), 'rd-jiggle', 'edit mode: tiles wiggle');
  assert.equal(await js("document.querySelectorAll('.rd-pin-x').length"), 6, 'with a minus on each');
  assert.equal(await js("document.querySelector('.rd-pin-x').getAttribute('aria-label')"), 'Unpin Bots');
  await capture('shell-edit-night');
  await js("document.querySelector('.rd-pin-cell[data-pin=notes] .rd-pin').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }))");
  await waitFor("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join() === 'botsHome,library,notes,calendar,email,tasks'");
  await js("document.querySelector('.rd-pin-cell[data-pin=email] .rd-pin-x').click()");
  await waitFor("![...document.querySelectorAll('#nav .rd-pin')].some(n => n.dataset.tab === 'email')");
  assert.equal(await js("document.querySelector('.rd-pins').classList.contains('is-editing')"), true, 'edit mode survives the rebuild');
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("!document.querySelector('.rd-pins').classList.contains('is-editing') && !document.querySelector('.rd-pin-x')");
  await js("import('/static/js/layout.js').then(m => m.resetSidebarLayout())");
  await waitFor("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join() === 'botsHome,notes,library,calendar,email,tasks'");
  const feet = await js(`(() => { const r = n => document.querySelector(n)?.getBoundingClientRect();
    return { chats: !!document.querySelector('.rd-chats-today .rd-chat-row'), forge: !!document.querySelector('.rd-chat-row.is-forge .rd-forge-tag'), tag: getComputedStyle(document.querySelector('.rd-forge-tag')).borderTopLeftRadius,
      searchBeside: r('#rd-search').right <= r('#sidebar-toggle').left + 1 && Math.abs(r('#rd-search').top - r('#sidebar-toggle').top) < 4, allTabs: !!document.getElementById('rd-all-tabs-btn'),
      needsAbove: r('#rd-needs').bottom <= r('#rd-search-row').top + 1, needsShown: !document.getElementById('rd-needs').hidden }; })()`);
  assert.deepEqual(feet, { chats: true, forge: true, tag: '6px', searchBeside: true, allTabs: true, needsAbove: true, needsShown: true }, 'Today chats with Forge tags, Search with the collapse button beside it, the needs-you card at the foot');

  // -- All tabs: a glass panel that grows from the button's corner ----------------------------------------------------------
  await js("document.getElementById('rd-all-tabs-btn').click()");
  await waitFor("document.getElementById('rd-all-tabs').classList.contains('is-on')");
  const all = await js(`(() => { const p = document.getElementById('rd-all-tabs'), s = getComputedStyle(p), tiles = [...p.querySelectorAll('.rd-atile')];
    return { origin: s.transformOrigin, props: s.transitionProperty, duration: s.transitionDuration, blur: s.backdropFilter, radius: s.borderTopLeftRadius,
      delays: tiles.slice(0, 3).map(t => getComputedStyle(t).animationDelay), forge: !!p.querySelector('[data-tab=app-forge] .k-mark-forge'), expanded: document.getElementById('rd-all-tabs-btn').getAttribute('aria-expanded'),
      left: Math.round(p.getBoundingClientRect().left), side: Math.round(document.getElementById('sidebar').getBoundingClientRect().right), bots: !!p.querySelector('[data-tab=botsHome]'), labels: tiles.every(t => t.querySelector('span').textContent.trim()) }; })()`);
  assert.equal(all.expanded, 'true'); assert.ok(all.props.includes('transform') && all.duration.includes('0.55s'), 'it grows on the bouncy spring');
  assert.ok(all.origin.startsWith('0px'), 'from the button\'s corner'); assert.match(all.blur, /blur/); assert.equal(all.radius, '28px');
  assert.deepEqual(all.delays, ['0s', '0.025s', '0.05s'], 'tiles arrive 25 ms apart');
  assert.ok(all.forge && all.bots && all.labels, 'Forge uses its mark, Bots is a tile, every tile has its name'); assert.equal(all.left, all.side + 8, 'beside the sidebar');
  await delay(700); await capture('shell-alltabs-night');
  await press('Escape'); await waitFor("document.getElementById('rd-all-tabs').hidden && document.activeElement === document.getElementById('rd-all-tabs-btn')");

  // -- Chat history: a glass popout over any tab; the open tab narrows beside it -------------------------------------------------
  await navigate('notes'); await delay(500);
  const widthBefore = await js("Math.round(document.getElementById('content').getBoundingClientRect().width)");
  await js("document.querySelector('.rd-history-trigger').click()");
  await waitFor("!!document.querySelector('#rd-history.is-on')");
  await delay(900);
  const hist = await js(`(() => { const p = document.getElementById('rd-history'), s = getComputedStyle(p), c = document.getElementById('content').getBoundingClientRect(), r = p.getBoundingClientRect();
    return { radius: s.borderTopLeftRadius, blur: s.backdropFilter, props: s.transitionProperty, left: Math.round(r.left), side: Math.round(document.getElementById('sidebar').getBoundingClientRect().right), contentLeft: Math.round(c.left), panelRight: Math.round(r.right),
      width: Math.round(c.width), view: document.documentElement.dataset.view, expanded: document.querySelector('.rd-history-trigger').getAttribute('aria-expanded'),
      switchBefore: getComputedStyle(p.querySelector('.rd-history-switch'), '::before').transform, rowsArrived: p.querySelector('.rd-history-body').classList.contains('is-arriving') }; })()`);
  assert.equal(hist.radius, '28px'); assert.match(hist.blur, /blur/); assert.ok(hist.props.includes('transform') && hist.props.includes('left'));
  assert.equal(hist.left, hist.side + 8, 'beside the sidebar'); assert.equal(hist.view, 'notes', 'it never navigates by itself'); assert.equal(hist.expanded, 'true');
  assert.ok(hist.contentLeft >= hist.panelRight, `the open tab narrows beside the panel instead of being covered (${hist.contentLeft} vs ${hist.panelRight})`);
  assert.ok(hist.width < widthBefore - 300, 'and it is narrower by the panel\'s width');
  assert.equal(await js("getComputedStyle(document.getElementById('content')).transitionDuration"), '0.64s', 'on the sheet spring (640 ms)');
  assert.equal(await js("[...document.querySelectorAll('.rd-history-tab')].map(t => t.textContent).join()"), 'Chats,Projects', 'Chats | Projects');
  assert.ok(await js("document.querySelectorAll('.rd-history-filters button').length === 4 && !!document.querySelector('.rd-history-keep') && !!document.querySelector('.rd-history-search')"), 'filters, Keep open and search are kept');
  await capture('shell-history-night');
  // The collapsed rail: the panel and All tabs follow it to the rail's edge.
  await js("document.getElementById('sidebar-toggle').click()");
  await waitFor("Math.abs(document.getElementById('sidebar').getBoundingClientRect().width - 64) <= 1");
  await delay(700);
  const beside = await js("(() => { const r = document.getElementById('rd-history').getBoundingClientRect(); return [Math.round(r.left), Math.round(document.getElementById('sidebar').getBoundingClientRect().right)]; })()");
  assert.equal(beside[0], beside[1] + 8, 'the history popout moves with the rail');
  await press('Escape'); await waitFor("!document.getElementById('rd-history')");
  assert.equal(await js("document.querySelector('.rd-history-trigger').getAttribute('aria-expanded')"), 'false');
  await delay(900);
  assert.ok(await js("Math.round(document.getElementById('content').getBoundingClientRect().width)") >= widthBefore - 260, 'the tab gets its room back');

  // -- The 64 px rail ---------------------------------------------------------------------------------------------------------------------
  const rail = await js(`(() => { const side = document.getElementById('sidebar').getBoundingClientRect(), logo = document.getElementById('app-switcher'), mk = logo.querySelector('.rd-brand-mk').getBoundingClientRect();
    return { width: Math.round(side.width), logoText: getComputedStyle(logo.querySelector('.rd-brand-txt')).display, mk: [Math.round(mk.width), Math.round(mk.height)], mkLeft: Math.round(mk.left - side.left), pins: getComputedStyle(document.querySelector('.rd-pin-grid')).gridTemplateColumns.split(' ').length,
      labels: [...document.querySelectorAll('#rd-primary .nav-item > span')].every(s => getComputedStyle(s).opacity === '0' || s.getBoundingClientRect().width === 0), chats: getComputedStyle(document.querySelector('.rd-chats-today')).display,
      order: [...document.querySelectorAll('#rd-search-row > *')].map(n => n.id) }; })()`);
  assert.equal(rail.width, 64); assert.equal(rail.logoText, 'none', 'the logo shows its mark only'); assert.deepEqual(rail.mk, [46, 46]); assert.ok(rail.pins === 1 && rail.labels && rail.chats === 'none', 'pins stack in one column, labels fade out, chats hide');
  assert.equal(await js("document.getElementById('app-switcher').getAttribute('aria-label')"), 'Switch app, now Kairos', 'the logo is still the switcher');
  await js("document.getElementById('rd-all-tabs-btn').click()");
  await waitFor("document.getElementById('rd-all-tabs').classList.contains('is-on')");
  await delay(700);
  const railTabs = await js("(() => { const p = document.getElementById('rd-all-tabs'); return [Math.round(p.getBoundingClientRect().left), Math.round(document.getElementById('sidebar').getBoundingClientRect().right), [...p.querySelectorAll('.rd-atile > span')].every(s => getComputedStyle(s).opacity === '1' && s.getBoundingClientRect().width > 20)]; })()");
  assert.equal(railTabs[0], railTabs[1] + 8, 'All tabs opens beside the rail'); assert.equal(railTabs[2], true, 'and keeps its labels');
  await capture('shell-rail-alltabs-night');
  await press('Escape'); await waitFor("document.getElementById('rd-all-tabs').hidden");
  await capture('shell-rail-night');
  await js(shell.pickApp('forge')); await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')");
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.dataset.view === 'home'");
  await js("document.getElementById('sidebar-toggle').click()");
  await waitFor("Math.abs(document.getElementById('sidebar').getBoundingClientRect().width - 232) <= 1"); await delay(500);

  // -- Tab change: every tab cross-fades with a 0.985 scale on the gentle curve ---------------------------------------------
  const fade = async () => js(`(async () => {
    const m = await import('/static/js/app.js'); const seen = new Set();
    const watch = setInterval(() => document.getAnimations().forEach(a => { const p = a.effect?.pseudoElement; if (p && p.includes('kairos-tab')) seen.add(p + ':' + a.animationName + ':' + a.effect.getTiming().duration + ':' + getComputedStyle(document.documentElement, p).animationTimingFunction); }), 16);
    await m.switchTab('library'); await new Promise(r => setTimeout(r, 500)); clearInterval(watch); await m.switchTab('home'); await new Promise(r => setTimeout(r, 500));
    return [...seen]; })()`);
  const motion = await fade();
  assert.ok(motion.some(x => x.startsWith('::view-transition-old(kairos-tab):rd-tab-out:240') && x.includes('cubic-bezier(0.42, 0, 0.58, 1)')), `the old tab fades out and scales to .985 on the gentle curve: ${JSON.stringify(motion)}`);
  assert.ok(motion.some(x => x.startsWith('::view-transition-new(kairos-tab):rd-tab-in:240')), 'the new one fades in');
  assert.equal(await js("document.documentElement.classList.contains('tab-fade')"), false, 'and the transition ends cleanly');
  await reduced(true);
  const calmMotion = await fade();
  assert.ok(calmMotion.length > 0 && calmMotion.every(x => /rd-tab-fade-(in|out)|^::view-transition-group/.test(x)), `reduced motion: a plain fade, no scale: ${JSON.stringify(calmMotion)}`);
  await reduced(false);

  // -- Rounded corners, the sharp board reversed (David, 2026-11-16) --------------------------------------------------------------------
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))");
  await waitFor("!!document.querySelector('.palette-backdrop:not(.hidden) .palette-panel')");
  assert.deepEqual(await js("(() => { const g = s => getComputedStyle(document.querySelector(s)).borderTopLeftRadius; return [g('.palette-panel'), g('.palette-item')]; })()"), ['28px', '14px'], 'the palette is rounded: panel 28, items 14');
  await press('Escape'); await waitFor("!!document.querySelector('.palette-backdrop.hidden')");
  const css = f => fs.readFileSync(path.join(__dirname, '..', 'static', 'css', f), 'utf8');
  assert.ok(!/border-radius: 0/.test(css('redesign-sidebar.css')), 'redesign-sidebar.css keeps no sharp-corner rule');
  assert.ok(!css('redesign-overlays.css').includes('.palette-item) { border-radius: 0; }') && !css('redesign-overlays.css').includes('.rd-conversation-menu, .rd-conversation-menu-item, .palette-panel'), 'redesign-overlays.css: the popup list is rounded');
  assert.ok(!css('redesign-forge.css').includes('#view-content :not(kairos-mascot, kairos-mascot *, .model-mark, .model-mark *),'), 'redesign-forge.css: Forge is no longer square');
  assert.ok(css('redesign-overlays.css').includes('David reversed the sharp board on 2026-11-16') && css('redesign-forge.css').includes('David reversed the sharp board on 2026-11-16'), 'the reversal is dated in the stylesheets');

  // -- The conversations column turns its chevron and collapses on the snappy spring -------------------------------------------------------------
  await navigate('chat'); await delay(500);
  const col = await js("(() => { const s = getComputedStyle(document.getElementById('chat-sessions')), c = document.querySelector('#chat-history-toggle > svg:last-child'); return [s.transitionProperty.includes('width'), s.transitionDuration.split(',')[0].trim(), c && getComputedStyle(c).transitionDuration]; })()");
  assert.deepEqual(col, [true, '0.41s', '0.41s'], 'the conversations column and its chevron move on snappy');

  // -- Solid chrome: Settings > Appearance, saved, one attribute ---------------------------------------------------------------------------------------
  await navigate('home'); await delay(400);
  const glass = () => js(`(() => { const s = getComputedStyle(document.getElementById('sidebar')); return [document.documentElement.dataset.solidChrome, s.backdropFilter, s.backgroundColor]; })()`);
  const before = await glass(); assert.equal(before[0], 'off'); assert.match(before[1], /blur/);
  await js("document.querySelector('.sidebar-settings-btn').click()");
  await waitFor("!!document.querySelector('.settings-nav-item[data-section=appearance]')");
  await js("document.querySelector('.settings-nav-item[data-section=appearance]').click()");
  await waitFor("!!document.getElementById('appearance-solid-chrome')");
  assert.match(await js("document.getElementById('appearance-solid-chrome').closest('.set-row').textContent"), /Solid chrome.*No glass, for slower graphics/s);
  await js("document.getElementById('appearance-solid-chrome').click()");
  await waitFor("document.documentElement.dataset.solidChrome === 'on'");
  const solid = await glass(); assert.equal(solid[1], 'none', 'no backdrop blur'); assert.notEqual(solid[2], before[2], 'the glass tint becomes the solid surface colour');
  assert.equal(await js("JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith('jarvis:appearance:v1')))).solidChrome"), true, 'saved with the other appearance settings');
  assert.equal(await js("[...document.querySelectorAll('*')].filter(n => getComputedStyle(n).backdropFilter !== 'none').length"), 0, 'no element blurs its backdrop');
  await js("document.getElementById('app-switcher').click()"); await waitFor("!!document.querySelector('.rd-modepop.is-on')");
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-modepop')).backdropFilter"), 'none', 'menus are solid too');
  await capture('shell-solid-night'); await press('Escape'); await press('Escape');
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ solidChrome: false }))");
  await waitFor("document.documentElement.dataset.solidChrome === 'off'");
  assert.equal(await js("import('/static/js/appearance.js').then(m => m.getAppearance().solidChrome === false && true)"), true, 'off by default');
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await delay(300);

  // -- Fix pass (2026-11-17) ------------------------------------------------------------------------------------------------
  // Settings > Layout keeps a pin it cannot render: edited from Forge, Bots stays pinned.
  await js(shell.pickApp('forge')); await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')");
  await js("document.querySelector('.sidebar-settings-btn').click()");
  await waitFor("!!document.querySelector('.settings-nav-item[data-section=layout]')");
  await js("document.querySelector('.settings-nav-item[data-section=layout]').click()");
  await waitFor("!!document.querySelector('#layout-pins [data-id=notes] .layout-unpin')");
  assert.equal(await js("!document.querySelector('#layout-pins [data-id=botsHome]')"), true, 'Bots is not listed in Forge');
  await js("document.querySelector('#layout-pins [data-id=notes] .layout-unpin').click()");
  assert.equal(await js("import('/static/js/layout.js').then(m => m.getLayout().pinned.join())"), 'botsHome,library,calendar,email,tasks', 'the unseen Bots pin keeps its place');
  await press('Escape'); await delay(300);
  await js("import('/static/js/layout.js').then(m => m.resetSidebarLayout())");
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.dataset.view === 'home'");
  // Edit mode ends when the sidebar collapses.
  await js("document.querySelector('.rd-pins-edit').click()"); await waitFor("document.querySelector('.rd-pins').classList.contains('is-editing')");
  await js("document.getElementById('sidebar-toggle').click()"); await waitFor("!document.querySelector('.rd-pins').classList.contains('is-editing') && !document.querySelector('.rd-pin-x')");
  await js("document.getElementById('sidebar-toggle').click()"); await delay(700);
  // The history popout closes when the app changes.
  await js("document.querySelector('.rd-history-trigger').click()"); await waitFor("!!document.querySelector('#rd-history.is-on')");
  await js(shell.pickApp('forge')); await waitFor("!document.getElementById('rd-history')");
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.dataset.view === 'home'");
  await waitFor("document.activeElement?.id === 'app-switcher'");   // focus returns to the logo after picking an app
  // The Updates flyout opens upward from the card, with most of the window.
  await js("document.getElementById('rd-needs').click()"); await waitFor("!document.getElementById('rd-flyout').hidden");
  const fly = await js("(() => { const r = document.getElementById('rd-flyout').getBoundingClientRect(), c = document.getElementById('rd-needs').getBoundingClientRect(); return [Math.round(r.bottom), Math.round(c.bottom), Math.round(r.height)]; })()");
  assert.ok(Math.abs(fly[0] - fly[1]) <= 16 && fly[2] >= 200, `the flyout hangs up from the card: ${fly}`);
  await press('Escape'); await delay(200);
  // Sidebar text in Color and Liquid glass looks reads at 4.5:1 on the sidebar, and the sidebar is glass.
  // The Color sidebar shows 62% of its shade over the base colour, so contrast is measured against that composite (sampled the same way).
  const contrast = (look) => js(`(() => { const root = getComputedStyle(document.documentElement), P = s => s.match(/[0-9.]+/g).slice(0,3).map(Number), L = a => a.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((t,v,i)=>t+v*[.2126,.7152,.0722][i],0);
    const sb = P(root.getPropertyValue('--sidebar-bg')), base = P(root.getPropertyValue('--bg')), shown = ${look.mode === 'color'} ? sb.map((v, i) => .62 * v + .38 * base[i]) : sb, bg = L(shown);
    const r = n => { const x = L(P(getComputedStyle(n).color)); return (Math.max(bg,x)+.05)/(Math.min(bg,x)+.05); };
    return [r(document.querySelector('#sidebar .rd-primary .nav-item')), r(document.querySelector('#sidebar .nav-group-label')), r(document.querySelector('#sidebar .rd-chat-row')), getComputedStyle(document.getElementById('sidebar')).backdropFilter.includes('blur')]; })()`);
  for (const look of [{ mode: 'color', color: '#a08070' }, { mode: 'color', color: '#7f8fa0' }, { mode: 'color', color: '#c08060' }, { mode: 'color', color: '#6fa0a0' }, { mode: 'color', color: '#909090' }, { mode: 'glass' }]) {
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(look)}))`); await delay(600);
    const c = await contrast(look);
    assert.ok(c[0] >= 4.5 && c[1] >= 4.5 && c[2] >= 4.5 && c[3], `${JSON.stringify(look)}: sidebar ink ${c.slice(0, 3).map(n => n.toFixed(2))} on the sidebar as shown`);
    if (look.color === '#a08070') await capture('shell-color-sidebar');
  }
  // Liquid glass and Animated keep their own sidebar rules: the strength slider still moves the sidebar's alpha.
  const sideAlpha = () => js("+(getComputedStyle(document.getElementById('sidebar')).backgroundColor.match(/[0-9.]+/g)[3] ?? 1)");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'glass', glassStrength: 0 }))"); await delay(400);
  const weak = await sideAlpha();
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ glassStrength: 1 }))"); await delay(400);
  assert.ok(weak > await sideAlpha() + .2, 'Liquid glass strength still changes the sidebar');
  // Solid chrome in Liquid glass: every translucent panel is opaque.
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'glass', solidChrome: true }))"); await delay(500);
  // Solid chrome in Animated at the most see-through panel setting: still opaque.
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'animated', artPanels: 1, solidChrome: true }))"); await delay(700);
  assert.equal(await js("(() => { const m = getComputedStyle(document.querySelector('#sidebar')).backgroundColor.match(/[0-9.]+/g); const f = getComputedStyle(document.querySelector('.chat-input-bar, #rd-needs')).backgroundColor.match(/[0-9.]+/g); return (m[3] ?? 1) == 1 && (f[3] ?? 1) == 1; })()"), true, 'Animated with the most see-through panels: Solid chrome is opaque');
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'glass', artPanels: .6 }))"); await delay(400);
  // The pin cap drops pins whose tab is gone before a newly added one.
  // layout.js is plain logic; run it here with the few browser globals it touches.
  Object.assign(globalThis, { document: { dispatchEvent() {} }, CustomEvent: class {}, localStorage: { getItem: () => null, setItem() {} } });
  const layout = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', 'static', 'js', 'layout.js')).href);
  layout.initLayout('cap-check'); layout.setKnownTabs([...Array(17)].map((_, i) => ({ id: 'k' + i, label: 'k', svg: '' })));
  const l = layout.getLayout(); l.pinned = ['gone1', 'gone2', ...[...Array(17)].map((_, i) => 'k' + i), 'fresh']; layout.saveLayout(l);
  const cap = layout.getLayout().pinned;
  delete globalThis.document; delete globalThis.CustomEvent; delete globalThis.localStorage;
  assert.ok(cap.length === 18 && cap.includes('fresh') && !cap.includes('gone1') && !cap.includes('gone2'), 'over the cap, tabs that are gone go first, never the new pin: ' + cap);
  await js(shell.pickApp('forge')); await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')"); await delay(400);
  const opaque = await js(`(() => { const a = n => { const m = getComputedStyle(n).backgroundColor.match(/[0-9.]+/g); return m.length > 3 ? +m[3] : 1; };
    return ['#sidebar', '.forge-composer', '#rd-needs'].map(q => document.querySelector(q)).filter(Boolean).map(a); })()`);
  assert.ok(opaque.length >= 2 && opaque.every(x => x === 1), `Solid chrome in Liquid glass: opaque panels ${opaque}`);
  await js("document.getElementById('app-switcher').click()"); await waitFor("!!document.querySelector('.rd-modepop.is-on')");
  assert.equal(await js("(getComputedStyle(document.querySelector('.rd-modepop')).backgroundColor.match(/[0-9.]+/g)[3] ?? '1')"), '1', 'the menu is opaque');
  await capture('shell-solid-glass'); await press('Escape');
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night', solidChrome: false }))"); await delay(400);

  // -- Parchment: the same boards on the light look -----------------------------------------------------------------------------------------------------
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))"); await delay(600);
  await navigate('home'); await delay(500);
  await capture('shell-home-parchment');
  await js("document.getElementById('app-switcher').click()"); await waitFor("!!document.querySelector('.rd-modepop.is-on')"); await delay(700); await capture('shell-switcher-parchment');
  await press('Escape'); await waitFor(closed);
  await js("document.getElementById('rd-all-tabs-btn').click()"); await delay(800); await capture('shell-alltabs-parchment'); await press('Escape'); await delay(400);
  await js("document.querySelector('.rd-history-trigger').click()"); await delay(1200); await capture('shell-history-parchment'); await press('Escape'); await delay(500);
  await js("document.querySelector('.rd-pins-edit').click()"); await delay(400); await capture('shell-edit-parchment'); await js("document.querySelector('.rd-pins-edit').click()");
  await js("document.getElementById('sidebar-toggle').click()"); await delay(900); await capture('shell-rail-parchment');
  await js("document.getElementById('sidebar-toggle').click()"); await delay(700);
  await js(shell.pickApp('forge')); await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')"); await delay(600); await capture('shell-forge-parchment');
  assert.deepEqual(await js("(() => { const g = s => getComputedStyle(document.querySelector(s)).borderTopLeftRadius; return [g('.forge-hero-composer, .forge-composer')]; })()"), ['22px'], 'Forge\'s composer is rounded (group 22)');
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.dataset.view === 'home'");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))"); await delay(500);
};
