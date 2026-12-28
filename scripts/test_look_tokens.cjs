// The colours of a look of one's own (static/js/appearance.js) and where the 2.4.0 pages take theirs, without a window. The pages
// themselves are measured in scripts/bots-looks-checks.cjs (ui-smoke --bots-looks-only).
// Run: node scripts/test_look_tokens.cjs (re-launches itself with --experimental-vm-modules)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
if (!vm.SourceTextModule) {
  const r = require('node:child_process').spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', __filename, ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const light = c => c.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
const ratio = (a, b) => { const x = light(a), y = light(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
const numbers = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
const hex = value => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
// An ink as it is seen on its fill: Animated's --bg-panel-solid lets the fill through.
const seen = (ink, fill) => { const [r, g, b, a = 1] = ink.match(/[\d.]+/g).map(Number); return [r, g, b].map((v, i) => v * a + fill[i] * (1 - a)); };
const rules = file => [...read('static/css/' + file).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [`${file}: ${selector.trim()}`, body, body.match(/(?<![\w-])color:\s*([^;]+)/)?.[1].trim() || '']);
const sheets = fs.readdirSync(path.join(root, 'static/css')).filter(name => name.endsWith('.css')).flatMap(rules);
// Words on a red fill: which token each rule writes with, as the stylesheets say it (--rd-surface-solid is --bg-panel-solid).
const redInks = sheets.filter(([, body, ink]) => ink && /(?<![\w-])background(?:-color)?:\s*var\(--danger\b/.test(body)).map(([where, , ink]) => [where, ink]);
const wash = (hue, ground) => ground.map((v, i) => v * .84 + hue[i] * .16);   // a pill's fill: its own word's colour at 16%

async function appearance() {
  // A page with nothing in it but <html>, which is where a look writes its colours.
  const style = new Map(), nothing = () => {};
  const any = () => new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : any(), set: () => true, apply: () => any(), construct: () => any() });
  const html = { dataset: {}, classList: { add: nothing, remove: nothing, toggle: nothing, contains: () => false }, setAttribute: nothing, removeAttribute: nothing,
    style: { setProperty: (k, v) => style.set(k, v), removeProperty: k => style.delete(k) } };
  const events = { addEventListener: nothing, removeEventListener: nothing, dispatchEvent: nothing };
  const document = { ...events, documentElement: html, body: any(), hidden: false, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => any() };
  const kept = new Map(), localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
  const context = vm.createContext({ document, localStorage, console, URL, Blob, structuredClone, setTimeout, clearTimeout, queueMicrotask,
    window: { ...events, localStorage }, ...events, navigator: {}, matchMedia: () => ({ matches: false, ...events }), requestAnimationFrame: () => 0, innerWidth: 100, innerHeight: 100, devicePixelRatio: 1, cancelAnimationFrame: nothing,
    CustomEvent: class {}, Event: class {}, Image: class {}, indexedDB: any(), getComputedStyle: () => ({ getPropertyValue: () => '' }),
    MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} } });
  const modules = new Map();
  const load = async file => {
    if (!modules.has(file)) modules.set(file, new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file }));
    return modules.get(file);
  };
  const module = await load(path.join(root, 'static/js/appearance.js'));
  await module.link((name, parent) => load(path.resolve(path.dirname(parent.identifier), name)));
  await module.evaluate();
  return { ...module.namespace, style, html };
}

(async () => {
  const { updateAppearance, GLASS_WALLPAPERS, style, html } = await appearance();
  const sets = [...read('static/js/views/appearancePanel.js').matchAll(/#[0-9a-f]{6}\b/gi)].map(m => m[0]);
  const colours = [...new Set(['#202127', '#ffffff', '#000000', '#3c2943', '#533c32', '#233447', '#23302e', '#a7aca5', '#e9e4da', '#808080', '#767676', '#c02020', '#1040c0', ...sets])];
  const looks = [...colours.map(color => [color, { mode: 'color', color }]), ...['#14202a', '#d8c8a8'].map(color => ['picture ' + color, { mode: 'image', color }]),
    ...Object.keys(GLASS_WALLPAPERS).map(glassWallpaper => ['glass ' + glassWallpaper, { mode: 'glass', glassWallpaper }]),
    ...['#1b2a3c', '#d9cdb4', '#6d2f2a'].flatMap(artBase => [0, .6, 1].map(artPanels => [`Animated ${artBase}, art through panels ${artPanels * 100} %`, { mode: 'animated', artBase, artPanels }]))];
  assert.ok(redInks.length >= 7, 'the red fills with words were found: ' + redInks.length);
  let checked = 0;
  for (const [name, patch] of looks) {
    updateAppearance(patch);
    const of = token => numbers(style.get(token)), grounds = { page: of('--bg'), card: of('--bg-panel-opaque'), raised: of('--surface-2') };
    const best = Math.max(...[[0, 0, 0], [255, 255, 255]].map(ink => Math.min(...Object.values(grounds).map(ground => ratio(ink, ground)))));
    const need = Math.min(4.5, best - .1);   // a mid grey has no one colour that reads at 4.5:1 on all three
    for (const [where, ground] of Object.entries(grounds)) for (const token of ['--text', '--text-dim', '--text-faint', '--k-gold-text', '--k-working', '--danger', '--success', '--warn']) {
      const got = ratio(of(token), ground); checked++;
      assert.ok(got >= need, `${name}: ${token} on its ${where} is ${got.toFixed(2)}:1`);
      if (/gold|working|danger|success|warn/.test(token) && need === 4.5) {
        const pill = ratio(   // on a mid grey no word reaches 4.5:1 in a pill, so there it is as good as the text colour itself
          of(token), wash(of(token), ground));
        assert.ok(pill >= Math.min(4.45, ratio(of('--text'), wash(of('--text'), ground)) - .01), `${name}: ${token} in a pill on its ${where} is ${pill.toFixed(2)}:1`);
      }
    }
    assert.ok(ratio(of('--on-accent'), of('--accent')) >= 4.5, `${name}: words on an accent fill`);
    for (const [where, ink] of redInks) {
      const token = ink.match(/--[\w-]+/)[0].replace('--rd-surface-solid', '--bg-panel-solid'), red = ratio(seen(style.get(token), of('--danger')), of('--danger'));
      assert.ok(red >= Math.min(4.5, need), `${name}: words on a red fill, ${red.toFixed(2)}:1 (${where})`);
    }
    assert.equal(html.dataset.tone, light(grounds.page) > .179 ? 'light' : 'dark', name + ': its tone');
  }
  // Parchment and Night are drawn from the stylesheets alone.
  for (const [mode, tone] of [['default', 'light'], ['night', 'dark']]) {
    updateAppearance({ mode });
    assert.deepEqual([...style.keys()].filter(k => k.startsWith('--') && !/halftone|art|glass|see|solid/.test(k)), [], mode + ' leaves no worked-out colour behind');
    assert.equal(html.dataset.tone, tone);
  }

  // An accent fill carries --on-accent: the ink for gold and the text colour are both lost on the accent of an own light colour.
  for (const [where, body, ink] of sheets) {
    if (/(?<![\w-])background(?:-color)?:\s*var\(--accent\)/.test(body)) assert.ok(!/^var\(--(?:rd-on-gold|k-on-gold|bv-on-gold|text)\b/.test(ink), `${where} writes on an accent fill with ${ink}`);
  }
  // A red fill carries the page's own solid ground: --danger is dark on a light page and pale on a dark one, so no fixed ink reads on both.
  // The opaque one, because Animated's --bg-panel-solid is see-through.
  for (const [where, ink] of redInks) assert.equal(ink, 'var(--bg-panel-opaque, var(--bg-panel-solid))', `${where} writes on a red fill with ${ink}`);
  assert.match(read('static/css/prompt-bar.css'), /#chat-send \{ color: var\(--on-accent\); \}/, "Send's arrow, as drawn (Designs/Prompt bar)");
  for (const [file, rule] of [['redesign-chat.css', /#chat-send\[data-mode=stop\]\) \{ color: ([^;]+);/], ['bots-v24.css', /\.bv-chat #chat-send\[data-mode\] \{ background: var\(--accent\); color: ([^;]+);/]])
    assert.equal(read('static/css/' + file).match(rule)?.[1], 'var(--on-accent)', `${file}: Send with text, and Stop`);
  assert.match(read('static/css/style.css'), /input\[type="checkbox"\]:checked::after \{ border-color: var\(--on-accent\); \}/, "a box's tick");

  // End call is one red with one ink in every look: --danger turns pale on a dark colour, and black on a light one.
  const hangUp = [...read('static/css/kairos-theme.css').matchAll(/--call-hangup(?:-ink)?:\s*(#[0-9A-F]{6})/gi)].map(m => hex(m[1]));
  assert.ok(ratio(...hangUp) >= 4.5, 'the hang-up red and its ink');
  for (const [file, name] of [['chat-call.css', '.chat-call-end'], ['chat-call.css', '.chat-call-float-end'], ['call-top.css', '.ct-end'], ['kip-call.css', '.kcl-end']])
    assert.match(read('static/css/' + file), new RegExp(`\\${name} \\{[^}]*background: var\\(--call-hangup\\); color: var\\(--call-hangup-ink\\)`), `${file}: ${name}`);

  // Each set of page colours starts with one for any look, from the app's own, and only then has Parchment's and Night's.
  const tokens = (file, start) => { const css = read(file), at = css.indexOf(start); assert.ok(at >= 0, `${file}: ${start}`);
    return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]])); };
  const fixed = /#[0-9a-f]{3,8}\b|--k-(?:night|ink|surface|parchment|danger|success)\b(?!-text)/i;
  const any = tokens('static/css/bots-v24.css', ':root.bots-v24 {'), parchment = tokens('static/css/bots-v24.css', ':root.bots-v24:is(:not([data-appearance]), [data-appearance="default"]) {'),
    night = tokens('static/css/bots-v24.css', ':root.bots-v24[data-appearance="night"] {');
  for (const [set, own] of [['the Bots pages', any], ['Know-how', tokens('static/css/kairos-theme.css', ':root {\n  --kh-card: var(--surface-2);')]]) {
    for (const [token, value] of Object.entries(own)) if (token !== '--bv-ground') assert.doesNotMatch(value, fixed, `${set}: ${token} is one look's own colour`);
  }
  for (const token of Object.keys(any)) if (token !== '--bv-r') { assert.ok(token in parchment, `Parchment says ${token}`); assert.ok(token in night, `Night says ${token}`); }
  // As drawn, and as before a look of one's own had colours here.
  const drawn = (own, want) => { for (const [token, value] of Object.entries(want)) assert.equal(own[token], value, token); };
  drawn(parchment, { '--bv-card': 'var(--k-surface)', '--bv-surface': 'var(--on-image)', '--bv-ink': 'var(--k-ink)', '--bv-gold': 'var(--k-gold)', '--bv-gold-ink': 'var(--bv-gold)', '--bv-gold-hi': 'var(--k-gold-text)', '--bv-bad': 'var(--danger)' });
  drawn(night, { '--bv-card': 'var(--k-night-sidebar)', '--bv-surface': 'var(--k-night-surface)', '--bv-ink': 'var(--k-night-ink)', '--bv-gold': 'var(--k-night-gold)', '--bv-gold-ink': 'var(--bv-gold)', '--bv-bad': 'var(--k-night-danger)' });
  // Gold words in Parchment read on every ground they stand on, Kip's gold card too; Night's are its own bright gold.
  const theme = read('static/css/kairos-theme.css'), pages = read('static/css/redesign.css'), kip = read('static/css/kip-page.css');
  const tone = name => hex(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(theme)[1]), over = (top, ground, share) => ground.map((v, i) => v * (1 - share) + top[i] * share);
  const share = Number(/--rd-gold-ink: color-mix\(in srgb, var\(--k-gold-text\) (\d+)%, var\(--rd-ink\)\);/.exec(pages)[1]) / 100;
  const word = over(tone('--k-gold-text'), tone('--k-ink'), share), ground = tone('--k-parchment'), part = (token, from) => Number(new RegExp(`--kp-${token}: color-mix\\(in srgb, var\\(--rd-${from}\\) (\\d+)%, var\\(--rd-ground\\)\\)`).exec(kip)[1]) / 100;
  for (const [where, under] of Object.entries({ page: ground, card: tone('--k-surface'), 'gold card': over(tone('--k-gold'), ground, part('tint', 'gold')),
    bubble: over(tone('--k-ink'), ground, part('bubble', 'ink')), 'raised part': over(tone('--k-ink'), ground, part('raised', 'ink')) })) {
    const got = ratio(word, under); assert.ok(got >= 4.5, `Parchment: a gold word on a ${where} is ${got.toFixed(2)}:1`);
  }
  // Errors, "Delete" and "stopped" in Parchment are its own red; the board's was Night's, 2.23:1 on this page.
  assert.match(read('static/css/style.css'), /--danger: var\(--k-danger\);/);
  for (const [where, under] of Object.entries({ page: ground, card: tone('--k-surface') })) { const got = ratio(tone('--k-danger'), under); assert.ok(got >= 4.5, `Parchment: a red word on a ${where} is ${got.toFixed(2)}:1`); }
  assert.ok(ratio(tone('--k-danger'), tone('--k-surface')) >= 4.5 && ratio(tone('--k-night-danger'), tone('--k-night-surface')) >= 4.5, 'the words on a red fill, as drawn');
  assert.match(kip, /--kp-gold-ink: var\(--rd-gold-ink\);/, "Kip's gold words use it");
  assert.match(pages, /--rd-gold-hi: var\(--k-night-gold-hi\);\n\s*--rd-gold-ink: var\(--k-night-gold-hi\);/, 'Night as it was');
  // The Workspace card has no ground of one fixed light colour: its commit message and its Discard question stood on one in Night.
  const card = read('static/css/chat-workspace.css');
  assert.doesNotMatch(card, /background(?:-color)?:[^;]*var\(--k-(?:surface|surface-2|parchment)\b/, 'the Workspace card takes its grounds from the look');
  for (const part of ['.cw-repo-message', '.cw-repo-ask']) assert.match(new RegExp(`\\n\\${part} \\{[^}]*\\}`).exec(card)[0], /background: var\(--bg-panel-solid/, part);
  // The bright gold is the end of a fill; on a light look it is no colour for a word.
  for (const file of ['bots-v24', 'kip-page', 'chat-workspace', 'library']) assert.doesNotMatch(read(`static/css/${file}.css`), /[;{\s]color:\s*var\(--rd-gold-hi/, file + ': gold words use --rd-gold-ink');
  console.log(`PASS: ${looks.length} looks, ${checked} colours read on their page, card and raised part; Bots and Know-how take them, Parchment and Night as drawn.`);
})().catch(error => { console.error(error); process.exit(1); });
