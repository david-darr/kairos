// The installer build stops when it would ship a file git does not track, or one with uncommitted changes (electron/afterPack.js).
// Run: node scripts/test_packed_files.cjs
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('../electron/node_modules/@electron/asar');
const hook = require('../electron/afterPack.js');

// The terminal command: nothing in the build's own list leaves out a file it starts.
{
  const { minimatch } = require('../electron/node_modules/minimatch');
  const match = minimatch || require('../electron/node_modules/minimatch');
  const { filter } = require('../electron/package.json').build.extraResources.find(entry => entry.to === 'backend');
  const packed = name => filter.reduce((kept, rule) => rule[0] === '!' ? kept && !match(name, rule.slice(1), { dot: true }) : kept || match(name, rule, { dot: true }), false);
  assert.equal(packed('electron/main.js'), false); assert.equal(packed('.venv/a.py'), false);
  const tracked = execFileSync('git', ['ls-files', 'cli'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const name of ['cli/kairos', 'cli/kairos.cmd', 'cli/start.py', 'cli/kairos_cli/main.py']) assert.ok(tracked.includes(name), name + ' is not tracked');
  for (const name of tracked) assert.ok(packed(name), name + ' would not be packed');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-packed-'));
(async () => {
  const root = path.join(tmp, 'repo'), out = path.join(tmp, 'out'), backend = path.join(out, 'resources', 'backend'), app = path.join(tmp, 'app');
  const write = (base, name, text = 'x') => { const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const pack = () => asar.createPackage(app, path.join(out, 'resources', 'app.asar'));
  for (const name of ['app.py', 'core/a.py', 'docs/ünï codé.md']) { write(root, name); write(backend, name); }
  for (const name of ['main.js', 'fonts/a.woff2', 'package.json']) { write(root, 'electron/' + name); write(app, name); }
  write(root, 'electron/installer.nsh');   // used by the build, not packed
  write(app, 'node_modules/dep/index.js');   // installed, never tracked
  write(backend, 'runtime/python.exe');      // built, never tracked
  await pack();
  git('init', '-q'); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  const check = () => hook.checkPackedFiles(path.join(out, 'resources'), root);
  check();

  for (const name of ['reply-draft.md', 'site-forms/.dev.vars', '.kairos-notes/a.png', 'core/runtime/b.txt']) {
    write(root, name); write(backend, name);
    assert.throws(check, error => error.message.includes(name) && error.message.includes('1 file(s)'), name);
    fs.rmSync(path.join(backend, name));
  }
  check();

  // The shell's own files, inside app.asar.
  for (const name of ['screen-grab-old.html', 'fonts/try.woff2']) {
    write(root, 'electron/' + name); write(app, name); await pack();
    assert.throws(check, error => error.message.includes('electron/' + name) && error.message.includes('1 file(s)'), name);
    fs.rmSync(path.join(app, name));
  }
  await pack(); check();

  // An uncommitted change, staged or not, stops it, also in a file the build only uses, and so does a deleted file.
  for (const name of ['core/a.py', 'electron/main.js', 'electron/installer.nsh']) {
    write(root, name, 'changed');
    assert.throws(check, error => error.message.includes('not committed') && error.message.includes(name), name);
    git('add', name); assert.throws(check, /not committed/, name + ' staged');
    write(root, name); git('add', name); check();
  }
  fs.rmSync(path.join(root, 'core/a.py')); fs.rmSync(path.join(backend, 'core/a.py')); assert.throws(check, /not committed:\n  core\/a\.py/);
  write(root, 'core/a.py'); write(backend, 'core/a.py'); check();

  // Windows and Mac both go through it, from the hook electron-builder calls.
  write(backend, 'notes.txt');
  const context = { electronPlatformName: 'win32', appOutDir: out, packager: { appInfo: { productFilename: 'Kairos' }, platformSpecificBuildOptions: {} } };
  const mac = path.join(tmp, 'mac'); fs.cpSync(path.join(out, 'resources'), path.join(mac, 'Kairos.app', 'Contents', 'Resources'), { recursive: true });
  await assert.rejects(hook.default(context), /notes\.txt/);
  await assert.rejects(hook.default({ ...context, electronPlatformName: 'darwin', appOutDir: mac }), /notes\.txt/);
  fs.rmSync(path.join(backend, 'notes.txt'));
  // No repository, or a folder inside another one, or no shell archive: the build says so instead of guessing.
  const bare = path.join(tmp, 'bare'); fs.mkdirSync(bare);
  assert.throws(() => hook.checkPackedFiles(path.join(out, 'resources'), bare), /Build from a git worktree/);
  assert.throws(() => hook.checkPackedFiles(path.join(out, 'resources'), path.join(root, 'core')), /Build from a git worktree/);
  fs.renameSync(path.join(out, 'resources', 'app.asar'), path.join(out, 'app.asar'));
  assert.throws(check, /shell files cannot be checked/);
  console.log('PASS: the package holds only committed files git tracks (untracked, ignored, nested, shell, uncommitted, both platforms, no repository).');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
