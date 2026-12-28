// Kip, the Kairos mascot (Kairos Mascot build spec, locked 2026-10-22). David
// named it Kip; this file draws its flat style (the build's working name was
// Ajar, kept in internal identifiers), kip.js its pixel style, and the
// halftone style is the finish below. User-facing text says Kip.
// The Kairos mark turned into a character: a flat body with the ring's
// opening bitten out of the upper right, the gold point resting in the bite,
// and two blinking pill eyes. Kairos itself is the ink round body; every bot
// is a variant (one of the six agent pastels, a shape, one accessory). The
// point, the bite and the eyes are never customisable.
//
// Two render paths, because rosters must stay cheap (the agentAvatar.js
// lesson, 2026-10-14: no SVG filters, no canvas or ResizeObserver per face):
//  - mascotUrl(spec, pose): a cached, static SVG data URL of a still pose for
//    lists, rosters, thumbnails and notifications (mascotPng rasterizes it).
//  - <kairos-mascot state="..">: inline SVG for live states, used only where
//    the state changes (Home hero, chat activity, empty states, the call).
// Both share one markup builder and one pose sheet (POSE_CSS): a pose is what
// a state looks like standing still, which is also the reduced-motion look.
// static/css/mascot.css adds the movement on top.
//
// Colours: nothing here names a colour. The body is a theme token (--text for
// Kairos, --m-body-<key> for the pastels in kairos-theme.css); everything else
// is an --m-* token from mascot.css. A static image cannot see the page's CSS,
// so mascotUrl resolves the tokens through a probe and caches per theme.
import { timeKip, stopKip } from './kipClock.js';
import { BAYER4 } from './dither.js';
import { relief, materials, drawnBody } from './kipMaterials.js';
import { bodyPaths, kipFrame, kipSvg, kipStripSvg, KIP_LOOPS, KIP_STILL, hexOf, rgbOf, shapeDistance, NEW_SHAPES } from './kip.js';
import { AJAR_COLOR_KEYS, AJAR_COLORS, bodyColorToken, KIP_VERSION, KIP_COLOR_KEYS, KIP_COLORS, EYES, EYE_NAMES, GLASSES, GLASSES_NAMES, EXTRAS, EXTRA_NAMES, TEXTURES, TEXTURE_NAMES,
  eyesMarkup, glassesMarkup, extraMarkup, textureDefs, hasPatternTexture, cleanParts, partsFromV3, legacyAccessory } from './kipParts.js';
export { AJAR_COLOR_KEYS, AJAR_COLORS, EYES, EYE_NAMES, GLASSES, GLASSES_NAMES, EXTRAS, EXTRA_NAMES, TEXTURES, TEXTURE_NAMES, KIP_COLORS, KIP_COLOR_KEYS, KIP_COLOR_NAMES } from './kipParts.js';

export const MASCOT_STATES = ['idle', 'thinking', 'listening', 'speaking', 'success', 'needs', 'error', 'sleeping'];
// Two poses that are not bot statuses, for the desktop notch (Kairos Notch
// build spec, 4a): `open`, the bite widened into an open lid over the drop
// zone, and `carry`, Kip as an upload bar's thumb with the point trailing.
export const MASCOT_POSES = [...MASCOT_STATES, 'open', 'carry', 'walk'];
export const STATE_WORDS = { idle: 'idle', thinking: 'thinking', listening: 'listening', speaking: 'speaking',
  success: 'done', needs: 'needs you', error: 'error', sleeping: 'sleeping', open: 'ready for files', carry: 'carrying files', walk: 'walking' };
// 2026-11-17: the five iPhone shapes (kairos-ios Mascot.swift) join the original three. The original
// three stay first and LEGACY_SEED_SHAPES stays fixed: an old avatar's shape is picked by seed over
// those three only, so no stored bot changes shape (services/agent_service.py LEGACY_SEED_SHAPES).
export const LEGACY_SEED_SHAPES = ['round', 'squircle', 'tall'];
export const AJAR_SHAPES = [...LEGACY_SEED_SHAPES, ...NEW_SHAPES];
export const AJAR_SHAPE_NAMES = { round: 'Round', squircle: 'Squircle', tall: 'Tall', dome: 'Dome', wide: 'Wide', hex: 'Hex', scallop: 'Scallop', ghost: 'Ghost', pebble: 'Pebble', capsule: 'Capsule', star: 'Star', cloud: 'Cloud', diamond: 'Diamond', sprout: 'Sprout', mochi: 'Mochi', shield: 'Shield', cat: 'Cat', octopus: 'Octopus' };
// The v3 vocabulary: kept to read old looks and for Appearance > Kip (flat, halftone, pixel). A v4 look
// has glasses, extra and texture instead (kipParts.js).
export const AJAR_ACCESSORIES = ['none', 'laurel', 'spectacles', 'quill', 'rays', 'scarf'];
export const AJAR_FINISHES = ['flat', 'pixel', 'soft3d', 'fluffy', 'clay', 'glass', 'sketch', 'plush', 'neon', 'paper', 'retro', 'mono'];
// The six agent pastels (services/agent_service.py COLORS). Each key names its
// theme token, --m-body-<key>; the spec stores '#' + key, upper case.
export const AJAR_COLOR_NAMES = { d9b260: 'Gold', b9d2e3: 'Powder', e8c39e: 'Sand', d99a92: 'Rose', b5c7a5: 'Sage', cdbfd9: 'Lilac' };
export const AJAR_ACCESSORY_NAMES = { none: 'None', laurel: 'Laurel', spectacles: 'Spectacles', quill: 'Quill', rays: 'Rays', scarf: 'Scarf' };
// Kairos itself: ink, round, no accessory. 'ink' is never a stored bot colour.
export const KAIROS_SPEC = Object.freeze({ version: KIP_VERSION, character: 'ajar', shape: 'round', color: 'ink', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' });

// -- specs ---------------------------------------------------------------------

export function hashId(id) {
  let hash = 2166136261;
  for (const char of String(id || 'agent')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function hsl(rgb) {
  const [r, g, b] = rgb.map(v => v / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
// The nearest Ajar body colour: by hue for a coloured source (a saturated dot
// face colour lands on the pastel of the same family), by distance for a
// greyish one. services/agent_service.py nearest_ajar_color is the same rule.
export function nearestAjarColor(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return null;
  const source = rgbOf(value), [h, s] = hsl(source);
  let best = 0, bestScore = Infinity;
  AJAR_COLOR_KEYS.forEach((key, index) => {
    const target = rgbOf('#' + key);
    const score = s > .15 ? Math.min(Math.abs(hsl(target)[0] - h), 360 - Math.abs(hsl(target)[0] - h))
      : Math.hypot(...target.map((v, i) => v - source[i]));
    if (score < bestScore - 1e-9) { bestScore = score; best = index; }
  });
  return AJAR_COLORS[best];
}

// The old v1 forms 'scallop' and 'hexagon' are deliberately NOT mapped to the new Scallop and Hex
// (David, 2026-11-16): they keep their seed-based shape, so those bots look as before.
const LEGACY_SHAPES = { round: 'round', squircle: 'squircle', pill: 'tall', bean: 'tall' };
export function isAjarSpec(spec) { return !!spec && typeof spec === 'object' && (spec.version === 3 || spec.version === 4) && spec.character === 'ajar'; }

// Any spec in, a clean v4 spec out. A v3 look reads as v4 (spectacles become the round glasses, the
// other accessories extras, the finish the texture); a v2 dot-face spec (or none) is migrated the way
// the backend migrates stored bots: its colour to the nearest pastel, pill and bean to tall, glasses
// to the round glasses, the rest from the bot's id.
export function toAjarSpec(raw, { id, color } = {}) {
  const seed = hashId(id);
  if (isAjarSpec(raw)) {
    const upper = String(raw.color).toUpperCase();
    return { version: KIP_VERSION, character: 'ajar',
      shape: AJAR_SHAPES.includes(raw.shape) ? raw.shape : LEGACY_SEED_SHAPES[seed % 3],
      color: raw.color === 'ink' ? 'ink' : KIP_COLORS.includes(upper) ? upper : nearestAjarColor(raw.color) || nearestAjarColor(color) || AJAR_COLORS[seed % 6],
      ...cleanParts(raw) };
  }
  const legacy = raw && typeof raw === 'object' ? raw : {};
  const accessories = [legacy.accessory, ...(Array.isArray(legacy.accessories) ? legacy.accessories : [])];
  return { version: KIP_VERSION, character: 'ajar',
    shape: LEGACY_SHAPES[legacy.form] || LEGACY_SEED_SHAPES[seed % 3],
    color: nearestAjarColor(legacy.color) || nearestAjarColor(color) || AJAR_COLORS[seed % 6],
    eyes: 'pill', ...partsFromV3(accessories.includes('glasses') ? 'spectacles' : 'none', 'flat') };
}
export function defaultMascot(id, color) { return toAjarSpec(null, { id, color }); }
// Like toAjarSpec, but keeps Kairos's own ink body (never a bot's).
export function normalizeMascot(raw, context) {
  if (raw?.color === 'ink') {
    const spec = toAjarSpec({ ...raw, color: AJAR_COLORS[0] }, context);
    return { ...spec, color: 'ink' };
  }
  return toAjarSpec(raw, context);
}

// Bots by id, for <kairos-mascot bot="id">. agentAvatar.js keeps it current.
const bots = new Map();
export function rememberBot(agent) { if (agent?.id) bots.set(agent.id, agent); }
// The front desk is Kip itself. It draws its own saved look (Kip companion update K1, 2026-12-03; the server gives
// every Kip the ink round look until the person changes it, which is Kairos's own Kip as before), and falls back
// to that look when a record carries none. A bot draws its own look, or one seeded from its id.
export const isFrontDesk = agent => agent?.builtin === 'front_desk';
export function botMascot(agent) {
  if (isFrontDesk(agent) && !agent.avatar) return { ...KAIROS_SPEC };
  return toAjarSpec(agent?.avatar, { id: agent?.id, color: agent?.color });
}

// -- tokens ----------------------------------------------------------------------

const hasDom = typeof document !== 'undefined';
const bodyKey = spec => spec.color === 'ink' ? 'ink' : String(spec.color || '').replace('#', '').toLowerCase();
const bodyToken = spec => bodyColorToken(bodyKey(spec));
const bodyVar = spec => `var(${bodyToken(spec)})`;
const eyeVar = spec => spec.color === 'ink' ? 'var(--m-ink-eye)' : 'var(--m-pastel-eye)';
const TOKEN_NAMES = ['--m-art-0', '--m-art-1', '--m-art-2', '--m-art-3', '--m-art-4', '--m-art-5', '--m-art-6', '--m-art-7', '--m-art-8', '--m-art-9', '--m-art-10', '--m-art-11', '--m-art-12', '--m-art-13', '--m-art-14', '--m-point', '--m-stage', '--m-shadow', '--m-shadow-soft', '--m-halo', '--m-danger', '--m-ripple', '--m-dim', '--m-gold-hi',
  '--m-gold-text', '--m-acc', '--m-rose', '--m-line', '--m-ink-body', '--m-ink-eye', '--m-pastel-eye', '--m-ink-fixed', '--m-faint'];
const BODY_TOKENS = KIP_COLOR_KEYS.map(bodyColorToken);
let themeVersion = 0, tokenCache = null;
if (hasDom) {
  const bump = () => { themeVersion++; tokenCache = null; };
  document.addEventListener('kairos:appearance', bump);
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', bump); } catch { /* optional */ }
}
export function mascotThemeVersion() { return themeVersion; }
// Every --m-* token as a computed colour string (rgb() or rgba()).
export function mascotTokens() {
  if (tokenCache) return tokenCache;
  const probe = document.createElement('span');
  probe.style.display = 'none';
  (document.body || document.documentElement).append(probe);
  const out = {};
  for (const name of [...TOKEN_NAMES, ...BODY_TOKENS]) { probe.style.color = ''; probe.style.color = `var(${name})`; out[name] = getComputedStyle(probe).color; }
  probe.remove();
  return (tokenCache = out);
}
function resolvedStyle(spec) {
  const t = mascotTokens();
  const vars = { '--m-body': t[bodyToken(spec)],
    '--m-eye': spec.color === 'ink' ? t['--m-ink-eye'] : t['--m-pastel-eye'] };
  for (const name of TOKEN_NAMES) vars[name] = t[name];
  return Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
}

// -- markup ----------------------------------------------------------------------

// What each state looks like standing still. Shared by the live element (as
// one injected stylesheet) and every static image (embedded), so a still
// thumbnail and a reduced-motion live mascot are the same picture.
export const POSE_CSS = `
.kip-layers{position:relative;display:block;width:100%;height:100%;container-type:size}
.kip-layers .ajar:not([data-layer=still]),.kip-layers>div,.kip-layers>div>div,.kip-layers>div>div>div{position:absolute;inset:0}
.kip-layers .ajar[data-layer=still] :is(.aj-breathe,.aj-orbit,.aj-spark,.aj-ripple,.aj-z){visibility:hidden}
.ajar{--aj-pt:var(--m-point);--m-v:max(var(--level,0),var(--word,0));display:block;width:100%;height:100%;overflow:visible}
.ajar .aj-shadow{fill:var(--m-shadow)}
.ajar .aj-body{fill:var(--m-body)}
.ajar[data-finish=flat] .aj-shadow{fill:var(--m-shadow-soft)}
.ajar:is([data-finish=soft3d],[data-finish=fluffy],[data-finish=plush],[data-finish=clay],[data-finish=glass]) .aj-body,.ajar[data-finish=flat] .aj-body{fill:var(--aj-bodyfill,var(--m-body))}
.ajar[data-finish=pixel]{shape-rendering:crispEdges}
.ajar[data-finish=pixel] .aj-body path.aj-px-hi{fill:var(--m-eye);fill-opacity:.2}
.ajar[data-finish=pixel] :is(.aj-eye,.aj-mouth){rx:0}
.ajar[data-finish=pixel] :is(.aj-happy,.aj-shut,.aj-brow){stroke-linecap:butt}
.ajar[data-finish=retro] .aj-point{stroke:var(--m-eye);stroke-width:3}
.ajar[data-finish=retro] .aj-eye{stroke:var(--m-eye);stroke-width:1.4}
.ajar[data-finish=sketch] :is(.aj-eye,.aj-point){stroke:var(--m-eye);stroke-width:1.8;stroke-dasharray:9 1;fill-opacity:.72}
.ajar[data-finish=paper] :is(.aj-eye,.aj-point){stroke:var(--m-art-1);stroke-width:1.6}
.ajar[data-finish=mono] .aj-point{stroke:var(--m-art-13)}
.ajar[data-finish=neon] :is(.aj-eye,.aj-point){stroke:var(--m-body);stroke-width:1.8}
.ajar .aj-eye{fill:var(--m-eye);transform-box:fill-box;transform-origin:center}
.ajar .aj-glint{fill:var(--m-body)}
.ajar .aj-lid{stroke:var(--m-eye);stroke-width:2.6;stroke-linejoin:round}
.ajar .aj-eye-line{fill:none;stroke:var(--m-eye);stroke-width:4;stroke-linecap:round}
.ajar[data-finish=pixel] .aj-eye-line{stroke-linecap:butt}
.ajar[data-state=success] .aj-glint,.ajar[data-state=sleeping] .aj-glint{opacity:0}
.ajar .aj-tx-line{stroke:var(--m-eye);stroke-width:1.4;opacity:.3}
.ajar .aj-tx-dot{fill:var(--m-eye);opacity:.32}
.ajar .aj-happy,.ajar .aj-shut{fill:none;stroke:var(--m-eye);stroke-width:5;stroke-linecap:round;opacity:0}
.ajar .aj-brow{fill:none;stroke:var(--m-eye);stroke-width:3.5;stroke-linecap:round;transform-box:fill-box;transform-origin:center}
.ajar .aj-brows{opacity:0}
.ajar .aj-mouth{fill:var(--m-eye);opacity:0;transform-box:fill-box;transform-origin:center}
.ajar .aj-point{fill:var(--m-point);stroke:var(--m-stage);stroke-width:2.5}
.ajar .aj-halo{fill:none;stroke:var(--m-halo);stroke-width:2;opacity:0;transform-box:fill-box;transform-origin:center}
.ajar .aj-voice{fill:var(--m-halo);opacity:0;transform-box:fill-box;transform-origin:center}
.ajar .aj-pt{transform-box:fill-box;transform-origin:center}
.ajar .aj-orbit{transform-box:view-box;transform-origin:70px 76px}
.ajar .aj-hop,.ajar .aj-tilt,.ajar .aj-breathe{transform-box:view-box;transform-origin:70px 122px}
.ajar .aj-spark{stroke:var(--m-point);stroke-width:3;stroke-linecap:round;opacity:0;transform-box:view-box;transform-origin:100px 36px}
.ajar .aj-ripple path{fill:none;stroke:var(--m-ripple);stroke-width:3;stroke-linecap:round;opacity:0;transform-box:fill-box;transform-origin:center}
.ajar .aj-z text{fill:var(--m-dim);font-family:Cormorant Garamond,Garamond,serif;font-style:italic;opacity:0}
.ajar .acc-laurel ellipse{fill:var(--m-gold-hi);stroke:var(--m-gold-text);stroke-width:1}
.ajar :is(.acc-spectacles,.acc-glasses){fill:none;stroke:var(--m-gold-text);stroke-width:2.6;stroke-linejoin:round;stroke-linecap:round}
.ajar .acc-glasses .tint{fill:var(--m-point);fill-opacity:.38;stroke:none}
.ajar .acc-wings path{fill:var(--m-gold-hi);stroke:var(--m-gold-text);stroke-width:1}
.ajar .acc-forelock path{fill:var(--m-body);stroke:var(--m-gold-text);stroke-width:2;stroke-linejoin:round}
.ajar .acc-sprig{fill:var(--m-gold-text);stroke:var(--m-gold-text);stroke-width:2.4;stroke-linecap:round}
.ajar .acc-sprig .stem{fill:none}
.ajar .acc-quill .vane{fill:var(--m-gold-hi);stroke:var(--m-gold-text);stroke-width:1.2}
.ajar .acc-quill .spine{fill:none;stroke:var(--m-dim);stroke-width:2;stroke-linecap:round}
.ajar .acc-rays line{stroke:var(--m-point);stroke-width:3.4;stroke-linecap:round}
.ajar .acc-scarf path{fill:var(--m-rose);stroke:var(--m-line);stroke-width:1}
.ajar[data-state=thinking] .aj-orbit{transform:rotate(40deg)}
.ajar[data-state=thinking] .aj-eyes{transform:translate(4px,-2px)}
.ajar[data-state=listening] .aj-tilt{transform:rotate(-5deg)}
.ajar[data-state=listening] .aj-eye{transform:scaleY(calc(1.12 + var(--m-v) * .18))}
.ajar[data-state=listening] .aj-ripple path{opacity:.8}
.ajar[data-state=listening] .aj-pt{transform:scale(calc(1 + var(--m-v) * .55))}
.ajar:is([data-state=listening],[data-state=speaking]) .aj-voice{opacity:calc(.1 + var(--m-v) * .3);transform:scale(calc(1 + var(--m-v) * .2))}
.ajar[data-state=speaking] .aj-mouth{opacity:1;transform:scaleY(calc(1 + var(--m-v) * 2.8))}
.ajar[data-state=speaking] .aj-eye{transform:scaleY(calc(1 - var(--m-v) * .4))}
.ajar[data-state=speaking] .aj-pt{transform:scale(calc(1 + var(--m-v) * .5))}
.ajar[data-state=success] .aj-eye{opacity:0}
.ajar[data-state=success] .aj-happy{opacity:1}
.ajar[data-state=success] .aj-spark{opacity:1}
.ajar[data-state=needs] .aj-brows{opacity:1}
.ajar[data-state=needs] .aj-brow{transform:translateY(-4px)}
.ajar[data-state=needs] .aj-halo{opacity:.55;transform:scale(1.6)}
.ajar[data-state=error] .aj-brows{opacity:1}
.ajar[data-state=error] .aj-brow.l{transform:rotate(-16deg)}
.ajar[data-state=error] .aj-brow.r{transform:rotate(16deg)}
.ajar[data-state=error] .aj-eye{transform:translateY(4px) scaleY(.5)}
.ajar[data-state=error] .aj-point{fill:var(--m-danger)}
.ajar[data-state=error] .aj-pt{transform:translate(-4px,10px)}
.ajar[data-state=error] .aj-mouth{opacity:1;transform:scaleX(.7)}
.ajar[data-state=sleeping] .aj-eye{opacity:0}
.ajar[data-state=sleeping] .aj-shut{opacity:1}
.ajar[data-state=sleeping] .aj-tilt{transform:rotate(5deg)}
.ajar[data-state=sleeping] .aj-pt{transform:translate(-2px,10px) scale(.75);opacity:.5}
.ajar[data-state=sleeping] .aj-z text{opacity:.8}
.ajar[data-state=open] .aj-bite{d:path("M-10 -10H150V150H-10Z M73 36a27 27 0 1 0 54 0a27 27 0 1 0 -54 0Z")}
.ajar[data-state=open] .aj-pt{transform:translate(9px,-11px)}
.ajar[data-state=open] .aj-brows{opacity:1}
.ajar[data-state=open] .aj-brow{transform:translateY(-5px)}
.ajar[data-state=open] .aj-eye{transform:scaleY(1.12)}
.ajar[data-state=open] .aj-mouth{opacity:1;transform:scale(1.3,2.6)}
.ajar[data-state=carry] .aj-tilt{transform:rotate(7deg)}
.ajar[data-state=carry] .aj-eyes{transform:translate(5px,0)}
.ajar[data-state=carry] .aj-orbit{transform:rotate(-150deg)}
.ajar[data-state=carry] .aj-pt{transform:scale(.8)}
.ajar[data-finish=pixel] .aj-tilt{transform:none}
.ajar:is([data-finish=soft3d],[data-finish=fluffy],[data-finish=plush],[data-finish=clay],[data-finish=glass]) .aj-point,.ajar[data-finish=flat] .aj-point{fill:var(--aj-pointfill,var(--m-point))}
.ajar[data-state=error]{--aj-pt:var(--m-danger)}
`.replace(/\n/g, '');

// One path per shape (never several stacked elements) so a translucent halftone body does not double
// up where parts overlap. Every sub-shape runs clockwise, so the default fill rule unions them.
const fixed = n => n.toFixed(1);
const circlePath = (cx, cy, r) => `M${fixed(cx - r)} ${fixed(cy)}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;
// Mascot.swift's hex: the six corners, each rounded with an arcTo of radius 10.
function roundedPolygon(corners, radius) {
  let path = '';
  corners.forEach((corner, k) => {
    const before = corners[(k + corners.length - 1) % corners.length], after = corners[(k + 1) % corners.length];
    const unit = to => { const dx = to[0] - corner[0], dy = to[1] - corner[1], len = Math.hypot(dx, dy); return [dx / len, dy / len]; };
    const [ux, uy] = unit(before), [vx, vy] = unit(after);
    const reach = radius / Math.tan(Math.acos(ux * vx + uy * vy) / 2);
    const start = [corner[0] + ux * reach, corner[1] + uy * reach], end = [corner[0] + vx * reach, corner[1] + vy * reach];
    path += `${k ? 'L' : 'M'}${start[0].toFixed(2)} ${start[1].toFixed(2)}A${radius} ${radius} 0 0 1 ${end[0].toFixed(2)} ${end[1].toFixed(2)}`;
  });
  return path + 'Z';
}
const SHAPES = {
  ...bodyPaths,
  round: '<circle cx="70" cy="76" r="44"/>',
  squircle: '<rect x="27" y="33" width="86" height="86" rx="30"/>',
  tall: '<rect x="33" y="28" width="74" height="96" rx="37"/>',
  dome: `<path d="${circlePath(70, 74, 42)}M28 74H112V106A14 14 0 0 1 98 120H42A14 14 0 0 1 28 106Z"/>`,
  wide: '<rect x="16" y="44" width="108" height="76" rx="38"/>',
  hex: `<path d="${roundedPolygon([[70, 28], [111.6, 52], [111.6, 100], [70, 124], [28.4, 100], [28.4, 52]], 10)}"/>`,
  scallop: `<path d="${circlePath(70, 76, 34)}${Array.from({ length: 8 }, (_, k) => { const a = (22.5 + 45 * k) * Math.PI / 180; return circlePath(70 + 32 * Math.cos(a), 76 + 32 * Math.sin(a), 15); }).join('')}"/>`,
  ghost: `<path d="${circlePath(70, 74, 42)}M28 74H112V110Q98 128 84 110Q70 128 56 110Q42 128 28 110Z"/>`,
};
export const SHAPE_PATHS = SHAPES;
const SPARK = Array.from({ length: 6 }, (_, k) => { const a = (k * 60 + 15) * Math.PI / 180;
  return `<line x1="${fixed(100 + 15 * Math.cos(a))}" y1="${fixed(36 + 15 * Math.sin(a))}" x2="${fixed(100 + 22 * Math.cos(a))}" y2="${fixed(36 + 22 * Math.sin(a))}"/>`; }).join('');

// The flat finish's Soft light (Kip soft light, 2026-12-12): the body and the gold point are lit from the upper left
// by a radial gradient, and the floor shadow is blurred. The lit and shaded stops are worked out from each Kip's own
// colour in CSS (oklab lightness), so every body colour and theme works and a theme switch restyles without a redraw.
// A static picture has no live variables, so it is handed the resolved colours and names no var().
const LIT_BODY = 'calc(l * .88 + .17) a b', SHADED_BODY = 'calc(l * .84 - .04) a b';
const LIT_POINT = 'calc(l + .12) a b', SHADED_POINT = 'calc(l - .18) a b';
function softLightDefs(id, bodyColor, pointColor) {
  const stop = (offset, color) => `<stop offset="${offset}" style="stop-color:${color}"/>`;
  const shade = (base, how) => `oklab(from ${base} ${how})`;
  const body = bodyColor || 'var(--m-body)', point = pointColor || 'var(--aj-pt)';
  return `<filter id="${id}-b" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="3"/></filter>`
    + `<radialGradient id="${id}-g" cx=".36" cy=".3" r=".82">${stop(0, shade(body, LIT_BODY))}${stop(.55, body)}${stop(1, shade(body, SHADED_BODY))}</radialGradient>`
    + `<radialGradient id="${id}-p" cx=".35" cy=".3" r=".8">${stop(0, shade(point, LIT_POINT))}${stop(.6, point)}${stop(1, shade(point, SHADED_POINT))}</radialGradient>`;
}

let uid = 0;
// The SVG for a spec in a state. `clipId` must be unique in a document;
// `style` carries the --m-body/--m-eye variables (or, for a static image,
// every token resolved). `tone` is a halftone body image (data URL).
// `frame: 'iphone'` crops the 140 box to the iPhone's own framing, a 108 box sitting 10 below
// centre (Mascot.swift scales size/108 and offsets -10), which centres the body in a tile.
export const IPHONE_FRAME = '16 26 108 108';
export function ajarMarkup(rawSpec, { state = 'idle', clipId = 'ajc' + (++uid), style = '', standalone = false, grid = PIXEL_GRID, frame = '', resolved = null, only = '' } = {}) {
  const spec = normalizeMascot(rawSpec?.color === 'ink' ? { ...KAIROS_SPEC, ...rawSpec } : rawSpec);
  const pose = MASCOT_POSES.includes(state) ? state : 'idle';
  const extra = extraMarkup(spec.extra), glasses = glassesMarkup(spec.glasses), eyes = eyesMarkup(spec.eyes);
  const pixel = spec.texture === 'pixel';
  const pattern = hasPatternTexture(spec.texture), patternId = `${clipId}-tx`;
  const shape = SHAPES[spec.shape] || SHAPES.round;
  const finish = spec.texture;
  const dimensional = materials.includes(finish);
  const soft = finish === 'flat' || (dimensional && hasDom);
  const render = dimensional && hasDom && standalone ? relief(spec.shape, shape, finish, resolved?.body || mascotTokens()[bodyToken(spec)]) : '';
  const surface = render ? `<image href="${render}" width="140" height="140"/>` : drawnBody(shape, finish);
  if (finish === 'neon') style += ';--m-eye:var(--m-art-1)';
  if (finish === 'mono') style += ';--m-eye:var(--m-art-13)';
  const lit = soft ? `--aj-bodyfill:url(#${clipId}-g);--aj-pointfill:url(#${clipId}-p)` : '';
  const head = standalone ? ` xmlns="http://www.w3.org/2000/svg" width="140" height="140"` : '';
  const has = layer => !only || only === layer;
  return `<svg class="ajar"${head} viewBox="${frame === 'iphone' ? IPHONE_FRAME : '0 0 140 140'}" data-state="${pose}" data-shape="${spec.shape}" data-acc="${legacyAccessory(spec)}" data-eyes="${spec.eyes}" data-glasses="${spec.glasses}" data-extra="${spec.extra}" data-finish="${finish}" style="${[style, lit].filter(Boolean).join(';')}" aria-hidden="true" focusable="false">`
    + (standalone ? `<style>${POSE_CSS}</style>` : '')
    + `<defs>${soft ? softLightDefs(clipId, resolved?.body, resolved?.point) : ''}<clipPath id="${clipId}"><path class="aj-bite" clip-rule="evenodd" d="M-10 -10H150V150H-10Z M80 36a20 20 0 1 0 40 0a20 20 0 1 0 -40 0Z"/></clipPath>${pattern ? textureDefs(spec.texture, patternId) : ''}</defs>`
    // `only` (one live layer, layeredMarkup): just that layer's parts, inside the same groups so every pose moves them alike.
    + (has('still') ? (soft ? `<ellipse class="aj-shadow" cx="70" cy="128" rx="32" ry="5" filter="url(#${clipId}-b)"/>` : '<ellipse class="aj-shadow" cx="70" cy="129" rx="36" ry="5"/>')
      + '<circle class="aj-voice" cx="70" cy="76" r="52"/>'
      + (extra.back || '')
      + (pose === 'walk' ? '<g fill="var(--m-body)"><ellipse class="aj-left" cx="53" cy="121" rx="10" ry="7"/><ellipse class="aj-right" cx="84" cy="121" rx="10" ry="7"/></g>' : '') : '')
    + (has('body') || has('eyes') || has('over') ? '<g class="aj-hop"><g class="aj-tilt"><g class="aj-breathe">'
      + (has('body') ? (pixel ? `<g class="aj-body">${pixelBody(spec.shape, grid)}</g>`
        : `<g class="aj-body" clip-path="url(#${clipId})">${surface}${pattern ? shape.replace('/>', ` fill="url(#${patternId})"/>`) : ''}</g>`)
        + (extra.neck || '') : '')
      + '<g class="aj-face">' + (has('body') ? '<g class="aj-brows"><path class="aj-brow l" d="M48 54 L61 52"/><path class="aj-brow r" d="M73 52 L86 54"/></g>' : '')
      + (has('eyes') ? `<g class="aj-eyes"><g class="aj-gaze">${eyes.eyes}${eyes.happy}${eyes.shut}</g></g>` : '')
      + (has('over') ? '<rect class="aj-mouth" x="61" y="96" width="12" height="4" rx="2"/>' + glasses : '') + '</g>'
      + (has('over') ? extra.front || '' : '')
      + '</g></g></g>' : '')
    + (has('point') ? '<g class="aj-orbit"><g class="aj-pt"><circle class="aj-halo" cx="100" cy="36" r="10"/><circle class="aj-point" cx="100" cy="36" r="9"/></g></g>'
      + `<g class="aj-spark">${SPARK}</g>`
      + '<g class="aj-ripple"><path d="M116 27 a13 13 0 0 1 0 18"/><path d="M123 21 a22 22 0 0 1 0 30"/></g>'
      + '<g class="aj-z"><text x="110" y="34" font-size="18">z</text><text x="121" y="20" font-size="13">z</text></g>' : '')
    + '</svg>';
}
export function liveStyle(spec) { return `--m-body:${bodyVar(spec)};--m-eye:${eyeVar(spec)}`; }

// -- static images ---------------------------------------------------------------

const urls = new Map();
function remember(map, key, value) { if (map.size >= 512) map.delete(map.keys().next().value); map.set(key, value); return value; }
export function mascotUrl(rawSpec, pose = 'idle', frame = '', explicit = false) {
  const spec = normalizeMascot(rawSpec?.color === 'ink' ? { ...KAIROS_SPEC, ...rawSpec } : rawSpec);
  const wanted = !explicit && spec.color === 'ink' && spec.texture === 'flat' ? kipFinish() : spec.texture;
  const texture = TEXTURES.includes(wanted) ? wanted : 'flat';
  const key = `${themeVersion}|${spec.eyeFinish}|${spec.pointFinish}|${spec.trimFinish}|${pose}|${spec.shape}|${spec.color}|${spec.eyes}|${spec.glasses}|${spec.extra}|${texture}|${frame}`;
  if (urls.has(key)) return urls.get(key);
  const t = mascotTokens();
  const svg = ajarMarkup({ ...spec, texture }, { state: pose, clipId: 'ajc', style: resolvedStyle(spec), standalone: true, frame,
    resolved: { body: t[bodyToken(spec)], point: t[pose === 'error' ? '--m-danger' : '--m-point'] } });
  return remember(urls, key, `data:image/svg+xml,${encodeURIComponent(svg)}`);
}
const pngs = new Map();
// A raster still (notification icons). Resolves null if it cannot draw.
export function mascotPng(spec, pose = 'needs', size = 64) {
  const source = mascotUrl(spec, pose), key = source + '|' + size;
  if (!pngs.has(key)) remember(pngs, key, new Promise(resolve => {
    const image = new Image();
    image.onload = () => {
      try { const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0, size, size); resolve(canvas.toDataURL('image/png')); }
      catch { resolve(null); }
    };
    image.onerror = () => { pngs.delete(key); resolve(null); };
    image.src = source;
  }));
  return pngs.get(key);
}

// -- Kip (pixel rendition) -----------------------------------------------------

export function kipPalette(rawSpec) {
  const spec = normalizeMascot(rawSpec?.color === 'ink' ? { ...KAIROS_SPEC, ...rawSpec } : rawSpec), t = mascotTokens();
  const hex = name => hexOf(rgbOf(t[name]));
  return { body: hex(bodyToken(spec)),
    eye: spec.color === 'ink' ? hex('--m-ink-eye') : hex('--m-pastel-eye'),
    gold: hex('--m-point'), goldHi: hex('--m-gold-hi'), goldText: hex('--m-gold-text'), rose: hex('--m-rose'),
    danger: hex('--m-danger'), inkDim: hex('--m-dim'), inkFaint: hex('--m-faint'), stage: hex('--m-stage'), inkFixed: hex('--m-ink-fixed') };
}
const kips = new Map();
export function kipUrl(rawSpec, state = 'idle', frame) {
  const spec = normalizeMascot(rawSpec);
  const f = frame ?? KIP_STILL[state] ?? 0, key = `${themeVersion}|${state}|${f}|${spec.shape}|${spec.color}|${legacyAccessory(spec)}`;
  if (kips.has(key)) return kips.get(key);
  return remember(kips, key, `data:image/svg+xml,${encodeURIComponent(kipSvg(kipFrame(state, f, spec, kipPalette(spec))))}`);
}
// Every frame of a state's loop in one strip, for CSS steps() playback.
export function kipStripUrl(rawSpec, state = 'walk') {
  const spec = normalizeMascot(rawSpec), key = `${themeVersion}|strip|${state}|${spec.shape}|${spec.color}|${legacyAccessory(spec)}`;
  if (kips.has(key)) return { url: kips.get(key), frames: KIP_LOOPS[state] };
  const pal = kipPalette(spec), frames = Array.from({ length: KIP_LOOPS[state] }, (_, f) => kipFrame(state, f, spec, pal));
  return { url: remember(kips, key, `data:image/svg+xml,${encodeURIComponent(kipStripSvg(frames))}`), frames: frames.length };
}

// -- the pixel style ------------------------------------------------------------

// Ajar's body as a crisp grid of square cells: the body shape sampled at each
// cell centre, so the edge and the bite step like pixel art, no anti-aliasing.
// A Bayer-dithered patch of lighter cells on the upper left gives it volume
// (the dither of the Dithered background effect). Pure geometry, so one string
// per shape and grid is cached forever; the colours are tokens in POSE_CSS.
const PIXEL_GRID = 20, pixelBodies = new Map();
// Fewer, larger cells for small faces so the grid still reads at 16px.
export const pixelGrid = px => px && px <= 40 ? 14 : PIXEL_GRID;
function cellRuns(cells, n, size) {
  const rects = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (!cells.has(i + ',' + j)) continue;
    let end = i; while (cells.has((end + 1) + ',' + j)) end++;
    rects.push(`M${i * size} ${j * size}h${(end - i + 1) * size}v${size}h-${(end - i + 1) * size}z`);
    i = end;
  }
  return rects.join('');
}
export function pixelBody(shape, n = PIXEL_GRID) {
  const key = shape + n;
  if (pixelBodies.has(key)) return pixelBodies.get(key);
  const size = 140 / n, body = new Set(), light = new Set();
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + .5) * size, y = (j + .5) * size;
    if (insideBody(shape, x, y) > 0) continue;
    body.add(i + ',' + j);
    const lean = ((70 - x) + (76 - y)) / 120 - .12;
    if (lean > 0 && Math.min(1, lean / .6) > BAYER4[(i & 3) + (j & 3) * 4]) light.add(i + ',' + j);
  }
  return remember(pixelBodies, key, `<path d="${cellRuns(body, n, size)}"/><path class="aj-px-hi" d="${cellRuns(light, n, size)}"/>`);
}

export function insideBody(shape, x, y) {
  let d;
  if (shape === 'squircle') { const u = Math.max(0, Math.abs(x - 70) - 13), v = Math.max(0, Math.abs(y - 76) - 13); d = Math.hypot(u, v) - 30; }
  else if (shape === 'tall') { const v = Math.max(0, Math.abs(y - 76) - 11); d = Math.hypot(x - 70, v) - 37; }
  else if (NEW_SHAPES.includes(shape)) d = shapeDistance(shape, x, y);
  else d = Math.hypot(x - 70, y - 76) - 44;
  return Math.max(d, 20 - Math.hypot(x - 100, y - 36));  // signed distance, bite removed
}

// -- the live element ------------------------------------------------------------

// The style chosen for Kairos's own Kip (Appearance > Kip, root dataset.kip).
export function kipFinish() { const style = hasDom ? document.documentElement.dataset.kip : ''; return AJAR_FINISHES.includes(style) ? style : 'flat'; }
export function mascotOn() { return !hasDom || document.documentElement.dataset.mascot !== 'off'; }
const reducedMotion = () => hasDom && matchMedia('(prefers-reduced-motion: reduce)').matches;
// The browser already slows a hidden window's animations; this stops them.
if (hasDom) document.addEventListener('visibilitychange', () => document.documentElement.toggleAttribute('data-page-hidden', document.hidden));
let poseSheet = null;
function ensurePoseSheet() {
  if (poseSheet?.isConnected) return;
  poseSheet = document.createElement('style'); poseSheet.id = 'kairos-mascot-poses'; poseSheet.textContent = POSE_CSS;
  document.head.append(poseSheet);
}
// One observer for every live mascot: off-screen ones pause.
let visibility = null;
function watch(node) {
  if (!('IntersectionObserver' in window)) return;
  visibility ||= new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      target.toggleAttribute('data-offscreen', !isIntersecting);
      target._onScreen = isIntersecting; timeKip(target, { state: target.state, onScreen: isIntersecting });
    }
  }, { rootMargin: '80px' });
  visibility.observe(node);
}
const SUCCESS_MS = 1800;

// One pointer listener and one animation frame for all opted-in live mascots.
export function pointerEyeOffset(x, y, rect) {
  const dx = x - (rect.left + rect.width / 2), dy = y - (rect.top + rect.height / 2);
  const distance = Math.hypot(dx, dy);
  const scale = distance ? Math.min(4, distance / 30) / distance : 0;
  return { x: dx * scale, y: dy * scale };
}
export function pointerFollowAllowed({ reduced, noHover, hidden, mascotOff }) {
  return !reduced && !noHover && !hidden && !mascotOff;
}
const pointerFollowers = new Set();
let pointerFrame = 0, pointerWatching = false, pointerCleanup = null;
function followPointer(node, enabled) {
  if (enabled) pointerFollowers.add(node);
  else { pointerFollowers.delete(node); node.querySelectorAll('.aj-gaze').forEach(gaze => gaze.removeAttribute('transform')); }
  if (pointerFollowers.size && !pointerCleanup) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)'), noHover = matchMedia('(hover: none)');
    let point = null;
    const allowed = () => pointerFollowAllowed({ reduced: reduce.matches, noHover: noHover.matches,
      hidden: document.hidden, mascotOff: document.documentElement.dataset.mascot === 'off' });
    const draw = () => {
      pointerFrame = 0;
      if (!allowed() || !point) return;
      for (const follower of pointerFollowers) {
        if (!follower.isConnected) continue;
        const offset = pointerEyeOffset(point.clientX, point.clientY, follower.getBoundingClientRect());
        for (const gaze of follower.querySelectorAll('.aj-gaze')) gaze.setAttribute('transform', `translate(${offset.x.toFixed(2)} ${offset.y.toFixed(2)})`);
      }
    };
    const move = event => { point = event; if (!pointerFrame) pointerFrame = requestAnimationFrame(draw); };
    const sync = () => {
      const enabled = allowed();
      if (enabled !== pointerWatching) {
        window[enabled ? 'addEventListener' : 'removeEventListener']('pointermove', move);
        pointerWatching = enabled;
      }
      if (!enabled) {
        cancelAnimationFrame(pointerFrame); pointerFrame = 0; point = null;
        for (const follower of pointerFollowers) follower.querySelectorAll('.aj-gaze').forEach(gaze => gaze.removeAttribute('transform'));
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mascot'] });
    reduce.addEventListener('change', sync); noHover.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    pointerCleanup = () => {
      window.removeEventListener('pointermove', move); pointerWatching = false;
      cancelAnimationFrame(pointerFrame); pointerFrame = 0;
      observer.disconnect(); reduce.removeEventListener('change', sync); noHover.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
    sync();
  } else if (!pointerFollowers.size && pointerCleanup) { pointerCleanup(); pointerCleanup = null; }
}

// Kip's own motion on composited layers (2026-12-18). His breathe, blink, glance and bob animated parts inside one
// SVG, which no browser can move on the compositor: every frame redrew the page under him (about 30% of the page's
// and 50% of the graphics process's time while idle). Live, he is drawn as five copies of the same SVG, each showing
// only its own parts in the same order (still parts; body; eyes; mouth, glasses and front wear; the gold point), and
// those four moves run on the HTML wrappers around them (mascot.css), with the same keyframes and timing. Every other
// pose still animates inside the SVG, as before.
// The eye's middle (its fill-box centre, which the blink scales about) for each eye style, in the 140 box.
const EYE_MIDDLE = { determined: 76, curious: 75, robotic: 75, pill: 75, round: 75, wide: 74.5, bright: 75, level: 75, sleepy: 78, smiling: 75.75, small: 75 };
export function layeredMarkup(spec, options) {
  // The first is the whole drawing with its moving parts hidden, so anything reading the face finds every part there.
  const one = layer => ajarMarkup(spec, { ...options, clipId: layer === 'still' ? options.clipId : `${options.clipId}-${layer}`, only: layer === 'still' ? '' : layer })
    .replace('<svg class="ajar"', `<svg class="ajar" data-layer="${layer}"`);
  const eye = EYE_MIDDLE[normalizeMascot(spec).eyes] ?? 75;
  return `<div class="kip-layers" data-state="${MASCOT_POSES.includes(options.state) ? options.state : 'idle'}" style="--kip-eye-mid:${eye - 70}" aria-hidden="true">${one('still')}`
    + `<div class="kip-breathe">${one('body')}<div class="kip-glance"><div class="kip-blink">${one('eyes')}</div></div>${one('over')}</div>`
    + `<div class="kip-bob">${one('point')}</div></div>`;
}

// The same Kip is drawn beside every reply. Its markup is parsed once and copied after that, each copy with its own clip
// ids: copying costs about a quarter of parsing (60 of them in a 120-message chat, 2026-12-22). Keyed by the whole
// markup, so anything that changes the drawing is another print.
const CLIP = 'ajc-print-0', prints = new Map();
function printed(markup, clip) {
  let print = prints.get(markup);
  if (!print) {
    const template = document.createElement('template'); template.innerHTML = markup;
    const named = []; let found = 0;
    [...template.content.querySelectorAll('*')].forEach((node, index) => {
      for (const { name, value } of node.attributes) if (value.includes(CLIP)) { named.push([index, name, value]); found += value.split(CLIP).length - 1; }
    });
    print = { template, named, whole: found === markup.split(CLIP).length - 1 };
    if (prints.size >= 60) prints.delete(prints.keys().next().value);
    prints.set(markup, print);
  }
  if (!print.whole) return null;   // an id somewhere other than an attribute: parsed as it always was
  const copy = document.importNode(print.template.content, true), nodes = copy.querySelectorAll('*');
  for (const [index, name, value] of print.named) nodes[index].setAttribute(name, value.replaceAll(CLIP, clip));
  return copy;
}

// Node (scripts/test_mascot.cjs) loads this module without a DOM.
const ElementBase = typeof HTMLElement === 'undefined' ? class {} : HTMLElement;
export class KairosMascot extends ElementBase {
  static get observedAttributes() { return ['state', 'size', 'bot', 'spec', 'label', 'decorative', 'finish', 'follow-pointer', 'frame']; }
  constructor() { super(); this._agent = null; this._timer = 0; this._clip = 'ajc-live-' + (++uid); this._drawn = ''; }
  set agent(value) { this._agent = value || null; if (value) rememberBot(value); this._render(); }
  get agent() { return this._agent; }
  get state() { return MASCOT_POSES.includes(this.getAttribute('state')) ? this.getAttribute('state') : 'idle'; }
  set state(value) { this.setAttribute('state', value); }
  get spec() {
    let raw = null;
    try { raw = this.hasAttribute('spec') ? JSON.parse(this.getAttribute('spec')) : null; } catch { raw = null; }
    const agent = this._agent || (this.getAttribute('bot') ? bots.get(this.getAttribute('bot')) : null);
    let spec = raw ? normalizeMascot(raw)
      : agent ? botMascot(agent) : this.getAttribute('bot') ? toAjarSpec(null, { id: this.getAttribute('bot') }) : { ...KAIROS_SPEC };
    // An explicit finish wins; Kairos's own Kip follows the person's Kip style; a bot keeps its own look.
    const asked = this.getAttribute('finish');
    if (AJAR_FINISHES.includes(asked)) spec = { ...spec, texture: asked };
    else if (spec.color === 'ink' && spec.texture === 'flat') spec = { ...spec, texture: kipFinish() };
    return spec;
  }
  connectedCallback() {
    ensurePoseSheet();
    this._render();
    watch(this);
    followPointer(this, this.hasAttribute('follow-pointer'));
    if (!this._onAppearance) { this._onAppearance = () => { if (materials.includes(this.spec.texture)) this._drawn = ''; this._render(); }; }
    document.addEventListener('kairos:appearance', this._onAppearance);
  }
  disconnectedCallback() {
    this._stage?.dispose(); this._stage=null; this._drawn='';
    followPointer(this, false); this._onScreen = false; stopKip(this);
    clearTimeout(this._timer); clearTimeout(this._swapTimer); visibility?.unobserve(this);
    document.removeEventListener('kairos:appearance', this._onAppearance);
  }
  attributeChangedCallback(name, before, after) {
    if (before === after) return;
    if (name === 'follow-pointer') { if (this.isConnected) followPointer(this, after !== null); return; }
    if (name === 'state' && (before === 'walk' || after === 'walk')) return this._render();
    if (name === 'state' || name === 'label' || name === 'decorative') this._sync();
    else this._render();
  }
  _size() { const size = Number(this.getAttribute('size')); return Number.isFinite(size) && size > 0 ? size : 0; }
  // Drawn later, when its place comes near the screen (createMascot's `later`): it holds its size, and nothing else.
  drawNow() { if (this._later) { this._later = false; this._render(); } }
  _render() {
    if (!this.isConnected) return;  // drawn on connect, once
    let spec = this.spec;
    const size = this._size();
    if (size) { this.style.width = size + 'px'; this.style.height = size + 'px'; }
    if (this._later) return;
    const px = size || this.clientWidth || 96;
    const frame = this.getAttribute('frame') === 'iphone' ? 'iphone' : '';
    const grid = pixelGrid(px), signature = JSON.stringify([spec, this.state === 'walk', size, grid, frame]);
    if (signature === this._drawn) { this._sync(); return; }
    const swap = this._finish && this._finish !== spec.texture && !reducedMotion();
    this._drawn = signature; this._finish = spec.texture;
    this._stage?.dispose(); this._stage=null;
    const drawn = { state: this.state, clipId: CLIP, style: liveStyle(spec), grid, frame };
    // A 3D face keeps one SVG (its fallback, kipStage.js shows and hides it); so do the iPhone frame and the walk.
    const markup = materials.includes(spec.texture) || frame || this.state === 'walk' ? ajarMarkup(spec, drawn) : layeredMarkup(spec, drawn);
    const copy = printed(markup, this._clip);
    if (copy) this.replaceChildren(copy); else this.innerHTML = markup.replaceAll(CLIP, this._clip);
    if (materials.includes(spec.texture)) {
      const svg = this.firstElementChild;
      import('./kipStage.js').then(({mount})=>{
        if (!this.isConnected || this.firstElementChild !== svg) return;
        this._stage = mount(this,spec,mascotTokens()[bodyToken(spec)]);
      }).catch(error=>{
        if(this.firstElementChild===svg)this.dispatchEvent(new Event('kip-fallback'));
        console.warn('Kip is using the still renderer',error);
      });
    }
    if (swap) { this.classList.add('kip-swap'); clearTimeout(this._swapTimer); this._swapTimer = setTimeout(() => this.classList.remove('kip-swap'), 320); }
    this._sync();
  }
  _sync() {
    const svgs = this.querySelectorAll('svg.ajar'); if (!svgs.length) return;
    const state = this.state;
    for (const svg of svgs) svg.dataset.state = state;
    const layers = this.querySelector(':scope > .kip-layers'); if (layers) layers.dataset.state = state;
    timeKip(this, { state, onScreen: !!this._onScreen });
    // Kairos's own Kip hides with the Kip switch; a bot keeps its face (mascot.css).
    this.toggleAttribute('data-own', this.spec.color === 'ink');
    const decorative = this.hasAttribute('decorative');
    if (decorative) { this.setAttribute('aria-hidden', 'true'); this.removeAttribute('role'); this.removeAttribute('aria-label'); }
    else {
      this.removeAttribute('aria-hidden'); this.setAttribute('role', 'img');
      // Set as an attribute value, never as markup: a bot's name is text.
      this.setAttribute('aria-label', `${this.getAttribute('label') || this._agent?.name || 'Kip'}, ${STATE_WORDS[state]}`);
    }
    clearTimeout(this._timer);
    if (state === 'success') {
      // Success plays once; the host may keep it with preventDefault().
      this._timer = setTimeout(() => {
        if (!this.isConnected || this.state !== 'success') return;
        const settled = new CustomEvent('mascot-settled', { bubbles: true, cancelable: true });
        if (this.dispatchEvent(settled)) this.setAttribute('state', 'idle');
      }, reducedMotion() ? 1200 : SUCCESS_MS);
    }
  }
}
if (hasDom && typeof customElements !== 'undefined' && !customElements.get('kairos-mascot')) customElements.define('kairos-mascot', KairosMascot);

// A live mascot node. label is the accessible name; pass decorative when a
// text status sits beside it (most places).
// `later`: it waits, at its size, for its drawNow() (a long chat's old replies, chatLazyBodies.js).
export function createMascot({ state = 'idle', size, spec, agent, label, decorative = true, finish, followPointer = false, frame, later = false } = {}) {
  const node = document.createElement('kairos-mascot');
  if (later && size) node._later = true;
  if (size) node.setAttribute('size', String(size));
  if (spec) node.setAttribute('spec', JSON.stringify(spec));
  if (label) node.setAttribute('label', label);
  if (finish) node.setAttribute('finish', finish);
  if (frame) node.setAttribute('frame', frame);
  if (followPointer) node.setAttribute('follow-pointer', '');
  if (decorative) node.setAttribute('decorative', '');
  node.setAttribute('state', state);
  if (agent) node.agent = agent;
  return node;
}

// The bot status words (botStatus.js) as mascot states.
export function stateForStatus(status) {
  return ({ needs_you: 'needs', working: 'thinking', teammate: 'idle', queued: 'idle', idle: 'idle', off: 'sleeping', error: 'error' })[status] || 'idle';
}
