// Brand icons on the connector marks (feat/connector-logos, 2026-12-03), in the renderer against demo/fixtures.js
// (state.connectorAccounts: two Atlassian accounts, Google, a reply that used Atlassian, Google Calendar and Slack).
// Run: node scripts/run-electron-test.cjs ui-smoke --bots-connector-logos-only (and --bots-only, and the full run).
// Covers, in Night and Parchment at desktop (1440) and phone (390) widths, with screenshots:
// - the chips and the + > Connectors rows draw Simple Icons files from the app's own folder (Atlassian, Google Calendar,
//   Google) in a mask, and Slack, which Simple Icons does not have, keeps its initial on its colour;
// - every icon file the page asks for loads (200, an image), nothing is requested from another site;
// - a brand colour that would not read on the current look gives way to the theme's ink (Atlassian's dark blue on Night),
//   and keeps its own colour where it does read (on Parchment);
// - a sheet of every bundled icon at both sizes, in the current look, to look at.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, navigate, base }) => {
  const q = JSON.stringify;
  const look = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-input') && !!document.querySelector('#chat-messages .msg-connectors')", 15000);
  };
  const openPopup = async () => {
    await js('document.body.click(); true');
    await js("document.querySelector('#overflow-plus-btn').click(); true");
    await js("[...document.querySelectorAll('#overflow-menu .overflow-menu-item')].find(b => ['Manage connectors', 'Connectors'].includes(b.querySelector(':scope > span')?.textContent.trim()) && b.getClientRects().length).click(); true");
    await waitFor("!!document.querySelector('.connectors-popover .connectors-row')");
    await delay(350);
  };
  const marks = selector => js(`[...document.querySelectorAll(${q(selector)})].map(n => ({ logo: n.classList.contains('is-logo'), initial: n.classList.contains('is-initial'),
    src: (n.style.getPropertyValue('--cm-logo').match(/url\\('([^']+)'\\)/) || [])[1] || '', dark: n.classList.contains('cm-dark'), light: n.classList.contains('cm-light'),
    bg: getComputedStyle(n).backgroundColor, text: n.textContent }))`);

  const restore = await isolateBotsCheck({ js, demoState }, { botsConnections: undefined });
  demoState.connectorAccounts = true;
  try {
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      for (const mode of ['night', 'default']) {
        const name = mode === 'default' ? 'parchment' : 'night';
        const where = `${size} ${name}`;
        win.setContentSize(width, height); await delay(400);
        await look(mode);
        await openChat();

        // The chips: Atlassian, Google Calendar (icons), Slack (no icon: its initial).
        const chips = await marks('#chat-messages .msg-connectors .connector-chip .connector-mark');
        assert.equal(chips.length, 3, `${where}: three chip marks`);
        assert.ok(chips[0].logo && chips[0].src === '/static/vendor/simple-icons/atlassian.svg', `${where}: Atlassian draws its Simple Icons file (${JSON.stringify(chips[0])})`);
        assert.ok(chips[1].logo && chips[1].src === '/static/vendor/simple-icons/googlecalendar.svg', `${where}: Google Calendar draws its file`);
        assert.ok(chips[2].initial && chips[2].text === 'S' && !chips[2].logo, `${where}: Slack has no icon in Simple Icons and keeps its initial`);
        // Contrast: Atlassian blue is dark (cm-dark): ink on Night, its own blue on Parchment. Google Calendar's blue reads on both.
        assert.ok(chips[0].dark && !chips[0].light, `${where}: Atlassian blue is marked as a dark colour`);
        if (name === 'night') assert.notEqual(chips[0].bg, 'rgb(0, 82, 204)', `${where}: dark blue gives way to the theme's ink on Night`);
        else assert.equal(chips[0].bg, 'rgb(0, 82, 204)', `${where}: Atlassian keeps its official blue on Parchment`);
        assert.equal(chips[1].bg, 'rgb(66, 133, 244)', `${where}: Google Calendar keeps its blue on both looks`);

        // The popover rows.
        await openPopup();
        const rows = await marks('.connectors-popover .connectors-row .connector-mark');
        assert.ok(rows.length >= 5, `${where}: every row has a mark`);
        assert.ok(rows.filter(r => r.logo).length >= 2, `${where}: Atlassian and Google draw brand icons`);
        assert.ok(rows.every(r => !r.logo || /^\/static\/vendor\/simple-icons\/[a-z0-9]+\.svg$/.test(r.src)), `${where}: icons come from the app's own folder`);
        // Notion and Sentry draw their Simple Icons file; Local files, which is no brand, draws the built-in folder (not the plug).
        const byTitle = await js(`Object.fromEntries([...document.querySelectorAll('.connectors-popover .connectors-row')].filter(r => r.querySelector('.connector-mark')).map(r => [r.querySelector('strong').textContent,
          { src: (r.querySelector('.connector-mark').style.getPropertyValue('--cm-logo').match(/url\\('([^']+)'\\)/) || [])[1] || '', glyph: r.querySelector('.connector-mark').classList.contains('is-glyph') }]))`);
        assert.equal(byTitle.Notion?.src, '/static/vendor/simple-icons/notion.svg', `${where}: Notion draws its file (${JSON.stringify(byTitle.Notion)})`);
        assert.equal(byTitle.Sentry?.src, '/static/vendor/simple-icons/sentry.svg', `${where}: Sentry draws its file`);
        assert.ok(byTitle['Local files']?.glyph, `${where}: Local files draws the folder glyph`);
        await capture(`connector-logos-popup-${size}-${name}`);
        await js("document.body.click(); true");
        await openChat();
        await js("document.querySelector('#chat-messages .msg-connectors').scrollIntoView({ block: 'center' }); true");
        await capture(`connector-logos-chips-${size}-${name}`);
      }
    }

    // Every icon file loads from the app, as an image, and nothing is asked of another site.
    const loaded = await js(`import('/static/js/connectorIcons.js').then(async m => {
      const bad = []; for (const slug of new Set(Object.values(m.ICONS).map(v => v[0]))) {
        const r = await fetch('/static/vendor/simple-icons/' + slug + '.svg'); if (!r.ok || !/image\\/svg/.test(r.headers.get('content-type') || '')) bad.push(slug); }
      return { bad, count: new Set(Object.values(m.ICONS).map(v => v[0])).size,
        foreign: performance.getEntriesByType('resource').map(e => e.name).filter(n => /simple-icons|simpleicons/.test(n) && !n.startsWith(location.origin)) }; })`);
    assert.deepEqual(loaded.bad, [], 'every icon file is served as an SVG');
    assert.ok(loaded.count >= 60, `at least 60 icon files (${loaded.count})`);
    assert.deepEqual(loaded.foreign, [], 'no icon is fetched from another site');

    // A sheet of every bundled icon, 30 px and 18 px, in each look.
    for (const mode of ['night', 'default']) {
      win.setContentSize(1440, 900); await look(mode);
      await js(`import('/static/js/connectorMarks.js').then(async m => { const i = await import('/static/js/connectorIcons.js');
        document.getElementById('logo-sheet')?.remove();
        const sheet = document.createElement('div'); sheet.id = 'logo-sheet';
        sheet.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;padding:24px;background:var(--bg);color:var(--text);display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;font:12px system-ui';
        const seen = new Set();
        for (const [key, [slug]] of Object.entries(i.ICONS)) { if (seen.has(slug)) continue; seen.add(slug);
          const cell = document.createElement('div'); cell.style.cssText = 'display:flex;align-items:center;gap:8px';
          cell.append(m.connectorMark({ mark: key }, 30), m.connectorMark({ mark: key }, 18)); cell.append(slug); sheet.append(cell); }
        for (const key of i.FALLBACKS.slice(0, 12)) { const cell = document.createElement('div'); cell.style.cssText = 'display:flex;align-items:center;gap:8px';
          cell.append(m.connectorMark({ mark: key, color: '#6B7280', name: key }, 30), m.connectorMark({ mark: key, color: '#6B7280', name: key }, 18)); cell.append(key + ' (fallback)'); sheet.append(cell); }
        document.body.append(sheet); })`);
      await delay(600);
      await capture(`connector-logos-sheet-${mode === 'default' ? 'parchment' : 'night'}`);
      await js("document.getElementById('logo-sheet')?.remove(); true");
    }
  } finally {
    win.setContentSize(1440, 900);
    await look('night').catch(() => {});
    delete demoState.connectorAccounts;
    await restore();
  }
};
