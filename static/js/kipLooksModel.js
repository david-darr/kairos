// Kip's look picker, as data (Kip K5, 2026-12-05). Pure: no DOM, no network; tested by scripts/test_kip_looks_model.cjs.
// kipLooks.js draws the picker and the custom step; kipPanel.js hosts them. Nothing here invents a part: the ready-made looks and the
// matcher only combine what kipParts.js and mascot.js already draw (the mascot lock: David is still choosing a new Kip, so no new art).
import { AJAR_COLORS, KIP_COLORS, EYES, GLASSES, EXTRAS, TEXTURES } from './kipParts.js';

export const DIRECTION_MAX = 400;
export const NAME_MAX = 40;
const SHAPES = ['round', 'squircle', 'tall', 'dome', 'wide', 'hex', 'scallop', 'ghost', 'pebble', 'capsule', 'star', 'cloud', 'diamond', 'sprout', 'mochi', 'shield', 'cat', 'octopus'];
const ink = { version: 4, character: 'ajar', color: 'ink', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' };
const look = (shape, color, eyes, glasses, extra, texture) => ({ version: 4, character: 'ajar', shape, color, eyes, glasses, extra, texture });

// Kairos's own set of eight: today's parts in combinations. The first is the Kip every account starts with.
export const PRESETS = Object.freeze([
  { id: 'classic', name: 'Classic', look: look('round', 'ink', 'pill', 'none', 'none', 'flat') },
  { id: 'scholar', name: 'Scholar', look: look('round', '#B5C7A5', 'round', 'round', 'quill', 'flat') },
  { id: 'sunny', name: 'Sunny', look: look('dome', '#D9B260', 'bright', 'none', 'rays', 'flat') },
  { id: 'cozy', name: 'Cozy', look: look('squircle', '#E8C39E', 'sleepy', 'none', 'scarf', 'flat') },
  { id: 'sprout', name: 'Sprout', look: look('tall', '#A9C9C2', 'smiling', 'none', 'sprig', 'flat') },
  { id: 'night-owl', name: 'Night owl', look: look('wide', '#A7A3C9', 'wide', 'half', 'none', 'flat') },
  { id: 'champion', name: 'Champion', look: look('hex', '#D99A92', 'level', 'none', 'laurel', 'flat') },
  { id: 'pilot', name: 'Pilot', look: look('ghost', '#B9D2E3', 'small', 'visor', 'wings', 'flat') },
]);

const PARTS = ['shape', 'color', 'eyes', 'glasses', 'extra', 'texture', 'eyeFinish', 'pointFinish', 'trimFinish'];
const norm = value => String(value?.color || '').toLowerCase() === 'ink' ? 'ink' : String(value?.color || '').toUpperCase();
export const sameLook = (a, b) => !!a && !!b && PARTS.every(key => (key === 'color' ? norm(a) === norm(b) : a[key] === b[key]));
// The ready-made look that is exactly this look, or null.
export const presetOf = value => PRESETS.find(item => sameLook(item.look, value))?.id || null;

// -- Name ------------------------------------------------------------------------------------------------------------------
// The same rule the server keeps (services/front_desk.py clean_name): text, control characters become spaces, spaces collapse, 1 to 40.
export function cleanName(value) {
  if (typeof value !== 'string') return { name: '', error: 'Enter a name' };
  const name = [...value].map(c => (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]/u.test(c) ? ' ' : c)).join('').split(/\s+/).filter(Boolean).join(' ');
  if (!name) return { name: '', error: 'Enter a name' };
  if ([...name].length > NAME_MAX) return { name, error: `Names are limited to ${NAME_MAX} characters` };
  return { name, error: '' };
}

// -- The description ---------------------------------------------------------------------------------------------------------
// What the custom box may send, or the sentence to show instead.
export function cleanDirection(text) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!value) return { text: '', error: 'Describe the look you want.' };
  if (value.length > DIRECTION_MAX) return { text: value, error: `Keep the description under ${DIRECTION_MAX} characters.` };
  return { text: value, error: '' };
}

// Words that name a part Kip has not got. The matcher says so instead of pretending, and never draws them.
const NOT_PARTS = ['frog', 'bow', 'beret', 'hat', 'beard', 'tail', 'ears', 'horns'];

// words: what the person might write; part: the value it chooses. Part values are checked against kipParts.js by the test.
const WORDS = {
  color: [['#D9B260', 'gold golden yellow honey sunny'], ['#B9D2E3', 'blue powder sky ocean'], ['#E8C39E', 'sand beige tan cream peach'],
    ['#D99A92', 'rose pink red coral blush'], ['#B5C7A5', 'green sage mint leaf forest olive'], ['#CDBFD9', 'lilac purple lavender violet'],
    ['#A9C9C2', 'mist teal aqua grey gray silver'], ['#C9A08A', 'clay orange brown terracotta rust copper'], ['#A7A3C9', 'dusk indigo twilight periwinkle'],
    ['ink', 'ink black dark midnight']],
  shape: [['pebble', 'pebble'], ['capsule', 'capsule'], ['star', 'star'], ['cloud', 'cloud'], ['diamond', 'diamond'], ['sprout', 'sprout'], ['mochi', 'mochi'], ['shield', 'shield'], ['cat', 'cat'], ['octopus', 'octopus'], ['tall', 'tall lanky slim slender'], ['dome', 'dome bald hill'], ['wide', 'wide chunky stout broad'], ['hex', 'hex hexagon gem'],
    ['scallop', 'scallop shell cupcake flower'], ['ghost', 'ghost spooky wavy floaty'], ['squircle', 'square boxy squircle'], ['round', 'round ball circle']],
  eyes: [['determined', 'determined'], ['curious', 'curious'], ['robotic', 'robotic'], ['sleepy', 'sleepy tired drowsy dozy'], ['smiling', 'smile smiling happy cheerful joyful'], ['bright', 'sparkly sparkle shiny bright excited'],
    ['wide', 'surprised curious alert astonished'], ['level', 'serious stern deadpan focused calm'], ['small', 'tiny beady small'], ['round', 'big']],
  glasses: [['shades', 'shades sunglasses'], ['monocle', 'monocle'], ['square', 'square'], ['half', 'half-moon professor reading'], ['frames', 'frames hipster'], ['visor', 'visor cyber robot futuristic pilot goggles'],
    ['round', 'glasses spectacles nerdy smart scholar clever bookish']],
  extra: [['beanie', 'beanie'], ['crown', 'crown'], ['headphones', 'headphones'], ['wizard', 'wizard'], ['halo', 'halo'], ['bowtie', 'bowtie'], ['cape', 'cape'], ['backpack', 'backpack'], ['laurel', 'laurel wreath champion winner victory'], ['quill', 'quill writer author poet'], ['rays', 'rays sun radiant glowing'],
    ['scarf', 'scarf cozy winter warm'], ['wings', 'wings angel flying bird'], ['forelock', 'forelock tuft hair quiff'], ['sprig', 'sprig plant garden spring nature']],
  texture: [['soft3d', 'soft3d soft'], ['fluffy', 'fluffy'], ['clay', 'clay'], ['glass', 'glass'], ['sketch', 'sketch'], ['plush', 'plush'], ['neon', 'neon'], ['paper', 'paper'], ['retro', 'retro'], ['mono', 'mono'], ['pixel', 'pixel 8-bit arcade'],
    ['flat', 'flat clean simple plain']],
};
const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const finder = word => new RegExp(`(?:^|[^a-z0-9])${escape(word)}(?:s|es)?(?=$|[^a-z0-9])`, 'i');
const NAMES = { shape: 'the shape', color: 'the colour', eyes: 'the eyes', glasses: 'the glasses', extra: 'the extra', texture: 'the texture' };
const HUMAN = { round: 'round', squircle: 'squircle', tall: 'tall', dome: 'dome', wide: 'wide', hex: 'hex', scallop: 'scallop', ghost: 'ghost' };

// A small, free, instant stand-in for a painted picture: the nearest look made from Kip's own parts, with the reason for each part.
// The same words always give the same look. `colorNames` is the colour's name (Sage, Gold ...), `partNames` the parts' names.
export function matchLook(description, { colorNames = {}, partNames = {} } = {}) {
  const { text, error } = cleanDirection(description);
  if (error) return { look: { ...ink, shape: 'round' }, reasons: [], matched: 0, left: [], line: error, error };
  const lower = text.toLowerCase();
  const found = {}, reasons = [];
  for (const category of Object.keys(WORDS)) {
    let best = null;
    for (const [part, words] of WORDS[category]) for (const word of words.split(' ')) {
      const hit = finder(word).exec(lower);
      if (hit && (!best || hit.index < best.at)) best = { part, word, at: hit.index };
    }
    if (best) found[category] = best;
  }
  const left = NOT_PARTS.filter(word => finder(word).test(lower));
  const matched = Object.keys(found).length;
  const chosen = matched ? { ...ink, shape: 'round' } : { ...PRESETS[[...lower].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % (PRESETS.length - 1) + 1].look };
  for (const [category, { part, word }] of Object.entries(found)) {
    chosen[category] = part;
    const named = category === 'color' ? (part === 'ink' ? 'Ink' : colorNames[part.slice(1).toLowerCase()] || part) : partNames[`${category}:${part}`] || HUMAN[part] || part;
    reasons.push(`"${word}" gave ${NAMES[category]}: ${named}`);
  }
  if (found.texture && found.texture.part !== 'flat' && chosen.color === 'ink') {
    chosen.color = '#E8C39E';
    reasons.push('A texture needs a colour, so I used Sand');
  }
  const line = matched
    ? `I made this from your words. ${reasons.join('. ')}.`
    : 'None of those words matched one of my parts, so I picked one of the ready-made looks. Try a colour, a shape, glasses or something to wear.';
  return { look: chosen, reasons, matched, left, error: '', line: left.length ? `${line} I do not have ${left.join(', ')}, so I left that out.` : line };
}

// Every value the matcher can choose, for the test that checks them against the parts Kip really has.
export const MATCHER_VALUES = Object.freeze(Object.fromEntries(Object.entries(WORDS).map(([key, rows]) => [key, rows.map(([part]) => part)])));
export const KNOWN = Object.freeze({ shape: SHAPES, color: ['ink', ...KIP_COLORS], eyes: EYES, glasses: GLASSES, extra: EXTRAS, texture: TEXTURES, pastels: AJAR_COLORS });
