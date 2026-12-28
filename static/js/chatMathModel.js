// Where a formula starts and ends in a reply (pure; scripts/test_chat_math.cjs). Read by marked as two extensions, so code,
// links and lists keep their own rules. Four ways to write one, whichever the model prefers:
//   $x^2$   \(x^2\)              in the line
//   $$ ... $$   \[ ... \]        on its own
// and a ```math block (chatContent.js). Money is never a formula: "$5 and $10", "US$5", "$20/$30", "a $100k plan, b$".

export const MAX_TEX = 8000;
const INLINE = 'language-kairos-math', BLOCK = 'language-kairos-math-block';
export const MATH_CLASSES = { inline: INLINE, block: BLOCK, open: '-open' };
const escapeHtml = text => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The words left once commands (\frac, \text{...}) are out of it.
const bare = tex => tex.replace(/\\(?:text[a-z]*|mathrm|mathit|mathbf|mathsf|operatorname\*?|mbox)\s*\{[^{}]*\}/g, ' ').replace(/\\[a-zA-Z]+/g, ' ').replace(/[_^]\{[^{}]*\}/g, ' ');
const SIGNS = /[\\^_=<>+*|{}]/;
const wordInLine = tex => /(?:^|\s)[A-Za-z]{2,}(?=[\s,.;:]|$)/.test(tex) && /\s/.test(tex.trim());

// Between single dollars: a formula, or two prices with words between them?
export function dollarsAreMath(tex) {
  if (!tex || /^\s|\s$/.test(tex) || tex.length > MAX_TEX || /\n\s*\n/.test(tex)) return false;
  const words = bare(tex);
  if (/^\d[\d,.]*\s*(?:[kKmMbB]\b)?/.test(tex) && /[A-Za-z]{3,}|\s[A-Za-z]{2,}(?:\s|$)/.test(words)) return false;
  return SIGNS.test(tex) || !wordInLine(words);
}

// Between \( \) or \[ \]: Markdown also escapes plain brackets this way ("\[1\]", "\(optional\)").
export function bracketsAreMath(tex, block) {
  const inner = tex.trim();
  if (!inner || inner.length > MAX_TEX || /\n\s*\n/.test(inner)) return false;
  if (SIGNS.test(inner)) return true;
  if (block) return /[-/]/.test(inner) && !/[A-Za-z]{3,}/.test(inner) && /[A-Za-z]/.test(inner);
  return !/[A-Za-z]{3,}/.test(inner);
}

// The index of `close` in `text` from `from`, past anything a backslash escapes.
function closing(text, close, from) {
  for (let i = from; i < text.length; i++) {
    if (text.startsWith(close, i)) return i;
    if (text[i] === '\\') i++;
  }
  return -1;
}

// A formula in the line at the start of `src`: { raw, tex, display } or null. `before`: the character just before it.
export function inlineMath(src, before = '') {
  if (src.startsWith('$$')) {
    if (src[2] === '$' || before === '$') return null;
    const end = closing(src, '$$', 2);
    if (end < 0) return null;
    const tex = src.slice(2, end);
    return tex.trim() && tex.length <= MAX_TEX && !/\n\s*\n/.test(tex) ? { raw: src.slice(0, end + 2), tex: tex.trim(), display: true } : null;
  }
  if (src[0] === '$') {
    if (/[\w$\\]/.test(before)) return null;
    const end = closing(src, '$', 1);
    // A closing dollar touches the formula and nothing that would make it a price or a name ("$HOME/$USER").
    if (end < 0 || /[\w$]/.test(src[end + 1] || '')) return null;
    const tex = src.slice(1, end);
    return dollarsAreMath(tex) ? { raw: src.slice(0, end + 1), tex, display: false } : null;
  }
  const open = src.slice(0, 2);
  if (open !== '\\(' && open !== '\\[') return null;
  const block = open === '\\[', end = closing(src, block ? '\\]' : '\\)', 2);
  if (end < 0) return null;
  const tex = src.slice(2, end);
  return bracketsAreMath(tex, block) ? { raw: src.slice(0, end + 2), tex: tex.trim(), display: block } : null;
}

// A formula on its own lines at the start of `src`.
export function blockMath(src) {
  const start = src.match(/^ {0,3}(\$\$|\\\[)/);
  if (!start || (start[1] === '$$' && src[start[0].length] === '$')) return null;
  const from = start[0].length, close = start[1] === '$$' ? '$$' : '\\]';
  const end = closing(src, close, from);
  if (end < 0) return null;
  const tex = src.slice(from, end), rest = src.slice(end + 2).match(/^[ \t]*(?:\n+|$)/);
  if (!rest || !tex.trim() || tex.length > MAX_TEX || /\n[ \t]*\n/.test(tex)) return null;
  if (close === '\\]' && !bracketsAreMath(tex, true)) return null;
  return { raw: src.slice(0, end + 2) + rest[0], tex: tex.trim() };
}

// A formula the model is still writing, at the end of a live reply: `src` runs to the end of the text and holds its opening
// mark but not its closing one. Held back (drawn as far as it reads) so its source never flashes by as text. A dollar is
// held only while it can still be one: three characters, or once a maths sign follows; a price goes straight to text.
export function openMath(src, before = '') {
  if (/\n[ \t]*\n/.test(src) || src.length > MAX_TEX) return null;
  if (src.trimEnd() === '\\') return { raw: src, tex: '', display: false };   // the first half of \( or \[
  if (src.startsWith('$$') && src[2] !== '$' && before !== '$') return closing(src, '$$', 2) < 0 ? { raw: src, tex: src.slice(2).replace(/\$$/, '').trim(), display: true } : null;
  if (src[0] === '$' && !/[\w$\\]/.test(before)) {
    const tex = src.slice(1);
    if (closing(src, '$', 1) >= 0 || /^\s/.test(tex) || tex.includes('\n')) return null;
    if (/^\d/.test(tex) ? !/[\\^_=]/.test(tex) : tex.length > 3 && !/[\\^_=+]/.test(tex)) return null;
    return tex.length > 400 || !dollarsAreMath(tex.trimEnd() || 'x') ? null : { raw: src, tex: tex.trim(), display: false };
  }
  const open = src.slice(0, 2);
  if (open !== '\\(' && open !== '\\[') return null;
  const block = open === '\\[', tex = src.slice(2);
  if (closing(src, block ? '\\]' : '\\)', 2) >= 0) return null;
  return tex.trim().length > 3 && !bracketsAreMath(tex, block) ? null : { raw: src, tex: tex.trim(), display: block };
}

// The first place in `src` a formula could start, not counting an escaped mark.
export function nextStart(src) {
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '$') return i;
    if (src[i] !== '\\') continue;
    if (src[i + 1] === '(' || src[i + 1] === '[' || !src.slice(i + 1).trim()) return i;
    i++;
  }
  return -1;
}

export const mayHoldMath = text => /\$|\\[([]|(?:`{3}|~{3})\s*math\b/.test(text);

// marked's two extensions. `state()` answers { on, live }: off, every mark stays the text it was. `live`: the text of a reply
// still being written, or null; only a formula left open at the very end of it is held back.
export function mathExtensions(state) {
  const atEnd = src => { const { live } = state(); return typeof live === 'string' && live.trimEnd().endsWith(src.trimEnd()); };
  const html = token => `<code class="${token.display ? BLOCK : INLINE}${token.open ? MATH_CLASSES.open : ''}">${escapeHtml(token.tex)}</code>`;
  return [{
    name: 'kairosMathBlock', level: 'block',
    start(src) {
      if (!state().on) return undefined;
      for (const match of src.matchAll(/(?:^|\n)( {0,3}(?:\$\$|\\\[))/g)) {
        const at = match.index + match[0].length - match[1].length;
        if (blockMath(src.slice(at)) || (atEnd(src) && openMath(src.slice(at).trimStart()))) return at;
      }
      return undefined;
    },
    tokenizer(src) {
      if (!state().on) return undefined;
      const found = blockMath(src);
      if (found) return { type: 'kairosMathBlock', raw: found.raw, tex: found.tex, display: true };
      const lead = src.match(/^ {0,3}/)[0], open = /^ {0,3}(?:\$\$|\\\[)/.test(src) && atEnd(src) && openMath(src.slice(lead.length));
      return open ? { type: 'kairosMathBlock', raw: src, tex: open.tex, display: true, open: true } : undefined;
    },
    renderer: token => `<p>${html(token)}</p>\n`,
  }, {
    name: 'kairosMath', level: 'inline',
    start(src) { const at = state().on ? nextStart(src) : -1; return at < 0 ? undefined : at; },
    tokenizer(src, tokens) {
      if (!state().on || !/^(?:\$|\\[([]|\\\s*$)/.test(src)) return undefined;
      const before = tokens.at(-1)?.raw?.at(-1) || '';
      const found = inlineMath(src, before), open = !found && atEnd(src) && openMath(src, before), math = found || open;
      return math ? { type: 'kairosMath', raw: math.raw, tex: math.tex, display: math.display, open: !!open } : undefined;
    },
    renderer: html,
  }];
}

// What Copy and a copied selection give back.
export const texSource = (tex, display) => display ? `$$\n${tex}\n$$` : `$${tex}$`;

// A size that could push a formula far outside its reply (KaTeX caps large sizes, not negative ones).
export const outOfBounds = tex => /-\s*(?:\d{2,}|\d*[6-9])(?:\.\d*)?\s*(?:em|ex|mu|pt|px|mm|cm|in|bp|pc|dd|cc|nd|nc|sp)\b/.test(tex);

// KaTeX's settings, new for each formula (`macros` is written to by \gdef). `trust` off: no links, pictures, classes or
// styles from a formula. The limits stop one that would run or grow for ever.
export const KATEX_OPTIONS = (display = false) => ({ displayMode: display, trust: false, strict: 'ignore', throwOnError: true, maxExpand: 300, maxSize: 20, macros: {} });
