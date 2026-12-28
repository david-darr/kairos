// No :has() on the page's root in the desktop styles, and no `[style]` inside any :has() (2026-12-16).
//   node scripts/css-root-has-checks.cjs
// Why: `:root:has(.x) #y` makes the browser look through the whole page for .x the first time #y is styled. From then
// on every element is marked as one whose changes may matter to a :has(), and each node added or removed, each `hidden`,
// `aria-label` or `aria-selected` written, anywhere, makes it work out the styles of the whole page again (measured:
// 9 to 18 ms a change on a small page, layout-jank-checks.cjs). One such rule slowed every tab, popout and streamed reply
// for the rest of the session: the reply pill's (`:root:has(.agent-conversation-page) #chat-progress-host`, in 2.3) and
// the Chats list's (`.rd-history-docked:has(#rd-history)`, 2.4.0). `[style]` inside a :has() did the same to every inline
// style write. Say it with a class on the root instead (rd-history-chats), set by the code that knows.
// The same on a conversation's scroller or list (2026-12-22): `.bots-transcript:has(.bv-new)`, which only centred the words
// "New chat", restyled every message on every streamed word (60 to 90 ms a word at a laptop's speed; 4 ms without it).
// The phone's styles (inside a max-width media query) still have some: listed in KNOWN, to be moved the same way; a new
// one fails here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const ROOT_PART = /(^|[\s>+~,(])(:root|html|body|\.kairos-redesign)(?![\w-])/;
// Phone-only rules that still anchor a :has() on the root: file -> how many. Lower a number when one goes; never raise it.
const KNOWN = { 'static/css/interface.css': 2, 'static/css/redesign-mobile.css': 7, 'static/css/redesign-tabbar.css': 1 };

// Every style rule of a sheet as { selector, media: [the @media conditions around it] }.
function rules(text) {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
  const out = [], stack = [];
  let start = 0, quote = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === ';') { start = i + 1; continue; }
    if (c === '{') {
      const prelude = css.slice(start, i).trim();
      const line = css.slice(0, start).split('\n').length + (css.slice(start, i).match(/^\s*/)[0].split('\n').length - 1);
      if (!prelude.startsWith('@')) out.push({ selector: prelude, line, media: stack.filter(s => s.startsWith('@media')) });
      stack.push(prelude); start = i + 1;
    } else if (c === '}') { stack.pop(); start = i + 1; }
  }
  return out;
}
// The compound selectors that carry a :has(), each with that :has()'s argument: "a b:has(c) d" gives ["b:has(c)", "c"].
function hasParts(selector) {
  const found = [];
  for (let at = selector.indexOf(':has('); at !== -1; at = selector.indexOf(':has(', at + 1)) {
    let depth = 1, end = at + 5;
    for (; end < selector.length && depth; end++) depth += selector[end] === '(' ? 1 : selector[end] === ')' ? -1 : 0;
    let from = at;
    for (let depthBack = 0; from > 0; from--) {
      const c = selector[from - 1];
      if (c === ')') depthBack++; else if (c === '(') { if (!depthBack) break; depthBack--; }
      else if (!depthBack && /[\s>+~,]/.test(c)) break;
    }
    found.push({ compound: selector.slice(from, end), argument: selector.slice(at + 5, end - 1) });
  }
  return found;
}
const phoneOnly = media => media.some(m => /max-width:\s*(\d+)px/.test(m) && Number(m.match(/max-width:\s*(\d+)px/)[1]) <= 768);

const files = [...fs.readdirSync(path.join(root, 'static', 'css')).filter(f => f.endsWith('.css')).map(f => `static/css/${f}`),
  ...fs.readdirSync(path.join(root, 'tabs')).flatMap(tab => { try { return fs.readdirSync(path.join(root, 'tabs', tab)).filter(f => f.endsWith('.css')).map(f => `tabs/${tab}/${f}`); } catch { return []; } })];
const CONVERSATION = /(\.bots-transcript|\.bots-log|#chat-messages|\.chat-messages)(?![\w-])/;
const conversation = [];
const desktop = [], styleInside = [], phone = {};
let seen = 0;
for (const file of files) {
  for (const rule of rules(fs.readFileSync(path.join(root, file), 'utf8'))) {
    for (const part of hasParts(rule.selector)) {
      seen++;
      const where = `${file}:${rule.line}  ${rule.selector.replace(/\s+/g, ' ').slice(0, 140)}`;
      if (/\[\s*style\b/.test(part.argument)) styleInside.push(where);
      // The root itself, or a :has() the root's compound wraps (.kairos-redesign:is(:has(a), :has(b))).
      const before = rule.selector.slice(0, rule.selector.indexOf(part.compound) + part.compound.indexOf(':has('));
      const compound = before.slice(Math.max(before.lastIndexOf(' '), before.lastIndexOf(',')) + 1) + ':has(';
      if (CONVERSATION.test(compound)) conversation.push(where);
      if (!ROOT_PART.test(' ' + compound.replace(/:has\($/, ''))) continue;
      if (phoneOnly(rule.media)) phone[file] = (phone[file] || 0) + 1; else desktop.push(where);
    }
  }
}
assert.ok(seen > 100, `the styles' :has() rules were read (${seen})`);
assert.deepEqual(desktop, [], 'A :has() on the root in the desktop styles makes every change in the page a reason to work out all its styles again: use a class on the root');
assert.deepEqual(conversation, [], 'A :has() on a conversation makes every streamed word a reason to restyle all of it: use a class, set by the code that draws it');
assert.deepEqual(styleInside, [], '`[style]` inside :has() makes every inline style write a reason to work out styles again: use a class');
for (const [file, count] of Object.entries(phone)) assert.ok(count <= (KNOWN[file] || 0), `${file}: ${count} phone-only :has() rules on the root, ${KNOWN[file] || 0} known: use a class on the root for the new one`);
console.log(`PASS: no :has() on the root in the desktop styles, no [style] inside :has() (${seen} :has() read in ${files.length} files; ${Object.values(phone).reduce((a, b) => a + b, 0)} phone-only ones known).`);
