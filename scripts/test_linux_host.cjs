// Kairos on Linux (electron/linux-host.js), checked on any computer with the platform passed in. No Electron, no Linux.
// What this proves:
// - an AppImage's own folders and variables never reach the backend, the person's PATH does, and Windows and a Mac get
//   nothing from this file;
// - the backend runs through a link that keeps its name, and through the app's own folder when no link can be made;
// - a packaged Kairos without the sandbox is refused, everywhere else nothing is asked;
// - without a real keyring nothing is called safely kept;
// - a .deb or .rpm never installs an update at quitting, nor for another device;
// - closing asks until the box is ticked; the window has buttons;
// - the three packages are described, and Windows and the Mac keep their build settings.
// Not proved here: that any of it runs on a real Linux.
// Run: node scripts/test_linux_host.cjs
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const linux = require(path.join(ROOT, 'electron', 'linux-host.js'));
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const OTHERS = ['win32', 'darwin'];
const MOUNT = '/tmp/.mount_KairosAb12';
const APPIMAGE = { APPIMAGE: '/home/d/Kairos.AppImage', APPDIR: MOUNT, ARGV0: './Kairos.AppImage', OWD: '/home/d', HOME: '/home/d',
  PATH: `${MOUNT}:${MOUNT}/usr/sbin:/usr/bin:/bin`, LD_LIBRARY_PATH: `${MOUNT}/usr/lib`,
  XDG_DATA_DIRS: `${MOUNT}/usr/share/:/usr/share/gnome:/usr/local/share/:/usr/share/`,
  GSETTINGS_SCHEMA_DIR: `${MOUNT}/usr/share/glib-2.0/schemas:/opt/schemas` };

// -- which package ---------------------------------------------------------------------------------------------------
{
  const kind = (platform, env, file) => linux.packageKind({ platform, env, resourcesPath: '/opt/Kairos/resources',
    readFile: (name) => { assert.equal(name, '/opt/Kairos/resources/package-type'); if (file === undefined) throw new Error('ENOENT'); return file; } });
  assert.equal(kind('linux', APPIMAGE), 'appimage');
  assert.equal(kind('linux', {}, 'deb\n'), 'deb');
  assert.equal(kind('linux', {}, 'rpm'), 'rpm');
  assert.equal(kind('linux', {}, 'pacman'), null);
  assert.equal(kind('linux', {}), null, 'a development run');
  for (const other of OTHERS) assert.equal(kind(other, APPIMAGE, 'deb'), null);
}

// -- the backend's surroundings ----------------------------------------------------------------------------------------
{
  const env = linux.backendEnv({ platform: 'linux', env: APPIMAGE, userData: '/home/d/.config/JARVIS', home: '/home/d',
    loginPath: `${MOUNT}:/home/d/.nvm/bin:/usr/bin:bin:.` });
  assert.equal(env.PATH, '/home/d/.nvm/bin:/usr/bin:/home/d/.local/bin:/bin:/usr/local/bin', "the person's own order first, nothing of the AppImage, nothing relative");
  assert.equal(env.PYTHONPYCACHEPREFIX, '/home/d/.config/JARVIS/pycache');
  assert.equal(env.XDG_DATA_DIRS, '/usr/share/gnome:/usr/local/share/:/usr/share/');
  assert.equal(env.GSETTINGS_SCHEMA_DIR, '/opt/schemas');
  for (const gone of ['LD_LIBRARY_PATH', 'APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) assert.ok(gone in env && env[gone] === undefined, gone);
  assert.ok(!JSON.stringify(env).includes('.mount_'));
  // An undefined value really takes the variable away from what is started.
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify([process.env.LD_LIBRARY_PATH ?? null, process.env.XDG_DATA_DIRS]))'],
    { env: { ...process.env, ...APPIMAGE, PATH: process.env.PATH, LD_LIBRARY_PATH: env.LD_LIBRARY_PATH, XDG_DATA_DIRS: env.XDG_DATA_DIRS }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(child.stdout), [null, env.XDG_DATA_DIRS]);

  const installed = linux.backendEnv({ platform: 'linux', env: { PATH: '/usr/bin', LD_LIBRARY_PATH: '/opt/cuda/lib' }, userData: '/u', home: '/home/d', loginPath: null });
  assert.deepEqual(installed, { PATH: '/home/d/.local/bin:/usr/bin:/usr/local/bin', PYTHONPYCACHEPREFIX: '/u/pycache' }, "a .deb leaves the person's own variables alone");
  assert.ok(linux.backendEnv({ platform: 'linux', env: {}, userData: '/u', home: '', loginPath: null }).PATH.includes('/usr/bin'), 'no PATH at all');
  assert.equal(linux.withoutFolder('/tmp/.mount_KairosAb12x/bin:/bin', MOUNT), '/tmp/.mount_KairosAb12x/bin:/bin', 'another folder with the same beginning stays');
  for (const platform of OTHERS) {
    assert.deepEqual(linux.backendEnv({ platform, env: APPIMAGE, userData: 'C:\\u', home: 'C:\\h', loginPath: '/x' }), {}, platform);
    assert.deepEqual(linux.withoutAppImage({ platform, env: APPIMAGE }), {});
  }
}

// -- a folder with one name ----------------------------------------------------------------------------------------------
{
  const calls = [];
  const fakeFs = { mkdirSync: (...a) => calls.push(['mkdir', a[0]]), rmSync: (...a) => calls.push(['rm', a[0]]),
    symlinkSync: (...a) => calls.push(['link', ...a]), renameSync: (...a) => calls.push(['rename', ...a]) };
  const ask = (over = {}) => linux.stableRoot({ platform: 'linux', env: APPIMAGE, fs: fakeFs, userData: '/home/d/.config/JARVIS',
    root: `${MOUNT}/resources/backend`, ...over });
  assert.equal(ask(), '/home/d/.config/JARVIS/app/resources/backend');
  assert.deepEqual(calls, [['mkdir', '/home/d/.config/JARVIS'], ['rm', '/home/d/.config/JARVIS/app.new'],
    ['link', MOUNT, '/home/d/.config/JARVIS/app.new'], ['rename', '/home/d/.config/JARVIS/app.new', '/home/d/.config/JARVIS/app']],
  'replaced in one step, so a start that is cut off leaves the old link or the new one');
  const said = [];
  assert.equal(ask({ fs: { ...fakeFs, renameSync: () => { throw new Error('EISDIR'); } }, log: (line) => said.push(line) }), `${MOUNT}/resources/backend`);
  assert.equal(said.length, 1);
  calls.length = 0;
  assert.equal(ask({ env: {} }), `${MOUNT}/resources/backend`, 'a .deb');
  assert.equal(ask({ root: '/home/d/kairos' }), '/home/d/kairos', 'a checkout run from an AppImage terminal');
  assert.equal(ask({ root: `${MOUNT}x/backend` }), `${MOUNT}x/backend`);
  for (const platform of OTHERS) assert.equal(ask({ platform }), `${MOUNT}/resources/backend`);
  assert.deepEqual(calls, [], 'nothing written anywhere else');
}

// -- the sandbox -----------------------------------------------------------------------------------------------------------
{
  const ask = (over) => linux.sandboxProblem({ platform: 'linux', isPackaged: true, noSandbox: true, kind: 'appimage', ...over });
  assert.match(ask().detail, /Install the \.deb or \.rpm/);
  assert.match(ask({ kind: 'deb' }).detail, /--no-sandbox/);
  assert.equal(ask({ noSandbox: false }), null);
  assert.equal(ask({ isPackaged: false }), null, 'a development run may');
  for (const platform of OTHERS) assert.equal(ask({ platform }), null);
}

// -- the keyring -------------------------------------------------------------------------------------------------------------
{
  const storage = (backend) => ({ isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from(`x${t}`), decryptString: (b) => String(b).slice(1),
    getSelectedStorageBackend: () => { if (!backend) throw new Error('not ready'); return backend; } });
  for (const real of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
    const kept = linux.guardedStorage({ platform: 'linux', safeStorage: storage(real) });
    assert.equal(kept.isEncryptionAvailable(), true, real);
    assert.equal(kept.decryptString(kept.encryptString('t')), 't');
  }
  for (const fake of ['basic_text', 'unknown', '']) assert.equal(linux.guardedStorage({ platform: 'linux', safeStorage: storage(fake) }).isEncryptionAvailable(), false, fake);
  for (const platform of OTHERS) { const own = storage('basic_text'); assert.equal(linux.guardedStorage({ platform, safeStorage: own }), own); }
  // What the person reads, through the real function that keeps a sign-in.
  const { saveToken } = require(path.join(ROOT, 'electron', 'remote-accounts.js'));
  const refuse = (safeStorage) => { try { saveToken({ fs: {}, safeStorage, userData: '/u' }, `r_${'a'.repeat(12)}`, `kph_${'A'.repeat(43)}`); return ''; } catch (error) { return error.message; } };
  assert.match(refuse(linux.guardedStorage({ platform: 'linux', safeStorage: storage('basic_text') })), /GNOME Keyring or KWallet/);
  assert.match(refuse({ isEncryptionAvailable: () => false }), /^This computer's keychain is not available/, 'the words of the others stay');
}

// -- updates and closing --------------------------------------------------------------------------------------------------------
{
  const usual = { atQuit: true, remote: true, detail: 'It will be applied automatically the next time you quit, or you can restart now.' };
  for (const kind of [null, 'appimage']) assert.deepEqual(linux.updateManners(kind), usual);
  for (const kind of ['deb', 'rpm']) {
    const manners = linux.updateManners(kind);
    assert.deepEqual([manners.atQuit, manners.remote], [false, false], 'nobody is there to type a password');
    assert.ok(/password/.test(manners.detail) && !/automatically/.test(manners.detail));
  }
  for (const platform of OTHERS) for (const kept of [null, 'quit', 'hide']) assert.deepEqual(linux.closing({ platform, kept }), { act: 'hide' });
  assert.deepEqual(linux.closing({ platform: 'linux', kept: 'hide' }), { act: 'hide' });
  assert.deepEqual(linux.closing({ platform: 'linux', kept: 'quit' }), { act: 'quit' });
  const { act, question } = linux.closing({ platform: 'linux', kept: 'nonsense' });
  assert.equal(act, 'ask');
  assert.equal(question.buttons[question.cancelId], 'Keep running', 'Escape stops nothing');
  assert.match(question.detail, /Ctrl\+Q/);
  assert.deepEqual(['win32', 'linux', 'darwin'].map((name) => linux.drawsWindowButtons(name)), [true, true, false]);
  const { wantsQuit, wantsBackground } = require(path.join(ROOT, 'electron', 'launch-flags.js'));
  assert.deepEqual([wantsQuit(['x', '--quit']), wantsQuit(['x']), wantsQuit(), wantsBackground(['--quit'])], [true, false, false, true], 'quitting shows no window first');
}

// -- main.js, by its text (it needs Electron to load) ------------------------------------------------------------------------------
{
  const main = read('electron/main.js');
  assert.ok(main.includes('...(root === REPO_ROOT ? [] : ["--app-dir", root])'), 'Windows and the Mac start the backend with the same words as before');
  assert.ok(main.includes('return { ...macHost.backendEnv(known), ...linuxHost.backendEnv(known) };'));
  assert.ok(main.indexOf('linuxHost.sandboxProblem(') > 0 && main.indexOf('linuxHost.sandboxProblem(') < main.indexOf('    launch();\n    setupAutoUpdate();'), 'refused before any page opens');
  assert.ok(main.includes('safeStorage: linuxHost.guardedStorage({ platform: process.platform, safeStorage })'));
  assert.ok(main.includes('autoUpdater.autoInstallOnAppQuit = manners.atQuit;') && main.includes('if (manners.remote) remoteUpdate?.downloaded(info.version);'));
  assert.ok(main.includes('if (process.platform === "linux") { closeOnLinux(win).catch(console.error); return; }'));
  for (const file of ['main.js', 'chat-windows.js', 'browser-window.js', 'browser-ipc.js']) {
    const text = read(`electron/${file}`);
    assert.ok(!/process\.platform === ['"]win32['"]\)? *(\?|win\.setTitleBarOverlay)[^\n]*[tT]itleBarOverlay/.test(text), `${file}: a Linux window has its buttons too`);
    assert.ok(/drawsWindowButtons\(\)/.test(text), file);
  }
}

// -- the packages ---------------------------------------------------------------------------------------------------------------
{
  const pkg = JSON.parse(read('electron/package.json')), build = pkg.build;
  assert.deepEqual(build.linux.target, ['AppImage', 'deb', 'rpm']);
  assert.equal(build.toolsets.appimage, '1.0.3', "the older tool starts the app without Chromium's sandbox");
  assert.deepEqual(Object.keys(build.toolsets), ['appimage'], 'Windows keeps its own tools');
  assert.equal(build.linux.executableName, 'kairos-desktop');
  assert.equal(pkg.desktopName, `${build.linux.executableName}.desktop`, 'the window belongs to its menu entry');
  assert.ok(!('executableName' in build) && !('artifactName' in build), 'nothing for every platform');
  // An .rpm removes only folders it lists as its own; without this, 1412 empty ones stayed in /opt after uninstalling.
  for (const kind of ['deb', 'rpm']) {
    assert.deepEqual(build[kind].fpm, [...(kind === 'rpm' ? ['--directories=/opt/Kairos'] : []), '../cli/kairos-package=/usr/bin/kairos']);
    assert.equal(build[kind].desktop.desktopActions.Quit.Exec, '/opt/Kairos/kairos-desktop --quit');
    assert.equal(build[kind].desktop.entry.Actions, 'Quit;');
  }
  assert.ok(!/@(?!users\.noreply\.github\.com)/.test(build.linux.maintainer), 'no private address in the package');
  assert.deepEqual(build.win, { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'icon.ico', artifactName: 'Kairos-Setup-${version}.${ext}' });
  assert.equal(build.electronDist, 'node_modules/electron/dist');
  // electron-builder's own list lacks these two: on a bare system Kairos installed and then did not start.
  for (const [kind, needs] of [['deb', ['libgbm1', 'libasound2t64 | libasound2', 'libgtk-3-0t64 | libgtk-3-0', 'libnss3']], ['rpm', ['(mesa-libgbm or libgbm1)', '(alsa-lib or libasound2)', 'gtk3', 'nss']]]) {
    for (const need of needs) assert.ok(build[kind].depends.includes(need), `${kind}: ${need}`);
    assert.equal(build[kind].packageName, 'kairos-desktop');
  }
  const command = read('cli/kairos-package');
  assert.ok(command.startsWith('#!/bin/sh\n') && !command.includes('\r'));
  assert.ok(command.includes('KAIROS_APP_EXE=/opt/Kairos/kairos-desktop') && command.includes('exec /opt/Kairos/resources/backend/cli/kairos "$@"'));
  const mode = spawnSync('git', ['ls-files', '-s', 'cli/kairos-package', 'cli/kairos'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim().split('\n');
  assert.deepEqual(mode.map((line) => line.slice(0, 6)), ['100755', '100755'], 'both can be run');
}

console.log('linux host: all checks passed');
