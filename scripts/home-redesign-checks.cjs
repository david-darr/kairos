// Called by ui-smoke (or --home-only). Uses the shared synthetic backend.
const assert = require('node:assert/strict');

module.exports = async function homeChecks({ js, win, waitFor, capture, delay, navigate, demoState }) {
  const original = await js("import('/static/js/appearance.js').then(m => m.getAppearance())");
  const layout = await js("import('/static/js/layout.js').then(m => m.getLayout())");
  const originalEmpty = demoState.empty, originalQuotas = demoState.quotas, originalClear = demoState.homeClear;
  const base = win.webContents.getURL();
  // Settled = no finite animation or transition still running in the page chrome and Home (the section
  // fill and stagger start when each card's data lands, which can be later than the fixed delay), and the grid,
  // Systems strip and its parts keep identical rects over several consecutive polls. The tolerances stay as they are.
  const settle = async () => {
    await js('window.__homeSettle = {sig: "", n: 0}; true');
    await waitFor(`(() => {
      const busy = document.getAnimations().some(a => {
        const t = a.effect?.getComputedTiming?.(), end = t ? t.endTime : 0;
        return Number.isFinite(end) && a.playState !== 'finished' && a.playState !== 'idle';
      });
      const panel = document.querySelector('[data-home-section=system]'), grid = document.querySelector('.dashboard-grid');
      const parts = [grid, ...(grid ? grid.children : []), panel?.querySelector('h2'), panel?.querySelector('.dashboard-section-header button'), ...(panel ? panel.querySelectorAll('.dashboard-system-chip') : [])];
      const sig = parts.map(n => { const r = n && n.getBoundingClientRect(); return r ? [r.left, r.top, r.right, r.bottom].map(v => v.toFixed(2)).join() : '-'; }).join('|') + document.fonts.status;
      const s = window.__homeSettle;
      s.n = !busy && sig === s.sig ? s.n + 1 : 0; s.sig = sig;
      return s.n >= 4 && document.fonts.status === 'loaded';
    })()`, 15000);
  };
  const reload = async () => {
    await win.loadURL(base);
    await navigate('home');
    await waitFor("!!document.querySelector('.hm-home .hm-week .rd-dot-matrix') && !!document.querySelector('.dashboard-system-chip')");
    await delay(900); // Initial stagger has finished before comparing edges.
    await settle(); // ...and is verified, not assumed.
    await js("document.querySelector('.hm-heading')?.scrollIntoView({block:'start'})"); // back to the top for the pictures
  };
  const sections = () => js("[...document.querySelectorAll('.dashboard-grid [data-home-section]')].map(n => n.dataset.homeSection)");
  // 2026-11-17 (round 2): Home has no hero card. Below the title row, the chips and the stat tiles, the cards are two columns
  // (main, then a 320-380px side column) and three equal columns from 1500px of Home's own width; every gap is one token
  // (--hm-gap, 22px) and the first card of every column starts on the same line.
  const board = `(() => {
    const grid = document.querySelector('.dashboard-grid'), bounds = grid.getBoundingClientRect();
    const cards = [...grid.querySelectorAll('[data-home-section]:not([data-home-section=system]), .hm-week')].filter(n => n.getClientRects().length).map(n => { const r = n.getBoundingClientRect(); return { id: n.dataset.homeSection || 'week', left: Math.round(r.left), top: r.top, right: r.right, bottom: r.bottom, width: r.width }; });
    const lefts = [...new Set(cards.map(c => c.left))].sort((a, b) => a - b);
    const columns = lefts.map(left => cards.filter(c => c.left === left).sort((a, b) => a.top - b.top));
    return { bounds: { left: bounds.left, right: bounds.right, width: bounds.width }, cards, columns, lefts };
  })()`;
  const congruent = async (expectedColumns) => {
    await settle();
    const b = await js(board);
    assert.ok(Math.abs(Math.min(...b.cards.map(c => c.left)) - b.bounds.left) <= 2 && Math.abs(Math.max(...b.cards.map(c => c.right)) - b.bounds.right) <= 2, 'The cards fill the grid edge to edge');
    if (expectedColumns) assert.equal(b.columns.length, expectedColumns, `${expectedColumns} columns: ` + JSON.stringify(b.lefts));
    assert.ok(b.columns.every(col => Math.abs(col[0].top - b.columns[0][0].top) <= 2), 'Every column starts on the same line: ' + JSON.stringify(b.columns.map(col => col[0].top)));
    // One gap token: between neighbours in a column and between columns (22px).
    for (const col of b.columns) for (let i = 1; i < col.length; i++) assert.ok(Math.abs(col[i].top - col[i - 1].bottom - 22) <= 2, `Cards in a column sit one gap (22px) apart: ${col[i - 1].id} to ${col[i].id} is ${Math.round(col[i].top - col[i - 1].bottom)}`);
    for (let i = 1; i < b.columns.length; i++) {
      const edge = Math.max(...b.columns[i - 1].map(c => c.right));
      assert.ok(Math.abs(b.columns[i][0].left - edge - 22) <= 2, `Columns sit one gap (22px) apart, got ${Math.round(b.columns[i][0].left - edge)}`);
    }
    // The columns are equal in width (the board is CSS columns: 2 from 760px of Home's width, 3 from 1500px).
    const widths = b.columns.map(col => Math.round(Math.max(...col.map(c => c.width))));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 2, 'The columns are equal: ' + widths);
    return b;
  };
  const hero = async phone => {
    // The hero card ("Not more time. The right time.") is gone from Home for good, on a phone and on desktop.
    assert.ok(await js("!document.querySelector('.dashboard-hero, .dashboard-intro, .dashboard-mascot') && !document.querySelector('.dashboard-content').textContent.includes('The right time') && !document.querySelector('.dashboard-content').textContent.includes('opportune moment')"), 'Home has no hero card');
    if (phone) {
      assert.ok(await js(`(() => {
        const grid = document.querySelector('.dashboard-grid'), week = grid.querySelector('.hm-week');
        return !document.querySelector('kairos-mascot[follow-pointer]') && grid.firstElementChild === week &&
          !!week.querySelector('.dashboard-core.is-dithered canvas') && week.querySelector('.dashboard-core').dataset.halftoneSrc;
      })()`), 'Phone starts with the week and its Home halftone, without following eyes');
      assert.ok(await js(`(() => {
        const week = document.querySelector('.hm-week').getBoundingClientRect();
        const wash = getComputedStyle(document.querySelector('.hm-week .dashboard-core'), '::after').backgroundImage;
        return Math.abs(week.left - 20) < 2 && Math.abs(innerWidth - week.right - 20) < 2 && wash.includes('90deg') && wash.includes('55%');
      })()`), 'Phone uses 20px gutters and the horizontal mockup wash');
    } else {
      assert.ok(await js("!document.querySelector('.hm-week .dashboard-core, .hm-week canvas')"), 'Desktop week has no picture');
      // This week is a compact card: under half of Home's width, and its heatmap cells stay small squares.
      assert.ok(await js(`(() => {
        const week = document.querySelector('.hm-week').getBoundingClientRect(), grid = document.querySelector('.dashboard-grid').getBoundingClientRect();
        const dots = [...document.querySelectorAll('.hm-week .rd-dot')].map(n => n.getBoundingClientRect());
        return week.width < grid.width / 2 && week.width <= 420 && dots.every(r => Math.abs(r.width - r.height) <= 1 && r.width <= 26);
      })()`), 'This week is narrower than half of Home with small square cells');
    }
    assert.ok(await js("!!document.querySelector('.hm-week') && !!document.querySelector('[data-home-section=system]')"));
    assert.equal(await js("document.querySelectorAll('.hm-week .rd-dot').length"), 84);
    assert.ok(await js("!document.querySelector('.hm-week-stats').textContent.includes('notes done')"));
    assert.ok(await js(`(() => {
      const week = document.querySelector('.hm-week'), dots = [...week.querySelectorAll('.rd-dot')];
      const stats = [...week.querySelectorAll('.hm-week-stats > div')];
      return dots.every(n => getComputedStyle(n).borderRadius === '2px') &&
        getComputedStyle(week.querySelector('h2')).textTransform === 'uppercase' &&
        getComputedStyle(week.querySelector('.hm-week-range')).borderRadius === '999px' &&
        stats.every(n => getComputedStyle(n).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(n).padding === '0px') &&
        [...week.querySelectorAll('.hm-week-days span')].map(n=>n.textContent).join() === 'Mon,Tue,Wed,Thu,Fri,Sat,Sun' &&
        /Busiest: (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/.test(week.querySelector('.hm-busiest').textContent) &&
        getComputedStyle(week.querySelector('.hm-legend-chats'), '::before').backgroundColor === getComputedStyle(week.querySelector('.rd-dot-a')).backgroundColor &&
        getComputedStyle(week.querySelector('.hm-legend-runs'), '::before').backgroundColor === getComputedStyle(week.querySelector('.rd-dot-b')).backgroundColor &&
        getComputedStyle(week.querySelector('.rd-dot-empty')).backgroundColor !== getComputedStyle(week.querySelector('.rd-dot-dim')).backgroundColor;
    })()`), 'Week matches the label, pill, inline stats, square cells, alternating tones and weekday labels');
  };
  // The stat tiles: a big number and a short label, only for sources that answered; each opens its tab.
  const tileIds = () => js("[...document.querySelectorAll('.hm-tiles .hm-tile')].map(n => n.dataset.tile)");
  const recordGo = async (name, fn) => {
    await js(`window.${name} = []; window.${name}.fn = e => { window.${name}.push(e.detail); e.stopImmediatePropagation(); }; document.addEventListener('jarvis:navigate', window.${name}.fn, true); true`);
    await fn();
    await js(`document.removeEventListener('jarvis:navigate', window.${name}.fn, true); true`);
  };
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  const tileChecks = async clear => {
    const ids = await tileIds();
    assert.deepEqual(ids, ['needs', 'working', 'due', 'event', 'mail', 'added'], 'Every tile with data is drawn, in order: ' + ids);
    assert.ok(await js("[...document.querySelectorAll('.hm-tile')].every(t => t.querySelector('.hm-tile-num').textContent.length > 0 && t.querySelector('.hm-tile-label').textContent.length < 16 && t.getBoundingClientRect().height < 110)"), 'Tiles are a short number and label');
    assert.equal(await js("document.querySelector('[data-tile=due] .hm-tile-num').textContent"), '3', 'Due today comes from the glance read');
    assert.equal(await js("document.querySelector('[data-tile=due] .hm-tile-sub').textContent"), '1 overdue');
    assert.equal(await js("document.querySelector('[data-tile=working] .hm-tile-num').textContent"), clear ? '0' : '1', 'Bots working counts the roster');
    assert.equal(await js("document.querySelector('[data-tile=working] .hm-tile-sub').textContent"), '4 runs today', 'and sums the runs done today');
    assert.equal(await js("document.querySelector('[data-tile=mail] .hm-tile-num').textContent"), '2');
    assert.equal(await js("document.querySelector('[data-tile=added] .hm-tile-num').textContent"), '6', 'Notes and documents added this week are summed');
    assert.ok(await js("document.querySelector('[data-tile=event] .hm-tile-sub').textContent.length > 0"), 'The next event tile names the event');
    if (!clear) assert.equal(await js("document.querySelector('[data-tile=needs] .hm-tile-num').textContent"), '3', 'Needs you counts what the card lists');
    // Each tile opens its tab.
    const wanted = { needs: 'botsHome', working: 'botsHome', due: 'notes', event: 'calendar', mail: 'email', added: 'notes' };
    await recordGo('__tileGo', async () => { for (const id of Object.keys(wanted)) await click(`[data-tile=${id}]`); });
    assert.deepEqual(await js('window.__tileGo.map(d => d.tab)'), Object.values(wanted), 'Each tile opens its tab');
  };
  // Bots activity: the latest results, face and one line and time, each linking to its report.
  const feedChecks = async () => {
    const rows = await js("[...document.querySelectorAll('[data-home-section=botfeed] .hm-feedrow')].map(n => [n.dataset.sourceId, n.dataset.agentId, n.querySelector('.hm-feed-title').textContent, n.querySelector('.hm-feed-time').textContent, !!n.querySelector('.hm-feed-face > *')])");
    assert.deepEqual(rows.map(r => r[0]), ['item:i2', 'review:c9', 'item:i0', 'item:i-1'], 'The newest bot results, newest first');
    assert.ok(rows.every(r => r[4] && /^(now|\d+[mhd])$/.test(r[3])), 'Each row has a face and a short time');
    assert.deepEqual(rows.map(r => r[1]), ['a1', 'a2', 'a1', 'a2'], 'Each row names its bot');
    assert.ok(await js("document.querySelector('[data-home-section=botfeed] .hm-feedrow').getBoundingClientRect().height <= 60"), 'A result is one compact line');
    await recordGo('__feedGo', async () => {
      await click('[data-home-section=botfeed] .hm-feedrow[data-source-id="item:i2"]');
      await click('[data-home-section=botfeed] .hm-feedrow[data-source-id="review:c9"]');
      await click('[data-home-section=botfeed] .dashboard-section-header button');
    });
    assert.deepEqual(await js('window.__feedGo'), [
      { tab: 'botsShell', agentId: 'a1', attention: 'inbox', sourceId: 'item:i2' },
      { tab: 'botsShell', agentId: 'a2', attention: 'inbox', sourceId: 'review:c9' },
      { tab: 'botsHome' },
    ], 'A result opens its bot\'s report; the header opens Bots');
  };
  try {
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({halftone:true,mascot:true}))");
    await js("import('/static/js/layout.js').then(m => m.resetHomeLayout())");
    for (const clear of [false, true]) {
      demoState.empty = false; demoState.homeClear = clear;
      win.setContentSize(1440, 1000);
      await reload();
      await waitFor(clear ? "!document.querySelector('[data-home-section=needs], [data-home-section=working]')" : "!!document.querySelector('[data-home-section=needs] .hm-live-row') && !!document.querySelector('[data-home-section=working] .hm-live-row') && !!document.querySelector('[data-home-section=botfeed] .hm-feedrow')");
      await hero(false);
      await settle();
      assert.ok(await js(`(() => {
        const panel = document.querySelector('[data-home-section=system]');
        const title = panel.querySelector('h2').getBoundingClientRect();
        const details = panel.querySelector('.dashboard-section-header button').getBoundingClientRect();
        const chips = [...panel.querySelectorAll('.dashboard-system-chip')].map(n => n.getBoundingClientRect());
        const center = r => (r.top + r.bottom) / 2;
        return chips.length > 0 && title.right < chips[0].left && chips.at(-1).right < details.left &&
          chips.every(r => Math.abs(center(r) - center(title)) < 2) && Math.abs(center(details) - center(title)) < 2 &&
          panel.getBoundingClientRect().height < 56;
      })()`), 'Desktop Systems is a slim strip of status dots, title left and Details right');
      assert.ok(await js("[...document.querySelectorAll('[data-home-section=system] .dashboard-system-chip')].every(n => getComputedStyle(n.querySelector('.meta')).display === 'none' && n.title.includes(': '))"), 'Systems shows each name with its dot; the state is the tooltip');
      const ids = await sections();
      for (const id of ['needs', 'working', 'botfeed']) assert.equal(ids.includes(id), !clear, id + ' obeys its item gate');
      for (const id of ['chats', 'schedule']) assert.ok(ids.includes(id), id + ' remains present in all-clear with items');
      assert.ok(ids.includes('models'), 'Quota fixture has usage in both states');
      await tileChecks(clear);
      if (!clear) await feedChecks();
      await congruent(2);
      await capture(clear ? 'desktop-home-clear' : 'desktop-home');
      if (!clear) {
        await js("import('/static/js/layout.js').then(m => {const l=m.getLayout(); l.home=['chats',...l.home.filter(id=>id!=='chats')]; m.saveLayout(l)})");
        await delay(900); await congruent();
        await reload();
        assert.equal((await sections())[0], 'chats', 'Saved custom order survives reload');
        await congruent();
        await js("document.querySelector('.hm-customize').click()");
        await waitFor("!!document.querySelector('.hm-sheet')");
        await js("document.querySelector('[data-focus=\"models:toggle\"]').click()");
        assert.ok(!(await sections()).includes('models'), 'Customize can hide usage');
        await js("document.querySelector('[data-focus=\"botfeed:toggle\"]').click()");
        assert.ok(!(await sections()).includes('botfeed'), 'Customize can hide Bots activity');
        await js("document.querySelector('[data-focus=\"botfeed:toggle\"]').click()");
        assert.ok((await sections()).includes('botfeed'), 'and show it again');
        await congruent();
        await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
        await js("import('/static/js/layout.js').then(m => m.resetHomeLayout())");
        await reload();
      }
      win.setContentSize(390, 844); await delay(900); await settle();
      await hero(true);
      for (const patch of [{halftone:false}, {halftone:true,mode:'image'}, {mode:'shader'}]) {
        await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(patch)}))`);
        assert.ok(await js("getComputedStyle(document.querySelector('.hm-week .dashboard-core')).display === 'none'"), 'Off, Image and Flow give the phone a plain week surface');
      }
      await js("import('/static/js/appearance.js').then(m => m.updateAppearance({mode:'default',halftone:true}))");
      await delay(300);
      assert.ok(await js(`(() => {
        const panel = document.querySelector('[data-home-section=system]');
        return panel.querySelector('h2').getBoundingClientRect().bottom <= panel.querySelector('.dashboard-system-chips').getBoundingClientRect().top && panel.scrollWidth <= panel.clientWidth + 2;
      })()`), 'Phone Systems keeps its title above the wrapping statuses');
      assert.deepEqual(await sections(), clear ? ['models', 'chats', 'schedule', 'system'] : ['needs', 'botfeed', 'working', 'models', 'chats', 'schedule', 'system'], 'Phone uses the required section order');
      assert.ok(await js("[...document.querySelector('.dashboard-grid').children].every(n=>n.scrollWidth<=n.clientWidth+2) && document.querySelector('.hm-tiles').scrollWidth <= document.querySelector('.hm-tiles').clientWidth + 2"), 'Phone cards and tiles fit');
      await capture(clear ? 'mobile-home-clear' : 'mobile-home');
      // Mounting at phone width also has no hero, and the halftone draws though the banner waited in Home's parking spot
      // first (an in-view reading from there once left it blank; backgroundEffects.js wake re-observes after a move).
      await reload(); await hero(true);
    }
    // Only tiles with data: a source that does not answer draws no tile (no mail account, no bots).
    {
      const priorGlance = demoState.glance;
      try {
        win.setContentSize(1440, 900);
        demoState.glance = { notes_week: 0, due_today: 0, overdue: 0, docs_week: 0 };   // no mail key: no mail source
        await reload();
        assert.deepEqual(await tileIds(), ['needs', 'working', 'due', 'event', 'added'], 'No mail source, no mail tile');
        assert.ok(await js("!document.querySelector('[data-tile=due] .hm-tile-sub')"), 'Nothing overdue, no sub line');
        demoState.glance = {};   // the glance read answered with nothing
        await reload();
        assert.deepEqual(await tileIds(), ['needs', 'working', 'event'], 'Without the glance read only the other sources draw tiles');
        demoState.glance = null;   // the read failed
        await reload();
        assert.deepEqual(await tileIds(), ['needs', 'working', 'event'], 'A failed glance read draws no glance tiles');
      } finally {
        if (priorGlance === undefined) delete demoState.glance; else demoState.glance = priorGlance;
      }
    }
    // 2026-11-17: Review on a report opens that report and files it, so it leaves Home; Not now outlives a reload.
    {
      const priorLive = demoState.botsLive, priorAttention = demoState.botsAttention;
      const at = Date.now() / 1000;
      demoState.empty = false; demoState.homeClear = false; delete demoState.agentInboxGone;
      demoState.botsLive = true;
      demoState.botsAttention = { items: [
        { id: 'item:i1', kind: 'question', bot: 'a1', subject: "Ready for you: press 'Send' at example.com", body: 'The computer is ready.', at: at - 300, status: 'open', actions: ['reply', 'close'] },
        { id: 'item:i2', kind: 'report', bot: 'a1', subject: 'New postings', body: 'Two new remote roles match: Backend Engineer at Acme, Platform Engineer at Initech.', at: at - 3600, status: 'open', actions: ['reply', 'open'] }],
        feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] };
      try {
        await js("Object.keys(localStorage).filter(k => k.startsWith('kairos.notNow.v1')).forEach(k => localStorage.removeItem(k)); true");
        win.setContentSize(1440, 1000);
        await reload();
        const card = detail => `[...document.querySelectorAll('[data-home-section=needs] .hm-needrow')].find(n => n.textContent.includes(${JSON.stringify(detail)}))`;
        await waitFor(`!!(${card('New postings')}) && !!(${card('press')})`);
        await js(`${card('New postings')}.querySelector('.hm-need-actions button:first-child').click()`);
        await waitFor("document.querySelector('.bots-attn:not([hidden]) .bots-attn-read')?.dataset.id === 'item:i2'", 8000);
        assert.ok((await js("document.querySelector('.bots-attn .bots-attn-read').textContent")).includes('Backend Engineer at Acme'), 'Review opens the clicked report');
        for (let i = 0; i < 60 && !(demoState.botsAttention.prefs['item:i2']?.done); i++) await delay(50);
        assert.equal(demoState.botsAttention.items.find(i => i.id === 'item:i2').status, 'resolved', 'it is filed and its source closed');
        await js("import('/static/js/botsAttentionHost.js').then(m => m.closeAttention())");
        await navigate('home');
        await waitFor(`!!(${card('press')})`);
        await waitFor(`!(${card('New postings')})`, 8000);
        assert.ok(await js(`!(${card('New postings')})`), 'the report left Home');
        // The filed report still shows in Bots activity, as a finished result, and opens its report.
        await waitFor("!!document.querySelector('[data-home-section=botfeed] .hm-feedrow[data-source-id=\"item:i2\"]')", 8000);
        assert.equal(await js("document.querySelector('[data-home-section=botfeed] .hm-feedrow[data-source-id=\"item:i2\"] .hm-feed-dot')"), null, 'A filed result carries no new dot');
        // Not now: the question card goes, and stays gone after a reload.
        const pill = () => js("parseInt(document.querySelector('#rd-needs .rd-needs-count')?.textContent || '0', 10) || 0");
        const pillBefore = await pill();
        assert.ok(pillBefore >= 1, 'the sidebar pill counts the waiting question');
        await js(`${card('press')}.querySelector('.hm-need-actions button:nth-child(2)').click()`);
        await waitFor(`!(${card('press')})`, 6000);
        assert.ok((await js("Object.entries(localStorage).filter(([k]) => k.startsWith('kairos.notNow.v1')).map(([, v]) => v).join('')")).includes('inbox:i1'), 'Not now is kept in storage');
        await reload();
        await delay(1200);
        assert.ok(await js(`!(${card('press')})`), 'Not now survives a reload');
        assert.equal(await pill(), pillBefore - 1, 'and the sidebar pill honours it');
      } finally {
        await js("Object.keys(localStorage).filter(k => k.startsWith('kairos.notNow.v1')).forEach(k => localStorage.removeItem(k)); true");
        demoState.botsLive = priorLive; demoState.botsAttention = priorAttention; delete demoState.agentInboxGone;
        if (!priorAttention) delete demoState.botsAttention;
        if (priorLive === undefined) delete demoState.botsLive;
      }
    }
    // 2026-11-17: the layout. Home has the same side margin as the other tabs and no centred cap; three equal columns from
    // 1500px of Home's own width, two below, one on a phone; the Needs you card is a compact list.
    {
      const priorLive = demoState.botsLive, priorAttention = demoState.botsAttention;
      const at = Date.now() / 1000;
      demoState.empty = false; demoState.homeClear = false; delete demoState.agentInboxGone;
      demoState.botsLive = true;
      demoState.botsAttention = { items: [
        { id: 'item:i1', kind: 'question', bot: 'a1', subject: "Ready for you: press 'Send' at example.com", body: 'The computer is ready.', at: at - 300, status: 'open', actions: ['reply', 'close'] },
        { id: 'item:i2', kind: 'report', bot: 'a1', subject: 'New postings', body: 'Two new remote roles match: Backend Engineer at Acme, Platform Engineer at Initech.', at: at - 3600, status: 'open', actions: ['reply', 'open'] }],
        feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] };
      try {
        await js("Object.keys(localStorage).filter(k => k.startsWith('kairos.notNow.v1')).forEach(k => localStorage.removeItem(k)); true");
        const night = () => js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))");
        await night();
        const rows = () => js("document.querySelectorAll('[data-home-section=needs] .hm-needrow').length");
        // The title sits at the same height as Calendar's at every desktop width (compared unscrolled).
        const titleTop = sel => js(`(() => { document.getElementById('view-content').scrollTop = 0; const n = document.querySelector(${JSON.stringify(sel)}); return Math.round(n.getBoundingClientRect().top); })()`);
        const titleCheck = async w => {
          const home = await titleTop('.hm-heading h1');
          await navigate('calendar');
          await waitFor("document.getElementById('view-content').dataset.view === 'calendar' && !!document.querySelector('#view-content h2')");
          const cal = await titleTop('#view-content h2');
          await navigate('home');
          await waitFor("document.querySelectorAll('[data-home-section=needs] .hm-needrow').length === 3");
          await delay(600); await settle();
          assert.ok(Math.abs(home - cal) <= 6, `Home title top (${home}) matches Calendar (${cal}) at ${w}`);
          return home;
        };
        const sized = async (w, h) => { win.setContentSize(w, h); await delay(700); await settle(); };
        // Side padding: Home and Calendar read the same shared value, and Home has no centred cap.
        win.setContentSize(1920, 1080);
        await reload();
        await waitFor("document.querySelectorAll('[data-home-section=needs] .hm-needrow').length === 3", 15000);
        const pad = () => js("(() => { const c = getComputedStyle(document.getElementById('view-content')); return [c.paddingLeft, c.paddingRight].join(' '); })()");
        const homePad = await pad();
        const fit = await js(`(() => {
          const node = document.getElementById('view-content'), view = node.getBoundingClientRect(), grid = document.querySelector('.dashboard-grid').getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(node).paddingLeft);
          // The page scrollbar is not part of the content width.
          return { left: grid.left - view.left, right: view.left + node.clientLeft + node.clientWidth - grid.right, pad, home: document.querySelector('.hm-home').getBoundingClientRect().width };
        })()`);
        assert.ok(Math.abs(fit.left - fit.pad) <= 1 && Math.abs(fit.right - fit.pad) <= 1 && fit.home > 1500, 'Home has no centred cap at 1920: it fills the page between the side margins ' + JSON.stringify(fit));
        let b = await congruent(3);
        assert.ok(Math.max(...b.columns.map(c => c.at(-1).bottom)) - Math.min(...b.columns.map(c => c.at(-1).bottom)) <= 330, 'The three columns end within about a card of each other: ' + JSON.stringify(b.columns.map(c => Math.round(c.at(-1).bottom))));
        assert.ok(Math.max(...b.columns.map(c => c.length)) <= 3 && b.columns.every(c => c.length >= 1), 'No column is a single orphan beside tall ones');
        const week = b.cards.find(c => c.id === 'week');
        assert.ok(week.width < b.bounds.width / 2, 'This week is narrower than half of Home at 1920');
        const top1920 = await titleCheck('1920');
        await js("document.querySelector('.hm-heading')?.scrollIntoView({block:'start'})");
        await capture('desktop-home-1920');
        await navigate('calendar');
        await waitFor("document.getElementById('view-content').dataset.view === 'calendar'");
        assert.equal(await pad(), homePad, 'Home side padding equals Calendar side padding');
        await navigate('home');
        await waitFor("document.querySelectorAll('[data-home-section=needs] .hm-needrow').length === 3");
        // Two columns at 1440, one on a phone; a needs row is about 64px.
        await sized(1440, 900);
        assert.equal(await titleCheck('1440'), top1920, 'Home title top is the same at 1440 and 1920');
        b = await congruent(2);
        assert.ok(b.cards.find(c => c.id === 'week').width < b.bounds.width / 2, 'This week is narrower than half of Home at 1440: ' + Math.round(b.cards.find(c => c.id === 'week').width) + ' of ' + Math.round(b.bounds.width));
        assert.deepEqual(b.columns.flat().map(c => c.id), ['needs', 'botfeed', 'chats', 'schedule', 'week', 'working', 'models'], 'The board reads Needs you, Bots activity, Conversations, then Coming up, This week, Working now, Model usage');
        assert.ok(Math.max(...b.columns.map(c => c.at(-1).bottom)) - Math.min(...b.columns.map(c => c.at(-1).bottom)) <= 200, 'The two columns end within about a card of each other: ' + JSON.stringify(b.columns.map(c => Math.round(c.at(-1).bottom))));
        const heights = await js("[...document.querySelectorAll('[data-home-section=needs] .hm-needrow')].map(n => Math.round(n.getBoundingClientRect().height))");
        assert.equal(heights.length, 3);
        assert.ok(heights.every(h => h >= 56 && h <= 72), 'A needs row is at most about 72px tall at 1440, got ' + heights);
        assert.ok(await js("(() => { const h = document.querySelector('[data-home-section=chats] .dashboard-section-header h2').getBoundingClientRect(); return h.top >= 0 && h.top <= innerHeight + 400; })()"), 'Conversations starts within a screen and a half of the top');
        // Fewer words: the Needs you rows carry no per-row "Needs you" eyebrow (the card header says it).
        assert.ok(await js("![...document.querySelectorAll('[data-home-section=needs] .hm-needrow')].some(r => r.textContent.includes('Needs you'))"), 'Needs you rows drop the repeated eyebrow');
        // Row contents: the action first in tab order, then Not now; Mark done only on a report; target sizes.
        assert.deepEqual(await js("[...document.querySelectorAll('[data-home-section=needs] .hm-needrow')].map(r => [...r.querySelectorAll('button:not([tabindex=\"-1\"])')].map(b => b.textContent).join('|') + ' @ ' + r.querySelector('.hm-live-title').textContent)"),
          ['Answer|Not now @ Scout asked a question', 'Review|Not now|Mark done @ Scout sent a report', 'Review|Not now @ GitHub pushes is waiting'], 'Each row: the action, then Not now, then Mark done');
        assert.ok(await js("[...document.querySelectorAll('[data-home-section=needs] .hm-needrow .rd-pill')].every(b => { const r = b.getBoundingClientRect(); return r.height >= 32 && r.height <= 36; })"), 'Row buttons are 34px tall');
        assert.ok(await js("(() => { const b = document.querySelector('.hm-chiprow').getBoundingClientRect(); const faces = [...document.querySelectorAll('.hm-chiprow .hm-bot')]; return faces.length >= 2 && !document.querySelector('.hm-col-main .hm-botrow') && faces.every(f => f.getBoundingClientRect().top >= b.top - 1 && f.getBoundingClientRect().height <= 40); })()"), 'The bot faces sit in the chips row, small');
        assert.ok(await js("(() => { const t = document.querySelector('.hm-tiles').getBoundingClientRect(), c = document.querySelector('.hm-chiprow').getBoundingClientRect(), g = document.querySelector('.dashboard-grid').getBoundingClientRect(); return t.top >= c.bottom - 1 && g.top >= t.bottom; })()"), 'The tiles sit between the chips and the cards');
        assert.ok(await js("(() => { const l = document.querySelector('[data-home-section=models] .rd-usage-provider'); return !!l && !l.textContent.includes('Resets') && [...l.querySelectorAll('.rd-usage-window')].every(w => w.getBoundingClientRect().height <= 24); })()"), 'Model usage is one line per meter, with no visible reset text');
        await js("document.querySelector('.hm-heading')?.scrollIntoView({block:'start'})");
        await capture('desktop-home-1440');
        await sized(1180, 800);
        await congruent(2);
        await capture('desktop-home-1180');
        // Parchment.
        await sized(1440, 900);
        await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'color', color: '#f3eadb' }))");
        await delay(600); await settle();
        await js("document.querySelector('.hm-heading')?.scrollIntoView({block:'start'})");
        await capture('desktop-home-1440-parchment');
        await night(); await delay(400);
        // A phone: one column, 44px targets.
        win.setContentSize(390, 844); await delay(900); await settle();
        b = await js(board);
        assert.equal(b.columns.length, 1, 'One column on a phone: ' + JSON.stringify(b.lefts));
        assert.ok(await js("[...document.querySelectorAll('[data-home-section=needs] .hm-need-actions button')].every(b => { const r = b.getBoundingClientRect(); return r.height >= 43.5; })"), 'Phone needs buttons are 44px tall');
        assert.ok(await js("[...document.querySelectorAll('.hm-chiprow .hm-bot')].every(b => { const r = b.getBoundingClientRect(); return r.height >= 43.5 && r.width >= 43.5; })"), 'Phone bot faces are 44px targets');
        assert.ok(await js("[...document.querySelectorAll('.hm-needrow')].every(r => r.scrollWidth <= r.clientWidth + 2)"), 'A phone needs row fits');
        assert.ok(await js("(() => { const t = [...document.querySelectorAll('.hm-tile')]; const cols = new Set(t.map(n => Math.round(n.getBoundingClientRect().left))); return t.length >= 4 && cols.size === 2 && t.every(n => n.getBoundingClientRect().right <= innerWidth); })()"), 'Phone tiles sit two to a row');
        await js("document.querySelector('.hm-heading')?.scrollIntoView({block:'start'})");
        await capture('mobile-home-top');
        await js("document.querySelector('[data-home-section=needs]').scrollIntoView({block:'start'})");
        await capture('mobile-home-needs');
        // Mark done files the report and its row leaves Home.
        win.setContentSize(1440, 900); await delay(700); await settle();
        const rowOf = detail => `[...document.querySelectorAll('[data-home-section=needs] .hm-needrow')].find(n => n.textContent.includes(${JSON.stringify(detail)}))`;
        await js(`${rowOf('sent a report')}.querySelector('.hm-need-done').click()`);
        await waitFor(`!(${rowOf('sent a report')})`, 8000);
        for (let i = 0; i < 60 && demoState.botsAttention.items.find(i => i.id === 'item:i2').status !== 'resolved'; i++) await delay(50);
        assert.equal(demoState.botsAttention.items.find(i => i.id === 'item:i2').status, 'resolved', 'Mark done files the report and its row leaves Home');
        // Customize still hides and shows Needs you in the new arrangement, and Not now still sets a row aside.
        await js("document.querySelector('.hm-customize').click()");
        await waitFor("!!document.querySelector('.hm-sheet')");
        await js("document.querySelector('[data-focus=\"needs:toggle\"]').click()");
        assert.ok(!(await sections()).includes('needs'), 'Customize hides Needs you');
        await js("document.querySelector('[data-focus=\"needs:toggle\"]').click()");
        assert.ok((await sections()).includes('needs'), 'and shows it again');
        await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
        await delay(400);
        await js(`${rowOf('press')}.querySelector('.hm-need-actions button:nth-child(2)').click()`);
        await waitFor(`!(${rowOf('press')})`, 6000);
        assert.equal(await rows(), 1, 'Not now sets that row aside and the others stay');
      } finally {
        await js("Object.keys(localStorage).filter(k => k.startsWith('kairos.notNow.v1')).forEach(k => localStorage.removeItem(k)); true");
        demoState.botsLive = priorLive; demoState.botsAttention = priorAttention; delete demoState.agentInboxGone;
        if (!priorAttention) delete demoState.botsAttention;
        if (priorLive === undefined) delete demoState.botsLive;
        await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(original)}))`);
        await js("import('/static/js/layout.js').then(m => m.resetHomeLayout())");
      }
    }
    // Completely empty optional sections also disappear, including Model usage.
    demoState.empty = true; demoState.quotas = { providers: [] };
    win.setContentSize(1440, 900); await reload();
    assert.deepEqual(await sections(), ['system']);
    assert.deepEqual(await tileIds(), ['needs', 'working', 'due', 'added'], 'An empty install keeps only the tiles whose sources answered');
  } finally {
    demoState.empty = originalEmpty; demoState.homeClear = originalClear; demoState.quotas = originalQuotas;
    win.setContentSize(1440, 900);
    await js(`import('/static/js/layout.js').then(m => m.saveLayout(${JSON.stringify(layout)}))`);
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(original)}))`);
    await win.loadURL(base);
  }
};
