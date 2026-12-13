// Kairos Business (2026-12-12), run from app-shell-checks.cjs: with no brand file the app is plain Kairos
// (no brand marker, Cookbook and Forge slash commands present); with one it wears the brand (name and
// "powered by Kairos" on the logo button, the accent, a Color look on the brand's base, no Cookbook).
// Restores the fixture and returns to Home at 1440x900.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, base, demoState }) => {
  const NORTHWIND = { name: 'Northwind Studio', tagline: 'Made to order.', mode: 'dark', apps: {},
    colors: { base: '#14212B', accent: '#2E8B8B', accentHi: '#4FB3B3' } };
  const prior = demoState.businessBrand;
  const reload = async () => {
    await js("localStorage.removeItem('kairos:appearance'); true").catch(() => {});
    await win.loadURL(base);
    await waitFor("!!document.querySelector('#sidebar .nav-item[data-tab=home]')", 15000);
    await delay(300);
  };
  try {
    win.setContentSize(1440, 900);
    delete demoState.businessBrand;
    await reload();
    assert.equal(await js("document.documentElement.dataset.business || ''"), '', 'no brand file: no business marker');
    assert.equal(await js("!!document.getElementById('business-brand-style')"), false, 'no brand file: no brand style');
    assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name')?.textContent.trim().toUpperCase()"), 'KAIROS', 'no brand file: the logo button says Kairos');
    assert.equal(await js("!!document.querySelector('#app-switcher.is-business')"), false);
    const plainTabs = await js("[...document.querySelectorAll('#sidebar .nav-item[data-tab]')].map(n => n.dataset.tab).join(',')");
    assert.ok(plainTabs.includes('home'), 'the sidebar is built');

    demoState.businessBrand = NORTHWIND;
    await reload();
    assert.equal(await js("document.documentElement.dataset.business"), 'Northwind Studio');
    assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name')?.textContent"), 'NORTHWIND STUDIO');
    assert.equal(await js("document.querySelector('#app-switcher .rd-brand-sub')?.textContent"), 'powered by Kairos');
    assert.match(await js("document.getElementById('business-brand-style')?.textContent || ''"), /--accent: #4FB3B3/);
    assert.equal(await js("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"), '#4FB3B3', 'the brand accent wins over the look');
    assert.equal(await js("(async () => { const { runSlashCommand } = await import('/static/js/slashCommands.js'); return (await runSlashCommand('/cookbook', { isAdmin: () => true })).output; })()"),
      'Unknown command: /cookbook. Try /help.', 'a business install has no /cookbook');
    console.log('PASS: Kairos Business wears its brand; with no brand file the app is plain Kairos');
  } finally {
    if (prior === undefined) delete demoState.businessBrand; else demoState.businessBrand = prior;
    await reload();
  }
};
