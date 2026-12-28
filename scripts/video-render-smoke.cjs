// A real narrated video render through the app's own render path. Run via run-electron-test.cjs:
//   node scripts/run-electron-test.cjs video-render-smoke [--sample | --pack-a | --style-pack | --long-form | --pack-b | --pack-c | --story | --film | --reference | --world] [--lookfix [--vision-claude]] [--tracks] [--models <kokoro folder>] [--speech-models <whisper folder>] [--keep <folder>] [--name <stem>]
// --reference (Reference Video Styles) reads a fixture reference clip, proposes an exact-match pack from it with a shaped flat
// cast, renders the sample and checks its scorecard against the reference.
// --tracks (Content Studio Editor step 3) puts an overlay track, a shape track and an audio clip over the beats and checks
// they reach the encoded video and the soundtrack.
// --sound renders the cloud sample with the cinematic score, ambience beds and sounds on the cuts (core/video_sound.py) and
// checks the sound report and the loudness; with --keep it also keeps the soundtrack WAV.
// --long-form renders a 3 to 5 minute chaptered video in the starter pack, stops it in its second chapter and resumes it (up to an hour).
// Electron runs only the app's render worker (electron/designRender.js); scripts/video_render_smoke.py serves the
// player and renders with core/video_render.render on a free loopback port, with temporary data. Without --models a
// tone stands in for Kokoro, so the suite needs no download. FFmpeg must be on the machine (Kairos never installs it).
const { app } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { exitAfterFlush } = require('./electron-exit.cjs');
const worker = require('../electron/designRender');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(ROOT, 'data', 'video-render-smoke-profile'), { removeAtExit: true }));  // per run (2026-12-10)

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
    server.on('error', reject);
  });
}

let backend;
function finish(code, message) {
  worker.stop();
  if (backend && backend.exitCode === null) backend.kill();
  (code ? console.error : console.log)(message);
  exitAfterFlush(code);
}
process.on('unhandledRejection', error => finish(1, error.stack));
setTimeout(() => finish(1, 'Video render smoke timed out'), args.includes('--long-form') || args.includes('--lookfix') ? 3540000 : 400000);
// The worker's offscreen windows are the only windows; the suite ends itself, not the last window closing.
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, win) => {
  win.webContents.on('console-message', (event, level, message) => console.log('player console:', event.message ?? message));
  win.webContents.on('did-fail-load', (_e, code, description, url) => console.log('player failed to load:', code, description, url));
  win.webContents.on('render-process-gone', (_e, details) => console.log('player renderer gone:', details.reason));
});

app.whenReady().then(async () => {
  const port = await freePort(), token = crypto.randomBytes(24).toString('hex');
  const out = path.join(os.tmpdir(), `video-render-smoke-${process.pid}.json`);
  const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const py = ['-B', '-X', 'utf8', path.join(__dirname, 'video_render_smoke.py'), '--port', String(port), '--out', out];
  if (args.includes('--sample')) py.push('--sample');
  if (args.includes('--pack-a')) py.push('--pack-a');
  if (args.includes('--crayon')) py.push('--crayon');
  if (args.includes('--style-pack')) py.push('--style-pack');
  if (args.includes('--long-form')) py.push('--long-form');
  if (args.includes('--pack-b')) py.push('--pack-b');
  if (args.includes('--pack-c')) py.push('--pack-c');
  if (args.includes('--story')) py.push('--story');
  if (args.includes('--film')) py.push('--film');
  if (args.includes('--preview')) py.push('--preview');
  if (args.includes('--tracks')) py.push('--tracks');
  if (args.includes('--reference')) py.push('--reference');
  if (args.includes('--world')) py.push('--world');
  for (const name of ['--acceptance', '--motion', '--fps60', '--exports', '--workprint', '--cpu', '--sound', '--shot', '--lookfix', '--vision-claude', '--smooth']) if (args.includes(name)) py.push(name);
  for (const name of ['--models', '--keep', '--name', '--renderer', '--speech-models']) if (flag(name)) py.push(name, flag(name));
  backend = spawn(python, py, { cwd: ROOT, env: { ...process.env, KAIROS_RENDER_TOKEN: token }, stdio: 'inherit', windowsHide: true });
  const exited = new Promise(resolve => backend.on('exit', code => resolve(code)));
  const backendUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try { await fetch(`${backendUrl}/static/motion/kit.js`); break; } catch { await new Promise(r => setTimeout(r, 150)); }
  }
  worker.start({ backendUrl, token });
  const code = await exited;
  let result = {};
  try { result = JSON.parse(fs.readFileSync(out, 'utf8')); fs.rmSync(out, { force: true }); } catch { /* Reported below. */ }
  if (code !== 0 || !result.ok) return finish(1, 'Video render smoke failed: ' + (result.error || `backend exited ${code}`));
  // --smooth (host feature studio_smooth_film): a 60 clip and a 3D camera, before and after, with time and memory.
  if (args.includes('--smooth')) { console.log(JSON.stringify(result.smooth, null, 1)); return finish(0, 'Smooth films passed: every frame of the film shows the right frame of the clip.'); }
  // --shot (S7, with --film): one shot's own video, made as Studio's Regenerate makes it. Right length, workprint size, and
  // its sound is that shot's stretch of the whole soundtrack.
  if (args.includes('--shot')) {
    const s = result.shot, p = s.probe;
    console.log(JSON.stringify(s, null, 2));
    if (Math.abs(p.video.seconds - s.shot_seconds) > .05 || p.video.frames !== s.frames) return finish(1, `The shot video is ${p.video.seconds} s, ${p.video.frames} frames, not ${s.shot_seconds} s.`);
    if (!p.audio || Math.abs(p.audio.seconds - s.shot_seconds) > .06) return finish(1, 'The shot video has no sound of its length: ' + JSON.stringify(p.audio));
    if (!(s.sound_rms > .003)) return finish(1, "The shot video's sound is silent.");
    if (!(s.match_at_expected > .9) || s.best_match - s.match_at_expected > .02) return finish(1, `The sound is not the shot's stretch of the soundtrack: ${s.match_at_expected} at ${s.slice_expected_at} s, best ${s.best_match} at ${s.slice_found_at} s.`);
    return finish(0, `Shot video passed: ${s.file}, ${p.video.width}x${p.video.height}, ${p.video.seconds} s, sound matched at ${s.slice_found_at} s (${s.match_at_expected}).`);
  }
  const job = result.job;
  const summary = { seconds: job.seconds, render_seconds: result.render_seconds, real_voice: result.real_voice, loudness: job.loudness,
    narration: job.narration, notes: job.notes, sheets: result.sheets, sheet_match: result.sheet_match, pack: result.pack || null, kept: result.kept || null, long: result.long || null,
    renderer: job.renderer || null, capture_fps: job.capture_fps || null, capture_seconds: job.capture_seconds || null, frames: job.frames || null, fps: job.fps || null,
    measured: job.measured || null, overlay: result.overlay || null, motion: result.motion || null, exports: result.exports || null,
    reference: result.reference || null, stage: job.stage || null, file: job.file || null, world: result.world || null };
  // --workprint (Studio Film and Video Upgrade, S1 and S2): the half-size workprint first, then the master, each with its
  // delivery checks. --cpu keeps the workprint's encode on the processor (the route without an NVIDIA card).
  const brief = j => j && { file: j.file, mode: j.mode, size: `${j.width}x${j.height}`, encoder: j.encoder, renderer: j.renderer, frames: j.frames, capture_seconds: j.capture_seconds, capture_fps: j.capture_fps,
    render_seconds: j.render_seconds, delivered: j.delivered, problems: j.problems, loudness: j.loudness,
    checks: (j.delivery?.checks || []).map(c => `${c.ok ? 'pass' : 'FAIL'} ${c.label}: ${c.message}`), sheets: j.delivery?.sheets?.length, stills: j.delivery?.stills?.length, audio_note: j.delivery?.audio_note };
  if (args.includes('--workprint')) Object.assign(summary, { workprint: brief(result.workprint), master: brief({ ...job, render_seconds: result.render_seconds }) });
  console.log(JSON.stringify(summary, null, 2));
  if (args.includes('--workprint')) {
    const w = result.workprint || {};
    if (w.mode !== 'workprint' || !/-w\d+\.mp4$/.test(w.file || '')) return finish(1, 'No workprint was made first.');
    if (w.width * 2 !== job.width || w.height * 2 !== job.height) return finish(1, `The workprint is ${w.width}x${w.height}, not half of ${job.width}x${job.height}.`);
    if (args.includes('--cpu') && w.encoder !== 'libx264') return finish(1, `The workprint was encoded with ${w.encoder}, not on the processor.`);
    for (const [label, j] of [['workprint', w], ['master', job]]) {
      if (j.delivered !== 'delivered') return finish(1, `The ${label} was delivered with problems: ${(j.problems || []).join(' ')}`);
      if (!(j.delivery?.sheets?.length >= 1) || !(j.delivery?.stills?.length >= 2)) return finish(1, `The ${label} has no contact sheets or stills.`);
      if (j.delivery.audio_note !== 'The audio was measured, not listened to.') return finish(1, `The ${label}'s report does not say the audio was not listened to.`);
    }
  }
  if (args.includes('--preview')) return finish(0, 'Preview frames kept in ' + result.kept);
  // The Cinematic film pack's acceptance film: shots only (no narration, no characters), drawn with three.js at a quality
  // tier measured on this machine, 30 seconds at 30 frames a second.
  if (args.includes('--acceptance')) {
    if (job.seconds !== 30 || job.frames !== 900 || job.fps !== 30) return finish(1, `The film is ${job.seconds} s, ${job.frames} frames at ${job.fps} fps, not 30 s at 30.`);
    return finish(0, 'Acceptance film rendered: 900 frames. Placeholder copy; a person still has to watch and listen.');
  }
  if (args.includes('--film')) {
    if (job.renderer !== 'threejs' || !job.stage || !['plain', 'low', 'standard', 'high'].includes(job.stage.tier)) return finish(1, 'The film did not report its renderer and tier: ' + JSON.stringify(job.stage));
    if (job.seconds !== 30 || job.frames !== 900 || job.fps !== 30) return finish(1, `The film is ${job.seconds} s, ${job.frames} frames at ${job.fps} fps, not 30 s at 30.`);
    return finish(0, `Film render passed: tier ${job.stage.tier}, ${job.capture_fps} frames a second captured.`);
  }
  if (!job.narration || !job.narration.lines) return finish(1, 'The render has no narration track.');
  if (args.includes('--sound')) {
    const sound = job.narration.sound || {}, loud = job.loudness || {};
    if (!sound.score || !(sound.ambience || []).length || !(sound.transitions || []).length) return finish(1, 'The render did not use the sound design: ' + JSON.stringify(sound));
    if (!(Math.abs(loud.input_i + 16) < 1 && loud.input_tp <= -1)) return finish(1, 'Loudness off target: ' + JSON.stringify(loud));
    return finish(0, `Sound designed to picture: ${sound.ambience.join(', ')} beds, ${sound.transitions.length} sounds on the cuts, ${loud.input_i} LUFS, ${loud.input_tp} dBTP.`);
  }
  const match = result.sheet_match || {};
  if (args.includes('--crayon')) {
    if (!match.frames_with_illustrations || !result.project.cast.every(entry => entry.design)) {
      return finish(1, 'The Crayon sample did not render its project-local cast.');
    }
  } else if (args.includes('--sample')) {      // the cloud sample is type only, so it has no sheet to check
    if ((result.sheets || []).length || match.frames_with_characters) return finish(1, 'The cloud sample has no characters, but some were found.');
  } else {
    if (!(result.sheets || []).length || result.sheets.some(s => !s.metrics || !s.metrics.ok)) return finish(1, 'A character sheet did not render or failed its checks.');
    const drift = (job.notes || []).filter(n => /approved sheet|outside the .* shot|could not be found where the rig/.test(n));
    if (drift.length) return finish(1, 'Frames do not match the approved sheets: ' + drift.join(' '));
    // A world beat draws its cast in ink with white faces (not the sheet's colours), so its figures are not sheet-matched.
    if (!args.includes('--world')) {
      if (!(match.frames_with_characters > 0)) return finish(1, 'No sampled frame had a character to compare with its sheet.');
      if (!(match.wrong_palette_notes > 0)) return finish(1, 'The sheet-match check did not notice a wrong palette.');
    }
  }
  // Captions stay clear of characters in every sampled moment, close shots included.
  const covered = (job.notes || []).filter(n => /caption covers a character/.test(n));
  if (covered.length) return finish(1, 'A caption covers a character: ' + covered.join(' '));
  // A line stays on its own beat: no scene's narration captioned on a title or end card.
  const spilled = (job.notes || []).filter(n => /card carries narration|runs onto the .* card|caption shows on the .* card/.test(n));
  if (spilled.length) return finish(1, 'Narration lands on a title or end card: ' + spilled.join(' '));
  // A style pack's sample waits for the person's approval once rendered, and keeps to the pack's rules.
  if (args.includes('--style-pack')) {
    if (!result.pack || result.pack.step !== 'sample' || result.pack.status !== 'awaiting_approval') return finish(1, 'The style pack sample was not sent for approval.');
    const strays = (job.notes || []).filter(n => /pack (does not use|keeps shots)|outside the .* pack|opening beat runs past/.test(n));
    if (strays.length) return finish(1, 'The sample strays from its own pack: ' + strays.join(' '));
    if (!(job.seconds >= 20 && job.seconds <= 30)) return finish(1, `The sample runs ${job.seconds} s, outside 20 to 30 s.`);
  }
  // A reference pack: read from the fixture (its cuts, its pan and its bottom caption), made as an exact match with the rights
  // notice recorded, its shaped cast's sheets passed their checks, and the sample came back with a scorecard of four measures.
  if (args.includes('--reference')) {
    const r = result.reference || {};
    if (!r.cuts || r.cuts.length !== 3 || r.captions !== 'bottom' || !(r.camera || []).includes('pan')) return finish(1, 'The reference clip was misread: ' + JSON.stringify(r));
    if (!r.origin || r.origin.match !== 'exact' || !r.origin.notice) return finish(1, 'The pack does not record its exact reference: ' + JSON.stringify(r.origin));
    if (!r.grant || r.grant.surface !== 'desktop' || r.grant.from_version !== 1) return finish(1, 'The exact version does not record the choice that made it: ' + JSON.stringify(r.grant));
    const card = r.scorecard || {};
    if (card.error || (card.rows || []).length !== 4) return finish(1, 'The sample has no scorecard: ' + JSON.stringify(card));
    if (!(card.rows.find(x => x.measure === 'caption placement') || {}).close) return finish(1, 'The sample\'s captions are not where the reference has them.');
    console.log(r.scorecard_text);
  }
  // Pack B: the 3D sheet passed its own checks, the sample went to the person, it is 20 to 30 s, and it rendered with the
  // renderer asked for (Blender only when installed; otherwise three.js with a plain note).
  if (args.includes('--pack-b')) {
    if (!result.pack || result.pack.step !== 'sample' || result.pack.status !== 'awaiting_approval') return finish(1, 'The Pack B sample was not sent for approval.');
    if (!(job.seconds >= 20 && job.seconds <= 30)) return finish(1, `The Pack B sample runs ${job.seconds} s, outside 20 to 30 s.`);
    const want = flag('--renderer') || 'threejs', blenderMissing = (job.notes || []).some(n => /Blender isn't installed|needs Blender 4.2/.test(n));
    if (job.renderer !== want && !(want === 'blender' && blenderMissing && job.renderer === 'threejs')) return finish(1, `The sample rendered with ${job.renderer}, not ${want}.`);
    const strays = (job.notes || []).filter(n => /pack (does not use|keeps shots)|outside the .* pack|opening beat runs past/.test(n));
    if (strays.length) return finish(1, 'The Pack B sample strays from its own pack: ' + strays.join(' '));
  }
  // Pack C: the blocky sheet passed its own checks, the sample went to the person, it is 20 to 30 s, it rendered with
  // three.js (Pack C has no Blender path), it keeps to its pack, and no frame drifted from the sheet.
  if (args.includes('--pack-c')) {
    if (!result.pack || result.pack.step !== 'sample' || result.pack.status !== 'awaiting_approval') return finish(1, 'The Pack C sample was not sent for approval.');
    if (!(job.seconds >= 20 && job.seconds <= 30)) return finish(1, `The Pack C sample runs ${job.seconds} s, outside 20 to 30 s.`);
    if (job.renderer !== 'threejs') return finish(1, `The Pack C sample rendered with ${job.renderer}, not three.js.`);
    if (!(result.sheets || []).every(s => s.metrics && s.metrics.form === 'voxel')) return finish(1, 'The Pack C sheet is not a blocky (voxel) sheet.');
    const strays = (job.notes || []).filter(n => /pack (does not use|keeps shots)|outside the .* pack|opening beat runs past|off the approved sheet|outside the .* shot/.test(n));
    if (strays.length) return finish(1, 'The Pack C sample strays from its pack or sheet: ' + strays.join(' '));
  }
  // A long video: refused before its plan was approved, stopped in its second chapter and resumed from there, joined into one
  // 3 to 5 minute video with YouTube chapters, inside its pack's rules.
  if (args.includes('--long-form')) {
    const long = result.long || {};
    if (!/plan/.test(long.refused_before_approval || '')) return finish(1, 'The long video was not refused before its plan was approved.');
    if (long.stopped_status !== 'paused' || long.stopped_chapters?.[0] !== 'done') return finish(1, 'The stop did not keep the first chapter: ' + JSON.stringify(long.stopped_chapters));
    if (!(long.reused_on_resume >= 1)) return finish(1, 'The resume rendered the first chapter again.');
    if (!(job.seconds >= 180 && job.seconds <= 300)) return finish(1, `The long sample runs ${job.seconds} s, outside 3 to 5 minutes.`);
    const lines = (long.chapters_text || '').split('\n');
    if (lines.length < 3 || !lines[0].startsWith('00:00 ')) return finish(1, 'The YouTube chapter list is wrong: ' + long.chapters_text);
    const strays = (job.notes || []).filter(n => /pack (does not use|keeps shots)|outside the .* pack|opening beat runs past|YouTube/.test(n));
    if (strays.length) return finish(1, 'The long sample strays from its pack or YouTube rules: ' + strays.join(' '));
  }
  // Tracks and clips: the title card is in the encoded frames, the sound clip was mixed, and no clip check fired.
  if (args.includes('--tracks')) {
    const o = result.overlay || {}, want = [1, 3, 5].map(i => parseInt(o.bg.slice(i, i + 2), 16));
    if (!o.card || o.card.some((v, i) => Math.abs(v - want[i]) > 18)) return finish(1, `The title card is not in the video: ${JSON.stringify(o.card)} against ${o.bg}.`);
    if (o.sound_clips !== 1) return finish(1, 'The sound clip was not mixed into the soundtrack.');
    const clipNotes = (job.notes || []).filter(n => /^Clip /.test(n));
    if (clipNotes.length) return finish(1, 'The clip checks named problems: ' + clipNotes.join(' '));
  }
  // Steps 5 to 7: keyframes, the video clip in the frames, word captions aligned; 60 fps; the exports.
  if (args.includes('--motion')) {
    const m = result.motion || {};
    if (!(m.aligned >= Math.ceil(m.lines * .8))) return finish(1, `Too few lines got word times: ${m.aligned} of ${m.lines} (${JSON.stringify(m.confidence)}; ${(m.align_notes || []).join(' ')}).`);
    const away = (m.sky_in_box || []).reduce((n, v, i) => n + Math.abs(v - (m.box_before_clip || [])[i]), 0);
    if (!(away > 60)) return finish(1, `The video clip is not in its box in the encoded frames: ${JSON.stringify(m.sky_in_box)} against ${JSON.stringify(m.box_before_clip)} before it.`);
    const clipNotes = (job.notes || []).filter(n => /^Clip /.test(n));
    if (clipNotes.length) return finish(1, 'The clip checks named problems: ' + clipNotes.join(' '));
  }
  // The 2.5D World pack (--world): three.js, 30 to 45 s, two mounts draw the same frames, and the rule check's numbers.
  if (args.includes('--world')) {
    const w = result.world || {};
    if (job.renderer !== 'threejs') return finish(1, `The world sample rendered with ${job.renderer}, not three.js.`);
    if (!(job.seconds >= 30 && job.seconds <= 45)) return finish(1, `The world sample runs ${job.seconds} s, outside 30 to 45 s.`);
    if (!w.deterministic || !w.deterministic.same.length || !w.deterministic.same.every(Boolean)) return finish(1, 'Two mounts drew different world frames: ' + JSON.stringify(w.deterministic));
    if (!w.rule || !(w.rule.camera_share >= .75) || !(w.rule.three_plus >= .25)) return finish(1, 'The world sample misses its rules: ' + JSON.stringify(w.rule));
  }
  if (args.includes('--fps60') && job.fps !== 60) return finish(1, `Rendered at ${job.fps} frames a second, not 60.`);
  if (args.includes('--exports')) {
    const e = result.exports || {};
    if (!e.webm?.bytes || !e.mov?.bytes || !e.gif?.bytes || e.gif.bytes > 15 * 1024 * 1024) return finish(1, 'An export is missing or the GIF is over its cap: ' + JSON.stringify(e));
  }
  finish(0, 'Video render smoke passed.');
});
