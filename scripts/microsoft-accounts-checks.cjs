// Microsoft 365 accounts (static/js/microsoftAccounts.js, 2026-12-03), in the renderer against demo/fixtures.js.
// Run: node scripts/run-electron-test.cjs ui-smoke --microsoft-only (and the full run, part 1, with the Library tab).
// Covers, in Library > Microsoft 365 at desktop and phone widths in Night and Parchment: the one-time app registration
// form (a bad id refused, a good one saved and the form gone); two accounts with their Mail, Calendar and Files switches;
// the university account's "needs admin approval" note that names it; a switch Microsoft already granted turns off in
// place, one it has not asks Microsoft in the system browser (never inside the app); Add account sends the chosen
// permissions and the address hint and opens Microsoft's page outside; the code sign-in shows its code; nothing scrolls
// sideways and phone targets are 44 px. Then Settings > Connectors shows the same panel as a card (Bots lane on).
const assert = require('node:assert/strict');

module.exports = async ({ js, waitFor, capture, navigate, overflow, writes, demoState, win, delay, label = '' }) => {
  const pause = delay || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) throw new Error('missing ' + ${JSON.stringify(selector)}); n.click(); return true; })()`);
  const fill = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const lastWrite = (method, pattern) => [...writes].reverse().find(w => w.method === method && pattern.test(w.path));
  const opened = () => js('window.__msOpened || []');
  const library = async () => {
    await navigate('library', { section: 'microsoft' });
    await waitFor("!!document.querySelector('.ms365-library .ms365-title') && !/Loading/.test(document.querySelector('.ms365-library').textContent)", 15000);
  };
  // Settings closes the way each width shows it: the desktop window's Close, the phone page's Back (twice from a page).
  const closeSettings = async () => {
    const open = "!!document.querySelector('.settings-mobile-page, .modal-backdrop:not(.hidden) .settings-window')";
    for (let i = 0; i < 3 && await js(open); i++) {
      await js("(document.querySelector('.settings-mobile-back') || document.querySelector(\".settings-titlebar-btn[title='Close']\"))?.click(); true");
      await pause(300);
    }
    await waitFor("!" + open.slice(2));
  };
  const sideways = () => js("(() => { const v = document.querySelector('#view-content'); return v ? v.scrollWidth - v.clientWidth : 0; })()");

  await js(`window.__msOpened = []; window.__msHadJarvis = !!window.jarvis; window.jarvis = window.jarvis || {}; window.__msBrowser = window.jarvis.browser;
    window.jarvis.browser = { ...(window.jarvis.browser || {}), openExternal: async url => { window.__msOpened.push(String(url)); return { ok: true }; } }; true`);
  const saved = demoState.microsoft;
  try {
    // -- First run: the app registration -------------------------------------------------------------------------------------
    demoState.microsoft = { configured: false, client_id: '', tenant: 'common', redirect_uri: 'http://localhost/api/microsoft/oauth/callback', accounts: [], blocked: [], defaultId: null };
    await library();
    assert.match(await js("document.querySelector('.ms365-library').textContent"), /Set up Microsoft 365/, label + ' unconfigured shows the setup');
    assert.match(await js("document.querySelector('.ms365-steps').textContent"), /http:\/\/localhost\/api\/microsoft\/oauth\/callback/, label + ' the redirect to register is shown');
    assert.ok(!await js("!!document.querySelector('[data-act=ms-sign-in]')"), label + ' no sign-in before a registration');
    await fill('[data-field=ms-client-id]', 'not-a-guid');
    await click('[data-act=ms-save-app]');
    await waitFor("[...document.querySelectorAll('.toast.error')].some(t => /Application \\(client\\) ID/.test(t.textContent))");
    assert.ok(!await js("!!document.querySelector('[data-act=ms-edit-app]')"), label + ' a bad id is not saved');
    await fill('[data-field=ms-client-id]', '11111111-2222-4333-8444-555555555555');
    await fill('[data-field=ms-tenant]', 'organizations');
    await click('[data-act=ms-save-app]');
    await waitFor("!!document.querySelector('[data-act=ms-edit-app]')");
    assert.deepEqual(JSON.parse(lastWrite('PUT', /\/api\/microsoft\/app$/).body), { client_id: '11111111-2222-4333-8444-555555555555', tenant: 'organizations' });
    assert.ok(await js("!!document.querySelector('[data-act=ms-sign-in]')"), label + ' a saved registration offers Sign in with Microsoft');

    // -- Two accounts and their switches -------------------------------------------------------------------------------------
    delete demoState.microsoft;
    await library();
    await waitFor("document.querySelectorAll('.ms365-library .ms365-account').length === 2");
    assert.deepEqual(await js("[...document.querySelectorAll('.ms365-account strong')].map(n => n.textContent)"), ['demo@company.example', 'demo@university.example']);
    const note = await js("document.querySelector('[data-account=msa_school] [data-note=admin]')?.textContent || ''");
    assert.match(note, /Needs admin approval: demo@university\.example/, label + ' the admin note names the account');
    assert.ok(await js("!!document.querySelector('[data-account=msa_school] [data-act=ms-reconnect]')"), label + ' a blocked account offers Reconnect');
    const switches = await js("Object.fromEntries([...document.querySelectorAll('[data-account=msa_company] .ms365-switch')].map(n => [n.dataset.capability, n.getAttribute('aria-checked')]))");
    assert.deepEqual(switches, { mail_read: 'true', mail_write: 'false', mail_send: 'true', calendar_read: 'true', calendar_write: 'false', files_read: 'true', files_write: 'false' });
    // A granted switch turns off here.
    await click('[data-account=msa_company] [data-capability=mail_send]');
    await waitFor("document.querySelector('[data-account=msa_company] [data-capability=mail_send]')?.getAttribute('aria-checked') === 'false'");
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/accounts\/msa_company\/switch$/).body), { capability: 'mail_send', enabled: false });
    // One Microsoft never granted asks Microsoft, in the system browser.
    const before = (await opened()).length;
    await click('[data-account=msa_company] [data-capability=files_write]');
    await waitFor(`(window.__msOpened || []).length > ${before}`);
    assert.match((await opened()).at(-1), /^https:\/\/login\.microsoftonline\.test\//, label + ' the consent page opens outside the app');
    assert.equal(await js("document.querySelector('[data-account=msa_company] [data-capability=files_write]').getAttribute('aria-checked')"), 'false', label + ' not on until Microsoft grants it');
    assert.ok(await js("!!document.querySelector('[data-act=ms-stop-waiting]')"), label + ' a wait for Microsoft can be stopped');
    await click('[data-act=ms-stop-waiting]');
    await click('[data-account=msa_company] [data-capability=mail_send]');   // back on for the pictures
    await waitFor("document.querySelector('[data-account=msa_company] [data-capability=mail_send]')?.getAttribute('aria-checked') === 'true'", 15000);

    // -- Add account: browser and code --------------------------------------------------------------------------------------
    await fill('[data-field=ms-hint]', 'new.person@university.example');
    await js("document.querySelector('[data-pick=files_read]').click()");
    const opens = (await opened()).length;
    await click('[data-act=ms-sign-in]');
    await waitFor(`(window.__msOpened || []).length > ${opens}`);
    assert.deepEqual(JSON.parse(lastWrite('POST', /\/api\/microsoft\/oauth\/start$/).body),
      { capabilities: ['mail_read', 'calendar_read'], login_hint: 'new.person@university.example' });
    await waitFor("!!document.querySelector('[data-act=ms-stop-waiting]')");
    assert.match(await js("document.querySelector('[data-act=ms-sign-in]').textContent"), /Waiting for Microsoft/, label + ' it says it waits for Microsoft');
    await click('[data-act=ms-stop-waiting]');
    await click('[data-act=ms-code]');
    await waitFor("document.querySelector('.ms365-code')?.textContent === 'KAIR-0SDM'", 15000);
    await js("[...document.querySelectorAll('.ms365-device button')].find(b => b.textContent === 'Cancel').click()");

    // -- Both looks, desktop and phone ----------------------------------------------------------------------------------------
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      for (const mode of ['night', 'default']) {
        win.setContentSize(width, height);
        await look(mode);
        await pause(250);
        await library();
        await waitFor("document.querySelectorAll('.ms365-library .ms365-account').length === 2");
        const where = `${size} ${mode === 'default' ? 'parchment' : 'night'}`;
        assert.deepEqual(await overflow(), [], `${where}: Library > Microsoft 365 fits`);
        assert.ok(await sideways() <= 1, `${where}: no sideways scroll`);
        if (size === 'phone') {
          const short = await js("[...document.querySelectorAll('.ms365 .ms365-switch, .ms365 .btn')].filter(n => n.offsetParent && n.getBoundingClientRect().height < 43.5).map(n => n.textContent + ' ' + Math.round(n.getBoundingClientRect().height))");
          assert.deepEqual(short, [], `${where}: every switch and button is big enough to tap`);
          assert.ok(await js("!!document.querySelector('.library-phone-sections [data-library-section=microsoft]')"), `${where}: the phone chips include Microsoft`);
        }
        const drawn = await js("(() => { const c = getComputedStyle(document.querySelector('.ms365-switch.on')).borderColor; return !!c && c !== 'rgba(0, 0, 0, 0)'; })()");
        assert.ok(drawn, `${where}: switches are drawn`);
        await capture?.(`microsoft-library-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
      }
    }
    win.setContentSize(1440, 900);
    await look('night');

    // -- Settings > Connectors: the same panel as a card (Bots lane on, as the Connectors page needs) -------------------------
    {
      const { isolateBotsCheck } = require('./bots-check-support.cjs');
      const restore = await isolateBotsCheck({ js, demoState }, { botsConnections: undefined });
      try {
        demoState.botsLive = true; demoState.isAdmin = true;
        for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
          for (const mode of ['night', 'default']) {
            win.setContentSize(width, height);
            await look(mode);
            // The app's own way in: the window on a desktop, the full page on a phone (opening the window at phone width
            // would pin it that narrow for every later Settings check).
            await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings', section: 'connections' } })); true");
            await waitFor("document.querySelectorAll('.ms365-settings .ms365-account').length === 2", 20000);
            const where = `settings ${size} ${mode === 'default' ? 'parchment' : 'night'}`;
            assert.match(await js("document.querySelector('.ms365-settings .ms365-app-line').textContent"), /App registration/, `${where}: the registration line`);
            const off = await js("(() => { const h = document.querySelector('.settings-mobile-page .bots-settings-host, .modal-backdrop:not(.hidden) .bots-settings-host') || document.querySelector('.settings-mobile-page') || document.scrollingElement; return h.scrollWidth - h.clientWidth; })()");
            assert.ok(off <= 1, `${where}: no sideways scroll (${off}px)`);
            await js("document.querySelector('.ms365-card').scrollIntoView({ block: 'start' })");
            await capture?.(`microsoft-settings-${size}-${mode === 'default' ? 'parchment' : 'night'}`);
            await closeSettings();
          }
        }
      } finally {
        await closeSettings().catch(() => {});
        win.setContentSize(1440, 900);
        // Leave the Settings window unpinned, so the next check sizes it afresh for the desktop.
        await js("(() => { const w = document.querySelector('.settings-window'); if (w) { delete w.dataset.pinned; for (const p of ['position', 'left', 'top', 'width', 'height', 'maxWidth', 'maxHeight']) w.style[p] = ''; } return true; })()").catch(() => {});
        await look('night').catch(() => {});
        await restore();
      }
    }
  } finally {
    if (saved === undefined) delete demoState.microsoft; else demoState.microsoft = saved;
    await js('(() => { if (window.__msHadJarvis) window.jarvis.browser = window.__msBrowser; else delete window.jarvis; return true; })()').catch(() => {});
  }
};
