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
  rain: { count: 9000, box: [26, 18, 26], vel: [.25, -1.5, .1], size: .0045, stretch: 11, swirl: 0, color: [.86, .9, 1], gain: .3, add: true, clear: 2.5 },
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
      varying vec2 vUv; varying float vAspect, vAlpha, vSeed;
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
        // The same light spread over a larger disc is dimmer; a particle fades out at the box's far side and at the lens.
        vec3 e = abs(p - uCenter) / (uBox * .5);
        vAlpha = clamp(size * (size + size * uStretch) / (r * len), 0., 1.) * smoothstep(1., .7, max(e.x, max(e.y, e.z))) * smoothstep(uNear * .4, uNear, dist);
      }`,
    fragmentShader: `uniform vec3 uColor, uSun, uSunColor, uAmb; uniform float uGain; varying vec2 vUv; varying float vAspect, vAlpha, vSeed;
      void main() {
        float d = length(vec2(vUv.x, max(abs(vUv.y) * vAspect - (vAspect - 1.), 0.)));
        float a = smoothstep(1., .2, d) * vAlpha;
        if (a < .002) discard;
        vec3 c = uColor * (uAmb + uSunColor * .35) * uGain * (.7 + .6 * vSeed);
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
// Subjects. A hand: capsule fingers on a rounded palm with a forearm, stylized-real (smooth, proportioned from a real
// hand, skin shading with a soft sheen), posed by joint angles so it can reach and open. A ruler: a thin plastic bar
// whose millimetre scale is drawn in code on a canvas.
const FINGERS = [   // [x on the knuckle line, knuckle height, base radius, three segment lengths] in metres
  [-.030, .092, .0088, [.042, .026, .021]], [-.010, .098, .0092, [.047, .030, .022]], [.010, .095, .0087, [.043, .028, .021]], [.029, .086, .0076, [.033, .020, .019]]];
function buildHand(color) {
  const skin = new THREE.Color(color || '#c08a6c');
  const material = new THREE.MeshPhysicalMaterial({ color: skin, roughness: .52, sheen: 1, sheenRoughness: .45, sheenColor: new THREE.Color('#ffb9a0'), clearcoat: .12, clearcoatRoughness: .5 });
  const nail = new THREE.MeshPhysicalMaterial({ color: skin.clone().lerp(new THREE.Color('#f3d2c8'), .35), roughness: .4, clearcoat: .25, clearcoatRoughness: .4 });
  const root = new THREE.Group(), geometries = [];
  const part = (geometry, parent, pos, scale, mat = material) => {
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, mat);
    if (pos) mesh.position.set(...pos);
    if (scale) mesh.scale.set(...scale);
    parent.add(mesh); return mesh;
  };
  const ball = new THREE.SphereGeometry(1, 40, 28);
  part(ball, root, [0, .05, 0], [.042, .052, .0145]);                 // palm
  part(ball, root, [-.022, .036, .004], [.022, .033, .0155]);         // the thumb's pad
  part(ball, root, [.024, .042, .002], [.017, .038, .0135]);          // the pad on the little finger's side
  part(ball, root, [0, .004, 0], [.031, .022, .0195]);                // wrist
  const forearm = new THREE.CylinderGeometry(.029, .041, .34, 36, 1);
  forearm.translate(0, -.17, 0);
  part(forearm, root, [0, .004, 0], [1, 1, .74]);
  const joints = [];
  const finger = (base, radius, lengths, spread, twist = 0) => {
    const chain = []; let parent = root, at = base, r = radius;
    lengths.forEach((length, i) => {
      const g = new THREE.Group(); g.position.set(...at); parent.add(g);
      if (i === 0) { g.rotation.order = 'ZYX'; g.rotation.z = spread; g.rotation.y = twist; }
      const capsule = new THREE.CapsuleGeometry(r, length, 8, 20); capsule.translate(0, length / 2, 0);
      part(capsule, g);
      if (i === 0) part(ball, g, [0, 0, 0], [r * 1.02, r * 1.02, r * 1.02]);      // the knuckle
      if (i === lengths.length - 1) part(ball, g, [0, length * .62, -r * .8], [r * .62, length * .3, r * .2], nail);
      chain.push(g); parent = g; at = [0, length, 0]; r *= .9;
    });
    joints.push(chain);
  };
  FINGERS.forEach(([x, y, radius, lengths], i) => finger([x, y, 0], radius, lengths, (1.5 - i) * -.085));
  finger([-.034, .034, .006], .0106, [.03, .028, .023], .7, -.7);                 // thumb
  // k: 0 is a loose half-closed hand, 1 is open and reaching. t adds the small living tremor.
  const pose = (k, t) => {
    const open = k * k * (3 - 2 * k);
    joints.forEach((chain, i) => {
      const thumb = i === 4, late = thumb ? .1 : i * .07, o = Math.max(0, Math.min(1, open * 1.25 - late));
      const curl = mixn(thumb ? .55 : .95 + i * .09, thumb ? .34 : .2 + i * .05, o) + Math.sin(t * 1.7 + i * 1.3) * .012;
      chain[0].rotation.x = curl * (thumb ? .5 : .8); chain[1].rotation.x = curl * 1.1; chain[2].rotation.x = curl * .7;
    });
  };
  return { group: root, pose, dispose: () => { for (const g of new Set(geometries)) g.dispose(); material.dispose(); nail.dispose(); } };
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
    const hand = buildHand(shot.subject.color); disposers.push(hand.dispose);
    const dir = new THREE.Vector3(...(mark.reach || [.5, .78, -.38])).normalize();
    const palm = new THREE.Vector3(-.25, -.55, .8), x = new THREE.Vector3().crossVectors(dir, palm).normalize(), z = new THREE.Vector3().crossVectors(x, dir).normalize();
    hand.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, dir, z));
    hand.group.scale.setScalar(scale); scene.add(hand.group);
    return { anchor: () => point, update: ctx => {
      const k = smooth(-.1, 1.05, ctx.u);
      // The wrist starts .1 m back along its reach and ends with the middle of the hand on the mark.
      hand.group.position.copy(at).addScaledVector(dir, (-.085 - .1 * (1 - k)) * scale);
      hand.group.position.y += Math.sin(ctx.t * .9) * .002 * scale;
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
      const float Y0 = 700., Y1 = 3100.;
      float density(vec3 p, bool fine) {
        float hgt = (p.y - Y0) / (Y1 - Y0);
        if (hgt < 0. || hgt > 1.) return 0.;
        vec3 q = p * .0008 + vec3(uSeed * 3.71, 0., uTime * .012);
        float shape = (fine ? fbm5(q) : fbm3(q)) * .74 + vnoise(q * .31 + 9.) * .4;
        // Flat bases, towers that thin as they rise.
        float profile = smoothstep(0., .1, hgt) * mix(1., .25, smoothstep(.15, 1., hgt));
        float d = shape + profile * .34 - (1.02 - uCover * .42);
        // A clearing around the camera's path, so the lens looks across open air at the cloud walls.
        d -= smoothstep(2300., 1500., length(p.xz - vec2(60., -80.))) * .8;
        if (d <= 0.) return 0.;
        if (fine) d -= (1. - fbm5(q * 5.1 + vec3(0., uTime * .012, 0.))) * .26 * smoothstep(.34, 0., d);
        return clamp(d * 12., 0., 1.);
      }
      vec3 skyAt(vec3 d) {
        vec3 c = mix(uHor, uTop, pow(clamp(d.y, 0., 1.), .45));
        c = mix(c, uHor * .34, smoothstep(.02, -.3, d.y));
        float s = max(dot(d, uSun), 0.);
        return c + uSunColor * (pow(s, 8.) * .12 + pow(s, 90.) * .5);
      }
      void main() {
        vec4 far = uInv * vec4(vUv * 2. - 1., 1., 1.);
        vec3 rd = normalize(far.xyz / far.w - uCam), sky = skyAt(rd), col = vec3(0.);
        float trans = 1.;
        #if CLOUD_STEPS > 0
        float t0 = 0., t1 = 26000.;
        if (abs(rd.y) > 1e-4) {
          float a = (Y0 - uCam.y) / rd.y, b = (Y1 - uCam.y) / rd.y;
          t0 = max(min(a, b), 0.); t1 = min(max(a, b), 26000.);
        } else if (uCam.y < Y0 || uCam.y > Y1) t1 = -1.;
        if (t1 > t0) {
          float jitter = hash21(gl_FragCoord.xy + 13.7), t = t0;
          float mu = dot(rd, uSun), phase = mix(.85, 2.6, pow(max(mu, 0.), 6.)) ;
          for (int i = 0; i < CLOUD_STEPS; i++) {
            float dt = (t - t0) * (3.7 / float(CLOUD_STEPS)) + 30.;
            vec3 p = uCam + rd * (t + dt * jitter);
            float d = density(p, true);
            if (d > .001) {
              float shadow = 0., reach = 70.; vec3 q = p;
              for (int j = 0; j < 4; j++) { q += uSun * reach; shadow += density(q, false) * reach; reach *= 1.9; }
              float hgt = (p.y - Y0) / (Y1 - Y0);
              float beer = exp(-shadow * .011), powder = 1. - exp(-d * 3.2 - shadow * .012);
              vec3 amb = mix(uHor * .22, uTop * .7 + uHor * .3, hgt) * uAmb * (.5 + .7 * exp(-d * 2.2));
              vec3 lit = uSunColor * beer * mix(.55, 1., powder) * phase * .5 + amb;
              // Distance takes the cloud toward the sky behind it.
              lit = mix(sky, lit, exp(-t * .00006));
              float a = 1. - exp(-d * dt * .022);
              col += trans * a * lit; trans *= 1. - a;
              if (trans < .012) break;
            }
            t += dt;
            if (t > t1) break;
          }
        }
        #else
        // The plain tier: a layered cloud deck without the march.
        float deck = fbm3(vec3(rd.xz / max(abs(rd.y), .08) * .55, uTime * .01 + uSeed));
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
    // Five taps: the march's per-pixel jitter averages out instead of showing as stipple on the cloud edges.
    fragmentShader: 'uniform sampler2D tMap; uniform vec2 uPx; varying vec2 vUv; void main() { vec3 c = texture2D(tMap, vUv).rgb * .32 + (texture2D(tMap, vUv + uPx).rgb + texture2D(tMap, vUv - uPx).rgb + texture2D(tMap, vUv + vec2(uPx.x, -uPx.y)).rgb + texture2D(tMap, vUv + vec2(-uPx.x, uPx.y)).rgb) * .17; gl_FragColor = vec4(c, 1.); }', depthWrite: false }));
  backdrop.frustumCulled = false; backdrop.renderOrder = -10; scene.add(backdrop);
  addAir(scene, shot, quality, {}, updates);
  const C = DEFAULTS.clouds, subject = addSubject(scene, shot, light, { pos: [8, 1484, -40], scale: 30 }, ctxOf, disposers);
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
// Macro eye, life size (metres): the globe with a procedural iris under a wet cornea, concentric rings of light moving
// out through the iris, lids as part of a face-sized sphere with the almond opening cut out, and lashes.
const LIDS = /* glsl */`
uniform float uOpen;
const float LID_W = .0112;
float lidUpper(float x) { float k = clamp(1. - (x / LID_W) * (x / LID_W), 0., 1.); return .0064 * uOpen * pow(k, .62) + x * .05; }
float lidLower(float x) { float k = clamp(1. - (x / LID_W) * (x / LID_W), 0., 1.); return -.0046 * (.6 + .4 * uOpen) * pow(k, .7) + x * .05; }`;
function eyeWorld(shot, light, quality, ctxOf) {
  const scene = new THREE.Scene(), updates = [], disposers = [], R = .012, RI = .0059;
  scene.background = new THREE.Color(.004, .003, .003);
  const iris = new THREE.Color(shot.tint || '#2f6fb5');
  const shared = { uOpen: { value: 1 }, uSun: { value: light.dir }, uSunColor: { value: light.sunColor }, uTime: { value: 0 } };
  const globe = new THREE.Mesh(new THREE.SphereGeometry(R, 128, 96), new THREE.ShaderMaterial({
    uniforms: { ...shared, uIris: { value: iris }, uRing: { value: new THREE.Color(.55, .95, 1) }, uPupil: { value: .3 }, uRings: { value: 1 } },
    vertexShader: `varying vec3 vObj, vWorld, vNormal; void main() { vObj = position; vNormal = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `${NOISE}${LIDS}
      uniform vec3 uSun, uSunColor, uIris, uRing; uniform float uTime, uPupil, uRings; varying vec3 vObj, vWorld, vNormal;
      const float R = ${R}, RI = ${RI};
      void main() {
        vec3 n = normalize(vNormal), v = normalize(cameraPosition - vWorld);
        float rxy = length(vObj.xy), front = step(0., vObj.z);
        // Sclera: off-white, pinker and veined toward the corners.
        float edge = smoothstep(RI * 1.05, RI * 2., rxy);
        float vein = smoothstep(.035, 0., abs(fbm3(vObj * 420.) - .5)) * edge * .55 + smoothstep(.02, 0., abs(fbm3(vObj * 900. + 4.) - .5)) * edge * .3;
        vec3 sclera = mix(vec3(.8, .77, .74), vec3(.72, .52, .48), edge * .42);
        sclera = mix(sclera, vec3(.5, .1, .08), vein * .55);
        float wrap = max(dot(n, uSun) * .6 + .4, 0.);
        vec3 col = sclera * (uSunColor * wrap * .3 + .06);
        // Iris, seen through the cornea: the lookup slides with the view, so the iris sits below the surface.
        vec3 vo = normalize(cameraPosition - vWorld);
        vec2 q = vObj.xy - vo.xy / max(vo.z, .35) * .0011 * smoothstep(RI, 0., rxy);
        float r = length(q) / RI, a = atan(q.y, q.x), t = clamp((r - uPupil) / (1. - uPupil), 0., 1.);
        if (r < 1.08 && front > .5) {
          vec3 ring3 = vec3(cos(a), sin(a), 0.);
          float f1 = fbm3(ring3 * 5. + vec3(0., 0., t * 1.1)), f2 = fbm3(ring3 * 17. + vec3(3., 0., t * 2.4)), f3 = vnoise(ring3 * 46. + vec3(0., 7., t * 4.));
          float fibre = f1 * .45 + f2 * .35 + f3 * .2;
          vec3 base = mix(uIris * .32, uIris * 1.25 + vec3(.1, .12, .12), smoothstep(.3, .78, fibre));
          float collar = smoothstep(.1, 0., abs(t - (.24 + .07 * vnoise(ring3 * 4.5 + 2.))));
          base = mix(base, vec3(.62, .55, .36) * (.6 + .6 * fibre), collar * .5);
          base *= .5 + .8 * fibre;
          base *= mix(1., .1, smoothstep(.76, 1., t)) * smoothstep(-.02, .09, t);
          // The iris is a shallow bowl: it catches the key light on the side away from it.
          vec3 bowl = normalize(vec3(-q / RI * .8, 1.));
          float lit = max(dot(bowl, uSun), 0.) * .85 + .22;
          vec3 irisCol = base * uSunColor * lit * .42;
          // Concentric rings of light moving out from the pupil.
          float glow = 0.;
          for (int k = 0; k < 4; k++) {
            float ph = fract(float(k) / 4. + uTime * .055), at = mix(.1, .97, ph);
            glow += exp(-pow((t - at) / .014, 2.)) * sin(3.14159 * ph) * (.75 + .25 * sin(uTime * 2.1 + float(k) * 1.7));
          }
          irisCol += uRing * glow * 1.5 * uRings * smoothstep(0., .04, t) + uRing * uIris * glow * .2;
          irisCol *= step(uPupil, r) * .985 + .015;
          col = mix(irisCol, col, smoothstep(.98, 1.07, r));
        }
        // The lids' shade on the eye.
        float gapU = lidUpper(vObj.x) - vObj.y, gapL = vObj.y - lidLower(vObj.x);
        col *= mix(.16, 1., smoothstep(-.0004, .0034, gapU)) * mix(.42, 1., smoothstep(-.0004, .0018, gapL));
        // The wet surface: a soft window of light, a smaller second one, and the sky at the rim.
        vec3 nc = normalize(n + vec3(vObj.xy / R, 0.) * .18 * smoothstep(RI * 1.15, 0., rxy));
        vec3 rf = reflect(-v, nc);
        vec3 bz = normalize(uSun), bx = normalize(cross(vec3(0., 1., 0.), bz)), by = cross(bz, bx);
        float facing = dot(rf, bz);
        vec2 rb = vec2(dot(rf, bx), dot(rf, by)) / max(facing, 1e-3);
        float window = step(0., facing) * smoothstep(1., .55, length(pow(abs(rb / vec2(.13, .18)), vec2(1.6))));
        window *= 1. - .7 * clamp(smoothstep(.016, .006, abs(rb.x)) + smoothstep(.016, .006, abs(rb.y + .03)), 0., 1.);
        vec3 fz = normalize(vec3(-.75, .18, .64)); float second = smoothstep(.992, .998, dot(rf, fz));
        float fres = pow(1. - max(dot(nc, v), 0.), 4.);
        col += uSunColor * window * .7 + vec3(.6, .7, .9) * second * .8 + vec3(.06, .07, .09) * fres;
        gl_FragColor = vec4(col, 1.);
      }` }));
  // Flesh behind the corners of the opening.
  const flesh = new THREE.Mesh(new THREE.SphereGeometry(R * 1.3, 48, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(.11, .028, .026) }));
  flesh.position.z = -R * .55;
  // The lids and the skin around them: a face-sized sphere, the almond opening discarded.
  const FACE = .062, faceZ = R * 1.075 - FACE;
  const skin = new THREE.Color(shot.subject.color || '#b9866b');
  const lids = new THREE.Mesh(new THREE.SphereGeometry(FACE, 192, 128, 0, Math.PI * 2, 0, .62), new THREE.ShaderMaterial({
    uniforms: { ...shared, uSkin: { value: skin } },
    vertexShader: `varying vec3 vObj, vNormal; void main() { vec4 w = modelMatrix * vec4(position, 1.); vObj = w.xyz; vNormal = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `${NOISE}${LIDS}
      uniform vec3 uSun, uSunColor, uSkin; varying vec3 vObj, vNormal;
      void main() {
        float up = lidUpper(vObj.x), lo = lidLower(vObj.x), inside = step(abs(vObj.x), LID_W);
        if (inside > .5 && vObj.y < up && vObj.y > lo) discard;
        float d = inside > .5 ? min(abs(vObj.y - up), abs(vObj.y - lo)) : length(vec2(abs(vObj.x) - LID_W, vObj.y - vObj.x * .05));
        vec3 n = normalize(vNormal + (vec3(fbm3(vObj * 2600.), fbm3(vObj * 2600. + 9.), 0.) - .5) * .28);
        float pores = fbm3(vObj * 1500.), crease = smoothstep(.0011, 0., abs(vObj.y - (up + .0042 + abs(vObj.x) * .08))) * step(0., vObj.y - up) * smoothstep(LID_W * 1.35, LID_W * .8, abs(vObj.x));
        vec3 c = uSkin * (.82 + .3 * pores);
        c = mix(c, vec3(.56, .26, .24), smoothstep(.0009, 0., d) * .75);           // the wet margin of the lid
        c *= 1. - crease * .5;
        c *= mix(.5, 1., smoothstep(0., .004, d));
        float lit = max(dot(n, uSun) * .7 + .3, 0.);
        vec3 v = normalize(cameraPosition - vObj);
        float sheen = pow(max(dot(n, normalize(v + uSun)), 0.), 24.) * .1;
        gl_FragColor = vec4(c * (uSunColor * lit * .34 + .035) + uSunColor * sheen, 1.);
      }`, side: THREE.DoubleSide }));
  lids.rotation.x = Math.PI / 2; lids.position.z = faceZ;
  // Lashes: one curved tapering hair, instanced along both lids.
  const hairCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, .25, .75), new THREE.Vector3(0, 1, 1));
  const hair = new THREE.TubeGeometry(hairCurve, 10, 1, 5, false), hp = hair.attributes.position;
  for (let i = 0; i < hp.count; i++) {       // taper: the tube's radius shrinks along its length (v runs along the curve)
    const along = hair.attributes.uv.getX(i), centre = hairCurve.getPoint(along), k = (1 - along * .92) * .006;
    hp.setXYZ(i, centre.x + (hp.getX(i) - centre.x) * k, centre.y + (hp.getY(i) - centre.y) * k, centre.z + (hp.getZ(i) - centre.z) * k);
  }
  const lashCount = Math.round(130 * Math.max(.5, quality.particles)), lashes = new THREE.InstancedMesh(hair, new THREE.MeshBasicMaterial({ color: new THREE.Color(.012, .008, .007) }), lashCount);
  const random = seeded(shot.seed * 31 + 5), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const lidU = x => { const k = Math.max(0, 1 - (x / .0112) ** 2); return .0064 * k ** .62 + x * .05; }, lidL = x => { const k = Math.max(0, 1 - (x / .0112) ** 2); return -.0046 * k ** .7 + x * .05; };
  for (let i = 0; i < lashCount; i++) {
    const upper = i < lashCount * .68, x = (random() * 2 - 1) * .0106, y = upper ? lidU(x) : lidL(x);
    const z = Math.sqrt(FACE * FACE - x * x - y * y) + faceZ, length = (upper ? .0058 : .0036) * (.7 + random() * .5) * (1 - .35 * (x / .0112) ** 2);
    e.set(upper ? -.25 + random() * .3 : Math.PI + .2 - random() * .3, 0, -x * 55 + (random() - .5) * .35);
    q.setFromEuler(e);
    lashes.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z - .0002), q, new THREE.Vector3(length, length, length)));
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
  return { light, ...WORLDS[shot.environment](shot, light, quality, ctxOf) };
}
