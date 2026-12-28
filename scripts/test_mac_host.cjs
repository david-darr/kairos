// A signed Mac host (mac-plan-v2 unit H1, 2026-12-09): the desktop shell's Mac parts, checked on Windows with the
// platform passed in. No Electron, no Mac. What this proves:
// - the backend's PATH on a Mac: login shell first, then Homebrew and ~/.local/bin, then the bare PATH; relative or
//   damaged entries dropped; other systems unchanged; PYTHONPYCACHEPREFIX outside the app, on a Mac only;
// - the login shell is read once, with a time limit, from an absolute shell path, and a failure costs nothing;
// - the Mac menu: Kairos (Settings Cmd-comma, Quit), Edit (copy, paste, undo, select all), View with no Reload or
//   developer tools in a packaged build, Window;
// - Cmd-Q asks "Quit Kairos? Remote access and running work stop." only when phones are paired or work is running,
//   and asks when it cannot tell;
// - afterPack.js signs ad-hoc only when electron-builder has no identity;
// - the build settings, entitlements and workflow say what H1 decided (main.js wiring is checked by its text).
// Run: node scripts/test_mac_host.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const mac = require(path.join(ROOT, 'electron', 'mac-host.js'));
const { willSignWithIdentity } = require(path.join(ROOT, 'electron', 'afterPack.js'));
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const BARE = '/usr/bin:/bin:/usr/sbin:/sbin';

(async () => {
  // -- PATH ---------------------------------------------------------------------------------------------------
  assert.equal(mac.augmentedPath({ platform: 'win32', currentPath: 'C:\\x;C:\\y', loginPath: '/opt/homebrew/bin', home: 'C:\\u' }),
    'C:\\x;C:\\y', 'Windows keeps its PATH');
  assert.equal(mac.augmentedPath({ platform: 'darwin', currentPath: BARE, loginPath: null, home: '/Users/d' }),
    `/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/Users/d/.local/bin:${BARE}`, 'no login shell: the fixed folders still apply');
  assert.equal(mac.augmentedPath({ platform: 'darwin', currentPath: BARE,
    loginPath: '/Users/d/.nvm/bin:/usr/local/bin:.:bin::/usr/bin:/opt/x\u0007y', home: '/Users/d' }),
  `/Users/d/.nvm/bin:/usr/local/bin:/usr/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/Users/d/.local/bin:/bin:/usr/sbin:/sbin`,
  "the login shell's order first, no relative or damaged entries, no duplicates");

  const env = mac.backendEnv({ platform: 'darwin', env: { PATH: BARE }, userData: '/Users/d/Library/Application Support/JARVIS',
    loginPath: '/opt/homebrew/bin', home: '/Users/d' });
  assert.equal(env.PYTHONPYCACHEPREFIX, path.join('/Users/d/Library/Application Support/JARVIS', 'pycache'));
  assert.ok(!env.PYTHONPYCACHEPREFIX.includes('.app'), 'bytecode never goes inside the app');
  assert.ok(env.PATH.startsWith('/opt/homebrew/bin:'));
  assert.deepEqual(mac.backendEnv({ platform: 'win32', env: { PATH: 'C:\\x' }, userData: 'C:\\u', loginPath: null, home: 'C:\\u' }), {},
    'Windows: nothing changes');
  assert.ok(mac.backendEnv({ platform: 'darwin', env: {}, userData: '/u', loginPath: null, home: '/u' }).PATH.endsWith(BARE),
    'an app with no PATH at all gets the bare system one');

  // -- the login shell ------------------------------------------------------------------------------------------
  assert.equal(mac.parseLoginPath('Last login: today\n__KAIROS_PATH__/a:/b__KAIROS_PATH__\nbye'), '/a:/b', 'profile noise is ignored');
  assert.equal(mac.parseLoginPath('no marks'), null);
  assert.equal(mac.parseLoginPath('__KAIROS_PATH__/a'), null, 'half an answer is no answer');
  let call;
  const fake = (result) => (program, args, options, callback) => { call = { program, args, options }; setImmediate(() => callback(...result)); return { stdin: { end() {} } }; };
  assert.equal(await mac.readLoginShellPath({ execFile: fake([null, '__KAIROS_PATH__/opt/homebrew/bin__KAIROS_PATH__']), shell: '/bin/bash', timeoutMs: 3000 }),
    '/opt/homebrew/bin');
  assert.equal(call.program, '/bin/bash');
  assert.deepEqual(call.args.slice(0, 1), ['-ilc']);
  assert.equal(call.options.timeout, 3000, 'a time limit');
  assert.equal(call.options.killSignal, 'SIGKILL');
  assert.ok(call.args[1].includes('"$PATH"'));
  await mac.readLoginShellPath({ execFile: fake([null, '']), shell: '/opt/homebrew/bin/fish' });
  assert.ok(call.args[1].includes('(string join : $PATH)'), 'fish: the PATH list joined with colons');
  await mac.readLoginShellPath({ execFile: fake([null, '']), shell: 'zsh' });
  assert.equal(call.program, '/bin/zsh', 'only an absolute shell path is run');
  assert.equal(await mac.readLoginShellPath({ execFile: fake([new Error('timed out'), '']), shell: '/bin/zsh' }), null);
  assert.equal(await mac.readLoginShellPath({ execFile: () => { throw new Error('ENOENT'); }, shell: '/bin/zsh' }), null);

  // -- the menu --------------------------------------------------------------------------------------------------
  const roles = (template) => JSON.stringify(template);
  let opened = 0;
  const packaged = mac.appMenuTemplate({ appName: 'Kairos', isPackaged: true, openSettings: () => { opened += 1; } });
  assert.deepEqual(packaged.map((m) => m.label || m.role), ['Kairos', 'Edit', 'View', 'windowMenu']);
  for (const devOnly of ['toggleDevTools', 'reload', 'forceReload']) assert.ok(!roles(packaged).includes(`"${devOnly}"`), devOnly);
  const kairos = packaged[0].submenu;
  const settings = kairos.find((i) => i.label === 'Settings…');
  assert.equal(settings.accelerator, 'Cmd+,');
  settings.click();
  assert.equal(opened, 1);
  assert.ok(kairos.some((i) => i.role === 'quit' && i.label === 'Quit Kairos'), 'Quit goes through app.quit (and its question)');
  assert.ok(kairos.some((i) => i.role === 'about'));
  assert.ok(kairos.some((i) => i.role === 'hide'));
  const edit = packaged[1].submenu.map((i) => i.role);
  for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) assert.ok(edit.includes(role), role);
  const dev = mac.appMenuTemplate({ appName: 'Kairos', isPackaged: false, openSettings() {} });
  assert.ok(dev[2].submenu.some((i) => i.role === 'toggleDevTools'), 'a development run keeps the developer tools');

  // -- Quit -------------------------------------------------------------------------------------------------------
  assert.equal(mac.quitQuestion({ paired_devices: 0, running: 0 }), null, 'nothing to lose: quit at once');
  for (const check of [{ paired_devices: 1, running: 0 }, { paired_devices: 0, running: 2 }, null, {}, { paired_devices: '1', running: 0 }]) {
    const question = mac.quitQuestion(check);
    assert.ok(question, JSON.stringify(check));
    assert.equal(question.message, 'Quit Kairos?');
    assert.equal(question.detail, 'Remote access and running work stop.');
    assert.deepEqual(question.buttons, ['Quit', 'Cancel']);
    assert.equal(question.cancelId, 1);
  }

  // -- afterPack ------------------------------------------------------------------------------------------------
  const none = () => '0 valid identities found';
  const devid = () => '  1) ABCDEF "Developer ID Application: Someone (TEAM123456)"\n     1 valid identities found';
  assert.equal(willSignWithIdentity({ env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, configIdentity: undefined, findIdentities: devid }), false,
    'the unsigned CI build: ad-hoc');
  assert.equal(willSignWithIdentity({ env: {}, configIdentity: undefined, findIdentities: none }), false);
  assert.equal(willSignWithIdentity({ env: {}, configIdentity: undefined, findIdentities: devid }), true, 'the signed CI build');
  assert.equal(willSignWithIdentity({ env: {}, configIdentity: undefined, findIdentities: () => { throw new Error('no security'); } }), false);
  assert.equal(willSignWithIdentity({ env: { CSC_LINK: 'x' }, configIdentity: undefined, findIdentities: none }), true);
  assert.equal(willSignWithIdentity({ env: { CSC_LINK: 'x', CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, configIdentity: undefined, findIdentities: none }), false,
    'a certificate with discovery off is not used by electron-builder');
  assert.equal(willSignWithIdentity({ env: { CSC_NAME: 'Someone' }, configIdentity: undefined, findIdentities: none }), true);
  assert.equal(willSignWithIdentity({ env: { CSC_NAME: 'Someone' }, configIdentity: null, findIdentities: devid }), false, 'identity null never signs');
  assert.equal(willSignWithIdentity({ env: { CSC_LINK: 'x', GITHUB_BASE_REF: 'dev' }, configIdentity: undefined, findIdentities: devid }), false,
    'a pull request build is never signed by electron-builder');

  // -- build settings and entitlements --------------------------------------------------------------------------
  const build = JSON.parse(read('electron/package.json')).build;
  assert.deepEqual(build.mac.target, [{ target: 'dmg', arch: ['arm64'] }, { target: 'zip', arch: ['arm64'] }], 'DMG and zip, Apple silicon only');
  assert.equal(build.mac.hardenedRuntime, true);
  assert.equal(build.mac.notarize, true);
  assert.equal(build.mac.entitlements, 'entitlements.mac.plist');
  assert.equal(build.mac.entitlementsInherit, 'entitlements.mac.plist');
  assert.equal(build.afterPack, 'afterPack.js');
  const plist = read('electron/entitlements.mac.plist').replace(/<!--[\s\S]*?-->/g, '');
  const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]).sort();
  assert.deepEqual(keys, ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation', 'com.apple.security.device.audio-input', 'com.apple.security.device.camera']);
  assert.equal([...plist.matchAll(/<key>/g)].length, 5, 'nothing else, true or false');
  assert.ok(!/automation|apple-events|get-task-allow|allow-dyld/i.test(plist));

  // -- main.js wiring (by its text: main.js needs Electron to load) ----------------------------------------------
  const main = read('electron/main.js');
  assert.ok(main.includes('env: { ...process.env, ...extraEnv, JARVIS_DATA_DIR:'), "the Mac env goes under the backend's own keys");
  assert.ok(main.includes('startBackend(await prepareBackendEnv())'));
  assert.ok(/process\.platform === "darwin"\) \{\s*prepareBackendEnv\(\);\s*Menu\.setApplicationMenu/.test(main), 'the menu is set on a Mac only');
  assert.ok(/before-quit", \(event\) => \{\s*if \(!leaveSettled && \(backendReady/.test(main), 'the question comes before anything stops (scripts/test_leave_question.cjs runs it)');
  assert.ok(main.includes('click: quitNow,'), "the tray's Quit does not ask again");
  assert.ok(/quitConfirmed = true; leaveSettled = true; isQuitting = true;\s*install\(\);/.test(main) && main.includes('offerUpdate(info.version, () => autoUpdater.quitAndInstall())') && main.includes('restartForUpdate(install, { told })'),
    "an update's restart does not ask the Mac's question, and the hidden-on-close main window lets it quit");
  assert.ok(/powerMonitor\.on\("shutdown", \(\) => \{\s*quitConfirmed = true; leaveSettled = true;/.test(main));
  assert.ok(/const mac = process\.platform === "darwin" && !quitConfirmed && !!DESKTOP_SECRET && !!macHost\.quitQuestion\(lastQuitCheck\);/.test(main), "the Mac's question is asked only when the last check says so");
  assert.ok(main.includes('if (process.platform === "darwin") watchQuitCheck();'));
  assert.ok(main.includes('`${BACKEND_URL}/api/internal/desktop/quit-check`') && main.includes('"X-Kairos-Desktop": DESKTOP_SECRET'));
  assert.ok(main.includes('{ trafficLightPosition: { x: 26, y: 13 } }'), 'main window traffic lights');
  // The lights sit in a 40 px band of clear chrome; the sidebar card starts below it (David's M3, 2026-12-10).
  const sidebarCss = read('static/css/redesign-sidebar.css');
  assert.ok(sidebarCss.includes(':root.electron-shell.platform-mac { --mac-lights-band: 40px; }'));
  assert.ok(sidebarCss.includes('.kairos-redesign.electron-shell.platform-mac #sidebar { margin-top: var(--mac-lights-band); }'));
  assert.ok(!sidebarCss.includes('platform-mac #sidebar { padding-top: 38px; }'), 'not on the card any more');
  const lightsCheck = require(path.join(ROOT, 'scripts', 'mac-lights-checks.cjs'));
  const zone = lightsCheck.lightsRect(lightsCheck.MAIN);
  assert.ok(zone.bottom < 40 && zone.left <= 26 && zone.right >= 26 + 3 * 14, 'the checked rectangle holds the measured lights and fits the band');
  assert.deepEqual([lightsCheck.MAIN, lightsCheck.OTHER], [{ x: 26, y: 13 }, { x: 16, y: 13 }]);
  assert.ok(main.includes('width: Math.min(1440, workArea.width),') && main.includes('height: Math.min(900, workArea.height),'),
    'the main window fits a small display');
  assert.ok(read('electron/chat-windows.js').includes("{ trafficLightPosition: { x: 16, y: 13 } }"), 'chat windows');
  assert.ok(read('electron/browser-window.js').includes('{ trafficLightPosition: { x: 16, y: 13 } }'), 'Browse');

  // -- the workflow ----------------------------------------------------------------------------------------------
  const flow = read('.github/workflows/build-macos.yml');
  assert.ok(/on:\s*\n\s*workflow_dispatch:/.test(flow) && !/^\s*push:/m.test(flow), 'run by hand (or a release), never on a push');
  assert.ok(flow.includes('CSC_IDENTITY_AUTO_DISCOVERY: "false"') && flow.includes("if: env.SIGNED != 'yes'"), 'the unsigned fallback stays');
  assert.ok(flow.includes("FORCE_UNSIGNED: ${{ inputs.unsigned && 'yes' || 'no' }}"), 'the fallback can be run on purpose');
  assert.ok(flow.includes('-x -T /usr/bin/codesign') && !/security import.* -A /.test(flow), 'the key cannot be exported or used by any app');
  assert.ok(flow.includes('security lock-keychain "$KEYCHAIN"') && flow.includes('persist-credentials: false'));
  assert.ok(!flow.includes('TEAM_ID=$TEAM_ID'), 'the team id is never stored');
  assert.ok(flow.includes('::add-mask::$HOLDER') && flow.includes('::add-mask::$TEAM_ID') && flow.includes("grep -v '^origin='"),
    'the holder and team id are masked');
  for (const name of ['MAC_DEVID_P12_BASE64', 'MAC_DEVID_P12_PASSWORD', 'ASC_KEY_P8', 'ASC_KEY_ID', 'ASC_ISSUER_ID']) assert.ok(flow.includes(`secrets.${name}`), name);
  const uploads = [...flow.matchAll(/uses: actions\/upload-artifact[\s\S]*?retention-days: (\d+)/g)];
  assert.equal(uploads.length, 2);
  for (const upload of uploads) assert.equal(upload[1], '3', 'kept 3 days');
  // What is uploaded: each upload step's path lines, and nothing but the DMG, the zip, the feed and the pictures.
  const uploaded = uploads.flatMap((u) => [...u[0].matchAll(/^\s+(?:path: )?((?:dist|\$\{\{ runner\.temp \}\})\/\S+)$/gm)].map((m) => m[1]));
  assert.deepEqual(uploaded, ['dist/Kairos-*-arm64.dmg', 'dist/Kairos-*-arm64.zip', 'dist/latest-mac.yml',
    '${{ runner.temp }}/window-pictures/*.png']);
  for (const step of ['stapler staple "$DMG"', "spctl -a -t open --context context:primary-signature", 'syspolicy_check distribution',
    'launch-check.sh "$APPS/Kairos.app" installed', 'latest_mac_yml.py check', 'macho_files.py', 'window-shots.cjs']) assert.ok(flow.includes(step), step);
  const check = read('scripts/mac-ci/launch-check.sh');
  assert.ok(check.includes('__pycache__'));
  // The terminal command is started between the two looks at the app's files, so a file it leaves is found.
  const order = ['listing > "$BEFORE"', '"$CLI/kairos" --version', 'listing > "$AFTER"', 'codesign --verify'].map((part) => check.indexOf(part));
  assert.ok(order.every((at, i) => at > (i ? order[i - 1] : 0)), `launch-check.sh: ${order}`);
  // The pictures come after the build's files are uploaded, cannot fail the job, and say so when they fail.
  const at = (name) => { const i = flow.indexOf(`- name: ${name}`); assert.ok(i > 0, name); return i; };
  assert.ok(at('Upload the DMG, the zip and the feed') < at('Window pictures (Home, a chat, Settings; Night and Light)'));
  assert.ok(at('Window pictures (Home, a chat, Settings; Night and Light)') < at('Upload the window pictures'));
  const pictures = flow.slice(at('Window pictures (Home, a chat, Settings; Night and Light)'), at('Upload the window pictures'));
  assert.ok(pictures.includes('continue-on-error: true') && pictures.includes('exit 1') && pictures.includes('GITHUB_STEP_SUMMARY'));

  // -- the window pictures script (its pure parts; the run itself needs a Mac) ------------------------------------
  const shots = require(path.join(ROOT, 'scripts', 'mac-ci', 'window-shots.cjs'));
  assert.deepEqual(shots.shotNames(), ['home-night', 'chat-night', 'settings-night', 'home-light', 'chat-light', 'settings-light']);
  assert.deepEqual(shots.LOOKS.map(([, mode]) => mode), ['night', 'default'], 'Light is the Parchment default look');
  const base = 'http://127.0.0.1:51234';
  const list = [{ type: 'page', url: 'data:text/html,splash' }, { type: 'page', url: 'http://127.0.0.1:512345/' },
    { type: 'service_worker', url: `${base}/sw.js` }, { type: 'page', url: `${base}/usage-overlay` }, { type: 'page', url: `${base}/` }];
  assert.equal(shots.mainPage(list, base), list[3], 'the first page on the backend; never the splash or another port');
  assert.equal(shots.mainPage(list.slice(0, 3), base), undefined);
  assert.equal(shots.mainPage([{ type: 'page', url: base }], base).url, base);
  assert.equal(shots.mainPage(null, base), undefined);
  assert.deepEqual(shots.parseWindow('4567 1024 743\n'), { id: 4567, width: 1024, height: 743 });
  assert.equal(shots.parseWindow(''), null);
  assert.equal(shots.parseWindow('x 1 2'), null);
  for (const screen of shots.SCREENS) assert.ok(shots.SHOWN[screen], screen);
  for (const expr of [shots.USABLE, ...Object.values(shots.SHOWN)]) new Function(`return (${expr});`);   // valid JS
  assert.ok(read('scripts/mac-ci/window-id.swift').includes('width * height > best!.width * best!.height'), 'the largest window');
  const pictureScript = read('scripts/mac-ci/window-shots.cjs');
  assert.ok(pictureScript.includes('`--user-data-dir=${profile}`') && pictureScript.includes("JARVIS_PORT: String(port)"),
    'its own profile and port: a leftover copy cannot hold the lock or the port');

  console.log('mac host: all checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
