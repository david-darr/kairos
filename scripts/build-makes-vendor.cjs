// Builds static/vendor/makes/: the libraries a chat's app may use, served from Kairos's own origin so an app never
// loads code from a CDN (Makes unit B, decision D2 "fully offline", 2026-11-29).
//
//   node scripts/build-makes-vendor.cjs <node_modules>
//
// <node_modules> is a folder holding react 18.3.1, react-dom 18.3.1 and sucrase 3.35.1 (with sucrase's own
// dependencies). React and ReactDOM are copied unchanged (their UMD production builds); Sucrase, the JSX transform,
// is bundled with this repo's esbuild into one browser script with the global `Sucrase` (its transform only).
// Each package's licence is copied into licenses/, and VENDORED.txt records every file's version, licence, size and
// SHA-256 (core/chat_makes.py and scripts/test_chat_makes.py check the files against it). makes-runtime.js and
// kairos-chart.js are Kairos's own files, written by hand; they are recorded too.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'static', 'vendor', 'makes');
const source = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(path.join(source, 'react', 'package.json'))) {
  console.error('Usage: node scripts/build-makes-vendor.cjs <node_modules with react, react-dom and sucrase>');
  process.exit(2);
}
const WANT = { react: '18.3.1', 'react-dom': '18.3.1', sucrase: '3.35.1' };
const pkg = name => JSON.parse(fs.readFileSync(path.join(source, name, 'package.json'), 'utf8'));
for (const [name, version] of Object.entries(WANT)) {
  if (pkg(name).version !== version) { console.error(`${name} is ${pkg(name).version}; this build expects ${version}.`); process.exit(2); }
}
fs.mkdirSync(path.join(out, 'licenses'), { recursive: true });

fs.copyFileSync(path.join(source, 'react', 'umd', 'react.production.min.js'), path.join(out, 'react.production.min.js'));
fs.copyFileSync(path.join(source, 'react-dom', 'umd', 'react-dom.production.min.js'), path.join(out, 'react-dom.production.min.js'));

// Sucrase: its transform() as one IIFE. The bundle's own packages are read from esbuild's metafile, so the licence list is exact.
const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'makes-vendor-'));
const entry = path.join(scratch, 'entry.js');
fs.writeFileSync(entry, "const { transform } = require('sucrase');\nmodule.exports = { transform };\n");
const esbuild = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
const meta = path.join(scratch, 'meta.json');
execFileSync(esbuild, [entry, '--bundle', '--format=iife', '--global-name=Sucrase', '--minify', '--platform=browser', '--target=es2019',
  '--legal-comments=eof', `--metafile=${meta}`, `--outfile=${path.join(out, 'sucrase.min.js')}`], { env: { ...process.env, NODE_PATH: source }, stdio: 'inherit', shell: process.platform === 'win32' });
const bundled = new Set();
for (const input of Object.keys(JSON.parse(fs.readFileSync(meta, 'utf8')).inputs)) {
  // esbuild names inputs relative to the folder it ran in; a package is the first one or two parts under <node_modules>.
  const rel = path.relative(source, path.resolve(input)).replace(/\\/g, '/');
  const match = !rel.startsWith('..') && rel.match(/^((?:@[^/]+\/)?[^/]+)\//);
  if (match) bundled.add(match[1]);
}
fs.rmSync(scratch, { recursive: true, force: true });

const packages = ['react', 'react-dom', ...[...bundled].sort()];
for (const name of packages) {
  const file = fs.readdirSync(path.join(source, name)).find(f => /^licen[cs]e/i.test(f));
  if (!file) { console.error(`${name} has no licence file.`); process.exit(2); }
  fs.copyFileSync(path.join(source, name, file), path.join(out, 'licenses', `${name.replace('/', '__')}.txt`));
}

const sha = file => crypto.createHash('sha256').update(fs.readFileSync(path.join(out, file))).digest('hex');
const size = file => fs.statSync(path.join(out, file)).size.toLocaleString('en-US');
const line = (file, what) => `  ${file} ${size(file)} sha256 ${sha(file)}${what ? '' : ''}`;
const files = ['react.production.min.js', 'react-dom.production.min.js', 'sucrase.min.js', 'makes-runtime.js', 'kairos-chart.js',
  ...packages.map(name => `licenses/${name.replace('/', '__')}.txt`)];
const text = [
  'The libraries a chat\'s app (a "make") may load, served from Kairos itself (Makes unit B, D2 fully offline, 2026-11-29).',
  'Built by scripts/build-makes-vendor.cjs; the frame policy (core/chat_makes.py csp) allows scripts from this folder only.',
  '',
  'Packages:',
  ...packages.map(name => `  ${name} ${pkg(name).version} ${pkg(name).license}` + (name === 'react' || name === 'react-dom' ? ' (UMD production build, unchanged)' : name === 'sucrase' ? ' (transform() bundled into sucrase.min.js with esbuild)' : ' (bundled into sucrase.min.js)')),
  '  makes-runtime.js: Kairos, runs <script type="text/jsx"> through Sucrase',
  '  kairos-chart.js: Kairos, small SVG bar, line and pie charts (no chart library was available offline)',
  '',
  'Files (name, bytes, sha256):',
  ...files.map(file => line(file)),
  '',
].join('\n');
fs.writeFileSync(path.join(out, 'VENDORED.txt'), text);
console.log(text);
