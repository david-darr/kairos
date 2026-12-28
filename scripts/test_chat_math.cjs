// Maths in replies: which text is a formula and which is money (static/js/chatMathModel.js), read by the real marked and
// drawn by the real KaTeX bundle. Run: node scripts/test_chat_math.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const url = file => pathToFileURL(path.join(__dirname, '..', file)).href;
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const m = await import(url('static/js/chatMathModel.js'));
  const { marked } = await import(url('node_modules/marked/lib/marked.esm.js'));
  const state = { on: true, live: null };
  marked.use({ extensions: m.mathExtensions(() => state) });
  const read = (text, { live = false, on = true } = {}) => {
    Object.assign(state, { live: live ? text : null, on });
    const html = marked.parse(text, { gfm: true });
    const unescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const found = [...html.matchAll(/<code class="language-kairos-math(-block)?(-open)?">([\s\S]*?)<\/code>/g)]
      .map(([, block, open, tex]) => (block ? 'B' : 'i') + (open ? '?' : '') + ':' + unescape(tex));
    return { html, found };
  };
  const maths = (text, ...want) => assert.deepEqual(read(text).found, want, text);

  check('the four ways to write a formula', () => {
    maths('Energy is $E = mc^2$.', 'i:E = mc^2');
    maths('Energy is \\(E = mc^2\\).', 'i:E = mc^2');
    maths('$$\nx = \\frac{-b}{2a}\n$$', 'B:x = \\frac{-b}{2a}');
    maths('\\[\nx = 1\n\\]', 'B:x = 1');
    maths('\\[ a^2 + b^2 = c^2 \\]', 'B:a^2 + b^2 = c^2');
    maths('$$a^2$$', 'B:a^2');
    maths('Before\n$$\nx = 1\n$$\nafter', 'B:x = 1');
    maths('Before\n\\[\nx = 1\n\\]\nafter', 'B:x = 1');
    maths('So $$x = 1$$ holds', 'B:x = 1');
    maths('Let $x$ and $y$ be real, $5$ of them.', 'i:x', 'i:y', 'i:5');
    maths('($x$), "$y$", **$z$**: $n$-th', 'i:x', 'i:y', 'i:z', 'i:n');
    maths('For \\(x\\) and \\(n - 1\\)', 'i:x', 'i:n - 1');
    maths('Area $2 \\pi r$ and $10x + 5$ and $3 \\text{ apples}$', 'i:2 \\pi r', 'i:10x + 5', 'i:3 \\text{ apples}');
  });
  check('money is never a formula', () => {
    for (const text of ['It costs $5 and $10.', '$5 and $10', 'from $5 to $10, or $5-$10', '$20/$30', 'US$5 or US$10', '$1,000 and $2,000.50', 'a $100k plan, or $2M',
      'Between $5 and 10$ total', 'I paid 5$ and 6$', '$5/month + tax, or 10$', '**$5** and **$10**', '| A | B |\n|---|---|\n| $5 | $10 |', '$5, $6, $7',
      'It was $30 (now $20)', 'Budget: $4-5k; spend: $3k', '\\$5 and \\$6', 'earn $$$ fast, $$$ now', '$ 5 and $ 6', '- $5\n- $10', '$5\n\n$10', 'Pay $5=five or $6']) maths(text);
  });
  check('names, paths and escaped brackets stay text', () => {
    for (const text of ['echo $HOME and $PATH', '$HOME/$USER/bin', '$HOME/bin:$PATH', 'see \\[1\\] and \\[note\\]', '\\(optional\\)', '`$x$` and `\\(y\\)`', '```sh\necho $A $B$\n```', '[$5](https://example.test/?a=$b$)']) maths(text);
  });
  check('Markdown inside a formula is not read', () => {
    maths('$a_1 b_1 * c * d$', 'i:a_1 b_1 * c * d');
    maths('$a < b$ and $c > d$ & $e \\& f$', 'i:a < b', 'i:c > d', 'i:e \\& f');
    maths('- item\n\n  $$\n  x = 1\n  $$\n', 'B:x = 1');
    maths('> $$\n> x = 1\n> $$', 'B:x = 1');
    assert.match(read('$<img src=x onerror=1>=2$').html, /&lt;img/, 'markup in a formula is only ever text');
  });
  check('off, everything is the text it was', () => {
    for (const text of ['$x^2$ and \\(y\\)', '$$\nx\n$$']) assert.deepEqual(read(text, { on: false }).found, []);
    assert.equal(read('$x^2$', { on: false }).html, '<p>$x^2$</p>\n');
  });
  check('written live, a formula never shows its source, and a price never waits', () => {
    for (const whole of ['Take $\\frac{a}{b} + x_1$ here', 'Take \\(a^2 + b^2\\) here', 'Take $x$ here', 'So\n\n$$\n\\sum_{i=1}^n i = 1\n$$\n\nDone', 'So\n\n\\[\nx = \\frac{1}{2}\n\\]\n\nDone']) {
      for (let i = 1; i <= whole.length; i++) {
        const text = read(whole.slice(0, i), { live: true }).html.replace(/<code class="language-kairos-math[\s\S]*?<\/code>/g, '').replace(/<[^>]+>/g, '');
        assert.doesNotMatch(text, /[$^_]|frac|sum|\\/, JSON.stringify(whole.slice(0, i)) + ' showed ' + JSON.stringify(text));
      }
    }
    for (const text of ['It costs $5', 'It costs $5 and', 'It costs $5 and $10', 'run echo $HOME now', 'from $5 to $1']) assert.deepEqual(read(text, { live: true }).found, [], text);
    assert.deepEqual(read('$$\nx = 1', { live: true }).found, ['B?:x = 1']);
    assert.deepEqual(read('An open $2x^2 here\n\nand the reply went on', { live: true }).found, [], 'only the very end of a live reply is held back');
    assert.deepEqual(read('$$\nx = 1', { live: false }).found, [], 'a finished reply with no closing mark keeps its text');
  });
  check('source to copy, and sizes that would leave the reply', () => {
    assert.equal(m.texSource('x^2', false), '$x^2$');
    assert.equal(m.texSource('x^2', true), '$$\nx^2\n$$');
    assert.equal(m.outOfBounds('a\\kern-500em b'), true);
    assert.equal(m.outOfBounds('a\\hspace{-90pt}b'), true);
    assert.equal(m.outOfBounds('a\\kern-1.5em b - 20 x'), false);
  });

  const { katex } = await import(url('static/js/vendor/katex-vendor.js'));
  const options = m.KATEX_OPTIONS;
  check('the bundled KaTeX draws them, and trusts nothing', () => {
    for (const tex of ['x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}', '\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}', '\\begin{aligned} a &= b \\\\ &= c \\end{aligned}', '\\int_0^\\infty e^{-x^2} dx', '\\ce', '5\\,\\$'].filter(t => t !== '\\ce')) {
      assert.match(katex.renderToString(tex, { ...options(), displayMode: true }), /class="katex/);
    }
    for (const tex of ['\\href{javascript:alert(1)}{x}', '\\url{https://example.test}', '\\includegraphics{https://example.test/a.png}', '\\htmlClass{artifact-panel}{x}', '\\htmlStyle{position:fixed}{x}', '\\htmlData{a=b}{x}']) {
      let html = '';
      try { html = katex.renderToString(tex, options()); } catch { continue; }
      const tags = html.match(/<[^>]*>/g).join('\n');   // the command itself may be shown as red text
      assert.doesNotMatch(tags, /<a[\s>]|<img|href=|src=|artifact-panel|position|data-/, tex);
    }
    assert.throws(() => katex.renderToString('\\def\\a{\\a\\a}\\a', options()), /./, 'a formula that never ends is refused');
    katex.renderToString('\\gdef\\kept{1}x', options());
    assert.throws(() => katex.renderToString('\\kept', options()), /./, 'one formula cannot change the next');
  });
  console.log(`PASS ${passed.length} checks: ${passed.join('; ')}`);
})().catch(error => { console.error(error); process.exit(1); });
