// PowerShell can detach GUI executables and report success before they exit.
// Node waits for Electron and propagates the actual suite result.
const { spawnSync, execFileSync } = require('node:child_process');
const path = require('node:path');
const SUITES = ['bg-tasks-smoke', 'browser-smoke', 'preview-smoke', 'video-render-smoke', 'studio-checks', 'studio-content-checks', 'studio-screen-checks', 'motion-engine-checks', 'chat-smoke', 'ui-smoke', 'usage-overlay-smoke', 'notch-redesign-checks', 'crm-smoke', 'school-smoke', 'swarm-smoke', 'custom-tab-shots', 'roblox-smoke', 'mobile-tabs-checks', 'ask-user-checks', 'chat-scroll-checks', 'chat-speed-checks', 'account-switcher-checks', 'browse-media-checks', 'chat-bot-maker-checks', 'chat-team-maker-checks', 'bot-reports-checks', 'remote-update-checks', 'usage-screens-width-checks','site-demo-checks',
  'chat-typing-latency-checks', 'context-menu-checks', 'role-figures-checks', 'electron-main-checks', 'side-browser-native-checks', 'phone-header-checks', 'web-capture-checks', 'screen-recorder-checks', 'tiny-film-checks', 'studio-direction-proof', 'film-checks', 'remote-mode-spike', 'remote-accounts-checks', 'routes-electron-checks', 'call-float-electron-checks', 'load-cut-off-checks', 'render-stall-checks', 'app-page-checks', 'call-reach-checks'];
// 2026-12-02: these start their own Electron or headless Chrome from plain Node, so the runner starts them with Node
// (under the same lock); every other suite is given to Electron.
const NODE_SUITES = ['electron-main-checks', 'side-browser-native-checks', 'phone-header-checks', 'remote-accounts-checks', 'routes-electron-checks', 'call-float-electron-checks'];
// 2026-10-13: accept the documented script path as well as its short name.
const requestedSuite = path.basename(process.argv[2] || '').replace(/\.cjs$/, '');
// The phone sidebar checks share the mobile-tabs synthetic backend and layout helpers.
const suite = requestedSuite === 'mobile-sidebar-checks' ? 'mobile-tabs-checks' : requestedSuite;
if (!SUITES.includes(suite)) {
  throw new Error('Choose ' + SUITES.slice(0, -1).join(', ') + ', or ' + SUITES.at(-1));
}

// Electron test slots (scripts/electron-slots.cjs, 2026-12-10): up to KAIROS_ELECTRON_SLOTS runs at once machine-wide
// (default 2), one folder lock per slot in the main checkout's data/ (slot 1 is the old data/electron.lock), shared by
// every worktree. A serial-only suite (electron-slots.json) takes every slot. The suite inherits
// JARVIS_ELECTRON_LOCK_HELD and JARVIS_ELECTRON_SLOT, so a suite with its own lock (studio-checks) does not wait on ours.
// A slot whose owner is gone is cleared (2026-11-10: a force-killed runner never runs its exit handler); one without
// owner.json counts as stale after staleMinutes (45): longer than an older runner's 30-minute ui-smoke limit and than
// the longest ui-smoke part's own limit (scripts/ui-smoke-parts.cjs).
const fs = require('node:fs');
const { PARTS, isFullRun, partOf, unknownOptions } = require('./ui-smoke-parts.cjs');
const slots = require('./electron-slots.cjs');
function takeLock(serial, label) {
  slots.takeSlots({ all: serial, suite: label });
}

function runSuite(name, args) {
  // The notch has two looks (host feature notch_redesign): 2.3's, then the one that ships, each in a process and a time limit of its own.
  if (name === 'usage-overlay-smoke' && !process.env.KAIROS_SMOKE_NOTCH) {
    let failed = 0;
    try { for (const notch of ['old', 'new']) { process.env.KAIROS_SMOKE_NOTCH = notch; failed = runSuite(name, args) || failed; } }
    finally { delete process.env.KAIROS_SMOKE_NOTCH; }
    return failed;
  }
  takeLock(slots.isSerialOnly(name, args), [name, ...args].join(' '));
  if (name === 'crm-smoke') {
    require('node:fs').accessSync(path.join(__dirname, '..', 'tabs', 'crm', 'view.js'));
    require('node:fs').accessSync(path.join(__dirname, '..', 'tabs', 'crm', 'view.css'));
  }
  const electronBinary = NODE_SUITES.includes(name) ? process.execPath : process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron');
  const part = name === 'ui-smoke' ? partOf(args) : null;
  const result = spawnSync(electronBinary,
    [path.join(__dirname, name + '.cjs'), ...args],
    // 2026-10-14: UI-3 adds appearance captures and real control checks to an
    // already seven-minute suite. Give it time to finish the phone audit too.
    // 2026-10-21: the phone checks now walk every tab, popup and two device classes; ui-smoke runs them too.
    // 2026-11-03: the full suite now takes about 20 minutes (1,216 s measured on
    // Electron 43.8.3, and it outgrew 15 on stock 43.7.0 as well). David: raise it to 30.
    // 2026-11-30: the full suite reached the 30 minutes, so it runs in three parts (runFullUiSmoke below), each with
    // its own limit (ui-smoke-parts.cjs, about twice its measured time). Any other ui-smoke run keeps the 30 minutes.
    // 2026-11-10: video-render-smoke --long-form renders a 3 to 5 minute video twice over (a stop and a resume): up to an hour.
    { stdio: 'inherit', windowsHide: true, timeout: part ? PARTS.find(p => p.part === part).limit * 60000 : name === 'ui-smoke' ? 1800000 : name === 'video-render-smoke' && args.includes('--long-form') ? 3600000
      : name === 'studio-checks' ? 600000  // the longest standalone suite: about 4 minutes alone, 7 beside other runs
      : name === 'studio-direction-proof' ? 5400000  // real films with real model calls, one render at a time
      : name === 'app-page-checks' ? 420000 + 2000 * Number(process.env.APP_PAGE_REST || 20)  // its two rests are as long as asked for
      : 420000 });
  if (result.error) console.error(result.error.message);
  return result.status ?? 1;
}

// The full ui-smoke (no --*-only, --changed, --list or --part): its parts one at a time, never side by side (timing
// checks such as shell-speed-checks.cjs measure frames), holding every slot for the whole sequence so no other run
// slips in beside or between them. A failed part does not stop the next, so one run shows every failing part. Exit 1 if any part failed.
// The part's status file (ui-smoke.cjs partDone writes it); null when the part never got that far.
process.env.KAIROS_DEFAULT_PUSH_RELAY ||= 'off';   // no test run may reach the live push relay (core/phone_push.py)
const statusFile = path.join(require('node:os').tmpdir(), `kairos-smoke-status-${process.pid}.json`);
function readStatus() { try { return JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch { return null; } finally { try { fs.rmSync(statusFile, { force: true }); } catch {} } }
function runFullUiSmoke(args) {
  process.env.KAIROS_SMOKE_STATUS = statusFile;
  takeLock(true, 'ui-smoke (full run)');
  const results = [];
  for (const { part, name } of PARTS) {
    console.log(`\n== ui-smoke part ${part} of ${PARTS.length}: ${name}`);
    const started = Date.now();
    let status = runSuite('ui-smoke', [...args, '--part', String(part)]);
    // One retry, for one failure only (2026-12-02): every renderer error is a fetch that failed outright ("TypeError:
    // Failed to fetch") while Chromium's GPU process died. That is the machine under load, not Kairos; anything else, or a
    // second time, stands.
    const external = readStatus();
    if (status !== 0 && external && external.gpuGone > 0 && external.errors.length && external.errors.every(e => /TypeError: Failed to fetch$/.test(e))) {
      console.log(`
ui-smoke part ${part}: its only failures were ${external.errors.length} "Failed to fetch" renderer error(s) after Chromium's GPU process died; running the part once more.`);
      status = runSuite('ui-smoke', [...args, '--part', String(part)]);
    }
    results.push({ part, status, seconds: Math.round((Date.now() - started) / 1000) });
  }
  console.log('');
  for (const { part, status, seconds } of results) {
    console.log(`ui-smoke part ${part}: ${status === 0 ? 'PASS' : 'FAIL'} in ${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`);
  }
  return results.every(r => r.status === 0) ? 0 : 1;
}

// 2026-11-05 (David: "Yes, make it"): `ui-smoke --changed` runs only the checks for
// the files this branch changed (scripts/ui-smoke-areas.cjs); `ui-smoke --list` lists them.
const args = process.argv.slice(3);
if (suite === 'ui-smoke' && unknownOptions(args).length) {
  throw new Error('ui-smoke has no ' + unknownOptions(args).join(', ') + '; ui-smoke --list names the areas');
}
if (suite === 'ui-smoke' && (args.includes('--changed') || args.includes('--list'))) {
  const { AREAS, plan } = require('./ui-smoke-areas.cjs');
  if (args.includes('--list')) {
    for (const area of AREAS) console.log(area.name.padEnd(42) + area.runs.map(run => run.join(' ')).join(' | '));
    process.exit(0);
  }
  const root = path.join(__dirname, '..');
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).split('\n').map(s => s.trim()).filter(Boolean);
  // Compared with where this branch left --base (default dev, else main), plus uncommitted and new files.
  const baseArg = args.find(a => a.startsWith('--base='))?.slice(7);
  const baseRef = baseArg || ['dev', 'main'].find(ref => { try { git('rev-parse', '--verify', '--quiet', ref); return true; } catch { return false; } });
  if (!baseRef) throw new Error('No dev or main branch to compare with; pass --base=<branch>');
  const base = git('merge-base', 'HEAD', baseRef)[0];
  const changed = [...new Set([...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')])].map(f => f.replace(/\\/g, '/'));
  const result = plan(changed);
  console.log(`ui-smoke --changed: ${changed.length} changed file(s) since ${baseRef} (${base.slice(0, 8)}).`);
  if (args.includes('--dry')) {  // print the plan only
    console.log(result.full.length ? 'Would run the full suite, because of: ' + result.full.join(', ') : result.runs.length ? 'Would run: ' + result.runs.map(r => r.join(' ')).join(' | ') : 'Would run nothing: no screen files changed.');
    process.exit(0);
  }
  if (result.full.length) {
    console.log('Full run, because these are shared or not mapped to an area yet: ' + result.full.join(', '));
    process.exit(runFullUiSmoke(args.filter(a => a !== '--changed' && a !== '--dry' && !a.startsWith('--base='))));
  }
  if (!result.runs.length) {
    console.log('No screen files changed, so no UI checks to run.' + (result.skipped.length ? ' (Covered by other tests: ' + result.skipped.length + ' file(s).)' : ''));
    process.exit(0);
  }
  console.log('Areas: ' + result.areas.join(', ') + '.');
  // One hold for every run in the plan: every slot if any of them must run alone, else one.
  takeLock(result.runs.some(([name, ...options]) => slots.isSerialOnly(name, options)), 'ui-smoke --changed');
  const failed = [];
  for (const [name, ...options] of result.runs) {
    console.log(`\n== ${name} ${options.join(' ')}`);
    if (runSuite(name, options) !== 0) failed.push([name, ...options].join(' '));
  }
  console.log(failed.length ? `\nFAILED: ${failed.join('; ')}` : `\nPASS: ${result.runs.length} check run(s) for ${result.areas.join(', ')}.`);
  process.exit(failed.length ? 1 : 0);
}
process.exit(suite === 'ui-smoke' && isFullRun(args) ? runFullUiSmoke(args) : runSuite(suite, args));
