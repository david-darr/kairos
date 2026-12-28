// scripts/ui-smoke-parts.cjs: the full ui-smoke run in parts (David, 2026-11-30: "can we not split it up so
// its shorter"). The flag-less run had grown to about 30 minutes in one Electron process, the runner's single
// limit, so one slow step failed the whole run and forced a full rerun. Now:
//
//   node scripts/run-electron-test.cjs ui-smoke            parts 1 to 4, one after the other, each its own Electron
//   node scripts/run-electron-test.cjs ui-smoke --part 2   that part alone (to rerun the one that failed)
//
// Each part starts the app fresh (server, window, fixtures, its own renderer-error list) and ends with its own
// "no renderer errors" assertion and result.json. Where each part starts and ends is marked in ui-smoke.cjs
// ("Part N of the full run"); scripts/test_smoke_parts.cjs checks every check module is in exactly one part.
// Electron started directly on ui-smoke.cjs with no --part still runs every part in one process.

// minutes: measured on 2026-11-30 (Electron 43, this machine). limit: about twice that, never under 20 minutes.
const PARTS = [
  { part: 1, name: 'chat, Home cards, appearance, artifacts, Settings, Forge, sidebar, every tab, conversation, layout', minutes: 13.4, limit: 27 },
  { part: 2, name: 'empty states, builders, mentions, website and demo, Agents, Design, Makes, phone, app shell, Browse, shell speed', minutes: 14.1, limit: 28 },
  { part: 3, name: 'every Bots check, text controls', minutes: 25, limit: 40 },  // 2026-12-24, 64 Bots checks (6.3 on 2026-11-30)
  { part: 4, name: 'every chat popup and the chat screens added for 2.4.0', minutes: 17, limit: 34 },  // 2026-12-22, out of part 1
];

// Options that pick something other than the full run. Anything else (--mascot-off, --update-doc-images,
// --record-coverage=..., a check's own --*-stage=) is passed to every part.
const SELECTORS = [/^--.+-only$/, /^--part(=.*)?$/, /^--(changed|list|dry|makes-shots|agents-phone-report|agents-layout-captures|agents-layout-before)$/];
const isFullRun = args => !args.some(arg => SELECTORS.some(re => re.test(arg)));

// --part 2 or --part=2; null when absent.
function partOf(argv) {
  const at = argv.findIndex(arg => arg === '--part' || arg.startsWith('--part='));
  if (at < 0) return null;
  const value = argv[at].includes('=') ? argv[at].slice('--part='.length) : argv[at + 1];
  const part = PARTS.find(p => String(p.part) === value);
  if (!part) throw new Error('--part takes ' + PARTS.map(p => p.part).join(', ') + ' (got ' + value + ')');
  return part.part;
}

// The options nothing reads. A mistyped --*-only used to be passed on in silence, and every part then ran in one process
// under a name that promised something else (2026-12-25), so the runner refuses such a run before it takes a slot.
// Known is what ui-smoke.cjs, its checks or the runner name in quotes; a --*-only must be named by ui-smoke.cjs itself,
// or be --bots-<name>-only with its scripts/bots-<name>-checks.cjs.
function unknownOptions(args) {
  const fs = require('node:fs'), path = require('node:path');
  const named = files => new Set(files.flatMap(file => [...fs.readFileSync(path.join(__dirname, file), 'utf8').matchAll(/['"`](--[a-z0-9][a-z0-9-]*)/g)].map(m => m[1])));
  const only = named(['ui-smoke.cjs']);
  const all = named(['ui-smoke.cjs', 'ui-smoke-parts.cjs', 'run-electron-test.cjs', ...fs.readdirSync(__dirname).filter(f => f.endsWith('-checks.cjs'))]);
  const bots = arg => { const name = arg.match(/^--bots-([a-z0-9-]+)-only$/)?.[1]; return !!name && fs.existsSync(path.join(__dirname, `bots-${name}-checks.cjs`)); };
  return args.filter(arg => arg.startsWith('--')).map(arg => arg.split('=')[0])
    .filter(arg => arg !== '--part' && !(arg.endsWith('-only') ? only : all).has(arg) && !bots(arg));
}

module.exports = { PARTS, isFullRun, partOf, unknownOptions };
