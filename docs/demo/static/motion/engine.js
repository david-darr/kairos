import { clamp, expoOut, pop, backOut, range, inOut, hash, seededRandom, zoomAbout, scrim, card, windowReveal, BAYER, contrast, readable, luminance, rgb } from './kit.js';
import { drawScene, sceneBoxes, groundLine, packCard, drawCardSky, drawCardWorld } from './scene.js';
import { stageModel, stagePose, labelsAt, actorBoxes } from './stage.js';
import { voxelModel, voxelPose, asStage } from './voxel.js';
import { storyModel, storyPose, voxelAsStory, classicBoxes, classicLabels, poseAt, avatarCamera, wordStarts, timeOf } from './classic.js';
import { LAYOUT as STORY, captionAt as storyWordAt, drawFrameParts, drawCaption as drawStoryCaption, edgeFlash, SPEAKER_COLOURS, CAPTION_FONT } from './story.js';
import { pathAt } from './film.js';
import { normalizeTracks, stateAt, drawOverlay, overlayBoxes, frameIndex } from './overlay.js';
import { canShow, drawShow, showLayout, showPictures, showState } from './bookends.js';
import { bandHeight, bandOf, drawLabel, drawScreen, normalizeRecording, pictureOf, screenLayout, screenState } from './screenshot.js';
import { pictureAt } from './screen.js';
import { worldModel, worldPose, onScreen, punchAt, INK } from './world.js';
import { isWord, normalizeProject, dimensions, safeArea, captionBand, captionAt, fitText, frameTime, beatAt, transitionAt, beatLayout, cameraAt, beatElapsed, transitionTransform, visibleBox, compositionAt, revealElapsed, titleReveal, listMarker } from './layout.js';

function lookTokens(canvas, supplied) {
  const doc = canvas.ownerDocument, root = getComputedStyle(doc.documentElement), probe = doc.createElement('span');
  probe.style.position = 'absolute'; probe.style.visibility = 'hidden';
  for (const [k, v] of Object.entries(supplied || {})) if (k.startsWith('--ds-')) probe.style.setProperty(k, String(v));
  doc.body.append(probe);
  const raw = key => supplied?.[`--ds-${key}`] ?? root.getPropertyValue(`--ds-${key}`).trim();
  const color = (key, fallback) => {
    probe.style.color = `var(--ds-${key}, ${fallback})`;
    return getComputedStyle(probe).color;
  };
  const bg = color('bg', 'Canvas'), text = color('text', 'CanvasText');
  probe.style.fontFamily = 'var(--ds-font-display, var(--ds-font-sans, sans-serif))';
  const display = getComputedStyle(probe).fontFamily;
  probe.style.fontFamily = 'var(--ds-font-sans, sans-serif)';
  const sans = getComputedStyle(probe).fontFamily;
  const result = { bg, text, surface: color('surface', bg), dim: color('text-dim', text), accent: color('accent', text),
    second: color('accent-2', text), onAccent: color('on-accent', bg), display, sans,
    radius: Math.max(0, parseFloat(raw('radius-m')) || 0), upper: ['upper', 'uppercase'].includes(raw('label-case')),
    weight: /^\d{3}$/.test(raw('display-weight')) ? raw('display-weight') : '700',
    italic: raw('display-style') === 'italic', pattern: raw('pattern') || (/sport|bold|dynamic/i.test(raw('mood')) ? 'stripes' : luminance(bg) < .3 ? 'grid' : 'dots') };
  probe.remove();
  result.palette = [result.text, result.dim, result.accent, result.second, result.onAccent, result.bg, result.surface];
  result.ink = readable(text, bg, result.palette);
  if (contrast(result.ink, bg) < 4.5) throw new Error('Motion look requires a text/background token pair with contrast >= 4.5:1');
  // Keep the gradient endpoint within the same contrast envelope as bare bg.
  const base = rgb(bg), surface = rgb(result.surface);
  result.backdrop = bg;
  for (let blend = 1; blend > 0; blend -= .05) {
    const endpoint = `rgb(${base.map((v, i) => Math.round(v * (1 - blend) + surface[i] * blend)).join(' ')})`;
    if ([text, result.dim, result.accent].every(c => contrast(readable(c, bg, result.palette), endpoint) >= 4.5)) { result.backdrop = endpoint; break; }
  }
  return result;
}
function buffer(doc, w, h) { const c = doc.createElement('canvas'); c.width = w; c.height = h; return c; }
function font(style, size, role) {
  return `${role !== 'body' && style.italic ? 'italic ' : ''}${role === 'body' ? 500 : style.weight} ${size}px ${role === 'body' ? style.sans : style.display}`;
}
// Missing-glyph metrics are checked in each look font; shapes need no font at all.
export function drawQuoteMark(g, style, x, y, size = 96) {
  g.save(); g.fillStyle = style.accent; g.textAlign = 'left'; g.textBaseline = 'top';
  for (const role of ['title', 'body']) {
    g.font = font(style, size, role);
    const width = g.measureText('\u201c').width;
    if (width > 0 && ['\u{10ffff}', '\ufffd', '?'].every(missing => Math.abs(width - g.measureText(missing).width) > .01)) {
      g.fillText('\u201c', x, y); g.restore(); return role;
    }
  }
  for (let i = 0; i < 2; i++) {
    const left = x + i * size * .32;
    g.beginPath(); g.moveTo(left + size * .24, y);
    g.quadraticCurveTo(left, y, left, y + size * .45);
    g.lineTo(left + size * .24, y + size * .45);
    g.lineTo(left + size * .24, y + size * .23);
    g.lineTo(left + size * .10, y + size * .23);
    g.quadraticCurveTo(left + size * .10, y + size * .08, left + size * .24, y + size * .06);
    g.closePath(); g.fill();
  }
  g.restore(); return 'shape';
}
function cover(ctx, img, box, contain = false) {
  const scale = (contain ? Math.min : Math.max)(box.w / img.naturalWidth, box.h / img.naturalHeight);
  const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
  ctx.save(); ctx.beginPath(); ctx.rect(box.x, box.y, box.w, box.h); ctx.clip();
  ctx.drawImage(img, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h); ctx.restore();
}

export function mount(canvas, input, options = {}) {
  if (!canvas?.getContext) throw new TypeError('mount requires a canvas');
  const project = normalizeProject(input), { width: w, height: h, aspect } = dimensions(options.aspect || project.aspects[0]);
  canvas.width = w; canvas.height = h;
  const doc = canvas.ownerDocument, ctx = canvas.getContext('2d'), style = lookTokens(canvas, options.tokens), safe = safeArea(aspect, project.captioned);
  style.plain = project.plain === true;
  // A style pack draws its copy beats in its own world (scene.js packCard); scenes and captions keep their own colours.
  const packLook = project.pack?.palette ? packCard(project.pack) : null;
  const cardStyle = packLook ? { ...style, bg: packLook.bg, backdrop: packLook.backdrop, text: packLook.text, dim: packLook.dim, accent: packLook.accent,
    second: packLook.second, surface: packLook.surface, onAccent: packLook.onAccent, rule: packLook.rule, pattern: 'flat', reportBg: packLook.worstBg,
    palette: [packLook.text, packLook.dim, packLook.accent] } : style;
  const styleOf = beat => beat.kind === 'scene' || beat.kind === 'stage' || beat.kind === 'voxel' || beat.kind === 'story' || beat.kind === 'shot' || beat.kind === 'world' || beat.kind === 'screen' || beat.kind === 'drawn' ? style : cardStyle;
  // Pack B (stage.js): 3D studio shots. three.js draws them here; with the Blender renderer this page is the overlay
  // pass instead (options.layer 'overlay'): stage shots stay transparent, everything else draws as usual, transitions
  // into and out of a stage shot are cuts, and the 3D pose of every frame is reported for Blender (kdPose).
  const overlay = options.layer === 'overlay', hasStage = project.beats.some(b => b.kind === 'stage');
  // Pack C (voxel.js): blocky voxel world shots, drawn by three.js here. Pack C has no Blender path (a video with voxel
  // beats never renders with Blender, core/video_store.py), so the overlay pass leaves them transparent like stage shots.
  // Pack C classic (classic.js, classic3d.js): the classic block world for story beats (the Story Short format, story.js)
  // and for voxel beats in the classic look. The pastel voxel look keeps voxel3d.js.
  const classicOf = beat => beat.kind === 'story' || (beat.kind === 'voxel' && beat.voxel.look === 'classic');
  const hasVoxel = project.beats.some(b => b.kind === 'voxel' && b.voxel.look !== 'classic');
  const hasClassic = project.beats.some(classicOf), hasStory = project.beats.some(b => b.kind === 'story');
  // The Cinematic film pack (film.js, film3d.js): `shot` beats, drawn by three.js here. Like Pack C they have no Blender
  // overlay path, so the overlay pass leaves them transparent.
  const hasShot = project.beats.some(b => b.kind === 'shot');
  const storyRect = hasStory ? STORY.scene : { x: 0, y: 0, w, h };
  const storied = new Map();
  const asStory = beat => { if (beat.kind === 'story') return beat; if (!storied.has(beat.id)) storied.set(beat.id, voxelAsStory(beat)); return storied.get(beat.id); };
  const models = new Map(), poses = new Map();
  let stage3d = null, voxel3d = null, classic3d = null, film3d = null, world3d = null;
  // The 2.5D World pack (world.js): flat ink-outlined people in toon 3D sets, drawn by world3d.js (three.js, or its plain
  // 2D painter without WebGL2). A world beat that follows another in the same set, on a cut, has its camera travel on
  // from where the last one was going instead of cutting.
  const hasWorld = project.beats.some(b => b.kind === 'world');
  const worldBefore = beat => {
    const prior = project.beats[project.beats.indexOf(beat) - 1];
    return prior && prior.kind === 'world' && prior.transition === 'cut' && modelOf(prior).key === modelOf(beat).key ? { beat: prior, model: modelOf(prior) } : null;
  };
  // A blast's blocks stay gone in later story beats at the same place: each classic model sees the blasts before it.
  const blastsBefore = beat => {
    const out = [], here = asStory(beat).story;
    for (const b of project.beats) {
      if (b === beat) break;
      if (b.kind !== 'story' || b.story.place !== here.place || b.story.seed !== here.seed) continue;
      out.push(...modelOf(b).blasts);
    }
    return out;
  };
  const modelOf = beat => {
    if (!models.has(beat.id)) models.set(beat.id, beat.kind === 'world' ? worldModel(beat, project.characters) : classicOf(beat) ? storyModel(asStory(beat), project.characters, blastsBefore(beat))
      : beat.kind === 'voxel' ? voxelModel(beat, project.characters) : stageModel(beat, project.characters));
    return models.get(beat.id);
  };
  const poseOf = (beat, seconds) => {
    const key = `${beat.id}:${seconds.toFixed(5)}`;
    if (!poses.has(key)) {
      if (poses.size > 64) poses.clear();
      poses.set(key, beat.kind === 'world' ? worldPose(modelOf(beat), beat, seconds, w, h, { feet: project.captioned ? band.y / h - (project.captionStyle === 'punch' ? .02 : .05) : .84, before: worldBefore(beat) })
        : classicOf(beat) ? storyPose(modelOf(beat), asStory(beat), seconds, storyRect.w, storyRect.h)
        : (beat.kind === 'voxel' ? voxelPose : stagePose)(modelOf(beat), beat, seconds, w, h, project.captioned));
    }
    return poses.get(key);
  };
  // The Story Short's talking avatar: whoever speaks the beat (the last speaker on a beat without a line), with a small
  // pop when the speaker changes; flashback runs for the grade and the edge flashes.
  const speakers = [], runs = [];
  {
    let last = '', changed = 0;
    project.beats.forEach((b, i) => {
      const who = b.kind === 'story' && b.speaker ? b.speaker : last;
      if (who !== last) changed = b.start;
      speakers[i] = { id: who, since: changed };
      last = who;
      const prev = runs.at(-1);
      if (b.kind === 'story' && b.flashback) { if (prev && prev.open && Math.abs(prev.end - b.start) < 1e-6) prev.end = b.end; else runs.push({ start: b.start, end: b.end, open: true }); }
      else if (prev) prev.open = false;
    });
  }
  const colourOf = id => project.characters[id]?.spec?.colour || SPEAKER_COLOURS[Math.max(0, Object.keys(project.characters).indexOf(id)) % SPEAKER_COLOURS.length];
  // Labels and figure boxes read a voxel beat in the stage's shape (its `voxel` as `stage`).
  const shaped = beat => beat.kind === 'voxel' ? asStage(beat) : beat;
  const measureCtx = buffer(doc, 1, 1).getContext('2d');
  const measure = (text, size, role) => { measureCtx.font = font(style, size, role); return measureCtx.measureText(text).width; };
  const images = new Map(), samples = new Map(), plans = new Map();
  // Overlay tracks (overlay.js): text, image, shape and video clips over the beats, under the captions. The editor
  // swaps them live while a clip is dragged on the canvas (setTracks), without a new mount.
  let media = input?.media && typeof input.media === 'object' ? input.media : {};
  let overlays = normalizeTracks(input?.tracks, media);
  // Video clips (step 7): the file's frames, decoded at upload (core/video_media.py), loaded on demand by number. The
  // render page awaits prepare(t) before each frame, so every frame draws exactly frame n of its file (strict); the
  // editor draws the nearest frame it already has while the exact one loads, and redraws when it arrives.
  const strict = options.strict === true, frames = new Map(), loading = new Map();
  const FRAME_CACHE = 360;
  // A file kept at its own size (it says its fps) counts for as many 1280 x 720 frames as it is large, so the memory stays the same.
  const room = name => recordings.has(name) ? Math.max(1, recordings.get(name).size[0] * recordings.get(name).size[1] / 921600) : media[name]?.fps ? Math.max(1, (media[name].width * media[name].height || 0) / 921600) : 1;
  const weights = new Map();
  // Screen recordings (screenshot.js): what the player page brought along, or else read once here. Their pictures load like a clip's frames.
  const recordings = new Map(Object.entries(input?.recordings && typeof input.recordings === 'object' ? input.recordings : {}).map(([id, r]) => [id, normalizeRecording(r)]).filter(([, r]) => r));
  let held = 0;
  function keepFrame(key, name, img) {
    frames.set(key, img); weights.set(key, room(name)); held += weights.get(key);
    while (held > FRAME_CACHE && frames.size > 1) { const oldest = frames.keys().next().value; held -= weights.get(oldest); weights.delete(oldest); frames.delete(oldest); }
  }
  const layers = Array.from({ length: 2 }, () => ({ bg: buffer(doc, w, h), fg: buffer(doc, w, h) }));
  let loaded = false, disposed = false;
  // Fitting a beat's words asks for the same widths many times over. They are remembered for that one fit only, so a
  // font that arrives later is measured afresh.
  const remembering = () => {
    const widths = new Map();
    return (text, size, role) => {
      const key = `${role}|${size}|${text}`;
      let width = widths.get(key);
      if (width === undefined) widths.set(key, width = measure(text, size, role));
      return width;
    };
  };
  const plan = beat => {
    if (!plans.has(beat.id)) plans.set(beat.id, beatLayout(beat, aspect, remembering(), { ...style, captioned: project.captioned, composition: project.plain ? 'center' : compositionAt(project.beats, project.beats.indexOf(beat)) }));
    return plans.get(beat.id);
  };
  const assetURL = name => {
    const base = new URL(options.assetsBase || 'assets/', doc.baseURI);
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    const url = new URL(encodeURIComponent(name), base);
    // Keep render-token authentication for a standalone player, including relative assets.
    const token = new URL(doc.URL).searchParams.get('rt');
    if (token && url.origin === new URL(doc.URL).origin) url.searchParams.set('rt', token);
    return url.href;
  };
  const loadImage = name => new Promise((resolve, reject) => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => { images.set(name, img); resolve(); };
    img.onerror = () => reject(new Error(`Motion image failed to load: ${name}`));
    img.src = assetURL(name);
  });
  const frameURL = (name, n) => { const url = new URL(assetURL(name.startsWith('rec-') ? 'recording' : 'media')); url.pathname += `/${name}/${n}.jpg`; return url.href; };
  // A drawn shot without its pictures stays an empty place: a preview says why, a render does not begin with one (core/video_drawn.py).
  const drawnShots = new Set(project.beats.map(b => b.drawn?.[aspect]).filter(Boolean));
  const loadRecordings = () => Promise.all([...new Set(project.beats.flatMap(b => b.show ? b.show.recordings : [b.screen?.recording, b.drawn?.[aspect]]).filter(id => id && !recordings.has(id)))].map(async id => {
    const url = new URL(assetURL('recording')); url.pathname += `/${id}`;
    // The closed render window refuses pictures that are not there; for a drawn shot that is the empty place, not a broken film.
    const answer = await fetch(url.href).catch(error => { if (drawnShots.has(id)) return {}; throw error; }), body = answer.ok ? normalizeRecording(await answer.json()) : null;
    if (body) recordings.set(id, body); else if (strict && !drawnShots.has(id)) throw new Error(`The recording ${id} could not be read.`);
  }));
  function loadFrame(name, n) {
    const key = `${name}:${n}`;
    if (frames.has(key)) return Promise.resolve(frames.get(key));
    if (loading.has(key)) return loading.get(key);
    const job = new Promise((resolve, reject) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => { loading.delete(key); keepFrame(key, name, img); resolve(img); options.onFrame?.(); };
      img.onerror = () => { loading.delete(key); reject(new Error(`Video frame failed to load: ${name} ${n}`)); };
      img.src = frameURL(name, n);
    });
    loading.set(key, job); job.catch(() => {});
    return job;
  }
  const videoClipsAt = t => overlays.filter(c => c.kind === 'video' && c.video && t >= c.start && t < c.end);
  // The picture of a drawn shot `seconds` after it began; the last one holds.
  const drawnPicture = (rec, seconds) => pictureAt(rec, clamp(seconds, 0, rec.seconds - 1e-4));
  // The recordings' pictures on screen at t (two while one shot hands over to the next), and a few after them.
  function picturesAt(t, ahead = 0) {
    const tr = transitionAt(project, t), beats = tr ? [project.beats[tr.from], project.beats[tr.to]] : [beatAt(project, t)], out = new Map();
    for (const b of beats) {
      const recs = showing(b);
      if (recs) for (let k = 0; k <= ahead; k++) for (const [i, n] of showPictures(b.show, recs, beatElapsed(b, t) + k / project.fps)) out.set(`${recs[i].id}:${n}`, [recs[i].id, n]);
      const rec = b.kind === 'screen' && recordings.get(b.screen.recording);
      const drawn = b.kind === 'drawn' && recordings.get(b.drawn[aspect]);
      if (drawn) for (let k = 0; k <= ahead; k++) { const n = drawnPicture(drawn, beatElapsed(b, t) + k / project.fps); out.set(`${b.drawn[aspect]}:${n}`, [b.drawn[aspect], n]); }
      if (rec) for (let k = 0; k <= ahead; k++) { const n = pictureOf(b.screen, rec, beatElapsed(b, t) + k / project.fps); out.set(`${b.screen.recording}:${n}`, [b.screen.recording, n]); }
    }
    return [...out.values()];
  }
  const has = ([name, n]) => frames.has(`${name}:${n}`);
  // Load the exact frames time t needs (and a few after it, not awaited).
  async function prepare(time) {
    const t = Math.min(Math.max(0, Number(time) || 0), project.duration);
    const clips = videoClipsAt(t);
    for (const c of clips) for (let k = 1; k <= 6; k++) loadFrame(c.video, Math.min(c.frames - 1, frameIndex(c, t) + k)).catch(() => {});
    for (const [name, n] of picturesAt(t, 6)) loadFrame(name, n).catch(() => {});
    await Promise.all([...clips.map(c => loadFrame(c.video, frameIndex(c, t))), ...picturesAt(t).map(([name, n]) => loadFrame(name, n))]);
  }
  // Draw at once when every frame t needs is loaded (always, without video clips); else load them, then draw.
  function drawWhenReady(time) {
    const t = Math.min(Math.max(0, Number(time) || 0), project.duration);
    if (videoClipsAt(t).every(c => frames.has(`${c.video}:${frameIndex(c, t)}`)) && picturesAt(t).every(has)) {
      drawFrame(time);
      if (videoClipsAt(t).length || picturesAt(t).length) prepare(t).catch(() => {});
      return Promise.resolve();
    }
    return prepare(t).then(() => drawFrame(time));
  }
  function frameFor(clip, t) {
    const n = frameIndex(clip, t), exact = frames.get(`${clip.video}:${n}`);
    if (exact) return exact;
    if (strict) throw new Error(`Video frame ${n} of ${clip.video.slice(0, 8)} was not ready; await prepare(t) before drawFrame(t).`);
    loadFrame(clip.video, n).catch(() => {});
    for (let d = 1; d <= 45; d++) { const near = frames.get(`${clip.video}:${n - d}`) || frames.get(`${clip.video}:${n + d}`); if (near) return near; }
    return null;
  }
  function screenPicture(name, n) {
    const exact = frames.get(`${name}:${n}`);
    if (exact) return exact;
    if (strict) throw new Error(`Picture ${n} of ${name} was not ready; await prepare(t) before drawFrame(t).`);
    loadFrame(name, n).catch(() => {});
    for (let d = 1; d <= 45; d++) { const near = frames.get(`${name}:${n - d}`) || frames.get(`${name}:${n + d}`); if (near) return near; }
    return null;
  }
  // The recordings a title or an end card shows, or null: then it is the plain card.
  const showing = beat => {
    if (!beat.show) return null;
    const recs = beat.show.recordings.map(id => recordings.has(id) ? { ...recordings.get(id), id } : null);
    return recs.every(Boolean) && canShow(beat.show.style, recs) ? recs : null;
  };
  const showAt = (beat, recs, seconds) => showState(beat.show, beat, recs, seconds, beat.end - beat.start, { w, h, foot: beat.captions.length ? band.y : h, measure });
  const opens = new Map(), scratches = new Map();
  const remember = (key, find) => { if (!opens.has(key)) opens.set(key, find()); return opens.get(key); };
  const scratch = (sw, sh) => { const key = `${sw}x${sh}`; if (!scratches.has(key)) scratches.set(key, buffer(doc, sw, sh)); const c = scratches.get(key).getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, sw, sh); return c; };
  const screenAt = (beat, seconds) => screenState(project, beat, recordings.get(beat.screen.recording) || null, seconds, beat.start + seconds, w, h, measure);
  const ready = (async () => {
    // Explicit loads activate @font-face rules before fonts.ready can resolve early.
    await Promise.all([doc.fonts.load(font(style, 96, 'title')), doc.fonts.load(font(style, 48, 'body')),
      ...[...new Set([...project.beats.map(b => b.image), ...overlays.map(c => c.image)].filter(Boolean))].map(loadImage)]);
    await Promise.all([doc.fonts.ready, loadRecordings()]);
    if (hasStage && !overlay) {
      const { StageRenderer } = await import('./stage3d.js');
      stage3d = new StageRenderer(w, h, { ss: options.ss || 2 });
      for (const beat of project.beats) if (beat.kind === 'stage') stage3d.build(modelOf(beat));
    }
    if (hasVoxel && !overlay) {
      const { VoxelRenderer } = await import('./voxel3d.js');
      voxel3d = new VoxelRenderer(w, h, { ss: options.ss || 2 });
      for (const beat of project.beats) if (beat.kind === 'voxel' && !classicOf(beat)) voxel3d.build(modelOf(beat));
    }
    if (hasClassic && !overlay) {
      const { ClassicRenderer } = await import('./classic3d.js');
      classic3d = new ClassicRenderer(w, h, { ss: options.ss || 2 });
      for (const beat of project.beats) if (classicOf(beat)) classic3d.build(modelOf(beat));
    }
    if (hasWorld && !overlay) {
      const { createWorldRenderer } = await import('./world3d.js');
      world3d = createWorldRenderer(w, h, { ss: options.ss, tier: options.tier, plain: options.plain === true });
      const first = project.beats.find(b => b.kind === 'world');
      for (const beat of project.beats) if (beat.kind === 'world') world3d.build(modelOf(beat));
      // The machine's quality tier, from a measured test frame of this video's first world.
      world3d.calibrate(modelOf(first), poseOf(first, 0));
    }
    if (hasShot && !overlay) {
      const { FilmRenderer } = await import('./film3d.js');
      film3d = new FilmRenderer(w, h, { tier: options.tier, maxSs: options.ss });
      film3d.world(project.beats.find(b => b.kind === 'shot'));
    }
    if (hasStory) await doc.fonts.load(`96px ${CAPTION_FONT}`).catch(() => {});
    if (disposed) { stage3d?.dispose(); stage3d = null; voxel3d?.dispose(); voxel3d = null; classic3d?.dispose(); classic3d = null; film3d?.dispose(); film3d = null; world3d?.dispose(); world3d = null; throw new Error('This preview was replaced before it was ready.'); }
    for (const beat of project.beats) plan(beat);
    await prepare(0).catch(error => { if (strict) throw error; });
    loaded = true; drawFrame(0);
  })();

  // The dark ground on a picture is there for the words over it; in a film with its own direction one without words is shown as it is.
  const dimmed = beat => !project.plain || plan(beat).some(b => b.kind === 'text');
  function background(g, beat, p) {
    const style = styleOf(beat);
    const seconds = p * (beat.end - beat.start);
    if (beat.kind === 'shot') { if (!overlay) g.drawImage(film3d.render(beat, seconds), 0, 0); return; }
    if (beat.kind === 'stage') {
      if (!overlay) g.drawImage(stage3d.render(modelOf(beat), poseOf(beat, seconds)), 0, 0);
      return;
    }
    if (beat.kind === 'story') { storyBackground(g, beat, seconds); return; }
    if (beat.kind === 'screen') {
      const rec = recordings.get(beat.screen.recording) || null, state = screenAt(beat, seconds);
      drawScreen(g, state, beat, rec, rec && screenPicture(beat.screen.recording, state.picture), { w, h, style, font }); return;
    }
    if (beat.kind === 'drawn') {
      const rec = recordings.get(beat.drawn[aspect]), img = rec && screenPicture(beat.drawn[aspect], drawnPicture(rec, seconds));
      if (img) { g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, w, h); } else { g.fillStyle = '#111111'; g.fillRect(0, 0, w, h); }
      return;
    }
    const recs = showing(beat);
    if (recs) { drawShow(g, beat.show, showAt(beat, recs, seconds), recs, { w, h, style, font, pictureOf: (i, n) => screenPicture(recs[i].id, n), image: images.get(beat.image) || null, scratch, remember }); return; }
    if (beat.kind === 'world') { if (!overlay) g.drawImage(world3d.render(modelOf(beat), poseOf(beat, seconds)), 0, 0); return; }
    if (classicOf(beat)) { if (!overlay) g.drawImage(classic3d.render(modelOf(beat), poseOf(beat, seconds)), 0, 0); return; }
    if (beat.kind === 'voxel') { if (!overlay) g.drawImage(voxel3d.render(modelOf(beat), poseOf(beat, seconds)), 0, 0); return; }
    g.fillStyle = style.bg; g.fillRect(0, 0, w, h);
    // A Pack A scene draws its own layered setting, props and cast (scene.js); the look keeps the type.
    if (beat.kind === 'scene') { drawScene(g, beat, project, w, h, groundLine(h, band, project.captioned), seconds, p); return; }
    if (packLook) drawCardSky(g, packLook, w, h, safe.y + safe.h);
    else if (!project.plain) {
      const gradient = g.createLinearGradient(0, 0, w, h);
      gradient.addColorStop(0, style.bg); gradient.addColorStop(1, style.backdrop);
      g.fillStyle = gradient; g.fillRect(0, 0, w, h);
    }
    const camera = cameraAt(beat.camera, p, hash(beat.id) % 100, beat.push);
    g.save(); g.translate(camera.dx * w, camera.dy * h);
    zoomAbout(g, w / 2, h / 2, camera.scale, () => {
      if (packLook) drawCardWorld(g, packLook, w, h, safe.y + safe.h, seconds);
      else {
      g.save(); g.translate(Math.sin(seconds * .21) * 22, Math.sin(seconds * .17) * 22); g.globalAlpha = .06; g.fillStyle = style.accent; g.strokeStyle = style.second; g.lineWidth = 2;
      if (project.plain) { /* the ground as it was chosen */ } else if (style.pattern === 'dots' || style.pattern === 'confetti') {
        for (let y = -44; y < h + 44; y += 44) for (let x = -44; x < w + 44; x += 44) { g.beginPath(); g.arc(x, y, style.radius > 10 ? 1.5 : 2.5, 0, Math.PI * 2); g.fill(); }
      } else if (['grain', 'noise'].includes(style.pattern)) {
        const random = seededRandom(beat.id);
        for (let i = 0; i < 3500; i++) g.fillRect(random() * w, random() * h, 2, 2);
      } else if (['waves', 'topo'].includes(style.pattern)) {
        for (let y = -100; y < h + 100; y += 54) {
          g.beginPath();
          for (let x = -80; x <= w + 80; x += 16) {
            const yy = y + Math.sin(x / 180 + seconds * .15 + y / 200) * (style.pattern === 'topo' ? 36 : 18);
            if (x === -80) g.moveTo(x, yy); else g.lineTo(x, yy);
          }
          g.stroke();
        }
      } else if (style.pattern !== 'flat' && !project.plain) {
        g.beginPath();
        for (let x = -h; x < w + h; x += 96) { g.moveTo(x, 0); g.lineTo(x + (style.pattern === 'stripes' ? h : 0), h); }
        if (style.pattern !== 'stripes') for (let y = 0; y < h; y += 96) { g.moveTo(0, y); g.lineTo(w, y); }
        g.stroke();
      }
      g.restore();
      }
      for (const box of plan(beat).filter(b => b.kind === 'image')) {
        const img = images.get(beat.image);
        if (img) {
          const paint = () => {
            if (beat.treatment === 'none' || box.contain) cover(g, img, box, box.contain);
            else treatment(g, img, box, beat.treatment, beat.image, style);
          };
          if (beat.kind === 'logo' || beat.kind === 'split') windowReveal(g, p * (beat.end - beat.start) / .45, box, paint);
          else paint();
          if (beat.kind === 'split' && !project.plain) {
            g.strokeStyle = style.accent; g.lineWidth = 3; g.strokeRect(box.x + 2, box.y + 2, box.w - 4, box.h - 4);
          }
        } else {
          card(g, box.x, box.y, box.w, box.h, style.surface, style.radius, style.surface);
          g.strokeStyle = style.accent; g.lineWidth = 6; g.strokeRect(box.x + 12, box.y + 12, box.w - 24, box.h - 24);
        }
      }
    });
    g.restore();
    if (beat.kind === 'image' && dimmed(beat)) scrim(g, w, h, style.bg, .55);
  }
  function treatment(g, img, box, kind, name, style) {
    const cols = Math.ceil(box.w / 9), rows = Math.ceil(box.h / 9), key = `${name}:${cols}:${rows}`;
    if (!samples.has(key)) {
      const c = buffer(doc, cols, rows), cg = c.getContext('2d', { willReadFrequently: true });
      cover(cg, img, { x: 0, y: 0, w: cols, h: rows });
      samples.set(key, cg.getImageData(0, 0, cols, rows).data);
    }
    const data = samples.get(key), cellW = box.w / cols, cellH = box.h / rows;
    g.save(); g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
    g.fillStyle = style.bg; g.fillRect(box.x, box.y, box.w, box.h);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4, lum = (data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722) / 255;
      if (kind === 'halftone') {
        g.fillStyle = style.accent; g.beginPath();
        g.arc(box.x + (x + .5) * cellW, box.y + (y + .5) * cellH, Math.min(cellW, cellH) * .53 * Math.sqrt(1 - lum), 0, Math.PI * 2); g.fill();
      } else {
        g.fillStyle = lum > (BAYER[(y & 3) * 4 + (x & 3)] + .5) / 16 ? style.second : style.accent;
        g.fillRect(box.x + x * cellW, box.y + y * cellH, cellW + .1, cellH + .1);
      }
    }
    g.restore();
  }
  // A Story Short frame: the avatar strip and the block scene from three.js, then the border, divider and grade in 2D.
  function avatarState(beat, seconds) {
    const index = project.beats.indexOf(beat), who = speakers[index], spec = project.characters[who.id]?.spec;
    if (!spec?.outfit) return null;
    const speaking = beat.speaker === who.id && seconds < beat.speechEnd;
    const open = speaking && 'AEOF'.includes(beat.mouth[Math.floor(seconds * 30 + 1e-6)] || 'X');
    const member = beat.story.cast.find(m => m.character === who.id);
    let mood = member?.mood || 'neutral';
    for (const c of member?.changes || []) if (c.mood && seconds >= timeOf(beat, c.at)) mood = c.mood;
    if (mood === 'splat') mood = 'sad';
    const t = beat.start + seconds;
    return { rect: STORY.avatar, colour: colourOf(who.id), outfit: spec.outfit, id: who.id, mood, open, blink: !open && Math.floor(t * 30) % 97 < 3,
      camera: avatarCamera(t, t - who.since), pose: poseAt('idle', t, { talking: speaking }) };
  }
  function storyBackground(g, beat, seconds) {
    if (overlay) return;
    const picture = classic3d.render(modelOf(beat), poseOf(beat, seconds), STORY.scene, avatarState(beat, seconds));
    const t = beat.start + seconds, run = beat.flashback ? runs.find(r => t >= r.start - 1e-6 && t < r.end + 1e-6) : null;
    // The flash marks a flashback's start and end, and the cut back to now.
    const after = !beat.flashback ? runs.find(r => Math.abs(r.end - beat.start) < 1e-6) : null;
    const flash = run ? edgeFlash(t - run.start, run.end - t) : after ? edgeFlash(t - after.end, -1) : 0;
    const index = project.beats.indexOf(beat);
    drawFrameParts(g, picture, { colour: colourOf(speakers[index].id), flashback: !!run, flash, tagPop: run && t - run.start < .12 ? 1.15 : 1 });
  }
  function storyCaption(beat, t) {
    if (!beat.say) return null;
    const seconds = t - beat.start, word = storyWordAt(beat, seconds, wordStarts(beat));
    return word && { ...word, colour: colourOf(beat.speaker) };
  }
  function drawClassicLabels(g, beat, seconds) {
    const pose = poseOf(beat, seconds);
    for (const l of classicLabels(modelOf(beat), beat.voxel.labels, pose, seconds, w, h)) {
      const big = Math.round(Math.min(w, h) * .062), small = Math.round(Math.min(w, h) * .03), pad = big * .32;
      const bw = Math.max(measure(l.text, big, 'title'), l.sub ? measure(l.sub, small, 'body') : 0) + pad * 2, bh = big * 1.05 + (l.sub ? small * 1.3 : 0) + pad * 1.4;
      const x = clamp(l.x - bw / 2, safe.x, safe.x + safe.w - bw), y = clamp(l.y - bh, safe.y, (project.captioned ? band.y : h) - 12 - bh);
      g.save(); g.globalAlpha = clamp(l.k * 1.4); card(g, x, y, bw, bh, labelCard, Math.min(28, bh / 3), 'rgba(35, 27, 46, .35)');
      g.fillStyle = labelInk; g.textAlign = 'center'; g.font = font(style, big, 'title'); g.fillText(l.text, x + bw / 2, y + pad * .7 + big * .88);
      if (l.sub) { g.font = font(style, small, 'body'); g.fillText(l.sub, x + bw / 2, y + pad * .7 + big * 1.05 + small * 1.05); }
      g.restore();
    }
  }
  function textState(box, beat, t) {
    const local = revealElapsed(beat, t, beat === project.beats[0]), quarter = 60 / project.bpm;
    const words = box.lines.flatMap(line => line.split(' ')), span = titleReveal(beat, project.bar).span;
    const subdivisions = 2 ** Math.max(0, Math.ceil(Math.log2((words.length + box.delay * 2) * quarter / Math.max(.02, span))));
    if (project.plain) return { local, step: 0, delay: 0, length: .3, words };       // all at once: how words come is the film's to choose
    const step = quarter / subdivisions, delay = box.delay * step * 2;
    return { local, step, delay, length: Math.min(.38, Math.max(.05, (beat.end - beat.start) * .18)), words };
  }
  // Floating numbers over heads: a card with the figure and a short line, popped in at the label's time, drawn by the
  // 2D engine so the type stays sharp and on-look in both renderers.
  const labelInk = '#231b2e', labelCard = '#ffffff';
  function stageLabels(beat, seconds) {
    const pose = poseOf(beat, seconds), out = [];
    for (const label of labelsAt(modelOf(beat), shaped(beat), pose, seconds, w, h)) {
      const big = Math.round(Math.min(w, h) * .062), small = Math.round(Math.min(w, h) * .03), pad = big * .32;
      const width = Math.max(measure(label.text, big, 'title'), label.sub ? measure(label.sub, small, 'body') : 0) + pad * 2;
      const height = big * 1.05 + (label.sub ? small * 1.3 : 0) + pad * 1.4;
      const floor = (project.captioned ? band.y : h) - 12;
      const x = clamp(label.x - width / 2, safe.x, safe.x + safe.w - width);
      let y = clamp(label.y - height, safe.y, floor - height);
      for (let pass = 0; pass < out.length; pass++) {
        const hit = out.find(o => x < o.box.x + o.box.w + 8 && o.box.x < x + width + 8 && y < o.box.y + o.box.h + 8 && o.box.y < y + height + 8);
        if (!hit) break;
        y = hit.box.y - height - 10;
      }
      out.push({ ...label, box: { x, y: Math.max(0, y), w: width, h: height }, big, small, pad });
    }
    return out;
  }
  function drawLabels(g, beat, seconds) {
    for (const l of stageLabels(beat, seconds)) {
      const { x, y, w: bw, h: bh } = l.box;
      g.save();
      g.translate(x + bw / 2, y + bh); g.scale(l.k, l.k); g.translate(-(x + bw / 2), -(y + bh));
      g.globalAlpha = clamp(l.k * 1.4);
      card(g, x, y, bw, bh, labelCard, Math.min(28, bh / 3), 'rgba(35, 27, 46, .35)');
      g.beginPath(); g.moveTo(x + bw / 2 - 14, y + bh - 1); g.lineTo(x + bw / 2, y + bh + 16); g.lineTo(x + bw / 2 + 14, y + bh - 1); g.fillStyle = labelCard; g.fill();
      g.fillStyle = labelInk; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      g.font = font(style, l.big, 'title'); g.fillText(l.text, x + bw / 2, y + l.pad * .7 + l.big * .88);
      if (l.sub) { g.font = font(style, l.small, 'body'); g.globalAlpha *= .8; g.fillText(l.sub, x + bw / 2, y + l.pad * .7 + l.big * 1.05 + l.small * 1.05); }
      g.restore();
    }
  }
  // A word-timed action lands with a small burst of ink lines over the character's head.
  function drawBursts(g, beat, seconds) {
    for (const a of poseOf(beat, seconds).actors) {
      if (a.burst === null || !a.box) continue;
      const k = expoOut(a.burst), cx = a.box.x + a.box.w / 2, cy = a.box.y - a.box.h * .06, r = a.box.h * (.1 + .12 * k);
      g.save(); g.globalAlpha = 1 - a.burst ** 2; g.lineCap = 'round';
      for (let i = 0; i < 5; i++) {
        const angle = -Math.PI * (.15 + .175 * i), c = Math.cos(angle), s = Math.sin(angle);
        for (const [width, colour] of [[a.box.h * .028, INK], [a.box.h * .013, '#ffffff']]) {
          g.beginPath(); g.moveTo(cx + c * r, cy + s * r); g.lineTo(cx + c * r * 1.7, cy + s * r * 1.7); g.lineWidth = width; g.strokeStyle = colour; g.stroke();
        }
      }
      g.restore();
    }
  }
  // A film shot's words: a wordmark in white over the picture (the look's display face, wide-set), fading in at the
  // shot's text_at. The 2D engine draws it so the type stays sharp whatever the 3D tier.
  function wordmark(beat, t) {
    if (!beat.text) return null;
    const local = t - beat.start - beat.shot.text_at, k = clamp(local / .9);
    if (k <= 0) return null;
    const size = Math.round(Math.min(w, h) * .092), spacing = size * .42;
    measureCtx.font = font(style, size, 'title');
    const text = beat.text.toUpperCase(), width = measureCtx.measureText(text).width + spacing * (Array.from(text).length - 1);
    const fit = Math.min(1, safe.w * .9 / Math.max(1, width)), subSize = Math.round(Math.min(w, h) * .03);
    return { text, sub: beat.sub, k: k * k * (3 - 2 * k), size: size * fit, spacing: spacing * fit, subSize,
      x: w / 2 - width * fit / 2, y: h / 2 - size * fit * .6, w: width * fit, h: size * fit * 1.1 };
  }
  function drawWordmark(g, beat, t) {
    const m = wordmark(beat, t);
    if (!m) return;
    g.save(); g.globalAlpha = m.k; g.fillStyle = '#ffffff'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.font = font(style, m.size, 'title'); g.letterSpacing = `${m.spacing}px`;
    g.fillText(m.text, m.x, m.y + m.size * .86);
    if (m.sub) { g.letterSpacing = `${m.subSize * .3}px`; g.font = font(style, m.subSize, 'body'); g.textAlign = 'center'; g.globalAlpha = m.k * .72; g.fillText(m.sub, w / 2 + m.subSize * .15, m.y + m.h + m.subSize * 1.6); }
    g.restore();
  }
  function foreground(g, beat, t) {
    const style = styleOf(beat);
    if (beat.kind === 'shot') { drawWordmark(g, beat, t); return; }
    if (beat.kind === 'screen' || beat.kind === 'drawn' || showing(beat)) return;     // its words are part of the picture
    if (beat.kind === 'story') {
      const c = storyCaption(beat, t);
      if (c) drawStoryCaption(g, c, c.colour, (text, size) => { measureCtx.font = `400 ${size}px ${CAPTION_FONT}`; return measureCtx.measureText(text).width; });
      return;
    }
    if (beat.kind === 'world') drawBursts(g, beat, beatElapsed(beat, t));
    if (beat.kind === 'stage' || (beat.kind === 'voxel' && !classicOf(beat))) drawLabels(g, beat, beatElapsed(beat, t));
    else if (beat.kind === 'voxel') drawClassicLabels(g, beat, beatElapsed(beat, t));
    if (beat.kind === 'image' && dimmed(beat)) {
      g.fillStyle = style.bg; g.fillRect(safe.x, safe.y + safe.h * .50, safe.w, safe.h * .50);
    }
    if (beat.kind === 'quote') {
      const title = plan(beat).find(b => b.role === 'title');
      // The mark is a large accent set against the quote's own size (condensed display fonts draw it small).
      const mark = title ? Math.round((title.size || 120) * 1.8) : 0;
      if (title && !project.plain) drawQuoteMark(g, style, title.x, Math.max(safe.y, title.y - mark * .62), mark);
    }
    let highlighted = false;
    for (const box of plan(beat).filter(b => b.kind === 'text')) {
      const state = textState(box, beat, t);
      if (state.local < state.delay) continue;
      if (beat.kind === 'scene' || beat.kind === 'stage' || beat.kind === 'voxel' || beat.kind === 'world') {
        // A scene's label sits on a card in the look's background, so it reads over any sky.
        const lineW = Math.max(...box.lines.map(line => measure(line, box.size, box.role)));
        const k = expoOut(state.local / state.length), pad = box.size * .28;
        g.save(); g.globalAlpha = .9 * k;
        card(g, box.x - pad + (box.align === 'center' ? (box.w - lineW) / 2 : 0), box.y + (box.h - box.lines.length * box.lineHeight) / 2 - pad * .6,
          lineW + pad * 2, box.lines.length * box.lineHeight + pad * 1.2, style.bg, Math.min(style.radius, 24), style.bg);
        g.restore();
      }
      const ink = readable(box.role === 'number' ? style.accent : box.role === 'body' ? style.dim : style.text, style.bg, style.palette);
      g.save(); g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
      g.font = font(style, box.size, box.role); g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      const blockH = box.lines.length * box.lineHeight, y0 = box.y + (box.h - blockH) * (box.composition === 'bottom' ? 1 : .5);
      let wordIndex = 0;
      box.lines.forEach((line, row) => {
        let x = box.x + (box.align === 'center' ? (box.w - measure(line, box.size, box.role)) / 2 : 0);
        for (const word of line.split(' ')) {
          const index = wordIndex++, start = state.delay + index * state.step, k = pop(state.local, start, state.length);
          if (state.local < start) { x += measure(word + ' ', box.size, box.role); continue; }
          const y = y0 + row * box.lineHeight + box.size * .88 + (project.plain ? 0 : box.size * .40 * (1 - k));
          const highlight = !project.plain && !highlighted && box.role !== 'body' && (box.role === 'number' || index === state.words.length - 1);
          if (highlight) highlighted = true;
          g.fillStyle = highlight ? readable(style.accent, style.bg, style.palette) : ink;
          g.globalAlpha = expoOut((state.local - start) / state.length);
          g.fillText(word, x, y);
          x += measure(word + ' ', box.size, box.role);
        }
      });
      g.restore();
      if (!project.plain && box.role !== 'body' && beat.kind !== 'scene' && beat.kind !== 'stage' && beat.kind !== 'voxel' && beat.kind !== 'world') {
        g.fillStyle = style.rule || style.accent;   // the rule is decoration: a pack's prop colour even where it would not read as text
        const k = expoOut(state.local / state.length);
        const ruleW = Math.min(box.w * .24, 240) * k;   // under the words: centred text grows its rule from the middle
        g.fillRect(box.x + (box.align === 'center' ? (box.w - ruleW) / 2 : 0), Math.min(safe.y + safe.h - 8, box.y + box.h + 8), ruleW, 6);
      }
      if (beat.kind === 'list' && box.role === 'body') {
        const marker = listMarker(box);
        g.fillStyle = style.accent; g.beginPath(); g.arc(marker.x, marker.y, marker.radius * clamp(pop(state.local, state.delay)), 0, Math.PI * 2); g.fill();
      }
    }
  }
  function renderLayer(beat, t, index) {
    const layer = layers[index];
    for (const [kind, c] of Object.entries(layer)) {
      const g = c.getContext('2d'); g.resetTransform(); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, w, h);
      g.save();
      if (kind === 'bg') background(g, beat, clamp(beatElapsed(beat, t) / (beat.end - beat.start)));
      else foreground(g, beat, t);
      g.restore();
    }
    return layer;
  }
  function active(t) {
    t = frameTime(project, t);
    const beat = beatAt(project, t);
    // The end-card hold also suppresses any incoming or outgoing transition.
    if (beat.kind === 'end' && t >= Math.max(beat.start, beat.end - 1.5)) return { t, beat, transition: null };
    const tr = transitionAt(project, t);
    // In the Blender overlay pass a 3D shot's picture comes from Blender underneath, so its transitions are cuts.
    if (tr && overlay && [tr.from, tr.to].some(i => project.beats[i].kind === 'stage' || classicOf(project.beats[i]))) return { t, beat, transition: null };
    // A Story Short cuts on its words: no transition into or out of a story beat.
    if (tr && (project.beats[tr.from].kind === 'story' || project.beats[tr.to].kind === 'story')) return { t, beat, transition: null };
    // A film shot's hand-off is three.js's work: none in the Blender overlay pass (its shots are transparent there).
    if (tr?.film && overlay) return { t, beat, transition: null };
    return { t, beat, transition: tr };
  }
  function composite(layer, tr, incoming, foregroundOnly = false) {
    const tf = transitionTransform(tr.kind, tr.p, incoming, w, h), k = inOut(tr.p);
    if (tr.kind === 'flip' && incoming !== (tr.p >= .5)) return;
    ctx.save();
    if (foregroundOnly) { ctx.beginPath(); ctx.rect(safe.x, safe.y, safe.w, safe.h); ctx.clip(); }
    if (incoming && ['dither', 'mosaic', 'wipe'].includes(tr.kind)) {
      ctx.beginPath();
      if (tr.kind === 'wipe') ctx.rect(0, 0, w * k, h);
      else {
        const cell = tr.kind === 'mosaic' ? 120 : 12;
        for (let y = 0; y < h; y += cell) for (let x = 0; x < w; x += cell) {
          const threshold = tr.kind === 'mosaic' ? hash(`${x}:${y}`) / 4294967296 : (BAYER[((y / cell) & 3) * 4 + ((x / cell) & 3)] + .5) / 16;
          if (tr.p > threshold) ctx.rect(x, y, cell, cell);
        }
      }
      ctx.clip();
    }
    if (tr.kind === 'whip') ctx.filter = `blur(${18 * Math.sin(Math.PI * tr.p)}px)`;
    if (tr.kind === 'zoom') ctx.globalAlpha = incoming ? k : 1 - k;
    ctx.translate(w / 2 + tf.dx, h / 2 + tf.dy); ctx.scale(tf.sx, tf.sy); ctx.translate(-w / 2, -h / 2);
    if (tr.kind === 'flip') {
      // Project a yawed card in strips: its far edge recedes vertically as well
      // as horizontally. The cosine squeeze alone would look like a flat wipe.
      const strips = 96, stripW = w / strips, yaw = Math.sin(Math.PI * tr.p);
      for (let i = 0; i < strips; i++) {
        const u = (i + .5) / strips, depth = incoming ? 1 - u : u;
        const projectedH = h / (1 + .28 * yaw * depth);
        ctx.drawImage(layer, i * stripW, 0, stripW, h, i * stripW, (h - projectedH) / 2, stripW + .4, projectedH);
      }
    } else ctx.drawImage(layer, 0, 0);
    // Deterministic motion trails; avoid filter-blurred copy and keep boxes exact.
    if (tr.kind === 'whip' && !foregroundOnly) {
      ctx.globalAlpha = .09 * Math.sin(Math.PI * tr.p);
      for (let i = 1; i <= 3; i++) ctx.drawImage(layer, i * 18, 0);
    }
    ctx.restore();
  }
  // Captions burn in from the script's measured parts, in a band below the beat's copy, over every transition.
  const band = captionBand(aspect), captionFits = new Map();
  const [capMin, capMax] = aspect === '16:9' ? [44, 62] : [46, 64], CAP_PAD = 20;
  const upper = project.pack?.captionCase === 'upper';
  // Over a recording the captions stand just above its chapter band.
  const raised = (t, height) => { const b = beatAt(project, frameTime(project, t)); return b.kind === 'screen' && bandOf(project, b, t, recordings.get(b.screen.recording) || null) ? h - bandHeight(w, h) - 33 - height : null; };
  function caption(t) {
    let part = project.captioned ? captionAt(project, t) : null;
    if (!part) return null;
    if (upper) part = { ...part, text: part.text.toUpperCase() };
    if (!captionFits.has(part.text)) captionFits.set(part.text, fitText(part.text, { w: band.w - CAP_PAD * 2, h: band.h - CAP_PAD * 2 }, { min: capMin, max: capMax, measure: (v, size) => measure(v, size, 'body') }));
    const over = raised(t, 0) !== null;
    if (over && !captionFits.has('screen:' + part.text)) captionFits.set('screen:' + part.text, fitText(part.text, { w: band.w - 54, h: band.h }, { min: 36, max: aspect === '9:16' ? 54 : 42, measure: (v, size) => measure(v, size, 'body') }));
    const capPad = over ? 13 : CAP_PAD, side = over ? 27 : CAP_PAD;
    const fit = captionFits.get((over ? 'screen:' : '') + part.text), lineW = Math.max(...fit.lines.map(line => measure(line, fit.size, 'body')));
    const boxW = Math.min(band.w, lineW + side * 2), boxH = fit.lines.length * fit.lineHeight + capPad * 2;
    return { part, fit, x: band.x + (band.w - boxW) / 2, y: raised(t, boxH) ?? band.y + (band.h - boxH) / 2, w: boxW, h: boxH, pad: capPad, over,
      color: readable(style.text, style.bg, style.palette) };
  }
  // The word being said at t, as its place in the fitted lines ({row, piece, index}), or null. Between two words the
  // one just said stays lit; before the first word nothing is.
  function currentWord(c, t) {
    const words = c.part.words;
    if (!words?.length || c.fit.truncated) return null;
    let k = -1;
    for (let i = 0; i < words.length; i++) if (t >= words[i].start) k = i;
    if (k < 0) return null;
    const pieces = c.fit.lines.map(line => line.split(' '));
    if (pieces.flat().length !== c.part.text.split(' ').length) return null;   // a word broken across lines: line captions
    let n = -1;
    for (let row = 0; row < pieces.length; row++) for (let i = 0; i < pieces[row].length; i++) if (isWord(pieces[row][i]) && ++n === k) return { row, piece: i, index: k };
    return null;
  }
  // Punch captions: the one or two words being said, bold in white with an ink outline, popping in on the word. A line
  // without word times keeps its line caption (undefined here).
  function punch(t) {
    const part = project.captioned ? captionAt(project, t) : null;
    if (!part) return null;
    if (!part.words) return undefined;
    const chunk = punchAt(part, t);
    if (!chunk) return null;
    const text = chunk.text.replace(/[,.;:]+$/u, '').toUpperCase(), max = aspect === '16:9' ? 118 : 132;
    const size = Math.floor(Math.min(max, max * (band.w - 48) / Math.max(1, measure(text, max, 'title')), (band.h - 8) / 1.12));
    const width = measure(text, size, 'title'), edge = size * .1;
    return { part, chunk, text, size, k: .82 + .18 * backOut(range(t, chunk.start - .02, chunk.start + .12)), colour: /[\d!]/.test(text) ? '#ffd84a' : '#ffffff',
      x: w / 2 - width / 2 - edge, y: raised(t, size * 1.12) ?? band.y + (band.h - size * 1.12) / 2, w: width + edge * 2, h: size * 1.12 };
  }
  function drawPunch(p) {
    const cx = p.x + p.w / 2, base = p.y + p.size * .93;
    ctx.save(); ctx.translate(cx, p.y + p.h / 2); ctx.scale(p.k, p.k); ctx.translate(-cx, -(p.y + p.h / 2));
    ctx.font = font(style, p.size, 'title'); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    ctx.strokeStyle = INK; ctx.lineWidth = p.size * .2; ctx.strokeText(p.text, cx, base + p.size * .035); ctx.strokeText(p.text, cx, base);
    ctx.fillStyle = p.colour; ctx.fillText(p.text, cx, base);
    ctx.restore();
  }
  function drawCaption(t) {
    if (beatAt(project, frameTime(project, t)).kind === 'story') return;     // a story beat draws its own word captions
    if (project.captionStyle === 'punch') { const p = punch(t); if (p !== undefined) { if (p) drawPunch(p); return; } }
    const c = caption(t);
    if (!c) return;
    ctx.save();
    if (c.over) { ctx.globalAlpha = .86; ctx.fillStyle = style.bg; ctx.beginPath(); ctx.roundRect(c.x, c.y, c.w, c.h, 18); ctx.fill(); }     // over a recording: a plain small box
    else { ctx.globalAlpha = .9; card(ctx, c.x, c.y, c.w, c.h, style.bg, Math.min(style.radius, 24), style.bg); }
    ctx.globalAlpha = 1;
    ctx.font = font(style, c.fit.size, 'body'); ctx.fillStyle = c.color; ctx.textBaseline = 'alphabetic';
    const word = project.captionStyle !== 'line' ? currentWord(c, t) : null;
    c.fit.lines.forEach((line, row) => {
      const baseline = c.y + c.pad + row * c.fit.lineHeight + c.fit.size * .88;
      if (!word || word.row !== row) { ctx.textAlign = 'center'; ctx.fillText(line, c.x + c.w / 2, baseline); return; }
      // The lit word's line in three pieces, left to right from the centred line's left edge.
      const pieces = line.split(' '), before = pieces.slice(0, word.piece).join(' '), lit = pieces[word.piece], after = pieces.slice(word.piece + 1).join(' ');
      const left = c.x + (c.w - measure(line, c.fit.size, 'body')) / 2, space = measure(' ', c.fit.size, 'body');
      const x1 = left + (before ? measure(before, c.fit.size, 'body') + space : 0), litW = measure(lit, c.fit.size, 'body');
      ctx.textAlign = 'left';
      if (before) ctx.fillText(before, left, baseline);
      if (after) ctx.fillText(after, x1 + litW + space, baseline);
      if (project.captionStyle === 'box') {
        const padX = c.fit.size * .1, top = baseline - c.fit.size * .92;
        ctx.fillStyle = style.accent; ctx.beginPath(); ctx.roundRect(x1 - padX, top, litW + padX * 2, c.fit.size * 1.16, Math.min(10, c.fit.size * .2)); ctx.fill();
        ctx.fillStyle = readable(style.onAccent, style.accent, style.palette);
      } else ctx.fillStyle = readable(style.accent, style.bg, style.palette);
      ctx.fillText(lit, x1, baseline); ctx.fillStyle = c.color;
    });
    ctx.restore();
  }
  const overlayEnv = { w, h, style, measure, font, images, frame: frameFor };
  // "Sample data" over a still of Kairos with made-up data, as over a recording of it (screenshot.js, bookends.js): in the lower
  // corner, or the upper one where the shot has words there.
  const madeUp = new Set(project.samples);
  function sampleLabel(t) {
    if (!madeUp.size) return null;
    const { beat, transition: tr } = active(t), beats = tr ? [project.beats[tr.from], project.beats[tr.to]] : [beat];
    const shows = b => madeUp.has(b.drawn?.[aspect]) || madeUp.has(b.image) && (b.show || plan(b).some(x => x.kind === 'image'));
    if (!beats.some(shows) && !overlays.some(c => c.kind === 'image' && madeUp.has(c.image) && t >= c.start && t < c.end)) return null;
    if (beats.some(b => showing(b)?.some(r => r.sample) || recordings.get(b.screen?.recording)?.sample)) return null;       // it has its label
    const size = h > w * 1.2 ? 30 : 25, box = { w: measure('Sample data', size, 'body') + size * 1.65, h: size * 2 }, foot = beat.captions.length ? band.y : h;
    const low = { ...box, x: w - box.w - 48, y: foot - box.h - (foot < h ? 12 : 30) };
    const taken = beats.some(b => b.kind !== 'drawn' && b.kind !== 'screen' && !b.show && plan(b).some(x => x.kind === 'text' && x.x < low.x + low.w && x.x + x.w > low.x && x.y < low.y + low.h && x.y + x.h > low.y));
    return { text: 'Sample data', size, ...low, ...(taken ? { y: 48 } : {}) };
  }
  function drawOverlays(t) {
    for (const clip of overlays) drawOverlay(ctx, clip, stateAt(clip, t), overlayEnv, t);
    const label = sampleLabel(t); if (label) drawLabel(ctx, label, style, font);
  }
  // A film shot handing off to the next beat. Two shots join in three.js (film3d.js handOff: dissolve, match, particles,
  // zoomblur, fade-black), each still moving on its own clock; a shot next to any other kind of beat cross-fades in 2D
  // (through black for fade-black). The words over each side fade with it.
  const shotSeconds = (beat, t) => beat.kind === 'shot' ? t - beat.start : beatElapsed(beat, t);
  function filmJoin(tr, t) {
    const from = project.beats[tr.from], to = project.beats[tr.to], k = tr.p * tr.p * (3 - 2 * tr.p);
    const black = tr.kind === 'fade-black', ka = black ? clamp(1 - tr.p * 2) : 1 - k, kb = black ? clamp(tr.p * 2 - 1) : k;
    const layerOf = (beat, kind, index) => {
      const c = layers[index][kind], g = c.getContext('2d');
      g.resetTransform(); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, w, h);
      g.save();
      if (kind === 'fg') foreground(g, beat, t);
      else if (beat.kind === 'shot') g.drawImage(film3d.render(beat, t - beat.start), 0, 0);
      else background(g, beat, clamp(beatElapsed(beat, t) / (beat.end - beat.start)));
      g.restore(); return c;
    };
    if (from.kind === 'shot' && to.kind === 'shot') ctx.drawImage(film3d.handOff(from, t - from.start, to, t - to.start, tr.kind, tr.p), 0, 0);
    else {
      ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, w, h);
      const a = layerOf(from, 'bg', 0), b = layerOf(to, 'bg', 1);
      ctx.save(); ctx.globalAlpha = black ? ka : 1; ctx.drawImage(a, 0, 0); ctx.globalAlpha = kb; ctx.drawImage(b, 0, 0); ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha = ka; ctx.drawImage(layerOf(from, 'fg', 0), 0, 0);
    ctx.globalAlpha = kb; ctx.drawImage(layerOf(to, 'fg', 1), 0, 0);
    ctx.restore();
  }
  function drawFrame(time) {
    if (!loaded) throw new Error('Await mount.ready before drawing');
    const { t, beat, transition: tr } = active(time);
    ctx.resetTransform(); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    if (overlay) ctx.clearRect(0, 0, w, h);
    else { ctx.fillStyle = style.bg; ctx.fillRect(0, 0, w, h); }
    if (!tr) {
      const layer = renderLayer(beat, t, 0); ctx.drawImage(layer.bg, 0, 0); ctx.drawImage(layer.fg, 0, 0); drawOverlays(t); drawCaption(t); return;
    }
    if (tr.film) { filmJoin(tr, t); drawOverlays(t); drawCaption(t); return; }
    const a = renderLayer(project.beats[tr.from], t, 0), b = renderLayer(project.beats[tr.to], t, 1);
    // Paint scene pairs in order so an incoming background covers outgoing copy.
    for (const [layer, incoming] of [[a, false], [b, true]]) {
      composite(layer.bg, tr, incoming); composite(layer.fg, tr, incoming, true);
    }
    if (tr.kind === 'wipe') {
      ctx.fillStyle = style.accent; ctx.fillRect(w * inOut(tr.p) - 10, 0, 20, h);
    }
    drawOverlays(t);
    drawCaption(t);
  }
  function layout(time) {
    if (!loaded) throw new Error('Await mount.ready before requesting layout');
    const { t, beat, transition: tr } = active(time), result = [];
    const candidates = tr ? [[project.beats[tr.from], false], [project.beats[tr.to], true]] : [[beat, true]];
    for (const [b, incoming] of candidates) {
      // A film shot reports its wordmark (white on the picture) and, outside a hand-off, its camera and where its subject is.
      if (b.kind === 'shot') {
        const m = wordmark(b, t);
        if (m && !tr) result.push({ beat: b.id, kind: 'text', role: 'title', film: true, text: m.text, fontSize: m.size, x: m.x, y: m.y, w: m.w, h: m.h, color: '#ffffff', bg: '#000000', opacity: m.k });
        if (!tr) result.push({ beat: b.id, kind: 'shot', environment: b.shot.environment, subject: b.shot.subject.kind, into_next: b.shot.into_next, path: pathAt(b, t - b.start), tier: film3d?.tier || null });
        continue;
      }
      const recs = showing(b);
      if (recs) { if (!tr) result.push(...showLayout(b.show, showAt(b, recs, beatElapsed(b, t)), b, style)); continue; }
      if (b.kind === 'screen') { if (!tr) result.push(...screenLayout(screenAt(b, beatElapsed(b, t)), b, style)); continue; }
      if (b.kind === 'drawn') { if (!tr) result.push({ beat: b.id, kind: 'drawn', pictures: recordings.has(b.drawn[aspect]) }); continue; }
      if (tr?.kind === 'flip' && incoming !== (tr.p >= .5)) continue;
      if (tr?.kind === 'zoom' && (incoming ? inOut(tr.p) === 0 : inOut(tr.p) === 1)) continue;
      const transform = tr ? transitionTransform(tr.kind, tr.p, incoming, w, h) : { sx: 1, sy: 1, dx: 0, dy: 0 };
      for (const box of plan(b)) {
        const state = box.kind === 'text' ? textState(box, b, t) : null;
        if (state && state.local <= state.delay) continue;
        const clip = box.kind === 'text' ? safe : { x: 0, y: 0, w, h };
        const camera = cameraAt(b.camera, clamp(beatElapsed(b, t) / (b.end - b.start)), hash(b.id) % 100, b.push);
        const tf = box.kind === 'image' ? { sx: transform.sx * camera.scale, sy: transform.sy * camera.scale,
          dx: transform.dx + camera.dx * w * transform.sx, dy: transform.dy + camera.dy * h * transform.sy } : transform;
        const visible = visibleBox(box, tf, clip, w, h);
        if (!visible) continue;
        const { lines, lineHeight, delay, role, contain, image, ...publicBox } = visible;
        if (box.kind === 'text') {
          const s = styleOf(b);
          publicBox.role = role; publicBox.fontSize = box.size;
          publicBox.text = state.words.filter((_, i) => state.local > state.delay + i * state.step).join(' ');
          publicBox.color = readable(role === 'number' ? s.accent : role === 'body' ? s.dim : s.text, s.bg, s.palette);
          // A pack card reports the lightest sky its copy can sit on (sky gradient and glow), so the check is honest.
          publicBox.bg = s.reportBg || s.bg;
          publicBox.highlightColor = readable(s.accent, s.bg, s.palette);
        }
        result.push(publicBox);
      }
      // A Story Short shot or a classic voxel shot: the cast as projected boxes (not in a flashback, whose grade changes
      // every colour), the caption word, the frame's parts, and labels.
      if (classicOf(b) && !tr) {
        const seconds = beatElapsed(b, t), pose = poseOf(b, seconds), model = modelOf(b), story = b.kind === 'story';
        if (!(story && b.flashback)) for (const box of classicBoxes(model, pose, storyRect.w, storyRect.h, storyRect.y)) {
          const member = asStory(b).story.cast[Number(box.key.slice(1))];
          result.push({ beat: b.id, kind: 'character', stage: true, classic: true, story, character: box.character, shot: story ? 'story' : 'classic',
            // Only the shot's subject is colour-checked, on its shirt: others may sit behind the cliff edge or in the dark, and
            // the skin is too pale a colour for a hue check under the sky's blue fill.
            x: box.x, y: box.y, w: box.w, h: box.h, height: box.height, short: Math.min(w, h),
            body: box.facing && Number(box.key.slice(1)) === pose.camera.subject && !['flail', 'cry', 'despair'].includes(box.pose) ? box.body : null, head: null,
            pose: box.pose, mood: member?.mood });
        }
        if (story) {
          const c = storyCaption(b, t);
          if (c) {
            measureCtx.font = `400 ${STORY.caption.size}px ${CAPTION_FONT}`;
            const full = measureCtx.measureText(c.text).width, fit = Math.min(1, STORY.caption.max / Math.max(1, full)), size = STORY.caption.size * fit, width = full * fit;
            result.push({ beat: b.id, kind: 'text', role: 'caption', story: true, text: c.word, word: c.index, key: c.key, fontSize: size,
              x: w / 2 - width / 2 - STORY.caption.outline, y: STORY.caption.y - size * .82 - STORY.caption.outline, w: width + STORY.caption.outline * 2,
              h: size * 1.05 + STORY.caption.outline * 2, color: c.key ? c.colour : '#ffffff', bg: '#000000', captionStyle: 'word' });
          }
          const who = speakers[project.beats.indexOf(b)];
          result.push({ beat: b.id, kind: 'story', speaker: who.id, colour: colourOf(who.id), flashback: b.flashback, shot: pose.camera.shot, shotIndex: pose.camera.index,
            avatar: STORY.avatar, scene: STORY.scene, divider: STORY.divider, border: STORY.border });
        } else for (const l of classicLabels(model, b.voxel.labels, pose, seconds, w, h)) {
          if (l.k < .05) continue;
          result.push({ beat: b.id, kind: 'text', role: 'label', text: [l.text, l.sub].filter(Boolean).join(' '), fontSize: Math.round(Math.min(w, h) * .062),
            x: clamp(l.x - 80, safe.x, safe.x + safe.w - 160), y: Math.max(safe.y, l.y - 120), w: 160, h: 100, color: labelInk, bg: labelCard });
        }
      }
      // A stage shot's cast, projected from the 3D pose, and its floating labels as text.
      if ((b.kind === 'stage' || (b.kind === 'voxel' && !classicOf(b))) && !tr) {
        const seconds = beatElapsed(b, t), pose = poseOf(b, seconds), model = modelOf(b), sb = shaped(b);
        for (const box of actorBoxes(model, sb, pose, w, h)) {
          if (box.kind !== 'character') continue;
          const member = sb.stage.cast[Number(box.key.slice(1))];
          result.push({ beat: b.id, kind: 'character', stage: true, ...(b.kind === 'voxel' ? { voxel: true } : {}), character: box.character, shot: sb.stage.shot,
            x: box.x, y: box.y, w: box.w, h: box.h,
            height: box.height, short: Math.min(w, h), body: box.body, head: box.head, expression: member?.expression, action: member?.action });
        }
        for (const l of stageLabels(b, seconds)) {
          if (l.k < .05) continue;
          result.push({ beat: b.id, kind: 'text', role: 'label', text: [l.text, l.sub].filter(Boolean).join(' '), fontSize: l.small || l.big,
            x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h, color: labelInk, bg: labelCard });
        }
      }
      // A scene's cast and props, in frame pixels, for the sheet-match checks (only outside transitions).
      if (b.kind === 'scene' && !tr) {
        const p = clamp(beatElapsed(b, t) / (b.end - b.start));
        result.push(...sceneBoxes(b, project, w, h, groundLine(h, band, project.captioned), p * (b.end - b.start), p));
      }
    }
    result.push(...overlayBoxes(overlays, t, w, h, measure, style));
    const label = sampleLabel(t); if (label) result.push({ beat: beat.id, kind: 'text', role: 'label', text: label.text, fontSize: label.size, opacity: 1, color: '#c9bba8', bg: '#2a221c', x: label.x, y: label.y, w: label.w, h: label.h });
    // A world shot: every figure's box, and one summary element (the camera, the tier, how many figures are in frame)
    // that the 2.5D World rule check reads (core/video_world.py).
    if (!tr && beat.kind === 'world') {
      const pose = poseOf(beat, beatElapsed(beat, t));
      let visible = 0;
      for (const a of pose.actors) {
        const seen = onScreen(a, h); visible += seen;
        if (a.box) result.push({ beat: beat.id, kind: 'world-character', character: a.character, extra: a.extra, x: a.box.x, y: a.box.y, w: a.box.w, h: a.box.h,
          visible: seen, view: a.state.view, action: a.action, expression: a.expression });
      }
      result.push({ beat: beat.id, kind: 'world', set: beat.world.set, visible, cast: pose.actors.filter(a => !a.extra && onScreen(a, h)).length,
        camera: { pos: pose.camera.pos, target: pose.camera.target, lens: pose.camera.lens, move: pose.camera.move, key: pose.camera.key, travelling: pose.camera.travelling },
        tier: world3d?.info.tier, plain: world3d?.info.plain === true });
    }
    const punched = project.captionStyle === 'punch' && beatAt(project, frameTime(project, t)).kind !== 'story' ? punch(t) : undefined;
    if (punched) result.push({ beat: punched.part.beat, kind: 'text', role: 'caption', text: punched.text, fontSize: punched.size, x: punched.x, y: punched.y, w: punched.w, h: punched.h,
      color: punched.colour, bg: INK, captionStyle: 'punch', word: punched.chunk.index });
    const c = punched !== undefined || beatAt(project, frameTime(project, t)).kind === 'story' ? null : caption(t);
    if (c) {
      const word = project.captionStyle !== 'line' ? currentWord(c, t) : null;
      result.push({ beat: c.part.beat, kind: 'text', role: 'caption', text: c.part.text, fontSize: c.fit.size, x: c.x, y: c.y, w: c.w, h: c.h,
        color: c.color, bg: style.bg, truncated: c.fit.truncated, captionStyle: c.part.words ? project.captionStyle : 'line', ...(word ? { word: word.index } : {}) });
    }
    return result;
  }
  // The 3D pose at a time, for the Blender renderer: the stage shot on screen with every transform and the camera, or null.
  function pose(time) {
    if (!loaded) throw new Error('Await mount.ready before requesting a pose');
    const { t, beat } = active(time);
    if (beat.kind !== 'stage') return null;
    const p = poseOf(beat, beatElapsed(beat, t));
    return { beat: beat.id, camera: p.camera, groups: p.groups };
  }
  const stageModels = () => Object.fromEntries(project.beats.filter(b => b.kind === 'stage').map(b => [b.id, modelOf(b)]));
  // Studio's editor remounts its preview on every edit: free the 3D renderer's GPU context with the old mount.
  const dispose = () => { disposed = true; stage3d?.dispose(); stage3d = null; voxel3d?.dispose(); voxel3d = null; classic3d?.dispose(); classic3d = null; film3d?.dispose(); film3d = null; world3d?.dispose(); world3d = null; loaded = false; };
  // The editor's live canvas edits: new overlay tracks (and media list) drawn at once, without a new mount.
  function setTracks(tracks, nextMedia = media) {
    media = nextMedia && typeof nextMedia === 'object' ? nextMedia : {};
    overlays = normalizeTracks(tracks, media);
    const missing = [...new Set(overlays.map(c => c.image).filter(name => name && !images.has(name)))];
    return Promise.all(missing.map(loadImage)).catch(() => {});
  }
  const three = () => stage3d || voxel3d || classic3d || film3d || world3d;
  // The drawn shots whose pictures are not there yet, by beat.
  const undrawn = () => project.beats.filter(b => b.kind === 'drawn' && !recordings.has(b.drawn[aspect])).map(b => b.id);
  return { ready, undrawn, duration: project.duration, drawFrame, drawWhenReady, layout, pose, stageModels, dispose, prepare, setTracks, stageInfo: () => three() && { ...three().info, lost: (stage3d?.lost || 0) + (voxel3d?.lost || 0) + (classic3d?.lost || 0) + (film3d?.lost || 0) + (world3d?.lost || 0) },
    // The film renderer's tier and a measured frame of one shot (film3d.js), for estimates and the checks.
    filmInfo: () => film3d && { ...film3d.info }, filmMeasure: (id, seconds = 1, runs = 5) => film3d && film3d.measure(project.beats.find(b => b.id === id && b.kind === 'shot'), seconds, runs),
    info: { duration: project.duration, fps: project.fps, width: w, height: h, aspect, layer: overlay ? 'overlay' : 'full', captionStyle: project.captionStyle, format: hasStory ? 'story-short' : 'beats',
      renderer: hasStage ? (overlay ? 'blender' : 'threejs') : hasVoxel || hasClassic || hasShot || hasWorld ? 'threejs' : '2d-engine', beats: project.beats.map(({ id, start, end }) => ({ id, start, end })),
      clips: overlays.map(({ id, track, start, end, kind }) => ({ id, track, start, end, kind })) } };
}

// A module import for Studio does not mount anything unless the player marker exists.
const projectElement = typeof document !== 'undefined' && document.getElementById('kd-project');
if (projectElement && document.getElementById('kd-canvas')) {
  try {
    const params = new URLSearchParams(location.search);
    const m = mount(document.getElementById('kd-canvas'), JSON.parse(projectElement.textContent), { aspect: params.get('aspect') || undefined,
      layer: params.get('layer') === 'overlay' ? 'overlay' : 'full', strict: !params.has('play'),
      // A workprint (core/video_render.py) draws its 3D shots without the render's 2x supersampling.
      ss: params.get('ss') === '1' ? 1 : undefined, tier: params.get('tier') || undefined, plain: params.has('plain') });
    // The render worker awaits what kdDrawFrame returns: the exact video frames for t load first, then the frame draws.
    window.kdInfo = m.info; window.kdDrawFrame = m.drawWhenReady; window.kdLayout = m.layout; window.kdReady = m.ready;
    window.kdPose = m.pose; window.kdStageModels = m.stageModels; window.kdStageInfo = m.stageInfo; window.kdFilmInfo = m.filmInfo; window.kdFilmMeasure = m.filmMeasure;
    if (params.has('play')) m.ready.then(() => preview(m));
  } catch (error) { window.kdReady = Promise.reject(error); }
}
function preview(m) {
  const controls = document.getElementById('kd-controls'), toggle = document.getElementById('kd-toggle'), scrub = document.getElementById('kd-scrub'), output = document.getElementById('kd-time');
  if (!controls) return;
  controls.hidden = false; scrub.max = m.duration;
  let playing = true, position = 0, anchor;
  const current = now => playing ? (position + (now - anchor) / 1000) % m.duration : position;
  toggle.onclick = () => { const now = performance.now(); position = current(now); anchor = now; playing = !playing; toggle.textContent = playing ? 'Pause' : 'Play'; };
  scrub.oninput = () => { position = Number(scrub.value); anchor = performance.now(); playing = false; toggle.textContent = 'Play'; };
  function tick(now) {
    anchor ??= now; const t = current(now); m.drawFrame(t); scrub.value = t; output.textContent = `${t.toFixed(2)} / ${m.duration.toFixed(2)} s`; requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
