// append(), replaceChildren() and their kin write null, false and undefined on the page as words. el() and h() leave such children out,
// so `wanted ? node : null` is right in their lists and wrong here: put it in `...[…].filter(Boolean)`.
const { spawnSync } = require('node:child_process');
if (!process.execArgv.includes('--expose-internals')) process.exit(spawnSync(process.execPath, ['--expose-internals', __filename], { stdio: 'inherit' }).status ?? 1);
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const acorn = require('internal/deps/acorn/acorn/dist/acorn');   // Node's own copy: nothing to install

const WRITES = new Set(['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren']);
const empty = n => n.type === 'Literal' && (n.value === null || n.value === false) || n.type === 'Identifier' && n.name === 'undefined';
const maybe = n => empty(n) || n.type === 'ConditionalExpression' && (maybe(n.consequent) || maybe(n.alternate))
  || n.type === 'LogicalExpression' && (n.operator === '&&' || maybe(n.right));
const children = n => Object.values(n).flat().filter(v => v && typeof v.type === 'string');
function found(source) {
  const out = [], walk = node => {
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && WRITES.has(node.callee.property.name))
      for (const arg of node.arguments) if (maybe(arg)) out.push([arg.loc.start.line, source.slice(arg.start, arg.end).replace(/\s+/g, ' ').slice(0, 90)]);
    children(node).forEach(walk);
  };
  walk(acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true }));
  return out;
}

assert.equal(found('box.append(a, b ? c : null); box.replaceChildren(b && c); box.before(b ? c : undefined);').length, 3, 'it sees them');
assert.equal(found("box.append(...[a, b ? c : null].filter(Boolean)); box.append(el('p', {}, [b ? c : null])); list.push(b ? c : null); box.append(b ? c : d);").length, 0, 'and only them');

const files = [], collect = folder => { for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
  const at = path.join(folder, entry.name);
  if (entry.isDirectory()) { if (entry.name !== 'vendor') collect(at); } else if (/\.m?js$/.test(entry.name)) files.push(at);
} };
const root = path.join(__dirname, '..');
collect(path.join(root, 'static/js'));
assert.ok(files.length > 500, 'the whole UI is read');
const wrong = files.flatMap(file => found(fs.readFileSync(file, 'utf8')).map(([line, text]) => `${path.relative(root, file).replaceAll('\\', '/')}:${line}  ${text}`));
assert.deepEqual(wrong, [], 'these would show the word null or false:\n' + wrong.join('\n'));
console.log(`PASS: ${files.length} UI files, no empty child is written as a word.`);
