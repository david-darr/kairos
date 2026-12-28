// Called by ui-smoke (or --home-only). Uses the shared synthetic backend.
// Home is the New chat screen with the cards under the composer (2026-11-17): the cards render, the board is
// symmetric at every width, Customize works (switches, order, drag-in, persistence), the cards leave when a
// message is sent, a tab's card is drawn safely, Automations is the tab's name, and every look follows.
const assert = require('node:assert/strict');

module.exports = async function homeChecks({ js, win, waitFor, capture, delay, navigate, demoState }) {
  const layoutBefore = await js("import('/static/js/layout.js').then(m => m.getLayout())");
  const appearanceBefore = await js("import('/static/js/appearance.js').then(m => m.getAppearance())");
  const base = win.webContents.getURL();
  const saved = { empty: demoState.empty, studioCard: demoState.studioCard, jobTracker: demoState.jobTracker, extra: demoState.homeCardsExtra, overview: demoState.overview };
  const API = (path, body) => js(`import('/static/js/api.js').then(m => m.api(${JSON.stringify(path)}, {method:'POST', body:JSON.stringify(${JSON.stringify(body)})}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(250); };
  const layout = patch => js(`import('/static/js/layout.js').then(m => { const l = m.getLayout(); Object.assign(l, ${JSON.stringify(patch)}); m.saveLayout(l); })`);
  const reset = () => js("import('/static/js/layout.js').then(m => m.resetHomeLayout())");
  const ready = (count) => waitFor(`!!document.querySelector('.nc-cards') && document.querySelector('.nc-cards').dataset.count === '${count}' && !document.querySelector('.nc-cards .skeleton') && !document.getAnimations().some(a => a.playState === 'running' && a.effect?.target?.closest?.('.nc-cards'))`, 15000);
  const open = async (count) => { await navigate('home'); await ready(count); };
  const reload = async (count) => { await win.loadURL(base); await navigate('home'); await ready(count); };
  const look = patch => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(patch)}))`);

  // One screenshot-proof measure of the board: every row filled edge to edge, one height, one gap.
  const geometry = () => js(`(() => {
    const grid = document.querySelector('.nc-grid'), g = grid.getBoundingClientRect(), rows = [];
    for (const n of grid.children) {
      if (!n.classList.contains('nc-card') || n.classList.contains('nc-slot')) continue;
      const r = n.getBoundingClientRect(), c = { id: n.dataset.card, l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height };
      let row = rows.find(x => Math.abs(x.t - c.t) < 2); if (!row) rows.push(row = { t: c.t, cards: [] }); row.cards.push(c);
    }
    return { left: g.left, right: g.right, width: g.width, rows: rows.sort((a, b) => a.t - b.t), columns: getComputedStyle(grid.firstElementChild).gridColumnEnd };
  })()`);
  const symmetric = async (label, expectRows) => {
    const g = await geometry();
    assert.ok(g.rows.length > 0, label + ': there are cards');
    if (expectRows) assert.equal(g.rows.length, expectRows, `${label}: ${expectRows} rows, got ${g.rows.length}`);
    g.rows.forEach((row, i) => {
      const cards = row.cards.sort((a, b) => a.l - b.l);
      assert.ok(Math.abs(cards[0].l - g.left) <= 1.5, `${label}: row ${i} starts at the board's left edge`);
      assert.ok(Math.abs(cards.at(-1).r - g.right) <= 1.5, `${label}: row ${i} ends at the board's right edge (${cards.map(c => c.id)})`);
      for (let k = 1; k < cards.length; k++) assert.ok(Math.abs(cards[k].l - cards[k - 1].r - 18) <= 1.5, `${label}: row ${i} gaps are 18px`);
      assert.ok(cards.every(c => Math.abs(c.h - cards[0].h) <= 1), `${label}: row ${i} cards share one height: ${cards.map(c => c.h)}`);
      if (i) assert.ok(Math.abs(row.t - g.rows[i - 1].cards[0].b - 18) <= 1.5, `${label}: rows are 18px apart`);
    });
    return g;
  };
  const cardIds = () => js("[...document.querySelectorAll('.nc-grid > .nc-card')].map(n => n.dataset.card)");

  // ---- the default board: Model usage, Calendar, Vault
  demoState.empty = false; delete demoState.studioCard; delete demoState.jobTracker; delete demoState.homeCardsExtra; delete demoState.overview;
  await look({ mode: 'night' });
  await reset();
  await size(1440, 900);
  await open(3);
  assert.equal(await js("document.documentElement.dataset.view"), 'home', 'Home keeps its own view id while it shows the New chat start screen');
  assert.ok(await js("!!document.querySelector('.chat-layout #chat-main.is-empty')"), 'and that screen is the chat view in its start state');
  // The greeting rotates each time Home opens (homeWords.js, David 2026-12-18; home-1to1-checks.cjs checks the rotation).
  assert.ok(await js("document.querySelector('.rd-chat-idle h2').textContent.trim().length > 0 && !!document.querySelector('#chat-input')"), 'The greeting and the composer are there');
  assert.deepEqual(await cardIds(), ['usage', 'calendar', 'vault'], 'The default cards, in order');
  assert.equal(await js("document.querySelector('.nc-eyebrow').textContent"), 'At a glance');
  assert.ok(await js("!!document.querySelector('.nc-customize')"), 'Customize sits beside "At a glance"');
  assert.ok(await js("document.querySelector('.nc-cards').getBoundingClientRect().top > document.querySelector('#chat-input').getBoundingClientRect().bottom"), 'The cards are under the composer');
  assert.equal(await js("document.querySelectorAll('.dashboard-hero, .dashboard-grid, .hm-home').length"), 0, 'The old Home dashboard is gone');
  // A redraw that changes nothing keeps the cards it already has (a request finishing used to rebuild every card and
  // replay each one's entrance): the cards that read no clock stay the very same elements.
  assert.ok(await js(`(() => { const grid = document.querySelector('.nc-grid'), keep = ['usage', 'vault'].map(id => grid.querySelector('[data-card=' + id + ']'));
    document.dispatchEvent(new Event('kairos:layout'));
    return keep.every(n => n && n.isConnected && n === grid.querySelector('[data-card=' + n.dataset.card + ']')); })()`), 'A redraw keeps the cards whose data did not change');
  // Model usage: two rings per model, outer weekly in gold, inner 5-hour in the working blue, the model's logo and its words
  const usage = await js(`(() => [...document.querySelectorAll('[data-card=usage] .nc-usage-row')].map(r => ({ name: r.querySelector('.nc-usage-name').textContent,
    lines: [...r.querySelectorAll('.nc-line')].map(l => l.textContent), rings: r.querySelectorAll('.nc-ring circle[stroke-dasharray]').length, logo: !!r.querySelector('.nm-logo'), label: r.querySelector('svg').getAttribute('aria-label') })))()`);
  assert.deepEqual(usage.map(u => u.name), ['Claude', 'Codex', 'Local workspace']);
  assert.ok(usage.every(u => u.rings === 2 && u.logo), 'Each model has two rings and its logo');
  assert.match(usage[0].lines[0], /^5-hour 34% · resets /); assert.match(usage[0].lines[1], /^Weekly 61% · resets /);
  assert.match(usage[0].label, /weekly 61 percent, 5-hour 34 percent/);
  assert.ok(await js("(() => { const w = getComputedStyle(document.querySelector('.nc-ring-week')).stroke, h = getComputedStyle(document.querySelector('.nc-ring-hour')).stroke; return w !== h && w !== 'none'; })()"), 'The two rings are two colours');
  // Calendar: Sunday first (David, 2026-11-17), today in gold, a day opens Calendar on that day
  assert.equal(await js("[...document.querySelectorAll('[data-card=calendar] .nc-weekdays span')].map(n => n.textContent).join('')"), 'SMTWTFS', 'Weekday letters run Sunday to Saturday');
  const month = await js(`(() => { const d = new Date(); const grid = [...document.querySelector('.nc-month').children]; const first = new Date(d.getFullYear(), d.getMonth(), 1);
    const at = n => grid.findIndex(c => c.dataset.day === d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(n).padStart(2, '0'));
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return { firstColumn: at(1) % 7, wantFirst: first.getDay(), lastColumn: at(last) % 7, wantLast: new Date(d.getFullYear(), d.getMonth(), last).getDay(), today: document.querySelectorAll('.nc-day.is-today').length }; })()`);
  assert.equal(month.firstColumn, month.wantFirst, 'The 1st sits in its Sunday-first column');
  assert.equal(month.lastColumn, month.wantLast, 'The last day sits in its Sunday-first column');
  assert.equal(month.today, 1, 'Today is marked once');
  assert.ok(await js("document.querySelectorAll('.nc-day .nc-dots').length > 0 && document.querySelectorAll('[data-card=calendar] .nc-next-row').length <= 2"), 'Event dots, and the next two events');
  await js("document.querySelector('.nc-day.is-today').click()");
  await waitFor("document.getElementById('view-content').dataset.view === 'calendar'");
  await waitFor("document.querySelectorAll('.cal-day').length >= 28");
  assert.ok(await js("document.querySelector('.cal-day.selected, .cal-day.today') !== null"), 'Calendar opened on the day');
  await open(3);
  // Vault: name, counts, a map, three pills and three recent notes
  assert.match(await js("document.querySelector('[data-card=vault] .nc-vault-count').textContent"), /^\d+ notes · \d+ folders?$/);
  assert.deepEqual(await js("[...document.querySelectorAll('[data-card=vault] .nc-pill')].map(n => n.textContent)"), ['Browse', 'Map', 'Today']);
  assert.equal(await js("document.querySelectorAll('[data-card=vault] .nc-recent-row').length"), 3, 'Three recent notes');
  assert.ok(await js("!!document.querySelector('[data-card=vault] svg.nc-map')"), 'A small map of linked notes');
  await js("document.querySelector('[data-card=vault] .nc-pill:nth-child(2)').click()");
  await waitFor("document.getElementById('view-content').dataset.view === 'library' && !!document.querySelector('.vault-graph, [data-mode=map]')");
  await open(3);

  // ---- symmetry, at the widths that matter
  const widths = [[1180, 800], [1440, 900], [1920, 1000]];
  for (const [w, h] of widths) { await size(w, h); await ready(3); await symmetric(`default board at ${w}`, 1); await capture(`newchat-cards-${w}-night`); }
  await size(1440, 900); await ready(3);

  // ---- every look
  await look({ mode: 'default' });
  await delay(400); await ready(3);
  assert.ok(await js("getComputedStyle(document.querySelector('.nc-card')).backgroundColor !== getComputedStyle(document.querySelector('#chat-main')).color"), 'Parchment draws cards');
  await symmetric('parchment board', 1);
  await capture('newchat-cards-1440-parchment');
  await look({ mode: 'color', color: '#23302e' });
  await delay(400); await ready(3);
  await symmetric('color board', 1);
  await capture('newchat-cards-1440-color');
  await look({ mode: 'night' });
  await delay(300);

  // ---- every card on: symmetric at every width and on a phone
  await API('/api/system/tab-templates/crm', { enabled: true });
  demoState.studioCard = true; demoState.jobTracker = true;
  await reload(3);
  await waitFor("import('/static/js/layout.js').then(m => m.knownHomeCards().length === 4)");
  await layout({ hiddenHome: [] });
  await ready(11);
  const all = await cardIds();
  for (const id of ['usage', 'calendar', 'vault', 'notes', 'library', 'mail', 'tasks', 'tab:crm:follow-ups', 'tab:crm:open-count', 'tab:studio:videos', 'tab:job_tracker:pipeline']) assert.ok(all.includes(id), id + ' is on the board');
  for (const [w, h] of [...widths, [900, 800]]) { await size(w, h); await ready(11); await symmetric(`all cards at ${w}`); }
  await size(1440, 900); await ready(11);
  await js("document.querySelector('#chat-main').scrollTop = 0");
  await capture('newchat-cards-1440-all-cards');
  assert.match(await js("document.querySelector('[data-card=\"tab:studio:videos\"]').style.getPropertyValue('--s3')"), /^4$|^6$/, 'Studio is two columns wide');
  // A tab's card is data, drawn by the app: no tab markup reaches the page
  demoState.homeCardsExtra = [{ id: 'tab:evil:x', slug: 'evil', tab_name: 'Evil', shipped: false, title: '<img src=x onerror=window.__pwned=1>', kind: 'list',
    rows: [{ title: '<b onmouseover=window.__pwned=1>bold</b>', meta: '<script>window.__pwned=1</script>', badge: 'x', tone: 'danger' }], tab_icon: '<svg onload=window.__pwned=1></svg>' }];
  await reload(11);
  await waitFor("import('/static/js/layout.js').then(m => m.knownHomeCards().length === 5)");
  await js("import('/static/js/layout.js').then(m => { const l = m.getLayout(); l.hiddenHome = l.hiddenHome.filter(id => id !== 'tab:evil:x'); m.saveLayout(l); })");
  await waitFor("!!document.querySelector('[data-card=\"tab:evil:x\"]')");
  assert.ok(await js("document.querySelector('[data-card=\"tab:evil:x\"] h2').textContent.startsWith('<img') && !document.querySelector('[data-card^=\"tab:evil\"] img, [data-card^=\"tab:evil\"] script, [data-card^=\"tab:evil\"] b, [data-card^=\"tab:evil\"] svg') && window.__pwned === undefined"), "A tab's card text stays text");
  delete demoState.homeCardsExtra;
  // Job Tracker, a tab the person built: three figures, its own dashed style, listed under Your tabs
  assert.deepEqual(await js("[...document.querySelectorAll('[data-card=\"tab:job_tracker:pipeline\"] .nc-fig')].map(n => n.textContent)"), ['14applied', '3interviews', '1offer']);
  assert.ok(await js("document.querySelector('[data-card=\"tab:job_tracker:pipeline\"]').classList.contains('nc-card-tab')"));
  // The phone: one column, below the launch composer
  await size(390, 844); await delay(500);
  await reload(11);
  await js("document.querySelector('.ms-launch .nc-cards')?.scrollIntoView({block:'start'})");
  // Measure the settled phone page (2026-12-02): after a reload the launch composer and the page still play their
  // entrance, and a read mid-entrance put the board above the composer once in a full test_changed run.
  const settling = "document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity && a.effect?.target?.nodeType === 1)";
  // The launch page's stand-in message box gives way to the chat's own once that has loaded.
  await waitFor("document.querySelector('#chat-input')?.getBoundingClientRect().height > 0 && !document.querySelector('.ms-launch-composer')?.getBoundingClientRect().height");
  await waitFor(`${settling}.length === 0`, 4000);
  assert.deepEqual(await js(`${settling}.map(a => a.animationName || a.transitionProperty || 'a script animation')`), [], 'The phone board is measured once the page has settled');
  await symmetric('phone board');
  assert.ok(await js("[...document.querySelectorAll('.nc-grid > .nc-card')].every(n => n.getBoundingClientRect().width > document.querySelector('.nc-grid').getBoundingClientRect().width - 2)"), 'One column on a phone');
  assert.ok(await js("document.querySelector('.nc-cards').getBoundingClientRect().top >= document.querySelector('.ms-launch-composer, #chat-input').getBoundingClientRect().bottom - 2"), 'The phone board is below the composer');
  assert.ok(await js("document.documentElement.scrollWidth <= innerWidth + 1"), 'No sideways scroll on a phone');
  await capture('newchat-cards-phone');
  await size(1440, 900);

  // ---- Customize
  await reset();
  demoState.studioCard = true; demoState.jobTracker = true;
  await reload(3);
  await js("document.querySelector('.nc-customize').click()");
  await waitFor("!!document.querySelector('.nc-drawer') && document.querySelectorAll('.nc-drawer-item').length >= 10");
  assert.deepEqual(await js("[...document.querySelectorAll('.nc-drawer-group h3')].map(n => n.textContent)"), ['Built in', 'Kairos tabs', 'Your tabs']);
  assert.ok(await js("document.activeElement.classList.contains('nc-drawer-close') && document.querySelector('.nc-eyebrow').textContent === 'Editing · drag to reorder' && !!document.querySelector('.nc-remove')"), 'Edit mode: remove buttons, focus in the drawer');
  assert.equal(await js("document.querySelectorAll('.nc-drawer .nc-switch:checked').length"), 3, 'Three cards are on');
  await js("document.querySelector('.nc-drawer-item[data-card=notes] .nc-switch').click()");
  await ready(4);
  assert.deepEqual(await cardIds(), ['usage', 'calendar', 'vault', 'notes'], 'A switch adds a card');
  await symmetric('four cards', 2);
  assert.equal(await js("document.querySelector('[data-card=notes] .nc-card-head .nc-badge').textContent"), '3 due');
  // Move up and Move down (keyboard), focus stays on the button
  await js("document.querySelector('.nc-drawer-item[data-card=notes] [data-move=up]').focus(); document.querySelector('.nc-drawer-item[data-card=notes] [data-move=up]').click()");
  await waitFor("document.querySelector('.nc-grid > .nc-card:nth-child(3)').dataset.card === 'notes'");
  assert.ok(await js("document.activeElement.dataset.move === 'up' && document.activeElement.closest('[data-card]').dataset.card === 'notes'"), 'Focus stays on Move up');
  await js("document.querySelector('.nc-drawer-item[data-card=notes] [data-move=down]').click()");
  await waitFor("document.querySelector('.nc-grid > .nc-card:nth-child(4)').dataset.card === 'notes'");
  // Drag a card from the drawer onto the board: a drop slot shows where it will land
  const drag = await js(`(() => {
    const dt = new DataTransfer(), row = document.querySelector('.nc-drawer-item[data-card="tab:job_tracker:pipeline"]');
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const board = document.querySelector('.nc-board'), second = board.querySelectorAll('.nc-card')[1].getBoundingClientRect();
    board.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: second.left + 4, clientY: second.top + 4 }));
    const slot = [...document.querySelectorAll('.nc-grid > *')].findIndex(n => n.classList.contains('nc-slot')), label = document.querySelector('.nc-slot')?.textContent;
    window.__dropDt = dt;
    return { slot, label };
  })()`);
  assert.equal(drag.slot, 1, 'The drop slot sits where the card will land');
  assert.match(drag.label, /Drop Job Tracker here/);
  await capture('newchat-cards-1440-customize');
  await js(`(() => { const board = document.querySelector('.nc-board'); board.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__dropDt })); })()`);
  await ready(5);
  assert.deepEqual((await cardIds()).slice(0, 3), ['usage', 'tab:job_tracker:pipeline', 'calendar'], 'The dropped card lands in place and is switched on');
  await symmetric('five cards after a drop');
  // Remove a card from the board
  await js("document.querySelector('[data-card=vault] .nc-remove').click()");
  await ready(4);
  assert.ok(!(await cardIds()).includes('vault'));
  // Done closes the drawer and leaves edit mode; Escape does too
  await js("document.querySelector('.nc-done').click()");
  await waitFor("!document.querySelector('.nc-drawer') && !document.querySelector('.nc-remove')");
  assert.ok(await js("document.activeElement.classList.contains('nc-customize')"), 'Focus returns to Customize');
  // The choice and the order persist across a reload, per account
  const arranged = await cardIds();
  await reload(4);
  assert.deepEqual(await cardIds(), arranged, 'The cards and their order survive a reload');
  assert.deepEqual(await js("import('/static/js/layout.js').then(m => m.homeLayout().order.slice(0, 3))"), ['usage', 'tab:job_tracker:pipeline', 'calendar']);
  await js("document.querySelector('.nc-customize').click()");
  await waitFor("!!document.querySelector('.nc-drawer')");
  await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
  await waitFor("!document.querySelector('.nc-drawer')");
  // A card whose source is empty is left out, not drawn hollow
  demoState.overview = { notes: undefined };
  await js("import('/static/js/layout.js').then(m => { const l = m.getLayout(); l.hiddenHome = l.hiddenHome.filter(id => id !== 'notes'); m.saveLayout(l); })");
  await reload(3);
  assert.ok(!(await cardIds()).includes('notes'), 'Notes with nothing to show is not on the board');
  delete demoState.overview;
  // ---- the leave animation: the cards drop away as the first message is sent
  await reset();
  await reload(3);
  await size(1440, 900);
  await capture('newchat-cards-before-send');
  await delay(700);   // cards shown for less than 600 ms hide without the drop (homeCards.js leave)
  await js(`(() => {
    window.__sendAt = 0; const fetchOriginal = window.fetch;
    window.fetch = function (url, ...rest) { if (String(url).includes('/api/chat/live') && !window.__sendAt) { window.__sendAt = performance.now(); window.__dropRunning = document.getAnimations().filter(a => a.playState === 'running' && a.effect?.target?.closest?.('.nc-leaving')).length; for (const a of document.getAnimations().filter(a => a.effect?.target?.closest?.('.nc-leaving'))) { a.pause(); a.currentTime = (a.effect.getComputedTiming().delay || 0) + 140; } } return fetchOriginal.call(this, url, ...rest); };
    const input = document.querySelector('#chat-input'); input.value = 'Plan my week around the Sam review'; input.dispatchEvent(new Event('input', { bubbles: true }));
    window.__clickAt = performance.now(); document.querySelector('#chat-send').click();
  })()`);
  await waitFor("window.__sendAt > 0 && !!document.querySelector('.nc-leaving')").catch(async error => {
    throw new Error(error.message + ' ' + await js("JSON.stringify({ sentAfterMs: window.__sendAt && Math.round(window.__sendAt - window.__clickAt), dropping: window.__dropRunning, text: document.querySelector('#chat-input')?.value, sendDisabled: document.querySelector('#chat-send')?.disabled, cardsHidden: document.querySelector('.nc-cards')?.hidden, messages: document.querySelectorAll('#chat-messages .msg').length, visible: document.visibilityState, path: location.pathname, toasts: [...document.querySelectorAll('.toast')].map(n => n.textContent) })"));
  });
  const leaving = await js("({ overlay: !!document.querySelector('.nc-leaving'), hidden: document.querySelector('.nc-cards').hidden, running: document.getAnimations().filter(a => a.effect?.target?.closest?.('.nc-leaving')).length })");
  assert.ok(leaving.overlay && leaving.hidden && leaving.running >= 6, 'The cards animate away at once: ' + JSON.stringify(leaving));
  // The turn goes out while the cards are still dropping (2026-12-02). It used to be read as "under 100 ms after the click",
  // but the send path first creates the chat and loads its state (sessions, makes, designs, models, context): about
  // 104 ms on the fixture backend, with no animation in the way. What this step guards is that the drop never delays it.
  assert.ok(await js("window.__dropRunning >= 6"), 'The send does not wait for the animation: ' + await js("JSON.stringify({ afterClickMs: Math.round(window.__sendAt - window.__clickAt), dropping: window.__dropRunning })"));
  // The page froze the drop 140 ms in (each card at its own stagger) as the turn went out, for the picture and the mid-drop
  // check: a freeze asked for from here could arrive after the drop had ended. Then it finishes.
  await capture('newchat-cards-leaving');
  assert.ok(await js("[...document.querySelectorAll('.nc-leaving .nc-card')].some(n => getComputedStyle(n).opacity !== '1' || getComputedStyle(n).transform !== 'none')"), 'The cards are mid-drop');
  await js("document.getAnimations().filter(a => a.effect?.target?.closest?.('.nc-leaving')).forEach(a => a.play())");
  await waitFor("!document.querySelector('.nc-leaving')", 4000);
  assert.ok(await js("document.querySelector('.nc-cards').hidden || getComputedStyle(document.querySelector('.nc-cards')).display === 'none'"), 'The cards end hidden');
  assert.ok(await js("!!document.querySelector('#chat-messages .msg.user')"), 'The message is in the chat');
  await navigate('home'); await ready(3);
  assert.ok(await js("!document.querySelector('.nc-cards').hidden"), 'A fresh New chat brings the cards back');
  // Reduced motion: a plain fade (no drop)
  const css = await js("(() => { const sheet = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch { return []; } }).find(r => r.type === CSSRule.MEDIA_RULE && /prefers-reduced-motion/.test(r.conditionText) && /nc-leave/.test(r.cssText)); return sheet ? sheet.cssText : ''; })()");
  // The rule names the motion tokens since 3fe23a3a (one motion language): a 120 ms tap fade, and no drop.
  assert.ok(/nc-fade/.test(css) && /var\(--rd-dur-tap\)/.test(css) && !/nc-drop|nc-lift/.test(css)
    && await js("getComputedStyle(document.documentElement).getPropertyValue('--rd-dur-tap').trim()") === '120ms', 'Reduced motion gives a plain fade: ' + css);

  // ---- Automations is the tab's name
  assert.equal(await js("document.querySelector('.nav-item[data-tab=tasks]').textContent.trim()"), 'Automations', 'The nav says Automations');
  await navigate('tasks');
  await waitFor("[...document.querySelectorAll('#view-content h2')].some(n => n.textContent === 'Automations')");
  assert.equal(await js("[...document.querySelectorAll('.layout-label')].filter(n => n.textContent === 'Tasks').length"), 0);
  assert.equal(await js("document.getElementById('titlebar-tab')"), null, 'No title bar names the page any more (2026-11-24); the page heading says Automations');
  assert.equal(await js("import('/static/js/layout.js').then(m => m.HOME_SECTIONS.some(s => s.id === 'tasks' && s.label === 'Automations'))"), true, 'The card keeps the tab id and shows its new name');

  // ---- the Calendar tab runs Sunday to Saturday too
  await navigate('calendar', { day: '2026-11-17' });
  await waitFor("document.querySelectorAll('.cal-day').length >= 30");
  assert.equal(await js("document.querySelector('.cal-weekday').textContent"), 'Sun', 'The tab starts the week on Sunday');
  const tab = await js(`(() => { const days = [...document.querySelectorAll('.cal-day')]; const at = label => days.findIndex(d => d.getAttribute('aria-label') === label);
    return { first: at('Sun Nov 01 2026'), last: at('Mon Nov 30 2026') }; })()`);
  assert.equal(tab.first % 7, 0, '1 November 2026, a Sunday, is in the first column of the tab');
  assert.equal(tab.last % 7, 1, '30 November 2026, a Monday, is in the second column of the tab');
  await capture('calendar-sunday-first');

  // ---- back to where the run found things
  await look(appearanceBefore);
  await layout({ home: layoutBefore.home, hiddenHome: layoutBefore.hiddenHome });
  await API('/api/system/tab-templates/crm', { enabled: false });
  Object.entries(saved).forEach(([key, value]) => { const name = key === 'extra' ? 'homeCardsExtra' : key; if (value === undefined) delete demoState[name]; else demoState[name] = value; });
  await size(1440, 900);
  console.log('PASS: New chat cards: default board, symmetry at 1180/1440/1920/900 and on a phone, looks, Customize (switches, order, drag-in, persistence), a tab\'s card, the leave animation, Automations, Sunday-first Calendar.');
};
