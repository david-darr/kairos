// The Windows app draws its own close, maximize and minimize buttons over the page's top right corner. A page keeps
// that corner clear (style.css: --window-controls-w wide, --window-buttons-h tall). `underWindowButtons(js)` answers
// which visible controls and open popups reach into it: an empty list means nothing sits under the window's buttons.
// It marks the page as the Windows app for the reading and puts the page back as it was. Used by
// window-controls-checks.cjs and by the bot and Kip checks.
const READ = `(() => {
  const root = document.documentElement, had = root.classList.contains('electron-shell');
  root.classList.add('electron-shell');
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;right:0;width:var(--window-controls-w);height:var(--window-buttons-h);pointer-events:none;visibility:hidden';
  document.body.append(probe);
  const zone = probe.getBoundingClientRect();
  probe.remove();
  const found = [];
  if (zone.width >= 138 && zone.height >= 39) {  // the top bar's band (40 px, 2026-12-09)
    const kinds = 'button, a[href], input, select, textarea, [role="button"], [role="menu"], [role="menuitem"], [role="tab"], [role="dialog"], [role="listbox"], summary, .rd-menu, .overflow-menu, .popover';
    for (const node of document.querySelectorAll(kinds)) {
      if (node.closest('[hidden], .hidden, [inert]') || node.closest('#window-drag, .window-drag')) continue;
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none' || Number(style.opacity) === 0) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const wide = Math.min(r.right, zone.right) - Math.max(r.left, zone.left), tall = Math.min(r.bottom, zone.bottom) - Math.max(r.top, zone.top);
      if (wide <= 1 || tall <= 1) continue;
      // Only what is really in front there counts: a control covered by a panel is not under the window's buttons.
      const x = Math.max(r.left, zone.left) + wide / 2, y = Math.max(r.top, zone.top) + tall / 2, top = document.elementFromPoint(x, y);
      if (top && (top === node || node.contains(top) || top.contains(node)))
        found.push((node.getAttribute('aria-label') || node.title || node.className || node.tagName).toString().slice(0, 60) + ' @' + [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)].join(','));
    }
  } else found.push('the page keeps no room for the window buttons: ' + Math.round(zone.width) + 'x' + Math.round(zone.height));
  if (!had) root.classList.remove('electron-shell');
  return found;
})()`;

/** Controls and popups under the Windows window buttons right now. `settle` waits for the layout to follow the mark. */
async function underWindowButtons(js, { delay = null } = {}) {
  if (delay) { await js("document.documentElement.classList.add('electron-shell'), true"); await delay(250); }
  const found = await js(READ);
  if (delay) await js("document.documentElement.classList.remove('electron-shell'), true");
  return found;
}

module.exports = { underWindowButtons };
