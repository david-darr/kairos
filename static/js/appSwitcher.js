// The app switcher (desktop redesign round 2, 2026-11-17; the mock's "App switcher" board). The KAIROS logo
// at the top of the sidebar is a button, like ChatGPT | Codex: a 54 px rounded box holding the current app's
// mark, its letter-spaced name and a one-line purpose, with a chevron. Click it and a small glass menu grows
// from the logo (scale .94 to 1 on the bouncy spring, rows arriving 35 ms apart): KAIROS, FORGE, BROWSE, each
// with its mark in a box, its purpose, a faint watermark of its mark in the row and a check on the current one.
// It replaces the Kairos | Forge | Bots segmented switch and the title bar's mode tabs (app.js). The title bar itself is gone
// (2026-11-24), so the logo is always this sidebar's: Browse uses the normal Kairos sidebar too.
//
// Which apps show is app.js's decision (modeAllowed: Forge needs machine access, Browse is the desktop app's).
// Bots is not in the menu: it is a mode of Kairos, entered from its pinned tile, All tabs and the needs-you
// card, and while in it the switcher shows KAIROS as current (picking KAIROS returns to Kairos Home).
// Keyboard: the button opens on Enter, Space or ArrowDown; inside, ArrowUp/Down, Home and End move, Enter or
// Space picks, Esc closes and returns focus to the button, Tab closes. role=menu with menuitemradio rows.
import { el } from './api.js';
import { appMark, APPS } from './appMarks.js';

// A switcher's arrow (David, 2026-12-01: change the dropdown arrow): the up-and-down chevrons that say "pick one of
// several", at the sidebar's own 1.7 line, instead of a lone down caret that read as "expand".
const CHEVRON = '<svg class="rd-brand-chev" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7.5 9.5 4.5-4.5 4.5 4.5M7.5 14.5l4.5 4.5 4.5-4.5"/></svg>';
const CHECK = '<svg class="rd-mrow-check" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>';
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

let openMenu = null;           // { close } while a menu is showing; one at a time
export function closeSwitcherMenu(restoreFocus = false) { openMenu?.close(restoreFocus); }

/**
 * The logo button. Returns it; a rebuild of the sidebar replaces it, which closes its menu.
 * @param {object} o
 * @param {string[]} o.modes      the apps to list, in order (kairos, forge, browse)
 * @param {string} o.current      the app shown as current (Bots counts as kairos)
 * @param {(mode: string) => void} o.pick
 * @param {boolean} [o.menu]      false: a plain logo with no menu (default: a menu when there is more than one app)
 */
export function createSwitcher({ modes, current, pick, menu = modes.length > 1 }) {
  closeSwitcherMenu();
  const app = APPS[current] || APPS.kairos;
  const many = menu;
  const button = el(many ? 'button' : 'div', { id: 'app-switcher', class: `rd-brandbtn rd-press${many ? '' : ' is-static'}` });
  if (many) {
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', `Switch app, now ${app.label}`);
  } else { button.setAttribute('role', 'img'); button.setAttribute('aria-label', app.label); }
  const mark = el('span', { class: 'rd-brand-mk', 'aria-hidden': 'true' });
  mark.append(appMark(current, 46));
  const text = el('span', { class: 'rd-brand-txt' }, [el('span', { class: 'rd-brand-name', text: app.name }), el('span', { class: 'rd-brand-sub', text: app.purpose })]);
  button.append(mark, text);
  if (many) button.insertAdjacentHTML('beforeend', CHEVRON);
  if (!many) return button;

  const open = () => {
    if (openMenu) return;
    const items = modes.map((mode, i) => {
      const info = APPS[mode];
      const row = el('button', { type: 'button', role: 'menuitemradio', class: `rd-mrow rd-press${mode === current ? ' is-current' : ''}`, 'data-mode': mode,
        'aria-checked': String(mode === current), tabindex: '-1', style: `--i:${i}` });
      const box = el('span', { class: 'rd-mrow-mk', 'aria-hidden': 'true' }); box.append(appMark(mode, 38));
      const mark = el('span', { class: 'rd-mrow-wmark', 'aria-hidden': 'true' }); mark.append(appMark(mode, 104, { live: false }));
      row.append(box, el('span', { class: 'rd-mrow-txt' }, [el('b', { text: info.name }), el('small', { text: info.purpose })]));
      row.insertAdjacentHTML('beforeend', CHECK);
      row.append(mark);
      row.addEventListener('click', () => { close(true); pick(mode); });
      return row;
    });
    const menu = el('div', { class: 'rd-modepop', role: 'menu', 'aria-label': 'Switch app' }, items);
    document.querySelectorAll('.rd-modepop').forEach(old => old.remove());   // one at a time, even if a closing one has not left yet
    document.body.append(menu);
    const place = () => {
      const box = button.getBoundingClientRect(), width = menu.offsetWidth;
      const left = Math.max(8, Math.min(box.left, innerWidth - width - 8));
      menu.style.left = `${left}px`; menu.style.top = `${box.bottom + 6}px`;
      // The menu grows from the logo: its corner is where the button's own left edge sits.
      menu.style.transformOrigin = `${Math.max(0, box.left + Math.min(box.width, 60) / 2 - left)}px 0`;
    };
    place();
    void menu.offsetWidth;                       // commit the closed state, so the open one transitions
    menu.classList.add('is-on');
    button.setAttribute('aria-expanded', 'true');
    const focusRow = row => { items.forEach(item => item.setAttribute('tabindex', item === row ? '0' : '-1')); row?.focus({ preventScroll: true }); };
    focusRow(items.find(item => item.getAttribute('aria-checked') === 'true') || items[0]);
    const onKey = event => {
      const at = items.indexOf(document.activeElement);
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
      else if (event.key === 'Tab') close(true);   // focus goes to the logo, so Tab carries on from there, not from the end of the page
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        focusRow(items[next]);
      }
    };
    const outside = event => { if (!menu.contains(event.target) && !button.contains(event.target)) close(false); };
    const onResize = () => place();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', outside, true);
    addEventListener('resize', onResize);
    const gone = () => {
      document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', outside, true);
      removeEventListener('resize', onResize); button.setAttribute('aria-expanded', 'false');
    };
    function close(restoreFocus) {
      if (openMenu?.menu !== menu) return;
      openMenu = null; gone();
      menu.classList.remove('is-on');
      // The menu leaves on its own fade (180 ms), then is removed; nothing stays animating in the page.
      const remove = () => menu.remove();
      if (reduced()) remove(); else { menu.addEventListener('transitionend', event => { if (event.propertyName === 'opacity') remove(); }); setTimeout(remove, 260); }
      if (restoreFocus && button.isConnected) button.focus({ preventScroll: true });
    }
    openMenu = { menu, close };
  };
  button.addEventListener('click', () => (openMenu ? openMenu.close(true) : open()));
  button.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && !openMenu) { event.preventDefault(); open(); }
  });
  return button;
}
