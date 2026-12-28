// The call in the notch's pure rules (static/js/notchCall.js, static/js/callNotchSetting.js; host feature notch_calls)
// and its main-process gate (electron/call-float.js). The drawn call and its asks: scripts/notch-redesign-checks.cjs.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const strip = file => read('static/js/' + file).replace(/^import .*$/gm, '').replace(/^export /gm, '');
function load(file, names, globals = {}) {
  const scope = vm.createContext({ ...globals });
  vm.runInContext(strip(file) + `\nthis.api = { ${names} };`, scope);
  return scope.api;
}
const call = load('notchCall.js', 'callWords, callClock, callKip', { CALL_ICONS: {}, createMascot() {}, KAIROS_SPEC: {}, menu() {} });
const row = load('callNotchSetting.js', 'notchRowModel', { globalThis: {} });
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

check('the call in the boards\' words', () => {
  assert.equal(call.callWords({ active: true, state: 'speaking' }), 'Kip is speaking');
  assert.equal(call.callWords({ active: true, state: 'listening' }), 'Listening');
  assert.equal(call.callWords({ active: true, state: 'you' }), 'Listening');
  assert.equal(call.callWords({ active: true, state: 'working' }), 'Working');
  assert.equal(call.callWords({ active: true, state: 'speaking', micMuted: true }), 'You are muted', 'muted says so first');
  assert.equal(call.callWords(null), 'Connecting');
  assert.equal(call.callClock(34000), '0:34'); assert.equal(call.callClock(61000), '1:01'); assert.equal(call.callClock(-5), '0:00');
  assert.equal(call.callKip({ state: 'speaking' }), 'speaking'); assert.equal(call.callKip({ micMuted: true }), 'sleeping');
});
check('"Show calls in the notch" shows only where it can work', () => {
  const base = { desktop: true, windows: true, feature: true, notchOn: true, inNotch: true };
  assert.equal(row.notchRowModel({ ...base, windows: false }), null, 'Windows only, as the notch is');
  assert.equal(row.notchRowModel({ ...base, feature: false }), null, 'only with notch_calls on');
  assert.equal(row.notchRowModel({ ...base, desktop: false }), null, 'not in a browser');
  const on = row.notchRowModel(base);
  assert.equal(on.on, true); assert.equal(on.enabled, true); assert.equal(on.sub, 'Instead of the floating call');
  const off = row.notchRowModel({ ...base, notchOn: false });
  assert.equal(off.enabled, false, 'dim with the notch off'); assert.equal(off.on, false, 'and the floating call has the call');
  assert.equal(off.sub, 'Turn the notch on in Settings › Appearance');
});
check('the notch asks through main, which checks every ask and who asks', () => {
  const main = read('electron/main.js'), float = read('electron/call-float.js');
  assert.match(main, /ipcMain\.handle\("usage-overlay:call-ask", \(event, name, value\) => \(fromOverlayWindow\(event\) && callFloat\.inNotch\(\) \? callFloat\.ask\(name, value\) : null\)\)/);
  assert.match(main, /ipcMain\.on\("usage-overlay:calls", \(event, on\) => \{\n  if \(!fromOverlayWindow\(event\)/);
  assert.match(float, /function ask\(name, value\) \{\n    const checked = cleanAsk\(name, value\)/, 'the same cleanAsk as the floating call');
  assert.match(float, /ipcMain\.handle\("call-notch:set", \(event, value\) => \{\n    if \(!fromAppTopFrame\(event\)/, 'only the app\'s window changes the setting');
  const notch = read('static/js/notchCall.js');
  const writes = notch.match(/innerHTML\s*=\s*[^;]+/g) || [];
  assert.ok(writes.length && writes.every(w => /= (icon|state\?\.\w+ \? CALL_ICONS\.\w+ : CALL_ICONS\.\w+)$/.test(w)), 'only fixed icons are markup: ' + writes.join(' | '));
  assert.equal((notch.match(/event\.isTrusted && event\.detail !== 0/g) || []).length, 2, 'every press is a real pointer click');
});
check('the row reaches the calls card and Settings through callSettings.js, in the desktop app only', () => {
  const setting = read('static/js/callNotchSetting.js'), nav = read('static/js/notchNavigate.js');
  assert.match(setting, /\(await import\('\.\/callSettings\.js'\)\)\.addCallSettingRow\(makeRow\)/);
  assert.match(nav, /window\.jarvis\?\.callFloat\?\.notchSetting\) import\('\.\/callNotchSetting\.js'\)\.then\(m => m\.register\(\)\)/);
});
console.log('PASS: ' + passed.join('; '));
