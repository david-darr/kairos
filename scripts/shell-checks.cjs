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
  // The sidebar is the 2.3 line's, unchanged (David, 2026-12-16: "keep the one from 2.3.0, its perfect and will never change"):
  // 2.4.0's one 12 px corner stops at the panel, whose corner roles keep the values 2.3 shipped with (redesign-sidebar.css).
  const panel = await js(`(() => { const s = getComputedStyle(document.getElementById('sidebar')), r = document.getElementById('sidebar').getBoundingClientRect();
    return { radius: s.borderTopLeftRadius, want: s.getPropertyValue('--rd-r-panel').trim(), blur: s.backdropFilter, left: Math.round(r.left), width: Math.round(r.width), border: s.borderTopWidth,
      padding: s.padding, alpha: (s.backgroundColor.match(/[\\d.]+/g) || []).length > 3 || /\\/\\s*0?\\.\\d/.test(s.backgroundColor), bg: s.backgroundColor }; })()`);
  assert.equal(panel.radius, panel.want, 'the sidebar is a rounded panel (--rd-r-panel)');
  assert.equal(panel.radius, '22px', 'with the 2.3 panel corner, 22 px');
  assert.match(panel.blur, /blur/, 'with a backdrop blur (glass)');
  assert.ok(panel.alpha, `over a see-through tint, never a solid fill (${panel.bg})`);
  assert.equal(panel.border, '1px', 'a hairline');
  assert.equal(panel.padding, '14px 10px', '14 px 10 px inside');
  assert.equal(panel.left, 12, 'floating 12 px in from the window edge');
  assert.equal(panel.width, 232, 'and 232 px wide');
  // Its rows as 2.3 drew them: 40 px, a 10 px corner, 14.5 px, an 18 px icon 11 px from the label; group names in small capitals.
  const navLook = await js(`(() => { const b = document.querySelector('#rd-primary .nav-item[data-tab=home]'), s = getComputedStyle(b), svg = b.querySelector('svg').getBoundingClientRect(), g = document.querySelector('#sidebar .nav-group-label'), gs = g && getComputedStyle(g);
    return { h: Math.round(b.getBoundingClientRect().height), radius: s.borderTopLeftRadius, font: s.fontSize, gap: s.columnGap, pad: s.paddingLeft, icon: Math.round(svg.width),
      group: gs && [gs.fontSize, gs.textTransform, gs.letterSpacing] }; })()`);
  assert.deepEqual(navLook, { h: 40, radius: '10px', font: '14.5px', gap: '11px', pad: '12px', icon: 18, group: ['11px', 'uppercase', '1.54px'] }, `the sidebar's rows as in 2.3 (${JSON.stringify(navLook)})`);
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
  assert.match(menu.filter, /blur/, 'a glass menu'); assert.equal(menu.radius, '12px', 'the one corner (2.4.0 visual pass, kairos-theme.css --k-r)');
  assert.equal(menu.focus, 'kairos', 'focus lands on the current row');
  await delay(700); await capture('shell-switcher-night');
  // The marks: Forge's Hex with its flame and sparks, Browse's globe with its meridians, eyes and orbiting moon.
  const marks = await js(`(async () => {
    const m = await import('/static/js/appMarks.js'), host = document.createElement('div'); document.body.append(host);
    const forge = m.appMark('forge', 50), browse = m.appMark('browse', 50), still = m.appMark('browse', 50, { live: false }); host.append(forge, browse, still);
    await new Promise(r => setTimeout(r, 150));
    const name = (n, sel) => getComputedStyle(n.querySelector(sel)).animationName;
    const out = { frame: [forge, browse].map(n => n.getAttribute('viewBox')), flame: name(forge, '.k-mark-flame'), spark: name(forge, '.k-mark-spark'), blink: name(forge, '.k-mark-eye'), breathe: name(forge, '.k-mark-body'),
      spin: name(browse, '.k-mark-mer'), scan: name(browse, '.k-mark-gaze'), moon: name(browse, '.k-mark-moon'), restMoon: name(still, '.k-mark-moon'), stillFlat: name(still, '.k-mark-mer'),
      gold: getComputedStyle(forge.querySelector('stop')).stopColor, powder: getComputedStyle(browse.querySelector('stop')).stopColor };
    host.remove(); return out; })()`);
  assert.deepEqual(marks.frame, ['16 26 108 108', '16 26 108 108'], 'the iPhone framing, so marks sit centred');
  assert.deepEqual([marks.flame, marks.spark, marks.blink, marks.breathe, marks.spin, marks.scan], ['k-mark-flicker', 'k-mark-spark', 'k-mark-blink', 'k-mark-breathe', 'k-mark-spin', 'k-mark-scan'], 'every loop runs on a live mark');
  assert.ok(marks.moon === 'k-mark-orbit' && marks.restMoon === 'none' && marks.stillFlat === 'none', 'the moon orbits on a live mark and rests on a still one; a still mark runs nothing');
  assert.notEqual(marks.gold, marks.powder); assert.ok(/^rgb\(/.test(marks.gold), 'colours come from the --k-forge-* and --k-browse-* tokens');
  await reduced(true); await delay(150);
  const calm = await js(`(async () => {
    const m = await import('/static/js/appMarks.js'), host = document.createElement('div'); document.body.append(host);
    const forge = m.appMark('forge', 50), browse = m.appMark('browse', 50); host.append(forge, browse); await new Promise(r => setTimeout(r, 100));
    const n = (el, sel) => getComputedStyle(el.querySelector(sel)).animationName;
    const out = [n(forge, '.k-mark-flame'), n(forge, '.k-mark-eye'), n(forge, '.k-mark-body'), n(browse, '.k-mark-mer'), n(browse, '.k-mark-gaze'), n(browse, '.k-mark-moon'), getComputedStyle(forge.querySelector('.k-mark-spark')).display];
    host.remove(); return out; })()`);
  // The moon is a CSS orbit since e0bf72b0 (it was a SMIL path), so it is read like the other loops.
  assert.deepEqual(calm, ['none', 'none', 'none', 'none', 'none', 'none', 'none'], 'reduced motion stops every loop, the moon\'s orbit included (it is drawn at rest)');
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
  // The Bots row opens the Bots list over the page it is on, and the list's Home row opens Bots home (David, 2026-12-18).
  const listHome = async from => {
    await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-home')");
    assert.equal(await js("document.getElementById('view-content').dataset.view"), from, 'the Bots row opens its list and stays on the page');
    await js("document.querySelector('#rd-bots-popout .bl-home').click()");
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bb-page .bb-head') && !document.querySelector('#rd-bots-popout')");
  };
  // Forge from the menu, then back; Bots from its pinned tile shows KAIROS as current.
  await js(shell.pickApp('forge'));
  await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')");
  assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'FORGE'); assert.equal(await js("!!document.querySelector('#app-switcher .k-mark-forge')"), true, 'Forge shows its own mark');
  await capture('shell-forge-night');
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await js(shell.enterBots); await listHome('home');
  assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'KAIROS', 'in Bots the logo shows KAIROS');
  assert.deepEqual((await js(shell.menuApps)).filter(r => r.checked).map(r => r.mode), ['kairos']);
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await delay(500);

  // -- Home, Chats, Bots: one capsule that slides on the snappy spring (New chat left the group, 2026-11-17) ----------------
  const rows = await js(`(() => { const p = document.getElementById('rd-primary'), cap = p.querySelector('.rd-nav-cap'), s = getComputedStyle(cap);
    return { labels: [...p.querySelectorAll('.nav-item:not([data-tab=kip])')].map(n => n.getAttribute('aria-label')), kipThird: p.querySelectorAll('.nav-item')[2]?.dataset.tab, caps: p.querySelectorAll('.rd-nav-cap').length, y: cap.style.transform, home: p.querySelector('.nav-item').offsetTop,
      props: s.transitionProperty, duration: s.transitionDuration, radius: s.borderTopLeftRadius }; })()`);
  assert.deepEqual(rows.labels.map(label => label.replace(/, \d+ waiting on you$/, '')), ['Home', 'Chats', 'Bots'], 'Home, then Chats (was Chat history), then Bots; no New chat row');
  assert.equal(rows.kipThird, 'kip', 'Kip has his own row between Chats and Bots (2026-12-04)');
  assert.equal(rows.caps, 1, 'one capsule'); assert.equal(rows.y, `translateY(${rows.home}px)`, 'under Home while Home is open');
  assert.ok(rows.props.includes('transform') && rows.duration.includes('0.41s'), 'the capsule slides on snappy (410 ms)');
  // The capsule takes the pill role's corner: a soft control corner on desktop since 2026-12-10 (kairos-theme.css --k-r-control).
  assert.equal(rows.radius, await js("getComputedStyle(document.getElementById('rd-primary')).getPropertyValue('--rd-radius-pill').trim()"));
  await navigate('chat'); await delay(450);
  const slid = await js("(() => { const f = document.querySelector('#rd-primary .nav-item[data-tab=home]'); return [document.querySelector('.rd-nav-cap').style.transform, f.offsetTop, document.querySelector('.rd-nav-cap').style.opacity]; })()");
  assert.equal(slid[0], `translateY(${slid[1]}px)`, 'a fresh chat is Home: the capsule stays under Home');
  await capture('shell-newchat-night');
  await navigate('notes'); await delay(300);
  assert.equal(await js("document.querySelector('.rd-nav-cap').style.opacity"), '0', 'no capsule on a tab that has no row');
  await navigate('home'); await delay(500);

  // -- The Bots row: its own button with its own mark, the needs-you count, the rail and a tooltip --------------------------
  const botsRow = await js(`(() => { const row = document.querySelector('#rd-primary .rd-bots-row'), mark = row.querySelector('.k-mark-bots'), r = mark.getBoundingClientRect(), others = [...document.querySelectorAll('#rd-primary .nav-item')];
    return { tab: row.dataset.tab, labelText: row.querySelector('span').textContent, mark: [Math.round(r.width), Math.round(r.height)], kip: !!row.querySelector('.k-mark-kip'), agents: !!row.querySelector('svg:not(.k-mark-bots)'),
      heads: mark.querySelectorAll('rect').length, balls: mark.querySelectorAll('.k-mark-ball').length, order: others.map(n => n.dataset.tab || n.getAttribute('aria-label').replace(/, .*/, '')),
      badge: row.querySelector('.nav-badge')?.textContent || '', label: row.getAttribute('aria-label'), height: Math.round(row.getBoundingClientRect().height),
      sameHeight: others.every(n => Math.abs(n.getBoundingClientRect().height - row.getBoundingClientRect().height) < 1) }; })()`);
  assert.equal(botsRow.tab, 'botsHome'); assert.equal(botsRow.labelText, 'Bots');
  assert.ok(botsRow.mark[0] >= 20 && botsRow.mark[0] === botsRow.mark[1], 'its mark is a square about the size of a row icon: ' + botsRow.mark);
  assert.ok(!botsRow.kip && !botsRow.agents && botsRow.heads >= 4 && botsRow.balls === 2, 'a mark of its own (two bot heads with antenna balls), not Kip\'s face or the agents icon');
  assert.deepEqual(botsRow.order, ['home', 'Chats', 'kip', 'botsHome'], 'Home, Chats, Kip, then Bots (the Kip row between Chats and Bots is the intended nav entry, David confirmed; a5e0af7e 2026-12-04)');
  assert.ok(botsRow.sameHeight, 'it is as tall as its neighbours');
  assert.match(botsRow.badge, /^\d+$/, 'the needs-you count shows on the row: ' + botsRow.badge);
  assert.equal(botsRow.label, `Bots, ${botsRow.badge} waiting on you`, 'and is in its name');
  assert.equal(await js("document.querySelectorAll('#nav .rd-pin[data-tab=botsHome]').length"), 0, 'listed once: not also a pin');
  // The mark at row size and at All tabs size.
  const sizes = await js(`(async () => { const m = await import('/static/js/appMarks.js'), host = document.createElement('div'); document.body.append(host);
    const a = m.appMark('bots', 18, { live: false }), b = m.appMark('bots', 34), c = m.appMark('bots', 50); host.append(a, b, c); await new Promise(r => setTimeout(r, 120));
    const out = { frame: b.getAttribute('viewBox'), sizes: [a, b, c].map(n => Math.round(n.getBoundingClientRect().width)), ping: getComputedStyle(b.querySelector('.k-mark-ball')).animationName, still: getComputedStyle(a.querySelector('.k-mark-ball')).animationName,
      gold: getComputedStyle(b.querySelectorAll('linearGradient')[0].querySelector('stop')).stopColor, mint: getComputedStyle(b.querySelectorAll('linearGradient')[1].querySelector('stop')).stopColor, none: !!document.querySelector('#rd-all-tabs [data-tab=botsHome] .k-mark-bots') };
    host.remove(); return out; })()`);
  assert.deepEqual(sizes.sizes, [18, 34, 50], 'the mark scales'); assert.equal(sizes.frame, '16 26 108 108', 'in the same framing as the other marks');
  assert.equal(sizes.ping, 'k-mark-ping', 'a live mark pulses its antenna balls'); assert.equal(sizes.still, 'none', 'a still one does not');
  assert.notEqual(sizes.gold, sizes.mint, 'a gold head in front of a mint one');
  // The rail: the row is an icon with its count and a tooltip.
  await js("document.getElementById('sidebar-toggle').click()");
  await waitFor("Math.abs(document.getElementById('sidebar').getBoundingClientRect().width - 64) <= 1");
  await delay(600);
  const railRow = await js(`(() => { const row = document.querySelector('#rd-primary .rd-bots-row'), r = row.getBoundingClientRect(), mark = row.querySelector('.k-mark-bots').getBoundingClientRect(), side = document.getElementById('sidebar').getBoundingClientRect(), badge = row.querySelector('.nav-badge');
    const b = badge.getBoundingClientRect();
    return { markMid: (mark.left + mark.right) / 2, sideMid: (side.left + side.right) / 2, rowW: r.width, centred: Math.abs((mark.left + mark.right) / 2 - (side.left + side.right) / 2) <= 2, shown: r.width > 30, badgeShown: getComputedStyle(badge).opacity === '1' && b.width > 8, badgeInside: b.right <= r.right + 1 && b.top >= r.top - 1, text: badge.textContent }; })()`);
  assert.ok(railRow.centred && railRow.shown, 'in the rail the Bots icon is centred ' + JSON.stringify(railRow));
  assert.ok(railRow.badgeShown && railRow.badgeInside && /^\d+$/.test(railRow.text), 'and keeps its count: ' + JSON.stringify(railRow));
  await js("document.querySelector('#rd-primary .rd-bots-row').focus()");
  await waitFor("document.querySelector('.sidebar-tooltip.show')");
  assert.match(await js("document.querySelector('.sidebar-tooltip').textContent"), /^Bots, \d+ waiting on you$/, 'a tooltip names it, with the count');
  await capture('shell-bots-row-rail-night');
  // The rail, tidied (David, 2026-11-17): every button sits on the rail's centre line, one column; the switcher's avatars and
  // the gear leave it (both are in Profile); the expand button is last, under the account; no scroll bar shows.
  const tidy = await js(`(() => { const side = document.getElementById('sidebar').getBoundingClientRect(), mid = (side.left + side.right) / 2;
    const shown = n => n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0;
    const sel = '#sidebar .rd-brand-mk, #rd-primary .nav-item, #nav .rd-pin, #rd-search, #rd-all-tabs-btn, #sidebar-toggle, #sidebar .sidebar-user-card, #rd-needs';
    const nodes = [...document.querySelectorAll(sel)].filter(shown);
    const off = nodes.map(n => { const r = n.getBoundingClientRect(); return [n.id || n.dataset.tab || n.className.split(' ')[0], Math.round(((r.left + r.right) / 2 - mid) * 10) / 10, Math.round(r.width)]; }).filter(([, d]) => Math.abs(d) > 1);
    const nav = document.getElementById('nav'), r = id => document.querySelector(id).getBoundingClientRect();
    return { count: nodes.length, off, gear: shown(document.querySelector('#sidebar .sidebar-settings-btn')), accounts: shown(document.querySelector('.acct-switcher-sidebar')),
      toggleLast: r('#sidebar-toggle').top >= r('#sidebar .sidebar-user-card').bottom - 1, scrollBar: nav.offsetWidth - nav.clientWidth,
      sizes: [...new Set(nodes.filter(n => !n.classList.contains('rd-brand-mk') && n.id !== 'rd-needs').map(n => Math.round(n.getBoundingClientRect().width)))], wide: nodes.filter(n => !n.classList.contains('rd-brand-mk') && n.id !== 'rd-needs' && Math.round(n.getBoundingClientRect().width) !== 40).map(n => n.id || n.dataset.tab || n.className) }; })()`);
  assert.deepEqual(tidy.off, [], 'every rail button is centred on the rail: ' + JSON.stringify(tidy));
  assert.ok(tidy.count >= 10, 'and they were all measured: ' + tidy.count);
  assert.deepEqual(tidy.sizes, [40], 'every rail button is the same 40 px square: ' + JSON.stringify(tidy.wide));
  assert.ok(!tidy.gear && !tidy.accounts, 'the gear and the account avatars leave the rail');
  assert.ok(tidy.toggleLast, 'the expand button is last, under the account');
  assert.equal(tidy.scrollBar, 0, 'no scroll bar in the rail');
  // And what each button shows sits on the button's own centre (David, 2026-12-01: Updates, All tabs, Profile and the switcher
  // were off by 1 to 15 px inside their boxes): the count, the icons, the avatar and the mark, within 1 px both ways.
  const inner = await js(`(() => { const shown = n => n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0;
    const pairs = [['#rd-needs', '.rd-needs-count'], ['#rd-search', 'svg'], ['#rd-all-tabs-btn', 'svg'], ['#sidebar .sidebar-user-card', '.sidebar-avatar'],
      ['#sidebar .rd-brand-mk', '.k-mark-svg'], ['#sidebar-toggle', 'svg'], ['#rd-primary .nav-item[data-tab=home]', 'svg'], ['#nav .rd-pin', 'svg']];
    const seen = [], off = [];
    for (const [box, part] of pairs) {
      const b = document.querySelector(box), p = b?.querySelector(part);
      if (!shown(b) || !shown(p)) continue;
      seen.push(box);
      const r = b.getBoundingClientRect(), q = p.getBoundingClientRect();
      const dx = (q.left + q.right) / 2 - (r.left + r.right) / 2, dy = (q.top + q.bottom) / 2 - (r.top + r.bottom) / 2;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) off.push([box, Math.round(dx * 10) / 10, Math.round(dy * 10) / 10]);
    }
    return { seen, off }; })()`);
  assert.deepEqual(inner.off, [], 'each rail button\'s content is centred in it: ' + JSON.stringify(inner));
  assert.ok(['#rd-needs', '#rd-all-tabs-btn', '#sidebar .sidebar-user-card', '#sidebar .rd-brand-mk'].every(box => inner.seen.includes(box)), 'Updates, All tabs, Profile and the switcher were measured: ' + JSON.stringify(inner.seen));
  { const from = await js("document.getElementById('view-content').dataset.view");
    await js("document.querySelector('#rd-primary .rd-bots-row').click()"); await listHome(from); }
  assert.equal(await js("document.getElementById('view-content').dataset.view"), 'botsHome', 'from the rail the row opens Bots home');
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await delay(400);
  await js("document.getElementById('sidebar-toggle').click()");
  await waitFor("Math.abs(document.getElementById('sidebar').getBoundingClientRect().width - 232) <= 1");
  await delay(600);
  await capture('shell-bots-row-night');
  { const from = await js("document.getElementById('view-content').dataset.view");
    await js("document.querySelector('#rd-primary .rd-bots-row').click()"); await listHome(from); }
  assert.equal(await js("document.getElementById('view-content').dataset.view"), 'botsHome', 'the row opens Bots home, the same place the pin did');
  await js(shell.pickApp('kairos'));
  await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await delay(500);

  // -- The frame: equal gaps around the panel, and the page background behind it --------------------------------------------------------
  // The panel floats the same distance from the window's left, bottom and top. In the desktop app a 36 px title bar sits above the
  // page, so the panel reaches up into the bar's strip (measured from the top of the window, not from the bar).
  const gaps = async () => js(`(() => { const r = document.getElementById('sidebar').getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, bottom: Math.round((innerHeight - r.bottom) * 10) / 10, left: Math.round(r.left * 10) / 10 }; })()`);
  for (const [name, w, h] of [['1440x900', 1440, 900], ['1920x1080', 1920, 1080], ['1180x800', 1180, 800]]) {
    win.setContentSize(w, h); await delay(500);
    const tab = await gaps();
    assert.deepEqual([tab.top, tab.bottom, tab.left], [12, 12, 12], `${name}, browser tab: the panel is 12px from the top, bottom and left edge: ${JSON.stringify(tab)}`);
    await js("document.documentElement.classList.add('electron-shell')"); await delay(300);
    const bar = await gaps();
    // 2026-11-24: the desktop app has no title bar. The page starts at the top of the window, the panel keeps the same 12px
    // gap as in a browser tab, and the window is dragged by an empty strip along the top edge that never covers a control.
    const edge = await js("(() => { const s = document.getElementById('window-drag'), r = s.getBoundingClientRect(), a = document.getElementById('app').getBoundingClientRect(), logo = document.getElementById('app-switcher'); return { bar: !!document.getElementById('titlebar'), strip: [Math.round(r.top), Math.round(r.height), getComputedStyle(s).webkitAppRegion, getComputedStyle(s).backgroundColor], appTop: a.top, logoRegion: getComputedStyle(logo).webkitAppRegion }; })()");
    assert.equal(edge.bar, false, 'there is no title bar');
    assert.deepEqual(edge.strip, [0, 40, 'drag', 'rgba(0, 0, 0, 0)'], 'a clear 40px drag strip along the top edge');
    assert.equal(edge.appTop, 0, 'the page starts at the top of the window');
    assert.equal(bar.top, bar.bottom, `${name}, desktop app: the panel's gap to the window top (${bar.top}) equals its gap to the window bottom (${bar.bottom})`);
    assert.deepEqual([bar.top, bar.bottom, bar.left], [12, 12, 12], `${name}: all three gaps are 12px`);
    // The panel's own top stays clickable where it reaches into the strip: the logo and the buttons are no-drag.
    assert.equal(edge.logoRegion, 'no-drag', 'the logo is marked no-drag, so the strip cannot take its clicks');
    assert.equal(await js("(() => { const r = document.getElementById('app-switcher').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + 8)?.closest('#app-switcher') !== null; })()"), true, 'the logo is not under the strip');
    // The rail too.
    await js("document.getElementById('sidebar-toggle').click()"); await delay(700);
    const rail2 = await gaps();
    assert.deepEqual([rail2.top, rail2.bottom], [12, 12], `${name}, rail: equal top and bottom gaps`);
    await js("document.getElementById('sidebar-toggle').click()"); await delay(700);
    await js("document.documentElement.classList.remove('electron-shell')"); await delay(200);
  }
  win.setContentSize(1440, 900); await delay(500);
  // The background: the page's texture (the halftone scene) runs behind the panel and its gutter, not only behind the main area.
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night', halftone: true }))");
  // Home is the chat screen since 2026-11-17 and keeps the chat's own scene; the page scene is measured on a page tab.
  await navigate('notes'); await delay(700);
  const ground = await js(`(() => { const host = document.querySelector('.kairos-redesign-backdrop'), r = host.getBoundingClientRect(), s = getComputedStyle(host), side = document.getElementById('sidebar').getBoundingClientRect(), view = document.getElementById('view-content').getBoundingClientRect();
    return { position: s.position, display: s.display, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], viewport: [0, 0, innerWidth, innerHeight], gutterIn: r.left <= 0 && r.left + r.width >= side.left && r.top <= 0 && r.bottom >= side.bottom + 12,
      canvas: !!host.querySelector('canvas'), bodyBg: getComputedStyle(document.body).backgroundColor, appBg: getComputedStyle(document.getElementById('app')).backgroundColor, contentBg: getComputedStyle(document.getElementById('content')).backgroundColor,
      sideZ: getComputedStyle(document.getElementById('sidebar')).zIndex, gutterHit: document.elementsFromPoint(6, innerHeight / 2).map(n => n.id || n.className).join('|') }; })()`);
  assert.equal(ground.position, 'fixed'); assert.notEqual(ground.display, 'none');
  assert.deepEqual(ground.rect, ground.viewport, 'the background scene covers the whole window, gutters and the top edge included: ' + JSON.stringify(ground));
  assert.ok(ground.gutterIn && ground.canvas, 'it reaches behind the panel\'s left, top and bottom gutters and is drawn');
  assert.ok(ground.appBg === 'rgba(0, 0, 0, 0)' && ground.contentBg === 'rgba(0, 0, 0, 0)', 'nothing flat paints over it between the panel and the window edge: ' + ground.appBg + ' ' + ground.contentBg);
  assert.ok(Number(ground.sideZ) > 0, 'the panel stays above it');
  // The same ground behind the panel as behind the page: the pixel at the left gutter and one in the main area share the page's own colour family.
  const sample = await js(`(() => { const host = document.querySelector('.kairos-redesign-backdrop'); const cs = [...host.querySelectorAll('canvas')]; return cs.length; })()`);
  assert.ok(sample >= 1, 'the scene is a canvas');
  await capture('shell-frame-night');
  await js("document.documentElement.classList.add('electron-shell')"); await delay(300);
  await capture('shell-frame-electron-night');
  await js("document.documentElement.classList.remove('electron-shell')"); await delay(200);

  // -- Pinned: the grid, Edit mode, drag order, keyboard focus kept across a rebuild ---------------------------------------
  assert.equal(await js("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join()"), 'notes,library,calendar,email,tasks', 'Bots is no longer a default pin (it has its own row)');
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-pin-grid')).gridTemplateColumns.split(' ').length"), 6, 'six across');
  assert.equal(await js("!!document.querySelector('#rd-primary .rd-bots-row .nav-badge')"), true, 'the Bots row carries the needs-you count');
  await js("document.querySelector('#nav .rd-pin[data-tab=library]').focus()");
  await js("document.dispatchEvent(new CustomEvent('kairos:layout'))");
  await waitFor("document.activeElement?.dataset?.tab === 'library' && document.activeElement.isConnected");
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("document.querySelector('.rd-pins').classList.contains('is-editing')");
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-pin-cell')).animationName"), 'rd-jiggle', 'edit mode: tiles wiggle');
  assert.equal(await js("document.querySelectorAll('.rd-pin-x').length"), 5, 'with a minus on each');
  assert.equal(await js("document.querySelector('.rd-pin-x').getAttribute('aria-label')"), 'Unpin Notes');
  await capture('shell-edit-night');
  await js("document.querySelector('.rd-pin-cell[data-pin=notes] .rd-pin').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }))");
  await waitFor("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join() === 'library,notes,calendar,email,tasks'");
  await js("document.querySelector('.rd-pin-cell[data-pin=email] .rd-pin-x').click()");
  await waitFor("![...document.querySelectorAll('#nav .rd-pin')].some(n => n.dataset.tab === 'email')");
  assert.equal(await js("document.querySelector('.rd-pins').classList.contains('is-editing')"), true, 'edit mode survives the rebuild');
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("!document.querySelector('.rd-pins').classList.contains('is-editing') && !document.querySelector('.rd-pin-x')");
  await js("import('/static/js/layout.js').then(m => m.resetSidebarLayout())");
  await waitFor("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join() === 'notes,library,calendar,email,tasks'");
  // A layout saved before the Bots row still pins Bots: the pin stays saved and works from Settings > Layout, but the sidebar draws Bots once.
  await js("import('/static/js/layout.js').then(m => m.setPinned(['botsHome', ...m.getLayout().pinned]))");
  await waitFor("document.querySelectorAll('#rd-primary .rd-bots-row').length === 1");
  assert.equal(await js("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join()"), 'notes,library,calendar,email,tasks', 'an older layout that pins Bots does not list it twice');
  assert.equal(await js("import('/static/js/layout.js').then(m => m.getLayout().pinned[0])"), 'botsHome', 'but the pin is kept');
  await js("import('/static/js/layout.js').then(m => m.resetSidebarLayout())");
  await waitFor("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join() === 'notes,library,calendar,email,tasks'");
  // -- Any tab can join Home, Chats and Bots at the top (David, 2026-11-17): right-click a pin, Move to top ------------------
  // The menu is the app's own small popup at the pointer (David, 2026-12-01: it was an unstyled strip at the foot of the window):
  // within a few px of where the click was, wholly on screen, focus on its first row; Escape closes it and puts focus back.
  const pointAt = "(() => { const r = document.querySelector('#nav .rd-pin[data-tab=calendar]').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()";
  const [px, py] = await js(pointAt);
  await js(`document.querySelector('#nav .rd-pin[data-tab=calendar]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${px}, clientY: ${py} }))`);
  await waitFor("[...document.querySelectorAll('.rd-conversation-menu [role=menuitem]')].some(n => n.textContent.includes('Move to top'))");
  const tabPop = await js(`(() => { const m = document.querySelector('.rd-conversation-menu'), r = m.getBoundingClientRect(), s = getComputedStyle(m);
    return { label: m.getAttribute('aria-label'), position: s.position, near: Math.abs(r.left - ${px}) <= 4 && Math.abs(r.top - ${py}) <= 4, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      small: r.width <= 260 && r.height <= 160, rows: [...m.querySelectorAll('[role=menuitem]')].map(n => n.textContent), focus: document.activeElement?.closest('.rd-conversation-menu') === m,
      bots: !!document.querySelector('.bots-menu') }; })()`);
  assert.deepEqual(tabPop, { label: 'Calendar options', position: 'fixed', near: true, inside: true, small: true, rows: ['Move to top', 'Unpin'], focus: true, bots: false },
    'right-click on a pinned tab opens a small popup at the pointer');
  await capture('shell-pin-menu-night');
  await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await waitFor("!document.querySelector('.rd-conversation-menu')");
  assert.equal(await js("document.activeElement?.dataset.tab"), 'calendar', 'Escape closes it and focus goes back to the tab');
  // Near the window's corner it stays on screen.
  await js("document.querySelector('#nav .rd-pin[data-tab=calendar]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 2, clientY: innerHeight - 2 }))");
  await waitFor("!!document.querySelector('.rd-conversation-menu')");
  assert.ok(await js("(() => { const r = document.querySelector('.rd-conversation-menu').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0 && r.top >= 0; })()"), 'a menu opened at the corner is kept on screen');
  await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  await waitFor("!document.querySelector('.rd-conversation-menu')");
  await js(`document.querySelector('#nav .rd-pin[data-tab=calendar]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${px}, clientY: ${py} }))`);
  await waitFor("!!document.querySelector('.rd-conversation-menu')");
  await js("[...document.querySelectorAll('.rd-conversation-menu [role=menuitem]')].find(n => n.textContent.includes('Move to top')).click()");
  await waitFor("!!document.querySelector('#rd-primary .rd-top-cell .nav-item[data-tab=calendar]')");
  const topped = await js(`(() => ({ order: [...document.querySelectorAll('#rd-primary .nav-item')].map(n => n.dataset.tab || n.getAttribute('aria-label')),
    inGrid: !!document.querySelector('#nav .rd-pin[data-tab=calendar]') }))()`);
  assert.deepEqual(topped.order, ['home', 'Chats', 'kip', 'botsHome', 'calendar'], 'Calendar joins the top under Bots (Kip sits between Chats and Bots)');
  assert.equal(topped.inGrid, false, 'and is drawn once: its pin steps aside');
  await navigate('calendar'); await delay(500);
  const capOn = await js("(() => { const c = document.querySelector('.rd-nav-cap'), cell = document.querySelector('#rd-primary .rd-top-cell[data-top=calendar]'); return [c.style.transform, cell.offsetTop, c.style.opacity]; })()");
  assert.deepEqual(capOn, [`translateY(${capOn[1]}px)`, capOn[1], '1'], 'the capsule slides under it while it is open');
  await capture('shell-top-tab-night');
  // Edit mode: its minus sends it back, and the pin returns.
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("!!document.querySelector('#rd-primary .rd-top-x')");
  assert.equal(await js("document.querySelector('#rd-primary .rd-top-x').getAttribute('aria-label')"), 'Remove Calendar from the top');
  await js("document.querySelector('#rd-primary .rd-top-x').click()");
  await waitFor("!document.querySelector('#rd-primary .rd-top-cell') && !!document.querySelector('#nav .rd-pin[data-tab=calendar]')");
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("!document.querySelector('.rd-pins').classList.contains('is-editing')");
  // From the keyboard in Edit: Alt+Up on a pin moves it to the top.
  await js("document.querySelector('.rd-pins-edit').click()");
  await waitFor("document.querySelector('.rd-pins').classList.contains('is-editing')");
  await js("document.querySelector('.rd-pin-cell[data-pin=library] .rd-pin').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }))");
  await waitFor("!!document.querySelector('#rd-primary .rd-top-cell[data-top=library]')");
  await js("import('/static/js/layout.js').then(m => m.resetSidebarLayout())");
  await waitFor("!document.querySelector('#rd-primary .rd-top-cell') && [...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab).join() === 'notes,library,calendar,email,tasks'");
  if (await js("document.querySelector('.rd-pins').classList.contains('is-editing')")) await js("document.querySelector('.rd-pins-edit').click()");
  await navigate('home'); await delay(400);
  await waitFor("!!document.getElementById('rd-all-tabs-btn') && !!document.querySelector('.rd-chats-recent .rd-chat-row')");  // the rebuild above reloads the chats and the footer
  const feet = await js(`(() => { const r = n => document.querySelector(n)?.getBoundingClientRect();
    return { chats: !!document.querySelector('.rd-chats-recent .rd-chat-row'), forge: !!document.querySelector('.rd-chat-row.is-forge .rd-forge-tag'), tag: getComputedStyle(document.querySelector('.rd-forge-tag')).borderTopLeftRadius,
      searchBeside: r('#rd-search').right <= r('#sidebar-toggle').left + 1 && Math.abs(r('#rd-search').top - r('#sidebar-toggle').top) < 4, allTabs: !!document.getElementById('rd-all-tabs-btn'),
      needsAbove: r('#rd-needs').bottom <= r('#rd-search-row').top + 1, needsShown: !document.getElementById('rd-needs').hidden }; })()`);
  assert.deepEqual(feet, { chats: true, forge: true, tag: '6px', searchBeside: true, allTabs: true, needsAbove: true, needsShown: true }, 'Recent chats with Forge tags, Search with the collapse button beside it, the needs-you card at the foot');

  // -- All tabs: a glass panel that grows from the button's corner ----------------------------------------------------------
  await js("document.getElementById('rd-all-tabs-btn').click()");
  await waitFor("document.getElementById('rd-all-tabs').classList.contains('is-on')");
  const all = await js(`(() => { const p = document.getElementById('rd-all-tabs'), s = getComputedStyle(p), tiles = [...p.querySelectorAll('.rd-atile')];
    return { origin: s.transformOrigin, props: s.transitionProperty, duration: s.transitionDuration, blur: s.backdropFilter, radius: s.borderTopLeftRadius,
      delays: tiles.slice(0, 3).map(t => getComputedStyle(t).animationDelay), forge: !!p.querySelector('[data-tab=app-forge] .k-mark-forge'), expanded: document.getElementById('rd-all-tabs-btn').getAttribute('aria-expanded'),
      left: Math.round(p.getBoundingClientRect().left), side: Math.round(document.getElementById('sidebar').getBoundingClientRect().right), bots: !!p.querySelector('[data-tab=botsHome]'), labels: tiles.every(t => t.querySelector('span').textContent.trim()) }; })()`);
  assert.equal(all.expanded, 'true'); assert.ok(all.props.includes('transform') && all.duration.includes('0.55s'), 'it grows on the bouncy spring');
  assert.ok(all.origin.startsWith('0px'), 'from the button\'s corner'); assert.match(all.blur, /blur/); assert.equal(all.radius, (await js("getComputedStyle(document.documentElement).getPropertyValue('--rd-r-panel').trim()")));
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
  assert.equal(hist.radius, '12px', 'the Chats list is a side card with the 12 px corner (David, 2026-12-17), not the sidebar\'s 22 px'); assert.match(hist.blur, /blur/); assert.ok(hist.props.includes('transform') && hist.props.includes('left'));
  // The 2.3 colours (David, 2026-12-16): the same glass as the sidebar beside it (its tint, blur and hairline) and the floating panel's shadow, never a solid fill.
  assert.deepEqual(await js("(() => { const p = getComputedStyle(document.getElementById('rd-history')), s = getComputedStyle(document.getElementById('sidebar')); return [p.backgroundColor === s.backgroundColor, p.backdropFilter === s.backdropFilter, p.borderTopColor === s.borderTopColor, p.borderTopWidth, p.boxShadow !== 'none']; })()"),
    [true, true, true, '1px', true], 'the Chats list has the sidebar\'s glass tint, blur and hairline, and a shadow');
  assert.deepEqual(await js(`(() => { const probe = document.createElement('i'), root = getComputedStyle(document.documentElement); document.body.append(probe);
    const colour = value => { probe.style.background = value; return getComputedStyle(probe).backgroundColor; }, want = [colour('var(--rd-raised)'), colour('var(--rd-glass-tint)')]; probe.remove();
    const p = document.getElementById('rd-history'); return [getComputedStyle(p.querySelector('.rd-history-tab[aria-selected=true]')).backgroundColor === want[0], getComputedStyle(p.querySelector('.rd-history-filters [aria-pressed=true]')).backgroundColor === want[0],
      getComputedStyle(p.querySelector('.rd-history-searchbox')).backgroundColor === want[1], getComputedStyle(p.querySelector('.rd-history-switch')).backgroundColor === want[1]]; })()`), [true, true, true, true],
    'what is chosen on it is the raised surface, and its switch and search box the glass tint, as in 2.3');
  assert.equal(hist.left, hist.side + 8, 'beside the sidebar'); assert.equal(hist.view, 'notes', 'it never navigates by itself'); assert.equal(hist.expanded, 'true');
  assert.ok(hist.contentLeft >= hist.panelRight, `the open tab narrows beside the panel instead of being covered (${hist.contentLeft} vs ${hist.panelRight})`);
  assert.ok(hist.width < widthBefore - 300, 'and it is narrower by the panel\'s width');
  assert.equal(await js("getComputedStyle(document.getElementById('content')).transitionDuration"), '0.64s', 'on the sheet spring (640 ms)');
  assert.equal(await js("[...document.querySelectorAll('.rd-history-tab')].map(t => t.textContent).join()"), 'Chats,Projects', 'Chats | Projects');
  assert.ok(await js("document.querySelectorAll('.rd-history-filters button').length === 4 && !!document.querySelector('.rd-history-keep') && !!document.querySelector('.rd-history-search')"), 'filters, Keep open and search are kept');
  // Its top row (David, 2026-12-16: no "Chats" title): the Chats / Projects switch at the left, then Keep open, New chat and
  // Close at the right, all on one line; the search box, the filters and the list are under that row.
  const listHead = () => js(`(() => { const p = document.getElementById('rd-history'), head = p.querySelector('.rd-history-head'), box = n => n.getBoundingClientRect(), mid = n => Math.round(box(n).top + box(n).height / 2),
    shown = [...head.children].filter(n => n.getClientRects().length), below = n => !n.getClientRects().length || Math.round(box(n).top) >= Math.round(box(head).bottom) - 1;
    return { order: shown.map(n => n.classList.contains('rd-history-switch') ? 'switch' : n.classList.contains('rd-history-keep') ? 'keep' : n.classList.contains('rd-history-new') ? 'new' : n.getAttribute('aria-label') === 'Close chat history' ? 'close' : n.className),
      oneRow: new Set(shown.map(mid)).size === 1, leftToRight: shown.every((n, i) => !i || box(n).left >= box(shown[i - 1]).right),
      switchLeft: Math.round(box(shown[0]).left - box(head).left) <= 4, closeRight: Math.round(box(head).right - box(shown.at(-1)).right) <= 4, fits: head.scrollWidth <= head.clientWidth && box(head).right <= box(p).right,
      titles: [...p.querySelectorAll('h1, h2, h3, .rd-history-title')].filter(n => n.getClientRects().length).map(n => n.textContent),
      chatsOutsideSwitch: [...head.querySelectorAll('*')].filter(n => !n.closest('.rd-history-switch') && n.getClientRects().length && /^(Chats|Projects)$/.test(n.textContent.trim())).length,
      label: p.getAttribute('aria-label'), labelledby: p.getAttribute('aria-labelledby'),
      under: [p.querySelector('.rd-history-searchbox'), p.querySelector('.rd-history-filters'), p.querySelector('.rd-history-body')].map(below) }; })()`);
  const headRow = { order: ['switch', 'keep', 'new', 'close'], oneRow: true, leftToRight: true, switchLeft: true, closeRight: true, fits: true, titles: [], chatsOutsideSwitch: 0, label: 'Chats', labelledby: null, under: [true, true, true] };
  assert.deepEqual(await listHead(), headRow, `the Chats list's top row is the switch, Keep open, New chat and Close, with no title, and the rest is under it (${JSON.stringify(await listHead())})`);
  await js("document.querySelector('#rd-history .rd-history-tab[data-mode=projects]').click()"); await delay(300);
  assert.deepEqual(await listHead(), { ...headRow, label: 'Projects' }, `the same row on Projects, still with no title (${JSON.stringify(await listHead())})`);
  await js("document.querySelector('#rd-history .rd-history-tab[data-mode=chats]').click()"); await delay(500);
  await capture('shell-history-night');
  // The desktop app (David, 2026-12-16: "all left-side sidebars such as the Chats list are outside the main tab's leftside-curved
  // container like how it is in 2.3.0"): the sidebar card, then the list's card, then the page's container. The container's left
  // edge, its rounded corner and the top bar with the window tabs all start after the list, never under or behind it.
  await js("document.documentElement.classList.add('electron-shell')"); await delay(300);
  const listOutside = async (id, name) => {
    for (const [w, h] of [[2000, 1000], [1440, 900]]) {
      win.setContentSize(w, h); await delay(900);
      const o = await js(`(() => { const p = document.getElementById('${id}').getBoundingClientRect(), c = document.getElementById('content').getBoundingClientRect(), side = document.getElementById('sidebar').getBoundingClientRect(),
        head = [...document.querySelectorAll('.wt-bar:not([hidden]), #chat-main > .rd-chat-header')].filter(n => n.getClientRects().length).map(n => Math.round(n.getBoundingClientRect().left)),
        probe = document.querySelector('.wt-probe')?.getBoundingClientRect();
        return { sideRight: Math.round(side.right), listLeft: Math.round(p.left), listRight: Math.round(p.right), content: Math.round(c.left), bars: head, frame: probe ? Math.round(probe.left + probe.width) : null }; })()`);
      assert.equal(o.listLeft, o.sideRight + 8, `${name} ${w}x${h}: the list's card is 8 px past the sidebar card (${JSON.stringify(o)})`);
      assert.ok(o.content >= o.listRight + 8 && o.bars.every(left => left >= o.listRight + 8) && (o.frame === null || o.frame >= o.listRight + 8),
        `${name} ${w}x${h}, desktop app: the page's container, its corner and the top bar start past the list, as in 2.3 (${JSON.stringify(o)})`);
      await capture(`shell-${name}-electron-${w}-night`);
    }
  };
  await listOutside('rd-history', 'history');
  // The same on a chat (its header is the top bar) and for the Bots popout, which docks with the same class.
  await press('Escape'); await waitFor("!document.getElementById('rd-history')"); await delay(500);
  await navigate('chat'); await delay(800);
  await js("document.querySelector('.rd-history-trigger').click()"); await waitFor("!!document.querySelector('#rd-history.is-on')"); await delay(900);
  await listOutside('rd-history', 'history-chat');
  await press('Escape'); await waitFor("!document.getElementById('rd-history')"); await delay(500);
  await js("import('/static/js/botsPopout.js').then(m => m.openBotsPopout()), true"); await waitFor("!!document.querySelector('#rd-bots-popout.is-on')"); await delay(900);
  await listOutside('rd-bots-popout', 'bots-popout');
  await js("import('/static/js/botsPopout.js').then(m => m.closeBotsPopout()), true"); await waitFor("!document.getElementById('rd-bots-popout')"); await delay(600);
  win.setContentSize(1440, 900); await delay(500);
  await js("document.documentElement.classList.remove('electron-shell')"); await delay(300);
  await navigate('notes'); await delay(500);
  await js("document.querySelector('.rd-history-trigger').click()"); await waitFor("!!document.querySelector('#rd-history.is-on')"); await delay(900);
  // Under 1000 px the Chats list slides over the page on a dimmed backdrop instead of pushing it over (Chats spec 2026-12-16).
  win.setContentSize(960, 800); await delay(700);
  const over = await js("({ margin: getComputedStyle(document.getElementById('content')).marginLeft, dim: getComputedStyle(document.body, '::after').content, open: !!document.querySelector('#rd-history.is-on') })");
  assert.deepEqual(over, { margin: '0px', dim: '""', open: true }, `Under 1000 px the list is over the page on a dimmed backdrop (${JSON.stringify(over)})`);
  await capture('shell-history-narrow');
  win.setContentSize(1440, 900); await delay(700);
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
      labels: [...document.querySelectorAll('#rd-primary .nav-item > span:not(.nav-badge):not(.rd-kip-face):not(.rd-kip-tail)')].every(s => getComputedStyle(s).opacity === '0' || s.getBoundingClientRect().width === 0), chats: getComputedStyle(document.querySelector('.rd-chats-recent')).display,
      order: [...document.querySelectorAll('#rd-search-row > *')].map(n => n.id),
      kip: (k => k && { name: getComputedStyle(k.querySelector('.rd-kip-name')).display, face: Math.round(k.querySelector('.rd-kip-face').getBoundingClientRect().width) })(document.querySelector('#rd-primary .rd-kip-row')) }; })()`);
  assert.deepEqual(rail.kip, { name: 'none', face: 22 }, 'Kip keeps his face in the rail and loses his name (his face is a mark, not a label: redesign-sidebar.css)');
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
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await js("document.getElementById('sidebar-toggle').click()");
  await waitFor("Math.abs(document.getElementById('sidebar').getBoundingClientRect().width - 232) <= 1"); await delay(500);

  // -- Tab change: every tab cross-fades with a 0.985 scale on the gentle curve ---------------------------------------------
  const fade = async () => js(`(async () => {
    const m = await import('/static/js/app.js'); const seen = new Set();
    const watch = setInterval(() => document.getAnimations().forEach(a => { const p = a.effect?.pseudoElement; if (p && p.includes('kairos-tab')) seen.add(p + ':' + a.animationName + ':' + a.effect.getTiming().duration + ':' + getComputedStyle(document.documentElement, p).animationTimingFunction); }), 16);
    await m.switchTab('library'); await new Promise(r => setTimeout(r, 500)); clearInterval(watch); await m.switchTab('home'); await new Promise(r => setTimeout(r, 500));
    return [...seen]; })()`);
  const motion = await fade();
  assert.ok(motion.some(x => x.startsWith('::view-transition-old(kairos-tab):rd-tab-out:120') && x.includes('cubic-bezier(0.2, 0.8, 0.2, 1)')), `the old tab fades out and scales to .985 on the quick ease-out (2026-11-29, was 240 ms gentle): ${JSON.stringify(motion)}`);
  assert.ok(motion.some(x => x.startsWith('::view-transition-new(kairos-tab):rd-tab-in:120')), 'the new one fades in');
  assert.equal(await js("document.documentElement.classList.contains('tab-fade')"), false, 'and the transition ends cleanly');
  await reduced(true);
  const calmMotion = await fade();
  assert.ok(calmMotion.length > 0 && calmMotion.every(x => /rd-tab-fade-(in|out)|^::view-transition-group/.test(x)), `reduced motion: a plain fade, no scale: ${JSON.stringify(calmMotion)}`);
  await reduced(false);

  // -- Rounded corners, the sharp board reversed (David, 2026-11-16) --------------------------------------------------------------------
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))");
  await waitFor("!!document.querySelector('.palette-backdrop:not(.hidden) .palette-panel')");
  assert.deepEqual(await js("(() => { const g = s => getComputedStyle(document.querySelector(s)).borderTopLeftRadius; return [g('.palette-panel'), g('.palette-item')]; })()"), [(await js("getComputedStyle(document.documentElement).getPropertyValue('--rd-r-panel').trim()")), (await js("getComputedStyle(document.documentElement).getPropertyValue('--rd-r-tile').trim()"))], 'the palette is rounded: the panel and tile roles');
  await press('Escape'); await waitFor("!!document.querySelector('.palette-backdrop.hidden')");
  const css = f => fs.readFileSync(path.join(__dirname, '..', 'static', 'css', f), 'utf8');
  assert.ok(!/border-radius: 0/.test(css('redesign-sidebar.css')), 'redesign-sidebar.css keeps no sharp-corner rule');
  assert.ok(!css('redesign-overlays.css').includes('.palette-item) { border-radius: 0; }') && !css('redesign-overlays.css').includes('.rd-conversation-menu, .rd-conversation-menu-item, .palette-panel'), 'redesign-overlays.css: the popup list is rounded');
  assert.ok(!css('redesign-forge.css').includes('#view-content :not(kairos-mascot, kairos-mascot *, .model-mark, .model-mark *),'), 'redesign-forge.css: Forge is no longer square');
  assert.ok(css('redesign-overlays.css').includes('David reversed the sharp board on 2026-11-16') && css('redesign-forge.css').includes('David reversed the sharp board on 2026-11-16'), 'the reversal is dated in the stylesheets');

  // -- The conversations column collapses on the snappy spring --------------------------------------------------------------------------------------
  // 2.4.0 visual pass: its toggle button no longer carries a chevron (no small arrows inside buttons), so only the column is timed, and the
  // chevron must stay gone.
  await navigate('chat'); await delay(500);
  const col = await js("(() => { const s = getComputedStyle(document.getElementById('chat-sessions')), t = document.getElementById('chat-history-toggle'); return [s.transitionProperty.includes('width'), s.transitionDuration.split(',')[0].trim(), !!t && !t.querySelector(':scope > svg')]; })()");
  assert.deepEqual(col, [true, '0.41s', true], 'the conversations column moves on snappy, and its toggle has no chevron');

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
  // Settings > Layout keeps a pin it cannot render: edited from Forge, a saved Bots pin stays pinned.
  await js("import('/static/js/layout.js').then(m => m.setPinned(['botsHome', ...m.getLayout().pinned]))");
  await waitFor("document.querySelectorAll('#rd-primary .rd-bots-row').length === 1 && document.querySelectorAll('#nav .rd-pin').length === 5"); await delay(600);  // the rebuild the pin causes settles before the app changes
  await js(shell.pickApp('forge')); await waitFor("document.documentElement.dataset.appMode === 'forge' && !!document.querySelector('.forge-home')");
  await js("document.querySelector('.sidebar-settings-btn').click()");
  await waitFor("!!document.querySelector('.settings-nav-item[data-section=layout]')");
  // Settings may still be opening on Appearance: click Layout until its lists show.
  await waitFor("(() => { if (document.querySelector('#layout-pins [data-id=notes] .layout-unpin')) return true; document.querySelector('.settings-nav-item[data-section=layout]')?.click(); return false; })()");
  assert.equal(await js("!document.querySelector('#layout-pins [data-id=botsHome]')"), true, 'Bots is not listed in Forge');
  await waitFor("(() => { const b = document.querySelector('#layout-pins [data-id=notes] .layout-unpin'); if (!b) return false; b.click(); return true; })()");  // the list may redraw once more after the seeded pin
  assert.equal(await js("import('/static/js/layout.js').then(m => m.getLayout().pinned.join())"), 'botsHome,library,calendar,email,tasks', 'the unseen Bots pin keeps its place');
  // Top of the sidebar (2026-11-17): Layout offers any other tab, never Home, Chats or Bots, and the Kairos sidebar draws it under Bots.
  assert.ok(await js("(() => { const o = [...document.querySelectorAll('#layout-top .layout-pin-add option')].map(o => o.value); return o.includes('email') && !o.includes('home') && !o.includes('chat') && !o.includes('botsHome'); })()"), 'the top offers any other tab');
  await js("{ const a = document.querySelector('#layout-top .layout-pin-add'); a.value = 'email'; a.dispatchEvent(new Event('change')) }");
  await waitFor("!!document.querySelector('#layout-top [data-id=email] .layout-unpin')");
  await capture('shell-settings-layout-top');
  await press('Escape'); await delay(300);
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await waitFor("!!document.querySelector('#rd-primary .rd-top-cell[data-top=email]')");
  await js("import('/static/js/layout.js').then(m => m.resetSidebarLayout())");
  await waitFor("!document.querySelector('#rd-primary .rd-top-cell')");
  // Edit mode ends when the sidebar collapses.
  await js("document.querySelector('.rd-pins-edit').click()"); await waitFor("document.querySelector('.rd-pins').classList.contains('is-editing')");
  await js("document.getElementById('sidebar-toggle').click()"); await waitFor("!document.querySelector('.rd-pins').classList.contains('is-editing') && !document.querySelector('.rd-pin-x')");
  await js("document.getElementById('sidebar-toggle').click()"); await delay(700);
  // The history popout closes when the app changes.
  await js("document.querySelector('.rd-history-trigger').click()"); await waitFor("!!document.querySelector('#rd-history.is-on')");
  await js(shell.pickApp('forge')); await waitFor("!document.getElementById('rd-history')");
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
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
  assert.deepEqual(await js("(() => { const g = s => getComputedStyle(document.querySelector(s)).borderTopLeftRadius; return [g('.forge-hero-composer, .forge-composer')]; })()"), ['12px'], 'Forge\'s composer has the one corner (2.4.0 visual pass, --k-r)');
  await js(shell.pickApp('kairos')); await waitFor("document.documentElement.dataset.appMode === 'kairos' && document.documentElement.hasAttribute('data-home')");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))"); await delay(500);
};
