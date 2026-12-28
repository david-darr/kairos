// The desktop top bar (2026-12-09, the top bar mock's variant A) and the Makes document tabs: ui-smoke.cjs --top-bar-only, and part 1 of
// the full run. The window's top band (--top-bar-h, 40 px) is one bar beside the sidebar card holding a chat's header controls; the side panel starts
// below it; the band's blur runs the whole window width; the window is dragged by the band (not by the card on Windows).
// TOP_BAR_SHOTS=<folder> also saves the review pictures (Night and Light, sidebar open and collapsed, Makes with three and four tabs).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const run = async ({ js, win, waitFor, delay, navigate }) => {
  const folder = process.env.TOP_BAR_SHOTS || '';
  if (folder) fs.mkdirSync(folder, { recursive: true });
  const shot = async name => {
    if (!folder) return;
    await delay(400);
    const image = await win.webContents.capturePage();
    const { width, height } = image.getSize();
    fs.writeFileSync(path.join(folder, name + '.png'), image.toPNG());
    fs.writeFileSync(path.join(folder, name + '-top-strip.png'), image.crop({ x: 0, y: 0, width, height: Math.round(height * 60 / 900) }).toPNG());
  };
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)}, solidChrome: false }))`);
  const collapse = async want => {
    await js(`(() => { const is = document.documentElement.classList.contains('sidebar-collapsed'); if (${want} !== is) document.getElementById('sidebar-toggle').click(); return true; })()`);
    await delay(800);
  };
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' });
    await waitFor("document.querySelectorAll('#chat-messages .msg').length > 0 && document.querySelector('.rd-chat-header .chat-pane-toolbar')");
    await delay(300);
  };
  const scrollChat = async () => { await js("document.querySelector('#chat-messages').scrollTop = 200; true"); await delay(350); };
  const openMakes = names => js(`import('/static/js/chatContent.js').then(async m => { m.closeArtifact(); for (const n of ${JSON.stringify(names)}) await m.openArtifact('s1', '/generated-files/012345abcdef_' + n, n, null); return true; })`);
  const hideMakes = () => js("import('/static/js/chatContent.js').then(m => { m.closeArtifact(); return true; })");

  // The band along the top of a captured page (David, 2026-12-09: the top must blend across the whole window, behind the sidebar card's
  // gutter too, with no colour step anywhere). Rows above the card's top (y 2 and 8) from the left edge to the right edge, and columns
  // down the top 60 px where nothing sits (a row at y 20 too, between what is drawn there): the gutter left of the card, the gap between the chat and the panel, and the space above
  // the panel. Neighbouring samples never jump; the page's own backdrop is a gentle gradient, so a small step is allowed.
  const bandIsOneColour = async label => {
    const image = await win.webContents.capturePage();
    const { width } = image.getSize();
    const scale = width / await js('innerWidth');
    const bitmap = image.toBitmap();
    const pixel = (x, y) => { const i = (Math.round(y * scale) * width + Math.round(x * scale)) * 4; return [bitmap[i + 2], bitmap[i + 1], bitmap[i]]; };
    const cssWidth = Math.floor(width / scale);
    const gap = await js("(() => { const m = document.getElementById('chat-main').getBoundingClientRect(), p = document.querySelector('.chat-layout > .chat-side-panel:not([hidden])')?.getBoundingClientRect(); return p ? [Math.round((m.right + p.left) / 2), Math.round((p.left + p.right) / 2), Math.floor(p.top) - 1] : null; })()");
    // What is drawn on the band (the bar's buttons and name, the sidebar card) is skipped: the rows read the band itself between them.
    const drawn = await js("[...document.querySelectorAll('#chat-main > .rd-chat-header > :not(.top-blur-layer), #sidebar')].filter(n => n.getClientRects().length).map(n => { const r = n.getBoundingClientRect(); return [r.left - 3, r.top - 3, r.right + 3, r.bottom + 3]; })");
    const free = (x, y) => !drawn.some(([l, t, r, btm]) => x >= l && x <= r && y >= t && y <= btm);
    const lines = [];
    for (const y of [2, 8, 20]) { const points = []; for (let x = 0; x < cssWidth; x += 8) if (free(x, y)) points.push([x, y]); lines.push([`row y ${y}`, points]); }
    const column = (name, x, bottom) => { const points = []; for (let y = 0; y <= bottom; y += 4) if (free(x, y)) points.push([x, y]); lines.push([name, points]); };
    column('gutter left of the card', 5, 60);
    if (gap) { column('gap between chat and panel', gap[0], 60); column('above the panel', gap[1], gap[2]); }
    for (const [name, points] of lines) {
      let worst = 0, at = null, prev = pixel(...points[0]);
      for (const point of points.slice(1)) {
        const cur = pixel(...point);
        const step = Math.max(...cur.map((v, i) => Math.abs(v - prev[i])));
        if (step > worst) { worst = step; at = point; }
        prev = cur;
      }
      assert.ok(worst <= 6, `${label}: the top of the window is one colour along the ${name} (largest step ${worst} at ${JSON.stringify(at)})`);
    }
  };

  win.setContentSize(1600, 900); await delay(500);
  await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); localStorage.setItem('kairos:chat-rail', 'closed'); true");
  await look('night'); await collapse(false);
  await openChat();

  // The bar's height, from its token (style.css --top-bar-h, a max() the variable itself does not resolve): 40 px (46 for a
  // while in December 2026, undone at David's word).
  const barH = () => js("(d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i'))");
  const BAR = await barH();
  assert.equal(BAR, 40, 'The bar token is 40 px');
  // 1. The drag layer comes first, is the bar's height and drags; the sidebar card does not (Windows).
  const shell = await js(`(() => {
    const drag = document.getElementById('window-drag'), s = getComputedStyle(drag), r = drag.getBoundingClientRect();
    return { first: !!(drag.compareDocumentPosition(document.getElementById('app')) & Node.DOCUMENT_POSITION_FOLLOWING), before: [...document.body.children].slice(0, [...document.body.children].indexOf(drag)).map(n => n.tagName + '.' + n.className), region: s.webkitAppRegion, top: r.top, height: r.height, width: r.width,
      card: getComputedStyle(document.getElementById('sidebar')).webkitAppRegion,
      innerWidth };
  })()`);
  assert.equal(shell.first, true, 'The drag layer comes before the app in the page');
  assert.ok(shell.before.every(t => !/^(BUTTON|A|INPUT)/.test(t)), 'Nothing you press comes before the drag layer: ' + shell.before.join(', '));
  assert.deepEqual([shell.region, shell.top, shell.height, shell.width], ['drag', 0, BAR, shell.innerWidth], `The drag layer is the ${BAR} px band across the window`);
  assert.equal(shell.card, 'no-drag', 'The sidebar card is not a handle in the Windows app');

  // 2. The chat header is the bar (BAR px), from the card's right edge to the window's, the window buttons' room kept at its right.
  const bar = () => js(`(() => {
    const head = document.querySelector('#chat-main > .chat-mobile-header'), r = head.getBoundingClientRect(), card = document.getElementById('sidebar').getBoundingClientRect();
    const box = n => { const b = n?.getBoundingClientRect(); return b && b.width ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null; };
    const pad = parseFloat(getComputedStyle(head).paddingRight);
    const controls = [...head.querySelectorAll('button, [role=button], a[href]')].filter(n => n.getClientRects().length && n.offsetParent && !n.closest('.overflow-menu'));
    return { left: r.left, right: r.right, top: r.top, height: r.height, cardRight: card.right, position: getComputedStyle(head).position, padRight: pad, innerWidth,
      toggle: box(head.querySelector('#chat-history-toggle')), title: box(head.querySelector('.rd-chat-title')),
      more: box(head.querySelector('.chat-phone-tools > button')), tools: box(head.querySelector('.chat-pane-toolbar')),
      drags: controls.filter(n => getComputedStyle(n).webkitAppRegion !== 'no-drag').map(n => n.className || n.ariaLabel),
      outside: controls.map(box).filter(c => c && (c.top < 0 || c.bottom > r.bottom + 0.5 || c.right > innerWidth - pad + 0.5)).length,
      chatHeadH: getComputedStyle(document.getElementById('chat-main')).getPropertyValue('--chat-head-h').trim(),
      layer: box(head.querySelector('.top-blur-layer')),
      // The window tabs' strip (windowTabStrip.js) also lives in the lead, between the list and the name; it has its own checks.
      lead: [...(head.querySelector(':scope > .rd-bar-lead')?.children || [])].filter(n => !n.classList.contains('wt-strip')).map(n => n.id || n.className.split(' ').find(c => /^(rd-chat-title|chat-phone-tools)$/.test(c)) || n.className),
      leadDisplay: getComputedStyle(head.querySelector(':scope > .rd-bar-lead') || head).display };
  })()`);
  let b = await bar();
  assert.deepEqual([b.lead, b.leadDisplay], [['chat-history-toggle', 'rd-chat-title', 'chat-phone-tools'], 'flex'], "The bar's left area is one flex region (.rd-bar-lead) holding the chat list, the name and the ...");
  assert.equal(b.position, 'fixed', 'The chat header is fixed to the top band');
  assert.deepEqual([b.top, b.height, Math.round(b.left), b.right], [0, BAR, Math.round(b.cardRight), b.innerWidth], `The bar runs from the card to the window edge, ${BAR} px tall`);
  assert.ok(b.padRight >= 148, 'The bar keeps the window buttons width clear (' + b.padRight + ')');
  assert.ok(b.toggle && b.title && b.more && b.tools, 'The chat list button, the name, the "..." and the pane buttons are in the bar');
  assert.ok(b.toggle.right <= b.title.left && b.title.right <= b.more.left && b.more.right < b.tools.left, 'Left: chat list, name, "..."; right: the pane buttons');
  assert.ok(b.tools.left > b.innerWidth / 2, 'The pane buttons sit at the bar\'s right end');
  assert.deepEqual(b.drags, [], 'Every control in the bar is no-drag');
  assert.equal(b.outside, 0, 'No bar control leaves the band or reaches under the window buttons');
  assert.equal(b.chatHeadH, `${BAR}px`, `The transcript keeps the bar's ${BAR} px before its first message`);
  assert.deepEqual([b.layer.left, b.layer.right, b.layer.top, b.layer.bottom], [0, b.innerWidth, 0, BAR + 12], 'The band\'s blur spans the whole window width (the bar and a 12 px feather)');

  // 2b. Arriving in a chat: the bar is where it belongs from its first frame. Every page change animates the new page in (style.css
  // view-in); a transform there would make the page the fixed bar's frame and draw the bar a sidebar's width to the right for the
  // length of the animation. Measured every frame for 700 ms after leaving another page for a chat.
  await navigate('calendar'); await delay(500);
  await js(`(() => { window.__barFrames = []; const t0 = performance.now(); const tick = () => {
    const head = document.querySelector('#chat-main > .chat-mobile-header.rd-chat-header'), card = document.getElementById('sidebar').getBoundingClientRect();
    if (head) { const r = head.getBoundingClientRect(); window.__barFrames.push([Math.round(performance.now() - t0), Math.round(r.left - card.right), Math.round(r.top), getComputedStyle(document.getElementById('view-content')).transform]); }
    if (performance.now() - t0 < 1500) requestAnimationFrame(tick); }; requestAnimationFrame(tick); return true; })()`);
  await openChat(); await delay(900);
  const frames = await js('window.__barFrames');
  const off = frames.filter(([, dx, dy]) => Math.abs(dx) > 1 || Math.abs(dy) > 1);
  assert.ok(frames.length > 3, 'The bar was measured while the chat arrived: ' + frames.length + ' frames');
  assert.deepEqual(off, [], `The bar sits at the card's edge and the window's top in every frame as a chat arrives (${frames.length} frames)`);

  // 3. The "..." holds the chat's overflow items and opens below the name, inside the window, no-drag, above the panel's column.
  await openMakes(['project-brief.md']); await delay(700);
  await js("document.querySelector('.rd-chat-header .chat-phone-tools > button').click(); true"); await delay(300);
  const menu = await js(`(() => {
    const m = document.querySelector('.rd-chat-header .chat-phone-tools .overflow-menu'), r = m.getBoundingClientRect(), t = document.querySelector('.rd-chat-header .rd-chat-title').getBoundingClientRect();
    const items = [...m.querySelectorAll('button')].filter(n => n.getClientRects().length);
    return { open: !m.classList.contains('hidden'), left: r.left, right: r.right, top: r.top, bottom: r.bottom, titleLeft: t.left, innerWidth, innerHeight,
      labels: items.map(n => n.textContent.trim()), drags: items.filter(n => getComputedStyle(n).webkitAppRegion !== 'no-drag').length,
      menuRegion: getComputedStyle(m).webkitAppRegion, onTop: items.every(n => { const q = n.getBoundingClientRect(); return document.elementFromPoint(q.left + 8, q.top + q.height / 2)?.closest('.overflow-menu') === m; }) };
  })()`);
  assert.equal(menu.open, true, 'The "..." opens the chat tools menu');
  assert.ok(menu.labels.some(t => /New chat/.test(t)) && menu.labels.some(t => /Files in this chat/.test(t)), 'The menu keeps the chat\'s overflow items: ' + menu.labels.join(', '));
  assert.ok(menu.top >= 36 && menu.left >= menu.titleLeft - 40 && menu.right <= menu.innerWidth && menu.bottom <= menu.innerHeight, 'The menu opens below the name, inside the window');
  assert.equal(menu.menuRegion, 'no-drag', 'The menu is no-drag'); assert.equal(menu.drags, 0, 'Its items are no-drag');
  assert.equal(menu.onTop, true, 'Every menu item is on top (nothing covers it)');
  await js("document.querySelector('.rd-chat-header .chat-phone-tools > button').click(); true"); await delay(250);

  // 4. Makes open: the side panel starts below the bar with a 12 px gap; the bar keeps its controls; the band stays one colour.
  await openMakes(['project-brief.md', 'budget.xlsx', 'brief.docx']); await delay(900);
  const panelTop = await js("document.querySelector('.chat-layout > .chat-side-panel').getBoundingClientRect().top");
  assert.equal(panelTop, BAR + 12, `The side panel starts below the bar (${BAR} + 12)`);
  b = await bar();
  assert.equal(b.outside, 0, 'With the panel open no bar control reaches under the window buttons');
  await scrollChat();
  await bandIsOneColour('Night, sidebar open, Makes open');

  // 5. The sidebar collapses: the bar's left edge follows the card.
  await collapse(true);
  b = await bar();
  assert.ok(Math.abs(b.left - b.cardRight) <= 1 && b.cardRight < 100, `The bar follows the collapsed card (${b.left} vs ${b.cardRight})`);
  assert.equal(b.layer.left, 0, 'The blur still starts at the window\'s left edge');
  await bandIsOneColour('Night, sidebar collapsed, Makes open');
  await collapse(false);

  // 6. Zoomed 125 % and 150 %: the bar stays BAR CSS px, nothing wraps or goes under the window buttons.
  for (const zoom of [1.25, 1.5]) {
    win.webContents.setZoomFactor(zoom); await delay(700);
    b = await bar();
    assert.equal(b.height, BAR, `Zoom ${zoom}: the bar is ${BAR} px`);
    assert.equal(b.outside, 0, `Zoom ${zoom}: no bar control reaches under the window buttons or out of the band`);
    assert.ok(b.title && b.more && b.title.right <= b.more.left && (!b.tools || b.more.right < b.tools.left), `Zoom ${zoom}: the bar keeps its order without overlap ${JSON.stringify(b)}`);
  }
  win.webContents.setZoomFactor(1); await delay(500);
  await hideMakes(); await delay(300);

  // 7. Light: the band is one colour too.
  await look('default'); await delay(500);
  await openChat(); await openMakes(['project-brief.md', 'budget.xlsx', 'brief.docx']); await delay(900); await scrollChat();
  await bandIsOneColour('Light, sidebar open, Makes open');
  await hideMakes(); await delay(300); await scrollChat();
  await bandIsOneColour('Light, sidebar open, chat only');
  await look('night'); await delay(400);

  // 7b. A chat opened side by side starts below the bar: its header's buttons are in front and clickable.
  await openChat();
  await js("import('/static/js/sideChat.js').then(m => m.openSideChat('s3'))"); await waitFor("!!document.querySelector('.side-chat .side-chat-header')"); await delay(500);
  const side = await js(`(() => { const s = document.querySelector('.side-chat').getBoundingClientRect(), buttons = [...document.querySelectorAll('.side-chat-header button')].filter(n => n.getClientRects().length);
    return { top: s.top, covered: buttons.filter(n => { const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !hit || !(hit === n || n.contains(hit)); }).length, count: buttons.length }; })()`);
  assert.ok(side.top >= BAR && side.count > 0 && side.covered === 0, 'A side by side chat starts below the bar with its buttons in front: ' + JSON.stringify(side));
  await js("import('/static/js/sideChat.js').then(m => m.closeSideChat())"); await delay(400);

  // 8. Another page: the band is empty drag space, no chat bar left behind.
  await navigate('calendar'); await delay(600);
  const home = await js("({ bars: [...document.querySelectorAll('.rd-chat-header')].filter(n => n.getClientRects().length && getComputedStyle(n).position === 'fixed').length, drag: document.getElementById('window-drag').getBoundingClientRect().height })");
  assert.deepEqual(home, { bars: 0, drag: BAR }, 'A page that is not a chat leaves the band empty: drag space and the window buttons ' + JSON.stringify(home) + await js("document.documentElement.dataset.view + ' ' + location.hash"));

  // 9. A chat in its own window: the bar starts at the window's left edge; on a Mac, past the traffic lights.
  await openChat();
  await js("document.documentElement.classList.add('single-chat-window'); true"); await delay(1200);
  b = await bar();
  assert.deepEqual([b.left, b.top, b.height, b.right], [0, 0, BAR, b.innerWidth], 'A detached chat window has the bar across its whole width ' + JSON.stringify(b));
  await js("document.documentElement.classList.add('platform-mac'); true"); await delay(300);
  const mac = await js("parseFloat(getComputedStyle(document.querySelector('#chat-main > .chat-mobile-header')).paddingLeft)");
  assert.equal(mac, 78, 'A Mac\'s detached chat window starts the bar past the traffic lights');
  await js("document.documentElement.classList.remove('single-chat-window', 'platform-mac'); true"); await delay(300);

  // 10. The Makes tabs: one per open make in the pane's header, the showing one highlighted; click switches, the x and a middle click
  // close, the arrows move along, closing the showing tab shows a neighbour, the last one closes the pane; the row scrolls and keeps
  // the showing tab in view; the open tabs come back after the pane is closed and opened and after a restart.
  await look('night'); await openChat();
  await openMakes(['project-brief.md', 'budget.xlsx', 'brief.docx']); await delay(900);
  const strip = () => js(`(() => {
    const pane = document.querySelector('.makes-pane'); if (!pane) return null;
    const row = pane.querySelector('.artifact-tab-panel:not([hidden]) .makes-tabs');
    const tabs = row ? [...row.querySelectorAll('.makes-tab')] : [];
    const active = row?.querySelector('.makes-tab.is-active'), r = row?.getBoundingClientRect(), a = active?.getBoundingClientRect();
    return { shown: !!row && !row.hidden && !!row.getClientRects().length, names: tabs.map(n => n.querySelector('.makes-tab-name').textContent),
      active: active?.querySelector('.makes-tab-name').textContent || null, selected: tabs.map(n => n.querySelector('[role=tab]').getAttribute('aria-selected')),
      label: pane.getAttribute('aria-label'), focusInRow: !!row?.contains(document.activeElement),
      scrolls: row ? row.scrollWidth > row.clientWidth + 1 : false, inView: !!(r && a && a.left >= r.left - 1 && a.right <= r.right + 1),
      // The tablist holds only tabs: every node in it the accessibility tree sees is a tab or presentational, and each x is hidden from it.
      strays: row ? [...row.querySelectorAll('*')].filter(n => !n.closest('[aria-hidden=true], [role=tab]') && n.getAttribute('role') !== 'presentation' && n.getAttribute('role') !== 'tab').map(n => n.className) : [],
      closes: row ? [...row.querySelectorAll('.makes-tab-close')].map(n => n.getAttribute('aria-hidden') + '/' + n.tabIndex) : [],
      colours: active ? [getComputedStyle(active).backgroundColor, getComputedStyle(tabs.find(n => n !== active) || active).backgroundColor] : [] };
  })()`);
  const tabAt = (index, part = '.makes-tab-btn') => `document.querySelectorAll('.makes-pane .artifact-tab-panel:not([hidden]) .makes-tab')[${index}]${part ? `.querySelector('${part}')` : ''}`;
  let t = await strip();
  assert.equal(t.shown, true, 'The Makes pane shows its open makes as tabs');
  assert.deepEqual(t.names, ['project-brief.md', 'budget.xlsx', 'brief.docx'], 'One tab per open make, in the order they opened');
  assert.equal(t.active, 'brief.docx', 'The make showing is the highlighted tab');
  assert.deepEqual(t.selected, ['false', 'false', 'true'], 'Only the showing tab is selected');
  assert.deepEqual(t.strays, [], 'The tablist holds only tabs (each x is for the mouse, out of the accessibility tree)');
  assert.deepEqual(t.closes, ['true/-1', 'true/-1', 'true/-1'], 'Each x is hidden from assistive tech and out of the Tab order; Delete closes a tab');
  assert.notEqual(t.colours[0], t.colours[1], 'The highlighted tab looks different from the others');
  await js(`${tabAt(0)}.click(); true`); await delay(400);
  t = await strip();
  assert.deepEqual([t.active, t.label], ['project-brief.md', 'Makes: project-brief.md'], 'A click on a tab shows its make');
  assert.equal(t.focusInRow, true, 'The focus stays in the row after a switch');
  await js(`(() => { const b = ${tabAt(0)}; b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); return true; })()`); await delay(400);
  t = await strip();
  assert.deepEqual([t.active, t.focusInRow], ['budget.xlsx', true], 'The arrow keys move along the tabs');
  await js(`${tabAt(2, '')}.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true })); true`); await delay(400);
  t = await strip();
  assert.deepEqual([t.names, t.active], [['project-brief.md', 'budget.xlsx'], 'budget.xlsx'], 'A middle click closes a tab and the showing make stays');
  await js(`${tabAt(1, '.makes-tab-close')}.click(); true`); await delay(400);
  t = await strip();
  assert.deepEqual([t.names, t.active], [['project-brief.md'], 'project-brief.md'], 'Closing the showing tab shows its neighbour');
  assert.equal(t.focusInRow, true, 'After closing from the row the focus stays in the row');
  await js(`(() => { const b = ${tabAt(0)}; b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); return true; })()`); await delay(500);
  assert.equal(await strip(), null, 'Closing the last tab closes the pane, as closing the last make did before');

  // Many tabs in a narrow pane: the row scrolls and keeps the showing tab in view, from the dropdown's open too.
  const many = ['project-brief.md', 'budget.xlsx', 'brief.docx', 'workspace.pptx', 'review-grid.xlsx', 'review-notes.txt', 'budget.csv', 'example.py'];
  await openMakes(many); await delay(1200);
  t = await strip();
  assert.equal(t.names.length, many.length, 'Every open make has a tab');
  assert.equal(t.scrolls, true, 'With more tabs than fit, the row scrolls sideways');
  assert.equal(t.inView, true, 'The showing tab is in view at the end of the row');
  await js("import('/static/js/chatContent.js').then(async m => { await m.openArtifact('s1', '/generated-files/012345abcdef_project-brief.md', 'project-brief.md', null); return true; })"); await delay(700);
  t = await strip();
  assert.deepEqual([t.names.length, t.active, t.inView], [many.length, 'project-brief.md', true], 'Opening a make that is open focuses its tab and scrolls it into view');

  // Remembered: the pane closed and opened again, and the app started again.
  await js("import('/static/js/chatContent.js').then(m => { m.hideArtifact(); return true; })"); await delay(500);
  await js("document.querySelector('.rd-chat-header .chat-pane-icon[data-pane-button=makes]')?.click(); true"); await delay(900);
  t = await strip();
  assert.deepEqual([t?.names.length, t?.active], [many.length, 'project-brief.md'], 'The tabs come back when the pane opens again');
  // A restart reads the pane's saved state (chatContent.js savePane, restored at start): it holds every open tab and the showing one.
  const saved = await js("JSON.parse(localStorage.getItem('jarvis:artifact-pane:Alex') || 'null')");
  assert.deepEqual([saved?.tabs.length, saved?.tabs[saved?.active]?.name, saved?.open], [many.length, 'project-brief.md', true], 'The open tabs and the showing one are saved for the next start');
  await hideMakes(); await delay(300);

  // 11. Pictures for review.
  if (folder) {
    for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
      await look(mode); await delay(400);
      for (const collapsed of [false, true]) {
        await collapse(collapsed);
        await openChat();
        await openMakes(['project-brief.md', 'budget.xlsx', 'brief.docx']); await delay(900); await scrollChat();
        await shot(`${name}-${collapsed ? 'collapsed' : 'open'}-makes`);
        await hideMakes(); await delay(400); await scrollChat();
        await shot(`${name}-${collapsed ? 'collapsed' : 'open'}-chat`);
      }
      await collapse(false);
      await openChat(); await openMakes(['project-brief.md', 'budget.xlsx', 'brief.docx', 'workspace.pptx']); await delay(900);
      await shot(`${name}-makes-tabs`);
      await hideMakes(); await delay(300);
    }
    await look('night');
    console.log('Shots: ' + folder);
  }
  await hideMakes();
};

// The next checks in the full run start from what this found: the shell class, the look, the window, the rail and Makes put back.
module.exports = async context => {
  const { js, win, delay } = context;
  const before = await js(`(async () => ({ look: (({ mode, solidChrome }) => ({ mode, solidChrome }))((await import('/static/js/appearance.js')).getAppearance()), rail: localStorage.getItem('kairos:chat-rail'),
    pane: localStorage.getItem('jarvis:artifact-pane:Alex'), collapsed: document.documentElement.classList.contains('sidebar-collapsed'),
    shell: document.documentElement.classList.contains('electron-shell'), mac: document.documentElement.classList.contains('platform-mac'),
    tabs: (await import('/static/js/layout.js')).tabStyle() }))()`);
  const [w, h] = win.getContentSize();
  // The bar as these checks know it shows the chat's name: window tabs as a count and shelf (T3). With tabs in the bar
  // (T1) the strip takes the name's place; scripts/window-tabs-checks.cjs covers that bar.
  await js("import('/static/js/layout.js').then(m => { m.setTabStyle('t3'); return true; })");
  try { await run(context); }
  finally {
    await js(`(async () => {
      (await import('/static/js/chatContent.js')).hideArtifact?.();
      const root = document.documentElement; root.classList.remove('single-chat-window');
      root.classList.toggle('electron-shell', ${before.shell}); root.classList.toggle('platform-mac', ${before.mac});
      if (root.classList.contains('sidebar-collapsed') !== ${before.collapsed}) document.getElementById('sidebar-toggle')?.click();
      const put = (k, v) => v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v);
      put('kairos:chat-rail', ${JSON.stringify(before.rail)}); put('jarvis:artifact-pane:Alex', ${JSON.stringify(before.pane)});
      (await import('/static/js/layout.js')).setTabStyle(${JSON.stringify(before.tabs)});
      await (await import('/static/js/appearance.js')).updateAppearance(${JSON.stringify(before.look)});
      return true; })()`).catch(() => {});
    win.webContents.setZoomFactor(1); win.setContentSize(w, h); await delay(600);
  }
};
