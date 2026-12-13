// The Cinematic film pack's environments and subjects (Studio Film and Video Upgrade plan, step S3), built entirely in
// code for three.js (MIT, vendored): no downloaded models, textures or HDRIs. film.js holds the shot as data, film3d.js
// the renderer, its post chain (fog, depth of field, bloom, grade) and the hand-offs between shots.
//
// Every world is a pure function of the shot and the time: positions come from seeded hashes and closed-form motion,
// never from Math.random, a clock or a simulation step, so frame t draws the same on every pass and in any order.
// Each world returns {scene, anchor(t), radius, update(ctx), prepass?(ctx), fog, dispose()}.
import * as THREE from 'three';
import { RoomEnvironment } from '/static/vendor/three/examples/jsm/environments/RoomEnvironment.js';
import { DEFAULTS } from './film.js';

// Light presets: where the key light stands (elevation and azimuth in degrees; azimuth 0 is behind the default camera,
// 180 is behind the subject), its colour and strength, and the sky it sits in. Linear values.
export const LIGHTS = {
  dawn: { el: 13, az: 128, sun: [1, .66, .42], power: 3.4, top: [.11, .2, .42], hor: [.92, .6, .44], ground: [.1, .1, .13], amb: .55, stars: 0 },
  day: { el: 42, az: 60, sun: [1, .96, .9], power: 3.6, top: [.1, .24, .58], hor: [.62, .74, .9], ground: [.16, .16, .17], amb: .8, stars: 0 },
  overcast: { el: 50, az: 150, sun: [.86, .9, .96], power: 1.1, top: [.3, .34, .4], hor: [.56, .59, .63], ground: [.12, .12, .13], amb: 1, stars: 0 },
  dusk: { el: 2.5, az: 180, sun: [1, .42, .24], power: 2.4, top: [.012, .022, .085], hor: [.78, .3, .26], ground: [.02, .02, .035], amb: .35, stars: .5 },
  moonlit: { el: 38, az: 140, sun: [.5, .62, 1], power: .7, top: [.004, .008, .028], hor: [.02, .035, .08], ground: [.004, .005, .01], amb: .16, stars: 1 },
  backlit: { el: 16, az: 196, sun: [1, .88, .72], power: 4.2, top: [.035, .05, .065], hor: [.3, .32, .33], ground: [.02, .024, .028], amb: .28, stars: 0 },
  // Each environment's own light when the shot says natural.
  storm: { el: 17, az: 152, sun: [1, .9, .78], power: 3.2, top: [.13, .18, .27], hor: [.4, .43, .48], ground: [.05, .055, .065], amb: .5, stars: 0 },
  studio: { el: 38, az: 28, sun: [1, .97, .93], power: 3, top: [.02, .02, .022], hor: [.03, .03, .033], ground: [.01, .01, .01], amb: .5, stars: 0 },
  space: { el: 30, az: 40, sun: [1, .95, .9], power: 3, top: [0, 0, 0], hor: [0, 0, 0], ground: [0, 0, 0], amb: .12, stars: 1 },
};
const NATURAL = { mist: 'backlit', mountains: 'dawn', clouds: 'storm', galaxy: 'space', eye: 'studio', river: 'dusk', void: 'space' };
export function lightOf(shot) {
  const L = LIGHTS[shot.lighting === 'natural' ? NATURAL[shot.environment] : shot.lighting];
  const el = L.el * Math.PI / 180, az = L.az * Math.PI / 180;
  return { ...L, dir: new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize(),
    sunColor: new THREE.Color(...L.sun).multiplyScalar(L.power), topColor: new THREE.Color(...L.top), horColor: new THREE.Color(...L.hor), groundColor: new THREE.Color(...L.ground) };
}

// A small seeded generator (mulberry32) for everything placed in JS.
export function seeded(seed) {
  let a = (seed >>> 0) + 0x9e3779b9;
  return () => { a |= 0; a = a + 0x6d2b79f5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const gauss = r => Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mixn = (a, b, t) => a + (b - a) * t;

// Shared GLSL: hashes without sine (stable from GPU to GPU), value noise and fbm.
export const NOISE = /* glsl */`
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash31(vec3 p3){ p3 = fract(p3 * .1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3 hash33(vec3 p3){ p3 = fract(p3 * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }
float vnoise2(vec2 x){ vec2 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y); }
float vnoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
float fbm3(vec3 p){ float a = .5, s = 0.; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.02 + vec3(17.1, 3.7, 9.2); a *= .5; } return s / .875; }
float fbm5(vec3 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.02 + vec3(17.1, 3.7, 9.2); a *= .5; } return s / .96875; }
float fbm2(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++) { s += a * vnoise2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 11.3; a *= .5; } return s / .9375; }
`;

// ---------------------------------------------------------------------------------------------------------------------
// Sky: a gradient dome around the camera with the key light's glow and, at night, stars. Drawn at the far plane.
function skyDome(light) {
  const material = new THREE.ShaderMaterial({
    uniforms: { uTop: { value: light.topColor }, uHor: { value: light.horColor }, uGround: { value: light.groundColor }, uSun: { value: light.dir },
      uSunColor: { value: light.sunColor }, uGlow: { value: 1 }, uDisc: { value: 0 }, uStars: { value: light.stars }, uFlip: { value: 1 }, uScale: { value: 1000 } },
    vertexShader: `uniform float uScale, uFlip; varying vec3 vDir;
      void main() { vDir = position * vec3(1., uFlip, 1.); vec4 p = projectionMatrix * viewMatrix * vec4(cameraPosition + position * uScale, 1.); gl_Position = p.xyww; }`,
    fragmentShader: `${NOISE}
      uniform vec3 uTop, uHor, uGround, uSun, uSunColor; uniform float uGlow, uDisc, uStars; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 c = mix(uHor, uTop, pow(clamp(d.y, 0., 1.), .42));
        c = mix(c, uGround, smoothstep(0., -.22, d.y));
        float s = max(dot(d, uSun), 0.);
        c += uSunColor * (pow(s, 5.) * .1 + pow(s, 36.) * .22 + pow(s, 420.) * .9) * uGlow;
        c += uSunColor * uDisc * smoothstep(.99988, .99996, s) * 24.;
        if (uStars > 0.) {
          vec3 g = d * 190., id = floor(g), f = fract(g) - .5;
          float h = hash31(id), star = step(.982, h) * smoothstep(.16, 0., length(f + (hash33(id) - .5) * .5));
          c += star * uStars * (.5 + 2.5 * pow(hash31(id + 7.), 6.)) * mix(vec3(.75, .85, 1.), vec3(1., .9, .75), hash31(id + 3.)) * smoothstep(-.02, .25, d.y);
        }
        gl_FragColor = vec4(c, 1.);
      }`,
    side: THREE.BackSide, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.frustumCulled = false; mesh.renderOrder = -10;
  return mesh;
}

// ---------------------------------------------------------------------------------------------------------------------
// Air particles on the GPU: rain, snow and dust as instanced camera-facing quads in a box that follows the camera. A
// particle's place is its seed plus velocity times time, wrapped into the box: no state, any t at once. Each one grows
// with its own circle of confusion, so near particles turn to soft discs when the lens is focused far away.
const AIR = {
  rain: { count: 11000, box: [26, 18, 26], vel: [.25, -1.5, .1], size: .0026, stretch: 17, swirl: 0, color: [.86, .9, 1], gain: .26, add: true, clear: 2.5 },
  snow: { count: 7000, box: [60, 36, 60], vel: [1.8, -1.1, .5], size: .03, stretch: .3, swirl: .6, color: [1, 1, 1], gain: 1.1, add: false, clear: 3 },
  dust: { count: 2600, box: [2.2, 1.6, 2.2], vel: [.012, .008, .004], size: .0011, stretch: 0, swirl: .02, color: [1, .95, .86], gain: .7, add: true, clear: .25 },
};
function airField(kind, amount, quality, scale = 1, seed = 1) {
  const A = AIR[kind], count = Math.max(1, Math.round(A.count * amount * quality.particles)), random = seeded(seed * 977 + kind.length * 131);
  const quad = new THREE.PlaneGeometry(2, 2), g = new THREE.InstancedBufferGeometry();
  g.index = quad.index; g.setAttribute('position', quad.attributes.position);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = random();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  g.instanceCount = count;
  const material = new THREE.ShaderMaterial({
    uniforms: { uBox: { value: new THREE.Vector3(...A.box).multiplyScalar(scale) }, uVel: { value: new THREE.Vector3(...A.vel).multiplyScalar(scale) }, uTime: { value: 0 },
      uSize: { value: A.size * scale }, uStretch: { value: A.stretch }, uSwirl: { value: A.swirl * scale }, uCenter: { value: new THREE.Vector3() },
      uFocus: { value: 1 }, uCocK: { value: 0 }, uMaxCoc: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) }, uProjY: { value: 1 }, uNear: { value: A.clear * scale },
      uColor: { value: new THREE.Color(...A.color) }, uGain: { value: A.gain }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uAmb: { value: new THREE.Color(.2, .2, .2) } },
    vertexShader: `attribute vec4 aSeed; uniform vec3 uBox, uVel, uCenter; uniform float uTime, uSize, uStretch, uSwirl, uFocus, uCocK, uMaxCoc, uProjY, uNear; uniform vec2 uRes;
      uniform vec3 uSun; varying vec2 vUv; varying float vAspect, vAlpha, vSeed, vFwd;
      void main() {
        vec3 p = aSeed.xyz * uBox + uVel * uTime * (.7 + .6 * aSeed.w);
        p += uSwirl * vec3(sin(uTime * (.5 + aSeed.w) + aSeed.x * 40.), cos(uTime * .4 * (.6 + aSeed.y) + aSeed.z * 30.) * .5, cos(uTime * (.45 + aSeed.z) + aSeed.y * 50.));
        p = uCenter + mod(p - uCenter + uBox * .5, uBox) - uBox * .5;
        vec4 mv = viewMatrix * vec4(p, 1.);
        float dist = max(-mv.z, 1e-4);
        float coc = min(uCocK * abs(dist - uFocus) / dist * .5, uMaxCoc);
        float size = uSize * (.6 + .8 * aSeed.w) * uProjY * uRes.y * .5 / dist;
        float r = max(size + coc, .8);
        vec3 vv = (viewMatrix * vec4(uVel, 0.)).xyz;
        vec2 dir = length(vv.xy) > 1e-6 ? normalize(vv.xy) : vec2(0., 1.);
        float len = r + size * uStretch;
        vec2 off = position.x * vec2(-dir.y, dir.x) * r + position.y * dir * len;
        vec4 clip = projectionMatrix * mv;
        clip.xy += off / (uRes * .5) * clip.w;
        gl_Position = clip;
        vUv = position.xy; vAspect = len / r; vSeed = aSeed.w;
        // Drops between the lens and the light glint (water scatters forward); the rest are faint.
        vFwd = pow(max(dot(normalize(p - cameraPosition), uSun), 0.), 3.);
        // The same light spread over a larger disc is dimmer; a particle fades out at the box's far side and at the lens.
        vec3 e = abs(p - uCenter) / (uBox * .5);
        vAlpha = clamp(size * (size + size * uStretch) / (r * len), 0., 1.) * smoothstep(1., .7, max(e.x, max(e.y, e.z))) * smoothstep(uNear * .4, uNear, dist);
      }`,
    fragmentShader: `uniform vec3 uColor, uSun, uSunColor, uAmb; uniform float uGain; varying vec2 vUv; varying float vAspect, vAlpha, vSeed, vFwd;
      void main() {
        float d = length(vec2(vUv.x, max(abs(vUv.y) * vAspect - (vAspect - 1.), 0.)));
        float a = smoothstep(1., .2, d) * vAlpha;
        ${kind === 'rain' ? 'a *= smoothstep(-1., -.2, vUv.y) * mix(.45, 1., smoothstep(-.6, .9, vUv.y)) * mix(.25, 1.3, vSeed * vSeed);' : ''}
        if (a < .002) discard;
        vec3 c = uColor * (uAmb + uSunColor * ${kind === 'rain' ? '(.12 + .9 * vFwd)' : '.35'}) * uGain * (.7 + .6 * vSeed);
        gl_FragColor = vec4(c * a, ${A.add ? '0.' : 'a'});
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor,
    blendDst: A.add ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false; mesh.renderOrder = 20;
  mesh.userData.update = ctx => {
    const u = material.uniforms, forward = new THREE.Vector3();
    ctx.camera.getWorldDirection(forward);
    u.uTime.value = ctx.t + 40; u.uCenter.value.copy(ctx.camera.position).addScaledVector(forward, u.uBox.value.z * .42);
    u.uFocus.value = ctx.focus; u.uCocK.value = ctx.cocK; u.uMaxCoc.value = ctx.maxCoc * 1.6; u.uRes.value.set(ctx.W, ctx.H);
    u.uProjY.value = 1 / Math.tan(ctx.camera.fov * Math.PI / 360);
    u.uSun.value.copy(ctx.light.dir); u.uSunColor.value.copy(ctx.light.sunColor); u.uAmb.value.copy(ctx.light.horColor).multiplyScalar(.6).addScalar(.02);
  };
  return mesh;
}
// The shot's air as particle fields (the mist and fog amounts go to the fog pass instead).
function addAir(scene, shot, quality, scale, updates) {
  for (const kind of ['rain', 'snow', 'dust']) {
    if (!(shot.atmosphere[kind] > 0)) continue;
    const field = airField(kind, shot.atmosphere[kind], quality, scale[kind] || 1, shot.seed + 1);
    scene.add(field); updates.push(field.userData.update);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Subjects. A hand: one continuous surface, raymarched as a signed distance field inside a proxy box (so there are no
// seams between palm and fingers: the webbing, the knuckles, the thenar pad and the wrist blend as flesh does), posed by
// joint angles from real proportions, and shaded as skin: light carried through thin flesh (the warm edge of a finger
// held against the light), wrapped diffuse that reddens at the terminator, an oily two-lobe sheen, knuckle wrinkles,
// pores, veins and tendons on the back, nails. A ruler: a thin plastic bar whose millimetre scale is drawn in code.
//
// The hand's own frame, in metres: y runs from the wrist (0) to the fingers, x across the hand (the index finger and
// thumb at -x), z out of the palm (the back of the hand is -z). Fingers curl toward +z.
const DIGITS = [    // knuckle (MCP joint) centre, spread open and closed, radii at each joint and the tip, segment lengths
  { base: [-.0285, .0895, .0015], spread: [.12, .035], r: [.0097, .0089, .0082, .0074], len: [.045, .0265, .0155] },
  { base: [-.0088, .0945, .0005], spread: [.03, .008], r: [.0101, .0094, .0086, .0078], len: [.0495, .0305, .0165] },
  { base: [.0108, .092, .0015], spread: [-.065, -.018], r: [.0095, .0088, .0081, .0073], len: [.046, .0285, .016] },
  { base: [.0285, .0845, .0035], spread: [-.18, -.055], r: [.0083, .0077, .0071, .0065], len: [.0355, .0215, .014] }];
const THUMB = { base: [-.0215, .017, .0075], r: [.0128, .0118, .0109, .0094], len: [.041, .0305, .0185] };
const HAND_SDF = /* glsl */`
uniform vec3 uA[15]; uniform mat3 uR[15]; uniform vec4 uS[15]; uniform vec4 uB[5];
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
float sdEllipsoid(vec3 p, vec3 r) { float k0 = length(p / r), k1 = length(p / (r * r)); return k0 * (k0 - 1.) / k1; }
float sdRoundBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float lineXY(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0., 1.)); }
// One finger segment in its own frame (y along the bone): a tapered round cone, a little narrower between the joints
// and flatter front to back than side to side, the pad fuller on the palm side.
float segment(vec3 p, int i, out vec3 q) {
  vec4 s = uS[i];
  q = (p - uA[i]) * uR[i];
  float y = clamp(q.y, 0., s.x), t = y / s.x;
  float r = mix(s.y, s.z, t) - s.w * sin(3.14159 * t);
  vec3 e = vec3(q.x, q.y - y, q.z * (q.z > 0. ? 1.04 : 1.2));
  return length(e) - r;
}
float body(vec3 p) {
  vec3 b = p; b.z -= 2.4 * b.x * b.x;                    // the back of the hand arches; its sides turn toward the palm
  float w = mix(.0285, .0405, smoothstep(.0, .08, b.y));
  float d = sdRoundBox(b - vec3(-.001, .05, .0025), vec3(w, .043, .0108), .0102);
  d = smin(d, sdEllipsoid(p - vec3(-.023, .03, .0095), vec3(.019, .03, .0125)), .012);   // the thenar pad
  d = smin(d, sdEllipsoid(p - vec3(.026, .036, .0065), vec3(.0125, .032, .0105)), .01);   // the little finger's side
  // The forearm: an oval wrist that widens toward the elbow.
  float y = clamp(p.y, -.36, 0.), t = -y / .36;
  float rx = mix(.0262, .0345, smoothstep(0., .55, t)), zs = mix(1.42, 1.18, smoothstep(0., .6, t));
  float arm = length(vec3(p.x - .0015, p.y - y, (p.z - .001) * zs)) - rx;
  d = smin(d, arm, .022);
  // The knuckles' heads under the skin, the wrist bone on the little finger's side, tendons fanning to the knuckles.
  for (int f = 0; f < 4; f++) d = smin(d, sdEllipsoid(p - uA[f * 3] - vec3(0., -.003, -.0032), vec3(.0072, .0085, .0055)), .007);
  d = smin(d, sdEllipsoid(p - vec3(.0235, .001, -.0075), vec3(.0045, .006, .004)), .008);
  if (p.z < 0.) {
    float ten = 1e3;
    for (int f = 0; f < 4; f++) ten = min(ten, lineXY(p.xy, vec2(-.006 + float(f) * .006, .012), uA[f * 3].xy));
    d -= .00055 * smoothstep(.0045, 0., ten) * smoothstep(.01, .03, p.y) * smoothstep(.0, -.008, p.z);
  }
  return d;
}
float handMap(vec3 p) {
  float d = body(p);
  for (int f = 0; f < 5; f++) {
    vec4 bs = uB[f];
    if (length(p - bs.xyz) - bs.w > d) continue;           // too far for this digit to matter
    vec3 q;
    float c = segment(p, f * 3, q);
    c = smin(c, segment(p, f * 3 + 1, q), .0028);
    c = smin(c, segment(p, f * 3 + 2, q), .0024);
    d = smin(d, c, f == 4 ? .017 : .0075);
  }
  return d;
}
// Which part a surface point belongs to: -1 for the palm and arm, else the nearest segment, with its local position.
int handPart(vec3 p, out vec3 q) {
  float best = body(p) + .0015; int id = -1; q = p;
  for (int i = 0; i < 15; i++) { vec3 s; float d = segment(p, i, s); if (d < best) { best = d; id = i; q = s; } }
  return id;
}`;
function buildHand(color, quality) {
  const skin = new THREE.Color(color || '#c08a6c');
  const N = 15, A = Array.from({ length: N }, () => new THREE.Vector3()), R = Array.from({ length: N }, () => new THREE.Matrix3());
  const S = Array.from({ length: N }, () => new THREE.Vector4()), B = Array.from({ length: 5 }, () => new THREE.Vector4());
  const uniforms = { uA: { value: A }, uR: { value: R }, uS: { value: S }, uB: { value: B }, uInv: { value: new THREE.Matrix4() }, uMVP: { value: new THREE.Matrix4() },
    uSkin: { value: skin }, uKey: { value: new THREE.Color() }, uKeyDir: { value: new THREE.Vector3(0, 1, 0) }, uRim: { value: new THREE.Color() },
    uRimDir: { value: new THREE.Vector3(1, 0, 0) }, uSkyTop: { value: new THREE.Color() }, uSkyLow: { value: new THREE.Color() }, uBoxMin: { value: new THREE.Vector3(-.095, -.37, -.06) },
    uBoxMax: { value: new THREE.Vector3(.085, .215, .135) } };
  const steps = quality.march || 96, shadowSteps = Math.max(8, Math.round(steps / 6));
  const material = new THREE.ShaderMaterial({ uniforms, side: THREE.BackSide,
    defines: { STEPS: steps, SHADOW_STEPS: shadowSteps },
    vertexShader: 'varying vec3 vLocal; void main() { vLocal = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `${NOISE}${HAND_SDF}
      uniform mat4 uInv, uMVP; uniform vec3 uSkin, uKey, uKeyDir, uRim, uRimDir, uSkyTop, uSkyLow, uBoxMin, uBoxMax; varying vec3 vLocal;
      vec3 handNormal(vec3 p) { const vec2 k = vec2(1., -1.) * .00022;
        return normalize(k.xyy * handMap(p + k.xyy) + k.yyx * handMap(p + k.yyx) + k.yxy * handMap(p + k.yxy) + k.xxx * handMap(p + k.xxx)); }
      float ggx(vec3 n, vec3 h, float a) { float a2 = a * a, d = max(dot(n, h), 0.); d = d * d * (a2 - 1.) + 1.; return a2 / (3.14159 * d * d); }
      void main() {
        vec3 ro = (uInv * vec4(cameraPosition, 1.)).xyz, rd = normalize(vLocal - ro);
        vec3 i0 = (uBoxMin - ro) / rd, i1 = (uBoxMax - ro) / rd, lo = min(i0, i1), hi = max(i0, i1);
        float t = max(max(lo.x, max(lo.y, lo.z)), 0.), tEnd = min(hi.x, min(hi.y, hi.z)), d = 1.;
        for (int i = 0; i < STEPS; i++) {
          d = handMap(ro + rd * t);
          if (d < 4e-5 * t || t > tEnd) break;
          t += d * .82;
        }
        if (d > 1.5e-3 * t || t > tEnd) discard;
        vec3 p = ro + rd * t, n = handNormal(p), v = -rd;
        vec3 L = normalize(mat3(uInv) * uKeyDir), Lr = normalize(mat3(uInv) * uRimDir);
        vec3 q; int part = handPart(p, q);
        int digit = part < 0 ? -1 : part / 3, joint = part < 0 ? -1 : part - digit * 3;
        vec4 seg = part < 0 ? vec4(1.) : uS[part];
        vec3 axis = part < 0 ? vec3(0., 1., 0.) : uR[part][1];
        bool back = part < 0 ? p.z < .002 : q.z < 0.;
        // Skin: the base colour, blotchy at a few scales, redder over the knuckles, at the finger ends and in the creases.
        float blot = vnoise(p * 140.) * .6 + vnoise(p * 420.) * .4;
        vec3 albedo = mix(uSkin, vec3(dot(uSkin, vec3(.3, .55, .15))), .3) * (.9 + .2 * blot);
        float knuckle = 0.;
        for (int f = 0; f < 4; f++) knuckle = max(knuckle, smoothstep(.013, .002, length(p - uA[f * 3] - vec3(0., .003, -.006))));
        float joints = 0.;
        if (part >= 0) {
          joints = smoothstep(.007, 0., abs(q.y)) * (joint > 0 ? 1. : .6);
          if (joint == 2) joints = max(joints, smoothstep(seg.x * .4, seg.x + seg.z, q.y) * .6);
        }
        albedo = mix(albedo, albedo * vec3(1.06, .86, .84), clamp(knuckle * .45 + joints * .4, 0., 1.));
        // Veins on the back of the hand and the wrist, a faint blue-grey under the skin.
        float vein = part < 0 && back ? smoothstep(.024, .006, abs(fbm3(vec3(p.x * 80., p.y * 20., 3.)) - .5)) * smoothstep(.085, .035, p.y) * smoothstep(-.14, -.02, p.y) * smoothstep(.2, .5, vnoise(p * 60.)) : 0.;
        albedo = mix(albedo, albedo * vec3(.78, .84, .98), vein * .45);
        // The surface's fine relief: pores everywhere, wrinkles across the back of each finger joint and the knuckles.
        vec3 bump = (vec3(vnoise(p * 2400.), vnoise(p * 2400. + 17.), vnoise(p * 2400. + 41.)) - .5) * .16;
        bump += (vec3(vnoise(p * 700.), vnoise(p * 700. + 9.), vnoise(p * 700. + 23.)) - .5) * .1;
        float roughA = .42, nailMask = 0., wrinkle = 0.;
        if (part >= 0) {
          float side = smoothstep(-.1, -.75, q.z / seg.y);
          float wob = vnoise(vec3(q.x * 900., q.y * 300., float(part))) * 2.6;
          if (back) {
            float win = exp(-pow(q.y / (joint == 0 ? .0075 : .0042), 2.)) * side * (joint == 0 ? .5 : 1.);
            float broken = smoothstep(.35, .75, vnoise(vec3(q.x * 1400., q.y * 520., float(part) * 3.1)));
            float lines = sin(q.y * 6283. / (joint == 0 ? 1.3 : .95) + wob + q.x * 900. * (vnoise(q * 300.) - .5));
            wrinkle = win * broken * (.5 + .5 * lines);
            bump += axis * cos(q.y * 6283. / .95 + wob) * win * broken * .2;
          } else {
            float crease = exp(-pow(q.y / .0012, 2.)) + (joint > 0 ? exp(-pow((q.y - .0024) / .001, 2.)) * .6 : 0.);
            wrinkle = crease * .9;
            bump += axis * sign(q.y) * crease * .3;
          }
          // The nail: on the back of the last segment, from its middle to just past the tip.
          if (joint == 2 && back) {
            float wide = seg.z * .64, tip = seg.x + seg.z * .55;
            nailMask = smoothstep(wide, wide * .82, abs(q.x)) * smoothstep(seg.x * .2, seg.x * .34, q.y) * smoothstep(tip + .0012, tip, q.y) * smoothstep(-.25, -.5, q.z / seg.z);
          }
        } else if (back && p.y > .055) {
          float win = smoothstep(.016, .004, abs(p.y - .087 + .004 * cos(p.x * 70.))) * smoothstep(.045, .03, abs(p.x));
          wrinkle = win * (.5 + .5 * sin(p.y * 6283. / 1.6 + vnoise(p * 600.) * 2.4)) * .6;
        }
        albedo *= 1. - wrinkle * .09;
        if (nailMask > 0.) {
          float freeEdge = smoothstep(seg.x + seg.z * .2, seg.x + seg.z * .45, q.y), cuticle = smoothstep(seg.x * .27, seg.x * .34, q.y);
          vec3 nail = mix(mix(albedo * 1.1, vec3(.6, .45, .41), .6), vec3(.8, .74, .68), freeEdge * .7) * mix(.75, 1., cuticle);
          albedo = mix(albedo, nail, nailMask);
          roughA = mix(roughA, .2, nailMask);
          bump *= 1. - nailMask * .85;
        }
        n = normalize(n + bump * (1. - nailMask) * .9 + bump * nailMask * .2);
        // Light. The key from behind and the warm edge light: wrapped diffuse (red wraps furthest), soft shadows marched
        // through the hand, and the light that comes through thin flesh, reddened by the distance it travels inside.
        float sh = 1., st = .0025;
        for (int i = 0; i < SHADOW_STEPS; i++) { float h = handMap(p + L * st); sh = min(sh, 9. * h / st); st += clamp(h, .002, .02); if (sh < .02 || st > .3) break; }
        sh = clamp(sh, 0., 1.);
        float occ = 0., ow = 1.;
        for (int i = 1; i <= 5; i++) { float h = .0007 * float(i * i); occ += ow * (h - handMap(p + n * h)); ow *= .6; }
        occ = clamp(1. - occ * 34., 0., 1.);
        float thick = 0.;
        for (int i = 1; i <= 8; i++) thick += smoothstep(.0012, -.0012, handMap(p - n * .0006 + L * (.0045 * float(i))));
        thick = thick * .0045 + step(7.5, thick) * .02;
        float thickR = 0.;
        for (int i = 1; i <= 4; i++) thickR += smoothstep(.0012, -.0012, handMap(p - n * .0006 + Lr * (.004 * float(i))));
        thickR *= .004;
        vec3 wrap = vec3(.5, .26, .16);
        vec3 diffK = clamp((vec3(dot(n, L)) + wrap) / (1. + wrap), 0., 1.), diffR = clamp((vec3(dot(n, Lr)) + wrap) / (1. + wrap), 0., 1.);
        vec3 sigma = vec3(420., 950., 1500.);
        vec3 through = uKey * exp(-sigma * thick) * (.3 + .7 * pow(max(dot(rd, L), 0.), 2.)) + uRim * exp(-sigma * thickR) * .45;
        vec3 sky = mix(uSkyLow, uSkyTop, .5 + .5 * normalize(transpose(mat3(uInv)) * n).y);
        vec3 col = albedo * (uKey * diffK * mix(.2, 1., sh) * .42 + uRim * diffR * .4 + sky * occ * 1.15)
                 + albedo * vec3(1., .62, .5) * through * mix(.5, 1., occ) * 2.4;
        // Sheen: a broad oily lobe and a tight one, Fresnel at the grazing edges.
        vec3 h1 = normalize(L + v), h2 = normalize(Lr + v);
        float fres = .028 + .972 * pow(1. - max(dot(n, v), 0.), 5.);
        float spec = (ggx(n, h1, roughA) * .7 + ggx(n, h1, roughA * .45) * .3) * max(dot(n, L), 0.) * sh;
        float specR = (ggx(n, h2, roughA) * .7 + ggx(n, h2, roughA * .45) * .3) * max(dot(n, Lr), 0.);
        col += (uKey * spec + uRim * specR) * fres * .25 + sky * fres * occ * .18;
        gl_FragColor = vec4(col, 1.);
        vec4 clip = uMVP * vec4(p, 1.);
        gl_FragDepth = clamp(clip.z / clip.w * .5 + .5, 0., 1.);
      }` });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const lo = uniforms.uBoxMin.value, hi = uniforms.uBoxMax.value;
  box.scale(hi.x - lo.x, hi.y - lo.y, hi.z - lo.z); box.translate((hi.x + lo.x) / 2, (hi.y + lo.y) / 2, (hi.z + lo.z) / 2);
  const mesh = new THREE.Mesh(box, material);
  mesh.frustumCulled = false; mesh.renderOrder = 5;
  mesh.onBeforeRender = (r, s, camera) => { uniforms.uInv.value.copy(mesh.matrixWorld).invert(); uniforms.uMVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld); };
  const root = new THREE.Group(); root.add(mesh);
  const m = new THREE.Matrix4(), turn = new THREE.Matrix4(), at = new THREE.Vector3(), step = new THREE.Vector3(), centre = new THREE.Vector3();
  // One digit: its base frame, then each joint bends about the segment's own x axis toward the palm.
  const chain = (index, base, frame, radii, lengths, bends) => {
    at.set(...base); m.copy(frame); centre.set(0, 0, 0);
    for (let j = 0; j < 3; j++) {
      if (j) m.multiply(turn.makeRotationX(bends[j]));
      else m.multiply(turn.makeRotationX(bends[0]));
      const i = index * 3 + j;
      A[i].copy(at); R[i].setFromMatrix4(m);
      S[i].set(lengths[j], radii[j], radii[j + 1], j === 2 ? .0002 : .0005);
      centre.add(at);
      at.add(step.set(0, lengths[j], 0).applyMatrix4(m));
    }
    centre.add(at).multiplyScalar(.25);
    B[index].set(centre.x, centre.y, centre.z, lengths.reduce((a, b) => a + b) * .55 + radii[0] + .012);
  };
  // k: 0 is a loose half-closed hand, 1 is open and reaching with the fingers still softly curled. t adds the living tremor.
  const pose = (k, t) => {
    const open = k * k * (3 - 2 * k);
    DIGITS.forEach((d, i) => {
      const o = Math.max(0, Math.min(1, open * 1.3 - i * .08)), wave = Math.sin(t * 1.6 + i * 1.4) * .02;
      const frame = new THREE.Matrix4().makeRotationZ(mixn(d.spread[1], d.spread[0], o)).multiply(turn.makeRotationY((i - 1.5) * .06));
      chain(i, d.base, frame, d.r, d.len, [mixn(.95 + i * .08, .12 + i * .06, o) + wave, mixn(1.2 + i * .05, .2 + i * .07, o) + wave, mixn(.62, .12 + i * .03, o) + wave * .5]);
    });
    const o = Math.max(0, Math.min(1, open * 1.2));
    const frame = new THREE.Matrix4().makeRotationZ(mixn(.42, .66, o)).multiply(turn.makeRotationX(mixn(.62, .4, o))).multiply(new THREE.Matrix4().makeRotationY(-1.05));
    chain(4, THUMB.base, frame, THUMB.r, THUMB.len, [0, mixn(.5, .16, o) + Math.sin(t * 1.3) * .015, mixn(.62, .22, o)]);
  };
  pose(1, 0);
  return { group: root, material, pose, dispose: () => { box.dispose(); material.dispose(); } };
}
function rulerTexture() {
  const c = document.createElement('canvas'); c.width = 3000; c.height = 300;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = 'rgba(40, 8, 28, .82)'; g.font = '600 62px Arial, sans-serif'; g.textBaseline = 'top';
  for (let mm = 0; mm <= 300; mm++) {
    const x = 6 + mm * (c.width - 12) / 300, long = mm % 10 === 0, mid = mm % 5 === 0;
    g.fillRect(x - (long ? 2 : 1.25), 0, long ? 4 : 2.5, long ? 104 : mid ? 76 : 50);
    if (long && mm > 0 && mm < 300) { g.textAlign = 'center'; g.fillText(String(mm / 10), x, 118); }
  }
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8; texture.generateMipmaps = true;
  return texture;
}
function buildRuler(color) {
  const map = rulerTexture(), base = new THREE.Color(color || '#ff4f9e');
  const face = new THREE.MeshPhysicalMaterial({ color: base, map, roughness: .32, clearcoat: .7, clearcoatRoughness: .18, emissive: base, emissiveIntensity: .05 });
  const side = new THREE.MeshPhysicalMaterial({ color: base.clone().multiplyScalar(.82), roughness: .4, clearcoat: .5, emissive: base, emissiveIntensity: .07 });
  const geometry = new THREE.BoxGeometry(.3, .03, .0032);
  const mesh = new THREE.Mesh(geometry, [side, side, side, side, face, face]);
  const group = new THREE.Group(); group.add(mesh);
  return { group, dispose: () => { geometry.dispose(); face.dispose(); side.dispose(); map.dispose(); } };
}
// Put the shot's subject on its environment's mark, with lights for it. `mark` is {pos, scale, reach (the direction a hand
// reaches in), slide (how far a ruler travels)}; returns its per-frame update and the point a match cut aligns on.
function addSubject(scene, shot, light, mark, ctxOf, disposers) {
  const kind = shot.subject.kind;
  if (kind === 'none') return null;
  const key = new THREE.DirectionalLight(light.sunColor, kind === 'ruler' ? .2 : 1); key.position.copy(light.dir);
  // A hand is lit from behind (the key and a second edge light) with little fill: a shape against the light, its modelling in the rim.
  const fill = new THREE.HemisphereLight(light.topColor.clone().addScalar(.04), light.groundColor.clone().addScalar(.02), kind === 'hand' ? .9 * light.amb + .3 : 1.4 * light.amb + .25);
  const rim = new THREE.DirectionalLight(kind === 'hand' ? new THREE.Color(1, .82, .66) : new THREE.Color(.75, .82, 1), kind === 'ruler' ? .3 : 1.6);
  if (kind === 'ruler') rim.position.set(-.6, .35, .7); else rim.position.set(.75, .45, -.6);
  scene.add(key, fill, rim);
  const scale = mark.scale * shot.subject.scale, at = new THREE.Vector3(...mark.pos), point = new THREE.Vector3();
  if (kind === 'hand') {
    // The hand draws its own light (it is raymarched): the key and the edge light behind it, the air around it as fill.
    key.visible = fill.visible = rim.visible = false;
    const hand = buildHand(shot.subject.color, ctxOf.quality); disposers.push(hand.dispose);
    const u = hand.material.uniforms;
    u.uKey.value.copy(light.sunColor).multiplyScalar(.9); u.uKeyDir.value.copy(light.dir);
    u.uRim.value.set(1, .8, .62).multiplyScalar(1.5); u.uRimDir.value.copy(rim.position).normalize();
    u.uSkyTop.value.copy(light.horColor).lerp(light.topColor, .3).multiplyScalar(.9 * light.amb + .35); u.uSkyLow.value.copy(light.horColor).multiplyScalar(.5 * light.amb + .12);
    const dir = new THREE.Vector3(...(mark.reach || [.5, .78, -.38])).normalize();
    // The back of the hand to the lens, the palm to the light it reaches for.
    const palm = new THREE.Vector3(.25, .5, -.85), x = new THREE.Vector3().crossVectors(dir, palm).normalize(), z = new THREE.Vector3().crossVectors(x, dir).normalize();
    const base = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, dir, z)), sway = new THREE.Quaternion(), e = new THREE.Euler();
    hand.group.scale.setScalar(scale); scene.add(hand.group);
    return { anchor: () => point, update: ctx => {
      const k = smooth(-.1, 1.05, ctx.u);
      // The wrist starts .1 m back along its reach and ends with the middle of the hand on the mark; it turns a little as it opens.
      hand.group.position.copy(at).addScaledVector(dir, (-.085 - .1 * (1 - k)) * scale);
      hand.group.position.y += Math.sin(ctx.t * .9) * .002 * scale;
      e.set(Math.sin(ctx.t * .7) * .025, (1 - k) * .35 + Math.sin(ctx.t * .5) * .02, (1 - k) * -.12);
      hand.group.quaternion.copy(base).multiply(sway.setFromEuler(e));
      hand.pose(k, ctx.t);
      point.copy(hand.group.position).addScaledVector(dir, .1 * scale);
    } };
  }
  const ruler = buildRuler(shot.subject.color); disposers.push(ruler.dispose);
  const pmrem = new THREE.PMREMGenerator(ctxOf.renderer), env = pmrem.fromScene(new RoomEnvironment(), .04).texture;
  pmrem.dispose(); disposers.push(() => env.dispose());
  scene.environment = env; scene.environmentIntensity = .16;
  ruler.group.scale.setScalar(scale); scene.add(ruler.group);
  const slide = (mark.slide || 2.4) * mark.scale;
  return { anchor: () => point, update: ctx => {
    const k = ctx.u;
    // In from the left, to rest a little past the middle, with a slow float.
    ruler.group.position.copy(at); ruler.group.position.x += (k - .62) * slide;
    ruler.group.position.y += Math.sin(k * 2.2 + .4) * .03 * mark.scale;
    ruler.group.rotation.set(-.55 + k * .5, .25 - k * .5, -.16 + k * .1);
    point.copy(ruler.group.position);
  } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Mist: nothing but air and light. The fog pass does the work (dense, wispy, lit from behind); the sky is the glow.
function mistWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [];
  const sky = skyDome(light); sky.material.uniforms.uGlow.value = .9; scene.add(sky);
  addAir(scene, shot, quality, {}, updates);
  const subject = addSubject(scene, shot, light, { pos: DEFAULTS.mist.anchor, scale: 1 }, ctxOf, disposers);
  const still = new THREE.Vector3(...DEFAULTS.mist.anchor);
  return { scene, radius: DEFAULTS.mist.radius, anchor: () => subject ? subject.anchor() : still,
    fog: { color: light.horColor.clone().multiplyScalar(.8), fog: .25, mist: .45, base: -.25, falloff: 2.2, noiseScale: 2.6, noise: .85, wind: [.05, .012, .02], scatter: .3, maxDist: 14, skyDist: 14 },
    update: ctx => { subject?.update(ctx); for (const f of updates) f(ctx); }, dispose: () => { sky.geometry.dispose(); sky.material.dispose(); for (const d of disposers) d(); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Snowy mountains: a ridged-noise height field with a valley down its middle to fly along. The mesh carries the shape;
// the surface normal, the snow line on steep rock and the mountain's own shadow (a short march toward the sun through the
// same height function) are worked out per pixel.
const TERRAIN = /* glsl */`
uniform float uSeed;
float ridged(vec2 p, int octaves) {
  float h = 0., a = .5, w = 1.;
  for (int i = 0; i < 9; i++) {
    if (i >= octaves) break;
    float n = 1. - abs(vnoise2(p) * 2. - 1.); n *= n;
    h += n * a * w; w = clamp(n * 1.7, 0., 1.); a *= .5; p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.31;
  }
  return h;
}
float terrain(vec2 p, int octaves) {
  float h = ridged(p * .00105 + uSeed * 3.17, octaves) * 880.;
  // The valley: low along x = 0, closed by a range far down it.
  float open = smoothstep(90., 620., abs(p.x + 60. * sin(p.y * .0011)));
  open = max(open, smoothstep(-2500., -4300., p.y));
  return h * mix(.035, 1., open) + 20. * open;
}`;
function mountainWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [];
  const sky = skyDome(light); sky.material.uniforms.uScale.value = 20000; scene.add(sky);
  const n = quality.terrain, geometry = new THREE.PlaneGeometry(9000, 9000, n, n);
  geometry.rotateX(-Math.PI / 2); geometry.translate(0, 0, -2600);
  // More of the mesh where the camera flies: columns crowd toward the valley's middle.
  for (let i = 0, gp = geometry.attributes.position; i < gp.count; i++) { const x = gp.getX(i) / 4500; gp.setX(i, Math.sign(x) * Math.abs(x) ** 1.7 * 4500); }
  const material = new THREE.ShaderMaterial({
    uniforms: { uSeed: { value: shot.seed % 97 }, uSun: { value: light.dir }, uSunColor: { value: light.sunColor }, uSkyTop: { value: light.topColor }, uSkyHor: { value: light.horColor }, uAmb: { value: light.amb } },
    vertexShader: `${NOISE}${TERRAIN} varying vec3 vWorld;
      void main() { vec3 p = position; p.y = terrain(p.xz, 6); vWorld = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
    fragmentShader: `${NOISE}${TERRAIN}
      uniform vec3 uSun, uSunColor, uSkyTop, uSkyHor; uniform float uAmb; varying vec3 vWorld;
      void main() {
        vec2 p = vWorld.xz; float dist = length(vWorld - cameraPosition);
        float e = clamp(dist * .0035, 1.5, 24.);
        float h = terrain(p, 9), hx = terrain(p + vec2(e, 0.), 9), hz = terrain(p + vec2(0., e), 9);
        vec3 n = normalize(vec3(h - hx, e, h - hz));
        // Snow lies where the slope lets it; rock shows on the steep faces, more of it lower down.
        float grain = fbm3(vWorld * .03), steep = 1. - n.y;
        float rock = smoothstep(.46, .64, steep + (grain - .5) * .22 - smoothstep(250., 700., h) * .08);
        vec3 rockColor = mix(vec3(.05, .048, .05), vec3(.13, .115, .1), fbm3(vWorld * vec3(.012, .05, .012) + 40.));
        vec3 snow = vec3(.86, .88, .93) * (.93 + .07 * vnoise(vWorld * .5));
        vec3 albedo = mix(snow, rockColor, rock);
        float shade = 1.;
        #if SHADOW_STEPS > 0
        float reach = 40.; vec3 q = vWorld + n * 2.;
        for (int i = 0; i < SHADOW_STEPS; i++) {
          q += uSun * reach;
          shade = min(shade, clamp((q.y - terrain(q.xz, 5)) / (reach * .35) + .5, 0., 1.));
          reach *= 1.32;
        }
        #endif
        float lit = max(dot(n, uSun), 0.) * shade;
        vec3 sky = mix(uSkyHor, uSkyTop, .65) * (.5 + .5 * n.y) * uAmb * .62;
        vec3 bounce = uSunColor * .035 * (1. - n.y);
        vec3 v = normalize(cameraPosition - vWorld), hv = normalize(v + uSun);
        float glint = pow(max(dot(n, hv), 0.), 60.) * (1. - rock) * shade * .25;
        gl_FragColor = vec4(albedo * (uSunColor * lit * .62 + sky + bounce) + uSunColor * glint, 1.);
      }`,
    defines: { SHADOW_STEPS: quality.shadow } });
  const land = new THREE.Mesh(geometry, material); land.frustumCulled = false; scene.add(land);
  addAir(scene, shot, quality, { snow: 1, dust: 40, rain: 2 }, updates);
  const M = DEFAULTS.mountains, subject = addSubject(scene, shot, light, { pos: [0, 300, 200], scale: 400 }, ctxOf, disposers);
  const still = new THREE.Vector3(...M.anchor);
  return { scene, radius: M.radius, anchor: () => subject ? subject.anchor() : still,
    fog: { color: light.horColor.clone().lerp(light.topColor, .45), fog: .00016, mist: .0011, base: 40, falloff: .0085, noiseScale: .0016, noise: .75, wind: [6, .4, 3], scatter: .28, maxDist: 16000, skyDist: 9000 },
    update: ctx => { subject?.update(ctx); for (const f of updates) f(ctx); },
    dispose: () => { geometry.dispose(); material.dispose(); sky.geometry.dispose(); sky.material.dispose(); for (const d of disposers) d(); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Rain clouds: a raymarched cloud layer (billowing tops over flat dark bases, lit from the side with the light marched
// through the cloud for self-shadow), drawn first into its own buffer at the tier's cloud scale and then as the shot's
// backdrop. The rain is the air field in front of it, falling slowly.
function cloudWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [];
  const cw = Math.max(64, Math.round(ctxOf.w * quality.cloudScale)), ch = Math.max(64, Math.round(ctxOf.h * quality.cloudScale));
  const target = new THREE.WebGLRenderTarget(cw, ch, { type: ctxOf.floatType, depthBuffer: false });
  const marching = quality.cloud > 0;
  const cloud = new THREE.ShaderMaterial({
    uniforms: { uInv: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() }, uSun: { value: light.dir }, uSunColor: { value: light.sunColor },
      uTop: { value: light.topColor }, uHor: { value: light.horColor }, uTime: { value: 0 }, uSeed: { value: shot.seed % 89 }, uCover: { value: .5 }, uAmb: { value: light.amb } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `${NOISE}
      uniform mat4 uInv; uniform vec3 uCam, uSun, uSunColor, uTop, uHor; uniform float uTime, uSeed, uCover, uAmb; varying vec2 vUv;
      const float Y0 = 900., Y1 = 7000.;
      // The clouds stand 5 km and more from the lens, so they move at a time-lapse pace to read on screen: the cells
      // drift on the wind at WIND metres a second and billow at EVOLVE times the pace of the noise they are made of.
      // (At 6 m/s and the noise's own pace they moved under a pixel a second, and a held camera saw a still picture.)
      const float WIND = 300., EVOLVE = 8.;
      // Where cloud stands, from above: irregular cells (warped noise, so no grid shows) with open sky between, and how
      // tall each one has grown. Cells stand clear of the camera's path, so the lens looks across open air at them.
      vec2 cell(vec2 xz) {
        vec2 q = xz * .00031 + vec2(uSeed * 1.37, uSeed * .71);
        q += (vec2(fbm2(q * .7 + 3.1), fbm2(q * .7 + 8.7)) - .5) * 1.3;
        float c = smoothstep(.46, .8, fbm2(q));
        c *= smoothstep(5500., 9000., length(xz - vec2(uTime * WIND, 0.) - vec2(150., -900.)));   // the clear air stays put; the wind moves the cells
        float tall = mix(.25, 1., smoothstep(.3, .7, fbm2(q * .45 + 5.3)));
        return vec2(c, tall);
      }
      float cover(vec2 xz) { return cell(xz).x; }
      float density(vec3 p, bool fine) {
        float y = p.y - Y0;
        if (y < 0. || y > Y1 - Y0) return 0.;
        // The cell is looked up at a place pushed about by a 3D noise, so its sides bulge and lean with height instead of
        // rising as straight walls.
        vec3 w = p * .00055 + vec3(uSeed, 0., uTime * EVOLVE * .004);
        vec2 cv = cell(p.xz + vec2(uTime * WIND, 0.) + (vec2(vnoise(w), vnoise(w + 11.3)) - .5) * 1700.);
        if (cv.x < .01) return 0.;
        // A flat base; the tower narrows toward a rounded top whose height follows how strong the cell is.
        float top = max((Y1 - Y0) * cv.y * (.3 + .7 * cv.x), 1600.);
        float v = y / max(top, 1.);
        if (v > 1.) return 0.;
        float under = fine ? vnoise(p * .0034 + vec3(uSeed, 0., uTime * EVOLVE * .02)) : .5;
        float prof = smoothstep(0., 90., y - 50. * under) * (1. - smoothstep(.45, 1., v));
        float shape = cv.x * prof;
        vec3 q = p * .00075 + vec3(uSeed * 3.71, -uTime * EVOLVE * .006, uTime * EVOLVE * .01);
        float base = fine ? fbm5(q) : fbm3(q);
        // Remap: the cell's shape sets how much of the noise survives, so the outline stays sharp instead of thinning.
        float d = (base - (1. - shape)) / max(shape, .05);
        if (d <= 0.) return 0.;
        if (fine) {
          // Billows: a finer noise eats the edges into rounded heads, more at the tops than in the dense core.
          float det = fbm3(p * .0042 + vec3(0., uTime * EVOLVE * .03, uSeed)) * .72 + vnoise(p * .019 + vec3(uSeed, uTime * EVOLVE * .05, 0.)) * .28;
          float e = det * mix(.2, .4, v);
          d = (d - e) / (1. - e);
          if (d <= 0.) return 0.;
        }
        return clamp(d * 9., 0., 1.);
      }
      vec3 skyAt(vec3 d) {
        vec3 c = mix(uHor, uTop, pow(clamp(d.y, 0., 1.), .45));
        float s = max(dot(d, uSun), 0.);
        return c + uSunColor * (pow(s, 8.) * .1 + pow(s, 90.) * .4);
      }
      float hg(float mu, float g) { float g2 = g * g; return (1. - g2) / (12.566 * pow(1. + g2 - 2. * g * mu, 1.5)); }
      // Rain hanging under the wettest cells: slanted, streaked curtains that fade toward the ground.
      float shaft(vec3 p) {
        vec2 o = p.xz + vec2(.22, .08) * (Y0 - p.y);
        float c = smoothstep(.35, .85, cover(o + vec2(uTime * WIND, 0.)));
        if (c <= 0.) return 0.;
        float streak = fbm2(vec2(o.x * .004 + o.y * .002, p.y * .00025 - uTime * EVOLVE * .02));
        return c * smoothstep(.3, .75, streak) * smoothstep(0., Y0 * .9, p.y + 250.);
      }
      void main() {
        vec4 far = uInv * vec4(vUv * 2. - 1., 1., 1.);
        vec3 rd = normalize(far.xyz / far.w - uCam), sky = skyAt(rd), col = vec3(0.);
        float trans = 1.;
        vec3 haze = mix(uHor, uTop, .2) * .9;
        #if CLOUD_STEPS > 0
        float jitter = hash21(gl_FragCoord.xy + 13.7), mu = dot(rd, uSun);
        float phase = mix(hg(mu, .62), hg(mu, -.2), .45) * 12.566;
        // What lies at the end of the ray if no cloud is in the way: the sky, or the ground far below under haze.
        float tEnd = 42000.;
        if (rd.y < -1e-4) {
          float tg = -uCam.y / rd.y; tEnd = min(tEnd, tg);
          vec2 g = uCam.xz + rd.xz * tg;
          float shade = 1. - .75 * cover(g + uSun.xz / max(uSun.y, .2) * (Y0 + 1500.));
          float fields = fbm2(g * .0011) * .7 + fbm2(g * .0063) * .3;
          vec3 ground = vec3(.05, .056, .046) * (.45 + fields) * (uHor * .9 + uSunColor * .2 * shade);
          sky = mix(ground, haze * .72, 1. - exp(-tg * .00006));
        }
        // Under the base: the rain curtains, sampled along the open stretch before the cloud.
        float tBase = rd.y > 1e-4 ? (Y0 - uCam.y) / rd.y : 1e9;
        float tAir = min(tBase, tEnd);
        if (uCam.y < Y0) {
          float span = min(tAir, 30000.);
          for (int i = 0; i < 8; i++) {
            float t = span * (float(i) + jitter) / 8.;
            vec3 p = uCam + rd * t;
            float s = shaft(p);
            if (s > 0.) {
              float a = 1. - exp(-s * span / 8. * .00026);
              vec3 c = mix(haze * .5, haze * .9, 1. - exp(-t * .0001));
              col += trans * a * c; trans *= 1. - a;
            }
          }
        }
        float t0 = max(rd.y > 1e-4 ? (Y0 - uCam.y) / rd.y : (uCam.y > Y0 ? 0. : 1e9), 0.);
        float t1 = min(rd.y > 1e-4 ? (Y1 - uCam.y) / rd.y : (rd.y < -1e-4 ? (Y0 - uCam.y) / rd.y : 42000.), tEnd);
        if (t1 > t0) {
          float t = t0, last = 0.; bool refined = false;
          for (int i = 0; i < CLOUD_STEPS; i++) {
            float dt = ((t - t0) * (3.4 / float(CLOUD_STEPS)) + 40.) * (last > 0. ? .45 : 1.);
            vec3 p = uCam + rd * (t + dt * jitter);
            float d = density(p, true);
            // On first touching a cloud from open air, step back and come in again at a finer pace: the outline then
            // lands where the cloud starts rather than wherever the long stride happened to fall.
            if (d > .001 && !refined && dt > 60.) { refined = true; last = 1.; t = max(t - dt * .7, t0); continue; }
            last = d;
            if (d > .001) {
              // The sun's light marched through the cloud toward it: Beer's law plus a softer multiple-scatter term.
              float od = 0., reach = 45.; vec3 q = p;
              for (int j = 0; j < 6; j++) { q += uSun * reach; od += density(q, false) * reach; reach *= 1.75; }
              float hgt = clamp((p.y - Y0) / 3500., 0., 1.);
              float beer = exp(-od * .009) + .16 * exp(-od * .0025);
              float powder = 1. - exp(-d * 6.);
              // The sky lights the tops; the bases see only the dark ground under them.
              vec3 amb = mix(uHor * .045 + vec3(.002), uTop * .3 + uHor * .2, smoothstep(0., .7, hgt)) * uAmb * mix(1., .5, d);
              // Close up, the surface is lumpy: small heads catch more light than the folds between them.
              float lump = vnoise(p * .011 + vec3(uSeed, uTime * EVOLVE * .04, 0.)) * .6 + vnoise(p * .037) * .4;
              vec3 lit = (uSunColor * beer * mix(.2, 1., powder) * phase * .55 + amb) * mix(.62, 1.3, lump);
              lit = mix(lit, haze, 1. - exp(-t * .000022));
              float a = 1. - exp(-d * dt * .032);
              col += trans * a * lit; trans *= 1. - a;
              if (trans < .01) break;
            }
            t += dt;
            if (t > t1) break;
          }
        }
        #else
        // The plain tier: a layered cloud deck without the march.
        float deck = fbm3(vec3(rd.xz / max(abs(rd.y), .08) * .55, uTime * EVOLVE * .01 + uSeed));
        float a = smoothstep(.36, .7, deck) * smoothstep(-.02, .2, rd.y);
        col = mix(uHor * .3, uSunColor * .3 + uTop * .7, smoothstep(.4, .9, deck)) * a; trans = 1. - a;
        #endif
        gl_FragColor = vec4(col + sky * trans, 1.);
      }`,
    defines: { CLOUD_STEPS: quality.cloud }, depthTest: false, depthWrite: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cloud); quad.frustumCulled = false;
  const pre = new THREE.Scene(); pre.add(quad);
  const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { tMap: { value: target.texture }, uPx: { value: new THREE.Vector2(2.4 / cw, 2.4 / ch) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1., 1.); }',
    // Nine taps (a tent over the jitter's footprint): the march's per-pixel jitter averages out instead of showing as
    // stipple on the cloud edges.
    fragmentShader: `uniform sampler2D tMap; uniform vec2 uPx; varying vec2 vUv;
      void main() {
        vec3 c = vec3(0.);
        for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
          c += texture2D(tMap, vUv + vec2(float(i), float(j)) * uPx * 1.25).rgb * (i == 0 ? 2. : 1.) * (j == 0 ? 2. : 1.);
        gl_FragColor = vec4(c / 16., 1.);
      }`, depthWrite: false }));
  backdrop.frustumCulled = false; backdrop.renderOrder = -10; scene.add(backdrop);
  addAir(scene, shot, quality, {}, updates);
  const C = DEFAULTS.clouds, subject = addSubject(scene, shot, light, { pos: [8, 244, -40], scale: 30 }, ctxOf, disposers);
  const still = new THREE.Vector3(...C.anchor), inverse = new THREE.Matrix4();
  return { scene, radius: C.radius, anchor: () => subject ? subject.anchor() : still, marching,
    fog: { color: light.horColor.clone().multiplyScalar(.9), fog: .02, mist: 0, base: 0, falloff: 0, noiseScale: .02, noise: .5, wind: [1, 0, .4], scatter: .25, maxDist: 60, skyDist: 9 },
    update: ctx => { subject?.update(ctx); for (const f of updates) f(ctx); },
    prepass: ctx => {
      inverse.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse).invert();
      cloud.uniforms.uInv.value.copy(inverse); cloud.uniforms.uCam.value.copy(ctx.camera.position); cloud.uniforms.uTime.value = ctx.t + 20;
      ctx.renderer.setRenderTarget(target); ctx.renderer.render(pre, flat);
    },
    dispose: () => { target.dispose(); cloud.dispose(); quad.geometry.dispose(); backdrop.geometry.dispose(); backdrop.material.dispose(); for (const d of disposers) d(); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Spiral galaxy: stars as GPU points on two logarithmic arms around a warm bulge, turning (faster near the middle), over a
// faint disc of unresolved light with dust lanes, in front of a far star field. A table-top model a few metres across,
// so the lens's depth of field works on it: each star grows into a bokeh disc by its own distance from the focus plane.
function galaxyWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [];
  const random = seeded(shot.seed * 7919 + 17), count = Math.round(240000 * quality.stars);
  const tint = shot.tint ? new THREE.Color(shot.tint) : null;
  const shade = (c, amount) => tint ? c.lerp(tint, amount) : c;
  const polar = new Float32Array(count * 3), colors = new Float32Array(count * 3), sizes = new Float32Array(count);
  const ARMS = 2, PITCH = .52, c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const pick = random();
    let r, theta, y, bright = 1;
    if (pick < .1) {            // the bulge
      r = Math.abs(gauss(random)) * .3; theta = random() * Math.PI * 2; y = gauss(random) * .16 * Math.exp(-r * 1.4);
      c.setRGB(1, .7 + random() * .1, .38 + random() * .12); shade(c, .25); bright = .32;
    } else if (pick < .8) {    // the arms
      r = .25 + -Math.log(1 - random() * .97) * .85; if (r > 3.3) r = .3 + random() * 3;
      const arm = Math.floor(random() * ARMS), width = .12 + .06 * r;
      theta = arm * Math.PI * 2 / ARMS + Math.log(r / .25) / PITCH + gauss(random) * width / Math.max(.4, r);
      y = gauss(random) * .035 * (1 + .3 * r);
      const young = random();
      if (young > .93) { c.setRGB(1, .35, .55); bright = 1.5; }             // pink star-forming knots
      else if (young > .4) c.setRGB(.42, .6, 1);
      else c.setRGB(1, .86, .7);
      shade(c, .5);
    } else {                    // the disc between the arms
      r = .2 + Math.sqrt(random()) * 3.2; theta = random() * Math.PI * 2; y = gauss(random) * .05;
      c.setRGB(.85, .82, .9); shade(c, .45); bright = .6;
    }
    polar.set([r, theta, y], i * 3);
    const lum = bright * (.14 + Math.pow(random(), 5) * 3);
    colors.set([c.r * lum, c.g * lum, c.b * lum], i * 3);
    sizes[i] = .0035 + Math.pow(random(), 7) * .012;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(polar, 3));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  const optics = { uFocus: { value: 1 }, uCocK: { value: 0 }, uMaxCoc: { value: 1 }, uResY: { value: 1 }, uProjY: { value: 1 } };
  const starMaterial = new THREE.ShaderMaterial({
    uniforms: { ...optics, uTime: { value: 0 }, uGain: { value: 1 } },
    vertexShader: `attribute vec3 aColor; attribute float aSize; uniform float uTime, uFocus, uCocK, uMaxCoc, uResY, uProjY, uGain; varying vec3 vColor;
      void main() {
        float r = position.x, a = position.y - uTime * .22 / (.35 + r);
        vec4 mv = modelViewMatrix * vec4(r * cos(a), position.z, r * sin(a), 1.);
        float dist = max(-mv.z, 1e-4), coc = min(uCocK * abs(dist - uFocus) / dist * .5, uMaxCoc);
        float size = aSize * uProjY * uResY * .5 / dist, radius = max(size + coc, .9);
        gl_PointSize = radius * 2.;
        vColor = aColor * uGain * min(1., size * size / (radius * radius)) * .26;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying vec3 vColor; void main() { float d = length(gl_PointCoord - .5) * 2.; float a = smoothstep(1., .6, d); if (a < .003) discard; gl_FragColor = vec4(vColor * a, 1.); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const stars = new THREE.Points(geometry, starMaterial); stars.frustumCulled = false; stars.renderOrder = 2;
  // The disc of unresolved light: the same spiral as a smooth field, with dust lanes on the inner edge of each arm.
  const hazeColor = shade(new THREE.Color(.36, .44, .8), .7), coreColor = shade(new THREE.Color(1, .74, .46), .3);
  const haze = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 8.4), new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uArm: { value: hazeColor }, uCore: { value: coreColor }, uSeed: { value: shot.seed % 53 } },
    vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `${NOISE} uniform float uTime, uSeed; uniform vec3 uArm, uCore; varying vec2 vP;
      void main() {
        float r = length(vP), a = atan(vP.y, vP.x) + uTime * .22 / (.35 + r);
        float spiral = cos(${ARMS}. * (a - log(max(r, .02) / .25) / ${PITCH.toFixed(2)}));
        float arm = pow(.5 + .5 * spiral, 2.2), lane = pow(.5 + .5 * cos(${ARMS}. * (a - log(max(r, .02) / .25) / ${PITCH.toFixed(2)}) + .95), 6.);
        vec3 q = vec3(vP * 2.4, uSeed);
        float cloud = fbm3(q + vec3(cos(a), sin(a), 0.) * .6), dust = fbm3(q * 2.7 + 5.);
        float disc = exp(-r * 1.25) * smoothstep(3.9, 2.4, r);
        vec3 c = uArm * disc * (.1 + arm * 1.25) * (.45 + cloud * 1.1);
        c *= 1. - lane * smoothstep(.25, .9, dust) * .78 * smoothstep(.15, .5, r);
        c += uCore * (exp(-r * r * 9.) * 1. + exp(-r * 3.2) * .22);
        gl_FragColor = vec4(c * .9, 1.);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
  haze.rotation.x = -Math.PI / 2; haze.renderOrder = 1; haze.frustumCulled = false;
  const disc = new THREE.Group(); disc.add(haze, stars);
  disc.rotation.set(.62, 0, .2); scene.add(disc);
  // The far field.
  const farCount = Math.round(7000 * quality.stars), far = new Float32Array(farCount * 3), farColor = new Float32Array(farCount * 3), farSize = new Float32Array(farCount);
  for (let i = 0; i < farCount; i++) {
    const z = random() * 2 - 1, a = random() * Math.PI * 2, s = Math.sqrt(1 - z * z), lum = .15 + Math.pow(random(), 9) * 5, warm = random();
    far.set([s * Math.cos(a) * 90, z * 90, s * Math.sin(a) * 90], i * 3);
    farColor.set([lum * (.8 + .2 * warm), lum * .88, lum * (1 - .25 * warm)], i * 3); farSize[i] = .05 + random() * .07;
  }
  const farGeometry = new THREE.BufferGeometry();
  farGeometry.setAttribute('position', new THREE.BufferAttribute(far, 3)); farGeometry.setAttribute('aColor', new THREE.BufferAttribute(farColor, 3)); farGeometry.setAttribute('aSize', new THREE.BufferAttribute(farSize, 1));
  const farMaterial = new THREE.ShaderMaterial({ uniforms: { ...optics, uGain: { value: 1 } },
    vertexShader: `attribute vec3 aColor; attribute float aSize; uniform float uFocus, uCocK, uMaxCoc, uResY, uProjY, uGain; varying vec3 vColor;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.); float dist = max(-mv.z, 1e-4), coc = min(uCocK * abs(dist - uFocus) / dist * .5, uMaxCoc);
        float size = aSize * uProjY * uResY * .5 / dist, radius = max(size + coc, .9); gl_PointSize = radius * 2.;
        vColor = aColor * uGain * min(1., size * size / (radius * radius)) * 5.; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: starMaterial.fragmentShader, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const field = new THREE.Points(farGeometry, farMaterial); field.frustumCulled = false; field.renderOrder = 0; scene.add(field);
  addAir(scene, shot, quality, {}, updates);
  const G = DEFAULTS.galaxy, subject = addSubject(scene, shot, light, { pos: [0, .68, 5.3], scale: 1, slide: 2.6 }, ctxOf, disposers);
  const still = new THREE.Vector3(...G.anchor);
  return { scene, radius: G.radius, anchor: () => subject ? subject.anchor() : still, fog: null, skyInFocus: true,
    update: ctx => {
      const t = ctx.t + 30;
      starMaterial.uniforms.uTime.value = t; haze.material.uniforms.uTime.value = t;
      disc.rotation.y = -t * .035;
      for (const m of [starMaterial, farMaterial]) {
        m.uniforms.uFocus.value = ctx.focus; m.uniforms.uCocK.value = ctx.cocK; m.uniforms.uMaxCoc.value = ctx.maxCoc * 1.5; m.uniforms.uResY.value = ctx.H;
        m.uniforms.uProjY.value = 1 / Math.tan(ctx.camera.fov * Math.PI / 360);
      }
      subject?.update(ctx); for (const f of updates) f(ctx);
    },
    dispose: () => { geometry.dispose(); starMaterial.dispose(); haze.geometry.dispose(); haze.material.dispose(); farGeometry.dispose(); farMaterial.dispose(); for (const d of disposers) d(); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Macro eye, life size (metres), shot like a macro photograph: the globe with a cornea that bulges from it, the iris a
// recessed disc seen through that cornea (each ray is refracted at the surface and meets the iris where it really
// lies, so the iris slides under the reflections as the lens moves), its stroma drawn as fibres with crypts, a collarette,
// contraction furrows and a dark limbal ring, and a pupil that is a hole. Everything wet reflects the same room: a soft
// window at the key light, a fill, the dark around them. The "rings of light" are light moving out through the iris's
// fibres, not lines drawn on top. Lids are part of a face-sized sphere with the almond opening cut out, and lashes.
const LIDS = /* glsl */`
uniform float uOpen;
const float LID_W = .0111;
float lidUpper(float x) { float k = clamp(1. - (x / LID_W) * (x / LID_W), 0., 1.); return .0051 * uOpen * pow(k, .5) + x * .04 + .0003; }
float lidLower(float x) { float k = clamp(1. - (x / LID_W) * (x / LID_W), 0., 1.); return -.0052 * (.6 + .4 * uOpen) * pow(k, .62) + x * .04 + .0001; }`;
// The skin around the eye as a height field: the lids wrap the globe a little over a millimetre proud of it, they round
// off at the opening, and blend into a face that falls back toward the corners and rises to the brow; a fold sits above the
// upper lid's crease.
const SKIN = /* glsl */`
float lidGap(vec2 q) { float up = lidUpper(q.x), lo = lidLower(q.x);
  return abs(q.x) < LID_W ? (q.y > up ? q.y - up : q.y < lo ? lo - q.y : 0.) : length(vec2(abs(q.x) - LID_W, q.y - q.x * .04)); }
float skinZ(vec2 q) {
  float z = .006 + .0068 * exp(-(q.x * q.x / .000156 + q.y * q.y / .000121)) + .0025 * smoothstep(.006, .04, q.y) - .0008 * smoothstep(-.01, -.04, q.y) - .0012 * smoothstep(.01, .045, abs(q.x));
  float crease = lidUpper(q.x) + .0043 + abs(q.x) * .07, across = smoothstep(LID_W * 1.5, LID_W * .2, abs(q.x));
  z -= .00055 * exp(-pow((q.y - crease) / .0008, 2.)) * across;
  z += .0005 * smoothstep(crease, crease + .003, q.y) * smoothstep(crease + .014, crease + .004, q.y) * across;
  z -= .0006 * pow(smoothstep(.0013, 0., lidGap(q)), 2.);
  return z;
}`;
function skinZ(x, y) {      // the same height field in JS (uOpen = 1)
  const W = .0111, k0 = Math.max(0, 1 - (x / W) ** 2), up = .0051 * k0 ** .5 + x * .04 + .0003, lo = -.0052 * k0 ** .62 + x * .04 + .0001;
  let z = .006 + .0068 * Math.exp(-(x * x / .000156 + y * y / .000121)) + .0025 * smooth(.006, .04, y) - .0008 * smooth(-.01, -.04, y) - .0012 * smooth(.01, .045, Math.abs(x));
  const crease = up + .0043 + Math.abs(x) * .07, across = smooth(W * 1.5, W * .2, Math.abs(x));
  z -= .00055 * Math.exp(-(((y - crease) / .0008) ** 2)) * across;
  z += .0005 * smooth(crease, crease + .003, y) * smooth(crease + .014, crease + .004, y) * across;
  const gap = Math.abs(x) < W ? (y > up ? y - up : y < lo ? lo - y : 0) : Math.hypot(Math.abs(x) - W, y - x * .04);
  return z - .0006 * smooth(.0013, 0, gap) ** 2;
}
// The room every wet surface reflects (world directions): a big soft window at the key light, a small fill, dim walls.
const EYE_ENV = /* glsl */`
uniform vec3 uSun, uSunColor;
vec3 room(vec3 rf) {
  vec3 bz = normalize(uSun), bx = normalize(cross(vec3(0., 1., 0.), bz)), by = cross(bz, bx);
  float f = dot(rf, bz);
  vec2 w = vec2(dot(rf, bx), dot(rf, by)) / max(f, 1e-3);
  vec2 q = abs(w) / vec2(.15, .2);
  float s = pow(pow(q.x, 5.) + pow(q.y, 5.), .2) - 1.;
  float window = step(0., f) * smoothstep(.22, -.12, s) * (.7 + .3 * smoothstep(-.3, .3, w.y));
  vec3 fz = normalize(vec3(-.8, .12, .58));
  float fill = smoothstep(.96, .995, dot(rf, fz));
  vec3 walls = mix(vec3(.03, .028, .026), vec3(.3, .3, .32), smoothstep(-.5, .8, rf.y)) * (.7 + .3 * smoothstep(-.6, .6, rf.x));
  float halo = step(0., f) * smoothstep(1.2, 0., s) * .6;
  return uSunColor * (window * 6.5 + halo * .5) + vec3(.55, .62, .75) * fill * 2. + walls;
}`;
function eyeWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [], R = .012, RI = .0059;
  scene.background = new THREE.Color(.004, .003, .003);
  const iris = new THREE.Color(shot.tint || '#2f6fb5');
  const shared = { uOpen: { value: 1 }, uSun: { value: light.dir }, uSunColor: { value: light.sunColor }, uTime: { value: 0 } };
  // The cornea: a sphere of radius RC meeting the globe at the limbus (radius RI), standing about a millimetre proud.
  const RC = .0078, ZS = Math.sqrt(R * R - RI * RI), ZC = ZS - Math.sqrt(RC * RC - RI * RI), ZI = ZS - .0006;
  const globe = new THREE.Mesh(new THREE.SphereGeometry(R, 160, 120), new THREE.ShaderMaterial({
    uniforms: { ...shared, uIris: { value: iris }, uRing: { value: new THREE.Color(.5, .9, 1) }, uPupil: { value: .3 }, uRings: { value: 1 }, uCamObj: { value: new THREE.Vector3() }, uRot: { value: new THREE.Matrix3() } },
    vertexShader: `varying vec3 vObj, vWorld;
      const float RI = ${RI}, RC = ${RC}, ZC = ${ZC};
      void main() {
        vec3 p = position;
        float r = length(p.xy);
        if (p.z > 0.) p.z = max(p.z, mix(p.z, ZC + sqrt(max(RC * RC - r * r, 0.)), smoothstep(RI * 1.12, RI * .96, r)));
        vObj = p; vec4 w = modelMatrix * vec4(p, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `${NOISE}${LIDS}${EYE_ENV}
      uniform vec3 uIris, uRing, uCamObj; uniform mat3 uRot; uniform float uTime, uPupil, uRings; varying vec3 vObj, vWorld;
      const float R = ${R}, RI = ${RI}, RC = ${RC}, ZC = ${ZC}, ZI = ${ZI};
      float lines(float v, float w) { return smoothstep(w, 0., abs(v - .5)); }
      // The iris at a point h of its plane (object space): stroma fibres, crypts, collarette, furrows, limbal ring.
      vec3 irisAt(vec2 h, vec3 L, out float fibreOut) {
        float r = length(h) / RI, a = atan(h.y, h.x), t = clamp((r - uPupil) / (1. - uPupil), 0., 1.);
        vec2 ring = vec2(cos(a), sin(a));
        float warp = vnoise(vec3(ring * 4., t * 3.5)) - .5, warp2 = vnoise(vec3(ring * 13., t * 6. + 4.)) - .5;
        vec2 wr = ring + vec2(-ring.y, ring.x) * (warp * .05 + warp2 * .02);
        float f1 = vnoise(vec3(wr * 52., t * 2.6)), f2 = vnoise(vec3(wr * 125., t * 4.5 + 7.)), f3 = vnoise(vec3(wr * 20., t * 1.6 + 3.));
        float clump = vnoise(vec3(ring * 6., t * 2. + 11.));
        float fibre = smoothstep(.12, .95, f1 * .42 + f2 * .28 + f3 * .3) * (.65 + .5 * clump);
        fibreOut = fibre;
        float collar = .27 + .07 * (vnoise(vec3(ring * 5., 1.)) - .5) + .025 * (vnoise(vec3(ring * 17., 3.)) - .5) + .012 * sin(a * 23. + warp * 5.);
        float inner = smoothstep(collar + .05, collar - .05, t);
        float crypt = smoothstep(.64, .78, vnoise(vec3(wr * 15., t * 5.5 + 2.))) * smoothstep(collar - .04, collar + .05, t) * smoothstep(.72, .45, t);
        crypt = max(crypt, smoothstep(.7, .82, vnoise(vec3(wr * 26., t * 4. + 9.))) * smoothstep(.8, .3, t) * .6);
        float furrow = smoothstep(.55, .8, vnoise(vec3(ring * 4., 5.))) * lines(fract(t * 7. + vnoise(vec3(ring * 8., 2.)) * .6), .16) * smoothstep(.55, .8, t) * .6;
        vec3 grey = vec3(.3, .35, .4);
        vec3 deep = mix(uIris, grey, .4) * .1 + vec3(.002, .003, .004);
        vec3 stroma = mix(uIris * .65, grey, .62);
        vec3 c = mix(deep, stroma, fibre);
        c = mix(c, vec3(.1, .068, .036) * (.25 + 1.3 * fibre) * (.6 + .8 * f3), inner * .75 * smoothstep(.0, .08, t));   // amber-brown around the pupil
        c = mix(c, stroma * (.6 + .5 * f1), smoothstep(.03, .0, abs(t - collar)) * .18);                         // the collarette, a raised ridge
        c *= 1. - crypt * .82;
        c *= 1. - furrow * .35;
        c = mix(c, vec3(.012, .016, .028), smoothstep(.78, .99, t));                                               // the limbal ring
        c = mix(c, vec3(.03, .015, .01), smoothstep(.06, .0, t));                                                  // the pupil's ruff
        // Relief: fibres stand up, crypts sink. The iris is a shallow cone toward the pupil, lit through the cornea.
        vec3 bowl = normalize(vec3(h / RI * .25 + vec2(-ring.y, ring.x) * (f1 - f2) * 1.1 + ring * (f3 - .5) * .6, 1.));
        float lit = max(dot(bowl, L), 0.) * .95 + .1;
        // Rings of light moving out through the fibres.
        float glow = 0.;
        for (int k = 0; k < 3; k++) {
          float ph = fract(float(k) / 3. + uTime * .07), at = mix(.04, 1., ph);
          glow += exp(-pow((t - at) / .032, 2.)) * sin(3.14159 * ph);
        }
        vec3 col = c * uSunColor * lit * .62 + uRing * glow * uRings * fibre * fibre * (1. - crypt) * .3 * smoothstep(.0, .05, t);
        float hole = smoothstep(uPupil - .012, uPupil + .006, r);
        return mix(vec3(.0035, .0025, .0025) + vec3(.012, .002, .001) * smoothstep(uPupil, 0., r), col, hole);
      }
      void main() {
        vec3 p = vObj; float rxy = length(p.xy), front = step(0., p.z);
        float onCornea = front * smoothstep(RI * 1.03, RI * .97, rxy);
        vec3 nS = p / R, nC = (p - vec3(0., 0., ZC)) / RC;
        vec3 n = normalize(mix(nS, nC, onCornea));
        vec3 dir = normalize(p - uCamObj);
        vec3 Lw = normalize(uSun), L = normalize(Lw * uRot);
        // Sclera: off-white, cooler at the limbus, pinker toward the corners, with fine branching vessels.
        float edge = smoothstep(RI * 1.05, RI * 2.1, rxy);
        vec3 sclera = mix(vec3(.62, .64, .68), vec3(.78, .74, .67), smoothstep(RI, RI * 1.5, rxy)) * (.92 + .16 * fbm3(p * 400. + 7.));
        sclera = mix(sclera, vec3(.74, .52, .47), smoothstep(RI * 1.4, R * .95, abs(p.x)) * .55);
        float v1 = lines(fbm3(p * 260. + 3.), .03) * smoothstep(.15, .45, vnoise(p * 420.)), v2 = lines(fbm3(p * 650. + 11.), .035) * smoothstep(.2, .5, vnoise(p * 900. + 5.));
        float v3 = lines(fbm3(p * 1500. + 23.), .04) * smoothstep(.3, .6, vnoise(p * 1800. + 2.));
        float vessel = (v1 * .9 + v2 * .65 + v3 * .4) * edge * (.45 + .55 * smoothstep(RI * 1.4, R * .85, abs(p.x)));
        sclera = mix(sclera, vec3(.58, .17, .14), clamp(vessel, 0., 1.) * .6);
        sclera = mix(sclera, vec3(.7, .5, .45), smoothstep(.45, .8, fbm3(p * 180.)) * edge * .25);
        sclera *= mix(1., .62, smoothstep(RI * 1.5, R * .98, abs(p.x)));
        float wrap = max(dot(n, L) * .55 + .45, 0.);
        vec3 col = sclera * (uSunColor * wrap * .3 + .045);
        // Through the cornea to the iris: refract, then meet the iris plane where it lies.
        if (onCornea > 0.) {
          vec3 refr = refract(dir, n, 1. / 1.376);
          float s = (ZI - p.z) / min(refr.z, -1e-3);
          vec3 h = p + refr * max(s, 0.);
          float fibre, r = length(h.xy) / RI;
          vec3 iris = irisAt(h.xy, L, fibre);
          // The limbus is soft: the cornea's edge turns grey-blue and hazy over the last fraction of a millimetre.
          iris = mix(iris, sclera * (uSunColor * .2 + .04) * vec3(.85, .9, 1.), smoothstep(.97, 1.07, r));
          iris = mix(iris, vec3(.22, .25, .3) * .25, smoothstep(.9, 1., rxy / RI) * .35);
          col = mix(col, iris, onCornea);
        }
        // The lids' shade on the eye: the upper lid shadows more, from above.
        float gapU = lidUpper(p.x) - p.y, gapL = p.y - lidLower(p.x);
        col *= mix(.06, 1., smoothstep(-.0004, .0026, gapU)) * mix(.3, 1., smoothstep(-.0004, .0014, gapL)) * mix(.6, 1., smoothstep(.0, .0045, min(gapU, gapL * 1.6)));
        // The wet surface: the room in a tear film (Fresnel, cornea and sclera alike), the surface a little uneven.
        vec3 nw = normalize(uRot * normalize(n + (vec3(vnoise(p * 2400.), vnoise(p * 2400. + 7.), 0.) - .5) * (.012 + .03 * (1. - onCornea))));
        vec3 vw = normalize(cameraPosition - vWorld), rf = reflect(-vw, nw);
        float fres = .025 + .975 * pow(1. - max(dot(nw, vw), 0.), 5.);
        float lidShade = smoothstep(-.0002, .0025, gapU) * smoothstep(-.0002, .0012, gapL);
        col += room(rf) * fres * mix(.25, 1., lidShade);
        gl_FragColor = vec4(col, 1.);
      }` }));
  globe.onBeforeRender = (r, s, camera) => { globe.material.uniforms.uRot.value.setFromMatrix4(globe.matrixWorld); globe.material.uniforms.uCamObj.value.copy(camera.position); globe.worldToLocal(globe.material.uniforms.uCamObj.value); };
  // Flesh behind the corners of the opening.
  const flesh = new THREE.Mesh(new THREE.SphereGeometry(R * 1.3, 48, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(.15, .062, .055) }));
  flesh.position.z = -R * .55;
  // The lids and the skin around them: a face-sized sphere, the almond opening discarded.

  const skin = new THREE.Color(shot.subject.color || '#b9866b');
  const lids = new THREE.Mesh(new THREE.PlaneGeometry(.09, .066, 360, 264), new THREE.ShaderMaterial({
    uniforms: { ...shared, uSkin: { value: skin } },
    vertexShader: `${LIDS}${SKIN} varying vec3 vObj, vNormal;
      void main() {
        vec2 q = position.xy; const float e = .00012;
        vec3 p = vec3(q, skinZ(q));
        vNormal = normalize(vec3(skinZ(q - vec2(e, 0.)) - skinZ(q + vec2(e, 0.)), skinZ(q - vec2(0., e)) - skinZ(q + vec2(0., e)), 2. * e));
        vec4 w = modelMatrix * vec4(p, 1.); vObj = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `${NOISE}${LIDS}${EYE_ENV}
      uniform vec3 uSkin; varying vec3 vObj, vNormal;
      float ggx(vec3 n, vec3 h, float a) { float a2 = a * a, d = max(dot(n, h), 0.); d = d * d * (a2 - 1.) + 1.; return a2 / (3.14159 * d * d); }
      void main() {
        float up = lidUpper(vObj.x), lo = lidLower(vObj.x), inside = step(abs(vObj.x), LID_W);
        if (inside > .5 && vObj.y < up && vObj.y > lo) discard;
        float d = inside > .5 ? min(abs(vObj.y - up), abs(vObj.y - lo)) : length(vec2(abs(vObj.x) - LID_W, vObj.y - vObj.x * .05));
        bool upper = vObj.y > vObj.x * .05;
        // Fine lines: along the lids (parallel to the margin), and fanning out from the outer corner.
        float along = upper ? vObj.y - up : lo - vObj.y;
        float lineNoise = vnoise(vObj * vec3(900., 1400., 900.));
        float fold = .5 * sin(along * 6283. / .5 + lineNoise * 6.) * smoothstep(.0005, .0018, d) * smoothstep(.006, .0025, d) * smoothstep(.45, .8, vnoise(vObj * vec3(400., 1100., 400.)));
        vec3 bump = (vec3(fbm3(vObj * 2600.), fbm3(vObj * 2600. + 9.), 0.) - .5) * .22 + (vec3(fbm3(vObj * 600.), fbm3(vObj * 600. + 5.), 0.) - .5) * .2 + vec3(0., fold * .14, 0.);
        float pores = smoothstep(.6, .85, vnoise(vObj * 9000.)) * .5;
        vec3 n = normalize(vNormal + bump);
        float crease = smoothstep(.0011, 0., abs(vObj.y - (up + .0042 + abs(vObj.x) * .08))) * step(0., vObj.y - up) * smoothstep(LID_W * 1.35, LID_W * .8, abs(vObj.x));
        vec3 base = mix(uSkin, vec3(dot(uSkin, vec3(.3, .55, .15))), .25);
        vec3 c = base * (.9 + .14 * fbm3(vObj * 400.)) * (1. - pores * .12);
        c = mix(c, base * vec3(1.08, .78, .74), smoothstep(.006, .0, d) * .6);                // redder toward the margins
        c = upper ? c * mix(1., .35, smoothstep(.0007, .0001, d)) : mix(c, base * vec3(1.05, .74, .72), smoothstep(.0009, .0001, d) * (.6 + .3 * vnoise(vObj * 2000.)));   // lash line, wet margin
        c *= 1. - crease * .45 - fold * .04;
        c *= mix(.6, 1., smoothstep(0., .0035, d));
        vec3 L = normalize(uSun), v = normalize(cameraPosition - vObj);
        vec3 wrapD = clamp((vec3(dot(n, L)) + vec3(.45, .25, .18)) / vec3(1.45, 1.25, 1.18), 0., 1.);
        vec3 col = c * (uSunColor * wrapD * .32 + .03);
        float fres = .028 + .972 * pow(1. - max(dot(n, v), 0.), 5.);
        col += uSunColor * (ggx(n, normalize(v + L), .45) * .75 + ggx(n, normalize(v + L), .3) * .25) * max(dot(n, L), 0.) * fres * .22;
        // The tear line along the margin catches the room.
        col += upper ? vec3(0.) : room(reflect(-v, normalize(vNormal + vec3(0., -.55, .2)))) * smoothstep(.00028, .00005, d) * .09;
        gl_FragColor = vec4(col, 1.);
      }`, side: THREE.DoubleSide }));
  // Lashes: one curved tapering hair, instanced along both lids, in small clumps that curl up (upper) or down (lower).
  const hairCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, .1, .9), new THREE.Vector3(0, .8, 1.15));
  const hair = new THREE.TubeGeometry(hairCurve, 12, 1, 6, false), hp = hair.attributes.position;
  for (let i = 0; i < hp.count; i++) {       // taper: the tube's radius shrinks along its length (v runs along the curve)
    const along = hair.attributes.uv.getX(i), centre = hairCurve.getPoint(along), k = (1 - along * .9) * .012;
    hp.setXYZ(i, centre.x + (hp.getX(i) - centre.x) * k, centre.y + (hp.getY(i) - centre.y) * k, centre.z + (hp.getZ(i) - centre.z) * k);
  }
  const lashCount = Math.round(130 * Math.max(.5, quality.particles)), lashes = new THREE.InstancedMesh(hair, new THREE.MeshBasicMaterial({ color: new THREE.Color(.02, .013, .009) }), lashCount);
  const random = seeded(shot.seed * 31 + 5), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const lidU = x => { const k = Math.max(0, 1 - (x / .0111) ** 2); return .0051 * k ** .5 + x * .04 + .0003; }, lidL = x => { const k = Math.max(0, 1 - (x / .0111) ** 2); return -.0052 * k ** .62 + x * .04 + .0001; };
  for (let i = 0, clump = 0, cx = 0, tilt = 0; i < lashCount; i++) {
    const upper = i < lashCount * .8;
    if (i % 3 === 0) { cx = (random() * 2 - 1) * .0102; clump = random(); tilt = (random() - .5) * .16; }
    const x = Math.max(-.0106, Math.min(.0106, cx + (random() - .5) * .0016)), y = upper ? lidU(x) : lidL(x), edge = (x / .0111) ** 2;
    const z = skinZ(x, y);
    const length = (upper ? .0058 : .0028) * (.6 + random() * .5 + clump * .15) * (1 - .45 * edge);
    e.set(upper ? .05 + random() * .3 : -.1 + random() * .3, (random() - .5) * .5, (upper ? 0 : Math.PI) - x * 62 * (upper ? 1 : -1) + tilt + (random() - .5) * .14);
    q.setFromEuler(e);
    lashes.setMatrixAt(i, m.compose(new THREE.Vector3(x, y + (upper ? .00015 : -.0001), z - .0003), q, new THREE.Vector3(length, length, length)));
  }
  lashes.instanceMatrix.needsUpdate = true; lashes.frustumCulled = false;
  scene.add(flesh, globe, lids, lashes);
  addAir(scene, shot, quality, { dust: .05 }, updates);
  const E = DEFAULTS.eye, still = new THREE.Vector3(...E.anchor);
  return { scene, radius: E.radius, anchor: () => still, fog: null,
    update: ctx => {
      const t = ctx.t + 10;
      shared.uTime.value = t;
      globe.material.uniforms.uPupil.value = .3 - .05 * smooth(0, 1, ctx.u) + Math.sin(t * 1.3) * .006;
      globe.rotation.set(Math.sin(t * .7) * .012, Math.sin(t * .53 + 1) * .016, 0);
      for (const f of updates) f(ctx);
    },
    dispose: () => { for (const o of [globe, flesh, lids]) { o.geometry.dispose(); o.material.dispose(); } hair.dispose(); lashes.material.dispose(); lashes.dispose(); for (const d of disposers) d(); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Twilight river: a slow meandering river between low banks of conifer silhouettes under a dusk sky. The water mirrors
// the world: the banks, trees and sky are drawn once upside down into a buffer (prepass) and the water looks them up
// through its ripples.
function riverWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [], random = seeded(shot.seed * 131 + 3);
  const sky = skyDome(light); sky.material.uniforms.uScale.value = 8000; sky.material.uniforms.uGlow.value = 1.; scene.add(sky);
  const centre = z => (16 * Math.sin(z * .0085 + 1.1) + 9 * Math.sin(z * .021)) * smooth(60, -260, z), half = z => 17 + 5 * Math.sin(z * .013 + 2);
  const bump = (x, z) => Math.sin(x * .05 + 1.3) * Math.cos(z * .041) * 1.2 + Math.sin(x * .013 + z * .017) * 3.2 + Math.sin(x * .11 + z * .09) * .35;
  const ground = (x, z) => {
    const d = Math.abs(x - centre(z)) - half(z);
    return d < 0 ? Math.max(-.6, d * .12) : (1 - Math.exp(-d * .05)) * 3.2 + Math.max(0, bump(x, z)) * smooth(2, 40, d) + smooth(120, 520, d) * 46 + .12;
  };
  const world = new THREE.Group();
  const land = new THREE.PlaneGeometry(1400, 2400, 220, 300);
  land.rotateX(-Math.PI / 2); land.translate(0, 0, -1000);
  const lp = land.attributes.position;
  for (let i = 0; i < lp.count; i++) lp.setY(i, ground(lp.getX(i), lp.getZ(i)));
  land.computeVertexNormals();
  const landMaterial = new THREE.MeshLambertMaterial({ color: new THREE.Color(.012, .016, .014), side: THREE.DoubleSide });
  world.add(new THREE.Mesh(land, landMaterial));
  // Conifers: a trunk and five tiers of drooping cones, each tier one instanced mesh sharing the trees' placements.
  const treeMaterial = new THREE.MeshLambertMaterial({ color: new THREE.Color(.006, .011, .009), side: THREE.DoubleSide });
  const count = Math.round(1500 * Math.max(.4, quality.particles)), placements = [];
  for (let i = 0; i < count; i++) {
    const z = 150 - Math.pow(random(), 1.35) * 1900, side = random() < .5 ? -1 : 1, d = 1.5 + Math.pow(random(), 2.2) * 260;
    const x = centre(z) + side * (half(z) + d), h = (8 + random() * 15) * (1 + .5 * smooth(60, 300, d));
    placements.push({ x, y: ground(x, z) - .3, z, h, w: h * (.17 + random() * .09), turn: random() * 6.28, lean: (random() - .5) * .06 });
  }
  const tiers = [[.0, .16, .05, 8], [.12, .44, .5, 9], [.3, .36, .42, 9], [.47, .3, .34, 8], [.62, .26, .25, 8], [.76, .26, .15, 7]];   // [from, height, radius, sides] of the tree's height
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), geometries = [land];
  tiers.forEach(([from, height, radius, sides], k) => {
    const g = k === 0 ? new THREE.CylinderGeometry(.03, .05, height, 6) : new THREE.ConeGeometry(radius, height, sides, 1, true);
    g.translate(0, from + height / 2, 0); geometries.push(g);
    const mesh = new THREE.InstancedMesh(g, treeMaterial, count);
    placements.forEach((p, i) => { e.set(p.lean, p.turn + k * .7, p.lean * .6); q.setFromEuler(e); mesh.setMatrixAt(i, m.compose(new THREE.Vector3(p.x, p.y, p.z), q, new THREE.Vector3(p.w * 2, p.h, p.w * 2))); });
    mesh.instanceMatrix.needsUpdate = true; mesh.frustumCulled = false; world.add(mesh);
  });
  scene.add(world);
  scene.add(new THREE.HemisphereLight(light.topColor.clone().multiplyScalar(2).addScalar(.02), new THREE.Color(0, 0, 0), 3));
  const back = new THREE.DirectionalLight(light.sunColor, .5); back.position.copy(light.dir); scene.add(back);
  const rw = Math.round(ctxOf.w * Math.min(1, ctxOf.ss)), rh = Math.round(ctxOf.h * Math.min(1, ctxOf.ss));
  const mirror = new THREE.WebGLRenderTarget(rw, rh, { type: ctxOf.floatType });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(1400, 2400).rotateX(-Math.PI / 2).translate(0, 0, -1000), new THREE.ShaderMaterial({
    uniforms: { tMirror: { value: mirror.texture }, uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 }, uDeep: { value: new THREE.Color(.004, .009, .014) }, uSun: { value: light.dir }, uSunColor: { value: light.sunColor } },
    vertexShader: 'varying vec3 vWorld; void main() { vec4 w = modelMatrix * vec4(position, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `${NOISE} uniform sampler2D tMirror; uniform vec2 uRes; uniform float uTime; uniform vec3 uDeep, uSun, uSunColor; varying vec3 vWorld;
      float wave(vec2 p) { return vnoise2(p * .55 + vec2(.1, uTime * .5)) * .55 + vnoise2(p * 1.7 + vec2(uTime * .22, uTime * .7)) * .3 + vnoise2(p * 4.6 - vec2(0., uTime * .9)) * .15; }
      void main() {
        vec2 p = vWorld.xz; float dist = length(vWorld - cameraPosition), e = .12;
        float h = wave(p), hx = wave(p + vec2(e, 0.)), hz = wave(p + vec2(0., e));
        float calm = 1. / (1. + dist * .035);
        vec3 n = normalize(vec3((h - hx) / e * .16 * calm, 1., (h - hz) / e * .16 * calm));
        vec3 v = normalize(cameraPosition - vWorld);
        float fres = .03 + .97 * pow(1. - max(dot(n, v), 0.), 5.);
        vec2 uv = gl_FragCoord.xy / uRes + n.xz * vec2(.35, 1.1) * (.25 + .75 * calm);
        vec3 mirror = texture2D(tMirror, clamp(uv, .001, .999)).rgb;
        vec3 c = mix(uDeep, mirror * .9, clamp(fres * 1.25 + .3, 0., 1.));
        c += uSunColor * pow(max(dot(reflect(-v, n), uSun), 0.), 240.) * .5;
        gl_FragColor = vec4(c, 1.);
      }` }));
  water.frustumCulled = false; scene.add(water);
  addAir(scene, shot, quality, { dust: 30, snow: 1, rain: 1.5 }, updates);
  const Rv = DEFAULTS.river, subject = addSubject(scene, shot, light, { pos: [0, 2, 40], scale: 12 }, ctxOf, disposers);
  const still = new THREE.Vector3(...Rv.anchor), plane = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)];
  return { scene, radius: Rv.radius, anchor: () => subject ? subject.anchor() : still,
    fog: { color: light.horColor.clone().lerp(light.topColor, .55).multiplyScalar(.75), fog: .0006, mist: .02, base: 0, falloff: .22, noiseScale: .05, noise: .8, wind: [.35, .02, .6], scatter: .34, maxDist: 4000, skyDist: 1800 },
    update: ctx => { water.material.uniforms.uTime.value = ctx.t + 15; water.material.uniforms.uRes.value.set(ctx.W, ctx.H); subject?.update(ctx); for (const f of updates) f(ctx); },
    prepass: ctx => {
      // The mirror image: the world flipped through the water, what is under the surface clipped away.
      const r = ctx.renderer;
      world.scale.y = -1; world.updateMatrixWorld(true); water.visible = false; sky.material.uniforms.uFlip.value = -1;
      r.clippingPlanes = plane; r.setRenderTarget(mirror); r.clear(); r.render(scene, ctx.camera);
      r.clippingPlanes = []; world.scale.y = 1; world.updateMatrixWorld(true); water.visible = true; sky.material.uniforms.uFlip.value = 1;
    },
    dispose: () => { for (const g of geometries) g.dispose(); landMaterial.dispose(); treeMaterial.dispose(); mirror.dispose(); water.geometry.dispose(); water.material.dispose(); sky.geometry.dispose(); sky.material.dispose(); for (const d of disposers) d(); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Void: black. A wordmark's ground, or a subject on nothing.
function voidWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [];
  scene.background = new THREE.Color(0, 0, 0);
  addAir(scene, shot, quality, {}, updates);
  const subject = addSubject(scene, shot, light, { pos: [0, 0, 0], scale: 4 }, ctxOf, disposers);
  const still = new THREE.Vector3(0, 0, 0);
  return { scene, radius: DEFAULTS.void.radius, anchor: () => subject ? subject.anchor() : still, fog: null,
    update: ctx => { subject?.update(ctx); for (const f of updates) f(ctx); }, dispose: () => { for (const d of disposers) d(); } };
}

const WORLDS = { mist: mistWorld, mountains: mountainWorld, clouds: cloudWorld, galaxy: galaxyWorld, eye: eyeWorld, river: riverWorld, void: voidWorld };
// ctxOf: {renderer, w, h, ss, floatType} of the film renderer building it.
export function buildWorld(shot, quality, ctxOf) {
  const light = lightOf(shot);
  return { light, ...WORLDS[shot.environment](shot, light, quality, { ...ctxOf, quality }) };
}
