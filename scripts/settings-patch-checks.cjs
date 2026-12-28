const assert = require('node:assert/strict');

module.exports = async function settingsPatchChecks({ js, win, waitFor, delay, capture }) {
  const open = section => js(`import('/static/js/views/settings.js').then(m => m.openSettingsWindow('${section}'))`);
  const close = () => js(`document.querySelector('.settings-titlebar-btn[title="Close"]').click()`);
  const fits = async label => {
    await delay(250);
    const box = await js(`(() => { const p = document.querySelector('.settings-window'), r = p.getBoundingClientRect();
      return { width:r.width, height:r.height, x:r.left, y:r.top, right:r.right, bottom:r.bottom, W:innerWidth, H:innerHeight }; })()`);
    assert.ok(box.width >= 450 && box.height >= 300, label + ' has usable dimensions ' + JSON.stringify(box));
    assert.ok(box.x >= 0 && box.y >= 0 && box.right <= box.W + 1 && box.bottom <= box.H + 1, label + ' fits viewport ' + JSON.stringify(box));
  };
  win.setContentSize(1440, 900); await open('add-models'); await fits('initial open');
  await close(); await delay(250); win.setContentSize(900, 620); await delay(150);
  await open('add-models'); await fits('closed resize reopen');
  // Recover users already affected by the earlier zero-size bug.
  await js(`{ const p=document.querySelector('.settings-window'); p.style.width='0px'; p.style.height='0px'; }`);
  await close(); await delay(250); await open('add-models'); await fits('legacy zero rect recovery');
  await js(`document.querySelector('.settings-titlebar-btn[title="Minimize"]').click()`);
  await delay(250); win.setContentSize(820, 510); await delay(150);
  await js("document.querySelector('.settings-minimized-pill').click()"); await fits('minimized resize restore');
  await js("document.documentElement.style.setProperty('--window-controls-h','36px')");
  win.setContentSize(850, 510); await delay(150); await fits('titlebar reserved');
  assert.ok(await js("document.querySelector('.settings-window').getBoundingClientRect().top >= 36"), 'reserves desktop titlebar');
  await js("document.documentElement.style.removeProperty('--window-controls-h')");
  const button = await js(`(() => { const b=document.querySelector('.model-setup-start'), row=b.closest('.set-row'), r=b.getBoundingClientRect();
    return { width:r.width, parent:row.clientWidth, inside:!!b.closest('.set-row-control'), height:r.height }; })()`);
  assert.ok(button.inside && button.width < button.parent && button.height < 80, 'model setup is a natural-size padded action');
  await open('connections'); await waitFor("!!document.querySelector('.bots-conn-add')"); await delay(250);
  assert.ok(await js("[...document.querySelectorAll('.bots-conn-item')].every(r => r.scrollWidth <= r.clientWidth + 2)"), 'MCP actions fit narrow Settings rows');
  // The Add button moved from the header into the page's toolbar (2026-11-17): it must stay inside the Settings panel, not just the screen.
  // In this small window the description pushes the toolbar below the fold, so scroll to it first: it must then sit inside the page's scroller.
  await js("document.querySelector('.bots-conn-add').scrollIntoView({ block: 'center', behavior: 'instant' })"); await delay(150);
  const rects = await js(`(() => { const r = n => { const x = n.getBoundingClientRect(); return { l: Math.round(x.left), t: Math.round(x.top), r: Math.round(x.right), b: Math.round(x.bottom) }; };
    return { add: r(document.querySelector('.bots-conn-add')), panel: r(document.querySelector('.settings-window')), scroller: r(document.querySelector('#settings-content')) }; })()`);
  assert.ok(rects.add.r - rects.add.l > 40 && rects.add.l >= rects.panel.l && rects.add.r <= rects.panel.r && rects.add.l >= rects.scroller.l && rects.add.r <= rects.scroller.r && rects.add.t >= rects.scroller.t && rects.add.b <= rects.scroller.b, 'the Add button fits inside the Settings panel in a compact window ' + JSON.stringify(rects));
  await js("document.querySelector('.bots-conn-item').scrollIntoView({block:'start',behavior:'instant'})");
  if (capture) await capture('settings-patch-compact');
  await close(); await delay(250); win.setContentSize(1440, 900);
  // Design model (inventory #23, Wave 4): "The chat's model" until Strongest is picked; one POST, remembered after a reread; 44 px on a phone.
  const mode = () => js("fetch('/api/settings').then(r => r.json()).then(d => d.design_model || 'chat')");
  const theme = async name => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${name}' }))`); await delay(250); };
  // A phone has Settings as pages (app.js openSettings), never the desktop window this check used to force onto it.
  const openModels = async phone => {
    if (!phone) return open('added-models');
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings' } }))");
    await waitFor("document.querySelector('.settings-mobile-page')?.dataset.mobileView === 'list' && !!document.querySelector('.settings-nav-item[data-section=added-models]')", 8000);
    await js("document.querySelector('.settings-nav-item[data-section=added-models]').click()"); await waitFor("document.querySelector('.settings-mobile-page')?.dataset.mobileView === 'page'", 8000);
  };
  const closeModels = async phone => {
    if (!phone) return close();
    for (const left of ["document.querySelector('.settings-mobile-page')?.dataset.mobileView === 'list'", "!document.querySelector('.settings-mobile-page')"]) { await js("document.querySelector('.settings-mobile-back').click()"); await waitFor(left, 8000); }
  };
  for (const [width, height, label] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
    for (const [name, look] of [['night', 'night'], ['default', 'light']]) {
      win.setContentSize(width, height); await delay(300); await theme(name);
      await js(`fetch('/api/settings/design-model', { method: 'POST', body: JSON.stringify({ mode: 'chat' }) }).then(() => true)`);
      await openModels(width === 390); await waitFor("!!document.querySelector('.design-model-setting')", 8000); await delay(300);
      assert.equal(await js("document.querySelector('.design-model-setting .custom-select-label').textContent"), "The chat's model", label + " designs use the chat's model by default");
      assert.match(await js("document.querySelector('.design-model-setting').closest('.design-model-settings')?.textContent || ''"), /Design[\s\S]*Model for designing/, label + ' it sits in a Design group');
      await js("document.querySelector('.design-model-setting .custom-select-btn').scrollIntoView({ block: 'center' })"); await delay(150);
      if (width === 390) assert.deepEqual(await js("[...document.querySelectorAll('.design-model-setting .custom-select-btn')].filter(n => n.getBoundingClientRect().height < 43.5).length"), 0, 'the picker is 44 px on a phone');
      assert.deepEqual(await js("[...new Set([...document.querySelectorAll('.set-page .custom-select-btn')].filter(n => n.getClientRects().length).map(n => getComputedStyle(n).borderRadius))]"), ['12px'], `${label} ${look}: every picker has the one corner`);
      if (capture) await capture(`settings-design-${label}-${look}`);
      await js("document.querySelector('.design-model-setting .custom-select-btn').click()");
      await js("[...document.querySelectorAll('.custom-select-menu button')].find(b => b.textContent === 'Strongest').click()");
      await waitFor("document.querySelector('.design-model-setting .custom-select-label').textContent === 'Strongest'", 6000);
      await waitFor("fetch('/api/settings').then(r => r.json()).then(d => d.design_model === 'strongest')", 6000);
      assert.equal(await mode(), 'strongest', label + ' the choice is saved');
      await closeModels(width === 390); await delay(250); await openModels(width === 390); await waitFor("document.querySelector('.design-model-setting .custom-select-label')?.textContent === 'Strongest'", 8000);
      await js("fetch('/api/settings/design-model', { method: 'POST', body: JSON.stringify({ mode: 'chat' }) }).then(() => true)");
      await closeModels(width === 390); await delay(250);
    }
  }
  win.setContentSize(1440, 900); await theme('night');
  console.log('PASS: Settings closed/minimized resize recovery, legacy zero rect, titlebar, model action and Connectors rows');
};
