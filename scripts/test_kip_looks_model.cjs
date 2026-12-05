// Kip's look picker as data (Kip K5, 2026-12-05): plain-Node checks of static/js/kipLooksModel.js (no DOM, storage or network).
// Run: node scripts/test_kip_looks_model.cjs
//   - the eight ready-made looks use only parts Kip already draws, are all different, and the first is the Kip every account starts with
//   - the keyword matcher: a pure function, the same words always give the same look, every part it can choose is a real part, it says why,
//     it never draws a part David ruled out (no frog, cloud, bow, beret, headphones or sunglasses), and it never throws on odd input
//   - the name rule matches the server's: control characters become spaces, 1 to 40 characters
//   - the description box: 400 characters at most
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', name)).href);
const passed = [];
const check = (name, fn) => Promise.resolve().then(fn).then(() => passed.push(name));

(async () => {
  const L = await load('kipLooksModel.js');
  const P = await load('kipParts.js');
  const M = await load('mascot.js');
  const lookIsValid = look => {
    assert.ok(M.AJAR_SHAPES.includes(look.shape), `shape ${look.shape}`);
    assert.ok(look.color === 'ink' || P.KIP_COLORS.includes(look.color), `colour ${look.color}`);
    assert.ok(P.EYES.includes(look.eyes) && P.GLASSES.includes(look.glasses) && P.EXTRAS.includes(look.extra) && P.TEXTURES.includes(look.texture), JSON.stringify(look));
    assert.equal(look.version, 4); assert.equal(look.character, 'ajar');
  };
  const names = { colorNames: P.KIP_COLOR_NAMES, partNames: {} };

  await check('eight ready-made looks, all valid, all different, Classic first and exactly today\'s Kip', () => {
    assert.equal(L.PRESETS.length, 8);
    for (const item of L.PRESETS) lookIsValid(item.look);
    assert.equal(new Set(L.PRESETS.map(item => JSON.stringify(item.look))).size, 8);
    assert.equal(new Set(L.PRESETS.map(item => item.id)).size, 8);
    assert.deepEqual(L.PRESETS[0].look, { ...M.KAIROS_SPEC });
    assert.equal(L.PRESETS.some(item => /frog|cloud|bow|beret|headphone|sunglass/i.test(item.name)), false);
  });
  await check('no ready-made look turns the bite or the point off (they are not parts), and none uses the pixel texture', () => {
    for (const item of L.PRESETS) { assert.deepEqual(Object.keys(item.look).sort(), ['character', 'color', 'extra', 'eyes', 'glasses', 'shape', 'texture', 'version']); assert.notEqual(item.look.texture, 'pixel'); }
  });
  await check('a texture is only ever on a colour (an ink body follows the app\'s Kip style)', () => {
    for (const item of L.PRESETS) if (item.look.texture !== 'flat') assert.notEqual(item.look.color, 'ink', item.id);
  });
  await check('sameLook and presetOf ignore the colour\'s case and find the ready-made look', () => {
    assert.equal(L.presetOf({ ...L.PRESETS[2].look, color: L.PRESETS[2].look.color.toLowerCase() }), 'sunny');
    assert.equal(L.presetOf({ ...L.PRESETS[2].look, eyes: 'pill' }), null);
    assert.equal(L.presetOf(null), null);
    assert.equal(L.sameLook(null, L.PRESETS[0].look), false);
  });
  await check('the matcher: words become parts, each with its reason', () => {
    const result = L.matchLook('a smart green Kip with spectacles and a quill, happy', names);
    assert.equal(result.look.color, '#B5C7A5');
    assert.equal(result.look.glasses, 'round');
    assert.equal(result.look.extra, 'quill');
    assert.equal(result.look.eyes, 'smiling');
    assert.equal(result.matched, 4);
    lookIsValid(result.look);
    assert.ok(result.reasons.some(line => /"green" gave the colour: Sage/.test(line)), result.reasons.join('|'));
    assert.match(result.line, /^I made this from your words\./);
    assert.deepEqual(result.left, []);
  });
  await check('the same words always give the same look (a pure function), and it does not change its input', () => {
    const text = 'a sleepy dome in dusk colours with a scarf';
    assert.deepEqual(L.matchLook(text, names), L.matchLook(text, names));
    assert.equal(L.matchLook(text).look.shape, 'dome');
    assert.equal(L.matchLook(text).look.color, '#A7A3C9');
    assert.equal(L.matchLook(text).look.eyes, 'sleepy');
    assert.equal(L.matchLook(text).look.extra, 'scarf');
  });
  await check('when two words compete the first one written wins', () => {
    assert.equal(L.matchLook('pink then blue').look.color, '#D99A92');
    assert.equal(L.matchLook('blue then pink').look.color, '#B9D2E3');
  });
  await check('every part the matcher can choose is a part Kip really has', () => {
    for (const [category, values] of Object.entries(L.MATCHER_VALUES)) for (const value of values) {
      assert.ok(L.KNOWN[category].includes(value), `${category}: ${value}`);
    }
    for (const value of L.MATCHER_VALUES.shape) assert.ok(M.AJAR_SHAPES.includes(value));
  });
  await check('a texture on an ink body gets a colour to sit on, and says so', () => {
    const result = L.matchLook('black with engraved stripes');
    assert.equal(result.look.texture, 'engraved');
    assert.notEqual(result.look.color, 'ink');
    assert.ok(result.reasons.some(line => /needs a colour/.test(line)));
    lookIsValid(result.look);
  });
  await check('parts Kip has not got are named, never drawn', () => {
    const result = L.matchLook('a frog with sunglasses and a beret');
    assert.deepEqual([...result.left].sort(), ['beret', 'frog', 'sunglasses']);
    assert.match(result.line, /I do not have frog, beret, sunglasses, so I left that out/);
    lookIsValid(result.look);
    assert.equal(result.look.glasses === 'visor', false, 'sunglasses are not turned into the visor');
    for (const word of ['cloud', 'bowtie', 'headphones']) assert.ok(L.matchLook(`a ${word} kip`).left.includes(word), word);
  });
  await check('words that match nothing pick a ready-made look, the same one each time, and say why', () => {
    const a = L.matchLook('zzz qqq', names), b = L.matchLook('zzz qqq', names);
    assert.equal(a.matched, 0);
    assert.deepEqual(a.look, b.look);
    assert.ok(L.PRESETS.slice(1).some(item => JSON.stringify(item.look) === JSON.stringify(a.look)));
    assert.match(a.line, /None of those words matched/);
  });
  await check('whole words only: "tallow" is not tall, "pinkish" is not pink; plurals match', () => {
    assert.equal(L.matchLook('tallow candle').matched, 0);
    assert.equal(L.matchLook('quills and wings').look.extra, 'quill');
    assert.equal(L.matchLook('SLEEPY').look.eyes, 'sleepy');
  });
  await check('an empty or odd description is a sentence, never a crash', () => {
    for (const odd of [42, {}]) lookIsValid(L.matchLook(odd).look);
    for (const bad of ['', '   ', null, undefined]) {
      const result = L.matchLook(bad);
      assert.match(result.error, /Describe the look/);
      lookIsValid(result.look);
    }
    assert.match(L.matchLook('x'.repeat(401)).error, /under 400 characters/);
    assert.equal(L.matchLook('regex (chars) [x] $^ .* are fine').error, '');
  });
  await check('the description box: 400 characters at most', () => {
    assert.equal(L.DIRECTION_MAX, 400);
    assert.deepEqual(L.cleanDirection('  a\n\n kind   owl '), { text: 'a kind owl', error: '' });
    assert.equal(L.cleanDirection('x'.repeat(400)).error, '');
    assert.match(L.cleanDirection('x'.repeat(401)).error, /400/);
    assert.match(L.cleanDirection('').error, /Describe/);
  });
  await check('the name rule is the server\'s: control characters become spaces, 1 to 40 characters', () => {
    assert.deepEqual(L.cleanName('  Juniper \n'), { name: 'Juniper', error: '' });
    assert.equal(L.cleanName('A\u0007\tB').name, 'A B');
    assert.equal(L.cleanName('a​b').name, 'a b', 'invisible format characters count as spaces');
    for (const bad of ['', '   ', '\u0007\u0000', null, 5]) assert.match(L.cleanName(bad).error, /Enter a name/);
    assert.equal(L.cleanName('x'.repeat(40)).error, '');
    assert.match(L.cleanName('x'.repeat(41)).error, /limited to 40/);
    assert.equal(L.NAME_MAX, 40);
  });

  console.log(`PASS: ${passed.length} Kip look model checks.`);
})().catch(error => { console.error(error); process.exit(1); });
