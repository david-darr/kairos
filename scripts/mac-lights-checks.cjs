// Nothing sits under or beside a Mac's traffic lights (mac-plan-v2 H1, David's M3 2026-12-10: the lights sat on the
// sidebar card's logo). Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --mac-lights-only
//
// A Mac draws its close, minimize and zoom buttons at the window's top left: the main window's first light at 26,13 and a
// chat window's or Browse's at 16,13 (electron/main.js, chat-windows.js, browser-window.js; the same as feat/top-bar). The
// page is marked as the Mac app (electron-shell platform-mac) and the lights' rectangle, with room around it, must meet
// nothing the page draws: no control, and no surface either (a card or panel: a rounded box with its own background, border
// or glass, like the sidebar card the lights sat on in David's M3 screenshot). Only window chrome is allowed there: the page
// background and a full-width bar. Home, a chat and Settings with the sidebar open and collapsed, at 1440x900 and 1024x768,
// and the page as a chat window (single-chat-window). An empty list passes.
//
// Where the lights really are: measured from David's M3 screenshot of the signed build (Home, sidebar open), the main
// window's three lights are 12 to 14 pt across with their left edge at about x 26 and their top at about y 13, so
// trafficLightPosition is honoured as written.
const assert = require('node:assert/strict');

// Three lights of up to 16 px, 6 px apart, with 6 px of air all round: generous for every macOS so far (Tahoe's are the
// largest). Exported for scripts/test_mac_host.cjs.
function lightsRect({ x, y }) { return { left: x - 6, top: y - 6, right: x + 3 * 16 + 2 * 6 + 6, bottom: y + 16 + 6 }; }
const MAIN = { x: 26, y: 13 };
const OTHER = { x: 16, y: 13 };

const READ = zone => `(() => {
  const zone = ${JSON.stringify(zone)}, found = [];
  const kinds = 'button, a[href], input, select, textarea, [role="button"], [role="menu"], [role="menuitem"], [role="tab"], [role="dialog"], [role="listbox"], summary, img, svg, .rd-brand-mk, .rd-brand-txt, .sidebar-header > *';
  for (const node of document.querySelectorAll(kinds)) {
    if (node.closest('[hidden], .hidden, [inert]') || node.closest('#window-drag, .window-drag, .wt-wash')) continue;  // .wt-wash: the window tabs' frame drawing, behind everything, never clicked
    if (node.parentElement?.closest('svg')) continue;
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
    const r = node.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const wide = Math.min(r.right, zone.right) - Math.max(r.left, zone.left), tall = Math.min(r.bottom, zone.bottom) - Math.max(r.top, zone.top);
    if (wide <= 0 || tall <= 0) continue;
    const x = Math.max(r.left, zone.left) + wide / 2, y = Math.max(r.top, zone.top) + tall / 2, top = document.elementFromPoint(x, y);
    if (top && (top === node || node.contains(top) || top.contains(node)))
      found.push((node.getAttribute('aria-label') || node.title || (typeof node.className === 'string' ? node.className : '') || node.tagName).toString().slice(0, 60)
        + ' @' + [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)].join(','));
  }
  // Surfaces: a rounded box with a background, border or glass that reaches into the lights. The page's own background
  // and full-width bars are window chrome and may sit there.
  for (const node of document.querySelectorAll('body *')) {
    if (node.closest('[hidden], .hidden, [inert], #window-drag, .window-drag, .kairos-redesign-backdrop')) continue;
    const r = node.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.right <= zone.left || r.left >= zone.right || r.bottom <= zone.top || r.top >= zone.bottom) continue;
    if (r.width >= innerWidth * 0.9) continue;
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
    const rounded = parseFloat(style.borderTopLeftRadius) >= 6 || parseFloat(style.borderTopRightRadius) >= 6;
    const filled = !/^(transparent|rgba\([^)]*,\s*0\))$/.test(style.backgroundColor) || style.backgroundImage !== 'none'
      || parseFloat(style.borderTopWidth) > 0 || (style.backdropFilter && style.backdropFilter !== 'none');
    if (rounded && filled)
      found.push('surface ' + (node.id ? '#' + node.id : (typeof node.className === 'string' && node.className.split(' ')[0]) || node.tagName)
        + ' @' + [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)].join(','));
  }
  return found;
})()`;

async function check({ js, win, waitFor, delay, navigate }) {
  const settled = () => js("Promise.all(document.getAnimations().filter(a => a.effect?.getTiming?.().iterations !== Infinity).map(a => a.finished.catch(() => {}))).then(() => true)");
  const failures = [];
  const look = async (label, zone) => { await settled(); await delay(250); const found = await js(READ(zone)); if (found.length) failures.push(`${label}: ${found.join('; ')}`); };
  const collapsed = () => js("document.documentElement.classList.contains('sidebar-collapsed')");
  const setCollapsed = async want => {
    if ((await collapsed()) === want) return;
    await js("document.getElementById('sidebar-toggle')?.click(), true");
    await waitFor(`document.documentElement.classList.contains('sidebar-collapsed') === ${want}`);
  };
  const wasCollapsed = await collapsed();
  await js("document.documentElement.classList.add('electron-shell', 'platform-mac'), true");
  try {
    // The check bites: with the card's room for the lights taken away, the logo is found under them.
    win.setContentSize(1440, 900); await delay(400);
    await setCollapsed(false); await navigate('home'); await delay(400);
    await js("(() => { const s = document.createElement('style'); s.id = 'mac-lights-negative'; s.textContent = '#sidebar { padding-top: 6px !important; margin-top: 12px !important; }'; document.head.append(s); return true; })()");
    await settled(); await delay(300);
    const control = await js(READ(lightsRect(MAIN)));
    await js("document.getElementById('mac-lights-negative')?.remove(), true");
    assert.ok(control.some(f => f.startsWith('surface #sidebar')), 'the check finds the card when it starts under the lights: ' + control.join('; '));
    assert.ok(control.some(f => !f.startsWith('surface')), 'and the logo when the card keeps no room for them');
    // Where things are, for the log: the card's first control and the lights' rectangle.
    await settled(); await delay(300);
    console.log('lights (main):', JSON.stringify(lightsRect(MAIN)), 'sidebar:', await js(`(() => { const s = document.getElementById('sidebar'), c = getComputedStyle(s), b = s.querySelector('.rd-brandbtn, .sidebar-header > *');
      return JSON.stringify({ classes: document.documentElement.className, padTop: c.paddingTop, marginTop: c.marginTop, card: s.getBoundingClientRect().top, first: b && [b.className, Math.round(b.getBoundingClientRect().left), Math.round(b.getBoundingClientRect().top)] }); })()`));
    for (const [width, height] of [[1440, 900], [1024, 768]]) {
      win.setContentSize(width, height); await delay(500);
      for (const shut of [false, true]) {
        await setCollapsed(shut);
        const side = shut ? 'sidebar collapsed' : 'sidebar open';
        await navigate('home'); await delay(400);
        await look(`${width}x${height} Home, ${side}`, lightsRect(MAIN));
        await navigate('chat', {}); await delay(500);
        await look(`${width}x${height} a new chat, ${side}`, lightsRect(MAIN));
        await navigate('settings'); await delay(600);
        await look(`${width}x${height} Settings, ${side}`, lightsRect(MAIN));
        await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true"); await delay(300);
      }
    }
    // A chat in its own window: no sidebar, the lights at 16,13 over the chat's header.
    await setCollapsed(false);
    await navigate('chat', {}); await delay(400);
    await js("document.documentElement.classList.add('single-chat-window'), true"); await delay(400);
    await look('a chat window', lightsRect(OTHER));
  } finally {
    await js("document.documentElement.classList.remove('electron-shell', 'platform-mac', 'single-chat-window'), true").catch(() => {});
    await setCollapsed(wasCollapsed).catch(() => {});
    win.setContentSize(1440, 900); await delay(300);
  }
  assert.deepEqual(failures, [], 'nothing under or beside the traffic lights');
  console.log('PASS: nothing under or beside a Mac\'s traffic lights (Home, a new chat, Settings; sidebar open and collapsed; 1440x900 and 1024x768; a chat window).');
}

module.exports = Object.assign(check, { lightsRect, MAIN, OTHER });
