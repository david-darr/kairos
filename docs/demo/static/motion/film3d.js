// The Cinematic film pack's renderer (Studio Film and Video Upgrade plan, step S3): a `shot` beat (film.js) drawn with
// three.js (MIT, vendored in static/vendor/three) in the render window's WebGL2. Same player contract as every video: the
// engine calls render() or handOff() inside its synchronous drawFrame(t), so frames, captions, overlays and resume work as
// for any other beat. Nothing here keeps state between frames: frame t is the same picture whenever it is drawn.
//
// One frame of a shot:
//   1. the world (filmworlds.js) at t, with its camera from the shot's keyframed path, into an HDR target with depth;
//   2. fog: height mist and volume fog marched along each view ray through drifting noise, lit by the key light;
//   3. depth of field: a thin-lens circle of confusion per pixel from the lens, f-stop and focus distance, gathered as a disc;
//   4. bloom, small and capped ("no excessive glow"): only what is brighter than white spreads, at most 35%;
//   5. grade: exposure, an ACES-like or neutral tone curve, vignette;
//   6. output: sRGB, film grain, a last-bit dither.
// A hand-off draws both shots through 1 to 5 and joins them: dissolve, match (a cross-blend with both pictures moved and
// scaled so their subjects sit on the same spot), particles (the frame breaks into drifting particles that re-form as the
// next), zoomblur or fade-black.
//
// Quality tiers. Kairos runs on ordinary machines, not only the one this was built on: the tier (film.js TIERS) sets the
// supersampling, fog and cloud steps, depth-of-field samples and particle counts. It is picked once per mount from a
// measured probe frame on this GPU (or given), and `plain` is the fallback without depth of field or volumetrics when
// float render targets are missing. A render never changes tier part-way.
import * as THREE from 'three';
import { TIERS, DEFAULTS, cameraAt, fovOf, pathAt, SENSOR } from './film.js';
import { buildWorld, NOISE } from './filmworlds.js';

export const QUALITY = {
  plain: { ss: 1, march: 56, dof: 0, fog: 0, bloom: false, cloud: 0, cloudScale: .5, particles: .25, stars: .25, terrain: 256, shadow: 0, cell: 16 },
  low: { ss: 1, march: 72, dof: 22, fog: 8, bloom: true, cloud: 26, cloudScale: .5, particles: .4, stars: .4, terrain: 320, shadow: 7, cell: 14 },
  standard: { ss: 1.5, march: 96, dof: 44, fog: 14, bloom: true, cloud: 44, cloudScale: .75, particles: .7, stars: .7, terrain: 512, shadow: 11, cell: 11 },
  high: { ss: 2, march: 128, dof: 72, fog: 20, bloom: true, cloud: 96, cloudScale: 1, particles: 1, stars: 1, terrain: 640, shadow: 15, cell: 10 },
};
// The probe (see _probe): milliseconds for a fixed noise-heavy frame. Measured 2026-12-07 on the machine this was built
// on (RTX 4090, ANGLE Direct3D 11, the GPU also busy with other work): the probe takes about 1 ms, and a 1920 x 1080
// frame of the acceptance film takes 6 to 22 ms at high, 3 to 8 at standard, 1 to 4 at low and 1 to 2 at plain. So a GPU
// six times slower still draws high at around a tenth of a second a frame, and one twenty-five times slower draws
// standard at about the same; anything slower gets low. Only the 4090 was measured; the bands are scaled from it.
export const PROBE_BANDS = { high: 6, standard: 25 };
const MAX_COC = .016;      // the largest blur radius, as a share of the frame's height
const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

const FOG = /* glsl */`${NOISE}
uniform sampler2D tColor, tDepth; uniform mat4 uInv; uniform vec3 uCam, uSun, uSunColor, uFogColor, uWind;
uniform float uFog, uMist, uBase, uFalloff, uNoiseScale, uNoise, uTime, uScatter, uMaxDist, uSkyDist; varying vec2 vUv;
float density(vec3 p) {
  float n = mix(1., smoothstep(.22, .78, fbm3(p * uNoiseScale + uWind * uTime * uNoiseScale)) * 2., uNoise);
  return uFog * (.55 + .45 * n) + uMist * exp(-max(p.y - uBase, 0.) * uFalloff) * n;
}
void main() {
  vec3 col = texture2D(tColor, vUv).rgb; float depth = texture2D(tDepth, vUv).x;
  vec4 world = uInv * vec4(vUv * 2. - 1., depth * 2. - 1., 1.); world /= world.w;
  vec3 rd = normalize(world.xyz - uCam);
  float dist = depth >= .99999 ? uSkyDist : min(length(world.xyz - uCam), uMaxDist);
  float mu = max(dot(rd, uSun), 0.);
  vec3 light = uFogColor + uSunColor * (pow(mu, 8.) * .5 + pow(mu, 48.) * 1.4 + .04) * uScatter;
  #if FOG_STEPS > 0
  float trans = 1., jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))), last = 0.; vec3 add = vec3(0.);
  for (int i = 0; i < FOG_STEPS; i++) {
    float k = (float(i) + jitter) / float(FOG_STEPS), at = dist * k * k, dt = at - last; last = at;
    float d = density(uCam + rd * at), a = 1. - exp(-d * dt);
    add += trans * a * light; trans *= 1. - a;
  }
  gl_FragColor = vec4(col * trans + add, 1.);
  #else
  // The plain tier: the same air without the march (uniform fog plus the height mist's closed form).
  float k = max(abs(rd.y) * uFalloff, 1e-5), from = exp(-max(uCam.y - uBase, 0.) * uFalloff);
  float optical = uFog * dist + uMist * from * (1. - exp(-k * dist)) / k;
  float trans = exp(-optical);
  gl_FragColor = vec4(col * trans + light * (1. - trans), 1.);
  #endif
}`;
const DOF = /* glsl */`
uniform sampler2D tColor, tDepth; uniform vec2 uPx; uniform float uNear, uFar, uFocus, uCocK, uRadius, uSky; varying vec2 vUv;
float coc(float depth) { if (uSky > .5 && depth >= .99999) return 0.; float z = uNear * uFar / (uFar - depth * (uFar - uNear)); return min(uCocK * abs(z - uFocus) / z * .5, uRadius); }
void main() {
  float depth = texture2D(tDepth, vUv).x, size = coc(depth), total = 1.;
  vec3 col = texture2D(tColor, vUv).rgb;
  float turn = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  for (int i = 0; i < DOF_SAMPLES; i++) {
    float r = sqrt((float(i) + .5) / float(DOF_SAMPLES)) * uRadius, a = float(i) * 2.39996323 + turn;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uPx;
    float sd = texture2D(tDepth, uv).x, ss = coc(sd);
    // What is behind the centre may only spread as far as the centre itself is blurred (no sharp background bleeding in).
    if (sd > depth) ss = min(ss, size * 2.);
    float m = smoothstep(r - .5, r + .5, ss);
    col += mix(col / total, min(texture2D(tColor, uv).rgb, vec3(24.)), m); total += 1.;
  }
  gl_FragColor = vec4(col / total, 1.);
}`;
const BRIGHT = `uniform sampler2D tColor; varying vec2 vUv; void main() { vec3 c = min(texture2D(tColor, vUv).rgb, vec3(6.)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * smoothstep(.85, 1.6, l), 1.); }`;
const BLUR = `uniform sampler2D tColor; uniform vec2 uStep; varying vec2 vUv;
  void main() { vec3 c = texture2D(tColor, vUv).rgb * .2270270270;
    c += (texture2D(tColor, vUv + uStep * 1.3846153846).rgb + texture2D(tColor, vUv - uStep * 1.3846153846).rgb) * .3162162162;
    c += (texture2D(tColor, vUv + uStep * 3.2307692308).rgb + texture2D(tColor, vUv - uStep * 3.2307692308).rgb) * .0702702703;
    gl_FragColor = vec4(c, 1.); }`;
const GRADE = /* glsl */`
uniform sampler2D tColor, tBloom, tWide; uniform float uBloom, uExposure, uVignette, uTone, uAspect; varying vec2 vUv;
vec3 aces(vec3 x) { return clamp(x * (2.51 * x + .03) / (x * (2.43 * x + .59) + .14), 0., 1.); }
vec3 neutral(vec3 c) {      // the Khronos PBR neutral curve: colours hold their hue up to the shoulder
  float x = min(c.r, min(c.g, c.b)), offset = x < .08 ? x - 6.25 * x * x : .04; c -= offset;
  float peak = max(c.r, max(c.g, c.b)); if (peak < .76) return clamp(c, 0., 1.);
  float d = .24, np = 1. - d * d / (peak + d - .76); c *= np / peak;
  return clamp(mix(c, vec3(np), 1. - 1. / (.15 * (peak - np) + 1.)), 0., 1.);
}
void main() {
  vec3 c = texture2D(tColor, vUv).rgb;
  c += (texture2D(tBloom, vUv).rgb * .55 + texture2D(tWide, vUv).rgb * .45) * uBloom;
  c *= uExposure;
  vec2 q = (vUv - .5) * vec2(uAspect, 1.);
  c *= 1. - uVignette * smoothstep(.25, 1.05, length(q) * 1.15);
  gl_FragColor = vec4(uTone > .5 ? aces(c * .82) : neutral(c), 1.);
}`;
// The particle hand-off's front: when each spot of the frame breaks up (0 to .6 of the hand-off; its new picture has
// landed .4 later). A ragged sweep across the frame, so the break travels instead of happening everywhere at once.
const FRONT = /* glsl */`
float front(vec2 h, float aspect) {
  vec2 q = h * vec2(aspect, 1.);
  float sweep = h.x * .72 + (1. - h.y) * .28;
  float rag = (vnoise2(q * 4.1 + 1.7) - .5) * .26 + (vnoise2(q * 19. + 9.1) - .5) * .1;
  return clamp(sweep * .9 + rag + .05, 0., 1.) * .6;
}`;
const JOIN = /* glsl */`${NOISE}${FRONT}
uniform sampler2D tA, tB; uniform float uP, uKind, uRA, uRB, uAspect; uniform vec2 uA, uB, uPx; varying vec2 vUv;
vec3 soft(sampler2D t, vec2 uv) {    // a wide, cheap blur: the picture as a haze of its own colours
  vec3 c = vec3(0.);
  for (int i = 0; i < 8; i++) { float a = float(i) * .785398 + .3; c += texture2D(t, uv + vec2(cos(a), sin(a)) * uPx * 26.).rgb; }
  return c / 8.;
}
vec2 fold(vec2 uv) { return 1. - abs(1. - mod(uv, 2.)); }       // mirror at the edges, so a moved picture has no hard border
void main() {
  float e = uP * uP * (3. - 2. * uP); vec3 c;
  if (uKind < .5) c = mix(texture2D(tA, vUv).rgb, texture2D(tB, vUv).rgb, e);                    // dissolve
  else if (uKind < 1.5) {                                                                        // match
    vec2 target = mix(uA, uB, e);
    float sa = mix(1., clamp(uRB / uRA, .55, 1.8), e), sb = mix(clamp(uRA / uRB, .55, 1.8), 1., e);
    c = mix(texture2D(tA, fold(uA + (vUv - target) / sa)).rgb, texture2D(tB, fold(uB + (vUv - target) / sb)).rgb, smoothstep(.1, .62, uP));
  } else if (uKind < 2.5) {                                                                      // zoomblur
    float bell = sin(3.14159265 * uP), za = 1. + .9 * e, zb = mix(.5, 1., e); vec3 a = vec3(0.), b = vec3(0.);
    for (int i = 0; i < 14; i++) {
      float s = 1. - bell * .42 * float(i) / 13.;
      a += texture2D(tA, fold(.5 + (vUv - .5) * s / za)).rgb; b += texture2D(tB, fold(.5 + (vUv - .5) * s / zb)).rgb;
    }
    c = mix(a, b, smoothstep(.3, .7, uP)) / 14.;
  } else if (uKind < 3.5) c = uP < .5 ? texture2D(tA, vUv).rgb * (1. - smoothstep(0., .5, uP)) : texture2D(tB, vUv).rgb * smoothstep(.5, 1., uP);   // fade-black
  else {                                                                                         // under the particles
    // Each spot keeps the first picture until the front reaches it, is a dim haze of colour while its motes are in the
    // air, and takes the second picture once that picture's motes have landed there. No frame shows the two at once.
    float tb = front(vUv, uAspect), tl = tb + .4;
    float gone = smoothstep(tb, tb + .08, uP), landed = smoothstep(tl - .1, tl, uP), q = clamp((uP - tb) / .4, 0., 1.);
    vec3 haze = mix(soft(tA, vUv), soft(tB, vUv), smoothstep(.2, .8, q)) * .55;
    c = mix(mix(texture2D(tA, vUv).rgb, haze, gone), texture2D(tB, vUv).rgb, landed);
  }
  gl_FragColor = vec4(c, 1.);
}`;
const OUTPUT = /* glsl */`
uniform sampler2D tColor; uniform float uGrain, uSeed; varying vec2 vUv;
float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec3 c = clamp(texture2D(tColor, vUv).rgb, 0., 1.);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
  float luma = dot(c, vec3(.2126, .7152, .0722));
  float g = hash(gl_FragCoord.xy + uSeed * 91.7) + hash(gl_FragCoord.yx * 1.31 + uSeed * 37.3) - 1.;
  c += g * uGrain * .085 * mix(1., .4, luma);
  c += (hash(gl_FragCoord.xy * 1.7 + 5.) - .5) / 255.;
  gl_FragColor = vec4(c, 1.);
}`;
// The particle hand-off's motes, drawn twice: first the first picture's (uRole 0), each a patch of that picture lifting
// off its own spot when the front reaches it and blowing away downwind as it shrinks and fades; then the second picture's
// (uRole 1), each a patch of the new picture blown in from upwind that grows and settles on its own spot, which then
// shows that picture. A mote is exactly its spot's picture at the moment it lifts off or lands, so nothing pops.
const SWARM_VERT = /* glsl */`${NOISE}${FRONT}
attribute vec4 aRand; uniform float uP, uCell, uAspect, uRole; uniform vec2 uRes; varying vec2 vHome; varying float vAlpha, vSize, vGlow;
void main() {
  vec2 home = position.xy;
  float tb = front(home, uAspect), start = uRole < .5 ? tb : tb + .1, own = (uP - start) / .3;
  // Downwind is up and to the right, with a swirl of its own for each mote.
  float angle = .9 + (vnoise2(home * vec2(uAspect, 1.) * 3.1 + 3.) - .5) * 2.4 + (aRand.y - .5) * .8;
  vec2 dir = vec2(cos(angle) / uAspect, sin(angle)), side = vec2(-dir.y * uAspect, dir.x / uAspect);
  float reach = .07 + .2 * aRand.z, flight = uRole < .5 ? own : 1. - own;
  float ease = flight * flight * (1.6 - .6 * flight);
  vec2 at = home + (dir * ease + side * sin(flight * 3.14159 * (1. + aRand.w)) * .18 * flight) * reach * (uRole < .5 ? 1. : -1.);
  float alive = step(0., own) * step(own, 1.);
  // Full size (a tile of the picture) at the ground end of the flight, a small mote in the air.
  float big = uRole < .5 ? 1. - smoothstep(0., .3, own) : smoothstep(.7, 1., own);
  vHome = home;
  vAlpha = alive * (uRole < .5 ? 1. - smoothstep(.5, 1., own) : smoothstep(0., .45, own));
  vSize = uCell * mix(.75 + .7 * aRand.x, 1.7, big);
  vGlow = 1. + .3 * (1. - big);
  gl_PointSize = vSize * alive;
  gl_Position = vec4(at * 2. - 1., 0., 1.);
}`;
const SWARM_FRAG = /* glsl */`
uniform sampler2D tA, tB; uniform vec2 uRes; uniform float uRole; varying vec2 vHome; varying float vAlpha, vSize, vGlow;
void main() {
  vec2 p = gl_PointCoord - .5;
  float edge = smoothstep(.5, .28, length(p)) * vAlpha;
  if (edge < .01) discard;
  vec2 uv = vHome + vec2(p.x, -p.y) * vSize / uRes;
  vec3 c = (uRole < .5 ? texture2D(tA, uv).rgb : texture2D(tB, uv).rgb) * vGlow;
  gl_FragColor = vec4(c, edge);
}`;
const PROBE = `${NOISE} varying vec2 vUv; void main() { float s = 0.; vec3 p = vec3(vUv * 9., 1.); for (int i = 0; i < 24; i++) { s += fbm3(p); p = p * 1.07 + 1.3; } gl_FragColor = vec4(vec3(s / 24.), 1.); }`;

export class FilmRenderer {
  // options: tier (one of film.js TIERS; otherwise measured), maxSs (a cap on supersampling: Studio's live preview passes 1).
  constructor(width, height, { tier, maxSs } = {}) {
    this.w = width; this.h = height; this.lost = 0;
    this.gl = document.createElement('canvas'); this.gl.width = width; this.gl.height = height;
    this.gl.addEventListener('webglcontextlost', event => { this.lost++; event.preventDefault(); });
    const context = this.gl.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!context) throw new Error('Film shots need WebGL2, which this computer\'s browser could not start.');
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas: this.gl, context });
    renderer.setPixelRatio(1); renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setClearColor(0x000000, 1);
    // Float colour targets carry the scene's light before the tone curve. Without them: 8-bit targets and the plain tier.
    const float = !!(context.getExtension('EXT_color_buffer_float') || context.getExtension('EXT_color_buffer_half_float'));
    context.getExtension('OES_texture_float_linear');
    this.floatType = float ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene(); this.quadScene.add(this.quad);
    const probe = float ? this._probe() : null;
    const measured = !float ? 'plain' : probe <= PROBE_BANDS.high ? 'high' : probe <= PROBE_BANDS.standard ? 'standard' : 'low';
    this.tier = !float ? 'plain' : TIERS.includes(tier) ? tier : measured;
    const q = this.quality = { ...QUALITY[this.tier] };
    if (maxSs) q.ss = Math.min(q.ss, maxSs);
    const info = context.getExtension('WEBGL_debug_renderer_info');
    this.info = { renderer: info ? context.getParameter(info.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.RENDERER), webgl2: true, three: THREE.REVISION,
      ss: q.ss, tier: this.tier, tierFrom: !float ? 'no float render targets' : TIERS.includes(tier) ? 'given' : 'measured', probeMs: probe, floatTargets: float };
    const W = this.W = Math.round(width * q.ss), H = this.H = Math.round(height * q.ss);
    const target = (w, h, depth = false) => {
      const t = new THREE.WebGLRenderTarget(w, h, { type: this.floatType, depthBuffer: depth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      if (depth) { t.depthTexture = new THREE.DepthTexture(w, h); t.depthTexture.type = THREE.FloatType; }
      return t;
    };
    this.sceneRT = target(W, H, true); this.fogRT = target(W, H); this.dofRT = target(width, height);
    const bw = Math.round(width / 2), bh = Math.round(height / 2);
    this.bloomRT = [target(bw, bh), target(bw, bh), target(bw, bh)];
    this.shotRT = [target(width, height), target(width, height)]; this.joinRT = target(width, height);
    const pass = (fragmentShader, uniforms, defines = {}) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false });
    const tex = () => ({ value: null }), num = (v = 0) => ({ value: v }), v3 = () => ({ value: new THREE.Vector3() });
    this.fog = pass(FOG, { tColor: tex(), tDepth: tex(), uInv: { value: new THREE.Matrix4() }, uCam: v3(), uSun: v3(), uSunColor: { value: new THREE.Color() }, uFogColor: { value: new THREE.Color() }, uWind: v3(),
      uFog: num(), uMist: num(), uBase: num(), uFalloff: num(), uNoiseScale: num(1), uNoise: num(), uTime: num(), uScatter: num(), uMaxDist: num(1), uSkyDist: num(1) }, { FOG_STEPS: q.fog });
    this.dof = q.dof ? pass(DOF, { tColor: tex(), tDepth: tex(), uPx: { value: new THREE.Vector2(1 / width, 1 / height) }, uNear: num(.1), uFar: num(100), uFocus: num(1), uCocK: num(), uRadius: num(), uSky: num() }, { DOF_SAMPLES: q.dof }) : null;
    this.copy = pass('uniform sampler2D tColor; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.); }', { tColor: tex() });
    this.bright = pass(BRIGHT, { tColor: tex() }); this.blur = pass(BLUR, { tColor: tex(), uStep: { value: new THREE.Vector2() } });
    this.grade = pass(GRADE, { tColor: tex(), tBloom: tex(), tWide: tex(), uBloom: num(), uExposure: num(1), uVignette: num(), uTone: num(1), uAspect: num(width / height) });
    this.join = pass(JOIN, { tA: tex(), tB: tex(), uP: num(), uKind: num(), uRA: num(1), uRB: num(1), uAspect: num(width / height),
      uA: { value: new THREE.Vector2(.5, .5) }, uB: { value: new THREE.Vector2(.5, .5) }, uPx: { value: new THREE.Vector2(1 / width, 1 / height) } });
    this.output = pass(OUTPUT, { tColor: tex(), uGrain: num(), uSeed: num() });
    // The particle grid: one point per cell of the frame.
    const cols = Math.ceil(width / q.cell), rows = Math.ceil(height / q.cell), homes = new Float32Array(cols * rows * 3), rand = new Float32Array(cols * rows * 4);
    let seed = 1234567;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    for (let y = 0, i = 0; y < rows; y++) for (let x = 0; x < cols; x++, i++) {
      homes.set([(x + .5) * q.cell / width, (y + .5) * q.cell / height, 0], i * 3); rand.set([random(), random(), random(), random()], i * 4);
    }
    const grid = new THREE.BufferGeometry();
    grid.setAttribute('position', new THREE.BufferAttribute(homes, 3)); grid.setAttribute('aRand', new THREE.BufferAttribute(rand, 4));
    this.swarm = new THREE.Points(grid, new THREE.ShaderMaterial({ vertexShader: SWARM_VERT, fragmentShader: SWARM_FRAG,
      uniforms: { tA: tex(), tB: tex(), uP: num(), uRole: num(), uCell: num(q.cell), uAspect: num(width / height), uRes: { value: new THREE.Vector2(width, height) } },
      depthTest: false, depthWrite: false, transparent: true }));
    this.swarm.frustumCulled = false;
    this.swarmScene = new THREE.Scene(); this.swarmScene.add(this.swarm);
    this.camera = new THREE.PerspectiveCamera(40, width / height, .1, 1000);
    this.worlds = new Map();
    this._inverse = new THREE.Matrix4(); this._point = new THREE.Vector3();
  }

  // Milliseconds for a fixed noise-heavy frame (1280 x 720, 72 noise octaves a pixel), the median of three after a
  // warm-up that also compiles the shader. Reading a pixel back makes the GPU finish before the clock is read.
  _probe() {
    const target = new THREE.WebGLRenderTarget(1280, 720, { depthBuffer: false }), material = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: PROBE, depthTest: false, depthWrite: false });
    const pixel = new Uint8Array(4), times = [];
    this.quad.material = material;
    for (let i = 0; i < 4; i++) {
      const began = performance.now();
      this.renderer.setRenderTarget(target); this.renderer.render(this.quadScene, this.flat);
      this.renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
      if (i) times.push(performance.now() - began);
    }
    this.renderer.setRenderTarget(null); target.dispose(); material.dispose();
    return Math.round(times.sort((a, b) => a - b)[1] * 10) / 10;
  }

  _run(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target); this.renderer.render(this.quadScene, this.flat);
  }

  // The world of one shot, built once and reused for every frame of the beat; a few recent ones stay built.
  world(beat) {
    if (this.worlds.has(beat.id)) { const w = this.worlds.get(beat.id); this.worlds.delete(beat.id); this.worlds.set(beat.id, w); return w; }
    const world = buildWorld(beat.shot, this.quality, { renderer: this.renderer, w: this.w, h: this.h, ss: this.quality.ss, floatType: this.floatType });
    this.worlds.set(beat.id, world);
    while (this.worlds.size > 3) { const [old, value] = this.worlds.entries().next().value; this.worlds.delete(old); value.dispose(); }
    return world;
  }

  // One shot at `seconds` into it (negative before its cut, past its length after: a hand-off shows both), through the
  // post chain into shot target `slot`. Returns where its subject is on screen, for a match cut.
  _shot(beat, seconds, slot) {
    const { renderer: r, quality: q, w, h, W, H, camera } = this, shot = beat.shot, world = this.world(beat), D = DEFAULTS[shot.environment];
    const u = pathAt(beat, seconds), cam = cameraAt(shot, u);
    camera.fov = fovOf(cam.lens, w, h) * 180 / Math.PI; camera.aspect = w / h; camera.near = D.near; camera.far = D.far; camera.updateProjectionMatrix();
    camera.position.set(...cam.pos); camera.up.set(0, 1, 0); camera.lookAt(...cam.look); camera.updateMatrixWorld();
    const ctx = { t: seconds, u, camera, shot, light: world.light, renderer: r, W, H, focus: 1, cocK: 0, maxCoc: MAX_COC * H };
    world.update(ctx);                                        // first for the subject's place (auto focus needs it)
    const anchor = world.anchor(seconds), focus = cam.focus > 0 ? cam.focus : Math.max(D.near * 1.5, anchor.distanceTo(camera.position));
    // Close up (macro) the thin lens is held to s >= 2f, the 1:1 limit: depth of field then follows the magnification
    // instead of blurring everything when the subject is nearer than the focal length.
    const f = Math.min(cam.lens / 1000, focus / 2), side = SENSOR / 1000 * h / Math.max(w, h), s = Math.max(focus, f * 1.05);
    const cocOut = f * f / (cam.fstop * (s - f)) / side * h;  // circle of confusion in output pixels is cocOut * |d - s| / d
    ctx.focus = s; ctx.cocK = q.dof ? cocOut * q.ss : 0;
    world.update(ctx);
    world.scene.updateMatrixWorld();
    world.prepass?.(ctx);
    r.setRenderTarget(this.sceneRT); r.clear(); r.render(world.scene, camera);
    let colour = this.sceneRT.texture;
    const F = world.fog, air = shot.atmosphere;
    if (F && (air.fog > 0 || air.mist > 0)) {
      const fu = this.fog.uniforms;
      this._inverse.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
      fu.tColor.value = colour; fu.tDepth.value = this.sceneRT.depthTexture; fu.uInv.value.copy(this._inverse); fu.uCam.value.copy(camera.position);
      fu.uSun.value.copy(world.light.dir); fu.uSunColor.value.copy(world.light.sunColor); fu.uFogColor.value.copy(F.color); fu.uWind.value.set(...F.wind);
      fu.uFog.value = F.fog * air.fog; fu.uMist.value = F.mist * air.mist; fu.uBase.value = F.base; fu.uFalloff.value = F.falloff; fu.uNoiseScale.value = F.noiseScale;
      fu.uNoise.value = F.noise; fu.uTime.value = seconds + 50; fu.uScatter.value = F.scatter; fu.uMaxDist.value = F.maxDist; fu.uSkyDist.value = F.skyDist;
      this._run(this.fog, this.fogRT); colour = this.fogRT.texture;
    }
    // Depth of field: skipped when nothing in view would blur by half a pixel.
    const cocAt = d => cocOut * Math.abs(d - s) / d * .5, radius = Math.min(MAX_COC * h, Math.max(cocAt(D.near), cocAt(D.far)));
    if (this.dof && radius >= .5) {
      const du = this.dof.uniforms;
      du.tColor.value = colour; du.tDepth.value = this.sceneRT.depthTexture; du.uNear.value = D.near; du.uFar.value = D.far; du.uFocus.value = s; du.uCocK.value = cocOut; du.uRadius.value = radius; du.uSky.value = world.skyInFocus ? 1 : 0;   // a world of points draws its own bokeh
      this._run(this.dof, this.dofRT);
    } else { this.copy.uniforms.tColor.value = colour; this._run(this.copy, this.dofRT); }
    const bloom = q.bloom ? shot.grade.bloom : 0, [b1, tmp, b2] = this.bloomRT;
    if (bloom > 0) {
      this.bright.uniforms.tColor.value = this.dofRT.texture; this._run(this.bright, b1);
      const blur = (from, to, x, y) => { this.blur.uniforms.tColor.value = from.texture; this.blur.uniforms.uStep.value.set(x / b1.width, y / b1.height); this._run(this.blur, to); };
      blur(b1, tmp, 1.2, 0); blur(tmp, b1, 0, 1.2); blur(b1, tmp, 3.4, 0); blur(tmp, b2, 0, 3.4);
    }
    const gu = this.grade.uniforms;
    gu.tColor.value = this.dofRT.texture; gu.tBloom.value = b1.texture; gu.tWide.value = b2.texture; gu.uBloom.value = bloom;
    gu.uExposure.value = 2 ** shot.grade.exposure; gu.uVignette.value = shot.grade.vignette; gu.uTone.value = shot.grade.tone === 'aces' ? 1 : 0;
    this._run(this.grade, this.shotRT[slot]);
    // The subject on screen (0 to 1 from the bottom left) and its size as a share of the frame's height.
    const p = this._point.copy(anchor).project(camera), distance = anchor.distanceTo(camera.position);
    const clamp = v => Math.max(.08, Math.min(.92, v));
    return { x: clamp(p.x * .5 + .5), y: clamp(p.y * .5 + .5), r: Math.max(.02, Math.min(.6, world.radius / (distance * Math.tan(camera.fov * Math.PI / 360)) / 2)) };
  }

  _out(texture, grain, time) {
    const ou = this.output.uniforms;
    ou.tColor.value = texture; ou.uGrain.value = grain; ou.uSeed.value = Math.round(time * 1000) % 9973 / 9973;
    this._run(this.output, null);
    return this.gl;
  }

  // One frame of a shot, at the output size. Returns the canvas (the engine draws it as the beat's background).
  render(beat, seconds) {
    this._shot(beat, seconds, 0);
    return this._out(this.shotRT[0].texture, beat.shot.grade.grain, beat.start + seconds);
  }

  // One frame of a hand-off between two shots: `kind` from film.js INTO, p from 0 (all the first) to 1 (all the second).
  handOff(a, secondsA, b, secondsB, kind, p) {
    const sa = this._shot(a, secondsA, 0), sb = this._shot(b, secondsB, 1), ju = this.join.uniforms, r = this.renderer;
    ju.tA.value = this.shotRT[0].texture; ju.tB.value = this.shotRT[1].texture; ju.uP.value = p;
    ju.uKind.value = { dissolve: 0, match: 1, zoomblur: 2, 'fade-black': 3, particles: 4 }[kind] ?? 0;
    ju.uA.value.set(sa.x, sa.y); ju.uB.value.set(sb.x, sb.y); ju.uRA.value = sa.r; ju.uRB.value = sb.r;
    this._run(this.join, this.joinRT);
    if (kind === 'particles') {
      const su = this.swarm.material.uniforms;
      su.tA.value = this.shotRT[0].texture; su.tB.value = this.shotRT[1].texture; su.uP.value = p;
      r.autoClear = false; r.setRenderTarget(this.joinRT);
      for (const role of [0, 1]) { su.uRole.value = role; r.render(this.swarmScene, this.flat); }
      r.autoClear = true;
    }
    const grain = a.shot.grade.grain + (b.shot.grade.grain - a.shot.grade.grain) * p;
    return this._out(this.joinRT.texture, grain, a.start + secondsA);
  }

  // Milliseconds a frame of this beat takes here (the median of `runs`), the GPU made to finish before each reading.
  measure(beat, seconds, runs = 5) {
    const pixel = new Uint8Array(4), gl = this.renderer.getContext(), times = [];
    for (let i = 0; i <= runs; i++) {
      const began = performance.now();
      this.render(beat, seconds);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (i) times.push(performance.now() - began);
    }
    return Math.round(times.sort((x, y) => x - y)[Math.floor(times.length / 2)] * 10) / 10;
  }

  dispose() {
    for (const world of this.worlds.values()) world.dispose();
    this.worlds.clear();
    for (const t of [this.sceneRT, this.fogRT, this.dofRT, ...this.bloomRT, ...this.shotRT, this.joinRT]) { t.depthTexture?.dispose(); t.dispose(); }
    for (const m of [this.fog, this.dof, this.copy, this.bright, this.blur, this.grade, this.join, this.output, this.swarm.material]) m?.dispose();
    this.swarm.geometry.dispose(); this.quad.geometry.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss();
  }
}
