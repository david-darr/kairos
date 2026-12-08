// Flat people (character form `flat`, 2026-11-14): a modern flat-vector explainer look for people and robots, drawn in
// code from the character's spec (core/character_store.py: kind, build, outfit, the palette derived from it). DOM-free.
//
// The same contract as rig.js drawCharacter / figureBox (rig.js dispatches here by form, so scene.js, lip sync, poses and
// the sheet work unchanged): four views (front, three_quarter, side, back), five expressions, six mouth shapes, the poses
// of rig.js poseAt (two-bone arms and legs, squash and stretch, lift, lean, head tilt and nod) and seeded blinks.
// Everything is a function of (spec, state), so a frame is deterministic.
//
// The look: solid fills, one flat darker shade shape per part (hood and under-arm shade, pant crease, a robot's shell
// side), crisp edges, no gradient, and no outline unless the spec asks for one (outline 0 by default). People have a
// rounded torso in a hoodie, tee, jacket or sweater, a skin face with dot eyes, a few bold hair shapes, mitten hands
// with a thumb and sneakers with a sole stripe; a robot has a rounded-box head with a dark visor showing glowing eyes and
// mouth, ear discs, an antenna ball, a belly plate, thin jointed arms and chunky feet. Our own designs throughout.

const TAU = Math.PI * 2;

const hex2 = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
const channels = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
// The one flat darker shade of a colour (core/character_store.shade: each channel times k).
// A world beat's ink look (world.js inkSpec) names one `pure` colour that takes no shade: a white face stays pure white.
let pure = null;
export const shade = (c, k = .8) => c === pure ? c : '#' + channels(c).map(v => hex2(v * k)).join('');
export const mix = (a, b, k) => { const x = channels(a), y = channels(b); return '#' + x.map((v, i) => hex2(v * (1 - k) + y[i] * k)).join(''); };
const light = c => { const [r, g, b] = channels(c); return (r * .299 + g * .587 + b * .114) / 255; };

// A flat character's shape (Reference Video Styles unit 3; core/character_store.FLAT_SHAPE_CHOICES): each field's first
// choice is how the kit drew before shapes existed, so a spec without `shape` draws exactly as it always did. Head size
// and limb thickness are already in the spec's proportions.
const SHAPE_DEFAULTS = {
  person: { head_shape: 'pill', eye_style: 'dot', nose_style: 'dot', mouth_style: 'curve', top_cut: 'regular', bottom_style: 'pants', hand_style: 'mitten' },
  robot: { head_shape: 'box', eye_style: 'pill', mouth_style: 'glow', antenna: 'ball', body_shape: 'rounded', hand_style: 'mitten' },
};
export const shapeOf = spec => ({ ...SHAPE_DEFAULTS[spec.kind === 'robot' ? 'robot' : 'person'], ...(spec.shape || {}) });
// A robot's joint discs and hands grow with the square root of its limb thickness, so a thick limb does not balloon them.
const jointScale = spec => 1 / Math.sqrt((spec.shape || {}).limb_thickness || 1);
// A person's face width for its head shape, as a share of the head height.
const FACE_WIDTH = { pill: .74, round: .84, oval: .64, square: .76 };

// The figure's geometry in pixels for a height H, feet at (0, 0), y up negative. core/character_checks.flat_body places
// the body from the same numbers.
export function flatGeometry(spec, H, view = 'front') {
  const p = spec.proportions, robot = spec.kind === 'robot', L = p.limb_length * H, headH = p.head * H;
  const narrow = { front: 1, three_quarter: .86, side: .6, back: 1 }[view] ?? 1;
  const turn = { front: 1, three_quarter: .95, side: .9, back: 1 }[view] ?? 1;
  const bodyTop = -H + headH * (robot ? 1.06 : 1.04), bodyBottom = -L * (robot ? .96 : .9);
  const bodyH = bodyBottom - bodyTop, bodyW = p.body_width * H * narrow, limbW = p.limb_width * H;
  const footH = H * (robot ? .075 : .056), hipY = bodyBottom - bodyH * .08, ankle = -footH * .78;
  // A person's head: hair adds volume above the face (headH includes it); the face is a rounded pill.
  const faceH = headH * .86, faceW = headH * (FACE_WIDTH[shapeOf(spec).head_shape] ?? .74) * turn, faceTop = -H + headH * .12;
  const headW = robot ? headH * 1.22 * turn : faceW;
  return { H, L, robot, headH, headW, faceH, faceW, faceTop, headTop: -H, headCY: robot ? -H + headH / 2 : faceTop + faceH / 2,
    bodyTop, bodyBottom, bodyH, bodyW, bodyCY: bodyTop + bodyH / 2, limbW,
    armW: robot ? limbW : limbW * 1.18, legW: robot ? limbW * 1.1 : limbW * 1.5,
    shoulderY: bodyTop + bodyH * (robot ? .2 : .12), shoulderX: bodyW * .5 - limbW * (robot ? .1 : .62),
    hipX: bodyW * (view === 'side' ? .04 : robot ? .24 : .23), hipY, footH,
    armBone: bodyH * (robot ? .5 : .47), legBone: (ankle - hipY) / 2,
    outline: (spec.outline || 0) / 1000 * H, eye: p.eye_size * H };
}

// -- drawing helpers ------------------------------------------------------------------------------------------------

// Fill a path, then its one shade shape clipped inside it, then the outline (only when the spec has one).
function part(g, d, build, colour, shadeBuild, shadeColour) {
  g.beginPath(); build(); g.fillStyle = colour; g.fill();
  if (shadeBuild) {
    g.save(); g.beginPath(); build(); g.clip();
    g.beginPath(); shadeBuild(); g.fillStyle = shadeColour || shade(colour); g.fill(); g.restore();
  }
  if (d.o > 0) { g.beginPath(); build(); g.lineWidth = d.o; g.strokeStyle = d.ol; g.lineJoin = 'round'; g.stroke(); }
}

function blob(g, d, build, colour) { part(g, d, build, colour); }

// A round-capped tube along a polyline (an arm or a leg), with its outline under it when there is one.
function tube(g, d, points, width, colour, cap = 'round') {
  g.lineCap = cap; g.lineJoin = 'round';
  const trace = () => { g.beginPath(); g.moveTo(...points[0]); for (const q of points.slice(1)) g.lineTo(...q); };
  if (d.o > 0) { trace(); g.lineWidth = width + d.o * 2; g.strokeStyle = d.ol; g.stroke(); }
  trace(); g.lineWidth = width; g.strokeStyle = colour; g.stroke();
}

// A two-bone chain from (x, y): angles from straight down, mirrored by side (-1 left, 1 right). Returns the joints.
function chain(x, y, side, bone, [a1, a2]) {
  const ex = x + Math.sin(a1) * bone * side, ey = y + Math.cos(a1) * bone;
  const hx = ex + Math.sin(a1 + a2) * bone * side, hy = ey + Math.cos(a1 + a2) * bone;
  return { a: [x, y], b: [ex, ey], c: [hx, hy], dir: [Math.sin(a1 + a2) * side, Math.cos(a1 + a2)] };
}

// A mitten hand with a thumb at the end of an arm, pointing along the forearm; the thumb on the side toward the body.
function mitten(g, d, at, dir, side, size, colour, style = 'mitten') {
  const ang = Math.atan2(dir[1], dir[0]), n = [-dir[1] * side, dir[0] * side];
  const [x, y] = at, len = size * 1.2, wid = size * .92;
  const cx = x + dir[0] * len * .32, cy = y + dir[1] * len * .32;
  if (style === 'round') {
    // A ball hand, no thumb.
    part(g, d, () => g.arc(cx, cy, size * .5, 0, TAU), colour, () => g.arc(cx - n[0] * size * .22, cy - n[1] * size * .22, size * .4, 0, TAU), shade(colour, .88));
    return;
  }
  if (style === 'claw') {
    // A robot's two-pronged gripper.
    for (const s of [-1, 1]) {
      const bx = x + n[0] * wid * .28 * s, by = y + n[1] * wid * .28 * s;
      tube(g, d, [[bx, by], [bx + dir[0] * len * .7 - n[0] * wid * .1 * s, by + dir[1] * len * .7 - n[1] * wid * .1 * s]], size * .26, colour);
    }
    blob(g, d, () => g.arc(x, y, size * .36, 0, TAU), shade(colour, .9));
    return;
  }
  // The thumb first, so the palm sits over its root.
  blob(g, d, () => g.ellipse(cx + n[0] * wid * .46 - dir[0] * len * .06, cy + n[1] * wid * .46 - dir[1] * len * .06, len * .3, wid * .2,
    ang - side * .7, 0, TAU), colour);
  part(g, d, () => g.ellipse(cx, cy, len * .5, wid * .5, ang, 0, TAU), colour,
    () => g.ellipse(cx - n[0] * wid * .38, cy - n[1] * wid * .38, len * .6, wid * .3, ang, 0, TAU), shade(colour, .88));
}

// A rounded torso: shoulders `w` wide at `top`, hips `wb` wide at `bot`.
function torsoShape(g, w, wb, top, bot, r = .32, rb = .08) {
  g.moveTo(0, top);
  g.arcTo(w / 2, top, wb / 2, bot, w * r); g.arcTo(wb / 2, bot, -wb / 2, bot, w * rb);
  g.arcTo(-wb / 2, bot, -w / 2, top, w * rb); g.arcTo(-w / 2, top, 0, top, w * r); g.closePath();
}

// -- legs and feet ----------------------------------------------------------------------------------------------------

function shoe(g, d, spec, geo, view, at, side) {
  const o = spec.outfit, [x, y] = at, robot = geo.robot;
  const colour = robot ? o.feet : o.shoes, boot = !robot && o.shoe_style === 'boots';
  const sole = robot ? shade(o.feet, .72) : light(colour) > .62 ? shade(colour, .74) : mix(colour, '#ffffff', .82);
  const fh = geo.footH, ground = 0;
  if (view === 'side' || view === 'three_quarter') {
    // Toe forward (+x): a rounded sneaker or a chunky robot foot.
    const len = robot ? geo.bodyW * (view === 'side' ? 1.05 : .62) : geo.legW * (view === 'side' ? 2.5 : 2);
    const back = x - len * .32, h = boot ? fh * 1.7 : fh * (robot ? 1.1 : 1);
    const top = Math.min(ground - h, y - fh * .2);
    const build = () => g.roundRect(back, top, len, ground - top, [h * .5, h * .9, fh * .22, fh * .22]);
    part(g, d, build, colour, () => g.rect(back - 1, ground - fh * .32, len + 2, fh * .4), sole);
    if (!robot && !boot) { g.fillStyle = shade(colour, .82); for (let i = 0; i < 2; i++) { g.beginPath(); g.arc(x + len * (.12 + i * .14) - len * .1, top + h * .34, fh * .09, 0, TAU); g.fill(); } }
    return;
  }
  // Front or back: the shoe seen end on, a rounded arch with its sole stripe.
  const w = robot ? geo.bodyW * .4 : geo.legW * 1.62, h = boot ? fh * 1.8 : fh * (robot ? 1.15 : 1.1);
  const cx = x + side * w * .08, top = Math.min(ground - h, y - fh * .1);
  const build = () => g.roundRect(cx - w / 2, top, w, ground - top, [w * .48, w * .48, fh * .2, fh * .2]);
  part(g, d, build, colour, () => g.rect(cx - w / 2 - 1, ground - fh * .32, w + 2, fh * .4), sole);
  if (!robot && !boot && view === 'front') { g.fillStyle = shade(colour, .84); g.beginPath(); g.ellipse(cx, top + h * .3, w * .16, fh * .1, 0, 0, TAU); g.fill(); }
}

function leg(g, d, spec, geo, view, x, side, angles, far) {
  const k = chain(x, geo.hipY, side, geo.legBone, angles), o = spec.outfit, bottom = geo.robot ? 'pants' : shapeOf(spec).bottom_style;
  const colour = geo.robot ? o.joints : o.pants, tone = far ? shade(colour, .86) : colour;
  if (bottom !== 'pants') {
    // Bare legs below shorts or a skirt (the skirt itself is drawn over both legs by drawFlat).
    const skin = far ? shade(o.skin, .88) : o.skin;
    tube(g, d, [k.a, k.b, k.c], geo.legW * .78, skin, 'butt');
    if (bottom === 'shorts') {
      const knee = [k.a[0] + (k.b[0] - k.a[0]) * .62, k.a[1] + (k.b[1] - k.a[1]) * .62];
      tube(g, d, [[k.a[0], k.a[1] - geo.legW * .2], knee], geo.legW * 1.12, tone, 'butt');
    }
    shoe(g, d, spec, geo, view, k.c, side);
    return;
  }
  tube(g, d, [k.a, k.b, k.c], geo.legW, tone, geo.robot ? 'round' : 'butt');
  if (!geo.robot && !far && view !== 'back') {
    // The pant crease: a narrow shade strip down the inner side of the leg.
    const off = geo.legW * .3 * -side * (view === 'side' ? -1 : 1);
    g.lineCap = 'round'; g.beginPath(); g.moveTo(k.a[0] + off, k.a[1] + geo.legW * .4); g.lineTo(k.b[0] + off, k.b[1]); g.lineTo(k.c[0] + off, k.c[1] - geo.legW * .2);
    g.lineWidth = geo.legW * .3; g.strokeStyle = shade(colour); g.stroke();
  }
  if (geo.robot) blob(g, d, () => g.arc(k.b[0], k.b[1], geo.legW * .95 * jointScale(spec), 0, TAU), shade(o.shell, .92));
  shoe(g, d, spec, geo, view, k.c, side);
}

// -- arms -------------------------------------------------------------------------------------------------------------

function arm(g, d, spec, geo, view, x, side, angles, far) {
  const k = chain(x, geo.shoulderY, side, geo.armBone, angles), o = spec.outfit;
  if (geo.robot) {
    // A thicker or thinner limb keeps its shoulder, elbow and hand near their original size (1 at the default thickness).
    const j = jointScale(spec);
    tube(g, d, [k.a, k.b, k.c], geo.armW, far ? shade(o.joints, .86) : o.joints);
    blob(g, d, () => g.arc(k.a[0], k.a[1], geo.armW * 1.7 * j, 0, TAU), far ? shade(o.shell) : shade(o.shell, .92));
    blob(g, d, () => g.arc(k.b[0], k.b[1], geo.armW * 1.05 * j, 0, TAU), far ? shade(o.shell) : o.shell);
    mitten(g, d, k.c, k.dir, side, geo.armW * 2.6 * j, far ? shade(o.shell) : o.shell, shapeOf(spec).hand_style);
    return;
  }
  const sleeve = far ? shade(o.top) : o.top, skin = far ? shade(o.skin, .88) : o.skin;
  if (o.top_style === 'tee') {
    // A short sleeve over the upper arm, a bare forearm.
    tube(g, d, [k.a, k.b, k.c], geo.armW * .82, skin);
    const mid = [k.a[0] + (k.b[0] - k.a[0]) * .72, k.a[1] + (k.b[1] - k.a[1]) * .72];
    tube(g, d, [k.a, mid], geo.armW * 1.22, sleeve, 'butt');
    g.beginPath(); g.arc(k.a[0], k.a[1], geo.armW * .61, 0, TAU); g.fillStyle = sleeve; g.fill();
  } else {
    tube(g, d, [k.a, k.b, k.c], geo.armW, sleeve);
    // The under-arm shade along the inner side, then the cuff.
    if (!far && view !== 'back') {
      const off = geo.armW * .28 * -side;
      g.lineCap = 'round'; g.beginPath(); g.moveTo(k.a[0] + off, k.a[1] + geo.armW * .5); g.lineTo(k.b[0] + off, k.b[1]); g.lineTo(k.c[0] + off * .6, k.c[1]);
      g.lineWidth = geo.armW * .32; g.strokeStyle = shade(o.top); g.stroke();
    }
    const cuff = o.top_style === 'sweater' ? (far ? shade(o.detail) : o.detail) : shade(sleeve, .88);
    const back = geo.armW * .5;
    tube(g, d, [[k.c[0] - k.dir[0] * back, k.c[1] - k.dir[1] * back], [k.c[0] - k.dir[0] * back * .1, k.c[1] - k.dir[1] * back * .1]], geo.armW * 1.04, cuff, 'butt');
  }
  mitten(g, d, k.c, k.dir, side, geo.armW * 1.05, skin, shapeOf(spec).hand_style);
}

// A skirt over both legs, from the hips to above the knees, in the pants colour with one shade fold.
function skirt(g, d, spec, geo, view) {
  const o = spec.outfit, w = geo.bodyW * (view === 'side' ? .62 : .9), top = geo.bodyBottom - geo.bodyH * .12, len = geo.legBone * 1.05;
  const x = view === 'side' ? geo.bodyW * .04 : 0;
  part(g, d, () => { g.moveTo(x - w * .42, top); g.lineTo(x + w * .42, top); g.lineTo(x + w * .62, top + len); g.lineTo(x - w * .62, top + len); g.closePath(); },
    o.pants, () => g.rect(x + w * .14, top - 1, w, len + 2), shade(o.pants));
}

// -- torso -----------------------------------------------------------------------------------------------------------

const CUTS = { regular: [.93, .32, .08], boxy: [1, .14, .06], fitted: [.8, .4, .12] };

function personTorso(g, d, spec, geo, view) {
  const [taper, r, rb] = CUTS[shapeOf(spec).top_cut] || CUTS.regular;
  const o = spec.outfit, w = geo.bodyW, wb = w * taper, top = geo.bodyTop, bot = geo.bodyBottom, h = geo.bodyH;
  const torsoPath = (g_, w_, wb_, top_, bot_) => torsoShape(g_, w_, wb_, top_, bot_, r, rb);
  const style = o.top_style, dark = shade(o.top), back = view === 'back', side = view === 'side';
  const shift = view === 'three_quarter' ? w * .12 : side ? w * .26 : 0;
  // The under-arm shade on the far side, and a hem band on a hoodie or sweater.
  part(g, d, () => torsoPath(g, w, wb, top, bot), o.top, () => {
    g.rect(back ? -w : w * (side ? -.5 : .26), top - 1, w * (side ? .3 : .5), h + 2);
    if (style === 'hoodie' || style === 'sweater') g.rect(-w, bot - h * .085, w * 2, h * .1);
  }, dark);
  if (style === 'sweater') { g.fillStyle = o.detail; g.fillRect(-wb / 2 + (d.o || 0) / 2, bot - h * .085, wb - (d.o || 0), h * .085 - (d.o || 0) / 2); }
  if (back) {
    if (style === 'hoodie') part(g, d, () => g.roundRect(-w * .3, top - h * .02, w * .6, h * .34, [w * .1, w * .1, w * .3, w * .3]), o.top, () => g.rect(-w, top + h * .22, w * 2, h), dark);
    return;
  }
  const neckX = shift * .6;
  if (style === 'hoodie') {
    // Kangaroo pocket in the shade, the drawstrings in the detail colour.
    if (!side) g.fillStyle = dark, g.beginPath(), g.moveTo(neckX - w * .26, bot - h * .1), g.lineTo(neckX - w * .2, bot - h * .38),
      g.lineTo(neckX + w * .2, bot - h * .38), g.lineTo(neckX + w * .26, bot - h * .1), g.closePath(), g.fill();
    g.strokeStyle = o.detail; g.lineWidth = w * .028; g.lineCap = 'round';
    for (const s of side ? [1] : [-1, 1]) {
      const x = neckX + s * w * .08 + (side ? w * .08 : 0);
      g.beginPath(); g.moveTo(x, top + h * .06); g.lineTo(x + s * w * .01, top + h * .3); g.stroke();
      g.beginPath(); g.arc(x + s * w * .01, top + h * .31, w * .022, 0, TAU); g.fillStyle = o.detail; g.fill();
    }
  } else if (style === 'jacket') {
    // An open jacket over a shirt in the detail colour, with its collar in the shade.
    const ow = w * (side ? .16 : .3), x = neckX + (side ? w * .1 : 0);
    g.fillStyle = o.detail; g.beginPath(); g.moveTo(x - ow / 2, top + h * .02); g.lineTo(x + ow / 2, top + h * .02);
    g.lineTo(x + ow * .42, bot - (d.o || 0) / 2); g.lineTo(x - ow * .42, bot - (d.o || 0) / 2); g.closePath(); g.fill();
    g.fillStyle = dark;
    for (const s of side ? [1] : [-1, 1]) { g.beginPath(); g.moveTo(x + s * ow * .5, top); g.lineTo(x + s * ow * 1.05, top + h * .02); g.lineTo(x + s * ow * .52, top + h * .34); g.closePath(); g.fill(); }
    if (!side) { g.fillStyle = dark; g.fillRect(x - w * .38, bot - h * .42, w * .14, h * .03); }
  } else {
    // A tee's or sweater's crew collar in the detail colour (a tee also has a small chest pocket).
    g.save(); g.beginPath(); torsoPath(g, w, wb, top, bot); g.clip();
    g.beginPath(); g.ellipse(neckX, top, w * (side ? .14 : .21), h * .1, 0, 0, Math.PI); g.lineWidth = h * .045; g.strokeStyle = o.detail; g.stroke();
    g.restore();
    if (style === 'tee' && !side) { g.fillStyle = shade(o.top, .9); g.beginPath(); g.roundRect(neckX - w * .3, top + h * .26, w * .14, h * .13, [0, 0, w * .04, w * .04]); g.fill(); }
  }
}

function robotTorso(g, d, spec, geo, view) {
  const o = spec.outfit, w = geo.bodyW, top = geo.bodyTop, bot = geo.bodyBottom, h = geo.bodyH;
  const shift = view === 'three_quarter' ? w * .1 : view === 'side' ? w * .22 : 0;
  const radius = { rounded: w * .22, box: w * .08, barrel: Math.min(w, h) * .46 }[shapeOf(spec).body_shape] ?? w * .22;
  part(g, d, () => g.roundRect(-w / 2, top, w, h, radius), o.shell,
    () => g.rect(view === 'back' ? -w : view === 'side' ? -w * .5 : w * .28, top - 1, w * (view === 'side' ? .26 : .5), h + 2), shade(o.shell, .86));
  if (view === 'back') {
    // A vent panel on the back.
    g.fillStyle = shade(o.shell, .78);
    for (let i = 0; i < 3; i++) { g.beginPath(); g.roundRect(-w * .2, top + h * (.3 + i * .14), w * .4, h * .06, h * .03); g.fill(); }
    return;
  }
  const pw = w * (view === 'side' ? .3 : .56), ph = h * .54, px = shift - pw / 2, py = top + h * .22;
  part(g, d, () => g.roundRect(px, py, pw, ph, pw * .2), o.belly, () => g.rect(px + pw * .62, py - 1, pw, ph + 2), shade(o.belly, .86));
  g.fillStyle = o.screen;
  for (let i = 0; i < 3; i++) { g.beginPath(); g.arc(px + pw * (.3 + i * .2), py + ph * .22, pw * .055, 0, TAU); g.fill(); }
  g.fillStyle = o.glow; g.beginPath(); g.roundRect(px + pw * .22, py + ph * .52, pw * .56, ph * .14, ph * .07); g.fill();
}

// -- heads ------------------------------------------------------------------------------------------------------------

const FEATURE_SHIFT = { front: 0, three_quarter: .17, side: .3, back: 0 };

function facePath(g, geo, view, headShape = 'pill') {
  const w = geo.faceW, h = geo.faceH, top = geo.faceTop, x = view === 'side' ? w * .04 : 0;
  if (headShape === 'round' || headShape === 'oval') g.ellipse(x, top + h / 2, w / 2, h / 2, 0, 0, TAU);
  else if (headShape === 'square') g.roundRect(x - w / 2, top, w, h, [w * .26, w * .26, w * .2, w * .2]);
  else g.roundRect(x - w / 2, top, w, h, [w * .5, w * .5, w * .44, w * .44]);
}

// The hair over the face: a volume shape kept above a hairline (a clip), per style and view. `behind` draws the hair
// behind the head and body (long hair, a bun's mass seen from the front).
function hair(g, d, spec, geo, view, behind) {
  const o = spec.outfit, style = o.hair_style, w = geo.faceW, h = geo.faceH, ft = geo.faceTop, top = geo.headTop;
  if (style === 'bald') return;
  // An afro's mass sits back on the head when it turns, so it never covers the face in profile.
  const afroBack = style === 'afro' ? { side: -w * .2, three_quarter: -w * .08 }[view] || 0 : 0;
  const colour = o.hair, sx = (view === 'side' ? -w * .06 : view === 'three_quarter' ? -w * .04 : 0) + afroBack;
  const rx = w * (style === 'buzz' ? .53 : style === 'curly' ? .62 : style === 'afro' ? (view === 'side' ? .66 : .78) : .58), cy = ft + h * .42, ry = cy - top;
  if (behind) {
    if (style === 'ponytail' && view !== 'front') {
      // The tail hangs behind the head on the far side.
      const tx = view === 'side' ? -w * .52 : view === 'three_quarter' ? -w * .5 : w * .02;
      blob(g, d, () => g.ellipse(tx, ft + h * .62, w * .16, h * .4, view === 'side' ? .25 : 0, 0, TAU), shade(colour, .84));
    }
    if (style === 'bob' && view !== 'side') blob(g, d, () => g.roundRect(-w * .6 + sx, ft + h * .2, w * 1.2, h * .66, [w * .3, w * .3, w * .06, w * .06]), shade(colour, .84));
    if (style === 'afro') blob(g, d, () => g.ellipse(sx, cy + h * .06, rx * 1.02, ry * .92, 0, 0, TAU), shade(colour, .84));
    if (style === 'long' && view !== 'side') blob(g, d, () => g.roundRect(-w * .64 + sx, ft + h * .2, w * 1.28, h * .98, [w * .3, w * .3, w * .2, w * .2]), shade(colour, .84));
    if (style === 'long' && view === 'side') blob(g, d, () => g.roundRect(-w * .66, ft + h * .2, w * .62, h * 1, [w * .3, w * .1, w * .2, w * .2]), shade(colour, .84));
    return;
  }
  // The hairline, as a closed region above it: everything from far above down to the line.
  const f = FEATURE_SHIFT[view] * w;
  const line = view === 'back' ? [[-w, ft + h * .78], [w, ft + h * .78]]
    // An afro in profile: the hairline rises above the ear and over the brow, so the face and ear stay clear.
    : view === 'side' && style === 'afro' ? [[-w, ft + h * .62], [-w * .42, ft + h * .56], [-w * .2, ft + h * .34], [w * .1, ft + h * .2], [w * .5, ft + h * .14], [w * .8, ft + h * .12]]
    : view === 'side' ? [[-w, ft + h * .76], [-w * .3, ft + h * .7], [-w * .1, ft + h * .52], [w * .02, ft + h * .3], [w * .25, ft + h * .2], [w * .7, ft + h * .16]]
    : style === 'buzz' ? [[-w, ft + h * .38], [-w * .48 + f, ft + h * .34], [f, ft + h * .16], [w * .48 + f, ft + h * .34], [w, ft + h * .38]]
    : style === 'long' || style === 'bun' || style === 'bob' || style === 'ponytail' ? [[-w, ft + h * .6], [-w * .47 + f, ft + h * .42], [-w * .3 + f, ft + h * .22], [f, ft + h * .12], [w * .3 + f, ft + h * .22], [w * .47 + f, ft + h * .42], [w, ft + h * .6]]
    : style === 'messy' ? [[-w, ft + h * .4], [-w * .47 + f, ft + h * .38], [-w * .3 + f, ft + h * .2], [-w * .2 + f, ft + h * .3], [-w * .02 + f, ft + h * .18], [w * .1 + f, ft + h * .29], [w * .26 + f, ft + h * .17], [w * .47 + f, ft + h * .36], [w, ft + h * .4]]
    : style === 'curly' || style === 'afro' ? [[-w, ft + h * .62], [-w * .64 + f, ft + h * .56], [-w * .42 + f, ft + h * .2], [w * .42 + f, ft + h * .2], [w * .64 + f, ft + h * .56], [w, ft + h * .62]]
    : [[-w, ft + h * .44], [-w * .48 + f, ft + h * .4], [-w * .26 + f, ft + h * .16], [w * .2 + f, ft + h * .26], [w * .48 + f, ft + h * .36], [w, ft + h * .4]];
  g.save(); g.beginPath(); g.moveTo(-w * 2, top - h); g.lineTo(w * 2, top - h); g.lineTo(w * 2, line.at(-1)[1]);
  for (const q of [...line].reverse()) g.lineTo(...q);
  g.lineTo(-w * 2, line[0][1]); g.closePath(); g.clip();
  g.fillStyle = colour; g.beginPath();
  g.ellipse(sx, cy, rx, ry, 0, 0, TAU);
  if (style === 'curly' || style === 'afro') {
    // A ring of curls around the crown (bigger puffs for an afro).
    const puff = style === 'afro' ? w * .17 : w * .13;
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI * (1.02 + i * .12);
      if (style === 'afro' && view === 'side' && Math.cos(a) > .3) continue;     // no curl over the brow in profile
      g.moveTo(sx + Math.cos(a) * rx + puff, cy + Math.sin(a) * ry); g.arc(sx + Math.cos(a) * rx, cy + Math.sin(a) * ry, puff, 0, TAU); }
  }
  g.fill();
  if (d.o > 0) { g.lineWidth = d.o; g.strokeStyle = shade(colour, .6); g.stroke(); }
  g.restore();
  g.fillStyle = colour;
  if (style === 'messy') {
    // Bold tufts above the crown.
    // Bold swept tufts on the crown, all leaning forward.
    const tufts = view === 'side' ? [[-.3, .1], [-.06, .12], [.18, .1]] : [[-.24, .09], [0, .12], [.22, .09]];
    for (const [x, rise] of tufts) {
      g.beginPath(); g.moveTo(sx + w * (x - .16), top + h * .16);
      g.quadraticCurveTo(sx + w * (x - .02), top - h * rise * .4, sx + w * (x + .2), top - h * rise);
      g.quadraticCurveTo(sx + w * (x + .1), top + h * .04, sx + w * (x + .16), top + h * .18); g.closePath(); g.fill();
    }
  } else if (style === 'bun') {
    g.beginPath(); g.arc(view === 'side' ? -w * .3 : sx, top + h * .02, w * .2, 0, TAU); g.fill();
    g.fillStyle = shade(colour, .8); g.beginPath(); g.ellipse(view === 'side' ? -w * .26 : sx, top + h * .14, w * .14, h * .03, 0, 0, TAU); g.fill();
  } else if (style === 'spiky') {
    // Sharp spikes across the crown.
    const spikes = view === 'side' ? [-.34, -.16, .02, .2] : [-.32, -.16, 0, .16, .32];
    for (const x of spikes) {
      g.beginPath(); g.moveTo(sx + w * (x - .1), top + h * .14); g.lineTo(sx + w * (x + (view === 'side' ? .1 : .02)), top - h * .12); g.lineTo(sx + w * (x + .1), top + h * .14); g.closePath(); g.fill();
    }
  } else if (style === 'ponytail' && view !== 'back' && view !== 'front') {
    // The band where the tail is tied, at the back of the head.
    g.fillStyle = shade(colour, .7); g.beginPath(); g.ellipse(view === 'side' ? -w * .46 : -w * .44, ft + h * .32, w * .05, h * .05, 0, 0, TAU); g.fill();
  } else if (style === 'bob' && view !== 'back') {
    // A blunt bob: side panels to the jaw, cut straight.
    g.save(); g.beginPath(); g.rect(-w, ft + h * .3, w * 2, h * .5); g.clip();
    for (const s of view === 'side' ? [-1] : [-1, 1]) {
      const x = view === 'side' ? -w * .24 : s * w * .48 + f * .5;
      g.beginPath(); g.rect(x - w * .14, ft + h * .2, w * .28, h * .6); g.fill();
    }
    g.restore();
  } else if (style === 'long' && view !== 'back') {
    // Curtains framing the face, down to the jaw.
    g.save(); g.beginPath(); g.rect(-w, ft + h * .3, w * 2, h * .62); g.clip();
    for (const s of view === 'side' ? [-1] : [-1, 1]) {
      const x = view === 'side' ? -w * .2 : s * w * .5 + f * .5;
      g.beginPath(); g.roundRect(x - w * .13, ft + h * .2, w * .26, h * .74, [0, 0, w * .13, w * .13]); g.fill();
    }
    g.restore();
  }
}

function ears(g, d, geo, view, skin) {
  const w = geo.faceW, h = geo.faceH, y = geo.faceTop + h * .5;
  const list = view === 'side' ? [-w * .06] : view === 'three_quarter' ? [-w * .48] : [-w * .5, w * .5];
  for (const x of list) part(g, d, () => g.ellipse(x, y, w * .11, h * .14, 0, 0, TAU), skin, () => g.ellipse(x + (x < 0 ? w * .04 : -w * .04), y, w * .05, h * .08, 0, 0, TAU), shade(skin, .86));
}

function personNeck(g, d, spec, geo, view) {
  const o = spec.outfit, skin = o.skin, w = geo.faceW, h = geo.faceH, ft = geo.faceTop;
  if (o.top_style === 'hoodie' && view !== 'back') {
    // The hood lies behind the neck, its lining in the detail colour.
    const x = view === 'three_quarter' ? -w * .06 : view === 'side' ? -w * .3 : 0;
    blob(g, d, () => g.ellipse(x, geo.bodyTop + geo.bodyH * .03, w * (view === 'side' ? .46 : .66), geo.bodyH * .13, 0, 0, TAU), o.top);
    g.fillStyle = o.detail; g.beginPath(); g.ellipse(x + (view === 'side' ? w * .14 : 0), geo.bodyTop + geo.bodyH * .03, w * (view === 'side' ? .22 : .44), geo.bodyH * .08, 0, 0, TAU); g.fill();
  }
  // The neck, with the chin's shade across its top.
  part(g, d, () => g.rect(-w * .17 + (view === 'side' ? -w * .04 : 0), ft + h * .8, w * .34, geo.bodyTop - ft - h * .8 + geo.bodyH * .08), skin,
    () => g.rect(-w, ft + h * .8, w * 2, (geo.bodyTop - ft - h * .8) * .7), shade(skin, .86));
}

function personHead(g, d, spec, geo, view, state) {
  const o = spec.outfit, skin = o.skin, w = geo.faceW, h = geo.faceH, ft = geo.faceTop;
  if (view !== 'side') ears(g, d, geo, view, skin);
  const sh = shapeOf(spec);
  part(g, d, () => facePath(g, geo, view, sh.head_shape), skin, view === 'back' ? null : () => {
    // A flat shade down the far side of the face.
    const x = view === 'side' ? -w * .92 : view === 'three_quarter' ? -w * .84 : w * .78;
    g.ellipse(x, ft + h * .55, w * .36, h * .7, 0, 0, TAU);
  }, shade(skin, .92));
  if (view === 'side') ears(g, d, geo, view, skin);      // in profile the ear sits on the face
  hair(g, d, spec, geo, view, false);
  if (view === 'back') return;
  const f = FEATURE_SHIFT[view] * w, expression = state.expression || 'neutral';
  // Cheeks, eyes, brows, nose, mouth.
  g.fillStyle = spec.palette.cheek;
  for (const x of view === 'side' ? [f + w * .02] : view === 'three_quarter' ? [f - w * .22, f + w * .26] : [-w * .27, w * .27]) {
    g.beginPath(); g.ellipse(x, ft + h * .66, w * .075, h * .04, 0, 0, TAU); g.fill();
  }
  dotEyes(g, spec, geo, view, expression, state.blink || 0, o.eyes, o.hair_style === 'bald' ? shade(skin, .6) : o.hair, sh.eye_style);
  const nx = f + (view === 'three_quarter' ? w * .05 : 0);
  if (sh.nose_style === 'dot') {
    g.fillStyle = shade(skin, .82); g.beginPath();
    if (view === 'side') { g.moveTo(w * .5, ft + h * .5); g.quadraticCurveTo(w * .66, ft + h * .62, w * .5, ft + h * .66); g.closePath(); g.fillStyle = skin; g.fill(); }
    else g.ellipse(nx, ft + h * .63, w * .06, h * .035, 0, 0, TAU), g.fill();
  } else if (sh.nose_style === 'round') {
    g.fillStyle = shade(skin, .84); g.beginPath();
    if (view === 'side') g.arc(w * .5, ft + h * .6, w * .08, 0, TAU); else g.ellipse(nx, ft + h * .61, w * .085, h * .06, 0, 0, TAU);
    g.fill();
  } else if (sh.nose_style === 'line') {
    g.strokeStyle = shade(skin, .74); g.lineWidth = Math.max(1, w * .025); g.lineCap = 'round'; g.beginPath();
    if (view === 'side') { g.moveTo(w * .46, ft + h * .5); g.lineTo(w * .56, ft + h * .63); g.lineTo(w * .48, ft + h * .65); }
    else { g.moveTo(nx + w * .02, ft + h * .52); g.lineTo(nx - w * .03, ft + h * .63); g.lineTo(nx + w * .03, ft + h * .65); }
    g.stroke();
  }
  personMouth(g, spec, geo, view, state.mouth && state.mouth !== 'rest' ? state.mouth : 'rest', expression, sh.mouth_style);
}

function dotEyes(g, spec, geo, view, expression, blink, colour, brow, style = 'dot') {
  const w = geo.faceW, h = geo.faceH, y = geo.faceTop + h * .5, f = FEATURE_SHIFT[view] * w, r = geo.eye * (expression === 'surprised' ? 1.25 : 1);
  const gap = w * .19, list = view === 'side' ? [[f + w * .08, 1]] : view === 'three_quarter' ? [[f - gap * .82, .86], [f + gap * .95, 1]] : [[-gap, 1], [gap, 1]];
  const look = expression === 'thinking' ? [r * .5, -r * .6] : [0, 0];
  for (const [x, scale] of list) {
    g.fillStyle = colour; g.strokeStyle = colour; g.lineCap = 'round';
    if (style === 'none') { /* no eyes: the brows carry the expression */ }
    else if (expression === 'happy') { g.beginPath(); g.arc(x, y + r * .7, r * 1.05 * scale, Math.PI * 1.15, Math.PI * 1.85); g.lineWidth = r * .7; g.stroke(); }
    else {
      const open = Math.max(0, Math.min(1, 1 - blink)), [ex, ey] = style === 'oval' ? [.72, 1.7] : [.92, 1.08];
      g.beginPath();
      if (open < .2) { g.moveTo(x - r * scale, y); g.lineTo(x + r * scale, y); g.lineWidth = r * .55; g.stroke(); }
      else { g.ellipse(x + look[0], y + look[1], r * scale * ex, r * ey * open, 0, 0, TAU); g.fill(); }
    }
    // Brows in the hair colour carry every expression.
    const by = y - r * 2.6, bw = r * 1.5 * scale, inner = view === 'side' ? 1 : x < f ? 1 : -1;
    g.strokeStyle = brow; g.lineWidth = Math.max(1, r * .62); g.beginPath();
    if (expression === 'surprised') g.arc(x, by - r * .1, bw, Math.PI * 1.2, Math.PI * 1.8);
    else if (expression === 'worried') { g.moveTo(x - bw * inner, by + r * .25); g.lineTo(x + bw * .8 * inner, by - r * .65); }
    else if (expression === 'thinking' && x === list.at(-1)[0]) { g.moveTo(x - bw, by + r * .1); g.lineTo(x + bw, by - r * .8); }
    else if (expression === 'happy') g.arc(x, by + r * 1.2, bw, Math.PI * 1.25, Math.PI * 1.75);
    else g.arc(x, by + r * 1.6, bw, Math.PI * 1.28, Math.PI * 1.72);
    g.stroke();
  }
}

function personMouth(g, spec, geo, view, shape, expression, style = 'curve') {
  const w = geo.faceW * .3 * ({ wide: 1.35, small: .7 }[style] || 1), f = FEATURE_SHIFT[geo.robot ? 'front' : view] * geo.faceW;
  const x = view === 'side' ? geo.faceW * .34 : f + (view === 'three_quarter' ? geo.faceW * .04 : 0), y = geo.faceTop + geo.faceH * .76;
  const s = view === 'side' ? .55 : 1, c = spec.palette.mouth, tongue = mix(spec.palette.cheek, '#e86a6a', .4), lw = Math.max(1.5, w * .1);
  g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = c; g.fillStyle = c;
  g.beginPath();
  if (shape === 'rest') {
    g.lineWidth = lw;
    if (expression === 'happy') {
      g.moveTo(x - w * .5 * s, y - w * .08); g.quadraticCurveTo(x, y + w * .6, x + w * .5 * s, y - w * .08); g.closePath(); g.fill();
      g.save(); g.clip(); g.beginPath(); g.ellipse(x, y + w * .34, w * .24 * s, w * .14, 0, 0, TAU); g.fillStyle = tongue; g.fill();
      g.beginPath(); g.rect(x - w * s, y - w * .2, w * 2 * s, w * .2); g.fillStyle = '#ffffff'; g.fill(); g.restore();
    } else if (expression === 'worried') { g.moveTo(x - w * .32 * s, y + w * .1); g.quadraticCurveTo(x, y - w * .12, x + w * .32 * s, y + w * .1); g.stroke(); }
    else if (expression === 'surprised') { g.ellipse(x, y + w * .08, w * .13 * s, w * .17, 0, 0, TAU); g.fill(); }
    else if (expression === 'thinking') { g.moveTo(x - w * .16 * s, y + w * .06); g.quadraticCurveTo(x + w * .1, y + w * .02, x + w * .3 * s, y - w * .06); g.stroke(); }
    else { g.moveTo(x - w * .34 * s, y); g.quadraticCurveTo(x, y + w * .26, x + w * .34 * s, y); g.stroke(); }
    return;
  }
  if (shape === 'A') {
    g.ellipse(x, y + w * .14, w * .3 * s, w * .3, 0, 0, TAU); g.fill();
    g.save(); g.clip(); g.beginPath(); g.ellipse(x, y + w * .4, w * .2 * s, w * .13, 0, 0, TAU); g.fillStyle = tongue; g.fill(); g.restore();
  } else if (shape === 'E') {
    g.roundRect(x - w * .42 * s, y - w * .04, w * .84 * s, w * .28, w * .12); g.fill();
    g.save(); g.clip(); g.beginPath(); g.rect(x - w * s, y - w * .04, w * 2 * s, w * .1); g.fillStyle = '#ffffff'; g.fill(); g.restore();
  } else if (shape === 'O') { g.ellipse(x, y + w * .1, w * .17 * s, w * .22, 0, 0, TAU); g.fill(); }
  else if (shape === 'MBP') { g.moveTo(x - w * .28 * s, y + w * .06); g.lineTo(x + w * .28 * s, y + w * .06); g.lineWidth = lw * 1.5; g.stroke(); }
  else if (shape === 'FV') {
    g.roundRect(x - w * .3 * s, y, w * .6 * s, w * .17, w * .06); g.fill();
    g.save(); g.clip(); g.beginPath(); g.rect(x - w * s, y, w * 2 * s, w * .08); g.fillStyle = '#ffffff'; g.fill(); g.restore();
  }
}

function robotHead(g, d, spec, geo, view, state) {
  const o = spec.outfit, hw = geo.headW, hh = geo.headH, top = geo.headTop, side = view === 'side', sh = shapeOf(spec);
  const headRadius = { box: hh * .3, round: Math.min(hw, hh) * .5, dome: [hw * .5, hw * .5, hh * .14, hh * .14] }[sh.head_shape] ?? hh * .3;
  const f = view === 'three_quarter' ? hw * .1 : side ? hw * .2 : 0;
  // The antenna behind the head, then the neck joint.
  const ax = side ? -hw * .1 : view === 'three_quarter' ? -hw * .04 : 0;
  if (sh.antenna === 'ball') {
    tube(g, d, [[ax, top + hh * .1], [ax, top - hh * .26]], geo.limbW * .7, o.joints);
    blob(g, d, () => g.arc(ax, top - hh * .3, hh * .085, 0, TAU), o.glow);
  } else if (sh.antenna === 'twin') {
    for (const s of side ? [1] : [-1, 1]) {
      const bx = ax + s * hw * (side ? .02 : .24), tx = bx + s * hw * (side ? .06 : .1);
      tube(g, d, [[bx, top + hh * .1], [tx, top - hh * .22]], geo.limbW * .55, o.joints);
      blob(g, d, () => g.arc(tx, top - hh * .25, hh * .06, 0, TAU), o.glow);
    }
  }
  part(g, d, () => g.roundRect(-hw * .16, top + hh * .9, hw * .32, geo.bodyTop - top - hh * .86, hw * .05), o.joints,
    () => g.rect(-hw, top + hh * .9, hw * 2, (geo.bodyTop - top - hh * .9) * .5), shade(o.joints, .8));
  // Ear discs (one on the side of the head in profile).
  const discs = side ? [[-hw * .1, 1]] : view === 'three_quarter' ? [[-hw * .5, .9]] : [[-hw * .5, 1], [hw * .5, 1]];
  for (const [x, k] of discs) {
    blob(g, d, () => g.arc(x, top + hh * .5, hh * .17 * k, 0, TAU), o.joints);
    blob(g, d, () => g.arc(x, top + hh * .5, hh * .09 * k, 0, TAU), shade(o.shell, .9));
  }
  part(g, d, () => g.roundRect(-hw / 2, top, hw, hh, headRadius), o.shell,
    () => g.rect(view === 'back' ? -hw : side ? -hw * .5 : hw * .3, top - 1, hw * (side ? .22 : .5), hh + 2), shade(o.shell, .86));
  if (side) for (const [x] of discs) { blob(g, d, () => g.arc(x, top + hh * .5, hh * .15, 0, TAU), o.joints); blob(g, d, () => g.arc(x, top + hh * .5, hh * .08, 0, TAU), shade(o.shell, .9)); }
  if (view === 'back') { g.fillStyle = shade(o.shell, .78); for (let i = 0; i < 3; i++) { g.beginPath(); g.roundRect(-hw * .22, top + hh * (.34 + i * .12), hw * .44, hh * .05, hh * .025); g.fill(); } return; }
  // The visor: a dark screen with the face drawn on it in the glow colour.
  const vw = hw * (side ? .36 : view === 'three_quarter' ? .7 : .78), vh = hh * .56, vx = (side ? hw * .12 : f) - vw / 2 + (side ? vw * .18 : 0), vy = top + hh * .2;
  part(g, d, () => g.roundRect(vx, vy, vw, vh, vh * .32), o.screen, () => g.ellipse(vx + vw * .22, vy + vh * .16, vw * .16, vh * .07, -.2, 0, TAU), mix(o.screen, '#ffffff', .14));
  const expression = state.expression || 'neutral', blink = state.blink || 0, r = geo.eye * (expression === 'surprised' ? 1.2 : 1);
  const cx = vx + vw / 2, ey = vy + vh * .4, gap = vw * (side ? .1 : .2);
  const eyes = side ? [cx + vw * .14] : view === 'three_quarter' ? [cx - gap * .8, cx + gap * .95] : [cx - gap, cx + gap];
  const look = expression === 'thinking' ? [r * .4, -r * .5] : [0, 0];
  g.fillStyle = o.glow; g.strokeStyle = o.glow; g.lineCap = 'round';
  const bar = sh.eye_style === 'bar' && expression !== 'happy';
  if (bar) {
    // One glowing bar across the visor; it thins to a line on a blink.
    const open = Math.max(.2, Math.min(1, 1 - blink)), bw = (eyes.at(-1) - eyes[0]) + r * 2.4;
    g.beginPath(); g.roundRect(eyes[0] - r * 1.2 + look[0], ey - r * .6 * open + look[1] + (expression === 'worried' ? r * .3 : 0), bw, r * 1.2 * open, r * .6 * open); g.fill();
  }
  for (const x of sh.eye_style === 'none' || bar ? [] : eyes) {
    g.beginPath();
    if (sh.eye_style === 'dot' && expression !== 'happy') {
      const open = Math.max(0, Math.min(1, 1 - blink));
      if (open < .2) { g.moveTo(x - r, ey); g.lineTo(x + r, ey); g.lineWidth = r * .5; g.stroke(); continue; }
      g.ellipse(x + look[0], ey + look[1], r * .95, r * .95 * open, 0, 0, TAU); g.fill();
      if (expression === 'worried') { const inner = x < cx ? 1 : -1; g.beginPath(); g.moveTo(x - r * inner, ey - r * 1.5); g.lineTo(x + r * .6 * inner, ey - r * 2.2); g.lineWidth = r * .4; g.stroke(); }
      continue;
    }
    if (expression === 'happy') { g.arc(x, ey + r * .6, r * 1.1, Math.PI * 1.15, Math.PI * 1.85); g.lineWidth = r * .6; g.stroke(); continue; }
    const open = Math.max(0, Math.min(1, 1 - blink));
    if (open < .2) { g.moveTo(x - r, ey); g.lineTo(x + r, ey); g.lineWidth = r * .5; g.stroke(); continue; }
    if (expression === 'worried') { g.roundRect(x - r * .8 + look[0], ey - r * 1.1 * open + r * .2, r * 1.6, r * 2 * open, r * .7); g.fill(); g.beginPath();
      const inner = x < cx ? 1 : -1; g.moveTo(x - r * inner, ey - r * 1.5); g.lineTo(x + r * .6 * inner, ey - r * 2.2); g.lineWidth = r * .4; g.stroke(); continue; }
    g.roundRect(x - r * .8 + look[0], ey - r * 1.15 * open + look[1], r * 1.6, r * 2.3 * open, r * .8); g.fill();
    if (expression === 'thinking' && x === eyes.at(-1)) { g.beginPath(); g.moveTo(x - r, ey - r * 2); g.lineTo(x + r, ey - r * 2.5); g.lineWidth = r * .4; g.stroke(); }
  }
  const shape = state.mouth && state.mouth !== 'rest' ? state.mouth : 'rest', mx = side ? cx + vw * .1 : cx + (view === 'three_quarter' ? vw * .04 : 0);
  const my = vy + vh * .74, mw = vw * (side ? .2 : .2), lw = Math.max(1.5, r * .45);
  if (sh.mouth_style === 'none') return;
  if (sh.mouth_style === 'grille') {
    // A speaker grille: five bars whose height follows the mouth shape.
    const open = { rest: .3, A: 1, E: .7, O: .85, MBP: .12, FV: .45 }[shape] ?? .3, smile = shape === 'rest' && expression === 'happy' ? .2 : 0;
    for (let i = 0; i < 5; i++) {
      const edge = i === 0 || i === 4, bx = mx - mw * .8 + i * mw * .4, bh = mw * (.25 + open * .55) * (edge ? .7 : 1);
      g.beginPath(); g.roundRect(bx - mw * .08, my - bh / 2 - (edge ? smile * mw : 0), mw * .16, bh, mw * .08); g.fill();
    }
    return;
  }
  g.lineWidth = lw; g.beginPath();
  if (shape === 'rest') {
    if (expression === 'happy') { g.moveTo(mx - mw, my - mw * .2); g.quadraticCurveTo(mx, my + mw * .9, mx + mw, my - mw * .2); g.closePath(); g.fill(); }
    else if (expression === 'worried') { g.moveTo(mx - mw * .7, my + mw * .2); g.quadraticCurveTo(mx, my - mw * .3, mx + mw * .7, my + mw * .2); g.stroke(); }
    else if (expression === 'surprised') { g.ellipse(mx, my, mw * .3, mw * .36, 0, 0, TAU); g.lineWidth = lw * 1.2; g.stroke(); }
    else if (expression === 'thinking') { g.moveTo(mx - mw * .4, my + mw * .1); g.lineTo(mx + mw * .6, my - mw * .1); g.stroke(); }
    else { g.moveTo(mx - mw * .7, my - mw * .05); g.quadraticCurveTo(mx, my + mw * .5, mx + mw * .7, my - mw * .05); g.stroke(); }
  } else if (shape === 'A') { g.roundRect(mx - mw * .55, my - mw * .3, mw * 1.1, mw * .9, mw * .4); g.fill(); }
  else if (shape === 'E') { g.roundRect(mx - mw * .85, my - mw * .16, mw * 1.7, mw * .42, mw * .2); g.fill(); }
  else if (shape === 'O') { g.ellipse(mx, my + mw * .05, mw * .36, mw * .42, 0, 0, TAU); g.lineWidth = lw * 1.4; g.stroke(); }
  else if (shape === 'MBP') { g.moveTo(mx - mw * .6, my); g.lineTo(mx + mw * .6, my); g.lineWidth = lw * 1.4; g.stroke(); }
  else if (shape === 'FV') { g.moveTo(mx - mw * .6, my); g.lineTo(mx - mw * .2, my + mw * .2); g.lineTo(mx + mw * .2, my); g.lineTo(mx + mw * .6, my + mw * .2); g.stroke(); }
}

// -- the figure -------------------------------------------------------------------------------------------------------

// Draws one flat character with its feet at (x, y), `H` pixels tall; state as rig.js drawCharacter (its pose is given).
export function drawFlat(g, spec, x, y, H, state) {
  const view = state.view || 'front', pose = state.pose, facing = state.facing === 'left' ? -1 : 1;
  const geo = flatGeometry(spec, H, view), d = { o: geo.outline, ol: spec.palette.outline };
  pure = spec.pure || null;
  g.save();
  g.translate(x, y - pose.lift * H);
  g.scale(pose.sx * (view === 'front' || view === 'back' ? 1 : facing), pose.sy);
  g.rotate(pose.lean);
  const turned = view === 'side' || view === 'three_quarter', [left, right] = [-1, 1];
  if (!geo.robot) hair(g, d, spec, geo, view, true);       // long hair falls behind the shoulders
  if (turned) arm(g, d, spec, geo, view, left * geo.shoulderX * (view === 'side' ? .15 : .66), left, pose.arm[0], true);
  leg(g, d, spec, geo, view, left * geo.hipX, left, pose.leg[0], view === 'side');
  leg(g, d, spec, geo, view, right * geo.hipX, right, pose.leg[1], false);
  if (!geo.robot && shapeOf(spec).bottom_style === 'skirt') skirt(g, d, spec, geo, view);
  if (geo.robot) robotTorso(g, d, spec, geo, view);
  else {
    // The head's neck and hood sit under the torso's collar line, so they are drawn in the head pass below; the torso first.
    personNeck(g, d, spec, geo, view);
    personTorso(g, d, spec, geo, view);
  }
  if (!turned) arm(g, d, spec, geo, view, left * geo.shoulderX, left, pose.arm[0], false);
  arm(g, d, spec, geo, view, right * geo.shoulderX * (view === 'side' ? .15 : 1), right, pose.arm[1], false);
  // The head turns about the neck: tilt and nod.
  g.save(); g.translate(0, geo.bodyTop); g.rotate(pose.tilt); g.translate(0, -geo.bodyTop + pose.nod * H);
  if (geo.robot) robotHead(g, d, spec, geo, view, state); else personHead(g, d, spec, geo, view, state);
  g.restore();
  g.restore();
  pure = null;
  return flatBox(spec, x, y, H, state);
}

// The frame boxes, as rig.js figureBox: the figure (room for raised arms, hair or the antenna), its height, the body's
// centre and size, and the outline width.
export function flatBox(spec, x, y, H, state) {
  const view = state.view || 'front', pose = state.pose, geo = flatGeometry(spec, H, view);
  const sx = pose.sx, sy = pose.sy, foot = y - pose.lift * H, tall = geo.robot ? 1.14 : 1.05, top = foot - H * sy * tall;
  const width = (Math.max(geo.bodyW, geo.headW) + geo.armBone * 2.6) * sx;
  return { x: x - width / 2, y: top, w: width, h: H * sy * tall + geo.limbW, height: H * sy,
    body: { cx: x, cy: foot + geo.bodyCY * sy, w: geo.bodyW * sx, h: geo.bodyH * sy }, outline: geo.outline };
}
