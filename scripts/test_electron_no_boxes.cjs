// Run: node scripts/test_electron_no_boxes.cjs
// No check that starts the real app may put an error box on the desktop (electron-no-boxes.cjs), and no check a window that
// can be seen (electron-out-of-sight.cjs).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const starts = /path\.join\((?:ROOT|root), 'electron'\), `--instance=/g;
const quiet = /'-r', path\.join\((?:ROOT|root), 'scripts', 'electron-no-boxes\.cjs'\), path\.join\((?:ROOT|root), 'electron'\), `--instance=/g;
let seen = 0;
for (const name of fs.readdirSync(__dirname).filter(file => /\.c?js$/.test(file) && file !== path.basename(__filename))) {
  const text = fs.readFileSync(path.join(__dirname, name), 'utf8');
  const count = (text.match(starts) || []).length;
  assert.equal((text.match(quiet) || []).length, count, `${name} starts the app without electron-no-boxes.cjs`);
  seen += count;
}
// These two are given BrowserWindow by the check they are part of (ui-smoke, browser-smoke), which loads it.
const parts = ['remote-accounts-ui-checks.cjs', 'studio-prepare-checks.cjs'];
let windows = 0;
for (const name of fs.readdirSync(__dirname).filter(file => /\.c?js$/.test(file) && !/^test_|^electron-out-of-sight/.test(file))) {
  const text = fs.readFileSync(path.join(__dirname, name), 'utf8');
  if (!text.includes('new BrowserWindow(')) continue;
  windows += 1;
  if (!parts.includes(name)) assert.match(text, /require\('\.\/electron-(exit|out-of-sight)\.cjs'\)/, `${name} makes a window without electron-out-of-sight.cjs`);
  for (const [made] of text.matchAll(/new BrowserWindow\(\{(?:(?!webPreferences)[^])*?show: (?:true|win\.isVisible\(\)),(?:(?!webPreferences)[^])*/g))
    assert.match(made, /opacity: 0,/, `${name}: a window with show: true is seen for a moment without opacity: 0`);
}
assert.ok(windows >= 40, `only ${windows} checks with a window found`);
assert.ok(seen >= 6, `only ${seen} starts found: has their form changed?`);
console.log(`${seen} starts of the real app, none can show an error box; ${windows} checks with windows, none can be seen`);
