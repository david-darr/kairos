// Drivers for the round-2 shell (2026-11-17), shared by the checks that used to click the Kairos | Forge | Bots
// switch. The logo is the app switcher (static/js/appSwitcher.js): it opens a menu of Kairos, Forge and Browse.
// Bots is a mode of Kairos entered from its own row under Home or All tabs, never from the menu.
module.exports = {
  // Opens the logo's menu (the sidebar's, or the title bar's in Browse) and picks an app: kairos | forge | browse.
  pickApp: mode => `(async () => {
    const button = document.querySelector('#titlebar-switcher, #app-switcher:not(.is-static)');
    button.click();
    for (let i = 0; i < 40 && !document.querySelector('.rd-modepop.is-on .rd-mrow'); i++) await new Promise(r => setTimeout(r, 25));
    document.querySelector('.rd-modepop.is-on .rd-mrow[data-mode="${mode}"]').click();
    return true;
  })()`,
  // Enters Bots from its own row under Home (or a pinned tile, or All tabs), as a person does.
  enterBots: "(document.querySelector('#rd-primary .rd-bots-row') || document.querySelector('#nav .rd-pin[data-tab=botsHome]') || document.querySelector('#rd-all-tabs .nav-item[data-tab=botsHome]')).click()",

  // Bots (and any app) from anywhere, through app.js, for checks that are not about the switch.
  switchMode: mode => `import('/static/js/app.js').then(m => m.switchMode(${JSON.stringify(mode)}))`,
  // The apps the open menu lists, in order (the menu is built when it opens).
  menuApps: `(async () => {
    const button = document.querySelector('#titlebar-switcher, #app-switcher:not(.is-static)');
    button.click();
    for (let i = 0; i < 40 && !document.querySelector('.rd-modepop.is-on .rd-mrow'); i++) await new Promise(r => setTimeout(r, 25));
    const rows = [...document.querySelectorAll('.rd-modepop.is-on .rd-mrow')].map(n => ({ mode: n.dataset.mode, checked: n.getAttribute('aria-checked') === 'true', small: !!n.querySelector('small') && n.querySelectorAll('.rd-mrow-txt small').length }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return rows;
  })()`,
};
