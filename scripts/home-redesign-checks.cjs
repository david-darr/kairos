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
    // The hero sits under the two columns, and its halftone paints (an in-view effect) once it is on screen:
    // keep scrolling it into view while waiting (the cards above it are still filling in).
    await waitFor("(document.querySelector('.dashboard-hero')?.scrollIntoView({block:'center'}), !!document.querySelector('.dashboard-core')?.classList.contains('is-dithered') && !!document.querySelector('.dashboard-core canvas'))");
    await delay(900); // Initial stagger has finished before comparing edges.
    await settle(); // ...and is verified, not assumed.
    await js("document.querySelector('.hm-heading')?.scrollIntoView({block:'start'})"); // back to the top for the pictures
  };
  const sections = () => js("[...document.querySelectorAll('.dashboard-grid [data-home-section]')].map(n => n.dataset.homeSection)");
  // 2026-11-17: Home is two columns (main, then a 340px side column), then the hero and This week side by
  // side, then Systems. Every row still fills the grid edge to edge; rows of cards share top and bottom edges,
  // the two columns share a top and may differ in height.
  const congruent = async () => {
    await settle();
    const result = await js(`(() => {
      const grid = document.querySelector('.dashboard-grid'), bounds = grid.getBoundingClientRect();
      const rows = [];
      for (const node of grid.children) {
        if (!node.getClientRects().length) continue;
        const r = node.getBoundingClientRect();
        let row = rows.find(row => Math.abs(row[0].top - r.top) <= 2);
        if (!row) rows.push(row = []);
        row.push({top:r.top, bottom:r.bottom, left:r.left, right:r.right, col:node.classList.contains('hm-col'), width:r.width});
      }
      const filled = rows.every(row => Math.abs(Math.min(...row.map(r=>r.left)) - bounds.left) <= 2 && Math.abs(Math.max(...row.map(r=>r.right)) - bounds.right) <= 2);
      const equal = rows.every(row => row.some(r => r.col) || row.every(r=>Math.abs(r.top-row[0].top)<=2 && Math.abs(r.bottom-row[0].bottom)<=2));
      const sideNode = grid.querySelector('.hm-col-side'), mainNode = grid.querySelector('.hm-col-main');
      const two = sideNode.getClientRects().length > 0 && mainNode.getClientRects().length > 0;
      return { filled, equal, side: two ? sideNode.getBoundingClientRect().width : 340 };
    })()`);
    assert.ok(result.filled, 'Every desktop row fills the grid edge to edge');
    assert.ok(result.equal, 'Rows of cards share top/bottom edges within 2px');
    assert.ok(Math.abs(result.side - 340) <= 2, 'The side column is 340px wide, got ' + result.side);
  };
  const hero = async phone => {
    if (phone) {
      assert.ok(await js(`(() => {
        const grid = document.querySelector('.dashboard-grid'), week = grid.querySelector('.hm-week');
        return !document.querySelector('.dashboard-hero, kairos-mascot[follow-pointer]') && grid.firstElementChild === week &&
          !!week.querySelector('.dashboard-core.is-dithered canvas') && week.querySelector('.dashboard-core').dataset.halftoneSrc;
      })()`), 'Phone starts with the week and its Home halftone, without a hero or following eyes');
      assert.ok(await js(`(() => {
        const week = document.querySelector('.hm-week').getBoundingClientRect();
        const wash = getComputedStyle(document.querySelector('.hm-week .dashboard-core'), '::after').backgroundImage;
        return Math.abs(week.left - 20) < 2 && Math.abs(innerWidth - week.right - 20) < 2 && wash.includes('90deg') && wash.includes('55%');
      })()`), 'Phone uses 20px gutters and the horizontal mockup wash');
    } else {
      assert.ok(await js(`(() => {
      const hero = document.querySelector('.dashboard-grid > .dashboard-hero');
      const labels = [...hero.querySelectorAll('.dashboard-actions button')].map(n=>n.textContent);
      return labels.some(s=>s.includes('Start a conversation')) && labels.some(s=>s.includes('Explore your vault')) &&
        !!hero.querySelector('.dashboard-core canvas') && !!hero.querySelector('kairos-mascot[follow-pointer]') &&
        !hero.querySelector('.dashboard-stats, .hm-week-stats, .dashboard-system-pill, .dashboard-next');
    })()`), 'Desktop preserves the original hero, both actions and opted-in Kip');
    assert.ok(await js(`(() => {
      const h = document.querySelector('.dashboard-hero').getBoundingClientRect();
      const k = document.querySelector('.dashboard-mascot').getBoundingClientRect();
      return Math.abs(k.top-h.top-23)<=2 && Math.abs(h.right-k.right-25)<=2 && Math.abs(k.height-72)<=2;
    })()`), 'Kip stays at the top-right corner at the intended size');
      assert.ok(await js("!document.querySelector('.hm-week .dashboard-core, .hm-week canvas')"), 'Desktop week has no picture');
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
  try {
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({halftone:true,mascot:true}))");
    await js("import('/static/js/layout.js').then(m => m.resetHomeLayout())");
    for (const clear of [false, true]) {
      demoState.empty = false; demoState.homeClear = clear;
      win.setContentSize(1440, 1000);
      await reload();
      await waitFor(clear ? "!document.querySelector('[data-home-section=needs], [data-home-section=working]')" : "!!document.querySelector('[data-home-section=needs] .hm-live-row') && !!document.querySelector('[data-home-section=working] .hm-live-row')");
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
          panel.getBoundingClientRect().height < 80;
      })()`), 'Desktop Systems is a slim centered strip, title left and Details right');
      const ids = await sections();
      for (const id of ['needs', 'working']) assert.equal(ids.includes(id), !clear, id + ' obeys its item gate');
      for (const id of ['chats', 'schedule']) assert.ok(ids.includes(id), id + ' remains present in all-clear with items');
      assert.ok(ids.includes('models'), 'Quota fixture has usage in both states');
      await congruent();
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
      assert.deepEqual(await sections(), clear ? ['models', 'chats', 'schedule', 'system'] : ['needs', 'working', 'models', 'chats', 'schedule', 'system'], 'Phone uses the required section order');
      assert.ok(await js("[...document.querySelector('.dashboard-grid').children].every(n=>n.scrollWidth<=n.clientWidth+2)"), 'Phone cards fit');
      await capture(clear ? 'mobile-home-clear' : 'mobile-home');
      // Mounting at phone width also has no hero, and the halftone draws though the banner waited in Home's parking spot
      // first (an in-view reading from there once left it blank; backgroundEffects.js wake re-observes after a move).
      await reload(); await hero(true);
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
        const card = detail => `[...document.querySelectorAll('[data-home-section=needs] .hm-needcard')].find(n => n.textContent.includes(${JSON.stringify(detail)}))`;
        await waitFor(`!!(${card('New postings')}) && !!(${card('press')})`);
        await js(`${card('New postings')}.querySelector('.rd-needs-actions button:last-child').click()`);
        await waitFor("document.querySelector('.bots-attn:not([hidden]) .bots-attn-read')?.dataset.id === 'item:i2'", 8000);
        assert.ok((await js("document.querySelector('.bots-attn .bots-attn-read').textContent")).includes('Backend Engineer at Acme'), 'Review opens the clicked report');
        for (let i = 0; i < 60 && !(demoState.botsAttention.prefs['item:i2']?.done); i++) await delay(50);
        assert.equal(demoState.botsAttention.items.find(i => i.id === 'item:i2').status, 'resolved', 'it is filed and its source closed');
        await js("import('/static/js/botsAttentionHost.js').then(m => m.closeAttention())");
        await navigate('home');
        await waitFor(`!!(${card('press')})`);
        await waitFor(`!(${card('New postings')})`, 8000);
        assert.ok(await js(`!(${card('New postings')})`), 'the report left Home');
        // Not now: the question card goes, and stays gone after a reload.
        const pill = () => js("parseInt(document.querySelector('#rd-needs .rd-needs-count')?.textContent || '0', 10) || 0");
        const pillBefore = await pill();
        assert.ok(pillBefore >= 1, 'the sidebar pill counts the waiting question');
        await js(`${card('press')}.querySelector('.rd-needs-actions button:first-child').click()`);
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
    // Completely empty optional sections also disappear, including Model usage.
    demoState.empty = true; demoState.quotas = { providers: [] };
    win.setContentSize(1440, 900); await reload();
    assert.deepEqual(await sections(), ['system']); await congruent();
  } finally {
    demoState.empty = originalEmpty; demoState.homeClear = originalClear; demoState.quotas = originalQuotas;
    win.setContentSize(1440, 900);
    await js(`import('/static/js/layout.js').then(m => m.saveLayout(${JSON.stringify(layout)}))`);
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(original)}))`);
    await win.loadURL(base);
  }
};
