#!/usr/bin/env node
// Library controls checks (Library Redesign build spec, section 4; phase 1, 2026-12-10).
// David's rule: no control in the Library shows the browser's or the operating system's own UI.
//
//   node scripts/library-controls-checks.cjs
//
// Plain Node, no Electron. Scans the Library's parts and the components page, and fails on:
//   - a native <select>, <details>, <dialog>, or input type number, range, color or date;
//   - a bare checkbox or radio input (the parts use role="switch" and role="radio" buttons);
//   - a title= tooltip (the parts use tooltip() with aria-describedby), in markup, in an el() call or set from code;
//   - a focusable element whose classes have no explicit :focus-visible rule in library-controls.css;
//   - a raw colour in library-controls.css (theme tokens only);
//   - a control style without its own appearance and tap-highlight reset.
// It also runs itself on known-bad samples first, so a check that stops catching anything fails too.
// scripts/test_changed.py lists it in NODE_CHECKS; the files below are what select it.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PARTS = ['static/js/libraryControls.js', 'static/js/switchControl.js'];
const PAGE = 'docs/dev/library-controls.html';
const CSS = 'static/css/library-controls.css';
// Phase 2 (the frame, Overview, Makes, Files & sources): the Library view, its frame and pages, and its own styles.
const FRAME_CSS = 'static/css/library.css';
// Phase 4 (a make's Library tab and its Share sheet).
const MAKE_CSS = 'static/css/library-make.css';
const STYLES = [CSS, FRAME_CSS, MAKE_CSS];
// Older stylesheets whose :focus-visible rules still cover parts the Library reuses (the Makes cards and menus).
// Read for their focus rules only; their colours are not this check's.
const FOCUS_STYLES = ['static/css/makes-gallery.css', 'static/css/design-canvas.css', 'static/css/makes-pane.css'];
// Later Library phases add their files here (the Vault, the make tab).
const LIBRARY_FILES = [...PARTS, PAGE, 'static/js/views/library.js', 'static/js/libraryFrame.js', 'static/js/libraryTabs.js',
  'static/js/libraryOverview.js', 'static/js/librarySources.js', 'static/js/makesGallery.js',
  'static/js/libraryMake.js', 'static/js/libraryShareSheet.js', 'static/js/libraryMakeEdit.js', 'static/js/libraryDesign.js'];

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Drops // and /* */ comments (outside strings) so a comment that names a banned thing does not count.
function stripComments(text) {
  let out = '', i = 0, quote = null;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === quote) quote = null;
      i += 1; continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i += 1; continue; }
    if (c === '/' && n === '*') { const end = text.indexOf('*/', i + 2); const chunk = text.slice(i, end < 0 ? text.length : end + 2); out += chunk.replace(/[^\n]/g, ' '); i += chunk.length; continue; }
    if (c === '/' && n === '/' && !/:$/.test(out)) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; continue; }
    if (c === '<' && text.startsWith('<!--', i)) { const end = text.indexOf('-->', i); const chunk = text.slice(i, end < 0 ? text.length : end + 3); out += chunk.replace(/[^\n]/g, ' '); i += chunk.length; continue; }
    out += c; i += 1;
  }
  return out;
}
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// The attributes object of every el(tag, {...}) / h(tag, {...}) call, with the tag.
function elCalls(text) {
  const calls = [];
  const re = /\b(?:el|h)\(\s*(['"`])([a-zA-Z0-9-]+)\1\s*(,\s*\{)?/g;
  let m;
  while ((m = re.exec(text))) {
    let attrs = '';
    if (m[3]) {
      let depth = 0, i = m.index + m[0].length - 1;
      const start = i;
      for (; i < text.length; i += 1) {
        if (text[i] === '{') depth += 1;
        else if (text[i] === '}') { depth -= 1; if (!depth) break; }
      }
      attrs = text.slice(start, i + 1);
    }
    calls.push({ tag: m[2].toLowerCase(), attrs, index: m.index });
  }
  return calls;
}
// Top-level keys of an attributes object literal: { class: 'x', 'aria-label': y, type: 'text' } -> Map.
function topKeys(attrs) {
  const keys = new Map();
  let depth = 0, quote = null;
  for (let i = 0; i < attrs.length; i += 1) {
    const c = attrs[i];
    if (quote) { if (c === '\\') i += 1; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') {
      if (depth === 1) {
        const end = attrs.indexOf(c, i + 1);
        const word = attrs.slice(i + 1, end);
        const after = attrs.slice(end + 1).match(/^\s*:\s*/);
        if (after && /^[\w-]+$/.test(word)) { keys.set(word, valueAt(attrs, end + 1 + after[0].length)); i = end; continue; }
      }
      quote = c; continue;
    }
    if ('{[('.includes(c)) { depth += 1; continue; }
    if ('}])'.includes(c)) { depth -= 1; continue; }
    if (depth === 1 && /[A-Za-z_$]/.test(c) && /[{,\s]/.test(attrs[i - 1])) {
      const m = attrs.slice(i).match(/^([A-Za-z_$][\w$]*)\s*:\s*/);
      if (m) { keys.set(m[1], valueAt(attrs, i + m[0].length)); i += m[0].length - 1; }
    }
  }
  return keys;
}
function valueAt(text, start) {
  let depth = 0, quote = null, i = start;
  for (; i < text.length; i += 1) {
    const c = text[i];
    if (quote) { if (c === '\\') i += 1; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if ('{[('.includes(c)) depth += 1;
    else if ('}])'.includes(c)) { if (!depth) break; depth -= 1; }
    else if (c === ',' && !depth) break;
  }
  return text.slice(start, i).trim();
}
const literal = value => { const m = /^(['"`])([^'"`]*)\1$/.exec(value || ''); return m ? m[2] : null; };

const BANNED_TAGS = ['select', 'details', 'summary', 'dialog'];
const BANNED_TYPES = ['number', 'range', 'color', 'date', 'datetime-local', 'time', 'month', 'week', 'checkbox', 'radio'];

// Native controls and title= in markup or code.
function scanNative(rel, raw) {
  const text = stripComments(raw);
  const problems = [];
  const add = (index, what) => problems.push(`${rel}:${lineOf(text, index)}: ${what}`);
  let m;
  const tagRe = new RegExp(`<(${BANNED_TAGS.join('|')})\\b`, 'gi');
  while ((m = tagRe.exec(text))) add(m.index, `native <${m[1].toLowerCase()}>`);
  const typeRe = new RegExp(`\\btype\\s*=\\s*["']?(${BANNED_TYPES.join('|')})\\b`, 'gi');
  while ((m = typeRe.exec(text))) add(m.index, `native input type="${m[1].toLowerCase()}"`);
  const titleRe = /<[a-zA-Z][^>]*\stitle\s*=/g;
  while ((m = titleRe.exec(text))) add(m.index, 'title= tooltip in markup (use tooltip())');
  const setTitle = /setAttribute\(\s*['"]title['"]|\.title\s*=(?!=)|createElement\(\s*['"](select|details|dialog)['"]/g;
  while ((m = setTitle.exec(text))) add(m.index, m[1] ? `native <${m[1]}>` : 'title set from code (use tooltip())');
  for (const call of elCalls(text)) {
    if (BANNED_TAGS.includes(call.tag)) add(call.index, `native <${call.tag}> built with el()`);
    if (!call.attrs) continue;
    const keys = topKeys(call.attrs);
    if (keys.has('title')) add(call.index, `title attribute on <${call.tag}> (use tooltip())`);
    const type = literal(keys.get('type'));
    if (call.tag === 'input' && type && BANNED_TYPES.includes(type)) add(call.index, `native input type "${type}"`);
  }
  return problems;
}

// Classes that have an explicit :focus-visible rule in the stylesheet.
function focusClasses(css) {
  const classes = new Set();
  const clean = stripComments(css);
  const re = /([^{}]+)\{/g;
  let m;
  while ((m = re.exec(clean))) {
    const selector = m[1];
    if (!selector.includes(':focus-visible') || selector.trim().startsWith('@')) continue;
    for (const c of selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) classes.add(c[1]);
  }
  return classes;
}

const FOCUSABLE_TAGS = new Set(['button', 'input', 'textarea', 'a']);
// Focusable elements built in the parts (by el()), and in the page's markup, each with its classes.
function scanFocus(rel, raw, covered) {
  const text = stripComments(raw);
  const problems = [];
  for (const call of elCalls(text)) {
    const keys = call.attrs ? topKeys(call.attrs) : new Map();
    const tabindex = literal(keys.get('tabindex'));
    const focusable = (FOCUSABLE_TAGS.has(call.tag) && tabindex !== '-1') || tabindex === '0';
    if (!focusable) continue;
    const cls = keys.get('class');
    const names = cls ? [...cls.matchAll(/(?:^|[\s'"`{}])([a-z][\w-]*[a-z0-9])(?=$|[\s'"`$])/gi)].map(x => x[1]).filter(n => /^(kc|rd|custom|bots|lib|library|makes|design)-/.test(n) || n === 'kc') : [];
    if (!names.length) { problems.push(`${rel}:${lineOf(text, call.index)}: focusable <${call.tag}> with no class to give it a :focus-visible style`); continue; }
    if (!names.some(n => covered.has(n))) problems.push(`${rel}:${lineOf(text, call.index)}: focusable <${call.tag}> .${names.join('.')} has no :focus-visible rule in ${CSS}`);
  }
  // Markup: buttons, inputs and anything with tabindex="0".
  const tagRe = /<(button|input|textarea|a|div|span)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(text))) {
    const tag = m[1].toLowerCase(), attrs = m[2];
    const tabindex = (attrs.match(/tabindex\s*=\s*["']?(-?\d+)/) || [])[1];
    const focusable = (FOCUSABLE_TAGS.has(tag) && tabindex !== '-1' && !(tag === 'a' && !/href=/.test(attrs))) || tabindex === '0';
    if (!focusable) continue;
    const names = ((attrs.match(/class\s*=\s*["']([^"']*)["']/) || [])[1] || '').split(/\s+/).filter(Boolean);
    if (!names.some(n => covered.has(n))) problems.push(`${rel}:${lineOf(text, m.index)}: focusable <${tag}> without a :focus-visible rule`);
  }
  return problems;
}

// Theme tokens only, and every control resets the browser's own look.
function scanCss(rel, raw) {
  const text = stripComments(raw);
  const problems = [];
  let m;
  const hex = /#[0-9a-fA-F]{3,8}\b(?![\w-])/g;
  while ((m = hex.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 3), m.index);
    if (/url\(|\w$/.test(before)) continue;
    problems.push(`${rel}:${lineOf(text, m.index)}: raw colour ${m[0]} (use a theme token)`);
  }
  const fn = /\b(rgba?|hsla?|oklch|lab|lch)\(\s*(?!var\()[\d.]/g;
  while ((m = fn.exec(text))) problems.push(`${rel}:${lineOf(text, m.index)}: raw colour ${m[1]}() (use a theme token)`);
  const named = /:\s*(?:[^;{}]*\s)?(white|black|red|blue|green|yellow|orange|purple|gray|grey)\b(?![\w-])/gi;
  while ((m = named.exec(text))) problems.push(`${rel}:${lineOf(text, m.index)}: named colour ${m[1]} (use a theme token)`);
  const glow = /box-shadow\s*:[^;]*\b0 0 \d+px[^;]*var\(--(rd-gold|rd-focus|accent)/g;
  while ((m = glow.exec(text))) problems.push(`${rel}:${lineOf(text, m.index)}: a glow shadow (rings are outlines on :focus-visible)`);
  for (const need of ['-webkit-appearance: none', 'appearance: none', '-webkit-tap-highlight-color: transparent', 'prefers-reduced-motion: reduce']) {
    if (!text.includes(need)) problems.push(`${rel}: missing "${need}"`);
  }
  if (/:focus(?![-\w])(?!:not)(?![^{]*:not\(:focus-visible\))[^{]*\{[^}]*outline\s*:\s*2px/.test(text)) problems.push(`${rel}: a ring on plain :focus (keyboard focus only: use :focus-visible)`);
  return problems;
}

// -- Self-test: each rule must catch its sample ----------------------------------------------------------
function selfTest() {
  const covered = new Set(['kc-good']);
  const samples = [
    ['native select', scanNative('t.html', '<select><option>a</option></select>')],
    ['native details', scanNative('t.html', '<details><summary>x</summary></details>')],
    ['native dialog', scanNative('t.js', "const d = el('dialog', { class: 'x' });")],
    ['number input', scanNative('t.js', "el('input', { type: 'number' })")],
    ['range input', scanNative('t.html', '<input type="range">')],
    ['color input', scanNative('t.html', "<input type='color'>")],
    ['date input', scanNative('t.js', "el('input', { class: 'a', type: \"date\" })")],
    ['bare checkbox', scanNative('t.html', '<input type="checkbox">')],
    ['bare radio', scanNative('t.js', "el('input', { type: 'radio', name: 'x' })")],
    ['title in markup', scanNative('t.html', '<button title="Close">x</button>')],
    ['title in el()', scanNative('t.js', "el('button', { class: 'kc-good', title: label })")],
    ['title from code', scanNative('t.js', "node.title = 'Close';")],
    ['setAttribute title', scanNative('t.js', "node.setAttribute('title', 'x');")],
    ['focus rule missing', scanFocus('t.js', "el('button', { type: 'button', class: 'kc-bad' })", covered)],
    ['focus rule missing (markup)', scanFocus('t.html', '<div class="kc-bad" tabindex="0">x</div>', covered)],
    ['raw hex colour', scanCss('t.css', '.a { color: #fff; -webkit-appearance: none; appearance: none; -webkit-tap-highlight-color: transparent; } @media (prefers-reduced-motion: reduce) {}')],
    ['raw rgb colour', scanCss('t.css', '.a { color: rgb(1, 2, 3); -webkit-appearance: none; appearance: none; -webkit-tap-highlight-color: transparent; } @media (prefers-reduced-motion: reduce) {}')],
    ['missing reset', scanCss('t.css', '.a { color: var(--rd-ink); }')],
  ];
  const clean = [
    ['comment mentions <select>', scanNative('t.js', '// replaces <select> and title= tooltips\nconst a = 1;')],
    ['title as data', scanNative('t.js', "const tab = { title: 'Notes' }; el('span', { class: 'x', text: tab.title });")],
    ['covered focus', scanFocus('t.js', "el('button', { type: 'button', class: `kc-good${x ? ' kc-more' : ''}` })", covered)],
    ['tabindex -1', scanFocus('t.js', "el('button', { class: 'kc-bad', tabindex: '-1' })", covered)],
  ];
  const failed = [];
  for (const [name, found] of samples) if (!found.length) failed.push(`self-test: "${name}" was not caught`);
  for (const [name, found] of clean) if (found.length) failed.push(`self-test: "${name}" was flagged: ${found[0]}`);
  return failed;
}

function main() {
  const problems = [...selfTest()];
  for (const rel of [...LIBRARY_FILES, ...STYLES]) if (!fs.existsSync(path.join(ROOT, rel))) problems.push(`${rel}: missing`);
  if (problems.length) return finish(problems);
  const css = read(CSS);
  const covered = new Set([...STYLES, ...FOCUS_STYLES].flatMap(rel => [...focusClasses(read(rel))]));
  for (const rel of LIBRARY_FILES) {
    const text = read(rel);
    problems.push(...scanNative(rel, text), ...scanFocus(rel, text, covered));
  }
  for (const rel of STYLES) problems.push(...scanCss(rel, read(rel)));
  // The parts are built on what exists (spec section 4), not second copies.
  const parts = read('static/js/libraryControls.js');
  for (const [name, from] of [['customSelect', "./api.js"], ['openMenu', "./botsUi.js"], ['fitMenu', "./menuFit.js"], ['switchButton', "./switchControl.js"], ['segmented', "./kairosParts.js"]]) {
    if (!new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'${from.replace('.', '\\.')}'`).test(parts)) problems.push(`static/js/libraryControls.js: should build on ${name} from ${from}`);
  }
  if (!/from '\.\/switchControl\.js'/.test(read('static/js/botsUi.js'))) problems.push('static/js/botsUi.js: the Bots switch should use the shared switchControl.js');
  return finish(problems);
}

function finish(problems) {
  if (problems.length) {
    console.log(`FAIL library-controls-checks: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
    for (const p of problems) console.log(`  - ${p}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS library-controls-checks: ${LIBRARY_FILES.length} Library files and ${STYLES.join(', ')} use only Kairos controls`);
  }
}

main();
