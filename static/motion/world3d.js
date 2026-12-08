// The 2.5D World pack's renderer: the world of world.js drawn with three.js (MIT, vendored in static/vendor/three; core
// three only, no add-ons) in the render window's WebGL. Same player contract as every video: the engine calls render()
// inside its synchronous drawFrame(t).
//
// The look: 3D sets from primitives with toon shading (a stepped light ramp) and a dark outline on every object (an
// inverted hull pushed out in screen space, so lines keep their weight), one soft sun shadow, and the people as flat
// drawings (rig.js, rolefigures.js role figures) on upright cards that turn to the camera. The cards are unlit, so a white
// face is pure white in any light, at dusk and at night too; a role figure's ink line is drawn each frame at the sets' own
// weight for its size and distance on screen (world.js inkWidth), so figures and sets share one line.
//
// Ordinary machines: createWorldRenderer() checks for WebGL2 and falls back to a plain 2D painter (PlainWorld) without
// it; with it, calibrate() times a test frame and picks a quality tier (world.js TIERS). Blender is not used by this pack.
import * as THREE from 'three';
import { fovs, project } from './stage.js';
import { drawCharacter } from './rig.js';
import { INK, OUTLINE_PX, TIERS, tierFor, primAt, particlesAt, birdsAt, inkWidth } from './world.js';

const zup = v => new THREE.Vector3(v[0], v[2], -v[1]);   // a world point in three's Y-up space
const FEET = .03, FIGURE = .72, CARD = .8;               // the figure on its card: feet line, height share, width to height

function shapes() {
  const flat = g => { const n = g.toNonIndexed(); n.computeVertexNormals(); g.dispose(); return n; };
  const up = g => g.rotateX(Math.PI / 2);                // three's Y axis to the world's Z
  const fill = { box: new THREE.BoxGeometry(1, 1, 1), cyl: up(new THREE.CylinderGeometry(.5, .5, 1, 24)), cone: up(new THREE.ConeGeometry(.5, 1, 24)),
    pyramid: flat(up(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4))), sphere: new THREE.SphereGeometry(.5, 24, 16) };
  // The outline hull pushes each vertex along its direction from the centre, so a box's corners stay closed.
  const hull = {};
  for (const [name, g] of Object.entries(fill)) {
    const h = hull[name] = g.clone(), pos = h.attributes.position, nor = h.attributes.normal, v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).normalize(); nor.setXYZ(i, v.x, v.y, v.z); }
  }
  return { fill, hull };
}
function outlineMaterial(width, w, h) {
  return new THREE.ShaderMaterial({ side: THREE.BackSide, fog: false,
    uniforms: { ink: { value: new THREE.Color(INK) }, width: { value: width }, resolution: { value: new THREE.Vector2(w, h) } },
    vertexShader: `uniform float width; uniform vec2 resolution;
      void main() {
        mat4 im = mat4(1.0);
        #ifdef USE_INSTANCING
          im = instanceMatrix;
        #endif
        vec3 s = vec3(length(im[0].xyz), length(im[1].xyz), length(im[2].xyz));
        vec4 clip = projectionMatrix * modelViewMatrix * im * vec4(position, 1.0);
        vec3 n = normalize(mat3(modelViewMatrix) * mat3(im) * (normal / s));
        float l = length(n.xy);
        vec2 d = l > 1e-5 ? n.xy / l : vec2(0.0);
        float px = width * clamp(11.0 / max(clip.w, 0.01), 0.4, 1.35);
        clip.xy += d * px * 2.0 / resolution * clip.w * smoothstep(0.0, 0.3, l);
        gl_Position = clip;
      }`,
    fragmentShader: 'uniform vec3 ink; void main() { gl_FragColor = vec4(ink, 1.0);\n#include <colorspace_fragment>\n}' });
}
function skyMaterial(sky, sun) {
  return new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(sky.top) }, horizon: { value: new THREE.Color(sky.horizon) }, below: { value: new THREE.Color(sky.below) },
      glow: { value: new THREE.Color(sky.disc) }, sun: { value: sun } },
    vertexShader: 'varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 below; uniform vec3 glow; uniform vec3 sun; varying vec3 vDir;
      void main() {
        float h = normalize(vDir).y;
        // Banded, like the toon ramp on the ground.
        float k = floor(pow(clamp(h, 0.0, 1.0), 0.6) * 6.0 + 0.5) / 6.0;
        vec3 c = h > 0.0 ? mix(horizon, top, k) : mix(horizon, below, clamp(-h * 4.0, 0.0, 1.0));
        c += glow * 0.3 * step(0.985, max(dot(normalize(vDir), sun), 0.0));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }` });
}

export class WorldRenderer {
  constructor(width, height, { ss, tier } = {}) {
    this.w = width; this.h = height; this.forced = TIERS[tier] ? tier : null; this.maxSS = ss || 2;
    this.gl = document.createElement('canvas');
    this.lost = 0;
    this.gl.addEventListener('webglcontextlost', event => { this.lost++; event.preventDefault(); });
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas: this.gl, antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const ctx = renderer.getContext(), dbg = ctx.getExtension('WEBGL_debug_renderer_info');
    this.info = { renderer: dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER), webgl2: renderer.capabilities.isWebGL2, three: THREE.REVISION, world: true, plain: false };
    this.out = document.createElement('canvas'); this.out.width = width; this.out.height = height;
    this.octx = this.out.getContext('2d'); this.octx.imageSmoothingEnabled = true; this.octx.imageSmoothingQuality = 'high';
    this.camera = new THREE.PerspectiveCamera(40, width / height, .1, 400);
    this.shapes = shapes();
    const ramp = new Uint8Array([96, 96, 96, 255, 168, 168, 168, 255, 228, 228, 228, 255, 255, 255, 255, 255]);
    this.ramp = new THREE.DataTexture(ramp, 4, 1, THREE.RGBAFormat); this.ramp.minFilter = this.ramp.magFilter = THREE.NearestFilter; this.ramp.needsUpdate = true;
    this.scenes = new Map(); this.cards = new Map();
    this.cardGeometry = new THREE.PlaneGeometry(1, 1).translate(0, .5 - FEET, 0);
    this.blobGeometry = new THREE.CircleGeometry(1, 28);
    this.blobMaterial = new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: .26, depthWrite: false, fog: false });
    // A software renderer starts on the low tier; anything else is measured (calibrate).
    this.setTier(this.forced || (/swiftshader|llvmpipe|software|basic render/i.test(String(this.info.renderer)) ? 'low' : 'high'));
  }

  setTier(name) {
    this.tierName = name; this.tier = TIERS[name];
    const ss = this.ss = Math.min(this.tier.ss, this.maxSS);
    this.renderer.setSize(Math.round(this.w * ss), Math.round(this.h * ss), false);
    this.renderer.shadowMap.enabled = this.tier.shadow > 0;
    this._clear();
    Object.assign(this.info, { ss, tier: name });
  }
  _clear() {
    for (const built of this.scenes.values()) this._free(built);
    this.scenes.clear();
    for (const card of this.cards.values()) { card.texture.dispose(); card.mesh.material.dispose(); }
    this.cards.clear();
  }
  _free(built) {
    built.key?.shadow?.map?.dispose();
    built.scene.traverse(o => { if (o.isInstancedMesh) { o.dispose(); o.material.dispose(); } else if (o.isMesh && o.userData.own) { o.geometry.dispose(); o.material.dispose(); } });
  }

  // The three.js scene of one world (model.key): built once and shared by every beat in that set.
  build(model) {
    const cached = this.scenes.get(model.key);
    if (cached) { this.scenes.delete(model.key); this.scenes.set(model.key, cached); return cached; }
    const scene = new THREE.Scene(), sky = model.sky, root = new THREE.Group();
    root.rotation.x = -Math.PI / 2; scene.add(root);
    const groups = new Map();
    for (const p of model.prims) {
      const key = `${p.shape}:${+p.lit}:${+p.outline}:${+p.cast}`;
      if (!groups.has(key)) groups.set(key, { shape: p.shape, lit: p.lit, outline: p.outline, cast: p.cast, list: [] });
      groups.get(key).list.push(p);
    }
    const animated = [], color = new THREE.Color();
    const width = OUTLINE_PX * this.w / 1080 * this.ss;
    for (const g of groups.values()) {
      const material = g.lit ? new THREE.MeshToonMaterial({ color: '#ffffff', gradientMap: this.ramp }) : new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
      const mesh = new THREE.InstancedMesh(this.shapes.fill[g.shape], material, g.list.length);
      mesh.castShadow = g.cast; mesh.receiveShadow = g.lit; mesh.frustumCulled = false;
      const hull = g.outline ? new THREE.InstancedMesh(this.shapes.hull[g.shape], outlineMaterial(width, this.w * this.ss, this.h * this.ss), g.list.length) : null;
      if (hull) hull.frustumCulled = false;
      g.list.forEach((p, i) => {
        mesh.setColorAt(i, color.set(p.color));
        this._place(mesh, hull, i, p, 0);
        if (p.anim) animated.push({ mesh, hull, i, p });
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      root.add(mesh); if (hull) root.add(hull);
    }
    const built = { scene, root, animated };
    const sun = zup(sky.sun).normalize();
    if (!model.enclosed) {
      const dome = built.dome = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), skyMaterial(sky, sun));
      dome.userData.own = true; dome.renderOrder = -1; dome.frustumCulled = false; scene.add(dome);
      const disc = built.disc = new THREE.Mesh(new THREE.SphereGeometry(model.time === 'night' ? 7 : 10, 32, 16), new THREE.MeshBasicMaterial({ color: sky.disc, fog: false, toneMapped: false }));
      disc.userData.own = true; disc.frustumCulled = false; scene.add(disc); built.sun = sun;
      scene.fog = new THREE.Fog(new THREE.Color(sky.fog), 30, sky.far * 1.7);
    }
    scene.background = new THREE.Color(sky.horizon);
    scene.add(new THREE.HemisphereLight(new THREE.Color(sky.fill), new THREE.Color(sky.ground), sky.fillPower));
    const key = built.key = new THREE.DirectionalLight(new THREE.Color(sky.key), sky.keyPower);
    key.castShadow = this.tier.shadow > 0;
    if (key.castShadow) {
      key.shadow.mapSize.set(this.tier.shadow, this.tier.shadow);
      const sc = key.shadow.camera; sc.left = -24; sc.right = 24; sc.top = 24; sc.bottom = -24; sc.near = 1; sc.far = 120;
      key.shadow.bias = -.0006; key.shadow.normalBias = .05;
    }
    scene.add(key, key.target); built.sunDir = sun;
    // Smoke, dust and the like: small unlit balls. Birds: two ink wings each.
    const dot = new THREE.InstancedMesh(new THREE.SphereGeometry(.5, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false, fog: false }), 280);
    dot.frustumCulled = false; dot.count = 0; root.add(dot); built.dots = dot;
    const wings = new THREE.InstancedMesh(this.shapes.fill.box, new THREE.MeshBasicMaterial({ color: INK, fog: false }), 24);
    wings.frustumCulled = false; wings.count = 0; root.add(wings); built.wings = wings;
    this.scenes.set(model.key, built);
    while (this.scenes.size > 4) { const [old, value] = this.scenes.entries().next().value; this.scenes.delete(old); this._free(value); }
    return built;
  }

  _place(mesh, hull, i, p, t) {
    const a = primAt(p, t), m = WorldRenderer.m, e = WorldRenderer.e;
    e.set(a.rot[0], a.rot[1], a.rot[2], 'ZYX');
    m.compose(WorldRenderer.v.set(a.pos[0], a.pos[1], a.pos[2]), WorldRenderer.q.setFromEuler(e), WorldRenderer.s.set(p.size[0] * a.scale, p.size[1] * a.scale, p.size[2] * a.scale));
    mesh.setMatrixAt(i, m); if (hull) hull.setMatrixAt(i, m);
  }
  _animate(built, model, t) {
    const touched = new Set();
    for (const { mesh, hull, i, p } of built.animated) { this._place(mesh, hull, i, p, t); touched.add(mesh); if (hull) touched.add(hull); }
    for (const mesh of touched) mesh.instanceMatrix.needsUpdate = true;
    const m = WorldRenderer.m, c = new THREE.Color(), dots = particlesAt(model, t, this.tier.particles).slice(0, 280);
    dots.forEach((d, i) => { built.dots.setMatrixAt(i, m.makeScale(d.size, d.size, d.size).setPosition(d.pos[0], d.pos[1], d.pos[2])); built.dots.setColorAt(i, c.set(d.color)); });
    built.dots.count = dots.length; built.dots.instanceMatrix.needsUpdate = true; if (built.dots.instanceColor) built.dots.instanceColor.needsUpdate = true;
    const birds = birdsAt(model, t), e = WorldRenderer.e, q = WorldRenderer.q, v = WorldRenderer.v, s = WorldRenderer.s;
    birds.forEach((b, n) => { for (const side of [-1, 1]) {
      // A wing hinged at the body: a thin slab out to one side, lifted by the flap.
      e.set(0, -side * b.flap, 0, 'ZYX'); q.setFromEuler(e);
      v.set(b.pos[0] + side * .5 * b.size * Math.cos(b.flap) * .5, b.pos[1], b.pos[2] + .5 * b.size * Math.sin(b.flap) * .5);
      built.wings.setMatrixAt(n * 2 + (side > 0 ? 1 : 0), m.compose(v, q, s.set(b.size * .5, b.size * .22, .035)));
    } });
    built.wings.count = birds.length * 2; built.wings.instanceMatrix.needsUpdate = true;
  }

  // A figure's card: its canvas, texture, the upright plane and its blob shadow.
  _card(key) {
    if (this.cards.has(key)) return this.cards.get(key);
    const canvas = document.createElement('canvas'); canvas.height = this.tier.texture; canvas.width = Math.round(this.tier.texture * CARD);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
    const mesh = new THREE.Mesh(this.cardGeometry, new THREE.MeshBasicMaterial({ map: texture, alphaTest: .5, toneMapped: false, fog: false, side: THREE.DoubleSide }));
    mesh.rotation.order = 'ZYX'; mesh.frustumCulled = false;
    const blob = new THREE.Mesh(this.blobGeometry, this.blobMaterial); blob.frustumCulled = false; blob.renderOrder = 1;
    const card = { canvas, g: canvas.getContext('2d'), texture, mesh, blob };
    this.cards.set(key, card); return card;
  }
  _actors(built, model, pose) {
    const specs = new Map([...model.cast, ...model.extras].map(a => [a.key, a.spec])), used = new Set();
    for (const a of pose.actors) {
      const spec = specs.get(a.key);
      if (!spec) continue;
      const card = this._card(a.key), { canvas, g } = card;
      used.add(card);
      g.clearRect(0, 0, canvas.width, canvas.height);
      drawCharacter(g, inked(spec, a, this.w), canvas.width / 2, canvas.height * (1 - FEET), canvas.height * FIGURE, a.state);
      card.texture.needsUpdate = true;
      const tall = a.height / FIGURE, dx = pose.camera.pos[0] - a.x, dy = pose.camera.pos[1] - a.y;
      // The card turns to the camera about its feet, and leans back toward a camera high above it.
      const lean = Math.max(0, Math.min(1.05, Math.atan2(pose.camera.pos[2] - a.height * .5, Math.hypot(dx, dy)) * .8));
      card.mesh.scale.set(tall * CARD, tall, 1); card.mesh.position.set(a.x, a.y, a.z);
      card.mesh.rotation.set(Math.PI / 2 - lean, 0, Math.atan2(dx, -dy));
      card.blob.position.set(a.x, a.y, .014); card.blob.scale.set(a.height * .24, a.height * .12, 1);
      if (card.mesh.parent !== built.root) { built.root.add(card.mesh); built.root.add(card.blob); }
    }
    for (const card of this.cards.values()) if (!used.has(card) && card.mesh.parent === built.root) { built.root.remove(card.mesh); built.root.remove(card.blob); }
  }

  _camera(camera) {
    const c = this.camera, f = fovs(camera.lens, this.w, this.h);
    c.aspect = this.w / this.h; c.fov = f.v * 180 / Math.PI; c.updateProjectionMatrix();
    c.position.copy(zup(camera.pos)); c.up.set(0, 1, 0); c.lookAt(zup(camera.target)); c.updateMatrixWorld();
  }

  // One frame of a world beat at the output size. Returns the output canvas (the engine draws it as the background).
  render(model, pose) {
    const built = this.build(model);
    this._animate(built, model, pose.clock);
    this._actors(built, model, pose);
    this._camera(pose.camera);
    if (built.dome) built.dome.position.copy(this.camera.position);
    if (built.disc) built.disc.position.copy(this.camera.position).addScaledVector(built.sun, 280);
    const target = zup(pose.camera.target);
    built.key.target.position.set(target.x, 0, target.z);
    built.key.position.copy(built.key.target.position).addScaledVector(built.sunDir, 50);
    built.scene.updateMatrixWorld();
    this.renderer.setRenderTarget(null); this.renderer.render(built.scene, this.camera);
    this.octx.clearRect(0, 0, this.w, this.h);
    this.octx.drawImage(this.gl, 0, 0, this.w, this.h);
    return this.out;
  }

  // The machine's tier from a measured test frame: a few frames of this world, timed to the GPU's finish. The result is
  // kept for this GPU and picture size, so every later mount (each chapter of a long render, each preview) draws on the
  // same tier and the same frame comes out the same.
  calibrate(model, pose) {
    if (this.forced) return this.tierName;
    const key = `kd-world-tier:${this.info.renderer}:${this.w}x${this.h}`;
    let saved = null;
    try { saved = localStorage.getItem(key); } catch { /* no storage: measure every time */ }
    if (TIERS[saved]) { if (saved !== this.tierName) this.setTier(saved); this.info.measured = false; return saved; }
    this.info.measured = true;
    const tierOf = this._measure(model, pose);
    try { localStorage.setItem(key, tierOf); } catch { /* measured again next time */ }
    return tierOf;
  }
  _measure(model, pose) {
    const measure = () => {
      const gl = this.renderer.getContext(), times = [];
      this.render(model, pose); gl.finish();
      for (let i = 0; i < 3; i++) { const t0 = performance.now(); this.render(model, { ...pose, clock: pose.clock + (i + 1) / 30 }); gl.finish(); times.push(performance.now() - t0); }
      return times.sort((a, b) => a - b)[1];
    };
    let ms = measure(), tier = tierFor(ms, this.tierName);
    while (tier !== this.tierName) { this.setTier(tier); ms = measure(); tier = tierFor(ms, this.tierName); }
    this.info.frameMs = Math.round(ms * 10) / 10;
    return this.tierName;
  }

  dispose() {
    this._clear();
    for (const g of [...Object.values(this.shapes.fill), ...Object.values(this.shapes.hull), this.cardGeometry, this.blobGeometry]) g.dispose();
    this.blobMaterial.dispose(); this.ramp.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss();
  }
}
Object.assign(WorldRenderer, { m: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler(), v: new THREE.Vector3(), s: new THREE.Vector3() });

// A role figure with its line at the sets' weight for where it stands in this frame (other forms keep their own).
function inked(spec, actor, w) {
  return spec.form === 'role' && actor.box ? { ...spec, outline: inkWidth(actor.box.height, actor.box.depth, w) } : spec;
}

// The plain fallback for a machine without WebGL2: the same world painted flat in 2D. Each primitive is the outline of
// its true shape (a box's corners, a cylinder's or cone's rims, a ball's surface) clipped at the lens, so ground that
// runs behind the camera still shows; the floor's flat pieces go down first, then everything upright far to near with
// the people, in its colour with an ink line; the air's dots and the birds on top. No shading or shadows.
const RIM = Array.from({ length: 16 }, (_, i) => [Math.cos(i / 16 * Math.PI * 2) / 2, Math.sin(i / 16 * Math.PI * 2) / 2]);
const BALL = [[0, 0, .5], [0, 0, -.5]];
for (const lat of [-.42, -.21, 0, .21, .42]) for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2, r = Math.sqrt(.25 - lat * lat); BALL.push([Math.cos(a) * r, Math.sin(a) * r, lat]); }
const SHAPE = {
  box: [-.5, .5].flatMap(x => [-.5, .5].flatMap(y => [[x, y, -.5], [x, y, .5]])),
  cyl: RIM.flatMap(([x, y]) => [[x, y, -.5], [x, y, .5]]), cone: [...RIM.map(([x, y]) => [x, y, -.5]), [0, 0, .5]],
  pyramid: [[-.5, -.5, -.5], [.5, -.5, -.5], [.5, .5, -.5], [-.5, .5, -.5], [0, 0, .5]], sphere: BALL,
};
const NEAR = .2;
export class PlainWorld {
  constructor(width, height) {
    this.w = width; this.h = height; this.lost = 0;
    this.out = document.createElement('canvas'); this.out.width = width; this.out.height = height;
    this.g = this.out.getContext('2d');
    this.info = { renderer: 'plain 2D painter (no WebGL2)', webgl2: false, three: THREE.REVISION, world: true, plain: true, ss: 1, tier: 'plain' };
  }
  build() {}
  calibrate() { return 'plain'; }
  dispose() {}
  // A primitive's outline on screen (null when it is wholly behind the lens) and the depth of its nearest point.
  outline(p, a, cam, f) {
    const { w, h } = this, [rx, ry, rz] = a.rot, world = [], depth = [];
    for (const [ux, uy, uz] of SHAPE[p.shape] || SHAPE.box) {
      let x = ux * p.size[0] * a.scale, y = uy * p.size[1] * a.scale, z = uz * p.size[2] * a.scale, t;
      t = y * Math.cos(rx) - z * Math.sin(rx); z = y * Math.sin(rx) + z * Math.cos(rx); y = t;
      t = x * Math.cos(ry) + z * Math.sin(ry); z = -x * Math.sin(ry) + z * Math.cos(ry); x = t;
      t = x * Math.cos(rz) - y * Math.sin(rz); y = x * Math.sin(rz) + y * Math.cos(rz); x = t;
      const q = [a.pos[0] + x, a.pos[1] + y, a.pos[2] + z];
      world.push(q); depth.push((q[0] - cam.pos[0]) * f[0] + (q[1] - cam.pos[1]) * f[1] + (q[2] - cam.pos[2]) * f[2]);
    }
    const front = world.filter((q, i) => depth[i] > NEAR);
    if (!front.length) return null;
    const pts = front.map(q => project(cam, q, w, h));
    // Where the shape crosses the lens plane: every segment from a point in front to one behind (the shape is convex, so
    // these and the points in front outline what is in front of the lens).
    if (front.length < world.length) for (let i = 0; i < world.length; i++) for (let j = 0; j < world.length; j++) {
      if (!(depth[i] > NEAR) || depth[j] > NEAR) continue;
      const u = (depth[i] - NEAR * 1.01) / (depth[i] - depth[j]);
      pts.push(project(cam, world[i].map((v, k) => v + (world[j][k] - v) * u), w, h));
    }
    return { hull: hullOf(pts.filter(q => Number.isFinite(q[0]) && Number.isFinite(q[1]))), nearest: Math.max(NEAR, Math.min(...depth)) };
  }
  render(model, pose) {
    const { g, w, h } = this, cam = pose.camera, sky = model.sky;
    const fl = Math.hypot(cam.target[0] - cam.pos[0], cam.target[1] - cam.pos[1], cam.target[2] - cam.pos[2]) || 1;
    const f = [0, 1, 2].map(i => (cam.target[i] - cam.pos[i]) / fl);
    const far = [cam.pos[0] + f[0] * 1e4, cam.pos[1] + f[1] * 1e4, 0];
    const horizon = Math.max(0, Math.min(h, project({ ...cam }, far, w, h)[1] || h * .5));
    const grad = g.createLinearGradient(0, 0, 0, horizon); grad.addColorStop(0, sky.top); grad.addColorStop(1, sky.horizon);
    g.fillStyle = grad; g.fillRect(0, 0, w, horizon);
    g.fillStyle = model.prims[0]?.color || sky.below; g.fillRect(0, horizon, w, h - horizon);
    const floor = [], items = [];
    for (const p of model.prims) {
      const a = primAt(p, pose.clock), shape = this.outline(p, a, cam, f), hull = shape?.hull;
      if (!hull || hull.length < 3) continue;
      // Far to near by the middle of its centre and its nearest point: a dome sunk into its building goes down first, and
      // the building's front then covers the part inside.
      const depth = ((a.pos[0] - cam.pos[0]) * f[0] + (a.pos[1] - cam.pos[1]) * f[1] + (a.pos[2] - cam.pos[2]) * f[2] + shape.nearest) / 2;
      // The floor's flat pieces (ground, paving, rugs, road paint) lie under everything upright, the higher on top.
      if (p.size[2] * a.scale <= .3 && a.pos[2] + p.size[2] / 2 <= .06 && !p.rot[0] && !p.rot[1]) floor.push({ top: a.pos[2] + p.size[2] / 2, depth, hull, p });
      else items.push({ depth, hull, p });
    }
    floor.sort((a, b) => a.top - b.top || b.depth - a.depth);
    const specs = new Map([...model.cast, ...model.extras].map(a => [a.key, a.spec]));
    for (const a of pose.actors) if (a.box && specs.get(a.key)) items.push({ depth: a.box.depth, actor: a, spec: specs.get(a.key) });
    items.sort((a, b) => b.depth - a.depth);
    g.lineJoin = 'round';
    for (const item of [...floor, ...items]) {
      if (item.actor) { const b = item.actor.box; drawCharacter(g, inked(item.spec, item.actor, w), b.x + b.w / 2, b.y + b.h, b.h, item.actor.state); continue; }
      g.beginPath(); item.hull.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath();
      g.fillStyle = item.p.color; g.fill();
      if (item.p.outline) { g.strokeStyle = INK; g.lineWidth = Math.max(1.5, w / 1080 * 3 * Math.min(1.3, 11 / Math.max(.5, item.depth))); g.stroke(); }
    }
    // The air's life: dust, pollen or leaves as dots, and the birds as small ink wings.
    const perMetre = h / 2 / Math.tan(fovs(cam.lens, w, h).v / 2);       // pixels a metre at depth 1
    for (const d of particlesAt(model, pose.clock, .5)) {
      const [x, y, z] = project(cam, d.pos, w, h);
      if (!(z > NEAR)) continue;
      g.fillStyle = d.color; g.beginPath(); g.arc(x, y, Math.max(1, d.size / 2 * perMetre / z), 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = INK; g.lineCap = 'round';
    for (const b of birdsAt(model, pose.clock)) {
      const [x, y, z] = project(cam, b.pos, w, h), s = b.size * .5 * perMetre / Math.max(1, z);
      if (!(z > NEAR) || s < 1) continue;
      g.lineWidth = Math.max(1.2, s * .18); g.beginPath(); g.moveTo(x - s, y - s * b.flap * .6); g.lineTo(x, y); g.lineTo(x + s, y - s * b.flap * .6); g.stroke();
    }
    return this.out;
  }
}
function hullOf(points) {
  const pts = points.map(p => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of pts.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// WebGL2 or the plain painter. `plain: true` forces the painter (tests, and a person's own choice on a weak machine).
export function createWorldRenderer(width, height, options = {}) {
  if (!options.plain) {
    try {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (probe) { probe.getExtension('WEBGL_lose_context')?.loseContext(); return new WorldRenderer(width, height, options); }
    } catch { /* fall through to the painter */ }
  }
  return new PlainWorld(width, height);
}
