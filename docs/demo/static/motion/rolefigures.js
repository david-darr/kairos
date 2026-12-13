// Role figures (character form `role`, David 2026-12-08): the 2.5D explainer genre's people, our own designs. A big round
// white head with a bold ink outline and a simple face (ink bean eyes with a catch light, ink brows, a small nose, an ink
// mouth, an optional moustache or beard, optional glasses), a short costume body that says the role at a glance, thin
// stick arms and legs in ink outline, round hands and a prop held in the hand. One soft flat shade on the costume at most;
// the face takes none, so a white head stays pure white. A robot keeps a rounded box head on the same stick body.
//
// It replaces flat people (flatpeople.js, retired 2026-12-08: no video draws that form any more). The same contract as
// rig.js drawCharacter / figureBox, which dispatch here by form, so scene.js, world.js, lip sync, poses and the sheet work
// unchanged: four views (front, three_quarter, side, back), five expressions, six mouth shapes, the poses of rig.js poseAt,
// seeded blinks (given in state.blink). Everything is a function of (spec, state): deterministic and DOM-free.
//
// The role presets (ROLES), costumes, headwear, hair, facial hair and props are code, mirrored in core/character_store.py
// (ROLE_PRESETS); scripts/test_role_figures.cjs checks the two tables match.

const TAU = Math.PI * 2;
export const INK = '#17141c';
const hex2 = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
const channels = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
export const shade = (c, k = .86) => '#' + channels(c).map(v => hex2(v * k)).join('');
export const mix = (a, b, k) => { const x = channels(a), y = channels(b); return '#' + x.map((v, i) => hex2(v * (1 - k) + y[i] * k)).join(''); };

// -- the catalogue (mirrored in core/character_store.py) ----------------------------------------------------------------

export const COSTUMES = ['shirt', 'royal', 'armour', 'gown', 'lab_coat', 'vest', 'overalls', 'tunic', 'chef', 'uniform', 'trench', 'suit',
  'cardigan', 'tee', 'robe', 'sailor', 'tool_belt', 'jersey', 'smock', 'robot'];
export const HEADWEAR = ['none', 'crown', 'laurel', 'helmet', 'hard_hat', 'straw_hat', 'chef_hat', 'pilot_cap', 'brim_hat', 'cap', 'beret',
  'sailor_cap', 'mortarboard', 'hood', 'headband', 'head_mirror', 'soft_cap'];
export const HAIR_STYLES = ['short', 'tuft', 'side', 'curly', 'long', 'bun', 'ponytail', 'none'];
export const FACIAL_HAIR = ['none', 'moustache', 'beard', 'goatee', 'long_beard'];
export const GLASSES = ['none', 'round', 'square'];
export const PROPS = ['none', 'magnifier', 'briefcase', 'flask', 'clipboard', 'phone', 'scroll', 'sword', 'spear', 'lantern', 'cup', 'wrench',
  'book', 'coin_bag', 'hammer', 'paintbrush', 'pitchfork', 'ladle', 'ball', 'staff', 'telescope', 'pointer', 'trophy'];
export const BUILDS = ['slim', 'average', 'broad', 'round'];
export const OUTFIT_COLOURS = ['skin', 'hair', 'top', 'detail', 'pants', 'shoes', 'eyes', 'hat'];
const BASE_COLOURS = { skin: '#ffffff', hair: '#3a2a22', top: '#4f9fd8', detail: '#f4f1e6', pants: '#34406b', shoes: '#3b3a46', eyes: '#1f1a24', hat: '#3b3a46' };
const role = (costume, headwear, hair_style, facial_hair, glasses, prop, colours, build = 'average') =>
  ({ costume, headwear, hair_style, facial_hair, glasses, prop, build, colours: { ...BASE_COLOURS, ...colours } });
// Every role: its costume, headwear, hair, facial hair, glasses, default prop, build and colours. Our own designs.
export const ROLES = {
  citizen: role('shirt', 'none', 'short', 'none', 'none', 'none', {}),
  ruler: role('royal', 'crown', 'short', 'beard', 'none', 'scroll', { hair: '#6b3f22', top: '#7a3fb0', detail: '#f2b233', pants: '#4a2a6e', shoes: '#3b2a1e', hat: '#f2b233' }, 'round'),
  guard: role('armour', 'helmet', 'short', 'moustache', 'none', 'spear', { hair: '#2a1b16', top: '#a9b4c2', detail: '#c8493f', pants: '#5b4636', shoes: '#3b2a1e', hat: '#a9b4c2' }, 'broad'),
  scholar: role('gown', 'mortarboard', 'side', 'none', 'round', 'book', { hair: '#8c8c94', top: '#2f3a57', detail: '#f4f1e6', pants: '#3d3d45', shoes: '#2a2833', hat: '#23283a' }),
  scientist: role('lab_coat', 'none', 'tuft', 'none', 'square', 'flask', { hair: '#c9a04e', top: '#f4f6f8', detail: '#7fc4e8', pants: '#3c4a6b', shoes: '#2a2833' }, 'slim'),
  worker: role('vest', 'hard_hat', 'short', 'none', 'none', 'wrench', { hair: '#2a1b16', top: '#d4e83a', detail: '#3f6fb0', pants: '#34406b', shoes: '#5b4636', hat: '#f4f6f8' }),
  farmer: role('overalls', 'straw_hat', 'short', 'none', 'none', 'pitchfork', { hair: '#a44a2a', top: '#3f6fb0', detail: '#e2574c', pants: '#3f6fb0', shoes: '#6b4a2e', hat: '#e6c46a' }),
  merchant: role('tunic', 'soft_cap', 'short', 'moustache', 'none', 'coin_bag', { hair: '#2a1b16', top: '#2f8f83', detail: '#f2b233', pants: '#7a5236', shoes: '#4a3322', hat: '#c8493f' }, 'round'),
  doctor: role('lab_coat', 'head_mirror', 'short', 'none', 'none', 'clipboard', { hair: '#1d1d24', top: '#f4f6f8', detail: '#4fb3bf', pants: '#4fb3bf', shoes: '#2a2833' }),
  chef: role('chef', 'chef_hat', 'short', 'moustache', 'none', 'ladle', { hair: '#2a1b16', top: '#f4f6f8', detail: '#e2574c', pants: '#3d3d45', shoes: '#2a2833', hat: '#f4f6f8' }, 'round'),
  pilot: role('uniform', 'pilot_cap', 'short', 'none', 'none', 'cup', { hair: '#6b3f22', top: '#23345c', detail: '#f2b233', pants: '#23345c', shoes: '#1d1d24', hat: '#23345c' }),
  detective: role('trench', 'brim_hat', 'short', 'none', 'none', 'magnifier', { hair: '#3a2a22', top: '#c9a777', detail: '#8d6a55', pants: '#5b4636', shoes: '#3b2a1e', hat: '#6b5646' }),
  office: role('suit', 'none', 'short', 'none', 'none', 'briefcase', { hair: '#2a1b16', top: '#3c4a6b', detail: '#e2574c', pants: '#3c4a6b', shoes: '#1d1d24' }, 'slim'),
  teacher: role('cardigan', 'none', 'bun', 'none', 'round', 'pointer', { hair: '#8d5a3b', top: '#d9588e', detail: '#f4f1e6', pants: '#3d3d45', shoes: '#5b4636' }),
  child: role('tee', 'cap', 'tuft', 'none', 'none', 'ball', { hair: '#6b3f22', top: '#f2b233', detail: '#e2574c', pants: '#3f8fd6', shoes: '#e2574c', hat: '#3f8fd6' }),
  elder: role('robe', 'laurel', 'side', 'long_beard', 'none', 'staff', { hair: '#d9d6de', top: '#f1ead8', detail: '#3f8fd6', pants: '#c9bfa5', shoes: '#8d6a55', hat: '#5fa757' }, 'slim'),
  sailor: role('sailor', 'sailor_cap', 'short', 'beard', 'none', 'telescope', { hair: '#2a1b16', top: '#f4f6f8', detail: '#23345c', pants: '#23345c', shoes: '#1d1d24', hat: '#f4f6f8' }),
  monk: role('robe', 'hood', 'none', 'none', 'none', 'lantern', { hair: '#3a2a22', top: '#b8743c', detail: '#6b4a2e', pants: '#9a5f30', shoes: '#6b4a2e', hat: '#a3652f' }),
  builder: role('tool_belt', 'hard_hat', 'short', 'beard', 'none', 'hammer', { hair: '#a44a2a', top: '#c8493f', detail: '#8d6a55', pants: '#34406b', shoes: '#6b4a2e', hat: '#f2b233' }, 'broad'),
  athlete: role('jersey', 'headband', 'short', 'none', 'none', 'trophy', { hair: '#1d1d24', top: '#4bae7c', detail: '#f4f6f8', pants: '#2f3a57', shoes: '#f4f6f8', hat: '#e2574c' }, 'slim'),
  artist: role('smock', 'beret', 'short', 'moustache', 'none', 'paintbrush', { hair: '#2a1b16', top: '#8fb8d8', detail: '#f4f1e6', pants: '#3d3d45', shoes: '#5b4636', hat: '#c8493f' }),
  robot: role('robot', 'none', 'none', 'none', 'none', 'phone', { skin: '#e9edf2', hair: '#7ff0d2', top: '#e9edf2', detail: '#7fc4e8', pants: '#5d6b80', shoes: '#f2a03d', eyes: '#1f2a3d', hat: '#5d6b80' }),
};
export const ROLE_NAMES = Object.keys(ROLES);

// Proportions as shares of the height (the head is the circle; headwear rides above it). A child is small-bodied with a
// bigger head; a robot's head is its box.
export function roleProportions(build = 'average', name = 'citizen') {
  const width = { slim: .29, average: .34, broad: .4, round: .44 }[build] ?? .34;
  if (name === 'child') return { head: .46, body_width: Math.round(width * .9 * 1e4) / 1e4, limb_length: .25, limb_width: .026, eye_size: .038 };
  if (name === 'robot') return { head: .38, body_width: width, limb_length: .28, limb_width: .026, eye_size: .036 };
  return { head: .4, body_width: width, limb_length: .29, limb_width: .025, eye_size: .034 };
}

// A complete role spec from a role name and any changes (the passers-by of a world beat, tests). core/character_store.py
// validates the same shape for stored characters.
export function roleSpec(name, changes = {}) {
  const preset = ROLES[name] || ROLES.citizen, build = changes.build || preset.build;
  const outfit = { ...preset.colours, costume: preset.costume, headwear: preset.headwear, hair_style: preset.hair_style,
    facial_hair: preset.facial_hair, glasses: preset.glasses, prop: preset.prop, ...(changes.outfit || {}) };
  return { name: changes.name || name[0].toUpperCase() + name.slice(1), family: changes.family || 'round', form: 'role', role: ROLES[name] ? name : 'citizen',
    build, accessory: 'none', outline: changes.outline ?? 12, outfit, proportions: roleProportions(build, name), palette: rolePalette(outfit) };
}
export function rolePalette(o) {
  return { body: o.top, body_shade: o.detail, head: o.skin, limb: o.pants, eye: o.eyes, mouth: '#481e1c', outline: INK, accent: o.shoes, cheek: mix(o.skin, '#e8505b', .3) };
}

// A retired flat person (flatpeople.js, form flat) as a role figure: its colours and hair carried over, its build kept.
// core/character_store.role_from_flat does the same for stored characters; the engine uses this for anything flat that
// still reaches a video, so no video ever draws the flat form.
const FLAT_HAIR = { short: 'short', messy: 'tuft', curly: 'curly', long: 'long', bun: 'bun', buzz: 'short', bald: 'none', afro: 'curly', ponytail: 'ponytail', spiky: 'tuft', bob: 'long' };
const FLAT_TOPS = { jacket: 'suit', sweater: 'cardigan', tee: 'tee', hoodie: 'shirt' };
export function roleFromFlat(spec) {
  const o = spec.outfit || {}, robot = spec.kind === 'robot', name = robot ? 'robot' : 'citizen', preset = ROLES[name];
  const outfit = robot
    ? { ...preset.colours, skin: o.shell, top: o.shell, detail: o.glow, pants: o.joints, shoes: o.feet, eyes: o.screen, hair: o.glow, hat: o.joints,
      costume: 'robot', headwear: 'none', hair_style: 'none', facial_hair: 'none', glasses: 'none', prop: 'none' }
    : { ...preset.colours, skin: o.skin, hair: o.hair, top: o.top, detail: o.detail, pants: o.pants, shoes: o.shoes, eyes: preset.colours.eyes, hat: o.hair,
      costume: FLAT_TOPS[o.top_style] || 'shirt', headwear: 'none', hair_style: FLAT_HAIR[o.hair_style] || 'short', facial_hair: 'none', glasses: 'none', prop: 'none' };
  for (const key of OUTFIT_COLOURS) if (!/^#[0-9a-f]{6}$/.test(outfit[key] || '')) outfit[key] = preset.colours[key];
  const build = BUILDS.includes(spec.build) ? spec.build : 'average';
  return { name: spec.name, family: spec.family || 'round', form: 'role', role: name, build, accessory: 'none', outline: Math.max(10, spec.outline || 0),
    outfit, proportions: roleProportions(build, name), palette: rolePalette(outfit), ...(spec.voice ? { voice: spec.voice } : {}) };
}

// -- geometry -------------------------------------------------------------------------------------------------------------

const NARROW = { front: 1, three_quarter: .84, side: .6, back: 1 };
// How far the face's features turn toward +x, as a share of the head's radius.
const TURN = { front: 0, three_quarter: .3, side: .58, back: 0 };
// The costumes that run past the hips, and to where (a share of the leg from the hip down).
const HEM = { royal: .86, robe: .86, gown: .62, lab_coat: .48, trench: .5, smock: .2 };

export function roleGeometry(spec, H, view = 'front') {
  const p = spec.proportions, robot = spec.role === 'robot', R = p.head * H / 2, headCY = -H + R, L = p.limb_length * H;
  const narrow = NARROW[view] ?? 1, footH = H * .036, hipY = -L, bodyTop = headCY + R * (robot ? .86 : .8);
  const bodyBottom = hipY + L * .07, bodyH = bodyBottom - bodyTop, bodyW = p.body_width * H * narrow, limbW = p.limb_width * H;
  const ankle = -footH * .7, hem = HEM[(spec.outfit || {}).costume] ?? 0;
  return { H, L, R, robot, headH: R * 2, headW: R * 2 * (robot ? 1.08 : 1), headCY, headTop: headCY - R, faceTop: headCY - R, faceH: R * 2, faceW: R * 2,
    bodyTop, bodyBottom, bodyH, bodyW, bodyCY: bodyTop + bodyH / 2, limbW, armW: limbW, legW: limbW * 1.12,
    shoulderY: bodyTop + bodyH * .2, shoulderX: bodyW * .5 - limbW * .9, hipX: bodyW * (view === 'side' ? .05 : .2), hipY, footH,
    hemY: hem ? hipY + (ankle - hipY) * hem : bodyBottom, armBone: bodyH * .56, legBone: (ankle - hipY) / 2,
    outline: (spec.outline || 0) / 1000 * H, eye: p.eye_size * H, hand: Math.max(limbW * 1.25, H * .026) };
}

// -- drawing helpers ------------------------------------------------------------------------------------------------------

// Fill a shape, an optional shade clipped inside it, then its ink line (`w` scales the line: inner lines are lighter).
function part(g, d, build, colour, shadeBuild, shadeColour, w = 1) {
  g.beginPath(); build(); g.fillStyle = colour; g.fill();
  if (shadeBuild) { g.save(); g.beginPath(); build(); g.clip(); g.beginPath(); shadeBuild(); g.fillStyle = shadeColour || shade(colour); g.fill(); g.restore(); }
  ink(g, d, build, w);
}
function ink(g, d, build, w = 1) {
  if (!(d.o > 0)) return;
  g.beginPath(); build(); g.lineWidth = d.o * w; g.strokeStyle = d.ol; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke();
}
// A line in ink (or a colour), at least a hairline when the figure has no outline.
function line(g, d, pts, w, colour = d.ol) {
  if (pts.length < 2) return;                      // the back view has no hairline to draw
  g.beginPath(); g.moveTo(...pts[0]); for (const q of pts.slice(1)) g.lineTo(...q);
  g.lineWidth = Math.max(.8, w); g.strokeStyle = colour; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke();
}
// A stick limb: an ink tube under a coloured one.
function tube(g, d, points, width, colour) {
  const trace = () => { g.beginPath(); g.moveTo(...points[0]); for (const q of points.slice(1)) g.lineTo(...q); };
  g.lineCap = 'round'; g.lineJoin = 'round';
  if (d.o > 0) { trace(); g.lineWidth = width + d.o * 2; g.strokeStyle = d.ol; g.stroke(); }
  trace(); g.lineWidth = width; g.strokeStyle = colour; g.stroke();
}
function chain(x, y, side, bone, [a1, a2]) {
  const ex = x + Math.sin(a1) * bone * side, ey = y + Math.cos(a1) * bone;
  const hx = ex + Math.sin(a1 + a2) * bone * side, hy = ey + Math.cos(a1 + a2) * bone;
  return { a: [x, y], b: [ex, ey], c: [hx, hy], dir: [Math.sin(a1 + a2) * side, Math.cos(a1 + a2)] };
}
const circle = (g, x, y, r) => () => g.arc(x, y, r, 0, TAU);
const ell = (g, x, y, rx, ry, rot = 0) => () => g.ellipse(x, y, rx, ry, rot, 0, TAU);
const rrect = (g, x, y, w, h, r) => () => g.roundRect(x, y, w, h, r);
const poly = (g, pts) => () => { g.moveTo(...pts[0]); for (const q of pts.slice(1)) g.lineTo(...q); g.closePath(); };

// -- legs and arms --------------------------------------------------------------------------------------------------------

function shoe(g, d, spec, geo, view, at, side) {
  const [x, y] = at, colour = spec.outfit.shoes, h = geo.footH * 1.15;
  if (view === 'side' || view === 'three_quarter') {
    const len = geo.legW * (view === 'side' ? 3.6 : 2.9), back = x - len * .3, top = Math.min(-h, y - geo.footH * .2);
    part(g, d, rrect(g, back, top, len, -top, [h * .5, h * .9, h * .2, h * .2]), colour, () => g.rect(back - 1, -h * .3, len + 2, h), shade(colour, .8));
    return;
  }
  const w = geo.legW * 2.5, cx = x + side * w * .1, top = Math.min(-h, y - geo.footH * .1);
  part(g, d, rrect(g, cx - w / 2, top, w, -top, [w * .45, w * .45, h * .2, h * .2]), colour, () => g.rect(cx - w, -h * .3, w * 2, h), shade(colour, .8));
}
function leg(g, d, spec, geo, view, x, side, angles, far) {
  const k = chain(x, geo.hipY, side, geo.legBone, angles), colour = far ? shade(spec.outfit.pants, .82) : spec.outfit.pants;
  tube(g, d, [k.a, k.b, k.c], geo.legW, colour);
  shoe(g, d, spec, geo, view, k.c, side);
}
// The kinds of hold: `grip` tools sit across the fist (their handle at right angles to the forearm), `pole` props stand
// upright through the fist, `hang` props hang below it, `held` ones are held upright beside it.
const GRIP = { magnifier: 'grip', sword: 'grip', wrench: 'grip', hammer: 'grip', paintbrush: 'grip', ladle: 'grip', telescope: 'grip', pointer: 'grip',
  spear: 'pole', staff: 'pole', pitchfork: 'pole', briefcase: 'hang', lantern: 'hang', coin_bag: 'hang',
  flask: 'held', cup: 'held', trophy: 'held', clipboard: 'held', phone: 'held', scroll: 'held', book: 'held', ball: 'held' };
// A low arm that holds a prop bends at the elbow to carry it: a tool comes up in front, a held thing to the chest.
function carry(angles, kind) {
  const [a1, a2] = angles;
  if (a1 > .7 || kind === 'hang') return angles;
  return [a1 + (kind === 'grip' ? .12 : 0), a2 + ({ grip: 1.05, pole: .55, held: 1.35 }[kind] ?? 0)];
}
function sleeveOf(spec) {
  const o = spec.outfit;
  return ['vest', 'overalls'].includes(o.costume) ? o.detail : o.costume === 'robot' ? o.pants : o.top;
}
function arm(g, d, spec, geo, view, x, side, angles, far, withProp) {
  const o = spec.outfit, kind = withProp ? GRIP[o.prop] : null, k = chain(x, geo.shoulderY, side, geo.armBone, kind ? carry(angles, kind) : angles);
  const sleeve = far ? shade(sleeveOf(spec), .82) : sleeveOf(spec), hand = far ? shade(o.skin, .9) : o.skin;
  tube(g, d, [k.a, k.b, k.c], geo.armW, sleeve);
  if (kind) prop(g, d, spec, geo, o.prop, k, side);
  part(g, d, circle(g, k.c[0], k.c[1], geo.hand), hand);
}

// -- props ----------------------------------------------------------------------------------------------------------------

const STEEL = '#dfe3ea', WOOD = '#8d5a3b', GOLD = '#f2b233', BRASS = '#c9a04e', PAPER = '#f7f1e1', GLASS = '#cfe9f7';
// A prop in the hand at the end of chain k. Its size follows the figure (u is about a hand's width).
function prop(g, d, spec, geo, kind, k, side) {
  const u = geo.H * .052, [hx, hy] = k.c, grip = GRIP[kind];
  g.save(); g.translate(hx, hy);
  if (grip === 'grip') {
    // The tool's axis is at right angles to the forearm, turned toward up: local -y runs along it.
    const [dx, dy] = k.dir, axis = side > 0 ? [dy, -dx] : [-dy, dx];
    g.rotate(Math.atan2(axis[1], axis[0]) + Math.PI / 2);
  }
  const p = (build, colour, w = .8) => part(g, d, build, colour, null, null, w), L = (pts, w, c) => line(g, d, pts, w, c);
  const lw = Math.max(1, d.o * .6);
  // A pole stands on the ground: its foot ends at the ground line (y 0), never below the feet.
  const foot = Math.max(u * 1.2, -hy - geo.H * .004);
  switch (kind) {
    case 'magnifier':
      p(rrect(g, -u * .16, -u * 1.05, u * .32, u * 1.75, u * .14), WOOD);
      p(circle(g, 0, -u * 1.75, u * .78), '#4a4957'); p(circle(g, 0, -u * 1.75, u * .58), GLASS);
      L([[-u * .25, -u * 2.0], [-u * .05, -u * 2.18]], lw * 1.4, '#ffffff'); break;
    case 'sword':
      p(poly(g, [[-u * .2, -u * .45], [u * .2, -u * .45], [u * .2, -u * 3.6], [0, -u * 4.1], [-u * .2, -u * 3.6]]), STEEL);
      L([[0, -u * .6], [0, -u * 3.6]], lw * .7, '#b9c0cc');
      p(rrect(g, -u * .75, -u * .52, u * 1.5, u * .26, u * .1), GOLD); p(rrect(g, -u * .13, -u * .3, u * .26, u * .8, u * .1), '#5b4636');
      p(circle(g, 0, u * .6, u * .19), GOLD); break;
    case 'wrench':
      p(rrect(g, -u * .17, -u * 1.2, u * .34, u * 2, u * .17), '#9aa3b0');
      p(() => { g.arc(0, -u * 1.5, u * .5, -Math.PI * .28, Math.PI * 1.28); g.lineTo(-u * .14, -u * 1.85); g.lineTo(-u * .14, -u * 1.45); g.lineTo(u * .14, -u * 1.45); g.lineTo(u * .14, -u * 1.85); g.closePath(); }, '#9aa3b0'); break;
    case 'hammer':
      p(rrect(g, -u * .14, -u * 1.7, u * .28, u * 2.3, u * .12), WOOD);
      p(rrect(g, -u * .75, -u * 2.1, u * 1.5, u * .55, u * .12), '#6b7280'); break;
    case 'paintbrush':
      p(rrect(g, -u * .1, -u * 1.5, u * .2, u * 2.2, u * .1), '#c8493f');
      p(rrect(g, -u * .15, -u * 1.9, u * .3, u * .45, u * .05), STEEL);
      p(() => { g.moveTo(-u * .15, -u * 1.9); g.quadraticCurveTo(-u * .2, -u * 2.4, 0, -u * 2.6); g.quadraticCurveTo(u * .2, -u * 2.4, u * .15, -u * 1.9); g.closePath(); }, '#3f8fd6'); break;
    case 'ladle':
      p(rrect(g, -u * .1, -u * 1.9, u * .2, u * 2.5, u * .1), '#9aa3b0');
      p(() => g.arc(0, -u * 2.2, u * .55, 0, Math.PI), '#9aa3b0'); break;
    case 'telescope':
      p(rrect(g, -u * .26, -u * 1.2, u * .52, u * 1.8, u * .08), '#7a5236');
      p(rrect(g, -u * .33, -u * 2.3, u * .66, u * 1.2, u * .08), BRASS);
      p(rrect(g, -u * .4, -u * 2.6, u * .8, u * .35, u * .08), BRASS); break;
    case 'pointer':
      p(rrect(g, -u * .08, -u * 3.3, u * .16, u * 3.7, u * .08), WOOD); p(circle(g, 0, -u * 3.3, u * .15), '#e2574c'); break;
    case 'spear':
      p(rrect(g, -u * .12, -u * 8.2, u * .24, u * 8.2 + foot, u * .1), WOOD);
      p(poly(g, [[0, -u * 9.6], [u * .38, -u * 8.5], [0, -u * 7.9], [-u * .38, -u * 8.5]]), STEEL);
      p(rrect(g, -u * .2, -u * 8, u * .4, u * .3, u * .1), '#c8493f'); break;
    case 'staff':
      p(() => { g.moveTo(-u * .13, foot); g.lineTo(-u * .13, -u * 7.4); g.quadraticCurveTo(-u * .1, -u * 8.6, u * .7, -u * 8.5); g.quadraticCurveTo(u * 1.2, -u * 8.2, u * .8, -u * 7.7);
        g.quadraticCurveTo(u * .5, -u * 7.9, u * .4, -u * 7.6); g.quadraticCurveTo(u * .7, -u * 8.1, u * .13, -u * 7.8); g.lineTo(u * .13, foot); g.closePath(); }, '#9a6a3c'); break;
    case 'pitchfork':
      p(rrect(g, -u * .12, -u * 6.6, u * .24, u * 6.6 + foot, u * .1), WOOD);
      p(rrect(g, -u * .7, -u * 6.85, u * 1.4, u * .28, u * .12), '#8a929e');
      for (const x of [-.6, 0, .6]) p(rrect(g, u * x - u * .08, -u * 8.3, u * .16, u * 1.6, u * .08), '#8a929e'); break;
    case 'briefcase':
      L([[-u * .3, u * .4], [-u * .3, 0], [u * .3, 0], [u * .3, u * .4]], lw * 1.8, '#3b2a1e');
      p(rrect(g, -u * 1.1, u * .35, u * 2.2, u * 1.5, u * .2), '#7a5236', 1);
      p(rrect(g, -u * .18, u * .55, u * .36, u * .22, u * .05), GOLD); break;
    case 'lantern':
      L([[0, 0], [0, u * .4]], lw * 1.6, '#3b3a46');
      p(poly(g, [[-u * .5, u * .65], [u * .5, u * .65], [u * .3, u * .4], [-u * .3, u * .4]]), '#3b3a46');
      p(rrect(g, -u * .45, u * .65, u * .9, u * 1.2, u * .15), '#ffe9a8');
      L([[0, u * .7], [0, u * 1.8]], lw, '#3b3a46');
      p(rrect(g, -u * .55, u * 1.82, u * 1.1, u * .25, u * .08), '#3b3a46'); break;
    case 'coin_bag':
      p(() => { g.moveTo(-u * .3, u * .25); g.quadraticCurveTo(-u * 1.1, u * .7, -u * .95, u * 1.45); g.quadraticCurveTo(-u * .8, u * 2.1, 0, u * 2.1);
        g.quadraticCurveTo(u * .8, u * 2.1, u * .95, u * 1.45); g.quadraticCurveTo(u * 1.1, u * .7, u * .3, u * .25); g.closePath(); }, '#c9a46a', 1);
      p(rrect(g, -u * .42, u * .12, u * .84, u * .24, u * .1), '#8d6a55');
      p(circle(g, 0, u * 1.35, u * .38), GOLD); break;
    case 'flask':
      p(poly(g, [[-u * .2, -u * .4], [u * .2, -u * .4], [u * .2, u * .35], [u * .75, u * 1.5], [-u * .75, u * 1.5], [-u * .2, u * .35]]), GLASS, 1);
      p(poly(g, [[-u * .46, u * .95], [u * .46, u * .95], [u * .72, u * 1.47], [-u * .72, u * 1.47]]), '#7bdc8c', .6);
      p(circle(g, u * .2, u * 1.15, u * .08), '#ffffff', .4); break;
    case 'cup':
      p(() => { g.arc(u * .25, 0, u * .32, -Math.PI / 2, Math.PI / 2); g.arc(u * .25, 0, u * .14, Math.PI / 2, -Math.PI / 2, true); g.closePath(); }, '#ffffff');
      p(rrect(g, u * .5, -u * .6, u * 1, u * 1.2, [u * .1, u * .1, u * .3, u * .3]), '#ffffff', 1);
      p(rrect(g, u * .62, -u * .2, u * .76, u * .3, u * .1), '#e2574c', .5); break;
    case 'trophy':
      p(rrect(g, -u * .65, u * .25, u * 1.3, u * .4, u * .08), '#6b4a2e');
      p(rrect(g, -u * .14, -u * .6, u * .28, u * .9, u * .06), GOLD);
      for (const s of [-1, 1]) p(() => g.arc(s * u * .62, -u * 1.45, u * .32, 0, TAU), GOLD);
      p(() => { g.moveTo(-u * .75, -u * 1.9); g.lineTo(u * .75, -u * 1.9); g.quadraticCurveTo(u * .7, -u * .7, 0, -u * .6); g.quadraticCurveTo(-u * .7, -u * .7, -u * .75, -u * 1.9); g.closePath(); }, GOLD); break;
    case 'clipboard':
      p(rrect(g, -u * .15, -u * 1.3, u * 1.5, u * 2, u * .12), '#a8783b', 1);
      p(rrect(g, 0, -u * 1.12, u * 1.2, u * 1.66, u * .05), PAPER, .5);
      for (let i = 0; i < 4; i++) L([[u * .15, -u * (.75 - i * .35)], [u * 1.05, -u * (.75 - i * .35)]], lw * .6, '#9aa3b0');
      p(rrect(g, u * .35, -u * 1.42, u * .5, u * .25, u * .06), STEEL, .6); break;
    case 'phone':
      p(rrect(g, -u * .38, -u * 1.45, u * .76, u * 1.5, u * .14), '#2b2d3a', 1);
      p(rrect(g, -u * .28, -u * 1.33, u * .56, u * 1.2, u * .06), '#7fc4e8', .4); break;
    case 'scroll':
      p(rrect(g, -u * .05, -u * .1, u * 1.5, u * 2.1, u * .04), '#f4e8c8', .8);
      for (let i = 0; i < 4; i++) L([[u * .2, u * (.35 + i * .38)], [u * 1.25, u * (.35 + i * .38)]], lw * .6, '#b8a27a');
      p(rrect(g, -u * .2, -u * .28, u * 1.8, u * .34, u * .17), '#e6d2a8');
      p(rrect(g, -u * .2, u * 1.88, u * 1.8, u * .34, u * .17), '#e6d2a8'); break;
    case 'book':
      p(rrect(g, -u * .2, -u * 1.0, u * 1.4, u * 1.8, u * .1), '#b8413c', 1);
      p(rrect(g, u * 1.08, -u * .92, u * .12, u * 1.64, u * .04), PAPER, .4);
      p(rrect(g, u * .25, -u * .6, u * .65, u * .35, u * .05), GOLD, .4); break;
    case 'ball':
      p(circle(g, u * .45, -u * .75, u * .85), '#f2b233', 1);
      L([[u * .45 - u * .85, -u * .75], [u * .45 + u * .85, -u * .75]], lw * .7);
      g.beginPath(); g.arc(u * .45, -u * .75, u * .55, -Math.PI * .4, Math.PI * .4); g.lineWidth = lw * .7; g.strokeStyle = d.ol; g.stroke(); break;
  }
  g.restore();
}

// -- costumes -------------------------------------------------------------------------------------------------------------

// The costume body: rounded shoulders, a little wider at the hem; long costumes run down over the legs.
function bodyPath(g, geo, view, flare = 1) {
  const w = geo.bodyW, top = geo.bodyTop, bot = geo.hemY, long = bot > geo.bodyBottom + 1;
  const tw = w * .84, bw = w * (long ? 1.12 : 1) * flare, r = tw * .4;
  return () => { g.moveTo(0, top); g.arcTo(tw / 2, top, bw / 2, bot, r); g.arcTo(bw / 2, bot, -bw / 2, bot, w * .1); g.arcTo(-bw / 2, bot, -tw / 2, top, w * .1); g.arcTo(-tw / 2, top, 0, top, r); g.closePath(); };
}
// The neck opening: a V from the collar, its width a share of the body.
function vNeck(g, d, geo, x, depth, width, colour) {
  const top = geo.bodyTop, w = geo.bodyW;
  part(g, d, poly(g, [[x - w * width, top + 1], [x + w * width, top + 1], [x, top + geo.bodyH * depth]]), colour, null, null, .6);
}
function buttons(g, d, x, y0, y1, n, r, colour) {
  for (let i = 0; i < n; i++) part(g, d, circle(g, x, y0 + (y1 - y0) * (n === 1 ? .5 : i / (n - 1)), r), colour, null, null, .4);
}
function band(g, d, geo, y, h, colour, w = 1) {
  g.save(); g.beginPath(); bodyPath(g, geo)(); g.clip();
  g.beginPath(); g.rect(-geo.bodyW, y, geo.bodyW * 2, h); g.fillStyle = colour; g.fill();
  if (d.o > 0) { g.lineWidth = d.o * .5 * w; g.strokeStyle = d.ol; g.beginPath(); g.moveTo(-geo.bodyW, y); g.lineTo(geo.bodyW, y); g.moveTo(-geo.bodyW, y + h); g.lineTo(geo.bodyW, y + h); g.stroke(); }
  g.restore();
}
// Behind the figure: a ruler's cape.
function costumeBehind(g, d, spec, geo, view) {
  if (spec.outfit.costume !== 'royal') return;
  const w = geo.bodyW * (view === 'side' ? 1.3 : 1.25), x = view === 'side' ? -geo.bodyW * .25 : view === 'three_quarter' ? -geo.bodyW * .12 : 0;
  part(g, d, () => { g.moveTo(x - w * .4, geo.bodyTop); g.lineTo(x + w * .4, geo.bodyTop); g.quadraticCurveTo(x + w * .62, geo.hipY, x + w * .6, -geo.footH * 1.2);
    g.lineTo(x - w * .6, -geo.footH * 1.2); g.quadraticCurveTo(x - w * .62, geo.hipY, x - w * .4, geo.bodyTop); g.closePath(); }, '#b8413c', null, null, 1);
}
function costume(g, d, spec, geo, view) {
  const o = spec.outfit, c = o.costume, w = geo.bodyW, top = geo.bodyTop, h = geo.bodyH, back = view === 'back', side = view === 'side';
  const fx = { front: 0, three_quarter: .14, side: .3, back: 0 }[view] * w, waist = top + h * .62, path = bodyPath(g, geo, view);
  const main = { vest: o.detail, overalls: o.detail }[c] || o.top;
  const shadeIt = () => g.rect(back ? -w : side ? -w * .7 : w * .26, top - 1, w * (side ? .32 : .5), geo.hemY - top + 2);
  if (c === 'armour') {
    // The tunic's skirt strips under the breastplate.
    for (let i = -2; i <= 2; i++) part(g, d, rrect(g, i * w * .19 - w * .1, waist + h * .2, w * .2, h * .42, w * .05), o.detail, null, null, .6);
  }
  if (c === 'robot') { robotBody(g, d, spec, geo, view); return; }
  part(g, d, path, main, shadeIt, shade(main, .88));
  const inner = (fn) => { g.save(); g.beginPath(); path(); g.clip(); fn(); g.restore(); };
  if (back) {
    if (['robe', 'tunic', 'trench', 'tool_belt'].includes(c)) band(g, d, geo, waist, h * .1, c === 'robe' ? o.detail : shade(main, .7));
    if (c === 'sailor') part(g, d, rrect(g, -w * .36, top, w * .72, h * .38, w * .04), o.detail, null, null, .6);
    if (c === 'royal') band(g, d, geo, waist, h * .09, o.detail);
    return;
  }
  const lean = side ? .5 : 1;
  switch (c) {
    case 'shirt':
      vNeck(g, d, geo, fx, .16, .1, shade(main, .78));
      part(g, d, poly(g, [[fx - w * .2 * lean, top + 1], [fx, top + h * .12], [fx - w * .06, top + h * .2]]), o.detail, null, null, .5);
      part(g, d, poly(g, [[fx + w * .2 * lean, top + 1], [fx, top + h * .12], [fx + w * .06, top + h * .2]]), o.detail, null, null, .5);
      buttons(g, d, fx, top + h * .28, waist + h * .2, 3, w * .025, o.detail);
      if (!side) part(g, d, rrect(g, fx + w * .14, top + h * .3, w * .16, h * .14, w * .02), shade(main, .9), null, null, .4);
      break;
    case 'royal':
      inner(() => { g.fillStyle = o.detail; g.fillRect(fx - w * .09, top, w * .18, geo.hemY - top); });
      line(g, d, [[fx - w * .09, top + h * .2], [fx - w * .09, geo.hemY]], d.o * .4); line(g, d, [[fx + w * .09, top + h * .2], [fx + w * .09, geo.hemY]], d.o * .4);
      band(g, d, geo, waist, h * .09, o.detail);
      part(g, d, rrect(g, fx - w * .44, top - h * .04, w * .88, h * .2, h * .1), '#f7f3e8', null, null, .7);
      g.fillStyle = INK; for (const k of [-.28, 0, .28]) { g.beginPath(); g.arc(fx + w * k, top + h * .07, w * .018, 0, TAU); g.fill(); }
      break;
    case 'armour':
      line(g, d, [[fx, top + h * .1], [fx, waist]], d.o * .45, shade(main, .65));
      inner(() => { g.fillStyle = shade(main, .78); g.beginPath(); g.arc(fx - w * .16, top + h * .32, w * .14, Math.PI, 0); g.arc(fx + w * .16, top + h * .32, w * .14, Math.PI, 0); g.fill(); });
      band(g, d, geo, waist, h * .1, '#6b4a2e'); part(g, d, rrect(g, fx - w * .06, waist, w * .12, h * .1, w * .02), GOLD, null, null, .4);
      for (const s of side ? [1] : [-1, 1]) part(g, d, ell(g, s * w * .4 + (side ? 0 : 0), top + h * .1, w * .2, h * .12), main, null, null, .8);
      break;
    case 'gown':
      inner(() => { g.fillStyle = o.detail; g.beginPath(); g.moveTo(fx - w * .16, top); g.lineTo(fx + w * .16, top); g.lineTo(fx + w * .08, geo.hemY); g.lineTo(fx - w * .08, geo.hemY); g.closePath(); g.fill(); });
      line(g, d, [[fx - w * .16, top], [fx - w * .08, geo.hemY]], d.o * .45); line(g, d, [[fx + w * .16, top], [fx + w * .08, geo.hemY]], d.o * .45);
      for (const s of [-1, 1]) part(g, d, poly(g, [[fx + s * w * .16, top], [fx + s * w * .3, top], [fx + s * w * .12, top + h * .45]]), shade(main, .7), null, null, .4);
      break;
    case 'lab_coat':
      vNeck(g, d, geo, fx, .34, .17, o.detail);
      for (const s of [-1, 1]) part(g, d, poly(g, [[fx + s * w * .17, top + 1], [fx + s * w * .3, top + h * .05], [fx + s * w * .06, top + h * .34]]), shade(main, .9), null, null, .5);
      line(g, d, [[fx, top + h * .34], [fx, geo.hemY]], d.o * .45);
      if (!side) { part(g, d, rrect(g, fx - w * .38, top + h * .4, w * .2, h * .16, w * .02), shade(main, .93), null, null, .4);
        line(g, d, [[fx - w * .33, top + h * .34], [fx - w * .33, top + h * .44]], d.o * .5, '#3f8fd6'); line(g, d, [[fx - w * .26, top + h * .35], [fx - w * .26, top + h * .44]], d.o * .5, '#e2574c'); }
      buttons(g, d, fx + w * .05, top + h * .5, geo.hemY - h * .15, 3, w * .025, shade(main, .75));
      break;
    case 'vest':
      inner(() => {
        g.fillStyle = o.top; g.beginPath(); g.moveTo(-w, top + h * .05); g.lineTo(fx - w * .1, top + h * .05); g.lineTo(fx - w * .05, geo.hemY + 2); g.lineTo(-w, geo.hemY + 2); g.closePath();
        g.moveTo(w, top + h * .05); g.lineTo(fx + w * .1, top + h * .05); g.lineTo(fx + w * .05, geo.hemY + 2); g.lineTo(w, geo.hemY + 2); g.closePath(); g.fill();
        g.fillStyle = '#e3e7ee'; g.fillRect(-w, top + h * .4, w * 2, h * .1); g.fillRect(-w, top + h * .66, w * 2, h * .1);
        g.fillStyle = o.detail; g.fillRect(fx - w * .09, top + h * .05, w * .18, h);
      });
      line(g, d, [[fx - w * .1, top + h * .05], [fx - w * .05, geo.hemY]], d.o * .45); line(g, d, [[fx + w * .1, top + h * .05], [fx + w * .05, geo.hemY]], d.o * .45);
      break;
    case 'overalls':
      part(g, d, rrect(g, fx - w * .3, top + h * .32, w * .6, geo.hemY - top - h * .32, [w * .06, w * .06, 0, 0]), o.top, null, null, .7);
      for (const s of side ? [1] : [-1, 1]) { line(g, d, [[fx + s * w * .2, top + h * .33], [fx + s * w * .3 * lean, top + 1]], w * .1, o.top);
        line(g, d, [[fx + s * w * .2, top + h * .33], [fx + s * w * .3 * lean, top + 1]], d.o * .3);
        part(g, d, circle(g, fx + s * w * .2, top + h * .37, w * .04), GOLD, null, null, .4); }
      if (!side) part(g, d, rrect(g, fx - w * .14, top + h * .45, w * .28, h * .16, w * .03), shade(o.top, .88), null, null, .4);
      break;
    case 'tunic':
      vNeck(g, d, geo, fx, .22, .1, shade(main, .72));
      band(g, d, geo, waist, h * .12, o.detail); part(g, d, rrect(g, fx - w * .07, waist - h * .01, w * .14, h * .14, w * .03), shade(o.detail, .8), null, null, .4);
      break;
    case 'chef':
      part(g, d, poly(g, [[fx - w * .22, top + 1], [fx + w * .22, top + 1], [fx, top + h * .16]]), o.detail, null, null, .6);
      for (const s of [-1, 1]) buttons(g, d, fx + s * w * .12 * lean, top + h * .3, waist + h * .2, 3, w * .03, shade(main, .7));
      break;
    case 'uniform':
      vNeck(g, d, geo, fx, .3, .13, '#f4f6f8');
      part(g, d, poly(g, [[fx - w * .035, top + h * .04], [fx + w * .035, top + h * .04], [fx + w * .05, top + h * .27], [fx, top + h * .33], [fx - w * .05, top + h * .27]]), o.detail, null, null, .4);
      if (!side) part(g, d, poly(g, [[fx + w * .14, top + h * .3], [fx + w * .36, top + h * .27], [fx + w * .3, top + h * .34], [fx + w * .18, top + h * .34]]), GOLD, null, null, .4);
      buttons(g, d, fx, top + h * .45, waist + h * .2, 3, w * .025, GOLD);
      break;
    case 'trench':
      for (const s of [-1, 1]) part(g, d, poly(g, [[fx + s * w * .04, top + 1], [fx + s * w * .38 * lean, top + h * .02], [fx + s * w * .26 * lean, top + h * .32], [fx + s * w * .04, top + h * .4]]), shade(main, .84), null, null, .6);
      band(g, d, geo, waist, h * .1, shade(main, .7)); part(g, d, rrect(g, fx - w * .06, waist - h * .01, w * .12, h * .12, w * .02), '#3b3a46', null, null, .4);
      for (const s of [-1, 1]) buttons(g, d, fx + s * w * .1 * lean, waist + h * .25, geo.hemY - h * .2, 2, w * .025, '#3b3a46');
      break;
    case 'suit':
      vNeck(g, d, geo, fx, .4, .14, '#f4f6f8');
      part(g, d, poly(g, [[fx - w * .035, top + h * .04], [fx + w * .035, top + h * .04], [fx + w * .055, top + h * .34], [fx, top + h * .42], [fx - w * .055, top + h * .34]]), o.detail, null, null, .4);
      for (const s of [-1, 1]) line(g, d, [[fx + s * w * .14, top + 1], [fx + s * w * .02, top + h * .42]], d.o * .45);
      buttons(g, d, fx + w * .02, top + h * .55, waist + h * .1, 2, w * .025, shade(main, .65));
      break;
    case 'cardigan':
      vNeck(g, d, geo, fx, .36, .13, o.detail);
      line(g, d, [[fx, top + h * .36], [fx, geo.hemY]], d.o * .45);
      buttons(g, d, fx + w * .05, top + h * .45, geo.hemY - h * .12, 3, w * .025, o.detail);
      if (!side) for (const s of [-1, 1]) part(g, d, rrect(g, fx + s * w * .26 - w * .09, waist, w * .18, h * .14, w * .02), shade(main, .88), null, null, .4);
      break;
    case 'tee':
      inner(() => { g.fillStyle = o.detail; g.fillRect(-w, top + h * .4, w * 2, h * .14); });
      g.save(); g.beginPath(); path(); g.clip(); g.beginPath(); g.ellipse(fx, top, w * .17, h * .08, 0, 0, Math.PI); g.lineWidth = Math.max(1, d.o * .5); g.strokeStyle = d.ol; g.stroke(); g.restore();
      break;
    case 'robe':
      vNeck(g, d, geo, fx, .2, .12, shade(main, .75));
      band(g, d, geo, waist, h * .09, o.detail);
      if (!side) for (const k of [-.18, .18]) line(g, d, [[fx + w * k, waist + h * .2], [fx + w * k * 1.4, geo.hemY - 2]], d.o * .35, shade(main, .7));
      break;
    case 'sailor':
      part(g, d, poly(g, [[fx - w * .3 * lean, top], [fx + w * .3 * lean, top], [fx, top + h * .38]]), o.detail, null, null, .6);
      line(g, d, [[fx - w * .22 * lean, top + h * .04], [fx, top + h * .3], [fx + w * .22 * lean, top + h * .04]], d.o * .4, '#f4f6f8');
      part(g, d, poly(g, [[fx - w * .08, top + h * .36], [fx + w * .08, top + h * .36], [fx + w * .04, top + h * .52], [fx - w * .04, top + h * .52]]), '#e2574c', null, null, .4);
      break;
    case 'tool_belt':
      vNeck(g, d, geo, fx, .14, .09, shade(main, .75));
      band(g, d, geo, waist + h * .08, h * .12, o.detail);
      if (!side) for (const s of [-1, 1]) part(g, d, rrect(g, fx + s * w * .3 - w * .09, waist + h * .12, w * .18, h * .2, w * .03), shade(o.detail, .85), null, null, .5);
      if (!side) part(g, d, rrect(g, fx + w * .3 - w * .015, waist - h * .05, w * .03, h * .2, w * .01), '#3b3a46', null, null, .3);
      break;
    case 'jersey':
      inner(() => { g.fillStyle = o.detail; g.fillRect(-w, top, w * .14, h * 2); g.fillRect(w * .36, top, w * .2, h * 2); g.fillRect(-w * .56, top, w * .2, h * 2); });
      if (!side) { part(g, d, circle(g, fx, top + h * .42, w * .16), o.detail, null, null, .5);
        g.fillStyle = main; g.font = `700 ${Math.round(w * .2)}px Arial, Helvetica, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(jerseyNumber(spec)), fx, top + h * .43); }
      break;
    case 'smock':
      part(g, d, rrect(g, fx - w * .2, top - h * .02, w * .4, h * .12, h * .06), o.detail, null, null, .6);
      [['#e2574c', -.2, .45], ['#3f8fd6', .14, .55], ['#f2b233', -.05, .75], ['#4bae7c', .25, .8]].forEach(([colour, x, y]) => part(g, d, ell(g, fx + w * x, top + h * y, w * .06, w * .045, x * 4), colour, null, null, .3));
      break;
  }
}
const jerseyNumber = spec => 1 + [...String(spec.name || '')].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 9973, 7) % 98;

function robotBody(g, d, spec, geo, view) {
  const o = spec.outfit, w = geo.bodyW, top = geo.bodyTop, h = geo.bodyH, fx = { front: 0, three_quarter: .12, side: .26, back: 0 }[view] * w;
  part(g, d, rrect(g, -w / 2, top, w, h, w * .16), o.top, () => g.rect(view === 'back' ? -w : view === 'side' ? -w * .5 : w * .26, top - 1, w * .5, h + 2), shade(o.top, .86));
  if (view === 'back') { for (let i = 0; i < 3; i++) part(g, d, rrect(g, -w * .2, top + h * (.25 + i * .16), w * .4, h * .07, h * .035), shade(o.top, .75), null, null, .3); return; }
  const pw = w * (view === 'side' ? .32 : .56), px = fx - pw / 2, py = top + h * .2, ph = h * .5;
  part(g, d, rrect(g, px, py, pw, ph, pw * .14), o.detail, null, null, .6);
  for (let i = 0; i < 3; i++) part(g, d, circle(g, px + pw * (.25 + i * .25), py + ph * .3, pw * .07), ['#e2574c', '#f2b233', '#4bae7c'][i], null, null, .3);
  part(g, d, rrect(g, px + pw * .2, py + ph * .6, pw * .6, ph * .14, ph * .07), shade(o.detail, .7), null, null, .3);
}

// -- the head -------------------------------------------------------------------------------------------------------------

// The head's outline region for the hair: everything above a hairline, per style and view.
function hairline(view, R, cy, style) {
  const f = TURN[view] * R;
  if (view === 'back') return [[-R * 2, cy + R * .42], [R * 2, cy + R * .42]];
  if (view === 'side') return style === 'long' || style === 'ponytail' || style === 'bun'
    ? [[-R * 2, cy + R * .55], [-R * .2, cy + R * .3], [R * .15, cy - R * .32], [R * .7, cy - R * .6], [R * 2, cy - R * .62]]
    : [[-R * 2, cy + R * .3], [-R * .45, cy + R * .15], [R * .12, cy - R * .38], [R * .7, cy - R * .62], [R * 2, cy - R * .66]];
  const drop = view === 'three_quarter' ? .12 : 0;
  return [[-R * 2, cy + R * (.05 + drop)], [-R * .96, cy + R * (.05 + drop)], [-R * .78 + f * .6, cy - R * .38], [f * .6, cy - R * .64], [R * .78 + f * .6, cy - R * .4], [R * .96, cy - R * .02], [R * 2, cy - R * .02]];
}
function hairRegion(g, pts, R, cy) {
  g.moveTo(-R * 2, cy - R * 3); g.lineTo(R * 2, cy - R * 3);
  for (const q of [...pts].reverse()) g.lineTo(...q);
  g.closePath();
}
function hairBehind(g, d, spec, geo, view) {
  const o = spec.outfit, R = geo.R, cy = geo.headCY, s = o.hair_style, colour = o.hair;
  if (s === 'long') {
    if (view === 'side') part(g, d, rrect(g, -R * 1.05, cy - R * .4, R * 1.05, R * 1.75, [R * .4, R * .1, R * .3, R * .3]), colour);
    else part(g, d, rrect(g, -R * 1.08, cy - R * .4, R * 2.16, R * 1.75, [R, R, R * .3, R * .3]), colour);
  } else if (s === 'ponytail' && view !== 'front') {
    const x = view === 'back' ? 0 : -R * .95;
    part(g, d, ell(g, x, cy + R * .55, R * .26, R * .62, view === 'side' ? .3 : 0), colour);
  }
}
function hairFront(g, d, spec, geo, view) {
  const o = spec.outfit, R = geo.R, cy = geo.headCY, s = o.hair_style, colour = o.hair;
  if (s === 'none') return;
  if (s === 'side') {
    // Hair only around the sides and back, under a bald crown.
    const pts = view === 'side' ? [[-R * 1.1, cy - R * .25], [R * .1, cy - R * .25], [R * .1, cy + R * .3], [-R * 1.1, cy + R * .55]]
      : view === 'back' ? [[-R * 1.1, cy - R * .2], [R * 1.1, cy - R * .2], [R * 1.1, cy + R * .5], [-R * 1.1, cy + R * .5]] : null;
    const tufts = pts ? [pts] : (view === 'three_quarter' ? [-1] : [-1, 1]).map(sd => [[sd * R * 1.12, cy - R * .32], [sd * R * .62, cy - R * .32], [sd * R * .7, cy + R * .2], [sd * R * 1.12, cy + R * .25]]);
    for (const t of tufts) {
      g.save(); g.beginPath(); g.arc(0, cy, R * 1.1, 0, TAU); g.clip();
      part(g, d, () => { g.moveTo(...t[0]); g.lineTo(...t[1]); g.quadraticCurveTo(t[2][0] - (t[0][0] < 0 ? -R * .2 : R * .2), (t[1][1] + t[2][1]) / 2, ...t[2]); g.lineTo(...t[3]); g.closePath(); }, colour, null, null, .7);
      g.restore();
    }
    return;
  }
  const pts = hairline(view, R, cy, s), outer = R * 1.07;
  g.save(); g.beginPath(); hairRegion(g, pts, R, cy); g.clip();
  g.beginPath(); g.arc(0, cy, outer, 0, TAU); g.fillStyle = colour; g.fill();
  if (s === 'curly') {
    g.beginPath();
    for (let i = 0; i < 11; i++) { const a = Math.PI * (1.0 + i * .1); g.moveTo(Math.cos(a) * outer + R * .2, cy + Math.sin(a) * outer); g.arc(Math.cos(a) * outer, cy + Math.sin(a) * outer, R * .2, 0, TAU); }
    g.fill(); if (d.o > 0) { g.lineWidth = d.o; g.strokeStyle = d.ol; g.stroke(); }
  }
  if (d.o > 0) { g.beginPath(); g.arc(0, cy, outer, 0, TAU); g.lineWidth = d.o; g.strokeStyle = d.ol; g.stroke(); }
  g.restore();
  // The hairline itself, inside the hair's outer edge.
  g.save(); g.beginPath(); g.arc(0, cy, outer, 0, TAU); g.clip();
  line(g, d, pts.slice(1, -1), d.o * .7);
  g.restore();
  if (s === 'tuft') {
    const x0 = view === 'side' ? -R * .1 : TURN[view] * R * .5;
    for (const [dx, rise, lean] of [[-.3, .28, -.25], [0, .38, 0], [.28, .3, .3]]) {
      part(g, d, poly(g, [[x0 + R * (dx - .16), cy - R * .9], [x0 + R * (dx + lean * .5), cy - R * (1 + rise)], [x0 + R * (dx + .16), cy - R * .9]]), colour);
    }
    g.save(); g.beginPath(); g.arc(0, cy, outer * .995, 0, TAU); g.fillStyle = colour; g.clip(); g.fillRect(-R, cy - R * 1.2, R * 2, R * .4); g.restore();
  } else if (s === 'bun') {
    const x = view === 'side' ? -R * .62 : view === 'three_quarter' ? -R * .3 : 0, y = view === 'side' ? cy - R * .78 : cy - R * 1.08;
    part(g, d, circle(g, x, y, R * .3), colour);
  } else if (s === 'ponytail' && view === 'front') {
    for (const sd of [-1, 1]) part(g, d, ell(g, sd * R * 1.02, cy + R * .25, R * .1, R * .3), colour, null, null, .7);
  }
}
// Ears show only from the front, where they stand off the head's edge (drawn behind it). Turned, an ear lands inside the
// plain round head, where it reads as a third eye or a sweat drop (seen in the world sample, 2026-12-08), so it is left out.
function ears(g, d, geo, view, skin) {
  const R = geo.R, cy = geo.headCY + R * .08;
  if (view === 'front') for (const s of [-1, 1]) part(g, d, ell(g, s * R * .97, cy, R * .17, R * .23), skin);
}
function eyes(g, d, spec, geo, view, expression, blink) {
  const R = geo.R, f = TURN[view] * R, y = geo.headCY - R * .02, r = geo.eye * (expression === 'surprised' ? 1.22 : 1);
  const list = view === 'side' ? [[R * .5, .82]] : view === 'three_quarter' ? [[f - R * .27, .74], [f + R * .3, 1]] : [[-R * .34, 1], [R * .34, 1]];
  const look = expression === 'thinking' ? [r * .3, -r * .35] : [0, 0], colour = spec.outfit.eyes, open = Math.max(0, Math.min(1, 1 - (blink || 0)));
  for (const [x, k] of list) {
    g.fillStyle = colour; g.strokeStyle = colour; g.lineCap = 'round';
    if (expression === 'happy') { g.beginPath(); g.arc(x, y + r * .5, r * .78 * k, Math.PI * 1.15, Math.PI * 1.85); g.lineWidth = r * .5; g.stroke(); }
    else if (open < .2) { g.beginPath(); g.moveTo(x - r * .6 * k, y); g.lineTo(x + r * .6 * k, y); g.lineWidth = r * .42; g.stroke(); }
    else {
      g.beginPath(); g.ellipse(x + look[0], y + look[1], r * .56 * k, r * .9 * open, 0, 0, TAU); g.fill();
      if (open > .6) { g.beginPath(); g.arc(x + look[0] + r * .2 * k, y + look[1] - r * .34, r * .2 * k, 0, TAU); g.fillStyle = '#ffffff'; g.fill(); }
    }
    // Bold ink brows carry every expression.
    const by = y - r * 1.75, bw = r * .9 * k, inner = view === 'side' ? 1 : x < f ? 1 : -1;
    g.strokeStyle = INK; g.lineWidth = Math.max(1.2, r * .4); g.lineCap = 'round'; g.beginPath();
    if (expression === 'surprised') g.arc(x, by + r * .1, bw, Math.PI * 1.2, Math.PI * 1.8);
    else if (expression === 'worried') { g.moveTo(x - bw * inner, by + r * .3); g.lineTo(x + bw * .8 * inner, by - r * .45); }
    else if (expression === 'thinking' && x === list.at(-1)[0]) { g.moveTo(x - bw, by + r * .15); g.lineTo(x + bw, by - r * .45); }
    else if (expression === 'happy') g.arc(x, by + r * .9, bw, Math.PI * 1.25, Math.PI * 1.75);
    else { g.moveTo(x - bw, by + r * .05); g.lineTo(x + bw, by - r * .05); }
    g.stroke();
  }
  return list;
}
function glasses(g, d, spec, geo, view, list) {
  const style = spec.outfit.glasses;
  if (style === 'none' || view === 'back') return;
  const r = geo.eye * 1.25, y = geo.headCY - geo.R * .02, lw = Math.max(1.2, d.o * .7 || geo.eye * .25);
  g.strokeStyle = INK; g.lineWidth = lw;
  for (const [x, k] of list) {
    g.beginPath();
    if (style === 'round') g.ellipse(x, y, r * k, r, 0, 0, TAU); else g.roundRect(x - r * k, y - r * .82, r * 2 * k, r * 1.64, r * .3);
    g.stroke();
  }
  g.beginPath();
  if (list.length === 2) { g.moveTo(list[0][0] + r * list[0][1], y); g.lineTo(list[1][0] - r, y); }
  const back = list[0][0] - r * list[0][1];
  g.moveTo(back, y); g.lineTo(view === 'front' ? -geo.R * .95 : view === 'side' ? -geo.R * .1 : -geo.R * .5, y - r * .2);
  if (view === 'front') { g.moveTo(list[1][0] + r, y); g.lineTo(geo.R * .95, y - r * .2); }
  g.stroke();
}
function nose(g, d, geo, view, skin) {
  const R = geo.R, cy = geo.headCY, lw = Math.max(1, d.o * .55 || geo.eye * .25);
  if (view === 'side') {
    // A small bump on the profile: filled over the head's line, then its own outer edge in ink.
    g.beginPath(); g.arc(R * .97, cy + R * .2, R * .12, 0, TAU); g.fillStyle = skin; g.fill();
    if (d.o > 0) { g.beginPath(); g.arc(R * .97, cy + R * .2, R * .12, -Math.PI * .55, Math.PI * .55); g.lineWidth = d.o; g.strokeStyle = d.ol; g.stroke(); }
    return;
  }
  const x = TURN[view] * R + (view === 'three_quarter' ? R * .1 : 0);
  g.beginPath(); g.arc(x, cy + R * .16, R * .07, Math.PI * .1, Math.PI * .95); g.lineWidth = lw; g.strokeStyle = INK; g.lineCap = 'round'; g.stroke();
}
function mouth(g, d, spec, geo, view, shape, expression) {
  const R = geo.R, s = view === 'side' ? .58 : view === 'three_quarter' ? .86 : 1, w = R * .38;
  const x = view === 'side' ? R * .66 : TURN[view] * R + (view === 'three_quarter' ? R * .06 : 0), y = geo.headCY + R * .42;
  const c = INK, tongue = '#e8737a', lw = Math.max(1.3, R * .045);
  g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = c; g.fillStyle = c; g.beginPath();
  const teeth = (yy, hh) => { g.save(); g.clip(); g.beginPath(); g.rect(x - w * s, yy, w * 2 * s, hh); g.fillStyle = '#ffffff'; g.fill(); g.restore(); };
  const tongueAt = (yy, rx, ry) => { g.save(); g.clip(); g.beginPath(); g.ellipse(x, yy, rx * s, ry, 0, 0, TAU); g.fillStyle = tongue; g.fill(); g.restore(); };
  if (shape === 'rest') {
    g.lineWidth = lw;
    if (expression === 'happy') { g.moveTo(x - w * .55 * s, y - w * .1); g.quadraticCurveTo(x, y + w * .75, x + w * .55 * s, y - w * .1); g.closePath(); g.fill(); tongueAt(y + w * .4, w * .26, w * .14); teeth(y - w * .2, w * .17); }
    else if (expression === 'worried') { g.moveTo(x - w * .35 * s, y + w * .12); g.quadraticCurveTo(x, y - w * .14, x + w * .35 * s, y + w * .12); g.stroke(); }
    else if (expression === 'surprised') { g.ellipse(x, y + w * .1, w * .16 * s, w * .22, 0, 0, TAU); g.fill(); }
    else if (expression === 'thinking') { g.moveTo(x - w * .25 * s, y + w * .05); g.lineTo(x + w * .3 * s, y - w * .06); g.stroke(); }
    else { g.moveTo(x - w * .36 * s, y); g.quadraticCurveTo(x, y + w * .28, x + w * .36 * s, y); g.stroke(); }
    return;
  }
  if (shape === 'A') { g.ellipse(x, y + w * .15, w * .34 * s, w * .36, 0, 0, TAU); g.fill(); tongueAt(y + w * .42, w * .22, w * .14); }
  else if (shape === 'E') { g.roundRect(x - w * .45 * s, y - w * .04, w * .9 * s, w * .32, w * .14); g.fill(); teeth(y - w * .04, w * .12); }
  else if (shape === 'O') { g.ellipse(x, y + w * .1, w * .2 * s, w * .26, 0, 0, TAU); g.fill(); }
  else if (shape === 'MBP') { g.moveTo(x - w * .3 * s, y + w * .06); g.lineTo(x + w * .3 * s, y + w * .06); g.lineWidth = lw * 1.4; g.stroke(); }
  else if (shape === 'FV') { g.roundRect(x - w * .32 * s, y, w * .64 * s, w * .2, w * .07); g.fill(); teeth(y, w * .09); }
}
function facialHair(g, d, spec, geo, view, before) {
  const o = spec.outfit, style = o.facial_hair, R = geo.R, cy = geo.headCY, colour = o.hair;
  if (style === 'none' || view === 'back') return;
  const f = view === 'side' ? R * .5 : TURN[view] * R + (view === 'three_quarter' ? R * .06 : 0), s = view === 'side' ? .55 : view === 'three_quarter' ? .85 : 1;
  if (before && (style === 'beard' || style === 'long_beard')) {
    // Under the mouth: the beard round the jaw, from ear to ear (one side in profile).
    const long = style === 'long_beard', bottom = cy + R * (long ? 2.05 : 1.2);
    // Its top edge rises to sideburns at the ears and dips under the moustache, so the cheeks stay clear and the eyes read.
    g.save(); g.beginPath(); g.moveTo(-R * 2, cy - R * .4); g.quadraticCurveTo(f, cy + R * 1.04, R * 2, cy - R * .4); g.lineTo(R * 2, cy + R * 3); g.lineTo(-R * 2, cy + R * 3); g.closePath(); g.clip();
    part(g, d, () => {
      if (view === 'side') { g.moveTo(-R * .3, cy + R * .1); g.lineTo(R * .95, cy + R * .3); g.quadraticCurveTo(R * .95, bottom - R * .2, R * .3, bottom); g.quadraticCurveTo(-R * .2, bottom - R * .5, -R * .3, cy + R * .1); }
      else { const l = view === 'three_quarter' ? -R * .7 : -R * 1.02, rr = view === 'three_quarter' ? R * 1.02 : R * 1.02, mid = (l + rr) / 2 + (view === 'three_quarter' ? R * .12 : 0);
        g.moveTo(l, cy + R * .05); g.lineTo(rr, cy + R * .05); g.quadraticCurveTo(rr, bottom - R * .55, mid, bottom); g.quadraticCurveTo(l, bottom - R * .55, l, cy + R * .05); }
      g.closePath(); }, colour);
    g.restore();
    // The mouth opening is cut back to skin so the mouth reads on the beard.
    part(g, d, ell(g, f, cy + R * .46, R * .26 * s, R * .17), spec.outfit.skin, null, null, .5);
  }
  if (!before && style === 'goatee') part(g, d, poly(g, [[f - R * .14 * s, cy + R * .66], [f + R * .14 * s, cy + R * .66], [f, cy + R * .98]]), colour, null, null, .8);
  if (!before && (style === 'moustache' || style === 'beard' || style === 'long_beard')) {
    const y = cy + R * .32;
    for (const sd of view === 'side' ? [1] : [-1, 1]) part(g, d, () => {
      g.moveTo(f, y); g.quadraticCurveTo(f + sd * R * .22 * s, y - R * .1, f + sd * R * .36 * s, y + R * .02); g.quadraticCurveTo(f + sd * R * .22 * s, y + R * .12, f, y + R * .06); g.closePath(); }, colour, null, null, .7);
  }
}

// -- headwear -------------------------------------------------------------------------------------------------------------

function headwearBehind(g, d, spec, geo, view) {
  const R = geo.R, cy = geo.headCY, hat = spec.outfit.hat;
  if (spec.outfit.headwear !== 'hood') return;
  const x = view === 'side' ? -R * .25 : view === 'three_quarter' ? -R * .1 : 0;
  part(g, d, () => { g.arc(x, cy - R * .05, R * 1.28, Math.PI * .92, Math.PI * 2.08); g.lineTo(x + R * 1.2, cy + R * 1.05); g.lineTo(x - R * 1.2, cy + R * 1.05); g.closePath(); }, hat, null, null, 1);
}
function headwear(g, d, spec, geo, view) {
  const o = spec.outfit, kind = o.headwear, R = geo.R, cy = geo.headCY, top = cy - R, hat = o.hat, side = view === 'side', back = view === 'back';
  const fwd = side ? 1 : view === 'three_quarter' ? .45 : 0, x0 = side ? -R * .06 : 0;
  const dome = (r, y, colour) => part(g, d, () => { g.arc(x0, y, r, Math.PI, TAU); g.closePath(); }, colour);
  switch (kind) {
    case 'crown': {
      const y0 = top + R * .38, y1 = top + R * .1, w = R * (side ? .62 : .7);
      part(g, d, poly(g, [[x0 - w, y0], [x0 + w, y0], [x0 + w, y1 - R * .2], [x0 + w * .55, y1], [x0 + w * .28, y1 - R * .38], [x0, y1 - R * .02], [x0 - w * .28, y1 - R * .38], [x0 - w * .55, y1], [x0 - w, y1 - R * .2]]), hat);
      if (!back) for (const k of side ? [.4] : [-.5, 0, .5]) part(g, d, circle(g, x0 + w * k, (y0 + y1) / 2 + R * .04, R * .07), k ? '#3f8fd6' : '#e2574c', null, null, .5);
      break;
    }
    case 'laurel':
      for (const sd of side ? [1] : [-1, 1]) for (let i = 0; i < 5; i++) {
        const a = Math.PI * (sd > 0 ? 1.62 + i * .1 : 1.38 - i * .1), lx = Math.cos(a) * R * 1.0 + (side ? -R * .2 : 0), ly = cy - R * .25 + Math.sin(a) * R * .75;
        part(g, d, ell(g, lx, ly, R * .17, R * .08, a + Math.PI / 2 * sd), i % 2 ? hat : shade(hat, .85), null, null, .6);
      }
      break;
    case 'helmet':
      part(g, d, () => { g.ellipse(x0, top + R * .02, R * .12 + (side ? R * .5 : 0), R * .42, 0, Math.PI, TAU); g.closePath(); }, o.detail, null, null, .9);
      dome(R * 1.09, cy - R * .12, hat);
      part(g, d, rrect(g, x0 - R * 1.18 + fwd * R * .1, cy - R * .2, R * 2.36, R * .18, R * .09), shade(hat, .85));
      if (!back && !side) line(g, d, [[x0, cy - R * .2], [x0, cy + R * .2]], R * .1, shade(hat, .85));
      break;
    case 'hard_hat':
      dome(R * 1.06, cy - R * .18, hat);
      if (!back) line(g, d, [[x0 + fwd * R * .3, cy - R * 1.22], [x0 + fwd * R * .3, cy - R * .2]], Math.max(1, d.o * .5));
      part(g, d, ell(g, x0 + fwd * R * .3, cy - R * .2, R * (side ? 1.4 : 1.28), R * .13), shade(hat, .9));
      break;
    case 'straw_hat':
      part(g, d, ell(g, x0, cy - R * .48, R * 1.78, R * (side ? .16 : .3)), hat);
      part(g, d, () => { g.moveTo(x0 - R * .62, cy - R * .48); g.lineTo(x0 - R * .58, top - R * .25); g.quadraticCurveTo(x0, top - R * .42, x0 + R * .58, top - R * .25); g.lineTo(x0 + R * .62, cy - R * .48); g.closePath(); }, hat);
      part(g, d, rrect(g, x0 - R * .62, cy - R * .74, R * 1.24, R * .2, R * .04), o.detail, null, null, .6);
      break;
    case 'chef_hat':
      for (const [dx, dy, r] of [[-.42, -.62, .38], [.42, -.62, .38], [0, -.85, .44]]) part(g, d, circle(g, x0 + R * dx, top + R * dy, R * r), hat);
      part(g, d, rrect(g, x0 - R * .7, top - R * .45, R * 1.4, R * .72, R * .12), hat, null, null, .7);
      break;
    case 'pilot_cap':
      part(g, d, poly(g, [[x0 - R * .82, top + R * .32], [x0 + R * .82, top + R * .32], [x0 + R * .98, top - R * .2], [x0 - R * .98, top - R * .2]]), hat);
      part(g, d, rrect(g, x0 - R * .84, top + R * .18, R * 1.68, R * .16, R * .05), '#1d1d24', null, null, .5);
      if (!back) part(g, d, side ? () => { g.moveTo(R * .5, top + R * .3); g.quadraticCurveTo(R * 1.2, top + R * .3, R * 1.3, top + R * .45); g.lineTo(R * .5, top + R * .42); g.closePath(); }
        : ell(g, fwd * R * .3, top + R * .36, R * .66, R * .13), '#1d1d24');
      if (!back && !side) part(g, d, circle(g, fwd * R * .3, top + R * .02, R * .12), GOLD, null, null, .5);
      break;
    case 'brim_hat':
      part(g, d, ell(g, x0 + fwd * R * .12, top + R * .32, R * 1.38, R * (side ? .12 : .2)), hat);
      part(g, d, () => { g.moveTo(x0 - R * .7, top + R * .32); g.lineTo(x0 - R * .62, top - R * .35); g.lineTo(x0, top - R * .22); g.lineTo(x0 + R * .62, top - R * .35); g.lineTo(x0 + R * .7, top + R * .32); g.closePath(); }, hat);
      part(g, d, rrect(g, x0 - R * .7, top + R * .08, R * 1.4, R * .18, R * .03), shade(hat, .62), null, null, .5);
      break;
    case 'cap':
      dome(R * 1.04, cy - R * .2, hat);
      if (!back) part(g, d, side ? () => { g.moveTo(R * .6, cy - R * .32); g.quadraticCurveTo(R * 1.5, cy - R * .3, R * 1.6, cy - R * .14); g.lineTo(R * .6, cy - R * .16); g.closePath(); }
        : ell(g, fwd * R * .35, cy - R * .22, R * .78, R * .16), shade(hat, .8));
      part(g, d, circle(g, x0, cy - R * 1.24, R * .08), shade(hat, .8), null, null, .5);
      break;
    case 'beret':
      part(g, d, ell(g, x0 + R * .15, top + R * .12, R * 1.08, R * .36, -.12), hat);
      part(g, d, rrect(g, x0 + R * .05, top - R * .38, R * .07, R * .18, R * .03), hat, null, null, .5);
      break;
    case 'sailor_cap':
      part(g, d, () => { g.moveTo(x0 - R * .7, top + R * .3); g.quadraticCurveTo(x0 - R * .72, top - R * .32, x0, top - R * .34); g.quadraticCurveTo(x0 + R * .72, top - R * .32, x0 + R * .7, top + R * .3); g.closePath(); }, hat);
      part(g, d, rrect(g, x0 - R * .82, top + R * .15, R * 1.64, R * .24, R * .1), hat, null, null, .8);
      line(g, d, [[x0 - R * .7, top + R * .02], [x0 + R * .7, top + R * .02]], R * .06, o.detail);
      break;
    case 'mortarboard':
      dome(R * 1.03, cy - R * .25, hat);
      part(g, d, side ? rrect(g, -R * 1.05, top - R * .22, R * 2.1, R * .14, R * .04) : poly(g, [[x0 - R * 1.2, top - R * .1], [x0, top - R * .32], [x0 + R * 1.2, top - R * .1], [x0, top + R * .1]]), hat);
      line(g, d, [[x0, top - R * .1], [x0 + R * .9, top - R * .05], [x0 + R * .95, top + R * .45]], Math.max(1, R * .05), GOLD);
      part(g, d, rrect(g, x0 + R * .88, top + R * .4, R * .14, R * .22, R * .04), GOLD, null, null, .4);
      break;
    case 'hood':
      if (!back) {
        g.save(); g.beginPath(); g.arc(x0, cy - R * .05, R * 1.3, 0, TAU); g.arc(x0 + fwd * R * .25, cy + R * .08, R * 1.02, 0, TAU, true); g.clip('evenodd');
        part(g, d, () => { g.arc(x0, cy - R * .05, R * 1.29, Math.PI * .9, Math.PI * 2.1); g.closePath(); }, hat);
        g.restore();
      } else part(g, d, () => { g.arc(0, cy - R * .05, R * 1.28, 0, TAU); }, hat);
      break;
    case 'headband':
      g.save(); g.beginPath(); g.arc(0, cy, R * 1.03, 0, TAU); g.clip();
      part(g, d, rrect(g, -R * 1.2, cy - R * .62, R * 2.4, R * .2, 0), hat, null, null, .8);
      g.restore();
      if (!side && !back) part(g, d, ell(g, -R * 1.02, cy - R * .48, R * .1, R * .18, .5), hat, null, null, .6);
      break;
    case 'head_mirror':
      g.save(); g.beginPath(); g.arc(0, cy, R * 1.03, 0, TAU); g.clip();
      line(g, d, [[-R * 1.1, cy - R * .62], [R * 1.1, cy - R * .62]], R * .1, '#3b3a46');
      g.restore();
      if (!back) { const mx = side ? R * .55 : TURN[view] * R - R * .2; part(g, d, circle(g, mx, cy - R * .72, R * .24), STEEL); part(g, d, circle(g, mx, cy - R * .72, R * .08), '#3b3a46', null, null, .4); }
      break;
    case 'soft_cap':
      part(g, d, () => { g.moveTo(x0 - R * .95, cy - R * .4); g.quadraticCurveTo(x0 - R * 1.0, top - R * .5, x0 + R * .35, top - R * .35); g.quadraticCurveTo(x0 + R * 1.35, top - R * .2, x0 + R * .95, cy - R * .4); g.closePath(); }, hat);
      part(g, d, rrect(g, x0 - R * 1.0, cy - R * .52, R * 2.0, R * .2, R * .1), o.detail, null, null, .7);
      break;
  }
}

function robotHead(g, d, spec, geo, view, state) {
  const o = spec.outfit, R = geo.R, cy = geo.headCY, w = R * 2.1 * (view === 'side' ? .82 : view === 'three_quarter' ? .94 : 1), h = R * 1.9, side = view === 'side';
  const f = TURN[view] * R * .8;
  // The antenna and the ear bolts, then the shell.
  const ax = side ? -R * .2 : view === 'three_quarter' ? -R * .08 : 0;
  line(g, d, [[ax, cy - h * .45], [ax, cy - h * .78]], Math.max(1.5, geo.limbW * .8 + (d.o || 0) * 2)); line(g, d, [[ax, cy - h * .45], [ax, cy - h * .78]], geo.limbW * .8, o.pants);
  part(g, d, circle(g, ax, cy - h * .8, R * .14), o.hair);
  for (const x of side ? [-R * .15] : view === 'three_quarter' ? [-w * .5] : [-w * .5, w * .5]) part(g, d, rrect(g, x - R * .12, cy - R * .25, R * .24, R * .5, R * .08), o.pants);
  part(g, d, rrect(g, -w / 2, cy - h / 2, w, h, R * .45), o.skin, () => g.rect(view === 'back' ? -w : side ? -w * .5 : w * .3, cy - h, w * .4, h * 2), shade(o.skin, .9));
  if (side) part(g, d, rrect(g, -R * .27, cy - R * .25, R * .24, R * .5, R * .08), o.pants);
  if (view === 'back') { for (let i = 0; i < 3; i++) part(g, d, rrect(g, -w * .25, cy - h * .2 + i * h * .15, w * .5, h * .06, h * .03), shade(o.skin, .78), null, null, .3); return; }
  // The face screen with two eyes and a grille mouth that opens with speech.
  const sw = w * (side ? .5 : .78), sx = f - sw / 2 + (side ? R * .32 : 0), sy = cy - h * .3, sh = h * .62;
  part(g, d, rrect(g, sx, sy, sw, sh, sh * .3), o.eyes, null, null, .7);
  const expression = state.expression || 'neutral', open = Math.max(0, Math.min(1, 1 - (state.blink || 0))), r = geo.eye * (expression === 'surprised' ? 1.2 : 1);
  const cx = sx + sw / 2, ey = sy + sh * .4, list = side ? [cx + sw * .15] : view === 'three_quarter' ? [cx - sw * .2, cx + sw * .24] : [cx - sw * .24, cx + sw * .24];
  g.fillStyle = o.detail; g.strokeStyle = o.detail; g.lineCap = 'round';
  for (const x of list) {
    g.beginPath();
    if (expression === 'happy') { g.arc(x, ey + r * .5, r * .8, Math.PI * 1.15, Math.PI * 1.85); g.lineWidth = r * .45; g.stroke(); continue; }
    if (open < .2) { g.moveTo(x - r * .7, ey); g.lineTo(x + r * .7, ey); g.lineWidth = r * .4; g.stroke(); continue; }
    g.ellipse(x, ey + (expression === 'thinking' ? -r * .3 : 0), r * .7, r * .7 * open, 0, 0, TAU); g.fill();
    if (expression === 'worried') { const inner = x < cx ? 1 : -1; g.beginPath(); g.moveTo(x - r * inner, ey - r * 1.3); g.lineTo(x + r * .6 * inner, ey - r * 1.8); g.lineWidth = r * .35; g.stroke(); }
  }
  const shape = state.mouth && state.mouth !== 'rest' ? state.mouth : 'rest', gap = { rest: .25, A: 1, E: .7, O: .85, MBP: .1, FV: .45 }[shape] ?? .25;
  const mx = side ? cx + sw * .1 : cx, my = sy + sh * .76, mw = sw * (side ? .28 : .2), smile = shape === 'rest' && expression === 'happy' ? r * .5 : 0;
  for (let i = 0; i < 5; i++) { const edge = i === 0 || i === 4, bh = mw * (.2 + gap * .5) * (edge ? .7 : 1);
    g.beginPath(); g.roundRect(mx - mw + i * mw * .5 - mw * .08, my - bh / 2 - (edge ? smile : 0), mw * .16, bh, mw * .08); g.fill(); }
}

function head(g, d, spec, geo, view, state) {
  const o = spec.outfit, R = geo.R, cy = geo.headCY;
  if (geo.robot) { robotHead(g, d, spec, geo, view, state); headwear(g, d, spec, geo, view); return; }
  headwearBehind(g, d, spec, geo, view);
  hairBehind(g, d, spec, geo, view);
  ears(g, d, geo, view, o.skin);
  part(g, d, circle(g, 0, cy, R), o.skin);
  if (view === 'side') nose(g, d, geo, view, o.skin);
  if (view !== 'back') {
    const expression = state.expression || 'neutral';
    if (expression === 'happy') { g.fillStyle = spec.palette.cheek; for (const x of view === 'side' ? [R * .4] : view === 'three_quarter' ? [TURN[view] * R + R * .42, TURN[view] * R - R * .42] : [-R * .55, R * .55]) { g.beginPath(); g.ellipse(x, cy + R * .3, R * .14, R * .08, 0, 0, TAU); g.fill(); } }
    facialHair(g, d, spec, geo, view, true);
    const list = eyes(g, d, spec, geo, view, expression, state.blink || 0);
    if (view !== 'side') nose(g, d, geo, view, o.skin);
    mouth(g, d, spec, geo, view, state.mouth && state.mouth !== 'rest' ? state.mouth : 'rest', expression);
    facialHair(g, d, spec, geo, view, false);
    glasses(g, d, spec, geo, view, list);
  }
  hairFront(g, d, spec, geo, view);
  headwear(g, d, spec, geo, view);
}

// -- the figure -----------------------------------------------------------------------------------------------------------

// Draws one role figure with its feet at (x, y), `H` pixels tall (to the top of the head); state as rig.js drawCharacter.
export function drawRole(g, spec, x, y, H, state) {
  const view = state.view || 'front', pose = state.pose, facing = state.facing === 'left' ? -1 : 1;
  const geo = roleGeometry(spec, H, view), d = { o: geo.outline, ol: (spec.palette && spec.palette.outline) || INK };
  g.save();
  g.translate(x, y - pose.lift * H);
  g.scale(pose.sx * (view === 'front' || view === 'back' ? 1 : facing), pose.sy);
  g.rotate(pose.lean);
  const turned = view === 'side' || view === 'three_quarter', hasProp = spec.outfit.prop && spec.outfit.prop !== 'none';
  costumeBehind(g, d, spec, geo, view);
  if (turned) arm(g, d, spec, geo, view, -geo.shoulderX * (view === 'side' ? .15 : .66), -1, pose.arm[0], true, false);
  leg(g, d, spec, geo, view, -geo.hipX, -1, pose.leg[0], view === 'side');
  leg(g, d, spec, geo, view, geo.hipX, 1, pose.leg[1], false);
  costume(g, d, spec, geo, view);
  if (!turned) arm(g, d, spec, geo, view, -geo.shoulderX, -1, pose.arm[0], false, false);
  arm(g, d, spec, geo, view, geo.shoulderX * (view === 'side' ? .15 : 1), 1, pose.arm[1], false, hasProp);
  // The head turns about the neck: tilt and nod.
  g.save(); g.translate(0, geo.bodyTop); g.rotate(pose.tilt); g.translate(0, -geo.bodyTop + pose.nod * H);
  head(g, d, spec, geo, view, state);
  g.restore();
  g.restore();
  return roleBox(spec, x, y, H, state);
}

// The frame boxes, as rig.js figureBox: the figure (with room for raised arms, headwear and a long prop), its height, the
// body's centre and size, and the outline width.
export function roleBox(spec, x, y, H, state) {
  const view = state.view || 'front', pose = state.pose, geo = roleGeometry(spec, H, view);
  const sx = pose.sx, sy = pose.sy, foot = y - pose.lift * H, tall = 1.16, top = foot - H * sy * tall;
  const width = (Math.max(geo.bodyW, geo.headW) + geo.armBone * 2.6) * sx;
  return { x: x - width / 2, y: top, w: width, h: H * sy * tall + geo.limbW, height: H * sy,
    body: { cx: x, cy: foot + geo.bodyCY * sy, w: geo.bodyW * sx, h: geo.bodyH * sy }, outline: geo.outline };
}
