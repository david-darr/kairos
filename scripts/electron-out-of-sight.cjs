// No test window may be seen on the person's desktop, or be in the way there (David, 2026-12-28), wherever it opens. A
// window parked at x -3000 is not enough: a monitor may stand there. So each one is fully transparent, lets every press of
// the real mouse through to what is below, and is not in the taskbar. It is still a real, shown window: it draws, animates
// and can be captured, and the presses a check sends to its page arrive. Loaded by electron-exit.cjs; a window made with
// `show: true` also says `opacity: 0` itself, for it is on the screen before this hears of it.
// To watch a check, or for the one step that uses the real mouse: KAIROS_SHOW_TEST_WINDOWS=1.
const { app, BrowserWindow } = require('electron');

const shown = process.env.KAIROS_SHOW_TEST_WINDOWS === '1';
if (!shown) {
  const { setOpacity, setIgnoreMouseEvents } = BrowserWindow.prototype, asked = new WeakMap();
  // The app may ask for its own opacity and presses (the floating call does): it is told what it asked for.
  BrowserWindow.prototype.setOpacity = function (value) { asked.set(this, value); };
  BrowserWindow.prototype.getOpacity = function () { return asked.get(this) ?? 1; };
  BrowserWindow.prototype.setIgnoreMouseEvents = function () {};
  app.on('browser-window-created', (event, win) => {
    setOpacity.call(win, 0); setIgnoreMouseEvents.call(win, true); win.setSkipTaskbar(true);
  });
}
module.exports = { shown };
