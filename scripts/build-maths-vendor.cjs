// Maths in chat replies (chatMath.js): KaTeX, from the copy the lock file already pins (Mermaid uses the same one), so
// nothing is fetched at run time. The script goes to static/js/vendor, its styles and WOFF2 fonts to static/vendor/katex.
// Loaded only when a reply has a formula. Run: npm run build:maths
const { build } = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const katex = path.join(root, 'node_modules', 'katex');
const wanted = require('../package.json').dependencies.katex;
const found = JSON.parse(fs.readFileSync(path.join(katex, 'package.json'), 'utf8')).version;
if (wanted !== found) { console.error(`package.json asks for katex ${wanted}; node_modules has ${found}.`); process.exit(1); }

build({ stdin: { contents: "export { default as katex } from 'katex';", resolveDir: root }, bundle: true, minify: true, format: 'esm',
  outfile: path.join(root, 'static/js/vendor/katex-vendor.js'), banner: { js: '/*! KaTeX, MIT. Notices: /static/vendor/katex/LICENSE.txt */' } }).then(() => {
  const out = path.join(root, 'static', 'vendor', 'katex');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
  // Only the WOFF2 files: every browser and shell Kairos runs in reads them.
  const css = fs.readFileSync(path.join(katex, 'dist', 'katex.min.css'), 'utf8')
    .replace(/src:(url\(fonts\/[^)]+\.woff2\) format\("woff2"\))[^;}]*/g, 'src:$1');
  if (/\.(?:woff|ttf)\)/.test(css)) throw new Error('A font format other than WOFF2 is still named in the styles.');
  fs.writeFileSync(path.join(out, 'katex.min.css'), css.trimEnd() + '\n');
  for (const file of new Set([...css.matchAll(/url\(fonts\/([^)]+)\)/g)].map(match => match[1]))) {
    fs.copyFileSync(path.join(katex, 'dist', 'fonts', file), path.join(out, 'fonts', file));
  }
  fs.writeFileSync(path.join(out, 'LICENSE.txt'), `KaTeX ${found}\n\n` + fs.readFileSync(path.join(katex, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n'));
}).catch(error => { console.error(error); process.exit(1); });
