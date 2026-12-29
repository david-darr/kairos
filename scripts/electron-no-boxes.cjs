// Loaded before the app (electron -r) by every check that starts the real electron/main.js. An error at the start is
// printed and ends the run; without this the app puts an error box on the person's desktop and waits for a click.
require('./electron-exit.cjs');
const { dialog } = require('electron');
dialog.showErrorBox = (title, text) => console.error(`ERROR BOX: ${title}: ${text}`);
