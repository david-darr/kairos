// Kip's look, drawn from parts (look spec v4, Kip companion update K0, 2026-12-03). Pure data and
// string builders, no DOM and no colour: mascot.js lays the layers out, scripts/build_kip_assets.cjs
// writes the same parts to static/img/mascot/kip/parts.json so the iPhone app can draw them later.
//
// A look is { version: 4, character: 'ajar', shape, color, eyes, glasses, extra, texture }.
// Layers, back to front, all in the 140 box: back extras, body (cut by the bite), texture overlay,
// neck extras, eyes, glasses, front extras, gold point. The bite and the gold point are Kairos's own
// signature and are never parts: nothing here can switch them off (David, 2026-12-03, amending the
// locked mascot spec: eyes, glasses, extras and textures are customisable; the bite and the point
// stay locked; muted colours only).
//
// Colours are CSS classes whose tokens (--m-*) live in static/css/mascot.css and are resolved by
// mascot.js; nothing in this file names a colour.
export const KIP_VERSION = 4;
export const KIP_CHARACTER = 'ajar';
export const LAYER_ORDER = Object.freeze(['back', 'body', 'texture', 'neck', 'eyes', 'glasses', 'front', 'point']);

// Part vocabularies. The first of each is the default.
export const EYES = Object.freeze(['pill', 'round', 'wide', 'bright', 'level', 'sleepy', 'smiling', 'small', 'determined', 'curious', 'robotic']);
export const GLASSES = Object.freeze(['none', 'round', 'half', 'frames', 'visor', 'shades', 'monocle', 'square']);
export const EXTRAS = Object.freeze(['none', 'laurel', 'quill', 'rays', 'scarf', 'wings', 'forelock', 'sprig', 'beanie', 'crown', 'headphones', 'wizard', 'halo', 'bowtie', 'cape', 'backpack']);
export const TEXTURES = Object.freeze(['flat', 'pixel', 'soft3d', 'fluffy', 'clay', 'glass', 'sketch', 'plush', 'neon', 'paper', 'retro', 'mono']);
export const EYE_NAMES = Object.freeze({ pill: 'Pill', round: 'Round', wide: 'Wide', bright: 'Bright', level: 'Level', sleepy: 'Sleepy', smiling: 'Smiling', small: 'Small', determined: 'Determined', curious: 'Curious', robotic: 'Robotic' });
export const GLASSES_NAMES = Object.freeze({ none: 'None', round: 'Spectacles', half: 'Half-moons', frames: 'Frames', visor: 'Visor', shades: 'Shades', monocle: 'Monocle', square: 'Square' });
export const EXTRA_NAMES = Object.freeze({ none: 'None', laurel: 'Laurel', quill: 'Quill', rays: 'Rays', scarf: 'Scarf', wings: 'Wings', forelock: 'Forelock', sprig: 'Sprig', beanie: 'Beanie', crown: 'Crown', headphones: 'Headphones', wizard: 'Wizard', halo: 'Halo', bowtie: 'Bow tie', cape: 'Cape', backpack: 'Backpack' });
export const TEXTURE_NAMES = Object.freeze({ flat: 'Flat', pixel: 'Pixel', soft3d: 'Soft 3D', fluffy: 'Fluffy 3D', clay: 'Clay', glass: 'Glass', sketch: 'Sketch', plush: 'Plush', neon: 'Neon', paper: 'Paper', retro: 'Retro 2D', mono: 'Mono' });

// Keep the agent pastels in seed order. Kip also has three muted colours.
export const AJAR_COLOR_KEYS = Object.freeze(['d9b260', 'b9d2e3', 'e8c39e', 'd99a92', 'b5c7a5', 'cdbfd9']);
export const AJAR_COLORS = Object.freeze(AJAR_COLOR_KEYS.map(key => '#' + key.toUpperCase()));
const KIP_EXTRA_COLOR_KEYS = ['a9c9c2', 'c9a08a', 'a7a3c9'];
export const KIP_COLOR_KEYS = Object.freeze([...AJAR_COLOR_KEYS, ...KIP_EXTRA_COLOR_KEYS]);
export const KIP_COLORS = Object.freeze(KIP_COLOR_KEYS.map(key => '#' + key.toUpperCase()));
export const KIP_COLOR_NAMES = Object.freeze({ d9b260: 'Gold', b9d2e3: 'Powder', e8c39e: 'Sand', d99a92: 'Rose', b5c7a5: 'Sage', cdbfd9: 'Lilac', a9c9c2: 'Mist', c9a08a: 'Clay', a7a3c9: 'Dusk' });
export const bodyColorToken = key => key === 'ink' ? '--m-ink-body' : `${KIP_EXTRA_COLOR_KEYS.includes(key) ? '--m-kip-body-' : '--m-body-'}${key}`;

// Look spec v3 ({ acc, finish }) read as v4: spectacles became the round glasses, every other
// accessory an extra, the finish the texture.
export const V3_ACCESSORIES = Object.freeze(['none', 'laurel', 'spectacles', 'quill', 'rays', 'scarf']);
export const V3_FINISHES = Object.freeze(['flat', 'pixel']);
export function partsFromV3(acc, finish) {
  return { glasses: acc === 'spectacles' ? 'round' : 'none',
    extra: EXTRAS.includes(acc) ? acc : 'none',
    texture: V3_FINISHES.includes(finish) ? finish : 'flat' };
}
// The single v3 accessory a look is closest to (the pixel sprites in kip.js and older readers draw one).
export function legacyAccessory(look) {
  if (V3_ACCESSORIES.includes(look?.extra) && look.extra !== 'none') return look.extra;
  return look?.glasses === 'round' ? 'spectacles' : 'none';
}

const fixed = n => n.toFixed(1);
const num = n => String(Math.round(n * 10) / 10);

// -- eyes ----------------------------------------------------------------------------------------
// Every style draws a pair centred on x 55 and 79 and has its own shut and happy form: poses swap
// the eye for them (.aj-eye hides, .aj-happy or .aj-shut shows). `half` is the half-width of both.
const EYE_X = [55, 79];
const EYE_DRAW = {
  determined: { half: 7, draw: x => `<path class="aj-eye" d="M${x-6} ${x===55?65:71}l12 ${x===55?6:-6}V81a6 6 0 0 1-12 0Z"/>` },
  curious: { half: 7, draw: x => `<circle class="aj-eye" cx="${x}" cy="75" r="${x===55?5:9}"/>` },
  robotic: { half: 8, draw: x => `<rect class="aj-eye" x="${x-9}" y="71" width="18" height="8" rx="2"/>` },
  pill: { half: 7, draw: x => `<rect class="aj-eye" x="${x - 6}" y="62" width="12" height="26" rx="6"/>` },
  round: { half: 7, draw: x => `<circle class="aj-eye" cx="${x}" cy="75" r="8.5"/>` },
  wide: { half: 8, draw: x => `<g class="aj-eye"><rect x="${x - 7.5}" y="59" width="15" height="31" rx="7.5"/><circle class="aj-glint" cx="${x + 2}" cy="67" r="2.6"/></g>` },
  bright: { half: 8, draw: x => `<g class="aj-eye"><circle cx="${x}" cy="75" r="10"/><circle class="aj-glint" cx="${x + 3}" cy="71" r="3.2"/><circle class="aj-glint" cx="${x - 3}" cy="79" r="1.5"/></g>` },
  level: { half: 8, draw: x => `<rect class="aj-eye" x="${x - 8}" y="72" width="16" height="6" rx="3"/>` },
  sleepy: { half: 8, draw: x => `<path class="aj-eye aj-lid" d="M${x - 8} 74a8 8 0 0 0 16 0Z"/>` },
  smiling: { half: 7, draw: x => `<path class="aj-eye aj-eye-line" d="M${x - 7} 79q7 -13 14 0"/>` },
  small: { half: 5, draw: x => `<circle class="aj-eye" cx="${x}" cy="75" r="4.2"/>` },
};
export function eyesMarkup(style) {
  const eyes = EYE_DRAW[style] || EYE_DRAW.pill, half = eyes.half, rise = num(half * 13 / 7);
  const line = (y, draw) => EYE_X.map(x => draw(x - half, y)).join(' ');
  return {
    eyes: EYE_X.map(eyes.draw).join(''),
    happy: `<path class="aj-happy" d="${line(79, (x, y) => `M${x} ${y} q${half} -${rise} ${2 * half} 0`)}"/>`,
    shut: `<path class="aj-shut" d="${line(78, (x, y) => `M${x} ${y} h${2 * half}`)}"/>`,
  };
}

// -- glasses (drawn over the eyes) -----------------------------------------------------------------
export function glassesMarkup(glasses) {
  if (glasses==='monocle') return '<g class="acc acc-glasses"><circle cx="79" cy="75" r="13"/><path d="M91 78q8 8 4 23"/></g>';
  if (glasses==='square') return '<path class="acc acc-glasses" d="M44 63h22v24H44ZM68 63h22v24H68ZM66 73h2"/>';
  if (glasses==='shades') return '<g class="acc"><path fill="var(--m-art-0)" opacity=".84" d="M40 65H94L91 81Q81 95 70 82L67 73L64 82Q53 95 43 81Z"/><path stroke="var(--m-art-1)" stroke-width="2" d="M48 74l5-5m20 5 5-5"/></g>';
  if (glasses === 'round') return '<g class="acc acc-spectacles"><circle cx="55" cy="75" r="11"/><circle cx="79" cy="75" r="11"/><path d="M66 73 q1 -3 2 0"/></g>';
  if (glasses === 'half') return '<g class="acc acc-glasses"><path d="M44 74h22a11 11 0 0 1 -22 0Z"/><path d="M68 74h22a11 11 0 0 1 -22 0Z"/><path d="M66 74h2"/></g>';
  if (glasses === 'frames') return '<g class="acc acc-glasses"><rect x="44" y="64" width="22" height="22" rx="5"/><rect x="68" y="64" width="22" height="22" rx="5"/><path d="M66 73h2"/></g>';
  if (glasses === 'visor') return '<g class="acc acc-glasses"><rect class="tint" x="40" y="64" width="54" height="22" rx="11"/><rect x="40" y="64" width="54" height="22" rx="11"/></g>';
  return '';
}

// -- extras (back, neck or front layer) ------------------------------------------------------------
export function extraMarkup(extra) {
  const wear = {
    crown: '<path d="M32 47L25 22L43 30L50 10L60 28L77 17L74 42Z"/><circle fill="var(--m-art-2)" cx="51" cy="34" r="4"/>',
    beanie: '<circle cx="45" cy="14" r="8"/><path fill="var(--m-art-3)" d="M23 52Q26 2 65 23L79 44Z"/><path d="M22 46L78 36L79 47L23 58Z"/>',
    wizard: '<path fill="var(--m-art-4)" d="M23 47L52 7L74 15L55 18L74 44Z"/><path d="M14 46L79 38L78 47L16 55Z"/>',
    headphones: '<path fill="none" stroke-width="6" d="M23 76Q21 18 79 26M118 76Q117 58 111 54"/><rect x="16" y="63" width="14" height="30" rx="7"/><rect x="110" y="63" width="14" height="30" rx="7"/>',
    halo: '<ellipse fill="none" stroke="var(--m-art-5)" stroke-width="5" cx="63" cy="15" rx="30" ry="7"/>',
    bowtie: '<path fill="var(--m-art-6)" d="M49 103L88 120V103L49 120Z"/><circle cx="69" cy="111" r="5"/>',
    cape: '<path fill="var(--m-art-7)" d="M38 74L7 126Q70 115 131 126L102 74Z"/>',
    backpack: '<rect fill="var(--m-art-8)" x="11" y="57" width="60" height="56" rx="13"/><rect x="8" y="80" width="18" height="26" rx="5"/>',
  };
  if (Object.hasOwn(wear,extra)) return { [['cape','backpack'].includes(extra)?'back':'front']: `<g class="acc" fill="var(--m-art-9)" stroke="var(--m-art-10)" stroke-width="2.4" stroke-linejoin="round">${wear[extra]}</g>` };
  if (extra === 'laurel') {
    const leaves = [];
    for (let k = 0; k < 7; k++) { const deg = 200 + k * 12, a = deg * Math.PI / 180, x = 70 + 48 * Math.cos(a), y = 76 + 48 * Math.sin(a);
      leaves.push(`<ellipse cx="${fixed(x)}" cy="${fixed(y)}" rx="6" ry="3" transform="rotate(${deg + 90} ${fixed(x)} ${fixed(y)})"/>`); }
    return { front: `<g class="acc acc-laurel">${leaves.join('')}</g>` };
  }
  if (extra === 'rays') {
    const rays = [];
    for (let k = 0; k < 5; k++) { const a = (198 + k * 19) * Math.PI / 180;
      rays.push(`<line x1="${fixed(70 + 52 * Math.cos(a))}" y1="${fixed(76 + 52 * Math.sin(a))}" x2="${fixed(70 + 62 * Math.cos(a))}" y2="${fixed(76 + 62 * Math.sin(a))}"/>`); }
    return { back: `<g class="acc acc-rays">${rays.join('')}</g>` };
  }
  if (extra === 'quill') return { back: '<g class="acc acc-quill"><path class="vane" d="M30 108 C14 92 10 66 18 44 C28 62 34 86 30 108Z"/><path class="spine" d="M31 112 C24 90 20 66 18 46"/></g>' };
  if (extra === 'scarf') return { neck: '<g class="acc acc-scarf"><path d="M34 98 Q70 110 106 98 L104 107 Q70 119 36 107Z"/><path d="M44 104 L40 124 L50 124 L53 107Z"/></g>' };
  if (extra === 'wings') {
    const wing = 'M36 104 C20 102 8 94 3 80 C9 83 14 83 18 81 C10 76 6 68 6 58 C12 65 18 68 24 68 C17 62 14 54 15 45 C23 56 32 63 42 68Z';
    return { back: `<g class="acc acc-wings"><path d="${wing}"/><path d="${wing}" transform="matrix(-1 0 0 1 140 0)"/></g>` };
  }
  if (extra === 'forelock') return { front: '<g class="acc acc-forelock"><path d="M50 40 C38 22 56 10 68 22 C60 20 55 27 60 37Z"/></g>' };
  if (extra === 'sprig') return { front: '<g class="acc acc-sprig"><path class="stem" d="M58 36 C56 26 58 18 64 12"/><ellipse cx="52" cy="24" rx="6" ry="3" transform="rotate(30 52 24)"/><ellipse cx="66" cy="22" rx="6" ry="3" transform="rotate(-35 66 22)"/><ellipse cx="62" cy="11" rx="5" ry="2.6" transform="rotate(-60 62 11)"/></g>' };
  return {};
}

// -- textures ------------------------------------------------------------------------------------
export function textureDefs() { return ''; }
export const hasPatternTexture = () => false;
// -- cleaning a look ---------------------------------------------------------------------------
// A v4 look from any v3 or v4 look: unknown part names fall back to the default (the server refuses
// them; a reader must never draw from an unvalidated string). Shape and colour are mascot.js's.
export const MATERIAL_KEYS = ['eyeFinish','pointFinish','trimFinish'];
export const MATERIALS = ['soft3d','fluffy','plush','clay','glass'];
export function materialChoices(raw) {
  if (!MATERIALS.includes(raw?.texture)) return {};
  return Object.fromEntries(MATERIAL_KEYS.filter(k=>MATERIALS.includes(raw[k])).map(k=>[k,raw[k]]));
}
export function cleanParts(raw) {
  // A v3 record has acc and finish; a v4 record has the four parts. Never mix them (a v3 record
  // merged over defaults must not have its accessory hidden by a default 'none').
  const v4 = raw?.version === KIP_VERSION;
  const from3 = partsFromV3(raw?.acc, raw?.finish);
  const pick = (value, list, fallback) => (list.includes(value) ? value : fallback);
  return {
    ...(v4 ? materialChoices(raw) : {}),
    eyes: v4 ? pick(raw.eyes, EYES, EYES[0]) : EYES[0],
    glasses: v4 ? pick(raw.glasses, GLASSES, 'none') : from3.glasses,
    extra: v4 ? pick(raw.extra, EXTRAS, 'none') : from3.extra,
    texture: v4 ? pick(raw.texture, TEXTURES, 'flat') : from3.texture,
  };
}

// The smallest look that says the same thing: a v3 look when a v3 record can say it (the plain pill eyes, one
// accessory, one of the six pastels, flat), else the v4 look. services/agent_service.py stores by the same
// rule, so the iPhone app keeps reading every look it could read before.
export function compactLook(look, pastels = AJAR_COLORS) {
  const one = look.glasses === 'none' ? V3_ACCESSORIES.includes(look.extra) : look.glasses === 'round' && look.extra === 'none';
  if (look.eyes !== 'pill' || !one || !pastels.includes(look.color) || !['flat'].includes(look.texture)) return { ...look };
  return { version: 3, character: look.character || 'ajar', shape: look.shape, color: look.color, acc: legacyAccessory(look), finish: look.texture };
}

// Everything a second implementation (the iPhone app) needs: names, order, and each part's markup.
export function partsCatalogue() {
  return {
    format: 'kairos-kip-parts', version: KIP_VERSION, box: 140, layers: [...LAYER_ORDER],
    fixed: { bite: 'always cut from the upper right of the body', point: 'always drawn, in the bite', note: 'never parts; a look cannot turn them off' },
    colors: KIP_COLOR_KEYS.map(key => ({ key, hex: '#' + key.toUpperCase(), name: KIP_COLOR_NAMES[key], token: bodyColorToken(key) })).concat([{ key: 'ink', name: 'Ink', token: bodyColorToken('ink'), note: 'Kairos itself; follows the theme' }]),
    eyes: EYES.map(id => ({ id, name: EYE_NAMES[id], ...eyesMarkup(id) })),
    glasses: GLASSES.map(id => ({ id, name: GLASSES_NAMES[id], markup: glassesMarkup(id) })),
    extras: EXTRAS.map(id => { const m = extraMarkup(id); return { id, name: EXTRA_NAMES[id], layer: m.back ? 'back' : m.neck ? 'neck' : m.front ? 'front' : null, markup: m.back || m.neck || m.front || '' }; }),
    textures: TEXTURES.map(id => ({ id, name: TEXTURE_NAMES[id], pattern: textureDefs(id, '{id}') })),
    legacy: { v3: 'acc spectacles reads as glasses round; every other acc as extra; finish as texture' },
  };
}
